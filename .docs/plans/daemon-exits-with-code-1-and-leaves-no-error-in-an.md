# Implementation Plan: Explain supervisor exits

**Date:** 2026-12-19
**Design:** .docs/specs/2026-12-19-daemon-exits-with-code-1-and-leaves-no-error-in-an.md
**Stories:** .docs/stories/daemon-exits-with-code-1-and-leaves-no-error-in-an.md
**Conflict check:** Clean as of 2026-12-19

## Summary
Six tasks in one PR preserve the first supervisor fault and expose it after restart.

## Technical Approach
Keep one root emitter across the ownership window. A fatal record describes the direct failure independently of retrospective memory evidence. The wrapper shares a fresh launch identity with its child and witness. Status shows history separately from the current row. Operator approved exclusion of pre-lock failures from all three outcomes. Use temporary ledgers, injected runtime and fake external boundaries. No real tmux or third-party calls.

## Prerequisites
Existing daemon witness and memory attribution are on main.

## Tasks

### Task 1: Persist one sanitized diagnosis
**Story:** Story 1
**Type:** infrastructure

**Steps:**
1. Add scoped failing tests for the checks below. Verify RED.
2. Add daemon_fatal to ConductorEvent with PID, UUID launchId, failure kind, message and optional stack. Register persistence only. Create the reporter in daemon-fatal.ts. Subscribe specifically on the root bus and exclude this event from ordinary startDaemonEventPersistence to avoid duplicates. Use EventPersister.persistDurably whose synchronous prefix appends before returning. Append timestamped JSON as one line to daemon.log independently with appendFileSync. Gate on first invocation before formatting. Use redactSafetyText before clipping, strip controls and use safe fallback for throwing getters or non-Error rejections.
3. Verify GREEN with scoped selectors and commit the behavior with its tests.

**Done when:**
- [test] The daemon-fatal reporter emits one daemon_fatal and one matching log diagnosis synchronously even with normal persistence active. Oversized credential-bearing messages and stacks in each destination mask tokens and passwords, remove terminal controls and fit 1024 and 8192 UTF-8 bytes respectively.
- [test] A throwing getter still produces a bounded failure class in both destinations. A second report leaves the original unchanged.

**Files likely touched:**
- src/conductor/src/types/events.ts
- src/conductor/src/engine/event-sinks.ts
- src/conductor/src/engine/event-persister.ts
- src/conductor/src/engine/daemon-fatal.ts
- src/conductor/test/engine/daemon-fatal.test.ts

**Dependencies:** none

### Task 2: Capture failures throughout ownership
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Add scoped failing tests for the checks below. Verify RED.
2. Arm the reporter on the root emitter immediately after successful holdLock, before opening the log. Move root emitter construction earlier without moving unrelated subscribers. Catch owned execution rejection and rethrow after recording. Use scoped uncaughtExceptionMonitor and unhandledRejection handling with failure termination, plus an exit-code fallback before the exit release backstop. Remove handlers and subscriptions on every return or throw, including finite runs. Avoid logging raw errors through duplicate console paths. Inject the process boundary, verify a harmless call reaches the mock first and never fire real process events.
3. Verify GREEN with scoped selectors and commit the behavior with its tests.

**Done when:**
- [test] Through runDaemonMode, an owned execution rejection, uncaught exception and unhandled rejection each synchronously write the first message and available stack once to event history and daemon log before non-zero termination, including a rejection while opening the log.
- [test] Through runDaemonMode with either destination individually failing, the surviving destination receives the diagnosis and termination retains the original failure code.
- [test] A refused launch before ownership and normal shutdown produce no fatal record, preserve existing diagnostics and outcomes and leave no added process listeners.

**Files likely touched:**
- src/conductor/src/daemon-cli.ts
- src/conductor/src/engine/daemon-fatal.ts
- src/conductor/test/engine/daemon-cli-fatal.test.ts

**Dependencies:** Task 1

### Task 3: Record deliberate failure exits before release
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Add scoped failing tests for the checks below. Verify RED.
2. Pass the owned reporter into the stale restart requester. Report headless relink and marker exceptions before shutdown sampling and lock release. In onForceRelease report the drain timeout before releaseBackstop. Retain recoverable hosted handling. Use mocked process and timers with real requester wiring and injected failing adapters.
3. Verify GREEN with scoped selectors and commit the behavior with its tests.

