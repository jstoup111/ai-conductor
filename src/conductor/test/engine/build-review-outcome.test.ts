// Covers: task:32, task:9, task:11, task:13, task:14, task:15
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  applyBuildReviewOutcome,
  describeBuildReviewScopeIncompleteFaults,
} from '../../src/engine/build-review-outcome.js';
import {
  joinBuildReviewRubricOutcomes,
  projectBuildReviewAggregateSources,
} from '../../src/engine/build-review-aggregate.js';
import { buildReviewAdjudicationSourceId } from '../../src/engine/build-review-adjudication-context.js';
import {
  formatBuildReviewPendingActionPreview,
  formatBuildReviewResolutionForecasts,
  projectBuildReviewPendingActions,
} from '../../src/engine/build-review-adjudication.js';
import type { RemediationCaseJudgement, RemediationCaseRow } from '../../src/engine/remediation-case-artifact.js';
import { RemediationCaseStore, type RemediationCaseStoreState } from '../../src/engine/remediation-case-store.js';
import {
  markBuildReviewWorkOrderAttempted,
  publishBuildReviewWorkOrder,
} from '../../src/engine/build-review-work-order.js';
import type { ConductorEvent } from '../../src/types/events.js';

const roots: string[] = [];
const feature = { version: 'v1' as const, repository: '/repo', feature: 'outcome' };

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function root(): Promise<string> {
  const value = await mkdtemp(join(process.env.TMPDIR!, 'build-review-outcome-'));
  roots.push(value);
  return value;
}

const aggregate = joinBuildReviewRubricOutcomes({
  lapId: 'outcome-lap' as never,
  snapshotDigest: 'outcome-snapshot',
  results: {
    testQuality: {
      kind: 'judged',
      rubric: 'testQuality',
      lapId: 'outcome-lap' as never,
      snapshotDigest: 'outcome-snapshot',
      contractVersion: 'v3',
      verdict: 'FAIL',
      findings: [
        {
          concernKind: 'test-insensitive',
          summary: 'The changed test is insensitive.',
          evidenceLocations: ['test/outcome.test.ts:1'],
          anchor: {
            rubric: 'testQuality',
            locus: { path: 'test/outcome.test.ts', contentHash: 'sha256:outcome', display: 'outcome test' },
          },
        },
      ],
    },
  },
});
const source = projectBuildReviewAggregateSources(aggregate)![0]!;

function actionJudgement(): RemediationCaseJudgement {
  const sourceId = buildReviewAdjudicationSourceId(source);
  return {
    mode: 'case-v2',
    domain: 'build_review',
    sourceOutcomes: [{ sourceId, outcome: 'acted', caseRef: 'repair-case' }],
    cases: [
      {
        caseRef: 'repair-case',
        disposition: 'act',
        priority: 'high',
        confidence: 'high',
        rationale: 'The admitted task repairs this verified finding.',
        effect: {
          kind: 'action',
          route: 'build',
          tasks: [
            {
              title: 'Repair the test sensitivity.',
              admittedTaskIds: ['32'],
              admissionRationale: 'Task 32 owns this outcome boundary.',
            },
          ],
        },
      },
    ],
    consistency: {
      verdict: 'consistent',
      sourceIds: [sourceId],
      caseRefs: ['repair-case'],
      rationale: 'One admitted repair covers the complete source set.',
    },
  };
}

function escalationJudgement(): RemediationCaseJudgement {
  const sourceId = buildReviewAdjudicationSourceId(source);
  return {
    mode: 'case-v2',
    domain: 'build_review',
    sourceOutcomes: [{ sourceId, outcome: 'escalate', caseRef: 'plan-stop' }],
    cases: [
      {
        caseRef: 'plan-stop',
        disposition: 'escalate',
        priority: 'high',
        confidence: 'high',
        rationale: 'The approved plan needs an owner decision before repair.',
        effect: { kind: 'none' },
        escalation: { owner: 'plan' },
      },
    ],
    consistency: {
      verdict: 'blocked',
      sourceIds: [sourceId],
      caseRefs: ['plan-stop'],
      rationale: 'The source cannot be repaired under the current approved plan.',
    },
  };
}

function coordinatorInput(projectRoot: string, judge: (context: unknown) => Promise<RemediationCaseJudgement>) {
  return {
    projectRoot,
    feature,
    operatorResolvedFindingIds: new Set<string>(),
    mechanical: 'healthy' as const,
    judge,
    chargeInput: { treeHash: 'tree-outcome', resolvedCount: 1, reason: 'outcome fixture' },
    generateId: (() => {
      const ids = ['case-outcome', 'effect-outcome'];
      return () => ids.shift()!;
    })(),
    readPlanContract: async () => ({
      path: '.docs/plans/example.md',
      pointers: [],
      admittedTaskContracts: [{ id: '32', contract: 'Shared outcome operation.' }],
    }),
    readTaskStatus: async () => ({ path: '.pipeline/task-status.json', tasks: [{ id: '32', status: 'in_progress' }] }),
  };
}

