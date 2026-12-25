# Sequence: Last supervisor failure

**Last updated:** 2026-12-19

**Scope:** Owned daemon lifecycle and subsequent diagnosis.

## Diagram

```mermaid
sequenceDiagram
    participant W as Pane wrapper
    participant S as Supervisor
    participant E as Event spine
    participant L as Daemon log
    participant R as Status reader
    W->>S: Start with unique launch identity
    S->>S: Acquire lock and arm fatal reporting
    S->>E: Persist first fatal error synchronously
    S->>L: Append sanitized diagnosis independently
    S-->>W: Exit with original failure status
    W->>E: Witness exit with same launch identity
    R->>E: Read merged timeline
    E-->>R: Historical failure and optional matching witness
```

## Legend
The wrapper writes only its existing witness ledger. Headless operation skips both wrapper steps. Each diagnostic write is attempted even if the other fails.

## Change Log

| Date | Change | Reason |
|---|---|---|
| 2026-12-19 | Initial sequence | #3763 lost crash reason |
