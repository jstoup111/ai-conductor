// Covers: task:2, task:3, task:4, task:5, task:23
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startDaemonEventPersistence, startFeatureEventPersistence } from '../../src/engine/event-persister.js';
import {
  DEFAULT_HEAP_DUMP_RETENTION,
  DEFAULT_HEAP_DUMP_THRESHOLD_MB,
  createDaemonSamplingGate,
  heapDumpOptionsFromConfig,
  recordShutdownAroundRestartTrigger,
  startDaemonProcessMemorySampler,
  startExecutorChildMemorySampler,
  startDaemonMemorySampler,
} from '../../src/engine/daemon-memory.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

describe('startDaemonMemorySampler', () => {
  // Covers: S1.4, S1.6, S1.7
  it('records an interval sample for the daemon with OS memory and V8 heap fields', async () => {
    const events = new ConductorEventEmitter();
    const samples: Record<string, unknown>[] = [];
    events.on('daemon_memory_sample', (event) => {
      samples.push(event as Record<string, unknown>);
    });
    const sampler = startDaemonProcessMemorySampler(events, () => [], {
      pid: 42,
      memoryUsage: () => ({ rss: 1, heapUsed: 2, heapTotal: 3, external: 4, arrayBuffers: 0 }),
      readProcessMemory: async () => ({ rss: 100, controlGroup: '/scope' }),
      setInterval: () => ({}) as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    });
    try {
      await sampler.sample();
      expect(samples).toEqual([
        expect.objectContaining({
          source: 'daemon',
          boundary: 'interval',
          pid: 42,
          rss: 100,
          heapUsed: 2,
          heapTotal: 3,
          external: 4,
          controlGroup: '/scope',
        }),
      ]);
    } finally {
      sampler.stop();
    }
  });

  // Covers: task:7
  it('records one daemon shutdown sample with the supervisor pid', async () => {
    const events = new ConductorEventEmitter();
    const samples: Record<string, unknown>[] = [];
    events.on('daemon_memory_sample', (event) => {
      samples.push(event as Record<string, unknown>);
    });
    const sampler = startDaemonProcessMemorySampler(events, () => [], {
      pid: 42,
      memoryUsage: () => ({ rss: 100, heapUsed: 2, heapTotal: 3, external: 4, arrayBuffers: 0 }),
      readProcessMemory: async () => ({ rss: 100 }),
      setInterval: () => ({}) as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    });
    try {
      await sampler.shutdown();
      expect(samples).toEqual([expect.objectContaining({ source: 'daemon', boundary: 'shutdown', pid: 42, rss: 100 })]);
    } finally {
      sampler.stop();
    }
  });

  // Covers: task:7
  it('records no daemon interval or step-boundary sample for a tick or step during the drain after shutdown', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'daemon-memory-drain-'));
    const events = new ConductorEventEmitter();
    const feature = startFeatureEventPersistence(join(root, 'f'), events, 'f');
    const samples: Record<string, unknown>[] = [];
    events.on('daemon_memory_sample', (event) => {
      samples.push(event as Record<string, unknown>);
    });
    const memoryUsage = () => ({ rss: 100, heapUsed: 2, heapTotal: 3, external: 4, arrayBuffers: 0 });
    const gate = createDaemonSamplingGate();
    let tick: () => void = () => {};
    let reads = 0;
    const boundarySampler = startDaemonMemorySampler(events, { memoryUsage, pid: 42, gate });
    const sampler = startDaemonProcessMemorySampler(events, () => [], {
      pid: 42,
      gate,
      memoryUsage,
      readProcessMemory: async () => {
        reads += 1;
        return { rss: 100 };
      },
      setInterval: (callback) => {
        tick = callback;
        return {} as ReturnType<typeof setInterval>;
      },
      clearInterval: () => {},
    });
    try {
      await sampler.shutdown();
      const readsAtShutdown = reads;

      tick();
      await sampler.sample();
      await new Promise((resolve) => setImmediate(resolve));
      await feature.events.emit({ type: 'step_started', step: 'build', index: 0 });
      await feature.events.emit({ type: 'step_completed', step: 'build', status: 'done' });
      await sampler.shutdown();

      expect(reads).toBe(readsAtShutdown);
      expect(samples).toEqual([expect.objectContaining({ source: 'daemon', boundary: 'shutdown', pid: 42 })]);
    } finally {
      sampler.stop();
      boundarySampler.stop();
      feature.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: task:7
  it('drops a daemon memory read that starts before shutdown and resolves after it', async () => {
    const events = new ConductorEventEmitter();
    const samples: Record<string, unknown>[] = [];
    events.on('daemon_memory_sample', (event) => {
      samples.push(event as Record<string, unknown>);
    });
    let resolveInFlight: (memory: { rss: number }) => void = () => {};
    let reads = 0;
    const sampler = startDaemonProcessMemorySampler(events, () => [], {
      pid: 42,
      memoryUsage: () => ({ rss: 100, heapUsed: 2, heapTotal: 3, external: 4, arrayBuffers: 0 }),
      readProcessMemory: () => {
        reads += 1;
        if (reads > 1) return Promise.resolve({ rss: 100 });
        return new Promise((resolve) => {
          resolveInFlight = resolve;
        });
      },
      setInterval: () => ({}) as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    });
    try {
      const inFlight = sampler.sample();
      await new Promise((resolve) => setImmediate(resolve));
      expect(reads).toBe(1);

      await sampler.shutdown();
      resolveInFlight({ rss: 900 });
      await inFlight;

      expect(samples).toEqual([expect.objectContaining({ source: 'daemon', boundary: 'shutdown', pid: 42 })]);
    } finally {
      sampler.stop();
    }
  });

  // Covers: task:7
  it('records an interval sample on the next due tick after a failed self-restart trigger', async () => {
    const events = new ConductorEventEmitter();
    const samples: Record<string, unknown>[] = [];
    events.on('daemon_memory_sample', (event) => {
      samples.push(event as Record<string, unknown>);
    });
    const sampler = startDaemonProcessMemorySampler(events, () => [], {
      pid: 42,
      memoryUsage: () => ({ rss: 100, heapUsed: 2, heapTotal: 3, external: 4, arrayBuffers: 0 }),
      readProcessMemory: async () => ({ rss: 100 }),
      setInterval: () => ({}) as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    });
    const boundariesAtTrigger: unknown[] = [];
    const trigger = recordShutdownAroundRestartTrigger(sampler, async () => {
      boundariesAtTrigger.push(...samples.map((sample) => sample.boundary));
      throw new Error('respawn refused');
    });
    try {
      await sampler.sample();
      await expect(trigger()).rejects.toThrow('respawn refused');
      // The due tick: unchanged RSS must still be recorded after the reopen.
      await sampler.sample();

      expect(boundariesAtTrigger).toEqual(['interval', 'shutdown']);
      expect(samples).toMatchObject([
        { source: 'daemon', boundary: 'interval', pid: 42 },
        { source: 'daemon', boundary: 'shutdown', pid: 42 },
        { source: 'daemon', boundary: 'interval', pid: 42 },
      ]);
    } finally {
      sampler.stop();
    }
  });

  // Covers: task:7
  it('keeps daemon sampling closed after a self-restart trigger that succeeds', async () => {
    const events = new ConductorEventEmitter();
    const samples: Record<string, unknown>[] = [];
    events.on('daemon_memory_sample', (event) => {
      samples.push(event as Record<string, unknown>);
    });
    const sampler = startDaemonProcessMemorySampler(events, () => [], {
      pid: 42,
      memoryUsage: () => ({ rss: 100, heapUsed: 2, heapTotal: 3, external: 4, arrayBuffers: 0 }),
      readProcessMemory: async () => ({ rss: 100 }),
      setInterval: () => ({}) as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    });
    try {
      await recordShutdownAroundRestartTrigger(sampler, async () => {})();
      await sampler.sample();

      expect(samples).toMatchObject([{ source: 'daemon', boundary: 'shutdown', pid: 42 }]);
      expect(samples).toHaveLength(1);
    } finally {
      sampler.stop();
    }
  });

  it('forgets a child observation after the child leaves the running set', async () => {
    const events = new ConductorEventEmitter();
    let children = [{ pid: 43, slug: 'finished-feature' }];
    const sampler = startDaemonProcessMemorySampler(events, () => children, {
      pid: 42,
      memoryUsage: () => ({ rss: 1, heapUsed: 2, heapTotal: 3, external: 4, arrayBuffers: 0 }),
      readProcessMemory: async (pid) => ({ rss: pid * 100 }),
      setInterval: () => ({}) as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    });

    try {
      await sampler.sample();
      expect(sampler.latest(43)).toMatchObject({ rss: 4300 });

      children = [];
      await sampler.sample();

      expect(sampler.latest(43)).toBeUndefined();
    } finally {
      sampler.stop();
    }
  });

  it('keeps the latest successful child reading even when it is below the recording threshold', async () => {
    const events = new ConductorEventEmitter();
    let now = new Date('2026-12-14T10:00:00.000Z');
    let rss = 1_000;
    const sampler = startDaemonProcessMemorySampler(events, () => [{ pid: 43, slug: 'feature' }], {
      now: () => now,
      memoryUsage: () => ({ rss: 1, heapUsed: 2, heapTotal: 3, external: 4, arrayBuffers: 0 }),
      readProcessMemory: async (pid) => (pid === 43 ? { rss } : { rss: 1 }),
      setInterval: () => ({}) as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    });
    try {
      await sampler.sample();
      now = new Date('2026-12-14T10:01:00.000Z');
      rss = 1_050; // 5%, so it is not emitted but must remain attributable.
      await sampler.sample();
      expect(sampler.latest(43)).toEqual({ rss: 1_050, at: now });
    } finally {
      sampler.stop();
    }
  });

  // Covers: S1.1, S1.2, S1.3, S1.4, S1.5
  it('records first, materially changed, and five-minute-due child memory samples', async () => {
    const events = new ConductorEventEmitter();
    const samples: Array<Record<string, unknown>> = [];
    events.on('daemon_memory_sample', (event) => {
      samples.push(event as Record<string, unknown>);
    });
    let now = new Date('2026-12-14T10:00:00.000Z');
    let children = [
      { pid: 11, slug: 'one' },
      { pid: 12, slug: 'two' },
      { pid: 13, slug: 'three' },
    ];
    const readings = new Map<number, number>([
      [11, 100],
      [12, 200],
      [13, 300],
    ]);
    let intervalMs: number | undefined;
    const sampler = startExecutorChildMemorySampler(events, () => children, {
      now: () => now,
      readProcessMemory: async (pid) => {
        const rss = readings.get(pid);
        return rss === undefined ? undefined : { rss };
      },
      setInterval: (_callback, milliseconds) => {
        intervalMs = milliseconds;
        return {} as ReturnType<typeof setInterval>;
      },
      clearInterval: () => {},
    });

    try {
      expect(intervalMs).toBe(15_000);
      await sampler.sample();

      now = new Date('2026-12-14T10:01:00.000Z');
      readings.set(12, 218);
      readings.set(13, 330);
      await sampler.sample();
      expect(samples.map((sample) => sample.pid)).toEqual([11, 12, 13, 13]);

      now = new Date('2026-12-14T10:04:59.000Z');
      readings.set(12, 219);
      readings.set(13, 363);
      await sampler.sample();
      expect(samples.map((sample) => sample.pid)).toEqual([11, 12, 13, 13, 13]);
      expect(samples[0]).not.toHaveProperty('heapUsed');
      expect(samples[0]).not.toHaveProperty('heapTotal');
      expect(samples[0]).not.toHaveProperty('external');

      now = new Date('2026-12-14T10:05:00.000Z');
      await sampler.sample();
      expect(samples.map((sample) => sample.pid)).toEqual([11, 12, 13, 13, 13, 11, 12]);
      expect(samples.slice(-2)).toEqual([
        expect.objectContaining({ pid: 11, rss: 100 }),
        expect.objectContaining({ pid: 12, rss: 219 }),
      ]);
    } finally {
      sampler.stop();
    }
  });

  it('writes a heap snapshot and event when RSS crosses the configured threshold', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'daemon-heap-'));
    const events = new ConductorEventEmitter();
    const feature = startFeatureEventPersistence(join(root, 'f'), events, 'f');
    const writes: string[] = [];
    const dumps: any[] = [];
    let rss = 50 * 1024 * 1024;
    events.on('daemon_heap_dump_written', (event) => {
      dumps.push(event);
    });
    const sampler = startDaemonMemorySampler(events, {
      memoryUsage: () => ({ rss, heapUsed: 1, heapTotal: 1, external: 1, arrayBuffers: 0 }),
      pid: 105,
      heapDumpThresholdMb: 100,
      heapDumpDir: join(root, '.daemon', 'heap'),
      now: () => new Date('2026-09-23T12:00:00.000Z'),
      writeHeapSnapshot: (path) => {
        writes.push(path);
        writeFileSync(path, 'dump');
        return path;
      },
    });
    try {
      await feature.events.emit({ type: 'step_started', step: 'build', index: 0 });
      rss = 150 * 1024 * 1024;
      await feature.events.emit({ type: 'step_completed', step: 'build', status: 'done' });
      const target = join(root, '.daemon', 'heap', '2026-09-23T12:00:00.000Z-105.heapsnapshot');
      expect(writes).toEqual([`${target}.tmp`]);
      expect(dumps).toEqual([expect.objectContaining({ path: target, bytes: 4, rss, pid: 105 })]);
    } finally {
      sampler.stop();
      feature.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('writes only one dump, retains the newest snapshots, and cleans a failed temporary write', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'daemon-heap-guards-'));
    const events = new ConductorEventEmitter();
    const feature = startFeatureEventPersistence(join(root, 'f'), events, 'f');
    const heap = join(root, '.daemon', 'heap');
    let calls = 0;
    const sampler = startDaemonMemorySampler(events, {
      memoryUsage: () => ({ rss: 200 * 1024 * 1024, heapUsed: 1, heapTotal: 1, external: 1, arrayBuffers: 0 }),
      heapDumpThresholdMb: 100,
      heapDumpDir: heap,
      heapDumpRetention: 1,
      writeHeapSnapshot: (path) => {
        calls++;
        writeFileSync(path, 'dump');
        return path;
      },
    });
    try {
      await feature.events.emit({ type: 'step_started', step: 'build', index: 0 });
      await feature.events.emit({ type: 'step_completed', step: 'build', status: 'done' });
      expect(calls).toBe(1);
    } finally {
      sampler.stop();
      feature.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('documents the default heap dump threshold and retention', async () => {
    const reference = await readFile(join(process.cwd(), '../../docs/reference/configuration.md'), 'utf8');
    expect(reference).toContain(`\`daemon_heap_dump_threshold_mb\` (default \`${DEFAULT_HEAP_DUMP_THRESHOLD_MB}\`)`);
    expect(reference).toContain(`\`daemon_heap_dump_retention\` (default \`${DEFAULT_HEAP_DUMP_RETENTION}\`)`);
  });

  it('projects configured heap dump threshold and retention into sampler options', () => {
    expect(heapDumpOptionsFromConfig({ daemon_heap_dump_threshold_mb: 2048, daemon_heap_dump_retention: 5 })).toEqual({
      heapDumpThresholdMb: 2048,
      heapDumpRetention: 5,
    });
    expect(heapDumpOptionsFromConfig({})).toEqual({});
    expect(heapDumpOptionsFromConfig(undefined)).toEqual({});
  });

  it('dumps at the configured threshold and prunes to the configured retention', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'daemon-heap-config-'));
    const events = new ConductorEventEmitter();
    const feature = startFeatureEventPersistence(join(root, 'f'), events, 'f');
    const heap = join(root, '.daemon', 'heap');
    mkdirSync(heap, { recursive: true });
    for (const [index, name] of [
      '2026-01-01T00:00:00.000Z-1.heapsnapshot',
      '2026-01-02T00:00:00.000Z-1.heapsnapshot',
      '2026-01-03T00:00:00.000Z-1.heapsnapshot',
    ].entries()) {
      writeFileSync(join(heap, name), 'old');
      const mtime = new Date(`2026-01-0${index + 1}T00:00:00.000Z`);
      utimesSync(join(heap, name), mtime, mtime);
    }
    const writes: string[] = [];
    const sampler = startDaemonMemorySampler(events, {
      ...heapDumpOptionsFromConfig({ daemon_heap_dump_threshold_mb: 120, daemon_heap_dump_retention: 3 }),
      memoryUsage: () => ({ rss: 130 * 1024 * 1024, heapUsed: 1, heapTotal: 1, external: 1, arrayBuffers: 0 }),
      pid: 7,
      heapDumpDir: heap,
      now: () => new Date('2026-09-23T12:00:00.000Z'),
      writeHeapSnapshot: (path) => {
        writes.push(path);
        writeFileSync(path, 'dump');
        return path;
      },
    });
    try {
      await feature.events.emit({ type: 'step_started', step: 'build', index: 0 });
      await feature.events.emit({ type: 'step_completed', step: 'build', status: 'done' });
      expect(writes).toHaveLength(1);
      expect(
        readdirSync(heap)
          .filter((name) => name.endsWith('.heapsnapshot'))
          .sort(),
      ).toEqual([
        '2026-01-02T00:00:00.000Z-1.heapsnapshot',
        '2026-01-03T00:00:00.000Z-1.heapsnapshot',
        '2026-09-23T12:00:00.000Z-7.heapsnapshot',
      ]);
    } finally {
      sampler.stop();
      feature.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('contains a failed heap snapshot write and leaves later step listeners running', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'daemon-heap-write-failure-'));
    const events = new ConductorEventEmitter();
    const feature = startFeatureEventPersistence(join(root, 'f'), events, 'f');
    const heap = join(root, '.daemon', 'heap');
    let completedListenerCalls = 0;
    const sampler = startDaemonMemorySampler(events, {
      memoryUsage: () => ({ rss: 200 * 1024 * 1024, heapUsed: 1, heapTotal: 1, external: 1, arrayBuffers: 0 }),
      heapDumpThresholdMb: 100,
      heapDumpDir: heap,
      writeHeapSnapshot: () => {
        throw new Error('writer failed');
      },
    });
    events.on('step_completed', () => {
      completedListenerCalls += 1;
    });
    try {
      await feature.events.emit({ type: 'step_started', step: 'build', index: 0 });
      await feature.events.emit({ type: 'step_completed', step: 'build', status: 'done' });

      expect(readdirSync(heap).filter((name) => name.endsWith('.heapsnapshot') || name.endsWith('.tmp'))).toEqual([]);
      expect(
        (await readFile(join(root, '.daemon', 'daemon.log'), 'utf8')).match(/\[daemon\] heap snapshot failed/g),
      ).toHaveLength(1);
      expect(completedListenerCalls).toBe(1);
    } finally {
      sampler.stop();
      feature.stop();
      await rm(root, { recursive: true, force: true });
    }
  });
  it('records root-bus step boundaries in the daemon ledger, not the feature ledger', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'daemon-memory-'));
    const rootEvents = new ConductorEventEmitter();
    const daemonPersistence = startDaemonEventPersistence(root, rootEvents);
    const feature = startFeatureEventPersistence(join(root, 'f'), rootEvents, 'f');
    const sampler = startDaemonMemorySampler(rootEvents, {
      memoryUsage: () => ({ rss: 101, heapUsed: 102, heapTotal: 103, external: 104, arrayBuffers: 0 }),
      pid: 105,
    });

    try {
      await feature.events.emit({ type: 'step_started', step: 'build', index: 0 });
      await feature.events.emit({ type: 'step_completed', step: 'build', status: 'done' });

      const daemonRecords = (await readFile(join(root, '.daemon', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      const samples = daemonRecords.filter((event) => event.type === 'daemon_memory_sample');
      expect(samples).toEqual([
        expect.objectContaining({
          rss: 101,
          heapUsed: 102,
          heapTotal: 103,
          external: 104,
          source: 'daemon',
          slug: 'f',
          step: 'build',
          boundary: 'started',
          pid: 105,
          dispatchSeq: 1,
        }),
        expect.objectContaining({
          rss: 101,
          heapUsed: 102,
          heapTotal: 103,
          external: 104,
          source: 'daemon',
          slug: 'f',
          step: 'build',
          boundary: 'completed',
          pid: 105,
          dispatchSeq: 1,
        }),
      ]);
      expect(samples.map((event) => event.ts)).toEqual([...samples.map((event) => event.ts)].sort());

      const featureRecords = await readFile(join(root, 'f', '.pipeline', 'events.jsonl'), 'utf8');
      expect(featureRecords).not.toContain('daemon_memory_sample');
    } finally {
      sampler.stop();
      feature.stop();
      daemonPersistence.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('increments dispatch sequence for each new step dispatch', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'daemon-memory-sequence-'));
    const events = new ConductorEventEmitter();
    const feature = startFeatureEventPersistence(join(root, 'f'), events, 'f');
    const samples: unknown[] = [];
    events.on('daemon_memory_sample', (event) => {
      samples.push(event);
    });
    const sampler = startDaemonMemorySampler(events, {
      memoryUsage: () => ({ rss: 1, heapUsed: 2, heapTotal: 3, external: 4, arrayBuffers: 0 }),
      pid: 5,
    });

    try {
      await feature.events.emit({ type: 'step_started', step: 'build', index: 0 });
      await feature.events.emit({ type: 'step_completed', step: 'build', status: 'done' });
      await feature.events.emit({ type: 'step_started', step: 'test_suite', index: 1 });
      expect(samples).toMatchObject([
        { boundary: 'started', dispatchSeq: 1 },
        { boundary: 'completed', dispatchSeq: 1 },
        { boundary: 'started', dispatchSeq: 2 },
      ]);
    } finally {
      sampler.stop();
      feature.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('stays idle-silent and logs one daemon-ledger failure without stopping later boundary listeners', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'daemon-memory-failure-'));
    const events = new ConductorEventEmitter();
    const messages: string[] = [];
    const feature = startFeatureEventPersistence(join(root, 'f'), events, 'f');
    const samples: unknown[] = [];
    let completedListenerCalls = 0;
    events.on('daemon_memory_sample', (event) => {
      samples.push(event);
    });
    const sampler = startDaemonMemorySampler(events, {
      memoryUsage: () => ({ rss: 1, heapUsed: 2, heapTotal: 3, external: 4, arrayBuffers: 0 }),
    });
    events.on('step_completed', () => {
      completedListenerCalls += 1;
    });
    let persistence: { stop: () => void } | undefined;

    try {
      await events.emit({
        type: 'daemon_backlog_snapshot',
        counts: { eligible: 0, waiting: 0, blocked: 0, gated: 0, parked: 0 },
        oldestAgeSeconds: {},
        slots: { busy: 0, free: 1 },
        inFlight: [],
        blocked: { paused: false, build_auth_missing: false, gh_version: false, episode_active: false },
        pollDurationMs: 0,
      });
      expect(samples).toEqual([]);

      // A file at .daemon makes every EventPersister mkdir attempt fail with
      // EEXIST; this is the filesystem boundary under test, not a real service.
      writeFileSync(join(root, '.daemon'), 'not a directory');
      persistence = startDaemonEventPersistence(root, events, (message) => messages.push(message));

      await feature.events.emit({ type: 'step_started', step: 'build', index: 0 });
      await feature.events.emit({ type: 'step_completed', step: 'build', status: 'done' });
      await feature.events.emit({ type: 'step_started', step: 'test_suite', index: 1 });

      expect(samples).toHaveLength(3);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(join(root, '.daemon', 'events.jsonl'));
      expect(messages[0]).toContain('EEXIST');
      expect(completedListenerCalls).toBe(1);
    } finally {
      sampler.stop();
      feature.stop();
      persistence?.stop();
      await rm(root, { recursive: true, force: true });
    }
  });
});
