import {
  readFile,
  writeFile,
  mkdir,
  readdir,
  access as accessFile,
  unlink as unlinkFile,
  stat,
} from 'node:fs/promises';
import { registerSighupPersistence } from './sighup-persistence.js';
import { manualTestBlockerClause } from './manual-test-blocker.js';
import { withGateTier } from './gate-event-tier.js';
import { existsSync, readdirSync, rmdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { recordGateRepair } from './test-suite-remediation.js';
import { basename, dirname, relative, join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { execa } from 'execa';
import {
  HALT_MARKER,
  PROTECTED_ARTIFACT_HALT_CLASS,
  readStepWrittenHaltReason,
  snapshotHaltMarker,
  writeHaltMarker,
} from './halt-marker.js';
import { findDocumentationDelivery } from './documentation-delivery.js';
import { renderRebaseFenceDecisionNote } from './rebase-fence-decision-note.js';
import {
  buildReviewConfidenceFloors,
  buildReviewSeverityThresholds,
  isBuildReviewLapHealthyForAbsenceRetirement,
  rawBuildReviewFailIsEffectivelyAccepted,
  resolveEffectiveBuildReviewVerdict,
} from './build-review-effective.js';
import { parseBuildReviewAggregate } from './build-review-aggregate.js';
import { readBuildReviewAdjudicationArtifactFacts } from './build-review-adjudication-artifact-facts.js';
export { readBuildReviewAdjudicationArtifactFacts } from './build-review-adjudication-artifact-facts.js';
import { deriveChangedFileReferences } from './build-review-projections.js';
import { BuildReviewDispositionStore } from './build-review-dispositions.js';
import { CURRENT_BUILD_REVIEW_RUBRIC_CONTRACT_VERSION } from './build-review-domain.js';
import {
  projectBuildReviewAdvisoryEntries,
  projectBuildReviewSuppressionEntries,
} from './build-review-suppression-history.js';
import {
  applyBuildReviewOutcome,
  BUILD_REVIEW_REMAINING_INFRASTRUCTURE_NOTE,
  describeBuildReviewDecisionStops,
  describeBuildReviewScopeIncompleteFaults,
} from './build-review-outcome.js';
import { RemediateDispatchError } from './build-review-adjudication-coordinator.js';
import { isBuildEligibleActionCase, isBuildReviewSettlementObligationCase } from './remediation-case-effects.js';
import {
  appendBuildReviewWorkOrderContext,
  classifyBuildReviewDurableRead,
  markBuildReviewWorkOrderAttempted,
  readBuildReviewWorkOrder,
  readBuildReviewWorkOrderAttemptedCaseIds,
  removeBuildReviewWorkOrder,
  moveBuildReviewWorkOrderToChild,
} from './build-review-work-order.js';
import {
  appendRemediationCaseOutbox,
  drainRemediationCaseOutbox,
  prdWideningCasesForState,
  readRemediationCaseStoreFeature,
  RemediationCaseStore,
  type RemediationCaseFeatureIdentity,
} from './remediation-case-store.js';
import {
  recordAsBuiltNeedsHuman,
  recordAsBuiltReconciliation,
  resolveOpenAsBuiltCases,
  type AsBuiltCaseFinding,
  type AsBuiltReconciliationResult,
} from './as-built-case-reconciliation.js';
import { resolveBuildReviewFeatureIdentity } from './build-review-effective.js';
import { AcceptedWideningDecisionStore } from './accepted-widenings.js';
import { preparePrdWideningEntry } from './prd-widening-entry.js';
import { persistPrdWideningOffers } from './prd-widening-offers.js';
import { buildPrdWideningContext, prdWideningSourceId } from './prd-widening-context.js';
import { coordinatePrdWidening } from './prd-widening-coordinator.js';
import { PRD_WIDENING_RECONCILIATION_SCHEMA } from './prd-widening-contract.js';
import {
  renderPrdAuditProjectionHalt,
  renderPrdAuditScopeHalt,
  PRD_WIDENING_CAPTURE_DEFECT_RECOVERY,
  PRD_WIDENING_MIGRATION_FAILURE_RECOVERY,
  renderPrdWideningRecovery,
  type PrdWideningRecoveryReason,
} from './prd-widening-recovery.js';
import {
  admitRefusalReworkPlan,
  refusalRoundFault,
  thrownRefusalRoundFault,
  type RefusalReworkAllowanceBlocker,
  type RefusalRoundOutcome,
} from './prd-widening-refusal-rework.js';
import {
  reconcileRemediationCases,
  retireOpenBuildReviewCase,
  retiresOpenBuildReviewCase,
} from './remediation-case-reconciler.js';
import { formatBuildReviewResolveCaseCommand } from './build-review-adjudication.js';
import { buildRemediationProjection, type RemediationProjectionLimits } from './remediation-projection.js';
import {
  readTypedRemediationPlan,
  remediationTypedPlanPath,
  removeTypedRemediationPlan,
} from './remediation-plan-store.js';
import type { AcceptedRemediationPlanDisposition } from './remediation-plan-contract.js';
import { createGithubTrackerClient } from './tracker-client.js';
import { withDaemonCoAuthorTrailer } from './bot-co-author.js';
import { executeGithubOperation } from './github-operations.js';
import { createIntakeFilingOperations, fileIntakeIssue } from './engineer/intake/file-issue.js';
import { authorizeGithubFeatureIssueCreation } from './github-creation-context.js';
import {
  readRemediationCaseJudgement,
  relocateRemediationCaseJudgement,
  remediationCaseJudgementPath,
  removeRemediationCaseJudgement,
} from './remediation-case-artifact.js';
import { parseBuildReviewBranchArtifact } from './build-review-artifacts.js';
import type { BuildReviewFinding } from './build-review-domain.js';
import { planContractPointers, priorAttemptPointers, readActivePlanPath } from './remediation-context-pointers.js';
import type {
  CodexProbeFailure,
  InvokeResult,
  SelfHostAuthContext,
  SelfHostInvocation,
} from '../execution/llm-provider.js';
import type { ConductState, ConductorEvent, ExecutionContext, TranscriptOwner } from '../types/index.js';
import type {
  StepName,
  StepStatus,
  StepDefinition,
  RunMode,
  ComplexityTier,
  RecoveryOption,
  RecoveryContext,
  SchedulingUnitRef,
} from '../types/index.js';
import type { RateLimitEpisode } from './rate-limit-episode.js';
import type { ProviderExecutionContext, ProviderCandidate } from './provider-execution.js';
import { formatProviderCapabilityGapMessages } from './provider-execution.js';
import { ProviderSetupUnavailableError } from '../execution/provider-setup-failure.js';
import {
  BUILT_IN_PROVIDERS,
  CODEX_DISPLAY_NAME,
  findBuiltInProviderDescriptor,
  providerDisplayName,
  requireProviderCapability,
  supportsProviderCapability,
  toProviderId,
} from '../execution/provider-catalog.js';
import { redactSafetyText } from './safety-diagnostics.js';
import { createEngineStateStore } from './engine-state-store.js';
import { collectUnverifiedDoneWhenChecks } from './done-when-test-reference.js';
import {
  applyCitationVerdicts,
  admitCitationRefusals,
  buildCitationJudgementInput,
  collectPendingCitations,
  demoteUnavailableCitations,
  settleCitationRefusals,
} from './done-when-citation-judgement.js';
import { readGitBlobs } from './git-blob-batch.js';
import { createRepairObligationStore } from './repair-obligations.js';
import { admitAndRestageRepair } from './repair-restage.js';
import { resolveRepairPlanBinding } from './repair-plan-binding.js';
import type { ParallelBranch } from '../types/config.js';
import {
  runGroupBranch,
  runWithConcurrency,
  classifyOutcome,
  makeSkippedOutcome,
  makeNoVerdictOutcome,
  buildParallelFailureEvents,
  type GroupMember,
  type BranchOutcome,
  type MechanicalFaultOutcome,
  type NoVerdictOutcome,
} from './group-core.js';
import { evaluateWhen } from './when-expression.js';
import type { HarnessConfig, EffortLevel } from '../types/config.js';
import { escalateAttempt } from './escalation.js';
import { CLAUDE_MODEL_POLICY, resolveProviderModelPolicy, type ProviderModelPolicy } from './provider-model-policy.js';
import { normalizeProviderSelection } from './provider-selection.js';
import { ConductorEventEmitter } from './conductor-event-emitter.js';
import { ExecutionLifecycle } from './execution-lifecycle.js';
import { BuildProgressWatcher, isNoTaskProgressBuildStall } from './build-progress-watcher.js';
import { StepInFlightTicker } from './step-in-flight-ticker.js';
import {
  loadConfig,
  resolveBuildProgressConfig,
  resolveGateCodeValidityConfig,
  BUILD_PROGRESS_HALT_DEFAULTS,
  resolveValidationConcurrency,
  RETRY_ROUTING_DEFAULTS,
} from './config.js';
import { resolveFeatureApplicabilityConfig } from './resolved-config.js';
import {
  readDispatchAttribution,
  detectUnattributedDispatch,
  resolveAttributionAuditSamplePct,
} from './attribution-telemetry.js';
import { removePhaseMarker, writePhaseMarker, resolveDocsAllowlist } from './phase-marker.js';
import {
  createProtectedArtifactSeal,
  verifyProtectedArtifactSeal,
  type ProtectedArtifactSealRebaselineEvent,
} from './protected-artifact-seal.js';
import { describeResealRecovery } from './reseal-cli.js';
import { SafetyAttemptCache, evaluateSafetyBoundary } from './safety-boundary.js';
import { runSpotAudit } from './attribution-audit.js';
import { readState, requireStateMutation, getStepStatus, filterRestageChanges, extractPrUrl } from './state.js';
import { stateMutationValuesEqual } from './conduct-state-conflicts.js';
import type {
  ConductStateStore,
  NamedAtomicStateMutationBatch,
  StateMutation,
  StateMutationResult,
} from './conduct-state-store.js';
import { createRoutedConductStateStore, readConductStateOverlay } from './conduct-state-store.js';
import {
  isRegionStep,
  CHILD_REGION_STEPS,
  listExistingChildren,
  pipelinePathFor,
  type ChildId,
} from './child-context.js';
import { BUILD_PRE_CHECK_FAILED_PREFIX, runBuildPreCheck } from './build-pre-check.js';
import { FEATURE_SIMPLIFY_REQUIRED_PREFIX } from './feature-simplify.js';
import { activePublicationRecord } from './stack-publication-record.js';
import { publishedStackRefusal } from './stack-publication.js';
import {
  hasDurableChildState,
  resolveActiveChild,
  resolveSealedLeaf,
  type ActiveChildResolution,
} from './child-cursor.js';
import { formatStackCursorRefusal } from './stack-cursor-recovery.js';
import {
  isUnroutedRepairPending,
  resolveExecutionChild,
  type ExecutionChildResolution,
  type ExecutionChildTargetResolution,
} from './routing/execution-child.js';
import { settleRoutedBuildClaim } from './routing/prerequisite-claim.js';
import {
  assertNever,
  emptyUnsettledReceipt,
  isDerivedAlreadyCompleteHost,
  parseRoundId,
  routingEligible,
  type RegionGate,
  type RoundId,
} from './routing/route-types.js';
import {
  chargeTasklessAtAdmission,
  consumeRoutedRepairCredit,
  reconcileReceiptLedger,
  rebuildLedgerFromReceipts,
  routedSealedAuthored,
  settleRoundAtDispatch,
  tasklessAdmissionCapacity,
  type ReceiptRoutingScope,
  type RoundSettlementResult,
} from './routing/round-receipt.js';
import { loadSliceTopology } from './slice-topology.js';
import { readAppendedRemediationTaskChildren } from './artifacts.js';
import {
  createRouteRecord,
  nextRoundId,
  readRepairMarker,
  readRevalidationQueue,
  readRouteRecord,
  writeRouteRecord,
} from './routing/route-record-store.js';
import { repairMarkerRefFor, revalidationQueueRefFor, routeRecordRefFor } from './routing/routing-refs.js';
import { routeAdmittedRound } from './routing/round-router.js';
import { resolveResidueOwner, runResidueRoutingCall } from './routing/residue-routing-call.js';
import { changedPathsByPosition, resolveCitedPaths, selectHost } from './routing/cannot-host.js';
import {
  admitRound,
  checkRoundAdmissionFence,
  diagnoseAffectedRounds,
  exitRoutedHostAndReconcile,
  recordRoundStall,
  reconcileRounds,
  routedRoundOpen,
  routedWorkOutstanding,
} from './routing/round-admission.js';
import { enterHostRegion, verifyGreenAcceptance } from './routing/host-region-entry.js';
import { settleDerivedNoOpHost } from './routing/routed-exit.js';
import type { requestRoutedExit } from './routing/routed-exit.js';
import { admitQueuedRevalidation } from './routing/queue-admission.js';
import { persistOnActiveEventSpine } from './event-persister.js';
import {
  buildStallStaleCitationOutcome,
  classifyBuildStallStaleCitation,
  recordBuildStallStaleCitation,
} from './build-stall-stale-citation.js';
import { childBranchFor, leafBranchFor } from './feature-branch-identity.js';
import { emitRestackRefused } from './restack/restack-events.js';
import { commitEngineChangeWhenStacked } from './guarded-engine-commit.js';
import { advanceChildRegion, enterChildRegion, type ActiveChildLifecycleTarget } from './child-lifecycle.js';
import { createStepStatusWriteRefusalDiagnostics, resolveConductorStateStore } from './conductor-deps.js';
import {
  ALL_STEPS,
  OUT_OF_BAND_STEPS,
  buildStepRegistry,
  firstShipConsumer,
  shouldSkipForBootstrapMode,
  shouldSkipForUpstreamSkip,
  getGroupForStep,
  isFeatureDeclarable,
  VALIDATION_GROUP,
} from './steps.js';
import { checkGate } from './gates.js';
import { resolvePlanContentScheduling, type PlanContentScheduling } from './plan-content-scheduling.js';
import {
  buildArtifactResolutionContext,
  findArtifactFiles as findArtifactFilesForStep,
  snapshotArtifactMtimes,
  selectChangedArtifacts,
  resolveArtifactFiles,
  extraArtifactGlobs,
  resolveFeaturePlanPath,
  resolveFeatureStoriesPath,
  recordAppendedRemediationTaskIds,
  STEP_ARTIFACT_GLOBS,
  checkStepCompletion,
  classifyPrdAuditGaps,
  readCurrentPrdAuditVerdict,
  prdAuditTypedRouteReport,
  classifyRetryDecision,
  REMEDIATION_EXISTING_TASK_DISPOSITION,
  REMEDIATION_PUBLICATION_DISPOSITION,
  remediationDispositionAppendsToPlan,
  sweepStaleReviewArtifacts,
  parseTrack,
  parseIntakeSourceRef,
  planStem,
  FINISH_CHOICE_MARKER,
  readManualTestFailRows,
  BUILD_REVIEW_VERDICT,
  buildReviewFailureDetails,
  validateBuildReviewVerdict,
  VERDICT_FRESHNESS_FS_TOLERANCE_MS,
  PRD_AUDIT_CODE_STAMP,
  ARCHITECTURE_REVIEW_AS_BUILT_CODE_STAMP,
  MANUAL_TEST_CODE_STAMP,
  type RemediationGap,
  type CompletionContext,
  type CompletionResult,
  type FinishChoice,
  type PrdAuditReport,
  discardStaleLapBuildReviewFail,
  removeBuildReviewVerdict,
  uncommittedPathsOrNull,
  featureSimplifyMissingReason,
  stampGateRunIdentity,
  isVerdictRunIdentityStep,
} from './artifacts.js';
import {
  MalformedFeatureManifestError,
  resolveFeatureArtifact,
  worktreeManifestSource,
} from './feature-manifest-source.js';
import { resolveHeadSha, resolvePrDisposition } from './run-provenance.js';
import { isPrdAuditNoOwnerOrdinal } from './prd-audit-contract.js';
import {
  AS_BUILT_VERDICT_PATH,
  asBuiltReviewRequired,
  persistAsBuiltVerdict,
  readAsBuiltVerdict,
  type RecordedAsBuiltFinding,
} from './as-built-verdict-store.js';
import {
  PRD_AUDIT_VERDICT_PATH,
  persistPrdAuditVerdict,
  readPrdAuditVerdict,
  type PersistedPrdAuditVerdict,
} from './prd-audit-verdict-store.js';
import { parsePlanTaskBodies, parsePlanTaskDoneWhen, parsePlanTaskPaths } from './plan-task-parse.js';
import { runRemediationClosurePass } from './remediation-closure-judgement.js';
import { AS_BUILT_VERDICT_CONTRACT_VERSION } from './as-built-contract.js';
import { verdictProducedByRun } from './gate-code-validity.js';
import {
  PRD_AUDIT_REMEDIATION_GATE_SOURCE,
  refusalTaskIds,
  type CriterionBoundRemediationGap,
} from './remediation-append.js';
import {
  KICKBACK_CAP_HALT_CLASS,
  OVER_SCOPE_HALT_CLASS,
  type KickbackCapHaltClass,
  type OverScopeHaltClass,
} from './halt-classification.js';
import {
  renderOverScopeDecisionBlock,
  type IntentRelation,
  type OverScopeRenderableFinding,
} from './accepted-widenings.js';
import { selfHealAcceptanceRed, type AcceptanceRedExec } from './acceptance-red-runner.js';
import {
  bypassesAcceptanceDispatch,
  permitsAcceptanceRedSelfHeal,
  type AcceptancePreDispatchOutcome,
} from './acceptance-pre-dispatch.js';
import {
  FullSuiteVerifier,
  projectExecutionSummaryEntries,
  testSuiteBudgetVerdict,
  type FullSuiteInspectionResult,
  type FullSuiteRecoveryAdmission,
  type FullSuiteVerifyOptions,
} from './full-suite-verifier.js';
import { sanitizeFullSuiteDiagnosticOutput } from './full-suite-evidence.js';
import {
  extractFlaggedPaths,
  runScopeFailDisposition,
  readRegradeCount,
  resetRegradeCounter,
  type Disposition,
} from './build-review-disposition.js';
import {
  isHumanRequiredPublicationDisposition,
  publicationProgressAllowance,
  nonRetryablePublicationReason,
  renderProseHumanRequiredDetail,
  routeFinishPublicationDisposition,
  type PublicationTransition,
} from './finish-publication.js';
import {
  bumpKickbackGateInLedger,
  bumpMechanicalFaultsInLedgerResult,
  clearKickbackLedger,
  creditKickbackGateLaps,
  MAX_CUMULATIVE_KICKBACKS_BUILD_REVIEW,
  MAX_MECHANICAL_FAULTS_BUILD_REVIEW,
  MAX_SUITE_INFRASTRUCTURE_RETRIES,
  bumpSuiteInfrastructureRetriesInLedger,
  readKickbackLedger,
  isUnreadableKickbackLedger,
  refundBuildReviewKickback,
  isUnreadableKickbackGate,
  isUnreadableKickbackGrowth,
  readSuiteInfrastructureRetries,
  recordPendingRepair,
  discardPendingRepair,
  settlePendingRepair,
  updateKickbackLedger,
  recordKickbackCapEvidence,
  countAuthoredTaskHeadings,
  type KickbackGateEntry,
  type chargeBuildReviewEffectInLedger,
  type PlanGrowth,
} from './kickback-ledger.js';
import { renderKickbackBudgetView, renderKickbackRecoveryHint, withPendingGrowth } from './kickback-budget-view.js';
import {
  consumeOperatorGrant,
  decideEntryDisposition,
  readOperatorGrant,
  renderDecideEntryHalt,
} from './decide-entry-policy.js';
import { currentCommitSha, currentTreeHash } from './project-prelude.js';
import {
  classifyBuildSettle,
  composeBuildOutcomeHaltReason,
  latestBuildOutcome,
  readBuildOutcome,
  resolveBuildOutcomeCategory,
  sameNoOpCycle,
  writeBuildOutcomeBestEffort,
  type BuildOutcomeRung,
  type BuildTerminalOutcome,
} from './build-outcome.js';
import type { Track } from '../types/index.js';
import {
  resolveStepConfig,
  resolveRebaseResolutionAttempts,
  resolveSelfHostConfig,
  resolveDaemonConcurrency,
  resolveBuildReviewConfig,
  phaseForStep,
  resolvePreferredProviderNativeStepConfig,
} from './resolved-config.js';
import { defaultSelfHostGuardrails, type SelfHostGuardrails } from './self-host/wiring.js';
import { waitForCredentialsChange, readOperatorCredentialsState } from './self-host/operator-credentials.js';
import { preflightBuildAuthCheck as checkBuildAuth } from './self-host/build-auth-preflight.js';
import { readDaemonBuildToken, createDaemonTokenContentClassifier } from './self-host/daemon-build-token.js';
import { parseNameStatus, type ChangedFile } from './self-host/release-gate.js';
import { writeSelfHostHalt, type GateVerdict } from './self-host/gate-halt.js';
import { parseReleaseDisposition } from './release-metadata.js';
import { resolveReleaseMetadataFlow } from './self-host/release-metadata-flow.js';
import { DispatchLiveBoundary } from './self-host/dispatch-live-boundary.js';
import { LiveBoundaryCoordinator, type OpenAdmittedWindow } from './self-host/live-boundary-coordinator.js';
import { deriveBindSet, probeContainment, wrapForContainment } from './self-host/live-containment.js';
import { auditEnvironmentBlockerClaims } from './self-host/environment-claim-audit.js';
import {
  asTranscriptCaptureDispatchIdentity,
  TranscriptRetention,
  transcriptOwnerKey,
  type TranscriptCaptureDispatchIdentity,
  type TranscriptRetentionOutcome,
} from './self-host/transcript-retention.js';
import { transcriptTerminalOutcome } from './self-host/transcript-terminal-outcome.js';
import { resolveVersionFreeze } from './self-host/version-gate.js';
import { selectNextGate, earliestUnsatisfiedGateIndex, gateSatisfied } from './selector.js';
import { classifyRebaseOperation } from './gate-code-validity.js';
import {
  computeAndWriteVerdict,
  readAllVerdicts,
  readVerdict,
  recordSkipVerdict,
  writeVerdict,
  type GateVerdict as GateObjectiveVerdict,
} from './gate-verdicts.js';
import {
  classifyBuildProgress,
  shouldEscalateKickback,
  type ShouldEscalateKickbackResult,
} from './kickback-escalation.js';
import { WorktreeManager } from './worktree.js';
import {
  countResolvedTasks,
  haltMarkerExists,
  clearHaltMarker,
  readHaltMarkerContent,
  writeStallQuestionEvidence,
  removeStallQuestionEvidence,
  writeStallHalt,
  normalizeTasks,
  resolveTaskIds,
} from './task-progress.js';
import { supersedeHaltRecord } from './halt-record.js';
import { runStackPreflight } from './restack/stack-preflight.js';
import { runRestack } from './restack/restack-executor.js';
import {
  makeGitRunner,
  performRebase,
  runGatedRebaseResolution,
  applyRebaseVerdicts,
  emitRebaseEvent,
  emitGateInvalidationEvents,
  recordRebaseStepCompletion,
  writeHalt,
  writeRebaseOutcomeHalt,
  writeSealHalt,
  assertNeverRebaseOutcome,
  ProtectedArtifactSealRejection,
  originDefaultBranch,
  resolveBase,
  filterCodeOrTestPaths,
  classifyMergeableSkip,
  classifyProspectiveMerge,
  type RebaseOutcome,
  type GitRunner as RebaseGitRunner,
} from './rebase.js';
import { captureValidatorResidueBaseline, quarantineValidatorResidue } from './validator-residue.js';
import { applyRebaseTransition, completeInterruptedRebaseOperation } from './rebase-transition.js';
import { translateAfterRebase as defaultTranslateAfterRebase } from './rebase-translate.js';
import {
  escalateBuildFailure as defaultEscalateBuildFailure,
  type EscalateBuildFailureOpts,
  type EscalateBuildFailureResult,
} from './build-failure-escalation.js';
import { writeIntakeMarker } from './engineer/intake-marker.js';
import { readMachineOwnerConfig } from './owner-gate/machine-identity.js';
import { resolveDaemonOwner, type GhRunner } from './owner-gate/identity.js';
import { makeProductionGh, makeProductionGit, type GitRunner } from './pr-labels.js';
import { commitUncommittedBuildWork, type UncommittedBuildWorkCommitResult } from './build-work-commit.js';
import { headPushedToUpstream } from './push-evidence.js';
import { createTaskEvidence, type TaskEvidence } from './task-evidence.js';
import { seedTaskStatus } from './task-seed.js';
import {
  renderExhaustedMechanicalBuildReviewHalt,
  renderReadOnlyReviewUnavailableBuildReviewHalt,
  seedBuildTaskTelemetry,
} from './build-review-halt-render.js';
import { filterUnapprovedArtifacts, recordApprovals, recordActivePlanPath } from './artifact-approvals.js';
import { verifyMergedPrShipment, type VerifiedMergedPrResult } from './merged-pr-guard.js';
import type { ShipmentEvidenceInput, ShipmentEvidenceResult } from './shipment-evidence.js';
import { makeRetainedPrPresentable, clearHaltStateForResume } from './halt-pr-rehabilitation.js';
import { computeCostRollup, toFeatureCostSnapshot, toFeatureUsageTotals, type CostRollup } from './cost-rollup.js';
import { openShipDraftPr } from './ship-draft-pr.js';
import { createShipDraftPublicationDependencies } from './ship-draft-pr.js';
import { createFinishPresentationRepair } from './finish-presentation-repair.js';
import { refreshPostFinishShippedRecord } from './post-finish-shipped-record.js';
import { extractRegionBytes, isEmptyRegion, restoreRegion } from './pr-body-regions.js';
import { discardRegionCapture, readRegionCaptures, writeRegionCapture } from './pr-body-region-store.js';
import { RegionRestoreError } from './region-restore-error.js';
import { mirrorIssueCriticalityLabels } from './pr-criticality-labels.js';
import { executeRemoteGit, resolveFeatureRemoteMutation } from './remote-git-operations.js';
import type { GithubMutationExecutionContext } from './tracker-client.js';
import type { ReadOnlyReviewCapability } from './build-review-read-only-capability.js';
import { runTrackerAmbientRead, runTrackerUrlRead } from './tracker-client.js';

import {
  buildOutcomeRung,
  formatProbeFailureClassification,
  graderDispatchBackoffMs,
  toSpotAuditVerifierResult,
  type AuthRecoveryDisposition,
  type SpotAuditDispatchResult,
  type StepRunner,
  type StepRunOptions,
  type StepRunResult,
} from './step-runner-types.js';
import type {
  ArtifactReviewResult,
  CheckpointResponse,
  ConductorOptions,
  FinishPublicationCoordinator,
  NavigableStep,
  OperatorParkedTermination,
  PreemptedTermination,
} from './conductor-options.js';
import {
  clampToRunnablePrerequisite,
  deriveGateTopology,
  earliestResolvablePrerequisiteIndex,
  findResumeIndex,
  getNavigableSteps,
  navigateBack,
  resolveGroupMembership,
  resolveLastStep,
  resolveRunnableResumeEntry,
} from './resume-entry.js';
import {
  hasCompletionContract,
  isEngineComputedStep,
  stepDeclaresReviewableArtifacts,
  stepHasCompletionCheck,
  writeFenceInstalledForProvider,
} from './step-completion.js';
export { buildOutcomeRung, graderDispatchBackoffMs, toSpotAuditVerifierResult } from './step-runner-types.js';
export type {
  ComplexityAssessment,
  SpotAuditDispatchResult,
  StepRunOptions,
  StepRunResult,
  StepRunner,
} from './step-runner-types.js';
export type {
  ArtifactReviewResult,
  CheckpointResponse,
  ConductorOptions,
  FinishPublicationCoordinator,
  NavigableStep,
  OperatorParkedTermination,
  PreemptedTermination,
} from './conductor-options.js';
export {
  clampToRunnablePrerequisite,
  earliestResolvablePrerequisiteIndex,
  findResumeIndex,
  getNavigableSteps,
  navigateBack,
  resolveGroupMembership,
  resolveLastStep,
  resolveRunnableResumeEntry,
} from './resume-entry.js';
export { isEngineComputedStep, writeFenceInstalledForProvider } from './step-completion.js';
export { isNoTaskProgressBuildStall } from './build-progress-watcher.js';
export {
  createFinishPresentationRepair,
  createProvenanceGuardedFinishPresentationRepair,
} from './finish-presentation-repair.js';
export { pushPostFinishShippedRecord } from './post-finish-shipped-record.js';
export type { SchedulingUnitRef } from '../types/scheduling-unit.js';
import {
  MAX_KICKBACKS_PER_GATE,
  kickbackEscalationEnabled,
  pendingRepairSettlementBudgets,
  readPlanGrowthBudget,
  readRemediationGateAppendBudget,
  remediationLapCapForGate,
  resolveRemediationLapAllowance,
  validationJoinRemediationRoundCap,
} from './remediation-caps.js';
import type { RemediationGateAppendBudget } from './remediation-caps.js';
import {
  criterionStorySection,
  prdAuditHaltsOnAnyPlanGap,
  routeTypedPrdAuditOverScope,
  withRefusalReworkContext,
} from './prd-audit-routing.js';
import type {
  PrdAuditOverScopeRoute,
  PrdAuditPlanGapRoute,
  CurrentPrdAuditRoute,
  RecordedAsBuiltRemediationFinding,
} from './prd-audit-routing.js';
export {
  prdAuditAppendCap,
  readRemediationGateAppendBudget,
  remediationLapCapForGate,
  resolveRemediationLapAllowance,
  validationJoinRemediationRoundCap,
} from './remediation-caps.js';
export { prdAuditScopeProjection, routeTypedPrdAuditOverScope } from './prd-audit-routing.js';
export type { RemediationGateAppendBudget, RemediationLedgerGate } from './remediation-caps.js';
export type {
  PrdAuditOverScopeRoute,
  PrdAuditPlanGapRoute,
  RecordedAsBuiltRemediationFinding,
  RecordedPrdAuditFinding,
  RecordedReviewFinding,
} from './prd-audit-routing.js';
import {
  buildRemediationHint,
  buildRetryHint,
  earliestRemediationTarget,
  remediationDispositionRejectionsFromDispatchOutput,
  withPriorRemediationAttemptFault,
  remediationGapsFromTypedPlan,
  remediationProjectionSource,
  remediationGapTargetsAnotherFeatureSealedArtifact,
  resolveExistingTaskBindingsForAdmission,
} from './remediation-hints.js';
import type { RemediationGateProvenance, RemediationHintSource } from './remediation-hints.js';
export {
  buildRemediationHint,
  buildRetryHint,
  directedProtectedTarget,
  earliestRemediationTarget,
  resolveExistingTaskBindingsForAdmission,
} from './remediation-hints.js';
export type { ExistingTaskBindingResolution } from './remediation-hints.js';
import { appendConductorRemediationTasks } from './remediation-task-append.js';
import { citedRepositoryPaths } from './routing/cited-repository-paths.js';
import {
  readAsBuiltRoutingOutcome,
  renderAsBuiltBlockedFindingDetail,
  typedAsBuiltResolution,
  type AsBuiltGoverningClauseResolution,
} from './as-built-routing.js';
export type { AsBuiltGoverningClauseResolution } from './as-built-routing.js';

/**
 * How many times a user may pick `retry` from the recovery menu for a single
 * step in one conductor session before the UI drops the option. After this,
 * the step has clearly entered a loop the auto-retry couldn't escape — the
 * user is pushed toward `interactive`, `back`, or `quit` instead.
 */
export const MAX_RECOVERY_RETRIES = 2;

// ── Gate-driven loop (Phase 3) ──────────────────────────────────────────────
/** Bound message-derived reset deadlines so a malformed provider response cannot wedge a run. */
const MAX_RATE_LIMIT_DEADLINE_MS = 6 * 60 * 60 * 1000;

/**
 * How many times one run may re-dispatch `finish` for a PUBLICATION defect —
 * a completion-gate refusal where every evidence check passed and only the
 * recorded PR's own body/title/draft state is wrong.
 *
 * One. The finish gate writes a durable one-shot record
 * (`.pipeline/pr-body-regen-attempt.json`) the first time it refuses, so the
 * NEXT pass falls through to the engine's deterministic body floor and
 * converges. A second re-dispatch could therefore never change the outcome.
 */
const PUBLICATION_REDISPATCH_BUDGET = 1;
// Cap on how many times the selector may pick any single gate before it
// satisfies. Catches a gate whose verdict never improves and a build↔plan
// kickback oscillation. Generous enough to allow legitimate kickback re-walks.
const MAX_GATE_SELECTIONS = 6;
const DONE_MARKER = '.pipeline/DONE';
const LOOP_HALT_MARKER = HALT_MARKER;

/**
 * Render the operator-facing recovery for a terminal mechanical review fault.
 * The aggregate is the current-lap authority for the rubric and closed cause;
 * the ledger only supplies the shared allowance consumption.
 */
export class Conductor {
  private stateFilePath: string;
  /** Current run state, retained so terminal events can be step-stamped. */
  private haltState: ConductState = {};
  private stateStore: ConductStateStore<ConductState>;
  /** The feature-level store is restored after a routed return reaches leaf. */
  private readonly rootStateStore: ConductStateStore<ConductState>;
  private readonly resolveActiveChild: typeof resolveActiveChild;
  private readonly stackPreflight: typeof runStackPreflight;
  private readonly enterChildRegion: typeof enterChildRegion;
  private readonly enterHostRegion: typeof enterHostRegion;
  private readonly advanceChildRegion: typeof advanceChildRegion;
  private readonly requestRoutedExit: typeof requestRoutedExit | undefined;
  /** Last state snapshot whose mutations this conductor has durably accepted. */
  private persistedStateSnapshot: ConductState | undefined;
  private stepRunner: StepRunner;
  private events: ConductorEventEmitter;
  /** Best-effort evidence retention; it must never alter a step verdict. */
  private readonly transcriptRetention: TranscriptRetention;
  /** Capture identity advances for every admitted self-host dispatch, independently of retries. */
  private readonly transcriptCaptureDispatches = new Map<string, TranscriptCaptureDispatchIdentity>();
  /** Cursor-selected owner of the current stacked BUILD region. */
  private activeRegionChild: ChildId | undefined;
  /** HEAD at which BUILD's configured pre-check last passed (process memory only). */
  private buildPreCheckPassHead: string | undefined;
  /** The cursor's leaf bit travels with child-local suite evidence. */
  private activeRegionIsLeaf: boolean | undefined;

  /** Session-local loop counters must not carry a prior child's failures forward. */
  private childScopedStepKey(step: StepName, child: ChildId | undefined): StepName {
    return `${step}#${child === undefined ? 'feature' : child}` as StepName;
  }

  /**
   * Capture directories are evidence, not escalation state.  In particular,
   * non-consuming retries decrement the retry-budget attempt before their next
   * dispatch, so that value is not a safe capture identity.
   */
  private transcriptOwner(step: StepName, executionContext?: ExecutionContext): TranscriptOwner {
    const subject = executionContext?.subject;
    if (subject?.kind === 'configured-member') {
      return { kind: 'configured-group-member', parentGroup: subject.parentGroup, member: subject.member };
    }
    return { kind: 'registered-step', step };
  }

  private nextTranscriptCaptureAttempt(owner: TranscriptOwner, runId: string): TranscriptCaptureDispatchIdentity {
    const key = `${runId}\u0000${transcriptOwnerKey(owner)}`;
    const next = asTranscriptCaptureDispatchIdentity((this.transcriptCaptureDispatches.get(key) ?? 0) + 1);
    this.transcriptCaptureDispatches.set(key, next);
    return next;
  }

  private currentTranscriptCaptureAttempt(owner: TranscriptOwner): TranscriptCaptureDispatchIdentity | undefined {
    const runId = this.stepRunner.selfHostRunId?.();
    return runId === undefined
      ? undefined
      : this.transcriptCaptureDispatches.get(`${runId}\u0000${transcriptOwnerKey(owner)}`);
  }

  /** Child-local suite selection has the same authoritative base as review. */
  private fullSuiteVerifyOptions(
    options: Omit<FullSuiteVerifyOptions, 'childBase' | 'activeChild'> = {},
  ): FullSuiteVerifyOptions {
    const slug = this.featureSlug ?? this.featureDesc ?? '';
    return {
      ...options,
      ...(this.activeRegionChild === undefined || slug === ''
        ? {}
        : { childBase: { slug, child: this.activeRegionChild } }),
      ...(this.activeRegionChild === undefined || this.activeRegionIsLeaf === undefined
        ? {}
        : { activeChild: { child: this.activeRegionChild, isLeaf: this.activeRegionIsLeaf } }),
    };
  }

  /**
   * Reserve one of the feature's two build-review proof recoveries.  This
   * always uses the root store: a routed child must not receive a private
   * allowance. A reservation is reclaimable before the executor begins; the
   * owner token fences a superseded conductor from starting it later.
   */
  async requestBuildReviewProofRecovery(reviewContext: string): Promise<
    | { status: 'PENDING'; id: string }
    | { status: 'UNAVAILABLE'; message: string }
  > {
    for (let retry = 0; retry < 3; retry += 1) {
      const read = await readState(this.stateFilePath);
      if (!read.ok) return { status: 'UNAVAILABLE', message: read.error.message };
      const current = read.value.build_review_proof_recovery;
      const child = this.activeRegionChild;
      const pending = current?.pending;
      if (pending?.reviewContext === reviewContext && pending.child === child) {
        return { status: 'PENDING', id: pending.id };
      }
      const next = {
        startedAttempts: current?.startedAttempts ?? 0,
        pending: {
          id: randomUUID(),
          reviewContext,
          ...(child === undefined ? {} : { child }),
        },
        ...(current?.reservation === undefined ? {} : { reservation: current.reservation }),
      };
      const mutation = await this.rootStateStore.apply({
        field: 'build_review_proof_recovery',
        expected: current,
        intent: 'record pending build-review proof recovery request',
        next,
      });
      if (mutation.kind === 'conflict') continue;
      if ('message' in mutation) return { status: 'UNAVAILABLE', message: mutation.message };
      return { status: 'PENDING', id: next.pending.id };
    }
    return { status: 'UNAVAILABLE', message: 'proof recovery request conflicted repeatedly' };
  }

  /** Settle the scheduler request after native test_suite has reported a result. */
  async settleBuildReviewProofRecovery(requestId: string): Promise<void> {
    for (let retry = 0; retry < 3; retry += 1) {
      const read = await readState(this.stateFilePath);
      if (!read.ok) return;
      const current = read.value.build_review_proof_recovery;
      if (current?.pending?.id !== requestId) return;
      const next = { startedAttempts: current.startedAttempts };
      const mutation = await this.rootStateStore.apply({
        field: 'build_review_proof_recovery',
        expected: current,
        intent: 'settle build-review proof recovery request',
        next,
      });
      if (mutation.kind !== 'conflict') return;
    }
  }

  buildReviewProofRecovery(reviewContext: string): FullSuiteRecoveryAdmission {
    return {
      admit: async () => {
        for (let retry = 0; retry < 3; retry += 1) {
          const read = await readState(this.stateFilePath);
          if (!read.ok) return { status: 'EXHAUSTED' as const, message: `proof recovery state is unavailable: ${read.error.message}` };
          const current = read.value.build_review_proof_recovery;
          if ((current?.startedAttempts ?? 0) >= 2) {
            return { status: 'EXHAUSTED' as const, message: 'two build_review test_suite proof recovery attempts already started' };
          }
          const ownerToken = randomUUID();
          const reservation = current?.reservation;
          const pending = current?.pending;
          const child = this.activeRegionChild;
          const request = pending?.reviewContext === reviewContext && pending.child === child
            ? pending
            : { id: randomUUID(), reviewContext, ...(child === undefined ? {} : { child }) };
          const next = {
            startedAttempts: current?.startedAttempts ?? 0,
            pending: request,
            reservation: reservation !== undefined && !reservation.started
              ? { ...reservation, requestId: request.id, ownerToken, reviewContext, ...(child === undefined ? {} : { child }) }
              : {
                  id: randomUUID(),
                  requestId: request.id,
                  ownerToken,
                  reviewContext,
                  ...(child === undefined ? {} : { child }),
                  started: false,
                },
          };
          const mutation = await this.rootStateStore.apply({
            field: 'build_review_proof_recovery',
            expected: current,
            intent: 'reserve build-review proof recovery execution',
            next,
          });
          if (mutation.kind === 'conflict') continue;
          if ('message' in mutation) return { status: 'EXHAUSTED' as const, message: `proof recovery reservation failed: ${mutation.message}` };
          const identity = next.reservation;
          return {
            status: 'ADMITTED' as const,
            start: async () => {
              const latest = await readState(this.stateFilePath);
              if (!latest.ok) return false;
              const saved = latest.value.build_review_proof_recovery;
              if (saved?.reservation?.id !== identity.id || saved.reservation.ownerToken !== identity.ownerToken) return false;
              if (saved.reservation.started) return true;
              const started = {
                ...saved,
                startedAttempts: saved.startedAttempts + 1,
                reservation: { ...saved.reservation, started: true },
              };
              const transition = await this.rootStateStore.apply({
                field: 'build_review_proof_recovery',
                expected: saved,
                intent: 'record started build-review proof recovery execution',
                next: started,
              });
              return transition.kind === 'applied' || transition.kind === 'idempotent';
            },
          };
        }
        return { status: 'EXHAUSTED' as const, message: 'proof recovery admission conflicted repeatedly' };
      },
    };
  }

  /** Return the recovery request that belongs to the currently active BUILD region. */
  private async pendingBuildReviewProofRecovery(): Promise<{ id: string; reviewContext: string } | undefined> {
    const read = await readState(this.stateFilePath);
    if (!read.ok) return undefined;
    const pending = read.value.build_review_proof_recovery?.pending;
    if (pending === undefined || pending.child !== this.activeRegionChild) return undefined;
    return { id: pending.id, reviewContext: pending.reviewContext };
  }

  /**
   * A review cannot repair its own suite-proof input.  Restage the native
   * suite before the normal gate check, retaining a durable request so resume
   * takes the same path rather than trusting an old `done` status.
   */
  private async restageBuildReviewProofRecovery(
    state: ConductState,
    indexOf: (step: StepName) => number,
  ): Promise<number | undefined> {
    if (
      !this.daemon ||
      !this.verifyArtifacts ||
      !(this.config.retry_routing?.enabled ?? RETRY_ROUTING_DEFAULTS.enabled)
    ) return undefined;

    const inspection = await this.fullSuiteVerifier.inspect(this.fullSuiteVerifyOptions());
    if (inspection.status === 'CURRENT') return undefined;
    if (inspection.status === 'PRESERVED_WITHIN_BUDGET') {
      await this.recordFullSuitePreservation(inspection);
      return undefined;
    }
    // A verifier infrastructure fault is not a recoverable freshness request.
    if (inspection.status === 'FAILED') return undefined;

    const reviewContext = this.activeRegionChild === undefined
      ? 'build_review'
      : `build_review:child:${this.activeRegionChild}`;
    const requested = await this.requestBuildReviewProofRecovery(reviewContext);
    if (requested.status !== 'PENDING') return undefined;
    await this.commitStateChanges(state, 'restage test_suite for build-review proof recovery', {
      test_suite: 'stale',
      build_review: 'stale',
    });
    return indexOf('test_suite');
  }
  private readonly remediationProjectionLimitOverrides: Partial<RemediationProjectionLimits> | undefined;
  private readonly executionLifecycle: ExecutionLifecycle;
  /** Route every conductor-owned marker failure through the existing event spine. */
  private async writeHaltMarker(
    body: string,
    haltClass: Parameters<typeof writeHaltMarker>[2] | KickbackCapHaltClass | OverScopeHaltClass,
  ) {
    // `kickback-cap` is an operator-owned remediation halt. Older readers
    // conservatively treat an unknown class as operator action, so introducing
    // this narrower machine-readable reason does not make it re-kickable.
    return writeHaltMarker(this.projectRoot, body, haltClass as Parameters<typeof writeHaltMarker>[2], this.events);
  }

  /** Keep child-local terminal diagnostics actionable without changing N=1 text. */
  private withActiveChild(reason: string): string {
    return this.activeRegionChild === undefined ? reason : `${reason} for child ${this.activeRegionChild}`;
  }

  /**
   * Cursor failures are not ordinary dispatch errors: they mean this BUILD
   * region has no safe child target. Keep their operator-facing recovery
   * precise and terminal before any region state or provider work can start.
   */
  private async haltChildRegionRefusal(
    reason: string,
    haltClass: 'needs-human' | 'mechanical' = 'needs-human',
  ): Promise<void> {
    const body = `child BUILD region refused: ${reason}`;
    await this.writeHaltMarker(`${body}\n`, haltClass);
    const prUrl = await this.surfaceRemediationPr(body);
    await this.emitLoopHalt(body, prUrl);
  }

  private async renderAdmissionRefusal(
    slug: string,
    execution: Extract<ExecutionChildResolution, { readonly source: 'revalidating' }>,
    detail: string,
  ): Promise<string> {
    const [queue, marker, affected] = await Promise.all([
      readRevalidationQueue(this.projectRoot, slug),
      readRepairMarker(this.projectRoot, slug),
      diagnoseAffectedRounds(this.projectRoot, slug),
    ]);
    const generation = queue.kind === 'queue' ? queue.queue.generation : (execution.generation ?? 'unreadable');
    const queueRefusal = queue.kind === 'unreadable' ? `; unreadable ref: ${revalidationQueueRefFor(slug)}` : '';
    const owner =
      marker.kind === 'marker'
        ? `child ${marker.marker.host} in round ${marker.marker.roundId}`
        : marker.kind === 'absent'
          ? 'none'
          : `unreadable (${repairMarkerRefFor(slug)})`;
    const rounds =
      affected.kind === 'affected'
        ? affected.rounds
            .map((round) =>
              round.readable
                ? `${round.roundId} (${Object.entries(round.unsettledHosts)
                    .map(([host, status]) => `${host}: ${status}`)
                    .join(', ')})`
                : `${round.roundId} (unreadable: ${routeRecordRefFor(slug, round.roundId)})`,
            )
            .join('; ') || 'none'
        : `unreadable (${affected.detail})`;
    return `queued child ${execution.target.child}, queue generation ${generation}; non-closed rounds: ${rounds}; marker owner: ${owner}${queueRefusal}; ${detail}`;
  }

  private async haltAdmissionStall(
    slug: string,
    execution: Extract<ExecutionChildResolution, { readonly source: 'revalidating' }>,
    detail: string,
  ): Promise<void> {
    const affected = await diagnoseAffectedRounds(this.projectRoot, slug);
    if (affected.kind !== 'affected') {
      await this.haltChildRegionRefusal(
        await this.renderAdmissionRefusal(slug, execution, `${detail}; ${affected.detail}`),
        'mechanical',
      );
      return;
    }
    const stall = await recordRoundStall(
      this.projectRoot,
      slug,
      { kind: 'stalled', detail, rounds: affected.rounds },
      this.events,
    );
    await this.haltChildRegionRefusal(
      await this.renderAdmissionRefusal(slug, execution, stall.detail),
      stall.haltClass ?? 'needs-human',
    );
  }

  /** Resolve a routed host or refuse admission before region entry has side effects. */
  private async resolveRoutedHostAdmission(
    execution: ExecutionChildResolution,
    slug: string,
    cursor?: ActiveChildResolution,
  ): Promise<Extract<ExecutionChildResolution, { readonly source: 'routed-host' }> | false> {
    if (execution.source !== 'routed-host' && execution.source !== 'revalidating') return false;

    let enteredExecution: Extract<ExecutionChildResolution, { readonly source: 'routed-host' | 'revalidating' }> =
      execution;

    // A queued child is only authority to re-enter BUILD after the queue has
    // been consumed into its own open revalidate round.  The cursor carries a
    // revalidating hint independently of that durable handshake, so validate
    // the marker and record here, before either entry side effect or dispatch.
    if (enteredExecution.source === 'revalidating') {
      if (cursor !== undefined && !routingEligible(cursor, this.config)) {
        await this.haltChildRegionRefusal(
          `queued child ${enteredExecution.target.child}, queue generation ${enteredExecution.generation ?? 'unknown'}; routing is ineligible`,
        );
        return false;
      }
      const marker = await readRepairMarker(this.projectRoot, slug);
      if (marker.kind !== 'marker') {
        const admission = await admitQueuedRevalidation({
          worktree: this.projectRoot,
          slug,
          persist: (event) => persistOnActiveEventSpine(this.events, event),
        });
        if (
          admission.kind === 'admitted' ||
          (admission.kind === 'continue' && admission.reconciled.kind === 'navigate-host')
        ) {
          const reResolved = resolveExecutionChild(await this.resolveActiveChild(this.projectRoot, slug), slug);
          const mismatchedAdmission =
            admission.kind === 'admitted' &&
            (reResolved.source !== 'routed-host' ||
              reResolved.target.child !== admission.host ||
              reResolved.roundId !== admission.roundId);
          if (reResolved.source !== 'routed-host' || mismatchedAdmission) {
            const detail =
              admission.kind === 'admitted'
                ? `admitted round ${admission.roundId} for child ${admission.host} re-resolved as ${reResolved.source}`
                : 'queued child was not admitted into a revalidate round';
            await this.haltChildRegionRefusal(await this.renderAdmissionRefusal(slug, enteredExecution, detail));
            return false;
          }
          enteredExecution = reResolved;
        } else if (admission.kind === 'busy') {
          // A busy result may be the admission fence or a marker written by a
          // concurrent admission. Resolve exactly once: the marker owner is
          // safe to enter, while a still-revalidating cursor must wait for a
          // subsequent preflight rather than trying to recover it in-loop.
          const reResolved = resolveExecutionChild(await this.resolveActiveChild(this.projectRoot, slug), slug);
          if (reResolved.source === 'routed-host') {
            enteredExecution = reResolved;
          } else {
            const markerAfterBusy =
              admission.detail === undefined ? await readRepairMarker(this.projectRoot, slug) : undefined;
            const detail =
              admission.detail ??
              (markerAfterBusy?.kind === 'marker'
                ? `repair marker is owned by child ${markerAfterBusy.marker.host} in round ${markerAfterBusy.marker.roundId}`
                : 'revalidation queue admission is busy');
            await this.haltAdmissionStall(slug, enteredExecution, detail);
            return false;
          }
        } else if (admission.kind === 'continue') {
          await this.haltChildRegionRefusal(
            await this.renderAdmissionRefusal(
              slug,
              enteredExecution,
              `region-entry queue admission returned ${admission.reconciled.kind}; resume preflight must recover it`,
            ),
            'mechanical',
          );
          return false;
        } else if (admission.kind === 'stalled') {
          await this.haltAdmissionStall(slug, enteredExecution, admission.detail);
          return false;
        } else if (admission.kind === 'unavailable') {
          await this.haltChildRegionRefusal(
            await this.renderAdmissionRefusal(slug, enteredExecution, admission.detail),
          );
          return false;
        }
      } else if (marker.marker.host !== enteredExecution.target.child) {
        await this.haltChildRegionRefusal(
          await this.renderAdmissionRefusal(
            slug,
            enteredExecution,
            'repair marker does not match the revalidating child',
          ),
        );
        return false;
      } else {
        const route = await readRouteRecord(this.projectRoot, slug, marker.marker.roundId);
        if (route.kind !== 'record') {
          await this.haltChildRegionRefusal(
            await this.renderAdmissionRefusal(
              slug,
              enteredExecution,
              `revalidate route record is unreadable: ${routeRecordRefFor(slug, marker.marker.roundId)}`,
            ),
          );
          return false;
        }
        const revalidationOpen = (() => {
          switch (route.record.kind) {
            case 'revalidate':
              return route.record.phase === 'open';
            case 'audit':
            case 'operator':
              return false;
          }
          return assertNever(route.record.kind);
        })();
        if (!revalidationOpen) {
          await this.haltChildRegionRefusal(
            await this.renderAdmissionRefusal(slug, enteredExecution, 'revalidate route record is not open'),
          );
          return false;
        }
        enteredExecution = {
          source: 'routed-host',
          target: enteredExecution.target,
          roundId: marker.marker.roundId,
        };
      }
    }

    if (enteredExecution.source !== 'routed-host') {
      await this.haltChildRegionRefusal(
        await this.renderAdmissionRefusal(
          slug,
          enteredExecution,
          'revalidation entry did not resolve to a routed host',
        ),
        'mechanical',
      );
      return false;
    }

    return enteredExecution;
  }

  /** Enter routed hosts before the shared child-region lifecycle takes over. */
  private async enterRoutedHostRegion(
    execution: ExecutionChildResolution,
    slug: string,
    state: ConductState,
    cursor?: ActiveChildResolution,
  ): Promise<ExecutionChildTargetResolution | false> {
    if (execution.source === 'cursor') return execution;

    const enteredExecution = await this.resolveRoutedHostAdmission(execution, slug, cursor);
    if (enteredExecution === false) return false;

    // A derived no-op writes its repairing transition before starting the
    // ordinary routed exit.  If the process dies in that gap, the persisted
    // reason is the only durable distinction from a normal repairing host,
    // which must still resume its BUILD region.
    const resumeDerivedNoOpExit = async (): Promise<ExecutionChildTargetResolution | false> => {
      const continued = await this.continueRoutedExit(slug, enteredExecution);
      if (continued === 'halt') return false;
      const next = resolveExecutionChild(await this.resolveActiveChild(this.projectRoot, slug), slug);
      if (next.source === 'routed-host' || next.source === 'revalidating' || next.source === 'cursor') {
        return this.enterRoutedHostRegion(next, slug, state);
      }
      await this.haltChildRegionRefusal(
        await this.renderChildCursorRefusal(
          (await this.resolveActiveChild(this.projectRoot, slug)) as Exclude<
            ActiveChildResolution,
            { kind: 'active' | 'no-child' }
          >,
        ),
      );
      return false;
    };

    const routeBeforeEntry = await readRouteRecord(this.projectRoot, slug, enteredExecution.roundId!);
    if (
      routeBeforeEntry.kind === 'record' &&
      isDerivedAlreadyCompleteHost(routeBeforeEntry.record, enteredExecution.target.child)
    ) {
      return resumeDerivedNoOpExit();
    }

    const hostEntry = await this.enterHostRegion({
      worktree: this.projectRoot,
      slug,
      roundId: enteredExecution.roundId!,
      host: enteredExecution.target.child,
      emitter: this.events,
      completionContext: await this.completionCtx(state),
    });
    switch (hostEntry.kind) {
      case 'entered':
        return enteredExecution;
      case 'resume': {
        const route = await readRouteRecord(this.projectRoot, slug, enteredExecution.roundId!);
        const derivedNoOp =
          route.kind === 'record' && isDerivedAlreadyCompleteHost(route.record, enteredExecution.target.child);
        return derivedNoOp ? resumeDerivedNoOpExit() : enteredExecution;
      }
      case 'derived-already-complete': {
        const route = await readRouteRecord(this.projectRoot, slug, enteredExecution.roundId!);
        if (route.kind === 'record' && isDerivedAlreadyCompleteHost(route.record, enteredExecution.target.child)) {
          return resumeDerivedNoOpExit();
        }
        const settled = await settleDerivedNoOpHost({
          worktree: this.projectRoot,
          slug,
          roundId: enteredExecution.roundId!,
          host: enteredExecution.target.child,
        });
        if (settled.kind === 'settled') {
          return resumeDerivedNoOpExit();
        }
        const body =
          `routed host ${enteredExecution.target.child} entry derived already complete: ${hostEntry.detail}\n` +
          'Outcome: derived-already-complete';
        await this.writeHaltMarker(`${body}\n`, 'needs-human');
        const prUrl = await this.surfaceRemediationPr(body);
        await this.emitLoopHalt(body, prUrl);
        return false;
      }
      case 'halted':
        await this.haltChildRegionRefusal(
          `routed host ${enteredExecution.target.child} entry halted: ${hostEntry.detail}`,
        );
        return false;
      case 'refused':
        await this.haltChildRegionRefusal(
          `routed host ${enteredExecution.target.child} entry refused: ${hostEntry.detail}`,
        );
        return false;
    }
    return assertNever(hostEntry);
  }

  private async renderChildCursorRefusal(
    cursor: Exclude<ActiveChildResolution, { kind: 'active' | 'no-child' }>,
  ): Promise<string> {
    switch (cursor.kind) {
      case 'divergent':
        return `child ${cursor.child} failed active-child check ${cursor.check}`;
      case 'repair-pending':
        return `child stack repair is pending for closed child ${cursor.repairChildren.join(', ')}`;
      case 'topology-unavailable': {
        const slug = this.featureSlug ?? this.featureDesc ?? 'feature';
        return formatStackCursorRefusal(
          this.projectRoot,
          slug,
          cursor.cause,
          `slice topology is unavailable while child state exists (${cursor.cause})`,
          cursor,
        );
      }
      case 'detached-head':
        return formatStackCursorRefusal(
          this.projectRoot,
          this.featureSlug ?? this.featureDesc ?? 'feature',
          'detached-head',
          'worktree is in detached HEAD while resolving the active child',
        );
      case 'git-error': {
        const slug = this.featureSlug ?? this.featureDesc ?? 'feature';
        return cursor.unreadableRef === undefined
          ? formatStackCursorRefusal(
              this.projectRoot,
              slug,
              'git-error',
              'git failed while resolving the active child cursor',
            )
          : `cannot read ${cursor.unreadableRef} while resolving the active child cursor`;
      }
    }
    return assertNever(cursor);
  }

  /** Delegate conductor lifecycle delivery to the shared engine owner. */
  private emitExecutionEvent(event: ConductorEvent): Promise<void> {
    return this.executionLifecycle.emit(this.stampGateTier(this.withActiveRegionChild(event)));
  }

  /** Stamp conductor-emitted gate outcomes with the run tier, preserving rebase provenance. */
  private stampGateTier(event: ConductorEvent): ConductorEvent {
    return withGateTier(event, this.haltState.complexity_tier);
  }

  /**
   * Region occurrences identify the cursor-selected child; feature-wide
   * occurrences remain intentionally unqualified, even while a leaf is active.
   */
  private withActiveRegionChild(event: ConductorEvent): ConductorEvent {
    if (this.activeRegionChild === undefined) return event;
    const belongsToRegion =
      ((event.type === 'step_started' ||
        event.type === 'step_completed' ||
        event.type === 'step_failed' ||
        event.type === 'step_interrupted' ||
        event.type === 'step_refused' ||
        event.type === 'gate_verdict') &&
        isRegionStep(event.step)) ||
      (event.type === 'kickback' && (isRegionStep(event.from) || isRegionStep(event.to))) ||
      (event.type === 'loop_halt' && event.step !== undefined && isRegionStep(event.step));
    return belongsToRegion ? { ...event, child: this.activeRegionChild } : event;
  }

  /** A width-one validation recheck is group-derived only in auto mode with a retained sibling. */
  private hasRetainedValidationSibling(step: StepName, state: ConductState): boolean {
    const group = getGroupForStep(step);
    return (
      this.mode === 'auto' &&
      group?.name === 'validation' &&
      group.members.some(
        (member) => member !== step && (state as Record<string, unknown>)[`${group.name}__${member}`] === 'done',
      )
    );
  }

  /**
   * Project the durable event ledger after a step closes. This is best-effort:
   * a missing or corrupt ledger must never alter that step's verdict.
   */
  private async emitFeatureCostSnapshot(tier?: ComplexityTier): Promise<void> {
    try {
      const rollup = await computeCostRollup(this.projectRoot);
      if ((rollup.readErrors ?? 0) > 0) return;
      await this.events.emit(toFeatureCostSnapshot(rollup, tier));
    } catch {
      // Per-step provider lines remain the record when the ledger cannot be read.
    }
  }

  /** Close every execution this conductor observed, without exposing step selection to callers. */
  private async closeOpenExecutions(): Promise<void> {
    await this.executionLifecycle.closeOpen();
  }

  /** Settle one harvested self-host attempt without touching another retry. */
  private async settleTranscriptAttempt(
    owner: TranscriptOwner,
    captureAttempt: TranscriptCaptureDispatchIdentity | undefined,
    outcome: TranscriptRetentionOutcome,
    auxiliaryMember?: string,
  ): Promise<void> {
    const runId = this.stepRunner.selfHostRunId?.();
    if (runId === undefined || captureAttempt === undefined) {
      await this.transcriptRetention.settle(owner, outcome);
      return;
    }
    await this.transcriptRetention.settleAttempt(
      {
        owner,
        runId,
        attempt: captureAttempt,
        ...(auxiliaryMember === undefined ? {} : { auxiliaryMember }),
      },
      outcome,
    );
  }

  /**
   * A terminal lifecycle event closes every captured auxiliary member using
   * the exact identities recorded at capture time.  The ordinary dispatch
   * identity is still settled explicitly first, so an event with no retained
   * capture index preserves the legacy path.
   */
  private async settleTranscriptTerminal(
    event: Extract<ConductorEvent, { type: 'step_completed' | 'step_failed' | 'step_interrupted' | 'step_refused' }>,
    owner = this.transcriptOwner(event.step, event.executionContext),
    captureAttempt = this.currentTranscriptCaptureAttempt(owner),
  ): Promise<void> {
    const outcome = transcriptTerminalOutcome(event);
    await this.settleTranscriptAttempt(owner, captureAttempt, outcome);
    const runId = this.stepRunner.selfHostRunId?.();
    if (runId !== undefined) await this.transcriptRetention.settleStepRun(owner, runId, outcome);
  }

  /**
   * Daemon ownership boundary: SIGTERM is process-scoped there, so its
   * coordinator invokes this rather than relying on a per-conductor listener.
   */
  async closeOpenExecutionsForShutdown(): Promise<void> {
    this.shutdownRequested = true;
    await this.closeOpenExecutions();
  }

  /**
   * Terminal serial-window exit: close the conductor-owned execution ledger
   * before making the HALT durable or announcing the halted loop.
   */
  private async haltSerialExecution(input: {
    reason: string;
    haltClass: Parameters<typeof writeHaltMarker>[2];
    persistState?: () => Promise<void>;
    surfaceRemediation?: boolean;
    loopHaltReason?: string;
  }): Promise<Awaited<ReturnType<Conductor['writeHaltMarker']>>> {
    await this.closeOpenExecutions();
    const haltWrite = await this.writeHaltMarker(input.reason + '\n', input.haltClass);
    await input.persistState?.();
    const prUrl = input.surfaceRemediation ? await this.surfaceRemediationPr(input.reason) : undefined;
    await this.emitLoopHalt(input.loopHaltReason ?? input.reason, prUrl);
    return haltWrite;
  }

  /**
   * Record a typed refusal without rewriting the step as a work failure. The
   * caller has already written the authoritative HALT marker through the
   * shared marker seam; this method owns only its state and spine effects.
   */
  private async recordStepRefusal(
    state: ConductState,
    step: StepName,
    kind: 'seal' | 'needs-human' | 'validation-verdict',
    reason: string,
    executionContext?: ExecutionContext,
  ): Promise<void> {
    await this.commitStateChanges(state, `record refused ${step} step`, {
      [step]: 'refused',
      last_step: step,
    });
    await this.emitExecutionEvent({
      type: 'step_refused',
      step,
      kind,
      reason,
      ...(executionContext === undefined ? {} : { executionContext }),
    });
  }

  /**
   * Terminal validation-group exit. The group opened `parallel:<entry>`, so a
   * member refusal is delivered while that window remains open, then the group
   * closes. Attribute the refusal to the member whose judgement ended the
   * attempt.
   * Attributing it to the fan-out entry step (whose own work decided nothing)
   * both mis-states the halt and leaves the judging validator unrefused.
   */
  private async recordGroupRefusal(input: {
    state: ConductState;
    groupStep: StepName;
    judgingStep: StepName;
    /** Members whose attempt this halt ended; defaults to the judging step. */
    refusedSteps?: readonly StepName[];
    /**
     * Admitted member scopes are keyed by member name.  A group decision is
     * deliberately later than member settlement, so terminal events must
     * retain this identity rather than falling back to the logical step.
     */
    executionContexts?: ReadonlyMap<string, ExecutionContext>;
    reason: string;
  }): Promise<void> {
    const refused = new Set<StepName>(input.refusedSteps ?? []);
    refused.add(input.judgingStep);
    const changes: Record<string, unknown> = { last_step: input.judgingStep };
    for (const step of refused) changes[step] = 'refused';
    await this.commitStateChanges(input.state, `record refused ${input.judgingStep} step`, changes);
    // A join can reject several admitted members.  Close every owned scope
    // exactly once; the lifecycle resolver suppresses stale/duplicate
    // terminals. Preserve the legacy single judging-step event when this
    // caller has no execution-aware member context.
    const contextSteps = [...refused].filter((step) => input.executionContexts?.has(step));
    for (const refusedStep of contextSteps.length > 0 ? contextSteps : [input.judgingStep]) {
      const executionContext = input.executionContexts?.get(refusedStep);
      await this.emitExecutionEvent({
        type: 'step_refused',
        step: refusedStep,
        kind: 'validation-verdict',
        reason: input.reason,
        ...(executionContext === undefined ? {} : { executionContext }),
      });
    }
    await this.emitExecutionEvent({
      type: 'parallel_failure',
      step: input.groupStep,
      branch: input.judgingStep,
      error: input.reason,
    });
  }

  /** Persist one terminal BUILD attempt without changing its caller-owned meaning. */
  private async recordBuildOutcome(input: {
    terminalOutcome: BuildTerminalOutcome;
    deliveredCaseIds: readonly string[];
    reason?: string;
    note?: string[];
    gate: string | null;
    rung: BuildOutcomeRung;
    treeBefore: string | null;
    treeAfter: string | null;
    resolvedBefore: number;
    resolvedAfter: number;
    headBefore: string | null;
    headAfter: string | null;
    outcomeStore: Awaited<ReturnType<typeof readBuildOutcome>>;
  }): Promise<void> {
    await writeBuildOutcomeBestEffort(this.projectRoot, {
      ...input.outcomeStore,
      records: [
        ...input.outcomeStore.records,
        {
          outcome: classifyBuildSettle({
            treeBefore: input.treeBefore,
            treeAfter: input.treeAfter,
            resolvedBefore: input.resolvedBefore,
            resolvedAfter: input.resolvedAfter,
          }),
          terminalOutcome: input.terminalOutcome,
          deliveredCaseIds: [...input.deliveredCaseIds],
          gate: input.gate,
          verdict: input.gate === null ? null : false,
          rung: input.rung,
          treeBefore: input.treeBefore,
          treeAfter: input.treeAfter,
          headBefore: input.headBefore,
          headAfter: input.headAfter,
          note: input.note,
          category: await resolveBuildOutcomeCategory(this.projectRoot, input.note),
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        },
      ],
    });
  }

  private featureSlug?: string;
  private rawOperatorParkBoundary?: () => Promise<boolean>;
  private operatorParkBoundary?: () => Promise<boolean>;
  private preemptionRequested?: () => boolean;
  private resume: boolean;
  private fromStep?: StepName;
  private mode: RunMode;
  private readonly finishPublication?: FinishPublicationCoordinator;
  private readonly performRebase: typeof performRebase;
  private config: HarnessConfig;
  private readonly legacyModelPolicy?: ProviderModelPolicy;
  private readonly providerExecution?: ProviderExecutionContext;
  private readonly effectiveDaemonConcurrency: number;
  private validationConcurrency: number;
  private projectRoot: string;
  private log?: (message: string) => void;
  private readonly surfacedRebaselineRefusals = new Set<string>();
  /**
   * A successful remediation navigation may deliberately reopen a DECIDE
   * artifact that the normal forward walk would otherwise fast-forward. This
   * ephemeral hand-off is set only after the matching operator grant accepts
   * that navigation, then cleared as the provider-dispatch boundary consumes
   * the grant. No durable artifact is written by the daemon.
   */
  private readonly remediationDecideReentryTargets = new Set<StepName>();
  /**
   * Existing-task remediation re-stages completed rows immediately before a
   * BUILD rewind. Preserve the D2 baseline from before that bookkeeping write
   * so re-completing the same rows cannot impersonate build progress.
   */
  /**
   * Pre-re-stage no-op baseline for the immediately following existing-task
   * BUILD rewind, keyed by the gate that will capture it. One producer
   * (planRemediation, before it re-stages) and one consumer
   * (captureKickbackToBuildContext). Keyed per gate because a mixed
   * prd_audit/as-built route captures once per participating gate, and every
   * one of them must bank the same pre-re-stage count — a gate that samples
   * the depressed post-re-stage count sees the next BUILD's re-completion of
   * those rows as progress on a byte-identical tree (Task 7, decision 9).
   */
  private readonly pendingNoOpBaselines = new Map<StepName, { treeHash: string | null; resolvedCount: number }>();
  private fullSuiteVerifier: Pick<FullSuiteVerifier, 'ensure' | 'inspect'> &
    Partial<Pick<FullSuiteVerifier, 'recordPreservation'>>;
  private readonly buildReviewEffectiveResolver?: CompletionContext['buildReviewEffectiveResolver'];
  private readonly buildReviewChargeEffect?: typeof chargeBuildReviewEffectInLedger;
  private readonly resolveFeatureCreationMutation: typeof resolveFeatureRemoteMutation;
  private readonly resolveShipDraftPublicationDependencies: typeof createShipDraftPublicationDependencies;
  private readonly shipDraftRemoteGit: typeof executeRemoteGit | undefined;
  private readonly postFinishRemoteMutation: GithubMutationExecutionContext | undefined;
  private retainedFullSuiteInspection: Awaited<ReturnType<FullSuiteVerifier['inspect']>> | undefined;
  /**
   * Set when the FINISH validation fence rejects test_suite: the next
   * test_suite dispatch must produce aggregate-basis evidence (the one full
   * run before SHIP in `changed` verification mode).
   */
  private testSuiteRequiresAggregate = false;
  private featureDesc?: string;
  private worktreeBranch?: string;
  private onCheckpoint: (step: StepName) => Promise<CheckpointResponse>;
  private onNavigate: (steps: NavigableStep[]) => Promise<StepName | null>;
  private verifyArtifacts: boolean;
  private daemon: boolean;
  private selfHost: boolean;
  private baseBranch?: string;
  private guardrails: SelfHostGuardrails;
  private readonly liveBoundaryCoordinator?: LiveBoundaryCoordinator;
  /** Reusable safety verdicts are valid only within one exact attempt identity. */
  private readonly safetyAttemptCache = new SafetyAttemptCache();
  /**
   * A self-host live-boundary violation observed at the END of a dispatch that
   * was ALREADY in flight, held until the next dispatch boundary.
   *
   * The boundary fingerprint is taken when a candidate is prepared and
   * re-verified in its teardown, so any concurrent change to the live checkout
   * or the operator's provider home — an unrelated interactive session, an
   * OAuth/credential refresh, an operator repairing a stale auth override —
   * lands INSIDE the window of a step that is already running. Throwing from
   * teardown discarded that step's completed result (the throw replaces the
   * invocation's return value), so a step that had genuinely succeeded was
   * reported as `failed` and its work redone on re-kick.
   *
   * Detection is unchanged and NOT weakened: the verdict is still computed on
   * exactly the same surfaces, and the run still halts. Only its ENFORCEMENT
   * POINT moves — from "retroactively fail the dispatch that already
   * finished" to "refuse the NEXT dispatch". A step therefore always concludes
   * on its own merits, and the new provider/config state is applied from the
   * next dispatch onward.
   */
  private pendingLiveBoundaryHalt?: string;
  /** Public shutdown closes admitted scopes and forbids later queue admission. */
  private shutdownRequested = false;
  /** Guards the one-time skill relink so it runs before the first build only. */
  /** Breadcrumb of the last step index reached in the main loop, for terminal-verdict diagnostics. */
  private _breadcrumb: { lastAdvancedStep?: string; exitIndex?: number; lastEventType?: string } = {};
  private sleep: (ms: number) => Promise<void>;
  private onReviewArtifacts: (step: StepName, files: string[]) => Promise<ArtifactReviewResult>;
  private onRecovery?: (step: StepName, isGating: boolean, context?: RecoveryContext) => Promise<RecoveryOption>;
  private onComplexityAssessment?: (recommended: ComplexityTier | null) => Promise<ComplexityTier>;
  /** Escalation function — see ConductorOptions.escalateBuildFailure. */
  private escalateBuildFailure: (opts: EscalateBuildFailureOpts) => Promise<EscalateBuildFailureResult>;
  /** gh CLI runner for owner identity resolution (plan-step stamping, Slice B D4). */
  private gh: GhRunner;
  /** git CLI runner for push-evidence verification (daemon false-ship guard). */
  private git: GitRunner;
  /** gh CLI runner for merged-PR guard (kickback/rebase entry checks, ADR-2026-07-09). */
  private runGh: GhRunner;
  /**
   * One-shot latch for the SHIP-phase-entry draft PR (`openShipDraftPr`). The
   * publisher itself is idempotent, but the latch keeps the whole SHIP phase to
   * a single push + `gh pr view` rather than repeating them at every SHIP step.
   */
  private shipDraftPrAttempted = false;
  /** Prevents repeat resume-clear work across dispatches in this process. */
  private resumeHaltStateClearAttempted = false;
  /** Stable identity of the draft opened at SHIP entry, retained until finish. */
  private shipDraftPrUrl: string | undefined;
  /** Strict merged-history verifier; injection is limited to hermetic tests. */
  private verifyMergedShipment?: (prUrl: string, slug: string) => Promise<VerifiedMergedPrResult>;
  /** Strict finish verifier; production defaults to evaluateShipmentEvidence. */
  private shipmentEvidence?: (input: ShipmentEvidenceInput) => Promise<ShipmentEvidenceResult>;
  /**
   * The most recent engine-native rebase outcome. The `rebase` step is special:
   * its gate verdict is computed by the native handler (not from a file
   * artifact), so `advanceTail` must NOT recompute/overwrite it. A
   * `conflict_halt` outcome here drives the loop to HALT.
   */
  private lastRebaseOutcome: RebaseOutcome | null = null;
  /** Timestamp captured before a rebase dispatch for stale-verdict reconciliation. */
  private rebaseDispatchStartedAtMs: number | undefined;
  private lastRebaseSealError: string | null = null;

  /**
   * Injected command runner for the acceptance_specs RED-evidence self-heal
   * (Task 9). See `ConductorOptions.acceptanceRedExec`.
   */
  private acceptanceRedExec: (command: string, cwd: string) => Promise<unknown>;

  /**
   * Epoch ms captured immediately before the current dispatch's generic
   * stepRunner.run() call, cleared in the same `finally` once the dispatch
   * returns. Threaded into `completionCtx` as `attemptStartedAt` so the
   * verdict-freshness gate (Task 1, session-fresh-verdict-artifacts) can
   * require the verdict artifact to be rewritten by THIS attempt, not just
   * reused from a stale mtime that predates it. `undefined` outside an
   * in-flight dispatch (resume/backstop/idle completionCtx calls).
   */
  private currentAttemptStartedAt: number | undefined;

  /**
   * Identity of the current generic dispatch. Minted once here and passed
   * into the dispatch as `StepRunOptions.runId`, where it becomes the
   * provider-lifecycle `attempt.id` (adr-2026-08-25-engine-stamped-ship-tail-
   * verdict-run-identity D1) — so the lifecycle id, the verdict sidecar stamp,
   * and every identity reader share one value instead of two authorities.
   * Cleared alongside currentAttemptStartedAt after the dispatch completion
   * check.
   */
  private currentRunId: string | undefined;

  /** Step whose admitted attempt currently owns any terminal halt. */
  private dispatchingStep: StepName | undefined;

  /**
   * Set when a recorded prd-audit finding could not be projected into the
   * verdict artifact (D8). Consumed once by `routeCurrentPrdAudit`, which
   * turns it into a named blocking route.
   */
  private prdAuditProjectionRefusal: string | undefined;

  /** Freshly loaded at the pre-audit boundary for both serial and group paths. */
  private prdWideningReviewContext: StepRunOptions['prdWideningReviewContext'];

  /**
   * BLOCKED rows that authorized as-built remediation laps. They become
   * durable only after the rebuilt as-built gate returns a successful verdict,
   * so the record never calls an unverified planned repair completed.
   */
  private readonly pendingAsBuiltRemediationFindings = new Map<string, RecordedAsBuiltRemediationFinding>();

  private async reloadPendingAsBuiltRemediationFindings(): Promise<string | undefined> {
    const ledger = await readKickbackLedger(this.projectRoot);
    if (isUnreadableKickbackLedger(ledger)) return 'kickback ledger is unreadable';
    for (const finding of ledger.pendingAsBuiltRemediationFindings ?? []) {
      this.pendingAsBuiltRemediationFindings.set(finding.finding, finding);
    }
    return undefined;
  }

  private async persistPendingAsBuiltRemediationFindings(): Promise<void> {
    await updateKickbackLedger(this.projectRoot, (ledger) => ({
      ledger: {
        ...ledger,
        pendingAsBuiltRemediationFindings: [...this.pendingAsBuiltRemediationFindings.values()],
      },
      result: undefined,
    }));
  }

  private async clearPendingAsBuiltRemediationFindings(): Promise<void> {
    await updateKickbackLedger(this.projectRoot, (ledger) => {
      const { pendingAsBuiltRemediationFindings: _pending, ...cleared } = ledger;
      return { ledger: cleared, result: undefined };
    });
  }

  private async projectPendingAsBuiltRemediationFindings(): Promise<string | undefined> {
    const unreadable = await this.reloadPendingAsBuiltRemediationFindings();
    if (unreadable) return unreadable;
    const stored = await readAsBuiltVerdict(this.projectRoot);
    if (stored.kind !== 'present') {
      // A runner-success-only flow (notably verification-off unit fixtures)
      // has no authoritative as-built result to settle.  With no accepted
      // repair awaiting projection, that is a no-op rather than a failed
      // projection; a pending repair still fails closed below.
      if (stored.kind === 'absent' && this.pendingAsBuiltRemediationFindings.size === 0) return undefined;
      return stored.kind === 'unreadable'
        ? `as-built verdict artifact could not be read for recorded-findings projection: ${stored.reason}`
        : 'as-built verdict artifact is absent for recorded-findings projection';
    }
    // Every authoritative gate pass closes history, including a delivered
    // PLAN_GAP. Pending display findings are independent of this settlement.
    // A blocked verdict (even one that restates resolved cases) must continue
    // through ordinary remediation and never derives approval from the store.
    if (
      stored.value.verdict.verdict === 'APPROVED' ||
      stored.value.verdict.verdict === 'APPROVED WITH DRIFT NOTES' ||
      (stored.value.verdict.verdict === 'PLAN_GAP' && stored.value.verdict.outcomeDelivered)
    ) {
      const feature = await resolveBuildReviewFeatureIdentity(this.projectRoot);
      // Legacy in-memory fixtures can exercise gate routing without a Git
      // feature identity. Production remediation always has one; absent
      // identity here leaves the historical gate behavior unchanged.
      if (feature) {
        const store = new RemediationCaseStore(this.projectRoot, {
          version: 'v1',
          repository: feature.repository,
          feature: feature.feature,
        });
        const settled = await store.mutate(async (caseState) => {
          const result = resolveOpenAsBuiltCases(caseState);
          return { value: undefined, nextState: result.state };
        });
        if (!settled.ok) return `remediation case store write fault while resolving as-built cases: ${settled.reason}`;
        await drainRemediationCaseOutbox(store, async (event) => this.events.emitOrThrow(event));
      }
    }
    if (this.pendingAsBuiltRemediationFindings.size === 0) return undefined;
    const recordedFindings: RecordedAsBuiltFinding[] = [...this.pendingAsBuiltRemediationFindings.values()].map(
      (finding) => ({
        id: finding.finding,
        class: finding.class,
        ...(finding.reference ? { reference: finding.reference } : {}),
        summary: finding.summary,
        outcome: finding.outcome,
      }),
    );
    try {
      await persistAsBuiltVerdict(this.projectRoot, stored.value.verdict, {
        attemptId: stored.value.attemptId,
        codeStamp: stored.value.codeStamp,
        policy: stored.value.policy,
        recordedFindings,
      });
    } catch (error) {
      return `as-built typed verdict could not record remediation findings: ${error instanceof Error ? error.message : String(error)}`;
    }
    await this.clearPendingAsBuiltRemediationFindings();
    this.pendingAsBuiltRemediationFindings.clear();
    return undefined;
  }

  /** Atomically record accepted as-built reconciliation before BUILD can dispatch. */
  private async recordAsBuiltReconciliationResults(
    results: readonly AsBuiltReconciliationResult[],
  ): Promise<string | undefined> {
    if (results.length === 0) return undefined;
    const feature = await resolveBuildReviewFeatureIdentity(this.projectRoot);
    if (!feature) return undefined;
    const store = new RemediationCaseStore(this.projectRoot, {
      version: 'v1',
      repository: feature.repository,
      feature: feature.feature,
    });
    await drainRemediationCaseOutbox(store, async (event) => this.events.emitOrThrow(event));
    const written = await store.mutate(async (caseState) => {
      const recorded = recordAsBuiltReconciliation(caseState, { results });
      return { value: undefined, nextState: recorded.state };
    });
    if (!written.ok) return `remediation case store write fault: ${written.reason}`;
    await drainRemediationCaseOutbox(store, async (event) => this.events.emitOrThrow(event));
    return undefined;
  }

  /** Project admitted, repair-bearing as-built dispositions into case-store results. */
  private asBuiltReconciliationResults(
    dispositions: readonly AcceptedRemediationPlanDisposition[],
    findings: ReadonlyMap<string, RecordedAsBuiltRemediationFinding>,
    attemptId: string | undefined,
    existingTaskIdsByFindingId: ReadonlyMap<string, readonly string[]>,
    appendedTaskIdsByFindingId: ReadonlyMap<string, readonly string[]> | undefined,
  ): AsBuiltReconciliationResult[] {
    return dispositions.flatMap((disposition): AsBuiltReconciliationResult[] => {
      if (
        disposition.reference.kind !== 'as-built-finding' ||
        disposition.disposition === 'halt' ||
        !disposition.reconciliation
      )
        return [];
      const finding = findings.get(disposition.reference.id);
      if (finding === undefined) return [];
      const repairTaskIds =
        disposition.disposition === REMEDIATION_EXISTING_TASK_DISPOSITION
          ? existingTaskIdsByFindingId.get(disposition.reference.id)
          : appendedTaskIdsByFindingId?.get(disposition.reference.id);
      if (repairTaskIds === undefined) return [];
      return [
        {
          source: {
            findingId: finding.finding,
            attemptId: attemptId ?? this.currentRunId ?? 'unknown-attempt',
            class: finding.class,
            ...(finding.reference === undefined ? {} : { reference: finding.reference }),
            summary: finding.summary,
          },
          relation: disposition.reconciliation.relation,
          reason: disposition.reconciliation.reason,
          ...(disposition.reconciliation.priorCaseId === undefined
            ? {}
            : { priorCaseId: disposition.reconciliation.priorCaseId }),
          repairTaskIds,
        },
      ];
    });
  }

  /** Persist terminal DESIGN/planner outcomes before their needs-human halt. */
  private async recordAsBuiltNeedsHumanFindings(
    findings: readonly AsBuiltCaseFinding[],
    reason: string,
  ): Promise<string | undefined> {
    if (findings.length === 0) return undefined;
    const feature = await resolveBuildReviewFeatureIdentity(this.projectRoot);
    if (!feature) return undefined;
    const store = new RemediationCaseStore(this.projectRoot, {
      version: 'v1',
      repository: feature.repository,
      feature: feature.feature,
    });
    await drainRemediationCaseOutbox(store, async (event) => this.events.emitOrThrow(event));
    const written = await store.mutate(async (caseState) => {
      const recorded = recordAsBuiltNeedsHuman(caseState, { findings, reason });
      return { value: undefined, nextState: recorded.state };
    });
    if (!written.ok) return `remediation case store write fault: ${written.reason}`;
    await drainRemediationCaseOutbox(store, async (event) => this.events.emitOrThrow(event));
    return undefined;
  }

  /**
   * Optional rate-limit episode coordinator (Task 10). When active, coordinates
   * deadline-aware backoff during rate-limit waits. May be undefined (graceful
   * fallback to bare sleep).
   */
  private rateLimitEpisode: RateLimitEpisode | undefined;
  private readOnlyReviewCapabilities: Readonly<Record<string, ReadOnlyReviewCapability>> | undefined;

  /**
   * Task 22: Optional callback to register in-flight wait AbortControllers with
   * the daemon-level SIGTERM handler.
   */
  private registerAbortController: ((controller: AbortController) => void) | undefined;
  /** Process termination boundary; defaults to Node's real process exit. */
  private exitProcess: (code: number) => void;

  /**
   * Durable engine state for task evidence tracking (sidecar JSON).
   * Loaded at the start of run() and written back when gates change evidence counts.
   */
  private taskEvidence: TaskEvidence | null = null;

  /**
   * Resolve the intake `sourceRef` (`owner/repo#N`) for this feature from its
   * committed `.docs/intake/<plan-stem>.md` marker. Returns undefined for a
   * hand-authored spec, an unresolvable plan, or any read failure — every
   * consumer treats undefined as "no issue linkage" and no-ops.
   *
   * Shared by the finish-time repair and the SHIP-adoption presentation repair,
   * so both derive the ref from exactly one place.
   */
  private async resolveIntakeSourceRef(
    featureDesc: string | undefined,
    planPath: string | undefined,
  ): Promise<string | undefined> {
    if (!featureDesc || !planPath) return undefined;
    try {
      const stem = planStem(planPath);
      const intake = await resolveFeatureArtifact(
        worktreeManifestSource(this.projectRoot),
        stem,
        'intake',
        async () => [`.docs/intake/${stem}.md`],
      );
      const intakePath = intake.paths.find((path) => intake.origin === 'legacy' || !intake.missing.includes(path));
      const intakeContent =
        intakePath === undefined ? null : await readFile(join(this.projectRoot, intakePath), 'utf-8').catch(() => null);
      return parseIntakeSourceRef(intakeContent);
    } catch (error) {
      if (error instanceof MalformedFeatureManifestError) throw error;
      // Intake marker read failed — no source ref (no-op in every repair).
      return undefined;
    }
  }

  /**
   * Best-effort `## Test evidence` line for a floored PR body, derived from
   * `.pipeline/task-status.json`. Undefined on any error — the floor then omits
   * the section entirely. Also undefined when ZERO tasks are complete: the floor
   * must never assert completion that did not happen (three merged PRs shipped
   * "- [x] 0/16 plan tasks completed").
   */
  private async resolveFloorTestEvidenceLine(): Promise<string | undefined> {
    try {
      const statusPath = join(this.projectRoot, '.pipeline/task-status.json');
      const raw = await readFile(statusPath, 'utf-8');
      const parsed = JSON.parse(raw) as unknown;
      const tasks = normalizeTasks(parsed);
      if (tasks.length === 0) return undefined;
      const completed = tasks.filter((t) => t.status === 'completed' || t.status === 'skipped').length;
      return completed > 0
        ? `${completed}/${tasks.length} plan tasks completed with evidence-gated commits`
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Repair the retained SHIP PR's presentation at ADOPTION time, so the first
   * SHIP-phase step that consumes it sees a real implementation PR rather than a
   * `needs-remediation` halt placeholder.
   *
   * `openShipDraftPr` adopts whatever OPEN PR already exists for the branch. A
   * feature that halted earlier has one: the reconciliation placeholder. Every
   * presentation repair used to be bound to the `finish` step, so any SHIP step
   * scheduled before finish — including a config-declared custom step — was
   * handed the placeholder and could only refuse.
   *
   * ADVISORY, exactly like `openShipDraftPr`: never throws, one log line per
   * outcome. Idempotent — the finish-time repair still runs and re-running the
   * mechanics on an already-repaired PR issues no mutations.
   */
  private async makeRetainedShipPrPresentable(
    prUrl: string,
    state: ConductState,
    consumerStep: StepName | undefined,
  ): Promise<void> {
    const log = this.log ?? console.warn;
    try {
      // The normal retained draft has no halt presentation. Probe that common
      // case before deriving remote publication authority: a branch lookup is
      // a read path, so an N=1 lookup must not reach Git merely to discover
      // that there is nothing to repair.
      const initial = await makeRetainedPrPresentable({
        gh: this.gh,
        cwd: this.projectRoot,
        prUrl,
        featureDesc: state.feature_desc,
        branch: state.worktree_branch,
        log,
      });
      if (initial === 'not-halt-pr' || initial === 'gh-unavailable') return;

      let planPath: string | undefined;
      try {
        planPath = await resolveFeaturePlanPath(this.projectRoot, state.feature_desc);
      } catch {
        planPath = undefined;
      }
      const sourceRef = await this.resolveIntakeSourceRef(state.feature_desc, planPath);
      const haltReason = await readFile(join(this.projectRoot, '.pipeline/halt-user-input-required'), 'utf-8').catch(
        () => null,
      );
      // Retained-PR adoption is a live presentation mutation, so construct a
      // fresh guard from this feature's committed ownership before handing the
      // repair its transport. An absent provenance boundary remains a refusal
      // inside the advisory repair; it never re-enables raw gh writes.
      const publication = await this.resolveShipDraftPublicationDependencies({
        cwd: this.projectRoot,
        branch: state.worktree_branch,
        baseBranch: this.baseBranch,
        featureDesc: state.feature_desc,
        prUrl,
        git: this.git,
        gh: this.gh,
      });

      const outcome = await makeRetainedPrPresentable({
        gh: this.gh,
        operations: publication?.operations,
        cwd: this.projectRoot,
        prUrl,
        sourceRef,
        featureDesc: state.feature_desc,
        branch: state.worktree_branch,
        haltReason,
        testEvidenceLine: await this.resolveFloorTestEvidenceLine(),
        log,
      });

      // 'not-halt-pr' is the ordinary case and 'gh-unavailable' already logged
      // its own line — only a repair that actually ran is worth reporting.
      if (outcome === 'repaired' || outcome === 'partial') {
        log(
          `[ship-draft-pr] retained PR ${prUrl} presentation repair: ${outcome} ` +
            `(before first SHIP consumer '${consumerStep ?? 'unknown'}')`,
        );
      }
    } catch (err) {
      log(`[ship-draft-pr] retained PR presentation repair failed for ${prUrl} (advisory): ${err}`);
    }
  }

  /**
   * Copy the originating issue's criticality (`priority: <band>`) labels onto
   * the implementation PR, so a reviewer scanning the PR list sees the same
   * urgency the daemon dispatched on without opening the linked issue.
   *
   * ADVISORY, exactly like the presentation repair above: never throws, and a
   * feature with no intake linkage simply no-ops. Idempotent — re-entering SHIP
   * re-applies labels the PR already carries, which GitHub accepts unchanged.
   */
  private async mirrorShipPrCriticalityLabels(prUrl: string, state: ConductState): Promise<void> {
    const log = this.log ?? console.warn;
    try {
      let planPath: string | undefined;
      try {
        planPath = await resolveFeaturePlanPath(this.projectRoot, state.feature_desc);
      } catch {
        planPath = undefined;
      }
      const sourceRef = await this.resolveIntakeSourceRef(state.feature_desc, planPath);
      // The label write targets the PR, so provenance must be bound to the PR:
      // without `prUrl` it binds to the branch ref and the owner gate refuses
      // every mirror as `invalid-target`.
      const publication = await this.resolveShipDraftPublicationDependencies({
        cwd: this.projectRoot,
        branch: state.worktree_branch,
        baseBranch: this.baseBranch,
        featureDesc: state.feature_desc,
        prUrl,
        git: this.git,
        gh: this.gh,
        events: this.events,
      });
      await mirrorIssueCriticalityLabels({
        gh: this.gh,
        operations: publication?.operations,
        cwd: this.projectRoot,
        prUrl,
        sourceRef,
        log,
      });
    } catch (err) {
      log(`[pr-criticality] mirroring failed for ${prUrl} (advisory): ${err}`);
    }
  }

  /**
   * adr-2026-08-03 D10: a BUILD attempt that settled `completed` but left
   * work uncommitted has its work committed by the engine, before the
   * completion predicate and the task-progress accounting observe the tree,
   * so the attempt's work counts instead of costing a retry. A clean tree
   * (or an absent/indeterminate probe) is a no-op. A failed commit leaves
   * the tree as it was; the caller surfaces the reason on the existing
   * dirty-tree miss.
   */
  private async commitSettledBuildWork(
    state: ConductState,
    attempt: number,
    emit: (event: ConductorEvent) => Promise<void>,
  ): Promise<UncommittedBuildWorkCommitResult | null> {
    const paths = await uncommittedPathsOrNull(await this.completionCtx(state));
    if (!paths) return null;
    const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
    const result = await commitUncommittedBuildWork({
      projectRoot: this.projectRoot,
      git: this.git,
      paths,
      attempt,
      ...(slug === undefined ? {} : { slug }),
    });
    await emit({
      type: 'build_uncommitted_work',
      step: 'build',
      attempt,
      paths,
      taskIds: result.taskIds,
      outcome: result.kind,
      ...(result.kind === 'committed' ? { sha: result.sha } : { reason: result.reason }),
    });
    return result;
  }

  /**
   * The CompletionContext handed to every gate evaluation. `getHeadSha` feeds
   * the manual_test whitewash guard (#367); it resolves the worktree's real
   * HEAD and returns null (never throws) when there is no usable repo, which
   * makes the guard fail open outside real runs. `daemon` and `isHeadPushed`
   * feed the finish predicate for daemon false-ship guard (ADR-2026-07-06).
   */
  private async completionCtx(state: ConductState): Promise<CompletionContext> {
    // For the build predicate, resolve the plan file to pass into the context.
    // Scoped to THIS feature (#407): `.docs/plans/` is shared across in-flight
    // features by design, so an unscoped glob's first entry can be another
    // feature's plan — whose tasks then poison task-status.json and fail the
    // gate forever. resolveFeaturePlanPath prefers the engine-recorded path,
    // then the plan named after `feature_desc`, then a single plan; on true
    // ambiguity it returns undefined and the gate fails closed.
    let planPath: string | undefined;
    try {
      planPath = await resolveFeaturePlanPath(this.projectRoot, state.feature_desc);
    } catch {
      // Plan file resolution failed — let the predicate handle missing plan
      planPath = undefined;
    }

    // Presentation writes are scoped to the retained PR, not the branch ref
    // used for publication. Resolve the guard at repair time because the PR
    // identity is the authorization target and may change across a re-entry.
    const repairFinishPr = async (prUrl: string, opts: { mode?: 'capture-only' | 'full' } = {}): Promise<void> => {
      const publication = await this.resolveShipDraftPublicationDependencies({
        cwd: this.projectRoot,
        branch: state.worktree_branch ?? this.worktreeBranch,
        baseBranch: this.baseBranch,
        featureDesc: state.feature_desc ?? this.featureDesc,
        prUrl,
        git: this.git,
        gh: this.gh,
      });
      await createFinishPresentationRepair({
        projectRoot: this.projectRoot,
        gh: this.gh,
        operations: publication?.operations,
        log: this.log,
      })({ prUrl, state, mode: opts.mode });
    };

    const [routedRound, routedVerifyGreen] = await Promise.all([
      this.routedRoundForActiveChild(state),
      (async () => {
        try {
          const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
          if (!slug) return undefined;
          const cursor = await this.resolveActiveChild(this.projectRoot, slug);
          const execution = resolveExecutionChild(cursor, slug);
          if (execution?.source !== 'routed-host' || execution.roundId === undefined) return undefined;
          // A routed leaf takes ordinary acceptance_specs (it never closes, so
          // verify-green never runs for it); its ordinary predicate applies.
          if (execution.target.isLeaf) return undefined;
          const headSha = await currentCommitSha(this.projectRoot);
          // Routed completion must never fall through to the legacy RED
          // predicate.  Supply the expected identity even when the recorded
          // verification result is absent, stale, or refused; artifacts.ts
          // then rejects that exact failure closed.
          return headSha ? { roundId: execution.roundId, host: execution.target.child, headSha } : undefined;
        } catch {
          return undefined;
        }
      })(),
    ]);

    return {
      ...(this.activeRegionChild === undefined ? {} : { activeChild: this.activeRegionChild }),
      ...(routedRound === undefined ? {} : { routedRound }),
      ...(routedVerifyGreen === undefined ? {} : { routedVerifyGreen }),
      sessionStartedAt: state.session_started_at,
      attemptStartedAt: this.currentAttemptStartedAt,
      attemptRunId: this.currentRunId,
      featureDesc: state.feature_desc,
      config: this.config,
      getHeadSha: () => currentCommitSha(this.projectRoot),
      worktreeStatus: async () => {
        try {
          const { stdout } = await this.git(['status', '--porcelain', '--untracked-files=all'], {
            cwd: this.projectRoot,
          });
          return stdout;
        } catch {
          return null;
        }
      },
      shipmentEvidence: this.shipmentEvidence,
      daemon: this.daemon,
      isHeadPushed: async () => {
        if (!this.projectRoot) return null;
        try {
          return await headPushedToUpstream(this.git, this.projectRoot);
        } catch {
          // Log error, return null (indeterminate)
          return null;
        }
      },
      projectRoot: this.projectRoot,
      planPath,
      git: makeGitRunner(this.projectRoot),
      gh: this.gh,
      buildReviewEffectiveResolver: this.buildReviewEffectiveResolver,
      repairFinishPr,
      fullSuiteInspect: async () => {
        const retained = this.retainedFullSuiteInspection;
        this.retainedFullSuiteInspection = undefined;
        return retained ?? this.fullSuiteVerifier.inspect(this.fullSuiteVerifyOptions());
      },
      unverifiedDoneWhenNudgeSpent: await this.unverifiedDoneWhenNudgeSpent(state),
      buildPreCheck: () => this.buildPreCheckMissReason(),
    };
  }

  /**
   * BUILD's configured `test_suite.pre_check` (adr-2026-08-01 D11). A PASS is
   * held for the HEAD it ran at, so re-evaluating completion at that HEAD does
   * not re-run it; a failure is never held.
   */
  private async buildPreCheckMissReason(): Promise<string | null> {
    const testSuite = this.config.test_suite;
    if (testSuite?.pre_check === undefined) return null;
    const head = await currentCommitSha(this.projectRoot);
    if (head !== null && head === this.buildPreCheckPassHead) return null;
    const miss = await runBuildPreCheck(this.projectRoot, testSuite);
    if (miss === null && head !== null) this.buildPreCheckPassHead = head;
    return miss;
  }

  /**
   * Durable BUILD-lap identity for the unverified Done-when nudge. The
   * feature-run stamp survives restarts and the durable kickback total advances
   * on every route back into BUILD.
   */
  private async unverifiedDoneWhenNudgeLapKey(state: ConductState): Promise<string> {
    const ledger = await readKickbackLedger(this.projectRoot);
    const kickbackCount = Object.values(ledger.gates).reduce((total, gate) => total + gate.cumulative, 0);
    return `${state.run_started_at ?? state.session_started_at ?? 'unknown'}:${kickbackCount}`;
  }

  /** Durable once-per-BUILD-lap nudge marker; engine-state is the restart seam. */
  private async unverifiedDoneWhenNudgeSpent(state: ConductState): Promise<boolean> {
    const key = await this.unverifiedDoneWhenNudgeLapKey(state);
    const read = await createEngineStateStore(join(this.projectRoot, '.pipeline', 'engine-state.json')).read();
    if (!read.ok) return false;
    const laps = read.value.unverifiedDoneWhenNudges;
    return (
      typeof laps === 'object' &&
      laps !== null &&
      !Array.isArray(laps) &&
      (laps as Record<string, unknown>)[key] === true
    );
  }

  private async recordUnverifiedDoneWhenNudge(state: ConductState): Promise<void> {
    const key = await this.unverifiedDoneWhenNudgeLapKey(state);
    const store = createEngineStateStore(join(this.projectRoot, '.pipeline', 'engine-state.json'));
    const result = await store.update((current) => ({
      ...current,
      unverifiedDoneWhenNudges: {
        ...(typeof current.unverifiedDoneWhenNudges === 'object' &&
        current.unverifiedDoneWhenNudges !== null &&
        !Array.isArray(current.unverifiedDoneWhenNudges)
          ? current.unverifiedDoneWhenNudges
          : {}),
        [key]: true,
      },
    }));
    if (!result.ok) throw new Error(`Failed to persist unverified Done-when nudge (${result.kind}): ${result.message}`);
  }

  /**
   * Stamps the engine-owned run identity and makes a best-effort failure
   * observable at the engine seam. Provider output is never an identity
   * source: the only value accepted here is the id minted for this dispatch.
   */
  private async stampVerdictRunIdentity(step: StepName, runId: string | undefined): Promise<void> {
    if (!resolveGateCodeValidityConfig(this.config).enabled) return;

    const sidecarPath: Partial<Record<StepName, string>> = {
      manual_test: MANUAL_TEST_CODE_STAMP,
      prd_audit: PRD_AUDIT_CODE_STAMP,
      architecture_review_as_built: ARCHITECTURE_REVIEW_AS_BUILT_CODE_STAMP,
    };
    const path = sidecarPath[step];
    if (!path || !runId) return;

    await stampGateRunIdentity(this.projectRoot, step, runId);

    try {
      const marker: unknown = JSON.parse(await readFile(join(this.projectRoot, path), 'utf8'));
      if (
        marker !== null &&
        typeof marker === 'object' &&
        !Array.isArray(marker) &&
        (marker as { runId?: unknown }).runId === runId
      ) {
        return;
      }
    } catch {
      // The writer is deliberately best-effort. The warning below makes a
      // missing/corrupt sidecar visible without turning it into a dispatch failure.
    }

    (this.log ?? console.warn)(
      `warning: ${step} verdict run-id sidecar ${path} could not be stamped for this dispatch; treating the verdict as unstamped.`,
    );
  }

  /**
   * D3's post-dispatch write handshake. A run-id sidecar is durable proof of
   * which dispatch settled, but cannot by itself prove that the report was
   * rewritten: stamping an untouched prior-lap report would otherwise bless
   * it. Require both the declared report's write time and its settled sidecar.
   *
   * This is intentionally a conductor seam rather than a completion predicate;
   * it runs before a predicate or any routing reader can inspect report text.
   */
  private async verdictDispatchHandshake(
    step: StepName,
    expectedRunId: string | undefined,
    dispatchStartedAt: number | undefined,
    dispatchOutput?: string,
  ): Promise<CompletionResult | undefined> {
    if (step !== 'manual_test' && step !== 'prd_audit' && step !== 'architecture_review_as_built') return undefined;

    try {
      if (step === 'prd_audit') {
        const absentReason =
          `prd_audit dispatch ${expectedRunId ?? 'current attempt'} produced no verdict; ` +
          `expected terminal typed output ${PRD_AUDIT_VERDICT_PATH}`;
        if (dispatchOutput?.startsWith('structured-result-rejected:')) {
          const diagnostics = dispatchOutput.slice('structured-result-rejected:'.length).trim();
          return {
            done: false,
            routeClass: 'absent',
            retrySignal: 'structured-result-rejected',
            reason: `${absentReason}; incomplete judgment${diagnostics ? `: ${diagnostics}` : ''}`,
          };
        }
        if (dispatchOutput === 'structured-result-missing') {
          return { done: false, routeClass: 'absent', retrySignal: 'structured-result-missing', reason: absentReason };
        }
        const current = await readCurrentPrdAuditVerdict(this.projectRoot, {
          attemptRunId: expectedRunId,
          config: this.config,
          git: this.prdAuditGit(),
          // The dispatch just wrote this verdict. The handshake verifies its
          // run identity and completeness; code-validity is for later reuse.
          skipCodeValidity: true,
        });
        if (current.kind !== 'present') {
          const staleRunIdentity = current.kind === 'invalidated' && current.identity.staleRunIdentity;
          return {
            done: false,
            routeClass: 'absent',
            retrySignal: staleRunIdentity ? 'stale-run-identity' : 'structured-result-missing',
            verdictFreshness: {
              artifact: join(this.projectRoot, PRD_AUDIT_VERDICT_PATH),
              floorSource: 'run-identity',
              outcome: 'stale_invalidated',
              fresh: false,
            },
            reason: `${absentReason}: ${current.reason}`,
          };
        }
        if (!current.value.complete) {
          return {
            done: false,
            routeClass: 'absent',
            retrySignal: 'structured-result-rejected',
            reason: `${absentReason}; incomplete judgment: ${current.value.diagnostics.join('; ')}`,
          };
        }
        return undefined;
      }
      if (step === 'architecture_review_as_built') {
        const absentReason =
          `architecture_review_as_built dispatch ${expectedRunId ?? 'current attempt'} produced no verdict; ` +
          `expected terminal typed output ${AS_BUILT_VERDICT_PATH}`;
        // A rejected structured result persisted nothing; record the
        // rejection (and its named field) as its own absent outcome rather
        // than a generic missing file or a prior lap's verdict.
        if (dispatchOutput?.startsWith('structured-result-rejected:')) {
          const diagnostics = dispatchOutput.slice('structured-result-rejected:'.length).trim();
          return {
            done: false,
            routeClass: 'absent',
            retrySignal: 'structured-result-rejected',
            reason: `${absentReason}; structured result rejected${diagnostics ? `: ${diagnostics}` : ''}`,
          };
        }
        if (dispatchOutput === 'structured-result-missing') {
          return { done: false, routeClass: 'absent', retrySignal: 'structured-result-missing', reason: absentReason };
        }
        const stored = await readAsBuiltVerdict(this.projectRoot);
        if (stored.kind !== 'present') {
          const absence =
            stored.kind === 'absent'
              ? 'artifact is missing'
              : stored.kind === 'prior-version'
                ? `artifact has prior contract version ${stored.version}; a fresh ${AS_BUILT_VERDICT_CONTRACT_VERSION} verdict is required`
                : stored.reason;
          return {
            done: false,
            routeClass: 'absent',
            retrySignal: 'structured-result-missing',
            reason: `${absentReason}: ${absence}`,
          };
        }
        if (expectedRunId !== undefined && stored.value.attemptId !== expectedRunId) {
          return {
            done: false,
            routeClass: 'absent',
            retrySignal: 'stale-run-identity',
            verdictFreshness: {
              artifact: join(this.projectRoot, AS_BUILT_VERDICT_PATH),
              floorSource: 'run-identity',
              outcome: 'stale_invalidated',
              fresh: false,
            },
            reason:
              `${absentReason}; ${AS_BUILT_VERDICT_PATH} was produced by run ` +
              `${stored.value.attemptId}, not the current run ${expectedRunId}`,
          };
        }
        return undefined;
      }
      const files = await findArtifactFilesForStep(this.projectRoot, step);
      const identities = await verdictProducedByRun(this.projectRoot, step, expectedRunId, this.config);
      const sidecarPath: Partial<Record<StepName, string>> = {
        manual_test: MANUAL_TEST_CODE_STAMP,
        prd_audit: PRD_AUDIT_CODE_STAMP,
        architecture_review_as_built: ARCHITECTURE_REVIEW_AS_BUILT_CODE_STAMP,
      };
      const marker = sidecarPath[step] ?? `${step} verdict sidecar`;
      const foundRunId =
        identities.state === 'stale-run-identity'
          ? identities.foundRunId
          : identities.state === 'match' || identities.state === 'invalidated-code-stamp'
            ? identities.runId
            : 'unstamped';
      const failures: string[] = [];
      const artifactMtimes: number[] = [];

      if (files.length === 0) {
        failures.push(`${(STEP_ARTIFACT_GLOBS[step] ?? []).join(', ') || step} is missing`);
      }

      for (const file of files) {
        let mtimeMs: number | undefined;
        try {
          mtimeMs = (await stat(file)).mtimeMs;
        } catch {
          failures.push(`${relative(this.projectRoot, file)} is missing`);
          continue;
        }
        artifactMtimes.push(mtimeMs);
        // Match the established per-attempt freshness tolerance: common
        // filesystems round an immediate write down slightly, but a prior
        // lap remains far outside this narrow window.
        if (dispatchStartedAt !== undefined && mtimeMs < dispatchStartedAt - VERDICT_FRESHNESS_FS_TOLERANCE_MS) {
          failures.push(
            `${relative(this.projectRoot, file)} is stale (found mtime ${new Date(mtimeMs).toISOString()})`,
          );
        }
      }

      // A manual-test report can carry the current run stamp even when the
      // agent did not write results during this dispatch (the engine stamps
      // its sidecar at settle). Describe that absence directly instead of
      // misclassifying the old report as an identity failure. Preserve the
      // identity facets only when the sidecar actually names another run.
      const identityMismatch =
        identities.state === 'stale-run-identity' || identities.state === 'invalidated-code-stamp';
      const everyArtifactPredatesDispatch =
        dispatchStartedAt !== undefined &&
        artifactMtimes.length === files.length &&
        artifactMtimes.length > 0 &&
        artifactMtimes.every((mtimeMs) => mtimeMs < dispatchStartedAt - VERDICT_FRESHNESS_FS_TOLERANCE_MS);
      if (step === 'manual_test' && (files.length === 0 || everyArtifactPredatesDispatch)) {
        const noResultsReason =
          files.length === 0
            ? 'no results written this attempt: .pipeline/manual-test-results.md is missing'
            : 'no results written this attempt: .pipeline/manual-test-results.md last written ' +
              `${new Date(Math.max(...artifactMtimes)).toISOString()}, before this attempt started`;
        return {
          done: false,
          routeClass: 'absent',
          ...(identityMismatch
            ? {
                retrySignal: 'stale-run-identity' as const,
                verdictFreshness: {
                  artifact: files[0] ?? marker,
                  floorSource: 'run-identity' as const,
                  outcome: 'stale_invalidated' as const,
                  fresh: false,
                },
              }
            : {}),
          reason:
            (identityMismatch
              ? `${noResultsReason}; expected run id ${expectedRunId ?? 'none'}; found run id ${foundRunId}`
              : noResultsReason) + manualTestBlockerClause(dispatchOutput),
        };
      }

      if (resolveGateCodeValidityConfig(this.config).enabled && identities.state !== 'match') {
        const identityState =
          identities.state === 'stale-run-identity'
            ? 'stale'
            : identities.state === 'invalidated-code-stamp'
              ? 'code-stamp-invalidated'
              : 'unstamped';
        failures.push(
          `${marker} is ${identityState} ` + `(expected run id ${expectedRunId ?? 'none'}; found run id ${foundRunId})`,
        );
        (this.log ?? console.warn)(
          `warning: post-dispatch verdict write handshake could not verify ${marker} for ${step}; ` +
            `expected run id ${expectedRunId ?? 'none'}; found run id ${foundRunId}`,
        );
      }

      if (failures.length === 0) return undefined;
      return {
        done: false,
        routeClass: 'absent',
        ...(identities.state === 'stale-run-identity' || identities.state === 'invalidated-code-stamp'
          ? {
              retrySignal: 'stale-run-identity' as const,
              verdictFreshness: {
                artifact: files[0] ?? marker,
                floorSource: 'run-identity' as const,
                outcome: 'stale_invalidated' as const,
                fresh: false,
              },
            }
          : {}),
        reason:
          `post-dispatch verdict write handshake failed for ${step}: ${failures.join('; ')}; ` +
          `expected run id ${expectedRunId ?? 'none'}; found run id ${foundRunId}`,
      };
    } catch {
      // D3: a read failure is a failed handshake, never a thrown conductor
      // failure. Task 7 adds the per-artifact corrupt-input diagnostics.
      (this.log ?? console.warn)(
        `warning: post-dispatch verdict write handshake could not verify ${step}; ` +
          `expected run id ${expectedRunId ?? 'none'}; found run id unavailable`,
      );
      return {
        done: false,
        routeClass: 'absent',
        reason:
          `post-dispatch verdict write handshake could not verify ${step}; ` +
          `expected run id ${expectedRunId ?? 'none'}; found run id unavailable`,
      };
    }
  }

  /**
   * Re-evaluate the applicable SHIP validators immediately before finish. The
   * registry establishes ordinary ordering, but an already-done rebase or an
   * explicit finish target can otherwise reach this publication boundary
   * without revisiting validation.
   */
  private async nonGreenFinishValidators(
    state: ConductState,
  ): Promise<Array<{ name: StepName; verdict: GateObjectiveVerdict; reason: string }>> {
    // `verifyArtifacts:false` is the intentional mocked-dispatch mode used by
    // focused unit tests. Its success authority is the runner result, so the
    // publication fence must not reintroduce artifact-only validation and
    // invalidate an otherwise green SHIP round indefinitely. The production
    // coordinator declares its current-HEAD validation requirement explicitly.
    if (!this.verifyArtifacts && this.finishPublication?.requiresArtifactValidation !== true) return [];

    const track = await this.resolveTrack(state);
    const membership = resolveGroupMembership(
      VALIDATION_GROUP,
      state,
      track,
      this.modelPolicyForStep('finish'),
      this.config,
    );
    // Publication requires aggregate-basis suite evidence: a `changed` mode
    // lap PASS is STALE here, so the fence routes back to one full run.
    const ctx = {
      ...(await this.completionCtx(state)),
      fullSuiteInspect: () => this.fullSuiteVerifier.inspect(this.fullSuiteVerifyOptions({ requireAggregate: true })),
    };
    const nonGreen: Array<{ name: StepName; verdict: GateObjectiveVerdict; reason: string }> = [];

    // `changed` verification mode: BUILD laps attest only changed-related
    // tests, so publication re-checks test_suite for an aggregate-basis PASS.
    // Other modes keep their existing fence membership unchanged.
    if (this.config.test_suite?.verification?.mode === 'changed' && getStepStatus(state, 'test_suite') !== 'skipped') {
      const verdict = await computeAndWriteVerdict(this.projectRoot, 'test_suite', ctx);
      if (!verdict.satisfied) {
        nonGreen.push({
          name: 'test_suite',
          verdict,
          reason: verdict.reason ?? 'aggregate full-suite PASS required before publication',
        });
      }
    }

    for (const member of membership.members) {
      if (member.outcome.kind === 'skipped') continue;
      const name = member.name as StepName;
      const verdict = await computeAndWriteVerdict(this.projectRoot, name, ctx, { retainReplayPreservation: true });
      const manualTestFailed = name === 'manual_test' && (await readManualTestFailRows(this.projectRoot)).length > 0;
      if (getStepStatus(state, name) !== 'done' || !verdict.satisfied || manualTestFailed) {
        nonGreen.push({
          name,
          verdict,
          reason: manualTestFailed
            ? 'manual test evidence contains FAIL rows'
            : (verdict.reason ?? `state is ${getStepStatus(state, name)}`),
        });
      }
    }

    return nonGreen;
  }

  /**
   * Cross the provider boundary only when the coordinator asks for its one
   * bounded PR-prose judgment. All other FINISH work remains coordinator-owned.
   */
  private async runFinishPublication(state: ConductState, options: StepRunOptions): Promise<StepRunResult> {
    if (!this.finishPublication) {
      // Compatibility-only test and embedding callers can still supply their
      // own FINISH runner. An engine-managed provider session must never get
      // the legacy recording assignment: production wires the coordinator.
      if (!this.providerExecution) return this.stepRunner.run('finish', state, options);
      return {
        success: false,
        publicationDisposition: {
          kind: 'human_required',
          reason: 'publication_coordinator_unavailable',
        },
      };
    }

    const publicationDisposition = await this.finishPublication.advance({
      state,
      mode: this.mode,
      daemon: this.daemon,
      dispatchJudgment: async (request) => {
        try {
          return await this.stepRunner.run('finish', state, { ...options, finishProsePass: 'judge' });
        } finally {
          await this.restoreCapturedRegions(state, request.pullRequestUrl);
        }
      },
      // The authoring pass is the same FINISH dispatch under a different
      // mandate: the step runner selects the authoring instruction block, so
      // the provider is told to write the prose from the diff rather than to
      // grade prose that was never written.
      dispatchAuthoring: async (request) => {
        try {
          return await this.stepRunner.run('finish', state, {
            ...options,
            finishProsePass: 'author',
            ...(request.revisionGuidance === undefined ? {} : { revisionGuidance: request.revisionGuidance }),
          });
        } finally {
          await this.restoreCapturedRegions(state, request.pullRequestUrl);
        }
      },
      emit: async (event) => this.events.emit(event),
    });
    return {
      success: publicationDisposition.kind === 'complete',
      publicationDisposition,
    };
  }

  /** The active routed host is the only child allowed to retain round-scoped gate evidence. */
  private async routedRoundForActiveChild(state?: ConductState): Promise<RoundId | undefined> {
    if (this.config.stacked_prs?.route_whole_feature_fixes !== true || this.activeRegionChild === undefined) {
      return undefined;
    }
    const slug = state?.feature_desc ?? this.featureSlug ?? this.featureDesc;
    if (!slug) return undefined;
    try {
      const marker = await readRepairMarker(this.projectRoot, slug);
      return marker.kind === 'marker' && marker.marker.host === this.activeRegionChild
        ? marker.marker.roundId
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * An adjudicated FAIL is a durable PASS before any routed exit is allowed to
   * run.  Exit/refusal paths may stop the process, so leaving this write to
   * advanceTail made a settled host look unsatisfied after resume.
   */
  private async persistAdjudicatedBuildReviewSettlement(state: ConductState): Promise<void> {
    await writeVerdict(
      this.projectRoot,
      'build_review',
      {
        satisfied: true,
        reason: 'build_review FAIL settled by post-join adjudication',
        checkedAt: Date.now(),
      },
      this.activeRegionChild,
      { routedRound: await this.routedRoundForActiveChild(state) },
    );
  }

  /**
   * Make a declared project-owned region available before its author runs.
   * The template bytes are the floor, while a later capture is authoritative.
   */
  private async ensureOwnedStepRegion(state: ConductState, step: StepName): Promise<void> {
    const bytes = this.config.pr_template_region_owners?.[step];
    if (bytes === undefined) return;
    try {
      const prUrl = await this.resolveRetainedShipDraftPrUrl(state.worktree_branch);
      if (!prUrl) throw new Error(`project-owned region for ${step} cannot be prepared: retained draft PR is missing`);
      let body: string;
      const stdout = await runTrackerUrlRead(this.gh, this.projectRoot, 'pull-request', prUrl, [
        'pr',
        'view',
        prUrl,
        '--json',
        'body',
      ]);
      const value = (JSON.parse(stdout) as { body?: unknown }).body;
      if (typeof value !== 'string') throw new Error('response has no string body');
      body = value;
      // A present region belongs to its project author; never overwrite it with
      // the template floor merely because the step is being retried.
      if (extractRegionBytes(body, step) !== undefined) return;
      const next = restoreRegion(body, { key: step, bytes });
      const publication = await this.resolveShipDraftPublicationDependencies({
        cwd: this.projectRoot,
        branch: state.worktree_branch,
        baseBranch: this.baseBranch,
        featureDesc: state.feature_desc,
        prUrl,
        git: this.git,
        gh: this.gh,
        events: this.events,
      });
      if (!publication)
        throw new Error(`project-owned region for ${step} cannot be prepared: guarded edit is unavailable`);
      const target = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)\/?$/.exec(prUrl);
      if (!target) throw new Error(`project-owned region for ${step} cannot be prepared: pull request URL is invalid`);
      const result = await executeGithubOperation(
        {
          operation: 'pull-request.edit',
          repository: target[1],
          resource: { kind: 'pull-request', number: Number(target[2]) },
          context: { actor: 'step-region-prepare' },
          payload: { body: next },
        },
        publication.operations,
      );
      if (result.kind !== 'executed')
        throw new Error(`project-owned region for ${step} cannot be prepared: guarded edit ${result.kind}`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const namedReason = reason.startsWith(`project-owned region for ${step} cannot be prepared:`)
        ? reason
        : `project-owned region for ${step} cannot be prepared: body read failed: ${reason}`;
      await this.writeHaltMarker(`${namedReason}\n`, 'needs-human');
      throw new Error(namedReason);
    }
  }

  /** A replacement dispatch invalidates only this owner's prior capture. */
  private async discardOwnedStepRegionCapture(state: ConductState, step: StepName): Promise<void> {
    if (this.config.pr_template_region_owners?.[step] === undefined) return;
    const prUrl = await this.resolveRetainedShipDraftPrUrl(state.worktree_branch);
    if (prUrl) await discardRegionCapture(this.projectRoot, prUrl, step);
  }

  /** Capture the exact body bytes authored by a successful region-owning step. */
  private async captureOwnedStepRegion(state: ConductState, step: StepName): Promise<void> {
    if (this.config.pr_template_region_owners?.[step] === undefined) return;
    const prUrl = await this.resolveRetainedShipDraftPrUrl(state.worktree_branch);
    if (!prUrl) throw new Error(`project-owned region capture for ${step} failed: retained draft PR is missing`);
    let body: string;
    try {
      const stdout = await runTrackerUrlRead(this.gh, this.projectRoot, 'pull-request', prUrl, [
        'pr',
        'view',
        prUrl,
        '--json',
        'body',
      ]);
      const value = (JSON.parse(stdout) as { body?: unknown }).body;
      if (typeof value !== 'string') throw new Error('response has no string body');
      body = value;
    } catch (error) {
      throw new Error(
        `project-owned region capture for ${step} failed: body read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const bytes = extractRegionBytes(body, step);
    if (bytes === undefined) throw new Error(`project-owned region capture for ${step} failed: region is missing`);
    if (isEmptyRegion(bytes)) throw new Error(`project-owned region capture for ${step} failed: region is empty`);
    await writeRegionCapture(this.projectRoot, prUrl, step, bytes);
  }

  /** Restore every durable capture after a provider has rewritten PR prose. */
  private async restoreCapturedRegions(state: ConductState, prUrl: string): Promise<void> {
    const captures = await readRegionCaptures(this.projectRoot, prUrl);
    if (Object.keys(captures).length === 0) return;
    try {
      await this.restoreCapturedRegionsFrom(state, prUrl, captures);
    } catch (error) {
      // Every capture-present failure fails closed (ADR D6): a generic error
      // would read as response loss and let FINISH advance an unrestored body.
      if (error instanceof RegionRestoreError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new RegionRestoreError(
        'refused',
        Object.keys(captures),
        'unavailable',
        `project-owned region restore failed: ${reason}`,
      );
    }
  }

  private async restoreCapturedRegionsFrom(
    state: ConductState,
    prUrl: string,
    captures: Readonly<Record<string, string>>,
  ): Promise<void> {
    const stdout = await runTrackerUrlRead(this.gh, this.projectRoot, 'pull-request', prUrl, [
      'pr',
      'view',
      prUrl,
      '--json',
      'body',
    ]);
    const body = (JSON.parse(stdout) as { body?: unknown }).body;
    if (typeof body !== 'string') throw new Error('project-owned region restore failed: body read failed');
    let next = body;
    for (const [key, bytes] of Object.entries(captures)) next = restoreRegion(next, { key, bytes });
    if (next === body) return;
    const publication = await this.resolveShipDraftPublicationDependencies({
      cwd: this.projectRoot,
      branch: state.worktree_branch,
      baseBranch: this.baseBranch,
      featureDesc: state.feature_desc,
      prUrl,
      git: this.git,
      gh: this.gh,
      events: this.events,
    });
    const target = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)\/?$/.exec(prUrl);
    if (!publication || !target) throw new Error('project-owned region restore failed: guarded edit is unavailable');
    const result = await executeGithubOperation(
      {
        operation: 'pull-request.edit',
        repository: target[1],
        resource: { kind: 'pull-request', number: Number(target[2]) },
        context: { actor: 'finish-region-restore' },
        payload: { body: next },
      },
      publication.operations,
    );
    if (result.kind !== 'executed') {
      const keys = Object.entries(captures)
        .filter(([key, bytes]) => extractRegionBytes(body, key) !== bytes)
        .map(([key]) => key);
      throw new RegionRestoreError(
        'refused',
        keys,
        result.kind,
        `project-owned region restore failed for ${keys.join(', ') || 'unknown'}: guarded edit ${result.kind}`,
      );
    }
  }

  /**
   * Resolve a step by SKIP, honestly.
   *
   * Persists `skipped` AND — for a verdict-bearing step (`loopGate` or
   * `kickbackTarget`, i.e. exactly `deriveGateTopology`'s `verdictSteps`) —
   * writes the skip down as a gate verdict. Without this, a skipped gate ends
   * the run with no `.pipeline/gates/<step>.json` at all and `gateSatisfied`
   * falls back to the step-state flag. A verdict-bearing step skipped for a
   * tier or in auto mode could otherwise reach a resolved state with no verdict
   * anywhere in the durable record.
   *
   * Satisfaction is unchanged — the selector already treats a skipped gate as
   * satisfied — so this only closes the hole in the record, never opens or
   * closes a gate.
   */
  private async recordStepSkip(state: ConductState, step: StepDefinition, cause: string): Promise<void> {
    await this.saveConductorStepStatus(state, step.name, 'skipped');
    if (step.loopGate === true || step.kickbackTarget === true) {
      await recordSkipVerdict(this.projectRoot, step.name, cause);
    }
  }

  /**
   * Apply a conductor-owned invariant through the state-store authority.
   *
   * The legacy whole-file write rejected on persistence failures. Store
   * failures are result values, so translate them back to a rejected control
   * flow at this composition boundary rather than letting a transition report
   * success after its durable state was refused.
   */
  private async applyStateBatch(batch: NamedAtomicStateMutationBatch<ConductState>): Promise<StateMutationResult> {
    const result = await this.stateStore.applyBatch(batch);
    if ('message' in result) throw new Error(result.message);
    const resolved = new Set(result.kind === 'applied' ? result.resolvedFields : []);
    this.recordPersistedFields(batch.mutations.filter((mutation) => !resolved.has(mutation.field)));
    return result;
  }

  private async applyStateMutation(mutation: StateMutation<ConductState>): Promise<void> {
    const result = await this.stateStore.apply(mutation);
    if ('message' in result) throw new Error(result.message);
    if (result.kind !== 'resolved') this.recordPersistedFields([mutation]);
  }

  /**
   * Advance the lost-update baseline over exactly the fields a store write just
   * made durable.
   *
   * `persistPendingStateChanges` derives every mutation's `expected` from this
   * snapshot, so a durable write that leaves the snapshot behind poisons the
   * NEXT ordinary transition: it submits a stale `expected` for a field the
   * conductor itself already persisted, the store reports a conflict, and the
   * run halts on a phantom concurrent writer. (Observed as
   * `Expected prd_audit to match before persist conductor transition` after the
   * selector tail-skip batch marked a track-skipped gate mid-process.)
   *
   * Only the written fields are adopted — never a whole-state copy — so
   * in-memory changes that have NOT been persisted still diff against their
   * true baseline and genuine peer updates are still caught.
   */
  private recordPersistedFields(mutations: readonly StateMutation<ConductState>[]): void {
    const snapshot = this.persistedStateSnapshot as Record<string, unknown> | undefined;
    if (!snapshot) return;
    for (const mutation of mutations) {
      snapshot[mutation.field as string] = mutation.next;
    }
  }

  /**
   * Commit a bounded conductor-owned transition without re-serializing the
   * caller's complete state snapshot. Every change carries the in-memory value
   * it was derived from as its expected value, so a concurrent same-field
   * update is a typed failure rather than a lost update.
   */
  private async commitStateChanges(state: ConductState, name: string, changes: Record<string, unknown>): Promise<void> {
    await this.restoreMissingStateFile(state);
    const current = state as Record<string, unknown>;
    const mutations = Object.entries(changes)
      .filter(([field, next]) => !Object.is(current[field], next))
      .map(([field, next]) => {
        if (next === undefined) {
          throw new Error(`Ordinary conductor transition cannot clear ${field}`);
        }
        return {
          field,
          expected: current[field],
          intent: name,
          next,
        } as StateMutation<ConductState>;
      });
    if (mutations.length === 0) return;

    const result = await this.applyStateBatch({ name, mutations });
    const resolved = new Set(result.kind === 'applied' ? result.resolvedFields : []);
    Object.assign(current, Object.fromEntries(Object.entries(changes).filter(([field]) => !resolved.has(field))));
    this.persistedStateSnapshot = { ...state };
  }

  /**
   * Preserve legacy in-memory transition sites without restoring whole-object
   * persistence. The baseline carries the values actually observed when each
   * local field changed, so a peer's same-field update becomes a store
   * conflict rather than a lost update; untouched fields are never submitted.
   */
  private async persistPendingStateChanges(state: ConductState, name: string): Promise<void> {
    await this.restoreMissingStateFile(state);
    const baseline = this.persistedStateSnapshot;
    if (!baseline) throw new Error('Conductor state baseline is unavailable');

    const before = baseline as Record<string, unknown>;
    const after = state as Record<string, unknown>;
    const mutations: StateMutation<ConductState>[] = [];
    for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (Object.is(before[field], after[field])) continue;
      if (!(field in after) || after[field] === undefined) {
        throw new Error(`Ordinary conductor transition cannot clear ${field}`);
      }
      mutations.push({
        field,
        expected: before[field],
        intent: name,
        next: after[field],
      } as StateMutation<ConductState>);
    }
    if (mutations.length === 0) return;

    const result = await this.applyStateBatch({ name, mutations });
    const resolved = new Set(result.kind === 'applied' ? result.resolvedFields : []);
    for (const field of resolved) after[field] = before[field];
    this.persistedStateSnapshot = { ...state };
  }

  /** Keep the in-memory state and mutation baseline aligned with helper batches. */
  private async saveConductorStepStatus(
    state: ConductState,
    step: StepName,
    status: StepStatus,
    reason?: string,
  ): Promise<void> {
    await this.restoreMissingStateFile(state);
    // The routed child store owns BUILD-region fields.  Reading
    // `stateFilePath` here would use the flat value as the compare-and-swap
    // expectation while applying against the child's overlay, producing a
    // false concurrent-write refusal after entering a region.
    const result = await this.applyStateBatch({
      name: 'save step status',
      mutations: [
        {
          field: step,
          expected: state[step],
          intent: `save ${step} step status`,
          next: status,
        } as StateMutation<ConductState>,
        {
          field: 'last_step',
          expected: state.last_step,
          intent: 'record last completed step',
          next: step,
        },
        ...(reason
          ? [
              {
                field: 'step_reasons',
                expected: state.step_reasons,
                intent: `record ${step} step disposition reason`,
                next: { ...(state.step_reasons ?? {}), [step]: reason },
              } as StateMutation<ConductState>,
            ]
          : []),
      ],
    });
    requireStateMutation(result, `Conductor step-status update for ${step}`);
    if (result.kind === 'applied' && result.resolvedFields?.includes(step)) return;
    state[step] = status;
    if (reason) state.step_reasons = { ...(state.step_reasons ?? {}), [step]: reason };
    state.last_step = step;
    this.persistedStateSnapshot = { ...state };
  }

  /**
   * Recreate a state file only when a mid-run `.pipeline` deletion removed it.
   * Every restored field expects `undefined`, so a concurrent writer that has
   * already recreated state produces a conflict rather than being overwritten.
   */
  private async restoreMissingStateFile(state: ConductState): Promise<void> {
    if (!this.persistedStateSnapshot) return;
    try {
      await accessFile(this.stateFilePath);
      return;
    } catch {
      // The parent directory and state file may have been removed mid-run.
    }

    const mutations = Object.entries(state)
      .filter(([, value]) => value !== undefined)
      .map(
        ([field, next]) =>
          ({
            field,
            expected: undefined,
            intent: 'restore state after missing pipeline root',
            next,
          }) as StateMutation<ConductState>,
      );
    if (mutations.length === 0) return;

    await mkdir(dirname(this.stateFilePath), { recursive: true });
    const result = await this.stateStore.applyBatch({
      name: 'restore state after missing pipeline root',
      mutations,
    });
    if ('message' in result) {
      throw new Error(`State recovery after missing pipeline root failed: ${result.message}`);
    }
    this.persistedStateSnapshot = { ...state };
  }

  /** Record only members that settled before a terminating signal. */
  private async commitSignalCompletions(
    state: ConductState,
    signal: NodeJS.Signals,
    completions: Record<string, StepStatus> | undefined,
  ): Promise<void> {
    if (!completions || Object.keys(completions).length === 0) return;
    await this.commitStateChanges(state, `record ${signal} partial group completion`, completions);
  }

  /**
   * Signal delivery has an explicit best-effort persistence contract: preserve
   * already-settled group members when possible, but never turn a failed
   * diagnostic write into an unhandled signal-handler rejection.
   */
  private async persistSignalCompletionsBestEffort(
    state: ConductState,
    signal: NodeJS.Signals,
    completions: Record<string, StepStatus> | undefined,
  ): Promise<void> {
    try {
      await this.commitSignalCompletions(state, signal, completions);
    } catch (err) {
      (this.log ?? console.warn)(
        `[conductor] ${signal} could not persist partial group completion: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Apply the explicit pending/stale navigation batch only after store acceptance. */
  private async navigateStateBack(
    state: ConductState,
    target: StepName,
    steps: StepDefinition[],
    preserve: readonly StepName[] = [],
  ): Promise<number> {
    const navigation = navigateBack(state, target, steps, preserve);
    const before = state as Record<string, unknown>;
    const changes = Object.fromEntries(
      Object.entries(navigation.state as Record<string, unknown>).filter(
        ([field, next]) => !Object.is(before[field], next),
      ),
    );
    await this.commitStateChanges(state, `navigate back to ${target}`, changes);
    return navigation.index;
  }

  /**
   * Evaluate an autonomous DECIDE entry with the durable operator grant.
   * Navigation seams may recognize a grant, but only the provider dispatch
   * boundary consumes it.
   */
  private async resolveDecideEntryDisposition(
    input: Parameters<typeof decideEntryDisposition>[0],
    consumeGrant = false,
  ): Promise<ReturnType<typeof decideEntryDisposition>> {
    const targetStep = input.steps.find((step) => step.name === input.target);
    const artifactPresent =
      input.target === 'plan_review'
        ? await this.planReviewArtifactPresent()
        : (await findArtifactFilesForStep(this.projectRoot, input.target)).length > 0;
    const dispositionInput = { ...input, artifactPresent };
    if (!input.daemon || targetStep?.phase !== 'DECIDE') {
      return decideEntryDisposition(dispositionInput);
    }

    const grant = await readOperatorGrant(this.projectRoot);
    const disposition = decideEntryDisposition({ ...dispositionInput, grant });
    if (!consumeGrant || disposition.kind !== 'enter' || grant?.step !== input.target) {
      return disposition;
    }

    return (await consumeOperatorGrant(this.projectRoot, input.target))
      ? disposition
      : decideEntryDisposition({ ...dispositionInput, grant: null });
  }

  /** Resolve plan-review presence to this feature's active plan, not the corpus. */
  private async planReviewArtifactPresent(): Promise<boolean> {
    const planPath = await resolveFeaturePlanPath(this.projectRoot, this.haltState.feature_desc);
    if (!planPath) return false;
    return accessFile(join(this.projectRoot, '.docs', 'plan-review', `${planStem(planPath)}.md`))
      .then(() => true)
      .catch(() => false);
  }

  /** Read expectations immediately before constructing a guarded mutation. */
  private async currentStateForMutation(): Promise<ConductState> {
    const result = await readState(this.stateFilePath);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }

  /**
   * Advance clean fields to values an engine writer already made durable.
   *
   * Local changes retain their original compare-and-swap baseline so a peer's
   * same-field update still refuses the next write rather than being lost.
   */
  private async adoptDurableState(state: ConductState): Promise<void> {
    const snapshot = this.persistedStateSnapshot as Record<string, unknown> | undefined;
    if (!snapshot) return;

    const durable =
      this.activeRegionChild === undefined
        ? await readState(this.stateFilePath)
        : await readConductStateOverlay(this.projectRoot, this.activeRegionChild);
    if (!durable.ok) return;

    const current = state as Record<string, unknown>;
    for (const [field, value] of Object.entries(durable.value)) {
      if (stateMutationValuesEqual(current[field], value)) continue;
      if (!stateMutationValuesEqual(current[field], snapshot[field])) continue;
      current[field] = value;
      snapshot[field] = value;
    }
  }

  private async initializeRunState(state: ConductState): Promise<boolean> {
    const sessionStartedAt = Date.now();
    const isFreshFeatureSession = !state.run_started_at;
    const mutations: StateMutation<ConductState>[] = [
      {
        field: 'session_started_at',
        expected: state.session_started_at,
        intent: 'stamp conductor session start',
        next: sessionStartedAt,
      },
    ];

    if (this.worktreeBranch !== undefined) {
      mutations.push({
        field: 'worktree_branch',
        expected: state.worktree_branch,
        intent: 'record conductor worktree branch',
        next: this.worktreeBranch,
      });
    }
    if (isFreshFeatureSession) {
      mutations.push({
        field: 'run_started_at',
        expected: state.run_started_at,
        intent: 'stamp feature run start',
        next: sessionStartedAt,
      });
    }

    await this.applyStateBatch({ name: 'initialize conductor run', mutations });

    state.session_started_at = sessionStartedAt;
    if (this.worktreeBranch !== undefined) state.worktree_branch = this.worktreeBranch;
    if (isFreshFeatureSession) state.run_started_at = sessionStartedAt;
    this.persistedStateSnapshot = { ...state };
    return isFreshFeatureSession;
  }

  constructor(opts: ConductorOptions) {
    this.stateFilePath = opts.stateFilePath;
    this.stateStore = resolveConductorStateStore(
      this.stateFilePath,
      opts.stateStore,
      createStepStatusWriteRefusalDiagnostics(opts.events),
    );
    this.rootStateStore = this.stateStore;
    this.stepRunner = opts.stepRunner;
    this.events = opts.events;
    this.resolveActiveChild = opts.childRegionLifecycle?.resolveActiveChild ?? resolveActiveChild;
    this.stackPreflight = opts.stackPreflight ?? runStackPreflight;
    this.enterChildRegion = opts.childRegionLifecycle?.enterChildRegion ?? enterChildRegion;
    this.enterHostRegion = opts.childRegionLifecycle?.enterHostRegion ?? enterHostRegion;
    this.advanceChildRegion = opts.childRegionLifecycle?.advanceChildRegion ?? advanceChildRegion;
    this.requestRoutedExit = opts.childRegionLifecycle?.requestRoutedExit;
    this.remediationProjectionLimitOverrides = opts.remediationProjectionLimitOverrides;
    this.executionLifecycle = new ExecutionLifecycle({
      events: this.events,
      onTerminal: async ({ event }) => {
        if (event.type === 'step_completed' || event.type === 'step_failed') {
          await this.emitFeatureCostSnapshot(event.tier);
        }
      },
    });
    this.featureSlug = opts.featureSlug;
    this.rawOperatorParkBoundary = opts.operatorParkBoundary;
    this.preemptionRequested = opts.preemptionRequested;
    this.operatorParkBoundary =
      opts.preemptionRequested === undefined
        ? opts.operatorParkBoundary
        : async () => Boolean(await opts.operatorParkBoundary?.()) || opts.preemptionRequested!();
    this.resume = opts.resume ?? false;
    this.fromStep = opts.fromStep;
    this.mode = opts.mode ?? 'default';
    this.finishPublication = opts.finishPublication;
    this.performRebase = opts.performRebase ?? performRebase;
    this.config = opts.config ?? {};
    this.legacyModelPolicy = opts.modelPolicy;
    this.providerExecution = opts.providerExecution;
    this.effectiveDaemonConcurrency = opts.effectiveDaemonConcurrency ?? resolveDaemonConcurrency(this.config);
    if (!opts.projectRoot)
      throw new Error('Conductor requires an explicit projectRoot — refusing to default to process.cwd()');
    this.projectRoot = opts.projectRoot;
    this.transcriptRetention = new TranscriptRetention(this.projectRoot, this.events);
    if (this.providerExecution) {
      const previousAuxiliaryFailure = this.providerExecution.onAuxiliaryAttemptFailed;
      this.providerExecution.onAuxiliaryAttemptFailed = async (identity, executionContext) => {
        await previousAuxiliaryFailure?.(identity, executionContext);
        const owner = this.transcriptOwner(identity.step, executionContext);
        await this.transcriptRetention.settleAttempt(
          {
            owner,
            runId: identity.runId,
            attempt: asTranscriptCaptureDispatchIdentity(identity.attempt),
            ...(identity.auxiliaryMember === undefined ? {} : { auxiliaryMember: identity.auxiliaryMember }),
          },
          'failed',
        );
      };
    }
    // Transcript capture completes in provider teardown before these terminal
    // lifecycle events.  Keeping settlement on the existing event spine makes
    // every ordinary terminal route (including configured steps) share it.
    this.events.on('step_failed', (event) => {
      if (event.type === 'step_failed') {
        return this.settleTranscriptTerminal(event);
      }
    });
    this.events.on('build_stall', (event) => {
      if (event.type === 'build_stall') {
        const owner = this.transcriptOwner(event.step);
        return this.settleTranscriptAttempt(owner, this.currentTranscriptCaptureAttempt(owner), 'stalled');
      }
    });
    this.events.on('loop_halt', (event) => {
      if (event.type === 'loop_halt' && event.step !== undefined) {
        const owner = this.transcriptOwner(event.step);
        return this.settleTranscriptAttempt(owner, this.currentTranscriptCaptureAttempt(owner), 'halted');
      }
    });
    this.events.on('step_retry', (event) => {
      if (event.type !== 'step_retry') return;
      // Configured groups report their parent as the lifecycle step. Their
      // transcript owner is the member, carried in the execution context.
      // Without that context, retain all earlier members for the event step.
      const owner = this.transcriptOwner(event.step, event.executionContext);
      const runId = this.stepRunner.selfHostRunId?.();
      return this.transcriptRetention.settleBeforeRetry({
        owner,
        step: event.step,
        ...(runId === undefined ? {} : { runId }),
      });
    });
    this.events.on('step_refused', (event) => {
      if (event.type === 'step_refused' && event.kind === 'needs-human') {
        return this.settleTranscriptTerminal(event);
      }
    });
    this.events.on('step_interrupted', (event) => {
      if (event.type === 'step_interrupted') return this.settleTranscriptTerminal(event);
    });
    this.events.on('step_completed', (event) => {
      if (event.type !== 'step_completed' || event.step === 'build') return;
      // A configured branch reports its parent group as the lifecycle step;
      // transcriptOwner derives the member owner from its execution context,
      // so one settlement closes exactly the captures that member dispatched.
      return this.settleTranscriptTerminal(event);
    });
    this.log = opts.log;
    this.fullSuiteVerifier = opts.fullSuiteVerifier ?? new FullSuiteVerifier({ projectRoot: this.projectRoot });
    this.buildReviewEffectiveResolver = opts.buildReviewEffectiveResolver;
    this.buildReviewChargeEffect = opts.buildReviewChargeEffect;
    this.resolveFeatureCreationMutation = opts.resolveFeatureCreationMutation ?? resolveFeatureRemoteMutation;
    this.resolveShipDraftPublicationDependencies =
      opts.resolveShipDraftPublicationDependencies ?? createShipDraftPublicationDependencies;
    this.shipDraftRemoteGit = opts.shipDraftRemoteGit;
    this.postFinishRemoteMutation = opts.postFinishRemoteMutation;
    this.featureDesc = opts.featureDesc;
    this.worktreeBranch = opts.worktreeBranch;
    this.verifyArtifacts = opts.verifyArtifacts ?? false;
    this.daemon = opts.daemon ?? false;
    this.selfHost = opts.selfHost ?? false;
    this.baseBranch = opts.baseBranch;
    this.guardrails = opts.selfHostGuardrails ?? defaultSelfHostGuardrails;
    this.liveBoundaryCoordinator = opts.liveBoundaryCoordinator;
    this.acceptanceRedExec =
      opts.acceptanceRedExec ??
      (async () => {
        throw new Error('acceptance RED executor must be injected at a production composition root');
      });
    // Legacy maxRetries option: inject as defaults.max_retries on the config
    // so per-step resolution still works. Tests often pass this directly.
    if (opts.maxRetries !== undefined) {
      this.config = {
        ...this.config,
        defaults: { ...(this.config.defaults ?? {}), max_retries: opts.maxRetries },
      };
    }
    this.validationConcurrency = resolveValidationConcurrency(this.config);
    this.sleep = opts.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.onCheckpoint = opts.onCheckpoint ?? (async () => 'continue' as const);
    this.onNavigate = opts.onNavigate ?? (async () => null);
    this.onReviewArtifacts = opts.onReviewArtifacts ?? (async () => 'approved' as const);
    this.onRecovery = opts.onRecovery;
    this.onComplexityAssessment = opts.onComplexityAssessment;
    this.escalateBuildFailure = opts.escalateBuildFailure ?? defaultEscalateBuildFailure;
    this.gh = opts.gh ?? makeProductionGh();
    this.git = opts.git ?? makeProductionGit();
    this.runGh = opts.runGh ?? makeProductionGh();
    this.verifyMergedShipment = opts.verifyMergedShipment;
    this.shipmentEvidence = opts.shipmentEvidence;
    this.rateLimitEpisode = opts.rateLimitEpisode;
    this.readOnlyReviewCapabilities = opts.readOnlyReviewCapabilities;
    this.registerAbortController = opts.registerAbortController;
    this.exitProcess = opts.exitProcess ?? ((code) => process.exit(code));
  }

  private async surfaceProtectedArtifactRebaseline(event: ProtectedArtifactSealRebaselineEvent): Promise<void> {
    if (event.type === 'protected_artifact_rebaseline_refused') {
      const key = `${event.verdictCondition}\0${event.path ?? ''}`;
      if (this.surfacedRebaselineRefusals.has(key)) return;
      this.surfacedRebaselineRefusals.add(key);
    }
    await this.events.emit(event);
    if (!this.log) return;
    if (event.type === 'protected_artifact_rebaseline') {
      const deletedBy = event.deletedBy
        ? ` deletedBy=${Object.entries(event.deletedBy)
            .map(([path, commit]) => `${path}@${commit}`)
            .join(',')}`
        : '';
      this.log(
        `Protected artifact rebaseline: trigger=${event.trigger} fromCommit=${event.fromCommit} toCommit=${event.toCommit} paths=${event.paths.join(',')}${deletedBy}`,
      );
    } else {
      this.log(
        `Protected artifact rotation refused: condition=${event.condition}${event.path ? ` path=${event.path}` : ''}`,
      );
    }
  }

  /** Adopt the cursor-selected child's overlay before a region dispatch. */
  private async activateChildRegionState(state: ConductState, child: ChildId, isLeaf?: boolean): Promise<void> {
    // A routed exit can re-pend whole-feature gates while this process still
    // carries the former host's overlay. Adopt clean values before changing
    // stores, while the active overlay still combines that child with the
    // feature document. The new region values below then replace the old
    // child's region without making unsaved feature fields look clean.
    await this.adoptDurableState(state);
    this.stateStore = createRoutedConductStateStore(this.projectRoot, child);
    const overlay = await readConductStateOverlay(this.projectRoot, child);
    if (!overlay.ok) throw new Error(`cannot read child ${child} BUILD state: ${overlay.error.message}`);
    const snapshot = this.persistedStateSnapshot as Record<string, unknown> | undefined;
    for (const step of CHILD_REGION_STEPS) {
      const value = overlay.value[step];
      if (value === undefined) {
        delete state[step];
        if (snapshot) delete snapshot[step];
      } else {
        state[step] = value;
        if (snapshot) snapshot[step] = value;
      }
    }
    // `last_step` is written alongside every region status through the routed
    // store.  Keeping the flat breadcrumb here makes its compare-and-swap
    // expectation target a field that does not exist in the child state,
    // falsely reporting a concurrent update on the first resumed dispatch.
    const lastStep = overlay.value.last_step;
    if (lastStep === undefined) {
      delete state.last_step;
      if (snapshot) delete snapshot.last_step;
    } else {
      state.last_step = lastStep;
      if (snapshot) snapshot.last_step = lastStep;
    }
    this.activeRegionChild = child;
    this.activeRegionIsLeaf = isLeaf;
  }

  /** Rebind from a child overlay to feature state after a routed leaf return. */
  private async restoreWholeFeatureState(state: ConductState): Promise<void> {
    const fresh = await readState(this.stateFilePath);
    if (!fresh.ok) throw new Error(`cannot reload feature state after routed leaf return: ${fresh.error.message}`);
    for (const key of Object.keys(state)) delete (state as Record<string, unknown>)[key];
    Object.assign(state, fresh.value);
    this.stateStore = this.rootStateStore;
    this.activeRegionChild = undefined;
    this.activeRegionIsLeaf = undefined;
    this.persistedStateSnapshot = { ...state };
  }

  /**
   * A settled routed round returns ownership to the sealed leaf.  Every
   * caller (live exit, markerless reconciliation, and resume) must reload
   * root state before binding that leaf, then choose its first unmet region
   * gate before a whole-feature consumer can run.
   */
  private async prepareSettledLeafHandoff(
    state: ConductState,
    slug: string,
    indexOf: (name: StepName) => number,
  ): Promise<
    { readonly kind: 'ready'; readonly index: number; readonly activeChild: ActiveChildLifecycleTarget } | 'halt'
  > {
    await this.restoreWholeFeatureState(state);
    const cursor = await this.resolveActiveChild(this.projectRoot, slug);
    switch (cursor.kind) {
      case 'active':
      case 'repair-pending': {
        const execution = resolveExecutionChild(cursor, slug);
        if (execution.source === 'cursor' && execution.target.isLeaf) {
          await this.activateChildRegionState(state, execution.target.child, execution.target.isLeaf);
          const verdicts = await this.readGateVerdictOverlay();
          const firstUnsatisfied = CHILD_REGION_STEPS.find((step) => !gateSatisfied(step, state, verdicts));
          return {
            kind: 'ready',
            index: indexOf(firstUnsatisfied ?? 'manual_test'),
            activeChild: execution.target,
          };
        }
        const owner =
          execution.source === 'routed-host' || execution.source === 'revalidating'
            ? `cursor remains owned by ${execution.source}`
            : execution.source === 'none'
              ? 'cursor returned no child'
              : execution.source === 'refused'
                ? 'cursor could not resolve an executable leaf target'
                : 'cursor selected a non-leaf child';
        await this.haltChildRegionRefusal(`cannot prepare settled routed leaf handoff: ${owner}`);
        return 'halt';
      }
      case 'no-child':
        await this.haltChildRegionRefusal('cannot prepare settled routed leaf handoff: cursor returned no-child');
        return 'halt';
      case 'topology-unavailable':
      case 'detached-head':
      case 'git-error':
      case 'divergent':
        await this.haltChildRegionRefusal(await this.renderChildCursorRefusal(cursor));
        return 'halt';
    }
    return assertNever(cursor);
  }

  /**
   * Resume derives its first candidate before the ordinary loop reaches a
   * region step. Adopt the cursor-selected child here so index derivation and
   * its state-only prerequisite clamp consume the same overlay as dispatch.
   *
   * Do not probe the cursor for an ordinary unconfigured workspace: it is a
   * git fail-closed boundary and legacy resume workspaces may be non-git. A
   * configured stack or durable child directory establishes child awareness.
   */
  private async activateChildRegionStateForResume(state: ConductState): Promise<boolean> {
    const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
    if (!slug) return true;

    const [loadedConfig, durableChildState] = await Promise.all([
      loadConfig(this.projectRoot),
      hasDurableChildState(this.projectRoot, slug),
    ]);
    const stackConfigured = loadedConfig.ok && loadedConfig.config.stacked_prs?.enabled === true;
    if (!stackConfigured && durableChildState === false) return true;

    const cursor = await this.resolveActiveChild(this.projectRoot, slug);
    if (isUnroutedRepairPending(cursor)) {
      await this.haltChildRegionRefusal(await this.renderChildCursorRefusal(cursor));
      return false;
    }
    const execution = resolveExecutionChild(cursor, slug);
    if (execution.source === 'cursor' || execution.source === 'routed-host' || execution.source === 'revalidating') {
      await this.activateChildRegionState(state, execution.target.child, execution.target.isLeaf);
      return true;
    }
    if (cursor.kind === 'no-child') return true;

    await this.haltChildRegionRefusal(
      await this.renderChildCursorRefusal(cursor as Exclude<ActiveChildResolution, { kind: 'active' | 'no-child' }>),
    );
    return false;
  }

  /** True only when durable routing history proves that returnToLeaf closed a round. */
  private async hasSettledRoutedLeafReturn(slug: string): Promise<boolean> {
    const git = makeGitRunner(this.projectRoot);
    const listed = await git(['for-each-ref', '--format=%(refname)', `refs/conductor/${slug}/routes/`]);
    if (listed.exitCode !== 0) return false;
    for (const ref of listed.stdout.split('\n').filter(Boolean)) {
      const roundId = parseRoundId(ref.split('/').at(-1) ?? '');
      if (!roundId) return false;
      const stored = await readRouteRecord(this.projectRoot, slug, roundId, { git });
      if (stored.kind !== 'record') return false;
      if (stored.record.phase === 'closed' && stored.record.leafReturn !== undefined) return true;
    }
    return false;
  }

  /**
   * Whole-feature verdicts stay flat. For a selected child, each region
   * verdict is replaced by the child's record; an absent child record masks a
   * stale flat record so gateSatisfied falls back to child overlay state.
   */
  private async readGateVerdictOverlay(): Promise<Partial<Record<StepName, GateObjectiveVerdict>>> {
    const verdicts = await readAllVerdicts(this.projectRoot);
    if (this.activeRegionChild === undefined) return verdicts;

    // A routed host may carry successful evidence from an earlier lap.  That
    // evidence cannot satisfy work which this round explicitly re-pended;
    // only a verdict stamped by the current marker may do so.  Failed
    // verdicts remain visible so their kickback continues to route the loop.
    const routedRound = await this.routedRoundForActiveChild(this.persistedStateSnapshot);

    for (const step of CHILD_REGION_STEPS) {
      const verdict = await readVerdict(this.projectRoot, step, this.activeRegionChild);
      if (verdict && !(routedRound !== undefined && verdict.satisfied && verdict.routedRound !== routedRound)) {
        verdicts[step] = verdict;
      } else delete verdicts[step];
    }
    return verdicts;
  }

  /**
   * Resolve retry/model defaults from the provider preferred by this step.
   * `modelPolicy` remains a compatibility adapter only for callers that have
   * not configured provider selection yet; it is never captured as run-wide
   * authority over explicitly routed steps.
   */
  private modelPolicyForStep(step: StepName): ProviderModelPolicy {
    const selection = this.config.steps?.[step]?.llm_provider ?? this.config.llm_provider;
    if (selection === undefined) {
      return this.legacyModelPolicy ?? CLAUDE_MODEL_POLICY;
    }

    const preferredProvider = normalizeProviderSelection(selection)[0];
    if (preferredProvider && this.providerExecution) {
      return this.providerExecution.runtimes.get(preferredProvider).policy;
    }
    return preferredProvider === undefined
      ? (this.legacyModelPolicy ?? CLAUDE_MODEL_POLICY)
      : resolveProviderModelPolicy(preferredProvider, { config: this.config });
  }

  /**
   * Best-effort wrapper around escalateBuildFailure. Returns the prUrl on
   * success, or undefined on any error or when mode is not 'auto'. Called at
   * every irrecoverable daemon HALT (except rebase-conflict HALTs where pushing
   * mid-rebase is unsafe). Never throws — a failing escalation must never
   * affect the HALT/return path (C1).
   */
  private async surfaceRemediationPr(reason: string): Promise<string | undefined> {
    // Daemon-only (FR-8). Gate on the real `daemon` flag, not merely `mode==='auto'`:
    // the autonomous builder sets `daemon: true`, and that is the precise signal that a
    // HALT here strands committed work a human must remediate. It also keeps the real
    // git/gh side effects out of any non-daemon auto-mode run (e.g. unit tests).
    if (!this.daemon) return undefined;
    try {
      const r = await this.escalateBuildFailure({
        projectRoot: this.projectRoot,
        failureReason: reason,
        events: this.events,
      });
      return r?.prUrl;
    } catch {
      return undefined; // best-effort: must never affect the HALT/return path
    }
  }

  /** Dispatch the observational verifier, recovering one provider-auth failure in place. */
  private async dispatchSpotAuditVerifier(opts: {
    residueIds: string[];
    planPath: string;
  }): Promise<SpotAuditDispatchResult & { output: string }> {
    const dispatch = async (): Promise<SpotAuditDispatchResult & { output: string }> => {
      if (!this.stepRunner.dispatchVerifier) {
        return { success: false, output: 'dispatchVerifier not available' };
      }
      return toSpotAuditVerifierResult(
        await this.stepRunner.dispatchVerifier({
          residueIds: opts.residueIds,
          planPath: opts.planPath,
          projectRoot: this.projectRoot,
        }),
      );
    };

    const result = await dispatch();
    if (!result.authFailure || !result.authentication) return result;
    const park = await this.parkOnAuthFailure({
      actualProvider: result.authentication.provider,
      authentication: result.authentication,
    });
    if (park.disposition === 'halt') return result;

    // A failed readiness probe permits one real verifier dispatch. Its result
    // stays on the ordinary audit adapter path unless that exact trial is also
    // an auth failure, in which case returning the raw provider result would
    // let a later caller recover recursively and expose provider diagnostics.
    const trial = await dispatch();
    if (park.disposition === 'trial-required' && trial.authFailure) {
      return {
        success: false,
        output:
          `${CODEX_DISPLAY_NAME} cached-login recovery trial for the attribution verifier failed authentication ` +
          `after the readiness probe was unavailable (${formatProbeFailureClassification(park.probeFailure)}). ` +
          `Refresh the ${CODEX_DISPLAY_NAME} login, then re-queue this feature.`,
      };
    }
    return trial;
  }

  /**
   * Shared park-and-poll for an `authFailure` result, factored out of the
   * SERIAL loop's inline branch (~3082) so the concurrent-group JOIN (Task 4,
   * .docs/plans/build-auth-token-check-and-classify.md) can reuse the exact
   * same credential-source semantics (daemon-token / operator-OAuth / api-key
   * modes) instead of re-implementing them. Mirrors adr-2026-07-04-auth-
   * failure-park-and-poll.md: never retries/escalates on its own — it only
   * waits for the credential source to change (or times out) and reports the
   * outcome; the caller decides what "resume" or "halt" means for its own
   * loop shape.
   */
  private async parkOnAuthFailure(
    failed?: Pick<StepRunResult, 'actualProvider' | 'authentication'>,
  ): Promise<AuthRecoveryDisposition> {
    const shPark = resolveSelfHostConfig(this.config);

    const authentication = failed?.authentication;
    const readinessDescriptor =
      authentication === undefined ? undefined : findBuiltInProviderDescriptor(authentication.provider);
    if (
      authentication !== undefined &&
      readinessDescriptor !== undefined &&
      supportsProviderCapability(readinessDescriptor, 'readiness')
    ) {
      const providerName = readinessDescriptor.displayName;
      if (authentication.source === 'api-key') {
        const timeoutMs = shPark.authParkTimeoutMinutes * 60 * 1000;
        const startedAt = Date.now();
        await this.events.emit({
          type: 'credentials_park',
          reason: `${providerName} API key is startup-only — waiting for daemon restart`,
        });
        while (timeoutMs > 0 && Date.now() - startedAt < timeoutMs) {
          await this.sleep(1_000);
        }
        return {
          disposition: 'halt',
          haltReason:
            `${providerName} API-key authentication is inherited at daemon startup and cannot be refreshed in-process.\n` +
            'Replace CODEX_API_KEY, restart the daemon, then re-queue this feature.',
        };
      }

      const readiness = this.providerExecution?.runtimes.readinessFor(authentication.provider, authentication);
      if (readiness) {
        const timeoutMs = shPark.authParkTimeoutMinutes * 60 * 1000;
        const startedAt = Date.now();
        const timedOutResult = {
          disposition: 'halt' as const,
          haltReason:
            `${providerName} cached-login authentication did not become ready before the auth park timed out.\n` +
            `Refresh the ${providerName} login, then re-queue this feature.`,
        };
        await this.events.emit({
          type: 'credentials_park',
          reason: `${providerName} cached login unavailable — waiting for a fresh readiness check`,
        });

        if (timeoutMs <= 0) {
          return timedOutResult;
        }

        let retryDelayMs = 1_000;
        let lastProgress:
          | {
              readiness: typeof authentication.state;
              degradation: 'credential-failure' | 'unrelated-diagnostic-degradation' | 'probe-failure';
              emittedAt: number;
            }
          | undefined;
        for (;;) {
          const current = await readiness();
          const now = Date.now();
          const elapsedMs = now - startedAt;
          const isReady =
            current.provider === authentication.provider &&
            current.source === authentication.source &&
            current.state === 'ready';
          const probeFailed =
            current.provider === authentication.provider &&
            current.source === authentication.source &&
            current.state === 'probe-failed' &&
            current.probeFailure !== undefined;
          const timedOut = elapsedMs >= timeoutMs;
          const nextDelayMs = isReady || probeFailed || timedOut ? 0 : Math.min(retryDelayMs, timeoutMs - elapsedMs);
          const degradation = probeFailed
            ? ('probe-failure' as const)
            : current.unrelatedHealth === 'degraded'
              ? ('unrelated-diagnostic-degradation' as const)
              : ('credential-failure' as const);
          const previousProgress = lastProgress;
          const stateChanged =
            !previousProgress ||
            previousProgress.readiness !== current.state ||
            previousProgress.degradation !== degradation;

          if (stateChanged || now - previousProgress.emittedAt >= 60_000) {
            const elapsedSeconds = Math.min(Math.ceil(timeoutMs / 1_000), Math.max(0, Math.floor(elapsedMs / 1_000)));
            if (probeFailed) {
              await this.events.emit({
                type: 'credentials_park_progress',
                provider: toProviderId(authentication.provider),
                source: authentication.source,
                readiness: current.state,
                elapsedSeconds,
                degradation: 'probe-failure',
                probeFailureKind: current.probeFailure.kind,
                ...(current.probeFailure.facts.parserRejection === undefined
                  ? {}
                  : { parserRejection: current.probeFailure.facts.parserRejection }),
                nextDisposition: 'trial-required',
              });
              lastProgress = { readiness: current.state, degradation, emittedAt: now };
            } else if (current.state !== 'probe-failed') {
              await this.events.emit({
                type: 'credentials_park_progress',
                provider: toProviderId(authentication.provider),
                source: authentication.source,
                readiness: current.state,
                elapsedSeconds,
                nextProbeDelaySeconds: Math.min(30, Math.max(0, Math.ceil(nextDelayMs / 1_000))),
                degradation:
                  current.unrelatedHealth === 'degraded' ? 'unrelated-diagnostic-degradation' : 'credential-failure',
              });
              lastProgress = { readiness: current.state, degradation, emittedAt: now };
            }
          }

          if (isReady) {
            return { disposition: 'recovered' };
          }
          if (probeFailed) {
            const parserRejection = current.probeFailure.facts.parserRejection;
            return {
              disposition: 'trial-required',
              probeFailure: {
                kind: current.probeFailure.kind,
                facts: parserRejection === undefined ? {} : { parserRejection },
              },
            };
          }
          if (timedOut) {
            return timedOutResult;
          }
          await this.sleep(nextDelayMs);
          retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
        }
      }
    }

    if (
      authentication !== undefined &&
      readinessDescriptor !== undefined &&
      supportsProviderCapability(readinessDescriptor, 'credentialFileRecovery') &&
      'credentialRecoveryFile' in readinessDescriptor &&
      readinessDescriptor.credentialRecoveryFile !== undefined
    ) {
      const home = process.env[readinessDescriptor.homeVariable] ?? join(homedir(), readinessDescriptor.defaultHome);
      const credentialsPath = join(home, readinessDescriptor.credentialRecoveryFile);
      const providerName = readinessDescriptor.displayName;
      await this.events.emit({
        type: 'credentials_park',
        reason: `${providerName} credentials rejected or missing — waiting for the ${providerName} credentials file to change`,
      });
      const result = await waitForCredentialsChange({
        initialState: 'expired',
        credentialsPath,
        globalConfigDir: '',
        timeoutMs: shPark.authParkTimeoutMinutes * 60 * 1000,
        sleep: this.sleep,
        now: () => Date.now(),
        contentClassifier: (content) => {
          try {
            const parsed: unknown = JSON.parse(content);
            return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
          } catch {
            return false;
          }
        },
      });
      if (result.type === 'refreshed') return { disposition: 'recovered' };
      return {
        disposition: 'halt',
        haltReason:
          `${providerName} credentials did not change before the auth park timed out.\n` +
          `Credentials file: ${credentialsPath}\n` +
          `Store a working credential with ${providerName} (/login), or fix the upstream provider's environment key and restart the daemon, then re-queue this feature.`,
      };
    }

    if (this.selfHost && shPark.buildAuthMode === 'api-key') {
      return {
        disposition: 'halt',
        haltReason:
          `Auth failure in api-key mode — the ANTHROPIC_API_KEY environment variable\n` +
          `is missing, invalid, or has insufficient permissions.\n` +
          `Please set ANTHROPIC_API_KEY and re-queue this feature.`,
      };
    }

    if (this.selfHost && shPark.buildAuthMode === 'daemon-token') {
      const tokenPath = shPark.buildAuthTokenPath;
      const daemonTokenClassifier = createDaemonTokenContentClassifier();

      await this.events.emit({
        type: 'credentials_park',
        reason: 'daemon build token expired or invalid — waiting for refresh',
      });

      const parkResult = await waitForCredentialsChange({
        initialState: 'expired',
        credentialsPath: tokenPath,
        globalConfigDir: '',
        timeoutMs: shPark.authParkTimeoutMinutes * 60 * 1000,
        sleep: this.sleep,
        now: () => Date.now(),
        contentClassifier: daemonTokenClassifier,
      });

      if (parkResult.type === 'timeout') {
        return {
          disposition: 'halt',
          haltReason:
            `Daemon build token expired and refresh timed out.\n` +
            `Token file: ${tokenPath}\n` +
            `Please run: ${(await import('./self-host/daemon-build-token.js')).DAEMON_BUILD_TOKEN_MINT_COMMAND}\n` +
            `Then re-queue this feature.`,
        };
      }
      return { disposition: 'recovered' };
    }

    // Operator credentials mode (backward compatibility)
    const operatorConfigDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
    const credPath = join(operatorConfigDir, '.credentials.json');
    const credState = await readOperatorCredentialsState(operatorConfigDir, Date.now());

    await this.events.emit({
      type: 'credentials_park',
      reason: 'operator OAuth token expired or invalid — waiting for refresh',
    });

    const parkResult = await waitForCredentialsChange({
      initialState: credState,
      credentialsPath: credPath,
      globalConfigDir: operatorConfigDir,
      timeoutMs: shPark.authParkTimeoutMinutes * 60 * 1000,
      sleep: this.sleep,
      now: () => Date.now(),
    });

    if (parkResult.type === 'timeout') {
      const expiresAtStr = parkResult.expiresAt ?? 'unparseable';
      return {
        disposition: 'halt',
        haltReason:
          `Operator credentials expired and refresh timed out.\n` +
          `Credentials file: ${parkResult.credentialsPath}\n` +
          `Expires at: ${expiresAtStr}\n` +
          `Please refresh your OAuth token and re-queue this feature.`,
      };
    }
    return { disposition: 'recovered' };
  }

  /**
   * Pre-flight credential expiry check (TR-2). Called before sandbox provisioning
   * for self-host builds. If operator credentials are expired:
   * - If auth_park_timeout_minutes <= 0: HALT immediately with credentials-specific reason
   * - If > 0: Park and poll until credentials are refreshed or timeout elapses
   * If credentials state is unknown (missing/malformed): fail-open, proceed normally.
   * Returns a StepRunResult with success=false + a HALT reason if timeout occurs or
   * opt-out is configured; otherwise returns undefined (caller proceeds normally).
   */
  private async preflightCredentialsCheck(operatorConfigDir: string): Promise<StepRunResult | undefined> {
    const sh = resolveSelfHostConfig(this.config);
    const now = Date.now();
    const credState = await readOperatorCredentialsState(operatorConfigDir, now);

    // Fail-open: unknown state (missing/malformed) proceeds normally
    if (credState === 'unknown') {
      return undefined;
    }

    // Fresh credentials: proceed normally
    if (credState === 'fresh') {
      return undefined;
    }

    // Credentials are expired (credState === 'expired')
    const credPath = join(operatorConfigDir, '.credentials.json');

    // Opt-out: timeout <= 0 → immediate credentials-specific HALT
    if (sh.authParkTimeoutMinutes <= 0) {
      // Read expiresAt for the HALT message
      let expiresAtStr = '';
      try {
        const contents = await readFile(credPath, 'utf-8');
        const creds = JSON.parse(contents);
        if (creds.claudeAiOauth?.expiresAt !== undefined) {
          expiresAtStr = String(creds.claudeAiOauth.expiresAt);
        }
      } catch {
        // Couldn't read; proceed without expiresAt in the message
      }

      const haltReason = `Operator OAuth token is expired.\n\nCredentials file: ${credPath}\nExpires at: ${expiresAtStr}\n\nPlease refresh your credentials by running:\n\n  export CLAUDE_CONFIG_DIR=~/.claude && claude auth`;

      // Only write the HALT marker if it doesn't already exist (avoid overwriting
      // on retries). This preserves the credentials-specific reason instead of
      // letting the retry loop's generic "retries exhausted" message overwrite it.
      const haltPath = join(this.projectRoot, HALT_MARKER);
      const haltExists = await accessFile(haltPath)
        .then(() => true)
        .catch(() => false);
      if (!haltExists) {
        await this.writeHaltMarker(haltReason + '\n', 'needs-human');
      }

      return {
        success: false,
        output: haltReason,
      };
    }

    // Park and poll: timeout > 0 → loop until credentials refresh or timeout
    const timeoutMs = sh.authParkTimeoutMinutes * 60 * 1000;
    while (true) {
      const result = await waitForCredentialsChange({
        initialState: credState,
        credentialsPath: credPath,
        globalConfigDir: operatorConfigDir,
        timeoutMs,
        sleep: this.sleep,
        now: () => Date.now(),
      });

      if (result.type === 'refreshed') {
        // Credentials are now fresh — proceed normally
        return undefined;
      }

      // Timeout: write the credentials-specific HALT marker BEFORE returning so
      // the retry loop's marker check exits immediately (no retry-budget burn,
      // no re-park) and the final HALT reason names the auth-window condition —
      // never the generic "retries exhausted" (adr-2026-07-04 §2/§3).
      const expiresAtStr = result.expiresAt ?? 'unparseable';
      const haltReason =
        `Operator credentials expired and refresh timed out after ${sh.authParkTimeoutMinutes} minutes.\n` +
        `Credentials file: ${result.credentialsPath}\n` +
        `Expires at: ${expiresAtStr}\n` +
        `Please refresh your OAuth token and re-queue this feature.`;
      const haltPath = join(this.projectRoot, HALT_MARKER);
      const haltExists = await accessFile(haltPath)
        .then(() => true)
        .catch(() => false);
      if (!haltExists) {
        await this.writeHaltMarker(haltReason + '\n', 'needs-human');
      }
      return { success: false, output: haltReason };
    }
  }

  private async recordDeterministicGateRepair(
    gate: string,
    failure: { reason: string; message: string },
  ): Promise<Awaited<ReturnType<typeof recordGateRepair>>> {
    return recordGateRepair(this.projectRoot, gate, { ...failure, observedAt: Date.now() });
  }

  /** Read the current verdict and its authoritative story sections as one route decision. */
  private async routeCurrentPrdAuditPlanGaps(
    state: ConductState,
    attemptRunId = this.currentRunId,
  ): Promise<PrdAuditPlanGapRoute> {
    const current = await readCurrentPrdAuditVerdict(this.projectRoot, {
      attemptRunId,
      config: this.config,
      git: this.prdAuditGit(),
    });
    if (current.kind === 'unreadable' || current.kind === 'invalidated') {
      this.prdAuditProjectionRefusal = `Cannot route PRD-audit findings: ${current.reason}`;
      return { kind: 'none' };
    }
    if (current.kind !== 'present' || !current.value.complete) return { kind: 'none' };
    const { value } = current;
    const storiesPath = await resolveFeatureStoriesPath(this.projectRoot, state.feature_desc);
    const storiesText = storiesPath ? await readFile(storiesPath, 'utf8').catch(() => '') : '';
    const findings = value.judgment.criterionJudgments
      .filter((judgment) => judgment.grade === 'PLAN_GAP')
      .map((judgment) => ({
        gate: 'prd_audit' as const,
        grade: 'PLAN_GAP' as const,
        criterion: judgment.criterionId,
        summary: judgment.evidence.trim() || `No approved plan task covers ${judgment.criterionId}.`,
      }));
    if (findings.length === 0) return { kind: 'none' };

    const haltOnAnyPlanGap = prdAuditHaltsOnAnyPlanGap(this.config);
    const blocking = findings.filter(
      (finding) => haltOnAnyPlanGap || criterionStorySection(storiesText, finding.criterion) !== 'negative',
    );
    if (blocking.length > 0) {
      return {
        kind: 'halt',
        haltClass: 'plan-gap',
        detail: `PLAN_GAP on ${blocking.map((finding) => finding.criterion).join(', ')}.`,
        findings,
      };
    }

    const hasOtherBlockingGrade =
      value.judgment.criterionJudgments.some(
        (judgment) => judgment.grade !== 'PASS' && judgment.grade !== 'PLAN_GAP',
      ) || value.judgment.noOwnerObservations.length > 0;
    if (hasOtherBlockingGrade) return { kind: 'none' };

    const recordedDispositions = [
      ...value.recordedDispositions,
      ...findings
        .filter(
          (finding) =>
            !value.recordedDispositions.some(
              (recorded) => recorded.criterionId === finding.criterion && recorded.grade === finding.grade,
            ),
        )
        .map((finding) => ({
          criterionId: finding.criterion,
          grade: finding.grade,
          decision: 'record' as const,
          rationale: 'Negative-path PLAN_GAP is recordable under the active PRD-audit policy.',
          authority: 'engine',
        })),
    ];
    try {
      await persistPrdAuditVerdict(
        this.projectRoot,
        {
          complete: value.complete,
          judgment: value.judgment,
          diagnostics: value.diagnostics,
          recordedDispositions,
        },
        { attemptId: value.attemptId, codeStamp: value.codeStamp },
      );
    } catch {
      this.prdAuditProjectionRefusal = `Unable to record accepted PRD-audit PLAN_GAP findings in ${PRD_AUDIT_VERDICT_PATH}.`;
      return { kind: 'none' };
    }
    return { kind: 'record', findings };
  }

  /**
   * Adapt the conductor's PR-operation Git seam to the verdict-validity
   * reader's richer result contract. The audit is always rooted at this
   * worktree; a failed probe is represented as a non-zero result so the
   * shared reader preserves its fail-closed rerun behavior.
   */
  private prdAuditGit(): RebaseGitRunner {
    return async (args) => {
      try {
        const result = await this.git(args, { cwd: this.projectRoot });
        const detailed = result as { stdout: string; stderr?: string; exitCode?: number };
        return {
          exitCode: detailed.exitCode ?? 0,
          stdout: detailed.stdout,
          stderr: detailed.stderr ?? '',
        };
      } catch (error) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: error instanceof Error ? error.message : String(error),
        };
      }
    };
  }

  /** Read OVER_SCOPE verdict rows after incorporating an operator-cleared halt acceptance. */
  /**
   * True when the current prd-audit report still carries FIXABLE or PLAN_GAP
   * findings, i.e. blockers the OVER_SCOPE acceptance route cannot close.
   * Fails closed: an unreadable or unparseable report never lets an accepted
   * scope decision swallow the rest of the round.
   */
  private async prdAuditHasNonScopeBlockingFindings(attemptRunId = this.currentRunId): Promise<boolean> {
    // The rendered report is deliberately not a routing input. An unavailable
    // typed verdict is fail-closed so an accepted scope decision cannot hide a
    // concurrent repair or plan blocker.
    const current = await readCurrentPrdAuditVerdict(this.projectRoot, {
      attemptRunId,
      config: this.config,
      git: this.prdAuditGit(),
    });
    if (current.kind !== 'present' || !current.value.complete) return true;
    return current.value.judgment.criterionJudgments.some(
      (finding) => finding.grade === 'FIXABLE' || finding.grade === 'PLAN_GAP',
    );
  }

  /** Record bounded PRD entry failures without replacing durable authority. */
  private async emitPrdWideningRejections(
    reason: string,
    sourceIds: readonly string[] = ['prd-audit:entry'],
  ): Promise<void> {
    for (const sourceId of [...new Set(sourceIds)].slice(0, 5)) {
      await this.events.emit({
        type: 'prd_widening_reconciled',
        sourceId,
        outcome: 'rejected',
        reason,
      });
    }
  }

  /**
   * The audit provider must never see an editable clear before its immutable
   * offer and any prior v1 authority have been recovered.  This is shared by
   * the serial dispatcher and the validation-group member because both use
   * the same StepRunner dispatch boundary below.
   */
  private async preparePrdWideningBeforeAudit(): Promise<string | undefined> {
    this.prdWideningReviewContext = undefined;
    const entryPaths = [
      join(this.projectRoot, '.pipeline', 'HALT.cleared'),
      join(this.projectRoot, '.pipeline', 'accepted-widenings.json'),
      join(this.projectRoot, '.pipeline', 'remediation-cases.json'),
    ];
    let entryState: readonly boolean[];
    try {
      entryState = await Promise.all(
        entryPaths.map(async (path) => {
          try {
            await accessFile(path);
            return true;
          } catch (error) {
            const code =
              typeof error === 'object' && error !== null && 'code' in error
                ? (error as { code?: unknown }).code
                : undefined;
            if (code === 'ENOENT' || code === 'ENOTDIR') return false;
            throw error;
          }
        }),
      );
    } catch {
      await this.emitPrdWideningRejections('persistence-failed');
      return renderPrdWideningRecovery(
        'persistence-failed',
        entryPaths.map((path) => relative(this.projectRoot, path)),
      );
    }
    // A clean first audit has no authority to capture or recover. Defer
    // worktree identity until a clear or durable widening state actually
    // needs to be bound; otherwise ordinary audit completion must not become
    // a foreign-history halt merely because it has no widening to reconcile.
    if (!entryState.some(Boolean)) return undefined;
    let priorHalt = '';
    if (entryState[0]) {
      try {
        priorHalt = await readFile(entryPaths[0]!, 'utf8');
      } catch {
        await this.emitPrdWideningRejections('persistence-failed');
        return renderPrdWideningRecovery('persistence-failed', ['.pipeline/HALT.cleared']);
      }
    }
    const feature = await resolveBuildReviewFeatureIdentity(this.projectRoot);
    if (!feature) {
      await this.emitPrdWideningRejections('foreign-feature');
      return renderPrdWideningRecovery('foreign-feature', []);
    }
    const wideningFeature = { version: 1 as const, repository: feature.repository, feature: feature.feature };
    const caseFeature = { version: 'v1' as const, repository: feature.repository, feature: feature.feature };
    let operator: string | undefined;
    try {
      const identity = await resolveDaemonOwner(await readMachineOwnerConfig(), this.gh, this.projectRoot);
      operator = identity.resolved ? identity.id : undefined;
    } catch {
      /* capture reports missing attribution without granting authority */
    }
    const caseStore = new RemediationCaseStore(this.projectRoot, caseFeature);
    const decisionStore = new AcceptedWideningDecisionStore(this.projectRoot, wideningFeature);
    const prepared = await preparePrdWideningEntry({
      projectRoot: this.projectRoot,
      feature: wideningFeature,
      priorHalt,
      capture: { operator, offerStore: caseStore, decisionStore },
    });
    if (prepared.migration.kind === 'failed') {
      await this.emitPrdWideningRejections(prepared.migration.reason);
      return renderPrdWideningRecovery(PRD_WIDENING_MIGRATION_FAILURE_RECOVERY[prepared.migration.reason], [
        '.pipeline/accepted-widenings.json',
        '.pipeline/remediation-cases.json',
      ]);
    }
    if (prepared.migration.kind === 'migrated') {
      for (const decision of prepared.migration.decisions) {
        await this.events.emit({
          type: 'prd_widening_reconciled',
          sourceId: decision.originalSource?.id ?? decision.criterion,
          caseId: decision.originalCaseId,
          decisionId: decision.id,
          outcome: 'recovered',
        });
      }
    }
    // Persisted sibling decisions remain observable even when another entry
    // is rejected below; the failure never erases already-valid authority.
    for (const decision of prepared.capture.captured) {
      await this.events.emit({
        type: 'prd_widening_reconciled',
        sourceId: decision.originalSource?.id ?? decision.criterion,
        caseId: decision.originalCaseId,
        decisionId: decision.id,
        outcome: 'imported',
      });
    }
    if (prepared.capture.defects.length > 0) {
      for (const defect of prepared.capture.defects) {
        await this.emitPrdWideningRejections(defect.kind, [
          defect.criterion ?? defect.offerEntryId ?? 'prd-audit:entry',
        ]);
      }
      const grouped = new Map<PrdWideningRecoveryReason, string[]>();
      for (const defect of prepared.capture.defects) {
        const reason = PRD_WIDENING_CAPTURE_DEFECT_RECOVERY[defect.kind];
        const records = grouped.get(reason) ?? [];
        records.push(defect.criterion ?? defect.offerEntryId ?? 'prd-audit:entry');
        grouped.set(reason, records);
      }
      return [...grouped].map(([reason, records]) => renderPrdWideningRecovery(reason, records)).join('\n');
    }
    const decisions = await decisionStore.read();
    if (decisions.kind !== 'absent' && decisions.kind !== 'valid') {
      await this.emitPrdWideningRejections(`decision-read-${decisions.kind}`);
      return renderPrdWideningRecovery('persistence-failed', ['.pipeline/accepted-widenings.json']);
    }
    // The audit receives immutable original authority as judgment context.
    // Routing still requires a typed, fresh relation after its report exists.
    this.prdWideningReviewContext = {
      version: 'v1',
      decisions:
        decisions.kind === 'valid'
          ? decisions.state.decisions.filter((decision) => decision.originalSource !== undefined)
          : [],
    };
    return undefined;
  }

  /**
   * Reconcile a replacement NC report through the only provider dispatch that
   * accepts a native result.  The call is deliberately after capture and
   * outside both stores' leases; publication rechecks the snapshot under its
   * mutation boundary.
   */
  private async reconcileCurrentPrdWidening(
    report: PrdAuditReport,
    relations: ReadonlyMap<string, IntentRelation>,
    reportText: string,
    state: ConductState | undefined,
    attemptRunId = this.currentRunId,
  ): Promise<string | undefined> {
    const visible = report.findings.filter(
      (finding) =>
        finding.grade === 'OVER_SCOPE' &&
        isPrdAuditNoOwnerOrdinal(finding.criterion) &&
        relations.get(finding.criterion) === 'outside-visible',
    );
    if (!visible.length) return undefined;
    const feature = await resolveBuildReviewFeatureIdentity(this.projectRoot);
    if (!feature) {
      await this.emitPrdWideningRejections('foreign-feature');
      return renderPrdWideningRecovery('foreign-feature', []);
    }
    const caseFeature = { version: 'v1' as const, repository: feature.repository, feature: feature.feature };
    const decisionFeature = { version: 1 as const, repository: feature.repository, feature: feature.feature };
    const caseStore = new RemediationCaseStore(this.projectRoot, caseFeature);
    const decisionStore = new AcceptedWideningDecisionStore(this.projectRoot, decisionFeature);
    const [storedCases, storedDecisions] = await Promise.all([caseStore.read(), decisionStore.read()]);
    if (!storedCases.ok || (storedDecisions.kind !== 'absent' && storedDecisions.kind !== 'valid')) {
      await this.emitPrdWideningRejections('persistence-failed', visible.map(prdWideningSourceId));
      return renderPrdWideningRecovery(
        'persistence-failed',
        visible.map((finding) => finding.criterion),
      );
    }
    let prdCases = prdWideningCasesForState(storedCases.state);
    // Only the first observed source opens an authority offer. Once this
    // feature has history, every unmatched source (including a renumbered NC)
    // enters the semantic coordinator instead of minting report-local authority.
    const newFindings = prdCases.length === 0 ? visible : [];
    if (newFindings.length > 0) {
      const offers = await persistPrdWideningOffers(
        this.projectRoot,
        caseFeature,
        newFindings.map((finding) => ({
          criterion: finding.criterion,
          sourceId: prdWideningSourceId(finding),
          evidence: finding.evidence.trim() || `Unplanned behavior for ${finding.criterion}.`,
          reportSnapshot: reportText,
          relation: 'outside-visible' as const,
        })),
      );
      if (!offers.ok) {
        await this.emitPrdWideningRejections('persistence-failed', newFindings.map(prdWideningSourceId));
        return renderPrdWideningRecovery(
          'persistence-failed',
          newFindings.map((finding) => finding.criterion),
        );
      }
      for (const offer of offers.offers) {
        await this.events.emit({
          type: 'prd_widening_reconciled',
          sourceId: offer.originalSource.id,
          caseId: offer.originalCaseId,
          outcome: 'offer',
        });
      }
      const refreshedCases = await caseStore.read();
      if (!refreshedCases.ok) {
        await this.emitPrdWideningRejections('persistence-failed', newFindings.map(prdWideningSourceId));
        return renderPrdWideningRecovery(
          'persistence-failed',
          newFindings.map((finding) => finding.criterion),
        );
      }
      prdCases = prdWideningCasesForState(refreshedCases.state);
    }
    const context = buildPrdWideningContext(
      report,
      prdCases,
      storedDecisions.kind === 'valid' ? storedDecisions.state.decisions : [],
      relations,
    );
    if (!context.ok) {
      const reason = `context-overflow:${context.dimension} actual=${context.actual} limit=${context.limit}`;
      await this.emitPrdWideningRejections(reason, visible.map(prdWideningSourceId));
      return renderPrdWideningRecovery('context-overflow', [reason, ...visible.map(prdWideningSourceId)]);
    }
    // An exact original offer waits for an explicit operator decision. Once
    // that decision exists, it must still receive a published fresh relation:
    // source equality is provenance, not the current code/report validation
    // that completion requires. The coordinator reuses a current relation
    // without a provider call and rejudges stale evidence when necessary.
    const currentDecisions = storedDecisions.kind === 'valid' ? storedDecisions.state.decisions : [];
    const needsReconciliation = context.value.currentSources.some((source) => {
      const originalCase = prdCases.find((record) =>
        record.originalSources.some(
          (original) => original.sourceId === source.id && original.snapshot === source.evidence,
        ),
      );
      return (
        originalCase === undefined || currentDecisions.some((decision) => decision.originalCaseId === originalCase.id)
      );
    });
    if (!needsReconciliation || !state) return undefined;
    const readCodeDigest = async (): Promise<string> => {
      const [head, diff] = await Promise.all([
        currentCommitSha(this.projectRoot),
        this.git(['diff', '--no-ext-diff', '--binary', 'HEAD'], { cwd: this.projectRoot })
          .then((result) => result.stdout)
          .catch(() => ''),
      ]);
      return createHash('sha256')
        .update(head ?? '')
        .update(diff)
        .digest('hex');
    };
    const freshness = {
      sample: async () => {
        const currentVerdict = await readCurrentPrdAuditVerdict(this.projectRoot, {
          attemptRunId,
          config: this.config,
          git: this.prdAuditGit(),
        });
        const currentTyped =
          currentVerdict.kind === 'present' && currentVerdict.value.complete
            ? prdAuditTypedRouteReport(currentVerdict.value)
            : undefined;
        const currentSources =
          currentTyped === undefined
            ? []
            : currentTyped.report.findings
                .filter(
                  (finding) =>
                    finding.grade === 'OVER_SCOPE' &&
                    isPrdAuditNoOwnerOrdinal(finding.criterion) &&
                    currentTyped.relations.get(finding.criterion) === 'outside-visible',
                )
                .map((finding) => ({
                  id: prdWideningSourceId(finding),
                  evidence: finding.evidence,
                  prdIds: finding.prdIds,
                }));
        const currentDecision = await decisionStore.read();
        return {
          // Persisted decision projection is engine-owned output, not reviewer
          // input. Hash the typed source-bearing result so rendering a report
          // cannot invalidate its own exact replay.
          reportDigest: createHash('sha256')
            .update(
              JSON.stringify(
                currentTyped === undefined
                  ? { unavailable: currentVerdict.kind }
                  : { findings: currentTyped.report.findings, relations: [...currentTyped.relations] },
              ),
            )
            .digest('hex'),
          sourceDigest: createHash('sha256').update(JSON.stringify(currentSources)).digest('hex'),
          codeDigest: await readCodeDigest(),
          feature: `${caseFeature.repository}\u0000${caseFeature.feature}`,
          decisionRevision:
            currentDecision.kind === 'valid'
              ? (currentDecision.state.decisions.at(-1)?.revision ?? 0)
              : currentDecision.kind === 'absent'
                ? 0
                : -1,
          contractVersion: 'v2',
        };
      },
    };
    const codeDigest = await readCodeDigest();
    const remediateModelPolicy = this.modelPolicyForStep('remediate');
    const publication = await coordinatePrdWidening({
      store: caseStore,
      context: context.value,
      freshness,
      decisionStore,
      codeDigest,
      readCodeDigest,
      // The coordinator performs its exact-replay read before calling this
      // judge. A restart consequently reuses committed relations without a
      // second semantic remediate dispatch.
      judge: async () => {
        const judgement = await this.stepRunner.run('remediate', state, {
          remediationRequest: {
            mode: 'prd-widening-reconciliation',
            projection: JSON.stringify(context.value),
            nativeSchema: PRD_WIDENING_RECONCILIATION_SCHEMA,
          },
        });
        if (!judgement.success) throw new Error(judgement.output ?? 'reconciliation provider failed');
        if (judgement.finalStructuredResult === undefined) throw new Error('missing native reconciliation result');
        return judgement.finalStructuredResult;
      },
      mechanicalFailure: {
        // The coordinator consumes this bounded remediate allowance only for
        // mechanical failures; it never charges BUILD or plan-growth counters.
        remainingAttempts: resolveStepConfig(
          'remediate',
          phaseForStep('remediate'),
          remediateModelPolicy,
          this.config,
          { tier: state.complexity_tier },
        ).max_retries,
        classify: (error) => {
          const detail = error instanceof Error ? error.message : String(error);
          if (/timeout|timed out/i.test(detail)) return 'timeout';
          if (/unavailable|unsupported|not available/i.test(detail)) return 'unavailable';
          return 'invalid';
        },
      },
      now: new Date().toISOString(),
    });
    if (publication.kind === 'failed') {
      const recoveryReason =
        publication.reason === 'stale-context'
          ? 'stale-relation'
          : publication.reason === 'timeout'
            ? 'provider-timeout'
            : publication.reason === 'unavailable'
              ? 'provider-unavailable'
              : publication.reason === 'attempts-exhausted'
                ? 'attempts-exhausted'
                : 'invalid-provider-result';
      await this.emitPrdWideningRejections(
        publication.reason === 'attempts-exhausted' && publication.lastMechanicalFailure !== undefined
          ? `${recoveryReason}:${publication.lastMechanicalFailure}`
          : recoveryReason,
        visible.map(prdWideningSourceId),
      );
      return renderPrdWideningRecovery(recoveryReason, visible.map(prdWideningSourceId));
    }
    for (const result of publication.result.results) {
      await this.events.emit({
        type: 'prd_widening_reconciled',
        sourceId: result.sourceId,
        caseId: result.kind === 'same-case' ? result.caseId : undefined,
        outcome: publication.reused ? 'reused' : result.kind,
        reason: result.reason,
      });
    }
    const uncertain = publication.result.results.filter((result) => result.kind === 'uncertain');
    if (uncertain.length > 0) {
      await this.emitPrdWideningRejections(
        'uncertain-relation',
        uncertain.map((result) => result.sourceId),
      );
      return renderPrdWideningRecovery(
        'uncertain-relation',
        uncertain.map((result) => result.sourceId),
      );
    }
    return undefined;
  }

  private async routeCurrentPrdAuditOverScope(
    _featureDesc?: string,
    state?: ConductState,
    attemptRunId = this.currentRunId,
  ): Promise<PrdAuditOverScopeRoute> {
    const current = await readCurrentPrdAuditVerdict(this.projectRoot, {
      attemptRunId,
      config: this.config,
      git: this.prdAuditGit(),
    });
    if (current.kind === 'unreadable' || current.kind === 'invalidated') {
      this.prdAuditProjectionRefusal = `Cannot route PRD-audit findings: ${current.reason}`;
      return { kind: 'none' };
    }
    if (current.kind !== 'present' || !current.value.complete) return { kind: 'none' };
    const { value } = current;
    const typed = prdAuditTypedRouteReport(value);
    const typedSnapshot = JSON.stringify({
      judgment: value.judgment,
      diagnostics: value.diagnostics,
    });
    const recovery = await this.reconcileCurrentPrdWidening(
      typed.report,
      typed.relations,
      typedSnapshot,
      state,
      attemptRunId,
    );
    if (recovery) {
      return {
        kind: 'halt',
        haltClass: OVER_SCOPE_HALT_CLASS,
        detail: recovery,
        findings: [],
        undecided: [],
        refused: [],
      };
    }
    const blockingFindings = new Map(
      typed.report.findings
        .filter(
          (finding) => finding.grade === 'OVER_SCOPE' && typed.relations.get(finding.criterion) === 'outside-visible',
        )
        .map((finding) => [
          finding.criterion,
          finding.evidence.trim() || `Unplanned behavior for ${finding.criterion}.`,
        ]),
    );
    if (!typed.report.findings.some((finding) => finding.grade === 'OVER_SCOPE')) {
      return { kind: 'none' };
    }
    const feature = await resolveBuildReviewFeatureIdentity(this.projectRoot);
    if (!feature) {
      return {
        kind: 'halt',
        haltClass: OVER_SCOPE_HALT_CLASS,
        detail: renderPrdWideningRecovery('foreign-feature', []),
        findings: [],
        undecided: [],
        refused: [],
      };
    }
    const caseStore = new RemediationCaseStore(this.projectRoot, {
      version: 'v1',
      repository: feature.repository,
      feature: feature.feature,
    });
    const decisionStore = new AcceptedWideningDecisionStore(this.projectRoot, {
      version: 1,
      repository: feature.repository,
      feature: feature.feature,
    });
    const [cases, decisions] = await Promise.all([caseStore.read(), decisionStore.read()]);
    if (!cases.ok || (decisions.kind !== 'absent' && decisions.kind !== 'valid')) {
      return {
        kind: 'halt',
        haltClass: OVER_SCOPE_HALT_CLASS,
        detail: renderPrdWideningRecovery('persistence-failed', [...blockingFindings.keys()]),
        findings: [],
        undecided: [],
        refused: [],
      };
    }
    const route = routeTypedPrdAuditOverScope(
      typed.report,
      typed.relations,
      decisions.kind === 'valid' ? decisions.state.decisions : [],
      prdWideningCasesForState(cases.state),
    );
    // D8: recorded decisions project into the verdict artifact whichever way
    // the route went. A halted route carries the same findings — including the
    // refusal that caused the halt — and previously persisted none of them.
    // Refusal-rework carries the same recorded findings so the verdict keeps
    // the effective disposition even when the round is routed to rework.
    if (route.kind === 'record' || route.kind === 'halt' || route.kind === 'refusal-rework') {
      const updated = new Map(
        value.recordedDispositions.map((recorded) => [`${recorded.criterionId}\u0000${recorded.grade}`, recorded]),
      );
      for (const finding of route.findings) {
        const next: PersistedPrdAuditVerdict['recordedDispositions'][number] = {
          criterionId: finding.criterion,
          grade: finding.grade,
          decision: finding.decision ?? 'record',
          rationale: finding.rationale ?? 'The engine recorded this PRD-audit scope finding.',
          authority: finding.decision === undefined ? 'engine' : (finding.operator ?? 'operator'),
        };
        const key = `${next.criterionId}\u0000${next.grade}`;
        // A later durable decision is the effective disposition for this
        // criterion/grade pair. Keep the reviewer judgment above intact, but
        // always replace this derived handoff rather than preserving a stale
        // accept/refuse decision or attribution from an earlier route.
        updated.set(key, next);
      }
      const recordedDispositions: PersistedPrdAuditVerdict['recordedDispositions'] = [...updated.values()];
      try {
        await persistPrdAuditVerdict(
          this.projectRoot,
          {
            complete: value.complete,
            judgment: value.judgment,
            diagnostics: value.diagnostics,
            recordedDispositions,
          },
          { attemptId: value.attemptId, codeStamp: value.codeStamp },
        );
      } catch {
        // D8's projection refusal is an evidentiary defect on the same
        // operator-facing over-scope route, never a generic side channel.
        // A record route must become a halt so completion cannot pass while
        // the decision is absent from the verdict artifact.
        const defects = [
          {
            kind: 'unrenderable-decision',
            message: `recorded findings could not be persisted to ${PRD_AUDIT_VERDICT_PATH}`,
          },
        ];
        if (route.kind === 'record' || route.kind === 'refusal-rework') {
          return {
            kind: 'halt',
            haltClass: OVER_SCOPE_HALT_CLASS,
            detail: renderPrdWideningRecovery(
              'projection-failed',
              route.findings.map((finding) => `prd-audit:${finding.criterion}`),
            ),
            findings: route.findings,
            undecided: [],
            refused: [],
            defects,
          };
        }
        return {
          ...route,
          detail: renderPrdWideningRecovery(
            'projection-failed',
            route.findings.map((finding) => `prd-audit:${finding.criterion}`),
          ),
          defects,
        };
      }
    }
    return route;
  }

  /**
   * Apply Task 24/25's PRD-audit exception routes once, for either the
   * serial tail or the concurrent SHIP join. Route order deliberately
   * mirrors the serial baseline: a blocking PLAN_GAP is surfaced before an
   * OVER_SCOPE decision from the same report.
   */
  private async routeCurrentPrdAudit(
    state: ConductState,
    attemptRunId = this.currentRunId,
  ): Promise<CurrentPrdAuditRoute> {
    this.prdAuditProjectionRefusal = undefined;
    const planGapRoute = await this.routeCurrentPrdAuditPlanGaps(state, attemptRunId);
    const overScopeRoute =
      planGapRoute.kind === 'halt'
        ? undefined
        : await this.routeCurrentPrdAuditOverScope(state.feature_desc, state, attemptRunId);

    // D8 first: a decision that could not be projected blocks with its own
    // named reason, whatever the content route would otherwise have done.
    if (this.prdAuditProjectionRefusal) {
      const reason = this.prdAuditProjectionRefusal;
      this.prdAuditProjectionRefusal = undefined;
      return { kind: 'projection-halt', reason };
    }
    if (planGapRoute.kind === 'halt') return { kind: 'plan-gap-halt', route: planGapRoute };
    if (overScopeRoute?.kind === 'halt') return { kind: 'over-scope-halt', route: overScopeRoute };
    if (overScopeRoute?.kind === 'refusal-rework') return { kind: 'over-scope-refusal-rework', route: overScopeRoute };

    return planGapRoute.kind === 'record' || overScopeRoute?.kind === 'record' ? { kind: 'record' } : { kind: 'none' };
  }

  /**
   * Dispatch the /remediate planner over a blocking SHIP gate and translate its
   * structured plan into a loop decision. One planner serves every gate — only
   * the dispatch context and the hint's gap-artifact pointer differ. Mixed
   * plans route the autonomous fixes first (the human gaps re-surface on the
   * next gate pass and halt then). A missing/stale/unusable plan is `none` —
   * the caller falls through to its deterministic fallback or the generic HALT.
   */
  /**
   * Refusal rework has one terminal shape regardless of whether the audit ran
   * in the serial tail or the validation join.  Keep the write itself here so
   * a new join path cannot accidentally fall back to generic DECIDE prose.
   */
  private async writeRefusalReworkHalt(
    detail: string,
    refused: readonly OverScopeRenderableFinding[],
    plannerFault?: string,
  ): Promise<string> {
    const refusedReason = renderPrdAuditScopeHalt(detail, renderOverScopeDecisionBlock(refused, refused, []));
    // The refusal decision remains the terminal authority for this round,
    // but an exhausted typed planner must not disappear behind that stable
    // decision block.  Keep the existing bytes exactly when no dispatch was
    // attempted (for example a spent allowance).
    const reason =
      plannerFault === undefined ? refusedReason : `${refusedReason}\n\nRemediation planner fault: ${plannerFault}`;
    await this.writeHaltMarker(reason + '\n', OVER_SCOPE_HALT_CLASS);
    return reason;
  }

  /** Persist the bounded escalation shared by every routed admission fence. */
  private async recordRoutingFenceHalt(
    slug: string,
    detail: string,
  ): Promise<{
    detail: string;
    haltClass: 'mechanical' | 'needs-human';
  }> {
    const affected = await diagnoseAffectedRounds(this.projectRoot, slug);
    const stall = await recordRoundStall(
      this.projectRoot,
      slug,
      {
        kind: 'stalled',
        detail,
        rounds: affected.kind === 'affected' ? affected.rounds : [],
      },
      this.events,
    );
    return { detail: stall.detail, haltClass: stall.haltClass ?? 'needs-human' };
  }

  /**
   * The sole routed-admission fence result.  Keeping the fence marker and
   * bounded-stall receipt together prevents a new consumer from restoring a
   * fixed mechanical class (and therefore an unbounded retry loop).
   */
  private async boundedRoutingFenceHalt(
    slug: string,
    detail: string,
  ): Promise<{
    kind: 'halt';
    detail: string;
    haltClass: 'mechanical' | 'needs-human';
    routingFence: true;
  }> {
    const stall = await this.recordRoutingFenceHalt(slug, detail);
    return { kind: 'halt', detail: stall.detail, haltClass: stall.haltClass, routingFence: true };
  }

  /** A refused admission fence defers routing; it does not reopen scope. */
  private async writeRoutingFenceRefusalHalt(
    detail: string,
    haltClass: string | undefined,
    refused: readonly OverScopeRenderableFinding[],
  ): Promise<string> {
    const reason = `${detail}\nFindings: ${[...new Set(refused.map((finding) => finding.criterion))].join(', ')}`;
    await this.writeHaltMarker(
      `${reason}\n`,
      haltClass === 'mechanical' || haltClass === 'needs-human' ? haltClass : 'needs-human',
    );
    return reason;
  }

  /**
   * A refusal whose prd_audit allowance is spent halts as a recoverable
   * kickback cap: the refused block stays visible, but the class, cap evidence
   * and halt generation are the ones `kickback-budget raise` requires. Writing
   * it as `over-scope` left re-deciding as the only lever, which re-halts the
   * same way on every lap (#2746). An unreadable ledger cannot establish
   * exhaustion and keeps the fail-closed refused block.
   */
  private async writeRefusalReworkAllowanceHalt(
    slug: string | undefined,
    detail: string,
    refused: readonly OverScopeRenderableFinding[],
    blocker: RefusalReworkAllowanceBlocker,
    tier: ConductState['complexity_tier'],
  ): Promise<string> {
    if (blocker.kind === 'unreadable') return this.writeRefusalReworkHalt(detail, refused);
    const refusedBlock = renderPrdAuditScopeHalt(detail, renderOverScopeDecisionBlock(refused, refused, []));
    const findings = `Findings: ${[...new Set(refused.map((finding) => finding.criterion))].join(', ')}`;
    let generation: string | undefined;
    let entry: KickbackGateEntry | undefined;
    try {
      entry = await recordKickbackCapEvidence(this.projectRoot, 'prd_audit', {
        consumed: blocker.consumed,
        limit: blocker.limit,
        latestReason: findings,
        allowance: blocker.allowance,
      });
      generation = entry.capEvidence?.haltGeneration;
    } catch {
      // Without durable evidence a raise cannot bind to this halt; keep the
      // refused block actionable as today.
      return this.writeRefusalReworkHalt(detail, refused);
    }
    const reason = this.withActiveChild(
      `Refusal rework halted: prd_audit ${blocker.allowance} allowance exhausted.\n` +
        `${renderKickbackBudgetView(
          entry,
          'prd_audit',
          blocker.fallbackLapCap,
          blocker.growth,
          undefined,
          undefined,
          0,
          resolveRemediationLapAllowance('prd_audit', this.config, tier),
        )}\n${findings}\n\n` +
        `${refusedBlock}\n\n` +
        renderKickbackRecoveryHint({ slug, gate: 'prd_audit', allowance: blocker.allowance }),
    );
    await this.writeHaltMarker(
      `${reason}\n${generation === undefined ? '' : `Kickback halt generation: ${generation}\n`}`,
      KICKBACK_CAP_HALT_CLASS,
    );
    return reason;
  }

  private async planRemediation(
    state: ConductState,
    steps: StepDefinition[],
    dispatchContext: string,
    hintSource: RemediationHintSource & {
      /** Raw rows remain durable routing evidence for a consolidated join. */
      readonly consolidatedManualTestFailRows?: readonly string[];
    },
    attemptRunId = this.currentRunId,
  ): Promise<
    | { kind: 'route'; target: StepName; hint: string; evidence: string }
    | {
        kind: 'halt';
        detail: string;
        haltClass?: KickbackCapHaltClass | 'mechanical' | 'needs-human';
        kickbackOutcome?: string;
        /** The planner did not bind every refusal; `detail` is the refused block itself. */
        refusalAdmissionRejected?: true;
        /** A route-admission fence is routing deferral, never an over-scope decision request. */
        routingFence?: true;
      }
    | { kind: 'none'; reason: string }
  > {
    // All production callers supply the provenance array. Keep this private
    // routing seam tolerant of legacy direct callers while the older fixture
    // shape is still in use; absent provenance is simply not prd_audit work.
    const remediationEvidenceSources = hintSource.evidence ?? [];
    // Refusals stay on the normal event spine. This is intentionally the
    // existing gate_blocked member: remediation has no independent telemetry
    // file or side channel, and the existing persistence subscriber already
    // carries this detail.
    const reportRefusal = async (reason: string): Promise<void> => {
      try {
        await this.events.emit({
          type: 'gate_blocked',
          step: remediationEvidenceSources[0]?.gate ?? 'remediate',
          reason,
        });
      } catch {
        // Observability must not hide the refusal itself.
      }
    };
    // A route can remain pending while an operator records scope acceptance.
    // Re-evaluate the durable authority immediately before invoking
    // /remediate, so an accepted-only report neither consumes a repair lap nor
    // creates a synthetic repair obligation from stale routing state.
    let prdAuditVerdict: PersistedPrdAuditVerdict | undefined;
    // A refusal-rework round re-derives its refused-block fallback from the
    // fresh over-scope route, not from the (stale) caller hint. Keep the route
    // hoisted so admission and rejection can render the same decision block.
    let prdAuditOverScopeRoute: PrdAuditOverScopeRoute | undefined;
    if (remediationEvidenceSources.some((provenance) => provenance.gate === 'prd_audit')) {
      // The rendered Markdown report is deliberately not a remediation input.
      // A legacy or corrupt report cannot invent a repair route after the
      // typed-verdict migration; normal lifecycle handling will request a
      // current audit instead.
      const current = await readCurrentPrdAuditVerdict(this.projectRoot, {
        attemptRunId,
        config: this.config,
        git: this.prdAuditGit(),
      });
      if (current.kind === 'absent') {
        return { kind: 'none', reason: `prd-audit has no current typed verdict at ${PRD_AUDIT_VERDICT_PATH}` };
      }
      if (current.kind === 'invalidated') {
        return { kind: 'none', reason: `prd-audit needs a fresh audit: ${current.reason}` };
      }
      if (current.kind === 'unreadable') {
        const detail = `PRD audit verdict mechanical fault: ${current.reason}`;
        await reportRefusal(detail);
        return { kind: 'halt', haltClass: 'mechanical', detail };
      }
      if (!current.value.complete) {
        const detail = `PRD audit verdict is incomplete: ${current.value.diagnostics.join('; ')}`;
        await reportRefusal(detail);
        return { kind: 'halt', haltClass: 'mechanical', detail };
      }
      prdAuditVerdict = current.value;
      const overScopeRoute = await this.routeCurrentPrdAuditOverScope(state.feature_desc, state, attemptRunId);
      prdAuditOverScopeRoute = overScopeRoute;
      // Accepted-only scope closes the round. The scope router inspects only
      // OVER_SCOPE rows, so a recorded acceptance may coexist with FIXABLE or
      // PLAN_GAP findings, or with a sibling gate's findings on a validation-
      // group round (S5.3). Those retain their independent remediation route.
      if (
        overScopeRoute.kind === 'record' &&
        remediationEvidenceSources.every((provenance) => provenance.gate === 'prd_audit') &&
        !(await this.prdAuditHasNonScopeBlockingFindings(attemptRunId))
      ) {
        return { kind: 'none', reason: 'the recorded prd-audit scope acceptance closes the only blocking finding' };
      }
      if (overScopeRoute.kind === 'halt') {
        return {
          kind: 'halt',
          haltClass: 'needs-human',
          detail:
            `prd-audit scope acceptance remains blocking — ${overScopeRoute.detail}` +
            `\n\n${renderOverScopeDecisionBlock(
              [...overScopeRoute.undecided, ...overScopeRoute.refused],
              overScopeRoute.refused,
              overScopeRoute.defects ?? [],
            )}`,
        };
      }
    }
    // Re-deliver crash-left reconciliation events before the planner sees the
    // same durable case history. This keeps the event spine's at-least-once
    // handoff ahead of the next as-built projection.
    if (remediationEvidenceSources.some((source) => source.gate === 'architecture_review_as_built')) {
      const feature = await resolveBuildReviewFeatureIdentity(this.projectRoot);
      if (feature) {
        const store = new RemediationCaseStore(this.projectRoot, {
          version: 'v1',
          repository: feature.repository,
          feature: feature.feature,
        });
        await drainRemediationCaseOutbox(store, async (event) => this.events.emitOrThrow(event));
      }
    }
    const projectionResult = await buildRemediationProjection(
      this.projectRoot,
      {
        source: remediationProjectionSource(hintSource.source),
        activePlanPath: (await this.getActivePlanPath()) ?? undefined,
        featureDesc: state.feature_desc,
        attemptRunId,
        config: this.config,
        git: this.prdAuditGit(),
        includedGates: remediationEvidenceSources.map((evidence) => evidence.gate),
        ...(hintSource.source === 'build_stall' || hintSource.source === 'build_stall_zero_work'
          ? { evidenceFile: remediationEvidenceSources.find((evidence) => evidence.gate === 'build')?.evidenceFile }
          : {}),
        ...(prdAuditOverScopeRoute?.kind === 'refusal-rework' ? { refusals: prdAuditOverScopeRoute.refusals } : {}),
      },
      this.remediationProjectionLimitOverrides,
    );
    if (!projectionResult.ok) {
      const { source, dimension, actual, limit, detail } = projectionResult.fault;
      const bounds = actual === undefined || limit === undefined ? '' : ` (actual ${actual}, limit ${limit})`;
      // Only the operator-owned as-built history can require a human decision.
      // Every other projection input fault is a mechanical validator failure,
      // including PRD-only ledger and artifact faults.
      const haltClass =
        dimension === 'prior-as-built-cases' || source === 'remediation case store' ? 'needs-human' : 'mechanical';
      return this.haltForRemediationValidatorFault(
        state,
        hintSource,
        `remediation projection input fault: source ${source}` +
          `${dimension === undefined ? '' : `, dimension ${dimension}`}${bounds}: ${detail}`,
        haltClass,
      );
    }
    const remediateModelPolicy = this.modelPolicyForStep('remediate');
    const maxAttempts = resolveStepConfig('remediate', phaseForStep('remediate'), remediateModelPolicy, this.config, {
      tier: state.complexity_tier,
    }).max_retries;
    let typedPlan: Awaited<ReturnType<typeof readTypedRemediationPlan>> | undefined;
    let lastFault = 'remediation planner produced no current typed plan';
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const attemptId = randomUUID();
      const dispatch = await this.stepRunner.run('remediate', state, {
        runId: attemptId,
        // A retry that cannot see why the prior attempt was rejected repeats
        // it verbatim and burns the whole allowance on one defect (seen as
        // three identical owner-binding rejections, then a needs-human halt).
        // Each fresh one-shot carries the prior attempt's named fault.
        retryReason: attempt === 0 ? dispatchContext : withPriorRemediationAttemptFault(dispatchContext, lastFault),
        remediationRequest: { mode: 'gap-plan', projection: projectionResult.projection },
        ...(this.activeRegionChild === undefined ? {} : { child: this.activeRegionChild }),
      });

      // The native-schema preflight is a deterministic engine capability
      // check. It cannot become true on a provider retry, so preserve its
      // provider/capability diagnostic and halt before retry accounting.
      if (
        dispatch.output !== undefined &&
        dispatch.output.startsWith('remediate gap-plan cannot enforce its native output schema')
      ) {
        return this.haltForRemediationValidatorFault(state, hintSource, dispatch.output);
      }

      // These are already classified at the provider boundary. They are not
      // malformed or absent plans, so do not turn a credential, throttle, or
      // exhausted provider set into a structured-output diagnostic.
      const providerUnavailable =
        dispatch.attempts !== undefined &&
        dispatch.attempts.length > 0 &&
        dispatch.attempts.every((providerAttempt) => providerAttempt.outcome === 'unavailable');
      if (dispatch.authFailure || dispatch.rateLimited || providerUnavailable) {
        return {
          kind: 'none',
          reason: dispatch.output ?? 'remediation provider is unavailable',
        };
      }

      if (!dispatch.success) {
        lastFault = dispatch.output ?? 'remediation planner dispatch failed';
        const rejections = remediationDispositionRejectionsFromDispatchOutput(dispatch.output);
        if (rejections.length > 0) {
          for (const rejection of rejections) {
            await this.events.emit({
              type: 'remediation_disposition_rejected',
              ...rejection,
              accepted: [...rejection.accepted],
            });
          }
          continue;
        }
        await reportRefusal(lastFault);
        continue;
      }

      typedPlan = await readTypedRemediationPlan(this.projectRoot, { attemptId }, {}, this.activeRegionChild);
      if (typedPlan.kind === 'present') break;

      lastFault =
        typedPlan.kind === 'invalid' ? typedPlan.reason : 'remediation planner produced no current typed plan';
      await reportRefusal(lastFault);
    }
    if (typedPlan?.kind !== 'present') {
      return { kind: 'none', reason: lastFault };
    }
    const plan = {
      gaps: remediationGapsFromTypedPlan(typedPlan.value.dispositions),
      rejected: [],
      invalidTasklessBuild: false,
    };
    const droppedDispositionDetail = '';
    const droppedSuffix = '';
    if (plan.gaps.length === 0 && !plan.invalidTasklessBuild) {
      const detail = `remediation planner returned no recognized disposition: ${droppedDispositionDetail}`;
      await reportRefusal(detail);
      return {
        kind: 'halt',
        haltClass: 'needs-human',
        detail,
      };
    }
    if (plan.invalidTasklessBuild) {
      const detail =
        'remediation produced no dispatchable build work: rejected an ordinary BUILD disposition with no concrete task; ' +
        `human needed to provide dispatchable work${droppedSuffix}`;
      await reportRefusal(detail);
      return {
        kind: 'halt',
        detail,
      };
    }

    // Resolve the plan through the full identity ladder (engine-state, then
    // slug-scoped convention), not engine-state alone: engineer-specced daemon
    // features enter the pipeline at build with DECIDE pre-done, so the plan
    // step's recordActivePlanPath never runs, engine-state.json never exists,
    // and getActivePlanPath() returns null on every remediation round — the
    // task append below silently no-oped for every such feature while the
    // remediate step kept authoring precise repair tasks no builder ever saw.
    // resolveFeaturePlanPath also returns an absolute path, which
    // appendRemediationTasks reads directly (the raw engine-state string was
    // cwd-relative and only worked when cwd happened to be the project root).
    const activePlanPath = await this.getActivePlanPath();
    const planPath =
      activePlanPath === null
        ? await resolveFeaturePlanPath(this.projectRoot, state.feature_desc)
        : isAbsolute(activePlanPath)
          ? activePlanPath
          : join(this.projectRoot, activePlanPath);
    // Engineer-specced daemon features can reach remediation without the plan
    // step having recorded this path. The fallback above is sufficient for
    // this round's append, but build-boundary settlement derives its growth
    // denominator from the durable engine state. Persist the same resolved
    // authority before admitting work so the boundary does not see zero
    // authored tasks and falsely exhaust the growth allowance.
    if (activePlanPath === null && planPath) {
      try {
        await recordActivePlanPath(this.projectRoot, planPath);
      } catch (error) {
        const detail =
          `remediation cannot persist the active plan path for build-boundary settlement: ` +
          `${error instanceof Error ? error.message : String(error)}`;
        await reportRefusal(detail);
        return { kind: 'halt', haltClass: 'mechanical', detail };
      }
    }
    const sealedArtifactsByGapId = new Map<
      string,
      {
        artifact: string;
        directingClause: string;
        directingSource: 'task title' | 'rationale';
      }
    >();
    if (planPath) {
      for (const gap of plan.gaps) {
        const target = remediationGapTargetsAnotherFeatureSealedArtifact(gap, planStem(planPath));
        if (target) sealedArtifactsByGapId.set(gap.id, target);
      }
    }
    const sealedArtifactGapIds = new Set(sealedArtifactsByGapId.keys());
    const redirectedSealedArtifactGapIds = new Set(
      plan.gaps
        .filter(
          (gap) =>
            sealedArtifactGapIds.has(gap.id) && (gap.disposition === 'build' || gap.disposition === 'acceptance_specs'),
        )
        .map((gap) => gap.id),
    );
    for (const [gapId, target] of sealedArtifactsByGapId) {
      await this.events.emit({ type: 'remediation_sealed_artifact_redirect', gapId, ...target });
    }
    // Build-stall answers are not requests to expand the approved plan. The
    // established sources, carrying their matching build provenance, retain
    // their raw retry hint: their tasks reach the builder through that hint,
    // never through a plan append. A zero-work stall writes the same question
    // evidence as a halt-marker stall, so it is the same answer shape;
    // refusing it as unadmitted plan growth left the planner's repair named
    // but never applied while the build burned its last retry.
    const buildStallEvidenceFile =
      hintSource.source === 'build_stall' || hintSource.source === 'build_stall_zero_work'
        ? relative(
            this.projectRoot,
            pipelinePathFor(this.projectRoot, 'build-stall-question.md', this.activeRegionChild),
          )
        : hintSource.source === 'build-stall'
          ? '.pipeline/halt-user-input-required'
          : undefined;
    const buildStallSource =
      buildStallEvidenceFile !== undefined &&
      remediationEvidenceSources.some(
        (provenance) => provenance.gate === 'build' && provenance.evidenceFile === buildStallEvidenceFile,
      );
    const gaps = plan.gaps.map((gap) =>
      sealedArtifactGapIds.has(gap.id) && (gap.disposition === 'build' || gap.disposition === 'acceptance_specs')
        ? { ...gap, disposition: 'plan' as const }
        : gap,
    );

    // Extract tasks from gaps and append them to the plan if present.
    // Remediation tasks are plan-modification tasks that close blocking gaps.
    // If gaps contain tasks, append them to the plan and re-seed task-status.json
    // so they show as pending and can be tracked for completion.
    //
    // `publication` gaps are excluded by construction: a PR-prose fix is not
    // plan work, and appending it would amend `.docs/plans/<slug>.md` — a
    // protected artifact — producing self-amendment warnings for a change that
    // never belonged in the plan.
    const prdAuditEvidenceFile = remediationEvidenceSources.find(
      (provenance) => provenance.gate === 'prd_audit',
    )?.evidenceFile;
    const prdAuditRemediation = prdAuditEvidenceFile !== undefined;
    const asBuiltEvidenceFile = remediationEvidenceSources.find(
      (provenance) => provenance.gate === 'architecture_review_as_built',
    )?.evidenceFile;
    // AB-R15/AB-R16, decision 6: the kill switch is enforced HERE, at the one
    // point where as-built evidence becomes authority, rather than at each
    // consumer. Everything downstream descends from these two constants —
    // validation, recorded findings, `asBuiltCapEnforced`, the gate budget that
    // charges laps and growth, and plan-growth admission. Enforcing it per call
    // site meant every new site reopened the switch: AB-R15 was the deferral,
    // AB-R16 the mixed PRD round. With it off, as-built evidence is simply
    // invisible to remediation, which is what "revert exactly to
    // halt-always-on-BLOCKED" requires. Issue #1912 tracks the matrix coverage.
    const asBuiltRemediationEnabled =
      (
        this.config as HarnessConfig & {
          architecture_review_as_built?: { remediation?: { enabled?: boolean } };
        }
      ).architecture_review_as_built?.remediation?.enabled ?? true;
    const asBuiltRemediation =
      asBuiltRemediationEnabled &&
      asBuiltEvidenceFile !== undefined &&
      (hintSource.source === 'architecture-review-as-built' || hintSource.source === 'validation-group');
    const asBuiltEvidenceExists = asBuiltRemediation && asBuiltEvidenceFile !== undefined;
    const prdAuditLapCap = remediationLapCapForGate(
      'prd_audit',
      this.config,
      MAX_KICKBACKS_PER_GATE,
      state.complexity_tier,
    );
    const asBuiltLapCap = remediationLapCapForGate(
      'architecture_review_as_built',
      this.config,
      MAX_KICKBACKS_PER_GATE,
      state.complexity_tier,
    );
    const prdAuditFindings = new Map<string, { criterion: string; parentTask: string; evidence: string }>();
    // Both appended and existing-task repairs retain the criteria that
    // authorized them. The pending receipt is the only durable context at a
    // later BUILD-boundary cap halt, so keep this derivation shared.
    const prdAuditCriteriaForGapIds = (gapIds: Iterable<string>): string[] => [
      ...new Set(
        [...gapIds].flatMap((gapId) => {
          const refusalCriterion = refusalCriteriaByGapId.get(gapId);
          if (refusalCriterion !== undefined) return [refusalCriterion];
          const finding = prdAuditFindings.get(gapId.toUpperCase());
          return finding === undefined ? [] : [finding.criterion];
        }),
      ),
    ];
    const asBuiltFindings = new Map<string, AsBuiltGoverningClauseResolution>();
    const asBuiltRecordedFindings = new Map<string, RecordedAsBuiltRemediationFinding>();
    let prdAuditValidated = false;
    let asBuiltValidated = false;
    let asBuiltAttemptId: string | undefined;
    let activePlanText = '';
    let asBuiltTypedFindings: readonly import('./as-built-contract.js').AsBuiltFinding[] | undefined;
    if (planPath && prdAuditRemediation && prdAuditVerdict) {
      activePlanText = await readFile(isAbsolute(planPath) ? planPath : join(this.projectRoot, planPath), 'utf8');
      for (const judgment of prdAuditVerdict.judgment.criterionJudgments) {
        if (judgment.grade !== 'FIXABLE' || !judgment.ownerTaskId) continue;
        const boundFinding = {
          criterion: judgment.criterionId,
          parentTask: judgment.ownerTaskId,
          evidence: judgment.evidence,
        };
        // Only an active criterion owns repair admission. Requirement
        // associations remain traceability evidence; they never authorize an
        // independent remediation gap.
        prdAuditFindings.set(judgment.criterionId.toUpperCase(), boundFinding);
      }
      prdAuditValidated = true;
    }

    if (planPath && asBuiltEvidenceExists) {
      try {
        const asBuiltPlanText =
          activePlanText ||
          (await readFile(isAbsolute(planPath) ? planPath : join(this.projectRoot, planPath), 'utf8'));
        activePlanText = asBuiltPlanText;
        const stored = await readAsBuiltVerdict(this.projectRoot);
        if (stored.kind !== 'present' || stored.value.verdict.verdict !== 'BLOCKED') {
          // In a mixed validation group, a malformed/terminal as-built
          // report must not withdraw independently-authorized PRD-audit
          // repair work. The join will still fail-closed on that as-built
          // verdict after the PRD append attempt. Pure as-built remediation
          // remains a mechanical halt because no other gate owns the work.
          if (!prdAuditRemediation) {
            const detail =
              stored.kind === 'unreadable'
                ? `As-built review verdict mechanical fault: ${stored.reason}`
                : 'As-built review verdict mechanical fault: a typed BLOCKED verdict is required for remediation authorization.';
            await this.events.emit({ type: 'gate_blocked', step: 'architecture_review_as_built', reason: detail });
            return { kind: 'halt', haltClass: 'mechanical', detail };
          }
        } else {
          asBuiltTypedFindings = stored.value.verdict.findings;
          asBuiltAttemptId = stored.value.attemptId;
          for (const finding of stored.value.verdict.findings) {
            if (finding.class !== 'REMEDIABLE') continue;
            const resolution = typedAsBuiltResolution(finding.reference);
            asBuiltFindings.set(finding.id, resolution);
            asBuiltRecordedFindings.set(finding.id, {
              gate: 'architecture_review_as_built',
              finding: finding.id,
              class: 'REMEDIABLE',
              governingClause: resolution.clause,
              reference: resolution.reference,
              summary: finding.summary,
              outcome: 'remediated',
            });
          }
          asBuiltValidated = true;
        }
      } catch (error) {
        const detail = `As-built review report could not be read for remediation authorization: ${error instanceof Error ? error.message : String(error)}`;
        await this.events.emit({ type: 'gate_blocked', step: 'architecture_review_as_built', reason: detail });
        return { kind: 'halt', haltClass: 'mechanical', detail };
      }
    }

    const appendGaps: CriterionBoundRemediationGap[] = [];
    // This is the complete set a bounded remediation route may act on. A
    // criterion-bound append is admitted by the validated PRD-audit finding;
    // sealed-artifact redirects, publication, and halt dispositions require no
    // plan growth, so they remain independently admissible.
    const admittedGaps: RemediationGap[] = [];
    const allTasks: Array<{ id: string; title: string }> = [];
    const prdAuditTasks: Array<{ id: string; title: string }> = [];
    const prdAuditGrowthTasks: Array<{ id: string; title: string }> = [];
    const asBuiltCapEnforced = asBuiltRemediation && asBuiltValidated;
    // A shared PRD/as-built task consumes the as-built lap, but remains
    // attributed to prd_audit for the single shared plan-growth record.
    const asBuiltTasks: Array<{ id: string; title: string }> = [];
    const asBuiltGrowthTasks: Array<{ id: string; title: string }> = [];
    // A refusal-rework round is prd_audit-bounded remediation exactly like a
    // FIXABLE round: its planner gaps bind to `refusal-<decisionId>` and its
    // tasks append as `rem-prd-audit-refusal-<decisionId>` through the same
    // bounded append seam. Admission is checked here, before any append, so a
    // planner that fails to bind every refusal writes the refused over-scope
    // block instead of an unaddressable task.
    const refusalReworkRoute = prdAuditOverScopeRoute?.kind === 'refusal-rework' ? prdAuditOverScopeRoute : undefined;
    // The ordinary gap list keys a refusal disposition by its reference id,
    // the bare decision id, not the `refusal-<decisionId>` gap id the refusal
    // admission mints. Refusal dispositions are owned by that admission alone;
    // matching only the minted id let them fall through to the criterion
    // ladder, where a mixed as-built round rejected them as unexpected
    // findings and halted every refusal-rework round (#2746).
    const refusalReferenceIds = new Set(
      typedPlan.value.dispositions
        .filter((disposition) => disposition.reference.kind === 'refusal')
        .map((disposition) => disposition.reference.id),
    );
    const refusalCriteriaByGapId = new Map<string, string>();
    if (refusalReworkRoute !== undefined) {
      const admission = admitRefusalReworkPlan(typedPlan.value.dispositions, refusalReworkRoute.refusals);
      if (admission.kind === 'rejected') {
        // The refused block is the operator-facing authority for this round:
        // the caller writes it under the over-scope class, never a generic
        // needs-human prose that drops the decision block.
        return {
          kind: 'halt',
          refusalAdmissionRejected: true,
          detail: renderPrdAuditScopeHalt(
            refusalReworkRoute.detail,
            renderOverScopeDecisionBlock(refusalReworkRoute.refused, refusalReworkRoute.refused, []),
          ),
        };
      }
      for (const gap of admission.gaps) {
        refusalCriteriaByGapId.set(gap.id, gap.criterion ?? gap.id);
        appendGaps.push(gap);
        admittedGaps.push(gap);
        allTasks.push(...gap.tasks);
        prdAuditTasks.push(...gap.tasks);
        const refusalTaskIdSegments = refusalTaskIds(gap);
        const refusalTaskIdsInPlan =
          refusalTaskIdSegments?.map((segment) => `rem-${PRD_AUDIT_REMEDIATION_GATE_SOURCE}-${segment}`) ?? [];
        for (const [taskIndex, task] of gap.tasks.entries()) {
          const taskId = refusalTaskIdsInPlan[taskIndex];
          const taskExists =
            taskId !== undefined &&
            new RegExp(`^#{1,6}\\s+Task\\s+${taskId.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}\\s*:`, 'm').test(
              activePlanText,
            );
          if (!taskExists) prdAuditGrowthTasks.push(task);
        }
      }
    }
    // A `.pipeline/prd-audit.md` path alone is not evidence of a current
    // criterion verdict. Preserve ordinary remediation routing for stale or
    // missing audit artifacts; only validated FIXABLE findings (or an admitted
    // refusal-rework round) consume this gate's bounded append allowance.
    const prdAuditCapEnforced = prdAuditRemediation && (prdAuditValidated || refusalReworkRoute !== undefined);
    // Task 2 records canonical plan ids here. Task 3 consumes the record when
    // it admits existing-task gaps without sending them through plan growth.
    const resolvedExistingTaskIdsByGapId = new Map<string, string[]>();
    // An existing-task binding is the non-appending authorization event for
    // an as-built finding. Keep its validated record until the rebuilt gate
    // projects the remediated outcome, just as the append path does after its
    // successful append authorization.
    const boundExistingAsBuiltFindings = new Map<string, RecordedAsBuiltRemediationFinding>();
    let activePlanTaskIds: ReadonlySet<string> | undefined;
    const admittedAsBuiltFindingCounts = new Map<string, number>();
    const unexpectedAsBuiltGapIds = new Set<string>();
    const escalatedAsBuiltGaps: RemediationGap[] = [];
    const gateAdmissions = (gapId: string) => ({
      prdAuditAdmits: prdAuditValidated && prdAuditFindings.has(gapId.toUpperCase()),
      asBuiltAdmits: asBuiltValidated && asBuiltFindings.has(gapId),
    });
    // A planner task id names one piece of work even when several findings
    // bind it. A task any admitted PRD gap names is PRD-owned, so an as-built
    // gap naming it appends under the same PRD id (one plan task) and plan
    // growth counts it once, not once per binding gap.
    const prdOwnedTaskIds = new Set(
      gaps
        .filter(
          (gap) =>
            !refusalReferenceIds.has(gap.id) &&
            remediationDispositionAppendsToPlan(gap.disposition) &&
            gateAdmissions(gap.id).prdAuditAdmits,
        )
        .flatMap((gap) => gap.tasks.map((task) => task.id)),
    );
    const growthTaskIds = new Set<string>();
    for (const gap of gaps) {
      // Admitted refusal gaps were already bound above through their decision
      // id; the criterion-id ladder below would re-admit them with the wrong
      // gate source, so leave them to the refusal admission only.
      if (refusalReferenceIds.has(gap.id)) continue;
      // A build-stall answer routes as a hint (see buildStallSource); its
      // tasks never enter plan growth admission.
      if (buildStallSource) continue;
      if (gap.disposition === REMEDIATION_EXISTING_TASK_DISPOSITION) {
        const { prdAuditAdmits, asBuiltAdmits } = gateAdmissions(gap.id);
        // Unlike appended work's compatibility guard below, existing-task is
        // authorized only by D9's two current gate findings. This must be
        // unconditional so build-stall and finish callers cannot re-stage an
        // unrelated active-plan task.
        if (!prdAuditAdmits && !asBuiltAdmits) {
          if (asBuiltCapEnforced) unexpectedAsBuiltGapIds.add(gap.id);
          continue;
        }
        // Decision 8: a consolidated manual-test FAIL round keeps the finding
        // in the merged work order (it is admitted below and counted as
        // addressed), but the existing-task route itself does not run — no
        // binding, no lap, no pending finding, no re-stage.
        if (!hintSource.consolidatedManualTestFail) {
          if (activePlanTaskIds === undefined) {
            if (!planPath) {
              const detail =
                `existing-task remediation for finding '${gap.id}' cannot resolve bound id ` +
                `'${gap.tasks[0]?.id ?? gap.id}': active plan is unavailable.`;
              await reportRefusal(detail);
              return { kind: 'halt', haltClass: 'needs-human', detail };
            }
            try {
              activePlanText = activePlanText || (await readFile(planPath, 'utf8'));
              activePlanTaskIds = new Set(parsePlanTaskBodies(activePlanText).keys());
            } catch (error) {
              const detail =
                `existing-task remediation for finding '${gap.id}' cannot resolve bound id ` +
                `'${gap.tasks[0]?.id ?? gap.id}': ` +
                `active plan could not be read (${error instanceof Error ? error.message : String(error)}).`;
              await reportRefusal(detail);
              return { kind: 'halt', haltClass: 'needs-human', detail };
            }
          }
          const bindings = resolveExistingTaskBindingsForAdmission(gap.tasks, activePlanTaskIds);
          if (bindings.kind === 'unresolvable') {
            const detail =
              `existing-task remediation for finding '${gap.id}' cannot resolve bound id ` +
              `'${bindings.id}' in the active plan.`;
            await reportRefusal(detail);
            return { kind: 'halt', haltClass: 'needs-human', detail };
          }
          resolvedExistingTaskIdsByGapId.set(gap.id, bindings.ids);
          // Existing-task gaps reopen the task that already owns the repair.
          // They consume the validating gate's lap, but never draw from the
          // shared plan-growth allowance reserved for appended work.
          if (prdAuditAdmits) prdAuditTasks.push(...gap.tasks);
          if (asBuiltAdmits) {
            asBuiltTasks.push(...gap.tasks);
            const finding = asBuiltRecordedFindings.get(gap.id);
            if (finding) boundExistingAsBuiltFindings.set(finding.finding, finding);
          }
        }
      }
      if (
        sealedArtifactGapIds.has(gap.id) ||
        gap.disposition === REMEDIATION_PUBLICATION_DISPOSITION ||
        gap.disposition === 'halt' ||
        gap.disposition === REMEDIATION_EXISTING_TASK_DISPOSITION
      ) {
        admittedGaps.push(gap);
        // A `halt` or `existing-task` disposition IS the planner addressing
        // this finding: the former judges it a human decision, while the
        // latter binds it to already-authored work rather than plan growth.
        // Count both so the exact-match check below does not report the
        // finding `Missing`. A sealed-artifact step disposition is the planner
        // sending the finding to DECIDE, tasks or not (#3471): credit it and
        // halt with it below, as #3320 does for task-free escalations.
        // Publication keeps its existing `Missing` reporting.
        const sealedEscalation =
          sealedArtifactGapIds.has(gap.id) && remediationDispositionAppendsToPlan(gap.disposition);
        if (
          (sealedEscalation ||
            gap.disposition === 'halt' ||
            gap.disposition === REMEDIATION_EXISTING_TASK_DISPOSITION) &&
          asBuiltFindings.has(gap.id)
        ) {
          if (sealedEscalation) escalatedAsBuiltGaps.push(gap);
          admittedAsBuiltFindingCounts.set(gap.id, (admittedAsBuiltFindingCounts.get(gap.id) ?? 0) + 1);
        }
        continue;
      }
      // A task-free step disposition is the planner escalating the finding to
      // that step (#3320): credit it, then halt with it below.
      if (
        remediationDispositionAppendsToPlan(gap.disposition) &&
        gap.tasks.length === 0 &&
        asBuiltFindings.has(gap.id)
      ) {
        escalatedAsBuiltGaps.push(gap);
        admittedAsBuiltFindingCounts.set(gap.id, (admittedAsBuiltFindingCounts.get(gap.id) ?? 0) + 1);
        continue;
      }
      if (
        !sealedArtifactGapIds.has(gap.id) &&
        remediationDispositionAppendsToPlan(gap.disposition) &&
        gap.tasks &&
        gap.tasks.length > 0
      ) {
        const prdAuditFinding = prdAuditFindings.get(gap.id.toUpperCase());
        const asBuiltFinding = asBuiltFindings.get(gap.id);
        // A prd_audit repair may append only work owned by a typed FIXABLE
        // criterion and its existing parent plan task. In a mixed validation
        // group either validated gate may admit its own gap.
        const { prdAuditAdmits, asBuiltAdmits } = gateAdmissions(gap.id);
        // Appending retains this conditional guard for older direct callers
        // that do not carry either validated gate. Existing-task above does
        // not: D9 limits that non-appending route to the two gates outright.
        if ((prdAuditValidated || asBuiltValidated) && !prdAuditAdmits && !asBuiltAdmits) {
          if (asBuiltCapEnforced) unexpectedAsBuiltGapIds.add(gap.id);
          continue;
        }
        if (asBuiltAdmits) {
          admittedAsBuiltFindingCounts.set(gap.id, (admittedAsBuiltFindingCounts.get(gap.id) ?? 0) + 1);
        }
        const admittedGap = {
          ...gap,
          ...(asBuiltFinding === undefined
            ? {}
            : {
                governingClause: asBuiltFinding.clause,
                ...(asBuiltFinding.kind === 'plan-task' ? { parentTask: asBuiltFinding.parentTask } : {}),
              }),
          ...(prdAuditFinding === undefined ? {} : prdAuditFinding),
          // A single planner gap can name both findings. Preserve both
          // rendered bindings, but charge its one appended task to the PRD
          // source that owns mixed-source plan growth.
          gateSource:
            prdAuditAdmits || gap.tasks.some((task) => prdOwnedTaskIds.has(task.id))
              ? PRD_AUDIT_REMEDIATION_GATE_SOURCE
              : 'as-built',
        };
        appendGaps.push(admittedGap);
        admittedGaps.push(admittedGap);
        allTasks.push(...gap.tasks);
        if (asBuiltAdmits) asBuiltTasks.push(...gap.tasks);
        if (prdAuditAdmits) prdAuditTasks.push(...gap.tasks);
        for (const task of gap.tasks) {
          if (growthTaskIds.has(task.id)) continue;
          growthTaskIds.add(task.id);
          if (prdOwnedTaskIds.has(task.id)) prdAuditGrowthTasks.push(task);
          else if (asBuiltAdmits) asBuiltGrowthTasks.push(task);
        }
      }
    }

    if (asBuiltCapEnforced) {
      const missing = [...asBuiltFindings.keys()].filter((id) => !admittedAsBuiltFindingCounts.has(id));
      const duplicate = [...admittedAsBuiltFindingCounts].filter(([, count]) => count !== 1).map(([id]) => id);
      const mismatched = missing.length > 0 || duplicate.length > 0 || unexpectedAsBuiltGapIds.size > 0;
      if (mismatched || escalatedAsBuiltGaps.length > 0) {
        // A halt disposition is credited above by finding id, so a planner that
        // keyed one by anything else — its governing clause, in every observed
        // case — misses that credit and lands here instead. This exit then
        // reported set arithmetic alone, and the architectural decision the
        // planner escalated never reached the operator: the halt named an id
        // bookkeeping failure while the planner held the only copy of the
        // reason. Report both.
        //
        // Deliberately NOT matched back to a finding. The correspondence
        // between gap ids and finding ids is exactly what this branch has just
        // proven unreliable, so inferring it would credit a finding as
        // addressed on the strength of the evidence that failed. Fail-closed is
        // unchanged; only the operator's copy of the reason is restored.
        const plannerHalts = gaps.filter((gap) => gap.disposition === 'halt');
        const detail = [
          ...(escalatedAsBuiltGaps.length > 0
            ? [
                'As-built review remediation planner escalated findings to a non-build step: ' +
                  escalatedAsBuiltGaps.map((gap) => `${gap.id}→${gap.disposition} (${gap.rationale})`).join('; ') +
                  '.',
              ]
            : []),
          ...(mismatched
            ? ['As-built review remediation planner findings do not exactly match parsed REMEDIABLE findings.']
            : []),
          ...(missing.length > 0 ? [`Missing: ${missing.join(', ')}.`] : []),
          ...(duplicate.length > 0 ? [`Duplicate: ${duplicate.join(', ')}.`] : []),
          ...(unexpectedAsBuiltGapIds.size > 0 ? [`Unexpected: ${[...unexpectedAsBuiltGapIds].join(', ')}.`] : []),
          ...(plannerHalts.length > 0
            ? [
                'Planner halt dispositions in this round: ' +
                  plannerHalts.map((gap) => `${gap.id} (${gap.category}: ${gap.rationale})`).join('; ') +
                  '.',
              ]
            : []),
        ].join(' ');
        return { kind: 'halt', haltClass: 'needs-human', detail };
      }
    }

    // The approved remediation contract gives prd_audit the sole authority
    // to grow the sealed plan, and only after the current FIXABLE findings
    // establish their parent-task and criterion bounds. Production callers
    // identify their gate provenance structurally; older direct callers have
    // no such provenance and retain their compatibility behavior. The
    // canonical as-built source may grow the plan only after its current
    // BLOCKED report has been parsed and every remediable finding has been
    // bound to an approved clause. Mixed provenance retains prd_audit's
    // criterion-bound authority, so enabling as-built remediation cannot
    // bypass that gate.
    // `asBuiltRemediation` already carries the kill switch (see its derivation).
    const asBuiltPlanGrowthAdmitted = asBuiltRemediation && asBuiltValidated;
    const requiresPlanGrowthAllowance =
      remediationEvidenceSources.length > 0
        ? !asBuiltPlanGrowthAdmitted
        : hintSource.source === 'architecture-review-as-built';
    if (allTasks.length > 0 && requiresPlanGrowthAllowance && !prdAuditCapEnforced) {
      return {
        kind: 'halt',
        haltClass: KICKBACK_CAP_HALT_CLASS,
        detail:
          `${hintSource.source} remediation requested ${allTasks.length} plan task${allTasks.length === 1 ? '' : 's'} ` +
          'with no plan-growth allowance; only validated prd_audit FIXABLE or as-built REMEDIABLE findings may append remediation work.' +
          renderAsBuiltBlockedFindingDetail(asBuiltTypedFindings),
      };
    }

    const fixes = gaps.filter((g) => g.disposition !== 'halt');
    const halts = gaps.filter((g) => g.disposition === 'halt');
    const admittedFixes = admittedGaps.filter((gap) => gap.disposition !== 'halt');
    const routedFixes = buildStallSource ? fixes : admittedFixes;
    // ADR D7: a routed round is admitted by its prepared record and marker
    // before this leaf can append, seed, commit, or create any repair receipt.
    // The resolver below is declared later so it can retain the routing
    // inputs beside their ordinary fallback, but function declarations are
    // hoisted within this remediation transaction.
    const stackedRoutingOutcome = await resolveStackedRoute.call(this);
    if (stackedRoutingOutcome !== undefined) return stackedRoutingOutcome;

    // Tracks whether the append attempt (when one was needed) actually ran
    // and succeeded — used below to gate the D1 no-op guard. When there was
    // nothing to append (`allTasks.length === 0`) there is nothing the
    // guard could have missed, so it stays eligible. When append WAS
    // needed but could not run (no active plan path recorded) or failed,
    // we have no evidence either way about new dispatchable work — the
    // guard must fail open (route) rather than risk permanently blocking a
    // legitimate self-heal on an unrelated append plumbing gap.
    let appendAttempted = allTasks.length === 0;
    let appendedTaskIds: string[] = [];

    let prdAuditBudget: RemediationGateAppendBudget | undefined;
    let asBuiltBudget: RemediationGateAppendBudget | undefined;
    let appendedTaskIdsByGapId: ReadonlyMap<string, readonly string[]> | undefined;
    if (allTasks.length > 0 || prdAuditTasks.length > 0 || asBuiltTasks.length > 0) {
      try {
        prdAuditBudget = prdAuditCapEnforced
          ? await readRemediationGateAppendBudget(
              this.projectRoot,
              this.config,
              'prd_audit',
              prdAuditLapCap,
              prdAuditTasks.length,
              prdAuditGrowthTasks.length,
            )
          : undefined;
        asBuiltBudget = asBuiltCapEnforced
          ? await readRemediationGateAppendBudget(
              this.projectRoot,
              this.config,
              'architecture_review_as_built',
              asBuiltLapCap,
              asBuiltTasks.length,
              asBuiltGrowthTasks.length,
            )
          : undefined;
      } catch (error) {
        return {
          kind: 'halt',
          haltClass: 'needs-human',
          detail: error instanceof Error ? error.message : 'kickback ledger is unreadable',
        };
      }
      // Existing-task remediation deliberately reaches the budget block above
      // and records a gate lap below, but never enters plan append/staging.
      if (allTasks.length > 0 && planPath) {
        const appendResult = await appendConductorRemediationTasks(this.projectRoot, planPath, allTasks, {
          ...(prdAuditRemediation || (asBuiltRemediation && asBuiltValidated)
            ? {
                criterionBoundGaps: appendGaps,
                gateSource: prdAuditRemediation ? PRD_AUDIT_REMEDIATION_GATE_SOURCE : 'as-built',
              }
            : {}),
        });
        if (appendResult.success) {
          appendAttempted = true;
          appendedTaskIds = appendResult.appendedIds;
          appendedTaskIdsByGapId = appendResult.appendedIdsByGapId;
          const unreadable = await this.reloadPendingAsBuiltRemediationFindings();
          if (unreadable) {
            return { kind: 'halt', haltClass: 'needs-human', detail: unreadable };
          }
          let appendedAsBuiltFinding = false;
          for (const gap of appendGaps) {
            if (!gap.tasks?.length) continue;
            const finding = asBuiltRecordedFindings.get(gap.id);
            if (finding) {
              this.pendingAsBuiltRemediationFindings.set(finding.finding, finding);
              appendedAsBuiltFinding = true;
            }
          }
          if (appendedAsBuiltFinding) await this.persistPendingAsBuiltRemediationFindings();
          // Record the appended ids so the build completion predicate can
          // reject a later removal of their headings from the plan.
          try {
            await recordAppendedRemediationTaskIds(this.projectRoot, appendResult.appendedIds, this.activeRegionChild);
          } catch (err) {
            this.log?.(
              `WARNING: failed to record appended remediation task ids (removal guard disarmed): ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          // Re-seed task-status.json with the appended tasks marked as pending
          try {
            await seedTaskStatus(this.projectRoot, planPath, undefined, {
              ...(this.activeRegionChild === undefined || !this.featureSlug
                ? {}
                : { childBase: { slug: this.featureSlug, child: this.activeRegionChild } }),
            });
          } catch {
            // Log but continue — seeding failure doesn't block remediation routing
          }
          // Commit the engine's own plan amendment. Left uncommitted, the
          // dirty plan fails the build step's clean-tree completion check,
          // and builders (correctly) refuse to commit a protected artifact
          // they did not modify — burning build retries on bookkeeping.
          // Scoped to the plan path only; a failure logs and falls open,
          // matching the append-plumbing policy above (routing must not
          // block on bookkeeping).
          try {
            const guarded = await commitEngineChangeWhenStacked({
              worktree: this.projectRoot,
              slug: this.featureSlug ?? this.featureDesc ?? '',
              pathspec: [planPath],
              message: 'chore(plan): record appended remediation tasks',
              noVerify: true,
            });
            if (guarded === undefined) {
              const git = makeGitRunner(this.projectRoot);
              await git(['add', '--', planPath]);
              const staged = await git(['diff', '--cached', '--quiet', '--', planPath]);
              if (staged.exitCode !== 0) {
                // Pathspec-scoped: commits only the plan file even if other
                // paths happen to be staged.
                const commit = await git([
                  'commit',
                  '-m',
                  withDaemonCoAuthorTrailer('chore(plan): record appended remediation tasks'),
                  '--no-verify',
                  '--',
                  planPath,
                ]);
                if (commit.exitCode !== 0) {
                  this.log?.(
                    `WARNING: remediation plan amendment commit failed — plan left uncommitted: ${commit.stderr || commit.stdout}`,
                  );
                }
              }
            } else if (guarded.kind === 'failed' || guarded.kind === 'refused') {
              this.log?.(
                `WARNING: remediation plan amendment commit failed — plan left uncommitted: ${guarded.reason}`,
              );
            }
          } catch (err) {
            this.log?.(
              `WARNING: remediation plan amendment commit failed — plan left uncommitted: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        } else {
          this.log?.(
            `WARNING: remediation task append failed (${allTasks.length} task(s) dropped): ${appendResult.error}`,
          );
        }
      } else if (allTasks.length > 0) {
        // Fail-open stays (routing must not be blocked by append plumbing),
        // but never silently: a dropped append means the builder re-enters
        // with none of the remediation tasks it was just told to deliver.
        this.log?.(
          `WARNING: remediation task append skipped — no plan path resolved; ${allTasks.length} remediation task(s) never reached the plan or task list`,
        );
      }
    }

    // Appending admits the repair but defers its allowance charge to the
    // build-dispatch boundary. A fresh receipt makes that later settlement
    // idempotent while preserving the appended task identities.
    if (appendAttempted && appendedTaskIds.length > 0) {
      const charges = {
        ...(prdAuditBudget === undefined
          ? {}
          : {
              prd_audit: { laps: 1, growth: prdAuditBudget.growthTaskCount },
            }),
        ...(asBuiltBudget === undefined
          ? {}
          : {
              architecture_review_as_built: { laps: 1, growth: asBuiltBudget.growthTaskCount },
            }),
      };
      if (Object.keys(charges).length > 0) {
        const prdAuditCriteria = prdAuditCriteriaForGapIds([
          ...admittedGaps.map((gap) => gap.id),
          ...resolvedExistingTaskIdsByGapId.keys(),
        ]);
        await recordPendingRepair(this.projectRoot, {
          receiptId: randomUUID(),
          charges,
          taskIds: appendedTaskIds,
          ...(prdAuditCriteria.length > 0 ? { prdAuditCriteria } : {}),
        });
      }
    }
    if (boundExistingAsBuiltFindings.size > 0) {
      const unreadable = await this.reloadPendingAsBuiltRemediationFindings();
      if (unreadable) return { kind: 'halt', haltClass: 'needs-human', detail: unreadable };
      for (const finding of boundExistingAsBuiltFindings.values()) {
        this.pendingAsBuiltRemediationFindings.set(finding.finding, finding);
      }
      await this.persistPendingAsBuiltRemediationFindings();
    }

    async function resolveStackedRoute(this: Conductor): Promise<
      | { kind: 'route'; target: StepName; hint: string; evidence: string }
      | {
          kind: 'halt';
          detail: string;
          haltClass?: KickbackCapHaltClass | 'mechanical' | 'needs-human';
          /** The caller must render this as a routing stop, not a scope refusal. */
          routingFence?: true;
        }
      | undefined
    > {
      // A fence says an already-open routed round must make progress before a
      // new one can be admitted.  Record that stop at its shared producer so
      // every consumer receives the same bounded mechanical escalation instead
      // of each rendering a permanently-mechanical halt of its own.
      const routingFenceHalt = (detail: string) => this.boundedRoutingFenceHalt(this.featureSlug!, detail);
      // A mixed or unresolvable work order belongs to the ordinary remediation
      // path, which owns its existing halt detail. Do not admit a routed round
      // for only the resolvable subset.
      if (halts.length > 0) return undefined;
      // This is the single dark-launch decision point for an admitted repair
      // lap.  The existing remediation route remains byte-for-byte authoritative
      // on either result until the route writer/settler feature lands; making
      // the decision here keeps an unsliced or flag-off feature out of the
      // routing namespace without duplicating eligibility checks downstream.
      if (routedFixes.length > 0 && this.featureSlug) {
        const cursor = await this.resolveActiveChild(this.projectRoot, this.featureSlug);
        // Route only the same admitted BUILD-region work that the ordinary
        // path would append.  All route failures return before a plan write,
        // budget receipt, restage, or routing-ref allocation beyond admission.
        if (routingEligible(cursor, this.config)) {
          const ordinaryTarget = earliestRemediationTarget(routedFixes, steps);
          if (ordinaryTarget.unresolved.length > 0) return undefined;
          if (ordinaryTarget.target === 'build' && planPath) {
            const topology = await loadSliceTopology(this.projectRoot, this.featureSlug, { planPath });
            if (topology.kind !== 'sliced') {
              return {
                kind: 'halt',
                haltClass: 'needs-human',
                detail: 'routing cannot resolve the sealed plan slice topology',
              };
            }
            const declaredPositions = topology.positions as ChildId[];
            if (declaredPositions.length > 1) {
              if (await publishedStackRefusal(this.projectRoot, this.featureSlug)) {
                await this.events.emit(emitRestackRefused({ reason: 'published-stack' }));
                return { kind: 'halt', haltClass: 'needs-human', detail: 'routing admission refused: published-stack' };
              }
              const roundId = await import('./routing/route-record-store.js').then(({ nextRoundId }) =>
                nextRoundId(this.projectRoot, this.featureSlug!),
              );
              if (typeof roundId !== 'string')
                return {
                  kind: 'halt',
                  haltClass: 'needs-human',
                  detail:
                    roundId.kind === 'round-limit'
                      ? 'routing round limit r999 reached'
                      : 'routing round allocation unavailable',
                };
              const planText = activePlanText || (await readFile(planPath, 'utf8'));
              const hostPlans = [] as Array<{ branch: string; planPath: string }>;
              for (const position of declaredPositions.slice(0, -1)) {
                const branch = childBranchFor(this.featureSlug, position);
                if (!branch.ok) {
                  return {
                    kind: 'halt',
                    haltClass: 'needs-human',
                    detail: `routing cannot derive host branch for child ${position}: ${branch.reason}`,
                  };
                }
                hostPlans.push({ branch: branch.branch, planPath: relative(this.projectRoot, planPath) });
              }
              const taskDoneWhen = parsePlanTaskDoneWhen(planText);
              const taskPaths = parsePlanTaskPaths(planText);
              const citedPathsFor = (
                ownerTaskIds: readonly string[] | undefined,
                evidence: readonly string[],
                workOrder: readonly string[],
              ): string[] => {
                const paths = [
                  ...new Set((ownerTaskIds ?? []).flatMap((taskId) => Array.from(taskPaths.get(taskId) ?? []))),
                ];
                const ownerDoneWhen = (ownerTaskIds ?? []).flatMap((taskId) => taskDoneWhen.get(taskId) ?? []);
                for (const text of [...ownerDoneWhen, ...evidence, ...workOrder]) {
                  for (const path of citedRepositoryPaths(text)) if (!paths.includes(path)) paths.push(path);
                }
                return paths;
              };
              const planTaskIds = new Set(parsePlanTaskBodies(planText).keys());
              const existingTaskOwnerIds = (gap: RemediationGap): string[] | undefined => {
                const recorded = resolvedExistingTaskIdsByGapId.get(gap.id);
                if (recorded !== undefined || !hintSource.consolidatedManualTestFail) return recorded;
                // Decision 8 skips the gate-local binding in a consolidated round,
                // but the router still needs the owner to place the repair.
                const bindings = resolveExistingTaskBindingsForAdmission(gap.tasks, planTaskIds);
                return bindings.kind === 'resolved' ? bindings.ids : undefined;
              };
              const routed = await routeAdmittedRound({
                admitted: routedFixes.map((gap) => {
                  const routedGap = gap as CriterionBoundRemediationGap;
                  const asBuiltFinding = asBuiltFindings.get(gap.id);
                  const prdAuditFinding = prdAuditFindings.get(gap.id.toUpperCase());
                  const provenance = refusalCriteriaByGapId.has(gap.id)
                    ? {
                        kind: 'refusal-rework' as const,
                        governingEvidence: routedGap.governingClause ?? routedGap.criterion ?? gap.id,
                      }
                    : asBuiltFinding === undefined
                      ? buildStallSource
                        ? { kind: 'taskless-obligation' as const }
                        : { kind: 'task-bound' as const }
                      : {
                          kind: 'as-built' as const,
                          reference: asBuiltFinding.reference,
                          summary: asBuiltRecordedFindings.get(gap.id)?.summary ?? gap.rationale,
                        };
                  const ownerTaskIds =
                    gap.disposition === REMEDIATION_EXISTING_TASK_DISPOSITION
                      ? existingTaskOwnerIds(gap)
                      : routedGap.parentTask === undefined
                        ? undefined
                        : String(routedGap.parentTask).split(',');
                  const findingEvidence = refusalCriteriaByGapId.has(gap.id)
                    ? [routedGap.governingClause ?? routedGap.criterion ?? gap.id]
                    : asBuiltFinding === undefined
                      ? prdAuditFinding === undefined
                        ? []
                        : [prdAuditFinding.evidence]
                      : [asBuiltRecordedFindings.get(gap.id)?.summary ?? gap.rationale];
                  return {
                    id: gap.id,
                    gap: routedGap,
                    gateSource: routedGap.gateSource ?? PRD_AUDIT_REMEDIATION_GATE_SOURCE,
                    ownerTaskIds,
                    citedPaths: citedPathsFor(ownerTaskIds, findingEvidence, [
                      routedGap.criterion ?? '',
                      routedGap.rationale,
                      ...routedGap.tasks.map((task) => task.title),
                    ]),
                    existingTask: gap.disposition === REMEDIATION_EXISTING_TASK_DISPOSITION,
                    provenance,
                  };
                }),
                sliceMembership: topology.sliceMembership,
                planText,
                appendedChildren: await readAppendedRemediationTaskChildren(this.projectRoot),
                declaredPositions,
                leafTip: leafBranchFor(this.featureSlug),
                roundId,
                judge: (prompt) => this.stepRunner.dispatchResidueRoutingJudgement!(prompt),
                git: makeGitRunner(this.projectRoot),
                leafPlan: planText,
                hostPlans,
                ...(hintSource.consolidatedManualTestFailRows !== undefined
                  ? { consolidatedManualTestFail: hintSource.consolidatedManualTestFailRows }
                  : {}),
              });
              if (routed.kind === 'halt') {
                const routingFence = 'fence' in routed && routed.fence === true;
                return routingFence
                  ? routingFenceHalt(routed.detail)
                  : { kind: 'halt', haltClass: 'needs-human', detail: routed.detail };
              }
              const lapSources = new Set(routedFixes.map((gap) => (gap as CriterionBoundRemediationGap).gateSource));
              const receipt = {
                laps: {
                  ...(lapSources.has(PRD_AUDIT_REMEDIATION_GATE_SOURCE) ? { prd_audit: 1 } : {}),
                  ...(lapSources.has('as-built') ? { architecture_review_as_built: 1 } : {}),
                },
                growth: Object.values(routed.allocation).reduce(
                  (total, allocation) => total + allocation.remTaskIds.length,
                  0,
                ),
                taskless: {},
                echo: {},
                acks: {},
              };
              const priorSealed = await routedSealedAuthored(this.projectRoot, this.featureSlug, {
                cursor,
                config: this.config,
              });
              const sealedAuthored = priorSealed ?? countAuthoredTaskHeadings(planText);
              const fence = await checkRoundAdmissionFence(this.projectRoot, this.featureSlug, {
                roundId,
                kind: 'audit',
              });
              if (fence !== undefined) {
                return fence.fence
                  ? routingFenceHalt(fence.detail)
                  : { kind: 'halt', haltClass: 'needs-human', detail: fence.detail };
              }
              const created = await createRouteRecord(this.projectRoot, this.featureSlug, {
                roundId,
                kind: 'audit',
                items: routed.items,
                allocation: routed.allocation,
                receipt,
                sealedAuthored,
                pendingAsBuiltFindings: [...this.pendingAsBuiltRemediationFindings.values()],
              });
              if (created.kind !== 'created')
                return {
                  kind: 'halt',
                  haltClass: 'needs-human',
                  detail: `routing record creation failed: ${created.kind}`,
                };
              const firstHost = routed.hosts[0];
              if (firstHost === undefined)
                return { kind: 'halt', haltClass: 'needs-human', detail: 'routing produced no host' };
              const admission = await admitRound(this.projectRoot, this.featureSlug, created.record, firstHost, {
                persist: async (event) => {
                  await this.events.emitOrThrow(event);
                  return 'persisted';
                },
              });
              if (admission.kind !== 'admitted') {
                return admission.fence
                  ? routingFenceHalt(admission.detail)
                  : { kind: 'halt', haltClass: 'needs-human', detail: admission.detail };
              }
              return {
                kind: 'route',
                target: 'build',
                hint: routed.hostHints[firstHost] ?? buildRemediationHint(routedFixes, hintSource.source, ''),
                evidence: `routed round ${roundId}`,
              };
            }
          }
        }
      }
      return undefined;
    }
    // Task 23: a 'halt' disposition must never be silently dropped in favor
    // of a sibling 'route' disposition. Even when the SAME plan also names
    // routable fixes for other gaps, a halt gap means at least one blocking
    // gap needs a human — checked BEFORE the fixes branch below so a mixed
    // plan (some fixes + one halt) still surfaces the halt rather than
    // routing around it and losing the halt detail entirely.
    if (halts.length > 0) {
      // A halt exits before existing-task bindings can be admitted and
      // restaged.  Only successfully appended repairs have crossed an
      // admission boundary at this point, so never reconcile those merely
      // resolved bindings into durable as-built history.
      const reconciled = this.asBuiltReconciliationResults(
        typedPlan.value.dispositions,
        asBuiltRecordedFindings,
        asBuiltAttemptId,
        new Map(),
        appendedTaskIdsByGapId,
      );
      const reconciliationFault = await this.recordAsBuiltReconciliationResults(reconciled);
      if (reconciliationFault !== undefined)
        return { kind: 'halt', haltClass: 'needs-human', detail: reconciliationFault };
      const plannerHaltFindings = typedPlan.value.dispositions.flatMap((disposition): AsBuiltCaseFinding[] => {
        if (disposition.reference.kind !== 'as-built-finding' || disposition.disposition !== 'halt') return [];
        const finding = asBuiltRecordedFindings.get(disposition.reference.id);
        return finding === undefined
          ? []
          : [
              {
                findingId: finding.finding,
                attemptId: asBuiltAttemptId ?? this.currentRunId ?? 'unknown-attempt',
                class: finding.class,
                ...(finding.reference === undefined ? {} : { reference: finding.reference }),
                summary: finding.summary,
              },
            ];
      });
      const plannerHaltReason = halts.map((gap) => `${gap.id} (${gap.category}: ${gap.rationale})`).join('; ');
      const recordingFault = await this.recordAsBuiltNeedsHumanFindings(plannerHaltFindings, plannerHaltReason);
      if (recordingFault !== undefined) return { kind: 'halt', haltClass: 'needs-human', detail: recordingFault };
      return {
        kind: 'halt',
        detail: plannerHaltReason + droppedSuffix,
      };
    }
    if (fixes.length > 0 && routedFixes.length === 0) {
      const rejectedAppendGapIds = fixes
        .filter((gap) => remediationDispositionAppendsToPlan(gap.disposition))
        .map((gap) => gap.id);
      const admissionKeys = [
        ...new Set([
          ...(prdAuditValidated ? prdAuditFindings.keys() : []),
          ...(asBuiltValidated ? asBuiltFindings.keys() : []),
        ]),
      ].sort();
      return {
        kind: 'halt',
        haltClass: KICKBACK_CAP_HALT_CLASS,
        detail:
          `${hintSource.source} remediation requested no admitted remediation gap; ` +
          'only criterion-bound appends and non-appending publication or halt gaps may route.' +
          (rejectedAppendGapIds.length > 0
            ? `\n\nRejected append-disposition gap IDs: ${rejectedAppendGapIds.join(', ')}.`
            : '') +
          (admissionKeys.length > 0
            ? `\nAvailable admission keys: ${admissionKeys.join(', ')}.`
            : '\nNo admission keys were available.') +
          renderAsBuiltBlockedFindingDetail(asBuiltTypedFindings),
      };
    }
    if (routedFixes.length > 0) {
      const { target, unresolved } = earliestRemediationTarget(routedFixes, steps);
      if (unresolved.length > 0) {
        return {
          kind: 'halt',
          detail:
            `remediation contained unresolvable disposition${unresolved.length === 1 ? '' : 's'}: ` +
            unresolved.join(', ') +
            ' — human needed to provide a resolvable remediation target',
        };
      }
      const targetStep = steps.find((step) => step.name === target);
      const hasContract = hasCompletionContract(target, this.config);
      let satisfied: boolean | 'unknown' = 'unknown';
      let completionEvidence: string | undefined;
      let remediationReopensSatisfiedDecideArtifact = false;
      if (targetStep?.phase === 'DECIDE' && hasContract) {
        try {
          const completion = await checkStepCompletion(this.projectRoot, target, await this.completionCtx(state));
          satisfied = completion.done;
          completionEvidence = completion.reason;
          // A remediation disposition naming a DECIDE step is evidence that
          // the accepted artifact must be revisited. Its previous completion
          // cannot fast-forward this navigation seam: that would convert an
          // autonomous rewind into an unattended authoring dispatch. Keep the
          // normal satisfaction result as evidence, but require the explicit
          // step-scoped grant before re-entering DECIDE.
          if (completion.done) {
            remediationReopensSatisfiedDecideArtifact = true;
            satisfied = false;
          }
        } catch {
          // Completion verification is an authorization boundary. If the
          // predicate cannot establish the DECIDE artifact's state, do not
          // turn that uncertainty into an unattended authoring dispatch.
          satisfied = 'unknown';
        }
      }
      const remediationEvidence = routedFixes
        .map((gap) => {
          const redirect = redirectedSealedArtifactGapIds.has(gap.id) ? sealedArtifactsByGapId.get(gap.id) : undefined;
          return redirect === undefined
            ? `${gap.id}→${gap.disposition}`
            : `${gap.id}→${gap.disposition} (${redirect.artifact}: "${redirect.directingClause}")`;
        })
        .join('; ');
      // Single source for the actionable BUILD hint: the initial dispatch and
      // the persisted repair obligation derive from this same value (AB-3).
      // Name the typed plan before the admission is persisted so restart
      // recovery replays the exact instruction that BUILD receives.
      const repairInstruction = await this.buildTypedRemediationPlanInput(
        buildRemediationHint(
          routedFixes,
          hintSource.source,
          remediationEvidenceSources.map((provenance) => provenance.evidenceFile).join(' and '),
        ),
      );
      let buildPredicateDiagnostic = '';
      const disposition = await this.resolveDecideEntryDisposition({
        target,
        steps,
        daemon: this.daemon,
        tier: state.complexity_tier,
        hasContract,
        artifactPresent: satisfied !== false,
        satisfied,
        grant: null,
        sourceGate: 'remediate',
        evidence: completionEvidence
          ? `${remediationEvidence}; completion: ${completionEvidence}`
          : remediationEvidence,
      });
      if (disposition.kind === 'halt') {
        return {
          kind: 'halt',
          detail: renderDecideEntryHalt({
            ...disposition.halt,
            reason: remediationReopensSatisfiedDecideArtifact
              ? `remediation requires a DECIDE revision of DECIDE step '${target}' despite the current artifact — explicit operator grant required`
              : targetStep?.phase === 'DECIDE' && satisfied === false
                ? `DECIDE step '${target}' artifact unsatisfied — ${completionEvidence ?? 'completion check reported no evidence'}`
                : targetStep?.phase === 'DECIDE' && satisfied === 'unknown' && hasContract
                  ? `DECIDE step '${target}' artifact satisfaction is unknown — completion verification could not establish it`
                  : disposition.halt.reason,
          }),
        };
      }
      if (remediationReopensSatisfiedDecideArtifact && disposition.kind === 'enter') {
        this.remediationDecideReentryTargets.add(target);
      }
      // Existing-task remediation reopens work already named in the plan.
      // Do this only after admission and budget checks have passed, but before
      // the caller rewinds to the repair target.
      if (resolvedExistingTaskIdsByGapId.size > 0 && planPath) {
        const boundTaskIds = [...new Set([...resolvedExistingTaskIdsByGapId.values()].flat())];
        const boundFindingIds = [...resolvedExistingTaskIdsByGapId.keys()].sort().join(',');
        // The refusal context every existing-task refusal below carries onto
        // the spine (S7.2): source gate, finding ids, and bound task ids.
        const refusalContext = `[${hintSource.source}; findings ${boundFindingIds}; tasks ${boundTaskIds.join(',')}]`;
        const admission = await admitAndRestageRepair({
          projectRoot: this.projectRoot,
          planPath,
          taskIds: boundTaskIds,
          findingIds: [...resolvedExistingTaskIdsByGapId.keys()],
          sourceAuthority: hintSource.source,
          instruction: repairInstruction,
          gates: remediationEvidenceSources.map((provenance) => provenance.gate),
        });
        if (admission.kind === 'failed') {
          const detail = `existing-task remediation ${refusalContext} ${admission.detail}`;
          await reportRefusal(detail);
          return { kind: 'halt', haltClass: 'needs-human', detail };
        }
        // Routing-source names are not ledger gate names (and a validation
        // group has no single source gate). Charge the validated owners of
        // the bound tasks, exactly as the append path does for a mixed round.
        const pendingCharges = {
          ...(prdAuditTasks.length > 0 ? { prd_audit: { laps: 1, growth: 0 } } : {}),
          ...(asBuiltTasks.length > 0 ? { architecture_review_as_built: { laps: 1, growth: 0 } } : {}),
        };
        // An appending repair in this same round already holds the one
        // per-gate lap charge. Existing-task bindings add no growth and must
        // not overwrite that authorization with a second receipt.
        if (Object.keys(pendingCharges).length > 0 && appendedTaskIds.length === 0) {
          try {
            const prdAuditCriteria = prdAuditCriteriaForGapIds(resolvedExistingTaskIdsByGapId.keys());
            await recordPendingRepair(this.projectRoot, {
              receiptId: admission.obligation.id,
              charges: pendingCharges,
              taskIds: boundTaskIds,
              ...(prdAuditCriteria.length > 0 ? { prdAuditCriteria } : {}),
            });
          } catch (error) {
            const detail =
              `existing-task remediation ${refusalContext} could not record its pending repair ` +
              `for ${admission.obligation.id}: ${error instanceof Error ? error.message : String(error)}`;
            await reportRefusal(detail);
            return { kind: 'halt', haltClass: 'needs-human', detail };
          }
        }
        // A replay must use the boundary captured before the original
        // re-stage, never the post-re-stage snapshot from this invocation.
        const admittedBaseline = admission.obligation.baseline;
        this.pendingNoOpBaselines.clear();
        for (const provenance of remediationEvidenceSources) {
          this.pendingNoOpBaselines.set(provenance.gate, {
            treeHash: admittedBaseline.tree || null,
            resolvedCount: admittedBaseline.resolvedCount ?? admission.baseline.resolvedCount,
          });
        }
      }
      // The append/restage transaction is the admission boundary.  Do not
      // write a case for rejected, missing, failed-append, or failed-restage
      // plans; a durable source means the repair was actually admitted.
      const reconciled = this.asBuiltReconciliationResults(
        typedPlan.value.dispositions,
        asBuiltRecordedFindings,
        asBuiltAttemptId,
        resolvedExistingTaskIdsByGapId,
        appendedTaskIdsByGapId,
      );
      const recordingFault = await this.recordAsBuiltReconciliationResults(reconciled);
      if (recordingFault !== undefined) {
        await reportRefusal(recordingFault);
        return { kind: 'halt', haltClass: 'needs-human', detail: recordingFault };
      }
      // #647 D1: a remediation route into `build` can be a guaranteed no-op
      // when the appended/upserted rem-* task(s) are already evidence-
      // complete (e.g. the append derived an id that collides with a
      // completed row, or task-status.json is otherwise already
      // all-complete). Recompute build completion from disk — the same
      // predicate the build gate itself uses — right after append+re-seed;
      // if there is nothing left to dispatch, HALT with the gap ledger
      // instead of re-entering a build that cannot produce real rework.
      //
      // Decision 8: on a consolidated manual-test FAIL round the merged work
      // order's dispatchable work is the FAIL itself (bugs in shipped code,
      // not plan tasks), and an existing-task gap deliberately re-stages
      // nothing here. An all-complete task list is therefore not a no-op
      // build for that round; the manual_test gate still refuses a
      // FAIL->PASS rewrite that adds no commits.
      if (target === 'build' && appendAttempted && !hintSource.consolidatedManualTestFail) {
        const ctx = await this.completionCtx(state);
        const result = await checkStepCompletion(this.projectRoot, 'build', ctx);
        if (result.done) {
          const detail =
            routedFixes.map((g) => `${g.id} (${g.disposition}: ${g.rationale})`).join('; ') +
            ' — remediation produced no dispatchable build work; the implicated task(s) ' +
            `are already evidence-complete — human needed${droppedSuffix}`;
          // The append authorization is intentionally uncharged until BUILD
          // dispatches. This guard prevents that dispatch, so remove the
          // authorization before halting rather than leaving a later build
          // entry to settle a repair that never ran.
          await discardPendingRepair(this.projectRoot);
          await reportRefusal(detail);
          return {
            kind: 'halt',
            haltClass: 'needs-human',
            detail,
            // #647 D3: this HALT is specifically the D1 no-op guard (target
            // was already evidence-complete before build ever ran) — the
            // discriminator the audit trail surfaces via the 'kickback' event.
            kickbackOutcome: 'derived-already-complete',
          };
        }
        // Unavailable current repair evidence is surfaced only by the build
        // predicate's reason. Carry it on the same route evidence so the
        // spine sees why the task is unresolved rather than a bare count.
        if (result.reason && /unavailable/i.test(result.reason)) {
          buildPredicateDiagnostic = `; build predicate: ${result.reason}`;
        }
      }
      return {
        kind: 'route',
        target,
        hint: repairInstruction,
        evidence: remediationEvidence + droppedSuffix + buildPredicateDiagnostic,
      };
    }
    return { kind: 'none', reason: 'the planner produced no routable remediation work' };
  }

  /** Read the active plan path from engine state, or null if not recorded. */
  private async getActivePlanPath(): Promise<string | null> {
    return readActivePlanPath(this.projectRoot);
  }

  /**
   * The `owner/repo` slug the deferred-intake effects publish against.
   *
   * `undefined` leaves the coordinator without its tracker dependencies, so a
   * deferral stays unfinalized and the reducer blocks — never a silent skip.
   */
  private trackerRepoSlug: string | null | undefined;
  private async resolveTrackerRepoSlug(): Promise<string | undefined> {
    if (this.trackerRepoSlug !== undefined) return this.trackerRepoSlug ?? undefined;
    try {
      const stdout = await runTrackerAmbientRead(this.gh, this.projectRoot, 'ambient.repository.read', [
        'repo',
        'view',
        '--json',
        'nameWithOwner',
      ]);
      const parsed = JSON.parse(stdout || '{}') as { nameWithOwner?: unknown };
      this.trackerRepoSlug =
        typeof parsed.nameWithOwner === 'string' && parsed.nameWithOwner ? parsed.nameWithOwner : null;
    } catch {
      this.trackerRepoSlug = null;
    }
    return this.trackerRepoSlug ?? undefined;
  }

  /**
   * BUILD's durable remediation input.
   *
   * The adjudicated route used to survive only in the process-local
   * `pendingRetryHints` map, so an ordinary restart lost the accepted work
   * order entirely. The order and the case store are written as a pair: the
   * store's recorded feature identity AND its recorded stable action effects
   * bind the order without needing git or in-memory state, so a fresh process
   * reconstructs the same prioritized work from the stable effect id — and
   * only that work. The attempt is stamped BEFORE provider work, so a repeat
   * of an already-attempted case cannot take a second free route.
   */
  private async durableBuildReviewRetryContext(
    retryHint: string | undefined,
  ): Promise<
    | { readonly kind: 'ready'; readonly context: string; readonly caseIds: readonly string[] }
    | { readonly kind: 'absent' }
    | { readonly kind: 'invalid'; readonly reason: string }
  > {
    const featureRead = await readRemediationCaseStoreFeature(this.projectRoot, undefined, this.activeRegionChild);
    if (classifyBuildReviewDurableRead(featureRead) === 'absent') return { kind: 'absent' };
    if (!featureRead.ok) return { kind: 'invalid', reason: `case store ${featureRead.reason}` };
    if (!featureRead.feature) return { kind: 'absent' };
    const feature = featureRead.feature;
    // The case store is read FIRST because it owns both bindings this recovery
    // needs. A settled order stays on disk as evidence, so openness is what
    // makes it BUILD input — without it the artifact would keep re-entering
    // every later BUILD prompt long after its cases were resolved — and the
    // stable action effects it recorded are what bind the order's own effect
    // identity. No open action case means no live route, which is the same
    // benign absence as no order at all.
    const state = await new RemediationCaseStore(this.projectRoot, feature, {
      ...(this.activeRegionChild === undefined ? {} : { child: this.activeRegionChild }),
    }).read();
    if (!state.ok) return { kind: 'invalid', reason: `case store ${state.reason}` };
    if (!state.state.cases.some((record) => record.resolution === 'open')) {
      // Retirement is deliberately non-fatal: a later dispatch repeats this
      // check, while case settlement and its event outbox remain authoritative.
      await Promise.all([
        removeBuildReviewWorkOrder(this.projectRoot, undefined, this.activeRegionChild),
        removeRemediationCaseJudgement(this.projectRoot, this.activeRegionChild),
      ]).catch(() => undefined);
    }
    const openActionCases = new Map(
      state.state.cases.flatMap((record) =>
        isBuildEligibleActionCase(record) ? [[record.id, record.effect.id] as const] : [],
      ),
    );
    if (openActionCases.size === 0) return { kind: 'absent' };
    // Effect-bound, not feature-bound: an order carrying a stable effect this
    // feature's case store never recorded is foreign and must never reach BUILD
    // prompt construction, even when it names an open case of this feature.
    // The binding spans every recorded action effect, not only open ones: the
    // order's effect is its primary case's, which may resolve before a sibling
    // case in the same order (#3740).
    const order = await readBuildReviewWorkOrder(
      this.projectRoot,
      feature,
      state.state.cases.flatMap((record) => (record.effect.kind === 'action' ? [record.effect.id] : [])),
      undefined,
      this.activeRegionChild,
    );
    if (classifyBuildReviewDurableRead(order) === 'absent') {
      const openCase = state.state.cases.find(isBuildEligibleActionCase)!;
      return {
        kind: 'invalid',
        reason: `work order missing-work-order with open action case ${openCase.id} (${openCase.effect.status})`,
      };
    }
    if (!order.ok) return { kind: 'invalid', reason: `work order ${order.reason}` };
    if (!order.workOrder.cases.some((row) => openActionCases.has(row.caseId))) return { kind: 'absent' };
    const attempt = await markBuildReviewWorkOrderAttempted(
      this.projectRoot,
      feature,
      undefined,
      this.activeRegionChild,
    );
    if (!attempt.ok) return { kind: 'invalid', reason: `work order attempt ${attempt.reason}` };
    const judgementPath = remediationCaseJudgementPath(this.projectRoot, this.activeRegionChild);
    const judgementContext = state.state.cases.some(isBuildEligibleActionCase)
      ? `\n\nRemediation input you may read: ${relative(this.projectRoot, judgementPath)}`
      : '';
    return {
      kind: 'ready',
      caseIds: order.workOrder.cases.map((row) => row.caseId).sort(),
      context:
        appendBuildReviewWorkOrderContext(
          retryHint ?? 'build_review adjudication: resume the durable remediation work order.',
          order.workOrder,
        ) + judgementContext,
    };
  }

  /** Name the admitted typed gap plan only while it remains readable in this BUILD region. */
  private buildTypedRemediationPlanInput(retryHint: string): Promise<string>;
  private buildTypedRemediationPlanInput(retryHint: undefined): Promise<undefined>;
  private buildTypedRemediationPlanInput(retryHint: string | undefined): Promise<string | undefined>;
  private async buildTypedRemediationPlanInput(retryHint: string | undefined): Promise<string | undefined> {
    const path = remediationTypedPlanPath(this.projectRoot, this.activeRegionChild);
    try {
      await accessFile(path);
    } catch {
      return retryHint;
    }
    const input = `Typed remediation gap plan you may read: ${relative(this.projectRoot, path)}`;
    if (retryHint?.includes(input)) return retryHint;
    return retryHint ? `${retryHint}\n\n${input}` : input;
  }

  /** Move only a legacy flat order with a provable open child owner. */
  private async adoptLegacyRemediationInputs(): Promise<void> {
    if (this.activeRegionChild === undefined) return;
    const children = await listExistingChildren(this.projectRoot);
    let adopted = false;
    const openChildEffects: Array<{ child: ChildId; feature: RemediationCaseFeatureIdentity; effectIds: string[] }> =
      [];
    for (const child of children) {
      const feature = await readRemediationCaseStoreFeature(this.projectRoot, undefined, child);
      // A flat order can be retired only after every child region has been
      // observed. An unreadable region might be its open owner.
      if (!feature.ok) return;
      if (!feature.feature) continue;
      const store = await new RemediationCaseStore(this.projectRoot, feature.feature, { child }).read();
      if (!store.ok) return;
      const effectIds = store.state.cases.flatMap((record) =>
        record.resolution === 'open' && record.effect.kind === 'action' ? [record.effect.id] : [],
      );
      if (effectIds.length > 0) openChildEffects.push({ child, feature: feature.feature, effectIds });
    }
    for (const { child, feature, effectIds } of openChildEffects) {
      const order = await readBuildReviewWorkOrder(this.projectRoot, feature, effectIds);
      if (order.ok) {
        await moveBuildReviewWorkOrderToChild(this.projectRoot, child).catch(() => undefined);
        adopted = true;
        break;
      }
    }
    if (!adopted) await removeBuildReviewWorkOrder(this.projectRoot).catch(() => undefined);
    // These artifacts have no legacy owner encoding; a stacked retry must not
    // borrow them from the feature root.
    await Promise.all([
      removeRemediationCaseJudgement(this.projectRoot),
      removeTypedRemediationPlan(this.projectRoot),
      removeStallQuestionEvidence(this.projectRoot),
    ]).catch(() => undefined);
  }

  /** Terminal build-stall artifacts have already been copied into the HALT. */
  private async retireTerminalBuildStallInputs(): Promise<void> {
    await Promise.all([
      removeTypedRemediationPlan(this.projectRoot, {}, this.activeRegionChild),
      removeStallQuestionEvidence(this.projectRoot, this.activeRegionChild),
    ]).catch(() => undefined);
  }

  /** Keep every adjudication gate on the same resolved configuration accessor. */
  private buildReviewAdjudicationEnabled(): boolean {
    return resolveBuildReviewConfig(this.config).adjudication.enabled;
  }

  /**
   * Custom policies have one aggregate outcome authority in every execution
   * mode. Built-in-only attended runs retain their established raw routing.
   */
  private hasEnabledCustomBuildReviewPolicy(): boolean {
    return resolveBuildReviewConfig(this.config).catalog.some((entry) => entry.kind === 'custom');
  }

  /**
   * Settle durable remediation cases when a lap ends in a mechanically clean
   * raw PASS.
   *
   * The adjudication coordinator runs only on a raw FAIL, so nothing closed
   * cases a later clean lap no longer reports: an attempted action case stayed
   * `open` with an `applied` effect forever, and every subsequent BUILD entry —
   * for any gate — read its stale work order back through
   * `durableBuildReviewRetryContext` and re-injected repaired work. A clean PASS
   * IS the evidence that its actionable content set is empty, so reconciling
   * against an empty graph resolves exactly the prior attempted cases absent
   * from it. A raw FAIL whose only findings are threshold advisories has the
   * same effective-PASS evidence.
   *
   * The mechanical verdict is never changed here. This is state settlement
   * before terminal PASS routing: genuinely absent prior state is benign, but
   * unreadable or unpersisted durable state must halt before it can permit a
   * terminal PASS.
   */
  private async settleRemediationCasesOnCleanBuildReview(): Promise<
    { readonly kind: 'absent' } | { readonly kind: 'settled' } | { readonly kind: 'invalid'; readonly reason: string }
  > {
    // A custom aggregate has the same durable case authority in attended and
    // daemon runs. Leaving attended PASS outside settlement replays an already
    // applied action on the next BUILD entry.
    if (!this.buildReviewAdjudicationEnabled()) return { kind: 'absent' };
    // The lap's own aggregate is both the PASS evidence and the lap identity
    // every lifecycle occurrence is keyed by. A scalar/legacy verdict has
    // neither and keeps its historical behavior.
    let verdictRaw: unknown;
    try {
      verdictRaw = JSON.parse(
        await readFile(pipelinePathFor(this.projectRoot, 'build-review.json', this.activeRegionChild), 'utf-8'),
      );
    } catch {
      return { kind: 'absent' };
    }
    const aggregate = parseBuildReviewAggregate(verdictRaw);
    if (!aggregate) return { kind: 'absent' };
    if (aggregate.verdict !== 'PASS') {
      const effective = await (this.buildReviewEffectiveResolver ?? resolveEffectiveBuildReviewVerdict)(
        this.projectRoot,
        verdictRaw,
        {
          emit: async (event) => {
            await this.events.emit(event);
          },
          minConfidence: buildReviewConfidenceFloors(resolveBuildReviewConfig(this.config)),
          minSeverity: buildReviewSeverityThresholds(resolveBuildReviewConfig(this.config)),
          child: this.activeRegionChild,
          adjudicationEnabled: this.buildReviewAdjudicationEnabled(),
        },
      );
      // Per-case retirement below decides which open action has no live
      // source. Other cases may have accepted, suppressed, or settled
      // sources; those non-blocking peers must not keep this absent advisory
      // action open.
      const advisoryEffectivePass =
        effective.ok &&
        effective.effective.verdict === 'PASS' &&
        (effective.effective.advisoryFindingIds?.length ?? 0) > 0 &&
        effective.effective.unresolvedFindingIds.length === 0;
      if (!advisoryEffectivePass) return { kind: 'absent' };
    }
    const featureRead = await readRemediationCaseStoreFeature(this.projectRoot, undefined, this.activeRegionChild);
    if (classifyBuildReviewDurableRead(featureRead) === 'absent') return { kind: 'absent' };
    if (!featureRead.ok) return { kind: 'invalid', reason: `case store ${featureRead.reason}` };
    if (!featureRead.feature) return { kind: 'absent' };
    const feature = featureRead.feature;
    const store = new RemediationCaseStore(this.projectRoot, feature, {
      ...(this.activeRegionChild === undefined ? {} : { child: this.activeRegionChild }),
    });
    const drainOutbox = async (): Promise<void> => {
      await drainRemediationCaseOutbox(store, async (event) => this.events.emitOrThrow(event));
    };
    await drainOutbox();
    const attemptEvidence = await readBuildReviewWorkOrderAttemptedCaseIds(
      this.projectRoot,
      feature,
      undefined,
      this.activeRegionChild,
    );
    if (!attemptEvidence.ok && classifyBuildReviewDurableRead(attemptEvidence) !== 'absent') {
      return { kind: 'invalid', reason: `work order attempt ${attemptEvidence.reason}` };
    }
    const dispositions = await new BuildReviewDispositionStore(this.projectRoot).list(feature);
    if (!dispositions.ok) return { kind: 'invalid', reason: `build-review disposition state ${dispositions.message}` };
    const absenceRetirementMechanicallyHealthy = isBuildReviewLapHealthyForAbsenceRetirement(aggregate);
    const acceptedSourceIds = new Set(
      dispositions.records
        .filter(
          (record) =>
            !('contractVersion' in record.finding.canonicalPayload) ||
            record.finding.canonicalPayload.contractVersion === CURRENT_BUILD_REVIEW_RUBRIC_CONTRACT_VERSION,
        )
        .map((record) => `${record.finding.canonicalPayload.rubric}:${record.finding.id}`),
    );
    // `scope-empty` says this rubric deliberately did not judge its settled
    // sources.  Keep only those sources live: other rubrics can still prove
    // absence in this same clean lap.
    const scopeEmptyRubrics = new Set([
      ...Object.entries(aggregate.results)
        .filter(([, result]) => result.kind === 'scope-empty')
        .map(([rubric]) => rubric),
      ...(aggregate.currentCustomRubrics ?? []).filter(
        (rubric) => aggregate.customResults?.[rubric]?.result.kind === 'scope-empty',
      ),
    ]);
    let scopeEmptySourceIds = new Set<string>();
    // A clean PASS is the evidence that the content set is empty, whether or
    // not an earlier lap left a work order on disk: absent non-action history
    // settles benignly here too, while the reconciler's shared effect-status
    // test keeps any reserved or failed effect open.
    const retirement = await store.mutate(async (state) => {
      scopeEmptySourceIds = new Set(
        state.cases.flatMap((record) =>
          record.sources
            .filter((source) => scopeEmptyRubrics.has(source.sourceId.split(':', 1)[0]!))
            .map((source) => source.sourceId),
        ),
      );
      const retired = state.cases.filter((record) =>
        retiresOpenBuildReviewCase(record, {
          liveSourceIds: scopeEmptySourceIds,
          effectiveAcceptedSourceIds: acceptedSourceIds,
          mechanicallyHealthy: absenceRetirementMechanicallyHealthy,
          allowAppliedByAbsence: attemptEvidence.ok,
          resolveAbsentOpenNonActionCases: true,
          referenced: false,
        }),
      );
      if (retired.length === 0) return { value: undefined };
      const events = retired.map((record) => {
        const eventId = randomUUID();
        return {
          eventId,
          occurredAt: new Date().toISOString(),
          event: {
            type: 'remediation_case_reconciled' as const,
            eventId,
            domain: 'build_review' as const,
            lapId: aggregate.lapId,
            caseId: record.id,
            resolution: 'resolved' as const,
          },
        };
      });
      const upgraded = appendRemediationCaseOutbox(state, events[0]!);
      const ids = new Set(retired.map((record) => record.id));
      return {
        value: undefined,
        nextState: {
          ...upgraded,
          cases: upgraded.cases.map((record) => (ids.has(record.id) ? retireOpenBuildReviewCase(record) : record)),
          outbox: [...upgraded.outbox, ...events.slice(1)],
        },
      };
    });
    if (!retirement.ok) return { kind: 'invalid', reason: `case settlement ${retirement.reason}` };
    await drainOutbox();
    const reconciled = await reconcileRemediationCases(store, {
      graph: { sourceOutcomes: [], cases: [] },
      recordedAt: new Date().toISOString(),
      generateId: randomUUID,
      attemptedCaseIds: attemptEvidence.ok ? attemptEvidence.attemptedCaseIds : [],
      lapId: aggregate.lapId,
      effectiveAcceptedSourceIds: acceptedSourceIds,
      mechanicallyHealthy: absenceRetirementMechanicallyHealthy,
      liveSourceIds: scopeEmptySourceIds,
      resolveAbsentOpenNonActionCases: true,
    });
    if (!reconciled.ok) {
      return {
        kind: 'invalid',
        reason: `case reconciliation ${reconciled.reason}${
          'storeReason' in reconciled ? ` (${reconciled.storeReason})` : ''
        }`,
      };
    }
    await drainOutbox();
    // The obligation test runs on what SURVIVED reconciliation, regardless of
    // whether attempt evidence existed. A stale work order used to skip this
    // guard entirely, so a deferral whose intake create failed (effect still
    // reserved) settled into a terminal PASS with its intake unfiled.
    const survivingObligation = reconciled.state.cases.find(isBuildReviewSettlementObligationCase);
    // ai-conductor:session-command-context=operator-only
    if (survivingObligation && survivingObligation.effect.kind !== 'none') {
      // Every surviving obligation is open, so resolve-case can retire it,
      // whatever its effect kind (adr-2026-10-20 D7).
      const resolution = `; resolve with ${formatBuildReviewResolveCaseCommand({ feature: feature.feature, child: this.activeRegionChild, caseId: survivingObligation.id })}`;
      await drainOutbox();
      return {
        kind: 'invalid',
        reason: `clean PASS cannot settle open ${survivingObligation.effect.kind} case ${survivingObligation.id} (${survivingObligation.effect.status})${resolution}`,
      };
    }
    // /ai-conductor:session-command-context
    // Once every case in this region is settled, its BUILD-only handoff
    // artifacts are no longer evidence for a later child.  Retiring them is
    // best-effort: the resolved case store and its outbox are authoritative,
    // and durableBuildReviewRetryContext will retry a failed removal.
    if (!reconciled.state.cases.some((record) => record.resolution === 'open')) {
      await Promise.all([
        removeBuildReviewWorkOrder(this.projectRoot, undefined, this.activeRegionChild),
        removeRemediationCaseJudgement(this.projectRoot, this.activeRegionChild),
      ]).catch(() => undefined);
    }
    await drainOutbox();
    return { kind: 'settled' };
  }

  /**
   * Make a clean or effective-PASS build review terminal only after its
   * durable remediation state has settled. Every success path shares this
   * authority so a routed exit cannot run ahead of an invalid settlement.
   */
  private async settleCleanBuildReviewSuccess(
    state: ConductState,
    settlementLatch: { settled: boolean },
  ): Promise<'settled' | 'halted'> {
    if (settlementLatch.settled) return 'settled';
    const settlement = await this.settleRemediationCasesOnCleanBuildReview();
    if (settlement.kind === 'invalid') {
      await this.haltSerialExecution({
        reason: `build_review clean-PASS durable settlement halted: ${settlement.reason}`,
        haltClass: 'needs-human',
        persistState: async () => {
          await this.persistPendingStateChanges(state, 'persist conductor transition');
        },
      });
      return 'halted';
    }
    await this.persistAdjudicatedBuildReviewSettlement(state);
    settlementLatch.settled = true;
    return 'settled';
  }

  /** Best-effort compact remediation context from existing build-review evidence. */
  private async buildReviewPointerLines(verdictRaw: unknown): Promise<readonly string[]> {
    const aggregate = parseBuildReviewAggregate(verdictRaw);
    if (!aggregate) return [];
    const findings = Object.values(aggregate.results).flatMap((result) =>
      result.kind === 'judged' ? result.findings : [],
    );
    const activePlanPath = await this.getActivePlanPath();
    let planPointers: readonly string[] = [];
    if (activePlanPath) {
      try {
        const plan = await readFile(
          isAbsolute(activePlanPath) ? activePlanPath : join(this.projectRoot, activePlanPath),
          'utf-8',
        );
        planPointers = planContractPointers(findings, plan, activePlanPath);
      } catch {
        // Plan evidence is advisory; preserve independent prior-attempt pointers.
      }
    }

    const priorLaps: Array<{
      artifactPath: string;
      findings: Array<{ findingRef: string; finding: (typeof findings)[number] }>;
    }> = [];
    const artifactRoot = pipelinePathFor(this.projectRoot, 'build-review', this.activeRegionChild);
    const artifactRootRelative = relative(this.projectRoot, artifactRoot);
    let lapIds: readonly string[] = [];
    try {
      lapIds = await readdir(artifactRoot);
    } catch {
      // No prior-lap directory is equivalent to no prior attempts.
    }
    for (const lapId of lapIds) {
      if (lapId === aggregate.lapId) continue;
      let files: readonly string[] = [];
      try {
        files = await readdir(join(artifactRoot, lapId));
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        try {
          const artifact = parseBuildReviewBranchArtifact(
            JSON.parse(await readFile(join(artifactRoot, lapId, file), 'utf-8')),
          );
          if (artifact?.result.kind === 'judged' && artifact.result.rubric === 'testQuality') {
            priorLaps.push({
              artifactPath: join(artifactRootRelative, lapId, file),
              findings: (artifact.result.findings as readonly BuildReviewFinding[]).map((finding, index) => ({
                findingRef: String(index),
                finding,
              })),
            });
          }
        } catch {
          // A malformed or unreadable artifact must not discard other prior laps.
        }
      }
    }
    try {
      return [...planPointers, ...priorAttemptPointers(findings, priorLaps)];
    } catch {
      return planPointers;
    }
  }

  /**
   * Resolve the active plan into the shared scheduling boundary. Missing plans
   * remain declaration-absent until the plan step has authored one.
   */
  private async resolvePlanContentScheduling(
    _state: ConductState,
    tier: ComplexityTier,
  ): Promise<PlanContentScheduling> {
    const activePlanPath = await this.getActivePlanPath();
    if (!activePlanPath) {
      return resolvePlanContentScheduling({
        planPath: '.docs/plans/pending.md',
        planContent: '',
        tier,
        fileExists: async () => false,
      });
    }

    const planPath = (
      isAbsolute(activePlanPath) ? relative(this.projectRoot, activePlanPath) : activePlanPath
    ).replaceAll('\\', '/');
    const absolutePlanPath = isAbsolute(activePlanPath) ? activePlanPath : join(this.projectRoot, activePlanPath);
    const planContent = await readFile(absolutePlanPath, 'utf-8').catch(() => '');
    return resolvePlanContentScheduling({
      planPath,
      planContent,
      tier,
      fileExists: async (path) => {
        try {
          await accessFile(join(this.projectRoot, path));
          return true;
        } catch {
          return false;
        }
      },
    });
  }

  /** True when a `.pipeline/` terminal marker (DONE / HALT) exists on disk. */
  private async markerExists(relPath: string): Promise<boolean> {
    try {
      await accessFile(join(this.projectRoot, relPath));
      return true;
    } catch {
      return false;
    }
  }

  /** Complete a verified terminal run and leave the daemon's success marker. */
  private async completeRun(state: ConductState, doneMarkerBody: string): Promise<boolean> {
    const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
    // Routing durability exists only for an actual stack.  N=1 completion
    // must not enumerate routing refs merely because routing defaults on.
    const leaf =
      slug !== undefined && this.config.stacked_prs?.route_whole_feature_fixes === true
        ? await resolveSealedLeaf(this.projectRoot)
        : undefined;
    if (
      slug !== undefined &&
      this.config.stacked_prs?.route_whole_feature_fixes === true &&
      leaf !== undefined &&
      leaf > 1 &&
      (await routedRoundOpen(this.projectRoot, slug))
    ) {
      // A route marker, open round, unreadable queue, or queued child is
      // durable unfinished work.  Never mint terminal state around it.
      return false;
    }
    await this.commitStateChanges(state, 'complete verified feature run', {
      feature_status: 'complete',
    });
    const headSha = await resolveHeadSha(this.git, this.projectRoot);
    const finishChoice = await readFile(join(this.projectRoot, FINISH_CHOICE_MARKER), 'utf-8')
      .then((choice) => choice.trim() as FinishChoice)
      .catch(() => undefined);
    await this.events.emit({
      type: 'feature_complete',
      featureDesc: state.feature_desc,
      sessionStartedAt: state.session_started_at,
      ...(state.complexity_tier === undefined ? {} : { tier: state.complexity_tier }),
      ...(state.pr_url === undefined ? {} : { prUrl: state.pr_url }),
      ...(headSha === undefined ? {} : { headSha }),
      ...(state.rebase_base_sha === undefined ? {} : { baseSha: state.rebase_base_sha }),
      prDisposition: resolvePrDisposition({ prUrl: state.pr_url, finishChoice }),
    });
    // The daemon classifies a run solely by .pipeline/DONE vs .pipeline/HALT.
    // Interactive runs intentionally leave no daemon marker.
    if (this.daemon && !(await this.markerExists(DONE_MARKER))) {
      await mkdir(join(this.projectRoot, '.pipeline'), { recursive: true }).catch(() => {});
      await writeFile(join(this.projectRoot, DONE_MARKER), doneMarkerBody, 'utf-8').catch(() => {});
    }
    return true;
  }

  /** Runs the common routed-exit effects; callers own subsequent navigation. */
  private async continueRoutedExit(
    slug: string,
    execution: ExecutionChildTargetResolution & { readonly source: 'routed-host'; readonly roundId: RoundId },
  ) {
    const continued = await exitRoutedHostAndReconcile({
      worktree: this.projectRoot,
      slug,
      roundId: execution.roundId,
      host: execution.target.child,
      events: this.events,
      resolver: this.stepRunner.resolveRebaseConflict
        ? (ctx) => this.stepRunner.resolveRebaseConflict!(ctx)
        : undefined,
      resolverCap: resolveRebaseResolutionAttempts(this.config),
      persist: (event) => persistOnActiveEventSpine(this.events, event),
      exit: this.requestRoutedExit,
      reconcile: reconcileRounds,
    });
    if (continued.kind === 'exit-halted') {
      const existing = await readFile(join(this.projectRoot, LOOP_HALT_MARKER), 'utf-8').catch(() => null);
      if (existing?.trim()) {
        const body = existing.trim();
        const prUrl = await this.surfaceRemediationPr(body);
        await this.emitLoopHalt(body, prUrl);
      } else {
        await this.haltChildRegionRefusal(continued.detail);
      }
      return 'halt' as const;
    }
    if (continued.next.kind === 'unavailable') {
      await this.haltChildRegionRefusal(
        `child ${execution.target.child} routed round reconciliation refused: ${continued.next.detail}`,
      );
      return 'halt' as const;
    }
    const admission = await admitQueuedRevalidation({
      worktree: this.projectRoot,
      slug,
      reconciled: continued.next,
    });
    switch (admission.kind) {
      case 'unavailable':
        await this.haltChildRegionRefusal('cannot consume routed revalidation queue');
        return 'halt' as const;
      case 'stalled': {
        if ('haltClass' in admission) {
          await this.haltChildRegionRefusal(admission.detail, admission.haltClass);
        } else {
          const stall = await recordRoundStall(this.projectRoot, slug, admission, this.events);
          await this.haltChildRegionRefusal(stall.detail, stall.haltClass ?? 'needs-human');
        }
        return 'halt' as const;
      }
      case 'admitted':
      case 'none':
      case 'busy':
      case 'continue':
        return { continued, admission };
      default:
        return assertNever(admission);
    }
  }

  /**
   * Complete a routed host exit from either the live build-review closure or
   * the resumed parked boundary. The latter checks the verdict overlay so
   * evidence from an earlier round must re-run, not exit.
   */
  private async continueRoutedHostExit(
    state: ConductState,
    indexOf: (name: StepName) => number,
    requireSatisfiedRegion = false,
    cursor?: ActiveChildResolution,
  ): Promise<{ readonly index: number; readonly activeChild?: ActiveChildLifecycleTarget } | 'halt' | undefined> {
    const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
    if (!slug || this.activeRegionChild === undefined) return undefined;
    const execution = resolveExecutionChild(cursor ?? (await this.resolveActiveChild(this.projectRoot, slug)), slug);
    if (
      execution.source !== 'routed-host' ||
      execution.roundId === undefined ||
      execution.target.child !== this.activeRegionChild
    ) {
      return undefined;
    }
    if (requireSatisfiedRegion) {
      const verdicts = await this.readGateVerdictOverlay();
      if (!CHILD_REGION_STEPS.every((step) => gateSatisfied(step, state, verdicts))) return undefined;
    }

    const result = await this.continueRoutedExit(slug, execution);
    if (result === 'halt') return 'halt';
    const { admission, continued } = result;
    // Queue admission always wins over a return to whole-feature gates.
    switch (admission.kind) {
      case 'admitted': {
        const next = await this.resolveActiveChild(this.projectRoot, slug);
        const nextExecution = resolveExecutionChild(next, slug);
        if (nextExecution.source !== 'revalidating' && nextExecution.source !== 'routed-host') {
          await this.haltChildRegionRefusal('queued child was not admitted into a revalidate round');
          return 'halt';
        }
        await this.activateChildRegionState(state, nextExecution.target.child, nextExecution.target.isLeaf);
        return { index: indexOf('acceptance_specs'), activeChild: nextExecution.target };
      }
      case 'none':
        if (
          (continued.next.kind === 'none' ||
            continued.next.kind === 'aborted' ||
            continued.next.kind === 'leaf-returned' ||
            continued.next.kind === 'quiescent') &&
          !(await routedRoundOpen(this.projectRoot, slug))
        ) {
          const handoff = await this.prepareSettledLeafHandoff(state, slug, indexOf);
          return handoff === 'halt' ? 'halt' : handoff;
        }
        break;
      case 'busy':
      case 'continue':
        break;
      default:
        assertNever(admission);
    }

    // The exit may have admitted a following host. Rebind the overlay before
    // selecting its first region gate.
    const nextCursor = await this.resolveActiveChild(this.projectRoot, slug);
    const next = resolveExecutionChild(nextCursor, slug);
    if (next.source === 'routed-host' || next.source === 'revalidating' || next.source === 'cursor') {
      await this.activateChildRegionState(state, next.target.child, next.target.isLeaf);
      return { index: indexOf('acceptance_specs'), activeChild: next.target };
    }
    await this.haltChildRegionRefusal(
      await this.renderChildCursorRefusal(
        nextCursor as Exclude<ActiveChildResolution, { kind: 'active' | 'no-child' }>,
      ),
    );
    return 'halt';
  }

  /**
   * Whole-feature validators must never overtake durable routed work.  This
   * runs before their completed-state short circuit so resume cannot walk past
   * a host which was green when the process stopped but whose exit was not yet
   * committed.
   */
  private async guardOutstandingRoutedWork(
    state: ConductState,
    indexOf: (name: StepName) => number,
  ): Promise<{ readonly index: number; readonly activeChild?: ActiveChildLifecycleTarget } | 'halt' | undefined> {
    const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
    if (!slug || this.config.stacked_prs?.route_whole_feature_fixes !== true) return undefined;

    const leaf = await resolveSealedLeaf(this.projectRoot);
    const outstanding = await routedWorkOutstanding(this.projectRoot, slug, {
      routingEnabled: true,
      sealedLeaf: leaf,
    });
    if (outstanding.kind === 'none') return undefined;

    // `advanceTail` may already have written its optimistic convergence marker
    // before a resumed loop reaches this guard.  Outstanding routing makes
    // that marker provisional, not success; use the completion-refusal path
    // so it is removed before the bounded routing halt is recorded.
    if (await this.markerExists(DONE_MARKER)) {
      await this.stopParkedForRouting(
        {
          kind: 'completion-refused',
          reason: 'a routed round remains open',
        },
        state,
      );
      return 'halt';
    }

    // First give a fully satisfied marker host its normal exit. This is the
    // only path which is allowed to close a host; reconciliation below merely
    // chooses work that still needs its BUILD region.
    if (outstanding.kind === 'child' || outstanding.kind === 'leaf-host') {
      const cursor = await this.resolveActiveChild(this.projectRoot, slug);
      const execution = resolveExecutionChild(cursor, slug);
      if (execution.source === 'routed-host') {
        await this.activateChildRegionState(state, execution.target.child, execution.target.isLeaf);
        const exited = await this.continueRoutedHostExit(state, indexOf, true);
        if (exited !== undefined) return exited;
      }
    }

    // Reconciliation is the existing authority for both a pending host and a
    // queued revalidation.  It may advance durable routing state, whereas the
    // classifier above intentionally only reads it.
    const reconciled = await reconcileRounds(this.projectRoot, slug);
    const admission = await admitQueuedRevalidation({
      worktree: this.projectRoot,
      slug,
      reconciled,
    });
    if (
      admission.kind === 'none' &&
      reconciled.kind === 'leaf-returned' &&
      !(await routedRoundOpen(this.projectRoot, slug))
    ) {
      // Reconciliation can close the final markerless round before this
      // guard selects a host. Use the live-exit transition so root reload,
      // leaf binding, and selection cannot drift across the two paths.
      const handoff = await this.prepareSettledLeafHandoff(state, slug, indexOf);
      return handoff === 'halt' ? 'halt' : handoff;
    }
    if (admission.kind === 'admitted' || admission.kind === 'continue' || admission.kind === 'busy') {
      const cursor = await this.resolveActiveChild(this.projectRoot, slug);
      const execution = resolveExecutionChild(cursor, slug);
      if (execution.source === 'routed-host' || execution.source === 'revalidating') {
        await this.activateChildRegionState(state, execution.target.child, execution.target.isLeaf);
        // A repaired host can have a later region gate invalidated while its
        // earlier evidence remains current.  Re-enter at the first actual
        // unsatisfied gate, not the hard-coded start of the region.
        const verdicts = await this.readGateVerdictOverlay();
        const firstUnsatisfied = CHILD_REGION_STEPS.find((step) => !gateSatisfied(step, state, verdicts));
        return {
          index: indexOf(firstUnsatisfied ?? 'acceptance_specs'),
          activeChild: execution.target,
        };
      }
    }

    const subject = outstanding.kind === 'unreadable' ? `unreadable ${outstanding.subject}` : outstanding.kind;
    const admissionDetail =
      admission.kind === 'stalled' || admission.kind === 'unavailable' || admission.kind === 'busy'
        ? admission.detail
        : undefined;
    const reconciliationDetail =
      reconciled.kind === 'stalled' || reconciled.kind === 'unavailable' ? reconciled.detail : undefined;
    await this.stopParkedForRouting(
      {
        kind: 'parked',
        reason: `routed work cannot advance (${subject}): ${admissionDetail ?? reconciliationDetail ?? 'no routing transition was available'}`,
      },
      state,
    );
    return 'halt';
  }

  /**
   * A selector parking decision is durable unfinished routing work, not a
   * successful terminal state.  Give it the same bounded, event-spine-backed
   * diagnostic as an in-loop round stall before returning control to daemon.
   */
  private async stopParkedForRouting(
    cause: { readonly kind: 'parked' | 'completion-refused'; readonly reason: string },
    state: ConductState,
  ): Promise<void> {
    const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
    if (!slug) return;

    const [affected, marker, queue, leaf] = await Promise.all([
      diagnoseAffectedRounds(this.projectRoot, slug),
      readRepairMarker(this.projectRoot, slug),
      readRevalidationQueue(this.projectRoot, slug),
      resolveSealedLeaf(this.projectRoot),
    ]);
    const rounds = affected.kind === 'affected' ? affected.rounds : [];
    const parked =
      cause.kind === 'parked'
        ? marker.kind === 'marker'
          ? marker.marker.host === leaf
            ? { kind: 'leaf-host' as const, subject: `host ${marker.marker.host}` }
            : { kind: 'child' as const, subject: `host ${marker.marker.host}` }
          : {
              kind: 'queue' as const,
              subject:
                queue.kind === 'queue' && queue.queue.entries.length > 0
                  ? `child ${queue.queue.entries[0]!.child}`
                  : 'routing work',
            }
        : undefined;
    const detail =
      cause.kind === 'completion-refused'
        ? `completion refused: ${cause.reason}`
        : `parked ${parked!.kind} ${parked!.subject}: ${cause.reason}`;
    // `advanceTail` can optimistically leave DONE at selector convergence.
    // Any routed stop proves that convergence was provisional, whether the
    // stop came from the terminal completion fence or selector parking.
    if (cause.kind === 'completion-refused' || cause.kind === 'parked') {
      await unlinkFile(join(this.projectRoot, DONE_MARKER)).catch(() => {});
    }
    const stall = await recordRoundStall(
      this.projectRoot,
      slug,
      {
        kind: 'stalled',
        detail,
        rounds,
      },
      this.events,
    );
    const existing = await readFile(join(this.projectRoot, LOOP_HALT_MARKER), 'utf8').catch(() => undefined);
    const reason = existing?.trim().split('\n')[0] || stall.detail;
    if (!existing?.trim()) {
      await this.writeHaltMarker(`${stall.detail}\n`, stall.haltClass ?? 'needs-human');
    }
    await this.emitLoopHalt(reason);
  }

  /** Emit a HALT event with the most recently advanced conductor step. */
  private async emitLoopHalt(reason: string, prUrl?: string): Promise<void> {
    // While the loop is active, the breadcrumb identifies the step that is
    // actually halting. Persisted state can still name the previously settled
    // step, so use it only when no active breadcrumb is available.
    const candidate = this.dispatchingStep ?? this._breadcrumb.lastAdvancedStep ?? resolveLastStep(this.haltState, {});
    const step =
      ALL_STEPS.some(({ name }) => name === candidate) ||
      Object.prototype.hasOwnProperty.call(OUT_OF_BAND_STEPS, candidate)
        ? (candidate as StepName)
        : undefined;
    const headSha = await resolveHeadSha(this.git, this.projectRoot);
    const finishChoice = await readFile(join(this.projectRoot, FINISH_CHOICE_MARKER), 'utf-8')
      .then((choice) => choice.trim() as FinishChoice)
      .catch(() => undefined);
    const effectivePrUrl = prUrl ?? this.haltState.pr_url;
    await this.events.emit(
      this.withActiveRegionChild({
        type: 'loop_halt',
        ...(step ? { step } : {}),
        reason,
        ...(effectivePrUrl === undefined ? {} : { prUrl: effectivePrUrl }),
        ...(this.haltState.complexity_tier === undefined ? {} : { tier: this.haltState.complexity_tier }),
        ...(headSha === undefined ? {} : { headSha }),
        ...(this.haltState.rebase_base_sha === undefined ? {} : { baseSha: this.haltState.rebase_base_sha }),
        prDisposition: resolvePrDisposition({ prUrl: effectivePrUrl, finishChoice }),
      }),
    );
  }

  /** Halt a deterministic SHIP-validator precondition fault in either dispatch path. */
  private async haltForValidatorFault(
    state: ConductState,
    reason: string,
    haltClass: 'mechanical' | 'needs-human' = 'mechanical',
  ): Promise<void> {
    await this.closeOpenExecutions();
    await this.writeHaltMarker(reason + '\n', haltClass);
    await this.persistPendingStateChanges(state, 'persist conductor transition');
    await this.emitLoopHalt(reason);
  }

  /**
   * Planner input and native-schema faults are deterministic validator
   * preconditions too. Preserve a build-stall's operator question in the
   * marker, then stop before a retry can re-dispatch an incapable provider.
   */
  private async haltForRemediationValidatorFault(
    state: ConductState,
    hintSource: RemediationHintSource,
    detail: string,
    haltClass: 'mechanical' | 'needs-human' = 'mechanical',
  ): Promise<{
    kind: 'halt';
    detail: string;
    haltClass: 'mechanical' | 'needs-human';
  }> {
    const stallEvidence =
      hintSource.source === 'build-stall' ||
      hintSource.source === 'build_stall' ||
      hintSource.source === 'build_stall_zero_work'
        ? hintSource.evidence?.find((entry) => entry.gate === 'build')
        : undefined;
    const stallQuestion =
      stallEvidence === undefined
        ? undefined
        : await this.readTextOrNull(join(this.projectRoot, stallEvidence.evidenceFile));
    const reason =
      stallQuestion === null || stallQuestion === undefined || stallQuestion === ''
        ? detail
        : `${stallQuestion}\n\n${detail}`;
    await this.haltForValidatorFault(state, reason, haltClass);
    return { kind: 'halt', detail: reason, haltClass };
  }

  /** Resolve the strict merged-history verdict for the recorded implementation PR. */
  private async recordedMergedShipment(state: ConductState): Promise<VerifiedMergedPrResult | null> {
    if (!state.pr_url) return null;
    const slug = state.feature_desc ?? this.featureDesc;
    if (!slug) return { kind: 'halt', reason: 'shipment-evidence-inputs-incomplete' };
    return this.verifyMergedShipment
      ? this.verifyMergedShipment(state.pr_url, slug)
      : verifyMergedPrShipment(this.runGh, this.projectRoot, state.pr_url, slug);
  }

  /**
   * Check a recorded merged PR without manufacturing local completion. Valid
   * merged history is allowed to continue through the ordinary gate loop; an
   * unproven or unavailable record is terminally HALTed with its typed reason.
   */
  private async stopIfPrMerged(
    state: ConductState,
    sigintHandler: () => Promise<void>,
    sigterm: () => Promise<void>,
  ): Promise<boolean> {
    // Daemon-mode only; requires pr_url in state.
    if (!this.daemon || !state.pr_url) {
      return false;
    }

    const mergedShipment = await this.recordedMergedShipment(state);

    // An open/non-merged PR and a verified merged record both continue through
    // the normal state machine. Neither branch writes a synthetic DONE or
    // finish-choice marker.
    if (mergedShipment === null || mergedShipment.kind === 'not-merged' || mergedShipment.kind === 'verified') {
      return false;
    }

    const reason = `durable shipment evidence: ${mergedShipment.reason}`;
    await this.writeHaltMarker(reason + '\n', 'mechanical');
    const prUrl = await this.surfaceRemediationPr(reason);
    await this.emitLoopHalt(reason, prUrl);

    process.off('SIGINT', sigintHandler);
    process.off('SIGTERM', sigterm);
    return true;
  }

  /**
   * True only for a harness SELF-BUILD: the autonomous builder (`daemon`) is
   * building the harness repo itself (`selfHost`). This single decision gates the
   * whole guardrail bundle — for any other repo, or any non-daemon run, it is
   * false and the build path is byte-for-byte unchanged (TR-13).
   */
  private isSelfBuild(): boolean {
    return this.daemon && this.selfHost;
  }

  /**
   * Consume a live-boundary violation recorded while a PREVIOUS dispatch was in
   * flight, if any. Called at every dispatch boundary (each retry attempt, and
   * once more when the loop converges) so the guard's stop-the-run authority is
   * fully preserved while never rewriting the verdict of a step that already
   * concluded. Writes the same `mechanical` HALT marker the in-teardown check
   * used to write, and returns the reason; returns undefined when clean.
   * One-shot by construction — the reason is cleared as it is consumed, so a
   * single violation halts once rather than re-firing on every later boundary.
   */
  private async consumePendingLiveBoundaryHalt(): Promise<string | undefined> {
    const reason = this.pendingLiveBoundaryHalt;
    if (reason === undefined) return undefined;
    this.pendingLiveBoundaryHalt = undefined;
    await this.closeOpenExecutions();
    await writeHaltMarker(this.projectRoot, `${reason}\n`, 'mechanical', this.events).catch(() => {});
    return reason;
  }

  /**
   * Classified dispatch refusal for a run whose working directory is gone —
   * the feature worktree was torn down while the loop was still in flight
   * (`/finish`'s own cleanup is the usual cause). Returns undefined on the
   * ordinary path; the whole check is one `access()` per dispatch.
   *
   * Deliberately reports rather than repairs: recreating the directory here
   * would leave a non-worktree stub that makes the next `git worktree add`
   * fail 128 (#681). The branch is the source of truth.
   */
  private async missingWorktreeResult(step: StepName): Promise<StepRunResult | undefined> {
    const present = await accessFile(this.projectRoot).then(
      () => true,
      () => false,
    );
    if (present) return undefined;
    return {
      success: false,
      worktreeMissing: true,
      output:
        `Cannot dispatch '${step}': its working directory ${this.projectRoot} does not exist. ` +
        'The feature worktree was removed while the run was in flight. The BRANCH is the ' +
        'source of truth — recreate the worktree from it and recover the .pipeline evidence ' +
        'before resuming, so completed work is not redone.',
    };
  }

  /** Read a file's text, or null when it does not exist (gate readText seam). */
  private readTextOrNull(path: string): Promise<string | null> {
    return readFile(path, 'utf-8').then(
      (t) => t,
      () => null,
    );
  }

  /** Preserve the daemon-start capability observation for build-review only. */
  private buildReviewCapabilityOption(name: StepName): Pick<StepRunOptions, 'readOnlyReviewCapabilities'> {
    return name === 'build_review' && this.readOnlyReviewCapabilities !== undefined
      ? { readOnlyReviewCapabilities: this.readOnlyReviewCapabilities }
      : {};
  }

  /**
   * Dispatch one self-build through candidate-local isolation. Provider
   * selection happens inside the executor, so preparation and boundary
   * verification must be keyed to the resolved candidate rather than its
   * preferred predecessor in a fallback list.
   */
  private async runSelfBuildDispatch(
    name: StepName,
    state: ConductState,
    /** Compatibility-only retry budget; capture identity must not consume it. */
    attempt: number,
    retryHint: string | undefined,
    verdictRunId?: string,
    /** The serial lifecycle scope that owns this provider invocation. */
    executionContext?: ExecutionContext,
    /** Charges an admitted BUILD repair immediately before provider invocation. */
    settlePendingRepair?: () => Promise<boolean>,
    /** Cancels the provider invocation when this daemon attempt ends. */
    abortSignal?: AbortSignal,
  ): Promise<StepRunResult> {
    if (!this.liveBoundaryCoordinator) {
      return this.runAdmittedSelfBuildDispatch(
        name,
        state,
        attempt,
        retryHint,
        verdictRunId,
        undefined,
        executionContext,
        settlePendingRepair,
        abortSignal,
      );
    }
    await this.events.emit({ type: 'self_host_dispatch_admission', step: name, state: 'queued' });
    return this.liveBoundaryCoordinator.runDispatch(async (openWindow) => {
      if (
        this.daemon &&
        this.featureSlug !== undefined &&
        this.operatorParkBoundary &&
        (await this.operatorParkBoundary().catch(() => true))
      ) {
        await this.events.emit({ type: 'self_host_dispatch_admission', step: name, state: 'cancelled' });
        return { success: false, operatorParkedBeforeDispatch: true };
      }
      await this.events.emit({ type: 'self_host_dispatch_admission', step: name, state: 'admitted' });
      return this.runAdmittedSelfBuildDispatch(
        name,
        state,
        attempt,
        retryHint,
        verdictRunId,
        openWindow,
        executionContext,
        settlePendingRepair,
        abortSignal,
      );
    });
  }

  private async runAdmittedSelfBuildDispatch(
    name: StepName,
    state: ConductState,
    /** Compatibility-only retry budget; capture identity must not consume it. */
    attempt: number,
    retryHint: string | undefined,
    /**
     * This dispatch's engine-minted verdict identity, for a SHIP-tail verdict
     * gate only. Threaded through so the provider lifecycle and the sidecar
     * stamp carry one value on the self-host path too (D1).
     */
    verdictRunId?: string,
    openWindow?: OpenAdmittedWindow,
    /** The serial lifecycle scope that owns this provider invocation. */
    executionContext?: ExecutionContext,
    /** Charges an admitted BUILD repair immediately before provider invocation. */
    settlePendingRepair?: () => Promise<boolean>,
    /** Cancels the provider invocation when this daemon attempt ends. */
    abortSignal?: AbortSignal,
  ): Promise<StepRunResult> {
    void attempt;
    const identityOption = verdictRunId ? { runId: verdictRunId } : {};
    const executionContextOption = executionContext ? { executionContext } : {};
    const selfHostConfig = resolveSelfHostConfig(this.config);
    const stepSelection = this.config.steps?.[name]?.llm_provider ?? this.config.llm_provider;
    const preferredBuildProvider = normalizeProviderSelection(stepSelection)[0];
    const preferredSelfHostShape =
      preferredBuildProvider === undefined
        ? undefined
        : findBuiltInProviderDescriptor(preferredBuildProvider)?.selfHostShape;
    const usesProviderHome = preferredSelfHostShape?.isolation === 'provider-home';
    const usesClaudeBuildPreflights = preferredSelfHostShape?.claudeBuildPreflights === true;
    const sh = selfHostConfig;

    // Compatibility runners do not have ProviderExecutionContext and therefore
    // still scope provider configuration by mutating process.env below. That
    // operation is safe only while the daemon is serial. Modern dispatches use
    // candidate-local invocation env instead and remain eligible for a pool.
    if (!this.providerExecution && !usesProviderHome && this.effectiveDaemonConcurrency > 1) {
      return {
        success: false,
        output:
          'LEGACY_NO_PROVIDER_EXECUTION_CONCURRENCY_REFUSAL: legacy no-providerExecution dispatch mutates process-global provider environment and cannot run with effective daemon concurrency ' +
          `${this.effectiveDaemonConcurrency} (requires 1).`,
      };
    }

    if (!sh.sandboxBuildEnv) {
      return {
        success: false,
        permissionDenied: true,
        output: 'Required safety protection unavailable: self-host-isolation',
      };
    }

    // Pre-flight daemon build-auth token check (Task 6, TR-3/TR-2): BEFORE provisioning,
    // check if daemon-token mode is configured and the token file is readable.
    // If missing or unreadable, HALT with mint instructions. For api-key mode, skip.
    // Never consumes the retry budget.
    if (usesClaudeBuildPreflights) {
      const buildAuthPreflight = await checkBuildAuth(
        sh.buildAuthMode,
        sh.buildAuthTokenPath,
        this.projectRoot,
        this.events,
      );
      if (buildAuthPreflight !== undefined) {
        return buildAuthPreflight;
      }
    }

    // Pre-flight credential expiry check (TR-2): BEFORE provisioning, check if
    // the operator's credentials are expired. If so, park or HALT depending on
    // the timeout configuration. Never consumes the retry budget.
    // Task 11: In daemon-token or api-key mode, skip operator credentials check
    // (only applies when build_auth is explicitly configured; undefined/absent
    // build_auth means backward-compat operator-credentials mode).
    const buildAuthBlock = this.config?.harness_self_host?.build_auth;
    if (
      usesClaudeBuildPreflights &&
      (!buildAuthBlock || (buildAuthBlock.mode !== 'daemon-token' && buildAuthBlock.mode !== 'api-key'))
    ) {
      const operatorConfigDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
      const preflight = await this.preflightCredentialsCheck(operatorConfigDir);
      if (preflight !== undefined) {
        // Either HALT (timeout <= 0) or parking timeout reached (Task 14)
        return preflight;
      }
    }

    // Deferred remediation allowances are spent only once all self-host
    // admission preflights have accepted this BUILD attempt.  A park, safety,
    // auth, or credentials refusal above therefore leaves its receipt intact.
    if (name === 'build' && (await settlePendingRepair?.())) {
      return { success: false, pendingRepairSettlementHalt: true };
    }

    // Task 9 (TR-2): Read the daemon build token in daemon-token mode. The token
    // is available after the buildAuthPreflight check above (which validates it
    // exists and is readable). Extract it so we can inject it into the step runner env.
    // Not gated on the step's preferred provider: a step that prefers a
    // provider-home provider can still dispatch Claude candidates (e.g.
    // build_review rubrics routed to claude), and their sandbox needs it.
    let daemonToken: string | undefined;
    if (sh.buildAuthMode === 'daemon-token') {
      const tokenResult = await readDaemonBuildToken(sh.buildAuthTokenPath);
      if (tokenResult.state === 'ok') {
        daemonToken = tokenResult.token;
      }
    }

    const transcriptOwner = this.transcriptOwner(name, executionContext);
    const transcriptRunId =
      this.stepRunner.selfHostRunId?.() ?? this.featureSlug ?? state.feature_desc ?? 'unknown-run';
    const captureAttempt = this.nextTranscriptCaptureAttempt(transcriptOwner, transcriptRunId);
    // A newly admitted dispatch is conclusive evidence that the preceding
    // capture did not produce this result. This also covers non-consuming
    // provider retries, which do not emit a retry-budget transition.
    await this.transcriptRetention.settleBeforeRetry({
      owner: transcriptOwner,
      runId: transcriptRunId,
    });

    // Compatibility seam for injected/legacy runners which do not route via
    // ProviderExecutionContext. Real entrypoints always take the candidate
    // path below; this retains the existing isolated behavior for that narrow
    // test/extension surface.
    // ADR D5: a capture is discarded only when its owner actually dispatches
    // again, so every seam below discards at the provider-invocation boundary,
    // after all self-host preflights have passed.
    if (!this.providerExecution) {
      if (usesProviderHome) {
        await this.discardOwnedStepRegionCapture(state, name);
        return this.stepRunner.run(name, state, {
          attempt: 1,
          captureAttempt,
          escalate: false,
          retryReason: retryHint,
          ...identityOption,
          ...executionContextOption,
          ...(abortSignal === undefined ? {} : { abortSignal }),
          ...this.buildReviewCapabilityOption(name),
        });
      }
      const installed = await this.guardrails.resolveInstalledHarnessRoot();
      const harnessRoot = installed.status === 'ok' ? installed.root : this.projectRoot;
      const runId = this.stepRunner.selfHostRunId?.();
      const featureSlug = this.featureSlug ?? state.feature_desc;
      if (!runId || !featureSlug) {
        throw new Error('Self-host scratch provisioning requires the held runId and featureSlug.');
      }
      const sandbox = await this.guardrails.provisionSandbox({
        worktreeRoot: this.projectRoot,
        harnessRoot,
        repository: this.projectRoot,
        featureSlug,
        // Capture identity, not retry state: captures must never collide when
        // a legacy runner dispatches more than once in the same lifecycle.
        captureIdentity: { owner: transcriptOwner, runId, attempt: captureAttempt },
        events: this.events,
        injectedToken: daemonToken,
      });
      const priorConfig = process.env.CLAUDE_CONFIG_DIR;
      const priorToken = process.env.CLAUDE_CODE_OAUTH_TOKEN;
      const hadConfig = 'CLAUDE_CONFIG_DIR' in process.env;
      const hadToken = 'CLAUDE_CODE_OAUTH_TOKEN' in process.env;
      process.env.CLAUDE_CONFIG_DIR = sandbox.configDir;
      if (daemonToken) process.env.CLAUDE_CODE_OAUTH_TOKEN = daemonToken;
      try {
        await this.discardOwnedStepRegionCapture(state, name);
        return await this.stepRunner.run(name, state, {
          attempt: 1,
          captureAttempt,
          escalate: false,
          retryReason: retryHint,
          ...identityOption,
          ...executionContextOption,
          ...(abortSignal === undefined ? {} : { abortSignal }),
          ...this.buildReviewCapabilityOption(name),
        });
      } finally {
        if (hadConfig) process.env.CLAUDE_CONFIG_DIR = priorConfig;
        else delete process.env.CLAUDE_CONFIG_DIR;
        if (hadToken) process.env.CLAUDE_CODE_OAUTH_TOKEN = priorToken;
        else delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
        await sandbox.teardown();
      }
    }

    const priorPreparation = this.providerExecution?.prepareCandidateSelfHost;
    const priorSafety = this.providerExecution?.withCandidateSafety;
    const dispatchLiveBoundary = new DispatchLiveBoundary({
      openWindow,
      emit: async (event) => this.events.emit(event),
      onViolation: (reason) => {
        this.pendingLiveBoundaryHalt = reason;
      },
    });
    if (this.providerExecution) {
      this.providerExecution.withCandidateSafety = async (candidate, invoke) => {
        const invokeOwner = async () => {
          await this.discardOwnedStepRegionCapture(state, name);
          return invoke();
        };
        const result = await this.withSelfHostCandidateSafety(candidate, state, sh.sandboxBuildEnv, () =>
          priorSafety ? priorSafety(candidate, invokeOwner) : invokeOwner(),
        );
        return result;
      };
      this.providerExecution.prepareCandidateSelfHost = async (candidate, runtime, identity, onRevoked) => {
        // This is a candidate-local setup capability. Check it before opening
        // a live-boundary window or allocating scratch state so fallback has
        // no resource ownership to unwind.
        const descriptor = BUILT_IN_PROVIDERS.find((provider) => provider.id === candidate.providerKey);
        // Plugins retain their own preparation seam. Built-ins must declare
        // self-host support before they can enter the shared isolation path.
        if (!descriptor) return priorPreparation?.(candidate, runtime, identity);
        const provider = requireProviderCapability(descriptor.id, 'selfHost');
        const providerId = descriptor.id;
        const usesProviderHome = provider.selfHostShape.isolation === 'provider-home';
        if (usesProviderHome) {
          const missing =
            !runtime.provider.prepareSelfHostAuth ||
            !runtime.provider.resolveSelfHostExecutable ||
            !this.guardrails.provisionProviderHome;
          if (missing) {
            throw new ProviderSetupUnavailableError({
              provider: provider.id,
              capability: 'self-host-isolation',
              reason: `${provider.id} self-host isolation is unavailable for the resolved provider candidate.`,
              recoveryAction: `Update ${provider.id} and the self-host guardrails to provide isolated-home setup.`,
            });
          }
        }
        let boundaryLease: Awaited<ReturnType<DispatchLiveBoundary['acquire']>> | undefined;
        let ownershipTransferred = false;
        try {
          const installed = await this.guardrails.resolveInstalledHarnessRoot();
          const liveCheckout = installed.status === 'ok' ? installed.root : this.projectRoot;
          const providerHome = process.env[provider.homeVariable] ?? join(homedir(), provider.defaultHome);
          const bindSet = deriveBindSet(liveCheckout, this.projectRoot);
          const acquiredBoundaryLease = await dispatchLiveBoundary.acquire({
            liveCheckout,
            providerHome,
            provider: providerId,
            selectedAuthPaths: [provider.selfHostShape.selectedAuthPath],
            onRevoked,
            probe: async () =>
              sh.liveContainment
                ? probeContainment(bindSet, liveCheckout, this.projectRoot, async (executable, args) => {
                    const result = await execa(executable, args, { reject: false });
                    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode ?? 1 };
                  })
                : { contained: false as const, reason: 'containment disabled by configuration' },
          });
          boundaryLease = acquiredBoundaryLease;
          // The daemon owns root mutations. Register the complete fingerprint →
          // verify lifetime before provisioning the provider so a concurrent
          // mutation either finishes first or waits for this exact snapshot to
          // verify. Outside daemon concurrency this seam is intentionally inert.
          const prepareInvocation = (invocation: SelfHostInvocation): SelfHostInvocation => {
            if (!acquiredBoundaryLease.containment.contained) return invocation;
            return { ...invocation, ...wrapForContainment(invocation, bindSet) };
          };
          // Until a context is returned its setup owns this window.  If any
          // allocation or verification precondition fails, there is no executor
          // teardown to close it on the candidate's behalf.
          const featureSlug = this.featureSlug ?? state.feature_desc;
          if (!featureSlug || !identity?.runId || identity.attempt === undefined) {
            throw new Error('Candidate self-host provisioning requires repository, featureSlug, runId, and attempt.');
          }
          if (usesProviderHome) {
            const prepareAuth = runtime.provider.prepareSelfHostAuth;
            const resolveExecutable = runtime.provider.resolveSelfHostExecutable;
            const provisionHome = this.guardrails.provisionProviderHome;
            // The capability check above establishes these values before any
            // resource acquisition; retain the guard for type narrowing only.
            if (!prepareAuth || !resolveExecutable || !provisionHome)
              throw new Error('Self-host capability changed during preparation.');
            const executable = await resolveExecutable.call(runtime.provider);
            const home = await provisionHome({
              provider: {
                id: providerId,
                prepareSelfHostAuth: (context) =>
                  prepareAuth.call(runtime.provider, {
                    provider: candidate.providerKey as SelfHostAuthContext['provider'],
                    model: candidate.model,
                    homeDir: context.homeDir,
                  }),
              },
              worktreeRoot: this.projectRoot,
              repository: this.projectRoot,
              featureSlug,
              captureIdentity: {
                owner: transcriptOwner,
                runId: identity.runId,
                attempt: identity.attempt,
                ...(identity.auxiliaryMember === undefined ? {} : { auxiliaryMember: identity.auxiliaryMember }),
              },
              events: this.events,
            });
            ownershipTransferred = true;
            return prepareInvocation({
              executable,
              env: home.childEnv(),
              args: home.childArgs(),
              originalCatalogHome: providerHome,
              scratchRoot: this.projectRoot,
              teardown: async () => {
                try {
                  await home.teardown();
                } finally {
                  await boundaryLease?.release();
                }
              },
            });
          }
          const sandbox = await this.guardrails.provisionSandbox({
            worktreeRoot: this.projectRoot,
            harnessRoot: liveCheckout,
            repository: this.projectRoot,
            featureSlug,
            captureIdentity: {
              owner: transcriptOwner,
              runId: identity.runId,
              attempt: identity.attempt,
              ...(identity.auxiliaryMember === undefined ? {} : { auxiliaryMember: identity.auxiliaryMember }),
            },
            events: this.events,
            injectedToken: daemonToken,
          });
          ownershipTransferred = true;
          return prepareInvocation({
            executable: provider.defaultExecutable,
            env: { ...sandbox.childEnv(), ...(daemonToken ? { CLAUDE_CODE_OAUTH_TOKEN: daemonToken } : {}) },
            args: [],
            originalCatalogHome: providerHome,
            scratchRoot: this.projectRoot,
            teardown: async () => {
              try {
                await sandbox.teardown();
              } finally {
                await boundaryLease?.release();
              }
            },
          });
        } finally {
          if (!ownershipTransferred) await boundaryLease?.release();
        }
      };
    }
    try {
      return await this.stepRunner.run(name, state, {
        attempt: 1,
        captureAttempt,
        escalate: false,
        retryReason: retryHint,
        ...identityOption,
        ...executionContextOption,
        ...(abortSignal === undefined ? {} : { abortSignal }),
        ...this.buildReviewCapabilityOption(name),
      });
    } finally {
      if (this.providerExecution) {
        this.providerExecution.prepareCandidateSelfHost = priorPreparation;
        this.providerExecution.withCandidateSafety = priorSafety;
      }
      // Revoked preparations abandon their pending acquire synchronously, so
      // finalization can wait for the remaining leases and report its single
      // verdict before the dispatch exposes any resulting halt.
      await dispatchLiveBoundary.end();
    }
  }

  /** Apply the existing safety authority to the actual resolved provider. */
  private async withSelfHostCandidateSafety(
    candidate: ProviderCandidate,
    state: ConductState,
    sandboxEnabled: boolean,
    invoke: () => Promise<InvokeResult>,
  ): Promise<InvokeResult> {
    const identity = {
      taskId: state.feature_desc ?? this.featureDesc ?? 'unknown-task',
      provider: candidate.providerKey,
      phase: phaseForStep(candidate.step),
      workspace: this.projectRoot,
      baseline: (await currentCommitSha(this.projectRoot)) ?? 'unknown-baseline',
      terminalRun: String(state.session_started_at ?? 'unknown-terminal-run'),
    };
    const cached = this.safetyAttemptCache.reuse(identity);
    const verdict =
      cached ??
      evaluateSafetyBoundary({
        provider: candidate.providerKey,
        context: { selfHost: this.isSelfBuild() },
        protections: [
          {
            name: 'self-host-isolation',
            criticality: 'required',
            scope: 'self-host',
            applicability: this.isSelfBuild() ? 'applicable' : 'not-applicable',
            state: sandboxEnabled ? 'passing' : 'disabled',
          },
        ],
      });
    if (!cached && verdict.passed) this.safetyAttemptCache.record(identity, verdict);
    if (!verdict.passed) {
      return {
        success: false,
        exitCode: 1,
        permissionDenied: true,
        output: `Required safety protection unavailable: ${verdict.requiredFailures.map((p) => p.name).join(', ')}`,
      };
    }
    const result = await invoke();
    const notices = formatProviderCapabilityGapMessages(candidate.providerKey, verdict.diagnosticGaps);
    const withNotices =
      notices.length === 0
        ? result
        : { ...result, output: [...notices, result.output ?? ''].filter(Boolean).join('\n') };
    // #1106: a dispatch that blames the environment for blocking `git push` or
    // `gh` is checked against the dispatch the engine actually performed. Only
    // the claude candidate is fenced (its self-host home is the one provisioned
    // with the write-fence PreToolUse hook); the audit refutes nothing it cannot
    // positively disprove. A refuted claim FAILS the attempt with the refutation
    // as its reason, so the retry hint carries the disproof back to the agent
    // instead of the fabricated blocker parking finished work.
    const claimAudit = auditEnvironmentBlockerClaims(withNotices.output, {
      provider: candidate.providerKey,
      writeFenceInstalled: writeFenceInstalledForProvider(candidate.providerKey),
      gitGuardInstalled: withNotices.gitGuardInstalled === true,
    });
    if (claimAudit.message === null) return withNotices;
    return {
      ...withNotices,
      success: false,
      exitCode: withNotices.exitCode === 0 ? 1 : withNotices.exitCode,
      output: [claimAudit.message, withNotices.output ?? ''].filter(Boolean).join('\n\n'),
    };
  }

  /**
   * The self-host finish gates (TR-7/10), run BEFORE the `finish` step is
   * dispatched because the auto-mode finish prompt opens the PR itself — a gate
   * that fires after finish would be too late. On the first failure the gate
   * primitive has already written `.pipeline/HALT`; this returns the verdict so
   * the caller parks the feature without dispatching finish (no PR). Reads the
   * VERSION and release-metadata artifacts of the build worktree (`projectRoot`),
   * which IS the harness being shipped.
   */
  private async runSelfHostFinishGates(branch?: string): Promise<GateVerdict> {
    const sh = resolveSelfHostConfig(this.config);

    if (sh.versionApprovalGate) {
      const versionFreeze = await resolveVersionFreeze(sh.versionFreeze, makeGitRunner(this.projectRoot));
      const verdict = await this.guardrails.versionGate({
        projectRoot: this.projectRoot,
        harnessRoot: this.projectRoot,
        readText: (p) => this.readTextOrNull(p),
        versionFreeze,
        changedFiles: () => this.selfBuildChangedFiles(),
        writeHalt: (projectRoot, reason) => writeSelfHostHalt(projectRoot, reason, this.events),
      });
      if (!verdict.ok) return verdict;
    }

    if (sh.releaseArtifactGate) {
      const releaseMetadataFlow = this.releaseMetadataFlow();
      if (releaseMetadataFlow === 'step-missing') {
        const reason =
          "Self-host release gate HALT: required 'release-disposition' step is missing from the configured flow.";
        await writeSelfHostHalt(this.projectRoot, reason, this.events);
        return { ok: false, reason };
      }
      // Release-disposition metadata is authoritative only for this
      // repository's explicitly configured flow. Other self-host callers
      // retain the established release-gate contract, whose metadata input is
      // optional, and therefore must not require a retained draft PR.
      const releaseMetadata =
        releaseMetadataFlow === 'active'
          ? await this.readShipDraftReleaseMetadata(branch)
          : { ok: true as const, value: undefined };
      if (!releaseMetadata.ok) return releaseMetadata;
      const verdict = await this.guardrails.releaseGate({
        projectRoot: this.projectRoot,
        harnessRoot: this.projectRoot,
        readText: (p) => this.readTextOrNull(p),
        changedFiles: () => this.selfBuildChangedFiles(),
        releaseMetadata: releaseMetadata.value,
        writeHalt: (projectRoot, reason) => writeSelfHostHalt(projectRoot, reason, this.events),
      });
      if (!verdict.ok) return verdict;
    }

    return { ok: true };
  }

  /** This repository-local mechanism is unavailable to consumer configurations. */
  private releaseMetadataFlow() {
    return resolveReleaseMetadataFlow({
      isSelfBuild: this.isSelfBuild(),
      releaseArtifactGateEnabled: resolveSelfHostConfig(this.config).releaseArtifactGate,
      steps: this.config.steps,
    });
  }

  /**
   * The retained SHIP draft PR's identity, resolved from DURABLE state.
   *
   * `shipDraftPrUrl` is assigned only by `openShipDraftPr`, which is advisory
   * (never throws) and latched to one attempt per run. A single transient
   * `git push` failure on a run whose PR is ALREADY open therefore leaves the
   * field unset for the rest of the run, and the fail-closed release gate then
   * halts a feature whose draft is sitting open on origin. The BRANCH survives
   * that failure, so ask GitHub which PR belongs to it.
   *
   * Deliberately narrow, so the gate stays fail-closed:
   *   - **OPEN only.** A CLOSED or MERGED PR is not a retained draft — finish
   *     must never flip or rewrite release metadata onto one — so those fall
   *     through and the caller still HALTs.
   *   - **head AND base pinned.** Matches only the current feature branch
   *     against the current base; an unrelated branch's PR can never satisfy
   *     it, and an unresolved base means no match rather than a looser lookup.
   *   - **Draft-ness NOT required.** `finish` flips this same PR
   *     ready-for-review, and a re-entered SHIP phase legitimately sees a ready
   *     PR. `findOrCreatePr` already treats any OPEN PR for the branch as that
   *     branch's PR; this agrees with it rather than opening a second one.
   *
   * Memoized into `shipDraftPrUrl` so every later consumer (region capture,
   * region restoration, and release-gate validation) shares one identity.
   */
  private async resolveRetainedShipDraftPrUrl(branch: string | undefined): Promise<string | undefined> {
    if (this.shipDraftPrUrl) return this.shipDraftPrUrl;

    const head = branch ?? this.worktreeBranch;
    if (!head || head === 'HEAD' || !this.baseBranch) return undefined;

    try {
      let prUrl = await this.findOpenRetainedShipDraftPrUrl(head, this.baseBranch);
      if (!prUrl && (await listExistingChildren(this.projectRoot)).length > 0) {
        const slug = this.featureSlug ?? this.featureDesc;
        const record =
          slug === undefined
            ? undefined
            : await activePublicationRecord(this.projectRoot, slug, { git: this.publicationRecordGit() });
        const retarget = record?.record.retarget;
        if (retarget?.phase === 'observed') {
          prUrl = await this.findOpenRetainedShipDraftPrUrl(head, retarget.to);
        }
      }
      if (!prUrl) return undefined;
      await this.makeRetainedShipPrPresentable(
        prUrl,
        { worktree_branch: head, feature_desc: this.featureDesc },
        undefined,
      );
      this.shipDraftPrUrl = prUrl;
      (this.log ?? console.warn)(
        `[ship-draft-pr] recovered retained draft PR identity for ${head} from origin: ${prUrl}`,
      );
      return prUrl;
    } catch (err) {
      (this.log ?? console.warn)(
        `[ship-draft-pr] branch lookup for ${head} could not resolve a retained draft PR: ${err}`,
      );
      return undefined;
    }
  }

  /** Adapts the injected production Git seam to ref-backed publication reads. */
  private publicationRecordGit(): RebaseGitRunner {
    return async (args, options) => {
      try {
        const result = await this.git(args, {
          cwd: this.projectRoot,
          ...(options?.credential === undefined ? {} : { credential: options.credential }),
          ...(options?.endpoint === undefined ? {} : { endpoint: options.endpoint }),
        });
        const observed = result as { stdout: string; exitCode?: unknown; stderr?: unknown };
        return {
          exitCode: typeof observed.exitCode === 'number' ? observed.exitCode : 0,
          stdout: observed.stdout,
          stderr: typeof observed.stderr === 'string' ? observed.stderr : '',
        };
      } catch (error) {
        return { exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) };
      }
    };
  }

  /** Match a retained draft only on one explicitly-authorized base branch. */
  private async findOpenRetainedShipDraftPrUrl(head: string, base: string): Promise<string | undefined> {
    const stdout = await runTrackerAmbientRead(this.runGh, this.projectRoot, 'ambient.pull-request.read', [
      'pr',
      'list',
      '--head',
      head,
      '--base',
      base,
      '--state',
      'open',
      '--json',
      'url,state',
      '--limit',
      '10',
    ]);
    const rows: unknown = JSON.parse(stdout);
    if (!Array.isArray(rows)) return undefined;
    return rows.find(
      (row): row is { url: string; state: string } =>
        typeof row === 'object' &&
        row !== null &&
        (row as { state?: unknown }).state === 'OPEN' &&
        typeof (row as { url?: unknown }).url === 'string' &&
        (row as { url: string }).url.length > 0,
    )?.url;
  }

  /**
   * Clear a retained halt PR before the first step consumes its branch. This
   * remains advisory: absent/unavailable GitHub identity never blocks work.
   */
  private async clearRetainedHaltStateForDispatch(state: ConductState): Promise<void> {
    if (this.resumeHaltStateClearAttempted) return;

    let prUrl = state.pr_url;
    if (!prUrl && state.worktree_branch && this.baseBranch) {
      try {
        prUrl = await this.resolveRetainedShipDraftPrUrl(state.worktree_branch);
      } catch (err) {
        (this.log ?? console.warn)(`[halt-pr-rehab] resume clear branch lookup failed: ${err}`);
      }
    }
    if (!prUrl) return;

    // `state.pr_url` is durable but not authoritative about a PR's current
    // lifecycle. Re-check immediately before a resume clear so a PR closed or
    // merged by a human can never receive a label/body mutation.
    try {
      const stdout = await runTrackerUrlRead(this.gh, this.projectRoot, 'pull-request', prUrl, [
        'pr',
        'view',
        prUrl,
        '--json',
        'state',
      ]);
      const prState = (JSON.parse(stdout) as { state?: unknown }).state;
      if (prState !== 'OPEN') {
        this.resumeHaltStateClearAttempted = true;
        return;
      }
    } catch (err) {
      (this.log ?? console.warn)(`[halt-pr-rehab] resume clear state validation failed for ${prUrl}: ${err}`);
      this.resumeHaltStateClearAttempted = true;
      return;
    }

    const publication = await this.resolveShipDraftPublicationDependencies({
      cwd: this.projectRoot,
      branch: state.worktree_branch,
      baseBranch: this.baseBranch,
      featureDesc: state.feature_desc,
      prUrl,
      git: this.git,
      gh: this.gh,
    });
    const outcome = await clearHaltStateForResume(
      this.gh,
      this.projectRoot,
      prUrl,
      this.log ?? console.warn,
      this.sleep,
      publication?.operations,
      { featureDesc: state.feature_desc, branch: state.worktree_branch },
    );
    // A partial clear leaves the marker visible to reconciliation. Do not
    // consume this run's retry until the cleanup has been verified, otherwise
    // the sweep can re-heal the label while later dispatches are suppressed.
    // Every settled outcome, including an unavailable GitHub read, is a
    // one-shot advisory attempt for this run.
    if (outcome !== 'partial') this.resumeHaltStateClearAttempted = true;
  }

  /** Read and parse the exact retained draft body through the injected GitHub seam. */
  private async readShipDraftReleaseMetadata(
    branch: string | undefined,
  ): Promise<{ ok: false; reason: string } | { ok: true; value: ReturnType<typeof parseReleaseDisposition> }> {
    const prUrl = await this.resolveRetainedShipDraftPrUrl(branch);
    if (!prUrl) {
      const reason =
        'Self-host release gate HALT: retained draft PR identity is unavailable — ' +
        `no OPEN pull request exists for ${branch ?? this.worktreeBranch ?? 'the feature branch'} ` +
        `into ${this.baseBranch ?? 'an unresolved base branch'}.`;
      await writeSelfHostHalt(this.projectRoot, reason, this.events);
      return { ok: false, reason };
    }

    let body: string;
    try {
      const stdout = await runTrackerUrlRead(this.runGh, this.projectRoot, 'pull-request', prUrl, [
        'pr',
        'view',
        prUrl,
        '--json',
        'body',
      ]);
      const value = JSON.parse(stdout) as { body?: unknown };
      if (typeof value.body !== 'string') throw new Error('PR body is absent');
      body = value.body;
    } catch (err) {
      const reason = `Self-host release gate HALT: GitHub is unreachable or the retained draft PR cannot be resolved (${String(err)}).`;
      await writeSelfHostHalt(this.projectRoot, reason, this.events);
      return { ok: false, reason };
    }

    try {
      return { ok: true, value: parseReleaseDisposition(body) };
    } catch (err) {
      const reason = `Self-host release gate HALT: retained draft PR has absent or malformed release disposition (${String(err)}).`;
      await writeSelfHostHalt(this.projectRoot, reason, this.events);
      return { ok: false, reason };
    }
  }

  /**
   * The self-build's changed files as `git diff --name-status <base>...HEAD`,
   * parsed for the migration-block classifier. Returns null (→ fail-closed:
   * require a migration block) when the base branch is unknown or git fails, so
   * an undeterminable change set never silently skips the gate.
   */
  private async selfBuildChangedFiles(): Promise<ChangedFile[] | null> {
    if (!this.baseBranch) return null;
    const git = makeGitRunner(this.projectRoot);
    const r = await git(['diff', '--name-status', `${this.baseBranch}...HEAD`]);
    if (r.exitCode !== 0) return null;
    return parseNameStatus(r.stdout);
  }

  /**
   * The single objective reuse check for both a live rebase and resume-time
   * completion of an interrupted rebase operation.  Recovery must not invent
   * a second authority for whether a tree-attesting gate can remain closed.
   */
  private async preVerifyRebaseGate(state: ConductState, step: StepName) {
    if (step === 'test_suite') {
      const inspection = await this.fullSuiteVerifier.inspect(this.fullSuiteVerifyOptions());
      if (inspection.status === 'PRESERVED_WITHIN_BUDGET') {
        await this.recordFullSuitePreservation(inspection);
      }
      return inspection.status === 'PRESERVED_WITHIN_BUDGET'
        ? { done: true, preservationBasis: 'test_suite_drift_budget' as const }
        : { done: inspection.status === 'CURRENT' };
    }
    if (step !== 'build') return { done: false };
    const ctx = await this.completionCtx(state);
    if (!ctx.planPath) {
      return { done: false, reason: 'no feature plan resolvable — evidence derivation not engaged; fail-closed' };
    }
    // The unverified Done-when nudge is a once-per-lap prompt to a BUILD
    // dispatch, not completion evidence. Post-rebase, the question is only
    // whether the recorded BUILD's evidence survives; the re-opened
    // build_review owns the Done-when checks.
    return checkStepCompletion(this.projectRoot, 'build', { ...ctx, unverifiedDoneWhenNudgeSpent: true });
  }

  async run(): Promise<OperatorParkedTermination | PreemptedTermination | undefined> {
    this.shutdownRequested = false;
    await this.transcriptRetention.ready();
    // #788 regression guard: the phase-active marker creates `.pipeline/`
    // via `mkdirSync` as a side effect ahead of any real init (worktree-
    // prepare provisioning session-hooks/, task-status.json, etc). Recorded
    // once, before the loop touches anything, so the marker's own cleanup
    // (below) can tell "I created this directory, remove it again once
    // empty" from "this project already had a real `.pipeline/` — leave it
    // alone".
    const pipelineDirPreexisted = existsSync(join(this.projectRoot, '.pipeline'));
    const cleanupEmptyPipelineDirIfNotPreexisting = () => {
      if (pipelineDirPreexisted) return;
      const pipelineDir = join(this.projectRoot, '.pipeline');
      try {
        if (existsSync(pipelineDir) && readdirSync(pipelineDir).length === 0) {
          rmdirSync(pipelineDir);
        }
      } catch {
        // Best-effort cleanup only.
      }
    };

    const stateResult = await readState(this.stateFilePath);
    let state: ConductState = stateResult.ok ? stateResult.value : {};
    this.haltState = state;
    this.persistedStateSnapshot = { ...state };

    // Stamp this conductor invocation. SHIP-phase completion predicates
    // compare artifact mtimes against this timestamp so a stale file left
    // over from a prior session can't satisfy a gate. Old state files
    // without this field are tolerated — predicates fail open when it's
    // missing.
    const isFreshFeatureSession = await this.initializeRunState(state);

    // Sweep stale per-session markers from prior invocations. A marker left
    // here from a previous run can't legitimately satisfy this run's gate
    // — the finish skill writes it freshly on every successful run. The
    // halt marker (.pipeline/halt-user-input-required) is intentionally
    // NOT swept: a marker that survives across sessions is a real signal
    // (the prior session left it; this session needs to address it on the
    // next build attempt).
    await unlinkFile(join(this.projectRoot, '.pipeline/finish-choice')).catch(() => {
      // Marker absent — nothing to clean.
    });

    // Resolved, config-derived step list (built-ins + custom steps inserted via
    // `after`). The loop, selector, and index math all key off THIS list so
    // YAML custom steps run and participate in the gate loop. indexOf is the
    // registry-relative index (getStepIndex's static map can't see customs).
    const steps = buildStepRegistry(this.config);
    const indexOf = (name: StepName): number => steps.findIndex((s) => s.name === name);

    // Determine starting index
    let startIndex = 0;
    let pendingRepairBuildResume = false;
    if (this.fromStep) {
      startIndex = indexOf(this.fromStep);
    } else if (this.resume) {
      // A stacked resume must repair durable closure state before either the
      // cursor or the rebase-operation fence interprets it.  A journal owns
      // any in-progress record it wrote, so classifying it first would turn a
      // recoverable restack into an unrelated rebase HALT.
      const resumeSlug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
      let routedLeafBuildResume = false;
      let resumedAtWholeFeature = false;
      let routedHostEntryStep: RegionGate | undefined;
      if (resumeSlug) {
        // Preflight owns durable routing reconciliation, including draining a
        // sole leaf-return close whose marker was deliberately removed.  It
        // must run before receipt recovery: the pre-close cursor can no
        // longer describe the settled leaf state.
        const preflight = await this.stackPreflight({
          worktree: this.projectRoot,
          slug: resumeSlug,
          events: this.events,
          resolver: this.stepRunner.resolveRebaseConflict
            ? (ctx) => this.stepRunner.resolveRebaseConflict!(ctx)
            : undefined,
          resolverCap: resolveRebaseResolutionAttempts(this.config),
          prepareResume: async () => {
            if (await haltMarkerExists(this.projectRoot)) return;
            try {
              await supersedeHaltRecord(this.projectRoot, resumeSlug, 'stack-preflight');
            } catch {
              // The existing resume path remains the authority for a
              // best-effort record supersession failure; never classify a
              // journal while trying to report that secondary failure.
            }
          },
        });
        if (preflight.kind === 'halted' || preflight.kind === 'unavailable') return;
        // The preflight may have re-pended feature or region gates through a
        // separate writer. Refresh only clean fields before the resume path
        // computes its next transition or enters a child region.
        await this.adoptDurableState(state);
        // A closed routed round alone is ordinary history. Only returnToLeaf
        // leaves a durable leaf-return receipt whose root state is authoritative.
        // Other stacked resumes must still enter their active child's overlay.
        const routingEnabled = this.config.stacked_prs?.route_whole_feature_fixes === true;
        const hasChildren = routingEnabled && (await hasDurableChildState(this.projectRoot, resumeSlug));
        const roundIsOpen = hasChildren ? await routedRoundOpen(this.projectRoot, resumeSlug) : false;
        if (hasChildren && !roundIsOpen && (await this.hasSettledRoutedLeafReturn(resumeSlug))) {
          // An unlanded closed-child repair is not a settled leaf merely
          // because an earlier round returned there. Leave it for the normal
          // region-entry refusal, which is the authority for this BUILD work.
          const cursor = await this.resolveActiveChild(this.projectRoot, resumeSlug);
          if (isUnroutedRepairPending(cursor)) {
            // `activateChildRegionStateForResume` below renders the existing
            // refusal after stack preflight has had first claim on recovery.
          } else {
            // Resume derives its entry index before the ordinary loop can bind
            // a child. Bind the same settled-leaf transition as the live exit
            // and markerless reconciliation before the ordinary resume
            // selection, so its verdict and tree-attestation clamps choose
            // the dispatch rather than a saved handoff index.
            const handoff = await this.prepareSettledLeafHandoff(state, resumeSlug, indexOf);
            if (handoff === 'halt') return;
            resumedAtWholeFeature = true;
          }
        }
        // Receipt recovery is meaningful only for a routed stack.  Resolve
        // its cursor after preflight has settled any recorded round so a
        // leaf-return close resumes as ordinary whole-feature validation.
        if (hasChildren && roundIsOpen) {
          try {
            const receiptCursor = await this.resolveActiveChild(this.projectRoot, resumeSlug);
            const routing = { cursor: receiptCursor, config: this.config };
            if (routingEligible(receiptCursor, this.config)) {
              const rebuilt = await rebuildLedgerFromReceipts(this.projectRoot, resumeSlug, routing);
              if (rebuilt.kind === 'unreadable') throw new Error('route receipts are unreadable');
              await reconcileReceiptLedger(this.projectRoot, resumeSlug, routing);
            }
          } catch {
            await this.writeHaltMarker(
              'routed receipt ledger recovery is unavailable; inspect route records before resuming\n',
              'needs-human',
            );
            return;
          }
        }
        if (preflight.kind === 'navigate-leaf-to-build' || preflight.kind === 'navigate-host') {
          // Admission wrote the route and marker before its normal leaf
          // rewind.  A crash in that gap is recovered by rewinding the leaf's
          // own region state; the next BUILD entry adopts the marker-selected
          // host.  Do not re-admit: the record/marker transaction is already
          // the durable authority for this round.
          const cursor = await this.resolveActiveChild(this.projectRoot, resumeSlug);
          if (cursor.kind === 'active' || cursor.kind === 'repair-pending') {
            await this.activateChildRegionState(state, cursor.position, cursor.isLeaf);
            routedHostEntryStep = preflight.kind === 'navigate-leaf-to-build' ? preflight.entryStep : undefined;
            // Operator admission already restaged its recorded region gates.
            // A generic navigate-back here would incorrectly re-pend build
            // for a landing, whose build is deliberately left complete.
            if (routedHostEntryStep === undefined && getStepStatus(state, 'build') !== 'pending') {
              await this.navigateStateBack(state, 'build', steps);
            }
            routedLeafBuildResume = true;
          }
        }
      }
      if (!routedLeafBuildResume && !resumedAtWholeFeature && !(await this.activateChildRegionStateForResume(state)))
        return;
      // A restarted process has no `lastRebaseOutcome`, so the durable
      // operation descriptor is the only authority that can prevent it from
      // selecting finish across an interrupted/inconsistent rebase write.
      let rebaseClassification = await classifyRebaseOperation(this.projectRoot);
      if (rebaseClassification.kind === 'applying') {
        // Resume may begin directly at the rebase fence, before the loop has
        // reached a region step. Re-adopt the cursor-selected child so the
        // interrupted operation reads and mutates that child's state/verdicts.
        const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
        if (slug) {
          const cursor = await this.resolveActiveChild(this.projectRoot, slug);
          if (isUnroutedRepairPending(cursor)) {
            await this.haltChildRegionRefusal(await this.renderChildCursorRefusal(cursor));
            return;
          }
          const execution = resolveExecutionChild(cursor, slug);
          if (
            execution.source === 'cursor' ||
            execution.source === 'routed-host' ||
            execution.source === 'revalidating'
          ) {
            await this.activateChildRegionState(state, execution.target.child, execution.target.isLeaf);
          } else if (cursor.kind !== 'no-child') {
            await this.haltChildRegionRefusal(
              await this.renderChildCursorRefusal(
                cursor as Exclude<ActiveChildResolution, { kind: 'active' | 'no-child' }>,
              ),
            );
            return;
          }
        }
        const rebaseIndex = indexOf('rebase');
        const completion = await completeInterruptedRebaseOperation({
          projectRoot: this.projectRoot,
          stateFilePath:
            this.activeRegionChild === undefined
              ? this.stateFilePath
              : pipelinePathFor(this.projectRoot, 'conduct-state.json', this.activeRegionChild),
          stateStore: this.stateStore,
          operation: rebaseClassification.operation,
          downstreamSteps: steps.slice(rebaseIndex + 1).map((step) => step.name),
          preVerify: (step) => this.preVerifyRebaseGate(state, step),
          child: this.activeRegionChild,
        });
        if (completion.stateResult === 'refused') {
          await this.writeHaltMarker(
            'rebase continuation state transition was refused; inspect concurrent state updates before resuming\n',
            'needs-human',
          );
          return;
        }
        for (const gate of completion.invalidated) {
          if (state[gate] !== 'skipped') state[gate] = 'pending';
        }
        this.recordPersistedFields(
          completion.invalidated.map(
            (gate) =>
              ({
                field: gate,
                expected: undefined,
                intent: 'complete interrupted rebase operation',
                next: 'pending' as const,
              }) as StateMutation<ConductState>,
          ),
        );
        rebaseClassification = await classifyRebaseOperation(this.projectRoot);
      }
      if (rebaseClassification.kind === 'integrity-fault') {
        const rebaseBlocker =
          rebaseClassification.reason === 'malformed-record'
            ? 'rebase transition record is malformed or inconsistent; reconcile it before publication'
            : rebaseClassification.reason === 'missing-authority'
              ? `rebase transition preserved ${rebaseClassification.gate} without its replay-bound authority; re-run the ${rebaseClassification.gate} gate or reconcile the persisted rebase operation before resuming`
              : `rebase transition still has an outstanding ${rebaseClassification.gate} repair or re-verification; re-run the ${rebaseClassification.gate} gate or reconcile the persisted rebase operation before resuming`;
        const decisionNote = await renderRebaseFenceDecisionNote(this.projectRoot);
        await this.writeHaltMarker(
          `${rebaseBlocker}${decisionNote === '' ? '' : `\n${decisionNote}`}\n`,
          'needs-human',
        );
        return;
      }
      startIndex = this.findResumeIndex(state, steps);
      // A cap halt at the BUILD boundary leaves its admitted repair durable
      // but unbuilt.  Later validation members can still be marked done, so
      // state-only resume may otherwise start after BUILD and the verdict
      // clamp would replay the halted audit before its repair gets a chance to
      // run.  A pending receipt is the durable authority for this one
      // exception: re-enter BUILD until settlement either dispatches it or
      // writes the next cap halt.  The boundary itself still fail-closes a
      // malformed record before any provider dispatch.
      try {
        const ledger = await readKickbackLedger(this.projectRoot);
        const buildIndex = indexOf('build');
        if (
          !isUnreadableKickbackLedger(ledger) &&
          ledger.pendingRepair !== undefined &&
          getStepStatus(state, 'build') !== 'done' &&
          buildIndex >= 0
        ) {
          startIndex = buildIndex;
          pendingRepairBuildResume = true;
        }
      } catch {
        // The ordinary resume route retains ownership when the ledger cannot
        // be read at all; BUILD's boundary owns the fail-closed settlement.
      }
      const stateDerivedIndex = startIndex;

      // Clamp startIndex backward to honor on-disk gate verdicts.
      // Read verdicts and derive gate topology to find the earliest unsatisfied gate.
      let resumeClamp: { verdicts: Awaited<ReturnType<typeof readAllVerdicts>>; earliestGateIdx: number } | undefined;
      try {
        const verdicts = await this.readGateVerdictOverlay();
        const topo = deriveGateTopology(steps);
        const earliestGateIdx = earliestUnsatisfiedGateIndex({
          steps,
          state,
          verdicts,
          regionStart: topo.regionStart,
        });
        resumeClamp = { verdicts, earliestGateIdx };
      } catch (err) {
        // Verdict reading errors (missing file, parse failures) are non-fatal.
        // Fall through to the candidate startIndex derived from state alone.
      }

      // A satisfied gate verdict is not sufficient to skip a tree-attesting
      // gate on resume: its completion predicate is the authority for the
      // current tree. Re-check only verdict-satisfied gates before the
      // candidate entry so a stale proof cannot let resume begin downstream.
      // Do not inspect a terminal no-op resume; there is no downstream entry
      // to protect in that case.
      if (resumeClamp && this.verifyArtifacts && startIndex < steps.length) {
        for (let i = 0; i < startIndex; i++) {
          const step = steps[i];
          if (
            state[step.name] !== 'done' ||
            !step.treeAttestingCompletion ||
            resumeClamp.verdicts[step.name]?.satisfied !== true
          )
            continue;

          try {
            const completion = await checkStepCompletion(this.projectRoot, step.name, await this.completionCtx(state));
            if (!completion.done) {
              startIndex = i;
              break;
            }
          } catch {
            // An indeterminate tree-attesting predicate must be refreshed,
            // rather than allowing a downstream gate to consume stale proof.
            startIndex = i;
            break;
          }
        }
      }

      // Reconcile every resume candidate against the loop's own state-only
      // entry gate. Verdicts may move the candidate backward first, but a
      // missing or unreadable verdict directory must not leave a refused
      // state-derived entry to return markerlessly from the loop.
      const candidate =
        !pendingRepairBuildResume &&
        resumeClamp &&
        resumeClamp.earliestGateIdx >= 0 &&
        resumeClamp.earliestGateIdx < startIndex
          ? resumeClamp.earliestGateIdx
          : startIndex;
      const resolvedIndex = resolveRunnableResumeEntry(steps, state, candidate);
      const resolvedStep = steps[resolvedIndex];
      if (resolvedStep && resolvedIndex !== stateDerivedIndex) {
        const verdicts = resumeClamp?.verdicts ?? {};
        const disposition = await this.resolveDecideEntryDisposition({
          target: resolvedStep.name,
          steps,
          daemon: this.daemon,
          tier: state.complexity_tier,
          hasContract: hasCompletionContract(resolvedStep.name, this.config),
          artifactPresent: gateSatisfied(resolvedStep.name, state, verdicts) !== false,
          satisfied: gateSatisfied(resolvedStep.name, state, verdicts),
          grant: null,
          sourceGate: 'resume-clamp',
          evidence: verdicts[resolvedStep.name]?.reason,
        });
        if (disposition.kind === 'halt') {
          await this.writeHaltMarker(renderDecideEntryHalt(disposition.halt) + '\n', 'needs-human');
          return;
        }
      }
      startIndex = resolvedIndex;
      // An operator round has already selected and restaged the host region
      // durably.  Its admission record, not the leaf's old resume state,
      // decides the first region gate after a restart.
      if (routedHostEntryStep !== undefined) startIndex = indexOf(routedHostEntryStep);
    }

    // Do this before any per-worktree reset or sidecar load. Those helpers
    // create `.pipeline/` as part of their normal write path, which would
    // turn an absent worktree into a stub before the dispatch preflight gets
    // a chance to refuse it.
    const initialStep = steps[startIndex]?.name ?? this.fromStep ?? 'explore';
    const missingWorktree = await this.missingWorktreeResult(initialStep);
    if (missingWorktree?.worktreeMissing) {
      await this.emitLoopHalt(
        missingWorktree.output ?? `Cannot dispatch '${initialStep}': the feature worktree no longer exists.`,
      );
      return;
    }

    // Task 8 (build-review-grades-plan-vs-diff-against-a-stale-o): a fresh
    // feature-session must not inherit a prior session's stale-mirage regrade
    // count — a reused worktree whose `.pipeline/build-review-regrade.json`
    // survives from a previous feature would otherwise start this session
    // already at (or over) the once-per-session bound and HALT on its first
    // real detection. Best-effort: never block session start on this reset.
    if (isFreshFeatureSession) {
      await resetRegradeCounter(this.projectRoot).catch(() => {
        // Missing/unwritable counter file — nothing to reset.
      });
      await clearKickbackLedger(this.projectRoot).catch(() => {
        // Missing/unwritable ledger file — nothing to clear.
      });
    }

    // Load task evidence sidecar for durable no-evidence counter (Task 12).
    // The counter is a durable telemetry record of consecutive gate misses
    // with no task progress and persists across engine restarts. It no
    // longer feeds any auto-park trigger (that trigger was removed by #773).
    this.taskEvidence = await createTaskEvidence(this.projectRoot);

    // Task 27: pending per-member completions for a builtin validation
    // group's fan-out that is CURRENTLY in flight (set while
    // `runWithConcurrency` is awaited below, cleared immediately once its
    // outcomes are in hand — before any halt/allGreen/kickback branching
    // runs). A SIGINT/SIGTERM/SIGHUP landing while siblings are still
    // dispatching merges these into `state` so the persisted snapshot
    // carries 'done' for whichever members had already settled — WITHOUT
    // ever leaking into the ordinary post-join paths (Task 18/20/21's "no
    // partial join on a HALT/failed round" invariant), since those paths
    // run only after this is cleared and never consult it themselves.
    let inFlightGroupCompletions: Record<string, StepStatus> | undefined;
    let signalExitRequested = false;

    // Save state on SIGINT/SIGTERM/SIGHUP before exit
    // Exit codes follow Unix convention: 128 + signal number
    const signalHandlerBase = async (signal: NodeJS.Signals) => {
      signalExitRequested = true;
      await this.closeOpenExecutions();
      await this.persistSignalCompletionsBestEffort(state, signal, inFlightGroupCompletions);
      const exitCodes: Record<string, number> = {
        SIGINT: 130, // 128 + 2
        SIGTERM: 143, // 128 + 15
        SIGHUP: 129, // 128 + 1
      };
      this.exitProcess(exitCodes[signal] ?? 1);
    };
    const sigintHandler = () => signalHandlerBase('SIGINT');
    const sighupHandler = () => signalHandlerBase('SIGHUP');
    process.on('SIGINT', sigintHandler);
    // The daemon owns process SIGHUP so it can flush its shared OTel spool
    // and release its lease before re-raising. Daemon-mode conductors still
    // persist their state: the daemon handler awaits this hook first.
    const releaseSighupPersistence = this.daemon
      ? registerSighupPersistence(async () => {
          signalExitRequested = true;
          await this.closeOpenExecutions();
          await this.persistSignalCompletionsBestEffort(state, 'SIGHUP', inFlightGroupCompletions);
        })
      : undefined;
    if (!this.daemon) process.on('SIGHUP', sighupHandler);
    // SIGTERM is owned by the interactive-scoped `sigterm` handler below
    // (Task 22: daemon mode delegates SIGTERM to the daemon-level handler);
    // signalHandlerBase keeps its SIGTERM row for the exit-code convention.

    // Mutable reference for the current rate-limit wait AbortController, used by
    // SIGTERM handler to abort in-flight wait when signal is received.
    let currentWaitController: AbortController | undefined;

    // Save state on SIGTERM before exit and abort in-flight wait if active
    // Task 22: Scope per-conductor SIGTERM handler to interactive mode only.
    // In daemon mode, the process-level handler (installed in daemon-cli.ts)
    // handles SIGTERM for N concurrent conductors; in interactive mode, each
    // conductor installs its own handler.
    const sigterm = async () => {
      signalExitRequested = true;
      // Abort any in-flight rate-limit wait
      if (currentWaitController) {
        currentWaitController.abort();
      }
      await this.closeOpenExecutions();
      await this.persistSignalCompletionsBestEffort(state, 'SIGTERM', inFlightGroupCompletions);
      this.exitProcess(1);
    };
    if (!this.daemon) {
      process.on('SIGTERM', sigterm);
    }

    // Per-step counter for how many times the user has picked `retry` from the
    // recovery menu in this session. Once it hits MAX_RECOVERY_RETRIES, the
    // UI is told retry is exhausted so the step can't spin forever.
    const recoveryRetries = new Map<StepName, number>();

    // Task 6 (build-review-grades-plan-vs-diff-against-a-stale-o): the
    // merge-base a build_review dispatch actually graded against (set from
    // `result.baseFreshness` right after the step runs, read back much
    // further down in the gate-driven tail's build_review-FAIL branch, which
    // no longer has `result` in scope). `undefined` whenever the most recent
    // build_review dispatch never assembled inputs (e.g. plan resolution
    // failed before `assembleBuildReviewInputs` ran).
    let lastBuildReviewMergeBase: string | undefined;
    // Per-gate count of consecutive selector re-selects without satisfaction,
    // for the stuck-gate HALT guard (see advanceTail).
    const stuckGate = new Map<StepName, number>();
    // Daemon-only: how many times a blocking prd-audit (impl-gap only) has
    // routed back to BUILD to self-heal. Bounded like MAX_KICKBACKS_PER_GATE so
    // an impl-gap the daemon can't actually close eventually halts for a human.
    let prdAuditSelfHeals = 0;
    // The current attempt id is cleared immediately after completion checks;
    // retain the last prd_audit dispatch identity for routing that follows the
    // step loop so stale report text never drives a later fallback route.
    let lastPrdAuditRunId: string | undefined;
    // Daemon-only: how many times the /remediate planner has routed a blocking
    // prd-audit back to a target step. Bounded like prdAuditSelfHeals so a gap the
    // planner can't actually close still halts for a human.
    let remediationRounds = 0;
    // PRD-audit is deliberately not coupled to the generic remediation
    // counter. Its tier-aware remediation allowance is the sole allowance
    // for a criterion-bound repair; other gates retain MAX_KICKBACKS_PER_GATE.
    const prdAuditRemediationLapCap = (): number =>
      remediationLapCapForGate('prd_audit', this.config, MAX_KICKBACKS_PER_GATE, state.complexity_tier);
    // Refusal rework is admitted before /remediate runs.  Unlike the old
    // process-local round counter this reads the durable gate and growth
    // records, so a daemon restart cannot buy another lap and an operator
    // raise remains effective.
    const refusalReworkAllowanceBlocker = async (): Promise<RefusalReworkAllowanceBlocker | undefined> => {
      try {
        const ledger = await readKickbackLedger(this.projectRoot);
        if (
          isUnreadableKickbackLedger(ledger) ||
          isUnreadableKickbackGate(ledger, 'prd_audit') ||
          isUnreadableKickbackGrowth(ledger)
        )
          return { kind: 'unreadable' };
        const entry = ledger.gates.prd_audit;
        const fallbackLapCap = prdAuditRemediationLapCap();
        const lapCap = entry?.effectiveLapCap ?? fallbackLapCap;
        if ((entry?.laps ?? 0) >= lapCap) {
          return { kind: 'exhausted', allowance: 'laps', consumed: entry?.laps ?? 0, limit: lapCap, fallbackLapCap };
        }
        const {
          growth,
          cap: growthCap,
          capSource,
          authoredSource,
        } = await readPlanGrowthBudget(this.projectRoot, this.config, { persist: true });
        if (growth.remaining > 0) return undefined;
        return {
          kind: 'exhausted',
          allowance: 'growth',
          consumed: growth.added,
          limit: growthCap,
          fallbackLapCap,
          growth: { ...growth, cap: growthCap, capSource, authoredSource },
        };
      } catch {
        return { kind: 'unreadable' };
      }
    };
    const refusalReworkAllowanceAvailable = async (): Promise<boolean> =>
      (await refusalReworkAllowanceBlocker()) === undefined;
    // Daemon-only (#367): how many times a manual_test FAIL has routed back to
    // BUILD. Bounded like prdAuditSelfHeals so a bug BUILD can't actually fix
    // eventually halts for a human instead of ping-ponging.
    let manualTestSelfHeals = 0;
    // Route receipts are the authority after a disposable worktree loss.  Do
    // this once before any FAIL is handled so the flat N=1 path remains
    // untouched while routed resumes retain their exhausted counter.
    {
      const receiptSlug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
      if (
        receiptSlug &&
        this.config.stacked_prs?.route_whole_feature_fixes === true &&
        (await hasDurableChildState(this.projectRoot, receiptSlug))
      ) {
        try {
          const receiptCursor = await this.resolveActiveChild(this.projectRoot, receiptSlug);
          if (routingEligible(receiptCursor, this.config)) {
            const recovered = await tasklessAdmissionCapacity({
              projectRoot: this.projectRoot,
              slug: receiptSlug,
              gate: 'manual_test',
              routing: { cursor: receiptCursor, config: this.config },
            });
            if (recovered.kind === 'available' || recovered.kind === 'exhausted') manualTestSelfHeals = recovered.count;
          }
        } catch {
          // The resume ledger reconstruction below owns malformed receipt
          // halts.  Do not make an N=1 or non-routed execution depend on it.
        }
      }
    }
    // How many times a PUBLICATION defect at the finish gate (the recorded PR's
    // own body/title/draft state) has re-dispatched `finish` for a body
    // rewrite. Capped at one: the finish gate's own durable one-shot record
    // (`.pipeline/pr-body-regen-attempt.json`) makes the second pass apply the
    // deterministic body floor, so exactly one re-dispatch is what convergence
    // needs. See PUBLICATION_REDISPATCH_BUDGET.
    let publicationRedispatches = 0;
    // Retry hints queued for a step that will be (re)entered via a kickback.
    // A prd_audit impl-gap routes back to BUILD and MUST tell the BUILD agent
    // which FRs to close — otherwise BUILD was dispatched with no context, saw a
    // complete task list, and changed nothing (a no-op self-heal loop). Consumed
    // (and cleared) when that step's dispatch begins, so it only seeds the first
    // attempt; later attempts use the step's own failure/gate-miss hint.
    const pendingRetryHints = new Map<StepName, string>();
    // Recovery is deliberately sourced from the admitted obligation rather
    // than the in-memory remediation route. A new Conductor instance has no
    // pending route object, but an admitted, still-open repair remains work
    // and retains the pre-re-stage convergence boundary.
    try {
      const repairs = createRepairObligationStore(
        this.projectRoot,
        join(this.projectRoot, '.pipeline', 'engine-state.json'),
      );
      const restored = await repairs.read();
      // Obligations are plan-scoped. A superseded plan's open obligation must
      // not seed baselines or hints once another plan is active (AB-2).
      // The identity comes from the shared binding, not `activePlanPath`
      // alone: a daemon-dispatched feature never runs the plan step that
      // records that field, so keying on it dropped every admitted obligation
      // on restart (#1831, #2261).
      const planBinding = await resolveRepairPlanBinding(this.projectRoot);
      const activePlanIdentity = planBinding.kind === 'bound' ? planBinding.identity : null;
      if (restored.ok && activePlanIdentity !== null) {
        const ledger = await readKickbackLedger(this.projectRoot);
        const buildHints: string[] = [];
        for (const obligation of Object.values(restored.value.records).sort((a, b) => a.id.localeCompare(b.id))) {
          if (obligation.planIdentity !== activePlanIdentity) continue;
          const isCurrent = obligation.taskIds.some(
            (taskId) => restored.value.currentByPlan[obligation.planIdentity]?.[taskId] === obligation.id,
          );
          const hasOpenTask = Object.values(obligation.tasks).some((task) => task.status === 'open');
          if (!hasOpenTask || obligation.settlement !== 'settled') continue;

          // Gate baseline bookkeeping remains current-obligation-only. It is
          // distinct from BUILD context, where every still-open obligation is
          // authoritative after a restart.
          if (isCurrent) {
            const receiptGates = ledger.settlementReceipts?.[obligation.id]?.gates ?? [];
            for (const gate of receiptGates) {
              if (steps.some((step) => step.name === gate)) {
                this.pendingNoOpBaselines.set(gate as StepName, {
                  treeHash: obligation.baseline.tree || null,
                  resolvedCount: obligation.baseline.resolvedCount ?? 0,
                });
              }
            }
          }
          // The build step is the only target of an existing-task repair.
          // Preserve every actionable finding rather than choosing a
          // first-wins subset after a process restart.
          buildHints.push(
            `Resume admitted repair ${obligation.id}: ${obligation.source.findingId}. ` +
              `${obligation.source.instruction}`,
          );
        }
        if (buildHints.length > 0) {
          pendingRetryHints.set('build', buildHints.join('\n'));
        }
      }
    } catch {
      // The task-progress/task-seed paths own malformed repair-state refusal.
      // Recovery must not downgrade their typed failure into a synthetic route.
    }
    // The FINISH fence has just recomputed and rejected these validators' own
    // evidence. Keep that evidence through the redirected retry so the
    // validator can inspect or replace it; the ordinary stale sweep still
    // applies to every other re-entry.
    const finishFenceEvidenceTargets = new Set<StepName>();

    // D2 (adr-2026-07-13-kickback-build-no-op-escalation): context captured
    // immediately before a kickback routes back to BUILD, keyed by the
    // source gate that initiated the kickback. Consulted the next time that
    // same gate fails again — if the intervening build produced zero net
    // progress (no tree movement, no resolved-task movement) AND the gate's
    // verdict is unchanged, the loop HALTs instead of re-kicking toward
    // MAX_KICKBACKS_PER_GATE. Cleared once consulted (or once the gate
    // clears) so a later, unrelated kickback starts with a fresh baseline.
    // Both the budget and this single-use baseline live in the durable ledger,
    // so daemon re-dispatch cannot reset either loop guard.
    const kickbackEscalationIsEnabled = kickbackEscalationEnabled(this.config);
    const cumulativeKickbackBoundEnabled = this.config.cumulative_kickback_bound?.enabled ?? true;
    // Bound for the stale-lap FAIL discard below (#1740 follow-up): the
    // discard re-lands on build_review so the grader writes a current-lap
    // verdict. A SECOND stale-lap FAIL in the same run means the grader is
    // itself stamping a prior lap — re-landing again would loop forever, so
    // that halts instead. In-memory is enough: a daemon re-dispatch re-runs
    // the grader anyway, which is exactly the recovery the discard wants.
    let staleLapDiscards = 0;

    const pendingBuildKickbackGate = async (): Promise<string | null> => {
      const ledger = await readKickbackLedger(this.projectRoot, this.activeRegionChild);
      const pending = Object.entries(ledger.gates)
        .filter(([, entry]) => !entry.priorVerdict)
        .map(([gate]) => gate);
      return pending.length === 1 ? pending[0]! : null;
    };

    const consumeKickbackBudget = async (gate: StepName, reason: string) => {
      const [treeHash, resolvedCount] = await Promise.all([
        currentTreeHash(this.projectRoot),
        countResolvedTasks(this.projectRoot, this.activeRegionChild),
      ]);
      return bumpKickbackGateInLedger(
        this.projectRoot,
        gate,
        {
          treeHash,
          resolvedCount,
          reason,
        },
        this.activeRegionChild,
      );
    };

    /** A routed host receives exactly one cumulative build-review overage per round. */
    const consumeCurrentRoutedRepairCredit = async (): Promise<boolean> => {
      const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
      if (!slug || this.activeRegionChild === undefined) return false;
      const cursor = await this.resolveActiveChild(this.projectRoot, slug);
      const routed = 'routedRepair' in cursor ? cursor.routedRepair : undefined;
      if (!routed || routed.child !== this.activeRegionChild) return false;
      return consumeRoutedRepairCredit({
        projectRoot: this.projectRoot,
        child: routed.child,
        roundId: routed.roundId,
      });
    };

    /**
     * Records the pre-kickback baseline for `sourceGate` right before a
     * navigateBack(..., 'build', ...) is committed, so the next time
     * `sourceGate` fails again we can tell whether the intervening build
     * cycle made any real progress.
     */
    const captureKickbackToBuildContext = async (sourceGate: StepName): Promise<void> => {
      const baseline = this.pendingNoOpBaselines.get(sourceGate);
      const [treeBefore, resolvedBefore] = baseline
        ? [baseline.treeHash, baseline.resolvedCount]
        : await Promise.all([
            currentTreeHash(this.projectRoot),
            countResolvedTasks(this.projectRoot, this.activeRegionChild),
          ]);
      await updateKickbackLedger(
        this.projectRoot,
        (ledger) => {
          const existing = ledger.gates[sourceGate];
          return {
            ledger: {
              ...ledger,
              gates: {
                ...ledger.gates,
                [sourceGate]: {
                  ...existing,
                  count: existing?.count ?? 0,
                  cumulative: existing?.cumulative ?? 0,
                  treeHash: treeBefore,
                  lastReason: existing?.lastReason ?? '',
                  priorVerdict: false, // active D2 baseline: kickback began on a failing gate
                  resolvedBefore,
                },
              },
            },
            result: undefined,
          };
        },
        sourceGate,
        this.activeRegionChild,
      );
      // This producer/consumer hand-off is only for the immediately following
      // existing-task BUILD rewind; every other capture samples afresh. Each
      // participating gate consumes its own entry, so the other gates on a
      // mixed route still find the same pre-re-stage snapshot.
      this.pendingNoOpBaselines.delete(sourceGate);
    };

    /**
     * Checks whether `sourceGate` re-failing right now is a no-op re-entry
     * from a prior kickback-to-build cycle. Returns a halt result (with
     * reason) when D2's guard should fire, else `{ halt: false }`. Clears
     * the captured context either way — it is single-use per kickback.
     */
    const checkKickbackToBuildEscalation = async (
      sourceGate: StepName,
    ): Promise<ShouldEscalateKickbackResult & { kickbackOutcome?: string }> => {
      // Consume the baseline before checking it, in the SAME lease transaction
      // that read it. A later, unrelated failure must not reuse this one even
      // if the current check throws or halts.
      const ctx = await updateKickbackLedger(
        this.projectRoot,
        (ledger) => {
          const entry = ledger.gates[sourceGate];
          if (!entry || entry.priorVerdict) return { result: undefined };
          return {
            ledger: {
              ...ledger,
              gates: { ...ledger.gates, [sourceGate]: { ...entry, priorVerdict: true } },
            },
            result: entry,
          };
        },
        sourceGate,
        this.activeRegionChild,
      );
      if (!ctx) return { halt: false };
      const [treeAfter, resolvedAfter] = await Promise.all([
        currentTreeHash(this.projectRoot),
        countResolvedTasks(this.projectRoot, this.activeRegionChild),
      ]);
      const progress = classifyBuildProgress({
        treeBefore: ctx.treeHash,
        treeAfter,
        resolvedBefore: ctx.resolvedBefore,
        resolvedAfter,
      });
      // The gate is failing again right now (that's why this is being
      // consulted), so nextVerdict is always false/unsatisfied here.
      const result = shouldEscalateKickback({
        progress,
        priorVerdict: ctx.priorVerdict,
        nextVerdict: false,
        enabled: kickbackEscalationIsEnabled,
      });
      // #647 D3: when the intervening build DID make progress (so D2 never
      // fires), surface that classification for the audit trail's next
      // 'kickback' event — the tree range + resolved-count delta is the
      // evidence that this cycle was productive, not a no-op.
      if (progress === 'did-work') {
        const before = ctx.treeHash ? ctx.treeHash.slice(0, 7) : 'unknown';
        const after = treeAfter ? treeAfter.slice(0, 7) : 'unknown';
        const resolvedDelta = resolvedAfter - ctx.resolvedBefore;
        return {
          ...result,
          kickbackOutcome: `did-work (trees ${before}..${after} / resolved +${resolvedDelta})`,
        };
      }
      return result;
    };

    /**
     * Task 20 (adr-2026-07-10-validation-group-join.md): the SAME
     * deterministic manual_test → build kickback classification the
     * pre-parallel serial walk used (#367), now shared by both the serial
     * gate-driven tail AND the validation-group join's non-green path.
     * Extracted so an MT-only failure at the join produces byte-for-byte
     * the same navigateBack/retry-hint shape as the serial baseline —
     * no /remediate dispatch, deterministic kickback or HALT only.
     * Mutates the enclosing `state`/`i`/`manualTestSelfHeals` closures,
     * exactly like the inline block it replaces did.
     */
    const handleManualTestFailKickback = async (
      failRows: string[],
    ): Promise<{ action: 'return' } | { action: 'continue'; nextIndex: number }> => {
      // D2: same no-op re-entry guard as build_review.
      const manualTestEscalation = await checkKickbackToBuildEscalation('manual_test');
      if (manualTestEscalation.halt) {
        const reason = `manual_test kickback-to-build no-op: ${manualTestEscalation.reason}`;
        await this.writeHaltMarker(reason + '\n', 'needs-human');
        await this.persistPendingStateChanges(state, 'persist conductor transition');
        const prUrl = await this.surfaceRemediationPr(reason);
        await this.emitLoopHalt(reason, prUrl);
        process.off('SIGINT', sigintHandler);
        process.off('SIGTERM', sigterm);
        return { action: 'return' };
      }
      if (manualTestSelfHeals < MAX_KICKBACKS_PER_GATE) {
        manualTestSelfHeals++;
        const evidence = failRows.join('\n');
        // Hand BUILD the bugs it must fix. The whitewash guard on the
        // manual_test gate refuses a PASS rewrite with no new commits,
        // so a no-op BUILD cannot silently converge this loop.
        pendingRetryHints.set(
          'build',
          `manual-test FAILED with these results:\n${evidence}\nRead ` +
            `.pipeline/manual-test-results.md (latest attempt section) for full ` +
            `evidence. The plan's task list may already be complete — these are ` +
            `BUGS in the shipped code. Implement and COMMIT fixes for each FAIL; ` +
            `the manual_test gate refuses a FAIL→PASS rewrite that adds no new ` +
            `commits, and manual-test re-runs after this build.`,
        );

        // The event is the admission boundary: counter, one receipt event,
        // then the cap/record work.  In particular no event can be emitted
        // after a routed admission has returned.
        await this.events.emit(
          this.stampGateTier({
            type: 'kickback',
            from: 'manual_test',
            to: 'build',
            evidence,
            count: manualTestSelfHeals,
          }),
        );

        // A taskless manual-test failure still belongs to the routed round
        // protocol on stacked features.  It carries no rem block, but the
        // retry hint and its one admission charge are durable on the record.
        const routedAdmission = await this.admitRoutedManualTestKickback(state, evidence);
        switch (routedAdmission.kind) {
          case 'admitted':
            break;
          case 'exhausted':
          case 'halted': {
            // Receipt recovery may discover an exhausted historical counter
            // before this process-local mirror reaches its cap.  Keep the
            // established self-heal halt vocabulary for manual-test FAILs.
            const reason =
              routedAdmission.kind === 'exhausted'
                ? this.manualTestExhaustionReason(manualTestSelfHeals, evidence)
                : routedAdmission.reason;
            await this.writeHaltMarker(reason + '\n', 'needs-human');
            await this.persistPendingStateChanges(state, 'persist conductor transition');
            const prUrl = await this.surfaceRemediationPr(reason);
            await this.emitLoopHalt(reason, prUrl);
            process.off('SIGINT', sigintHandler);
            process.off('SIGTERM', sigterm);
            return { action: 'return' };
          }
          default:
            return assertNever(routedAdmission);
        }

        // Task 7: Merged-PR guard on manual_test kickback (TS-1).
        // Before committing the rewind, check if the recorded PR has been
        // merged out-of-band. If so, stop the run as a synthetic verified
        // ship and return successfully.
        if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
          return { action: 'return' };
        }
        await captureKickbackToBuildContext('manual_test');
        const navigationIndex = await this.navigateStateBack(state, 'build', steps);
        // markDownstreamStale only restages `done` steps; manual_test
        // is `failed` here, so restage it explicitly for the tail.
        await this.commitStateChanges(
          state,
          'restage manual_test after BUILD kickback',
          filterRestageChanges(state, { manual_test: 'stale' }),
        );
        return { action: 'continue', nextIndex: navigationIndex - 1 }; // for-loop i++ lands on build
      }
      const reason = this.manualTestExhaustionReason(manualTestSelfHeals, failRows.join('\n'));
      await this.writeHaltMarker(reason + '\n', 'needs-human');
      await this.persistPendingStateChanges(state, 'persist conductor transition');
      const prUrl = await this.surfaceRemediationPr(reason);
      await this.emitLoopHalt(reason, prUrl);
      process.off('SIGINT', sigintHandler);
      process.off('SIGTERM', sigterm);
      return { action: 'return' };
    };

    const breadcrumb = this._breadcrumb;
    const emitTracked = (ev: Parameters<typeof this.events.emit>[0]) => {
      breadcrumb.lastEventType = ev.type;
      return this.emitExecutionEvent(ev);
    };
    const captureValidationResidueBaseline = async (): Promise<readonly string[] | undefined> => {
      const baseline = await captureValidatorResidueBaseline(makeGitRunner(this.projectRoot));
      if (baseline.kind === 'refused') {
        this.log?.(`WARNING: validator residue baseline unavailable — ${baseline.reason}`);
        return undefined;
      }
      return baseline.paths;
    };
    const quarantineValidationResidue = async (
      source: StepName | 'validation',
      baseline: readonly string[],
    ): Promise<void> => {
      const residue = await quarantineValidatorResidue({
        projectRoot: this.projectRoot,
        git: makeGitRunner(this.projectRoot),
        baseline,
        source,
        now: new Date(),
      });
      if (residue.kind === 'moved') {
        await emitTracked({
          type: 'validator_residue_quarantined',
          source,
          paths: residue.paths,
          directory: residue.directory,
        });
      } else if (residue.kind === 'refused') {
        this.log?.(`WARNING: validator residue quarantine refused — ${residue.reason}`);
      }
    };
    // Acceptance RED telemetry records gate lifecycle but must not alter the
    // gate's authority: a failing sink leaves every later lifecycle event
    // eligible to emit and the completion verdict unchanged.
    const emitAcceptanceRed = (ev: Extract<Parameters<typeof this.events.emit>[0], { type: 'acceptance_red' }>) =>
      emitTracked(ev).catch(() => undefined);
    // Applicability is seeded by the daemon from the merged base.  The marker
    // in the checkout is only a tamper/branch-local declaration detector; it
    // never becomes an authority for a dispatch.
    const applicabilityIgnoredReported = new Set<string>();
    const reportApplicabilityIgnored = async (
      cause: Extract<ConductorEvent, { type: 'step_inapplicable_ignored' }>,
    ): Promise<void> => {
      const key = `${cause.cause}:${cause.step ?? ''}`;
      if (applicabilityIgnoredReported.has(key)) return;
      applicabilityIgnoredReported.add(key);
      await emitTracked(cause);
    };
    const applicabilityMarkerDisposition = async (): Promise<'base' | 'branch-only' | 'interactive'> => {
      const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
      if (!slug) return 'base';
      const undatedSlug = slug.replace(/^\d{4}-\d{2}-\d{2}-/, '');
      const applicability = await resolveFeatureArtifact(
        worktreeManifestSource(this.projectRoot),
        slug,
        'applicability',
        async () => {
          const candidates = [
            `.docs/applicability/${slug}.md`,
            ...(undatedSlug === slug ? [] : [`.docs/applicability/${undatedSlug}.md`]),
          ];
          for (const candidate of candidates) {
            try {
              await accessFile(join(this.projectRoot, candidate));
              return [candidate];
            } catch {
              // Continue the legacy dated-to-undated fallback.
            }
          }
          return [];
        },
      );
      const applicabilityPath = applicability.paths.find(
        (path) => applicability.origin === 'legacy' || !applicability.missing.includes(path),
      );
      if (applicabilityPath === undefined) return 'base';
      const content = await readFile(join(this.projectRoot, applicabilityPath), 'utf8').catch(() => undefined);
      if (content === undefined) return 'base';
      if (state.applicability_declarations === undefined) return 'interactive';
      const digest = `sha256:${createHash('sha256').update(content, 'utf8').digest('hex')}`;
      return state.applicability_base_content_sha256 === digest ? 'base' : 'branch-only';
    };
    let lastSettledUnit: SchedulingUnitRef | undefined;
    // The cursor is the sole authority for this cache. It is refreshed at
    // every BUILD-region entry and after a non-leaf closure; it only avoids
    // re-emitting lifecycle events while the same child is already checked out.
    let activeChild: ActiveChildLifecycleTarget | undefined;
    // Only the cursor's ordinary non-leaf region creates a new closure ref.
    // Routed hosts and revalidation children already have one, so their region
    // completion must continue through the tail without trying to close again.
    let activeChildRequiresClosure = false;
    let parkedAtOperatorBoundary = false;
    let preemptedAtBoundary = false;
    // Routing has durable work but no runnable whole-feature gate.  This is a
    // resumable parking boundary, not loop convergence and not a failure.
    let parkedForRouting = false;
    const stopAtOperatorParkBoundary = async (
      _alreadyObserved = false,
      observedBoundary?: SchedulingUnitRef,
      preemptionBoundary?: SchedulingUnitRef,
    ): Promise<OperatorParkedTermination | PreemptedTermination | undefined> => {
      if (!this.daemon || this.featureSlug === undefined || !this.operatorParkBoundary) {
        return undefined;
      }

      const boundary: SchedulingUnitRef = observedBoundary ?? lastSettledUnit ?? { kind: 'pre-first-unit' };
      const operatorParkRequested = (await this.rawOperatorParkBoundary?.().catch(() => true)) ?? false;
      // A declined attempt leaves the owning step in_progress, but the
      // admitted execution window still needs its truthful interruption
      // terminal. Close it before announcing the operator boundary so the
      // boundary is the event-stream terminal, rather than letting finally
      // append step_interrupted after it.
      if (operatorParkRequested || (_alreadyObserved && !this.preemptionRequested?.())) {
        await this.closeOpenExecutions();
        await emitTracked({
          type: 'operator_park_boundary',
          featureSlug: this.featureSlug,
          boundary,
        });
        process.off('SIGINT', sigintHandler);
        process.off('SIGTERM', sigterm);
        parkedAtOperatorBoundary = true;
        return { kind: 'operator-parked', boundary };
      }

      if (!this.preemptionRequested?.()) return undefined;
      await this.closeOpenExecutions();
      await emitTracked({
        type: 'preemption_boundary',
        featureSlug: this.featureSlug,
        boundary: preemptionBoundary ?? boundary,
      });
      process.off('SIGINT', sigintHandler);
      process.off('SIGTERM', sigterm);
      preemptedAtBoundary = true;
      return { kind: 'preempted', boundary: preemptionBoundary ?? boundary };
    };
    // Late declarations cannot reopen existing work, but their refusal must be
    // visible even when resume/settled-state short circuits skip the step loop.
    const refusedApplicabilitySteps = new Set<StepName>();
    if (resolveFeatureApplicabilityConfig(this.config).enabled) {
      const customStepNames = Object.keys(this.config?.steps ?? {}).filter(
        (name) => !ALL_STEPS.some((candidate) => candidate.name === name),
      );
      for (const declaration of state.applicability_declarations ?? []) {
        const priorStatus = getStepStatus(state, declaration.step);
        if (
          priorStatus !== 'pending' &&
          !state.feature_inapplicable?.some((entry) => entry.step === declaration.step) &&
          !this.config?.steps?.[declaration.step]?.disable &&
          isFeatureDeclarable(declaration.step, customStepNames).ok
        ) {
          refusedApplicabilitySteps.add(declaration.step);
          await emitTracked({
            type: 'step_inapplicable_refused',
            step: declaration.step,
            reason: declaration.reason,
            priorStatus,
          });
        }
      }
    }
    try {
      stepLoop: for (let i = startIndex; i < steps.length; i++) {
        const step = steps[i];
        // Clear any stale phase-active marker (e.g. left behind by a crash
        // mid-BUILD) unconditionally on every loop iteration, before any
        // skip/continue logic runs. Without this, a leftover BUILD-phase
        // marker can survive into a later DECIDE-phase step's dispatch and
        // mask the write-guard's view of which phase is actually active.
        removePhaseMarker(this.projectRoot);
        cleanupEmptyPipelineDirIfNotPreexisting();
        breadcrumb.lastAdvancedStep = step.name;
        breadcrumb.exitIndex = i;

        // A routed round is durable unfinished BUILD work. Check it before a
        // whole-feature step can be skipped, dispatched, or joined into its
        // validation group; otherwise a resumed run can validate the feature
        // while a previous host is still waiting to exit.
        if (i > indexOf('build_review')) {
          const routed = await this.guardOutstandingRoutedWork(state, indexOf);
          if (routed === 'halt') return;
          if (routed !== undefined) {
            activeChild = routed.activeChild;
            i = routed.index - 1;
            continue stepLoop;
          }
        }

        // BUILD is a per-child region. Resolve and enter it before checking
        // status, so a persisted child branch is always checked out before a
        // region step can be skipped or dispatched.
        if (isRegionStep(step.name)) {
          const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
          // The cursor has no work in an ordinary flat feature. Besides
          // avoiding needless Git probes, keeping this boundary explicit
          // preserves the N=1 path for callers that intentionally provide no
          // Git adapter. Durable child state remains sufficient to re-enter a
          // stack even if its current config has since disabled creation.
          if (slug) {
            const durableChildState = await hasDurableChildState(this.projectRoot, slug);
            const childCursorRelevant = this.config.stacked_prs?.enabled === true || durableChildState !== false;
            if (childCursorRelevant) {
              const cursor = await this.resolveActiveChild(this.projectRoot, slug);
              if (isUnroutedRepairPending(cursor)) {
                await this.haltChildRegionRefusal(await this.renderChildCursorRefusal(cursor));
                return;
              }
              const execution = resolveExecutionChild(cursor, slug);
              if (
                execution.source === 'cursor' ||
                execution.source === 'routed-host' ||
                execution.source === 'revalidating'
              ) {
                const enteredExecution = await this.enterRoutedHostRegion(execution, slug, state, cursor);
                if (!enteredExecution) return;
                const target: ActiveChildLifecycleTarget = enteredExecution.target;
                const entered = await this.enterChildRegion(this.projectRoot, slug, target, this.events, activeChild);
                if (entered.kind === 'refused') {
                  await this.haltChildRegionRefusal(`child ${target.child} region entry refused: ${entered.reason}`);
                  return;
                }
                await this.activateChildRegionState(state, target.child, target.isLeaf);
                activeChild = target;
                // A routed host already owns its closure, but it still needs its
                // BUILD-region exit.  Only revalidation has a separate exit
                // protocol at this point in the lifecycle.
                activeChildRequiresClosure =
                  enteredExecution.source === 'routed-host' || (enteredExecution.source === 'cursor' && !target.isLeaf);
                // Revalidation restages exactly the gates invalidated by its
                // queue entry.  The loop may have arrived at a later gate (for
                // example after rebase), so return to the earliest pending
                // region gate instead of silently skipping it positionally.
                const firstPendingRegionGate = CHILD_REGION_STEPS.find(
                  (gate) => state[gate] !== 'done' && state[gate] !== 'skipped',
                );
                if (
                  execution.source === 'revalidating' &&
                  firstPendingRegionGate !== undefined &&
                  indexOf(firstPendingRegionGate) < i
                ) {
                  i = indexOf(firstPendingRegionGate) - 1;
                  continue stepLoop;
                }
              } else if (cursor.kind !== 'no-child') {
                await this.haltChildRegionRefusal(
                  await this.renderChildCursorRefusal(
                    cursor as Exclude<ActiveChildResolution, { kind: 'active' | 'no-child' }>,
                  ),
                );
                return;
              }
            }
          }
        }

        // This is intentionally before the completed-status and prerequisite
        // checks below: direct entry, routed entry, and resume all cross this
        // boundary, and a stale `test_suite: done` must be made runnable before
        // build_review can refuse its own immutable input.
        if (step.name === 'build_review') {
          const recoveryIndex = await this.restageBuildReviewProofRecovery(state, indexOf);
          if (recoveryIndex !== undefined) {
            i = recoveryIndex - 1;
            continue stepLoop;
          }
        }

        // Skip already-completed work. Without this, re-invoking the conductor
        // against a project with existing `done` / `skipped` state (e.g. after
        // a crash, a terminal close, or a fresh `ai-conductor` call without
        // `--resume` / `--from`) re-dispatches every completed step from the
        // top of ALL_STEPS. The `--from <step>` flag is the explicit opt-in to
        // re-run a specific step regardless of its current status.
        //
        // `failed` is NOT short-circuited here — the conductor re-enters a
        // failed step so it can run through the retry/recovery flow again.
        const currentStatus = state[step.name];
        // An active child that owns no story criteria has a complete
        // acceptance scope without an authoring run.  Resolve this before
        // opening a step attempt so writing-system-tests is never dispatched
        // merely to discover an empty input.  The typed child verdict is the
        // durable explanation across restart; flat features cannot reach this
        // outcome because completionCtx omits activeChild for them.
        if (step.name === 'acceptance_specs' && currentStatus !== 'done' && currentStatus !== 'skipped') {
          const completionContext = await this.completionCtx(state);
          const completion = await checkStepCompletion(this.projectRoot, step.name, completionContext);
          if (completion.acceptanceOutcome === 'no-owned-criteria') {
            const verdict = await computeAndWriteVerdict(this.projectRoot, step.name, completionContext, {
              retainReplayPreservation: false,
            });
            await this.saveConductorStepStatus(state, step.name, 'done');
            state[step.name] = 'done';
            await emitTracked({
              type: 'gate_verdict',
              step: step.name,
              satisfied: verdict.satisfied,
              reason: verdict.reason,
            });
            await emitTracked({
              type: 'step_completed',
              step: step.name,
              status: 'done',
              unmetered: true,
            });
            continue;
          }
        }
        // A repaired tree cannot rely on a suite verdict that attested the
        // prior tree. Remember this before BUILD settles so its success path
        // can restage the serial verifier for a fresh evidence check.
        const reverifyDoneTestSuiteAfterBuild = step.name === 'build' && state.test_suite === 'done';
        // Region completion belongs to the active child. A negative child
        // verdict must reopen an otherwise `done` child status; otherwise a
        // resumed leaf return can walk through its stale root success and
        // dispatch whole-feature validation before repairing the leaf gate.
        const activeRegionVerdicts =
          isRegionStep(step.name) && this.activeRegionChild !== undefined
            ? await this.readGateVerdictOverlay()
            : undefined;
        const alreadyResolved =
          (currentStatus === 'done' || currentStatus === 'skipped') &&
          (activeRegionVerdicts === undefined || gateSatisfied(step.name, state, activeRegionVerdicts));
        const explicitlyTargeted = this.fromStep === step.name;
        if (alreadyResolved && !explicitlyTargeted) {
          // A declared tree-attesting predicate is the authority for a
          // persisted `done` status only when artifact verification is on.
          // `skipped` remains an explicit scheduling decision, not evidence
          // to re-evaluate. A stale or indeterminate predicate must fall
          // through so the normal dispatch path can refresh it.
          if (currentStatus === 'done' && this.verifyArtifacts && step.treeAttestingCompletion) {
            try {
              let fullSuiteInspection: FullSuiteInspectionResult | undefined;
              const completionContext = await this.completionCtx(state);
              if (step.name === 'test_suite' && completionContext.fullSuiteInspect) {
                const inspect = completionContext.fullSuiteInspect;
                completionContext.fullSuiteInspect = async () => {
                  const inspection = await inspect();
                  fullSuiteInspection = inspection;
                  return inspection;
                };
              }
              const completion = await checkStepCompletion(this.projectRoot, step.name, completionContext);
              if (!completion.done) {
                // Continue into the ordinary scheduling and dispatch path.
              } else {
                if (fullSuiteInspection?.status === 'PRESERVED_WITHIN_BUDGET') {
                  await this.recordFullSuitePreservation(fullSuiteInspection);
                  const budgetVerdict = testSuiteBudgetVerdict(fullSuiteInspection);
                  await emitTracked({
                    type: 'test_suite_verification',
                    freshness: { status: 'CURRENT' },
                    mode: fullSuiteInspection.evidence.mode ?? 'aggregate',
                    ...(budgetVerdict === undefined ? {} : { budgetVerdict }),
                  });
                }
                continue;
              }
            } catch {
              // On doubt, dispatch rather than silently skipping a stale gate.
            }
          } else {
            // No event — the step simply isn't re-dispatched. Dashboard renders
            // the persisted status verbatim.
            continue;
          }
        }

        // ADR-2026-07-22 D2 / #2639: a kickback marks downstream judged
        // gates stale, but does not necessarily invalidate their stamped
        // verdict. Ask the existing completion authority before spending a
        // fresh provider session. Any indeterminate result falls through to
        // the ordinary dispatch path.
        if (currentStatus === 'stale' && step.preservableOnStale && this.verifyArtifacts && !explicitlyTargeted) {
          try {
            const completion = await checkStepCompletion(this.projectRoot, step.name, {
              ...(await this.completionCtx(state)),
              preserveProbe: true,
            });
            if (completion.done && completion.verdictFreshness?.outcome === 'preserved_surface_miss') {
              if (completion.verdictFreshness) {
                await emitTracked({
                  type: 'verdict_freshness',
                  step: step.name,
                  ...completion.verdictFreshness,
                });
              }
              await this.saveConductorStepStatus(state, step.name, 'done');
              continue;
            }
          } catch {
            // On doubt, dispatch rather than preserving a stale verdict.
          }
        }

        // Read complexity tier from state each iteration (may change after complexity step)
        const tier = state.complexity_tier ?? 'L';
        const scheduling = await this.resolvePlanContentScheduling(state, tier);

        // Check if step should be skipped for this complexity tier
        if (scheduling.skippedSteps.includes(step.name)) {
          await this.recordStepSkip(state, step, `complexity tier ${tier}`);
          await emitTracked({ type: 'tier_skip', step: step.name, tier });
          continue;
        }

        // Check if step should be skipped for this work track (adr-2026-06-29-explore-prd-split-track-in-explore/adr-2026-06-29-track-marker-location).
        // `prd` is skipped on the technical track (no product requirements to
        // spec). The track is resolved from `state.track` (daemon-seeded) or, in
        // the interactive flow, from the committed `.docs/track/<slug>.md` marker
        // that `/explore` wrote. A missing/unreadable track defaults to `product`.
        if (step.skippableForTracks && step.skippableForTracks.length > 0) {
          const track = await this.resolveTrack(state);
          if (step.skippableForTracks.includes(track)) {
            await this.recordStepSkip(state, step, `${track} track`);
            await emitTracked({ type: 'config_skip', step: step.name });
            continue;
          }
        }

        // Check if step should be skipped because bootstrap detected a 'new'
        // project (nothing to assess on an empty-directory scaffold). This
        // sits after the tier skip and before the gate check so the skipped
        // step is still recorded in state but the skill never runs and the
        // completion gate never fires against a missing artifact.
        if (shouldSkipForBootstrapMode(step.name, state.bootstrap_mode)) {
          await this.recordStepSkip(state, step, `bootstrap mode '${state.bootstrap_mode}'`);
          await emitTracked({
            type: 'mode_skip',
            step: step.name,
            mode: state.bootstrap_mode!,
            reason: `bootstrap mode '${state.bootstrap_mode}' — no codebase to act on`,
          });
          continue;
        }

        // Skip a step whose declared upstream dependency was itself skipped —
        // e.g. architecture_review_as_built when architecture_review (and its
        // ADRs) were skipped, so the as-built compliance sweep has nothing to
        // audit. Without this the as-built review ran against APPROVED ADRs
        // that never existed and produced a non-clean verdict the loop could
        // neither pass cleanly nor halt on.
        if (shouldSkipForUpstreamSkip(step, state)) {
          await this.recordStepSkip(state, step, `upstream step ${step.skipWhenSkipped ?? 'dependency'} was skipped`);
          await emitTracked({ type: 'config_skip', step: step.name });
          continue;
        }

        // A daemon seeds declarations from the feature's merged base marker.
        // Honor only a still-pending declared step, after the ordinary tier,
        // track, config, and dependency skip authorities have had precedence.
        const applicabilityEnabled = resolveFeatureApplicabilityConfig(this.config).enabled;
        if (applicabilityEnabled && state.applicability_ignored) {
          await reportApplicabilityIgnored({
            type: 'step_inapplicable_ignored',
            cause: state.applicability_ignored.cause,
            ...(state.applicability_ignored.steps?.[0] !== undefined
              ? { step: state.applicability_ignored.steps[0] }
              : state.applicability_ignored.detail?.step === undefined
                ? {}
                : { step: state.applicability_ignored.detail.step as StepName }),
            ...(state.applicability_ignored.detail === undefined
              ? {}
              : { detail: state.applicability_ignored.detail.kind }),
          });
        }
        const markerDisposition = applicabilityEnabled ? await applicabilityMarkerDisposition() : 'base';
        if (applicabilityEnabled && markerDisposition !== 'base') {
          await reportApplicabilityIgnored({ type: 'step_inapplicable_ignored', cause: markerDisposition });
        }
        if (!applicabilityEnabled && state.applicability_ignored) {
          await reportApplicabilityIgnored({
            type: 'step_inapplicable_ignored',
            cause: state.applicability_ignored.cause,
            ...(state.applicability_ignored.steps?.[0] !== undefined
              ? { step: state.applicability_ignored.steps[0] }
              : state.applicability_ignored.detail?.step === undefined
                ? {}
                : { step: state.applicability_ignored.detail.step as StepName }),
          });
        }
        let declaration =
          applicabilityEnabled &&
          !this.config?.steps?.[step.name]?.disable &&
          markerDisposition !== 'interactive' &&
          (markerDisposition !== 'branch-only' || state.applicability_base_content_sha256 !== undefined)
            ? state.applicability_declarations?.find((candidate) => candidate.step === step.name)
            : undefined;
        if (declaration) {
          const customStepNames = Object.keys(this.config?.steps ?? {}).filter(
            (name) => !ALL_STEPS.some((candidate) => candidate.name === name),
          );
          if (!isFeatureDeclarable(declaration.step, customStepNames).ok) {
            await reportApplicabilityIgnored({
              type: 'step_inapplicable_ignored',
              cause: 'invalid',
              step: declaration.step,
            });
            declaration = undefined;
          }
        }
        const alreadyHonored = state.feature_inapplicable?.some((candidate) => candidate.step === step.name);
        if (declaration && alreadyHonored) continue;
        if (declaration && getStepStatus(state, step.name) === 'pending') {
          await this.recordStepSkip(state, step, `inapplicable: ${declaration.reason}`);
          await this.commitStateChanges(state, 'record feature inapplicable step', {
            feature_inapplicable: [...(state.feature_inapplicable ?? []), declaration],
          });
          await emitTracked({
            type: 'step_inapplicable',
            step: declaration.step,
            reason: declaration.reason,
            decider: declaration.decider,
            ...(declaration.commit === undefined ? {} : { commit: declaration.commit }),
          });
          continue;
        }
        if (declaration && getStepStatus(state, step.name) !== 'pending' && !refusedApplicabilitySteps.has(step.name)) {
          refusedApplicabilitySteps.add(step.name);
          await emitTracked({
            type: 'step_inapplicable_refused',
            step: declaration.step,
            reason: declaration.reason,
            priorStatus: getStepStatus(state, step.name),
          });
        }

        // An autonomous forward walk must not author a DECIDE artifact merely
        // because its persisted status is unresolved. Re-check the artifact
        // at the dispatch boundary: a missing or indeterminate answer is not
        // authority to enter DECIDE, while a healthy artifact fast-forwards.
        if (this.verifyArtifacts && step.phase === 'DECIDE') {
          const hasContract = hasCompletionContract(step.name, this.config);
          let satisfied: boolean | 'unknown' = 'unknown';
          let evidence: string | undefined;
          const reenteringAfterRemediation = this.remediationDecideReentryTargets.has(step.name);
          try {
            const completion = await checkStepCompletion(this.projectRoot, step.name, await this.completionCtx(state));
            satisfied = completion.done;
            evidence = completion.reason;
            if (reenteringAfterRemediation && completion.done) {
              // The remediation seam already proved that the operator granted
              // this re-entry. Preserve that authority until this boundary
              // consumes the grant instead of re-fast-forwarding the artifact
              // the remediation explicitly asked to revise.
              satisfied = false;
            }
          } catch {
            // Completion verification is an authorization boundary: an
            // unreadable or throwing predicate must fail closed, not become
            // an implicit permission to dispatch an authoring session.
            satisfied = 'unknown';
          }
          const missingStoriesArtifact =
            step.name === 'stories' && state.feature_desc ? `.docs/stories/${state.feature_desc}.md` : undefined;
          const haltEvidence =
            missingStoriesArtifact && satisfied === false
              ? `${evidence ?? 'completion check reported no evidence'}; expected ${missingStoriesArtifact}`
              : evidence;

          const disposition = await this.resolveDecideEntryDisposition(
            {
              target: step.name,
              steps,
              daemon: this.daemon,
              tier: state.complexity_tier,
              hasContract,
              artifactPresent: satisfied !== false,
              satisfied,
              grant: null,
              sourceGate: 'forward-walk',
              evidence: haltEvidence,
            },
            true,
          );
          if (disposition.kind === 'enter') {
            this.remediationDecideReentryTargets.delete(step.name);
          }
          if (disposition.kind === 'fast-forward') {
            await this.saveConductorStepStatus(state, step.name, disposition.as, disposition.reason);
            continue;
          }
          if (disposition.kind === 'halt') {
            const { halt } = disposition;
            const reason = renderDecideEntryHalt({
              ...halt,
              evidence: haltEvidence ?? halt.evidence,
              reason: reenteringAfterRemediation
                ? `remediation requires a DECIDE revision of DECIDE step '${step.name}' despite the current artifact — explicit operator grant required`
                : satisfied === false
                  ? `artifact unsatisfied — ${haltEvidence ?? 'completion check reported no evidence'}`
                  : satisfied === 'unknown'
                    ? 'artifact satisfaction is unknown — completion verification could not establish it'
                    : halt.reason,
            });
            await this.writeHaltMarker(reason + '\n', 'needs-human');
            await this.emitLoopHalt(reason);
            process.off('SIGINT', sigintHandler);
            process.off('SIGTERM', sigterm);
            return;
          }
        }

        // Resolve per-step config (model, effort, retries, review…). Tier is
        // threaded in so `by_tier` overrides apply when the feature's complexity
        // is known (post-complexity step).
        const stepModelPolicy = this.modelPolicyForStep(step.name);
        const resolveOptions = {
          tier: state.complexity_tier,
          modelCliOverride: this.providerExecution?.modelOverride,
          effortCliOverride: this.providerExecution?.effortOverride,
        };
        const neutral = resolveStepConfig(step.name, step.phase, stepModelPolicy, this.config, resolveOptions);
        const preferredProvider = normalizeProviderSelection(
          this.config?.steps?.[step.name]?.llm_provider ?? this.config?.llm_provider,
        )[0]!;
        const inheritedProvider = normalizeProviderSelection(this.config?.llm_provider)[0]!;
        const native = resolvePreferredProviderNativeStepConfig({
          step: step.name,
          phase: step.phase,
          preferredProvider,
          inheritedProvider,
          policy: stepModelPolicy,
          config: this.config,
          options: resolveOptions,
        });
        const resolved = { ...neutral, ...native };

        // Check if step is disabled via config
        if (resolved.disabled) {
          const configSetting = `steps.${step.name}.disable: true`;
          await this.recordStepSkip(state, step, `disabled in config (${configSetting})`);
          await emitTracked({ type: 'config_skip', step: step.name, reason: configSetting });
          continue;
        }

        // Evaluate when: expression (T9 — conditional step skip)
        const stepCfg = this.config?.steps?.[step.name];
        if (stepCfg?.when) {
          const whenResult = evaluateWhen(stepCfg.when, state);
          if (!whenResult.result) {
            await this.recordStepSkip(state, step, `when: ${stepCfg.when} evaluated false`);
            await emitTracked({
              type: 'when_skip',
              step: step.name,
              expression: stepCfg.when,
              undefinedKey: whenResult.undefinedKey,
            });

            // T21: when: on a parallel group → set all synthetic keys to "skipped"
            if (stepCfg.parallel) {
              for (const branch of stepCfg.parallel) {
                const syntheticKey = `${step.name}__${branch.name}`;
                (state as Record<string, unknown>)[syntheticKey] = 'skipped';
              }
              await this.persistPendingStateChanges(state, 'persist conductor transition');
            }
            continue;
          }
        }

        // Self-host live-boundary enforcement point (step boundary). Every skip
        // has been evaluated, so this step is about to execute — as a parallel
        // group below or through the serial retry loop further down. A boundary
        // violation recorded while an EARLIER step was in flight stops the run
        // HERE, before any new provider work, rather than retroactively
        // rewriting the verdict of the step that already concluded. Covers the
        // group fan-out, which does not pass through the retry loop's own gate.
        {
          const boundaryHalt = await this.consumePendingLiveBoundaryHalt();
          if (boundaryHalt) {
            await this.persistPendingStateChanges(state, 'persist conductor transition');
            const prUrl = await this.surfaceRemediationPr(boundaryHalt);
            await this.emitLoopHalt(boundaryHalt, prUrl);
            process.off('SIGINT', sigintHandler);
            process.off('SIGTERM', sigterm);
            return;
          }
        }

        await this.clearRetainedHaltStateForDispatch(state);

        // SHIP-phase entry: open the implementation PR as a DRAFT.
        //
        // Every skip has been evaluated, so this is the first SHIP step that
        // will actually execute — i.e. the start of the ship phase. Publishing
        // here (rather than at `finish`) gives the remaining ship steps a draft
        // PR without making the implementation branch a release-artifact writer.
        //
        // The PR stays a DRAFT until `finish` flips it (ensureShipReady, run
        // from repairFinishPr and verified by the finish ship-readiness gate in
        // artifacts.ts). A draft cannot be merged and is skipped by
        // mergeable-sweep's autoresolve/ci-fix candidates, so nothing acts on
        // the feature before finish. Self-host builds are NOT exempt: the
        // release/VERSION gates still run before finish, so they still gate the
        // ready-for-review flip — see
        // adr-2026-07-29-ship-start-draft-pr-supersedes-self-host-precedence.
        //
        // Advisory: openShipDraftPr never throws and a failure only logs.
        if (step.phase === 'SHIP' && !this.shipDraftPrAttempted) {
          this.shipDraftPrAttempted = true;
          const publication = await this.resolveShipDraftPublicationDependencies({
            cwd: this.projectRoot,
            branch: state.worktree_branch,
            baseBranch: this.baseBranch,
            featureDesc: state.feature_desc,
            git: this.git,
            gh: this.gh,
            events: this.events,
          });
          const draftPr = await openShipDraftPr({
            gh: this.gh,
            git: this.git,
            cwd: this.projectRoot,
            branch: state.worktree_branch,
            baseBranch: this.baseBranch,
            featureDesc: state.feature_desc,
            prTemplateBytes: this.config.pr_template_bytes,
            remoteMutation: publication?.remoteMutation,
            operations: publication?.operations,
            remoteGit: this.shipDraftRemoteGit,
            events: this.events,
            log: this.log ?? console.warn,
          });
          if (draftPr.outcome === 'published') {
            this.shipDraftPrUrl = draftPr.prUrl;
            // FINISH observes PR identity from durable feature state, not a
            // process-local SHIP latch. Persist the already-created draft so a
            // resumed coordinator can verify and advance it without issuing a
            // second create-capable operation.
            await this.commitStateChanges(state, 'store ship draft pull request URL', {
              pr_url: draftPr.prUrl,
            });

            // `findOrCreatePr` adopts any OPEN PR for the branch UNTOUCHED, so a
            // `needs-remediation` placeholder left by an earlier HALT becomes the
            // retained SHIP PR. Make it presentable HERE — at adoption — because
            // the first SHIP-phase step that consumes it is whatever the RESOLVED
            // registry puts first (built-ins plus config-declared custom steps,
            // which inherit their `after:` target's phase), not necessarily
            // `finish`. Binding the repair to `finish` by name is exactly the
            // asymmetry that handed a custom pre-finish SHIP step a placeholder
            // PR it could only refuse. The draft→ready flip stays finish-only.
            await this.makeRetainedShipPrPresentable(draftPr.prUrl, state, firstShipConsumer(steps)?.name);

            // Carry the intake issue's criticality onto the PR that delivers it.
            await this.mirrorShipPrCriticalityLabels(draftPr.prUrl, state);
          }
        }

        // Execute parallel group (T15 — Promise.all fan-out)
        if (stepCfg?.parallel) {
          const preDispatchPark = await stopAtOperatorParkBoundary();
          if (preDispatchPark) {
            return preDispatchPark;
          }

          const parkedMember = await this.runParallelGroupViaCore(step.name, stepCfg.parallel, state);
          if (parkedMember) {
            const parked = await stopAtOperatorParkBoundary(
              true,
              {
                kind: 'attempt',
                step: step.name,
                attempt: parkedMember.attempt ?? 1,
                member: parkedMember.name,
              },
              { kind: 'group', name: step.name },
            );
            if (parked) return parked;
          }
          // State keys are already written inside runParallelGroupViaCore.
          // The step's own status is set to 'done' or 'failed' inside runParallelGroupViaCore.
          // If it failed (gating branch), we stop here.
          if (state[step.name] === 'failed') {
            await emitTracked({
              type: 'step_failed',
              step: step.name,
              error: `Parallel group "${step.name}" had a gating branch failure`,
              retryCount: 0,
            });
            await this.persistPendingStateChanges(state, 'persist conductor transition');
            process.off('SIGINT', sigintHandler);
            if (!this.daemon) {
              process.off('SIGTERM', sigterm);
            }
            return;
          }

          if (state[step.name] === 'done') {
            lastSettledUnit = { kind: 'group', name: step.name };
          }
          const postJoinPark = await stopAtOperatorParkBoundary();
          if (postJoinPark) {
            return postJoinPark;
          }
          continue;
        }

        // Built-in validation group engagement (adr-2026-07-10-validation-group-join.md):
        // the group engages ONLY in auto mode, and only at its entry point (the
        // group's first DISPATCHABLE member — see groupEntryName below). This
        // marks the group path with a distinguishable
        // `parallel_started` event WITHOUT diverting from the existing per-step
        // dispatch below — real fan-out/join wiring against these members lands in
        // later tasks (15+); until then the members still dispatch one at a time
        // through the ordinary gate/retry/kickback/checkpoint machinery, so
        // auto-mode manual_test's FAIL-routing and HALT semantics are unaffected.
        // Interactive/default mode never emits this event at all — the serial walk
        // (including the checkpoint after manual_test) is byte-for-byte unchanged.
        const builtinGroup = getGroupForStep(step.name);
        // The group engages only when the ENTRY step's own gate passes —
        // upstream prerequisites unsatisfied
        // means the fan-out must not dispatch any member. Falling through
        // lands on the ordinary checkGate below, which emits `gate_blocked`
        // and returns (the daemon's finally backstop then writes its
        // diagnostic HALT), exactly like the serial walk.
        if (builtinGroup && this.mode === 'auto' && checkGate(step, state).passed) {
          // Membership resolution (Task 15): reuse the existing skip cascade
          // per member. When every member would skip, the group itself is
          // skipped and NO branch (including the entry-point step below)
          // dispatches — real fan-out of the still-dispatchable members lands
          // in later tasks (17+).
          const groupTrack = await this.resolveTrack(state);
          const membership = resolveGroupMembership(
            builtinGroup,
            state,
            groupTrack,
            this.modelPolicyForStep(step.name),
            this.config,
            false,
          );
          const memberAttemptBudgets = new Map(
            membership.dispatchable.map((member) => [
              member.name,
              (() => {
                const memberModelPolicy = this.modelPolicyForStep(member.name as StepName);
                return resolveStepConfig(
                  member.name as StepName,
                  phaseForStep(member.name as StepName),
                  memberModelPolicy,
                  this.config,
                  {
                    tier: state.complexity_tier,
                    modelCliOverride: this.providerExecution?.modelOverride,
                    effortCliOverride: this.providerExecution?.effortOverride,
                  },
                ).max_retries;
              })(),
            ]),
          );
          // Engagement is keyed to the first member that still needs work,
          // rather than blindly to members[0]. A nominal entry that was
          // config-skipped or is already green hits a `continue` before this
          // branch; using it as the anchor would strand later non-green
          // validators on the serial path. This especially matters for the
          // finish fence: it preserves green siblings while re-fanning the
          // remaining failed/stale validators together.
          //
          // With no dispatchable members, retain the first non-skipped member
          // as the harmless fallback for the all-complete walk.
          const groupEntryName =
            membership.dispatchable[0]?.name ?? membership.members.find((m) => m.outcome.kind !== 'skipped')?.name;
          if (membership.allSkipped && builtinGroup.members[0] === step.name) {
            for (const member of membership.members) {
              await this.saveConductorStepStatus(state, member.name as StepName, 'skipped');
              await emitTracked({ type: 'config_skip', step: member.name as StepName });
            }
            continue;
          }

          // Width-1 degrade (Task 16): when exactly one member is
          // dispatchable, there is nothing to actually parallelize — the
          // fan-out ceremony event (`parallel_started`) is skipped so the
          // observable event stream for that single member is
          // byte-for-byte equivalent to the pre-Task-14 serial baseline.
          // Width 2+ still emits `parallel_started` to mark the group path.
          // Only the entry (first dispatchable) member fans out — a
          // non-entry member reaching this code falls through to the
          // ordinary serial dispatch below.
          // A retained-sibling retry is still a validation-group join even
          // when only one member remains dispatchable. Keep its paired
          // parallel lifecycle events so the rejoin is observable; a normal
          // width-one validation walk, with no retained sibling, remains
          // indistinguishable from the serial baseline.
          if (
            groupEntryName === step.name &&
            (membership.dispatchable.length > 1 || this.hasRetainedValidationSibling(step.name, state))
          ) {
            const preDispatchPark = await stopAtOperatorParkBoundary();
            if (preDispatchPark) {
              return preDispatchPark;
            }

            // Task 4 (#788): this fan-out lane dispatches its members
            // (manual_test/prd_audit/architecture_review_as_built — all
            // SHIP-phase) OUTSIDE the ordinary per-step dispatch below, so
            // it needs its own phase-active marker write/clear around the
            // whole round rather than relying on the single-step code path.
            if (step.phase === 'BUILD' || step.phase === 'SHIP') {
              writePhaseMarker(this.projectRoot, {
                step: step.name,
                phase: step.phase,
                allow: resolveDocsAllowlist(step.name),
              });
            }
            try {
              await emitTracked({
                type: 'parallel_started',
                step: step.name,
                branches: membership.dispatchable.map((m) => m.name),
              });

              // Task 17: real concurrent fan-out + single-writer join
              // (adr-2026-07-10-validation-group-join.md). Branches dispatch
              // concurrently under the validation_concurrency cap; NONE of
              // them write conduct-state.json or .pipeline/gates/* — only
              // the core, here, on the loop's thread of control, after every
              // branch has settled, writes state/gates/events. Scoped to the
              // ALL-GREEN case only (Task 17); join classification for
              // failures/no-verdict/mixed outcomes is Tasks 18+.
              const cap = Math.max(1, Math.min(this.validationConcurrency, membership.dispatchable.length));
              const branchDispatchStartedAt = new Map<string, number>();
              const branchHandshakeFailures = new Map<string, CompletionResult>();
              const branchHandshakeRetryReasons = new Map<string, string>();
              const memberExecutionContexts = new Map<string, ExecutionContext>();
              const memberAttemptResults = new Map<string, StepRunResult>();
              const memberRetryCounts = new Map<string, number>();
              const closeSuccessfulMember = async (member: (typeof membership.dispatchable)[number]) => {
                const executionContext = memberExecutionContexts.get(member.name);
                if (executionContext === undefined) return;
                const result = memberAttemptResults.get(member.name);
                await emitTracked({
                  type: 'step_completed',
                  step: member.name as StepName,
                  status: 'done',
                  ...(result?.model !== undefined ? { model: result.model } : {}),
                  ...(result?.effort !== undefined ? { effort: result.effort } : {}),
                  ...(state.complexity_tier !== undefined ? { tier: state.complexity_tier } : {}),
                  ...(result?.preferredProvider !== undefined ? { preferredProvider: result.preferredProvider } : {}),
                  ...(result?.actualProvider !== undefined ? { actualProvider: result.actualProvider } : {}),
                  ...(result?.tokenUsage !== undefined ? { tokenUsage: result.tokenUsage } : {}),
                  ...(result?.observedIntervals !== undefined ? { observedIntervals: result.observedIntervals } : {}),
                  executionContext,
                });
              };
              const closeMemberFailure = async (member: (typeof membership.dispatchable)[number], error: string) => {
                const executionContext = memberExecutionContexts.get(member.name);
                if (executionContext === undefined) return;
                const result = memberAttemptResults.get(member.name);
                await emitTracked({
                  type: 'step_failed',
                  step: member.name as StepName,
                  error,
                  retryCount: memberRetryCounts.get(member.name) ?? 0,
                  ...(result?.effort !== undefined ? { effort: result.effort } : {}),
                  ...(state.complexity_tier !== undefined ? { tier: state.complexity_tier } : {}),
                  ...(result?.observedIntervals !== undefined ? { observedIntervals: result.observedIntervals } : {}),
                  ...(result?.exitFacts !== undefined ? { providerExit: result.exitFacts } : {}),
                  executionContext,
                });
              };
              const closeMemberRefusal = async (member: (typeof membership.dispatchable)[number], reason: string) => {
                const executionContext = memberExecutionContexts.get(member.name);
                if (executionContext === undefined) return;
                await emitTracked({
                  type: 'step_refused',
                  step: member.name as StepName,
                  kind: 'validation-verdict',
                  reason,
                  executionContext,
                });
              };
              // The group decision may return before the ordinary join has a
              // chance to classify every member.  Settle each admitted scope
              // from its own branch outcome so run-finally never invents a
              // generic interruption terminal for a known result.
              const closeSettledMembers = async (settled: readonly BranchOutcome[], refusalReason?: string) => {
                for (let index = 0; index < settled.length; index += 1) {
                  const outcome = settled[index];
                  const member = membership.dispatchable[index];
                  if (outcome === undefined || member === undefined) continue;
                  if (outcome.kind === 'verdict' && outcome.verdict === 'pass') {
                    await closeSuccessfulMember(member);
                  } else if (refusalReason !== undefined) {
                    await closeMemberRefusal(member, refusalReason);
                  } else if (outcome.kind === 'no-verdict') {
                    await closeMemberFailure(
                      member,
                      `Validation group "${step.name}" branch "${member.name}" produced no-verdict: ${outcome.reason}.`,
                    );
                  } else if (outcome.kind === 'mechanical-fault') {
                    await closeMemberFailure(
                      member,
                      `Validation group "${step.name}" branch "${member.name}" produced mechanical-fault: ${outcome.reason}.`,
                    );
                  }
                }
              };
              // Retain this round's engine-minted branch identities until the
              // join has consumed its PRD routing result. The branch-local map
              // below cannot escape its fan-out closure, but D4 requires the
              // post-join reader to receive that exact attempt identity.
              let settledGroupRunIds = new Map<string, string>();
              const dispatchGroupRound = async (members: typeof membership.dispatchable) => {
                const validatorResidueBaseline = await captureValidationResidueBaseline();
                // The validation join normally dispatches each member directly
                // through group-core, bypassing the serial `prd_audit` branch
                // below.  Capture must therefore happen before that fan-out,
                // while no sibling reviewer has started: a malformed clear is a
                // PRD gate failure, not permission to run a stale audit or an
                // unrelated lifecycle step.  The same idempotent entry is used
                // by serial dispatch, so a replay sees one decision inventory.
                if (members.some((member) => member.name === 'prd_audit')) {
                  const recovery = await this.preparePrdWideningBeforeAudit();
                  if (recovery) {
                    return members.map((member) =>
                      member.name === 'prd_audit' ? makeNoVerdictOutcome(recovery) : makeSkippedOutcome(),
                    );
                  }
                }
                // D1: one identity per branch dispatch, minted here and passed
                // into the branch below so the provider-lifecycle `attempt.id`
                // is this exact value.
                const branchRunIds = new Map(members.map((member) => [member.name, randomUUID()] as const));
                settledGroupRunIds = branchRunIds;
                const roundChanges: Record<string, unknown> = {};
                for (const member of members) {
                  const syntheticKey = `${builtinGroup.name}__${member.name}`;
                  roundChanges[syntheticKey] = 'stale';
                }
                await this.commitStateChanges(state, `start ${builtinGroup.name} verification group`, roundChanges);
                try {
                  return await runWithConcurrency(
                    members.map((member) => async () => {
                      // This thunk is launched only after runWithConcurrency admits
                      // a member under the group cap. A fresh scope therefore cannot
                      // be fabricated for queued/cancelled work, while branch retries
                      // retain this one context through their whole policy lifetime.
                      if (this.shutdownRequested) return makeSkippedOutcome();
                      // Auth recovery redispatches only the affected member. Its
                      // previous branch has already settled a no-verdict result
                      // (and therefore frozen its member interval), so terminalize
                      // that scope before replacing the name-keyed context.
                      if (memberExecutionContexts.has(member.name)) {
                        await closeMemberRefusal(
                          member,
                          `Validation group "${step.name}" auth recovery redispatched "${member.name}".`,
                        );
                      }
                      const executionContext: ExecutionContext = {
                        executionId: randomUUID(),
                        subject: { kind: 'lifecycle-step', step: member.name as StepName },
                      };
                      memberExecutionContexts.set(member.name, executionContext);
                      // The lifecycle callbacks assign this asynchronously. Keep the
                      // mutable value in a holder so both callback and finally
                      // cleanup retain its declared union type.
                      const stepInFlightTicker: { current: StepInFlightTicker | null } = { current: null };
                      try {
                        return await runGroupBranch(
                          member,
                          state,
                          {
                            stepRunner: this.stepRunner,
                            providerAvailability: this.providerExecution?.providerAvailability,
                            onProviderSuppressed: this.providerExecution?.onProviderSuppressed,
                            ...(member.name === 'prd_audit' && this.prdWideningReviewContext
                              ? { prdWideningReviewContext: this.prdWideningReviewContext }
                              : {}),
                            executionContext,
                            lifecycleObserver: {
                              onAdmitted: async (observation) => {
                                await emitTracked({
                                  type: 'step_started',
                                  step: observation.member as StepName,
                                  index: indexOf(observation.member as StepName),
                                  executionContext,
                                });
                                stepInFlightTicker.current = new StepInFlightTicker({
                                  events: this.events,
                                  step: member.name as StepName,
                                  startedAtMs: Date.now(),
                                  featureSlug: state.feature_desc,
                                  config: this.config,
                                });
                                stepInFlightTicker.current.start();
                              },
                              onAttempt: async (observation) => {
                                if (observation.result !== undefined) {
                                  memberAttemptResults.set(observation.member, observation.result);
                                }
                              },
                              onRetry: async (observation) => {
                                memberRetryCounts.set(
                                  observation.member,
                                  (memberRetryCounts.get(observation.member) ?? 0) + 1,
                                );
                                const failedAttempt = memberAttemptResults.get(observation.member);
                                const handshakeRetryReason = branchHandshakeRetryReasons.get(observation.member);
                                branchHandshakeRetryReasons.delete(observation.member);
                                await emitTracked({
                                  type: 'step_retry',
                                  step: observation.member as StepName,
                                  attempt: observation.attempt,
                                  maxAttempts: memberAttemptBudgets.get(observation.member) ?? observation.attempt,
                                  reason: handshakeRetryReason ?? `group member ${observation.member} retry`,
                                  ...(failedAttempt?.model !== undefined ? { model: failedAttempt.model } : {}),
                                  ...(failedAttempt?.effort !== undefined ? { effort: failedAttempt.effort } : {}),
                                  ...(failedAttempt?.actualProvider !== undefined
                                    ? {
                                        actualProvider: failedAttempt.actualProvider,
                                        provider: failedAttempt.actualProvider,
                                      }
                                    : {}),
                                  ...(failedAttempt?.preferredProvider !== undefined
                                    ? { preferredProvider: failedAttempt.preferredProvider }
                                    : {}),
                                  ...(state.complexity_tier !== undefined ? { tier: state.complexity_tier } : {}),
                                  ...(failedAttempt?.exitFacts !== undefined
                                    ? { providerExit: failedAttempt.exitFacts }
                                    : {}),
                                  executionContext,
                                });
                              },
                              onSettled: async (observation) => {
                                stepInFlightTicker.current?.stop();
                                await emitTracked({
                                  type: 'group_member_step',
                                  member: observation.member,
                                  skill: observation.skill,
                                  phase: 'result',
                                  outcome: classifyOutcome(observation.outcome),
                                  ...(observation.executionContext === undefined
                                    ? {}
                                    : { executionContext: observation.executionContext }),
                                });
                              },
                            },
                            ...(isVerdictRunIdentityStep(member.name as StepName)
                              ? { runId: branchRunIds.get(member.name) }
                              : {}),
                            ...(isVerdictRunIdentityStep(member.name as StepName)
                              ? {
                                  verifyDispatch: async (result: StepRunResult) => {
                                    await this.stampVerdictRunIdentity(
                                      member.name as StepName,
                                      branchRunIds.get(member.name),
                                    );
                                    const handshake = await this.verdictDispatchHandshake(
                                      member.name as StepName,
                                      branchRunIds.get(member.name),
                                      branchDispatchStartedAt.get(member.name),
                                      result.output,
                                    );
                                    if (handshake) {
                                      const reason =
                                        handshake.reason ??
                                        `post-dispatch verdict write handshake failed for ${member.name}`;
                                      if (this.verifyArtifacts) {
                                        branchHandshakeFailures.set(member.name, handshake);
                                        branchHandshakeRetryReasons.set(member.name, reason);
                                        return reason;
                                      }
                                      // Verification-off groups retain their historic
                                      // dispatch-success semantics. Observe this
                                      // handshake for identity telemetry, but do not
                                      // retain a failure that could affect the join.
                                      branchHandshakeFailures.delete(member.name);
                                      return undefined;
                                    }
                                    branchHandshakeFailures.delete(member.name);
                                    return undefined;
                                  },
                                }
                              : {}),
                            config: this.config,
                            // Task 8 (#817): threaded so sweepStaleReviewArtifacts's
                            // gate_code_validity kill-switch is honored on this
                            // parallel-branch sweep path too.
                            // Shared rate-limit episode: a rate-limited branch waits
                            // on the coordinator WITHOUT blocking its siblings'
                            // dispatch (acceptance flow E) and without burning its
                            // own retry budget.
                            rateLimitEpisode: this.rateLimitEpisode,
                            operatorParkBoundary:
                              this.daemon && this.featureSlug !== undefined ? this.operatorParkBoundary : undefined,
                            // Record each member's completion into the pending
                            // side-channel as soon as ITS OWN branch resolves — not
                            // `state` itself, and not a disk write (that stays the
                            // join's exclusive job, Task 17's single-writer
                            // invariant). A SIGINT/SIGTERM/SIGHUP landing while
                            // siblings are still in flight merges this into `state`
                            // via the signal handlers above; a clean round below
                            // clears it before any halt/allGreen/kickback branching
                            // runs, so those paths are entirely unaffected.
                            onMemberEvent: async (event) => {
                              if (event.phase === 'dispatch') {
                                branchDispatchStartedAt.set(event.member, Date.now());
                              }
                              if (event.phase === 'result' && event.outcome !== 'verdict:pass') {
                                // Successful attempts already stamp and handshake in
                                // verifyDispatch before runGroupBranch settles. Retain
                                // terminal observation only for non-pass outcomes.
                                await this.stampVerdictRunIdentity(
                                  event.member as StepName,
                                  branchRunIds.get(event.member),
                                );
                                const handshake = await this.verdictDispatchHandshake(
                                  event.member as StepName,
                                  branchRunIds.get(event.member),
                                  branchDispatchStartedAt.get(event.member),
                                  memberAttemptResults.get(event.member)?.output,
                                );
                                if (handshake) branchHandshakeFailures.set(event.member, handshake);
                                else branchHandshakeFailures.delete(event.member);
                              }
                              if (event.phase === 'result' && event.outcome === 'verdict:pass') {
                                const syntheticKey = `${builtinGroup.name}__${event.member}`;
                                inFlightGroupCompletions![event.member] = 'done';
                                inFlightGroupCompletions![syntheticKey] = 'done';
                              }
                            },
                          },
                          memberAttemptBudgets.get(member.name)!,
                        );
                      } finally {
                        stepInFlightTicker.current?.stop();
                      }
                    }),
                    cap,
                  );
                } finally {
                  if (validatorResidueBaseline !== undefined) {
                    await quarantineValidationResidue('validation', validatorResidueBaseline);
                  }
                }
              };

              // Task 27: reset the pending-completions side-channel for THIS
              // round only — never touched by any path outside this fan-out
              // and the signal handlers above.
              inFlightGroupCompletions = {};
              let outcomes = await dispatchGroupRound(membership.dispatchable);
              // Round settled (whatever the outcome) — the pending side-channel
              // must never leak into the halt/allGreen/kickback paths below.
              inFlightGroupCompletions = undefined;
              if (signalExitRequested || this.shutdownRequested) return;

              // Task 4 (build-auth-token-check-and-classify, FR-4): an
              // `authFailure` no-verdict is NOT the ordinary "exhausted its
              // retries" infra failure the block below halts loudly on — it is
              // the SAME park-and-poll condition the serial loop already
              // handles (adr-2026-07-04-auth-failure-park-and-poll.md), just
              // surfaced one layer up (group branch instead of serial step).
              // Park on the credential source, then redispatch ONLY the
              // auth-failed member(s) — siblings that already produced a
              // verdict are never re-run, so this never burns retry/escalation
              // budget and never spins the retry ladder.
              const consumedRecoveryTrials = new Set<string>();
              for (;;) {
                const authFailureIdxs = outcomes
                  .map((o, i) => (o.kind === 'no-verdict' && o.reason === 'authFailure' ? i : -1))
                  .filter((i) => i !== -1);
                if (authFailureIdxs.length === 0) break;

                // A group branch carries the provider-owned readiness evidence
                // from its failed dispatch. Park and retry only the members
                // that failed against that exact provider/source pair; a
                // completed sibling (or a member waiting on another source)
                // must never be redispatched as an implicit fallback.
                const failedOutcome = outcomes[authFailureIdxs[0]!]!;
                const authentication = failedOutcome.kind === 'no-verdict' ? failedOutcome.authentication : undefined;
                const retryIdxs = authentication
                  ? authFailureIdxs.filter((idx) => {
                      const outcome = outcomes[idx]!;
                      const candidate = outcome.kind === 'no-verdict' ? outcome.authentication : undefined;
                      return (
                        candidate?.provider === authentication.provider && candidate.source === authentication.source
                      );
                    })
                  : authFailureIdxs;
                const recoverySource = authentication
                  ? `${authentication.provider}:${authentication.source}`
                  : undefined;
                if (recoverySource && consumedRecoveryTrials.has(recoverySource)) break;
                const park = await this.parkOnAuthFailure(
                  authentication ? { actualProvider: authentication.provider, authentication } : undefined,
                );
                if (park.disposition === 'halt') {
                  await closeSettledMembers(outcomes, park.haltReason);
                  await this.writeHaltMarker(park.haltReason + '\n', 'needs-human');
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(park.haltReason);
                  await this.emitLoopHalt(park.haltReason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  if (!this.daemon) {
                    process.off('SIGTERM', sigterm);
                  }
                  return;
                }

                // A failed readiness probe authorizes one real invocation, not
                // one invocation per group member. A ready recheck, however,
                // restores the ordinary group contract: every failed member
                // using that source resumes together.
                const retryIdx = retryIdxs[0]!;
                const retryMembers =
                  park.disposition === 'trial-required'
                    ? [membership.dispatchable[retryIdx]!]
                    : retryIdxs.map((idx) => membership.dispatchable[idx]!);
                if (park.disposition === 'trial-required' && recoverySource) {
                  // Consume the one-shot authorization before dispatch so a
                  // successful or non-auth trial cannot authorize another
                  // same-source member in this recovery episode.
                  consumedRecoveryTrials.add(recoverySource);
                }
                // Auth recovery starts a fresh group branch at attempt one, so
                // its member-level loop cannot distinguish this redispatch from
                // initial fan-out.  Admit it here before it reaches a runner.
                if (
                  this.daemon &&
                  this.featureSlug !== undefined &&
                  this.operatorParkBoundary &&
                  (await this.operatorParkBoundary().catch(() => true))
                ) {
                  for (const index of retryIdxs) {
                    outcomes[index] = { kind: 'parked', attempt: 1 };
                  }
                  break;
                }
                inFlightGroupCompletions = {};
                const retryOutcomes = await dispatchGroupRound(retryMembers);
                inFlightGroupCompletions = undefined;
                if (signalExitRequested || this.shutdownRequested) return;

                for (const [index, outcome] of retryOutcomes.entries()) {
                  outcomes[retryIdxs[index]!] = outcome;
                }

                if (park.disposition === 'trial-required') {
                  const failedTrial = retryOutcomes[0];
                  if (failedTrial?.kind === 'no-verdict' && failedTrial.reason === 'authFailure') {
                    const failedMember = membership.dispatchable[retryIdx]!;
                    // The recovery trial is the bounded fallback for an
                    // unavailable probe. Never route an auth-failed trial back
                    // through parkOnAuthFailure; do not include provider output
                    // in this secret-safe diagnostic.
                    const haltReason =
                      `${CODEX_DISPLAY_NAME} cached-login recovery trial for grouped member "${failedMember.name}" ` +
                      `failed authentication after the readiness probe was unavailable (${formatProbeFailureClassification(park.probeFailure)}).\n` +
                      `Refresh the ${CODEX_DISPLAY_NAME} login, then re-queue this feature.`;
                    await closeSettledMembers(outcomes, haltReason);
                    await this.writeHaltMarker(haltReason + '\n', 'needs-human');
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(haltReason);
                    await this.emitLoopHalt(haltReason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    if (!this.daemon) process.off('SIGTERM', sigterm);
                    return;
                  }
                }
              }

              const permissionDeniedIdx = outcomes.findIndex((outcome) => outcome.kind === 'permission-denied');
              const parkedIdx = outcomes.findIndex((outcome) => outcome.kind === 'parked');
              const hasGenuineFailure = outcomes.some(
                (outcome) =>
                  outcome.kind === 'no-verdict' ||
                  outcome.kind === 'mechanical-fault' ||
                  outcome.kind === 'permission-denied' ||
                  (outcome.kind === 'verdict' && outcome.verdict !== 'pass'),
              );
              if (parkedIdx !== -1 && !hasGenuineFailure) {
                const member = membership.dispatchable[parkedIdx]!;
                const outcome = outcomes[parkedIdx]!;
                // Every branch has settled, including the parked one. Close the
                // fan-out lifecycle as a completed join before the park stop
                // closes remaining admitted scopes, otherwise closeOpenExecutions
                // would invent a conductor-owned parallel_failure.
                await emitTracked({
                  type: 'parallel_completed',
                  step: step.name,
                  branches: membership.dispatchable.map((candidate) => candidate.name),
                });
                const parked = await stopAtOperatorParkBoundary(true, {
                  kind: 'attempt',
                  step: step.name,
                  attempt: outcome.kind === 'parked' ? (outcome.attempt ?? 1) : 1,
                  member: member.name,
                });
                if (parked) return parked;
              }
              if (permissionDeniedIdx !== -1) {
                const outcome = outcomes[permissionDeniedIdx]!;
                const member = membership.dispatchable[permissionDeniedIdx]!;
                if (outcome.kind !== 'permission-denied') {
                  throw new Error('permission-denied outcome index lost its disposition');
                }
                const provider = providerDisplayName(outcome.provider);
                const source = outcome.authentication?.source;
                const haltReason =
                  `${provider} permission review denied a required action for grouped member "${member.name}"` +
                  (source ? ` using the selected ${source} source` : '') +
                  '.\n' +
                  'Review the denied action and re-scope the work to an approved boundary before re-queueing this feature.' +
                  `\nProvider detail: ${outcome.reason}`;
                await closeSettledMembers(outcomes, haltReason);
                await this.writeHaltMarker(haltReason + '\n', 'needs-human');
                await this.persistPendingStateChanges(state, 'persist conductor transition');
                const prUrl = await this.surfaceRemediationPr(haltReason);
                await this.emitLoopHalt(haltReason, prUrl);
                process.off('SIGINT', sigintHandler);
                if (!this.daemon) process.off('SIGTERM', sigterm);
                return;
              }

              // A branch outcome of `verdict: pass` only means the skill
              // dispatch itself succeeded — necessary but NOT sufficient for
              // "this member is truly done". The join recomputes each
              // member's OBJECTIVE gate verdict from on-disk evidence, exactly
              // like the serial walk's own post-dispatch step
              // (computeAndWriteVerdict, conductor.ts ~3547) — the single
              // source of truth this layer recomputes from disk rather than
              // trusting a dispatch's self-report. This also satisfies (b):
              // one `.pipeline/gates/«member».json` write per member, from
              // the core, at join. The write itself is unconditional (Task 17's
              // own acceptance tests assert the gate file exists regardless of
              // verifyArtifacts). Only the ALLGREEN DECISION consults these
              // verdicts, and does so only when `verifyArtifacts` is set —
              // matching the serial walk's own artifact check (line ~2101) —
              // so callers that never opted into artifact verification keep
              // the same dispatch-success-only semantics they always have.
              const dispatchCtx = await this.completionCtx(state);
              const gateVerdicts = new Map<string, GateObjectiveVerdict>();
              for (let idx = 0; idx < membership.dispatchable.length; idx += 1) {
                const member = membership.dispatchable[idx]!;
                const memberName = member.name as StepName;
                const outcome = outcomes[idx];
                if (outcome?.kind === 'verdict' && outcome.verdict === 'pass') {
                  const handshake = branchHandshakeFailures.get(member.name);
                  gateVerdicts.set(
                    memberName,
                    handshake
                      ? { satisfied: false, reason: handshake.reason, checkedAt: Date.now() }
                      : await computeAndWriteVerdict(this.projectRoot, memberName, dispatchCtx, {
                          retainReplayPreservation: false,
                        }),
                  );
                }
              }

              // manual_test's own gate is satisfied merely by the results
              // file existing — the PASS/FAIL verdict lives in the file's
              // FAIL rows, which the gate predicate does not classify.
              // Checked separately here (mirrors the daemon's manual_test→
              // build kickback FAIL-row read, #367). Only consulted by the
              // allGreen decision below when verifyArtifacts is set.
              const hasManualTest = membership.dispatchable.some((m) => m.name === 'manual_test');
              const manualTestFailRows = hasManualTest ? await readManualTestFailRows(this.projectRoot) : [];

              // The runner's `success` merely settles a member; it is not its
              // terminal classification.  A member may be closed successfully
              // only after this join has accepted its own objective evidence.
              // This intentionally emits no state change: the join remains the
              // sole writer of state and gate artifacts.
              const closeClassifiedPassingMembers = async () => {
                for (let index = 0; index < membership.dispatchable.length; index += 1) {
                  const member = membership.dispatchable[index]!;
                  const outcome = outcomes[index];
                  if (outcome?.kind !== 'verdict' || outcome.verdict !== 'pass') continue;
                  if (this.verifyArtifacts && !gateVerdicts.get(member.name)?.satisfied) continue;
                  if (member.name === 'manual_test' && manualTestFailRows.length > 0) continue;
                  await closeSuccessfulMember(member);
                }
              };

              // Tasks 24/25: the serial SHIP tail treats recorded negative-path
              // PLAN_GAP and harmless/within-intent OVER_SCOPE findings as an
              // explicit pass, and routes their halt variants directly. Apply
              // that exact same route result before this join decides whether
              // prd_audit is a failed sibling. The objective verdict remains
              // the evidence baseline on disk; only this round's join receives
              // the serial route's accepted-risk override.
              let prdAuditRoute: CurrentPrdAuditRoute | undefined;
              const prdAuditIdx = membership.dispatchable.findIndex((member) => member.name === 'prd_audit');
              const prdAuditOutcome = prdAuditIdx === -1 ? undefined : outcomes[prdAuditIdx];
              // D3/D4, group path: the branch's own handshake result is the
              // same shared identity seam the serial walk consults above. A
              // recorded failure means this round did not produce prd_audit's
              // verdict, so the routers must not read the prior lap's report —
              // the provider branch's pass outcome alone is not evidence that
              // the artifact on disk belongs to this dispatch.
              if (
                this.verifyArtifacts &&
                prdAuditOutcome?.kind === 'verdict' &&
                prdAuditOutcome.verdict === 'pass' &&
                !branchHandshakeFailures.get('prd_audit')
              ) {
                prdAuditRoute = await this.routeCurrentPrdAudit(state, settledGroupRunIds.get('prd_audit'));
                // Re-score after reconciliation has published the current
                // relation/decision projection. The initial objective verdict
                // predates that publication, so retaining it would persist and
                // emit an obsolete reason for this same audit lap.
                const rescored = await computeAndWriteVerdict(this.projectRoot, 'prd_audit', dispatchCtx, {
                  retainReplayPreservation: false,
                });
                gateVerdicts.set('prd_audit', rescored);
                if (prdAuditRoute.kind === 'record') {
                  const verdict = gateVerdicts.get('prd_audit');
                  if (verdict) {
                    const accepted = { ...verdict, satisfied: true, reason: undefined };
                    gateVerdicts.set('prd_audit', accepted);
                    await writeVerdict(this.projectRoot, 'prd_audit', accepted);
                  }
                }
              }

              // The group join is the same verdict boundary as the serial
              // post-dispatch tail. Emit the final member verdicts only after
              // accepted-risk routing has had a chance to replace prd_audit's
              // computed result, so the event records exactly what this join
              // will use below. A member without a computed verdict did not
              // produce a passing dispatch outcome and must not fabricate one.
              for (const member of membership.dispatchable) {
                const verdict = gateVerdicts.get(member.name);
                if (!verdict) continue;
                await emitTracked({
                  type: 'gate_verdict',
                  step: member.name as StepName,
                  satisfied: verdict.satisfied,
                  reason: verdict.reason,
                });
              }

              const memberSatisfiedAtJoin = (idx: number): boolean => {
                const outcome = outcomes[idx];
                if (outcome.kind !== 'verdict' || outcome.verdict !== 'pass') return false;
                if (!this.verifyArtifacts) return true;
                const member = membership.dispatchable[idx]!;
                if (branchHandshakeFailures.has(member.name)) return false;
                if (!gateVerdicts.get(member.name)?.satisfied) return false;
                if (member.name === 'manual_test' && manualTestFailRows.length > 0) return false;
                return true;
              };

              const allGreen = outcomes.every((_, idx) => memberSatisfiedAtJoin(idx));

              const mechanicalFaultIdx = outcomes.findIndex((outcome) => outcome.kind === 'mechanical-fault');
              if (mechanicalFaultIdx !== -1) {
                const mechanicalFault = outcomes[mechanicalFaultIdx] as MechanicalFaultOutcome;
                const mechanicalFaultMember = membership.dispatchable[mechanicalFaultIdx]!;
                await closeSettledMembers(outcomes);
                // S6.11: a mechanical fault is a no-verdict branch — apply the
                // same step-failure handling: the member is recorded failed and
                // satisfied siblings are retained, with no synthetic gap.
                try {
                  await this.commitStateChanges(state, `fail ${step.name} validation group`, {
                    ...Object.fromEntries(
                      membership.dispatchable.flatMap((member, idx) =>
                        idx !== mechanicalFaultIdx && memberSatisfiedAtJoin(idx)
                          ? [
                              [member.name, 'done'],
                              [`${builtinGroup.name}__${member.name}`, 'done'],
                            ]
                          : [],
                      ),
                    ),
                    [mechanicalFaultMember.name]: 'failed',
                    last_step: step.name,
                  });
                } catch (err) {
                  (this.log ?? console.warn)(
                    `[conductor] validation-group mechanical-fault halt could not persist member state: ` +
                      `${err instanceof Error ? err.message : String(err)}`,
                  );
                }
                await this.haltForValidatorFault(state, mechanicalFault.reason);
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }

              // Task 18: a `no-verdict` outcome means a branch exhausted its
              // retries without ever producing a completion marker — an
              // infra/dispatch failure, not a content verdict. This is NOT the
              // ordinary "some branch failed" case (that's Task 19's kickback/
              // remediation classification): it fails the group LOUDLY and
              // FAST, mirroring the credentials/auth HALT pattern elsewhere in
              // this file (~841, ~882) — write the HALT marker, emit
              // `loop_halt`, and never synthesize a remediation plan or emit a
              // `kickback`. Siblings whose dispatches passed the same joined
              // satisfaction predicate are retained atomically with the failed
              // stamping, so a cleared HALT re-dispatches only the member that
              // failed to produce a verdict.
              const noVerdictIdx = outcomes.findIndex((outcome) => outcome.kind === 'no-verdict');
              if (noVerdictIdx !== -1) {
                const noVerdictOutcome = outcomes[noVerdictIdx] as NoVerdictOutcome;
                const noVerdictMember = membership.dispatchable[noVerdictIdx]!;
                const attemptsSpent = memberAttemptBudgets.get(noVerdictMember.name)!;
                const haltReason =
                  `Validation group "${step.name}" halted: branch "${noVerdictMember.name}" produced ` +
                  `no-verdict after ${attemptsSpent} attempts (${noVerdictOutcome.reason}).`;
                await closeSettledMembers(outcomes);
                await this.writeHaltMarker(haltReason + '\n', 'needs-human');
                // Story 3, negative path: a no-verdict outcome is the validator's
                // own runner dying (thrown branch, terminal error, or exhausted
                // retry budget) — a work failure, not a judgement awaiting a
                // human. It keeps `failed` so the refusal lane can never mask a
                // broken validator.
                const retainedSiblings = Object.fromEntries(
                  membership.dispatchable.flatMap((member, idx) =>
                    idx !== noVerdictIdx && memberSatisfiedAtJoin(idx)
                      ? [
                          [member.name, 'done'],
                          [`${builtinGroup.name}__${member.name}`, 'done'],
                        ]
                      : [],
                  ),
                );
                try {
                  await this.commitStateChanges(state, `fail ${step.name} validation group`, {
                    ...retainedSiblings,
                    [noVerdictMember.name]: 'failed',
                    last_step: step.name,
                  });
                } catch (err) {
                  (this.log ?? console.warn)(
                    `[conductor] validation-group halt could not persist satisfied siblings: ` +
                      `${err instanceof Error ? err.message : String(err)}`,
                  );
                }
                const executionContext = memberExecutionContexts.get(noVerdictMember.name);
                if (executionContext !== undefined) {
                  const result = memberAttemptResults.get(noVerdictMember.name);
                  await emitTracked({
                    type: 'step_failed',
                    step: noVerdictMember.name as StepName,
                    error: haltReason,
                    retryCount: attemptsSpent,
                    ...(result?.effort !== undefined ? { effort: result.effort } : {}),
                    ...(state.complexity_tier !== undefined ? { tier: state.complexity_tier } : {}),
                    ...(result?.observedIntervals !== undefined ? { observedIntervals: result.observedIntervals } : {}),
                    executionContext,
                  });
                }
                // A sibling that already returned a passing branch result did
                // complete its own execution even though the group cannot join
                // green. Close that scope without mutating the group's state or
                // granting a gate verdict; only the single-writer join owns that.
                await closeClassifiedPassingMembers();
                await this.emitLoopHalt(haltReason);
                await emitTracked({
                  type: 'parallel_failure',
                  step: step.name,
                  branch: noVerdictMember.name,
                  error: haltReason,
                });
                process.off('SIGINT', sigintHandler);
                if (!this.daemon) {
                  process.off('SIGTERM', sigterm);
                }
                return;
              }

              if (prdAuditRoute?.kind === 'projection-halt') {
                const reason = renderPrdAuditProjectionHalt(prdAuditRoute.reason);
                await closeSettledMembers(outcomes);
                await this.writeHaltMarker(reason + '\n', 'needs-human');
                await this.persistPendingStateChanges(state, 'persist conductor transition');
                const prUrl = await this.surfaceRemediationPr(reason);
                await this.emitLoopHalt(reason, prUrl);
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }

              if (prdAuditRoute?.kind === 'plan-gap-halt') {
                const reason = `prd-audit halted: needs human DECIDE — ${prdAuditRoute.route.detail}`;
                await this.recordGroupRefusal({
                  state,
                  groupStep: step.name,
                  judgingStep: 'prd_audit',
                  executionContexts: memberExecutionContexts,
                  reason,
                });
                await closeSettledMembers(outcomes);
                await this.writeHaltMarker(reason + '\n', prdAuditRoute.route.haltClass);
                await this.persistPendingStateChanges(state, 'persist conductor transition');
                const prUrl = await this.surfaceRemediationPr(reason);
                await this.emitLoopHalt(reason, prUrl);
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }

              if (prdAuditRoute?.kind === 'over-scope-halt') {
                const reason = renderPrdAuditScopeHalt(
                  prdAuditRoute.route.detail,
                  renderOverScopeDecisionBlock(
                    [...prdAuditRoute.route.undecided, ...prdAuditRoute.route.refused],
                    prdAuditRoute.route.refused,
                    prdAuditRoute.route.defects ?? [],
                  ),
                );
                await this.recordGroupRefusal({
                  state,
                  groupStep: step.name,
                  judgingStep: 'prd_audit',
                  executionContexts: memberExecutionContexts,
                  reason,
                });
                await closeSettledMembers(outcomes);
                await this.writeHaltMarker(reason + '\n', prdAuditRoute.route.haltClass);
                await this.persistPendingStateChanges(state, 'persist conductor transition');
                const prUrl = await this.surfaceRemediationPr(reason);
                await this.emitLoopHalt(reason, prUrl);
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }

              // A fully refused over-scope round is bounded BUILD rework, not
              // an operator halt. Keep its engine-derived evidence attached to
              // the existing group remediation calls below so the group keeps
              // one planner dispatch and one merged rewind.
              const withGroupRefusalReworkContext = (dispatchContext: string): string =>
                withRefusalReworkContext(
                  dispatchContext.replace(
                    'Blocking validation-group gaps at .pipeline/prd-audit.md.',
                    'Blocking prd_audit gaps at .pipeline/prd-audit.md.',
                  ),
                  prdAuditRoute?.kind === 'over-scope-refusal-rework' ? prdAuditRoute.route.refusals : undefined,
                );

              // Keep the terminal planner fault until the group reaches its
              // single generic halt. The manual-test merge consumes a `none`
              // independently (its deterministic BUILD kickback still wins),
              // but an otherwise un-routable validation round must name the
              // final mechanical planner fault rather than silently flatten it
              // into an unsatisfied-gate message.
              let remediationNoPlanReason: string | undefined;

              // `planRemediation` can reject, return no usable plan, or report
              // a cap.  For an all-refused PRD row those are all the same
              // operator-facing outcome as the serial tail: preserve the exact
              // refusal decision block instead of replacing it with join prose.
              // `outcome` is the non-route remediation result that ended the
              // round. Its cause is kept beside the refused block; a planner cap
              // halt keeps its own recoverable class, as the serial tail does.
              // With no outcome the round never dispatched, so a spent allowance
              // is named as a recoverable cap rather than a decision to revisit.
              const haltGroupedRefusalRework = async (outcome?: RefusalRoundOutcome): Promise<boolean> => {
                if (prdAuditRoute?.kind !== 'over-scope-refusal-rework') return false;
                if (outcome?.kind === 'halt' && outcome.routingFence) {
                  const reason = await this.writeRoutingFenceRefusalHalt(
                    outcome.detail,
                    outcome.haltClass,
                    prdAuditRoute.route.refused,
                  );
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  await closeClassifiedPassingMembers();
                  await this.emitLoopHalt(reason);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return true;
                }
                if (outcome?.kind === 'halt' && outcome.haltClass === KICKBACK_CAP_HALT_CLASS) return false;
                const blocker = outcome === undefined ? await refusalReworkAllowanceBlocker() : undefined;
                const reason =
                  blocker !== undefined
                    ? await this.writeRefusalReworkAllowanceHalt(
                        state.feature_desc,
                        prdAuditRoute.route.detail,
                        prdAuditRoute.route.refused,
                        blocker,
                        state.complexity_tier,
                      )
                    : await this.writeRefusalReworkHalt(
                        prdAuditRoute.route.detail,
                        prdAuditRoute.route.refused,
                        refusalRoundFault(outcome),
                      );
                await this.persistPendingStateChanges(state, 'persist conductor transition');
                await closeClassifiedPassingMembers();
                const prUrl = await this.surfaceRemediationPr(reason);
                await this.emitLoopHalt(reason, prUrl);
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return true;
              };

              if (allGreen) {
                const projectionRefusal = await this.projectPendingAsBuiltRemediationFindings();
                if (projectionRefusal !== undefined) {
                  const reason =
                    `Validation group "${step.name}" halted: remediated as-built findings could not be ` +
                    `projected into the verdict artifact — ${projectionRefusal}`;
                  await this.closeOpenExecutions();
                  await this.writeHaltMarker(reason + '\n', 'needs-human');
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(reason);
                  await this.emitLoopHalt(reason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }
                // JOIN — single writer: one consistent state snapshot,
                // regardless of the order branches actually completed in.
                const joinChanges: Record<string, unknown> = {};
                for (const member of membership.dispatchable) {
                  const memberName = member.name as StepName;
                  const syntheticKey = `${builtinGroup.name}__${member.name}`;
                  joinChanges[syntheticKey] = 'done';
                  joinChanges[memberName] = 'done';
                }
                await this.commitStateChanges(state, `join ${builtinGroup.name} verification group`, joinChanges);
                // The group join owns state/gate authority, but each admitted
                // member owns its lifecycle terminal. Its settlement boundary
                // was emitted by group-core before the join's evidence work, so
                // delayed sibling/join work cannot extend its duration.
                for (const member of membership.dispatchable) await closeSuccessfulMember(member);
                await emitTracked({
                  type: 'parallel_completed',
                  step: step.name,
                  branches: membership.dispatchable.map((m) => m.name),
                });
                lastSettledUnit = { kind: 'group', name: builtinGroup.name };
                const postJoinPark = await stopAtOperatorParkBoundary();
                if (postJoinPark) {
                  return postJoinPark;
                }
                continue;
              }

              // A remediable as-built finding joins the other group-owned
              // remediation evidence. DESIGN, malformed, and undelivered-plan
              // verdicts remain terminal and retain their refusal stamping.
              const asBuiltMember = membership.dispatchable.find(
                (member) => member.name === 'architecture_review_as_built',
              );
              const asBuiltUnsatisfied =
                asBuiltMember !== undefined &&
                this.verifyArtifacts &&
                gateVerdicts.get('architecture_review_as_built')?.satisfied !== true;
              if (asBuiltUnsatisfied) {
                const asBuiltGroupRefusedSteps = (): StepName[] =>
                  membership.dispatchable
                    .filter(
                      (member, idx) =>
                        outcomes[idx]?.kind !== 'verdict' ||
                        outcomes[idx]?.verdict !== 'pass' ||
                        (this.verifyArtifacts && gateVerdicts.get(member.name)?.satisfied !== true),
                    )
                    .map((member) => member.name as StepName);
                const prdAuditUnsatisfied = membership.dispatchable.some(
                  (member, idx) =>
                    member.name === 'prd_audit' &&
                    outcomes[idx]?.kind === 'verdict' &&
                    outcomes[idx]?.verdict === 'pass' &&
                    gateVerdicts.get('prd_audit')?.satisfied !== true,
                );
                const asBuiltOutcome = await readAsBuiltRoutingOutcome(this.projectRoot);
                const asBuiltRemediationEnabled =
                  (
                    this.config as HarnessConfig & {
                      architecture_review_as_built?: { remediation?: { enabled?: boolean } };
                    }
                  ).architecture_review_as_built?.remediation?.enabled ?? true;
                // AB-R13 / APPROVED decision 4: the as-built gate's lap budget is
                // the configured, durable `gates.architecture_review_as_built`
                // record that `planRemediation` enforces. `remediationRounds` is a
                // process-local counter shared across gates, so gating here could
                // suppress a lap the gate-local budget still allows — and it reset
                // to zero on every dispatch, so it bounded nothing durably either.
                // The authority is planRemediation's budget, not this counter.
                // AB-R14 / decision 8: this route is a FALLBACK for the coverage
                // gap the consolidated kickback leaves — an as-built
                // blocked-remediable verdict with nothing else failing. It must
                // never preempt `adr-2026-07-10-validation-group-join` decision 3,
                // which merges a manual_test FAIL and review gaps into ONE work
                // order with a single rewind (that merge already admits as-built
                // gaps). Authored as the `if` arm ahead of the consolidated path,
                // it rewound before the merge could attach the FAIL rows. The
                // condition is the guard, not the ordering.
                // Scoped to exactly what decision 3's merge clause covers: a
                // manual_test FAIL in the same round. A mixed PRD/as-built round
                // with no FAIL still belongs to this route — that shared repair,
                // with its single-counted plan growth, is what decision 4 and
                // finding AB-R6 established.
                //
                // AB-R15: the kill switch is part of this condition, not just of
                // the route below. Decision 6 requires
                // `architecture_review_as_built.remediation.enabled: false` to
                // revert EXACTLY to halt-always-on-BLOCKED. Deferring on the FAIL
                // rows alone suppressed the terminal halt even with remediation
                // disabled, so the report fell through to the merge and was
                // remediated anyway — the one behaviour the switch must rule out.
                const consolidatedKickbackOwnsThisRound = asBuiltRemediationEnabled && manualTestFailRows.length > 0;
                const remediableAsBuiltRoute =
                  this.daemon &&
                  asBuiltRemediationEnabled &&
                  asBuiltOutcome.kind === 'blocked-remediable' &&
                  !consolidatedKickbackOwnsThisRound;
                // Planning has side effects: under routed repairs it admits a
                // round. When the merge below owns this round, it is the only
                // planning call, or its plan is refused against the round that
                // an earlier call in this same join just opened.
                const mergeOwnsRemediationPlanning =
                  consolidatedKickbackOwnsThisRound && asBuiltOutcome.kind === 'blocked-remediable';
                if (remediableAsBuiltRoute) {
                  // The join bypasses the serial as-built halt site, so it
                  // must consume the same single-use gate-scoped no-op
                  // baseline before it asks /remediate to route BUILD again.
                  const escalation = await checkKickbackToBuildEscalation('architecture_review_as_built');
                  if (escalation.halt) {
                    // AB-R7 / APPROVED decision 4: a no-op escalation is a
                    // termination-bound exit for THIS gate, so it takes the
                    // existing `kickback-cap` class and lists every finding —
                    // the same terminal shape as an exceeded lap cap. Writing
                    // `needs-human` with no listing hid both which bound was
                    // reached and what remained unrepaired.
                    const reason =
                      `as-built architecture review kickback-to-build no-op: ${escalation.reason}` +
                      renderAsBuiltBlockedFindingDetail(asBuiltOutcome.findings);
                    await this.writeHaltMarker(reason + '\n', KICKBACK_CAP_HALT_CLASS);
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    await closeClassifiedPassingMembers();
                    await this.recordGroupRefusal({
                      state,
                      groupStep: step.name,
                      judgingStep: 'architecture_review_as_built',
                      refusedSteps: asBuiltGroupRefusedSteps(),
                      executionContexts: memberExecutionContexts,
                      reason,
                    });
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                  const evidence: RemediationGateProvenance[] = [];
                  if (prdAuditUnsatisfied) {
                    evidence.push({ gate: 'prd_audit', evidenceFile: '.pipeline/prd-audit.md' });
                  }
                  evidence.push({
                    gate: 'architecture_review_as_built',
                    evidenceFile: AS_BUILT_VERDICT_PATH,
                  });
                  const dispatchContext = withGroupRefusalReworkContext(
                    `Blocking validation-group gaps at ${evidence.map((item) => item.evidenceFile).join(' and ')}. ` +
                      'Plan remediation per the /remediate skill; the engine validates and persists its typed result.',
                  );
                  if (
                    prdAuditRoute?.kind === 'over-scope-refusal-rework' &&
                    !(await refusalReworkAllowanceAvailable())
                  ) {
                    await haltGroupedRefusalRework();
                    return;
                  }
                  remediationRounds++;
                  const remediationOutcome = await (async () => {
                    try {
                      return await this.planRemediation(state, steps, dispatchContext, {
                        source: 'validation-group',
                        evidence,
                      });
                    } catch (error) {
                      if (await haltGroupedRefusalRework(thrownRefusalRoundFault(error))) return undefined;
                      throw error;
                    }
                  })();
                  if (
                    remediationOutcome === undefined ||
                    (remediationOutcome.kind !== 'route' && (await haltGroupedRefusalRework(remediationOutcome)))
                  )
                    return;
                  if (remediationOutcome.kind === 'route') {
                    // Each member closes its own admitted execution before the
                    // group does: a member left open here was later reported as
                    // `step_interrupted` by run-end closeOpen, although it had
                    // returned its verdict.
                    await closeSettledMembers(
                      outcomes,
                      `Validation group "${step.name}" kicked back to ${remediationOutcome.target}: as-built review BLOCKED with remediable findings.`,
                    );
                    await emitTracked({
                      type: 'parallel_failure',
                      step: step.name,
                      branch: 'architecture_review_as_built',
                      error: 'as-built architecture review BLOCKED: remediable findings routed to remediation',
                    });
                    await emitTracked({
                      type: 'kickback',
                      from: step.name,
                      to: remediationOutcome.target,
                      evidence: remediationOutcome.evidence,
                      count: remediationRounds,
                    });
                    pendingRetryHints.set(remediationOutcome.target, remediationOutcome.hint);

                    if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
                      return;
                    }

                    if (remediationOutcome.target === 'build') {
                      for (const provenance of evidence) {
                        await captureKickbackToBuildContext(provenance.gate);
                      }
                    }
                    const navigationIndex = await this.navigateStateBack(state, remediationOutcome.target, steps);
                    const staleChanges: Record<string, unknown> = {};
                    for (const provenance of evidence) {
                      staleChanges[provenance.gate] = 'stale';
                    }
                    await this.commitStateChanges(
                      state,
                      'restage validation gaps after as-built remediation kickback',
                      staleChanges,
                    );
                    i = navigationIndex - 1;
                    continue;
                  }
                  if (remediationOutcome.kind === 'halt') {
                    const reason =
                      `Validation group "${step.name}" halted: needs human DECIDE — ` + remediationOutcome.detail;
                    await this.writeHaltMarker(reason + '\n', remediationOutcome.haltClass ?? 'needs-human');
                    await closeClassifiedPassingMembers();
                    await this.recordGroupRefusal({
                      state,
                      groupStep: step.name,
                      judgingStep: 'architecture_review_as_built',
                      refusedSteps: asBuiltGroupRefusedSteps(),
                      executionContexts: memberExecutionContexts,
                      reason,
                    });
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                  if (remediationOutcome.kind === 'none') {
                    remediationNoPlanReason = remediationOutcome.reason;
                  }
                } else if (
                  !mergeOwnsRemediationPlanning &&
                  this.daemon &&
                  prdAuditUnsatisfied &&
                  (prdAuditRoute?.kind === 'over-scope-refusal-rework'
                    ? await refusalReworkAllowanceAvailable()
                    : remediationRounds < prdAuditRemediationLapCap())
                ) {
                  // Preserve the pre-existing PRD-audit append attempt before
                  // the terminal design/invalid as-built refusal. Its planner
                  // route remains deliberately ignored here.
                  if (
                    prdAuditRoute?.kind === 'over-scope-refusal-rework' &&
                    !(await refusalReworkAllowanceAvailable())
                  ) {
                    await haltGroupedRefusalRework();
                    return;
                  }
                  remediationRounds++;
                  // AB-R11 / APPROVED decision 3: a DESIGN row makes the WHOLE
                  // report halt needs-human, so terminal as-built evidence must
                  // never carry remediation authority. Admitting it here let a
                  // sibling REMEDIABLE row append plan work before the mandatory
                  // whole-report halt. PRD-owned work still proceeds on its own
                  // evidence; only the as-built entry is withheld.
                  const asBuiltEvidenceIsTerminal =
                    asBuiltOutcome.kind === 'blocked-design' || asBuiltOutcome.kind === 'invalid';
                  let terminalAsBuiltRemediation;
                  try {
                    terminalAsBuiltRemediation = await this.planRemediation(
                      state,
                      steps,
                      withGroupRefusalReworkContext(
                        'Blocking validation-group gaps at .pipeline/prd-audit.md and ' +
                          `${AS_BUILT_VERDICT_PATH}. Plan remediation per the ` +
                          '/remediate skill; the engine validates and persists its typed result.',
                      ),
                      {
                        source: 'validation-group',
                        consolidatedManualTestFail: manualTestFailRows.length > 0,
                        ...(manualTestFailRows.length > 0
                          ? { consolidatedManualTestFailRows: manualTestFailRows }
                          : {}),
                        evidence: [
                          { gate: 'prd_audit', evidenceFile: '.pipeline/prd-audit.md' },
                          ...(asBuiltEvidenceIsTerminal
                            ? []
                            : [
                                {
                                  gate: 'architecture_review_as_built' as const,
                                  evidenceFile: AS_BUILT_VERDICT_PATH,
                                },
                              ]),
                        ],
                      },
                    );
                  } catch (error) {
                    if (await haltGroupedRefusalRework(thrownRefusalRoundFault(error))) return;
                    throw error;
                  }
                  if (
                    terminalAsBuiltRemediation.kind !== 'route' &&
                    (await haltGroupedRefusalRework(terminalAsBuiltRemediation))
                  )
                    return;
                } else if (
                  this.daemon &&
                  prdAuditUnsatisfied &&
                  prdAuditRoute?.kind === 'over-scope-refusal-rework' &&
                  !(mergeOwnsRemediationPlanning && (await refusalReworkAllowanceAvailable()))
                ) {
                  await haltGroupedRefusalRework();
                  return;
                }
                // AB-R14 / decision 8: when the consolidated kickback owns this
                // round, an all-REMEDIABLE as-built verdict must NOT halt here —
                // it has to reach the manual-test merge below so both streams
                // become one work order. Every terminal outcome (DESIGN,
                // invalid, undelivered PLAN_GAP) still halts exactly as before.
                if (!consolidatedKickbackOwnsThisRound || asBuiltOutcome.kind !== 'blocked-remediable') {
                  const asBuiltReason =
                    gateVerdicts.get('architecture_review_as_built')?.reason ??
                    'as-built architecture review gate unsatisfied';
                  const remediationCause =
                    asBuiltOutcome.kind === 'blocked-remediable'
                      ? !asBuiltRemediationEnabled
                        ? 'remediation is disabled by architecture_review_as_built.remediation.enabled'
                        : !this.daemon
                          ? 'remediation runs only in daemon mode'
                          : remediationNoPlanReason
                      : undefined;
                  const reason =
                    `Validation group "${step.name}" halted: ${asBuiltReason}` +
                    (remediationCause ? ` — remediation did not route: ${remediationCause}` : '') +
                    (asBuiltOutcome.kind === 'blocked-design' ||
                    asBuiltOutcome.kind === 'blocked-remediable' ||
                    asBuiltOutcome.kind === 'invalid'
                      ? renderAsBuiltBlockedFindingDetail(asBuiltOutcome.findings)
                      : '');
                  const recordingFault =
                    asBuiltOutcome.kind === 'blocked-design'
                      ? await this.recordAsBuiltNeedsHumanFindings(
                          (asBuiltOutcome.findings ?? []).map((finding) => ({
                            findingId: finding.id,
                            attemptId: this.currentRunId ?? 'unknown-attempt',
                            class: finding.class,
                            reference: finding.reference,
                            summary: finding.summary,
                          })),
                          reason,
                        )
                      : undefined;
                  if (recordingFault !== undefined) {
                    await this.writeHaltMarker(recordingFault + '\n', 'needs-human');
                    await closeClassifiedPassingMembers();
                    await this.emitLoopHalt(recordingFault);
                    process.off('SIGINT', sigintHandler);
                    if (!this.daemon) process.off('SIGTERM', sigterm);
                    return;
                  }
                  await this.writeHaltMarker(
                    reason + '\n',
                    asBuiltOutcome.kind === 'plan-gap-undelivered' ? 'plan-gap' : 'needs-human',
                  );
                  await closeClassifiedPassingMembers();
                  await this.recordGroupRefusal({
                    state,
                    groupStep: step.name,
                    judgingStep: 'architecture_review_as_built',
                    // Siblings that missed their own gate are ended by this halt
                    // too; leaving them unstamped understated the group's exit.
                    refusedSteps: membership.dispatchable
                      .filter(
                        (member, idx) =>
                          outcomes[idx]?.kind !== 'verdict' ||
                          outcomes[idx]?.verdict !== 'pass' ||
                          (this.verifyArtifacts && gateVerdicts.get(member.name)?.satisfied !== true),
                      )
                      .map((member) => member.name as StepName),
                    executionContexts: memberExecutionContexts,
                    reason,
                  });
                  await this.emitLoopHalt(reason);
                  process.off('SIGINT', sigintHandler);
                  if (!this.daemon) process.off('SIGTERM', sigterm);
                  return;
                }
              }

              // Task 20 (adr-2026-07-10-validation-group-join.md): MT-only
              // failure — deterministic kickback parity. When manual_test is
              // the group's ONLY objective failure (its own FAIL rows) and
              // every sibling genuinely satisfied its own gate, this is the
              // exact daemon-mode manual_test→build kickback the pre-parallel
              // serial walk always used — route through the SAME shared
              // classification (handleManualTestFailKickback) instead of the
              // generic "fail loudly" below. Deterministic only: zero
              // /remediate dispatches for this failure shape. Mixed failures
              // (manual_test + another validator, or another validator alone)
              // remain out of scope here — Tasks 21-24.
              // Task 22 (adr-2026-07-10-validation-group-join.md): tracks
              // whether the merged-work-order path below already dispatched
              // (routed, halted, or returned) for this join round, so Task
              // 21's block never re-dispatches /remediate a second time for
              // the same round.
              let mtMergeHandled = false;

              if (this.daemon && hasManualTest && manualTestFailRows.length > 0) {
                const manualTestIdx = membership.dispatchable.findIndex((m) => m.name === 'manual_test');
                const siblingsSatisfied = outcomes.every((outcome, idx) => {
                  if (idx === manualTestIdx) return true;
                  if (outcome.kind !== 'verdict' || outcome.verdict !== 'pass') return false;
                  if (!this.verifyArtifacts) return true;
                  const member = membership.dispatchable[idx]!;
                  return gateVerdicts.get(member.name)?.satisfied === true;
                });
                const manualTestOutcome = outcomes[manualTestIdx];
                if (
                  siblingsSatisfied &&
                  manualTestOutcome?.kind === 'verdict' &&
                  manualTestOutcome.verdict === 'pass'
                ) {
                  const outcome = await handleManualTestFailKickback(manualTestFailRows);
                  if (outcome.action === 'return') return;
                  i = outcome.nextIndex;
                  continue;
                }

                // Task 22: manual_test FAILed AND at least one other validator
                // in the SAME join round has its own gate unsatisfied (not
                // merely "siblingsSatisfied === false" for an infra reason —
                // gapMemberNamesForMerge below is the same "verdict pass but
                // gate unsatisfied" predicate Task 21 uses). Rather than two
                // separate navigateBacks — one deterministic MT->build, one
                // LLM-routed — dispatch /remediate exactly once for the
                // non-MT gaps, then merge: the final target is the earliest
                // of MT's forced 'build' target and the routed disposition's
                // target (over the union), and the retry hint concatenates
                // the deterministic MT FAIL rows with the remediation
                // guidance so a single pass at the merged target sees BOTH
                // evidence streams.
                const gapMemberNamesForMerge = membership.dispatchable
                  .filter((member, idx) => {
                    if (member.name === 'manual_test') return false;
                    const outcome = outcomes[idx];
                    if (outcome?.kind !== 'verdict' || outcome.verdict !== 'pass') return false;
                    if (!this.verifyArtifacts) return false;
                    return gateVerdicts.get(member.name)?.satisfied !== true;
                  })
                  .map((member) => member.name as StepName);

                // Task 24 (adr-2026-07-10-validation-group-join.md): budget
                // parity — the join must respect the SAME MAX_KICKBACKS_PER_GATE
                // remediation-round budget as the serial gate-driven tail. Once
                // exhausted, never dispatch /remediate again; fall straight to
                // the deterministic manual_test kickback fallback below (it has
                // its own separate manualTestSelfHeals budget, so it can still
                // make progress — or halt on its own cap/D2 no-op guard —
                // exactly like the serial baseline does when its LLM-routed
                // budget runs out).
                if (
                  gapMemberNamesForMerge.length > 0 &&
                  (prdAuditRoute?.kind === 'over-scope-refusal-rework'
                    ? await refusalReworkAllowanceAvailable()
                    : remediationRounds <
                      (await validationJoinRemediationRoundCap(this.projectRoot, this.config, state.complexity_tier)))
                ) {
                  mtMergeHandled = true;
                  const evidence: RemediationGateProvenance[] = [];
                  if (gapMemberNamesForMerge.includes('prd_audit' as StepName)) {
                    evidence.push({ gate: 'prd_audit', evidenceFile: '.pipeline/prd-audit.md' });
                  }
                  if (gapMemberNamesForMerge.includes('architecture_review_as_built' as StepName)) {
                    evidence.push({
                      gate: 'architecture_review_as_built',
                      evidenceFile: AS_BUILT_VERDICT_PATH,
                    });
                  }
                  const dispatchContext = withGroupRefusalReworkContext(
                    `Blocking validation-group gaps at ${evidence.map((item) => item.evidenceFile).join(' and ')}. ` +
                      'Plan remediation per the /remediate skill; the engine validates and persists its typed result.',
                  );

                  if (
                    prdAuditRoute?.kind === 'over-scope-refusal-rework' &&
                    !(await refusalReworkAllowanceAvailable())
                  ) {
                    await haltGroupedRefusalRework();
                    return;
                  }
                  remediationRounds++;
                  const remediationOutcome = await (async () => {
                    try {
                      return await this.planRemediation(state, steps, dispatchContext, {
                        source: 'validation-group',
                        consolidatedManualTestFail: manualTestFailRows.length > 0,
                        ...(manualTestFailRows.length > 0
                          ? { consolidatedManualTestFailRows: manualTestFailRows }
                          : {}),
                        evidence,
                      });
                    } catch (error) {
                      if (await haltGroupedRefusalRework(thrownRefusalRoundFault(error))) return undefined;
                      throw error;
                    }
                  })();
                  if (
                    remediationOutcome === undefined ||
                    (remediationOutcome.kind !== 'route' && (await haltGroupedRefusalRework(remediationOutcome)))
                  )
                    return;

                  if (remediationOutcome.kind === 'route') {
                    // Merge the two targets: MT's forced 'build' vs. the
                    // routed disposition's target — whichever is earlier in
                    // step order wins. planRemediation already HALTed (above,
                    // inside planRemediation) if the routed-only target were
                    // DECIDE-phase, so any target reaching here is safe to
                    // route to.
                    const buildIdx = steps.findIndex((s) => s.name === 'build');
                    const routedIdx = steps.findIndex((s) => s.name === remediationOutcome.target);
                    const mergedTarget: StepName =
                      routedIdx >= 0 && routedIdx < buildIdx ? remediationOutcome.target : 'build';

                    const mtEvidence = manualTestFailRows.join('\n');
                    const mtHint =
                      `manual-test FAILED with these results:\n${mtEvidence}\nRead ` +
                      `.pipeline/manual-test-results.md (latest attempt section) for full ` +
                      `evidence. The plan's task list may already be complete — these are ` +
                      `BUGS in the shipped code. Implement and COMMIT fixes for each FAIL; ` +
                      `the manual_test gate refuses a FAIL→PASS rewrite that adds no new ` +
                      `commits, and manual-test re-runs after this build.`;
                    const mergedHint = `${mtHint}\n\n${remediationOutcome.hint}`;

                    await closeSettledMembers(
                      outcomes,
                      `Validation group "${step.name}" kicked back to ${mergedTarget}: manual_test FAIL with remediation.`,
                    );
                    await emitTracked({
                      type: 'kickback',
                      from: step.name,
                      to: mergedTarget,
                      evidence: `manual_test: ${mtEvidence}; ${remediationOutcome.evidence}`,
                      count: remediationRounds,
                    });
                    pendingRetryHints.set(mergedTarget, mergedHint);

                    if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
                      return;
                    }

                    await captureKickbackToBuildContext('manual_test');
                    const navigationIndex = await this.navigateStateBack(state, mergedTarget, steps);
                    // manual_test is `failed` (deterministic FAIL rows), not
                    // `done` — restage it explicitly for the tail, same as
                    // handleManualTestFailKickback does.
                    const staleChanges: Record<string, unknown> = { manual_test: 'stale' };
                    for (const name of gapMemberNamesForMerge) {
                      staleChanges[name] = 'stale';
                    }
                    await this.commitStateChanges(
                      state,
                      'restage validation group after kickback',
                      filterRestageChanges(state, staleChanges),
                    );
                    i = navigationIndex - 1; // for-loop i++ lands on the merged target
                    continue;
                  }

                  if (remediationOutcome.kind === 'halt') {
                    const reason =
                      `Validation group "${step.name}" halted: needs human DECIDE — ` + remediationOutcome.detail;
                    await this.writeHaltMarker(reason + '\n', remediationOutcome.haltClass ?? 'needs-human');
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }

                  // Task 24: remediationOutcome.kind === 'none' — the /remediate
                  // planner produced no usable typed plan for the non-MT gaps.
                  // The deterministic manual_test
                  // kickback stream is entirely independent of that LLM planner
                  // — it must still proceed rather than dead-ending in the
                  // generic "fail loudly" path below.
                  const fallbackOutcome = await handleManualTestFailKickback(manualTestFailRows);
                  if (fallbackOutcome.action === 'return') return;
                  i = fallbackOutcome.nextIndex;
                  continue;
                } else if (gapMemberNamesForMerge.length > 0) {
                  if (await haltGroupedRefusalRework()) return;
                  // Task 24: budget parity — remediationRounds is already at
                  // MAX_KICKBACKS_PER_GATE, so /remediate is never dispatched
                  // again this round. The deterministic manual_test kickback
                  // has its OWN separate budget (manualTestSelfHeals) and D2
                  // no-op guard, so it still gets a chance to make progress —
                  // or halts on that guard/cap — exactly like the serial gate
                  // loop's own budget-exhausted fallback (e.g.
                  // classifyPrdAuditGaps) does.
                  mtMergeHandled = true;
                  const fallbackOutcome = await handleManualTestFailKickback(manualTestFailRows);
                  if (fallbackOutcome.action === 'return') return;
                  i = fallbackOutcome.nextIndex;
                  continue;
                }
              }

              // Task 21 (adr-2026-07-10-validation-group-join.md): mixed
              // failure — one or more of prd_audit/architecture_review_as_built
              // failed their OWN objective gate (verdict dispatched fine, but
              // the artifact holds blocking gaps/BLOCKED), independent of
              // whether manual_test itself passed. This is the SAME /remediate
              // planner the serial gate-driven tail dispatches for these gates
              // (planRemediation), invoked exactly ONCE here for the whole
              // group with a dispatch context enumerating the union of every
              // failing member's evidence file — never manual_test's FAIL
              // rows, which are deterministic-only (Task 20) and never handed
              // to the LLM planner for re-classification. The full merged
              // work order (earliest target across MT + this union, hint
              // concatenation) lands in Task 22; this task only covers the
              // no-manual_test-in-play / manual_test-passed shape.
              if (
                !mtMergeHandled &&
                this.daemon &&
                (prdAuditRoute?.kind === 'over-scope-refusal-rework'
                  ? await refusalReworkAllowanceAvailable()
                  : remediationRounds <
                    (await validationJoinRemediationRoundCap(this.projectRoot, this.config, state.complexity_tier)))
              ) {
                const gapMemberNames = membership.dispatchable
                  .filter((member, idx) => {
                    if (member.name === 'manual_test') return false;
                    const outcome = outcomes[idx];
                    if (outcome?.kind !== 'verdict' || outcome.verdict !== 'pass') return false;
                    if (!this.verifyArtifacts) return false;
                    return gateVerdicts.get(member.name)?.satisfied !== true;
                  })
                  .map((member) => member.name as StepName);

                if (gapMemberNames.length > 0) {
                  // D2 (#647) parity with the serial gate loop: a gap member
                  // re-failing right after a prior join-routed kickback-to-build
                  // cycle that made zero net progress on an unchanged verdict
                  // escalates to HALT here instead of spending another
                  // remediation round. Same single-use captured-context guard
                  // the serial prd_audit path consults (~line 3954), keyed per
                  // gap member (the capture below stores one per member).
                  for (const gapName of gapMemberNames) {
                    const gapEscalation = await checkKickbackToBuildEscalation(gapName);
                    if (gapEscalation.halt) {
                      const reason = `${gapName} kickback-to-build no-op: ${gapEscalation.reason}`;
                      await this.writeHaltMarker(reason + '\n', 'needs-human');
                      const prUrl = await this.surfaceRemediationPr(reason);
                      await this.emitLoopHalt(reason, prUrl);
                      process.off('SIGINT', sigintHandler);
                      if (!this.daemon) {
                        process.off('SIGTERM', sigterm);
                      }
                      return;
                    }
                  }
                  const evidence: RemediationGateProvenance[] = [];
                  if (gapMemberNames.includes('prd_audit' as StepName)) {
                    evidence.push({ gate: 'prd_audit', evidenceFile: '.pipeline/prd-audit.md' });
                  }
                  if (gapMemberNames.includes('architecture_review_as_built' as StepName)) {
                    evidence.push({
                      gate: 'architecture_review_as_built',
                      evidenceFile: AS_BUILT_VERDICT_PATH,
                    });
                  }
                  const dispatchContext = withGroupRefusalReworkContext(
                    `Blocking validation-group gaps at ${evidence.map((item) => item.evidenceFile).join(' and ')}. ` +
                      'Plan remediation per the /remediate skill; the engine validates and persists its typed result.',
                  );

                  if (
                    prdAuditRoute?.kind === 'over-scope-refusal-rework' &&
                    !(await refusalReworkAllowanceAvailable())
                  ) {
                    await haltGroupedRefusalRework();
                    return;
                  }
                  remediationRounds++;
                  const remediationOutcome = await (async () => {
                    try {
                      return await this.planRemediation(state, steps, dispatchContext, {
                        source: 'validation-group',
                        evidence,
                      });
                    } catch (error) {
                      if (await haltGroupedRefusalRework(thrownRefusalRoundFault(error))) return undefined;
                      throw error;
                    }
                  })();
                  if (
                    remediationOutcome === undefined ||
                    (remediationOutcome.kind !== 'route' && (await haltGroupedRefusalRework(remediationOutcome)))
                  )
                    return;

                  if (remediationOutcome.kind === 'route') {
                    await closeSettledMembers(
                      outcomes,
                      `Validation group "${step.name}" kicked back to ${remediationOutcome.target}: ${gapMemberNames.join(', ')} gaps routed to remediation.`,
                    );
                    await emitTracked({
                      type: 'kickback',
                      from: step.name,
                      to: remediationOutcome.target,
                      evidence: remediationOutcome.evidence,
                      count: remediationRounds,
                    });
                    pendingRetryHints.set(remediationOutcome.target, remediationOutcome.hint);

                    if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
                      return;
                    }

                    if (remediationOutcome.target === 'build') {
                      // D2 parity: capture one no-op-guard context PER gap
                      // member (not the group's entry step name, which varies
                      // with where the loop re-enters the group) so the
                      // escalation consult above finds it on the next join
                      // round regardless of entry point.
                      for (const gapName of gapMemberNames) {
                        await captureKickbackToBuildContext(gapName);
                      }
                    }
                    const navigationIndex = await this.navigateStateBack(state, remediationOutcome.target, steps);
                    const staleChanges: Record<string, unknown> = {};
                    for (const name of gapMemberNames) {
                      staleChanges[name] = 'stale';
                    }
                    await this.commitStateChanges(
                      state,
                      'restage validation gaps after kickback',
                      filterRestageChanges(state, staleChanges),
                    );
                    i = navigationIndex - 1; // for-loop i++ lands on the target step
                    continue;
                  }

                  if (remediationOutcome.kind === 'halt') {
                    const reason =
                      `Validation group "${step.name}" halted: needs human DECIDE — ` + remediationOutcome.detail;
                    await this.writeHaltMarker(reason + '\n', remediationOutcome.haltClass ?? 'needs-human');
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }

                  // remediationOutcome.kind === 'none' — no usable plan; fall
                  // through to the generic "fail loudly" path below, carrying
                  // the last named mechanical fault to its HALT text.
                  remediationNoPlanReason = remediationOutcome.reason;
                }
              } else if (!mtMergeHandled && this.daemon && prdAuditRoute?.kind === 'over-scope-refusal-rework') {
                await haltGroupedRefusalRework();
                return;
              }

              // Non-green join with no classified route left (Tasks 18-24 all
              // declined or exhausted): fail the group LOUDLY, exactly like the
              // serial walk's own auto-mode step failure — write the HALT
              // marker naming each member that missed its gate and emit
              // `loop_halt`, never a bare step_failed + silent return (which a
              // supervising daemon can only classify as "loop ended without
              // DONE or HALT" and park). Preserves the #367 guarantee the
              // serial walk gave these same steps: a manual_test FAIL or a
              // no-evidence gate miss HALTs — it is never silently dropped.
              const failedMembers = membership.dispatchable.filter((member, idx) => {
                const outcome = outcomes[idx];
                if (outcome?.kind !== 'verdict' || outcome.verdict !== 'pass') return true;
                if (!this.verifyArtifacts) return false;
                if (!gateVerdicts.get(member.name)?.satisfied) return true;
                if (member.name === 'manual_test' && manualTestFailRows.length > 0) return true;
                return false;
              });
              const failedMemberReasons = failedMembers.map((member) => {
                if (member.name === 'manual_test' && manualTestFailRows.length > 0) {
                  return `step 'manual_test' failed: FAIL rows in .pipeline/manual-test-results.md`;
                }
                const verdict = gateVerdicts.get(member.name);
                return `step '${member.name}' failed: ${verdict?.reason ?? 'gate unsatisfied'}`;
              });
              // Preserve a more specific pre-existing HALT reason (e.g. a
              // pre-flight credentials check) — same convention as the serial
              // walk's generic HALT (adr-2026-07-04-auth-failure-park-and-poll).
              const existingGroupHalt = await readFile(join(this.projectRoot, LOOP_HALT_MARKER), 'utf-8').catch(
                () => null,
              );
              const groupHaltReason =
                existingGroupHalt && existingGroupHalt.trim().length > 0
                  ? existingGroupHalt.trim()
                  : `Validation group "${step.name}" halted in auto mode: ` +
                    (failedMemberReasons.length > 0 ? failedMemberReasons.join('; ') : 'non-green branch outcome') +
                    (remediationNoPlanReason ? ` — remediation did not route: ${remediationNoPlanReason}` : '');
              if (!existingGroupHalt || existingGroupHalt.trim().length === 0) {
                await this.writeHaltMarker(groupHaltReason + '\n', 'needs-human');
              }
              await closeClassifiedPassingMembers();
              // Attribute the refusal to the first member that actually failed
              // its own gate; with none identified the group entry is the only
              // honest subject left.
              await this.recordGroupRefusal({
                state,
                groupStep: step.name,
                judgingStep: (failedMembers[0]?.name as StepName | undefined) ?? step.name,
                refusedSteps: failedMembers.map((member) => member.name as StepName),
                executionContexts: memberExecutionContexts,
                reason: groupHaltReason,
              });
              await this.emitLoopHalt(groupHaltReason);
              process.off('SIGINT', sigintHandler);
              if (!this.daemon) {
                process.off('SIGTERM', sigterm);
              }
              return;
            } finally {
              // A retained width-one round can halt before its join path
              // emits a terminal. Close that group-owned execution here so
              // every exit from the fan-out has exactly one lifecycle end.
              const groupExecutionKey = `parallel:${step.name}`;
              if (
                this.executionLifecycle.openExecutions.has(groupExecutionKey) &&
                !this.executionLifecycle.isClosing(groupExecutionKey)
              ) {
                await emitTracked({
                  type: 'parallel_failure',
                  step: step.name,
                  branch: 'conductor',
                  error: 'validation group round exited without a join terminal',
                });
              }
              // Task 4 (#788): unconditional clear, mirroring the ordinary
              // per-step dispatch's finally — this round is done (all-green,
              // halted, or kicked back) either way.
              removePhaseMarker(this.projectRoot);
              cleanupEmptyPipelineDirIfNotPreexisting();
            }
          }
        }

        // Check gate: all prerequisites must be satisfied
        const gate = checkGate(step, state);
        if (!gate.passed) {
          await emitTracked({ type: 'gate_blocked', step: step.name, reason: gate.reason });
          // A pending predecessor remains runnable in the ordinary forward
          // walk, so preserve the existing generic daemon backstop for that
          // selected-entry shape. Only the residual state — every direct
          // prerequisite is already non-runnable — needs an immediate,
          // actionable HALT naming the durable blocker.
          const noRunnablePrerequisite = gate.unsatisfied.every(
            (prerequisite) => getStepStatus(state, prerequisite) !== 'pending',
          );
          if (this.daemon && noRunnablePrerequisite) {
            const prerequisites = gate.unsatisfied.map(
              (prerequisite) => `${prerequisite} (${getStepStatus(state, prerequisite)})`,
            );
            const haltReason =
              `Step '${step.name}' is blocked by unsatisfied prerequisite${prerequisites.length === 1 ? '' : 's'}: ` +
              prerequisites.join(', ') +
              '. Operator action is required before this run can continue.';
            await this.writeHaltMarker(haltReason + '\n', 'needs-human');
            await this.emitLoopHalt(haltReason);
          } else if (this.daemon) {
            // Any reachable `pending` prerequisite makes the block recoverable,
            // whatever its order relative to a `failed` sibling.
            const resolvablePrerequisiteIndex = earliestResolvablePrerequisiteIndex(
              steps,
              state,
              step,
              i,
              (prerequisite) => getStepStatus(state, prerequisite) === 'pending',
            );
            if (resolvablePrerequisiteIndex >= 0) {
              const prerequisites = gate.unsatisfied.map(
                (prerequisite) => `${prerequisite} (${getStepStatus(state, prerequisite)})`,
              );
              const haltReason =
                `Step '${step.name}' is blocked by unsatisfied prerequisite${prerequisites.length === 1 ? '' : 's'}: ` +
                prerequisites.join(', ') +
                '. The daemon will re-dispatch the feature from an earlier reachable prerequisite.';
              await this.writeHaltMarker(haltReason + '\n', 'mechanical');
              await this.emitLoopHalt(haltReason);
            } else {
              const prerequisites = gate.unsatisfied.map(
                (prerequisite) => `${prerequisite} (${getStepStatus(state, prerequisite)})`,
              );
              const haltReason =
                `Step '${step.name}' is blocked by unreachable pending prerequisite${prerequisites.length === 1 ? '' : 's'}: ` +
                prerequisites.join(', ') +
                '. Operator action is required before this run can continue.';
              await this.writeHaltMarker(haltReason + '\n', 'needs-human');
              await this.emitLoopHalt(haltReason);
            }
          }
          process.off('SIGINT', sigintHandler);
          process.off('SIGTERM', sigterm);
          return;
        }

        // Publication is a safety boundary, not merely the next registry
        // node. Always re-evaluate current-HEAD validation here, including
        // when `fromStep: 'finish'` intentionally bypassed the resume clamp.
        if (step.name === 'finish') {
          const nonGreen = await this.nonGreenFinishValidators(state);
          if (nonGreen.length > 0) {
            for (const member of nonGreen) {
              if (member.name === 'test_suite') this.testSuiteRequiresAggregate = true;
              finishFenceEvidenceTargets.add(member.name);
              await this.saveConductorStepStatus(state, member.name, 'stale');
              await emitTracked({
                type: 'gate_verdict',
                step: member.name,
                satisfied: member.verdict.satisfied,
                reason: member.reason,
              });
            }
            const target = nonGreen[0]!;
            await emitTracked({
              type: 'kickback',
              from: 'finish',
              to: target.name,
              evidence: `finish validation fence: ${target.reason}`,
              count: 1,
            });
            const targetIndex = indexOf(target.name);
            i = targetIndex - 1;
            continue;
          }
        }

        // Self-host release gates (TR-7/10): a harness self-build must clear
        // the VERSION-approval and release-artifact gates BEFORE `finish` runs,
        // because the auto-mode finish prompt opens the PR itself. A failing gate
        // has already written `.pipeline/HALT`; park the feature (no PR) instead
        // of dispatching finish. The daemon never opens a PR with an unapproved
        // bump or a failing migration state, and never merges.
        if (this.isSelfBuild() && step.name === 'finish') {
          const verdict = await this.runSelfHostFinishGates(state.worktree_branch);
          if (!verdict.ok) {
            await this.commitStateChanges(state, 'restage failed self-host finish gate', {
              [step.name]: 'stale',
            });
            await this.emitLoopHalt(verdict.reason);
            process.off('SIGINT', sigintHandler);
            process.off('SIGTERM', sigterm);
            return;
          }
        }

        const preDispatchPark = await stopAtOperatorParkBoundary();
        if (preDispatchPark) {
          return preDispatchPark;
        }

        // A remediation append records its authorization, but deliberately
        // does not spend it.  This closure is invoked at the final BUILD
        // admission point below, after every refusal that can decline the
        // dispatch (including the protected-artifact seal).
        const settleBuildPendingRepair = async (): Promise<boolean> => {
          if (step.name !== 'build') return false;
          let settlement: Awaited<ReturnType<typeof settlePendingRepair>> | RoundSettlementResult | undefined;
          let settlementFailure: string | undefined;
          let settlementLedger: Awaited<ReturnType<typeof readKickbackLedger>> | undefined;
          let settlementGrowth: PlanGrowth | undefined;
          let growthCap: number | undefined;
          let settlementAuthoredSource: 'plan' | 'ledger' | 'unresolved' | undefined;
          let routedSettlement = false;
          try {
            settlementLedger = await readKickbackLedger(this.projectRoot);
            if (isUnreadableKickbackLedger(settlementLedger) || isUnreadableKickbackGrowth(settlementLedger)) {
              throw new Error('kickback ledger is unreadable');
            }
            const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
            const cursor = slug ? await this.resolveActiveChild(this.projectRoot, slug) : undefined;
            const execution = cursor && slug ? resolveExecutionChild(cursor, slug) : undefined;
            routedSettlement = execution?.source === 'routed-host';
            // A routed round owns a receipt instead of a flat pendingRepair.
            // Either durable admission shape needs its budget settled before
            // the provider can receive BUILD.
            if (settlementLedger.pendingRepair === undefined && execution?.source !== 'routed-host') return false;
            const budgets = await pendingRepairSettlementBudgets(
              this.projectRoot,
              this.config,
              settlementLedger,
              state.complexity_tier,
            );
            growthCap = budgets[0]?.growthCap;
            settlementGrowth = budgets[0]?.growth;
            settlementAuthoredSource = budgets[0]?.authoredSource;
            if (
              slug &&
              cursor !== undefined &&
              execution?.source === 'routed-host' &&
              execution.roundId !== undefined
            ) {
              const routed = await settleRoundAtDispatch({
                projectRoot: this.projectRoot,
                slug,
                roundId: execution.roundId,
                dispatchingChild: execution.target.child,
                budgets,
                routing: { cursor, config: this.config },
              });
              switch (routed.kind) {
                case 'settled':
                case 'acknowledged':
                case 'exhausted':
                  settlement = routed;
                  break;
                case 'refused':
                case 'halted':
                  settlementFailure = routed.reason;
                  break;
              }
            } else {
              settlement = await settlePendingRepair(this.projectRoot, budgets, {
                events: { emit: (event) => this.events.emit(event) },
              });
            }
          } catch (error) {
            // A malformed pending record is intentionally indistinguishable
            // from exhausted remediation allowance at this boundary. It must
            // not be bypassed merely because it cannot safely be charged.
            settlementFailure = error instanceof Error ? error.message : String(error);
          }

          if (settlement?.kind === 'exhausted' || settlementFailure !== undefined) {
            const gate = settlement?.kind === 'exhausted' ? settlement.gate : 'prd_audit';
            const allowance = settlement?.kind === 'exhausted' ? settlement.allowance : 'growth';
            const routedExhaustion = settlement?.kind === 'exhausted' && 'round' in settlement ? settlement : undefined;
            const refusedRound = routedExhaustion?.round;
            const pendingTasks = settlementLedger?.pendingRepair?.taskIds ?? [];
            const prdAuditCriteria = settlementLedger?.pendingRepair?.prdAuditCriteria ?? [];
            const legacyPendingAsBuiltFindings = settlementLedger?.pendingAsBuiltRemediationFindings ?? [];
            const pendingAsBuiltFindings = refusedRound?.pendingAsBuiltFindings ?? legacyPendingAsBuiltFindings;
            const asBuiltFindingIds = pendingAsBuiltFindings.map((finding) => finding.finding);
            const haltingFindings = gate === 'architecture_review_as_built' ? asBuiltFindingIds : prdAuditCriteria;
            const otherGate = gate === 'architecture_review_as_built' ? 'prd_audit' : 'architecture_review_as_built';
            const otherFindings = gate === 'architecture_review_as_built' ? prdAuditCriteria : asBuiltFindingIds;
            const renderFindings = (): string => {
              if (refusedRound !== undefined)
                return `Routed round ${refusedRound.roundId} findings: ${refusedRound.findingIds.join(', ')}`;
              if (settlementFailure !== undefined && routedSettlement)
                return `Pending remediation findings are unavailable: ${settlementFailure}.`;
              if (haltingFindings.length > 0) return `Findings (${gate}): ${haltingFindings.join(', ')}`;
              if (pendingTasks.length > 0) return `Pending remediation tasks: ${pendingTasks.join(', ')}`;
              return 'Pending remediation findings are unavailable because the repair record is malformed.';
            };
            const renderRoutedTasks = (): string => {
              if (refusedRound === undefined) return '';
              const taskLines: string[] = [];
              if (refusedRound.remTaskIds.length > 0) {
                taskLines.push(
                  `Routed round ${refusedRound.roundId} remediation tasks: ${refusedRound.remTaskIds.join(', ')}`,
                );
              }
              if (refusedRound.existingTaskIds.length > 0) {
                taskLines.push(
                  `Routed round ${refusedRound.roundId} repairs existing tasks: ${refusedRound.existingTaskIds.join(', ')}`,
                );
              }
              return taskLines.join('\n');
            };
            const alsoPending =
              otherFindings.length > 0 ? `Also pending (${otherGate}): ${otherFindings.join(', ')}` : '';
            const renderAsBuiltFindingDetail = (): string => {
              if (refusedRound !== undefined) {
                if (refusedRound.pendingAsBuiltFindings.length === 0) return '';
                return `\n\nBlocking findings:\n${refusedRound.pendingAsBuiltFindings
                  .map(
                    (finding) =>
                      `${finding.finding} (${finding.class}; ${finding.governingClause}): ${finding.summary}`,
                  )
                  .join('; ')}`;
              }
              if (legacyPendingAsBuiltFindings.length === 0) return '';
              return `\n\nBlocking findings:\n${legacyPendingAsBuiltFindings
                .map(
                  (finding) =>
                    `${finding.finding} (${finding.class}; ${
                      finding.reference === undefined
                        ? finding.governingClause
                        : finding.reference.kind === 'plan-task'
                          ? `plan task ${finding.reference.taskId}`
                          : `${finding.reference.stem} decision ${finding.reference.decision}`
                    }): ${finding.summary}`,
                )
                .join('; ')}`;
            };
            const fallbackLapCap = remediationLapCapForGate(
              gate,
              this.config,
              MAX_KICKBACKS_PER_GATE,
              state.complexity_tier,
            );
            const remediationAllowance =
              gate === 'prd_audit' || gate === 'architecture_review_as_built'
                ? resolveRemediationLapAllowance(gate, this.config, state.complexity_tier)
                : undefined;
            const growthView =
              refusedRound !== undefined
                ? withPendingGrowth(
                    {
                      authored: refusedRound.growthAuthored,
                      added: refusedRound.settledAdded,
                      byGate: refusedRound.settledGrowthByGate,
                      remaining: Math.max(0, refusedRound.growthCap - refusedRound.settledAdded),
                      cap: refusedRound.growthCap,
                      capSource: refusedRound.growthCapSource,
                      authoredSource: refusedRound.growthAuthoredSource,
                    },
                    { charges: refusedRound.charges },
                  )
                : settlementGrowth === undefined || growthCap === undefined || settlementAuthoredSource === undefined
                  ? undefined
                  : withPendingGrowth(
                      {
                        ...settlementGrowth,
                        cap: growthCap,
                        capSource:
                          settlementLedger?.effectiveGrowthCap === undefined
                            ? ('config-derived' as const)
                            : ('raised' as const),
                        authoredSource: settlementAuthoredSource,
                      },
                      settlementLedger?.pendingRepair,
                    );
            const renderBudgetDetail = (): string => {
              if (settlementFailure !== undefined)
                return `Kickback budget (${gate}): ${allowance} allowance unavailable (${settlementFailure})`;
              return renderKickbackBudgetView(
                settlementLedger?.gates[gate],
                gate,
                fallbackLapCap,
                growthView,
                undefined,
                undefined,
                0,
                remediationAllowance,
              );
            };
            const findings = renderFindings();
            const routedTasks = renderRoutedTasks();
            const asBuiltFindingDetail = renderAsBuiltFindingDetail();
            const detail = renderBudgetDetail();
            const capEvidence =
              refusedRound === undefined
                ? {
                    consumed:
                      allowance === 'laps'
                        ? (settlementLedger?.gates[gate]?.laps ?? fallbackLapCap)
                        : (settlementGrowth?.added ?? growthCap ?? 0),
                    limit:
                      allowance === 'laps'
                        ? (settlementLedger?.gates[gate]?.effectiveLapCap ?? fallbackLapCap)
                        : (growthCap ?? 0),
                  }
                : refusedRound.capEvidence;

            let generation: string | undefined;
            try {
              const capEntry = await recordKickbackCapEvidence(this.projectRoot, gate, {
                ...capEvidence,
                latestReason: findings,
                allowance,
              });
              generation = capEntry.capEvidence?.haltGeneration;
            } catch {
              // An unreadable ledger cannot receive new evidence, but must
              // still halt before BUILD. The marker remains actionable and a
              // subsequent valid cap halt receives its durable generation.
            }
            const reason = this.withActiveChild(
              `BUILD dispatch halted: ${gate} ${allowance} allowance exhausted.\n` +
                `${detail}\n${findings}${routedTasks === '' ? '' : `\n${routedTasks}`}${alsoPending === '' ? '' : `\n${alsoPending}`}${asBuiltFindingDetail}\n` +
                renderKickbackRecoveryHint({
                  slug: state.feature_desc,
                  gate,
                  allowance,
                  ...(allowance === 'growth' &&
                  settlementFailure === undefined &&
                  growthView?.pendingGrowth?.minimumRaise !== undefined &&
                  growthView.pendingGrowth.minimumRaise > 0
                    ? { by: growthView.pendingGrowth.minimumRaise }
                    : {}),
                }),
            );
            await this.writeHaltMarker(
              `${reason}\n${generation === undefined ? '' : `Kickback halt generation: ${generation}\n`}`,
              // A corrupt ledger cannot establish that an allowance was
              // exhausted.  Preserve the cap class only for a verified cap
              // exhaustion; damaged durable accounting requires operator
              // recovery and must retain its needs-human classification.
              settlementFailure === undefined ? KICKBACK_CAP_HALT_CLASS : 'needs-human',
            );
            await this.persistPendingStateChanges(state, 'persist conductor transition');
            const prUrl = await this.surfaceRemediationPr(reason);
            await this.emitLoopHalt(reason, prUrl);
            process.off('SIGINT', sigintHandler);
            process.off('SIGTERM', sigterm);
            return true;
          }
          return false;
        };

        // Mark in_progress before running
        await this.saveConductorStepStatus(state, step.name, 'in_progress');

        // Custom configured steps are intentionally outside the closed
        // lifecycle-step registry. Keep their established name-based lifecycle
        // stream instead of attaching an invalid explicit context that the
        // shared resolver must reject.
        const serialExecutionContext: ExecutionContext | undefined =
          ALL_STEPS.some(({ name }) => name === step.name) ||
          Object.prototype.hasOwnProperty.call(OUT_OF_BAND_STEPS, step.name)
            ? {
                executionId: randomUUID(),
                subject: { kind: 'lifecycle-step', step: step.name },
              }
            : undefined;
        const stepStartedAtMs = Date.now();
        await emitTracked({
          type: 'step_started',
          step: step.name,
          index: i,
          ...(serialExecutionContext === undefined ? {} : { executionContext: serialExecutionContext }),
        });
        // Deterministic freshness guard — applied ONLY when re-entering a step
        // that previously FAILED (`failed`) or was REWORKED (kicked back →
        // `stale`), never on a clean first run. Such a step ran before, so a
        // prior-session `.pipeline/` artifact may linger that an unattended agent
        // could reuse instead of rewriting — looping the freshness gate to a HALT.
        // Deleting it forces regeneration this session. A first run has no prior
        // attempt and nothing to reuse, so it is left untouched.
        const preserveFenceEvidence = finishFenceEvidenceTargets.delete(step.name);
        if ((currentStatus === 'failed' || currentStatus === 'stale') && !preserveFenceEvidence) {
          await sweepStaleReviewArtifacts(this.projectRoot, step.name, state.session_started_at, this.config);
        }

        // Fresh session per step (ai-conductor#325): start EVERY executed step on
        // a brand-new LLM session, in all phases and all modes, so context never
        // accumulates across the loop. Each step reads its inputs from the
        // committed artifacts (.docs/), not from conversational memory. The retry
        // loop below reuses this session (resume) for the step's OWN attempts
        // only.
        //
        // This also resets before the FIRST executed step (`acceptance_specs` in a
        // daemon run — the front half is pre-seeded `done` and skipped above). That
        // matters on a REUSED worktree: resetSession() unlinks the stale
        // `session-created` / rewrites `conduct-session-id`, so the step dispatches
        // `claude --session-id <new>` (create) instead of `--resume <new>` against
        // a conversation that never existed (which surfaced as "session
        // unavailable (expired or in use)" and errored the feature out).
        if (this.stepRunner.resetSession) {
          await this.stepRunner.resetSession(step.name);
        }

        // Retry loop: auto-retry on step-runner failure OR completion-gate miss,
        // up to `maxRetries` attempts total. Only after the budget is exhausted
        // do we escalate to the recovery menu.
        // max_retries=3 behavior.
        let attempt = 0;
        let lastError: string = '';
        let succeeded = false;
        // Terminal BUILD stamps run after the retry loop, so retain the exact
        // escalation rung selected for its most recent attempted dispatch.
        let lastBuildEscalation: { model: string; effort: EffortLevel } = {
          model: resolved.model,
          effort: resolved.effort,
        };
        // Seed from any kickback hint queued for this step (e.g. the prd_audit
        // impl-gap → BUILD handoff), then clear it so it only affects attempt 1.
        let retryHint: string | undefined = pendingRetryHints.get(step.name);
        let deliveredBuildReviewCaseIds: readonly string[] = [];
        pendingRetryHints.delete(step.name);
        if (step.name === 'build') {
          const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
          if (slug) {
            const execution = resolveExecutionChild(await this.resolveActiveChild(this.projectRoot, slug), slug);
            if (execution.source === 'routed-host' && execution.roundId !== undefined) {
              const route = await readRouteRecord(this.projectRoot, slug, execution.roundId);
              const workOrder =
                route.kind === 'record' ? route.record.allocation[execution.target.child]?.retryHint : undefined;
              if (workOrder && !retryHint?.includes(workOrder))
                retryHint = [retryHint, workOrder].filter(Boolean).join('\n\n');
            }
          }
        }
        // Adopt compatibility inputs before durable recovery reads its child
        // region. Otherwise an open action case with only a legacy flat work
        // order is reported as missing before its owning region can receive it.
        if (step.name === 'build') await this.adoptLegacyRemediationInputs();
        if (step.name === 'build' && this.buildReviewAdjudicationEnabled()) {
          // Durable, not process-local: this is the clause an in-memory hint
          // alone can never satisfy (Task 18 Done-when 5).
          const durableRetry = await this.durableBuildReviewRetryContext(retryHint);
          if (durableRetry.kind === 'invalid') {
            const reason = `BUILD durable remediation recovery halted: ${durableRetry.reason}`;
            await this.writeHaltMarker(reason + '\n', 'needs-human');
            await this.persistPendingStateChanges(state, 'persist conductor transition');
            await this.emitLoopHalt(reason);
            return;
          }
          if (durableRetry.kind === 'ready') {
            retryHint = durableRetry.context;
            deliveredBuildReviewCaseIds = durableRetry.caseIds;
          }
        }
        let successOutput: string | undefined;
        let stepResult: StepRunResult | undefined;
        let failedStepResult: StepRunResult | undefined;

        // D4 keying (Slice B): snapshot plan artifacts BEFORE the plan step runs
        // so the DECIDE-tail owner stamping targets only the plan(s) authored in
        // THIS run. `.docs/plans/` accumulates historical plans; stamping a
        // glob-first file would leave the new spec un-owned and rewrite an
        // unrelated spec's marker.
        const planSnapshot: Map<string, number> | null =
          step.name === 'plan' ? await snapshotArtifactMtimes(this.projectRoot, 'plan') : null;

        // #982: an engine-computed step (in-process, no agent dispatch) is a
        // deterministic function of the tree, so a second attempt over the same
        // tree re-derives the identical verdict. Budget of one — run, judge,
        // done. This subsumes the pre-existing `test_suite` special case: the
        // native suite likewise owns one process attempt per BUILD lap, since
        // rerunning the identical verifier input only repeats the same command
        // before BUILD has had a chance to remediate it.
        const stepMaxRetries = isEngineComputedStep(step.name) ? 1 : resolved.max_retries;
        // Snapshot of resolved-task count before the most recent build retry,
        // so the circuit breaker can detect "Claude ran but completed zero
        // additional tasks" = no point retrying further, hand off to REPL.
        let resolvedTasksBefore =
          step.name === 'build' ? await countResolvedTasks(this.projectRoot, this.activeRegionChild) : 0;
        // T4 (adr-2026-07-12-progress-aware-build-halt): bounded counter for
        // "attempts bypassed because this attempt made real forward
        // progress" — distinct from `attempt`/`stepMaxRetries` (the fixed
        // per-step retry budget). Compared against
        // `build_progress_halt.attempt_ceiling` so a progressing build isn't
        // halted just because the fixed retry budget ran out.
        let progressAttempts = 0;
        let publicationProgressAttempts = 0;
        let stackPublicationProgress = false;
        let lastPublicationTransition: PublicationTransition | undefined;
        let lastPublicationRetryDetail: string | undefined;
        const consumeFinishPublicationProgress = async (transition: PublicationTransition): Promise<boolean> => {
          publicationProgressAttempts++;
          lastPublicationTransition = transition;
          stackPublicationProgress ||= transition === 'establish_child_prs' || transition === 'assemble_stack';
          // A stack always crosses establish_child_prs before any other
          // stacked-only publication progress, so its observed transition is
          // sufficient to select the sealed feature's nine-transition budget.
          const allowance = publicationProgressAllowance({
            stack: stackPublicationProgress ? 'members-missing' : 'not-applicable',
          } as Parameters<typeof publicationProgressAllowance>[0]);
          if (publicationProgressAttempts < allowance) return true;

          const baseReason =
            `FINISH publication progress allowance exhausted after ` +
            `${publicationProgressAttempts} transition(s); last transition: ` +
            `${lastPublicationTransition}. Human review required.`;
          const reason =
            lastPublicationTransition === 'author_pr_prose' || lastPublicationTransition === 'judge_pr_prose'
              ? renderProseHumanRequiredDetail(lastPublicationTransition, baseReason, lastPublicationRetryDetail)
              : baseReason + (lastPublicationRetryDetail === undefined ? '' : ` Detail: ${lastPublicationRetryDetail}`);
          await this.saveConductorStepStatus(state, 'finish', 'failed');
          await this.haltSerialExecution({
            reason,
            haltClass: 'needs-human',
            persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
          });
          process.off('SIGINT', sigintHandler);
          process.off('SIGTERM', sigterm);
          return false;
        };
        // HEAD sha captured at build-step entry for per-attempt liveness
        // telemetry and stall classification.
        const [headShaBeforeBuild, treeHashBeforeBuild]: [string | null, string | null] =
          step.name === 'build'
            ? await Promise.all([currentCommitSha(this.projectRoot), currentTreeHash(this.projectRoot)])
            : [null, null];
        // adr-2026-07-23-commit-movement-liveness-floor: per-attempt SHA
        // baseline for the `no_task_progress` breaker's liveness-floor
        // conjunct — distinct from `headShaBeforeBuild` above (which is
        // captured once at step entry for zero-work-product telemetry).
        // Re-rolled to the attempt-end SHA at the bottom of each retry
        // iteration so it always reflects "HEAD at the start of THIS
        // attempt", not "HEAD at step entry".
        let headShaAttemptStart: string | null = headShaBeforeBuild;
        // Plan Task 8 (builds-stall-when-work-lands-without-task-trailer-):
        // true if ANY attempt in this build step's retry loop moved HEAD
        // (i.e. emitted `unattributed_progress` at least once) — real,
        // uncommitted-to-a-task work landed even though the retry budget
        // ultimately exhausted. Consulted at the exhaustion tail below to
        // route through the completion-seam success path instead of the
        // generic "retries exhausted" HALT.
        let anyAttemptMovedHead = false;
        // A budget-exhausted build with real commit movement advances once to
        // build_review even though its ordinary completion predicate remains
        // false. This is scoped to this dispatch only: a later kickback build
        // must re-establish ordinary completion (or route again) on its own.
        let buildRoutedForward = false;
        // Task 8: Capture stall question for error handling in degraded remediation exits.
        // Set when a stall is detected, used to build HALT with the question when
        // remediation dispatch fails or returns a degraded outcome.
        let stallQuestion: string | null = null;
        // #505 TS: Capture resolved task counts before/after build retry for step_retry emit.
        // These are function-scoped to preserve values across block boundaries.
        let retryResolvedBefore: number | undefined;
        let retryResolvedAfter: number | undefined;

        // #646: rerun-vs-route classifier state, held across attempts of
        // THIS step's retry loop (reset per step, not per run — signal (b)
        // only compares consecutive attempts of the same step dispatch).
        let priorCompletionReason: string | undefined;
        let priorHeadSha: string | null = null;
        let priorRetryInputSignature: string | undefined;
        // Retain only the handshake's structured, report-text-free diagnostic
        // until the retry loop terminates. `currentRunId` is intentionally
        // cleared immediately after each completion check, so rebuilding this
        // at exhaustion would lose the dispatch identity that made the verdict
        // stale in the first place.
        let lastVerdictHandshakeFailure: string | undefined;
        // D5: set only for a signal-(b) identical-repeat route; threaded into
        // the routed-halt reason below instead of the generic "retries
        // exhausted" message when that route dead-ends in a HALT.
        let unchangedInputNote: string | undefined;
        // A typed runner failure whose inputs cannot change on re-dispatch.
        // Kept separately from human-facing output so the terminal HALT is
        // composed from the classified recovery contract, not message text.
        let unretryableInputFailure: { failingStep: StepName; retryAfterStep: StepName } | undefined;
        // A malformed Covers marker is a deterministic BUILD repair, not a
        // retryable build_review failure or a mechanical review fault.
        let buildReviewMalformedCovers: StepRunResult['buildReviewMalformedCovers'];
        // An incompatible build-review verdict is a stable schema failure,
        // not an exhausted-work retry. Keep its validator diagnostic for the
        // terminal HALT instead of replacing it with the generic fallback.
        let buildReviewSchemaFailureReason: string | undefined;
        // #569 Task 5: set when a build stall is diagnosed as no_task_progress —
        // consulted at the terminal fallback below to give the operator a
        // distinct, actionable HALT reason instead of the generic
        // "retries exhausted" message.
        let lastBuildStallReason: string | undefined;
        // Task 12 (acceptance-specs-halts-when-the-red-evidence-marke): when
        // the acceptance_specs pre-heal attempt below runs but fails to heal
        // (bad/missing run contract, cross-check mismatch, cwd guard, or a
        // genuine non-RED result), its own `reason` string is the specific,
        // actionable diagnostic — consulted at the terminal HALT fallback so
        // a real #733-shaped failure never gets flattened into the generic
        // "retries exhausted" message.
        let acceptanceRedHealFailureReason: string | undefined;
        // #814: set when a judged-gate grader (build_review) could not be
        // dispatched (grader subprocess/session failed to run or produced no
        // verdict). Consulted at the terminal HALT fallback so the operator sees
        // "grader could not be dispatched: …" — an infrastructure diagnosis —
        // instead of the generic "retries exhausted" that hides an infra failure
        // behind a message that reads like a code-quality rejection.
        let graderDispatchFailureReason: string | undefined;
        // Set when THIS step's last completion-gate miss was a pure
        // publication defect (`missing: 'presentation'` — the recorded PR's own
        // body/title/draft state, with every evidence check already passed).
        // Consulted by the auto-mode failure handling below to re-dispatch the
        // publication work instead of routing it through the /remediate
        // planner, whose vocabulary has no PR-body route.
        let finishPresentationDefect: string | undefined;
        // A failed Codex readiness probe cannot establish whether the cached
        // login is usable, so it authorizes one real dispatch as a bounded
        // recovery trial. The token is consumed before that dispatch starts.
        let authorizedRecoveryTrial = false;
        let authorizedRecoveryProbeFailure: CodexProbeFailure | undefined;

        // Task 9 (acceptance-specs-halts-when-the-red-evidence-marke): before
        // spending ANY of this step's retry budget, check whether this is an
        // acceptance_specs completion-gate miss that names the missing/
        // invalid RED marker WITH committed spec files already present. If
        // so, invoke `selfHealAcceptanceRed` exactly once — on success the
        // step advances straight to 'done' without ever dispatching the
        // writing-system-tests skill (no retry burned, no `step_retry`); on
        // failure, fall through into the normal retry loop below unchanged,
        // so the existing dispatch/HALT behavior is untouched. A routed host
        // instead settles the pass through verify-green, verified or refused.
        let acceptancePreDispatch: AcceptancePreDispatchOutcome = { kind: 'not-attempted' };
        if (
          this.verifyArtifacts &&
          step.name === 'acceptance_specs' &&
          stepHasCompletionCheck(step.name, this.config)
        ) {
          const preCheckContext = await this.completionCtx(state);
          const preCheck = await checkStepCompletion(this.projectRoot, step.name, preCheckContext);
          this.currentAttemptStartedAt = undefined;
          this.currentRunId = undefined;
          const verifySlug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
          const verifyCursor =
            verifySlug === undefined ? undefined : await this.resolveActiveChild(this.projectRoot, verifySlug);
          const verifyExecution =
            verifyCursor === undefined || verifySlug === undefined
              ? undefined
              : resolveExecutionChild(verifyCursor, verifySlug);
          // Verify-green re-proves an already-closed child against its
          // close-time RED ref. The leaf never closes, so a routed leaf host
          // proves itself through the ordinary acceptance_specs step.
          if (verifySlug !== undefined && verifyExecution?.source === 'routed-host' && !verifyExecution.target.isLeaf) {
            const verified = await verifyGreenAcceptance({
              worktree: this.projectRoot,
              slug: verifySlug,
              roundId: verifyExecution.roundId!,
              host: verifyExecution.target.child,
              exec: this.acceptanceRedExec,
            });
            if (verified.kind === 'verified') {
              await emitAcceptanceRed({
                type: 'acceptance_red',
                state: 'satisfied',
                step: step.name,
                mode: 'verify-green',
              });
              succeeded = true;
              successOutput = undefined;
              acceptancePreDispatch = { kind: 'routed-verified' };
            } else {
              acceptanceRedHealFailureReason = verified.reason;
              acceptancePreDispatch = { kind: 'routed-refused' };
            }
          }
          const hasRepairableRedEvidenceRefusal =
            !preCheck.done &&
            (preCheck.acceptanceRedRefusalClass === 'missing' ||
              preCheck.acceptanceRedRefusalClass === 'unparseable' ||
              preCheck.acceptanceRedRefusalClass === 'shape');
          if (permitsAcceptanceRedSelfHeal(acceptancePreDispatch) && hasRepairableRedEvidenceRefusal) {
            const specFiles = await findArtifactFilesForStep(
              this.projectRoot,
              'acceptance_specs',
              extraArtifactGlobs('acceptance_specs', this.config),
            );
            if (specFiles.length > 0) {
              const exec: AcceptanceRedExec = (command, opts) => this.acceptanceRedExec(command, opts.cwd);
              const healResult = await selfHealAcceptanceRed({
                worktree: this.projectRoot,
                ...(preCheckContext.activeChild === undefined ? {} : { child: preCheckContext.activeChild }),
                specFiles: specFiles.map((f) => relative(this.projectRoot, f)),
                exec,
              });
              if (healResult.healed) {
                // Re-read through the completion predicate so the lifecycle
                // reports the replacement marker's actual waiver status.
                const healedCompletion = await checkStepCompletion(
                  this.projectRoot,
                  step.name,
                  await this.completionCtx(state),
                );
                if (!healedCompletion.done) {
                  acceptanceRedHealFailureReason = healedCompletion.reason;
                } else {
                  // A successful pre-heal bypasses the ordinary dispatch loop,
                  // whose lifecycle emissions would otherwise make the recovery
                  // invisible. Record the refused legacy marker, the bounded
                  // re-run, and its satisfied replacement in the same order.
                  await emitAcceptanceRed({
                    type: 'acceptance_red',
                    state: 'required',
                    step: step.name,
                    viaException: false,
                  });
                  await emitAcceptanceRed({
                    type: 'acceptance_red',
                    state: 'rejected',
                    step: step.name,
                    reason: preCheck.reason,
                    viaException: false,
                  });
                  await emitAcceptanceRed({
                    type: 'acceptance_red',
                    state: 'pending',
                    step: step.name,
                    viaException: false,
                  });
                  await emitAcceptanceRed({
                    type: 'acceptance_red',
                    state: 'satisfied',
                    step: step.name,
                    viaException: healedCompletion.viaException === true,
                  });
                  succeeded = true;
                  successOutput = undefined;
                  acceptancePreDispatch = { kind: 'red-healed' };
                }
              } else {
                acceptanceRedHealFailureReason = healResult.reason;
              }
            }
          }
        }

        if (!bypassesAcceptanceDispatch(acceptancePreDispatch))
          while (attempt < stepMaxRetries) {
            attempt++;
            this.dispatchingStep = step.name;
            const isAuthorizedRecoveryTrial = authorizedRecoveryTrial;
            authorizedRecoveryTrial = false;
            const recoveryProbeFailure = authorizedRecoveryProbeFailure;
            authorizedRecoveryProbeFailure = undefined;

            // Freshness anchor for the step-written HALT check below. `.pipeline/HALT`
            // persists across steps and across runs, so the ONLY way to tell a marker
            // this attempt produced from one it inherited is to record the marker's
            // identity here, before the attempt is dispatched.
            const haltBeforeAttempt = await snapshotHaltMarker(this.projectRoot);
            const validatorResidueBaseline =
              getGroupForStep(step.name)?.name === VALIDATION_GROUP.name
                ? await captureValidationResidueBaseline()
                : undefined;

            // An operator park declines the whole next provider attempt. Keep this
            // admission check ahead of escalation, telemetry, and every dispatch
            // selection (including the native suite and finish-publication paths),
            // so a declined attempt is genuinely free and every retry re-enters
            // through this one predicate.
            if (
              this.daemon &&
              this.featureSlug !== undefined &&
              this.operatorParkBoundary &&
              (await this.operatorParkBoundary().catch(() => true))
            ) {
              const queuedPark = await stopAtOperatorParkBoundary(true, {
                kind: 'attempt',
                step: step.name,
                attempt,
              });
              if (queuedPark) return queuedPark;
            }

            // Self-host live-boundary enforcement point. A violation observed
            // while an EARLIER dispatch was in flight is enforced HERE — before
            // the next dispatch spends any provider work — never retroactively
            // against the dispatch that already finished. The run still halts
            // with the same reason and the same `mechanical` HALT class; what
            // changes is that the completed step keeps its own verdict, so a
            // re-kick resumes after it instead of redoing it.
            {
              const boundaryHalt = await this.consumePendingLiveBoundaryHalt();
              if (boundaryHalt) {
                const prUrl = await this.surfaceRemediationPr(boundaryHalt);
                await this.emitLoopHalt(boundaryHalt, prUrl);
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }
            }

            // #188 retry-as-escalation: recompute the per-attempt (model, effort)
            // as a pure function of the 1-based `attempt`. Attempt 1 returns the
            // base; attempt 2 bumps effort; attempt 3+ bumps the model tier. It
            // derives from `attempt`, so the non-consuming `attempt--; continue`
            // paths (rate-limit, stale session, auth park) re-run at the SAME rung
            // (S10). The model target still routes through effectiveModel in the
            // step runner, so it composes with the #186 availability ladder (S8).
            const esc = escalateAttempt(resolved.model, resolved.effort, attempt, resolved.escalate, stepModelPolicy);
            if (step.name === 'build') lastBuildEscalation = esc;

            if (step.name === 'build') {
              await seedBuildTaskTelemetry(
                this.projectRoot,
                state.feature_desc ?? this.featureDesc ?? '',
                this.activeRegionChild === undefined
                  ? undefined
                  : {
                      slug: state.feature_desc ?? this.featureSlug ?? this.featureDesc ?? '',
                      child: this.activeRegionChild,
                    },
              );
              // `seedBuildTaskTelemetry` can admit a plan-amendment repair on
              // this very first BUILD attempt. The startup recovery above has
              // already run, so fold that newly durable instruction into the
              // prompt now rather than making the agent wait for a restart.
              if (attempt === 1) {
                try {
                  const repairs = createRepairObligationStore(
                    this.projectRoot,
                    join(this.projectRoot, '.pipeline', 'engine-state.json'),
                  );
                  const restored = await repairs.read();
                  const planBinding = await resolveRepairPlanBinding(this.projectRoot);
                  if (restored.ok && planBinding.kind === 'bound') {
                    for (const obligation of Object.values(restored.value.records).sort((a, b) =>
                      a.id.localeCompare(b.id),
                    )) {
                      const hasOpenTask = Object.values(obligation.tasks).some((task) => task.status === 'open');
                      if (
                        obligation.planIdentity !== planBinding.identity ||
                        obligation.source.authority !== 'plan_amendment' ||
                        obligation.settlement !== 'settled' ||
                        !hasOpenTask
                      )
                        continue;
                      const hint =
                        `Resume admitted repair ${obligation.id}: ${obligation.source.findingId}. ` +
                        obligation.source.instruction;
                      if (!retryHint?.includes(hint)) retryHint = [retryHint, hint].filter(Boolean).join('\n');
                    }
                  }
                } catch {
                  // Task seeding and the build predicate own malformed repair
                  // state. Prompt enrichment must not weaken their refusal.
                }
              }
            }

            // Build-step-only watcher (Task 9, adr-2026-07-10-intra-step-build-progress-events):
            // started immediately before the build step's await and stopped in a
            // `finally` so it can never outlive the attempt, regardless of which
            // branch below actually resolves (self-build dispatch vs. the normal
            // stepRunner path) or whether that branch throws. Plan/finish/every
            // other step never constructs a watcher at all.
            //
            // Task 10: `build_progress.enabled: false` is a full escape hatch —
            // no watcher instance is constructed at all (not merely started as
            // a no-op), so operators who disable the feature pay zero overhead
            // and the existing post-hoc stall-breaker (below) is unaffected.
            // This controller belongs solely to one build attempt. It is
            // deliberately not registered with the daemon-wide shutdown set:
            // an active-stall policy ends this provider attempt, not the run.
            const buildAttemptController = step.name === 'build' ? new AbortController() : undefined;
            let buildAttemptSettled = false;
            let activeStallEndedAttempt = false;
            // A second-or-later ended attempt with no task or commit movement
            // belongs to the established completion-miss stall branch below,
            // rather than generic failed-attempt retry accounting.
            let activeStallEndedNoTaskProgress = false;
            const buildWatcher: BuildProgressWatcher | null =
              step.name === 'build' && resolveBuildProgressConfig(this.config).enabled
                ? new BuildProgressWatcher({
                    projectRoot: this.projectRoot,
                    events: this.events,
                    step: step.name,
                    featureSlug: state.feature_desc,
                    config: this.config,
                    endAttempt: () => {
                      if (
                        buildAttemptSettled ||
                        buildAttemptController === undefined ||
                        buildAttemptController.signal.aborted
                      ) {
                        return;
                      }
                      activeStallEndedAttempt = true;
                      buildAttemptController.abort();
                    },
                  })
                : null;
            const stepInFlightTicker: StepInFlightTicker | null =
              step.name !== 'build' && resolveBuildProgressConfig(this.config).enabled
                ? new StepInFlightTicker({
                    events: this.events,
                    step: step.name,
                    startedAtMs: stepStartedAtMs,
                    featureSlug: state.feature_desc,
                    config: this.config,
                  })
                : null;
            buildWatcher?.start();
            stepInFlightTicker?.start();
            // Approved DECIDE artifacts are a durable BUILD/SHIP boundary. Verify
            // every attempt before writing phase markers or starting dispatch; a
            // resume therefore cannot accept a dirty workspace as a new baseline.
            let protectedArtifactIssue: string | null = null;
            if (step.phase === 'BUILD' || step.phase === 'SHIP') {
              const currentCommit = await currentCommitSha(this.projectRoot);
              const baselineCommit = step.phase === 'BUILD' ? currentCommit : undefined;
              // Legacy/test-only non-git roots cannot establish an approved
              // commit identity. They remain outside this committed-artifact
              // boundary; real feature worktrees always supply one.
              if (currentCommit) {
                const sealVerdict = await verifyProtectedArtifactSeal({
                  projectRoot: this.projectRoot,
                  baselineCommit: baselineCommit ?? undefined,
                  featureDesc: state.feature_desc,
                  // #976: lets the seal tolerate protected-artifact drift that is
                  // byte-identical to the base branch tip — i.e. another feature's
                  // already-merged PR, picked up by this feature's rebase — while
                  // still halting on any in-worktree mutation.
                  baseBranch: this.baseBranch,
                  onRebaseline: (event) => this.surfaceProtectedArtifactRebaseline(event),
                });
                if (!sealVerdict.ok) {
                  protectedArtifactIssue = sealVerdict.reason;
                  if (step.name === 'build') {
                    const recovery = await describeResealRecovery(this.projectRoot, sealVerdict.path);
                    if (recovery) protectedArtifactIssue += `\n${recovery}`;
                  }
                } else {
                  if (sealVerdict.selfAmendments.length > 0) {
                    console.warn(
                      `Protected artifact self-amendments detected: ${sealVerdict.selfAmendments.map(({ path }) => path).join(', ')}. Each amendment must be justified by the approved plan and will be judged by build_review.`,
                    );
                  }
                  if (step.phase === 'BUILD' && baselineCommit) {
                    // Persist only after the workspace matches committed DECIDE
                    // content. createProtectedArtifactSeal is immutable once present.
                    await createProtectedArtifactSeal({ projectRoot: this.projectRoot, baselineCommit });
                  }
                }
              }
            }
            // Task 4 (#788): phase-active marker, keyed off `step.phase`
            // (BUILD/SHIP) rather than an enumerated step-name list, so a
            // session-hook write-guard can distinguish "docs/spec artifacts
            // changed mid-BUILD/SHIP" from DECIDE-phase edits. Independent of
            // written for every BUILD/SHIP step, not just `build`.
            if (step.phase === 'BUILD' || step.phase === 'SHIP') {
              writePhaseMarker(this.projectRoot, {
                step: step.name,
                phase: step.phase,
                allow: resolveDocsAllowlist(step.name),
              });
            }

            // Native gates and the finish coordinator precede the self-host
            // branch below. Only that branch omits generic escalation overrides.
            const usesSelfBuildDispatch =
              this.isSelfBuild() &&
              (step.name === 'build' ||
                (this.providerExecution !== undefined && ['BUILD', 'SHIP'].includes(phaseForStep(step.name)))) &&
              step.name !== 'test_suite' &&
              step.name !== 'rebase' &&
              !(step.name === 'finish' && this.finishPublication);
            let result: StepRunResult;
            let routedClaimSlug: string | undefined;
            let routedPrerequisiteClaim:
              { readonly target: ActiveChildLifecycleTarget; readonly roundId: RoundId } | undefined;
            if (protectedArtifactIssue) {
              buildAttemptSettled = true;
              buildWatcher?.stop();
              stepInFlightTicker?.stop();
              const dispatchIssue = protectedArtifactIssue;
              result = {
                success: false,
                output: dispatchIssue,
                refusal: { kind: 'seal', reason: dispatchIssue },
              };
              // Write the HALT marker directly rather than relying solely on
              // the generic "retries exhausted" flow below. Gated on `attempt
              // >= 2` — the SAME literal threshold the pre-existing stall
              // circuit breaker uses a few hundred lines below (search
              // `attempt >= 2 && resolvedTasksAfter <= resolvedTasksBefore`)
              // for its own build-step loud-halt decision. That precedent
              // already accepts the corollary this creates: a project
              // configured with `max_retries: 1` never reaches attempt 2, so
              // neither that breaker nor this guard escalates to a HALT for
              // it — a single-attempt retry budget disables both of this
              // step's loud-halt mechanisms by design, not a gap introduced
              // here. Retryable per existing step-retry semantics, not a
              // bypass of them.
              if (attempt >= 2) {
                await this.writeHaltMarker(dispatchIssue, PROTECTED_ARTIFACT_HALT_CLASS);
              }
            } else
              try {
                const dispatchIdentityArmed =
                  step.name !== 'complexity' &&
                  step.name !== 'worktree' &&
                  step.name !== 'test_suite' &&
                  step.name !== 'rebase' &&
                  // A SHIP-tail verdict gate is armed on EVERY dispatch path. The
                  // group branch already mints one identity per member with no
                  // self-host exclusion, and D3's post-dispatch handshake requires
                  // that identity wherever gate code validity is enabled. Leaving
                  // the self-host serial dispatch unarmed made a resumed lone group
                  // member score the verdict it had just written `unstamped` and
                  // retry the identical condition until its budget was spent.
                  (isVerdictRunIdentityStep(step.name) ||
                    !(
                      this.isSelfBuild() &&
                      (step.name === 'build' ||
                        (this.providerExecution && ['BUILD', 'SHIP'].includes(phaseForStep(step.name))))
                    ));

                if (dispatchIdentityArmed) {
                  // Task 2, session-fresh-verdict-artifacts: stamp immediately
                  // before the generic dispatch call so completionCtx can
                  // require the verdict artifact to postdate THIS attempt.
                  this.currentAttemptStartedAt = Date.now();
                  // D1: one identity per dispatch. This id is passed into the
                  // dispatch below, where it becomes the provider-lifecycle
                  // `attempt.id`, so the lifecycle and the verdict sidecar never
                  // carry two independently minted identities.
                  this.currentRunId = randomUUID();
                }
                // Dispatch preflight: a step whose working directory no longer
                // exists can never succeed. Without this the provider is launched
                // anyway and returns an opaque `error_during_execution` blob naming
                // the path ("Path \"…/.worktrees/<slug>\" does not exist"), which
                // reads to an operator like worktree corruption and is then retried
                // and kicked back into further dispatches against the same absent
                // path. Classify it here, before any provider call.
                if (step.name === 'acceptance_specs') {
                  await emitAcceptanceRed({
                    type: 'acceptance_red',
                    state: 'required',
                    step: step.name,
                    viaException: false,
                  });
                }
                // A project-owned custom step receives its template region before
                // the provider is dispatched.  This keeps the region boundary
                // mechanical rather than relying on the provider to recreate it.
                await this.ensureOwnedStepRegion(state, step.name);
                // Settlement is the last durable admission before BUILD invokes a
                // provider. Any earlier refusal leaves the pending receipt and its
                // allowances untouched for the next eligible dispatch.
                const missingWorktree = await this.missingWorktreeResult(step.name);
                if (missingWorktree === undefined && step.name === 'build') {
                  const gate = await pendingBuildKickbackGate();
                  if (gate !== null) {
                    const [outcomes, treeHash] = await Promise.all([
                      readBuildOutcome(this.projectRoot),
                      currentTreeHash(this.projectRoot),
                    ]);
                    const prior = latestBuildOutcome(outcomes);
                    if (
                      prior !== null &&
                      sameNoOpCycle(prior, {
                        gate,
                        treeHash,
                        verdict: false,
                        rung: buildOutcomeRung(undefined, esc),
                        deliveredCaseIds: deliveredBuildReviewCaseIds,
                      })
                    ) {
                      const reason = composeBuildOutcomeHaltReason(prior, gate);
                      await writeBuildOutcomeBestEffort(this.projectRoot, {
                        ...outcomes,
                        records: outcomes.records.map((record, index) =>
                          index === outcomes.records.length - 1 ? { ...record, refusalSpent: true } : record,
                        ),
                      });
                      await this.writeHaltMarker(reason + '\n', 'needs-human');
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      const prUrl = await this.surfaceRemediationPr(reason);
                      await this.emitLoopHalt(reason, prUrl);
                      process.off('SIGINT', sigintHandler);
                      process.off('SIGTERM', sigterm);
                      return;
                    }
                  }
                }
                // Non-self-host dispatches have no additional admission layer, so
                // settlement remains at this final generic boundary. Self-host
                // dispatches settle inside runAdmittedSelfBuildDispatch, after its
                // safety and auth preflights have accepted the attempt.
                if (!usesSelfBuildDispatch && (await settleBuildPendingRepair())) return;
                // Only the durable routed-host projection may ask a provider for
                // a prerequisite claim. An ordinary child BUILD has the same
                // activeRegionChild shape, so resolve the cursor rather than
                // inferring routing from that transient field.
                routedClaimSlug =
                  step.name === 'build' ? (state.feature_desc ?? this.featureSlug ?? this.featureDesc) : undefined;
                let routedClaimExecution: ExecutionChildResolution | undefined;
                if (routedClaimSlug) {
                  const cursor = await this.resolveActiveChild(this.projectRoot, routedClaimSlug);
                  routedClaimExecution = resolveExecutionChild(cursor, routedClaimSlug);
                }
                if (
                  routedClaimExecution?.source === 'routed-host' &&
                  routedClaimExecution.roundId !== undefined &&
                  routedClaimSlug !== undefined
                ) {
                  const route = await readRouteRecord(this.projectRoot, routedClaimSlug, routedClaimExecution.roundId);
                  if (route.kind === 'record') {
                    routedPrerequisiteClaim = (() => {
                      switch (route.record.kind) {
                        case 'audit':
                          return { target: routedClaimExecution.target, roundId: routedClaimExecution.roundId };
                        case 'revalidate':
                        case 'operator':
                          return undefined;
                      }
                      return assertNever(route.record.kind);
                    })();
                  }
                }
                if (step.name === 'build_review' && !missingWorktree) await this.settlePreservedSuiteProof(state);
                // ADR D4: compatibility adoption is a per-dispatch boundary,
                // independent of build-review adjudication. A retry can see a
                // newly written legacy flat input, so it must reconcile it
                // before every BUILD provider invocation.
                if (step.name === 'build') await this.adoptLegacyRemediationInputs();
                const dispatchRetryHint =
                  step.name === 'build' ? await this.buildTypedRemediationPlanInput(retryHint) : retryHint;
                result =
                  missingWorktree ??
                  (step.name === 'complexity'
                    ? await this.runComplexityStep(state)
                    : step.name === 'worktree'
                      ? await this.runWorktreeStep(state)
                      : step.name === 'rebase'
                        ? await this.runRebaseStep(state)
                        : step.name === 'test_suite'
                          ? await this.runTestSuiteStep()
                          : step.name === 'finish'
                            ? await this.runFinishPublication(state, {
                                retryReason: retryHint,
                                attempt,
                                escalate: resolved.escalate,
                                modelOverride: esc.model,
                                effortOverride: esc.effort,
                                executionContext: serialExecutionContext,
                              })
                            : usesSelfBuildDispatch
                              ? await this.runSelfBuildDispatch(
                                  step.name,
                                  state,
                                  attempt,
                                  dispatchRetryHint,
                                  // D1 scope, self-host path: the verdict gate's
                                  // lifecycle `attempt.id` and its sidecar stamp
                                  // are the one value minted above.
                                  dispatchIdentityArmed && this.currentRunId && isVerdictRunIdentityStep(step.name)
                                    ? this.currentRunId
                                    : undefined,
                                  serialExecutionContext,
                                  settleBuildPendingRepair,
                                  buildAttemptController?.signal,
                                )
                              : await (async (): Promise<StepRunResult> => {
                                  // PRD widening preparation stays outside the
                                  // runner-throw contract, matching the group
                                  // branch, which prepares before its fan-out.
                                  if (step.name === 'prd_audit') {
                                    const recovery = await this.preparePrdWideningBeforeAudit();
                                    if (recovery) return { success: false, output: recovery };
                                  }
                                  try {
                                    await this.discardOwnedStepRegionCapture(state, step.name);
                                    return await this.stepRunner.run(step.name, state, {
                                      ...(routedPrerequisiteClaim === undefined
                                        ? {}
                                        : { routedPrerequisiteClaim: true as const }),
                                      ...(step.name === 'prd_audit' && this.prdWideningReviewContext
                                        ? { prdWideningReviewContext: this.prdWideningReviewContext }
                                        : {}),
                                      ...this.buildReviewCapabilityOption(step.name),
                                      retryReason: dispatchRetryHint,
                                      attempt,
                                      escalate: resolved.escalate,
                                      modelOverride: esc.model,
                                      effortOverride: esc.effort,
                                      executionContext: serialExecutionContext,
                                      ...(buildAttemptController === undefined
                                        ? {}
                                        : { abortSignal: buildAttemptController.signal }),
                                      // D1 scope: only a SHIP-tail verdict gate hands its
                                      // identity to the lifecycle, so that gate's
                                      // `attempt.id` and its sidecar stamp are one value.
                                      // Other steps stamp no identity and keep the
                                      // runner's run-scoped attempt-id format.
                                      ...(dispatchIdentityArmed &&
                                      this.currentRunId &&
                                      isVerdictRunIdentityStep(step.name)
                                        ? { runId: this.currentRunId }
                                        : {}),
                                    });
                                  } catch (error) {
                                    throw error;
                                  }
                                })());
              } finally {
                // A later loop-level halt is no longer owned by this settled attempt.
                this.dispatchingStep = undefined;
                buildAttemptSettled = true;
                buildWatcher?.stop();
                stepInFlightTicker?.stop();
                // Task 4 (#788): the phase-active marker is written for any
                // BUILD/SHIP step, not gated on step.name === 'build'.
                removePhaseMarker(this.projectRoot);
                cleanupEmptyPipelineDirIfNotPreexisting();
                if (validatorResidueBaseline !== undefined) {
                  await quarantineValidationResidue(step.name, validatorResidueBaseline);
                }
                // currentAttemptStartedAt stays set through the completion check
                // just below (it needs a live attemptStartedAt to gate verdict
                // freshness) — cleared unconditionally right after that check
                // completes, further down.
              }

            // A self-host dispatch can be cancelled while waiting for admission.
            // That is a declined attempt, not an ordinary runner failure: stop
            // before any failure or retry accounting observes the result.
            if (result.operatorParkedBeforeDispatch) {
              const parked = await stopAtOperatorParkBoundary(true, {
                kind: 'attempt',
                step: step.name,
                attempt,
              });
              if (parked) return parked;
            }

            // Settlement owns its HALT marker and loop-halt event. Preserve the
            // pre-existing terminal routing without retry or failure accounting.
            if (result.pendingRepairSettlementHalt) return;

            // A routed BUILD owns the terminal claim boundary.  No parser or
            // provider output gets to move a ref: parsing, immutable-tree
            // verification, the fenced reroute and worktree synchronization are
            // all engine operations. A bad claim deliberately becomes this
            // region's ordinary failed attempt, not a whole-feature escalation.
            if (
              step.name === 'build' &&
              routedPrerequisiteClaim !== undefined &&
              routedClaimSlug !== undefined &&
              !(await haltMarkerExists(this.projectRoot))
            ) {
              const settled = await settleRoutedBuildClaim({
                structuredResult: result.finalStructuredResult,
                worktree: this.projectRoot,
                slug: routedClaimSlug,
                roundId: routedPrerequisiteClaim.roundId,
                host: routedPrerequisiteClaim.target.child,
                git: makeGitRunner(this.projectRoot),
              });
              if (settled.kind === 'rerouted') {
                // Re-enter through the region cursor, which activates the
                // admitted destination and never settles this reroute.
                i = indexOf('acceptance_specs') - 1;
                continue stepLoop;
              }
              if (settled.kind === 'needs-human') {
                await this.writeHaltMarker(`${settled.detail}\n`, 'needs-human');
                await this.persistPendingStateChanges(state, 'persist routed prerequisite halt');
                await this.emitLoopHalt(settled.detail);
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }
              if (settled.kind === 'failed') {
                // A rejected prerequisite claim is a completed, region-local
                // BUILD attempt.  It must retain its precise settlement detail
                // without falling through to the generic retry-exhaustion HALT:
                // the open round remains on this host for the next builder.
                const [headAfter, treeAfter, resolvedAfter, outcomeStore] = await Promise.all([
                  currentCommitSha(this.projectRoot),
                  currentTreeHash(this.projectRoot),
                  countResolvedTasks(this.projectRoot, this.activeRegionChild),
                  readBuildOutcome(this.projectRoot),
                ]);
                const note = [settled.detail];
                await this.recordBuildOutcome({
                  terminalOutcome: 'failed',
                  deliveredCaseIds: deliveredBuildReviewCaseIds,
                  reason: 'routed-prerequisite-claim',
                  note,
                  gate: null,
                  rung: buildOutcomeRung(result, esc),
                  treeBefore: treeHashBeforeBuild,
                  treeAfter,
                  resolvedBefore: resolvedTasksBefore,
                  resolvedAfter,
                  headBefore: headShaBeforeBuild,
                  headAfter,
                  outcomeStore,
                });
                // Keep this rejected claim in this step's ordinary failure
                // flow: it consumes the host region's retry allowance, emits
                // the normal retry event, and revisits the operator-park
                // boundary before another builder dispatch.  Re-entering
                // `stepLoop` would reset the local `attempt` counter.
                result = { ...result, success: false, output: settled.detail };
              }
            }

            // An end_attempt policy is an ordinary failed provider attempt: it
            // spends the existing retry budget, but records its distinct cause
            // before generic failure handling. The controller is attempt-local,
            // so a retry always receives a fresh, non-aborted signal/watcher.
            // A settled attempt (or a second watcher callback) cannot retroactively
            // turn a completed result into an active-stall outcome.
            if (step.name === 'build' && activeStallEndedAttempt && !result.success) {
              const [resolvedTasksAfter, headShaAttemptEnd] = await Promise.all([
                countResolvedTasks(this.projectRoot, this.activeRegionChild),
                currentCommitSha(this.projectRoot),
              ]);
              const headMovedThisAttempt =
                headShaAttemptEnd !== null && headShaAttemptStart !== null && headShaAttemptEnd !== headShaAttemptStart;
              // Preserve the established pinned-attempt breaker before adding
              // the intra-attempt signal: on retry two or later, no resolved
              // work and no HEAD movement is no_task_progress regardless of
              // how the attempt ended.
              const reason =
                attempt >= 2 && resolvedTasksAfter <= resolvedTasksBefore && !headMovedThisAttempt
                  ? 'no_task_progress'
                  : 'active_stall';
              activeStallEndedNoTaskProgress = reason === 'no_task_progress';
              lastBuildStallReason =
                reason === 'no_task_progress'
                  ? `build stalled: no task progress (resolved tasks stayed at ${resolvedTasksAfter} after ${attempt} attempt(s))`
                  : `build stalled: active without movement for ` +
                    `${resolveBuildProgressConfig(this.config).active_stall_minutes} minutes`;
              // The no-task-progress branch emits this event when it performs
              // the existing remediation/HALT routing below. Defer to that
              // authoritative emission so the ended attempt remains one stall
              // episode rather than producing a duplicate event.
              if (!activeStallEndedNoTaskProgress) {
                await emitTracked({
                  type: 'build_stall',
                  step: step.name,
                  reason,
                  resolvedBefore: resolvedTasksBefore,
                  resolvedAfter: resolvedTasksAfter,
                });
              }
            }

            // Rebase setup exhaustion is a pre-invocation environmental refusal.
            // Its native handler has already written the HALT and recorded the
            // step_refused terminal; return before ordinary retry/success routing
            // can reinterpret it as completed work.
            if (step.name === 'rebase' && this.lastRebaseOutcome?.kind === 'setup_stop') {
              const haltReason = `rebase resolution paused — provider setup unavailable: ${this.lastRebaseOutcome.reason}`;
              await this.persistPendingStateChanges(state, 'persist conductor transition');
              await this.emitLoopHalt(haltReason, await this.surfaceRemediationPr(haltReason));
              process.off('SIGINT', sigintHandler);
              process.off('SIGTERM', sigterm);
              return;
            }

            // Task 4 (build-review-grades-plan-vs-diff-against-a-stale-o):
            // base-freshness telemetry. Fire-and-forget: emitted whenever
            // runBuildReview successfully assembled grader inputs (any outcome
            // after that point — success, dispatch failure, rate limit, etc.
            // all carry `baseFreshness`), guarded so telemetry can never fail
            // or block the build_review step itself.
            if (step.name === 'build_review' && result.baseFreshness) {
              lastBuildReviewMergeBase = result.baseFreshness.mergeBase;
              try {
                await emitTracked({
                  type: 'build_review_base',
                  mergeBase: result.baseFreshness.mergeBase,
                  trackingRefSha: result.baseFreshness.trackingRefSha,
                  remoteHeadSha: result.baseFreshness.remoteHeadSha,
                  fresh: result.baseFreshness.fresh,
                  ...(result.baseFreshness.filteredCommits === undefined
                    ? {}
                    : {
                        filteredCommits: result.baseFreshness.filteredCommits,
                      }),
                  ...(result.baseFreshness.excludedPaths === undefined
                    ? {}
                    : {
                        excludedPaths: result.baseFreshness.excludedPaths,
                      }),
                });
              } catch {
                // Never block/fail build_review over telemetry emission.
              }
            }

            // Task 24 (rebase-invalidated-test-failures-never-reach-build):
            // grading-provenance telemetry, emitted once per build_review that
            // successfully assembled grader inputs. Same fire-and-forget
            // contract as `build_review_base` above.
            if (step.name === 'build_review' && result.repairProvenance) {
              try {
                await emitTracked({
                  type: 'build_review_repair_context',
                  ...result.repairProvenance,
                });
              } catch {
                // Never block/fail build_review over telemetry emission.
              }
            }

            // Unattributed-dispatch telemetry is advisory and independent of
            // the retired enforcement cutover.
            if (step.name === 'build') {
              const attribution = await readDispatchAttribution(this.projectRoot);
              const unattributedResult = detectUnattributedDispatch(attribution);
              if (unattributedResult) {
                await emitTracked({
                  type: 'unattributed_dispatch',
                  step: step.name,
                  unattributedCount: unattributedResult.unattributedCount,
                });
              }
            }

            // The as-built projection and native-schema capability are engine
            // preconditions. A retry cannot make an unreadable input parse or add
            // a provider capability, so halt before ordinary retry accounting.
            const validatorFault =
              step.name === 'architecture_review_as_built'
                ? result.asBuiltFault
                : step.name === 'prd_audit'
                  ? result.prdAuditFault
                  : undefined;
            if (validatorFault) {
              await this.haltForValidatorFault(state, validatorFault.reason);
              process.off('SIGINT', sigintHandler);
              process.off('SIGTERM', sigterm);
              return;
            }

            if (
              step.name === 'build_review' &&
              result.buildReviewMalformedCovers !== undefined &&
              result.buildReviewMalformedCovers.length > 0
            ) {
              buildReviewMalformedCovers = result.buildReviewMalformedCovers;
              failedStepResult = result;
              break;
            }

            // Rate limit: wait deterministically, then retry WITHOUT burning the
            // retry budget.
            // Task 10: Integrate episode coordinator for deadline-aware backoff.
            // Task 18: Deadline-first — use parsed timezone-aware deadline if available.
            if (result.rateLimited) {
              // Capture the clock once so a fallback duration is not shortened by
              // the elapsed milliseconds between constructing and consuming its
              // synthetic deadline.
              const rateLimitNow = Date.now();
              // Task 18: Prefer deadline-first (parsed from message) over escalation (waitSeconds)
              const requestedDeadline = result.deadline ?? rateLimitNow + (result.waitSeconds ?? 300) * 1000;
              const deadline = Math.min(requestedDeadline, rateLimitNow + MAX_RATE_LIMIT_DEADLINE_MS);
              let waitMs = deadline - rateLimitNow;
              // Ensure waitMs is positive (defensive guard against clock skew or past deadlines)
              if (waitMs <= 0) {
                waitMs = 1;
              }
              const waitSeconds = Math.ceil(waitMs / 1000);

              // Limit-message text can identify an account. The persisted reason is deliberately
              // closed rather than copying that provider output into the event spine.
              const reason = result.usageExhausted ? ('usage-exhausted' as const) : undefined;
              const provider =
                typeof result.actualProvider === 'string' && result.actualProvider.trim() !== ''
                  ? result.actualProvider
                  : undefined;
              // Quota exhaustion is the only rate-limit class that establishes
              // process-wide provider unavailability. Auth recovery remains
              // eligible for its existing refresh-and-retry path.
              if (result.usageExhausted === true && provider !== undefined) {
                this.providerExecution?.providerAvailability?.suppress(provider, deadline);
                await this.providerExecution?.onProviderSuppressed?.(provider, deadline);
              }
              await emitTracked({
                type: 'rate_limit',
                waitSeconds,
                ...(reason === undefined ? {} : { reason }),
                ...(provider === undefined ? {} : { provider }),
                deadline,
              });

              // Enter episode with deadline for coordinated backoff
              if (this.rateLimitEpisode) {
                this.rateLimitEpisode.enter(deadline);
              }

              // Create AbortSignal for SIGTERM handling (Task 11)
              const controller = new AbortController();
              currentWaitController = controller;
              // Task 22: Register with daemon-level handler if provided (daemon mode)
              this.registerAbortController?.(controller);

              try {
                // Await episode.clear() or fallback to sleep if episode undefined
                if (this.rateLimitEpisode && this.rateLimitEpisode.clear) {
                  await this.rateLimitEpisode.clear(controller.signal);
                } else {
                  await this.sleep(waitMs);
                }
              } finally {
                // Clear reference after wait completes
                currentWaitController = undefined;
              }

              // Continue retry loop without burning budget
              attempt--;
              continue;
            }

            // Auth failure: park and poll for credentials refresh, then retry without
            // burning budget (TR-3: happy path is park→refresh→resume). The auth
            // branch gates the retry budget: attempt stays the same across
            // park-resume, so credentials expiry doesn't leak into the retry circuit.
            if (result.authFailure) {
              const stampNoVerdict = async () => {
                if (step.name !== 'build') return;
                const [headAfter, treeAfter, resolvedAfter] = await Promise.all([
                  currentCommitSha(this.projectRoot),
                  currentTreeHash(this.projectRoot),
                  countResolvedTasks(this.projectRoot, this.activeRegionChild),
                ]);
                const outcomeStore = await readBuildOutcome(this.projectRoot);
                const note = result.output ? result.output.split('\n').slice(-200) : undefined;
                const gate = await pendingBuildKickbackGate();
                await this.recordBuildOutcome({
                  terminalOutcome: 'no-verdict',
                  deliveredCaseIds: deliveredBuildReviewCaseIds,
                  reason: 'authFailure',
                  note,
                  gate,
                  rung: buildOutcomeRung(result, esc),
                  treeBefore: treeHashBeforeBuild,
                  treeAfter,
                  resolvedBefore: resolvedTasksBefore,
                  resolvedAfter,
                  headBefore: headShaBeforeBuild,
                  headAfter,
                  outcomeStore,
                });
              };
              if (isAuthorizedRecoveryTrial) {
                // The failed dispatch is the one bounded recovery trial for an
                // unavailable probe. Do not recurse into another probe; keep the
                // halt secret-safe by excluding arbitrary provider output.
                const haltReason =
                  `${CODEX_DISPLAY_NAME} cached-login recovery trial failed authentication after the readiness probe was unavailable (${formatProbeFailureClassification(recoveryProbeFailure!)}).\n` +
                  `Refresh the ${CODEX_DISPLAY_NAME} login, then re-queue this feature.`;
                await stampNoVerdict();
                await this.closeOpenExecutions();
                await this.writeHaltMarker(haltReason + '\n', 'needs-human');
                await this.persistPendingStateChanges(state, 'persist conductor transition');
                const prUrl = await this.surfaceRemediationPr(haltReason);
                await this.emitLoopHalt(haltReason, prUrl);
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }
              const park = await this.parkOnAuthFailure(result);
              if (park.disposition === 'halt') {
                // Task 14: Auth-park timeout → credentials-specific HALT.
                await stampNoVerdict();
                await this.closeOpenExecutions();
                await this.writeHaltMarker(park.haltReason + '\n', 'needs-human');
                // Durable signals (HALT marker + state) are written BEFORE escalation
                // so the daemon can classify the outcome even if escalation throws (C1).
                await this.persistPendingStateChanges(state, 'persist conductor transition');
                // Escalate with the credentials-specific reason (not generic "retries exhausted").
                const prUrl = await this.surfaceRemediationPr(park.haltReason);
                await this.emitLoopHalt(park.haltReason, prUrl);
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }

              // Park resolved (refreshed or probe-unavailable trial); loop back
              // without decrementing attempt (budget intact). The trial token
              // applies to exactly the next dispatch and is consumed at entry.
              authorizedRecoveryTrial = park.disposition === 'trial-required';
              authorizedRecoveryProbeFailure = park.disposition === 'trial-required' ? park.probeFailure : undefined;
              attempt--;
              continue;
            }

            // The engine owns verdict identity. Stamp it once the provider call
            // settles, before any terminal success, error, or halt routing.
            await this.stampVerdictRunIdentity(step.name, this.currentRunId);
            if (step.name === 'prd_audit') lastPrdAuditRunId = this.currentRunId;

            // A missing command is a deterministic environment failure. Retrying,
            // escalating model/effort, or walking providers cannot make a command
            // appear in the provisioned catalog for this run.
            if (result.commandUnresolved) {
              const command = result.commandUnresolvedName
                ? `/${result.commandUnresolvedName}`
                : 'the dispatched command';
              const haltReason =
                `Cannot dispatch '${step.name}': ${command} is not available in the provider skill catalog.\n` +
                'Re-provision the provider home with the required skill, then re-queue this feature.';
              await this.closeOpenExecutions();
              await this.writeHaltMarker(haltReason + '\n', 'mechanical');
              await this.persistPendingStateChanges(state, 'persist conductor transition');
              await this.emitLoopHalt(haltReason);
              process.off('SIGINT', sigintHandler);
              process.off('SIGTERM', sigterm);
              return;
            }

            // Setup-only exhaustion has not dispatched a provider, so retrying
            // would only repeat the same verified capability checks.
            if (result.providerSetupExhaustion) {
              const diagnostics = result.providerSetupExhaustion.candidates
                .map(
                  (candidate) =>
                    `${candidate.provider}: ${redactSafetyText(candidate.reason)} Recovery: ${redactSafetyText(candidate.recoveryAction)}`,
                )
                .join('\n');
              const haltReason =
                `Cannot dispatch '${step.name}': every configured provider is unavailable during setup.\n${diagnostics}\n` +
                'Complete a listed recovery action, then re-queue this feature.';
              await this.writeHaltMarker(haltReason + '\n', 'needs-human');
              await this.recordStepRefusal(state, step.name, 'needs-human', haltReason);
              await this.persistPendingStateChanges(state, 'persist conductor transition');
              await this.emitLoopHalt(haltReason, await this.surfaceRemediationPr(haltReason));
              process.off('SIGINT', sigintHandler);
              process.off('SIGTERM', sigterm);
              return;
            }

            // A missing worktree is terminal for this run. The runner refused to
            // dispatch because the working directory is gone; retrying, escalating
            // the model, or kicking back to an earlier step all re-dispatch into
            // the same absent path. Nothing is written into the missing directory —
            // recreating `.pipeline/` there would leave a non-worktree stub that
            // makes the next `git worktree add` fail 128 (#681).
            if (result.worktreeMissing) {
              const haltReason =
                result.output?.trim() || `Cannot dispatch '${step.name}': the feature worktree no longer exists.`;
              // No remediation-PR surfacing: that path runs git/gh from the very
              // directory that is missing.
              await this.emitLoopHalt(haltReason);
              process.off('SIGINT', sigintHandler);
              process.off('SIGTERM', sigterm);
              return;
            }

            // Permission review denial is terminal for this run. Retrying or
            // escalating providers/models cannot approve an action that Codex
            // already denied under the bounded policy.
            if (result.permissionDenied) {
              const provider = result.actualProvider ?? 'selected provider';
              const source = result.authentication?.source;
              const detail = result.output?.trim();
              const haltReason =
                `${providerDisplayName(provider)} permission review denied a required action` +
                (source ? ` using the selected ${source} source` : '') +
                '.\n' +
                'Review the denied action and re-scope the work to an approved boundary before re-queueing this feature.' +
                (detail ? `\nProvider detail: ${detail}` : '');
              await this.haltSerialExecution({
                reason: haltReason,
                haltClass: 'needs-human',
                persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
                surfaceRemediation: true,
              });
              process.off('SIGINT', sigintHandler);
              process.off('SIGTERM', sigterm);
              return;
            }

            // Publication outcomes have a closed, FINISH-local recovery path.
            // Do this before generic step failure handling so a transient
            // GitHub/recording failure cannot be reinterpreted as BUILD work by
            // the broad remediation planner.
            if (step.name === 'finish' && result.publicationDisposition !== undefined) {
              const route = routeFinishPublicationDisposition(result.publicationDisposition);
              if (route.kind === 'complete') {
                await emitTracked({ type: 'finish_publication_disposition', disposition: 'complete' });
                result.success = true;
              }
              if (route.kind === 'progress_finish' || route.kind === 'revision_progress_finish') {
                // A completed publication transition advances FINISH's own
                // state machine; it is neither a failure nor a retry. A judged
                // deficiency carries its objection through the typed revision
                // progress route. Re-enter immediately without consuming this
                // step's attempt budget.
                if (route.kind === 'revision_progress_finish') {
                  lastPublicationRetryDetail = route.detail;
                }
                if (!(await consumeFinishPublicationProgress(route.transition))) return;
                attempt--;
                continue;
              }
              if (route.kind === 'retry_finish') {
                await emitTracked({ type: 'finish_publication_disposition', disposition: 'retry_finish' });
                lastPublicationRetryDetail = route.detail;

                lastError = `FINISH publication retry: ${route.reason}`;
                retryHint = `${lastError}. Retry only the incomplete publication transition.`;

                // Some publication reasons can never be satisfied by re-running
                // the identical transition (nothing but `judge_pr_prose` crosses
                // the provider boundary between attempts, so no retry changes the
                // inputs). Halt on the FIRST observation instead of spending the
                // whole budget to reach the same place — and say so, so the
                // operator is never left wondering whether retries were used.
                const nonRetryable = nonRetryablePublicationReason(route.reason);
                if (nonRetryable) {
                  const reason =
                    `FINISH publication cannot proceed: ${route.reason} is not retryable — ${nonRetryable}.\n` +
                    'Retrying the identical transition cannot change this outcome, so the publication ' +
                    'retry budget was deliberately NOT spent. Resolve the cited condition, then clear ' +
                    'this HALT to let FINISH resume.';
                  await this.saveConductorStepStatus(state, 'finish', 'failed');
                  await this.haltSerialExecution({
                    reason,
                    haltClass: 'needs-human',
                    persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
                  });
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }

                if (attempt < stepMaxRetries) {
                  await emitTracked({
                    type: 'step_retry',
                    step: 'finish',
                    attempt: attempt + 1,
                    maxAttempts: stepMaxRetries,
                    reason: lastError,
                    executionContext: serialExecutionContext,
                  });
                  continue;
                }
                const reason =
                  `FINISH publication retry exhausted: ${route.reason}` +
                  (route.detail === undefined ? '' : ` Detail: ${route.detail}`);
                await this.saveConductorStepStatus(state, 'finish', 'failed');
                await this.haltSerialExecution({
                  reason,
                  haltClass: 'needs-human',
                  persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
                });
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }
              if (route.kind === 'retry_build') {
                await emitTracked({ type: 'finish_publication_disposition', disposition: 'retry_build' });
                const evidence = `${route.evidence}\nUnsatisfied implementation evidence members: ${route.unsatisfiedMembers.join(', ')}`;
                const kickback = await consumeKickbackBudget('finish', evidence);
                if (!kickback.exhausted) {
                  await emitTracked({
                    type: 'kickback',
                    from: 'finish',
                    to: 'build',
                    evidence,
                    count: kickback.entry.count,
                  });
                  pendingRetryHints.set(
                    'build',
                    `FINISH found invalid implementation evidence:\n${evidence}\n` +
                      'Fix and commit the cited implementation defect, then re-run BUILD verification.',
                  );
                  await captureKickbackToBuildContext('finish');
                  const nav = navigateBack(state, 'build', steps);
                  state = nav.state;
                  // `navigateBack` only stales downstream `done` steps. A
                  // FINISH implementation-evidence rejection must re-run the
                  // entire BUILD verification chain even when its prior state
                  // was failed, already stale, or absent.
                  (state as Record<string, unknown>).test_suite = 'stale';
                  (state as Record<string, unknown>).build_review = 'stale';
                  this.haltState = state;
                  // The failing FINISH step is not part of the done-only stale
                  // cascade, so explicitly restage it for the post-BUILD tail.
                  (state as Record<string, unknown>).finish = 'stale';
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  i = nav.index - 1; // for-loop i++ lands on build
                  continue stepLoop;
                }
                const reason =
                  `FINISH implementation evidence remains invalid after ${kickback.entry.count} ` +
                  `build kickback(s) (cap ${MAX_KICKBACKS_PER_GATE}): ${route.evidence}`;
                await this.saveConductorStepStatus(state, 'finish', 'failed');
                await this.haltSerialExecution({
                  reason,
                  haltClass: 'needs-human',
                  persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
                });
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }
              if (route.kind === 'halt') {
                const disposition = result.publicationDisposition;
                await emitTracked({
                  type: 'finish_publication_disposition',
                  disposition: 'human_required',
                  ...(isHumanRequiredPublicationDisposition(disposition)
                    ? {
                        reason: disposition.reason,
                        ...(disposition.detail === undefined ? {} : { detail: disposition.detail }),
                      }
                    : {}),
                });
                await this.saveConductorStepStatus(state, 'finish', 'failed');
                await this.haltSerialExecution({
                  reason: route.reason,
                  haltClass: route.haltClass ?? 'needs-human',
                  persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
                });
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }
              result = { ...result, success: true };
            }

            if (!result.success && !activeStallEndedNoTaskProgress) {
              // D3: a verdict dispatch that returns a non-success outcome still
              // needs its post-settle write observation before this serial loop
              // retries, exhausts, or honors a step-authored HALT. Keep the
              // structured diagnostic for the existing exhaustion-halt seam;
              // do not clear a prior observation when this dispatch is outside
              // the three SHIP-tail verdict gates.
              const handshake = await this.verdictDispatchHandshake(
                step.name,
                this.currentRunId,
                this.currentAttemptStartedAt,
                result.output,
              );
              if (handshake?.routeClass === 'absent' && handshake.reason) {
                lastVerdictHandshakeFailure = handshake.reason;
              }
              failedStepResult = result;
              if (step.name === 'build_review' && result.buildReviewReadOnlyReviewUnavailable === true) {
                const reason = renderReadOnlyReviewUnavailableBuildReviewHalt(
                  result.output ?? result.refusal?.reason ?? '',
                );
                state[step.name] = 'failed';
                await this.writeHaltMarker(reason + '\n', 'needs-human');
                await this.persistPendingStateChanges(state, 'persist conductor transition');
                await this.emitLoopHalt(reason);
                process.off('SIGINT', sigintHandler);
                process.off('SIGTERM', sigterm);
                return;
              }
              // Task 10: the mechanical lane publishes a terminal aggregate
              // only after consuming its separate allowance. That aggregate is
              // the operator's diagnostic, not a retryable grader-dispatch
              // failure, so stop here instead of entering the generic retry
              // loop below.
              if (step.name === 'build_review') {
                const ledger = await readKickbackLedger(this.projectRoot, this.activeRegionChild);
                if (isUnreadableKickbackLedger(ledger)) {
                  const reason =
                    'build_review halted: kickback ledger is unreadable; budget enforcement requires human recovery.';
                  state[step.name] = 'failed';
                  await this.haltSerialExecution({
                    reason,
                    haltClass: 'needs-human',
                    persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
                  });
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }
                const mechanicalEntry = ledger.gates.build_review;
                const aggregateRaw = await readFile(
                  pipelinePathFor(this.projectRoot, 'build-review.json', this.activeRegionChild),
                  'utf-8',
                )
                  .then((content) => {
                    try {
                      return JSON.parse(content) as unknown;
                    } catch {
                      return undefined;
                    }
                  })
                  .catch(() => undefined);
                if (
                  result.currentLapMechanicalFault === true &&
                  (mechanicalEntry?.mechanicalFaults ?? 0) >= MAX_MECHANICAL_FAULTS_BUILD_REVIEW &&
                  aggregateRaw !== undefined
                ) {
                  const reason = this.withActiveChild(
                    renderExhaustedMechanicalBuildReviewHalt(
                      mechanicalEntry ?? { mechanicalFaults: 0 },
                      aggregateRaw,
                      this.activeRegionChild,
                    ),
                  );
                  const aggregate = parseBuildReviewAggregate(aggregateRaw);
                  const failure =
                    aggregate &&
                    Object.values(aggregate.results).find((result) => result.kind === 'infrastructure-failure');
                  if (failure) {
                    await this.events.emit({
                      type: 'build_review_mechanical_allowance_exhausted',
                      lapId: aggregate.lapId,
                      rubric: failure.rubric,
                      reason: failure.reason,
                      consumed: mechanicalEntry!.mechanicalFaults ?? 0,
                      allowance: MAX_MECHANICAL_FAULTS_BUILD_REVIEW,
                    });
                  }
                  state[step.name] = 'failed';
                  await this.writeHaltMarker(reason + '\n', 'needs-human');
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  await this.emitLoopHalt(reason);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }
              }
              // #814: an EMPTY/whitespace runner output slips past `??` (which
              // only substitutes null/undefined), so `lastError` used to become
              // '' and render as "no reason recorded" — masking a grader/subprocess
              // dispatch that died at startup. Treat blank output as absent and
              // synthesize a diagnosable reason so every retry + the terminal HALT
              // name a real cause.
              const runnerOutput =
                typeof result.output === 'string' && result.output.trim().length > 0 ? result.output : undefined;
              lastError =
                runnerOutput ??
                result.refusal?.reason ??
                `Step '${step.name}' produced no output — the step runner exited without a result ` +
                  `(the grader/subprocess likely failed to start or died before writing a verdict)`;
              retryHint = `Previous attempt failed: ${lastError}. Finish the work now.`;

              const fullSuiteFailure = result.fullSuiteVerification;
              if (
                step.name === 'test_suite' &&
                fullSuiteFailure?.status === 'FAILED' &&
                fullSuiteFailure.reason !== 'nonzero_exit'
              ) {
                const retries = await readSuiteInfrastructureRetries(this.projectRoot, this.activeRegionChild);
                const infrastructureFailure =
                  `test_suite infrastructure failure (${fullSuiteFailure.reason}): ` + fullSuiteFailure.message;
                let haltReason: string | undefined;
                if (retries === 'unreadable') {
                  haltReason =
                    `test_suite infrastructure retry counter is unreadable; unable to safely retry ` +
                    `${infrastructureFailure}\nEvidence: .pipeline/test-suite-evidence.json`;
                } else if (retries >= MAX_SUITE_INFRASTRUCTURE_RETRIES) {
                  haltReason =
                    `${infrastructureFailure}\nretries spent: ${retries} ` +
                    `(cap ${MAX_SUITE_INFRASTRUCTURE_RETRIES})\n` +
                    'Evidence: .pipeline/test-suite-evidence.json';
                }
                if (haltReason !== undefined) {
                  state[step.name] = 'failed';
                  await this.writeHaltMarker(haltReason + '\n', 'needs-human');
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(haltReason);
                  await this.emitLoopHalt(haltReason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }
                if (typeof retries === 'number' && retries < MAX_SUITE_INFRASTRUCTURE_RETRIES) {
                  const entry = await bumpSuiteInfrastructureRetriesInLedger(this.projectRoot, this.activeRegionChild);
                  const infrastructureAttempt = entry.suiteInfrastructureRetries ?? retries + 1;
                  await emitTracked({
                    type: 'step_retry',
                    step: 'test_suite',
                    attempt: infrastructureAttempt,
                    maxAttempts: MAX_SUITE_INFRASTRUCTURE_RETRIES,
                    reason:
                      `test_suite infrastructure failure (${fullSuiteFailure.reason}): ` + fullSuiteFailure.message,
                    executionContext: serialExecutionContext,
                  });
                  // Infrastructure retries are bounded in their own durable
                  // allowance and must not consume the generic step budget.
                  attempt--;
                  continue;
                }
              }

              // #814: a grader-dispatch failure (build_review's grader could not
              // RUN — distinct from it running and returning a not-PASS verdict,
              // which arrives as success:true via the completion predicate) is an
              // infrastructure failure. Record it so the terminal HALT names the
              // dispatch failure instead of the generic "retries exhausted", and
              // so we back off between re-dispatches below.
              if (result.graderDispatchFailed) {
                graderDispatchFailureReason = `step '${step.name}' grader could not be dispatched: ${lastError}`;
              }

              // A runner can classify its own inputs as unretryable before it
              // ever reaches a completion predicate. Route that typed failure
              // on attempt one rather than spending the ordinary retry budget.
              // Keep `build` outside this classifier: its progress accounting
              // owns its retry policy.
              const retryRoutingEnabled = this.config.retry_routing?.enabled ?? RETRY_ROUTING_DEFAULTS.enabled;
              if (result.refusal !== undefined && retryRoutingEnabled && step.name !== 'build') {
                const retryDecision = classifyRetryDecision({
                  step: step.name,
                  completion: { done: false },
                  attempt,
                  inputsUnchanged: false,
                  terminalRefusal: result.refusal.kind,
                });
                await emitTracked({
                  type: 'retry_decision',
                  step: step.name,
                  attempt,
                  decision: retryDecision.decision,
                  ...(retryDecision.signal ? { signal: retryDecision.signal } : {}),
                });
                if (retryDecision.decision === 'route') break;
              }
              if (
                this.daemon &&
                retryRoutingEnabled &&
                step.name !== 'build' &&
                result.unretryableInputs !== undefined
              ) {
                const retryDecision = classifyRetryDecision({
                  step: step.name,
                  completion: { done: false },
                  attempt,
                  inputsUnchanged: false,
                  unretryableInputs: result.unretryableInputs,
                });
                await emitTracked({
                  type: 'retry_decision',
                  step: step.name,
                  attempt,
                  decision: retryDecision.decision,
                  ...(retryDecision.signal ? { signal: retryDecision.signal } : {}),
                });
                if (retryDecision.decision === 'route') {
                  unretryableInputFailure = {
                    failingStep: step.name,
                    retryAfterStep: result.unretryableInputs.retryAfterStep,
                  };
                  break;
                }
              }

              // Preflight opt-out halt (TR-16): if a HALT marker was written by the
              // preflight credentials check, exit immediately without retrying. This
              // preserves the credentials-specific HALT reason instead of allowing the
              // retry loop to overwrite it with the generic "retries exhausted" message.
              if (
                this.isSelfBuild() &&
                (step.name === 'build' ||
                  (this.providerExecution && ['BUILD', 'SHIP'].includes(phaseForStep(step.name))))
              ) {
                const haltPath = join(this.projectRoot, HALT_MARKER);
                const haltExists = await accessFile(haltPath)
                  .then(() => true)
                  .catch(() => false);
                if (haltExists) {
                  // HALT marker was written by preflight check; exit immediately
                  break;
                }
              }

              // A step that wrote its OWN `needs-human` HALT during this attempt has
              // already judged that the run cannot continue without a human (e.g. the
              // accepted DECIDE artifacts contradict merged code, so no honest
              // acceptance spec can be authored). Retrying re-dispatches the identical,
              // unresolvable condition and buries the agent's stated reason under a
              // generic step failure. Honor the marker and surface its reason verbatim.
              //
              // Freshness is the whole safety story here: `.pipeline/HALT` persists
              // across steps and runs, so only a marker that APPEARED or CHANGED since
              // `haltBeforeAttempt` counts. A leftover HALT from an earlier step or run
              // can never suppress a legitimate retry, and every ambiguous case resolves
              // to "stale", leaving today's retry behavior untouched.
              {
                const stepWrittenHalt = await readStepWrittenHaltReason(this.projectRoot, haltBeforeAttempt);
                if (stepWrittenHalt) {
                  await this.recordStepRefusal(
                    state,
                    step.name,
                    'needs-human',
                    stepWrittenHalt,
                    serialExecutionContext,
                  );
                  await this.emitLoopHalt(stepWrittenHalt);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }
              }

              // A build-review infrastructure fault owns a separate retry
              // allowance from ordinary step retries.  Let that lane consume
              // its bounded ledger allowance even when this conductor was
              // configured with fewer generic retries; its final attempt
              // materializes the aggregate needed for the operator recovery.
              if (step.name === 'build_review') {
                const ledger = await readKickbackLedger(this.projectRoot, this.activeRegionChild);
                if (isUnreadableKickbackLedger(ledger)) {
                  const reason =
                    'build_review halted: kickback ledger is unreadable; budget enforcement requires human recovery.';
                  state[step.name] = 'failed';
                  await this.haltSerialExecution({
                    reason,
                    haltClass: 'needs-human',
                    persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
                  });
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }
                const mechanicalFaults = ledger.gates.build_review?.mechanicalFaults ?? 0;
                if (
                  result.currentLapMechanicalFault === true &&
                  mechanicalFaults > 0 &&
                  mechanicalFaults < MAX_MECHANICAL_FAULTS_BUILD_REVIEW
                ) {
                  attempt--;
                  continue;
                }
              }

              if (attempt < stepMaxRetries) {
                // #188: carry the (model, effort) the NEXT attempt will use so
                // retry diagnostics can measure how far up the ladder the step climbed.
                // Omitted entirely when escalate:false (no movement to record, S5).
                const escNext = escalateAttempt(
                  resolved.model,
                  resolved.effort,
                  attempt + 1,
                  resolved.escalate,
                  stepModelPolicy,
                );
                await emitTracked({
                  type: 'step_retry',
                  step: step.name,
                  attempt: attempt + 1,
                  maxAttempts: stepMaxRetries,
                  reason: lastError,
                  ...(result.exitFacts !== undefined && { providerExit: result.exitFacts }),
                  ...(result.model !== undefined && { model: result.model }),
                  ...(result.effort !== undefined && { effort: result.effort }),
                  ...(result.actualProvider !== undefined && { provider: result.actualProvider }),
                  ...(state.complexity_tier !== undefined && { tier: state.complexity_tier }),
                  ...(step.name === 'build' && { resolvedBefore: resolvedTasksBefore }),
                  ...(resolved.escalate &&
                    !usesSelfBuildDispatch && {
                      escalatedModel: escNext.model,
                      escalatedEffort: escNext.effort,
                    }),
                  executionContext: serialExecutionContext,
                });
                // #814: back off before re-dispatching a grader whose dispatch
                // failed, so a transient spawn/startup failure has time to clear
                // rather than the whole retry ladder collapsing in milliseconds
                // (observed: 3 attempts in ~118ms). Scoped to grader-dispatch
                // failures so ordinary step-runner failures keep their timing.
                if (result.graderDispatchFailed) {
                  await this.sleep(graderDispatchBackoffMs(attempt + 1));
                }
                continue;
              }
              break;
            }

            // Step runner returned success. Now verify real completion.
            const mustCheckCompletion =
              this.verifyArtifacts && stepHasCompletionCheck(step.name, this.config) && step.name !== 'complexity';
            if (!mustCheckCompletion) {
              // No completion check will run this iteration — nothing will
              // consume the in-flight attempt timestamp, so clear it now
              // rather than leaking it into a later completionCtx() call.
              this.currentAttemptStartedAt = undefined;
              this.currentRunId = undefined;
            }
            if (mustCheckCompletion) {
              // D10: preserve a settled BUILD attempt's uncommitted work before
              // any reader below (closure judgement, completion predicate,
              // stall accounting) observes the tree.
              let engineCommitFailure: string | undefined;
              if (step.name === 'build') {
                const settled = await this.commitSettledBuildWork(state, attempt, emitTracked);
                if (settled?.kind === 'failed') engineCommitFailure = settled.reason;
              }
              if (step.name === 'acceptance_specs') {
                // The dispatch has returned; publish that RED evidence is now
                // awaiting its authoritative completion-gate verdict.
                await emitAcceptanceRed({
                  type: 'acceptance_red',
                  state: 'pending',
                  step: step.name,
                  viaException: false,
                });
              }
              // D3: do not let a completion predicate or its downstream
              // routing readers parse a prior-lap SHIP report. The handshake
              // must observe this dispatch's report write first.
              // Retained for this attempt's readers: `currentRunId` is cleared
              // below, before the retry-input classifier runs, so reading the
              // field there would score every stamped verdict `unstamped` and
              // silently fall back to mtime (D4 requires one identity reader
              // keyed on the stamp wherever a stamp exists).
              const dispatchRunId = this.currentRunId;
              const handshake = await this.verdictDispatchHandshake(
                step.name,
                dispatchRunId,
                this.currentAttemptStartedAt,
                result.output,
              );
              if (handshake?.routeClass === 'absent' && handshake.reason) {
                lastVerdictHandshakeFailure = handshake.reason;
              }
              let completion = handshake;
              if (!completion) {
                // Citation provenance is settled exactly once at the BUILD
                // session boundary, before its task-status predicate observes
                // the close records.  A missing runner capability is handled by
                // the later bounded fallback task; this happy-path boundary
                // only applies durable verdicts from a valid native dispatch.
                let citationRefusalReason: string | undefined;
                let remediationClosureReason: string | undefined;
                if (step.name === 'build' && this.stepRunner.dispatchDoneWhenCitationJudgement) {
                  try {
                    const status = await readFile(join(this.projectRoot, '.pipeline', 'task-status.json'), 'utf8')
                      .then((raw) => JSON.parse(raw) as unknown)
                      .catch(() => undefined);
                    const planPath = await resolveFeaturePlanPath(this.projectRoot, state.feature_desc).catch(
                      () => undefined,
                    );
                    // BUILD can legitimately reach this boundary before either
                    // task status or a resolvable plan exists.  There is then no
                    // citation authority to settle or dispatch.
                    if (status === undefined || !planPath) {
                      // completion below owns the ordinary missing-artifact path
                    } else {
                      const pending = collectPendingCitations(status);
                      // A refusal is allowed one repair lap.  This runs even
                      // when no new citation was re-closed in this session. It
                      // must precede replay admission: a crash after a second
                      // refusal verdict is already at its bound, so recovery
                      // demotes it instead of reopening the task once more.
                      await settleCitationRefusals(this.projectRoot, planPath, status, attempt >= stepMaxRetries);
                      // Replay only the refusal records still eligible after
                      // settlement. This repairs an interrupted first-refusal
                      // admission without resurrecting a bounded disposition.
                      await admitCitationRefusals(this.projectRoot, planPath, [], [], status);
                      if (pending.length > 0) {
                        const planText = planPath ? await readFile(planPath, 'utf8') : '';
                        const blobs = await readGitBlobs(this.projectRoot, 'HEAD', [
                          ...new Set(pending.map((citation) => citation.path)),
                        ]).catch(() => new Map());
                        const input = buildCitationJudgementInput(pending, parsePlanTaskBodies(planText), blobs);
                        const judgement = await this.stepRunner.dispatchDoneWhenCitationJudgement(input);
                        if (judgement.kind === 'valid') {
                          await emitTracked({
                            type: 'done_when_citation_judged',
                            citations: judgement.verdicts.map((verdict) => ({
                              taskId: verdict.taskId,
                              check: verdict.checkIndex,
                              verdict: verdict.verdict,
                            })),
                          });
                          await applyCitationVerdicts(this.projectRoot, status, judgement.verdicts);
                          const demoted = await settleCitationRefusals(
                            this.projectRoot,
                            planPath,
                            status,
                            attempt >= stepMaxRetries,
                          );
                          const demotedKeys = new Set(
                            demoted.map(({ taskId, checkIndex }) => `${taskId}\u0000${checkIndex}`),
                          );
                          const admissions = await admitCitationRefusals(
                            this.projectRoot,
                            planPath,
                            pending,
                            judgement.verdicts.filter(
                              ({ taskId, checkIndex }) => !demotedKeys.has(`${taskId}\u0000${checkIndex}`),
                            ),
                            status,
                          );
                          if (admissions.length > 0) {
                            citationRefusalReason = admissions
                              .map(
                                ({ taskId, checks }) =>
                                  `Done-when citation refused: Task ${taskId} must repair its refused test citation(s): ` +
                                  checks
                                    .map(
                                      (check) =>
                                        `check ${check.checkIndex} (${check.check}; test:${check.path}::${check.title}; ${check.reason})`,
                                    )
                                    .join('; '),
                              )
                              .join('\n');
                          }
                        } else {
                          const reason = `citation judgement unavailable: ${judgement.cause}`;
                          // Unavailability is not a refusal: persist the terminal
                          // demotion directly so crash recovery never observes a
                          // judged does-not-assert record to replay.
                          await demoteUnavailableCitations(this.projectRoot, status, pending, reason);
                          await emitTracked({
                            type: 'done_when_citation_judged',
                            citations: pending.map((citation) => ({
                              taskId: citation.taskId,
                              check: citation.checkIndex,
                              unavailable: judgement.cause,
                            })),
                          });
                        }
                      }
                    }
                  } catch (error) {
                    // Never complete BUILD with a citation still awaiting a
                    // judgement.  Native unavailability is demoted above; a
                    // persistence or parsing failure is a named boundary error.
                    throw new Error(
                      `citation judgement unavailable: ${error instanceof Error ? error.message : String(error)}`,
                    );
                  }
                }
                // Closure judgement is independent of citation support.  It
                // must also never judge a mixed worktree, because the provider
                // would otherwise inspect changes not represented by a close.
                if (step.name === 'build' && (await uncommittedPathsOrNull(await this.completionCtx(state))) === null) {
                  const planPath = await resolveFeaturePlanPath(this.projectRoot, state.feature_desc).catch(
                    () => undefined,
                  );
                  if (planPath) {
                    const planText = await readFile(planPath, 'utf8');
                    const taskIds = [...parsePlanTaskBodies(planText).keys()];
                    const currentStatus = await readFile(
                      join(this.projectRoot, '.pipeline', 'task-status.json'),
                      'utf8',
                    )
                      .then((raw) => JSON.parse(raw) as unknown)
                      .catch(() => undefined);
                    if (currentStatus !== undefined) {
                      const childBranch =
                        this.activeRegionChild === undefined || !state.feature_desc
                          ? undefined
                          : childBranchFor(state.feature_desc, this.activeRegionChild);
                      try {
                        const reopened = await runRemediationClosurePass({
                          projectRoot: this.projectRoot,
                          planPath,
                          planText,
                          status: currentStatus,
                          scopeTaskIds: taskIds,
                          ...(this.activeRegionChild === undefined ? {} : { activeChild: this.activeRegionChild }),
                          ...(childBranch?.ok ? { branch: childBranch.branch } : {}),
                          attemptsExhausted: attempt >= stepMaxRetries,
                          ...(this.stepRunner.dispatchRemediationClosureJudgement === undefined
                            ? {}
                            : {
                                dispatch: this.stepRunner.dispatchRemediationClosureJudgement.bind(this.stepRunner),
                              }),
                          onJudged: (pass) => emitTracked({ type: 'remediation_closure_judged', ...pass }),
                        });
                        if (reopened.length > 0)
                          remediationClosureReason = reopened.map(({ reason }) => reason).join('\n');
                      } catch (error) {
                        // A corrupt durable verdict record is an incomplete BUILD
                        // boundary, not a provider failure. In particular, do not
                        // dispatch a new judgement over state we cannot replay.
                        remediationClosureReason = error instanceof Error ? error.message : String(error);
                      }
                    }
                  }
                }
                // A final BUILD attempt cannot consume a future review lap.
                // Mark its nudge spent before evaluating completion so a forced
                // demotion remains a successful terminal disposition.
                if (step.name === 'build' && attempt >= stepMaxRetries) {
                  // An empty or missing plan reaches BUILD before a task-status
                  // file exists.  Let the completion predicate classify that
                  // gate miss (and the daemon auto-park contradiction guard)
                  // rather than turning it into a conductor error here.
                  const status = await readFile(join(this.projectRoot, '.pipeline', 'task-status.json'), 'utf8')
                    .then((raw) => JSON.parse(raw) as unknown)
                    .catch(() => undefined);
                  if (status !== undefined && collectUnverifiedDoneWhenChecks(status).length > 0) {
                    await this.recordUnverifiedDoneWhenNudge(state);
                  }
                }
                completion = await checkStepCompletion(this.projectRoot, step.name, {
                  ...(await this.completionCtx(state)),
                });
                const reopenReason = [citationRefusalReason, remediationClosureReason].filter(Boolean).join('\n');
                if (reopenReason) completion = { ...completion, done: false, reason: reopenReason };
                // D10: a miss on a tree the engine could not commit names why,
                // so the retry record and any terminal HALT carry the cause.
                if (engineCommitFailure !== undefined && !completion.done) {
                  completion = { ...completion, reason: `${completion.reason ?? 'unknown'}; ${engineCommitFailure}` };
                }
              }

              // Task 2, session-fresh-verdict-artifacts: audit-trail event for
              // the three dispatched-judge verdict predicates
              // (architecture_review_as_built, prd_audit, build_review),
              // recording whether the verdict artifact was fresh for THIS
              // attempt. Emitted once per completion check, on both the pass
              // and stale paths (both populate `verdictFreshness`).
              if (completion.verdictFreshness) {
                await emitTracked({
                  type: 'verdict_freshness',
                  step: step.name,
                  ...completion.verdictFreshness,
                });
              }
              if (step.name === 'build_review' && completion.staleLap) {
                await emitTracked({
                  type: 'build_review_stale_aggregate',
                  ...completion.staleLap,
                });
              }
              // Consumed for this attempt's completion check above — clear so
              // it never leaks into a later completionCtx() call (heal/park
              // re-checks below, the next step, or an idle/backstop caller)
              // as a stale "in-flight attempt" timestamp.
              this.currentAttemptStartedAt = undefined;
              this.currentRunId = undefined;

              // D3/D4: the post-dispatch handshake is the shared identity
              // seam, and it runs before any routing reader may inspect report
              // text. A non-undefined handshake means THIS dispatch did not
              // produce the verdict on disk (missing, prior-identity, or
              // pre-dispatch mtime), so its findings are not current: they are
              // scored `absent` => rerun (D5) and never read as a route.
              // Without this guard the PLAN_GAP and OVER_SCOPE readers below
              // parse the PRIOR lap's report and can halt on it — the exact
              // forbidden class this ADR removes.
              if (step.name === 'prd_audit' && !handshake) {
                const prdAuditRoute = await this.routeCurrentPrdAudit(state, dispatchRunId);
                // Reconciliation can publish a relation or decision projection
                // while routing this very audit lap. Rewrite its objective gate
                // verdict now, before the serial tail emits gate_verdict, so
                // disk and telemetry describe the same post-route authority.
                await computeAndWriteVerdict(this.projectRoot, 'prd_audit', await this.completionCtx(state), {
                  retainReplayPreservation: false,
                });
                // A routed PRD-audit halt exits before the ordinary tail emits
                // its gate event. Publish the re-scored durable verdict here so
                // the event spine and gate file describe this same audit lap.
                // `none` and `record` continue to the tail, which emits it once.
                if (
                  prdAuditRoute.kind === 'plan-gap-halt' ||
                  prdAuditRoute.kind === 'over-scope-halt' ||
                  prdAuditRoute.kind === 'over-scope-refusal-rework' ||
                  prdAuditRoute.kind === 'projection-halt'
                ) {
                  const verdict = await readVerdict(this.projectRoot, 'prd_audit');
                  if (verdict) {
                    await emitTracked({
                      type: 'gate_verdict',
                      step: 'prd_audit',
                      satisfied: verdict.satisfied,
                      reason: verdict.reason,
                    });
                  }
                }
                if (prdAuditRoute.kind === 'projection-halt') {
                  const reason = renderPrdAuditProjectionHalt(prdAuditRoute.reason);
                  await this.writeHaltMarker(reason + '\n', 'needs-human');
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(reason);
                  await this.emitLoopHalt(reason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }
                if (prdAuditRoute.kind === 'plan-gap-halt') {
                  const reason = `prd-audit halted: needs human DECIDE — ${prdAuditRoute.route.detail}`;
                  await this.writeHaltMarker(reason + '\n', prdAuditRoute.route.haltClass);
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(reason);
                  await this.emitLoopHalt(reason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }
                if (prdAuditRoute.kind === 'over-scope-halt') {
                  const reason = renderPrdAuditScopeHalt(
                    prdAuditRoute.route.detail,
                    renderOverScopeDecisionBlock(
                      [...prdAuditRoute.route.undecided, ...prdAuditRoute.route.refused],
                      prdAuditRoute.route.refused,
                      prdAuditRoute.route.defects ?? [],
                    ),
                  );
                  await this.writeHaltMarker(reason + '\n', prdAuditRoute.route.haltClass);
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(reason);
                  await this.emitLoopHalt(reason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }
                if (prdAuditRoute.kind === 'over-scope-refusal-rework') {
                  const refusalRoute = prdAuditRoute.route;
                  let plannerFault: string | undefined;
                  // Durable admission is authoritative for refusal rework. A
                  // malformed or spent ledger must preserve the refused block,
                  // not be reclassified by the no-op escalation probe below.
                  const refusalAllowanceBlocker = this.daemon ? await refusalReworkAllowanceBlocker() : undefined;
                  const refusalAllowanceAvailable = this.daemon && refusalAllowanceBlocker === undefined;
                  if (!refusalAllowanceAvailable) {
                    const refusedReason =
                      refusalAllowanceBlocker === undefined
                        ? await this.writeRefusalReworkHalt(refusalRoute.detail, refusalRoute.refused)
                        : await this.writeRefusalReworkAllowanceHalt(
                            state.feature_desc,
                            refusalRoute.detail,
                            refusalRoute.refused,
                            refusalAllowanceBlocker,
                            state.complexity_tier,
                          );
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(refusedReason);
                    await this.emitLoopHalt(refusedReason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                  // The refusal-rework round consumes the same single-use
                  // kickback-to-build no-op baseline as the FIXABLE path below:
                  // a BUILD lap that changed nothing against an unchanged
                  // verdict must not silently spend another remediation round.
                  const refusalEscalation = await checkKickbackToBuildEscalation('prd_audit');
                  if (refusalEscalation.halt) {
                    const reason = `prd_audit kickback-to-build no-op: ${refusalEscalation.reason}`;
                    await this.writeHaltMarker(reason + '\n', 'needs-human');
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                  if (refusalAllowanceAvailable) {
                    const typedVerdict = await readPrdAuditVerdict(this.projectRoot);
                    const fixableCriteria =
                      typedVerdict.kind === 'present'
                        ? typedVerdict.value.judgment.criterionJudgments
                            .filter((judgment) => judgment.grade === 'FIXABLE')
                            .map((judgment) => judgment.criterionId)
                        : [];
                    let outcome:
                      | { kind: 'route'; target: StepName; hint: string; evidence: string }
                      | {
                          kind: 'halt';
                          detail: string;
                          haltClass?: string;
                          kickbackOutcome?: string;
                          refusalAdmissionRejected?: true;
                          routingFence?: true;
                        }
                      | { kind: 'none'; reason: string }
                      | undefined;
                    try {
                      outcome = await this.planRemediation(
                        state,
                        steps,
                        withRefusalReworkContext(
                          'Blocking prd_audit gaps at .pipeline/prd-audit.md. ' +
                            'Plan remediation per the /remediate skill; the engine validates and persists its typed result.' +
                            (fixableCriteria.length === 0
                              ? ''
                              : `\n\nFIXABLE criteria in this audit: ${fixableCriteria.join(', ')}.`),
                          refusalRoute.refusals,
                        ),
                        {
                          source: 'prd-audit',
                          evidence: [{ gate: 'prd_audit', evidenceFile: '.pipeline/prd-audit.md' }],
                        },
                        dispatchRunId,
                      );
                    } catch {
                      // Append-side mechanical faults (e.g. a decision id that
                      // cannot reduce to an addressable H9 task id) must not
                      // surface as a generic conductor error: keep the round
                      // recoverable through the refused over-scope block below.
                      outcome = undefined;
                    }
                    if (outcome?.kind === 'route') {
                      const route = outcome;
                      remediationRounds++;
                      await emitTracked({
                        type: 'kickback',
                        from: 'prd_audit',
                        to: route.target,
                        evidence: route.evidence,
                        count: remediationRounds,
                      });
                      pendingRetryHints.set(route.target, route.hint);
                      if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
                        return;
                      }
                      if (route.target === 'build') {
                        await captureKickbackToBuildContext('prd_audit');
                      }
                      const nav = navigateBack(state, route.target, steps);
                      state = nav.state;
                      this.haltState = state;
                      (state as Record<string, unknown>).prd_audit = 'stale';
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      i = nav.index - 1; // for-loop i++ lands on build
                      continue stepLoop;
                    }
                    // A budget refusal is already a complete, operator-facing
                    // terminal result.  Do not replace it with the generic
                    // refusal block: that loses the cap class and the durable
                    // criterion list carried by the pending-repair boundary.
                    if (outcome?.kind === 'halt' && outcome.haltClass === KICKBACK_CAP_HALT_CLASS) {
                      await this.writeHaltMarker(outcome.detail + '\n', KICKBACK_CAP_HALT_CLASS);
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      const prUrl = await this.surfaceRemediationPr(outcome.detail);
                      await this.emitLoopHalt(outcome.detail, prUrl);
                      process.off('SIGINT', sigintHandler);
                      process.off('SIGTERM', sigterm);
                      return;
                    }
                    if (outcome?.kind === 'halt' && outcome.routingFence) {
                      const reason = await this.writeRoutingFenceRefusalHalt(
                        outcome.detail,
                        outcome.haltClass,
                        refusalRoute.refused,
                      );
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      const prUrl = await this.surfaceRemediationPr(reason);
                      await this.emitLoopHalt(reason, prUrl);
                      process.off('SIGINT', sigintHandler);
                      process.off('SIGTERM', sigterm);
                      return;
                    }
                    plannerFault = refusalRoundFault(outcome);
                    // A `halt` or `none` (or an append-side throw) from
                    // planRemediation on a refusal round falls through to the
                    // refused over-scope block below: the operator must see the
                    // decision block, never a generic needs-human prose that
                    // drops it.
                  }
                  const refusedReason = await this.writeRefusalReworkHalt(
                    refusalRoute.detail,
                    refusalRoute.refused,
                    plannerFault,
                  );
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(refusedReason);
                  await this.emitLoopHalt(refusedReason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }
                if (prdAuditRoute.kind === 'record') {
                  // Recorded negative-path PLAN_GAP and harmless/within-intent
                  // OVER_SCOPE findings are explicit accepted risk, not repair
                  // requests. A rejected report never reaches this route.
                  completion = { ...completion, done: true, reason: undefined, missing: undefined };
                }
              }

              // Auto-heal hook removed (feature #773, Task 11). It used to
              // reconcile .pipeline/task-status.json against git-trailer
              // evidence via autoheal.ts's deriveCompletion/
              // applyDerivedCompletion before treating a build-gate miss as a
              // failure. Per-task commit-stamping is demoted to telemetry:
              // task-status.json rows are the sole source of truth for build
              // completion (artifacts.ts, Task 10), so there is nothing left
              // to derive here — a build-gate miss just falls through to the
              // normal retry path below.

              if (step.name === 'acceptance_specs') {
                const viaException = 'viaException' in completion && completion.viaException === true;
                await emitAcceptanceRed({
                  type: 'acceptance_red',
                  state: completion.done ? 'satisfied' : 'rejected',
                  step: step.name,
                  ...(!completion.done && { reason: completion.reason }),
                  viaException,
                });
              }

              // Emit once when the ordinary unverified-check nudge has reached
              // its terminal completion evaluation.  Demoted citations use this
              // same path; they do not publish a second event at demotion.
              if (
                step.name === 'build' &&
                (completion.done || attempt >= stepMaxRetries) &&
                (await this.unverifiedDoneWhenNudgeSpent(state))
              ) {
                try {
                  const status = JSON.parse(
                    await readFile(join(this.projectRoot, '.pipeline', 'task-status.json'), 'utf8'),
                  );
                  const checks = collectUnverifiedDoneWhenChecks(status);
                  if (checks.length > 0) {
                    await this.events.emit({
                      type: 'build_done_when_unverified',
                      checks: checks.map(({ taskId, check }) => ({ taskId, check })),
                    });
                  }
                } catch {
                  // Missing legacy task status means there is no event to emit.
                }
              }

              if (!completion.done) {
                // A build-review runner can succeed while its authoritative
                // aggregate remains non-green.  Route that terminal condition
                // through the adjudication/failure boundary instead of treating
                // the provider success as a completed gate after retries end.
                if (step.name === 'build_review') succeeded = false;
                lastError = `Step '${step.name}' completed but completion check failed: ${completion.reason ?? 'unknown'}`;
                if (step.name === 'build_review' && completion.reason?.startsWith(`${BUILD_REVIEW_VERDICT} `)) {
                  buildReviewSchemaFailureReason = completion.reason;
                }
                finishPresentationDefect =
                  step.name === 'finish' && completion.missing === 'presentation'
                    ? (completion.reason ?? 'PR presentation is not a /pr-authored body')
                    : undefined;
                retryHint = buildRetryHint(
                  step.name,
                  completion.reason,
                  completion.missing,
                  join(this.projectRoot, '.pipeline'),
                );
                if (
                  step.name === 'build' &&
                  attempt < stepMaxRetries &&
                  completion.reason?.startsWith('unverified Done-when checks require one BUILD review pass:')
                ) {
                  await this.recordUnverifiedDoneWhenNudge(state);
                }

                // #646: rerun-vs-route classifier. Generalizes the original
                // prd_audit-only short-circuit (retained verbatim below when
                // the kill-switch is off) to all three SHIP-tail verdict
                // steps: a fresh adverse verdict (named-route) or a
                // byte-identical failure on provably-unchanged inputs
                // (identical-repeat) routes into the existing remediation/
                // kickback path immediately instead of burning the retry
                // budget on a rerun that can't change the outcome.
                const retryRoutingEnabled = this.config.retry_routing?.enabled ?? RETRY_ROUTING_DEFAULTS.enabled;
                const isVerdictStep =
                  step.name === 'architecture_review_as_built' ||
                  step.name === 'prd_audit' ||
                  step.name === 'build_review';

                if (this.daemon && retryRoutingEnabled && isVerdictStep) {
                  let prdAuditNonClean: boolean | undefined;
                  if (step.name === 'prd_audit') {
                    const cls = await classifyPrdAuditGaps(
                      this.projectRoot,
                      state.session_started_at,
                      lastPrdAuditRunId,
                      this.config,
                      state.feature_desc,
                      makeGitRunner(this.projectRoot),
                    );
                    prdAuditNonClean = cls.kind !== 'clean';
                  }

                  const headSha = await currentCommitSha(this.projectRoot);
                  const artifactSnapshot = await snapshotArtifactMtimes(this.projectRoot, step.name);
                  const artifactMtimeSignature = JSON.stringify(Array.from(artifactSnapshot.entries()).sort());
                  // A stamped verdict is identified by its engine-owned run id;
                  // mtime remains the exact legacy key for unstamped sidecars.
                  // A mismatched run id still produces a stable signature, but
                  // its typed `absent` completion facet forces a rerun above.
                  const runIdentity = await verdictProducedByRun(
                    this.projectRoot,
                    step.name,
                    dispatchRunId,
                    this.config,
                  );
                  const retryInputSignature =
                    runIdentity.state === 'unstamped'
                      ? `mtime:${artifactMtimeSignature}`
                      : `run:${runIdentity.state === 'stale-run-identity' ? runIdentity.foundRunId : runIdentity.runId}`;
                  const inputsUnchanged =
                    priorRetryInputSignature !== undefined &&
                    headSha === priorHeadSha &&
                    retryInputSignature === priorRetryInputSignature;

                  const clsDecision = classifyRetryDecision({
                    step: step.name,
                    completion,
                    attempt,
                    priorReason: priorCompletionReason,
                    inputsUnchanged,
                    prdAuditNonClean,
                  });

                  if (clsDecision.decision === 'route' && clsDecision.signal === 'identical-repeat') {
                    const artifactNames = (STEP_ARTIFACT_GLOBS[step.name] ?? []).join(', ') || 'no artifact';
                    unchangedInputNote =
                      `HEAD sha unchanged at ${headSha ?? 'unknown'}; ${artifactNames} unchanged ` +
                      `since attempt ${attempt - 1}`;
                  }

                  await emitTracked({
                    type: 'retry_decision',
                    step: step.name,
                    attempt,
                    decision: clsDecision.decision,
                    ...(clsDecision.signal ? { signal: clsDecision.signal } : {}),
                    ...(unchangedInputNote !== undefined &&
                    clsDecision.decision === 'route' &&
                    clsDecision.signal === 'identical-repeat'
                      ? { unchangedInput: unchangedInputNote }
                      : {}),
                  });

                  priorCompletionReason = completion.reason;
                  priorHeadSha = headSha;
                  priorRetryInputSignature = retryInputSignature;

                  if (clsDecision.decision === 'route') break;
                  // 'rerun' — fall through to the unchanged retry logic below.
                } else if (this.daemon && step.name === 'prd_audit') {
                  // Kill-switch off: exact revert of the original short-circuit.
                  const cls = await classifyPrdAuditGaps(
                    this.projectRoot,
                    state.session_started_at,
                    lastPrdAuditRunId,
                    this.config,
                    state.feature_desc,
                    makeGitRunner(this.projectRoot),
                  );
                  if (cls.kind !== 'clean') break;
                }

                // Stall circuit breaker (build step only). If Claude ran but the
                // count of resolved tasks didn't move since the last attempt, or
                // the pipeline skill wrote .pipeline/halt-user-input-required,
                // we stop retrying and hand off to an interactive REPL so the
                // user can unblock whatever Claude couldn't decide on its own.
                // This covers the failure mode where Claude burns output on
                // "three options: ..." rhetorical questions that no automated
                // retry will ever resolve.
                //
                // ADR: adr-2026-07-23-trailer-union-build-step-routing.md (#859)
                // — `resolvedTasksAfter` below is `countResolvedTasks`, which
                // unions task-status.json rows with Task:-trailered commits.
                // All-resolved unverified Done-when state gets one bounded
                // completion nudge. That intentionally not-done attempt is
                // not a no-task-progress stall, even at retry two or later.
                let stalled: 'no_task_progress' | 'halt_marker' | null = null;
                // T4: set true when this attempt made real forward progress
                // and is still under the progress-attempt ceiling — signals
                // the retry decision below to re-dispatch without consuming
                // the fixed `stepMaxRetries` budget.
                let progressBypassed = false;
                let progressAttemptCeiling: number | undefined;
                if (step.name === 'build') {
                  const headShaAfterBuild = await currentCommitSha(this.projectRoot);
                  const resolvedTasksAfter = await countResolvedTasks(this.projectRoot, this.activeRegionChild);
                  // #505 TS: Capture retry task counts for step_retry emit (before resolvedTasksBefore is overwritten).
                  retryResolvedBefore = resolvedTasksBefore;
                  retryResolvedAfter = resolvedTasksAfter;
                  const markerSet = await haltMarkerExists(this.projectRoot);
                  // adr-2026-07-23-commit-movement-liveness-floor: attempt-end
                  // SHA compared against `headShaAttemptStart` to decide
                  // whether HEAD actually moved THIS attempt. `headShaAfterBuild`
                  // was already computed above for zero-work-product detection.
                  const headShaAttemptEnd = headShaAfterBuild;
                  // Fail-closed: a null/unreadable SHA on either side must
                  // never be treated as "moved" — only count movement when
                  // BOTH reads succeeded and differ. This can only ever
                  // cause a stall to still be classified, never suppress one.
                  const headMovedThisAttempt =
                    headShaAttemptEnd !== null &&
                    headShaAttemptStart !== null &&
                    headShaAttemptEnd !== headShaAttemptStart;
                  if (markerSet) {
                    stalled = 'halt_marker';
                  } else if (
                    isNoTaskProgressBuildStall({
                      attempt,
                      resolvedTasksBefore,
                      resolvedTasksAfter,
                      headMovedThisAttempt,
                      completionReason: completion.reason,
                    })
                  ) {
                    stalled = 'no_task_progress';
                    // #569 Task 5: record a distinct, actionable reason for
                    // the terminal HALT fallback in case this build step
                    // ultimately exhausts retries after this stall.
                    lastBuildStallReason =
                      `build stalled${this.activeRegionChild === undefined ? '' : ` for child ${this.activeRegionChild}`}: no task progress (resolved tasks stayed at ${resolvedTasksAfter} after ${attempt} attempt(s))` +
                      (completion.reason ? `\nCompletion gate: ${completion.reason}` : '');
                  } else if (attempt >= 2 && resolvedTasksAfter <= resolvedTasksBefore && headMovedThisAttempt) {
                    // Real, committed work landed this attempt but the
                    // resolved-task count didn't move (no `Task:` trailer
                    // attributed it to a plan task id) — this is NOT a stall.
                    // Emit telemetry only; fall through to the normal retry
                    // path below. Deliberately does not feed the #280
                    // count-moved progress-bypass gate, which stays keyed on
                    // count movement, not this HEAD-movement floor.
                    await emitTracked({
                      type: 'unattributed_progress',
                      step: step.name,
                      attempt,
                      resolvedCount: resolvedTasksAfter,
                      headBefore: headShaAttemptStart,
                      headAfter: headShaAttemptEnd,
                    });
                    anyAttemptMovedHead = true;
                  }

                  // T4: within-dispatch progress-bypass gate. A completion-gate
                  // miss that nonetheless resolved at least one more task than
                  // the previous attempt is real forward progress, not a stall
                  // — re-dispatch without letting this attempt count toward
                  // the fixed `stepMaxRetries` halt/park budget, bounded by
                  // the separate `attempt_ceiling` progress-attempt counter so
                  // slow-drip progress can't loop forever (absolute ceiling
                  // enforcement itself is T5, out of scope here).
                  let bpCeilingHit = false;
                  let bpCeilingValue = 0;
                  {
                    const bpHaltCfg = this.config.build_progress_halt;
                    const bpEnabled = bpHaltCfg?.enabled ?? BUILD_PROGRESS_HALT_DEFAULTS.enabled;
                    const bpCeiling = bpHaltCfg?.attempt_ceiling ?? BUILD_PROGRESS_HALT_DEFAULTS.attempt_ceiling;
                    if (bpEnabled && resolvedTasksAfter > resolvedTasksBefore) {
                      if (progressAttempts + 1 < bpCeiling) {
                        progressAttempts++;
                        progressBypassed = true;
                        progressAttemptCeiling = bpCeiling;
                      } else {
                        // T5: absolute attempt-ceiling backstop. This attempt is
                        // still making real forward progress (T4's bypass
                        // condition would otherwise re-dispatch it indefinitely),
                        // but bypassing this attempt would push the
                        // progress-attempt counter to (or past) `attempt_ceiling`
                        // — stop bypassing on THIS attempt and park/halt with a
                        // distinct reason so operators can tell "genuinely
                        // stuck" (the generic completion-gate "tasks not
                        // completed" reason) apart from "still progressing but
                        // hit the absolute ceiling" (this branch).
                        progressAttempts++;
                        bpCeilingHit = true;
                        bpCeilingValue = bpCeiling;
                      }
                    }
                  }

                  if (bpCeilingHit) {
                    const reason = `build progressing but hit absolute attempt ceiling ${bpCeilingValue}`;
                    state[step.name] = 'failed';
                    await this.haltSerialExecution({
                      reason,
                      haltClass: 'needs-human',
                      persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
                    });
                    process.off('SIGINT', sigintHandler);
                    return;
                  }

                  // Task 23: daemon auto-park at the build gate layer (ADR
                  // "last resort"). Fires ONLY on a build gate miss: an
                  // empty/missing plan (the gate's own seed-time verdict —
                  // never re-derived here) parks immediately. checkAndAutoPark
                  // is daemon-gated by construction — interactive runs keep
                  // the stall-REPL path below. A park is terminal for this
                  // run: the HALT marker satisfies the marker guarantee, while
                  // the park marker is what the re-kick sweep honors until an
                  // operator unparks.
                  if (this.daemon) {
                    const gateReason = completion.reason ?? '';
                    const parkCtx = await this.completionCtx(state);
                    const emptyPlan =
                      !parkCtx.planPath ||
                      gateReason.includes('plan is empty') ||
                      gateReason.includes('no tasks in plan') ||
                      gateReason.includes('plan file not found');
                    const slug = state.feature_desc || 'unknown';
                    const { checkAndAutoPark, detectParkContradiction } = await import('./daemon-auto-park.js');

                    // #612: an empty/missing plan verdict is the gate's own
                    // seed-time signal — never re-derived here — but it can be
                    // FALSE (e.g. a plan-parser bug). Before trusting it,
                    // contradiction-check it against the run's own completion
                    // evidence (summary.json, task-evidence stamps, resolved
                    // tasks). A contradiction strips the immediate reason so
                    // this build gate miss falls through to the ordinary
                    // stall/retry handling below instead of parking
                    // immediately.
                    let effectiveEmptyPlan = emptyPlan;
                    if (emptyPlan) {
                      const contradiction = await detectParkContradiction(this.projectRoot, {
                        resolvedTasks: resolvedTasksAfter,
                        evidenceStampCount: this.taskEvidence?.evidenceStamps.size ?? 0,
                      });
                      if (contradiction) {
                        effectiveEmptyPlan = false;
                        await emitTracked({
                          type: 'auto_park_contradiction',
                          slug,
                          verdict: 'empty/missing plan',
                          evidence: {
                            summaryTasksCompleted: contradiction.summaryTasksCompleted,
                            evidenceStamps: contradiction.evidenceStamps,
                            resolvedTasks: contradiction.resolvedTasks,
                          },
                        });
                      }
                    }

                    const parkResult = effectiveEmptyPlan
                      ? await checkAndAutoPark(this.projectRoot, slug, {
                          daemon: this.daemon,
                          reason: 'empty/missing plan',
                          emit: (evt) => void this.events.emit(evt as ConductorEvent),
                        })
                      : { parked: false };
                    if (parkResult.parked) {
                      const reason =
                        `auto-parked: empty/missing plan` + ` — unpark with \`conduct daemon unpark ${slug}\``;
                      state[step.name] = 'failed';
                      await this.haltSerialExecution({
                        reason,
                        haltClass: 'needs-human',
                        persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
                      });
                      process.off('SIGINT', sigintHandler);
                      return;
                    }
                  }

                  if (stalled) {
                    await emitTracked({
                      type: 'build_stall',
                      step: step.name,
                      reason: stalled,
                      resolvedBefore: resolvedTasksBefore,
                      resolvedAfter: resolvedTasksAfter,
                    });

                    // Task 3: capture halt marker content before clearing
                    let effectiveQuestion: string | null = null;
                    if (stalled === 'halt_marker') {
                      const question = await readHaltMarkerContent(this.projectRoot);
                      effectiveQuestion = await writeStallQuestionEvidence(
                        this.projectRoot,
                        question,
                        this.activeRegionChild,
                      );
                      // Task 8: save the question for use in degraded remediation error handling
                      stallQuestion = question;
                    } else if (stalled === 'no_task_progress' && this.daemon && this.mode === 'auto') {
                      // #569: synthesize a remediation prompt from in-scope
                      // signals so a zero-work stall gets the same /remediate
                      // dispatch treatment as a halt_marker stall, instead of
                      // silently skipping it.
                      const reasonPart = completion.reason
                        ? `Completion gate: ${completion.reason}`
                        : 'Completion gate: no progress';
                      const progressPart =
                        `Build stall: no forward progress (resolved ` +
                        `${resolvedTasksBefore} → ${resolvedTasksAfter} tasks).`;
                      const synthesized = `${lastBuildStallReason ?? progressPart}\n${reasonPart}.`;
                      effectiveQuestion = await writeStallQuestionEvidence(
                        this.projectRoot,
                        synthesized,
                        this.activeRegionChild,
                      );
                    }
                    const isZeroWorkStall = stalled === 'no_task_progress';

                    // A stacked child can cite a case which has already settled
                    // (or belongs to a sibling).  That is not remediation work;
                    // persist the bounded observation and give BUILD a precise
                    // correction without consuming a remediation round.
                    if (stalled === 'halt_marker' && effectiveQuestion && this.activeRegionChild !== undefined) {
                      const caseStores = new Map<ChildId, Awaited<ReturnType<RemediationCaseStore['read']>>>();
                      for (const child of await listExistingChildren(this.projectRoot)) {
                        const feature = await readRemediationCaseStoreFeature(this.projectRoot, undefined, child);
                        if (!feature.ok) {
                          caseStores.set(child, { ok: false, reason: feature.reason });
                          continue;
                        }
                        if (!feature.feature) continue;
                        caseStores.set(
                          child,
                          await new RemediationCaseStore(this.projectRoot, feature.feature, { child }).read(),
                        );
                      }
                      const citation = classifyBuildStallStaleCitation({
                        question: effectiveQuestion,
                        activeChild: this.activeRegionChild,
                        caseStores,
                      });
                      if (citation.kind === 'stale') {
                        const recorded = await recordBuildStallStaleCitation(
                          this.projectRoot,
                          this.events,
                          citation,
                          this.activeRegionChild,
                          resolvedTasksAfter,
                        );
                        const staleOutcome = buildStallStaleCitationOutcome(citation, recorded);
                        if (staleOutcome.kind === 'halt') {
                          const haltWrite = await writeStallHalt(
                            this.projectRoot,
                            effectiveQuestion,
                            staleOutcome.detail,
                            this.events,
                            staleOutcome.haltClass,
                          );
                          if (haltWrite.status === 'written') await this.retireTerminalBuildStallInputs();
                          await clearHaltMarker(this.projectRoot);
                          await this.persistPendingStateChanges(state, 'persist conductor transition');
                          await this.emitLoopHalt(effectiveQuestion);
                          process.off('SIGINT', sigintHandler);
                          process.off('SIGTERM', sigterm);
                          return;
                        }
                        if (staleOutcome.kind === 'fall-through') continue;
                        await clearHaltMarker(this.projectRoot);
                        await removeStallQuestionEvidence(this.projectRoot, this.activeRegionChild);
                        retryHint = staleOutcome.hint;
                        attempt--;
                        continue;
                      }
                    }

                    await clearHaltMarker(this.projectRoot);
                    // adr-2026-08-23-committed-halt-record §7 supersedes the
                    // committed record at EVERY halt-clear seam, not only the
                    // daemon's (daemon-deps.ts:338). A record left saying
                    // `Status: halted` for a feature that has since resumed is
                    // worse than no record — an operator acts on it. Best-effort
                    // and swallowed, matching appendHaltClearedRecord: a record
                    // failure must never throw into the stall path.
                    try {
                      await supersedeHaltRecord(this.projectRoot, basename(this.projectRoot), 'stall-remediation');
                    } catch {
                      /* best-effort halt-record supersession */
                    }
                    await emitTracked({
                      type: 'halt_cleared',
                      step: step.name,
                      cause: 'stall-remediation',
                    });

                    // Task 4-8: Daemon mode remediation dispatch for build stall
                    // In daemon mode with budget, dispatch /remediate to plan how to
                    // close the stall, then route deterministically from the plan.
                    // Interactive mode (this.mode !== 'auto') skips dispatch — the REPL
                    // is shown instead.
                    if (this.daemon && this.mode === 'auto' && effectiveQuestion) {
                      // Task 8: Budget exhausted — fail-safe HALT with question
                      // #569: a zero-work (no_task_progress) stall never
                      // terminal-HALTs on budget exhaustion from this block —
                      // it falls through to the existing retry/auto-park path
                      // instead.
                      if (!isZeroWorkStall && remediationRounds >= MAX_KICKBACKS_PER_GATE) {
                        const haltContent =
                          effectiveQuestion +
                          '\n\nRemediation budget exhausted (max ' +
                          MAX_KICKBACKS_PER_GATE +
                          ' kickbacks per gate).';
                        const haltWrite = await this.haltSerialExecution({
                          reason: haltContent,
                          haltClass: 'needs-human',
                          persistState: () => this.persistPendingStateChanges(state, 'persist conductor transition'),
                          surfaceRemediation: true,
                          loopHaltReason: effectiveQuestion,
                        });
                        if (haltWrite.status === 'written') await this.retireTerminalBuildStallInputs();
                        process.off('SIGINT', sigintHandler);
                        process.off('SIGTERM', sigterm);
                        return;
                      }
                    }

                    if (
                      this.daemon &&
                      this.mode === 'auto' &&
                      remediationRounds < MAX_KICKBACKS_PER_GATE &&
                      effectiveQuestion
                    ) {
                      remediationRounds++;
                      let outcome;
                      try {
                        outcome = await this.planRemediation(
                          state,
                          steps,
                          `Remediate build stall: ${effectiveQuestion}`,
                          {
                            source: isZeroWorkStall ? 'build_stall_zero_work' : 'build_stall',
                            evidence: [
                              {
                                gate: 'build',
                                evidenceFile: relative(
                                  this.projectRoot,
                                  pipelinePathFor(this.projectRoot, 'build-stall-question.md', this.activeRegionChild),
                                ),
                              },
                            ],
                          },
                        );
                      } catch (err) {
                        // Task 8: Degraded remediation exit (throw). Write HALT with question.
                        // The /remediate dispatch itself crashed; log it and use the question
                        // to halt the run so a human can investigate.
                        if (this.log) {
                          this.log(`build-stall remediation dispatch threw: ${String(err)}`);
                        } else {
                          console.error('build-stall remediation dispatch threw:', err);
                        }
                        // #569: a zero-work stall never terminal-HALTs from
                        // this block — it falls through to the existing
                        // retry/auto-park path.
                        if (!isZeroWorkStall) {
                          const detail = 'remediation dispatch failed: ' + String(err);
                          const haltContent = effectiveQuestion + '\n\n' + detail;
                          const haltWrite = await writeStallHalt(
                            this.projectRoot,
                            effectiveQuestion,
                            detail,
                            this.events,
                          ).catch(() => {
                            /* best-effort marker */
                          });
                          if (haltWrite?.status === 'written') await this.retireTerminalBuildStallInputs();
                          await this.persistPendingStateChanges(state, 'persist conductor transition');
                          const prUrl = await this.surfaceRemediationPr(haltContent);
                          await this.emitLoopHalt(effectiveQuestion, prUrl);
                          process.off('SIGINT', sigintHandler);
                          process.off('SIGTERM', sigterm);
                          return;
                        }
                      }

                      // #569: when the dispatch threw for a zero-work stall,
                      // outcome is left undefined (the throw's HALT body was
                      // skipped above) — there's nothing more to route here,
                      // so fall straight through to the end of this dispatch
                      // block without touching outcome.kind.
                      if (outcome) {
                        if (outcome.kind === 'route') {
                          // Task 5: answerable build stall — resume within the retry loop
                          // instead of rewinding to the outer step loop. When remediation
                          // returns target='build', extract the answer and continue the
                          // build retry loop without burning a retry attempt (attempt--).
                          if (outcome.target === 'build') {
                            await emitTracked({
                              type: 'kickback',
                              from: step.name,
                              to: outcome.target,
                              evidence: outcome.evidence,
                              count: remediationRounds,
                            });
                            retryHint = outcome.hint;
                            await removeStallQuestionEvidence(this.projectRoot, this.activeRegionChild);
                            attempt--;
                            continue;
                          }

                          // Task 7: Fail-closed route validation. A build-stall remediation
                          // outcome must route back to 'build' (answering the stall question).
                          // If remediation misroutes to a non-build step, halt with the
                          // question to signal the human that remediation is broken.
                          // #569: a zero-work stall never terminal-HALTs from
                          // this block — it falls through to the existing
                          // retry/auto-park path.
                          if (!isZeroWorkStall) {
                            const detail =
                              `misrouted to '${outcome.target}': build stall answers must be ` +
                              `disposition='build', not routed elsewhere.`;
                            const haltContent = effectiveQuestion + '\n\n' + detail;
                            const haltWrite = await writeStallHalt(
                              this.projectRoot,
                              effectiveQuestion,
                              detail,
                              this.events,
                            ).catch(() => {
                              /* best-effort marker */
                            });
                            if (haltWrite?.status === 'written') await this.retireTerminalBuildStallInputs();
                            await this.persistPendingStateChanges(state, 'persist conductor transition');
                            const prUrl = await this.surfaceRemediationPr(haltContent);
                            await this.emitLoopHalt(effectiveQuestion, prUrl);
                            process.off('SIGINT', sigintHandler);
                            process.off('SIGTERM', sigterm);
                            return;
                          }
                        }
                        if (outcome.kind === 'halt') {
                          // Task 6: Write HALT with question first, then disposition detail.
                          // This preserves the human question context that the /remediate skill
                          // determined requires human DECIDE, avoiding the generic
                          // "retries exhausted" message and ensuring the question is the
                          // first line the human sees.
                          // #569: a zero-work stall never terminal-HALTs from
                          // this block — it falls through to the existing
                          // retry/auto-park path.
                          if (!isZeroWorkStall) {
                            const haltContent = effectiveQuestion + '\n\n' + outcome.detail;
                            const haltWrite = await writeStallHalt(
                              this.projectRoot,
                              effectiveQuestion,
                              outcome.detail,
                              this.events,
                              outcome.haltClass,
                            ).catch(() => {
                              /* best-effort marker */
                            });
                            if (haltWrite?.status === 'written') await this.retireTerminalBuildStallInputs();
                            await this.persistPendingStateChanges(state, 'persist conductor transition');
                            const prUrl = await this.surfaceRemediationPr(haltContent);
                            await this.emitLoopHalt(effectiveQuestion, prUrl);
                            process.off('SIGINT', sigintHandler);
                            process.off('SIGTERM', sigterm);
                            return;
                          }
                        }
                        if (outcome.kind === 'none') {
                          // A bounded typed-planner round is exhausted. Preserve
                          // its final mechanical fault instead of flattening it
                          // into the legacy malformed/stale diagnosis.
                          const detail = `Remediation planner fault: ${outcome.reason}`;
                          // #569: a zero-work stall never terminal-HALTs from
                          // this block — it falls through to the existing
                          // retry/auto-park path. Carry the question and fault to
                          // that terminal path so an eventual HALT is equally
                          // actionable without changing auto-park admission.
                          if (!isZeroWorkStall) {
                            const haltContent = effectiveQuestion + '\n\n' + detail;
                            const haltWrite = await writeStallHalt(
                              this.projectRoot,
                              effectiveQuestion,
                              detail,
                              this.events,
                            ).catch(() => {
                              /* best-effort marker */
                            });
                            if (haltWrite?.status === 'written') await this.retireTerminalBuildStallInputs();
                            await this.persistPendingStateChanges(state, 'persist conductor transition');
                            const prUrl = await this.surfaceRemediationPr(haltContent);
                            await this.emitLoopHalt(effectiveQuestion, prUrl);
                            process.off('SIGINT', sigintHandler);
                            process.off('SIGTERM', sigterm);
                            return;
                          }
                          lastBuildStallReason = `${effectiveQuestion}\n\n${detail}`;
                        }
                      }
                    }

                    // Hand off: open an interactive Claude session so the user
                    // can break the stall. After the REPL exits, re-check
                    // completion one more time. If passing, the step succeeds;
                    // if still failing, fall into the normal recovery menu.
                    // Skipped in auto mode — there's no human to break the stall,
                    // so we fall straight through to the (auto) failure handling.
                    //
                    // Daemon + no_task_progress (not halt_marker) is the
                    // exception: there is no human to hand off to, AND falling
                    // through here (instead of breaking) lets the normal retry
                    // accounting keep going so a no_task_progress stall gets
                    // multiple remediation attempts within a single generous
                    // (e.g. maxRetries: 10) run, up to the step's own
                    // maxRetries budget, instead of capping at one stall
                    // detection per run.
                    if (!(this.daemon && stalled === 'no_task_progress')) {
                      if (this.mode !== 'auto' && this.stepRunner.runInteractive) {
                        await this.stepRunner.runInteractive(step.name, {
                          reason: result.output?.trim() || retryHint?.trim(),
                        });
                      }
                      const recheck = await checkStepCompletion(
                        this.projectRoot,
                        step.name,
                        await this.completionCtx(state),
                      );
                      if (recheck.done) {
                        succeeded = true;
                        successOutput = result.output;
                        stepResult = result;
                      }
                      break;
                    }
                  }
                  resolvedTasksBefore = resolvedTasksAfter;
                  headShaAttemptStart = headShaAfterBuild;
                }

                // Same step-written HALT rule as the dispatch-failure path above, at
                // the OTHER retry decision point: the step reported success but its
                // completion contract missed. This is the shape the failure was first
                // observed in — `acceptance_specs` refused, wrote a `needs-human` HALT,
                // was scored ✓, missed on `.pipeline/acceptance-specs-red.json`, and was
                // re-dispatched into the same contradiction. Same freshness guarantee:
                // only a marker this attempt produced can stop the retry.
                {
                  const stepWrittenHalt = await readStepWrittenHaltReason(this.projectRoot, haltBeforeAttempt);
                  if (stepWrittenHalt) {
                    await this.recordStepRefusal(
                      state,
                      step.name,
                      'needs-human',
                      stepWrittenHalt,
                      serialExecutionContext,
                    );
                    await this.emitLoopHalt(stepWrittenHalt);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                }

                if (progressBypassed || attempt < stepMaxRetries) {
                  // #188: same escalation annotation as the dispatch-failure emit
                  // above — the (model, effort) the upcoming attempt will use.
                  const nextAttempt = progressBypassed ? attempt : attempt + 1;
                  const escNext = escalateAttempt(
                    resolved.model,
                    resolved.effort,
                    nextAttempt,
                    resolved.escalate,
                    stepModelPolicy,
                  );
                  await emitTracked({
                    type: 'step_retry',
                    step: step.name,
                    attempt: nextAttempt,
                    maxAttempts: stepMaxRetries,
                    reason: completion.reason ?? 'completion check failed',
                    ...(result.model !== undefined && { model: result.model }),
                    ...(result.effort !== undefined && { effort: result.effort }),
                    ...(result.actualProvider !== undefined && { provider: result.actualProvider }),
                    ...(state.complexity_tier !== undefined && { tier: state.complexity_tier }),
                    resolvedBefore: retryResolvedBefore,
                    resolvedAfter: retryResolvedAfter,
                    ...(progressBypassed &&
                      progressAttemptCeiling !== undefined && {
                        progressAttempt: progressAttempts,
                        progressAttemptCeiling,
                      }),
                    ...(resolved.escalate &&
                      !usesSelfBuildDispatch && {
                        escalatedModel: escNext.model,
                        escalatedEffort: escNext.effort,
                      }),
                    executionContext: serialExecutionContext,
                  });
                  // T4: this attempt made forward progress and is under the
                  // progress-attempt ceiling — undo the `attempt++` at the top
                  // of the loop so it doesn't consume the fixed
                  // `stepMaxRetries` budget.
                  if (progressBypassed) {
                    attempt--;
                  }
                  continue;
                }
                // Task 8 (builds-stall-when-work-lands-without-task-trailer-):
                // budget exhausted with NO attempt ever satisfying the
                // completion gate would normally fall straight into the
                // `!succeeded` HALT/recovery path below. But if at least one
                // attempt moved HEAD with real, unattributed commits
                // (`anyAttemptMovedHead`), the work is genuinely landing —
                // it's just not stamped against a plan task row. Treat that
                // as a routing problem, not a stall: exit through the exact
                // same success seam `completion.done` uses (no second advance
                // code path) so the run proceeds to `build_review`, and record
                // which plan task ids were left unresolved so an operator can
                // still see the gap in `conduct-state.json`.
                const escapeFloorsClear =
                  step.name === 'build' &&
                  anyAttemptMovedHead &&
                  (await uncommittedPathsOrNull(await this.completionCtx(state))) === null &&
                  // D9 (both doors): the escape never bypasses the
                  // whole-feature simplify floor the completion gate enforces.
                  (await featureSimplifyMissingReason(this.projectRoot, this.activeRegionChild)) === null;
                // D11 (both doors): the escape never bypasses the pre-check, and
                // its miss becomes the reason the exhausted BUILD halts with.
                const escapePreCheckMiss = escapeFloorsClear ? await this.buildPreCheckMissReason() : null;
                if (escapePreCheckMiss) {
                  lastError = `Step '${step.name}' completed but completion check failed: ${escapePreCheckMiss}`;
                }
                if (escapeFloorsClear && escapePreCheckMiss === null) {
                  let routedReason: string | undefined;
                  try {
                    const statusPath = join(this.projectRoot, '.pipeline/task-status.json');
                    const raw = await readFile(statusPath, 'utf-8');
                    const parsed = JSON.parse(raw) as unknown;
                    const tasks = normalizeTasks(parsed);
                    const planIds = tasks.map((t) => t.id).filter((id): id is string => id !== undefined);
                    const resolved = await resolveTaskIds(this.projectRoot, planIds);
                    const unresolvedIds = planIds.filter((id) => !resolved.has(id));
                    routedReason = `routed: unresolved [${unresolvedIds.join(', ')}] after ${attempt} attempts with commit movement`;
                  } catch {
                    // Fail-soft: if task-status.json is missing/unparseable we
                    // still route (real commits landed — the whole point of
                    // this seam), just without an ids list in the reason.
                    routedReason = `routed: unresolved [] after ${attempt} attempts with commit movement`;
                  }
                  state.build_routed_reason = routedReason;
                  // Persist immediately: the loop's normal success tail calls
                  // `saveStepStatus`, which reads the CURRENT on-disk state,
                  // flips only `step.name`/`last_step`, and writes it back — an
                  // in-memory-only field set here would never reach disk
                  // otherwise, since saveStepStatus's read-modify-write starts
                  // from whatever is already persisted, not from this `state`
                  // object.
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  succeeded = true;
                  buildRoutedForward = true;
                  successOutput = result.output;
                  stepResult = result;
                  break;
                }
                break;
              } else {
                succeeded = true;
                successOutput = result.output;
                stepResult = result;
                break;
              }
            }

            if (
              !succeeded &&
              ((step.name === 'build_review' && lastError !== '') ||
                (this.verifyArtifacts && stepHasCompletionCheck(step.name, this.config)))
            )
              break;

            succeeded = true;
            successOutput = result.output;
            stepResult = result;
            break;
          }

        if (succeeded && step.name === 'architecture_review_as_built') {
          const projectionRefusal = await this.projectPendingAsBuiltRemediationFindings();
          if (projectionRefusal !== undefined) {
            const reason =
              `as-built architecture review halted: remediated findings could not be projected ` +
              `into the verdict artifact — ${projectionRefusal}`;
            await this.closeOpenExecutions();
            await this.writeHaltMarker(reason + '\n', 'needs-human');
            await this.persistPendingStateChanges(state, 'persist conductor transition');
            const prUrl = await this.surfaceRemediationPr(reason);
            await this.emitLoopHalt(reason, prUrl);
            process.off('SIGINT', sigintHandler);
            process.off('SIGTERM', sigterm);
            return;
          }
        }

        // An adjudication-settled build_review is a clean PASS for the rest of
        // the loop.  Keep that fact through the shared success tail so it
        // emits the same completion event and closes any active child region.
        const buildReviewAdjudicationSettlement = { settled: false };
        settledBuildReviewFailure: {
          if (!succeeded) {
            if (failedStepResult?.refusal) {
              const { kind, reason } = failedStepResult.refusal;
              await this.writeHaltMarker(
                reason + '\n',
                kind === 'seal' ? PROTECTED_ARTIFACT_HALT_CLASS : 'needs-human',
              );
              await this.recordStepRefusal(state, step.name, kind, reason, serialExecutionContext);
              await this.emitLoopHalt(reason);
              process.off('SIGINT', sigintHandler);
              process.off('SIGTERM', sigterm);
              return;
            }
            const pendingBuildReviewAggregate =
              step.name === 'build_review' &&
              (await readFile(pipelinePathFor(this.projectRoot, 'build-review.json', this.activeRegionChild), 'utf8')
                .then((content) => {
                  try {
                    const verdict = validateBuildReviewVerdict(JSON.parse(content));
                    return verdict?.ok === true && verdict.verdict === 'FAIL';
                  } catch {
                    return false;
                  }
                })
                .catch(() => false));
            // Only a current raw FAIL is pending adjudication. Dispatch failures
            // and stale/missing/non-failing verdicts remain terminal failures.
            if (!pendingBuildReviewAggregate) {
              await this.saveConductorStepStatus(state, step.name, 'failed');
            }
            if (step.name === 'build') {
              const [headAfter, treeAfter, resolvedAfter] = await Promise.all([
                currentCommitSha(this.projectRoot),
                currentTreeHash(this.projectRoot),
                countResolvedTasks(this.projectRoot, this.activeRegionChild),
              ]);
              const outcomeStore = await readBuildOutcome(this.projectRoot);
              const note = lastError ? lastError.split('\n').slice(-200) : undefined;
              const gate = await pendingBuildKickbackGate();
              await this.recordBuildOutcome({
                terminalOutcome: 'failed',
                deliveredCaseIds: deliveredBuildReviewCaseIds,
                note,
                gate,
                rung: buildOutcomeRung(failedStepResult, lastBuildEscalation),
                treeBefore: treeHashBeforeBuild,
                treeAfter,
                resolvedBefore: resolvedTasksBefore,
                resolvedAfter,
                headBefore: headShaBeforeBuild,
                headAfter,
                outcomeStore,
              });
            }
            if (!pendingBuildReviewAggregate) {
              await emitTracked({
                type: 'step_failed',
                step: step.name,
                error: lastError,
                retryCount: attempt,
                ...(failedStepResult?.exitFacts !== undefined && { providerExit: failedStepResult.exitFacts }),
                ...(failedStepResult?.effort !== undefined && { effort: failedStepResult.effort }),
                ...(state.complexity_tier !== undefined && { tier: state.complexity_tier }),
                ...(failedStepResult?.observedIntervals
                  ? { observedIntervals: failedStepResult.observedIntervals }
                  : {}),
                executionContext: serialExecutionContext,
              });
            }

            // Auto mode is unattended — NEVER prompt or open a REPL. An advisory
            // step's failure auto-skips so it can't block the run; a gating or
            // structural failure (e.g. plan, build) stops the run for a human to
            // inspect. This must come before the interactive recovery menu below.
            if (this.mode === 'auto' || (step.name === 'build_review' && this.hasEnabledCustomBuildReviewPolicy())) {
              if (step.enforcement === 'advisory') {
                // Advisory means "does not block the pipeline" — it must NOT mean
                // "reports success having produced nothing". Record the skip AND,
                // for a verdict-bearing advisory step, the failure that
                // caused it, so the durable gate record names the missing
                // artifact instead of leaving a hole a reader can only read as
                // "it passed".
                await this.recordStepSkip(
                  state,
                  step,
                  `advisory step failed after ${attempt} attempt(s): ${lastError ?? 'no reason recorded'}`,
                );
                continue;
              }

              // A runner's typed unretryable-input failure cannot be repaired by
              // any step-specific recovery route. Preserve advisory skips above,
              // then let the common terminal below record the needs-human halt.
              let finishRemediationPlannerFault: string | undefined;
              if (unretryableInputFailure === undefined) {
                // prd-audit gap-aware routing (daemon only). A blocking audit halts
                // today regardless of cause. Instead, distinguish WHO can close the
                // gap: a pure implementation gap (impl-gap) is the daemon's to fix —
                // route back to BUILD and re-audit (bounded by prdAuditSelfHeals so
                // an impl-gap it can't actually close still halts). A product/plan
                // gap (intended-drift, or an unclassifiable blocking row) needs a
                // human DECIDE amendment the daemon can't run — halt for inspection.
                // Manual-test FAIL routing (daemon only, #367): a manual_test that
                // exhausted its retries with FAIL rows recorded is an implementation
                // gap by definition — the routing question prd_audit needs an agent
                // for (impl vs product-scope) has exactly one answer here, so route
                // deterministically back to BUILD with the FAIL rows as the retry
                // hint (no /remediate dispatch). A non-FAIL gate miss (missing/stale
                // results — the skill never ran or recorded properly) carries no bug
                // evidence to hand BUILD and falls through to the generic gating
                // HALT below, as does an exhausted self-heal budget.
                if (this.daemon && step.name === 'manual_test') {
                  const failRows = await readManualTestFailRows(this.projectRoot);
                  if (failRows.length > 0) {
                    const outcome = await handleManualTestFailKickback(failRows);
                    if (outcome.action === 'return') return;
                    i = outcome.nextIndex;
                    continue;
                  }
                }

                // Native full-suite failure routing (Task 17): the verifier owns
                // execution and redaction, so carry its typed reason + sanitized
                // diagnostic into the existing bounded BUILD kickback loop. This
                // is mechanical and therefore applies to every auto-mode run, not
                // only daemon-hosted runs.
                const fullSuiteFailure = failedStepResult?.fullSuiteVerification;
                if (step.name === 'test_suite' && fullSuiteFailure?.status === 'FAILED') {
                  // The verifier's only semantic suite result is a completed command
                  // with a non-zero exit. Every other typed result says it could not
                  // establish that verdict, so preserve that infrastructure class
                  // rather than charging the code-repair kickback budget.
                  if (fullSuiteFailure.reason !== 'nonzero_exit') {
                    const reason =
                      `test_suite infrastructure failure (${fullSuiteFailure.reason}): ` +
                      `${fullSuiteFailure.message}\nEvidence: .pipeline/test-suite-evidence.json`;
                    await this.writeHaltMarker(reason + '\n', 'needs-human');
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                  const evidence =
                    `full-suite verification failed (${fullSuiteFailure.reason}): ` +
                    `${fullSuiteFailure.message}\nEvidence: .pipeline/test-suite-evidence.json`;
                  const remediationRecord = await this.recordDeterministicGateRepair('test_suite', fullSuiteFailure);
                  const kickback = await consumeKickbackBudget('test_suite', evidence);
                  const count = kickback.entry.count;
                  if (!kickback.exhausted) {
                    await emitTracked({
                      type: 'kickback',
                      from: 'test_suite',
                      to: 'build',
                      evidence,
                      count,
                    });
                    pendingRetryHints.set(
                      'build',
                      `test_suite failed:\n${evidence}\n` +
                        (remediationRecord ? `Recorded rebase-repair context: ${remediationRecord.id}\n` : '') +
                        'Fix and commit the failure before the suite is re-run.',
                    );
                    if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) return;
                    const navigationIndex = await this.navigateStateBack(state, 'build', steps);
                    // The failed native gate is not covered by the done-only stale
                    // cascade; restage it explicitly for the next BUILD lap.
                    await this.commitStateChanges(state, 'restage test_suite after BUILD kickback', {
                      test_suite: 'stale',
                    });
                    i = navigationIndex - 1; // for-loop i++ lands on build
                    continue;
                  }
                  const reason =
                    `test_suite failure unresolved after ${count} build kickback(s) ` +
                    `(cap ${MAX_KICKBACKS_PER_GATE}): ${evidence}`;
                  await this.writeHaltMarker(reason + '\n', 'needs-human');
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(reason);
                  await this.emitLoopHalt(reason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }

                if (
                  step.name === 'build_review' &&
                  buildReviewMalformedCovers !== undefined &&
                  (this.daemon || this.mode === 'auto' || this.hasEnabledCustomBuildReviewPolicy())
                ) {
                  const evidence = failedStepResult?.output ?? '';
                  const kickback = await consumeKickbackBudget('build_review', evidence);
                  const routedRepairCreditApplied =
                    cumulativeKickbackBoundEnabled && kickback.cumulativeExhausted
                      ? await consumeCurrentRoutedRepairCredit()
                      : false;
                  if (cumulativeKickbackBoundEnabled && kickback.cumulativeExhausted && !routedRepairCreditApplied) {
                    const reason = this.withActiveChild(
                      `build_review cumulative kickback cap exceeded:\n` +
                        renderKickbackBudgetView(kickback.entry, 'build_review', MAX_CUMULATIVE_KICKBACKS_BUILD_REVIEW),
                    );
                    const capEntry = await recordKickbackCapEvidence(
                      this.projectRoot,
                      'build_review',
                      {
                        consumed: kickback.entry.cumulative,
                        limit: kickback.entry.effectiveLimit ?? MAX_CUMULATIVE_KICKBACKS_BUILD_REVIEW,
                        latestReason: kickback.entry.lastReason,
                      },
                      this.activeRegionChild,
                    );
                    const markerResult = await this.writeHaltMarker(
                      `${reason}\nKickback halt generation: ${capEntry.capEvidence!.haltGeneration}\n`,
                      'needs-human',
                    );
                    if (markerResult.status === 'failed') {
                      this.log?.(`halt marker write failed: ${markerResult.path} — ${markerResult.reason}`);
                    }
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                  if (!kickback.exhausted || routedRepairCreditApplied) {
                    await emitTracked({
                      type: 'kickback',
                      from: 'build_review',
                      to: 'build',
                      evidence,
                      count: kickback.entry.count,
                      cumulativeCount: kickback.entry.cumulative,
                    });
                    pendingRetryHints.set(
                      'build',
                      `build_review found malformed Covers markers:\n${evidence}\n` +
                        'Fix each token to an accepted form and commit before build_review re-runs.',
                    );
                    if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) return;
                    await captureKickbackToBuildContext('build_review');
                    const navigationIndex = await this.navigateStateBack(state, 'build', steps);
                    await this.commitStateChanges(
                      state,
                      'restage BUILD review after malformed Covers kickback',
                      filterRestageChanges(state, { build_review: 'stale', manual_test: 'stale' }),
                    );
                    i = navigationIndex - 1;
                    continue;
                  }
                  const reason =
                    `build_review malformed Covers markers unresolved after ${kickback.entry.count} ` +
                    `build kickback(s) (cap ${MAX_KICKBACKS_PER_GATE}): ${evidence}`;
                  await this.writeHaltMarker(reason + '\n', 'needs-human');
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(reason);
                  await this.emitLoopHalt(reason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }

                // build_review kickback (daemon only, Task 13): a FAIL verdict from
                // the objective grader between `build` and `manual_test` is an
                // implementation gap by definition — route back to BUILD with the
                // grader's reasons as the retry hint. Uses the durable kickback ledger
                // keyed by 'build_review' (the same anti-ping-pong mechanism the
                // gate-driven tail uses for other gates), bounded by
                // MAX_KICKBACKS_PER_GATE like the other self-heal loops.
                if (
                  step.name === 'build_review' &&
                  (this.daemon || this.mode === 'auto' || this.hasEnabledCustomBuildReviewPolicy())
                ) {
                  let verdictRaw: unknown = null;
                  try {
                    verdictRaw = JSON.parse(
                      await readFile(
                        pipelinePathFor(this.projectRoot, 'build-review.json', this.activeRegionChild),
                        'utf-8',
                      ),
                    );
                  } catch {
                    /* missing/unreadable — falls through to generic HALT below */
                  }
                  const parsed = verdictRaw !== null ? validateBuildReviewVerdict(verdictRaw) : null;
                  if (parsed?.ok && parsed.verdict === 'FAIL') {
                    // #1740 follow-up: this raw read bypasses the completion
                    // predicate's lap-freshness guard, so without this check a
                    // FAIL aggregate from a PRIOR lap re-raises its (already
                    // fixed) findings as kickbacks forever — the stored lapId
                    // never changes while HEAD moves every lap. Treat a stale-lap
                    // aggregate as no verdict at all: discard it and re-land on
                    // build_review so the grader writes a brand-new verdict.
                    const staleLap = await discardStaleLapBuildReviewFail(
                      this.projectRoot,
                      verdictRaw,
                      undefined,
                      this.activeRegionChild,
                    );
                    if (staleLap) {
                      staleLapDiscards += 1;
                      if (staleLapDiscards > 1) {
                        const reason =
                          `build_review stale-lap FAIL persists after discard: the grader rewrote an ` +
                          `aggregate for prior lap ${staleLap.storedLapId} while HEAD is at ` +
                          `${staleLap.currentLapId} — re-landing again would loop; halting for inspection`;
                        await this.writeHaltMarker(reason + '\n', 'needs-human');
                        await this.persistPendingStateChanges(state, 'persist conductor transition');
                        const prUrl = await this.surfaceRemediationPr(reason);
                        await this.emitLoopHalt(reason, prUrl);
                        process.off('SIGINT', sigintHandler);
                        process.off('SIGTERM', sigterm);
                        return;
                      }
                      this.log?.(
                        `build_review FAIL aggregate belongs to prior lap ${staleLap.storedLapId} ` +
                          `(current ${staleLap.currentLapId}) — discarded; a prior lap's FAIL is never kicked back`,
                      );
                      await emitTracked({
                        type: 'build_review_stale_aggregate',
                        ...staleLap,
                      });
                      await this.saveConductorStepStatus(state, step.name, 'failed');
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      i = i - 1; // for-loop i++ re-lands on build_review
                      continue;
                    }
                    const aggregate = parseBuildReviewAggregate(verdictRaw);
                    // The compatibility selector lives at the conductor boundary:
                    // scalar/legacy verdicts retain the historical raw route, while
                    // a current raw aggregate defaults to the post-join path.
                    if (aggregate && this.buildReviewAdjudicationEnabled()) {
                      const effective = await (this.buildReviewEffectiveResolver ?? resolveEffectiveBuildReviewVerdict)(
                        this.projectRoot,
                        verdictRaw,
                        {
                          emit: async (event) => {
                            await this.events.emit(event);
                          },
                          minConfidence: buildReviewConfidenceFloors(resolveBuildReviewConfig(this.config)),
                          minSeverity: buildReviewSeverityThresholds(resolveBuildReviewConfig(this.config)),
                          child: this.activeRegionChild,
                          adjudicationEnabled: this.buildReviewAdjudicationEnabled(),
                        },
                      );
                      // Old raw aggregate fixtures (and pre-adjudication callers)
                      // have no worktree identity from which a feature-local case
                      // store can be selected.  They retain the exact historical
                      // raw lane.  Every other disposition/state failure is still
                      // authoritative and therefore fail-closed.
                      const legacyAdjudicationInput = !effective.ok
                        ? effective.reason === 'build-review feature identity is unavailable'
                        : !('feature' in effective) || effective.feature === undefined;
                      if (legacyAdjudicationInput && this.hasEnabledCustomBuildReviewPolicy()) {
                        const reason =
                          'build_review custom-capability error: compatibility adjudication requires feature identity';
                        await this.writeHaltMarker(reason + '\n', 'needs-human');
                        await this.persistPendingStateChanges(state, 'persist conductor transition');
                        await this.emitLoopHalt(reason);
                        return;
                      }
                      if (!effective.ok && !legacyAdjudicationInput) {
                        const reason = `build_review adjudication halted: ${effective.reason}`;
                        await this.writeHaltMarker(reason + '\n', 'needs-human');
                        await this.persistPendingStateChanges(state, 'persist conductor transition');
                        await this.emitLoopHalt(reason);
                        return;
                      }
                      if (effective.ok && !legacyAdjudicationInput) {
                        // A raw FAIL can already be an effective PASS through
                        // acceptance, suppression, or advisory policy.  It has no
                        // actionable graph to adjudicate; settle durable case state
                        // and enter the ordinary PASS tail directly.
                        if (
                          effective.effective.verdict === 'PASS' ||
                          (effective.effective.unresolvedFindingIds.length === 0 &&
                            effective.effective.uncoveredInfrastructureFailureRubrics.length === 0 &&
                            (effective.effective.uncoveredScopeIncompleteRubrics?.length ?? 0) === 0)
                        ) {
                          if (
                            (await this.settleCleanBuildReviewSuccess(state, buildReviewAdjudicationSettlement)) ===
                            'halted'
                          )
                            return;
                          succeeded = true;
                          break settledBuildReviewFailure;
                        }
                        // Only uncovered coverage faults pin the mechanical lane.
                        // Mapping an undifferentiated list to `retry` treated a
                        // branch the operator had already covered with an exact
                        // reduced-coverage decision as a live fault, so a
                        // content-complete PASS was unreachable.
                        const uncoveredInfrastructure = effective.effective.uncoveredInfrastructureFailureRubrics;
                        const uncoveredScopeIncomplete = effective.effective.uncoveredScopeIncompleteRubrics ?? [];
                        const mechanicalLedger = await readKickbackLedger(this.projectRoot, this.activeRegionChild);
                        if (isUnreadableKickbackGate(mechanicalLedger, 'build_review')) {
                          const reason = `build_review adjudication halted: kickback ledger gate 'build_review' is unreadable`;
                          await this.writeHaltMarker(reason + '\n', 'needs-human');
                          await this.persistPendingStateChanges(state, 'persist conductor transition');
                          await this.emitLoopHalt(reason);
                          return;
                        }
                        const mechanicalFaults = mechanicalLedger.gates.build_review?.mechanicalFaults ?? 0;
                        const mechanical =
                          uncoveredInfrastructure.length === 0 && uncoveredScopeIncomplete.length === 0
                            ? 'healthy'
                            : mechanicalFaults >= MAX_MECHANICAL_FAULTS_BUILD_REVIEW
                              ? 'halt'
                              : 'retry';
                        // Covered faults can release retry routing, but they never
                        // prove that a case source was absent. Keep that evidence
                        // boundary distinct from the retry/halt mechanical lane.
                        const absenceRetirementMechanicallyHealthy =
                          isBuildReviewLapHealthyForAbsenceRetirement(aggregate);
                        const resolveOperatorResolvedFindingIds = async (): Promise<ReadonlySet<string>> => {
                          const latest = await (
                            this.buildReviewEffectiveResolver ?? resolveEffectiveBuildReviewVerdict
                          )(this.projectRoot, verdictRaw, {
                            emit: async (event) => {
                              await this.events.emit(event);
                            },
                            minConfidence: buildReviewConfidenceFloors(resolveBuildReviewConfig(this.config)),
                            minSeverity: buildReviewSeverityThresholds(resolveBuildReviewConfig(this.config)),
                            child: this.activeRegionChild,
                            adjudicationEnabled: this.buildReviewAdjudicationEnabled(),
                          });
                          if (!latest.ok) throw new Error(latest.reason);
                          return new Set(latest.effective.acceptedFindingIds);
                        };
                        // Carry authority is the feature's current disposition
                        // ledger, not merely the current lap's accepted ids.  The
                        // origin necessarily belongs to an earlier finding id.
                        const resolveEffectiveAcceptedSourceIds = async (): Promise<ReadonlySet<string>> => {
                          const listed = await new BuildReviewDispositionStore(this.projectRoot).list(
                            effective.feature,
                          );
                          if (!listed.ok) throw new Error(listed.message);
                          return new Set(
                            listed.records
                              .filter(
                                (record) =>
                                  !('contractVersion' in record.finding.canonicalPayload) ||
                                  record.finding.canonicalPayload.contractVersion ===
                                    CURRENT_BUILD_REVIEW_RUBRIC_CONTRACT_VERSION,
                              )
                              .map((record) => `${record.finding.canonicalPayload.rubric}:${record.finding.id}`),
                          );
                        };
                        const resolvedReviewConfig = resolveBuildReviewConfig(this.config);
                        // Deferred-finding issue filing is opt-in. Off (the
                        // default), deferrals finalize as recorded-unfiled and no
                        // tracker or creation authority is consulted.
                        const fileDeferredFindingIssues = resolvedReviewConfig.fileDeferredFindingIssues;
                        const trackerRepo = fileDeferredFindingIssues ? await this.resolveTrackerRepoSlug() : undefined;
                        // A deferred issue is creation, not an existing-resource
                        // mutation. Obtain fresh feature provenance now and mint the
                        // opaque, one-shot capability before exposing a filing path
                        // to the coordinator. Missing authority yields a `fileIssue`
                        // that fails the deferral durably, naming the cause.
                        const featureCreationAuthority =
                          trackerRepo === undefined
                            ? undefined
                            : await (async () => {
                                const slug = this.featureSlug ?? state.feature_desc;
                                const branch = state.worktree_branch ?? this.worktreeBranch;
                                if (!slug || !branch) return undefined;
                                const mutation = await this.resolveFeatureCreationMutation({
                                  cwd: this.projectRoot,
                                  slug,
                                  branch,
                                  git: (args) => this.git(args, { cwd: this.projectRoot }),
                                  gh: this.gh,
                                });
                                return mutation
                                  ? authorizeGithubFeatureIssueCreation({ repository: trackerRepo, mutation })
                                  : undefined;
                              })();
                        const floors = buildReviewConfidenceFloors(resolvedReviewConfig);
                        const suppressedFindingIds = effective.effective.suppressedFindingIds ?? [];
                        const advisoryFindingIds = effective.effective.advisoryFindingIds ?? [];
                        const outOfDeltaFindingIds = effective.effective.outOfDeltaFindingIds ?? [];
                        // One shared projection with the effective-verdict seam that
                        // already persisted these rows for this lap; the coordinator
                        // re-runs that same idempotent upsert rather than owning a
                        // second, divergent write.
                        const suppressions = projectBuildReviewSuppressionEntries({
                          aggregate,
                          suppressedFindingIds,
                          floors,
                        });
                        const advisories = projectBuildReviewAdvisoryEntries({
                          aggregate,
                          advisoryFindingIds,
                          thresholds: buildReviewSeverityThresholds(resolvedReviewConfig),
                        });
                        // Provenance regions are resolved against the immutable
                        // diff named by each current artifact, never against an
                        // anchor hash that may be a test title or custom region.
                        const changedFilesBySource = new Map<
                          string,
                          Promise<ReturnType<typeof deriveChangedFileReferences> | undefined>
                        >();
                        const artifactFacts = await readBuildReviewAdjudicationArtifactFacts(
                          this.projectRoot,
                          aggregate,
                          {
                            changedFilesForArtifact: async (artifact) => {
                              const scope = artifact.reviewScope;
                              if (scope === undefined || 'kind' in scope) return undefined;
                              const key = `${scope.mergeBase}..${scope.headSha}`;
                              let changedFiles = changedFilesBySource.get(key);
                              if (changedFiles === undefined) {
                                changedFiles = this.git(['diff', '--no-ext-diff', key], { cwd: this.projectRoot })
                                  .then((result) => deriveChangedFileReferences(result.stdout))
                                  .catch(() => undefined);
                                changedFilesBySource.set(key, changedFiles);
                              }
                              return changedFiles;
                            },
                          },
                          this.activeRegionChild,
                        );
                        // Settlement gate: `verdictRaw` is the aggregate the join
                        // recorded after every branch settled; the shared operation
                        // refuses anything that does not parse as that complete lap.
                        const outcome = await applyBuildReviewOutcome({
                          recordedAggregate: verdictRaw,
                          adjudication: {
                            projectRoot: this.projectRoot,
                            feature: effective.feature,
                            ...(this.activeRegionChild === undefined ? {} : { child: this.activeRegionChild }),
                            operatorResolvedFindingIds: new Set(effective.effective.acceptedFindingIds),
                            suppressedFindingIds: new Set(suppressedFindingIds),
                            advisoryFindingIds: new Set(advisoryFindingIds),
                            outOfDeltaFindingIds: new Set(outOfDeltaFindingIds),
                            declaredSeverityThresholds: buildReviewSeverityThresholds(resolvedReviewConfig),
                            suppressions: [...suppressions, ...advisories],
                            resolveOperatorResolvedFindingIds,
                            resolveEffectiveAcceptedSourceIds,
                            mechanical,
                            absenceRetirementMechanicallyHealthy,
                            priorFindingDigests: artifactFacts.priorFindingDigests,
                            ...(artifactFacts.provenance === undefined ? {} : { provenance: artifactFacts.provenance }),
                            chargeInput: {
                              treeHash: await currentTreeHash(this.projectRoot),
                              resolvedCount: await countResolvedTasks(this.projectRoot, this.activeRegionChild),
                              reason: buildReviewFailureDetails(parsed).join('\n') || 'build_review adjudicated action',
                            },
                            ...(this.buildReviewChargeEffect === undefined
                              ? {}
                              : { chargeEffect: this.buildReviewChargeEffect }),
                            judge: async (context) => {
                              const requestedMode =
                                typeof context === 'object' &&
                                context !== null &&
                                'mode' in context &&
                                ((context as { mode?: unknown }).mode === 'case-v1' ||
                                  (context as { mode?: unknown }).mode === 'case-v2')
                                  ? (context as { mode: 'case-v1' | 'case-v2' }).mode
                                  : 'case-v1';
                              const dispatched = await this.stepRunner.run('remediate', state, {
                                retryReason: `Adjudicate this complete build-review context only; write ${requestedMode} remediation output.\n${JSON.stringify(context)}`,
                              });
                              if (!dispatched.success) {
                                throw new RemediateDispatchError(
                                  dispatched.provider ?? 'unknown',
                                  dispatched.exitFacts,
                                );
                              }
                              const judgement = await readRemediationCaseJudgement(
                                this.projectRoot,
                                state.session_started_at,
                              );
                              if (!judgement.ok) throw new Error(judgement.reason);
                              if (this.activeRegionChild !== undefined) {
                                await relocateRemediationCaseJudgement(this.projectRoot, this.activeRegionChild);
                              }
                              return judgement.judgement;
                            },
                            // Task 18 Done-when 4: the deferral path is only reachable
                            // when the production call carries all three dependencies.
                            // Omitting them left marker lookup, issue filing, and
                            // deferral completion dead in production while an injected
                            // coordinator fixture kept passing.
                            ...(!fileDeferredFindingIssues ? { recordDeferralsUnfiled: true } : {}),
                            ...(trackerRepo === undefined
                              ? {}
                              : {
                                  repo: trackerRepo,
                                  tracker: createGithubTrackerClient(this.gh, { events: this.events }),
                                  // Without authority a reserved deferral must still
                                  // finalize: fail it durably, naming why (#3265).
                                  ...(featureCreationAuthority === undefined
                                    ? {
                                        fileIssue: async () => {
                                          throw new Error(
                                            'GitHub issue-creation authority is unavailable: current feature provenance did not authorize issue.create',
                                          );
                                        },
                                      }
                                    : {
                                        fileIssue: async (issue: {
                                          title: string;
                                          body: string;
                                          priority: 'critical' | 'high' | 'medium' | 'low';
                                        }) => {
                                          const filed = await fileIntakeIssue(
                                            {
                                              title: issue.title,
                                              body: issue.body,
                                              priority: issue.priority,
                                              repo: trackerRepo,
                                            },
                                            {
                                              creation: {
                                                authority: featureCreationAuthority,
                                                operations: createIntakeFilingOperations(
                                                  this.gh,
                                                  this.projectRoot,
                                                  featureCreationAuthority,
                                                  this.events,
                                                ),
                                              },
                                            },
                                          );
                                          return { issueUrl: filed.issueUrl };
                                        },
                                      }),
                                }),
                            emit: async (event) => {
                              await this.events.emit(event);
                            },
                            emitOrThrow: async (event) => this.events.emitOrThrow(event),
                          },
                        });
                        if (
                          outcome.kind === 'decision-stop' ||
                          (outcome.kind === 'infrastructure' && outcome.status === 'halt')
                        ) {
                          const detail =
                            outcome.kind === 'decision-stop'
                              ? [
                                  outcome.detail,
                                  describeBuildReviewDecisionStops(outcome.stops),
                                  ...(outcome.remainingInfrastructure
                                    ? [BUILD_REVIEW_REMAINING_INFRASTRUCTURE_NOTE]
                                    : []),
                                ]
                                  .filter((line) => line !== '')
                                  .join('\n')
                              : [
                                  outcome.reason,
                                  describeBuildReviewScopeIncompleteFaults(
                                    aggregate.scopeIncomplete.filter((fault) =>
                                      uncoveredScopeIncomplete.includes(fault.rubric),
                                    ),
                                  ),
                                ]
                                  .filter((line) => line !== '')
                                  .join('\n');
                          const trace = outcome.trace;
                          const reason = `build_review adjudication halted: ${detail}` + (trace ? `\n${trace}` : '');
                          await this.writeHaltMarker(reason + '\n', 'needs-human');
                          await this.persistPendingStateChanges(state, 'persist conductor transition');
                          await this.emitLoopHalt(reason);
                          return;
                        }
                        if (outcome.kind === 'settled') {
                          if (
                            (await this.settleCleanBuildReviewSuccess(state, buildReviewAdjudicationSettlement)) ===
                            'halted'
                          )
                            return;
                          // A settled raw failure continues through the normal
                          // success tail, rather than selecting this lap again.
                          succeeded = true;
                          this.log?.(outcome.trace);
                          break settledBuildReviewFailure;
                        }
                        if (outcome.kind === 'repair') {
                          const ledger = await readKickbackLedger(this.projectRoot, this.activeRegionChild);
                          const count = ledger.gates.build_review?.count ?? 1;
                          const evidence =
                            `build-review admitted repair ${outcome.caseIds.join(', ')}\n${outcome.trace}` +
                            (outcome.remainingInfrastructure ? `\n${BUILD_REVIEW_REMAINING_INFRASTRUCTURE_NOTE}` : '');
                          await emitTracked({ type: 'kickback', from: 'build_review', to: 'build', evidence, count });
                          pendingRetryHints.set('build', `build_review adjudication: ${evidence}`);
                          if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) return;
                          await captureKickbackToBuildContext('build_review');
                          const navigationIndex = await this.navigateStateBack(state, 'build', steps);
                          await this.commitStateChanges(
                            state,
                            'restage BUILD review after adjudicated kickback',
                            filterRestageChanges(state, { build_review: 'stale', manual_test: 'stale' }),
                          );
                          i = navigationIndex - 1;
                          continue;
                        }
                        // adr-2026-08-29 D3.2: no actionable content route remains
                        // and coverage is uncovered. That is the MECHANICAL
                        // lane — re-land build_review under its own bounded
                        // allowance. Falling through to the legacy raw route spent a
                        // semantic kickback and re-sent content the judgement had
                        // already finalized back to BUILD as raw reasons.
                        const uncoveredRubric = uncoveredInfrastructure[0] ?? uncoveredScopeIncomplete[0];
                        const uncoveredResult = uncoveredRubric ? aggregate.results[uncoveredRubric] : undefined;
                        const scopeFault =
                          uncoveredRubric && uncoveredScopeIncomplete.includes(uncoveredRubric)
                            ? aggregate.scopeIncomplete.find((fault) => fault.rubric === uncoveredRubric)
                            : undefined;
                        const bumpedMechanicalFaults = await bumpMechanicalFaultsInLedgerResult(
                          this.projectRoot,
                          'build_review',
                          uncoveredRubric && uncoveredResult?.kind === 'infrastructure-failure'
                            ? {
                                rubric: uncoveredRubric,
                                reason: uncoveredResult.reason,
                                detail: uncoveredResult.detail ?? 'uncovered infrastructure failure on a settled lap',
                                lapId: aggregate.lapId,
                              }
                            : scopeFault === undefined
                              ? undefined
                              : {
                                  rubric: scopeFault.rubric,
                                  reason: scopeFault.reason,
                                  detail: scopeFault.detail,
                                  lapId: aggregate.lapId,
                                },
                          this.activeRegionChild,
                        );
                        if (bumpedMechanicalFaults.kind === 'unreadable') {
                          const reason = `build_review adjudication halted: ${bumpedMechanicalFaults.reason}`;
                          await this.writeHaltMarker(reason + '\n', 'needs-human');
                          await this.persistPendingStateChanges(state, 'persist conductor transition');
                          await this.emitLoopHalt(reason);
                          return;
                        }
                        await this.saveConductorStepStatus(state, step.name, 'failed');
                        await this.persistPendingStateChanges(state, 'persist conductor transition');
                        i = i - 1; // for-loop i++ re-lands on build_review
                        continue;
                      }
                    }
                    // A scalar/legacy verdict never entered the shared authority above.
                    // With an enabled custom member it is refused, never raw-routed (D10).
                    if (!aggregate && this.hasEnabledCustomBuildReviewPolicy()) {
                      const reason =
                        'build_review custom-capability error: the FAIL verdict carries no settled aggregate for the shared adjudication authority';
                      await this.writeHaltMarker(reason + '\n', 'needs-human');
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      await this.emitLoopHalt(reason);
                      return;
                    }
                    const failureDetails = buildReviewFailureDetails(parsed);
                    let buildReviewBeforeConsumption: KickbackGateEntry | undefined;
                    let buildReviewKickbackCharged = false;
                    // The raw aggregate can outlive a concurrent operator acceptance.
                    // Every exit from this raw-FAIL block re-reads the effective
                    // verdict immediately before it exits, so no early snapshot can
                    // turn accepted risk into a rework route or a HALT.
                    const reenterBuildReviewIfEffectivePass = async (): Promise<boolean> => {
                      try {
                        const resolution = await (
                          this.buildReviewEffectiveResolver ?? resolveEffectiveBuildReviewVerdict
                        )(this.projectRoot, verdictRaw, {
                          emit: async (event) => {
                            await this.events.emit(event);
                          },
                          minConfidence: buildReviewConfidenceFloors(resolveBuildReviewConfig(this.config)),
                          minSeverity: buildReviewSeverityThresholds(resolveBuildReviewConfig(this.config)),
                          child: this.activeRegionChild,
                          adjudicationEnabled: this.buildReviewAdjudicationEnabled(),
                        });
                        if (!rawBuildReviewFailIsEffectivelyAccepted(resolution)) return false;
                      } catch {
                        // Resolver failures retain the legacy raw-aggregate exit.
                        return false;
                      }

                      this.log?.(
                        'build_review raw FAIL dropped: its effective verdict is PASS at exit time; ' +
                          'completing the clean-PASS tail.',
                      );
                      if (buildReviewKickbackCharged) {
                        await refundBuildReviewKickback(
                          this.projectRoot,
                          buildReviewBeforeConsumption,
                          this.activeRegionChild,
                        );
                      }
                      // This is a legacy/raw aggregate race, rather than a
                      // post-join settlement. Re-land the review so its next
                      // aggregate records the effective PASS; marking the
                      // adjudication latch here would skip that required fresh
                      // review attempt.
                      succeeded = true;
                      return true;
                    };
                    // Task 8 (build-review-grades-plan-vs-diff-against-a-stale-o):
                    // scope-FAIL disposition, BEFORE any rework routing decision
                    // below (and before the #569 no_task_progress remediation
                    // routing this same conductor uses elsewhere for build
                    // stalls — that routing never applies to build_review, but
                    // ordering here still matters relative to this block's own
                    // kickback-cap HALT further down). `runScopeFailDisposition`
                    // re-probes a fresh base (read-only — never mutates git
                    // history, Story 6) and returns one of:
                    //   - `kicked-to-build`: routes to build rework unchanged
                    //     (today's behavior) — falls through below.
                    //   - `invalidated`: the FAIL graded a stale view; discard
                    //     the verdict and re-run build_review against fresh
                    //     inputs instead of dispatching rework (bounded to once
                    //     per feature-session by the persisted regrade counter).
                    //   - `halt`: a SECOND stale-mirage detection this session —
                    //     never re-enters grading; HALT with the graded/fresh
                    //     base shas, flagged paths, and regrade count consumed.
                    // Fully guarded: a classification failure (e.g. offline)
                    // must never block or alter today's kickback behavior.
                    let scopeFailDisposition: Disposition | undefined;
                    if (lastBuildReviewMergeBase) {
                      try {
                        scopeFailDisposition = await runScopeFailDisposition({
                          git: makeGitRunner(this.projectRoot),
                          root: this.projectRoot,
                          gradedBaseSha: lastBuildReviewMergeBase,
                          flaggedPaths: extractFlaggedPaths(failureDetails),
                          ...(this.activeRegionChild === undefined
                            ? {}
                            : {
                                childBase: {
                                  slug: state.feature_desc ?? this.featureSlug ?? this.featureDesc ?? '',
                                  child: this.activeRegionChild,
                                },
                              }),
                          regrade: async () => 'pass',
                        });
                      } catch {
                        // Never block/alter kickback routing over disposition
                        // classification failures — falls through to genuine
                        // routing below either way.
                      }
                    }

                    if (scopeFailDisposition?.kind === 'halt') {
                      if (await reenterBuildReviewIfEffectivePass()) break settledBuildReviewFailure;
                      const haltBody =
                        `build_review scope-FAIL disposition HALT: a second stale-mirage ` +
                        `detection this feature-session — never re-enters grading.\n` +
                        `gradedBaseSha: ${scopeFailDisposition.gradedBaseSha}\n` +
                        `freshBaseSha: ${scopeFailDisposition.freshBaseSha}\n` +
                        `flaggedPaths: ${scopeFailDisposition.flaggedPaths.join(', ')}\n` +
                        `regradeCount: ${scopeFailDisposition.regradeCount}\n`;
                      await this.writeHaltMarker(haltBody, 'needs-human');
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      const reason =
                        'build_review scope-FAIL disposition HALT: second stale-mirage ' +
                        'detection this feature-session';
                      const prUrl = await this.surfaceRemediationPr(reason);
                      await this.emitLoopHalt(reason, prUrl);
                      process.off('SIGINT', sigintHandler);
                      process.off('SIGTERM', sigterm);
                      return;
                    }

                    if (scopeFailDisposition?.kind === 'invalidated') {
                      if (await reenterBuildReviewIfEffectivePass()) break settledBuildReviewFailure;
                      await removeBuildReviewVerdict(this.projectRoot, this.activeRegionChild).catch(() => {
                        /* best-effort removal */
                      });
                      const regradeCount = await readRegradeCount(this.projectRoot).catch(() => 0);
                      await emitTracked({
                        type: 'build_review_stale_mirage_regrade',
                        mergeBase: lastBuildReviewMergeBase ?? '',
                        regradeCount,
                      });
                      await this.saveConductorStepStatus(state, step.name, 'failed');
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      i = i - 1; // for-loop i++ re-lands on build_review
                      continue;
                    }

                    // D2: a build_review FAIL that re-enters right after a prior
                    // kickback-to-build cycle made zero net progress on an
                    // unchanged verdict escalates to HALT on this cycle instead
                    // of spending another kickback toward the cap.
                    const escalation = await checkKickbackToBuildEscalation('build_review');
                    if (escalation.halt) {
                      if (await reenterBuildReviewIfEffectivePass()) break settledBuildReviewFailure;
                      const reason = `build_review kickback-to-build no-op: ${escalation.reason}`;
                      await this.writeHaltMarker(reason + '\n', 'needs-human');
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      const prUrl = await this.surfaceRemediationPr(reason);
                      await this.emitLoopHalt(reason, prUrl);
                      process.off('SIGINT', sigintHandler);
                      process.off('SIGTERM', sigterm);
                      return;
                    }
                    const evidence =
                      failureDetails.length > 0 ? failureDetails.join('\n') : 'grader returned FAIL without reasons';
                    const kickback = await consumeKickbackBudget('build_review', evidence);
                    buildReviewBeforeConsumption = kickback.before;
                    buildReviewKickbackCharged = true;
                    const count = kickback.entry.count;
                    const routedRepairCreditApplied =
                      cumulativeKickbackBoundEnabled && kickback.cumulativeExhausted
                        ? await consumeCurrentRoutedRepairCredit()
                        : false;
                    if (cumulativeKickbackBoundEnabled && kickback.cumulativeExhausted && !routedRepairCreditApplied) {
                      if (await reenterBuildReviewIfEffectivePass()) break settledBuildReviewFailure;
                      const reason = this.withActiveChild(
                        `build_review cumulative kickback cap exceeded:\n` +
                          renderKickbackBudgetView(
                            kickback.entry,
                            'build_review',
                            MAX_CUMULATIVE_KICKBACKS_BUILD_REVIEW,
                          ),
                      );
                      const capEntry = await recordKickbackCapEvidence(
                        this.projectRoot,
                        'build_review',
                        {
                          consumed: kickback.entry.cumulative,
                          limit: kickback.entry.effectiveLimit ?? MAX_CUMULATIVE_KICKBACKS_BUILD_REVIEW,
                          latestReason: kickback.entry.lastReason,
                        },
                        this.activeRegionChild,
                      );
                      const markerResult = await this.writeHaltMarker(
                        `${reason}\nKickback halt generation: ${capEntry.capEvidence!.haltGeneration}\n`,
                        'needs-human',
                      );
                      if (markerResult.status === 'failed') {
                        this.log?.(`halt marker write failed: ${markerResult.path} — ${markerResult.reason}`);
                      }
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      const prUrl = await this.surfaceRemediationPr(reason);
                      await this.emitLoopHalt(reason, prUrl);
                      process.off('SIGINT', sigintHandler);
                      process.off('SIGTERM', sigterm);
                      return;
                    }
                    if (!kickback.exhausted || routedRepairCreditApplied) {
                      const pointerLines = await this.buildReviewPointerLines(verdictRaw);
                      const pointerContext = pointerLines.length > 0 ? `\n${pointerLines.join('\n')}` : '';

                      // Test-quality FAILs are local diff defects and re-enter BUILD.
                      // Kickback counting semantics are deliberately unchanged.
                      const reworkTarget: StepName = 'build';
                      const reworkHint =
                        `build_review FAILED with these reasons:\n${evidence}\nFix the ` +
                        `flagged issue(s) in build, then COMMIT — build_review re-runs after ` +
                        `this build.` +
                        pointerContext;
                      const reworkEvidence = evidence;

                      if (await reenterBuildReviewIfEffectivePass()) break settledBuildReviewFailure;

                      await emitTracked({
                        type: 'kickback',
                        from: 'build_review',
                        to: reworkTarget,
                        evidence: reworkEvidence,
                        count,
                        cumulativeCount: kickback.entry.cumulative,
                      });
                      pendingRetryHints.set(reworkTarget, reworkHint);

                      // Task 7: Merged-PR guard on build_review kickback (TS-1).
                      // Before committing the rewind, check if the recorded PR has been
                      // merged out-of-band. If so, stop the run as a synthetic verified
                      // ship and return successfully.
                      if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
                        return;
                      }
                      await captureKickbackToBuildContext('build_review');
                      const navigationIndex = await this.navigateStateBack(state, reworkTarget, steps);
                      // markDownstreamStale only restages `done` steps; build_review
                      // is `failed` here, so restage it (and manual_test) explicitly
                      // for the tail.
                      await this.commitStateChanges(
                        state,
                        'restage BUILD review after kickback',
                        filterRestageChanges(state, { build_review: 'stale', manual_test: 'stale' }),
                      );
                      i = navigationIndex - 1; // for-loop i++ lands on the rework target
                      continue;
                    }
                    const reason =
                      `build_review FAIL unresolved after ${count} build kickback(s) ` +
                      `(cap ${MAX_KICKBACKS_PER_GATE}): ${kickback.entry.lastReason || 'no reasons recorded'}`;
                    if (await reenterBuildReviewIfEffectivePass()) break settledBuildReviewFailure;
                    await this.writeHaltMarker(reason + '\n', 'needs-human');
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    return;
                  }
                }

                // Task 8: Stall remediation with error handling for degraded exits.
                // When a build stall is detected (stallQuestion is set), attempt to dispatch
                // /remediate to get the answer. Wrap in try/catch to handle dispatch throws,
                // and check outcome.kind for malformed JSON / stale file / dropped dispositions.
                // Budget is checked before dispatch to implement fail-safe immediate HALT for
                // exhausted budget (Task 8 E). Any error or degraded outcome writes HALT with
                // the question (TR-5), never a generic retries-exhausted message.
                if (this.daemon && step.name === 'build' && stallQuestion !== null) {
                  // Budget check: if we've already exhausted the remediation budget on prior
                  // stalls in this run, skip dispatch and go straight to fail-safe HALT.
                  if (remediationRounds >= MAX_KICKBACKS_PER_GATE) {
                    const detail = `Remediation budget exhausted (${remediationRounds} stalls attempted, cap ${MAX_KICKBACKS_PER_GATE})`;
                    await writeStallHalt(this.projectRoot, stallQuestion, detail, this.events);
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(stallQuestion + '\n\n' + detail);
                    await this.emitLoopHalt(stallQuestion + '\n\n' + detail, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }

                  // Attempt remediation dispatch with error handling
                  try {
                    const outcome = await this.planRemediation(
                      state,
                      steps,
                      'Build stall detected. Agent needs input to proceed. A question is at ' +
                        '.pipeline/halt-user-input-required. Plan remediation per the /remediate ' +
                        'skill; the engine validates and persists its typed result.',
                      {
                        source: 'build-stall',
                        evidence: [{ gate: 'build', evidenceFile: '.pipeline/halt-user-input-required' }],
                      },
                    );

                    if (outcome.kind === 'route') {
                      remediationRounds++;
                      await emitTracked({
                        type: 'kickback',
                        from: 'build',
                        to: outcome.target,
                        evidence: outcome.evidence,
                        count: remediationRounds,
                      });
                      pendingRetryHints.set(outcome.target, outcome.hint);

                      // Task 7: Merged-PR guard on stall remediation kickback (TS-1).
                      if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
                        return;
                      }

                      const nav = navigateBack(state, outcome.target, steps);
                      state = nav.state;
                      this.haltState = state;
                      (state as Record<string, unknown>).build = 'stale';
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      i = nav.index - 1; // for-loop i++ lands on the target step
                      continue;
                    }

                    if (outcome.kind === 'halt') {
                      const reason = stallQuestion + '\n\n' + outcome.detail;
                      await writeStallHalt(
                        this.projectRoot,
                        stallQuestion,
                        outcome.detail,
                        this.events,
                        outcome.haltClass,
                      );
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      const prUrl = await this.surfaceRemediationPr(reason);
                      await this.emitLoopHalt(reason, prUrl);
                      process.off('SIGINT', sigintHandler);
                      process.off('SIGTERM', sigterm);
                      return;
                    }

                    // A bounded typed-planner round is exhausted. The original
                    // stall question remains the first line; retain the planner's
                    // final mechanical fault in the HALT detail.
                    const detail = `Remediation planner fault: ${outcome.reason}`;
                    await writeStallHalt(this.projectRoot, stallQuestion, detail, this.events);
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(stallQuestion + '\n\n' + detail);
                    await this.emitLoopHalt(stallQuestion + '\n\n' + detail, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  } catch (err) {
                    // Remediation dispatch threw an error — fail-safe HALT with the question
                    const detail = `Remediation dispatch failed: ${err instanceof Error ? err.message : String(err)}`;
                    await writeStallHalt(this.projectRoot, stallQuestion, detail, this.events);
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(stallQuestion + '\n\n' + detail);
                    await this.emitLoopHalt(stallQuestion + '\n\n' + detail, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                }

                if (this.daemon && step.name === 'prd_audit') {
                  // D2: prd_audit re-failing right after a prior kickback-to-build
                  // cycle that made zero net progress on an unchanged verdict
                  // escalates to HALT here instead of spending another remediation
                  // round or self-heal toward the caps below.
                  const prdAuditEscalation = await checkKickbackToBuildEscalation('prd_audit');
                  if (prdAuditEscalation.halt) {
                    const reason = `prd_audit kickback-to-build no-op: ${prdAuditEscalation.reason}`;
                    await this.writeHaltMarker(reason + '\n', 'needs-human');
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                  // Agentic remediation (preferred): dispatch /remediate to plan how
                  // to close the blocking gaps, then route deterministically from its
                  // structured plan. HALT is reserved for architectural-clarity /
                  // product-scope gaps; everything else routes to the right step.
                  // Mixed gaps fix the autonomous ones first — the human gaps
                  // re-surface on the next audit and HALT then. Falls back to the
                  // deterministic classifyPrdAuditGaps routing when no usable plan is
                  // produced or the remediation budget is exhausted.
                  let remediationPlannerFault: string | undefined;
                  if (remediationRounds < prdAuditRemediationLapCap()) {
                    const outcome = await this.planRemediation(
                      state,
                      steps,
                      'A blocking prd-audit is at .pipeline/prd-audit.md (an as-built ' +
                        `review may be at ${AS_BUILT_VERDICT_PATH}). Plan ` +
                        'remediation per the /remediate skill; the engine validates and persists its typed result.',
                      {
                        source: 'prd-audit',
                        evidence: [{ gate: 'prd_audit', evidenceFile: '.pipeline/prd-audit.md' }],
                      },
                    );
                    if (outcome.kind === 'route') {
                      remediationRounds++;
                      await emitTracked({
                        type: 'kickback',
                        from: 'prd_audit',
                        to: outcome.target,
                        evidence: outcome.evidence,
                        count: remediationRounds,
                      });
                      pendingRetryHints.set(outcome.target, outcome.hint);

                      // Task 7: Merged-PR guard on generic remediation kickback (TS-1).
                      // Before committing the rewind, check if the recorded PR has been
                      // merged out-of-band. If so, stop the run as a synthetic verified
                      // ship and return successfully.
                      if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
                        return;
                      }
                      if (outcome.target === 'build') {
                        await captureKickbackToBuildContext('prd_audit');
                      }
                      const nav = navigateBack(state, outcome.target, steps);
                      state = nav.state;
                      this.haltState = state;
                      (state as Record<string, unknown>).prd_audit = 'stale';
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      i = nav.index - 1; // for-loop i++ lands on the target step
                      continue;
                    }
                    if (outcome.kind === 'halt') {
                      const reason = 'prd-audit halted: needs human DECIDE — ' + outcome.detail;
                      await this.writeHaltMarker(reason + '\n', outcome.haltClass ?? 'needs-human');
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      const prUrl = await this.surfaceRemediationPr(reason);
                      await this.emitLoopHalt(reason, prUrl);
                      process.off('SIGINT', sigintHandler);
                      process.off('SIGTERM', sigterm);
                      return;
                    }
                    // No usable remediation plan → fall through to the fallback below.
                    remediationPlannerFault = outcome.reason;
                  }

                  // Fallback (no /remediate plan, or remediation budget exhausted):
                  // the deterministic classifyPrdAuditGaps routing.
                  const cls = await classifyPrdAuditGaps(
                    this.projectRoot,
                    state.session_started_at,
                    lastPrdAuditRunId,
                    this.config,
                    state.feature_desc,
                    makeGitRunner(this.projectRoot),
                  );
                  if (cls.kind === 'impl-only' && prdAuditSelfHeals < prdAuditRemediationLapCap()) {
                    prdAuditSelfHeals++;
                    await emitTracked({
                      type: 'kickback',
                      from: 'prd_audit',
                      to: 'build',
                      evidence: cls.summary,
                      count: prdAuditSelfHeals,
                    });
                    // Hand the BUILD agent the gap it must close. Without this the
                    // re-dispatched BUILD got no context, saw a complete task list,
                    // and changed nothing — so the re-audit failed the same FRs and
                    // the loop burned the self-heal budget to no effect.
                    pendingRetryHints.set(
                      'build',
                      `prd-audit BLOCKED on un-ALIGNED FRs: ${cls.summary}. The plan's ` +
                        `task list is already complete, but these functional requirements ` +
                        `are NOT satisfied in the shipped code. Read .pipeline/prd-audit.md ` +
                        `for the per-FR gap-class and file:line evidence, then make the code ` +
                        `changes needed to close each gap and commit them — do NOT rely on ` +
                        `the task list being done. The as-built code is re-audited after ` +
                        `this build; an unaddressed gap will re-block.` +
                        (remediationPlannerFault === undefined
                          ? ''
                          : `\n\nRemediation planner fault: ${remediationPlannerFault}`),
                    );

                    // Task 7: Merged-PR guard on prd_audit fallback kickback (TS-1).
                    // Before committing the rewind, check if the recorded PR has been
                    // merged out-of-band. If so, stop the run as a synthetic verified
                    // ship and return successfully.
                    if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
                      return;
                    }
                    await captureKickbackToBuildContext('prd_audit');
                    const nav = navigateBack(state, 'build', steps);
                    state = nav.state;
                    this.haltState = state;
                    // markDownstreamStale only restages `done` steps; prd_audit is
                    // `failed` here, so restage it explicitly to re-run on the tail.
                    (state as Record<string, unknown>).prd_audit = 'stale';
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    i = nav.index - 1; // for-loop i++ lands on build
                    continue;
                  }
                  const reason =
                    cls.kind === 'invalid-evidence'
                      ? `prd-audit halted: current typed output is unavailable — ${lastError ?? cls.summary}`
                      : cls.kind === 'impl-only'
                        ? `prd-audit impl-gap unresolved after ${prdAuditSelfHeals} build attempt(s) (cap ${prdAuditRemediationLapCap()}): ${cls.summary}`
                        : `prd-audit halted: product/plan gap needs human DECIDE — ${cls.summary}`;
                  // Both terminal branches now require an operator: product/plan
                  // gaps need DECIDE input, while an implementation gap reaches
                  // this writer only after autonomous self-healing is exhausted.
                  const terminalReason =
                    remediationPlannerFault === undefined
                      ? reason
                      : `${reason}\n\nRemediation planner fault: ${remediationPlannerFault}`;
                  await this.writeHaltMarker(terminalReason + '\n', 'needs-human');
                  const prUrl = await this.surfaceRemediationPr(terminalReason);
                  await this.emitLoopHalt(terminalReason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }

                // Publication-defect fast path. A finish-gate refusal classified
                // `missing: 'presentation'` is not a gap anyone needs to reason
                // about: every evidence condition already passed and the gate has
                // named the exact wrong thing about the recorded PR. Re-dispatch
                // the publication work directly.
                //
                // This MUST come before the /remediate hook below. The planner's
                // disposition vocabulary routes to build | acceptance_specs |
                // architecture_review | plan | publication | halt, and before
                // `publication` existed a placeholder PR body had to launder
                // through `build` — turning a 30-second `gh pr edit` into an
                // 18-task rebuild whose appended task then tripped the
                // protected-artifact self-amendment guard on the plan file.
                //
                // This LAYERS UNDER the FINISH publication coordinator's own
                // routing (`routeFinishPublicationDisposition`, above): that seam
                // owns dispositions the coordinator itself reports and never
                // reaches remediation. This one owns the other axis — the
                // completion gate re-reading the recorded PR AFTER a step reported
                // success and finding presentation the coordinator's
                // verify-after-write did not correct. Without a coordinator wired
                // in, it is the only guard on that axis.
                //
                // Bounded by PUBLICATION_REDISPATCH_BUDGET, which is exactly the
                // budget the gate's own durable one-shot record needs: the second
                // pass applies the deterministic body floor and converges. Once the
                // budget is spent, the defect deliberately falls through to the
                // generic HALT rather than the planner — a PR body is never
                // something BUILD can fix.
                if (step.name === 'finish' && finishPresentationDefect) {
                  if (publicationRedispatches < PUBLICATION_REDISPATCH_BUDGET) {
                    publicationRedispatches++;
                    await emitTracked({
                      type: 'kickback',
                      from: 'finish',
                      to: 'finish',
                      evidence: finishPresentationDefect,
                      count: publicationRedispatches,
                    });
                    pendingRetryHints.set(
                      'finish',
                      buildRetryHint(
                        'finish',
                        finishPresentationDefect,
                        'presentation',
                        join(this.projectRoot, '.pipeline'),
                      ),
                    );
                    // Re-enter finish itself. No navigateBack: nothing downstream
                    // of finish exists to invalidate, and the implementation work
                    // this defect sits on top of must stay untouched.
                    (state as Record<string, unknown>).finish = 'stale';
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    i--; // for-loop i++ lands back on finish
                    continue;
                  }
                  const reason =
                    `finish halted on a PR publication defect after ` +
                    `${publicationRedispatches} body-rewrite re-dispatch(es): ${finishPresentationDefect}`;
                  await this.writeHaltMarker(reason + '\n', 'needs-human');
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(reason);
                  await this.emitLoopHalt(reason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }

                if (step.name === 'architecture_review_as_built') {
                  const asBuiltOutcome = await readAsBuiltRoutingOutcome(this.projectRoot);
                  const asBuiltRemediationEnabled =
                    (
                      this.config as HarnessConfig & {
                        architecture_review_as_built?: { remediation?: { enabled?: boolean } };
                      }
                    ).architecture_review_as_built?.remediation?.enabled ?? true;
                  let remediableNoPlanReason: string | undefined;
                  if (this.daemon && asBuiltRemediationEnabled && asBuiltOutcome.kind === 'blocked-remediable') {
                    const escalation = await checkKickbackToBuildEscalation(step.name);
                    if (escalation.halt) {
                      // AB-R7 / APPROVED decision 4 — see the validation-group
                      // exit above; both terminals carry the same class and the
                      // same per-finding listing.
                      const reason =
                        `as-built architecture review kickback-to-build no-op: ${escalation.reason}` +
                        renderAsBuiltBlockedFindingDetail(asBuiltOutcome.findings);
                      // AB-R5 class / adr-2026-08-12 D1: this serial exit returns
                      // between step_started and step_completed, so the open
                      // execution needs its one terminal before the loop ends. The
                      // group twin above returns after parallel_completed and does
                      // not.
                      await this.closeOpenExecutions();
                      await this.writeHaltMarker(reason + '\n', KICKBACK_CAP_HALT_CLASS);
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      const prUrl = await this.surfaceRemediationPr(reason);
                      await this.emitLoopHalt(reason, prUrl);
                      process.off('SIGINT', sigintHandler);
                      process.off('SIGTERM', sigterm);
                      return;
                    }
                    const remediation = await this.planRemediation(
                      state,
                      steps,
                      'A blocking as-built architecture review is at ' +
                        `${AS_BUILT_VERDICT_PATH}. Plan remediation per the ` +
                        '/remediate skill; the engine validates and persists its typed result.',
                      {
                        source: 'architecture-review-as-built',
                        evidence: [
                          {
                            gate: 'architecture_review_as_built',
                            evidenceFile: AS_BUILT_VERDICT_PATH,
                          },
                        ],
                      },
                    );
                    if (remediation.kind === 'route') {
                      remediationRounds++;
                      await emitTracked({
                        type: 'kickback',
                        from: step.name,
                        to: remediation.target,
                        evidence: remediation.evidence,
                        count: remediationRounds,
                        ...(escalation.kickbackOutcome ? { kickback_outcome: escalation.kickbackOutcome } : {}),
                      });
                      pendingRetryHints.set(remediation.target, remediation.hint);
                      if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
                        return;
                      }
                      if (remediation.target === 'build') {
                        await captureKickbackToBuildContext(step.name);
                      }
                      const nav = navigateBack(state, remediation.target, steps);
                      state = nav.state;
                      this.haltState = state;
                      (state as Record<string, unknown>)[step.name] = 'stale';
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      i = nav.index - 1; // for-loop i++ lands on the remediation target
                      continue;
                    }
                    if (remediation.kind === 'halt') {
                      const reason = `as-built architecture review halted: needs human DECIDE — ${remediation.detail}`;
                      await this.closeOpenExecutions();
                      await this.writeHaltMarker(reason + '\n', remediation.haltClass ?? 'needs-human');
                      await this.persistPendingStateChanges(state, 'persist conductor transition');
                      const prUrl = await this.surfaceRemediationPr(reason);
                      await this.emitLoopHalt(reason, prUrl);
                      process.off('SIGINT', sigintHandler);
                      process.off('SIGTERM', sigterm);
                      return;
                    }
                    if (remediation.kind === 'none') {
                      remediableNoPlanReason = remediation.reason;
                    }
                  }
                  // The listing is part of the reason so the marker, the surfaced
                  // PR, and the loop_halt event all carry the same text — the
                  // group site composes its reason the same way.
                  const reason =
                    `as-built architecture review halted: ${lastError}` +
                    (asBuiltOutcome.kind === 'blocked-remediable' && remediableNoPlanReason
                      ? ` — remediation did not route: ${remediableNoPlanReason}`
                      : '') +
                    renderAsBuiltBlockedFindingDetail(asBuiltOutcome.findings);
                  const recordingFault =
                    asBuiltOutcome.kind === 'blocked-design'
                      ? await this.recordAsBuiltNeedsHumanFindings(
                          (asBuiltOutcome.findings ?? []).map((finding) => ({
                            findingId: finding.id,
                            attemptId: this.currentRunId ?? 'unknown-attempt',
                            class: finding.class,
                            reference: finding.reference,
                            summary: finding.summary,
                          })),
                          reason,
                        )
                      : undefined;
                  if (recordingFault !== undefined) {
                    await this.writeHaltMarker(recordingFault + '\n', 'needs-human');
                    await this.persistPendingStateChanges(state, 'persist conductor transition');
                    const prUrl = await this.surfaceRemediationPr(recordingFault);
                    await this.emitLoopHalt(recordingFault, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                  await this.writeHaltMarker(
                    reason + '\n',
                    asBuiltOutcome.kind === 'plan-gap-undelivered' ? 'plan-gap' : 'needs-human',
                  );
                  await this.persistPendingStateChanges(state, 'persist conductor transition');
                  const prUrl = await this.surfaceRemediationPr(reason);
                  await this.emitLoopHalt(reason, prUrl);
                  process.off('SIGINT', sigintHandler);
                  process.off('SIGTERM', sigterm);
                  return;
                }

                // Finish remediation (daemon only): give the same /remediate
                // planner that routes a blocking prd_audit a shot at a failed finish
                // verification before the generic HALT.
                // Retain an exhausted planner's final mechanical fault until that
                // same generic terminal writes the FINISH lifecycle outcome.  A
                // no-plan finish round deliberately keeps the established terminal
                // (rather than inventing a remediation-specific halt), but it must
                // not erase the diagnostic that explains why no route occurred.
                if (this.daemon && step.name === 'finish' && remediationRounds < MAX_KICKBACKS_PER_GATE) {
                  const finishGate = true;
                  // D2: this gate re-failing right after a prior kickback-to-build
                  // cycle that made zero net progress on an unchanged verdict
                  // escalates to HALT here instead of spending another
                  // remediation round toward MAX_KICKBACKS_PER_GATE.
                  const gateEscalation = await checkKickbackToBuildEscalation(step.name);
                  if (gateEscalation.halt) {
                    const reason =
                      `${finishGate ? 'finish' : 'as-built architecture review'} ` +
                      `kickback-to-build no-op: ${gateEscalation.reason}`;
                    await this.writeHaltMarker(reason + '\n', 'needs-human');
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                  const outcome = await this.planRemediation(
                    state,
                    steps,
                    finishGate
                      ? `The finish step's fresh verification failed: ${lastError}. ` +
                          'Failing-test evidence, when the finish skill recorded it, is at ' +
                          '.pipeline/test-failures.md. Plan remediation per the /remediate ' +
                          'skill; the engine validates and persists its typed result.'
                      : 'A blocking as-built architecture review is at ' +
                          `${AS_BUILT_VERDICT_PATH}. Plan remediation per ` +
                          'the /remediate skill; the engine validates and persists its typed result.',
                    finishGate
                      ? {
                          source: 'finish-verification',
                          evidence: [{ gate: 'finish', evidenceFile: '.pipeline/test-failures.md' }],
                        }
                      : {
                          source: 'as-built architecture review',
                          evidence: [
                            {
                              gate: 'architecture_review_as_built',
                              evidenceFile: AS_BUILT_VERDICT_PATH,
                            },
                          ],
                        },
                  );
                  if (outcome.kind === 'route') {
                    remediationRounds++;
                    await emitTracked({
                      type: 'kickback',
                      from: step.name,
                      to: outcome.target,
                      evidence: outcome.evidence,
                      count: remediationRounds,
                      // #647 D3: when checkKickbackToBuildEscalation classified the
                      // prior build cycle as productive (it did not halt for THAT
                      // reason), tag this re-kickback with the same discriminator.
                      ...(gateEscalation.kickbackOutcome ? { kickback_outcome: gateEscalation.kickbackOutcome } : {}),
                    });
                    pendingRetryHints.set(outcome.target, outcome.hint);

                    // Task 4: Merged-PR guard on finish-remediation kickback (TS-1).
                    // Before committing the rewind, check if the recorded PR has been
                    // merged out-of-band. If so, stop the run as a synthetic verified
                    // ship and return successfully.
                    if (await this.stopIfPrMerged(state, sigintHandler, sigterm)) {
                      return;
                    }

                    if (outcome.target === 'build') {
                      await captureKickbackToBuildContext(step.name);
                    }
                    const navigationIndex = await this.navigateStateBack(state, outcome.target, steps);
                    // markDownstreamStale only restages `done` steps; this gate is
                    // `failed` here, so restage it explicitly to re-run on the tail.
                    await this.commitStateChanges(state, `restage ${step.name} after remediation`, {
                      [step.name]: 'stale',
                    });
                    i = navigationIndex - 1; // for-loop i++ lands on the target step
                    continue;
                  }
                  if (outcome.kind === 'halt') {
                    const reason =
                      `${finishGate ? 'finish' : 'as-built architecture review'} halted: ` +
                      `needs human DECIDE — ${outcome.detail}`;
                    // #647 D3: the D1 no-op guard (planRemediation stamps
                    // kickbackOutcome='derived-already-complete' when the target
                    // was already evidence-complete) — emit a 'kickback' audit
                    // event carrying that discriminator so the audit trail
                    // distinguishes this from a productive kickback, even though
                    // no route/re-entry into build actually happens.
                    if (outcome.kickbackOutcome) {
                      await emitTracked({
                        type: 'kickback',
                        from: step.name,
                        to: 'build',
                        evidence: outcome.detail,
                        count: remediationRounds,
                        kickback_outcome: outcome.kickbackOutcome,
                      });
                    }
                    await this.writeHaltMarker(reason + '\n', outcome.haltClass ?? 'needs-human');
                    const prUrl = await this.surfaceRemediationPr(reason);
                    await this.emitLoopHalt(reason, prUrl);
                    process.off('SIGINT', sigintHandler);
                    process.off('SIGTERM', sigterm);
                    return;
                  }
                  // No usable remediation plan → preserve its final named fault
                  // on the existing generic FINISH terminal below.
                  finishRemediationPlannerFault = outcome.reason;
                }
              }

              // Unattended hard failure on a gating/structural step. Write a HALT
              // marker (not just return) so a supervising daemon classifies this as
              // `halted` — worktree kept, NOT marked processed, retryable after a
              // human looks — instead of "loop ended without DONE or HALT marker".
              // If a step already wrote a specific HALT reason (e.g. the pre-flight
              // credentials check), preserve it — never overwrite with the generic
              // "retries exhausted" message (adr-2026-07-04-auth-failure-park-and-poll).
              const existingHalt = await readFile(join(this.projectRoot, LOOP_HALT_MARKER), 'utf-8').catch(() => null);
              const uncommittedPaths = await uncommittedPathsOrNull(await this.completionCtx(state));
              const uncommittedPathsReason = uncommittedPaths
                ? `${uncommittedPaths.length} uncommitted paths: ${uncommittedPaths.slice(0, 3).join(', ')}${
                    uncommittedPaths.length > 3 ? ` (+${uncommittedPaths.length - 3} more)` : ''
                  }`
                : undefined;
              // D9: a BUILD whose last miss was the whole-feature simplify floor
              // halts naming that pass, as the dirty-tree floor names its paths.
              const featureSimplifyHaltReason =
                step.name === 'build' && lastError.includes(FEATURE_SIMPLIFY_REQUIRED_PREFIX) ? lastError : undefined;
              // D11: a BUILD whose last miss was its pre-check halts naming it.
              const buildPreCheckHaltReason =
                step.name === 'build' && lastError.includes(BUILD_PRE_CHECK_FAILED_PREFIX) ? lastError : undefined;
              // #569 Task 5: a no_task_progress build stall is a more specific
              // and actionable diagnosis than a generic unchanged-input note,
              // so it takes precedence over `unchangedInputNote` (but never
              // over an existing, more-specific HALT marker written by
              // auto-park/budget-exhaustion/remediation above).
              const reason =
                existingHalt && existingHalt.trim().length > 0
                  ? existingHalt.trim()
                  : lastVerdictHandshakeFailure
                    ? `step '${step.name}' exhausted retries without a fresh verdict: ` + lastVerdictHandshakeFailure
                    : unretryableInputFailure
                      ? `step '${unretryableInputFailure.failingStep}' cannot make progress: its inputs cannot change on a re-dispatch. ` +
                        `Re-run '${unretryableInputFailure.retryAfterStep}' before retrying '${unretryableInputFailure.failingStep}'.`
                      : uncommittedPathsReason
                        ? uncommittedPathsReason
                        : featureSimplifyHaltReason
                          ? featureSimplifyHaltReason
                          : buildPreCheckHaltReason
                            ? buildPreCheckHaltReason
                            : acceptanceRedHealFailureReason
                              ? acceptanceRedHealFailureReason
                              : lastBuildStallReason
                                ? lastBuildStallReason
                                : graderDispatchFailureReason
                                  ? `${graderDispatchFailureReason} (retries exhausted with backoff — this is an infrastructure failure, not a code-quality rejection; the build's completed work is intact)`
                                  : unchangedInputNote
                                    ? `step '${step.name}' failed in auto mode: ${unchangedInputNote}`
                                    : buildReviewSchemaFailureReason
                                      ? buildReviewSchemaFailureReason
                                      : `step '${step.name}' failed in auto mode (retries exhausted)`;
              const terminalReason =
                finishRemediationPlannerFault === undefined
                  ? reason
                  : `${reason}\n\nRemediation planner fault: ${finishRemediationPlannerFault}`;
              if (!existingHalt || existingHalt.trim().length === 0) {
                await this.writeHaltMarker(terminalReason + '\n', 'needs-human');
              }
              // A zero-work stall reaches this common terminal path after its
              // planner outcome falls through. The HALT now preserves the
              // question, so retire the region-scoped live inputs afterwards.
              // Best effort is intentional: a later BUILD boundary repeats
              // compatible cleanup without changing the terminal outcome.
              if (step.name === 'build' && lastBuildStallReason !== undefined) {
                await this.retireTerminalBuildStallInputs();
              }
              // The HALT marker is written before escalation. All state transitions
              // have already crossed the state-store boundary.
              // so the daemon can classify the outcome even if escalation throws (C1).
              // Escalate for all gating/structural steps (not just build): open a
              // needs-remediation draft PR so a human can see the failure without
              // hunting through daemon logs. surfaceRemediationPr is best-effort and
              // wraps escalation in try/catch — a throwing escalation must never
              // prevent the HALT path from returning cleanly (C1).
              const prUrl = await this.surfaceRemediationPr(`${terminalReason}\n${lastError}`);
              await this.emitLoopHalt(terminalReason, prUrl);
              process.off('SIGINT', sigintHandler);
              process.off('SIGTERM', sigterm);
              return;
            }

            if (this.onRecovery) {
              const gating = step.enforcement === 'gating';
              let action: RecoveryOption;
              // Keep polling the UI until it returns something other than `retry`
              // once retries are exhausted. Terminal-side prompt hosts should drop
              // `retry` from the menu when `retriesExhausted` is set; if a caller
              // ignores the context, this loop prevents an infinite retry storm.
              const retryKey = this.childScopedStepKey(step.name, this.activeRegionChild);
              let count = 0;
              while (true) {
                count = recoveryRetries.get(retryKey) ?? 0;
                const retriesExhausted = count >= MAX_RECOVERY_RETRIES;
                action = await this.onRecovery(step.name, gating, {
                  recoveryCount: count,
                  retriesExhausted,
                });
                if (action === 'retry' && retriesExhausted) continue;
                break;
              }
              if (action === 'retry') {
                recoveryRetries.set(retryKey, count + 1);
                i--;
                continue;
              }
              if (action === 'skip' && !gating) {
                await this.saveConductorStepStatus(state, step.name, 'skipped');
                continue;
              }
              if (action === 'back') {
                const navigable = getNavigableSteps(state, steps);
                const target = await this.onNavigate(navigable);
                if (target) {
                  const navigationIndex = await this.navigateStateBack(state, target, steps);
                  await emitTracked({ type: 'navigation_back', from: step.name, to: target });
                  i = navigationIndex - 1;
                  continue;
                }
              }
              if (action === 'interactive') {
                if (this.stepRunner.runInteractive) {
                  await this.stepRunner.runInteractive(step.name, {
                    reason: retryHint?.trim() || lastError,
                  });
                }
                i--;
                continue;
              }
            }

            process.off('SIGINT', sigintHandler);
            process.off('SIGTERM', sigterm);
            return;
          }
        }

        // Success path ------------------------------------------------------
        {
          // Artifact review gate. Runs for every step that declares artifact
          // globs (STEP_ARTIFACT_GLOBS[step].length > 0). Behavior is driven by
          // resolved.review:
          //   - auto:        silently record approvals; no prompt
          //   - manual:      always prompt the user
          //   - conditional: auto-approve unless the skill wrote
          //                  `.pipeline/review-required-<step>` (signalling it
          //                  found issues worth human attention)
          // Approved (path + sha256 match) files skip re-prompting across runs.
          if (stepDeclaresReviewableArtifacts(step.name, this.config) && this.mode !== 'auto') {
            const completionContext = await this.completionCtx(state);
            const artifactResolution =
              completionContext.artifactResolution ??
              (await buildArtifactResolutionContext(this.projectRoot, {
                planPath: completionContext.planPath,
                featureDesc: completionContext.featureDesc,
                git: completionContext.git,
              }));
            const { files: allFiles } = await resolveArtifactFiles(
              this.projectRoot,
              step.name,
              artifactResolution,
              extraArtifactGlobs(step.name, this.config),
            );
            if (allFiles.length > 0) {
              const unapproved = await filterUnapprovedArtifacts(
                allFiles,
                state.artifact_approvals ?? {},
                this.projectRoot,
              );
              if (unapproved.length > 0) {
                let reviewResult: ArtifactReviewResult = 'approved';
                let shouldPrompt = false;

                if (resolved.review === 'manual') {
                  shouldPrompt = true;
                } else if (resolved.review === 'conditional') {
                  if (step.name === 'architecture_review_as_built') {
                    shouldPrompt = await asBuiltReviewRequired(this.projectRoot);
                  } else {
                    const markerPath = join(this.projectRoot, '.pipeline', `review-required-${step.name}`);
                    try {
                      await accessFile(markerPath);
                      shouldPrompt = true;
                    } catch {
                      // No marker → auto-approve (skill reported no issues).
                    }
                  }
                }
                // review === 'auto' → shouldPrompt stays false.

                if (shouldPrompt) {
                  reviewResult = await this.onReviewArtifacts(step.name, unapproved);
                }

                if (reviewResult === 'rejected') {
                  i--; // Re-run the step; user rejected artifacts
                  continue;
                }

                // Approved — record hashes for the reviewed files.
                state.artifact_approvals = await recordApprovals(
                  state.artifact_approvals ?? {},
                  unapproved,
                  this.projectRoot,
                );
                await this.persistPendingStateChanges(state, 'persist conductor transition');

                // Clean up the conditional marker, if any, so next run starts fresh.
                if (resolved.review === 'conditional') {
                  const markerPath = join(this.projectRoot, '.pipeline', `review-required-${step.name}`);
                  await unlinkFile(markerPath).catch(() => {
                    /* marker absent — nothing to clean up */
                  });
                }
              }
            }
          }

          // Plan-step owner stamping (Slice B, Story 3, D4). After the artifact
          // gate passes (all `.docs/plans/*.md` artifacts validated), stamp the
          // `.docs/intake/<plan-stem>.md` owner marker so the operator identity
          // travels with the spec onto the merged default branch. Use the same
          // machine-scoped identity resolution as the `/composer` path.
          // Task 14: Also record the active plan path in engine state.
          if (step.name === 'plan') {
            const planFiles = await findArtifactFilesForStep(this.projectRoot, 'plan');
            // D4 keying: stamp ONLY the plan(s) authored in THIS run — files that
            // are new or modified relative to the pre-step snapshot. `.docs/plans/`
            // accumulates historical plans, so a glob-first pick would key the
            // marker to the wrong stem (new spec un-owned; unrelated spec's marker
            // rewritten with this operator's identity).
            const authoredPlans = await selectChangedArtifacts(planFiles, planSnapshot);
            if (authoredPlans.length > 0) {
              // Resolve machine-scoped owner identity (configured spec_owner or gh login).
              // Fail-closed: throw if unresolved (same error text as Story 2).
              const ownerConfig = await readMachineOwnerConfig();
              const ownerResolution = await resolveDaemonOwner(ownerConfig, this.gh, this.projectRoot);

              if (!ownerResolution.resolved) {
                throw new Error(
                  'Unresolved operator identity — cannot stamp owner marker. ' +
                    'Configure spec_owner in ~/.ai-conductor/config.yml, or run `gh auth login` ' +
                    'to authenticate with GitHub.',
                );
              }

              for (const planFile of authoredPlans) {
                // The daemon's backlog resolver keys markers by planStem(file).
                const stem = planStem(planFile);

                // Preserve any pre-existing Source-Ref from a prior engineer-path run
                // (Task 13a: an existing Source-Ref: line survives owner stamping).
                let sourceRef: string | undefined;
                const markerPath = join(this.projectRoot, '.docs', 'intake', `${stem}.md`);
                try {
                  const existingMarker = await readFile(markerPath, 'utf-8');
                  sourceRef = parseIntakeSourceRef(existingMarker) ?? undefined;
                } catch {
                  // Marker file doesn't exist yet — no pre-existing source-ref to preserve.
                  sourceRef = undefined;
                }

                await writeIntakeMarker(this.projectRoot, stem, sourceRef, ownerResolution.id);
              }

              // Task 14: Record the active plan path in engine state.
              // Use the first authored plan as the authoritative source for seeding.
              // This ensures seed uses the engine-recorded path instead of glob discovery.
              const activePlanPath = relative(this.projectRoot, authoredPlans[0]);
              await recordActivePlanPath(this.projectRoot, activePlanPath);
            }
          }

          // A documentation-only explore run delivers its work directly and
          // writes a verifiable terminal result. Verify it before persisting
          // explore as done: invalid delivery must remain a failed/in-progress
          // attempt rather than becoming skippable on a later resume.
          const documentationDelivery =
            step.name === 'explore'
              ? await findDocumentationDelivery({
                  projectRoot: this.projectRoot,
                  gh: this.gh,
                  notBeforeMs: state.session_started_at,
                })
              : null;

          // A clean build_review lap settles its durable remediation cases
          // before the PASS becomes terminal, so no repaired work order stays
          // BUILD-eligible for a later lap to replay.
          if (
            step.name === 'build_review' &&
            (await this.settleCleanBuildReviewSuccess(state, buildReviewAdjudicationSettlement)) === 'halted'
          ) {
            return;
          }

          if (step.name === 'build') {
            // A gap plan is single-use routing authority. Once its target BUILD
            // passes, retaining it would make a later retry read stale input.
            await removeTypedRemediationPlan(this.projectRoot, {}, this.activeRegionChild).catch(() => undefined);
          }

          // For complexity + worktree, 'done' (and tier / worktree fields) are
          // written atomically in their engine handlers. `rebase` is also
          // written atomically in runRebaseStep via recordRebaseStepCompletion
          // (#436) — gated on the rebase outcome, so a conflict_halt is never
          // stamped 'done' here. For all other steps, here.
          if (step.name !== 'complexity' && step.name !== 'worktree' && step.name !== 'rebase') {
            // Capture only successful owner output. Failed steps must not make
            // partial or empty prose authoritative for a later FINISH pass.
            try {
              await this.captureOwnedStepRegion(state, step.name);
            } catch (error) {
              const reason = error instanceof Error ? error.message : String(error);
              // A successful provider result cannot make an absent, empty, or
              // unreadable owner region optional.  Halt before marking the
              // step done (and therefore before FINISH can be selected).
              await this.writeHaltMarker(`${reason}\n`, 'needs-human');
              await this.persistPendingStateChanges(state, 'persist conductor transition');
              await this.emitLoopHalt(reason);
              process.off('SIGINT', sigintHandler);
              process.off('SIGTERM', sigterm);
              return;
            }
            await this.saveConductorStepStatus(state, step.name, 'done');
          }
          state[step.name] = 'done';
          lastSettledUnit = { kind: 'step', name: step.name };
          const tail = successOutput ? successOutput.split('\n').slice(-200) : undefined;
          let completedBuildTreeAfter: string | null | undefined;
          let completedBuildMadeProgress = false;
          if (step.name === 'build') {
            const [headAfter, treeAfter, resolvedAfter] = await Promise.all([
              currentCommitSha(this.projectRoot),
              currentTreeHash(this.projectRoot),
              countResolvedTasks(this.projectRoot, this.activeRegionChild),
            ]);
            const outcomeStore = await readBuildOutcome(this.projectRoot);
            completedBuildTreeAfter = treeAfter;
            completedBuildMadeProgress = resolvedAfter > resolvedTasksBefore;
            const gate = await pendingBuildKickbackGate();
            await this.recordBuildOutcome({
              terminalOutcome: 'done',
              deliveredCaseIds: deliveredBuildReviewCaseIds,
              note: tail,
              gate,
              rung: buildOutcomeRung(stepResult, lastBuildEscalation),
              treeBefore: treeHashBeforeBuild,
              treeAfter,
              resolvedBefore: resolvedTasksBefore,
              resolvedAfter,
              headBefore: headShaBeforeBuild,
              headAfter,
              outcomeStore,
            });
            if (reverifyDoneTestSuiteAfterBuild && treeHashBeforeBuild !== treeAfter) {
              await this.commitStateChanges(state, 'restage test_suite after repaired build', { test_suite: 'stale' });
            }
          }
          if (step.name === 'build') {
            const owner = this.transcriptOwner(step.name);
            await this.settleTranscriptAttempt(
              owner,
              this.currentTranscriptCaptureAttempt(owner),
              completedBuildMadeProgress ? 'succeeded-with-progress' : 'succeeded-without-progress',
            );
          }
          await emitTracked({
            type: 'step_completed',
            step: step.name,
            status: 'done',
            tail,
            tokenUsage: stepResult?.tokenUsage,
            model: stepResult?.model,
            ...(stepResult?.effort !== undefined && { effort: stepResult.effort }),
            ...(state.complexity_tier !== undefined && { tier: state.complexity_tier }),
            unmetered: stepResult?.tokenUsage ? undefined : true,
            preferredProvider: stepResult?.preferredProvider,
            actualProvider: stepResult?.actualProvider,
            ...(step.name === 'build' && {
              treeBefore: treeHashBeforeBuild,
              treeAfter: completedBuildTreeAfter,
            }),
            ...(stepResult?.observedIntervals ? { observedIntervals: stepResult.observedIntervals } : {}),
            ...(stepResult?.managedGhObservationCoverage
              ? { managedGhObservationCoverage: stepResult.managedGhObservationCoverage }
              : {}),
            executionContext: serialExecutionContext,
          });

          // Store PR URL from finish step output. Prefer state-file write
          // (skill-authored, survives recovery/interactive fixes), fall back to
          // scraping the first URL out of the runner's stdout so the common
          // path of `gh pr create` printing the URL just works.
          if (step.name === 'finish') {
            // Whole-feature usage, summed from the feature's own event log —
            // which already carries the `finish` step_completed emitted just
            // above, so the aggregate includes the step that triggered it.
            // Read-only and best-effort: a build must never fail because its
            // cost line could not be computed.
            try {
              const rollup: CostRollup = await computeCostRollup(this.projectRoot);
              await emitTracked({
                type: 'feature_usage_total',
                ...toFeatureUsageTotals(rollup),
                ...(state.complexity_tier !== undefined && { tier: state.complexity_tier }),
              });
            } catch {
              // No event log, or an unreadable one: the per-step provider
              // lines remain the record. Nothing else about the run changes.
            }

            const current = await readState(this.stateFilePath);
            if (current.ok && current.value.pr_url) {
              state.pr_url = current.value.pr_url;
            } else if (successOutput) {
              const scraped = extractPrUrl(successOutput);
              if (scraped) {
                await this.commitStateChanges(state, 'adopt finish pull request URL', {
                  pr_url: scraped,
                });
              }
            }
          }

          // A verified documentation delivery intentionally bypasses the
          // artifact, implementation, and test phases.
          if (documentationDelivery) {
            await this.commitStateChanges(state, 'adopt documentation delivery pull request URL', {
              pr_url: documentationDelivery.prUrl,
            });
            if (!(await this.completeRun(state, 'documentation delivery complete\n'))) {
              parkedForRouting = true;
              await this.stopParkedForRouting(
                {
                  kind: 'completion-refused',
                  reason: 'a routed round remains open',
                },
                state,
              );
            }
            process.off('SIGINT', sigintHandler);
            process.off('SIGTERM', sigterm);
            return;
          }

          // Checkpoint handling
          if (step.isCheckpoint && this.mode !== 'auto') {
            await emitTracked({ type: 'checkpoint_reached', step: step.name });
            const response = await this.onCheckpoint(step.name);
            if (response === 'quit') {
              process.off('SIGINT', sigintHandler);
              process.off('SIGTERM', sigterm);
              return;
            }
            if (response === 'back') {
              const navigable = getNavigableSteps(state, steps);
              const target = await this.onNavigate(navigable);
              if (target) {
                const navigationIndex = await this.navigateStateBack(state, target, steps);
                await emitTracked({ type: 'navigation_back', from: step.name, to: target });
                i = navigationIndex - 1; // for loop will i++
                continue;
              }
            }
            // 'continue' proceeds normally
          }

          // ── Gate-driven tail (Phase 3) ─────────────────────────────────
          // Once `build` engages the loop, the SELECTOR (not i++) chooses the
          // next step, and a step that re-opened an upstream gate (kickback)
          // routes the loop back to plan/stories. Upstream of build → null →
          // the for loop's normal linear i++ (front half untouched).
          // A non-leaf gets exactly one green BUILD region. Closing it creates
          // the next child (or advances the leaf), switches cleanly, and
          // deliberately re-enters at acceptance_specs instead of letting
          // selectNextGate reach a whole-feature consumer.
          if (
            step.name === 'build_review' &&
            activeChild !== undefined &&
            (activeChildRequiresClosure || (buildReviewAdjudicationSettlement.settled && !activeChild.isLeaf)) &&
            (buildReviewAdjudicationSettlement.settled ||
              CHILD_REGION_STEPS.every((regionStep) => {
                const status = getStepStatus(state, regionStep);
                return status === 'done' || status === 'skipped';
              }))
          ) {
            const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
            if (!slug) throw new Error('cannot advance child BUILD region without a feature slug');
            const routedExit = await this.continueRoutedHostExit(state, indexOf);
            if (routedExit === 'halt') return;
            if (routedExit !== undefined) {
              activeChild = routedExit.activeChild;
              i = routedExit.index - 1;
              continue;
            }
            const advanced = await this.advanceChildRegion(this.projectRoot, slug, activeChild, this.events);
            if (advanced.kind === 'refused') {
              await this.haltChildRegionRefusal(`child ${activeChild.child} region exit refused: ${advanced.reason}`);
              return;
            }
            const next = await this.resolveActiveChild(this.projectRoot, slug);
            // An ordinary child closure can reveal the routed overlay only
            // after its closure CAS. Consume that already-read cursor; a
            // second cursor read may advance a test or daemon observer past
            // the host whose durable exit still needs committing.
            const nextExecution = resolveExecutionChild(next, slug);
            if (nextExecution.source === 'routed-host' && nextExecution.target.child === activeChild.child) {
              const routedExitAfterClosure = await this.continueRoutedHostExit(state, indexOf, false, next);
              if (routedExitAfterClosure === 'halt') return;
              if (routedExitAfterClosure !== undefined) {
                activeChild = routedExitAfterClosure.activeChild;
                i = routedExitAfterClosure.index - 1;
                continue;
              }
            }
            if (next.kind !== 'active') {
              const reason =
                next.kind === 'no-child'
                  ? `cannot resolve next child after closing ${activeChild.child}: cursor returned no-child`
                  : await this.renderChildCursorRefusal(next);
              await this.haltChildRegionRefusal(reason);
              return;
            }
            activeChild = next;
            await this.activateChildRegionState(state, next.child, next.isLeaf);
            i = indexOf('acceptance_specs') - 1;
            continue;
          }

          let advance: number | null | 'halt' | 'parked';
          try {
            advance = await this.advanceTail(
              step,
              state,
              stuckGate,
              steps,
              indexOf,
              buildRoutedForward,
              buildReviewAdjudicationSettlement.settled,
            );
          } catch (transitionErr) {
            // Tag the escaped rejection with which step-transition it happened
            // during, preserving the original stack (never rethrow a bare
            // re-wrap that loses `instanceof Error` or drops `.stack` — the
            // outer catch below relies on both to build an actionable HALT
            // reason).
            if (transitionErr instanceof Error) {
              transitionErr.message = `step-transition (${step.name}): ${transitionErr.message}`;
            }
            throw transitionErr;
          }
          if (advance === 'halt') {
            process.off('SIGINT', sigintHandler);
            if (!this.daemon) {
              process.off('SIGTERM', sigterm);
            }
            return;
          }
          if (advance === 'parked') {
            // A process can stop after every region gate has settled but before
            // the build-review closure advances the routed host. On resume the
            // selector reports the region as parked; that is not a stall when
            // this round's own evidence says the host is green.
            const resumedExit = await this.continueRoutedHostExit(state, indexOf, true);
            if (resumedExit === 'halt') {
              process.off('SIGINT', sigintHandler);
              if (!this.daemon) process.off('SIGTERM', sigterm);
              return;
            }
            if (resumedExit !== undefined) {
              activeChild = resumedExit.activeChild;
              i = resumedExit.index - 1;
              continue;
            }
            parkedForRouting = true;
            await this.stopParkedForRouting(
              {
                kind: 'parked',
                reason: 'routed work is awaiting admission',
              },
              state,
            );
            return;
          }
          if (advance !== null) {
            i = advance - 1; // the for loop's i++ lands on the selector's choice
            continue;
          }
        }
      }

      // Clean up SIGINT handler and SIGTERM handler
      process.off('SIGINT', sigintHandler);
      process.off('SIGTERM', sigterm);

      // Terminal enforcement point for a deferred live-boundary violation: the
      // loop converged with no further dispatch to gate, so the last dispatch's
      // violation is enforced here instead. Without this the guard would be
      // silently dropped whenever the violated dispatch happened to be the last
      // one of the run.
      {
        const boundaryHalt = await this.consumePendingLiveBoundaryHalt();
        if (boundaryHalt) {
          const prUrl = await this.surfaceRemediationPr(boundaryHalt);
          await this.emitLoopHalt(boundaryHalt, prUrl);
          return;
        }
      }

      if (!parkedForRouting && !(await this.completeRun(state, 'gate-driven loop converged\n'))) {
        parkedForRouting = true;
        await this.stopParkedForRouting(
          {
            kind: 'completion-refused',
            reason: 'a routed round remains open',
          },
          state,
        );
      }
      if (!parkedForRouting && state.feature_desc && state.pr_url) {
        await refreshPostFinishShippedRecord({
          runGit: this.git,
          cwd: this.projectRoot,
          requestedSlug: state.feature_desc,
          pr: state.pr_url,
          log: this.log ?? console.warn,
          gh: this.gh,
          remoteMutation: this.postFinishRemoteMutation,
          events: this.events,
        });
      }
    } catch (err) {
      // Any unexpected throw inside the loop (e.g. a verdict-I/O failure in
      // the SHIP tail) must leave the feature recoverable, never silently
      // lost. State transitions are persisted at their mutation boundary; do
      // not re-serialize this stale in-memory snapshot while handling an error.
      // Write a HALT marker so a
      // supervising daemon classifies this as `halted` (worktree kept, parked,
      // retryable) instead of "loop ended without DONE or HALT marker" (error
      // + lost SHIP state). Mirrors the auto-mode hard-failure handler above.
      const reason = `conductor error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`;
      await this.restoreMissingStateFile(state).catch((restoreError: unknown) => {
        (this.log ?? console.warn)(
          `conductor could not restore missing state after error: ${
            restoreError instanceof Error ? restoreError.message : String(restoreError)
          }`,
        );
      });
      if (!(await this.markerExists(LOOP_HALT_MARKER))) {
        await this.writeHaltMarker(reason + '\n', 'needs-human');
      }
      const prUrl = await this.surfaceRemediationPr(reason);
      await this.emitLoopHalt(reason, prUrl);
    } finally {
      // Every catchable loop exit (including an unexpected throw or an
      // unmarked early HALT) drains the same execution owner used by signal
      // and live-boundary paths. Existing terminals win; only still-open
      // admitted scopes receive the truthful interruption terminal.
      await this.closeOpenExecutions();
      this.transcriptRetention.stop();
      this.safetyAttemptCache.clear();
      process.off('SIGINT', sigintHandler);
      process.off('SIGTERM', sigterm);
      if (!this.daemon) process.off('SIGHUP', sighupHandler);
      releaseSighupPersistence?.();

      // Terminal-marker guarantee (failure side). A handful of early `return`s
      // in the loop exit WITHOUT writing DONE or HALT — a blocked gate
      // (prerequisites unsatisfied) and a parallel-group gating failure. The
      // daemon, which classifies a run only by these markers, then reports a
      // bare `error` and strands the worktree ("loop ended without DONE or HALT
      // marker"). Rather than patch each return site (fragile — a future return
      // reintroduces the gap), enforce the invariant in one place: if a daemon
      // run reaches here with neither marker, write a diagnostic HALT so the
      // outcome is always classifiable (halted: worktree kept, parked,
      // retryable). The success path wrote DONE just above; every explicit HALT
      // path and the catch wrote HALT — so this only fires for the unmarked
      // early returns. Daemon-only: interactive runs legitimately exit markerless
      // (checkpoint quit, recovery REPL) and the daemon never reads their markers.
      if (
        this.daemon &&
        !parkedAtOperatorBoundary &&
        !preemptedAtBoundary &&
        !parkedForRouting &&
        !(await this.markerExists(DONE_MARKER)) &&
        !(await this.markerExists(LOOP_HALT_MARKER))
      ) {
        // Diagnostics assembly must never throw and strand the run without a
        // marker — a corrupted/inaccessible breadcrumb (or a future throw
        // inside resolveLastStep) must still produce a classifiable HALT, not
        // an unhandled exception that skips the marker write below.
        let reason: string;
        try {
          reason = `loop exited without a terminal verdict (last step: ${resolveLastStep(
            state,
            this._breadcrumb,
          )}) — no DONE/HALT marker was written; parking for inspection (last event: ${
            this._breadcrumb.lastEventType ?? 'none'
          }, exit index: ${this._breadcrumb.exitIndex ?? 'n/a'})`;
        } catch {
          reason = 'loop exited without a terminal verdict — diagnostics assembly failed; parking for inspection';
        }
        await this.writeHaltMarker(reason + '\n', 'needs-human');
        const prUrl = await this.surfaceRemediationPr(reason);
        await this.emitLoopHalt(reason, prUrl);
      }
    }
  }

  private async runTestSuiteStep(): Promise<StepRunResult> {
    this.retainedFullSuiteInspection = undefined;
    const pendingRecovery = await this.pendingBuildReviewProofRecovery();
    const verifyOptions = this.fullSuiteVerifyOptions({
      requireAggregate: this.testSuiteRequiresAggregate,
      ...(pendingRecovery === undefined
        ? {}
        : { recovery: this.buildReviewProofRecovery(pendingRecovery.reviewContext) }),
    });
    const inspection = await this.fullSuiteVerifier.inspect(verifyOptions);
    const verification = await this.fullSuiteVerifier.ensure(inspection, verifyOptions);
    if (pendingRecovery !== undefined) await this.settleBuildReviewProofRecovery(pendingRecovery.id);
    if (verification.status === 'FAILED') {
      if (verification.evidence?.entries !== undefined) {
        await this.events.emit({
          type: 'test_suite_verification',
          freshness: { status: 'STALE', reason: verification.reason },
          executionSummary: {
            plannedEntryCount: verification.evidence.plannedEntryCount!,
            attemptedEntryCount: verification.evidence.entries.length,
            entries: projectExecutionSummaryEntries(verification.evidence.entries),
          },
        });
      }
      if (inspection.status === 'STALE') {
        await this.events.emit({ type: 'test_suite_verification', freshness: inspection });
      }
      return {
        success: false,
        output: verification.message,
        fullSuiteVerification: verification,
      };
    }
    if (verification.status !== 'EXECUTED' && verification.status !== 'REUSED') {
      const unexpected = verification as unknown as Record<string, unknown>;
      const detail = typeof unexpected.message === 'string' ? unexpected.message : 'suite verifier returned no verdict';
      return {
        success: false,
        output: sanitizeFullSuiteDiagnosticOutput(detail),
        fullSuiteVerification: verification,
      };
    }
    if (inspection.status === 'STALE' || inspection.status === 'PRESERVED_WITHIN_BUDGET') {
      if (inspection.status === 'PRESERVED_WITHIN_BUDGET') {
        await this.recordFullSuitePreservation(inspection);
      }
      const budgetVerdict = testSuiteBudgetVerdict(inspection);
      await this.events.emit({
        type: 'test_suite_verification',
        freshness: inspection.status === 'PRESERVED_WITHIN_BUDGET' ? { status: 'CURRENT' } : inspection,
        mode: verification.evidence.mode ?? 'aggregate',
        ...(budgetVerdict === undefined ? {} : { budgetVerdict }),
        ...(verification.evidence.executionBasis === 'scoped-empty-selection-aggregate'
          ? { executionBasis: 'scoped-empty-selection-aggregate' as const }
          : {}),
      });
    }
    this.retainedFullSuiteInspection = {
      status: 'CURRENT',
      evidence: verification.evidence,
    };
    if (verification.status === 'REUSED') {
      await this.events.emit({
        type: 'build_member_evidence_reused',
        member: 'test_suite',
        decision: 'reuse',
        basis: 'fingerprint-match',
        mode: verification.evidence.mode ?? 'aggregate',
      });
    } else {
      if (verification.evidence.entries !== undefined) {
        await this.events.emit({
          type: 'test_suite_verification',
          freshness: { status: 'CURRENT' },
          executionSummary: {
            plannedEntryCount: verification.evidence.plannedEntryCount!,
            attemptedEntryCount: verification.evidence.entries.length,
            entries: projectExecutionSummaryEntries(verification.evidence.entries),
          },
        });
      }
      await this.events.emit({
        type: 'build_member_evidence_recomputed',
        member: 'test_suite',
        decision: 'recompute',
        basis:
          verification.freshness.reason === 'fingerprint_mismatch' ? 'fingerprint-mismatch' : 'fresh-evidence-required',
      });
    }
    this.testSuiteRequiresAggregate = false;
    return {
      success: true,
      output: `Full test suite ${verification.status}`,
      fullSuiteVerification: verification,
    };
  }

  private async recordFullSuitePreservation(
    inspection: Extract<FullSuiteInspectionResult, { status: 'PRESERVED_WITHIN_BUDGET' }>,
  ): Promise<void> {
    if (this.fullSuiteVerifier.recordPreservation === undefined) {
      throw new Error('Full-suite verifier does not expose the required preservation recording seam');
    }
    await this.fullSuiteVerifier.recordPreservation(inspection);
  }

  /**
   * build_review accepts only CURRENT proof, and a within-budget preservation
   * turns CURRENT only once recorded (adr-2026-08-28 D4). An entry that skipped
   * `test_suite` (resume, routed host, `--from`) acts on that judgement here, the
   * one boundary all of them cross. A failure leaves assembly's own proof check
   * to refuse; it is never treated as proof.
   */
  private async settlePreservedSuiteProof(state: ConductState): Promise<void> {
    if (!this.verifyArtifacts || getStepStatus(state, 'test_suite') !== 'done') return;
    try {
      const inspection = await this.fullSuiteVerifier.inspect(this.fullSuiteVerifyOptions());
      if (inspection.status !== 'PRESERVED_WITHIN_BUDGET') return;
      await this.recordFullSuitePreservation(inspection);
      const budgetVerdict = testSuiteBudgetVerdict(inspection);
      await this.events.emit({
        type: 'test_suite_verification',
        freshness: { status: 'CURRENT' },
        mode: inspection.evidence.mode ?? 'aggregate',
        ...(budgetVerdict === undefined ? {} : { budgetVerdict }),
      });
    } catch {
      // Assembly re-inspects and fails closed with the typed proof error.
    }
  }

  private manualTestExhaustionReason(count: number, evidence: string): string {
    const rows = evidence.split('\n').filter(Boolean);
    return (
      `manual-test FAIL unresolved after ${count} build ` +
      `kickback(s) (cap ${MAX_KICKBACKS_PER_GATE}): ${rows[0] ?? 'no failure detail'}` +
      (rows.length > 1 ? ` (+${rows.length - 1} more FAIL row(s))` : '')
    );
  }

  /**
   * Adapt the conductor's injected PR-operation Git seam to routing helpers,
   * which require a complete result even when the underlying command fails.
   */
  private tasklessRoutingGit(): RebaseGitRunner {
    return async (args) => {
      try {
        const result = await this.git(args, { cwd: this.projectRoot });
        const observed = result as { stdout: string; stderr?: string; exitCode?: number };
        return {
          exitCode: observed.exitCode ?? 0,
          stdout: observed.stdout,
          stderr: observed.stderr ?? '',
        };
      } catch (error) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: error instanceof Error ? error.message : String(error),
        };
      }
    };
  }

  /** Creates and admits one taskless round after its receipt-specific charge is durable. */
  private async admitRoutedTasklessKickback(
    state: ConductState,
    input: {
      readonly findingId: (host: ChildId) => string;
      readonly reason: string;
      readonly retryHint?: string;
      readonly preflightReceipt?: (input: {
        readonly slug: string;
        readonly routing: ReceiptRoutingScope;
      }) => Promise<
        | { readonly kind: 'available' }
        | { readonly kind: 'exhausted'; readonly reason: string }
        | { readonly kind: 'halted'; readonly reason: string }
      >;
      readonly mutateReceipt: (input: {
        readonly slug: string;
        readonly roundId: RoundId;
        readonly routing: ReceiptRoutingScope;
      }) => Promise<
        | { readonly kind: 'charged' }
        | { readonly kind: 'exhausted'; readonly reason: string }
        | { readonly kind: 'halted'; readonly reason: string }
      >;
    },
  ): Promise<
    | { readonly kind: 'admitted' }
    | { readonly kind: 'exhausted'; readonly reason: string }
    | { readonly kind: 'halted'; readonly reason: string; readonly haltClass?: 'mechanical' | 'needs-human' }
  > {
    const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
    // The flat path remains authoritative when routing does not apply.  Its
    // caller still emits and navigates through the legacy kickback flow.
    if (!slug) return { kind: 'admitted' };

    // A configured one-slice feature has no child boundary to route across.
    // Keep its established self-heal path entirely flat, including avoiding
    // a route-ref probe merely to discover there is nowhere to send it.
    if (this.config.stacked_prs?.max_slices === 1) return { kind: 'admitted' };

    const cursor = await this.resolveActiveChild(this.projectRoot, slug);
    if (!routingEligible(cursor, this.config)) return { kind: 'admitted' };
    if (!(await hasDurableChildState(this.projectRoot, slug))) return { kind: 'admitted' };

    const execution = resolveExecutionChild(cursor, slug);
    if (execution.source !== 'cursor' && execution.source !== 'routed-host') return { kind: 'admitted' };

    if (input.preflightReceipt !== undefined) {
      const preflight = await input.preflightReceipt({ slug, routing: { cursor, config: this.config } });
      if (preflight.kind !== 'available') return preflight;
    }

    if (await publishedStackRefusal(this.projectRoot, slug)) {
      await this.events.emit(emitRestackRefused({ reason: 'published-stack' }));
      return { kind: 'halted', reason: 'routing admission refused: published-stack' };
    }
    const roundId = await nextRoundId(this.projectRoot, slug);
    if (typeof roundId !== 'string')
      return { kind: 'halted', reason: `routing round allocation failed: ${roundId.kind}` };

    const topology = await loadSliceTopology(this.projectRoot, slug);
    const declaredPositions = topology.kind === 'sliced' ? (topology.positions as ChildId[]) : [];
    if (declaredPositions.length === 0) {
      return { kind: 'halted', reason: 'taskless routing cannot resolve the sealed plan slice topology' };
    }
    const changedPaths = await changedPathsByPosition({
      slug,
      positions: declaredPositions,
      leafTip: leafBranchFor(slug),
      baseRef: this.baseBranch ?? 'main',
      git: this.tasklessRoutingGit(),
    });
    if ('kind' in changedPaths) {
      return { kind: 'halted', reason: `taskless routing manifest failed: ${changedPaths.detail}` };
    }
    const judged = await runResidueRoutingCall({
      items: [
        {
          itemId: input.findingId(execution.target.child),
          rationale: input.reason,
          ...(input.retryHint === undefined ? {} : { evidence: input.retryHint }),
          changedPaths,
        },
      ],
      declaredPositions,
      judge:
        this.stepRunner.dispatchResidueRoutingJudgement === undefined
          ? undefined
          : (prompt) => this.stepRunner.dispatchResidueRoutingJudgement!(prompt),
    });
    if (judged.kind === 'halt') {
      return { kind: 'halted', reason: `taskless routing judgement failed for ${judged.itemId}: ${judged.detail}` };
    }
    const answer = judged.answers[0]!;
    const ownership = resolveResidueOwner(answer);
    const paths = await resolveCitedPaths(answer.implicatedPaths ?? [], leafBranchFor(slug), this.tasklessRoutingGit());
    if ('kind' in paths) {
      return { kind: 'halted', reason: `taskless routing implicated-path resolution failed: ${paths.detail}` };
    }
    const placement =
      paths.inputs.length === 0
        ? { host: declaredPositions.at(-1)!, reason: 'prerequisite-paths' as const }
        : await selectHost({
            owner: ownership.owner as ChildId,
            inputs: paths.inputs,
            positions: declaredPositions,
            leafTip: leafBranchFor(slug),
            git: this.tasklessRoutingGit(),
          });
    if ('kind' in placement) {
      return { kind: 'halted', reason: `taskless routing host selection failed: ${placement.detail}` };
    }
    const host = placement.host;
    const reason = placement.reason === 'prerequisite-paths' ? placement.reason : ownership.reason;
    let sealedAuthored: number | undefined;
    try {
      sealedAuthored = await routedSealedAuthored(this.projectRoot, slug, { cursor, config: this.config });
    } catch (error) {
      return {
        kind: 'halted',
        reason: `routing round ${roundId} sealed authored denominator is unreadable: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (sealedAuthored === undefined) {
      let planText: string;
      try {
        const planPath = await resolveFeaturePlanPath(this.projectRoot, slug);
        if (planPath === undefined) {
          return {
            kind: 'halted',
            reason: `routing round ${roundId} has no authored plan from which to seal its authored denominator`,
          };
        }
        planText = await readFile(planPath, 'utf8');
      } catch (error) {
        return {
          kind: 'halted',
          reason: `routing round ${roundId} authored plan is unreadable for sealed denominator: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      sealedAuthored = countAuthoredTaskHeadings(planText);
    }
    const created = await createRouteRecord(this.projectRoot, slug, {
      roundId,
      kind: 'audit',
      items: [
        {
          findingId: input.findingId(host),
          kind: 'audit',
          owner: ownership.owner as ChildId,
          host,
          reason,
          fallback: [],
        },
      ],
      allocation: {
        [host]: {
          remTaskIds: [],
          blockBodies: [],
          ...(input.retryHint === undefined ? {} : { retryHint: input.retryHint }),
        },
      },
      sealedAuthored,
    });
    if (created.kind !== 'created')
      return { kind: 'halted', reason: `routing round ${roundId} record creation failed: ${created.kind}` };

    let receiptMutation: Awaited<ReturnType<typeof input.mutateReceipt>>;
    try {
      receiptMutation = await input.mutateReceipt({ slug, roundId, routing: { cursor, config: this.config } });
    } catch (error) {
      return {
        kind: 'halted',
        reason: `routing round ${roundId} receipt mutation failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    switch (receiptMutation.kind) {
      case 'charged':
        break;
      case 'exhausted':
        return receiptMutation;
      case 'halted':
        return {
          kind: 'halted',
          reason: `routing round ${roundId} receipt mutation failed: ${receiptMutation.reason}`,
        };
      default:
        return assertNever(receiptMutation);
    }

    let stored: Awaited<ReturnType<typeof readRouteRecord>>;
    try {
      stored = await readRouteRecord(this.projectRoot, slug, roundId);
    } catch (error) {
      return {
        kind: 'halted',
        reason: `routing round ${roundId} record reread failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (stored.kind !== 'record')
      return { kind: 'halted', reason: `routing round ${roundId} record reread failed: ${stored.kind}` };

    let admitted: Awaited<ReturnType<typeof admitRound>>;
    try {
      admitted = await admitRound(this.projectRoot, slug, stored.record, host, {
        persist: async (event) => {
          await this.events.emitOrThrow(event);
          return 'persisted';
        },
      });
    } catch (error) {
      return {
        kind: 'halted',
        reason: `routing round ${roundId} admission failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (admitted.kind === 'admitted') return { kind: 'admitted' };
    const admissionReason = `routing round ${roundId} admission failed: ${admitted.detail}`;
    if (!admitted.fence) return { kind: 'halted', reason: admissionReason };
    const stall = await this.recordRoutingFenceHalt(slug, admissionReason);
    return { kind: 'halted', reason: stall.detail, haltClass: stall.haltClass };
  }

  /** Records the taskless routed receipt for a manual-test kickback. */
  private async admitRoutedManualTestKickback(
    state: ConductState,
    evidence: string,
  ): ReturnType<Conductor['admitRoutedTasklessKickback']> {
    return this.admitRoutedTasklessKickback(state, {
      findingId: () => 'manual-test-fail',
      reason: 'manual-test',
      retryHint: evidence,
      preflightReceipt: async ({ slug, routing }) => {
        const capacity = await tasklessAdmissionCapacity({
          projectRoot: this.projectRoot,
          slug,
          gate: 'manual_test',
          routing,
        });
        return capacity.kind === 'available'
          ? capacity
          : capacity.kind === 'exhausted'
            ? { kind: 'exhausted', reason: this.manualTestExhaustionReason(capacity.count, evidence) }
            : capacity;
      },
      mutateReceipt: async ({ slug, roundId, routing }) => {
        const charged = await chargeTasklessAtAdmission({
          projectRoot: this.projectRoot,
          slug,
          roundId,
          gate: 'manual_test',
          routing,
        });
        return charged.kind === 'charged'
          ? { kind: 'charged' }
          : charged.kind === 'exhausted'
            ? { kind: 'exhausted', reason: this.manualTestExhaustionReason(charged.count, evidence) }
            : { kind: 'halted', reason: charged.reason };
      },
    });
  }

  /** Records the taskless routed receipt for a post-region custom-step kickback. */
  private async admitRoutedCustomStepKickback(
    state: ConductState,
    target: StepName,
    count: number,
  ): ReturnType<Conductor['admitRoutedTasklessKickback']> {
    // `target` is the originating gate id.  Even a built-in target must retain
    // its echo; only its later ledger/navigate handling differs.

    return this.admitRoutedTasklessKickback(state, {
      findingId: () => `custom-${target}`,
      reason: 'custom-step',
      mutateReceipt: async ({ slug, roundId }) => {
        const stored = await readRouteRecord(this.projectRoot, slug, roundId);
        if (stored.kind !== 'record') return { kind: 'halted', reason: `record is ${stored.kind}` };
        const receipt = {
          ...emptyUnsettledReceipt(),
          ...stored.record.receipt,
          echo: { ...stored.record.receipt.echo, [target]: count },
        };
        const wrote = await writeRouteRecord(this.projectRoot, stored, { ...stored.record, receipt });
        return wrote.kind === 'updated'
          ? { kind: 'charged' }
          : { kind: 'halted', reason: `echo.${target} write refused: ${wrote.kind}` };
      },
    });
  }

  /**
   * Shared kickback-verdict scan. Walks every persisted verdict looking for a
   * gate that the given step re-opened (verdict is {satisfied:false,
   * kickback.from === stepName}). Increments the durable kickback ledger
   * counter, emits the `kickback` event, and — when `navigate` is true —
   * re-opens the target gate via navigateBack (cascade-staling its
   * downstream). HALTs (writes the marker + surfaces a remediation PR) if a
   * gate has been re-opened past MAX_KICKBACKS_PER_GATE.
   *
   * `navigate: false` is for front-half callers: they observe/record the
   * kickback (count + event) without mutating state, since the front half
   * stays linear and the tail will re-process the same verdict later.
   */
  private async scanKickbackVerdicts(
    stepName: StepName,
    state: ConductState,
    verdicts: Partial<Record<StepName, GateObjectiveVerdict>>,
    steps: StepDefinition[],
    { navigate }: { navigate: boolean },
  ): Promise<'halt' | 'kicked' | null> {
    let result: 'halt' | 'kicked' | null = null;
    for (const [target, v] of Object.entries(verdicts) as Array<[StepName, GateObjectiveVerdict]>) {
      if (v && v.satisfied === false && v.kickback?.from === stepName) {
        // Only BUILD-region targets own child-local task progress, budget, and
        // telemetry. A feature-wide target can be re-opened while a child is
        // active, but it must remain in the flat feature ledger and state.
        const kickbackChild = isRegionStep(target) ? this.activeRegionChild : undefined;
        const [treeHash, resolvedCount] = await Promise.all([
          currentTreeHash(this.projectRoot),
          countResolvedTasks(this.projectRoot, kickbackChild),
        ]);
        const kickback = await bumpKickbackGateInLedger(
          this.projectRoot,
          target,
          {
            treeHash,
            resolvedCount,
            reason: v.kickback?.evidence ?? '',
          },
          kickbackChild,
        );
        const count = kickback.entry.count;
        // A custom-step taskless receipt observes the same durable ordering as
        // manual-test admission: counter, event, cap, then any route write.
        const routedFromCustomStep = !ALL_STEPS.some((definition) => definition.name === stepName);
        if (routedFromCustomStep)
          await this.events.emit(
            this.stampGateTier({
              type: 'kickback',
              from: stepName,
              to: target,
              evidence: v.kickback?.evidence,
              count,
              ...(kickbackChild === undefined ? {} : { child: kickbackChild }),
            }),
          );
        if (kickback.exhausted) {
          if (!routedFromCustomStep)
            await this.events.emit(
              this.stampGateTier({
                type: 'kickback',
                from: stepName,
                to: target,
                evidence: v.kickback?.evidence,
                count,
                ...(kickbackChild === undefined ? {} : { child: kickbackChild }),
              }),
            );
          const pingPongReason =
            `kickback ping-pong: ${target} re-opened ${count + 1} times ` +
            `(cap ${MAX_KICKBACKS_PER_GATE}): ${kickback.entry.lastReason || 'no reasons recorded'}`;
          const reason = kickbackChild === undefined ? pingPongReason : this.withActiveChild(pingPongReason);
          await this.writeHaltMarker(reason + '\n', 'needs-human');
          const prUrl = await this.surfaceRemediationPr(reason);
          await this.emitLoopHalt(reason, prUrl);
          return 'halt';
        }
        // The originating custom step owns the taskless identity even when it
        // re-opens a built-in gate such as build.  Ledger charging remains on
        // the re-opened target above.
        if (routedFromCustomStep) {
          const routedAdmission = await this.admitRoutedCustomStepKickback(state, stepName, count);
          switch (routedAdmission.kind) {
            case 'admitted':
              break;
            case 'exhausted':
            case 'halted': {
              const reason = routedAdmission.reason;
              await this.writeHaltMarker(
                reason + '\n',
                (routedAdmission.kind === 'halted' ? routedAdmission.haltClass : undefined) ?? 'needs-human',
              );
              const prUrl = await this.surfaceRemediationPr(reason);
              await this.emitLoopHalt(reason, prUrl);
              return 'halt';
            }
            default:
              return assertNever(routedAdmission);
          }
        }
        if (!routedFromCustomStep)
          await this.events.emit(
            this.stampGateTier({
              type: 'kickback',
              from: stepName,
              to: target,
              evidence: v.kickback?.evidence,
              count,
              ...(kickbackChild === undefined ? {} : { child: kickbackChild }),
            }),
          );
        const hasContract = hasCompletionContract(target, this.config);
        const disposition = await this.resolveDecideEntryDisposition({
          target,
          steps,
          daemon: this.daemon,
          tier: state.complexity_tier,
          hasContract,
          artifactPresent: false,
          satisfied: false,
          grant: null,
          sourceGate: stepName,
          evidence: v.kickback?.evidence,
        });
        if (disposition.kind === 'halt') {
          const reason = renderDecideEntryHalt(disposition.halt);
          await this.writeHaltMarker(reason + '\n', 'needs-human');
          const prUrl = await this.surfaceRemediationPr(reason);
          await this.emitLoopHalt(reason, prUrl);
          return 'halt';
        }
        if (navigate) {
          await this.navigateStateBack(state, target, steps);
        }
        result = 'kicked';
      }
    }
    return result;
  }

  /**
   * Gate-driven tail advance (Phase 3). Called after a step succeeds to decide
   * the next index:
   *   - Front half (before `build`): returns null → caller does linear i++.
   *   - Tail (`build`…`finish`): recompute the step's objective verdict, route
   *     any kickback (a step that re-opened an upstream gate) back via
   *     navigateBack + downstream-stale cascade, then ask the selector for the
   *     next unsatisfied gate. Returns ALL_STEPS.length when the loop is done.
   *   - 'halt': a gate exceeded the kickback cap; caller writes state and stops.
   */
  private async advanceTail(
    step: StepDefinition,
    state: ConductState,
    stuckGate: Map<StepName, number>,
    steps: StepDefinition[],
    indexOf: (name: StepName) => number,
    buildRoutedForward = false,
    buildReviewAdjudicationSettled = false,
  ): Promise<number | null | 'halt' | 'parked'> {
    // The gate-driven tail engages only when completion is verified against
    // artifacts (verifyArtifacts=true) — the single satisfaction authority
    // (adr-2026-07-11-verdict-aware-resume-entry, Decision item 5). The daemon
    // production path always sets verifyArtifacts: true (daemon-cli.ts).
    if (!this.verifyArtifacts) return null;

    const topo = deriveGateTopology(steps);

    // The `rebase` step is engine-native: its gate verdict (and any FR-5
    // downstream kickbacks) were already written authoritatively by
    // runRebaseStep from git state, not from a file artifact. Recomputing it
    // here via the artifact predicate would wrongly mark a conflicted/HALTed
    // rebase as satisfied, so we skip the recompute for it. A conflict_halt
    // outcome stops the loop.
    if (step.name === 'rebase') {
      if (this.lastRebaseSealError) {
        await this.emitLoopHalt(this.lastRebaseSealError);
        return 'halt';
      }
      if (this.lastRebaseOutcome?.kind === 'conflict_halt' || this.lastRebaseOutcome?.kind === 'flatten_refused') {
        const reason = `rebase conflict — parked for human resolution: ${this.lastRebaseOutcome.reason}`;
        // writeHalt already wrote .pipeline/HALT in runRebaseStep.
        await this.emitLoopHalt(reason);
        return 'halt';
      }
      if ((await this.reconcileStaleRebaseVerdict(state)) === 'halt') return 'halt';
      // A durable completed replay already applied its explicitly named state
      // mutation through applyRebaseTransition. Older/recovery rebase verdicts
      // have no such operation, so consume the rebase-origin kickbacks
      // runRebaseStep already persisted. Only the gates those verdicts name are
      // reopened, by direct state mutation: no decision is recomputed here and
      // no positional downstream sweep runs (which would stale preserved reviews).
      const appliedRebase = await readVerdict(this.projectRoot, 'rebase');
      if (this.lastRebaseOutcome?.kind === 'changed' && appliedRebase?.rebaseOperation?.status !== 'applied') {
        const verdicts = await readAllVerdicts(this.projectRoot);
        const reopened: Record<string, StepStatus> = {};
        for (const target of [
          'build',
          'test_suite',
          'build_review',
          'manual_test',
          'prd_audit',
          'architecture_review_as_built',
        ] as StepName[]) {
          const verdict = verdicts[target];
          if (!verdict || verdict.satisfied || verdict.kickback?.from !== 'rebase') continue;

          let convergenceCredit: { gate: 'build_review' } | undefined;
          // Only a base refresh (or an N=1 rebase, which has no cause) earns a
          // refund; a feature repair's invalidation is the repair's own cost.
          if (target === 'build_review' && verdict.kickback.cause !== 'feature-repair') {
            const credited = await updateKickbackLedger(
              this.projectRoot,
              (ledger) => {
                const entry = ledger.gates.build_review;
                if (!entry) return { result: false };
                return {
                  ledger: {
                    ...ledger,
                    gates: { ...ledger.gates, build_review: creditKickbackGateLaps(entry) },
                  },
                  result: true,
                };
              },
              'build_review',
              this.activeRegionChild,
            );
            if (credited) convergenceCredit = { gate: target };
          }
          await this.events.emit(
            this.stampGateTier(
              this.withActiveRegionChild({
                type: 'kickback',
                from: 'rebase',
                to: target,
                evidence: verdict.kickback.evidence,
                count: 1,
                ...(convergenceCredit === undefined ? {} : { convergenceCredit }),
              }),
            ),
          );
          if (getStepStatus(state, target) !== 'skipped') reopened[target] = 'pending';
        }
        await this.commitStateChanges(state, 'reopen persisted rebase kickbacks', reopened);
      }
    } else if (topo.verdictSteps.has(step.name)) {
      // Record the objective verdict for any gate we just ran — including in the
      // front half, so a re-run plan/stories refreshes its verdict on disk.
      // The ordinary post-dispatch completion check already verified finish's
      // strict shipment evidence. Persist that successful verdict directly so
      // the tail does not repeat an external PR-head read before convergence.
      const verdict: GateObjectiveVerdict =
        step.name === 'build' && buildRoutedForward
          ? {
              satisfied: true,
              reason: state.build_routed_reason ?? 'build routed after commit movement',
              checkedAt: Date.now(),
            }
          : step.name === 'build_review' && buildReviewAdjudicationSettled
            ? {
                satisfied: true,
                reason: 'build_review FAIL settled by post-join adjudication',
                checkedAt: Date.now(),
              }
            : step.name === 'finish'
              ? { satisfied: true, checkedAt: Date.now() }
              : await computeAndWriteVerdict(this.projectRoot, step.name, await this.completionCtx(state), {
                  retainReplayPreservation: false,
                });
      if (
        step.name === 'finish' ||
        (step.name === 'build' && buildRoutedForward) ||
        (step.name === 'build_review' && buildReviewAdjudicationSettled)
      ) {
        await writeVerdict(
          this.projectRoot,
          step.name,
          verdict,
          step.name === 'build' || step.name === 'build_review' ? this.activeRegionChild : undefined,
          {
            routedRound:
              step.name === 'build' || step.name === 'build_review'
                ? await this.routedRoundForActiveChild(state)
                : undefined,
          },
        );
      }
      await this.events.emit(
        this.stampGateTier(
          this.withActiveRegionChild({
            type: 'gate_verdict',
            step: step.name,
            satisfied: verdict.satisfied,
            reason: verdict.reason,
          }),
        ),
      );
      if (verdict.satisfied) {
        stuckGate.delete(this.childScopedStepKey(step.name, this.activeRegionChild));
      }

      // DECIDE gates sit before the selector-driven BUILD tail.  Their
      // objective verdict still has to govern completion: leaving a completed
      // DECIDE step marked done after its post-dispatch verdict is false lets
      // the linear loop advance past an unsatisfied gate and report success.
      if (step.name === 'architecture_review' && !verdict.satisfied && indexOf(step.name) < topo.firstLoopIndex) {
        const reason = verdict.reason ?? `${step.name} gate is unsatisfied`;
        await this.commitStateChanges(state, `reopen unsatisfied ${step.name} gate`, {
          [step.name]: 'pending',
        });
        await this.writeHaltMarker(`${reason}\n`, 'needs-human');
        await this.emitLoopHalt(reason);
        return 'halt';
      }

      // Task 15: Post-green spot-audit dispatch for semantic attribution verification.
      // Only dispatch after build gate is satisfied and sampling is enabled.
      if (step.name === 'build' && verdict.satisfied) {
        const auditSamplePct = resolveAttributionAuditSamplePct(this.config);
        if (auditSamplePct > 0 && this.taskEvidence) {
          const planCtx = await this.completionCtx(state);
          const planPath = planCtx.planPath;

          if (planPath) {
            const gateVerdictPath = join(this.projectRoot, '.pipeline', 'gates', 'build.json');
            const ledgerPath = join(this.projectRoot, '.daemon', 'attribution-accuracy.jsonl');

            // Fire-and-forget dispatch: start audit without blocking build progression.
            // Errors during dispatch are caught and logged but never propagated.
            // Create an emitter adapter that forwards attribution_divergence events
            const emitterAdapter = {
              emit: (_type: 'attribution_divergence', event: { feature: string; taskId: string }): void => {
                void this.events.emit({
                  type: 'attribution_divergence',
                  feature: event.feature,
                  taskId: event.taskId,
                });
              },
            };

            void runSpotAudit({
              evidence: this.taskEvidence,
              featureSlug: state.feature_desc || 'unknown',
              auditSamplePct,
              projectDir: this.projectRoot,
              featureWorktreePath: this.projectRoot,
              gateVerdictPath,
              ledgerPath,
              emitter: emitterAdapter,
              dispatch: async (inputs): Promise<import('./attribution-lane.js').VerifierDispatchResult> => {
                try {
                  return await this.dispatchSpotAuditVerifier({
                    residueIds: inputs.residueIds,
                    planPath,
                  });
                } catch (err) {
                  // Dispatch error: return neutral result (audit is observational only)
                  return {
                    success: false,
                    output: String(err),
                  };
                }
              },
            }).catch((err) => {
              // Audit dispatch error is non-blocking. Log for observability.
              console.debug('[attribution-audit] spot-audit dispatch failed (non-blocking):', err);
            });
          }
        }
      }
    }

    if (indexOf(step.name) < topo.firstLoopIndex) {
      // Front-half amendment kickback: a step before the first loop gate
      // (e.g. conflict_check) can still write a kickback-shaped verdict onto
      // an upstream gate (e.g. architecture_review). Surface that detection
      // via the same shared scan the tail uses, but without navigating —
      // the front half stays linear (i++) and statuses are left untouched;
      // the tail will re-process the same verdict later when it reaches the
      // gate-driven region.
      const frontVerdicts = await readAllVerdicts(this.projectRoot);
      const frontKickback = await this.scanKickbackVerdicts(step.name, state, frontVerdicts, steps, {
        navigate: false,
      });
      if (frontKickback === 'halt') return 'halt';
      return null; // front half stays linear (before the first loop gate)
    }

    // Mark tier/mode-skipped steps in the looped region as 'skipped' so the
    // selector skips them AND downstream prerequisite gates (checkGate) pass —
    // the selector-driven tail can jump over a step without the linear body
    // ever marking it.
    const stateBeforeSkips = { ...state } as Record<string, unknown>;
    const skippedChanges: Record<string, StepStatus> = {};
    const tier = state.complexity_tier ?? 'L';
    const scheduling = await this.resolvePlanContentScheduling(state, tier);
    // Resolve the track once (state-seeded, or the committed marker in the
    // interactive flow). Track skips apply only to steps declaring
    // `skippableForTracks` (today only `prd`).
    const track = await this.resolveTrack(state);
    // Opt-in judgement gate (jstoup111/ai-conductor#324): resolved once here
    // (read-once, `owner_gate_cutover` semantics) so a config value flipped
    // mid-run doesn't produce inconsistent skip decisions across the pass.
    const buildReviewEnabled = resolveBuildReviewConfig(this.config).enabled;
    // Steps are in topological order, so an upstream step's `skipped` mark is
    // already in `state` before a step that depends on it via skipWhenSkipped
    // is evaluated in this same pass (e.g. architecture_review → as_built).
    for (const s of steps) {
      if (
        getStepStatus(state, s.name) === 'pending' &&
        (scheduling.skippedSteps.includes(s.name) ||
          (s.skippableForTracks ?? []).includes(track) ||
          shouldSkipForBootstrapMode(s.name, state.bootstrap_mode) ||
          shouldSkipForUpstreamSkip(s, state) ||
          (s.name === 'build_review' && !buildReviewEnabled))
      ) {
        (state as Record<string, unknown>)[s.name] = 'skipped';
        skippedChanges[s.name] = 'skipped';
        // Same honesty rule as the linear body's skips: a verdict-bearing gate
        // the selector jumps over must still leave a verdict behind, or it ends
        // the run resolved with nothing on disk to read.
        if (s.loopGate === true || s.kickbackTarget === true) {
          await recordSkipVerdict(
            this.projectRoot,
            s.name,
            s.name === 'build_review' && !buildReviewEnabled
              ? 'build_review disabled in config'
              : 'selector skip (tier / track / bootstrap mode / upstream skip)',
          );
        }
        if (s.name === 'build_review' && !buildReviewEnabled) {
          await this.events.emit({ type: 'config_skip', step: s.name });
        }
      }
    }
    if (Object.keys(skippedChanges).length > 0) {
      const mutations = Object.entries(skippedChanges).map(([field, next]) => ({
        field: field as keyof ConductState & string,
        expected: stateBeforeSkips[field],
        intent: 'record selector tail skips',
        next,
      })) as StateMutation<ConductState>[];
      await this.applyStateBatch({ name: 'record selector tail skips', mutations });
    }

    const verdicts = await this.readGateVerdictOverlay();

    // Kickback: a step re-opened an upstream gate (verdict is
    // {satisfied:false, kickback.from === this step}). Re-open that gate
    // (pending) + cascade-stale its downstream so they re-run; HALT if a gate
    // has been re-opened past the cap.
    // A changed rebase has already consumed every rebase-origin invalidation
    // above, carrying the delta-derived preserved set into each navigation.
    // Scanning the same verdicts again would navigate them a second time with
    // the generic cascade and incorrectly stale preserved judged gates.
    // Every other rebase outcome writes no kickback, so any rebase-origin
    // marker still on disk was left by an earlier changed rebase and already
    // counted then; recounting it on each no-op pass trips the ping-pong cap
    // without a new rebase.
    const kickbackVerdict =
      step.name === 'rebase'
        ? null
        : await this.scanKickbackVerdicts(step.name, state, verdicts, steps, { navigate: true });
    if (kickbackVerdict === 'halt') return 'halt';

    let routedParking: import('./selector.js').RoutedParking | undefined;
    const parkingSlug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
    // Do not probe routing refs for flat/N=1 features.  The sealed leaf is a
    // local durable fact and is enough to reject that whole class before any
    // marker or queue read.
    if (parkingSlug) {
      const outstanding = await routedWorkOutstanding(this.projectRoot, parkingSlug, {
        routingEnabled: this.config.stacked_prs?.route_whole_feature_fixes === true,
        sealedLeaf: await resolveSealedLeaf(this.projectRoot),
      });
      switch (outstanding.kind) {
        case 'none':
          break;
        case 'child':
          routedParking = { kind: 'child', child: outstanding.child };
          break;
        case 'leaf-host':
          routedParking = { kind: 'leaf-host' };
          break;
        // A queue, unreadable routing data, or an open record with no marker
        // all need preflight reconciliation before a whole-feature gate runs.
        case 'queue':
        case 'open-round':
        case 'unreadable':
          routedParking = { kind: 'queue' };
          break;
        default:
          assertNever(outstanding);
      }
    }
    const decision = selectNextGate({
      steps,
      state,
      verdicts,
      regionStart: topo.regionStart,
      ...(routedParking === undefined ? {} : { routedParking }),
    });
    if (decision.kind === 'parked') {
      // Preflight owns queue admission.  Do not turn an outstanding route or
      // queue into convergence merely because no whole-feature gate is
      // selectable in this pass.
      return 'parked';
    }
    if (decision.kind === 'done') {
      await writeFile(join(this.projectRoot, DONE_MARKER), 'gate-driven loop converged\n', 'utf-8').catch(() => {
        /* best-effort marker */
      });
      await this.events.emit({ type: 'loop_converged' });
      return steps.length;
    }

    // The selector's verdict-based satisfaction predicate can disagree with
    // the state-based predicate that the selected step's entry gate uses.
    // Apply the same backward-only, bounded reconciliation as resume entry so
    // the tail never selects a step whose own gate immediately rejects an
    // earlier prerequisite.
    const selectedIndex = clampToRunnablePrerequisite(steps, state, indexOf(decision.step));
    const selectedStep = steps[selectedIndex];
    if (!selectedStep) return indexOf(decision.step);

    // Oscillation / stuck guard: cap how many times any single gate may be
    // selected before it satisfies. Catches a gate whose verdict never improves
    // and a build↔plan kickback oscillation.
    const selectedKey = this.childScopedStepKey(selectedStep.name, this.activeRegionChild);
    const sel = (stuckGate.get(selectedKey) ?? 0) + 1;
    stuckGate.set(selectedKey, sel);
    if (sel > MAX_GATE_SELECTIONS) {
      const reason = this.withActiveChild(
        `gate '${selectedStep.name}' selected ${sel} times without satisfying: ${decision.reason}`,
      );
      await this.writeHaltMarker(reason + '\n', 'needs-human');
      const prUrl = await this.surfaceRemediationPr(reason);
      await this.emitLoopHalt(reason, prUrl);
      return 'halt';
    }

    // The selector only returns UNSATISFIED gates; if such a gate is still
    // marked 'done' (its verdict went false via kickback/recompute), reset it to
    // 'pending' so the loop re-runs it instead of skipping it as already-resolved.
    if (getStepStatus(state, selectedStep.name) === 'done') {
      await this.commitStateChanges(state, `reopen ${selectedStep.name} selected gate`, {
        [selectedStep.name]: 'pending',
      });
    }
    return selectedIndex;
  }

  /**
   * Execute a config `parallel:` group via the shared GroupCore branch
   * executor (group-core.ts), re-pointing the DSL onto the same machinery
   * the SERIAL validation-group fan-out uses. Fixes the bug the ADR calls
   * out in the old `runParallelGroup`: each branch now dispatches its OWN
   * name/skill (`branch.name`), never the group's own name.
   *
   * Synthetic state keys of the form `<groupName>__<branchName>` are
   * written to conduct-state.json at JOIN — the single point on the loop's
   * thread of control that writes state, mirroring `runParallelGroup`'s
   * existing key format exactly (T16).
   *
   * Failure semantics (T18 / T19) are unchanged: advisory=false (default) →
   * a branch failure fails the whole group; advisory=true → the failure is
   * logged but the group still completes.
   *
   * Concurrency is capped by `validation_concurrency` (resolved once per
   * run via `resolveValidationConcurrency`), clamped to the branch count.
   */
  private async runParallelGroupViaCore(
    groupName: StepName,
    branches: ParallelBranch[],
    state: ConductState,
  ): Promise<{ name: string; attempt?: number } | undefined> {
    const branchNames = branches.map((b) => b.name);
    await this.emitExecutionEvent({ type: 'parallel_started', step: groupName, branches: branchNames });

    const members: GroupMember[] = branches.map((branch) => ({
      name: branch.name,
      skill: branch.skill ?? '',
      outcome: { kind: 'no-verdict', reason: 'not-run' },
    }));
    const memberExecutionContexts = new Map<string, ExecutionContext>();
    const memberAttemptResults = new Map<string, StepRunResult>();
    const memberAttemptBudgets = new Map<string, number>();
    const memberRetryCounts = new Map<string, number>();

    const outcomes: BranchOutcome[] = await runWithConcurrency(
      members.map((member) => async () => {
        if (this.shutdownRequested) return makeSkippedOutcome();
        const groupModelPolicy = this.modelPolicyForStep(groupName);
        const resolved = resolveStepConfig(
          // A DSL branch has its own dispatch identity, but is not itself a
          // lifecycle step. Its parent group supplies the registered phase
          // and policy; resolving the arbitrary branch name through the step
          // registry throws before the branch can be dispatched.
          groupName,
          phaseForStep(groupName),
          groupModelPolicy,
          this.config,
          { tier: state.complexity_tier },
        );
        memberAttemptBudgets.set(member.name, resolved.max_retries);
        // The concurrency runner invokes this thunk only after admission. The
        // configured subject stays outside the closed StepName registry while
        // the parent group supplies the registered policy/phase identity.
        const executionContext: ExecutionContext = {
          executionId: randomUUID(),
          subject: { kind: 'configured-member', parentGroup: groupName, member: member.name },
        };
        memberExecutionContexts.set(member.name, executionContext);
        return runGroupBranch(
          member,
          state,
          {
            stepRunner: this.stepRunner,
            providerAvailability: this.providerExecution?.providerAvailability,
            onProviderSuppressed: this.providerExecution?.onProviderSuppressed,
            executionContext,
            // A configured group's members must drain once admitted. Its retry
            // gate still observes the composed park+yield predicate: a yield
            // declines only a redispatch, then surfaces at the owning join.
            operatorParkBoundary: this.daemon && this.featureSlug !== undefined ? this.operatorParkBoundary : undefined,
            lifecycleObserver: {
              onAdmitted: async (_observation) => {
                await this.emitExecutionEvent({
                  type: 'step_started',
                  step: groupName,
                  index: Math.max(
                    0,
                    ALL_STEPS.findIndex(({ name }) => name === groupName),
                  ),
                  executionContext,
                });
              },
              onAttempt: async (observation) => {
                if (observation.result !== undefined) {
                  memberAttemptResults.set(observation.member, observation.result);
                }
              },
              onRetry: async (observation) => {
                memberRetryCounts.set(observation.member, (memberRetryCounts.get(observation.member) ?? 0) + 1);
                const failedAttempt = memberAttemptResults.get(observation.member);
                await this.emitExecutionEvent({
                  type: 'step_retry',
                  step: groupName,
                  attempt: observation.attempt,
                  maxAttempts: memberAttemptBudgets.get(observation.member) ?? observation.attempt,
                  reason: 'configured group member retry',
                  ...(failedAttempt?.model !== undefined ? { model: failedAttempt.model } : {}),
                  ...(failedAttempt?.effort !== undefined ? { effort: failedAttempt.effort } : {}),
                  ...(failedAttempt?.actualProvider !== undefined
                    ? { actualProvider: failedAttempt.actualProvider, provider: failedAttempt.actualProvider }
                    : {}),
                  ...(failedAttempt?.preferredProvider !== undefined
                    ? { preferredProvider: failedAttempt.preferredProvider }
                    : {}),
                  ...(state.complexity_tier !== undefined ? { tier: state.complexity_tier } : {}),
                  ...(failedAttempt?.exitFacts !== undefined ? { providerExit: failedAttempt.exitFacts } : {}),
                  executionContext,
                });
              },
              onSettled: async (observation) => {
                await this.emitExecutionEvent({
                  type: 'group_member_step',
                  member: observation.member,
                  skill: observation.skill,
                  phase: 'result',
                  outcome: classifyOutcome(observation.outcome),
                  ...(observation.executionContext === undefined
                    ? {}
                    : { executionContext: observation.executionContext }),
                });
              },
            },
          },
          resolved.max_retries,
        );
      }),
      Math.max(1, Math.min(this.validationConcurrency, branches.length)),
    );

    let groupFailed = false;
    const parkedMemberIndex = outcomes.findIndex((outcome) => outcome?.kind === 'parked');
    const parkedMember = parkedMemberIndex === -1 ? undefined : members[parkedMemberIndex];

    // JOIN: single-writer — the core, on the loop's thread of control,
    // commits the synthetic keys and group status as one invariant once every
    // branch has resolved.
    const changes: Record<string, unknown> = {};
    for (let i = 0; i < branches.length; i += 1) {
      const branch = branches[i]!;
      const outcome = outcomes[i];
      const syntheticKey = `${groupName}__${branch.name}`;
      const success = outcome?.kind === 'verdict' && outcome.verdict === 'pass';

      if (success) {
        changes[syntheticKey] = 'done';
        continue;
      }

      // Parked members still reach the shared failure-event classifier. It
      // deliberately emits no event for them, while preserving their
      // resumable synthetic state and leaving group failure to genuine errors.
      const parked = outcome?.kind === 'parked';
      changes[syntheticKey] = parked ? 'in_progress' : 'failed';
      const failure = buildParallelFailureEvents(groupName, [
        {
          name: branch.name,
          skill: branch.skill ?? '',
          outcome: outcome ?? makeNoVerdictOutcome('not-run'),
        },
      ])[0];
      if (failure) {
        await this.emitExecutionEvent({
          ...failure,
          ...(branch.advisory ? { terminal: false } : {}),
        });
      }
      if (!parked && !branch.advisory) {
        groupFailed = true;
      }
    }

    changes[groupName] = parkedMember && !groupFailed ? 'in_progress' : groupFailed ? 'failed' : 'done';
    await this.commitStateChanges(state, `join ${groupName} parallel group`, changes);

    // Group policy owns its synthetic keys and parent outcome, while every
    // admitted member closes its own lifecycle at the boundary frozen by its
    // group-core result event. A configured name is carried only in context.
    for (let i = 0; i < branches.length; i += 1) {
      const branch = branches[i]!;
      const outcome = outcomes[i];
      const executionContext = memberExecutionContexts.get(branch.name);
      if (executionContext === undefined || outcome === undefined) continue;
      const result = memberAttemptResults.get(branch.name);
      if (outcome.kind === 'verdict' && outcome.verdict === 'pass') {
        await this.emitExecutionEvent({
          type: 'step_completed',
          step: groupName,
          status: 'done',
          ...(result?.model !== undefined ? { model: result.model } : {}),
          ...(result?.effort !== undefined ? { effort: result.effort } : {}),
          ...(state.complexity_tier !== undefined ? { tier: state.complexity_tier } : {}),
          ...(result?.preferredProvider !== undefined ? { preferredProvider: result.preferredProvider } : {}),
          ...(result?.actualProvider !== undefined ? { actualProvider: result.actualProvider } : {}),
          ...(result?.tokenUsage !== undefined ? { tokenUsage: result.tokenUsage } : {}),
          ...(result?.observedIntervals !== undefined ? { observedIntervals: result.observedIntervals } : {}),
          executionContext,
        });
        continue;
      }
      if (outcome.kind === 'permission-denied') {
        await this.emitExecutionEvent({
          type: 'step_refused',
          step: groupName,
          kind: 'validation-verdict',
          reason: outcome.reason,
          provider: outcome.provider,
          executionContext,
        });
        continue;
      }
      if (outcome.kind === 'parked') continue;
      await this.emitExecutionEvent({
        type: 'step_failed',
        step: groupName,
        error:
          outcome.kind === 'no-verdict' || outcome.kind === 'mechanical-fault'
            ? outcome.reason
            : 'configured group member failed',
        retryCount: memberRetryCounts.get(branch.name) ?? 0,
        ...(result?.effort !== undefined ? { effort: result.effort } : {}),
        ...(state.complexity_tier !== undefined ? { tier: state.complexity_tier } : {}),
        ...(result?.observedIntervals !== undefined ? { observedIntervals: result.observedIntervals } : {}),
        ...(result?.exitFacts !== undefined ? { providerExit: result.exitFacts } : {}),
        executionContext,
      });
    }

    if (!groupFailed) {
      await this.emitExecutionEvent({
        type: 'parallel_completed',
        step: groupName,
        branches: branchNames,
      });
    }
    const parkedOutcome = parkedMemberIndex === -1 ? undefined : outcomes[parkedMemberIndex];
    return groupFailed || parkedMember === undefined || parkedOutcome?.kind !== 'parked'
      ? undefined
      : { name: parkedMember.name, attempt: parkedOutcome.attempt };
  }

  /**
   * Handle the `worktree` step entirely in the engine via `WorktreeManager`
   * (deterministic `git worktree add -b`), instead of dispatching the
   * `/conduct worktree` skill to Claude. The skill path let Claude run a broad
   * self-directed orchestration (skipping `explore`, botching git so the main
   * repo ended up on the feature branch). A direct call keeps main untouched and
   * lets the per-step engine drive `explore` etc. normally.
   *
   * With no feature description (e.g. tests, or a resume without one) it records
   * the step done without creating a worktree — nothing to isolate yet.
   */
  private async runWorktreeStep(state: ConductState): Promise<StepRunResult> {
    const featureDesc = this.featureDesc ?? state.feature_desc;
    if (!featureDesc) {
      const persisted = await this.currentStateForMutation();
      await this.applyStateBatch({
        name: 'record worktree step completion',
        mutations: [
          {
            field: 'worktree',
            expected: persisted.worktree,
            intent: 'record worktree step completion',
            next: 'done',
          },
          {
            field: 'last_step',
            expected: persisted.last_step,
            intent: 'record last completed step',
            next: 'worktree',
          },
        ],
      });
      state.worktree = 'done';
      state.last_step = 'worktree';
      return { success: true };
    }
    const persisted = await this.currentStateForMutation();
    const mutations: StateMutation<ConductState>[] = [];
    try {
      const { path, branch } = await new WorktreeManager(this.projectRoot).create(featureDesc);
      mutations.push(
        {
          field: 'worktree_dir',
          expected: persisted.worktree_dir,
          intent: 'record isolated worktree directory',
          next: path,
        },
        {
          field: 'worktree_branch',
          expected: persisted.worktree_branch,
          intent: 'record isolated worktree branch',
          next: branch,
        },
      );
      state.worktree_dir = path;
      state.worktree_branch = branch;
    } catch (err) {
      // Best-effort: a worktree-creation failure (e.g. not a git repo, or a git
      // error) must NOT block the feature — proceed in the current directory
      // without isolation. The absence of state.worktree_dir signals no worktree.
      console.warn(
        `[worktree] could not create an isolated worktree (${err instanceof Error ? err.message : String(err)}); continuing in-place.`,
      );
    }
    mutations.push(
      {
        field: 'feature_desc',
        expected: persisted.feature_desc,
        intent: 'record worktree feature description',
        next: featureDesc,
      },
      {
        field: 'worktree',
        expected: persisted.worktree,
        intent: 'record worktree step completion',
        next: 'done',
      },
      {
        field: 'last_step',
        expected: persisted.last_step,
        intent: 'record last completed step',
        next: 'worktree',
      },
    );
    await this.applyStateBatch({ name: 'record worktree step completion', mutations });
    state.feature_desc = featureDesc;
    state.worktree = 'done';
    state.last_step = 'worktree';
    return { success: true };
  }

  /**
   * Handle the `rebase` step entirely in the engine (ADR-001 / Phase 9.0):
   * rebase the feature branch onto the discovered base, classify the outcome,
   * write the authoritative gate verdicts (including FR-5 kickbacks), emit the
   * structured outcome event, and — on a conflict — write `.pipeline/HALT`
   * and leave the rebase paused. The
   * outcome is stashed on `lastRebaseOutcome` so `advanceTail` doesn't recompute
   * the verdict and so a HALT routes the loop to stop.
   */
  private async runRebaseStep(state: ConductState): Promise<StepRunResult> {
    this.rebaseDispatchStartedAtMs = Date.now();
    this.lastRebaseOutcome = null;
    const result = await this.runRebaseStepBody(state);
    await this.adoptDurableState(state);
    return result;
  }

  /**
   * A rebase normally persists its own gate verdict. If a prior unsatisfied
   * verdict survives this dispatch, replay only the side-effect-free outcomes
   * that can authoritatively refresh the rebase gate without reopening others.
   */
  private async reconcileStaleRebaseVerdict(state: ConductState): Promise<'fresh' | 'healed' | 'halt'> {
    const dispatchStartedAtMs = this.rebaseDispatchStartedAtMs;
    this.rebaseDispatchStartedAtMs = undefined;
    const verdict = await readVerdict(this.projectRoot, 'rebase');
    if (
      dispatchStartedAtMs === undefined ||
      verdict === null ||
      verdict.satisfied ||
      verdict.checkedAt >= dispatchStartedAtMs
    ) {
      return 'fresh';
    }

    const outcome = this.lastRebaseOutcome;
    if (outcome?.kind !== 'noop' && outcome?.kind !== 'mergeable_skip') {
      const reason =
        `step 'rebase' completed but its gate verdict was not refreshed ` +
        `(stale verdict: ${verdict.reason ?? 'no reason recorded'})`;
      await this.writeHaltMarker(reason + '\n', 'needs-human');
      const prUrl = await this.surfaceRemediationPr(reason);
      await this.emitLoopHalt(reason, prUrl);
      return 'halt';
    }

    const healed = await applyRebaseVerdicts(
      this.projectRoot,
      outcome,
      getStepStatus(state, 'manual_test') !== 'skipped',
      undefined,
      undefined,
      undefined,
      this.activeRegionChild,
    );
    await this.events.emit(
      this.stampGateTier(
        this.withActiveRegionChild({
          type: 'gate_verdict',
          step: 'rebase',
          satisfied: healed.satisfied,
          reason: (await readVerdict(this.projectRoot, 'rebase'))?.reason,
        }),
      ),
    );
    return 'healed';
  }

  private async runRebaseStepBody(state: ConductState): Promise<StepRunResult> {
    // Phase 9.0: the native rebase-on-latest is a DAEMON finish-time mechanism.
    // In non-daemon runs (interactive `/conduct` and the entire test suite) we
    // must NOT invoke git here: a real `git rebase origin/<default>` against the
    // live worktree has repeatedly corrupted in-flight feature branches when a
    // test drives a real Conductor whose projectRoot resolves to the conductor's
    // own checkout. Treat it as a clean no-op so the rebase gate is still
    // satisfied and the loop topology is unchanged — only the daemon auto-rebases
    // (humans rebase manually in interactive mode).
    if (!this.daemon) {
      const outcome: RebaseOutcome = { kind: 'noop', baseSha: null };
      this.lastRebaseOutcome = outcome;
      const ranManualTest = getStepStatus(state, 'manual_test') !== 'skipped';
      await applyRebaseVerdicts(
        this.projectRoot,
        outcome,
        ranManualTest,
        undefined,
        undefined,
        undefined,
        this.activeRegionChild,
      );
      if (outcome.baseSha !== null && outcome.baseSha !== undefined) {
        state.rebase_base_sha = outcome.baseSha;
        await this.persistPendingStateChanges(state, 'persist rebase base provenance');
      }
      await emitRebaseEvent(this.events, outcome);
      await recordRebaseStepCompletion(this.stateFilePath, outcome);
      return { success: true };
    }

    const git = makeGitRunner(this.projectRoot);
    const localBase = await this.discoverLocalBase(git);

    // A stacked feature is one history, not a collection of independently
    // rebased branches.  Repair any durable stack state before judging the
    // leaf, then replay the complete stack onto the resolved default tip.
    // `applyRestackTransition` owns the resulting verdict/operation write;
    // this boundary records the FINISH completion and emits the ordinary
    // rebase observation for that whole-stack operation.
    const stackSlug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
    if (stackSlug && (await hasDurableChildState(this.projectRoot, stackSlug))) {
      if (await publishedStackRefusal(this.projectRoot, stackSlug, { git })) {
        await this.events.emit(emitRestackRefused({ reason: 'published-stack' }));
        return { success: true };
      }
      const preflight = await this.stackPreflight({
        worktree: this.projectRoot,
        slug: stackSlug,
        events: this.events,
        resolver: this.stepRunner.resolveRebaseConflict
          ? (ctx) => this.stepRunner.resolveRebaseConflict!(ctx)
          : undefined,
        resolverCap: resolveRebaseResolutionAttempts(this.config),
      });
      if (preflight.kind === 'halted' || preflight.kind === 'unavailable') {
        const reason = `stack preflight ${preflight.kind}: ${preflight.detail}`;
        return { success: false, output: reason };
      }

      const base = await resolveBase(git, localBase);
      const defaultTip = await git(['rev-parse', '--verify', base.ref]);
      const oldLeaf = await git(['rev-parse', '--verify', 'HEAD']);
      const mergeBase = await git(['merge-base', 'HEAD', base.ref]);
      if (defaultTip.exitCode !== 0 || oldLeaf.exitCode !== 0 || mergeBase.exitCode !== 0) {
        return { success: false, output: 'cannot resolve the stacked rebase tuple' };
      }
      const previous = oldLeaf.stdout.trim();
      const target = defaultTip.stdout.trim();
      const oldBase = mergeBase.stdout.trim();

      // The executor deliberately avoids a no-op transaction: replaying an
      // already-contained default would manufacture new commit identities.
      const current = await git(['merge-base', '--is-ancestor', target, previous]);
      // A routed leaf return re-pends this gate with an unsatisfied verdict;
      // the no-op and skip paths must refresh it like the unstacked path does.
      const ranManualTest = getStepStatus(state, 'manual_test') !== 'skipped';
      let outcome: RebaseOutcome;
      if (current.exitCode === 0) {
        outcome = { kind: 'noop', baseSha: target, allChangedPaths: [] };
        await applyRebaseVerdicts(this.projectRoot, outcome, ranManualTest);
      } else {
        // Preserve FINISH's existing mergeable-skip policy, but evaluate it
        // only after durable stack repair.  A base change that touches either
        // code or review inputs remains non-skippable and reaches restack.
        const prospective = await classifyProspectiveMerge(git, base.ref);
        const skip = prospective === 'clean' ? await classifyMergeableSkip(git, base, this.projectRoot) : undefined;
        if (skip?.skippable) {
          outcome = { kind: 'mergeable_skip', baseRef: base.ref, baseSha: skip.baseSha, baseKind: base.kind };
          this.lastRebaseOutcome = outcome;
          await applyRebaseVerdicts(this.projectRoot, outcome, ranManualTest);
          await emitRebaseEvent(this.events, outcome);
          await recordRebaseStepCompletion(this.stateFilePath, outcome);
          return { success: true };
        }
        if (await routedRoundOpen(this.projectRoot, stackSlug, { git })) {
          await this.events.emit(emitRestackRefused({ reason: 'deferred-base-refresh' }));
          return { success: false, output: 'stack base refresh deferred: routed round open' };
        }
        const restacked = await runRestack({
          worktree: this.projectRoot,
          slug: stackSlug,
          cause: 'base-refresh',
          newDefault: target,
          events: this.events,
          git,
          resolver: this.stepRunner.resolveRebaseConflict
            ? (ctx) => this.stepRunner.resolveRebaseConflict!(ctx)
            : undefined,
          resolverCap: resolveRebaseResolutionAttempts(this.config),
        });
        if (restacked.kind !== 'applied') {
          const reason =
            restacked.kind === 'unavailable'
              ? `stack base refresh unavailable: ${restacked.detail}`
              : restacked.kind === 'refused'
                ? 'stack base refresh deferred: another live restack owns the journal'
                : 'stack base refresh halted';
          return { success: false, output: reason };
        }
        const head = await git(['rev-parse', '--verify', 'HEAD']);
        const delta = await git(['diff', '--name-only', oldBase, target]);
        const featureSurface = await git(['diff', '--name-only', oldBase, previous]);
        if (head.exitCode !== 0 || delta.exitCode !== 0 || featureSurface.exitCode !== 0) {
          return { success: false, output: 'cannot inspect completed stacked rebase' };
        }
        const allChangedPaths = delta.stdout
          .split('\n')
          .map((path) => path.trim())
          .filter(Boolean);
        outcome = {
          kind: 'changed',
          baseSha: target,
          changedCodePaths: filterCodeOrTestPaths(allChangedPaths),
          allChangedPaths,
          featureSurface: featureSurface.stdout
            .split('\n')
            .map((path) => path.trim())
            .filter(Boolean),
          documentInputs: [],
          replay: {
            preRebaseHead: previous,
            mergeBase: oldBase,
            target,
            completedHead: head.stdout.trim(),
          },
        };
      }
      this.lastRebaseOutcome = outcome;
      state.rebase_base_sha = target;
      await this.persistPendingStateChanges(state, 'persist stacked rebase base provenance');
      await emitRebaseEvent(this.events, outcome);
      await recordRebaseStepCompletion(this.stateFilePath, outcome);
      return { success: true };
    }

    // ── Merged-PR guard: rebase backstop ────────────────────────────────────
    // A merged PR is only eligible to skip rebase when strict durable evidence
    // verifies it. Refusal or unavailable merge metadata remains a recoverable
    // HALT; neither branch writes synthetic success markers.
    const mergedShipment = await this.recordedMergedShipment(state);
    if (mergedShipment?.kind === 'halt') {
      const reason = `durable shipment evidence: ${mergedShipment.reason}`;
      await this.writeHaltMarker(reason + '\n', 'mechanical');
      return { success: false, output: reason };
    }
    if (mergedShipment?.kind === 'verified') {
      return { success: true };
    }

    // Task 15: post-rebase evidence-citation translation. The StepRunner may
    // override for tests/DI; production always falls back to the real
    // rebase-translate.ts implementation, bound to this conductor's events
    // emitter (never absent for a real daemon run).
    const translateAfterRebase = (
      g: RebaseGitRunner,
      projectRoot: string,
      onto: string,
      origHead: string,
      head: string,
      flatten?: import('./rebase.js').FlattenedReplayPlan,
    ): Promise<void> =>
      this.stepRunner.translateAfterRebase
        ? this.stepRunner.translateAfterRebase(g, projectRoot, onto, origHead, head, flatten)
        : defaultTranslateAfterRebase(
            g,
            projectRoot,
            onto,
            origHead,
            head,
            this.events,
            (event) => this.surfaceProtectedArtifactRebaseline(event),
            flatten,
          );

    let outcome: RebaseOutcome;
    let sealRejectionReason: string | null = null;
    try {
      outcome = await this.performRebase(git, this.projectRoot, localBase, {
        finishMergeabilityCheck: true,
        translateAfterRebase,
      });
    } catch (err) {
      if (err instanceof ProtectedArtifactSealRejection) {
        sealRejectionReason = err.message;
        this.lastRebaseSealError = `protected-artifact seal error: ${err.message}`;
        outcome = { kind: 'conflict_halt', conflicts: [], reason: err.message };
      } else {
        // A truly unexpected git failure parks for a human rather than shipping
        // an unverified branch.
        outcome = {
          kind: 'conflict_halt',
          conflicts: [],
          reason: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // ── Gated conflict-resolution sub-loop (feat/rebase-resolution-skill) ────
    // When a conflict_halt occurs and the StepRunner provides a resolver, attempt
    // to resolve it up to `cap` times before falling back to the HALT path.
    // cap === 0 (or no resolveRebaseConflict method) → immediate HALT, unchanged
    // from pre-resolution behavior (FR-7). The same helper backs the daemon
    // re-kick play-forward path (`resumeRebaseFirst`) so both routes resolve
    // identically (#300).
    // A flattened replay refusal was established by the tree-only proof, before
    // git created rebase state.  It is a human recovery boundary, not a paused
    // conflict for the resolver to advance.
    if (!sealRejectionReason && outcome.kind !== 'flatten_refused') {
      outcome = await runGatedRebaseResolution({
        git,
        projectRoot: this.projectRoot,
        outcome,
        cap: resolveRebaseResolutionAttempts(this.config),
        resolve: this.stepRunner.resolveRebaseConflict
          ? (ctx) => this.stepRunner.resolveRebaseConflict!(ctx)
          : undefined,
        translateAfterRebase,
        onAttempt: (index, cap) => this.events.emit({ type: 'rebase_resolution_attempt', index, cap }),
        onSettled: (kind) =>
          this.events.emit(
            kind === 'exhausted' ? { type: 'rebase_resolution_exhausted' } : { type: 'rebase_resolution_succeeded' },
          ),
      });
    }

    this.lastRebaseOutcome = outcome;

    // manual_test counts as "ran" when it isn't skipped for this feature.
    const ranManualTest = getStepStatus(state, 'manual_test') !== 'skipped';

    const preVerify = (step: StepName) => this.preVerifyRebaseGate(state, step);

    // A completed BUILD is not an ordinary rebase invalidation candidate.
    // Its evidence is the only authority that says the task list can remain
    // closed.  If that evidence cannot be read or derived after the rebase,
    // stop for recovery rather than silently dispatching BUILD as though the
    // completed work had merely become stale.  A prior ordinary repair has
    // already moved BUILD out of `done`, and keeps its existing owner.
    // Rebase-start refusals and completed-rebase acceptance rejections own
    // their specific recovery notes. Completed BUILD evidence is relevant
    // only after a successful, file-changing rebase reaches continuation.
    if (outcome.kind === 'changed' && getStepStatus(state, 'build') === 'done') {
      const buildEvidence = await preVerify('build');
      if (!buildEvidence.done) {
        const completionReason = 'reason' in buildEvidence ? buildEvidence.reason : undefined;
        const reason = `completed BUILD evidence is unavailable after rebase: ${completionReason ?? 'completion predicate did not confirm the recorded BUILD'}`;
        await this.writeHaltMarker(
          `${reason}\nRecover .pipeline task evidence before resuming; do not redispatch completed BUILD blindly.\n`,
          'needs-human',
        );
        return { success: false, output: reason };
      }
    }

    const verdict = await applyRebaseVerdicts(
      this.projectRoot,
      outcome,
      ranManualTest,
      preVerify,
      git,
      {
        ...(this.stepRunner.dispatchRebaseRegradeJudgement
          ? { judge: (prompt: string) => this.stepRunner.dispatchRebaseRegradeJudgement!(prompt) }
          : {}),
        emit: async (event) => {
          await this.events?.emit(event);
        },
      },
      this.activeRegionChild,
    );

    // The replay decision has already written the authoritative gate verdicts.
    // Apply exactly that set through the state-store port so the tail selector
    // sees pending gates without a positional rewind through completed BUILD
    // or acceptance authoring. Unproved replay intentionally has no replay
    // authority and follows the conservative verdict path below.
    // Missing replay identity is an explicit unproved transition, never a
    // reason to resume the old positional rebase rewind.
    const transitionReplay = verdict.replay;
    let appliedGateDecision = verdict;
    if (transitionReplay) {
      const transition = await applyRebaseTransition({
        projectRoot: this.projectRoot,
        stateFilePath:
          this.activeRegionChild === undefined
            ? this.stateFilePath
            : pipelinePathFor(this.projectRoot, 'conduct-state.json', this.activeRegionChild),
        stateStore: this.stateStore,
        replay: transitionReplay,
        invalidated: verdict.kickedBack,
        preserved: verdict.preservedGates ?? [],
        preservedCandidates: verdict.preservedCandidates ?? [],
        reverified: verdict.reverified,
        child: this.activeRegionChild,
      });
      if (transition.stateResult === 'refused') {
        await this.writeHaltMarker(
          'rebase continuation state transition was refused; inspect concurrent state updates before resuming\n',
          'needs-human',
        );
        return { success: false, output: 'rebase continuation state transition refused' };
      }
      for (const gate of transition.invalidated) {
        if (state[gate] !== 'skipped') state[gate] = 'pending';
      }
      // applyRebaseTransition owns the durable state batch. Keep this
      // conductor's optimistic-concurrency baseline aligned before the
      // base-provenance write below; otherwise that write re-submits the
      // pre-transition gate values and is refused as a phantom concurrent
      // update.
      this.recordPersistedFields(
        transition.invalidated.map(
          (gate) =>
            ({
              field: gate,
              expected: undefined,
              intent: 'apply rebase transition',
              next: 'pending' as const,
            }) as StateMutation<ConductState>,
        ),
      );
      // Events describe the durable operation, not the pre-application
      // classification.  The transition is the only authority that knows
      // which effects actually became the completed rebase operation.
      appliedGateDecision = {
        ...verdict,
        kickedBack: [...transition.operation.transition.invalidated],
        reverified: [...transition.operation.transition.reverified],
        preservedGates: [...transition.operation.transition.preserved],
        ...(transition.convergenceCredit ? { convergenceCredit: transition.convergenceCredit } : {}),
      };
    }

    // Emit rebase_gate_reverified event for each step that was re-verified
    // (dispatch skipped because gate is mechanically confirmed).
    for (const step of verdict.reverified) {
      await this.events.emit({
        type: 'rebase_gate_reverified',
        step,
        skippedDispatch: true,
        reason: 're-verified mechanically after file-changing rebase — evidence remains intact',
      });
    }

    // Task 8: emit rebase_gate_invalidated for each judged gate that
    // classifyGateInvalidation decided to invalidate, with the specific
    // matched delta paths that justified invalidating THAT gate.
    await emitGateInvalidationEvents(this.events, outcome, ranManualTest, appliedGateDecision);

    if (sealRejectionReason) {
      await writeSealHalt(this.projectRoot, sealRejectionReason, this.events);
    } else {
      if ('baseSha' in outcome && outcome.baseSha !== null && outcome.baseSha !== undefined) {
        state.rebase_base_sha = outcome.baseSha;
        await this.persistPendingStateChanges(state, 'persist rebase base provenance');
      }
      await emitRebaseEvent(this.events, outcome);
    }

    switch (outcome.kind) {
      case 'conflict_halt':
      case 'flatten_refused':
        if (!sealRejectionReason) await writeRebaseOutcomeHalt(this.projectRoot, outcome, this.events);
        break;
      case 'setup_stop':
        // Setup-only resolver exhaustion leaves the rebase paused: park it for the
        // provider recovery action instead of stamping the gate satisfied.
        await writeHalt(
          this.projectRoot,
          outcome.conflicts,
          `provider setup unavailable: ${outcome.reason}`,
          this.events,
        );
        break;
      case 'changed':
      case 'noop':
      case 'mergeable_skip':
        break;
      default:
        assertNeverRebaseOutcome(outcome);
    }

    await recordRebaseStepCompletion(this.stateFilePath, outcome);

    if (outcome.kind === 'setup_stop') {
      const reason = `rebase resolution paused — provider setup unavailable: ${outcome.reason}`;
      await this.recordStepRefusal(state, 'rebase', 'needs-human', reason);
      return { success: false, refusal: { kind: 'needs-human', reason } };
    }

    // The step itself "succeeds" (it ran); advanceTail/the HALT signal decide
    // routing. A conflict_halt is surfaced there, not as a step failure.
    return { success: true };
  }

  /**
   * Discover a sensible LOCAL base branch name for the rebase fallback, without
   * hardcoding 'main'. Prefers origin's default branch name; else a local
   * main/master/trunk if present; else the first local branch that isn't the
   * current HEAD. Returns 'main' only as a last resort when nothing is found.
   */
  private async discoverLocalBase(git: ReturnType<typeof makeGitRunner>): Promise<string> {
    // origin default (name only) — works even if we later fall back to local.
    const fromOrigin = await originDefaultBranch(git);
    if (fromOrigin) return fromOrigin;
    const current = (await git(['symbolic-ref', '--short', 'HEAD'])).stdout.trim();
    const branchesOut = await git(['branch', '--format=%(refname:short)']);
    const branches = branchesOut.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    for (const candidate of ['main', 'master', 'trunk']) {
      if (branches.includes(candidate) && candidate !== current) return candidate;
    }
    const other = branches.find((b) => b !== current);
    return other ?? 'main';
  }

  /**
   * Handle the `complexity` step entirely in the engine:
   * 1. Ask Claude (--print mode) for a recommended tier.
   * 2. Let the UI confirm or override via onComplexityAssessment(recommended).
   * 3. Write tier + step status atomically.
   * On callback error (e.g., Ctrl-C), leave the step pending — no stuck state.
   */
  /**
   * Resolve the work track (adr-2026-06-29-explore-prd-split-track-in-explore/adr-2026-06-29-track-marker-location). Prefers `state.track` (daemon-seeded);
   * otherwise reads the `.docs/track/<slug>.md` marker that `/explore` wrote in
   * the interactive flow, caches it into `state.track`, and persists. Only this
   * feature's own marker counts (#3334): one named by a feature identity, else
   * the single marker this branch changed — never another feature's marker
   * inherited from the base branch. Defaults to `product` when no own marker
   * exists, so PRD / prd-audit run unless the work was explicitly classified
   * `technical`. Best-effort: any fs error falls back to `product`.
   */
  private async resolveTrack(state: ConductState): Promise<Track> {
    if (state.track) return state.track;
    try {
      const { featureIdentities, changedPaths } = await buildArtifactResolutionContext(this.projectRoot, {
        featureDesc: state.feature_desc ?? this.featureSlug ?? this.featureDesc,
        git: this.prdAuditGit(),
      });
      const slug = state.feature_desc ?? this.featureSlug ?? this.featureDesc;
      if (!slug) return 'product';
      const track = await resolveFeatureArtifact(worktreeManifestSource(this.projectRoot), slug, 'track', async () => {
        const dir = join(this.projectRoot, '.docs', 'track');
        const markers = (await readdir(dir)).filter((f) => f.endsWith('.md'));
        const changed = markers.filter((f) => changedPaths.has(`.docs/track/${f}`));
        const own =
          featureIdentities.map((id) => `${id}.md`).find((f) => markers.includes(f)) ??
          (changed.length === 1 ? changed[0] : undefined);
        return own === undefined ? [] : [`.docs/track/${own}`];
      });
      const trackPath = track.paths.find((path) => track.origin === 'legacy' || !track.missing.includes(path));
      if (trackPath) {
        const content = await readFile(join(this.projectRoot, trackPath), 'utf-8');
        const parsed = parseTrack(content);
        if (parsed) {
          const persisted = await this.currentStateForMutation();
          await this.applyStateMutation({
            field: 'track',
            expected: persisted.track,
            intent: 'cache resolved work track',
            next: parsed,
          });
          state.track = parsed;
          return parsed;
        }
      }
    } catch (error) {
      if (error instanceof MalformedFeatureManifestError) throw error;
      // No marker / unreadable → default product.
    }
    return 'product';
  }

  private async runComplexityStep(state: ConductState): Promise<StepRunResult> {
    const recordComplexity = async (tier: ComplexityTier): Promise<void> => {
      const persisted = await this.currentStateForMutation();
      await this.applyStateBatch({
        name: 'record complexity decision',
        mutations: [
          {
            field: 'complexity_tier',
            expected: persisted.complexity_tier,
            intent: 'record complexity tier',
            next: tier,
          },
          {
            field: 'complexity',
            expected: persisted.complexity,
            intent: 'record complexity step completion',
            next: 'done',
          },
          {
            field: 'last_step',
            expected: persisted.last_step,
            intent: 'record last completed step',
            next: 'complexity',
          },
        ],
      });
      state.complexity_tier = tier;
      state.complexity = 'done';
      state.last_step = 'complexity';
    };

    // Auto mode: take any existing tier, else default to L. No prompt, no Claude call.
    if (this.mode === 'auto') {
      await recordComplexity(state.complexity_tier ?? 'L');
      return { success: true };
    }

    // If a tier is already persisted (e.g., resume after crash, or back-nav re-entry),
    // use that as the default recommendation. Otherwise ask Claude in print mode.
    let recommended: ComplexityTier | null = state.complexity_tier ?? null;
    if (!recommended && this.stepRunner.assessComplexity) {
      try {
        const assessment = await this.stepRunner.assessComplexity();
        if (typeof assessment !== 'string' && assessment?.providerSetupExhaustion) {
          return { success: false, providerSetupExhaustion: assessment.providerSetupExhaustion };
        }
        recommended = typeof assessment === 'string' ? assessment : (assessment?.tier ?? null);
      } catch {
        recommended = null;
      }
    }

    if (!this.onComplexityAssessment) {
      // No UI callback — accept the recommendation or default to L.
      await recordComplexity(recommended ?? state.complexity_tier ?? 'L');
      return { success: true };
    }

    let tier: ComplexityTier;
    try {
      tier = await this.onComplexityAssessment(recommended);
    } catch (err) {
      // User cancelled / prompt errored. Outer loop marks the step 'failed'
      // and routes through the recovery menu. No tier persisted, so resume
      // will re-prompt.
      return {
        success: false,
        output: err instanceof Error ? err.message : 'complexity prompt cancelled',
      };
    }

    await recordComplexity(tier);
    return { success: true };
  }

  /**
   * Find the index to resume from: first in_progress step,
   * or first pending step after the last done step.
   */
  private findResumeIndex(state: ConductState, steps: StepDefinition[] = ALL_STEPS): number {
    return findResumeIndex(state, steps);
  }
}

export { appendConductorRemediationTasks as appendRemediationTasks } from './remediation-task-append.js';
export {
  renderExhaustedMechanicalBuildReviewHalt,
  renderReadOnlyReviewUnavailableBuildReviewHalt,
  seedBuildTaskTelemetry,
} from './build-review-halt-render.js';
export { approvalKey, filterUnapprovedArtifacts, recordApprovals, recordActivePlanPath } from './artifact-approvals.js';
