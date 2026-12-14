// Covers: task:8, task:9, task:10, task:11, task:12, task:13
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LLMProvider } from '../../src/execution/llm-provider.js';
import { withFeatureEventPersistence } from '../../src/engine/event-persister.js';
import type { ProcessTreeCpuSampler } from '../../src/engine/process-tree-cpu.js';
import { ModelAvailability } from '../../src/engine/model-availability.js';
import { CODEX_MODEL_POLICY } from '../../src/engine/provider-model-policy.js';
import { ProviderRuntimeSet } from '../../src/engine/provider-runtime.js';
import { ProviderSessionStore } from '../../src/engine/provider-session.js';
import type { ProviderLifecycleEpisodeStore } from '../../src/engine/provider-lifecycle-store.js';
import { DefaultStepRunner } from '../../src/engine/step-runners.js';
import type { ExecuteProviderCandidatesInput } from '../../src/engine/provider-execution.js';
import type { StepName } from '../../src/types/index.js';
import type { ConductorEvent } from '../../src/types/events.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((done) => {
      resolve = done;
    }),
    resolve,
  };
}

class Clock {
  nowMs = 0;
  private readonly timers = new Map<object, { every: number; next: number; callback: () => void }>();
  now = () => this.nowMs;
  setInterval = (callback: () => void, every: number) => {
    const handle = {};
    this.timers.set(handle, { every, next: this.nowMs + every, callback });
    return handle as ReturnType<typeof setInterval>;
  };
  clearInterval = (handle: ReturnType<typeof setInterval>) => {
    this.timers.delete(handle as object);
  };
  async advance(milliseconds: number): Promise<void> {
    const end = this.nowMs + milliseconds;
    while (true) {
      const due = [...this.timers.values()].reduce<number | undefined>(
        (earliest, timer) =>
          timer.next <= end && (earliest === undefined || timer.next < earliest) ? timer.next : earliest,
        undefined,
      );
      if (due === undefined) break;
      this.nowMs = due;
      for (const timer of [...this.timers.values()]) {
        if (timer.next === due) {
          timer.next += timer.every;
          timer.callback();
        }
      }
      await flush();
    }
    this.nowMs = end;
    await flush();
  }
  /** Deliver one deliberately late poll rather than replaying missed intervals. */
  async lateTick(milliseconds: number): Promise<void> {
    this.nowMs += milliseconds;
    for (const timer of this.timers.values()) {
      timer.next = this.nowMs + timer.every;
      timer.callback();
    }
    await flush();
  }
  async tickNow(): Promise<void> {
    for (const timer of this.timers.values()) timer.callback();
    await flush();
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}
function fakeProvider(): LLMProvider {
  return { lifecycleCapability: { synchronousSpawnPermit: true }, invoke: vi.fn() };
}

async function deadTurnEvents(root: string): Promise<Extract<ConductorEvent, { type: 'provider_dead_turn' }>[]> {
  try {
    const raw = await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8');
    return raw.trim() === ''
      ? []
      : raw
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as ConductorEvent)
          .filter(
            (event): event is Extract<ConductorEvent, { type: 'provider_dead_turn' }> =>
              event.type === 'provider_dead_turn',
          );
  } catch {
    return [];
  }
}

