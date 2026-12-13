# Components: Current over-scope decisions in PRD audit

**Last updated:** 2026-12-13
**Scope:** The decision path before #2204, from audit routing to operator review or rework.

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
    C -->|Any unresolved blocker| P["Halt for operator decision"]
    P --> O["Operator accepts or refuses findings"]
    O --> A["Validate and record decisions during halt clear"]
    A -->|Valid| D
    A -->|Invalid| F
    A -->|On successful resume| R
    C -->|All remaining blockers refused| B["Check rework eligibility and limits"]
    B -->|Eligible| W["Bounded BUILD rework"]
    B -->|Unavailable or exhausted| X["Refusal remains blocking"]
    C -->|No remaining over-scope blocker| N["Continue other review checks"]
```

## Legend

The cylinder holds decisions scoped to the feature. Story findings use criterion identity.
Findings without an owning criterion require a fresh link to the same case and current evidence.
An unresolved finding still stops a mixed review even when another finding has a refusal.
A decision projection failure takes precedence over ordinary routing, including a plan gap.

The current gap is the path to operator review. A recorded numerical grant alone does
not settle a new finding. In #2204 the operator had to refuse an increase from 10 to 20.

## Source anchors

- [Shared routing and both SHIP paths](../../src/conductor/src/engine/conductor.ts) — `routeCurrentPrdAudit`
- [Decision applicability](../../src/conductor/src/engine/prd-widening-classification.ts)
- [Mixed findings and refusal evidence](../../src/conductor/src/engine/prd-audit-routing.ts)
- [Decision capture](../../src/conductor/src/engine/prd-widening-capture.ts) and [durable decisions](../../src/conductor/src/engine/accepted-widenings.ts)

## Change Log

| Date | Change | Reason |
|------|--------|--------|
| 2026-12-13 | Traced the existing decision path | Establish the baseline for #2204 |
