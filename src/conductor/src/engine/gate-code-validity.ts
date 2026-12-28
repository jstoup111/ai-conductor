// ── Re-dispatch code-validity decision (gate-code-validity-on-redispatch,
// .docs/decisions/adr-2026-07-22-gate-evidence-code-validity-on-redispatch.md)
// ──
//
// Generalizes ADR-2026-07-20's post-rebase delta-aware gate preservation
// (`GATE_SURFACE` + `partitionDelta` in `gate-invalidation.ts`) to the
// re-dispatch/resume path: a judged gate verdict stamped with the HEAD SHA
// it was formed against (`codeStamp`, Task 1) should be preserved across
// re-dispatch if the code hasn't actually changed in that gate's surface
// since. `artifacts.ts` calls `gateVerdictStillValid` when deciding whether a
// stamped gate verdict remains current; `conductor.ts` imports
// `verdictProducedByRun` for its run-identity checks.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StepName } from '../types/index.js';
import type { EffortLevel, HarnessConfig } from '../types/config.js';
import type { ComplexityTier } from '../types/steps.js';
import {
  validRebaseOperationRecord,
  type GateVerdict,
  type RebaseOperationRecord,
  type ReplayEvidence,
  type ReplayPreservationLink,
  validReplayPreservationLinks,
} from './gate-verdicts.js';
import {
  ARCHITECTURE_REVIEW_AS_BUILT_CODE_STAMP,
  MANUAL_TEST_CODE_STAMP,
  MANUAL_TEST_FAIL_EVIDENCE,
} from './artifacts.js';
import type { GitRunner } from './rebase.js';
import { parseChildId, pipelinePathFor } from './child-context.js';
import { featureTestPaths, GATE_SURFACE, partitionDelta, projectGateSurfaces } from './gate-invalidation.js';
import { loadMergedConfig, resolveGateCodeValidityConfig } from './config.js';
import { resolveThroughMap } from './rebase-translate.js';
import { AS_BUILT_VERDICT_PATH, readAsBuiltVerdict } from './as-built-verdict-store.js';
import { PRD_AUDIT_VERDICT_PATH, readPrdAuditVerdict } from './prd-audit-verdict-store.js';
import {
  captureReviewCoverage,
  compareReviewCoverage,
  parseReviewCoverage,
  type ReviewCoverage,
} from './review-coverage.js';
import { validReplayPreservationGap } from './replay-preservation-gap.js';
import { reviewCoverageEngineIdentity } from './review-coverage-engine-identity.js';
import { resolveFeaturePlanPath } from './artifacts.js';
import { resolveBuildReviewConfig } from './resolved-config.js';
import { deriveChangedFileReferences } from './build-review-projections.js';
import {
  captureBuildReviewAggregateCoverage,
  resolveBuildReviewCatalogContentDigests,
  type BuildReviewCustomPolicySelection,
} from './build-review-aggregate-coverage.js';
import { digestInstalledReviewPolicyBundle } from './build-review-policy-bundle.js';
import { resolveInstalledReviewPolicyCatalog } from './build-review-policy-resolver.js';
import type { ProviderModelPolicy } from './provider-model-policy.js';

/** Minimal context the decision helper needs: an injected git runner rooted
 * at the project's working directory. Mirrors the `GitRunner` convention
 * used throughout `rebase.ts`/`gate-invalidation.ts` so tests can drive a
 * real scratch repo without a new git call-site pattern. */
export interface GateCodeValidityContext {
  projectRoot: string;
  git: GitRunner;
}

/** The runner-owned resolution inputs needed to rebuild a coverage authority. */
export interface ReviewCoverageBindingContext {
  readonly config: HarnessConfig;
  readonly modelPolicy: ProviderModelPolicy;
  readonly modelOverride?: string;
  readonly effortOverride?: EffortLevel;
  /** The persisted feature tier used by the as-built policy projection. */
  readonly complexityTier?: ComplexityTier;
}

export type GateVerdictValidity = 'preserve' | 'rerun';

/** A replay preservation is deliberately a bounded exception to the older
 * path-only comparison. Keep its validation beside the normal re-dispatch
 * decision so every reader gets the same fail-closed authority. */
function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Typed coverage transports reviewer judgment only. Suite and manual gates
 * retain their existing tree/runtime-specific replay authorities. */
function requiresReviewCoverage(gate: string): boolean {
  return gate === 'build_review' || gate === 'prd_audit' || gate === 'architecture_review_as_built';
}

function requiresReplayPreservationGap(gate: string): boolean {
  return gate === 'build_review' || gate === 'prd_audit' || gate === 'architecture_review_as_built';
}

function sameReplay(left: ReplayEvidence, right: ReplayEvidence): boolean {
  return (
    left.preRebaseHead === right.preRebaseHead &&
    left.mergeBase === right.mergeBase &&
    left.target === right.target &&
    left.completedHead === right.completedHead &&
    left.expectedTree === right.expectedTree &&
    left.kind === right.kind
  );
}

function relevantInputPath(identity: unknown): string | null {
  if (!nonEmptyString(identity)) return null;
  const separator = identity.lastIndexOf('@');
  const path = separator > 0 ? identity.slice(0, separator) : '';
  return path && !path.startsWith('/') && !path.split('/').includes('..') ? path : null;
}

