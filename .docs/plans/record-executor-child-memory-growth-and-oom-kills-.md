# Implementation plan for process memory samples and death attribution

**Date:** 2026-12-13
**Stories:** .docs/stories/record-executor-child-memory-growth-and-oom-kills-.md
**Delivery:** One implementation PR.

## Technical approach

Extend the daemon's existing memory sampler with one timer that reads resident memory from the operating system for every running executor-child and for the daemon, and records readings on `daemon_memory_sample` under a first-seen, 10 percent change, or five-minute rule. Keep the latest reading per pid in memory. Add one event, `process_death_attributed`, and one bounded adapter that reads out-of-memory evidence from the system journal. The child executor attributes an unrequested SIGKILL or a heap abort when it observes the exit. The daemon attributes its predecessor's death at start from a 4 MiB tail of the daemon ledger. A deliberate stop is marked by a daemon sample with boundary `shutdown`.

Every operating-system and journal read goes through an injected boundary. No test starts the host journal reader or reads a real process's memory. The executor-child process and the executor protocol are not changed.

## Tasks

### Task 1: Extend the sample event and declare the death event
**Story:** Story 1
**Type:** infrastructure

**Steps:**
1. Write failing tests in the listed test files for every Done-when check below and confirm RED.
2. Add the additive fields to `daemon_memory_sample` (source, the `interval` and `shutdown` boundaries, peak resident memory, control-group path; V8 heap fields optional). Add the `process_death_attributed` variant with its closed cause set and register it in the event sink registry and the daemon line renderer. Stamp source `daemon` on step-boundary samples. Make the daemon ledger readers select daemon-source samples for the status row, treating an absent source as `daemon`.
3. Verify GREEN with the affected selectors and commit the change.

**Done when:**
- [test] With the daemon ledger's newest `daemon_memory_sample` being an `executor-child` sample and an older one being daemon-source, the `daemon status` row built by `daemon-observe-cli.ts` reports the daemon-source sample as the daemon's last memory sample and does not report the child's.
- [test] The event sink registry declares `process_death_attributed` with render true, persist true and otel false, and the registry exhaustiveness test passes with the new variant in the `ConductorEvent` union.

**Files likely touched:**
- src/conductor/src/types/events.ts
- src/conductor/src/engine/event-sinks.ts
- src/conductor/src/engine/daemon-line-shape.ts
- src/conductor/src/engine/daemon-memory.ts
- src/conductor/src/engine/daemon-ledger-readers.ts
- src/conductor/src/engine/daemon-observe-cli.ts
- src/conductor/test/engine/daemon-memory.test.ts
- src/conductor/test/engine/daemon-observe-cli.test.ts
- src/conductor/test/engine/event-sinks.test.ts

**Dependencies:** none

### Task 2: Sample executor-children on a timer
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Write failing tests in the listed test files for every Done-when check below and confirm RED.
2. Add an operating-system memory reader behind an injectable boundary, defaulting to the process table. Add the timer to the sampler in `daemon-memory.ts` with a 15-second tick, an injected clock and the recording rule. Have the child executor expose its live children (pid and slug) to the sampler. Keep the latest reading per pid in memory and drop a pid once its child has exited and its death has been settled.
3. Verify GREEN with the affected selectors and commit the change.

**Done when:**
- [test] With one running child and no prior sample, one timer tick of the process sampler in `daemon-memory.ts` persists to the daemon ledger exactly one `daemon_memory_sample` with source `executor-child`, boundary `interval`, the child's pid, its feature slug and the resident memory returned by the injected operating-system reader for that pid, and the persisted record has no heapUsed, heapTotal or external field.
- [test] After a recorded sample for a pid, a tick whose reading differs from that sample by at least 10 percent records a new sample for that pid on that tick, shown for an increase and for a decrease.
- [test] After a recorded sample for a pid, ticks whose readings stay within 10 percent record no sample for that pid until five minutes after the recorded sample, and the first tick at or after five minutes records exactly one sample.
- [test] When a child has exited since the previous tick, the tick records no sample for that pid and still records the due samples for the other running children.
- [test] When the injected reader reports no memory for a process, the tick records no sample for that process, the next tick still runs and records due samples, and the dispatch that owns the process is neither failed nor stopped by the sampler.

**Files likely touched:**
- src/conductor/src/engine/process-memory.ts
- src/conductor/src/engine/daemon-memory.ts
- src/conductor/src/engine/child-feature-executor.ts
- src/conductor/test/engine/process-memory.test.ts
- src/conductor/test/engine/daemon-memory.test.ts

**Dependencies:** Task 1

