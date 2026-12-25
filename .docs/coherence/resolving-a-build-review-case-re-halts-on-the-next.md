# Coherence for build review repeat recovery

Medium product track. All four requested outcomes survive both review modes. Eligibility requires affirmative evidence. The proposed fields fit the validated graph and case store and the resumed order excludes held work. No completion depends on a live operator.

| Row class | Cited id(s) | Counterpart id(s) | Verdict | Notes |
|---|---|---|---|---|
| outcome | outcome-1 | story-3, story-4, story-5, story-6 | covered | After an operator resolves the case named in a repeat halt and clears it, an open case the remediation plan routed to BUILD gets a BUILD dispatch before build_review halts on it again. |
| outcome | outcome-2 | story-1 | covered | A single repeat halt names every open already-attempted case it would halt on in that lap, not one per halt. |
| outcome | outcome-3 | story-2 | covered | An operator can see from the halt whether resolving the named case will dispatch BUILD or only advance to the next case. |
| outcome | outcome-4 | story-7 | covered | A feature whose open cases have all been resolved by the operator proceeds past build_review without another case-repeat halt from that same lap. |
| fr | fr-1 | story-1 | covered | See all repeat stops |
| fr | fr-2 | story-2 | covered | Predict the next dispatch |
| fr | fr-3 | story-3, story-4, story-5, story-6 | covered | Prove repair independence, Bind clearance to the correct review, Dispatch eligible repairs first, Recover pending work |
| fr | fr-4 | story-7 | covered | Finish a resolved review |
| story | story-1 | task-3, task-4 | covered | See all repeat stops |
| story | story-2 | task-5, task-6 | covered | Predict the next dispatch |
| story | story-3 | task-1, task-2, task-7 | covered | Prove repair independence |
| story | story-4 | task-8, task-9 | covered | Bind clearance to the correct review |
| story | story-5 | task-10, task-11 | covered | Dispatch eligible repairs first |
| story | story-6 | task-12, task-13 | covered | Recover pending work |
| story | story-7 | task-14, task-15 | covered | Finish a resolved review |
| task | task-1 | story-3 | covered | Retain prerequisite evidence |
| task | task-2 | story-3 | covered | Reject invalid graphs |
| task | task-3 | story-1 | covered | Collect the complete stop before reservation |
| task | task-4 | story-1 | covered | Exclude settled cases |
| task | task-5 | story-2 | covered | Forecast each resolution |
| task | task-6 | story-2 | covered | Distinguish no work from waiting |
| task | task-7 | story-3 | covered | Hold uncertain prerequisites |
| task | task-8 | story-4 | covered | Bind clearance to the halted batch |
| task | task-9 | story-4 | covered | Fence unauthorized resumes |
| task | task-10 | story-5 | covered | Dispatch only ready actions |
| task | task-11 | story-5 | covered | Respect authoritative stops |
| task | task-12 | story-6 | covered | Restore the same authorized order |
| task | task-13 | story-6 | covered | Invalidate changed evidence |
| task | task-14 | story-7 | covered | Settle the resolved batch |
| task | task-15 | story-7 | covered | Retain infrastructure precedence |
| adr | adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication | story-1, story-2, story-3, story-4, story-5, story-6, story-7 | covered | D2 checks prerequisites in tasks 1–2 and 7, retaining one judgment under unchanged evidence. D3 scopes authorization and routing to live work with restart protections in tasks 3–15. D1 and D4–7 preserve existing input filters, limits and filing. |

