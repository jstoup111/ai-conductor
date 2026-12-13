# Implementation Plan: End a provider attempt that is both silent and idle

**Date:** 2026-12-13
**Design:** `.docs/decisions/adr-2026-12-13-dead-provider-turn-ending.md`
**Stories:** `.docs/stories/a-provider-turn-can-hang-forever-no-watchdog-no-ha.md`
**Conflict check:** Clean as of 2026-12-13

## Summary

Adds an opt-in `provider_dead_turn` setting. When it is configured, the step runner's provider
lifecycle supervision boundary watches each spawned provider invocation, warns when the provider
has been both silent and idle, and ends the attempt with the reason `provider-timeout` when the end
threshold passes. With the setting absent nothing changes. 14 tasks.

## Technical Approach

All engine paths below are under `src/conductor/src/` and all test paths under
`src/conductor/test/`.

- **Configuration.** `engine/config.ts` gains the `provider_dead_turn` block in its known-key
  tables, a `validateProviderDeadTurnBlock` validator called from `validateConfig`, and an exported
  `resolveProviderDeadTurnConfig`. The resolver returns a disabled value when the block is absent
  or sets neither threshold. `types/config.ts` gains the block type.
  *Pattern basis:* the `build_progress` block (`validateBuildProgressBlock`,
  `resolveBuildProgressConfig`). Preserve: errors are `validation_error` values naming the key;
  unknown keys are reported through the shared known-key tables. Search hints: `build_progress` in
  `engine/config.ts`; `test/engine/config-consumer-registry.ts`, which lists a consumer for every
  configuration key.
- **Event.** `types/events.ts` gains the `provider_dead_turn` member: `step`, `provider`,
  `attemptId`, `action` (`warn`, `end_attempt`, `unavailable`), `idleMinutes`, `cpuSeconds`,
  `lastOutputAt`, `featureSlug`. `engine/event-sinks.ts` gains its `EVENT_SINKS` entry (rendered
  and persisted). `renderDaemonEvent` in `daemon-cli.ts` renders it.
  *Pattern basis:* `build_active_stall`. Search hints: `build_active_stall` across `src/`.
- **CPU sampler.** A new module `engine/process-tree-cpu.ts` exports a sampler port with one
  method that takes a process id and returns either a total of CPU seconds for that process and
  its live descendants, or `unknown`. The Linux implementation reads `/proc/<pid>/stat` for every
  process and follows parent process ids. The macOS implementation runs one `ps` call that lists
  process id, parent process id and accumulated CPU time. Any other platform, a failed read, a
  failed parse, or a root process that no longer exists yields `unknown`. Readers of `/proc` and
  the `ps` runner are injected so tests use recorded fixtures.
- **Monitor.** A new module `engine/dead-turn-monitor.ts` exports the monitor. It takes the
  resolved setting, an injected timer and clock, the sampler, an event callback and an
  end-attempt callback. Its inputs are `spawned(pid)`, `activity()` and `stop()`. It implements
  ADR decisions 3, 4, 5, 9 and 10 and never signals a process.
- **Adapters.** `onSpawn` in `execution/llm-provider.ts` gains an optional argument carrying the
  child's process id. `claude-provider.ts`, `codex-provider.ts` and `pi-provider.ts` pass the id of
  the child they spawned. The doc comments on `onSpawn` and `onActivity` are updated to say that
  the callbacks themselves still cannot affect dispatch and that the supervision boundary may use
  what they report under `adr-2026-12-13-dead-provider-turn-ending`.
- **Wiring.** `dispatchProviderWithLifecycleSupervision` in `engine/step-runners.ts` resolves the
  setting. When it is enabled it creates one monitor per provider invocation, forwards `onActivity`
  and `onSpawn` to it as well as to their existing consumers, passes the provider an abort signal
  composed from the caller's signal and the monitor's own controller, and stops the monitor when
  the invocation settles. When the monitor's controller aborted, the returned result is rewritten
  to the `provider-timeout` failure. `DefaultStepRunner` options gain an injectable sampler, and
  the monitor uses the runner's injected lifecycle timer and an injectable clock.
