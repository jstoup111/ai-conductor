# Architecture Review: Retain resolved restack children

**Date:** 2026-12-25
**Mode:** Medium, lightweight
**Verdict:** APPROVED

## Feasibility

Verified at e0be1a419f, 100% by inspection. The journal already updates child progress and staging in one Git transaction (restack-journal.ts, updateRestackChildStatus). An aborted journal loses the stage at cleanup. A Git blob naming a commit does not keep it reachable. Use one bounded accepted record and an independent commit pin per child outside staging, updated together with acceptance. Pin any additional commit required for reconstruction that is not reachable from the retained tip or live range. Exact rewrite pairs and provenance survive. Validate records as untrusted data at read. Compare expected values on replacement and retirement.

The live conflict is feature-wide, while resolution and decision refs are per child. The existing consumeRecordedResolution and prepareRestackDecisionDelivery rely on the current conflict. Later halts replace it. Preserve the successful child's validated source identity, decision or tip ref value, original matching inputs and acceptance output independently, so a replaced conflict record never authorizes or erases a lower child. A newer answer takes priority. An unanswered live conflict is never bypassed. Stale unaccepted tips follow the existing stale-answer halt. A valid prior acceptance invalidated by a real input change returns to ordinary replay with the reason recorded and without reviving its obsolete tip. Superseded answers must never be delivered for the wrong range.

## Alignment

Apply adr-2026-11-15-accepted-restack-resolution-reuse (D1–D7, amended for the approved delivery split). Both entry points enforce exact automatic identity including operator decision evidence. Use the accepted output directly for identical inputs, including previously consumed operator tips. Only explicit operator tips retain the November 2 scoped halt-record exception. When the live parent requires rebuilding an operator result, retain the existing mechanical replay and validate again. Leave the conflict command and matching rules for first consumption intact.

Maintain the October 10 journal and rollback model. Extend the October 25 and October 31 consumed answer lifecycle to a bounded per-child collection in new journals. Keep legacy singular reads. A prior accepted child retains its answer reference and snapshot independently. Only the child owning the current conflict can verify or retire its shared pins. Verify all consumed evidence at move and apply, deduplicate transaction lines and never delete a successor. The October 25 safeguards for ambiguous subjects, the November 2 intent rules and #3598 adapted-path checks remain. No changes to opted-in leaf routing, publication, flat builds, bookkeeping rules, conflict escalation, or provider spend attribution.

## Wiring Surface

- src/conductor/src/engine/restack/restack-accepted-result.ts supplies parsed evidence, matching and ref operations to restack-journal.ts, restack-executor.ts and restack-recovery.ts. Both runRestack and resumePlanned use the same lookup before invoking a resolver. Retain adoption and unentered-leaf behavior.
- restack-conflict-record.ts and restack-decision-delivery.ts distinguish a current answer from independently retained provenance. restack-move.ts verifies expected values. appliedTransactionLines retires them on successful application. restack-refs-cleanup.ts enumerates finite teardown refs.
- Extend restack_resolution in src/conductor/src/types/events.ts and construct occurrences in restack-events.ts. Retain pending occurrences in the authority until acknowledged through the active EventPersister in src/conductor/src/engine/event-persister.ts. Preserve event IDs and times on retry. The existing sink persists this type. No parallel ledger.

## Risks and claims

Verified 100% by inspection of the November 15 plan and its halted acceptance evidence. #3653 did not supply the planned report. #3599's per-child event needs no such reader. The existing #3632 task allocation is superseded, and the remaining scope awaits #3861 and renewed DECIDE. Keep that build halted. No operator action inside #3599 BUILD is a prerequisite.

The advisory scan found shared events.ts edits on the build-review deferral and rubric blocking branches. They change separate events. The accepted-result module is new. A crash before durable acceptance may repeat an invocation. After acceptance use the retained result even if the operation aborts or event delivery must retry. Validate with local Git and fake resolver counters across both entry points. No unverified assumption about the historical parent or savings is required.

## ADRs Created

None. The approved November 15 structural decision already requires this persistence and shared acceptance. Delivery ownership is amended in place.
