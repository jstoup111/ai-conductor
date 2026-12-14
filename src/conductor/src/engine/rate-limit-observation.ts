import type { ConductorEvent } from '../types/events.js';
import { MAX_PROVIDER_SUPPRESSION_MS } from './provider-availability.js';

export interface RateLimitObservation {
  waitSeconds: number;
  deadline: number;
  reason?: 'usage-exhausted';
  provider?: string;
}

type RateLimitEvent = Extract<ConductorEvent, { type: 'rate_limit' }>;

/**
 * Produces the bounded deadline and safe event fields for a provider limit.
 * Provider output is deliberately never included in this observation.
 */
export function observeRateLimitWait(
  result: {
    deadline?: number;
    waitSeconds?: number;
    usageExhausted?: boolean;
    actualProvider?: string;
  },
  now = Date.now(),
): RateLimitObservation {
  const requestedDeadline = result.deadline ?? now + (result.waitSeconds ?? 300) * 1000;
  const deadline = Math.min(requestedDeadline, now + MAX_PROVIDER_SUPPRESSION_MS);
  const provider =
    typeof result.actualProvider === 'string' && result.actualProvider.trim() !== ''
      ? result.actualProvider
      : undefined;

  return {
    deadline,
    waitSeconds: Math.max(1, Math.ceil((deadline - now) / 1000)),
    ...(result.usageExhausted === true ? { reason: 'usage-exhausted' as const } : {}),
    ...(provider === undefined ? {} : { provider }),
  };
}

/** Keeps every rate-limit emission on the same closed event payload. */
export function rateLimitEvent(observation: RateLimitObservation): RateLimitEvent {
  return { type: 'rate_limit', ...observation };
}