function customPolicySelectionFromCoverage(
  coverage: ReviewCoverage,
  rubric: string,
): Omit<BuildReviewCustomPolicySelection, 'bundleDigest'> | null {
  const prefix = 'policy:';
  const values = new Set(
    coverage.units
      .filter((unit) => unit.key.split(':', 1)[0] === rubric)
      .flatMap((unit) => unit.references)
      .filter((reference) => reference.kind === 'artifact' && reference.value.startsWith(prefix))
      .map((reference) => reference.value),
  );
  if (values.size !== 1) return null;
  const [value] = values;
  const parts = value.slice(prefix.length).split(':');
  const [provider, source, ...skillParts] = parts;
  const skill = skillParts.join(':');
  if (
    !nonEmptyString(provider) ||
    !nonEmptyString(skill) ||
    (source !== 'project' && source !== 'global' && source !== 'plugin')
  )
    return null;
  return { provider, source, skill };
}

function parsedGateVerdict(value: unknown): GateVerdict | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return typeof (value as { satisfied?: unknown }).satisfied === 'boolean' ? (value as GateVerdict) : null;
}

async function persistedVerdict(projectRoot: string, gate: StepName): Promise<GateVerdict | null> {
  try {
    return parsedGateVerdict(
      JSON.parse(await readFile(join(projectRoot, '.pipeline', 'gates', `${gate}.json`), 'utf-8')),
    );
  } catch {
    return null;
  }
}

/** Typed review coverage is a prerequisite for replay reuse. */
export async function currentGateReviewCoverage(projectRoot: string, gate: StepName): Promise<ReviewCoverage | null> {
  if (gate === 'prd_audit') {
    const stored = await readPrdAuditVerdict(projectRoot);
    return stored.kind === 'present' && stored.value.reviewCoverage ? stored.value.reviewCoverage : null;
  }
  if (gate === 'architecture_review_as_built') {
    const stored = await readAsBuiltVerdict(projectRoot);
    return stored.kind === 'present' && stored.value.reviewCoverage ? stored.value.reviewCoverage : null;
  }
  const path = PRESERVED_GATE_ARTIFACTS[gate];
  if (!path) return null;
  try {
    const raw = JSON.parse(await readFile(join(projectRoot, path), 'utf8')) as { reviewCoverage?: unknown };
    const parsed = parseReviewCoverage(raw.reviewCoverage);
    return parsed.kind === 'available' ? parsed.coverage : null;
  } catch {
    return null;
  }
}

/**
 * Bind persisted review coverage to the applying replay's endpoint.
 *
 * Coverage is the complete inventory that the original judge saw. Its
 * semantic compatibility is checked separately by `compareReviewCoverage`,
 * while the replay classifier compares the recorded relevant inputs with the
 * reconstructed replay. Rebuilding a fresh provider projection here would
 * make unrelated checkout metadata look like an unreviewed input and defeat
 * a valid preservation record.
 */
