# Implementation plan for narrower build review repairs

**Date:** 2026-12-16
**Design:** .docs/decisions/architecture-review-2026-12-16-build-review-halts-needs-human-on-the-first-re-rai.md
**Stories:** .docs/stories/build-review-halts-needs-human-on-the-first-re-rai.md
**Conflict check:** Clean as of 2026-12-16 (.docs/conflicts/2026-12-16-build-review-halts-needs-human-on-the-first-re-rai.md)

## Summary

Nine tasks deliver #3519 in one implementation PR. An explained smaller remainder may take a normally charged repair with a single active owner and up to three linked applied attempts including the original.

## Technical Approach

Follow the existing resolved residual route for shape validation and lineage accounting. Open cases require explicit narrowing and a different ownership transition because the predecessor is still open. Extend the case lease and durable outbox. Keep replay scoped to the same feature and child. Use the normal production coordinator with a scripted judge and real temporary state only for persistence boundaries. Stub all third parties. No prompt wording assertions. Test lower-level failure permutations directly.

## Prerequisites

Use the three amended decisions below and current build review case fixtures. No additional service or dependency. Run scoped RED and GREEN checks through the harness. Keep implementation documentation current with its owning behavior at finish.

## Tasks

### Task 1: Recognize explicit progress only on eligible actions

**Story:** Story 1 S1.3, Story 1 S1.5
**Type:** happy-path
**Files:** `src/conductor/src/engine/remediation-case-validator.ts`, `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/test/engine/remediation-case-validator.test.ts`, `skills/remediate/SKILL.md`
**Dependencies:** none

**Steps:**
1. Add the focused tests below to the listed test files. Verify RED against the missing behavior.
2. Extend reRaiseEligibleCaseIds to open applied action records with an attempted ID. Require the judge to explain the repaired portion and narrower remainder in the existing bounded reason. Preserve the resolved default, drop irrelevant declarations and reject blank open evidence before routing. Keep the artifact parser shape and correction round. Revise the old open-row exclusion test while retaining its ineligible controls.
3. Verify GREEN on the affected selection and commit as “Recognize explicit progress only on eligible actions”.

**Done when:**
- [test] The graph validator preserves an explicit residual-gap verdict for an eligible open binding and rejects whitespace-only open evidence. Malformed input cannot authorize work.
- [test] An unattempted open case loses its residual declaration in validation and gains no retry eligibility.

### Task 2: Validate durable transfer ownership

**Story:** Story 2 S2.1, Story 2 S2.3
**Type:** happy-path
**Files:** `src/conductor/src/engine/remediation-case-store.ts`, `src/conductor/test/engine/remediation-case-store.test.ts`
**Dependencies:** Task 1

**Steps:**
1. Add the focused tests below to the listed test files. Verify RED against the missing behavior.
2. Add optional transferredTo to the existing case type and strict decoder. Check links after collecting all IDs. Require a resolved applied predecessor and a different action successor linked back via recurrenceOf. Preserve later legal successor lifecycle changes and old records. Reject dangling links, cycles and two predecessors transferring into one successor. Keep the existing open-source uniqueness invariant.
3. Verify GREEN on the affected selection and commit as “Validate durable transfer ownership”.

**Done when:**
- [test] Store persistence and reload preserve predecessor evidence and reciprocal successor linkage with one open owner even when source IDs match.
- [test] Store validation refuses dangling, cyclic, duplicate-owner and missing-backlink fixtures without replacing valid state. A legacy row without transferredTo still loads.

### Task 3: Prevent approval or retry through a former owner

**Story:** Story 2 S2.2, Story 2 S2.5
**Type:** negative-path
**Files:** `src/conductor/src/engine/remediation-case-reconciler.ts`, `src/conductor/test/engine/remediation-case-reconciler.test.ts`
**Dependencies:** Task 2

**Steps:**
1. Add the focused tests below to the listed test files. Verify RED against the missing behavior.
2. Exclude transferred rows from carry eligibility and ordinary resolved recurrence reuse. Preserve legitimate approvals on their original findings. A retry referencing an old transfer must resolve to the pending reservation for the same proposal or stop before a fresh route. Keep unaffected resolved cases on their existing policy.
3. Verify GREEN on the affected selection and commit as “Prevent approval or retry through a former owner”.

