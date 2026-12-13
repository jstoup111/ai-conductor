# Conflict check for explicit operator policy (#2204)

**Status:** PASS
**Date:** 2026-12-13
**Blocking conflicts:** 0
**Degrading conflicts:** 0
**Resolved:** 2, both approved by the operator on 2026-12-13

## Recheck

All 12 [accepted stories](../stories/over-scope-halts-with-a-policy-obvious-answer-wait.md) retain their original criteria. The review covered both the initial decision and the outcome on retry. The changes apply the [approved authority decision](../decisions/adr-2026-12-13-explicit-policy-over-scope-authority.md) without expanding it. No superseding decision was needed.

### Visible changes outside intent

The unconditional halt in [FR-9](../specs/build-review-re-judges-what-the-plan-architecture-.md), [Story 9](../stories/build-review-re-judges-what-the-plan-architecture-.md) and [decision 4](../decisions/adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback.md) conflicted with Stories 2–4 and 12. The operator chose to qualify the halt. With an independently verified active ceiling of 10, a proposed 20 is refused without waiting for another choice. With only an unverified default, the same proposal still halts. A valid acceptance cannot clear a separate plan gap. Existing rework limits can still halt a refusal. Verified against the amended requirements, 99% confidence.

### Findings without an owning criterion and machine clears

The operator chose to retain one authority rule for both kinds of finding. [No-owner Story 5](../stories/prd-audit-has-no-criterion-key-for-an-over-scope-f.md), [decision-block Stories 1–3](../stories/over-scope-halt-accepts-one-criterion-per-clear-so.md) and [refusal Story 2](../stories/over-scope-refusal-should-route-to-build-rework-in.md) now distinguish processing a clear from applying policy to unresolved findings. Clearing untouched entries produces zero decisions. On review, full permission for a notice resolves that finding while an unapproved external export stays pending. Without independent authority the same pending halt recurs. Only a valid refusal can admit bounded rework. This reconciles Stories 1–4, 8 and 12 in both directions. Verified against the amended criteria, 99% confidence.

## Compatibility checks

Compared the overlapping claims both ways for contradiction, behavioral overlap, state, resource contention, sequencing and oscillation. No additional incompatible pair identified (95% confidence, inferred from the applicable passages).

- Stories 1–7 and 11. Explicit human revisions retain precedence. Stale policy never overrides them. Ambiguous equivalence cannot trigger a new policy judgment to bypass missing case evidence. Existing reconciliation and reaffirmation preserve identity, latest revision and superseded history.
- Stories 8–10. Pending clear capture and malformed-entry recovery remain separate from fresh policy evaluation. A valid sibling persists without resolving an independent blocker. The decision store owns current state and the existing event stream records occurrences. Repeated stops and finding identity have distinct counting rules.
- Stories 8 and 12. Both SHIP paths retain plan-gap priority, no-owner evidence requirements, refusal limits, stacked routing and rebase recovery. Acceptance cannot erase a separate blocker. Exhausted rework does not reopen permission, preventing oscillation.
- A seal or a scope rationale supplies evidence without conferring approval. The audit still owns intent. Build review and as-built reconciliation keep their own domains. Existing nonblocking within-intent and harmless findings stay outside this decision path.

## Inventory

Scanned 749 story files including the 12 new stories, 69 specification files, 268 prior reports and all 390 ADR files, including partial supersessions. Compared the subject matches below against the active rules. Remaining ADRs are recorded by set difference from this frozen inventory. No ADR was removed solely for partial supersession.

### Story files screened for direct interaction

