# Implementation Plan: Run command-backed custom steps before BUILD validation

**Design:** adr-2026-12-19-command-backed-build-steps
**Stories:** .docs/stories/run-command-backed-custom-steps-before-the-build-p.md
**Conflict check:** Clean

## Technical Approach

Extend BUILD's existing pre-check sequence in the active checkout. Commands are trusted and idempotent. The guard is current write authority, never telemetry. Acquire it before launching, retain it on interruption or unsafe output, and release it only after verified settlement or authorized recovery. Use the current project test adapter boundaries. Bound orchestration at the first observed outcome with a finite dispatch budget, fake all providers and process control, and use temporary local Git only for real repository semantics. Exercise commands through injected runners. Each task owns its listed criterion at the named layer.

## Tasks

### Task 1: Select command entries
**Story:** Story 1
**Type:** happy-path
**Dependencies:** none
**Files:** `src/conductor/src/engine/config.ts`, `src/conductor/src/types/config.ts`, `src/conductor/src/engine/steps.ts`, `src/conductor/src/daemon-cli.ts`, `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/engineer/land-spec.ts`, `src/conductor/test/engine/build-command-config.test.ts`

**Steps:**
1. Write the configuration integration case "Select command entries" for S1.1 in src/conductor/test/engine/build-command-config.test.ts. Observe RED through scoped-run.
2. Extend typed project steps and CONFIG_CONSUMER_KEY_SETS. Select command entries by at: before_build_pre_check. Keep declaration order and separate them from buildStepRegistry, ordinary skill/model selection and feature-applicability lists at land, daemon discovery and runtime.
3. Verify GREEN with scoped-run on affected tests and commit "Select command entries".

**Done when:**
- [test] In "Select command entries", exercise project config loader and buildStepRegistry with a valid command declaration with a pre-check. Assert that BUILD owns the named command and the ordinary step registry excludes it.
- [test] Selected values carry command, commit false and 300 seconds by default. Explicit true and positive integer timeout survive loading.

### Task 2: Validate command declarations
**Story:** Story 1
**Type:** negative-path
**Dependencies:** Task 1
**Files:** `src/conductor/src/engine/config.ts`, `src/conductor/test/engine/build-command-config.test.ts`

**Steps:**
1. Write the configuration integration case "Validate command declarations" for S1.2 in src/conductor/test/engine/build-command-config.test.ts. Observe RED through scoped-run.
2. In the existing custom validation branch require a non-built-in name, exact point, configured static pre_check, nonempty command, positive integer timeout_seconds and boolean commit when supplied. Allow only these four fields and reject ordinary after references to commands.
3. Verify GREEN with scoped-run on affected tests and commit "Validate command declarations".

**Done when:**
- [test] In "Validate command declarations", exercise project config validator with a blank command, invalid timeout or commit setting, missing pre-check, mixed skill or unsupported field. Assert that configuration rejects the declaration naming the error.
- [test] Rejected declarations identify the entry and field. Built-in override and sibling ordering fixtures fail before dispatch.

### Task 3: Preserve skill routing
**Story:** Story 1
**Type:** negative-path
**Dependencies:** Task 1
**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/test/engine/build-command.test.ts`

**Steps:**
1. Write the bounded orchestration case "Preserve skill routing" for S1.3 in src/conductor/test/engine/build-command.test.ts. Observe RED through scoped-run.
2. Branch around the command path on empty selection while retaining the durable guard check from Task 15 when present. Compare skill-only routing with a plain static pre-check fixture.
3. Verify GREEN with scoped-run on affected tests and commit "Preserve skill routing".

**Done when:**
- [test] In "Preserve skill routing", exercise Conductor BUILD entry with a project without command steps. Assert that existing skill routing and pre-check behavior remain unchanged.
- [test] No configured command means no command process or command event.

### Task 4: Execute at both exits
**Story:** Story 2
**Type:** happy-path
**Dependencies:** Task 1, Task 2, Task 8, Task 9, Task 10, Task 15
**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/build-command.ts`, `src/conductor/src/engine/full-suite-executor.ts`, `src/conductor/test/engine/build-command.test.ts`

