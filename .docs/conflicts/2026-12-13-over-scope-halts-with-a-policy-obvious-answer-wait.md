# Conflict check for explicit operator policy (#2204)

**Status:** BLOCKED

Two blocking conflicts await operator resolution. No degrading conflict identified. The approved authority model remains the proposed resolution.

## Conflict: Unconditional human halt for visible changes

**Stories involved:** One owner per review question, Story 9 vs #2204 Stories 2–4 and 12.
**Files:** [Earlier Story 9](../stories/build-review-re-judges-what-the-plan-architecture-.md) and [new stories](../stories/over-scope-halts-with-a-policy-obvious-answer-wait.md).
**Type:** contradiction
**Severity:** blocking

**Description:** Verified, 99% confidence. Earlier FR-9 and Story 9 say a visible change outside intent stops for a human. Story 2 requires refusing 20 against an active ceiling of 10 without waiting. An unconditional stop would defeat that requirement. Conversely a refusal admitted to bounded rework would violate the unconditional stop. The existing [FR-9](../specs/build-review-re-judges-what-the-plan-architecture-.md) is the product root. The later dispositions already qualify the August rule, but the visible halt wording still needs an explicit cross-reference.

**ADR filename stem:** adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback
**Story ID:** 2
**ADR opposing sentence (verbatim):** "Within intent → self-accepted and recorded as a widening; outside intent, not user-visible → recorded, ships; outside intent, user-visible → HALT."
**Story opposing sentence (verbatim):** "Given a verified ceiling of 10 tasks, when a change raises that allowance to 20, then the finding is automatically refused without waiting for me."

**Resolution Options:**
1. Add the approved #2204 exception beside FR-9 and decision 4. Update Story 9 in place to require a human choice only for unresolved findings. Keep independent blockers and bounded refusal halts.
2. Retain mandatory human approval for every new visible widening and reopen the #2204 PRD and authority decision.

**Recommendation:** Option 1 preserves the approved product scope and applies the existing approved ADR without introducing another authority.

## Conflict: Exclusive manual route for findings without a criterion

**Stories involved:** No-owner Story 5 and decision-block Story 3 vs #2204 Stories 1–4, 8 and 12.
**Files:** [No-owner findings](../stories/prd-audit-has-no-criterion-key-for-an-over-scope-f.md), [decision block](../stories/over-scope-halt-accepts-one-criterion-per-clear-so.md), [refusal routing](../stories/over-scope-refusal-should-route-to-build-rework-in.md) and [new stories](../stories/over-scope-halts-with-a-policy-obvious-answer-wait.md).
**Type:** overlap
**Severity:** blocking

**Description:** Verified, 98% confidence. No-owner Story 5 says a finding without a refusal “routes only to the operator decision block”. Decision-block Story 3 says “only an operator's explicit edits confer acceptance or refusal.” A fully authorized notice with no owning criterion must instead be accepted under Story 4. Requiring a manual offer would discard that acceptance. Treating a machine clear as the approval would undermine both stories. The distinction is between inert clear processing and a separate, independently authorized review.

**Resolution Options:**
1. Qualify the manual-only language in both older stories and the unconditional repeat-halt criteria in decision-block Story 2 and refusal-routing Story 2. Capture still records nothing from untouched entries. Subsequent routing prompts only for findings that remain unresolved. Only an eligible refusal admits bounded removal.
2. Exclude findings without a criterion from automatic decisions. This drops the originating NC.2 example and requires reopening #2204.

**Recommendation:** Option 1. Preserve the human fallback and prohibit inferring permission from a clear, including on retries.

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

The other 355 ADR files under .docs/decisions at 90f42209dd outside the list above address other subjects, with no governing rule for finding authority, capture, freshness, routing or reporting.

