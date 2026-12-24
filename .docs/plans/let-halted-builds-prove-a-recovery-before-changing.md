# Implementation Plan: Rehearse one task recovery (#3747)

**Date:** 2026-12-24
**Design:** .docs/specs/2026-12-24-let-halted-builds-prove-a-recovery-before-changing.md
**Stories:** .docs/stories/let-halted-builds-prove-a-recovery-before-changing.md
**Conflict check:** Clean as of 2026-12-24 (.docs/conflicts/2026-12-24-let-halted-builds-prove-a-recovery-before-changing.md)

## Technical Approach

Deliver one local operation under adr-2026-12-24-task-recovery-rehearsal. Operator approval covers only task records backed by committed proof. Use explicit preauthorization, then resolve a current eligible halt and serialize. Reconcile interruptions, reserve before preparation, persist intent, verify one candidate without effects, stage it, guard possible application, emit intent, compare current inputs and publish once. Verify live and report on the existing spine. Every early exit releases ownership. No automatic clearance or dispatch. Rehearsal excludes the live BUILD predicate because it seeds status. A live gate failure retains the applied correction and the halt. Retain unrelated refusal and manual recovery routes. Reuse existing CLI, Git and filesystem seams. Helper names introduced below are proposed.

## Prerequisites

Use scoped RED then GREEN per task and commit its implementation with its tests. Use disposable local Git only for committed proof or publication. Inject all external boundaries and operator identity. No live daemon, network, tmux or provider. Keep existing audit inventories exact for any new access. Tests use deterministic fixtures from the incident shape, no historical checkout. Use the active feature context and refuse durable child state or uncertain ownership because stacked replay returns before both eligible halt sites.

## Tasks

### Task 1: Reserve a single generation
**Story:** Story 1
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. In the engine state store add a validated versioned taskRecovery authority with generation, feature, flat scope, plan identity, halt binding, consumed candidate digest and application guard. Use atomic store updates and reject conflicting reservations. No replenishment on ordinary reload.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] One generation accepts one reservation. Restart and different citations, task ids or operators cannot trigger another verification. Invalid version, duplicate generation and partial state fail closed.
- [test] Changing only the requested task cannot replace the original generation or candidate digest.

**Files likely touched:**
- src/conductor/src/engine/engine-state-store.ts
- src/conductor/src/engine/task-recovery-state.ts
- src/conductor/test/engine/task-recovery-1.test.ts

**Dependencies:** none

### Task 2: Identify eligible post-rebase halts
**Story:** Story 1
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. At the completed BUILD evidence refusals only, issue one random generation bound into the existing halt body and record it under Task 1 authority. Keep halt persistence primary on error. Require a fully written matching needs-human halt, completed BUILD, current plan and unambiguous execution scope. Never regenerate on reading or resuming a halt. Carry the original verifier source and flat scope. Replace manual deletion instructions in these eligible halt bodies with ai-conductor halt clear and required feature and rationale. Preserve unrelated instructions.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] Foreground changed rebase and daemon completed-rebase failure each bind one eligible generation. Re-reading it preserves consumption. Paused rebase, unrelated halt, partial write or stale authority never qualify. Both eligible bodies direct authorized halt clearance without manual deletion.
- [test] An exception during daemon verification still records the completed-rebase refusal and leaves HALT intact.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/daemon-rekick.ts
- src/conductor/src/engine/rebase.ts
- src/conductor/src/engine/task-recovery-state.ts
- src/conductor/test/engine/task-recovery-2.test.ts

**Dependencies:** Task 1

### Task 3: Separate task close preparation
**Story:** Story 2
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. Extract the read and verification part of completeTaskDoneWhen into a proposed prepareTaskClose before repairs.close or task writes. Return candidate records and obligation standing using existing plan binding, title and coverage verification and startHead provenance. Existing task done continues through its original commit path. Read captured inputs without a live mutable reference.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] Preparing an eligible close returns a detached row without changing task status, repair state or stamps. Ordinary task done still settles eligible obligations and records ordinary pending judgements.
- [test] No proposed record is returned for malformed Done when evidence and no live marker is cleared.

**Files likely touched:**
- src/conductor/src/engine/task-progress.ts
- src/conductor/src/engine/task-cli.ts
- src/conductor/test/engine/task-recovery-3.test.ts

**Dependencies:** Task 2

### Task 4: Prove eligibility on the incident replay
**Story:** Story 2
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. Require exactly one pending in-scope row and indexed test references for every check, all verified. Reject legacy, duplicate, missing, unverified, reported, pending, waived or open-obligation cases. Check committed marker before judgement. For rem-* require a persisted resolved verdict for remediationCloseIdentity using the actual reopen count and prepared records. Recreate #3547 locally with a new test title after startHead and separately committed marker in the positive fixture.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] The corrected #3547 replay with committed title, marker, task provenance and matching resolved judgement prepares the correction without editing tests.
- [test] The missing marker, open obligation or missing required judgement identifies the failed check and leaves tasks, branches, approvals and external systems unchanged. Missing test, stale start, ambiguous scope, pending decision or waiver also refuses.

