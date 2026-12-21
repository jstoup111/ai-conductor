# Implementation Plan: Checkpoint publication diagnostics

**Date:** 2026-12-13
**Design:** .docs/specs/compose-checkpoint-does-not-say-what-was-published.md
**Stories:** .docs/stories/compose-checkpoint-does-not-say-what-was-published.md
**Conflict check:** Small tier. Existing publication rules retained.

## Summary

Give the operator a precise account of what reached the remote and whether an unchanged checkpoint completed outstanding work. Two tasks cover the three outcomes in #3811.

## Technical Approach

Verified on d19de3f416. In publishCheckpoint, push errors already carry recovery guidance. Draft lookup, base resolution, creation and recording errors escape without the successful push context. runCheckpointCommand prints those errors generically. A clean checkpoint with a record still retries publication and one without a record returns immediately. Follow adr-2026-11-07-composer-run-checkpoint-resume-handoff D4 and D5. Preserve guarded publication, the existing JSON result contract, and retry order. A CLI-only error prefix cannot recover which calls succeeded. Capture that fact at the operation itself.

## Tasks

### Task 1: Distinguish failed pushes from incomplete draft publication

**Story:** Story 1, FR-1 and FR-3
**Type:** negative-path
**Dependencies:** none
**Files:** src/conductor/src/engine/engineer/checkpoint.ts, src/conductor/src/engine/engineer-cli.ts, src/conductor/test/engine/engineer/engineer-cli-checkpoint.test.ts, src/conductor/test/engine/engineer/checkpoint-draft-pr.test.ts, README.md, docs/guides/engineer-loop.md, docs/reference/cli.md

**Steps:**
1. Extend the temporary registry fixture in engineer-cli-checkpoint.test.ts for a remote, owner-matched spec branch. Use dispatchEngineer with the real checkpointPublication adapter, isolated engineerDir and injected Git, GitHub and version probes. Provide committed marker bytes and matching authenticated owner via controlled fixtures. Record push and PR calls. No live services, user config writes or checkpoint override. Exercise success, dirty non-doc path, push rejection, draft lookup failure, refused creation and edit warning. Also drive default base and post-create recording failures through the same CLI fixture using a failed repository read and a deliberately unreadable isolated intake ledger after creation. For an event failure drive checkpointComposerRun through the CLI checkpoint injection with controlled publication and rejecting emit, as in checkpoint-draft-pr.test.ts. Verify scoped RED on missing branch and PR context.
2. In publishCheckpoint keep the existing push catch and diagnostics. Track the current operation in the invocation only. On successful push mark the branch as pushed before any lookup. Identify lookup, default base resolution, draft creation and recording failures with their cause and last confirmed result. State when creation or refresh did not complete, using unconfirmed wording if the provider response is ambiguous. For an edit error include branch, failed refresh and safe cause in the existing warning. Preserve any confirmed PR URL through later failures. Keep published and emit in order without retrying writes inside the handler.
3. Use a local error class or typed discriminant shared with runCheckpointCommand to distinguish failures after push without parsing message text. At the CLI catch add an explicit statement that this attempt saved nothing remotely to pre-push failures while retaining any existing reason and retry or resume guidance. Do not duplicate the existing failed-push diagnostic or misclassify an error after a successful save. Keep print outside the save catch. Preserve owner checks, local-only behavior and exit codes. Update the CLI reference, Composer guide and README for these outcomes and unchanged retries.
4. Run scoped GREEN with ai-conductor scoped-run on both affected test files and checkpoint-default-base-read.test.ts. Commit the reporting change and its proofs together.

**Done when:**
- [test] dispatchEngineer on successful push and creation exits zero and reports published true with the created draft URL through the real publication adapter.
- [test] Pre-push refusal and push rejection through dispatchEngineer each exit nonzero, state that this attempt saved nothing remotely, retain the cause and any existing recovery guidance including resume on divergence, and make no draft write.
- [test] Draft lookup, default base lookup and creation failures after push each exit nonzero through the checkpoint command, naming the pushed branch, failed operation and cause and stating that draft creation or refresh did not complete.
- [test] An existing draft edit failure after push produces a zero exit, the existing URL and a warning naming the pushed branch, refresh failure and cause through dispatchEngineer.
- [test] A recording or event failure after draft creation produces a nonzero checkpoint command result preserving the pushed branch, confirmed PR URL and actual recording or event error.

### Task 2: Explain unchanged checkpoints without suppressing retries

**Story:** Story 2, FR-2
**Type:** happy-path
**Dependencies:** Task 1
**Files:** src/conductor/src/engine/engineer-cli.ts, src/conductor/test/engine/engineer/engineer-cli-checkpoint.test.ts

**Steps:**
1. Reuse the controlled dispatch fixture from Task 1. Capture command output and count commits and created drafts across a clean run without a record, an identical repeat with a record, and clean retries after failed push or refused draft creation. Show scoped RED for missing no-change notice.
2. After a successful unchanged result in runCheckpointCommand use the existing diagnostic output alongside unchanged JSON to say there are no new local changes to publish. Scope this to the current invocation using committed false and leave the actual remote result visible. Preserve local-only warnings. Never infer remote currency from clean files or skip guarded push, PR discovery, creation or refresh. Keep successful retry output truthful about the existing commit being published. Leave acceptance and change-set detection untouched.
3. Verify scoped GREEN on engineer-cli-checkpoint.test.ts and checkpoint.test.ts via ai-conductor scoped-run. Commit the no-change notice and regression cases.

