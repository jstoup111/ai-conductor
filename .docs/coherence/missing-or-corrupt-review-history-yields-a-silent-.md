# Review history recovery

Technical track, M. Four outcomes, no PRD or waivers. All ten criteria have direct integration checks confirmed by the independent judge. The authoritative records are available through local Git and the existing readers. If independent validation fails, refusal is the required result. Verified 99% from the architecture review and named source seams. No outstanding assumptions. CLEAR.

## Traceability

| Row class | Cited id(s) | Counterpart id(s) | Verdict | Quote / Notes |
| --- | --- | --- | --- | --- |
| outcome | outcome-1 | story-3 | covered | For both PRD audit and as-built review, missing, corrupt, ambiguous or over-limit history produces an explicit result naming which history was unavailable and why. |
| outcome | outcome-2 | story-2, story-3 | covered | That result is never a passing verdict, and it never invents continuity with prior laps. |
| outcome | outcome-3 | story-4 | covered | The operator has a recovery path, for example rebuilding history from committed evidence or deliberately proceeding without it, and the choice is recorded. |
| outcome | outcome-4 | story-1 | covered | Fresh history, on a feature's first lap, is distinguishable from lost history. |
| story | story-1 | task-1, task-2 | covered | Prove first use |
| story | story-2 | task-3, task-4 | covered | Keep evidence current |
| story | story-3 | task-5, task-6 | covered | Explain unavailable history |
| story | story-4 | task-7, task-8 | covered | Restart deliberately |
| task | task-1 | story-1 | covered | Persist review authority |
| task | task-2 | story-1 | covered | Initialize only on proven creation |
| task | task-3 | story-2 | covered | Commit reviewer evidence changes |
| task | task-4 | story-2 | covered | Guard enforcement changes and settlement |
| task | task-5 | story-3 | covered | Validate bounded reviewer inputs |
| task | task-6 | story-3 | covered | Enforce admission across validation |
| task | task-7 | story-4 | covered | Authorize scoped operator recovery |
| task | task-8 | story-4 | covered | Apply authorized fresh review |
| adr | adr-2026-08-25-as-built-remediable-findings-bounded-build-route | story-1, story-2, story-3, story-4 | covered | D7 pending evidence, Tasks 4 and 5. Preserve the remaining routing decisions. |
| adr | adr-2026-12-13-prd-audit-lap-history | story-1, story-2, story-3, story-4 | covered | D1, D4 and D6 map to creation, guarded writes and bounded review. Other decisions remain unchanged. |
| adr | adr-2026-12-19-review-history-admission | story-1, story-2, story-3, story-4 | covered | D1 through D4 each have paired tasks for authority, writers, admission and recovery. |
| criterion | Story 1 happy: Given proven new feature creation, when either gate first runs, then it admits empty prior context as first use. | 2 | covered | "Through feature creation and first dispatch, proven new creation authorizes first use with empty prior context independently for both gates." | diff-local |
| criterion | Story 1 negative: Given an existing branch with lost local state, when the engine resumes without independent proof of first use, then neither gate claims first use or clears surviving evidence. | 2 | covered | "On resume of an existing branch with lost local state and no independent first-use proof, neither gate claims first use or clears surviving evidence. Compare ledger and history bytes for attached, reused and fetched branches." | diff-local |
| criterion | Story 2 happy: Given a legitimate repair or pending finding clearance, when review resumes, then both gates recognize the updated evidence and preserve sibling obligations. | 4 | covered | "After legitimate repair or pending finding clearance, resuming either gate recognizes the updated evidence and preserves sibling obligations, including open routes and budget counts." | diff-local |
| criterion | Story 2 negative: Given an interrupted evidence write or stale concurrent update, when either gate resumes, then it refuses uncertain continuity and preserves the winning state. | 4 | covered | "After an interrupted evidence write or stale concurrent update, resuming either gate refuses uncertain continuity and preserves the winning state, including its generation and pending duties." | diff-local |
| criterion | Story 3 happy: Given verified prior evidence within limits, when either gate dispatches, then the reviewer receives the complete applicable prior context. | 5 | covered | "With verified prior evidence within limits, dispatch through either step runner delivers the complete applicable prior context to a fake reviewer, including routed findings and PRD laps respectively." | diff-local |
| criterion | Story 3 negative: Given missing required, corrupt, ambiguously bound or over-limit history for either gate, when dispatch or cached reuse is attempted, then the operator sees the gate, source, cause and recovery action without a dispatch, pass or invented continuity. | 6 | covered | "For either gate with missing required, corrupt, ambiguously bound or over-limit history, attempted dispatch or cached reuse reports gate, source, cause and recovery action, makes zero provider calls, never passes or invents continuity, and leaves evidence intact." | diff-local |
| criterion | Story 3 negative: Given loss during review, when a successful result returns, then it cannot settle the gate or resolve pending repairs. | 6 | covered | "When evidence is lost during review, a returning success from either reviewer cannot settle that gate or resolve pending repairs." | diff-local |
| criterion | Story 4 happy: Given restored and verified enforcement records, when an operator explicitly restarts one blocked gate with a reason, then the choice is durably attributed and that gate runs a fresh review without discarded judgments while preserving active obligations. | 8 | covered | "With restored verified enforcement records, an explicit operator restart with reason through CLI and resume durably attributes the choice to actor and reason for just the blocked gate, runs a fresh review without discarded judgments, preserves active obligations and leaves sibling state intact." | diff-local |
| criterion | Story 4 negative: Given uncertain budgets, open repairs or route duties, when restart is requested, then the exact blocking records are named and neither permission nor extra allowance is granted. | 7 | covered | "At the CLI, uncertain budgets, open repairs or route duties refuse restart, name the exact blocking records and grant neither permission nor additional allowance." | diff-local |
| criterion | Story 4 negative: Given unauthorized, stale, replayed or reasonless recovery, when submitted, then no new authorization is issued and no review is started. | 7 | covered | "Unauthorized, stale, replayed or reasonless recovery produces no new authorization and starts no review." | diff-local |