### Task 3: Sample the daemon itself and wire the timer into the daemon
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Write failing tests in the listed test files for every Done-when check below and confirm RED.
2. Include the daemon's own process in each tick, with its V8 heap fields and the control-group path read through the injectable operating-system boundary. Keep the heap-dump guard on the daemon's own memory only. Start the timer in the continuous daemon's start sequence beside the existing sampler, with the child executor's live children as its input.
3. Verify GREEN with the affected selectors and commit the change.

**Done when:**
- [test] Under the same recording rule, a tick records a daemon sample with source `daemon`, boundary `interval`, the daemon pid, its resident memory, its heapUsed, heapTotal and external fields and its control-group path as returned by the injected operating-system reader.
- [test] While the process timer is running, on a forwarded `step_started` and on a forwarded `step_completed`, `startDaemonMemorySampler` emits a step-boundary sample with source `daemon` whose rss, heapUsed, heapTotal, external, slug, step, boundary, pid and dispatchSeq fields equal those emitted before this change.
- [test] With an executor-child reading above the heap-dump threshold and the daemon's reading below it, the recorded samples cause no heap snapshot to be written and no `daemon_heap_dump_written` event.
- [test] Through the continuous daemon entry point with an injected in-memory executor fork and an injected operating-system reader, a run with two executor-children leaves `daemon_memory_sample` records in the daemon ledger for both children and for the daemon, each carrying its pid and its source.

**Files likely touched:**
- src/conductor/src/engine/daemon-memory.ts
- src/conductor/src/engine/process-memory.ts
- src/conductor/src/daemon-cli.ts
- src/conductor/test/engine/daemon-memory.test.ts
- src/conductor/test/daemon-cli-memory-samples.test.ts

**Dependencies:** Task 2

### Task 4: Read out-of-memory evidence from the system journal
**Story:** Story 2
**Type:** infrastructure

**Steps:**
1. Write failing tests in the listed test file for every Done-when check below and confirm RED.
2. Add the evidence adapter with an injected process runner. Query kernel records and `systemd-oomd` records from a window start. Match the pid exactly and the control-group path exactly, and discard records dated before the window start. Bound the reader at five seconds and map every failure to `unreadable` with a reason.
3. Verify GREEN with the affected selectors and commit the change.

**Done when:**
- [test] Given journal output containing `Killed process 4242 (node-MainThread)` with `anon-rss:151936kB` dated inside the query window, the evidence adapter in `oom-evidence.ts` returns kernel evidence for pid 4242 with that memory figure, and returns no evidence for pid 424 and for pid 42420 from the same output.
- [test] Given journal output whose only matching kill record is dated before the window start, the adapter returns no evidence.
- [test] Given journal output containing a `systemd-oomd` record that it killed the exact control-group path queried due to memory pressure, the adapter returns `systemd-oomd` evidence, and it returns no evidence when the recorded path differs from the queried path.
- [test] When the injected process runner reports the reader missing, a non-zero exit, or no result within five seconds, the adapter returns `unreadable` with a reason naming which of the three occurred and does not throw.

**Files likely touched:**
- src/conductor/src/engine/oom-evidence.ts
- src/conductor/test/engine/oom-evidence.test.ts

**Dependencies:** none

### Task 5: Attribute a confirmed executor-child death
**Story:** Story 2
**Type:** happy-path

**Steps:**
1. Write failing tests in the listed test files for every Done-when check below and confirm RED.
2. In the child executor, track whether the supervisor requested termination. On an exit by unrequested SIGKILL, query the evidence adapter for a kernel kill of the pid since the child started, emit `process_death_attributed` on the root bus with the sampler's latest reading for the pid, and build the error reason from the cause. On code 134 or SIGABRT, emit the event with cause `heap-exhaustion` and keep the existing reason. Wire the adapter and the sampler's latest readings into the production child executor in the daemon.
3. Verify GREEN with the affected selectors and commit the change.

**Done when:**
- [test] Through the continuous daemon entry point with an injected in-memory executor fork, a child that exits by SIGKILL the supervisor did not request, with injected kernel evidence naming its pid since the child started, causes exactly one `process_death_attributed` event to be persisted to the daemon ledger and rendered as a daemon log line, carrying process `executor-child`, the pid, the feature slug, signal `SIGKILL`, cause `oom-kill`, killer `kernel`, the last resident memory the sampler observed for that pid with its time, and the memory figure from the kernel record.
- [test] For that same exit, the delivered dispatch outcome has status `error` and a reason stating that the kernel out-of-memory killer killed the executor and naming the last observed resident memory.
- [test] A child that exits with code 134, and a child that exits by SIGABRT, each cause one `process_death_attributed` event with process `executor-child`, the pid, the slug and cause `heap-exhaustion`, and the outcome reason stays `executor exited from V8 heap exhaustion`.

**Files likely touched:**
- src/conductor/src/engine/child-feature-executor.ts
- src/conductor/src/daemon-cli.ts
- src/conductor/src/engine/daemon-line-shape.ts
- src/conductor/test/engine/child-feature-executor.test.ts
- src/conductor/test/daemon-cli-memory-samples.test.ts

