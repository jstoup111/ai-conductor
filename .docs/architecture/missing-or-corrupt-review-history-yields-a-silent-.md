# Review history admission and recovery

## Diagram

```mermaid
flowchart TD
  F[New feature identity] --> R[(Gate authority in Git refs)]
  R --> C[Check before dispatch and reuse]
  P[PRD laps and widening decisions] --> C
  A[Pending findings and route records] --> C
  C -->|verified first or known history| D[Existing bounded projection]
  C -->|unavailable| H[Named needs-human halt]
  H --> O[Operator restores obligations and requests restart]
  O --> V{Authority verified and current?}
  V -->|no| H
  V -->|yes| R
  D --> J[Fresh reviewer]
  J --> W[Existing verdict and remediation writers]
  W --> R
  H --> E[Conductor event spine]
  V --> E
```

## Legend

The ref holds admission authority and commitments to required evidence. It contains no backup copies. Only a verified restart authorizes omitting historical review context. Recovery returns through admission and requires a fresh review.

## Change Log

2026-12-19 — Initial design for #3128.
