# Implementation Plan: Stop replay when Git leaves saved work behind

**Date:** 2026-12-13
**Design:** Technical correction for #3824 under adr-2026-09-29-automatic-rebase-flattens-merge-bearing-history.
**Stories:** .docs/stories/rebase-reports-success-when-its-set-aside-work-cou.md
**Conflict check:** Small tier. The operator approved the D8 exception for failed restoration in both feature replay and automatic PR repair. Existing replay commands and paused conflict handling remain unchanged.

## Summary

Four tasks check the result of Git's autostash restoration before the engine can treat replay as successful.

## Technical Approach

Keep both replay commands intact. Use the existing Git runner to verify the index and match the saved object to this replay. Use completed-rebase recovery for a failed restoration and the existing escalation for automatic PR resolution. No new event stream, automatic stash mutation or change to re-kick cleanup.

Verified on d19de3f416 in rebase.ts, daemon-rekick.ts, conductor.ts and autoresolve.ts. Git 2.53 reproduced a zero exit with an unmerged index and a stash whose object matched the creation message. The engine accepts that exit on initial replay and quarantine retry. The resolver checks conflicts but can retry after replay has ended. All checks below use local fixtures or injected results and are diff-local. No assumption about a particular live incident or the newest stash is required.

## Prerequisites

Use existing Vitest and scoped-run. Pin local Git fixtures to main with repository-local identity. Mock all hosted services, isolate in temporary directories and await cleanup in finally.

## Tasks

### Task 1: Verify restoration before accepting a successful replay

**Story:** Story 1, S1.1, S1.3, S1.4, S1.5
**Type:** negative-path
**Dependencies:** none
**Files:** src/conductor/src/engine/rebase.ts, src/conductor/test/engine/rebase-start-blocked.test.ts

**Steps:**
1. Extend the temporary Git and injected GitRunner cases in rebase-start-blocked.test.ts. Use overlapping and disjoint dirty edits against a changed base. Exercise ordinary and flattened starts, a successful quarantine retry that strands edits, a newer unrelated stash and failed probes. Run affected tests with ai-conductor scoped-run to RED.
2. In rebase.ts share a postcondition check before classifyClean and translation in both zero-exit branches of performRebase. Use GitRunner with C locale for replay diagnostics and unchanged arguments. Read unmerged paths with a checked NUL-delimited Git query. The existing conflictedFiles fallback treats failed reads as empty and cannot establish this postcondition.
3. Extract the Git-created autostash object abbreviation from the anchored creation line on either output stream. Validate hexadecimal input, resolve uniquely to a full commit and match against stash object IDs, independent of position. Treat an unmerged index, Git's explicit restoration failure even with empty paths, or a retained matching stash as a stop. Do not rely solely on translated text. Preserve ordinary clean Git restoration, including a successfully applied object that Git did not retain. If evidence cannot be read or attributed, identify the failed check and avoid guessing an entry.
4. Return conflict_halt with completed-rebase recovery. Include affected paths and verified stash object in the reason, retain quarantine directory and paths on retry, and preserve flatten metadata. Never apply or remove a stash. Run scoped checks to GREEN and commit as “Check saved work before classifying replay”.

**Done when:**
- [test] In the disjoint dirty-edit Git fixture performRebase restores the local bytes, returns the same classification as the corresponding clean fixture and invokes evidence translation once with the replayed head.
- [test] Initial and flattened replay fixtures returning zero with unmerged entries produce completed-rebase conflict_halt before translation. A retained matching stash even with empty conflict paths also stops replay.
- [test] After an untracked collision the zero-exit retry with failed restoration returns the same completed-rebase recovery halt identifying the saved stash by full object ID and retaining the quarantine directory and paths in both the outcome and reason.
- [test] With a newer unrelated stash, performRebase reports the original feature stash by verified object ID, its file contains the original edits, and both stash entries remain unchanged.
- [test] GitRunner failures reading the index or identifying the saved object after failed restoration halt replay with the failed check named and no unsupported stash location.

### Task 2: Keep completed restoration failures out of the paused resolver

**Story:** Story 1, S1.2
**Type:** negative-path
**Dependencies:** Task 1
**Files:** src/conductor/src/engine/rebase.ts, src/conductor/test/engine/rebase-resolution-wiring.test.ts

**Steps:**
1. Extend rebase-resolution-wiring.test.ts with an enabled recording resolver and force actual replay on overlapping dirty edits. For the conductor fixture pre-resolve unrelated gates, enter at rebase and fail on any later dispatch. Also invoke resumeRebaseFirst in a separate temporary root. Run scoped checks to RED on routing completed recovery through the resolution loop, including its false exhaustion signal.
2. In runGatedRebaseResolution return a completed-rebase halt before entering bounded resolution. Preserve ordinary paused cases. Use the existing writeRebaseOutcomeHalt and emitRebaseEvent behavior in both drivers so the original reason survives. This task owns integration proof for finish and re-kick.
3. Repeat the scoped checks to GREEN and commit as “Keep completed recovery out of rebase resolution”.

