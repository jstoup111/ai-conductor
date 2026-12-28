// Covers: task:1, task:4, task:5, task:7, task:8, task:11, task:15, task:18, task:16, task:19, task:20, task:rem-as-built-rem-ab1-4, task:rem-as-built-rem-ab2-4, task:rem-as-built-rem-ab3-1, task:rem-as-built-rem-as-built-r12-2
//
// Task 18's production-wiring clauses. Three build laps closed the components
// and left the seam open: the coordinator was reachable, but the deferral
// dependencies, the durable BUILD handoff, and the covered/uncovered
// infrastructure distinction were not. Done-when 7 makes a bounded fixture
// necessary but not sufficient, so every assertion below observes the
// PRODUCTION call path — the real `Conductor` branch, the real coordinator, the
// real effects, with fakes only at the provider and `gh` boundaries.
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

import type { CompletionContext } from '../../src/engine/artifacts.js';
import type { StepRunner, StepRunResult, StepRunOptions } from '../../src/engine/conductor.js';
import type { chargeBuildReviewEffectInLedger } from '../../src/engine/kickback-ledger.js';
import type { GitRunner } from '../../src/engine/pr-labels.js';
import {
  isBuildReviewFindingOutOfDelta,
  joinBuildReviewRubricOutcomes,
  projectBuildReviewAggregateSources,
} from '../../src/engine/build-review-aggregate.js';
import { buildReviewAdjudicationSourceId } from '../../src/engine/build-review-adjudication-context.js';
import { writeBuildReviewBranchArtifact } from '../../src/engine/build-review-artifacts.js';
import { BuildReviewDispositionStore } from '../../src/engine/build-review-dispositions.js';
import { deriveChangedFileReferences } from '../../src/engine/build-review-projections.js';
import { parseChildId, pipelinePathFor } from '../../src/engine/child-context.js';
import { resolveActiveChild } from '../../src/engine/child-cursor.js';
import { parseBuildReviewLapId, type BuildReviewFinding } from '../../src/engine/build-review-domain.js';
import { canonicalizeBuildReviewFindingIdentity } from '../../src/engine/build-review-finding-identity.js';
import { stampBuildReviewCustomJudgedResult } from '../../src/engine/build-review-finding-identity.js';
import { EventPersister } from '../../src/engine/event-persister.js';
import { supersedeHaltRecord } from '../../src/engine/halt-record.js';
import * as projectPrelude from '../../src/engine/project-prelude.js';
import { makeGitRunner } from '../../src/engine/rebase.js';
import * as remediationCaseReconciler from '../../src/engine/remediation-case-reconciler.js';
import { RemediationCaseStore } from '../../src/engine/remediation-case-store.js';
import {
  markBuildReviewWorkOrderAttempted,
  publishBuildReviewWorkOrder,
} from '../../src/engine/build-review-work-order.js';
import type { RemediationCaseV2Judgement } from '../../src/engine/remediation-case-artifact.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import { admitRound } from '../../src/engine/routing/round-admission.js';
import {
  createRouteRecord,
  readRepairMarker,
  readRouteRecord,
  transitionHost,
  writeRoutingTransaction,
} from '../../src/engine/routing/route-record-store.js';
import { requestRoutedExit } from '../../src/engine/routing/routed-exit.js';
import { closureRefFor, repairMarkerRefFor, routeRecordRefFor } from '../../src/engine/routing/routing-refs.js';
import { emptyUnsettledReceipt, parseRoundId } from '../../src/engine/routing/route-types.js';
import { writeState } from '../../src/engine/state.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import type { ConductState, StepName } from '../../src/types/index.js';
import type { ConductorEvent } from '../../src/types/events.js';
import { Conductor } from '../test-conductor.js';
import { createSweepRepository, sealStack } from './restack/restack-sweepG2-fixture.js';
import { seedCleanFeatureSimplifyRecord } from '../fixtures/feature-simplify-record.js';
import { RUN_TMP_ROOT_ENV } from '../tmpdir-leak-guard.js';

const LAP_ID = parseBuildReviewLapId('lap-adjudication')!;
const SNAPSHOT = 'sha256:snapshot';
const HASH = `sha256:${'b'.repeat(64)}`;
const CUSTOM_DIGEST = `sha256:${'c'.repeat(64)}`;

const FINDING: BuildReviewFinding = {
  concernKind: 'test-insensitive',
  summary: 'The changed assertion passes against reverted production.',
  evidenceLocations: ['test/example.test.ts:8'],
  anchor: {
    rubric: 'testQuality',
    locus: { path: 'test/example.test.ts', contentHash: HASH, display: 'example behavior' },
  },
};

const FINDING_ID = canonicalizeBuildReviewFindingIdentity({
  rubric: 'testQuality',
  contractVersion: 'v3',
  concernKind: FINDING.concernKind,
  anchor: FINDING.anchor,
})!.id;
const SOURCE_ID = `testQuality:${FINDING_ID}`;

const RE_RAISED_FINDING: BuildReviewFinding = {
  concernKind: 'test-insensitive',
  summary: 'A second changed assertion still passes against reverted production.',
  evidenceLocations: ['test/another-example.test.ts:12'],
  anchor: {
    rubric: 'testQuality',
    locus: {
      path: 'test/another-example.test.ts',
      contentHash: `sha256:${'d'.repeat(64)}`,
      display: 'another example behavior',
    },
  },
};
const RE_RAISED_FINDING_ID = canonicalizeBuildReviewFindingIdentity({
  rubric: 'testQuality',
  contractVersion: 'v3',
  concernKind: RE_RAISED_FINDING.concernKind,
  anchor: RE_RAISED_FINDING.anchor,
})!.id;
const RE_RAISED_SOURCE_ID = `testQuality:${RE_RAISED_FINDING_ID}`;

function failOnlyDecisionStopMutation() {
  const originalMutate = RemediationCaseStore.prototype.mutate;
  return vi.spyOn(RemediationCaseStore.prototype, 'mutate').mockImplementation(async function (
    this: RemediationCaseStore,
    callback,
  ) {
    const probe = await callback({
      version: 'v1',
      feature: { version: 'v1', repository: 'probe', feature: 'probe' },
      cases: [],
    });
    const value = (probe as { value?: unknown }).value;
    if (
      typeof value === 'object' &&
      value !== null &&
      'status' in value &&
      ['persisted', 'already-persisted', 'already-resolved'].includes((value as { status?: string }).status ?? '')
    ) {
      return { ok: false, reason: 'malformed-state' } as never;
    }
    return originalMutate.call(this, callback);
  });
}

function aggregate(kind: 'judged' | 'mixed', lapId = LAP_ID): unknown {
  return joinBuildReviewRubricOutcomes({
    lapId,
    snapshotDigest: SNAPSHOT,
    results:
      kind === 'judged'
        ? {
            testQuality: {
              kind: 'judged',
              rubric: 'testQuality',
              lapId,
              snapshotDigest: SNAPSHOT,
              contractVersion: 'v3',
              findings: [FINDING],
              verdict: 'FAIL',
            },
          }
        : {
            testQuality: {
              kind: 'infrastructure-failure',
              rubric: 'testQuality',
              reason: 'provider-error',
              detail: 'provider unavailable',
            },
          },
  });
}

/** Incident 1: S was attempted and failed under R; a new judgement merges S into N with fresh live work. */
function reRaisedAggregate(): unknown {
  return joinBuildReviewRubricOutcomes({
    lapId: LAP_ID,
    snapshotDigest: SNAPSHOT,
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v3',
        findings: [FINDING, RE_RAISED_FINDING],
        verdict: 'FAIL',
      },
    },
  });
}

/** A mechanically clean lap: the current content set is empty by construction. */
function passAggregate(): unknown {
  return joinBuildReviewRubricOutcomes({
    lapId: LAP_ID,
    snapshotDigest: SNAPSHOT,
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v3',
        findings: [],
        verdict: 'PASS',
      },
      security: {
        kind: 'judged',
        rubric: 'security',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v3',
        findings: [],
        verdict: 'PASS',
      },
      implementationQuality: {
        kind: 'judged',
        rubric: 'implementationQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v3',
        findings: [],
        verdict: 'PASS',
      },
    },
  });
}

function scopeEmptyAggregate(): unknown {
  return joinBuildReviewRubricOutcomes({
    lapId: LAP_ID,
    snapshotDigest: SNAPSHOT,
    results: {
      testQuality: { kind: 'scope-empty', rubric: 'testQuality' },
      security: {
        kind: 'judged',
        rubric: 'security',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v3',
        findings: [],
        verdict: 'PASS',
      },
      implementationQuality: {
        kind: 'judged',
        rubric: 'implementationQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v3',
        findings: [],
        verdict: 'PASS',
      },
    },
  });
}

/** A built-in-only raw FAIL whose sole finding is below the configured floor. */
function advisoryAggregate({ infrastructure = false }: { readonly infrastructure?: boolean } = {}): unknown {
  return joinBuildReviewRubricOutcomes({
    lapId: LAP_ID,
    snapshotDigest: SNAPSHOT,
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v4',
        findings: [{ ...FINDING, severity: 'minor' }],
        verdict: 'FAIL',
      },
      security: infrastructure
        ? {
            kind: 'infrastructure-failure',
            rubric: 'security',
            reason: 'provider-error',
            detail: 'provider unavailable',
          }
        : {
            kind: 'judged',
            rubric: 'security',
            lapId: LAP_ID,
            snapshotDigest: SNAPSHOT,
            contractVersion: 'v4',
            findings: [],
            verdict: 'PASS',
          },
      implementationQuality: {
        kind: 'judged',
        rubric: 'implementationQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v4',
        findings: [],
        verdict: 'PASS',
      },
    },
  });
}

function customAggregate() {
  const declaration = {
    version: 'v1' as const,
    rubricId: 'portable',
    semanticSkill: 'portable-policy',
    question: 'Does this preserve the portable policy boundary?',
    source: 'project' as const,
    resources: [],
  };
  const sourceRegion = {
    path: 'src/portable.ts',
    startLine: 4,
    endLine: 8,
    contentHash: HASH,
    display: 'portable boundary',
  };
  const result = stampBuildReviewCustomJudgedResult(
    {
      kind: 'custom-findings',
      version: 'v2',
      findings: [
        {
          concernId: 'portable-boundary-gap',
          summary: 'The changed portable boundary lacks its required proof.',
          evidenceLocations: ['src/portable.ts:4'],
          sourceRegions: [sourceRegion],
          confidence: 91,
          severity: 'major',
        },
      ],
    },
    {
      rubric: 'portable',
      lapId: LAP_ID,
      declaration,
      policy: { version: 'v1', bundleDigest: CUSTOM_DIGEST },
      candidate: { provider: 'codex', model: 'gpt-5.6-sol', effort: 'medium' },
      reviewedInput: { version: 'v1', contentDigest: CUSTOM_DIGEST },
    },
    { sourceRegions: [sourceRegion] },
  )!;
  return joinBuildReviewRubricOutcomes({
    lapId: LAP_ID,
    snapshotDigest: SNAPSHOT,
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v3',
        findings: [],
        verdict: 'PASS',
      },
    },
    customResults: {
      portable: {
        descriptor: {
          version: 'v1',
          semanticSkill: 'portable-policy',
          declaration,
          installation: { source: 'project' },
          effectivePolicy: result.policy,
          reviewedInput: result.reviewedInput,
          producer: result.candidate,
        },
        result,
      },
    },
    currentCustomRubrics: ['portable'],
  } as never);
}

function customInfrastructureAggregate() {
  const declaration = {
    version: 'v1' as const,
    rubricId: 'portable',
    semanticSkill: 'portable-policy',
    question: 'Does this preserve the portable policy boundary?',
    source: 'project' as const,
    resources: [],
  };
  return joinBuildReviewRubricOutcomes({
    lapId: LAP_ID,
    snapshotDigest: SNAPSHOT,
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v3',
        findings: [],
        verdict: 'PASS',
      },
    },
    customResults: {
      portable: {
        declaration,
        result: {
          kind: 'infrastructure-failure' as const,
          rubric: 'portable',
          reason: 'policy-load-failed' as const,
          detail: 'policy could not be loaded',
        },
      },
    },
    currentCustomRubrics: ['portable'],
  } as never);
}

/** A valid judged lap whose only blocker is retained scope incompleteness. */
function scopeIncompleteAggregate(): unknown {
  return joinBuildReviewRubricOutcomes({
    lapId: LAP_ID,
    snapshotDigest: SNAPSHOT,
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v3',
        findings: [],
        verdict: 'PASS',
        scopeResolutions: [
          {
            candidateId: 'candidate:setup',
            status: 'indeterminate',
            sourceRegion: {
              path: 'test/example.test.ts',
              startLine: 2,
              endLine: 3,
              contentHash: HASH,
              display: 'example setup',
            },
            obligationReferences: ['story:S6.2'],
            missingEvidenceReason: 'the pinned binding is incomplete',
          },
        ],
      },
    },
  });
}

function actionJudgement(): unknown {
  return {
    mode: 'case-v1',
    domain: 'build_review',
    sourceOutcomes: [{ sourceId: SOURCE_ID, outcome: 'acted', caseRef: 'case-1' }],
    cases: [
      {
        caseRef: 'case-1',
        disposition: 'act',
        priority: 'high',
        confidence: 'high',
        rationale: 'The changed test needs a focused assertion.',
        effect: {
          kind: 'action',
          route: 'build',
          tasks: [{ title: 'test/example.test.ts:8 — assert the rejection path' }],
        },
      },
    ],
  };
}

function reRaisedActionJudgement(): unknown {
  return {
    mode: 'case-v1',
    domain: 'build_review',
    sourceOutcomes: [
      { sourceId: SOURCE_ID, outcome: 'merged', caseRef: 'case-N' },
      { sourceId: RE_RAISED_SOURCE_ID, outcome: 'acted', caseRef: 'case-N' },
    ],
    cases: [
      {
        caseRef: 'case-N',
        disposition: 'act',
        priority: 'high',
        confidence: 'high',
        rationale: 'The re-raised evidence and the new assertion need one focused repair.',
        effect: {
          kind: 'action',
          route: 'build',
          tasks: [{ title: 'test/another-example.test.ts:12 — assert the rejection path' }],
        },
      },
    ],
  };
}

function deferralJudgement(): unknown {
  return {
    mode: 'case-v1',
    domain: 'build_review',
    sourceOutcomes: [{ sourceId: SOURCE_ID, outcome: 'deferred', caseRef: 'case-1' }],
    cases: [
      {
        caseRef: 'case-1',
        disposition: 'defer',
        priority: 'low',
        confidence: 'high',
        rationale: 'The repair belongs to a separately planned change.',
        effect: {
          kind: 'deferral',
          title: 'Deferred build-review finding',
          body: 'The changed assertion is insensitive.',
          exclusionRationale: 'Outside this feature plan.',
        },
      },
    ],
  };
}

function customActionJudgement(sourceId: string): RemediationCaseV2Judgement {
  return {
    mode: 'case-v2',
    domain: 'build_review',
    sourceOutcomes: [{ sourceId, outcome: 'acted', caseRef: 'portable-case' }],
    cases: [
      {
        caseRef: 'portable-case',
        disposition: 'act',
        priority: 'high',
        confidence: 'high',
        rationale: 'The admitted task repairs the portable policy boundary.',
        effect: {
          kind: 'action',
          route: 'build',
          tasks: [
            {
              title: 'Repair the portable policy boundary.',
              admittedTaskIds: ['32'],
              admissionRationale: 'Task 32 owns the shared custom outcome.',
            },
          ],
        },
      },
    ],
    consistency: {
      verdict: 'consistent',
      sourceIds: [sourceId],
      caseRefs: ['portable-case'],
      rationale: 'One admitted repair covers the complete custom source set.',
    },
  };
}