| Row class | Criterion | Task | Verdict | Quote | Disposition |
|---|---|---|---|---|---|
| criterion | Story 3 happy: Given a repair with explicit independence and a grounded reason, when either review format is validated, then the repair retains its independence evidence. | task-1 | covered | [test] Exercise readRemediationCaseJudgement and validateRemediationCaseGraph with a repair with explicit independence and a grounded reason. When either review format is validated, assert that the repair retains its independence evidence. | diff-local |
| criterion | Story 3 negative: Given a cyclic or foreign prerequisite, when the graph is validated, then the judgment is rejected before any effect. | task-2 | covered | [test] Exercise coordinateBuildReviewAdjudication with a cyclic or foreign prerequisite. When the graph is validated, assert that the judgment is rejected before any effect. | diff-local |
| criterion | Story 1 happy: Given two attempted repeats, a regression and an exhausted lineage, when review stops, then one halt lists all four cases with reasons and scoped recovery actions. | task-3 | covered | [test] Exercise applyBuildReviewOutcome with two attempted repeats, a regression and an exhausted lineage. When review stops, assert that one halt lists all four cases with reasons and scoped recovery actions. | diff-local |
| criterion | Story 1 negative: Given a settled case beside two live repeats, when review stops, then the settled case is absent and neither repeat receives a charge. | task-4 | covered | [test] Exercise coordinateBuildReviewAdjudication with a settled case beside two live repeats. When review stops, assert that the settled case is absent and neither repeat receives a charge. | diff-local |
| criterion | Story 2 happy: Given repair X waiting only for A and repair Y waiting for A and B, when review reports both blockers, then resolving A previews BUILD for X alone and resolving B alone previews waiting for A. | task-5 | covered | [test] Exercise applyBuildReviewOutcome with repair X waiting only for A and repair Y waiting for A and B. When review reports both blockers, assert that resolving A previews BUILD for X alone and resolving B alone previews waiting for A. | diff-local |
| criterion | Story 2 negative: Given a sole repeat with no remaining repair, when review shows its resolution preview, then the preview says no repair remains and promises no BUILD. | task-6 | covered | [test] Exercise applyBuildReviewOutcome with a sole repeat with no remaining repair. When review shows its resolution preview, assert that the preview says no repair remains and promises no BUILD. | diff-local |
| criterion | Story 3 negative: Given an unknown or missing independence judgment, when a partial resume is evaluated, then the uncertain repair stays held. | task-7 | covered | [test] Exercise coordinateBuildReviewAdjudication with an unknown or missing independence judgment. When a partial resume is evaluated, assert that the uncertain repair stays held. | diff-local |
| criterion | Story 4 happy: Given a scoped repeat halt, when the operator clears it, then the clearance event names its batch and feature scope. | task-8 | covered | [test] Exercise dispatchHaltClearCommand with a scoped repeat halt. When the operator clears it, assert that the clearance event names its batch and feature scope. | diff-local |
| criterion | Story 4 negative: Given a stale batch, another child or clearance without resolution, when review resumes, then no partial order or charge is created. | task-9 | covered | [test] Exercise applyBuildReviewOutcome with a stale batch, another child or clearance without resolution. When review resumes, assert that no partial order or charge is created. | diff-local |
| criterion | Story 5 happy: Given repeats A and B, independent X, Y requiring A and Z requiring B, when A is resolved and review cleared, then BUILD receives X and Y before another repeat halt and B and Z remain pending. | task-10 | covered | [test] Exercise Conductor.run with bounded scripted steps with repeats A and B, independent X, Y requiring A and Z requiring B. When A is resolved and review cleared, assert that BUILD receives X and Y before another repeat halt and B and Z remain pending. | diff-local |
| criterion | Story 5 negative: Given exhausted retry budget, blocked consistency or escalation, when a partial resume is requested, then no repair dispatch or extra charge occurs. | task-11 | covered | [test] Exercise applyBuildReviewOutcome with exhausted retry budget, blocked consistency or escalation. When a partial resume is requested, assert that no repair dispatch or extra charge occurs. | diff-local |
| criterion | Story 6 happy: Given an interruption after charging an eligible order, when the same batch resumes, then the same order is recovered with one total charge and retained prior attempts. | task-12 | covered | [test] Exercise Conductor.run with a restart after a charge with an interruption after charging an eligible order. When the same batch resumes, assert that the same order is recovered with one total charge and retained prior attempts. | diff-local |
| criterion | Story 6 negative: Given changed plan or tree evidence, when recovery checks the batch, then the stale preview cannot dispatch work. | task-13 | covered | [test] Exercise applyBuildReviewOutcome with changed plan or tree evidence. When recovery checks the batch, assert that the stale preview cannot dispatch work. | diff-local |
| criterion | Story 7 happy: Given all repeat cases resolved with healthy gates and nothing left to repair, when the same review resumes, then review passes without another repeat halt. | task-14 | covered | [test] Exercise applyBuildReviewOutcome with all repeat cases resolved with healthy gates and nothing left to repair. When the same review resumes, assert that review passes without another repeat halt. | diff-local |
| criterion | Story 7 negative: Given all repeat cases resolved with an uncovered infrastructure failure, when the review resumes, then the infrastructure gate still blocks passage without another repeat halt. | task-15 | covered | [test] Exercise applyBuildReviewOutcome with all repeat cases resolved with an uncovered infrastructure failure. When the review resumes, assert that the infrastructure gate still blocks passage without another repeat halt. | diff-local |