**Done when:**
- [test] With Git exit zero and unmerged entries after restoration, the conductor finish rebase and daemon resumeRebaseFirst each halt before any later step with no clean result and zero resolver calls. Each recovery note names affected paths and the saved stash object ID and omits git rebase --continue.
- [test] Both driver event traces show rebase_conflict_halt carrying the recovery reason and zero resolution attempts, exhaustion or success events for this completed replay.

### Task 3: Stop retries after restoration fails on continuation

**Story:** Story 2, S2.1, S2.2
**Type:** negative-path
**Dependencies:** Task 2
**Files:** src/conductor/src/engine/rebase.ts, src/conductor/test/engine/rebase-resolution.test.ts

**Steps:**
1. Use the rebase-resolution.test.ts resolver fixture and a two-attempt budget. Model a second paused patch separately from a finished replay with a failed stash application. Run scoped checks to RED.
2. In resolveRebaseConflicts read the saved object before invoking the resolver, following the existing onto lookup via rev-parse --git-path for rebase-merge/autostash and rebase-apply/autostash. Absence is normal without saved work. Preserve genuine active-rebase retries. Once Git has finished, apply Task 1's checked postcondition with the captured identity before another attempt, preservation guards or translation. Preserve provider setup stops, and retain recovery evidence even when a resolver reports failure after finishing Git replay.
3. Exercise the gated resolution entry with recording callbacks to GREEN and commit as “Stop retrying after autostash restoration fails”.

**Done when:**
- [test] With resolution enabled and budget for two, runGatedRebaseResolution keeps bounded resolution available for a paused patch, dispatching a second attempt for another paused patch and never exceeding the budget.
- [test] When the first resolver finishes replay but leaves restoration conflicts, the gated loop halts with the saved stash object ID after exactly one resolver call, before another attempt or evidence translation, including when the resolver reports failure after replay ended.

### Task 4: Escalate failed restoration before PR verification

**Story:** Story 2, S2.3
**Type:** negative-path
**Dependencies:** Task 3
**Files:** src/conductor/src/engine/autoresolve.ts, src/conductor/src/engine/rebase.ts, src/conductor/test/engine/autoresolve-flatten.test.ts

**Steps:**
1. Extend the resolveConflictingPr fixture in autoresolve-flatten.test.ts. Inject controlled Git results at the adapter seam for direct replay, deterministic continuation and provider continuation. Use recording GitHub, suite, resolver and publication fakes. Run scoped tests to RED.
2. Apply Task 1's shared check in resolveConflictingPr before logging initial success or entering acceptance guards. Around runTier1 capture the paused stash identity as in Task 3 and check completed continuation before handing off remaining conflicts to runTier2. Preserve active pauses. Use the existing rebase-error escalation for stopped initial or deterministic replay, and propagate Task 3's recovery reason through the existing tier-two escalation.
3. Verify the PR resolution boundary with scoped tests to GREEN and commit as “Escalate saved work conflicts before PR verification”.