- **Conductor.** No conductor change is expected: the result is an ordinary failure. Task 14
  proves the retry, exhaustion and build paths and changes the conductor only if one of them does
  not hold.
- **Sequencing.** Configuration, the event, the sampler and the adapter change are independent.
  The monitor needs the configuration and the sampler port. The wiring needs all of them.

Test conventions: step-runner tests follow
`test/integration/provider-lifecycle-supervision.integration.test.ts`: a `DefaultStepRunner` with
provider runtimes and a session store, an injected `ProviderLifecycleTimer`, a provider whose
subprocess is a controllable fake, and events persisted with `withFeatureEventPersistence` and read
back from the ledger. Conductor tests follow `test/engine/conductor-step-in-flight.test.ts`. Read
`.agents/skills/write-tests/SKILL.md` before writing any test. No test spawns a real provider or
signals a real process: the provider subprocess, the timer, the clock and the sampler are fakes.

## Prerequisites

- None.

## Tasks

### Task 1: The provider_dead_turn block resolves its defaults and rejects an inverted pair
**Story:** Story 4
**Type:** infrastructure

**Steps:**
1. Write failing tests in `test/engine/config-provider-dead-turn.test.ts` for every Done-when check below.
2. Verify RED.
3. Add the block type, the known-key entries, `validateProviderDeadTurnBlock` and `resolveProviderDeadTurnConfig`; register the keys in `test/engine/config-consumer-registry.ts`.
4. Verify GREEN.
5. Commit: "feat: add the provider_dead_turn configuration block".

**Done when:**
- [test] A test asserts `resolveProviderDeadTurnConfig` returns, for a block that sets only `end_after_minutes` to 45, a warning threshold of 22.5 minutes, an end threshold of 45 minutes, `max_cpu_percent` 1 and `poll_seconds` 60.
- [test] A test asserts `resolveProviderDeadTurnConfig` returns a disabled value for a configuration with no `provider_dead_turn` block and for a block that sets neither `warn_after_minutes` nor `end_after_minutes`.
- [test] A test asserts `validateConfig` returns a validation error whose message names `provider_dead_turn.warn_after_minutes` for a block whose `warn_after_minutes` equals its `end_after_minutes` and for one whose `warn_after_minutes` is above it.
- [test] A test asserts `resolveProviderDeadTurnConfig` returns, for a block that sets only `warn_after_minutes`, that warning threshold and no end threshold.

**Files likely touched:**
- `src/conductor/src/engine/config.ts` — block validation and resolver
- `src/conductor/src/types/config.ts` — block type
- `src/conductor/test/engine/config-provider-dead-turn.test.ts` — new tests
- `src/conductor/test/engine/config-consumer-registry.ts` — key consumers

**Dependencies:** none

### Task 2: Invalid provider_dead_turn values are reported by key
**Story:** Story 4
**Type:** negative-path

**Steps:**
1. Write failing tests in `test/engine/config-provider-dead-turn.test.ts` for every Done-when check below.
2. Verify RED.
3. Complete `validateProviderDeadTurnBlock`.
4. Verify GREEN.
5. Commit: "feat: validate provider_dead_turn values".

**Done when:**
- [test] A test asserts `validateConfig` returns a validation error naming the offending key for each of `warn_after_minutes` and `end_after_minutes` set to zero, to a negative number, to a string, and to a non-finite number.
- [test] A test asserts `validateConfig` returns a validation error naming `provider_dead_turn.max_cpu_percent` for the values 0, a negative number and 101, and accepts 100.
- [test] A test asserts `validateConfig` returns a validation error naming `provider_dead_turn.poll_seconds` for the values 0, a negative number and a string.
- [test] A test asserts `validateConfig` returns a validation error naming `provider_dead_turn.poll_seconds` for a block whose `poll_seconds` is longer than its warning threshold, including the case where the warning threshold is the defaulted half of `end_after_minutes`.
- [test] A test asserts that a block containing a fifth key is reported with the same unknown-key message form that the same test observes for an unknown key in the `build_progress` block.

