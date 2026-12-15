// Covers: task:2, task:3, task:7, task:14
import { describe, expect, it } from 'vitest';
import {
  type BuildReviewArtifactFilesystem,
  writeBuildReviewBranchArtifact,
} from '../../src/engine/build-review-artifacts.js';
import { parseBuildReviewLapId } from '../../src/engine/build-review-domain.js';
import { validRebaseOperationRecord, type RebaseOperationRecord } from '../../src/engine/gate-verdicts.js';
import {
  captureReviewCoverage,
  compareReviewCoverage,
  compareReviewCoverageUnits,
  joinReviewCoverage,
} from '../../src/engine/review-coverage.js';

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

function reusableCoverage(overrides: Record<string, unknown> = {}) {
  return completeCoverage({
    engineContentStamp: 'a'.repeat(12),
    bundle: 'rubric-v1',
    projectionVersion: 'projection-v1',
    contractVersion: 'contract-v1',
    ...overrides,
  });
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
  it('requires full verification when persisted coverage is unreadable, truncated, or incomplete', async () => {
    // A legacy operation remains structurally readable but has no optional
    // replay coverage to authorize preservation.
    expect(validRebaseOperationRecord(operationWith())).toBe(true);

    const current = reusableCoverage();
    const rejectedProofs = [
      '{',
      JSON.stringify(current).slice(0, -1),
      reusableCoverage({ units: [] }),
      reusableCoverage({
        units: [{ key: 'hunk-a', references: [{ kind: 'artifact', value: '../foreign.json' }] }],
      }),
      reusableCoverage({
        units: [{ key: 'hunk-a', references: [{ kind: 'git-object', value: 'unresolved-object' }] }],
      }),
    ];

    for (const coverage of rejectedProofs) {
      expect(validRebaseOperationRecord(operationWith(coverage) as never)).toBe(false);
      expect(compareReviewCoverage(coverage, current)).toEqual({ kind: 'full-verification-due' });
      expect(compareReviewCoverageUnits(coverage, current)).toEqual({ kind: 'full-verification-due' });
    }

    // The engine calls this capture path only after a judgment reports PASS.
    // That report cannot manufacture reuse authority when its supplied proof
    // is truncated: no coverage is captured and the next replay is full.
    const reportedPassWithoutCompleteProof = captureReviewCoverage(
      {
        scope: { feature: 'feature-a' },
        base: 'a'.repeat(40),
        head: 'b'.repeat(40),
        units: [],
      },
      {
        gate: 'build_review',
        attempt: 'attempt-a',
        engineContentStamp: 'a'.repeat(12),
        bundle: 'rubric-v1',
        policyDigest: `sha256:${'c'.repeat(64)}`,
        sourceDigest: `sha256:${'d'.repeat(64)}`,
        projectionVersion: 'projection-v1',
        contractVersion: 'contract-v1',
      },
    );
    expect(reportedPassWithoutCompleteProof).toBeUndefined();
    expect(compareReviewCoverage(reportedPassWithoutCompleteProof, current)).toEqual({
      kind: 'full-verification-due',
    });
    expect(compareReviewCoverageUnits(reportedPassWithoutCompleteProof, current)).toEqual({
      kind: 'full-verification-due',
    });

    // A reported PASS with no engine-captured inventory remains a pass for
    // ordinary reads, but cannot manufacture replay-reuse authority.
    const files: Record<string, string> = {};
    const filesystem: BuildReviewArtifactFilesystem = {
      readFile: async (path) => {
        if (!(path in files)) throw new Error('missing');
        return files[path]!;
      },
      mkdir: async () => {},
      writeFile: async (path, contents) => {
        files[path] = contents;
      },
      rename: async (from, to) => {
        files[to] = files[from]!;
        delete files[from];
      },
    };
    const lapId = parseBuildReviewLapId('lap-current')!;
    const reportedPass = await writeBuildReviewBranchArtifact(
      '/feature',
      {
        rubric: 'testQuality',
        lapId,
        snapshotDigest: 'sha256:snapshot',
        result: {
          kind: 'judged',
          rubric: 'testQuality',
          lapId,
          snapshotDigest: 'sha256:snapshot',
          contractVersion: 'v1' as never,
          findings: [],
          verdict: 'PASS',
        },
        provenance: { kind: 'fresh' },
      },
      filesystem,
    );
    expect(reportedPass.result).toMatchObject({ kind: 'judged', verdict: 'PASS' });
    expect(reportedPass.reviewCoverage).toBeUndefined();
    expect(compareReviewCoverage(reportedPass.reviewCoverage, current)).toEqual({
      kind: 'full-verification-due',
    });
    expect(compareReviewCoverageUnits(reportedPass.reviewCoverage, current)).toEqual({
      kind: 'full-verification-due',
    });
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

  // Covers: task:1, task:2, task:7
  it('rejects duplicate references and refuses to carry a dependent unit the frontier assigned', () => {
    const prior = reusableCoverage({
      units: [
        { key: 'a', references: [{ kind: 'git-object', value: '1'.repeat(40) }] },
        { key: 'b', dependencies: ['a'], references: [{ kind: 'git-object', value: '2'.repeat(40) }] },
      ],
    });
    const duplicate = reusableCoverage({
      units: [
        {
          key: 'a',
          references: [
            { kind: 'git-object', value: '1'.repeat(40) },
            { kind: 'git-object', value: '1'.repeat(40) },
          ],
        },
      ],
    });
    expect(compareReviewCoverage(prior, duplicate)).toEqual({ kind: 'full-verification-due' });

    const current = reusableCoverage({
      attempt: 'attempt-current',
      units: [
        { key: 'a', references: [{ kind: 'git-object', value: '3'.repeat(40) }] },
        { key: 'b', dependencies: ['a'], references: [{ kind: 'git-object', value: '2'.repeat(40) }] },
      ],
    });
    expect(
      joinReviewCoverage({
        prior,
        current,
        assignment: { assigned: ['a'], retained: ['b'], removedForAssessment: [] },
        retained: [{ key: 'b', attribution: 'prior' }],
        fresh: { attempt: 'attempt-current', units: [{ key: 'a', attribution: 'fresh' }], removals: [] },
      }),
    ).toEqual({ kind: 'incomplete' });
  });

  // Covers: S8.1
  it('joins retained units with fresh additions and replacements and assessed removals', () => {
    const prior = reusableCoverage({
      attempt: 'attempt-prior',
      units: [
        { key: 'retained', references: [{ kind: 'git-object', value: '1'.repeat(40) }] },
        { key: 'replaced', references: [{ kind: 'git-object', value: '2'.repeat(40) }] },
        { key: 'retired', references: [{ kind: 'git-object', value: '3'.repeat(40) }] },
      ],
    });
    const current = reusableCoverage({
      attempt: 'attempt-current',
      units: [
        { key: 'retained', references: [{ kind: 'git-object', value: '1'.repeat(40) }] },
        { key: 'replaced', references: [{ kind: 'git-object', value: '4'.repeat(40) }] },
        { key: 'added', references: [{ kind: 'git-object', value: '5'.repeat(40) }] },
      ],
    });

    expect(
      joinReviewCoverage({
        prior,
        current,
        assignment: { retained: ['retained'], assigned: ['replaced', 'added'], removedForAssessment: ['retired'] },
        retained: [{ key: 'retained', attribution: 'reviewer-original' }],
        fresh: {
          attempt: 'attempt-current',
          units: [
            { key: 'replaced', attribution: 'reviewer-current' },
            { key: 'added', attribution: 'reviewer-current' },
          ],
          removals: [{ key: 'retired', attribution: 'reviewer-current', disposition: 'assessed' }],
        },
      }),
    ).toEqual({
      kind: 'complete',
      coverage: {
        ...current,
        units: current.units.map((unit) => ({ ...unit, dependencies: [] })),
      },
      dispositions: [
        {
          key: 'retained',
          origin: 'retained',
          attribution: 'reviewer-original',
          references: [{ kind: 'git-object', value: '1'.repeat(40) }],
        },
        {
          key: 'replaced',
          origin: 'fresh',
          attribution: 'reviewer-current',
          references: [{ kind: 'git-object', value: '4'.repeat(40) }],
        },
        {
          key: 'added',
          origin: 'fresh',
          attribution: 'reviewer-current',
          references: [{ kind: 'git-object', value: '5'.repeat(40) }],
        },
      ],
    });
  });

  // Covers: S8.2
  it.each([
    {
      name: 'missing fresh unit',
      fresh: { attempt: 'attempt-current', units: [], removals: [] },
    },
    {
      name: 'duplicate fresh unit',
      fresh: {
        attempt: 'attempt-current',
        units: [
          { key: 'assigned', attribution: 'reviewer-current' },
          { key: 'assigned', attribution: 'reviewer-current' },
        ],
        removals: [],
      },
    },
    {
      name: 'retired fresh unit',
      fresh: {
        attempt: 'attempt-current',
        units: [{ key: 'retired', attribution: 'reviewer-current' }],
        removals: [],
      },
    },
    {
      name: 'foreign fresh unit',
      fresh: {
        attempt: 'attempt-current',
        units: [{ key: 'foreign', attribution: 'reviewer-current' }],
        removals: [],
      },
    },
    {
      name: 'claimed retained unit',
      fresh: {
        attempt: 'attempt-current',
        units: [
          { key: 'retained', attribution: 'reviewer-current' },
          { key: 'assigned', attribution: 'reviewer-current' },
        ],
        removals: [],
      },
    },
    {
      name: 'unassessed removal',
      fresh: {
        attempt: 'attempt-current',
        units: [{ key: 'assigned', attribution: 'reviewer-current' }],
        removals: [],
      },
    },
    {
      name: 'stale attempt',
      fresh: {
        attempt: 'attempt-prior',
        units: [{ key: 'assigned', attribution: 'reviewer-current' }],
        removals: [{ key: 'retired', attribution: 'reviewer-current', disposition: 'assessed' }],
      },
    },
  ])('refuses $name without creating rereadable replay authority', ({ fresh }) => {
    const prior = reusableCoverage({
      attempt: 'attempt-prior',
      units: [
        { key: 'retained', references: [{ kind: 'git-object', value: '1'.repeat(40) }] },
        { key: 'assigned', references: [{ kind: 'git-object', value: '2'.repeat(40) }] },
        { key: 'retired', references: [{ kind: 'git-object', value: '3'.repeat(40) }] },
      ],
    });
    const current = reusableCoverage({
      attempt: 'attempt-current',
      units: [
        { key: 'retained', references: [{ kind: 'git-object', value: '1'.repeat(40) }] },
        { key: 'assigned', references: [{ kind: 'git-object', value: '4'.repeat(40) }] },
      ],
    });

    const joined = joinReviewCoverage({
      prior,
      current,
      assignment: { retained: ['retained'], assigned: ['assigned'], removedForAssessment: ['retired'] },
      retained: [{ key: 'retained', attribution: 'reviewer-original' }],
      fresh,
    });
    expect(joined).toEqual({ kind: 'incomplete' });

    // An incomplete join exposes no coverage that a later replay can reread
    // as authority, so the reuse comparison must continue to require a full
    // verification rather than accepting the otherwise current inventory.
    expect(compareReviewCoverage(prior, joined.kind === 'complete' ? joined.coverage : undefined)).toEqual({
      kind: 'full-verification-due',
    });
  });
});