function customIndexOnlyActionJudgement(sourceId: string): RemediationCaseV2Judgement {
  return {
    ...customActionJudgement(sourceId),
    cases: [
      {
        caseRef: 'portable-case',
        disposition: 'act',
        priority: 'high',
        confidence: 'high',
        rationale: 'The newly admitted task repairs the portable policy boundary.',
        effect: {
          kind: 'action',
          route: 'build',
          tasks: [
            {
              title: 'Repair the newly admitted portable policy boundary.',
              admittedTaskIds: ['21'],
              admissionRationale: 'Task 21 owns the newly discovered repair.',
            },
          ],
        },
      },
    ],
  };
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it('keeps restack sweep repositories inside the run root when TMPDIR is reset', async () => {
  const runRoot = process.env[RUN_TMP_ROOT_ENV];
  expect(runRoot).toBeTruthy();
  const previousTmpdir = process.env.TMPDIR;
  process.env.TMPDIR = '/tmp';
  try {
    const subject = await createSweepRepository('adjudication-run-root-', roots);
    expect(subject.repo.startsWith(`${runRoot}/`)).toBe(true);
  } finally {
    if (previousTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmpdir;
  }
});

interface FixtureOptions {
  readonly judgement?: unknown;
  readonly remediateJudgements?: readonly unknown[];
  readonly planText?: string;
  /** Script the provider boundary without letting raw provider output reach production code. */
  readonly remediateResults?: readonly StepRunResult[];
  /** Exercises the distinct post-dispatch judgement-read failures. */
  readonly remediationArtifact?: 'missing' | 'unparseable';
  /** Rubric ids the operator has covered with an exact reduced-coverage decision. */
  readonly infrastructure?: 'none' | 'covered' | 'uncovered';
  /**
   * Report uncovered infrastructure alongside a judged content finding.
   * Today's registry holds one rubric, so a genuinely mixed aggregate cannot be
   * built in production; the effective projection is the seam the conductor
   * actually reads for its mechanical state, so drive it there.
   */
  readonly reportUncoveredInfrastructure?: boolean;
  /** Models the scope-only mechanical route after an indeterminate candidate. */
  readonly scopeIncomplete?: 'covered' | 'uncovered';
  /** Writes durable `.pipeline` artifacts a previous process would have left. */
  readonly seedPipeline?: (projectRoot: string) => Promise<void>;
  readonly startFrom?: StepName;
  readonly adjudicationEnabled?: boolean;
  /** Forces an actual BUILD entry without relying on durable retry recovery. */
  readonly buildPending?: boolean;
  /** Observes the durable handoff at the BUILD dispatch boundary. */
  readonly onBuildDispatch?: (projectRoot: string) => Promise<void>;
  /** Lets a no-op guard fixture settle BUILD instead of stopping at dispatch. */
  readonly buildResult?: StepRunResult;
  readonly chargeEffect?: typeof chargeBuildReviewEffectInLedger;
  /** A clean lap. The adjudication coordinator never runs for one. */
  readonly rawVerdict?: 'PASS' | 'FAIL';
  /** A clean lap where testQuality deliberately did not inspect settled sources. */
  readonly scopeEmpty?: boolean;
  /** Drives the built-in-only effective-PASS advisory path. */
  readonly advisory?: boolean;
  /** Adds an infrastructure failure to the advisory-only aggregate. */
  readonly advisoryInfrastructure?: boolean;
  /** Attended mode must share the settlement seam with daemon execution. */
  readonly attended?: boolean;
  /** Models an operator disposition arriving through the event spine mid-lap. */
  readonly acceptedFindingIds?: () => readonly string[];
  /** Models the effective-verdict projection of sub-floor findings. */
  readonly suppressedFindingIds?: readonly string[];
  /** Models sources an earlier remediate case already settled. */
  readonly settledFindingIds?: readonly string[];
  readonly onLifecycleEvent?: (event: ConductorEvent) => void;
  /** A real custom aggregate must route through the case-v2 production branch. */
  readonly custom?: boolean;
  /** Models a current custom-rubric infrastructure failure. */
  readonly customInfrastructure?: boolean;
  /** A feature-owned creation capability is available unless this fake denies it. */
  readonly featureCreationAuthorized?: boolean;
  /**
   * `build_review.fileDeferredFindingIssues`. Fixtures opt in by default so the
   * filing tests keep their production path; `'unset'` exercises the engine default.
   */
  readonly fileDeferredFindingIssues?: boolean | 'unset';
  /** Replays incident 1: an action already failed on S and a judgement re-raises it with new work. */
  readonly reRaised?: boolean;
  /** Attach the production event-spine persister when a test observes durable event order. */
  readonly persistEvents?: boolean;
  /** Supplies a fixture-specific completed build-review aggregate. */
  readonly aggregate?: unknown;
  /** Uses a real local repository when the production git identity is under test. */
  readonly realGit?: boolean;
  /** Re-materializes a lap from the current HEAD for real-git resume proofs. */
  readonly aggregateForRoot?: (projectRoot: string) => Promise<unknown>;
  /** Keeps the production conductor's frozen-diff lookup local and deterministic. */
  readonly frozenDiff?: string;
  /** Optional stacked-child loop seam for settlement-tail regressions. */
  readonly childRegionLifecycle?: ConstructorParameters<typeof Conductor>[0]['childRegionLifecycle'];
  readonly stacked?: boolean;
  /** Forces the durable clean-PASS settlement boundary for its caller test. */
  readonly cleanPassSettlement?: { readonly kind: 'settled' } | { readonly kind: 'invalid'; readonly reason: string };
  /** Writes the review artifact into a selected child-region overlay. */
  readonly buildReviewChild?: Parameters<typeof pipelinePathFor>[2];
}

async function fixture(options: FixtureOptions = {}) {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'conductor-build-review-adjudication-'));
  roots.push(fixtureRoot);
  let projectRoot = fixtureRoot;
  // A real halt record is deliberately written only from a feature worktree,
  // never from the main checkout.  Build that shape here rather than faking
  // the record commit: this proof needs the production halt-marker path.
  if (options.realGit) {
    const mainGit = makeGitRunner(fixtureRoot);
    await mainGit(['init', '-q', '-b', 'main']);
    await mainGit(['config', 'user.email', 'test@example.invalid']);
    await mainGit(['config', 'user.name', 'Test User']);
    await mainGit(['commit', '--allow-empty', '-qm', 'fixture main']);
    projectRoot = join(fixtureRoot, 'feature-worktree');
    await mainGit(['worktree', 'add', '-qb', 'feature/adjudicated-feature', projectRoot]);
  }
  const feature = { version: 'v1' as const, repository: projectRoot, feature: 'adjudicated-feature' };
  await mkdir(join(projectRoot, '.pipeline'), { recursive: true });
  await mkdir(join(projectRoot, '.docs', 'plans'), { recursive: true });
  await writeFile(
    join(projectRoot, '.docs', 'plans', 'feature.md'),
    options.planText ?? '# Plan\n\n### Task 32: shared outcome\n**Files:** src/portable.ts\n',
    'utf8',
  );
  await writeFile(
    join(projectRoot, '.pipeline/task-status.json'),
    JSON.stringify({
      tasks: [
        { id: '1', status: 'completed' },
        { id: '32', status: 'in_progress' },
      ],
    }),
    'utf8',
  );
  await seedCleanFeatureSimplifyRecord(projectRoot);
  await options.seedPipeline?.(projectRoot);

  if (options.realGit) {
    const localGit = makeGitRunner(projectRoot);
    await localGit(['add', '.']);
    await localGit(['commit', '-qm', 'fixture baseline']);
  }

  const statePath = join(projectRoot, '.pipeline', 'state.json');
  const state: Record<string, unknown> = {
    complexity_tier: 'M',
    run_started_at: 1,
    feature_desc: 'adjudicated-feature',
    worktree_branch: 'feature/adjudicated-feature',
  };
  for (const step of ALL_STEPS) if (step.name !== 'build_review') state[step.name] = 'done';
  if (options.startFrom === 'build') state.build_review = 'done';
  if (options.buildPending) state.build = 'pending';
  await writeState(statePath, state as ConductState);

  const mixed = options.infrastructure && options.infrastructure !== 'none';
  const scopeIncomplete = options.scopeIncomplete !== undefined;
  const clean = options.rawVerdict === 'PASS';
  let raw =
    options.aggregate ??
    (options.scopeEmpty
      ? scopeEmptyAggregate()
      : clean
        ? passAggregate()
        : options.advisory
          ? advisoryAggregate({ infrastructure: options.advisoryInfrastructure })
          : options.reRaised
            ? reRaisedAggregate()
            : options.customInfrastructure
              ? customInfrastructureAggregate()
              : options.custom
                ? customAggregate()
                : scopeIncomplete
                  ? scopeIncompleteAggregate()
                  : aggregate(mixed ? 'mixed' : 'judged'));
  if (options.aggregateForRoot !== undefined) raw = await options.aggregateForRoot(projectRoot);

  const dispatched: StepName[] = [];
  const artifactMtimes = new Map<string, number>();
  const retryReasons = new Map<StepName, string>();
  let remediateDispatches = 0;
  const runner: StepRunner = {
    run: async (step: StepName, _state: ConductState, opts?: StepRunOptions): Promise<StepRunResult> => {
      dispatched.push(step);
      if (opts?.retryReason !== undefined) retryReasons.set(step, opts.retryReason);
      if (step === 'build') {
        await options.onBuildDispatch?.(projectRoot);
        if (options.buildResult !== undefined) return options.buildResult;
        throw new Error('stop after BUILD dispatch');
      }
      if (step === 'remediate') {
        remediateDispatches += 1;
        const result = options.remediateResults?.[remediateDispatches - 1];
        if (result !== undefined) {
          if (result.success) {
            if (options.remediationArtifact === 'unparseable') {
              await writeFile(join(projectRoot, '.pipeline/remediation.json'), '{not-json', 'utf8');
            } else if (options.remediationArtifact !== 'missing') {
              await writeFile(
                join(projectRoot, '.pipeline/remediation.json'),
                JSON.stringify(
                  options.remediateJudgements?.[remediateDispatches - 1] ??
                    options.judgement ??
                    (options.reRaised ? reRaisedActionJudgement() : actionJudgement()),
                ),
                'utf8',
              );
            }
          }
          return result;
        }
        await writeFile(
          join(projectRoot, '.pipeline/remediation.json'),
          JSON.stringify(
            options.remediateJudgements?.[remediateDispatches - 1] ??
              options.judgement ??
              (options.reRaised ? reRaisedActionJudgement() : actionJudgement()),
          ),
          'utf8',
        );
        return { success: true };
      }
      if (step === 'build_review') {
        if (options.aggregateForRoot !== undefined) raw = await options.aggregateForRoot(projectRoot);
        await writeFile(
          pipelinePathFor(projectRoot, 'build-review.json', options.buildReviewChild),
          JSON.stringify(raw),
          'utf8',
        );
        return { success: true };
      }
      return { success: true };
    },
  };

  const infrastructureRubrics =
    mixed || options.reportUncoveredInfrastructure
      ? (['testQuality'] as const)
      : options.advisoryInfrastructure
        ? (['security'] as const)
        : options.customInfrastructure
          ? (['portable'] as const)
          : ([] as const);
  const uncovered =
    options.infrastructure === 'uncovered' || options.reportUncoveredInfrastructure
      ? (['testQuality'] as const)
      : options.advisoryInfrastructure
        ? (['security'] as const)
        : options.customInfrastructure
          ? (['portable'] as const)
          : ([] as const);
  const uncoveredScopeIncomplete = options.scopeIncomplete === 'uncovered' ? (['testQuality'] as const) : ([] as const);
  const resolver: NonNullable<CompletionContext['buildReviewEffectiveResolver']> = vi.fn(async () => {
    const rawSources = projectBuildReviewAggregateSources(raw as never) ?? [];
    const acceptedFindingIds = [...(options.acceptedFindingIds?.() ?? [])];
    const suppressedFindingIds = [...(options.suppressedFindingIds ?? [])];
    const settledFindingIds = [...(options.settledFindingIds ?? [])];
    const advisoryFindingIds = options.advisory ? [FINDING_ID] : [];
    const effectivePass = clean || suppressedFindingIds.includes(FINDING_ID) || options.advisory === true;
    return {
      ok: true as const,
      feature,
      effective: {
        rawVerdict: clean ? ('PASS' as const) : ('FAIL' as const),
        verdict: effectivePass ? ('PASS' as const) : ('FAIL' as const),
        acceptedFindingIds,
        unresolvedFindingIds:
          mixed || scopeIncomplete || effectivePass || acceptedFindingIds.includes(FINDING_ID)
            ? []
            : options.aggregate === undefined && options.reRaised
              ? [FINDING_ID, RE_RAISED_FINDING_ID]
              : rawSources.map((source) => source.findingId),
        suppressedFindingIds,
        settledFindingIds,
        ...(advisoryFindingIds.length === 0 ? {} : { advisoryFindingIds }),
        skippedRubrics: [],
        infrastructureFailureRubrics: [...infrastructureRubrics],
        uncoveredInfrastructureFailureRubrics: [...uncovered],
        uncoveredScopeIncompleteRubrics: [...uncoveredScopeIncomplete],
        ...(scopeIncomplete ? { scopeIncompleteRubrics: ['testQuality'] } : {}),
        ...(options.infrastructure === 'covered' || options.scopeIncomplete === 'covered'
          ? { hasRecordedReducedCoverage: true }
          : {}),
      },
    };
  }) as never;

  const ghCalls: string[][] = [];
  const gh = vi.fn(async (args: string[]) => {
    ghCalls.push(args);
    if (args[0] === 'repo' && args[1] === 'view')
      return { stdout: JSON.stringify({ nameWithOwner: 'acme/conductor' }) };
    if (args[0] === 'issue' && args[1] === 'list') return { stdout: '[]' };
    if (args[0] === 'issue' && args[1] === 'create') return { stdout: 'https://github.com/acme/conductor/issues/77\n' };
    return { stdout: '{}' };
  });

  const events = new ConductorEventEmitter();
  const persister = options.persistEvents
    ? new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events)
    : undefined;
  persister?.start();
  const kickbacks: Array<{ from: string; to: string }> = [];
  const kickbackEvidence: string[] = [];
  const gateVerdicts: Array<{ step: StepName; satisfied: boolean }> = [];
  const lifecycle: ConductorEvent[] = [];
  const stepStarts: ConductorEvent[] = [];
  const loopHalts: ConductorEvent[] = [];
  events.on('kickback', (event) => {
    if (event.type === 'kickback') {
      kickbacks.push({ from: event.from, to: event.to });
      kickbackEvidence.push(event.evidence ?? '');
    }
  });
  events.on('gate_verdict', (event) => {
    if (event.type === 'gate_verdict') gateVerdicts.push({ step: event.step, satisfied: event.satisfied });
  });
  events.on('loop_halt', (event) => {
    loopHalts.push(event);
  });
  events.on('step_started', (event) => {
    stepStarts.push(event);
  });
  for (const type of [
    'remediation_adjudication_started',
    'remediation_adjudication_completed',
    'remediation_adjudication_failed',
    'remediation_effect_applied',
    'remediation_case_reconciled',
    'remediation_case_operator_resolved',
    'build_review_acceptance_carried',
  ] as const) {
    events.on(type, (event) => {
      lifecycle.push(event);
      options.onLifecycleEvent?.(event);
    });
  }

  const conductor = new Conductor({
    projectRoot,
    stateFilePath: statePath,
    stepRunner: runner,
    events,
    fromStep: options.startFrom ?? 'build_review',
    verifyArtifacts: true,
    mode: options.attended ? 'default' : 'auto',
    daemon: !options.attended,
    config: {
      defaults: { model: 'test-model', effort: 'medium', max_retries: 1, escalate: false },
      ...(options.stacked ? { stacked_prs: { enabled: true, route_whole_feature_fixes: true } } : {}),
      kickback_escalation: { enabled: false },
      build_review: {
        adjudication: { enabled: options.adjudicationEnabled ?? true },
        ...(options.fileDeferredFindingIssues === 'unset'
          ? {}
          : { fileDeferredFindingIssues: options.fileDeferredFindingIssues ?? true }),
        rubrics: {
          testQuality: {
            enabled: true,
            min_confidence: 70,
            ...(options.advisory ? { min_severity: 'major' as const } : {}),
          },
        },
        ...(options.custom
          ? {
              custom_rubrics: {
                portable: {
                  enabled: true,
                  skill: 'portable-policy',
                  question: 'Does this preserve the portable policy boundary?',
                  source: 'project',
                },
              },
            }
          : {}),
      },
    },
    buildReviewEffectiveResolver: resolver,
    buildReviewChargeEffect: options.chargeEffect,
    resolveFeatureCreationMutation: async () =>
      options.featureCreationAuthorized === false
        ? undefined
        : {
            provenance: {
              repository: 'acme/conductor',
              defaultBranch: 'origin/main',
              specBranch: 'feature/adjudicated-feature',
              featureMarker: '.docs/intake/adjudicated-feature.md',
              publication: 'initial',
              // Production-shaped: resolveFeatureRemoteMutation binds the branch (#3265).
              target: {
                repository: 'acme/conductor',
                kind: 'remote-ref',
                ref: 'refs/heads/feature/adjudicated-feature',
              },
            },
            dependencies: {
              resolveMachineOwner: async () => ({ resolved: true as const, id: 'alice' }),
              provenanceDiscovery: {
                readCommittedRecords: async () => [
                  { path: '.docs/intake/adjudicated-feature.md', content: 'Owner: alice\n' },
                ],
              },
            },
          },
    gh,
    ...(options.childRegionLifecycle === undefined ? {} : { childRegionLifecycle: options.childRegionLifecycle }),
  } as never);
  const cleanPassSettlement =
    options.cleanPassSettlement === undefined
      ? undefined
      : vi
          .spyOn(
            conductor as unknown as {
              settleRemediationCasesOnCleanBuildReview: () => Promise<FixtureOptions['cleanPassSettlement']>;
            },
            'settleRemediationCasesOnCleanBuildReview',
          )
          .mockResolvedValue(options.cleanPassSettlement);
  const git = options.realGit
    ? vi
        .spyOn(conductor as unknown as { git: GitRunner }, 'git')
        .mockImplementation((args) => makeGitRunner(projectRoot)(args))
    : options.frozenDiff === undefined
      ? undefined
      : vi.spyOn(conductor as unknown as { git: GitRunner }, 'git').mockResolvedValue({ stdout: options.frozenDiff });
  for (const relative of ['.pipeline/remediation-cases.json', '.pipeline/build-review-work-order.json']) {
    await stat(join(projectRoot, relative))
      .then((metadata) => artifactMtimes.set(relative, metadata.mtimeMs))
      .catch(() => {});
  }

  const run = async () => {
    await conductor.run().catch((error: unknown) => {
      if (!(error instanceof Error) || !error.message.startsWith('stop after')) throw error;
    });
  };

  try {
    await run();
  } finally {
    cleanPassSettlement?.mockRestore();
    persister?.stop();
    if (!options.realGit) git?.mockRestore();
  }

  return {
    projectRoot,
    feature,
    dispatched,
    retryReasons,
    kickbacks,
    kickbackEvidence,
    gateVerdicts,
    lifecycle,
    loopHalts,
    ghCalls,
    resolver,
    remediateDispatches: () => remediateDispatches,
    artifactMtimes,
    stepStarts,
    readJson: async (relative: string): Promise<unknown> =>
      JSON.parse(await readFile(join(projectRoot, relative), 'utf8')) as unknown,
    state: async (): Promise<ConductState> => JSON.parse(await readFile(statePath, 'utf8')) as ConductState,
    events: async (): Promise<ConductorEvent[]> =>
      (await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as ConductorEvent),
    haltMarker: async (): Promise<string> => readFile(join(projectRoot, '.pipeline/HALT'), 'utf8').catch(() => ''),
    rerun: run,
  };
}

interface RestartSeedOptions {
  /** Case identities in the current work order, in its durable order. */
  readonly workOrderCaseIds: readonly string[];
  /** Omit for the legacy record that predates review-case delivery stamps. */
  readonly deliveredCaseIds?: readonly string[];
  readonly refusalSpent?: boolean;
  readonly tasksCompleted?: boolean;
  readonly treeHash: string;
  /** BUILD-failure stamping starts without a prior no-movement outcome. */
  readonly priorNoMovementRecord?: boolean;
}

/**
 * Recreate the durable state a fresh BUILD process receives after the first
 * adjudication lap. Case ids and repository paths are deliberately rebound:
 * the new fixture has a different project root but represents the same
 * accepted work order.
 */
async function seedRestartFromFirstRun(
  first: { readonly readJson: (relative: string) => Promise<unknown> },
  options: RestartSeedOptions,
): Promise<(root: string) => Promise<void>> {
  const order = (await first.readJson('.pipeline/build-review-work-order.json')) as Record<string, unknown>;
  const cases = (await first.readJson('.pipeline/remediation-cases.json')) as Record<string, unknown>;
  const ledger = await first.readJson('.pipeline/kickback-ledger.json');
  const caseIdFor = (index: number) => options.workOrderCaseIds[index] ?? options.workOrderCaseIds.at(-1)!;

  return async (root) => {
    const seededOrder = {
      ...order,
      feature: { ...(order.feature as object), repository: root },
      cases: (order.cases as Array<Record<string, unknown>>).map((row, index) => ({
        ...row,
        caseId: caseIdFor(index),
      })),
      attemptedCaseIds: (order.attemptedCaseIds as string[] | undefined)?.map((_, index) => caseIdFor(index)),
    };
    const seededCases = {
      ...cases,
      feature: { ...(cases.feature as object), repository: root },
      cases: (cases.cases as Array<Record<string, unknown>>).map((row, index) => ({ ...row, id: caseIdFor(index) })),
    };
    const priorRecord = {
      outcome: 'no-movement',
      terminalOutcome: 'done',
      gate: 'build_review',
      verdict: false,
      rung: { model: 'test-model', effort: 'medium' },
      treeBefore: options.treeHash,
      treeAfter: options.treeHash,
      headBefore: 'head-before',
      headAfter: 'head-after',
      ...(options.deliveredCaseIds === undefined ? {} : { deliveredCaseIds: options.deliveredCaseIds }),
      ...(options.refusalSpent === undefined ? {} : { refusalSpent: options.refusalSpent }),
    };

    await writeFile(join(root, '.pipeline/build-review-work-order.json'), JSON.stringify(seededOrder), 'utf8');
    await writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(seededCases), 'utf8');
    await writeFile(join(root, '.pipeline/kickback-ledger.json'), JSON.stringify(ledger), 'utf8');
    if (options.priorNoMovementRecord !== false) {
      await writeFile(
        join(root, '.pipeline/build-outcome.json'),
        JSON.stringify({ version: 1, records: [priorRecord] }),
        'utf8',
      );
    }
    if (options.tasksCompleted) {
      await writeFile(
        join(root, '.pipeline/task-status.json'),
        JSON.stringify({
          tasks: [
            { id: '1', status: 'completed' },
            { id: '32', status: 'completed' },
          ],
        }),
        'utf8',
      );
      await seedCleanFeatureSimplifyRecord(root);
    }
  };
}

/**
 * Unlike the shared adjudication fixture, this creates the child overlays that
 * a routed restack reads from Git.  Keep the two completion variants on this
 * exact topology: the assertion below compares durable blobs, not a mocked
 * child-lifecycle call.
 */
async function advanceR2AfterBuildReview(options: {
  readonly adjudicated: boolean;
  readonly routedExit?: (input: Parameters<typeof requestRoutedExit>[0]) => ReturnType<typeof requestRoutedExit>;
}) {
  const subject = await createSweepRepository('adjudication-r2-parity-', roots);
  const c1 = parseChildId(1)!;
  const c2 = parseChildId(2)!;
  const r1 = parseRoundId('r1')!;
  await subject.write(
    '.ai-conductor/config.yml',
    'stacked_prs:\n  enabled: true\n  max_slices: 2\n  route_whole_feature_fixes: true\n',
  );
  await subject.git(['add', '.gitignore', '.ai-conductor/config.yml']);
  await subject.git(['commit', '-qm', 'configure routing']);
  await subject.commit('base', 'base.txt', 'base\n');
  await subject.git(['checkout', '-qb', 'feat/c1/demo']);
  const closedOne = await subject.commit('closed child one', 'one.txt', 'one\n');
  await subject.git(['update-ref', closureRefFor('demo', c1), closedOne]);
  await subject.git(['checkout', '-qb', 'feat/c2/demo']);
  const closedTwo = await subject.commit('closed child two', 'two.txt', 'two\n');
  await subject.git(['update-ref', closureRefFor('demo', c2), closedTwo]);
  await subject.git(['checkout', '-qb', 'feat/daemon-demo']);
  await subject.commit('leaf', 'leaf.txt', 'leaf\n');
  await subject.git(['checkout', '-q', 'feat/c1/demo']);
  await subject.commit('routed repair', 'repair.txt', 'repair\n');
  await sealStack(subject.repo, [1, 2]);

  const git = makeGitRunner(subject.repo);
  const tree = (await git(['rev-parse', `${closedOne}^{tree}`])).stdout.trim() as never;
  const created = await createRouteRecord(
    subject.repo,
    'demo',
    {
      roundId: r1,
      sealedAuthored: 1,
      kind: 'audit',
      items: [{ findingId: 'finding-1', kind: 'audit', owner: c1, host: c1, reason: 'repair', fallback: [] }],
      allocation: { [c1]: { remTaskIds: ['rem-1'], blockBodies: ['### Task rem-1\n'] } },
    },
    { git },
  );
  if (created.kind !== 'created') throw new Error(`could not create r1: ${created.kind}`);
  const admitted = await admitRound(subject.repo, 'demo', created.record, c1, { git });
  if (admitted.kind !== 'admitted') throw new Error(`could not admit r1: ${admitted.detail}`);
  const stored = await readRouteRecord(subject.repo, 'demo', r1, { git });
  if (stored.kind !== 'record') throw new Error('r1 disappeared before repair');
  const repairing = transitionHost(stored, c1, 'repairing', { credit: true });
  if (repairing.kind !== 'updated') throw new Error('could not mark r1 repairing');
  const staged = await writeRoutingTransaction(
    subject.repo,
    'demo',
    [
      {
        kind: 'update-record',
        previous: stored,
        record: { ...repairing.record, entry: { host: c1, pinnedBase: closedOne, tree } },
      },
    ],
    { git },
  );
  if (staged.kind !== 'updated') throw new Error(`could not stage r1: ${staged.kind}`);

  const rootState = Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])) as ConductState;
  await writeState(join(subject.repo, '.pipeline', 'conduct-state.json'), {
    ...rootState,
    feature_desc: 'demo',
    complexity_tier: 'M',
  });
  await writeState(pipelinePathFor(subject.repo, 'conduct-state.json', c1), {
    feature_desc: 'demo',
    acceptance_specs: 'done',
    build: 'done',
    test_suite: 'done',
    build_review: 'pending',
  });
  const starts: StepName[] = [];
  let haltAtNextDispatch: string | undefined;
  const events = new ConductorEventEmitter();
  const persister = new EventPersister(join(subject.repo, '.pipeline', 'events.jsonl'), events);
  persister.start();
  events.on('step_started', (event) => {
    if (event.type === 'step_started') starts.push(event.step);
  });
  let lookup = 0;
  const raw = options.adjudicated ? aggregate('judged') : passAggregate();
  const resolver: NonNullable<CompletionContext['buildReviewEffectiveResolver']> = async () =>
    ({
      ok: true as const,
      feature: { version: 'v1' as const, repository: subject.repo, feature: 'demo' },
      effective: {
        rawVerdict: options.adjudicated ? ('FAIL' as const) : ('PASS' as const),
        verdict: 'PASS' as const,
        acceptedFindingIds: [],
        unresolvedFindingIds: [],
        suppressedFindingIds: [],
        settledFindingIds: [],
        skippedRubrics: [],
        infrastructureFailureRubrics: options.adjudicated ? ['testQuality'] : [],
        uncoveredInfrastructureFailureRubrics: [],
        uncoveredScopeIncompleteRubrics: [],
        ...(options.adjudicated ? { hasRecordedReducedCoverage: true } : {}),
      },
    }) as never;
  const conductor = new Conductor({
    projectRoot: subject.repo,
    stateFilePath: join(subject.repo, '.pipeline', 'conduct-state.json'),
    featureSlug: 'demo',
    fromStep: 'build_review',
    mode: 'auto',
    daemon: true,
    verifyArtifacts: false,
    events,
    config: {
      stacked_prs: { enabled: true, max_slices: 2, route_whole_feature_fixes: true },
      build_review: {
        adjudication: { enabled: true },
        rubrics: { testQuality: { enabled: true, min_confidence: 70 } },
      },
    },
    buildReviewEffectiveResolver: resolver,
    stepRunner: {
      run: async (step: StepName) => {
        if (step === 'build_review') {
          await writeFile(pipelinePathFor(subject.repo, 'build-review.json', c1), JSON.stringify(raw));
          return { success: true };
        }
        haltAtNextDispatch = await readFile(join(subject.repo, '.pipeline', 'HALT'), 'utf8').catch(() => '');
        throw new Error(`stop after routed r2 selection: ${step}`);
      },
    },
    childRegionLifecycle: {
      resolveActiveChild: async () => {
        lookup += 1;
        if (lookup < 3)
          return { kind: 'active' as const, child: c1, position: c1, isLeaf: false, branch: 'feat/c1/demo' };
        if (lookup === 3)
          return {
            kind: 'repair-pending' as const,
            child: c1,
            position: c1,
            isLeaf: false,
            branch: 'feat/c1/demo',
            repairChildren: [c1],
            routedRepair: { child: c1, roundId: r1 },
          };
        return {
          kind: 'repair-pending' as const,
          child: c2,
          position: c2,
          isLeaf: true,
          branch: 'feat/daemon-demo',
          repairChildren: [c2],
          revalidating: { child: c2, generation: 1 },
        };
      },
      enterChildRegion: async () => ({ kind: 'completed' as const }),
      requestRoutedExit:
        options.routedExit ??
        ((input: Parameters<typeof requestRoutedExit>[0]) => requestRoutedExit({ ...input, git })),
    },
  } as never);
  await conductor.run().catch((error: unknown) => {
    if (!(error instanceof Error) || !error.message.startsWith('stop after routed r2 selection:')) throw error;
  });
  persister.stop();

  const route = await git(['rev-parse', routeRecordRefFor('demo', parseRoundId('r2')!)]);
  const marker = await git(['rev-parse', repairMarkerRefFor('demo')]);
  const closedR1 = await readRouteRecord(subject.repo, 'demo', r1, { git });
  if (closedR1.kind !== 'record') throw new Error('r1 missing after routed exit');
  const activeMarker = await readRepairMarker(subject.repo, 'demo', { git });
  if (activeMarker.kind !== 'marker') throw new Error('r2 marker missing');
  const next = await resolveActiveChild(subject.repo, 'demo', { git });
  return {
    route: route.stdout.trim(),
    marker: marker.stdout.trim(),
    r1Host: closedR1.record.hosts[c1],
    markerHost: activeMarker.marker.host,
    next:
      next.kind === 'repair-pending'
        ? {
            kind: next.kind,
            child: next.child,
            roundId: next.revalidating?.generation === undefined ? undefined : 'r2',
          }
        : { kind: next.kind },
    starts,
    haltAtNextDispatch,
    halt: await readFile(join(subject.repo, '.pipeline', 'HALT'), 'utf8').catch(() => ''),
  };
}