**Done when:**
- [test] With nothing new to publish and no outstanding publication, dispatchEngineer exits zero and explicitly reports nothing new to publish without a new commit for both clean no-record and already-current checkpoints.
- [test] After either failed push or failed draft creation, dispatchEngineer on an unchanged retry after recovery completes publication, reports the draft URL and exits zero with exactly one commit and one created PR across the attempts.

## Integration Points

Task 1 owns explicit checkpoint failure and publication reporting. For base and recording failures also route the production checkpoint through the CLI fixture, injecting a failing repository read or corrupt isolated intake ledger after draft creation. Task 2 owns clean and retry reporting. Command-level tests with controlled transports and publisher tests for remaining failure variants suffice without a separate system flow.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given a successful push and draft creation, when the checkpoint finishes, then it exits zero and reports publication with the draft URL. | 1 | "[test] dispatchEngineer on successful push and creation exits zero and reports published true with the created draft URL through the real publication adapter." | diff-local |
| Story 1 negative: Given a failure before or during push, when the checkpoint exits nonzero, then it says this attempt saved nothing remotely and preserves the cause and any existing recovery guidance. | 1 | "[test] Pre-push refusal and push rejection through dispatchEngineer each exit nonzero, state that this attempt saved nothing remotely, retain the cause and any existing recovery guidance including resume on divergence, and make no draft write." | diff-local |
| Story 1 negative: Given a pushed branch, when draft lookup, base lookup or draft creation fails, then the checkpoint exits nonzero and names the pushed branch, the failed operation and cause, and the incomplete draft creation or refresh. | 1 | "[test] Draft lookup, default base lookup and creation failures after push each exit nonzero through the checkpoint command, naming the pushed branch, failed operation and cause and stating that draft creation or refresh did not complete." | diff-local |
| Story 1 negative: Given a pushed branch with an existing draft, when its refresh fails, then the checkpoint exits zero with a warning naming the pushed branch and refresh failure and its cause. | 1 | "[test] An existing draft edit failure after push produces a zero exit, the existing URL and a warning naming the pushed branch, refresh failure and cause through dispatchEngineer." | diff-local |
| Story 1 negative: Given successful push and draft creation, when subsequent delivery recording fails, then the checkpoint exits nonzero with the pushed branch, confirmed draft URL and recording error. | 1 | "[test] A recording or event failure after draft creation produces a nonzero checkpoint command result preserving the pushed branch, confirmed PR URL and actual recording or event error." | diff-local |
| Story 2 happy: Given no new changes and no outstanding publication, when the checkpoint succeeds, then it reports nothing new to publish and exits zero without another commit. | 2 | "[test] With nothing new to publish and no outstanding publication, dispatchEngineer exits zero and explicitly reports nothing new to publish without a new commit for both clean no-record and already-current checkpoints." | diff-local |
| Story 2 negative: Given a prior failed push or draft creation, when the unchanged checkpoint is retried after recovery, then it completes publication, reports the draft URL and exits zero without a duplicate commit or PR. | 2 | "[test] After either failed push or failed draft creation, dispatchEngineer on an unchanged retry after recovery completes publication, reports the draft URL and exits zero with exactly one commit and one created PR across the attempts." | diff-local |

### Task rem-prd-audit-R1: In engineer-cli.ts runCheckpointCommand (including the unregistered-project path near :1540) prefix 'This attempt saved nothing remotely.' to every checkpoint failure that is not a post-push CheckpointPublicationError, keeping each cause and any existing retry or resume guidance without duplicating the push diagnostic. In engineer-cli-checkpoint.test.ts, drive dispatchEngineer through a dirty non-doc path, a non-spec branch, unresolved identity and a commit failure; assert a nonzero exit, the prefix, the retained cause and no push or draft write; keep the post-push tests asserting the prefix is absent.
**Gate:** prd-audit
**Rationale:** Story 1 negative path 1 says any failure before or during push must say this attempt saved nothing remotely. Plan Task 1 Step 3 already requires that statement on pre-push failures, but the build only adds it when the error is a CheckpointPushError. Every other pre-push failure throws a plain Error and omits it: unresolved machine identity, dirty non-.docs paths, unknown step, non-spec branch, stage or commit failure, and unregistered project. This is a conforming implementation and test gap inside Task 1's admitted files, checkpoint.ts and engineer-cli.ts plus their tests, so it needs no architecture, product or plan decision. The repair flips the CLI classification so that every failure not marked as post-push gets the prefix, using the existing CheckpointPublicationError typed discriminant rather than message parsing. It keeps the existing push diagnostics and retry or resume guidance and does not duplicate the prefix. Completed S1.1 and S1.3-S1.5 behaviour and coverage must survive: post-push CheckpointPublicationError and edit warnings stay unprefixed, and their tests stay unchanged.
**Criterion:** S1.2
**Parent task:** 1
**Done when:**
- [test] S1.2 is satisfied by this task.
- The repair for task rem-prd-audit-R1 is committed and its targeted tests pass.
