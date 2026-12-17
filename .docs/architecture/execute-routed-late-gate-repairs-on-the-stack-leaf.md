# Components and sequence for stacked audit repairs

**Last updated:** 2026-12-17  
**Scope:** #3653 within the existing conductor process. Git provides branches and history. Providers run existing gates. Deployment, services and database schema stay unchanged.

## Diagram

```mermaid
flowchart LR
  C[Project config] --> A[Audit admission]
  A --> R[(Round and host records)]
  R --> X[Cursor and execution resolver]
  X --> H[Conductor host region]
  H --> G[Git leaf checkout and commit guard]
  H --> S[Child gate state]
  G --> E[Routed exit]
  S --> E
  E --> R
  R --> P[Prepublication check]
  P -->|clear| F[Existing stack finish]
  P -->|deferred or uncertain| B[Stop with round and owner]
```

## Admission, resume and exit

```mermaid
sequenceDiagram
  participant A as Router
  participant R as Round store
  participant C as Conductor
  participant G as Git
  A->>R: Freeze execution, hosts and owners
  loop Each admitted host including resume
    C->>R: Read round and validate marker
    alt Opted-in audit
      C->>G: Verify leaf and pin range
      C->>C: Dispatch host gates on leaf
      C->>R: Record deferred range before marker removal
    else Ordinary round
      C->>G: Execute on host and restack as today
    end
  end
  C->>R: Close once and resume whole-feature gates
  C->>R: Check relevant rounds before publication
  R-->>C: Refuse on pending placement or uncertain evidence
```

## Legend

The host owns gate state. The branch owns checkout and commit evidence. Each round contains ordered hosts with entry and exit tips. Closed rounds can block publication. Existing events carry observations.

## Change Log

| Date | Change | Reason |
|---|---|---|
| 2026-12-17 | Separate execution branch from host state | Preserve owner routing across leaf repairs and restarts |
