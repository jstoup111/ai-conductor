// Covers: task:4
import { describe, expect, it } from 'vitest';
import { evaluatePolicyGrantValidity } from '../../src/engine/prd-policy-validity.js';
describe('policy grant validity', () => {
  it('fails closed for missing witnesses and expires after both passes', () => {
    expect(
      evaluatePolicyGrantValidity({ revision: 'a', now: new Date('2026-01-01'), approvalHistoryVerified: false }),
    ).toMatchObject({ kind: 'unresolved', missing: ['approval history'] });
    expect(
      evaluatePolicyGrantValidity({
        revision: 'a',
        now: new Date('2026-01-01'),
        approvalHistoryVerified: true,
        endsWhenAll: ['one', 'two'],
        witnesses: [
          { name: 'one', verified: true },
          { name: 'two', verified: true },
        ],
      }),
    ).toMatchObject({ kind: 'expired' });
  });

  it('does not treat an empty completion predicate as immediate expiry', () => {
    expect(
      evaluatePolicyGrantValidity({
        revision: 'a',
        now: new Date('2026-01-01'),
        approvalHistoryVerified: true,
        endsWhenAll: [],
      }),
    ).toEqual({ kind: 'unresolved', missing: ['non-empty completion predicates'] });
  });
});
