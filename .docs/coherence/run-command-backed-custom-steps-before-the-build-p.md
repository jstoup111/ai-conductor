# Coherence: Command-backed custom steps

Medium product scope, originating in chat. No tracker outcomes are staged. The command variant enters BUILD through configuration with no independent skill step. Bounded completion tests own both exits. Local Git checks establish admission before publication, while restart and CLI tests own recovery. A command can fail with retained guard, fail cleanly or succeed with a verified commit. The existing static gate retains the final verdict.

| Row class | Cited id(s) | Counterpart id(s) | Verdict | Notes |
|---|---|---|---|---|
| fr | fr-1 | story-1 | covered | Declare automation |
| fr | fr-2 | story-2 | covered | Run at the right point |
| fr | fr-3 | story-3 | covered | Bound failures |
| fr | fr-4 | story-4 | covered | Commit only by permission |
| fr | fr-5 | story-5, story-6 | covered | Restrict the change and Recover safely |
| fr | fr-6 | story-7 | covered | Validate the final revision |
| fr | fr-7 | story-8 | covered | Observe command outcomes |
| story | story-1 | task-1, task-2, task-3 | covered | Declare automation |
| story | story-2 | task-4, task-5 | covered | Run at the right point |
| story | story-3 | task-6, task-7 | covered | Bound failures |
| story | story-4 | task-8, task-9, task-10 | covered | Commit only by permission |
| story | story-5 | task-11, task-12, task-13 | covered | Restrict the change |
| story | story-6 | task-14, task-15, task-16 | covered | Recover safely |
| story | story-7 | task-17, task-18 | covered | Validate the final revision |
| story | story-8 | task-19, task-20 | covered | Observe command outcomes |
| task | task-1 | story-1 | covered | Select command entries |
| task | task-2 | story-1 | covered | Validate command declarations |
| task | task-3 | story-1 | covered | Preserve skill routing |
| task | task-4 | story-2 | covered | Execute at both exits |
| task | task-5 | story-2 | covered | Respect earlier floors |
| task | task-6 | story-3 | covered | Retry clean failures |
| task | task-7 | story-3 | covered | Bound command execution |
| task | task-8 | story-4 | covered | Write approved results |
| task | task-9 | story-4 | covered | Skip empty results |
| task | task-10 | story-4 | covered | Refuse unauthorized edits |
| task | task-11 | story-5 | covered | Resolve feature scope |
| task | task-12 | story-5 | covered | Reject mixed edits |
| task | task-13 | story-5 | covered | Fence stale results |
| task | task-14 | story-6 | covered | Clear after cleanup |
| task | task-15 | story-6 | covered | Protect interrupted output |
| task | task-16 | story-6 | covered | Block premature recovery |
| task | task-17 | story-7 | covered | Cache final validation |
| task | task-18 | story-7 | covered | Reject failed validation |
| task | task-19 | story-8 | covered | Publish command outcomes |
| task | task-20 | story-8 | covered | Report command failures |
| adr | adr-2026-12-19-command-backed-build-steps | story-1, story-2, story-3, story-4, story-5, story-6, story-7, story-8 | covered | D1 selects and validates the variant. D2 orders execution and validates the final revision. D3 limits all writes to proven scope. D4 retains authority across interruption until cleanup. D5 distinguishes clean failures from manual stops and records results. |