**Steps:**
1. Write the bounded orchestration case "Execute at both exits" for S2.1 in src/conductor/test/engine/build-command.test.ts. Observe RED through scoped-run.
2. Use buildPreCheckMissReason after each existing floor. Follow runBuildPreCheck and executeFullSuite one entry at a time with root cwd, configured timeout and process cleanup. Claim guard before spawn, finalize before proceeding. Cover no-work confirmation and retry exhaustion. No provider or separate checkout.
3. Verify GREEN with scoped-run on affected tests and commit "Execute at both exits".

**Done when:**
- [test] In "Execute at both exits", exercise Conductor completion and exhaustion routes with eligible normal or exhausted completion. Assert that both run in order in the current worktree without model calls before the static check.
- [test] A no-work confirmation runs the same guarded command sequence. No suite evidence or second checkout is created.

### Task 5: Respect earlier floors
**Story:** Story 2
**Type:** negative-path
**Dependencies:** Task 4
**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/test/engine/build-command.test.ts`

**Steps:**
1. Write the bounded orchestration case "Respect earlier floors" for S2.2 in src/conductor/test/engine/build-command.test.ts. Observe RED through scoped-run.
2. Keep ordinary task, dirty-tree, simplify and nudge checks ahead of commands. Escape still needs prior movement, clean state and simplify clearance. Keep command dispatch out of unrelated read-only inspections.
3. Verify GREEN with scoped-run on affected tests and commit "Respect earlier floors".

**Done when:**
- [test] In "Respect earlier floors", exercise Conductor route probes with an unmet earlier completion requirement. Assert that no command runs.
- [test] Exhausted attempts without movement and ordinary unresolved tasks both skip command execution.

### Task 6: Retry clean failures
**Story:** Story 3
**Type:** happy-path
**Dependencies:** Task 4
**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/build-command.ts`, `src/conductor/test/engine/build-command.test.ts`

**Steps:**
1. Write the bounded orchestration case "Retry clean failures" for S3.1 in src/conductor/test/engine/build-command.test.ts. Observe RED through scoped-run.
2. After proven clean failure release ownership and return BUILD_PRE_CHECK_FAILED_PREFIX with entry name and bounded output, retaining stall exemption and the existing retry hint. Stop iteration.
3. Verify GREEN with scoped-run on affected tests and commit "Retry clean failures".

**Done when:**
- [test] In "Retry clean failures", exercise Conductor retry loop with a clean command failure with retry budget. Assert that the existing retry reports the step and skips later commands and validation.
- [test] A nonzero clean exit consumes only existing retry allowance and supplies at most 40 output lines.

### Task 7: Bound command execution
**Story:** Story 3
**Type:** negative-path
**Dependencies:** Task 4
**Files:** `src/conductor/src/engine/build-command.ts`, `src/conductor/src/engine/full-suite-executor.ts`, `src/conductor/src/engine/conductor.ts`, `src/conductor/test/engine/build-command.test.ts`

**Steps:**
1. Write the runner and exhaustion integration case "Bound command execution" for S3.2 in src/conductor/test/engine/build-command.test.ts. Observe RED through scoped-run.
2. Use executeFullSuite with the entry timeout and existing process-tree cleanup. Expose a clean timeout failure to the exhausted branch. Uncertain cleanup retains ownership for Task 15.
3. Verify GREEN with scoped-run on affected tests and commit "Bound command execution".

**Done when:**
- [test] In "Bound command execution", exercise Conductor exhausted BUILD with fake timer and process adapter with a clean timeout at exhaustion. Assert that the command is stopped and BUILD halts without advancement.
- [test] No later entry or static command runs after a timeout.