**Done when:**
- [test] The carry check on a transferred predecessor with one effective acceptance origin refuses carry. Previously accepted findings stay accepted and its remaining part still requires repair.
- [test] A later competing binding to the predecessor cannot grant approval to the remaining findings or bypass its successor. An unrelated accepted resolved case still carries.

### Task 4: Hand off the remaining work under the case lease

**Story:** Story 2 S2.1, Story 2 S2.2, Story 2 S2.3, Story 2 S2.4
**Type:** happy-path
**Files:** `src/conductor/src/engine/remediation-case-reconciler.ts`, `src/conductor/src/engine/remediation-case-store.ts`, `src/conductor/test/engine/remediation-case-reconciler.test.ts`
**Dependencies:** Task 3

**Steps:**
1. Add the focused tests below to the listed test files. Verify RED against the missing behavior.
2. Within reconcileRemediationCases consume an explicit transfer request with bound ID, live sources, ordinary acceptance, scope health and expected attempt evidence. Re-read eligibility and ancestry under lease. Require every prior source to be covered by existing acceptance, valid healthy absence or the one admitted remainder. Reject splits and ownership conflicts. Bypass convergence on the predecessor only for an approved transfer. Use one state replacement for retained predecessor, fresh successor, reciprocal links, reservation and retirement occurrence. Check replays against durable successor identity, source links and effect before allocation.
3. Verify GREEN on the affected selection and commit as “Hand off the remaining work under the case lease”.

**Done when:**
- [test] With the same finding ID the reconciler commits one linked open successor owning the remainder, closes the predecessor with its evidence intact, and preserves approval only on the previously accepted part.
- [test] An unaccounted live finding, unhealthy absence or conflicting open owner refuses transfer without closing the predecessor or reserving another action.
- [test] After interruption following reservation the same transfer resumes with the existing successor and effect. A competing stale proposal cannot create a sibling or advance the count.

### Task 5: Deliver retry grants through the durable event path

**Story:** Story 3 S3.3
**Type:** happy-path
**Files:** `src/conductor/src/engine/remediation-case-store.ts`, `src/conductor/src/engine/event-persister.ts`, `src/conductor/test/engine/remediation-case-outbox.test.ts`, `src/conductor/test/engine/event-persister.test.ts`, `src/conductor/src/types/events.ts`
**Dependencies:** Task 4

**Steps:**
1. Add the focused tests below to the listed test files. Verify RED against the missing behavior.
2. Extend remediation_effect_applied with optional eventId, boundCaseId and appliedAttempts for retry actions. Extend the existing strict outbox union and parser for a complete grant carrying lap, effect and successor caseId. Register the occurrence in EventPersister replay deduplication. Retain ordinary action and deferral behavior.
3. Verify GREEN on the affected selection and commit as “Deliver retry grants through the durable event path”.

**Done when:**
- [test] Draining a stored grant twice through EventPersister records one event with stable ID, predecessor and successor IDs, action effect ID, lap and one-based count. Ordinary events without IDs still append.
- [test] Outbox loading refuses incomplete retry evidence and mismatched occurrence identities.

### Task 6: Commit the grant with successful application

**Story:** Story 3 S3.1, Story 3 S3.3, Story 3 S3.4
**Type:** happy-path
**Files:** `src/conductor/src/engine/remediation-case-effects.ts`, `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/test/engine/remediation-case-effects.test.ts`
**Dependencies:** Task 5

**Steps:**
1. Add the focused tests below to the listed test files. Verify RED against the missing behavior.
2. Extend the existing action mutation to enqueue one retry event per newly applied transferred successor. Supply the current lap at the application boundary and compute appliedAttempts over post-application ancestry. Keep the primary reserved effect charge and the normal work order. Drain after commit and on reentry. Suppress the direct action occurrence only for these grants. Do not issue a grant on failure.
3. Verify GREEN on the affected selection and commit as “Commit the grant with successful application”.

**Done when:**
- [test] The action effects adapter records each successful linked follow-up with its normal work-order charge and one outbox grant giving both case IDs and the total applied attempt number.
- [test] Exhausted ordinary budget refuses a reserved narrower repair through existing budget handling and records no grant.
- [test] After interruption following grant commit, replay delivers the original grant with stable identity and no second charge or distinct grant.

