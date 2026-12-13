# Architecture Review: Explicit policy for over-scope findings

**Date:** 2026-12-13
**Inputs reviewed:** #2204 product track, approved FR-1 through FR-10 and current-state diagram
**Verdict:** APPROVED

## Feasibility

Medium, lightweight review. Verified against the source at the spec baseline.

- FR-1–4 and FR-6. The protected artifact seal exposes fingerprint-verified content, but does not establish operator intent. Require independently approved evidence and a current validity check. Bound the applicability request to one batch of eligible findings with existing provider budget and schema validation. Reject incomplete evidence without guessing. No new service or provider.
- FR-5 and FR-9. Preserve criterion and fresh case matching for human decisions. Policy-derived rows additionally require current evidence and finding identity. Reuse the optimistic revision checks of the widening coordinator. Retry only through existing bounded recovery.
- FR-7 and FR-10. Both SHIP paths call the shared router. Preserve plan gap priority, projection failures, mixed pending decisions and bounded refusal rework.
- FR-8. The strict decision parser requires an explicit compatible extension for policy rows. Preserve old records and reject malformed origins. Feature-local storage retains worktree isolation. No shared database or historical backfill.

## Alignment

Reuse adr-2026-09-07-durable-prd-widening-decision-reconciliation D1–D9 for identity, provider isolation, evidence order and optimistic freshness. D5–D6 govern the existing structured provider invocation through remediate. Keep policy applicability separate from case matching. Read Git evidence through the existing injected Git reader. No direct provider or subprocess calls. Preserve adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework. The manual authorship rule in adr-2026-08-24-over-scope-decision-block-and-durable-refusals and the manual authority premise of September D1 now include the operator-approved exception for independently verified explicit policy.

## Wiring Surface

Under src/conductor/src/engine/, conductor.ts calls proposed prd-widening-policy.ts from shared audit routing. It consumes verified baseline evidence, uses prd-widening-coordinator.ts and prd-widening-contract.ts for provider-mediated applicability with skills/remediate/SKILL.md, and writes through accepted-widenings.ts. prd-widening-capture.ts retains operator revision. prd-widening-classification.ts, prd-audit-routing.ts and prd-audit-verdict-store.ts consume validated effective decisions. src/conductor/src/types/events.ts extends the existing event stream at evaluation and persistence. No parallel log.

Early overlap scan flagged conductor.ts and types/events.ts on sibling branches and the anticipated absence of the new policy module. No open issue blocker reported. Recheck shared routing and event union at implementation.

## Risks

High impact if a candidate authorizes itself or a stale grant survives. Block on missing provenance or freshness. A mistaken semantic match can misapply a real rule. Limit judgment to explicit evidence and retain operator revision. Avoid holding locks during judgment.

## ADRs Created

[Explicit policy as delegated authority](adr-2026-12-13-explicit-policy-over-scope-authority.md) defines the approved origin for delegated decisions.
