# Components: Planned over-scope decisions in PRD audit

**Last updated:** 2026-12-13
**Scope:** The planned #2204 path from verified operator authority to decisions, recovery and rework.

## Diagram

```mermaid
graph TD
    S["Serial SHIP"] --> R["Shared PRD audit routing"]
    G["Concurrent validation join"] --> R
    R -->|Blocking plan gap| H["Plan gap halt"]
    R -->|No blocking plan gap| C["Classify current over-scope findings"]
    D[("Durable decisions for this feature")] --> C
    E["Current finding and case evidence"] --> C
    C -->|Invalid decision evidence| F["Block for recovery"]
    C -->|Eligible undecided findings| L["Verify independent local evidence and validity"]
    T["Trusted policy and direct operator approvals"] --> L
    L -->|Missing, expired or conflicting| P["Halt for outstanding choices"]
    L -->|Verified terms| J["Compare quantities or match explicit clauses"]
    J -->|Partial or uncertain| P
    J -->|Determinate| V["Recheck freshness and save with policy attribution"]
    V -->|Stale or failed write| F
    V -->|Committed| D
    V -->|Reclassify saved results| C
    U["Operator revision without a halt"] --> A
    C -.-> M["Existing event stream"]
    V -.-> M
    M --> Z["Distinct finding coverage and separate halt counts"]
    P --> O["Operator accepts or refuses findings"]
    O --> A["Validate and record operator decisions"]
    A -->|Valid| D
    A -->|Invalid| F
    A -->|On successful resume| R
    C -->|All remaining blockers refused| B["Check rework eligibility and limits"]
    B -->|Eligible| W["Bounded BUILD rework"]
    B -->|Unavailable or exhausted| X["Refusal remains blocking"]
    C -->|No remaining over-scope blocker| N["Continue other review checks"]
```

## Legend

The cylinder holds decisions scoped to the feature. Human story decisions use criterion identity. Policy outcomes also require a current behavior and verified authority.
Findings without an owning criterion require a fresh link to the same case and current evidence.
An unresolved finding still stops a mixed review even when another finding has a refusal.
A decision projection failure takes precedence over ordinary routing, including a plan gap.

Solid arrows show control and evidence flow. Dotted arrows report observations. An active approved ceiling of 10 leads to refusal of 20 even if the branch edits the limit. A default of 10 alone leaves the decision pending. No PR, CI wait or live GitHub read is required. Only a fresh durable result can affect routing. Failed publication blocks progress.

## Source anchors

- [Shared routing and both SHIP paths](../../src/conductor/src/engine/conductor.ts) — `routeCurrentPrdAudit`
- [Decision applicability](../../src/conductor/src/engine/prd-widening-classification.ts)
- [Mixed findings and refusal evidence](../../src/conductor/src/engine/prd-audit-routing.ts)
- [Decision capture](../../src/conductor/src/engine/prd-widening-capture.ts) and [durable decisions](../../src/conductor/src/engine/accepted-widenings.ts)

## Change Log

| Date | Change | Reason |
|------|--------|--------|
| 2026-12-13 | Traced the existing decision path | Establish the baseline for #2204 |
| 2026-12-13 | Added independent policy evaluation, revision and reporting | Show planned authority and recovery boundaries |
