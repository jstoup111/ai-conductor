# ADR: Execute opted-in audit hosts on the stack leaf

**Date:** 2026-12-17
**Status:** APPROVED
**Deciders:** Operator and Composer for #3653

## Context

#3778 withdrew the earlier fold design. The parked #3684 illustrates why selecting the leaf at admission is insufficient. The cursor carries the host into Conductor again before dispatch. The current routing ADR binds ownership, region and checkout together at decisions 8–13. A repair needs the complete stack while its gates and accounting still belong to the routed host.

## Options Considered

### Option A
Freeze an opt-in execution mode and keep branch identity separate. Existing users retain a publishable path. Opted-in work must wait for #3860.

### Option B
Enable immediately. This saves more restacks but stops publication for existing users. Merging up after each round still incurs propagation work.

## Decision

1. **Freeze once.** Add boolean `stacked_prs.execute_audit_on_leaf`, absent means false. Only a newly admitted stacked audit with routing enabled may take it. Persist execution on the existing ref-backed route, validate its repairing marker against it, and retain the original owner, host, allocation and receipt. Missing mode on legacy records means host. Reject invalid or contradictory state before mutation. Never convert an open round. No new side channel.
2. **Separate branch from region.** Resolve the execution branch from that validated round in both host entry and the cursor overlay. Use the canonical leaf branch and its pinned entry HEAD and tree for checkout, plan additions, obligations, review base and commit checks. Keep host child, logical leaf status and gate state intact. Resume validates ancestry and recorded progress before dispatch. Never reset or reroute a child to resolve a missing prerequisite in this mode. Stop with evidence instead.
3. **Bind repairs mechanically.** At host entry persist the immutable owner derived from routed items alongside host and baseline. Refuse an empty or mixed owner set before writing, listing affected items and candidate children. Enforce the execution branch through the existing stack commit guard. Bind each commit by its unique first-parent interval (entry exclusive, exit inclusive) in the route, including plan and engine commits. Reject merges, discontinuities or overlapping assignments. No dependency on message trailers. A resumed open interval must still match the same host and pinned branch.
4. **Defer placement.** After ordinary host gates and obligation checks, persist verified exit tip and per-host interval as deferred in the same guarded route transition to done, before marker cleanup. Empty intervals retain existing no-work proof and owe no placement. Advance once, bypassing restack and invalidation for these exits only. Replay cleanup idempotently. Close after the last host and re-pend whole-feature gates once. Preserve prior rounds and all normal budget limits. While intervals are pending, refuse history rewrites and incompatible owner-branch rounds before mutation.
5. **Guard publication.** Check durable routes for this stack across all rounds, including closed rounds, independently of current configuration. Refuse before finish rebase, stack publication or any engine push of affected refs, including retries, when leaf work is active, deferred or unverifiable. Report round, host, owner, interval or unreadable ref and #3860. No override through a setting or a restart. A clean legacy stack follows existing publication rules. #3860 alone will define placement, release of the guard and default enablement.

## Assumptions

No load-bearing assumptions.

## Consequences

### Positive
Ordered hosts can repair the whole stack while retaining distinct gate evidence. Existing route refs carry durable control state. Existing events remain the only telemetry.

### Negative
Opt-in is for isolated trials until #3860. Mixed-owner hosts require resolution before execution. This phase cannot publish pending work.

### Follow-up Actions
- #3860 handles placement and independent child validation.
- #3861 handles spend attribution.
