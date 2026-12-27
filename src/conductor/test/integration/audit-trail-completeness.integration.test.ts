// Covers: task:1, task:2, task:3, task:4, task:5, task:6, task:9, task:11, task:15
// ─────────────────────────────────────────────────────────────────────────────
// RED acceptance specs for "Every executed step leaves positive evidence —
// including non-verdict steps" (Story 3,
// .docs/stories/audit-trail-write-completeness.md).
//
// `src/conductor/src/engine/audit-trail.ts` (`AuditTrailWriter`) does not exist
// yet — every test below dynamically imports it so a missing module RREDs only
// that test with "Cannot find module" (the correct pre-implementation RED; a
// top-level static import would instead fail the whole file at collection,
// which writing-system-tests §6 disallows as a RED substitute).
//
// These specs drive the REAL `Conductor` engine (`src/engine/conductor.ts`)
// through a full multi-step run — the "executed ⊆ recorded" invariant is a
// property of a whole run, not any single mapped-event unit test, so it
// belongs at this acceptance layer per §3a (2+ steps/operations in sequence).
// Per-event-type mapping content (gate_pass/gate_fail fields, kickback cause,
// retry attempt/reason) is unit-covered in the writer's own test suite
// (audit-trail.test.ts, plan tasks 1–12) and is NOT re-asserted here.
// ─────────────────────────────────────────────────────────────────────────────

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { Conductor } from '../../src/engine/conductor.js';
import type { StepRunner, StepRunResult } from '../../src/engine/conductor.js';
import type { StepName, ConductState, ConductorEvent } from '../../src/types/index.js';
import { EVENT_SINKS, auditedEventTypes, persistedEventTypes } from '../../src/engine/event-sinks.js';
import { parseChildId } from '../../src/engine/child-context.js';
import type { EngineVersionId } from '../../src/engine/engine-version-id.js';
import { parseCommitSha, parseRefName, type RestackOpId } from '../../src/engine/restack/restack-types.js';
import { parseRoundId } from '../../src/engine/routing/route-types.js';
import { writeState } from '../../src/engine/state.js';
import { toProviderId } from '../../src/execution/provider-catalog.js';

/**
 * Compile-time drift guard (writing-system-tests §3 / plan Task 18(b)):
 * a `Record` keyed by every literal of `ConductorEvent['type']` — TypeScript
 * fails to compile this file if the union in `src/types/events.ts` grows a
 * new member without a classification being added here. The event-sinks
 * registry is the subscription authority; this independent total
 * classification remains useful because the test notices when the writer's
 * observed behavior disagrees with the intended audit disposition.
 *
 * 'friction-mapped'      — ADR 2026-07-07 lists this as a friction event the
 *                           writer allowlists; the fixture below MUST produce
 *                           a record.
 * 'not-audited-by-design' — UI-only, transport-only, or out-of-ADR-scope
 *                           (e.g. tier/config/mode/when skips deliberately
 *                           leave zero audit records per the "skipped ⇒
 *                           absent" invariant); the fixture below MUST NOT
 *                           produce a record.
 */
type AuditedEventType = Exclude<ConductorEvent['type'], 'containment_check_unresolved'>;

