# Implementation Plan: Protect project runtime paths at commit time

**Date:** 2026-12-24
**Design:** [Product requirements](../specs/2026-12-24-reject-commits-that-stage-memory-or-pipeline-paths.md)
**Stories:** .docs/stories/reject-commits-that-stage-memory-or-pipeline-paths.md
**Conflict check:** Clean as of 2026-12-24

## Summary

Thirteen tasks protect ordinary and prepared commits while preserving project hooks. The Git metadata belongs only to the selected project. No history rewrite is involved.

## Technical Approach

The approved decisions in adr-2026-12-24-runtime-path-commit-guard govern one static candidate policy and two entry paths. Registration installs ordinary delegates and retains original targets. Worktree preparation keeps its own hook directory and common-hook chain. Preserve Git's candidate index even when a pathspec creates a temporary index. The July 9 attribution contract and August 7 protected-artifact gate remain enforced for their current subjects. Match the existing Git hook asset inventory. Use existing admitted Git and filesystem adapters for I/O and keep new orchestration pure with injected operations. Never expand the boundary allowlist.

Use isolated local Git integration tests for index, worktree, hooks and registration behavior. Every fixture owns an mkdtemp root, a private home and registry, pinned initial branch and local identity, no system Git configuration and no external remotes. Dispose only the exact fixture through its cleanup path. Mock unrelated process boundaries, including the engine launcher, and first verify benign calls reach the mock. No actual host hooks or live registry. Start with a failing behavioral case for each change, run only the affected tests through ai-conductor scoped-run, and finish each task with its stated checks green. Test tasks may share a fixture and assertions. Keep each task's own close evidence attributable by test reference.

## Prerequisites

Existing project Git and shell tooling. The operator approved complete registered checkout coverage, including consumer adoption and ordinary skill workflows.

## Tasks

### Task 1: Classify Git candidate names
**Story:** Story 1
**Type:** happy-path
**Dependencies:** none
**Files:** `src/conductor/src/engine/git-hook-assets.ts`, `src/conductor/test/engine/runtime-commit-guard.test.ts`

**Steps:**
1. Write the local Git integration case "Classify Git candidate names" covering S1.1, S1.2. Observe RED through scoped-run.
2. Export the static shell policy in git-hook-assets.ts following its existing interpreter-source inventory convention. Capture checked git diff --cached --no-renames --name-only -z output in a private temporary file, clean it on every exit, and match complete root or root-plus-slash byte prefixes with case-sensitive comparisons. Format names reversibly without evaluating them or reading the named files. The invocation environment owns the selected index. Use the generated policy through a local Git pre-commit fixture here. Task 4 owns managed installation and Task 8 ordinary installation.
3. Verify GREEN through scoped-run and commit "Classify Git candidate names".

**Done when:**
- [test] The installed fixture pre-commit policy rejects an agent’s forced .memory/index.md and .pipeline/task-status.json mixed with source edits, emits both names and no file contents, and leaves HEAD unchanged.
- [test] The Git fixture rejects root symlinks, replacements, tracked removals and moves into and out of each tree, identifies every affected reserved path including a newline name, and publishes no revision.

### Task 2: Respect Git selection and correction
**Story:** Story 2
**Type:** happy-path
**Dependencies:** Task 1
**Files:** `src/conductor/src/engine/git-hook-assets.ts`, `src/conductor/test/engine/runtime-commit-guard.test.ts`

**Steps:**
1. Write the local Git integration case "Respect Git selection and correction" covering S2.1, S2.2, S2.3. Observe RED through scoped-run.
2. Keep the policy independent of working tree traversal. Exercise a temporary index created by git commit with a source pathspec. Never reset or unstage the user’s edits from a hook. Use real isolated Git because checking a fabricated list would miss partial commit selection.
3. Verify GREEN through scoped-run and commit "Respect Git selection and correction".

**Done when:**
- [test] The Git fixture commits .memory-backup, .pipeline2 and docs/.memory/example together successfully and compares the resulting tree against all three expected entries.
- [test] The hook honors a source-only pathspec despite another forbidden staged addition. The revision contains only the source edit and the forbidden addition stays staged.
- [test] After a mixed refusal the candidate index object IDs and working bytes match both original selections and contents. Unstaging reserved entries and retrying commits only valid work.

