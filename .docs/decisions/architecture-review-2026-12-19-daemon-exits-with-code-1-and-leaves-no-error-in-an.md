# Architecture Review: Explain supervisor exits

**Date:** 2026-12-19

**Inputs reviewed:** FR-1 through FR-5, operator-approved option A for #3763

**Verdict:** APPROVED

## Feasibility
Verified 99% on main. In daemon-cli.ts the lock precedes openDaemonLog, root persistence starts later and ends before log closure. The existing emitter invokes handlers before awaiting, and EventPersister appends synchronously. Arm a dedicated fatal subscription on the root emitter immediately after successful ownership. Keep it through lock release and exclude it from the ordinary daemon subscription to avoid duplicates. Use the existing persister and a separate synchronous log append so a failing destination cannot suppress the other. Avoid delaying termination for pending work.

## Alignment
Reuse the approved supervisor hosting D9–10 and process memory attribution D4 (amended) and D7. The wrapper remains sole owner of its existing sibling ledger. A UUID generated per wrapped launch in the command builder binds the child and witness via their inherited environment without adding a flag or a separate process. Headless runs generate their own UUID. PID alone is reusable. Postmortem memory attribution remains independent and cannot overwrite history.

## Wiring Surface
- src/conductor/src/daemon-cli.ts arms and disposes a reporter in engine/daemon-fatal.ts for owned runs. Report rejected daemon execution, runtime faults, forced drain and headless failures before release. Restore hooks on completion.
- src/conductor/src/types/events.ts and engine/event-sinks.ts register daemon_fatal for persistence. engine/event-persister.ts delivers it once on the root bus. Record a bounded, redacted message, stack when available, launch ID, PID, failure class and time. No tracing or buffered rendering.
- engine/daemon-tmux.ts supplies launch identity. engine/daemon-exit-witness.ts preserves it on daemon_exited. engine/daemon-ledger-readers.ts validates records and engine/daemon-observe-cli.ts shows the latest historical failure independently of liveness. Engine paths are relative to src/conductor/src.

## Risks
Protect against recursive errors, unprintable rejections, duplicate termination notifications, inherited identifiers and invalid records. Test synchronous visibility before release and no listener leaks. The waived pre-lock window includes refused launches. Retain existing memory attribution for external kills. No assumption about the November cause.

## ADRs Created
None. Extend existing D4 in place. No new channel or writer. Advisory scan found shared event types with review work and status files with budget work. No conflicting ownership.