### Task 7: Route explicit residuals through ordinary admission

**Story:** Story 1 S1.1, Story 1 S1.2, Story 1 S1.3, Story 1 S1.4, Story 1 S1.5
**Type:** happy-path
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/remediation-case-reconciler.ts`, `src/conductor/test/engine/build-review-adjudication-coordinator.test.ts`
**Dependencies:** Task 6

**Steps:**
1. Add the focused tests below to the listed test files. Verify RED against the missing behavior.
2. In coordinateBuildReviewAdjudication use the admitted graph after carry and existing scope checks. Distinguish an eligible explicit open residual from an undeclared open repeat and the resolved default. Pass its owner through exact recurrence accounting and the transfer request to reconciliation. Route the returned successor into existing action publication. Ensure a stale transferred predecessor is handled before the resolved default. Adapt the current blanket open-halt test to separate explicit progress. Use the existing scripted judge fixture with real local case and charge stores.
3. Verify GREEN on the affected selection and commit as “Route explicit residuals through ordinary admission”.

**Done when:**
- [test] Through coordinateBuildReviewAdjudication, when the judge explicitly binds the attempted duplication case and explains that only parent selection remains duplicated after centralizing record creation, that narrower remainder enters ordinary repair admission and produces a BUILD order for parent selection. A repeat or missing open declaration instead halts already-attempted with the case and recovery guidance.
- [test] The coordinator grants no follow-up for malformed or blank evidence and no extra attempt for an unattempted case claiming progress.
- [test] The coordinator keeps the regression halt on a resolved applied repeat and the existing recurrence route for a resolved applied binding without a declaration.

### Task 8: Enforce the combined attempt ceiling at admission

**Story:** Story 3 S3.2
**Type:** negative-path
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/remediation-case-reconciler.ts`, `src/conductor/test/engine/build-review-adjudication-coordinator.test.ts`
**Dependencies:** Task 7

**Steps:**
1. Add the focused tests below to the listed test files. Verify RED against the missing behavior.
2. Join explicit and required exact-source owners before checking buildReviewRecurrenceLineage. Count distinct applied actions once across shared ancestry. Ensure stale admission cannot exceed the ceiling under the lease. Keep halting evidence attached to the current authoritative owner and use the existing recurrence-limit recovery renderer. Do not consume a fourth charge. Exercise a shared ancestor, an exhausted linked owner and an unrelated branch.
3. Verify GREEN on the affected selection and commit as “Enforce the combined attempt ceiling at admission”.

**Done when:**
- [test] At three linked applied attempts including the original, coordinateBuildReviewAdjudication stops even a proven narrower remainder with recurrence-limit evidence, affected case ID and existing recovery guidance, without a fourth repair or charge.
- [test] The lineage calculation counts a shared predecessor once and excludes unrelated actions. A stale under-limit proposal cannot reserve against exhausted state.

### Task 9: Recover the linked work order and report its actual application