### Task 3: Reject unknown index state
**Story:** Story 2
**Type:** negative-path
**Dependencies:** Task 1
**Files:** `src/conductor/src/engine/git-hook-assets.ts`, `src/conductor/test/engine/runtime-commit-guard.test.ts`

**Steps:**
1. Write the local Git integration case "Reject unknown index state" covering S2.4. Observe RED through scoped-run.
2. Capture command status before consuming the static policy input. Fail without inspecting partial output on a failed read, malformed NUL stream or temporary-storage failure. Use the isolated hook invocation with controlled failed Git and temp operations, no real project index.
3. Verify GREEN through scoped-run and commit "Reject unknown index state".

**Done when:**
- [test] The runtime policy exits nonzero and reports an index read error when the selected changes cannot be determined, even after partial output.
- [test] The failing temporary-storage fixture exits nonzero without reading the working files or leaving a candidate list behind.

### Task 4: Protect prepared and stacked commits
**Story:** Story 3
**Type:** negative-path
**Dependencies:** Task 2, Task 3
**Files:** `src/conductor/src/engine/git-hook-assets.ts`, `src/conductor/src/engine/worktree-prepare.ts`, `src/conductor/test/integration/managed-runtime-hooks.test.ts`

**Steps:**
1. Write the local Git integration case "Protect prepared and stacked commits" covering S3.3. Observe RED through scoped-run.
2. Integrate the shared static policy into the generated managed pre-commit before stack routing and phase returns. Reuse executable, fail-closed installation in writeGitHooksAndWire. Exercise normal and operator-round provisioning via that production entry in disposable Git. Match current shell source inventory requirements. Preserve the existing common hook delegate, all protected-artifact rules and independent stack decisions on eligible changes.
3. Verify GREEN through scoped-run and commit "Protect prepared and stacked commits".

**Done when:**
- [test] With hooks installed by writeGitHooksAndWire, agent commits staging .pipeline/task-status.json in a no-phase prepared checkout and a stacked BUILD child both fail naming that path before any unrelated refusal.
- [test] In managed fixtures a clean candidate reaches existing stack and artifact gates. Independent failed stack routing, denied protected artifact, common pre-commit veto and failed hook wiring each remain blocking.

### Task 5: Guard verification-skipping commits
**Story:** Story 1
**Type:** negative-path
**Dependencies:** Task 4
**Files:** `src/conductor/src/engine/git-hook-assets.ts`, `src/conductor/test/integration/managed-runtime-hooks.test.ts`

**Steps:**
1. Write the local Git integration case "Guard verification-skipping commits" covering S1.3. Observe RED through scoped-run.
2. Insert the same static check in the generated prepare-commit-msg path before amend, rebase or empty-index attribution returns. Keep task, co-author and round stamping in their prior cases. Run an isolated initial and amend pair via real Git, avoiding any live branch.
3. Verify GREEN through scoped-run and commit "Guard verification-skipping commits".

**Done when:**
- [test] For a reserved file on initial commit or amend with --no-verify, Git invokes the managed message preparation guard, fails naming that path and keeps the unborn branch or existing tip intact.
- [test] An allowed managed commit retains its original attribution behavior and a message-only amend gains no spurious task trailer.

### Task 6: Resolve project check destinations
**Story:** Story 5
**Type:** happy-path
**Dependencies:** none
**Files:** `src/conductor/src/engine/runtime-commit-guard.ts`, `src/conductor/test/engine/project-hook-delegation.test.ts`

**Steps:**
1. Write the unit case "Resolve project check destinations" covering Story 5 destination groundwork. Observe RED through scoped-run.
2. Build a pure typed classifier in runtime-commit-guard.ts with required inputs for Git common directory, explicit scope, effective path, existing owned installation, and worktree identity. Distinguish ordinary inheritance, explicit checkout overrides and positively verified prepared installations. Preserve the original target as data. Parse Git-consistent relative paths in the invocation context. No direct external imports. Task 8 integrates this with registration and Task 9 proves delegation.
3. Verify GREEN through scoped-run and commit "Resolve project check destinations".

