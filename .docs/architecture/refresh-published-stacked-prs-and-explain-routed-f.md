# Components and sequences for routed publication

**Last updated:** 2026-12-25
**Scope:** #3269. Existing Git and GitHub boundaries, active stack only.

## Diagram

```mermaid
graph LR
  O[Operator or audit] --> A[Admission and placement guards]
  A --> H[Owning host repair]
  H --> X[Exit or journal recovery]
  X --> R[(Local Git refs and receipts)]
  R --> D[Daemon reopen]
  D --> V[Existing gates]
  V --> F[FINISH]
  F --> U[Guarded member update]
  U --> G[Remote Git]
  F --> C[Changed review targets]
  C --> B[Guarded GitHub operations]
  B --> P[Member pull requests]
  F --> R
  U --> E[Existing event spine]
  C --> E
```

```mermaid
sequenceDiagram
  participant R as Routing
  participant X as Restack or recovery
  participant G as Local refs
  participant F as FINISH
  R->>R: Verify eligibility, ownership and published tips
  R->>X: Verified routed exit
  alt Conflict or unsafe evidence
    X-->>R: Halt before publication
  else Valid application
    X->>G: Commit route and refresh evidence atomically
    R->>F: Return through required leaf gates
  end
```

```mermaid
sequenceDiagram
  participant F as FINISH
  participant L as Evidence
  participant R as Remote Git
  F->>L: Check durable eligibility and pending intents
  loop Parent through leaf
    F->>R: Compare all remote tips
    alt Receipt covers target
      F->>L: Recover proved success and audit once
    else Diverged or uncertain
      F-->>F: Stop before next effect
    else Verified update
      F->>R: Push with exact lease
      F->>L: Record receipt and audit
    end
  end
```

```mermaid
sequenceDiagram
  participant F as FINISH
  participant L as Evidence
  participant G as Guarded GitHub
  F->>L: Read outstanding explanations after stack verification
  loop Affected reviewers
    F->>G: Check target and existing marker
    alt Known absent with no ambiguous prior attempt
      F->>G: Create explanation
    else Already posted
      G-->>F: Adopt verified comment
    else Uncertain
      F-->>F: Preserve pending work and halt
    end
    F->>L: Reconcile proved success and emit audit once
  end
  F->>F: Complete only with no remaining obligations
```

## Legend
A halt terminates the current path. The leaf host settles directly with the same local evidence rules. Git refs authorize work. Events report completed effects and cannot authorize another write.

## Change Log
| Date | Change | Reason |
|---|---|---|
| 2026-12-25 | Record the guarded update and retry paths | Protect reviewed changes across restacks |
