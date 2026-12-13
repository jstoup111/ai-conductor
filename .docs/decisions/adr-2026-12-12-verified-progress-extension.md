# ADR: Charge one verified progress extension at repair settlement

**Date:** 2026-12-12
**Status:** APPROVED
**Deciders:** Project operator and architecture reviewer for #3746

## Context

The approved PRD permits one additional repair attempt across PRD audit and as-built review. Ordinary laps belong to individual gates. A single pending repair or routed round can carry both gate charges. A gate-local raise could be spent twice. A grant made during review could be spent before the repair is admitted.

## Options Considered

### Option A — Raise each eligible gate's cap

- Simple to display through existing budget views.
- Independent raises would permit two attempts and obscure manual adjustments.

### Option B — Bind the feature allowance to one repair settlement

- Provides one decision across gates, competing requests, child hosts and restarts.
- Requires both settlement paths to retain the same evidence and reproduce the same decision on replay.

## Decision

1. **Gate-owned evidence.** For opted-in projects, the existing reviewing gate compares the previous repair's complete blocker set with current findings and evidence on the reviewed revision. Require typed, evidence-backed dispositions for every prior defect and a mapping for every current blocker. The gate judges substantive equivalence even across identifier changes. The engine checks completeness, uniqueness, provenance and consistency. Missing, stale, contradictory or ambiguous evidence cannot grant an extension. Omission, task completion and smaller totals prove nothing. Preserve normal verdict authority and case lifecycle. Individual closure evidence cannot approve a blocked gate.
2. **One repair is the unit of admission.** At ordinary lap exhaustion, require at least one confirmed closure from the latest repair at each exhausted gate. Every remaining blocker across the joined review must be a known, still-open, authorized repair. New, reopened, uncertain or out-of-scope work prevents a grant. Preserve the earlier refusal check under adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework D5. Persistent refused behavior at exhaustion halts before planning. This exception applies only before a halt and never authorizes automatic recovery under adr-2026-08-29-kickback-budget-recovery-uses-needs-human-halt-class D5. One joined repair may cover both exhausted gates only if each independently qualifies. Charge each participating gate its normal lap and permit at most one lap beyond each applicable limit in that single settlement. Reject the whole exception if any check fails. Preserve plan growth, spend, no-op, scope and other independent stops. When a project specifies a dollar threshold, compare complete recorded feature cost with that threshold before granting the exception. Require a strictly lower total. Use the existing cost rollup including failed attempts. Missing or incomplete cost evidence cannot qualify. This check neither reserves future spend nor interrupts an admitted attempt. Keep build review, manual raises and ordinary pass criteria unchanged.
3. **One durable feature charge.** Under the existing feature budget lease reconcile prior settlements, then recheck authorization, evidence binding, effective limits and availability. A pending repair commits the grant with the ledger charge. For routed work include the grant in the first host's existing route receipt settlement compare-and-swap. Project that receipt into the ledger by settlement identity before any later admission. Keep the reviewed repair identity, gate charges, closure evidence and outstanding defects. Malformed state blocks admission. The same settlement may resume without a fresh charge. No later settlement, child, reopened case or restart can reuse it. Earlier refusals leave the allowance untouched.
4. **Retain the result.** Return through ordinary verification. Until matching evidence arrives the outcome is unverified. A full pass requires the ordinary passing verdicts. Otherwise distinguish verified additional closure from no progress and show outstanding or new blockers. Persist the outcome against the same grant without clearing consumption. Emit the reason and outcome through the existing event spine. Budget views recover from durable state even if interrupted before emission. Event replay never grants authority.

This narrowly qualifies the exhaustion rules in the PRD audit bounded kickback decision 5, as-built bounded route decision 4, as-built finding reconciliation decision 5 and routed whole-feature repair decision 10. Existing settlement ownership, manual recovery and fail-closed rules remain in force.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | Pending repairs carry per-gate charges and settle under a feature lease, as shown in kickback-ledger.ts. | verified | 100% | yes | Revisit the atomic charge boundary. | Verified in source |
| A2 | A settled route can be replayed by settlement id before the ledger has recorded it, as shown in routing/round-receipt.ts. | verified | 100% | yes | Revisit routed recovery. | Verified in source |

## Consequences

### Positive

- The ordinary cap stays visible. One repair has an attributable exception even when several hosts participate.

### Negative

- Both review contracts must supply bounded comparison evidence. Incomplete history can leave an otherwise promising repair waiting for an operator.

### Follow-up Actions

- Cover concurrent settlement, both sides of the routed commit boundary, failed eligibility and interrupted verification in the owning implementation tasks.