**Done when:**
- [test] Classifier tests preserve distinct common, relative and absolute delegate destinations, including paths with spaces, and distinguish configured overrides from inherited worktree values.
- [test] An owned wrapper resolves back to its original destination on repeated classification. An arbitrary directory ending in git-hooks never establishes managed ownership.

### Task 7: Delegate without masking project decisions
**Story:** Story 5
**Type:** negative-path
**Dependencies:** Task 1, Task 6
**Files:** `src/conductor/src/engine/git-hook-assets.ts`, `src/conductor/src/engine/runtime-commit-guard.ts`, `src/conductor/test/engine/project-hook-delegation.test.ts`

**Steps:**
1. Write the local Git integration case "Delegate without masking project decisions" covering S5.2, S5.3. Observe RED through scoped-run.
2. Generate static ordinary delegators for commit hooks and pass-through Git hooks from git-hook-assets.ts. Store original destinations in protected local data, never in interpreted source. Preserve executable, argument, cwd, environment, stdin and failure semantics. Place checks before delegating pre-commit and prepare-commit-msg and after successful project commit callbacks. Recheck managed project commit callbacks too, without enabling project hooks that were previously dormant there. Keep existing engine ref and push hooks unchanged. Test installed shell fixtures in local Git. Task 9 owns ordinary admission integration.
3. Verify GREEN through scoped-run and commit "Delegate without masking project decisions".

**Done when:**
- [test] An original project hook veto prevents a valid commit after fixture adoption, with the original executable byte-identical and its nonzero status propagated.
- [test] After a successful project pre-commit adds .pipeline/task-status.json to valid work, the delegate recheck refuses the commit naming that new path.
- [test] Allowed checks execute exactly once. The delegator neither invokes a non-executable file nor treats user-controlled path characters as shell code. A managed common check that stages a forbidden entry is rechecked before success.

### Task 8: Adopt ordinary and linked checkouts
**Story:** Story 3
**Type:** happy-path
**Dependencies:** Task 4, Task 5, Task 6, Task 7
**Files:** `src/conductor/src/engine/registry-cli.ts`, `src/conductor/src/engine/runtime-commit-guard.ts`, `src/conductor/src/engine/worktree-prepare.ts`, `src/conductor/src/engine/git-hook-assets.ts`, `src/conductor/test/integration/registration-hooks.test.ts`

**Steps:**
1. Write the local Git integration case "Adopt ordinary and linked checkouts" covering S3.1, S3.2. Observe RED through scoped-run.
2. Connect runRegister after project validation to reversible adoption before upsertProject. Use existing Git and filesystem bindings in registry-cli.ts and worktree-prepare.ts as required operations for the new pure orchestrator. Resolve Git metadata with git rev-parse and worktree list --porcelain -z. Discover original hooks per scope before writing. Install private executable ordinary wrappers and point local core.hooksPath at an absolute owned directory. Preserve original default common hooks. Reconcile existing explicit worktree overrides separately and refresh only owned managed commit hooks via the established executable writer. Verify effective settings in every checkout before publication. Task 11 and Task 12 add race, refusal and recovery defenses. Keep preparation alone from modifying primary config.
3. Verify GREEN through scoped-run and commit "Adopt ordinary and linked checkouts".

**Done when:**
- [test] After runRegister on a real temporary repository with a linked checkout, create another linked checkout. Valid ordinary commits succeed on all three without an active build.
- [test] Operator and direct skill commits including .memory/index.md in those primary, pre-existing and future linked checkouts without a build each fail naming that path.
- [test] Admission refreshes previously installed managed commit hooks and leaves their worktree-specific directory, stack, attribution, ref and push protections effective. Ordinary checkouts inherit no managed task or ref checks.

### Task 9: Preserve original custom checks on repeat adoption
**Story:** Story 5
**Type:** happy-path
**Dependencies:** Task 8
**Files:** `src/conductor/src/engine/registry-cli.ts`, `src/conductor/src/engine/runtime-commit-guard.ts`, `src/conductor/src/engine/git-hook-assets.ts`, `src/conductor/test/integration/registration-hooks.test.ts`