export async function currentGateReviewCoverageBinding(
  projectRoot: string,
  gate: StepName,
  git: GitRunner,
  effective?: ReviewCoverageBindingContext,
): Promise<ReviewCoverage | null> {
  const coverage = await currentGateReviewCoverage(projectRoot, gate);
  if (coverage === null) return null;
  // Cached reuse of a reviewer verdict needs the same history continuity as a
  // fresh dispatch.  An uncertain history (or a pending operator restart)
  // forces re-dispatch, where the refusal is reported and halted on.
  if (gate === 'prd_audit' || gate === 'architecture_review_as_built') {
    const { reviewHistoryReusable } = await import('./review-evidence.js');
    if (!(await reviewHistoryReusable(projectRoot, coverage.scope.feature, gate))) return null;
  }
  const head = await git(['rev-parse', 'HEAD']);
  if (head.exitCode !== 0 || !head.stdout.trim()) return null;
  const currentEngineContentStamp = await reviewCoverageEngineIdentity(import.meta.url);
  if (currentEngineContentStamp === undefined) return null;
  if (gate === 'prd_audit') {
    const [{ buildPrdAuditProjection }, { prdAuditReviewCoverage }] = await Promise.all([
      import('./prd-audit-projection-runtime.js'),
      import('./step-runners.js'),
    ]);
    const projection = await buildPrdAuditProjection(projectRoot, coverage.scope.feature);
    if (!projection.ok) return null;
    const bindings = await prdAuditReviewCoverage(projection.projection, coverage.scope.feature);
    if (bindings.reviewCoverageInventory === undefined || bindings.reviewCoverageAuthority === undefined) return null;
    return (
      captureReviewCoverage(bindings.reviewCoverageInventory, {
        ...bindings.reviewCoverageAuthority,
        gate,
        attempt: coverage.attempt,
      }) ?? null
    );
  }
  if (gate === 'architecture_review_as_built') {
    const [{ buildAsBuiltProjection }, { asBuiltReviewCoverage }] = await Promise.all([
      import('./as-built-projection.js'),
      import('./step-runners.js'),
    ]);
    const config = effective === undefined ? await loadMergedConfig(projectRoot) : undefined;
    const planPath = await resolveFeaturePlanPath(projectRoot, coverage.scope.feature);
    if (!planPath) return null;
    // The writer resolves tier-specific obligations from durable conduct state.
    // A replay must rebuild against that same tier, including when it runs in
    // an active-child projection, rather than falling back to the policy's M
    // default and treating a valid non-M pass as stale.
    let complexityTier = effective?.complexityTier;
    if (complexityTier === undefined) {
      try {
        const child = coverage.scope.child === undefined ? undefined : parseChildId(coverage.scope.child);
        if (coverage.scope.child !== undefined && child === undefined) return null;
        const statePath = pipelinePathFor(projectRoot, 'conduct-state.json', child);
        const state = JSON.parse(await readFile(statePath, 'utf8')) as { complexity_tier?: unknown };
        if (state.complexity_tier === 'S' || state.complexity_tier === 'M' || state.complexity_tier === 'L') {
          complexityTier = state.complexity_tier;
        }
      } catch {
        // An absent tier retains the writer's established default behavior.
      }
    }
    const asBuiltConfig = effective?.config ?? (config?.ok ? config.config : undefined);
    const projection = await buildAsBuiltProjection(
      projectRoot,
      undefined,
      asBuiltConfig === undefined
        ? undefined
        : {
            config: asBuiltConfig,
            ...(complexityTier === undefined ? {} : { tier: complexityTier }),
          },
      planPath,
    );
    if (!projection.ok) return null;
    const bindings = await asBuiltReviewCoverage(projection.projection, coverage.scope.feature, head.stdout.trim());
    if (bindings.reviewCoverageInventory === undefined || bindings.reviewCoverageAuthority === undefined) return null;
    return (
      captureReviewCoverage(bindings.reviewCoverageInventory, {
        ...bindings.reviewCoverageAuthority,
        gate,
        attempt: coverage.attempt,
      }) ?? null
    );
  }
  if (gate !== 'build_review') return null;
  // Reconstruct the same aggregate binding the build-review writer captures.
  // Do not start from persisted coverage: doing so compares a policy/bundle
  // or contract to itself and turns an engine upgrade into false reuse.
  // Replay must see the same user-under-project configuration shape used by
  // a daemon runner. A project-only read made a benign rebase reopen review
  // whenever a user provider/model policy supplied the effective values.
  const config = effective === undefined ? await loadMergedConfig(projectRoot) : undefined;
  // No current configuration means no current effective policy. Historical
  // coverage is evidence of what was reviewed, never evidence that the same
  // policy can still authorize a replay.
  const replayConfig = effective?.config ?? (config?.ok ? config.config : undefined);
  if (replayConfig === undefined) return null;
  const planPath = await resolveFeaturePlanPath(projectRoot, coverage.scope.feature);
  if (!planPath) return null;
  try {
    // Build-review input assembly depends on the validity layer for its
    // replay fence. Load this reconstruction seam only when it is needed so
    // module initialization stays acyclic while the runtime behavior remains
    // the same.
    const { assembleBuildReviewInputs } = await import('./build-review-inputs.js');
    const buildReviewConfig =
      effective === undefined
        ? resolveBuildReviewConfig(replayConfig)
        : resolveBuildReviewConfig(effective.config, effective.modelPolicy, {
            modelCliOverride: effective.modelOverride,
            effortCliOverride: effective.effortOverride,
          });
    // This reads the frozen review input inventory only.  Test-suite
    // freshness is enforced independently by the rebase transition; making
    // this reconstruction demand a new suite artifact would make it
    // impossible to decide whether build_review itself can be preserved.
    // A child verdict binds its own parent..child range.  Reconstructing it
    // against the default branch silently imports its parent's repairs and
    // makes a sound child pass look stale after a restack.
    const child = coverage.scope.child === undefined ? undefined : parseChildId(coverage.scope.child);
    if (coverage.scope.child !== undefined && child === undefined) return null;
    const inputs = await assembleBuildReviewInputs(git, planPath, {
      catalog: buildReviewConfig.catalog,
      inspectTestSuite: async () => ({ status: 'CURRENT', evidence: {} as never }),
      ...(child === undefined ? {} : { childBase: { slug: coverage.scope.feature, child } }),
    });
    // The aggregate units identify the rubrics that produced successful
    // branch evidence, but the complete current enabled catalog is the policy
    // authority. A newly enabled rubric must force fresh review rather than
    // inheriting an old aggregate PASS on unchanged source.
    const catalogForUnits = buildReviewConfig.catalog;
    const customSelections = new Map<string, BuildReviewCustomPolicySelection>();
    const { productionBuildReviewPolicyCatalog } = await import('./step-runners.js');
    const policyCatalog = productionBuildReviewPolicyCatalog(projectRoot);
    for (const entry of catalogForUnits) {
      if (entry.kind !== 'custom') continue;
      const selection = customPolicySelectionFromCoverage(coverage, entry.id);
      if (
        selection === null ||
        selection.skill !== entry.skill ||
        (entry.source !== undefined && entry.source !== selection.source)
      )
        return null;
      // Resolve through the same provider-qualified catalog the reviewer
      // used.  The stored tuple chooses a selection; its stored digest is
      // never copied into the current authority side.
      const catalog = await policyCatalog({ provider: selection.provider, entry, skill: entry.skill });
      const resolved = resolveInstalledReviewPolicyCatalog({ skill: entry.skill, source: selection.source }, catalog);
      if (resolved.kind === 'failure') return null;
      const policy = {
        ...resolved.policy,
        declaredDependencies: [...new Set([...resolved.policy.declaredDependencies, ...entry.resources])],
      };
      const bundleDigest = await digestInstalledReviewPolicyBundle(policy);
      customSelections.set(entry.id, { ...selection, bundleDigest });
    }
    const contentDigests = await resolveBuildReviewCatalogContentDigests(
      projectRoot,
      catalogForUnits,
      customSelections,
    );
    if (contentDigests === undefined) return null;
    const changes = deriveChangedFileReferences(inputs.sourceSnapshot.diff ?? '');
    const units = catalogForUnits.flatMap((entry) =>
      changes.flatMap((change) =>
        change.hunks.map((hunk, index) => {
          const dependency = inputs.sourceSnapshot.hunkDependencyFingerprints?.find(
            (candidate) => candidate.path === change.path && candidate.contentHash === hunk.contentHash,
          )?.fingerprint;
          return {
            key: `${entry.id}:${change.path}:${index}:${hunk.contentHash}`,
            dependencies: [],
            references: [
              { kind: 'artifact' as const, value: change.path },
              ...(dependency === undefined ? [] : [{ kind: 'artifact' as const, value: `dependency:${dependency}` }]),
            ],
          };
        }),
      ),
    );
    if (units.length === 0) return null;
    return (
      captureBuildReviewAggregateCoverage({
        inventory: {
          scope: coverage.scope,
          base: inputs.sourceSnapshot.mergeBase,
          head: inputs.sourceSnapshot.headSha,
          units,
        },
        attempt: coverage.attempt,
        engineContentStamp: currentEngineContentStamp,
        catalog: catalogForUnits,
        contentDigests,
      }) ?? null
    );
  } catch {
    return null;
  }
}

