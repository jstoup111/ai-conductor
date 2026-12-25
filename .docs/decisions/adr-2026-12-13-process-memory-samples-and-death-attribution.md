# ADR: Supervisor-sampled process memory and journal-backed death attribution

**Date:** 2026-12-13
**Status:** APPROVED
**Source:** jstoup111/ai-conductor#3728, explicit operator decision 2026-12-13 (approach and Tier M)

## Context

On 2026-11-20 the kernel killed a 10.8 GB daemon process and the daemon stayed down for about three hours. On 2026-12-12 the kernel killed two processes of 11.4 GB and 13.7 GB, and `systemd-oomd` then killed the daemon's whole control group of 25 processes; the daemon stayed down for about twelve hours. Neither event left anything on the event spine. The daemon samples only its own memory, at step boundaries. A killed executor-child is reported as `executor exited before outcome (code null, signal SIGKILL)`. The exit witness wrote nothing in either outage, because the wrapper that writes it died with the control group. `.daemon/exit-events.jsonl` holds one record in three months.

PR #3776 removed the cause of the growth. This record decides how the next growth, and the next kill, become visible.

## Options Considered

### Option A: Supervisor samples the operating system; journal confirms kills

The supervisor reads each child's memory from the operating system on a timer and consults the system journal when a process dies unexpectedly. It needs no change to the child or its protocol.

### Option B: Each executor-child samples itself

The child would emit its own `process.memoryUsage()` over the existing event channel. Children run engine builds pinned at dispatch, so a child on an older build would send nothing. The incident's memory was outside the V8 heap, which a child reports less reliably than the operating system does.

### Option C: Record every unexpected kill without confirming the cause

This needs no journal access. Every SIGKILL would read the same, whatever sent it. The operator rejected it: the stated need is to know that a death was an out-of-memory kill.

## Decision

Option A.

### D1 — The supervisor samples process memory from the operating system on one timer

One timer in the daemon process reads the resident memory of every running executor-child and of the daemon itself from the operating system's process table. Each recorded reading is a `daemon_memory_sample` event on the root bus, persisted to the daemon ledger. The variant gains additive fields: `source` (`daemon` or `executor-child`; an absent value means `daemon`), the boundary values `interval` and `shutdown`, an optional peak resident memory, and an optional control-group path. The V8 heap fields become optional and are absent on `executor-child` samples, because the operating system does not report them. A child sample carries the child's pid and its feature slug. The executor-child process and the executor protocol do not change.

A process whose memory cannot be read produces no sample for that tick. A reading is never fabricated, and a failed reading never stops the timer or a dispatch.

The existing step-boundary samples of the daemon keep their fields and cadence. The heap-dump guard still considers only the daemon's own memory. Readers that show "the daemon's last memory sample" select daemon-source samples only.

### D2 — A reading is recorded when it is first seen, has changed by 10 percent, or is five minutes old

The timer ticks every 15 seconds. For each process, a reading is recorded when no sample has been recorded for that pid, when resident memory differs by at least 10 percent from the last recorded sample for that pid, or when five minutes have passed since that sample. Other readings are kept only in memory as the latest observation for the pid. These values are constants, not configuration.

The rule keeps a steady process to twelve samples an hour while a growing process is recorded on every tick that matters. The daemon ledger is not rotated and is already larger than 500 MB, so an every-tick record was rejected.

### D3 — Daemon samples carry the identity that attribution needs, and a deliberate stop is marked

Every daemon-source `interval` sample carries the daemon pid and the daemon's control-group path. When the daemon stops deliberately — an operator signal, a completed bounded run, or a self-restart for a stale engine — it records one daemon-source sample with boundary `shutdown` before it exits or triggers the restart. A daemon that is killed writes no such sample. The newest daemon-source sample for a pid therefore says whether that daemon stopped deliberately.

### D4 — One event records an attributed death

> **Amended 2026-12-19 by #3763:** The running supervisor also emits a distinct `daemon_fatal` event before a reportable non-zero exit. Its sanitized cause survives independently of retrospective memory attribution. D7 remains a memory diagnosis and never replaces this direct cause. The pane wrapper supplies a fresh launch identity shared by the fatal event and its `daemon_exited` witness, preserving the two existing ledger owners.

A new `ConductorEvent` variant, `process_death_attributed`, records the death of a daemon or an executor-child. It carries `process` (`daemon` or `executor-child`), the pid, the feature slug for a child, the exit signal and code when known, `cause`, `killer` when the cause is an out-of-memory kill, the last observed resident memory and its time when known, the memory figure the journal reported when present, and a short reason when the cause is `unconfirmed`.

`cause` is a closed set:

- `oom-kill` — the system journal records that an out-of-memory killer killed this process. `killer` is `kernel` or `systemd-oomd`.
- `heap-exhaustion` — the process aborted on V8 heap exhaustion (exit code 134 or SIGABRT).
- `unexplained` — the journal was read and holds no kill record for this process.
- `unconfirmed` — the journal could not be read, so an out-of-memory kill can be neither confirmed nor ruled out.

The event is emitted on the root bus by the daemon process, persisted to the daemon ledger and rendered in the daemon log. It is registered in the event sink registry with rendering and persistence on, and OpenTelemetry off.