**Files likely touched:**
- `src/conductor/src/engine/config.ts` — validator
- `src/conductor/test/engine/config-provider-dead-turn.test.ts` — negative tests

**Dependencies:** Task 1

### Task 3: The provider_dead_turn event is persisted and rendered in the daemon log
**Story:** Story 3
**Type:** infrastructure

**Steps:**
1. Write failing tests in `test/engine/provider-dead-turn-event.test.ts` for every Done-when check below.
2. Verify RED.
3. Add the event member, its `EVENT_SINKS` entry and its case in `renderDaemonEvent`; update the exhaustive event fixtures the type checker and the sink tests require.
4. Verify GREEN.
5. Commit: "feat: add the provider_dead_turn event".

**Done when:**
- [test] A test passes a `provider_dead_turn` event with action `warn` to `renderDaemonEvent` and asserts the logged line contains the step name, the provider name, the idle minutes, the words stating no output and no CPU activity, and the action `warn`.
- [test] A test emits a `provider_dead_turn` event through an emitter wrapped with `withFeatureEventPersistence` and asserts the event ledger holds that event with its `step`, `provider`, `attemptId`, `action`, `idleMinutes` and `cpuSeconds` fields unchanged.
- [test] A test asserts `EVENT_SINKS` has a `provider_dead_turn` entry with `render` and `persist` both true.

**Files likely touched:**
- `src/conductor/src/types/events.ts` — event member
- `src/conductor/src/engine/event-sinks.ts` — sink entry
- `src/conductor/src/daemon-cli.ts` — log rendering
- `src/conductor/test/engine/provider-dead-turn-event.test.ts` — new tests

**Dependencies:** none

### Task 4: The Linux sampler totals the CPU time of a process and its descendants
**Story:** Story 2
**Type:** infrastructure

**Steps:**
1. Write failing tests in `test/engine/process-tree-cpu.test.ts` for every Done-when check below, using an injected `/proc` reader over recorded `stat` contents.
2. Verify RED.
3. Implement the sampler port and its Linux implementation in `engine/process-tree-cpu.ts`.
4. Verify GREEN.
5. Commit: "feat: sample process-tree CPU time on Linux".

**Done when:**
- [test] A test with a fixture of a root process whose own CPU time is zero and a child and a grandchild that each hold CPU time asserts the Linux sampler in `process-tree-cpu.ts` returns the sum of all three, so the sampled total includes the descendant's CPU time.
- [test] A test asserts the Linux sampler excludes the CPU time of a process in the fixture that is not a descendant of the root.
- [test] A test asserts the Linux sampler returns `unknown` when the root process has no `stat` entry and when the injected reader throws.
- [test] A test asserts the Linux sampler parses a `stat` line whose command name contains spaces and a closing parenthesis.

**Files likely touched:**
- `src/conductor/src/engine/process-tree-cpu.ts` — new module
- `src/conductor/test/engine/process-tree-cpu.test.ts` — new tests

**Dependencies:** none

### Task 5: The sampler works from ps on macOS and reports unknown elsewhere
**Story:** Story 2
**Type:** infrastructure

**Steps:**
1. Write failing tests in `test/engine/process-tree-cpu.test.ts` for every Done-when check below, using an injected `ps` runner over recorded output.
2. Verify RED.
3. Implement the macOS implementation and the platform selection in `engine/process-tree-cpu.ts`.
4. Verify GREEN.
5. Commit: "feat: sample process-tree CPU time on macOS".

**Done when:**
- [test] A test with recorded `ps` output listing process id, parent process id and CPU time as `minutes:seconds.hundredths` asserts the macOS sampler returns the summed CPU seconds of the root and its descendants.
- [test] A test asserts the macOS sampler returns `unknown` when the `ps` runner fails, when a CPU time field does not parse, and when the root process id is absent from the output.
- [test] A test asserts the platform selection in `process-tree-cpu.ts` returns the Linux sampler for `linux`, the macOS sampler for `darwin`, and a sampler that always returns `unknown` for `win32`.

