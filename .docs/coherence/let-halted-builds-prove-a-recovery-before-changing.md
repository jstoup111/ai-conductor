# Coherence review for #3747

Tier M. The live gate owns advancement. Trial success alone grants one exact publication.

## Traceability

| Row class | Cited id(s) | Counterpart id(s) | Verdict | Quote or basis |
|---|---|---|---|---|
| outcome | outcome-1 | story-1, story-2 | covered | For an eligible task-evidence halt, the harness can try one bounded candidate repair in isolation, using the verifier that owns the evidence. Start with the post-rebase incident as a replay case. |
| outcome | outcome-2 | story-2, story-5 | covered | A failed or interrupted rehearsal leaves live task state, branches, approvals, and external systems untouched. It reports the failed check so the operator can act on it. |
| outcome | outcome-3 | story-3, story-4 | covered | A passing rehearsal permits only the specific preauthorized repair. If the live revision or relevant evidence changes, the proposal expires. After applying it once the original gate verifies the live state before the feature resumes. |
| outcome | outcome-4 | story-1, story-2, story-3 | covered | Missing behavioral proof, a required human decision, and a scope or coverage waiver cannot be manufactured by rehearsal. Restarting the daemon cannot reapply the repair or refresh the attempt allowance. |
| outcome | outcome-5 | story-5 | covered | The existing event history shows what was tried, its evidence, and whether it advanced the live gate. |
| fr | fr-1 | story-1 | covered | An authorized operator can try one specific task-record correction per completed-build evidence halt after rebase against the owning verifier in isolation. No restart or alternate proposal replenishes the attempt. |
| fr | fr-2 | story-2 | covered | Refused and interrupted trials identify the failed or incomplete check without changing live tasks, branches, approvals or external systems. Missing proof, outstanding judgement and required human decisions remain unresolved. |
| fr | fr-3 | story-3 | covered | Only the preauthorized correction that passed may take effect once. A changed revision or relevant evidence invalidates it. |
| fr | fr-4 | story-4 | covered | The original gate must verify the corrected live state before normal resume is permitted. A failed or uncertain check keeps the halt. |
| fr | fr-5 | story-5 | covered | The operator can inspect the attempt, evidence, refusal or interruption and live gate outcome in ordinary feature history. |
| story | story-1 | task-1, task-2, task-11 | covered | Authorize one trial |
| story | story-2 | task-3, task-4 | covered | Protect missing proof |
| story | story-3 | task-5, task-6, task-7 | covered | Apply the exact correction |
| story | story-4 | task-8 | covered | Verify before resume |
| story | story-5 | task-9, task-10 | covered | Inspect recovery |
| task | task-1 | story-1 | covered | Reserve a single generation |
| task | task-2 | story-1 | covered | Identify eligible post-rebase halts |
| task | task-3 | story-2 | covered | Separate task close preparation |
| task | task-4 | story-2 | covered | Prove eligibility on the incident replay |
| task | task-5 | story-3 | covered | Serialize recovery with competing writers |
| task | task-6 | story-3 | covered | Bind and expire stale proposals |
| task | task-7 | story-3 | covered | Publish the approved row |
| task | task-8 | story-4 | covered | Keep live verification mandatory |
| task | task-9 | story-5 | covered | Record recovery in feature history |
| task | task-10 | story-5 | covered | Recover interrupted operations |
| task | task-11 | story-1 | covered | Expose the operator recovery command |
| adr | adr-2026-12-24-task-recovery-rehearsal | story-1, story-2, story-3, story-4, story-5 | covered | D1 reserves a generation before trial. D2 reuses proof checks in memory. D3 guards publication and clearance. D4 accounts for interruption on the ordinary spine. |

## Acceptance criteria

| Row class | Criterion | Task | Verdict | Done when quote | Disposition |
|---|---|---|---|---|---|
| criterion | Story 1 happy: Given an interactive authorized operator and a new completed BUILD evidence halt after rebase, when the operator supplies one task, indexed test citations and rationale, then the owning verifier tries that correction once in isolation. | task-11 | covered | "[test] Through the registered CLI an interactive authorized operator supplying one task, indexed citations and rationale at a new completed BUILD evidence halt after rebase invokes one isolated trial with the owning verifier. The positive fixture publishes and verifies once. The missing-marker fixture names the defect without writes to tasks or branches." | diff-local |
| criterion | Story 1 negative: Given a consumed halt, when a restarted process requests another trial with different citations, then it refuses without running the verifier again. | task-11 | covered | "[test] After restart different citations against the consumed halt are refused before verification. Help, malformed input, missing authorization, noninteractive sessions and other halt classes never reserve or mutate." | diff-local |
| criterion | Story 2 happy: Given the corrected #3547 replay with committed title, coverage marker, task provenance and a matching resolved judgement, when the operator tries the citation, then the verifier prepares the correction without editing tests. | task-4 | covered | "[test] The corrected #3547 replay with committed title, marker, task provenance and matching resolved judgement prepares the correction without editing tests." | diff-local |
| criterion | Story 2 negative: Given the original missing marker, an open obligation or a missing required judgement, when the trial runs, then it names the failed check without changing tasks, branches, approvals or external systems. | task-4 | covered | "[test] The missing marker, open obligation or missing required judgement identifies the failed check and leaves tasks, branches, approvals and external systems unchanged. Missing test, stale start, ambiguous scope, pending decision or waiver also refuses." | diff-local |
| criterion | Story 3 happy: Given a passing trial with unchanged authority and inputs, when the engine publishes the correction, then only the approved task record changes once. | task-7 | covered | "[test] An unchanged passing proposal changes only the approved task record once. Competing calls and restart before or after rename never repeat publication. Injected write failure leaves original bytes intact." | diff-local |
| criterion | Story 3 negative: Given a changed revision or relevant evidence after preparation, when publication is attempted, then the proposal expires with no task write. | task-6 | covered | "[test] A changed revision or relevant evidence after preparation expires the proposal with no task write. Test each binding including operator revocation, plan, stories, cursor, status, approvals, replaced halt and unreadable proof." | diff-local |
| criterion | Story 4 happy: Given a published correction and passing original live gate, when verification finishes, then the feature remains halted until normal operator clearance. | task-8 | covered | "[test] The original live BUILD gate runs after publication from both eligible flat producers and success leaves HALT until ordinary authorized clearance." | diff-local |
| criterion | Story 4 negative: Given an applied correction and failing or uncertain live gate, when clearance is requested, then the feature stays halted until that gate passes. | task-8 | covered | "[test] Failure, exception or uncertain application keeps the feature halted on clearance until fresh gate success. Changed evidence after a pass is rechecked. Unrelated halt clearance is unchanged." | diff-local |
| criterion | Story 5 happy: Given a completed attempt, when the operator reads ordinary feature history, then it shows the task, evidence reference, trial result and whether the gate advanced. | task-9 | covered | "[test] Ordinary feature history shows the task, evidence reference, trial result and whether the gate advanced for pass, refusal and live failure. Missing intent persistence prevents the corresponding action." | diff-local |
| criterion | Story 5 negative: Given interruption during rehearsal, when the operator next accesses recovery, then history identifies the incomplete check and the attempt stays spent with tasks, branches, approvals and external systems unchanged. | task-10 | covered | "[test] Interruption during rehearsal is identified by incomplete check in history on next access, with the attempt spent and tasks, branches, approvals and external systems unchanged. A crash near publication only rechecks, never reapplies. Failed reconciliation stays blocked." | diff-local |