**Steps:**
1. Write the local Git integration case "Preserve original custom checks on repeat adoption" covering S5.1. Observe RED through scoped-run.
2. Exercise runRegister twice with real default, checkout-relative, absolute custom and worktree-specific hook locations in isolated repositories. Cover standard Git hook names and existing project-specific executable hooks. Use owned wrappers and a saved original target across repeat adoption. Preserve Git invocation context for relative hooks including linked worktrees. Verify non-commit delegation with an input-consuming fixture and a failing callback. Avoid invoking project scripts during installation.
3. Verify GREEN through scoped-run and commit "Preserve original custom checks on repeat adoption".

**Done when:**
- [test] After two runRegister calls and a clean commit, default, absolute custom, relative custom and checkout-specific checks each run exactly once where applicable with unchanged arguments and input. Unrelated hooks still run with the original input.
- [test] Real Git invokes the original refusing delegate after registration and propagates its veto. A project pre-commit that successfully stages .pipeline/task-status.json still yields a named refusal. The original scripts and global settings are byte-identical.

### Task 10: Restrict the bookkeeping exemption
**Story:** Story 4
**Type:** happy-path
**Dependencies:** Task 5, Task 8
**Files:** `src/conductor/src/engine/git-hook-assets.ts`, `src/conductor/test/integration/registration-hooks.test.ts`, `src/conductor/test/integration/managed-runtime-hooks.test.ts`

**Steps:**
1. Write the local Git integration case "Restrict the bookkeeping exemption" covering S4.1, S4.2. Observe RED through scoped-run.
2. Keep exact CONDUCT_ENGINE_COMMIT=1 recognition in the shared runtime policy. Existing generated bookkeeping bypasses continue to own their original domains. Do not set the marker on behalf of authors. Use both prepared and registered isolated commits, with no project veto in exemption-positive cases.
3. Verify GREEN through scoped-run and commit "Restrict the bookkeeping exemption".

**Done when:**
- [test] Real registered ordinary and managed Git commits with only the exact existing CONDUCT_ENGINE_COMMIT=1 bookkeeping exemption and a reserved path are permitted by the runtime guard in both checkouts.
- [test] Unset, zero and true markers each fail for the same reserved change and identify its path in ordinary and managed checkouts.
- [test] An unrelated project veto retains its prior authority in an ordinary checkout even under the engine marker.

### Task 11: Refuse unsafe activation before publication
**Story:** Story 6
**Type:** negative-path
**Dependencies:** Task 8, Task 9
**Files:** `src/conductor/src/engine/runtime-commit-guard.ts`, `src/conductor/src/engine/registry-cli.ts`, `src/conductor/src/engine/worktree-prepare.ts`, `src/conductor/test/integration/registration-hooks.test.ts`

**Steps:**
1. Write the local Git integration case "Refuse unsafe activation before publication" covering S6.2. Observe RED through scoped-run.
2. Preflight owned directories and targets in the admission orchestrator. Reject symlink substitution at owned write boundaries, recursion including aliases back into generated directories, ambiguous conditional destinations, unavailable checkouts, unowned collisions and failed storage. Check writable staging without executing delegates. Report the failed location and a recovery action through the existing CLI failure path. Use injected storage failures for permission or space errors so root privileges cannot mask them.
3. Verify GREEN through scoped-run and commit "Refuse unsafe activation before publication".

**Done when:**
- [test] runRegister returns nonzero for a recursive hook destination or unwritable installation target, names the location and correction, leaves prior checks operational and registry bytes unchanged.
- [test] Unsafe links, unowned collisions, unresolved checkout targets and disk-full injection produce a refusal without writing through the target or executing an existing hook.

### Task 12: Recover failed and interrupted activation
**Story:** Story 6
**Type:** negative-path
**Dependencies:** Task 11
**Files:** `src/conductor/src/engine/runtime-commit-guard.ts`, `src/conductor/src/engine/registry-cli.ts`, `src/conductor/src/engine/worktree-prepare.ts`, `src/conductor/test/integration/registration-hooks.test.ts`

