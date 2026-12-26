# Implementation Plan: Reconcile PRD audit findings

**Date:** 2026-12-25
**Stories:** .docs/stories/prd-audit-re-raises-reworded-findings-as-new-oblig.md
**Conflict check:** Clean as of 2026-12-25

## Summary

Keep one obligation across paraphrases in the existing audit invocation. Seven tasks in one PR. Test each change through the scoped runner with local provider fakes.

## Technical Approach

The existing reviewer judges identity and evidence. A top-level collection keyed by current criterion id or presentation ordinal links each fresh non-PASS entry to earlier admitted audit finding ids. Current keys identify entries only within this response. Keep grade fields unchanged. The engine enforces coverage, source provenance, authority and admission. A validated edge points backwards to a prior lap. Follow same and recurrence edges to the original obligation, with materially-changed starting a distinct obligation retaining its predecessor for explanation. Multiple current sources can reference one obligation. Preserve each source. Never match by string similarity or treat a shared owner as identity.

## Prerequisites

Use existing bounded history from #2440. Preserve verified history admission under #3128 and opt-in comparisons under #3746 wherever present. Do not implement those features here. At build entry check their merged surfaces. If a required hook is incompatible, return to design. Keep the current widening coordinator authoritative for no-owner decisions. Preserve supported provider schemas and one review call.

## Tasks

### Task 1: Validate one comparison per current finding
**Story:** Story 1
**Type:** infrastructure
**Dependencies:** none

**Steps:**
1. Add failing validator and native schema tests. Verify RED.
2. Extend PRD_AUDIT_JUDGMENT_SCHEMA and validatePrdAuditJudgment with reconciliations. Require exact source kind and key, relation, nonblank reason and priorIds array. Accept same, recurrence and materially-changed with one prior id, new with zero, and needs-human with distinct admitted candidate ids. Supply earlier ids in the judgment context. Reject extra fields. Keep existing validator calls without live context for historical decoding only. Update just the audit schema digest using SHA256 of JSON.stringify on the exported schema.
3. Verify GREEN and commit.

**Done when:**
- [test] The validator accepts a mixed report with reworded criterion and reordered NC sources, all four reasoned relations and an uncertain row. PASS entries contribute no rows.
- [test] Missing, duplicate, self, foreign, stale, unknown, extra, disallowed-cardinality and blank-reason rows produce source-specific diagnostics and no valid result. The routing schema guard passes with unchanged as-built digest.

**Files:** src/conductor/src/engine/prd-audit-contract.ts; src/conductor/test/engine/prd-audit-contract.test.ts; src/conductor/test/fixtures/routing/gate-verdict-schema-digests.json

### Task 2: Keep links on the verdict and every recorded lap
**Story:** Story 2
**Type:** infrastructure
**Dependencies:** Task 1

**Steps:**
1. Add failing storage and replay tests. Verify RED.
2. Carry typed comparisons with the validated judgment through the exact persisted verdict reader and writer. Attach each row to the corresponding engine-stamped lap source by kind and key. Preserve earlier v1 records without comparisons as historical input only. Validate the present form strictly, including backward-only references, rejecting dangling links and mutation of a cited source. Preserve original comparison on disposition update. Keep existing atomic write and admission guards.
3. Verify GREEN and commit.

**Done when:**
- [test] Persisting a verdict, repeating a disposition and repair receipt and reopening from disk retains one source link, reason, authority and receipt, including an unresolved finding with candidate ids.
- [test] A legacy lap remains readable without fabricated relationships. Run the next audit with a readable legacy lap and verify old evidence remains readable without fabricated relationships. Corrupt links and overwriting a referenced predecessor fail before replacing history. Failed writes surface as persistence errors.

**Files:** src/conductor/src/engine/prd-audit-verdict-store.ts; src/conductor/src/engine/prd-audit-history.ts; src/conductor/test/engine/prd-audit-verdict-store.test.ts; src/conductor/test/engine/prd-audit-history.test.ts

