# Halt record

Status: resolved
Resolution cause: operator
Resolved at: 2026-12-27T16:53:12.915Z
Slug: reject-commits-that-stage-memory-or-pipeline-paths
Class: needs-human
Halting step: unknown
Phase: unknown
Branch: feat/daemon-reject-commits-that-stage-memory-or-pipeline-paths
Head SHA: 36f5bd11f31e699e94b2c087dd998da7e58ab68e
Halted at: 2026-12-27T16:50:57.955Z

Push status: this record may be ahead of the remote; push is not guaranteed.

## HALT

```text
rebase completed — parked for human review
completed BUILD evidence is unavailable after rebase: 1/16 tasks pending/not completed: rem-as-built-rem-reversible-asset-refresh — rem-as-built-rem-reversible-asset-refresh "src/conductor/src/engine/worktree-prepare.ts: route prepared commit-hook refresh and ordinary wrapper replacement through one operation that rejects symlinks at the target file and at directory components below the owning checkout or common Git directory, stages complete content, atomically renames it and records prior bytes, mode or absence before each replacement; extend rollbackRuntimeGuardActivation to restore still-owned assets and configuration in reverse order, preserve concurrent edits and report unresolved asset paths; await all started wrapper writes before rollback; in src/conductor/test/integration/registration-hooks.test.ts cover a prepared refresh failing after its first hook replacement, registry publication failure after refresh, repeat ordinary adoption failure, a concurrent hook edit, and symlinked prepared hook file and directory targets, asserting original bytes and modes are restored, the concurrent edit survives, link targets are untouched and the registry is unchanged"; recover .pipeline task evidence before resuming

Resume procedure:
  1. Review the completed rebase and restore any missing feature content.
  2. Confirm the working tree is clean.
  3. rm .pipeline/HALT
  4. Re-queue the feature for the daemon.
```