**Done when:**
- [test] Through runDaemonMode headless relink failure and marker write failure each leave exactly one fatal event and one matching log diagnosis with error and available stack before lock release and exit 1. Forced drain expiry does the same with the timeout condition before release and exit 1.
- [test] A recoverable hosted restart failure returns fired false, retains the lock and original diagnostics and writes no fatal record.

**Files likely touched:**
- src/conductor/src/daemon-cli.ts
- src/conductor/test/engine/daemon-cli-restart-requester.test.ts
- src/conductor/test/engine/daemon-cli-teardown-timeout-wiring.test.ts

**Dependencies:** Task 2

### Task 4: Carry launch identity across the wrapper
**Story:** Story 2
**Type:** happy-path

**Steps:**
1. Add scoped failing tests for the checks below. Verify RED.
2. Generate a fresh randomUUID for each buildDaemonExitWitnessCommand invocation. Export it inside the quoted wrapper as AI_CONDUCTOR_DAEMON_LAUNCH_ID for both child and witness. Read once in daemon mode and remove from child inheritance. Headless runs generate their own ID. Validate UUID at the witness boundary. Add optional launchId to daemon_exited and propagate through dispatchDaemonExitWitness without changing CLI or status handling. Exercise the generated wrapper locally with fixture executables and real witness dispatch via an injected launcher seam, no real tmux or project daemon.
3. Verify GREEN with scoped selectors and commit the behavior with its tests.

**Done when:**
- [test] The generated wrapper running a failing fixture child records exactly one daemon_exited in the witness ledger with PID, timestamp, original status and the same unique launchId as the child reporter's daemon_fatal, then exits with the child status.
- [test] Two launches get distinct IDs. A missing or malformed ID leaves legacy witness fields intact without a fabricated reference.

**Files likely touched:**
- src/conductor/src/types/events.ts
- src/conductor/src/engine/daemon-tmux.ts
- src/conductor/src/engine/daemon-exit-witness.ts
- src/conductor/src/daemon-cli.ts
- src/conductor/test/engine/daemon-exit-witness.test.ts

**Dependencies:** Task 3

### Task 5: Validate and associate evidence
**Story:** Story 2
**Type:** negative-path

**Steps:**
1. Add scoped failing tests for the checks below. Verify RED.
2. Extend DaemonTimelineRecord with validated fatal records. Retain valid legacy rows and skipped counts. Match only one valid fatal to one non-zero witness with identical launchId and PID. Reject duplicated identifiers, missing IDs, inconsistent time order and unrelated evidence without hiding the independent fatal history. Preserve valid history if the witness file is unavailable.
3. Verify GREEN with scoped selectors and commit the behavior with its tests.

**Done when:**
- [test] readDaemonTimeline resolves one matching witness to its exact fatal diagnosis using PID and UUID.
- [test] Absent, mismatched, ambiguous or reused PID evidence never links a cause on PID alone. Existing witness PID, code, signal and time remain readable.
- [test] An unreadable witness ledger leaves valid fatal history available.

**Files likely touched:**
- src/conductor/src/engine/daemon-ledger-readers.ts
- src/conductor/test/engine/daemon-ledger-readers.test.ts

**Dependencies:** Task 4

### Task 6: Show history separately from health
**Story:** Story 3
**Type:** happy-path

**Steps:**
1. Add scoped failing tests for the checks below. Verify RED.
2. Use readDaemonTimeline in runDaemonStatus. Render a separate Last supervisor failure line ordered by valid timestamp, tie broken by append order. Include matched witness details when unique. Keep existing row, unknown-exit behavior, external attribution and memory rendering. Sanitize at read time too. Document ownership limits and interpretation in README, CLI reference and daemon guide.
3. Verify GREEN with scoped selectors and commit the behavior with its tests.

**Done when:**
- [test] runDaemonStatus before and after restart prints a distinct history line with the newest valid fatal reason, PID and timestamp among several failures, even without a witness. It preserves live health and memory, with no current exit cause on a healthy row.
- [test] With malformed records or only an external kill runDaemonStatus invents no fatal reason, preserves existing witness exit and memory information and leaves retrospective memory attribution intact.
- [test] A matching witness adds its exit code to history. An unrelated witness never supplies a code to that line.

**Files likely touched:**
- src/conductor/src/engine/daemon-observe-cli.ts
- src/conductor/test/engine/daemon-observe-cli.test.ts
- README.md
- docs/reference/cli.md
- docs/guides/running-the-daemon.md

