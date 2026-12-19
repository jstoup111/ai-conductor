# Architecture review for bounded retries after partial repairs

**Date:** 2026-12-16
**Mode:** Lightweight, Medium
**Verdict:** APPROVED

## Feasibility

Reviewed the technical track, approved scope, diagram and engine at 863a1ad2aa. Verified with 100% confidence that the validator already understands a bounded reRaise reason and the coordinator currently selects only resolved actions for that declaration. The reconciler converges exact proposals on an open owner, the store rejects two open owners, and the lineage walker counts each applied action once. Reusing the resolved-case route without changing ownership would therefore either reuse old work or risk a store refusal.

For the approved open-case exception, validate the judgment before mutation. Reject blank evidence. Compare the union of required ancestors against the existing ceiling. Recheck ownership and cap inside the store mutation before matching an identical proposal to its predecessor. Transfer all remaining work or refuse. Preserve original links, applied effect and acceptance history. The new action receives a fresh identity. Use current case state to resume the same reservation after interruption. Treat a stale competing judgment as a refusal. Never convert a historical transfer into carry or an independent new route.

## Alignment

The August 29 mixed-lap D5 amendment governs evidence, limits and reporting. Its superseded predecessor D7 points to this exception. October 20 operator acceptance D5 governs retirement and narrows carry for transferred cases. These three approved amendments reuse existing case, event and charging boundaries. No new external call or provider dependency. The existing judge supplies the semantic verdict through the same dispatch. No infrastructure, global configuration or additional service.

## Wiring Surface

- skills/remediate/SKILL.md explains the open-case verdict. src/conductor/src/engine/build-review-adjudication-coordinator.ts supplies eligible bindings to src/conductor/src/engine/remediation-case-validator.ts and routes validated residuals before ordinary repeat handling.
- src/conductor/src/engine/remediation-case-reconciler.ts owns the transfer in the existing store lease. src/conductor/src/engine/remediation-case-store.ts validates an optional transferredTo on resolved applied predecessors with a reciprocal action lineage link. Reject malformed links, cycles and conflicting ownership. Existing rows need no backfill. Pre-change strict readers cannot consume transferred rows. Deploy matching readers and writers together.
- src/conductor/src/engine/remediation-case-effects.ts attaches retry evidence at application. Extend the existing outbox parser and src/conductor/src/types/events.ts for the optional action grant fields. Coordinator drains through normal delivery including restart. Ordinary actions and deferrals retain their current events.

## Risks and overlap

Same-source convergence, partially accepted predecessors and interruption after charging all need focused boundary proof. Keep normal budget exhaustion authoritative. Ancestry walks remain bounded by local history. The early scan found local and remote references for deferral filing, semantic halt recovery documentation, rubric limits and remediation output instructions. These concern other behaviors. The rubric limit is shipped. Keep recovery advice aligned and preserve existing contract text for other dispositions. No shared mutable resource across worktrees.

## ADRs Created

None. Operator-approved amendments cover all changes. No outstanding assumptions.