**Steps:**
1. Write the local Git integration case "Recover failed and interrupted activation" covering S6.3, S6.4. Observe RED through scoped-run.
2. Serialize adoption under common Git metadata using an exclusive ownership record with safe stale-owner handling. Stage complete private assets and record previous values and owned replacements before publication. Compare before changing and restoring. Keep the original target available for retry after interruption. On failure roll back owned settings, executable assets and scoped overrides in reverse order. Preserve unrelated concurrent changes and report any unresolved recovery. Make registry upsert the last fallible publication step. Inject interruptions and simultaneous ownership changes through controlled boundaries.
3. Verify GREEN through scoped-run and commit "Recover failed and interrupted activation".

**Done when:**
- [test] runRegister reports failure with recovery guidance after a checkout update fails partway or registry publication fails, restores earlier owned settings and executable checks, and preserves concurrent edits.
- [test] After an interrupted activation, retry via runRegister installs effective protection confirmed by a refused reserved commit, one invocation of the original project check on valid work, and exactly one canonical project record.
- [test] An active competing owner prevents any change and a safely stale attempt can be recovered without nesting delegates or replacing unowned edits.

### Task 13: Admit scaffolded and upgrading consumers
**Story:** Story 6
**Type:** happy-path
**Dependencies:** Task 10, Task 12
**Files:** `src/conductor/src/engine/registry-cli.ts`, `src/conductor/src/engine/runtime-commit-guard.ts`, `src/conductor/test/integration/registration-hooks.test.ts`

**Steps:**
1. Write the local Git integration case "Admit scaffolded and upgrading consumers" covering S6.1. Observe RED through scoped-run.
2. Reuse the same transactional admission in runCreate between successful scaffolding and registry publication. Preserve existing no-clobber rules, created provenance, canonical identity and error reporting. Exercise a pre-existing registered project via the same per-project runRegister update route plus a fresh runCreate and re-registration. The implementation PR requires a real hook-wiring migration using ai-conductor register on the current registered primary project only, with normal updater approval. Exercise that existing CLI route with disposable project roots. No global sweep or interactive operation is part of BUILD.
3. Verify GREEN through scoped-run and commit "Admit scaffolded and upgrading consumers".

**Done when:**
- [test] The consumer entry points runCreate and upgrade re-registration via runRegister each cause a forced .pipeline/task-status.json commit to fail naming the path. Each retains exactly one canonical registry entry and its original created or registered provenance.
- [test] Failed guard activation during create reports failure without publishing a registered project. Non-empty target refusal remains side-effect free, and adoption never edits an unrelated repository.

## Integration Points

