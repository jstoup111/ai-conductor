// Covers: task:4, task:1, task:2, task:3, task:5, task:6, task:7, task:8, task:9, task:10, task:11, task:14, task:15, task:17, task:23
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AuditTrailWriter } from '../../src/engine/audit-trail.js';
import { EventPersister } from '../../src/engine/event-persister.js';
import { MetricsListener } from '../../src/engine/otel/metrics-listener.js';
import type { MetricsRecorder } from '../../src/engine/otel/metrics.js';
import {
  EVENT_SINKS,
  auditedEventTypes,
  otelEventTypes,
  otelTracedEventTypes,
  persistedEventTypes,
  renderedEventTypes,
  type SinkDeclaration,
} from '../../src/engine/event-sinks.js';
import type { SchedulingUnitRef } from '../../src/engine/conductor.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { emitRestackRefused } from '../../src/engine/restack/restack-events.js';
import { parseCommitSha, parseRefName, type RestackOpId } from '../../src/engine/restack/restack-types.js';
import { parseRoundId } from '../../src/engine/routing/route-types.js';
import type { ConductorEvent, MaintenancePhase, MaintenancePhaseOutcome } from '../../src/types/events.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { toProviderId } from '../../src/execution/provider-catalog.js';

const ACTIVE_STALL_EVENT: ConductorEvent = {
  type: 'build_stall',
  step: 'build',
  reason: 'active_stall',
  resolvedBefore: 2,
  resolvedAfter: 2,
};

const COMPOSER_RUN_TRANSITION_EVENTS = [
  {
    type: 'composer_run_started',
    slug: 'composer-run',
    worktreePath: '/workspace/.worktrees/composer-run',
    launchId: 'launch-1',
    provider: 'codex',
    actor: 'operator-a',
  },
  {
    type: 'composer_run_checkpointed',
    slug: 'composer-run',
    step: 'explore',
    state: 'accepted',
    published: true,
    provider: 'codex',
    actor: 'operator-a',
  },
  {
    type: 'composer_run_resumed',
    slug: 'composer-run',
    provider: 'claude',
    actor: 'operator-b',
    previousProvider: 'codex',
    previousActor: 'operator-a',
    ownership: 'taken-over',
  },
  {
    type: 'composer_provider_switched',
    slug: 'composer-run',
    step: 'plan',
    fromProvider: 'codex',
    toProvider: 'claude',
    actor: 'operator-b',
  },
  {
    type: 'composer_run_handed_off',
    slug: 'composer-run',
    actor: 'operator-b',
    prUrl: 'https://example.test/pull/1',
  },
] satisfies ConductorEvent[];

// Covers: task:2
it('registers every Composer run event as a persistent sink', () => {
  expect(COMPOSER_RUN_TRANSITION_EVENTS.map((event) => event.type)).toEqual([
    'composer_run_started',
    'composer_run_checkpointed',
    'composer_run_resumed',
    'composer_provider_switched',
    'composer_run_handed_off',
  ]);

  for (const event of COMPOSER_RUN_TRANSITION_EVENTS) {
    expect(EVENT_SINKS).toHaveProperty(event.type, {
      render: false,
      persist: true,
      audit: false,
      otel: false,
    });
  }
});

