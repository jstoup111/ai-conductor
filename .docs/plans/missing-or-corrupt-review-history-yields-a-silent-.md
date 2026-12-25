# Implementation Plan: Review history admission and recovery

**Date:** 2026-12-19
**Stories:** .docs/stories/missing-or-corrupt-review-history-yields-a-silent-.md
**Conflict check:** Clean as of 2026-12-19

## Summary

Eight tasks distinguish first reviews from loss, block uncertain evidence and allow an operator to request a fresh review after restoration.

## Technical Approach

Use the existing GitRunner and local ref transaction pattern in routing/route-record-store.ts. Admission is durable authority under refs/conductor/<slug>/review-admission. It survives a recreated worktree without copying protected records. Store a version, original feature spec identity, gate and child scope, authorization lineage, generation, current attempt and phase, and separate expected evidence sets for context and enforcement. Each expectation names the authoritative source and its digest or positively recorded absence. Derive stable identity from the original authored plan and feature source, retaining the original across authorized task additions. Validate any subsequent plan delta against engine-owned amendments. Fail closed when origin or continuity cannot be established.

Transitions proceed from first or established evidence to reserved and then verified prior state. Keep the previous commitments during reservations. Lock in consistent order, taking the feature writer before the individual store lease. Recheck prior commitments inside the reservation. Fail closed on partial writes unless deterministic verification proves the prior or intended complete state. Preserve sibling entries. Reader checks use the same generation at admission and settlement, accepting only its own verified write transitions. Shelling out to a provider is outside the lock.

Use the existing operator command pattern and event spine. Keep all charges and live tasks independent of optional reviewer context. Missing independent proof cannot authorize an operator reset. A restored enforcement digest may match the pre-loss commitment while review context remains absent. Scope fault tokens to reviewer loss and the prior committed generation, allowing exact enforcement restoration. Only a valid request rotates context. A race forces a new check.

## Prerequisites

Existing PRD-audit and as-built inputs are on main. No new services. Run scoped tests with temporary Git repositories for ref behavior, injected fakes for external adapters and bounded validation fixtures that stop at the first relevant result.

## Tasks

### Task 1: Persist review authority
**Story:** Story 1
**Type:** infrastructure
**Dependencies:** none

**Steps:**
1. Write failing unit tests for the checks below in review-admission-1.test.ts. Verify RED.
2. Implement strict versioned ref decoding and compare-and-swap with makeGitRunner and update-ref --stdin like routing/route-record-store.ts. Use a single object per validated slug, gate and child entries with expected old object and generation. Store scope, expected record identities, digests, absent markers, attempt and recovery lineage, never copies.
3. Verify GREEN through the scoped runner and commit this behavior.

**Done when:**
- [test] Invalid versions, duplicate scopes and foreign identities return unavailable.
- [test] A stale transaction cannot overwrite a winning sibling entry.

**Files:** src/conductor/src/engine/review-admission.ts; src/conductor/test/engine/review-admission-1.test.ts

### Task 2: Initialize only on proven creation
**Story:** Story 1
**Type:** happy-path
**Dependencies:** Task 1

**Steps:**
1. Write failing integration tests for the checks below in review-admission-2.test.ts. Verify RED.
2. Seed one first-use grant per gate for a proven newly created feature branch in daemon-deps.ts. Cover fresh inline creation with the same proof. Require stable authored identity before cleanup in initializeRunState. Reuse, attach, fetch and ambiguous legacy starts need existing proof. Keep any legitimate reattachment with no local state distinct from fresh creation.
3. Verify GREEN through the scoped runner and commit this behavior.

**Done when:**
- [test] Through feature creation and first dispatch, proven new creation authorizes first use with empty prior context independently for both gates.
- [test] On resume of an existing branch with lost local state and no independent first-use proof, neither gate claims first use or clears surviving evidence. Compare ledger and history bytes for attached, reused and fetched branches.

**Files:** src/conductor/src/engine/daemon-deps.ts; src/conductor/src/engine/conductor.ts; src/conductor/src/engine/review-admission.ts; src/conductor/test/engine/review-admission-2.test.ts

### Task 3: Commit reviewer evidence changes
**Story:** Story 2
**Type:** infrastructure
**Dependencies:** Task 2

**Steps:**
1. Write failing unit tests for the checks below in review-admission-3.test.ts. Verify RED.
2. Guard PRD verdict, lap, disposition, backfill and repair mutations with a reserved generation and expected preimage. Verify prior evidence before updating and never backfill unexpected loss. Store digests of exact committed bytes and attempt order. Detect gaps, duplicate attempts and foreign plan identities.
3. Verify GREEN through the scoped runner and commit this behavior.

