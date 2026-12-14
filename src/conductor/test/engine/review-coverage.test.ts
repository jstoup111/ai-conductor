import { describe, expect, it } from 'vitest';
import { validRebaseOperationRecord, type RebaseOperationRecord } from '../../src/engine/gate-verdicts.js';
import { captureReviewCoverage, compareReviewCoverageUnits } from '../../src/engine/review-coverage.js';

function operationWith(): RebaseOperationRecord;
function operationWith(coverage: unknown): unknown;
function operationWith(coverage?: unknown): unknown {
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
  // Covers: task:3
  it('captures engine-owned complete coverage for a successful judgment', () => {
    expect(
      captureReviewCoverage(
        {
          scope: { feature: 'feature-a' },
          base: 'a'.repeat(40),
          head: 'b'.repeat(40),
          units: [{ key: 'hunk-a', dependencies: [], references: [{ kind: 'git-object', value: 'f'.repeat(40) }] }],
        },
        {
          gate: 'build_review',
          attempt: 'attempt-a',
          engineContentStamp: 'c'.repeat(12),
          bundle: 'rubric-v1',
          policyDigest: `sha256:${'d'.repeat(64)}`,
          sourceDigest: `sha256:${'e'.repeat(64)}`,
          projectionVersion: 'projection-v1',
          contractVersion: 'contract-v1',
        },
      ),
    ).toEqual(
      completeCoverage({
        engineContentStamp: 'c'.repeat(12),
        bundle: 'rubric-v1',
        policyDigest: `sha256:${'d'.repeat(64)}`,
        sourceDigest: `sha256:${'e'.repeat(64)}`,
        projectionVersion: 'projection-v1',
        contractVersion: 'contract-v1',
        units: [{ key: 'hunk-a', dependencies: [], references: [{ kind: 'git-object', value: 'f'.repeat(40) }] }],
      }),
    );
  });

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

  // Covers: task:2
  it('reopens changed units and their consumers while retaining independent units and flagging removals', () => {
    const prior = completeCoverage({
      engineContentStamp: 'a'.repeat(12),
      bundle: 'rubric-v1',
      projectionVersion: 'projection-v1',
      contractVersion: 'contract-v1',
      units: [
        { key: 'a', references: [{ kind: 'git-object', value: '1'.repeat(40) }] },
        { key: 'b', dependencies: ['a'], references: [{ kind: 'git-object', value: '2'.repeat(40) }] },
        { key: 'c', references: [{ kind: 'git-object', value: '3'.repeat(40) }] },
        { key: 'retired', references: [{ kind: 'git-object', value: '4'.repeat(40) }] },
      ],
    });
    const current = completeCoverage({
      engineContentStamp: 'a'.repeat(12),
      bundle: 'rubric-v1',
      projectionVersion: 'projection-v1',
      contractVersion: 'contract-v1',
      base: 'f'.repeat(40),
      head: 'e'.repeat(40),
      units: [
        { key: 'a', references: [{ kind: 'git-object', value: '5'.repeat(40) }] },
        { key: 'b', dependencies: ['a'], references: [{ kind: 'git-object', value: '2'.repeat(40) }] },
        { key: 'c', references: [{ kind: 'git-object', value: '3'.repeat(40) }] },
      ],
    });

    expect(compareReviewCoverageUnits(prior, current)).toEqual({
      kind: 'scoped',
      reverify: ['a', 'b'],
      retained: ['c'],
      removedForAssessment: ['retired'],
    });
  });
});