**Files likely touched:**
- `src/conductor/src/engine/process-tree-cpu.ts` — macOS implementation and selection
- `src/conductor/test/engine/process-tree-cpu.test.ts` — tests

**Dependencies:** Task 4

### Task 6: Built-in adapters report the spawned child's process id
**Story:** Story 1
**Type:** infrastructure

**Steps:**
1. Write failing tests in `test/execution/provider-spawn-pid.test.ts` for every Done-when check below, using each adapter's injectable subprocess factory.
2. Verify RED.
3. Add the optional process id argument to `onSpawn` in `execution/llm-provider.ts`, pass it from the three adapters, and update the `onSpawn` and `onActivity` doc comments.
4. Verify GREEN.
5. Commit: "feat: adapters report the provider process id at spawn".

**Done when:**
- [test] A test asserts the Claude adapter calls `onSpawn` once with the process id of the subprocess its factory returned.
- [test] A test asserts the Codex adapter calls `onSpawn` once with the process id of the subprocess its factory returned.
- [test] A test asserts the Pi adapter calls `onSpawn` once with the process id of the subprocess its factory returned.
- [test] A test asserts that an adapter whose subprocess has no process id calls `onSpawn` with no process id and completes the invocation with the subprocess result unchanged.

**Files likely touched:**
- `src/conductor/src/execution/llm-provider.ts` — `onSpawn` signature and comments
- `src/conductor/src/execution/claude-provider.ts` — pass the process id
- `src/conductor/src/execution/codex-provider.ts` — pass the process id
- `src/conductor/src/execution/pi-provider.ts` — pass the process id
- `src/conductor/test/execution/provider-spawn-pid.test.ts` — new tests

**Dependencies:** none

### Task 7: The dead-turn monitor keeps one idle clock per invocation
**Story:** Story 3
**Type:** infrastructure

**Steps:**
1. Write failing tests in `test/engine/dead-turn-monitor.test.ts` for every Done-when check below, with a fake timer, a fake clock and a scripted sampler.
2. Verify RED.
3. Implement `engine/dead-turn-monitor.ts`.
4. Verify GREEN.
5. Commit: "feat: add the dead-turn monitor".

**Done when:**
- [test] A test asserts the monitor in `dead-turn-monitor.ts` calls its event callback once with action `warn` when silent, idle time reaches the warning threshold, and calls its end-attempt callback once, after an `end_attempt` event, when it reaches the end threshold.
- [test] A test asserts the monitor restarts its idle clock on `activity()`, on a sample that grew by at least `max_cpu_percent` of the wall time since the previous sample, and on a sample lower than the previous one, and that it calls neither callback while restarts keep idle time below the warning threshold.
- [test] A test asserts the monitor takes no sample and schedules no timer before `spawned()` is called, and cancels its timer on `stop()` so that no callback runs afterwards.
- [test] A test asserts the monitor never calls its end-attempt callback when the resolved setting has no end threshold.

**Files likely touched:**
- `src/conductor/src/engine/dead-turn-monitor.ts` — new module
- `src/conductor/test/engine/dead-turn-monitor.test.ts` — new tests

**Dependencies:** Task 1, Task 4

### Task 8: A silent and idle supervised attempt is warned, ended and failed as provider-timeout
**Story:** Story 1
**Story:** Story 3
**Type:** happy-path

**Steps:**
1. Write failing tests in `test/integration/provider-dead-turn.integration.test.ts` for every Done-when check below: a supervised dispatch of a non-build step with both thresholds set, a provider subprocess that stays open and prints nothing, and a sampler that reports no CPU growth.
2. Verify RED.
3. Wire the monitor into `dispatchProviderWithLifecycleSupervision` as described in Technical Approach, and add the sampler and clock options to `DefaultStepRunner`.
4. Verify GREEN.
5. Commit: "feat: end a silent and idle provider attempt".