**Done when:**
- [test] A disposition and repair update advance the expected digest and retain earlier attempts.
- [test] A missing required lap is never reconstructed silently from the latest verdict.

**Files:** src/conductor/src/engine/prd-audit-history.ts; src/conductor/src/engine/prd-audit-verdict-store.ts; src/conductor/src/engine/review-admission.ts; src/conductor/test/engine/review-admission-3.test.ts

### Task 4: Guard enforcement changes and settlement
**Story:** Story 2
**Type:** infrastructure
**Dependencies:** Task 3

**Steps:**
1. Write failing integration tests for the checks below in review-admission-4.test.ts. Verify RED.
2. Track enforcement independently at ledger, widening and route mutation seams. Hash canonical obligations, outstanding tasks, decision identities, counts and route bindings. Serialize shared writes by existing owner leases and ref transactions. Reserve before writing, verify before completion and block interrupted transitions. Legitimate pending clear after verified success records expected absence. Preserve unrelated scopes on retry.
3. Verify GREEN through the scoped runner and commit this behavior.

**Done when:**
- [test] After legitimate repair or pending finding clearance, resuming either gate recognizes the updated evidence and preserves sibling obligations, including open routes and budget counts.
- [test] After an interrupted evidence write or stale concurrent update, resuming either gate refuses uncertain continuity and preserves the winning state, including its generation and pending duties.

**Files:** src/conductor/src/engine/kickback-ledger.ts; src/conductor/src/engine/routing/route-record-store.ts; src/conductor/src/engine/conductor.ts; src/conductor/src/engine/review-admission.ts; src/conductor/test/engine/review-admission-4.test.ts; src/conductor/src/engine/remediation-case-store.ts; src/conductor/src/engine/prd-widening-capture.ts

### Task 5: Validate bounded reviewer inputs
**Story:** Story 3
**Type:** happy-path
**Dependencies:** Task 4

**Steps:**
1. Write failing integration tests for the checks below in review-admission-5.test.ts. Verify RED.
2. Apply history verification before each projection. Read PRD laps and widening and join validated ledger plus routed pending findings through existing parsers. Fail missing stack identity or unreadable route instead of skipping lookup. Use the existing PRD history byte limit on serialized as-built prior findings as well. Show actual and allowed sizes. Never trim.
3. Verify GREEN through the scoped runner and commit this behavior.

**Done when:**
- [test] With verified prior evidence within limits, dispatch through either step runner delivers the complete applicable prior context to a fake reviewer, including routed findings and PRD laps respectively.
- [test] Exact limit succeeds and one byte over reports actual and maximum sizes without truncation for each gate.

**Files:** src/conductor/src/engine/prd-audit-projection.ts; src/conductor/src/engine/as-built-projection.ts; src/conductor/src/engine/kickback-ledger.ts; src/conductor/src/engine/review-admission.ts; src/conductor/test/engine/review-admission-5.test.ts

### Task 6: Enforce admission across validation
**Story:** Story 3
**Type:** negative-path
**Dependencies:** Task 5

**Steps:**
1. Write failing integration tests for the checks below in review-admission-6.test.ts. Verify RED.
2. Before dispatch, reuse, group join and settlement, verify authority, current source digests and attempt lineage. Bind results to admitted input even when that attempt writes its own lap. Reject stale returns before side effects, including automatic case resolution. Preserve siblings. Route a named needs-human halt with fault token and recovery instructions. Emit review_history_unavailable through existing event emitter and renderers.
3. Verify GREEN through the scoped runner and commit this behavior.

**Done when:**
- [test] For either gate with missing required, corrupt, ambiguously bound or over-limit history, attempted dispatch or cached reuse reports gate, source, cause and recovery action, makes zero provider calls, never passes or invents continuity, and leaves evidence intact.
- [test] When evidence is lost during review, a returning success from either reviewer cannot settle that gate or resolve pending repairs.
- [test] The persisted event names the same gate, source and cause as the needs-human halt.

**Files:** src/conductor/src/engine/conductor.ts; src/conductor/src/engine/step-runners.ts; src/conductor/src/engine/review-admission.ts; src/conductor/test/engine/review-admission-6.test.ts; src/conductor/src/types/events.ts; src/conductor/src/engine/daemon-line-shape.ts; src/conductor/src/engine/event-sinks.ts; src/conductor/src/daemon-cli.ts

### Task 7: Authorize scoped operator recovery
**Story:** Story 4
**Type:** negative-path
**Dependencies:** Task 6

