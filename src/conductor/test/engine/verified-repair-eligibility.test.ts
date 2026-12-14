// Covers: task:6
import { describe, expect, it } from 'vitest';
import { evaluateVerifiedRepairEligibility } from '../../src/engine/verified-repair.js';

const gate = (
  name: 'prd_audit' | 'architecture_review_as_built',
  closed: string[],
  outstanding: string[],
  laps = 3,
  cap = 3,
) => ({ gate: name, closed, outstanding, laps, cap });

describe('verified repair eligibility', () => {
  it('stops before spending when a non-exhausted participating gate has no eligible comparison', () => {
    expect(
      evaluateVerifiedRepairEligibility({
        proposedReferences: ['B'],
        gates: [
          { gate: 'prd_audit', laps: 3, cap: 3, closed: ['A'], outstanding: ['B'], comparison: 'eligible' },
          { gate: 'architecture_review_as_built', laps: 1, cap: 3, closed: [], outstanding: [], comparison: 'missing' },
        ],
      }),
    ).toEqual({ kind: 'operator_review', reason: 'new-or-reopened-blocker' });
  });
  it('authorizes B and C together after A closes', () => {
    expect(
      evaluateVerifiedRepairEligibility({
        gates: [gate('prd_audit', ['A'], ['B', 'C'])],
        proposedReferences: ['B', 'C'],
      }),
    ).toEqual({ kind: 'eligible', references: ['B', 'C'] });
  });
  it('keeps the extension unspent while every gate has ordinary capacity', () => {
    expect(
      evaluateVerifiedRepairEligibility({
        gates: [gate('prd_audit', ['A'], ['B'], 2, 3)],
        proposedReferences: ['B'],
      }),
    ).toEqual({ kind: 'ordinary_capacity' });
  });
  it.each(['new', 'reopened'] as const)('stops when a %s blocker appears', (kind) => {
    expect(
      evaluateVerifiedRepairEligibility({
        gates: [gate('prd_audit', ['A'], ['B'])],
        proposedReferences: ['B'],
        blocker: kind,
      }),
    ).toEqual({ kind: 'operator_review', reason: 'new-or-reopened-blocker' });
  });
  it('returns an operator stop without an extension when A closed and either review has a new blocker', () => {
    expect(
      evaluateVerifiedRepairEligibility({
        gates: [gate('prd_audit', ['A'], ['B']), gate('architecture_review_as_built', ['A'], ['C'])],
        proposedReferences: ['B', 'C'],
        blocker: 'new',
      }),
    ).toEqual({ kind: 'operator_review', reason: 'new-or-reopened-blocker' });
  });
  it('leaves renamed or narrowed work exhausted without verified closure', () => {
    expect(
      evaluateVerifiedRepairEligibility({ gates: [gate('prd_audit', [], ['B'])], proposedReferences: ['B'] }),
    ).toEqual({ kind: 'exhausted' });
  });
  it('does not admit a second exception after the one-past-cap lap was charged', () => {
    expect(
      evaluateVerifiedRepairEligibility({ gates: [gate('prd_audit', ['A'], ['B'], 4, 3)], proposedReferences: ['B'] }),
    ).toEqual({ kind: 'exhausted' });
  });
  it('rejects both joined exhausted gates when only one proves closure', () => {
    expect(
      evaluateVerifiedRepairEligibility({
        gates: [gate('prd_audit', ['A'], ['B']), gate('architecture_review_as_built', [], ['C'])],
        proposedReferences: ['B', 'C'],
      }),
    ).toEqual({ kind: 'exhausted' });
  });
});