**Dependencies:** Task 5

## Integration Points
Tasks 2 and 3 own runtime and explicit failure wiring respectively. Task 4 owns the wrapper boundary, task 5 owns timeline resolution and task 6 owns status output.

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D1 | no-change | none | Memory collection retains its existing timer and source. |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D2 | no-change | none | Sampling thresholds and first observations remain unchanged. |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D3 | no-change | none | The shutdown sample remains separate and unchanged, including on headless restart paths. |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D4 | task | task-1, task-2, task-3, task-4, task-5, task-6 | the same unique launchId as the child reporter's daemon_fatal |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D5 | no-change | none | No changes to journal selection or limits. |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D6 | no-change | none | Child termination attribution remains independent of supervisor faults. |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D7 | no-change | none | The bounded predecessor scan still diagnoses memory independently. Historical status reads direct faults without replacing this scan. |
| adr-2026-12-13-process-memory-samples-and-death-attribution#D8 | no-change | none | No new thresholds, limits, tracing instruments or fingerprint changes. |

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given an owned supervisor, when headless relink or marker writing fails or forced drain expires, then one fatal event and one matching log diagnosis contain the error and available stack or timeout condition before release and exit 1. | 3 | "Through runDaemonMode headless relink failure and marker write failure each leave exactly one fatal event and one matching log diagnosis with error and available stack before lock release and exit 1. Forced drain expiry does the same with the timeout condition before release and exit 1." | diff-local |
| Story 1 happy: Given an owned supervisor, when daemon execution rejects, an uncaught exception occurs or a promise rejection goes unhandled, then both destinations synchronously record the first message and available stack once before non-zero termination. | 2 | "Through runDaemonMode, an owned execution rejection, uncaught exception and unhandled rejection each synchronously write the first message and available stack once to event history and daemon log before non-zero termination, including a rejection while opening the log." | diff-local |
| Story 1 negative: Given a rejected launch, normal shutdown or recoverable hosted restart failure, when control returns or exits, then no fatal record appears and original diagnostics and outcomes remain. | 2, 3 | "A refused launch before ownership and normal shutdown produce no fatal record, preserve existing diagnostics and outcomes and leave no added process listeners." | diff-local |
| Story 1 negative: Given one unavailable destination, when reporting a fatal error, then the other destination receives the diagnosis and the original failure exit remains. | 2 | "Through runDaemonMode with either destination individually failing, the surviving destination receives the diagnosis and termination retains the original failure code." | diff-local |
| Story 1 negative: Given an oversized credential-bearing error, when reported, then each recorded diagnosis masks credentials, removes terminal controls and bounds message and stack. | 1 | "The daemon-fatal reporter emits one daemon_fatal and one matching log diagnosis synchronously even with normal persistence active. Oversized credential-bearing messages and stacks in each destination mask tokens and passwords, remove terminal controls and fit 1024 and 8192 UTF-8 bytes respectively." | diff-local |
| Story 2 happy: Given a wrapped launch with a recorded fatal event, when its child fails, then exactly one exit witness retains PID, time and status and references the same unique launch. | 4 | "The generated wrapper running a failing fixture child records exactly one daemon_exited in the witness ledger with PID, timestamp, original status and the same unique launchId as the child reporter's daemon_fatal, then exits with the child status." | diff-local |
| Story 2 negative: Given absent, mismatched or ambiguous launch evidence, when reading the witness, then no fatal cause is linked by PID alone and legacy exit details remain readable. | 5 | "Absent, mismatched, ambiguous or reused PID evidence never links a cause on PID alone. Existing witness PID, code, signal and time remain readable." | diff-local |
| Story 3 happy: Given multiple supervisor failures, when status runs before or after restart, then a distinct history line shows the newest valid fatal reason, PID and time even without a witness while preserving current health and memory. | 6 | "runDaemonStatus before and after restart prints a distinct history line with the newest valid fatal reason, PID and timestamp among several failures, even without a witness. It preserves live health and memory, with no current exit cause on a healthy row." | diff-local |
| Story 3 negative: Given malformed records or only an external kill, when status runs, then no invented fatal reason appears and existing exit and memory attribution remain intact. | 6 | "With malformed records or only an external kill runDaemonStatus invents no fatal reason, preserves existing witness exit and memory information and leaves retrospective memory attribution intact." | diff-local |
