# Process memory samples and death attribution

## Story 1: See executor-child memory while it grows

As an operator, I want every executor-child's memory recorded on the event spine as it grows so that a leak shows up as telemetry before anything is killed.

#### Happy Path
- Given a running executor-child that has no recorded sample, when the supervisor's memory timer ticks, then one `daemon_memory_sample` event is persisted to the daemon ledger carrying source `executor-child`, boundary `interval`, the child's pid, its feature slug and the resident memory the operating system reports for that pid, and carrying no V8 heap fields.
- Given a child whose resident memory differs by at least 10 percent from its last recorded sample, when the next tick reads it, then a new sample for that pid is recorded on that tick.
- Given a child whose resident memory stays within 10 percent of its last recorded sample, when ticks pass, then no sample is recorded for that pid until five minutes after the last recorded one, and one sample is recorded at that point.
- Given the daemon process itself, when the timer ticks under the same recording rule, then a sample is recorded carrying source `daemon`, boundary `interval`, the daemon pid, its resident memory, its V8 heap fields and its control-group path.

#### Negative Paths
- Given a child that has exited since the previous tick, when the timer ticks, then no sample is recorded for that pid and the other running children are still sampled on that tick.
- Given a process whose memory the operating system does not report, when the timer ticks, then no sample is recorded for that process, later ticks still run, and the dispatch that owns the process is not failed or stopped.
- Given a step starts or completes while the timer is running, when the daemon's step-boundary sampler runs, then the daemon's step-boundary sample is recorded with the same fields as before and with source `daemon`.
- Given an executor-child whose resident memory is above the heap-dump threshold while the daemon's is below it, when samples are recorded, then no heap snapshot is written.
- Given a daemon ledger whose newest memory sample is an executor-child sample, when `daemon status` reports the daemon's last memory sample, then it reports the newest daemon-source sample and not the child's.

### Done When
- [ ] A daemon run with two executor-children leaves samples for both children and for the daemon in the daemon ledger, each naming its pid and source.
- [ ] A child whose memory doubles between ticks has a recorded sample for the tick that observed the doubling.

## Story 2: Record why an executor-child died

As an operator, I want an executor-child's unexpected death recorded with its cause so that an out-of-memory kill is named as one.

#### Happy Path
- Given an executor-child exits by SIGKILL that the supervisor did not request and the system journal holds a kernel kill record naming that pid since the child started, when the supervisor observes the exit, then one `process_death_attributed` event is persisted and rendered in the daemon log carrying process `executor-child`, the pid, the feature slug, signal `SIGKILL`, cause `oom-kill`, killer `kernel`, the last resident memory observed for that pid with its time, and the memory figure from the kernel record.
- Given that same confirmed kill, when the dispatch outcome is delivered, then its status is `error` and its reason states that the kernel out-of-memory killer killed the executor and names the last observed resident memory.
- Given an executor-child exits with code 134 or by SIGABRT, when the supervisor observes the exit, then one `process_death_attributed` event is recorded with process `executor-child`, the pid, the slug and cause `heap-exhaustion`, and the outcome reason remains `executor exited from V8 heap exhaustion`.

#### Negative Paths
- Given an unrequested SIGKILL and a readable journal that holds no kill record for that pid since the child started, when the supervisor observes the exit, then the event is recorded with cause `unexplained`, no killer, and the last observed resident memory, and the outcome reason names signal SIGKILL and that no out-of-memory record was found.
- Given an unrequested SIGKILL and a journal that cannot be read because the reader is missing, exits non-zero or exceeds its five-second limit, when the supervisor observes the exit, then the event is recorded with cause `unconfirmed` and the reason the journal was unreadable, and the dispatch outcome is still delivered with status `error`.
- Given the journal holds a kernel kill record naming the same pid dated before the child started, when an unrequested SIGKILL is attributed, then that record is not used and the cause is `unexplained`.
- Given the supervisor itself terminated the child after a failed handshake, a failed record publication or the shutdown drain, when the child exits, then no `process_death_attributed` event is recorded.
- Given a child that exits normally after delivering its outcome, or exits with a non-zero code other than 134 and no signal, when the supervisor observes the exit, then no `process_death_attributed` event is recorded and the existing outcome reason is unchanged.
- Given an unrequested SIGKILL of a child for which no memory was ever observed, when the death is attributed, then the event is recorded without a last-observed memory value and with the cause the journal supports.

### Done When
- [ ] A child killed by a simulated kernel out-of-memory kill leaves one `process_death_attributed` event with cause `oom-kill` in the daemon ledger and one matching line in the daemon log.
- [ ] The same kill with the journal reader unavailable leaves the event with cause `unconfirmed` and the feature's outcome delivered.

## Story 3: Record why the previous daemon died

As an operator, I want a daemon's death recorded when the next daemon starts so that an outage has a cause on the spine without reading the kernel log by hand.

#### Happy Path
- Given the daemon stops on an operator signal, completes a bounded run, or triggers a self-restart for a stale engine, when it shuts down, then it persists one daemon-source sample with boundary `shutdown` and its own pid before it exits or triggers the restart.
- Given the ledger tail's newest daemon-source sample from another pid is an `interval` or step-boundary sample, that pid has at least one `interval` sample, and the system journal holds a kernel kill record naming that pid after that sample's time, when the daemon starts, then before it dispatches any feature it persists and renders one `process_death_attributed` event carrying process `daemon`, that pid, cause `oom-kill`, killer `kernel`, that sample's resident memory and time, and the memory figure from the kernel record.
- Given the same previous daemon and a `systemd-oomd` record, after that sample's time, that it killed the control group named in the previous daemon's samples, when the daemon starts, then the event is recorded with cause `oom-kill` and killer `systemd-oomd`.
- Given the same previous daemon and an exit witness for that pid showing exit code 134 or SIGABRT, when the daemon starts, then the event is recorded with cause `heap-exhaustion` and the witness's signal and code, and the journal is not queried.

#### Negative Paths
- Given the previous daemon's newest sample has boundary `shutdown`, when the daemon starts, then no `process_death_attributed` event is recorded.
- Given the previous daemon died without a shutdown sample and a readable journal holds neither record, when the daemon starts, then the event is recorded with cause `unexplained`, carrying the witness's signal and code when a witness exists, and start continues to dispatch.
- Given the previous daemon died without a shutdown sample and the journal cannot be read, when the daemon starts, then the event is recorded with cause `unconfirmed` and the reason, and start continues to dispatch.
- Given a `process_death_attributed` event for the previous daemon's pid already follows its newest sample in the ledger tail, when a later daemon starts, then no second event is recorded for that pid.
- Given the previous daemon's pid has no `interval` sample in the ledger tail, or the tail holds no daemon-source sample from another pid, when the daemon starts, then no event is recorded and start continues to dispatch.
- Given a daemon ledger larger than 4 MiB, when the start check runs, then it reads no more than the final 4 MiB of the ledger and completes.
- Given a self-restart whose trigger fails so the daemon stays alive, when a later daemon starts after that daemon is killed, then the earlier `shutdown` sample does not suppress the record because a newer sample from that pid follows it.

### Done When
- [ ] A daemon start after a simulated `systemd-oomd` kill of the previous daemon leaves one `process_death_attributed` event with cause `oom-kill` and killer `systemd-oomd` in the daemon ledger and the daemon log.
- [ ] A daemon start after a deliberate stop leaves no such event.

**Status:** Accepted
