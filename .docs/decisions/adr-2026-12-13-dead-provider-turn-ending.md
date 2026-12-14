# ADR: End a provider attempt that is both silent and idle

**Date:** 2026-12-13
**Status:** APPROVED
**Deciders:** operator (approach approved 2026-12-13 for jstoup111/ai-conductor#1455)

<!-- Amends adr-2026-07-30-provider-preparation-lifecycle-supervision (decisions 4 and 5 are
     clarified and decision 9 is added). Works within
     adr-2026-07-10-intra-step-build-progress-events: the build watcher and its active-stall bound
     are unchanged. -->

## Context

A spawned provider attempt is never ended by the engine. On 2026-08-10 one step waited 8 hours
6 minutes on a provider child that held one established TCP connection, produced no output and
used about 3 seconds of CPU. No HALT was written and no event announced it. At concurrency 1 the
feature held the only slot and two ready features were not dispatched. One `kill -TERM` on the
child recovered the run within about one second.

`adr-2026-07-30-provider-preparation-lifecycle-supervision` bounds the time before spawn and, in
decision 4, removes all authority from output silence, because a provider may be silent while it
reasons and a stale heartbeat once caused a false kill. It accepts as a consequence that a wedged
process after spawn is not ended automatically. The build step can end an attempt whose provider
is active without movement, but a quiet provider never arms that bound.

Silence alone cannot tell a reasoning provider from a dead one. The CPU time of the provider
process and its descendants adds direct evidence about local work: a provider running a tool, a
test suite or a compiler accrues CPU time while it prints nothing. A provider that is waiting on
its remote endpoint is silent and idle in both the healthy and the hung case, so for that case the
configured duration is the only discriminator. The operator approved ending an attempt on the
conjunction, opt-in and off by default.

All three built-in adapters create the provider as a direct child process of the engine and hold
the child handle. The daemon's tmux session hosts the daemon, not the provider.

## Options Considered

### Option A: silence and idle CPU together, opt-in, at the shared supervision boundary
- **Pros:** Covers every supervised provider step with one rule. A provider doing local work is
  never ended. Nothing changes for a project that does not configure it.
- **Cons:** Needs CPU sampling of a process tree on Linux and macOS. A provider waiting on a slow
  remote response looks the same as a hung one until the duration passes.

### Option B: wall-clock ceiling per attempt
- **Pros:** Smallest change; uses no silence signal.
- **Cons:** Ends long working turns when set low and waits hours when set high.

### Option C: warning only
- **Pros:** No amendment to the lifecycle ADR.
- **Cons:** An unattended queue still stops until a person ends the child.

## Decision

Option A. Each numbered item is a citable decision.

1. **One dead-turn monitor at the shared supervision boundary.** The step runner's provider
   lifecycle supervision boundary creates one monitor for each spawned provider invocation, for
   every step and auxiliary dispatch that runs under that boundary, including `build`. Provider
   dispatch outside that boundary is not covered, as it is not covered by preparation supervision.
   The monitor exists only after spawn and is stopped when the invocation settles for any reason.
2. **Opt-in configuration, absent means unchanged.** A top-level `provider_dead_turn` block holds
   `warn_after_minutes`, `end_after_minutes`, `max_cpu_percent` (default 1) and `poll_seconds`
   (default 60). When the block is absent, or sets neither threshold, no monitor is constructed
   and no process is sampled. `warn_after_minutes` alone warns and never ends an attempt. When
   only `end_after_minutes` is set, the warning threshold is half of it. Invalid values, a warning
   threshold that is not below the end threshold, and a poll interval longer than the warning
   threshold are configuration errors reported with the key name.
3. **Idle is a conjunction.** The idle clock starts at spawn. It restarts whenever provider output
   is observed, and whenever the CPU time of the child process tree has grown, since the previous
   sample, by at least `max_cpu_percent` of the wall time between the two samples. A sample lower
   than the previous one also restarts it, because a descendant exited. Silence without idle CPU,
   and idle CPU without silence, never warn and never end an attempt.
4. **CPU evidence comes from the engine's own child, and unknown counts as activity.** The adapter
   reports the process id of the child it spawned. The sampler sums the CPU time of that process
   and its live descendants, found by parent process id. No process is located by name, command
   line or pane. When no process id was reported, the host is unsupported, or a sample fails, the
   monitor restarts the idle clock and emits one `unavailable` event for the invocation.
5. **A warning always precedes an end.** When idle time reaches the warning threshold the engine
   emits one `warn` event for that idle episode. An attempt is ended only in an episode that has
   already emitted its warning. A restart of the idle clock ends the episode.
6. **The end goes through the invocation's own cancellation signal.** When idle time reaches
   `end_after_minutes` the engine emits one `end_attempt` event and aborts a cancellation signal
   that the supervision boundary composed with the caller's signal. The adapter terminates its
   child, as it does for any cancellation. The engine sends no signal to a process itself.
7. **The ended attempt fails with the reason `provider-timeout`.** The supervised result is a
   failure whose first output line begins `provider-timeout:` and names the idle minutes and the
   CPU seconds observed, and which carries a typed marker for the same facts. No further provider
   candidate runs inside the ended attempt.
8. **The failed attempt takes the ordinary path.** It is handled as a provider process that died:
   the step's retry budget decides whether another attempt runs, and exhaustion is handled as for
   any failed step. It writes no HALT of its own, adds no HALT class, consumes no lifecycle
   recovery replacement and is not a preparation timeout.
9. **The bound is per attempt.** The idle clock and the warning episode belong to one invocation
   and are not persisted. A retry, a fallback candidate and a daemon restart each start a new
   clock, so one attempt can wait at most the end threshold plus one poll interval while idle.
10. **Host suspend is not idleness.** When a poll tick arrives more than three poll intervals
    after the previous one, the monitor restarts the idle clock and takes a fresh CPU baseline.
11. **One event on the existing spine.** A `provider_dead_turn` member joins the `ConductorEvent`
    union with the action `warn`, `end_attempt` or `unavailable`, the step, the provider, the
    attempt identity, the idle minutes, the CPU seconds observed in the episode and the time of
    the last output. It is persisted and rendered in the daemon log. No sidecar file, ledger or
    status field is added.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | The Claude, Codex and Pi adapters each create the provider with `execa` as a direct child of the engine process and hold its handle (`subprocessFactory = execa` in `claude-provider.ts`, `codex-provider.ts`, `pi-provider.ts`); no adapter hosts the provider in tmux | verified | 95% | yes | The process id would not identify the provider and decision 4 would need a provider capability | — |
| A2 | Steps and auxiliary dispatches of a provider-aware run enter `dispatchProviderWithLifecycleSupervision` in `step-runners.ts` (seven call sites), which already stamps `onActivity` and the spawn permit; the direct `provider.invoke` paths are the fallbacks taken when no provider runtime set is configured | verified | 90% | yes | Some steps would run without the monitor and decision 1 would need more call sites | — |
| A3 | Each adapter terminates its child when `abortSignal` aborts: Claude and Codex pass it to `execa` as `cancelSignal`, Pi calls `kill()` from an abort listener | verified | 95% | yes | Decision 6 would not end the child and the engine would have to signal it directly | — |
| A4 | A failed step attempt is retried up to the step's resolved `max_retries` (`stepMaxRetries` in `conductor.ts`) | verified | 90% | yes | Decision 8 would need its own bound | — |
| A5 | Under self-host containment (`bwrap --unshare-pid` in `live-containment.ts`) the contained processes stay visible from the host as descendants of the `bwrap` process, with their CPU time (checked on this host on 2026-12-13: `bwrap` → `bwrap` → `sh` → `sh`, the last showing accrued CPU time) | verified | 90% | yes | A contained provider would always look idle and could be ended while working | — |
| A6 | BSD `ps` on macOS reports accumulated CPU time per process in a parseable `minutes:seconds.hundredths` form | inferred | 75% | no | The sampler reports unknown on macOS, the monitor emits `unavailable`, and nothing is ended there until the parser is corrected | — |
| A7 | A headless provider CLI that is only waiting uses less than 1% of one CPU (the incident child used about 3 seconds in 8 hours) | inferred | 75% | no | The default `max_cpu_percent` would be too low for some provider and the monitor would not fire until the project raises it | — |

## Consequences

### Positive
- A provider attempt that is silent and idle for the configured time is ended and retried without
  a person, so the queue keeps moving.
- A silent stall is announced on the event spine and in the daemon log before anything is ended.
- A provider running local work is never ended by this rule, however long it prints nothing.
- A project that does not configure the block sees no change and pays no sampling cost.

### Negative
- A provider waiting on a remote response longer than `end_after_minutes` is ended even if the
  response would have arrived. The threshold is the project's judgement of the longest wait.
- Work done by a process that left the child's process tree (a daemonised descendant, or a
  container run by a separate daemon) is not counted, so a turn waiting on such work can be ended.
- While sampling is enabled the engine reads the process table once per poll interval for each
  running provider.
- `adr-2026-07-30-provider-preparation-lifecycle-supervision` no longer says that nothing ends a
  spawned provider from inactivity; it says that silence alone does not.

### Follow-up Actions
- [ ] Amend `adr-2026-07-30-provider-preparation-lifecycle-supervision` (this spec).
- [ ] A dashboard or `daemon status` field for an idle provider turn is not part of this decision.