Task 4 owns prepared and stack refusal, Task 5 verification-skipping assurance, Task 8 normal registration and linked checkout coverage, Task 9 custom-hook interoperability, Task 10 the shared exemption, Task 11 preflight, Task 12 recovery and Task 13 consumer creation and migration. Tasks 1–3 and 6–7 exercise the focused policy and delegation boundaries.

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
|---|---|---|---|
| adr-2026-12-24-runtime-path-commit-guard#D1 | task | task-1, task-2, task-3, task-10 | The installed fixture pre-commit policy rejects an agent’s forced .memory/index.md and .pipeline/task-status.json mixed with source edits, emits both names and no file contents, and leaves HEAD unchanged. |
| adr-2026-12-24-runtime-path-commit-guard#D2 | task | task-8, task-13 | After runRegister on a real temporary repository with a linked checkout, create another linked checkout. Valid ordinary commits succeed on all three without an active build. |
| adr-2026-12-24-runtime-path-commit-guard#D3 | task | task-9, task-6, task-7, task-11 | After two runRegister calls and a clean commit, default, absolute custom, relative custom and checkout-specific checks each run exactly once where applicable with unchanged arguments and input. Unrelated hooks still run with the original input. |
| adr-2026-12-24-runtime-path-commit-guard#D4 | task | task-4, task-5, task-7 | With hooks installed by writeGitHooksAndWire, agent commits staging .pipeline/task-status.json in a no-phase prepared checkout and a stacked BUILD child both fail naming that path before any unrelated refusal. |
| adr-2026-12-24-runtime-path-commit-guard#D5 | task | task-12, task-11 | runRegister reports failure with recovery guidance after a checkout update fails partway or registry publication fails, restores earlier owned settings and executable checks, and preserves concurrent edits. |

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
|---|---|---|---|
| Story 1 happy: Given forced additions of .memory/index.md and .pipeline/task-status.json alongside source edits, when an agent commits, then the commit fails, names both reserved paths without their contents and leaves the revision unchanged. | 1 | "[test] The installed fixture pre-commit policy rejects an agent’s forced .memory/index.md and .pipeline/task-status.json mixed with source edits, emits both names and no file contents, and leaves HEAD unchanged." | diff-local |
| Story 1 negative: Given a reserved root symlink, replacement, tracked removal or move into or out of either reserved tree, when an operator commits the change, then every affected reserved path is identifiable and no revision is published. | 1 | "[test] The Git fixture rejects root symlinks, replacements, tracked removals and moves into and out of each tree, identifies every affected reserved path including a newline name, and publishes no revision." | diff-local |
| Story 1 negative: Given a reserved file selected for an initial commit or amend, when verification is skipped, then the operation still fails naming the path and leaves the prior revision or unborn branch intact. | 5 | "[test] For a reserved file on initial commit or amend with --no-verify, Git invokes the managed message preparation guard, fails naming that path and keeps the unborn branch or existing tip intact." | diff-local |
| Story 2 happy: Given staged .memory-backup, .pipeline2 and nested docs/.memory/example, when those files alone are committed, then the commit succeeds and contains all three. | 2 | "[test] The Git fixture commits .memory-backup, .pipeline2 and docs/.memory/example together successfully and compares the resulting tree against all three expected entries." | diff-local |
| Story 2 happy: Given a forbidden staged addition and a separate valid source edit, when the operator commits only the source path, then only that edit enters history and the forbidden addition stays staged. | 2 | "[test] The hook honors a source-only pathspec despite another forbidden staged addition. The revision contains only the source edit and the forbidden addition stays staged." | diff-local |
| Story 2 negative: Given a mixed change that is refused, when the operator inspects the index and working files and then unstages the reserved entries, then the refusal left both selections and contents intact and a retry commits only the valid work. | 2 | "[test] After a mixed refusal the candidate index object IDs and working bytes match both original selections and contents. Unstaging reserved entries and retrying commits only valid work." | diff-local |
| Story 2 negative: Given the check cannot determine the selected changes, when invoked, then it returns failure and identifies an index read error. | 3 | "[test] The runtime policy exits nonzero and reports an index read error when the selected changes cannot be determined, even after partial output." | diff-local |
| Story 3 happy: Given a registered repository with a primary checkout and a linked checkout, when a user creates another linked checkout after registration and makes a valid commit in each checkout, then all three succeed without requiring an active build. | 8 | "[test] After runRegister on a real temporary repository with a linked checkout, create another linked checkout. Valid ordinary commits succeed on all three without an active build." | diff-local |
| Story 3 negative: Given those three checkouts without a build session, when ordinary operator or direct skill commits include .memory/index.md, then each checkout rejects the commit naming the path. | 8 | "[test] Operator and direct skill commits including .memory/index.md in those primary, pre-existing and future linked checkouts without a build each fail naming that path." | diff-local |
| Story 3 negative: Given a prepared checkout with no active phase or a stacked child in BUILD, when an agent stages .pipeline/task-status.json, then both reject the commit naming the path before any unrelated refusal. | 4 | "[test] With hooks installed by writeGitHooksAndWire, agent commits staging .pipeline/task-status.json in a no-phase prepared checkout and a stacked BUILD child both fail naming that path before any unrelated refusal." | diff-local |
| Story 4 happy: Given an otherwise valid bookkeeping commit with the existing explicit exemption, when it includes a reserved path in an ordinary or managed checkout, then the runtime guard permits that commit in both. | 10 | "[test] Real registered ordinary and managed Git commits with only the exact existing CONDUCT_ENGINE_COMMIT=1 bookkeeping exemption and a reserved path are permitted by the runtime guard in both checkouts." | diff-local |
| Story 4 negative: Given the same change without the exact exemption, when attempted with an unset marker, zero or the word true, then each attempt fails naming the reserved path. | 10 | "[test] Unset, zero and true markers each fail for the same reserved change and identify its path in ordinary and managed checkouts." | diff-local |
| Story 5 happy: Given executable project checks at the default, absolute custom, relative custom or checkout-specific location, when registration is repeated and clean work is committed, then each applicable original check runs exactly once with its original arguments and input, and unrelated hooks still run. | 9 | "[test] After two runRegister calls and a clean commit, default, absolute custom, relative custom and checkout-specific checks each run exactly once where applicable with unchanged arguments and input. Unrelated hooks still run with the original input." | diff-local |
| Story 5 negative: Given an existing project check that vetoes an otherwise valid commit, when run after adoption, then its failure still prevents the commit and its executable is unchanged. | 9 | "[test] Real Git invokes the original refusing delegate after registration and propagates its veto. A project pre-commit that successfully stages .pipeline/task-status.json still yields a named refusal. The original scripts and global settings are byte-identical." | diff-local |
| Story 5 negative: Given an existing pre-commit check that adds .pipeline/task-status.json to a valid change and succeeds, when the commit proceeds, then it is refused naming the newly staged path. | 9 | "[test] Real Git invokes the original refusing delegate after registration and propagates its veto. A project pre-commit that successfully stages .pipeline/task-status.json still yields a named refusal. The original scripts and global settings are byte-identical." | diff-local |
| Story 6 happy: Given a newly created consumer project or an existing consumer re-registering during upgrade, when admission succeeds, then a forced .pipeline/task-status.json commit fails naming the path and each project has one registry entry with its original provenance. | 13 | "[test] The consumer entry points runCreate and upgrade re-registration via runRegister each cause a forced .pipeline/task-status.json commit to fail naming the path. Each retains exactly one canonical registry entry and its original created or registered provenance." | diff-local |
| Story 6 negative: Given a recursive hook destination or unwritable installation target, when registration is attempted, then it fails with the location and a corrective action, preserves prior checks and leaves the registry unchanged. | 11 | "[test] runRegister returns nonzero for a recursive hook destination or unwritable installation target, names the location and correction, leaves prior checks operational and registry bytes unchanged." | diff-local |
| Story 6 negative: Given an activation failure after one checkout changed or a failed registry write, when registration returns, then it reports failure with recovery guidance and restores previous owned settings without overwriting concurrent changes. | 12 | "[test] runRegister reports failure with recovery guidance after a checkout update fails partway or registry publication fails, restores earlier owned settings and executable checks, and preserves concurrent edits." | diff-local |
| Story 6 negative: Given an interrupted adoption, when a later retry runs after the interruption, then it restores effective protection with a single original check invocation and no duplicate project entry. | 12 | "[test] After an interrupted activation, retry via runRegister installs effective protection confirmed by a refused reserved commit, one invocation of the original project check on valid work, and exactly one canonical project record." | diff-local |

