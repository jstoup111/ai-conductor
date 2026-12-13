# Implementation Plan: Bound stale citations across remediation cases

**Date:** 2026-12-13
**Stories:** .docs/stories/bound-stale-citation-re-dispatch-across-remediatio.md
**Conflict check:** Small tier, no separate report required.

## Summary

Two sequential tasks close #3739 in one PR. A child that keeps citing stale cases can receive at most four corrective retries before a halt, even when every case ID differs.

## Technical Approach

The existing BUILD halt-marker path in conductor.ts classifies the question, passes the active child and resolved task count to recordBuildStallStaleCitation, and acts on buildStallStaleCitationOutcome. Keep that path. Derive both counts from the existing events in one reverse scan. Only the in-process success result gains a cumulative count. Preserve the event schema, classification, prompts, budgets, halt cleanup and normal remediation routing. No migration or new storage is required.

## Tasks

### Task 1: Count stale stalls for the active child across case changes

**Story:** Story 1 and Story 2, history inputs for S1.1–S1.5 and S2.1–S2.3, S2.5
**Type:** infrastructure
**Dependencies:** none
**Files:** src/conductor/src/engine/build-stall-stale-citation.ts, src/conductor/test/engine/build-stall-stale-citation.test.ts

**Steps:**
1. Extend the eventSpine fixture and fresh-recorder tests with alternating and distinct histories, progress, another stalled child and unrelated events. Use temporary files and real EventPersister instances stopped in finally. Run scoped RED for the missing cumulative result.
2. In recordBuildStallStaleCitation initialize attempt and total to one for the current stall. In the existing reverse scan ignore non-citation events and preserve malformed-line handling. Count only the active stalled child's citations back to its first different resolvedTasks value. Skip another child's citations for total. Freeze the existing consecutive attempt count at the first case or stalled-child mismatch so an older run cannot rejoin the streak. Never count by owner child.
3. Keep one emitOrThrow per stall with the original attempt. Return total alongside attempt only on successful recording. Update exact success expectations and typed outcome fixtures with realistic totals, leaving persisted event assertions unchanged. A missing log starts fresh. Preserve persist-failed for other read errors and write failures.
4. Run scoped GREEN and commit the recorder change and tests together.

**Done when:**
- [test] recordBuildStallStaleCitation with fresh recorders on A,B,A,B,A,B returns totals 1 through 6 and six attempts of one. The event log has exactly six stale events with the original fields and no total.
- [test] The recorder on A,B,C,C then completed work then C reports attempts 1,2 for the first two Cs and (attempt,total)=(1,1) for the next C. Intervening unrelated events leave counts intact.
- [test] After four stale stalls for child 3, child 4 starts at (1,1) at the same resolved count. Child 3 retains its cumulative history when it returns without progress.
- [test] A non-ENOENT read failure and an injected append failure each yield persist-failed without reporting a successful attempt.

### Task 2: Apply the stronger halt and prove BUILD dispatch behavior

**Story:** Story 1 S1.1–S1.5 and Story 2 S2.1–S2.5
**Type:** happy-path
**Dependencies:** Task 1
**Files:** src/conductor/src/engine/build-stall-stale-citation.ts, src/conductor/test/engine/build-stall-stale-citation.test.ts, src/conductor/test/engine/conductor-loop-policies.test.ts

**Steps:**
1. Add scoped RED tests for outcome precedence and a bounded integration regression using the existing clears-the-stale-citation-halt-marker fixture in conductor-loop-policies. Keep real classification, recording, routing and halt writes. Use isolated child stores with distinct non-overlapping IDs, pending tasks, real event persistence and a fake step runner. Pre-resolve unrelated steps, start at BUILD, permit only scripted dispatches, terminate unexpected calls with an asserted sentinel and await cleanup. Stop each run at its halt or last observed dispatch. Simulate the daemon retry on the same history with a fresh conductor and persister after clearing halt markers as in the fixture.
2. In buildStallStaleCitationOutcome keep persistence failure first. For recorded stalls choose needs-human if attempt >= 4 or total >= 6, otherwise mechanical if attempt >= 3 or total >= 5, otherwise retry. Reuse the existing hint and halt details. The calling loop already routes these results and refunds retries. Leave the original same-case regression intact.
3. Use table-driven recorder-to-outcome tests for threshold collisions, later totals, progress, distinct IDs and isolation. Exercise retry and halt dispatch through the loop once per distinct transition, using seeded histories for alternate inputs. For mixed questions stop at the ordinary remediation dispatch. Inject I/O failures only at stale-history read or append so halt writes remain available. Use the existing scoped runner for GREEN and commit.

