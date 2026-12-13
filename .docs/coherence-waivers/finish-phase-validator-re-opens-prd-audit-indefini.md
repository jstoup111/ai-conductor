Waives: outcome-1

Rationale: jstoup111/ai-conductor#3326 asked that a `PLAN_GAP` grade halt the feature with class
`plan-gap` on its first occurrence. On main that is already the behaviour for a `PLAN_GAP` on a
happy-path criterion, and for any criterion whose section cannot be resolved. For a negative or edge
criterion, decision 7 of `adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback` records the
finding and ships, unless `prd_audit.halt_on_any_plan_gap` is set. On 2026-12-13 the operator chose to
keep that policy (approach A) rather than halt on every `PLAN_GAP`, and to fix the gate so a recorded
finding no longer re-opens the audit. The decision is recorded as the scope boundary in
`.docs/track/finish-phase-validator-re-opens-prd-audit-indefini.md`. What the outcome keeps: a
happy-path `PLAN_GAP` halts `plan-gap` on its first audit (Story 1), and an operator who wants every
`PLAN_GAP` to halt has the existing setting. No follow-up is owed; this waiver records the operator's
decision as the outcome's disposition.