### Task rem-as-built-rem-callback-recheck: src/conductor/src/engine/git-hook-assets.ts and src/conductor/src/engine/worktree-prepare.ts: run the shared runtime path guard after each successful project callback in managed pre-commit, prepare-commit-msg and commit-msg and in ordinary runtimeGuardWrapper prepare-commit-msg and commit-msg, retaining the existing pre-delegation checks, callback vetoes, dormant early returns and exact engine exemption; add real-Git cases in src/conductor/test/integration/managed-runtime-hooks.test.ts and src/conductor/test/integration/registration-hooks.test.ts where each such callback succeeds after staging .pipeline/task-status.json, asserting the commit is refused naming that path, HEAD is unchanged and the callback ran once, plus a clean callback that still commits
**Gate:** as-built
**Rationale:** Approved decision 4 is unambiguous: recheck after applicable project callbacks that may have staged files. Source confirms that both renderers omit checks after prepare-commit-msg delegation and that managed pre-commit omits its check after the common hook. This is implementation drift admitted by Task 7, whose steps require checks after successful project commit callbacks, including managed ones, with no architecture change. The commit-msg callback is the same defect in both renderers and is admitted by the same Task 7 step, so it is included. The pre-merge-commit callback is excluded because Git runs the guarded prepare-commit-msg afterwards. Do not run callbacks that managed early returns currently leave dormant. Preserve the exact CONDUCT_ENGINE_COMMIT=1 exemption, single callback execution, arguments and veto status, plus the Task 5 and Task 7 coverage.
**Governing clause:** adr-2026-12-24-runtime-path-commit-guard decision 4
**Done when:**
- adr-2026-12-24-runtime-path-commit-guard decision 4 is satisfied by this task.
- The repair for task rem-as-built-rem-callback-recheck is committed and its targeted tests pass.