### D5 — The system journal is the evidence, read through one bounded adapter

One adapter queries the system journal for out-of-memory evidence. It recognizes two records:

- a kernel record containing `Killed process <pid> (`, matched on the exact pid, for kills by the kernel in either its global or its control-group form;
- a `systemd-oomd` record that it killed a named control group, matched on the exact control-group path.

Every query is limited to a time window that starts no earlier than the process's own lifetime, so a record about an earlier process that had the same pid is not evidence. The adapter runs the journal reader as a child process with a five-second limit. It returns one of three results: evidence found, no evidence, or unreadable with a reason. A missing journal reader, a non-zero exit, a timeout and a host that has no system journal are all `unreadable`. The adapter never throws into its caller.

### D6 — The supervisor attributes a child's death when it observes the exit

The executor-child adapter attributes a death only when the child exits by SIGKILL that the supervisor did not request, or by V8 heap abort. A termination the supervisor requested — a failed handshake, a failed record publication, or the shutdown drain — records nothing new. For SIGKILL the adapter queries the journal for a kernel kill of that pid since the child started. It then emits `process_death_attributed` with the last observed memory for the pid, and the dispatch's error reason names the cause and that memory. The outcome is delivered whether the journal answers, has nothing, or cannot be read.

### D7 — The next daemon attributes the previous daemon's death from a bounded ledger tail

During start, after it holds the lock and before it dispatches, the daemon reads at most the final 4 MiB of the daemon ledger. It takes the newest daemon-source sample from a pid other than its own as the previous daemon. It records nothing when that sample has boundary `shutdown`, when that pid has no `interval` sample in the tail (an engine older than this decision), when the tail holds no daemon-source sample, or when a `process_death_attributed` event for that pid already follows. Otherwise it reads the exit witness for that pid, and:

- a witness showing exit code 134 or SIGABRT gives `heap-exhaustion`;
- otherwise it queries the journal, from the previous daemon's last sample time, for a kernel kill of that pid and for a `systemd-oomd` kill of the recorded control group, and records `oom-kill`, `unexplained` or `unconfirmed`.

The record carries the witness's signal and code when a witness exists. Start continues in every case. The check never reads the whole ledger.

### D8 — No limit, no threshold action, no OpenTelemetry instrument

This decision adds visibility only. It adds no memory limit on any process, no action when memory crosses a value, and no OpenTelemetry instrument. The boundary fingerprint's exclusion list does not change.

## Consequences

### Positive

- A child that grows is on the spine within one tick of each 10 percent step, with the child's pid and feature.
- A kill by the kernel or by `systemd-oomd` is recorded as such, with the last memory seen before it.
- Children on older pinned engines are covered without a protocol change.

### Negative

- Growth that completes inside one 15-second tick is seen only as a first and last reading.
- A daemon run by hand without the session wrapper, and stopped in a way that skips the shutdown sample, is recorded once as `unexplained` at the next start.
- A process killed by something other than an out-of-memory killer reads `unexplained`. The record still carries the signal and the last memory.
- Out-of-memory kills of a child's own descendants, such as a test worker or a provider process, are not attributed. The child survives them and reports the step's failure as it does today.
- On a host without a readable system journal every unexpected death reads `unconfirmed`.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | The daemon's user can read kernel records in the system journal, and the kernel writes `Killed process <pid> (` for both a global and a control-group out-of-memory kill. Checked 2026-12-13 on the reference host: the 2026-11-20 global kill of pid 1743303 is returned by a journal query, and a live control-group kill of a throwaway process under a 150 MB limit produced `Memory cgroup out of memory: Killed process <pid> (node-MainThread)`. | verified | 95% | yes | A kernel kill would read `unexplained`; the matcher would need another form | n/a |
| A2 | The kernel record is in the journal by the time the parent observes the exit. Measured 2026-12-13: the record was returned by a query issued 20 ms after the parent's wait returned status 137. | verified | 90% | yes | A real kernel kill would read `unexplained` for a child; a short re-query would be needed | n/a |
| A3 | The supervisor can read `/proc/<pid>/status` resident and peak memory for its executor-children. Checked 2026-12-13 against a running executor-child. | verified | 99% | yes | Child samples would need another source | n/a |
| A4 | Every signal the supervisor sends to a child originates in `child-feature-executor.ts`: the bounded TERM-then-KILL termination and the shutdown drain. Read 2026-12-13. | verified | 95% | yes | A supervisor kill would be recorded as a death | n/a |
| A5 | `systemd-oomd` records `Killed <control group> due to memory pressure` in the system journal, readable by the daemon's user. Checked 2026-12-13: the 2026-12-12 kill of the daemon's `tmux-spawn` scope is returned by a journal query. | verified | 95% | yes | A `systemd-oomd` kill of the daemon would read `unexplained` | n/a |
| A6 | A shutdown sample emitted before the daemon exits reaches the ledger on every deliberate stop path. The persister appends synchronously, but not every exit path was traced. | inferred | 85% | no | One false `unexplained` record at the next start | n/a |
| A7 | The daemon's control group does not change during its life, so the path in its samples is the path `systemd-oomd` names. | inferred | 90% | no | A `systemd-oomd` kill of the daemon would read `unexplained` | n/a |