**Done when:**
- [test] Conductor.run on A,B,A,B,A makes four corrective retries then writes a mechanical HALT on five with no further dispatch that run. A daemon retry citing B writes needs-human on six. All six events have attempt one. Both halts preserve the question verbatim, case ID, owner and halt-clear action.
- [test] Through BUILD, A,A,B,C gives B and C each a corrective retry at same-case attempt one with neither ordinary retry budget nor remediation rounds consumed. With four stale stalls then a question citing an open case owned by the active child alongside a settled case, ordinary stall remediation dispatches with no fifth stale event.
- [test] The outcome table for B,A,A,A then A after mechanical halt requires needs-human at (4,5). A,B,C,D,D halts mechanically and D on retry requires needs-human at (3,6). Later stale stalls without progress still require human intervention even at attempt one.
- [test] For A,B,C,D,E where the same child cites E without completing a task, the BUILD loop halts mechanically on E at attempt one both uninterrupted and after restarting with four events and appending exactly one. The recorder-to-outcome tests show A,B,C,C then task completion gives C a retry at attempt one, three distinct retries and a mechanical halt on the next distinct case. After child 3 stalls four times, child 4 at equal progress gets its first corrective retry.
- [test] Conductor.run on an otherwise retryable stall writes a needs-human HALT with recovery guidance and dispatches nothing further for either stale-history I/O read failure or failed citation persistence.

## Integration Points

