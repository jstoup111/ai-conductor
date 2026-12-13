# Components: PRD-audit settlement and the finish validation fence (#3326)

**Last updated:** 2026-12-13
**Scope:** The PRD-audit settlement rule (`prdAuditBlockingFindings` and `classifyPrdAuditGaps`
in `src/conductor/src/engine/artifacts.ts`), the PRD-audit `PLAN_GAP` route and the finish
validation fence in `src/conductor/src/engine/conductor.ts`, and the durable kickback ledger
(`src/conductor/src/engine/kickback-ledger.ts`).

## Diagram

```mermaid
graph TD
    subgraph Audit["prd_audit step"]
        JUDGE["Reviewer judgment<br/>criterion grades"]
        ROUTE["PLAN_GAP route<br/>routeCurrentPrdAuditPlanGaps<br/>unchanged"]
        VERDICT[("prd-audit verdict<br/>judgment + recordedDispositions")]
    end

    subgraph Settle["Settlement rule (artifacts.ts)"]
        BLOCK["prdAuditBlockingFindings<br/>CHANGED: an engine-recorded<br/>PLAN_GAP is settled"]
        CLASS["classifyPrdAuditGaps<br/>CHANGED: same rule"]
    end

    subgraph Fence["Finish validation fence (conductor.ts)"]
        RECHECK["nonGreenFinishValidators<br/>recompute every validator at HEAD"]
        CHARGE["NEW: charge the re-opened<br/>validator's kickback budget"]
        KICK["kickback event<br/>CHANGED: real count"]
        CAPHALT["NEW: cap halt<br/>needs-human, names validator,<br/>re-open count, cap, reason"]
    end

    LEDGER[("kickback-ledger.json<br/>per-gate count, tree hash")]
    PLANGAP["plan-gap halt<br/>happy-path PLAN_GAP, unchanged"]
    FINISH["finish dispatch"]

    JUDGE --> ROUTE
    ROUTE -->|"happy path, or halt-on-any policy"| PLANGAP
    ROUTE -->|"negative or edge: record"| VERDICT
    VERDICT --> BLOCK
    VERDICT --> CLASS
    BLOCK --> RECHECK
    RECHECK -->|"all green"| FINISH
    RECHECK -->|"non-green"| CHARGE
    CHARGE --> LEDGER
    CHARGE -->|"budget left"| KICK
    KICK -->|"redirect to earliest non-green validator"| JUDGE
    CHARGE -->|"budget exhausted on an unchanged tree"| CAPHALT
```

## Sequence: a recorded negative-path PLAN_GAP reaches finish

```mermaid
sequenceDiagram
    participant A as prd_audit step
    participant R as PLAN_GAP route
    participant V as Verdict store
    participant G as Gate predicate
    participant F as Finish fence
    participant P as finish

    A->>R: complete verdict with one PLAN_GAP
    R->>V: persist engine record disposition
    R-->>A: record (step completes)
    A->>G: re-score the gate after routing
    G->>V: read judgment and recorded dispositions
    G-->>A: satisfied
    F->>G: recompute prd_audit at HEAD
    G-->>F: satisfied
    F->>P: dispatch finish
```

## Legend

- **Settlement rule** — the single function that decides which non-PASS findings still block
  the `prd_audit` gate. It already treats a decided `OVER_SCOPE` finding as settled. This
  feature adds the second settled case: a `PLAN_GAP` judgment for which the same verdict
  carries an engine `record` disposition.
- **PLAN_GAP route** — unchanged. It alone applies the policy (story section and the
  `prd_audit.halt_on_any_plan_gap` setting) and writes the `record` disposition. The gate reads
  the recorded outcome; it does not re-derive the policy.
- **Finish validation fence** — the pre-publication check that recomputes every applicable
  validator at the current HEAD and redirects to the earliest non-green one.
- **Charge** — one call into the durable kickback ledger, keyed on the re-opened validator, in
  the feature-level ledger. The count restarts at 1 when the tree changed since the previous
  charge and rises otherwise; the budget is exhausted on the third re-open of an unchanged tree.
- **NEW / CHANGED** annotations mark what this feature changes; everything else exists today.
- Out of scope: the PRD-audit policy, remediation lap allowances, the `finish` to `build`
  publication retry (it keeps its own ledger entry), and a per-feature spend ceiling.

## Change Log

| Date | Change | Reason |
|------|--------|--------|
| 2026-12-13 | Initial generation | Composer DECIDE for #3326 |
