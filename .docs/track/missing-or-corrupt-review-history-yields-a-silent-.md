# Track: Review history unavailable (#3128)

Track: technical

Scope boundary: Operator approved explicit recorded restart for lost reviewer context in PRD audit and as-built review. Distinguish a first review independently, name and block missing, corrupt, ambiguous or oversized history. Require verified restoration of uncertain enforcement records before restart. No automatic backups, resetting budgets, dismissing obligations, inventing prior judgments, or changing reviewer authority.

Internal validation and recovery tooling follows #2440 and #2748. Consumer-facing engine behavior applies across hosts. No new skills or self-host rules.

## Choices

A. Record deliberate restart of reviewer context after verifying obligations (selected).
Est. effort: M. Impact: preserves outstanding work, requires independent restoration when authority is lost.

B. Reconstruct history and enforcement from new automatic recovery copies.
Est. effort: L. Impact: helps total checkout loss but adds replica consistency problems across writers and cannot resolve conflicting copies.

## Verify-claims ledger

Verified 99% on 763c9e3. prd-audit-projection.ts treats missing laps as empty. kickback-ledger.ts combines optional pending findings with routed obligations. conductor.ts projects pending repairs on successful review. Earlier authority decisions require preservation of these records. No assumptions about backup availability. CLEAR.
