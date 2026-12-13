# Components: Review reuse across rebases and stacked restacks

**Last updated:** 2026-12-13

**Scope:** Planned shared engine behavior for #3750 following a file-changing replay. The decision runs separately for each active review gate and each affected child.

## Diagram

```mermaid
graph TD
    R["Ordinary rebase"] --> P["Verify replay for this feature or child"]
    S["Stacked restack"] --> P
    P --> C{"Can the engine prove the prior pass,<br/>replay and policy are valid?"}
    E["Prior verdict and review evidence"] --> C
    C -->|No| F["Reopen the full affected gate"]
    C -->|Yes| D{"Which review inputs changed?"}
    D -->|None| K["Bind prior pass to this replay"]
    D -->|Known subset| A["Reopen affected units only"]
    D -->|All or uncertain| F
    K --> T["Apply gate decisions and verify stored state"]
    A --> T
    F --> T
    T -->|Interrupted| X["Reconcile the same operation before finish"]
    X -->|Recheck evidence and newer failures| T
    P --> U["Check suite proof under existing drift rules"]
    U -->|Proof insufficient| V["Run suite on merged result"]
    V -->|Pass| B["Suite requirement satisfied"]
    U -->|Proof valid| B
    T -->|Reopened| W["Run required reviews after prerequisites pass"]
    W --> Y["Validate fresh and retained judgments together"]
    Y -->|Pass with complete coverage| G["Review requirements satisfied"]
    T -->|All passes preserved| G
    B --> J["Finish checks require both and all other gates"]
    G --> J
```

## Legend

- A review unit is a build-review hunk, a PRD audit criterion or an as-built architecture component. Its inputs include relevant context and governing documents. A matching hunk alone cannot establish that its dependencies are unchanged.
- The shared classifier proposes reuse. The existing transition owner applies it only against the matching original verdict and replay. A partial review must account for both retained and newly reviewed units. The reviewer still judges the changed work.
- A changed engine or rubric that invalidates the proof requires fresh review. The [approved replay decision](../decisions/adr-2026-12-13-review-coverage-across-replay.md) permits cross-base settlement only with matching evidence. A semantic regrade can add work but cannot waive known changes.
- A moved closed child retains its verdict files. With routing enabled, the restack queues affected gates once and publication waits for revalidation. With routing disabled, the transition reports affected gates without accessing the queue.
- The arrows show dependencies, not parallel dispatch. Existing gate order, suite failure handling and manual test obligations remain in force. A failed check blocks completion. An interrupted transition must reconcile before any retained pass counts, including for a previously closed child.

## Change Log

| Date | Change | Reason |
|---|---|---|
| 2026-12-13 | Map shared replay decisions and independent suite proof | #3750 covers both ordinary and stacked workflows |
| 2026-12-13 | Show recovery and combined coverage checks, clarify closed-child routing | Align with approved decisions and plan tasks 14–17 |