/**
 * Runs the settled-FAIL success tail through its first whole-feature dispatch.
 * The snapshot is taken from the runner at that boundary, before a mocked
 * whole-feature gate can restage its own verdict.
 */
async function settledLeafReachesWholeFeature(topology: 'n1' | 'no-routes' | 'closed-routes') {
  const subject = await createSweepRepository(`adjudication-settled-${topology}-`, roots);
  const c1 = parseChildId(1)!;
  const c2 = parseChildId(2)!;
  const git = makeGitRunner(subject.repo);
  const statePath = join(subject.repo, '.pipeline', 'conduct-state.json');
  const feature = { version: 'v1' as const, repository: subject.repo, feature: 'demo' };
  const starts: StepName[] = [];
  let gateAtWholeFeature: unknown;
  let refsBefore: string[] = [];
  let refsAtWholeFeature: string[] = [];
  const refs = async () =>
    (await git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/conductor/demo/'])).stdout
      .split('\n')
      .filter(Boolean)
      .sort();

  await subject.write(
    '.ai-conductor/config.yml',
    topology === 'n1'
      ? 'stacked_prs:\n  enabled: true\n  max_slices: 1\n  route_whole_feature_fixes: true\n'
      : 'stacked_prs:\n  enabled: true\n  max_slices: 2\n  route_whole_feature_fixes: true\n',
  );
  await subject.git(['add', '.gitignore', '.ai-conductor/config.yml']);
  await subject.git(['commit', '-qm', 'configure routing']);
  await subject.commit('base', 'base.txt', 'base\n');

  let child: ReturnType<typeof parseChildId>;
  if (topology !== 'n1') {
    await subject.git(['checkout', '-qb', 'feat/c1/demo']);
    const closedOne = await subject.commit('closed child one', 'one.txt', 'one\n');
    await subject.git(['update-ref', closureRefFor('demo', c1), closedOne]);
    await subject.git(['checkout', '-qb', 'feat/c2/demo']);
    const closedTwo = await subject.commit('closed child two', 'two.txt', 'two\n');
    await subject.git(['update-ref', closureRefFor('demo', c2), closedTwo]);
    await subject.git(['checkout', '-qb', 'feat/daemon-demo']);
    await subject.commit('leaf', 'leaf.txt', 'leaf\n');
    await subject.git(['checkout', '-q', 'feat/c1/demo']);
    await subject.commit('routed repair', 'repair.txt', 'repair\n');
    await sealStack(subject.repo, [1, 2]);
    child = c2;
    if (topology === 'closed-routes') {
      const roundId = parseRoundId('r1')!;
      const record = {
        roundId,
        kind: 'audit' as const,
        phase: 'closed' as const,
        items: [
          { findingId: 'closed-finding', kind: 'audit', owner: c1, host: c1, reason: 'already settled', fallback: [] },
        ],
        allocation: { [c1]: { remTaskIds: ['rem-1'], blockBodies: ['### Task rem-1\n'] } },
        hosts: { [c1]: 'restacked' as const },
        currentHostIndex: 0,
        receipt: emptyUnsettledReceipt(),
        outbox: [],
      };
      const blob = (await git(['hash-object', '-w', '--stdin'], { input: JSON.stringify(record) })).stdout.trim();
      await git(['update-ref', routeRecordRefFor('demo', roundId), blob]);
    }
  } else {
    child = undefined;
  }

  const rootState = Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])) as ConductState;
  rootState.manual_test = 'pending';
  await writeState(statePath, { ...rootState, feature_desc: 'demo', complexity_tier: 'M' });
  if (child !== undefined) {
    await writeState(pipelinePathFor(subject.repo, 'conduct-state.json', child), {
      feature_desc: 'demo',
      acceptance_specs: 'done',
      build: 'done',
      test_suite: 'done',
      build_review: 'pending',
    });
  } else {
    rootState.build_review = 'pending';
    await writeState(statePath, { ...rootState, feature_desc: 'demo', complexity_tier: 'M' });
  }
  refsBefore = await refs();
  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  const lapId = parseBuildReviewLapId(`lap-${head}`);
  if (!lapId) throw new Error(`could not derive build-review lap from ${head}`);
  const raw = aggregate('judged', lapId);

  const events = new ConductorEventEmitter();
  events.on('step_started', (event) => {
    if (event.type === 'step_started') starts.push(event.step);
  });
  const resolver: NonNullable<CompletionContext['buildReviewEffectiveResolver']> = async () =>
    ({
      ok: true as const,
      feature,
      effective: {
        rawVerdict: 'FAIL' as const,
        verdict: 'PASS' as const,
        acceptedFindingIds: [],
        unresolvedFindingIds: [],
        suppressedFindingIds: [],
        settledFindingIds: [],
        skippedRubrics: [],
        infrastructureFailureRubrics: ['testQuality'],
        uncoveredInfrastructureFailureRubrics: [],
        uncoveredScopeIncompleteRubrics: [],
        hasRecordedReducedCoverage: true,
      },
    }) as never;
  const conductor = new Conductor({
    projectRoot: subject.repo,
    stateFilePath: statePath,
    featureSlug: 'demo',
    fromStep: 'build_review',
    mode: 'auto',
    daemon: true,
    verifyArtifacts: true,
    events,
    config: {
      stacked_prs: { enabled: true, max_slices: topology === 'n1' ? 1 : 2, route_whole_feature_fixes: true },
      build_review: {
        adjudication: { enabled: true },
        rubrics: { testQuality: { enabled: true, min_confidence: 70 } },
      },
    },
    buildReviewEffectiveResolver: resolver,
    stepRunner: {
      run: async (step: StepName) => {
        if (step === 'build_review') {
          await writeFile(pipelinePathFor(subject.repo, 'build-review.json', child), JSON.stringify(raw), 'utf8');
          return { success: false };
        }
        if (step === 'manual_test') {
          gateAtWholeFeature = JSON.parse(
            await readFile(pipelinePathFor(subject.repo, 'gates/build_review.json', child), 'utf8'),
          );
          refsAtWholeFeature = await refs();
          throw new Error('stop after settled whole-feature dispatch');
        }
        return { success: true };
      },
    },
    ...(child === undefined
      ? {}
      : {
          childRegionLifecycle: {
            resolveActiveChild: async () => ({
              kind: 'active' as const,
              child,
              position: child,
              isLeaf: true,
              branch: 'feat/daemon-demo',
            }),
            enterChildRegion: async () => ({ kind: 'completed' as const }),
          },
        }),
  } as never);
  await conductor.run().catch((error: unknown) => {
    if (!(error instanceof Error) || !error.message.startsWith('stop after settled whole-feature dispatch'))
      throw error;
  });
  gateAtWholeFeature = JSON.parse(
    await readFile(pipelinePathFor(subject.repo, 'gates/build_review.json', child), 'utf8'),
  );
  refsAtWholeFeature = await refs();
  return { starts, gateAtWholeFeature, refsBefore, refsAtWholeFeature };
}

const task26Filesystem = {
  readFile: (path: string) => readFile(path, 'utf8'),
  mkdir: async (path: string) => {
    await mkdir(path, { recursive: true });
  },
  writeFile,
  rename,
};

const TASK_26_DIFF = [
  'diff --git a/test/example.test.ts b/test/example.test.ts',
  '@@ -1 +1 @@',
  '-export const previous = true;',
  '+export const repaired = true;',
].join('\n');
const TASK_26_HUNK = deriveChangedFileReferences(TASK_26_DIFF)[0]!.hunks[0]!;
const TASK_26_L1 = parseBuildReviewLapId('lap-task-26-l1')!;

function task26Finding(
  contentHash: string,
  summary: string,
  causeHunk?: { readonly path: string; readonly contentHash: string; readonly display: string },
): BuildReviewFinding {
  return {
    concernKind: 'test-insensitive',
    severity: 'major',
    summary,
    evidenceLocations: ['test/example.test.ts:1'],
    anchor: { rubric: 'testQuality', locus: { path: 'test/example.test.ts', contentHash, display: 'example test' } },
    ...(causeHunk === undefined ? {} : { causeHunk }),
  };
}

function task26SourceId(finding: BuildReviewFinding): string {
  return buildReviewAdjudicationSourceId({
    rubric: 'testQuality',
    findingId: canonicalizeBuildReviewFindingIdentity({ rubric: 'testQuality', contractVersion: 'v4', ...finding })!.id,
  });
}

function task26Aggregate(findings: readonly BuildReviewFinding[]) {
  return joinBuildReviewRubricOutcomes({
    lapId: LAP_ID,
    snapshotDigest: SNAPSHOT,
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v4',
        findings,
        verdict: 'FAIL',
      },
    },
  });
}

function task26Scope(
  deltaHunks: readonly { readonly path: string; readonly contentHash: string }[],
  predecessorLapId?: NonNullable<ReturnType<typeof parseBuildReviewLapId>>,
) {
  return {
    mode: predecessorLapId === undefined ? ('full' as const) : ('delta' as const),
    reason: predecessorLapId === undefined ? ('first-lap' as const) : ('delta' as const),
    sequence: predecessorLapId === undefined ? 1 : 2,
    unreadableLapIds: [],
    mergeBase: 'base',
    headSha: predecessorLapId === undefined ? 'head-l1' : 'head-l2',
    policyIdentity: 'policy',
    ...(predecessorLapId === undefined ? {} : { predecessorLapId }),
    reviewedHunks: deltaHunks,
    deltaHunks,
    outOfDeltaSourceIds: [],
  };
}

async function writeTask26Artifact(
  root: string,
  lapId: NonNullable<ReturnType<typeof parseBuildReviewLapId>>,
  findings: readonly BuildReviewFinding[],
  scope: ReturnType<typeof task26Scope>,
) {
  await writeBuildReviewBranchArtifact(
    root,
    {
      rubric: 'testQuality',
      lapId,
      snapshotDigest: `sha256:${lapId}`,
      result: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId,
        snapshotDigest: `sha256:${lapId}`,
        contractVersion: 'v4',
        findings,
        verdict: findings.length === 0 ? 'PASS' : 'FAIL',
      },
      provenance: { kind: 'fresh' },
      reviewScope: scope,
    },
    task26Filesystem,
  );
}

function task26AppliedCase(id: string, sourceId: string, recurrenceOf?: readonly string[]) {
  return {
    id,
    domain: 'build_review' as const,
    disposition: 'act' as const,
    priority: 'high' as const,
    confidence: 'high' as const,
    rationale: `Repair ${id}.`,
    resolution: 'resolved' as const,
    sources: [{ sourceId, outcome: 'acted' as const, recordedAt: '2026-10-26T00:00:00.000Z' }],
    effect: { id: `effect-${id}`, kind: 'action' as const, status: 'applied' as const, workOrderId: `order-${id}` },
    ...(recurrenceOf === undefined ? {} : { recurrenceOf }),
  };
}

function task26ActionJudgement(sourceId: string) {
  return {
    mode: 'case-v1',
    domain: 'build_review',
    sourceOutcomes: [{ sourceId, outcome: 'acted', caseRef: 'repair' }],
    cases: [
      {
        caseRef: 'repair',
        disposition: 'act',
        priority: 'high',
        confidence: 'high',
        rationale: 'Repair the new regression.',
        effect: { kind: 'action', route: 'build', tasks: [{ title: 'test/example.test.ts:1 — repair regression' }] },
      },
    ],
  };
}

