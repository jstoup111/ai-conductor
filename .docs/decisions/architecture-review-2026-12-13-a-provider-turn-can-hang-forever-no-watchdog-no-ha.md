# Architecture Review: End a provider attempt that is both silent and idle (#1455)

**Date:** 2026-12-13
**Inputs reviewed:** explore output and track marker for jstoup111/ai-conductor#1455 (technical
track, Tier M, lightweight review); the architecture diagram
`.docs/architecture/a-provider-turn-can-hang-forever-no-watchdog-no-ha.md`.
**Verdict:** APPROVED

## Feasibility

| Check | Finding |
|---|---|
| Stack compatibility | Engine TypeScript only. No new dependency, service or infrastructure. CPU time is read from `/proc` on Linux and from `ps` on macOS. |
| Prerequisites | None. No open spec PR changes either lifecycle ADR (checked 2026-12-13: #3781, #3779, #3775, #3495, #3216). |
| Integration surface | Configuration parsing; the `onSpawn` notification of the three built-in adapters; `dispatchProviderWithLifecycleSupervision` in the step runner; the event union, event sinks and daemon log renderer. |
| Data implications | No persisted format changes. One additive event type. One additive, optional configuration block. |
| Performance risk | With the block absent, none. When enabled, one process-table read per poll interval for each running provider. |
| Worktree isolation | No shared resource. The monitor is in-process state owned by one invocation. |

Verified from source:

- The Claude, Codex and Pi adapters spawn the provider with `execa` and call `onSpawn` right after
  the child exists. `onSpawn` carries no argument today, so it must carry the process id.
- `dispatchProviderWithLifecycleSupervision` already wraps every supervised dispatch with
  `onActivity` and the spawn permit. It is the one place that sees both output activity and spawn.
- All three adapters end their child when `abortSignal` aborts, and the candidate executor runs no
  further candidate after an abort.
- A failed step attempt is retried up to the step's resolved `max_retries`.
- Under `bwrap --unshare-pid` the contained processes remain visible from the host as descendants
  of the `bwrap` process with their CPU time (checked on this host).
- Non-build steps already emit `step_in_flight` and the build step emits `build_no_progress`, so a
  long step is visible today; neither says that the provider is also idle.

## Alignment

- **adr-2026-07-30-provider-preparation-lifecycle-supervision.** Amended. Decision 4 still bars
  silence alone. Decision 5 still bars process discovery by name or scan; reading the CPU time of
  the engine's own child by process id is stated to be outside it. A new decision 9 names the
  dead-turn authority and separates it from lifecycle recovery (decision 6), preparation timeout
  (decision 5) and active-stall ending (decision 8). Decisions 1, 2, 3, 6 and 7 are unchanged.
- **adr-2026-07-10-intra-step-build-progress-events.** Unchanged. A `quiet` tick still never arms
  the active-stall bound and the watcher still never ends an attempt from silence. A build attempt
  ended as a dead turn is ended by the supervision boundary, not by the watcher, and is recorded
  as a failed attempt, not as an active stall.
- **Event spine.** One new `ConductorEvent` member with an `EVENT_SINKS` entry. No sidecar file, no
  second ledger, no status stamped into an artifact.
- **Design principle.** Whether a provider is dead is decided by machinery from two measured
  facts. No agent output decides it.
- **Scope check.** The mechanism (provider dispatch, configuration, the event spine) ships to
  consumer projects, so the change is consumer-facing and provider-agnostic. Unsupported hosts
  degrade to the `unavailable` event, never to an end.

## Wiring Surface

| New production surface | Called from |
|---|---|
| `provider_dead_turn` configuration block and its resolver | `validateConfig` in `engine/config.ts`; the resolver is called by the step runner when it builds the supervision boundary. |
| Process id on the adapter spawn notification | `onSpawn` calls in `claude-provider.ts`, `codex-provider.ts` and `pi-provider.ts`. |
| Process-tree CPU sampler | The dead-turn monitor, constructed in `dispatchProviderWithLifecycleSupervision`. |
| Dead-turn monitor | `dispatchProviderWithLifecycleSupervision` in `engine/step-runners.ts`, which feeds it `onActivity` and `onSpawn`, and composes its cancellation signal with the caller's. |
| `provider_dead_turn` event | Emitted by the step runner through its event emitter; persisted by `EventPersister`; rendered by the daemon log renderer in `daemon-cli.ts`. |
| `provider-timeout` failure result | Returned by `dispatchProviderWithLifecycleSupervision`; consumed by the conductor's existing failed-attempt handling. |

## Risks

| Risk | Type | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| A provider waiting on a slow remote response is ended | Technical | Medium | Medium | Opt-in; the project sets the threshold; a warning precedes the end; the attempt is retried. |
| Work outside the child's process tree is not counted | Technical | Low | Medium | Stated in the ADR consequences; the threshold bounds the exposure; opt-in. |
| CPU sampling is wrong or unavailable on a host | Technical | Medium | Low | Unknown counts as activity and is announced once per invocation. |
| A late timer after host suspend ends a healthy attempt | Technical | Low | Medium | A late tick restarts the idle clock (ADR decision 10). |
| The name `provider-timeout` already exists as a PRD-widening recovery reason | Integration | Low | Low | The two values live in unrelated types; the plan names the new one as a provider result reason. |

## ADRs Created

- `adr-2026-12-13-dead-provider-turn-ending` (new).
- `adr-2026-07-30-provider-preparation-lifecycle-supervision` amended (decisions 4 and 5
  clarified, decision 9 added).

## Conditions

None.
