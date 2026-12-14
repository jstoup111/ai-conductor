import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeadTurnMonitor, type DeadTurnObservation } from '../../src/engine/dead-turn-monitor.js';

const enabled = (overrides: Partial<{ warn_after_minutes: number; end_after_minutes: number | undefined; max_cpu_percent: number; poll_seconds: number }> = {}) => ({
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
});
