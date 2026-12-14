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
});
