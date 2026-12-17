// Covers: task:4
import { describe, expect, it } from 'vitest';
import { evaluatePolicyGrantValidity } from '../../src/engine/prd-policy-validity.js';
import { extractPolicyGrantLifetime } from '../../src/engine/prd-policy-evidence.js';
describe('policy grant validity', () => {
  it('expires a two-feature temporary grant only after both verified passes', () => {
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

  it('keeps a two-feature temporary grant valid until each named witness is verified', () => {
    const grant = {
      revision: 'a',
      now: new Date('2026-01-01'),
      approvalHistoryVerified: true,
      endsWhenAll: ['one', 'two'],
    };

    expect(
      evaluatePolicyGrantValidity({
        ...grant,
        witnesses: [
          { name: 'one', verified: true },
          { name: 'two', verified: false },
        ],
      }),
    ).toEqual({ kind: 'valid' });
    expect(
      evaluatePolicyGrantValidity({
        ...grant,
        witnesses: [
          { name: 'one', verified: false },
          { name: 'two', verified: true },
        ],
      }),
    ).toEqual({ kind: 'valid' });
    expect(
      evaluatePolicyGrantValidity({
        ...grant,
        witnesses: [{ name: 'one', verified: true }],
      }),
    ).toEqual({ kind: 'unresolved', missing: ['completion witness: two'] });
  });

  it('removes a superseded grant without treating the replacement as authority', () => {
    expect(
      evaluatePolicyGrantValidity({
        revision: 'approved-grant',
        now: new Date('2026-01-01'),
        approvalHistoryVerified: true,
        supersededBy: 'unverified-successor',
      }),
    ).toEqual({ kind: 'superseded', revision: 'unverified-successor' });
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

  it('extracts only objective dated and completion-bound lifetimes', () => {
    expect(
      extractPolicyGrantLifetime('The task allowance must not exceed 10 tasks and expires on 2026-01-02.'),
    ).toEqual({ expiresAt: '2026-01-02' });
    expect(
      extractPolicyGrantLifetime('The task allowance must not exceed 10 tasks and ends when both alpha and beta pass.'),
    ).toEqual({ endsWhenAll: ['alpha', 'beta'] });
  });

  it.each(['until alpha and beta ship', 'temporarily', 'expires after the next release'])(
    'fails closed for an unverifiable lifetime: %s',
    (lifetime) => {
      const grant = extractPolicyGrantLifetime(`The task allowance must not exceed 10 tasks ${lifetime}.`);
      expect(grant.unverifiableLifetime).toContain(lifetime);
      expect(
        evaluatePolicyGrantValidity({
          revision: 'a',
          now: new Date('2026-01-01'),
          approvalHistoryVerified: true,
          ...grant,
        }),
      ).toMatchObject({ kind: 'unresolved' });
    },
  );
});
