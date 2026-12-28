import { writeFile, access, readFile, readdir, mkdir, rename, rm, symlink } from 'node:fs/promises';
import { renderRemediationPromptProjection } from './remediation-projection.js';
import { MISSING_PIPELINE_ROOT_WARNING } from './pr-body-region-store.js';
import { createHash, randomUUID } from 'node:crypto';
import { execa } from 'execa';
import { isUtf8 } from 'node:buffer';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type {
  InvokeOptions,
  InvokeResult,
  LLMProvider,
  ProviderExitFacts,
  ProviderStreamCandidateObserver,
  ProviderStreamObservation,
} from '../execution/llm-provider.js';
import { formatProviderExitFacts } from '../execution/provider-diagnostics.js';
import { ModelAvailability, selectFallbackLadder } from './model-availability.js';
import {
  DEFAULT_PROVIDER,
  CLAUDE_DISPLAY_NAME,
  CODEX_DISPLAY_NAME,
  ProviderCapabilityUnsupportedError,
  findBuiltInProviderDescriptor,
  requireProviderCapability,
  type BuiltInProviderId,
  type ProviderWith,
  type ReviewPolicyCatalogDiscovery,
} from '../execution/provider-catalog.js';
import { redactSafetyText } from './safety-diagnostics.js';
import type { WorktreeLifecycleQueue } from './worktree.js';
import type { StepName, ConductState, ComplexityTier, ExecutionContext, RunMode } from '../types/index.js';
import {
  admitBuildReviewCustomSourceRegions,
  compareBuildReviewCitedSourceRegions,
} from './build-review-source-region-admission.js';
import { BuildReviewScopeSource } from './build-review-scope-source.js';
import type { HarnessConfig, EffortLevel, BuildReviewRubricId } from '../types/config.js';
import { prdAuditScopeProjection } from './prd-audit-routing.js';
import {
  REMEDIATION_PLAN_SCHEMA,
  renderRemediationPlanShape,
  validateRemediationPlan,
} from './remediation-plan-contract.js';
import { persistRemediationPlan, type RemediationPlanStoreFilesystem } from './remediation-plan-store.js';
import type {
  CitationJudgementDispatchResult,
  ComplexityAssessment,
  RemediationClosureJudgementDispatchResult,
  StepRunner,
  StepRunResult,
  StepRunOptions,
} from './step-runner-types.js';
import { listCommitsWithTrailers } from './autoheal.js';
import { readOperatorReseals } from './protected-artifact-seal.js';
import { parseScopeTrailers } from './scope-trailer.js';
import { ALL_STEPS, buildStepRegistry, getStepDefinition, SHIP_VALIDATOR_STEPS, tryGetStepIndex } from './steps.js';
import {
  resolveStepConfig,
  phaseForStep,
  resolveProviderPreparationTimeoutMinutes,
  resolvePreferredProviderNativeStepConfig,
  type ResolvedStepConfig,
} from './resolved-config.js';
import { classifySignal, hasInsufficientInfo, type Signal } from './complexity.js';
import { emitAcceptedScopedReplayAssignment } from './rebase.js';
import type {
  ResolutionContext,
  ResolutionAttempt,
  SetupFailureContext,
  SetupFailureAttempt,
  CiFailureContext,
  CiFailureAttempt,
} from './rebase.js';
import type { CiRepairDiagnosticReason } from '../types/events.js';
import { makeGitRunner, type GitRunner } from './rebase.js';
import { resolveFeaturePlanPath, splitStoryBlocks, selectFeaturePlan } from './artifacts.js';
import { pipelinePathFor } from './child-context.js';
import { runPlanReview } from './plan-review-runner.js';
import { resolvePlanStoriesPath } from './plan-stories-reference.js';
import { loadSliceTopology } from './slice-topology.js';
import { resolveActiveChild, type ActiveChildResolution } from './child-cursor.js';
import { resolveExecutionChild } from './routing/execution-child.js';
import { readRouteRecord } from './routing/route-record-store.js';
import { assertNever } from './routing/route-types.js';
import { PREREQUISITE_CLAIM_SCHEMA } from './routing/prerequisite-claim.js';
import { REBASE_REGRADE_SKILL } from './rebase-regrade-judgement.js';
import { RESIDUE_ROUTING_CALL_MEMBER } from './routing/residue-routing-call.js';
import {
  DONE_WHEN_CITATION_JUDGEMENT_SCHEMA,
  validateCitationJudgementOutput,
  type CitationJudgementInput,
} from './done-when-citation-judgement.js';
import {
  REMEDIATION_CLOSURE_JUDGEMENT_SCHEMA,
  validateRemediationClosureOutput,
  type RemediationClosureInput,
} from './remediation-closure-judgement.js';
import { engineContentStamp } from './engine-version-id.js';
import { reviewCoverageEngineIdentity } from './review-coverage-engine-identity.js';
import { resolveHarnessRoot } from './install-freshness.js';
import { resolveSkillName } from './skill-names.js';
import {
  BUILD_REVIEW_RUBRIC_IDS,
  fingerprintBuildReviewRubricPolicy,
  getBuildReviewRubricDescriptor,
  readBuildReviewRubricSkill,
} from './build-review-registry.js';
import { currentCommitSha } from './project-prelude.js';
import { resolveGateCodeValidityConfig, resolveProviderDeadTurnConfig } from './config.js';
import {
  assembleBuildReviewInputs,
  TestSuiteProofError,
  type BuildReviewFrozenInputs,
  type BuildReviewInputOptions,
} from './build-review-inputs.js';

/** The routed-host overlay, when present, owns build_review's child-local base. */
export function resolveBuildReviewExecutionChild(
  cursor: ActiveChildResolution,
  slug: string,
): { readonly childBase: NonNullable<BuildReviewInputOptions['childBase']>; readonly isLeaf: boolean } | undefined {
  const execution = resolveExecutionChild(cursor, slug);
  switch (execution.source) {
    case 'cursor':
    case 'routed-host':
    case 'revalidating':
      return {
        childBase: { slug, child: execution.target.child },
        isLeaf: execution.target.isLeaf,
      };
    case 'none':
    case 'refused':
      return undefined;
  }
  return assertNever(execution);
}

import {
  composeContainmentAdvisoryOutput,
  runContainmentFloor,
  renderContainmentFloorReport,
  type ContainmentFloorReport,
} from './per-task-commit-floor.js';
import {
  DEFAULT_TEST_QUALITY_MAX_PROJECTION_BYTES,
  resolveBuildReviewConfig,
  type ResolvedBuildReviewRubricPolicy,
} from './resolved-config.js';
import {
  captureBuildReviewAggregateCoverage,
  resolveBuildReviewCatalogContentDigests,
} from './build-review-aggregate-coverage.js';
import type { ResolvedBuildReviewCatalogEntry, ResolvedBuildReviewCustomCatalogEntry } from './resolved-config.js';
import { fingerprintBuildReviewPolicyDeclaration, type InstalledReviewSkill } from './build-review-policy.js';
import {
  projectBuildReviewCustomReviewerScope,
  resolveInstalledReviewPolicyCatalog,
  ReviewPolicyCatalogError,
} from './build-review-policy-resolver.js';
import {
  renderBuildReviewSeverityDefinitions,
  renderRubricContractShape,
  type RubricContractDescriptor,
} from './build-review-contract.js';
import {
  captureInstalledReviewPolicyBundle,
  resolveReviewPolicyPackageReference,
  type CapturedReviewPolicyBundle,
} from './build-review-policy-bundle.js';
import {
  evaluateBuildReviewPolicyPreflight,
  parseBuildReviewPolicyRuntimeUnsupportedResponse,
  renderBuildReviewPolicyContract,
  renderBuildReviewPolicyUnsupportedDiagnostic,
} from './build-review-policy-contract.js';
import { classifyBuildReviewPolicyIncompatibility, type BuildReviewLapId } from './build-review-domain.js';
import { retainBuildReviewRejectedResponse } from './build-review-rejection-retention.js';
import {
  discoverClaudeReviewPolicies,
  type ClaudeMetadataCommand,
  type ClaudeReviewPolicyFilesystem,
} from './build-review-policy-claude.js';
import {
  createCodexAppServerTransport,
  listCodexInstalledReviewSkills,
  type CodexAppServerTransport,
} from './build-review-policy-codex.js';
import { renderBuildReviewFrozenInputScope } from './build-review-materialization.js';
import { probeReadOnlyReviewCapability, type ReadOnlyReviewCapability } from './build-review-read-only-capability.js';
import { BUILD_REVIEW_ENGINE_OWNED_LAP_WRITES } from './build-review-input-integrity.js';
import { BuildReviewLapGate } from './build-review-lap-gate.js';
import {
  canonicalizeBuildReviewCustomFindingIdentity,
  canonicalizeBuildReviewFindingIdentity,
  stampBuildReviewCustomJudgedResult,
  type BuildReviewCustomFindingIdentity,
  type BuildReviewFindingIdentity,
} from './build-review-finding-identity.js';
import {
  coordinateBuildReviewRubrics,
  emitBuildReviewCacheDiscard,
  type BuildReviewCoordinationEngineIdentity,
  type BuildReviewRubricSkillDigest,
  buildReviewCandidateScopeResolutionContext,
  stampBuildReviewDispatchedCandidate,
  validateBuildReviewDispatchedResult,
  type BuildReviewDispatchableRubric,
} from './build-review-coordinator.js';
import type { ConductorEventEmitter } from './conductor-event-emitter.js';
import {
  classifyBuildReviewCacheLookup,
  readBuildReviewCacheEntry,
  tryWriteBuildReviewCacheEntry,
  writeBuildReviewCacheEntry,
  type BuildReviewCacheSemanticIdentity,
} from './build-review-cache.js';
import {
  BUILD_REVIEW_POLICY_MATERIAL_DIRECTORY,
  parseBuildReviewCustomArtifactMember,
  parseBuildReviewBranchArtifact,
  buildReviewRubricPromptPath,
  readBuildReviewBranchArtifact,
  writeBuildReviewBranchArtifact,
  type BuildReviewBranchArtifact,
  type BuildReviewBranchArtifactWrite,
  type BuildReviewBranchProvenance,
  type BuildReviewCustomArtifactMember,
  type BuildReviewReplayCarriedHunk,
} from './build-review-artifacts.js';
import {
  joinBuildReviewRubricOutcomes,
  projectBuildReviewAggregateSources,
  type BuildReviewAggregate,
  type BuildReviewBlockingLapLimit,
  type BuildReviewEffectiveVerdict,
} from './build-review-aggregate.js';
import {
  captureReviewCoverage,
  compareReviewCoverageUnits,
  joinReviewCoverage,
  type ReviewCoverage,
} from './review-coverage.js';
import {
  blockingBuildReviewRubrics,
  buildReviewBlockingLapLimits,
  lapLimitedBuildReviewRubrics,
  lapLimitedFindingsByRubric,
  readBuildReviewBlockingLaps,
  recordBuildReviewBlockingLaps,
} from './build-review-blocking-laps.js';
import {
  buildReviewLiveActSourceIds,
  buildReviewPolicyIdentity,
  buildReviewScopeDeclarationFingerprint,
  buildReviewTestScopeUnknownSources,
  decideBuildReviewReviewScope,
  hasUnappliedLiveSourceWithoutCurrentHunk,
  settledBuildReviewHunks,
  type BuildReviewSettledHunkFinding,
} from './build-review-review-frontier.js';
import { deriveChangedFileReferences } from './build-review-projections.js';
import { buildReviewScopeCandidateIdentityKey } from './build-review-scope-identity.js';
import { BuildReviewDispositionStore, matchesBuildReviewDisposition } from './build-review-dispositions.js';
import {
  buildReviewConfidenceFloors,
  buildReviewSeverityThresholds,
  buildReviewThresholds,
  resolveBuildReviewFeatureIdentity,
  resolveEffectiveBuildReviewVerdict,
  type BuildReviewEffectiveResolution,
} from './build-review-effective.js';
import {
  persistBuildReviewSuppressions,
  projectBuildReviewAdvisoryEntries,
  projectBuildReviewSuppressionEntries,
} from './build-review-suppression-history.js';
import { bumpMechanicalFaultsInLedger, MAX_MECHANICAL_FAULTS_BUILD_REVIEW } from './kickback-ledger.js';
import { readVerdict } from './gate-verdicts.js';

import {
  deriveBuildReviewInfrastructureFailureReason,
  deriveBuildReviewScopeIncompleteFault,
  buildReviewFindingReferenceContext,
  diagnoseBuildReviewCustomReviewerPayloadRejection,
  diagnoseBuildReviewJudgedResultRejection,
  makeBuildReviewDispatchFailure,
  parseBuildReviewLapId,
  parseBuildReviewCustomReviewerPayload,
  parseBuildReviewJudgedResult,
  parseBuildReviewRubricResult,
  renderBuildReviewJudgedResultRejection,
  renderBuildReviewUnresolvedSkillRemedy,
  isBelowSeverityThreshold,
  type BuildReviewCustomFinding,
  type BuildReviewFinding,
  type BuildReviewRubricResult,
} from './build-review-domain.js';
import {
  buildReviewSeverityThresholdPolicies,
  finalizedBuildReviewSourceIds,
  RemediationCaseStore,
} from './remediation-case-store.js';
import { buildReviewRubricPromptView, type BuildReviewRubricProjection } from './build-review-projections.js';
import {
  classifyTautologyPaths,
  deriveRemovalMaintenanceSelectors,
  materializeTautologyPreflight,
  type TautologyScopedRunResult,
} from './build-review-test-quality-preflight.js';
import {
  defaultBuildReviewScopedLauncher,
  runBuildReviewScopedCommand,
  type BuildReviewScopedLauncher,
} from './build-review-scoped-run.js';
import { resolveProviderModelPolicy, type ProviderModelPolicy } from './provider-model-policy.js';
import type { ProviderSessionScope, ProviderSessionStore } from './provider-session.js';
import { prepareShipValidatorFallbackCheckout } from './routing/host-region-entry.js';
import {
  buildProviderAttemptMetadata,
  executeProviderCandidates,
  executeAuxiliaryProviderCandidates,
  prepareNativeManagedGhObservation,
  type ExecuteProviderCandidatesInput,
  type ProviderExecutionResult,
  type ProviderExecutionContext,
  type WithCandidateSafety,
} from './provider-execution.js';
import { runAuxiliaryGroupBranches } from './group-core.js';
import { ProviderRuntimeSet } from './provider-runtime.js';
import { normalizeProviderSelection } from './provider-selection.js';
import { UNKNOWN_MANAGED_GH_OBSERVATION_COVERAGE } from '../execution/managed-session-preparation.js';
import type { VerifierDispatchResult } from './attribution-lane.js';
import { renderSkillInvocation, renderAuxiliarySkillInvocation, STEP_SKILL_INVOCATIONS } from './skill-invocation.js';
import { resolveCustomStepSkill } from './skill-resolver.js';
import { createHeartbeatPulse } from './step-heartbeat.js';
import {
  createProviderLifecycleSupervisor,
  systemProviderLifecycleTimer,
  type ProviderLifecycleHaltedResult,
  type ProviderLifecycleTimer,
} from './provider-lifecycle.js';
import { createProviderLifecycleEpisodeStore, type ProviderLifecycleEpisodeStore } from './provider-lifecycle-store.js';
import { DeadTurnMonitor, type DeadTurnMonitorOptions } from './dead-turn-monitor.js';
import { createProcessTreeCpuSampler, type ProcessTreeCpuSampler } from './process-tree-cpu.js';
import { DEFAULT_PROVIDER_STREAM_MIN_INTERVAL_MS as CONFIGURED_PROVIDER_STREAM_MIN_INTERVAL_MS } from './config.js';
import { parseFinishPrProseJudgment } from './finish-pr-prose-judgment.js';
import { resolvePlanPatternSource } from './plan-pattern-source.js';
import { runCopyEquivalence } from './copy-equivalence.js';
import { renderAsBuiltPolicyPrompt, resolveAsBuiltPolicy, type AsBuiltPolicyConfig } from './as-built-policy.js';
import {
  AS_BUILT_VERDICT_SCHEMA,
  AS_BUILT_VERDICT_CONTRACT_VERSION,
  hasCompleteAsBuiltCoverage,
  renderAsBuiltVerdictShape,
  resolveAsBuiltReferences,
  stampAsBuiltFindingIds,
  validateAsBuiltVerdict,
} from './as-built-contract.js';
import {
  AS_BUILT_PROJECTION_VERSION,
  buildAsBuiltProjection,
  renderAsBuiltProjection,
  type AsBuiltProjection,
} from './as-built-projection.js';
import { persistAsBuiltVerdict, readAsBuiltVerdict } from './as-built-verdict-store.js';
import {
  PRD_AUDIT_JUDGMENT_SCHEMA,
  PRD_AUDIT_JUDGMENT_CONTRACT_VERSION,
  renderPrdAuditJudgmentShape,
  toReviewerShapedPrdAuditJudgment,
  validatePrdAuditJudgment,
} from './prd-audit-contract.js';
import {
  PRD_AUDIT_PROJECTION_VERSION,
  selectPrdAuditAssignment,
  type PrdAuditAssignment,
  type PrdAuditDependencyReference,
  type PrdAuditProjection,
} from './prd-audit-projection.js';
import { buildPrdAuditProjection } from './prd-audit-projection-runtime.js';
import type { ReviewGate } from './review-admission.js';
import {
  admitReviewDispatch,
  confirmReviewSettlement,
  renderReviewHistoryFault,
  resolveReviewFeatureSlug,
  reviewHistoryFault,
  type ReviewDispatchAdmission,
  type ReviewHistoryFault,
} from './review-evidence.js';
import {
  persistPrdAuditVerdict,
  PrdAuditVerdictPersistenceError,
  readPrdAuditVerdict,
  hasSettledPrdAuditJudgment,
  type PersistedPrdAuditVerdict,
  type PrdAuditVerdictEvidence,
} from './prd-audit-verdict-store.js';

/** A reviewer-gate result carrying one structured review-history refusal. */
function reviewHistoryFaultResult(gate: ReviewGate, fault: ReviewHistoryFault): StepRunResult {
  const reason = renderReviewHistoryFault(fault);
  const gateFault = { kind: 'review-history' as const, reason, reviewHistory: fault };
  return {
    success: false,
    output: reason,
    ...(gate === 'prd_audit' ? { prdAuditFault: gateFault } : { asBuiltFault: gateFault }),
  };
}

/**
 * Prior reviewer context above its byte ceiling is unavailable history, never
 * trimmed input.  Other projection faults keep their existing handling.
 */
async function reviewHistoryOverLimit(
  projectDir: string,
  gate: ReviewGate,
  source: 'history' | 'findings' | 'widening' | undefined,
  admission: ReviewDispatchAdmission,
  featureDesc: string | undefined,
  actual: number | undefined,
  limit: number | undefined,
): Promise<ReviewHistoryFault | undefined> {
  // Direct/legacy callers that never completed the proven-creation admission
  // transaction retain their projection's ordinary input-fault semantics.
  if (admission.kind === 'unenforced') return undefined;
  // Corrupt history has no meaningful byte count, but it is still review
  // history and must take the structured needs-human path.
  if (source === undefined) return undefined;
  const slug =
    admission.kind === 'admitted'
      ? admission.slug
      : await resolveReviewFeatureSlug(projectDir, featureDesc || undefined);
  return reviewHistoryFault({
    slug: slug ?? basename(projectDir),
    gate,
    source,
    cause: actual === undefined || limit === undefined ? 'unreadable' : 'over-limit',
    generation: admission.kind === 'admitted' ? admission.generation : 0,
    actual,
    limit,
  });
}

function sha256(value: string): string {
  return `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
}

/**
 * The PRD-audit projection, not reviewer prose, supplies the complete replay
 * inventory. Every criterion remains bound to the concrete source inputs
 * that caused the audit. Source builds use a digest of the executing engine
 * tree; an unreadable identity is not replay authority.
 */
export async function prdAuditReviewCoverage(projection: PrdAuditProjection, feature: string) {
  const engineStamp = await reviewCoverageEngineIdentity(import.meta.url);
  if (engineStamp === undefined) return {};
  // Replay can move an unchanged test or foreign file into the base. The
  // criterion assignment below already carries every implementation,
  // requirement, and task-evidence identity the audit may rely on; binding
  // the presentation projection as well would turn that bookkeeping-only move
  // into a full re-audit despite an identical reviewed unit inventory.
  const unassignable = projection.assignment.unassignableImplementation ?? [];
  const unassignableUnitKey = 'unassignable-implementation';
  const units = projection.criteria.map((criterion) => {
    const unit = projection.assignment.units.find((candidate) => candidate.criterionId === criterion.id);
    const dependencies = unit?.dependencies ?? [];
    const paths = dependencies.flatMap((dependency) =>
      dependency.kind === 'implementation' || dependency.kind === 'requirement' ? [dependency.path] : [],
    );
    return {
      key: `criterion:${criterion.id}`,
      // ReviewCoverage dependencies model edges to other coverage-unit keys.
      // PRD assignment dependencies are evidence identities, so retain them as
      // engine-owned references instead of manufacturing unresolved unit edges.
      // Any changed implementation with no owning criterion invalidates the
      // whole audit.  Model it as a common coverage unit rather than relying
      // on a later runner widening check: replay classification can otherwise
      // preserve the old authority before that later check runs.
      dependencies: unassignable.length === 0 ? [] : [unassignableUnitKey],
      references: [
        ...new Set(paths),
        ...dependencies.map((dependency) => `dependency:${sha256(prdDependencyIdentity(dependency))}`),
      ].map((path) => ({ kind: 'artifact' as const, value: path })),
    };
  });
  if (unassignable.length > 0) {
    units.push({
      key: unassignableUnitKey,
      dependencies: [],
      references: [
        {
          kind: 'artifact' as const,
          value: `unassignable:${sha256(
            JSON.stringify(
              [...unassignable]
                .map(({ path, digest }) => [path, digest] as const)
                .sort(([left], [right]) => left.localeCompare(right)),
            ),
          )}`,
        },
      ],
    });
  }

  return {
    reviewCoverageInventory: {
      scope: { feature },
      base: projection.changes.base,
      head: projection.changes.head,
      units,
    },
    reviewCoverageAuthority: {
      engineContentStamp: engineStamp,
      bundle: 'prd-audit-typed',
      policyDigest: sha256(
        JSON.stringify({ projection: PRD_AUDIT_PROJECTION_VERSION, contract: PRD_AUDIT_JUDGMENT_CONTRACT_VERSION }),
      ),
      sourceDigest: sha256(JSON.stringify(units)),
      projectionVersion: `v${PRD_AUDIT_PROJECTION_VERSION}`,
      contractVersion: PRD_AUDIT_JUDGMENT_CONTRACT_VERSION,
    },
  };
}

function prdDependencyIdentity(reference: PrdAuditDependencyReference): string {
  return reference.kind === 'criterion'
    ? `criterion\u0000${reference.id}\u0000${reference.digest}`
    : reference.kind === 'requirement'
      ? `requirement\u0000${reference.path}\u0000${reference.requirementId}\u0000${reference.digest ?? ''}`
      : reference.kind === 'task-evidence'
        ? `task-evidence\u0000${reference.taskId}\u0000${reference.digest}`
        : `implementation\u0000${reference.path}\u0000${reference.digest}`;
}

function prdDependencySubject(reference: PrdAuditDependencyReference): string {
  return reference.kind === 'criterion'
    ? `criterion\u0000${reference.id}`
    : reference.kind === 'requirement'
      ? `requirement\u0000${reference.path}\u0000${reference.requirementId}`
      : reference.kind === 'task-evidence'
        ? `task-evidence\u0000${reference.taskId}`
        : `implementation\u0000${reference.path}`;
}

/**
 * Only engine-stored assignment inventories can narrow a later audit.  The
 * comparison deliberately treats additions, removals, malformed history and
 * changed dependencies which no longer exist as a full audit: a partial
 * judgment cannot manufacture a retained criterion.
 */
function changedPrdAuditDependencies(
  prior: PersistedPrdAuditVerdict | undefined,
  current: PrdAuditAssignment,
): readonly PrdAuditDependencyReference[] | undefined {
  const old = prior?.assignment;
  if (old === undefined || old.version !== current.version || old.units.length !== current.units.length)
    return undefined;
  const priorUnassignable = new Map((old.unassignableImplementation ?? []).map((entry) => [entry.path, entry.digest]));
  const currentUnassignable = new Map(
    (current.unassignableImplementation ?? []).map((entry) => [entry.path, entry.digest]),
  );
  if (
    priorUnassignable.size !== currentUnassignable.size ||
    [...currentUnassignable].some(([path, digest]) => priorUnassignable.get(path) !== digest)
  )
    return undefined;
  const oldByCriterion = new Map(old.units.map((unit) => [unit.criterionId, unit]));
  const changed: PrdAuditDependencyReference[] = [];
  for (const unit of current.units) {
    const before = oldByCriterion.get(unit.criterionId);
    if (before === undefined) return undefined;
    const priorDependencies = new Set(before.dependencies.map(prdDependencyIdentity));
    const currentDependencies = new Set(unit.dependencies.map(prdDependencyIdentity));
    // Propagate only the dependency that changed. Adding every dependency of
    // an affected unit would turn a shared-but-unchanged requirement into an
    // accidental whole-audit trigger.
    const added = unit.dependencies.filter((dependency) => !priorDependencies.has(prdDependencyIdentity(dependency)));
    // A digest replacement has the same stable subject and is represented by
    // its new identity above. A genuinely removed subject is unassignable.
    if (
      before.dependencies.some(
        (dependency) =>
          !currentDependencies.has(prdDependencyIdentity(dependency)) &&
          !unit.dependencies.some((candidate) => prdDependencySubject(candidate) === prdDependencySubject(dependency)),
      )
    )
      return undefined;
    changed.push(...added);
  }
  return changed;
}

function supportingReferencesForAssignment(
  assignment: PrdAuditAssignment,
  ids: ReadonlySet<string>,
): readonly PrdAuditDependencyReference[] {
  return assignment.units
    .filter((unit) => ids.has(unit.criterionId))
    .flatMap((unit) => unit.dependencies)
    .filter(
      (reference, index, all) =>
        all.findIndex((candidate) => prdDependencyIdentity(candidate) === prdDependencyIdentity(reference)) === index,
    );
}

/** Engine-owned replay authority for a complete as-built judgment. */
export async function asBuiltReviewCoverage(projection: AsBuiltProjection, feature: string, codeStamp: string | null) {
  const engineStamp = await reviewCoverageEngineIdentity(import.meta.url);
  if (engineStamp === undefined) return {};
  // Obligations and their content-bound references are the architecture
  // review's complete source inventory. Diff excerpts are reviewer context,
  // not an independent authority input: replay can rewrite their base/head
  // topology without changing any obligation.
  const units = projection.assignment.obligations.map((obligation) => ({
    key: obligation.key,
    dependencies: [],
    references:
      obligation.references.length > 0
        ? obligation.references.map((reference) => ({
            kind: 'artifact' as const,
            value: `${reference.path}@${reference.digest ?? 'unbound'}`,
          }))
        : [{ kind: 'artifact' as const, value: '<global>' }],
  }));
  const head = codeStamp ?? 'unavailable-head';
  return {
    reviewCoverageInventory: {
      scope: { feature },
      base: head,
      head,
      units,
    },
    reviewCoverageAuthority: {
      engineContentStamp: engineStamp,
      bundle: 'architecture-review-as-built',
      policyDigest: sha256(JSON.stringify(projection.policy)),
      sourceDigest: sha256(JSON.stringify(units)),
      projectionVersion: `v${AS_BUILT_PROJECTION_VERSION}`,
      contractVersion: AS_BUILT_VERDICT_CONTRACT_VERSION,
    },
  };
}

/**
 * Build-review artifacts are written by several coordinator paths.  Keep the
 * replay inventory at that single writer boundary so a successful built-in or
 * installed rubric cannot accidentally become a legacy authority merely
 * because it travelled through a cache, empty-scope, or post-processing path.
 */
async function withBuildReviewCoverage(
  artifact: BuildReviewBranchArtifactWrite,
  inputs: BuildReviewFrozenInputs,
  _engineStamp: string,
  feature: string,
  child?: import('./child-context.js').ChildId,
): Promise<BuildReviewBranchArtifactWrite> {
  const successful = artifact.result.kind === 'judged' && artifact.result.verdict === 'PASS';
  const changes = deriveChangedFileReferences(inputs.sourceSnapshot.diff ?? '');
  const units = changes.flatMap((change) =>
    change.hunks.map((hunk, index) => {
      const dependency = inputs.sourceSnapshot.hunkDependencyFingerprints?.find(
        (entry) => entry.path === change.path && entry.contentHash === hunk.contentHash,
      )?.fingerprint;
      return {
        key: `${artifact.rubric}:${change.path}:${index}:${hunk.contentHash}`,
        // Dependency identities are content-bound inputs, not other review
        // units. Keep them as a second engine-owned reference so the generic
        // coverage grammar can compare them without treating a fingerprint as
        // a nonexistent unit key.
        references: [
          { kind: 'artifact' as const, value: change.path },
          ...(dependency === undefined ? [] : [{ kind: 'artifact' as const, value: `dependency:${dependency}` }]),
        ],
      };
    }),
  );
  // A header-only diff has a changed path but no reviewable hunk. It is valid
  // review input for the existing branch artifact contract, but cannot form a
  // complete replay-coverage inventory (which requires at least one unit).
  if (!successful || units.length === 0 || artifact.reviewCoverage !== undefined) return artifact;
  const stampedEngine = await reviewCoverageEngineIdentity(import.meta.url);
  if (stampedEngine === undefined) return artifact;
  const policyIdentity =
    artifact.reviewScope && !('kind' in artifact.reviewScope) ? artifact.reviewScope.policyIdentity : 'full-review';
  return {
    ...artifact,
    reviewCoverage: {
      scope: {
        feature,
        ...(child === undefined ? {} : { child: String(child) }),
      },
      base: inputs.sourceSnapshot.mergeBase,
      head: inputs.sourceSnapshot.headSha,
      units,
    },
    reviewCoverageAuthority: {
      engineContentStamp: stampedEngine,
      bundle: `build-review:${artifact.rubric}`,
      policyDigest: sha256(policyIdentity),
      sourceDigest: inputs.sourceSnapshot.contentDigest,
      projectionVersion: 'build-review-projection-v1',
      contractVersion: 'build-review-artifact-v2',
    },
  };
}

// Autonomous steps run in Claude's `-p` (print) mode with
// --dangerously-skip-permissions. Completion is enforced by the conductor's
// post-step completion gate + retry budget (see Conductor.run), matching the
// bash conductor's reliability pattern: a single print-mode turn may exit
// before the work is truly done, but the conductor retries on miss up to
// `maxRetries` times before falling into the recovery menu.
const AUTONOMOUS_STEPS: Set<StepName> = new Set([
  'bootstrap',
  'memory',
  'assess',
  'worktree',
  'acceptance_specs',
  'build',
  'remediate', // conductor-dispatched gap-remediation planner — runs unattended
]);

/** Default hard floor for live provider-stream observation emission. */
export const DEFAULT_PROVIDER_STREAM_MIN_INTERVAL_MS = CONFIGURED_PROVIDER_STREAM_MIN_INTERVAL_MS;

/** Slow cadence for unchanged provider-stream observations. */
export const DEFAULT_PROVIDER_STREAM_HEARTBEAT_MS = 5 * 60_000;

/** Resolve the optional provider-stream cadence, rejecting non-positive values. */
export function resolveProviderStreamMinIntervalMs(config: HarnessConfig | undefined): number {
  const value = config?.provider_stream?.min_interval_ms;
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_PROVIDER_STREAM_MIN_INTERVAL_MS;
}

export function createProviderStreamThrottle<T>(
  emit: (observation: T) => void,
  options: { minIntervalMs: number; heartbeatMs?: number; now?: () => number },
): ((observation: T) => void) & { flush: () => void; heartbeat: () => void } {
  const now = options.now ?? Date.now;
  const minIntervalMs = options.minIntervalMs > 0 ? options.minIntervalMs : DEFAULT_PROVIDER_STREAM_MIN_INTERVAL_MS;
  const heartbeatMs = options.heartbeatMs ?? minIntervalMs;
  let lastEmissionMs = Number.NEGATIVE_INFINITY;
  let lastObservation: string | undefined;
  let latestObservation: T | undefined;
  let pendingFlush = false;
  let flushed = false;
  let wakeUp: ReturnType<typeof setTimeout> | undefined;
  const clearWakeUp = () => {
    if (wakeUp === undefined) return;
    clearTimeout(wakeUp);
    wakeUp = undefined;
  };
  const scheduleWakeUp = () => {
    if (wakeUp !== undefined || flushed) return;
    const remainingMs = Math.max(0, minIntervalMs - (now() - lastEmissionMs));
    wakeUp = setTimeout(() => {
      wakeUp = undefined;
      if (latestObservation !== undefined) emitIfAdmissible(latestObservation);
    }, remainingMs);
    wakeUp.unref?.(); // portability-ok: candidate-owned wake-up is cleared at candidate close
  };
  const emitIfAdmissible = (observation: T) => {
    if (flushed) return;
    const current = now();
    const serialized = JSON.stringify(observation);
    const changed = serialized !== lastObservation;
    if (current - lastEmissionMs < minIntervalMs) {
      if (changed) scheduleWakeUp();
      else clearWakeUp();
      return;
    }
    if (!changed && current - lastEmissionMs < heartbeatMs) return;
    clearWakeUp();
    lastEmissionMs = current;
    lastObservation = serialized;
    emit(observation);
    pendingFlush = false;
  };
  const throttle = (observation: T) => {
    if (flushed) return;
    latestObservation = observation;
    pendingFlush = true;
    emitIfAdmissible(observation);
  };
  throttle.heartbeat = () => {
    if (latestObservation !== undefined) emitIfAdmissible(latestObservation);
  };
  throttle.flush = () => {
    if (flushed || !pendingFlush || latestObservation === undefined) return;
    flushed = true;
    clearWakeUp();
    try {
      emit(latestObservation);
    } catch {
      // Close-boundary telemetry never changes dispatch completion.
    }
  };
  return throttle;
}

// Steps where the skill design requires a back-and-forth conversation (the
// user refines scope with Claude), not a single one-shot response. These are
// dispatched as Claude REPL sessions (positional prompt, no -p flag) so the
// session stays open until the user /quits. In auto mode this set is
// ignored — the step still runs but through print mode, because auto mode
// explicitly trades the Socratic flow for unattended execution.
//
// `finish` belongs here because the skill explicitly asks the user to choose
// between Merge/PR/Keep/Discard (skills/finish/SKILL.md §4). In print mode,
// Claude has no way to receive that choice and silently exits with prose
// instead of acting — leaving the feature unshipped while state shows it
// "complete." In auto mode (line 277 below), the print-mode dispatch + the
// finish completion gate (artifacts.ts) together force the skill to either
// produce a pr_url or write `.pipeline/finish-choice` before passing.
//
// Other non-autonomous steps (complexity, conflict_check, architecture_diagram,
// rebase) are one-shot by design: they generate an artifact from existing
// context without needing user input, so print mode is the right dispatch
// for them even outside auto mode.
const INTERACTIVE_STEPS: Set<StepName> = new Set([
  'explore', // divergent Q&A + approach selection + track confirmation
  'prd', // product-only design doc with operator approval
  'stories',
  'plan',
  'architecture_review',
  'manual_test',
  'finish',
]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProviderLifecycleHalted(
  result: ProviderExecutionResult | ProviderLifecycleHaltedResult,
): result is ProviderLifecycleHaltedResult {
  return 'kind' in result && result.kind === 'halted';
}

/** Preserve an exhausted lifecycle's durable-marker outcome for provider callers. */
function mapProviderLifecycleHalt(
  result: ProviderLifecycleHaltedResult,
  preferredProvider: string,
): ProviderExecutionResult {
  const markerMessage =
    result.haltMarkerWrite.status === 'written'
      ? ' See .pipeline/HALT.'
      : result.haltMarkerWrite.status === 'partial'
        ? ` HALT was written, but HALT.class write failed at ${result.haltMarkerWrite.path}: ${result.haltMarkerWrite.reason}.`
        : ` Halt marker write failed at ${result.haltMarkerWrite.path}: ${result.haltMarkerWrite.reason}.`;
  return {
    success: false,
    output: `Provider preparation timed out twice.${markerMessage}`,
    exitCode: 1,
    preferredProvider,
    attempts: [],
    haltMarkerWrite: result.haltMarkerWrite,
    managedGhObservationCoverage: UNKNOWN_MANAGED_GH_OBSERVATION_COVERAGE,
  };
}

/**
 * Extract a complexity tier (S/M/L) from Claude's complexity-assessment output.
 * Looks for the last occurrence of `TIER: <letter>` (case-insensitive). Falls back
 * to the last standalone S/M/L letter if the explicit marker is absent.
 */
export function parseTierFromOutput(output: string): ComplexityTier | null {
  if (!output) return null;

  const markerMatches = [...output.matchAll(/TIER:\s*([SML])/gi)];
  if (markerMatches.length > 0) {
    const letter = markerMatches[markerMatches.length - 1][1].toUpperCase();
    return letter as ComplexityTier;
  }

  // Fallback: scan from the end for a single isolated S/M/L token.
  const lines = output
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^([SML])[.!\s]*$/i);
    if (m) return m[1].toUpperCase() as ComplexityTier;
  }
  return null;
}

/**
 * Extract per-signal counts from Claude's complexity-assessment output.
 * Expected lines (case-insensitive, in any order):
 *   MODELS: <n>
 *   INTEGRATIONS: <n>
 *   AUTH: <0|1|2>          (0=none, 1=role, 2=oauth/multi-tenant)
 *   STATE_MACHINES: <n>    (also accepts STATEMACHINES / STATE MACHINES)
 *   STORIES: <n>
 * Missing signals are omitted; caller decides what to do with <5 values.
 */
export function parseSignalCountsFromOutput(output: string): Partial<Record<Signal, number>> {
  if (!output) return {};
  const counts: Partial<Record<Signal, number>> = {};
  const patterns: Array<[Signal, RegExp]> = [
    ['models', /^\s*MODELS?\s*:\s*(\d+)/im],
    ['integrations', /^\s*INTEGRATIONS?\s*:\s*(\d+)/im],
    ['auth', /^\s*AUTH\s*:\s*(\d+)/im],
    ['stateMachines', /^\s*STATE[_\s-]?MACHINES?\s*:\s*(\d+)/im],
    ['stories', /^\s*STORIES\s*:\s*(\d+)/im],
  ];
  for (const [signal, pattern] of patterns) {
    const match = output.match(pattern);
    if (match) {
      const n = parseInt(match[1], 10);
      if (Number.isFinite(n) && n >= 0) counts[signal] = n;
    }
  }
  return counts;
}

/**
 * Deterministic complexity scoring. Classifies each extracted signal, then
 * majority-votes across ONLY the signals that were actually provided (with
 * tie-break toward the higher tier). Missing signals are NOT defaulted — that
 * would bias the result toward S and reproduce the exact downgrade bug this
 * scoring is meant to prevent.
 *
 * Returns null when fewer than 3 signals are available; caller should fall
 * back to `parseTierFromOutput` (Claude's letter), which is less reliable
 * but better than nothing.
 */
export function scoreComplexityFromCounts(counts: Partial<Record<Signal, number>>): ComplexityTier | null {
  const entries = Object.entries(counts) as Array<[Signal, number]>;
  if (hasInsufficientInfo(entries.length)) return null;
  const presentTiers: Partial<Record<Signal, ComplexityTier>> = {};
  for (const [signal, count] of entries) {
    presentTiers[signal] = classifySignal(signal, count);
  }
  return assessTierPartial(presentTiers);
}

/**
 * Majority-vote across a partial record of signal tiers, with tie-break toward
 * the higher tier. Parallels `assessTier` but doesn't require all five signals
 * to be present — important so un-extracted signals don't bias the outcome
 * toward S (the default for un-set entries in a full record).
 */
function assessTierPartial(signals: Partial<Record<Signal, ComplexityTier>>): ComplexityTier {
  const counts: Record<ComplexityTier, number> = { S: 0, M: 0, L: 0 };
  for (const tier of Object.values(signals)) {
    if (tier) counts[tier]++;
  }
  const maxCount = Math.max(counts.S, counts.M, counts.L);
  const candidates = (['S', 'M', 'L'] as ComplexityTier[]).filter((t) => counts[t] === maxCount);
  const order: Record<ComplexityTier, number> = { S: 0, M: 1, L: 2 };
  return candidates.reduce((a, b) => (order[b] > order[a] ? b : a));
}

/**
 * Parse the last `{"resolved": ...}` JSON object from the rebase skill's
 * stdout. The skill contract requires the final line of output to be one of:
 *   {"resolved": true}
 *   {"resolved": false, "reason": "..."}
 *
 * Scans lines from the end for the last parseable object with a boolean
 * `resolved` field. Returns `{resolved: false, reason: '...'}` when no such
 * object is found — NEVER returns `{resolved: true}` on garbage output.
 */
export function parseRebaseResolutionOutput(output: string): ResolutionAttempt {
  if (!output || output.trim().length === 0) {
    return { resolved: false, reason: 'rebase skill returned no parseable result' };
  }
  const lines = output.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        'resolved' in parsed &&
        typeof (parsed as Record<string, unknown>).resolved === 'boolean'
      ) {
        const obj = parsed as Record<string, unknown>;
        if (obj.resolved === true) {
          return {
            resolved: true,
            ...('verdict' in obj ? { verdict: obj.verdict as ResolutionAttempt['verdict'] } : {}),
          };
        }
        const reason = typeof obj.reason === 'string' && obj.reason.length > 0 ? obj.reason : 'unspecified';
        return { resolved: false, reason };
      }
    } catch {
      // Not valid JSON — try the previous line.
    }
  }
  return { resolved: false, reason: 'rebase skill returned no parseable result' };
}

/**
 * Branch artifacts persist out-of-delta ids bare because each artifact is
 * already per-rubric; frontier sources are rubric-qualified, so qualify the
 * persisted ids into the same key space before settlement compares them.
 */
function rubricQualifiedReviewScope<T extends { readonly outOfDeltaSourceIds: readonly string[] }>(
  rubric: string,
  scope: T,
): T {
  return { ...scope, outOfDeltaSourceIds: scope.outOfDeltaSourceIds.map((id) => `${rubric}:${id}`) };
}

type BuildReviewSettledArtifactFinding = {
  readonly sourceId: string;
  readonly finding: BuildReviewFinding | BuildReviewCustomFinding;
  readonly identity: BuildReviewFindingIdentity | BuildReviewCustomFindingIdentity;
};

/**
 * Converts durable artifact findings back into the typed shape the frontier
 * needs. Custom branch artifacts deliberately retain untrusted findings as
 * unknown, so malformed historical evidence stays unsettled rather than
 * becoming scope authority.
 */
function settledBuildReviewArtifactFindings(
  artifact: BuildReviewBranchArtifact,
): readonly BuildReviewSettledArtifactFinding[] {
  if (artifact.result.kind !== 'judged') return [];

  const builtin = parseBuildReviewJudgedResult(artifact.result);
  if (builtin !== undefined && builtin.rubric === artifact.rubric) {
    return builtin.findings.flatMap((finding) => {
      const identity = canonicalizeBuildReviewFindingIdentity({
        rubric: builtin.rubric,
        contractVersion: builtin.contractVersion,
        concernKind: finding.concernKind,
        anchor: finding.anchor,
      });
      return identity === undefined ? [] : [{ sourceId: identity.id, finding, identity }];
    });
  }

  return artifact.result.findings.flatMap((value): readonly BuildReviewSettledArtifactFinding[] => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
    const source = value as Record<string, unknown>;
    const payload = parseBuildReviewCustomReviewerPayload({
      kind: 'custom-findings',
      version: source.severity === undefined ? 'v1' : 'v2',
      findings: [
        {
          concernId: source.concernId,
          summary: source.summary,
          evidenceLocations: source.evidenceLocations,
          sourceRegions: source.sourceRegions,
          ...(source.confidence === undefined ? {} : { confidence: source.confidence }),
          ...(source.severity === undefined ? {} : { severity: source.severity }),
          ...(source.causeHunk === undefined ? {} : { causeHunk: source.causeHunk }),
        },
      ],
    });
    const finding = payload?.kind === 'custom-findings' ? payload.findings[0] : undefined;
    const identity = canonicalizeBuildReviewCustomFindingIdentity(value);
    return finding === undefined || identity === undefined ? [] : [{ sourceId: identity.id, finding, identity }];
  });
}

export interface StepRunnerOptions {
  /** Tree whose skill frontmatter declares host-visible built-in names. */
  skillNameRoot?: string | null;
  /** Feature-owned warning sink for daemon-dispatched runners. */
  log?: (message: string) => void;
  featureDesc?: string;
  /** Canonical project root used for build-entry config reads. */
  projectRoot?: string;
  totalSteps?: number;
  pipelineDir?: string;
  stepCooldown?: number;
  sleepFn?: (ms: number) => Promise<void>;
  /**
   * Harness config for resolving per-step overrides. Falls back to
   * DEFAULT_STEP_* baselines when the config omits a field.
   */
  config?: HarnessConfig;
  /** Provider-native model defaults. Defaults to Claude for compatibility. */
  modelPolicy?: ProviderModelPolicy;
  /** CLI `--model <name>` override. Applies to every step. */
  modelOverride?: string;
  /** CLI `--effort <level>` override. Applies to every step. */
  effortOverride?: EffortLevel;
  /**
   * Conductor run mode. When `'auto'`, INTERACTIVE_STEPS are still dispatched
   * in print mode (unattended execution). Otherwise, steps in that set open a
   * Claude REPL so the user can iterate with the skill. Default: `'default'`.
   */
  mode?: RunMode;
  /**
   * Test-only injection points for the `build_review` one-shot grader
   * dispatch. Production always uses `makeGitRunner(projectDir)` and the
   * most recently modified `.docs/plans/*.md`; tests inject a scripted
   * GitRunner and a fixture plan path to avoid touching real git state.
   */
  gitRunner?: GitRunner;
  planPath?: string;
  /**
   * Dispatcher-owned worktree lifecycle queue. The `build_review` test-quality
   * preflight materializes a detached checkout with `git worktree add/remove`
   * against the shared `.git`; the daemon injects its single queue so those
   * mutations never overlap another slug's lifecycle operations.
   */
  worktreeLifecycle?: WorktreeLifecycleQueue;
  /** Process-free test-suite-proof seam retained by the public build_review step. */
  buildReviewInputOptions?: BuildReviewInputOptions;
  /** Test seam for the counterfactual scoped-command launcher. */
  buildReviewScopedLauncher?: BuildReviewScopedLauncher;
  /**
   * Engine-owned rubric fan-out seam. It receives the single frozen snapshot
   * and resolved policy, and returns only after every branch has settled.
   */
  buildReviewCoordinator?: (
    inputs: BuildReviewFrozenInputs,
    config: ReturnType<typeof resolveBuildReviewConfig>,
  ) => Promise<StepRunResult>;
  /** Shared raw-aggregate/disposition join. Tests inject a bounded fake store. */
  buildReviewEffectiveResolver?: typeof resolveEffectiveBuildReviewVerdict;
  /** Test seam for a missing or malformed current-lap branch artifact. */
  buildReviewArtifactReader?: (
    projectRoot: string,
    rubric: string,
    lapId: BuildReviewLapId,
    snapshotDigest: string,
    fs: import('./build-review-artifacts.js').BuildReviewArtifactFilesystem,
    child?: import('./child-context.js').ChildId,
  ) => Promise<unknown>;
  /** Candidate-local installed-policy catalog. Tests supply a faithful host fake. */
  buildReviewPolicyCatalog?: (input: {
    readonly provider: string;
    readonly entry: ResolvedBuildReviewCatalogEntry;
    /** The policy reference this candidate resolves; discovery reads no other standalone skill. */
    readonly skill: string;
    readonly preparedEnv?: NodeJS.ProcessEnv;
    readonly preparedExecutable?: string;
    /** Leading arguments of the prepared invocation (for example a containment wrap). */
    readonly preparedArgs?: readonly string[];
    /** The provider home preparation replaced, mapped explicitly for installed-catalog discovery. */
    readonly originalCatalogHome?: string;
    /** Owning candidate's cancellation joined with its deadline; aborts in-flight discovery. */
    readonly signal?: AbortSignal;
    /** Owning candidate's absolute deadline, in epoch milliseconds. */
    readonly deadlineAt?: number;
  }) => Promise<readonly InstalledReviewSkill[]>;
  /** Candidate-local package capture seam; production retains the filesystem capture. */
  buildReviewPolicyCapture?: typeof captureInstalledReviewPolicyBundle;
  /** Shared event spine for engine-owned build-review occurrences. */
  events?: ConductorEventEmitter;
  /** Test-only atomic filesystem seam for gap-plan authority persistence. */
  remediationPlanStoreFilesystem?: RemediationPlanStoreFilesystem;
  /** Provider-aware session authority. Omitted by legacy scalar callers. */
  sessionStore?: ProviderSessionStore;
  /** Registry key for the captured provider when sessionStore is present. */
  providerKey?: string;
  /** Provider-aware runtime registry for normal serial step dispatch. */
  providerRuntimes?: ProviderRuntimeSet;
  /** Ordered run-level candidates. Defaults to config.llm_provider. */
  configuredProviders?: readonly string[];
  /** Injectable candidate executor; production uses executeProviderCandidates. */
  providerExecutor?: typeof executeProviderCandidates;
  /** Test seam for the stable-HEAD boundary around remediation closure judgement attempts. */
  remediationClosureHeadReader?: (projectRoot: string) => Promise<string | null>;
  /** Per-candidate attempt event sink. */
  providerAttempt?: ExecuteProviderCandidatesInput['onAttempt'];
  /** Visible provider-transition warning sink. */
  providerWarn?: ExecuteProviderCandidatesInput['warn'];
  /** Injectable preparation-supervision timer; production uses the system timer. */
  providerLifecycleTimer?: ProviderLifecycleTimer;
  /** Injectable lifecycle episode store; production uses durable filesystem storage. */
  providerLifecycleEpisodeStore?: ProviderLifecycleEpisodeStore;
  /** Test seam for dead-turn CPU observation; production samples the spawned child tree. */
  providerDeadTurnSampler?: ProcessTreeCpuSampler;
  /** Test seams for the monitor clock; production uses Date and system intervals. */
  providerDeadTurnMonitor?: Pick<DeadTurnMonitorOptions, 'now' | 'setInterval' | 'clearInterval'>;
  /** Shared provider routing state owned by this conductor run. */
  providerExecution?: ProviderExecutionContext;
  /** Test seam for a runner invoked outside daemon or interactive setup. */
  probeReadOnlyReviewCapability?: typeof probeReadOnlyReviewCapability;
  /**
   * Legacy test-fixture compatibility. Heartbeats are telemetry only, so
   * these former watchdog controls have no effect on provider dispatch.
   */
  heartbeatWatchdog?: { pollIntervalMs?: number; now?: () => number };
}

/**
 * Production catalog composition intentionally lives at the runner boundary:
 * discovery occurs in the selected candidate's prepared environment, never in
 * the parent process that happens to start the conductor.
 */
/**
 * Whether a resolved review-policy package lives inside the candidate's
 * prepared (throwaway) provider home. Self-host preparation copies `skills/`
 * into that home and the candidate's teardown deletes it, so such a package
 * must be sealed in the lap gate before teardown rather than re-read at lap
 * settlement, where its absence would read as a mutated review input.
 */
export function packageLivesInPreparedHome(
  prepared: { readonly env?: NodeJS.ProcessEnv } | undefined,
  homeVariable: string,
  packageRoot: string,
): boolean {
  const home = prepared?.env?.[homeVariable];
  if (home === undefined || home === '') return false;
  const fromHome = relative(home, packageRoot);
  return fromHome !== '' && !fromHome.startsWith('..') && !isAbsolute(fromHome);
}

export function productionBuildReviewPolicyCatalog(
  projectDir: string,
  deps: {
    readonly codexTransport?: CodexAppServerTransport;
    readonly claudeCommand?: ClaudeMetadataCommand;
    readonly claudeFilesystem?: ClaudeReviewPolicyFilesystem;
  } = {},
): NonNullable<StepRunnerOptions['buildReviewPolicyCatalog']> {
  const codexTransport = deps.codexTransport ?? createCodexAppServerTransport();
  return async ({ provider, skill, preparedEnv, preparedExecutable, preparedArgs, originalCatalogHome, signal }) => {
    const env = preparedEnv ?? process.env;
    const catalogProvider = requireProviderCapability(provider as BuiltInProviderId, 'reviewPolicyCatalog');
    const discoveries: Readonly<
      Record<
        ReviewPolicyCatalogDiscovery,
        (
          home: string,
          catalogEnv: NodeJS.ProcessEnv,
          includeProject: boolean,
        ) => Promise<readonly InstalledReviewSkill[]>
      >
    > = {
      'claude-metadata': (home, catalogEnv, includeProject) =>
        discoverClaudeReviewPolicies({
          candidate: {
            cwd: projectDir,
            env: catalogEnv,
            projectSkillRoots: includeProject
              ? [join(projectDir, '.claude', 'skills'), join(projectDir, '.agents', 'skills')]
              : [],
            userSkillRoots: [join(home, 'skills')],
            skill,
            ...(signal === undefined ? {} : { signal }),
          },
          ...(deps.claudeCommand === undefined ? {} : { command: deps.claudeCommand }),
          ...(deps.claudeFilesystem === undefined ? {} : { filesystem: deps.claudeFilesystem }),
        }),
      'codex-app-server': (home, catalogEnv) =>
        listCodexInstalledReviewSkills(codexTransport, {
          cwd: projectDir,
          home,
          env: catalogEnv,
          ...(preparedExecutable === undefined ? {} : { executable: preparedExecutable }),
          ...(preparedArgs === undefined ? {} : { executableArgs: preparedArgs }),
          ...(signal === undefined ? {} : { signal }),
        }),
    };
    const discover = discoveries[catalogProvider.reviewPolicyCatalog];
    const preparedHome = env[catalogProvider.homeVariable] ?? join(homedir(), catalogProvider.defaultHome);
    const prepared = await discover(preparedHome, env, true);
    // Self-host preparation replaces the provider home. The operator's
    // installed global and plugin catalogs are reachable only through the
    // root preparation mapped explicitly; nothing here consults the engine's
    // ambient home.  What preparation placed in the candidate home keeps
    // precedence, because that is the definition the candidate would load.
    if (originalCatalogHome === undefined || originalCatalogHome === preparedHome) return prepared;
    const key = (skill: InstalledReviewSkill) => `${skill.source}\0${skill.plugin?.id ?? ''}\0${skill.semanticName}`;
    const original = await discover(
      originalCatalogHome,
      { ...env, [catalogProvider.homeVariable]: originalCatalogHome },
      false,
    );
    // A provider can also list installs it finds outside its home variable
    // (Codex reads the operator's `$HOME/.agents/skills` regardless of
    // CODEX_HOME). Such an entry is the operator's install, not something
    // preparation placed, so it competes only through the original catalog
    // below rather than as a second prepared origin for the same skill.
    const operatorOrigins = new Set(
      original.filter((skill) => skill.source !== 'project').map((skill) => skill.installationOrigin),
    );
    const preparedOwned = prepared.filter(
      (skill) => skill.source === 'project' || !operatorOrigins.has(skill.installationOrigin),
    );
    const preparedKeys = new Set(preparedOwned.map(key));
    return [
      ...preparedOwned,
      ...original.filter((skill) => skill.source !== 'project' && !preparedKeys.has(key(skill))),
    ];
  };
}

/** Capabilities belong to the prepared provider role, never the policy declaration. */
function establishedBuildReviewTools(_provider: ProviderWith<'readOnlyReview'>): readonly string[] {
  // Both supported read-only profiles expose git for frozen-input inspection.
  return ['git'];
}

type ProviderAwareSkillOneShotStep =
  'complexity' | 'remediate' | 'rebase' | 'prd_audit' | 'architecture_review_as_built';
type ProviderAwareFreeFormOneShotStep = 'worktree' | 'build' | 'attribution_verify' | 'build_review';

interface ProviderAwareOneShotRequestBase {
  options: ExecuteProviderCandidatesInput['options'];
  tier?: ComplexityTier;
  dispatch?: StepRunOptions;
}

type ProviderAwareOneShotRequest =
  | (ProviderAwareOneShotRequestBase & {
      kind: 'skill';
      step: ProviderAwareSkillOneShotStep;
    })
  | (ProviderAwareOneShotRequestBase & {
      kind: 'free-form';
      step: ProviderAwareFreeFormOneShotStep;
    });

/** Byte cap for the raw-output diagnostic detail on a final rubric shape failure. */
export const RUBRIC_FAILURE_DETAIL_CAP_BYTES = 2_048;

export type RubricContractDispatch<Output = unknown> =
  /** `prepared` is the exact value the descriptor parser judged (stamped for built-ins), retained so a rejection is diagnosed on it and never on the raw provider payload. */
  | {
      readonly kind: 'structured';
      readonly invocation: InvokeResult;
      readonly prepared: unknown;
      readonly parsed: Output | undefined;
    }
  | {
      readonly kind: 'root-rejection';
      readonly invocation: InvokeResult;
      readonly rejection: { readonly field: 'root'; readonly problem: 'a structured result is required' };
    }
  | { readonly kind: 'provider-failure'; readonly invocation: InvokeResult };

type RubricContractInvokeOptions = Omit<InvokeOptions, 'sessionId' | 'resume' | 'model' | 'effort' | 'nativeSchema'>;

/**
 * The invocation a rubric cache hit stands in for. It carries the cached
 * verdict as `finalStructuredResult`, because `dispatchRubricContract` judges
 * only the structured result and root-rejects an invocation without one.
 */
export function cachedRubricInvocation(result: unknown): InvokeResult {
  return {
    success: true,
    exitCode: 0,
    output: JSON.stringify(result),
    finalStructuredResult: result,
    providerInvocationSkipped: true,
  };
}

/** Native-schema invocation boundary shared by built-in and custom rubrics. */
export async function dispatchRubricContract<Output>(input: {
  readonly descriptor: Pick<RubricContractDescriptor<unknown, unknown, Output>, 'output'>;
  readonly options: RubricContractInvokeOptions;
  readonly invoke: (
    options: RubricContractInvokeOptions & Pick<InvokeOptions, 'nativeSchema'>,
  ) => Promise<InvokeResult>;
  /** Built-in payloads are stamped before their descriptor parser accepts them. */
  readonly prepareStructured?: (value: Record<string, unknown>) => unknown;
}): Promise<RubricContractDispatch<Output>> {
  const invocation = await input.invoke({ ...input.options, nativeSchema: input.descriptor.output.jsonSchema });
  if (invocation.structuredResultFailure !== undefined) {
    return {
      kind: 'root-rejection',
      invocation,
      rejection: { field: 'root', problem: 'a structured result is required' },
    };
  }
  if (!invocation.success) return { kind: 'provider-failure', invocation };
  const structuredResult = invocation.finalStructuredResult;
  if (structuredResult === null || typeof structuredResult !== 'object' || Array.isArray(structuredResult)) {
    return {
      kind: 'root-rejection',
      invocation,
      rejection: { field: 'root', problem: 'a structured result is required' },
    };
  }
  const raw = structuredResult as Record<string, unknown>;
  const prepared = input.prepareStructured?.(raw) ?? raw;
  return {
    kind: 'structured',
    invocation,
    prepared,
    parsed: input.descriptor.output.parse(prepared),
  };
}

/**
 * A mixed lap has one read-only admission contract.  Preserve the closed
 * unavailable cause for custom members and their built-in peers alike, while
 * leaving a ladder that includes any other skip (notably a usage wait) to its
 * existing precedence path.
 */
function readOnlyReviewUnavailableFailure(
  exhaustion: ProviderExecutionResult['providerSetupExhaustion'] | undefined,
): { readonly detail: string; readonly platform?: string } | undefined {
  if (!exhaustion?.candidates.every((candidate) => candidate.capability === 'read-only-review-mode')) return undefined;
  const platform = exhaustion.candidates
    .map((candidate) => / on ([^:]+):/.exec(candidate.reason)?.[1])
    .find((value): value is string => value !== undefined);
  return {
    detail: `All configured providers lack an available read-only review mode: ${exhaustion.candidates
      .map(({ provider, reason }) => `${provider}: ${redactSafetyText(reason)}`)
      .join('; ')}`,
    ...(platform === undefined ? {} : { platform }),
  };
}

/** Gate placeholder until the built-in coordinator announces its dispatch plan. */
const BUILTIN_DISPATCH_PLAN_MEMBER = '@builtin-dispatch-plan';

function unavailableReviewCapabilityResult(
  providerKey: string,
  capability: 'readOnlyReview' | 'reviewPolicyCatalog',
): InvokeResult | undefined {
  if (findBuiltInProviderDescriptor(providerKey) === undefined) {
    const detail = `Provider ${providerKey} does not declare the built-in ${capability} capability required for custom-policy review.`;
    return {
      success: false,
      exitCode: 1,
      providerUnavailable: true,
      providerInvocationSkipped: true,
      readOnlyReviewUnavailable: true,
      providerUnavailableReason: detail,
      output: detail,
    };
  }
  try {
    requireProviderCapability(providerKey as BuiltInProviderId, capability);
    return undefined;
  } catch (error) {
    if (!(error instanceof ProviderCapabilityUnsupportedError)) throw error;
    const detail = error.message;
    return {
      success: false,
      exitCode: 1,
      providerUnavailable: true,
      providerInvocationSkipped: true,
      readOnlyReviewUnavailable: true,
      providerUnavailableReason: detail,
      output: detail,
    };
  }
}

/**
 * PR prose needs the shape of the change, not every line of it. Telling the
 * FINISH author to read the whole branch diff cost hundreds of KB per tool call
 * on a large feature (one authoring session logged 3 MB) for a few paragraphs
 * of reader-facing text.
 */
const FINISH_PROSE_DIFF_BUDGET =
  'Ground the prose in the feature specification, plan, and story artifacts, plus ' +
  '`git log --oneline <base>..HEAD` and `git diff --stat <base>..HEAD` for this feature branch. ' +
  'Do not print the whole branch diff: read only targeted hunks (`git diff <base>..HEAD -- <path>`) ' +
  'for the few files whose behavior the prose must describe, and keep each read small. ';

export class DefaultStepRunner implements StepRunner {
  private sessionStarted = false;
  private sessionStartedInitialized = false;
  /**
   * Track whether the session-created marker was found when we first checked it.
   * Used by ensurePipelineDir() to distinguish mid-run (marker was found once)
   * from first-provision (marker was never found).
   * This is set at line 353 when the initialization check runs, and never changes.
   */
  private wasSessionMarkerFoundOnInit = false;
  private featureDesc: string;
  private readonly projectRoot: string;
  private totalSteps: number;
  private pipelineDir: string | null;
  private stepCooldown: number;
  private sleepFn: (ms: number) => Promise<void>;
  private config?: HarnessConfig;
  private modelPolicy: ProviderModelPolicy;
  private modelOverride?: string;
  private effortOverride?: EffortLevel;
  private mode: RunMode;
  private modelAvailability: ModelAvailability;
  private gitRunner: GitRunner;
  private planPathOverride?: string;
  private buildReviewInputOptions?: BuildReviewInputOptions;
  /** Fixtures with a synthetic Git runner cannot create detached worktrees. */
  private readonly usesInjectedBuildReviewGit: boolean;
  private buildReviewScopedLauncher: BuildReviewScopedLauncher;
  private buildReviewCoordinator?: StepRunnerOptions['buildReviewCoordinator'];
  private buildReviewEffectiveResolver: typeof resolveEffectiveBuildReviewVerdict;
  private buildReviewArtifactReader: NonNullable<StepRunnerOptions['buildReviewArtifactReader']>;
  private buildReviewPolicyCatalog?: StepRunnerOptions['buildReviewPolicyCatalog'];
  private buildReviewPolicyCapture: typeof captureInstalledReviewPolicyBundle;
  private events?: ConductorEventEmitter;
  private remediationPlanStoreFilesystem?: RemediationPlanStoreFilesystem;
  private sessionStore?: ProviderSessionStore;
  private readonly runId: string;
  private providerKey: string;
  private providerRuntimes?: ProviderRuntimeSet;
  private configuredProviders: readonly string[];
  private providerExecutor: typeof executeProviderCandidates;
  private readonly remediationClosureHeadReader: (projectRoot: string) => Promise<string | null>;
  private providerAttempt?: ExecuteProviderCandidatesInput['onAttempt'];
  private providerCandidateStart?: ExecuteProviderCandidatesInput['onCandidateStart'];
  private providerWarn: NonNullable<ExecuteProviderCandidatesInput['warn']>;
  private providerLifecycleTimer: ProviderLifecycleTimer;
  private providerLifecycleEpisodeStore: ProviderLifecycleEpisodeStore;
  private readonly providerDeadTurnSampler: ProcessTreeCpuSampler;
  private readonly providerDeadTurnMonitorOptions: Pick<
    DeadTurnMonitorOptions,
    'now' | 'setInterval' | 'clearInterval'
  >;
  private taskAttribution?: ExecuteProviderCandidatesInput['taskAttribution'];
  /** Shared context remains live because Conductor installs self-host hooks at dispatch time. */
  private providerExecutionContext?: ProviderExecutionContext;
  private withCandidateSafety?: WithCandidateSafety;
  private prepareCandidateSelfHost?: ExecuteProviderCandidatesInput['prepareCandidateSelfHost'];
  private readOnlyReviewCapabilityProbe?: typeof probeReadOnlyReviewCapability;
  private log: (message: string) => void;
  private stepRegistry: ReturnType<typeof buildStepRegistry>;
  private providerLifecycleAttempt = 0;
  /** Capture identity is local evidence sequencing, never retry escalation state. */
  private readonly auxiliaryTranscriptCaptureAttempts = new Map<StepName, number>();
  /** Bounded per-run evidence cache; failed preflights never enter it. */
  private readonly tautologyPreflightCache = new Map<
    string,
    import('./build-review-test-quality-preflight.js').TautologyCompletedPreflight
  >();
  private readonly worktreeLifecycle: WorktreeLifecycleQueue | undefined;
  private readonly skillNameRoot: string | null;
  callCount = 0;

  /** Route a shared-`.git` worktree mutation through the dispatcher queue when one is injected. */
  private mutateWorktree<T>(work: () => Promise<T>): Promise<T> {
    return this.worktreeLifecycle ? this.worktreeLifecycle.run(work) : work();
  }

  /**
   * The one place a dispatch learns how its SHIP validator falls back.  Every
   * provider dispatch of this runner — ordinary, structured one-shot, serial,
   * grouped or retried, self-host or not — spreads this same value, so no path
   * can launch a validator without a fallback and no other step can obtain one.
   */
  private shipValidatorFallbackOption(
    step: StepName,
  ): Pick<ExecuteProviderCandidatesInput, 'prepareShipValidatorFallback'> {
    if (!SHIP_VALIDATOR_STEPS.has(step)) return {};
    return {
      prepareShipValidatorFallback: (candidate, identity) =>
        // Creating and removing the checkout both rewrite the shared .git.
        this.mutateWorktree(() =>
          prepareShipValidatorFallbackCheckout({
            worktree: this.projectDir,
            step: candidate.step,
            providerKey: candidate.providerKey,
            runId: identity.runId ?? this.runId,
            attempt: identity.attempt,
            nonce: randomUUID(),
            ...(this.events === undefined ? {} : { emitter: this.events }),
          }),
        ).then((checkout) => ({ ...checkout, release: () => this.mutateWorktree(() => checkout.release()) })),
    };
  }

  private nextAuxiliaryTranscriptCaptureAttempt(step: StepName): number {
    const next = (this.auxiliaryTranscriptCaptureAttempts.get(step) ?? 0) + 1;
    this.auxiliaryTranscriptCaptureAttempts.set(step, next);
    return next;
  }

  constructor(
    private provider: LLMProvider,
    private sessionId: string,
    private projectDir: string,
    options?: StepRunnerOptions,
  ) {
    this.runId = sessionId;
    this.featureDesc = options?.featureDesc ?? '';
    this.projectRoot = options?.projectRoot ?? projectDir;
    this.totalSteps = options?.totalSteps ?? ALL_STEPS.length;
    this.pipelineDir = options?.pipelineDir ?? null;
    this.stepCooldown = options?.stepCooldown ?? 0;
    this.sleepFn = options?.sleepFn ?? defaultSleep;
    this.config = options?.config;
    this.stepRegistry = this.config ? buildStepRegistry(this.config) : ALL_STEPS;
    this.providerKey = options?.providerKey ?? DEFAULT_PROVIDER;
    this.modelPolicy =
      options?.modelPolicy ??
      resolveProviderModelPolicy(this.providerKey, {
        config: this.config,
      });
    this.modelOverride = options?.modelOverride ?? options?.providerExecution?.modelOverride;
    this.effortOverride = options?.effortOverride ?? options?.providerExecution?.effortOverride;
    this.mode = options?.mode ?? 'default';
    this.log = options?.log ?? ((message) => console.warn(message));
    this.modelAvailability = new ModelAvailability(
      selectFallbackLadder(this.modelPolicy, this.providerKey, this.config ?? {}),
      this.log,
    );
    this.gitRunner = options?.gitRunner ?? makeGitRunner(this.projectDir);
    this.usesInjectedBuildReviewGit = options?.gitRunner !== undefined;
    this.worktreeLifecycle = options?.worktreeLifecycle;
    this.skillNameRoot = options?.skillNameRoot ?? null;
    this.planPathOverride = options?.planPath;
    this.buildReviewInputOptions = options?.buildReviewInputOptions;
    this.buildReviewScopedLauncher = options?.buildReviewScopedLauncher ?? defaultBuildReviewScopedLauncher;
    this.buildReviewCoordinator = options?.buildReviewCoordinator;
    this.buildReviewEffectiveResolver = options?.buildReviewEffectiveResolver ?? resolveEffectiveBuildReviewVerdict;
    this.buildReviewArtifactReader = options?.buildReviewArtifactReader ?? readBuildReviewBranchArtifact;
    this.buildReviewPolicyCatalog =
      options?.buildReviewPolicyCatalog ?? productionBuildReviewPolicyCatalog(this.projectDir);
    this.buildReviewPolicyCapture = options?.buildReviewPolicyCapture ?? captureInstalledReviewPolicyBundle;
    this.events = options?.events;
    this.remediationPlanStoreFilesystem = options?.remediationPlanStoreFilesystem;
    this.sessionStore = options?.sessionStore ?? options?.providerExecution?.sessions;
    this.providerRuntimes = options?.providerRuntimes ?? options?.providerExecution?.runtimes;
    this.configuredProviders =
      options?.configuredProviders ??
      options?.providerExecution?.configuredProviders ??
      normalizeProviderSelection(this.config?.llm_provider);
    this.providerExecutor =
      options?.providerExecutor ?? options?.providerExecution?.executor ?? executeProviderCandidates;
    this.remediationClosureHeadReader = options?.remediationClosureHeadReader ?? currentCommitSha;
    this.providerLifecycleTimer = options?.providerLifecycleTimer ?? systemProviderLifecycleTimer;
    this.providerLifecycleEpisodeStore =
      options?.providerLifecycleEpisodeStore ?? createProviderLifecycleEpisodeStore();
    this.providerDeadTurnSampler =
      options?.providerDeadTurnSampler ??
      createProcessTreeCpuSampler(process.platform, {
        linuxReader: {
          async listProcessIds(): Promise<readonly number[]> {
            const entries = await readdir('/proc', { withFileTypes: true });
            return entries.flatMap((entry) =>
              entry.isDirectory() && /^\d+$/.test(entry.name) ? [Number(entry.name)] : [],
            );
          },
          async readStat(processId: number): Promise<string | undefined> {
            try {
              return await readFile(join('/proc', String(processId), 'stat'), 'utf8');
            } catch (error: unknown) {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
              throw error;
            }
          },
        },
        macOsRunner: {
          async run(): Promise<string> {
            return (await execa('ps', ['-axo', 'pid=,ppid=,time='])).stdout;
          },
        },
      });
    this.providerDeadTurnMonitorOptions = options?.providerDeadTurnMonitor ?? {};
    this.providerAttempt = options?.providerAttempt ?? options?.providerExecution?.onAttempt;
    this.providerCandidateStart = options?.providerExecution?.onCandidateStart;
    this.taskAttribution = options?.providerExecution?.taskAttribution;
    this.providerExecutionContext = options?.providerExecution;
    this.withCandidateSafety = options?.providerExecution?.withCandidateSafety;
    this.prepareCandidateSelfHost = options?.providerExecution?.prepareCandidateSelfHost;
    this.readOnlyReviewCapabilityProbe = options?.probeReadOnlyReviewCapability ?? probeReadOnlyReviewCapability;
    this.providerWarn = options?.providerWarn ?? options?.providerExecution?.warn ?? this.log;
  }

  resolvedConfigFor(step: StepName, tier?: ComplexityTier): ResolvedStepConfig {
    const phase = this.stepRegistry.find((candidate) => candidate.name === step)?.phase ?? phaseForStep(step);
    return resolveStepConfig(step, phase, this.modelPolicy, this.config, {
      modelCliOverride: this.modelOverride,
      effortCliOverride: this.effortOverride,
      tier,
    });
  }

  modelForStep(step: StepName): string {
    return this.resolvedConfigFor(step).model;
  }

  selfHostRunId(): string {
    return this.runId;
  }

  escalateForStep(step: StepName, state: ConductState): boolean {
    return this.resolvedConfigFor(step, state.complexity_tier).escalate;
  }

  beginProviderBranch(step: StepName): ProviderSessionScope | undefined {
    if (!this.providerRuntimes || !this.sessionStore) return undefined;
    return this.sessionStore.beginBranch(step);
  }

  /**
   * `run()` is the single dispatch entry point for every step, across every
   * invocation path (autonomous, interactive REPL, provider-aware, streaming,
   * every provider). For the `finish` step in unattended (`auto`) mode, wrap
   * the whole dispatch so `CONDUCT_DAEMON_AUTO_FINISH=1` is set in this
   * process's environment BEFORE any subprocess is spawned — every provider's
   * child process inherits `process.env` by default (see the
   * `CLAUDE_CODE_EFFORT_LEVEL` precedent below), so the marker reaches any
   * shell/CLI command the agent runs regardless of what flags it types.
   * `finish-record-cli.ts` reads this marker to deterministically refuse
   * `--choice keep` when a git remote is configured (Daemon Operations Safety
   * rule 4 — "a manual PR is NOT a harness finish"). This makes PR-forcing
   * machinery, not prompt discipline: the SKILL.md/prompt instructions below
   * are guidance for the happy path, but this env marker is what the CLI
   * actually enforces.
   */
  async run(step: StepName, state: ConductState, opts?: StepRunOptions): Promise<StepRunResult> {
    if (step === 'finish' && this.mode === 'auto') {
      const previous = process.env.CONDUCT_DAEMON_AUTO_FINISH;
      process.env.CONDUCT_DAEMON_AUTO_FINISH = '1';
      try {
        return await this.runDispatch(step, state, opts);
      } finally {
        if (previous === undefined) delete process.env.CONDUCT_DAEMON_AUTO_FINISH;
        else process.env.CONDUCT_DAEMON_AUTO_FINISH = previous;
      }
    }
    return this.runDispatch(step, state, opts);
  }

  private async runDispatch(step: StepName, state: ConductState, opts?: StepRunOptions): Promise<StepRunResult> {
    if (step === 'complexity') {
      throw new Error('complexity is handled by the engine via assessComplexity(); it must not be dispatched to run()');
    }
    if (step === 'rebase') {
      throw new Error(
        'rebase is handled by the engine (native git rebase-on-latest); it must not be dispatched to run()',
      );
    }
    // build_review is a one-shot grader dispatch — never resumes the main
    // conductor session (see runBuildReview() for the resolveRebaseConflict
    // fresh-uuid/resume:false pattern).
    if (step === 'build_review') {
      return this.runBuildReview(state.complexity_tier, opts?.executionContext, opts?.readOnlyReviewCapabilities);
    }
    if (step === 'plan_review' && this.providerRuntimes && this.sessionStore && this.config) {
      try {
        const planPath =
          this.planPathOverride ?? (await resolveFeaturePlanPath(this.projectDir, this.featureDesc || undefined));
        // A direct runner unit invocation has no feature-plan context. Keep the
        // normal skill-dispatch contract observable there; conductor-managed
        // DECIDE always resolves the plan and takes the engine-owned runner.
        if (!planPath) {
          // fall through to the ordinary provider-aware skill dispatch below
        } else {
          const planStem = basename(planPath, '.md');
          await runPlanReview({
            worktreePath: this.projectDir,
            canonicalPath: this.projectRoot,
            planStem,
            config: this.config,
            runtimes: this.providerRuntimes,
            sessions: this.sessionStore,
            configuredProviders: this.configuredProviders,
            providerExecutor: this.providerExecutor,
            onCandidateStart: this.providerCandidateStart,
            emit: async (event) => {
              await this.events?.emit(event);
            },
            onNotice: (notice) => this.log(notice),
            maxPromptChars: this.config.plan_review?.max_prompt_chars,
          });
          this.callCount++;
          return { success: true };
        }
      } catch (error) {
        return { success: false, output: error instanceof Error ? error.message : String(error) };
      }
    }

    // Lazy-init: check marker file on first run
    if (!this.sessionStartedInitialized && this.pipelineDir) {
      this.sessionStarted = await this.fileExists(join(this.pipelineDir, 'session-created'));
      this.wasSessionMarkerFoundOnInit = this.sessionStarted;
      this.sessionStartedInitialized = true;
    }

    // Apply cooldown before steps (skip first step)
    if (this.callCount > 0 && this.stepCooldown > 0) {
      const multiplier = this.callCount >= 20 ? 3 : this.callCount >= 10 ? 2 : 1;
      await this.sleepFn(this.stepCooldown * 1000 * multiplier);
    }

    const skillInvocation = Object.prototype.hasOwnProperty.call(STEP_SKILL_INVOCATIONS, step)
      ? STEP_SKILL_INVOCATIONS[step]
      : undefined;
    const configuredSkillPath = opts?.branchSkill ?? this.config?.steps?.[step]?.skill;
    const customSkill =
      skillInvocation || configuredSkillPath === undefined
        ? undefined
        : resolveCustomStepSkill(step, configuredSkillPath, this.projectDir);
    if (typeof customSkill !== 'string' && customSkill !== undefined) {
      return {
        success: false,
        output: `Cannot dispatch custom step ${customSkill.stepKey}: configured skill ${customSkill.configuredPath} is ${customSkill.kind}.`,
      };
    }
    let resolvedSkillName: string | undefined;
    if (skillInvocation?.kind === 'skill') {
      try {
        resolvedSkillName = await resolveSkillName(this.skillNameRoot, skillInvocation.skillName);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return { success: false, output: `Unable to resolve skill name for step ${step}: ${detail}` };
      }
    }
    const prompt = skillInvocation
      ? renderSkillInvocation(skillInvocation, this.providerKey, resolvedSkillName)
      : customSkill === undefined
        ? `/${step}`
        : renderAuxiliarySkillInvocation(customSkill, this.providerKey);
    // Concurrent-group branch dispatch (group-core.ts): opts.sessionId, when
    // present, overrides the runner's shared this.sessionId so the branch
    // never touches (reads or mutates) the main conductor session — see
    // adr-2026-07-10-concurrent-group-core.md. opts.resume then drives the
    // dispatch directly instead of being derived from this.sessionStarted.
    const branchSessionId = opts?.sessionId;
    let resume: boolean;
    if (branchSessionId !== undefined) {
      resume = opts?.resume ?? false;
    } else if (this.providerRuntimes) {
      // Provider execution prepares the selected provider inside the
      // caller-owned step scope. Never reset that scope from run(): retries
      // and fallback candidates must share it.
      resume = false;
    } else if (this.sessionStore) {
      const invocation = await this.sessionStore.prepare(this.providerKey);
      this.sessionId = invocation.id;
      resume = invocation.resume;
    } else {
      const { v4: uuidv4 } = await import('uuid');
      this.sessionId = uuidv4();
      resume = false;
    }
    const autonomous = AUTONOMOUS_STEPS.has(step);
    const baseResolved = this.resolvedConfigFor(step, state.complexity_tier);

    // #188 retry-as-escalation: the conductor computes per-attempt model/effort
    // overrides via escalateAttempt(base, attempt, escalate) and passes them
    // here. Layer them over the resolved base without mutating it. The escalated
    // model still flows through modelAvailability.effectiveModel() below (both
    // the autonomous and interactive dispatch paths read resolved.model), so an
    // escalated tier that is dead is substituted by the #186 availability ladder.
    const resolved: ResolvedStepConfig =
      opts?.modelOverride !== undefined || opts?.effortOverride !== undefined
        ? {
            ...baseResolved,
            model: opts.modelOverride ?? baseResolved.model,
            effort: opts.effortOverride ?? baseResolved.effort,
          }
        : baseResolved;

    const systemPrompt = await this.buildSystemPrompt(
      step,
      autonomous,
      opts?.retryReason,
      opts?.finishProsePass,
      opts?.revisionGuidance,
      state.complexity_tier,
      opts?.prdWideningReviewContext,
    );

    // PRD audit is a provider-native, schema-constrained judgment. The bounded
    // projection, validation and persistence are engine-owned so neither
    // adapter nor report prose can create gate authority.
    if (step === 'prd_audit' && this.providerRuntimes) {
      const schemaCandidates = this.configuredProviders.filter(
        (provider) => this.providerRuntimes!.nativeSchemaCapabilityFor(provider)?.nativeOutputSchema === true,
      );
      if (schemaCandidates.length === 0) {
        return {
          success: false,
          prdAuditFault: {
            kind: 'capability',
            reason: `prd_audit cannot enforce its native output schema: candidate set [${this.configuredProviders.join(', ')}] has no provider declaring nativeSchemaCapability.nativeOutputSchema. Recovery action: select or update a candidate that declares nativeSchemaCapability.nativeOutputSchema.`,
          },
        };
      }
      // Prior reviewer context is admitted before it is projected: a lost,
      // corrupt or uncommitted history never reaches the provider as if it
      // were a first review.
      const reviewAdmission = await admitReviewDispatch(
        this.projectDir,
        { gate: 'prd_audit', slug: this.featureDesc || undefined },
        { events: this.events },
      );
      if (reviewAdmission.kind === 'unavailable') return reviewHistoryFaultResult('prd_audit', reviewAdmission.fault);
      const projection = await buildPrdAuditProjection(
        this.projectDir,
        this.featureDesc || undefined,
        {},
        opts?.runId ?? this.runId,
      );
      if (!projection.ok) {
        const { dimension, detail, actual, limit } = projection.fault;
        const overLimit = await reviewHistoryOverLimit(
          this.projectDir,
          'prd_audit',
          dimension === 'history' ? (projection.fault.source === 'widening' ? 'widening' : 'history') : undefined,
          reviewAdmission,
          this.featureDesc,
          actual,
          limit,
        );
        if (overLimit) return reviewHistoryFaultResult('prd_audit', overLimit);
        const bounds = actual === undefined || limit === undefined ? '' : ` (actual ${actual}, limit ${limit})`;
        return {
          success: false,
          output: `prd-audit input projection fault: ${dimension}${bounds}${detail ? `: ${detail}` : ''}`,
          prdAuditFault: {
            kind: 'input',
            reason: `prd-audit input projection fault: ${dimension}${bounds}${detail ? `: ${detail}` : ''}`,
          },
        };
      }
      // The assignment is the production scoping boundary. Missing prior
      // typed authority deliberately selects the whole current inventory.
      const priorAudit = await readPrdAuditVerdict(this.projectDir);
      const priorValue = priorAudit.kind === 'present' && priorAudit.value.complete ? priorAudit.value : undefined;
      const changedDependencies = changedPrdAuditDependencies(priorValue, projection.projection.assignment);
      let auditAssignment =
        changedDependencies === undefined || changedDependencies.length === 0
          ? { kind: 'full' as const, reason: 'invalid-assignment' as const }
          : selectPrdAuditAssignment(projection.projection.assignment, changedDependencies);
      // Retention is an input to dispatch, not a terminal failure after a
      // scoped provider call. A prior unsettled judgment has no safe carried
      // authority, so send the complete current inventory now.
      if (
        auditAssignment.kind === 'scoped' &&
        (priorValue === undefined ||
          !hasSettledPrdAuditJudgment(priorValue.judgment, priorValue.recordedDispositions) ||
          !auditAssignment.retainedCriterionIds.every((id) =>
            priorValue.judgment.criterionJudgments.some((judgment) => judgment.criterionId === id),
          ))
      ) {
        auditAssignment = { kind: 'full', reason: 'invalid-assignment' };
      }
      const assignedCriterionIds =
        auditAssignment.kind === 'scoped'
          ? new Set(auditAssignment.assignedCriterionIds)
          : new Set(projection.projection.criteria.map((criterion) => criterion.id));
      const auditProjection = {
        ...projection.projection,
        criteria: projection.projection.criteria.filter((criterion) => assignedCriterionIds.has(criterion.id)),
      };
      const scopedDispatch = auditAssignment.kind === 'scoped';
      if (scopedDispatch) {
        await emitAcceptedScopedReplayAssignment(
          this.events,
          this.projectDir,
          'prd_audit',
          'replay retained independent criteria',
        );
      }
      try {
        const result = await this.executeProviderAwareSkillOneShot(
          step,
          {
            prompt: `PRD-AUDIT EVIDENCE (engine-owned, versioned):\n${JSON.stringify(auditProjection)}\n\nTerminal judgment shape (engine-owned): ${renderPrdAuditJudgmentShape(PRD_AUDIT_JUDGMENT_SCHEMA)}${scopedDispatch ? '\n\nEvery fresh criterion judgment must include structured supportingReferences.' : ''}`,
            systemPrompt,
            cwd: this.projectDir,
            dangerouslySkipPermissions: true,
            interactive: false,
            nativeSchema: PRD_AUDIT_JUDGMENT_SCHEMA,
          },
          state.complexity_tier,
          opts,
        );
        if (result) {
          this.callCount++;
          const providerExhausted =
            result.providerSetupExhaustion !== undefined ||
            (result.attempts.length > 0 && result.attempts.every((attempt) => attempt.outcome === 'unavailable'));
          if (!result.success && result.nativeSchemaUnsupported) {
            const provider =
              result.actualProvider ?? result.preferredProvider ?? this.configuredProviders[0] ?? 'selected provider';
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              prdAuditFault: {
                kind: 'capability',
                reason: `prd_audit cannot enforce its native output schema with selected provider [${provider}]: missing nativeSchemaCapability.nativeOutputSchema. Recovery action: select or update ${provider} to declare nativeSchemaCapability.nativeOutputSchema.`,
              },
            };
          }
          if (
            !result.success &&
            (result.authFailure ||
              result.rateLimited ||
              result.commandUnresolved ||
              result.modelUnavailable ||
              providerExhausted)
          ) {
            return this.toStepRunResult(step, result);
          }
          // A provider failure is authoritative even if an adapter happened to
          // leave a structured-looking value behind.  Never validate/persist a
          // partial terminal result over the provider's own failure reason.
          if (!result.success) return this.toStepRunResult(step, result);
          if (reviewAdmission.kind === 'admitted') {
            const lost = await confirmReviewSettlement(this.projectDir, 'prd_audit', reviewAdmission);
            if (lost) return { ...this.toStepRunResult(step, result), ...reviewHistoryFaultResult('prd_audit', lost) };
          }
          if (result.structuredResultFailure !== undefined || result.finalStructuredResult === undefined) {
            return { ...this.toStepRunResult(step, result), success: false, output: 'structured-result-missing' };
          }
          const requirements = 'sources' in projection.projection.prd ? projection.projection.prd.sources : [];
          const validated = validatePrdAuditJudgment(result.finalStructuredResult, {
            criteria: auditProjection.criteria,
            requirements,
            tasks: projection.projection.tasks,
            waivedRequirements:
              'waivedRequirements' in projection.projection.prd ? projection.projection.prd.waivedRequirements : [],
            supportingReferences: supportingReferencesForAssignment(
              projection.projection.assignment,
              assignedCriterionIds,
            ),
            requireSupportingReferences: scopedDispatch,
          });
          let currentHead: string | null = null;
          try {
            const head = await this.gitRunner(['rev-parse', 'HEAD']);
            currentHead = head.exitCode === 0 && head.stdout.trim().length > 0 ? head.stdout.trim() : null;
          } catch {
            // A stamp is required authority evidence. Treat a Git invocation
            // failure exactly like an empty or non-zero rev-parse result.
          }
          if (currentHead === null) {
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              output:
                'prd-audit authority persistence failed: reviewed code stamp unavailable (git rev-parse HEAD failed or returned empty output)',
            };
          }
          const reviewedHead = projection.projection.changes.head;
          if (currentHead !== reviewedHead) {
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              output: `reviewed HEAD moved during prd_audit review (projected ${reviewedHead}, current ${currentHead})`,
            };
          }
          const codeStamp = reviewedHead;
          if (!validated.ok) {
            if (validated.judgment) {
              const persistenceFailure = await this.persistPrdAuditJudgment(
                step,
                result,
                {
                  complete: false,
                  judgment: validated.judgment,
                  diagnostics: validated.diagnostics,
                  recordedDispositions: [],
                },
                { attemptId: opts?.runId ?? this.runId, codeStamp },
              );
              if (persistenceFailure) return persistenceFailure;
            }
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              output: `structured-result-rejected: ${validated.diagnostics.join('; ')}`,
            };
          }
          let completeJudgment = validated.judgment;
          if (validated.ok && auditAssignment.kind === 'scoped') {
            const retained = priorValue?.judgment.criterionJudgments.filter((judgment) =>
              auditAssignment.retainedCriterionIds.includes(judgment.criterionId),
            );
            const retainable =
              retained !== undefined &&
              retained.length === auditAssignment.retainedCriterionIds.length &&
              priorValue !== undefined &&
              hasSettledPrdAuditJudgment(priorValue.judgment, priorValue.recordedDispositions);
            if (!retainable) {
              return {
                ...this.toStepRunResult(step, result),
                success: false,
                output: 'scoped prd-audit retention unavailable; full audit is required',
              };
            }
            const joined = validatePrdAuditJudgment(
              // The typed store carries engine-added fields. Re-run the
              // public contract over the reviewer-shaped fields so the
              // full-set join remains the single authority check.
              toReviewerShapedPrdAuditJudgment({
                criterionJudgments: [...validated.judgment.criterionJudgments, ...retained],
                noOwnerObservations: validated.judgment.noOwnerObservations,
              }),
              {
                criteria: projection.projection.criteria,
                requirements,
                tasks: projection.projection.tasks,
                waivedRequirements:
                  'waivedRequirements' in projection.projection.prd ? projection.projection.prd.waivedRequirements : [],
                supportingReferences: supportingReferencesForAssignment(
                  projection.projection.assignment,
                  new Set(projection.projection.criteria.map((criterion) => criterion.id)),
                ),
              },
            );
            if (!joined.ok) {
              return {
                ...this.toStepRunResult(step, result),
                success: false,
                output: `scoped prd-audit join rejected: ${joined.diagnostics.join('; ')}`,
              };
            }
            const retainedAttemptByCriterion = new Map(
              retained.map((judgment) => [judgment.criterionId, judgment.judgingAttempt] as const),
            );
            completeJudgment = {
              ...joined.judgment,
              criterionJudgments: joined.judgment.criterionJudgments.map((judgment) => ({
                ...judgment,
                ...(retainedAttemptByCriterion.get(judgment.criterionId) === undefined
                  ? {}
                  : { judgingAttempt: retainedAttemptByCriterion.get(judgment.criterionId) }),
              })),
            };
          }
          // Attribution is engine-owned and survives later scoped joins:
          // retained judgments keep their prior attempt, while fresh provider
          // output is stamped by this attempt exactly once.
          completeJudgment = {
            ...completeJudgment,
            criterionJudgments: completeJudgment.criterionJudgments.map((judgment) => ({
              ...judgment,
              judgingAttempt: judgment.judgingAttempt ?? opts?.runId ?? this.runId,
            })),
          };
          const reusableCoverage = hasSettledPrdAuditJudgment(completeJudgment, [])
            ? await prdAuditReviewCoverage(projection.projection, this.featureDesc || basename(this.projectDir))
            : {};
          const persistenceFailure = await this.persistPrdAuditJudgment(
            step,
            result,
            {
              complete: true,
              judgment: completeJudgment,
              diagnostics: [],
              recordedDispositions: [],
              assignment: projection.projection.assignment,
              ...reusableCoverage,
            },
            { attemptId: opts?.runId ?? this.runId, codeStamp },
          );
          if (persistenceFailure) return persistenceFailure;
          return this.toStepRunResult(step, result);
        }
      } catch (error) {
        this.callCount++;
        const errorMessage = error instanceof Error ? error.message : String(error);
        this.log(`Session for ${step} exited with error: ${errorMessage}`);
        return { success: false, output: `Session for ${step} exited with error: ${errorMessage}` };
      }
    }

    // As-built architecture review is a provider-native, schema-constrained
    // judgement. It always takes the fresh one-shot branch: the engine owns
    // both the bounded input projection and the output contract, while the
    // provider-aware executor retains candidate routing and scratch lifecycle.
    if (step === 'architecture_review_as_built' && this.providerRuntimes) {
      const schemaCandidates = this.configuredProviders.filter(
        (provider) => this.providerRuntimes!.nativeSchemaCapabilityFor(provider)?.nativeOutputSchema === true,
      );
      if (schemaCandidates.length === 0) {
        return {
          success: false,
          asBuiltFault: {
            kind: 'capability',
            reason: `architecture_review_as_built cannot enforce its native output schema: candidate set [${this.configuredProviders.join(', ')}] has no provider declaring nativeSchemaCapability.nativeOutputSchema. Recovery action: select or update a candidate that declares nativeSchemaCapability.nativeOutputSchema.`,
          },
        };
      }
      const featurePlanPath =
        this.planPathOverride ?? (await resolveFeaturePlanPath(this.projectDir, this.featureDesc || undefined));
      const dispatchHeadResult = await this.gitRunner(['rev-parse', 'HEAD']);
      const dispatchHead =
        dispatchHeadResult.exitCode === 0 && dispatchHeadResult.stdout.trim().length > 0
          ? dispatchHeadResult.stdout.trim()
          : null;
      const reviewAdmission = await admitReviewDispatch(
        this.projectDir,
        { gate: 'architecture_review_as_built', slug: this.featureDesc || undefined },
        { events: this.events },
      );
      if (reviewAdmission.kind === 'unavailable')
        return reviewHistoryFaultResult('architecture_review_as_built', reviewAdmission.fault);
      const projection = await buildAsBuiltProjection(
        this.projectDir,
        undefined,
        {
          tier: state.complexity_tier,
          config: this.config as import('./as-built-policy.js').AsBuiltPolicyConfig,
        },
        featurePlanPath,
      );
      if (!projection.ok) {
        const { dimension, detail, actual, limit } = projection.fault;
        const overLimit = await reviewHistoryOverLimit(
          this.projectDir,
          'architecture_review_as_built',
          dimension === 'prior-findings' ? 'findings' : undefined,
          reviewAdmission,
          this.featureDesc,
          actual,
          limit,
        );
        if (overLimit) return reviewHistoryFaultResult('architecture_review_as_built', overLimit);
        const bounds = actual === undefined || limit === undefined ? '' : ` (actual ${actual}, limit ${limit})`;
        return {
          success: false,
          output: `as-built input projection fault: ${dimension}${bounds}${detail ? `: ${detail}` : ''}`,
          asBuiltFault: {
            kind: 'input',
            reason: `as-built input projection fault: ${dimension}${bounds}${detail ? `: ${detail}` : ''}`,
          },
        };
      }
      try {
        // A prior clean, complete verdict may supply only obligations which the
        // current engine assignment did not reopen.  The provider sees the
        // fresh subset; the engine alone joins its coverage back into one
        // complete verdict.  Missing assignment/coverage deliberately widens
        // to the projection's ordinary fresh review.
        const priorAsBuilt = await readAsBuiltVerdict(this.projectDir);
        const priorValue = priorAsBuilt.kind === 'present' ? priorAsBuilt.value : undefined;
        const completeAssignment = projection.projection.assignment;
        const head = await this.gitRunner(['rev-parse', 'HEAD']);
        const codeStamp = head.exitCode === 0 && head.stdout.trim().length > 0 ? head.stdout.trim() : null;
        const attemptId = opts?.runId ?? this.runId;
        const currentCoverageBindings = await asBuiltReviewCoverage(
          projection.projection,
          this.featureDesc || basename(this.projectDir),
          codeStamp,
        );
        if (
          currentCoverageBindings.reviewCoverageInventory === undefined ||
          currentCoverageBindings.reviewCoverageAuthority === undefined
        ) {
          return { success: false, output: 'as-built review coverage engine identity is unavailable' };
        }
        const currentCoverage = captureReviewCoverage(currentCoverageBindings.reviewCoverageInventory, {
          ...currentCoverageBindings.reviewCoverageAuthority,
          gate: 'architecture_review_as_built',
          attempt: attemptId,
        });
        const canRetain =
          priorValue !== undefined &&
          priorValue.assignment !== undefined &&
          priorValue.verdict.verdict === 'APPROVED' &&
          priorValue.verdict.coverage !== undefined &&
          currentCoverage !== undefined &&
          !completeAssignment.obligations.some((obligation) => obligation.component === '<global>');
        const frontier = canRetain
          ? compareReviewCoverageUnits(priorValue!.reviewCoverage, currentCoverage)
          : undefined;
        const scoped = frontier?.kind === 'scoped';
        const freshKeys = new Set(
          scoped ? frontier.reverify : completeAssignment.obligations.map((obligation) => obligation.key),
        );
        const retainedKeys = new Set(scoped ? frontier.retained : []);
        const removedForAssessment = scoped ? frontier.removedForAssessment : [];
        const freshAssignment = {
          version: 1 as const,
          obligations: completeAssignment.obligations.filter((obligation) => freshKeys.has(obligation.key)),
        };
        const retainedObligations = completeAssignment.obligations.filter((obligation) =>
          retainedKeys.has(obligation.key),
        );
        if (scoped) {
          await emitAcceptedScopedReplayAssignment(
            this.events,
            this.projectDir,
            'architecture_review_as_built',
            'replay retained independent obligations',
          );
        }
        const result = await this.executeProviderAwareSkillOneShot(
          step,
          {
            prompt: `${renderAsBuiltProjection({ ...projection.projection, assignment: freshAssignment })}\n${
              removedForAssessment.length === 0
                ? ''
                : `\nRetired obligations requiring explicit assessment: ${removedForAssessment.join(', ')}. Return one removals entry with disposition assessed for each.\n`
            }${renderAsBuiltVerdictShape(AS_BUILT_VERDICT_SCHEMA)}`,
            systemPrompt,
            cwd: this.projectDir,
            dangerouslySkipPermissions: true,
            interactive: false,
            nativeSchema: AS_BUILT_VERDICT_SCHEMA,
          },
          state.complexity_tier,
          opts,
        );
        if (result) {
          this.callCount++;
          // Provider failures retain their existing auth/rate-limit/unresolved-command
          // and availability routing. Structured-output diagnostics are considered
          // only after those adapter classifications have had a chance to win.
          const providerExhausted =
            result.providerSetupExhaustion !== undefined ||
            (result.attempts.length > 0 && result.attempts.every((attempt) => attempt.outcome === 'unavailable'));
          if (!result.success && result.nativeSchemaUnsupported) {
            const provider =
              result.actualProvider ?? result.preferredProvider ?? this.configuredProviders[0] ?? 'selected provider';
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              asBuiltFault: {
                kind: 'capability',
                reason: `architecture_review_as_built cannot enforce its native output schema with selected provider [${provider}]: missing nativeSchemaCapability.nativeOutputSchema. Recovery action: select or update ${provider} to declare nativeSchemaCapability.nativeOutputSchema.`,
              },
            };
          }
          if (
            !result.success &&
            (result.authFailure ||
              result.rateLimited ||
              result.commandUnresolved ||
              result.modelUnavailable ||
              providerExhausted)
          ) {
            return this.toStepRunResult(step, result);
          }
          if (!result.success) return this.toStepRunResult(step, result);
          if (reviewAdmission.kind === 'admitted') {
            const lost = await confirmReviewSettlement(
              this.projectDir,
              'architecture_review_as_built',
              reviewAdmission,
            );
            if (lost)
              return {
                ...this.toStepRunResult(step, result),
                ...reviewHistoryFaultResult('architecture_review_as_built', lost),
              };
          }
          if (result.structuredResultFailure !== undefined || result.finalStructuredResult === undefined) {
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              output: 'structured-result-missing',
            };
          }
          const validated = validateAsBuiltVerdict(result.finalStructuredResult);
          if (!validated.ok) {
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              output: `structured-result-rejected: ${validated.field}: ${validated.requirement}`,
            };
          }
          const assignedCoverage = freshAssignment.obligations.map((obligation) => ({
            key: obligation.key,
            references: obligation.references,
          }));
          // A scoped clean result is authority only when the provider has
          // positively accounted for every engine-selected obligation.  The
          // projection remains the source of the keys and locations; provider
          // prose cannot add or retain an obligation by itself.
          const completesGate =
            validated.verdict.verdict === 'APPROVED' ||
            validated.verdict.verdict === 'APPROVED WITH DRIFT NOTES' ||
            (validated.verdict.verdict === 'PLAN_GAP' && validated.verdict.outcomeDelivered);
          if (
            assignedCoverage.length > 0 &&
            completesGate &&
            !hasCompleteAsBuiltCoverage(validated.verdict.coverage, assignedCoverage)
          ) {
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              output:
                'structured-result-rejected: coverage: every assigned architecture obligation requires current positive coverage',
            };
          }
          const retainedCoverage = retainedObligations.map((obligation) =>
            priorValue!.verdict.coverage!.find((coverage) => coverage.key === obligation.key),
          );
          if (retainedCoverage.some((coverage) => coverage === undefined)) {
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              output: 'scoped as-built retention unavailable; full review is required',
            };
          }
          const provenRetainedCoverage = retainedCoverage as NonNullable<(typeof retainedCoverage)[number]>[];
          const completeVerdict =
            retainedCoverage.length === 0
              ? validated.verdict
              : { ...validated.verdict, coverage: [...(validated.verdict.coverage ?? []), ...provenRetainedCoverage] };
          if (
            completesGate &&
            completeAssignment.obligations.length > 0 &&
            !hasCompleteAsBuiltCoverage(
              completeVerdict.coverage,
              completeAssignment.obligations.map((obligation) => ({
                key: obligation.key,
                references: obligation.references,
              })),
            )
          ) {
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              output: 'scoped as-built join rejected: complete current coverage is required',
            };
          }
          const head = await this.gitRunner(['rev-parse', 'HEAD']);
          const currentHead = head.exitCode === 0 && head.stdout.trim().length > 0 ? head.stdout.trim() : null;
          // A production dispatch always has a Git revision. Keep the legacy
          // unstamped fixture/adapter path intact, but never persist an
          // authority result when a known dispatch revision changed in flight.
          if (dispatchHead !== null && currentHead !== dispatchHead) {
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              output: `reviewed HEAD moved during architecture_review_as_built review (projected ${dispatchHead}, current ${currentHead ?? 'unavailable'})`,
            };
          }
          const coverage =
            completesGate && completeAssignment.obligations.length > 0
              ? await asBuiltReviewCoverage(
                  projection.projection,
                  this.featureDesc || basename(this.projectDir),
                  codeStamp,
                )
              : undefined;
          // Coverage reconciliation is an engine decision, not a report
          // concatenation. The provider supplies only the newly assigned
          // positive keys; retained keys keep their original attempt identity.
          let joinedDispositions: import('./review-coverage.js').ReviewCoverageJoinResult | undefined;
          if (scoped && priorValue?.reviewCoverage && coverage && currentCoverage) {
            const joined = joinReviewCoverage({
              prior: priorValue.reviewCoverage,
              current: currentCoverage,
              assignment: {
                retained: retainedObligations.map((obligation) => obligation.key),
                assigned: freshAssignment.obligations.map((obligation) => obligation.key),
                removedForAssessment,
              },
              retained: retainedObligations.map((obligation) => ({
                key: obligation.key,
                attribution:
                  priorValue.reviewCoverageDispositions?.find((entry) => entry.key === obligation.key)?.attribution ??
                  priorValue.attemptId,
              })),
              fresh: {
                attempt: attemptId,
                units: (validated.verdict.coverage ?? []).map((entry) => ({
                  key: entry.key,
                  attribution: attemptId,
                })),
                removals: (validated.verdict.removals ?? []).map((entry) => ({
                  key: entry.key,
                  attribution: attemptId,
                  disposition: entry.disposition,
                })),
              },
            });
            if (joined.kind !== 'complete') {
              return {
                ...this.toStepRunResult(step, result),
                success: false,
                output: 'scoped as-built join rejected: replay coverage is incomplete',
              };
            }
            joinedDispositions = joined;
          }
          const references = await resolveAsBuiltReferences(completeVerdict, this.projectDir, featurePlanPath);
          if (!references.ok) {
            return {
              ...this.toStepRunResult(step, result),
              success: false,
              output: `structured-result-rejected: ${references.field}: ${references.requirement}`,
            };
          }
          await persistAsBuiltVerdict(this.projectDir, stampAsBuiltFindingIds(references.verdict, attemptId), {
            attemptId,
            codeStamp,
            policy: projection.projection.policy,
            assignment: completeAssignment,
            ...(joinedDispositions?.kind === 'complete'
              ? {
                  reviewCoverage: joinedDispositions.coverage,
                  reviewCoverageDispositions: joinedDispositions.dispositions,
                }
              : (coverage ?? {})),
          });
          return this.toStepRunResult(step, result);
        }
      } catch (error) {
        this.callCount++;
        const errorMessage = error instanceof Error ? error.message : String(error);
        this.log(`Session for ${step} exited with error: ${errorMessage}`);
        return { success: false, output: `Session for ${step} exited with error: ${errorMessage}` };
      }
    }

    // Every dispatch reaches the provider through invoke(). `interactive`
    // selects the REPL; non-REPL collaborative steps still receive the
    // machine envelope and streaming observations.
    if (autonomous) {
      if (this.providerRuntimes && branchSessionId === undefined) {
        if (step === 'remediate') {
          try {
            const remediationRequest = opts?.remediationRequest;
            const reconciliation =
              remediationRequest?.mode === 'prd-widening-reconciliation' ? remediationRequest : undefined;
            const applicability =
              remediationRequest?.mode === 'prd-policy-applicability' ? remediationRequest : undefined;
            const gapPlan = remediationRequest?.mode === 'gap-plan' ? remediationRequest : undefined;
            if (gapPlan || applicability) {
              const schemaCandidates = this.configuredProviders.filter(
                (provider) => this.providerRuntimes!.nativeSchemaCapabilityFor(provider)?.nativeOutputSchema === true,
              );
              if (schemaCandidates.length === 0) {
                return {
                  success: false,
                  output: `remediate ${gapPlan ? 'gap-plan' : 'PRD policy applicability'} cannot enforce its native output schema: candidate set [${this.configuredProviders.join(', ')}] has no provider declaring nativeSchemaCapability.nativeOutputSchema. Recovery action: select or update a candidate that declares nativeSchemaCapability.nativeOutputSchema.`,
                };
              }
            }
            const reconciliationInput =
              reconciliation === undefined
                ? undefined
                : `PRD WIDENING RECONCILIATION INPUT (engine-owned):\n${reconciliation.projection}`;
            const applicabilityInput =
              applicability === undefined
                ? undefined
                : `PRD POLICY APPLICABILITY INPUT (engine-owned):\n${applicability.projection}`;
            const gapPlanInput =
              gapPlan === undefined
                ? undefined
                : `REMEDIATION GAP-PLAN INPUT (engine-owned):\n${JSON.stringify(renderRemediationPromptProjection(gapPlan.projection, gapPlan.history))}\n\nTerminal remediation-plan shape (engine-owned): ${renderRemediationPlanShape()}`;
            const result = await this.executeProviderAwareSkillOneShot(
              step,
              {
                // executeProviderAwareSkillOneShot prepends the selected
                // provider's skill invocation for a schema request. Keep the
                // supplied projection separate so that command appears once.
                prompt: reconciliationInput ?? applicabilityInput ?? gapPlanInput ?? prompt,
                systemPrompt:
                  reconciliation || applicability
                    ? `${systemPrompt}\n\nJudge only semantic same/different/uncertain relations. For policy applicability, assess every supplied behavior against every rule: use matches only where the rule governs that complete behavior, mismatch where it does not, and uncertain when evidence cannot decide. Do not grant authority or create BUILD work.`
                    : systemPrompt,
                cwd: this.projectDir,
                dangerouslySkipPermissions: true,
                ...(reconciliation
                  ? { nativeSchema: reconciliation.nativeSchema }
                  : applicability
                    ? { nativeSchema: applicability.nativeSchema }
                    : gapPlan
                      ? { nativeSchema: REMEDIATION_PLAN_SCHEMA }
                      : {}),
              },
              state.complexity_tier,
              opts,
            );
            if (result) {
              this.callCount++;
              if (reconciliation && result.success && result.finalStructuredResult === undefined) {
                return { success: false, output: 'PRD widening reconciliation returned no native structured result.' };
              }
              if (applicability && result.success && result.finalStructuredResult === undefined) {
                return { success: false, output: 'PRD policy applicability returned no native structured result.' };
              }
              if (gapPlan && result.success && result.finalStructuredResult === undefined) {
                return { ...this.toStepRunResult(step, result), success: false, output: 'structured-result-missing' };
              }
              if (gapPlan && result.success) {
                const validated = validateRemediationPlan(result.finalStructuredResult, gapPlan.projection);
                if (validated.kind === 'rejected') {
                  const rejections =
                    validated.rejected === undefined ? '' : `; rejections: ${JSON.stringify(validated.rejected)}`;
                  return {
                    ...this.toStepRunResult(step, result),
                    success: false,
                    output: `structured-result-rejected: ${validated.diagnostics.join('; ')}${rejections}`,
                    finalStructuredResult: undefined,
                  };
                }
                const persisted = await persistRemediationPlan(
                  this.projectDir,
                  {
                    attemptId: opts?.runId ?? this.runId,
                    source: gapPlan.projection.source,
                    requiredReferences: gapPlan.projection.requiredReferences,
                    dispositions: validated.dispositions,
                  },
                  this.remediationPlanStoreFilesystem === undefined
                    ? undefined
                    : { filesystem: this.remediationPlanStoreFilesystem },
                  opts?.child,
                );
                if (persisted.kind === 'persistence-fault') {
                  return {
                    ...this.toStepRunResult(step, result),
                    success: false,
                    output: `persistence-fault: ${persisted.reason}`,
                    finalStructuredResult: undefined,
                  };
                }
              }
              return this.toStepRunResult(step, result);
            }
          } catch (error) {
            this.callCount++;
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.log(`Session for ${step} exited with error: ${errorMessage}`);
            return {
              success: false,
              output: `Session for ${step} exited with error: ${errorMessage}`,
            };
          }
        }
        return this.runProviderAwareNormal(
          step,
          state,
          opts,
          prompt,
          systemPrompt,
          false,
          undefined,
          customSkill,
          'skill',
          resolvedSkillName,
        );
      }
      return this.runAutonomous(
        step,
        prompt,
        resume,
        systemPrompt,
        resolved,
        branchSessionId,
        state.complexity_tier,
        opts?.executionContext,
      );
    }

    // Open a REPL when the step is designed for user conversation AND we're
    // not in auto mode (auto = unattended, must still one-shot so the flow
    // advances). In interactive mode, open REPL for all conversational steps
    // except one-shot analysis steps. Otherwise dispatch print mode.
    let interactive: boolean;
    if (this.mode === 'interactive') {
      // In interactive mode, open REPL for all conversational steps except
      // one-shot steps that generate artifacts without user input
      const oneShotSteps = new Set(['complexity', 'conflict_check', 'architecture_diagram', 'rebase']);
      interactive = !oneShotSteps.has(step);
    } else if (this.mode === 'auto') {
      interactive = false;
    } else {
      // default mode: REPL only for explicitly conversational steps
      interactive = INTERACTIVE_STEPS.has(step);
    }

    if (this.providerRuntimes && branchSessionId === undefined) {
      return this.runProviderAwareNormal(
        step,
        state,
        opts,
        prompt,
        systemPrompt,
        true,
        interactive,
        customSkill,
        'skill',
        resolvedSkillName,
      );
    }

    // Consult the availability cache before dispatch so a model already
    // known-dead is not handed to the unified dispatch entry —
    // effectiveModel() substitutes a live model and fires its warning.
    const { model: effectiveModel } = this.modelAvailability.effectiveModel(resolved.model);
    if (effectiveModel === resolved.model && this.modelAvailability.dead.has(resolved.model)) {
      return {
        success: false,
        output: `Model fallback ladder exhausted: no live model remains after ${resolved.model}.`,
      };
    }
    const streamConsumer = interactive ? undefined : this.createProviderStreamConsumer(step, this.providerKey);

    try {
      const managedGhObservationCoverage = this.providerExecutionContext?.managedSessionContext
        ? await prepareNativeManagedGhObservation(this.provider, this.providerExecutionContext.managedSessionContext)
        : undefined;
      const result = await this.provider.invoke({
        prompt,
        sessionId: branchSessionId ?? this.sessionId,
        resume,
        interactive,
        cwd: this.projectDir,
        // In auto mode there is no human to approve permissions, and the spawned
        // `claude` would otherwise launch in the user's default permission mode
        // (which may be `plan` → ALL writes blocked, so e.g. prd can never
        // save its `.docs/specs/` PRD and the step loops). Skip permissions so the
        // step can write, like autonomous steps. Interactive REPL mode (non-auto)
        // keeps prompts so the user approves.
        dangerouslySkipPermissions: this.mode === 'auto',
        systemPrompt,
        model: effectiveModel,
        effort: resolved.effort,
        ...(this.providerExecutionContext?.managedSessionContext
          ? { managedSessionContext: this.providerExecutionContext.managedSessionContext }
          : {}),
        ...(streamConsumer ? { streamConsumer } : {}),
      });
      await this.emitScalarProviderAttempt(
        step,
        result,
        effectiveModel,
        resolved.effort,
        state.complexity_tier,
        opts?.executionContext,
      );
      this.callCount++;

      if (branchSessionId === undefined) {
        this.sessionStarted = true;

        // Persist marker and session ID after first success.
        if (this.pipelineDir) {
          await this.ensurePipelineDir();
          await writeFile(join(this.pipelineDir, 'session-created'), '1', 'utf-8');
          // After successful first marker write, we know a session has been established.
          // Mark that for future mid-run detection.
          this.wasSessionMarkerFoundOnInit = true;
        }
      }

      return {
        success: true,
        ...(managedGhObservationCoverage ? { managedGhObservationCoverage } : {}),
      };
    } catch (error) {
      this.callCount++;
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.log(`Session for ${step} exited with error: ${errorMessage}`);
      return { success: false, output: `Session for ${step} exited with error: ${errorMessage}` };
    } finally {
      streamConsumer?.close();
    }
  }

  private async runProviderAwareNormal(
    step: StepName,
    state: ConductState,
    opts: StepRunOptions | undefined,
    prompt: string,
    systemPrompt: string,
    streaming: boolean,
    interactive = false,
    customSkill?: string,
    invocationKind: 'skill' | 'free-form' = 'skill',
    resolvedSkillName?: string,
  ): Promise<StepRunResult> {
    const sessions = opts?.providerSessions ?? this.sessionStore;
    if (!this.providerRuntimes || !sessions) {
      throw new Error('Provider-aware normal dispatch requires runtimes and a session store');
    }

    const invocationOptions = this.withFeatureDiagnosticLog({
      prompt,
      systemPrompt,
      cwd: this.projectDir,
      dangerouslySkipPermissions: streaming ? this.mode === 'auto' : true,
      ...(streaming ? { interactive } : {}),
      ...(this.providerExecutionContext?.managedSessionContext
        ? { managedSessionContext: this.providerExecutionContext.managedSessionContext }
        : {}),
      ...(opts?.abortSignal === undefined ? {} : { abortSignal: opts.abortSignal }),
      ...(step === 'build' && opts?.routedPrerequisiteClaim ? { nativeSchema: PREREQUISITE_CLAIM_SCHEMA } : {}),
    });
    const safety = this.candidateSafetyFor(step);
    try {
      const result = await this.dispatchProviderWithLifecycleSupervision(
        step,
        invocationOptions,
        (options, onPreparationRevoked) =>
          this.providerExecutor({
            step,
            configuredProviders: this.configuredProviders,
            preferredProvider: this.config?.steps?.[step]?.llm_provider,
            runtimes: this.providerRuntimes!,
            sessions,
            config: this.config,
            tier: state.complexity_tier,
            attempt: opts?.attempt ?? 1,
            captureAttempt: opts?.captureAttempt,
            runId: this.runId,
            nativeSchemaScratch: {
              worktreeRoot: this.projectDir,
              repository: this.projectDir,
              featureSlug: this.featureDesc || basename(this.projectDir),
            },
            executionContext: opts?.executionContext,
            escalate: opts?.escalate ?? true,
            modelOverride: opts?.modelOverride ?? this.modelOverride,
            effortOverride: opts?.effortOverride ?? this.effortOverride,
            ...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
            taskAttribution: this.taskAttribution,
            providerAvailability: this.providerExecutionContext?.providerAvailability,
            withCandidateSafety: safety?.wrapper ?? this.withCandidateSafety,
            prepareCandidateSelfHost:
              this.providerExecutionContext?.prepareCandidateSelfHost ?? this.prepareCandidateSelfHost,
            onPreparationRevoked,
            ...this.shipValidatorFallbackOption(step),
            prepareManagedSessionObservation: this.providerExecutionContext?.prepareManagedSessionObservation,
            onAttempt: this.providerAttempt,
            onCandidateStart: this.providerCandidateStart,
            warn: this.providerWarn,
            options,
            ...(invocationKind === 'skill' &&
            (Object.prototype.hasOwnProperty.call(STEP_SKILL_INVOCATIONS, step) || customSkill !== undefined)
              ? {
                  optionsForCandidate: (candidateKey: string) => ({
                    ...options,
                    prompt:
                      customSkill === undefined
                        ? renderSkillInvocation(STEP_SKILL_INVOCATIONS[step]!, candidateKey, resolvedSkillName)
                        : renderAuxiliarySkillInvocation(customSkill, candidateKey),
                  }),
                }
              : {}),
          }),
        opts?.runId,
        opts?.executionContext,
      );
      const verifiedResult = safety?.verify(result) ?? result;
      this.callCount++;
      if (!opts?.providerSessions) {
        await this.persistProviderAwareSuccess(verifiedResult);
      }
      return this.toStepRunResult(step, verifiedResult);
    } catch (error) {
      this.callCount++;
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.log(`Session for ${step} exited with error: ${errorMessage}`);
      return { success: false, output: `Session for ${step} exited with error: ${errorMessage}` };
    }
  }

  private async executeProviderAwareOneShot(
    step: ProviderAwareFreeFormOneShotStep,
    options: ExecuteProviderCandidatesInput['options'],
    tier?: ComplexityTier,
    dispatch?: StepRunOptions,
  ): Promise<ProviderExecutionResult | undefined> {
    return this.executeProviderAwareOneShotCore({
      kind: 'free-form',
      step,
      options,
      tier,
      dispatch,
    });
  }

  private async executeProviderAwareSkillOneShot(
    step: ProviderAwareSkillOneShotStep,
    options: ExecuteProviderCandidatesInput['options'],
    tier?: ComplexityTier,
    dispatch?: StepRunOptions,
  ): Promise<ProviderExecutionResult | undefined> {
    return this.executeProviderAwareOneShotCore({
      kind: 'skill',
      step,
      options,
      tier,
      dispatch,
    });
  }

  private async executeProviderAwareOneShotCore(
    request: ProviderAwareOneShotRequest,
  ): Promise<ProviderExecutionResult | undefined> {
    if (!this.providerRuntimes || !this.sessionStore) return undefined;

    const skillInvocation = request.kind === 'skill' ? STEP_SKILL_INVOCATIONS[request.step] : undefined;
    const resolvedSkillName =
      skillInvocation?.kind === 'skill'
        ? await resolveSkillName(this.skillNameRoot, skillInvocation.skillName)
        : undefined;

    const safety = this.candidateSafetyFor(request.step);
    const invocationOptions = this.withFeatureDiagnosticLog(request.options);
    if (this.providerExecutionContext?.managedSessionContext) {
      invocationOptions.managedSessionContext = this.providerExecutionContext.managedSessionContext;
    }
    const result = await this.dispatchProviderWithLifecycleSupervision(
      request.step,
      invocationOptions,
      (options, onPreparationRevoked) =>
        this.providerExecutor({
          step: request.step,
          configuredProviders: this.configuredProviders,
          preferredProvider: this.config?.steps?.[request.step]?.llm_provider,
          runtimes: this.providerRuntimes!,
          sessions: request.dispatch?.providerSessions ?? this.sessionStore!.beginBranch(request.step),
          config: this.config,
          tier: request.tier,
          attempt: request.dispatch?.attempt ?? 1,
          captureAttempt: request.dispatch?.captureAttempt,
          runId: this.runId,
          nativeSchemaScratch: {
            worktreeRoot: this.projectDir,
            repository: this.projectDir,
            featureSlug: this.featureDesc || basename(this.projectDir),
          },
          executionContext: request.dispatch?.executionContext,
          escalate: request.dispatch?.escalate ?? true,
          modelOverride: request.dispatch?.modelOverride ?? this.modelOverride,
          effortOverride: request.dispatch?.effortOverride ?? this.effortOverride,
          ...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
          taskAttribution: this.taskAttribution,
          providerAvailability: this.providerExecutionContext?.providerAvailability,
          withCandidateSafety: safety?.wrapper ?? this.withCandidateSafety,
          prepareCandidateSelfHost:
            this.providerExecutionContext?.prepareCandidateSelfHost ?? this.prepareCandidateSelfHost,
          onPreparationRevoked,
          ...this.shipValidatorFallbackOption(request.step),
          prepareManagedSessionObservation: this.providerExecutionContext?.prepareManagedSessionObservation,
          onAttempt: this.providerAttempt,
          onCandidateStart: this.providerCandidateStart,
          warn: this.providerWarn,
          options,
          ...(request.kind === 'skill'
            ? {
                optionsForCandidate: (candidateKey: string) => ({
                  ...options,
                  prompt:
                    options.nativeSchema === undefined
                      ? renderSkillInvocation(STEP_SKILL_INVOCATIONS[request.step]!, candidateKey, resolvedSkillName)
                      : `${renderSkillInvocation(STEP_SKILL_INVOCATIONS[request.step]!, candidateKey, resolvedSkillName)}\n\n${options.prompt}`,
                }),
              }
            : {}),
        }),
      request.dispatch?.runId,
      request.dispatch?.executionContext,
    );
    return safety?.verify(result) ?? result;
  }

  /**
   * Starts the one provider-neutral preparation supervisor before candidate
   * resolution and carries its synchronous permit through the shared candidate
   * executor. Heartbeat pulses remain observational telemetry only.
   */
  private async dispatchProviderWithLifecycleSupervision(
    step: StepName,
    baseOptions: ExecuteProviderCandidatesInput['options'],
    run: (
      options: ExecuteProviderCandidatesInput['options'],
      onPreparationRevoked: NonNullable<ExecuteProviderCandidatesInput['onPreparationRevoked']>,
    ) => Promise<ProviderExecutionResult>,
    dispatchRunId?: string,
    executionContext?: ExecutionContext,
  ): Promise<ProviderExecutionResult> {
    const pulse = createHeartbeatPulse(this.projectDir, step);
    const providerStreamIntervalMs = resolveProviderStreamMinIntervalMs(this.config);
    // adr-2026-08-25-engine-stamped-ship-tail-verdict-run-identity D1: when the
    // engine supplies this dispatch's run identity, the provider-lifecycle
    // `attempt.id` IS that value — the id this dispatch logs and the id stamped
    // into the verdict sidecar are one value, so there is a single identity
    // authority per dispatch rather than two independently minted ids. A
    // recovery replacement attempt derives from the same identity (`#2`, `#3`)
    // so it stays attributable to the dispatch that owns it. Callers outside
    // the identity seam supply nothing and keep the run-scoped id format.
    let dispatchAttempt = 0;
    const nextAttempt = () => {
      const sequence = ++this.providerLifecycleAttempt;
      dispatchAttempt += 1;
      return {
        logicalStep: step,
        id: dispatchRunId
          ? dispatchAttempt === 1
            ? dispatchRunId
            : `${dispatchRunId}#${dispatchAttempt}`
          : `${this.runId}:${step}:${sequence}`,
      };
    };
    const supervisor = createProviderLifecycleSupervisor({
      attempt: nextAttempt(),
      recoveryCount: 0,
      preparationTimeoutMinutes: resolveProviderPreparationTimeoutMinutes(this.config),
      timer: this.providerLifecycleTimer,
      onLifecycleEvent: (event) => {
        void this.providerAttempt?.(event.step, executionContext ? { ...event, executionContext } : event);
      },
      recovery: {
        projectRoot: this.projectDir,
        episodeStore: this.providerLifecycleEpisodeStore,
        createReplacementAttempt: () => nextAttempt(),
      },
    });
    const deadTurn = resolveProviderDeadTurnConfig(this.config ?? {});
    const timeoutController = new AbortController();
    let timeout: { idleMinutes: number; cpuSeconds: number } | undefined;
    let watchdogAborted = false;
    // This is refined at the real candidate boundary below; retaining the
    // selected provider covers injected executors that do not expose one.
    let activeProvider: string | undefined = this.configuredProviders[0];
    let activeAttemptId: string | undefined;
    const callerSignal = baseOptions.abortSignal;
    const composedSignal = callerSignal
      ? AbortSignal.any([callerSignal, timeoutController.signal])
      : timeoutController.signal;
    const monitor = deadTurn.enabled
      ? new DeadTurnMonitor({
          config: deadTurn,
          sampler: this.providerDeadTurnSampler,
          ...this.providerDeadTurnMonitorOptions,
          onEvent: (observation, watched) => {
            void this.events?.emit({
              type: 'provider_dead_turn',
              step,
              provider: watched?.provider ?? activeProvider ?? 'unknown',
              attemptId: watched?.attemptId ?? activeAttemptId ?? 'unknown',
              ...observation,
            });
          },
          onEndAttempt: (observation) => {
            if (callerSignal?.aborted) return;
            timeout = { idleMinutes: observation.idleMinutes, cpuSeconds: observation.cpuSeconds };
            watchdogAborted = true;
            timeoutController.abort();
          },
        })
      : undefined;
    const stopOnCallerAbort = () => {
      if (!watchdogAborted) monitor?.stop();
    };
    callerSignal?.addEventListener('abort', stopOnCallerAbort, { once: true });
    if (callerSignal?.aborted) stopOnCallerAbort();
    try {
      const result = await supervisor.supervise((lease) => {
        activeAttemptId = lease.attempt.id;
        return run(
          {
            ...baseOptions,
            // Auxiliary provider paths (custom review, regrade, and coverage
            // binding) share this supervisor.  Stamp the daemon-owned context
            // here so none of those direct executor call sites can omit either
            // attribution or managed-observation preparation.
            ...(this.providerExecutionContext?.managedSessionContext
              ? { managedSessionContext: this.providerExecutionContext.managedSessionContext }
              : {}),
            onActivity: pulse,
            ...(monitor === undefined
              ? {}
              : {
                  abortSignal: composedSignal,
                  onSpawn: (processId?: number) =>
                    monitor.spawned(processId, {
                      provider: activeProvider ?? 'unknown',
                      attemptId: activeAttemptId ?? 'unknown',
                    }),
                  onActivity: () => {
                    pulse();
                    monitor.activity();
                  },
                }),
            providerStreamObserverForCandidate: (provider) => {
              activeProvider = provider;
              const throttle = createProviderStreamThrottle<ProviderStreamObservation>(
                (observation) => {
                  void this.events
                    ?.emit({
                      type: 'provider_stream_progress',
                      step,
                      provider,
                      ...observation,
                      ts: new Date().toISOString(),
                    })
                    .catch(() => {});
                },
                { minIntervalMs: providerStreamIntervalMs },
              );
              const heartbeat = setInterval(throttle.heartbeat, DEFAULT_PROVIDER_STREAM_HEARTBEAT_MS);
              heartbeat.unref(); // portability-ok: candidate-owned telemetry heartbeat is cleared at candidate close
              return {
                onProviderStream: throttle,
                close: () => {
                  clearInterval(heartbeat);
                  throttle.flush();
                },
              };
            },
            onProviderCandidateClose: () => monitor?.candidateClosed(),
            spawnPermit: lease.spawnPermit,
          },
          lease.onRevoked,
        );
      });
      if (isProviderLifecycleHalted(result)) {
        return mapProviderLifecycleHalt(result, this.configuredProviders[0] ?? 'unknown');
      }
      if (timeout !== undefined && watchdogAborted) {
        return {
          ...result,
          success: false,
          output: `provider-timeout: ${timeout.idleMinutes} idle minutes, ${timeout.cpuSeconds} CPU seconds\n${result.output}`,
          providerTimeout: timeout,
        };
      }
      return result;
    } finally {
      callerSignal?.removeEventListener('abort', stopOnCallerAbort);
      monitor?.stop();
    }
  }

  private withFeatureDiagnosticLog(
    options: ExecuteProviderCandidatesInput['options'],
  ): ExecuteProviderCandidatesInput['options'] {
    const diagnosticLog = this.providerExecutionContext?.diagnosticLog;
    return diagnosticLog ? { ...options, diagnosticLog } : options;
  }

  /**
   * BUILD/SHIP accepts an executor result only after the Task 14 boundary has
   * actually run. This catches injected executors that silently omit the
   * callback contract while returning a plausible success result.
   */
  private candidateSafetyFor(step: StepName):
    | {
        wrapper: WithCandidateSafety;
        verify: (result: ProviderExecutionResult) => ProviderExecutionResult;
      }
    | undefined {
    const boundary = this.providerExecutionContext?.withCandidateSafety ?? this.withCandidateSafety;
    if (!boundary || !['BUILD', 'SHIP'].includes(phaseForStep(step))) {
      return undefined;
    }
    let entered = false;
    return {
      wrapper: async (candidate, invoke) => {
        entered = true;
        return boundary(candidate, invoke);
      },
      verify: (result) => {
        if (entered || !result.success) return result;
        return {
          ...result,
          success: false,
          permissionDenied: true,
          output: 'Safety wrapper was not entered for this BUILD/SHIP provider attempt.',
        };
      },
    };
  }

  private providerAttribution(result: ProviderExecutionResult) {
    return {
      preferredProvider: result.preferredProvider,
      ...(result.actualProvider ? { actualProvider: result.actualProvider } : {}),
      attempts: result.attempts,
      ...(result.authentication ? { authentication: result.authentication } : {}),
      ...(result.observedIntervals ? { observedIntervals: result.observedIntervals } : {}),
      managedGhObservationCoverage: result.managedGhObservationCoverage,
      ...(result.providerSetupExhaustion ? { providerSetupExhaustion: result.providerSetupExhaustion } : {}),
    };
  }

  /** Translate untrusted provider output into the closed root-bus vocabulary. */
  private ciFailureReason(
    result: Pick<
      InvokeResult,
      'output' | 'commandUnresolved' | 'permissionDenied' | 'providerUnavailable' | 'executionDisposition'
    >,
  ): CiRepairDiagnosticReason {
    const text = `${result.output ?? ''}`.toLowerCase();
    if (result.commandUnresolved) return 'flag-invalid';
    if (result.permissionDenied || /permission|forbidden|\b403\b/.test(text)) return 'permission';
    if (/auth|unauthor|\b401\b/.test(text)) return 'auth';
    if (/timeout|timed out/.test(text)) return 'timeout';
    if (result.providerUnavailable) return 'provider-unavailable';
    if (/spawn|enoent|environment/.test(text)) return 'spawn-env';
    return result.executionDisposition === 'not-started' ? 'readiness-degraded' : 'unknown';
  }

  private createProviderStreamConsumer(step: StepName, provider: string): ProviderStreamCandidateObserver {
    const throttle = createProviderStreamThrottle<ProviderStreamObservation>(
      (observation) => {
        void this.events
          ?.emit({
            type: 'provider_stream_progress',
            step,
            provider,
            ...observation,
            ts: new Date().toISOString(),
          })
          .catch(() => {});
      },
      { minIntervalMs: resolveProviderStreamMinIntervalMs(this.config) },
    );
    const heartbeat = setInterval(throttle.heartbeat, DEFAULT_PROVIDER_STREAM_HEARTBEAT_MS);
    heartbeat.unref(); // portability-ok: consumer-owned heartbeat is cleared at dispatch close
    return {
      onProviderStream: throttle,
      close: () => {
        clearInterval(heartbeat);
        throttle.flush();
      },
    };
  }

  private async persistProviderAwareSuccess(result: ProviderExecutionResult): Promise<void> {
    if (!result.success) return;

    this.sessionStarted = true;
    if (result.actualProvider) {
      const session = this.sessionStore?.current(result.actualProvider);
      if (session) this.sessionId = session.id;
    }
    if (this.pipelineDir) {
      await this.ensurePipelineDir();
      await writeFile(join(this.pipelineDir, 'session-created'), '1', 'utf-8');
      this.wasSessionMarkerFoundOnInit = true;
    }
  }

  private toStepRunResult(step: StepName, result: ProviderExecutionResult): StepRunResult {
    const publicationDisposition =
      step === 'finish' && result.success ? parseFinishPrProseJudgment(result.output) : undefined;
    return {
      success: result.success,
      ...(result.shipValidatorCaptureFailure
        ? {
            output:
              `SHIP validator ${step} fallback edits could not be captured: ${result.shipValidatorCaptureFailure.reason}. ` +
              `The fallback checkout is retained at ${result.shipValidatorCaptureFailure.cwd}.`,
          }
        : result.output
          ? { output: result.output }
          : {}),
      ...(result.providerTimeout ? { providerTimeout: result.providerTimeout } : {}),
      ...(result.exitFacts !== undefined ? { exitFacts: result.exitFacts } : {}),
      provider: result.actualProvider ?? result.preferredProvider,
      ...(result.shipValidatorCaptureFailure || result.finalStructuredResult === undefined
        ? {}
        : { finalStructuredResult: result.finalStructuredResult }),
      ...(publicationDisposition !== undefined ? { publicationDisposition } : {}),
      ...(result.authFailure ? { authFailure: true } : {}),
      ...(result.commandUnresolved
        ? {
            commandUnresolved: true,
            ...(result.commandUnresolvedName ? { commandUnresolvedName: result.commandUnresolvedName } : {}),
          }
        : {}),
      ...(result.permissionDenied ? { permissionDenied: true } : {}),
      ...(result.providerSetupExhaustion ? { providerSetupExhaustion: result.providerSetupExhaustion } : {}),
      ...(result.rateLimited
        ? {
            rateLimited: true,
            ...(result.usageExhausted ? { usageExhausted: true } : {}),
            waitSeconds: result.waitSeconds ?? 300,
            ...(result.deadline !== undefined ? { deadline: result.deadline } : {}),
          }
        : {}),
      ...(result.authentication ? { authentication: result.authentication } : {}),
      ...(result.tokenUsage ? { tokenUsage: result.tokenUsage } : {}),
      ...(result.observedIntervals ? { observedIntervals: result.observedIntervals } : {}),
      // Coverage is deliberately carried even when its completeness is
      // unknown; absence of observed events is not evidence of no bypass.
      ...(result.managedGhObservationCoverage
        ? { managedGhObservationCoverage: result.managedGhObservationCoverage }
        : {}),
      ...(result.resolvedModel ? { model: result.resolvedModel } : {}),
      ...(result.resolvedEffort !== undefined ? { effort: result.resolvedEffort } : {}),
      preferredProvider: result.preferredProvider,
      ...(result.actualProvider ? { actualProvider: result.actualProvider } : {}),
      attempts: result.attempts,
    };
  }

  private async persistPrdAuditJudgment(
    step: StepName,
    result: ProviderExecutionResult,
    evidence: PrdAuditVerdictEvidence,
    identity: Pick<PersistedPrdAuditVerdict, 'attemptId' | 'codeStamp'>,
  ): Promise<StepRunResult | undefined> {
    try {
      await persistPrdAuditVerdict(this.projectDir, evidence, identity, { events: this.events });
      return undefined;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const stage =
        error instanceof PrdAuditVerdictPersistenceError && error.stage === 'history'
          ? `history file ${'.pipeline/prd-audit-history.json'}`
          : error instanceof PrdAuditVerdictPersistenceError && error.stage === 'report'
            ? `report output ${'.pipeline/prd-audit.md'}`
            : 'authority persistence';
      return { ...this.toStepRunResult(step, result), success: false, output: `prd-audit ${stage} failed: ${reason}` };
    }
  }

  private async runAutonomous(
    step: StepName,
    prompt: string,
    resume: boolean,
    systemPrompt: string,
    resolved: ResolvedStepConfig,
    branchSessionId?: string,
    tier?: ComplexityTier,
    executionContext?: ExecutionContext,
  ): Promise<StepRunResult> {
    // Resolve to a live model up front (skipping any already known-dead
    // model in this process) so a single ladder-covered invocation doesn't
    // waste an attempt on a model we already know is unavailable.
    const { model: effectiveModel } = this.modelAvailability.effectiveModel(resolved.model);

    // Track every model attempted during the ladder walk so a full-ladder
    // exhaustion failure names every model tried — diagnosable from
    // daemon.log alone without re-deriving the walk from the dead-set.
    const attemptedModels: string[] = [];
    const trackingProvider: LLMProvider = {
      invoke: (opts) => {
        attemptedModels.push(opts.model ?? '');
        return this.provider.invoke(opts);
      },
    };

    // Concurrent-group branch dispatch: use the branch-local session id
    // when provided, and never mutate this.sessionId/this.sessionStarted —
    // those belong exclusively to the shared main conductor session.
    const dispatchSessionId = branchSessionId ?? this.sessionId;
    const managedGhObservationCoverage = this.providerExecutionContext?.managedSessionContext
      ? await prepareNativeManagedGhObservation(this.provider, this.providerExecutionContext.managedSessionContext)
      : undefined;
    const managedGhObservation = managedGhObservationCoverage ? { managedGhObservationCoverage } : {};

    const result = await this.modelAvailability.invokeWithLadder(
      trackingProvider,
      {
        prompt,
        sessionId: dispatchSessionId,
        resume,
        dangerouslySkipPermissions: true,
        systemPrompt,
        model: effectiveModel,
        effort: resolved.effort,
        cwd: this.projectDir,
        ...(this.providerExecutionContext?.managedSessionContext
          ? { managedSessionContext: this.providerExecutionContext.managedSessionContext }
          : {}),
      },
      async () => {
        const { v4: uuidv4 } = await import('uuid');
        return { sessionId: uuidv4(), resume: false };
      },
    );
    await this.emitScalarProviderAttempt(
      step,
      result,
      attemptedModels.at(-1) || effectiveModel,
      resolved.effort,
      tier,
      executionContext,
    );
    this.callCount++;
    const observedIntervals = result.observedIntervals ? { observedIntervals: result.observedIntervals } : {};

    // Auth failure: operator's OAuth token is expired or invalid.
    // Report it — the conductor will halt and report the auth failure.
    if (result.authFailure) {
      return {
        success: false,
        output: result.output,
        authFailure: true,
        ...(result.authentication ? { authentication: result.authentication } : {}),
        ...managedGhObservation,
        ...observedIntervals,
      };
    }

    if (result.commandUnresolved) {
      return {
        success: false,
        output: result.output,
        commandUnresolved: true,
        ...(result.commandUnresolvedName ? { commandUnresolvedName: result.commandUnresolvedName } : {}),
        ...managedGhObservation,
        ...observedIntervals,
      };
    }

    if (result.permissionDenied) {
      return {
        success: false,
        output: result.output,
        permissionDenied: true,
        ...(result.authentication ? { authentication: result.authentication } : {}),
        ...managedGhObservation,
        ...observedIntervals,
      };
    }

    // Rate limit: surface wait seconds (from provider result, else fallback 300s).
    // Task 18: Also surface deadline-first deadline if parsed from message.
    if (result.rateLimited) {
      const waitSeconds = result.waitSeconds ?? 300;
      return {
        success: false,
        output: result.output,
        rateLimited: true,
        ...(result.usageExhausted ? { usageExhausted: true } : {}),
        waitSeconds,
        deadline: result.deadline,
        ...(result.authentication ? { authentication: result.authentication } : {}),
        ...managedGhObservation,
        ...observedIntervals,
      };
    }

    if (result.success) {
      // Branch dispatches (branchSessionId set) never touch the shared
      // main-conductor session state or its markers — see
      // adr-2026-07-10-concurrent-group-core.md.
      if (branchSessionId === undefined) {
        this.sessionStarted = true;
        if (this.pipelineDir) {
          await this.ensurePipelineDir();
          await writeFile(join(this.pipelineDir, 'session-created'), '1', 'utf-8');
          // After successful first marker write, we know a session has been established.
          // Mark that for future mid-run detection.
          this.wasSessionMarkerFoundOnInit = true;
        }
      }
      return {
        success: true,
        output: result.output,
        tokenUsage: result.tokenUsage,
        model: effectiveModel,
        ...(result.authentication ? { authentication: result.authentication } : {}),
        ...managedGhObservation,
        ...observedIntervals,
      };
    }

    // Full-ladder exhaustion: every attempted model reported unavailable.
    // Name them all in the output so the eventual HALT (if the conductor's
    // retry budget also exhausts) is diagnosable from daemon.log alone.
    if (result.modelUnavailable && attemptedModels.length > 1) {
      return {
        success: false,
        output: `${result.output} (model fallback ladder exhausted, tried: ${attemptedModels.join(', ')})`,
        model: effectiveModel,
        ...managedGhObservation,
        ...observedIntervals,
      };
    }

    return {
      success: false,
      output: result.output,
      model: effectiveModel,
      ...(result.authentication ? { authentication: result.authentication } : {}),
      ...managedGhObservation,
      ...observedIntervals,
    };
  }

  /** Emits scalar-provider telemetry without retaining invocation state on the runner. */
  private async emitScalarProviderAttempt(
    step: StepName,
    result: InvokeResult,
    model: string,
    effort: EffortLevel,
    tier: ComplexityTier | undefined,
    executionContext: ExecutionContext | undefined,
  ): Promise<void> {
    try {
      await this.providerAttempt?.(
        step,
        buildProviderAttemptMetadata({
          providerKey: this.providerKey,
          executionContext,
          result,
          preferredProvider: this.providerKey,
          resolvedModel: model,
          resolvedEffort: effort,
          tier,
        }),
      );
    } catch {
      // Attempt metadata is observational and must not alter scalar dispatch.
    }
  }

  async resetSession(step?: StepName, providerKey = this.providerKey): Promise<void> {
    if (this.sessionStore && step !== undefined) {
      await this.sessionStore.beginStep(step);
      if (!this.providerRuntimes) {
        this.sessionId = (await this.sessionStore.prepare(this.providerKey)).id;
      }
      this.sessionStarted = false;
      this.sessionStartedInitialized = true;
      return;
    }
    if (this.sessionStore) {
      this.sessionId = (await this.sessionStore.replace(providerKey)).id;
      this.sessionStarted = false;
      this.sessionStartedInitialized = true;
      return;
    }
    const { v4: uuidv4 } = await import('uuid');
    this.sessionId = uuidv4();
    this.sessionStarted = false;
    this.sessionStartedInitialized = true;
    if (this.pipelineDir) {
      await this.ensurePipelineDir();
      const { unlink } = await import('node:fs/promises');
      await unlink(join(this.pipelineDir, 'session-created')).catch(() => {
        // Marker didn't exist — nothing to clear.
      });
    }
  }

  async runInteractive(step: StepName, failureContext: { reason?: string }): Promise<void> {
    await this.resetSession(step);
    const reason = failureContext.reason?.trim() || 'no reason captured';
    const prompt = `Fix issues from the failed ${step} step. ` + `Failure reason: ${reason}. Then exit when done.`;
    if (this.providerRuntimes && this.sessionStore) {
      await this.runProviderAwareNormal(step, {}, undefined, prompt, '', true, true, undefined, 'free-form');
      return;
    }
    const resolved = this.resolvedConfigFor(step);
    await this.provider.invoke({
      prompt,
      sessionId: this.sessionId,
      resume: false,
      interactive: true,
      dangerouslySkipPermissions: false,
      model: resolved.model,
      effort: resolved.effort,
      cwd: this.projectDir,
    });
  }

  async assessComplexity(): Promise<ComplexityTier | ComplexityAssessment | null> {
    const conductSkillName = await resolveSkillName(this.skillNameRoot, 'conduct');
    if (!this.sessionStartedInitialized && this.pipelineDir) {
      this.sessionStarted = await this.fileExists(join(this.pipelineDir, 'session-created'));
      this.sessionStartedInitialized = true;
    }

    // Ask Claude for per-signal COUNTS so the tier is computed deterministically
    // by `scoreComplexityFromCounts` below rather than trusting a subjective
    // letter from Claude. Thresholds must match the rubric in
    // skills/conduct/SKILL.md §2.5.
    const systemPrompt =
      'You are assessing complexity for the current feature. Read .docs/specs/*.md ' +
      '(most recent). Count the signals from the design doc. Auth uses a level: ' +
      '0=none/basic, 1=role-based, 2=multi-tenant/OAuth. State machines = number of ' +
      'distinct state machines implied (complex or multi-state counts as 2+). Output ' +
      'exactly these six lines, each on its own line, then stop:\n' +
      'MODELS: <integer>\n' +
      'INTEGRATIONS: <integer>\n' +
      'AUTH: <0|1|2>\n' +
      'STATE_MACHINES: <integer>\n' +
      'STORIES: <integer estimate>\n' +
      'TIER: <S|M|L>   # your best letter judgement, used only as a fallback';

    const providerResult = await this.executeProviderAwareSkillOneShot('complexity', {
      prompt: `/${conductSkillName} complexity`,
      dangerouslySkipPermissions: true,
      systemPrompt,
      cwd: this.projectDir,
    });
    if (providerResult) {
      const counts = parseSignalCountsFromOutput(providerResult.output);
      return {
        tier: providerResult.success
          ? (scoreComplexityFromCounts(counts) ?? parseTierFromOutput(providerResult.output))
          : null,
        ...this.providerAttribution(providerResult),
      };
    }

    const resolved = this.resolvedConfigFor('complexity');
    const { v4: uuidv4 } = await import('uuid');
    this.sessionId = uuidv4();
    // Walk the fallback ladder so a dead/out-of-credits configured model
    // (e.g. fable) degrades to the next available one instead of failing.
    const result = await this.modelAvailability.invokeWithLadder(
      this.provider,
      {
        prompt: `/${conductSkillName} complexity`,
        sessionId: this.sessionId,
        resume: false,
        dangerouslySkipPermissions: true,
        systemPrompt,
        model: this.modelAvailability.effectiveModel(resolved.model).model,
        effort: resolved.effort,
        cwd: this.projectDir,
      },
      async () => ({ sessionId: uuidv4(), resume: false }),
    );

    if (!result.success) return null;

    // Prefer deterministic scoring over Claude's letter. Only fall back to the
    // letter when we can't extract enough signal counts to score confidently.
    const counts = parseSignalCountsFromOutput(result.output);
    const scored = scoreComplexityFromCounts(counts);
    if (scored) return scored;
    return parseTierFromOutput(result.output);
  }

  /**
   * Dispatch the `rebase` skill in print mode to resolve a paused rebase
   * conflict in the feature worktree and parse its structured JSON result.
   *
   * Uses a fresh session (never resumes the main conductor session) and runs
   * with cwd set to ctx.projectRoot so the skill operates in the right worktree.
   * Model and effort are resolved from the `rebase` step config (default: opus/high —
   * conflict resolution is semantic merge judgment, not deterministic git work).
   *
   * Returns `{resolved: true}` when the skill signals success, or
   * `{resolved: false, reason}` on failure or when stdout contains no
   * parseable `{resolved:...}` JSON — NEVER returns `{resolved: true}` on
   * garbage output (fail-safe).
   */
  /**
   * Post-rebase regrade judgement (ADR-2026-07-20 amendment): one fresh
   * auxiliary dispatch of the shipped `rebase-regrade` skill under the
   * resolved `rebase` provider policy. The caller validates the closed result
   * and fails closed on any failure; this method only reaches the provider.
   */
  async dispatchRebaseRegradeJudgement(prompt: string): Promise<{ success: boolean; output?: string }> {
    const rebaseRegradeSkillName = await resolveSkillName(this.skillNameRoot, REBASE_REGRADE_SKILL);
    const resolved = this.resolvedConfigFor('rebase');
    const llmProvider = this.config?.steps?.rebase?.llm_provider ?? this.config?.llm_provider ?? DEFAULT_PROVIDER;
    const auxiliaryProvider = normalizeProviderSelection(llmProvider)[0]!;
    const auxiliaryRuntime = this.providerRuntimes?.get(auxiliaryProvider);
    const auxiliaryModelPolicy =
      auxiliaryRuntime?.policy ?? resolveProviderModelPolicy(auxiliaryProvider, { config: this.config });
    const auxiliaryNative = resolvePreferredProviderNativeStepConfig({
      step: 'rebase',
      phase: phaseForStep('rebase'),
      preferredProvider: auxiliaryProvider,
      inheritedProvider: normalizeProviderSelection(this.config?.llm_provider)[0]!,
      policy: auxiliaryModelPolicy,
      config: this.config,
    });
    const policy: ResolvedBuildReviewRubricPolicy = {
      enabled: true,
      max_projection_bytes: DEFAULT_TEST_QUALITY_MAX_PROJECTION_BYTES,
      llm_provider: llmProvider,
      model: auxiliaryNative.model,
      effort: auxiliaryNative.effort,
      model_fallback_ladder: selectFallbackLadder(auxiliaryModelPolicy, auxiliaryProvider, this.config ?? {}),
      max_retries: resolved.max_retries,
      escalate: resolved.escalate,
      min_confidence: 0,
    };
    if (this.providerRuntimes && this.sessionStore) {
      const dispatched = await this.dispatchProviderWithLifecycleSupervision(
        'rebase',
        { prompt, cwd: this.projectDir, dangerouslySkipPermissions: true },
        (options) =>
          executeAuxiliaryProviderCandidates({
            step: 'rebase',
            memberId: REBASE_REGRADE_SKILL,
            policy,
            runtimes: this.providerRuntimes!,
            sessions: this.sessionStore!.beginBranch(`${REBASE_REGRADE_SKILL}:judge`),
            config: this.config,
            runId: this.runId,
            taskAttribution: this.taskAttribution,
            nextCaptureAttempt: () => this.nextAuxiliaryTranscriptCaptureAttempt('rebase'),
            providerAvailability: this.providerExecutionContext?.providerAvailability,
            withCandidateSafety: this.withCandidateSafety,
            prepareCandidateSelfHost: this.prepareCandidateSelfHost,
            onAttempt: this.providerAttempt,
            onAuxiliaryAttemptFailed: this.providerExecutionContext?.onAuxiliaryAttemptFailed,
            onCandidateStart: this.providerCandidateStart,
            warn: this.providerWarn,
            ...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
            options,
            optionsForCandidate: (providerKey) => ({
              ...options,
              prompt: `${renderAuxiliarySkillInvocation(rebaseRegradeSkillName, providerKey)}\n\n${prompt}`,
            }),
          }),
      );
      this.callCount++;
      return { success: dispatched.success, output: dispatched.output };
    }
    const dispatched = await this.provider.invoke({
      prompt: `${renderAuxiliarySkillInvocation(rebaseRegradeSkillName, this.providerKey)}\n\n${prompt}`,
      sessionId: randomUUID(),
      resume: false,
      dangerouslySkipPermissions: true,
      cwd: this.projectDir,
      model: policy.model,
      effort: policy.effort,
    });
    this.callCount++;
    return { success: dispatched.success, output: dispatched.output };
  }

  /**
   * One provider dispatch for the engine-owned residue routing contract. The
   * caller owns parsing and its two-attempt budget; this seam only reaches the
   * provider using remediation's resolved configuration.
   */
  async dispatchResidueRoutingJudgement(prompt: string): Promise<{ success: boolean; output?: string }> {
    const resolved = this.resolvedConfigFor('remediate');
    const llmProvider = this.config?.steps?.remediate?.llm_provider ?? this.config?.llm_provider ?? DEFAULT_PROVIDER;
    const auxiliaryProvider = normalizeProviderSelection(llmProvider)[0]!;
    const auxiliaryRuntime = this.providerRuntimes?.get(auxiliaryProvider);
    const auxiliaryModelPolicy =
      auxiliaryRuntime?.policy ?? resolveProviderModelPolicy(auxiliaryProvider, { config: this.config });
    const auxiliaryNative = resolvePreferredProviderNativeStepConfig({
      step: 'remediate',
      phase: phaseForStep('remediate'),
      preferredProvider: auxiliaryProvider,
      inheritedProvider: normalizeProviderSelection(this.config?.llm_provider)[0]!,
      policy: auxiliaryModelPolicy,
      config: this.config,
    });
    const policy: ResolvedBuildReviewRubricPolicy = {
      enabled: true,
      max_projection_bytes: DEFAULT_TEST_QUALITY_MAX_PROJECTION_BYTES,
      llm_provider: llmProvider,
      model: auxiliaryNative.model,
      effort: auxiliaryNative.effort,
      model_fallback_ladder: selectFallbackLadder(auxiliaryModelPolicy, auxiliaryProvider, this.config ?? {}),
      max_retries: resolved.max_retries,
      escalate: resolved.escalate,
      min_confidence: 0,
    };
    if (this.providerRuntimes && this.sessionStore) {
      const dispatched = await this.dispatchProviderWithLifecycleSupervision(
        'remediate',
        { prompt, cwd: this.projectDir, dangerouslySkipPermissions: true },
        (options) =>
          executeAuxiliaryProviderCandidates({
            step: 'remediate',
            memberId: RESIDUE_ROUTING_CALL_MEMBER,
            policy,
            runtimes: this.providerRuntimes!,
            sessions: this.sessionStore!.beginBranch(`${RESIDUE_ROUTING_CALL_MEMBER}:judge`),
            config: this.config,
            runId: this.runId,
            taskAttribution: this.taskAttribution,
            nextCaptureAttempt: () => this.nextAuxiliaryTranscriptCaptureAttempt('remediate'),
            providerAvailability: this.providerExecutionContext?.providerAvailability,
            withCandidateSafety: this.withCandidateSafety,
            prepareCandidateSelfHost: this.prepareCandidateSelfHost,
            onAttempt: this.providerAttempt,
            onAuxiliaryAttemptFailed: this.providerExecutionContext?.onAuxiliaryAttemptFailed,
            warn: this.providerWarn,
            ...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
            options,
            optionsForCandidate: () => options,
          }),
      );
      this.callCount++;
      return { success: dispatched.success, output: dispatched.output };
    }
    const dispatched = await this.provider.invoke({
      prompt,
      sessionId: randomUUID(),
      resume: false,
      dangerouslySkipPermissions: true,
      cwd: this.projectDir,
      model: policy.model,
      effort: policy.effort,
    });
    this.callCount++;
    return { success: dispatched.success, output: dispatched.output };
  }

  /**
   * Dispatch the bounded Done-when citation judgement.  This is deliberately
   * a free-form BUILD dispatch rather than a skill invocation: the engine owns
   * both the complete input projection and the native terminal schema.
   */
  async dispatchDoneWhenCitationJudgement(input: CitationJudgementInput): Promise<CitationJudgementDispatchResult> {
    const schemaCandidates =
      this.providerRuntimes === undefined
        ? []
        : this.configuredProviders.filter(
            (provider) => this.providerRuntimes!.nativeSchemaCapabilityFor(provider)?.nativeOutputSchema === true,
          );
    if (schemaCandidates.length === 0) {
      return {
        kind: 'unavailable',
        cause: `Done-when citation judgement cannot enforce its native output schema: candidate set [${this.configuredProviders.join(', ')}] has no provider declaring nativeSchemaCapability.nativeOutputSchema.`,
      };
    }

    let lastCause = 'provider returned no structured citation judgement';
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const dispatched = await this.executeProviderAwareOneShot('build', {
          prompt: `DONE-WHEN CITATION JUDGEMENT (engine-owned input):\n${JSON.stringify(input)}\n\nReturn only the native-schema response. Judge whether each cited test asserts the named Done-when check.`,
          cwd: this.projectDir,
          interactive: false,
          readOnlyReview: true,
          nativeSchema: DONE_WHEN_CITATION_JUDGEMENT_SCHEMA,
        });
        this.callCount++;
        if (dispatched === undefined) {
          return { kind: 'unavailable', cause: 'Done-when citation judgement provider runtime is unavailable.' };
        }
        if (!dispatched.success) {
          lastCause = dispatched.output ?? 'citation judgement provider dispatch failed';
          continue;
        }
        if (dispatched.structuredResultFailure !== undefined || dispatched.finalStructuredResult === undefined) {
          lastCause = 'citation judgement provider returned no valid native-schema result';
          continue;
        }
        const validated = validateCitationJudgementOutput(dispatched.finalStructuredResult, input.citations);
        if (validated.kind === 'valid') return validated;
        lastCause = validated.reason;
      } catch (error) {
        lastCause = error instanceof Error ? error.message : String(error);
      }
    }
    return { kind: 'unavailable', cause: `Done-when citation judgement unavailable after two attempts: ${lastCause}` };
  }

  /**
   * Dispatch the engine-owned remediation-closure judgement.  This remains a
   * free-form, native-schema request: the engine supplies the complete
   * bounded input and no review skill session is opened.  Its provider policy
   * belongs to build_review, while BUILD owns lifecycle supervision.
   */
  async dispatchRemediationClosureJudgement(
    input: RemediationClosureInput,
  ): Promise<RemediationClosureJudgementDispatchResult> {
    const llmProvider = this.config?.steps?.build_review?.llm_provider ?? this.config?.llm_provider ?? DEFAULT_PROVIDER;
    const configuredProviders = normalizeProviderSelection(llmProvider);
    if (!this.providerRuntimes || !this.sessionStore) {
      return {
        kind: 'unavailable',
        attempts: 0,
        cause: 'Remediation closure judgement provider runtime is unavailable.',
      };
    }
    const schemaCandidates = configuredProviders.filter(
      (provider) => this.providerRuntimes!.nativeSchemaCapabilityFor(provider)?.nativeOutputSchema === true,
    );
    if (schemaCandidates.length === 0) {
      return {
        kind: 'unavailable',
        attempts: 0,
        cause: `Remediation closure judgement cannot enforce its native output schema: candidate set [${configuredProviders.join(', ')}] has no provider declaring nativeSchemaCapability.nativeOutputSchema.`,
      };
    }

    const preferredProvider = schemaCandidates[0]!;
    const providerPolicy = this.providerRuntimes.get(preferredProvider).policy;
    const native = resolvePreferredProviderNativeStepConfig({
      step: 'build_review',
      phase: phaseForStep('build_review'),
      preferredProvider,
      inheritedProvider: normalizeProviderSelection(this.config?.llm_provider)[0]!,
      policy: providerPolicy,
      config: this.config,
    });
    const resolved = this.resolvedConfigFor('build_review');
    const policy: ResolvedBuildReviewRubricPolicy = {
      enabled: true,
      max_projection_bytes: DEFAULT_TEST_QUALITY_MAX_PROJECTION_BYTES,
      llm_provider: schemaCandidates,
      model: native.model,
      effort: native.effort,
      model_fallback_ladder: selectFallbackLadder(providerPolicy, preferredProvider, this.config ?? {}),
      max_retries: 1,
      escalate: resolved.escalate,
      min_confidence: 0,
    };

    let lastCause = 'provider returned no structured remediation-closure judgement';
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const beforeHead = await this.remediationClosureHeadReader(this.projectDir);
        const dispatched = await this.dispatchProviderWithLifecycleSupervision(
          'build',
          {
            prompt: `REMEDIATION CLOSURE JUDGEMENT (engine-owned input):\n${JSON.stringify(input)}\n\nReturn only the native-schema response. Judge whether each named remediation change is present.`,
            cwd: this.projectDir,
            interactive: false,
            readOnlyReview: true,
            nativeSchema: REMEDIATION_CLOSURE_JUDGEMENT_SCHEMA,
          },
          (options) =>
            executeAuxiliaryProviderCandidates({
              step: 'build',
              memberId: 'remediation-closure-judgement',
              policy,
              nativeConfigStep: 'build_review',
              runtimes: this.providerRuntimes!,
              sessions: this.sessionStore!.beginBranch('remediation-closure-judgement:judge'),
              config: this.config,
              runId: this.runId,
              taskAttribution: this.taskAttribution,
              nextCaptureAttempt: () => this.nextAuxiliaryTranscriptCaptureAttempt('build'),
              nativeSchemaScratch: {
                worktreeRoot: this.projectDir,
                repository: this.projectDir,
                featureSlug: this.featureDesc || basename(this.projectDir),
              },
              providerAvailability: this.providerExecutionContext?.providerAvailability,
              withCandidateSafety: this.withCandidateSafety,
              prepareCandidateSelfHost: this.prepareCandidateSelfHost,
              prepareManagedSessionObservation: this.providerExecutionContext?.prepareManagedSessionObservation,
              onAttempt: this.providerAttempt,
              onAuxiliaryAttemptFailed: this.providerExecutionContext?.onAuxiliaryAttemptFailed,
              onCandidateStart: this.providerCandidateStart,
              warn: this.providerWarn,
              ...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
              options,
              optionsForCandidate: () => options,
            }),
        );
        this.callCount++;
        const afterHead = await this.remediationClosureHeadReader(this.projectDir);
        if (beforeHead !== afterHead) {
          lastCause = 'HEAD changed during remediation closure judgement attempt';
          continue;
        }
        if (!dispatched.success) {
          lastCause = dispatched.output ?? 'remediation closure judgement provider dispatch failed';
          continue;
        }
        if (dispatched.structuredResultFailure !== undefined || dispatched.finalStructuredResult === undefined) {
          lastCause = 'remediation closure judgement provider returned no valid native-schema result';
          continue;
        }
        const validated = validateRemediationClosureOutput(
          dispatched.finalStructuredResult,
          input.candidates.map(({ taskId }) => taskId),
        );
        if (validated.kind === 'valid') return { ...validated, attempts: attempt };
        lastCause = validated.reason;
      } catch (error) {
        lastCause = error instanceof Error ? error.message : String(error);
      }
    }
    return {
      kind: 'unavailable',
      attempts: 2,
      cause: `Remediation closure judgement unavailable after two attempts: ${lastCause}`,
    };
  }

  async resolveRebaseConflict(ctx: ResolutionContext): Promise<ResolutionAttempt> {
    const rebaseSkillName = await resolveSkillName(this.skillNameRoot, 'rebase');
    const conflictList =
      ctx.conflicts.length > 0 ? ctx.conflicts.join(', ') : '(run `git diff --name-only --diff-filter=U` to discover)';

    const systemPrompt =
      'You are resolving a paused git rebase conflict. The rebase is stopped mid-flight.\n' +
      `Project root: ${ctx.projectRoot}\n` +
      `Base ref: ${ctx.baseRef}\n` +
      `Conflicted files: ${conflictList}\n\n` +
      'Resolve the conflicts, stage the fixes, and run `git rebase --continue` ' +
      'until the rebase completes or you reach an unsafe hunk.\n' +
      'Follow the canonical rebase skill workflow: validate the full replay against the ' +
      'captured source intent and upstream intent before continuing. At the first semantic ' +
      'ambiguity, HALT this attempt and return a false result with the missing decision; ' +
      'do not replace that workflow with a condensed procedure.\n' +
      (ctx.operatorDecision
        ? `Operator decision for commit ${ctx.operatorDecision.commit} on ${ctx.operatorDecision.paths.join(', ')}: ${ctx.operatorDecision.answer}. Apply this decision; do not escalate the same question again.\n`
        : '') +
      (ctx.supersessionJudgement
        ? 'Sweep Test-Only Judgement is in force. A successful final JSON must include verdict: { choice: "superseded" | "merged" | "source", rationale: string, superseded: string[] }.\n'
        : '') +
      (ctx.supersessionJudgement
        ? 'Your FINAL output line MUST be exactly one of:\n' +
          '{"resolved": true, "verdict": {"choice":"superseded"|"merged"|"source","rationale":"<explanation>","superseded":["<replayed-sha>"]}}\n' +
          '{"resolved": false, "reason": "<explanation>"}'
        : 'Your FINAL output line MUST be exactly one of:\n' +
          '{"resolved": true}\n' +
          '{"resolved": false, "reason": "<explanation>"}');

    const providerResult = await this.executeProviderAwareSkillOneShot('rebase', {
      prompt: `/${rebaseSkillName}`,
      dangerouslySkipPermissions: true,
      systemPrompt,
      cwd: ctx.projectRoot,
      ...(ctx.environment === undefined ? {} : { environmentOverlay: ctx.environment }),
    });
    if (providerResult) {
      return {
        ...parseRebaseResolutionOutput(providerResult.output),
        ...this.providerAttribution(providerResult),
      };
    }

    const resolved = this.resolvedConfigFor('rebase');

    // Use a fresh one-shot session — never contaminate the main conductor session.
    const { v4: uuidv4 } = await import('uuid');
    const sessionId = uuidv4();

    // Walk the fallback ladder so a dead/out-of-credits configured model
    // (rebase defaults to fable) degrades to the next available one — the
    // rebase resolver must not be blocked by one model's credit exhaustion.
    const result = await this.modelAvailability.invokeWithLadder(
      this.provider,
      {
        prompt: `/${rebaseSkillName}`,
        sessionId,
        resume: false,
        dangerouslySkipPermissions: true,
        systemPrompt,
        model: this.modelAvailability.effectiveModel(resolved.model).model,
        effort: resolved.effort,
        cwd: ctx.projectRoot,
        ...(ctx.environment === undefined ? {} : { environmentOverlay: ctx.environment }),
      },
      async () => ({ sessionId: uuidv4(), resume: false }),
    );

    return parseRebaseResolutionOutput(result.output);
  }

  /**
   * Dispatch a fix-session to attempt to resolve a setup failure. Part of the
   * two-stage setup-failure triage (TS-3). Uses a fresh one-shot session
   * (never resumes the main conductor session) with the output tail in the
   * prompt so Claude can diagnose and fix the root cause.
   *
   * Always returns `{ attempted: true }` — the method's role is to bootstrap
   * the fix session. Whether the fix succeeds is determined by whether the
   * setup step subsequently passes, not by this method's return value.
   *
   * Runs with cwd set to the worktreePath so any cleanup/fix commands operate
   * in the right worktree context.
   */
  async resolveSetupFailure(ctx: SetupFailureContext): Promise<SetupFailureAttempt> {
    const systemPrompt =
      'You are attempting to fix a setup failure in a feature worktree.\n' +
      `Worktree path: ${ctx.worktreePath}\n` +
      `Feature slug: ${ctx.slug}\n\n` +
      'Diagnose the failure and attempt to fix the root cause (e.g., missing dependencies, ' +
      'version conflicts, environment issues). Use the current directory (the worktree) ' +
      'for any diagnostic or remediation commands.\n' +
      'Docker services are shared across worktrees. Do not stop, restart, or tear down Docker ' +
      'or any running containers. If required containers are not running, start them with ' +
      '`docker compose up -d --no-recreate`; leave containers that are already running untouched.\n' +
      'After making fixes, the setup step will be retried automatically.';

    const prompt =
      'The last output from the failed setup step was:\n' +
      '```\n' +
      `${ctx.outputTail}\n` +
      '```\n\n' +
      'Diagnose and fix the setup failure. Explain your diagnosis and the fixes you applied.';

    const providerResult = await this.executeProviderAwareOneShot('worktree', {
      prompt,
      dangerouslySkipPermissions: true,
      systemPrompt,
      cwd: ctx.worktreePath,
    });
    if (providerResult) {
      return {
        attempted: true,
        ...this.providerAttribution(providerResult),
      };
    }

    const resolved = this.resolvedConfigFor('worktree');

    // Use a fresh one-shot session — never contaminate the main conductor session.
    const { v4: uuidv4 } = await import('uuid');
    const sessionId = uuidv4();

    // Walk the fallback ladder so the setup-failure resolver is not blocked by
    // one model's unavailability.
    await this.modelAvailability.invokeWithLadder(
      this.provider,
      {
        prompt,
        sessionId,
        resume: false,
        dangerouslySkipPermissions: true,
        systemPrompt,
        model: this.modelAvailability.effectiveModel(resolved.model).model,
        effort: resolved.effort,
        cwd: ctx.worktreePath,
      },
      async () => ({ sessionId: uuidv4(), resume: false }),
    );

    // Always report attempted: true — the success of the fix is determined by
    // whether the setup step subsequently passes.
    return { attempted: true };
  }

  /**
   * Dispatch a fix-session to attempt to resolve a CI failure on a shipped PR
   * (ci-fix resolver autofix). Uses a fresh one-shot session (never resumes
   * the main conductor session) with the failure hint in the prompt so
   * Claude can diagnose and fix the root cause.
   *
   * Always returns `{ attempted: true }` — the method's role is to bootstrap
   * the fix session. Whether the fix succeeds is determined by whether CI
   * subsequently passes, not by this method's return value.
   *
   * Runs with cwd set to the worktreePath so any diagnostic/remediation
   * commands operate in the right worktree context.
   */
  async resolveCiFailure(ctx: CiFailureContext): Promise<CiFailureAttempt> {
    const systemPrompt =
      'You are attempting to fix a CI failure on a shipped pull request.\n' +
      `Worktree path: ${ctx.worktreePath}\n` +
      `Pull request: ${ctx.prUrl}\n` +
      `Feature slug: ${ctx.slug}\n\n` +
      'Diagnose the failure and attempt to fix the root cause. Use the current ' +
      'directory (the worktree) for any diagnostic or remediation commands.\n' +
      'Use the supplied CI logs to diagnose and repair the failure, then commit your changes.\n' +
      'Do not run tests, test suites, validation scripts, or test-suite/scoped-run commands. ' +
      'The daemon owns all test execution for this repair and will run the configured verifier after you return.\n' +
      'Do not push. The daemon publishes with lease protection only after its guards and verification pass. ' +
      'These repair-session instructions override repository instructions to run tests or publish changes.';

    const prompt =
      'The CI failure hint is:\n' +
      '```\n' +
      `${ctx.hint}\n` +
      '```\n\n' +
      'Diagnose and fix the CI failure. Explain your diagnosis and the fixes you applied.';

    const providerResult = await this.executeProviderAwareOneShot('build', {
      prompt,
      dangerouslySkipPermissions: true,
      systemPrompt,
      cwd: ctx.worktreePath,
    });
    if (providerResult) {
      return {
        kind: providerResult.success
          ? 'session-completed'
          : providerResult.executionDisposition === 'not-started'
            ? 'not-started'
            : 'failed',
        reason: this.ciFailureReason(providerResult),
        ...this.providerAttribution(providerResult),
      };
    }

    const resolved = this.resolvedConfigFor('build');

    // Use a fresh one-shot session — never contaminate the main conductor session.
    const { v4: uuidv4 } = await import('uuid');
    const sessionId = uuidv4();

    // Walk the fallback ladder so the CI-failure resolver is not blocked by
    // one model's unavailability.
    const result = await this.modelAvailability.invokeWithLadder(
      this.provider,
      {
        prompt,
        sessionId,
        resume: false,
        dangerouslySkipPermissions: true,
        systemPrompt,
        model: this.modelAvailability.effectiveModel(resolved.model).model,
        effort: resolved.effort,
        cwd: ctx.worktreePath,
      },
      async () => ({ sessionId: uuidv4(), resume: false }),
    );

    return {
      kind: result.success
        ? 'session-completed'
        : result.executionDisposition === 'not-started'
          ? 'not-started'
          : 'failed',
      reason: this.ciFailureReason(result),
      preferredProvider: this.providerKey,
    };
  }

  /**
   * Dispatch a semantic attribution verifier session for spot-audit sampling.
   * Runs in a fresh, isolated one-shot session (never resumes the main conductor session).
   * Used by the conductor's build-gate post-green dispatch (Task 15).
   *
   * The verifier collects candidate commits, samples residue tasks, and produces
   * an attribution verdict saved to `.pipeline/attribution-verdict.json`.
   *
   * Follows the same one-shot pattern as resolveSetupFailure: fresh uuid,
   * `resume: false`, walked through the model fallback ladder.
   */
  async dispatchVerifier(opts: {
    residueIds: string[];
    planPath: string;
    projectRoot: string;
  }): Promise<VerifierDispatchResult> {
    const { dispatchAttributionVerifier } = await import('./attribution-lane.js');

    try {
      return await dispatchAttributionVerifier({
        projectDir: opts.projectRoot,
        planPath: opts.planPath,
        residueIds: opts.residueIds,
        featureWorktreePath: opts.projectRoot,
        providerDispatch: async (options) => {
          const result = await this.executeProviderAwareOneShot('attribution_verify', options);
          if (!result) {
            throw new Error('Provider-aware attribution dispatch requires runtimes and a session store');
          }
          return result;
        },
      });
    } catch (err) {
      return {
        success: false,
        output: String(err),
      };
    }
  }

  /**
   * The judging engine's cache identity (adr-2026-08-21 D2/D3/D6), resolved
   * once per build_review dispatch and injected into the coordinator: the
   * 12-hex engine content stamp (or the `dev` sentinel for an unpublished
   * run) plus a `sha256:` digest over the raw bytes of each registered
   * rubric's installed SKILL.md under the harness root. This map is legacy
   * coordinator-only evidence; candidate paths load the actual installed
   * policy. engineStamp remains the per-run stamp on both paths.
   */
  private async resolveBuildReviewEngineIdentity(): Promise<BuildReviewCoordinationEngineIdentity> {
    const engineStamp = engineContentStamp(dirname(fileURLToPath(import.meta.url)));
    const harnessRoot = await resolveHarnessRoot();
    const skillDigests: Partial<Record<BuildReviewRubricId, BuildReviewRubricSkillDigest>> = {};
    for (const registeredRubric of BUILD_REVIEW_RUBRIC_IDS) {
      const rubric = registeredRubric as BuildReviewRubricId;
      const skillName = getBuildReviewRubricDescriptor(registeredRubric).skillName;
      const path = join(harnessRoot ?? '', 'skills', skillName, 'SKILL.md');
      if (harnessRoot === null) {
        skillDigests[rubric] = { kind: 'unavailable', path: `skills/${skillName}/SKILL.md` };
        continue;
      }
      try {
        skillDigests[rubric] = {
          kind: 'resolved',
          digest: `sha256:${createHash('sha256')
            .update(await readBuildReviewRubricSkill(harnessRoot, registeredRubric))
            .digest('hex')}`,
        };
      } catch {
        skillDigests[rubric] = { kind: 'unavailable', path };
      }
    }
    return { engineStamp, skillDigests };
  }

  /**
   * D2's frontier-only settlement exception.  The effective verdict continues
   * to use `finalizedBuildReviewSourceIds`, whose resolved-action path is
   * intentionally limited to merged links.
   */
  private async resolvedAppliedBuildReviewActSourceIds(
    config: ReturnType<typeof resolveBuildReviewConfig>,
    child?: import('./child-context.js').ChildId,
  ): Promise<ReadonlySet<string>> {
    if (!config.adjudication.enabled) return new Set();
    const feature = await resolveBuildReviewFeatureIdentity(this.projectDir);
    if (feature === undefined) return new Set();
    const cases = await new RemediationCaseStore(this.projectDir, feature, child === undefined ? {} : { child }).read();
    if (!cases.ok) return new Set();
    return new Set(
      cases.state.cases.flatMap((record) =>
        record.resolution === 'resolved' &&
        record.disposition === 'act' &&
        record.effect.kind === 'action' &&
        record.effect.status === 'applied'
          ? record.sources.map((source) => source.sourceId)
          : [],
      ),
    );
  }

  /**
   * D2/D3 frontier input: act work stays live until it is resolved, including
   * an already-applied action.  The applied distinction is retained because
   * only an unapplied source may widen a lap to full when its hunk disappeared.
   */
  private async liveBuildReviewActSourceIds(
    config: ReturnType<typeof resolveBuildReviewConfig>,
    child?: import('./child-context.js').ChildId,
  ): Promise<ReturnType<typeof buildReviewLiveActSourceIds>> {
    if (!config.adjudication.enabled) return buildReviewLiveActSourceIds([]);
    const feature = await resolveBuildReviewFeatureIdentity(this.projectDir);
    if (feature === undefined) return buildReviewLiveActSourceIds([]);
    const cases = await new RemediationCaseStore(this.projectDir, feature, child === undefined ? {} : { child }).read();
    return cases.ok ? buildReviewLiveActSourceIds(cases.state.cases) : buildReviewLiveActSourceIds([]);
  }

  /**
   * Dispatch the build_review grader: a fresh, isolated one-shot session
   * (never resumes the main conductor session), fed strictly the diff since
   * the default branch plus the plan body (assembleBuildReviewInputs — no
   * task-status, transcript, or maker-summary access).
   *
   * Follows the same one-shot pattern as resolveRebaseConflict: fresh uuid,
   * `resume: false`, walked through the model fallback ladder. On full-ladder
   * exhaustion (every attempted model unavailable) this returns
   * `{success: false}` — the step is reported failed and the build_review
   * completion gate (artifacts.ts) stays unsatisfied; it is never reported
   * as a PASS.
   */
  private async runRubricBuildReview(
    inputs: BuildReviewFrozenInputs,
    config: ReturnType<typeof resolveBuildReviewConfig>,
    tier: ConductState['complexity_tier'],
    planPath: string,
    executionContext?: ExecutionContext,
    readOnlyReviewCapabilities?: Readonly<Record<string, ReadOnlyReviewCapability>>,
    child?: import('./child-context.js').ChildId,
  ): Promise<StepRunResult> {
    const effectiveConfig =
      inputs.participation === undefined ? config : { ...config, catalog: inputs.participation.participating };
    try {
      return await this.runRubricBuildReviewInner(
        inputs,
        effectiveConfig,
        tier,
        planPath,
        executionContext,
        readOnlyReviewCapabilities,
        child,
      );
    } finally {
      // A custom lap owns one source view for every catalog member. Some
      // built-in paths settle before dispatch (for example a deterministic
      // preflight refusal), so its own candidate callback never runs. Close
      // every member here after the complete lap outcome is known; repeated
      // member settlement is deliberately idempotent in the materialization.
      await Promise.all(
        effectiveConfig.catalog.map(async (entry) => {
          await inputs.sourceMaterialization?.settle(entry.id);
        }),
      );
      await inputs.sourceMaterialization?.finish?.();
    }
  }

  private async runRubricBuildReviewInner(
    inputs: BuildReviewFrozenInputs,
    config: ReturnType<typeof resolveBuildReviewConfig>,
    tier: ConductState['complexity_tier'],
    planPath: string,
    executionContext?: ExecutionContext,
    readOnlyReviewCapabilities?: Readonly<Record<string, ReadOnlyReviewCapability>>,
    child?: import('./child-context.js').ChildId,
  ): Promise<StepRunResult> {
    const lapId = parseBuildReviewLapId(`lap-${inputs.sourceSnapshot.headSha}`);
    if (!lapId) return { success: false, output: 'build_review could not create a valid rubric lap identity' };
    // A prior lap's aggregate cannot represent this lap. Invalidate it before
    // dispatch so a mechanical early return leaves no stale semantic FAIL for
    // the conductor to route back to build.
    const effectivePipelineDir = this.buildReviewPipelineDir(child);
    await rm(join(effectivePipelineDir, 'build-review.json'), { force: true });

    const engineIdentity = await this.resolveBuildReviewEngineIdentity();

    // Scope evidence is branch-local and precedes projection/cache selection.
    // Read every older lap directly rather than trusting the aggregate: an
    // aggregate deliberately has no per-rubric settlement authority.
    const changedFiles = deriveChangedFileReferences(inputs.sourceSnapshot.diff);
    const priorArtifactsFor = async (rubric: string) => {
      const root = join(effectivePipelineDir, 'build-review');
      let lapDirectories: readonly string[] = [];
      try {
        lapDirectories = await readdir(root);
      } catch {
        return [];
      }
      const artifacts = await Promise.all(
        lapDirectories
          .filter((name) => name.startsWith('lap-'))
          .map(async (priorLapId) => {
            try {
              const parsed = parseBuildReviewBranchArtifact(
                JSON.parse(await readFile(join(root, priorLapId, `${rubric}.json`), 'utf8')),
              );
              return parsed?.rubric === rubric ? parsed : undefined;
            } catch {
              return undefined;
            }
          }),
      );
      return artifacts.filter((artifact): artifact is NonNullable<typeof artifact> => artifact !== undefined);
    };
    // A matching hunk hash is never sufficient by itself: an applied replay
    // operation must have preserved build review before a prior lap can cross
    // a new merge base.  The old lap's frozen scope supplies the bounded
    // candidates; absent or mismatched authority leaves the existing full
    // frontier intact.
    const replayOperation = (await readVerdict(this.projectDir, 'rebase'))?.rebaseOperation;
    const replayCarriesFor = (
      rubric: string,
      artifacts: readonly BuildReviewBranchArtifact[],
      current: readonly import('./build-review-projections.js').ChangedFileReference[],
      dependencyFingerprints:
        readonly import('./build-review-inputs.js').BuildReviewHunkDependencyFingerprint[] | undefined,
    ): readonly BuildReviewReplayCarriedHunk[] => {
      // A replay may reopen this gate because another hunk changed while a
      // different hunk is still exactly proven.  The applied replay tuple and
      // the per-hunk content/dependency proof below authorize that carry; a
      // whole-gate preservation would make partial review impossible.
      if (
        replayOperation?.status !== 'applied' ||
        replayOperation.replay.kind === 'unproved' ||
        // Legacy records predate the proved/unproved tuple. They have no
        // per-hunk replay proof, so retain the old whole-gate marker only for
        // that historical shape; current operations never use this branch.
        (replayOperation.replay.kind === undefined && !replayOperation.transition.preserved.includes('build_review'))
      )
        return [];
      const replayEndpoints = artifacts.filter(
        (
          artifact,
        ): artifact is BuildReviewBranchArtifact & {
          readonly reviewScope: import('./build-review-artifacts.js').BuildReviewReviewScope;
        } =>
          artifact.result.kind === 'judged' &&
          artifact.result.verdict === 'PASS' &&
          artifact.reviewScope !== undefined &&
          !('kind' in artifact.reviewScope) &&
          artifact.reviewScope.headSha === replayOperation.replay.preRebaseHead,
      );
      const replayEndpoint = replayEndpoints.reduce<
        | (BuildReviewBranchArtifact & {
            readonly reviewScope: import('./build-review-artifacts.js').BuildReviewReviewScope;
          })
        | undefined
      >(
        (latest, artifact) =>
          latest === undefined || artifact.reviewScope.sequence > latest.reviewScope.sequence
            ? (artifact as typeof latest)
            : latest,
        undefined,
      );
      if (replayEndpoint === undefined) return [];
      const candidates = artifacts.filter(
        (artifact) =>
          artifact.result.kind === 'judged' &&
          artifact.result.verdict === 'PASS' &&
          artifact.reviewScope !== undefined &&
          !('kind' in artifact.reviewScope) &&
          artifact.reviewScope.mergeBase === replayEndpoint.reviewScope.mergeBase &&
          artifact.reviewScope.policyIdentity === replayEndpoint.reviewScope.policyIdentity &&
          artifact.reviewScope.sequence <= replayEndpoint.reviewScope.sequence,
      ) as readonly (BuildReviewBranchArtifact & {
        readonly reviewScope: import('./build-review-artifacts.js').BuildReviewReviewScope;
      })[];
      const currentDependencies = new Map<string, string>(
        (dependencyFingerprints ?? []).map(
          (entry) => [`${entry.path}\u0000${entry.contentHash}`, entry.fingerprint] as const,
        ),
      );
      const currentByIdentity = new Map<string, import('./build-review-artifacts.js').ReviewedHunk[]>();
      for (const file of current) {
        for (const hunk of file.hunks) {
          const identity = `${file.path}\u0000${hunk.contentHash}`;
          const matches = currentByIdentity.get(identity) ?? [];
          matches.push({ path: file.path, contentHash: hunk.contentHash });
          currentByIdentity.set(identity, matches);
        }
      }
      const carriesByCurrent = new Map<string, BuildReviewReplayCarriedHunk>();
      const priorOccurrences = new Map<string, number>();
      for (const candidate of [...candidates].sort(
        (left, right) => left.reviewScope.sequence - right.reviewScope.sequence,
      )) {
        const priorDependencies = new Map<string, string>(
          (candidate.reviewScope.dependencyFingerprints ?? []).map(
            (entry) => [`${entry.path}\u0000${entry.contentHash}`, entry.fingerprint] as const,
          ),
        );
        for (const prior of candidate.reviewScope.reviewedHunks) {
          const matches = currentByIdentity.get(`${prior.path}\u0000${prior.contentHash}`) ?? [];
          // A vanished hunk is an ordinary changed/removed input and simply
          // cannot carry. More than one identical current hunk is ambiguous:
          // carrying any sibling would narrow a rubric whose source identity
          // is no longer unique, so force its normal full frontier.
          if (matches.length === 0) continue;
          if (matches.length > 1) return [];
          const currentHunk = matches[0]!;
          const identity = `${prior.path}\u0000${prior.contentHash}`;
          if (
            priorDependencies.get(identity) === undefined ||
            priorDependencies.get(identity) !== currentDependencies.get(identity)
          )
            continue;
          const key = `${currentHunk.path}\u0000${currentHunk.contentHash}`;
          const occurrences = (priorOccurrences.get(key) ?? 0) + 1;
          priorOccurrences.set(key, occurrences);
          // The same hunk may appear in successive compatible laps; the most
          // recent judgment is its single origin. A duplicate in one lap (or
          // a competing origin at the same sequence) is indistinguishable and
          // must widen the entire rubric.
          const carried = carriesByCurrent.get(key);
          if (carried !== undefined) {
            const priorScope = candidate.reviewScope;
            const carriedScope = candidates.find((item) => item.lapId === carried.predecessorLapId)?.reviewScope;
            if (carriedScope?.sequence === priorScope.sequence) return [];
            if (priorScope.sequence < (carriedScope?.sequence ?? -1)) continue;
          }
          carriesByCurrent.set(key, {
            rubric,
            predecessorLapId: candidate.lapId,
            prior,
            current: currentHunk,
            contextHash: `sha256:${createHash('sha256')
              .update(`${prior.path}\u0000${prior.contentHash}\u0000${currentHunk.contentHash}`)
              .digest('hex')}`,
          });
        }
      }
      return [...carriesByCurrent.values()];
    };
    const withDependencyFingerprints = (
      scope: import('./build-review-artifacts.js').BuildReviewReviewScope,
      snapshot: import('./build-review-inputs.js').BuildReviewSourceSnapshot,
    ): import('./build-review-artifacts.js').BuildReviewReviewScope => {
      const known = new Map<string, import('./build-review-inputs.js').BuildReviewHunkDependencyFingerprint>(
        (snapshot.hunkDependencyFingerprints ?? []).map(
          (entry) => [`${entry.path}\u0000${entry.contentHash}`, entry] as const,
        ),
      );
      return {
        ...scope,
        // Keep independently known hunks. The absent entries are deliberately
        // absent, which makes only those hunks ineligible for replay carry.
        dependencyFingerprints: scope.reviewedHunks.flatMap((hunk) => {
          const entry = known.get(`${hunk.path}\u0000${hunk.contentHash}`);
          return entry === undefined ? [] : [entry];
        }),
      };
    };
    // Candidate ids are the frozen evidence records that back the current
    // source snapshot's uncertain candidates.  Other evidence records (for
    // example established targets) must not revive an old indeterminate
    // candidate merely because they happen to remain in the snapshot.
    const currentTestScopeCandidateIds = new Set(
      (inputs.sourceSnapshot.testScope?.candidates ?? []).flatMap((candidate) => {
        const region = candidate.declaration?.span ?? candidate.diagnostic?.span;
        if (region === undefined) return [];
        const key = buildReviewScopeCandidateIdentityKey({ source: candidate.source, region });
        return (inputs.sourceSnapshot.testScopeEvidence ?? [])
          .filter(
            (evidence) =>
              buildReviewScopeCandidateIdentityKey({ source: evidence.source, region: evidence.region }) === key,
          )
          .map((evidence) => evidence.id);
      }),
    );
    const resolvedAppliedActSourceIds = await this.resolvedAppliedBuildReviewActSourceIds(config, child);
    const builtInJudgedResultFor = (
      artifact: Awaited<ReturnType<typeof priorArtifactsFor>>[number],
    ): import('./build-review-domain.js').BuildReviewJudgedResult | undefined => {
      const result = artifact.result;
      if (result.kind !== 'judged' || !('contractVersion' in result) || result.contractVersion === 'custom-v1')
        return undefined;
      return result as import('./build-review-domain.js').BuildReviewJudgedResult;
    };
    const liveActSourceIds = await this.liveBuildReviewActSourceIds(config, child);
    const judgedSourcesFor = (
      rubric: BuildReviewRubricResult['rubric'],
      artifact: Awaited<ReturnType<typeof priorArtifactsFor>>[number],
    ): readonly BuildReviewSettledHunkFinding[] => {
      const result = builtInJudgedResultFor(artifact);
      if (!artifact.reviewScope || 'kind' in artifact.reviewScope || result === undefined) return [];
      return result.findings.flatMap((finding) => {
        const identity = canonicalizeBuildReviewFindingIdentity({
          rubric,
          contractVersion: result.contractVersion,
          concernKind: finding.concernKind,
          anchor: finding.anchor,
        });
        return identity === undefined ? [] : [{ sourceId: `${rubric}:${identity.id}`, finding }];
      });
    };
    // Scope is derived from durable authority, not from a prior lap's wording
    // or finding id.  An unavailable authority settles nothing, which keeps
    // the next lap conservative without turning its read failure into a new
    // review fault.
    const feature = await resolveBuildReviewFeatureIdentity(this.projectDir);
    const dispositions =
      feature === undefined
        ? []
        : await new BuildReviewDispositionStore(this.projectDir)
            .list(feature)
            .then((listed) => (listed.ok ? listed.records : []));
    let finalizedSources = new Set<string>();
    if (feature !== undefined && config.adjudication.enabled) {
      try {
        const cases = await new RemediationCaseStore(
          this.projectDir,
          feature,
          child === undefined ? {} : { child },
        ).read();
        if (cases.ok)
          finalizedSources = new Set(
            finalizedBuildReviewSourceIds(
              cases.state.cases,
              buildReviewSeverityThresholdPolicies(buildReviewSeverityThresholds(config)),
            ),
          );
      } catch {
        // The effective resolver uses the same fail-closed meaning: unreadable
        // case state is never evidence that a source is settled.
      }
    }
    const nonBlockingSourcesFor = (
      rubric: string,
      artifacts: readonly import('./build-review-artifacts.js').BuildReviewBranchArtifact[],
      policy: {
        readonly min_confidence: number;
        readonly min_severity?: import('./build-review-domain.js').BuildReviewSeverity;
      },
    ): ReadonlySet<string> => {
      const settled = new Set<string>();
      for (const artifact of artifacts) {
        for (const { sourceId, finding, identity } of settledBuildReviewArtifactFindings(artifact)) {
          const sourceSettledByCase = finalizedSources.has(`${rubric}:${sourceId}`);
          const sourceSettledByDisposition =
            feature !== undefined && matchesBuildReviewDisposition(feature, identity, dispositions);
          const sourceSettledByThreshold =
            (finding.confidence !== undefined && finding.confidence < policy.min_confidence) ||
            (finding.severity !== undefined &&
              policy.min_severity !== undefined &&
              isBelowSeverityThreshold(finding.severity, policy.min_severity));
          if (sourceSettledByCase || sourceSettledByDisposition || sourceSettledByThreshold)
            settled.add(`${rubric}:${sourceId}`);
        }
      }
      return settled;
    };
    const reviewScopes: Partial<
      Record<BuildReviewRubricResult['rubric'], import('./build-review-artifacts.js').BuildReviewReviewScope>
    > = {};
    const reviewScopeChangedFiles: Partial<
      Record<BuildReviewRubricResult['rubric'], readonly import('./build-review-projections.js').ChangedFileReference[]>
    > = {};
    for (const entry of config.catalog.filter(
      (candidate): candidate is import('./resolved-config.js').ResolvedBuildReviewBuiltinCatalogEntry =>
        candidate.kind === 'builtin',
    )) {
      // At a stacked leaf, security reviews the whole feature while the other
      // built-ins remain child-scoped. Its scope record must match that
      // security projection rather than recording only the child hunks.
      const scopeSnapshot =
        entry.id === 'security' ? (inputs.securitySourceSnapshot ?? inputs.sourceSnapshot) : inputs.sourceSnapshot;
      const scopeChangedFiles = deriveChangedFileReferences(scopeSnapshot.diff);
      const descriptor = getBuildReviewRubricDescriptor(entry.id).contract;
      const skill = engineIdentity.skillDigests[entry.id];
      const policyIdentity = buildReviewPolicyIdentity(entry.id, {
        contractVersion: descriptor.output.version,
        projectionVersion: descriptor.projection.version,
        declarationFingerprint: buildReviewScopeDeclarationFingerprint(entry.policy),
        effectiveBundleDigest: skill?.kind === 'resolved' ? skill.digest : 'unavailable',
        provider: Array.isArray(entry.policy.llm_provider)
          ? entry.policy.llm_provider.join(',')
          : entry.policy.llm_provider,
        model: entry.policy.model,
        effort: entry.policy.effort,
        engineStamp: engineIdentity.engineStamp,
        ...(entry.id !== 'testQuality'
          ? {}
          : {
              testScope: {
                analysisVersion: inputs.sourceSnapshot.testScopeAnalysisVersion ?? 'test-scope-v1',
                bindingIdentity: `sha256:${createHash('sha256')
                  .update(
                    JSON.stringify(
                      (inputs.sourceSnapshot.testScopeEvidence ?? []).map((evidence) => evidence.id).sort(),
                    ),
                  )
                  .digest('hex')}`,
              },
            }),
      });
      const artifacts = await priorArtifactsFor(entry.id);
      const replayCarriedHunks = replayCarriesFor(
        entry.id,
        artifacts,
        scopeChangedFiles,
        scopeSnapshot.hunkDependencyFingerprints,
      );
      const sources = artifacts.flatMap((artifact) => judgedSourcesFor(entry.id, artifact));
      const unknownSources =
        entry.id !== 'testQuality'
          ? []
          : buildReviewTestScopeUnknownSources({
              unresolvedMarkers: inputs.sourceSnapshot.testQuality?.unresolvedMarkers ?? [],
              indeterminateCandidates: (() => {
                // Scope resolution is state, not an accumulating warning list.  The
                // last compatible resolution for each *current* candidate wins, so
                // an L2 resolution retires L1's indeterminate result while a still
                // indeterminate current candidate remains conservative risk.
                const latest = new Map<
                  string,
                  {
                    readonly sequence: number;
                    readonly resolution: import('./build-review-domain.js').BuildReviewCandidateScopeResolution;
                  }
                >();
                for (const artifact of artifacts) {
                  const result = builtInJudgedResultFor(artifact);
                  const scope = artifact.reviewScope;
                  if (
                    result?.rubric !== 'testQuality' ||
                    !scope ||
                    'kind' in scope ||
                    scope.mergeBase !== inputs.sourceSnapshot.mergeBase ||
                    scope.policyIdentity !== policyIdentity
                  )
                    continue;
                  for (const resolution of result.scopeResolutions ?? []) {
                    if (!currentTestScopeCandidateIds.has(resolution.candidateId)) continue;
                    const previous = latest.get(resolution.candidateId);
                    if (previous === undefined || scope.sequence >= previous.sequence) {
                      latest.set(resolution.candidateId, { sequence: scope.sequence, resolution });
                    }
                  }
                }
                return [...latest.values()].flatMap(({ resolution }) =>
                  resolution.status === 'indeterminate' ? [resolution] : [],
                );
              })(),
            });
      const settled = settledBuildReviewHunks({
        changedFiles: scopeChangedFiles,
        mergeBase: scopeSnapshot.mergeBase,
        policyIdentity,
        resolvedAppliedActSourceIds,
        unappliedLiveSourceIds: liveActSourceIds.unappliedLiveSourceIds,
        appliedLiveSourceIds: liveActSourceIds.appliedLiveSourceIds,
        unknownSourceIds: new Set(unknownSources.map((source) => source.sourceId)),
        unknownSources,
        laps: artifacts.flatMap((artifact) =>
          artifact.reviewScope && !('kind' in artifact.reviewScope) && artifact.result.kind === 'judged'
            ? [
                {
                  lapId: artifact.lapId,
                  reviewScope: rubricQualifiedReviewScope(entry.id, artifact.reviewScope),
                  findings: judgedSourcesFor(entry.id, artifact),
                },
              ]
            : [],
        ),
        replayCarriedHunks,
        nonBlockingSourceIds: nonBlockingSourcesFor(entry.id, artifacts, entry.policy),
        rubric: entry.id,
      });
      const decision = decideBuildReviewReviewScope({
        lapId,
        changedFiles: scopeChangedFiles,
        mergeBase: scopeSnapshot.mergeBase,
        headSha: scopeSnapshot.headSha,
        policyIdentity,
        rubric: entry.id,
        priorLaps: artifacts.map((artifact) => ({ lapId: artifact.lapId, reviewScope: artifact.reviewScope })),
        replayCarriedHunks,
        settledHunks: settled,
        openSourceUnmapped: hasUnappliedLiveSourceWithoutCurrentHunk({
          sources,
          unappliedLiveSourceIds: liveActSourceIds.unappliedLiveSourceIds,
          changedFiles: scopeChangedFiles,
        }),
      });
      if (decision !== undefined) {
        reviewScopes[entry.id] = withDependencyFingerprints(decision, scopeSnapshot);
        reviewScopeChangedFiles[entry.id] = scopeChangedFiles;
        await this.events?.emit({
          type: 'build_review_review_scope',
          rubric: entry.id,
          lapId,
          mode: decision.mode,
          reason: decision.reason,
          deltaHunkCount: decision.deltaHunks.length,
          settledHunkCount: settled.length,
        });
      }
    }

    // Custom policies are loaded only inside the prepared provider candidate.
    // The fixed coordinator still owns the legacy testQuality branch; dynamic
    // artifact/aggregate persistence is deliberately introduced by its own
    // later boundary.  This narrow branch establishes the config -> actual
    // candidate judgement hand-off without borrowing a host installation.
    const customEntries = config.catalog.filter(
      (entry): entry is ResolvedBuildReviewCustomCatalogEntry => entry.kind === 'custom',
    );
    const customReviewScopes: Record<string, import('./build-review-artifacts.js').BuildReviewReviewScope> = {};
    const customJudgedSourcesFor = (
      rubric: string,
      artifact: Awaited<ReturnType<typeof priorArtifactsFor>>[number],
    ): readonly BuildReviewSettledHunkFinding[] =>
      artifact.result.kind === 'judged' && artifact.result.rubric === rubric && 'findings' in artifact.result
        ? artifact.result.findings.flatMap((finding) => {
            const identity = canonicalizeBuildReviewCustomFindingIdentity(finding);
            return identity === undefined
              ? []
              : [
                  {
                    sourceId: `${rubric}:${identity.id}`,
                    finding: finding as import('./build-review-domain.js').BuildReviewCustomFinding,
                  },
                ];
          })
        : [];
    const resolveCustomReviewScope = async (
      entry: ResolvedBuildReviewCustomCatalogEntry,
      policyIdentity: string,
    ): Promise<import('./build-review-artifacts.js').BuildReviewReviewScope | undefined> => {
      const artifacts = await priorArtifactsFor(entry.id);
      const replayCarriedHunks = replayCarriesFor(
        entry.id,
        artifacts,
        changedFiles,
        inputs.sourceSnapshot.hunkDependencyFingerprints,
      );
      const sources = artifacts.flatMap((artifact) => customJudgedSourcesFor(entry.id, artifact));
      const settled = settledBuildReviewHunks({
        changedFiles,
        mergeBase: inputs.sourceSnapshot.mergeBase,
        policyIdentity,
        resolvedAppliedActSourceIds,
        unappliedLiveSourceIds: liveActSourceIds.unappliedLiveSourceIds,
        appliedLiveSourceIds: liveActSourceIds.appliedLiveSourceIds,
        laps: artifacts.flatMap((artifact) =>
          artifact.reviewScope && !('kind' in artifact.reviewScope) && artifact.result.kind === 'judged'
            ? [
                {
                  lapId: artifact.lapId,
                  reviewScope: rubricQualifiedReviewScope(entry.id, artifact.reviewScope),
                  findings: customJudgedSourcesFor(entry.id, artifact),
                },
              ]
            : [],
        ),
        replayCarriedHunks,
        nonBlockingSourceIds: nonBlockingSourcesFor(entry.id, artifacts, entry.policy),
        rubric: entry.id,
      });
      const decision = decideBuildReviewReviewScope({
        lapId,
        changedFiles,
        mergeBase: inputs.sourceSnapshot.mergeBase,
        headSha: inputs.sourceSnapshot.headSha,
        policyIdentity,
        rubric: entry.id,
        priorLaps: artifacts.map((artifact) => ({ lapId: artifact.lapId, reviewScope: artifact.reviewScope })),
        replayCarriedHunks,
        settledHunks: settled,
        openSourceUnmapped: hasUnappliedLiveSourceWithoutCurrentHunk({
          sources,
          unappliedLiveSourceIds: liveActSourceIds.unappliedLiveSourceIds,
          changedFiles,
        }),
      });
      if (decision !== undefined) {
        await this.events?.emit({
          type: 'build_review_review_scope',
          rubric: entry.id,
          lapId,
          mode: decision.mode,
          reason: decision.reason,
          deltaHunkCount: decision.deltaHunks.length,
          settledHunkCount: settled.length,
        });
      }
      return decision === undefined ? undefined : withDependencyFingerprints(decision, inputs.sourceSnapshot);
    };
    const builtinEntries = config.catalog.filter((entry) => entry.kind === 'builtin');
    // Consume startup observations first. When a provider was not among the
    // custom-entry providers probed at startup (for example a built-in peer's
    // provider), this per-run memoized probe supplies its missing evidence.
    const readOnlyReviewCapabilityRequests = new Map<string, Promise<ReadOnlyReviewCapability | undefined>>();
    const readOnlyReviewCapabilityFor = (provider: string): Promise<ReadOnlyReviewCapability | undefined> => {
      const existing = readOnlyReviewCapabilityRequests.get(provider);
      if (existing) return existing;
      const request =
        readOnlyReviewCapabilities?.[provider] === undefined && this.readOnlyReviewCapabilityProbe !== undefined
          ? this.readOnlyReviewCapabilityProbe({
              provider,
              platform: process.platform,
              scratchDir: join(this.projectDir, '.pipeline', 'read-only-review-probe'),
              runProcess: async (executable, args) => {
                const result = await execa(executable, [...args], { reject: false });
                return { exitCode: result.exitCode ?? 1, stdout: result.stdout, stderr: result.stderr };
              },
            })
          : Promise.resolve(readOnlyReviewCapabilities?.[provider]);
      readOnlyReviewCapabilityRequests.set(provider, request);
      return request;
    };
    let customResults: Readonly<Record<string, BuildReviewCustomArtifactMember>> | undefined;
    // The feature checkout is deliberately not among these roots. Custom
    // candidates judge only the detached source view, and normal engine work
    // continues to write branch evidence in the live checkout while they run.
    const customLapEvidenceRoot = join(effectivePipelineDir, 'build-review', lapId);
    const inputDigestEvidencePath = join(customLapEvidenceRoot, 'input-digest.json');
    const materializedSource = inputs.sourceMaterialization?.source;
    const unavailableInputRoot = (name: string) => join(customLapEvidenceRoot, `.unavailable-${name}`);
    const customPolicyLap = customEntries.length > 0;
    const builtinPeers = config.catalog.some((entry) => entry.kind === 'builtin');
    // adr-2026-09-10 D5.1: a built-in-only lap keeps its unchanged boundary.
    // Only a lap with an enabled custom member clears its lap directory,
    // digests its inputs, and gates its reviewers (D5.3).
    let lapGate: BuildReviewLapGate | undefined;
    if (customPolicyLap) {
      // A replay uses the same head-derived lap id. Its prior branch artifacts
      // are outputs of this lap, not inputs from an earlier lap, so clear only
      // this lap's directory before capture. Other build-review evidence
      // remains in the digest as an input from a genuinely prior lap.
      await rm(customLapEvidenceRoot, { recursive: true, force: true });
      lapGate = await BuildReviewLapGate.begin({
        roots: {
          frozenHead: materializedSource?.headPath ?? unavailableInputRoot('head'),
          frozenBaseline: materializedSource?.baselinePath ?? unavailableInputRoot('baseline'),
          // Candidate-local policy bytes register themselves (D6) before the
          // gate lets any reviewer run.
          capturedPolicyMaterial: [],
          installedPolicyPackage: [],
          // Evidence supplied by the engine already lives in the pipeline.
          // New evidence and the engine's own in-lap writes never diff.
          evidenceRoot: effectivePipelineDir,
          evidenceRootExcludes: BUILD_REVIEW_ENGINE_OWNED_LAP_WRITES,
        },
        maxParallel: config.maxParallel,
        members: [...customEntries.map((entry) => entry.id), ...(builtinPeers ? [BUILTIN_DISPATCH_PLAN_MEMBER] : [])],
      });
    }
    const finishCustomLapInputDigests = async (): Promise<readonly string[]> => {
      const settlement = await lapGate!.settle();
      await mkdir(customLapEvidenceRoot, { recursive: true });
      await writeFile(
        inputDigestEvidencePath,
        `${JSON.stringify(
          {
            version: 1,
            records: settlement.records.map(({ before, after, changedInputs }) => ({ before, after, changedInputs })),
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
      return settlement.changedInputs;
    };
    const mutatedCustomResults = (
      results: Readonly<Record<string, BuildReviewCustomArtifactMember>>,
      changedInputs: readonly string[],
    ): Readonly<Record<string, BuildReviewCustomArtifactMember>> =>
      Object.freeze(
        Object.fromEntries(
          Object.entries(results).map(([id, member]) => [
            id,
            {
              ...(member.declaration === undefined && member.descriptor === undefined
                ? {}
                : { declaration: member.declaration ?? member.descriptor!.declaration }),
              result: {
                kind: 'infrastructure-failure' as const,
                rubric: id,
                reason: 'review-input-mutated' as const,
                detail: `review input changed: ${changedInputs.join(', ')}`,
              },
            },
          ]),
        ),
      ) as Record<string, BuildReviewCustomArtifactMember>;
    const emitInputMutationFailures = async (
      rubrics: readonly string[],
      changedInputs: readonly string[],
    ): Promise<void> => {
      await Promise.all(
        rubrics.map(async (rubric) =>
          this.events?.emit({
            type: 'build_review_rubric_infrastructure_failure',
            rubric,
            lapId,
            reason: 'review-input-mutated',
            cause: 'review-input-mutated',
            excerpt: `review input changed: ${changedInputs.join(', ')}`,
            changedInputs,
          }),
        ),
      );
    };
    // A changed shared input invalidates the whole lap, including enabled
    // built-in peers whose branch did not produce a durable result. Keep this
    // conversion at the one post-join boundary so rejected, failed, missing,
    // and complete fan-outs cannot settle different member sets.
    const settleLapInputMutation = async (
      custom: Readonly<Record<string, BuildReviewCustomArtifactMember>>,
      builtin: Readonly<Partial<Record<BuildReviewRubricResult['rubric'], BuildReviewRubricResult>>>,
      changedInputs: readonly string[],
    ): Promise<{
      readonly customResults: Readonly<Record<string, BuildReviewCustomArtifactMember>>;
      readonly builtinResults: Readonly<Record<BuildReviewRubricResult['rubric'], BuildReviewRubricResult>>;
    }> => {
      lapGate!.discardCacheWrites();
      const customResults = mutatedCustomResults(custom, changedInputs);
      const builtinResults = Object.freeze(
        Object.fromEntries(
          [...new Set([...Object.keys(builtin), ...builtinEntries.map((entry) => entry.id)])].map((rubric) => [
            rubric,
            {
              kind: 'infrastructure-failure' as const,
              rubric,
              reason: 'review-input-mutated' as const,
              detail: `review input changed: ${changedInputs.join(', ')}`,
            },
          ]),
        ),
      ) as Record<BuildReviewRubricResult['rubric'], BuildReviewRubricResult>;
      await emitInputMutationFailures([...Object.keys(customResults), ...Object.keys(builtinResults)], changedInputs);
      return { customResults, builtinResults };
    };
    const mutationMembersFromOutcomes = (
      outcomes: readonly { readonly id: string; readonly member?: BuildReviewCustomArtifactMember }[],
    ) =>
      Object.freeze(
        Object.fromEntries(
          customEntries.map((entry) => {
            const member = outcomes.find((outcome) => outcome.id === entry.id)?.member;
            return [
              entry.id,
              member ?? {
                declaration: {
                  version: 'v1' as const,
                  rubricId: entry.id,
                  semanticSkill: entry.skill,
                  question: entry.question,
                  ...(entry.source === undefined ? {} : { source: entry.source as 'project' | 'global' | 'plugin' }),
                  resources: entry.resources,
                },
                result: {
                  kind: 'infrastructure-failure' as const,
                  rubric: entry.id,
                  reason: 'provider-error' as const,
                  detail: 'custom policy did not produce a durable result',
                },
              },
            ];
          }),
        ),
      ) as Record<string, BuildReviewCustomArtifactMember>;
    const withCustomCacheWriteFailures = (
      results: Readonly<Record<string, BuildReviewCustomArtifactMember>>,
      failures: ReadonlyMap<string, unknown>,
    ): Readonly<Record<string, BuildReviewCustomArtifactMember>> => {
      if (![...failures.keys()].some((id) => id in results)) return results;
      return Object.freeze(
        Object.fromEntries(
          Object.entries(results).map(([id, member]) => {
            if (!failures.has(id)) return [id, member];
            const error = failures.get(id);
            const skill = customEntries.find((entry) => entry.id === id)?.skill ?? id;
            return [
              id,
              {
                ...(member.declaration === undefined && member.descriptor === undefined
                  ? {}
                  : { declaration: member.declaration ?? member.descriptor!.declaration }),
                result: {
                  kind: 'infrastructure-failure' as const,
                  rubric: id,
                  reason: 'artifact-write-failed' as const,
                  detail: `Installed build-review policy ${skill} could not persist its cache: ${error instanceof Error ? error.message : String(error)}`,
                },
              },
            ];
          }),
        ),
      ) as Record<string, BuildReviewCustomArtifactMember>;
    };
    // adr-2026-09-10 D5.3: custom members and built-in peers are one
    // concurrent fan-out over one frozen view. Preparation is unbounded so the
    // gate can see every member's baseline; reviewer invocations share the
    // gate's maxParallel bound.
    const customRun = customPolicyLap
      ? runAuxiliaryGroupBranches(
          customEntries.map((entry) => ({ memberId: entry.id, policy: entry })),
          customEntries.length,
          async (_id, entry) => {
            try {
              return await this.dispatchInstalledBuildReviewPolicy(
                entry,
                inputs,
                lapId,
                tier,
                lapGate,
                readOnlyReviewCapabilityFor,
                effectivePipelineDir,
                executionContext,
                undefined,
                child,
                (scope) => {
                  customReviewScopes[entry.id] = scope;
                },
                (policyIdentity) => resolveCustomReviewScope(entry, policyIdentity),
              );
            } finally {
              lapGate?.arrive(entry.id);
            }
          },
        )
      : Promise.resolve([]);
    const coordinationRun =
      customPolicyLap && !builtinPeers
        ? Promise.resolve(undefined)
        : (async () => {
            try {
              return await coordinateBuildReviewRubrics({
                // A gated peer waits for its siblings without a reviewer slot;
                // the gate, not the branch scheduler, bounds reviewer parallelism.
                config:
                  lapGate === undefined
                    ? config
                    : { ...config, maxParallel: Math.max(config.maxParallel, config.catalog.length) },
                inputs,
                lapId,
                securityLeafOnly: child !== undefined && inputs.securitySourceSnapshot === undefined,
                engineIdentity,
                reviewScopes,
                useCandidateCache: true,
                ...(customPolicyLap ? { joinsCustomPolicyLap: true } : {}),
                preflight: async () => this.runTautologyPreflight(inputs),
                readCache: async (branch, _projection, _policyFingerprint, semanticIdentity) =>
                  readBuildReviewCacheEntry(
                    this.projectDir,
                    branch.rubric,
                    {
                      readFile: async (path) => readFile(path, 'utf-8'),
                      readdir,
                      mkdir: async (path) => {
                        await mkdir(path, { recursive: true });
                      },
                      writeFile,
                      rename,
                    },
                    semanticIdentity,
                  ),
                ...(lapGate === undefined
                  ? {}
                  : {
                      onDispatchPlan: (rubrics: readonly string[]) => {
                        lapGate!.expect(rubrics);
                        lapGate!.arrive(BUILTIN_DISPATCH_PLAN_MEMBER);
                      },
                    }),
                dispatchModel: async (branch, projection) => {
                  try {
                    return await this.dispatchBuildReviewRubric(
                      branch,
                      projection,
                      tier,
                      executionContext,
                      inputs,
                      engineIdentity,
                      customPolicyLap,
                      readOnlyReviewCapabilityFor,
                      lapGate,
                      child,
                    );
                  } finally {
                    lapGate?.arrive(branch.rubric);
                  }
                },
                writeArtifact: async (artifact) =>
                  writeBuildReviewBranchArtifact(
                    this.projectDir,
                    await withBuildReviewCoverage(
                      artifact,
                      inputs,
                      engineIdentity.engineStamp,
                      this.featureDesc || basename(this.projectDir),
                      child,
                    ),
                    {
                      readFile: async (path) => readFile(path, 'utf-8'),
                      mkdir: async (path) => {
                        await mkdir(path, { recursive: true });
                      },
                      writeFile,
                      rename,
                    },
                    child,
                  ),
                writeCache: async (entry) =>
                  writeBuildReviewCacheEntry(this.projectDir, entry, {
                    readFile: async (path) => readFile(path, 'utf-8'),
                    mkdir: async (path) => {
                      await mkdir(path, { recursive: true });
                    },
                    writeFile,
                    rename,
                  }),
                emit: async (event) => {
                  await this.events?.emit(event);
                },
              });
            } finally {
              lapGate?.arrive(BUILTIN_DISPATCH_PLAN_MEMBER);
            }
          })();
    const [customSettled, coordinationSettled] = await Promise.allSettled([customRun, coordinationRun]);
    if (customSettled.status === 'rejected' || coordinationSettled.status === 'rejected') {
      if (customPolicyLap) {
        const changedInputs = await finishCustomLapInputDigests();
        if (changedInputs.length > 0) {
          ({ customResults } = await settleLapInputMutation(
            mutationMembersFromOutcomes(customSettled.status === 'fulfilled' ? customSettled.value : []),
            {},
            changedInputs,
          ));
          await this.emitBuildReviewCustomMemberResults(lapId, customResults);
          return this.publishCustomOnlyBuildReview({
            lapId,
            inputs,
            customResults,
            currentCustomRubrics: customEntries.map((entry) => entry.id),
            config,
            child,
          });
        }
      }
      if (customSettled.status === 'rejected') throw customSettled.reason;
      if (coordinationSettled.status === 'rejected') throw coordinationSettled.reason;
      throw new Error('build_review fan-out settlement was unexpectedly fulfilled');
    }
    const outcomes = customSettled.value;
    const joinedCoordination = coordinationSettled.value;

    if (customPolicyLap) {
      if (outcomes.some((outcome) => !outcome.success)) {
        const changedInputs = await finishCustomLapInputDigests();
        if (changedInputs.length > 0) {
          ({ customResults } = await settleLapInputMutation(mutationMembersFromOutcomes(outcomes), {}, changedInputs));
          await this.emitBuildReviewCustomMemberResults(lapId, customResults);
          return this.publishCustomOnlyBuildReview({
            lapId,
            inputs,
            customResults,
            currentCustomRubrics: customEntries.map((entry) => entry.id),
            config,
            child,
          });
        }
        lapGate!.discardCacheWrites();
        return {
          success: false,
          output: outcomes
            .filter((outcome) => !outcome.success)
            .map((outcome) => outcome.output)
            .join('\n'),
        };
      }
      const members = outcomes.map((outcome) => [outcome.id, outcome.member] as const);
      if (members.some((member) => member[1] === undefined)) {
        const changedInputs = await finishCustomLapInputDigests();
        if (changedInputs.length > 0) {
          ({ customResults } = await settleLapInputMutation(mutationMembersFromOutcomes(outcomes), {}, changedInputs));
          await this.emitBuildReviewCustomMemberResults(lapId, customResults);
          return this.publishCustomOnlyBuildReview({
            lapId,
            inputs,
            customResults,
            currentCustomRubrics: customEntries.map((entry) => entry.id),
            config,
            child,
          });
        }
        lapGate!.discardCacheWrites();
        return { success: false, output: 'build_review custom policy produced no durable result' };
      }
      customResults = Object.freeze(Object.fromEntries(members) as Record<string, BuildReviewCustomArtifactMember>);
      // A custom-only lap still has a complete aggregate.  Do not use one
      // built-in's enabled flag as a proxy for the complete catalog: security
      // (and every future built-in) must share this lap's frozen input and
      // candidate path whenever it is enabled beside a custom policy.
      // D5.3: a lap whose built-in coordination settled without judging
      // (disabled gate, nothing dispatchable) is settled by its custom
      // outcomes and the whole-lap digest, never by a built-in-only result.
      if (joinedCoordination === undefined || joinedCoordination.kind !== 'ready') {
        const changedInputs = await finishCustomLapInputDigests();
        if (changedInputs.length > 0) {
          ({ customResults } = await settleLapInputMutation(customResults, {}, changedInputs));
        } else {
          customResults = withCustomCacheWriteFailures(customResults, await lapGate!.flushCacheWrites());
        }
        await this.emitBuildReviewCustomMemberResults(lapId, customResults);
        return this.publishCustomOnlyBuildReview({
          lapId,
          inputs,
          customResults,
          currentCustomRubrics: customEntries.map((entry) => entry.id),
          config,
          child,
        });
      }
    }
    // Withholding every custom member can leave a lap with no built-ins and
    // no custom policy.  Preserve the existing no-rubrics pass boundary.
    if (joinedCoordination === undefined) {
      return this.publishBuildReviewPass('build_review_no_rubrics', child);
    }
    const coordination = joinedCoordination;

    if (coordination.kind === 'gate-disabled') {
      return { success: true, output: 'build_review disabled' };
    }
    if (coordination.kind === 'passed') {
      return this.publishBuildReviewPass(coordination.reason, child);
    }
    if (coordination.kind === 'refused') {
      return { success: false, output: `build_review refused: ${coordination.reason}` };
    }

    const results = Object.fromEntries(
      await Promise.all(
        coordination.branches.map(async (branch) => {
          if (branch.kind === 'cache-hit' || branch.kind === 'dispatched') {
            // The coordinator contract carries the snapshot identity needed to
            // locate its durable branch artifact. Treat a violated contract as a
            // per-rubric malformed result rather than crashing the entire lap and
            // losing independently settled sibling findings.
            if (typeof branch.result?.snapshotDigest !== 'string') {
              return [branch.rubric, { kind: 'malformed' as const, rubric: branch.rubric }];
            }
            const rawArtifact = await this.buildReviewArtifactReader(
              this.projectDir,
              branch.rubric,
              lapId,
              branch.result.snapshotDigest,
              {
                readFile: async (path) => readFile(path, 'utf-8'),
                mkdir: async (path) => {
                  await mkdir(path, { recursive: true });
                },
                writeFile,
                rename,
              },
              child,
            );
            const artifact = rawArtifact as import('./build-review-artifacts.js').BuildReviewBranchArtifact | undefined;
            if (rawArtifact !== undefined && (typeof rawArtifact !== 'object' || rawArtifact === null || !artifact)) {
              return [branch.rubric, { kind: 'malformed' as const, rubric: branch.rubric }];
            }
            if (artifact && !parseBuildReviewRubricResult(artifact.result)) {
              return [branch.rubric, { kind: 'malformed' as const, rubric: branch.rubric }];
            }
            return [
              branch.rubric,
              artifact?.result ?? {
                kind: 'infrastructure-failure' as const,
                rubric: branch.rubric,
                reason: 'artifact-read-failed' as const,
                detail: 'missing or invalid current-lap branch artifact',
              },
            ];
          }
          return [
            branch.rubric,
            branch.kind === 'skipped' || branch.kind === 'scope-empty'
              ? branch
              : {
                  kind: 'infrastructure-failure' as const,
                  rubric: branch.rubric,
                  reason: deriveBuildReviewInfrastructureFailureReason({ reason: branch.reason }),
                  detail: branch.detail === undefined ? branch.reason : `${branch.reason}: ${branch.detail}`,
                  ...(branch.providerSetupExhaustion
                    ? { providerSetupExhaustion: branch.providerSetupExhaustion }
                    : {}),
                  ...(branch.rejection ? { rejection: branch.rejection } : {}),
                },
          ];
        }),
      ),
    ) as Record<
      BuildReviewRubricResult['rubric'],
      | BuildReviewRubricResult
      | {
          readonly kind: 'malformed';
          readonly rubric: BuildReviewRubricResult['rubric'];
        }
    >;

    const malformedResult = Object.values(results).find(
      (result): result is Extract<typeof result, { kind: 'malformed' }> => result.kind === 'malformed',
    );
    if (malformedResult) {
      // Branch evidence which cannot be parsed is a mechanical failure, not a
      // reviewer verdict.  It must still join the current lap's aggregate:
      // the bounded mechanical lane and its operator recovery both depend on
      // that aggregate being present.  Returning here would leave neither
      // diagnostic nor recoverable state after consuming an allowance.
      results[malformedResult.rubric] = {
        kind: 'infrastructure-failure',
        rubric: malformedResult.rubric,
        reason: 'malformed-artifact',
        detail: 'current-lap branch artifact is malformed',
      };
    }
    const validResults = results as Record<BuildReviewRubricResult['rubric'], BuildReviewRubricResult>;

    const changedInputs = customEntries.length === 0 ? [] : await finishCustomLapInputDigests();
    if (lapGate !== undefined && changedInputs.length === 0) {
      const cacheWriteFailures = await lapGate.flushCacheWrites();
      customResults = withCustomCacheWriteFailures(customResults!, cacheWriteFailures);
      for (const rubric of Object.keys(validResults) as BuildReviewRubricResult['rubric'][]) {
        if (!cacheWriteFailures.has(rubric)) continue;
        const error = cacheWriteFailures.get(rubric);
        validResults[rubric] = {
          kind: 'infrastructure-failure',
          rubric,
          reason: deriveBuildReviewInfrastructureFailureReason({ reason: 'cache-write-failed' }),
          detail: `build_review ${rubric} cache-write-failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    if (changedInputs.length > 0) {
      const settledMutation = await settleLapInputMutation(customResults!, validResults, changedInputs);
      customResults = settledMutation.customResults;
      Object.assign(validResults, settledMutation.builtinResults);
    }
    if (customResults !== undefined) await this.emitBuildReviewCustomMemberResults(lapId, customResults);

    // An infrastructure result is not a reviewer decision about the diff.
    // Do not publish it as a fresh FAIL aggregate: completion deliberately
    // classifies a missing verdict as `absent`, which re-dispatches this
    // rubric without consuming the build_review kickback budget.
    const scopeIncompleteFault = Object.values(validResults)
      .flatMap((result) => (result.kind === 'judged' ? [deriveBuildReviewScopeIncompleteFault(result)] : []))
      .find((fault): fault is NonNullable<typeof fault> => fault !== undefined);
    const lapResults = [
      ...Object.values(validResults),
      ...Object.values(customResults ?? {}).map((member) => member.result),
    ];
    const infrastructureFailure = lapResults.find(
      (result): result is Extract<BuildReviewRubricResult, { kind: 'infrastructure-failure' }> =>
        result.kind === 'infrastructure-failure',
    );
    // A semantically valid indeterminate candidate is a non-judgment fault,
    // not a malformed result. It consumes the existing durable allowance and
    // its judged findings remain in the branch artifact for the terminal
    // aggregate.
    if (scopeIncompleteFault) {
      const mechanicalFaults = await bumpMechanicalFaultsInLedger(
        this.projectDir,
        'build_review',
        {
          rubric: scopeIncompleteFault.rubric,
          reason: scopeIncompleteFault.reason,
          detail: scopeIncompleteFault.detail,
          lapId,
        },
        child,
      );
      if (mechanicalFaults.mechanicalFaults! < MAX_MECHANICAL_FAULTS_BUILD_REVIEW) {
        return {
          success: false,
          output: `build_review mechanical fault in ${scopeIncompleteFault.rubric} (${scopeIncompleteFault.reason}): ${scopeIncompleteFault.detail}`,
          currentLapMechanicalFault: true,
        };
      }
    }
    const readOnlyReviewUnavailable = infrastructureFailure?.reason === 'read-only-review-unavailable';
    if (infrastructureFailure && !readOnlyReviewUnavailable) {
      if (infrastructureFailure.providerSetupExhaustion) {
        return {
          success: false,
          output: `build_review infrastructure failure in ${infrastructureFailure.rubric} (${infrastructureFailure.reason}): ${infrastructureFailure.detail}`,
          providerSetupExhaustion: infrastructureFailure.providerSetupExhaustion,
        };
      }
      const hasJudgedFinding = lapResults.some((result) => result.kind === 'judged' && result.findings.length > 0);
      // A peer's judged finding must not exempt this failure from the
      // allowance: BUILD cannot repair a reviewer's malformed output, so an
      // uncounted failure re-dispatches build_review on the same lap forever.
      // The judged lap still proceeds to adjudication while allowance remains.
      if (infrastructureFailure.reason !== 'projection-oversized') {
        const mechanicalFaults = await bumpMechanicalFaultsInLedger(
          this.projectDir,
          'build_review',
          {
            rubric: infrastructureFailure.rubric,
            reason: infrastructureFailure.reason,
            detail: infrastructureFailure.detail,
            lapId,
          },
          child,
        );
        if (mechanicalFaults.mechanicalFaults! < MAX_MECHANICAL_FAULTS_BUILD_REVIEW) {
          if (!hasJudgedFinding) {
            return {
              success: false,
              output: `build_review mechanical fault in ${infrastructureFailure.rubric} (${infrastructureFailure.reason}): ${infrastructureFailure.detail}`,
              currentLapMechanicalFault: true,
            };
          }
        } else if (
          infrastructureFailure.reason === 'invalid-structured-result' ||
          infrastructureFailure.reason === 'native-schema-unsupported' ||
          infrastructureFailure.reason === 'review-input-mutated'
        ) {
          const reason = `build_review mechanical fault allowance exhausted for ${infrastructureFailure.rubric} (${infrastructureFailure.reason}): ${infrastructureFailure.detail}`;
          return { success: false, output: reason, refusal: { kind: 'needs-human', reason } };
        }
      }
    }

    // Unit-level runner callers need only provide the frozen fields relevant
    // to their asserted branch. An omitted plan carries no declaration, so it
    // cannot suppress a finding.
    const declaredPlanSource = await resolvePlanPatternSource(
      planPath === undefined ? '' : relative(this.projectDir, planPath).replaceAll('\\', '/'),
      inputs.planBody ?? '',
      async (path) => this.fileExists(join(this.projectDir, path)),
    );
    const implementationQualityResult = validResults.implementationQuality;
    const declaredReplicationSuppressions =
      declaredPlanSource.kind === 'resolved' && implementationQualityResult.kind === 'judged'
        ? implementationQualityResult.findings.flatMap((finding) => {
            if (
              finding.concernKind !== 'duplication' ||
              finding.anchor.locus.path !==
                declaredPlanSource.renameMap.reduce(
                  (path, pair) => path.replaceAll(pair.source, pair.target),
                  declaredPlanSource.sourcePath,
                ) ||
              finding.evidenceLocations.some((location) => location.split(':', 1)[0] !== declaredPlanSource.sourcePath)
            )
              return [];
            const identity = canonicalizeBuildReviewFindingIdentity({
              rubric: 'implementationQuality',
              contractVersion: implementationQualityResult.contractVersion,
              concernKind: finding.concernKind,
              anchor: finding.anchor,
            });
            return identity
              ? [
                  {
                    findingId: identity.id,
                    sourcePath: declaredPlanSource.sourcePath,
                    targetPath: finding.anchor.locus.path,
                  },
                ]
              : [];
          })
        : [];
    let aggregate = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: inputs.sourceSnapshot.digest,
      ...(inputs.securitySourceSnapshot === undefined
        ? {}
        : { securitySnapshotDigest: inputs.securitySourceSnapshot.digest }),
      results: validResults,
      declaredReplicationSuppressions,
      ...(customResults === undefined
        ? {}
        : {
            customResults,
            currentCustomRubrics: customEntries.map((entry) => entry.id),
          }),
      blockingLapLimits: await this.lapLimitedBuildReviewRubricsFor(config, lapId, child),
    });
    const reviewCoverage = await this.currentBuildReviewAggregateCoverage(aggregate, child);
    if (reviewCoverage !== undefined) aggregate = { ...aggregate, reviewCoverage };
    const aggregatePath = join(effectivePipelineDir, 'build-review.json');
    const effective = await this.buildReviewEffectiveResolver(this.projectDir, aggregate, {
      emit: (event) => this.events?.emit(event),
      minConfidence: buildReviewConfidenceFloors(config),
      minSeverity: buildReviewSeverityThresholds(config),
      scopes: Object.fromEntries(
        [...Object.entries(reviewScopes), ...Object.entries(customReviewScopes)].map(([rubric, reviewScope]) => [
          rubric,
          {
            reviewScope,
            changedFiles: reviewScopeChangedFiles[rubric as BuildReviewRubricResult['rubric']] ?? changedFiles,
          },
        ]),
      ),
      child,
      adjudicationEnabled: config.adjudication.enabled,
    });
    // A later lap needs the current out-of-delta classification to decide
    // whether this hunk remains unsettled.  Branch artifacts are the durable
    // scope authority, so stamp the ids back into the exact per-rubric record
    // before publishing the aggregate that exposes the effective verdict.
    if (effective.ok && (effective.effective.outOfDeltaFindingIds?.length ?? 0) > 0) {
      const outOfDelta = new Set(effective.effective.outOfDeltaFindingIds);
      const sources = projectBuildReviewAggregateSources(aggregate) ?? [];
      const scopes: Array<[string, import('./build-review-artifacts.js').BuildReviewReviewScope]> = [
        ...Object.entries(reviewScopes),
        ...Object.entries(customReviewScopes),
      ] as Array<[string, import('./build-review-artifacts.js').BuildReviewReviewScope]>;
      try {
        await Promise.all(
          scopes.map(async ([rubric, reviewScope]) => {
            const outOfDeltaSourceIds = sources
              .filter((source) => source.rubric === rubric && outOfDelta.has(source.findingId))
              .map((source) => source.findingId);
            if (outOfDeltaSourceIds.length === 0) return;
            const updatedScope = { ...reviewScope, outOfDeltaSourceIds };
            if (rubric in reviewScopes) reviewScopes[rubric as BuildReviewRubricResult['rubric']] = updatedScope;
            else customReviewScopes[rubric] = updatedScope;
            const artifact = await readBuildReviewBranchArtifact(
              this.projectDir,
              rubric,
              lapId,
              inputs.sourceSnapshot.digest,
              {
                readFile: async (path) => readFile(path, 'utf-8'),
                mkdir: async (path) => {
                  await mkdir(path, { recursive: true });
                },
                writeFile,
                rename,
              },
              child,
            );
            if (!artifact) throw new Error(`missing current-lap ${rubric} artifact`);
            const { version: _version, ...writableArtifact } = artifact;
            await writeBuildReviewBranchArtifact(
              this.projectDir,
              await withBuildReviewCoverage(
                {
                  ...writableArtifact,
                  // This is an already validated captured record. Rebuilding
                  // it from the frozen lap keeps the writer's inventory/
                  // authority pair together while updating the scope.
                  reviewCoverage: undefined,
                  reviewScope: updatedScope,
                },
                inputs,
                engineIdentity.engineStamp,
                this.featureDesc || basename(this.projectDir),
                child,
              ),
              {
                readFile: async (path) => readFile(path, 'utf-8'),
                mkdir: async (path) => {
                  await mkdir(path, { recursive: true });
                },
                writeFile,
                rename,
              },
              child,
            );
          }),
        );
      } catch (error) {
        return {
          success: false,
          output: `build_review could not persist out-of-delta scope: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    const stampedAggregate =
      effective.ok && effective.reducedCoverageEvidence !== undefined
        ? { ...aggregate, reducedCoverageEvidence: effective.reducedCoverageEvidence }
        : aggregate;
    const publication = await new BuildReviewDispositionStore(this.projectDir).withLease(async () => {
      await mkdir(effectivePipelineDir, { recursive: true });
      const temporaryPath = `${aggregatePath}.${randomUUID()}.tmp`;
      await writeFile(temporaryPath, `${JSON.stringify(stampedAggregate, null, 2)}\n`, 'utf-8');
      await rename(temporaryPath, aggregatePath);
    });
    if (!publication.ok) {
      return { success: false, output: `build_review aggregate publication failed: ${publication.message}` };
    }
    if (readOnlyReviewUnavailable) {
      const reason = `build_review ${infrastructureFailure!.reason}: ${infrastructureFailure!.detail}`;
      return {
        success: false,
        output: reason,
        refusal: { kind: 'needs-human', reason },
        buildReviewReadOnlyReviewUnavailable: true,
      };
    }
    // adr-2026-08-29 D4.6: the one projection of this lap's sub-floor findings
    // is shared by the visibility event (D4.5) and the durable-history seam below.
    const suppressionEntries = await this.emitBuildReviewOuterVerdict(lapId, aggregate, effective, config);
    if (!effective.ok) {
      return {
        success: false,
        output: `${JSON.stringify(aggregate)}\n\nbuild_review disposition resolution failed: ${effective.reason}`,
      };
    }
    // adr-2026-08-29 D4.6: durable suppression history is written HERE, before
    // the pass/fail fork below, because D4.4 keeps a fully suppressed lap out
    // of post-join judgement entirely — such a lap returns success and never
    // reaches the adjudication coordinator. The coordinator reuses this same
    // idempotent seam on the failing route, so there is exactly one writer.
    const persistedSuppressions = await persistBuildReviewSuppressions({
      projectRoot: this.projectDir,
      feature: effective.feature,
      suppressions: suppressionEntries,
    });
    if (!persistedSuppressions.ok) {
      return {
        success: false,
        output: `build_review suppression history persistence failed: ${persistedSuppressions.reason}`,
      };
    }
    const blockingLapFailure = await this.recordBuildReviewBlockingLap(aggregate, effective.effective, child);
    if (blockingLapFailure) return blockingLapFailure;
    if (
      infrastructureFailure?.reason === 'projection-oversized' &&
      effective.effective.uncoveredInfrastructureFailureRubrics.includes(infrastructureFailure.rubric)
    ) {
      const measurements = /measured=(\d+)\s+bytes\s+limit=(\d+)\s+bytes/.exec(infrastructureFailure.detail);
      const reason = measurements
        ? `build_review requires human action: ${infrastructureFailure.rubric} projection-oversized (measured ${measurements[1]} bytes; limit ${measurements[2]} bytes).`
        : `build_review requires human action: ${infrastructureFailure.rubric} projection-oversized.`;
      return { success: false, output: reason, refusal: { kind: 'needs-human', reason } };
    }
    if (effective.effective.verdict === 'PASS') await this.stampBuildReviewVerdict(child);
    // A judged finding is a completed review, even when another rubric had a
    // mechanical fault. Let the conductor route that semantic failure through
    // its ordinary kickback budget; only a pure mechanical lap retries here.
    const hasJudgedFinding = lapResults.some((result) => result.kind === 'judged' && result.findings.length > 0);
    return {
      success: effective.effective.verdict === 'PASS' || hasJudgedFinding,
      output: JSON.stringify(aggregate),
      // A mixed lap publishes and routes its judged finding as semantic
      // rework. Only a pure infrastructure lap owns the mechanical lane.
      ...(infrastructureFailure === undefined || hasJudgedFinding ? {} : { currentLapMechanicalFault: true }),
    };
  }

  /**
   * Resolve, capture, and deliver one installed policy from the environment
   * prepared for its actual provider candidate.  The operation deliberately
   * returns a failed candidate result for policy load errors: those errors are
   * review coverage failures, never a reason to select another installation.
   */
  private async dispatchInstalledBuildReviewPolicy(
    entry: ResolvedBuildReviewCustomCatalogEntry,
    inputs: BuildReviewFrozenInputs,
    lapId: BuildReviewLapId,
    tier: ConductState['complexity_tier'],
    lapGate?: BuildReviewLapGate,
    readOnlyReviewCapabilityFor?: (provider: string) => Promise<ReadOnlyReviewCapability | undefined>,
    pipelineDir = this.pipelineDir ?? join(this.projectDir, '.pipeline'),
    executionContext?: ExecutionContext,
    reviewScope?: import('./build-review-artifacts.js').BuildReviewReviewScope,
    child?: import('./child-context.js').ChildId,
    onResolvedReviewScope?: (reviewScope: import('./build-review-artifacts.js').BuildReviewReviewScope) => void,
    resolveReviewScope?: (
      policyIdentity: string,
    ) => Promise<import('./build-review-artifacts.js').BuildReviewReviewScope | undefined>,
  ): Promise<{
    readonly id: string;
    readonly success: boolean;
    readonly output: string;
    readonly member?: BuildReviewCustomArtifactMember;
  }> {
    const coverageEngine = await this.resolveBuildReviewEngineIdentity();
    const declaration = {
      version: 'v1' as const,
      rubricId: entry.id,
      semanticSkill: entry.skill,
      question: entry.question,
      ...(entry.source === undefined ? {} : { source: entry.source as 'project' | 'global' | 'plugin' }),
      resources: entry.resources,
    };
    const failedMember = (
      reason: import('./build-review-artifacts.js').BuildReviewCustomInfrastructureFailureReason,
      detail: string,
    ): BuildReviewCustomArtifactMember => ({
      declaration,
      result: { kind: 'infrastructure-failure', rubric: entry.id, reason, detail },
    });
    if (resolveReviewScope === undefined && reviewScope?.mode === 'delta' && reviewScope.deltaHunks.length === 0) {
      const member: BuildReviewCustomArtifactMember = {
        declaration,
        result: { kind: 'scope-empty', rubric: entry.id },
      };
      try {
        await writeBuildReviewBranchArtifact(
          this.projectDir,
          {
            rubric: entry.id,
            lapId,
            snapshotDigest: inputs.sourceSnapshot.digest,
            result: member.result,
            provenance: { kind: 'fresh' },
            declaration,
            reviewScope,
          },
          {
            readFile: async (path) => readFile(path, 'utf-8'),
            mkdir: async (path) => {
              await mkdir(path, { recursive: true });
            },
            writeFile,
            rename,
          },
          child,
        );
      } catch (error) {
        return {
          id: entry.id,
          success: false,
          output: `Installed build-review policy ${entry.skill} could not persist its branch artifact: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      await this.events?.emit({ type: 'build_review_rubric_skipped', rubric: entry.id, lapId, reason: 'scope-empty' });
      return { id: entry.id, success: true, output: `build_review custom policy ${entry.id} scope-empty`, member };
    }
    if (!this.providerRuntimes || !this.sessionStore || !this.buildReviewPolicyCatalog) {
      const output = `build_review custom policy ${entry.id} requires a candidate policy catalog adapter`;
      return { id: entry.id, success: true, output, member: failedMember('policy-load-failed', output) };
    }
    const source = inputs.sourceMaterialization?.contextFor(entry.id).source;
    if (!source && !this.usesInjectedBuildReviewGit) {
      const output = `build_review custom policy ${entry.id} has no frozen source materialization`;
      return { id: entry.id, success: true, output, member: failedMember('preflight-failed', output) };
    }
    const options: Omit<InvokeOptions, 'sessionId' | 'resume' | 'model' | 'effort'> = {
      prompt: `Build-review custom policy ${entry.id}: the candidate will supply the selected immutable policy contract before judgment. Return only the custom findings payload.`,
      cwd: source?.headPath ?? this.projectDir,
      // Rubric judgments must always use a machine envelope, even while the
      // enclosing conductor is serving an interactive operator session.
      interactive: false,
      nativeSchema: entry.contract.output.jsonSchema,
      readOnlyReview: true,
      // This direct custom-policy path bypasses lifecycle supervision. Pin the
      // daemon-owned child context in candidate options, where the executor
      // reads it; a top-level input field is intentionally not authoritative.
      ...(this.providerExecutionContext?.managedSessionContext
        ? { managedSessionContext: this.providerExecutionContext.managedSessionContext }
        : {}),
    };
    let failure: {
      reason: import('./build-review-artifacts.js').BuildReviewCustomInfrastructureFailureReason;
      detail: string;
    } = {
      reason: 'provider-error',
      detail: `custom policy ${entry.id} did not produce a judgment`,
    };
    let cacheProvenance: Extract<BuildReviewBranchProvenance, { kind: 'cache-hit' }> | undefined;
    let coverageFailure = false;
    const controller = new AbortController();
    // Review acceptance is rubric policy; a fast test suite must not shorten a model judgment.
    const deadlineAt = Date.now() + (entry.policy.timeout_seconds ?? 300) * 1_000;
    // This is the sole deadline authority for the whole candidate, including
    // installed-policy discovery. Preserve its cause so an in-flight catalog
    // operation reports a deadline rather than a generic cancellation.
    const deadlineAbortReason = 'build-review-candidate-deadline';
    const timeout = setTimeout(() => controller.abort(deadlineAbortReason), Math.max(0, deadlineAt - Date.now()));
    let result: ProviderExecutionResult;
    try {
      result = await executeAuxiliaryProviderCandidates({
        step: 'build_review',
        executionContext,
        memberId: entry.id,
        policy: entry.policy,
        runtimes: this.providerRuntimes,
        sessions: this.sessionStore.beginBranch(`build-review:${entry.id}`),
        config: this.config,
        runId: this.runId,
        tier,
        nextCaptureAttempt: () => this.nextAuxiliaryTranscriptCaptureAttempt('build_review'),
        nativeSchemaScratch: {
          worktreeRoot: this.projectDir,
          repository: this.projectDir,
          featureSlug: this.featureDesc || basename(this.projectDir),
        },
        taskAttribution: this.taskAttribution,
        providerAvailability: this.providerExecutionContext?.providerAvailability,
        withCandidateSafety: this.candidateSafetyFor('build_review')?.wrapper ?? this.withCandidateSafety,
        prepareCandidateSelfHost:
          this.providerExecutionContext?.prepareCandidateSelfHost ?? this.prepareCandidateSelfHost,
        prepareManagedSessionObservation: this.providerExecutionContext?.prepareManagedSessionObservation,
        onAttempt: this.providerAttempt,
        onAuxiliaryAttemptFailed: this.providerExecutionContext?.onAuxiliaryAttemptFailed,
        onCandidateStart: this.providerCandidateStart,
        warn: this.providerWarn,
        options,
        abortSignal: controller.signal,
        deadlineAt,
        ...(Array.isArray(entry.policy.llm_provider) && entry.policy.llm_provider.length > 1
          ? {
              prepareCandidateBaseline: async ({ candidate, prepared }) => {
                if (lapGate?.hasOpened) return;
                if (
                  unavailableReviewCapabilityResult(candidate.providerKey, 'readOnlyReview') !== undefined ||
                  unavailableReviewCapabilityResult(candidate.providerKey, 'reviewPolicyCatalog') !== undefined
                )
                  return;
                const capability = await readOnlyReviewCapabilityFor?.(candidate.providerKey);
                if (capability?.status !== 'available') return;
                const catalogProvider = requireProviderCapability(
                  candidate.providerKey as BuiltInProviderId,
                  'reviewPolicyCatalog',
                );
                const catalog = await this.buildReviewPolicyCatalog!({
                  provider: catalogProvider.id,
                  entry,
                  skill: entry.skill,
                  ...(prepared === undefined
                    ? {}
                    : {
                        preparedEnv: prepared.env,
                        preparedExecutable: prepared.executable,
                        preparedArgs: prepared.args,
                      }),
                  ...(prepared?.originalCatalogHome === undefined
                    ? {}
                    : { originalCatalogHome: prepared.originalCatalogHome }),
                });
                const resolved = resolveInstalledReviewPolicyCatalog(
                  {
                    skill: entry.skill,
                    ...(entry.source === undefined ? {} : { source: entry.source as InstalledReviewSkill['source'] }),
                  },
                  catalog,
                );
                if (resolved.kind === 'failure') return;
                const policy = {
                  ...resolved.policy,
                  declaredDependencies: [...new Set([...resolved.policy.declaredDependencies, ...entry.resources])],
                };
                const bundle = await this.buildReviewPolicyCapture(policy, {
                  materialParent: join(this.projectDir, BUILD_REVIEW_POLICY_MATERIAL_DIRECTORY),
                });
                await lapGate?.registerPolicy(bundle.materialPath, policy.packageRoot);
                // No reviewer runs in this baseline home; the executor tears it down next.
                if (packageLivesInPreparedHome(prepared, catalogProvider.homeVariable, policy.packageRoot)) {
                  await lapGate?.sealPolicyPackage(policy.packageRoot);
                }
              },
            }
          : {}),
        preparedCandidateOperation: async (context) => {
          const missingPolicyCatalog = unavailableReviewCapabilityResult(
            context.candidate.providerKey,
            'reviewPolicyCatalog',
          );
          if (missingPolicyCatalog !== undefined) return { kind: 'failure' as const, result: missingPolicyCatalog };
          const catalogProvider = requireProviderCapability(
            context.candidate.providerKey as BuiltInProviderId,
            'reviewPolicyCatalog',
          );
          const missingReadOnlyReview = unavailableReviewCapabilityResult(
            context.candidate.providerKey,
            'readOnlyReview',
          );
          if (missingReadOnlyReview !== undefined) return { kind: 'failure' as const, result: missingReadOnlyReview };
          const readOnlyReviewProvider = requireProviderCapability(
            context.candidate.providerKey as BuiltInProviderId,
            'readOnlyReview',
          );
          const readOnlyReviewCapability = await readOnlyReviewCapabilityFor?.(context.candidate.providerKey);
          if (readOnlyReviewCapability?.status !== 'available') {
            const platform = readOnlyReviewCapability?.platform ?? process.platform;
            const reason =
              readOnlyReviewCapability?.reason ?? 'no read-only review capability observation was recorded';
            const detail = `Provider ${context.candidate.providerKey} read-only review mode is unavailable on ${platform}: ${reason}`;
            return {
              kind: 'failure' as const,
              result: {
                success: false,
                exitCode: 1,
                providerUnavailable: true,
                providerInvocationSkipped: true,
                readOnlyReviewUnavailable: true,
                providerUnavailableReason: detail,
                output: detail,
              },
            };
          }
          const emitPolicyFailure = async (
            stage: 'catalog' | 'capture' | 'preflight' | 'containment' | 'runtime',
            reason: string,
            candidate = context.candidate,
          ) =>
            this.events?.emit({
              type: 'build_review_policy_failed',
              rubric: entry.id,
              lapId,
              provider: candidate.providerKey,
              stage,
              reason,
              provenance: {
                inputDigest: inputs.sourceSnapshot.contentDigest,
                candidate: {
                  provider: candidate.providerKey,
                  model: candidate.model,
                  effort: candidate.effort ?? 'default',
                },
              },
            });
          let catalog: readonly InstalledReviewSkill[] | ReviewPolicyCatalogError;
          let releaseDiscoveryAuthority: (() => void) | undefined;
          try {
            if (context.abortSignal?.aborted)
              throw new ReviewPolicyCatalogError(
                catalogProvider.id,
                'cancelled',
                'candidate cancelled before policy catalog discovery',
              );
            if (context.deadlineAt !== undefined && Date.now() >= context.deadlineAt)
              throw new ReviewPolicyCatalogError(
                catalogProvider.id,
                'timeout',
                'candidate deadline elapsed before policy catalog discovery',
              );
            // One discovery signal: the owning candidate's cancellation. Its
            // deadline is armed above, so a catalog request cannot outlive the
            // candidate or race a second, nearly-identical deadline timer.
            const discovery = new AbortController();
            let deadlineElapsed = false;
            const cancelDiscovery = () => {
              deadlineElapsed ||= context.abortSignal?.reason === deadlineAbortReason;
              discovery.abort();
            };
            context.abortSignal?.addEventListener('abort', cancelDiscovery, { once: true });
            releaseDiscoveryAuthority = () => {
              context.abortSignal?.removeEventListener('abort', cancelDiscovery);
            };
            context.onTeardown(async () => releaseDiscoveryAuthority?.());
            const request = this.buildReviewPolicyCatalog!({
              provider: catalogProvider.id,
              entry,
              skill: entry.skill,
              ...(context.prepared === undefined ? {} : { preparedEnv: context.prepared.env }),
              ...(context.prepared === undefined
                ? {}
                : { preparedExecutable: context.prepared.executable, preparedArgs: context.prepared.args }),
              ...(context.prepared?.originalCatalogHome === undefined
                ? {}
                : { originalCatalogHome: context.prepared.originalCatalogHome }),
              signal: discovery.signal,
              ...(context.deadlineAt === undefined ? {} : { deadlineAt: context.deadlineAt }),
            });
            // The owning candidate does not wait on a host that ignores the signal.
            const aborted = new Promise<never>((_resolve, reject) => {
              const refuse = () => reject(new Error('policy catalog discovery aborted'));
              if (discovery.signal.aborted) refuse();
              else discovery.signal.addEventListener('abort', refuse, { once: true });
            });
            request.catch(() => undefined);
            aborted.catch(() => undefined);
            try {
              catalog = await Promise.race([request, aborted]);
            } catch (error) {
              // Whatever the host threw on abort, the owning authority names the reason.
              if (!discovery.signal.aborted) throw error;
              throw deadlineElapsed || (context.deadlineAt !== undefined && Date.now() >= context.deadlineAt)
                ? new ReviewPolicyCatalogError(
                    catalogProvider.id,
                    'timeout',
                    'candidate deadline elapsed during policy catalog discovery',
                  )
                : new ReviewPolicyCatalogError(
                    catalogProvider.id,
                    'cancelled',
                    'candidate cancelled during policy catalog discovery',
                  );
            }
          } catch (error) {
            catalog =
              error instanceof ReviewPolicyCatalogError
                ? error
                : new ReviewPolicyCatalogError(
                    catalogProvider.id,
                    'error',
                    error instanceof Error ? error.message : String(error),
                  );
          } finally {
            releaseDiscoveryAuthority?.();
          }
          const resolved = resolveInstalledReviewPolicyCatalog(
            {
              skill: entry.skill,
              ...(entry.source === undefined ? {} : { source: entry.source as InstalledReviewSkill['source'] }),
            },
            catalog,
          );
          if (resolved.kind === 'failure') {
            const resolutionDetail =
              'origins' in resolved.failure && resolved.failure.origins !== undefined
                ? `conflicting installed sources: ${resolved.failure.origins.join(', ')}; choose one source explicitly`
                : 'source' in resolved.failure && resolved.failure.source !== undefined
                  ? `requested source: ${resolved.failure.source}`
                  : 'message' in resolved.failure
                    ? resolved.failure.message
                    : 'no source was selected';
            const detail = `Installed build-review policy ${entry.skill} is unavailable: ${resolved.failure.code}; ${resolutionDetail}`;
            failure = { reason: 'policy-load-failed', detail };
            coverageFailure = true;
            await emitPolicyFailure('catalog', detail);
            return {
              kind: 'failure' as const,
              result: {
                success: false,
                exitCode: 1,
                output: failure.detail,
              },
            };
          }
          const policy = {
            ...resolved.policy,
            declaredDependencies: [...new Set([...resolved.policy.declaredDependencies, ...entry.resources])],
          };
          let bundle: CapturedReviewPolicyBundle;
          try {
            bundle = await this.buildReviewPolicyCapture(policy, {
              materialParent: join(this.projectDir, BUILD_REVIEW_POLICY_MATERIAL_DIRECTORY),
            });
          } catch (error) {
            const detail = `Installed build-review policy ${entry.skill} could not be loaded: ${error instanceof Error ? error.message : String(error)}`;
            failure = { reason: 'policy-load-failed', detail };
            coverageFailure = true;
            await emitPolicyFailure('capture', detail);
            return { kind: 'failure' as const, result: { success: false, exitCode: 1, output: detail } };
          }
          await lapGate?.registerPolicy(bundle.materialPath, policy.packageRoot);
          const sealingGate = lapGate;
          if (
            sealingGate !== undefined &&
            packageLivesInPreparedHome(context.prepared, catalogProvider.homeVariable, policy.packageRoot)
          ) {
            context.onTeardown(() => sealingGate.sealPolicyPackage(policy.packageRoot));
          }
          const candidateEngine = await this.resolveBuildReviewEngineIdentity();
          const policyIdentityFor = (model: string) =>
            buildReviewPolicyIdentity(entry.id, {
              contractVersion: entry.contract.output.version,
              projectionVersion: entry.contract.projection.version,
              declarationFingerprint: `sha256:${createHash('sha256')
                .update(JSON.stringify({ skill: entry.skill, question: entry.question, resources: entry.resources }))
                .digest('hex')}`,
              effectiveBundleDigest: bundle.digest,
              provider: context.candidate.providerKey,
              model,
              effort: context.candidate.effort ?? 'default',
              engineStamp: candidateEngine.engineStamp,
            });
          const resolveScopeForModel = async (model: string) => {
            const actualPolicyIdentity = policyIdentityFor(model);
            if (resolveReviewScope !== undefined) {
              reviewScope = await resolveReviewScope(actualPolicyIdentity);
            } else if (reviewScope !== undefined && reviewScope.policyIdentity !== actualPolicyIdentity) {
              const fullHunks = deriveChangedFileReferences(inputs.sourceSnapshot.diff ?? '').flatMap((file) =>
                file.hunks.map((hunk) => ({ path: file.path, contentHash: hunk.contentHash })),
              );
              reviewScope = {
                ...reviewScope,
                mode: 'full',
                // D3 orders version changes before open-source-unmapped, but
                // leaves earlier full-scope reasons (unreadable, first lap, base
                // move) intact.
                reason:
                  reviewScope.mode === 'delta' || reviewScope.reason === 'open-source-unmapped'
                    ? 'version-changed'
                    : reviewScope.reason,
                policyIdentity: actualPolicyIdentity,
                reviewedHunks: fullHunks,
                deltaHunks: fullHunks,
                outOfDeltaSourceIds: [],
              };
            }
            if (reviewScope !== undefined) onResolvedReviewScope?.(reviewScope);
            return reviewScope;
          };
          const policyProvenance = {
            inputDigest: inputs.sourceSnapshot.contentDigest,
            candidate: {
              provider: context.candidate.providerKey,
              model: context.candidate.model,
              effort: context.candidate.effort ?? 'default',
            },
            ...(policy.plugin === undefined ? {} : { plugin: policy.plugin }),
          };
          const policyFingerprint = fingerprintBuildReviewPolicyDeclaration({
            rubric: entry.id,
            skill: entry.skill,
            question: entry.question,
            ...(entry.source === undefined ? {} : { source: entry.source as 'project' | 'global' | 'plugin' }),
            resources: entry.resources,
          });
          const semanticIdentityFor = (model: string): BuildReviewCacheSemanticIdentity => ({
            declarationFingerprint: policyFingerprint,
            effectiveBundleDigest: bundle.digest,
            contractVersion: entry.contract.output.version as BuildReviewCacheSemanticIdentity['contractVersion'],
            projectionVersion: entry.contract.projection
              .version as BuildReviewCacheSemanticIdentity['projectionVersion'],
            semanticInputDigest: inputs.sourceSnapshot.contentDigest,
            executionPolicyFingerprint: fingerprintBuildReviewRubricPolicy(entry.policy),
            engineStamp: candidateEngine.engineStamp,
            provider: context.candidate.providerKey,
            model,
            effort: context.candidate.effort ?? 'default',
          });
          const preflight = evaluateBuildReviewPolicyPreflight({
            profile: {
              provider: readOnlyReviewProvider,
              admittedActions: ['read-frozen-input', 'read-policy-material'],
              admittedCapabilities: ['frozen-input', 'policy-material'],
              admittedTools: establishedBuildReviewTools(readOnlyReviewProvider),
              // Bundle capture independently establishes the readable package resources.
              admittedDependencies: bundle.manifest.map((file) => file.relativePath),
            },
            requirements: [
              { kind: 'action', action: 'read-frozen-input' },
              { kind: 'action', action: 'read-policy-material' },
              ...(policy.requiredTools ?? []).map((tool) => ({ kind: 'tool' as const, tool })),
              ...policy.declaredDependencies.map((dependency) => ({
                kind: 'dependency' as const,
                dependency: resolveReviewPolicyPackageReference(dependency),
                source: 'host' as const,
              })),
            ],
          });
          if (preflight.kind !== 'admitted') {
            coverageFailure = true;
            const classification = classifyBuildReviewPolicyIncompatibility(preflight);
            failure = {
              reason: classification.kind === 'infrastructure-failure' ? classification.reason : 'preflight-failed',
              detail: renderBuildReviewPolicyUnsupportedDiagnostic(preflight),
            };
            await emitPolicyFailure('preflight', failure.detail);
            return { kind: 'failure' as const, result: { success: false, exitCode: 1, output: failure.detail } };
          }
          let cacheHit = false;
          let scopeEmpty = false;
          // D5.3: no reviewer starts until every lap member's baseline exists.
          await lapGate?.waitForBaseline(entry.id);
          const dispatchWithinLap = <T,>(run: () => Promise<T>): Promise<T> =>
            lapGate === undefined ? run() : lapGate.withReviewerSlot(run);
          let retainedPrompt: { readonly path: string; readonly sha256: string } | undefined;
          const dispatched = await dispatchWithinLap(() =>
            dispatchRubricContract({
              descriptor: entry.contract,
              options: {
                prompt: 'Resolve the custom review scope for the selected model rung.',
                cwd: source?.headPath ?? this.projectDir,
                readOnlyReview: true,
                reviewDispatch: true,
              },
              invoke: (options) =>
                context.invoke(options, async (rung, invoke) => {
                  const resolvedReviewScope = await resolveScopeForModel(rung.model);
                  const customReviewerScope = projectBuildReviewCustomReviewerScope(resolvedReviewScope);
                  const projection = entry.contract.projection.build({
                    contentDigest: inputs.sourceSnapshot.contentDigest,
                    mergeBase: inputs.sourceSnapshot.mergeBase,
                    headSha: inputs.sourceSnapshot.headSha,
                    changes: inputs.sourceSnapshot.sourceChanges ?? [],
                    ...(customReviewerScope === undefined ? {} : { reviewScope: customReviewerScope }),
                    ...(source === undefined ? {} : { view: source }),
                  });
                  const customPrompt = `${renderBuildReviewPolicyContract({
                    bundle,
                    question: entry.question,
                    contract: entry.contract,
                    scope: renderBuildReviewFrozenInputScope({ ...projection }),
                  })}\n\n${renderAuxiliarySkillInvocation(entry.skill, context.candidate.providerKey)}`;
                  // Keep the exact bytes delivered to the actual rung beside its lap
                  // artifact. Prompt retention is diagnostic evidence, never a reason
                  // to skip a judgement.
                  retainedPrompt = await (async () => {
                    const path = join(pipelineDir, 'build-review', lapId, `${entry.id}.prompt.txt`);
                    try {
                      await mkdir(dirname(path), { recursive: true });
                      await writeFile(path, customPrompt, 'utf8');
                      return {
                        path: relative(this.projectDir, path).split('\\').join('/'),
                        sha256: `sha256:${createHash('sha256').update(customPrompt, 'utf8').digest('hex')}`,
                      };
                    } catch {
                      return undefined;
                    }
                  })();
                  if (resolvedReviewScope?.mode === 'delta' && resolvedReviewScope.deltaHunks.length === 0) {
                    scopeEmpty = true;
                    return cachedRubricInvocation({ kind: 'custom-findings', version: 'v2', findings: [] });
                  }
                  const semanticIdentity = semanticIdentityFor(rung.model);
                  const cached = await readBuildReviewCacheEntry(
                    this.projectDir,
                    entry.id,
                    {
                      readFile: async (path) => readFile(path, 'utf-8'),
                      readdir,
                      mkdir: async (path) => {
                        await mkdir(path, { recursive: true });
                      },
                      writeFile,
                      rename,
                    },
                    semanticIdentity,
                  );
                  const cache = classifyBuildReviewCacheLookup(cached, {
                    rubric: entry.id,
                    contractVersion: entry.contract.output
                      .version as BuildReviewCacheSemanticIdentity['contractVersion'],
                    projectionVersion: entry.contract.projection
                      .version as BuildReviewCacheSemanticIdentity['projectionVersion'],
                    projectionDigest: inputs.sourceSnapshot.contentDigest,
                    policyFingerprint,
                    engineIdentity: { engineStamp: candidateEngine.engineStamp, skillDigest: bundle.digest },
                    semanticIdentity,
                    lapId,
                    snapshotDigest: inputs.sourceSnapshot.digest,
                  });
                  await emitBuildReviewCacheDiscard(
                    async (event) => {
                      await this.events?.emit(event);
                    },
                    cache,
                    entry.id,
                    lapId,
                    candidateEngine.engineStamp,
                  );
                  if (
                    cache.kind === 'hit' &&
                    'result' in cache.hit.result &&
                    parseBuildReviewCustomArtifactMember(cache.hit.result)
                  ) {
                    cacheHit = true;
                    cacheProvenance = cache.hit.provenance;
                    await this.events?.emit({
                      type: 'build_review_cache_hit',
                      rubric: entry.id,
                      lapId,
                      customReuse: {
                        source: policy.source,
                        bundleDigest: bundle.digest,
                        ...policyProvenance,
                        originalLapId: cache.hit.provenance.cachedLapId,
                        originalSnapshotDigest: cache.hit.provenance.cachedSnapshotDigest,
                      },
                    });
                    return cachedRubricInvocation(cache.hit.result);
                  }
                  return invoke({ prompt: customPrompt });
                }),
            }),
          );
          const invoked = dispatched.invocation;
          if (scopeEmpty) {
            await this.events?.emit({
              type: 'build_review_rubric_skipped',
              rubric: entry.id,
              lapId,
              reason: 'scope-empty',
            });
            return {
              kind: 'judged' as const,
              result: {
                ...invoked,
                output: JSON.stringify({ declaration, result: { kind: 'scope-empty', rubric: entry.id } }),
              },
            };
          }
          if (cacheHit) return { kind: 'hit' as const, result: invoked };
          if (!invoked.success && dispatched.kind !== 'root-rejection') {
            coverageFailure = true;
            failure = {
              reason: invoked.nativeSchemaUnsupported ? 'native-schema-unsupported' : 'provider-error',
              detail: invoked.output ?? `Installed build-review policy ${entry.skill} provider failed`,
            };
            if (invoked.nativeSchemaUnsupported) {
              await this.events?.emit({
                type: 'build_review_rubric_infrastructure_failure',
                rubric: entry.id,
                lapId,
                reason: 'native-schema-unsupported',
                cause: 'native-schema-unsupported',
                excerpt: failure.detail,
              });
            }
            await emitPolicyFailure('runtime', failure.detail);
            return { kind: 'failure' as const, result: invoked };
          }
          const actualModel = context.invokedModel() ?? context.candidate.model;
          const actualSemanticIdentity = semanticIdentityFor(actualModel);
          const actualPolicyProvenance = {
            ...policyProvenance,
            candidate: {
              provider: context.candidate.providerKey,
              model: actualModel,
              effort: context.candidate.effort ?? 'default',
            },
          };
          await this.events?.emit({
            type: 'build_review_policy_resolved',
            rubric: entry.id,
            lapId,
            provider: context.candidate.providerKey,
            source: policy.source,
            ...(policy.plugin === undefined ? {} : { pluginId: policy.plugin.id }),
            bundleDigest: bundle.digest,
            provenance: actualPolicyProvenance,
          });
          const settleCustomStructuredRejection = async (
            value: unknown,
            references?: Parameters<typeof diagnoseBuildReviewCustomReviewerPayloadRejection>[1],
            detail?: string,
          ) => {
            const rejection = diagnoseBuildReviewCustomReviewerPayloadRejection(value, references);
            coverageFailure = true;
            failure = {
              reason: 'invalid-structured-result',
              detail: [renderBuildReviewJudgedResultRejection(rejection), detail].filter(Boolean).join('; '),
            };
            const regionComparison = await compareBuildReviewCitedSourceRegions(
              value,
              inputs.sourceSnapshot.sourceChanges ?? [],
              {
                read: (side, path) =>
                  new BuildReviewScopeSource(this.gitRunner, inputs.sourceSnapshot.headSha).readAtOptional(
                    side === 'head' ? inputs.sourceSnapshot.headSha : inputs.sourceSnapshot.mergeBase,
                    path,
                  ),
              },
            ).catch(() => undefined);
            const retainedResponsePath = await retainBuildReviewRejectedResponse({
              pipelineDir,
              worktreeRoot: this.projectDir,
              lapId,
              rubric: entry.id,
              rubricKind: 'custom',
              detail: failure.detail,
              rejection,
              provider: context.candidate.providerKey,
              model: actualModel,
              structuredResult: value ?? null,
              output: invoked.output,
              ...(retainedPrompt === undefined
                ? {}
                : { promptPath: retainedPrompt.path, promptSha256: retainedPrompt.sha256 }),
              ...(regionComparison === undefined ? {} : { regionComparison }),
            });
            await this.events?.emit({
              type: 'build_review_rubric_infrastructure_failure',
              rubric: entry.id,
              lapId,
              reason: 'invalid-structured-result',
              cause: 'invalid-structured-result',
              rejection,
              excerpt: failure.detail,
              ...(retainedResponsePath === undefined ? {} : { retainedResponsePath }),
            });
            await emitPolicyFailure('runtime', failure.detail, { ...context.candidate, model: actualModel });
            return { kind: 'failure' as const, result: { success: false, exitCode: 1, output: failure.detail } };
          };
          if (dispatched.kind === 'root-rejection') {
            return settleCustomStructuredRejection(invoked.finalStructuredResult);
          }
          const parsed = dispatched.kind === 'structured' ? dispatched.parsed : undefined;
          const runtimeUnsupported = parseBuildReviewPolicyRuntimeUnsupportedResponse(parsed, readOnlyReviewProvider);
          if (runtimeUnsupported) {
            const classification = classifyBuildReviewPolicyIncompatibility(runtimeUnsupported);
            if (classification.kind === 'unsupported-policy') {
              return {
                kind: 'judged' as const,
                result: {
                  ...invoked,
                  output: JSON.stringify({
                    declaration,
                    result: { kind: 'unsupported-policy', rubric: entry.id, requirement: classification.requirement },
                  }),
                },
              };
            }
            coverageFailure = true;
            failure = {
              reason: classification.reason,
              detail: renderBuildReviewPolicyUnsupportedDiagnostic(runtimeUnsupported),
            };
            await emitPolicyFailure('runtime', failure.detail, { ...context.candidate, model: actualModel });
            return { kind: 'failure' as const, result: { success: false, exitCode: 1, output: failure.detail } };
          }
          if (!parsed || parsed.kind !== 'custom-findings') {
            // unsupported-policy is a valid member of the native schema, but it
            // cannot produce a finding artifact. Keep it explicit in its detail
            // rather than laundering it into a preflight failure.
            if (parsed?.kind === 'unsupported-policy') {
              coverageFailure = true;
              failure = { reason: 'invalid-structured-result', detail: `unsupported-policy: ${parsed.requirement}` };
              const rejection = diagnoseBuildReviewCustomReviewerPayloadRejection(invoked.finalStructuredResult);
              const regionComparison = await compareBuildReviewCitedSourceRegions(
                invoked.finalStructuredResult,
                inputs.sourceSnapshot.sourceChanges ?? [],
                {
                  read: (side, path) =>
                    new BuildReviewScopeSource(this.gitRunner, inputs.sourceSnapshot.headSha).readAtOptional(
                      side === 'head' ? inputs.sourceSnapshot.headSha : inputs.sourceSnapshot.mergeBase,
                      path,
                    ),
                },
              ).catch(() => undefined);
              const retainedResponsePath = await retainBuildReviewRejectedResponse({
                pipelineDir,
                worktreeRoot: this.projectDir,
                lapId,
                rubric: entry.id,
                rubricKind: 'custom',
                detail: failure.detail,
                rejection,
                provider: context.candidate.providerKey,
                model: actualModel,
                structuredResult: invoked.finalStructuredResult ?? null,
                output: invoked.output,
                ...(retainedPrompt === undefined
                  ? {}
                  : { promptPath: retainedPrompt.path, promptSha256: retainedPrompt.sha256 }),
                ...(regionComparison === undefined ? {} : { regionComparison }),
              });
              await this.events?.emit({
                type: 'build_review_rubric_infrastructure_failure',
                rubric: entry.id,
                lapId,
                reason: 'invalid-structured-result',
                cause: 'invalid-structured-result',
                rejection,
                excerpt: failure.detail,
                ...(retainedResponsePath === undefined ? {} : { retainedResponsePath }),
              });
              await emitPolicyFailure('runtime', failure.detail, { ...context.candidate, model: actualModel });
              return { kind: 'failure' as const, result: { success: false, exitCode: 1, output: failure.detail } };
            }
            return settleCustomStructuredRejection(invoked.finalStructuredResult);
          }
          // The admitted reference set is derived by the engine from the frozen
          // baseline/head commits: each claimed region is re-read and re-hashed
          // from pinned blobs before the identity stamper may bind it.
          const frozenBlobs = new BuildReviewScopeSource(this.gitRunner, inputs.sourceSnapshot.headSha);
          const admission = await admitBuildReviewCustomSourceRegions(
            parsed.findings.flatMap((finding) => finding.sourceRegions),
            inputs.sourceSnapshot.sourceChanges ?? [],
            {
              read: (side, path) =>
                frozenBlobs.readAtOptional(
                  side === 'head' ? inputs.sourceSnapshot.headSha : inputs.sourceSnapshot.mergeBase,
                  path,
                ),
            },
          );
          if (admission.kind === 'rejected') {
            return settleCustomStructuredRejection(
              invoked.finalStructuredResult,
              { sourceRegions: admission.admittedSourceRegions },
              admission.detail,
            );
          }
          const sourceRegions = admission.sourceRegions;
          const stamped = stampBuildReviewCustomJudgedResult(
            parsed,
            {
              rubric: entry.id,
              lapId,
              declaration: {
                version: 'v1',
                rubricId: entry.id,
                semanticSkill: entry.skill,
                question: entry.question,
                ...(entry.source === undefined ? {} : { source: entry.source as 'project' | 'global' | 'plugin' }),
                resources: entry.resources,
              },
              policy: { version: 'v1', bundleDigest: bundle.digest },
              candidate: {
                provider: context.candidate.providerKey,
                model: actualModel,
                effort: context.candidate.effort ?? 'default',
              },
              reviewedInput: { version: 'v1', contentDigest: inputs.sourceSnapshot.contentDigest },
            },
            { sourceRegions },
          );
          // The custom descriptor is the production identity boundary too.  Its
          // canonicalizer rehydrates the engine stamp, so an invalid or drifted
          // stamped identity cannot be persisted merely because parsing passed.
          const stampedIdentities = stamped?.findings.map((finding) => entry.contract.identity.canonicalize(finding));
          if (!stamped || !stampedIdentities || stampedIdentities.some((identity) => identity === undefined)) {
            coverageFailure = true;
            failure = {
              reason: 'malformed-artifact',
              detail:
                'Installed build-review policy returned findings that could not be stamped against the frozen input',
            };
            await emitPolicyFailure('runtime', failure.detail, { ...context.candidate, model: actualModel });
            return {
              kind: 'failure' as const,
              result: {
                success: false,
                exitCode: 1,
                output: failure.detail,
              },
            };
          }
          const member: BuildReviewCustomArtifactMember = {
            descriptor: {
              version: 'v1',
              semanticSkill: entry.skill,
              declaration: stamped.declaration,
              installation: {
                source: policy.source,
                ...(policy.plugin === undefined ? {} : { plugin: policy.plugin }),
              },
              effectivePolicy: stamped.policy,
              // No `criteria`: a captured package file is reviewer instruction
              // text (and, for a plugin, sibling skills too), not an adjudication
              // criterion. The adjudicator falls back to the short declared
              // `resources` references; the bundle digest binds every byte.
              reviewedInput: stamped.reviewedInput,
              producer: stamped.candidate,
            },
            result: stamped,
          };
          const writeCache = () =>
            tryWriteBuildReviewCacheEntry(
              this.projectDir,
              {
                version: 2,
                rubric: entry.id,
                contractVersion: entry.contract.output.version as BuildReviewCacheSemanticIdentity['contractVersion'],
                projectionVersion: entry.contract.projection
                  .version as BuildReviewCacheSemanticIdentity['projectionVersion'],
                projectionDigest: inputs.sourceSnapshot.contentDigest,
                policyFingerprint,
                engineIdentity: { engineStamp: candidateEngine.engineStamp, skillDigest: bundle.digest },
                semanticIdentity: actualSemanticIdentity,
                result: member,
              },
              {
                readFile: async (path) => readFile(path, 'utf-8'),
                mkdir: async (path) => {
                  await mkdir(path, { recursive: true });
                },
                writeFile,
                rename,
              },
            );
          // D5.3: a gated lap's verdict becomes reusable only once the whole-lap
          // digest settles unchanged; the gate persists it then.
          const cacheWrite =
            lapGate === undefined
              ? await writeCache()
              : (lapGate.deferCacheWrite(entry.id, writeCache), { ok: true as const });
          if (!cacheWrite.ok) {
            coverageFailure = true;
            failure = {
              reason: 'artifact-write-failed',
              detail: `Installed build-review policy ${entry.skill} could not persist its cache: ${cacheWrite.error instanceof Error ? cacheWrite.error.message : String(cacheWrite.error)}`,
            };
            await emitPolicyFailure('runtime', failure.detail, { ...context.candidate, model: actualModel });
            return { kind: 'failure' as const, result: { success: false, exitCode: 1, output: failure.detail } };
          }
          return {
            kind: 'judged' as const,
            result: {
              ...invoked,
              output: JSON.stringify(member),
            },
          };
        },
      });
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
    await inputs.sourceMaterialization?.settle(entry.id);
    this.callCount++;
    const readOnlyUnavailable = readOnlyReviewUnavailableFailure(result.providerSetupExhaustion);
    if (readOnlyUnavailable) {
      coverageFailure = true;
      failure = {
        reason: 'read-only-review-unavailable',
        detail: readOnlyUnavailable.detail,
      };
      await this.events?.emit({
        type: 'build_review_rubric_infrastructure_failure',
        rubric: entry.id,
        lapId,
        reason: 'read-only-review-unavailable',
        cause: 'read-only-review-unavailable',
        excerpt: failure.detail,
        ...(readOnlyUnavailable.platform === undefined ? {} : { platform: readOnlyUnavailable.platform }),
      });
    }
    const member = result.success
      ? (() => {
          try {
            return parseBuildReviewCustomArtifactMember(JSON.parse(result.output));
          } catch {
            return undefined;
          }
        })()
      : undefined;
    const durableMember = member ?? (coverageFailure ? failedMember(failure.reason, failure.detail) : undefined);
    if (durableMember !== undefined) {
      try {
        const artifactProvenance: BuildReviewBranchProvenance = cacheProvenance ?? { kind: 'fresh' };
        await writeBuildReviewBranchArtifact(
          this.projectDir,
          await withBuildReviewCoverage(
            {
              rubric: entry.id,
              lapId,
              snapshotDigest: inputs.sourceSnapshot.digest,
              result: durableMember.result,
              provenance: artifactProvenance,
              ...(durableMember.descriptor === undefined ? {} : { descriptor: durableMember.descriptor }),
              ...(durableMember.declaration === undefined ? {} : { declaration: durableMember.declaration }),
              ...(cacheProvenance === undefined
                ? {}
                : {
                    reuse: {
                      sourceLapId: cacheProvenance.cachedLapId,
                      sourceSnapshotDigest: cacheProvenance.cachedSnapshotDigest,
                    },
                  }),
              // A failed dispatch never judged this scope. Persisting the
              // pre-dispatch decision here would let a later lap treat failed
              // infrastructure as settled review evidence.
              ...(reviewScope === undefined || durableMember.result.kind === 'infrastructure-failure'
                ? {}
                : { reviewScope }),
            },
            inputs,
            coverageEngine.engineStamp,
            this.featureDesc || basename(this.projectDir),
            child,
          ),
          {
            readFile: async (path) => readFile(path, 'utf-8'),
            mkdir: async (path) => {
              await mkdir(path, { recursive: true });
            },
            writeFile,
            rename,
          },
          child,
        );
      } catch (error) {
        return {
          id: entry.id,
          success: false,
          output: `Installed build-review policy ${entry.skill} could not persist its branch artifact: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    if (!result.success) {
      if (!coverageFailure) return { id: entry.id, success: false, output: result.output ?? failure.detail };
      return {
        id: entry.id,
        success: true,
        output: result.output ?? failure.detail,
        member: failedMember(failure.reason, failure.detail),
      };
    }
    return {
      id: entry.id,
      success: result.success && member !== undefined,
      output:
        member === undefined && result.success
          ? `Installed build-review policy ${entry.skill} produced an invalid durable result`
          : result.output,
      ...(member === undefined ? {} : { member }),
    };
  }

  /** Publish a complete aggregate when custom policies are the only members. */
  private async publishCustomOnlyBuildReview(input: {
    readonly lapId: BuildReviewLapId;
    readonly inputs: BuildReviewFrozenInputs;
    readonly customResults: Readonly<Record<string, BuildReviewCustomArtifactMember>>;
    readonly currentCustomRubrics: readonly string[];
    readonly config: ReturnType<typeof resolveBuildReviewConfig>;
    readonly child?: import('./child-context.js').ChildId;
  }): Promise<StepRunResult> {
    let aggregate = joinBuildReviewRubricOutcomes({
      lapId: input.lapId,
      snapshotDigest: input.inputs.sourceSnapshot.digest,
      results: { testQuality: { kind: 'skipped', rubric: 'testQuality', reason: 'disabled' } },
      customResults: input.customResults,
      currentCustomRubrics: input.currentCustomRubrics,
      blockingLapLimits: await this.lapLimitedBuildReviewRubricsFor(input.config, input.lapId, input.child),
    });
    const reviewCoverage = await this.currentBuildReviewAggregateCoverage(aggregate, input.child);
    if (reviewCoverage !== undefined) aggregate = { ...aggregate, reviewCoverage };
    // An infrastructure-only lap belongs to the mechanical retry lane: below
    // the allowance no aggregate, effective resolution, or verdict may exist,
    // so completion stays absent and no semantic route can observe the lap.
    const lapResults = Object.values(input.customResults).map((member) => member.result);
    const infrastructureFailure = lapResults.find(
      (result): result is Extract<BuildReviewRubricResult, { kind: 'infrastructure-failure' }> =>
        result.kind === 'infrastructure-failure',
    );
    const hasFinding = lapResults.some((result) => result.kind === 'judged' && result.findings.length > 0);
    const readOnlyReviewUnavailable = infrastructureFailure?.reason === 'read-only-review-unavailable';
    if (infrastructureFailure && !hasFinding && !readOnlyReviewUnavailable) {
      const mechanicalFaults = await bumpMechanicalFaultsInLedger(
        this.projectDir,
        'build_review',
        {
          rubric: infrastructureFailure.rubric,
          reason: infrastructureFailure.reason,
          detail: infrastructureFailure.detail,
          lapId: input.lapId,
        },
        input.child,
      );
      if (mechanicalFaults.mechanicalFaults! < MAX_MECHANICAL_FAULTS_BUILD_REVIEW) {
        return {
          success: false,
          output: `build_review mechanical fault in ${infrastructureFailure.rubric} (${infrastructureFailure.reason}): ${infrastructureFailure.detail}`,
          currentLapMechanicalFault: true,
        };
      }
      // Native-schema refusals and rejected structured payloads never become
      // semantic coverage merely because their bounded retry allowance is
      // exhausted.  Match the mixed-rubric settlement: stop dispatching,
      // publish no aggregate, and leave the operator the named recovery.
      if (
        infrastructureFailure.reason === 'invalid-structured-result' ||
        infrastructureFailure.reason === 'native-schema-unsupported' ||
        infrastructureFailure.reason === 'review-input-mutated'
      ) {
        const reason = `build_review mechanical fault allowance exhausted for ${infrastructureFailure.rubric} (${infrastructureFailure.reason}): ${infrastructureFailure.detail}`;
        return { success: false, output: reason, refusal: { kind: 'needs-human', reason } };
      }
    }
    const pipelineDir = this.buildReviewPipelineDir(input.child);
    const aggregatePath = join(pipelineDir, 'build-review.json');
    // adr-2026-08-18 D9: effective state resolves BEFORE publication so a
    // reduced-coverage lap's evidence is stamped into the one aggregate that
    // is persisted; an unrenderable record fails resolution, so no PASS can
    // be published without it.
    const effective = await this.buildReviewEffectiveResolver(this.projectDir, aggregate, {
      emit: (event) => this.events?.emit(event),
      minConfidence: buildReviewConfidenceFloors(input.config),
      minSeverity: buildReviewSeverityThresholds(input.config),
      child: input.child,
      adjudicationEnabled: input.config.adjudication.enabled,
    });
    const stampedAggregate =
      effective.ok && effective.reducedCoverageEvidence !== undefined
        ? { ...aggregate, reducedCoverageEvidence: effective.reducedCoverageEvidence }
        : aggregate;
    try {
      await mkdir(pipelineDir, { recursive: true });
      const temporaryPath = `${aggregatePath}.${randomUUID()}.tmp`;
      await writeFile(temporaryPath, `${JSON.stringify(stampedAggregate, null, 2)}\n`, 'utf-8');
      await rename(temporaryPath, aggregatePath);
    } catch (error) {
      return {
        success: false,
        output: `build_review aggregate publication failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (readOnlyReviewUnavailable) {
      const reason = `build_review ${infrastructureFailure!.reason}: ${infrastructureFailure!.detail}`;
      return {
        success: false,
        output: reason,
        refusal: { kind: 'needs-human', reason },
        buildReviewReadOnlyReviewUnavailable: true,
      };
    }
    // adr-2026-08-29 D4.6: one projection feeds both the visibility event and
    // the durable-history seam below.
    const suppressionEntries = await this.emitBuildReviewOuterVerdict(input.lapId, aggregate, effective, input.config);
    if (!effective.ok) {
      // A failed custom policy has already crossed its authoritative boundary:
      // preserve its typed, candidate-local diagnostic even when the later
      // feature-scoped disposition reader is unavailable.  Otherwise an
      // ambiguous/missing catalog is incorrectly reported as an unrelated
      // disposition-identity fault, violating the terminal loading contract.
      const policyFailure = Object.values(input.customResults).find(
        (member) => member.result.kind === 'infrastructure-failure',
      );
      if (policyFailure?.result.kind === 'infrastructure-failure') {
        return { success: false, output: `${JSON.stringify(aggregate)}\n\n${policyFailure.result.detail}` };
      }
      return { success: false, output: `build_review disposition resolution failed: ${effective.reason}` };
    }
    // Written before the pass/fail fork: a fully suppressed lap is an effective
    // PASS that never reaches the adjudication coordinator (D4.4), and the
    // seam is the same idempotent single writer the mixed path uses.
    const persistedSuppressions = await persistBuildReviewSuppressions({
      projectRoot: this.projectDir,
      feature: effective.feature,
      suppressions: suppressionEntries,
    });
    if (!persistedSuppressions.ok) {
      return {
        success: false,
        output: `build_review suppression history persistence failed: ${persistedSuppressions.reason}`,
      };
    }
    const blockingLapFailure = await this.recordBuildReviewBlockingLap(aggregate, effective.effective, input.child);
    if (blockingLapFailure) return blockingLapFailure;
    if (effective.effective.verdict === 'PASS') await this.stampBuildReviewVerdict(input.child);
    return {
      success: effective.effective.verdict === 'PASS' || hasFinding,
      output: JSON.stringify(aggregate),
      ...(infrastructureFailure === undefined || hasFinding ? {} : { currentLapMechanicalFault: true }),
    };
  }

  /** Emits exactly one validated custom judgement per current-lap member. */
  private async emitBuildReviewCustomMemberResults(
    lapId: BuildReviewLapId,
    customResults: Readonly<Record<string, BuildReviewCustomArtifactMember>>,
  ): Promise<void> {
    for (const member of Object.values(customResults)) {
      if (member.result.kind !== 'judged') continue;
      await this.events?.emit({
        type: 'build_review_rubric_result',
        rubric: member.result.declaration.rubricId,
        lapId,
        verdict: member.result.verdict,
      });
    }
  }

  /** Rubrics that already blocked their limit of other laps (adr-2026-10-19 D8). */
  private async lapLimitedBuildReviewRubricsFor(
    config: ReturnType<typeof resolveBuildReviewConfig>,
    lapId: BuildReviewLapId,
    child: import('./child-context.js').ChildId | undefined,
  ): Promise<BuildReviewBlockingLapLimit[]> {
    return lapLimitedBuildReviewRubrics({
      limits: buildReviewBlockingLapLimits(config),
      laps: await readBuildReviewBlockingLaps(this.projectDir, child),
      lapId,
    });
  }

  /** Counts this lap against every rubric it blocked; an unwritable count fails the step (D9). */
  private async recordBuildReviewBlockingLap(
    aggregate: BuildReviewAggregate,
    effective: BuildReviewEffectiveVerdict,
    child: import('./child-context.js').ChildId | undefined,
  ): Promise<StepRunResult | undefined> {
    const recorded = await recordBuildReviewBlockingLaps(
      this.projectDir,
      child,
      aggregate.lapId,
      blockingBuildReviewRubrics(aggregate, effective),
    );
    return recorded.ok
      ? undefined
      : { success: false, output: `build_review blocking-lap persistence failed: ${recorded.reason}` };
  }

  /** Shares the verdict occurrence and suppression projection across lap shapes. */
  private async emitBuildReviewOuterVerdict(
    lapId: BuildReviewLapId,
    aggregate: BuildReviewAggregate,
    effective: BuildReviewEffectiveResolution,
    config: ReturnType<typeof resolveBuildReviewConfig>,
  ): Promise<ReturnType<typeof projectBuildReviewSuppressionEntries>> {
    // adr-2026-08-29 D4.6: one projection of this lap's sub-floor findings,
    // shared by the visibility event (D4.5) and the durable-history seam.
    const suppressionEntries = effective.ok
      ? projectBuildReviewSuppressionEntries({
          aggregate,
          suppressedFindingIds: effective.effective.suppressedFindingIds ?? [],
          floors: buildReviewConfidenceFloors(config),
        })
      : [];
    const advisoryEntries = effective.ok
      ? projectBuildReviewAdvisoryEntries({
          aggregate,
          advisoryFindingIds: effective.effective.advisoryFindingIds ?? [],
          thresholds: Object.fromEntries(
            Object.entries(buildReviewThresholds(config)).flatMap(([id, threshold]) =>
              threshold?.minSeverity === undefined ? [] : [[id, threshold.minSeverity]],
            ),
          ),
        })
      : [];
    const lapLimits = effective.ok ? lapLimitedFindingsByRubric(aggregate, effective.effective, advisoryEntries) : [];
    await this.events?.emit({
      type: 'build_review_outer_verdict',
      lapId,
      rawVerdict: aggregate.verdict,
      effectiveVerdict: effective.ok ? effective.effective.verdict : 'FAIL',
      ...(suppressionEntries.length > 0
        ? {
            suppressedFindings: suppressionEntries
              .filter((entry): entry is Extract<typeof entry, { kind: 'confidence' }> => entry.kind === 'confidence')
              .map(({ findingId, rubric, confidence, floor }) => ({ findingId, rubric, confidence, floor })),
          }
        : {}),
      ...(advisoryEntries.length > 0
        ? {
            advisoryFindings: advisoryEntries
              .filter((entry): entry is Extract<typeof entry, { kind: 'severity' }> => entry.kind === 'severity')
              .map(({ findingId, rubric, severity, threshold }) => ({ findingId, rubric, severity, threshold })),
          }
        : {}),
      ...(effective.ok && (effective.effective.outOfDeltaFindingIds?.length ?? 0) > 0
        ? { outOfDeltaCount: effective.effective.outOfDeltaFindingIds!.length }
        : {}),
      ...(lapLimits.length > 0 ? { blockingLapLimits: lapLimits } : {}),
    });
    return [...suppressionEntries, ...advisoryEntries];
  }

  private async dispatchBuildReviewRubric(
    branch: BuildReviewDispatchableRubric,
    projection: BuildReviewRubricProjection,
    tier?: ConductState['complexity_tier'],
    executionContext?: ExecutionContext,
    inputs?: BuildReviewFrozenInputs,
    engineIdentity?: BuildReviewCoordinationEngineIdentity,
    customPolicyLap = false,
    readOnlyReviewCapabilityFor?: (provider: string) => Promise<ReadOnlyReviewCapability | undefined>,
    lapGate?: BuildReviewLapGate,
    child?: import('./child-context.js').ChildId,
  ): Promise<unknown> {
    const resolvedSkillName = await resolveSkillName(this.skillNameRoot, branch.skillName);
    const materialized = inputs?.sourceMaterialization?.contextFor(branch.rubric).source;
    const candidateIdentity = (
      candidate: { providerKey: string; model: string; effort?: string },
      effectiveBundleDigest?: string,
    ): BuildReviewCacheSemanticIdentity | undefined => {
      const skillDigest = engineIdentity?.skillDigests[branch.rubric];
      const digest = effectiveBundleDigest ?? (skillDigest?.kind === 'resolved' ? skillDigest.digest : undefined);
      if (!engineIdentity || !digest) return undefined;
      return {
        declarationFingerprint: `sha256:${createHash('sha256')
          .update(
            JSON.stringify({
              rubric: branch.rubric,
              contractVersion: projection.contractVersion,
              projectionVersion: projection.projectionVersion,
            }),
          )
          .digest('hex')}`,
        effectiveBundleDigest: digest,
        contractVersion: projection.contractVersion,
        projectionVersion: projection.projectionVersion,
        semanticInputDigest: projection.digest,
        executionPolicyFingerprint: fingerprintBuildReviewRubricPolicy(branch.policy),
        engineStamp: engineIdentity.engineStamp,
        provider: candidate.providerKey,
        model: candidate.model,
        effort: candidate.effort ?? 'default',
      };
    };
    const label: Record<BuildReviewDispatchableRubric['rubric'], string> = {
      testQuality: 'Test Quality',
      security: 'Security',
      implementationQuality: 'Implementation quality',
    };
    const contractShape = renderRubricContractShape(getBuildReviewRubricDescriptor(branch.rubric).contract);
    const rubricPrompt = [
      `Build Review ${label[branch.rubric]} rubric.`,
      "You are running inside the feature worktree. The closed projection below identifies the implementation diff BY REFERENCE instead of embedding it: changedFiles lists each changed file's path, change kind, and hunk line ranges (oldStart,oldCount -> newStart,newCount) from the graded diff. Read the working-tree files and run git yourself for any content you need — for example `git diff <mergeBase>..HEAD -- <path>` for one file's diff, or `git show <mergeBase>:<path>` for its pre-change form — using the mergeBase and headSha fields of the projection. Judge only the referenced changes; treat the projection as the complete list of what changed.",
      'Return only the provider payload defined by the schema below. The engine stamps the judged envelope identity afterward.',
      ...(branch.rubric === 'testQuality'
        ? [
            'For each testScope.evidence record, re-read its region at the pinned ref instead of the mutable working tree: use `git show <mergeBase>:<path>` for a base-side region or `git show <headSha>:<path>` for a head-side region. The region is the raw bytes from `byteRegion.start` (inclusive) to `byteRegion.end` (exclusive) of that exact output. `byteRegion` is in UTF-8 bytes; `region`, `startLine`, and `endLine` are character positions for identity and orientation only and must not be used as byte offsets. The engine computed `contentHash` from that same immutable commit; do not recompute `contentHash`, and copy it verbatim wherever the schema asks for it. The evidence record for a candidate is the one whose `id` equals its `candidateId`. An unreadable region (its pinned `git show` fails) is not judged; return its fallback candidate as `indeterminate` with a non-empty `missingEvidenceReason`.',
            "Return exactly one scopeResolutions entry per authority candidate. Required fields by status: `resolved` requires `sourceRegion` and `obligationReferences` copied verbatim from that candidate in the authority (a non-empty subset of its obligations, no duplicates) plus a non-blank `associationReason`; `out-of-scope` requires a non-blank `exclusionReason`; `indeterminate` requires a non-blank `missingEvidenceReason`. An entry missing its status's required field is rejected.",
            `Candidate-resolution authority (use only these ids, regions, and obligations):\n${JSON.stringify(buildReviewCandidateScopeResolutionContext(projection))}`,
          ]
        : []),
      `Your final message MUST end with one JSON object matching this schema:\n${contractShape}`,
      renderBuildReviewSeverityDefinitions(),
      JSON.stringify(buildReviewRubricPromptView(projection)),
    ].join('\n\n');
    // Regression visibility for prompt bloat (#projection-size): record the
    // serialized rubric-prompt byte size on the event spine, per dispatch.
    await this.events?.emit({
      type: 'build_review_rubric_prompt',
      rubric: branch.rubric,
      lapId: projection.lapId,
      promptBytes: Buffer.byteLength(rubricPrompt, 'utf8'),
    });
    // Offline eval input (#1612): the frozen prompt is otherwise lost, since
    // only its digest is cached. Best-effort — a failed write never fails review.
    const promptPath = buildReviewRubricPromptPath(this.projectDir, projection.lapId, branch.rubric, child);
    await mkdir(dirname(promptPath), { recursive: true })
      .then(() => writeFile(promptPath, rubricPrompt, 'utf8'))
      .catch(() => undefined);
    let cacheWriteFailureDetail: string | undefined;
    const invokeOnce = async (
      prompt: string,
    ): Promise<{
      success: boolean;
      output?: string;
      finalStructuredResult?: unknown;
      structuredResultFailure?: 'missing' | 'malformed';
      commandUnresolved?: boolean;
      commandUnresolvedName?: string;
      nativeSchemaUnsupported?: true;
      providerSetupExhaustion?: ProviderExecutionResult['providerSetupExhaustion'];
      exitFacts?: ProviderExitFacts;
    }> => {
      const preserveInvocationFailure = (result: {
        success: boolean;
        output?: string;
        finalStructuredResult?: unknown;
        structuredResultFailure?: 'missing' | 'malformed';
        commandUnresolved?: boolean;
        commandUnresolvedName?: string;
        nativeSchemaUnsupported?: true;
        providerSetupExhaustion?: ProviderExecutionResult['providerSetupExhaustion'];
        exitFacts?: ProviderExitFacts;
      }) => ({
        success: result.success,
        ...(typeof result.output === 'string' ? { output: result.output } : {}),
        ...(result.finalStructuredResult === undefined ? {} : { finalStructuredResult: result.finalStructuredResult }),
        ...(result.structuredResultFailure === undefined
          ? {}
          : { structuredResultFailure: result.structuredResultFailure }),
        ...(result.commandUnresolved
          ? {
              commandUnresolved: true,
              ...(result.commandUnresolvedName ? { commandUnresolvedName: result.commandUnresolvedName } : {}),
            }
          : {}),
        ...(result.nativeSchemaUnsupported ? { nativeSchemaUnsupported: true as const } : {}),
        ...(result.providerSetupExhaustion ? { providerSetupExhaustion: result.providerSetupExhaustion } : {}),
        ...(result.exitFacts === undefined ? {} : { exitFacts: result.exitFacts }),
      });
      if (this.providerRuntimes && this.sessionStore) {
        const configuredCandidates = Array.isArray(branch.policy.llm_provider)
          ? branch.policy.llm_provider
          : [branch.policy.llm_provider];
        const schemaCapableCandidates = configuredCandidates.filter(
          (provider) => this.providerRuntimes!.nativeSchemaCapabilityFor(provider)?.nativeOutputSchema === true,
        );
        if (schemaCapableCandidates.length === 0) {
          return {
            success: false,
            nativeSchemaUnsupported: true,
            output: `build_review rubric ${branch.rubric} cannot enforce its native output schema: candidate set [${configuredCandidates.join(', ')}] has no provider declaring nativeSchemaCapability.nativeOutputSchema. Recovery action: select or update one of these providers to declare nativeSchemaCapability.nativeOutputSchema and return InvokeResult.finalStructuredResult.`,
          };
        }
        const safety = this.candidateSafetyFor('build_review');
        const controller = new AbortController();
        const deadlineAt = Date.now() + (branch.policy.timeout_seconds ?? 300) * 1_000;
        const timeout = setTimeout(() => controller.abort(), Math.max(0, deadlineAt - Date.now()));
        let result: ProviderExecutionResult;
        try {
          result = await this.dispatchProviderWithLifecycleSupervision(
            'build_review',
            this.withFeatureDiagnosticLog({
              prompt,
              cwd: materialized?.headPath ?? this.projectDir,
              dangerouslySkipPermissions: true,
              abortSignal: controller.signal,
            }),
            (options, onPreparationRevoked) =>
              executeAuxiliaryProviderCandidates({
                step: 'build_review',
                executionContext,
                memberId: branch.rubric,
                policy: { ...branch.policy, llm_provider: schemaCapableCandidates },
                runtimes: this.providerRuntimes!,
                sessions: this.sessionStore!.beginBranch(`build-review:${branch.rubric}`),
                config: this.config,
                runId: this.runId,
                nextCaptureAttempt: () => this.nextAuxiliaryTranscriptCaptureAttempt('build_review'),
                nativeSchemaScratch: {
                  worktreeRoot: this.projectDir,
                  repository: this.projectDir,
                  featureSlug: this.featureDesc || basename(this.projectDir),
                },
                taskAttribution: this.taskAttribution,
                providerAvailability: this.providerExecutionContext?.providerAvailability,
                tier,
                withCandidateSafety: safety?.wrapper ?? this.withCandidateSafety,
                prepareCandidateSelfHost:
                  this.providerExecutionContext?.prepareCandidateSelfHost ?? this.prepareCandidateSelfHost,
                onPreparationRevoked,
                prepareManagedSessionObservation: this.providerExecutionContext?.prepareManagedSessionObservation,
                onAttempt: this.providerAttempt,
                onAuxiliaryAttemptFailed: this.providerExecutionContext?.onAuxiliaryAttemptFailed,
                onCandidateStart: this.providerCandidateStart,
                warn: this.providerWarn,
                ...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
                deadlineAt,
                options: {
                  ...options,
                  // A rubric result is a provider-native structured payload, never
                  // an operator REPL response. Keep this explicit rather than
                  // inheriting the enclosing conductor mode.
                  interactive: false,
                  nativeSchema: getBuildReviewRubricDescriptor(branch.rubric).contract.output.jsonSchema,
                  ...(customPolicyLap ? { readOnlyReview: true } : {}),
                },
                optionsForCandidate: (providerKey) => ({
                  ...options,
                  nativeSchema: getBuildReviewRubricDescriptor(branch.rubric).contract.output.jsonSchema,
                  ...(customPolicyLap ? { readOnlyReview: true } : {}),
                  prompt: `${renderAuxiliarySkillInvocation(resolvedSkillName, providerKey)}\n\n${prompt}`,
                }),
                ...(customPolicyLap
                  ? {
                      prepareCandidateBaseline: async ({ candidate, prepared }) => {
                        if (lapGate?.hasOpened) return;
                        if (!customPolicyLap) return;
                        if (
                          unavailableReviewCapabilityResult(candidate.providerKey, 'readOnlyReview') !== undefined ||
                          unavailableReviewCapabilityResult(candidate.providerKey, 'reviewPolicyCatalog') !== undefined
                        )
                          return;
                        const capability = await readOnlyReviewCapabilityFor?.(candidate.providerKey);
                        if (capability?.status !== 'available') return;
                        const catalogProvider = requireProviderCapability(
                          candidate.providerKey as BuiltInProviderId,
                          'reviewPolicyCatalog',
                        );
                        const builtinEntry = { id: branch.rubric, kind: 'builtin' as const, policy: branch.policy };
                        const catalog = await this.buildReviewPolicyCatalog!({
                          provider: catalogProvider.id,
                          entry: builtinEntry,
                          skill: resolvedSkillName,
                          ...(prepared === undefined
                            ? {}
                            : {
                                preparedEnv: prepared.env,
                                preparedExecutable: prepared.executable,
                                preparedArgs: prepared.args,
                              }),
                          ...(prepared?.originalCatalogHome === undefined
                            ? {}
                            : { originalCatalogHome: prepared.originalCatalogHome }),
                        });
                        const resolved = resolveInstalledReviewPolicyCatalog({ skill: resolvedSkillName }, catalog);
                        if (resolved.kind === 'failure') return;
                        const bundle = await this.buildReviewPolicyCapture(resolved.policy, {
                          materialParent: join(this.projectDir, BUILD_REVIEW_POLICY_MATERIAL_DIRECTORY),
                        });
                        await lapGate?.registerPolicy(bundle.materialPath, resolved.policy.packageRoot);
                        // No reviewer runs in this baseline home; the executor tears it down next.
                        if (
                          packageLivesInPreparedHome(
                            prepared,
                            catalogProvider.homeVariable,
                            resolved.policy.packageRoot,
                          )
                        ) {
                          await lapGate?.sealPolicyPackage(resolved.policy.packageRoot);
                        }
                      },
                    }
                  : {}),
                preparedCandidateOperation: async (context) => {
                  // Built-in peers participate in a custom-policy lap's exact
                  // read-only contract.  Resolve through the same memoized
                  // admission seam as custom members so a peer cannot select an
                  // unprobed provider independently.
                  if (customPolicyLap) {
                    const missingReadOnlyReview = unavailableReviewCapabilityResult(
                      context.candidate.providerKey,
                      'readOnlyReview',
                    );
                    if (missingReadOnlyReview !== undefined)
                      return { kind: 'failure' as const, result: missingReadOnlyReview };
                    const capability = await readOnlyReviewCapabilityFor?.(context.candidate.providerKey);
                    if (capability?.status !== 'available') {
                      const platform = capability?.platform ?? process.platform;
                      const reason = capability?.reason ?? 'no read-only review capability observation was recorded';
                      const detail = `Provider ${context.candidate.providerKey} read-only review mode is unavailable on ${platform}: ${reason}`;
                      return {
                        kind: 'failure' as const,
                        result: {
                          success: false,
                          exitCode: 1,
                          providerUnavailable: true,
                          providerInvocationSkipped: true,
                          readOnlyReviewUnavailable: true,
                          providerUnavailableReason: detail,
                          output: detail,
                        },
                      };
                    }
                  }
                  // Direct rubric-dispatch callers retain the historic lifecycle:
                  // they have no frozen inputs or run-level engine identity from
                  // which a candidate-bound cache key could be derived.
                  if (!inputs || !engineIdentity) {
                    const dispatched = await dispatchRubricContract({
                      descriptor: getBuildReviewRubricDescriptor(branch.rubric).contract,
                      prepareStructured: (value) =>
                        stampBuildReviewDispatchedCandidate(value, branch.rubric, projection),
                      options: {
                        prompt: `${renderAuxiliarySkillInvocation(resolvedSkillName, context.candidate.providerKey)}\n\n${prompt}`,
                        cwd: materialized?.headPath ?? this.projectDir,
                        dangerouslySkipPermissions: true,
                        reviewDispatch: true,
                        interactive: false,
                      },
                      invoke: (options) => context.invoke(options),
                    });
                    return {
                      kind: 'judged' as const,
                      result:
                        dispatched.kind === 'structured'
                          ? { ...dispatched.invocation, finalStructuredResult: dispatched.parsed }
                          : dispatched.invocation,
                    };
                  }
                  // Built-ins use the same candidate-local installed definition
                  // contract as custom policies. The harness-root digest is only
                  // an approximation of what the prepared provider loaded.
                  const builtinEntry = { id: branch.rubric, kind: 'builtin' as const, policy: branch.policy };
                  const missingPolicyCatalog = unavailableReviewCapabilityResult(
                    context.candidate.providerKey,
                    'reviewPolicyCatalog',
                  );
                  if (missingPolicyCatalog !== undefined)
                    return { kind: 'failure' as const, result: missingPolicyCatalog };
                  const catalogProvider = requireProviderCapability(
                    context.candidate.providerKey as BuiltInProviderId,
                    'reviewPolicyCatalog',
                  );
                  // D6: resolution and capture happen in this actual prepared
                  // candidate; a fallback candidate never reuses another's bytes.
                  let builtinPolicy: InstalledReviewSkill;
                  let builtinBundle: CapturedReviewPolicyBundle;
                  try {
                    const catalog = await this.buildReviewPolicyCatalog!({
                      provider: catalogProvider.id,
                      entry: builtinEntry,
                      skill: resolvedSkillName,
                      ...(context.prepared === undefined ? {} : { preparedEnv: context.prepared.env }),
                      ...(context.prepared === undefined
                        ? {}
                        : { preparedExecutable: context.prepared.executable, preparedArgs: context.prepared.args }),
                      ...(context.prepared?.originalCatalogHome === undefined
                        ? {}
                        : { originalCatalogHome: context.prepared.originalCatalogHome }),
                      ...(context.abortSignal === undefined ? {} : { signal: context.abortSignal }),
                      ...(context.deadlineAt === undefined ? {} : { deadlineAt: context.deadlineAt }),
                    });
                    const resolved = resolveInstalledReviewPolicyCatalog({ skill: resolvedSkillName }, catalog);
                    if (resolved.kind === 'failure')
                      throw new Error(`installed ${resolvedSkillName} policy is unavailable: ${resolved.failure.code}`);
                    builtinPolicy = resolved.policy;
                    builtinBundle = await this.buildReviewPolicyCapture(builtinPolicy, {
                      materialParent: join(this.projectDir, BUILD_REVIEW_POLICY_MATERIAL_DIRECTORY),
                    });
                    await lapGate?.registerPolicy(builtinBundle.materialPath, builtinPolicy.packageRoot);
                    const sealingGate = lapGate;
                    if (
                      sealingGate !== undefined &&
                      packageLivesInPreparedHome(
                        context.prepared,
                        catalogProvider.homeVariable,
                        builtinPolicy.packageRoot,
                      )
                    ) {
                      const sealedRoot = builtinPolicy.packageRoot;
                      context.onTeardown(() => sealingGate.sealPolicyPackage(sealedRoot));
                    }
                  } catch (error) {
                    return {
                      kind: 'failure' as const,
                      result: {
                        success: false,
                        exitCode: 1,
                        output: `build_review candidate policy load failed: ${error instanceof Error ? error.message : String(error)}`,
                      },
                    };
                  }
                  let cacheHit = false;
                  // D5.3: a gated peer starts only after every member's baseline.
                  await lapGate?.waitForBaseline(branch.rubric);
                  const dispatchWithinLap = <T,>(run: () => Promise<T>): Promise<T> =>
                    lapGate === undefined ? run() : lapGate.withReviewerSlot(run);
                  const dispatched = await dispatchWithinLap(() =>
                    dispatchRubricContract({
                      descriptor: getBuildReviewRubricDescriptor(branch.rubric).contract,
                      prepareStructured: (value) =>
                        stampBuildReviewDispatchedCandidate(value, branch.rubric, projection),
                      options: {
                        cwd: materialized?.headPath ?? this.projectDir,
                        // Built-in peers of a custom-policy lap inspect the same frozen
                        // baseline/head input the custom reviewers are bound to.
                        prompt: `${builtinBundle.manifest
                          .filter((file) => isUtf8(file.bytes))
                          .map((file) => file.bytes.toString('utf8'))
                          .join('\n\n')}\n\n${rubricPrompt}${
                          materialized === undefined
                            ? ''
                            : `\n\n${renderBuildReviewFrozenInputScope({
                                contentDigest: inputs.sourceSnapshot.contentDigest,
                                mergeBase: inputs.sourceSnapshot.mergeBase,
                                headSha: inputs.sourceSnapshot.headSha,
                                changes: inputs.sourceSnapshot.sourceChanges ?? [],
                                reviewScope: projection.reviewScope,
                                view: materialized,
                              })}`
                        }`,
                        ...(customPolicyLap ? { readOnlyReview: true } : {}),
                        reviewDispatch: true,
                        interactive: false,
                      },
                      invoke: (options) =>
                        context.invoke(options, async (rung, invoke) => {
                          const semanticIdentity = candidateIdentity(rung, builtinBundle.digest);
                          if (!semanticIdentity)
                            return {
                              success: false,
                              exitCode: 1,
                              output: 'build_review candidate cache identity is unavailable',
                            };
                          const cached = await readBuildReviewCacheEntry(
                            this.projectDir,
                            branch.rubric,
                            {
                              readFile: async (path) => readFile(path, 'utf-8'),
                              readdir,
                              mkdir: async (path) => {
                                await mkdir(path, { recursive: true });
                              },
                              writeFile,
                              rename,
                            },
                            semanticIdentity,
                          );
                          const cache = classifyBuildReviewCacheLookup(cached, {
                            rubric: branch.rubric,
                            contractVersion: projection.contractVersion,
                            projectionVersion: projection.projectionVersion,
                            projectionDigest: projection.digest,
                            policyFingerprint: fingerprintBuildReviewRubricPolicy(branch.policy),
                            engineIdentity: {
                              engineStamp: engineIdentity.engineStamp,
                              skillDigest: builtinBundle.digest,
                            },
                            semanticIdentity,
                            lapId: projection.lapId,
                            snapshotDigest: projection.snapshotDigest,
                          });
                          await emitBuildReviewCacheDiscard(
                            async (event) => {
                              await this.events?.emit(event);
                            },
                            cache,
                            branch.rubric,
                            projection.lapId,
                            engineIdentity.engineStamp,
                          );
                          if (
                            cache.kind === 'hit' &&
                            validateBuildReviewDispatchedResult(cache.hit.result, branch.rubric, projection)
                          ) {
                            cacheHit = true;
                            await this.events?.emit({
                              type: 'build_review_cache_hit',
                              rubric: branch.rubric,
                              lapId: projection.lapId,
                            });
                            return cachedRubricInvocation(cache.hit.result);
                          }
                          return invoke();
                        }),
                    }),
                  );
                  const invoked = dispatched.invocation;
                  if (cacheHit) {
                    await inputs?.sourceMaterialization?.settle(branch.rubric);
                    return { kind: 'hit' as const, result: invoked };
                  }
                  if (!invoked.success && dispatched.kind !== 'root-rejection') {
                    await inputs?.sourceMaterialization?.settle(branch.rubric);
                    return { kind: 'judged' as const, result: invoked };
                  }
                  const candidate = dispatched.kind === 'structured' ? dispatched.parsed : undefined;
                  const judged =
                    candidate === undefined
                      ? undefined
                      : validateBuildReviewDispatchedResult(candidate, branch.rubric, projection);
                  if (judged) {
                    const semanticIdentity = candidateIdentity(
                      { ...context.candidate, model: context.invokedModel() ?? context.candidate.model },
                      builtinBundle.digest,
                    );
                    if (!semanticIdentity)
                      return {
                        kind: 'failure' as const,
                        result: {
                          success: false,
                          exitCode: 1,
                          output: 'build_review candidate cache identity is unavailable',
                        },
                      };
                    const writeCache = () =>
                      tryWriteBuildReviewCacheEntry(
                        this.projectDir,
                        {
                          version: 2,
                          rubric: branch.rubric,
                          contractVersion: projection.contractVersion,
                          projectionVersion: projection.projectionVersion,
                          projectionDigest: projection.digest,
                          policyFingerprint: fingerprintBuildReviewRubricPolicy(branch.policy),
                          engineIdentity: {
                            engineStamp: engineIdentity.engineStamp,
                            skillDigest: builtinBundle.digest,
                          },
                          semanticIdentity,
                          result: judged,
                        },
                        {
                          readFile: async (path) => readFile(path, 'utf-8'),
                          readdir,
                          mkdir: async (path) => {
                            await mkdir(path, { recursive: true });
                          },
                          writeFile,
                          rename,
                        },
                      );
                    // D5.3: withheld until the whole-lap digest settles unchanged.
                    const cacheWrite =
                      lapGate === undefined
                        ? await writeCache()
                        : (lapGate.deferCacheWrite(branch.rubric, writeCache), { ok: true as const });
                    if (!cacheWrite.ok) {
                      cacheWriteFailureDetail =
                        cacheWrite.error instanceof Error ? cacheWrite.error.message : String(cacheWrite.error);
                      await inputs?.sourceMaterialization?.settle(branch.rubric);
                      return {
                        kind: 'failure' as const,
                        result: {
                          success: false,
                          exitCode: 1,
                          output: `build_review ${branch.rubric} cache-write-failed: ${cacheWriteFailureDetail}`,
                        },
                      };
                    }
                  }
                  await inputs?.sourceMaterialization?.settle(branch.rubric);
                  if (judged)
                    return {
                      kind: 'judged' as const,
                      result: { ...invoked, output: JSON.stringify(judged), finalStructuredResult: judged },
                    };
                  // A parser rejection is diagnosed on the same stamped value the
                  // parser judged (D6): the raw provider payload carries no
                  // engine-owned envelope fields, so diagnosing it would falsely
                  // report `kind`, `rubric`, `lapId`, `contractVersion`, and
                  // `snapshotDigest` as absent.
                  return {
                    kind: 'judged' as const,
                    result:
                      dispatched.kind === 'structured'
                        ? { ...invoked, finalStructuredResult: dispatched.prepared }
                        : invoked,
                  };
                },
              }),
            undefined,
            executionContext,
          );
        } finally {
          clearTimeout(timeout);
          controller.abort();
        }
        const verified = safety?.verify(result) ?? result;
        this.callCount++;
        return preserveInvocationFailure(verified);
      }
      const dispatched = await dispatchRubricContract({
        descriptor: getBuildReviewRubricDescriptor(branch.rubric).contract,
        prepareStructured: (value) => stampBuildReviewDispatchedCandidate(value, branch.rubric, projection),
        options: {
          prompt: `${renderAuxiliarySkillInvocation(resolvedSkillName, this.providerKey)}\n\n${prompt}`,
          dangerouslySkipPermissions: true,
          cwd: this.projectDir,
          reviewDispatch: true,
          interactive: false,
        },
        invoke: (options) =>
          this.provider.invoke({
            ...options,
            sessionId: randomUUID(),
            resume: false,
            model: branch.policy.model,
            effort: branch.policy.effort,
          }),
      });
      this.callCount++;
      // On rejection the stamped `prepared` value is carried forward so the
      // outer diagnosis names the payload defect, not absent envelope fields (D6).
      return preserveInvocationFailure(
        dispatched.kind === 'structured'
          ? { ...dispatched.invocation, finalStructuredResult: dispatched.parsed ?? dispatched.prepared }
          : dispatched.invocation,
      );
    };

    const initial = await invokeOnce(rubricPrompt);
    if (cacheWriteFailureDetail !== undefined) {
      return { kind: 'cache-write-failed', detail: cacheWriteFailureDetail };
    }
    if (initial.providerSetupExhaustion) {
      const readOnlyUnavailable = customPolicyLap
        ? readOnlyReviewUnavailableFailure(initial.providerSetupExhaustion)
        : undefined;
      if (readOnlyUnavailable) {
        await this.events?.emit({
          type: 'build_review_rubric_infrastructure_failure',
          rubric: branch.rubric,
          lapId: projection.lapId,
          reason: 'read-only-review-unavailable',
          cause: 'read-only-review-unavailable',
          excerpt: readOnlyUnavailable.detail,
          ...(readOnlyUnavailable.platform === undefined ? {} : { platform: readOnlyUnavailable.platform }),
        });
        return makeBuildReviewDispatchFailure(readOnlyUnavailable.detail, initial.providerSetupExhaustion, {
          cause: 'read-only-review-unavailable',
        });
      }
      return makeBuildReviewDispatchFailure(
        `All configured providers were unavailable during setup: ${initial.providerSetupExhaustion.candidates
          .map(
            ({ provider, reason, recoveryAction }) =>
              `${provider}: ${redactSafetyText(reason)} Recovery: ${redactSafetyText(recoveryAction)}`,
          )
          .join('; ')}`,
        initial.providerSetupExhaustion,
      );
    }
    if (initial.commandUnresolved) {
      return makeBuildReviewDispatchFailure(
        renderBuildReviewUnresolvedSkillRemedy(resolvedSkillName, initial.commandUnresolvedName ?? ''),
      );
    }
    if (initial.nativeSchemaUnsupported) {
      return makeBuildReviewDispatchFailure(
        initial.output ?? `build_review rubric ${branch.rubric} native output schema is unsupported`,
        undefined,
        { cause: 'native-schema-unsupported' },
      );
    }
    if (initial.structuredResultFailure !== undefined) {
      const rejection = diagnoseBuildReviewJudgedResultRejection(initial.finalStructuredResult, branch.rubric, {
        lapId: projection.lapId,
        snapshotDigest: projection.snapshotDigest,
      });
      const detail = 'root: a structured result is required';
      const retainedResponsePath = await retainBuildReviewRejectedResponse({
        pipelineDir: this.buildReviewPipelineDir(child),
        worktreeRoot: this.projectDir,
        lapId: projection.lapId,
        rubric: branch.rubric,
        rubricKind: 'builtin',
        detail: `invalid-structured-result: ${detail}`,
        rejection,
        structuredResult: initial.finalStructuredResult ?? null,
        output: initial.output,
      });
      return makeBuildReviewDispatchFailure(detail, undefined, {
        cause: 'invalid-structured-result',
        rejection,
        ...(retainedResponsePath === undefined ? {} : { retainedResponsePath }),
      });
    }
    if (!initial.success && initial.output?.startsWith(`${CODEX_DISPLAY_NAME} native schema scratch home failed:`)) {
      return makeBuildReviewDispatchFailure(
        initial.output ?? 'build_review provider invocation failed without a diagnostic',
      );
    }
    if (!initial.success) {
      const detail =
        'build_review grader invocation ended without a result.' +
        (initial.exitFacts === undefined ? '' : ` ${formatProviderExitFacts(this.providerKey, initial.exitFacts)}`);
      return makeBuildReviewDispatchFailure(detail, undefined, { cause: 'invalid-provider-result' });
    }
    if (
      initial.finalStructuredResult === undefined ||
      initial.finalStructuredResult === null ||
      typeof initial.finalStructuredResult !== 'object' ||
      Array.isArray(initial.finalStructuredResult)
    ) {
      const rejection = diagnoseBuildReviewJudgedResultRejection(initial.finalStructuredResult, branch.rubric, {
        lapId: projection.lapId,
        snapshotDigest: projection.snapshotDigest,
      });
      const detail = 'root: a structured result is required';
      const retainedResponsePath = await retainBuildReviewRejectedResponse({
        pipelineDir: this.buildReviewPipelineDir(child),
        worktreeRoot: this.projectDir,
        lapId: projection.lapId,
        rubric: branch.rubric,
        rubricKind: 'builtin',
        detail: `invalid-structured-result: ${detail}`,
        rejection,
        structuredResult: initial.finalStructuredResult ?? null,
        output: initial.output,
      });
      return makeBuildReviewDispatchFailure(detail, undefined, {
        cause: 'invalid-structured-result',
        rejection,
        ...(retainedResponsePath === undefined ? {} : { retainedResponsePath }),
      });
    }
    const initialResult = validateBuildReviewDispatchedResult(initial.finalStructuredResult, branch.rubric, projection);
    if (initialResult) return initialResult;
    const rejection = diagnoseBuildReviewJudgedResultRejection(
      initial.finalStructuredResult,
      branch.rubric,
      { lapId: projection.lapId, snapshotDigest: projection.snapshotDigest },
      buildReviewFindingReferenceContext(projection),
      buildReviewCandidateScopeResolutionContext(projection),
    );
    const detail = renderBuildReviewJudgedResultRejection(rejection);
    const retainedResponsePath = await retainBuildReviewRejectedResponse({
      pipelineDir: this.buildReviewPipelineDir(child),
      worktreeRoot: this.projectDir,
      lapId: projection.lapId,
      rubric: branch.rubric,
      rubricKind: 'builtin',
      detail: `invalid-structured-result: ${detail}`,
      rejection,
      structuredResult: initial.finalStructuredResult ?? null,
      output: initial.output,
    });
    return makeBuildReviewDispatchFailure(detail, undefined, {
      cause: 'invalid-structured-result',
      rejection,
      ...(retainedResponsePath === undefined ? {} : { retainedResponsePath }),
    });
  }

  private async runTautologyPreflight(inputs: BuildReviewFrozenInputs) {
    const paths = [...inputs.diff.matchAll(/^diff --git a\/(.+) b\/(.+)$/gm)].map((match) => match[2]!);
    const classified = classifyTautologyPaths(
      paths,
      inputs.sourceSnapshot.testQuality?.counterfactualFileSelectors ?? [],
    );
    // There is no empty selector fallback: a rubric still receives an
    // explicit, engine-authored exception projection and decides whether the
    // absence of changed tests is a concern.
    if (classified.tests.length === 0) {
      return {
        classification: 'approved-exception' as const,
        exception: 'empty-test-set' as const,
        cacheable: true as const,
        cacheProvenance: 'miss' as const,
        changedPaths: paths,
        changedTestSelectors: [],
        revertedProductionManifest: [],
        sourceIdentities: { mergeBase: inputs.sourceSnapshot.mergeBase, headSha: inputs.sourceSnapshot.headSha },
      };
    }
    const controller = new AbortController();
    const timeoutMs = (this.config?.test_suite?.timeout_seconds ?? 300) * 1_000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const removalMaintenanceSelectors = deriveRemovalMaintenanceSelectors(
        inputs.diff,
        classified.tests,
        inputs.sourceSnapshot.removalContext,
      );
      const counterfactualFileSelectors =
        inputs.sourceSnapshot.testQuality?.counterfactualFileSelectors ?? classified.tests;
      return await materializeTautologyPreflight({
        scopedWorkingDirectory: this.projectDir,
        mergeBase: inputs.sourceSnapshot.mergeBase,
        headSha: inputs.sourceSnapshot.headSha,
        diff: inputs.diff,
        scopedCommand: this.config?.test_suite?.scoped_command ?? null,
        counterfactualFileSelectors,
        currentGreenProofIdentity: `${inputs.testSuiteProof.provenanceHeadSha}:${inputs.testSuiteProof.fingerprint}`,
        ...(removalMaintenanceSelectors.length > 0
          ? { approvedException: 'removal-maintenance' as const, removalMaintenanceSelectors }
          : {}),
        createCheckout: async (path, headSha) => {
          const result = await this.mutateWorktree(() =>
            this.gitRunner(['worktree', 'add', '--detach', path, headSha]),
          );
          if (result.exitCode !== 0) throw new Error(result.stderr);
        },
        prepareDependencies: async (path) => {
          // A detached worktree contains tracked files only.  The source
          // worktree's dependency installation is deliberately ignored by git,
          // so expose it by reference rather than copying or tracking it.
          try {
            const sourceDependencies = join(this.projectDir, 'src', 'conductor', 'node_modules');
            const detachedDependencies = join(path, 'src', 'conductor', 'node_modules');
            await access(sourceDependencies);
            await mkdir(join(path, 'src', 'conductor'), { recursive: true });
            await Promise.all([
              symlink(sourceDependencies, detachedDependencies, 'dir'),
              symlink(sourceDependencies, join(path, 'node_modules'), 'dir'),
            ]);
          } catch (error: unknown) {
            // Missing dependencies remain the scoped command's ordinary
            // launch/runtime concern.  Do not make projects without a local
            // node_modules directory fail materialization merely for this aid.
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        },
        readMergeBaseFile: async (path) => {
          const result = await this.gitRunner(['show', `${inputs.sourceSnapshot.mergeBase}:${path}`]);
          return result.exitCode === 0 ? result.stdout : undefined;
        },
        writeFile,
        removeFile: async (path) => {
          await rm(path, { force: true });
        },
        runScoped: async (cwd, selectors, signal) => this.runScopedTautologyCommand(cwd, selectors, signal),
        removeCheckout: async (path) => {
          await this.mutateWorktree(() => this.gitRunner(['worktree', 'remove', '--force', path]));
        },
        abortSignal: controller.signal,
        readCache: async (key) => this.tautologyPreflightCache.get(key),
        writeCache: async (key, evidence) => {
          if (this.tautologyPreflightCache.size >= 32)
            this.tautologyPreflightCache.delete(this.tautologyPreflightCache.keys().next().value!);
          this.tautologyPreflightCache.set(key, evidence);
        },
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private async runScopedTautologyCommand(
    cwd: string,
    selectors: readonly string[],
    signal: AbortSignal,
  ): Promise<TautologyScopedRunResult> {
    return runBuildReviewScopedCommand({
      template: this.config?.test_suite?.scoped_command,
      selectors,
      cwd,
      signal,
      launcher: this.buildReviewScopedLauncher,
    });
  }

  private async runBuildReview(
    tier?: ConductState['complexity_tier'],
    executionContext?: ExecutionContext,
    readOnlyReviewCapabilities?: Readonly<Record<string, ReadOnlyReviewCapability>>,
  ): Promise<StepRunResult> {
    // Resolve the plan for THIS feature — never the unscoped `.docs/plans/*.md`
    // sort()[last] guess (#407): with several features in flight the shared plans
    // directory holds many files, and picking the alphabetically-last one graded
    // the diff against an entirely unrelated feature's plan, so build_review FAILed
    // on a spurious scope/completeness mismatch while the build step (which uses
    // resolveFeaturePlanPath) built the correct feature. Mirror the build step:
    // prefer the caller's override, else the slug-scoped resolver, which fails
    // closed on ambiguity rather than grading someone else's plan.
    const buildReviewConfig = resolveBuildReviewConfig(this.config, this.modelPolicy, {
      modelCliOverride: this.modelOverride,
      effortCliOverride: this.effortOverride,
    });
    let planPath = this.planPathOverride;
    if (!planPath) {
      const selection = await selectFeaturePlan(this.projectDir, this.featureDesc || undefined);
      if (selection.kind === 'unresolvable') {
        const feature = this.featureDesc || '(no feature description)';
        const candidates = selection.candidates.map((candidate) => basename(candidate, '.md')).join(', ');
        return {
          success: false,
          refusal: {
            kind: 'needs-human',
            reason: `build_review cannot resolve a plan for feature "${feature}" among candidates: ${candidates}`,
          },
        };
      }
      if (selection.kind === 'resolved') planPath = selection.path;
    }
    if (!planPath) {
      return this.publishBuildReviewPass(
        buildReviewConfig.rubrics.testQuality.enabled ? 'test_quality_empty_scope' : 'build_review_no_rubrics',
      );
    }

    let containmentReport: ContainmentFloorReport | undefined;
    let activeChild: import('./child-context.js').ChildId | undefined;
    let activeChildIsLeaf = true;
    let activeSuiteChild: import('./full-suite-verifier.js').FullSuiteActiveChild | undefined;
    let operatorWorkOrder: string | undefined;
    let inputs;
    try {
      let activeChildBase = this.buildReviewInputOptions?.childBase;
      if (activeChildBase === undefined && this.featureDesc !== '') {
        const cursor = await resolveActiveChild(this.projectDir, this.featureDesc, { git: this.gitRunner });
        const execution = resolveBuildReviewExecutionChild(cursor, this.featureDesc);
        if (execution !== undefined) {
          activeChildBase = execution.childBase;
          activeChildIsLeaf = execution.isLeaf;
          activeSuiteChild = { child: execution.childBase.child, isLeaf: execution.isLeaf };
        }
        const routed = resolveExecutionChild(cursor, this.featureDesc);
        if (routed.source === 'routed-host' && routed.roundId !== undefined) {
          const record = await readRouteRecord(this.projectDir, this.featureDesc, routed.roundId, {
            git: this.gitRunner,
          });
          if (record.kind === 'record' && record.record.kind === 'operator') {
            operatorWorkOrder = record.record.allocation[routed.target.child]?.retryHint;
          }
        }
      }
      activeChild = activeChildBase?.child;
      if (activeSuiteChild === undefined && activeChildBase !== undefined) {
        // An injected child base is a focused test/embedding seam. Its leaf
        // status is unknown, but its evidence must still remain child-local.
        activeSuiteChild = { child: activeChildBase.child, isLeaf: true };
      }
      inputs = {
        ...(await assembleBuildReviewInputs(this.gitRunner, planPath, {
          ...this.buildReviewInputOptions,
          ...(activeChildBase === undefined ? {} : { childBase: activeChildBase }),
          ...(activeChildBase === undefined
            ? {}
            : { securityScope: activeChildIsLeaf ? ('leaf' as const) : ('non-leaf' as const) }),
          ...(activeSuiteChild === undefined ? {} : { activeChild: activeSuiteChild }),
          ...(operatorWorkOrder === undefined ? {} : { operatorWorkOrder }),
          // The input assembler decides participation after it freezes the
          // whole-feature diff, before any custom source-view work begins.
          ...(this.usesInjectedBuildReviewGit && this.buildReviewInputOptions?.materialization === undefined
            ? {}
            : { catalog: buildReviewConfig.catalog }),
          materialization: this.buildReviewInputOptions?.materialization ?? { projectRoot: this.projectDir },
        })),
      };
    } catch (err) {
      return {
        success: false,
        output: `build_review input assembly failed: ${err instanceof Error ? err.message : String(err)}`,
        ...(err instanceof TestSuiteProofError ? { unretryableInputs: { retryAfterStep: 'test_suite' as const } } : {}),
      };
    }

    // Task 4: base-freshness telemetry. Guarded so a malformed/missing field
    // on `inputs` can never throw and never block/fail the build_review
    // step — this is pure fire-and-forget telemetry the conductor turns into
    // a `build_review_base` event after this runner returns.
    let baseFreshness: StepRunResult['baseFreshness'];
    let repairProvenance: StepRunResult['repairProvenance'];
    try {
      baseFreshness = {
        mergeBase: inputs.mergeBase,
        trackingRefSha: inputs.trackingRefSha,
        remoteHeadSha: inputs.remoteHeadSha,
        fresh: inputs.fresh,
        ...(inputs.patchEquivalentExclusion === undefined
          ? {}
          : {
              filteredCommits: inputs.patchEquivalentExclusion.filteredCommits,
              excludedPaths: inputs.patchEquivalentExclusion.excludedPaths,
            }),
      };
      // Task 24: grading provenance rides the same fire-and-forget telemetry
      // path — the conductor emits `build_review_repair_context` from it.
      repairProvenance = inputs.repairProvenance;
    } catch {
      baseFreshness = undefined;
      repairProvenance = undefined;
    }
    const withBaseFreshness = (r: StepRunResult): StepRunResult => {
      const withFreshness = baseFreshness ? { ...r, baseFreshness } : r;
      return repairProvenance ? { ...withFreshness, repairProvenance } : withFreshness;
    };
    // Input assembly is the one owner of path-trigger participation.  Every
    // downstream consumer, including the injectable coordinator seam, sees
    // only this effective catalog.
    const effectiveBuildReviewConfig =
      inputs.participation === undefined
        ? buildReviewConfig
        : { ...buildReviewConfig, catalog: inputs.participation.participating };
    const participationLapId = parseBuildReviewLapId(`lap-${inputs.sourceSnapshot.headSha}`);
    if (participationLapId !== undefined) {
      for (const rubric of inputs.participation?.withheld ?? []) {
        await this.events?.emit({
          type: 'build_review_rubric_skipped',
          rubric,
          lapId: participationLapId,
          reason: 'paths-unmatched',
        });
      }
    }

    // Containment telemetry is non-blocking: it never changes `success` or
    // triggers a kickback. Guard it so an observability failure cannot fail
    // build_review.
    let containmentAdvisoryLines: string[] = [];
    if (buildReviewConfig.scopeContainmentEnforced) {
      try {
        // Fall back to the relative `.pipeline` dir when this.pipelineDir is
        // unset (mirrors the finish-record fallback above): the daemon always
        // passes the worktree's absolute pipelineDir, but callers that don't
        // (e.g. direct/test invocation) still get a usable artifact path.
        const effectivePipelineDir = this.pipelineDir ?? join(this.projectDir, '.pipeline');
        if (this.pipelineDir) {
          await this.ensurePipelineDir();
        } else {
          await mkdir(effectivePipelineDir, { recursive: true });
        }
        containmentReport ??= await runContainmentFloor({
          projectRoot: this.projectDir,
          planPath,
          scopeContainmentEnforced: buildReviewConfig.scopeContainmentEnforced,
        });
        await writeFile(
          join(effectivePipelineDir, 'containment-floor.json'),
          JSON.stringify(containmentReport, null, 2),
          'utf-8',
        );
        containmentAdvisoryLines = renderContainmentFloorReport(containmentReport);
        if (containmentAdvisoryLines.length > 0) {
          for (const line of containmentAdvisoryLines) {
            this.log(`WARNING: ${line}`);
          }
        }
      } catch {
        // Fail-soft: telemetry must never fail the build_review step.
      }
    }

    // A declared replication is mechanically verified at the build_review
    // gate. Unlike the advisory floors above, a mismatch is a blocking gate
    // result and is never used to derive RED evidence.
    const planSource = await resolvePlanPatternSource(
      relative(this.projectDir, planPath).replaceAll('\\', '/'),
      await readFile(planPath, 'utf-8'),
      async (path) => {
        try {
          await access(join(this.projectDir, path));
          return true;
        } catch {
          return false;
        }
      },
    );
    if (planSource.kind === 'malformed') {
      return withBaseFreshness({
        success: false,
        output: planSource.message,
      });
    }
    if (planSource.kind === 'resolved') {
      const targetPath = planSource.renameMap.reduce(
        (path, pair) => path.replaceAll(pair.source, pair.target),
        planSource.sourcePath,
      );
      const equivalence = await runCopyEquivalence(planSource, targetPath, async (path) =>
        readFile(join(this.projectDir, path), 'utf-8'),
      );
      if (!equivalence.success) return withBaseFreshness(equivalence);
    }

    // The deterministic floor and declared-copy checks deliberately precede
    // this dispatch: they are gate-owned preconditions, and must remain
    // observable even when configuration activates the rubric fan-out.
    // An explicit whole-gate opt-out is the only route that avoids the
    // coordinator. The resolved config defaults an absent raw block to
    // enabled, so raw config shape can never select the retired scalar grader.
    if (!buildReviewConfig.enabled) {
      return withBaseFreshness({ success: true, output: 'build_review disabled' });
    }

    if (buildReviewConfig.rubrics.testQuality.enabled && inputs.malformedCoversMarkers.length > 0) {
      const output = [
        'build_review: changed test Covers marker matches no reference grammar',
        ...inputs.malformedCoversMarkers.map((marker) => `${marker.path}:${marker.line} token \`${marker.token}\``),
        'Accepted forms: task:<id>, S<story>.<n>, FR-<n>.',
      ].join('\n');
      return withBaseFreshness({
        success: false,
        output,
        buildReviewMalformedCovers: inputs.malformedCoversMarkers,
      });
    }

    // The lifecycle still exposes one public build_review step. Its
    // coordinator owns the bounded auxiliary fan-out and receives the one
    // frozen snapshot. The injectable coordinator remains a narrow test seam.
    const withContainmentAdvisory = (result: StepRunResult): StepRunResult => ({
      ...result,
      ...(typeof result.output === 'string' && containmentAdvisoryLines.length > 0
        ? { output: composeContainmentAdvisoryOutput(result.output, containmentAdvisoryLines, result.success) }
        : {}),
    });
    if (this.buildReviewCoordinator) {
      return withBaseFreshness(
        withContainmentAdvisory(await this.buildReviewCoordinator(inputs, effectiveBuildReviewConfig)),
      );
    }

    return withBaseFreshness(
      withContainmentAdvisory(
        await this.runRubricBuildReview(
          inputs,
          effectiveBuildReviewConfig,
          tier,
          planPath,
          executionContext,
          readOnlyReviewCapabilities,
          activeChild,
        ),
      ),
    );
  }

  private async publishBuildReviewPass(
    reason: 'build_review_no_rubrics' | 'test_quality_empty_scope',
    child?: import('./child-context.js').ChildId,
  ): Promise<StepRunResult> {
    const verdict = {
      verdict: 'PASS' as const,
      reason,
      rubric: { testQuality: false },
    };
    const effectivePipelineDir = this.buildReviewPipelineDir(child);
    const verdictPath = join(effectivePipelineDir, 'build-review.json');
    try {
      await mkdir(effectivePipelineDir, { recursive: true });
      const temporaryPath = `${verdictPath}.${randomUUID()}.tmp`;
      await writeFile(temporaryPath, `${JSON.stringify(verdict, null, 2)}\n`, 'utf-8');
      await rename(temporaryPath, verdictPath);
    } catch (error) {
      return {
        success: false,
        output: `build_review empty-set PASS publication failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    await this.stampBuildReviewVerdict(child);
    return { success: true, output: JSON.stringify(verdict) };
  }

  /**
   * The aggregate is the replay reader's artifact, while individual rubric
   * records are the writers.  Assemble a single authority only when every
   * current, successful rubric wrote valid typed coverage.  In particular do
   * not turn a partially persisted PASS into reusable evidence.
   */
  private async currentBuildReviewAggregateCoverage(
    aggregate: BuildReviewAggregate,
    child?: import('./child-context.js').ChildId,
  ): Promise<ReviewCoverage | undefined> {
    if (aggregate.verdict !== 'PASS') return undefined;
    const rubricIds = [
      ...Object.values(aggregate.results)
        .filter((result) => result.kind === 'judged' && result.verdict === 'PASS')
        .map((result) => result.rubric),
      ...Object.entries(aggregate.customResults ?? {})
        .filter(([, member]) => member.result.kind === 'judged' && member.result.verdict === 'PASS')
        .map(([rubric]) => rubric),
    ];
    if (rubricIds.length === 0) return undefined;
    const artifacts = await Promise.all(
      rubricIds.map((rubric) =>
        readBuildReviewBranchArtifact(
          this.projectDir,
          rubric,
          aggregate.lapId,
          aggregate.snapshotDigest,
          {
            readFile: async (path) => readFile(path, 'utf-8'),
            mkdir: async (path) => {
              await mkdir(path, { recursive: true });
            },
            writeFile,
            rename,
          },
          child,
        ),
      ),
    );
    if (artifacts.some((artifact) => artifact?.reviewCoverage === undefined)) return undefined;
    const coverage = artifacts.map((artifact) => artifact!.reviewCoverage!);
    const first = coverage[0]!;
    if (
      coverage.some(
        (entry) =>
          entry.gate !== 'build_review' ||
          entry.scope.feature !== first.scope.feature ||
          entry.scope.child !== first.scope.child ||
          entry.base !== first.base ||
          entry.head !== first.head ||
          entry.engineContentStamp !== first.engineContentStamp,
      )
    )
      return undefined;
    const units = coverage.flatMap((entry) =>
      entry.units.map((unit) => ({ ...unit, dependencies: unit.dependencies ?? [] })),
    );
    const effective = resolveBuildReviewConfig(this.config, this.modelPolicy, {
      modelCliOverride: this.modelOverride,
      effortCliOverride: this.effortOverride,
    });
    // A custom policy is selected and captured inside its actual provider
    // candidate.  Bind that exact selection here; looking it up again by
    // semantic name could accidentally hash another provider's package.
    const customSelections = new Map<
      string,
      import('./build-review-aggregate-coverage.js').BuildReviewCustomPolicySelection
    >();
    for (const [rubric, member] of Object.entries(aggregate.customResults ?? {})) {
      const descriptor = member.descriptor;
      if (descriptor === undefined) continue;
      customSelections.set(rubric, {
        provider: descriptor.producer.provider,
        source: descriptor.installation.source,
        skill: descriptor.semanticSkill,
        bundleDigest: descriptor.effectivePolicy.bundleDigest,
      });
    }
    // Bind the complete enabled catalog, not merely the members that happened
    // to produce PASS evidence in this lap. A newly enabled rubric is a new
    // review obligation and must invalidate an older aggregate PASS even when
    // the reviewed source is byte-for-byte identical. A custom member without
    // a captured provider-qualified selection deliberately yields no replay
    // authority rather than guessing its policy bytes.
    const catalogForCoverage = effective.catalog;
    const contentDigests = await resolveBuildReviewCatalogContentDigests(
      this.projectDir,
      catalogForCoverage,
      customSelections,
    );
    if (contentDigests === undefined) return undefined;
    return captureBuildReviewAggregateCoverage({
      inventory: { scope: first.scope, base: first.base, head: first.head, units },
      attempt: String(aggregate.lapId),
      engineContentStamp: first.engineContentStamp!,
      catalog: catalogForCoverage,
      contentDigests,
    });
  }

  private buildReviewPipelineDir(child?: import('./child-context.js').ChildId): string {
    return child === undefined
      ? (this.pipelineDir ?? join(this.projectDir, '.pipeline'))
      : pipelinePathFor(this.projectDir, '', child);
  }

  private async stampBuildReviewVerdict(child?: import('./child-context.js').ChildId): Promise<void> {
    if (!resolveGateCodeValidityConfig(this.config).enabled) {
      // gate_code_validity disabled: restore pre-feature behavior exactly —
      // no read-back, no codeStamp field, no git-diff calls.
      return;
    }
    const verdictPath = pipelinePathFor(this.projectDir, 'build-review.json', child);
    let parsed: unknown;
    try {
      const raw = await readFile(verdictPath, 'utf-8');
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) {
      return;
    }
    const codeStamp = await currentCommitSha(this.projectDir).catch(() => null);
    const stamped = { ...(parsed as Record<string, unknown>), codeStamp };
    try {
      await writeFile(verdictPath, JSON.stringify(stamped, null, 2), 'utf-8');
    } catch {
      // Best-effort augmentation only — never fail the step over a write error.
    }
  }

  private async fileExists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Ensure the .pipeline directory exists before marker writes.
   * Handles mid-run wipes gracefully: if the directory was deleted, it will be
   * recreated (and a WARNING is logged for observability). Other errors (EACCES, etc.)
   * are rethrown.
   *
   * Mid-run detection: Use wasSessionMarkerFoundOnInit, which is set at the first
   * lazy-init check (line ~355). If that check found the session-created marker,
   * wasSessionMarkerFoundOnInit = true, indicating a prior session. On subsequent
   * runs, if the directory is missing, it's a mid-run wipe and we warn.
   *
   * If the directory already exists, this is a no-op.
   */
  private async ensurePipelineDir(): Promise<void> {
    if (!this.pipelineDir) return;

    // Check if directory exists BEFORE trying to create it.
    // This allows us to detect a mid-run wipe vs. first-provision.
    const dirExists = await this.fileExists(this.pipelineDir);

    // If directory is absent AND we found a session-created marker on the initial check,
    // then this is a mid-run wipe. Warn with greppable text.
    // If wasSessionMarkerFoundOnInit is false, we're in first-provision (no prior session).
    if (!dirExists && this.wasSessionMarkerFoundOnInit) {
      this.log(MISSING_PIPELINE_ROOT_WARNING);
    }

    // Create the directory with recursive flag. Since we already checked existence,
    // this handles both the missing case (creates it) and the present case (no-op).
    try {
      await mkdir(this.pipelineDir, { recursive: true });
      const runIdPath = join(this.pipelineDir, 'conduct-session-id');
      if (!(await this.fileExists(runIdPath))) {
        await writeFile(runIdPath, this.runId, 'utf-8');
      }
    } catch (error) {
      // Only allow ENOENT to pass through silently (recursive mkdir shouldn't throw it,
      // but if it does, the directory wasn't creatable anyway). Re-throw any other errors
      // (EACCES, EPERM, etc.) because those are real failures we must surface.
      if (error instanceof Error && 'code' in error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          // Silently allow — the directory still couldn't be created, but we already warned
          return;
        }
      }
      // Non-ENOENT errors must not be swallowed (fail-closed gate).
      throw error;
    }
  }

  /** Render only the active child's sealed story blocks for acceptance authoring. */
  private async acceptanceChildInput(): Promise<string> {
    if (!this.featureDesc) return '';

    const active = await resolveActiveChild(this.projectDir, this.featureDesc);
    if (active.kind !== 'active') return '';

    const topology = await loadSliceTopology(this.projectDir, this.featureDesc);
    if (topology.kind !== 'sliced') {
      throw new Error(
        `acceptance_specs cannot resolve child ${active.child} ownership: sealed-plan topology is unavailable`,
      );
    }
    const planPath = await resolveFeaturePlanPath(this.projectDir, this.featureDesc);
    if (!planPath) {
      throw new Error(`acceptance_specs cannot resolve child ${active.child} stories: the feature plan is missing`);
    }
    let planText: string;
    try {
      planText = await readFile(planPath, 'utf8');
    } catch (error) {
      throw new Error(
        `acceptance_specs cannot read child ${active.child} plan at ${relative(this.projectDir, planPath)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const storiesPath = resolvePlanStoriesPath(relative(this.projectDir, planPath).replaceAll('\\', '/'), planText);
    if (storiesPath === null) {
      throw new Error(
        `acceptance_specs cannot resolve child ${active.child} stories: the feature plan has no valid stories artifact`,
      );
    }

    let storiesText: string;
    try {
      storiesText = await readFile(join(this.projectDir, storiesPath), 'utf8');
    } catch (error) {
      throw new Error(
        `acceptance_specs cannot read child ${active.child} stories at ${storiesPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const ownership = Object.entries(topology.storyOwnership).flatMap(([storyId, position]) =>
      position === active.position ? [storyId] : [],
    );
    const ownedStories = new Set(ownership);
    const blocks = splitStoryBlocks(storiesText).filter(
      (block) => block.id !== undefined && ownedStories.has(block.id),
    );
    if (blocks.length !== ownedStories.size) {
      const present = new Set(blocks.flatMap((block) => (block.id === undefined ? [] : [block.id])));
      const missing = ownership.filter((id) => !present.has(id));
      throw new Error(
        `acceptance_specs cannot resolve child ${active.child} owned stories: missing ${missing.join(', ')}`,
      );
    }

    return (
      `\n\nCHILD-SCOPED ACCEPTANCE INPUT (engine-owned) — active child ${active.child}. ` +
      `Write and run acceptance evidence only for these owned stories; do not use criteria from another child.\n` +
      `${blocks.map((block) => block.text).join('\n\n')}`
    );
  }

  private async buildSystemPrompt(
    step: StepName,
    autonomous: boolean,
    retryReason?: string,
    finishProsePass?: 'author' | 'judge',
    revisionGuidance?: string,
    tier?: ComplexityTier,
    prdWideningReviewContext?: StepRunOptions['prdWideningReviewContext'],
  ): Promise<string> {
    // ai-conductor:session-command-context=managed
    const stepDef = this.stepRegistry.find((candidate) => candidate.name === step) ?? getStepDefinition(step);
    // Out-of-band steps (e.g. `remediate`) have no position in the linear
    // sequence, so present them by label instead of an "N/total" index rather
    // than throwing "Unknown step".
    const registryIdx = this.stepRegistry.findIndex((candidate) => candidate.name === step);
    const stepIdx = registryIdx >= 0 ? registryIdx : tryGetStepIndex(step);
    const header =
      stepIdx !== null ? `[Conduct step ${stepIdx + 1}/${this.totalSteps}]` : `[Conduct: ${stepDef.label}]`;
    const featurePart = this.featureDesc ? ` Feature: ${this.featureDesc}` : '';

    let prompt = `${header}${featurePart}`;

    if (!autonomous) {
      prompt = `You are running step: ${stepDef.label}. Complete ONLY this step, then stop and let the user /quit to return to the conductor.\n${prompt}`;
    }

    // Effort is now controlled via CLAUDE_CODE_EFFORT_LEVEL env var (Claude's
    // native reasoning knob) — no prose hint needed in the system prompt.

    if (step === 'acceptance_specs') {
      prompt += await this.acceptanceChildInput();
    }

    if (step === 'architecture_review_as_built') {
      const policy = await resolveAsBuiltPolicy({
        projectRoot: this.projectDir,
        tier,
        // The runtime config validator already owns this accepted block. Its
        // public HarnessConfig declaration is widened by the config task, so
        // keep this task's prompt seam scoped to the validated policy shape.
        config: this.config as unknown as AsBuiltPolicyConfig | undefined,
      });
      prompt += `\n\n${renderAsBuiltPolicyPrompt(policy)}`;
    }

    if (step === 'prd_audit') {
      const [operatorReseals, featureCommits] = await Promise.all([
        readOperatorReseals(this.projectDir),
        listCommitsWithTrailers(this.projectDir),
      ]);
      const scopeTrailers = featureCommits.flatMap((commit) =>
        (commit.trailers.Scope ?? []).flatMap((trailer) => parseScopeTrailers(`Scope: ${trailer}`)),
      );
      const scopeEvidence = prdAuditScopeProjection({
        resealEvidence: operatorReseals.flatMap((reseal) =>
          reseal.paths.map((path) => ({ path, reason: reseal.reason })),
        ),
        scopeTrailers,
      });
      prompt +=
        '\n\nPRD-AUDIT SCOPE EVIDENCE — judge operator reseal rationales and feature-commit Scope: ' +
        'trailer rationales only as OVER_SCOPE intent evidence. This evidence is immutable; do not invent ' +
        'a widening rationale.\n```json\n' +
        `${JSON.stringify(scopeEvidence, null, 2)}\n` +
        '```';
      if (prdWideningReviewContext) {
        prompt +=
          '\n\nPRD WIDENING DECISION HISTORY (engine-rendered) — use this only as original authority ' +
          'and evidence when judging a current finding. Report current evidence in your own words; do not ' +
          'copy a stored summary or claim it proves the same behavior. The engine alone reconciles and routes.\n```json\n' +
          `${JSON.stringify(prdWideningReviewContext, null, 2)}\n` +
          '```';
      }
    }

    // Task 14: Include quarantine context if a .pipeline/QUARANTINE sentinel exists.
    // This surfaces the quarantine ref and preserved paths to the resuming build dispatch.
    if (step === 'build' && this.pipelineDir) {
      const quarantineContent = await this.readQuarantineSentinel();
      if (quarantineContent) {
        prompt += `\n\n--- SETUP QUARANTINE CONTEXT ---\n${quarantineContent}\n--- END QUARANTINE CONTEXT ---`;
      }
    }

    // The engine observed the retained PR's body as still unauthored (its own
    // body-floor marker / "not yet authored" sections). Authoring reader-facing
    // prose needs a provider; deciding that it must happen does not — the
    // coordinator selected this pass deterministically. The judgment pass is
    // never asked to author, and this pass is never asked to grade.
    if (step === 'finish' && finishProsePass === 'author') {
      const prSkillName = await resolveSkillName(this.skillNameRoot, 'pr');
      if (revisionGuidance !== undefined) {
        prompt +=
          '\n\nFINISH PR PROSE REVISION — the retained pull request needs a focused reader-facing prose revision. ' +
          `The prior objection is:\n> ${revisionGuidance}\n\n` +
          'Write only `.pipeline/finish-pr-prose.json` as `{"version":1,"title":"…","body":"…"}` with a title and body that address that objection. ' +
          'Do not edit the pull request or make a GitHub call. The engine validates and publishes that handoff. ' +
          FINISH_PROSE_DIFF_BUDGET +
          `Then follow this repository's PR authoring contract — the \`${prSkillName}\` skill (${CLAUDE_DISPLAY_NAME} Code invokes it as \`/${prSkillName}\`; ${CODEX_DISPLAY_NAME} ` +
          `invokes it as \`$${prSkillName}\`). Keep the template section shape (\`## Why\`, \`## What Changed\`, \`## Testing\`, and the ` +
          '`Closes` reference), leave every `ai-conductor:step` region and its markers unchanged, and make the prose specific to the ' +
          'delivered behavior. Change nothing else: do not create, push, merge, or ready a pull request, do not alter ' +
          'labels, shipment evidence, or completion files, and do not commit. The publication coordinator re-reads ' +
          'the pull request afterwards and judges the prose in a separate pass; it owns every mechanical transition ' +
          'and records the final outcome.';
        if (retryReason) prompt = `RETRY: ${retryReason}\n${prompt}`;
        return prompt;
      }
      prompt +=
        '\n\nFINISH PR PROSE AUTHORING — the retained pull request still carries the engine-seeded ' +
        'placeholder body, so there is no prose to judge yet. Write it. ' +
        'Write only `.pipeline/finish-pr-prose.json` as `{"version":1,"title":"…","body":"…"}` with the authored title and body. ' +
        'Do not edit the pull request or make a GitHub call. The engine validates and publishes that handoff. ' +
        FINISH_PROSE_DIFF_BUDGET +
        "Then follow this repository's " +
        `PR authoring contract — the \`${prSkillName}\` skill (${CLAUDE_DISPLAY_NAME} Code invokes it as \`/${prSkillName}\`; ${CODEX_DISPLAY_NAME} invokes it as ` +
        `\`$${prSkillName}\`). Keep the template section shape (\`## Why\`, \`## What Changed\`, \`## Testing\`, and the ` +
        '`Closes` reference), replace every "not yet authored" marker and the body-floor marker with ' +
        'specific reader-facing content, and leave every `ai-conductor:step` region and its markers unchanged. Change ' +
        'nothing else: do not create, push, merge, or ready a pull request, do not alter labels, ' +
        'shipment evidence, or completion files, and do not commit. The publication coordinator ' +
        're-reads the pull request afterwards and judges the prose in a separate pass; it owns every ' +
        'mechanical transition and records the final outcome.';
      if (retryReason) prompt = `RETRY: ${retryReason}\n${prompt}`;
      return prompt;
    }

    // FINISH publication mechanics are engine-owned. The provider crosses this
    // boundary only for one reader-facing PR-prose judgment; it must never
    // create/push/merge/ready a PR or write completion state itself.
    if (step === 'finish' && this.mode === 'auto') {
      prompt +=
        '\n\nUNATTENDED FINISH JUDGMENT — inspect only the retained PR title and body for reader-facing quality. ' +
        'Return exactly one JSON object: ' +
        '{"kind":"accepted"}, {"kind":"revision_required","reason":"placeholder|halt|structurally_incomplete"}, ' +
        '{"kind":"timed_out"}, {"kind":"provider_unavailable"}, or {"kind":"refused"}. ' +
        'For every revision_required verdict, include a concrete `detail` describing what is deficient. ' +
        'Do not create, push, merge, or ready a PR; do not alter labels, shipment evidence, or completion files. ' +
        'If the body is unauthored placeholder text, return revision_required with reason placeholder and stop: ' +
        'the coordinator owns a separate authoring pass for that, so you are never asked to write prose here. ' +
        'The publication coordinator owns every other mechanical transition and records the final outcome.';
    }

    // Interactive/default Finish preserves operator authority. The coordinator
    // consumes the resulting intent and owns all mechanics.
    if (step === 'finish' && this.mode !== 'auto') {
      prompt +=
        '\n\nINTERACTIVE FINISH — gather the operator publication intent (PR or keep) and, when a PR is present, ' +
        'inspect only its title/body quality. For the bounded prose judgment, return exactly one JSON object: ' +
        '{"kind":"accepted"}, {"kind":"revision_required","reason":"placeholder|halt|structurally_incomplete"}, ' +
        '{"kind":"timed_out"}, {"kind":"provider_unavailable"}, or {"kind":"refused"}. ' +
        'If the body is unauthored placeholder text, return revision_required with ' +
        'reason placeholder and stop — the coordinator owns a separate authoring pass for that. Do not create, push, ' +
        'merge, or ready a PR; do not alter labels, shipment evidence, ' +
        'or completion files; the publication coordinator performs every other authorized transition.';
    }

    if (retryReason) {
      prompt = `RETRY: ${retryReason}\n${prompt}`;
    }

    // /ai-conductor:session-command-context
    return prompt;
  }

  /**
   * Read the `.pipeline/QUARANTINE` sentinel if it exists.
   * Returns the content of the sentinel, or null if it doesn't exist or can't be read.
   * If the sentinel exists but the ref has been deleted, includes a notice about the missing ref.
   */
  private async readQuarantineSentinel(): Promise<string | null> {
    if (!this.pipelineDir) return null;

    try {
      const sentinelPath = join(this.pipelineDir, 'QUARANTINE');
      const content = await readFile(sentinelPath, 'utf-8');

      // Check if the quarantine ref mentioned in the sentinel still exists.
      // If not, add a notice that it's missing.
      const refMatch = content.match(/Quarantine ref: ([\w\/\-]+)/);
      if (refMatch) {
        const ref = refMatch[1];
        try {
          const git = makeGitRunner(this.projectDir);
          const result = await git(['rev-parse', '--verify', ref]);
          if (result.exitCode !== 0) {
            // Ref was deleted externally
            return `${content}\n\nNOTE: Quarantine ref ${ref} is no longer present in the repository (may have been deleted externally). Dispatch proceeds; the preserved paths may still be reviewed via reflog.`;
          }
        } catch {
          // Git check failed, but return content anyway (best-effort)
        }
      }

      return content;
    } catch {
      // Sentinel doesn't exist or can't be read — return null (not an error)
      return null;
    }
  }
}