describe('engine/conductor — build_review post-join adjudication wiring', () => {
  // Covers: task:26
  it("kicks L2 back to BUILD and stamps recurrenceOf when L1's applied repair introduced the delta defect", async () => {
    const l1Finding = task26Finding(`sha256:${'1'.repeat(64)}`, 'L1 repair target.');
    const l2Finding = task26Finding(TASK_26_HUNK.contentHash, 'L1 repair introduced this defect.');
    const l1SourceId = task26SourceId(l1Finding);
    const l2SourceId = task26SourceId(l2Finding);
    const run = await fixture({
      aggregate: task26Aggregate([l2Finding]),
      frozenDiff: TASK_26_DIFF,
      judgement: task26ActionJudgement(l2SourceId),
      seedPipeline: async (root) => {
        await writeTask26Artifact(
          root,
          TASK_26_L1,
          [l1Finding],
          task26Scope([{ path: 'test/example.test.ts', contentHash: l1Finding.anchor.locus.contentHash }]),
        );
        await writeTask26Artifact(
          root,
          LAP_ID,
          [l2Finding],
          task26Scope([{ path: 'test/example.test.ts', contentHash: TASK_26_HUNK.contentHash }], TASK_26_L1),
        );
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
            cases: [task26AppliedCase('l1-repair', l1SourceId)],
          }),
          'utf8',
        );
      },
    });

    const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
      cases: readonly { readonly id: string; readonly recurrenceOf?: readonly string[] }[];
    };
    expect(run.kickbacks).toContainEqual({ from: 'build_review', to: 'build' });
    expect(run.dispatched).toContain('build');
    expect(cases.cases.find((record) => record.id !== 'l1-repair')).toMatchObject({ recurrenceOf: ['l1-repair'] });
  });

  // Covers: task:26
  it('treats an unchanged anchor as actionable when L2 names its delta hunk as causeHunk', async () => {
    const settledHash = `sha256:${'2'.repeat(64)}`;
    const finding = task26Finding(settledHash, 'The L2 change breaks settled code.', {
      path: 'test/example.test.ts',
      contentHash: TASK_26_HUNK.contentHash,
      display: 'L2 causal hunk',
    });
    const sourceId = task26SourceId(finding);
    const scope = task26Scope([{ path: 'test/example.test.ts', contentHash: TASK_26_HUNK.contentHash }], TASK_26_L1);
    const run = await fixture({
      aggregate: task26Aggregate([finding]),
      frozenDiff: TASK_26_DIFF,
      judgement: task26ActionJudgement(sourceId),
      seedPipeline: async (root) => {
        await writeTask26Artifact(
          root,
          TASK_26_L1,
          [],
          task26Scope([{ path: 'test/example.test.ts', contentHash: settledHash }]),
        );
        await writeTask26Artifact(root, LAP_ID, [finding], scope);
      },
    });

    expect(
      isBuildReviewFindingOutOfDelta(finding, {
        reviewScope: scope,
        changedFiles: deriveChangedFileReferences(TASK_26_DIFF),
      }),
    ).toBe(false);
    expect(run.kickbacks).toContainEqual({ from: 'build_review', to: 'build' });
    expect(run.dispatched).toContain('build');
  });

  // Covers: task:26
  it('halts the fourth applied repair lineage instead of issuing another conductor BUILD kickback', async () => {
    const l2 = parseBuildReviewLapId('lap-task-26-l2')!;
    const l3 = parseBuildReviewLapId('lap-task-26-l3')!;
    const first = task26Finding(`sha256:${'3'.repeat(64)}`, 'First repair target.');
    const second = task26Finding(`sha256:${'4'.repeat(64)}`, 'First repair introduced a defect.');
    const third = task26Finding(`sha256:${'5'.repeat(64)}`, 'Second repair introduced a defect.');
    const fourth = task26Finding(TASK_26_HUNK.contentHash, 'Third repair introduced a defect.');
    const run = await fixture({
      aggregate: task26Aggregate([fourth]),
      frozenDiff: TASK_26_DIFF,
      judgement: task26ActionJudgement(task26SourceId(fourth)),
      seedPipeline: async (root) => {
        await writeTask26Artifact(
          root,
          TASK_26_L1,
          [first],
          task26Scope([{ path: 'test/example.test.ts', contentHash: first.anchor.locus.contentHash }]),
        );
        await writeTask26Artifact(
          root,
          l2,
          [second],
          task26Scope([{ path: 'test/example.test.ts', contentHash: second.anchor.locus.contentHash }], TASK_26_L1),
        );
        await writeTask26Artifact(
          root,
          l3,
          [third],
          task26Scope([{ path: 'test/example.test.ts', contentHash: third.anchor.locus.contentHash }], l2),
        );
        await writeTask26Artifact(
          root,
          LAP_ID,
          [fourth],
          task26Scope([{ path: 'test/example.test.ts', contentHash: TASK_26_HUNK.contentHash }], l3),
        );
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
            cases: [
              task26AppliedCase('repair-1', task26SourceId(first)),
              task26AppliedCase('repair-2', task26SourceId(second), ['repair-1']),
              task26AppliedCase('repair-3', task26SourceId(third), ['repair-2']),
            ],
          }),
          'utf8',
        );
      },
    });

    expect(await run.haltMarker()).toContain('semantic remediation case recurrence limit repair-3');
    expect(run.kickbacks).toEqual([]);
    expect(run.dispatched).not.toContain('build');
  });

  // Covers: task:26
  it('passes bounded prior-source digests, including a nonzero priorDigestsOmitted count, to remediate', async () => {
    const history = Array.from({ length: 128 }, (_, index) =>
      task26Finding(
        `sha256:${index.toString(16).padStart(64, '0')}`,
        `Historical finding ${index}: ${'x'.repeat(1_000)}`,
      ),
    ).map((finding, index) => ({
      ...finding,
      evidenceLocations: Array.from(
        { length: 8 },
        (__, evidenceIndex) => `test/history-${index}-${evidenceIndex}-${'e'.repeat(220)}.test.ts:1`,
      ),
    }));
    const current = task26Finding(TASK_26_HUNK.contentHash, 'Current repair target.');
    const currentSourceId = task26SourceId(current);
    const run = await fixture({
      aggregate: task26Aggregate([current]),
      frozenDiff: TASK_26_DIFF,
      judgement: task26ActionJudgement(currentSourceId),
      seedPipeline: async (root) => {
        const historyLap = parseBuildReviewLapId('lap-task-26-history')!;
        await writeTask26Artifact(
          root,
          historyLap,
          history,
          task26Scope(
            history.map((finding) => ({
              path: finding.anchor.locus.path,
              contentHash: finding.anchor.locus.contentHash,
            })),
          ),
        );
        await writeTask26Artifact(
          root,
          LAP_ID,
          [current],
          task26Scope([{ path: 'test/example.test.ts', contentHash: TASK_26_HUNK.contentHash }], historyLap),
        );
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
            cases: history.map((finding, index) => task26AppliedCase(`history-${index}`, task26SourceId(finding))),
          }),
          'utf8',
        );
      },
    });

    const prompt = run.retryReasons.get('remediate');
    expect(prompt).toBeDefined();
    const context = JSON.parse(prompt!.slice(prompt!.indexOf('\n') + 1)) as {
      readonly priorDigestsOmitted: number;
      readonly priorCases: readonly {
        readonly sources: readonly { readonly finding?: { readonly summary: string } }[];
      }[];
    };
    expect(context.priorDigestsOmitted).toBeGreaterThan(0);
    expect(
      context.priorCases.some((prior) =>
        prior.sources.some((source) => source.finding?.summary.startsWith('Historical finding')),
      ),
    ).toBe(true);
  });

  it.each([
    [{ processErrorCode: 'E2BIG' }, ['claude subprocess exited without a classifiable result: processErrorCode=E2BIG']],
    [{ exitCode: 137, signal: 'SIGKILL' }, ['exitCode=137', 'signal=SIGKILL']],
    [undefined, ['claude subprocess exited without a classifiable result:']],
  ] as const)('writes only provider exit facts when remediate dispatch fails', async (exitFacts, expected) => {
    const run = await fixture({
      remediateResults: [
        {
          success: false,
          provider: 'claude',
          ...(exitFacts === undefined ? {} : { exitFacts }),
          output: '/home/secret/token-abc',
          // Provider adapters retain this raw detail, but it must not be a halt input.
          stderr: '/home/secret/token-abc',
        } as StepRunResult,
      ],
    });

    const halt = await run.haltMarker();
    expect(halt).toContain('remediate judgement failed:');
    for (const text of expected) expect(halt).toContain(text);
    expect(halt).not.toContain('/home/secret/token-abc');
    const factKeys = [...halt.matchAll(/(\w+)=/g)].map((match) => match[1]!);
    expect(factKeys).toEqual(expect.arrayContaining(exitFacts === undefined ? [] : Object.keys(exitFacts)));
    expect(
      factKeys.every((key) => ['processErrorCode', 'exitCode', 'signal', 'stdoutBytes', 'stderrBytes'].includes(key)),
    ).toBe(true);
    if (exitFacts === undefined) expect(factKeys).toEqual([]);
  });

  it.each(['missing', 'unparseable'] as const)(
    'keeps a successful dispatch %s judgement read failure distinct from provider exit facts',
    async (remediationArtifact) => {
      const run = await fixture({
        remediationArtifact,
        remediateResults: [{ success: true, provider: 'claude', exitFacts: { processErrorCode: 'E2BIG' } }],
      });

      const halt = await run.haltMarker();
      expect(halt).toContain('remediate judgement failed:');
      expect(halt).not.toContain('claude subprocess exited without a classifiable result');
      expect(halt).not.toContain('processErrorCode=E2BIG');
    },
  );

  // Covers: task:8, task:rem-prd-audit-8
  // Parse failure must precede every durable remediation write.
  it.each([
    { kind: 'maybe', reason: 'A bounded reason.' },
    { kind: 'residual-gap', reason: '' },
    { kind: 'residual-gap', reason: 'x'.repeat(8_001) },
    { kind: 'residual-gap', reason: 'A bounded reason.', note: 'unexpected' },
  ])('halts malformed reRaise judgement without changing durable remediation state: %o', async (reRaise) => {
    let caseStoreBytes = '';
    const ledgerBytes = '{"version":1,"gates":{}}';
    const baseJudgement = actionJudgement() as {
      readonly [key: string]: unknown;
      readonly cases: readonly [Record<string, unknown>];
    };
    const run = await fixture({
      judgement: {
        ...baseJudgement,
        cases: [{ ...baseJudgement.cases[0], reRaise }],
      },
      seedPipeline: async (root) => {
        // These are deliberately inert bytes: malformed parsing must halt before
        // any durable remediation reader or writer can normalize them.
        caseStoreBytes = JSON.stringify({
          version: 'v1',
          feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
          cases: [],
        });
        await writeFile(join(root, '.pipeline/remediation-cases.json'), caseStoreBytes, 'utf8');
        await writeFile(join(root, '.pipeline/kickback-ledger.json'), ledgerBytes, 'utf8');
      },
    });

    expect(await run.haltMarker()).toContain('remediate judgement failed: invalid-case-keys');
    await expect(
      Promise.all([
        readFile(join(run.projectRoot, '.pipeline/remediation-cases.json'), 'utf8'),
        readFile(join(run.projectRoot, '.pipeline/kickback-ledger.json'), 'utf8'),
      ]),
    ).resolves.toEqual([caseStoreBytes, ledgerBytes]);
    // A missing pre-lap work order is durable state too: parsing must not
    // materialize one while rejecting the malformed declaration.
    await expect(
      readFile(join(run.projectRoot, '.pipeline/build-review-work-order.json'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // Covers: S2.4, task:8, task:rem-prd-audit-R8b
  it('routes the #3348 undeclared rebind through build_review to the Task 16 work order', async () => {
    const tasks = [{ title: 'Task 16 — add the focused regression assertion.' }];
    const judgement = {
      mode: 'case-v1',
      domain: 'build_review',
      sourceOutcomes: [{ sourceId: SOURCE_ID, outcome: 'acted', caseRef: 'case-N' }],
      cases: [
        {
          caseRef: 'case-N',
          existingCaseId: '26a04ec0',
          disposition: 'act',
          priority: 'high',
          confidence: 'high',
          rationale: 'The new testQuality finding needs the Task 16 repair.',
          effect: { kind: 'action', route: 'build', tasks },
        },
      ],
    };
    let publishedTasks: unknown;
    await fixture({
      planText: '# Plan\n\n### Task 16: Regression repair\n**Files:** test/example.test.ts\n',
      remediateJudgements: [judgement],
      seedPipeline: async (root) => {
        await writeFile(
          join(root, '.pipeline', 'task-status.json'),
          JSON.stringify({ tasks: [{ id: '16', status: 'in_progress' }] }),
          'utf8',
        );
        await seedCleanFeatureSimplifyRecord(root);
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
            cases: [
              {
                id: '26a04ec0',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'The prior repair was applied.',
                resolution: 'resolved',
                sources: [
                  { sourceId: 'testQuality:previous', outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' },
                ],
                effect: { id: '74d67e04', kind: 'action', status: 'applied', workOrderId: 'order-R' },
              },
            ],
          }),
          'utf8',
        );
      },
      onBuildDispatch: async (root) => {
        await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        const order = JSON.parse(await readFile(join(root, '.pipeline', 'build-review-work-order.json'), 'utf8')) as {
          cases: Array<{ tasks: unknown }>;
        };
        expect(order.cases).toHaveLength(1);
        publishedTasks = order.cases[0]!.tasks;
      },
    });

    expect(publishedTasks).toEqual(tasks);
  });

  // Covers: S2.1, S2.2, S2.3, task:4
  it('re-dispatches remediate with binding corrections before routing the corrected refutation', async () => {
    const rejected = {
      mode: 'case-v1',
      domain: 'build_review',
      sourceOutcomes: [{ sourceId: SOURCE_ID, outcome: 'rejected', caseRef: 'rejected-A' }],
      cases: [
        {
          caseRef: 'rejected-A',
          existingCaseId: 'case-A',
          disposition: 'reject',
          priority: 'high',
          confidence: 'high',
          rationale: 'Reject the earlier action.',
          effect: { kind: 'none' },
        },
      ],
    };
    const refuted = {
      mode: 'case-v1',
      domain: 'build_review',
      sourceOutcomes: [{ sourceId: SOURCE_ID, outcome: 'refuted', caseRef: 'refuted-A' }],
      cases: [
        {
          caseRef: 'refuted-A',
          existingCaseId: 'case-A',
          disposition: 'refute',
          priority: 'high',
          confidence: 'high',
          rationale: 'The repair is absent.',
          effect: { kind: 'none' },
          refutation: {
            claim: 'The repair is absent.',
            assertions: [
              {
                assertion: 'The tree proves absence.',
                verdict: 'refuted',
                evidence: [{ path: 'test/example.test.ts', excerpt: 'assertion' }],
              },
            ],
          },
        },
      ],
    };
    const run = await fixture({
      remediateJudgements: [rejected, refuted],
      seedPipeline: async (root) => {
        const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
        await mkdir(join(root, 'test'), { recursive: true });
        await writeFile(join(root, 'test', 'example.test.ts'), 'assertion\n', 'utf8');
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature,
            cases: [
              {
                id: 'case-A',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'The repair was attempted.',
                resolution: 'open',
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-28T00:00:00.000Z' }],
                effect: { id: 'effect-A', kind: 'action', status: 'applied', workOrderId: 'order-A' },
              },
            ],
          }),
          'utf8',
        );
        await publishBuildReviewWorkOrder(root, {
          version: 'v1',
          domain: 'build_review',
          feature,
          effectId: 'effect-A',
          cases: [{ caseId: 'case-A', priority: 'high', tasks: [{ title: 'The attempted repair' }] }],
        });
        await markBuildReviewWorkOrderAttempted(root, feature);
      },
    });

    expect(run.remediateDispatches()).toBe(2);
    expect(run.retryReasons.get('remediate')).toContain('bindingCorrections');
    expect(run.retryReasons.get('remediate')).toContain('case-A');
    expect(await run.haltMarker()).toBe('');
    expect(run.kickbacks).toEqual([]);
  });

  // Covers: S2.4, task:5
  it('through build_review writes the named HALT after a corrected binding is refused again', async () => {
    const rejected = {
      mode: 'case-v1',
      domain: 'build_review',
      sourceOutcomes: [{ sourceId: SOURCE_ID, outcome: 'rejected', caseRef: 'rejected-R' }],
      cases: [
        {
          caseRef: 'rejected-R',
          existingCaseId: 'case-R',
          disposition: 'reject',
          priority: 'high',
          confidence: 'high',
          rationale: 'Reject the reserved action.',
          effect: { kind: 'none' },
        },
      ],
    };
    const run = await fixture({
      remediateJudgements: [rejected, rejected],
      seedPipeline: async (root) => {
        const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature,
            cases: [
              {
                id: 'case-R',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'The action is reserved.',
                resolution: 'open',
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-28T00:00:00.000Z' }],
                effect: { id: 'effect-R', kind: 'action', status: 'reserved' },
              },
            ],
          }),
          'utf8',
        );
      },
    });

    expect(run.remediateDispatches()).toBe(2);
    const halt = await run.haltMarker();
    expect(halt).toContain('inadmissible-case-binding');
    expect(halt).toContain('case case-R bound as reject');
    expect(halt).toContain('bindable: act');
  });

  it("labels provider failure in the expansion round and retains that round's exit facts", async () => {
    const source = projectBuildReviewAggregateSources(customAggregate())![0]!;
    const run = await fixture({
      custom: true,
      planText:
        '# Plan\n\n### Task 32: shared outcome\n**Files:** src/portable.ts\n\n### Task 21: expanded outcome\n**Files:** src/later.ts\n',
      seedPipeline: async (root) => {
        await writeFile(
          join(root, '.pipeline/task-status.json'),
          JSON.stringify({
            tasks: [
              { id: '1', status: 'completed' },
              { id: '21', status: 'in_progress' },
              { id: '32', status: 'in_progress' },
            ],
          }),
          'utf8',
        );
        await seedCleanFeatureSimplifyRecord(root);
      },
      remediateJudgements: [customIndexOnlyActionJudgement(buildReviewAdjudicationSourceId(source))],
      remediateResults: [
        { success: true },
        { success: false, provider: 'claude', exitFacts: { exitCode: 137, signal: 'SIGKILL' } },
      ],
    });

    const halt = await run.haltMarker();
    expect(run.remediateDispatches()).toBe(2);
    expect(halt).toContain('expansion round');
    expect(halt).toContain('exitCode=137');
    expect(halt).toContain('signal=SIGKILL');
  });

  async function expectRefusedDecisionStopHalt(blockedConsistency: boolean) {
    const customSource = projectBuildReviewAggregateSources(customAggregate())![0]!;
    const sourceId = buildReviewAdjudicationSourceId(customSource);
    const run = await fixture({
      custom: true,
      seedPipeline: async (root) => {
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
            cases: [
              {
                id: 'case-owner',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'The existing repair remains open.',
                resolution: 'open',
                sources: [{ sourceId, outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' }],
                effect: { id: 'effect-owner', kind: 'action', status: 'applied', workOrderId: 'order-owner' },
              },
            ],
          }),
          'utf8',
        );
      },
      judgement: {
        mode: 'case-v2',
        domain: 'build_review',
        sourceOutcomes: [{ sourceId, outcome: 'escalate', caseRef: 'case-stop' }],
        cases: [
          {
            caseRef: 'case-stop',
            disposition: 'escalate',
            priority: 'high',
            confidence: 'high',
            rationale: 'The owner must decide.',
            effect: { kind: 'none' },
            escalation: { owner: 'architecture' },
          },
        ],
        consistency: blockedConsistency
          ? { verdict: 'blocked', sourceIds: [sourceId], caseRefs: ['case-stop'], rationale: 'The proposals conflict.' }
          : {
              verdict: 'consistent',
              sourceIds: [sourceId],
              caseRefs: ['case-stop'],
              rationale: 'The owner stop is the only outcome.',
            },
      },
    });
    const halt = await run.haltMarker();
    const failed = run.lifecycle.find((event) => event.type === 'remediation_adjudication_failed');
    if (!failed || failed.type !== 'remediation_adjudication_failed' || !failed.rejectedTransition) {
      throw new Error('expected the refused decision-stop transition event');
    }
    const proposedStopId = failed.rejectedTransition.caseIds.find((caseId) => caseId !== 'case-owner');

    expect(await readFile(join(run.projectRoot, '.pipeline', 'HALT.class'), 'utf8')).toBe('needs-human');
    expect(halt).toContain('case transition rejected: source-linked-by-multiple-cases');
    expect(halt).toContain('case-owner');
    expect(halt).toContain(proposedStopId ?? 'missing-proposed-stop');
    expect(halt).toContain(sourceId);
    expect(halt).toContain('persisted case history is valid and unchanged');
  }

  // Covers: task:7
  it('through build_review writes a needs-human HALT for the refused explicit-escalation lap', async () => {
    await expectRefusedDecisionStopHalt(false);
  });

  // Covers: task:7
  it('through build_review writes a needs-human HALT for the refused blocked-consistency lap', async () => {
    await expectRefusedDecisionStopHalt(true);
  });

  // Covers: task:9
  it('halts an at-limit undeclared recurrence through the real build_review step before BUILD dispatch', async () => {
    const run = await fixture({
      seedPipeline: async (root) => {
        const feature = { version: 'v1', repository: root, feature: 'adjudicated-feature' };
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature,
            cases: [
              {
                id: 'R',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'First repair.',
                resolution: 'resolved',
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-01T00:00:00.000Z' }],
                effect: { id: 'effect-R', kind: 'action', status: 'applied', workOrderId: 'order-R' },
              },
              {
                id: 'N',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'Second repair.',
                resolution: 'resolved',
                recurrenceOf: ['R'],
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-02T00:00:00.000Z' }],
                effect: { id: 'effect-N', kind: 'action', status: 'applied', workOrderId: 'order-N' },
              },
              {
                id: 'N2',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'Third repair.',
                resolution: 'resolved',
                recurrenceOf: ['N'],
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2030-10-03T00:00:00.000Z' }],
                effect: { id: 'effect-N2', kind: 'action', status: 'applied', workOrderId: 'order-N2' },
              },
            ],
          }),
          'utf8',
        );
      },
    });
    const halt = await run.haltMarker();
    expect(await readFile(join(run.projectRoot, '.pipeline', 'HALT.class'), 'utf8')).toBe('needs-human');
    expect(halt).toContain(
      'semantic remediation case recurrence limit N2: lineage R, N, N2 has 3 applied attempts (limit 3)',
    );
    expect(run.dispatched).not.toContain('build');
  });

  it('writes a decision-stop malformed-state HALT without rejected-transition recovery guidance', async () => {
    const customSource = projectBuildReviewAggregateSources(customAggregate())![0]!;
    const sourceId = buildReviewAdjudicationSourceId(customSource);
    const mutation = failOnlyDecisionStopMutation();
    try {
      const run = await fixture({
        custom: true,
        judgement: {
          mode: 'case-v2',
          domain: 'build_review',
          sourceOutcomes: [{ sourceId, outcome: 'escalate', caseRef: 'case-stop' }],
          cases: [
            {
              caseRef: 'case-stop',
              disposition: 'escalate',
              priority: 'high',
              confidence: 'high',
              rationale: 'The owner must decide.',
              effect: { kind: 'none' },
              escalation: { owner: 'architecture' },
            },
          ],
          consistency: {
            verdict: 'consistent',
            sourceIds: [sourceId],
            caseRefs: ['case-stop'],
            rationale: 'One owner decision is needed.',
          },
        },
      });
      const halt = await run.haltMarker();
      const failed = run.lifecycle.find((event) => event.type === 'remediation_adjudication_failed');

      expect(await readFile(join(run.projectRoot, '.pipeline', 'HALT.class'), 'utf8')).toBe('needs-human');
      expect(halt).toContain('decision stop case store malformed-state');
      expect(halt).not.toMatch(
        /case transition rejected|source-linked-by-multiple-cases|persisted case history is valid/,
      );
      expect(failed).toMatchObject({
        type: 'remediation_adjudication_failed',
        reason: 'decision stop case store malformed-state',
      });
      expect(failed).not.toHaveProperty('rejectedTransition');
    } finally {
      mutation.mockRestore();
    }
  });

  it('halts a rejected transition with trusted-history recovery guidance before BUILD dispatch', async () => {
    let persisted = '';
    const run = await fixture({
      seedPipeline: async (root) => {
        persisted = JSON.stringify({
          version: 'v1',
          feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
          cases: [
            {
              id: 'case-O',
              domain: 'build_review',
              disposition: 'act',
              priority: 'high',
              confidence: 'high',
              rationale: 'The earlier repair was applied.',
              resolution: 'open',
              sources: [
                { sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-10T12:00:00.000Z' },
                { sourceId: 'testQuality:prior-finding', outcome: 'acted', recordedAt: '2026-10-10T12:00:00.000Z' },
              ],
              effect: { id: 'effect-O', kind: 'action', status: 'applied', workOrderId: 'work-order-O' },
            },
          ],
        });
        await writeFile(join(root, '.pipeline', 'remediation-cases.json'), persisted, 'utf8');
      },
    });
    const rejection = run.lifecycle.find((event) => event.type === 'remediation_adjudication_failed');
    if (!rejection || rejection.type !== 'remediation_adjudication_failed')
      throw new Error('expected a rejected-transition event');
    const halt = await run.haltMarker();

    expect({
      halt,
      haltClass: await readFile(join(run.projectRoot, '.pipeline', 'HALT.class'), 'utf8'),
      store: await readFile(join(run.projectRoot, '.pipeline', 'remediation-cases.json'), 'utf8'),
      dispatchedBuild: run.dispatched.includes('build'),
      rejectedTransition: rejection.rejectedTransition,
    }).toMatchObject({
      halt: expect.stringContaining(
        'build_review adjudication halted: case transition rejected: source-linked-by-multiple-cases',
      ),
      haltClass: 'needs-human',
      store: persisted,
      dispatchedBuild: false,
      rejectedTransition: expect.objectContaining({
        caseIds: expect.arrayContaining(['case-O']),
        sourceIds: [SOURCE_ID],
      }),
    });
    expect(halt).toContain(rejection.rejectedTransition?.caseIds[1] ?? 'missing-new-case-id');
    expect(halt).toContain('persisted case history is valid and unchanged');
    expect(halt).toContain('ai-conductor build-review findings --feature adjudicated-feature');
    expect(halt).toContain('ai-conductor halt clear --feature adjudicated-feature');
    expect(halt).not.toMatch(/build-review accept|delete|remove.*remediation-cases\.json/i);
  });

  it('keeps a corrupt persisted case store malformed without trusted-history recovery guidance', async () => {
    const run = await fixture({
      seedPipeline: async (root) => {
        const feature = { version: 'v1', repository: root, feature: 'adjudicated-feature' };
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature,
            cases: [
              {
                id: 'case-O',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'The earlier repair was applied.',
                resolution: 'open',
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-10T12:00:00.000Z' }],
                effect: { id: 'effect-O', kind: 'action', status: 'applied', workOrderId: 'work-order-O' },
              },
              {
                id: 'case-N',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'The duplicate source is persisted corruption.',
                resolution: 'open',
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-10T12:00:00.000Z' }],
                effect: { id: 'effect-N', kind: 'action', status: 'reserved' },
              },
            ],
          }),
          'utf8',
        );
      },
    });
    const halt = await run.haltMarker();

    expect({
      halt,
      haltClass: await readFile(join(run.projectRoot, '.pipeline', 'HALT.class'), 'utf8'),
      dispatchedBuild: run.dispatched.includes('build'),
    }).toMatchObject({
      halt: expect.stringContaining('build_review adjudication halted: suppression store malformed-state'),
      haltClass: 'needs-human',
      dispatchedBuild: false,
    });
    expect(halt).not.toContain('case transition rejected');
    expect(halt).not.toContain('persisted case history is valid');
  });

  it('passes a fully suppressed lap without adjudication or a kickback', async () => {
    const run = await fixture({ suppressedFindingIds: [FINDING_ID] });

    expect(run.remediateDispatches()).toBe(0);
    expect(run.kickbacks).toEqual([]);
    expect((await run.state()).build_review).toBe('done');
    expect(vi.mocked(run.resolver).mock.calls.map((call) => call[2])).toContainEqual(
      expect.objectContaining({
        minConfidence: { testQuality: 70, security: 0, implementationQuality: 0 },
      }),
    );
  });

  it('routes one adjudicated action through one dispatch, one charge, and a durable BUILD handoff', async () => {
    const run = await fixture();

    expect(run.remediateDispatches()).toBe(1);
    expect(run.kickbacks).toEqual([{ from: 'build_review', to: 'build' }]);
    expect(run.dispatched).toContain('build');
    // Done-when 1: exactly one first action charge, keyed by the stable effect id.
    const ledger = (await run.readJson('.pipeline/kickback-ledger.json')) as {
      gates: { build_review: { count: number; chargedEffectIds: string[] } };
    };
    expect(ledger.gates.build_review.count).toBe(1);
    expect(ledger.gates.build_review.chargedEffectIds).toHaveLength(1);
    // Done-when 5: the BUILD retry context comes from the DURABLE order.
    const order = (await run.readJson('.pipeline/build-review-work-order.json')) as {
      effectId: string;
      attemptedCaseIds?: string[];
    };
    expect(order.effectId).toBe(ledger.gates.build_review.chargedEffectIds[0]);
    expect(run.retryReasons.get('build')).toContain(`Build-review remediation work order (effect: ${order.effectId})`);
    expect(run.retryReasons.get('build')).toContain('test/example.test.ts:8 — assert the rejection path');
    // BUILD attempt evidence is stamped before provider work, durably.
    expect(order.attemptedCaseIds).toHaveLength(1);
  });

  // Covers: task:5
  it('charges one re-raised action effect and dispatches BUILD with its durable case N work order', async () => {
    const resolvedR = {
      id: 'case-R',
      domain: 'build_review',
      disposition: 'act',
      priority: 'high',
      rationale: 'The earlier repair was attempted but did not settle S.',
      confidence: 'high',
      resolution: 'resolved',
      sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-18T00:00:00.000Z' }],
      effect: { id: 'effect-R', kind: 'action', status: 'failed', diagnostic: 'BUILD did not close the finding.' },
    };
    const charge = vi.fn(async (..._args: unknown[]) => ({
      status: 'charged' as const,
      exhausted: false,
      cumulativeExhausted: false,
      entry: { count: 2, cumulative: 5 },
    }));
    const run = await fixture({
      reRaised: true,
      chargeEffect: charge as never,
      seedPipeline: async (root) => {
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
            cases: [resolvedR],
          }),
          'utf8',
        );
      },
    });
    const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ id: string; effect: { id: string } }>;
    };
    const reRaisedN = cases.cases.find((record) => record.id !== 'case-R')!;
    const order = (await run.readJson('.pipeline/build-review-work-order.json')) as {
      effectId: string;
      cases: Array<{ caseId: string }>;
    };

    expect(charge).toHaveBeenCalledTimes(1);
    expect(charge.mock.calls[0]![1]).toBe(reRaisedN.effect.id);
    expect(run.dispatched).toContain('build');
    expect(order).toMatchObject({
      effectId: reRaisedN.effect.id,
      cases: [expect.objectContaining({ caseId: reRaisedN.id })],
    });
    expect(JSON.stringify(cases.cases.find((record) => record.id === 'case-R'))).toBe(JSON.stringify(resolvedR));
  });

  // Covers: task:5, task:9
  it('halts a re-raised action at the cumulative cap without a rejected case-store transition', async () => {
    const resolvedR = {
      id: 'case-R',
      domain: 'build_review',
      disposition: 'act',
      priority: 'high',
      rationale: 'The earlier repair was attempted but did not settle S.',
      confidence: 'high',
      resolution: 'resolved',
      sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-18T00:00:00.000Z' }],
      effect: { id: 'effect-R', kind: 'action', status: 'failed', diagnostic: 'BUILD did not close the finding.' },
    };
    const charge = vi.fn(async () => ({
      status: 'charged' as const,
      exhausted: false,
      cumulativeExhausted: true,
      entry: { count: 3, cumulative: 6 },
    }));
    const run = await fixture({
      reRaised: true,
      chargeEffect: charge as never,
      seedPipeline: async (root) => {
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
            cases: [resolvedR],
          }),
          'utf8',
        );
      },
    });
    const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ id: string; effect: { id: string } }>;
    };
    const reRaisedN = cases.cases.find((record) => record.id !== 'case-R')!;
    const halt = await run.haltMarker();
    const forbidden =
      /case transition rejected|source-linked-by-multiple-cases|duplicate-case-id|duplicate-effect-id|invalid-next-state/;

    expect(charge).toHaveBeenCalledTimes(1);
    expect(run.dispatched).not.toContain('build');
    expect(halt).toContain(
      `build-review kickback budget exhausted (cumulative): blocked cases ${reRaisedN.id} (effect ${reRaisedN.effect.id})`,
    );
    expect(halt).not.toContain('recurrence limit');
    expect(halt).not.toMatch(forbidden);
    expect(run.lifecycle).not.toContainEqual(expect.objectContaining({ rejectedTransition: expect.anything() }));
    expect(run.lifecycle.map((event) => JSON.stringify(event)).join('\n')).not.toMatch(forbidden);
    expect(JSON.stringify(cases.cases.find((record) => record.id === 'case-R'))).toBe(JSON.stringify(resolvedR));
  });

  it('selects case-v2 for a custom source and releases only its shared authorized action after settlement', async () => {
    const customSource = projectBuildReviewAggregateSources(customAggregate())![0]!;
    const run = await fixture({
      custom: true,
      judgement: customActionJudgement(buildReviewAdjudicationSourceId(customSource)),
    });

    // This is the actual Conductor prompt boundary: case-v2 is derived from
    // the assembled custom context, not a test-only judgement fixture.
    expect(run.retryReasons.get('remediate')).toContain('write case-v2 remediation output');
    // The shared outcome first validates/settles the v2 graph, then exposes
    // its one admitted action as the durable BUILD work order.
    expect(run.dispatched).toContain('build');
    await expect(run.readJson('.pipeline/remediation-cases.json')).resolves.toMatchObject({
      cases: [
        expect.objectContaining({
          disposition: 'act',
          effect: expect.objectContaining({ kind: 'action', status: 'applied' }),
        }),
      ],
    });
    await expect(run.readJson('.pipeline/build-review-work-order.json')).resolves.toMatchObject({
      cases: [expect.objectContaining({ tasks: [expect.objectContaining({ admittedTaskIds: ['32'] })] })],
    });
  });

  it('names every structured decision stop — case, owner, sources, rationale — in the needs-human halt', async () => {
    const customSource = projectBuildReviewAggregateSources(customAggregate())![0]!;
    const sourceId = buildReviewAdjudicationSourceId(customSource);
    const run = await fixture({
      custom: true,
      judgement: {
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
      },
    });

    expect(run.dispatched).not.toContain('build');
    const halt = await run.haltMarker();
    expect(halt).toMatch(
      new RegExp(
        `decision stop \\S+ \\(owner: plan; sources: ${sourceId}\\): The source cannot be repaired under the current approved plan\\.`,
      ),
    );
    expect(run.loopHalts).toEqual([expect.objectContaining({ reason: expect.stringContaining('owner: plan') })]);
  });

  it('persists an unbound architecture decision stop over resolved applied history and leaves that history byte-identical', async () => {
    const customSourceId = buildReviewAdjudicationSourceId(projectBuildReviewAggregateSources(customAggregate())![0]!);
    const resolvedR = {
      id: 'case-R',
      domain: 'build_review',
      disposition: 'act',
      priority: 'high',
      rationale: 'The earlier repair was applied.',
      confidence: 'high',
      resolution: 'resolved',
      sources: [{ sourceId: customSourceId, outcome: 'acted', recordedAt: '2026-10-18T00:00:00.000Z' }],
      effect: { id: 'effect-R', kind: 'action', status: 'applied', workOrderId: 'order-R' },
    };
    const run = await fixture({
      custom: true,
      seedPipeline: async (root) => {
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
            cases: [resolvedR],
          }),
          'utf8',
        );
      },
      judgement: {
        mode: 'case-v2',
        domain: 'build_review',
        sourceOutcomes: [{ sourceId: customSourceId, outcome: 'escalate', caseRef: 'architecture-stop' }],
        cases: [
          {
            caseRef: 'architecture-stop',
            disposition: 'escalate',
            priority: 'high',
            confidence: 'high',
            rationale: 'Architecture must decide the re-raised boundary.',
            effect: { kind: 'none' },
            escalation: { owner: 'architecture' },
          },
        ],
        consistency: {
          verdict: 'blocked',
          sourceIds: [customSourceId],
          caseRefs: ['architecture-stop'],
          rationale: 'Architecture must decide.',
        },
      },
    });
    const cases = (await run.readJson('.pipeline/remediation-cases.json')) as { cases: (typeof resolvedR)[] };
    const stop = cases.cases.find((record) => record.id !== 'case-R')!;
    const halt = await run.haltMarker();

    expect(stop).toMatchObject({ disposition: 'escalate', resolution: 'open', escalation: { owner: 'architecture' } });
    expect(JSON.stringify(cases.cases.find((record) => record.id === 'case-R'))).toBe(JSON.stringify(resolvedR));
    expect(halt).toContain(`decision stop ${stop.id}`);
    expect(halt).toContain('owner: architecture');
    expect(halt).toContain(customSourceId);
  });

  it('persists a bound resolved action escalation with different sources as a fresh decision stop', async () => {
    const customSourceId = buildReviewAdjudicationSourceId(projectBuildReviewAggregateSources(customAggregate())![0]!);
    const resolvedR = {
      id: 'case-R',
      domain: 'build_review',
      disposition: 'act',
      priority: 'high',
      rationale: 'The earlier repair was applied.',
      confidence: 'high',
      resolution: 'resolved',
      sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-18T00:00:00.000Z' }],
      effect: { id: 'effect-R', kind: 'action', status: 'applied', workOrderId: 'order-R' },
    };
    const run = await fixture({
      seedPipeline: async (root) => {
        await writeFile(
          join(root, '.pipeline', 'remediation-cases.json'),
          JSON.stringify({
            version: 'v1',
            feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
            cases: [resolvedR],
          }),
          'utf8',
        );
      },
      custom: true,
      judgement: {
        mode: 'case-v2',
        domain: 'build_review',
        sourceOutcomes: [{ sourceId: customSourceId, outcome: 'escalate', caseRef: 'architecture-stop' }],
        cases: [
          {
            caseRef: 'architecture-stop',
            existingCaseId: 'case-R',
            disposition: 'escalate',
            priority: 'high',
            confidence: 'high',
            rationale: 'Architecture must decide the different re-raised boundary.',
            effect: { kind: 'none' },
            escalation: { owner: 'architecture' },
          },
        ],
        consistency: {
          verdict: 'blocked',
          sourceIds: [customSourceId],
          caseRefs: ['architecture-stop'],
          rationale: 'Architecture must decide.',
        },
      },
    });
    const cases = (await run.readJson('.pipeline/remediation-cases.json')) as { cases: (typeof resolvedR)[] };
    const stop = cases.cases.find((record) => record.id !== 'case-R')!;

    expect(stop).toMatchObject({
      disposition: 'escalate',
      resolution: 'open',
      sources: [{ sourceId: customSourceId }],
    });
    expect(stop.id).not.toBe('case-R');
    expect(JSON.stringify(cases.cases.find((record) => record.id === 'case-R'))).toBe(JSON.stringify(resolvedR));
  });

  it('carries a remaining infrastructure fault into the admitted-repair kickback and BUILD hint', async () => {
    const run = await fixture({ reportUncoveredInfrastructure: true });

    expect(run.kickbacks).toEqual([{ from: 'build_review', to: 'build' }]);
    expect(run.kickbackEvidence[0]).toContain('review infrastructure faults remain uncovered');
    const clean = await fixture();
    expect(clean.kickbackEvidence[0]).not.toContain('review infrastructure faults remain uncovered');
  });

  it.each([
    [
      'charge throws',
      async () => {
        throw new Error('ledger unavailable');
      },
    ],
    [
      'per-gate cap is exhausted',
      async () => ({
        status: 'charged' as const,
        exhausted: true,
        cumulativeExhausted: false,
        entry: { count: 3, cumulative: 3 },
      }),
    ],
    [
      'cumulative cap is exhausted',
      async () => ({
        status: 'charged' as const,
        exhausted: false,
        cumulativeExhausted: true,
        entry: { count: 3, cumulative: 6 },
      }),
    ],
  ])('halts needs-human without dispatching BUILD when %s', async (_name, chargeEffect) => {
    const charge = vi.fn(chargeEffect);
    const run = await fixture({ chargeEffect: charge as never });

    expect({ dispatched: run.dispatched, charges: charge.mock.calls.length }).toEqual({
      dispatched: ['build_review', 'remediate'],
      charges: 1,
    });
    expect(await run.haltMarker()).toContain('build_review adjudication halted:');
  });

  it('does not convert an action failure accepted during failure delivery into a needs-human HALT', async () => {
    let accepted = false;
    const charge = vi.fn(async () => ({ status: 'unreadable' as const, reason: 'ledger unavailable' }));
    const run = await fixture({
      chargeEffect: charge as never,
      acceptedFindingIds: () => (accepted ? [FINDING_ID] : []),
      onLifecycleEvent: (event) => {
        if (event.type === 'remediation_adjudication_failed') accepted = true;
      },
    });

    expect(run.dispatched).toEqual(['build_review', 'remediate']);
    expect(run.kickbacks).toEqual([]);
    expect(charge).toHaveBeenCalledTimes(1);
    expect(await run.haltMarker()).toBe('');
    await expect(run.readJson('.pipeline/remediation-cases.json')).resolves.toMatchObject({
      cases: [
        expect.objectContaining({ resolution: 'resolved', effect: expect.objectContaining({ status: 'failed' }) }),
      ],
    });
    expect(
      run.lifecycle.filter(
        (event) =>
          event.type === 'remediation_adjudication_completed' || event.type === 'remediation_adjudication_failed',
      ),
    ).toHaveLength(1);
  });

  it('recovers the accepted work order and BUILD navigation point from disk alone after a restart', async () => {
    const first = await fixture();
    const order = (await first.readJson('.pipeline/build-review-work-order.json')) as {
      effectId: string;
      attemptedCaseIds?: string[];
    };
    const cases = await first.readJson('.pipeline/remediation-cases.json');

    // A genuinely fresh process: a new conductor, a new project root, no
    // `pendingRetryHints`, no memory of the lap that adjudicated the route.
    // Only the two durable artifacts travel, exactly as they would survive a
    // daemon restart.
    const restart = await fixture({
      startFrom: 'build',
      seedPipeline: async (root) => {
        await writeFile(join(root, '.pipeline/build-review-work-order.json'), JSON.stringify(order), 'utf8');
        await writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(cases), 'utf8');
      },
    });

    expect(restart.dispatched).toContain('build');
    expect(restart.retryReasons.get('build')).toContain(
      `Build-review remediation work order (effect: ${order.effectId})`,
    );
    expect(restart.retryReasons.get('build')).toContain('test/example.test.ts:8 — assert the rejection path');
    // The restarted process re-stamps the attempt against the same durable id.
    const restartedOrder = (await restart.readJson('.pipeline/build-review-work-order.json')) as {
      effectId: string;
      attemptedCaseIds?: string[];
    };
    expect(restartedOrder.effectId).toBe(order.effectId);
    expect(restartedOrder.attemptedCaseIds).toEqual(order.attemptedCaseIds);
  });

  // Covers: task:2, task:4
  it('dispatches BUILD for a build_review case the prior no-op build was not delivered', async () => {
    const first = await fixture();
    const seedPipeline = await seedRestartFromFirstRun(first, {
      workOrderCaseIds: ['c2'],
      deliveredCaseIds: ['c1'],
      treeHash: 'tree-review-cases',
    });
    const treeHash = 'tree-review-cases';
    const treeSpy = vi.spyOn(projectPrelude, 'currentTreeHash').mockResolvedValue(treeHash);

    try {
      const restarted = await fixture({
        startFrom: 'build',
        buildResult: { success: true },
        onBuildDispatch: async (root) => {
          await writeFile(
            join(root, '.pipeline/task-status.json'),
            JSON.stringify({
              tasks: [
                { id: '1', status: 'completed' },
                { id: '32', status: 'completed' },
              ],
            }),
            'utf8',
          );
          await seedCleanFeatureSimplifyRecord(root);
        },
        seedPipeline,
      });

      expect(restarted.dispatched.filter((step) => step === 'build')).toEqual(['build']);
      expect(await restarted.haltMarker()).toBe('');
      await expect(restarted.readJson('.pipeline/build-outcome.json')).resolves.toMatchObject({
        records: expect.arrayContaining([expect.objectContaining({ deliveredCaseIds: ['c2'] })]),
      });
    } finally {
      treeSpy.mockRestore();
    }
  });

  // Covers: task:2, task:4
  it('spends a refusal so clearing its HALT retries BUILD once before a fresh refusal', async () => {
    const first = await fixture();
    const seedPipeline = await seedRestartFromFirstRun(first, {
      workOrderCaseIds: ['c2'],
      deliveredCaseIds: ['c2'],
      tasksCompleted: true,
      treeHash: 'tree-same-review-case',
    });
    const treeHash = 'tree-same-review-case';
    const treeSpy = vi.spyOn(projectPrelude, 'currentTreeHash').mockResolvedValue(treeHash);

    try {
      const restarted = await fixture({
        startFrom: 'build',
        buildResult: { success: true },
        seedPipeline,
      });

      expect(restarted.dispatched).not.toContain('build');
      await expect(readFile(join(restarted.projectRoot, '.pipeline/HALT.class'), 'utf8')).resolves.toBe('needs-human');
      expect(await restarted.haltMarker()).toContain('build_review kickback-to-build refused');
      expect(await restarted.haltMarker()).toContain('Clearing this HALT retries BUILD once.');
      await expect(restarted.readJson('.pipeline/build-outcome.json')).resolves.toMatchObject({
        records: [expect.objectContaining({ refusalSpent: true })],
      });

      await rm(join(restarted.projectRoot, '.pipeline/HALT'), { force: true });
      await rm(join(restarted.projectRoot, '.pipeline/HALT.class'), { force: true });
      await restarted.rerun();

      expect(restarted.dispatched.filter((step) => step === 'build')).toEqual(['build']);
      expect(await restarted.haltMarker()).toBe('');
      const retriedOutcome = (await restarted.readJson('.pipeline/build-outcome.json')) as {
        records: Array<{ refusalSpent?: true }>;
      };
      expect(retriedOutcome.records.at(-1)).not.toHaveProperty('refusalSpent');

      const retryState = await restarted.state();
      await writeState(join(restarted.projectRoot, '.pipeline/state.json'), { ...retryState, build: 'pending' });
      await restarted.rerun();

      expect(restarted.dispatched.filter((step) => step === 'build')).toEqual(['build']);
      await expect(readFile(join(restarted.projectRoot, '.pipeline/HALT.class'), 'utf8')).resolves.toBe('needs-human');
    } finally {
      treeSpy.mockRestore();
    }
  });

  // Covers: task:4
  it('writes the refusal HALT when persisting its spent marker fails', async () => {
    const originalRename = vi.mocked(rename).getMockImplementation()!;
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (String(from).includes('.build-outcome.')) throw new Error('sidecar rename rejected');
      return originalRename(from, to);
    });

    try {
      const first = await fixture();
      const seedPipeline = await seedRestartFromFirstRun(first, {
        workOrderCaseIds: ['c2'],
        deliveredCaseIds: ['c2'],
        tasksCompleted: true,
        treeHash: 'tree-refusal-sidecar-write-failure',
      });
      const treeHash = 'tree-refusal-sidecar-write-failure';
      const treeSpy = vi.spyOn(projectPrelude, 'currentTreeHash').mockResolvedValue(treeHash);

      try {
        const restarted = await fixture({
          startFrom: 'build',
          seedPipeline,
        });

        expect(restarted.dispatched).not.toContain('build');
        await expect(readFile(join(restarted.projectRoot, '.pipeline/HALT.class'), 'utf8')).resolves.toBe(
          'needs-human',
        );
        expect(await restarted.haltMarker()).toContain('build_review kickback-to-build refused');
      } finally {
        treeSpy.mockRestore();
      }
    } finally {
      vi.mocked(rename).mockImplementation(originalRename);
    }
  });

  // Covers: task:2
  it('records delivered review cases when BUILD fails', async () => {
    const first = await fixture();
    const seedPipeline = await seedRestartFromFirstRun(first, {
      workOrderCaseIds: ['c2'],
      treeHash: 'tree-failed-build-delivery',
      priorNoMovementRecord: false,
    });

    const restarted = await fixture({
      startFrom: 'build',
      buildResult: { success: false, output: 'failed build' },
      seedPipeline,
    });

    await expect(restarted.readJson('.pipeline/build-outcome.json')).resolves.toMatchObject({
      records: [expect.objectContaining({ terminalOutcome: 'failed', deliveredCaseIds: ['c2'] })],
    });
  });

  // Covers: task:3
  it('refuses a subset of cases already delivered to the prior no-op BUILD', async () => {
    const first = await fixture();
    const seedPipeline = await seedRestartFromFirstRun(first, {
      workOrderCaseIds: ['c1'],
      deliveredCaseIds: ['c1', 'c2'],
      treeHash: 'tree-review-subset',
    });
    const treeHash = 'tree-review-subset';
    const treeSpy = vi.spyOn(projectPrelude, 'currentTreeHash').mockResolvedValue(treeHash);

    try {
      const restarted = await fixture({
        startFrom: 'build',
        seedPipeline,
      });
      expect(restarted.dispatched).not.toContain('build');
      await expect(readFile(join(restarted.projectRoot, '.pipeline/HALT.class'), 'utf8')).resolves.toBe('needs-human');
    } finally {
      treeSpy.mockRestore();
    }
  });

  // Covers: task:3
  it('dispatches BUILD for a legacy no-op record when review work is now present', async () => {
    const first = await fixture();
    const seedPipeline = await seedRestartFromFirstRun(first, {
      workOrderCaseIds: ['c1'],
      treeHash: 'tree-legacy-review-case',
    });
    const treeHash = 'tree-legacy-review-case';
    const treeSpy = vi.spyOn(projectPrelude, 'currentTreeHash').mockResolvedValue(treeHash);
    let haltAtBuild: string | undefined;
    try {
      const restarted = await fixture({
        startFrom: 'build',
        onBuildDispatch: async (root) => {
          haltAtBuild = await readFile(join(root, '.pipeline/HALT'), 'utf8').catch(() => '');
        },
        seedPipeline,
      });
      expect(restarted.dispatched.filter((step) => step === 'build')).toEqual(['build']);
      expect(haltAtBuild).toBe('');
    } finally {
      treeSpy.mockRestore();
    }
  });

  // Covers: task:3
  it('advances after a clean build_review pass without writing a no-op HALT', async () => {
    const clean = await advanceR2AfterBuildReview({ adjudicated: false });

    expect(clean.starts).toEqual(['build_review', 'acceptance_specs']);
    expect(clean.haltAtNextDispatch).toBe('');
  });

  it('treats an all-resolved durable action order as absent on a fresh BUILD entry', async () => {
    const first = await fixture();
    const order = await first.readJson('.pipeline/build-review-work-order.json');
    const cases = (await first.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ resolution: string }>;
    };
    const restart = await fixture({
      startFrom: 'build',
      seedPipeline: async (root) => {
        await writeFile(join(root, '.pipeline/build-review-work-order.json'), JSON.stringify(order), 'utf8');
        await writeFile(
          join(root, '.pipeline/remediation-cases.json'),
          JSON.stringify({
            ...(cases as object),
            cases: cases.cases.map((record) => ({ ...record, resolution: 'resolved' })),
          }),
          'utf8',
        );
      },
    });

    expect(restart.dispatched).toEqual(['build']);
    expect(restart.retryReasons.get('build')).toBeUndefined();
  });

  it('halts before BUILD when a durable work order is malformed rather than falling back to a stale hint', async () => {
    const first = await fixture();
    const cases = await first.readJson('.pipeline/remediation-cases.json');
    const restart = await fixture({
      startFrom: 'build',
      seedPipeline: async (root) => {
        await writeFile(join(root, '.pipeline/build-review-work-order.json'), '{not json', 'utf8');
        await writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(cases), 'utf8');
      },
    });

    expect(restart.dispatched).not.toContain('build');
    expect(await restart.haltMarker()).toContain(
      'BUILD durable remediation recovery halted: work order malformed-json',
    );
  });

  it.each(['work order', 'case store'] as const)(
    'does not read a durable adjudication %s when adjudication is disabled',
    async (artifact) => {
      const first = await fixture();
      const order = await first.readJson('.pipeline/build-review-work-order.json');
      const cases = await first.readJson('.pipeline/remediation-cases.json');
      const disabled = await fixture({
        startFrom: 'build',
        buildPending: true,
        adjudicationEnabled: false,
        seedPipeline: async (root) => {
          await writeFile(
            join(root, '.pipeline/build-review-work-order.json'),
            artifact === 'work order' ? '{not json' : JSON.stringify(order),
            'utf8',
          );
          await writeFile(
            join(root, '.pipeline/remediation-cases.json'),
            artifact === 'case store' ? '{not json' : JSON.stringify(cases),
            'utf8',
          );
        },
      });

      // A malformed artifact is an observable read spy: the disabled route must
      // remain on the pre-feature BUILD path rather than parsing or stamping it.
      expect(disabled.dispatched).toEqual(['build']);
      expect(disabled.retryReasons.get('build')).toBeUndefined();
      expect(await disabled.haltMarker()).not.toContain('BUILD durable remediation recovery halted');
      for (const [relative, before] of disabled.artifactMtimes) {
        expect((await stat(join(disabled.projectRoot, relative))).mtimeMs).toBe(before);
      }
    },
  );

  it('halts before BUILD when a durable order names an effect the case store never recorded', async () => {
    const first = await fixture();
    const order = (await first.readJson('.pipeline/build-review-work-order.json')) as { effectId: string };
    const cases = await first.readJson('.pipeline/remediation-cases.json');

    // The order still names an OPEN action case of THIS feature, so openness
    // and feature identity both pass; only its stable effect is foreign. Under
    // a feature-only read that order reached BUILD prompt construction.
    const restart = await fixture({
      startFrom: 'build',
      seedPipeline: async (root) => {
        await writeFile(
          join(root, '.pipeline/build-review-work-order.json'),
          JSON.stringify({ ...order, effectId: 'effect-from-another-route' }),
          'utf8',
        );
        await writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(cases), 'utf8');
      },
    });

    expect(restart.dispatched).not.toContain('build');
    expect(restart.retryReasons.get('build')).toBeUndefined();
    expect(await restart.haltMarker()).toContain(
      'BUILD durable remediation recovery halted: work order foreign-effect',
    );
  });

  it('dispatches BUILD when the order primary case is resolved but a sibling case in the same order is open', async () => {
    const first = await fixture();
    const order = (await first.readJson('.pipeline/build-review-work-order.json')) as {
      effectId: string;
      cases: { caseId: string }[];
    };
    const cases = (await first.readJson('.pipeline/remediation-cases.json')) as {
      cases: { id: string; resolution: string; effect: { id: string } }[];
    };
    const primary = cases.cases.find((record) => record.effect.id === order.effectId)!;
    const primaryRow = order.cases.find((row) => row.caseId === primary.id)!;
    const siblingId = '0b6a1f5e-3c2d-4f7a-9e1b-5d8c7a6b4e21';
    const siblingEffectId = '7c3e9a2b-1d4f-4b6e-8a5c-2f9d0e1b3c47';

    // One order covers two cases; its effectId names only the primary route.
    // The primary resolves first while the sibling stays open, as in the
    // 2026-11-22 incident (#3740): the order is still this feature's route.
    const restart = await fixture({
      startFrom: 'build',
      seedPipeline: async (root) => {
        await writeFile(
          join(root, '.pipeline/build-review-work-order.json'),
          JSON.stringify({ ...order, cases: [...order.cases, { ...primaryRow, caseId: siblingId }] }),
          'utf8',
        );
        await writeFile(
          join(root, '.pipeline/remediation-cases.json'),
          JSON.stringify({
            ...cases,
            cases: [
              ...cases.cases.map((record) => (record === primary ? { ...record, resolution: 'resolved' } : record)),
              { ...primary, id: siblingId, effect: { ...primary.effect, id: siblingEffectId } },
            ],
          }),
          'utf8',
        );
      },
    });

    expect(await restart.haltMarker()).not.toContain('BUILD durable remediation recovery halted');
    expect(restart.dispatched).toContain('build');
    expect(restart.retryReasons.get('build')).toContain(
      `Build-review remediation work order (effect: ${order.effectId})`,
    );
  });

  it('files a deferred case through the production tracker and intake dependencies', async () => {
    const run = await fixture({ judgement: deferralJudgement() });

    // The real Conductor composition supplies authorized-feature creation to
    // fileIntakeIssue. The transaction returns #77, then both labels target
    // only that returned identity — no coordinator-local filing fake is used.
    expect(
      run.ghCalls.some(
        (args) => args[0] === 'issue' && args[1] === 'list' && args.includes('--state') && args.includes('all'),
      ),
    ).toBe(true);
    expect(run.ghCalls.some((args) => args[0] === 'issue' && args[1] === 'create')).toBe(true);
    expect(run.ghCalls.filter((args) => args.some((arg) => arg === 'repos/acme/conductor/issues/77/labels'))).toEqual([
      expect.arrayContaining(['labels[]=priority: low']),
      expect.arrayContaining(['labels[]=size: M']),
    ]);
    const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ effect: { status: string; issueUrl?: string } }>;
    };
    expect(cases.cases[0]!.effect).toMatchObject({
      status: 'applied',
      issueUrl: 'https://github.com/acme/conductor/issues/77',
    });
    // A finalized non-action outcome performs no BUILD navigation.
    expect(run.dispatched).not.toContain('build');
    expect(run.kickbacks).toEqual([]);
  });

  it('records an unfiled deferral without filing or halting when issue filing is not enabled (default)', async () => {
    const run = await fixture({
      judgement: deferralJudgement(),
      fileDeferredFindingIssues: 'unset',
      featureCreationAuthorized: false,
      persistEvents: true,
    });

    // Default-off: no tracker lookup and no create, even without authority.
    expect(run.ghCalls.some((args) => args[0] === 'issue')).toBe(false);
    const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ effect: Record<string, unknown> }>;
    };
    expect(cases.cases[0]!.effect).toEqual({
      id: expect.any(String),
      kind: 'deferral',
      status: 'applied',
      filing: 'unfiled',
      title: 'Deferred build-review finding',
    });
    expect(await run.events()).toContainEqual(
      expect.objectContaining({ type: 'remediation_effect_applied', effectKind: 'deferral', filing: 'unfiled' }),
    );
    expect((await run.events()).some((event) => event.type === 'remediation_effect_failed')).toBe(false);
    expect(await run.haltMarker()).toBe('');
    expect(run.dispatched).not.toContain('build');
  });

  it('files the deferred issue when issue filing is explicitly enabled', async () => {
    const run = await fixture({ judgement: deferralJudgement(), fileDeferredFindingIssues: true, persistEvents: true });

    expect(run.ghCalls.some((args) => args[0] === 'issue' && args[1] === 'create')).toBe(true);
    const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ effect: Record<string, unknown> }>;
    };
    expect(cases.cases[0]!.effect).toMatchObject({
      status: 'applied',
      issueUrl: 'https://github.com/acme/conductor/issues/77',
    });
    expect(cases.cases[0]!.effect).not.toHaveProperty('filing');
    expect(await run.events()).toContainEqual(
      expect.objectContaining({ type: 'remediation_effect_applied', effectKind: 'deferral', filing: 'filed' }),
    );
  });

  it('fails the deferral loudly when filing is enabled but current feature provenance cannot authorize creation', async () => {
    const run = await fixture({
      judgement: deferralJudgement(),
      fileDeferredFindingIssues: true,
      featureCreationAuthorized: false,
      persistEvents: true,
    });

    expect(run.ghCalls.some((args) => args[0] === 'issue' && args[1] === 'create')).toBe(false);
    // #3265: the deferral must not strand at `reserved`; it fails durably and
    // the HALT names why it could not be filed.
    const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ effect: { kind: string; status: string; diagnostic?: string } }>;
    };
    expect(cases.cases[0]!.effect).toMatchObject({
      kind: 'deferral',
      status: 'failed',
      diagnostic: expect.stringContaining('GitHub issue-creation authority is unavailable'),
    });
    expect(await run.events()).toContainEqual(
      expect.objectContaining({ type: 'remediation_effect_failed', effectKind: 'deferral' }),
    );
    const halt = await run.haltMarker();
    expect(halt).toContain('GitHub issue-creation authority is unavailable');
    expect(halt).not.toContain('remediation effect is not finalized');
  });

  it('runs settled adjudication through the clean-PASS completion tail', async () => {
    const covered = await fixture({ infrastructure: 'covered', persistEvents: true });

    // Done-when 6: covered infrastructure is not uncovered infrastructure. With
    // no unresolved content source the lap settles; it never fabricates PASS
    // from an uncovered fault, which the next case proves.
    expect(covered.dispatched).not.toContain('build');
    expect(await covered.haltMarker()).toBe('');
    expect(covered.remediateDispatches()).toBe(0);
    expect(await covered.events()).toContainEqual(
      expect.objectContaining({
        type: 'step_completed',
        step: 'build_review',
        status: 'done',
      }),
    );
  });

  // Covers: task:2
  it('closes an ordinary child region after adjudication settlement before entering a whole-feature gate', async () => {
    const first = {
      child: parseChildId(1)!,
      position: parseChildId(1)!,
      isLeaf: false,
      branch: 'feat/c1/adjudicated-feature',
    };
    const second = {
      child: parseChildId(2)!,
      position: parseChildId(2)!,
      isLeaf: true,
      branch: 'feat/daemon-adjudicated-feature',
    };
    const advance = vi.fn(async () => ({ kind: 'completed' as const }));
    let calls = 0;
    const run = await fixture({
      stacked: true,
      infrastructure: 'covered',
      buildReviewChild: first.child,
      seedPipeline: async (root) => {
        await mkdir(join(root, '.pipeline', 'children', '1'), { recursive: true });
        await writeState(join(root, '.pipeline', 'children', '1', 'conduct-state.json'), {
          feature_desc: 'adjudicated-feature',
          acceptance_specs: 'done',
          build: 'done',
          test_suite: 'done',
          build_review: 'pending',
        } as never);
      },
      childRegionLifecycle: {
        resolveActiveChild: async () => {
          calls += 1;
          return calls < 3 ? { kind: 'active' as const, ...first } : { kind: 'active' as const, ...second };
        },
        enterChildRegion: async () => ({ kind: 'completed' as const }),
        advanceChildRegion: advance,
      },
    });

    expect(advance).toHaveBeenCalledWith(run.projectRoot, 'adjudicated-feature', first, expect.anything());
    expect(run.dispatched).toContain('acceptance_specs');
    expect(run.dispatched).not.toContain('manual_test');
  });

  // Covers: task:2
  it('keeps the routed r2 durable handoff identical after clean PASS and adjudication settlement', async () => {
    // Each run builds its own repository, so ref SHAs and outbox ids differ;
    // parity is the host states, marker host, cursor, and dispatched steps.
    const handoff = ({
      route: _route,
      marker: _marker,
      halt: _halt,
      ...rest
    }: Awaited<ReturnType<typeof advanceR2AfterBuildReview>>) => rest;
    const [afterCleanPass, afterAdjudicationSettlement] = (
      await Promise.all([
        advanceR2AfterBuildReview({ adjudicated: false }),
        advanceR2AfterBuildReview({ adjudicated: true }),
      ])
    ).map(handoff);

    expect(afterCleanPass.r1Host).toBe('restacked');
    expect(afterAdjudicationSettlement.r1Host).toBe('restacked');
    expect(afterCleanPass.markerHost).toBe(2);
    expect(afterAdjudicationSettlement.markerHost).toBe(2);
    expect(afterAdjudicationSettlement).toEqual(afterCleanPass);
    expect(afterCleanPass.next).toEqual({ kind: 'active' });
    expect(afterCleanPass.starts).toEqual(['build_review', 'acceptance_specs']);
    expect(
      afterCleanPass.starts.filter((step) =>
        ['manual_test', 'prd_audit', 'architecture_review_as_built'].includes(step),
      ),
    ).toEqual([]);
  });

  // Covers: task:3
  it('keeps the routed-exit refusal HALT and repair marker after adjudication settlement', async () => {
    const run = await advanceR2AfterBuildReview({
      adjudicated: true,
      routedExit: async (input) => {
        await writeFile(join(input.worktree, '.pipeline', 'HALT'), 'routed exit host 1: restack rolled back\n', 'utf8');
        return { kind: 'halted', detail: 'routed exit host 1: restack rolled back' };
      },
    });

    expect(run.halt).toContain('routed exit host 1: restack rolled back');
    expect(run.r1Host).toBe('repairing');
    expect(run.markerHost).toBe(1);
    expect(
      run.starts.filter((step) => ['manual_test', 'prd_audit', 'architecture_review_as_built'].includes(step)),
    ).toEqual([]);
  });

  // Covers: task:3
  it('halts an ordinary child region-exit refusal after adjudication settlement', async () => {
    const first = {
      child: parseChildId(1)!,
      position: parseChildId(1)!,
      isLeaf: false,
      branch: 'feat/c1/adjudicated-feature',
    };
    const run = await fixture({
      stacked: true,
      infrastructure: 'covered',
      buildReviewChild: first.child,
      seedPipeline: async (root) => {
        await mkdir(join(root, '.pipeline', 'children', '1'), { recursive: true });
        await writeState(join(root, '.pipeline', 'children', '1', 'conduct-state.json'), {
          feature_desc: 'adjudicated-feature',
          acceptance_specs: 'done',
          build: 'done',
          test_suite: 'done',
          build_review: 'pending',
        });
      },
      childRegionLifecycle: {
        resolveActiveChild: async () => ({ kind: 'active' as const, ...first }),
        enterChildRegion: async () => ({ kind: 'completed' as const }),
        advanceChildRegion: async () => ({ kind: 'refused' as const, reason: 'closure CAS lost' }),
      },
    });

    expect(await run.haltMarker()).toContain('child 1 region exit refused: closure CAS lost');
    expect(
      run.stepStarts.filter(
        (event) =>
          event.type === 'step_started' &&
          ['manual_test', 'prd_audit', 'architecture_review_as_built'].includes(event.step),
      ),
    ).toEqual([]);
  });

  // Covers: task:3
  it.each([
    ['an N=1 feature', 'n1'],
    ['the leaf of a stack without route refs', 'no-routes'],
    ['the leaf of a stack with only closed route refs', 'closed-routes'],
  ] as const)(
    'marks build_review satisfied and advances %s after adjudication settlement',
    async (_label, topology) => {
      const run = await settledLeafReachesWholeFeature(topology);

      expect(run.starts).toContain('manual_test');
      expect(run.gateAtWholeFeature).toMatchObject({ satisfied: true });
      expect(run.refsAtWholeFeature).toEqual(run.refsBefore);
    },
  );

  // Covers: task:2
  it('halts an adjudication settlement that cannot durably settle before either child exit path', async () => {
    const run = await fixture({
      infrastructure: 'covered',
      cleanPassSettlement: { kind: 'invalid', reason: 'case store malformed-state' },
    });

    expect(await run.haltMarker()).toContain(
      'build_review clean-PASS durable settlement halted: case store malformed-state',
    );
    await expect(readFile(join(run.projectRoot, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('needs-human');
    expect(run.dispatched).not.toContain('manual_test');
    expect(
      run.stepStarts.filter(
        (event) =>
          event.type === 'step_started' &&
          ['manual_test', 'prd_audit', 'architecture_review_as_built'].includes(event.step),
      ),
    ).toEqual([]);
  });

  // Covers: task:2, task:3
  it('halts an effective-PASS settlement before requesting a routed exit or advancing a child region', async () => {
    const first = {
      child: parseChildId(1)!,
      position: parseChildId(1)!,
      isLeaf: false,
      branch: 'feat/c1/adjudicated-feature',
    };
    const requestRoutedExit = vi.fn();
    const advanceChildRegion = vi.fn(async () => ({ kind: 'completed' as const }));
    const run = await fixture({
      stacked: true,
      advisory: true,
      buildReviewChild: first.child,
      cleanPassSettlement: { kind: 'invalid', reason: 'case store malformed-state' },
      seedPipeline: async (root) => {
        await mkdir(join(root, '.pipeline', 'children', '1'), { recursive: true });
        await writeState(join(root, '.pipeline', 'children', '1', 'conduct-state.json'), {
          feature_desc: 'adjudicated-feature',
          acceptance_specs: 'done',
          build: 'done',
          test_suite: 'done',
          build_review: 'pending',
        } as never);
      },
      childRegionLifecycle: {
        resolveActiveChild: async () => ({ kind: 'active' as const, ...first }),
        enterChildRegion: async () => ({ kind: 'completed' as const }),
        requestRoutedExit: requestRoutedExit as never,
        advanceChildRegion,
      },
    });

    expect(await run.haltMarker()).toContain(
      'build_review clean-PASS durable settlement halted: case store malformed-state',
    );
    expect(requestRoutedExit).not.toHaveBeenCalled();
    expect(advanceChildRegion).not.toHaveBeenCalled();
  });

  // Covers: S9.5, task:rem-prd-audit-rem-prd-audit-R17d
  it.each(['failed', 'reserved'] as const)(
    'does not retire an absent %s action case on a reduced-coverage lap',
    async (status) => {
      const caseId = `case-covered-${status}`;
      const run = await fixture({
        infrastructure: 'covered',
        seedPipeline: async (root) => {
          await writeFile(
            join(root, '.pipeline', 'remediation-cases.json'),
            JSON.stringify({
              version: 'v3',
              feature: { version: 'v1', repository: root, feature: 'adjudicated-feature' },
              cases: [
                {
                  id: caseId,
                  domain: 'build_review',
                  disposition: 'act',
                  priority: 'high',
                  confidence: 'high',
                  rationale: 'The prior action was not completed.',
                  resolution: 'open',
                  sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' }],
                  effect:
                    status === 'failed'
                      ? { id: `effect-covered-${status}`, kind: 'action', status, diagnostic: 'prior effect failed' }
                      : { id: `effect-covered-${status}`, kind: 'action', status },
                },
              ],
              prdWideningCases: [],
              suppressions: [],
              outbox: [],
            }),
            'utf8',
          );
        },
      });

      const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
        cases: Array<{ id: string; resolution: string; effect: { status: string } }>;
      };
      expect(cases.cases.find((record) => record.id === caseId)).toMatchObject({
        resolution: 'open',
        effect: { status },
      });
      expect(
        run.lifecycle.filter((event) => event.type === 'remediation_case_reconciled' && event.caseId === caseId),
      ).toEqual([]);
    },
  );

  // Covers: task:rem-prd-audit-rem-prd-audit-R17f
  it('retires an absent failed action after an earlier reduced-coverage decision and publishes clean PASS', async () => {
    const caseId = 'case-earlier-covered';
    const run = await fixture({
      rawVerdict: 'PASS',
      seedPipeline: async (root) => {
        const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
        const store = new RemediationCaseStore(root, feature);
        const seeded = await store.mutate(async (state) => ({
          value: undefined,
          nextState: {
            ...state,
            cases: [
              {
                id: caseId,
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'A prior action failed.',
                resolution: 'open',
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' }],
                effect: {
                  id: 'effect-earlier-covered',
                  kind: 'action',
                  status: 'failed',
                  diagnostic: 'prior effect failed',
                },
              },
            ],
          },
        }));
        if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
        const reduced = await new BuildReviewDispositionStore(root).appendReducedCoverageIfCurrent(
          {
            feature,
            rubric: 'testQuality',
            reason: 'provider-error',
            rationale: 'Prior lap provider outage.',
            operator: 'operator',
          },
          async () => true,
        );
        if (!reduced.ok) throw new Error(reduced.message);
      },
    });

    expect(await run.haltMarker()).toBe('');
    expect((await run.state()).build_review).toBe('done');
    expect(await run.readJson('.pipeline/remediation-cases.json')).toMatchObject({
      cases: [expect.objectContaining({ id: caseId, resolution: 'resolved' })],
    });
    expect(
      run.lifecycle.filter((event) => event.type === 'remediation_case_reconciled' && event.caseId === caseId),
    ).toEqual([expect.objectContaining({ resolution: 'resolved', eventId: expect.any(String) })]);
  });

  // Covers: task:11
  it('keeps a scope-empty rubric source live during clean-PASS settlement', async () => {
    const caseId = 'case-scope-empty';
    const run = await fixture({
      rawVerdict: 'PASS',
      scopeEmpty: true,
      seedPipeline: async (root) => {
        const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
        const store = new RemediationCaseStore(root, feature);
        const seeded = await store.mutate(async (state) => ({
          value: undefined,
          nextState: {
            ...state,
            cases: [
              {
                id: caseId,
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'The source was not judged in this lap.',
                resolution: 'open',
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' }],
                effect: {
                  id: 'effect-scope-empty',
                  kind: 'action',
                  status: 'failed',
                  diagnostic: 'prior effect failed',
                },
              },
            ],
          },
        }));
        if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
      },
    });

    expect(await run.readJson('.pipeline/remediation-cases.json')).toMatchObject({
      cases: [expect.objectContaining({ id: caseId, resolution: 'open' })],
    });
  });

  // Covers: task:rem-as-built-rem-as-built-R17g
  it('keeps absent failed and reserved action cases open for a current custom infrastructure failure', async () => {
    const run = await fixture({
      custom: true,
      customInfrastructure: true,
      seedPipeline: async (root) => {
        const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
        const store = new RemediationCaseStore(root, feature);
        const seeded = await store.mutate(async (state) => ({
          value: undefined,
          nextState: {
            ...state,
            cases: (['failed', 'reserved'] as const).map((status, index) => ({
              id: `case-custom-${status}`,
              domain: 'build_review' as const,
              disposition: 'act' as const,
              priority: 'high' as const,
              confidence: 'high' as const,
              rationale: 'The absent action remains open while review infrastructure is faulty.',
              resolution: 'open' as const,
              sources: [
                {
                  sourceId: index === 0 ? SOURCE_ID : RE_RAISED_SOURCE_ID,
                  outcome: 'acted' as const,
                  recordedAt: '2026-10-20T00:00:00.000Z',
                },
              ],
              effect:
                status === 'failed'
                  ? {
                      id: `effect-custom-${status}`,
                      kind: 'action' as const,
                      status,
                      diagnostic: 'prior effect failed',
                    }
                  : { id: `effect-custom-${status}`, kind: 'action' as const, status },
            })),
          },
        }));
        if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
      },
    });

    const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ id: string; resolution: string; effect: { status: string } }>;
    };
    expect(cases.cases.find((record) => record.id === 'case-custom-failed')).toMatchObject({
      resolution: 'open',
      effect: { status: 'failed' },
    });
    expect(cases.cases.find((record) => record.id === 'case-custom-reserved')).toMatchObject({
      resolution: 'open',
      effect: { status: 'reserved' },
    });
    expect(run.lifecycle.filter((event) => event.type === 'remediation_case_reconciled')).toEqual([]);
  });

  // Covers: task:5
  it('keeps an uncovered infrastructure branch in the mechanical lane without a semantic kickback', async () => {
    const uncovered = await fixture({ infrastructure: 'uncovered' });

    expect(uncovered.dispatched).not.toContain('build');
    expect(uncovered.kickbacks).toEqual([]);
    expect(uncovered.gateVerdicts.filter((event) => event.step === 'build_review' && !event.satisfied)).toEqual([]);
    expect(uncovered.remediateDispatches()).toBe(0);
    // An uncovered fault is not PASS: it exhausts the bounded mechanical
    // allowance, preserves the source diagnostic, and then writes the
    // conductor HALT marker. These are the durable outputs of the production
    // mechanical lane, rather than merely the absence of a semantic route.
    const ledger = (await uncovered.readJson('.pipeline/kickback-ledger.json')) as {
      gates: {
        build_review?: {
          count?: number;
          mechanicalFaults?: number;
          lastMechanicalFault?: { rubric: string; reason: string; detail: string; lapId: string };
        };
      };
    };
    expect(ledger.gates.build_review?.count ?? 0).toBe(0);
    expect(ledger.gates.build_review?.mechanicalFaults).toBe(3);
    expect(ledger.gates.build_review?.lastMechanicalFault).toEqual({
      rubric: 'testQuality',
      reason: 'provider-error',
      detail: 'provider unavailable',
      lapId: LAP_ID,
    });
    expect(await uncovered.haltMarker()).toContain('build_review adjudication halted');
    expect(await uncovered.haltMarker()).not.toContain('scope-incomplete testQuality');
  });

  it.each([
    ['malformed ledger', 'not valid json {', "kickback ledger gate 'build_review' is unreadable"],
    [
      'version-incompatible ledger',
      JSON.stringify({ version: 2, gates: {} }),
      "kickback ledger gate 'build_review' is unreadable",
    ],
  ])('halts before adjudication when the mechanical ledger is %s', async (_name, rawLedger, reason) => {
    const charge = vi.fn(async () => ({
      status: 'charged' as const,
      exhausted: false,
      cumulativeExhausted: false,
      entry: { count: 1, cumulative: 1 },
    }));
    const run = await fixture({
      infrastructure: 'uncovered',
      chargeEffect: charge as never,
      seedPipeline: async (root) => {
        await writeFile(join(root, '.pipeline/kickback-ledger.json'), rawLedger, 'utf8');
      },
    });

    expect(await run.haltMarker()).toContain(reason);
    expect(run.remediateDispatches()).toBe(0);
    expect(run.dispatched).not.toContain('build');
    expect(charge).not.toHaveBeenCalled();
    await expect(readFile(join(run.projectRoot, '.pipeline/kickback-ledger.json'), 'utf8')).resolves.toBe(rawLedger);
  });
  it('does not leak a settled work order into a later unrelated BUILD dispatch', async () => {
    const first = await fixture();
    const order = await first.readJson('.pipeline/build-review-work-order.json');
    const settled = (await first.readJson('.pipeline/remediation-cases.json')) as {
      version: string;
      feature: unknown;
      cases: Array<Record<string, unknown>>;
    };

    // BUILD repaired the case and the next lap resolved it. The order artifact
    // is still on disk and still parses — it must not keep re-entering BUILD
    // prompts, and it must not be re-stamped as attempted again.
    const resolved = { ...settled, cases: settled.cases.map((record) => ({ ...record, resolution: 'resolved' })) };
    const later = await fixture({
      startFrom: 'build',
      seedPipeline: async (root) => {
        await writeFile(join(root, '.pipeline/build-review-work-order.json'), JSON.stringify(order), 'utf8');
        await writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(resolved), 'utf8');
      },
    });

    expect(later.dispatched).toContain('build');
    expect(later.retryReasons.get('build')).toBeUndefined();
  });
  it('settles a prior attempted action case when a later lap passes cleanly', async () => {
    const first = await fixture();
    const order = await first.readJson('.pipeline/build-review-work-order.json');
    const attempted = (await first.readJson('.pipeline/remediation-cases.json')) as {
      version: string;
      feature: unknown;
      cases: Array<Record<string, unknown>>;
    };
    expect(attempted.cases.map((record) => record.resolution)).toEqual(['open']);

    // The adjudication coordinator runs only on a raw FAIL, so before this a
    // clean lap left the repaired case open with its applied effect — and every
    // later BUILD entry, for any gate, read its stale order back.
    const later = await fixture({
      rawVerdict: 'PASS',
      seedPipeline: async (root) => {
        await writeFile(join(root, '.pipeline/build-review-work-order.json'), JSON.stringify(order), 'utf8');
        await writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(attempted), 'utf8');
      },
    });

    expect(later.remediateDispatches()).toBe(0);
    const settled = (await later.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ id: string; resolution: string }>;
    };
    expect(settled.cases.map((record) => record.resolution)).toEqual(['resolved']);
    expect(later.lifecycle).toContainEqual(
      expect.objectContaining({
        type: 'remediation_case_reconciled',
        caseId: settled.cases[0]!.id,
        resolution: 'resolved',
      }),
    );
  });

  // Covers: task:12, task:rem-as-built-r12-1
  it.each([
    ['mechanically healthy', false, 'resolved'],
    ['an infrastructure-failure lap', true, 'open'],
  ] as const)(
    'settles an absent prior action on an attended built-in-only advisory PASS only when %s',
    async (_label, advisoryInfrastructure, expectedResolution) => {
      const caseId = `case-advisory-${advisoryInfrastructure ? 'infra' : 'healthy'}`;
      const run = await fixture({
        attended: true,
        advisory: true,
        advisoryInfrastructure,
        seedPipeline: async (root) => {
          const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
          const store = new RemediationCaseStore(root, feature);
          const seeded = await store.mutate(async (state) => ({
            value: undefined,
            nextState: {
              ...state,
              cases: [
                {
                  id: caseId,
                  domain: 'build_review',
                  disposition: 'act',
                  priority: 'high',
                  confidence: 'high',
                  rationale: 'The earlier action is absent from this advisory-only lap.',
                  resolution: 'open',
                  sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' }],
                  effect: {
                    id: `effect-${caseId}`,
                    kind: 'action',
                    status: 'failed',
                    diagnostic: 'previous effect failed',
                  },
                },
              ],
            },
          }));
          if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
        },
      });

      const settled = (await run.readJson('.pipeline/remediation-cases.json')) as {
        cases: Array<{ id: string; resolution: string; effect: { status: string } }>;
      };
      expect(settled.cases.find((record) => record.id === caseId)).toMatchObject({
        resolution: expectedResolution,
        effect: { status: 'failed' },
      });
      expect(
        run.lifecycle.filter((event) => event.type === 'remediation_case_reconciled' && event.caseId === caseId),
      ).toHaveLength(expectedResolution === 'resolved' ? 1 : 0);
    },
  );

  // Covers: task:rem-as-built-rem-as-built-r12-2
  it.each([
    ['accepted', { acceptedFindingIds: () => ['unrelated-accepted'] }, false, 'resolved'],
    ['suppressed', { suppressedFindingIds: ['unrelated-suppressed'] }, false, 'resolved'],
    ['settled', { settledFindingIds: ['unrelated-settled'] }, false, 'resolved'],
    ['accepted on an infrastructure-failure lap', { acceptedFindingIds: () => ['unrelated-accepted'] }, true, 'open'],
  ] as const)(
    'retires an absent advisory action despite an unrelated %s peer only when mechanically healthy',
    async (_peer, peer, advisoryInfrastructure, expectedResolution) => {
      const caseId = `case-advisory-unrelated-${_peer.replaceAll(' ', '-')}`;
      const run = await fixture({
        attended: true,
        advisory: true,
        advisoryInfrastructure,
        ...peer,
        seedPipeline: async (root) => {
          const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
          const store = new RemediationCaseStore(root, feature);
          const seeded = await store.mutate(async (state) => ({
            value: undefined,
            nextState: {
              ...state,
              cases: [
                {
                  id: caseId,
                  domain: 'build_review',
                  disposition: 'act',
                  priority: 'high',
                  confidence: 'high',
                  rationale: 'The earlier action is absent from this advisory-only lap.',
                  resolution: 'open',
                  sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' }],
                  effect: {
                    id: `effect-${caseId}`,
                    kind: 'action',
                    status: 'failed',
                    diagnostic: 'previous effect failed',
                  },
                },
              ],
            },
          }));
          if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
        },
      });

      const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
        cases: Array<{ id: string; resolution: string }>;
      };
      expect(cases.cases.find((record) => record.id === caseId)?.resolution).toBe(expectedResolution);
    },
  );

  it('keeps a clean PASS terminal when there is no durable case store', async () => {
    const run = await fixture({ rawVerdict: 'PASS' });

    expect(await run.haltMarker()).toBe('');
    expect((await run.state()).build_review).toBe('done');
  });

  it('settles an open non-action case without an order before terminal PASS', async () => {
    const first = await fixture({ judgement: deferralJudgement() });
    const cases = await first.readJson('.pipeline/remediation-cases.json');
    const run = await fixture({
      rawVerdict: 'PASS',
      seedPipeline: async (root) =>
        writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(cases), 'utf8'),
    });

    expect(await run.haltMarker()).toBe('');
    expect((await run.state()).build_review).toBe('done');
    const settled = (await run.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ id: string; resolution: string }>;
    };
    expect(settled.cases).toEqual([expect.objectContaining({ resolution: 'resolved' })]);
    expect(run.lifecycle).toContainEqual(
      expect.objectContaining({
        type: 'remediation_case_reconciled',
        caseId: settled.cases[0]!.id,
        resolution: 'resolved',
      }),
    );
  });

  it.each(['reserved', 'applied', 'failed'] as const)(
    'settles eligible clean-PASS action state and halts only the applied missing-order obligation (%s)',
    async (status) => {
      const first = await fixture();
      const cases = (await first.readJson('.pipeline/remediation-cases.json')) as {
        cases: Array<{
          id: string;
          effect: { id: string; kind: string; status: string; workOrderId?: string; diagnostic?: string };
        }>;
      };
      const seeded = {
        ...cases,
        cases: cases.cases.map((record) => ({
          ...record,
          effect: {
            ...record.effect,
            status,
            ...(status === 'reserved' || status === 'failed' ? { workOrderId: undefined } : {}),
            ...(status === 'failed' ? { diagnostic: 'previous effect failure' } : {}),
          },
        })),
      };
      const caseId = seeded.cases[0]!.id;
      const run = await fixture({
        rawVerdict: 'PASS',
        seedPipeline: async (root) =>
          writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(seeded), 'utf8'),
      });

      if (status === 'applied') {
        expect(await run.haltMarker()).toContain(
          `clean PASS cannot settle open action case ${caseId} (${status}); resolve with ai-conductor build-review resolve-case --feature adjudicated-feature --case ${caseId} --rationale "<why>"`,
        );
        expect((await run.state()).build_review).not.toBe('done');
      } else {
        expect(await run.haltMarker()).toBe('');
        expect((await run.state()).build_review).toBe('done');
        const settled = (await run.readJson('.pipeline/remediation-cases.json')) as {
          cases: Array<{ id: string; resolution: string; effect: { status: string; diagnostic?: string } }>;
        };
        expect(settled.cases).toEqual([
          expect.objectContaining({
            resolution: 'resolved',
            effect: expect.objectContaining({
              status: 'failed',
              diagnostic:
                status === 'reserved'
                  ? 'retired: every source operator-accepted or no longer raised'
                  : 'previous effect failure',
            }),
          }),
        ]);
        expect(
          run.lifecycle.filter((event) => event.type === 'remediation_case_reconciled' && event.caseId === caseId),
        ).toEqual([expect.objectContaining({ eventId: expect.any(String), resolution: 'resolved' })]);
      }
    },
  );

  // Covers: task:16, task:17, task:rem-as-built-R16a, task:rem-as-built-R17a
  it.each(['reserved', 'failed'] as const)(
    'settles an accepted missing-order %s action before testing obligations',
    async (status) => {
      const run = await fixture({
        rawVerdict: 'PASS',
        seedPipeline: async (root) => {
          const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
          const store = new RemediationCaseStore(root, feature);
          const seeded = await store.mutate(async (state) => ({
            value: undefined,
            nextState: {
              ...state,
              cases: [
                {
                  id: 'case-accepted',
                  domain: 'build_review',
                  disposition: 'act',
                  priority: 'high',
                  confidence: 'high',
                  rationale: 'The accepted finding has no remaining work order.',
                  resolution: 'open',
                  sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' }],
                  effect:
                    status === 'reserved'
                      ? { id: 'effect-accepted', kind: 'action', status }
                      : { id: 'effect-accepted', kind: 'action', status, diagnostic: 'previous effect failure' },
                },
              ],
            },
          }));
          if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
          const accepted = await new BuildReviewDispositionStore(root).append({
            feature,
            finding: canonicalizeBuildReviewFindingIdentity({
              rubric: 'testQuality',
              contractVersion: 'v3',
              concernKind: FINDING.concernKind,
              anchor: FINDING.anchor,
            })!,
            sourceLapId: LAP_ID,
            summary: 'Accepted current finding.',
            rationale: 'Operator accepts this risk.',
            operator: 'operator',
          });
          if (!accepted.ok) throw new Error(accepted.message);
        },
      });

      expect(await run.haltMarker()).toBe('');
      expect((await run.state()).build_review).toBe('done');
      const settled = (await run.readJson('.pipeline/remediation-cases.json')) as {
        cases: Array<{ id: string; resolution: string; effect: { status: string; diagnostic?: string } }>;
      };
      expect(settled).toMatchObject({
        cases: [
          expect.objectContaining({
            resolution: 'resolved',
            effect: expect.objectContaining({
              status: 'failed',
              diagnostic:
                status === 'reserved'
                  ? 'retired: every source operator-accepted or no longer raised'
                  : 'previous effect failure',
            }),
          }),
        ],
      });
      expect(
        run.lifecycle.filter(
          (event) => event.type === 'remediation_case_reconciled' && event.caseId === 'case-accepted',
        ),
      ).toEqual([expect.objectContaining({ eventId: expect.any(String), resolution: 'resolved' })]);
    },
  );

  // Covers: task:20, task:rem-prd-audit-rem-prd-audit-R20a
  it('carries a same-id re-raise of an operator-resolved action case before any new effect', async () => {
    const charge = vi.fn(async () => ({
      status: 'charged' as const,
      exhausted: false,
      cumulativeExhausted: false,
      entry: { count: 1, cumulative: 1 },
    }));
    const run = await fixture({
      persistEvents: true,
      chargeEffect: charge as never,
      judgement: {
        mode: 'case-v1',
        domain: 'build_review',
        sourceOutcomes: [{ sourceId: SOURCE_ID, outcome: 'acted', caseRef: 'operator-resolved-O' }],
        cases: [
          {
            caseRef: 'operator-resolved-O',
            existingCaseId: 'case-O',
            disposition: 'act',
            priority: 'high',
            confidence: 'high',
            rationale: 'The same finding was re-raised after operator resolution.',
            effect: { kind: 'action', route: 'build', tasks: [{ title: 'This carry must not create a work order.' }] },
          },
        ],
      },
      seedPipeline: async (root) => {
        const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
        const store = new RemediationCaseStore(root, feature);
        const seeded = await store.mutate(async (state) => ({
          value: undefined,
          nextState: {
            ...state,
            cases: [
              {
                id: 'case-O',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'The original repair failed and needs an operator decision.',
                resolution: 'open',
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' }],
                effect: { id: 'effect-O', kind: 'action', status: 'failed', diagnostic: 'original attempt failed' },
              },
            ],
          },
        }));
        if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
        const resolved = await store.resolveByOperator({
          caseId: 'case-O',
          operator: 'operator',
          rationale: 'The operator accepts this known risk.',
          resolvedAt: '2026-10-21T00:00:00.000Z',
        });
        if (!resolved.ok || resolved.value.kind !== 'resolved') throw new Error('operator resolution seed failed');
      },
    });

    expect(await run.haltMarker()).toBe('');
    expect(run.dispatched).not.toContain('build');
    expect(charge).not.toHaveBeenCalled();
    await expect(
      readFile(join(run.projectRoot, '.pipeline/build-review-work-order.json'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await run.readJson('.pipeline/remediation-cases.json')).toMatchObject({
      cases: [
        expect.objectContaining({
          id: 'case-O',
          resolution: 'resolved',
          operatorResolution: expect.any(Object),
          sources: [expect.objectContaining({ sourceId: SOURCE_ID, outcome: 'carried' })],
        }),
      ],
    });
    const caseEvents = run.lifecycle.filter(
      (event) =>
        event.type === 'remediation_case_operator_resolved' || event.type === 'build_review_acceptance_carried',
    );
    expect(caseEvents.map((event) => event.type)).toEqual([
      'remediation_case_operator_resolved',
      'build_review_acceptance_carried',
    ]);
    expect(caseEvents.filter((event) => event.type === 'remediation_case_operator_resolved')).toHaveLength(1);
    expect(caseEvents.filter((event) => event.type === 'build_review_acceptance_carried')).toHaveLength(1);
    const persistedCaseEvents = (await run.events()).filter(
      (event) =>
        event.type === 'remediation_case_operator_resolved' || event.type === 'build_review_acceptance_carried',
    );
    expect(persistedCaseEvents.map((event) => event.type)).toEqual([
      'remediation_case_operator_resolved',
      'build_review_acceptance_carried',
    ]);
  });

  // Covers: task:20, task:rem-prd-audit-rem-prd-audit-R20a
  it('also carries a new source bound to an operator-resolved action case', async () => {
    const charge = vi.fn(async () => ({
      status: 'charged' as const,
      exhausted: false,
      cumulativeExhausted: false,
      entry: { count: 1, cumulative: 1 },
    }));
    const run = await fixture({
      reRaised: true,
      chargeEffect: charge as never,
      judgement: {
        mode: 'case-v1',
        domain: 'build_review',
        sourceOutcomes: [
          { sourceId: SOURCE_ID, outcome: 'acted', caseRef: 'operator-resolved-O' },
          { sourceId: RE_RAISED_SOURCE_ID, outcome: 'acted', caseRef: 'operator-resolved-O' },
        ],
        cases: [
          {
            caseRef: 'operator-resolved-O',
            existingCaseId: 'case-O',
            disposition: 'act',
            priority: 'high',
            confidence: 'high',
            rationale: 'The new source is the same accepted risk.',
            effect: { kind: 'action', route: 'build', tasks: [{ title: 'This carry must not create a work order.' }] },
          },
        ],
      },
      seedPipeline: async (root) => {
        const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
        const store = new RemediationCaseStore(root, feature);
        const seeded = await store.mutate(async (state) => ({
          value: undefined,
          nextState: {
            ...state,
            cases: [
              {
                id: 'case-O',
                domain: 'build_review',
                disposition: 'act',
                priority: 'high',
                confidence: 'high',
                rationale: 'The original repair failed and needs an operator decision.',
                resolution: 'open',
                sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' }],
                effect: { id: 'effect-O', kind: 'action', status: 'failed', diagnostic: 'original attempt failed' },
              },
            ],
          },
        }));
        if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
        const resolved = await store.resolveByOperator({
          caseId: 'case-O',
          operator: 'operator',
          rationale: 'The operator accepts this known risk.',
          resolvedAt: '2026-10-21T00:00:00.000Z',
        });
        if (!resolved.ok || resolved.value.kind !== 'resolved') throw new Error('operator resolution seed failed');
      },
    });

    expect(await run.haltMarker()).toBe('');
    expect(run.dispatched).not.toContain('build');
    expect(charge).not.toHaveBeenCalled();
    expect(await run.readJson('.pipeline/remediation-cases.json')).toMatchObject({
      cases: [
        expect.objectContaining({
          id: 'case-O',
          sources: expect.arrayContaining([
            expect.objectContaining({ sourceId: SOURCE_ID, outcome: 'carried' }),
            expect.objectContaining({ sourceId: RE_RAISED_SOURCE_ID, outcome: 'carried' }),
          ]),
        }),
      ],
    });
  });

  // Covers: task:rem-prd-audit-R16c
  it('keeps an accepted failed deferral open on clean PASS', async () => {
    const run = await fixture({
      rawVerdict: 'PASS',
      seedPipeline: async (root) => {
        const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
        const store = new RemediationCaseStore(root, feature);
        const seeded = await store.mutate(async (state) => ({
          value: undefined,
          nextState: {
            ...state,
            cases: [
              {
                id: 'case-accepted-deferral',
                domain: 'build_review',
                disposition: 'defer',
                priority: 'low',
                confidence: 'high',
                rationale: 'The accepted deferral filing failed.',
                resolution: 'open',
                sources: [{ sourceId: SOURCE_ID, outcome: 'deferred', recordedAt: '2026-10-20T00:00:00.000Z' }],
                effect: {
                  id: 'effect-accepted-deferral',
                  kind: 'deferral',
                  status: 'failed',
                  diagnostic: 'tracker unavailable',
                },
              },
            ],
          },
        }));
        if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
        const accepted = await new BuildReviewDispositionStore(root).append({
          feature,
          finding: canonicalizeBuildReviewFindingIdentity({
            rubric: 'testQuality',
            contractVersion: 'v3',
            concernKind: FINDING.concernKind,
            anchor: FINDING.anchor,
          })!,
          sourceLapId: LAP_ID,
          summary: 'Accepted current finding.',
          rationale: 'Operator accepts this risk.',
          operator: 'operator',
        });
        if (!accepted.ok) throw new Error(accepted.message);
      },
    });

    expect(await run.haltMarker()).toContain(
      'clean PASS cannot settle open deferral case case-accepted-deferral (failed)',
    );
    const settled = (await run.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ id: string; resolution: string; effect: { status: string; diagnostic?: string } }>;
    };
    expect(settled.cases.find((record) => record.id === 'case-accepted-deferral')).toMatchObject({
      resolution: 'open',
      effect: expect.objectContaining({ status: 'failed', diagnostic: 'tracker unavailable' }),
    });
  });

  // Covers: task:rem-prd-audit-R16c
  it('keeps an accepted open decision stop pending on clean PASS', async () => {
    const run = await fixture({
      rawVerdict: 'PASS',
      seedPipeline: async (root) => {
        const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
        const store = new RemediationCaseStore(root, feature);
        const seeded = await store.mutate(async (state) => ({
          value: undefined,
          nextState: {
            ...state,
            cases: [
              {
                id: 'case-accepted-stop',
                domain: 'build_review',
                disposition: 'escalate',
                priority: 'high',
                confidence: 'high',
                rationale: 'An approved decision is still required.',
                resolution: 'open',
                sources: [{ sourceId: SOURCE_ID, outcome: 'escalate', recordedAt: '2026-10-20T00:00:00.000Z' }],
                escalation: { owner: 'architecture' },
                effect: { kind: 'none' },
              },
            ],
          },
        }));
        if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
        const accepted = await new BuildReviewDispositionStore(root).append({
          feature,
          finding: canonicalizeBuildReviewFindingIdentity({
            rubric: 'testQuality',
            contractVersion: 'v3',
            concernKind: FINDING.concernKind,
            anchor: FINDING.anchor,
          })!,
          sourceLapId: LAP_ID,
          summary: 'Accepted current finding.',
          rationale: 'Operator accepts this risk.',
          operator: 'operator',
        });
        if (!accepted.ok) throw new Error(accepted.message);
      },
    });

    expect(await run.haltMarker()).toContain('case reconciliation decision-stop-pending');
    await expect(run.readJson('.pipeline/remediation-cases.json')).resolves.toMatchObject({
      cases: [
        expect.objectContaining({
          id: 'case-accepted-stop',
          resolution: 'open',
          effect: { kind: 'none' },
        }),
      ],
    });
  });

  // Covers: task:17, task:rem-as-built-R17b
  it('includes child scope in the missing-work-order action resolution command', async () => {
    const child = parseChildId(2)!;
    const root = await mkdtemp(join(tmpdir(), 'conductor-build-review-child-settlement-'));
    roots.push(root);
    const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
    const verdictPath = pipelinePathFor(root, 'build-review.json', child);
    await mkdir(dirname(verdictPath), { recursive: true });
    await writeFile(verdictPath, JSON.stringify(passAggregate()), 'utf8');
    const store = new RemediationCaseStore(root, feature, { child });
    const seeded = await store.mutate(async (state) => ({
      value: undefined,
      nextState: {
        ...state,
        cases: [
          {
            id: 'case-child',
            domain: 'build_review',
            disposition: 'act',
            priority: 'high',
            confidence: 'high',
            rationale: 'The child action has no published work order.',
            resolution: 'open',
            sources: [{ sourceId: SOURCE_ID, outcome: 'acted', recordedAt: '2026-10-20T00:00:00.000Z' }],
            effect: { id: 'effect-child', kind: 'action', status: 'applied', workOrderId: 'order-child' },
          },
        ],
      },
    }));
    if (!seeded.ok) throw new Error(`case-store seed failed: ${seeded.reason}`);
    const conductor = new Conductor({
      projectRoot: root,
      stateFilePath: join(root, '.pipeline', 'state.json'),
      stepRunner: { run: async () => ({ success: true }) },
      events: new ConductorEventEmitter(),
      config: { build_review: { adjudication: { enabled: true } } },
    } as never);
    (conductor as unknown as { activeRegionChild: typeof child; activeRegionIsLeaf: boolean }).activeRegionChild =
      child;
    (conductor as unknown as { activeRegionChild: typeof child; activeRegionIsLeaf: boolean }).activeRegionIsLeaf =
      true;

    await expect(
      (
        conductor as unknown as {
          settleRemediationCasesOnCleanBuildReview: () => Promise<{ kind: string; reason?: string }>;
        }
      ).settleRemediationCasesOnCleanBuildReview(),
    ).resolves.toEqual(
      expect.objectContaining({
        kind: 'invalid',
        reason: expect.stringContaining(
          'resolve with ai-conductor build-review resolve-case --feature adjudicated-feature --child 2 --case case-child --rationale "<why>"',
        ),
      }),
    );
  });

  it.each(['reserved', 'failed'] as const)(
    'halts a clean PASS when an open %s deferral effect has no order',
    async (status) => {
      const first = await fixture({ judgement: deferralJudgement() });
      const cases = (await first.readJson('.pipeline/remediation-cases.json')) as {
        cases: Array<{
          id: string;
          effect: { id: string; kind: string; status: string; issueUrl?: string; diagnostic?: string };
        }>;
      };
      const seeded = {
        ...cases,
        cases: cases.cases.map((record) => ({
          ...record,
          effect: {
            id: record.effect.id,
            kind: record.effect.kind,
            status,
            ...(status === 'failed' ? { diagnostic: 'previous deferral failure' } : {}),
          },
        })),
      };
      const caseId = seeded.cases[0]!.id;
      const run = await fixture({
        rawVerdict: 'PASS',
        seedPipeline: async (root) =>
          writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(seeded), 'utf8'),
      });

      // A reserved/failed deferral is durable unfinished evidence: it must never
      // resolve by benign absence into a terminal PASS. The halt names the
      // operator command that resolves it (adr-2026-10-20 D7).
      expect(await run.haltMarker()).toContain(
        `build_review clean-PASS durable settlement halted: clean PASS cannot settle open deferral case ${caseId} (${status}); resolve with ai-conductor build-review resolve-case --feature adjudicated-feature --case ${caseId} --rationale "<why>"`,
      );
      expect((await run.state()).build_review).not.toBe('done');
      const settled = (await run.readJson('.pipeline/remediation-cases.json')) as {
        cases: Array<{ resolution: string }>;
      };
      expect(settled.cases).toEqual([expect.objectContaining({ resolution: 'open' })]);
    },
  );

  it('halts BUILD recovery when an open applied action case has no work order', async () => {
    const first = await fixture();
    const cases = (await first.readJson('.pipeline/remediation-cases.json')) as {
      cases: Array<{ id: string; effect: { status: string } }>;
    };
    const caseId = cases.cases[0]!.id;
    const restart = await fixture({
      startFrom: 'build',
      seedPipeline: async (root) =>
        writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(cases), 'utf8'),
    });

    expect(restart.dispatched).not.toContain('build');
    expect(await restart.haltMarker()).toContain(
      `BUILD durable remediation recovery halted: work order missing-work-order with open action case ${caseId} (applied)`,
    );
  });

  it.each([
    [
      'malformed',
      async (root: string) => {
        await writeFile(join(root, '.pipeline/remediation-cases.json'), '{not json', 'utf8');
      },
      'malformed-json',
    ],
    [
      'foreign-domain',
      async (root: string) => {
        const first = await fixture();
        const cases = (await first.readJson('.pipeline/remediation-cases.json')) as {
          cases: Array<Record<string, unknown>>;
        };
        await writeFile(
          join(root, '.pipeline/remediation-cases.json'),
          JSON.stringify({
            ...cases,
            cases: cases.cases.map((record, index) => (index === 0 ? { ...record, domain: 'foreign-domain' } : record)),
          }),
          'utf8',
        );
      },
      'foreign-domain',
    ],
  ])('halts a clean PASS when the durable case store is %s', async (_name, seedPipeline, reason) => {
    const run = await fixture({ rawVerdict: 'PASS', seedPipeline });

    expect(await run.haltMarker()).toContain(`build_review clean-PASS durable settlement halted: case store ${reason}`);
    expect((await run.state()).build_review).not.toBe('done');
    // adr-2026-08-11 decision 1: the marker is not the halt. A halt reaches the
    // operator on the persisted spine, and the daemon's fallback emitter is
    // suppressed once a marker exists — so a bare marker write is silent.
    expect(run.loopHalts).toContainEqual(
      expect.objectContaining({
        type: 'loop_halt',
        reason: expect.stringContaining('build_review clean-PASS durable settlement halted'),
      }),
    );
  });

  it.each(['reserved', 'failed'] as const)(
    'halts a clean PASS on an open %s deferral even when a stale work order exists',
    async (status) => {
      // A deferral whose intake create failed keeps its effect reserved/failed.
      // With an earlier lap's work order still on disk the settlement guard used
      // to be skipped entirely, so this settled into a terminal PASS with its
      // intake unfiled (AB-4 / S10.1).
      const first = await fixture({ judgement: deferralJudgement() });
      const cases = (await first.readJson('.pipeline/remediation-cases.json')) as {
        cases: Array<{ id: string; effect: { id: string; kind: string; status: string; issueUrl?: string } }>;
      };
      const seeded = {
        ...cases,
        cases: cases.cases.map((record) => ({
          ...record,
          effect: {
            id: record.effect.id,
            kind: record.effect.kind,
            status,
            ...(status === 'failed' ? { diagnostic: 'deferred intake failed: tracker down' } : {}),
          },
        })),
      };
      const caseId = seeded.cases[0]!.id;
      // An earlier action lap's order, rebound to this fixture's feature
      // identity so it reads as this feature's own stale attempt evidence.
      const earlierOrder = (await (await fixture()).readJson('.pipeline/build-review-work-order.json')) as Record<
        string,
        unknown
      >;
      const staleOrder = { ...earlierOrder, feature: (cases as unknown as { feature: unknown }).feature };
      const run = await fixture({
        rawVerdict: 'PASS',
        seedPipeline: async (root) => {
          await writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(seeded), 'utf8');
          await writeFile(join(root, '.pipeline/build-review-work-order.json'), JSON.stringify(staleOrder), 'utf8');
        },
      });

      expect(await run.haltMarker()).toContain(
        `build_review clean-PASS durable settlement halted: clean PASS cannot settle open deferral case ${caseId} (${status})`,
      );
      expect((await run.state()).build_review).not.toBe('done');
      const settled = (await run.readJson('.pipeline/remediation-cases.json')) as {
        cases: Array<{ resolution: string }>;
      };
      expect(settled.cases).toEqual([expect.objectContaining({ resolution: 'open' })]);
    },
  );

  it('halts a clean PASS when durable work-order attempt evidence is invalid', async () => {
    const first = await fixture();
    const cases = await first.readJson('.pipeline/remediation-cases.json');
    const run = await fixture({
      rawVerdict: 'PASS',
      seedPipeline: async (root) => {
        await writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(cases), 'utf8');
        await mkdir(join(root, '.pipeline/build-review-work-order.json'));
      },
    });

    expect(await run.haltMarker()).toContain(
      'build_review clean-PASS durable settlement halted: work order attempt unreadable-work-order',
    );
    expect((await run.state()).build_review).not.toBe('done');
  });

  it('halts a clean PASS when durable case reconciliation cannot persist', async () => {
    const first = await fixture();
    const [cases, order] = await Promise.all([
      first.readJson('.pipeline/remediation-cases.json'),
      first.readJson('.pipeline/build-review-work-order.json'),
    ]);
    const reconcile = vi.spyOn(remediationCaseReconciler, 'reconcileRemediationCases').mockResolvedValue({
      ok: false,
      reason: 'store-failure',
      storeReason: 'atomic-replace-failed',
    });
    try {
      const run = await fixture({
        rawVerdict: 'PASS',
        seedPipeline: async (root) => {
          await writeFile(join(root, '.pipeline/remediation-cases.json'), JSON.stringify(cases), 'utf8');
          await writeFile(join(root, '.pipeline/build-review-work-order.json'), JSON.stringify(order), 'utf8');
        },
      });

      expect(await run.haltMarker()).toContain(
        'build_review clean-PASS durable settlement halted: case reconciliation store-failure',
      );
      expect((await run.state()).build_review).not.toBe('done');
    } finally {
      reconcile.mockRestore();
    }
  });

  it('takes the mechanical lane for a non-action lap with uncovered infrastructure, spending no semantic kickback', async () => {
    const run = await fixture({ judgement: deferralJudgement(), reportUncoveredInfrastructure: true });

    // adr-2026-08-29 D3.2: the content was adjudicated and finalized, so the
    // legacy raw kickback would have re-sent settled content to BUILD and
    // charged a semantic route for it.
    expect(run.remediateDispatches()).toBeGreaterThanOrEqual(1);
    expect(run.dispatched).not.toContain('build');
    expect(run.kickbacks).toEqual([]);
    const ledger = (await run.readJson('.pipeline/kickback-ledger.json')) as {
      gates: { build_review?: { count?: number; mechanicalFaults?: number } };
    };
    expect(ledger.gates.build_review?.count ?? 0).toBe(0);
    // The mechanical allowance bounds the re-land loop and then halts.
    expect(ledger.gates.build_review?.mechanicalFaults).toBe(3);
    expect(await run.haltMarker()).toContain('build_review adjudication halted');
  });

  it('takes the bounded mechanical lane for an uncovered indeterminate-only scope fault', async () => {
    const run = await fixture({ scopeIncomplete: 'uncovered' });

    expect(run.remediateDispatches()).toBe(0);
    expect(run.dispatched).not.toContain('build');
    expect(run.kickbacks).toEqual([]);
    const ledger = (await run.readJson('.pipeline/kickback-ledger.json')) as {
      gates: {
        build_review?: { count?: number; mechanicalFaults?: number; lastMechanicalFault?: { reason?: string } };
      };
    };
    expect(ledger.gates.build_review).toMatchObject({
      count: 0,
      mechanicalFaults: 3,
      lastMechanicalFault: { reason: 'scope-incomplete' },
    });
    expect(await run.haltMarker()).toContain('uncovered build-review coverage failure');
    expect(await run.haltMarker()).toContain('scope-incomplete testQuality test/example.test.ts:2');
    expect(await run.haltMarker()).toContain('the pinned binding is incomplete');
  });
});