// Covers: task:2
it('keeps deliberate Composer provider switches distinct from fallback and retry telemetry', async () => {
  const switched = COMPOSER_RUN_TRANSITION_EVENTS.find((event) => event.type === 'composer_provider_switched');

  expect(switched).toEqual({
    type: 'composer_provider_switched',
    slug: 'composer-run',
    step: 'plan',
    fromProvider: 'codex',
    toProvider: 'claude',
    actor: 'operator-b',
  });

  const engineRoot = new URL('../../src/engine/', import.meta.url);
  const sourcePaths = (await readdir(engineRoot, { recursive: true })).filter((path) => path.endsWith('.ts'));
  const switchedEmitters = (
    await Promise.all(
      sourcePaths.map(async (path) => {
        const source = await readFile(new URL(path, engineRoot), 'utf8');
        return /emit(?:OrThrow)?\(\s*\{\s*type:\s*['\"]composer_provider_switched['\"]/.test(source) ? path : undefined;
      }),
    )
  ).filter((path): path is string => path !== undefined);

  expect(switchedEmitters).not.toHaveLength(0);
  expect(switchedEmitters.every((path) => path === 'engineer-cli.ts')).toBe(true);
});

it('declares one persistent sink row for each stack event', () => {
  const stackEventTypes = [
    'stack_member_published',
    'stack_member_redrafted',
    'stack_assembled',
    'stack_member_lifecycle',
    'stack_members_unreachable',
    'stack_tip_diverged',
  ] as const;

  for (const type of stackEventTypes) {
    expect(EVENT_SINKS).toHaveProperty(type, {
      render: false,
      persist: true,
      audit: false,
      otel: false,
    });
  }
});

it('declares restack decisions as durable, unaudited event-spine records', () => {
  expect(EVENT_SINKS.restack_decision).toEqual({
    render: false,
    persist: true,
    audit: false,
    otel: false,
  });
  expect(persistedEventTypes()).toContain('restack_decision');
});

it('declares remediation-closure judgements as durable, unaudited event-spine records', () => {
  expect(EVENT_SINKS.remediation_closure_judged).toEqual({
    render: false,
    persist: true,
    audit: false,
    otel: false,
  });
  expect(persistedEventTypes()).toContain('remediation_closure_judged');
});

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
    ? (<Value>() => Value extends Right ? 1 : 2) extends <Value>() => Value extends Left ? 1 : 2
      ? true
      : false
    : false;
type Assert<Condition extends true> = Condition;
type MaintenancePhaseIsClosed = Assert<
  Equal<
    MaintenancePhase,
    | 'startup-refresh'
    | 'first-claim'
    | 'rekick'
    | 'startup-dashboard'
    | 'halt-pr-reconcile'
    | 'parked-reconcile'
    | 'provider-scratch'
    | 'mergeable-sweep'
    | 'repair'
  >
>;
type MaintenancePhaseOutcomeIsClosed = Assert<
  Equal<MaintenancePhaseOutcome, 'completed' | 'skipped-unchanged' | 'failed' | 'deferred'>
>;
const maintenancePhaseContract: MaintenancePhaseIsClosed & MaintenancePhaseOutcomeIsClosed = true;
void maintenancePhaseContract;
const maintenancePhaseFixtures = [
  { type: 'daemon_maintenance_phase', phase: 'startup-refresh', durationMs: 1, outcome: 'completed' },
  { type: 'daemon_maintenance_phase', phase: 'first-claim', durationMs: 1, outcome: 'completed' },
  { type: 'daemon_maintenance_phase', phase: 'rekick', durationMs: 1, outcome: 'failed' },
  { type: 'daemon_maintenance_phase', phase: 'startup-dashboard', durationMs: 1, outcome: 'failed' },
  { type: 'daemon_maintenance_phase', phase: 'halt-pr-reconcile', durationMs: 1, outcome: 'completed' },
  { type: 'daemon_maintenance_phase', phase: 'parked-reconcile', durationMs: 1, outcome: 'skipped-unchanged' },
  { type: 'daemon_maintenance_phase', phase: 'provider-scratch', durationMs: 1, outcome: 'completed' },
  { type: 'daemon_maintenance_phase', phase: 'mergeable-sweep', durationMs: 1, outcome: 'completed' },
  {
    type: 'daemon_maintenance_phase',
    phase: 'repair',
    durationMs: 1,
    outcome: 'deferred',
    prUrl: 'https://example.test/pr/1',
    slug: 'repair-slug',
  },
] satisfies ConductorEvent[];
void maintenancePhaseFixtures;
// prettier-ignore
// @ts-expect-error repairs always identify their PR.
const repairWithoutPrUrl: ConductorEvent = { type: 'daemon_maintenance_phase', phase: 'repair', durationMs: 1, outcome: 'completed' };
// prettier-ignore
// @ts-expect-error non-repair phases cannot carry repair identity.
const refreshWithPrUrl: ConductorEvent = { type: 'daemon_maintenance_phase', phase: 'startup-refresh', durationMs: 1, outcome: 'completed', prUrl: 'https://example.test/pr/1' };
// prettier-ignore
// @ts-expect-error only repairs are deferred.
const deferredRefresh: ConductorEvent = { type: 'daemon_maintenance_phase', phase: 'startup-refresh', durationMs: 1, outcome: 'deferred' };
// prettier-ignore
// @ts-expect-error only parked reconciliation skips unchanged inputs.
const skippedRepair: ConductorEvent = { type: 'daemon_maintenance_phase', phase: 'repair', durationMs: 1, outcome: 'skipped-unchanged', prUrl: 'https://example.test/pr/1' };
// prettier-ignore
// @ts-expect-error parked reconciliation is never deferred.
const deferredParkedReconcile: ConductorEvent = { type: 'daemon_maintenance_phase', phase: 'parked-reconcile', durationMs: 1, outcome: 'deferred' };
// prettier-ignore
// @ts-expect-error parked reconciliation summaries have a closed vocabulary.
const parkedSummaryWithUnknownKey: ConductorEvent = { type: 'daemon_maintenance_phase', phase: 'parked-reconcile', durationMs: 1, outcome: 'completed', summary: { retained: 1 } };
// prettier-ignore
// @ts-expect-error summaries are only meaningful for the reconciliation phase.
const refreshWithSummary: ConductorEvent = { type: 'daemon_maintenance_phase', phase: 'startup-refresh', durationMs: 1, outcome: 'completed', summary: { reconciled: 1 } };
void repairWithoutPrUrl;
void refreshWithPrUrl;
void deferredRefresh;
void skippedRepair;
void deferredParkedReconcile;
void parkedSummaryWithUnknownKey;
void refreshWithSummary;
type GithubWriteCredentialFallbackEvent = Extract<ConductorEvent, { type: 'github_write_credential_fallback' }>;
type GithubWriteCredentialFallbackEventHasClosedFields = Assert<
  Equal<keyof GithubWriteCredentialFallbackEvent, 'type' | 'operation' | 'target' | 'reason' | 'child'>
>;
type GithubWriteCredentialFallbackReasonIsClosed = Assert<
  Equal<
    GithubWriteCredentialFallbackEvent['reason'],
    'token-unavailable' | 'auth-refused' | 'unsupported-remote-transport'
  >
>;
const githubWriteCredentialFallbackEventContract: GithubWriteCredentialFallbackEventHasClosedFields &
  GithubWriteCredentialFallbackReasonIsClosed = true;
void githubWriteCredentialFallbackEventContract;

type RestackRefusedEvent = Extract<ConductorEvent, { type: 'restack_refused' }>;
type RestackRefusalReasonIsClosed = Assert<
  Equal<
    RestackRefusedEvent['reason'],
    | 'cascade-cap'
    | 'dirty-overlap'
    | 'sync-collision'
    | 'checked-out-elsewhere'
    | 'stack-ref-changed'
    | 'lock-unavailable'
    | 'verification-failed'
    | 'replay-mismatch'
    | 'range-not-ancestor'
    | 'closed-child-rewritten'
    | 'restack-outstanding'
    | 'journal-live-owner'
    | 'published-stack'
    | 'deferred-base-refresh'
    | 'restack-resolution-stale'
  >
>;
const restackRefusalReasonContract: RestackRefusalReasonIsClosed = true;
void restackRefusalReasonContract;

// prettier-ignore
// @ts-expect-error -- restack refusals use the closed ADR reason vocabulary.
const restackRefusalWithUnknownReason = { type: 'restack_refused', reason: 'unexpected-reason' } satisfies ConductorEvent;
void restackRefusalWithUnknownReason;

// prettier-ignore
// @ts-expect-error -- closeout telemetry is not part of the engine event union.
const retiredPipelineCloseout = { type: 'pipeline_closeout' } satisfies ConductorEvent;
void retiredPipelineCloseout;

const DEPENDENCY_EVENT_TYPES = ['land_dependency_decided', 'dependency_drift_swept'] as const;

const PRE_REFACTOR_PERSISTED_EVENT_TYPES = [
  'step_started',
  'step_completed',
  'step_failed',
  'step_interrupted',
  'step_refused',
  'step_status_write_refused',
  'github_operation_refused',
  'github_operation_failed',
  'provider_discovery',
  'provider_attempt',
  'scratch_cleanup_reclaimed',
  'scratch_cleanup_retained',
  'scratch_cleanup_failed',
  'feature_usage_total',
  'provider_fallback',
  'session_policy',
  'step_retry',
  'checkpoint_reached',
  'recovery_needed',
  'gate_blocked',
  'tier_skip',
  'config_skip',
  'navigation_back',
  'rate_limit',
  'session_reset',
  'credentials_park',
  'credentials_park_progress',
  'feature_complete',
  'dashboard_refresh',
  'auto_heal',
  'mode_skip',
  'build_done_when_unverified',
  'done_when_citation_judged',
  'remediation_closure_judged',
  'done_when_citation_accepted',
  'build_progress',
  'unattributed_progress',
  'build_uncommitted_work',
  'build_no_progress',
  'build_active_stall',
  'build_stall',
  'renderer_error',
  'pipeline_tail_diagnostic',
  'when_skip',
  'parallel_started',
  'parallel_completed',
  'parallel_failure',
  'attribution_divergence',
  'acceptance_red',
] satisfies Array<ConductorEvent['type']>;

const BUILD_MEMBER_SETTLE_DECISION_EVENT_TYPES = [
  'build_member_evidence_reused',
  'build_member_evidence_recomputed',
] satisfies Array<ConductorEvent['type']>;

const REMEDIATION_SEALED_ARTIFACT_REDIRECT_EVENT_TYPES = [
  'remediation_sealed_artifact_redirect',
  'remediation_disposition_rejected',
] satisfies Array<ConductorEvent['type']>;

const REMEDIATION_CASE_LIFECYCLE_EVENT_TYPES = [
  'remediation_adjudication_started',
  'remediation_adjudication_completed',
  'remediation_adjudication_failed',
  'build_review_acceptance_carried',
  'remediation_case_operator_resolved',
  'remediation_case_reconciled',
  'remediation_effect_reserved',
  'remediation_effect_applied',
  'remediation_effect_failed',
  'remediation_semantic_repeat_halt',
] satisfies Array<ConductorEvent['type']>;

const ROUTING_EVENT_TYPES = [
  'remediation_routed',
  'remediation_rerouted',
  'operator_round',
  'routed_repair_phase',
  'routing_rounds_stalled',
  'routing_round_superseded',
  'child_revalidated',
] satisfies Array<ConductorEvent['type']>;

const RESEAL_EVENT_TYPES = ['protected_artifact_reseal', 'protected_artifact_reseal_refused'] satisfies Array<
  ConductorEvent['type']
>;

const PRE_SETTLE_DECISION_PERSISTED_EVENT_TYPES = [
  ...PRE_REFACTOR_PERSISTED_EVENT_TYPES,
  'containment_check_unresolved',
  ...REMEDIATION_SEALED_ARTIFACT_REDIRECT_EVENT_TYPES,
  'verdict_freshness',
  'operator_park_boundary',
  // Seal-rebaseline decisions are durable telemetry: the record of which
  // inherited seals were rebaselined (and which were refused as genuine
  // DECIDE-artifact violations) has to outlive the run that made it.
  'protected_artifact_rebaseline',
  'protected_artifact_rebaseline_refused',
  'finish_publication_transition',
  'finish_publication_blocked',
  'finish_publication_disposition',
  'kickback',
  'rebase_changed',
  'rebase_merge_audit',
  'rebase_gate_invalidated',
  'build_review_repair_context',
  'build_review_rubric_started',
  'build_review_read_only_capability',
  'build_review_policy_resolved',
  'build_review_policy_failed',
  'build_review_rubric_prompt',
  'build_review_rubric_result',
  'build_review_rubric_skipped',
  'build_review_cache_hit',
  'build_review_scope_summary',
  'build_review_cache_discarded',
  'build_review_rubric_infrastructure_failure',
  'build_review_mechanical_allowance_exhausted',
  'build_review_disposition_version_invalidated',
  'build_review_outer_verdict',
  'remediation_adjudication_completed',
  'remediation_case_refuted',
  'build_review_stale_aggregate',
  'loop_halt',
  'tracker_backend_unavailable',
  'halt_marker_write_failed',
  'halt_record_written',
  'halt_record_write_failed',
  'halt_record_push_failed',
  'shipment_evidence_refused',
  'rebase_conflict_halt',
] satisfies Array<ConductorEvent['type']>;

// This is deliberately an exact set rather than a volume count: a newly-persisted
// non-halt event must update this contract explicitly.
const PINNED_PERSISTED_EVENT_TYPES = [
  'build_command_settled',
  'prd_audit_lap_recorded',
  'review_history_unavailable',
  'review_history_restarted',
  'decide_artifacts_pruned',
  'otel_spool_drop',
  'otel_spool_backlog',
  'daemon_backlog_snapshot',
  'daemon_memory_sample',
  'process_death_attributed',
  'daemon_heap_dump_written',
  'daemon_exited',
  'executor_started',
  'executor_protocol_mismatch',
  'feature_dispatch_started',
  'feature_dispatch_ended',
  'feature_shipped',
  'monitor_item_offered',
  'monitor_session_opened',
  'monitor_item_deferred',
  'monitor_session_ended',
  'provider_attempt_started',
  'provider_dead_turn',
  'daemon_maintenance_phase',
  ...PRE_SETTLE_DECISION_PERSISTED_EVENT_TYPES,
  'group_member_step',
  ...BUILD_MEMBER_SETTLE_DECISION_EVENT_TYPES,
  'land_gate_rejected',
  'feature_artifacts_registered',
  'test_suite_verification',
  'gate_verdict',
  'github_write_credential_fallback',
  'ship_validator_fallback',
  'ship_validator_handoff',
  'session_command_refused',
  'github_bypass_attempt',
  'github_bypass_result',
  'github_possible_bypass',
  'session_event_delivery_diagnostic',
  'composer_run_started',
  'composer_run_checkpointed',
  'composer_run_resumed',
  'composer_provider_switched',
  'composer_run_handed_off',
  'bot_co_author_skipped',
  'intake_inbound_sanitized',
  'intake_overlap_checked',
  ...DEPENDENCY_EVENT_TYPES,
  // S7.5: the budget basis on a post-rebase preservation is only observable
  // if it reaches .pipeline/events.jsonl — its sibling rebase_gate_invalidated
  // is already persisted, so an unpersisted preservation reads as silence.
  'rebase_gate_preserved',
  'rebase_resolution_stage',
  'rebase_citation_residue',
  'rebase_supersession_verdict',
  'rebase_untracked_quarantined',
  'validator_residue_quarantined',
  'repair_boundary_translated',
  'operator_rewind',
  'preemption_boundary',
  'setup_repair',
  'project_setup',
  'memory_setup',
  'plan_growth',
  'kickback_budget_adjustment_authorized',
  'rebase_regrade_judged',
  'plan_review_dispatched',
  'plan_review_completed',
  'plan_review_finding_accepted',
  'config_deprecated_key',
  'contained_live_checkout_drift',
  'provider_suppressed',
  'provider_stream_progress',
  'self_host_dispatch_admission',
  'self_host_containment_verdict',
  'self_host_boundary_fingerprint',
  'provider_transcripts_captured',
  'provider_transcripts_evicted',
  'provider_transcripts_harvest_failed',
  'provider_transcripts_pruned',
  'provider_transcripts_retained',
  'provider_transcripts_retention_failed',
  'over_scope_decision',
  ...REMEDIATION_CASE_LIFECYCLE_EVENT_TYPES,
  'remediation_case_refuted',
  'prd_widening_reconciled',
  'prd_policy_finding_observed',
  'as_built_finding_reconciled',
  'build_review_scope_summary',
  'build_review_review_scope',
  'build_review_scope_incomplete',
  'build_stall_stale_citation',
  'ci_failed',
  'shipped_pr_readiness',
  'ci_repair_diagnostic',
  'worktree_reclaim_reclaimed',
  'worktree_reclaim_retained',
  'worktree_reclaim_failed',
  'halt_cleared',
  'halt_clear_authorized',
  'step_in_flight',
  'step_inapplicable',
  'step_inapplicable_ignored',
  'step_inapplicable_refused',
  'child_started',
  'child_closed',
  'child_switched',
  'stack_member_published',
  'stack_member_redrafted',
  'stack_assembled',
  'stack_member_lifecycle',
  'stack_members_unreachable',
  'stack_tip_diverged',
  'rebase_skipped_for_stack',
  'restack_planned',
  'restack_applied',
  'restack_conflict',
  'restack_resolution',
  'restack_decision',
  'restack_refused',
  'restack_recovered',
  'push_lease_refused',
  ...ROUTING_EVENT_TYPES,
] satisfies Array<ConductorEvent['type']>;

const NON_PERSISTED_REBASE_LIFECYCLE_EVENT_TYPES = [
  'rebase_noop',
  'rebase_mergeable_skip',
  'rebase_gate_reverified',
  'rebase_resolution_attempt',
  'rebase_resolution_succeeded',
  'rebase_resolution_failed',
  'rebase_resolution_exhausted',
] satisfies Array<ConductorEvent['type']>;

const PRE_REFACTOR_AUDITED_EVENT_TYPES = [
  'gate_verdict',
  'step_retry',
  'kickback',
  'loop_halt',
  'step_completed',
  'step_refused',
  'step_status_write_refused',
  'halt_cleared',
  'halt_clear_authorized',
  'operator_rewind',
  'kickback_budget_adjustment_authorized',
  'build_review_policy_resolved',
  'build_review_policy_failed',
  'build_review_cache_hit',
] satisfies Array<ConductorEvent['type']>;

const DAEMON_SWITCH_HANDLED_EVENT_TYPES = [
  'build_command_settled',
  'process_death_attributed',
  'prd_audit_lap_recorded',
  'review_history_unavailable',
  'review_history_restarted',
  'github_write_credential_fallback',
  'ship_validator_fallback',
  'ship_validator_handoff',
  'bot_co_author_skipped',
  'test_suite_verification',
  'build_review_cache_discarded',
  'build_review_rubric_started',
  'build_review_read_only_capability',
  'build_review_policy_resolved',
  'build_review_policy_failed',
  'build_review_rubric_result',
  'build_review_rubric_skipped',
  'build_review_cache_hit',
  'build_review_rubric_infrastructure_failure',
  'build_review_outer_verdict',
  'remediation_adjudication_completed',
  'remediation_case_refuted',
  'operator_rewind',
  'setup_repair',
  'project_setup',
  'memory_setup',
  'plan_growth',
  'contained_live_checkout_drift',
  'self_host_dispatch_admission',
  'self_host_containment_verdict',
  'self_host_boundary_fingerprint',
  'step_started',
  'step_completed',
  'step_failed',
  'step_interrupted',
  'step_refused',
  'step_status_write_refused',
  'github_operation_refused',
  'github_operation_failed',
  'session_command_refused',
  'github_bypass_attempt',
  'github_bypass_result',
  'github_possible_bypass',
  'session_event_delivery_diagnostic',
  'step_retry',
  'rate_limit',
  'session_reset',
  'credentials_park_progress',
  'build_progress',
  'unattributed_progress',
  'build_uncommitted_work',
  'build_no_progress',
  'build_stall',
  'pipeline_tail_diagnostic',
  'renderer_error',
  'provider_attempt',
  'provider_attempt_started',
  'provider_dead_turn',
  'scratch_cleanup_reclaimed',
  'scratch_cleanup_retained',
  'scratch_cleanup_failed',
  'feature_usage_total',
  'provider_fallback',
  'session_policy',
  'gate_verdict',
  'kickback',
  'navigation_back',
  'loop_halt',
  'loop_converged',
  'rebase_conflict_halt',
  'ci_failed',
  'ci_repair_diagnostic',
  'build_review_base',
  'build_review_scope_incomplete',
  'build_review_stale_mirage_regrade',
  'auto_park_contradiction',
  'verdict_freshness',
  ...BUILD_MEMBER_SETTLE_DECISION_EVENT_TYPES,
  'protected_artifact_rebaseline',
  'protected_artifact_rebaseline_refused',
  ...RESEAL_EVENT_TYPES,
  'parallel_started',
  'parallel_completed',
  'when_skip',
  'rebase_mergeable_skip',
  'operator_park_boundary',
  'finish_publication_transition',
  'finish_publication_blocked',
  'finish_publication_disposition',
  'worktree_reclaim_reclaimed',
  'worktree_reclaim_failed',
  ...REMEDIATION_SEALED_ARTIFACT_REDIRECT_EVENT_TYPES,
] satisfies Array<ConductorEvent['type']>;

const { verdict_freshness: _omitted, ...missingVerdictFreshness } = EVENT_SINKS;
// prettier-ignore
// @ts-expect-error -- every ConductorEvent type must declare all three sink decisions.
missingVerdictFreshness satisfies Record<ConductorEvent['type'], SinkDeclaration>;

const deliberatelyNotPersisted = {
  render: false,
  persist: false,
  audit: false,
  otel: false,
} satisfies SinkDeclaration;
void deliberatelyNotPersisted;

// Existing consumers may keep constructing this occurrence without the optional
// oversize diagnostics.
const infrastructureFailureWithoutProjectionBytes = {
  type: 'build_review_rubric_infrastructure_failure',
  rubric: 'testQuality',
  lapId: 'lap-current',
  reason: 'provider-error',
} satisfies ConductorEvent;
void infrastructureFailureWithoutProjectionBytes;

// Native-schema faults remain occurrences on the existing infrastructure
// event.  A structured-result rejection is optional because capability faults
// have no provider payload to reject.
const nativeSchemaUnsupportedFault = {
  type: 'build_review_rubric_infrastructure_failure',
  rubric: 'testQuality',
  lapId: 'lap-current',
  reason: 'native-schema-unsupported',
  cause: 'native-schema-unsupported',
} satisfies ConductorEvent;
const invalidStructuredResultFault = {
  type: 'build_review_rubric_infrastructure_failure',
  rubric: 'testQuality',
  lapId: 'lap-current',
  reason: 'invalid-structured-result',
  cause: 'invalid-structured-result',
  rejection: {
    kind: 'explained',
    problems: [{ field: 'findings', required: 'must be an array', detail: 'findings must be an array' }],
  },
} satisfies ConductorEvent;
const readOnlyReviewFault = {
  type: 'build_review_rubric_infrastructure_failure',
  rubric: 'security',
  lapId: 'lap-current',
  reason: 'review-input-mutated',
  cause: 'review-input-mutated',
  changedInputs: ['frozen-head/src/file.ts'],
  platform: 'linux',
} satisfies ConductorEvent;
void [nativeSchemaUnsupportedFault, invalidStructuredResultFault, readOnlyReviewFault];

// prettier-ignore
// @ts-expect-error -- retained reclamation reasons are a closed union.
const reclaimRetentionWithUnlistedReason = { type: 'worktree_reclaim_retained', slug: 'feature', reason: 'operator-maybe' } satisfies ConductorEvent;
void reclaimRetentionWithUnlistedReason;

// prettier-ignore
// @ts-expect-error -- probe-failure progress requires its closed kind and next disposition.
const probeFailureMissingClosedMetadata = { type: 'credentials_park_progress', provider: toProviderId('codex'), source: 'cached-login', readiness: 'probe-failed', elapsedSeconds: 3, degradation: 'probe-failure' } satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- a terminal probe-failure disposition has no next polling delay.
const probeFailureWithPollingDelay = { type: 'credentials_park_progress', provider: toProviderId('codex'), source: 'cached-login', readiness: 'probe-failed', elapsedSeconds: 3, degradation: 'probe-failure', probeFailureKind: 'timeout', nextDisposition: 'trial-required', nextProbeDelaySeconds: 4 } satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- recovery progress retains only the closed parser-rejection union, never raw doctor diagnostics.
const probeFailureWithRawParserRejection = { type: 'credentials_park_progress', provider: toProviderId('codex'), source: 'cached-login', readiness: 'probe-failed', elapsedSeconds: 3, degradation: 'probe-failure', probeFailureKind: 'unparseable-output', parserRejection: 'sk-live-super-secret-token /private/codex/credentials.json', nextDisposition: 'trial-required' } satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- conclusive credential progress cannot carry probe-only metadata.
const credentialFailureWithProbeMetadata = { type: 'credentials_park_progress', provider: toProviderId('codex'), source: 'cached-login', readiness: 'unusable', elapsedSeconds: 3, nextProbeDelaySeconds: 4, degradation: 'credential-failure', probeFailureKind: 'timeout', nextDisposition: 'trial-required' } satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- probe-failure degradation is valid only with probe-failed readiness.
const probeFailureWithConclusiveReadiness = { type: 'credentials_park_progress', provider: toProviderId('codex'), source: 'cached-login', readiness: 'ready', elapsedSeconds: 3, degradation: 'probe-failure', probeFailureKind: 'timeout', nextDisposition: 'trial-required' } satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- missing is conclusive readiness, not probe failure.
const probeFailureWithMissingReadiness = { type: 'credentials_park_progress', provider: toProviderId('codex'), source: 'cached-login', readiness: 'missing', elapsedSeconds: 3, degradation: 'probe-failure', probeFailureKind: 'timeout', nextDisposition: 'trial-required' } satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- unusable is conclusive readiness, not probe failure.
const probeFailureWithUnusableReadiness = { type: 'credentials_park_progress', provider: toProviderId('codex'), source: 'cached-login', readiness: 'unusable', elapsedSeconds: 3, degradation: 'probe-failure', probeFailureKind: 'timeout', nextDisposition: 'trial-required' } satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- probe-failed readiness cannot be represented as credential failure.
const credentialFailureWithProbeFailedReadiness = { type: 'credentials_park_progress', provider: toProviderId('codex'), source: 'cached-login', readiness: 'probe-failed', elapsedSeconds: 3, nextProbeDelaySeconds: 4, degradation: 'credential-failure' } satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- probe-failed readiness cannot be represented as unrelated degradation.
const unrelatedDegradationWithProbeFailedReadiness = { type: 'credentials_park_progress', provider: toProviderId('codex'), source: 'cached-login', readiness: 'probe-failed', elapsedSeconds: 3, nextProbeDelaySeconds: 4, degradation: 'unrelated-diagnostic-degradation' } satisfies ConductorEvent;
void [
  probeFailureMissingClosedMetadata,
  probeFailureWithPollingDelay,
  probeFailureWithRawParserRejection,
  credentialFailureWithProbeMetadata,
  probeFailureWithConclusiveReadiness,
  probeFailureWithMissingReadiness,
  probeFailureWithUnusableReadiness,
  credentialFailureWithProbeFailedReadiness,
  unrelatedDegradationWithProbeFailedReadiness,
];

const routingRoundId = parseRoundId('r1')!;
const routingChild = parseChildId(1)!;
const routingClosureSha = parseCommitSha('a'.repeat(40))!;
const routingEvents = [
  {
    type: 'remediation_routed',
    eventId: 'routing-1',
    occurredAt: '2026-10-12T00:00:00.000Z',
    roundId: routingRoundId,
    kind: 'audit',
    items: [{ findingId: 'finding-1', owner: routingChild, host: routingChild, reason: 'task ownership' }],
    child: routingChild,
  },
  {
    type: 'remediation_rerouted',
    eventId: 'routing-2',
    occurredAt: '2026-10-12T00:00:01.000Z',
    roundId: routingRoundId,
    from: routingChild,
    to: parseChildId(2)!,
    evidence: 'prerequisite-paths',
    child: routingChild,
  },
  {
    type: 'routed_repair_phase',
    eventId: 'routing-3',
    occurredAt: '2026-10-12T00:00:02.000Z',
    roundId: routingRoundId,
    host: routingChild,
    phase: 'repairing',
    credit: true,
    child: routingChild,
  },
  {
    type: 'operator_round',
    eventId: 'routing-4',
    occurredAt: '2026-10-12T00:00:03.000Z',
    roundId: routingRoundId,
    child: routingChild,
    origin: 'land',
    reason: 'reviewer change',
    action: 'opened',
  },
  {
    type: 'child_revalidated',
    eventId: 'routing-5',
    occurredAt: '2026-10-12T00:00:04.000Z',
    child: routingChild,
    generation: 1,
    closureSha: routingClosureSha,
    outcome: 'passed',
  },
  {
    type: 'routing_rounds_stalled',
    rounds: [{ roundId: routingRoundId, readable: true, unsettledHosts: { [routingChild]: 'pending' } }],
    detail: 'routing rounds stalled: r1 (1: pending); test refusal',
    attempt: 1,
  },
  {
    type: 'routing_round_superseded',
    eventId: 'routing-6',
    occurredAt: '2026-10-12T00:00:05.000Z',
    roundId: routingRoundId,
    child: routingChild,
    disposition: 'superseded',
    supersededBy: parseRoundId('r2')!,
    droppedHosts: [routingChild],
    findingIds: ['finding-1'],
    reason: 'superseded by r2',
    operator: 'operator@example.test',
  },
] as const satisfies readonly ConductorEvent[];

// prettier-ignore
// @ts-expect-error -- routing occurrences always retain their execution child.
const routedWithoutChild = (({ child: _child, ...event }) => event)(routingEvents[0]) satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- routing occurrences are at-least-once deliveries and require stable ids.
const routedWithoutEventId = (({ eventId: _eventId, ...event }) => event)(routingEvents[0]) satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- rerouting events always retain their execution child.
const reroutedWithoutChild = (({ child: _child, ...event }) => event)(routingEvents[1]) satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- rerouting events are at-least-once deliveries and require stable ids.
const reroutedWithoutEventId = (({ eventId: _eventId, ...event }) => event)(routingEvents[1]) satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- routed repair phases always retain their execution child.
const phaseWithoutChild = (({ child: _child, ...event }) => event)(routingEvents[2]) satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- routed repair phases are at-least-once deliveries and require stable ids.
const phaseWithoutEventId = (({ eventId: _eventId, ...event }) => event)(routingEvents[2]) satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- a route phase must be one of the durable HostState values.
const phaseWithInvalidHostState = { ...routingEvents[2], phase: 'unrecognized' } satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- revalidation occurrences always retain their execution child.
const revalidatedWithoutChild = (({ child: _child, ...event }) => event)(routingEvents[3]) satisfies ConductorEvent;
// prettier-ignore
// @ts-expect-error -- revalidation occurrences are at-least-once deliveries and require stable ids.
const revalidatedWithoutEventId = (({ eventId: _eventId, ...event }) => event)(routingEvents[3]) satisfies ConductorEvent;
void [
  routedWithoutChild,
  routedWithoutEventId,
  reroutedWithoutChild,
  reroutedWithoutEventId,
  phaseWithoutChild,
  phaseWithoutEventId,
  phaseWithInvalidHostState,
  revalidatedWithoutChild,
  revalidatedWithoutEventId,
];

describe('event sink subscriptions', () => {
  // Covers: task:6
  it('persists routing occurrences with every declared field through the canonical event spine', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'routing-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);

    try {
      persister.start();
      for (const event of routingEvents) await events.emit(event);
      persister.stop();

      const records = (await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => {
          const { ts: _ts, ...record } = JSON.parse(line);
          return record;
        });

      expect(records).toEqual(routingEvents);
      expect(Object.fromEntries(ROUTING_EVENT_TYPES.map((type) => [type, EVENT_SINKS[type]]))).toEqual({
        remediation_routed: { render: false, persist: true, audit: false, otel: false },
        remediation_rerouted: { render: false, persist: true, audit: false, otel: false },
        operator_round: { render: false, persist: true, audit: false, otel: false },
        routed_repair_phase: { render: false, persist: true, audit: false, otel: false },
        routing_rounds_stalled: { render: false, persist: true, audit: false, otel: false },
        routing_round_superseded: { render: false, persist: true, audit: false, otel: false },
        child_revalidated: { render: false, persist: true, audit: false, otel: false },
      });
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  // Covers: task:2
  it('persists restack and lease occurrences with every declared field through the canonical event spine', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'restack-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const childOne = parseChildId(1)!;
    const childTwo = parseChildId(2)!;
    const sha = (value: string) => parseCommitSha(value.repeat(40))!;
    const ref = parseRefName('refs/heads/feat/daemon-demo')!;
    const opId = 'restack-1' as RestackOpId;
    const restackEvents = [
      { type: 'restack_planned', opId, cause: 'base-refresh', children: [childOne, childTwo] },
      {
        type: 'restack_applied',
        opId,
        cause: 'feature-repair',
        child: childOne,
        oldTip: sha('a'),
        newTip: sha('b'),
        wouldInvalidate: ['build_review'],
        parentOverlapPaths: ['src/conductor/src/engine/restack/restack-events.ts'],
        adaptedPaths: [],
      },
      {
        type: 'restack_conflict',
        opId,
        child: childTwo,
        commit: sha('c'),
        paths: ['src/conductor/src/engine/restack/restack-events.ts'],
      },
      emitRestackRefused({ reason: 'dirty-overlap', child: childTwo, detail: 'src/dirty.ts' }),
      { type: 'restack_recovered', opId, fromState: 'ready' },
      { type: 'push_lease_refused', ref, expected: sha('d'), actual: sha('e') },
    ] satisfies ConductorEvent[];

    try {
      persister.start();
      for (const event of restackEvents) await events.emit(event);
      persister.stop();

      const records = (await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => {
          const { ts: _ts, ...record } = JSON.parse(line);
          return record;
        });

      expect(records).toEqual(restackEvents);
      for (const event of restackEvents) {
        expect(EVENT_SINKS[event.type]).toMatchObject({ persist: true });
      }
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  // Covers: task:2
  it('keeps a named child and optional detail when emitting a restack refusal', () => {
    const child = parseChildId(2)!;

    expect(
      emitRestackRefused({
        reason: 'checked-out-elsewhere',
        child,
        detail: 'feat/c2/demo',
      }),
    ).toEqual({
      type: 'restack_refused',
      reason: 'checked-out-elsewhere',
      child,
      detail: 'feat/c2/demo',
    });
    expect(emitRestackRefused({ reason: 'published-stack' })).toEqual({
      type: 'restack_refused',
      reason: 'published-stack',
    });
  });

  it('registers dependency land and drift decisions as persistence-only spine events', () => {
    const events = [
      {
        type: 'land_dependency_decided',
        repository: 'acme/conductor',
        sourceRef: 'acme/conductor#536',
        proposals: ['acme/conductor#101'],
        accepted: ['acme/conductor#101'],
        declined: [],
        skipped: null,
        writes: [{ target: 'acme/conductor#101', status: 'created' }],
      },
      {
        type: 'dependency_drift_swept',
        repository: 'acme/conductor',
        status: 'swept',
        unlinked: [],
        stale: [],
        cycles: [],
        contradictions: [],
        indeterminate: [],
      },
    ] satisfies ConductorEvent[];

    expect({
      events,
      sinks: DEPENDENCY_EVENT_TYPES.map((type) => EVENT_SINKS[type]),
      persisted: DEPENDENCY_EVENT_TYPES.map((type) => persistedEventTypes().includes(type)),
      rendered: DEPENDENCY_EVENT_TYPES.map((type) => renderedEventTypes().includes(type)),
      audited: DEPENDENCY_EVENT_TYPES.map((type) => auditedEventTypes().includes(type)),
      otel: DEPENDENCY_EVENT_TYPES.map((type) => otelEventTypes().includes(type as never)),
    }).toEqual({
      events,
      sinks: [
        { render: false, persist: true, audit: false, otel: false },
        { render: false, persist: true, audit: false, otel: false },
      ],
      persisted: [true, true],
      rendered: [false, false],
      audited: [false, false],
      otel: [false, false],
    });
  });

  // Covers: task:3
  it('persists child lifecycle and ownership events through the canonical event spine', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'child-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const childOne = parseChildId(1)!;
    const childEvents = [
      { type: 'child_started', child: childOne, position: 1, branch: 'feat/c1/demo' },
      { type: 'child_closed', child: childOne, position: 1, branch: 'feat/c1/demo', tip: 'child-one-tip' },
      { type: 'child_switched', from: 1, to: 2, position: 2, branch: 'feat/daemon-demo' },
      { type: 'rebase_skipped_for_stack', child: childOne, reason: 'active child is not the leaf' },
    ] satisfies ConductorEvent[];

    try {
      persister.start();
      for (const event of childEvents) await events.emit(event);
      persister.stop();

      const records = (await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => {
          const { ts: _ts, ...record } = JSON.parse(line);
          return record;
        });

      expect(records).toEqual(childEvents);
      for (const event of childEvents) {
        expect(EVENT_SINKS[event.type]).toMatchObject({ persist: true });
      }
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('routes active build stalls through render, persistence, and OTel with a closed stall reason', async () => {
    const reasons: string[] = [];
    const events = new ConductorEventEmitter();
    const listener = new MetricsListener({
      onStall: (reason: string) => reasons.push(reason),
    } as unknown as MetricsRecorder);

    listener.start(events);
    try {
      await events.emit(ACTIVE_STALL_EVENT);

      expect({
        event: ACTIVE_STALL_EVENT,
        sinks: EVENT_SINKS.build_active_stall,
        persisted: persistedEventTypes().includes('build_active_stall'),
        rendered: renderedEventTypes().includes('build_active_stall'),
        otel: otelEventTypes().includes('build_active_stall'),
        stallReasons: reasons,
      }).toEqual({
        event: {
          type: 'build_stall',
          step: 'build',
          reason: 'active_stall',
          resolvedBefore: 2,
          resolvedAfter: 2,
        },
        sinks: { render: true, persist: true, audit: false, otel: true },
        persisted: true,
        rendered: true,
        otel: true,
        stallReasons: ['active_stall'],
      });
    } finally {
      listener.stop();
    }
  });

  it('renders and persists read-only review capability results through the event spine', () => {
    const capability = {
      type: 'build_review_read_only_capability',
      provider: toProviderId('codex'),
      platform: 'linux',
      status: 'unavailable',
      reason: 'probe write was not refused',
    } satisfies ConductorEvent;

    expect({
      capability,
      sinks: EVENT_SINKS.build_review_read_only_capability,
      rendered: renderedEventTypes().includes(capability.type),
      persisted: persistedEventTypes().includes(capability.type),
    }).toEqual({
      capability,
      sinks: { render: true, persist: true, audit: false, otel: false },
      rendered: true,
      persisted: true,
    });
  });

  it('persists GitHub bot credential fallback warnings through the shared ledger without secrets', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'github-write-credential-fallback-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const token = 'ghp_sentinel_bot_token';
    const tokenFile = '/private/credentials/github-bot-token';
    const event = {
      type: 'github_write_credential_fallback' as const,
      operation: 'remote-ref.push' as const,
      target: { kind: 'remote-ref' as const, repository: 'acme/conductor', ref: 'refs/heads/feature' },
      reason: 'auth-refused' as const,
    } satisfies ConductorEvent;

    try {
      persister.start();
      await events.emit(event);
      persister.stop();

      const ledger = await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf8');
      expect(EVENT_SINKS.github_write_credential_fallback).toEqual(EVENT_SINKS.github_operation_refused);
      expect(JSON.parse(ledger)).toEqual({ ...event, ts: expect.any(String) });
      expect(ledger).not.toContain(token);
      expect(ledger).not.toContain(tokenFile);
      expect(ledger).not.toMatch(/(?:gh|git)\s+(?:api|push|auth)/i);
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  // Covers: task:2
  it('persists validator residue quarantine occurrences through the shared ledger', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'validator-residue-quarantined-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const event = {
      type: 'validator_residue_quarantined' as const,
      source: 'manual_test' as const,
      paths: ['docs/reports/manual-test-step17/report.html'],
      directory: '.pipeline/validator-residue/manual_test-20261115T120000Z',
    } satisfies ConductorEvent;

    try {
      persister.start();
      await events.emit(event);
      persister.stop();

      expect({
        sink: EVENT_SINKS.validator_residue_quarantined,
        persisted: persistedEventTypes().includes(event.type),
        ledger: JSON.parse(await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf-8')),
      }).toEqual({
        sink: { render: false, persist: true, audit: false, otel: false },
        persisted: true,
        ledger: { ...event, ts: expect.any(String) },
      });
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('persists translated repair boundaries without rendering, audit, or OpenTelemetry', () => {
    const translated = [
      {
        type: 'repair_boundary_translated',
        obligationId: 'repair-direct',
        from: 'pre-rebase-sha',
        to: 'post-rebase-sha',
        rule: 'direct',
        projectRoot: '/workspace/project',
      },
      {
        type: 'repair_boundary_translated',
        obligationId: 'repair-successor',
        from: 'dropped-pre-rebase-sha',
        to: 'successor-post-rebase-sha',
        rule: 'successor',
        projectRoot: '/workspace/project',
      },
    ] satisfies ConductorEvent[];

    expect({
      translated,
      sink: EVENT_SINKS.repair_boundary_translated,
      persisted: persistedEventTypes().includes('repair_boundary_translated'),
    }).toEqual({
      translated,
      sink: { render: false, persist: true, audit: false, otel: false },
      persisted: true,
    });
  });

  // Covers: task:1
  it('persists, renders, and exports memory setup without widening audit', () => {
    expect({
      sinks: EVENT_SINKS.memory_setup,
      persisted: persistedEventTypes(),
      rendered: renderedEventTypes(),
      audited: auditedEventTypes(),
      otel: otelEventTypes(),
    }).toMatchObject({
      sinks: { render: true, persist: true, audit: false, otel: true },
      persisted: expect.arrayContaining(['memory_setup']),
      rendered: expect.arrayContaining(['memory_setup']),
      audited: expect.not.arrayContaining(['memory_setup']),
      otel: expect.arrayContaining(['memory_setup']),
    });
  });

  it('persists OTel spool health without rendering, audit, or OpenTelemetry export', () => {
    expect({
      drop: {
        sink: EVENT_SINKS.otel_spool_drop,
        rendered: renderedEventTypes().includes('otel_spool_drop'),
        persisted: persistedEventTypes().includes('otel_spool_drop'),
        audited: auditedEventTypes().includes('otel_spool_drop'),
        otel: (otelEventTypes() as readonly ConductorEvent['type'][]).includes('otel_spool_drop'),
      },
      backlog: {
        sink: EVENT_SINKS.otel_spool_backlog,
        rendered: renderedEventTypes().includes('otel_spool_backlog'),
        persisted: persistedEventTypes().includes('otel_spool_backlog'),
        audited: auditedEventTypes().includes('otel_spool_backlog'),
        otel: (otelEventTypes() as readonly ConductorEvent['type'][]).includes('otel_spool_backlog'),
      },
    }).toEqual({
      drop: {
        sink: { render: false, persist: true, audit: false, otel: false, otelTrace: false },
        rendered: false,
        persisted: true,
        audited: false,
        otel: false,
      },
      backlog: {
        sink: { render: false, persist: true, audit: false, otel: false, otelTrace: false },
        rendered: false,
        persisted: true,
        audited: false,
        otel: false,
      },
    });
  });

  it('pins the OpenTelemetry traced and metrics-only subscription partition', () => {
    const metricsOnly = [
      'daemon_backlog_snapshot',
      'feature_dispatch_started',
      'feature_dispatch_ended',
      'feature_shipped',
      'memory_setup',
      'feature_usage_total',
      'feature_cost_snapshot',
    ] satisfies Array<ConductorEvent['type']>;
    const traced = [
      'step_started',
      'step_completed',
      'step_failed',
      'step_interrupted',
      'step_refused',
      'provider_attempt',
      'step_retry',
      'feature_complete',
      'build_stall',
      'build_progress',
      'build_no_progress',
      'build_active_stall',
      'group_member_step',
      'gate_verdict',
      'kickback',
      'loop_halt',
      'rebase_noop',
      'rebase_mergeable_skip',
      'rebase_changed',
      'step_inapplicable',
      'step_inapplicable_ignored',
      'step_inapplicable_refused',
    ] satisfies Array<ConductorEvent['type']>;
    const otel = [
      'daemon_backlog_snapshot',
      'feature_dispatch_started',
      'feature_dispatch_ended',
      'feature_shipped',
      'memory_setup',
      'step_started',
      'step_completed',
      'step_failed',
      'step_interrupted',
      'step_refused',
      'provider_attempt',
      'feature_usage_total',
      'feature_cost_snapshot',
      'step_retry',
      'feature_complete',
      'build_stall',
      'build_progress',
      'build_no_progress',
      'build_active_stall',
      'group_member_step',
      'gate_verdict',
      'kickback',
      'loop_halt',
      'rebase_noop',
      'rebase_mergeable_skip',
      'rebase_changed',
      'step_inapplicable',
      'step_inapplicable_ignored',
      'step_inapplicable_refused',
    ] satisfies Array<ConductorEvent['type']>;

    expect(otelEventTypes()).toEqual(otel);
    expect(otelTracedEventTypes()).toEqual(traced);
    for (const type of metricsOnly) {
      expect(otelEventTypes()).toContain(type);
      expect(otelTracedEventTypes()).not.toContain(type);
    }
    expect(otelEventTypes()).toContain('step_started');
    expect(otelTracedEventTypes()).toContain('step_started');
    expect(EVENT_SINKS.unattributed_progress).toEqual({
      render: true,
      persist: true,
      audit: false,
      otel: false,
    });
    expect(otelEventTypes()).not.toContain('unattributed_progress');
    expect(otelTracedEventTypes()).not.toContain('unattributed_progress');
  });

  it('registers daemon memory, heap-dump, and exit occurrences on the persistent event spine', () => {
    const events = [
      {
        type: 'daemon_memory_sample',
        rss: 100,
        heapUsed: 80,
        heapTotal: 90,
        external: 10,
        slug: 'feature',
        step: 'build',
        boundary: 'started',
        pid: 123,
        dispatchSeq: 1,
      },
      {
        type: 'daemon_heap_dump_written',
        path: '.daemon/heap/dump.heapsnapshot',
        bytes: 200,
        rss: 100,
        pid: 123,
      },
      {
        type: 'daemon_exited',
        pid: 123,
        code: null,
        signal: 'SIGKILL',
        at: '2026-09-22T00:00:00.000Z',
      },
    ] satisfies ConductorEvent[];
    const daemonEventTypes = ['daemon_memory_sample', 'daemon_heap_dump_written', 'daemon_exited'] satisfies Array<
      ConductorEvent['type']
    >;
    const expected = { render: false, persist: true, audit: false, otel: false, otelTrace: false };

    expect({
      events,
      sinks: {
        daemon_memory_sample: EVENT_SINKS.daemon_memory_sample,
        daemon_heap_dump_written: EVENT_SINKS.daemon_heap_dump_written,
        daemon_exited: EVENT_SINKS.daemon_exited,
      },
      persisted: daemonEventTypes.map((type) => persistedEventTypes().includes(type)),
    }).toEqual({
      events,
      sinks: {
        daemon_memory_sample: expected,
        daemon_heap_dump_written: expected,
        daemon_exited: expected,
      },
      persisted: [true, true, true],
    });
  });

  // Covers: S2.1
  it('registers attributed process deaths for rendering and daemon-ledger persistence without OpenTelemetry', () => {
    const intervalSample = {
      type: 'daemon_memory_sample',
      source: 'daemon',
      boundary: 'interval',
      rss: 100,
      pid: 123,
      controlGroup: '/user.slice/example.scope',
    } satisfies ConductorEvent;
    const attributedDeath = {
      type: 'process_death_attributed',
      process: 'executor-child',
      pid: 123,
      slug: 'feature',
      signal: 'SIGKILL',
      cause: 'oom-kill',
      killer: 'kernel',
      lastRss: 100,
      lastRssAt: '2026-12-13T00:00:00.000Z',
      oomRss: 200,
    } satisfies ConductorEvent;

    expect(intervalSample).toMatchObject({ boundary: 'interval', source: 'daemon' });
    expect(EVENT_SINKS[attributedDeath.type]).toEqual({ render: true, persist: true, audit: false, otel: false });
    expect(renderedEventTypes()).toContain(attributedDeath.type);
    expect(persistedEventTypes()).toContain(attributedDeath.type);
    expect(otelEventTypes()).not.toContain(attributedDeath.type);
  });

  it('declares feature cost snapshots as OpenTelemetry-only ledger projections', () => {
    expect({
      sinks: EVENT_SINKS.feature_cost_snapshot,
      otel: otelEventTypes().includes('feature_cost_snapshot'),
      rendered: renderedEventTypes().includes('feature_cost_snapshot'),
      persisted: persistedEventTypes().includes('feature_cost_snapshot'),
    }).toEqual({
      sinks: { render: false, persist: false, audit: false, otel: true, otelTrace: false },
      otel: true,
      rendered: false,
      persisted: false,
    });
  });

  it('renders and persists renderer errors through the shared event spine', () => {
    expect({
      sinks: EVENT_SINKS.renderer_error,
      rendered: renderedEventTypes().includes('renderer_error'),
      persisted: persistedEventTypes().includes('renderer_error'),
    }).toEqual({
      sinks: { render: true, persist: true, audit: false, otel: false },
      rendered: true,
      persisted: true,
    });
  });

  it('persists satisfied and unsatisfied gate verdicts through the event ledger', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'gate-verdict-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const verdicts = [
      {
        type: 'gate_verdict' as const,
        step: 'test_suite' as const,
        satisfied: true,
        reason: 'evidence is current',
      },
      {
        type: 'gate_verdict' as const,
        step: 'build_review' as const,
        satisfied: false,
        reason: 'blocking finding remains',
      },
    ] satisfies ConductorEvent[];

    try {
      persister.start();
      for (const verdict of verdicts) await events.emit(verdict);
      persister.stop();

      const records = (await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect({
        sinks: EVENT_SINKS.gate_verdict,
        persisted: persistedEventTypes().includes('gate_verdict'),
        records,
      }).toEqual({
        sinks: { render: true, persist: true, audit: true, otel: true },
        persisted: true,
        records: verdicts.map((verdict) => ({ ...verdict, ts: expect.any(String) })),
      });
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('persists engine-owned build-review occurrences through the shared ledger exactly once', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'build-review-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const event = {
      type: 'build_review_outer_verdict' as const,
      lapId: 'lap-current',
      rawVerdict: 'FAIL' as const,
      effectiveVerdict: 'PASS' as const,
    };

    try {
      persister.start();
      await events.emit(event);
      persister.stop();
      const records = (await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(records).toEqual([{ ...event, ts: expect.any(String) }]);
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('persists oversized projections on the existing infrastructure-failure occurrence without a sidecar', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'build-review-oversize-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const event = {
      type: 'build_review_rubric_infrastructure_failure' as const,
      rubric: 'testQuality',
      lapId: 'lap-current',
      reason: 'projection-oversized',
      measuredBytes: 1_346_093,
      limitBytes: 1_048_576,
    } satisfies ConductorEvent;

    try {
      persister.start();
      await events.emit(event);
      persister.stop();

      const records = (await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(records).toEqual([{ ...event, ts: expect.any(String) }]);
      expect(await readdir(join(projectRoot, '.pipeline'))).toEqual(['events.jsonl']);
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('persists native-schema mechanical faults on the existing occurrence without a sidecar', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'build-review-native-schema-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const faultLap = [nativeSchemaUnsupportedFault, invalidStructuredResultFault];

    try {
      persister.start();
      for (const event of faultLap) await events.emit(event);
      persister.stop();

      const records = (await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(records).toEqual(faultLap.map((event) => ({ ...event, ts: expect.any(String) })));
      expect(await readdir(join(projectRoot, '.pipeline'))).toEqual(['events.jsonl']);
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('persists read-only review diagnostics on the existing infrastructure-failure occurrence', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'build-review-read-only-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);

    try {
      persister.start();
      await events.emit(readOnlyReviewFault);
      persister.stop();

      const records = (await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(records).toEqual([{ ...readOnlyReviewFault, ts: expect.any(String) }]);
      expect(await readdir(join(projectRoot, '.pipeline'))).toEqual(['events.jsonl']);
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('declares every remediation case lifecycle occurrence for persistence without extra render, audit, or OTel subscriptions', () => {
    const expected = { render: false, persist: true, audit: false, otel: false };

    expect(Object.fromEntries(REMEDIATION_CASE_LIFECYCLE_EVENT_TYPES.map((type) => [type, EVENT_SINKS[type]]))).toEqual(
      Object.fromEntries(
        REMEDIATION_CASE_LIFECYCLE_EVENT_TYPES.map((type) => [
          type,
          type === 'remediation_adjudication_completed' ? { ...expected, render: true } : expected,
        ]),
      ),
    );
  });

  it('keeps remediation re-raise telemetry on the registered lifecycle sinks', () => {
    const reconciled: ConductorEvent = {
      type: 'remediation_case_reconciled',
      domain: 'build_review',
      lapId: 'lap-1' as never,
      caseId: 'N',
      resolution: 'open',
      recurrenceOf: ['case-R'],
      reRaiseKind: 'residual-gap',
      boundCaseId: 'case-R',
    };
    const halted: ConductorEvent = {
      type: 'remediation_semantic_repeat_halt',
      domain: 'build_review',
      lapId: 'lap-1' as never,
      caseId: 'case-R',
      reason: 'recurrence-limit',
      reRaiseKind: 'undeclared',
      lineageCaseIds: ['case-R'],
      appliedAttempts: 3,
    };
    expect(REMEDIATION_CASE_LIFECYCLE_EVENT_TYPES).toEqual([
      'remediation_adjudication_started',
      'remediation_adjudication_completed',
      'remediation_adjudication_failed',
      'build_review_acceptance_carried',
      'remediation_case_operator_resolved',
      'remediation_case_reconciled',
      'remediation_effect_reserved',
      'remediation_effect_applied',
      'remediation_effect_failed',
      'remediation_semantic_repeat_halt',
    ]);
    expect(EVENT_SINKS[reconciled.type]).toEqual({ render: false, persist: true, audit: false, otel: false });
    expect(EVENT_SINKS[halted.type]).toEqual({ render: false, persist: true, audit: false, otel: false });
  });

  it('renders, persists, and audits a refuted remediation case without exporting it to OpenTelemetry', () => {
    expect(EVENT_SINKS.remediation_case_refuted).toEqual({
      render: true,
      persist: true,
      audit: true,
      otel: false,
    });
  });

  it('persists loop_halt events through the emitter into the pipeline ledger', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'loop-halt-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);

    try {
      persister.start();
      expect(persistedEventTypes()).toContain('loop_halt');
      await events.emit({ type: 'loop_halt', reason: 'kickback cap exceeded' });
      persister.stop();

      expect(JSON.parse(await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf-8'))).toMatchObject({
        type: 'loop_halt',
        reason: 'kickback cap exceeded',
      });
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('persists recorded over-scope decisions and named defects through the shared ledger', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'over-scope-decision-event-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const event = {
      type: 'over_scope_decision' as const,
      criteria: ['S2.1', 'S2.2'],
      decisions: [
        { criterion: 'S2.1', decision: 'accept' as const },
        { criterion: 'S2.2', decision: 'refuse' as const },
      ],
      defects: [{ kind: 'missing-rationale' as const, criterion: 'S2.3' }],
    } satisfies ConductorEvent;

    try {
      persister.start();
      await events.emit(event);
      persister.stop();

      expect(JSON.parse(await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf-8'))).toEqual({
        ...event,
        ts: expect.any(String),
      });
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('persists and renders rebase conflict halts with their conflict details', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'rebase-conflict-halt-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const halt = {
      type: 'rebase_conflict_halt' as const,
      reason: 'manual resolution required',
      conflicts: ['src/engine/rebase.ts'],
    };

    try {
      persister.start();
      await events.emit(halt);
      persister.stop();

      expect({
        persisted: persistedEventTypes().includes(halt.type),
        rendered: renderedEventTypes().includes(halt.type),
        ledger: JSON.parse(await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf-8')),
      }).toMatchObject({
        persisted: true,
        rendered: true,
        ledger: { ...halt, ts: expect.any(String) },
      });
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('persists and renders unavailable tracker backend events', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'tracker-backend-unavailable-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const event = {
      type: 'tracker_backend_unavailable' as const,
      project: 'project-b',
      backend: 'jira' as const,
      reason: 'no-adapter' as const,
    } satisfies ConductorEvent;

    try {
      persister.start();
      await events.emit(event);
      persister.stop();

      expect({
        sink: EVENT_SINKS.tracker_backend_unavailable,
        persisted: persistedEventTypes().includes(event.type),
        rendered: renderedEventTypes().includes(event.type),
        ledger: JSON.parse(await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf-8')),
      }).toMatchObject({
        sink: { render: true, persist: true, audit: false, otel: false },
        persisted: true,
        rendered: true,
        ledger: { ...event, ts: expect.any(String) },
      });
    } finally {
      persister.stop();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('persists a kickback to the event ledger without changing its audit record', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'kickback-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);
    const auditTrail = new AuditTrailWriter(projectRoot);
    const kickback = {
      type: 'kickback' as const,
      from: 'test_suite' as const,
      to: 'build' as const,
      evidence: 'Task 1: replace stale anchor.',
      count: 1,
    };

    try {
      persister.start();
      auditTrail.subscribe(events);
      await events.emit(kickback);
      persister.stop();

      const ledger = JSON.parse((await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf-8')).trim());
      const auditRecord = JSON.parse(
        (await readFile(join(projectRoot, '.pipeline', 'audit-trail', 'events.jsonl'), 'utf-8')).trim(),
      );

      expect({ ledger, auditRecord }).toMatchObject({
        ledger: { ...kickback, ts: expect.any(String) },
        auditRecord: {
          origin: 'build',
          event: 'kickback',
          cause: 'test_suite evidence: Task 1: replace stale anchor.',
        },
      });
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('persists an evidence-less kickback as JSON without an evidence field', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'kickback-event-sinks-'));
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(projectRoot, '.pipeline', 'events.jsonl'), events);

    try {
      persister.start();
      await events.emit({ type: 'kickback', from: 'test_suite', to: 'build', count: 1 });
      persister.stop();

      const record = JSON.parse((await readFile(join(projectRoot, '.pipeline', 'events.jsonl'), 'utf-8')).trim());
      expect(record).toEqual({
        type: 'kickback',
        from: 'test_suite',
        to: 'build',
        count: 1,
        ts: expect.any(String),
      });
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('keeps probe-failure progress persisted and rendered without widening audit persistence', () => {
    const progress = {
      type: 'credentials_park_progress',
      provider: toProviderId('codex'),
      source: 'cached-login',
      readiness: 'probe-failed',
      elapsedSeconds: 3,
      degradation: 'probe-failure',
      probeFailureKind: 'timeout',
      nextDisposition: 'trial-required',
    } satisfies ConductorEvent;

    expect({ progress, sinks: EVENT_SINKS.credentials_park_progress }).toEqual({
      progress,
      sinks: { render: true, persist: true, audit: false, otel: false },
    });
  });

  it('renders and persists tail diagnostics without widening audit or OTel sinks', () => {
    expect(EVENT_SINKS.pipeline_tail_diagnostic).toEqual({
      render: true,
      persist: true,
      audit: false,
      otel: false,
    });
  });

  it('renders and persists conditional skips without widening their other sinks', () => {
    expect(EVENT_SINKS.when_skip).toEqual({
      render: true,
      persist: true,
      audit: false,
      otel: false,
    });
  });

  it('keeps externally-owned build-review dispositions off the engine ledger', () => {
    expect({
      accepted: EVENT_SINKS.build_review_disposition_accepted,
      refused: EVENT_SINKS.build_review_disposition_refused,
      persisted: persistedEventTypes(),
    }).toEqual({
      accepted: { render: false, persist: false, audit: false, otel: false },
      refused: { render: false, persist: false, audit: false, otel: false },
      persisted: expect.not.arrayContaining(['build_review_disposition_accepted', 'build_review_disposition_refused']),
    });
  });

  it('audits engine-reported non-binding build-review dispositions', () => {
    expect(EVENT_SINKS.build_review_disposition_version_invalidated).toEqual({
      render: false,
      persist: true,
      audit: true,
      otel: false,
    });
  });

  it('defines provider-neutral operator park boundary telemetry without completion authority', () => {
    const boundaries = [
      { kind: 'step', name: 'memory' },
      { kind: 'group', name: 'ship-validation' },
      { kind: 'pre-first-unit' },
    ] satisfies SchedulingUnitRef[];
    const events = boundaries.map((boundary) => ({
      type: 'operator_park_boundary' as const,
      featureSlug: 'boundary-aware-operator-parking',
      boundary,
    })) satisfies ConductorEvent[];

    expect({
      events,
      sinks: EVENT_SINKS.operator_park_boundary,
    }).toEqual({
      events: boundaries.map((boundary) => ({
        type: 'operator_park_boundary',
        featureSlug: 'boundary-aware-operator-parking',
        boundary,
      })),
      sinks: {
        render: true,
        persist: true,
        audit: false,
        otel: false,
      },
    });
  });

  it('defines and persists the three closed build-review repair-context provenance cases', () => {
    const provenance = [
      {
        type: 'build_review_repair_context',
        disposition: 'context_available',
        repairCount: 2,
      },
      {
        type: 'build_review_repair_context',
        disposition: 'none_warranted',
      },
      {
        type: 'build_review_repair_context',
        disposition: 'no_join',
      },
    ] satisfies ConductorEvent[];

    expect({
      provenance,
      sink: EVENT_SINKS.build_review_repair_context,
      persisted: persistedEventTypes().includes('build_review_repair_context'),
    }).toEqual({
      provenance,
      sink: { render: false, persist: true, audit: false, otel: false },
      persisted: true,
    });
  });

  // There is deliberately no total-count assertion here. EVENT_SINKS is typed
  // Record<ConductorEvent['type'], SinkDeclaration>, so tsc already rejects a
  // missing or unknown key — the @ts-expect-error probe above proves it. A runtime
  // count only duplicates the compiler and breaks on every added event variant.

  it('routes verdict_freshness to every sink', () => {
    expect(EVENT_SINKS.verdict_freshness).toEqual({
      render: true,
      persist: true,
      audit: true,
      otel: false,
    });
  });

  it('declares performed and refused operator reseals, auditing both outcomes', () => {
    const events = [
      {
        type: 'protected_artifact_reseal',
        paths: [
          {
            path: '.docs/plans/feature.md',
            priorFingerprint: 'old-fingerprint',
            newFingerprint: 'new-fingerprint',
          },
        ],
        reason: 'correct an accepted plan',
        fromCommit: 'abc123',
        toCommit: 'def456',
      },
      {
        type: 'protected_artifact_reseal_refused',
        reason: 'operator rationale',
        condition: 'unlisted-drift',
        path: '.docs/stories/feature.md',
      },
    ] satisfies ConductorEvent[];

    expect({
      events,
      performed: EVENT_SINKS.protected_artifact_reseal,
      refused: EVENT_SINKS.protected_artifact_reseal_refused,
    }).toEqual({
      events,
      performed: { render: true, persist: false, audit: true, otel: false },
      refused: { render: true, persist: false, audit: true, otel: false },
    });
  });

  it('pins the exact persisted event set to halt-class additions', () => {
    expect(new Set(persistedEventTypes())).toEqual(new Set(PINNED_PERSISTED_EVENT_TYPES));
  });

  it('renders and persists provider starts without audit or OpenTelemetry export', () => {
    expect({
      sink: EVENT_SINKS.provider_attempt_started,
      persisted: persistedEventTypes().includes('provider_attempt_started'),
      rendered: renderedEventTypes().includes('provider_attempt_started'),
      audited: auditedEventTypes().includes('provider_attempt_started'),
      otel: EVENT_SINKS.provider_attempt_started.otel,
    }).toEqual({
      sink: { render: true, persist: true, audit: false, otel: false },
      persisted: true,
      rendered: true,
      audited: false,
      otel: false,
    });
  });

  it('persists maintenance phase durations without rendering, audit, or OTel projection', () => {
    expect(EVENT_SINKS.daemon_maintenance_phase).toEqual({
      render: false,
      persist: true,
      audit: false,
      otel: false,
    });
  });

  it('declares sink policies for halt-record outcomes', () => {
    expect({
      written: EVENT_SINKS.halt_record_written,
      writeFailed: EVENT_SINKS.halt_record_write_failed,
      pushFailed: EVENT_SINKS.halt_record_push_failed,
    }).toEqual({
      written: { render: true, persist: true, audit: true, otel: false },
      writeFailed: { render: true, persist: true, audit: true, otel: false },
      pushFailed: { render: true, persist: true, audit: true, otel: false },
    });
  });

  it('persists reclaim outcomes while rendering only reclaimed and failed worktrees', () => {
    expect({
      reclaimed: EVENT_SINKS.worktree_reclaim_reclaimed,
      retained: EVENT_SINKS.worktree_reclaim_retained,
      failed: EVENT_SINKS.worktree_reclaim_failed,
    }).toEqual({
      reclaimed: { render: true, persist: true, audit: false, otel: false },
      retained: { render: false, persist: true, audit: false, otel: false },
      failed: { render: true, persist: true, audit: false, otel: false },
    });
  });

  it('keeps non-settlement lifecycle events out of the persisted set', () => {
    const neverPersisted = [
      'loop_converged',
      'build_review_base',
      'retry_decision',
      ...NON_PERSISTED_REBASE_LIFECYCLE_EVENT_TYPES,
    ] satisfies Array<ConductorEvent['type']>;

    expect(Object.fromEntries(neverPersisted.map((type) => [type, EVENT_SINKS[type].persist]))).toEqual(
      Object.fromEntries(neverPersisted.map((type) => [type, false])),
    );
  });

  it('derives the audited set without changing prior routing', () => {
    expect(new Set(auditedEventTypes())).toEqual(
      new Set([
        ...PRE_REFACTOR_AUDITED_EVENT_TYPES,
        'decide_artifacts_pruned',
        'verdict_freshness',
        'halt_marker_write_failed',
        'halt_record_written',
        'halt_record_write_failed',
        'halt_record_push_failed',
        'shipment_evidence_refused',
        'build_review_disposition_version_invalidated',
        'build_review_cache_discarded',
        'build_stall_stale_citation',
        'remediation_case_refuted',
        ...REMEDIATION_SEALED_ARTIFACT_REDIRECT_EVENT_TYPES,
        ...RESEAL_EVENT_TYPES,
      ]),
    );
  });

  it('derives the daemon-rendered set from switch-handled and declarative render event types', () => {
    expect(new Set(renderedEventTypes())).toEqual(
      new Set([
        ...DAEMON_SWITCH_HANDLED_EVENT_TYPES,
        'build_active_stall',
        'executor_started',
        'executor_protocol_mismatch',
        'tracker_backend_unavailable',
        'halt_marker_write_failed',
        'halt_record_written',
        'halt_record_write_failed',
        'halt_record_push_failed',
        'shipment_evidence_refused',
        'preemption_boundary',
        'step_in_flight',
        'step_inapplicable',
        'step_inapplicable_ignored',
        'step_inapplicable_refused',
      ]),
    );
  });

  it('declares rendered, persisted, unaudited OpenTelemetry rows for every applicability event', () => {
    expect({
      honored: EVENT_SINKS.step_inapplicable,
      ignored: EVENT_SINKS.step_inapplicable_ignored,
      refused: EVENT_SINKS.step_inapplicable_refused,
    }).toEqual({
      honored: { render: true, persist: true, audit: false, otel: true },
      ignored: { render: true, persist: true, audit: false, otel: true },
      refused: { render: true, persist: true, audit: false, otel: true },
    });
  });
});