describe('applyBuildReviewOutcome', () => {
  it('admits one validated repair through exactly one adjudicator', async () => {
    const projectRoot = await root();
    const judge = vi.fn(async () => actionJudgement());
    const input = coordinatorInput(projectRoot, judge);

    await expect(applyBuildReviewOutcome({ recordedAggregate: aggregate, adjudication: input })).resolves.toMatchObject(
      { kind: 'repair', lapId: aggregate.lapId, caseIds: ['case-outcome'], remainingInfrastructure: false },
    );
    expect(judge).toHaveBeenCalledTimes(1);
  });

  it('refuses a partial/raw settled branch without judging or charging', async () => {
    const projectRoot = await root();
    const judge = vi.fn(async () => actionJudgement());
    const charge = vi.fn();

    await expect(
      applyBuildReviewOutcome({
        recordedAggregate: { results: {} },
        adjudication: { ...coordinatorInput(projectRoot, judge), chargeEffect: charge },
      }),
    ).resolves.toMatchObject({
      kind: 'infrastructure',
      status: 'halt',
      reason: 'build-review aggregate is not a complete settled lap',
    });
    expect(judge).not.toHaveBeenCalled();
    expect(charge).not.toHaveBeenCalled();
  });

  it('returns a durable owner stop without turning escalation into a deferral or charge', async () => {
    const projectRoot = await root();
    const judge = vi.fn(async () => escalationJudgement());
    const charge = vi.fn();

    const outcome = await applyBuildReviewOutcome({
      recordedAggregate: aggregate,
      adjudication: { ...coordinatorInput(projectRoot, judge), chargeEffect: charge },
    });
    expect(outcome).toMatchObject({
      kind: 'decision-stop',
      lapId: aggregate.lapId,
      stops: [{ caseId: 'case-outcome', owner: 'plan' }],
      remainingInfrastructure: false,
    });
    expect(judge).toHaveBeenCalledTimes(1);
    expect(charge).not.toHaveBeenCalled();
  });

  it('consumes an already-settled recorded lap without a content adjudicator', async () => {
    const projectRoot = await root();
    const judge = vi.fn(async () => actionJudgement());
    const input = {
      recordedAggregate: aggregate,
      adjudication: {
        ...coordinatorInput(projectRoot, judge),
        operatorResolvedFindingIds: new Set([source.findingId]),
      },
    };

    await expect(applyBuildReviewOutcome(input)).resolves.toMatchObject({ kind: 'settled', lapId: aggregate.lapId });

    expect(judge).not.toHaveBeenCalled();
  });

  it('preserves the no-content infrastructure route and does not re-dispatch an exact settled aggregate', async () => {
    const projectRoot = await root();
    const judge = vi.fn(async () => actionJudgement());
    const charge = vi.fn();
    const infrastructureOnly = joinBuildReviewRubricOutcomes({
      lapId: 'infrastructure-lap' as never,
      snapshotDigest: 'infrastructure-snapshot',
      results: {
        testQuality: {
          kind: 'infrastructure-failure',
          rubric: 'testQuality',
          reason: 'provider-error',
          detail: 'review runner was unavailable',
        },
      },
    });

    await expect(
      applyBuildReviewOutcome({
        recordedAggregate: infrastructureOnly,
        adjudication: { ...coordinatorInput(projectRoot, judge), mechanical: 'retry', chargeEffect: charge },
      }),
    ).resolves.toMatchObject({ kind: 'infrastructure', lapId: infrastructureOnly.lapId, status: 'retry' });

    const settled = {
      recordedAggregate: aggregate,
      adjudication: {
        ...coordinatorInput(projectRoot, judge),
        chargeEffect: charge,
        operatorResolvedFindingIds: new Set([source.findingId]),
      },
    };
    await expect(applyBuildReviewOutcome(settled)).resolves.toMatchObject({ kind: 'settled', lapId: aggregate.lapId });
    await expect(applyBuildReviewOutcome(settled)).resolves.toMatchObject({ kind: 'settled', lapId: aggregate.lapId });
    expect(judge).not.toHaveBeenCalled();
    expect(charge).not.toHaveBeenCalled();
  });

  // Covers: task:3, task:11, task:rem-prd-audit-3r1
  it('collects every repeat stop before reserving a sibling action', async () => {
    const projectRoot = await root();
    const completeAggregate = joinBuildReviewRubricOutcomes({
      lapId: 'complete-stop-lap' as never,
      snapshotDigest: 'complete-stop-snapshot',
      results: {
        testQuality: {
          kind: 'judged',
          rubric: 'testQuality',
          lapId: 'complete-stop-lap' as never,
          snapshotDigest: 'complete-stop-snapshot',
          contractVersion: 'v3',
          verdict: 'FAIL',
          findings: ['repeat-a', 'repeat-b', 'regression', 'exhausted'].map((summary, index) => ({
            concernKind: 'test-insensitive',
            summary,
            evidenceLocations: [`test/complete-stop-${index}.test.ts:1`],
            anchor: {
              rubric: 'testQuality' as const,
              locus: {
                path: `test/complete-stop-${index}.test.ts`,
                contentHash: `sha256:complete-stop-${index}`,
                display: summary,
              },
            },
          })),
        },
      },
    });
    const sources = projectBuildReviewAggregateSources(completeAggregate)!;
    const sourceIds = sources.map(buildReviewAdjudicationSourceId);
    const store = new RemediationCaseStore(projectRoot, feature);
    const record = (
      id: string,
      sourceId: string,
      resolution: 'open' | 'resolved',
      recurrenceOf?: readonly string[],
    ) => ({
      id,
      domain: 'build_review' as const,
      disposition: 'act' as const,
      priority: 'high' as const,
      confidence: 'high' as const,
      rationale: `${id} is durable repeat evidence.`,
      resolution,
      sources: [{ sourceId, outcome: 'acted' as const, recordedAt: '2026-12-27T00:00:00.000Z' }],
      effect: { id: `effect-${id}`, kind: 'action' as const, status: 'applied' as const, workOrderId: `order-${id}` },
      ...(recurrenceOf === undefined ? {} : { recurrenceOf }),
    });
    const seeded = await store.mutate(async () => ({
      value: undefined,
      // A v1 state proves the new halt scan preserves legacy readability.
      nextState: {
        version: 'v1',
        feature,
        cases: [
          record('case-repeat-a', sourceIds[0]!, 'open'),
          record('case-repeat-b', sourceIds[1]!, 'open'),
          record('case-regression', sourceIds[2]!, 'resolved'),
          record('case-lineage-a', sourceIds[3]!, 'resolved'),
          record('case-lineage-b', sourceIds[3]!, 'resolved', ['case-lineage-a']),
          record('case-lineage-c', sourceIds[3]!, 'resolved', ['case-lineage-a', 'case-lineage-b']),
        ],
      } satisfies RemediationCaseStoreState,
    }));
    expect(seeded.ok).toBe(true);
    await publishBuildReviewWorkOrder(projectRoot, {
      version: 'v1',
      domain: 'build_review',
      feature,
      effectId: 'effect-case-repeat-a',
      cases: [
        { caseId: 'case-repeat-a', priority: 'high', tasks: [{ title: 'Prior repeat A' }] },
        { caseId: 'case-repeat-b', priority: 'high', tasks: [{ title: 'Prior repeat B' }] },
      ],
    });
    await markBuildReviewWorkOrderAttempted(projectRoot, feature);

    const events: Extract<ConductorEvent, { type: 'remediation_semantic_repeat_halt' }>[] = [];
    const judgement: RemediationCaseJudgement = {
      mode: 'case-v1',
      domain: 'build_review',
      sourceOutcomes: sourceIds.map((sourceId, index) => ({
        sourceId,
        outcome: 'acted' as const,
        caseRef: ['repeat-a', 'repeat-b', 'regression', 'exhausted'][index]!,
      })),
      cases: (
        [
          ['repeat-a', 'case-repeat-a'],
          ['repeat-b', 'case-repeat-b'],
          ['regression', 'case-regression'],
          ['exhausted', undefined],
        ] as const
      ).map(([caseRef, existingCaseId]) => ({
        caseRef,
        disposition: 'act' as const,
        priority: 'high' as const,
        confidence: 'high' as const,
        rationale: `${caseRef} remains a live stop.`,
        ...(existingCaseId === undefined ? {} : { existingCaseId }),
        ...(caseRef === 'regression'
          ? { reRaise: { kind: 'repeat' as const, reason: 'The resolved defect returned.' } }
          : {}),
        effect: {
          kind: 'action' as const,
          route: 'build' as const,
          tasks: [{ title: `Repair ${caseRef}` }],
        },
      })) satisfies readonly RemediationCaseRow[],
    };
    const outcome = await applyBuildReviewOutcome({
      recordedAggregate: completeAggregate,
      adjudication: {
        ...coordinatorInput(projectRoot, async () => judgement),
        generateId: () => 'sibling-must-not-reserve',
        emit: async (event) => {
          if (event.type === 'remediation_semantic_repeat_halt') events.push(event);
        },
      },
    });

    expect(outcome).toMatchObject({
      kind: 'infrastructure',
      status: 'halt',
      reason: expect.stringContaining('case-repeat-a'),
    });
    if (outcome.kind !== 'infrastructure') throw new Error('expected semantic halt');
    for (const caseId of ['case-repeat-a', 'case-repeat-b', 'case-regression', 'case-lineage-c']) {
      expect(outcome.reason).toContain(caseId);
    }
    const stopLine = (caseId: string) => outcome.reason.split('\n').find((line) => line.includes(caseId));
    expect(stopLine('case-repeat-a')).toContain('semantic remediation case repeat case-repeat-a');
    expect(stopLine('case-repeat-a')).toContain(
      'resolve with ai-conductor build-review resolve-case --feature outcome --case case-repeat-a --rationale "<why>"',
    );
    expect(stopLine('case-repeat-b')).toContain('semantic remediation case repeat case-repeat-b');
    expect(stopLine('case-repeat-b')).toContain(
      'resolve with ai-conductor build-review resolve-case --feature outcome --case case-repeat-b --rationale "<why>"',
    );
    expect(stopLine('case-regression')).toContain('semantic remediation case regression case-regression');
    expect(stopLine('case-regression')).toContain(
      'accept with ai-conductor build-review accept --feature outcome --lap complete-stop-lap --finding ',
    );
    expect(stopLine('case-lineage-c')).toContain(
      'semantic remediation case recurrence limit case-lineage-c: lineage case-lineage-a, case-lineage-b, case-lineage-c has 3 applied attempts (limit 3)',
    );
    expect(stopLine('case-lineage-c')).toContain(
      'inspect with ai-conductor build-review findings --feature outcome; accept the finding or fix it in the feature worktree, then clear with ai-conductor halt clear --feature outcome --rationale "<why>"',
    );
    expect(events).toHaveLength(4);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ caseId: 'case-repeat-a', reason: 'already-attempted' }),
        expect.objectContaining({ caseId: 'case-repeat-b', reason: 'already-attempted' }),
        expect.objectContaining({
          caseId: 'case-regression',
          reason: 'regressed',
          reRaiseKind: 'repeat',
          lineageCaseIds: ['case-regression'],
          appliedAttempts: 1,
        }),
        expect.objectContaining({
          caseId: 'case-lineage-c',
          reason: 'recurrence-limit',
          lineageCaseIds: ['case-lineage-a', 'case-lineage-b', 'case-lineage-c'],
        }),
      ]),
    );
    const after = await store.read();
    if (!after.ok) throw new Error(after.reason);
    expect(after.state.cases.find((item) => item.id === 'case-repeat-a')?.sources).toHaveLength(1);
    expect(after.state.cases.find((item) => item.id === 'case-repeat-b')?.sources).toHaveLength(1);
    expect(after.state.cases.some((item) => item.id === 'sibling-must-not-reserve')).toBe(false);
    // Every refusal, including the fourth lineage attempt, stops before a
    // repair route or ledger charge is created.
    await expect(readFile(join(projectRoot, '.pipeline', 'kickback-ledger.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });

    // The cap is not a blanket partial-resume ban: the same narrower Y/X
    // selection charges and routes normally when its lineage is below the cap.
    const { chargeBuildReviewEffectInLedger } = await import('../../src/engine/kickback-ledger.js');
    const underCap = await haltedBatch();
    await underCap.resolve('case-A');
    await underCap.clear();
    const admitted = await underCap.resume({ chargeEffect: chargeBuildReviewEffectInLedger });
    expect(admitted.outcome).toMatchObject({ kind: 'repair' });
    expect(admitted.order.cases).toMatchObject([
      { tasks: [{ title: 'Repair X' }] },
      { tasks: [{ title: 'Repair Y' }] },
    ]);
    const ledger = JSON.parse(
      await readFile(join(underCap.projectRoot, '.pipeline', 'kickback-ledger.json'), 'utf8'),
    ) as { gates: { build_review: { count: number; chargedEffectIds: string[] } } };
    expect(ledger.gates.build_review).toMatchObject({ count: 1 });
    expect(ledger.gates.build_review.chargedEffectIds).toHaveLength(1);
  });

  // Covers: task:6
  it('reports that no repair remains instead of promising BUILD for a sole repeat', async () => {
    const projectRoot = await root();
    const store = new RemediationCaseStore(projectRoot, feature);
    const sourceId = buildReviewAdjudicationSourceId(source);
    const seeded = await store.mutate(async () => ({
      value: undefined,
      nextState: {
        version: 'v1',
        feature,
        cases: [
          {
            id: 'case-sole-repeat',
            domain: 'build_review',
            disposition: 'act',
            priority: 'high',
            confidence: 'high',
            rationale: 'The prior repair was attempted.',
            resolution: 'open',
            sources: [{ sourceId, outcome: 'acted', recordedAt: '2026-12-27T00:00:00.000Z' }],
            effect: { id: 'effect-sole-repeat', kind: 'action', status: 'applied', workOrderId: 'order-sole-repeat' },
          },
        ],
      } satisfies RemediationCaseStoreState,
    }));
    expect(seeded.ok).toBe(true);
    await publishBuildReviewWorkOrder(projectRoot, {
      version: 'v1',
      domain: 'build_review',
      feature,
      effectId: 'effect-sole-repeat',
      cases: [{ caseId: 'case-sole-repeat', priority: 'high', tasks: [{ title: 'Prior repair' }] }],
    });
    await markBuildReviewWorkOrderAttempted(projectRoot, feature);
    const soleRepeat: RemediationCaseJudgement = {
      mode: 'case-v1',
      domain: 'build_review',
      sourceOutcomes: [{ sourceId, outcome: 'acted', caseRef: 'sole-repeat' }],
      cases: [
        {
          caseRef: 'sole-repeat',
          existingCaseId: 'case-sole-repeat',
          disposition: 'act',
          priority: 'high',
          confidence: 'high',
          rationale: 'No remaining repair is admitted.',
          effect: {
            kind: 'action',
            route: 'build',
            tasks: [{ title: 'Already attempted repair' }],
          },
        },
      ],
    };

    const outcome = await applyBuildReviewOutcome({
      recordedAggregate: aggregate,
      adjudication: coordinatorInput(projectRoot, async () => soleRepeat),
    });

    expect(outcome).toMatchObject({ kind: 'infrastructure', status: 'halt' });
    if (outcome.kind !== 'infrastructure') throw new Error('expected semantic halt');
    expect(outcome.reason).toContain('no repair remains; BUILD will not start');
    expect(outcome.reason).not.toContain('ready for BUILD:');
  });
});

