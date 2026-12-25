# Components and sequence for accepted restack results

**Last updated:** 2026-12-25
**Scope:** #3599 covers both ways of accepting a resolved child and both ways to enter replay.

## Components

```mermaid
flowchart TD
    X[Restack executor] --> A[Shared resolution acceptance]
    Y[Journal recovery] --> A
    A --> G[(Git evidence and commit pins per feature and child)]
    A --> P[Current operator answer]
    A -->|miss| R[Existing replay and bounded resolver]
    R --> V[Ownership and rewrite checks]
    P --> V
    G -->|verified hit| V
    V -->|accepted| S[Persist before advancing]
    S --> G
    S --> J[Journal and atomic stack movement]
    J -->|abort| H[Remove staging refs and retain accepted work]
    J -->|applied| C[Retire consumed evidence by expected value]
    S -.-> E[Existing emitter and event persister]
    A -.-> E
```

## Sequence

```mermaid
sequenceDiagram
    participant L as Replay or recovery
    participant G as Git evidence
    participant R as Resolver
    participant B as Event spine
    L->>R: Resolve child 4
    R-->>L: Candidate
    L->>G: Validate and retain child 4 before child 5
    L->>G: Abort on child 5 and clean transient state
    L->>G: New operation reads child 4 evidence
    alt Valid inputs with matching parent
        G-->>L: Same accepted tip and rewrite evidence
        L->>B: Reused child 4
    else Changed input
        L->>B: Identify child 4 and changed field
        L->>R: Ordinary resolution if replay still conflicts
        R-->>L: New candidate for validation
    end
    L->>G: Validate remaining children and move stack atomically
    L->>G: Retire consumed evidence after application
```

## Legend

Solid edges represent calls and authoritative state. Dotted edges carry observations. Explicit operator tips retain halt-record normalization. Automatic matches require exact context. Validation refusals follow existing halt paths.

## Change log

2026-12-25 — Separate recovery from broader deterministic resolution and spend reporting.
