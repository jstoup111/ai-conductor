# Implementation Plan: Trustworthy Composer checkpoint acceptance

**Date:** 2026-12-13
**Design:** .docs/specs/compose-checkpoint-accept-reports-accepted-when-it.md
**Stories:** .docs/stories/compose-checkpoint-accept-reports-accepted-when-it.md
**Conflict check:** No blocking conflicts identified for Small scope. #3811 covers publication after acceptance.

## Summary

Two tasks distinguish an empty step from a failed change-set lookup. They use the checkpoint command's existing error exit before any write or publication.

## Technical Approach

Verified on main that checkpointComposerRun currently echoes the requested state on a clean tree, even without a saved step. Its caller also converts lookup errors to an empty change set. Use the existing step mapping and run record to validate acceptance before returning or mutating. Keep the change-set resolver shared with land. Preserve the digest exemptions and checkpoint event schema in adr-2026-11-07-composer-run-checkpoint-resume-handoff D3 and D10. No new state, flags or telemetry.

## Tasks

### Task 1: Require evidence for an artifact-bearing step

**Story:** Story 1 (FR-1, FR-2, FR-4), S1.1–S1.4
**Type:** negative-path
**Files:** src/conductor/src/engine/engineer/checkpoint.ts, src/conductor/test/engine/engineer/checkpoint.test.ts, src/conductor/test/engine/engineer/engineer-cli-checkpoint.test.ts
**Dependencies:** none

**Steps:**
1. Extend the in-memory checkpoint fixture with missing stories on a clean tree both with and without a record, an unrelated dirty track and an empty prior approval. Add a command refusal through dispatchEngineer using the registered local fixture without replacing the checkpoint. Run scoped RED on these two files.
2. For --accept, distinguish eligible current paths from the subset that needs a new digest. Use isStepArtifact across saved draft paths, dirty documentation and branch changes. A matching accepted digest still counts on an identical retry. Exclude absent committed paths as land does, but refuse an unreadable current artifact with its path rather than treating a read error as absence. A stale approval alone cannot establish eligibility. Keep the optional changeSet seam usable by unit fixtures with saved or dirty paths.
3. Before clean-return publication or recordAcceptance, throw the existing kind of actionable checkpoint error for no eligible artifact, naming the step, reason and remedy. Leave --draft unchanged and preserve plan_review as a digest-exempt step. Keep the existing reconfirmation and multi-artifact merge paths for eligible work.
4. Extend #3799 cases to assert the returned state and changed digest after an edit. Use captured events and publication spies for refusal side effects. Run scoped GREEN and commit the guard with its tests.

**Done when:**
- [test] checkpointComposerRun accepts previously committed but unapproved stories, reports accepted and stores their current SHA-256. After an edit, reacceptance reports accepted with the new digest replacing the old one.
- [test] Repeating an identical stories acceptance in checkpointComposerRun reports accepted with no commit and a byte-identical run record. Publication retries for a previously saved step still reach the publisher.
- [test] With no eligible stories, dispatchEngineer exits 1 naming stories, missing work and that no approval was recorded, with no success output. The checkpoint tests cover no record, another accepted step, an empty prior approval and unrelated dirt, preserving local files and prior approvals with no staging, commit, publication or accepted event.
- [test] An unreadable current stories file causes checkpointComposerRun to name its path and refuse before writing acceptance. A deleted branch path alongside readable current stories still permits acceptance of those stories.

### Task 2: Surface unavailable branch evidence and support recovery

**Story:** Story 2 (FR-3), S2.1–S2.2
**Type:** negative-path
**Files:** src/conductor/src/engine/engineer-cli.ts, src/conductor/test/engine/engineer/engineer-cli-checkpoint.test.ts
**Dependencies:** Task 1

**Steps:**
1. Extend the registered project fixture in engineer-cli-checkpoint.test.ts. Use an isolated local Git repo with main and its spec/demo worktree, pinned test identity and no remote. Keep the fake owner and version probe. Exercise dispatchEngineer with production checkpoint wiring. Adapt the existing accepted-event fixture too since resolveIdeaFiles runs real local Git independently of the injected command runner. Use a temporary root and await cleanup.
2. Seed a committed stories artifact, an earlier approval and a second local stories edit. Detach only the fixture's canonical checkout at its current commit to make deriveDefaultBranch fail. Assert the specific refusal, restore the fixture's main branch and retry. Confirm scoped RED on the new failure case.
3. In prepareCheckpointDeps propagate resolveIdeaFiles failures instead of returning an empty set. Supply step context through the existing command path to name the step, inability to determine branch changes, lack of recorded approval and retry advice. Keep the existing exit and diagnostic channel used by runCheckpointCommand. Avoid changing draft saves, shared resolution rules or publication handling.
4. Run scoped GREEN on the CLI file and commit the adapter and its tests.

**Done when:**
- [test] When the branch lookup fails despite a local stories edit, dispatchEngineer exits 1, names stories and unavailable branch changes, says no approval was recorded and provides retry guidance without success output. Local edits, prior approvals and HEAD remain unchanged and no accepted event is persisted.
- [test] Once the same fixture's main branch is restored, retrying through dispatchEngineer exits 0 and confirms acceptance with both the previously committed and local stories artifacts recorded at their current digests.

## Integration Points