**Files likely touched:**
- src/conductor/src/engine/task-progress.ts
- src/conductor/src/engine/task-recovery.ts
- src/conductor/src/engine/remediation-closure-judgement.ts
- src/conductor/src/engine/remediation-closure-state.ts
- src/conductor/test/engine/task-recovery-4.test.ts

**Dependencies:** Task 3

### Task 5: Serialize recovery with competing writers
**Story:** Story 3
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. Acquire feature dispatch lease from the resolved main root then an exclusive local mutation lock for the halted feature. Use the same mutation exclusion around competing task commands and halt clearance for that feature, without nesting the dispatch lease inside ordinary BUILD. For the inner mutation lock use the existing marker mutation lock implementation rooted within the feature worktree under .pipeline, including its stale owner recovery and release by original token only. Include done-when accept across its entire read, decision and write. Ordinary task start and done serialize with bounded waiting up to 30 seconds on contention without requiring /proc. Refuse ambiguous stale ownership with an actionable diagnostic, never steal a live lock. Only recovery fails immediately on contention. Release in reverse order in finally. Do not suppress emergency halt publication.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] Concurrent recovery, task edits, dispatch or clearance cannot race a publication. Ownership uncertainty refuses and a normal dispatched task does not self-deadlock. Five concurrent starts succeed, sibling closes preserve both rows and done-when accept cannot overwrite a correction.
- [test] Injected acquisition failure on the second lock releases the first lock without touching the row.

**Files likely touched:**
- src/conductor/src/engine/feature-dispatch-lease.ts
- src/conductor/src/engine/task-cli.ts
- src/conductor/src/engine/halt-clear-cli.ts
- src/conductor/src/engine/task-recovery-state.ts
- src/conductor/src/engine/done-when-accept-cli.ts
- src/conductor/test/engine/task-cli.test.ts
- src/conductor/test/engine/task-recovery-5.test.ts

**Dependencies:** Task 4

### Task 6: Bind and expire stale proposals
**Story:** Story 3
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. Capture immutable inputs under exclusion before trial and compare fresh reads before publication. Include operator authority, feature and absence of a child cursor, generation and HALT bytes/class, HEAD, active plan and stories, indexed citations, row file, obligations, judgement and decision state. Exclude only this operation’s own reservation metadata. Resolve regular contained paths and reject symlinks. Reprepare against fresh inputs and require identical proposed bytes within the same one-candidate attempt.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] A changed revision or relevant evidence after preparation expires the proposal with no task write. Test each binding including operator revocation, plan, stories, cursor, status, approvals, replaced halt and unreadable proof.
- [test] A symbolic link substituted for a captured task file fails closed without changing its target.

**Files likely touched:**
- src/conductor/src/engine/task-recovery.ts
- src/conductor/src/engine/task-progress.ts
- src/conductor/test/engine/task-recovery-6.test.ts

**Dependencies:** Task 5

### Task 7: Publish the approved row
**Story:** Story 3
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. Persist possible-application guard before writing. Share the task owner’s atomic replacement with ordinary closure. Stage the single row substitution before the final input comparison, atomically rename under exclusion and clean up failures. Never close obligations, touch stamps or replay an uncertain publication.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] An unchanged passing proposal changes only the approved task record once. Competing calls and restart before or after rename never repeat publication. Injected write failure leaves original bytes intact.
- [test] A simulated restart after a successful rename preserves the corrected row and performs zero additional renames.

**Files likely touched:**
- src/conductor/src/engine/task-recovery.ts
- src/conductor/src/engine/task-recovery-state.ts
- src/conductor/src/engine/task-progress.ts
- src/conductor/test/engine/task-recovery-7.test.ts

**Dependencies:** Task 6

### Task 8: Keep live verification mandatory
**Story:** Story 4
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. Reuse makeRekickBuildPreVerify for flat re-kick and extract the foreground post-rebase BUILD evaluation for the original foreground scope. Both eligible producers are flat. Refuse durable child state. Supply the same plan, feature, completion inputs and spent nudge flag to checkStepCompletion. Fail closed on missing context. Run after publication and again under exclusion at halt clear whenever application was possible, before any clear side effects. Preserve other guards and normal task seeding. Never clear as part of recovery.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] The original live BUILD gate runs after publication from both eligible flat producers and success leaves HALT until ordinary authorized clearance.
- [test] Failure, exception or uncertain application keeps the feature halted on clearance until fresh gate success. Changed evidence after a pass is rechecked. Unrelated halt clearance is unchanged.

