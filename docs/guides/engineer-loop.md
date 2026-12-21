---
title: The composer loop
parent: Guides
nav_order: 4
---

# The composer loop

Turn one raw idea into a merged-ready spec PR in the right repo. This guide walks the composer loop
(`ai-conductor compose`) end to end, for an operator who has an idea and wants a spec the
daemon can build.

The composer loop never builds and never merges. It opens a spec PR; you merge it; the daemon
picks it up from the default branch afterwards.

## Prerequisites

| Requirement | Check |
| --- | --- |
| `ai-conductor` on PATH | `ai-conductor --help` |
| `claude` on PATH (for a Claude launch) | `claude --version` |
| `codex` on PATH or `CODEX_EXECUTABLE` (for a Codex launch) | `codex --version` |
| At least one registered project | `ai-conductor compose projects` prints a non-empty JSON array |
| `gh` authenticated, for intake and PR steps | `gh auth status` |

Register a repo with `ai-conductor register <path>`, or scaffold a new one with
`ai-conductor create <name>`. See [cli reference](../reference/cli.md) for both.

## How the loop is driven

There are two surfaces and you use both:

- **The front door.** Bare `ai-conductor compose` starts the selected interactive host with stdio
  inherited: Claude runs `/composer`; Codex runs `$composer`. The human stays in the loop.
- **The primitives.** `projects`, `claim`, `worktree`, `land`, `handoff`, and the recovery verbs are
  deterministic CLI commands. The skill calls them from in-chat reasoning; you can also call them by
  hand.

Every primitive prints a single JSON line on success, so each step's output feeds the next.

For Medium and Large work, authoring runs `coherence_check` immediately after `plan`, then
`compose plan-review`. Land verifies `.docs/plan-review/<plan-stem>.md` in the authoring worktree and
commits `.docs/coherence/<plan-stem>.md` with the spec artifacts; the plan-review record itself is
never committed. `plan-review` prints plain text, not JSON.
Small work skips both gates and both artifacts, allowing the daemon to begin at BUILD after the spec
PR merges.

## Start a session

```bash
ai-conductor compose
```

You should see the selected interactive host start on its composer prompt: Claude uses `/composer`
and Codex uses `$composer`. Before the session launches, the CLI polls GitHub issues into the durable inbox and prints `Intake: N issue(s) queued.`
when N is above zero. That pre-poll is skipped when a background brain loop is already running
(it owns polling) and skipped when you supply an idea on the command line.

Variants:

```bash
ai-conductor compose --idea "<your idea>"
ai-conductor compose <free text idea>
ai-conductor compose --provider codex
ai-conductor compose --provider codex --idea "<your idea>"
```

Both drive the first session with that idea and skip the intake pre-poll. The idea is one-shot: it
applies only to the first session, and later iterations fall back to intake or chat.

`--provider` selects the interactive host for the session and overrides the configured provider.
It can be used with or without `--idea`.

When the session exits, the launcher asks `Process another idea in a fresh session? [Y/n]` on a TTY.
Answering yes starts a clean session — one idea per session, by design. On a non-TTY stdin the
launcher never loops.

**If you are already inside a supported host session**, `ai-conductor compose` refuses to nest a
second one. It prints guidance and exits 0: run `/composer` in Claude Code or `$composer` in Codex.

For Claude launches, the permission mode comes from `CONDUCT_ENGINEER_PERMISSION_MODE` and defaults
to `default`. The value `plan` is rejected and coerced back to `default`, because a read-only session
cannot run the git and `gh` primitives. Codex ignores this setting. See
[environment reference](../reference/environment.md).

## Step 1 — Capture the idea

Ask the inbox first:

```bash
ai-conductor compose claim
```

Outcomes:

| Output | Meaning | Next |
| --- | --- | --- |
| `{"kind":"claim","text":"…","sourceRef":"owner/repo#N", …}` | An intake idea was claimed | Carry `sourceRef` through steps 3–5 |
| `{"empty":true}` | Nothing pending | Use the launch argument or the operator's chat idea |
| `{"allBlocked":true,"entries":[…]}` | Everything queued is blocked by an open dependency | Resolve or reprioritise the blockers |

