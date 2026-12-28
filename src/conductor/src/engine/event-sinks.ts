import type { ConductorEvent } from '../types/events.js';

export interface SinkDeclaration {
  render: boolean;
  persist: boolean;
  audit: boolean;
  otel: boolean;
  /** OTel events are visualizer-owned by default; false declares metrics-only ownership. */
  otelTrace?: false;
}

export const EVENT_SINKS = {
  build_command_settled: { render: true, persist: true, audit: false, otel: false },
  prd_audit_lap_recorded: { render: true, persist: true, audit: false, otel: false },
  review_history_unavailable: { render: true, persist: true, audit: false, otel: false },
  review_history_restarted: { render: true, persist: true, audit: false, otel: false },
  decide_artifacts_pruned: { render: false, persist: true, audit: true, otel: false },
  // ADR-014 D17: spool health must survive the process without becoming input
  // to the spool itself, a renderer stream, or aggregate usage accounting.
  otel_spool_drop: { render: false, persist: true, audit: false, otel: false, otelTrace: false },
  otel_spool_backlog: { render: false, persist: true, audit: false, otel: false, otelTrace: false },
  // Session processes cannot reach the in-process emitter. Their same-schema
  // producer records are projected through the existing tail before these
  // canonical sinks consume them.
  session_command_refused: { render: true, persist: true, audit: false, otel: false },
  github_bypass_attempt: { render: true, persist: true, audit: false, otel: false },
  github_bypass_result: { render: true, persist: true, audit: false, otel: false },
  github_possible_bypass: { render: true, persist: true, audit: false, otel: false },
  session_event_delivery_diagnostic: { render: true, persist: true, audit: false, otel: false },
  daemon_backlog_snapshot: { render: false, persist: true, audit: false, otel: true, otelTrace: false },
  daemon_memory_sample: { render: false, persist: true, audit: false, otel: false, otelTrace: false },
  process_death_attributed: { render: true, persist: true, audit: false, otel: false },
  daemon_heap_dump_written: { render: false, persist: true, audit: false, otel: false, otelTrace: false },
  daemon_exited: { render: false, persist: true, audit: false, otel: false, otelTrace: false },
  daemon_maintenance_phase: { render: false, persist: true, audit: false, otel: false },
  feature_dispatch_started: { render: false, persist: true, audit: false, otel: true, otelTrace: false },
  executor_started: { render: true, persist: true, audit: false, otel: false, otelTrace: false },
  executor_protocol_mismatch: { render: true, persist: true, audit: false, otel: false, otelTrace: false },
  feature_dispatch_ended: { render: false, persist: true, audit: false, otel: true, otelTrace: false },
  feature_shipped: { render: false, persist: true, audit: false, otel: true, otelTrace: false },
  // Foreground monitor transitions are durable telemetry. The monitor has no
  // bespoke status ledger; consumers reconstruct this detail from the spine.
  monitor_item_offered: { render: false, persist: true, audit: false, otel: false },
  monitor_session_opened: { render: false, persist: true, audit: false, otel: false },
  monitor_item_deferred: { render: false, persist: true, audit: false, otel: false },
  monitor_session_ended: { render: false, persist: true, audit: false, otel: false },
  // adr-2026-09-06-inbound-intake-trust-boundary D13: the sole producer is a
  // short-lived CLI emitter with only EventPersister attached, so no production
  // path carries this occurrence to a live renderer. Persist-only keeps this
  // registry a description of production rather than an aspiration.
  intake_inbound_sanitized: { render: false, persist: true, audit: false, otel: false },
  intake_overlap_checked: { render: false, persist: true, audit: false, otel: false },
  land_gate_rejected: { render: false, persist: true, audit: false, otel: false },
  land_dependency_decided: { render: false, persist: true, audit: false, otel: false },
  feature_artifacts_registered: { render: false, persist: true, audit: false, otel: false },
  dependency_drift_swept: { render: false, persist: true, audit: false, otel: false },
  operator_rewind: { render: true, persist: true, audit: true, otel: false },
  setup_repair: { render: true, persist: true, audit: false, otel: false },
  project_setup: { render: true, persist: true, audit: false, otel: false },
  memory_setup: { render: true, persist: true, audit: false, otel: true, otelTrace: false },
  plan_growth: { render: true, persist: true, audit: false, otel: false },
  rebase_regrade_judged: { render: false, persist: true, audit: false, otel: false },
  // Plan-review lifecycle observations stay durable on the shared spine; a
  // later task owns any renderer, audit, or OTel projection.
  plan_review_dispatched: { render: false, persist: true, audit: false, otel: false },
  plan_review_completed: { render: false, persist: true, audit: false, otel: false },
  plan_review_finding_accepted: { render: false, persist: true, audit: false, otel: false },
  // Per-child transitions are durable spine occurrences. They intentionally do
  // not widen the renderer, audit, or OTel surfaces until a later task owns one.
  child_started: { render: false, persist: true, audit: false, otel: false },
  child_closed: { render: false, persist: true, audit: false, otel: false },
  child_switched: { render: false, persist: true, audit: false, otel: false },
  rebase_skipped_for_stack: { render: false, persist: true, audit: false, otel: false },
  // Restack and expected-lease outcomes remain durable on the existing event
  // spine; later tasks own any renderer, audit, or metric projections.
  restack_planned: { render: false, persist: true, audit: false, otel: false },
  restack_applied: { render: false, persist: true, audit: false, otel: false },
  restack_conflict: { render: false, persist: true, audit: false, otel: false },
  restack_resolution: { render: false, persist: true, audit: false, otel: false },
  restack_decision: { render: false, persist: true, audit: false, otel: false },
  restack_refused: { render: false, persist: true, audit: false, otel: false },
  restack_recovered: { render: false, persist: true, audit: false, otel: false },
  push_lease_refused: { render: false, persist: true, audit: false, otel: false },
  remediation_routed: { render: false, persist: true, audit: false, otel: false },
  remediation_rerouted: { render: false, persist: true, audit: false, otel: false },
  routed_repair_phase: { render: false, persist: true, audit: false, otel: false },
  routing_rounds_stalled: { render: false, persist: true, audit: false, otel: false },
  operator_round: { render: false, persist: true, audit: false, otel: false },
  routing_round_superseded: { render: false, persist: true, audit: false, otel: false },
  child_revalidated: { render: false, persist: true, audit: false, otel: false },
  config_deprecated_key: { render: false, persist: true, audit: false, otel: false },
  build_review_read_only_capability: { render: true, persist: true, audit: false, otel: false },
  contained_live_checkout_drift: { render: true, persist: true, audit: false, otel: false },
  self_host_containment_verdict: { render: true, persist: true, audit: false, otel: false },
  self_host_boundary_fingerprint: { render: true, persist: true, audit: false, otel: false },
  self_host_dispatch_admission: { render: true, persist: true, audit: false, otel: false },
  build_review_rubric_started: { render: true, persist: true, audit: false, otel: false },
  build_review_policy_resolved: { render: true, persist: true, audit: true, otel: false },
  build_review_policy_failed: { render: true, persist: true, audit: true, otel: false },
  build_review_rubric_prompt: { render: false, persist: true, audit: false, otel: false },
  build_review_rubric_result: { render: true, persist: true, audit: false, otel: false },
  build_review_rubric_skipped: { render: true, persist: true, audit: false, otel: false },
  build_review_cache_hit: { render: true, persist: true, audit: true, otel: false },
  build_review_scope_summary: { render: false, persist: true, audit: false, otel: false },
  build_review_review_scope: { render: false, persist: true, audit: false, otel: false },
  // adr-2026-08-21 D5: discards are attributable in the daemon log, the
  // ledger, and the audit trail by rubric and cause.
  build_review_cache_discarded: { render: true, persist: true, audit: true, otel: false },
  build_review_rubric_infrastructure_failure: { render: true, persist: true, audit: false, otel: false },
  build_review_scope_incomplete: { render: true, persist: true, audit: false, otel: false },
  build_review_mechanical_allowance_exhausted: { render: false, persist: true, audit: false, otel: false },
  // These are written by the external build-review CLI to the pipeline-owned
  // ledger, then tailed onto the live bus. Re-persisting them would duplicate
  // the same occurrence in the engine ledger.
  build_review_disposition_accepted: { render: false, persist: false, audit: false, otel: false },
  build_review_reduced_coverage_accepted: { render: false, persist: false, audit: false, otel: false },
  build_review_disposition_refused: { render: false, persist: false, audit: false, otel: false },
  build_review_disposition_version_invalidated: { render: false, persist: true, audit: true, otel: false },
  build_review_outer_verdict: { render: true, persist: true, audit: false, otel: false },
  // Case lifecycle occurrences are durable feature telemetry. They are not
  // daemon-log lines, audit-trail records, or OTel metrics; the existing
  // event ledger is the complete reader path for this detail.
  remediation_adjudication_started: { render: false, persist: true, audit: false, otel: false },
  remediation_adjudication_completed: { render: true, persist: true, audit: false, otel: false },
  remediation_adjudication_failed: { render: false, persist: true, audit: false, otel: false },
  build_review_acceptance_carried: { render: false, persist: true, audit: false, otel: false },
  remediation_case_operator_resolved: { render: false, persist: true, audit: false, otel: false },
  remediation_case_reconciled: { render: false, persist: true, audit: false, otel: false },
  as_built_finding_reconciled: { render: false, persist: true, audit: false, otel: false },
  remediation_case_refuted: { render: true, persist: true, audit: true, otel: false },
  prd_widening_reconciled: { render: false, persist: true, audit: false, otel: false },
  // Finding observations are the reporting input, carried on the existing
  // event schema and persister rather than a route-local status file.
  prd_policy_finding_observed: { render: false, persist: true, audit: false, otel: false },
  remediation_effect_reserved: { render: false, persist: true, audit: false, otel: false },
  remediation_effect_applied: { render: false, persist: true, audit: false, otel: false },
  remediation_effect_failed: { render: false, persist: true, audit: false, otel: false },
  remediation_semantic_repeat_halt: { render: false, persist: true, audit: false, otel: false },
  build_review_stale_aggregate: { render: false, persist: true, audit: false, otel: false },
  step_started: { render: true, persist: true, audit: false, otel: true },
  containment_check_unresolved: { render: false, persist: true, audit: false, otel: false },
  step_completed: { render: true, persist: true, audit: true, otel: true },
  step_failed: { render: true, persist: true, audit: false, otel: true },
  step_interrupted: { render: true, persist: true, audit: false, otel: true },
  step_refused: { render: true, persist: true, audit: true, otel: true },
  step_status_write_refused: { render: true, persist: true, audit: true, otel: false },
  // Ownership denials remain visible and durable through the one event spine;
  // the event excludes payloads and request bodies by construction.
  github_operation_refused: { render: true, persist: true, audit: false, otel: false },
  github_operation_failed: { render: true, persist: true, audit: false, otel: false },
  github_write_credential_fallback: { render: true, persist: true, audit: false, otel: false },
  bot_co_author_skipped: { render: true, persist: true, audit: false, otel: false },
  provider_discovery: { render: false, persist: true, audit: false, otel: false },
  provider_attempt: { render: true, persist: true, audit: false, otel: true },
  provider_attempt_started: { render: true, persist: true, audit: false, otel: false },
  // Daemon-origin only: this is the durable restart projection, not a second
  // rendering of a feature's rate-limit event.
  provider_suppressed: { render: false, persist: true, audit: false, otel: false },
  // Per-interval progress would flood .daemon/daemon.log; daemon status reads the ledger directly.
  provider_stream_progress: { render: false, persist: true, audit: false, otel: false },
  provider_dead_turn: { render: true, persist: true, audit: false, otel: false },
  scratch_cleanup_reclaimed: { render: true, persist: true, audit: false, otel: false },
  scratch_cleanup_retained: { render: true, persist: true, audit: false, otel: false },
  scratch_cleanup_failed: { render: true, persist: true, audit: false, otel: false },
  // Transcript lifecycle occurrences stay on the shared spine. Later tasks own
  // harvesting, retention, and reader projections; this task only persists them.
  provider_transcripts_captured: { render: false, persist: true, audit: false, otel: false },
  provider_transcripts_harvest_failed: { render: false, persist: true, audit: false, otel: false },
  provider_transcripts_retained: { render: false, persist: true, audit: false, otel: false },
  provider_transcripts_pruned: { render: false, persist: true, audit: false, otel: false },
  provider_transcripts_evicted: { render: false, persist: true, audit: false, otel: false },
  provider_transcripts_retention_failed: { render: false, persist: true, audit: false, otel: false },
  feature_usage_total: { render: true, persist: true, audit: false, otel: true, otelTrace: false },
  feature_cost_snapshot: { render: false, persist: false, audit: false, otel: true, otelTrace: false },
  provider_fallback: { render: true, persist: true, audit: false, otel: false },
  ship_validator_fallback: { render: true, persist: true, audit: false, otel: false },
  ship_validator_handoff: { render: true, persist: true, audit: false, otel: false },
  session_policy: { render: true, persist: true, audit: false, otel: false },
  step_retry: { render: true, persist: true, audit: true, otel: true },
  // Composer CLI transitions are durable in its one-writer sibling ledger;
  // no renderer, audit, or OTel projection is owned by this task.
  composer_run_started: { render: false, persist: true, audit: false, otel: false },
  composer_run_checkpointed: { render: false, persist: true, audit: false, otel: false },
  composer_run_resumed: { render: false, persist: true, audit: false, otel: false },
  composer_provider_switched: { render: false, persist: true, audit: false, otel: false },
  composer_run_handed_off: { render: false, persist: true, audit: false, otel: false },
  retry_decision: { render: false, persist: false, audit: false, otel: false },
  checkpoint_reached: { render: false, persist: true, audit: false, otel: false },
  recovery_needed: { render: false, persist: true, audit: false, otel: false },
  gate_blocked: { render: false, persist: true, audit: false, otel: false },
  tier_skip: { render: false, persist: true, audit: false, otel: false },
  config_skip: { render: false, persist: true, audit: false, otel: false },
  navigation_back: { render: true, persist: true, audit: false, otel: false },
  rate_limit: { render: true, persist: true, audit: false, otel: false },
  session_reset: { render: true, persist: true, audit: false, otel: false },
  credentials_park: { render: false, persist: true, audit: false, otel: false },
  operator_park_boundary: { render: true, persist: true, audit: false, otel: false },
  preemption_boundary: { render: true, persist: true, audit: false, otel: false },
  credentials_park_progress: { render: true, persist: true, audit: false, otel: false },
  finish_publication_transition: { render: true, persist: true, audit: false, otel: false },
  finish_publication_blocked: { render: true, persist: true, audit: false, otel: false },
  finish_publication_disposition: { render: true, persist: true, audit: false, otel: false },
  // Stack publication is durable feature telemetry. The canonical event ledger
  // is its sole reader path; later tasks own any renderer or audit projection.
  stack_member_published: { render: false, persist: true, audit: false, otel: false },
  stack_member_redrafted: { render: false, persist: true, audit: false, otel: false },
  stack_assembled: { render: false, persist: true, audit: false, otel: false },
  stack_member_lifecycle: { render: false, persist: true, audit: false, otel: false },
  stack_members_unreachable: { render: false, persist: true, audit: false, otel: false },
  stack_tip_diverged: { render: false, persist: true, audit: false, otel: false },
  feature_complete: { render: false, persist: true, audit: false, otel: true },
  dashboard_refresh: { render: false, persist: true, audit: false, otel: false },
  protected_artifact_rebaseline: { render: true, persist: true, audit: false, otel: false },
  protected_artifact_rebaseline_refused: { render: true, persist: true, audit: false, otel: false },
  protected_artifact_reseal: { render: true, persist: false, audit: true, otel: false },
  protected_artifact_reseal_refused: { render: true, persist: false, audit: true, otel: false },
  auto_heal: { render: false, persist: true, audit: false, otel: false },
  remediation_sealed_artifact_redirect: { render: true, persist: true, audit: true, otel: false },
  remediation_disposition_rejected: { render: true, persist: true, audit: true, otel: false },
  verdict_freshness: { render: true, persist: true, audit: true, otel: false },
  build_review_base: { render: true, persist: false, audit: false, otel: false },
  build_review_stale_mirage_regrade: { render: true, persist: false, audit: false, otel: false },
  build_review_repair_context: { render: false, persist: true, audit: false, otel: false },
  mode_skip: { render: false, persist: true, audit: false, otel: false },
  build_done_when_unverified: { render: false, persist: true, audit: false, otel: false },
  done_when_citation_judged: { render: false, persist: true, audit: false, otel: false },
  remediation_closure_judged: { render: false, persist: true, audit: false, otel: false },
  done_when_citation_accepted: { render: false, persist: true, audit: false, otel: false },
  build_stall: { render: true, persist: true, audit: false, otel: true },
  build_stall_stale_citation: { render: false, persist: true, audit: true, otel: false },
  build_progress: { render: true, persist: true, audit: false, otel: true },
  step_in_flight: { render: true, persist: true, audit: false, otel: false },
  build_no_progress: { render: true, persist: true, audit: false, otel: true },
  build_active_stall: { render: true, persist: true, audit: false, otel: true },
  pipeline_tail_diagnostic: { render: true, persist: true, audit: false, otel: false },
  renderer_error: { render: true, persist: true, audit: false, otel: false },
  when_skip: { render: true, persist: true, audit: false, otel: false },
  parallel_started: { render: true, persist: true, audit: false, otel: false },
  parallel_completed: { render: true, persist: true, audit: false, otel: false },
  parallel_failure: { render: false, persist: true, audit: false, otel: false },
  group_member_step: { render: false, persist: true, audit: false, otel: true },
  // A gate's verdict must outlive the run so recovery can reconstruct it from the ledger.
  gate_verdict: { render: true, persist: true, audit: true, otel: true },
  test_suite_verification: { render: true, persist: true, audit: false, otel: false },
  build_member_evidence_reused: { render: true, persist: true, audit: false, otel: false },
  build_member_evidence_recomputed: { render: true, persist: true, audit: false, otel: false },
  kickback: { render: true, persist: true, audit: true, otel: true },
  loop_halt: { render: true, persist: true, audit: true, otel: true },
  tracker_backend_unavailable: { render: true, persist: true, audit: false, otel: false },
  over_scope_decision: { render: false, persist: true, audit: false, otel: false },
  halt_marker_write_failed: { render: true, persist: true, audit: true, otel: false },
  halt_record_written: { render: true, persist: true, audit: true, otel: false },
  halt_record_write_failed: { render: true, persist: true, audit: true, otel: false },
  halt_record_push_failed: { render: true, persist: true, audit: true, otel: false },
  shipment_evidence_refused: { render: true, persist: true, audit: true, otel: false },
  loop_converged: { render: true, persist: false, audit: false, otel: false },
  rebase_noop: { render: false, persist: false, audit: false, otel: true },
  rebase_mergeable_skip: { render: true, persist: false, audit: false, otel: true },
  rebase_changed: { render: false, persist: true, audit: false, otel: true },
  step_inapplicable: { render: true, persist: true, audit: false, otel: true },
  step_inapplicable_ignored: { render: true, persist: true, audit: false, otel: true },
  step_inapplicable_refused: { render: true, persist: true, audit: false, otel: true },
  rebase_gate_reverified: { render: false, persist: false, audit: false, otel: false },
  rebase_gate_preserved: { render: false, persist: true, audit: false, otel: false },
  rebase_gate_invalidated: { render: false, persist: true, audit: false, otel: false },
  rebase_merge_audit: { render: false, persist: true, audit: false, otel: false },
  rebase_conflict_halt: { render: true, persist: true, audit: false, otel: false },
  rebase_untracked_quarantined: { render: false, persist: true, audit: false, otel: false },
  validator_residue_quarantined: { render: false, persist: true, audit: false, otel: false },
  repair_boundary_translated: { render: false, persist: true, audit: false, otel: false },
  rebase_citation_residue: { render: false, persist: true, audit: false, otel: false },
  rebase_supersession_verdict: { render: false, persist: true, audit: false, otel: false },
  rebase_resolution_stage: { render: false, persist: true, audit: false, otel: false },
  rebase_resolution_attempt: { render: false, persist: false, audit: false, otel: false },
  rebase_resolution_succeeded: { render: false, persist: false, audit: false, otel: false },
  rebase_resolution_failed: { render: false, persist: false, audit: false, otel: false },
  rebase_resolution_exhausted: { render: false, persist: false, audit: false, otel: false },
  auto_park: { render: false, persist: false, audit: false, otel: false },
  auto_park_contradiction: { render: true, persist: false, audit: false, otel: false },
  zero_work_product: { render: false, persist: false, audit: false, otel: false },
  unattributed_dispatch: { render: false, persist: false, audit: false, otel: false },
  unattributed_progress: { render: true, persist: true, audit: false, otel: false },
  build_uncommitted_work: { render: true, persist: true, audit: false, otel: false },
  // Halt closure is a durable feature occurrence.  In particular, verified
  // rebase recovery must be reconstructable after a process dies between the
  // clear and the next maintenance sweep.
  halt_cleared: { render: false, persist: true, audit: true, otel: false },
  halt_clear_authorized: { render: false, persist: true, audit: true, otel: false },
  kickback_budget_adjustment_authorized: { render: false, persist: true, audit: true, otel: false },
  ci_failed: { render: true, persist: true, audit: false, otel: false },
  shipped_pr_readiness: { render: false, persist: true, audit: false, otel: false },
  ci_repair_diagnostic: { render: true, persist: true, audit: false, otel: false },
  attribution_divergence: { render: false, persist: true, audit: false, otel: false },
  acceptance_red: { render: false, persist: true, audit: false, otel: false },
  worktree_reclaim_reclaimed: { render: true, persist: true, audit: false, otel: false },
  worktree_reclaim_retained: { render: false, persist: true, audit: false, otel: false },
  worktree_reclaim_failed: { render: true, persist: true, audit: false, otel: false },
} as const satisfies Record<ConductorEvent['type'], SinkDeclaration>;

