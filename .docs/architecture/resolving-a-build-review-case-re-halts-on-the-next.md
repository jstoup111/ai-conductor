# Resuming build review after a repeat halt

## Diagram

```mermaid
flowchart LR
 Operator -->|resolve and clear| CLI
 CLI --> Store[(Scoped case store)]
 CLI --> Spine[(Event spine)]
 subgraph Conductor
 Aggregate --> Coordinator
 Coordinator --> Judge[Existing remediate provider]
 Judge -->|Validated graph| Coordinator
 Coordinator -->|Recheck under lease| Store
 Coordinator -->|Every blocker and preview| Halt
 Coordinator -->|Eligible actions only| Effects
 Effects --> Order[(Work order)]
 Order --> BUILD
 end
 Halt --> Operator
 Effects --> Spine
 Coordinator --> Spine
```

## Sequence

```mermaid
sequenceDiagram
 participant O as Operator
 participant C as Coordinator
 participant J as Remediate
 participant S as Case store
 participant B as BUILD
 C->>J: Complete lap and prior attempts
 J-->>C: Cases and per-repair prerequisites
 C->>S: Link blockers and retain validated proposals
 C-->>O: All blockers and predicted progress
 O->>S: Resolve A and authorize clearance
 C->>S: Validate current authority and remaining B
 alt Independent work
 C->>B: Publish and dispatch eligible order once
 else Only dependent work
 C-->>O: Still blocked by B
 else All cases resolved
 C->>C: Apply ordinary remaining gates
 end
```

## Legend

The case store owns decisions and outstanding obligations for one feature or child. The spine records occurrences. Each repair references prerequisite cases in the same adjudication. No database or external service is introduced.

## Change Log

2026-12-24 initial design for #3732.
