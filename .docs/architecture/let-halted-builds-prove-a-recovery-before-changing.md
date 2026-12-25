# Task recovery at a completed BUILD halt

## Diagram

```mermaid
sequenceDiagram
    actor Operator
    participant CLI as Local recovery command
    participant State as Feature authority
    participant Task as Task close verifier
    participant Gate as Post-rebase BUILD gate
    participant Events as Feature events
    Operator->>CLI: Preauthorize one correction
    CLI->>State: Lease, bind halt, consume once
    CLI->>Events: Record attempt
    CLI->>Task: Prepare candidate in memory using committed proof
    alt Missing proof or interruption
        CLI->>Events: Identify failed check or reconcile unfinished attempt on next access
        CLI-->>Operator: Keep halt
    else Evidence or revision changed
        CLI->>Events: Expired
        CLI-->>Operator: No write
    else Verified and current
        CLI->>State: Publish exact task record once
        CLI->>Gate: Recheck live BUILD
        Gate-->>CLI: Pass or refusal
        CLI->>Events: Record gate outcome
        CLI-->>Operator: Report result and retain manual halt clear
    end
```

## Legend

One local engine process owns the lease. State includes existing task records and a generation-bound recovery allowance. Events use the ordinary feature history. No network, provider, separate checkout or new database.

## Change Log

2026-12-24 — Approved initial recovery and interruption paths for #3747.
