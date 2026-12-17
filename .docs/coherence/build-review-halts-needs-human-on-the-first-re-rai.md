# Coherence for open-case repair progress

Technical track, Medium. Source jstoup111/ai-conductor#3519.

## Traceability

| Row class | Cited ID | Counterpart IDs | Verdict | Quote |
| --- | --- | --- | --- | --- |
| outcome | outcome-1 | story-1, story-2 | covered | When a re-raised case is a narrower leftover of an attempted repair, the feature gets another repair lap instead of halting needs-human. |
| outcome | outcome-2 | story-3 | covered | Retries per case are bounded. A case still re-raised after the cap halts needs-human with the current recovery instructions. |
| outcome | outcome-3 | story-1 | covered | A re-raise that is not narrower (same scope, or a regression of a resolved case) still halts as it does today. |
| outcome | outcome-4 | story-3 | covered | Each extra lap granted for a repeat is visible on the event spine, with the case id and attempt count. |
| story | story-1 | task-1, task-7 | covered | Decide whether a repair made progress |
| story | story-2 | task-2, task-3, task-4, task-9 | covered | Preserve ownership during the handoff |
| story | story-3 | task-5, task-6, task-8, task-9 | covered | Bound and expose each retry |
| task | task-1 | story-1 | covered | Recognize explicit progress only on eligible actions |
| task | task-2 | story-2 | covered | Validate durable transfer ownership |
| task | task-3 | story-2 | covered | Prevent approval or retry through a former owner |
| task | task-4 | story-2 | covered | Hand off the remaining work under the case lease |
| task | task-5 | story-3 | covered | Deliver retry grants through the durable event path |
| task | task-6 | story-3 | covered | Commit the grant with successful application |
| task | task-7 | story-1 | covered | Route explicit residuals through ordinary admission |
| task | task-8 | story-3 | covered | Enforce the combined attempt ceiling at admission |
| task | task-9 | story-2, story-3 | covered | Recover the linked work order and report its actual application |
| adr | adr-2026-08-29-build-review-remediate-case-adjudication | story-1, story-2, story-3 | covered | Ordinary admission and charges stay bounded by tasks 1 and 6–9. Tasks 2–5 preserve ownership and event identity. |
| adr | adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication | story-1, story-2, story-3 | covered | Ordinary admission and charges stay bounded by tasks 1 and 6–9. Tasks 2–5 preserve ownership and event identity. |
| adr | adr-2026-10-20-operator-acceptance-is-durable-case-state | story-1, story-2, story-3 | covered | Approval isolation and replay-safe retirement are checked by tasks 2–5 and 9. |

## Acceptance criteria