/**
 * A halted batch exactly as production leaves it: two attempted repeats A and
 * B, X independent, Y requiring A, and Z requiring B. Every later assertion is
 * made through `applyBuildReviewOutcome` resuming that durable state.
 */
const RESUME_REFS = ['A', 'B', 'X', 'Y', 'Z'] as const;
type ResumeRef = (typeof RESUME_REFS)[number];

function resumeAggregate(refs: readonly ResumeRef[]) {
  return joinBuildReviewRubricOutcomes({
    lapId: 'resume-lap' as never,
    snapshotDigest: 'resume-snapshot',
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId: 'resume-lap' as never,
        snapshotDigest: 'resume-snapshot',
        contractVersion: 'v3',
        verdict: 'FAIL',
        findings: refs.map((ref) => ({
          concernKind: 'test-insensitive',
          summary: `finding ${ref}`,
          evidenceLocations: [`test/resume-${ref}.test.ts:1`],
          anchor: {
            rubric: 'testQuality' as const,
            locus: { path: `test/resume-${ref}.test.ts`, contentHash: `sha256:resume-${ref}`, display: ref },
          },
        })),
      },
    },
  });
}

function resumeJudgement(
  refs: readonly ResumeRef[],
  sourceIdOf: (ref: ResumeRef) => string,
  requires: Record<'X' | 'Y' | 'Z', readonly string[]> = { X: [], Y: ['A'], Z: ['B'] },
): RemediationCaseJudgement {
  return {
    mode: 'case-v1',
    domain: 'build_review',
    sourceOutcomes: refs.map((ref) => ({ sourceId: sourceIdOf(ref), outcome: 'acted' as const, caseRef: ref })),
    cases: refs.map((ref) => ({
      caseRef: ref,
      ...(ref === 'A' || ref === 'B' ? { existingCaseId: `case-${ref}` } : {}),
      disposition: 'act' as const,
      priority: 'high' as const,
      confidence: 'high' as const,
      rationale: `${ref} is a verified finding.`,
      effect: {
        kind: 'action' as const,
        route: 'build' as const,
        tasks: [
          ref === 'A' || ref === 'B'
            ? { title: `Repair ${ref} again` }
            : {
                title: `Repair ${ref}`,
                requiresCases: requires[ref],
                requiresCasesRationale: `${ref} depends only on ${requires[ref].join(', ') || 'nothing'}.`,
              },
        ],
      },
    })),
  };
}