**Files likely touched:**
- src/conductor/src/engine/daemon-rekick.ts
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/task-recovery.ts
- src/conductor/src/engine/halt-clear-cli.ts
- src/conductor/src/engine/artifacts.ts
- src/conductor/test/engine/task-recovery-8.test.ts

**Dependencies:** Task 7

### Task 9: Record recovery in feature history
**Story:** Story 5
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. Use one proposed task_recovery event variant with feature, execution scope, generation, task, operator, bounded reference and reason, phase, trial result and gate disposition including not-run and unknown. Register persistence and audit mapping, pinned inventory, classification and fixtures exhaustively. Follow halt-clear emission with EventPersister and emitOrThrow. Persist intent before trial and application intent before rename. Fail closed on emission errors. Keep raw proof content and secrets out of events.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] Ordinary feature history shows the task, evidence reference, trial result and whether the gate advanced for pass, refusal and live failure. Missing intent persistence prevents the corresponding action.
- [test] The emitted payload omits raw test contents and operator credentials even on failure.

**Files likely touched:**
- src/conductor/src/types/events.ts
- src/conductor/src/engine/event-sinks.ts
- src/conductor/src/engine/task-recovery-events.ts
- src/conductor/src/engine/event-persister.ts
- src/conductor/src/engine/audit-trail.ts
- src/conductor/test/engine/event-sinks.test.ts
- src/conductor/test/integration/audit-trail-completeness.integration.test.ts
- src/conductor/test/engine/task-recovery-9.test.ts

**Dependencies:** Task 8

### Task 10: Recover interrupted operations
**Story:** Story 5
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. Under exclusion on next recovery or clear, reconcile consumed authority with ordinary generation-correlated event history. Persist the current incomplete check as operational guard state before each effect. Report interruption once if no terminal evidence, retaining the spent allowance. Reverify possible application under Task 8 even if an event is missing. Never infer a pass or grant from history.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] Interruption during rehearsal is identified by incomplete check in history on next access, with the attempt spent and tasks, branches, approvals and external systems unchanged. A crash near publication only rechecks, never reapplies. Failed reconciliation stays blocked.
- [test] A second recovery access after successful interruption reconciliation appends no duplicate interruption.

**Files likely touched:**
- src/conductor/src/engine/task-recovery.ts
- src/conductor/src/engine/task-recovery-events.ts
- src/conductor/src/engine/task-recovery-state.ts
- src/conductor/src/engine/halt-clear-cli.ts
- src/conductor/test/engine/task-recovery-10.test.ts

**Dependencies:** Task 9

### Task 11: Expose the operator recovery command
**Story:** Story 1
**Type:** infrastructure

**Steps:**
1. In the listed test file establish RED for the checks below using the narrowest owning boundary.
2. Declare recover-task as visible in top-level help, update the visible command inventory in test/cli/index.test.ts and wire it in createProgram and the pre-dispatch registry with matching detector and index dispatch. Require --feature, --task, repeated --done-when n=test:path::title, --rationale and --apply-if-verified. Use the local TTY, machine operator, feature lookup and rationale checks from halt clear. Reject duplicate flags except distinct indices. Wire the ordered flow below. Update README, CLI reference and recovery runbook with eligibility, example, one-use and interruption behavior and manual clearance.
3. Run affected selectors to GREEN and commit.

**Done when:**
- [test] Through the registered CLI an interactive authorized operator supplying one task, indexed citations and rationale at a new completed BUILD evidence halt after rebase invokes one isolated trial with the owning verifier. The positive fixture publishes and verifies once. The missing-marker fixture names the defect without writes to tasks or branches.
- [test] After restart different citations against the consumed halt are refused before verification. Help, malformed input, missing authorization, noninteractive sessions and other halt classes never reserve or mutate.

**Files likely touched:**
- src/conductor/src/cli.ts
- src/conductor/src/cli-pre-dispatch.ts
- src/conductor/src/index.ts
- src/conductor/src/types/cli.ts
- src/conductor/src/engine/task-recovery-cli.ts
- src/conductor/src/engine/task-recovery.ts
- src/conductor/src/engine/halt-clear-cli.ts
- src/conductor/test/cli/index.test.ts
- src/conductor/test/engine/task-recovery-11.test.ts
- README.md
- docs/reference/cli.md
- docs/runbooks/stalled-or-stuck-feature.md

**Dependencies:** Task 10

## Integration Points

