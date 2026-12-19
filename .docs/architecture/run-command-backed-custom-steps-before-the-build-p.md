# Sequence: BUILD completion in ai-conductor

**Last updated:** 2026-12-19
**Scope:** Current normal and exhausted routes at 763c9e3bcd

## Diagram

```mermaid
sequenceDiagram
    participant B as BUILD
    participant C as Conductor
    participant P as Project pre-check
    alt Normal completion
        B->>C: Tasks resolved, clean tree, simplify and nudge clear
    else Exhausted attempts
        B->>C: Commit movement, clean tree and simplify clear
    end
    opt Configured and no cached success for HEAD
        C->>P: Execute static commands
        P-->>C: Success or first failure
    end
    C-->>B: Allow completion or return failure
```

## Legend
Both arrows into Conductor reach the same pre-check method. Verified 100% by reading artifacts.ts and conductor.ts. Project commands here are static checks.

## Change Log
| Date | Change | Reason |
|---|---|---|
| 2026-12-19 | Capture current sequence | Locate the shared point before validation |