### Task 3: Return prior comparisons in bounded reviewer input
**Story:** Story 2
**Type:** happy-path
**Dependencies:** Task 2

**Steps:**
1. Add failing projection tests. Verify RED.
2. Include recorded relations and reasons in existing projected laps alongside dispositions and repair status. Preserve the evidence path and digest. Use only admitted earlier laps from the active context and exclude the dispatching attempt. Retain existing byte limits.
3. Verify GREEN and commit.

**Done when:**
- [test] Building the next projection after restart exposes the earlier NC source, criterion link, reason and repair status alongside decisions without the current attempt or other gate findings. Through the next audit call the fake reviewer receives the relationship after restart, disposition and repair updates, including its original link, reason, authority and receipt exactly once.
- [test] Invalid or excessive history returns a named input fault. Rotated evidence contributes no eligible prior ids.

**Files:** src/conductor/src/engine/prd-audit-projection.ts; src/conductor/test/engine/prd-audit-projection.test.ts

### Task 4: Request and enforce a single audit judgment
**Story:** Story 1
**Type:** happy-path
**Dependencies:** Task 3

**Steps:**
1. Add failing runner tests with a fake provider. Verify RED.
2. Supply exact admitted ids from the dispatched projection on every live validation. Instruct the existing reviewer to compare evidence, prior dispositions and decisions, explaining substantive differences, failed repairs and ambiguous identity. Require new for first-seen sources without an applicable predecessor. Presentation drift alone is same. Keep malformed responses on the existing structured fault path. Persist valid needs-human rows and block before any dispatch of work or pass, naming source, candidates and reason. Reject conflicting prior links or closure claims when the optional verified-repair comparison references the same blocker and repair. Never grant extensions here.
3. Document operator diagnostics, human review and authority in the README and gate guide. Verify GREEN and commit.

**Done when:**
- [test] Serial and grouped audit entry with a fake reviewer uses one audit invocation to deliver prior decisions and evidence references and persist reasoned same, recurrence, materially-changed and new links across both source kinds. Assert the same response records the reason and actual earlier finding id for each rephrased criterion and reordered NC despite changed local ids. Assert recurrence for a failed repair and a returned defect, materially-changed for a substantive change and new for absent predecessors, each with its supporting evidence explanation.
- [test] Missing comparisons, stale ids and contradictory evidence block acceptance. Ambiguity preserves source, candidates and reason in durable history and surfaces a human stop with no automatic repair or approval.
- [test] A failed history write blocks the audit and names the failed record. With a conflicting comparison the gate grants neither approval nor a pass from the relationship. A first review with new rows succeeds through normal validation.

**Files:** src/conductor/src/engine/step-runners.ts; skills/prd-audit/SKILL.md; src/conductor/test/engine/step-runners-prd-audit.test.ts; README.md; docs/explanation/gates.md

### Task 5: Preserve scoped retry provenance
**Story:** Story 2
**Type:** happy-path
**Dependencies:** Task 4

**Steps:**
1. Add failing scoped review tests. Verify RED.
2. Join fresh comparisons with retained settled criterion comparisons by the engine judging attempt in the existing scoped join. Preserve original source and reason. Never request retained rows from the provider. Fall back to full review before dispatch if prior non-PASS evidence lacks provenance or current admission. Apply the same protection to cached success. Preserve existing replay invalidation.
3. Verify GREEN and commit.

**Done when:**
- [test] A scoped audit retaining a settled over-scope judgment sends only fresh criteria and preserves original comparison provenance through join, persistence and next projection without creating another obligation.
- [test] Legacy missing provenance or invalidated evidence prevents cached reuse and selects a complete admitted audit or explicit history fault before any scoped call.

**Files:** src/conductor/src/engine/step-runners.ts; src/conductor/src/engine/prd-audit-verdict-store.ts; src/conductor/test/engine/step-runners-prd-audit.test.ts