| Row class | Criterion | Task | Verdict | Quote | Disposition |
|---|---|---|---|---|---|
| criterion | Story 1 happy: Given a valid command declaration with a pre-check, when configuration loads, then BUILD owns the named command and the ordinary step registry excludes it. | task-1 | covered | [test] In "Select command entries", exercise project config loader and buildStepRegistry with a valid command declaration with a pre-check. Assert that BUILD owns the named command and the ordinary step registry excludes it. | diff-local |
| criterion | Story 1 negative: Given a blank command, invalid timeout or commit setting, missing pre-check, mixed skill or unsupported field, when loading, then configuration rejects the declaration naming the error. | task-2 | covered | [test] In "Validate command declarations", exercise project config validator with a blank command, invalid timeout or commit setting, missing pre-check, mixed skill or unsupported field. Assert that configuration rejects the declaration naming the error. | diff-local |
| criterion | Story 1 negative: Given a project without command steps, when loaded and run, then existing skill routing and pre-check behavior remain unchanged. | task-3 | covered | [test] In "Preserve skill routing", exercise Conductor BUILD entry with a project without command steps. Assert that existing skill routing and pre-check behavior remain unchanged. | diff-local |
| criterion | Story 2 happy: Given eligible normal or exhausted completion, when two commands are configured, then both run in order in the current worktree without model calls before the static check. | task-4 | covered | [test] In "Execute at both exits", exercise Conductor completion and exhaustion routes with eligible normal or exhausted completion. Assert that both run in order in the current worktree without model calls before the static check. | diff-local |
| criterion | Story 2 negative: Given an unmet earlier completion requirement, when BUILD evaluates that route, then no command runs. | task-5 | covered | [test] In "Respect earlier floors", exercise Conductor route probes with an unmet earlier completion requirement. Assert that no command runs. | diff-local |
| criterion | Story 3 happy: Given a clean command failure with retry budget, when BUILD evaluates it, then the existing retry reports the step and skips later commands and validation. | task-6 | covered | [test] In "Retry clean failures", exercise Conductor retry loop with a clean command failure with retry budget. Assert that the existing retry reports the step and skips later commands and validation. | diff-local |
| criterion | Story 3 negative: Given a clean timeout at exhaustion, when the time limit expires, then the command is stopped and BUILD halts without advancement. | task-7 | covered | [test] In "Bound command execution", exercise Conductor exhausted BUILD with fake timer and process adapter with a clean timeout at exhaustion. Assert that the command is stopped and BUILD halts without advancement. | diff-local |
| criterion | Story 4 happy: Given a successful authorized edit, when the command finishes, then one guarded commit contains exactly its changes and leaves a clean worktree. | task-8 | covered | [test] In "Write approved results", exercise command finalizer against a local Git repository with a successful authorized edit. Assert that one guarded commit contains exactly its changes and leaves a clean worktree. | diff-local |
| criterion | Story 4 negative: Given unchanged output, when the command succeeds, then no commit is created. | task-9 | covered | [test] In "Skip empty results", exercise command finalizer with unchanged output. Assert that no commit is created. | diff-local |
| criterion | Story 4 negative: Given edits without commit permission, when the command returns, then no commit is made and the edits remain for manual cleanup. | task-10 | covered | [test] In "Refuse unauthorized edits", exercise command finalizer with edits without commit permission. Assert that no commit is made and the edits remain for manual cleanup. | diff-local |
| criterion | Story 5 happy: Given an ordinary feature or stacked child, when an authorized command edits only regular tracked files already changed relative to its own base, then the scoped commit succeeds. | task-11 | covered | [test] In "Resolve feature scope", exercise scope admission and guarded local Git commit with an ordinary feature or stacked child. When an authorized command edits only regular tracked files already changed relative to its own base, assert that the scoped commit succeeds. | diff-local |
| criterion | Story 5 negative: Given a valid edit mixed with a protected, unrelated, untracked, deleted, staged or nonregular path, when inspected, then the entire commit is refused. | task-12 | covered | [test] In "Reject mixed edits", exercise command scope validator with a valid edit mixed with a protected, unrelated, untracked, deleted, staged or nonregular path. Assert that the entire commit is refused. | diff-local |
| criterion | Story 5 negative: Given uncertain scope, revision drift or a restack in progress, when committing, then no automatic commit is admitted. | task-13 | covered | [test] In "Fence stale results", exercise guarded commit admission with uncertain scope, revision drift or a restack in progress. Assert that no automatic commit is admitted. | diff-local |
| criterion | Story 6 happy: Given a stopped owner and manually cleaned tree, when authorized halt clearance with rationale succeeds, then BUILD can resume. | task-14 | covered | [test] In "Clear after cleanup", exercise interactive halt clearance and subsequent Conductor resume with a stopped owner and manually cleaned tree. When authorized halt clearance with rationale succeeds, assert that BUILD can resume. | diff-local |
| criterion | Story 6 negative: Given a rejected dirty result or interrupted command, when retry or restart occurs, then the retained guard prevents dispatch and automatic staging and preserves edits. | task-15 | covered | [test] In "Protect interrupted output", exercise Conductor restart and settled-work entry with a rejected dirty result or interrupted command. Assert that the retained guard prevents dispatch and automatic staging and preserves edits. | diff-local |
| criterion | Story 6 negative: Given a live owner or remaining dirt, when clearing the halt, then clearance fails and the guard remains. | task-16 | covered | [test] In "Block premature recovery", exercise halt clear CLI with a live owner or remaining dirt. Assert that clearance fails and the guard remains. | diff-local |
| criterion | Story 7 happy: Given a command commit followed by passing validation, when the same revision is evaluated again in process, then validation ran on the new revision and neither commands nor validation repeat. | task-17 | covered | [test] In "Cache final validation", exercise Conductor repeated completion probe with a command commit followed by passing validation. Assert that validation ran on the new revision and neither commands nor validation repeat. | diff-local |
| criterion | Story 7 negative: Given a failing static check on the resulting revision, when completion is evaluated on either route, then advancement is blocked and the failure is not cached. | task-18 | covered | [test] In "Reject failed validation", exercise Conductor static pre-check routes with a failing static check on the resulting revision. Assert that advancement is blocked and the failure is not cached. | diff-local |
| criterion | Story 8 happy: Given successful commands with and without changes, when run events are read, then each named result identifies its outcome and only the committed result includes its revision. | task-19 | covered | [test] In "Publish command outcomes", exercise persisted Conductor event stream with successful commands with and without changes. Assert that each named result identifies its outcome and only the committed result includes its revision. | diff-local |
| criterion | Story 8 negative: Given a failed or interrupted command, when its failure is detected, then the recorded result names the command and bounded reason. | task-20 | covered | [test] In "Report command failures", exercise persisted Conductor event stream with a failed or interrupted command. Assert that the recorded result names the command and bounded reason. | diff-local |