export type RebaseOperationClassification =
  | { kind: 'clear' }
  | { kind: 'applying'; operation: RebaseOperationRecord }
  | { kind: 'outstanding-gate'; gate: StepName }
  | {
      kind: 'integrity-fault';
      gate?: StepName;
      reason: 'malformed-record' | 'missing-verdict' | 'pre-applied-unsatisfied' | 'missing-authority';
    };

/**
 * Classify the durable rebase-operation fence for resume and publication.
 * Resume may continue past a post-application failed re-judgement, while
 * publication retains the established full fence through the wrapper below.
 */
export async function classifyRebaseOperation(projectRoot: string): Promise<RebaseOperationClassification> {
  const rebase = await persistedVerdict(projectRoot, 'rebase');
  const operation = rebase?.rebaseOperation;
  if (!operation) return { kind: 'clear' };
  if (!validRebaseOperationRecord(operation)) {
    return { kind: 'integrity-fault', reason: 'malformed-record' };
  }
  if (operation.status === 'applying') return { kind: 'applying', operation };
  if (operation.status !== 'applied') {
    return { kind: 'integrity-fault', reason: 'malformed-record' };
  }

  const appliedAtTime = operation.appliedAt ?? rebase.checkedAt;
  for (const gate of operation.transition.preserved) {
    const verdict = await persistedVerdict(projectRoot, gate);
    if (!verdict) return { kind: 'integrity-fault', gate, reason: 'missing-verdict' };
    if (!verdict.satisfied) {
      return verdict.checkedAt > appliedAtTime
        ? { kind: 'outstanding-gate', gate }
        : { kind: 'integrity-fault', gate, reason: 'pre-applied-unsatisfied' };
    }
    const stamped = verdict.preservation?.gate === gate && verdict.preservation.operationId === operation.id;
    const freshRejudgement = !verdict.kickback && !verdict.preservation && verdict.checkedAt > appliedAtTime;
    if (!stamped && !freshRejudgement) {
      return { kind: 'integrity-fault', gate, reason: 'missing-authority' };
    }
  }
  return { kind: 'clear' };
}

/**
 * A rebase transition spans the gate records and conduct-state, so an
 * interrupted descriptor must be a publication fence even for consumers that
 * do not happen to read a preserved review.  This deliberately checks only
 * the durable rebase operation and its outstanding effects; individual
 * preserved-review provenance remains the responsibility of
 * `replayBoundAuthorityStillValid` above.
 */
export async function rebaseOperationPublicationBlocker(projectRoot: string): Promise<string | null> {
  const classification = await classifyRebaseOperation(projectRoot);
  if (classification.kind === 'clear') return null;
  if (classification.kind === 'applying') {
    return 'rebase transition is still applying; reconcile the persisted rebase operation before publication';
  }
  if (
    classification.kind === 'outstanding-gate' ||
    classification.reason === 'missing-verdict' ||
    classification.reason === 'pre-applied-unsatisfied'
  ) {
    return `rebase transition still has an outstanding ${classification.gate} repair or re-verification`;
  }
  if (classification.reason === 'malformed-record') {
    return 'rebase transition record is malformed or inconsistent; reconcile it before publication';
  }
  return `rebase transition preserved ${classification.gate} without its replay-bound authority`;
}

/**
 * Replay authority explains one prior judge result; it cannot outrank an
 * outstanding repair elsewhere in the verification tail.  In particular a
 * failed or kicked-back aggregate suite is newer authority for every review
 * that follows it.  Read the durable gate record rather than conduct-state:
 * a restart may see the verdict before the state sweep has selected it.
 */
async function hasOutstandingVerificationRepair(projectRoot: string): Promise<boolean> {
  const suite = await persistedVerdict(projectRoot, 'test_suite');
  return suite?.satisfied === false || suite?.kickback !== undefined;
}

const PRESERVED_GATE_ARTIFACTS: Partial<Record<StepName, string>> = {
  build_review: '.pipeline/build-review.json',
  test_suite: '.pipeline/test-suite-evidence.json',
  manual_test: '.pipeline/manual-test-results.md',
  prd_audit: PRD_AUDIT_VERDICT_PATH,
  architecture_review_as_built: AS_BUILT_VERDICT_PATH,
};

/** Re-read the same artifact and engine-owned stamp that the rebase writer
 * bound into a preservation record. A record is not authority by itself. */
/** Read the immutable identity owned by a gate's durable artifact. Shared by
 * the rebase writer and readers; conduct-session-id is intentionally not
 * replay authority because every step replaces that compatibility scalar. */
