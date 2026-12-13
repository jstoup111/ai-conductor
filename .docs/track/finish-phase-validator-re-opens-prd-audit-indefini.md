# Track: a recorded PLAN_GAP satisfies prd_audit, and finish-fence re-opens are capped

Track: technical

Scope boundary: two engine corrections, both restoring behaviour that approved decisions already require. First, a `PLAN_GAP` on a negative or edge criterion that the engine has recorded under the active PRD-audit policy counts as settled wherever the `prd_audit` gate is scored, so the finish validation fence no longer re-opens an audit the routing step already let through. Second, every finish-fence re-open consumes the re-opened validator's durable kickback budget, reports the real count, and halts `needs-human` at the per-gate cap. Excluded: the policy itself (negative and edge `PLAN_GAP` findings are still recorded and shipped; happy-path `PLAN_GAP` findings still halt `plan-gap`), a per-feature spend ceiling, and any change to how a validator other than `prd_audit` is scored.

Engine-internal correction to gate scoring and loop bounding; no user-facing capability. Source: intake jstoup111/ai-conductor#3326.

## Approach selection

- Operator decision, 2026-12-13 (relayed by the spec-ahead coordinator): keep the record-and-ship policy for a negative or edge criterion `PLAN_GAP`; make the gate honour the recorded disposition; make the finish fence consume the kickback ledger, show the real count, and halt at the cap. Tier M. No amendment to `adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback`.
- Rejected: halting on every `PLAN_GAP` (it would amend decision 7 of that ADR and make `prd_audit.halt_on_any_plan_gap` dead configuration); bounding the fence alone (every recorded finding would still burn two wasted audits and end in a cap halt).

## Premise check against main (f087c53f3a)

- verified: a `PLAN_GAP` on a happy-path criterion halts `plan-gap` on its first audit (`routeCurrentPrdAuditPlanGaps` in `src/conductor/src/engine/conductor.ts`). This part of the issue's first desired outcome already holds.
- verified: a `PLAN_GAP` on a negative-path criterion is persisted as an engine `record` disposition and the step is completed, but `prdAuditBlockingFindings` in `src/conductor/src/engine/artifacts.ts` settles only `OVER_SCOPE` rows, so the gate predicate still reports the criterion as blocking.
- verified: the finish fence (`step.name === 'finish'` branch in `conductor.ts`) emits `kickback` with the literal `count: 1` and makes no kickback-ledger call.
- verified at tag v1.6.0, the release the incident ran: the same route split and the same literal count are present, and only a criterion whose story section resolves to `negative` reaches the record route. A happy-path or unresolvable criterion halts.
- inferred: the incident's criterion S8.5 was a negative-path criterion. The incident artifacts belong to an external reporter and are not available; the conclusion follows from the code at v1.6.0, where no other route completes `prd_audit` with a `PLAN_GAP` and leaves its gate unsatisfied.