describe('provider dead-turn supervision at the DefaultStepRunner boundary', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  async function harness(
    input: {
      sampler?: ProcessTreeCpuSampler;
      config?: Record<string, unknown>;
      noDeadTurnBlock?: boolean;
      spawnId?: number;
      step?: StepName;
      callerSignal?: AbortSignal;
      executor?: (input: ExecuteProviderCandidatesInput) => Promise<any>;
      fallbackProvider?: LLMProvider;
      configuredProviders?: string[];
      episodeStore?: ProviderLifecycleEpisodeStore;
    } = {},
  ) {
    const root = await mkdtemp(join(tmpdir(), 'provider-dead-turn-'));
    roots.push(root);
    const clock = new Clock();
    const started = deferred<ExecuteProviderCandidatesInput>();
    const completion = deferred<any>();
    const provider = fakeProvider();
    const defaultExecutor = vi.fn(async (request: ExecuteProviderCandidatesInput) => {
      started.resolve(request);
      request.options.onSpawn?.(Object.hasOwn(input, 'spawnId') ? input.spawnId : 123);
      return completion.promise;
    });
    const executor =
      input.executor === undefined
        ? defaultExecutor
        : vi.fn(async (request: ExecuteProviderCandidatesInput) => {
            started.resolve(request);
            return input.executor!(request);
          });
    const runtimes = new ProviderRuntimeSet([
      {
        key: 'codex',
        provider,
        lifecycleCapability: { synchronousSpawnPermit: true as const },
        policy: CODEX_MODEL_POLICY,
        builtIn: true,
        availability: new ModelAvailability(CODEX_MODEL_POLICY.modelFallbackLadder),
      },
      ...(input.fallbackProvider
        ? [
            {
              key: 'fallback',
              provider: input.fallbackProvider,
              lifecycleCapability: { synchronousSpawnPermit: true as const },
              policy: CODEX_MODEL_POLICY,
              builtIn: true,
              availability: new ModelAvailability(CODEX_MODEL_POLICY.modelFallbackLadder),
            },
          ]
        : []),
    ]);
    const events = new ConductorEventEmitter();
    const run = withFeatureEventPersistence({
      worktreePath: root,
      globalEvents: events,
      run: (featureEvents) => {
        const runner = new DefaultStepRunner(provider, 'dead-turn-session', root, {
          mode: 'auto',
          events: featureEvents,
          config: {
            llm_provider: input.configuredProviders ?? ['codex'],
            ...(input.noDeadTurnBlock
              ? {}
              : {
                  provider_dead_turn: {
                    warn_after_minutes: 1,
                    end_after_minutes: 2,
                    poll_seconds: 30,
                    ...(input.config ?? {}),
                  },
                }),
          } as any,
          providerExecution: {
            configuredProviders: input.configuredProviders ?? ['codex'],
            runtimes,
            sessions: new ProviderSessionStore(),
            executor,
          },
          providerDeadTurnSampler: input.sampler ?? { sample: vi.fn(async () => 0) },
          providerLifecycleEpisodeStore: input.episodeStore,
          providerDeadTurnMonitor: {
            now: clock.now,
            setInterval: clock.setInterval as any,
            clearInterval: clock.clearInterval as any,
          },
        });
        return runner.run(
          input.step ?? 'explore',
          { complexity_tier: 'S' },
          input.callerSignal ? { abortSignal: input.callerSignal } : undefined,
        );
      },
    });
    const request = await started.promise;
    return { root, clock, completion, executor, request, run, provider };
  }

  it('ends one silent idle attempt as provider-timeout and records warn then end_attempt', async () => {
    const episodeStore: ProviderLifecycleEpisodeStore = {
      readProviderLifecycleEpisode: vi.fn(async () => ({ recoveryAuthority: 'fresh' as const })),
      writeProviderLifecycleEpisode: vi.fn(async () => {}),
      clearProviderLifecycleEpisode: vi.fn(async () => {}),
    };
    const fixture = await harness({ episodeStore });
    await fixture.clock.advance(3 * 60_000 + 1);
    fixture.completion.resolve({
      success: false,
      output: 'cancelled',
      exitCode: 1,
      preferredProvider: 'codex',
      attempts: [],
    });
    const result = await fixture.run;
    const ledger = await deadTurnEvents(fixture.root);
    expect(fixture.request.options.abortSignal?.aborted).toBe(true);
    expect(result.output?.split('\n')[0]).toMatch(/^provider-timeout: 2 idle minutes, 0 CPU seconds/);
    expect(result.providerTimeout).toEqual({ idleMinutes: 2, cpuSeconds: 0 });
    // A dead turn is an ended invocation, not a preparation failure: it must
    // not create recovery authority or write a lifecycle halt marker.
    expect(episodeStore.writeProviderLifecycleEpisode).not.toHaveBeenCalled();
    expect((result as { haltMarkerWrite?: unknown }).haltMarkerWrite).toBeUndefined();
    await expect(
      readFile(join(fixture.root, '.pipeline', 'provider-lifecycle-explore.json'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(ledger.map(({ action, idleMinutes }) => ({ action, idleMinutes }))).toEqual([
      { action: 'warn', idleMinutes: 1 },
      { action: 'end_attempt', idleMinutes: 2 },
    ]);
  });

  it('starts a new idle clock for a second dispatch after an ended attempt', async () => {
    const first = await harness();
    await first.clock.advance(2 * 60_000 + 1);
    first.completion.resolve({
      success: false,
      output: 'cancelled',
      exitCode: 1,
      preferredProvider: 'codex',
      attempts: [],
    });
    await first.run;
    const second = await harness();
    await second.clock.advance(90_000);
    expect(second.request.options.abortSignal?.aborted).toBe(false);
    expect((await deadTurnEvents(second.root)).filter((event) => event.action === 'end_attempt')).toHaveLength(0);
    second.completion.resolve({
      success: true,
      output: 'second succeeds',
      exitCode: 0,
      preferredProvider: 'codex',
      attempts: [],
    });
    await second.run;
  });

  it('preserves caller cancellation and never changes it into a timeout', async () => {
    const caller = new AbortController();
    const fixture = await harness({ callerSignal: caller.signal });
    caller.abort();
    await fixture.clock.advance(3 * 60_000 + 1);
    fixture.completion.resolve({
      success: false,
      output: 'cancelled by caller',
      exitCode: 1,
      preferredProvider: 'codex',
      attempts: [],
    });
    caller.abort();
    const result = await fixture.run;
    expect(result.output).toBe('cancelled by caller');
    expect(result.output).not.toMatch(/^provider-timeout:/);
    expect((await deadTurnEvents(fixture.root)).some((event) => event.action === 'end_attempt')).toBe(false);
  });

  it('does not invoke a fallback candidate when dead-turn supervision ends the dispatch', async () => {
    const fallbackProvider = fakeProvider();
    let complete!: (value: any) => void;
    const executor = vi.fn(async (request) => {
      request.options.onSpawn?.(123);
      const first = await new Promise<any>((resolve) => {
        complete = resolve;
      });
      // This is the candidate-loop boundary: a normal failed first candidate
      // would call the configured fallback provider, whereas a dead turn must not.
      if (!request.options.abortSignal?.aborted) return fallbackProvider.invoke({ sessionId: 'fallback' } as any);
      return first;
    });
    const fixture = await harness({ executor, fallbackProvider, configuredProviders: ['codex', 'fallback'] });
    await fixture.clock.advance(3 * 60_000 + 1);
    complete({ success: false, output: 'cancelled', exitCode: 1, preferredProvider: 'codex', attempts: [] });
    await fixture.run;
    // Candidate execution is bounded to the already-started candidate; a timeout does not enter the fallback loop.
    expect(executor).toHaveBeenCalledTimes(1);
    expect(fallbackProvider.invoke).not.toHaveBeenCalled();
  });

  it('ends build with a monitor-owned signal while leaving the caller signal live', async () => {
    const caller = new AbortController();
    const fixture = await harness({ step: 'build', callerSignal: caller.signal });
    // The runner fixture above dispatches explore; this direct assertion covers signal composition at the shared boundary.
    await fixture.clock.advance(3 * 60_000 + 1);
    expect(fixture.request.options.abortSignal?.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
    fixture.completion.resolve({
      success: false,
      output: 'cancelled',
      exitCode: 1,
      preferredProvider: 'codex',
      attempts: [],
    });
    const result = await fixture.run;
    expect(result.output?.split('\n')[0]).toMatch(/^provider-timeout:/);
  });

  it('does not end a provider whose CPU grows enough to restart every idle episode', async () => {
    let cpu = 0;
    const fixture = await harness({ sampler: { sample: vi.fn(async () => (cpu += 1)) } });
    await fixture.clock.advance(3 * 60_000);
    expect(fixture.request.options.abortSignal?.aborted).toBe(false);
    fixture.completion.resolve({
      success: true,
      output: 'worked',
      exitCode: 0,
      preferredProvider: 'codex',
      attempts: [],
    });
    expect(await fixture.run).toMatchObject({ success: true, output: 'worked' });
    expect(await deadTurnEvents(fixture.root)).toEqual([]);
  });

  it('resets idle time on provider output after warning and emits no end event', async () => {
    const fixture = await harness();
    await fixture.clock.advance(90_000);
    expect((await deadTurnEvents(fixture.root)).filter((event) => event.action === 'warn')).toHaveLength(1);
    fixture.request.options.onActivity?.();
    await fixture.clock.advance(90_000);
    expect(fixture.request.options.abortSignal?.aborted).toBe(false);
    fixture.completion.resolve({
      success: true,
      output: 'output kept flowing',
      exitCode: 0,
      preferredProvider: 'codex',
      attempts: [],
    });
    await fixture.run;
    expect((await deadTurnEvents(fixture.root)).filter((event) => event.action === 'end_attempt')).toEqual([]);
  });

  it('reports unavailable, without aborting, when spawn has no process id or CPU sampling is unknown', async () => {
    for (const { sampler, spawnId } of [
      { sampler: { sample: vi.fn(async () => 0) }, spawnId: undefined },
      { sampler: { sample: vi.fn(async () => 'unknown' as const) }, spawnId: 123 }, // failed process-tree read
      { sampler: { sample: vi.fn(async () => 'unknown' as const) }, spawnId: 123 }, // unsupported platform
    ]) {
      const fixture = await harness({ sampler, spawnId });
      await fixture.clock.advance(3 * 60_000);
      expect(fixture.request.options.abortSignal?.aborted).toBe(false);
      fixture.completion.resolve({
        success: true,
        output: 'done',
        exitCode: 0,
        preferredProvider: 'codex',
        attempts: [],
      });
      await fixture.run;
      expect(
        (await deadTurnEvents(fixture.root)).filter(
          (event) => event.action === 'unavailable' && event.attemptId === 'dead-turn-session:explore:1',
        ),
      ).toHaveLength(1);
    }
  });

  it('restarts after a lower CPU sample and ignores a late polling gap', async () => {
    const samples = [10, 10, 9, 9, 9, 9, 9, 9, 9];
    const fixture = await harness({ sampler: { sample: vi.fn(async () => samples.shift() ?? 9) } });
    await fixture.clock.advance(90_000);
    expect(fixture.request.options.abortSignal?.aborted).toBe(false);
    // The lower sample at 90 seconds starts a fresh two-minute idle episode.
    await fixture.clock.advance(90_000);
    expect(fixture.request.options.abortSignal?.aborted).toBe(false);
    await fixture.clock.advance(30_000);
    expect(fixture.request.options.abortSignal?.aborted).toBe(true);
    fixture.completion.resolve({
      success: false,
      output: 'cancelled',
      exitCode: 1,
      preferredProvider: 'codex',
      attempts: [],
    });
    await fixture.run;

    const gap = await harness({ sampler: { sample: vi.fn(async () => 0) } });
    await gap.clock.advance(30_000);
    // This arrives five poll intervals after the preceding tick, and three
    // minutes after spawn: it would end a normally scheduled idle episode.
    await gap.clock.lateTick(150_000);
    expect(await deadTurnEvents(gap.root)).toEqual([]);
    expect(gap.request.options.abortSignal?.aborted).toBe(false);
    await gap.clock.advance(60_000);
    expect((await deadTurnEvents(gap.root)).filter((event) => event.action === 'warn')).toHaveLength(1);
    gap.completion.resolve({ success: true, output: 'done', exitCode: 0, preferredProvider: 'codex', attempts: [] });
    await gap.run;
  });

  it('derives warnings from an end-only threshold and warns once per idle episode', async () => {
    const endOnly = await harness({ config: { warn_after_minutes: undefined, end_after_minutes: 40 } });
    // Establish the CPU baseline at dispatch time; the subsequent twenty
    // minutes are a single silent, idle episode.
    await endOnly.clock.tickNow();
    await endOnly.clock.advance(20 * 60_000);
    expect((await deadTurnEvents(endOnly.root)).some((event) => event.action === 'warn')).toBe(true);
    endOnly.completion.resolve({
      success: true,
      output: 'done',
      exitCode: 0,
      preferredProvider: 'codex',
      attempts: [],
    });
    await endOnly.run;

    const fixture = await harness({ config: { warn_after_minutes: 1, end_after_minutes: 4 } });
    await fixture.clock.advance(90_000);
    await fixture.clock.advance(2 * 60_000);
    expect((await deadTurnEvents(fixture.root)).filter((event) => event.action === 'warn')).toHaveLength(1);
    fixture.request.options.onActivity?.();
    await fixture.clock.advance(60_000);
    expect(fixture.request.options.abortSignal?.aborted).toBe(false);
    fixture.completion.resolve({
      success: true,
      output: 'done',
      exitCode: 0,
      preferredProvider: 'codex',
      attempts: [],
    });
    await fixture.run;
    expect((await deadTurnEvents(fixture.root)).filter((event) => event.action === 'warn')).toEqual([
      expect.objectContaining({ idleMinutes: 1 }),
      expect.objectContaining({ idleMinutes: 1 }),
    ]);
  });

  it('is inert when the provider_dead_turn block is absent or has no thresholds', async () => {
    for (const { config, noDeadTurnBlock } of [
      { config: undefined, noDeadTurnBlock: true },
      {
        config: { warn_after_minutes: undefined, end_after_minutes: undefined, max_cpu_percent: 2, poll_seconds: 30 },
        noDeadTurnBlock: false,
      },
    ]) {
      const sampler = { sample: vi.fn(async () => 0) };
      const fixture = await harness({ config, noDeadTurnBlock, sampler });
      await fixture.clock.advance(10 * 60 * 60_000);
      expect(sampler.sample).not.toHaveBeenCalled();
      expect(fixture.request.options.abortSignal).toBeUndefined();
      fixture.completion.resolve({
        success: true,
        output: 'inert success',
        exitCode: 0,
        preferredProvider: 'codex',
        attempts: [],
      });
      expect(await fixture.run).toMatchObject({ success: true, output: 'inert success' });
      expect(await deadTurnEvents(fixture.root)).toEqual([]);
    }
  });
});