### Task 8: Write approved results
**Story:** Story 4
**Type:** happy-path
**Dependencies:** Task 11, Task 12, Task 13, Task 15
**Files:** `src/conductor/src/engine/build-command.ts`, `src/conductor/src/engine/guarded-engine-commit.ts`, `src/conductor/test/engine/build-command-scope.test.ts`

**Steps:**
1. Write the local Git integration case "Write approved results" for S4.1 in src/conductor/test/engine/build-command-scope.test.ts. Observe RED through scoped-run.
2. Reuse guarded-engine-commit temporary index, ordinary hooks, signing, coauthor and old-HEAD compare-and-swap. Use literal pathspecs, expected tree and old revision checks before moving refs. Verify resulting parent, tree and actual index cleanliness. Keep failures guarded.
3. Verify GREEN with scoped-run on affected tests and commit "Write approved results".

**Done when:**
- [test] In "Write approved results", exercise command finalizer against a local Git repository with a successful authorized edit. Assert that one guarded commit contains exactly its changes and leaves a clean worktree.
- [test] A pre-commit refusal leaves edits inspectable. The automatic commit carries the approved paths and bytes without task attribution.

### Task 9: Skip empty results
**Story:** Story 4
**Type:** negative-path
**Dependencies:** Task 8
**Files:** `src/conductor/src/engine/build-command.ts`, `src/conductor/test/engine/build-command-scope.test.ts`

**Steps:**
1. Write the local Git integration case "Skip empty results" for S4.2 in src/conductor/test/engine/build-command-scope.test.ts. Observe RED through scoped-run.
2. Release a successful guard only after confirming unchanged branch, HEAD, index and clean worktree. Bypass commit on no diff.
3. Verify GREEN with scoped-run on affected tests and commit "Skip empty results".

**Done when:**
- [test] In "Skip empty results", exercise command finalizer with unchanged output. Assert that no commit is created.
- [test] A clean no-op preserves the original HEAD and admits the next command.

### Task 10: Refuse unauthorized edits
**Story:** Story 4
**Type:** negative-path
**Dependencies:** Task 8
**Files:** `src/conductor/src/engine/build-command.ts`, `src/conductor/test/engine/build-command-scope.test.ts`

**Steps:**
1. Write the local Git integration case "Refuse unauthorized edits" for S4.3 in src/conductor/test/engine/build-command-scope.test.ts. Observe RED through scoped-run.
2. Apply deny-by-default before staging, retaining ownership for manual recovery on visible edits without permission.
3. Verify GREEN with scoped-run on affected tests and commit "Refuse unauthorized edits".

**Done when:**
- [test] In "Refuse unauthorized edits", exercise command finalizer with edits without commit permission. Assert that no commit is made and the edits remain for manual cleanup.
- [test] Unpermitted edits do not reach the Git staging adapter.

### Task 11: Resolve feature scope
**Story:** Story 5
**Type:** happy-path
**Dependencies:** none
**Files:** `src/conductor/src/engine/build-command-scope.ts`, `src/conductor/src/engine/full-suite-verifier.ts`, `src/conductor/test/engine/build-command-scope.test.ts`

**Steps:**
1. Write the local Git integration case "Resolve feature scope" for S5.1 in src/conductor/test/engine/build-command-scope.test.ts. Observe RED through scoped-run.
2. Extract selectionBase from full-suite-verifier for reuse with its origin default merge-base and resolveChildBase parent logic. Freeze active context and eligible regular tracked paths changed between that base and HEAD using NUL-delimited names. Exercise ordinary and stacked commit admission through the existing guarded commit helper.
3. Verify GREEN with scoped-run on affected tests and commit "Resolve feature scope".

**Done when:**
- [test] In "Resolve feature scope", exercise scope admission and guarded local Git commit with an ordinary feature or stacked child. When an authorized command edits only regular tracked files already changed relative to its own base, assert that the scoped commit succeeds.
- [test] A stacked fixture admits child-touched files and excludes parent-only files.

