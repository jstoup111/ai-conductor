---
title: Runtime commit guard
parent: Runbooks
nav_order: 10
---

# Runtime commit guard

Correct a commit refused for staged runtime state, or a registration that could not activate commit
protection. For how the guard works, see
[settings and hooks](../reference/settings-and-hooks.md#runtime-commit-guard).

## A commit is refused

**Symptom:** `git commit` fails with `pre-commit: rejected staged runtime path(s):` and a list of
`.memory` or `.pipeline` paths. The same message appears under `--no-verify`.

**Diagnosis:** list what is staged under the reserved roots.

```bash
git diff --cached --no-renames --name-only -- .memory .pipeline
```

**Recovery:** unstage each listed path, then commit again. The working files are kept.

```bash
git restore --staged -- <path>
```

In a repository with no commits yet, use `git rm --cached -- <path>` instead.

If the path was not staged before you ran `git commit`, a project `pre-commit`, `prepare-commit-msg`, or
`commit-msg` hook staged it. Fix that hook.

If the message is `could not create candidate list` or `could not read staged paths`, the guard could not
inspect the commit. Check free space and permissions on the temporary directory, then run `git status` to
confirm the index is readable.

## Registration cannot activate the guard

**Symptom:** `ai-conductor register` or `ai-conductor create` exits 1 with
`failed to activate commit protection or write registry`.

**Diagnosis:** match the detail in the message.

| Message contains | Recovery |
| --- | --- |
| `runtime guard storage failure at <path>` | Restore write permission or free space at that path. |
| `unsafe symlink at <path>` | Replace the link with a real file or directory. |
| `unowned collision at <path>` | Move the named entry out of the guard's install directory. |
| `activation already in progress at <path>` | Wait for the other registration to finish. A lock older than five minutes is replaced on the next attempt. |
| `recursive hook destination` | `core.hooksPath` leads back to the guard, or the guard lost its record of the project hook directory. Set `core.hooksPath` to the project's own hook directory. |
| `could not be fully restored` | Inspect the hook settings as shown below before retrying. |
| `project was published, but activation lock recovery is needed` | The project is registered and guarded. Correct the cause; the next registration replaces the lock once it is five minutes old. |

Inspect the hook settings of a checkout and where each one is defined:

```bash
git -C <checkout> config --show-origin --show-scope --get-all core.hooksPath
```

**Recovery:** correct the cause, then rerun:

```bash
ai-conductor register <path>
```

After a failed `create`, use `register` on the new directory. `create` refuses a non-empty target.

## Verification

1. `ai-conductor register <path>` prints `Registered <name> (<abs>).` and exits 0.
2. In an ordinary checkout, `git config --get core.hooksPath` prints a path under
   `ai-conductor/runtime-commit-guard/`. In an engine-prepared worktree it prints that worktree's
   `.pipeline/git-hooks`.
