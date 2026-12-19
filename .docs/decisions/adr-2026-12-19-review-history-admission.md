# ADR: Review history admission across worktree loss

**Status:** APPROVED
**Date:** 2026-12-19
**Deciders:** operator for #3128, verified restoration and recorded restart

## Context

The checkout can lose every local record together. A local absence test cannot distinguish first review from loss. The pending set also controls which repairs a successful review records.

## Options Considered

Reading only the event stream loses proof with the worktree. Automatic recovery copies risk conflicting authority and exceed the approved scope. Use local Git ref authority like routed repair, retaining commitments only.

## Decision

1. **Admission authority.** Maintain versioned local Git state under refs/conductor/<slug>/review-admission, scoped by immutable original spec identity, stack child or flat scope and gate. Only proven new feature creation may seed first use before cleanup. Existing branch attachment, fetched branches, legacy and ambiguous identities never mint first use. A run timestamp or absent files cannot authorize cleanup. Advance with compare-and-swap against the current object, preserving sibling state. Record the authorized attempt, generation, explicit expected absences and digests of reviewer inputs and enforcement records. Bind to stable authored plan identity across legitimate remediation additions. Distinguish first, prior, restarted and unavailable. Exception C applies to authority consumed for authorization, never telemetry.
2. **Consistency.** Reserve transitions before changes to covered records. Commit verified digests after writes, including deliberate clears and dispositions. Track kickback obligations, pending repairs and routes independently from context. Partial writes, unexpected loss, conflicting bindings or uncertain completion block. Serialize against established state owners, including sibling validation. No blind refresh of expectations on read.
3. **Fail closed.** Both gates validate before dispatch, cached reuse and acceptance. Name gate, source, cause and repair path on needs-human. Ignore stale PASS. Preserve evidence. Apply the existing PRD history limit and the same byte ceiling to the serialized as-built prior findings. Only proven absence permits empty prior input. Gate-local continuity cannot establish approval.
4. **Recovery.** Only the operator may explicitly authorize a fresh review of one blocked gate with a rationale and current fault identity. Revalidate commitments and independent enforcement sources. Require restoration of unverified authority first. Preserve all active duties, including widening decisions and pending repairs. If required active input exceeds bounds, refuse restart until independently resolved. Rotate only historical context and require a new review. Record actor, reason, scope, prior fault, generation and restoration evidence in durable authorization. Persist recovery lineage across subsequent changes. Emit occurrences through ConductorEventEmitter.

## Consequences

Legacy or damaged runs without independent proof may require manual recovery. No automatic backups or reset of enforcement. Losing the entire repository may preclude verification.

## Verify-claims ledger

Verified 99% at 763c9e3 in worktree-shared.ts, conductor.ts fresh cleanup, kickback-ledger.ts pending reader and routing/route-record-store.ts. No assumption of available backups. CLEAR.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | worktree-shared.ts distinguishes new feature branch creation from attach, reuse and fetch. | verified | 99% | yes | No automatic seed on that path. | n/a |
| A2 | routing/route-record-store.ts uses the existing Git runner for conditional ref transactions. | verified | 99% | yes | The admission transaction would need another adapter. | n/a |
| A3 | kickback-ledger.ts joins local pending findings and routed obligations. | verified | 99% | yes | Admission would miss a pending source. | n/a |