export async function currentPreservedJudgeIdentity(
  projectRoot: string,
  gate: StepName,
): Promise<{ artifactDigest: string; attemptId: string; runId: string; codeStamp: string } | null> {
  const artifactPath = PRESERVED_GATE_ARTIFACTS[gate];
  if (!artifactPath) return null;
  try {
    const artifact = await readFile(join(projectRoot, artifactPath), 'utf-8');
    if ((gate as string) === 'architecture_review_as_built') {
      const stored = await readAsBuiltVerdict(projectRoot);
      if (stored.kind !== 'present' || !stored.value.codeStamp) return null;
      return {
        artifactDigest: `sha256:${createHash('sha256').update(artifact).digest('hex')}`,
        attemptId: stored.value.attemptId,
        runId: stored.value.attemptId,
        codeStamp: stored.value.codeStamp,
      };
    }
    if (gate === 'prd_audit') {
      const stored = await readPrdAuditVerdict(projectRoot);
      if (stored.kind !== 'present' || !stored.value.codeStamp) return null;
      return {
        artifactDigest: `sha256:${createHash('sha256').update(artifact).digest('hex')}`,
        attemptId: stored.value.attemptId,
        runId: stored.value.attemptId,
        codeStamp: stored.value.codeStamp,
      };
    }
    let codeStamp: unknown;
    let runId: unknown;
    if (gate === 'manual_test') {
      const [stamp, identity] = await Promise.all([
        readFile(join(projectRoot, MANUAL_TEST_FAIL_EVIDENCE), 'utf-8'),
        readFile(join(projectRoot, MANUAL_TEST_CODE_STAMP), 'utf-8'),
      ]);
      codeStamp = (JSON.parse(stamp) as { codeStamp?: unknown }).codeStamp;
      runId = (JSON.parse(identity) as { runId?: unknown }).runId;
    } else if (gate === 'architecture_review_as_built') {
      const sidecar = await readFile(join(projectRoot, ARCHITECTURE_REVIEW_AS_BUILT_CODE_STAMP), 'utf-8');
      const parsed = JSON.parse(sidecar) as { codeStamp?: unknown; runId?: unknown };
      codeStamp = parsed.codeStamp;
      runId = parsed.runId;
    } else if (gate === 'build_review' || gate === 'test_suite') {
      const parsed = JSON.parse(artifact) as { codeStamp?: unknown; provenanceHeadSha?: unknown; lapId?: unknown };
      codeStamp = gate === 'build_review' ? parsed.codeStamp : parsed.provenanceHeadSha;
      // Build-review's lap and the suite proof's provenance head are durable,
      // source-bound judge identities. Do not substitute the mutable session.
      runId = gate === 'build_review' ? parsed.lapId : parsed.provenanceHeadSha;
    }
    if (!nonEmptyString(codeStamp) || !nonEmptyString(runId)) return null;
    const normalizedRunId = runId.trim();
    if (!normalizedRunId) return null;
    return {
      artifactDigest: `sha256:${createHash('sha256').update(artifact).digest('hex')}`,
      attemptId: normalizedRunId,
      runId: normalizedRunId,
      codeStamp,
    };
  } catch {
    return null;
  }
}

/**
 * Validate the currently stamped replay and every retained predecessor before
 * a later replay replaces the rebase operation fence.  `head` is deliberately
 * the applying replay's preimage when called from the writer: ancestry alone
 * would otherwise allow an unrelated intermediate move to be silently
 * skipped.
 */
