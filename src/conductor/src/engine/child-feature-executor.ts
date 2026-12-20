import { fork as nodeFork } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { ConductorEventEmitter } from './conductor-event-emitter.js';
import type { ConductorEvent } from '../types/events.js';
import { forwardedFeatureOf } from './event-persister.js';
import { readHaltSidecarClassification } from './halt-marker.js';
import { classifyDispatchKind } from './daemon-runner.js';
import type { FeatureExecutionOutcome, FeatureExecutor } from './feature-executor.js';
import type { WorkOrder } from './work-order.js';
import {
  EXECUTOR_PROTOCOL_VERSION,
  parseExecutorMessage,
  type ExecutorMessage,
  type ExecutorOtelProjectionTrace,
} from './executor-protocol.js';
import type { ExecutorIpcPort } from './executor-proxies.js';
import type { ExecutorBrokerAttachment } from './executor-broker.js';
import { removeExecutorRecord, writeExecutorRecord } from './executor-records.js';
import type { RunningExecutorChild } from './daemon-memory.js';
import { deathAttributionFromOomEvidence, readOomEvidence, type JournalRunner } from './oom-evidence.js';

export interface ForkedExecutor extends ExecutorIpcPort {
  pid?: number;
  /** Present when Node forks with `silent: true`. */
  stdout?: NodeJS.ReadableStream | null;
  stderr?: NodeJS.ReadableStream | null;
  kill(signal?: NodeJS.Signals): boolean;
  /** `'error'` carries IPC send failures, such as EPIPE after the child exits. */
  on(event: 'message' | 'disconnect' | 'error', listener: (value?: unknown) => void): unknown;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
}

export interface ChildFeatureExecutorDeps {
  projectRoot: string;
  /** Resolves the immutable directory named by a WorkOrder pin. */
  engineDirForOrder: (order: WorkOrder, useSupervisorBuild: boolean) => string;
  supervisorEngineVersionId: string;
  rootEvents: ConductorEventEmitter;
  attachBroker: (slug: string, port: ExecutorIpcPort, order?: WorkOrder) => ExecutorBrokerAttachment;
  acceptOtelProjection?: (slug: string, order: WorkOrder) => ExecutorOtelProjectionTrace | undefined;
  fork?: (modulePath: string, args: string[], options: { silent: true; execArgv?: string[] }) => ForkedExecutor;
  dispatchStartTimeoutMs?: number;
  teardownTimeoutMs?: number;
  /**
   * The supervisor gates D7's drain fallback. Return true only when this
   * mismatch was recorded as a restart request; consumer daemons return false.
   */
  onProtocolMismatch?: () => boolean;
  log?: (line: string) => void;
  readOomEvidence?: typeof readOomEvidence;
  journalRunner?: JournalRunner;
  latestMemory?: (pid: number) => { rss: number; at: Date } | undefined;
}

interface RunningChild {
  child: ForkedExecutor;
  order: WorkOrder;
  attachment: ExecutorBrokerAttachment;
  terminationRequested: boolean;
}

function errorOutcome(order: WorkOrder, reason: string): FeatureExecutionOutcome {
  return { slug: order.slug, status: 'error', reason };
}

/**
 * Process-isolated executor adapter. The supervisor owns root events, durable
 * executor references and all terminal effects; the child owns its worktree.
 */
