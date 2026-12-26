// Covers: task:6
import { describe, expect, it } from 'vitest';
import { verifyReviewAdmissionInputs } from '../../src/engine/review-admission.js';

describe('unavailable review-history halt facts', () => {
  it('keeps the gate, source, and cause together for a no-dispatch halt event', () => {
    expect(verifyReviewAdmissionInputs({ kind: 'absent' }, { kind: 'flat' }, 'prd_audit', {})).toEqual({
      kind: 'unavailable',
      source: 'review-admission',
      cause: 'unreadable',
    });
  });
});