const EVENT_TYPE_CLASSIFICATION: Record<AuditedEventType, 'friction-mapped' | 'not-audited-by-design'> = {
  // BUILD command outcomes are durable operational telemetry, not audit findings.
  build_command_settled: 'not-audited-by-design',
  // Detailed PRD-audit evidence is persisted in the lap-history artifact, not the audit trail.
  prd_audit_lap_recorded: 'not-audited-by-design',
  // Review-history refusals and restarts are persisted spine records; the
  // durable authority is the review-admission ref, not the audit trail.
  review_history_unavailable: 'not-audited-by-design',
  review_history_restarted: 'not-audited-by-design',
  otel_spool_drop: 'not-audited-by-design',
  otel_spool_backlog: 'not-audited-by-design',
  daemon_backlog_snapshot: 'not-audited-by-design',
  daemon_memory_sample: 'not-audited-by-design',
  process_death_attributed: 'not-audited-by-design',
  daemon_heap_dump_written: 'not-audited-by-design',
  daemon_exited: 'not-audited-by-design',
  daemon_maintenance_phase: 'not-audited-by-design',
  executor_started: 'not-audited-by-design',
  executor_protocol_mismatch: 'not-audited-by-design',
  feature_dispatch_started: 'not-audited-by-design',
  feature_dispatch_ended: 'not-audited-by-design',
  feature_shipped: 'not-audited-by-design',
  monitor_item_offered: 'not-audited-by-design',
  monitor_session_opened: 'not-audited-by-design',
  monitor_item_deferred: 'not-audited-by-design',
  monitor_session_ended: 'not-audited-by-design',
  intake_inbound_sanitized: 'not-audited-by-design',
  intake_overlap_checked: 'not-audited-by-design',
  // Command rejection telemetry is persisted but has no audit-trail projection.
  land_gate_rejected: 'not-audited-by-design',
  land_dependency_decided: 'not-audited-by-design',
  feature_artifacts_registered: 'not-audited-by-design',
  dependency_drift_swept: 'not-audited-by-design',
  project_setup: 'not-audited-by-design',
  memory_setup: 'not-audited-by-design',
  setup_repair: 'not-audited-by-design',
  plan_review_dispatched: 'not-audited-by-design',
  plan_review_completed: 'not-audited-by-design',
  plan_review_finding_accepted: 'not-audited-by-design',
  // Per-child transitions remain in the durable event spine but are not
  // audit-trail friction records (event-sinks declares audit: false).
  child_started: 'not-audited-by-design',
  child_closed: 'not-audited-by-design',
  child_switched: 'not-audited-by-design',
  rebase_skipped_for_stack: 'not-audited-by-design',
  restack_planned: 'not-audited-by-design',
  restack_applied: 'not-audited-by-design',
  restack_conflict: 'not-audited-by-design',
  restack_resolution: 'not-audited-by-design',
  restack_decision: 'not-audited-by-design',
  restack_refused: 'not-audited-by-design',
  restack_recovered: 'not-audited-by-design',
  push_lease_refused: 'not-audited-by-design',
  config_deprecated_key: 'not-audited-by-design',
  build_review_read_only_capability: 'not-audited-by-design',
  contained_live_checkout_drift: 'not-audited-by-design',
  self_host_dispatch_admission: 'not-audited-by-design',
  self_host_containment_verdict: 'not-audited-by-design',
  self_host_boundary_fingerprint: 'not-audited-by-design',
  build_review_rubric_started: 'not-audited-by-design',
  build_review_policy_resolved: 'friction-mapped',
  build_review_policy_failed: 'friction-mapped',
  build_review_rubric_prompt: 'not-audited-by-design',
  build_review_rubric_result: 'not-audited-by-design',
  build_review_rubric_skipped: 'not-audited-by-design',
  build_review_review_scope: 'not-audited-by-design',
  build_review_cache_hit: 'friction-mapped',
  build_review_scope_summary: 'not-audited-by-design',
  build_review_cache_discarded: 'friction-mapped',
  build_review_rubric_infrastructure_failure: 'not-audited-by-design',
  build_review_scope_incomplete: 'not-audited-by-design',
  build_review_mechanical_allowance_exhausted: 'not-audited-by-design',
  build_review_disposition_accepted: 'not-audited-by-design',
  build_review_reduced_coverage_accepted: 'not-audited-by-design',
  build_review_disposition_refused: 'not-audited-by-design',
  build_review_disposition_version_invalidated: 'friction-mapped',
  build_review_outer_verdict: 'not-audited-by-design',
  remediation_adjudication_started: 'not-audited-by-design',
  remediation_adjudication_completed: 'not-audited-by-design',
  remediation_adjudication_failed: 'not-audited-by-design',
  build_review_acceptance_carried: 'not-audited-by-design',
  remediation_case_operator_resolved: 'not-audited-by-design',
  remediation_case_reconciled: 'not-audited-by-design',
  as_built_finding_reconciled: 'not-audited-by-design',
  remediation_case_refuted: 'friction-mapped',
  prd_widening_reconciled: 'not-audited-by-design',
  prd_policy_finding_observed: 'not-audited-by-design',
  remediation_effect_reserved: 'not-audited-by-design',
  remediation_effect_applied: 'not-audited-by-design',
  remediation_effect_failed: 'not-audited-by-design',
  remediation_semantic_repeat_halt: 'not-audited-by-design',
  build_review_stale_aggregate: 'not-audited-by-design',
  step_started: 'not-audited-by-design',
  step_completed: 'friction-mapped', // positive evidence (gate_pass) when no verdict already recorded
  step_failed: 'not-audited-by-design', // superseded by step_retry / gate_verdict on the same step
  step_interrupted: 'not-audited-by-design', // catchable shutdown has no independent friction record
  // adr-2026-08-24 D3 declares the refusal audited at introduction, and its
  // sink registry entry carries `audit: true` — the declaration and the writer
  // must agree.
  step_refused: 'friction-mapped',
  step_status_write_refused: 'friction-mapped',
  // Ownership refusals remain durable in the event ledger and terminal, but
  // are deliberately outside the audit-trail friction vocabulary.
  github_operation_refused: 'not-audited-by-design',
  github_operation_failed: 'not-audited-by-design',
  session_command_refused: 'not-audited-by-design',
  github_bypass_attempt: 'not-audited-by-design',
  github_bypass_result: 'not-audited-by-design',
  github_possible_bypass: 'not-audited-by-design',
  session_event_delivery_diagnostic: 'not-audited-by-design',
  github_write_credential_fallback: 'not-audited-by-design',
  bot_co_author_skipped: 'not-audited-by-design',
  provider_discovery: 'not-audited-by-design',
  provider_attempt: 'not-audited-by-design',
  provider_attempt_started: 'not-audited-by-design',
  provider_dead_turn: 'not-audited-by-design',
  // Daemon-only suppression durability is not an operator-friction record.
  provider_suppressed: 'not-audited-by-design',
  provider_stream_progress: 'not-audited-by-design',
  scratch_cleanup_reclaimed: 'not-audited-by-design',
  scratch_cleanup_retained: 'not-audited-by-design',
  scratch_cleanup_failed: 'not-audited-by-design',
  worktree_reclaim_reclaimed: 'not-audited-by-design',
  worktree_reclaim_retained: 'not-audited-by-design',
  worktree_reclaim_failed: 'not-audited-by-design',
  // Whole-feature cost telemetry: durable in events.jsonl, but it describes no
  // friction — it is a summation of dispatches already mapped elsewhere.
  feature_usage_total: 'not-audited-by-design',
  feature_cost_snapshot: 'not-audited-by-design',
  provider_fallback: 'not-audited-by-design',
  session_policy: 'not-audited-by-design',
  ship_validator_fallback: 'not-audited-by-design',
  ship_validator_handoff: 'not-audited-by-design',
  // Composer CLI transitions persist in the event spine but are outside the
  // audit-trail friction vocabulary (EVENT_SINKS declares audit: false).
  composer_run_started: 'not-audited-by-design',
  composer_run_checkpointed: 'not-audited-by-design',
  composer_run_resumed: 'not-audited-by-design',
  composer_provider_switched: 'not-audited-by-design',
  composer_run_handed_off: 'not-audited-by-design',
  step_retry: 'friction-mapped',
  retry_decision: 'not-audited-by-design',
  checkpoint_reached: 'not-audited-by-design',
  recovery_needed: 'not-audited-by-design',
  gate_blocked: 'not-audited-by-design',
  tier_skip: 'not-audited-by-design', // skipped steps must have zero records
  config_skip: 'not-audited-by-design', // skipped steps must have zero records
  navigation_back: 'not-audited-by-design',
  rate_limit: 'not-audited-by-design',
  session_reset: 'not-audited-by-design',
  credentials_park: 'not-audited-by-design',
  // Durable event-log telemetry, deliberately outside the tested event schema.
  credentials_park_progress: 'not-audited-by-design',
  finish_publication_transition: 'not-audited-by-design',
  finish_publication_blocked: 'not-audited-by-design',
  finish_publication_disposition: 'not-audited-by-design',
  feature_complete: 'not-audited-by-design',
  dashboard_refresh: 'not-audited-by-design',
  protected_artifact_rebaseline: 'not-audited-by-design',
  protected_artifact_rebaseline_refused: 'not-audited-by-design',
  // Operator-initiated reseals and refusals are auditable friction events.
  protected_artifact_reseal: 'friction-mapped',
  protected_artifact_reseal_refused: 'friction-mapped',
  auto_heal: 'not-audited-by-design',
  remediation_sealed_artifact_redirect: 'not-audited-by-design',
  remediation_disposition_rejected: 'friction-mapped',
  verdict_freshness: 'friction-mapped',
  build_review_base: 'not-audited-by-design',
  build_review_stale_mirage_regrade: 'not-audited-by-design',
  build_review_repair_context: 'not-audited-by-design',
  mode_skip: 'not-audited-by-design', // skipped steps must have zero records
  build_stall: 'not-audited-by-design',
  build_stall_stale_citation: 'friction-mapped',
  build_progress: 'not-audited-by-design',
  step_in_flight: 'not-audited-by-design',
  build_no_progress: 'not-audited-by-design',
  pipeline_tail_diagnostic: 'not-audited-by-design',
  renderer_error: 'not-audited-by-design',
  when_skip: 'not-audited-by-design', // skipped steps must have zero records
  parallel_started: 'not-audited-by-design',
  parallel_completed: 'not-audited-by-design',
  parallel_failure: 'not-audited-by-design',
  group_member_step: 'not-audited-by-design',
  gate_verdict: 'friction-mapped',
  test_suite_verification: 'not-audited-by-design',
  build_member_evidence_reused: 'not-audited-by-design',
  build_member_evidence_recomputed: 'not-audited-by-design',
  kickback: 'friction-mapped',
  loop_halt: 'friction-mapped',
  tracker_backend_unavailable: 'not-audited-by-design',
  over_scope_decision: 'not-audited-by-design',
  halt_marker_write_failed: 'friction-mapped',
  halt_record_written: 'friction-mapped',
  halt_record_write_failed: 'friction-mapped',
  halt_record_push_failed: 'friction-mapped',
  shipment_evidence_refused: 'friction-mapped',
  loop_converged: 'not-audited-by-design',
  rebase_noop: 'not-audited-by-design',
  rebase_mergeable_skip: 'not-audited-by-design',
  rebase_changed: 'not-audited-by-design',
  rebase_gate_reverified: 'not-audited-by-design',
  rebase_gate_preserved: 'not-audited-by-design',
  rebase_regrade_judged: 'not-audited-by-design',
  rebase_gate_invalidated: 'not-audited-by-design',
  rebase_conflict_halt: 'not-audited-by-design',
  rebase_merge_audit: 'not-audited-by-design',
  rebase_untracked_quarantined: 'not-audited-by-design',
  validator_residue_quarantined: 'not-audited-by-design',
  repair_boundary_translated: 'not-audited-by-design',
  rebase_citation_residue: 'not-audited-by-design',
  rebase_supersession_verdict: 'not-audited-by-design',
  rebase_resolution_stage: 'not-audited-by-design',
  rebase_resolution_attempt: 'not-audited-by-design',
  rebase_resolution_succeeded: 'not-audited-by-design',
  rebase_resolution_failed: 'not-audited-by-design',
  rebase_resolution_exhausted: 'not-audited-by-design',
  auto_park: 'not-audited-by-design',
  operator_park_boundary: 'not-audited-by-design',
  preemption_boundary: 'not-audited-by-design',
  auto_park_contradiction: 'not-audited-by-design',
  zero_work_product: 'not-audited-by-design',
  unattributed_dispatch: 'not-audited-by-design',
  // Retry-loop liveness telemetry: the attempt it describes is already
  // friction-mapped via `step_retry`, so it writes no record of its own.
  unattributed_progress: 'not-audited-by-design',
  build_uncommitted_work: 'not-audited-by-design',
  halt_cleared: 'friction-mapped',
  halt_clear_authorized: 'friction-mapped',
  kickback_budget_adjustment_authorized: 'friction-mapped',
  operator_rewind: 'friction-mapped',
  plan_growth: 'not-audited-by-design',
  ci_failed: 'not-audited-by-design',
  shipped_pr_readiness: 'not-audited-by-design',
  ci_repair_diagnostic: 'not-audited-by-design',
  attribution_divergence: 'not-audited-by-design',
  acceptance_red: 'not-audited-by-design',
  step_inapplicable: 'not-audited-by-design',
  step_inapplicable_ignored: 'not-audited-by-design',
  step_inapplicable_refused: 'not-audited-by-design',
  build_active_stall: 'not-audited-by-design',
  build_done_when_unverified: 'not-audited-by-design',
  decide_artifacts_pruned: 'not-audited-by-design',
  done_when_citation_judged: 'not-audited-by-design',
  remediation_closure_judged: 'not-audited-by-design',
  done_when_citation_accepted: 'not-audited-by-design',
  remediation_routed: 'not-audited-by-design',
  remediation_rerouted: 'not-audited-by-design',
  routed_repair_phase: 'not-audited-by-design',
  routing_rounds_stalled: 'not-audited-by-design',
  operator_round: 'not-audited-by-design',
  routing_round_superseded: 'not-audited-by-design',
  child_revalidated: 'not-audited-by-design',
  // Stack-publication occurrences persist on the spine but are not audited (event-sinks audit: false).
  stack_member_published: 'not-audited-by-design',
  stack_member_redrafted: 'not-audited-by-design',
  stack_assembled: 'not-audited-by-design',
  stack_member_lifecycle: 'not-audited-by-design',
  stack_members_unreachable: 'not-audited-by-design',
  stack_tip_diverged: 'not-audited-by-design',
  provider_transcripts_captured: 'not-audited-by-design',
  provider_transcripts_harvest_failed: 'not-audited-by-design',
  provider_transcripts_retained: 'not-audited-by-design',
  provider_transcripts_pruned: 'not-audited-by-design',
  provider_transcripts_evicted: 'not-audited-by-design',
  provider_transcripts_retention_failed: 'not-audited-by-design',
};

it('classifies remediation-closure judgements as intentionally outside the audit trail', () => {
  expect(EVENT_TYPE_CLASSIFICATION.remediation_closure_judged).toBe('not-audited-by-design');
});

