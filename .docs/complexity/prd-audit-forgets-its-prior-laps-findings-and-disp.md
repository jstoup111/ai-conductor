# Complexity: PRD audit forgets its prior laps' findings and dispositions

Tier: M

## Rationale

- **One new durable state record, beside an existing one.** A versioned, atomically written
  lap-history artifact under `.pipeline/`, with its own exact-keys reader and writer. It sits
  beside the PRD verdict (`prd-audit-verdict-store.ts`), which today is overwritten on every lap
  and never reads a prior artifact.
- **One new `ConductorEvent` variant** on the existing spine, with its sink, daemon-line and
  render entries. No second telemetry format.
- **Recording points are few and already exist.** Every lap's judgment and recorded dispositions
  already pass through `persistPrdAuditVerdict`. Repair admission already passes through
  `recordPendingRepair` with the admitting criteria. Recording adds a history write at those
  seams; it adds no step, dispatch, or remediate mode.
- **One extended input.** The reviewer's projection (`prd-audit-projection.ts`) already has a
  `history` part and a `history` byte limit. It gains `laps` as an additive part.
  The reviewer policy text gains the rule for reading it.
- **No gate decision changes.** Grades, routing, allowances, halt classes and operator authority
  are untouched, so no approved ADR's decision is falsified and none is amended.
- **Not L.** No new subsystem, no shared-store domain, no envelope change, no reconciliation
  judgement. The earlier combined spec (#2886: 40 tasks, 12 stories) was Large and was withdrawn;
  this slice is deliberately the history-in part only.
- **Not S.** It adds persisted state with a version and failure modes, a spine event, and a
  provider-facing input change, so it needs an ADR, a diagram and a conflict check.

Per tier rules: architecture-diagram, lightweight architecture-review, conflict-check and
coherence-check run; no PRD (technical track).