export type OtelEventType = {
  [Type in keyof typeof EVENT_SINKS]: (typeof EVENT_SINKS)[Type]['otel'] extends true ? Type : never;
}[keyof typeof EVENT_SINKS];

/** Event types which have a daemon renderer declared by the canonical sink registry. */
export type RenderedEventType = {
  [Type in keyof typeof EVENT_SINKS]: (typeof EVENT_SINKS)[Type]['render'] extends true ? Type : never;
}[keyof typeof EVENT_SINKS];

export type OtelTracedEventType = {
  [Type in OtelEventType]: (typeof EVENT_SINKS)[Type] extends { readonly otelTrace: false } ? never : Type;
}[OtelEventType];

function eventTypesFor(sink: keyof Omit<SinkDeclaration, 'otelTrace'>): ConductorEvent['type'][] {
  return (Object.keys(EVENT_SINKS) as ConductorEvent['type'][]).filter((type) => EVENT_SINKS[type][sink]);
}

export function persistedEventTypes(): ConductorEvent['type'][] {
  return eventTypesFor('persist');
}

export function auditedEventTypes(): ConductorEvent['type'][] {
  return eventTypesFor('audit');
}

export function renderedEventTypes(): ConductorEvent['type'][] {
  return eventTypesFor('render');
}