`claim` exits 0 in all three cases. It holds the inbox lease for the whole walk, so a concurrent
`claim` waits (up to 5 minutes) instead of racing. It first returns inbox envelopes left claimed by
an interrupted claim — ledger entry still pending — to the inbox with their original priority, and
reports `released <n> stranded intake claim(s)` on stderr. It then reaps `claimed` entries stranded
longer than the `stale_claim_window_hours` window, returns them to pending, and can re-serve a
reaped entry in the same call. The default window is 24 hours; set `stale_claim_window_hours` in
[project configuration](../reference/configuration.md#stale_claim_window_hours) to change it. It then
acks the selected queue entry, advances the intake ledger to `claimed`, and persists a claim record
so a later `worktree --source-ref` can recover the issue's Desired-outcome bullets without you
re-typing them.

Before serving an open GitHub issue, `claim` re-reads its current assignees and checks them against
the machine owner. An issue that is no longer assigned to that owner is not claimed; it stays in the
inbox, `claim` moves on to the next candidate, and stderr reports
`Skipped <owner/repo#N>: not assigned to machine owner <login>`. Reassign the issue to the owner and
the next `claim` serves it. When the owner cannot be resolved or the assignee read fails, `claim`
skips the issue rather than guessing, reporting `assignment unknown (machine owner unresolved)` or
`assignment unknown (assignees read failed)`.

`claim` exits 1 and claims nothing when the lease wait times out (`Intake claim in progress`), the
intake ledger is corrupt, or stranded-claim recovery cannot read or release an envelope. Fix the
reported fault, then run `claim` again.

Ideas that came from a launch argument or from chat have **no** `sourceRef` — omit `--source-ref`
for those.

For what a good intake issue contains, see [filing intake issues](intake.md).

## Step 2 — Route to a target repo

```bash
ai-conductor compose projects
```

Prints the registry as JSON. Pick the best-fit project, state the rationale, and confirm the target
with the operator before going further. An upfront instruction naming the target already confirms it. If nothing fits, scaffold a new project with
`ai-conductor create` and continue with it.

## Step 3 — Create the per-idea worktree

```bash
ai-conductor compose worktree \
  --project <name> \
  --idea "<idea>" \
  --source-ref <owner/repo#N>
```

You should see `{"kind":"worktree","slug":"…","branch":"spec/<slug>","worktreePath":"…","reconcile":"…"}`.

- `worktreePath` is `<target>/.worktrees/engineer-<slug>`, checked out on a fresh `spec/<slug>`
  branch. It is your working directory for every remaining step of this idea.
- `reconcile` reports how a leftover from a prior failed run was handled: `created`, `reused`, or
  `attached`. A dirty leftover is refused — recreate it.
- Failure exits 1 and makes **zero** changes to the target's primary tree. Do not fall back to the
  primary checkout; fix the error and retry.

`--source-ref` is optional and normally comes from an intake-claimed idea. With `--source-ref` and no
`--body`, the command reads the referenced GitHub issue through the configured tracker, so an issue
edited after it was claimed stages its current outcomes. If the issue cannot be read, it falls back to
the claim record written at claim time and prints a line saying the outcomes came from that stored
record. A resolved empty or bulletless body still creates an outcomes file with the source reference
and zero bullets. An unreadable, missing, or unparseable source leaves no outcomes file, prints a
diagnostic that names `--body`, and still creates the worktree. `--body` always takes precedence.

`compose worktree --help` lists `--source-ref` and `--body`; the root `ai-conductor --help` omits them.

## Step 4 — Run DECIDE inside the worktree

With `worktreePath` as the working directory, run the real DECIDE skills in canonical order. The
engineer owns the whole DECIDE phase; the daemon only builds. Every artifact is written inside the
worktree, never the primary checkout.

To approve routine steps once, tell composer “Prepare the spec PR in this repo and ask me only
when you need a decision.” Composer carries that approval through each completed artifact and
the PR handoff. It pauses for choices such as stacked versus single-PR delivery, then resumes
after your answer. You can narrow or withdraw approval at any point.

As each step starts, mark it so a herdr or tmux pane shows `<slug> · <step>`
([pane labels](../reference/cli.md#composer-pane-labels)):

```bash
ai-conductor compose phase --worktree <worktreePath> --phase <step>
```

1. `/explore` — discovery and the confirmed track.
2. Complexity assessment — write the tier to `.docs/complexity/<plan-stem>.md`. The stem must match
   the plan filename or the daemon cannot resolve it.
3. `/prd` — product track only.
4. `/architecture-diagram` — skipped at tier S.
5. `/architecture-review` — skipped at tier S. Every ADR must be APPROVED before landing. Each ADR
   added or changed by the spec must also declare at least one citable decision: use a numbered item
   in its `## Decision` section (preferred), an ATX numbered heading (`### 4. Termination`), a bold
   `D<number>` heading, or an ATX `D<number>` heading. Each added ADR also needs a valid
   [assumptions ledger](#adr-assumptions-ledger).
6. `/stories` — must end `Status: Accepted`.
7. `/conflict-check` — skipped at tier S.
8. `/plan`.
9. `/coherence-check` — tiers M and L only.
10. Plan review — tiers M and L only. A fresh read-only reviewer judges the final plan against the
    worktree source:

    ```bash
    ai-conductor compose plan-review --project <name> --worktree <worktreePath>
    ```

    You should see `plan review clean`. Otherwise read the `blocking` findings in
    `.docs/plan-review/<plan-stem>.md`, amend the plan, and run the command once more. Review stops
    after round 2: accept each finding that still stands, and acknowledge any plan edit made after
    round 2, before landing:

    ```bash
    ai-conductor compose plan-review --project <name> --worktree <worktreePath> \
      --accept <finding-id> --reason "<why it is safe to proceed>"
    ai-conductor compose plan-review --project <name> --worktree <worktreePath> \
      --acknowledge --reason "<what changed after review>"
    ```

    Never edit the review file by hand; its integrity line rejects the change at land.

    If review refuses with `plan review prompt is too large`, shrink the named largest section, or
    rerun with the printed `--max-prompt-chars <n>` value.

After you accept each step, composer saves it before starting the next one with
`compose checkpoint --step <step> --accept`. See
[save, switch, hand off, or resume a run](#save-switch-hand-off-or-resume-a-run).

Do not hand-write stub or DRAFT artifacts. See [steps reference](../reference/steps.md) for the
per-step tier-skip and enforcement table, and [SDLC phases](../explanation/sdlc-phases.md) for why
the order is fixed.

### Hotfix route: skip the spec for a minor fix

Before running DECIDE, the composer reads the code the idea touches. When the idea is a few minor
edits inside an existing feature, it proposes a hotfix instead of a spec and waits for your
approval. Every condition must hold:

- The work is tiny: one logical change of at most two production files and about 15 changed
  production lines, provable with one or two focused tests.
- It stays inside the existing architecture and every APPROVED ADR, and needs no new ADR.
- It changes no API, schema, data format, CLI, hook, or settings contract.
- It refines behavior an existing accepted story already intends.

On approval the composer writes a failing test, makes the fix, and amends the owning accepted story
in the worktree. It then runs the target repo's checks, commits, and opens a PR with `gh pr create`.
For an intake idea it also runs `ai-conductor compose resolve <ref> --pr-url <url>`. It skips
Steps 5 and 6 entirely: no plan is landed, so the daemon never dispatches the work. You review and
merge the PR yourself. If the fix grows past these limits, the composer stops and returns to full
DECIDE.

## Step 5 — Land the spec

```bash
ai-conductor compose land \
  --project <name> \
  --idea "<idea>" \
  --worktree <worktreePath> \
  --source-ref <owner/repo#N>
```

`land` commits the already-authored `.docs/` artifacts in place on the worktree's `spec/<slug>`
branch. It authors nothing. Its commit body summarizes the available plan summary, track and tier,
story headings, and task count; `handoff` uses that body to prefill the spec PR description. You
should see `{"slug":"…","branch":"spec/<slug>","repoPath":"…"}` — pass `branch` and the same
`--worktree` to step 6.

Before committing, `land` refuses on any of:

- a missing required artifact for the recorded tier,
- any artifact carrying `Status: DRAFT`,
- an ADR under `.docs/decisions/` whose first declared status is not `APPROVED` or `SUPERSEDED`, or that declares no status at all,
- an added or changed approved ADR with no citable decision in its `## Decision` section,
- an invalid assumptions ledger (`adr-assumption-ledger`) in an added ADR, or in a changed ADR that
  has an `## Assumptions` section,
- a file added or renamed into `.docs/decisions/` whose filename matches no known record shape
  (`decision-record-shape`); the refusal lists the accepted shapes,
- an empty or stub artifact,
- at tiers M and L, a plan review (`plan-review`) that is missing, unparseable, integrity-mismatched,
  or stale against the plan, stories, in-scope ADR decisions, or coherence artifact, or that has a
  `blocking` finding without an accepted disposition,
- uncommitted changes to tracked files at any path, including tracked artifacts under `.docs/`,
- untracked files outside `.docs/`,
- an unresolved identity (no `spec_owner` configured and no `gh` login).

### ADR assumptions ledger

Copy the `## Assumptions` section from `templates/adr.md.template`. Keep exactly one of:

- the ledger table, with this exact header row:

  ```markdown
  | # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
  |---|---|---|---|---|---|---|
  | A1 | Upstream API is idempotent | inferred | 70% | yes | Duplicate writes | APPROVED by operator 2026-10-10 |
  ```

- the single line `No load-bearing assumptions.`

| Column | Constraint |
| --- | --- |
| `#` | `A<number>`, unique within the ADR |
| Assumption, Impact if wrong | Non-empty |
| Basis | `verified`, `inferred`, or `unverified` |
| Confidence | Integer percentage, `0%`–`100%` |
| Load-bearing | `yes` or `no` |
| Approval | `APPROVED by operator YYYY-MM-DD` (a real date) when Load-bearing is `yes` and Basis is not `verified` |

`No load-bearing assumptions.` alongside a `yes` row fails, and fenced code blocks are ignored. ADRs
already on the default branch are exempt unless a change gives them an `## Assumptions` section. The
same check runs as the `architecture_review` gate during a conducted run.

`--worktree` is required. `land` never falls back to the primary checkout. On failure the worktree
is kept for inspection and its path is printed.

With a GitHub `--source-ref`, `land` also proposes dependencies — declared but unlinked edges and
open issues or in-flight branches that overlap the plan's paths — and refuses until each has an
operator-confirmed decision:

1. Read the `engineer land: dependency proposal <owner/repo#N> (…)` lines.
2. Ask the operator about each one. Never auto-answer.
3. Re-run `land` with `--depends-on <owner/repo#N>` for each accepted edge and
   `--decline-dependency <owner/repo#N>` for each declined one. Both flags repeat.

If the check itself is unavailable, retry, or — with operator agreement — pass
`--skip-dependency-check "<reason>"`. Accepted edges are linked after the commit. See
[land dependency gate](../reference/cli.md#land-dependency-gate) for every refusal and output line.

With `--source-ref`, `land` also comments "Routed to `<repo>`" on the originating issue and advances
the ledger to `routed`. That write-back is advisory: a `gh` failure never fails a successful land.

`land` commits in the worktree and returns. The push and `gh pr create` happen in `handoff`; if you
stop after `land`, nothing has been pushed and no PR exists.

## Step 6 — Hand off: push, PR, daemon nudge

```bash
ai-conductor compose handoff \
  --project <name> \
  --branch <branch> \
  --worktree <worktreePath> \
  --source-ref <owner/repo#N>
```

`handoff` runs `git push -u origin <branch>` and `gh pr create --label spec` from inside the
per-idea worktree, so the PR opens for `spec/<slug>` with the `spec` label. When checkpoints already
opened the run's draft spec PR, `handoff` marks that PR ready for review instead of opening another. On success you should
see one of:

| Output | Meaning |
| --- | --- |
| `{"kind":"pr-opened","url":"…"}` | The spec PR exists |
| `{"kind":"local-commit","branch":"…","repoPath":"…","reason":"no remote configured"}` | No remote; work persists on the branch |

Then it removes the per-idea worktree (the branch and commit persist), and fires
`ensureRunning(<target>)` so the target repo's daemon is alive to pick the spec up after you merge.
That last call is fire-and-forget but never silent: on a host without tmux you get
`⚠ Spec authored, but the build daemon was not started for "<name>": …` on stderr while the command
still exits 0.

With `--source-ref`, `handoff` comments the PR URL on the originating issue, adds a non-closing
`Refs <ref>` to the PR body, applies the `engineer:handled` label, and advances the ledger to `done`.
The originating issue's assignees remain unchanged from claim through handoff verification and
cleanup; `engineer:handled` marks completion without changing ownership.

On failure `handoff` exits 1, **keeps** the worktree, prints its path, and records branch evidence in
the ledger so you can recover with `composer resolve`.

## Step 7 — Deliver, then end the session

Report the PR URL and stop. In a Claude Code session, `/quit` and relaunch for the next idea — a
fresh session per idea is the point. Durable state (registry, ledger, claim records) is file-backed,
so nothing is lost across sessions.

The spec is not built until **you merge the PR**. The daemon reads specs from the committed default
branch only; an unmerged `spec/<slug>` branch is invisible to it. See
[running the daemon](running-the-daemon.md).

## Save, switch, hand off, or resume a run

A Composer run outlives its session. Its progress lives in the run record
`.docs/composer-runs/<slug>.json` on `spec/<slug>`; the draft spec PR only displays it.

**Save.** Each accepted DECIDE step is checkpointed:

```bash
ai-conductor compose checkpoint --worktree <worktreePath> --step <step> --accept --notes-file <notes.json>
```

`notes.json` holds `decisions` and `openQuestions` string arrays. With a GitHub remote, the first
checkpoint opens one draft spec PR titled `DECIDE: <slug>` (with `Refs <owner/repo#N>` for an intake
idea), and every later checkpoint refreshes its run block. Without a remote, checkpoints stay local
and no PR opens. A failed or refused push keeps the local commit, says this attempt saved nothing
remotely, and prints the retry command; a push rejected because someone saved newer progress tells
you to reconcile with `compose resume spec/<slug>`. If the push succeeds but draft lookup, creation,
or later recording fails, the result names the pushed branch, failed operation, cause, and any
confirmed draft URL; retry the checkpoint rather than repeating the authored work. A draft-refresh
failure is a warning: the saved branch and existing draft URL remain usable and the next checkpoint
retries the refresh.

**Session boundary.** When a session exits before delivery, the launcher saves unfinished `.docs/`
work as an unaccepted draft and prints the current step and active provider. Answer at the prompt:

```text
Choose continue, switch <claude|codex|…>, or handoff:
```

- `continue` relaunches the same provider at the first unaccepted step.
- `switch codex` relaunches on Codex and records the switch.
- `handoff` leaves the PR in draft and prints `Resume with compose resume spec/<slug>.` It is
  refused for a local-only run and until a locally saved checkpoint is published.

**Resume.** Anyone with write access can resume a run on any machine, by PR, branch, or intake issue:

```bash
ai-conductor compose resume 123 --provider codex
ai-conductor compose resume spec/<slug>
ai-conductor compose resume <owner/repo#N>
```

The session starts at the first unaccepted step. Accepted steps are not repeated; drafts are
presented as unaccepted and still need your acceptance. If this machine holds unsaved work for the
run, answer `keep-local` or `discard-local`; discard first saves it to a `composer-backup/` branch.
If another operator owns the run, you are asked whether to take it over; declining keeps your saves
local. Exact behavior: [`compose resume`](../reference/cli.md#compose-subcommands) and the
[run boundary](../reference/cli.md#composer-run-boundary).

`land` refuses a run with an unaccepted draft or a step needing reconfirmation (`unaccepted-draft`),
and removes the run record before the spec reaches the base branch.

## Recovering a stranded entry

When `handoff`'s ledger write-back fails but the PR was opened, the entry is stuck at `claimed`.
Stamp it by hand:

```bash
ai-conductor compose resolve <owner/repo#N> --pr-url <url> --branch <branch>
```

`--pr-url` must match `^https?://` — an invalid URL exits 1. A missing entry prints `{"found":false}`
and exits 0. `--branch` is optional; omitting it preserves any branch already recorded.

To put an issue back in the pool instead:

```bash
ai-conductor compose unclaim <owner/repo#N>
```

`unclaim` returns a `claimed` entry to pending, preserving its original capture time so the next
`claim` can select it. An absent or non-claimed entry is reported without changing state or failing.
A `claimed` entry that already has a recorded PR is delivered in fact — `unclaim` refuses it and
tells you to use `resolve` or `forget` instead. Use `forget` only when the issue should be removed
from the ledger and made eligible for a later `poll`:

```bash
ai-conductor compose forget <owner/repo#N>
```

To recover every stale claim at once, run:

```bash
ai-conductor compose requeue --stale [--older-than <dur>]
```

Without `--older-than`, the sweep uses `stale_claim_window_hours` (24 hours by default); the optional
duration overrides that window for this run — an unparseable duration exits 1 without touching the
ledger. It requeues stranded `claimed` entries that have no recorded PR, removes entries only when
their source issue is confirmed closed, and reports liveness-read errors without removing the entry.
Claimed entries that already have a PR are reserved for `resolve`/`forget` and are never touched.

## Maintenance commands

| Command | Effect |
| --- | --- |
| `ai-conductor compose poll` | One synchronous sweep of the GitHub issues adapter into the durable inbox. No routing, no background process. The ledger dedups, so a double-poll enqueues nothing new. |
| `ai-conductor compose unclaim <sourceRef>` | Returns one claimed entry to pending so it can be claimed again. Use it for a known stranded claim. |
| `ai-conductor compose requeue --stale [--older-than <dur>]` | Bulk-recovers stale claimed entries. The default age is `stale_claim_window_hours` (24 hours); `--older-than` overrides it once. |
| `ai-conductor compose dep-audit --project <name>` | Read-only dependency drift report: unlinked, stale, cyclic, contradictory, and indeterminate edges. Writes nothing; `intake-loop` runs the same sweep hourly. |
| `ai-conductor compose migrate-issue-deps` | One-time prose-to-structured-link dependency migration. Dry-run by default; prints the proposal and `Dry run — no links written. Re-run with --confirm to apply.` |
| `ai-conductor compose migrate-issue-deps --confirm` | Applies the migration and prints `N link(s) created, M already present.` |

## Troubleshooting

**A subcommand printed the whole guide and exited 0.** For `worktree`, `land`, `handoff`, `forget`,
and `resolve`, a missing required flag or positional prints the full guide text and exits **0**, not
a usage error. Check the exit code is not enough — confirm you got the JSON line you expected before
moving to the next step.

**`composer <sub>: unknown flag '<flag>'`, exit 1.** Each subcommand rejects any flag outside its own
allow-list. `--help` and `-h` are checked before the subcommand's own logic, so
`ai-conductor compose land --help` always prints help and exits 0 with zero side effects.

**`engineer: could not launch <provider> executable <executable>`.** The selected host executable is
unavailable. Install it or set the named override environment variable (for example,
`CODEX_EXECUTABLE`), or run the named in-session command (`/composer` or `$composer`). The command
prints the guide and exits 1.

**`Cannot land spec: identity unresolved.`** Set `spec_owner` in `~/.ai-conductor/config.yml` or run
`gh auth login`. See [configuration reference](../reference/configuration.md).

For every flag, exit code, and JSON shape, see [cli reference](../reference/cli.md).
