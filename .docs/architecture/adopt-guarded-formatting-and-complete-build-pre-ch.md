# Sequence: Guarded formatting in ai-conductor

**Last updated:** 2026-12-25
**Scope:** Existing common BUILD completion path and planned verified comparison context

## Diagram

```mermaid
sequenceDiagram
    participant B as BUILD
    participant C as Conductor
    participant G as Guarded commands
    participant F as Local formatter
    participant V as Static validation
    B->>C: Normal or exhausted completion after floors
    C->>C: Resolve feature base or active parent
    break Unverified scope
        C-->>B: Block before edits
    end
    opt No matching successful validation
        C->>G: Require matching frozen base
        G->>F: Prepare proposed changes in memory
        alt Parse failure
            F-->>G: Unchanged, defer errors to static check
        else Parse success
            F-->>G: Write changed regular files
            G->>G: Verify and commit only permitted changes
        end
        break Unsafe or failed command
            G-->>B: Preserve existing stop and recovery
        end
        C->>V: Check final revision with same base
        V-->>C: Format and both type results
    end
    C-->>B: Advance or return failure under existing limits
```

## Legend
The local formatter belongs only to this project. Projects without guarded commands keep their ordinary pre-check path. Command outcomes remain on the event spine.

## Change Log
| Date | Change | Reason |
|---|---|---|
| 2026-12-25 | Document both completion routes and failure branches | Verified comparison and independent validation |