type RenderedSessionOccurrence = Extract<
  ConductorEvent,
  | { type: 'session_command_refused' }
  | { type: 'github_bypass_attempt' }
  | { type: 'github_bypass_result' }
  | { type: 'github_possible_bypass' }
  | { type: 'session_event_delivery_diagnostic' }
>;

const SESSION_OCCURRENCE_TYPES: readonly RenderedSessionOccurrence['type'][] = [
  'session_command_refused',
  'github_bypass_attempt',
  'github_bypass_result',
  'github_possible_bypass',
  'session_event_delivery_diagnostic',
];

/**
 * The session occurrence subset of the render registry. Recovery dispatches
 * subscribe through this projection rather than maintaining a second list,
 * so a declared renderable occurrence cannot disappear from their daemon log.
 */
export function renderedSessionOccurrenceTypes(): RenderedSessionOccurrence['type'][] {
  return renderedEventTypes().filter((type): type is RenderedSessionOccurrence['type'] =>
    (SESSION_OCCURRENCE_TYPES as readonly ConductorEvent['type'][]).includes(type),
  );
}

/** One operator line for a captured or delivered fallback-validator handoff. */
export function describeShipValidatorHandoff(
  event: Extract<ConductorEvent, { type: 'ship_validator_handoff' }>,
): string {
  if (event.phase === 'captured') {
    return `SHIP validator ${event.step} edits captured for BUILD as handoff ${event.handoffId}`;
  }
  const owner = event.host === undefined ? 'the feature BUILD' : `child ${event.host} in round ${event.roundId}`;
  return `SHIP validator handoff ${event.handoffId} delivered to ${owner}`;
}

