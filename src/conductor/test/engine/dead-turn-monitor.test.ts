import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeadTurnMonitor, type DeadTurnObservation } from '../../src/engine/dead-turn-monitor.js';

const enabled = (
  overrides: Partial<{
    warn_after_minutes: number;
    end_after_minutes: number | undefined;
    max_cpu_percent: number;
    poll_seconds: number;
  }> = {},
) => ({
  enabled: true as const,
  warn_after_minutes: 1,
  end_after_minutes: 2,
  max_cpu_percent: 1,
  poll_seconds: 60,
  ...overrides,
});

function createMonitor(samples: readonly (number | 'unknown')[], config = enabled()) {
  const queuedSamples = [...samples];
  const events: DeadTurnObservation[] = [];
  const onEndAttempt = vi.fn();
  const sampler = { sample: vi.fn(async () => queuedSamples.shift() ?? 0) };
  const monitor = new DeadTurnMonitor({ config, sampler, onEvent: (event) => events.push(event), onEndAttempt });
  return { monitor, events, onEndAttempt, sampler };
}

afterEach(() => vi.useRealTimers());

describe('DeadTurnMonitor', () => {
  // Covers: task:7
  it('warns before ending a silent idle invocation once', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T00:00:00Z'));
    const { monitor, events, onEndAttempt } = createMonitor([0, 0]);

    monitor.spawned(42);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events).toMatchObject([{ action: 'warn', idleMinutes: 1 }]);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(events.map(({ action }) => action)).toEqual(['warn', 'end_attempt']);
    expect(onEndAttempt).toHaveBeenCalledOnce();
  });

  // Covers: task:7
  it('restarts idle time for output, meaningful CPU growth, and a lower CPU sample', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T00:00:00Z'));
    const { monitor, events, onEndAttempt } = createMonitor([0, 1, 1, 0, 0]);
    monitor.spawned(42);
    await vi.advanceTimersByTimeAsync(60_000); // baseline and warning at one minute
    monitor.activity();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(30_000); // CPU growth resets
    await vi.advanceTimersByTimeAsync(60_000); // unchanged sample warns
    await vi.advanceTimersByTimeAsync(60_000); // lower sample resets

    expect(onEndAttempt).not.toHaveBeenCalled();
    expect(events.filter(({ action }) => action === 'warn')).toHaveLength(2);
  });

  // Covers: task:7
  it('does not sample before spawn and stop prevents later callbacks', async () => {
    vi.useFakeTimers();
    const { monitor, events, sampler } = createMonitor([0, 0]);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(sampler.sample).not.toHaveBeenCalled();
    monitor.spawned(42);
    monitor.stop();
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(sampler.sample).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  // Covers: task:7
  it('never ends when only a warning threshold is configured', async () => {
    vi.useFakeTimers();
    const { monitor, events, onEndAttempt } = createMonitor([0, 0, 0], enabled({ end_after_minutes: undefined }));
    monitor.spawned(42);
    await vi.advanceTimersByTimeAsync(3 * 60_000);

    expect(events.filter(({ action }) => action === 'warn')).toHaveLength(1);
    expect(onEndAttempt).not.toHaveBeenCalled();
  });

  // Covers: task:9, task:10, task:11, task:12
  it('treats unknown CPU evidence as activity and reports its unavailability once', async () => {
    vi.useFakeTimers();
    const events: DeadTurnObservation[] = [];
    const onEndAttempt = vi.fn();
    const monitor = new DeadTurnMonitor({
      config: enabled(),
      sampler: { sample: vi.fn(async () => 'unknown' as const) },
      onEvent: (event) => events.push(event),
      onEndAttempt,
    });
    monitor.spawned(42);

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(onEndAttempt).not.toHaveBeenCalled();
    expect(events.map(({ action }) => action)).toEqual(['unavailable']);
  });

  // Covers: task:9, task:11
  it('reports an unavailable monitor once when spawn has no process identity', async () => {
    vi.useFakeTimers();
    const { monitor, events, onEndAttempt, sampler } = createMonitor([0]);
    monitor.spawned(undefined);

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(sampler.sample).not.toHaveBeenCalled();
    expect(onEndAttempt).not.toHaveBeenCalled();
    expect(events.map(({ action }) => action)).toEqual(['unavailable']);
  });

  // Covers: task:9
  it('starts a fresh CPU baseline when a fallback provider replaces the spawned process', async () => {
    vi.useFakeTimers();
    const { monitor, events, sampler } = createMonitor([10, 20, 20]);
    monitor.spawned(42);
    await vi.advanceTimersByTimeAsync(60_000);
    monitor.spawned(84);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(sampler.sample).toHaveBeenNthCalledWith(1, 42);
    expect(sampler.sample).toHaveBeenNthCalledWith(2, 84);
    expect(events).toEqual([]);
  });

  // Covers: task:10, task:12
  it('does not end a provider whose output begins a new idle episode', async () => {
    vi.useFakeTimers();
    const { monitor, events, onEndAttempt } = createMonitor([0, 0, 0, 0, 0], enabled());
    monitor.spawned(42);
    await vi.advanceTimersByTimeAsync(60_000);
    monitor.activity();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(events.filter(({ action }) => action === 'warn')).toHaveLength(2);
    expect(onEndAttempt).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events.map(({ action }) => action)).toEqual(['warn', 'warn', 'end_attempt']);
    expect(onEndAttempt).toHaveBeenCalledOnce();
  });

  // Covers: task:10
  it('does not warn or end while CPU growth reaches the configured activity share', async () => {
    vi.useFakeTimers();
    const { monitor, events, onEndAttempt } = createMonitor([1, 2, 3, 4], enabled({ max_cpu_percent: 1 }));
    monitor.spawned(42);
    await vi.advanceTimersByTimeAsync(4 * 60_000);

    expect(events).toEqual([]);
    expect(onEndAttempt).not.toHaveBeenCalled();
  });

  // Covers: task:9
  it('treats CPU growth in the first polling interval as activity', async () => {
    vi.useFakeTimers();
    // Spawn seeds a zero-second baseline, so this first observed CPU second
    // resets the clock instead of treating the process as idle since spawn.
    const { monitor, events, onEndAttempt } = createMonitor([1, 1, 1]);
    monitor.spawned(42);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events).toMatchObject([{ action: 'warn', idleMinutes: 1 }]);
    expect(onEndAttempt).not.toHaveBeenCalled();
  });

  // Covers: task:11
  it('resets after a late poll and takes that poll as a fresh baseline', async () => {
    let now = 0;
    let tick: (() => void) | undefined;
    const events: DeadTurnObservation[] = [];
    const onEndAttempt = vi.fn();
    const sampler = { sample: vi.fn(async () => 0) };
    const monitor = new DeadTurnMonitor({
      config: enabled(),
      sampler,
      onEvent: (event) => events.push(event),
      onEndAttempt,
      now: () => now,
      setInterval: ((callback: () => void) => {
        tick = callback;
        return {} as ReturnType<typeof setInterval>;
      }) as typeof setInterval,
      clearInterval: () => undefined,
    });
    monitor.spawned(42);
    now = 5 * 60_000;
    tick!();
    await Promise.resolve();

    expect(events).toEqual([]);
    expect(onEndAttempt).not.toHaveBeenCalled();
    now = 6 * 60_000;
    tick!();
    await Promise.resolve();
    expect(events).toMatchObject([{ action: 'warn', idleMinutes: 1 }]);
  });

  // Covers: task:7
  it('does not overlap CPU samples or restart a flat-CPU idle clock from a late result', async () => {
    let now = 0;
    let tick: (() => void) | undefined;
    let resolveFirst!: (sample: number) => void;
    const firstSample = new Promise<number>((resolve) => {
      resolveFirst = resolve;
    });
    const events: DeadTurnObservation[] = [];
    const onEndAttempt = vi.fn();
    const sampler = vi
      .fn()
      .mockImplementationOnce(() => firstSample)
      .mockResolvedValue(0);
    const monitor = new DeadTurnMonitor({
      config: enabled(),
      sampler: { sample: sampler },
      onEvent: (event) => events.push(event),
      onEndAttempt,
      now: () => now,
      setInterval: ((callback: () => void) => {
        tick = callback;
        return {} as ReturnType<typeof setInterval>;
      }) as typeof setInterval,
      clearInterval: () => undefined,
    });
    monitor.spawned(42);
    now = 60_000;
    tick!();
    now = 120_000;
    tick!();
    expect(sampler).toHaveBeenCalledTimes(1);
    resolveFirst(0);
    await Promise.resolve();
    now = 180_000;
    tick!();
    await Promise.resolve();
    now = 240_000;
    tick!();
    await Promise.resolve();

    expect(events.map(({ action }) => action)).toEqual(['warn', 'end_attempt']);
    expect(onEndAttempt).toHaveBeenCalledOnce();
  });

  // Covers: task:7, task:8
  it("discards a closing candidate's late CPU sample and starts a fresh fallback clock", async () => {
    let now = 0;
    let tick: (() => void) | undefined;
    let resolveFirst!: (sample: number) => void;
    const firstSample = new Promise<number>((resolve) => {
      resolveFirst = resolve;
    });
    const events: DeadTurnObservation[] = [];
    const onEndAttempt = vi.fn();
    const monitor = new DeadTurnMonitor({
      config: enabled(),
      sampler: {
        sample: vi
          .fn()
          .mockImplementationOnce(() => firstSample)
          .mockResolvedValue(0),
      },
      onEvent: (event) => events.push(event),
      onEndAttempt,
      now: () => now,
      setInterval: ((callback: () => void) => {
        tick = callback;
        return {} as ReturnType<typeof setInterval>;
      }) as typeof setInterval,
      clearInterval: () => undefined,
    });
    monitor.spawned(42, { provider: 'first', attemptId: 'attempt-1' });
    now = 60_000;
    tick!();
    monitor.candidateClosed();
    resolveFirst(0);
    await Promise.resolve();
    expect(events).toEqual([]);
    expect(onEndAttempt).not.toHaveBeenCalled();

    monitor.spawned(84, { provider: 'fallback', attemptId: 'attempt-1' });
    now = 120_000;
    tick!();
    await Promise.resolve();
    expect(events).toMatchObject([{ action: 'warn', idleMinutes: 1 }]);
  });

  // Covers: task:7, task:8, task:12
  it('starts the idle clock at spawn, warns at minute 20, and ends at minute 40', async () => {
    vi.useFakeTimers();
    const { monitor, events, onEndAttempt } = createMonitor(
      Array.from({ length: 40 }, () => 0),
      enabled({ warn_after_minutes: 20, end_after_minutes: 40 }),
    );
    monitor.spawned(42);
    await vi.advanceTimersByTimeAsync(19 * 60_000);
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events).toMatchObject([{ action: 'warn', idleMinutes: 20 }]);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(events.map(({ action, idleMinutes }) => ({ action, idleMinutes }))).toEqual([
      { action: 'warn', idleMinutes: 20 },
      { action: 'end_attempt', idleMinutes: 40 },
    ]);
    expect(onEndAttempt).toHaveBeenCalledOnce();
  });

  // Covers: task:8
  it('reports output time only for the current invocation', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T00:00:00Z'));
    const { monitor, events } = createMonitor([0, 0, 0]);
    monitor.spawned(42);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events[0]).not.toHaveProperty('lastOutputAt');
    monitor.activity();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events.at(-1)?.lastOutputAt).toBe(new Date(Date.now() - 60_000).toISOString());
    monitor.candidateClosed();
    monitor.spawned(84);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events.at(-1)).not.toHaveProperty('lastOutputAt');
  });
});