**Steps:**
1. Write failing integration tests for the checks below in review-admission-7.test.ts. Verify RED.
2. Register review-history restart --feature <slug> --gate <gate> --fault <token> --rationale <reason> in CLI and pre-dispatch. Use cli-operator-authority.ts and existing dispatch exclusion. Bind token to current generation, blocked gate, identity and failed context. Under lease verify restored enforcement against independent commitments including exact routes, tasks and outstanding approvals. Missing proof, unresolved oversize active duties or unreadable authority refuse. Compare-and-swap a single authorization including evidence digests.
3. Verify GREEN through the scoped runner and commit this behavior.

**Done when:**
- [test] At the CLI, uncertain budgets, open repairs or route duties refuse restart, name the exact blocking records and grant neither permission nor additional allowance.
- [test] Unauthorized, stale, replayed or reasonless recovery produces no new authorization and starts no review.
- [test] A valid request durably records operator, reason, fault, gate, generation and verified restoration evidence in the local ref.

**Files:** src/conductor/src/engine/review-history-cli.ts; src/conductor/src/engine/review-admission.ts; src/conductor/test/engine/review-admission-7.test.ts; src/conductor/src/cli.ts; src/conductor/src/cli-pre-dispatch.ts

### Task 8: Apply authorized fresh review
**Story:** Story 4
**Type:** happy-path
**Dependencies:** Task 7

**Steps:**
1. Write failing integration tests for the checks below in review-admission-8.test.ts. Verify RED.
2. Consume authorization once before dispatch and invalidate old gate reuse. Rotate PRD lap bytes out of active input under reserved transition. Exclude discarded reviewer context on either gate, retaining verified active widening and remediation obligations in full. Revalidate before consumption and settlement. Emit review_history_restarted through existing spine. Document command, limitations, restoration and no-bypass rules.
3. Verify GREEN through the scoped runner and commit this behavior.

**Done when:**
- [test] With restored verified enforcement records, an explicit operator restart with reason through CLI and resume durably attributes the choice to actor and reason for just the blocked gate, runs a fresh review without discarded judgments, preserves active obligations and leaves sibling state intact.
- [test] After restart the event ledger names the gate and recovery generation. A later restart of the process retains authorization lineage without consuming it twice.
- [test] If enforcement changes after authorization, neither gate consumes stale permission or reuses a previous PASS.

**Files:** src/conductor/src/engine/conductor.ts; src/conductor/src/engine/prd-audit-history.ts; src/conductor/src/engine/review-admission.ts; src/conductor/test/engine/review-admission-8.test.ts; src/conductor/src/types/events.ts; src/conductor/src/engine/daemon-line-shape.ts; src/conductor/src/engine/event-sinks.ts; src/conductor/src/daemon-cli.ts; README.md; docs/reference/cli.md; docs/runbooks/stalled-or-stuck-feature.md; docs/reference/artifacts.md; docs/explanation/gates.md

## Integration Points