/**
 * A halted repeat batch resumed through the real conductor: repeats A and B
 * were already attempted, X is independent, Y requires A, Z requires B.
 */
const RESUME_REFS = ['A', 'B', 'X', 'Y', 'Z'] as const;
type ResumeRef = (typeof RESUME_REFS)[number];
const RESUME_FINDINGS = Object.fromEntries(
  RESUME_REFS.map((ref, index): [ResumeRef, BuildReviewFinding] => [
    ref,
    {
      concernKind: 'test-insensitive',
      summary: `Finding ${ref} remains.`,
      evidenceLocations: [`test/resume-${ref}.test.ts:1`],
      anchor: {
        rubric: 'testQuality',
        locus: {
          path: `test/resume-${ref}.test.ts`,
          contentHash: `sha256:${String(index + 1).repeat(64)}`,
          display: `resume ${ref}`,
        },
      },
    },
  ]),
) as Record<ResumeRef, BuildReviewFinding>;
const resumeSourceId = (ref: ResumeRef) =>
  `testQuality:${
    canonicalizeBuildReviewFindingIdentity({
      rubric: 'testQuality',
      contractVersion: 'v3',
      concernKind: RESUME_FINDINGS[ref].concernKind,
      anchor: RESUME_FINDINGS[ref].anchor,
    })!.id
  }`;