- a-halted-feature-only-re-runs-when-a-human-clears-
- admitted-whole-feature-fixes-in-a-stacked-feature-
- as-built-review-re-raises-reworded-findings-as-new
- build-review-re-judges-what-the-plan-architecture-
- build-review-rubric-findings-arrive-as-typed-struc
- code-valid-as-built-verdict-re-run-after-a-prd-aud
- kickback-cap-raise-replays-the-halted-lap-s-remedi
- mechanical-prerequisite-halt-loops-the-daemon-in-r
- needs-human-halt-auto-resumed-at-dispatch-rewind-c
- no-daemon-level-metrics-queue-depth-halts-and-gate
- over-scope-accept-stranded-rebase-fence-re-halts-b
- over-scope-halt-accepts-one-criterion-per-clear-so
- over-scope-halts-with-a-policy-obvious-answer-wait
- over-scope-refusal-should-route-to-build-rework-in
- plan-growth-budget-reads-authored-0-and-cap-0-for-
- prd-audit-halts-needs-human-when-as-built-case-his
- prd-audit-has-no-criterion-key-for-an-over-scope-f
- prd-audit-receives-bounded-inputs-and-returns-vali
- refused-over-scope-rework-can-t-start-while-a-rout
- refusing-a-newly-raised-over-scope-criterion-halts
- remediation-dispositions-honor-the-engine-owned-in
- remediation-halts-when-the-owning-plan-task-is-alr
- repeated-build-review-semantic-failures-can-churn-
- reviewer-wording-drift-invalidates-an-approved-wid
- rubric-cache-identity-is-sha-anchored-so-a-rebase-
- treat-re-affirmed-over-scope-decisions-as-inert
- unpark-resumes-a-halted-feature-on-stable-main

### Examined ADRs

- adr-014-otel-observability-exporter
- adr-2026-06-29-explore-prd-split-track-in-explore
- adr-2026-06-29-track-marker-location
- adr-2026-07-10-validation-group-join
- adr-2026-07-13-retry-classify-rerun-vs-route
- adr-2026-07-20-post-rebase-delta-aware-invalidation
- adr-2026-07-26-cross-dispatch-kickback-livelock-bound
- adr-2026-07-26-protected-artifact-seal-rebaseline
- adr-2026-07-27-protected-artifact-seal-self-amendment-visibility
- adr-2026-08-09-non-blocking-plan-scope-containment
- adr-2026-08-09-operator-only-scoped-artifact-reseal
- adr-2026-08-09-seal-rotation-authorship-predicate
- adr-2026-08-11-halt-events-ride-the-persisted-spine
- adr-2026-08-12-cumulative-build-review-convergence-bound
- adr-2026-08-12-operator-reseal-as-second-scope-justification
- adr-2026-08-13-markdown-default-inversion
- adr-2026-08-13-stable-build-review-finding-dispositions
- adr-2026-08-18-mechanical-rubric-faults-are-their-own-lane
- adr-2026-08-22-one-owner-per-review-question
- adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback
- adr-2026-08-24-evidentiary-defects-are-not-waivable
- adr-2026-08-24-over-scope-decision-block-and-durable-refusals
- adr-2026-08-25-as-built-remediable-findings-bounded-build-route
- adr-2026-08-25-engine-stamped-ship-tail-verdict-run-identity
- adr-2026-09-06-reopened-task-resolution
- adr-2026-09-07-durable-prd-widening-decision-reconciliation
- adr-2026-09-20-operator-launched-sessions-retain-conductor-authority
- adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework
- adr-2026-10-03-stacked-child-plans-identity-and-state
- adr-2026-10-04-resume-completes-interrupted-rebase-operation
- adr-2026-10-06-catalog-owned-interactive-model-and-effort
- adr-2026-10-12-routed-whole-feature-repair
- adr-2026-10-28-as-built-finding-reconciliation
- adr-2026-11-07-retryable-halt-cleared-at-dispatch-boundary
- adr-2026-12-13-explicit-policy-over-scope-authority

### Narrowed-out ADRs

The other 355 ADR files under .docs/decisions at 5ecf74c2c3 outside the list above address other subjects, with no governing rule for finding authority, capture, freshness, routing or reporting.