**Done when:**
- [test] A test advances the fake timer past the end threshold and asserts the abort signal the provider invocation received is aborted and the supervised dispatch returns a failure whose first output line begins `provider-timeout:` and contains the idle minutes and the CPU seconds observed.
- [test] The same test asserts the returned result carries a typed provider-timeout marker whose idle minutes and CPU seconds equal the values named in the first output line.
- [test] The same test asserts the persisted event ledger holds exactly one `provider_dead_turn` event with action `end_attempt` whose `step`, `provider`, `attemptId`, `idleMinutes` and `cpuSeconds` name the dispatched step, the invoked provider, the lifecycle attempt identity, and the observed idle minutes and CPU seconds.
- [test] The same test asserts the ledger holds one `provider_dead_turn` event with action `warn` whose `step`, `provider`, `attemptId` and `idleMinutes` name the dispatched step, the invoked provider, the lifecycle attempt identity and the idle minutes at the warning threshold, and that it appears in the ledger before the `end_attempt` event of the same `attemptId`.

**Files likely touched:**
- `src/conductor/src/engine/step-runners.ts` — monitor wiring and options
- `src/conductor/test/integration/provider-dead-turn.integration.test.ts` — new tests

**Dependencies:** Task 3, Task 5, Task 6, Task 7

### Task 9: The end is bounded to one attempt and to the monitor's own signal
**Story:** Story 1
**Type:** negative-path

**Steps:**
1. Write failing tests in `test/integration/provider-dead-turn.integration.test.ts` for every Done-when check below.
2. Verify RED.
3. Adjust the wiring in `engine/step-runners.ts` where a check fails.
4. Verify GREEN.
5. Commit: "feat: bound dead-turn ending to one attempt".

**Done when:**
- [test] A test dispatches the same step a second time after an ended first dispatch, keeps the second provider silent and idle for less than the end threshold, and asserts the second invocation's abort signal is not aborted and no second `end_attempt` event exists, because the second dispatch started a new idle clock.
- [test] A test asserts that after an ended attempt the provider lifecycle episode store records no recovery replacement for the step and the supervised result carries no halt marker write.
- [test] A test aborts the caller's own signal before the end threshold and asserts the supervised dispatch returns the existing cancelled result, that its output does not begin `provider-timeout:`, and that the ledger holds no `provider_dead_turn` event with action `end_attempt`.
- [test] A test configures a fallback provider candidate, ends the first candidate's attempt, and asserts the fallback provider's `invoke` was not called inside that dispatch.
- [test] A test dispatches the `build` step with a caller-supplied abort signal, both thresholds and a silent, idle provider, advances past the end threshold, and asserts the signal the provider received is aborted, the result's first output line begins `provider-timeout:`, and the caller-supplied signal is not aborted.

**Files likely touched:**
- `src/conductor/src/engine/step-runners.ts` — wiring
- `src/conductor/test/integration/provider-dead-turn.integration.test.ts` — tests

**Dependencies:** Task 8

### Task 10: A provider that is working is not ended
**Story:** Story 2
**Type:** negative-path

**Steps:**
1. Write failing tests in `test/integration/provider-dead-turn.integration.test.ts` for every Done-when check below.
2. Verify RED.
3. Adjust the wiring in `engine/step-runners.ts` where a check fails.
4. Verify GREEN.
5. Commit: "test: working providers are not ended as dead turns".

**Done when:**
- [test] A test keeps the provider silent while the sampler reports growth of at least `max_cpu_percent` of wall time between samples, advances to more than the end threshold, then lets the provider finish, and asserts the invocation's abort signal is not aborted, the ledger holds no `provider_dead_turn` event, and the supervised result equals the provider's result.
- [test] A test keeps the sampler at no growth while the provider emits output at intervals shorter than the warning threshold, advances to more than the end threshold, and asserts the invocation's abort signal is not aborted and the ledger holds no `provider_dead_turn` event.
- [test] A test lets a silent, idle provider pass the warning threshold, has it emit output, keeps it silent and idle for a further period shorter than the end threshold, and asserts the invocation's abort signal is not aborted.