### Task rem-as-built-rem-bounded-managed-refresh: src/conductor/src/engine/worktree-prepare.ts: replace the writeGitHooksAndWire call in the prepared branch of reconcileRuntimeGuardCheckout with a bounded refresh that writes only pre-commit, prepare-commit-msg and commit-msg from the managed renderers, leaving reference-transaction, pre-push, the Git wrapper, ownership marker and Git configuration untouched, and keep writeGitHooksAndWire unchanged for full preparation; in src/conductor/test/integration/registration-hooks.test.ts register a repository with a prepared checkout holding outdated commit hooks and distinct sentinel ref, push and Git-wrapper assets, asserting the three commit hooks become current and executable, all other assets and worktree configuration stay byte-identical, and a reserved commit is refused
**Gate:** as-built
**Rationale:** Approved decision 2 limits registration to refreshing only the owned commit hooks of existing managed worktrees using the managed renderer. Source confirms that the prepared branch of reconcileRuntimeGuardCheckout calls writeGitHooksAndWire, which also rewrites reference-transaction, pre-push, the Git wrapper and worktree configuration. Task 8 admits the bounded refresh and requires managed directory, stack, attribution, ref and push protections to remain effective, so this is BUILD work with no architecture change. Full worktree preparation keeps its current writer and behavior. The new operation must use the recorded atomic writes specified for the finding on decision 5, so the two repairs form one prepared-refresh path.
**Governing clause:** adr-2026-12-24-runtime-path-commit-guard decision 2
**Done when:**
- adr-2026-12-24-runtime-path-commit-guard decision 2 is satisfied by this task.
- The repair for task rem-as-built-rem-bounded-managed-refresh is committed and its targeted tests pass.

### Task rem-as-built-rem-reversible-asset-refresh: src/conductor/src/engine/worktree-prepare.ts: route prepared commit-hook refresh and ordinary wrapper replacement through one operation that rejects symlinks at the target file and at directory components below the owning checkout or common Git directory, stages complete content, atomically renames it and records prior bytes, mode or absence before each replacement; extend rollbackRuntimeGuardActivation to restore still-owned assets and configuration in reverse order, preserve concurrent edits and report unresolved asset paths; await all started wrapper writes before rollback; in src/conductor/test/integration/registration-hooks.test.ts cover a prepared refresh failing after its first hook replacement, registry publication failure after refresh, repeat ordinary adoption failure, a concurrent hook edit, and symlinked prepared hook file and directory targets, asserting original bytes and modes are restored, the concurrent edit survives, link targets are untouched and the registry is unchanged
**Gate:** as-built
**Rationale:** Approved decision 5 requires staged assets, atomic replacement, refusal of unsafe links and restoration of still-owned changes. Source confirms that the prepared refresh writes hooks directly and that rollback records only configuration changes. Tasks 11 and 12 admit the repair through symlink refusal at owned write boundaries, recorded owned replacements and reverse-order rollback of executable assets, so no architecture decision is open. The ordinary wrapper set has the same missing asset rollback on repeat adoption and is admitted by the same Task 12 step, so both branches should share one recorded replacement operation. Restore an asset only when its current contents and mode still match what this activation wrote, preserving concurrent edits. Keep the existing configuration rollback, lock serialization and stale-attempt retry coverage.
**Governing clause:** adr-2026-12-24-runtime-path-commit-guard decision 5
**Done when:**
- adr-2026-12-24-runtime-path-commit-guard decision 5 is satisfied by this task.
- The repair for task rem-as-built-rem-reversible-asset-refresh is committed and its targeted tests pass.
