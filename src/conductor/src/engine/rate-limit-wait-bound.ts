export const MAX_CONSECUTIVE_UNDATED_RATE_LIMIT_WAITS = 3;
export const MAX_CONSECUTIVE_DATED_RATE_LIMIT_WAITS = 30;

export type RateLimitWaitKind = 'dated' | 'undated';

export type RateLimitWaitDecision =
  | { allowed: true }
  | { allowed: false; kind: RateLimitWaitKind; count: number };

export interface RateLimitWaitBound {
  recordRateLimited(kind: RateLimitWaitKind): RateLimitWaitDecision;
  recordNonRateLimited(): void;
}

/**
 * Counts consecutive waits for one step execution. The two rate-limit kinds
 * intentionally have separate budgets; any ordinary result resets both.
 */
export function createRateLimitWaitBound(): RateLimitWaitBound {
  let datedWaits = 0;
  let undatedWaits = 0;

  return {
    recordRateLimited(kind) {
      const count = kind === 'dated' ? datedWaits : undatedWaits;
      const limit = kind === 'dated'
        ? MAX_CONSECUTIVE_DATED_RATE_LIMIT_WAITS
        : MAX_CONSECUTIVE_UNDATED_RATE_LIMIT_WAITS;

      if (count >= limit) {
        return { allowed: false, kind, count };
      }

      if (kind === 'dated') {
        datedWaits += 1;
      } else {
        undatedWaits += 1;
      }
      return { allowed: true };
    },
    recordNonRateLimited() {
      datedWaits = 0;
      undatedWaits = 0;
    },
  };
}