Task 1 owns the missing-artifact CLI refusal and the checkpoint state permutations. Task 2 owns the production branch lookup failure and retry through the same command. These command and unit checks cover all criteria without another system flow.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given a stories artifact was saved by an earlier checkpoint but lacks approval, when I accept stories, then Composer records approval for its current contents and reports acceptance. | 1 | "[test] checkpointComposerRun accepts previously committed but unapproved stories, reports accepted and stores their current SHA-256. After an edit, reacceptance reports accepted with the new digest replacing the old one." | diff-local |
| Story 1 happy: Given the current stories were already accepted, when I repeat the identical request, then Composer confirms acceptance without another commit or any change to the saved approval. | 1 | "[test] Repeating an identical stories acceptance in checkpointComposerRun reports accepted with no commit and a byte-identical run record. Publication retries for a previously saved step still reach the publisher." | diff-local |
| Story 1 negative: Given no eligible stories artifact exists, when I request acceptance of stories, then Composer refuses, names stories and the missing work, states that no approval was recorded and leaves local work and earlier approvals intact. | 1 | "[test] With no eligible stories, dispatchEngineer exits 1 naming stories, missing work and that no approval was recorded, with no success output. The checkpoint tests cover no record, another accepted step, an empty prior approval and unrelated dirt, preserving local files and prior approvals with no staging, commit, publication or accepted event." | diff-local |
| Story 1 negative: Given the saved stories have since changed, when I accept them again, then the confirmation covers the changed contents and cannot reuse the obsolete approval. | 1 | "[test] checkpointComposerRun accepts previously committed but unapproved stories, reports accepted and stores their current SHA-256. After an edit, reacceptance reports accepted with the new digest replacing the old one." | diff-local |
| Story 2 happy: Given the branch changes become available after a failed lookup, when I retry acceptance of a step with local and previously committed work, then Composer confirms the step with approval covering both artifacts. | 2 | "[test] Once the same fixture's main branch is restored, retrying through dispatchEngineer exits 0 and confirms acceptance with both the previously committed and local stories artifacts recorded at their current digests." | diff-local |
| Story 2 negative: Given the branch changes cannot be determined even though a local stories edit is visible, when I accept stories, then Composer refuses, names the unavailable branch changes and the step, states that no approval was recorded and preserves local edits and prior approvals. | 2 | "[test] When the branch lookup fails despite a local stories edit, dispatchEngineer exits 1, names stories and unavailable branch changes, says no approval was recorded and provides retry guidance without success output. Local edits, prior approvals and HEAD remain unchanged and no accepted event is persisted." | diff-local |

### Task rem-prd-audit-refusal-3e343784-5f20-4b6c-865f-7eb6d4157903: Revert the savedStep accepted branch in the draft path of src/conductor/src/engine/engineer/checkpoint.ts so every draft checkpoint calls recordDraft as it did on main, and delete the 'keeps an accepted revision unchanged when a clean draft checkpoint is retried' test from src/conductor/test/engine/engineer/checkpoint.test.ts
**Gate:** prd-audit
**Rationale:** This removes the refused behavior and adds nothing new. The draft-path change at checkpoint.ts:429-433 makes a draft checkpoint on an already-accepted step update only notes and skip recordDraft. After a dirty draft save, the step stays 'accepted' with stale digests. That contradicts the comment at checkpoint.ts:363-364 and plan Task 1 step 3 ('Leave --draft unchanged'). Task 1 already admits the revert because both files are in its Files list. The fix is to restore the pre-change single-line draft branch `record = { ...recordDraft(record, step, draftArtifacts), notes: { ...record.notes, [step]: notes } };`. The test 'keeps an accepted revision unchanged when a clean draft checkpoint is retried' was added only for this change. It runs on a clean tree, which takes the early-return path both before and after the change, so it covers nothing; delete it. Task 1's accept-path behavior and the coverage of its Done-when criteria are untouched: the refusal, digest, and retry tests all run the accepted path, not the draft else-branch.
**Criterion:** NC-1
**Governing clause:** Refused NC-1 (decision 3e343784-5f20-4b6c-865f-7eb6d4157903 r1)
**Done when:**
- [test] NC-1 is satisfied by this task.
- Refused NC-1 (decision 3e343784-5f20-4b6c-865f-7eb6d4157903 r1) is satisfied by this task.
- The repair for task rem-prd-audit-refusal-3e343784-5f20-4b6c-865f-7eb6d4157903 is committed and its targeted tests pass.

### Task rem-as-built-rem-as-built-plan-review-digest-exempt: In src/conductor/src/engine/engineer/checkpoint.ts exempt the digest-exempt plan_review step from the accepted-with-no-eligible-artifact guard (currentArtifacts.size === 0) so plan_review acceptance and clean publication retries behave as on main; add regression tests in src/conductor/test/engine/engineer/checkpoint.test.ts covering plan_review --accept (first accept and clean retry) succeeding and an artifact-bearing step with no eligible artifact still rejecting
**Gate:** as-built
**Rationale:** Verified in src/conductor/src/engine/engineer/checkpoint.ts: isStepArtifact excludes every .docs/plan-review/ path, so for step plan_review candidatePaths is always empty and the new `request.state === 'accepted' && currentArtifacts.size === 0` guard throws noEligibleArtifactError on every plan_review acceptance, including clean publication retries. This is implementation drift from approved ADR D3 and plan Task 1 step 3, which explicitly says to preserve plan_review as a digest-exempt step. No architectural decision is needed; Task 1 admits the repair. Fix: exempt plan_review from the no-eligible-artifact guard so it keeps its prior (main) accept/publish behavior, and add a regression test in src/conductor/test/engine/engineer/checkpoint.test.ts proving plan_review --accept (fresh and clean retry) succeeds while other artifact-bearing steps with no eligible artifact still throw. Preserves Task 1's completed no-evidence rejection coverage for artifact-bearing steps.
**Governing clause:** adr-2026-11-07-composer-run-checkpoint-resume-handoff decision 3
**Done when:**
- adr-2026-11-07-composer-run-checkpoint-resume-handoff decision 3 is satisfied by this task.
- The repair for task rem-as-built-rem-as-built-plan-review-digest-exempt is committed and its targeted tests pass.
