import { describe, expect, it } from 'vitest';
import { validRebaseOperationRecord } from '../../src/engine/gate-verdicts.js';

function operationWith(coverage: unknown = undefined) {
  return {
    id: 'rebase-operation-1',
    status: 'applied' as const,
    appliedAt: 1,
    transition: { preserved: [], invalidated: [], reverified: [] },
    replay: {
      preRebaseHead: 'a'.repeat(40),
      mergeBase: 'b'.repeat(40),
      target: 'c'.repeat(40),
      completedHead: 'd'.repeat(40),
      expectedTree: 'e'.repeat(40),
    },
    ...(coverage === undefined ? {} : { reviewCoverage: coverage }),
  };
}

function completeCoverage(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    scope: { feature: 'feature-a' },
    gate: 'build_review',
    attempt: 'attempt-a',
    base: 'a'.repeat(40),
    head: 'b'.repeat(40),
    policyDigest: `sha256:${'c'.repeat(64)}`,
    sourceDigest: `sha256:${'d'.repeat(64)}`,
    units: [{ key: 'hunk-a', references: [{ kind: 'git-object', value: 'e'.repeat(40) }] }],
    ...overrides,
  };
}

describe('review coverage on rebase operations', () => {
  // Covers: S7.3
  it('requires full verification when persisted coverage is unreadable or incomplete', () => {
    // A legacy operation remains structurally readable but has no optional
    // replay coverage to authorize preservation.
    expect(validRebaseOperationRecord(operationWith())).toBe(true);

    for (const coverage of [
      '{',
      { version: 1, scope: { feature: 'feature-a' }, gate: 'build_review' },
      completeCoverage({
        units: [{ key: 'hunk-a', references: [{ kind: 'artifact', value: '../foreign.json' }] }],
      }),
    ]) {
      expect(validRebaseOperationRecord(operationWith(coverage) as never)).toBe(false);
    }
  });

  // Covers: task:1
  it('requires full verification when coverage claims both child and whole-stack authority', () => {
    expect(
      validRebaseOperationRecord(
        operationWith(
          completeCoverage({
            scope: { feature: 'feature-a', child: '1', wholeStack: true },
          }),
        ) as never,
      ),
    ).toBe(false);
  });
});
