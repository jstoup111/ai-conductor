---
title: Daemon recovery
parent: Runbooks
nav_order: 1
---

# Daemon recovery

Recover a daemon that will not start, will not stop, holds a stale lock, spins on the same
failure, or runs a stale engine — for one repo or across the fleet. For operators; read
[the hard safety rule](#hard-safety-rule-read-this-before-deleting-anything) before you delete
anything.

> **Not sure this is the right runbook?** Run `/daemon-triage` — it gathers the evidence
> read-only, classifies the failure, and routes to the one runbook that owns it.

## Symptom

| What you see | Section |
| --- | --- |
| `ai-conductor: missing …` or `dist symlink is broken` | [Daemon will not start](#daemon-will-not-start) |
| `Harness install is stale — …` | [Daemon will not start](#daemon-will-not-start) |
| `tmux is not installed or not found on PATH.` | [Daemon will not start](#daemon-will-not-start) |
| `another daemon is already running (pid N) …`, exit 3 | [Lock contention](#lock-contention) |
| `daemon status` shows `○ stale` | [Lock contention](#lock-contention) |
| `daemon status` shows `⚠ session-up/process-dead` | [Orphaned process or session](#orphaned-process-or-session) |
| `daemon status` shows `killed by …`, `exited …`, or `exit cause unknown` | [Orphaned process or session](#orphaned-process-or-session) |
| `daemon status` shows `⏳ restart-pending` | [A restart is queued](#a-restart-is-queued) |
| `daemon status` shows `⏸ paused (process dead)` | [A paused daemon that looks dead](#a-paused-daemon-that-looks-dead) |
| `died: oom-kill`, `died: heap-exhaustion`, `died: unexplained`, or `died: unconfirmed` in the daemon log, or a dispatch error naming an `out-of-memory killer` | [Memory exhaustion and OOM kills](#memory-exhaustion-and-oom-kills) |
| The same feature fails identically on every start | [Spin loops](#spin-loops) |
| `corrupt ledger ledger=… quarantine=…` or a ledger lease timeout | [Corrupt intake ledger or stuck ledger lease](#corrupt-intake-ledger-or-stuck-ledger-lease) |
| `[daemon] stale supervisor at idle — …`, `executor <slug> protocol mismatch`, or `(older than current)` in `daemon status` | [Stale engine](#stale-engine) |
| Boot fails with `executor <slug> (pid <n>) survived successor takeover` | [Stale engine](#stale-engine) |
| Several repos are wrong at once | [Fleet-wide recovery](#fleet-wide-recovery) |

## Diagnosis

Start here regardless of symptom.

```bash
ai-conductor daemon status
ai-conductor daemon logs --lines 100
```

`daemon status` sweeps the project registry and prints, per repo: state badge, name, path, pid,
start time, `version:<engine-version-id>`, pause metadata, the last log line with its mtime, and
`session:up|down`. A dead pane or stale pid also names its witnessed exit signal or code when available;
the daemon's newest own memory sample adds its RSS and timestamp. It exits 0 for the sweep itself — stale and missing entries are *reported*,
not treated as command failures. It exits 1 only when the registry itself cannot be read. An
empty registry prints `No projects registered.` followed by a hint to register one.

Read the state badge first — the Symptom table above routes each failing badge to its recovery
section. All nine badges and what each one means are in
[cli reference](../reference/cli.md#daemon-status).

The daemon's own narrative is `.daemon/daemon.log`. `ai-conductor daemon logs` also accepts
`--repo <path>`, `--all` (iterate the registry, with `==> <path> <==` headers), `--follow`/`-f`
(single repo only; combined with `--all` it prints a downgrade notice and shows a static
snapshot), and `--lines <n>`/`-n <n>` (default: the whole current file).

## Recovery

### Hard safety rule: read this before deleting anything

**Never bulk-delete worktrees or branches.** Do not `rm -rf` over a globbed or computed set
(`for d in .worktrees/*`), and never loop-delete branches. Scope every destructive delete to an
explicit, enumerated list of named paths. Print the list. Confirm it. Then delete.

```bash
# Enumerate and print FIRST — do not pipe this into rm.
git worktree list --porcelain | grep '^worktree '
```

**Shell trap:** `mapfile` and `readarray` are bash builtins with no zsh equivalent. Under zsh the
command fails, the target array stays empty, and the script continues with exit status 0:

```bash
zsh -c 'mapfile -t arr < <(printf "a\nb\n"); echo "count=${#arr[@]}"'
# zsh:1: command not found: mapfile
# count=0
```

Any logic that reads an empty array as "no filter selected" then proceeds unfiltered. A guard
built that way once came back empty and deleted all 74 worktrees instead of the intended 4. Never
guard a delete with an array you have not proven is populated.

### Daemon will not start

Work down in this order — each is a distinct refusal with its own fix.

1. **The engine bundle is missing or broken.** `bin/ai-conductor` refuses before Node ever runs:
   `ai-conductor: missing <path>/dist/index.js` with `run 'npm run build' in src/conductor/`, or
   `ai-conductor: dist symlink is broken (<path>)` with `run 'npm run build' to rebuild, or
   republish the engine, to fix it`. Both exit 1.
   ```bash
   cd src/conductor && npm run build
   ```
   **Confirm:** `ai-conductor --help` prints the command list.

2. **The harness install is stale.** `daemon start` runs an install-freshness check *before*
   launching anything — a stale install never starts a daemon. It prints `Harness install is
   stale — one or more skills are missing or out of date in ~/.claude/skills or
   ~/.agents/skills. …` On a TTY it offers `Run \`bin/install --update\` now? [y/N]`; declining
   throws `Declined the harness install refresh — not starting on a stale install.`
   Non-interactively it throws immediately.
   ```bash
   ./bin/install --update
   ```
   **Confirm:** `./bin/install --check` exits 0 (clean) or 2 (unrelated installer readiness);
   both are accepted by the freshness gate.

3. **tmux is missing.** `daemon start`, `stop`, `restart`, `connect`, and `debug` all host the
   daemon in tmux and fail with `tmux is not installed or not found on PATH. Please install
   tmux to use daemon hosting.` (exit 1). Install tmux. A bare `ai-conductor daemon` run needs no
   tmux, but you lose session hosting, attach, and in-place restart.

4. **Another daemon already owns the repo.** See the next section.

### Lock contention

One daemon per repo, arbitrated by an `O_EXCL`-created pidfile at `.daemon/daemon.pid`. The
record is JSON: `pid`, `uuid`, `startedAt`, and usually `engineDir`.

- On startup the daemon tries to acquire. If a **live** owner holds it, it polls for up to 10
  seconds at 250 ms intervals, then logs `another daemon is already running (pid <n>) engineDir
  <dir> for <path>; exiting` and **exits 3**.
- If the recorded pid is **dead**, the lock is reclaimed automatically (unlink and re-create via
  `O_EXCL`) — a stale pidfile self-heals and needs no operator action. Liveness is conservative:
  a permission error on the probe counts as alive and is never reclaimed.
- Records carrying `transient: true` are handoff records briefly held by a CLI process, not by a
  running daemon. Do not read one as "a daemon is running".

**Recovery when a stale or contended lock will not clear:**

```bash
ai-conductor daemon restart
```

**What it changes:** clears a stale or absent lock through the same acquire/reclaim primitives
(a live owner is left untouched — that is the process the respawn is about to replace),
reconciles an orphaned process, relinks harness skills, then respawns the tmux session.
**Blast radius:** the running daemon process is replaced. In-flight work in that session is
interrupted unless the daemon is idle — which is why `restart` refuses to interrupt a busy
daemon; see [A restart is queued](#a-restart-is-queued).

**Confirm:** `ai-conductor daemon status` shows `● running` with a new pid, and the restart
outcome message is printed (degraded restarts — where the session had to be killed and
recreated, losing scrollback — are always reported explicitly).

**Blast radius of deleting the pidfile by hand:** do not. Removing `.daemon/daemon.pid` while a
daemon is live lets a second daemon win the `O_EXCL` race and run concurrently against the same
repo — two builders, one worktree tree. The dead-pid reclaim path already handles every case
where deletion would be safe.

### Orphaned process or session

`⚠ session-up/process-dead` means the tmux session exists but the recorded daemon process is
gone. Its status row names the matching witnessed exit signal or code when available; `exit cause
unknown` means no matching witness was readable. The mirror case — process alive, session gone — is
what `restart` calls an orphan.

```bash
ai-conductor daemon restart
```

**What it changes:** when it detects a pidfile whose process is alive but whose tmux session is
absent, it sends SIGTERM, waits 100 ms, sends SIGKILL if the process is still alive, then
reclaims the lock. It prints `orphaned daemon process (pid <n>) terminated; lock reclaimed.`

**Confirm:** `ai-conductor daemon status` no longer shows `⚠` or `○ stale` for this repo.

### A restart is queued

`restart` never blocks. When the daemon is busy it writes `.daemon/RESTART-PENDING` and returns
at once with `restart queued: daemon is busy on <slug>; it will restart automatically once
idle.` The marker carries `requestedAt`, and optionally `requestedBy` and `blockingSlug`.

- Consume-once: the marker is removed and its intent acted on exactly once, at the next daemon
  boot. A crash before firing leaves it on disk to be consumed by the next boot. It can never
  fire twice or dangle.
- Re-requesting a restart refreshes the payload rather than queueing a second one.
- **A paused daemon counts as idle.** `restart` short-circuits the busy probe when
  `.daemon/PAUSED` exists and respawns immediately. Pause does not defer a restart.

To restart now rather than waiting on the blocking feature, park that feature and stop the
daemon first — see
[emergency stop a running feature](emergency-stop-a-running-feature.md).

**Confirm:** `ai-conductor daemon status` drops the `⏳ restart-pending` badge and reports
`● running` with a new pid.

### A paused daemon that looks dead

`.daemon/PAUSED` is authoritative by existence; its JSON body (`pausedAt`, `pausedBy`) is
informational only. The check is **fail-closed** — any read error other than "file not found" is
treated as paused, so an unreadable marker keeps the daemon stood down.

```bash
ai-conductor daemon resume
```

**What it changes:** removes `.daemon/PAUSED`. Prints `daemon resumed`, or `not paused` if there
was no marker. **Confirm:** `ai-conductor daemon status` no longer shows `⏸`.

### Corrupt intake ledger or stuck ledger lease

A corrupt engineer intake ledger deliberately stops intake: the failing command reports `corrupt
ledger ledger=… quarantine=…`, and the intake loop refuses to proceed. A stuck `ledger.json.lease`
blocks every ledger operation, including read-only `list` and `get`. Do not delete either the
ledger or the lease directory before diagnosing — recovery is in
[corrupt intake ledger or stuck ledger lease](corrupt-intake-ledger.md).

### Memory exhaustion and OOM kills

**Symptom:** the daemon log shows a line such as
`executor-child <slug> (pid <n>) died: oom-kill by kernel; last rss <MB> MB at <time>; reported rss <MB> MB`,
or `daemon (pid <n>) died: …` at the start of a new daemon run. A dispatch fails with a reason
such as `kernel out-of-memory killer killed executor; last observed resident memory <bytes>`.

**Diagnosis:** each line is one `process_death_attributed` event in `.daemon/events.jsonl`. Read
its `cause`:

| `cause` | Meaning |
| --- | --- |
| `oom-kill` | A journal record confirms the kill. `killer` is `kernel` (matched by pid) or, for the daemon only, `systemd-oomd` (matched by control group). |
| `heap-exhaustion` | Exit code 134 or `SIGABRT`: the process exhausted its V8 heap. The journal is not read. |
| `unexplained` | An unrequested `SIGKILL`, and the readable journal holds no matching out-of-memory record. |
| `unconfirmed` | The journal could not be read. `reason` is `journal reader is missing`, `journal reader exited with exit code <n>`, `journal reader exceeded five seconds`, or `journal reader exceeded its output buffer`. |

An executor-child death is recorded when the child exits by a `SIGKILL` the supervisor did not
send, or by a heap abort. The previous daemon's death is recorded at the next continuous start,
before dispatch, when its newest own sample in the last 4 MiB of `.daemon/events.jsonl` is not a
`shutdown` sample. Stops, signals, bounded-run completion, and self-restarts write that `shutdown`
sample, so they record no death.

To see growth before the death, read the `daemon_memory_sample` events for the pid. A continuous
daemon samples itself and every running executor-child every 15 seconds and records a reading on
first sight, on a change of 10 percent or more, or five minutes after the last record:

```bash
grep '"daemon_memory_sample"' .daemon/events.jsonl | grep '"pid":<pid>' | tail -20
```

`source` is `daemon` or `executor-child`; `boundary` is `interval`, `started`, `completed`, or
`shutdown`; `controlGroup` is the cgroup path `systemd-oomd` acts on.

**Recovery:**

- Daemon `heap-exhaustion`: raise [`daemon_heap_limit_mb`](../reference/configuration.md#daemon_heap_limit_mb), then run `ai-conductor daemon restart`.
- `oom-kill`: the host or its cgroup ran out of memory. Free memory or raise the cgroup limit, then let the daemon re-dispatch the failed feature.
- `unconfirmed`: make `journalctl` readable by the daemon's user so later deaths can be confirmed.
- Steady growth in one feature's executor-child samples is a defect: file the samples with `/intake`.

**Confirm:** after the re-dispatch, the daemon log shows no new `died:` line for the feature.

### Spin loops

The characteristic shape: the daemon starts, picks the same feature, fails the same way, and the
failure never becomes durable.

#### `git worktree add` exits 128 on every attempt

Cause: `.worktrees/<slug>` was deleted without `git worktree prune`, so git still counts it as
registered. Every recreate attempt fails with `fatal: '.worktrees/<slug>' is a missing but
already registered worktree`.

Worse, the failure happens *before* a worktree exists, so no `.pipeline/HALT` is written. Nothing
durable records it: an errored feature is excluded only for the lifetime of the current daemon
run, and comes straight back on the next start or on the next base-branch re-kick sweep.

Fix, in order — park, prune, recreate, unpark — in
[worktree and evidence recovery](worktree-and-evidence-recovery.md). Do not unpark before the
repair is verified.

#### A feature halts, is cleared, and halts again immediately

Read the halt body before clearing it. Clearing a halt without fixing the cause just puts the
feature back in the rotation to fail again. Diagnosis is in
[stalled or stuck feature](stalled-or-stuck-feature.md).

#### The project's `bin/setup` fails in every worktree

The daemon first performs bounded setup triage. It may quarantine dirty residue on
`wip/setup-quarantine-<slug>`, retry from a clean `HEAD`, and, only if setup still fails there,
run one provider repair session. Do not start a second repair by editing the quarantined worktree
while that attempt is in progress.

If triage recovers, inspect `.pipeline/QUARANTINE` and its named branch before removing the notice;
the feature can continue while the preserved residue remains available for review. If triage parks,
read the `setup_repair` event in `.pipeline/events.jsonl` and the halt body. A rejection that names
a quarantine branch preserved the rejected repair and restored the feature to its original `HEAD`;
review or transplant the branch deliberately. A provider failure with no quarantine branch left the
original worktree unchanged. In either case, fix the underlying `bin/setup` problem on the intended
branch, then follow the applicable halt-resume procedure. Every new worktree re-runs `bin/setup`.

Setup triage treats Docker services as shared across worktrees. It starts missing containers with
`docker compose up -d --no-recreate`; it does not stop, restart, recreate, or tear down containers
that are already running.

#### A feature that already shipped keeps being re-dispatched

That is not a daemon fault. It is a missing shipped record — see
[shipped record reconciliation](shipped-record-reconciliation.md).

**Emergency brake for any spin:** park the offending slug. It is honored before every dispatch
*and* first in the re-kick sweep, so it stops the loop without stopping the daemon.

```bash
ai-conductor daemon park <slug>
```

### Stale engine

When the daemon builds the harness itself, its background maintenance job fast-forwards the engine
source and rebuilds, busy or idle. Because each new claim runs in a
[child executor](../reference/configuration.md#daemon-feature-executors) on the build `dist` names at claim time, so only the supervisor and already-running features can be
stale. A stale supervisor restarts at its next natural idle, logging
`[daemon] stale supervisor at idle — captured: <id>, target: <id> — restarting before next task`.
If it stays stale longer than
[`supervisor_max_stale_hours`](../reference/configuration.md#supervisor_max_stale_hours) while busy,
or a child fails the executor protocol handshake (`executor <slug> protocol mismatch: <reason>`), it
stops claiming and drains so it can restart. A mismatched feature is relaunched on the supervisor's
own build. Rebuild failures log `[daemon] background engine rebuild failed (<reason>); a later pass
will retry` and are never fatal.

When self-heal is off (or the repo is not self-hosting), the daemon runs an advisory staleness probe
only — it warns, never rebuilds, never restarts.

Each launched process pins the resolved `dist-versions/<id>/index.js` rather than the floating
`dist` symlink, so a republish mid-run cannot change the engine under a running process. That is
also why `daemon status` prints `version:<engine-version-id>` and per-feature `EXECUTOR [<slug>]`
lines: different versions across repos, the supervisor, and in-flight features are expected and
visible.

**Diagnose:**

```bash
ai-conductor daemon status
readlink src/conductor/dist
ls .daemon/executors/
```

A feature marked `(older than current)` is running the build it was claimed on; it does not need
recovery. A `SUPERVISOR ENGINE` marked `(older than current)` restarts at the next idle.

**Recovery:** to update the supervisor now instead of at the next idle, rebuild, then restart.

```bash
cd src/conductor && npm run build
ai-conductor daemon restart
```

If boot fails with `executor <slug> (pid <n>) survived successor takeover`, a predecessor's child is
still running. Confirm `<n>` is that executor (`ps -o args= -p <n>` names
`dist-versions/<id>/index.js executor-child`), stop it, and start the daemon again.

If config loading fails with `Unknown top-level key: "executor_isolation"`, the removed rollback key
is still set. Delete that line from `.ai-conductor/config.yml` and start the daemon again; per-dispatch
pinning has no rollback mode.

**Confirm:** `ai-conductor daemon status` prints the expected `version:` id for the repo, no
`SUPERVISOR ENGINE` line is marked `(older than current)`, and the log stops repeating the staleness
line. Self-hosting specifics are in [self-hosting](../guides/self-hosting.md#the-engine-republish-loop).

### Fleet-wide recovery

`pause`, `resume`, and `restart` accept a fleet selector: `--all`, or one or more bare repo
names. With a selector the verb iterates the project registry instead of acting on the current
directory. Each repo gets its own error handling, so one failure never aborts the sweep.

```bash
ai-conductor daemon pause --all
ai-conductor daemon restart --all
ai-conductor daemon resume --all
```

Per-repo `restart` outcomes: paused → respawn, idle → respawn, busy → queued (marker written),
stopped with no session → `daemon started (was stopped)`, error → reported and the sweep
continues.

**Blast radius:** `--all` touches every registered project, including ones you are not thinking
about. Enumerate first:

```bash
ai-conductor daemon status
```

**Confirm:** re-run `ai-conductor daemon status` and check every row individually. A sweep that
reports errors for some repos still exits after attempting all of them.

## Verification

1. **The repo has exactly one live daemon:**
   ```bash
   ai-conductor daemon status
   ```
   Expect one `● running` row for this repo, with a plausible `pid` and `since`.
2. **The lock matches the process.** The `pid` in `.daemon/daemon.pid` is the pid `daemon status`
   reports, and that process exists:
   ```bash
   ps -p <pid>
   ```
3. **No queued restart is dangling:**
   ```bash
   ls .daemon/RESTART-PENDING 2>/dev/null || echo "none queued"
   ```
4. **The daemon is making progress, not looping.** The log shows dispatch lines (the first claim
   precedes the startup dashboard), and no single slug repeats the same failure:
   ```bash
   ai-conductor daemon logs --lines 60
   ```
5. **The worktree registry is consistent** — no `prunable` entries:
   ```bash
   git worktree list --porcelain
   ```
6. **Nothing was deleted that you did not name.** Confirm the branches you expect still exist:
   ```bash
   git for-each-ref --format='%(refname:short)' refs/heads/feat
   ```

Flag semantics for every daemon subcommand live in [the CLI reference](../reference/cli.md);
day-to-day start/stop/park procedure is in
[running the daemon](../guides/running-the-daemon.md).
