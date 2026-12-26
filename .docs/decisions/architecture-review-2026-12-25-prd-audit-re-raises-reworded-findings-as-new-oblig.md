# Architecture review: reconcile audit findings

**Status:** APPROVED
**Date:** 2026-12-25
**Tier:** M

## Feasibility

The reviewer already sees bounded prior findings, case and decision data. Use the current judgment for semantic identity. Separate matching would repeat the review and risk diverging from current evidence.

## Complexity

One gate, one additional typed result per finding. Existing admission and publication owners remain in place.

## Alignment

Extend adr-2026-12-13-prd-audit-lap-history D2, D6 and D7. Preserve September 7 widening authority and December 12 repair settlement. #3831 compares blockers for an optional extension only. Never infer eligibility from a link.

## Domain Integrity

The reviewer judges meaning. The engine validates source membership and controls repair dispatch. Approval stays with the existing decision owner.

## Wiring Surface

The PRD audit branch in step-runners.ts supplies admitted history to validatePrdAuditJudgment. persistPrdAuditVerdict carries comparisons through recordPrdAuditLap and the next bounded projection. The existing remediation projection supplies repair constraints to the typed plan validator before admission. Existing lap events continue announcing writes.

## Risks

Guard old state and retained criteria on scoped retries. Keep #3128 admission authoritative during history rotation. The overlap scan found shared step-runners.ts with the build review lap limit, in another gate.

## ADRs Created

None. Reuse the existing history decision.

## Verify-claims ledger

Verified 99% at e0be1a419f in prd-audit-projection.ts, step-runners.ts, prd-audit-history.ts and remediation-plan-contract.ts. Optional #3831 observed at d0bf7ab7db only. No dependency on unpublished types.