function resumeBatchAggregate(): unknown {
  return joinBuildReviewRubricOutcomes({
    lapId: LAP_ID,
    snapshotDigest: SNAPSHOT,
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId: LAP_ID,
        snapshotDigest: SNAPSHOT,
        contractVersion: 'v3',
        findings: RESUME_REFS.map((ref) => RESUME_FINDINGS[ref]),
        verdict: 'FAIL',
      },
    },
  });
}

function resumeBatchJudgement(): unknown {
  const requires: Record<'X' | 'Y' | 'Z', readonly string[]> = { X: [], Y: ['A'], Z: ['B'] };
  return {
    mode: 'case-v1',
    domain: 'build_review',
    sourceOutcomes: RESUME_REFS.map((ref) => ({ sourceId: resumeSourceId(ref), outcome: 'acted', caseRef: ref })),
    cases: RESUME_REFS.map((ref) => ({
      caseRef: ref,
      ...(ref === 'A' || ref === 'B' ? { existingCaseId: `case-${ref}` } : {}),
      disposition: 'act',
      priority: 'high',
      confidence: 'high',
      rationale: `${ref} is a verified finding.`,
      effect: {
        kind: 'action',
        route: 'build',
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

async function seedAttemptedRepeats(root: string): Promise<void> {
  const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
  const attempted = (ref: 'A' | 'B') => ({
    id: `case-${ref}`,
    domain: 'build_review',
    disposition: 'act',
    priority: 'high',
    confidence: 'high',
    rationale: `${ref} was already repaired once.`,
    resolution: 'open',
    sources: [{ sourceId: resumeSourceId(ref), outcome: 'acted', recordedAt: '2026-12-27T00:00:00.000Z' }],
    effect: { id: `effect-${ref}`, kind: 'action', status: 'applied', workOrderId: `order-${ref}` },
  });
  await writeFile(
    join(root, '.pipeline', 'remediation-cases.json'),
    JSON.stringify({ version: 'v1', feature, cases: [attempted('A'), attempted('B')] }),
    'utf8',
  );
  await publishBuildReviewWorkOrder(root, {
    version: 'v1',
    domain: 'build_review',
    feature,
    effectId: 'effect-A',
    cases: [
      { caseId: 'case-A', priority: 'high', tasks: [{ title: 'Prior repair A' }] },
      { caseId: 'case-B', priority: 'high', tasks: [{ title: 'Prior repair B' }] },
    ],
  });
  await markBuildReviewWorkOrderAttempted(root, feature);
}

/** The operator's two recovery acts, exactly as resolve-case and halt clear record them. */
async function resolveAndClear(
  root: string,
  order: 'resolve-first' | 'clear-first',
  options: { readonly persistResolvedHaltRecord?: boolean } = {},
): Promise<void> {
  const feature = { version: 'v1' as const, repository: root, feature: 'adjudicated-feature' };
  const store = new RemediationCaseStore(root, feature);
  const halted = await store.read();
  if (!halted.ok || halted.state.version !== 'v4' || halted.state.pendingBuildReviewBatch === undefined)
    throw new Error('expected the repeat halt to persist its batch');
  const batchId = halted.state.pendingBuildReviewBatch.id;
  const resolve = async () => {
    const resolved = await store.resolveByOperator({
      caseId: 'case-A',
      operator: 'op',
      rationale: 'A is accepted as delivered.',
      resolvedAt: new Date().toISOString(),
    });
    expect(resolved).toMatchObject({ ok: true, value: { kind: 'resolved' } });
  };
  const clear = async () => {
    await writeFile(
      join(root, '.pipeline', 'events.jsonl'),
      `${JSON.stringify({
        type: 'halt_clear_authorized',
        feature: 'adjudicated-feature',
        operator: 'op',
        rationale: 'A resolved',
        haltClass: 'needs-human',
        step: 'build_review',
        batchId,
        ts: new Date().toISOString(),
      })}\n`,
      { flag: 'a' },
    );
    await rm(join(root, '.pipeline', 'HALT'), { force: true });
    await rm(join(root, '.pipeline', 'HALT.class'), { force: true });
    if (options.persistResolvedHaltRecord) {
      // This isolated repository has no remote, so the record's already-made
      // commit reports a best-effort push failure.  The HEAD assertion below
      // is the authority that both local record commits really occurred.
      await expect(supersedeHaltRecord(root, basename(root), 'operator')).resolves.toMatchObject({
        kind: expect.stringMatching(/^(written|pushFailed)$/),
      });
    }
  };
  if (order === 'resolve-first') {
    await resolve();
    await clear();
  } else {
    await clear();
    await resolve();
  }
}

/** A fresh review artifact whose snapshot and lap identity follow the real local HEAD. */
async function headDerivedResumeBatchAggregate(root: string): Promise<unknown> {
  const git = makeGitRunner(root);
  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  const lapId = parseBuildReviewLapId(`lap-${head}`)!;
  const snapshotDigest = `sha256:${head.padEnd(64, '0')}`;
  return joinBuildReviewRubricOutcomes({
    lapId,
    snapshotDigest,
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId,
        snapshotDigest,
        contractVersion: 'v3',
        findings: RESUME_REFS.map((ref) => RESUME_FINDINGS[ref]),
        verdict: 'FAIL',
      },
    },
  });
}

describe('engine/conductor — resuming a halted build-review batch', () => {
  // Covers: task:10r1
  it.each(['resolve-first', 'clear-first'] as const)(
    'preserves a halted graph across committed halt bookkeeping with current HEAD evidence (%s)',
    async (order) => {
      const run = await fixture({
        realGit: true,
        aggregateForRoot: headDerivedResumeBatchAggregate,
        judgement: resumeBatchJudgement(),
        seedPipeline: seedAttemptedRepeats,
      });
      const git = makeGitRunner(run.projectRoot);
      expect(await readFile(join(run.projectRoot, '.docs', 'halted', 'feature-worktree.md'), 'utf8')).toContain(
        'Status: halted',
      );
      const haltedHead = (await git(['rev-parse', 'HEAD'])).stdout.trim();

      await resolveAndClear(run.projectRoot, order, { persistResolvedHaltRecord: true });
      expect(await readFile(join(run.projectRoot, '.docs', 'halted', 'feature-worktree.md'), 'utf8')).toContain(
        'Status: resolved',
      );
      expect((await git(['rev-parse', 'HEAD'])).stdout.trim()).not.toBe(haltedHead);
      expect((await git(['log', '--format=%s', '-2'])).stdout).toContain('halt record: feature-worktree');
      expect((await git(['log', '--format=%s', '-2'])).stdout).toContain('halt record resolved: feature-worktree');
      await run.rerun();

      expect(run.remediateDispatches()).toBe(1);
      expect(run.dispatched.filter((step) => step === 'build')).toEqual(['build']);
      const orderFile = (await run.readJson('.pipeline/build-review-work-order.json')) as {
        cases: Array<{ tasks: Array<{ title: string }> }>;
      };
      expect(orderFile.cases.map((row) => row.tasks[0]?.title).sort()).toEqual(['Repair X', 'Repair Y']);
      const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
        cases: Array<{ id: string; resolution: string; rationale: string }>;
      };
      expect(cases.cases.find((record) => record.id === 'case-B')?.resolution).toBe('open');
      expect(cases.cases.some((record) => record.rationale === 'Z is a verified finding.')).toBe(false);
      const ledger = (await run.readJson('.pipeline/kickback-ledger.json')) as {
        gates: { build_review: { chargedEffectIds: string[] } };
      };
      expect(ledger.gates.build_review.chargedEffectIds).toHaveLength(1);
    },
  );

  // Covers: task:10r1
  it('refuses partial dispatch when the halt interval contains a non-bookkeeping commit', async () => {
    const run = await fixture({
      realGit: true,
      aggregateForRoot: headDerivedResumeBatchAggregate,
      judgement: resumeBatchJudgement(),
      seedPipeline: seedAttemptedRepeats,
    });
    await resolveAndClear(run.projectRoot, 'resolve-first', { persistResolvedHaltRecord: true });
    await writeFile(join(run.projectRoot, 'foreign-change.ts'), 'export const changed = true;\n');
    const git = makeGitRunner(run.projectRoot);
    await git(['add', 'foreign-change.ts']);
    await git(['commit', '-qm', 'unrelated feature change']);

    await run.rerun();

    expect(run.dispatched.filter((step) => step === 'build')).toEqual([]);
    await expect(readFile(join(run.projectRoot, '.pipeline/kickback-ledger.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // Covers: task:10r1
  it('refuses partial dispatch when a merge introduces a non-bookkeeping path into the halt interval', async () => {
    const run = await fixture({
      realGit: true,
      aggregateForRoot: headDerivedResumeBatchAggregate,
      judgement: resumeBatchJudgement(),
      seedPipeline: seedAttemptedRepeats,
    });
    await resolveAndClear(run.projectRoot, 'resolve-first', { persistResolvedHaltRecord: true });
    const git = makeGitRunner(run.projectRoot);
    const featureBranch = (await git(['branch', '--show-current'])).stdout.trim();
    await git(['checkout', '-qb', 'foreign-interval-change']);
    await writeFile(join(run.projectRoot, 'merged-foreign-change.ts'), 'export const changed = true;\n');
    await git(['add', 'merged-foreign-change.ts']);
    await git(['commit', '-qm', 'unrelated merged feature change']);
    await git(['checkout', '-q', featureBranch]);
    await git(['merge', '--no-ff', 'foreign-interval-change', '-m', 'merge unrelated feature change']);

    await run.rerun();

    expect(run.dispatched.filter((step) => step === 'build')).toEqual([]);
    await expect(readFile(join(run.projectRoot, '.pipeline/kickback-ledger.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  // Covers: task:10
  it.each(['resolve-first', 'clear-first'] as const)(
    'sends only X and Y to BUILD after A is resolved and the batch cleared (%s)',
    async (order) => {
      const treeSpy = vi.spyOn(projectPrelude, 'currentTreeHash').mockResolvedValue('tree-resume');
      try {
        const run = await fixture({
          aggregate: resumeBatchAggregate(),
          judgement: resumeBatchJudgement(),
          seedPipeline: seedAttemptedRepeats,
        });
        expect(await run.haltMarker()).toContain('semantic remediation case repeat case-A');
        expect(await run.haltMarker()).toContain('semantic remediation case repeat case-B');
        expect(run.dispatched).not.toContain('build');

        await resolveAndClear(run.projectRoot, order);
        await run.rerun();

        expect(run.remediateDispatches()).toBe(1);
        expect(run.dispatched.filter((step) => step === 'build')).toEqual(['build']);
        // The run ends at the fixture's BUILD sentinel, never another repeat halt.
        expect(await run.haltMarker()).not.toContain('semantic remediation case repeat');
        const workOrder = (await run.readJson('.pipeline/build-review-work-order.json')) as {
          cases: Array<{ caseId: string; tasks: Array<{ title: string }> }>;
        };
        // This is the first and only BUILD handoff.  Preserve its durable row
        // order: the retry prompt and repair ids must describe this exact order,
        // not merely an equivalent unordered collection of tasks.
        const orderedRepairs = workOrder.cases.map((row) => row.tasks.map((task) => task.title).join(', '));
        expect(orderedRepairs).toHaveLength(2);
        expect(orderedRepairs).toEqual(expect.arrayContaining(['Repair X', 'Repair Y']));
        const repairIds = /^build-review admitted repair (.+)$/m.exec(run.kickbackEvidence.at(-1) ?? '')?.[1];
        expect(repairIds?.split(', ').sort()).toEqual(workOrder.cases.map((row) => row.caseId).sort());
        const prompt = run.retryReasons.get('build')!;
        expect(prompt).toContain('Repair X');
        expect(prompt).toContain('Repair Y');
        // The prompt retains the durable row sequence, even though each
        // clearance order receives fresh (and intentionally opaque) case ids.
        expect(prompt.indexOf(orderedRepairs[0]!)).toBeLessThan(prompt.indexOf(orderedRepairs[1]!));
        expect(prompt).not.toContain('Repair Z');
        expect(prompt).not.toContain('Repair B again');
        const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
          cases: Array<{ id: string; resolution: string; rationale: string }>;
          pendingBuildReviewBatch: { retainedAttemptedCaseIds?: string[] };
        };
        expect(cases.cases.find((record) => record.id === 'case-B')).toMatchObject({ resolution: 'open' });
        expect(cases.cases.some((record) => record.rationale === 'Z is a verified finding.')).toBe(false);
        // B keeps its earlier attempt, so the next lap cannot take a free repeat.
        expect(cases.pendingBuildReviewBatch.retainedAttemptedCaseIds).toContain('case-B');
        const ledger = (await run.readJson('.pipeline/kickback-ledger.json')) as {
          gates: { build_review: { chargedEffectIds: string[] } };
        };
        expect(ledger.gates.build_review.chargedEffectIds).toHaveLength(1);
      } finally {
        treeSpy.mockRestore();
      }
    },
  );

  // Covers: task:12
  it('recovers the same partial order with one charge after an interruption that followed the charge', async () => {
    const { chargeBuildReviewEffectInLedger } = await import('../../src/engine/kickback-ledger.js');
    const durable = ['remediation-cases.json', 'build-review-work-order.json', 'kickback-ledger.json'];
    let interrupted: Map<string, string> | undefined;
    let projectRoot = '';
    const charge = vi.fn(async (...args: Parameters<typeof chargeBuildReviewEffectInLedger>) => {
      const charged = await chargeBuildReviewEffectInLedger(...args);
      // The process "dies" here: the ledger and order are durable, the case
      // store has not yet recorded the application, and BUILD never started.
      interrupted ??= new Map(
        await Promise.all(
          durable.map(async (name) => [name, await readFile(join(projectRoot, '.pipeline', name), 'utf8')] as const),
        ),
      );
      return charged;
    });
    const treeSpy = vi.spyOn(projectPrelude, 'currentTreeHash').mockResolvedValue('tree-resume');
    try {
      const run = await fixture({
        aggregate: resumeBatchAggregate(),
        judgement: resumeBatchJudgement(),
        chargeEffect: charge as never,
        seedPipeline: async (root) => {
          projectRoot = root;
          await seedAttemptedRepeats(root);
        },
      });
      await resolveAndClear(run.projectRoot, 'resolve-first');
      await run.rerun();
      const firstOrder = (await run.readJson('.pipeline/build-review-work-order.json')) as {
        effectId: string;
        cases: Array<{ caseId: string }>;
      };
      expect(interrupted).toBeDefined();
      const interruptedOrder = JSON.parse(interrupted!.get('build-review-work-order.json')!) as typeof firstOrder;
      const interruptedCases = JSON.parse(interrupted!.get('remediation-cases.json')!) as {
        pendingBuildReviewBatch: { retainedAttemptedCaseIds?: string[] };
      };
      expect(interruptedOrder.effectId).toBe(firstOrder.effectId);
      expect(interruptedOrder.cases).toEqual(firstOrder.cases);
      expect(interruptedCases.pendingBuildReviewBatch.retainedAttemptedCaseIds).toEqual(
        expect.arrayContaining(['case-A', 'case-B']),
      );
      for (const [name, contents] of interrupted!) await writeFile(join(run.projectRoot, '.pipeline', name), contents);
      // A real interruption leaves no marker; drop the fixture's BUILD-sentinel HALT.
      await rm(join(run.projectRoot, '.pipeline', 'HALT'), { force: true });
      await rm(join(run.projectRoot, '.pipeline', 'HALT.class'), { force: true });

      await run.rerun();

      const recovered = (await run.readJson('.pipeline/build-review-work-order.json')) as typeof firstOrder;
      expect(recovered.effectId).toBe(firstOrder.effectId);
      expect(recovered.cases.map((row) => row.caseId)).toEqual(firstOrder.cases.map((row) => row.caseId));
      expect(charge).toHaveBeenCalledTimes(2);
      const ledger = (await run.readJson('.pipeline/kickback-ledger.json')) as {
        gates: { build_review: { count: number; chargedEffectIds: string[] } };
      };
      expect(ledger.gates.build_review.count).toBe(1);
      expect(ledger.gates.build_review.chargedEffectIds).toEqual([firstOrder.effectId]);
      expect(run.remediateDispatches()).toBe(1);
      expect(run.dispatched.filter((step) => step === 'build')).toEqual(['build', 'build']);
      expect(await run.haltMarker()).not.toContain('semantic remediation case repeat');
      const cases = (await run.readJson('.pipeline/remediation-cases.json')) as {
        pendingBuildReviewBatch: { retainedAttemptedCaseIds?: string[] };
      };
      expect(cases.pendingBuildReviewBatch.retainedAttemptedCaseIds).toEqual(
        expect.arrayContaining(['case-A', 'case-B']),
      );
    } finally {
      treeSpy.mockRestore();
    }
  });
});