**Files likely touched:**
- `src/conductor/src/engine/step-runners.ts` — wiring
- `src/conductor/test/integration/provider-dead-turn.integration.test.ts` — tests

**Dependencies:** Task 8

### Task 11: Unknown CPU evidence, a lower sample and a late tick never end an attempt
**Story:** Story 2
**Type:** negative-path

**Steps:**
1. Write failing tests in `test/integration/provider-dead-turn.integration.test.ts` for every Done-when check below.
2. Verify RED.
3. Adjust `engine/dead-turn-monitor.ts` and the wiring where a check fails.
4. Verify GREEN.
5. Commit: "feat: unknown CPU evidence never ends a provider attempt".

**Done when:**
- [test] A test uses a provider that calls `onSpawn` with no process id, keeps it silent past the end threshold, and asserts the invocation's abort signal is not aborted and the ledger holds exactly one `provider_dead_turn` event with action `unavailable` for that `attemptId`.
- [test] A test uses a sampler that returns `unknown` on every call, once because its read failed and once because the platform is unsupported, keeps the provider silent past the end threshold in each case, and asserts in each case that the invocation's abort signal is not aborted and the ledger holds exactly one `provider_dead_turn` event with action `unavailable` for that `attemptId`.
- [test] A test scripts a sample lower than the previous one shortly before the end threshold counted from spawn, advances past that threshold, and asserts the invocation's abort signal is not aborted at that point and is aborted only after a full end threshold of idle time measured from the lower sample.
- [test] A test delivers a poll tick more than three poll intervals after the previous tick, with more than the end threshold elapsed since spawn, and asserts the ledger gains neither a `warn` nor an `end_attempt` event on that tick, the invocation's abort signal is not aborted, and a `warn` event appears only after a full warning threshold of idle time measured from that tick.

**Files likely touched:**
- `src/conductor/src/engine/dead-turn-monitor.ts` — unknown and late-tick handling
- `src/conductor/src/engine/step-runners.ts` — wiring
- `src/conductor/test/integration/provider-dead-turn.integration.test.ts` — tests

**Dependencies:** Task 8

### Task 12: Warnings are emitted once per idle episode and can stand alone
**Story:** Story 3
**Type:** happy-path

**Steps:**
1. Write failing tests in `test/integration/provider-dead-turn.integration.test.ts` for every Done-when check below.
2. Verify RED.
3. Adjust `engine/dead-turn-monitor.ts` and the wiring where a check fails.
4. Verify GREEN.
5. Commit: "feat: warn once per idle provider episode".

**Done when:**
- [test] A test sets `warn_after_minutes` alone, keeps the provider silent and idle past the warning threshold and for a further ten times that threshold, and asserts the ledger holds exactly one `provider_dead_turn` event with action `warn` and the invocation's abort signal is not aborted.
- [test] A test sets only `end_after_minutes` to 40, keeps the provider silent and idle for 20 minutes of fake time, and asserts the ledger holds a `provider_dead_turn` event with action `warn`.
- [test] A test sets both thresholds, lets the warning fire, advances further ticks without any restart of the idle clock up to just below the end threshold, and asserts the ledger still holds exactly one `warn` event for that episode.
- [test] A test lets the warning fire, has the provider emit output, keeps it silent and idle for a full warning threshold again, and asserts the ledger holds a second `warn` event whose `idleMinutes` equals the warning threshold and not the time since spawn.

**Files likely touched:**
- `src/conductor/src/engine/dead-turn-monitor.ts` — episode handling
- `src/conductor/test/integration/provider-dead-turn.integration.test.ts` — tests

**Dependencies:** Task 8

### Task 13: With the setting absent or without a threshold, nothing is sampled or emitted
**Story:** Story 4
**Type:** negative-path