export async function replayBoundAuthorityLinks(
  ctx: GateCodeValidityContext,
  gate: string,
  codeStamp: string,
  head = 'HEAD',
  priorOperation?: RebaseOperationRecord,
  effectiveCoverageContext?: ReviewCoverageBindingContext,
): Promise<readonly ReplayPreservationLink[] | null> {
  try {
    const preserved = await persistedVerdict(ctx.projectRoot, gate as StepName);
    if (!preserved?.satisfied || preserved.kickback || !preserved.preservation) return null;
    if (await hasOutstandingVerificationRepair(ctx.projectRoot)) return null;

    const authority = preserved.preservation;
    if (requiresReviewCoverage(gate)) {
      const coverage = await currentGateReviewCoverage(ctx.projectRoot, gate as StepName);
      const currentCoverage = await currentGateReviewCoverageBinding(
        ctx.projectRoot,
        gate as StepName,
        ctx.git,
        effectiveCoverageContext,
      );
      if (
        coverage === null ||
        currentCoverage === null ||
        compareReviewCoverage(coverage, currentCoverage).kind !== 'available'
      )
        return null;
    }
    if (
      authority.gate !== gate ||
      authority.original.codeStamp !== codeStamp ||
      !nonEmptyString(authority.original.artifactDigest) ||
      !nonEmptyString(authority.original.attemptId) ||
      !nonEmptyString(authority.original.runId) ||
      !nonEmptyString(authority.operationId) ||
      !Array.isArray(authority.relevantInputIdentities) ||
      authority.relevantInputIdentities.length === 0
    )
      return null;

    const currentIdentity = await currentPreservedJudgeIdentity(ctx.projectRoot, gate as StepName);
    if (
      !currentIdentity ||
      authority.original.artifactDigest !== currentIdentity.artifactDigest ||
      authority.original.attemptId !== currentIdentity.attemptId ||
      authority.original.runId !== currentIdentity.runId ||
      authority.original.codeStamp !== currentIdentity.codeStamp
    ) {
      return null;
    }

    const replay = authority.replay;
    if (
      !nonEmptyString(replay.preRebaseHead) ||
      !nonEmptyString(replay.mergeBase) ||
      !nonEmptyString(replay.target) ||
      !nonEmptyString(replay.completedHead) ||
      !nonEmptyString(replay.expectedTree) ||
      replay.kind === 'unproved'
    )
      return null;

    const operation = priorOperation ?? (await persistedVerdict(ctx.projectRoot, 'rebase'))?.rebaseOperation;
    if (
      !operation ||
      operation.status !== 'applied' ||
      operation.id !== authority.operationId ||
      !operation.transition.preserved.includes(gate as StepName) ||
      !sameReplay(operation.replay, replay)
    )
      return null;

    // Engine halt-record commits and other disjoint bookkeeping may be added
    // before the next re-kick. They do not sever a proven replay link.
    if ((await ctx.git(['merge-base', '--is-ancestor', replay.completedHead, head])).exitCode !== 0) return null;
    const inferredCurrent: ReplayPreservationLink = { operationId: authority.operationId, replay };
    const links = authority.links === undefined ? [inferredCurrent] : authority.links;
    if (!validReplayPreservationLinks(links)) return null;
    // A preservation chain must account for every replay. An ancestry-only
    // check would let a missing intermediate move be silently skipped.
    if (!links[0]) return null;
    // The first link must start at the original judged code stamp. An
    // ancestry-only relation could otherwise skip an unrecorded replay.
    const inputs = authority.relevantInputIdentities.map(relevantInputPath);
    if (inputs.some((path) => path === null)) return null;
    const reviewedPaths = inputs.filter((path): path is string => path !== null);
    if (
      requiresReplayPreservationGap(gate) &&
      !(await validReplayPreservationGap(
        ctx.git,
        links[0].gap,
        authority.original.codeStamp,
        links[0].replay.preRebaseHead,
        reviewedPaths,
      ))
    )
      return null;
    for (let index = 1; index < links.length; index += 1) {
      if (
        requiresReplayPreservationGap(gate) &&
        !(await validReplayPreservationGap(
          ctx.git,
          links[index]!.gap,
          links[index - 1]!.replay.completedHead,
          links[index]!.replay.preRebaseHead,
          reviewedPaths,
        ))
      )
        return null;
    }
    const finalLink = links.at(-1);
    if (!finalLink || finalLink.operationId !== authority.operationId || !sameReplay(finalLink.replay, replay))
      return null;

    for (const link of links) {
      for (const object of [
        link.replay.preRebaseHead,
        link.replay.mergeBase,
        link.replay.target,
        link.replay.completedHead,
      ]) {
        if ((await ctx.git(['cat-file', '-e', `${object}^{commit}`])).exitCode !== 0) return null;
      }
      if ((await ctx.git(['cat-file', '-e', `${link.replay.expectedTree}^{tree}`])).exitCode !== 0) return null;
      const actualTree = await ctx.git(['rev-parse', `${link.replay.completedHead}^{tree}`]);
      if (actualTree.exitCode !== 0 || actualTree.stdout.trim() !== link.replay.expectedTree) return null;
    }

    // Binding the capture-time list alone cannot notice a newly introduced
    // governing decision. Re-resolve the declared authority before the
    // replay fast-path, using the same resolver as the writer.
    const { resolveReviewInputs } = await import('./rebase.js');
    const declaredInputs = await resolveReviewInputs(ctx.projectRoot, [], true);
    const storedDecisions = inputs.filter((path): path is string => path!.startsWith('.docs/decisions/'));
    const currentDecisions = declaredInputs.filter((path) => path.startsWith('.docs/decisions/'));
    if (
      storedDecisions.length !== currentDecisions.length ||
      currentDecisions.some((path) => !storedDecisions.includes(path))
    )
      return null;
    const unchangedInputs = async (from: string, to: string): Promise<boolean> => {
      const changed = await ctx.git(['diff', '--name-only', from, to]);
      if (changed.exitCode !== 0) return false;
      const changedPaths = new Set(
        changed.stdout
          .split('\n')
          .map((path) => path.trim())
          .filter(Boolean),
      );
      return !inputs.some((path) => changedPaths.has(path!));
    };
    return (await unchangedInputs(authority.original.codeStamp, links[0].replay.preRebaseHead)) &&
      (await unchangedInputs(replay.completedHead, head))
      ? links
      : null;
  } catch {
    return null;
  }
}

async function replayBoundAuthorityStillValid(
  ctx: GateCodeValidityContext,
  gate: string,
  codeStamp: string,
  head = 'HEAD',
  effectiveCoverageContext?: ReviewCoverageBindingContext,
): Promise<boolean> {
  return (await replayBoundAuthorityLinks(ctx, gate, codeStamp, head, undefined, effectiveCoverageContext)) !== null;
}

/**
 * A satisfied gate record is not automatically a judged PASS: skip records
 * and kickback-shaped records deliberately share the durable verdict format.
 * Rebase preservation may use only a real, currently satisfied judgement.
 */
export function isApplicableOriginalPass(
  verdict: { satisfied: boolean; reason?: string; kickback?: unknown } | null | undefined,
): boolean {
  return verdict?.satisfied === true && verdict.kickback === undefined && !verdict.reason?.startsWith('skipped: ');
}

/** The identity comparison result for a SHIP-tail verdict sidecar. */
export type VerdictRunIdentity =
  | { state: 'match'; runId: string }
  | { state: 'invalidated-code-stamp'; runId: string; reason: 'gate-code-validity-rerun' }
  | {
      state: 'stale-run-identity';
      expectedRunId: string;
      foundRunId: string;
    }
  | { state: 'unstamped' };

function verdictRunIdentitySidecar(gate: StepName): string | undefined {
  switch (gate) {
    case 'prd_audit':
      return undefined;
    case 'architecture_review_as_built':
      return ARCHITECTURE_REVIEW_AS_BUILT_CODE_STAMP;
    case 'manual_test':
      return MANUAL_TEST_CODE_STAMP;
    default:
      return undefined;
  }
}

/**
 * Answers whether a SHIP-tail gate's verdict was produced by `expectedRunId`.
 *
 * A valid engine stamp is authoritative: a matching stamp is current and a
 * different stamp is a typed stale identity. PRD audit identity is retained
 * even with code-validity preservation disabled; missing, malformed, or
 * legacy sidecars for other gates deliberately remain `unstamped`, so callers
 * retain their existing mtime fallback unchanged.
 */