### Task 6: Constrain repeat repair plans to authorized owner work
**Story:** Story 3
**Type:** happy-path
**Dependencies:** Task 5

**Steps:**
1. Add failing projection, contract and repair admission tests. Verify RED.
2. Carry the validated relation and obligation root into each prd-criterion required reference and planner prompt. For same and recurrence enforce existing-task with the current verified owner or halt. Reject append and unrelated owners. For shared roots require consistent owner binding or halt. Retain all source references and deduplicate actual work at existing flat and routed admission. Reuse pending receipts on replay. Keep growth, lap, refusal and extension checks with their owners.
3. Verify GREEN and commit.

**Done when:**
- [test] Flat and routed repair entry for reworded and recurring FIXABLE sources on one obligation produces one authorized existing task, no growth, the recorded reopening reason and one ordinary charge at actual settlement. Replaying the same receipt adds no work or charge.
- [test] Append on a repeat, missing or conflicting owners, and exhausted budgets block with the reason and no new task or allowance. Materially changed and new findings retain ordinary current routing and recorded reasons. For both materially changed and new findings assert that current evidence and ordinary authority determine whether repair may proceed, exercising allowed and blocked repairs and checking the report explains each result.

**Files:** src/conductor/src/engine/remediation-projection.ts; src/conductor/src/engine/remediation-plan-contract.ts; src/conductor/src/engine/conductor.ts; src/conductor/test/engine/remediation-projection.test.ts; src/conductor/test/engine/remediation-plan-contract.test.ts; src/conductor/test/prd-audit-kickback.test.ts

### Task 7: Preserve widening authority on reconciled reports
**Story:** Story 3
**Type:** negative-path
**Dependencies:** Task 6

**Steps:**
1. Add failing classification integration tests. Verify RED.
2. Carry comparison reasons into existing over-scope diagnostic output without changing the decision lookup. Enforce unresolved stops on stored verdict reuse. Keep criterion decisions scoped to the criterion and no-owner decisions scoped to original behavior by existing reconciliation. Refusal rework stays keyed to the existing decision. Preserve current independent evidence and policy checks.
3. Verify GREEN and commit.

**Done when:**
- [test] Through over-scope routing, a rephrased approved criterion and a renumbered NC with verified same behavior retain the original decision without another offer. A refusal replay preserves one rework identity.
- [test] An autonomous dismissal, unrelated acceptance or unresolved comparison cannot approve or pass a visible over-scope finding. The diagnostic identifies the source and reason even after restart.

**Files:** src/conductor/src/engine/prd-widening-coordinator.ts; src/conductor/src/engine/prd-widening-classification.ts; src/conductor/test/engine/prd-audit-scope-typed.test.ts

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-12-13-prd-audit-lap-history#D1 | no-change | none | Preserve atomic storage and feature admission. |
| adr-2026-12-13-prd-audit-lap-history#D2 | task | task-1, task-2, task-4, task-5 | persist reasoned same, recurrence, materially-changed and new links across both source kinds |
| adr-2026-12-13-prd-audit-lap-history#D3 | no-change | none | Dispositions still mirror recorded decisions. |
| adr-2026-12-13-prd-audit-lap-history#D4 | no-change | none | Receipt accounting stays with existing repair admission. |
| adr-2026-12-13-prd-audit-lap-history#D5 | no-change | none | Existing persistence failures remain blocking. |
| adr-2026-12-13-prd-audit-lap-history#D6 | task | task-3 | Building the next projection after restart exposes the earlier NC source, criterion link, reason and repair status alongside decisions |
| adr-2026-12-13-prd-audit-lap-history#D7 | task | task-6, task-7 | A refusal replay preserves one rework identity. |
| adr-2026-12-13-prd-audit-lap-history#D8 | no-change | none | Existing lap event reports changed writes. |
