---
title: Self-hosting the harness
parent: Guides
nav_order: 8
---

# Self-hosting the harness

Run the harness on the ai-conductor repository itself, so the daemon builds harness features with the
harness. For an operator working on this repo.

This is the only page that presents the self-host flow. Everywhere else in these docs, the default
flow is canonical.

## What self-host mode changes

A self-host build is an ordinary build plus one bundle of extra guardrails, activated as a unit
behind a single decision:

| Guardrail | What it does |
| --- | --- |
| Skill relink preflight | Relinks harness skills before dispatch, so a newly added or renamed skill is available to the dispatched session |
| Sandbox build env | Runs the build step under a throwaway `CLAUDE_CONFIG_DIR` pointing at the build worktree's own `skills/` and `hooks/` |
| Live-boundary fingerprint | Fails the run if the live checkout or unrelated provider state changes mid-build |
| Version approval gate | Halts at finish unless the VERSION change is approved |
| Release artifact gate | Halts at finish when a required migration block or waiver is absent or invalid |
| Build auth | Uses a daemon-owned OAuth token rather than the operator's live credentials |

Activation is decided once per daemon, against the main repo root, by
`harness_self_host.activation`:

| Value | Behavior |
| --- | --- |
| `auto` (default) | Path detection — realpath-compare the build root against the directory containing `bin/install`. Positive-only: any uncertainty resolves to **not** self-host |
| `force_on` | Treat any repo as a self-build |
| `force_off` | Never self-host, even in the harness checkout |

Every gate toggle defaults to enabled, and an unknown key under `harness_self_host` is a hard config
error rather than a silently disabled guardrail. See
[configuration reference](../reference/configuration.md) for every key.

## Open-PR recovery

This repository explicitly enables `mergeable_autoresolve` and `ci_watch` in
`.ai-conductor/config.yml`, each with a 60-minute retry cooldown. The daemon repairs
conflicts on watched, eligible open PRs before attempting CI-failure repair. Both
paths use `npm --prefix src/conductor test` from their isolated worktree root
before publishing a repair. Existing attempt limits, draft/label exclusions, and
the CI-fix startup preflight still apply; enabling the settings does not bypass them.

