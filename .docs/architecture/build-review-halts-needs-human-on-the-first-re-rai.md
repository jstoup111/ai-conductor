# Sequence for a partially repaired open case

**Last updated:** 2026-12-16  
**Scope:** #3519, build review after a charged repair. Resolved cases retain their existing route.

## Diagram

```mermaid
sequenceDiagram
    participant J as Remediation judge
    participant C as Review coordinator
    participant S as Reconciler and case store
    participant B as Action effects and BUILD
    participant E as Event spine
    J->>C: Bind an attempted open action and explain the remaining defect
    C->>C: Validate the declaration and ordinary admission
    alt Repeat or no narrowing declaration
        C->>E: Already attempted halt with recovery
    else Three applied attempts in combined ancestry
        C->>E: Recurrence limit halt with recovery
    else Explicit narrower remainder
        C->>S: Transfer only accounted work under the store lease
        alt Conflicting owner or incomplete coverage
            S-->>C: Refuse without a partial transfer
        else Valid transfer or replay
            S->>S: Resolve predecessor by transfer and reserve one linked successor atomically
            S-->>C: Stable successor and effect identities
            C->>B: Use ordinary charge and work order publication
            alt Applied
                B-->>C: Applied successor effect
                C->>E: Grant with both case IDs and total attempt number
            else Refused or interrupted
                B-->>C: Ordinary failure or recovery without a false grant
            end
        end
    end
```

## Legend

The judge identifies what was fixed and what remains. The engine verifies scope, authority, ownership and limits. A transfer preserves prior evidence and confers no operator approval. The first applied repair counts as attempt one.

## Change Log

| Date | Change | Reason |
|---|---|---|
| 2026-12-16 | Added open-case transfer and recovery paths | #3519 |