**Steps:**
1. Write failing tests in `test/integration/provider-dead-turn.integration.test.ts` for every Done-when check below, using a sampler spy.
2. Verify RED.
3. Adjust the wiring in `engine/step-runners.ts` where a check fails.
4. Verify GREEN.
5. Commit: "test: provider_dead_turn is inert unless configured".

**Done when:**
- [test] A test runs a supervised dispatch with a configuration that has no `provider_dead_turn` block and a provider that stays silent and idle for ten hours of fake time before finishing, and asserts the sampler spy was never called and the ledger holds no `provider_dead_turn` event.
- [test] The same test asserts the abort signal the provider received was never aborted by the supervision boundary and that the supervised result equals the provider's result.
- [test] A test runs the same dispatch with a block that sets only `max_cpu_percent` and `poll_seconds` and asserts the sampler spy was never called and the ledger holds no `provider_dead_turn` event.

**Files likely touched:**
- `src/conductor/src/engine/step-runners.ts` — wiring
- `src/conductor/test/integration/provider-dead-turn.integration.test.ts` — tests

**Dependencies:** Task 8

### Task 14: The conductor retries a provider-timeout attempt and stops at the retry budget
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Write failing tests in `test/engine/conductor-provider-timeout.test.ts` for every Done-when check below, with a step runner mock whose `run` returns the `provider-timeout:` failure result.
2. Verify RED.
3. Change `engine/conductor.ts` only where a check fails; no change is expected.
4. Verify GREEN.
5. Commit: "test: provider-timeout attempts take the ordinary retry path".

**Done when:**
- [test] A test has the step runner mock return the `provider-timeout:` failure for the first attempt of a non-build step with a retry budget of 2 and success for the second, and asserts the mock was called twice for that step, the persisted ledger holds a `step_retry` event for it, and no HALT file exists in the pipeline directory.
- [test] A test has the mock return the `provider-timeout:` failure for every attempt of a non-build step with `max_retries` of 2 and asserts the mock was called exactly twice for that step and the ledger holds a `step_failed` event for it whose `error` begins `provider-timeout:`.
- [test] A test has the mock return the `provider-timeout:` failure for the first build attempt with the build progress watcher enabled and asserts the ledger holds no `build_active_stall` event and the mock was called a second time for `build`.

**Files likely touched:**
- `src/conductor/test/engine/conductor-provider-timeout.test.ts` — new tests
- `src/conductor/src/engine/conductor.ts` — only if a check fails

**Dependencies:** Task 8

## Optional Task Dependency Graph

```text
Task 1 ──► Task 2
Task 1 ─┐
Task 4 ─┼► Task 7 ─┐
Task 4 ──► Task 5 ─┤
Task 3 ────────────┼► Task 8 ──► Tasks 9, 10, 11, 12, 13, 14
Task 6 ────────────┘
```

## Integration Points

- Configuration reaches production through `validateConfig` at configuration load and through the
  step runner's call to `resolveProviderDeadTurnConfig` (Tasks 1, 8, 13).
- The adapters' process id reaches the monitor through `onSpawn` at the supervision boundary
  (Tasks 6, 8, 11).
- The sampler and the monitor are reached only from `dispatchProviderWithLifecycleSupervision`
  (Task 8 owns the integration proof through a supervised dispatch).
- The event reaches the ledger through `EventPersister` and the daemon log through
  `renderDaemonEvent` (Tasks 3, 8).