| Row class | Criterion | Tasks | Verdict | Done when quote | Disposition |
| --- | --- | --- | --- | --- | --- |
| criterion | Story 1 happy: Given an attempted duplication repair that centralized record creation, when the judge explicitly binds that case and explains that only parent selection remains duplicated, then the eligible remainder proceeds to ordinary repair admission. | 7 | covered | "[test] Through coordinateBuildReviewAdjudication, when the judge explicitly binds the attempted duplication case and explains that only parent selection remains duplicated after centralizing record creation, that narrower remainder enters ordinary repair admission and produces a BUILD order for parent selection. A repeat or missing open declaration instead halts already-attempted with the case and recovery guidance." | diff-local |
| criterion | Story 1 negative: Given the same open case, when the judge reports a repeat or omits the progress verdict, then review halts as already attempted with the case and recovery guidance. | 7 | covered | "[test] Through coordinateBuildReviewAdjudication, when the judge explicitly binds the attempted duplication case and explains that only parent selection remains duplicated after centralizing record creation, that narrower remainder enters ordinary repair admission and produces a BUILD order for parent selection. A repeat or missing open declaration instead halts already-attempted with the case and recovery guidance." | diff-local |
| criterion | Story 1 negative: Given malformed or blank progress evidence, when review validates it, then no follow-up work is granted. | 1, 7 | covered | "[test] The coordinator grants no follow-up for malformed or blank evidence and no extra attempt for an unattempted case claiming progress." | diff-local |
| criterion | Story 1 negative: Given a resolved applied case, when the judge declares a repeat, then the regression halt remains. A missing declaration retains the existing resolved-case recurrence behavior. | 7 | covered | "[test] The coordinator keeps the regression halt on a resolved applied repeat and the existing recurrence route for a resolved applied binding without a declaration." | diff-local |
| criterion | Story 1 negative: Given a case without evidence of a BUILD attempt, when a judge claims progress, then that claim grants no extra attempt. | 1, 7 | covered | "[test] The coordinator grants no follow-up for malformed or blank evidence and no extra attempt for an unattempted case claiming progress." | diff-local |
| criterion | Story 2 happy: Given a valid smaller remainder that retains the original finding ID, when the handoff succeeds, then one linked successor owns the remaining work and the closed predecessor retains its original evidence. | 2, 4, 9 | covered | "[test] With the same finding ID the reconciler commits one linked open successor owning the remainder, closes the predecessor with its evidence intact, and preserves approval only on the previously accepted part." | diff-local |
| criterion | Story 2 happy: Given an accepted part and a remaining part, when the transfer succeeds, then only the previously accepted part retains its approval and the remainder still requires repair. | 3, 4, 9 | covered | "[test] With the same finding ID the reconciler commits one linked open successor owning the remainder, closes the predecessor with its evidence intact, and preserves approval only on the previously accepted part." | diff-local |
| criterion | Story 2 negative: Given an unaccounted live finding or a conflicting open owner, when a transfer is attempted, then review refuses it without closing the predecessor or reserving another action. | 2, 4, 9 | covered | "[test] An unaccounted live finding, unhealthy absence or conflicting open owner refuses transfer without closing the predecessor or reserving another action." | diff-local |
| criterion | Story 2 negative: Given interruption after reservation, when the same transfer resumes, then it uses the existing successor and effect. A competing stale proposal cannot create a sibling. | 4, 9 | covered | "[test] After interruption following reservation the same transfer resumes with the existing successor and effect. A competing stale proposal cannot create a sibling or advance the count." | diff-local |
| criterion | Story 2 negative: Given a predecessor with some accepted findings, when a later judgment rebinds it, then the transfer cannot make the other findings accepted or bypass its successor. | 3, 9 | covered | "[test] A later competing binding to the predecessor cannot grant approval to the remaining findings or bypass its successor. An unrelated accepted resolved case still carries." | diff-local |
| criterion | Story 3 happy: Given one applied attempt and sufficient ordinary budget, when two successive repairs each leave a proven smaller remainder, then each follow-up takes its ordinary charge and the event stream records predecessor and successor IDs and attempt numbers two and three respectively. | 6, 9 | covered | "[test] With ordinary budget two successive proven narrower repairs after the original each incur a normal charge and emit grants with predecessor and successor IDs and attempt numbers two and three. Exhausted ordinary budget refuses the reserved retry without a grant." | diff-local |
| criterion | Story 3 negative: Given three linked applied attempts including the original, when a narrower finding returns, then review stops with recurrence-limit evidence, the affected case and existing recovery guidance, without a fourth repair or charge. | 8 | covered | "[test] At three linked applied attempts including the original, coordinateBuildReviewAdjudication stops even a proven narrower remainder with recurrence-limit evidence, affected case ID and existing recovery guidance, without a fourth repair or charge." | diff-local |
| criterion | Story 3 negative: Given exhausted ordinary budget, when a narrower repair is reserved, then normal budget refusal wins and no grant is reported. | 5, 6, 9 | covered | "[test] Exhausted ordinary budget refuses a reserved narrower repair through existing budget handling and records no grant." | diff-local |
| criterion | Story 3 negative: Given interruption after a grant commits, when delivery resumes, then the same grant remains observable under a stable identity without a second charge or distinct grant. | 6, 9 | covered | "[test] After interruption following grant commit the coordinator drains the same observable event under its original identity with no duplicate grant or charge." | diff-local |

## Delivery assessment

The four staged outcomes have direct counterparts. The validator admits only eligible declarations, the coordinator exercises actual decision and recovery boundaries, and the store proves atomic handoff with the same source ID. Counting applied actions after linking prevents a fresh allowance on transfer. Application owns the grant and the durable event path makes a missed delivery recoverable. The tests can distinguish a reservation from application, a refusal from a grant and a transfer from approval. All 14 checks passed independent coverage judgment, including a second pass on the explicit binding scenario. No outside-diff obligations or waivers.