/** One minimally-valid fixture per `ConductorEvent` member, keyed by type. */
const EVENT_FIXTURES: { [K in ConductorEvent['type']]: Extract<ConductorEvent, { type: K }> } = {
  build_command_settled: {
    type: 'build_command_settled',
    name: 'formatter',
    outcome: 'unchanged',
  },
  prd_audit_lap_recorded: {
    type: 'prd_audit_lap_recorded',
    step: 'prd_audit',
    attemptId: 'attempt-1',
    lap: 1,
    cause: 'verdict',
    findings: 0,
    byGrade: { FIXABLE: 0, PLAN_GAP: 0, OVER_SCOPE: 0 },
    byDisposition: { none: 0, record: 0, accept: 0, refuse: 0 },
  },
  review_history_unavailable: {
    type: 'review_history_unavailable',
    feature: 'demo',
    gate: 'prd_audit',
    source: 'history',
    cause: 'missing',
    generation: 2,
    fault: 'rh-0123456789abcdef',
    recovery: 'restore .pipeline/prd-audit-history.json',
  },
  review_history_restarted: {
    type: 'review_history_restarted',
    feature: 'demo',
    gate: 'prd_audit',
    generation: 3,
    actor: 'operator@example.test',
    rationale: 'history lost',
    fault: 'rh-0123456789abcdef',
  },
  otel_spool_drop: {
    type: 'otel_spool_drop',
    signal: 'traces',
    reason: 'rejected',
    batches: 1,
    items: 1,
  },
  otel_spool_backlog: {
    type: 'otel_spool_backlog',
    signal: 'metrics',
    files: 1,
    bytes: 1,
    oldestAgeMs: 0,
    lastFailureClass: 'network',
  },
  daemon_backlog_snapshot: {
    type: 'daemon_backlog_snapshot',
    counts: { eligible: 0, waiting: 0, blocked: 0, gated: 0, parked: 0 },
    oldestAgeSeconds: {},
    slots: { busy: 0, free: 1 },
    inFlight: [],
    blocked: { paused: false, build_auth_missing: false, gh_version: false, episode_active: false },
    pollDurationMs: 1,
  },
  daemon_memory_sample: {
    type: 'daemon_memory_sample',
    rss: 1,
    heapUsed: 1,
    heapTotal: 1,
    external: 1,
    slug: 'feature',
    step: 'build',
    boundary: 'started',
    pid: 1,
    dispatchSeq: 1,
  },
  process_death_attributed: {
    type: 'process_death_attributed',
    process: 'executor-child',
    pid: 1,
    slug: 'feature',
    signal: 'SIGKILL',
    cause: 'oom-kill',
    killer: 'kernel',
  },
  daemon_heap_dump_written: {
    type: 'daemon_heap_dump_written',
    path: '/tmp/heap.heapsnapshot',
    bytes: 1,
    rss: 1,
    pid: 1,
  },
  daemon_exited: {
    type: 'daemon_exited',
    pid: 1,
    code: 0,
    signal: null,
    at: '2026-09-23T00:00:00.000Z',
  },
  daemon_maintenance_phase: {
    type: 'daemon_maintenance_phase',
    phase: 'startup-refresh',
    durationMs: 1,
    outcome: 'completed',
  },
  executor_started: {
    type: 'executor_started',
    slug: 'feature',
    engineVersionId: '20261019T120000Z-aaaaaaaaaaaa' as EngineVersionId,
    protocolVersion: 1,
    supervisorEngineVersionId: '20261019T120000Z-bbbbbbbbbbbb' as EngineVersionId,
  },
  executor_protocol_mismatch: {
    type: 'executor_protocol_mismatch',
    slug: 'feature',
    engineVersionId: '20261019T120000Z-aaaaaaaaaaaa',
    expectedProtocolVersion: 1,
    actualProtocolVersion: 2,
    reason: 'protocol mismatch',
    restartRequested: false,
  },
  feature_dispatch_started: { type: 'feature_dispatch_started', slug: 'feature', kind: 'initial' },
  feature_dispatch_ended: { type: 'feature_dispatch_ended', slug: 'feature', outcome: 'complete' },
  feature_shipped: { type: 'feature_shipped', slug: 'feature', active: { state: 'unavailable' } },
  monitor_item_offered: { type: 'monitor_item_offered', project: '/projects/alpha', feature: 'feature' },
  monitor_session_opened: { type: 'monitor_session_opened', project: '/projects/alpha', feature: 'feature' },
  monitor_item_deferred: { type: 'monitor_item_deferred', project: '/projects/alpha', feature: 'feature' },
  monitor_session_ended: { type: 'monitor_session_ended', project: '/projects/alpha', feature: 'feature' },
  ci_repair_diagnostic: {
    type: 'ci_repair_diagnostic',
    prUrl: 'https://github.com/acme/widget/pull/1',
    slug: 'widget',
    stage: 'execution',
    reason: 'unknown',
    disposition: 'failed',
    provider: 'codex',
  },
  intake_inbound_sanitized: {
    type: 'intake_inbound_sanitized',
    sourceRef: 'owner/repo#12',
    neutralizations: [{ category: 'agent-directive', count: 1 }],
    digest: 'a'.repeat(64),
  },
  intake_overlap_checked: {
    type: 'intake_overlap_checked',
    repository: 'owner/repo',
    outcome: 'proceeded',
    suggested: [],
    accepted: [],
    declined: [],
    undecided: [],
    advisoryCount: 0,
    skipped: [],
  },
  land_gate_rejected: {
    type: 'land_gate_rejected',
    gate: 'stories-not-approved',
    reason: 'stories artifact is not approved',
    project: 'alpha',
    worktreePath: '/tmp/alpha-worktree',
  },
  land_dependency_decided: {
    type: 'land_dependency_decided',
    repository: 'owner/repo',
    sourceRef: 'owner/repo#1',
    proposals: [],
    accepted: [],
    declined: [],
    skipped: null,
    writes: [],
  },
  feature_artifacts_registered: {
    type: 'feature_artifacts_registered',
    slug: 'feature',
    added: [],
  },
  dependency_drift_swept: {
    type: 'dependency_drift_swept',
    repository: 'owner/repo',
    status: 'swept',
    unlinked: [],
    stale: [],
    cycles: [],
    contradictions: [],
    indeterminate: [],
  },
  project_setup: { type: 'project_setup', ran: false, reason: 'marker-valid' },
  memory_setup: { type: 'memory_setup', before: 'absent', canonical: true },
  setup_repair: {
    type: 'setup_repair',
    disposition: 'engine-committed',
    preservedPaths: [],
  },
  plan_review_dispatched: {
    type: 'plan_review_dispatched',
    round: 1,
    reviewerProvider: 'codex',
    independence: 'cross-provider',
  },
  plan_review_completed: {
    type: 'plan_review_completed',
    round: 1,
    reviewerProvider: 'codex',
    independence: 'cross-provider',
    blockingCount: 1,
    significantCount: 2,
    advisoryCount: 3,
  },
  plan_review_finding_accepted: {
    type: 'plan_review_finding_accepted',
    findingId: 'finding-1',
    reason: 'accepted with operator rationale',
  },
  child_started: { type: 'child_started', child: parseChildId(1)!, position: 1, branch: 'feat/c1/feature' },
  child_closed: {
    type: 'child_closed',
    child: parseChildId(1)!,
    position: 1,
    branch: 'feat/c1/feature',
    tip: 'a'.repeat(40),
  },
  child_switched: { type: 'child_switched', from: 1, to: 2, position: 2, branch: 'feat/c2/feature' },
  rebase_skipped_for_stack: { type: 'rebase_skipped_for_stack', child: parseChildId(1)!, reason: 'intermediate child' },
  restack_planned: {
    type: 'restack_planned',
    opId: 'restack-1' as RestackOpId,
    cause: 'base-refresh',
    children: [parseChildId(1)!],
  },
  restack_applied: {
    type: 'restack_applied',
    opId: 'restack-1' as RestackOpId,
    cause: 'base-refresh',
    child: parseChildId(1)!,
    oldTip: parseCommitSha('a'.repeat(40))!,
    newTip: parseCommitSha('b'.repeat(40))!,
    wouldInvalidate: ['build_review'],
    parentOverlapPaths: ['src/feature.ts'],
    adaptedPaths: [],
  },
  restack_conflict: {
    type: 'restack_conflict',
    opId: 'restack-1' as RestackOpId,
    child: parseChildId(1)!,
    commit: parseCommitSha('c'.repeat(40))!,
    paths: ['src/feature.ts'],
  },
  restack_resolution: {
    type: 'restack_resolution',
    opId: 'restack-1' as RestackOpId,
    child: parseChildId(1)!,
    action: 'recorded',
    tip: parseCommitSha('d'.repeat(40))!,
    operator: 'operator',
  },
  restack_decision: {
    type: 'restack_decision',
    opId: 'restack-1' as RestackOpId,
    child: parseChildId(1)!,
    action: 'recorded',
    commit: parseCommitSha('e'.repeat(40))!,
    paths: ['src/feature.ts'],
    operator: 'operator',
  },
  restack_refused: {
    type: 'restack_refused',
    reason: 'dirty-overlap',
    child: parseChildId(1)!,
    detail: 'src/feature.ts',
  },
  restack_recovered: { type: 'restack_recovered', opId: 'restack-1' as RestackOpId, fromState: 'ready' },
  push_lease_refused: {
    type: 'push_lease_refused',
    ref: parseRefName('refs/heads/feat/daemon-feature')!,
    expected: parseCommitSha('d'.repeat(40))!,
    actual: parseCommitSha('e'.repeat(40))!,
  },
  config_deprecated_key: {
    type: 'config_deprecated_key',
    key: 'build_review.rubrics.scope',
    adr: 'adr-2026-08-22-build-review-opt-in-rubric-container',
  },
  build_review_read_only_capability: {
    type: 'build_review_read_only_capability',
    provider: 'codex',
    platform: 'linux',
    status: 'unavailable',
    reason: 'probe write was not refused',
  },
  contained_live_checkout_drift: {
    type: 'contained_live_checkout_drift',
    evidence: 'live root read-only; worktree writable',
    attribution: 'concurrent-operator',
    summary: '1 added, 0 removed, 0 changed: added operator-edit.txt',
  },
  self_host_dispatch_admission: { type: 'self_host_dispatch_admission', step: 'build', state: 'queued' },
  self_host_containment_verdict: {
    type: 'self_host_containment_verdict',
    contained: true,
    evidence: 'live root read-only; worktree writable',
  },
  self_host_boundary_fingerprint: {
    type: 'self_host_boundary_fingerprint',
    surfaces: [{ label: 'live checkout', elapsedMs: 1, fileCount: 1 }],
  },
  containment_check_unresolved: {
    type: 'containment_check_unresolved',
    failure: 'evaluation-failed',
    taskId: '1',
    ts: 1755300000000,
  },
  build_review_rubric_started: { type: 'build_review_rubric_started', rubric: 'scope', lapId: 'lap-1' },
  build_review_policy_resolved: {
    type: 'build_review_policy_resolved',
    rubric: 'portable',
    lapId: 'lap-1',
    provider: 'codex',
    source: 'plugin',
    pluginId: 'portable-suite',
    bundleDigest: `sha256:${'a'.repeat(64)}`,
    provenance: {
      inputDigest: `sha256:${'b'.repeat(64)}`,
      candidate: { provider: 'codex', model: 'gpt-5.6-sol', effort: 'medium' },
      plugin: { id: 'portable-suite', version: '1.0.0' },
    },
  },
  build_review_policy_failed: {
    type: 'build_review_policy_failed',
    rubric: 'portable',
    lapId: 'lap-1',
    provider: 'codex',
    stage: 'capture',
    reason: 'criteria bundle unavailable',
    provenance: {
      inputDigest: `sha256:${'b'.repeat(64)}`,
      candidate: { provider: 'codex', model: 'gpt-5.6-sol', effort: 'medium' },
    },
  },
  build_review_rubric_prompt: {
    type: 'build_review_rubric_prompt',
    rubric: 'scope',
    lapId: 'lap-1',
    promptBytes: 4096,
  },
  build_review_rubric_result: { type: 'build_review_rubric_result', rubric: 'scope', lapId: 'lap-1', verdict: 'FAIL' },
  build_review_rubric_skipped: {
    type: 'build_review_rubric_skipped',
    rubric: 'scope',
    lapId: 'lap-1',
    reason: 'disabled',
  },
  build_review_review_scope: {
    type: 'build_review_review_scope',
    rubric: 'scope',
    lapId: 'lap-1',
    mode: 'full',
    reason: 'first-lap',
    deltaHunkCount: 0,
    settledHunkCount: 0,
  },
  build_review_cache_hit: { type: 'build_review_cache_hit', rubric: 'scope', lapId: 'lap-1' },
  build_review_scope_summary: {
    type: 'build_review_scope_summary',
    rubric: 'testQuality',
    lapId: 'lap-1',
    establishedTargetCount: 2,
    candidateCount: 1,
    unresolvedReasons: ['uncertain-association'],
  },
  build_review_cache_discarded: {
    type: 'build_review_cache_discarded',
    rubric: 'testQuality',
    lapId: 'lap-1',
    reason: 'engine-version-mismatch',
    cachedEngineStamp: 'aaaaaaaaaaaa',
    currentEngineStamp: 'bbbbbbbbbbbb',
  },
  build_review_rubric_infrastructure_failure: {
    type: 'build_review_rubric_infrastructure_failure',
    rubric: 'scope',
    lapId: 'lap-1',
    reason: 'provider-error',
  },
  build_review_scope_incomplete: {
    type: 'build_review_scope_incomplete',
    rubric: 'testQuality',
    lapId: 'lap-1',
    candidates: [
      {
        candidateId: 'candidate:fixture',
        sourceRegion: {
          path: 'test/fixture.test.ts',
          startLine: 1,
          endLine: 1,
          contentHash: 'sha256:fixture',
          display: 'fixture',
        },
        obligationReferences: ['story:S6.1'],
        missingEvidenceReason: 'association is ambiguous',
      },
    ],
  },
  build_review_mechanical_allowance_exhausted: {
    type: 'build_review_mechanical_allowance_exhausted',
    lapId: 'lap-1',
    rubric: 'scope',
    reason: 'provider-error',
    consumed: 3,
    allowance: 3,
  },
  build_review_disposition_accepted: {
    type: 'build_review_disposition_accepted',
    feature: 'feature',
    lapId: 'lap-1',
    findingId: 'sha256:x',
    operator: 'operator',
  },
  build_review_reduced_coverage_accepted: {
    type: 'build_review_reduced_coverage_accepted',
    feature: 'feature',
    lapId: 'lap-1',
    rubric: 'scope',
    reason: 'provider-error',
    operator: 'operator',
  },
  build_review_disposition_refused: { type: 'build_review_disposition_refused', feature: 'feature', reason: 'non-tty' },
  build_review_disposition_version_invalidated: {
    type: 'build_review_disposition_version_invalidated',
    feature: 'feature',
    findingId: 'sha256:x',
    rubric: 'scope',
    contractVersion: 'v1',
  },
  build_review_outer_verdict: {
    type: 'build_review_outer_verdict',
    lapId: 'lap-1',
    rawVerdict: 'FAIL',
    effectiveVerdict: 'PASS',
  },
  remediation_adjudication_started: {
    type: 'remediation_adjudication_started',
    domain: 'build_review',
    lapId: 'lap-1',
  },
  remediation_adjudication_completed: {
    type: 'remediation_adjudication_completed',
    domain: 'build_review',
    lapId: 'lap-1',
    caseIds: ['case-1'],
    effectIds: ['effect-1'],
  },
  remediation_adjudication_failed: {
    type: 'remediation_adjudication_failed',
    domain: 'build_review',
    lapId: 'lap-1',
    reason: 'invalid-result',
  },
  build_review_acceptance_carried: {
    type: 'build_review_acceptance_carried',
    eventId: 'carried-1',
    feature: 'feature',
    lapId: 'lap-1',
    sourceId: 'testQuality:finding-1',
    caseId: 'case-1',
    originSourceIds: ['testQuality:finding-0'],
    originLapIds: ['lap-0'],
  },
  remediation_case_operator_resolved: {
    type: 'remediation_case_operator_resolved',
    eventId: 'operator-resolved-1',
    feature: 'feature',
    caseId: 'case-1',
    sourceIds: ['testQuality:finding-1'],
  },
  remediation_case_reconciled: {
    type: 'remediation_case_reconciled',
    domain: 'build_review',
    lapId: 'lap-1',
    caseId: 'case-1',
    resolution: 'open',
  },
  as_built_finding_reconciled: {
    type: 'as_built_finding_reconciled',
    eventId: 'as-built-1',
    findingId: 'as-built:attempt-1:1',
    caseId: 'as-built-case-1',
    attemptId: 'attempt-1',
    outcome: 'new',
    reason: 'No prior case describes this contract gap.',
  },
  remediation_case_refuted: {
    type: 'remediation_case_refuted',
    domain: 'build_review',
    lapId: 'lap-1',
    caseId: 'case-1',
  },
  prd_widening_reconciled: {
    type: 'prd_widening_reconciled',
    sourceId: 'source-1',
    caseId: 'case-1',
    outcome: 'same-case',
  },
  prd_policy_finding_observed: {
    type: 'prd_policy_finding_observed',
    findingId: 'finding-1',
    criterion: 'S1.1',
    outcome: 'pending',
  },
  remediation_effect_reserved: {
    type: 'remediation_effect_reserved',
    domain: 'build_review',
    lapId: 'lap-1',
    caseId: 'case-1',
    effectId: 'effect-1',
    effectKind: 'action',
  },
  remediation_effect_applied: {
    type: 'remediation_effect_applied',
    domain: 'build_review',
    lapId: 'lap-1',
    caseId: 'case-1',
    effectId: 'effect-1',
    effectKind: 'action',
  },
  remediation_effect_failed: {
    type: 'remediation_effect_failed',
    domain: 'build_review',
    lapId: 'lap-1',
    caseId: 'case-1',
    effectId: 'effect-1',
    effectKind: 'action',
    reason: 'intake-unavailable',
  },
  remediation_semantic_repeat_halt: {
    type: 'remediation_semantic_repeat_halt',
    domain: 'build_review',
    lapId: 'lap-1',
    caseId: 'case-1',
    effectId: 'effect-1',
    reason: 'already-attempted',
  },
  build_review_stale_aggregate: {
    type: 'build_review_stale_aggregate',
    storedLapId: 'lap-old',
    currentLapId: 'lap-new',
  },
  step_started: { type: 'step_started', step: 'build', index: 0 },
  step_completed: { type: 'step_completed', step: 'build', status: 'done' },
  step_failed: { type: 'step_failed', step: 'build', error: 'boom', retryCount: 1 },
  step_interrupted: { type: 'step_interrupted', step: 'build', reason: 'controlled shutdown' },
  step_refused: {
    type: 'step_refused',
    step: 'build',
    kind: 'needs-human',
    reason: 'operator judgement required',
  },
  step_status_write_refused: {
    type: 'step_status_write_refused',
    field: 'manual_test',
    expected: 'skipped',
    requested: 'stale',
    intent: 'restage ship tail after build kickback',
  },
  github_operation_refused: {
    type: 'github_operation_refused',
    operator: 'operator',
    target: { repository: 'acme/repo', kind: 'issue', number: 1 },
    operation: 'issue.comment.create',
    reason: 'other-owner',
    remedy: 'ask-resource-owner',
  },
  github_operation_failed: {
    type: 'github_operation_failed',
    target: { repository: 'acme/repo', kind: 'pull-request', number: 1 },
    operation: 'pull-request.edit',
    error: 'GitHub rejected the update',
  },
  session_command_refused: {
    type: 'session_command_refused',
    eventId: 'refusal-1',
    sourceTime: '2026-10-02T12:00:00.000Z',
    dispatchId: 'dispatch-1',
    provider: 'codex',
    scope: { kind: 'feature', featureSlug: 'feature' },
    subcommand: 'finish-record',
  },
  github_bypass_attempt: {
    type: 'github_bypass_attempt',
    eventId: 'attempt-1',
    sourceTime: '2026-10-02T12:00:01.000Z',
    dispatchId: 'dispatch-1',
    provider: 'codex',
    scope: { kind: 'feature', featureSlug: 'feature' },
    operation: 'pr.edit',
  },
  github_bypass_result: {
    type: 'github_bypass_result',
    eventId: 'result-1',
    sourceTime: '2026-10-02T12:00:02.000Z',
    dispatchId: 'dispatch-1',
    provider: 'codex',
    scope: { kind: 'feature', featureSlug: 'feature' },
    attemptId: 'attempt-1',
    outcome: 'cli-failed',
  },
  github_possible_bypass: {
    type: 'github_possible_bypass',
    eventId: 'possible-1',
    sourceTime: '2026-10-02T12:00:03.000Z',
    dispatchId: 'dispatch-1',
    provider: 'codex',
    scope: { kind: 'feature', featureSlug: 'feature' },
    operation: 'unknown',
  },
  session_event_delivery_diagnostic: {
    type: 'session_event_delivery_diagnostic',
    eventId: 'delivery-1',
    sourceTime: '2026-10-02T12:00:04.000Z',
    dispatchId: 'dispatch-1',
    provider: 'codex',
    scope: { kind: 'feature', featureSlug: 'feature' },
    code: 'write-failed',
  },
  github_write_credential_fallback: {
    type: 'github_write_credential_fallback',
    operation: 'issue.comment.create',
    target: { repository: 'acme/repo', kind: 'issue', number: 1 },
    reason: 'auth-refused',
  },
  bot_co_author_skipped: { type: 'bot_co_author_skipped', reason: 'token-unavailable' },
  provider_discovery: {
    type: 'provider_discovery',
    installed: [toProviderId('claude'), toProviderId('codex')],
    missing: [{ id: toProviderId('pi'), reason: 'not-found' }],
  },
  provider_attempt: {
    type: 'provider_attempt',
    step: 'build',
    provider: 'claude',
    outcome: 'success',
    invoked: true,
  },
  provider_attempt_started: {
    type: 'provider_attempt_started',
    step: 'build',
    provider: { kind: 'known', id: 'claude' },
  },
  provider_dead_turn: {
    type: 'provider_dead_turn',
    step: 'build',
    provider: 'claude',
    attemptId: 'session:build:1',
    action: 'warn',
    idleMinutes: 15,
    cpuSeconds: 0,
    lastOutputAt: '2026-12-13T12:00:00.000Z',
  },
  provider_suppressed: {
    type: 'provider_suppressed',
    provider: 'claude',
    deadline: 1,
  },
  provider_stream_progress: {
    type: 'provider_stream_progress',
    step: 'build',
    provider: 'claude',
    childObservability: 'observed',
    activeChildren: 1,
    uncachedInputTokens: 12,
    outputTokens: 3,
    ts: '2026-08-20T12:00:00.000Z',
  },
  scratch_cleanup_reclaimed: {
    type: 'scratch_cleanup_reclaimed',
    repository: 'owner/repository',
    featureSlug: 'provider-scratch',
    runId: 'R',
    attempt: 1,
    path: '/worktree/.daemon/scratch/R/1-codex',
    reason: 'dead-owner',
  },
  scratch_cleanup_retained: {
    type: 'scratch_cleanup_retained',
    repository: 'owner/repository',
    featureSlug: 'provider-scratch',
    runId: 'R',
    attempt: 1,
    path: '/worktree/.daemon/scratch/R/1-codex',
    reason: 'live-owner',
  },
  scratch_cleanup_failed: {
    type: 'scratch_cleanup_failed',
    repository: 'owner/repository',
    featureSlug: 'provider-scratch',
    runId: 'R',
    attempt: 1,
    path: '/worktree/.daemon/scratch/R/1-codex',
    reason: 'removal blocked',
  },
  worktree_reclaim_reclaimed: {
    type: 'worktree_reclaim_reclaimed',
    slug: 'reclaimed-worktree',
    branch: 'hotfix/reclaimed-worktree',
    proof: 'ancestry',
  },
  worktree_reclaim_retained: {
    type: 'worktree_reclaim_retained',
    slug: 'retained-worktree',
    branch: 'hotfix/retained-worktree',
    reason: 'in-flight',
  },
  worktree_reclaim_failed: {
    type: 'worktree_reclaim_failed',
    slug: 'failed-worktree',
    branch: 'hotfix/failed-worktree',
    refusal: 'worktree-remove-failed',
  },
  feature_usage_total: {
    type: 'feature_usage_total',
    dispatches: 1,
    meteredDispatches: 1,
    unmeteredDispatches: 0,
    costUsd: 1.5,
    inputTokens: 100,
    outputTokens: 20,
  },
  feature_cost_snapshot: {
    type: 'feature_cost_snapshot',
    costUsd: 1.5,
    costComplete: true,
    byDimension: [{ step: 'build', costUsd: 1.5 }],
    tokensByDimension: [{ step: 'build', tokens: { input: 100, output: 20 } }],
  },
  provider_fallback: {
    type: 'provider_fallback',
    step: 'build',
    failedProvider: 'claude',
    reason: 'unavailable',
    nextProvider: 'codex',
  },
  session_policy: {
    type: 'session_policy',
    step: 'build',
    provider: toProviderId('codex'),
    reason: 'session resume unsupported',
  },
  ship_validator_fallback: {
    type: 'ship_validator_fallback',
    step: 'manual_test',
    provider: toProviderId('claude'),
    reason: 'self-host containment unavailable',
  },
  ship_validator_handoff: {
    type: 'ship_validator_handoff',
    phase: 'delivered',
    handoffId: 'run-1-manual_test-1',
    host: 2,
    roundId: 'r1',
  },
  composer_run_started: {
    type: 'composer_run_started',
    slug: 'composer-demo',
    worktreePath: '/tmp/composer-demo',
    provider: 'codex',
    actor: 'operator',
    launchId: 'launch-1',
  },
  composer_run_checkpointed: {
    type: 'composer_run_checkpointed',
    slug: 'composer-demo',
    step: 'explore',
    state: 'accepted',
    published: true,
    provider: 'codex',
    actor: 'operator',
  },
  composer_run_resumed: {
    type: 'composer_run_resumed',
    slug: 'composer-demo',
    provider: 'codex',
    actor: 'operator',
    ownership: 'retained',
    previousProvider: 'claude',
    previousActor: 'previous-operator',
    launchId: 'launch-2',
  },
  composer_provider_switched: {
    type: 'composer_provider_switched',
    slug: 'composer-demo',
    step: 'plan',
    fromProvider: 'claude',
    toProvider: 'codex',
    actor: 'operator',
  },
  composer_run_handed_off: {
    type: 'composer_run_handed_off',
    slug: 'composer-demo',
    actor: 'operator',
    prUrl: 'https://github.com/acme/conductor/pull/1',
  },
  step_retry: { type: 'step_retry', step: 'build', attempt: 2, maxAttempts: 3, reason: 'tests failed' },
  retry_decision: { type: 'retry_decision', step: 'build', attempt: 2, decision: 'rerun' },
  checkpoint_reached: { type: 'checkpoint_reached', step: 'build' },
  recovery_needed: { type: 'recovery_needed', step: 'build', options: ['retry'] },
  gate_blocked: { type: 'gate_blocked', step: 'build', reason: 'blocked' },
  tier_skip: { type: 'tier_skip', step: 'conflict_check', tier: 'S' },
  config_skip: { type: 'config_skip', step: 'conflict_check' },
  navigation_back: { type: 'navigation_back', from: 'build', to: 'plan' },
  rate_limit: { type: 'rate_limit', waitSeconds: 30 },
  session_reset: { type: 'session_reset', reason: 'restart' },
  credentials_park: { type: 'credentials_park', reason: 'no creds' },
  credentials_park_progress: {
    type: 'credentials_park_progress',
    provider: toProviderId('codex'),
    source: 'cached-login',
    readiness: 'probe-failed',
    elapsedSeconds: 3,
    degradation: 'probe-failure',
    probeFailureKind: 'timeout',
    nextDisposition: 'trial-required',
  },
  finish_publication_transition: {
    type: 'finish_publication_transition',
    phase: 'started',
    transition: 'write_shipped_record',
  },
  finish_publication_blocked: {
    type: 'finish_publication_blocked',
    condition: 'release_readiness_missing',
  },
  finish_publication_disposition: {
    type: 'finish_publication_disposition',
    disposition: 'retry_finish',
  },
  feature_complete: { type: 'feature_complete' },
  dashboard_refresh: { type: 'dashboard_refresh' },
  protected_artifact_rebaseline: {
    type: 'protected_artifact_rebaseline',
    trigger: 'defensive-history-rewrite',
    fromCommit: 'abc123',
    toCommit: 'def456',
    paths: ['.docs/plans/feature.md'],
  },
  protected_artifact_rebaseline_refused: {
    type: 'protected_artifact_rebaseline_refused',
    condition: 'feature-authored:head-differs-from-base',
    verdictCondition: 'head-differs-from-base',
    path: '.docs/plans/feature.md',
  },
  protected_artifact_reseal: {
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
  protected_artifact_reseal_refused: {
    type: 'protected_artifact_reseal_refused',
    reason: 'operator rationale',
    condition: 'unlisted-drift',
    path: '.docs/stories/feature.md',
  },
  auto_heal: { type: 'auto_heal', step: 'build', healed: 1, skipped: 0 },
  remediation_sealed_artifact_redirect: {
    type: 'remediation_sealed_artifact_redirect',
    gapId: 'gap-1',
    artifact: '.docs/stories/another-feature.md',
  },
  remediation_disposition_rejected: {
    type: 'remediation_disposition_rejected',
    gapId: 'gap-2',
    disposition: 'unknown-disposition',
    accepted: ['build'],
  },
  verdict_freshness: {
    type: 'verdict_freshness',
    step: 'build_review',
    artifact: '.docs/build-review.md',
    outcome: 'rewritten',
    fresh: true,
    floorSource: 'attempt',
  },
  build_review_base: {
    type: 'build_review_base',
    mergeBase: 'abc123',
    trackingRefSha: 'def456',
    remoteHeadSha: 'def456',
    fresh: true,
  },
  build_review_stale_mirage_regrade: {
    type: 'build_review_stale_mirage_regrade',
    mergeBase: 'abc123',
    regradeCount: 1,
  },
  build_review_repair_context: {
    type: 'build_review_repair_context',
    disposition: 'context_available',
    repairCount: 1,
  },
  mode_skip: { type: 'mode_skip', step: 'bootstrap', mode: 'fresh', reason: 'already bootstrapped' },
  build_stall: {
    type: 'build_stall',
    step: 'build',
    reason: 'no_task_progress',
    resolvedBefore: 0,
    resolvedAfter: 1,
  },
  build_stall_stale_citation: {
    type: 'build_stall_stale_citation',
    caseId: 'case-1',
    stalledChild: parseChildId(3)!,
    ownerChild: parseChildId(4)!,
    state: 'resolved',
    resolvedTasks: 1,
    attempt: 1,
  },
  build_progress: { type: 'build_progress', step: 'build', resolved: 1, total: 3, activity: 'quiet' },
  step_in_flight: { type: 'step_in_flight', step: 'test_suite', elapsedMs: 1 },
  build_no_progress: {
    type: 'build_no_progress',
    step: 'build',
    quietMinutes: 5,
    resolved: 1,
    total: 3,
    activity: 'quiet',
  },
  pipeline_tail_diagnostic: {
    type: 'pipeline_tail_diagnostic',
    reason: 'malformed-line',
    path: '.pipeline/pipeline-events.jsonl',
    byteOffset: 12,
  },
  renderer_error: { type: 'renderer_error', rendererName: 'console', error: 'oops' },
  when_skip: { type: 'when_skip', step: 'build', expression: '${foo}' },
  parallel_started: { type: 'parallel_started', step: 'build', branches: ['a', 'b'] },
  parallel_completed: { type: 'parallel_completed', step: 'build', branches: ['a', 'b'] },
  parallel_failure: { type: 'parallel_failure', step: 'build', branch: 'a', error: 'boom' },
  group_member_step: { type: 'group_member_step', member: 'a', skill: 'build', phase: 'dispatch' },
  kickback_budget_adjustment_authorized: {
    type: 'kickback_budget_adjustment_authorized',
    adjustmentId: 'adjustment-1',
    gate: 'build_review',
    kind: 'raise',
    feature: 'budgeted-feature',
    operator: 'operator',
    rationale: 'Approved after reviewing the cap halt.',
    beforeConsumed: 5,
    afterConsumed: 5,
    beforeLimit: 5,
    afterLimit: 6,
    ts: '2026-09-05T12:00:00.000Z',
  },
  gate_verdict: { type: 'gate_verdict', step: 'build', satisfied: true },
  test_suite_verification: { type: 'test_suite_verification', freshness: { status: 'CURRENT' } },
  build_member_evidence_reused: {
    type: 'build_member_evidence_reused',
    member: 'test_suite',
    decision: 'reuse',
    basis: 'fingerprint-match',
  },
  build_member_evidence_recomputed: {
    type: 'build_member_evidence_recomputed',
    member: 'test_suite',
    decision: 'recompute',
    basis: 'recorded-head-versus-current-head',
  },
  kickback: { type: 'kickback', from: 'conflict_check', to: 'architecture_review', evidence: 'missing seam', count: 1 },
  loop_halt: { type: 'loop_halt', reason: 'kickback cap exceeded' },
  tracker_backend_unavailable: {
    type: 'tracker_backend_unavailable',
    project: 'project-b',
    backend: 'jira',
    reason: 'no-adapter',
  },
  over_scope_decision: {
    type: 'over_scope_decision',
    criteria: ['S2.1'],
    decisions: [{ criterion: 'S2.1', decision: 'accept' }],
    defects: [],
  },
  halt_marker_write_failed: {
    type: 'halt_marker_write_failed',
    path: '/tmp/project/.pipeline/HALT',
    reason: 'disk full',
  },
  halt_record_written: {
    type: 'halt_record_written',
    path: '.docs/halted/my-feature.md',
    slug: 'my-feature',
    haltClass: 'needs-human',
  },
  halt_record_write_failed: {
    type: 'halt_record_write_failed',
    path: '.docs/halted/my-feature.md',
    reason: 'disk full',
  },
  halt_record_push_failed: {
    type: 'halt_record_push_failed',
    path: '.docs/halted/my-feature.md',
    reason: 'no remote configured',
  },
  shipment_evidence_refused: {
    type: 'shipment_evidence_refused',
    slug: 'my-feature',
    pr: 'https://github.com/acme/conductor/pull/2004',
    code: 'shipment-candidate-not-on-implementation-head',
    expected: '0'.repeat(40),
    observed: '1'.repeat(40),
  },
  loop_converged: { type: 'loop_converged' },
  rebase_noop: { type: 'rebase_noop' },
  rebase_mergeable_skip: { type: 'rebase_mergeable_skip' },
  rebase_changed: {
    type: 'rebase_changed',
    changedPaths: ['a.ts'],
    allChangedPaths: ['a.ts', 'docs/guide.md'],
  },
  rebase_gate_reverified: { type: 'rebase_gate_reverified', step: 'build_review', skippedDispatch: false },
  rebase_regrade_judged: {
    type: 'rebase_regrade_judged',
    step: 'rebase',
    outcome: 'regrade',
    candidates: ['prd_audit'],
    reopened: ['prd_audit'],
    changedFiles: ['src/a.ts'],
    completedHead: 'abc123',
  },
  rebase_gate_preserved: {
    type: 'rebase_gate_preserved',
    gate: 'build_review',
    surface: ['src/a.ts'],
    deltaConsidered: ['src/b.ts'],
  },
  rebase_gate_invalidated: {
    type: 'rebase_gate_invalidated',
    gate: 'build_review',
    matchedPaths: ['src/a.ts'],
  },
  rebase_conflict_halt: { type: 'rebase_conflict_halt', reason: 'conflict', conflicts: ['a.ts'] },
  rebase_merge_audit: {
    type: 'rebase_merge_audit',
    flattenedMerges: ['a'.repeat(40)],
    ancestryOnlyMerges: [],
    sideLineageCount: 0,
  },
  rebase_untracked_quarantined: {
    type: 'rebase_untracked_quarantined',
    paths: ['generated.txt'],
    directory: '.pipeline/rebase-untracked-quarantine',
  },
  validator_residue_quarantined: {
    type: 'validator_residue_quarantined',
    source: 'manual_test',
    paths: ['docs/reports/manual-test-step17/report.html'],
    directory: '.pipeline/validator-residue/manual_test-test',
  },
  repair_boundary_translated: {
    type: 'repair_boundary_translated',
    obligationId: 'repair-1',
    from: 'pre-rebase-sha',
    to: 'post-rebase-sha',
    rule: 'direct',
    projectRoot: '/workspace/project',
  },
  rebase_citation_residue: {
    type: 'rebase_citation_residue',
    residue: [{ sha: 'abc123', citingTaskIds: ['1'], citingObligationIds: [], reason: 'no patch-id match' }],
  },
  rebase_supersession_verdict: {
    type: 'rebase_supersession_verdict',
    choice: 'superseded',
    rationale: 'covered upstream',
    superseded: ['abc123'],
    verification: { command: 'npm test', exitCode: 0 },
  },
  rebase_resolution_stage: {
    type: 'rebase_resolution_stage',
    stage: 'acceptance-guards',
    status: 'passed',
    prUrl: 'https://github.com/acme/widget/pull/1',
    worktreePath: '/tmp/resolution-worktree',
  },
  rebase_resolution_attempt: { type: 'rebase_resolution_attempt', index: 1, cap: 3 },
  rebase_resolution_succeeded: { type: 'rebase_resolution_succeeded' },
  rebase_resolution_failed: { type: 'rebase_resolution_failed' },
  rebase_resolution_exhausted: { type: 'rebase_resolution_exhausted' },
  auto_park: { type: 'auto_park', slug: 'my-feature', reason: 'no evidence' },
  operator_park_boundary: {
    type: 'operator_park_boundary',
    featureSlug: 'my-feature',
    boundary: { kind: 'pre-first-unit' },
  },
  preemption_boundary: {
    type: 'preemption_boundary',
    featureSlug: 'my-feature',
    boundary: { kind: 'pre-first-unit' },
  },
  auto_park_contradiction: {
    type: 'auto_park_contradiction',
    slug: 'my-feature',
    verdict: 'empty/missing plan',
    evidence: { summaryTasksCompleted: 1, evidenceStamps: 1, resolvedTasks: 1 },
  },
  zero_work_product: { type: 'zero_work_product', step: 'build', dispatchCount: 1, headSha: 'abc123' },
  unattributed_dispatch: { type: 'unattributed_dispatch', step: 'build', unattributedCount: 1 },
  unattributed_progress: {
    type: 'unattributed_progress',
    step: 'build',
    attempt: 1,
    resolvedCount: 0,
    headBefore: 'a'.repeat(40),
    headAfter: 'b'.repeat(40),
  },
  build_uncommitted_work: {
    type: 'build_uncommitted_work',
    step: 'build',
    attempt: 1,
    paths: ['src/a.ts'],
    taskIds: ['1'],
    outcome: 'committed',
    sha: 'c'.repeat(40),
  },
  halt_cleared: { type: 'halt_cleared', step: 'build', cause: 'operator' },
  halt_clear_authorized: {
    type: 'halt_clear_authorized',
    feature: 'my-feature',
    operator: 'operator',
    rationale: 'The halted work is now resolved.',
    haltClass: 'needs-human',
    step: 'build',
  },
  operator_rewind: { type: 'operator_rewind', operator: 'operator', target: 'build', demoted: ['build', 'test_suite'] },
  plan_growth: { type: 'plan_growth', authored: 19, added: 3, byGate: { prd_audit: 3 }, remaining: 1 },
  ci_failed: {
    type: 'ci_failed',
    prUrl: 'https://github.com/acme/repo/pull/1',
    slug: 'my-feature',
    checks: ['lint'],
    attempts: 1,
    phase: 'detected',
  },
  shipped_pr_readiness: {
    type: 'shipped_pr_readiness',
    prUrl: 'https://github.com/acme/repo/pull/1',
    slug: 'my-feature',
    verdict: 'ready',
    headSha: 'abc123',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    checksOutcome: 'green',
    isDraft: false,
    baseRefName: 'main',
  },
  attribution_divergence: { type: 'attribution_divergence', feature: 'my-feature', taskId: '1' },
  build_active_stall: {
    type: 'build_active_stall',
    step: 'build',
    minutes: 30,
    resolved: 2,
    total: 5,
    action: 'warn',
  },
  build_done_when_unverified: {
    type: 'build_done_when_unverified',
    checks: [{ taskId: '1', check: '[test] proves the outcome' }],
  },
  decide_artifacts_pruned: {
    type: 'decide_artifacts_pruned',
    removed: [],
    deferred: [],
    skipped: [],
    excluded: [],
  },
  done_when_citation_judged: {
    type: 'done_when_citation_judged',
    citations: [],
  },
  remediation_closure_judged: {
    type: 'remediation_closure_judged',
    outcome: 'judged',
    attempts: 1,
    candidates: [{ taskId: 'rem-as-built-R1', verdict: 'resolved', rationale: 'present', disposition: 'left-closed' }],
  },
  done_when_citation_accepted: {
    type: 'done_when_citation_accepted',
    taskId: '1',
    check: 1,
    reason: 'operator accepted the citation',
  },
  remediation_routed: {
    type: 'remediation_routed',
    eventId: 'route-1',
    occurredAt: '2030-01-01T00:00:00.000Z',
    roundId: parseRoundId('r1')!,
    kind: 'audit',
    items: [],
    child: parseChildId(1)!,
  },
  remediation_rerouted: {
    type: 'remediation_rerouted',
    eventId: 'route-2',
    occurredAt: '2030-01-01T00:00:00.000Z',
    roundId: parseRoundId('r1')!,
    from: parseChildId(1)!,
    to: parseChildId(2)!,
    evidence: 'test',
    child: parseChildId(2)!,
  },
  routed_repair_phase: {
    type: 'routed_repair_phase',
    eventId: 'route-3',
    occurredAt: '2030-01-01T00:00:00.000Z',
    roundId: parseRoundId('r1')!,
    host: parseChildId(1)!,
    phase: 'repairing',
    credit: false,
    child: parseChildId(1)!,
  },
  routing_rounds_stalled: {
    type: 'routing_rounds_stalled',
    rounds: [{ roundId: parseRoundId('r1')!, readable: true, unsettledHosts: { [parseChildId(1)!]: 'pending' } }],
    detail: 'routing rounds stalled: r1 (1: pending); test',
    attempt: 1,
  },
  operator_round: {
    type: 'operator_round',
    eventId: 'route-5',
    occurredAt: '2030-01-01T00:00:00.000Z',
    roundId: parseRoundId('r1')!,
    child: parseChildId(1)!,
    origin: 'land',
    reason: 'test',
    action: 'opened',
  },
  routing_round_superseded: {
    type: 'routing_round_superseded',
    eventId: 'route-6',
    occurredAt: '2030-01-01T00:00:00.000Z',
    roundId: parseRoundId('r1')!,
    child: parseChildId(1)!,
    disposition: 'superseded',
    supersededBy: parseRoundId('r2')!,
    droppedHosts: [parseChildId(1)!],
    findingIds: ['finding-1'],
    reason: 'test',
    operator: 'operator@example.test',
  },
  child_revalidated: {
    type: 'child_revalidated',
    eventId: 'route-4',
    occurredAt: '2030-01-01T00:00:00.000Z',
    child: parseChildId(1)!,
    generation: 1,
    closureSha: parseCommitSha('a'.repeat(40))!,
    outcome: 'passed',
  },
  provider_transcripts_captured: {
    type: 'provider_transcripts_captured',
    step: 'build',
    runId: 'transcript-run',
    attempt: 1,
    provider: 'codex',
    path: '.pipeline/transcripts/build/transcript-run-a1-codex',
    files: 1,
    bytes: 1,
    interrupted: false,
    skipped: 0,
    omittedLines: 0,
  },
  provider_transcripts_harvest_failed: {
    type: 'provider_transcripts_harvest_failed',
    step: 'build',
    runId: 'transcript-run',
    attempt: 1,
    provider: 'codex',
    path: '.pipeline/transcripts/build/transcript-run-a1-codex',
    error: 'read failed',
  },
  provider_transcripts_retained: {
    type: 'provider_transcripts_retained',
    path: '.pipeline/transcripts/build/transcript-run-a1-codex',
  },
  provider_transcripts_pruned: {
    type: 'provider_transcripts_pruned',
    path: '.pipeline/transcripts/build/transcript-run-a1-codex',
  },
  provider_transcripts_evicted: {
    type: 'provider_transcripts_evicted',
    path: '.pipeline/transcripts/build/transcript-run-a1-codex',
    reason: 'count',
  },
  provider_transcripts_retention_failed: {
    type: 'provider_transcripts_retention_failed',
    path: '.pipeline/transcripts/build/transcript-run-a1-codex',
    action: 'prune',
    error: 'unlink failed',
  },
  acceptance_red: {
    type: 'acceptance_red',
    state: 'required',
    step: 'acceptance_specs',
    viaException: false,
  },
  step_inapplicable: {
    type: 'step_inapplicable',
    step: 'manual_test',
    reason: 'no UI',
    decider: 'unknown',
  },
  step_inapplicable_ignored: { type: 'step_inapplicable_ignored', cause: 'invalid', step: 'prd_audit' },
  step_inapplicable_refused: {
    type: 'step_inapplicable_refused',
    step: 'manual_test',
    reason: 'late',
    priorStatus: 'failed',
  },
  stack_member_published: { type: 'stack_member_published', child: parseChildId(1)!, pr: 101 },
  stack_member_redrafted: { type: 'stack_member_redrafted', child: parseChildId(1)!, pr: 101 },
  stack_assembled: { type: 'stack_assembled', prs: [101, 500] },
  stack_member_lifecycle: {
    type: 'stack_member_lifecycle',
    child: parseChildId(1)!,
    pr: 101,
    state: 'merged',
    eventId: 'stack-lifecycle-1',
  },
  stack_members_unreachable: { type: 'stack_members_unreachable', child: parseChildId(1)!, pr: 101 },
  stack_tip_diverged: { type: 'stack_tip_diverged', prs: [101] },
};

async function loadWriter(): Promise<Record<string, any>> {
  return import('../../src/engine/audit-trail.js');
}

async function readRecords(root: string): Promise<Array<Record<string, unknown>>> {
  try {
    const content = await readFile(join(root, '.pipeline/audit-trail/events.jsonl'), 'utf-8');
    return content
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

describe('Acceptance: audit-trail completeness — executed steps leave positive evidence', () => {
  let dir: string;
  let statePath: string;
  let events: ConductorEventEmitter;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'audit-trail-completeness-'));
    statePath = join(dir, 'conduct-state.json');
    events = new ConductorEventEmitter();
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('a full clean run (tier S) records every executed step and NO skipped step', async () => {
    // Tier S skips conflict_check and architecture_diagram (proven in
    // conductor.test.ts's own tier-S tests) — the invariant is executed ⊆
    // recorded, so those two must be provably absent, not merely unchecked.
    await writeState(statePath, { complexity_tier: 'S' } as ConductState);

    const mod = await loadWriter();
    const AuditTrailWriter = mod.AuditTrailWriter as new (root: string) => {
      subscribe(emitter: ConductorEventEmitter): void;
    };
    const writer = new AuditTrailWriter(dir);
    writer.subscribe(events);

    const stepsRun: StepName[] = [];
    const runner: StepRunner = {
      run: async (step: StepName): Promise<StepRunResult> => {
        stepsRun.push(step);
        return { success: true };
      },
    };
    const conductor = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events,
    });

    await conductor.run();

    expect(stepsRun).not.toContain('conflict_check');
    expect(stepsRun).not.toContain('architecture_diagram');

    const records = await readRecords(dir);
    const recordedSteps = new Set(records.map((r) => r.origin));

    // executed ⊆ recorded
    const uniqueExecuted = new Set(stepsRun);
    for (const step of uniqueExecuted) {
      expect(recordedSteps.has(step), `expected a record for executed step "${step}"`).toBe(true);
    }

    // skipped steps must not fabricate evidence
    expect(recordedSteps.has('conflict_check')).toBe(false);
    expect(recordedSteps.has('architecture_diagram')).toBe(false);
  });

  it('a step that fails then succeeds on retry still ends up with positive evidence, not just the retry record', async () => {
    await writeState(statePath, { complexity_tier: 'S' } as ConductState);

    const mod = await loadWriter();
    const AuditTrailWriter = mod.AuditTrailWriter as new (root: string) => {
      subscribe(emitter: ConductorEventEmitter): void;
    };
    const writer = new AuditTrailWriter(dir);
    writer.subscribe(events);

    let calls = 0;
    let flakyStep: StepName | undefined;
    const runner: StepRunner = {
      run: async (step: StepName): Promise<StepRunResult> => {
        calls++;
        if (calls === 1) {
          flakyStep = step;
          return { success: false, output: 'transient error' };
        }
        return { success: true };
      },
    };
    const conductor = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      maxRetries: 3,
    });

    await conductor.run();

    const records = await readRecords(dir);
    expect(records.some((r) => r.origin === flakyStep && r.event === 'retry')).toBe(true);
    expect(
      records.some((r) => r.origin === flakyStep && r.event === 'gate_pass'),
      'the eventually-successful step must leave positive evidence, not only its retry record',
    ).toBe(true);
  });

  it('records a rejected remediation category using the rejected field name', async () => {
    const mod = await loadWriter();
    const AuditTrailWriter = mod.AuditTrailWriter as new (root: string) => {
      subscribe(emitter: ConductorEventEmitter): void;
    };
    new AuditTrailWriter(dir).subscribe(events);

    await events.emit({
      type: 'remediation_disposition_rejected',
      gapId: 'gap-category',
      disposition: 'unknown-category',
      accepted: ['build', 'plan'],
      field: 'category',
    });

    expect((await readRecords(dir)).at(-1)).toMatchObject({
      origin: 'build',
      event: 'remediation_disposition_rejected',
      reason: 'gap-category: category "unknown-category" not in [build, plan]',
    });
  });

  it('drift guard: every audit-owned event type is classified, and the writer honors that classification', async () => {
    // Enumeration-driven (writing-system-tests §3): EVENT_TYPE_CLASSIFICATION
    // above is a `Record` keyed by the audit-writer-owned event union —
    // TypeScript itself refuses to compile this file if a new event type is
    // added without a classification, which is the actual drift guard (a
    // hand-written fixture list can silently go stale; a missing `Record`
    // key cannot). This test then checks the writer's runtime behavior
    // agrees with each classification, one event type at a time, so a
    // failure names the exact offending type instead of an aggregate count.
    const mod = await loadWriter();
    const AuditTrailWriter = mod.AuditTrailWriter as new (root: string) => {
      subscribe(emitter: ConductorEventEmitter): void;
    };
    const writer = new AuditTrailWriter(dir);
    writer.subscribe(events);

    for (const [type, classification] of Object.entries(EVENT_TYPE_CLASSIFICATION) as Array<
      [AuditedEventType, 'friction-mapped' | 'not-audited-by-design']
    >) {
      const before = (await readRecords(dir)).length;
      await events.emit(EVENT_FIXTURES[type]);
      const after = (await readRecords(dir)).length;

      if (classification === 'friction-mapped') {
        expect(
          after,
          `expected event type "${type}" (classified friction-mapped) to append a record — the writer's allowlist no longer matches this test's classification`,
        ).toBeGreaterThan(before);

        if (type === 'step_status_write_refused') {
          expect(
            (await readRecords(dir)).at(-1),
            'the skipped-to-stale refusal must preserve its operator-actionable audit fields',
          ).toMatchObject({
            origin: 'build',
            event: 'step_status_write_refused',
            reason: 'manual_test: expected skipped, requested stale',
            cause: 'restage ship tail after build kickback',
          });
        }
      } else {
        expect(
          after,
          `expected event type "${type}" (classified not-audited-by-design) to append NO record, but one was written — either update the writer's allowlist or this classification`,
        ).toBe(before);
      }
    }

    // These variants are intentionally off the audit trail: their runtime sink
    // declarations must agree with the writer observation above.  The engine
    // rubric events stay durable; externally-owned disposition events do not
    // re-enter events.jsonl when the closeout tail re-emits them.
    const buildReviewSinkExpectations = {
      build_review_rubric_started: { render: true, persist: true, audit: false, otel: false },
      build_review_policy_resolved: { render: true, persist: true, audit: true, otel: false },
      build_review_policy_failed: { render: true, persist: true, audit: true, otel: false },
      build_review_rubric_result: { render: true, persist: true, audit: false, otel: false },
      build_review_rubric_skipped: { render: true, persist: true, audit: false, otel: false },
      build_review_cache_hit: { render: true, persist: true, audit: true, otel: false },
      build_review_scope_summary: { render: false, persist: true, audit: false, otel: false },
      build_review_rubric_infrastructure_failure: { render: true, persist: true, audit: false, otel: false },
      build_review_scope_incomplete: { render: true, persist: true, audit: false, otel: false },
      build_review_mechanical_allowance_exhausted: { render: false, persist: true, audit: false, otel: false },
      build_review_disposition_accepted: { render: false, persist: false, audit: false, otel: false },
      build_review_reduced_coverage_accepted: { render: false, persist: false, audit: false, otel: false },
      build_review_disposition_refused: { render: false, persist: false, audit: false, otel: false },
      build_review_disposition_version_invalidated: { render: false, persist: true, audit: true, otel: false },
      build_review_outer_verdict: { render: true, persist: true, audit: false, otel: false },
      remediation_adjudication_started: { render: false, persist: true, audit: false, otel: false },
      remediation_adjudication_completed: { render: true, persist: true, audit: false, otel: false },
      remediation_adjudication_failed: { render: false, persist: true, audit: false, otel: false },
      remediation_case_reconciled: { render: false, persist: true, audit: false, otel: false },
      remediation_effect_reserved: { render: false, persist: true, audit: false, otel: false },
      remediation_effect_applied: { render: false, persist: true, audit: false, otel: false },
      remediation_effect_failed: { render: false, persist: true, audit: false, otel: false },
      remediation_semantic_repeat_halt: { render: false, persist: true, audit: false, otel: false },
    } satisfies Partial<
      Record<ConductorEvent['type'], { render: boolean; persist: boolean; audit: boolean; otel: boolean }>
    >;
    expect(
      Object.fromEntries(
        Object.keys(buildReviewSinkExpectations).map((type) => [type, EVENT_SINKS[type as ConductorEvent['type']]]),
      ),
    ).toEqual(buildReviewSinkExpectations);
    expect(persistedEventTypes()).toEqual(
      expect.arrayContaining([
        'build_review_rubric_started',
        'build_review_rubric_result',
        'build_review_rubric_skipped',
        'build_review_cache_hit',
        'build_review_scope_summary',
        'build_review_rubric_infrastructure_failure',
        'build_review_scope_incomplete',
        'build_review_mechanical_allowance_exhausted',
        'build_review_outer_verdict',
        'remediation_adjudication_started',
        'remediation_adjudication_completed',
        'remediation_adjudication_failed',
        'remediation_case_reconciled',
        'remediation_effect_reserved',
        'remediation_effect_applied',
        'remediation_effect_failed',
        'remediation_semantic_repeat_halt',
      ]),
    );
    expect(persistedEventTypes()).not.toEqual(
      expect.arrayContaining([
        'build_review_disposition_accepted',
        'build_review_reduced_coverage_accepted',
        'build_review_disposition_refused',
      ]),
    );
    expect(auditedEventTypes()).toEqual(
      expect.arrayContaining(['build_review_policy_resolved', 'build_review_policy_failed', 'build_review_cache_hit']),
    );
    expect(auditedEventTypes()).not.toEqual(
      expect.arrayContaining(
        Object.entries(buildReviewSinkExpectations)
          .filter(([, sinks]) => !sinks.audit)
          .map(([type]) => type),
      ),
    );
  });

  it('a UI-only event with no writer mapping produces no record and no error (allowlist, not a catch-all)', async () => {
    const mod = await loadWriter();
    const AuditTrailWriter = mod.AuditTrailWriter as new (root: string) => {
      subscribe(emitter: ConductorEventEmitter): void;
    };
    const writer = new AuditTrailWriter(dir);
    writer.subscribe(events);

    await events.emit({ type: 'step_started', step: 'build', index: 0 });
    await events.emit({ type: 'dashboard_refresh' });

    const records = await readRecords(dir);
    expect(records).toHaveLength(0);
  });

  it('a persisted but unaudited containment check produces no audit record', async () => {
    const { EVENT_SINKS } = await import('../../src/engine/event-sinks.js');
    expect(EVENT_SINKS.containment_check_unresolved).toMatchObject({
      persist: true,
      audit: false,
    });

    const mod = await loadWriter();
    const AuditTrailWriter = mod.AuditTrailWriter as new (root: string) => {
      subscribe(emitter: ConductorEventEmitter): void;
    };
    new AuditTrailWriter(dir).subscribe(events);

    await events.emit({
      type: 'containment_check_unresolved',
      failure: 'evaluation-failed',
      taskId: '3',
      ts: 1_000,
    });

    expect(await readRecords(dir)).toHaveLength(0);
  });
});