**Story:** Story 2 S2.1, Story 2 S2.2, Story 2 S2.3, Story 2 S2.4, Story 2 S2.5, Story 3 S3.1, Story 3 S3.3, Story 3 S3.4
**Type:** happy-path
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/remediation-case-effects.ts`, `src/conductor/src/engine/remediation-case-reconciler.ts`, `src/conductor/test/engine/build-review-adjudication-coordinator.test.ts`, `src/conductor/test/engine/remediation-case-effects.test.ts`
**Dependencies:** Task 8

**Steps:**
1. Add the focused tests below to the listed test files. Verify RED against the missing behavior.
2. Connect reentry and stale-binding handling to the reserved successor, including after charge interruption. Use the ordinary recovery path and finish draining grant events even if the original emitter failed. Own the coordinator integration proof for handoff, replay and application through real local state and ledger with an injected judge and event adapter. Exercise successive narrowing across two additional admitted laps and a partial operator acceptance. Preserve a concurrent operator decision on re-read.
3. Verify GREEN on the affected selection and commit as “Recover the linked work order and report its actual application”.

**Done when:**
- [test] Through coordinateBuildReviewAdjudication one successor owns the same remaining finding after transfer, retains the closed predecessor evidence, preserves only prior approvals and still routes the rest for repair. A later predecessor binding neither approves that work nor bypasses the successor.
- [test] An uncovered live source or competing owner refuses transfer without closure or reservation. After a reservation interruption coordinator replay reuses the same successor and effect and a stale proposal creates no sibling.
- [test] With ordinary budget two successive proven narrower repairs after the original each incur a normal charge and emit grants with predecessor and successor IDs and attempt numbers two and three. Exhausted ordinary budget refuses the reserved retry without a grant.
- [test] After interruption following grant commit the coordinator drains the same observable event under its original identity with no duplicate grant or charge.

## Integration Points

Task 7 owns judgment admission through the coordinator. Task 8 owns exhausted lineage recovery. Task 9 owns the successful transfer, interruption, application, budget refusal and event path through that boundary. Task 5 proves the persistence adapter independently.

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-08-29-build-review-remediate-case-adjudication#D1 | no-change | none | Raw rubric join stays independent. |
| adr-2026-08-29-build-review-remediate-case-adjudication#D2 | no-change | none | Operator dispositions keep precedence. |
| adr-2026-08-29-build-review-remediate-case-adjudication#D3 | no-change | none | One judge call still owns each normal lap. |
| adr-2026-08-29-build-review-remediate-case-adjudication#D4 | task | task-1 | The graph validator preserves an explicit residual-gap verdict for an eligible open binding and rejects whitespace-only open evidence. Malformed input cannot authorize work. |
| adr-2026-08-29-build-review-remediate-case-adjudication#D5 | task | task-4 | With the same finding ID the reconciler commits one linked open successor owning the remainder, closes the predecessor with its evidence intact, and preserves approval only on the previously accepted part. |
| adr-2026-08-29-build-review-remediate-case-adjudication#D6 | task | task-6 | The action effects adapter records each successful linked follow-up with its normal work-order charge and one outbox grant giving both case IDs and the total applied attempt number. |
| adr-2026-08-29-build-review-remediate-case-adjudication#D7 | task | task-8 | At three linked applied attempts including the original, coordinateBuildReviewAdjudication stops even a proven narrower remainder with recurrence-limit evidence, affected case ID and existing recovery guidance, without a fourth repair or charge. |
| adr-2026-08-29-build-review-remediate-case-adjudication#D8 | no-change | none | Verdict still waits for effects. |
| adr-2026-08-29-build-review-remediate-case-adjudication#D9 | task | task-5 | Draining a stored grant twice through EventPersister records one event with stable ID, predecessor and successor IDs, action effect ID, lap and one-based count. Ordinary events without IDs still append. |
| adr-2026-08-29-build-review-remediate-case-adjudication#D10 | no-change | none | Existing rollout defaults remain. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D1 | no-change | none | Mixed-lap classification precedes admission. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D2 | no-change | none | Retain the existing judge dispatch. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D3 | task | task-7 | Through coordinateBuildReviewAdjudication, when the judge explicitly binds the attempted duplication case and explains that only parent selection remains duplicated after centralizing record creation, that narrower remainder enters ordinary repair admission and produces a BUILD order for parent selection. A repeat or missing open declaration instead halts already-attempted with the case and recovery guidance. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D4 | no-change | none | Confidence floor operates before admission. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D5 | task | task-9 | With ordinary budget two successive proven narrower repairs after the original each incur a normal charge and emit grants with predecessor and successor IDs and attempt numbers two and three. Exhausted ordinary budget refuses the reserved retry without a grant. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D6 | no-change | none | Filing policy for deferrals stays independent. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D7 | no-change | none | Existing rubric demotion precedes adjudication. Only live sources enter the new transfer path and demoted findings remain advisory. |
| adr-2026-10-20-operator-acceptance-is-durable-case-state#D1 | task | task-2 | Store persistence and reload preserve predecessor evidence and reciprocal successor linkage with one open owner even when source IDs match. |
| adr-2026-10-20-operator-acceptance-is-durable-case-state#D2 | no-change | none | Only finalize writes acceptance origins. |
| adr-2026-10-20-operator-acceptance-is-durable-case-state#D3 | task | task-3 | The carry check on a transferred predecessor with one effective acceptance origin refuses carry. Previously accepted findings stay accepted and its remaining part still requires repair. |
| adr-2026-10-20-operator-acceptance-is-durable-case-state#D4 | no-change | none | Existing carried-source projection is unchanged. |
| adr-2026-10-20-operator-acceptance-is-durable-case-state#D5 | task | task-4 | With the same finding ID the reconciler commits one linked open successor owning the remainder, closes the predecessor with its evidence intact, and preserves approval only on the previously accepted part. |
| adr-2026-10-20-operator-acceptance-is-durable-case-state#D6 | task | task-5 | Draining a stored grant twice through EventPersister records one event with stable ID, predecessor and successor IDs, action effect ID, lap and one-based count. Ordinary events without IDs still append. |
| adr-2026-10-20-operator-acceptance-is-durable-case-state#D7 | no-change | none | Operator resolve-case remains the manual writer. |
| adr-2026-10-20-operator-acceptance-is-durable-case-state#D8 | no-change | none | Existing acceptance summaries expose no additional operator detail. |
| adr-2026-10-20-operator-acceptance-is-durable-case-state#D9 | no-change | none | Transfer stays in the current feature and child store. |

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given an attempted duplication repair that centralized record creation, when the judge explicitly binds that case and explains that only parent selection remains duplicated, then the eligible remainder proceeds to ordinary repair admission. | 7 | "[test] Through coordinateBuildReviewAdjudication, when the judge explicitly binds the attempted duplication case and explains that only parent selection remains duplicated after centralizing record creation, that narrower remainder enters ordinary repair admission and produces a BUILD order for parent selection. A repeat or missing open declaration instead halts already-attempted with the case and recovery guidance." | diff-local |
| Story 1 negative: Given the same open case, when the judge reports a repeat or omits the progress verdict, then review halts as already attempted with the case and recovery guidance. | 7 | "[test] Through coordinateBuildReviewAdjudication, when the judge explicitly binds the attempted duplication case and explains that only parent selection remains duplicated after centralizing record creation, that narrower remainder enters ordinary repair admission and produces a BUILD order for parent selection. A repeat or missing open declaration instead halts already-attempted with the case and recovery guidance." | diff-local |
| Story 1 negative: Given malformed or blank progress evidence, when review validates it, then no follow-up work is granted. | 1, 7 | "[test] The coordinator grants no follow-up for malformed or blank evidence and no extra attempt for an unattempted case claiming progress." | diff-local |
| Story 1 negative: Given a resolved applied case, when the judge declares a repeat, then the regression halt remains. A missing declaration retains the existing resolved-case recurrence behavior. | 7 | "[test] The coordinator keeps the regression halt on a resolved applied repeat and the existing recurrence route for a resolved applied binding without a declaration." | diff-local |
| Story 1 negative: Given a case without evidence of a BUILD attempt, when a judge claims progress, then that claim grants no extra attempt. | 1, 7 | "[test] The coordinator grants no follow-up for malformed or blank evidence and no extra attempt for an unattempted case claiming progress." | diff-local |
| Story 2 happy: Given a valid smaller remainder that retains the original finding ID, when the handoff succeeds, then one linked successor owns the remaining work and the closed predecessor retains its original evidence. | 2, 4, 9 | "[test] With the same finding ID the reconciler commits one linked open successor owning the remainder, closes the predecessor with its evidence intact, and preserves approval only on the previously accepted part." | diff-local |
| Story 2 happy: Given an accepted part and a remaining part, when the transfer succeeds, then only the previously accepted part retains its approval and the remainder still requires repair. | 3, 4, 9 | "[test] With the same finding ID the reconciler commits one linked open successor owning the remainder, closes the predecessor with its evidence intact, and preserves approval only on the previously accepted part." | diff-local |
| Story 2 negative: Given an unaccounted live finding or a conflicting open owner, when a transfer is attempted, then review refuses it without closing the predecessor or reserving another action. | 2, 4, 9 | "[test] An unaccounted live finding, unhealthy absence or conflicting open owner refuses transfer without closing the predecessor or reserving another action." | diff-local |
| Story 2 negative: Given interruption after reservation, when the same transfer resumes, then it uses the existing successor and effect. A competing stale proposal cannot create a sibling. | 4, 9 | "[test] After interruption following reservation the same transfer resumes with the existing successor and effect. A competing stale proposal cannot create a sibling or advance the count." | diff-local |
| Story 2 negative: Given a predecessor with some accepted findings, when a later judgment rebinds it, then the transfer cannot make the other findings accepted or bypass its successor. | 3, 9 | "[test] A later competing binding to the predecessor cannot grant approval to the remaining findings or bypass its successor. An unrelated accepted resolved case still carries." | diff-local |
| Story 3 happy: Given one applied attempt and sufficient ordinary budget, when two successive repairs each leave a proven smaller remainder, then each follow-up takes its ordinary charge and the event stream records predecessor and successor IDs and attempt numbers two and three respectively. | 6, 9 | "[test] With ordinary budget two successive proven narrower repairs after the original each incur a normal charge and emit grants with predecessor and successor IDs and attempt numbers two and three. Exhausted ordinary budget refuses the reserved retry without a grant." | diff-local |
| Story 3 negative: Given three linked applied attempts including the original, when a narrower finding returns, then review stops with recurrence-limit evidence, the affected case and existing recovery guidance, without a fourth repair or charge. | 8 | "[test] At three linked applied attempts including the original, coordinateBuildReviewAdjudication stops even a proven narrower remainder with recurrence-limit evidence, affected case ID and existing recovery guidance, without a fourth repair or charge." | diff-local |
| Story 3 negative: Given exhausted ordinary budget, when a narrower repair is reserved, then normal budget refusal wins and no grant is reported. | 5, 6, 9 | "[test] Exhausted ordinary budget refuses a reserved narrower repair through existing budget handling and records no grant." | diff-local |
| Story 3 negative: Given interruption after a grant commits, when delivery resumes, then the same grant remains observable under a stable identity without a second charge or distinct grant. | 6, 9 | "[test] After interruption following grant commit the coordinator drains the same observable event under its original identity with no duplicate grant or charge." | diff-local |

### Task rem-as-built-R1: Preserve full required recurrence ancestry on build_review transfers: in remediation-case-reconciler.ts pass the transfer's full recurrence owner set (predecessor plus required exact-source owners, matching the coordinator join) to the under-lease buildReviewRecurrenceLineage recheck and persist all of them in the successor's recurrenceOf; in remediation-case-store.ts identify the sole transfer predecessor independently of recurrenceOf length (the one ancestor whose transferredTo names the successor) in transferredPredecessorId and transfer validation; add RED-first tests in remediation-case-reconciler/store and build-review-adjudication-coordinator tests proving a transfer combining two previously applied owners keeps both ancestries, reports the combined grant count, and stops a fourth combined attempt with recurrence-limit evidence
**Gate:** as-built
**Rationale:** Verified in source: the coordinator unions the explicit owner with exact-source recurrence owners before the lineage check (build-review-adjudication-coordinator.ts ~1757), but the reconciler's transfer path rechecks buildReviewRecurrenceLineage(state.cases, [predecessor.id]) only and persists recurrenceOf: [predecessor.id] (remediation-case-reconciler.ts ~432-468), while transferredPredecessorId in remediation-case-store.ts (~336) only recognizes a transfer when recurrenceOf has exactly one entry. A transfer whose remainder also has a required exact-source owner therefore drops that owner's ancestry, undercounts applied attempts and can admit a fourth combined attempt, violating ADR adr-2026-08-29 D5.17. The approved architecture is authoritative and already decides the behavior, so this is conforming implementation drift that belongs in BUILD. Approved Tasks 2 (durable transfer ownership validation in the store), 4 (re-read eligibility and ancestry under the case lease in reconcileRemediationCases) and 8 (join explicit and required exact-source owners and enforce the combined ceiling under the lease) admit the repair. Preserve completed behavior: single-predecessor transfer, replay and reservation-interruption semantics from Tasks 4/9 and the Task 2 store validation fixtures must keep passing.
**Governing clause:** adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication decision 5
**Done when:**
- adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication decision 5 is satisfied by this task.
- The repair for task rem-as-built-R1 is committed and its targeted tests pass.