export function createChildProcessFeatureExecutor(deps: ChildFeatureExecutorDeps): FeatureExecutor & {
  stopAll(): Promise<void>;
  requestYield(slug: string): boolean;
  runningChildren(): readonly RunningExecutorChild[];
} {
  const fork =
    deps.fork ?? ((modulePath, args, options) => nodeFork(modulePath, args, options) as unknown as ForkedExecutor);
  const running = new Set<RunningChild>();
  const startTimeoutMs = deps.dispatchStartTimeoutMs ?? 30_000;
  const teardownTimeoutMs = deps.teardownTimeoutMs ?? 15_000;
  let stopAllPromise: Promise<void> | undefined;

  const launch = async (
    order: WorkOrder,
    useSupervisorBuild: boolean,
    priorFailure?: string,
  ): Promise<FeatureExecutionOutcome> => {
    const engineDir = deps.engineDirForOrder(order, useSupervisorBuild);
    // A fallback child executes the supervisor build, not the original failed
    // pin.  Publish that actual identity into its work order and durable
    // record, otherwise status and shipped telemetry lie about the executor.
    const launchedOrder: WorkOrder = {
      ...order,
      ...(useSupervisorBuild
        ? { engineVersionId: deps.supervisorEngineVersionId as WorkOrder['engineVersionId'] }
        : {}),
      supervisorEngineVersionId: deps.supervisorEngineVersionId as WorkOrder['engineVersionId'],
    };
    const modulePath = join(engineDir, 'index.js');
    const child = fork(modulePath, ['executor-child'], { silent: true });
    // Node reports a failed IPC send (EPIPE, or a closed channel) as an
    // 'error' event on the ChildProcess.  Unhandled, it kills the whole
    // daemon.  A child that exits races every send to it, so the failure is
    // expected: log it and let the exit handler settle the outcome.
    child.on('error', (error) => {
      deps.log?.(`[executor ${order.slug}] child IPC error: ${error instanceof Error ? error.message : String(error)}`);
    });
    // Piped output must be drained even when the child uses console.log rather
    // than the IPC console tee; otherwise a full OS pipe can deadlock it.
    const forwardOutput = (stream: NodeJS.ReadableStream | null | undefined, level: 'stdout' | 'stderr') => {
      if (!stream) return;
      let remainder = '';
      stream.on('data', (chunk: Buffer | string) => {
        remainder += String(chunk);
        const lines = remainder.split(/\r?\n/);
        remainder = lines.pop() ?? '';
        for (const line of lines) deps.log?.(`[executor ${order.slug} ${level}] ${line}`);
      });
      stream.on('end', () => {
        if (remainder) deps.log?.(`[executor ${order.slug} ${level}] ${remainder}`);
      });
      stream.resume();
    };
    forwardOutput(child.stdout, 'stdout');
    forwardOutput(child.stderr, 'stderr');
    const attachment = deps.attachBroker(order.slug, child, launchedOrder);
    const entry: RunningChild = { child, order: launchedOrder, attachment, terminationRequested: false };
    running.add(entry);
    // Publish the pin immediately after fork, before waiting for the child's
    // hello.  A child is live as soon as fork returns; delaying this until the
    // handshake leaves a window in which engine-store GC can reclaim its
    // module.  Exit cleanup below waits for this promise, so an exit racing a
    // slow write can never leave a newly-written stale record behind.
    let recordFailure: Error | undefined;
    let ended = false;
    let terminationTimer: ReturnType<typeof setTimeout> | undefined;
    const requestTermination = () => {
      if (ended) return;
      entry.terminationRequested = true;
      child.kill('SIGTERM');
      // A record publication failure is no less terminal than a failed
      // handshake: it must use the same bounded TERM→KILL path.
      terminationTimer ??= setTimeout(() => {
        if (!ended) child.kill('SIGKILL');
      }, teardownTimeoutMs);
    };
    const recordPublished = writeExecutorRecord(deps.projectRoot, order.slug, {
      pid: child.pid ?? -1,
      engineDir,
      engineVersionId: launchedOrder.engineVersionId,
      startedAt: new Date().toISOString(),
    }).catch((error: unknown) => {
      recordFailure = error instanceof Error ? error : new Error(String(error));
      deps.log?.(`[executor ${order.slug}] could not publish executor record: ${recordFailure.message}`);
      requestTermination();
    });
    let outcome: FeatureExecutionOutcome | undefined;
    let handshake: 'accepted' | 'failed' | 'missing' | undefined;
    let handshakeFailure: string | undefined;
    let protocolMismatchEvent: Promise<void> | undefined;
    let workOrderSent = false;
    let childProjectionPending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = async (result: FeatureExecutionOutcome): Promise<FeatureExecutionOutcome> => {
      outcome = result;
      // A record write started at fork may complete after an early child exit.
      // Serialize removal after it so records only disappear following the
      // actual exit and cannot be resurrected by that racing write.
      await recordPublished;
      await removeExecutorRecord(deps.projectRoot, order.slug).catch(() => {});
      return result;
    };
    const startedAt = new Date();
    const done = new Promise<FeatureExecutionOutcome>((resolve) => {
      child.once('exit', (code, signal) => {
        void (async () => {
          if (ended) return;
          ended = true;
          if (timer) clearTimeout(timer);
          if (terminationTimer) clearTimeout(terminationTimer);
          // No caller may send or signal this child after exit, even while its
          // queued telemetry remains collectible on the IPC channel.
          running.delete(entry);
          // Retire the broker port before death attribution awaits, so no
          // supervisor broadcast or response targets the exited process.
          const logTeardownFailure = (error: unknown) => {
            deps.log?.(
              `[executor ${order.slug}] broker teardown failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          };
          const drained = attachment.drainAfterExit?.(teardownTimeoutMs).catch(logTeardownFailure);
          // An outcome the child sent just before exiting may still be queued
          // on the channel.  Death attribution and the terminal outcome must
          // both read it at one boundary: after the drain settles.
          await (drained ?? Promise.resolve(attachment.close()).catch(logTeardownFailure));
          let reason = outcome?.reason;
          const heapExhaustion = code === 134 || signal === 'SIGABRT';
          const unexpectedKill = signal === 'SIGKILL' && !entry.terminationRequested && outcome === undefined;
          if (heapExhaustion && outcome === undefined) {
            reason = 'executor exited from V8 heap exhaustion';
            const latest = child.pid === undefined ? undefined : deps.latestMemory?.(child.pid);
            await deps.rootEvents.emit({
              type: 'process_death_attributed',
              process: 'executor-child',
              pid: child.pid ?? -1,
              slug: order.slug,
              signal,
              code,
              cause: 'heap-exhaustion',
              ...(latest === undefined ? {} : { lastRss: latest.rss, lastRssAt: latest.at.toISOString() }),
            });
          } else if (unexpectedKill) {
            const evidence = await (deps.readOomEvidence ?? readOomEvidence)(
              { pid: child.pid ?? -1, windowStart: startedAt },
              deps.journalRunner,
            );
            const latest = child.pid === undefined ? undefined : deps.latestMemory?.(child.pid);
            const common = {
              type: 'process_death_attributed' as const,
              process: 'executor-child' as const,
              pid: child.pid ?? -1,
              slug: order.slug,
              signal,
              code,
              ...(latest === undefined ? {} : { lastRss: latest.rss, lastRssAt: latest.at.toISOString() }),
            };
            const attribution = deathAttributionFromOomEvidence(evidence);
            await deps.rootEvents.emit({ ...common, ...attribution });
            if (attribution.cause === 'oom-kill') {
              reason = `${attribution.killer} out-of-memory killer killed executor${latest ? `; last observed resident memory ${latest.rss}` : ''}`;
            } else if (attribution.cause === 'unexplained') {
              reason = `executor exited before outcome (signal SIGKILL; no out-of-memory record was found)${latest ? `; last observed resident memory ${latest.rss}` : ''}`;
            } else {
              reason = `executor exited before outcome (signal SIGKILL; ${attribution.reason})${latest ? `; last observed resident memory ${latest.rss}` : ''}`;
            }
          }
          reason ??= `executor exited before outcome (code ${code ?? 'null'}, signal ${signal ?? 'none'})`;
          resolve(await finish(outcome ?? errorOutcome(order, reason)));
        })();
      });
    });
    const rejectHandshake = (reason: string, actualProtocolVersion?: number): void => {
      if (handshake !== undefined) return;
      handshake = 'failed';
      handshakeFailure = reason;
      const restartRequested = deps.onProtocolMismatch?.() === true;
      protocolMismatchEvent = deps.rootEvents.emit({
        type: 'executor_protocol_mismatch',
        slug: order.slug,
        engineVersionId: launchedOrder.engineVersionId,
        expectedProtocolVersion: EXECUTOR_PROTOCOL_VERSION,
        ...(actualProtocolVersion === undefined ? {} : { actualProtocolVersion }),
        reason,
        restartRequested,
      });
      requestTermination();
    };
    timer = setTimeout(() => {
      if (handshake === undefined) {
        handshake = 'missing';
        handshakeFailure = 'executor missing startup handshake';
        requestTermination();
      }
    }, startTimeoutMs);
    child.on('message', (raw?: unknown) => {
      const parsed = parseExecutorMessage(raw);
      if (parsed.kind === 'malformed') {
        deps.log?.(`[executor ${order.slug}] malformed child message: ${parsed.reason}`);
        if (handshake === undefined) {
          rejectHandshake(`malformed executor startup handshake: ${parsed.reason}`);
        }
        return;
      }
      const message = parsed.message;
      if (message.kind === 'hello' && handshake === undefined) {
        if (message.protocolVersion !== EXECUTOR_PROTOCOL_VERSION) {
          rejectHandshake(
            `executor protocol mismatch: expected ${EXECUTOR_PROTOCOL_VERSION}, received ${message.protocolVersion}`,
            message.protocolVersion,
          );
          return;
        }
        handshake = 'accepted';
        const trace =
          message.otelProjection && deps.acceptOtelProjection !== undefined
            ? deps.acceptOtelProjection?.(order.slug, launchedOrder)
            : undefined;
        childProjectionPending = trace !== undefined;
        if (trace === undefined) attachment.useSupervisorOtel?.();
        void recordPublished.then(() => {
          // The handshake permits work only once the live child is durably
          // pinned.  Do not send after a record failure or an early exit.
          if (recordFailure || ended || workOrderSent) return;
          workOrderSent = true;
          child.send({
            kind: 'work-order',
            order: launchedOrder,
            ...(launchedOrder.effectiveConcurrency === undefined
              ? {}
              : { effectiveConcurrency: launchedOrder.effectiveConcurrency }),
            ...(trace === undefined ? {} : { otelProjection: { trace } }),
          } satisfies ExecutorMessage);
        });
        return;
      }
      if (message.kind === 'otel-projection') {
        if (!childProjectionPending) return;
        childProjectionPending = false;
        if (!message.started || attachment.confirmOtelProjection?.() !== true) attachment.useSupervisorOtel?.();
        return;
      }
      if (message.kind === 'outcome') {
        if (outcome) {
          deps.log?.(`[executor ${order.slug}] ignored duplicate outcome`);
          return;
        }
        outcome = message.outcome;
        // After exit the drain owns teardown: closing here would detach the
        // broker before the telemetry queued behind this outcome arrives.
        if (ended) return;
        // Close the supervisor visualizer while the child still owns its
        // feature persister; shutdown-time renderer errors must be durable.
        void Promise.resolve(attachment.close()).finally(() => {
          if (ended) return;
          child.send({ kind: 'stop', reason: 'supervisor visualizer closed' });
          void delay(teardownTimeoutMs).then(() => {
            if (!ended) requestTermination();
          });
        });
      }
    });
    const result = await done;
    if (recordFailure) return errorOutcome(order, `could not publish executor record: ${recordFailure.message}`);
    await protocolMismatchEvent;
    if (handshake === 'failed' && !useSupervisorBuild) {
      const reason = handshakeFailure ?? 'executor protocol handshake failed';
      return launch(order, true, reason);
    }
    if (handshake === 'failed' && useSupervisorBuild) {
      return errorOutcome(
        order,
        `${priorFailure ?? 'executor handshake failed'}; supervisor-build relaunch handshake failed: ${handshakeFailure ?? 'unknown handshake failure'}`,
      );
    }
    if (handshake === 'missing') return errorOutcome(order, handshakeFailure ?? 'executor missing startup handshake');
    return result;
  };

  return {
    async execute(order) {
      // Dispatch lifecycle belongs to the claim, not a particular fork. A
      // protocol fallback may launch twice, but the durable daemon ledger must
      // still contain exactly one start/end pair for that claim.
      const tier = order.tier === undefined ? {} : { tier: order.tier };
      const worktreePath = join(deps.projectRoot, '.worktrees', order.slug);
      const kind = classifyDispatchKind({
        wasExisting: existsSync(worktreePath),
        rekickSignal: existsSync(join(worktreePath, '.pipeline', 'REKICK')),
      });
      await deps.rootEvents.emit({
        type: 'feature_dispatch_started',
        slug: order.slug,
        kind,
        ...tier,
        engineVersionId: order.engineVersionId,
        ...(order.pinFallbackReason === undefined ? {} : { pinFallbackReason: order.pinFallbackReason }),
      });
      // The child's own dispatch end (which carries the halt classification)
      // is dropped at the broker because this lifecycle is supervisor-owned,
      // so the supervisor must recover the halting step itself. The broker
      // forwards the child's feature-scope events here tagged with the slug.
      let haltingStep: string | undefined;
      const onLoopHalt = (event: ConductorEvent) => {
        if (event.type === 'loop_halt' && forwardedFeatureOf(event) === order.slug) haltingStep = event.step;
      };
      deps.rootEvents.on('loop_halt', onLoopHalt);
      // Fork and broker construction are process boundaries too.  Preserve the
      // dispatch pair even when either fails synchronously before a child can
      // report an outcome; otherwise a durable start record would have no
      // matching collection record.
      let result: FeatureExecutionOutcome;
      try {
        result = await launch(order, false);
      } catch (error) {
        result = errorOutcome(order, error instanceof Error ? error.message : String(error));
      } finally {
        deps.rootEvents.off('loop_halt', onLoopHalt);
      }
      const outcome = result.status === 'done' ? 'complete' : result.status === 'halted' ? 'halted' : 'terminated';
      await deps.rootEvents.emit({
        type: 'feature_dispatch_ended',
        slug: order.slug,
        outcome,
        ...tier,
        ...(outcome === 'halted'
          ? {
              haltClass: await readHaltSidecarClassification(join(deps.projectRoot, '.worktrees', order.slug)),
              step: haltingStep ?? 'unknown',
            }
          : {}),
      });
      return result;
    },
    requestYield(slug) {
      const entry = [...running].find((candidate) => candidate.order.slug === slug);
      return entry?.child.send({ kind: 'yield' }) ?? false;
    },
    runningChildren() {
      return [...running].flatMap(({ child, order }) =>
        child.pid === undefined ? [] : [{ pid: child.pid, slug: order.slug }],
      );
    },
    async stopAll() {
      if (stopAllPromise) return stopAllPromise;
      const children = [...running];
      if (children.length === 0) return;
      stopAllPromise = (async () => {
        for (const entry of children) {
          entry.terminationRequested = true;
          entry.child.send({ kind: 'stop', reason: 'supervisor shutdown' });
        }
        // The supervisor gives every concurrently draining executor a full
        // teardown allowance.  This matches its lock-release budget and
        // avoids killing a healthy later child merely because an earlier one
        // consumed the first slice of the shutdown window.
        await delay(teardownTimeoutMs * children.length);
        for (const entry of children) {
          // A cooperative child may have exited during the grace period.
          // SIGKILL only children still owned by this adapter, then report
          // completion so the daemon can continue its bounded lock drain.
          if (running.has(entry)) entry.child.kill('SIGKILL');
        }
      })();
      return stopAllPromise;
    },
  };
}