Task 2 owns the BUILD boundary. Task 1 proves history reconstruction beneath it. All criteria are local to the engine and controlled fixtures.

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-11-15-remediation-build-inputs-are-region-state-retired-on-settlement#D1 | no-change | none | Counting reads existing child identifiers and does not move any region artifact. |
| adr-2026-11-15-remediation-build-inputs-are-region-state-retired-on-settlement#D2 | no-change | none | The recording and routing changes occur after parsing and leave judgement relocation intact. |
| adr-2026-11-15-remediation-build-inputs-are-region-state-retired-on-settlement#D3 | no-change | none | Both limits route through existing retry and halt cleanup, leaving retirement conditions unchanged. |
| adr-2026-11-15-remediation-build-inputs-are-region-state-retired-on-settlement#D4 | no-change | none | No change to pre-dispatch flat artifact adoption or region reads. |
| adr-2026-11-15-remediation-build-inputs-are-region-state-retired-on-settlement#D5 | existing | none | classifyBuildStallStaleCitation already excludes mixed active-open questions before recording. |
| adr-2026-11-15-remediation-build-inputs-are-region-state-retired-on-settlement#D6 | task | task-1, task-2 | four corrective retries then writes a mechanical HALT on five with no further dispatch that run |
| adr-2026-11-15-remediation-build-inputs-are-region-state-retired-on-settlement#D7 | task | task-2 | neither ordinary retry budget nor remediation rounds consumed |

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given A, B, A, B, when BUILD cites A again, then the fifth stall halts as `mechanical` with no further dispatch in that run. After the daemon retries, a sixth citation of B halts as `needs-human`. | 1, 2 | "[test] Conductor.run on A,B,A,B,A makes four corrective retries then writes a mechanical HALT on five with no further dispatch that run. A daemon retry citing B writes needs-human on six. All six events have attempt one. Both halts preserve the question verbatim, case ID, owner and halt-clear action." | diff-local |
| Story 1 happy: Given four different stale cases A, B, C, D, when BUILD cites a fifth distinct stale case E, then it halts as `mechanical` even though E is on attempt one. | 1, 2 | "[test] For A,B,C,D,E where the same child cites E without completing a task, the BUILD loop halts mechanically on E at attempt one both uninterrupted and after restarting with four events and appending exactly one. The recorder-to-outcome tests show A,B,C,C then task completion gives C a retry at attempt one, three distinct retries and a mechanical halt on the next distinct case. After child 3 stalls four times, child 4 at equal progress gets its first corrective retry." | diff-local |
| Story 1 negative: Given A, A, when BUILD cites B and then C, then each gets a corrective retry at same-case attempt one without consuming ordinary BUILD retries or remediation rounds. | 1, 2 | "[test] Through BUILD, A,A,B,C gives B and C each a corrective retry at same-case attempt one with neither ordinary retry budget nor remediation rounds consumed. With four stale stalls then a question citing an open case owned by the active child alongside a settled case, ordinary stall remediation dispatches with no fifth stale event." | diff-local |
| Story 1 negative: Given B, A, A, A and the resulting mechanical halt, when a retry cites A again, then the fourth consecutive A requires human intervention even though the cumulative count is only five. | 1, 2 | "[test] The outcome table for B,A,A,A then A after mechanical halt requires needs-human at (4,5). A,B,C,D,D halts mechanically and D on retry requires needs-human at (3,6). Later stale stalls without progress still require human intervention even at attempt one." | diff-local |
| Story 1 negative: Given A, B, C, D, D and the resulting mechanical halt, when a retry cites D again, then the sixth total requires human intervention even though D is only on consecutive attempt three. Later stale stalls without progress still require intervention. | 1, 2 | "[test] The outcome table for B,A,A,A then A after mechanical halt requires needs-human at (4,5). A,B,C,D,D halts mechanically and D on retry requires needs-human at (3,6). Later stale stalls without progress still require human intervention even at attempt one." | diff-local |
| Story 2 happy: Given A, B, C, C followed by a completed task, when C recurs, then BUILD retries at attempt one. Three subsequent distinct stale cases also retry and the next distinct case halts mechanically. | 1, 2 | "[test] For A,B,C,D,E where the same child cites E without completing a task, the BUILD loop halts mechanically on E at attempt one both uninterrupted and after restarting with four events and appending exactly one. The recorder-to-outcome tests show A,B,C,C then task completion gives C a retry at attempt one, three distinct retries and a mechanical halt on the next distinct case. After child 3 stalls four times, child 4 at equal progress gets its first corrective retry." | diff-local |
| Story 2 happy: Given A, B, C, D followed by an engine restart, when the same child cites E without completing a task, then BUILD halts mechanically on the fifth citation. | 1, 2 | "[test] For A,B,C,D,E where the same child cites E without completing a task, the BUILD loop halts mechanically on E at attempt one both uninterrupted and after restarting with four events and appending exactly one. The recorder-to-outcome tests show A,B,C,C then task completion gives C a retry at attempt one, three distinct retries and a mechanical halt on the next distinct case. After child 3 stalls four times, child 4 at equal progress gets its first corrective retry." | diff-local |
| Story 2 negative: Given four stale stalls in child 3, when child 4 first cites a stale case, then child 4 gets its first corrective retry even if both children have the same completed-task count. | 1, 2 | "[test] For A,B,C,D,E where the same child cites E without completing a task, the BUILD loop halts mechanically on E at attempt one both uninterrupted and after restarting with four events and appending exactly one. The recorder-to-outcome tests show A,B,C,C then task completion gives C a retry at attempt one, three distinct retries and a mechanical halt on the next distinct case. After child 3 stalls four times, child 4 at equal progress gets its first corrective retry." | diff-local |
| Story 2 negative: Given four stale stalls, when the next question includes an open case owned by the active child alongside a settled case, then ordinary stall remediation runs without recording a fifth stale citation. | 2 | "[test] Through BUILD, A,A,B,C gives B and C each a corrective retry at same-case attempt one with neither ordinary retry budget nor remediation rounds consumed. With four stale stalls then a question citing an open case owned by the active child alongside a settled case, ordinary stall remediation dispatches with no fifth stale event." | diff-local |
| Story 2 negative: Given an otherwise retryable stale stall, when the event history cannot be read due to an I/O error or the new citation cannot be saved, then BUILD halts as `needs-human` without another dispatch. | 1, 2 | "[test] Conductor.run on an otherwise retryable stall writes a needs-human HALT with recovery guidance and dispatches nothing further for either stale-history I/O read failure or failed citation persistence." | diff-local |