Task 2 owns halt issuance on both rebase paths. Task 3 owns ordinary task-close compatibility. Task 4 owns the replay verifier. Tasks 5–7 cover contention, staleness and publication at the production store. Task 8 owns live verification and clearance. Tasks 9–10 prove history and restart reconciliation. Task 11 owns end-to-end CLI authorization and execution. All criteria have lower-layer behavioral proof through those entry points.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given an interactive authorized operator and a new completed BUILD evidence halt after rebase, when the operator supplies one task, indexed test citations and rationale, then the owning verifier tries that correction once in isolation. | 11 | "[test] Through the registered CLI an interactive authorized operator supplying one task, indexed citations and rationale at a new completed BUILD evidence halt after rebase invokes one isolated trial with the owning verifier. The positive fixture publishes and verifies once. The missing-marker fixture names the defect without writes to tasks or branches." | diff-local |
| Story 1 negative: Given a consumed halt, when a restarted process requests another trial with different citations, then it refuses without running the verifier again. | 11 | "[test] After restart different citations against the consumed halt are refused before verification. Help, malformed input, missing authorization, noninteractive sessions and other halt classes never reserve or mutate." | diff-local |
| Story 2 happy: Given the corrected #3547 replay with committed title, coverage marker, task provenance and a matching resolved judgement, when the operator tries the citation, then the verifier prepares the correction without editing tests. | 4 | "[test] The corrected #3547 replay with committed title, marker, task provenance and matching resolved judgement prepares the correction without editing tests." | diff-local |
| Story 2 negative: Given the original missing marker, an open obligation or a missing required judgement, when the trial runs, then it names the failed check without changing tasks, branches, approvals or external systems. | 4 | "[test] The missing marker, open obligation or missing required judgement identifies the failed check and leaves tasks, branches, approvals and external systems unchanged. Missing test, stale start, ambiguous scope, pending decision or waiver also refuses." | diff-local |
| Story 3 happy: Given a passing trial with unchanged authority and inputs, when the engine publishes the correction, then only the approved task record changes once. | 7 | "[test] An unchanged passing proposal changes only the approved task record once. Competing calls and restart before or after rename never repeat publication. Injected write failure leaves original bytes intact." | diff-local |
| Story 3 negative: Given a changed revision or relevant evidence after preparation, when publication is attempted, then the proposal expires with no task write. | 6 | "[test] A changed revision or relevant evidence after preparation expires the proposal with no task write. Test each binding including operator revocation, plan, stories, cursor, status, approvals, replaced halt and unreadable proof." | diff-local |
| Story 4 happy: Given a published correction and passing original live gate, when verification finishes, then the feature remains halted until normal operator clearance. | 8 | "[test] The original live BUILD gate runs after publication from both eligible flat producers and success leaves HALT until ordinary authorized clearance." | diff-local |
| Story 4 negative: Given an applied correction and failing or uncertain live gate, when clearance is requested, then the feature stays halted until that gate passes. | 8 | "[test] Failure, exception or uncertain application keeps the feature halted on clearance until fresh gate success. Changed evidence after a pass is rechecked. Unrelated halt clearance is unchanged." | diff-local |
| Story 5 happy: Given a completed attempt, when the operator reads ordinary feature history, then it shows the task, evidence reference, trial result and whether the gate advanced. | 9 | "[test] Ordinary feature history shows the task, evidence reference, trial result and whether the gate advanced for pass, refusal and live failure. Missing intent persistence prevents the corresponding action." | diff-local |
| Story 5 negative: Given interruption during rehearsal, when the operator next accesses recovery, then history identifies the incomplete check and the attempt stays spent with tasks, branches, approvals and external systems unchanged. | 10 | "[test] Interruption during rehearsal is identified by incomplete check in history on next access, with the attempt spent and tasks, branches, approvals and external systems unchanged. A crash near publication only rechecks, never reapplies. Failed reconciliation stays blocked." | diff-local |

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-12-24-task-recovery-rehearsal#D1 | task | task-1, task-2, task-11 | One generation accepts one reservation. Restart and different citations, task ids or operators cannot trigger another verification. Invalid version, duplicate generation and partial state fail closed. |
| adr-2026-12-24-task-recovery-rehearsal#D2 | task | task-3, task-4 | The corrected #3547 replay with committed title, marker, task provenance and matching resolved judgement prepares the correction without editing tests. |
| adr-2026-12-24-task-recovery-rehearsal#D3 | task | task-5, task-6, task-7, task-8 | An unchanged passing proposal changes only the approved task record once. Competing calls and restart before or after rename never repeat publication. Injected write failure leaves original bytes intact. |
| adr-2026-12-24-task-recovery-rehearsal#D4 | task | task-9, task-10 | Interruption during rehearsal is identified by incomplete check in history on next access, with the attempt spent and tasks, branches, approvals and external systems unchanged. A crash near publication only rechecks, never reapplies. Failed reconciliation stays blocked. |
