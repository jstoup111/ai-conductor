# ADR: Preserve verified review coverage across replay

**Date:** 2026-12-13
**Status:** APPROVED
**Deciders:** Operator and Composer, #3750

## Context

[Selective verification](adr-2026-09-11-selective-post-rebase-verification.md) D2–D7 binds a whole pass to a replay. When a gate reopens, [lap scope](adr-2026-10-24-lap-monotonic-build-review-scope.md) D2–D3 excludes all earlier bases. A changed base alone cannot tell which review inputs changed. The engine needs authority to reuse individual judgments without losing coverage.

## Options Considered

### A. Verify coverage across replay

The same evidence supports preservation and scoped re-review. Each reader must verify that evidence.

### B. Always review after a base change

This keeps the current frontier simple but discards valid work even when a single criterion changes.

### C. Cache by hunk hash

This survives line shifts but misses changes in callers, rubric policy and governing documents.

## Decision

1. **Transport only proven coverage.** At a successful review, bind the reviewed feature or child, gate, attempt, policy and engine versions, input identities and complete set of reviewed units to the existing evidence. For each replay compare old and new feature contributions using the existing immutable replay tuple, with the approved restack rules for inherited edits. Prove each successive move from the last validated state while retaining original judgment provenance. An absent link, unknown replay, stale attempt or incompatible contract forces full affected review. A prior failure, disabled step or pending repair cannot become a pass.
2. **Decide each gate separately.** Use the engine's current input inventory and explicit dependencies, including changed or removed inputs and newly introduced obligations. A unit includes its governing documents and context. Carry only unique, unchanged units with complete bindings. Reopen affected dependents as well. A known change cannot be waived by the regrade judge. Retain the bounded regrade judgment for semantic impact on additional candidate gates when the feature contribution changed. It can widen scope. An unavailable or invalid required judgment reopens every candidate. An unrelated replay does not call it.
3. **Scope actual review work.** For each rubric authorize cross-base settlement only for proven hunks with matching path, content and dependency context. Preserve handling of live sources, test scope and global preflights. For audit use sealed criterion identity, requirements and task evidence. For architecture use enabled check plus component and its supporting callers, policies, diagrams and decisions. Review removed obligations against their replacements or removal evidence. When the affected set cannot be bounded, review the entire affected gate. Provide context to reviewers without inviting new judgments on settled work.
4. **Join before accepting.** Require exact coverage of the current inventory from retained and fresh results, with no duplicate, missing, obsolete or foreign unit. Reconcile global obligations, prior findings and current evidence locations. Reject invalid results through existing failure routes. A delta response alone cannot pass. Retain original attribution and record which units the new attempt actually judged. The existing state transition and closed-child obligation machinery remain the only writers. Recheck all bindings before finish and after restart.
5. **Keep independent safeguards.** Leave suite drift and manual-test policies unchanged. Report reasons and scope through the existing preserved, invalidated and restack events. Full review remains the safe upgrade path for existing records without sufficient evidence. No new cache or parallel log.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | Both replay paths call classifyReplayGateInvalidation in gate-invalidation.ts, as seen in rebase.ts and restack/restack-transition.ts. | verified | 99% | yes | A second entry point would need integration. | — |
| A2 | decideBuildReviewReviewScope and settledBuildReviewHunks independently check the base in build-review-review-frontier.ts. | verified | 99% | yes | Changing only one could discard valid evidence. | — |
| A3 | The managed audit and as-built projections and verdict stores have separate contracts in src/conductor/src/engine. | verified | 99% | yes | A common reader would need a different join. | — |

## Consequences

### Positive

The engine can preserve a pass without dispatching a reviewer and narrow a reopened gate without changing its acceptance standard.

### Negative

Evidence costs storage. Older branches and reviews with incomplete dependency information may need full review. Savings depend on how often the engine can prove independence.

### Follow-up Actions

- Extend the existing verdict records and both replay paths with bounded, versioned proof.
- Apply scope before projection and validate complete coverage before routing. Exercise recovery, multiple successive moves and finish through the existing entry points.