async function haltedBatch(
  refs: readonly ResumeRef[] = RESUME_REFS,
  requires: Record<'X' | 'Y' | 'Z', readonly string[]> = { X: [], Y: ['A'], Z: ['B'] },
) {
  const projectRoot = await root();
  const recorded = resumeAggregate(refs);
  const sources = projectBuildReviewAggregateSources(recorded)!;
  const sourceIdOf = (ref: ResumeRef) => buildReviewAdjudicationSourceId(sources[refs.indexOf(ref)]!);
  const store = new RemediationCaseStore(projectRoot, feature);
  const attemptedCase = (ref: 'A' | 'B') => ({
    id: `case-${ref}`,
    domain: 'build_review' as const,
    disposition: 'act' as const,
    priority: 'high' as const,
    confidence: 'high' as const,
    rationale: `${ref} was already repaired once.`,
    resolution: 'open' as const,
    sources: [{ sourceId: sourceIdOf(ref), outcome: 'acted' as const, recordedAt: '2026-12-27T00:00:00.000Z' }],
    effect: { id: `effect-${ref}`, kind: 'action' as const, status: 'applied' as const, workOrderId: `order-${ref}` },
  });
  expect(
    (
      await store.mutate(async () => ({
        value: undefined,
        nextState: {
          version: 'v1',
          feature,
          cases: [attemptedCase('A'), attemptedCase('B')],
        } as RemediationCaseStoreState,
      }))
    ).ok,
  ).toBe(true);
  await publishBuildReviewWorkOrder(projectRoot, {
    version: 'v1',
    domain: 'build_review',
    feature,
    effectId: 'effect-A',
    cases: [
      { caseId: 'case-A', priority: 'high', tasks: [{ title: 'Prior repair A' }] },
      { caseId: 'case-B', priority: 'high', tasks: [{ title: 'Prior repair B' }] },
    ],
  });
  await markBuildReviewWorkOrderAttempted(projectRoot, feature);
  const judgement = resumeJudgement(refs, sourceIdOf, requires);
  let id = 0;
  const adjudication = (overrides: Partial<ReturnType<typeof coordinatorInput>> & Record<string, unknown> = {}) => ({
    ...coordinatorInput(projectRoot, async () => judgement),
    generateId: () => `resume-id-${++id}`,
    ...overrides,
  });
  const halt = await applyBuildReviewOutcome({ recordedAggregate: recorded, adjudication: adjudication() });
  expect(halt).toMatchObject({ kind: 'infrastructure', status: 'halt' });
  const halted = await store.read();
  if (!halted.ok || halted.state.version !== 'v4' || !halted.state.pendingBuildReviewBatch)
    throw new Error('expected a durable pending batch');
  const batch = halted.state.pendingBuildReviewBatch;
  return {
    projectRoot,
    store,
    batch,
    halt,
    judgement,
    sourceIdOf,
    resolve: async (caseId: string) => {
      const resolved = await store.resolveByOperator({
        caseId,
        operator: 'op',
        rationale: 'Accepted after review.',
        resolvedAt: new Date().toISOString(),
      });
      expect(resolved).toMatchObject({ ok: true, value: { kind: 'resolved' } });
    },
    clear: async (clearance: { batchId?: string; feature?: string; batchChild?: number } = {}) => {
      await mkdir(join(projectRoot, '.pipeline'), { recursive: true });
      await appendFile(
        join(projectRoot, '.pipeline', 'events.jsonl'),
        `${JSON.stringify({
          type: 'halt_clear_authorized',
          feature: clearance.feature ?? feature.feature,
          operator: 'op',
          rationale: 'cleared',
          haltClass: 'needs-human',
          step: 'build_review',
          batchId: clearance.batchId ?? batch.id,
          ...(clearance.batchChild === undefined ? {} : { batchChild: clearance.batchChild }),
          ts: new Date().toISOString(),
        })}\n`,
      );
    },
    resume: async (overrides: Record<string, unknown> = {}, laterRefs?: readonly ResumeRef[]) => {
      // A later lap re-raises only `laterRefs`; the judge sees and answers exactly those.
      const lapAggregate = laterRefs === undefined ? recorded : resumeAggregate(laterRefs);
      const lapJudgement =
        laterRefs === undefined
          ? judgement
          : resumeJudgement(
              laterRefs,
              (ref) =>
                buildReviewAdjudicationSourceId(
                  projectBuildReviewAggregateSources(lapAggregate)![laterRefs.indexOf(ref)]!,
                ),
              requires,
            );
      const judge = vi.fn(async () => lapJudgement);
      const charge = vi.fn(async () => ({
        status: 'charged' as const,
        exhausted: false,
        cumulativeExhausted: false,
        entry: { count: 1, cumulative: 1 },
      }));
      const repeatHalts: string[] = [];
      const outcome = await applyBuildReviewOutcome({
        recordedAggregate: lapAggregate,
        adjudication: adjudication({
          judge,
          chargeEffect: charge as never,
          emit: async (event: ConductorEvent) => {
            if (event.type === 'remediation_semantic_repeat_halt') repeatHalts.push(event.caseId);
          },
          ...overrides,
        }),
      });
      const after = await store.read();
      if (!after.ok) throw new Error(after.reason);
      const order = JSON.parse(
        await readFile(join(projectRoot, '.pipeline', 'build-review-work-order.json'), 'utf8'),
      ) as { cases: { caseId: string; tasks: { title: string }[] }[] };
      return { outcome, judge, charge, repeatHalts, cases: after.state.cases, order };
    },
  };
}

