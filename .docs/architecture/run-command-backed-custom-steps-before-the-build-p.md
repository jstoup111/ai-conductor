# Sequence: BUILD completion in ai-conductor

**Last updated:** 2026-12-19
**Scope:** Planned normal and exhausted routes

## Diagram

```mermaid
sequenceDiagram
    participant B as BUILD
    participant C as Conductor
    participant W as Active worktree
    participant P as Project pre-check
    alt Normal completion
        B->>C: Tasks resolved, clean tree, simplify and nudge clear
    else Exhausted attempts
        B->>C: Commit movement, clean tree and simplify clear
    end
    opt Configured and no cached success for HEAD
        loop Each configured entry
            C->>W: Claim durable guard and run command
            W-->>C: Exit and visible changes
            break Unsafe or interrupted
                C->>B: Preserve edits and require authorized cleanup
            end
            break Clean failure
                C->>B: Release guard and retry or halt
            end
            C->>W: Commit only authorized scoped edits and release guard
        end
        C->>P: Execute static commands on final HEAD
        P-->>C: Success or first failure
    end
    C-->>B: Allow completion or return failure
```

## Legend
Both arrows into Conductor reach the same pre-check method. Verified 100% by reading artifacts.ts and conductor.ts. The planned worktree interaction precedes static checks.

## Change Log
| Date | Change | Reason |
|---|---|---|
| 2026-12-19 | Capture current sequence | Locate the shared point before validation |
| 2026-12-19 | Add guarded command flow | Reflect planned execution and recovery |