- The failure reaches the conductor's retry loop as an ordinary step result (Task 14).

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-12-13-dead-provider-turn-ending#D1 | task | task-8, task-9 | asserts the abort signal the provider invocation received is aborted and the supervised dispatch returns a failure whose first output line begins `provider-timeout:` |
| adr-2026-12-13-dead-provider-turn-ending#D2 | task | task-1, task-13 | asserts the sampler spy was never called and the ledger holds no `provider_dead_turn` event |
| adr-2026-12-13-dead-provider-turn-ending#D3 | task | task-7, task-10 | asserts the invocation's abort signal is not aborted, the ledger holds no `provider_dead_turn` event, and the supervised result equals the provider's result |
| adr-2026-12-13-dead-provider-turn-ending#D4 | task | task-4, task-11 | asserts the invocation's abort signal is not aborted and the ledger holds exactly one `provider_dead_turn` event with action `unavailable` for that `attemptId` |
| adr-2026-12-13-dead-provider-turn-ending#D5 | task | task-8, task-12 | that it appears in the ledger before the `end_attempt` event of the same `attemptId` |
| adr-2026-12-13-dead-provider-turn-ending#D6 | task | task-8 | asserts the abort signal the provider invocation received is aborted |
| adr-2026-12-13-dead-provider-turn-ending#D7 | task | task-8, task-9 | asserts the returned result carries a typed provider-timeout marker whose idle minutes and CPU seconds equal the values named in the first output line |
| adr-2026-12-13-dead-provider-turn-ending#D8 | task | task-14, task-9 | asserts the mock was called exactly twice for that step and the ledger holds a `step_failed` event for it whose `error` begins `provider-timeout:` |
| adr-2026-12-13-dead-provider-turn-ending#D9 | task | task-9 | asserts the second invocation's abort signal is not aborted and no second `end_attempt` event exists |
| adr-2026-12-13-dead-provider-turn-ending#D10 | task | task-11 | asserts the ledger gains neither a `warn` nor an `end_attempt` event on that tick |
| adr-2026-12-13-dead-provider-turn-ending#D11 | task | task-3, task-8 | asserts the event ledger holds that event with its `step`, `provider`, `attemptId`, `action`, `idleMinutes` and `cpuSeconds` fields unchanged |
| adr-2026-07-30-provider-preparation-lifecycle-supervision#D1 | existing | none | `createPreparingProviderLifecycle` in `provider-lifecycle.ts` already starts every supervised attempt in `preparing` before candidate resolution; this feature adds nothing before spawn |
| adr-2026-07-30-provider-preparation-lifecycle-supervision#D2 | existing | none | The spawn permit from `spawn-permit.ts` is already stamped by `dispatchProviderWithLifecycleSupervision` and validated by the three adapters before process creation; the monitor starts only after `onSpawn` |
| adr-2026-07-30-provider-preparation-lifecycle-supervision#D3 | existing | none | `transitionProviderLifecycle` in `provider-lifecycle.ts` already moves a spawned attempt to `running`; the monitor reads no lifecycle phase and changes none |
| adr-2026-07-30-provider-preparation-lifecycle-supervision#D4 | task | task-10 | asserts the invocation's abort signal is not aborted, the ledger holds no `provider_dead_turn` event, and the supervised result equals the provider's result |
| adr-2026-07-30-provider-preparation-lifecycle-supervision#D5 | no-change | none | Preparation timeout and its recovery are untouched; the sampler looks processes up by the process id the adapter reported and by parent process id, never by name, command line or pane |
| adr-2026-07-30-provider-preparation-lifecycle-supervision#D6 | task | task-9 | asserts that after an ended attempt the provider lifecycle episode store records no recovery replacement for the step and the supervised result carries no halt marker write |
| adr-2026-07-30-provider-preparation-lifecycle-supervision#D7 | existing | none | The supervisor in `provider-lifecycle.ts` already resets a step's recovery episode on clean completion through its episode store; an ended attempt is a failure and touches no episode |
| adr-2026-07-30-provider-preparation-lifecycle-supervision#D8 | no-change | none | The build watcher in `build-progress-watcher.ts` and its `endAttempt` callback are not changed; a `quiet` tick still never arms the active-stall bound |
| adr-2026-07-30-provider-preparation-lifecycle-supervision#D9 | task | task-8 | asserts the ledger holds one `provider_dead_turn` event with action `warn` |

## Verification

- Targeted checks only: the new unit, integration and conductor tests named in the tasks.
- `test_suite` owns the aggregate run, including `test/test_harness_integrity.sh`.
