# Process memory samples and death attribution

**Last updated:** 2026-12-13
**Scope:** Proposed memory sampling and death attribution for the daemon and its executor-children in #3728.

```mermaid
sequenceDiagram
    participant T as Supervisor memory timer
    participant OS as Operating system process table
    participant C as Executor-child adapter
    participant J as System journal
    participant B as Root event bus
    participant L as Daemon ledger and daemon log
    participant N as Next daemon start

    loop Every tick
        T->>C: List running children
        T->>OS: Read resident memory for each child and for the daemon
        T->>B: daemon_memory_sample when first seen, changed by 10 percent, or 5 minutes old
        B->>L: Persist sample
    end

    alt Child exits by a kill the supervisor did not send, or by heap abort
        C->>T: Last observed memory for the pid
        C->>J: Bounded query for a kernel kill line naming the pid
        J-->>C: Kill line, no line, or unreadable
        C->>B: process_death_attributed for the child
        B->>L: Persist and render
        C->>B: Dispatch outcome reason names the cause
    else Supervisor requested the termination
        C->>B: Existing outcome only
    end

    alt Daemon stops deliberately or restarts itself
        T->>B: Daemon sample with boundary shutdown
    else Daemon is killed
        Note over T,L: No shutdown sample is written
    end

    N->>L: Read a bounded tail for the previous daemon's newest sample
    alt Newest sample is not a shutdown sample and no death is recorded yet
        N->>J: Bounded query for a kernel kill of the pid or a systemd-oomd kill of its control group
        J-->>N: Evidence, no evidence, or unreadable
        N->>B: process_death_attributed for the previous daemon
        B->>L: Persist and render
    else Deliberate stop, already recorded, or no timer sample
        N->>N: Record nothing
    end
```

The supervisor owns sampling. It reads memory from the operating system, so a child running an older pinned engine is sampled the same way as a current one, and memory outside the V8 heap is counted. The executor-child and the child protocol are unchanged.

The system journal is the only source that can confirm an out-of-memory kill. Two killers exist on the reference host. The kernel names the killed pid. `systemd-oomd` names the control group it killed, which is why daemon samples carry the daemon's control-group path. Both queries are bounded, and an unreadable journal yields `unconfirmed`.

The previous daemon cannot report its own death. The next daemon reads the tail of the daemon ledger, which is the spine's own record, to learn the previous daemon's pid, control group, last observed memory and whether it stopped deliberately.

## Change log

2026-12-13 — Added the proposed sampling and attribution flow for #3728.
