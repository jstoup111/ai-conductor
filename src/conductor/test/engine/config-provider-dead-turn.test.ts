// Covers: task:1
import { describe, expect, it } from 'vitest';

import { resolveProviderDeadTurnConfig, validateConfig } from '../../src/engine/config.js';

describe('provider_dead_turn configuration', () => {
  it('defaults the warning threshold and sampler values from an end threshold', () => {
    expect(resolveProviderDeadTurnConfig({ provider_dead_turn: { end_after_minutes: 45 } })).toEqual({
      enabled: true,
      warn_after_minutes: 22.5,
      end_after_minutes: 45,
      max_cpu_percent: 1,
      poll_seconds: 60,
    });
  });

  it('is disabled when the block is absent or has neither threshold', () => {
    expect(resolveProviderDeadTurnConfig({})).toEqual({ enabled: false });
    expect(resolveProviderDeadTurnConfig({ provider_dead_turn: { max_cpu_percent: 10, poll_seconds: 30 } })).toEqual({
      enabled: false,
    });
  });

  it.each([
    { warn_after_minutes: 30, end_after_minutes: 30 },
    { warn_after_minutes: 31, end_after_minutes: 30 },
  ])('rejects a warning threshold that is not below the end threshold', (provider_dead_turn) => {
    const result = validateConfig({ provider_dead_turn });

    expect(result).toMatchObject({
      ok: false,
      error: {
        type: 'validation_error',
        message: expect.stringContaining('provider_dead_turn.warn_after_minutes'),
      },
    });
  });

  it('keeps a configured warning threshold without an end threshold', () => {
    expect(resolveProviderDeadTurnConfig({ provider_dead_turn: { warn_after_minutes: 15 } })).toEqual({
      enabled: true,
      warn_after_minutes: 15,
      end_after_minutes: undefined,
      max_cpu_percent: 1,
      poll_seconds: 60,
    });
  });

  // Covers: task:2
  it.each([
    ['warn_after_minutes', 0],
    ['warn_after_minutes', -1],
    ['warn_after_minutes', '30'],
    ['warn_after_minutes', Number.POSITIVE_INFINITY],
    ['end_after_minutes', 0],
    ['end_after_minutes', -1],
    ['end_after_minutes', '30'],
    ['end_after_minutes', Number.NaN],
  ])('rejects invalid %s thresholds', (key, value) => {
    const result = validateConfig({ provider_dead_turn: { [key]: value } });

    expect(result).toMatchObject({
      ok: false,
      error: { type: 'validation_error', message: expect.stringContaining(`provider_dead_turn.${key}`) },
    });
  });

  // Covers: task:2
  it.each([0, -1, 101])('rejects invalid max_cpu_percent values', (max_cpu_percent) => {
    expect(validateConfig({ provider_dead_turn: { warn_after_minutes: 10, max_cpu_percent } })).toMatchObject({
      ok: false,
      error: { type: 'validation_error', message: expect.stringContaining('provider_dead_turn.max_cpu_percent') },
    });
  });

  // Covers: task:2
  it('accepts a max_cpu_percent of 100', () => {
    expect(validateConfig({ provider_dead_turn: { warn_after_minutes: 10, max_cpu_percent: 100 } })).toMatchObject({
      ok: true,
    });
  });

  // Covers: task:2
  it.each([0, -1, '60'])('rejects invalid poll_seconds values', (poll_seconds) => {
    expect(validateConfig({ provider_dead_turn: { warn_after_minutes: 10, poll_seconds } })).toMatchObject({
      ok: false,
      error: { type: 'validation_error', message: expect.stringContaining('provider_dead_turn.poll_seconds') },
    });
  });

  it('rejects a poll interval beyond Node timer range and accepts its boundary', () => {
    expect(
      validateConfig({ provider_dead_turn: { warn_after_minutes: 40_000, poll_seconds: 2_147_484 } }),
    ).toMatchObject({
      ok: false,
      error: { type: 'validation_error', message: expect.stringContaining('provider_dead_turn.poll_seconds') },
    });
    expect(
      validateConfig({ provider_dead_turn: { warn_after_minutes: 40_000, poll_seconds: 2_147_483 } }),
    ).toMatchObject({
      ok: true,
    });
  });

  // Covers: task:2
  it.each([
    { warn_after_minutes: 10, poll_seconds: 601 },
    { end_after_minutes: 20, poll_seconds: 601 },
  ])('rejects a poll interval longer than the warning threshold', (provider_dead_turn) => {
    expect(validateConfig({ provider_dead_turn })).toMatchObject({
      ok: false,
      error: { type: 'validation_error', message: expect.stringContaining('provider_dead_turn.poll_seconds') },
    });
  });

  it.each([{ warn_after_minutes: 0.5 }, { end_after_minutes: 1 }])(
    'rejects a defaulted poll interval longer than the resolved warning threshold',
    (provider_dead_turn) => {
      expect(validateConfig({ provider_dead_turn })).toMatchObject({
        ok: false,
        error: { type: 'validation_error', message: expect.stringContaining('provider_dead_turn.poll_seconds') },
      });
    },
  );

  // Covers: task:2
  it('uses the shared unknown-key message shape', () => {
    const deadTurn = validateConfig({ provider_dead_turn: { warn_after_minutes: 10, extra: true } });
    const buildProgress = validateConfig({ build_progress: { quiet_minutes: 10, extra: true } });

    expect(deadTurn).toMatchObject({ ok: false, error: { type: 'validation_error' } });
    expect(buildProgress).toMatchObject({ ok: false, error: { type: 'validation_error' } });
    expect(
      (deadTurn as { error: { message: string } }).error.message.replace('provider_dead_turn', 'build_progress'),
    ).toBe((buildProgress as { error: { message: string } }).error.message);
  });
});