/**
 * Render the closed, producer-sanitized fields of a managed-session occurrence.
 * A local CLI outcome is deliberately not represented as remote-state proof.
 */
export function formatSessionOccurrence(event: RenderedSessionOccurrence): string {
  const scope = event.scope.kind === 'feature' ? `feature ${event.scope.featureSlug}` : 'project';
  const source = `${scope}; provider ${event.provider}; dispatch ${event.dispatchId}; event ${event.eventId}`;
  switch (event.type) {
    case 'session_command_refused':
      return `managed session command refused: ${event.subcommand} (${source})`;
    case 'github_bypass_attempt':
      return `GitHub bypass attempt: ${event.operation} (${source})`;
    case 'github_bypass_result':
      return `GitHub bypass result: local CLI ${event.outcome}; remote outcome unverified (attempt ${event.attemptId}; ${source})`;
    case 'github_possible_bypass':
      return `possible bypass: ${event.operation} (${source})`;
    case 'session_event_delivery_diagnostic':
      return `session event delivery diagnostic: ${event.code} (${source})`;
  }
}

export function otelEventTypes(): OtelEventType[] {
  return eventTypesFor('otel') as OtelEventType[];
}

/** Visualizer subscriptions; metrics-only events remain covered by MetricsListener. */
export function otelTracedEventTypes(): OtelTracedEventType[] {
  return otelEventTypes().filter((type): type is OtelTracedEventType => {
    const declaration = EVENT_SINKS[type];
    return !('otelTrace' in declaration && declaration.otelTrace === false);
  });
}
