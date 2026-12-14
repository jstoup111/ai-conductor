// Covers: bound-repeated-rate-limit-waits-and-record-them-on
import { describe, expect, it } from 'vitest';
import {
  createRateLimitWaitBound,
  MAX_CONSECUTIVE_DATED_RATE_LIMIT_WAITS,
  MAX_CONSECUTIVE_UNDATED_RATE_LIMIT_WAITS,
} from '../../src/engine/rate-limit-wait-bound.js';

describe('rate-limit wait bound', () => {
  it('refuses the fourth undated wait and resets both counters after a non-rate-limited result', () => {
    const bound = createRateLimitWaitBound();

    expect(bound.recordRateLimited('undated')).toEqual({ allowed: true });
    expect(bound.recordRateLimited('undated')).toEqual({ allowed: true });
    expect(bound.recordRateLimited('undated')).toEqual({ allowed: true });
    expect(bound.recordRateLimited('undated')).toEqual({
      allowed: false,
      kind: 'undated',
      count: MAX_CONSECUTIVE_UNDATED_RATE_LIMIT_WAITS,
    });

    bound.recordNonRateLimited();

    expect(bound.recordRateLimited('undated')).toEqual({ allowed: true });
    expect(bound.recordRateLimited('undated')).toEqual({ allowed: true });
    expect(bound.recordRateLimited('undated')).toEqual({ allowed: true });
    expect(bound.recordRateLimited('undated')).toEqual({
      allowed: false,
      kind: 'undated',
      count: MAX_CONSECUTIVE_UNDATED_RATE_LIMIT_WAITS,
    });
  });

  it('keeps dated and undated waits independent and refuses the thirty-first dated wait', () => {
    const bound = createRateLimitWaitBound();

    for (let attempt = 0; attempt < MAX_CONSECUTIVE_UNDATED_RATE_LIMIT_WAITS; attempt += 1) {
      expect(bound.recordRateLimited('undated')).toEqual({ allowed: true });
    }

    for (let attempt = 0; attempt < MAX_CONSECUTIVE_DATED_RATE_LIMIT_WAITS; attempt += 1) {
      expect(bound.recordRateLimited('dated')).toEqual({ allowed: true });
    }

    expect(bound.recordRateLimited('dated')).toEqual({
      allowed: false,
      kind: 'dated',
      count: MAX_CONSECUTIVE_DATED_RATE_LIMIT_WAITS,
    });
  });
});