Task 2 owns creation and resume. Task 4 owns writer consistency. Task 5 owns step input, Task 6 owns validation and halt effects, Task 7 owns authorization and Task 8 owns the restart flow.

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D1 | no-change | none | Classification remains a reviewer judgment. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D2 | no-change | none | Finding contract and validation remain intact. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D3 | no-change | none | Keep bounded BUILD routing. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D4 | no-change | none | No cap change. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D5 | no-change | none | Retain existing plan appender. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D6 | no-change | none | Successful review still projects every active finding. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D7 | task | task-4, task-5 | With verified prior evidence within limits, dispatch through either step runner delivers the complete applicable prior context to a fake reviewer, including routed findings and PRD laps respectively. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D8 | no-change | none | Existing routing precedence stays intact. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D9 | no-change | none | Continue binding existing tasks without growth. |
| adr-2026-12-13-prd-audit-lap-history#D1 | task | task-2, task-8 | With restored verified enforcement records, an explicit operator restart with reason through CLI and resume durably attributes the choice to actor and reason for just the blocked gate, runs a fresh review without discarded judgments, preserves active obligations and leaves sibling state intact. |
| adr-2026-12-13-prd-audit-lap-history#D2 | no-change | none | Existing per-attempt ordinal policy remains. |
| adr-2026-12-13-prd-audit-lap-history#D3 | no-change | none | Preserve recorded decisions and authority. |
| adr-2026-12-13-prd-audit-lap-history#D4 | task | task-3 | A disposition and repair update advance the expected digest and retain earlier attempts. |
| adr-2026-12-13-prd-audit-lap-history#D5 | no-change | none | Retain failure on unreadable writes. |
| adr-2026-12-13-prd-audit-lap-history#D6 | task | task-5, task-6 | For either gate with missing required, corrupt, ambiguously bound or over-limit history, attempted dispatch or cached reuse reports gate, source, cause and recovery action, makes zero provider calls, never passes or invents continuity, and leaves evidence intact. |
| adr-2026-12-13-prd-audit-lap-history#D7 | no-change | none | History never grants approval. |
| adr-2026-12-13-prd-audit-lap-history#D8 | no-change | none | Existing lap events stay unchanged. |
| adr-2026-12-19-review-history-admission#D1 | task | task-1, task-2 | Through feature creation and first dispatch, proven new creation authorizes first use with empty prior context independently for both gates. |
| adr-2026-12-19-review-history-admission#D2 | task | task-3, task-4 | After legitimate repair or pending finding clearance, resuming either gate recognizes the updated evidence and preserves sibling obligations, including open routes and budget counts. |
| adr-2026-12-19-review-history-admission#D3 | task | task-5, task-6 | For either gate with missing required, corrupt, ambiguously bound or over-limit history, attempted dispatch or cached reuse reports gate, source, cause and recovery action, makes zero provider calls, never passes or invents continuity, and leaves evidence intact. |
| adr-2026-12-19-review-history-admission#D4 | task | task-7, task-8 | With restored verified enforcement records, an explicit operator restart with reason through CLI and resume durably attributes the choice to actor and reason for just the blocked gate, runs a fresh review without discarded judgments, preserves active obligations and leaves sibling state intact. |

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given proven new feature creation, when either gate first runs, then it admits empty prior context as first use. | 2 | "Through feature creation and first dispatch, proven new creation authorizes first use with empty prior context independently for both gates." | diff-local |
| Story 1 negative: Given an existing branch with lost local state, when the engine resumes without independent proof of first use, then neither gate claims first use or clears surviving evidence. | 2 | "On resume of an existing branch with lost local state and no independent first-use proof, neither gate claims first use or clears surviving evidence. Compare ledger and history bytes for attached, reused and fetched branches." | diff-local |
| Story 2 happy: Given a legitimate repair or pending finding clearance, when review resumes, then both gates recognize the updated evidence and preserve sibling obligations. | 4 | "After legitimate repair or pending finding clearance, resuming either gate recognizes the updated evidence and preserves sibling obligations, including open routes and budget counts." | diff-local |
| Story 2 negative: Given an interrupted evidence write or stale concurrent update, when either gate resumes, then it refuses uncertain continuity and preserves the winning state. | 4 | "After an interrupted evidence write or stale concurrent update, resuming either gate refuses uncertain continuity and preserves the winning state, including its generation and pending duties." | diff-local |
| Story 3 happy: Given verified prior evidence within limits, when either gate dispatches, then the reviewer receives the complete applicable prior context. | 5 | "With verified prior evidence within limits, dispatch through either step runner delivers the complete applicable prior context to a fake reviewer, including routed findings and PRD laps respectively." | diff-local |
| Story 3 negative: Given missing required, corrupt, ambiguously bound or over-limit history for either gate, when dispatch or cached reuse is attempted, then the operator sees the gate, source, cause and recovery action without a dispatch, pass or invented continuity. | 6 | "For either gate with missing required, corrupt, ambiguously bound or over-limit history, attempted dispatch or cached reuse reports gate, source, cause and recovery action, makes zero provider calls, never passes or invents continuity, and leaves evidence intact." | diff-local |
| Story 3 negative: Given loss during review, when a successful result returns, then it cannot settle the gate or resolve pending repairs. | 6 | "When evidence is lost during review, a returning success from either reviewer cannot settle that gate or resolve pending repairs." | diff-local |
| Story 4 happy: Given restored and verified enforcement records, when an operator explicitly restarts one blocked gate with a reason, then the choice is durably attributed and that gate runs a fresh review without discarded judgments while preserving active obligations. | 8 | "With restored verified enforcement records, an explicit operator restart with reason through CLI and resume durably attributes the choice to actor and reason for just the blocked gate, runs a fresh review without discarded judgments, preserves active obligations and leaves sibling state intact." | diff-local |
| Story 4 negative: Given uncertain budgets, open repairs or route duties, when restart is requested, then the exact blocking records are named and neither permission nor extra allowance is granted. | 7 | "At the CLI, uncertain budgets, open repairs or route duties refuse restart, name the exact blocking records and grant neither permission nor additional allowance." | diff-local |
| Story 4 negative: Given unauthorized, stale, replayed or reasonless recovery, when submitted, then no new authorization is issued and no review is started. | 7 | "Unauthorized, stale, replayed or reasonless recovery produces no new authorization and starts no review." | diff-local |