export async function verdictProducedByRun(
  dir: string,
  gate: StepName,
  expectedRunId: string | undefined,
  config?: Pick<HarnessConfig, 'gate_code_validity'>,
): Promise<VerdictRunIdentity> {
  if (!expectedRunId) return { state: 'unstamped' };

  if (gate === 'prd_audit') {
    const stored = await readPrdAuditVerdict(dir);
    if (stored.kind !== 'present') return { state: 'unstamped' };
    if (resolveGateCodeValidityConfig(config).enabled && stored.value.codeStamp !== null) {
      const validity = await gateVerdictStillValid(
        { projectRoot: dir, git: (await import('./rebase.js')).makeGitRunner(dir) },
        'prd_audit',
        stored.value.codeStamp,
      ).catch(() => 'rerun' as const);
      if (validity !== 'preserve') {
        return {
          state: 'invalidated-code-stamp',
          runId: stored.value.attemptId,
          reason: 'gate-code-validity-rerun',
        };
      }
    }
    return stored.value.attemptId === expectedRunId
      ? { state: 'match', runId: stored.value.attemptId }
      : { state: 'stale-run-identity', expectedRunId, foundRunId: stored.value.attemptId };
  }

  if (gate === 'architecture_review_as_built') {
    const stored = await readAsBuiltVerdict(dir);
    if (stored.kind !== 'present') return { state: 'unstamped' };
    if (resolveGateCodeValidityConfig(config).enabled && stored.value.codeStamp !== null) {
      const validity = await gateVerdictStillValid(
        { projectRoot: dir, git: (await import('./rebase.js')).makeGitRunner(dir) },
        'architecture_review_as_built',
        stored.value.codeStamp,
      ).catch(() => 'rerun' as const);
      if (validity !== 'preserve') {
        return {
          state: 'invalidated-code-stamp',
          runId: stored.value.attemptId,
          reason: 'gate-code-validity-rerun',
        };
      }
    }
    return stored.value.attemptId === expectedRunId
      ? { state: 'match', runId: stored.value.attemptId }
      : { state: 'stale-run-identity', expectedRunId, foundRunId: stored.value.attemptId };
  }

  if (!resolveGateCodeValidityConfig(config).enabled) return { state: 'unstamped' };

  const sidecar = verdictRunIdentitySidecar(gate);
  if (!sidecar) return { state: 'unstamped' };

  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, sidecar), 'utf-8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { state: 'unstamped' };
    }
    const runId = (parsed as { runId?: unknown }).runId;
    if (typeof runId !== 'string' || runId.length === 0) return { state: 'unstamped' };
    const codeStamp = (parsed as { codeStamp?: unknown }).codeStamp;
    // All SHIP verdict sidecars carry the revision the gate completed against.
    // A matching dispatch id only proves who last settled the file; it cannot
    // make an older review authority over code committed by a sibling while
    // this validator was running. Treat a known changed stamp as retryable
    // staleness before exposing either PASS evidence or manual-test FAIL rows
    // to the validation join.
    if (typeof codeStamp === 'string' && codeStamp.length > 0) {
      const validity = await gateVerdictStillValid(
        { projectRoot: dir, git: (await import('./rebase.js')).makeGitRunner(dir) },
        gate,
        codeStamp,
      ).catch(() => 'rerun' as const);
      if (validity !== 'preserve') {
        return { state: 'invalidated-code-stamp', runId, reason: 'gate-code-validity-rerun' };
      }
    }
    return runId === expectedRunId
      ? { state: 'match', runId }
      : { state: 'stale-run-identity', expectedRunId, foundRunId: runId };
  } catch {
    return { state: 'unstamped' };
  }
}

/**
 * Derive the feature's own claimed runtime surface `F` for `partitionDelta`:
 * the paths introduced/touched by the current branch relative to its
 * merge-base with the LOCAL copy of origin's default branch (no fetch — this
 * runs on the re-dispatch hot path, unlike `resolveBase`, which fetches).
 * Fails open to an empty surface (`[]`) on any discovery/compute failure —
 * that only widens `foreignSrc` at the expense of `featureSrc`, which is
 * conservative for `feature-runtime` gates (more likely to re-run, never
 * silently preserved on a real feature-surface change since `any-codetest`/
 * `all-runtime` gates don't consult `F` at all).
 */
async function deriveFeatureSurface(ctx: GateCodeValidityContext): Promise<string[]> {
  try {
    const { changedPathsBetween, originDefaultBranch } = await import('./rebase.js');
    const branch = await originDefaultBranch(ctx.git);
    if (!branch) return [];
    const baseRef = `origin/${branch}`;
    const mergeBase = await ctx.git(['merge-base', baseRef, 'HEAD']);
    if (mergeBase.exitCode !== 0) return [];
    const base = mergeBase.stdout.trim();
    if (!base) return [];
    return await changedPathsBetween(ctx.git, base, 'HEAD');
  } catch {
    return [];
  }
}

/**
 * Decide whether a judged gate's verdict — stamped with `codeStamp`, the
 * HEAD SHA it was formed against — can be trusted (`preserve`) without a
 * re-run, or must be re-judged (`rerun`), given the CURRENT HEAD.
 *
 * Decision order (each step short-circuits to `rerun`; there is exactly one
 * `preserve` exit, the final surface check — invariant C5):
 *   1. No `codeStamp` (absent/null) → `rerun` (legacy/opt-out verdicts keep
 *      governing by mtime, unaffected by this helper).
 *   2. `codeStamp` unreachable in current history (orphaned by amend/rebase/
 *      reset, or not a real object at all) → `rerun` (#766 orphan guard —
 *      never wedge on a baseline that no longer exists).
 *   3. `git diff --name-only codeStamp..HEAD` uncomputable → `rerun`.
 *   4. Partition the delta by the gate's `GATE_SURFACE` kind: surface MISS →
 *      `preserve`; surface HIT → `rerun`.
 *
 * An unknown `gate` (not in `GATE_SURFACE`) fails closed to `rerun`.
 */
