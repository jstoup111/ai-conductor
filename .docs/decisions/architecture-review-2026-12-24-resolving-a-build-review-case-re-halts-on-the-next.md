# Architecture review for repeat recovery

**Date:** 2026-12-24
**Mode:** Lightweight, Medium
**Verdict:** APPROVED

## Feasibility and complexity

Verified 99% against e9911e58e7. The coordinator returns early at the unbound recurrence ceiling, explicit reuse and converged reuse. Reservation precedes the latter check. Order attempt IDs must belong to the published order. Publishing just eligible siblings without retaining prior attempt evidence would therefore lose repeat protection. Both case modes lack per-action dependency judgments. One existing state machine changes across the judgment, case, authorization, order and reporting contracts.

## Alignment and domain integrity

Amend the August 29 mixed-lap ADR D2 and D3. The September 10 portable policy D9 still bars contradictory or escalated work. The October 20 acceptance D3 and D7 still own carry and operator resolution. Keep D5.16–17 narrower residual transfers and three-attempt limit. No new ADR, external service, retry authority, reviewer or observation channel.

## Wiring Surface

- FR-1 and FR-2. Extend both modes of the existing remediate contract through remediation-case-artifact and remediation-case-validator. Each action may declare a bounded requiresCases list and nonblank reason, or uncertainty. An explicit empty list with rationale establishes independence. Validate unique existing references and reject cycles or self-reference. Absent legacy evidence holds the action during partial routing. The coordinator uses the reconciler’s actual owner selection in a side-effect-free preview before mutation. Gather every blocker, then link sources together under the case-store lease without reserving any action. Render all identities, reasons, valid scoped recovery and the outcome of removing each blocker in the same eligibility calculation used on resume. Preserve reason-specific events per case through the existing emitter.
- FR-3. Add an optional validated pending batch to the existing scoped case store. Bind it to feature, child, lap, exact aggregate, plan, tree, applicable policy and case/effect evidence. Retain the validated graph, source bindings, prior attempts and a unique batch id. Use that id in the actual repeat halt and corresponding halt_clear_authorized event from halt-clear-cli. Match exact marked halt and active scope before appending, never infer authorization from missing HALT or arbitrary text. Require successful clearance and fresh operator resolution of a listed case, in either order. Resolve-case still retires only that case. Revalidate under lease allowing only expected dispositions, invalidate changed inputs and reject missing or corrupt authority. Reuse unchanged graph, subtract carried rows and determine transitively eligible actions. Resolution removes a decision dependency, never supplies proof of a missing implementation. Require ordinary admission and budget. Retain uncertain work until evidence supports it.
- FR-3 and FR-4. Pass the admitted case set through reconciliation, action effects, final publication, transition selection, repair IDs and Conductor retry context. Preserve all sources for coverage and every outstanding obligation. Never let open applied fallback reintroduce a held action. Preserve prior attempted IDs independently in the batch while replacing orders. Recover the same reservation, order and charge by stable effect. Acknowledge consumption on BUILD attempt and keep unresolved obligations against later review until legitimate settlement. Fully resolved batches return to ordinary review precedence. No second scheduler. Extend existing event fields and case-state readers together, with old states accepted and malformed extensions refused.

## Risks

Stale authority could dispatch unrelated repairs. Scope and revision checks, leased reservation and adversarial restart fixtures mitigate this high-impact risk. Preview predictions are conditional on unchanged evidence. A malformed graph or unknown matching result fails closed. Verify via scripted judge, isolated state, fake operator identities and simulated failures. No real operator, provider or remote service needed.

## ADRs Created

None. Existing mixed-lap D2 and D3 extended in place.
