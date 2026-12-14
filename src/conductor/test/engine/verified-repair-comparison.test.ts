// Covers: task:3
import { describe, expect, it } from 'vitest';

import { evaluateVerifiedRepairComparison, type VerifiedRepairComparison } from '../../src/engine/verified-repair.js';

const identity = {
  featureId: 'feature-a',
  repairId: 'repair-2',
  reviewedRevision: 'b'.repeat(40),
  gate: 'prd_audit' as const,
};
const prior = ['A', 'B'];
const current = ['B-renamed'];

function comparison(overrides: Partial<VerifiedRepairComparison> = {}): VerifiedRepairComparison {
  return {
    identity,
    dispositions: [
      {
        priorReference: 'A',
        kind: 'closed',
        closure: identity,
        evidence: 'The current implementation covers the repaired condition.',
      },
      { priorReference: 'B', kind: 'still_open' },
    ],
    currentLinks: [{ findingId: 'B-renamed', priorReference: 'B' }],
    ...overrides,
  };
}

describe('verified repair comparison', () => {
  it('counts only an evidenced current closure and keeps a substantively linked renamed finding outstanding', () => {
    expect(
      evaluateVerifiedRepairComparison({
        priorReferences: prior,
        currentFindingIds: current,
        expectedIdentity: identity,
        comparison: comparison(),
      }),
    ).toEqual({
      kind: 'eligible',
      closedReferences: ['A'],
      outstandingReferences: ['B'],
      closureEvidence: { A: 'The current implementation covers the repaired condition.' },
    });
  });

  it('denies a disappeared completed task without closure evidence', () => {
    expect(
      evaluateVerifiedRepairComparison({
        priorReferences: prior,
        currentFindingIds: [],
        expectedIdentity: identity,
        comparison: comparison({
          dispositions: [
            { priorReference: 'A', kind: 'closed' },
            { priorReference: 'B', kind: 'closed' },
          ],
          currentLinks: [],
        }),
      }),
    ).toEqual({ kind: 'operator_review', reason: 'missing-closure-evidence' });
  });

  it('refuses an identity-only closure without substantive evidence', () => {
    expect(
      evaluateVerifiedRepairComparison({
        priorReferences: prior,
        currentFindingIds: current,
        expectedIdentity: identity,
        comparison: comparison({
          dispositions: [
            { priorReference: 'A', kind: 'closed', closure: identity },
            { priorReference: 'B', kind: 'still_open' },
          ],
        }),
      }),
    ).toEqual({ kind: 'operator_review', reason: 'missing-closure-evidence' });
  });

  it.each([
    ['an earlier revision', { ...identity, reviewedRevision: 'c'.repeat(40) }],
    ['another repair', { ...identity, repairId: 'repair-other' }],
    ['another feature', { ...identity, featureId: 'feature-other' }],
  ])('denies a closure from %s', (_description, closure) => {
    expect(
      evaluateVerifiedRepairComparison({
        priorReferences: prior,
        currentFindingIds: current,
        expectedIdentity: identity,
        comparison: comparison({
          dispositions: [
            { priorReference: 'A', kind: 'closed', closure, evidence: 'Current review evidence.' },
            { priorReference: 'B', kind: 'still_open' },
          ],
        }),
      }),
    ).toEqual({ kind: 'operator_review', reason: 'invalid-closure-provenance' });
  });

  it.each([
    ['omitted', [{ priorReference: 'A', kind: 'closed', closure: identity, evidence: 'Current review evidence.' }]],
    [
      'contradictory',
      [
        { priorReference: 'A', kind: 'closed', closure: identity, evidence: 'Current review evidence.' },
        { priorReference: 'A', kind: 'still_open' },
        { priorReference: 'B', kind: 'still_open' },
      ],
    ],
    [
      'duplicate',
      [
        { priorReference: 'A', kind: 'closed', closure: identity, evidence: 'Current review evidence.' },
        { priorReference: 'A', kind: 'closed', closure: identity, evidence: 'Current review evidence.' },
        { priorReference: 'B', kind: 'still_open' },
      ],
    ],
  ] as const)('requires operator review for %s comparison evidence', (_description, dispositions) => {
    expect(
      evaluateVerifiedRepairComparison({
        priorReferences: prior,
        currentFindingIds: current,
        expectedIdentity: identity,
        comparison: comparison({ dispositions }),
      }),
    ).toEqual({ kind: 'operator_review', reason: 'incomplete-or-ambiguous-comparison' });
  });

  it('stops for operator review when a current finding is not linked to prior authorized work', () => {
    expect(
      evaluateVerifiedRepairComparison({
        priorReferences: prior,
        currentFindingIds: [...current, 'D-new'],
        expectedIdentity: identity,
        comparison: comparison({
          currentLinks: [{ findingId: 'B-renamed', priorReference: 'B' }, { findingId: 'D-new' }],
        }),
      }),
    ).toEqual({ kind: 'operator_review', reason: 'new-or-unmapped-current-finding' });
  });

  it.each([
    ['an earlier revision', { ...identity, reviewedRevision: 'a'.repeat(40) }],
    ['another repair', { ...identity, repairId: 'repair-other' }],
    ['another feature', { ...identity, featureId: 'feature-other' }],
  ])('rejects comparison identity for %s', (_description, suppliedIdentity) => {
    expect(
      evaluateVerifiedRepairComparison({
        priorReferences: prior,
        currentFindingIds: current,
        expectedIdentity: identity,
        comparison: comparison({ identity: suppliedIdentity }),
      }),
    ).toEqual({ kind: 'operator_review', reason: 'invalid-closure-provenance' });
  });
});