/**
 * Resolve a stamped baseline through `.pipeline/rebase-rewrites.json` (written
 * by the engine's own rebase step, see `rebase-translate.ts`). Returns the
 * rewritten sha when the map knows the stamp, otherwise null. Missing or
 * unreadable map → null (fail closed: nothing explains the orphan).
 */
async function translateThroughRebaseRewrites(projectRoot: string, codeStamp: string): Promise<string | null> {
  try {
    const raw = await readFile(join(projectRoot, '.pipeline', 'rebase-rewrites.json'), 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const map = parsed as Record<string, unknown>;
    const hit = map[codeStamp];
    if (typeof hit !== 'string' || hit.length === 0 || hit === codeStamp) return null;
    return resolveThroughMap(codeStamp, map as Record<string, string>);
  } catch {
    return null;
  }
}

export async function gateVerdictStillValid(
  ctx: GateCodeValidityContext,
  gate: string,
  codeStamp: string | null | undefined,
  head = 'HEAD',
  effectiveCoverageContext?: ReviewCoverageBindingContext,
): Promise<GateVerdictValidity> {
  if (!codeStamp) return 'rerun';

  const surface = GATE_SURFACE[gate];
  if (!surface) return 'rerun';

  // A valid replay record proves that the original review's feature
  // contribution was reproduced byte-for-byte. It precedes the old path
  // comparison, which cannot distinguish an upstream edit in the same file
  // from a changed replay contribution.
  if (await replayBoundAuthorityStillValid(ctx, gate, codeStamp, head, effectiveCoverageContext)) return 'preserve';

  const ancestry = await ctx.git(['merge-base', '--is-ancestor', codeStamp, head]);
  let diffRange = `${codeStamp}..${head}`;
  if (ancestry.exitCode !== 0) {
    // The stamped baseline is not in the current history. That is the #766
    // fail-closed case (an amend/reset orphaned it) UNLESS the engine's own
    // `rebase` step rewrote it: `.pipeline/rebase-rewrites.json` records every
    // old→new sha the play-forward produced. A stamp that translates to a
    // reachable rewritten commit is the same reviewed content replayed onto a
    // new base, so the verdict is judged on the tree delta between the
    // stamped tree and HEAD (which surfaces the base's own changes as foreign
    // paths for the partition below). Anything the map cannot explain stays
    // fail-closed.
    const translated = await translateThroughRebaseRewrites(ctx.projectRoot, codeStamp);
    if (translated === null) return 'rerun';
    const translatedAncestry = await ctx.git(['merge-base', '--is-ancestor', translated, head]);
    if (translatedAncestry.exitCode !== 0) return 'rerun';
    diffRange = `${codeStamp} ${head}`;
  }

  const diffResult = await ctx.git(['diff', '--name-only', ...diffRange.split(' ')]);
  if (diffResult.exitCode !== 0) return 'rerun';

  const delta = diffResult.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const F =
    surface === 'feature-runtime' ||
    surface === 'feature-codetest' ||
    surface === 'feature-runtime-or-prd-inputs' ||
    surface === 'feature-runtime-or-coverage-inputs' ||
    surface === 'feature-prd-inputs' ||
    surface === 'feature-coverage-inputs' ||
    surface === 'all-runtime'
      ? await deriveFeatureSurface(ctx)
      : [];

  const { test, featureSrc, foreignSrc } = partitionDelta(delta, F);

  let isSurfaceMiss: boolean;
  switch (surface) {
    case 'feature-runtime':
      isSurfaceMiss = featureSrc.length === 0;
      break;
    case 'feature-codetest':
      // Fail closed on an underivable surface. `deriveFeatureSurface` fails
      // open to `[]`, which would make every path "foreign" and preserve a
      // verdict across a real feature-surface change (e.g. a kickback fix
      // commit). With no F to compare against, fall back to 'any-codetest'
      // semantics: any code/test delta re-runs.
      isSurfaceMiss =
        F.length === 0
          ? test.length === 0 && featureSrc.length === 0 && foreignSrc.length === 0
          : featureSrc.length === 0 && featureTestPaths(delta, F).length === 0;
      break;
    case 'feature-runtime-or-prd-inputs':
    case 'feature-runtime-or-coverage-inputs':
      isSurfaceMiss =
        projectGateSurfaces(delta, F, await (await import('./rebase.js')).resolveReviewInputs(ctx.projectRoot, delta))[
          surface
        ].matchedPaths.length === 0;
      break;
    // Outside a rebase, a feature-owned code change is the feature's own new
    // work (e.g. a kickback fix), so document-bound gates still re-judge it.
    // Only the post-rebase classifier narrows them to document inputs.
    case 'feature-prd-inputs':
    case 'feature-coverage-inputs': {
      const withRuntime =
        surface === 'feature-prd-inputs' ? 'feature-runtime-or-prd-inputs' : 'feature-runtime-or-coverage-inputs';
      isSurfaceMiss =
        projectGateSurfaces(delta, F, await (await import('./rebase.js')).resolveReviewInputs(ctx.projectRoot, delta))[
          withRuntime
        ].matchedPaths.length === 0;
      break;
    }
    case 'all-runtime':
      isSurfaceMiss = featureSrc.length === 0 && foreignSrc.length === 0;
      break;
    case 'any-codetest':
      isSurfaceMiss = test.length === 0 && featureSrc.length === 0 && foreignSrc.length === 0;
      break;
    default:
      return 'rerun';
  }

  return isSurfaceMiss ? 'preserve' : 'rerun';
}