describe('resuming a halted build-review batch through applyBuildReviewOutcome', () => {
  // Covers: task:5
  it('renders both resolution forecasts from applyBuildReviewOutcome without admitting preview repairs', async () => {
    const halted = await haltedBatch(['A', 'B', 'X', 'Y'], { X: ['A'], Y: ['A', 'B'], Z: [] });

    expect(halted.halt).toMatchObject({ kind: 'infrastructure', status: 'halt' });
    if (halted.halt.kind !== 'infrastructure') throw new Error('expected repeat halt');
    expect(halted.halt.reason).toContain('resolving A: ready for BUILD: X');
    expect(halted.halt.reason).toContain('resolving B: ready for BUILD: none');
    expect(halted.halt.reason).toContain('Y (waiting-prerequisite: B)');
    expect(halted.halt.reason).toContain('X (waiting-prerequisite: A), Y (waiting-prerequisite: A)');

    const order = JSON.parse(
      await readFile(join(halted.projectRoot, '.pipeline', 'build-review-work-order.json'), 'utf8'),
    ) as { cases: { caseId: string }[] };
    // The halt's original repeats remain recorded; forecasts never create X/Y work.
    expect(order.cases.map((row) => row.caseId)).toEqual(['case-A', 'case-B']);
  });

  // Covers: task:9, task:10
  it('reserves and charges only the ready repairs once A is resolved and its batch cleared', async () => {
    const halted = await haltedBatch();
    await halted.resolve('case-A');
    await halted.clear();

    const resumed = await halted.resume();

    expect(resumed.judge).not.toHaveBeenCalled();
    expect(resumed.charge).toHaveBeenCalledTimes(1);
    expect(resumed.outcome).toMatchObject({ kind: 'repair' });
    const titles = resumed.order.cases.flatMap((row) => row.tasks.map((task) => task.title));
    expect(titles.sort()).toEqual(['Repair X', 'Repair Y']);
    expect(resumed.cases.find((record) => record.id === 'case-B')).toMatchObject({ resolution: 'open' });
    expect(resumed.cases.some((record) => record.rationale === 'Z is a verified finding.')).toBe(false);
  });

  // Covers: task:12
  it('keeps a held repeat attempted after the narrower order is attempted, so the next lap halts on it', async () => {
    const halted = await haltedBatch();
    await halted.resolve('case-A');
    await halted.clear();
    expect((await halted.resume()).outcome).toMatchObject({ kind: 'repair' });
    // BUILD stamps its narrower order attempted, replacing the order's earlier A/B evidence.
    await markBuildReviewWorkOrderAttempted(halted.projectRoot, feature);

    // BUILD fixed A, X and Y; only B's finding is raised again.
    const nextLap = await halted.resume(
      { chargeInput: { treeHash: 'tree-after-build', resolvedCount: 1, reason: 'outcome fixture' } },
      ['B'],
    );

    expect(nextLap.charge).not.toHaveBeenCalled();
    expect(nextLap.outcome).toMatchObject({
      kind: 'infrastructure',
      status: 'halt',
      reason: expect.stringContaining('semantic remediation case repeat case-B'),
    });
  });

  // Covers: task:9
  it.each([
    ['clearance without a resolution', { resolve: false, clearance: {} }],
    ['a clearance of a stale batch', { resolve: true, clearance: { batchId: 'resume-lap.stale' } }],
    ['a clearance of another child', { resolve: true, clearance: { batchChild: 2 } }],
    ['a clearance of another feature', { resolve: true, clearance: { feature: 'other' } }],
    ['a failed marker removal', { resolve: true, clearance: {}, haltRemains: true }],
  ] as const)('creates no partial order or charge for %s', async (_label, variant) => {
    const halted = await haltedBatch();
    if (variant.resolve) await halted.resolve('case-A');
    await halted.clear(variant.clearance);
    if ('haltRemains' in variant)
      await writeFile(join(halted.projectRoot, '.pipeline', 'HALT'), 'build_review adjudication halted\n');

    const resumed = await halted.resume();

    expect(resumed.charge).not.toHaveBeenCalled();
    expect(resumed.outcome.kind).not.toBe('repair');
    expect(resumed.order.cases.map((row) => row.caseId)).toEqual(['case-A', 'case-B']);
    expect(resumed.cases.map((record) => record.id).sort()).toEqual(['case-A', 'case-B']);
  });

  // Covers: task:11
  it.each([
    ['an owner escalation', { escalation: { owner: 'plan' as const } }],
    ['a blocked consistency verdict', { consistencyStop: { sourceIds: [] as string[], rationale: 'Blocked.' } }],
  ])('leaves %s authoritative over a partial resume', async (_label, stop) => {
    const halted = await haltedBatch();
    // The stop owns a live source outside the ready set: it still governs
    // whether any partial order may be reserved at all.
    const sourceId = halted.sourceIdOf('Z');
    const stopped = await halted.store.mutate(async (state) => ({
      value: undefined,
      nextState: {
        ...state,
        cases: [
          ...state.cases,
          {
            id: 'case-owner-stop',
            domain: 'build_review' as const,
            disposition: 'escalate' as const,
            priority: 'high' as const,
            confidence: 'high' as const,
            rationale: 'An owner decision precedes repair.',
            resolution: 'open' as const,
            sources: [{ sourceId, outcome: 'escalate' as const, recordedAt: '2026-12-27T00:00:00.000Z' }],
            effect: { kind: 'none' as const },
            ...('escalation' in stop ? stop : { consistencyStop: { ...stop.consistencyStop, sourceIds: [sourceId] } }),
          },
        ],
      },
    }));
    expect(stopped.ok).toBe(true);
    await halted.resolve('case-A');
    await halted.clear();

    const resumed = await halted.resume();

    expect(resumed.charge).not.toHaveBeenCalled();
    expect(resumed.outcome.kind).not.toBe('repair');
    expect(resumed.order.cases.map((row) => row.caseId)).toEqual(['case-A', 'case-B']);
  });

  // Covers: task:11
  it('compares charged repair routing with the exhausted partial-resume refusal', async () => {
    const { chargeBuildReviewEffectInLedger } = await import('../../src/engine/kickback-ledger.js');
    const underCap = await haltedBatch();
    await underCap.resolve('case-A');
    await underCap.clear();

    const admitted = await underCap.resume({ chargeEffect: chargeBuildReviewEffectInLedger });
    expect(admitted.outcome).toMatchObject({ kind: 'repair' });
    expect(admitted.order.cases).toMatchObject([
      { tasks: [{ title: 'Repair X' }] },
      { tasks: [{ title: 'Repair Y' }] },
    ]);
    const admittedLedger = JSON.parse(
      await readFile(join(underCap.projectRoot, '.pipeline', 'kickback-ledger.json'), 'utf8'),
    ) as { gates: { build_review: { count: number; chargedEffectIds: string[] } } };
    expect(admittedLedger.gates.build_review).toMatchObject({ count: 1 });
    expect(admittedLedger.gates.build_review.chargedEffectIds).toHaveLength(1);

    const halted = await haltedBatch();
    await halted.resolve('case-A');
    await halted.clear();
    const exhausted = vi.fn(async () => ({
      status: 'charged' as const,
      exhausted: true,
      cumulativeExhausted: false,
      entry: { count: 3, cumulative: 3 },
    }));

    const resumed = await halted.resume({ chargeEffect: exhausted });

    expect(exhausted).toHaveBeenCalledTimes(1);
    expect(resumed.outcome).toMatchObject({ kind: 'infrastructure', status: 'halt' });
    expect(resumed.judge).not.toHaveBeenCalled();
    // The refusal leaves its already-reserved partial order intact, but does
    // not turn that order into a repair route.
    expect(resumed.order.cases).toHaveLength(2);
    await expect(readFile(join(halted.projectRoot, '.pipeline', 'kickback-ledger.json'), 'utf8')).rejects.toMatchObject(
      { code: 'ENOENT' },
    );
  });

  // Covers: task:13
  it.each([
    [
      'changed plan',
      { readPlanContract: async () => ({ path: '.docs/plans/changed.md', pointers: [], admittedTaskContracts: [] }) },
    ],
    ['changed tree', { chargeInput: { treeHash: 'tree-changed', resolvedCount: 1, reason: 'outcome fixture' } }],
  ])('refuses the stale batch after a %s and leaves the ledger untouched', async (_label, change) => {
    const halted = await haltedBatch();
    await halted.resolve('case-A');
    await halted.clear();
    const ledgerPath = join(halted.projectRoot, '.pipeline', 'kickback-ledger.json');
    const ledgerBefore = await readFile(ledgerPath, 'utf8').catch(() => 'absent');

    const resumed = await halted.resume(change);

    expect(resumed.charge).not.toHaveBeenCalled();
    expect(resumed.outcome.kind).not.toBe('repair');
    expect(resumed.order.cases.map((row) => row.caseId)).toEqual(['case-A', 'case-B']);
    await expect(readFile(ledgerPath, 'utf8').catch(() => 'absent')).resolves.toBe(ledgerBefore);
  });

  // Covers: task:14
  it('passes a fully resolved batch without another repeat halt, charge, or judge', async () => {
    const halted = await haltedBatch(['A', 'B']);
    await halted.resolve('case-A');
    await halted.resolve('case-B');
    await halted.clear();

    const resumed = await halted.resume();

    expect(resumed.outcome).toMatchObject({ kind: 'settled', lapId: 'resume-lap' });
    expect(resumed.judge).not.toHaveBeenCalled();
    expect(resumed.charge).not.toHaveBeenCalled();
    expect(resumed.repeatHalts).toEqual([]);
  });

  // Covers: task:15
  it.each([
    ['retry', 'retry'],
    ['halt', 'halt'],
  ] as const)('keeps uncovered infrastructure (%s) blocking a fully resolved batch', async (mechanical, status) => {
    const halted = await haltedBatch(['A', 'B']);
    await halted.resolve('case-A');
    await halted.resolve('case-B');
    await halted.clear();

    const resumed = await halted.resume({ mechanical });

    expect(resumed.outcome).toMatchObject({ kind: 'infrastructure', status });
    expect(resumed.judge).not.toHaveBeenCalled();
    expect(resumed.charge).not.toHaveBeenCalled();
    expect(resumed.repeatHalts).toEqual([]);
  });
});

