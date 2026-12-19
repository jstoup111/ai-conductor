# Architecture Review: Review history recovery

**Date:** 2026-12-19
**Inputs reviewed:** #3128 technical scope and architecture diagram
**Verdict:** APPROVED

## Feasibility

Verified 99% on 763c9e3. worktree-shared.ts distinguishes creation and attachment. initializeRunState relies on local state, so guard cleanup before losing records. PRD history already validates shape and bounds. The pending findings reader joins the ledger and routed sources. conductor.ts records them on success, requiring preservation. Loss without proof can block indefinitely by design. No unconfirmed load-bearing assumption. CLEAR.

## Alignment

Medium. Use existing Git runner and ref transactions like routing, existing operator authorization, and existing event spine. No parallel observer. Approved budget enforcement stays closed. Scope is shared engine behavior. Overlap scan flagged shared conductor and projection files, including the technical approach plan check. No required change in those other features.

## Wiring Surface

- src/conductor/src/engine/daemon-deps.ts seeds admission on new worktree creation. src/conductor/src/engine/conductor.ts consumes the new review-admission.ts authority before cleanup and through both review paths.
- src/conductor/src/engine/prd-audit-projection.ts and src/conductor/src/engine/as-built-projection.ts validate inputs. History, ledger and route writers advance commitments.
- src/conductor/src/cli.ts dispatches recovery under operator authority. Recovery and failure events reach existing event persistence and renderers.

## ADRs Created

adr-2026-12-19-review-history-admission, with amendments to PRD lap history and as-built bounded repair.