### Task 12: Reject mixed edits
**Story:** Story 5
**Type:** negative-path
**Dependencies:** Task 11
**Files:** `src/conductor/src/engine/build-command-scope.ts`, `src/conductor/test/engine/build-command-scope.test.ts`

**Steps:**
1. Write the local Git integration case "Reject mixed edits" for S5.2 in src/conductor/test/engine/build-command-scope.test.ts. Observe RED through scoped-run.
2. Compare all visible untracked, staged and unstaged paths without rename folding, preserving whitespace. Require tracked regular file mode unchanged, content-only unstaged edits and no protected artifacts or .pipeline paths. Freeze byte identities and reject the whole candidate before staging.
3. Verify GREEN with scoped-run on affected tests and commit "Reject mixed edits".

**Done when:**
- [test] In "Reject mixed edits", exercise command scope validator with a valid edit mixed with a protected, unrelated, untracked, deleted, staged or nonregular path. Assert that the entire commit is refused.
- [test] A mode change, symbolic link or nested untracked file mixed with valid content blocks all staging.

### Task 13: Fence stale results
**Story:** Story 5
**Type:** negative-path
**Dependencies:** Task 11
**Files:** `src/conductor/src/engine/guarded-engine-commit.ts`, `src/conductor/src/engine/build-command-scope.ts`, `src/conductor/test/engine/build-command-scope.test.ts`

**Steps:**
1. Write the local Git integration case "Fence stale results" for S5.3 in src/conductor/test/engine/build-command-scope.test.ts. Observe RED through scoped-run.
2. Recheck scope, branch, child, parent, old HEAD and contents at admission. Extend the journal fence and temporary-index helper with optional expected identity. Fail closed on unreadable state, changed proposed tree after hooks and moving restack.
3. Verify GREEN with scoped-run on affected tests and commit "Fence stale results".

**Done when:**
- [test] In "Fence stale results", exercise guarded commit admission with uncertain scope, revision drift or a restack in progress. Assert that no automatic commit is admitted.
- [test] Injected parent movement, hook-altered staged bytes and unknown bases leave the candidate unpublished.

### Task 14: Clear after cleanup
**Story:** Story 6
**Type:** happy-path
**Dependencies:** Task 15
**Files:** `src/conductor/src/engine/halt-clear-cli.ts`, `src/conductor/src/engine/build-command-guard.ts`, `src/conductor/test/engine/halt-clear-cli.test.ts`

**Steps:**
1. Write the CLI integration case "Clear after cleanup" for S6.1 in src/conductor/test/engine/halt-clear-cli.test.ts. Observe RED through scoped-run.
2. Use dispatchHaltClearCommand interactive authority, rationale and audit. Check matching branch and child, owner stopped and clean index and worktree before releasing the retained guard under exclusive ownership. Preserve refusal on failed authorization or audit.
3. Verify GREEN with scoped-run on affected tests and commit "Clear after cleanup".

**Done when:**
- [test] In "Clear after cleanup", exercise interactive halt clearance and subsequent Conductor resume with a stopped owner and manually cleaned tree. When authorized halt clearance with rationale succeeds, assert that BUILD can resume.
- [test] Clearance records operator authorization. Unrelated halt clearance remains unchanged.

### Task 15: Protect interrupted output
**Story:** Story 6
**Type:** negative-path
**Dependencies:** none
**Files:** `src/conductor/src/engine/build-command-guard.ts`, `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/build-work-commit.ts`, `src/conductor/test/engine/build-command.test.ts`

**Steps:**
1. Write the restart integration case "Protect interrupted output" for S6.2 in src/conductor/test/engine/build-command.test.ts. Observe RED through scoped-run.
2. Persist exclusive write authority under the worktree Git directory before spawn. Store command, owner identity, child and branch. Validate ownership on release. Before dispatch, completion, retries, exhausted routing and settled-work staging refuse a retained, malformed or indeterminate guard even without command config. Route directly to needs-human with inspection and clearance guidance. Never delete edits.
3. Verify GREEN with scoped-run on affected tests and commit "Protect interrupted output".

