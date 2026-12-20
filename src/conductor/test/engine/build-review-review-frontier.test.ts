// Covers: task:2, task:4, task:7, task:8, task:20
import { describe, expect, it } from 'vitest';

import {
  buildReviewProvenanceCandidates,
  buildReviewPolicyIdentity,
  buildReviewLiveActSourceIds,
  buildReviewTestScopeUnknownSources,
  decideBuildReviewReviewScope,
  hasUnappliedLiveSourceWithoutCurrentHunk,
  mapBuildReviewFindingToHunks,
  settledBuildReviewHunks,
  type BuildReviewPolicyIdentityInputs,
} from '../../src/engine/build-review-review-frontier.js';
import { buildReviewAdjudicationSourceId } from '../../src/engine/build-review-adjudication-context.js';
import { canonicalizeBuildReviewFindingIdentity } from '../../src/engine/build-review-finding-identity.js';
import { isBuildReviewFindingOutOfDelta } from '../../src/engine/build-review-aggregate.js';
import type { BuildReviewReviewScope } from '../../src/engine/build-review-artifacts.js';
import type {
  BuildReviewCustomFinding,
  BuildReviewFinding,
  BuildReviewLapId,
} from '../../src/engine/build-review-domain.js';
import {
  buildReviewFindingReferenceContext,
  parseBuildReviewFindingAnchor,
} from '../../src/engine/build-review-domain.js';
import type { ChangedFileReference } from '../../src/engine/build-review-projections.js';
import type { RemediationCaseRecord } from '../../src/engine/remediation-case-store.js';

function inputs(overrides: Partial<BuildReviewPolicyIdentityInputs> = {}): BuildReviewPolicyIdentityInputs {
  return {
    contractVersion: 'v4',
    projectionVersion: 'v4',
    declarationFingerprint: 'sha256:declaration-a',
    effectiveBundleDigest: 'sha256:bundle-a',
    provider: 'codex',
    model: 'gpt-5.6-sol',
    effort: 'medium',
    engineStamp: 'engine-a',
    ...overrides,
  };
}

function lapId(value: string): BuildReviewLapId {
  return value as BuildReviewLapId;
}

function changedFiles(): readonly ChangedFileReference[] {
  return [
    {
      path: 'src/example.ts',
      changeKind: 'modified',
      hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, contentHash: 'sha256:hunk-a' }],
    },
  ];
}

function scope(overrides: Partial<BuildReviewReviewScope> = {}): BuildReviewReviewScope {
  return {
    mode: 'full',
    reason: 'first-lap',
    sequence: 1,
    unreadableLapIds: [],
    mergeBase: 'base-a',
    headSha: 'head-a',
    policyIdentity: 'sha256:policy-a',
    reviewedHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }],
    deltaHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }],
    outOfDeltaSourceIds: [],
    ...overrides,
  };
}

function decide(overrides: Partial<Parameters<typeof decideBuildReviewReviewScope>[0]> = {}) {
  return decideBuildReviewReviewScope({
    lapId: lapId('lap-current'),
    changedFiles: changedFiles(),
    mergeBase: 'base-a',
    headSha: 'head-a',
    policyIdentity: 'sha256:policy-a',
    priorLaps: [],
    openSourceUnmapped: false,
    ...overrides,
  });
}