**Dependencies:** Task 3, Task 4

### Task 6: Handle unconfirmed, unexplained and requested child exits
**Story:** Story 2
**Type:** negative-path

**Steps:**
1. Write failing tests in the listed test file for every Done-when check below and confirm RED.
2. Map the adapter's no-evidence result to `unexplained` and its unreadable result to `unconfirmed` with the adapter's reason. Pass the child's start time as the window start. Record nothing when the supervisor requested the termination or when the exit is neither an unrequested SIGKILL nor a heap abort. Omit the last-observed memory when the sampler has none for the pid.
3. Verify GREEN with the affected selectors and commit the change.

**Done when:**
- [test] With an unrequested SIGKILL and a readable journal holding no kill record for the pid since the child started, the event is recorded with cause `unexplained`, no killer and the last observed resident memory, and the outcome reason names signal SIGKILL and states that no out-of-memory record was found.
- [test] With an unrequested SIGKILL and the adapter returning `unreadable` for a missing reader, for a non-zero exit and for a five-second timeout, each case records the event with cause `unconfirmed` and the adapter's reason, and the dispatch outcome is delivered with status `error`.
- [test] With journal output whose only kill record for the pid is dated before the child started, the attribution queries from the child's start time, does not use that record, and records cause `unexplained`.
- [test] When the supervisor terminated the child after a failed handshake, after a failed executor-record publication, or in the shutdown drain, and when a child exits after delivering its outcome or with a non-zero code other than 134 and no signal, no `process_death_attributed` event is recorded and the outcome reason equals the one produced before this change.
- [test] With an unrequested SIGKILL of a child for which the sampler observed no memory, the event is recorded without a last-observed memory field and with the cause the journal result supports, shown for kernel evidence found and for no evidence.

**Files likely touched:**
- src/conductor/src/engine/child-feature-executor.ts
- src/conductor/test/engine/child-feature-executor.test.ts

**Dependencies:** Task 5

### Task 7: Mark a deliberate daemon stop
**Story:** Story 3
**Type:** happy-path

**Steps:**
1. Write failing tests in the listed test files for every Done-when check below and confirm RED.
2. Give the sampler a shutdown record that emits one daemon sample with boundary `shutdown`. Call it from the operator-signal handler, from bounded-run completion, and in the stale-engine self-restart before the restart trigger is called. Leave the timer running when the trigger fails.
3. Verify GREEN with the affected selectors and commit the change.

**Done when:**
- [test] On an operator stop signal, on completion of a bounded run, and on a stale-engine self-restart, the daemon persists to the daemon ledger one `daemon_memory_sample` with source `daemon`, boundary `shutdown` and its own pid, persisted before the restart trigger is called for the self-restart and before the process exits for the other two.
- [test] When the self-restart trigger fails and the daemon stays alive, the next due timer tick records a daemon `interval` sample for the same pid after the `shutdown` sample.

**Files likely touched:**
- src/conductor/src/engine/daemon-memory.ts
- src/conductor/src/daemon-cli.ts
- src/conductor/test/engine/daemon-memory.test.ts
- src/conductor/test/daemon-cli-memory-samples.test.ts

**Dependencies:** Task 3

### Task 8: Attribute the previous daemon's death at start
**Story:** Story 3
**Type:** happy-path

**Steps:**
1. Write failing tests in the listed test files for every Done-when check below and confirm RED.
2. Add a bounded tail reader for the daemon ledger and a start check that finds the newest daemon-source sample from another pid, reads the exit witness for that pid, queries the evidence adapter from that sample's time for a kernel kill of the pid and a `systemd-oomd` kill of the recorded control group, and emits `process_death_attributed`. Run it in the daemon start sequence after the lock is held and persistence has started, and before the backlog scan.
3. Verify GREEN with the affected selectors and commit the change.

**Done when:**
- [test] Through the continuous daemon entry point with a seeded ledger whose newest daemon-source sample from another pid is not a `shutdown` sample and whose tail holds an `interval` sample for that pid, and injected kernel evidence naming that pid after that sample's time, start persists and renders exactly one `process_death_attributed` event with process `daemon`, that pid, cause `oom-kill`, killer `kernel`, that sample's resident memory and time and the kernel record's memory figure, and the event precedes the first `feature_dispatch_started`, shown for a newest sample with boundary `interval` and for one with a step boundary.
- [test] With the same seeded ledger and injected `systemd-oomd` evidence, dated after that sample's time, for the control group named in the previous daemon's samples, the event is recorded with cause `oom-kill` and killer `systemd-oomd`.
- [test] With the same seeded ledger and an exit witness for that pid showing exit code 134, and one showing SIGABRT, the event is recorded with cause `heap-exhaustion` and the witness's signal and code, and the journal runner is never called.