**Done when:**
- [test] In "Protect interrupted output", exercise Conductor restart and settled-work entry with a rejected dirty result or interrupted command. Assert that the retained guard prevents dispatch and automatic staging and preserves edits.
- [test] Only an exclusive owner starts a command. Unreadable state or removed config cannot bypass a retained guard.

### Task 16: Block premature recovery
**Story:** Story 6
**Type:** negative-path
**Dependencies:** Task 14
**Files:** `src/conductor/src/engine/halt-clear-cli.ts`, `src/conductor/src/engine/build-command-guard.ts`, `src/conductor/test/engine/halt-clear-cli.test.ts`

**Steps:**
1. Write the CLI integration case "Block premature recovery" for S6.3 in src/conductor/test/engine/halt-clear-cli.test.ts. Observe RED through scoped-run.
2. Exercise live, stale, ambiguous and mismatched identities. Never infer process death from elapsed time. Require operator confirmation of residual writer cleanup via existing rationale and recheck ownership before release.
3. Verify GREEN with scoped-run on affected tests and commit "Block premature recovery".

**Done when:**
- [test] In "Block premature recovery", exercise halt clear CLI with a live owner or remaining dirt. Assert that clearance fails and the guard remains.
- [test] An ambiguous owner, mismatched child or missing rationale leaves the halt and guard intact.

### Task 17: Cache final validation
**Story:** Story 7
**Type:** happy-path
**Dependencies:** Task 4, Task 9, Task 10
**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/test/engine/build-command.test.ts`

**Steps:**
1. Write the bounded orchestration case "Cache final validation" for S7.1 in src/conductor/test/engine/build-command.test.ts. Observe RED through scoped-run.
2. Retain only successful static validation keyed by final HEAD and active child. Re-read HEAD after command completion and after validation. Verify no-work settlement invalidates stale suite proof on commit.
3. Verify GREEN with scoped-run on affected tests and commit "Cache final validation".

**Done when:**
- [test] In "Cache final validation", exercise Conductor repeated completion probe with a command commit followed by passing validation. Assert that validation ran on the new revision and neither commands nor validation repeat.
- [test] Child or revision changes force fresh evaluation. No prior suite proof authorizes a new tree.

### Task 18: Reject failed validation
**Story:** Story 7
**Type:** negative-path
**Dependencies:** Task 17
**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/test/engine/build-command.test.ts`

**Steps:**
1. Write the bounded orchestration case "Reject failed validation" for S7.2 in src/conductor/test/engine/build-command.test.ts. Observe RED through scoped-run.
2. Propagate original static miss and retry hint on both paths. Re-evaluate after a miss using the post-command tree.
3. Verify GREEN with scoped-run on affected tests and commit "Reject failed validation".

**Done when:**
- [test] In "Reject failed validation", exercise Conductor static pre-check routes with a failing static check on the resulting revision. Assert that advancement is blocked and the failure is not cached.
- [test] The next evaluation runs validation again after failure.

### Task 19: Publish command outcomes
**Story:** Story 8
**Type:** happy-path
**Dependencies:** Task 4
**Files:** `src/conductor/src/types/events.ts`, `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/event-sinks.ts`, `src/conductor/src/engine/daemon-line-shape.ts`, `src/conductor/src/daemon-cli.ts`, `src/conductor/src/engine/otel/otel-visualizer.ts`, `src/conductor/test/engine/build-command-events.test.ts`

