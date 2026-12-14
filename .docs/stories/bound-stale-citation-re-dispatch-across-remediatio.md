**Status:** Accepted

# Bound stale citations across remediation cases

Technical track for jstoup111/ai-conductor#3739. Each letter represents one BUILD
stall citing a settled case or a case owned by another child. A repeated letter
identifies the same case. Sequences start with fresh counts for one stalled child
and no task completion unless stated otherwise.

## Story 1: Stop repeated stalls even when the cited case changes

As an operator, I want BUILD to stop spending retries on stale cases when no task completes.

### Acceptance Criteria

#### Happy Path
- Given A, B, A, B, when BUILD cites A again, then the fifth stall halts as `mechanical` with no further dispatch in that run. After the daemon retries, a sixth citation of B halts as `needs-human`.
- Given four different stale cases A, B, C, D, when BUILD cites a fifth distinct stale case E, then it halts as `mechanical` even though E is on attempt one.

#### Negative Paths
- Given A, A, when BUILD cites B and then C, then each gets a corrective retry at same-case attempt one without consuming ordinary BUILD retries or remediation rounds.
- Given B, A, A, A and the resulting mechanical halt, when a retry cites A again, then the fourth consecutive A requires human intervention even though the cumulative count is only five.
- Given A, B, C, D, D and the resulting mechanical halt, when a retry cites D again, then the sixth total requires human intervention even though D is only on consecutive attempt three. Later stale stalls without progress still require intervention.

### Done When
- [ ] A dispatch trace for A, B, A, B, A, B shows four corrective retries and the two halt classes in order, with six stale events each reporting same-case attempt one.
- [ ] Both halts retain the original question verbatim and identify the current case, its owner and the existing halt-clear action.

## Story 2: Keep retry history until the stalled child makes progress

As an operator, I want a fresh chance to recover after completing a task and consistent limits across restarts.

### Acceptance Criteria

#### Happy Path
- Given A, B, C, C followed by a completed task, when C recurs, then BUILD retries at attempt one. Three subsequent distinct stale cases also retry and the next distinct case halts mechanically.
- Given A, B, C, D followed by an engine restart, when the same child cites E without completing a task, then BUILD halts mechanically on the fifth citation.

#### Negative Paths
- Given four stale stalls in child 3, when child 4 first cites a stale case, then child 4 gets its first corrective retry even if both children have the same completed-task count.
- Given four stale stalls, when the next question includes an open case owned by the active child alongside a settled case, then ordinary stall remediation runs without recording a fifth stale citation.
- Given an otherwise retryable stale stall, when the event history cannot be read due to an I/O error or the new citation cannot be saved, then BUILD halts as `needs-human` without another dispatch.

### Done When
- [ ] The progress scenario shows same-case attempts one and two for C before completion and one afterward, with the first halt at the fifth post-completion stall.
- [ ] A restarted run reaches the same halt as the uninterrupted run using the original four events and exactly one new citation.
- [ ] An I/O failure leaves a human-actionable halt and zero corrective dispatches.
