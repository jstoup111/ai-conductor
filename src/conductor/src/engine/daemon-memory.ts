import { forwardedFeatureOf, isForwardedFromFeature } from './event-persister.js';
import { appendFileSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { writeHeapSnapshot } from 'node:v8';
import { join } from 'node:path';
import type { ConductorEvent } from '../types/index.js';
import type { HarnessConfig } from '../types/config.js';
import { ConductorEventEmitter, type EventHandler } from './conductor-event-emitter.js';
import { readProcessMemory, type ProcessMemoryReader } from './process-memory.js';

export const DEFAULT_HEAP_DUMP_THRESHOLD_MB = 3072;
export const DEFAULT_HEAP_DUMP_RETENTION = 3;
export const EXECUTOR_MEMORY_SAMPLE_INTERVAL_MS = 15_000;
export const EXECUTOR_MEMORY_SAMPLE_MAX_AGE_MS = 5 * 60_000;

export interface RunningExecutorChild {
  readonly pid: number;
  readonly slug: string;
}

export interface ExecutorChildMemorySamplerOptions {
  now?: () => Date;
  readProcessMemory?: ProcessMemoryReader;
  setInterval?: (callback: () => void, milliseconds: number) => ReturnType<typeof setInterval>;
  clearInterval?: (timer: ReturnType<typeof setInterval>) => void;
}

export interface DaemonProcessMemorySamplerOptions extends ExecutorChildMemorySamplerOptions {
  memoryUsage?: () => NodeJS.MemoryUsage;
  pid?: number;
  /** Shared with the step-boundary sampler so one shutdown closes both writers. */
  gate?: DaemonSamplingGate;
}

/**
 * Whether this daemon run may still write daemon-source samples. Predecessor
 * attribution reads the newest daemon-source sample, so nothing may follow the
 * `shutdown` sample unless the daemon demonstrably stayed alive (a failed
 * self-restart trigger), which is the only caller of `reopen`.
 */
export interface DaemonSamplingGate {
  isOpen(): boolean;
  close(): void;
  reopen(): void;
}

export function createDaemonSamplingGate(): DaemonSamplingGate {
  let open = true;
  return {
    isOpen: () => open,
    close: () => {
      open = false;
    },
    reopen: () => {
      open = true;
    },
  };
}

/**
 * Wraps the self-restart trigger: the shutdown sample is recorded before the
 * trigger runs, and a trigger that fails leaves the daemon alive, so sampling
 * reopens and the next due tick records an interval sample.
 */
export function recordShutdownAroundRestartTrigger(
  sampler: { shutdown: () => Promise<void>; reopen: () => void },
  trigger: () => Promise<void>,
): () => Promise<void> {
  return async () => {
    await sampler.shutdown();
    try {
      await trigger();
    } catch (error) {
      sampler.reopen();
      throw error;
    }
  };
}

function shouldRecordProcessSample(last: { rss: number; at: number } | undefined, rss: number, now: number): boolean {
  if (last === undefined) return true;
  if (Math.abs(rss - last.rss) / last.rss >= 0.1) return true;
  return now - last.at >= EXECUTOR_MEMORY_SAMPLE_MAX_AGE_MS;
}

/**
 * Samples live executor children on the root bus. Failed OS reads are local to
 * the pid and intentionally leave both the timer and its owning dispatch alone.
 */
export function startExecutorChildMemorySampler(
  events: ConductorEventEmitter,
  children: () => readonly RunningExecutorChild[],
  options: ExecutorChildMemorySamplerOptions = {},
): { sample: () => Promise<void>; stop: () => void } {
  const now = options.now ?? (() => new Date());
  const reader = options.readProcessMemory ?? readProcessMemory;
  const schedule = options.setInterval ?? ((callback, milliseconds) => setInterval(callback, milliseconds));
  const cancel = options.clearInterval ?? ((timer) => clearInterval(timer));
  const lastRecorded = new Map<number, { rss: number; at: number }>();

  const sample = async (): Promise<void> => {
    const running = children();
    const pids = new Set(running.map((child) => child.pid));
    for (const pid of lastRecorded.keys()) if (!pids.has(pid)) lastRecorded.delete(pid);
    const sampledAt = now();
    for (const child of running) {
      const memory = await reader(child.pid);
      if (memory === undefined) continue;
      if (!shouldRecordProcessSample(lastRecorded.get(child.pid), memory.rss, sampledAt.getTime())) continue;
      await events.emit({
        type: 'daemon_memory_sample',
        source: 'executor-child',
        boundary: 'interval',
        pid: child.pid,
        slug: child.slug,
        rss: memory.rss,
        ...(memory.peakRss === undefined ? {} : { peakRss: memory.peakRss }),
        ...(memory.controlGroup === undefined ? {} : { controlGroup: memory.controlGroup }),
      });
      lastRecorded.set(child.pid, { rss: memory.rss, at: sampledAt.getTime() });
    }
  };
  const timer = schedule(() => {
    void sample();
  }, EXECUTOR_MEMORY_SAMPLE_INTERVAL_MS);
  return { sample, stop: () => cancel(timer) };
}

/** Samples the supervisor and its live executor children on the same cadence. */
export function startDaemonProcessMemorySampler(
  events: ConductorEventEmitter,
  children: () => readonly RunningExecutorChild[],
  options: DaemonProcessMemorySamplerOptions = {},
): {
  sample: () => Promise<void>;
  stop: () => void;
  latest: (pid: number) => { rss: number; at: Date } | undefined;
  shutdown: () => Promise<void>;
  reopen: () => void;
} {
  const gate = options.gate ?? createDaemonSamplingGate();
  const childSampler = startExecutorChildMemorySampler(events, children, {
    ...options,
    setInterval: () => undefined as unknown as ReturnType<typeof setInterval>,
  });
  const reader = options.readProcessMemory ?? readProcessMemory;
  const usage = options.memoryUsage ?? process.memoryUsage;
  const pid = options.pid ?? process.pid;
  const now = options.now ?? (() => new Date());
  let last: { rss: number; at: number } | undefined;
  const latestChildren = new Map<number, { rss: number; at: Date }>();
  const sample = async (): Promise<void> => {
    const runningPids = new Set(children().map((child) => child.pid));
    for (const childPid of latestChildren.keys()) {
      if (!runningPids.has(childPid)) latestChildren.delete(childPid);
    }
    await childSampler.sample();
    // Child events are emitted synchronously by the emitter.  Retain only the
    // most recent observation so exit attribution never has to reread a ledger.
    if (!gate.isOpen()) return;
    const observed = await reader(pid);
    // A shutdown recorded while this read was in flight closes the gate; the
    // read's result must not land after the shutdown sample.
    if (observed === undefined || !gate.isOpen()) return;
    const at = now();
    if (!shouldRecordProcessSample(last, observed.rss, at.getTime())) return;
    const heap = usage();
    await events.emit({
      type: 'daemon_memory_sample',
      source: 'daemon',
      boundary: 'interval',
      pid,
      rss: observed.rss,
      heapUsed: heap.heapUsed,
      heapTotal: heap.heapTotal,
      external: heap.external,
      ...(observed.peakRss === undefined ? {} : { peakRss: observed.peakRss }),
      ...(observed.controlGroup === undefined ? {} : { controlGroup: observed.controlGroup }),
    });
    last = { rss: observed.rss, at: at.getTime() };
  };
  const schedule = options.setInterval ?? ((callback, milliseconds) => setInterval(callback, milliseconds));
  const cancel = options.clearInterval ?? ((timer) => clearInterval(timer));
  const timer = schedule(() => {
    void sample();
  }, EXECUTOR_MEMORY_SAMPLE_INTERVAL_MS);
  const onSample = (event: ConductorEvent) => {
    if (event.type === 'daemon_memory_sample' && event.source === 'executor-child' && event.pid !== undefined) {
      latestChildren.set(event.pid, { rss: event.rss, at: now() });
    }
  };
  events.on('daemon_memory_sample', onSample);
  const shutdown = async (): Promise<void> => {
    // Closing is the first synchronous act of recording the shutdown sample:
    // no tick, step boundary, or in-flight read can emit a daemon sample after
    // this point, and a repeated stop records nothing.
    if (!gate.isOpen()) return;
    gate.close();
    const observed = await reader(pid);
    const heap = usage();
    await events.emit({
      type: 'daemon_memory_sample',
      source: 'daemon',
      boundary: 'shutdown',
      pid,
      rss: observed?.rss ?? heap.rss,
      heapUsed: heap.heapUsed,
      heapTotal: heap.heapTotal,
      external: heap.external,
      ...(observed?.peakRss === undefined ? {} : { peakRss: observed.peakRss }),
      ...(observed?.controlGroup === undefined ? {} : { controlGroup: observed.controlGroup }),
    });
  };
  return {
    sample,
    latest: (childPid) => latestChildren.get(childPid),
    shutdown,
    reopen: () => {
      gate.reopen();
      // The daemon outlived its shutdown sample; the next due tick must record
      // an interval sample even when memory has not materially changed.
      last = undefined;
    },
    stop: () => {
      events.off('daemon_memory_sample', onSample);
      childSampler.stop();
      cancel(timer);
    },
  };
}

/** The operator-configured heap-dump threshold and retention; absent keys keep the defaults. */
export function heapDumpOptionsFromConfig(
  config:
    Partial<Pick<HarnessConfig, 'daemon_heap_dump_threshold_mb' | 'daemon_heap_dump_retention'>> | null | undefined,
): Pick<DaemonMemorySamplerOptions, 'heapDumpThresholdMb' | 'heapDumpRetention'> {
  return {
    ...(config?.daemon_heap_dump_threshold_mb !== undefined
      ? { heapDumpThresholdMb: config.daemon_heap_dump_threshold_mb }
      : {}),
    ...(config?.daemon_heap_dump_retention !== undefined
      ? { heapDumpRetention: config.daemon_heap_dump_retention }
      : {}),
  };
}

export interface DaemonMemorySamplerOptions {
  memoryUsage?: () => NodeJS.MemoryUsage;
  pid?: number;
  heapDumpThresholdMb?: number;
  heapDumpDir?: string;
  writeHeapSnapshot?: (path: string) => string;
  now?: () => Date;
  heapDumpRetention?: number;
  /** Shared with the process sampler; a closed gate suppresses step-boundary samples. */
  gate?: DaemonSamplingGate;
}

/**
 * Samples the daemon process when a feature lifecycle event reaches the root
 * bus. Samples originate on that bus rather than the feature bus, so the
 * daemon ledger receives them without copying them back into feature ledgers.
 */
export function startDaemonMemorySampler(
  events: ConductorEventEmitter,
  options: DaemonMemorySamplerOptions = {},
): { stop: () => void } {
  const memoryUsage = options.memoryUsage ?? process.memoryUsage;
  const pid = options.pid ?? process.pid;
  const heapDumpThresholdMb = options.heapDumpThresholdMb ?? DEFAULT_HEAP_DUMP_THRESHOLD_MB;
  const heapDumpDir = options.heapDumpDir ?? join(process.cwd(), '.daemon', 'heap');
  const snapshot = options.writeHeapSnapshot ?? writeHeapSnapshot;
  const now = options.now ?? (() => new Date());
  const heapDumpRetention = options.heapDumpRetention ?? DEFAULT_HEAP_DUMP_RETENTION;
  let dumped = false;
  let nextDispatchSeq = 0;
  const activeDispatches = new Map<string, number>();

  const handleBoundary: EventHandler = async (event: ConductorEvent) => {
    if ((event.type !== 'step_started' && event.type !== 'step_completed') || !isForwardedFromFeature(event)) {
      return;
    }
    const slug = forwardedFeatureOf(event);
    if (!slug) return;
    if (options.gate?.isOpen() === false) return;

    const key = `${slug}\u0000${event.step}`;
    const boundary = event.type === 'step_started' ? 'started' : 'completed';
    const dispatchSeq =
      event.type === 'step_started' ? ++nextDispatchSeq : (activeDispatches.get(key) ?? ++nextDispatchSeq);
    if (event.type === 'step_started') activeDispatches.set(key, dispatchSeq);
    else activeDispatches.delete(key);

    const usage = memoryUsage();
    await events.emit({
      type: 'daemon_memory_sample',
      source: 'daemon',
      rss: usage.rss,
      heapUsed: usage.heapUsed,
      heapTotal: usage.heapTotal,
      external: usage.external,
      slug,
      step: event.step,
      boundary,
      pid,
      dispatchSeq,
    });
    if (!dumped && usage.rss >= heapDumpThresholdMb * 1024 * 1024) {
      const path = join(heapDumpDir, `${now().toISOString()}-${pid}.heapsnapshot`);
      const tempPath = `${path}.tmp`;
      try {
        mkdirSync(heapDumpDir, { recursive: true });
        const snapshots = readdirSync(heapDumpDir)
          .filter((name) => name.endsWith('.heapsnapshot'))
          .map((name) => ({ name, mtime: statSync(join(heapDumpDir, name)).mtimeMs }))
          .sort((a, b) => a.mtime - b.mtime);
        // Make room before the atomic rename: the directory must never have
        // more than the configured retention cap, even briefly.
        const retainedBeforeWrite = Math.max(0, heapDumpRetention - 1);
        for (const old of snapshots.slice(0, Math.max(0, snapshots.length - retainedBeforeWrite))) {
          unlinkSync(join(heapDumpDir, old.name));
        }
        snapshot(tempPath);
        renameSync(tempPath, path);
        dumped = true;
        await events.emit({ type: 'daemon_heap_dump_written', path, bytes: statSync(path).size, rss: usage.rss, pid });
      } catch (error) {
        try {
          unlinkSync(tempPath);
        } catch {
          /* absent temp is fine */
        }
        try {
          appendFileSync(join(heapDumpDir, '..', 'daemon.log'), `[daemon] heap snapshot failed: ${String(error)}\n`);
        } catch {
          /* best effort */
        }
        dumped = true;
      }
    }
  };

  events.on('step_started', handleBoundary);
  events.on('step_completed', handleBoundary);
  return {
    stop: () => {
      events.off('step_started', handleBoundary);
      events.off('step_completed', handleBoundary);
    },
  };
}
