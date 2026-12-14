# Architecture review for process memory samples and death attribution

**Date:** 2026-12-13
**Inputs reviewed:** Approved technical track, `.docs/architecture/record-executor-child-memory-growth-and-oom-kills-.md`, and the operator's approach decision for #3728
**Verdict:** APPROVED (lightweight review — Tier M, technical track)

## Feasibility

| Check | Result |
| --- | --- |
| Reading child memory | Verified. `/proc/<pid>/status` gives resident and peak memory for a running executor-child to the supervisor's user. The repository already reads `/proc/<pid>/cmdline` in `executor-records.ts` and `/proc/<pid>/stat` in `feature-dispatch-lease.ts`. |
| Enumerating children | Verified. `createChildProcessFeatureExecutor` in `child-feature-executor.ts` holds every live child and its work order in one `running` set. |
| Telling a supervisor kill from another kill | Verified. Every signal the supervisor sends a child is sent in `child-feature-executor.ts`: the TERM-then-KILL termination and the shutdown drain. |
| Confirming a kernel kill | Verified on the reference host on 2026-12-13. A journal query by the daemon's user returns the 2026-11-20 kill line. A live control-group kill of a throwaway process was returned 20 ms after its parent saw status 137. |
| Confirming a `systemd-oomd` kill | Verified. The 2026-12-12 kill of the daemon's own scope is in the journal as `Killed <control group> due to memory pressure`, readable by the daemon's user. The kernel wrote no kill line for it, so the kernel record alone would have missed this outage. |
| Reading the ledger at start | The daemon ledger is 564 MB and a whole-file read already fails with Node's maximum string length. The start check must read a bounded tail. The decision fixes the bound at 4 MiB. |
| Durable shutdown mark | `EventPersister` appends synchronously. The self-restart path calls its trigger and then exits, so the mark must be recorded before the trigger. |

## Alignment

- **Event spine.** Samples and attributed deaths are occurrences. They are `ConductorEvent` variants emitted on the root bus by the daemon process and persisted by the existing daemon persister. No sidecar, second ledger or new reader path is added. The start check reads the daemon ledger, which is the spine's own record, in the spine's schema. The journal reader is a process boundary for evidence, not a channel: nothing is written outside the spine. The timer observes operating-system state that has no bus of its own and turns each observation into a spine event.
- **Exit witness.** `adr-2026-06-29-daemon-supervisor-port-and-attachable-hosting` D9 and D10 are unchanged. The wrapper still owns `.daemon/exit-events.jsonl`. The start check reads a witness when one exists and does not depend on one. The 2026-09-22 review accepted that the witness cannot tell an out-of-memory kill from another SIGKILL because the wrapper has no journal access; the daemon process has that access, and this design uses it.
- **Pinned executor.** `adr-2026-10-15-per-dispatch-engine-pinned-executor` D5 said the sampler measures only the supervisor. It is amended in this change set. D4's rule that telemetry stays on the spine is honored: child samples are supervisor-origin events.
- **Machinery over prompt.** Everything is engine code. No skill or instruction text changes.
- **Release gate.** No settings schema, hook wiring, skill symlink or CLI surface changes. The new event variant and the additive sample fields are internal.

## Wiring Surface

| New or changed surface | Reached in production from |
| --- | --- |
| Timer samples of children and the daemon on `daemon_memory_sample` | The continuous daemon's start sequence in `daemon-cli.ts`, beside the existing memory sampler, using the child executor's live children. |
| `shutdown` sample | The daemon's operator-signal handler, its bounded-run completion and its stale-engine self-restart, all in `daemon-cli.ts`. |
| Child death attribution and the outcome reason | The child exit handler of the production child executor, on every daemon dispatch. |
| Previous-daemon attribution | The daemon start sequence, after the lock is held and before the backlog scan. |
| Journal evidence adapter | Called by the two attribution sites above. Its default runs the host's journal reader. |
| `process_death_attributed` rendering | The daemon log renderer through the event sink registry. |
| Daemon-source filter | `daemon status` through the daemon ledger readers. |

## Risks

| Risk | Type | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| Samples enlarge an unrotated ledger | Performance | Medium | Low | Record on first sight, 10 percent change or five-minute age only |
| A journal query stalls child settlement or daemon start | Technical | Low | Medium | Five-second limit; `unconfirmed` on timeout |
| A stale journal record about a reused pid is taken as evidence | Technical | Low | Medium | Every query is limited to the process's own lifetime |
| A deliberate stop skips the shutdown sample | Technical | Medium | Low | One false `unexplained` record; accepted in the decision's consequences |
| Tests spawn the real journal reader | Technical | Medium | Medium | The adapter takes an injected process runner; no test runs the host reader |

The overlap scan found open build #3767 and open build #3751 touching `child-feature-executor.ts` and `executor-child-runtime.ts`. This design does not change the child, the protocol or the OpenTelemetry path those builds rewrite. The shared file is a rebase overlap, not a dependency.

## ADRs created

`adr-2026-12-13-process-memory-samples-and-death-attribution.md` (APPROVED). `adr-2026-10-15-per-dispatch-engine-pinned-executor.md` D5 amended.