describe('build-review review frontier', () => {
  // Covers: task:20
  it('finds only predecessor-lap applied act provenance on a new delta-hunk source', () => {
    const predecessorFinding = {
      concernKind: 'injection',
      summary: 'unsafe command',
      evidenceLocations: ['src/repair.ts:4'],
      anchor: {
        rubric: 'security' as const,
        locus: { path: 'src/repair.ts', contentHash: `sha256:${'a'.repeat(64)}`, display: 'command' },
      },
    } satisfies BuildReviewFinding;
    const predecessorSourceId = buildReviewAdjudicationSourceId({
      rubric: 'security',
      findingId: canonicalizeBuildReviewFindingIdentity({
        rubric: 'security',
        contractVersion: 'v4',
        ...predecessorFinding,
      })!.id,
    });
    const currentSource = 'security:current';
    const actionRow = {
      caseRef: 'new',
      disposition: 'act' as const,
      priority: 'high' as const,
      rationale: 'repair the new defect',
      confidence: 'high' as const,
      effect: { kind: 'action' as const, route: 'build' as const, tasks: [{ title: 'Repair' }] },
    };
    const applied = (id: string, resolution: 'open' | 'resolved', sourceId: string) => ({
      id,
      domain: 'build_review' as const,
      disposition: 'act' as const,
      priority: 'high' as const,
      rationale: 'prior repair',
      confidence: 'high' as const,
      resolution,
      sources: [{ sourceId, outcome: 'acted' as const, recordedAt: '2026-10-24T00:00:00.000Z' }],
      effect: { id: `effect-${id}`, kind: 'action' as const, status: 'applied' as const, workOrderId: `order-${id}` },
    });
    const priorArtifact = {
      rubric: 'security',
      result: {
        kind: 'judged',
        rubric: 'security',
        lapId: lapId('lap-predecessor'),
        snapshotDigest: 'snapshot',
        contractVersion: 'v4',
        findings: [predecessorFinding],
        verdict: 'FAIL',
      },
    };
    const candidateInput = {
      caseRow: actionRow,
      caseSources: [
        {
          sourceId: currentSource,
          targets: [{ kind: 'hunks' as const, hunks: [{ path: 'src/repair.ts', contentHash: 'sha256:delta' }] }],
        },
      ],
      deltaHunks: [{ path: 'src/repair.ts', contentHash: 'sha256:delta' }],
      predecessorArtifacts: [priorArtifact],
      cases: [
        applied('open', 'open', predecessorSourceId),
        applied('resolved', 'resolved', predecessorSourceId),
        applied('earlier-only', 'resolved', 'security:earlier-only'),
      ],
    };

    expect(buildReviewProvenanceCandidates(candidateInput).map((record) => record.id)).toEqual(['open', 'resolved']);

    // A predecessor artifact is the authority for this query; a case source
    // from an earlier lap cannot stand in for it.
    expect(
      buildReviewProvenanceCandidates({
        ...candidateInput,
        cases: [applied('earlier-only', 'resolved', 'security:earlier-only')],
      }),
    ).toEqual([]);

    // Binding and authoritative ownership are both terminal exclusions, and
    // the row's own disposition must be `act` before provenance is relevant.
    expect(
      buildReviewProvenanceCandidates({ ...candidateInput, caseRow: { ...actionRow, existingCaseId: 'open' } }),
    ).toEqual([]);
    expect(
      buildReviewProvenanceCandidates({ ...candidateInput, caseRow: { ...actionRow, disposition: 'reject' } }),
    ).toEqual([]);
    expect(
      buildReviewProvenanceCandidates({
        ...candidateInput,
        cases: [...candidateInput.cases, applied('exact-owner', 'resolved', currentSource)],
      }),
    ).toEqual([]);

    // Commit trailers are intentionally not an input.  The same durable
    // artifacts and case store produce the same candidates.
    const withForeignTaskTrailer = buildReviewProvenanceCandidates({
      ...candidateInput,
      intervalCommits: [{ message: 'unrelated work\n\nTask: 999' }],
    } as typeof candidateInput);
    expect(withForeignTaskTrailer.map((record) => record.id)).toEqual(['open', 'resolved']);
  });

  it('includes every per-rubric policy component except engine identity', () => {
    const baseline = inputs();
    const identity = buildReviewPolicyIdentity('security', baseline);

    for (const changed of [
      inputs({ contractVersion: 'v2' }),
      inputs({ projectionVersion: 'v1' }),
      inputs({ declarationFingerprint: 'sha256:declaration-b' }),
      inputs({ effectiveBundleDigest: 'sha256:bundle-b' }),
      inputs({ provider: 'claude' }),
      inputs({ model: 'sonnet' }),
      inputs({ effort: 'high' }),
    ]) {
      expect(buildReviewPolicyIdentity('security', changed)).not.toBe(identity);
    }

    expect(buildReviewPolicyIdentity('security', inputs({ engineStamp: 'engine-b' }))).toBe(identity);
  });

  it('includes test-scope analysis and binding identities only for testQuality', () => {
    const baseline = inputs({
      testScope: {
        analysisVersion: 'test-scope-v1',
        bindingIdentity: 'sha256:binding-a',
      },
    });
    const identity = buildReviewPolicyIdentity('testQuality', baseline);

    expect(
      buildReviewPolicyIdentity(
        'testQuality',
        inputs({
          testScope: { ...baseline.testScope!, analysisVersion: 'test-scope-v2' },
        }),
      ),
    ).not.toBe(identity);
    expect(
      buildReviewPolicyIdentity(
        'testQuality',
        inputs({
          testScope: { ...baseline.testScope!, bindingIdentity: 'sha256:binding-b' },
        }),
      ),
    ).not.toBe(identity);
  });

  // Covers: task:3
  it('uses a full first lap over every current hunk', () => {
    expect(decide()).toEqual(
      scope({
        headSha: 'head-a',
      }),
    );
  });

  // Covers: task:3
  it('uses the latest readable scope to choose merge-base and version full laps', () => {
    const earlier = {
      lapId: lapId('lap-older'),
      reviewScope: scope({ sequence: 1, mergeBase: 'base-old', policyIdentity: 'sha256:policy-old' }),
    };
    const latest = {
      lapId: lapId('lap-latest'),
      reviewScope: scope({ sequence: 2, mergeBase: 'base-old', policyIdentity: 'sha256:policy-old' }),
    };

    expect(decide({ priorLaps: [earlier, latest], openSourceUnmapped: true })).toMatchObject({
      mode: 'full',
      reason: 'merge-base-changed',
      sequence: 3,
      predecessorLapId: lapId('lap-latest'),
    });
    expect(
      decide({
        priorLaps: [{ lapId: lapId('lap-latest'), reviewScope: scope({ policyIdentity: 'sha256:policy-old' }) }],
        openSourceUnmapped: true,
      }),
    ).toMatchObject({
      mode: 'full',
      reason: 'version-changed',
      sequence: 2,
      predecessorLapId: lapId('lap-latest'),
    });
  });

  // Covers: task:3
  it('does not inspect a rebase kickback cause when the merge base changes', () => {
    for (const { priorLaps } of [
      {
        kickbackCause: 'base-refresh',
        priorLaps: [{ lapId: lapId('lap-prior'), reviewScope: scope({ mergeBase: 'base-old' }) }],
      },
      {
        kickbackCause: 'feature-repair',
        priorLaps: [{ lapId: lapId('lap-prior'), reviewScope: scope({ mergeBase: 'base-old' }) }],
      },
      { priorLaps: [{ lapId: lapId('lap-prior'), reviewScope: scope({ mergeBase: 'base-old' }) }] },
    ]) {
      expect(decide({ priorLaps })).toMatchObject({ mode: 'full', reason: 'merge-base-changed' });
    }
  });

  // Covers: S3.1, S3.2, S3.3
  it('carries only operation-authorized hunk identity across a base move', () => {
    const files: readonly ChangedFileReference[] = [
      {
        path: 'src/example.ts',
        changeKind: 'modified',
        hunks: [
          // A moved without changing its reviewed content; B changed.
          { oldStart: 40, oldCount: 1, newStart: 90, newCount: 1, contentHash: 'sha256:hunk-a' },
          { oldStart: 80, oldCount: 1, newStart: 130, newCount: 1, contentHash: 'sha256:hunk-b-new' },
        ],
      },
    ];
    const prior = scope({
      mergeBase: 'base-before-replay',
      reviewedHunks: [
        { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
        { path: 'src/example.ts', contentHash: 'sha256:hunk-b-old' },
      ],
      deltaHunks: [
        { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
        { path: 'src/example.ts', contentHash: 'sha256:hunk-b-old' },
      ],
    });
    const carry = [
      {
        rubric: 'implementationQuality',
        predecessorLapId: lapId('lap-before-replay'),
        prior: { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
        current: { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
        contextHash: 'sha256:bound-context-a',
      },
    ];
    const settled = settledBuildReviewHunks({
      changedFiles: files,
      mergeBase: 'base-after-replay',
      policyIdentity: 'sha256:policy-a',
      rubric: 'implementationQuality',
      replayCarriedHunks: carry,
      laps: [{ lapId: lapId('lap-before-replay'), reviewScope: prior, findings: [] }],
    });

    expect(settled).toEqual([{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }]);
    expect(
      decide({
        changedFiles: files,
        mergeBase: 'base-after-replay',
        priorLaps: [{ lapId: lapId('lap-before-replay'), reviewScope: prior }],
        rubric: 'implementationQuality',
        replayCarriedHunks: carry,
        settledHunks: settled,
      }),
    ).toMatchObject({
      mode: 'delta',
      reason: 'delta',
      predecessorLapId: lapId('lap-before-replay'),
      carriedHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }],
      deltaHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-b-new' }],
    });
  });

  // Covers: S3.1
  it('keeps a hunk judged before a later partial lap settled across replay', () => {
    const files: readonly ChangedFileReference[] = [
      {
        path: 'src/example.ts',
        changeKind: 'modified',
        hunks: [
          { oldStart: 1, oldCount: 1, newStart: 40, newCount: 1, contentHash: 'sha256:hunk-a' },
          { oldStart: 2, oldCount: 1, newStart: 80, newCount: 1, contentHash: 'sha256:hunk-b-new' },
        ],
      },
    ];
    const first = {
      lapId: lapId('lap-1'),
      reviewScope: scope({
        mergeBase: 'base-before',
        sequence: 1,
        reviewedHunks: [
          { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
          { path: 'src/example.ts', contentHash: 'sha256:hunk-b-old' },
        ],
      }),
    };
    const second = {
      lapId: lapId('lap-2'),
      reviewScope: scope({
        mergeBase: 'base-before',
        sequence: 2,
        reviewedHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-b-old' }],
      }),
    };
    const carry = {
      rubric: 'implementationQuality',
      predecessorLapId: lapId('lap-1'),
      prior: { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
      current: { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
      contextHash: 'sha256:bound-context-a',
    };
    const settled = settledBuildReviewHunks({
      changedFiles: files,
      mergeBase: 'base-after',
      policyIdentity: 'sha256:policy-a',
      rubric: 'implementationQuality',
      replayCarriedHunks: [carry],
      laps: [
        { ...first, findings: [] },
        { ...second, findings: [] },
      ],
    });
    expect(settled).toEqual([{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }]);
    expect(
      decide({
        changedFiles: files,
        mergeBase: 'base-after',
        rubric: 'implementationQuality',
        priorLaps: [first, second],
        replayCarriedHunks: [carry],
        settledHunks: settled,
      }),
    ).toMatchObject({
      mode: 'delta',
      carriedHunkOrigins: [{ hunk: { contentHash: 'sha256:hunk-a' }, judgingLapId: lapId('lap-1') }],
      deltaHunks: [{ contentHash: 'sha256:hunk-b-new' }],
    });
  });

  // Covers: S3.2, S3.3
  it('fails closed for ambiguous replay carries and unmapped open findings', () => {
    const prior = { lapId: lapId('lap-before-replay'), reviewScope: scope({ mergeBase: 'base-before-replay' }) };
    const ambiguousCarry = [
      {
        rubric: 'implementationQuality',
        predecessorLapId: lapId('lap-before-replay'),
        prior: { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
        current: { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
        contextHash: 'sha256:bound-context-a',
      },
      {
        rubric: 'implementationQuality',
        predecessorLapId: lapId('lap-before-replay'),
        prior: { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
        current: { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
        contextHash: 'sha256:bound-context-b',
      },
    ];
    expect(
      decide({
        mergeBase: 'base-after-replay',
        priorLaps: [prior],
        rubric: 'implementationQuality',
        replayCarriedHunks: ambiguousCarry,
      }),
    ).toMatchObject({ mode: 'full', reason: 'merge-base-changed' });

    expect(
      decide({
        mergeBase: 'base-after-replay',
        priorLaps: [prior],
        rubric: 'implementationQuality',
        replayCarriedHunks: [ambiguousCarry[0]!],
        openSourceUnmapped: true,
      }),
    ).toMatchObject({ mode: 'full', reason: 'open-source-unmapped' });
  });

  // Covers: task:3
  it('prefers an unaccounted unreadable record over every other full-lap reason', () => {
    const unreadable = { lapId: lapId('lap-unreadable'), reviewScope: { kind: 'unreadable' as const } };
    expect(decide({ priorLaps: [unreadable], openSourceUnmapped: true })).toMatchObject({
      mode: 'full',
      reason: 'record-unreadable',
      sequence: 1,
      unreadableLapIds: [lapId('lap-unreadable')],
    });

    expect(
      decide({
        priorLaps: [
          unreadable,
          { lapId: lapId('lap-readable'), reviewScope: scope({ unreadableLapIds: [lapId('lap-unreadable')] }) },
        ],
        openSourceUnmapped: true,
      }),
    ).toMatchObject({ mode: 'full', reason: 'open-source-unmapped', sequence: 2, unreadableLapIds: [] });
  });

  // Covers: task:4, task:8, task:9
  it('uses only unsettled hunks for a compatible later lap and reuses a same-lap decision', () => {
    const prior = { lapId: lapId('lap-prior'), reviewScope: scope() };
    const settled = [{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }];
    expect(decide({ priorLaps: [prior], settledHunks: settled })).toMatchObject({
      mode: 'delta',
      reason: 'delta',
      sequence: 2,
      predecessorLapId: lapId('lap-prior'),
      deltaHunks: [],
    });
    const current = scope({
      sequence: 2,
      mode: 'delta',
      reason: 'delta',
      predecessorLapId: lapId('lap-prior'),
      deltaHunks: [],
    });
    expect(decide({ priorLaps: [prior, { lapId: lapId('lap-current'), reviewScope: current }] })).toBe(current);
  });

  // Covers: task:4
  it('records full current coverage while dispatching only unsettled delta hunks', () => {
    const files: readonly ChangedFileReference[] = [
      {
        path: 'src/example.ts',
        changeKind: 'modified',
        hunks: [
          { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, contentHash: 'sha256:hunk-a' },
          { oldStart: 10, oldCount: 1, newStart: 10, newCount: 1, contentHash: 'sha256:hunk-b' },
        ],
      },
    ];

    expect(
      decide({
        changedFiles: files,
        priorLaps: [{ lapId: lapId('lap-prior'), reviewScope: scope() }],
        settledHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }],
      }),
    ).toMatchObject({
      mode: 'delta',
      reviewedHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-b' }],
      deltaHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-b' }],
    });
  });

  // Covers: task:11
  it('does not add reviewed hunks from a scope-empty record', () => {
    const judgedLap = { reviewScope: scope(), findings: [] };
    const scopeEmptyLap = {
      reviewScope: scope({
        mode: 'delta',
        reason: 'delta',
        sequence: 2,
        predecessorLapId: lapId('lap-judged'),
        reviewedHunks: [],
        deltaHunks: [],
      }),
      findings: [],
    };
    const input = {
      changedFiles: changedFiles(),
      mergeBase: 'base-a',
      policyIdentity: 'sha256:policy-a',
    };

    const beforeScopeEmpty = settledBuildReviewHunks({ ...input, laps: [judgedLap] });
    const afterScopeEmpty = settledBuildReviewHunks({ ...input, laps: [judgedLap, scopeEmptyLap] });

    expect(beforeScopeEmpty).toEqual([{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }]);
    expect(afterScopeEmpty).toEqual(beforeScopeEmpty);
  });

  // Covers: task:7, task:8, task:9
  it('maps precise and file-level sources conservatively and keeps live sources unsettled', () => {
    const files: readonly ChangedFileReference[] = [
      {
        path: 'src/example.ts',
        changeKind: 'modified',
        hunks: [{ oldStart: 1, oldCount: 1, newStart: 10, newCount: 3, contentHash: 'sha256:hunk-a' }],
      },
    ];
    const finding = {
      concernKind: 'duplication',
      summary: 'duplicate',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/example.ts', contentHash: 'sha256:hunk-a', display: 'line' },
      },
    };
    expect(mapBuildReviewFindingToHunks(finding, files)).toEqual([
      { kind: 'hunks', hunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }] },
    ]);
    const imprecise = {
      ...finding,
      anchor: { ...finding.anchor, locus: { ...finding.anchor.locus, contentHash: 'sha256:missing' } },
    };
    expect(mapBuildReviewFindingToHunks(imprecise, files)).toEqual([{ kind: 'file', path: 'src/example.ts' }]);
    const lap = { reviewScope: scope(), findings: [{ sourceId: 'source-a', finding }] };
    expect(
      settledBuildReviewHunks({
        changedFiles: files,
        mergeBase: 'base-a',
        policyIdentity: 'sha256:policy-a',
        laps: [lap],
        nonBlockingSourceIds: new Set(['source-a']),
      }),
    ).toEqual([{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }]);
    expect(
      settledBuildReviewHunks({
        changedFiles: files,
        mergeBase: 'base-a',
        policyIdentity: 'sha256:policy-a',
        laps: [lap],
        nonBlockingSourceIds: new Set(['source-a']),
        unappliedLiveSourceIds: new Set(['source-a']),
      }),
    ).toEqual([]);
  });

  // Covers: task:8
  it('Task 8: settles an acted source owned by a resolved applied action', () => {
    const finding = {
      concernKind: 'duplication',
      summary: 'duplicate',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/example.ts', contentHash: 'sha256:hunk-a', display: 'line' },
      },
    };
    const lap = { reviewScope: scope(), findings: [{ sourceId: 'implementationQuality:acted-source', finding }] };

    expect(
      settledBuildReviewHunks({
        changedFiles: changedFiles(),
        mergeBase: 'base-a',
        policyIdentity: 'sha256:policy-a',
        laps: [lap],
        resolvedAppliedActSourceIds: new Set(['implementationQuality:acted-source']),
      }),
    ).toEqual([{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }]);
  });

  // Covers: task:9
  it.each([
    {
      name: 'open act case',
      resolution: 'open' as const,
      effect: { kind: 'none' as const },
      expectedUnapplied: true,
    },
    {
      name: 'failed act case',
      resolution: 'resolved' as const,
      effect: { id: 'effect-failed', kind: 'action' as const, status: 'failed' as const, diagnostic: 'failed' },
      expectedUnapplied: true,
    },
    {
      name: 'reserved act case',
      resolution: 'resolved' as const,
      effect: { id: 'effect-reserved', kind: 'action' as const, status: 'reserved' as const },
      expectedUnapplied: true,
    },
    {
      name: 'open act case with an applied action effect',
      resolution: 'open' as const,
      effect: { id: 'effect-applied', kind: 'action' as const, status: 'applied' as const, workOrderId: 'order' },
      expectedUnapplied: false,
    },
  ])("Task 9: keeps H in R's delta for a $name", ({ resolution, effect, expectedUnapplied }) => {
    const finding = {
      concernKind: 'duplication',
      summary: 'duplicate',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/example.ts', contentHash: 'sha256:hunk-a', display: 'line' },
      },
    };
    const records = [
      {
        id: 'case-live',
        domain: 'build_review' as const,
        disposition: 'act' as const,
        priority: 'high' as const,
        rationale: 'must repair',
        confidence: 'high' as const,
        resolution,
        sources: [{ sourceId: 'live', outcome: 'acted' as const, recordedAt: '2026-10-25T00:00:00Z' }],
        effect,
      },
    ] satisfies readonly RemediationCaseRecord[];
    const live = buildReviewLiveActSourceIds(records);
    const lap = { reviewScope: scope(), findings: [{ sourceId: 'live', finding }] };

    expect(live.unappliedLiveSourceIds.has('live')).toBe(expectedUnapplied);
    expect(live.appliedLiveSourceIds.has('live')).toBe(!expectedUnapplied);
    const settled = settledBuildReviewHunks({
      changedFiles: changedFiles(),
      mergeBase: 'base-a',
      policyIdentity: 'sha256:policy-a',
      laps: [lap],
      unappliedLiveSourceIds: live.unappliedLiveSourceIds,
      appliedLiveSourceIds: live.appliedLiveSourceIds,
    });
    expect(settled).toEqual([]);
    expect(
      decide({ priorLaps: [{ lapId: lapId('lap-l1'), reviewScope: lap.reviewScope }], settledHunks: settled }),
    ).toMatchObject({ mode: 'delta', deltaHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }] });
  });

  // Covers: task:9
  it("Task 9: keeps H in R's delta when L1 blocks it and eligible L2 is clean", () => {
    const finding = {
      concernKind: 'duplication',
      summary: 'still blocks',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/example.ts', contentHash: 'sha256:hunk-a', display: 'line' },
      },
    };
    const l1 = { reviewScope: scope(), findings: [{ sourceId: 'blocking', finding }] };
    const l2 = {
      reviewScope: scope({ mode: 'delta', reason: 'delta', sequence: 2, predecessorLapId: lapId('lap-l1') }),
      findings: [],
    };
    const settled = settledBuildReviewHunks({
      changedFiles: changedFiles(),
      mergeBase: 'base-a',
      policyIdentity: 'sha256:policy-a',
      laps: [l1, l2],
    });

    expect(settled).toEqual([]);
    expect(
      decide({
        priorLaps: [
          { lapId: lapId('lap-l1'), reviewScope: l1.reviewScope },
          { lapId: lapId('lap-l2'), reviewScope: l2.reviewScope },
        ],
        settledHunks: settled,
      }),
    ).toMatchObject({ mode: 'delta', deltaHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }] });
  });

  // Covers: task:9
  it('Task 9: returns F to the next delta when its severity threshold is lowered or removed', () => {
    const finding = {
      concernKind: 'duplication',
      summary: 'previously advisory',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/example.ts', contentHash: 'sha256:hunk-a', display: 'line' },
      },
    };
    const lap = { reviewScope: scope(), findings: [{ sourceId: 'threshold-advisory', finding }] };
    const input = { changedFiles: changedFiles(), mergeBase: 'base-a', policyIdentity: 'sha256:policy-a', laps: [lap] };

    expect(settledBuildReviewHunks({ ...input, nonBlockingSourceIds: new Set(['threshold-advisory']) })).toEqual([
      { path: 'src/example.ts', contentHash: 'sha256:hunk-a' },
    ]);
    const afterThresholdChange = settledBuildReviewHunks(input);
    expect(afterThresholdChange).toEqual([]);
    expect(
      decide({
        priorLaps: [{ lapId: lapId('lap-l1'), reviewScope: lap.reviewScope }],
        settledHunks: afterThresholdChange,
      }),
    ).toMatchObject({ mode: 'delta', deltaHunks: [{ path: 'src/example.ts', contentHash: 'sha256:hunk-a' }] });
  });

  // Covers: task:9
  it('Task 9: keeps every P hunk in delta for an unapplied file-level source and makes an absent P a full lap', () => {
    const missing = {
      concernKind: 'duplication',
      summary: 'duplicate',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/gone.ts', contentHash: 'sha256:gone', display: 'line' },
      },
    };
    const fileLevel = {
      ...missing,
      anchor: { ...missing.anchor, locus: { ...missing.anchor.locus, path: 'src/example.ts' } },
    };
    const live = new Set(['file', 'missing']);
    const lap = {
      reviewScope: scope(),
      findings: [
        { sourceId: 'file', finding: fileLevel },
        { sourceId: 'missing', finding: missing },
      ],
    };

    expect(
      settledBuildReviewHunks({
        changedFiles: changedFiles(),
        mergeBase: 'base-a',
        policyIdentity: 'sha256:policy-a',
        laps: [lap],
        unappliedLiveSourceIds: live,
      }),
    ).toEqual([]);
    expect(
      decide({
        priorLaps: [{ lapId: lapId('lap-prior'), reviewScope: scope() }],
        settledHunks: [],
        openSourceUnmapped: true,
      }),
    ).toMatchObject({ mode: 'full', reason: 'open-source-unmapped' });
  });

  // Covers: task:9
  it('Task 9: keeps every P hunk for unapplied file or absent anchors but adds no hunk or full lap for applied-open sources', () => {
    const files: readonly ChangedFileReference[] = [
      {
        path: 'src/example.ts',
        changeKind: 'modified',
        hunks: [
          { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, contentHash: 'sha256:changed' },
          { oldStart: 10, oldCount: 1, newStart: 10, newCount: 1, contentHash: 'sha256:unsettled' },
          { oldStart: 20, oldCount: 1, newStart: 20, newCount: 1, contentHash: 'sha256:settled' },
        ],
      },
    ];
    const appliedSource = {
      concernKind: 'duplication',
      summary: 'the repaired anchor was rewritten',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/example.ts', contentHash: 'sha256:rewritten', display: 'old branch' },
      },
    };
    const unappliedSource = {
      concernKind: 'duplication',
      summary: 'still needs repair',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/example.ts', contentHash: 'sha256:unsettled', display: 'open branch' },
      },
    };
    const cases = [
      {
        id: 'case-applied',
        domain: 'build_review' as const,
        disposition: 'act' as const,
        priority: 'high' as const,
        rationale: 'repair is awaiting closure',
        confidence: 'high' as const,
        resolution: 'open' as const,
        sources: [{ sourceId: 'applied', outcome: 'acted' as const, recordedAt: '2026-10-25T00:00:00Z' }],
        effect: {
          id: 'effect-applied',
          kind: 'action' as const,
          status: 'applied' as const,
          workOrderId: 'order-applied',
        },
      },
      {
        id: 'case-unapplied',
        domain: 'build_review' as const,
        disposition: 'act' as const,
        priority: 'high' as const,
        rationale: 'repair remains open',
        confidence: 'high' as const,
        resolution: 'open' as const,
        sources: [{ sourceId: 'unapplied', outcome: 'acted' as const, recordedAt: '2026-10-25T00:00:01Z' }],
        effect: { kind: 'none' as const },
      },
    ] satisfies readonly RemediationCaseRecord[];
    const live = buildReviewLiveActSourceIds(cases);
    const l1 = {
      lapId: lapId('lap-l1'),
      reviewScope: scope({
        reviewedHunks: [
          { path: 'src/example.ts', contentHash: 'sha256:unsettled' },
          { path: 'src/example.ts', contentHash: 'sha256:settled' },
        ],
        deltaHunks: [
          { path: 'src/example.ts', contentHash: 'sha256:unsettled' },
          { path: 'src/example.ts', contentHash: 'sha256:settled' },
        ],
      }),
    };
    const sources = [
      { sourceId: 'applied', finding: appliedSource },
      { sourceId: 'unapplied', finding: unappliedSource },
    ];
    const settled = settledBuildReviewHunks({
      changedFiles: files,
      mergeBase: 'base-a',
      policyIdentity: 'sha256:policy-a',
      laps: [{ reviewScope: l1.reviewScope, findings: sources }],
      unappliedLiveSourceIds: live.unappliedLiveSourceIds,
      appliedLiveSourceIds: live.appliedLiveSourceIds,
    });

    expect(settled).toEqual([{ path: 'src/example.ts', contentHash: 'sha256:settled' }]);
    expect(
      hasUnappliedLiveSourceWithoutCurrentHunk({
        sources,
        unappliedLiveSourceIds: live.unappliedLiveSourceIds,
        changedFiles: files,
      }),
    ).toBe(false);
    expect(
      decide({
        changedFiles: files,
        priorLaps: [l1],
        settledHunks: settled,
        openSourceUnmapped: false,
      }),
    ).toMatchObject({
      mode: 'delta',
      deltaHunks: [
        { path: 'src/example.ts', contentHash: 'sha256:changed' },
        { path: 'src/example.ts', contentHash: 'sha256:unsettled' },
      ],
    });
  });

  // Covers: task:9
  it('Task 9: keeps H unsettled for testQuality unresolved markers and indeterminate candidates', () => {
    const unknown = buildReviewTestScopeUnknownSources({
      unresolvedMarkers: [{ selector: 'src/example.ts', reference: 'task:missing' }],
      indeterminateCandidates: [
        {
          candidateId: 'candidate-a',
          status: 'indeterminate',
          missingEvidenceReason: 'pinned bytes unavailable',
          sourceRegion: {
            path: 'src/example.ts',
            startLine: 1,
            endLine: 1,
            contentHash: 'sha256:hunk-a',
            display: 'test',
          },
          obligationReferences: ['task:1'],
        },
      ],
    });
    const lap = { reviewScope: scope(), findings: [] };

    expect(
      settledBuildReviewHunks({
        changedFiles: changedFiles(),
        mergeBase: 'base-a',
        policyIdentity: 'sha256:policy-a',
        laps: [lap],
        unknownSourceIds: new Set(unknown.map((source) => source.sourceId)),
        unknownSources: unknown,
      }),
    ).toEqual([]);
  });

  // Covers: task:7
  it('maps built-in anchors by content hash and falls back when their hunk is gone', () => {
    const files: readonly ChangedFileReference[] = [
      {
        path: 'src/auth.ts',
        changeKind: 'modified',
        hunks: [{ oldStart: 1, oldCount: 1, newStart: 4, newCount: 2, contentHash: 'sha256:auth' }],
      },
      {
        path: 'src/domain.ts',
        changeKind: 'modified',
        hunks: [{ oldStart: 8, oldCount: 1, newStart: 8, newCount: 1, contentHash: 'sha256:domain' }],
      },
    ];
    const security = {
      concernKind: 'injection',
      summary: 'unsafe command',
      evidenceLocations: [],
      anchor: {
        rubric: 'security' as const,
        locus: { path: 'src/auth.ts', contentHash: 'sha256:auth', display: 'command' },
      },
    } satisfies BuildReviewFinding;
    const implementation = {
      concernKind: 'duplication',
      summary: 'duplicate',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/domain.ts', contentHash: 'sha256:domain', display: 'branch' },
      },
    } satisfies BuildReviewFinding;

    expect(mapBuildReviewFindingToHunks(security, files)).toEqual([
      { kind: 'hunks', hunks: [{ path: 'src/auth.ts', contentHash: 'sha256:auth' }] },
    ]);
    expect(mapBuildReviewFindingToHunks(implementation, files)).toEqual([
      { kind: 'hunks', hunks: [{ path: 'src/domain.ts', contentHash: 'sha256:domain' }] },
    ]);
    expect(
      mapBuildReviewFindingToHunks(
        {
          ...security,
          anchor: { ...security.anchor, locus: { ...security.anchor.locus, contentHash: 'sha256:gone' } },
        },
        files,
      ),
    ).toEqual([{ kind: 'file', path: 'src/auth.ts' }]);
  });

  // Covers: task:7
  it('intersects custom and test-quality source regions with new-side hunks', () => {
    const files: readonly ChangedFileReference[] = [
      {
        path: 'test/widget.test.ts',
        changeKind: 'modified',
        hunks: [
          { oldStart: 2, oldCount: 1, newStart: 10, newCount: 3, contentHash: 'sha256:first' },
          { oldStart: 20, oldCount: 1, newStart: 30, newCount: 2, contentHash: 'sha256:second' },
        ],
      },
    ];
    const testRegion = {
      path: 'test/widget.test.ts',
      startLine: 12,
      endLine: 30,
      contentHash: 'sha256:anchored-test',
      display: 'widget persists state',
    };
    const custom = {
      concernId: 'custom:coverage',
      summary: 'coverage gap',
      evidenceLocations: [],
      sourceRegions: [testRegion],
    } satisfies BuildReviewCustomFinding;
    const references = buildReviewFindingReferenceContext({
      rubric: 'testQuality',
      changedTestSelectors: [testRegion.path],
      changedFiles: files,
      testScope: {
        targets: [
          {
            source: { fileName: testRegion.path, side: 'head' },
            declaration: {
              kind: 'test',
              titleChain: [testRegion.display],
              occurrence: 0,
              span: { start: 30, end: 90 },
            },
          },
        ],
        evidence: [
          {
            source: { fileName: testRegion.path, side: 'head' },
            region: { start: 30, end: 90 },
            startLine: testRegion.startLine,
            endLine: testRegion.endLine,
          },
        ],
      },
    } as never);
    const anchor = parseBuildReviewFindingAnchor(
      {
        rubric: 'testQuality',
        locus: {
          path: testRegion.path,
          contentHash: 'sha256:66f03846005a531480a01c22ab5e34b127efca5d4dbd2e0a92c9222be72f7c3d',
          display: testRegion.display,
        },
      },
      references,
    )!;
    const testQuality = {
      concernKind: 'test-insensitive',
      summary: 'does not observe',
      evidenceLocations: [],
      anchor,
    } satisfies BuildReviewFinding;

    const expected = [
      {
        kind: 'hunks',
        hunks: [
          { path: 'test/widget.test.ts', contentHash: 'sha256:first' },
          { path: 'test/widget.test.ts', contentHash: 'sha256:second' },
        ],
      },
    ];
    expect(mapBuildReviewFindingToHunks(testQuality, files)).toEqual(expected);
    expect(mapBuildReviewFindingToHunks(custom, files)).toEqual(expected);
    expect(
      mapBuildReviewFindingToHunks(
        { ...custom, sourceRegions: [{ ...testRegion, startLine: 20, endLine: 21 }] },
        files,
      ),
    ).toEqual([{ kind: 'file', path: 'test/widget.test.ts' }]);
  });

  // Covers: task:7
  it('preserves every custom path and keeps a fallback path in delta scope', () => {
    const files: readonly ChangedFileReference[] = [
      {
        path: 'src/intersects.ts',
        changeKind: 'modified',
        hunks: [{ oldStart: 2, oldCount: 1, newStart: 10, newCount: 2, contentHash: 'sha256:intersects' }],
      },
      {
        path: 'src/fallback.ts',
        changeKind: 'modified',
        hunks: [{ oldStart: 2, oldCount: 1, newStart: 30, newCount: 2, contentHash: 'sha256:fallback' }],
      },
    ];
    const finding = {
      concernId: 'custom:two-paths',
      summary: 'cross-file concern',
      evidenceLocations: [],
      sourceRegions: [
        { path: 'src/intersects.ts', startLine: 10, endLine: 10, contentHash: 'sha256:region-a', display: 'first' },
        { path: 'src/fallback.ts', startLine: 3, endLine: 3, contentHash: 'sha256:region-b', display: 'second' },
      ],
    } satisfies BuildReviewCustomFinding;

    expect(mapBuildReviewFindingToHunks(finding, files)).toEqual([
      { kind: 'hunks', hunks: [{ path: 'src/intersects.ts', contentHash: 'sha256:intersects' }] },
      { kind: 'file', path: 'src/fallback.ts' },
    ]);
    expect(
      isBuildReviewFindingOutOfDelta(finding, {
        changedFiles: files,
        reviewScope: { mode: 'delta', deltaHunks: [{ path: 'src/fallback.ts', contentHash: 'sha256:fallback' }] },
      }),
    ).toBe(false);
  });

  // Covers: task:7
  it('deduplicates identical hunk identities and maps a fused hunk only once', () => {
    const repeated: readonly ChangedFileReference[] = [
      {
        path: 'src/repeated.ts',
        changeKind: 'modified',
        hunks: [
          { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, contentHash: 'sha256:same' },
          { oldStart: 20, oldCount: 1, newStart: 20, newCount: 1, contentHash: 'sha256:same' },
        ],
      },
    ];
    const repeatedFinding = {
      concernKind: 'duplication',
      summary: 'same bytes',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/repeated.ts', contentHash: 'sha256:same', display: 'duplicate hunk' },
      },
    } satisfies BuildReviewFinding;
    const fused: readonly ChangedFileReference[] = [
      {
        path: 'src/fused.ts',
        changeKind: 'modified',
        hunks: [{ oldStart: 10, oldCount: 2, newStart: 10, newCount: 3, contentHash: 'sha256:fused' }],
      },
    ];
    const fusedFinding = {
      concernKind: 'duplication',
      summary: 'fused edit',
      evidenceLocations: [],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/fused.ts', contentHash: 'sha256:fused', display: 'fused hunk' },
      },
    } satisfies BuildReviewFinding;

    expect(mapBuildReviewFindingToHunks(repeatedFinding, repeated)).toEqual([
      { kind: 'hunks', hunks: [{ path: 'src/repeated.ts', contentHash: 'sha256:same' }] },
    ]);
    expect(mapBuildReviewFindingToHunks(fusedFinding, fused)).toEqual([
      { kind: 'hunks', hunks: [{ path: 'src/fused.ts', contentHash: 'sha256:fused' }] },
    ]);
  });
});
