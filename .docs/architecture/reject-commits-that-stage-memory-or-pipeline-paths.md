# Components and sequences for project runtime protection

**Last updated:** 2026-12-24
**Scope:** #3708. Existing Git integration, local checkout adoption and commit checks.

## Diagram

```mermaid
graph TD
  R[Register or create project] --> I[Reconcile hook installation]
  M[Existing project migration] --> R
  I --> G[Shared Git metadata]
  I --> W[Existing checkout overrides]
  I --> V[Registry writer]
  T[Prepare build or operator checkout] --> H[Managed hook directory]
  G --> O[Ordinary and future linked checkouts]
  W --> O
  O --> P[Runtime path policy]
  H --> P
  H --> S[Existing stack and artifact gates]
  H --> C[Original project hooks]
  O --> C
```

```mermaid
sequenceDiagram
  actor User as Project owner
  participant CLI as Project registration
  participant Git as Local Git metadata
  participant Registry as Project registry
  User->>CLI: Register, create or refresh
  CLI->>Git: Inspect shared and worktree settings
  alt Unsafe target or incompatible chain
    CLI-->>User: Name failed location and recovery
  else Reversible installation
    CLI->>Git: Publish and verify effective hook paths
    CLI->>Registry: Upsert canonical record
    alt Any write or verification fails
      CLI->>Git: Undo owned changes without overwriting later edits
      CLI-->>User: Report failure
    else Ready
      CLI-->>User: Registration succeeded
    end
  end
```

```mermaid
sequenceDiagram
  actor Author as Operator or agent
  participant Git
  participant Guard as Installed commit hooks
  participant Project as Existing checks
  Author->>Git: Commit selected changes
  Git->>Guard: Check actual candidate index
  alt Ordinary commit has reserved paths or unreadable index
    Guard-->>Git: Refuse with offending names or read error
    Git-->>Author: No new revision
  else Allowed or explicit bookkeeping
    Guard->>Project: Preserve applicable checks and arguments
    Project-->>Guard: Result
    Guard-->>Git: Honor veto and recheck ordinary staged changes
    Git-->>Author: Commit or diagnostic
  end
```

## Legend

The shared installation applies to the primary checkout and linked checkouts that inherit it. A checkout override needs its own verification. Managed hooks keep their existing stack, attribution and protected artifact duties. An explicit engine exemption applies only to the relevant harness check. Checks execute locally.

## Change Log

| Date | Change | Reason |
| --- | --- | --- |
| 2026-12-24 | Initial design | #3708 covers ordinary commits as well as managed work. |