**Files likely touched:**
- src/conductor/src/engine/daemon-death-attribution.ts
- src/conductor/src/engine/daemon-ledger-readers.ts
- src/conductor/src/daemon-cli.ts
- src/conductor/test/engine/daemon-death-attribution.test.ts
- src/conductor/test/daemon-cli-memory-samples.test.ts

**Dependencies:** Task 4, Task 7

### Task 9: Skip, degrade and bound the start check
**Story:** Story 3
**Type:** negative-path

**Steps:**
1. Write failing tests in the listed test file for every Done-when check below and confirm RED.
2. Record nothing for a shutdown-marked predecessor, a predecessor without an `interval` sample, a tail without a daemon-source sample from another pid, or a pid already attributed. Map no evidence to `unexplained` and an unreadable journal to `unconfirmed`. Read at most the final 4 MiB of the ledger. Decide on the newest sample for the pid, so a `shutdown` sample followed by a newer sample from the same pid does not suppress the record.
3. Verify GREEN with the affected selectors and commit the change.

**Done when:**
- [test] When the previous daemon's newest sample has boundary `shutdown`, when its pid has no `interval` sample in the tail, and when the tail holds no daemon-source sample from another pid, start records no `process_death_attributed` event and continues to dispatch.
- [test] When the previous daemon has no shutdown sample and the journal result is no evidence, the event is recorded with cause `unexplained`, carries the witness's signal and code when a witness exists and omits them when none exists, and start continues to dispatch.
- [test] When the previous daemon has no shutdown sample and the adapter returns `unreadable`, the event is recorded with cause `unconfirmed` and the adapter's reason, and start continues to dispatch.
- [test] When a `process_death_attributed` event for the previous daemon's pid already follows its newest sample in the tail, a later start records no second event for that pid.
- [test] With a ledger larger than 4 MiB the start check reads no more than the final 4 MiB and completes, and with a tail in which a `shutdown` sample for a pid is followed by a newer non-shutdown sample from that same pid, the death of that pid is recorded.

**Files likely touched:**
- src/conductor/src/engine/daemon-death-attribution.ts
- src/conductor/src/engine/daemon-ledger-readers.ts
- src/conductor/test/engine/daemon-death-attribution.test.ts

**Dependencies:** Task 8

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D1 | task | task-1, task-2, task-3 | the persisted record has no heapUsed, heapTotal or external field |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D2 | task | task-2 | record no sample for that pid until five minutes after the recorded sample |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D3 | task | task-3, task-7 | boundary `shutdown` and its own pid |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D4 | task | task-1, task-5 | declares `process_death_attributed` with render true, persist true and otel false |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D5 | task | task-4 | returns `unreadable` with a reason naming which of the three occurred and does not throw |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D6 | task | task-5, task-6 | no `process_death_attributed` event is recorded and the outcome reason equals the one produced before this change |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D7 | task | task-8, task-9 | reads no more than the final 4 MiB and completes |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D8 | no-change | none | The decision records what stays out of scope. No task adds a memory limit, a threshold action, an OpenTelemetry instrument or a fingerprint exclusion. |
| adr-2026-10-15-per-dispatch-engine-pinned-executor#D1 | no-change | none | The executor still runs as a child process of the supervisor. This feature observes the child from outside and does not change how it is launched. |
| adr-2026-10-15-per-dispatch-engine-pinned-executor#D2 | no-change | none | Engine pinning in the work order is not touched. Sampling reads the operating system, so it is independent of the child's engine version. |
| adr-2026-10-15-per-dispatch-engine-pinned-executor#D3 | no-change | none | The work order and the executor protocol gain no field or message. |
| adr-2026-10-15-per-dispatch-engine-pinned-executor#D4 | no-change | none | Samples and attributed deaths are supervisor-origin events on the root bus. The brokered channel is not changed. |
| adr-2026-10-15-per-dispatch-engine-pinned-executor#D5 | task | task-2 | source `executor-child`, boundary `interval`, the child's pid |
| adr-2026-10-15-per-dispatch-engine-pinned-executor#D6 | no-change | none | Executor records and engine-version pins are read, not changed. |
| adr-2026-10-15-per-dispatch-engine-pinned-executor#D7 | no-change | none | Supervisor restart policy is unchanged. A self-restart only gains a shutdown sample before its existing trigger. |
| adr-2026-10-15-per-dispatch-engine-pinned-executor#D8 | no-change | none | The cadence rebuild is not touched. |
| adr-2026-10-15-per-dispatch-engine-pinned-executor#D9 | no-change | none | Per-feature engine version recording and its status display are not touched. |
| adr-2026-10-15-per-dispatch-engine-pinned-executor#D10 | no-change | none | The delivery note of the original spec imposes nothing on this feature. |