describe('pending build-review action projection', () => {
  // Covers: task:5
  it('forecasts each resolution without creating a work order', () => {
    const actions = [
      { caseRef: 'X', requiresCases: ['A'] },
      { caseRef: 'Y', requiresCases: ['A', 'B'] },
    ] as const;

    const afterA = projectBuildReviewPendingActions({
      actions,
      knownCaseRefs: new Set(['A', 'B', 'X', 'Y']),
      resolvedCaseRefs: new Set(['A']),
    });
    const afterB = projectBuildReviewPendingActions({
      actions,
      knownCaseRefs: new Set(['A', 'B', 'X', 'Y']),
      resolvedCaseRefs: new Set(['B']),
    });

    expect(afterA).toEqual({
      readyCaseRefs: ['X'],
      held: [{ caseRef: 'Y', reason: 'waiting-prerequisite', prerequisites: ['B'] }],
    });
    expect(afterB).toEqual({
      readyCaseRefs: [],
      held: [
        { caseRef: 'X', reason: 'waiting-prerequisite', prerequisites: ['A'] },
        { caseRef: 'Y', reason: 'waiting-prerequisite', prerequisites: ['A'] },
      ],
    });
    expect(
      formatBuildReviewResolutionForecasts({
        actions,
        knownCaseRefs: new Set(['A', 'B', 'X', 'Y']),
      }),
    ).toBe(
      'resolution previews — resolving A: ready for BUILD: X; held: Y (waiting-prerequisite: B); resolving B: ready for BUILD: none; held: X (waiting-prerequisite: A), Y (waiting-prerequisite: A)',
    );
  });

  it('holds unknown prerequisites and distinguishes no remaining work from waiting', () => {
    expect(
      projectBuildReviewPendingActions({
        actions: [{ caseRef: 'uncertain', requiresCases: 'unknown' }],
        knownCaseRefs: new Set(['uncertain']),
        resolvedCaseRefs: new Set(),
      }),
    ).toEqual({
      readyCaseRefs: [],
      held: [{ caseRef: 'uncertain', reason: 'unknown-prerequisites', prerequisites: [] }],
    });
    expect(
      formatBuildReviewPendingActionPreview(
        projectBuildReviewPendingActions({
          actions: [],
          knownCaseRefs: new Set(),
          resolvedCaseRefs: new Set(),
        }),
      ),
    ).toBe('no repair remains; BUILD will not start');
  });
});

