# ADR: Command-backed custom steps at BUILD completion

**Date:** 2026-12-19
**Status:** APPROVED
**Deciders:** Operator and Composer architecture review

## Context
Projects need trusted local automation immediately before static validation. The existing completion gate already owns both routes. Ordinary custom skills run after another step, too late to repair its validation inputs. Automatic preservation of settled BUILD edits could accidentally capture a failed command's output.

## Options Considered
### Option A — Separate checkout
Isolation simplifies rejection but adds checkout and dependency cleanup. The operator rejected this risk.
### Option B — Existing worktree with a durable interlock
This preserves dependencies and leaves rejected work inspectable. It costs explicit recovery on interruption. The operator chose this option and restricted changes to current feature work.

## Decision
1. **One command variant.** A named project steps entry with at set to before_build_pre_check and a nonblank command is owned by BUILD. Allow only those fields plus positive integer timeout_seconds (default 300) and boolean commit (default false). Require configured pre_check. Reject mixed skill, model, after, parallel, gating or other fields and sibling ordering references to these entries. Exclude this variant from ordinary registry, model and standalone step processing. Existing declarations retain their meaning.
2. **Single execution point.** At the common BUILD pre-check method after existing floors, including exhaustion, run entries in declaration order as bounded project commands in the active worktree root. Use existing suite command execution and process cleanup without suite evidence or provider dispatch. No second checkout. Commands are trusted repository programs, must be idempotent and must neither modify Git state nor leave background writers. This is a commit guard, not a sandbox. Require an unchanged clean revision before starting. Cache only successful validation at the final HEAD in the current process and active child. Re-evaluate failure and changed revisions.
3. **Whole-result scope per command.** Freeze branch, HEAD, active child, parent and eligible paths before execution. Use the verifier's selection base rules, refusing indeterminate scope. Only regular tracked files changed from merge base or active child parent to starting HEAD qualify. Require unstaged regular content edits only, preserving modes. Inspect all visible paths including untracked and staged with lossless names. Reject protected and run-state paths, deletes, type changes, unrelated edits, changed identity and unreadable evidence. Default denies any edit. A permitted change commits exactly those literal paths through normal hooks with expected HEAD, validated content and stacked restack fencing. No empty commits. Verify index and tree clean and resulting parent, paths and bytes before continuing.
4. **Durable write exclusion.** Atomically claim a worktree-specific guard before each spawn and persist it through command execution, commit and verification. Only the active owner may finalize. Missing proof of exclusive ownership, stale or unreadable state, interruption, unsafe output or uncertain cleanup stops BUILD for human recovery. Preserve edits. Check the guard before dispatch, completion, exhaustion and automatic staging, including settled-work preservation after restart even if configuration changes. Release normally only on proven safe completion or clean command failure. To recover, the operator stops residual writers, inspects and resolves edits and uses existing interactive halt clear with rationale. Require a clean tree, no active owner and matching identity before clearing a retained guard. No elapsed-time unlock or automatic rollback.
5. **Failure and evidence.** Stop at first failure. Clean command failures use the existing pre-check miss prefix, bounded diagnostics and retry or exhausted halt handling. Unsafe results take the manual stop from D4. Never issue validation on failure. Emit a typed command result through ConductorEvent with name, child when applicable, outcome, bounded reason for failures and SHA when committed. Report interrupted ownership during recovery. Only the existing static check validates final HEAD. Aggregate verification remains independent.

## Assumptions
No load-bearing assumptions.

## Consequences
### Positive
Automatic corrections are reviewable and cannot silently bypass validation.
### Negative
Interrupted work can require manual cleanup even when the command wrote nothing.
### Follow-up Actions
- Implement the configuration, guarded execution, recovery and operator guidance together. Project adoption and independent diagnostics follow separately.
