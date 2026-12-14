# Track: every PLAN_GAP halts, and finish-fence re-opens are capped

Track: technical

Scope boundary: two engine changes. First, every `PLAN_GAP` criterion finding from `prd_audit` halts the feature with class `plan-gap` on the audit that reports it, whichever story section the criterion sits under; the negative and edge record-and-ship branch is removed and `prd_audit.halt_on_any_plan_gap` is retired as an ignored, reported key. Second, every finish-fence re-open consumes the re-opened validator's durable kickback budget, reports the real count, and halts `needs-human` at the per-gate cap. Excluded: the as-built review's own `PLAN_GAP` verdict (a delivered-outcome plan gap there still ships, under its own decisions), `OVER_SCOPE` recording, a per-feature spend ceiling, and the configuration reference page.

Engine-internal change to gate routing and loop bounding; no user-facing capability. Source: intake jstoup111/ai-conductor#3326.

## Approach selection

- Operator decision, 2026-12-13 (relayed by the spec-ahead coordinator), in the operator's words: "every plan gap should halt". A `PLAN_GAP` on any criterion, including negative and edge criteria, halts `plan-gap` on its first occurrence. This replaces an earlier same-day choice to keep the record-and-ship policy; the waiver that choice needed was rejected and is removed.
- The finish-fence work is kept: it consumes the kickback ledger, shows the real count, and halts at the cap of 2.
- This amends decision 7 of `adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback`. Two open specs amend other decisions of that ADR (#3746 through spec PR #3775, and #2204); this spec is declared blocked by both and its amendment is a single note under decision 7.
- Retiring the setting follows the repository's existing pattern for retired configuration: the key still loads, is ignored, and is reported as deprecated, so a feature branch cut before the change is not rejected. It is harness configuration, not the `settings.json` schema, so no migration block is owed.

## Premise check against main (f087c53f3a)

- verified: a `PLAN_GAP` on a happy-path criterion halts `plan-gap` on its first audit (`routeCurrentPrdAuditPlanGaps` in `src/conductor/src/engine/conductor.ts`).
- verified: a `PLAN_GAP` on a negative-path criterion is persisted as an engine `record` disposition and the step completes, while the gate predicate (`prdAuditBlockingFindings` in `src/conductor/src/engine/artifacts.ts`) still reports the criterion as blocking. That split is what re-opens the audit at the finish fence.
- verified: the finish fence (`step.name === 'finish'` branch in `conductor.ts`) emits `kickback` with the literal `count: 1` and makes no kickback-ledger call.
- verified at tag v1.6.0, the release the incident ran: the same route split and literal count are present.
- inferred: the incident's criterion S8.5 was a negative-path criterion. The incident artifacts belong to an external reporter and are not available; at v1.6.0 no other route completes `prd_audit` with a `PLAN_GAP`.