**Done when:**
- [test] On a failed restoration at initial replay, deterministic continuation or provider continuation, resolveConflictingPr escalates with the saved stash object ID before any further resolver, suite or publication call, with zero pushes.
- [test] With clean restoration the resolveConflictingPr fixture reaches its existing acceptance guards and configured suite without restoration escalation.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given a dirty feature with disjoint upstream edits, when Git restores the saved work cleanly, then the local edits are present and replay keeps its usual classification and evidence translation. | 1 | "[test] In the disjoint dirty-edit Git fixture performRebase restores the local bytes, returns the same classification as the corresponding clean fixture and invokes evidence translation once with the replayed head." | diff-local |
| Story 1 negative: Given Git exits zero but restoration leaves unmerged files, when finish or daemon re-kick processes the result, then the feature halts before any later step, the halt identifies the affected paths and saved stash by object ID, and no clean result or resolver dispatch occurs. | 2 | "[test] With Git exit zero and unmerged entries after restoration, the conductor finish rebase and daemon resumeRebaseFirst each halt before any later step with no clean result and zero resolver calls. Each recovery note names affected paths and the saved stash object ID and omits git rebase --continue." | diff-local |
| Story 1 negative: Given restoration fails after a retry for an untracked file collision, when the retry exits zero, then the same recovery halt identifies the stash and retains the quarantine details. | 1 | "[test] After an untracked collision the zero-exit retry with failed restoration returns the same completed-rebase recovery halt identifying the saved stash by full object ID and retaining the quarantine directory and paths in both the outcome and reason." | diff-local |
| Story 1 negative: Given a different stash has become newest, when recovery reports the saved work, then it identifies the feature's stash without changing either entry. | 1 | "[test] With a newer unrelated stash, performRebase reports the original feature stash by verified object ID, its file contains the original edits, and both stash entries remain unchanged." | diff-local |
| Story 1 negative: Given unreadable index evidence or an unidentifiable saved stash after failed restoration, when completion is checked, then the engine stops with the failed check named and makes no unsupported claim about the stash location. | 1 | "[test] GitRunner failures reading the index or identifying the saved object after failed restoration halt replay with the failed check named and no unsupported stash location." | diff-local |
| Story 2 happy: Given replay is still paused on a patch, when the resolver is enabled and has budget, then the existing bounded resolution remains available. | 3 | "[test] With resolution enabled and budget for two, runGatedRebaseResolution keeps bounded resolution available for a paused patch, dispatching a second attempt for another paused patch and never exceeding the budget." | diff-local |
| Story 2 negative: Given a resolver finishes replay but restoration leaves conflicts, when the engine checks the result, then it halts with the saved stash identified before another resolver attempt or evidence translation. | 3 | "[test] When the first resolver finishes replay but leaves restoration conflicts, the gated loop halts with the saved stash object ID after exactly one resolver call, before another attempt or evidence translation, including when the resolver reports failure after replay ended." | diff-local |
| Story 2 negative: Given automatic PR resolution encounters a restoration failure on initial replay or continuation, when it assesses the result, then it escalates with the stash identified before any further resolver, suite or publication call. | 4 | "[test] On a failed restoration at initial replay, deterministic continuation or provider continuation, resolveConflictingPr escalates with the saved stash object ID before any further resolver, suite or publication call, with zero pushes." | diff-local |

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-09-29-automatic-rebase-flattens-merge-bearing-history#D1 | existing | none | startFeatureReplay chooses ordinary or flattened replay for both callers. The checks consume its result. |
| adr-2026-09-29-automatic-rebase-flattens-merge-bearing-history#D2 | no-change | none | Restoration occurs after the first-parent list and merge identities are fixed. |
| adr-2026-09-29-automatic-rebase-flattens-merge-bearing-history#D3 | no-change | none | The dry run still proves tree identity and rejects unsafe flattened merges before Git starts. |
| adr-2026-09-29-automatic-rebase-flattens-merge-bearing-history#D4 | no-change | none | Existing replay arguments, todo and paused patch handling remain intact. The check runs after Git finishes. |
| adr-2026-09-29-automatic-rebase-flattens-merge-bearing-history#D5 | existing | none | The flattened refusal returns before a replay exists and retains its own recovery recipe. |
| adr-2026-09-29-automatic-rebase-flattens-merge-bearing-history#D6 | existing | none | Existing replay audit and conflict events carry the result without another channel. |
| adr-2026-09-29-automatic-rebase-flattens-merge-bearing-history#D7 | no-change | none | Replay identity and verification procedures for accepted results stay intact. A failed restoration cannot reach them. |
| adr-2026-09-29-automatic-rebase-flattens-merge-bearing-history#D8 | task | task-1, task-2, task-3, task-4 | On a failed restoration at initial replay, deterministic continuation or provider continuation, resolveConflictingPr escalates with the saved stash object ID before any further resolver, suite or publication call, with zero pushes. |
| adr-2026-09-29-automatic-rebase-flattens-merge-bearing-history#D9 | no-change | none | Pre-mutation planning errors retain startFailure because restoration requires an actual replay. |

### Task rem-prd-audit-1: Add a real-Git performRebase test in rebase-start-blocked.test.ts covering a newer unrelated stash (Covers: S1.4). Assert the feature stash is reported by its verified full object ID, its contents hold the original edits, and both stash entries stay unchanged.
**Gate:** prd-audit
**Rationale:** The implementation already conforms: verifyAutostashRestoration finds the stash from this replay's 'Created autostash' output or the rebase autostash file, and never reads refs/stash or stash@{0}. Only the proof is missing. Approved plan task 1 (step 1 and its done-when item for a newer unrelated stash) already covers this test, so it is BUILD work inside the approved scope, with no architecture, product or plan decision needed. The active history file has no prior cases or laps. Add a real temporary-Git test to rebase-start-blocked.test.ts. It dirties a tracked file and lets performRebase autostash it, then pushes a newer unrelated stash before the restoration check runs (for example by failing restoration with a conflicting base change). It asserts that the reported stash is the feature's full verified object ID and not stash@{0}, that `git show <id>` contains the original edits, and that both stash entries' IDs and order are unchanged afterward. Keep the existing stubbed test 'fails closed on retained or unverifiable saved-work evidence' and its S1.3/S1.5 coverage.
**Criterion:** S1.4
**Parent task:** 1
**Done when:**
- [test] S1.4 is satisfied by this task.
- The repair for task rem-prd-audit-1 is committed and its targeted tests pass.
