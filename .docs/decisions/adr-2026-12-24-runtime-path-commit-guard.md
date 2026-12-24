# ADR: Protect runtime paths across registered Git checkouts

**Date:** 2026-12-24
**Status:** APPROVED
**Deciders:** James Stoup, scope A for #3708 and routine in-scope DECIDE authorization

## Context

A forced add can put shared memory or task state into a feature's history. Removing it in a later commit still leaves the original change available for replay. The operator chose coverage for registered projects including direct skills, ordinary commits and managed worktrees. The July 9 attribution design and August 7 protected-artifact design both provision hooks only inside managed worktrees. Neither owns installation in a registered repository's common Git metadata.

## Options Considered

### Extend only the managed pre-commit hook

This keeps the installation boundary small but misses ordinary operator and skill sessions. It also misses commits that suppress pre-commit.

### Reconcile a project installation and extend managed hooks

This requires preserving project hooks and an explicit upgrade path. It covers the ordinary checkout without installing task attribution or stack policy there. Selected for the approved scope.

## Decision

1. **One policy for the actual Git candidate.** Ship a static shell guard with the existing Git assets. Read the actual invocation's index, retaining Git's temporary index for partial commits. Use checked, NUL-delimited cached diff names against HEAD or the initial empty tree with rename detection disabled. Reject exactly the root entries `.memory` and `.pipeline` and descendants. Include both sides of moves and all change kinds. Never traverse the filesystem to classify names. Print every offending path with reversible quoting, no contents. Fail on indeterminate reads. Never mutate the index, working files or history. Only exact `CONDUCT_ENGINE_COMMIT=1` exempts engine bookkeeping from this guard. This existing convention is trusted, not authentication.
2. **Install at project admission.** After normal validation or scaffolding and before registry upsert, reconcile an owned, executable hook directory in the repository's common Git metadata and set an absolute repository-local `core.hooksPath`. Preserve prior effective destinations as private data. Ordinary future linked worktrees inherit the repository setting. Enumerate current worktrees and reconcile explicitly overriding worktree configurations separately. Reuse ordinary wrappers for unprepared overrides, retaining their respective targets. Refresh only the owned commit hooks of existing managed worktrees using the managed renderer. Do not classify an arbitrary custom directory by basename. Keep managed worktree configuration separate. Registration never changes tracked project files, unrelated projects or global settings. Existing consumer projects adopt by an approved per-project re-registration migration. The harness itself uses explicit re-registration because its own project migration is skipped.
3. **Preserve project ownership.** Keep original hook files untouched. Ordinary wrappers delegate to the original executable by name in its original Git context, including default, absolute, and checkout-relative destinations. Preserve arguments, stdin, environment, exit status and vetoes. Forward unrelated Git hooks too. Store targets as data, never generated shell source. Preserve the prior common-hook chain for managed worktrees and their existing attribution, routing, protected-artifact, ref and push controls. Do not activate previously dormant project scripts in managed worktrees. Retain separate ownership of preparation and registration. Never turn an ordinary checkout into an engine-prepared one. The registration path must refuse unsafe, recursive or unresolvable configurations without changing them.
4. **Guard both normal and verification-skipping commits.** Run before normal pre-commit processing so every offending path is reported before stack or phase refusal. Also run in prepare-commit-msg before attribution abstentions, including amend and requests skipping verification. Recheck after applicable project callbacks that may have staged files. Each original applicable hook runs once on an allowed path and retains veto authority. A runtime refusal cannot be overridden. This covers local Git commits with the installed hooks, not direct object creation, history replay, deliberately replacing or disabling hook wiring, or malicious hooks. The protected-artifact gate retains its own existing phase and bypass rules.
5. **Reconcile reversibly.** Verify every selected checkout's effective wiring before publishing registration success. Serialize adoption per common Git directory, validate ownership and current values before replacement, use complete staged assets and atomic replacements, and preserve the original delegate across repeats. On failure restore only still-owned changes, leave existing checks usable and surface the affected location and recovery. Retain enough private installation state to retry an interrupted upgrade. Do not write through unsafe links or overwrite unrelated edits. Keep the existing registry writer, canonical identity, provenance and failure behavior. Never sweep other projects on registration or update.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | Prepared worktree configuration overrides repository-local hook paths. | verified | 100% | yes | Linked checkouts would need different adoption. | Disposable Git 2.53.0 probe below |
| A2 | The message preparation hook still runs when verification is skipped. | verified | 100% | yes | Ordinary commits could miss the check. | Same probe |
| A3 | Registration and creation both converge on one writer. | verified | 100% | yes | A project path would miss adoption. | registry-cli.ts calls upsertProject on both routes |

On 2026-12-24 a disposable parent and two linked checkouts exercised Git 2.53.0 with a relative custom directory, a repository-local replacement and one explicit worktree override. Recording message preparation hooks fired on verification-skipping commits. The parent and newly created checkout used the shared directory, the overriding checkout its own. No live settings were changed. Existing Git behavior is also documented in git-config under core.hooksPath and githooks under prepare-commit-msg.

## Consequences

### Positive

Users receive local feedback before a problematic revision enters the branch. Attribution remains scoped to prepared worktrees.

### Negative

Registration now writes Git metadata and must surface incompatible configurations. Existing installations require adoption. Deliberate hook overrides remain outside the local guarantee.

### Follow-up Actions

- [ ] Ship a real consumer migration with the implementation PR. Keep adoption project-local.
