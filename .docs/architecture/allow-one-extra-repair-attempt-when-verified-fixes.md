# Sequence for one verified repair extension (#3746)

**Last updated:** 2026-12-12  
**Scope:** Proposed admission and verification at the PRD audit or as-built lap limit for an opted-in feature.

## Diagram

```mermaid
sequenceDiagram
    participant G as Reviewing gate
    participant E as Conductor
    participant L as Feature kickback ledger
    participant V as Repair and verification
    participant O as Operator via event spine
    E->>G: Prior defects and current repair evidence
    G-->>E: Verdict, individual closures and remaining blockers
    alt Passed or ordinary laps remain
        E->>V: Follow ordinary workflow
    else Exhausted and blocked
        E->>E: Check latest closures, known blockers, scope and limits
        opt Project set a dollar threshold
            E->>E: Require complete feature spend below threshold
        end
        alt Stalled, uncertain, new, reopened or unauthorized
            E-->>O: Halt for operator review
        else Eligible
            E->>L: Recheck limits and claim one feature-wide attempt under lease
            alt Already spent or unreadable
                L-->>E: Refuse extension
                E-->>O: Halt for operator review
            else First grant
                L-->>E: Durable charge with gate and evidence
                E-->>O: Explain closures and remaining work
                E->>V: Dispatch only authorized repair
                V->>G: Return through ordinary verification
                G-->>E: Updated verdict and case evidence
                E-->>O: Report pass, partial progress or no progress
                E->>V: Apply ordinary verdict and limits
            end
        end
    end
```

## Legend

The reviewing gate judges defect identity and closure during its normal review. Conductor checks that the evidence accounts for the preceding repair and that all remaining work is authorized. Disabled projects follow the existing path. Build review retains its existing rules.

The optional dollar check uses recorded spending at admission. A repair already admitted may finish above the threshold. Persistent operator refusal at exhaustion halts before planning.

The ledger serializes grants across gates and stacked children. The charge and its evidence belong to one repair. A retry after interruption can resume that repair only, never grant a second one. A concurrent request cannot spend the same allowance. Ordinary gate caps and manual raises retain their meaning.

The existing event spine carries the grant and outcome. Until verification supplies a trustworthy result, operators see the outcome as unverified, including after interruption. A missing result cannot count as progress. The final ordinary verdict can halt the run even after partial progress.

## Change Log

| Date | Change | Reason |
|------|--------|--------|
| 2026-12-12 | Included the optional spending check | Limit only the decision to start an extra attempt. |
| 2026-12-12 | Added the shared extension sequence | Show who verifies closure, limits attempts and reports results for #3746. |
