# Components: PRD-audit PLAN_GAP routing and the finish validation fence (#3326)

**Last updated:** 2026-12-13
**Scope:** The PRD-audit `PLAN_GAP` route and the finish validation fence in
`src/conductor/src/engine/conductor.ts`, the retired `prd_audit.halt_on_any_plan_gap` key in
`src/conductor/src/engine/config.ts`, the PRD-audit gate predicate in
`src/conductor/src/engine/artifacts.ts`, and the durable kickback ledger
(`src/conductor/src/engine/kickback-ledger.ts`).

## Diagram

```mermaid
graph TD
    subgraph Config["Harness configuration"]
        KEY["prd_audit.halt_on_any_plan_gap<br/>CHANGED: retired, ignored,<br/>reported as deprecated"]
    end

    subgraph Audit["prd_audit step"]
        JUDGE["Reviewer judgment<br/>criterion grades"]
        ROUTE["PLAN_GAP route<br/>routeCurrentPrdAuditPlanGaps<br/>CHANGED: every PLAN_GAP halts"]
        RECORD["REMOVED: record-and-ship branch<br/>for negative and edge criteria"]
        VERDICT[("prd-audit verdict")]
    end

    GATE["Gate predicate<br/>prdAuditBlockingFindings<br/>unchanged: PLAN_GAP blocks"]

    subgraph Fence["Finish validation fence (conductor.ts)"]
        RECHECK["nonGreenFinishValidators<br/>recompute every validator at HEAD"]
        CHARGE["NEW: charge the re-opened<br/>validator's kickback budget"]
        KICK["kickback event<br/>CHANGED: real count"]
        CAPHALT["NEW: cap halt<br/>needs-human, names validator,<br/>re-open count, cap, reason"]
    end

    LEDGER[("kickback-ledger.json<br/>per-gate count, tree hash")]
    PLANGAP["plan-gap halt<br/>on the audit that reports the gap"]
    FINISH["finish dispatch"]

    KEY -.->|"no longer read"| ROUTE
    JUDGE --> VERDICT
    VERDICT --> ROUTE
    ROUTE -->|"any PLAN_GAP"| PLANGAP
    ROUTE -.->|"branch removed"| RECORD
    VERDICT --> GATE
    GATE --> RECHECK
    RECHECK -->|"all green"| FINISH
    RECHECK -->|"non-green"| CHARGE
    CHARGE --> LEDGER
    CHARGE -->|"budget left"| KICK
    KICK -->|"redirect to earliest non-green validator"| JUDGE
    CHARGE -->|"budget exhausted on an unchanged tree"| CAPHALT
```

## Sequence: a negative-path PLAN_GAP

```mermaid
sequenceDiagram
    participant A as prd_audit step
    participant R as PLAN_GAP route
    participant H as Halt marker
    participant F as Finish fence

    A->>R: complete verdict with one PLAN_GAP on a negative-path criterion
    R->>H: write HALT, class plan-gap, naming the criterion
    R-->>A: halt (run ends)
    Note over F: never reached, so the audit is not re-opened
```

## Legend

- **PLAN_GAP route** — decides what a `PLAN_GAP` criterion finding does. Today it halts for a
  happy-path or unresolvable criterion and records a negative-path one. After this feature it
  halts for every one, so the route and the gate predicate agree and nothing is left for the
  finish fence to re-open.
- **Gate predicate** — unchanged. It already treats every `PLAN_GAP` as blocking.
- **Retired key** — the configuration key that forced a halt on every plan gap. Halting is now
  unconditional, so the key has no effect; it still loads so existing configurations keep
  working, and its presence is reported through the existing deprecated-key report.
- **Finish validation fence** — the pre-publication check that recomputes every applicable
  validator at the current HEAD and redirects to the earliest non-green one.
- **Charge** — one call into the durable kickback ledger, keyed on the re-opened validator, in
  the feature-level ledger. The count restarts at 1 when the tree changed since the previous
  charge and rises otherwise; the budget is exhausted on the third re-open of an unchanged tree.
- **NEW / CHANGED / REMOVED** annotations mark what this feature changes.
- Out of scope: the as-built review's `PLAN_GAP` verdict, `OVER_SCOPE` recording, remediation
  lap allowances, the `finish` to `build` publication retry (it keeps its own ledger entry),
  and a per-feature spend ceiling.

## Change Log

| Date | Change | Reason |
|------|--------|--------|
| 2026-12-13 | Initial generation | Composer DECIDE for #3326 |