**Steps:**
1. Write the event integration case "Publish command outcomes" for S8.1 in src/conductor/test/engine/build-command-events.test.ts. Observe RED through scoped-run.
2. Extend ConductorEvent with build_command_result following build_uncommitted_work. Wire the sink inventory, daemon rendering and OTel switch. Emit one result per completed command via existing emitter and EventPersister.
3. Verify GREEN with scoped-run on affected tests and commit "Publish command outcomes".

**Done when:**
- [test] In "Publish command outcomes", exercise persisted Conductor event stream with successful commands with and without changes. Assert that each named result identifies its outcome and only the committed result includes its revision.
- [test] Active child identity is present for child runs. No command text or model invocation is needed in the result.

### Task 20: Report command failures
**Story:** Story 8
**Type:** negative-path
**Dependencies:** Task 19, Task 6, Task 14
**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/build-command-guard.ts`, `src/conductor/test/engine/build-command-events.test.ts`

**Steps:**
1. Write the event integration case "Report command failures" for S8.2 in src/conductor/test/engine/build-command-events.test.ts. Observe RED through scoped-run.
2. Publish failure via the same event path including stale guarded interruption when discovered. Bound reasons to 40 lines and 4096 characters and avoid raw command strings.
3. Verify GREEN with scoped-run on affected tests and commit "Report command failures".

**Done when:**
- [test] In "Report command failures", exercise persisted Conductor event stream with a failed or interrupted command. Assert that the recorded result names the command and bounded reason.
- [test] Clean failure and interrupted-owner fixtures both cap the reason at 4096 characters and 40 lines.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
|---|---|---|---|
| Story 1 happy: Given a valid command declaration with a pre-check, when configuration loads, then BUILD owns the named command and the ordinary step registry excludes it. | 1 | [test] In "Select command entries", exercise project config loader and buildStepRegistry with a valid command declaration with a pre-check. Assert that BUILD owns the named command and the ordinary step registry excludes it. | diff-local |
| Story 1 negative: Given a blank command, invalid timeout or commit setting, missing pre-check, mixed skill or unsupported field, when loading, then configuration rejects the declaration naming the error. | 2 | [test] In "Validate command declarations", exercise project config validator with a blank command, invalid timeout or commit setting, missing pre-check, mixed skill or unsupported field. Assert that configuration rejects the declaration naming the error. | diff-local |
| Story 1 negative: Given a project without command steps, when loaded and run, then existing skill routing and pre-check behavior remain unchanged. | 3 | [test] In "Preserve skill routing", exercise Conductor BUILD entry with a project without command steps. Assert that existing skill routing and pre-check behavior remain unchanged. | diff-local |
| Story 2 happy: Given eligible normal or exhausted completion, when two commands are configured, then both run in order in the current worktree without model calls before the static check. | 4 | [test] In "Execute at both exits", exercise Conductor completion and exhaustion routes with eligible normal or exhausted completion. Assert that both run in order in the current worktree without model calls before the static check. | diff-local |
| Story 2 negative: Given an unmet earlier completion requirement, when BUILD evaluates that route, then no command runs. | 5 | [test] In "Respect earlier floors", exercise Conductor route probes with an unmet earlier completion requirement. Assert that no command runs. | diff-local |
| Story 3 happy: Given a clean command failure with retry budget, when BUILD evaluates it, then the existing retry reports the step and skips later commands and validation. | 6 | [test] In "Retry clean failures", exercise Conductor retry loop with a clean command failure with retry budget. Assert that the existing retry reports the step and skips later commands and validation. | diff-local |
| Story 3 negative: Given a clean timeout at exhaustion, when the time limit expires, then the command is stopped and BUILD halts without advancement. | 7 | [test] In "Bound command execution", exercise Conductor exhausted BUILD with fake timer and process adapter with a clean timeout at exhaustion. Assert that the command is stopped and BUILD halts without advancement. | diff-local |
| Story 4 happy: Given a successful authorized edit, when the command finishes, then one guarded commit contains exactly its changes and leaves a clean worktree. | 8 | [test] In "Write approved results", exercise command finalizer against a local Git repository with a successful authorized edit. Assert that one guarded commit contains exactly its changes and leaves a clean worktree. | diff-local |
| Story 4 negative: Given unchanged output, when the command succeeds, then no commit is created. | 9 | [test] In "Skip empty results", exercise command finalizer with unchanged output. Assert that no commit is created. | diff-local |
| Story 4 negative: Given edits without commit permission, when the command returns, then no commit is made and the edits remain for manual cleanup. | 10 | [test] In "Refuse unauthorized edits", exercise command finalizer with edits without commit permission. Assert that no commit is made and the edits remain for manual cleanup. | diff-local |
| Story 5 happy: Given an ordinary feature or stacked child, when an authorized command edits only regular tracked files already changed relative to its own base, then the scoped commit succeeds. | 11 | [test] In "Resolve feature scope", exercise scope admission and guarded local Git commit with an ordinary feature or stacked child. When an authorized command edits only regular tracked files already changed relative to its own base, assert that the scoped commit succeeds. | diff-local |
| Story 5 negative: Given a valid edit mixed with a protected, unrelated, untracked, deleted, staged or nonregular path, when inspected, then the entire commit is refused. | 12 | [test] In "Reject mixed edits", exercise command scope validator with a valid edit mixed with a protected, unrelated, untracked, deleted, staged or nonregular path. Assert that the entire commit is refused. | diff-local |
| Story 5 negative: Given uncertain scope, revision drift or a restack in progress, when committing, then no automatic commit is admitted. | 13 | [test] In "Fence stale results", exercise guarded commit admission with uncertain scope, revision drift or a restack in progress. Assert that no automatic commit is admitted. | diff-local |
| Story 6 happy: Given a stopped owner and manually cleaned tree, when authorized halt clearance with rationale succeeds, then BUILD can resume. | 14 | [test] In "Clear after cleanup", exercise interactive halt clearance and subsequent Conductor resume with a stopped owner and manually cleaned tree. When authorized halt clearance with rationale succeeds, assert that BUILD can resume. | diff-local |
| Story 6 negative: Given a rejected dirty result or interrupted command, when retry or restart occurs, then the retained guard prevents dispatch and automatic staging and preserves edits. | 15 | [test] In "Protect interrupted output", exercise Conductor restart and settled-work entry with a rejected dirty result or interrupted command. Assert that the retained guard prevents dispatch and automatic staging and preserves edits. | diff-local |
| Story 6 negative: Given a live owner or remaining dirt, when clearing the halt, then clearance fails and the guard remains. | 16 | [test] In "Block premature recovery", exercise halt clear CLI with a live owner or remaining dirt. Assert that clearance fails and the guard remains. | diff-local |
| Story 7 happy: Given a command commit followed by passing validation, when the same revision is evaluated again in process, then validation ran on the new revision and neither commands nor validation repeat. | 17 | [test] In "Cache final validation", exercise Conductor repeated completion probe with a command commit followed by passing validation. Assert that validation ran on the new revision and neither commands nor validation repeat. | diff-local |
| Story 7 negative: Given a failing static check on the resulting revision, when completion is evaluated on either route, then advancement is blocked and the failure is not cached. | 18 | [test] In "Reject failed validation", exercise Conductor static pre-check routes with a failing static check on the resulting revision. Assert that advancement is blocked and the failure is not cached. | diff-local |
| Story 8 happy: Given successful commands with and without changes, when run events are read, then each named result identifies its outcome and only the committed result includes its revision. | 19 | [test] In "Publish command outcomes", exercise persisted Conductor event stream with successful commands with and without changes. Assert that each named result identifies its outcome and only the committed result includes its revision. | diff-local |
| Story 8 negative: Given a failed or interrupted command, when its failure is detected, then the recorded result names the command and bounded reason. | 20 | [test] In "Report command failures", exercise persisted Conductor event stream with a failed or interrupted command. Assert that the recorded result names the command and bounded reason. | diff-local |

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
|---|---|---|---|
| adr-2026-12-19-command-backed-build-steps#D1 | task | task-1, task-2 | In "Select command entries", exercise project config loader and buildStepRegistry with a valid command declaration with a pre-check. Assert that BUILD owns the named command and the ordinary step registry excludes it. |
| adr-2026-12-19-command-backed-build-steps#D2 | task | task-4, task-5, task-17 | In "Execute at both exits", exercise Conductor completion and exhaustion routes with eligible normal or exhausted completion. Assert that both run in order in the current worktree without model calls before the static check. |
| adr-2026-12-19-command-backed-build-steps#D3 | task | task-8, task-11, task-12, task-13 | In "Write approved results", exercise command finalizer against a local Git repository with a successful authorized edit. Assert that one guarded commit contains exactly its changes and leaves a clean worktree. |
| adr-2026-12-19-command-backed-build-steps#D4 | task | task-15, task-14, task-16 | In "Protect interrupted output", exercise Conductor restart and settled-work entry with a rejected dirty result or interrupted command. Assert that the retained guard prevents dispatch and automatic staging and preserves edits. |
| adr-2026-12-19-command-backed-build-steps#D5 | task | task-6, task-7, task-18, task-19, task-20 | In "Retry clean failures", exercise Conductor retry loop with a clean command failure with retry budget. Assert that the existing retry reports the step and skips later commands and validation. |


### Task rem-as-built-as-built-d3-lossless-names-1: Preserve complete filenames in build-command admission and commit: in src/conductor/src/engine/build-command.ts (regularFilePaths) and src/conductor/src/engine/guarded-engine-commit.ts (stagedEntries), split each NUL-delimited Git record at only its first tab and keep the full remainder as the path; in guarded-engine-commit.ts also pass --literal-pathspecs to the stagedEntries ls-files call and the final index-refresh git add. First add a failing local-Git case to src/conductor/test/engine/build-command-scope.test.ts in which an authorized command edits an eligible tracked regular file whose name contains multiple tabs, asserting one commit with exactly that path and bytes and a clean worktree; also cover an eligible glob-character name beside a tracked file its pattern would match. Keep all existing refusal and fencing tests unchanged and passing
**Gate:** as-built
**Rationale:** Confirmed in source. regularFilePaths (src/conductor/src/engine/build-command.ts:73) and stagedEntries (src/conductor/src/engine/guarded-engine-commit.ts:62) destructure split('\t'), so a NUL-delimited record whose filename contains a tab loses everything after that tab. An eligible file then fails the exact-path lookup and its command output is refused. ADR D3 already requires lossless names, so this is conforming implementation drift and needs no architectural decision. Existing plan tasks admit the repair: Task 12 preserves whitespace in compared paths, and Task 8 commits exact approved paths using literal pathspecs. Both sites must be fixed together because either one alone still refuses the file. Sibling check: the ls-files call in stagedEntries and the final index-refresh git add in guarded-engine-commit.ts omit --literal-pathspecs, unlike the staging add. An eligible name containing glob characters can therefore match extra entries. Task 8's literal-pathspec step admits that correction, so it is included. Other tab-split parsers (docs-prune.ts, engineer/land-spec.ts, engineer/coherence-validator.ts, prd-audit-projection.ts, as-built-projection.ts, self-host/release-gate.ts) are excluded because no task in this plan admits them. The repair must preserve the behavior and existing tests of Tasks 4, 8, 12 and 13: whole-candidate refusal of mixed edits, symlink and mode refusal, hook-altered candidate refusal, and revision fencing.
**Governing clause:** adr-2026-12-19-command-backed-build-steps decision 3
**Done when:**
- adr-2026-12-19-command-backed-build-steps decision 3 is satisfied by this task.
- The repair for task rem-as-built-as-built-d3-lossless-names-1 is committed and its targeted tests pass.