describe('describeBuildReviewScopeIncompleteFaults', () => {
  it('renders every indeterminate candidate with its rubric, source location, display, and missing evidence', () => {
    const faults = [
      {
        rubric: 'testQuality' as const,
        reason: 'scope-incomplete' as const,
        detail: 'scope evidence is incomplete',
        candidates: [
          {
            candidateId: 'candidate:setup',
            status: 'indeterminate' as const,
            sourceRegion: {
              path: 'test/example.test.ts',
              startLine: 2,
              endLine: 3,
              contentHash: 'sha256:setup',
              display: 'example setup',
            },
            obligationReferences: ['story:S6.2'],
            missingEvidenceReason: 'the pinned binding is incomplete',
          },
          {
            candidateId: 'candidate:assertion',
            status: 'indeterminate' as const,
            sourceRegion: {
              path: 'test/example.test.ts',
              startLine: 7,
              endLine: 9,
              contentHash: 'sha256:assertion',
              display: 'example assertion',
            },
            obligationReferences: ['story:S6.3'],
            missingEvidenceReason: 'the source region could not be read',
          },
        ],
      },
    ];

    expect(describeBuildReviewScopeIncompleteFaults(faults)).toBe(
      [
        'scope-incomplete testQuality test/example.test.ts:2-3 (example setup): the pinned binding is incomplete',
        'scope-incomplete testQuality test/example.test.ts:7-9 (example assertion): the source region could not be read',
      ].join('\n'),
    );
  });

  it('returns no lines when no scope faults are present', () => {
    expect(describeBuildReviewScopeIncompleteFaults([])).toBe('');
  });
});