Restart the daemon after landing this configuration to activate it. Consumer
defaults are unchanged: conflict auto-resolution remains opt-in, and CI watch
defaults to enabled. See the [configuration reference](../reference/configuration.md#mergeable_autoresolve).

## Prerequisites

| Requirement | Check |
| --- | --- |
| A clone of the harness, installed | `bin/install --check` exits 0 or 2 — the freshness gate accepts both |
| `ai-conductor` on PATH resolving to this checkout | `readlink -f "$(command -v ai-conductor)"` |
| `tmux` installed | `tmux -V` |
| `gh` authenticated | `gh auth status` |
| A daemon build token | `ai-conductor build-auth-status` prints `state=valid` |

`bin/install --check` exit codes: `0` clean, `1` drift, `2` everything else clean but the build-auth
check failed.

## Step 1 — Install and register

```bash
./bin/install
ai-conductor register .
```

`bin/install` symlinks the skill catalogs, builds the engine into `src/conductor/dist-versions/<id>/`
and flips the `dist` symlink, links `~/.local/bin/ai-conductor`, and writes the harness permission and
hook entries into `~/.claude/settings.json`.

Nothing under `src/conductor/dist` is committed, so a fresh clone has **no engine** until
`bin/install` or `npm run build` runs.

You should see `Registered ai-conductor (<abs path>).` from `register`.

## Step 2 — Provision build auth

The daemon builds under its own credentials, not yours. In the default `daemon-token` mode it reads a
token from `~/.ai-conductor/build-auth`.

```bash
claude setup-token
ai-conductor build-auth-status
```

Run the mint command in an interactive terminal — its output may not appear otherwise. Then:

```bash
chmod 600 ~/.ai-conductor/build-auth
```

`build-auth-status` prints one line, `build-auth-status: mode=<mode> state=<state> …`:

| State | Exit | Meaning |
| --- | --- | --- |
| `valid` | 0 | Token present and live |
| `api-key` | 0 | `build_auth.mode: api-key` — no daemon-owned token to check |
| `missing` / `unreadable` / `invalid` / `unverifiable` | 1 | Remediation guidance is printed |

A daemon-token build with a missing or unreadable token writes `.pipeline/HALT` before dispatch —
preserving any HALT already there — and does **not** consume the feature's retry budget. The
build-auth preflight, and the operator-credentials expiry preflight, run only when the preferred
build provider is `claude`; they are skipped entirely for `codex` and `pi`. See
[multiprovider](multiprovider.md).

Point `harness_self_host.build_auth.token_path` elsewhere if you keep the token somewhere other than
the default.

`build-auth-status` reports the same merged config (project `.ai-conductor/config.yml` deep-merged
over `~/.ai-conductor/config.yml`) that a real self-host dispatch resolves — including `build_auth` set
in your **user**-level config. `harness_self_host` is an ordinary deep-merge key, not one of the
project-only-injected keys (see [configuration reference](../reference/configuration.md)), so a
`build_auth.mode: api-key` left in `~/.ai-conductor/config.yml` from a previous project or experiment
silently applies to every project you self-host afterward, even one whose own config never sets
`build_auth`. If a build unexpectedly halts on a missing `ANTHROPIC_API_KEY`, check
`~/.ai-conductor/config.yml` for a stale override before assuming the token is broken.

## Step 3 — Start the daemon

```bash
ai-conductor daemon start
```

Everything in [running the daemon](running-the-daemon.md) applies unchanged: park before touching git
state, never bulk-delete worktrees, the branch is the source of truth, and a manual PR is not a
finish.

## The configured flow on this repo

This repo's `.ai-conductor/config.yml` makes two changes to the default step sequence and one to
provider routing. None of them is the default — see [steps reference](../reference/steps.md) and
[models reference](../reference/models.md) for that.

```yaml
llm_provider: [codex, claude]

steps:
  explore:
    llm_provider: claude
  prd:
    llm_provider: claude
  architecture_review:
    llm_provider: claude
  conflict_check:
    llm_provider: claude
  coherence_check:
    llm_provider: codex
  build_review:
    llm_provider: claude
  prd_audit:
    llm_provider: claude
  architecture_review_as_built:
    llm_provider: claude
  rebase:
    llm_provider: codex
  finish:
    llm_provider: claude
  manual_test:
    disable: true
  maintain-documentation:
    llm_provider: claude
    after: rebase
    skill: .agents/skills/maintain-documentation/SKILL.md
    enforcement: gating
    completion_artifact: .pipeline/maintain-documentation-pass
  release-disposition:
    llm_provider: codex
    model: gpt-5.6-terra
    after: maintain-documentation
    skill: .agents/skills/release-disposition/SKILL.md
    enforcement: gating
    completion_artifact: .pipeline/release-disposition-pass
```

**Execution runs on Codex; most design and audit judgement runs on Claude.** The run-level ladder
puts `codex` first, so `build` and the mechanical steps dispatch there with `claude` behind them.
The design, review, audit, documentation, and finish steps that remain pinned to
`llm_provider: claude` still fall back to `codex`, because a step-level selection is prepended to
the run-level list rather than replacing it. `coherence_check` and `release-disposition`
deliberately use Codex. `rebase` remains pinned to Claude because conflict resolution proved to
need it. See [multiprovider](multiprovider.md).

**`manual_test` is disabled.** The harness's own features are engine and CLI changes covered by the
vitest suite and the integrity script, so a dispatched manual-test session costs tokens without
adding signal. The step is marked `skipped`, which satisfies its downstream prerequisites exactly
like a tier skip. `manual_test` is the only gating step whose definition opts into config-disable;
structural steps can never be disabled, and disabling any other gating built-in is a hard config
error.

**`maintain-documentation` is inserted after `rebase`.** It is a custom step: any `steps.<name>` key
that is not a built-in step name is treated as an addition, spliced immediately after its `after`
target. It inherits `rebase`'s phase (SHIP) and takes `prerequisites: [rebase]`. Because `rebase` is
a loop gate, the custom step joins the gate-driven SHIP tail loop.

The resulting tail is:

```text
rebase → maintain-documentation → release-disposition → finish
```

With no config, that tail is `rebase → finish`.

The step is `gating`, so a failure HALTs an auto-mode run rather than being skipped. Its completion
is proven by `completion_artifact: .pipeline/maintain-documentation-pass`, checked fail-closed:

| Condition | Verdict |
| --- | --- |
| No attempt or session freshness floor available | Not done |
| Artifact missing | Not done — "must write it after a passing review" |
| Artifact is not a regular file | Not done |
| Artifact mtime older than the freshness floor | Not done — "is stale; must rewrite it during this attempt" |
| Fresh regular file | Done |

The skill writes the marker only after a PASS verdict, and removes it before starting work — so a
stale PASS from a previous attempt can never satisfy the gate. See
[evidence model](../explanation/evidence-model.md) for why completion is proven rather than asserted.

The skill lives at `.agents/skills/maintain-documentation/SKILL.md` and is symlinked from
`.claude/skills/maintain-documentation`. A repository-local test asserts the two are byte-identical
and that the configured tail is exactly
`rebase → maintain-documentation → release-disposition → finish`.

### Guarded formatting during BUILD

This repo also declares one [BUILD command](../reference/configuration.md#build-commands),
`format-before-build`, which runs before the static pre-check and does not change the step sequence:

```yaml
steps:
  format-before-build:
    at: before_build_pre_check
    command: cd src/conductor && npm run format --silent -- --build
    commit: true
```

It formats only files the current feature changed and commits any correction. If one of those files
does not parse, it writes nothing and succeeds; the pre-check then reports the syntax error.

The pre-check runs the format check (also with `--build`), `typecheck`, and `typecheck:test` as
separate entries. `test_suite.pre_check_report_all: true` returns every failure to the builder at
once. See [Formatter](../contributing/testing.md#formatter) for what `--build` selects.

## The live boundary

Before a self-host build runs, the engine fingerprints two surfaces with a per-file sha256 manifest
(symlinks hashed via `readlink`), and re-verifies them once the dispatch ends:

1. **The live checkout** — the harness checkout the daemon itself is running out of.
2. **Unrelated provider state** — the selected provider's live home: `$CLAUDE_CONFIG_DIR`
   (default `~/.claude`), `$CODEX_HOME` (default `~/.codex`), or `$PI_CODING_AGENT_DIR` (default
   `~/.pi/agent`).

A mismatch is fail-closed: the run halts, the engine writes `.pipeline/HALT` with kind `mechanical`,
and no further work is dispatched. A verification that itself fails is coerced to a mismatch (`Live
boundary could not be verified.`). There is no config key — this is unconditional for self-host
provider preparation.

All provider candidates in one dispatch — for example every `build_review` rubric reviewer in a lap —
share one snapshot. The live checkout is walked once, each distinct provider home is walked once,
the containment probe runs once, and verification runs once over every surface taken, after the
last candidate tears down.

The halt lands at the **next dispatch boundary**, not on the dispatch that was in flight. Teardown
runs after the step it guards has already produced its result, and the window it covers is the whole
step — so the change it catches is, by construction, something that happened while that step was
running. The step therefore keeps its own verdict (its real success or its real failure), and the
violation is enforced before anything else runs: the next retry attempt, the next step (including a
parallel-group fan-out), or the point where the loop would otherwise converge. Detection is
unaffected; a violated run still stops, and the completed step's work is preserved for the re-kick
instead of being discarded and redone.

Each surface carries its own exclusion list, filtered **during** the walk so an excluded subtree is
never descended into.

### Live-checkout exclusions

Five state paths the harness writes itself while a build runs, plus dependency trees whose exact
directory basename is `node_modules`:

| Excluded path | Why |
| --- | --- |
| `.git` | The shared git dir; commits and fetches from inside the sandboxed worktree rewrite objects, refs, logs, and the index here |
| `.daemon` | Daemon runtime state; `daemon.log` is appended continuously |
| `.worktrees` | The per-feature checkouts the build is supposed to mutate — they fall inside the surface only because the live checkout and the project root are the same directory |
| `.pipeline` | Per-run pipeline state written into the live checkout's own directory while a self-host build is in flight |
| `.claude/worktrees` | Throwaway checkouts agents isolate into. Scoped to this subtree deliberately: `.claude/settings.json` and `.claude/hooks/` are harness state the guard must keep protecting |
| `node_modules` (at any depth) | Installed dependencies and tool caches, including Vitest's `.vite/vitest/results.json`; lookalike names such as `node_modules-notes` remain fingerprinted |

None of these is harness source. The guard does not broadly honor `.gitignore`, so everything it
exists to protect stays fingerprinted. When the manifest changes, the engine asks Git to classify
every differing live-checkout path. A modification or deletion that Git reports for an
already-tracked file is treated as concurrent operator work and does not halt the build. Any
untracked path, unexpected Git status, or failed Git classification still halts the build.

**Operator consequence.** Because the guard cannot attribute a change, ordinary interactive work in
the live root checkout can halt a running build — the 2026-08-04 halt of
`mechanically-verify-llm-rebase-conflict-resolution` cost a passing `build_review` when a session
granted a Bash permission and wrote the checkout's untracked `.claude/settings.local.json`.
Read-only commands and edits to already-tracked files are safe; anything that creates, stages, or
rewrites an untracked path is not. The full safe/unsafe list and the recovery steps are the
live-checkout rule in `AGENT_INSTRUCTIONS.md`'s **Daemon Operations Safety** section; issue #1301
tracks the attribution machinery that would remove the false-halt class.

Git identifies tracked state, not the process that wrote the file. The accepted residual gap is
that a sandbox escape which modifies an already-tracked file is indistinguishable from an operator
edit and is therefore not detected by this guard. Untracked-file and provider-state detection
remain fail-closed.

### Provider-state exclusions

This surface is a leak detector, not self-bookkeeping. The sandboxed build gets a throwaway provider
home, so the live one should never change at all — every exclusion here trades away real detection
power. The list is explicit and provider-specific, selected by the provider the build resolved to:

| Provider | Excluded | Also excluded |
| --- | --- | --- |
| `claude` | `history.jsonl`, `.last-cleanup`, `plugins/known_marketplaces.json`, `shell-snapshots`, `backups`, `sessions`, `session-env`, `projects`, `tasks`, `.last-update-result.json`, `stats-cache.json`, `mcp-needs-auth-cache.json`, `cache`, `file-history`, `paste-cache`, `skills/synced/**/.last-complete-round` | the selected auth file, `.credentials.json` |
| `codex` | `history.jsonl`, `sessions`, `shell_snapshots`, `cache`, `plugins/cache`, `plugins/.remote-plugin-install-staging`, `mcp-oauth-locks`, `thread-writer-locks`, `.tmp`, `tmp`, `packages/standalone`, `models_cache.json`, `session_index.jsonl`, `plugins/synced/**/.last-complete-round`, and any root-level `*.sqlite`, `*.sqlite-shm`, `*.sqlite-wal`, `*.sqlite-journal` | the selected auth file, `auth.json` |
| `pi` | `sessions`, `models-store.json` | the selected auth file, `auth.json` |

Claude and Codex additionally exclude any directory whose basename is `.in_use`, at any depth — the
only basename-matched entry on this surface. Pi excludes no basename, so a nested `.in_use` under
the Pi home stays fingerprinted. Each `<prefix>/**/.last-complete-round` entry excludes only the
skill- or plugin-sync round marker at any depth under that prefix; the synced content beside it stays
fingerprinted.

Four entries carry extra caveats:

- **`file-history` (Claude).** The CLI snapshots every file it edits into
  `file-history/<session-uuid>/`, so *any* concurrent interactive session editing a file used to trip
  the guard. The sandboxed build writes its snapshots under its own throwaway `CLAUDE_CONFIG_DIR`, and
  the subtree holds edited-file content only — never config, hooks, or credentials — so excluding it
  costs no leak detection.
- **Codex `*.sqlite*` (a pattern, not a list).** The trailing digit in `state_5.sqlite` is Codex's
  schema generation. Enumerating the names meant every generation bump (`state_5` → `state_6`) or new
  store left an unexcluded file churning through its `-wal`/`-shm`, halting every self-host build
  until the list was patched. The `*` matches a **root-level basename only**: a nested lookalike such
  as `skills/state_9.sqlite-wal` still trips the guard, and the live-checkout surface declares no
  patterns at all, so a `*.sqlite-wal` in the harness checkout is still fingerprinted.
- **`.in_use` (a basename, at any depth).** The provider CLI writes one marker file per live process
  under `plugins/cache/<marketplace>/<plugin>/<version>/.in_use/<pid>`, so a concurrent session
  starting or ending a plugin trips the guard with "1 added, 0 removed, 0 changed" naming a pid that
  no longer exists — verified 2026-08-18 behind exactly such a halt. It is matched by basename
  because the path matcher is deliberately root-level only and these markers sit five levels deep.
  Deliberately narrow: Codex excludes all of `plugins/cache`, but on Claude every byte of installed
  plugin content stays fingerprinted, because a self-host process rewriting a plugin's skills or
  hooks in the operator home is exactly what this surface exists to catch. Of 348 files under a live
  `plugins/cache`, the markers were the only paths that changed in the preceding day.
- **Codex `thread-writer-locks` (churn that appears, not changes).** Codex writes one zero-byte lock
  per *open* thread and deletes it when the thread closes, so this subtree trips the guard by paths
  **appearing and vanishing** rather than by content changing — a halt reason of the form
  "4 added, 0 removed, 0 changed" with no file the operator ever touched. Because the locks only
  exist while a thread is open, the halt fired only when a concurrent session happened to hold one
  at a dispatch boundary, which made it intermittent and effectively unattributable. The lock's
  existence is its entire signal and its content is always empty, so excluding it costs no leak
  detection.

One Claude config file is **normalized, not excluded**. Claude refreshes a semantically empty
root-level `remote-settings.json` between zero bytes and `{}`, which halted two self-host builds on
2026-10-10 (#3096). The manifest gives every empty form one digest: zero bytes, whitespace only,
or a JSON object with no keys. Any other content is hashed byte for byte. A file with real
managed-settings content still trips the guard when it changes, as does creating or deleting the
file. The rule applies only to the Claude home root. A nested `remote-settings.json`, or one in a
Codex or Pi home, is hashed normally.

Every entry is usage, log, or cache telemetry that any concurrent provider process writes whether or
not a build is running. Config surfaces are deliberately **not** excluded: `settings.json` on Claude,
`config.toml` and `hooks.json` on Codex, plus `rules/`, `skills/`, and `CLAUDE.md`. A leak reaching
back into operator config is exactly what this surface exists to catch, and no diff distinguishes that
from an unrelated interactive session editing the same file. The accepted cost is that an interactive
session changing `settings.json` — or `config.toml`/`hooks.json` on Codex — during a build HALTs that
build even though the build did nothing wrong.

The practical consequence: editing or deleting an already-tracked harness file is safe while a
self-host build runs. **Do not create untracked files in the live harness checkout or edit your
provider config during the build.** Use the feature worktree for new files, or park the feature
first.

## Provider scratch homes

The throwaway provider home in the table above is not created directly in the OS temp directory.
It lives at `<worktree>/.daemon/scratch/<runId>/<attempt>-<provider>` and carries an owner lease
(`owner.json`: repository, feature slug, run id, attempt, owner pid, start time) written when the
home is provisioned. Ordinary teardown removes the lease and its directory when the attempt ends
normally.

An attempt killed abruptly — SIGKILL, OOM, or a daemon self-restart — skips that teardown and
leaves the leased directory behind. The daemon reclaims it instead of relying on the process that
died: at startup and on every idle dispatch boundary, it sweeps every feature worktree's
`.daemon/scratch/` tree and removes any home whose lease names a process that is no longer
running. A home whose owner is still alive, or whose lease is missing, malformed, or unreadable,
is left in place rather than guessed at. The sweep also runs a one-time pass over the OS temp
directory to reclaim pre-existing `self-host-*`/`harness-selfbuild-*` homes created before this
scratch layout existed. A sweep failure for one worktree never blocks dispatch for the rest.

Every reclaim, retention, and failed cleanup emits a `scratch_cleanup_reclaimed`,
`scratch_cleanup_retained`, or `scratch_cleanup_failed` event (visible in the daemon log and
`.pipeline/events.jsonl`) naming the path and the reason — see
[`.pipeline/events.jsonl`](../reference/artifacts.md#pipelineeventsjsonl).

### Provider transcripts

Before a provider home is removed, by ordinary teardown or by the dead-owner sweep, the engine
copies that provider's session transcripts into the worktree. This lets you read what a failed
self-build actually did.

- **What is copied.** Only regular files matching the provider's declared allowlist: Claude
  `projects/**/*.jsonl`, Codex and Pi `sessions/**/*.jsonl`. Symlinks are never followed.
- **Sanitizing.** Every string value passes through the safety redactor. Values under keys named
  `api_key`, `token`, `secret`, `password`, `credential`, or `authorization` become `"[REDACTED]"`.
  Secrets from the home's credential file and the daemon build token are masked. A line the
  sanitizer cannot process is omitted and counted.
- **Destination.** `<worktree>/.pipeline/transcripts/<step>/<runId>-a<attempt>[-<member>]-<provider>/`.
  `<step>` is the configured member name for a configured group member, or `unknown-step` for a
  lease written before steps were recorded.
- **Retention.** A capture is pruned only when its step completes with progress. A step that fails,
  stalls, halts, is interrupted, retries, needs a human, or completes without progress keeps its
  captures. So does a home recovered by the dead-owner sweep (`interrupted: true`), and so does any
  capture still pending when the daemon died. At most 20 captures and 1 GiB are kept per worktree.
  The oldest are evicted first, and the newest capture is never evicted.
- **Failure.** A failed capture never blocks home removal. It emits
  `provider_transcripts_harvest_failed` and the home is still retired.

Each transition emits `provider_transcripts_captured`, `_retained`, `_pruned`, `_evicted`, or
`_retention_failed` on `.pipeline/events.jsonl`. To read the kept captures, use
[`ai-conductor transcripts`](../reference/cli.md#ai-conductor-transcripts).

### Pi self-host credential

A `pi` self-host candidate gets a throwaway `PI_CODING_AGENT_DIR` holding one credential, not a copy
of the operator's Pi home:

1. The engine takes the provider segment of the candidate's `<provider>/<model>` id and runs
   `pi auth print-api-key --provider <provider>` against the operator's live environment, with the
   throwaway home as working directory and a 30-second timeout.
2. It writes the printed key as a one-entry `auth.json` (mode `0600`) in the throwaway home.
3. The harness skills are copied into the home's `skills/`, minus operator-only skills. Pi gets no
   `.agents/skills` link; Codex does.
4. The child environment drops every inherited provider home variable, `CLAUDE_CODE_OAUTH_TOKEN`,
   and `PI_CODING_AGENT_SESSION_DIR` before setting the isolated `PI_CODING_AGENT_DIR`.

A non-zero exit, a timeout, or empty output refuses the candidate as setup-unavailable: `pi` is never
spawned, the scratch lease is released, and the step moves to the next configured candidate. The
refusal names the Pi provider and asks you to configure an API key for it in your operator Pi home.
Providers registered only by Pi extensions or packages are out of scope and are refused the same
way.

## The engine republish loop

Under self-host, and only under self-host, the daemon keeps its engine current from its background
maintenance job, which runs whether or not features are in flight:

1. **Fast-forward the checkout.** The daemon fetches and fast-forwards the harness checkout to origin
   so the rebuild sees merge-driven drift rather than a stale local branch. Throttled by
   `engine_refresh_min_interval_seconds` (default 300) so the daemon does not fetch every poll; a
   throttled pass skips the rebuild too. Degraded outcomes with a determinable origin head (dirty
   tree, diverged branch, failed fetch) are routed into a deduped staleness warning; clean outcomes
   never warn.
2. **Rebuild the engine.** It runs `npm run build` inside `src/conductor` as a subprocess. That is a
   content-addressed publish: build into a staging dir, finalize it as an immutable
   `dist-versions/<id>/`, then atomically flip the `dist` symlink. It no-ops when the source key is
   unchanged, and no running process is disturbed because each executes from its own pinned
   `dist-versions/<id>` rather than the floating symlink. A failed build logs
   `[daemon] background engine rebuild failed (<reason>); a later pass will retry` and the current
   engine stays in use.
3. **Pin each dispatch.** Each claimed feature runs in a
   [child executor process](../reference/configuration.md#daemon-feature-executors) forked from the build `dist` names at
   claim time. A merged engine change reaches the next claim without a restart; features already in
   flight finish on the build they started with.
4. **Restart the stale supervisor.** With `auto_restart_on_stale_engine: true` (armed in this repo's
   config), the supervisor compares its own engine against `dist` and restarts at its next natural
   idle, logging `[daemon] stale supervisor at idle — captured: <id>, target: <id> — restarting
   before next task`. A restart never interrupts an in-flight build. A supervisor stale longer than
   [`supervisor_max_stale_hours`](../reference/configuration.md#supervisor_max_stale_hours)
   (default 24), or one whose child failed the executor protocol handshake, stops claiming and
   drains so the restart can happen.

The background rebuild and the restart need all four of: continuous mode, self-host active, the
config flag enabled, and the checker armed. A bare `ai-conductor daemon` drain (`--once` semantics)
never auto-restarts.

`npm run build` is the only supported entry point. Running `tsup` directly is refused:
`Refusing to run tsup directly: the engine build now uses a versioned dist-versions/<id> + dist
symlink layout that raw tsup output would clobber.`

Because the config is read at daemon startup, a change to `.ai-conductor/config.yml` needs a restart
to take effect:

```bash
ai-conductor daemon restart
```

## The self-host finish gates

Two gates run before the `finish` dispatch on a self-build. Both HALT rather than opening a PR.

**Version approval.** Compares `.pipeline/version-approval` against `VERSION`:

| Situation | Outcome |
| --- | --- |
| Marker present and equal to `VERSION` | Pass |
| Marker present and different | HALT — `VERSION-bump approval mismatch` |
| No marker, `version_freeze` equals `VERSION` | Pass; the marker is written as audit evidence |
| No marker, `version_freeze` set but different | HALT — a freeze never approves an actual bump |
| No marker, no freeze, change set signals a patch | Pass; a version signal record is written |
| No marker, no freeze, change set signals minor or major | HALT, naming the signalling files |
| No marker, no freeze, no signal | HALT — "The daemon does not invent a version." |

This repo declares a `version_freeze`, so ordinary features pass without a per-feature approval
round-trip while a real VERSION bump still stops for a human.

`version_freeze` accepts three shapes:

| Value | Meaning |
| --- | --- |
| `"0.99.20"` (a pinned string) | Frozen at exactly that version. Must be bumped by hand when `VERSION` moves. |
| `"latest"` | Tracks the repo's resolved base branch (the same discover-default-branch/fetch machinery the rebase gate uses — never hardcoded to `main`): the effective freeze is that branch's current `VERSION` file contents. |
| `"branch:<name>"` | Tracks an explicit branch instead of the auto-discovered default, e.g. `"branch:release"`. |

For `"latest"` and `"branch:<name>"`, resolution fetches the tracked branch and reads its `VERSION`
at gate-check time; any git/network failure (no origin, branch not found, fetch failure) fails
closed — the freeze resolves to no value, and the gate falls through to signal classification /
HALT exactly as if no freeze were declared. A freeze still never approves an actual bump: if the
worktree's own `VERSION` differs from the tracked value, the gate HALTs as usual.

**Release artifact.** Evaluates the migration-block requirement and any waiver. It HALTs on the first
failure. The BUILD `test_suite` gate owns `test/test_harness_integrity.sh` together with the conductor
test suite before SHIP.

The migration requirement fires when the change set touches a breaking surface, or when the change
set cannot be determined at all (fail-closed). Waivers live in `.docs/release-waivers/` and must be
fresh in the same diff. See [releases](../contributing/releases.md) for the canonical surface names,
the waiver format, and when a waiver is the wrong answer.

Both gates write `.pipeline/HALT` with a distinct first line and a shared resume procedure. To
resume, address that reason in the feature worktree and commit the fix, then clear both
`.pipeline/HALT` and `.pipeline/HALT.class`. The daemon re-dispatches the feature, re-runs the
gates, and opens or updates its PR. Merge the PR yourself after its checks pass; re-installing the
harness and running `/verify` are not generic resume prerequisites.

## Troubleshooting

**`Required safety protection unavailable: self-host-isolation`.** `sandbox_build_env` is disabled,
or the build worktree is missing its `skills/` or `hooks/` directory. The sandbox fails closed rather
than launching a dangling-link environment; a self-build cannot run without it.

**`<surface> changed during self-host execution — N added, N removed, N changed: …`.** The
live-boundary guard tripped on a path outside its exclusion lists. **The halt reason names the paths**
— read it first rather than re-deriving the diff by hand. Each path is tagged `added`, `removed`, or
`changed`; the list is capped at eight entries followed by `and N more`, and the counts are always
exact. Typical causes are a generated untracked file in the live checkout, a `git` operation outside
`.git`, or an editor save to a provider config file such as `~/.claude/settings.json` from another
session. An ordinary edit or deletion of an already-tracked live-checkout file is classified by Git
and does not produce this halt. If the named path is provider telemetry that no build would write,
it belongs in the exclusion list above. The step that was running when it tripped is recorded with
its own real verdict, so a re-kick resumes after it rather than repeating it; fix or re-baseline
whatever changed, then unpark.

**`daemon start` refuses with an install-drift message.** Run `bin/install --update` and retry. A
stale install leaves newly added skills unregistered, and daemon-dispatched skills then fail
silently.

**The daemon is running a different engine than the one you just built.** `ai-conductor daemon status`
prints `version:<engine-version-id>` per repo, plus `EXECUTOR ENGINE CURRENT`, `SUPERVISOR ENGINE`,
and per-feature `EXECUTOR [<slug>]` lines marked `(older than current)` when stale. In child mode, the
next claimed feature runs the new build without a restart; an in-flight feature keeps its pin. A
restart picks up the new version for the supervisor; see
[daemon recovery](../runbooks/daemon-recovery.md#stale-engine).

**A gate halted and you want to change what runs.** Do not disable a guardrail to get past it. The
gates are described in [gates](../explanation/gates.md); the validation suite every harness change
must pass is in [validation](../contributing/validation.md).

### Queued dispatch admission

A self-host dispatch waits behind any pending root refresh before provider preparation begins.
This queue has no provider startup deadline: waiting does not spend the preparation recovery
allowance. After admission, candidate resolution, isolated-home setup, and provider startup retain
the configured preparation timeout. The dispatch reserves the root until it settles, and candidate
windows remain protected through cleanup, including cleanup after a timeout.

The daemon log and the existing event ledger record `self_host_dispatch_admission` as `queued`,
`admitted`, or `cancelled`. Parking a feature while it waits prevents launch when its turn arrives.
