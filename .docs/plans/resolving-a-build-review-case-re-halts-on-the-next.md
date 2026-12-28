# Implementation Plan: Make progress after resolving review cases

**Design:** adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication D2 and D3 as amended for #3732
**Stories:** .docs/stories/resolving-a-build-review-case-re-halts-on-the-next.md
**Conflict check:** Clean

## Technical Approach

Extend the existing shared review path. Keep the case store authoritative for decisions and the event spine authoritative for authorized clearance. Preserve the previous work-order attempt record before replacing it. Every fixture uses fake providers, identities, interactive input and external effects. Use temporary local state and scripted adjudication with a finite call allowance. Only the dispatch and restart proofs need the conductor loop. Stop at first BUILD or terminal refusal with a strict turn ceiling and fail on unexpected provider calls. No human intervention during BUILD or SHIP.

## Tasks

### Task 1: Retain prerequisite evidence
**Story:** Story 3 S3.1
**Type:** happy-path
**Dependencies:** none
**Files:** `src/conductor/src/engine/remediation-case-artifact.ts`, `src/conductor/src/engine/remediation-case-validator.ts`, `skills/remediate/SKILL.md`, `src/conductor/test/engine/remediation-case-artifact.test.ts`

**Steps:**
1. Add the retain prerequisite evidence fixture in src/conductor/test/engine/remediation-case-artifact.test.ts through readRemediationCaseJudgement and validateRemediationCaseGraph. Confirm RED with scoped-run.
2. Extend the two strict action row formats with optional requiresCases plus bounded nonblank rationale or an explicit unknown state. Require unique references to this graph. Preserve evidence through normalization and teach the existing judge to name prerequisites for every action including an empty list for positive independence.
3. Verify GREEN through scoped-run and commit “Retain prerequisite evidence”.

**Done when:**
- [test] Exercise readRemediationCaseJudgement and validateRemediationCaseGraph with a repair with explicit independence and a grounded reason. When either review format is validated, assert that the repair retains its independence evidence.
- [test] Compare normalized action references and reason to the supplied rows in both modes. No second judgment is requested.

### Task 2: Reject invalid graphs
**Story:** Story 3 S3.2
**Type:** negative-path
**Dependencies:** Task 1
**Files:** `src/conductor/src/engine/remediation-case-validator.ts`, `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/test/engine/build-review-adjudication-coordinator.test.ts`

**Steps:**
1. Add the reject invalid graphs fixture in src/conductor/test/engine/build-review-adjudication-coordinator.test.ts through coordinateBuildReviewAdjudication. Confirm RED with scoped-run.
2. Reject self-reference, cycles and references outside the canonical graph before mutation. Exercise the real validator with scripted judgments.
3. Verify GREEN through scoped-run and commit “Reject invalid graphs”.

**Done when:**
- [test] Exercise coordinateBuildReviewAdjudication with a cyclic or foreign prerequisite. When the graph is validated, assert that the judgment is rejected before any effect.
- [test] Compare case and charge stores before and after rejection and assert no order is published.

### Task 3: Collect the complete stop before reservation
**Story:** Story 1 S1.1
**Type:** happy-path
**Dependencies:** Task 2
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/remediation-case-reconciler.ts`, `src/conductor/src/engine/remediation-case-store.ts`, `src/conductor/test/engine/build-review-outcome.test.ts`

**Steps:**
1. Add the collect the complete stop before reservation fixture in src/conductor/test/engine/build-review-outcome.test.ts through applyBuildReviewOutcome. Confirm RED with scoped-run.
2. Extract a pure projection of reconciler owner selection, including converged bindings, after carry, demotion and residual checks. Replace the three first-stop returns with one scan. Under the store lease validate unchanged inputs, link all blocking sources together and persist a strict optional pending batch with opaque ID, scope, aggregate, plan, tree, policy, action history, prior attempts and validated graph. Preserve older states. Retain each reason-specific event and recovery text including regression and cap guidance.
3. Verify GREEN through scoped-run and commit “Collect the complete stop before reservation”.

**Done when:**
- [test] Exercise applyBuildReviewOutcome with two attempted repeats, a regression and an exhausted lineage. When review stops, assert that one halt lists all four cases with reasons and scoped recovery actions.
- [test] Inspect the single halt reason, four distinct case events and persisted source links for explicit and converged owners. No sibling reservation occurs and a legacy store remains readable.

### Task 4: Exclude settled cases
**Story:** Story 1 S1.2
**Type:** negative-path
**Dependencies:** Task 3
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/remediation-case-reconciler.ts`, `src/conductor/test/engine/build-review-adjudication-coordinator.test.ts`

**Steps:**
1. Add the exclude settled cases fixture in src/conductor/test/engine/build-review-adjudication-coordinator.test.ts through coordinateBuildReviewAdjudication. Confirm RED with scoped-run.
2. Recheck operator carry and accepted sources under lease before committing the batch and refresh after awaited emissions. Preserve evidence for live repeats.
3. Verify GREEN through scoped-run and commit “Exclude settled cases”.

**Done when:**
- [test] Exercise coordinateBuildReviewAdjudication with a settled case beside two live repeats. When review stops, assert that the settled case is absent and neither repeat receives a charge.
- [test] Compare live case IDs and an unchanged kickback ledger after simulated concurrent acceptance.

### Task 5: Forecast each resolution
**Story:** Story 2 S2.1
**Type:** happy-path
**Dependencies:** Task 4
**Files:** `src/conductor/src/engine/build-review-adjudication.ts`, `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/test/engine/build-review-outcome.test.ts`

**Steps:**
1. Add the forecast each resolution fixture in src/conductor/test/engine/build-review-outcome.test.ts through applyBuildReviewOutcome. Confirm RED with scoped-run.
2. Use a shared pure projection of current admission, remaining prerequisites and limits. Simulate removing one blocker at a time without effects. Render exact ready and still-held repair references alongside each reason, ordinary recovery action and batch identifier.
3. Verify GREEN through scoped-run and commit “Forecast each resolution”.

**Done when:**
- [test] Exercise applyBuildReviewOutcome with repair X waiting only for A and repair Y waiting for A and B. When review reports both blockers, assert that resolving A previews BUILD for X alone and resolving B alone previews waiting for A.
- [test] Read the halt detail in both case formats. Verify A frees X only, B frees neither, and no preview writes an order.

### Task 6: Distinguish no work from waiting
**Story:** Story 2 S2.2
**Type:** negative-path
**Dependencies:** Task 5
**Files:** `src/conductor/src/engine/build-review-adjudication.ts`, `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `README.md`, `docs/runbooks/stalled-or-stuck-feature.md`, `src/conductor/test/engine/build-review-outcome.test.ts`

**Steps:**
1. Add the distinguish no work from waiting fixture in src/conductor/test/engine/build-review-outcome.test.ts through applyBuildReviewOutcome. Confirm RED with scoped-run.
2. Distinguish remaining obstacles from no pending repair. Explain conditional forecasts, unchanged retry limits, scoped recovery and pending decisions in README and recovery guide.
3. Verify GREEN through scoped-run and commit “Distinguish no work from waiting”.

**Done when:**
- [test] Exercise applyBuildReviewOutcome with a sole repeat with no remaining repair. When review shows its resolution preview, assert that the preview says no repair remains and promises no BUILD.
- [test] Inspect the no-work explanation in the halt text and absence of any repair directive.

### Task 7: Hold uncertain prerequisites
**Story:** Story 3 S3.3
**Type:** negative-path
**Dependencies:** Task 5
**Files:** `src/conductor/src/engine/build-review-adjudication.ts`, `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/test/engine/build-review-adjudication-coordinator.test.ts`

**Steps:**
1. Add the hold uncertain prerequisites fixture in src/conductor/test/engine/build-review-adjudication-coordinator.test.ts through coordinateBuildReviewAdjudication. Confirm RED with scoped-run.
2. In partial projection hold missing evidence, unknown independence and transitive dependants. Keep ordinary admission when no repeat is implicated.
3. Verify GREEN through scoped-run and commit “Hold uncertain prerequisites”.

**Done when:**
- [test] Exercise coordinateBuildReviewAdjudication with an unknown or missing independence judgment. When a partial resume is evaluated, assert that the uncertain repair stays held.
- [test] Assert withheld IDs absent from ready output and named in the waiting preview.

### Task 8: Bind clearance to the halted batch
**Story:** Story 4 S4.1
**Type:** happy-path
**Dependencies:** Task 3
**Files:** `src/conductor/src/engine/halt-clear-cli.ts`, `src/conductor/src/engine/remediation-case-store.ts`, `src/conductor/src/types/events.ts`, `src/conductor/test/engine/halt-clear-cli.test.ts`

**Steps:**
1. Add the bind clearance to the halted batch fixture in src/conductor/test/engine/halt-clear-cli.test.ts through dispatchHaltClearCommand. Confirm RED with scoped-run.
2. Validate the exact engine-rendered repeat halt against the active scoped pending batch. Add optional batch ID and child to halt_clear_authorized, retaining existing feature and audit-before-clear. Require successful marker clearance to activate. Use the existing authorization and event persistence path.
3. Verify GREEN through scoped-run and commit “Bind clearance to the halted batch”.

**Done when:**
- [test] Exercise dispatchHaltClearCommand with a scoped repeat halt. When the operator clears it, assert that the clearance event names its batch and feature scope.
- [test] Compare the stored event to the exact flat and child batch IDs and scope and verify ordinary unrelated clears retain their old shape.

### Task 9: Fence unauthorized resumes
**Story:** Story 4 S4.2
**Type:** negative-path
**Dependencies:** Task 7, Task 8
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/remediation-case-store.ts`, `src/conductor/src/engine/conductor.ts`, `src/conductor/test/engine/build-review-outcome.test.ts`

**Steps:**
1. Add the fence unauthorized resumes fixture in src/conductor/test/engine/build-review-outcome.test.ts through applyBuildReviewOutcome. Confirm RED with scoped-run.
2. Read scoped clearance via existing event history and require no active halt, matching batch and a fresh operator resolution of a listed open case in either order. Recheck against durable case state. Reject foreign, corrupt or outdated evidence before reservation.
3. Verify GREEN through scoped-run and commit “Fence unauthorized resumes”.

**Done when:**
- [test] Exercise applyBuildReviewOutcome with a stale batch, another child or clearance without resolution. When review resumes, assert that no partial order or charge is created.
- [test] Check plan, lap, policy, case and child mismatches, failed marker removal and clearance alone with zero action effects.

### Task 10: Dispatch only ready actions
**Story:** Story 5 S5.1
**Type:** happy-path
**Dependencies:** Task 9
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/build-review-adjudication.ts`, `src/conductor/src/engine/remediation-case-reconciler.ts`, `src/conductor/src/engine/remediation-case-effects.ts`, `src/conductor/src/engine/conductor.ts`, `src/conductor/test/engine/conductor-build-review-adjudication.test.ts`

**Steps:**
1. Add the dispatch only ready actions fixture in src/conductor/test/engine/conductor-build-review-adjudication.test.ts through Conductor.run with bounded scripted steps. Confirm RED with scoped-run.
2. Apply the stored validated graph on unchanged input with expected resolutions removed. Do not dispatch another judge. Use the same projection as preview for actual admission under lease. Reserve only ready actions and retain held sources and attempt evidence. Carry that selection through applyBuildReviewActionEffects, final republish, reducer, repair IDs, retry prompt and normal charged kickback. Exclude held cases from both current and fallback candidates and block PASS while obligations remain.
3. Verify GREEN through scoped-run and commit “Dispatch only ready actions”.

**Done when:**
- [test] Exercise Conductor.run with bounded scripted steps with repeats A and B, independent X, Y requiring A and Z requiring B. When A is resolved and review cleared, assert that BUILD receives X and Y before another repeat halt and B and Z remain pending.
- [test] Capture the first BUILD call, ordered work rows and matching repair IDs, no held task in the retry prompt or free repeat. Exercise both resolution orders relative to clearance. Check pending B and Z after dispatch.

### Task 11: Respect authoritative stops
**Story:** Story 5 S5.2
**Type:** negative-path
**Dependencies:** Task 10
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/remediation-case-effects.ts`, `src/conductor/test/engine/build-review-outcome.test.ts`

**Steps:**
1. Add the respect authoritative stops fixture in src/conductor/test/engine/build-review-outcome.test.ts through applyBuildReviewOutcome. Confirm RED with scoped-run.
2. Apply existing consistency and escalation authority before any partial order, normal budget before BUILD and D5.16–17 limits before action transfer. Preserve ordinary under-limit narrower repairs.
3. Verify GREEN through scoped-run and commit “Respect authoritative stops”.

**Done when:**
- [test] Exercise applyBuildReviewOutcome with exhausted retry budget, blocked consistency or escalation. When a partial resume is requested, assert that no repair dispatch or extra charge occurs.
- [test] Compare the charge ledger and repair route for each refusal including a fourth lineage attempt. Verify normal narrower success below the cap.

### Task 12: Restore the same authorized order
**Story:** Story 6 S6.1
**Type:** happy-path
**Dependencies:** Task 11
**Files:** `src/conductor/src/engine/remediation-case-store.ts`, `src/conductor/src/engine/remediation-case-effects.ts`, `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/conductor.ts`, `src/conductor/test/engine/conductor-build-review-adjudication.test.ts`

**Steps:**
1. Add the restore the same authorized order fixture in src/conductor/test/engine/conductor-build-review-adjudication.test.ts through Conductor.run with a restart after a charge. Confirm RED with scoped-run.
2. Bind selected IDs to their stable effect and batch under the store lease. Recover interrupted publication with the same reservation and ledger key. Preserve held attempted IDs in case state, union them into all later adjudication and settlement reads without putting foreign IDs into a work order. Record consumption at BUILD attempt. Keep remaining obligations until genuine settlement.
3. Verify GREEN through scoped-run and commit “Restore the same authorized order”.

**Done when:**
- [test] Exercise Conductor.run with a restart after a charge with an interruption after charging an eligible order. When the same batch resumes, assert that the same order is recovered with one total charge and retained prior attempts.
- [test] Compare effect and order identity before and after restart, one ledger increment, retained held attempt IDs and no repeat route on subsequent restart.

### Task 13: Invalidate changed evidence
**Story:** Story 6 S6.2
**Type:** negative-path
**Dependencies:** Task 12
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/conductor.ts`, `src/conductor/test/engine/build-review-outcome.test.ts`

**Steps:**
1. Add the invalidate changed evidence fixture in src/conductor/test/engine/build-review-outcome.test.ts through applyBuildReviewOutcome. Confirm RED with scoped-run.
2. Revalidate scope and fingerprints before replay, including current plan, aggregate and tree. Reject stale reservations before provider entry, require fresh review and retain prior attempt limits.
3. Verify GREEN through scoped-run and commit “Invalidate changed evidence”.

**Done when:**
- [test] Exercise applyBuildReviewOutcome with changed plan or tree evidence. When recovery checks the batch, assert that the stale preview cannot dispatch work.
- [test] Inspect changed-plan and changed-tree results independently and assert zero stale dispatches and unchanged ledger.

### Task 14: Settle the resolved batch
**Story:** Story 7 S7.1
**Type:** happy-path
**Dependencies:** Task 10
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/build-review-adjudication.ts`, `src/conductor/test/engine/build-review-outcome.test.ts`

**Steps:**
1. Add the settle the resolved batch fixture in src/conductor/test/engine/build-review-outcome.test.ts through applyBuildReviewOutcome. Confirm RED with scoped-run.
2. Apply live operator authority before repeat classification. When every source is settled retire the batch without erasing history and return through normal finalization.
3. Verify GREEN through scoped-run and commit “Settle the resolved batch”.

**Done when:**
- [test] Exercise applyBuildReviewOutcome with all repeat cases resolved with healthy gates and nothing left to repair. When the same review resumes, assert that review passes without another repeat halt.
- [test] Inspect settled outcome and no further repeat event, charge or judge dispatch for that same fully resolved lap.

### Task 15: Retain infrastructure precedence
**Story:** Story 7 S7.2
**Type:** negative-path
**Dependencies:** Task 14
**Files:** `src/conductor/src/engine/build-review-adjudication-coordinator.ts`, `src/conductor/src/engine/build-review-adjudication.ts`, `src/conductor/test/engine/build-review-outcome.test.ts`

**Steps:**
1. Add the retain infrastructure precedence fixture in src/conductor/test/engine/build-review-outcome.test.ts through applyBuildReviewOutcome. Confirm RED with scoped-run.
2. Preserve the uncovered mechanical lane after content settlement. Exercise retryable and exhausted infrastructure outcomes through the recorded aggregate.
3. Verify GREEN through scoped-run and commit “Retain infrastructure precedence”.

**Done when:**
- [test] Exercise applyBuildReviewOutcome with all repeat cases resolved with an uncovered infrastructure failure. When the review resumes, assert that the infrastructure gate still blocks passage without another repeat halt.
- [test] Assert infrastructure retry or exhaustion respectively with no settled outcome or repeat event.

## Integration Points

Tasks 1–2 own the judgment boundary. Tasks 3–4 own the complete halt and its durable bindings. Tasks 5–7 own forecasts. Tasks 8–9 own authorized clearance. Tasks 10–11 own partial dispatch and safety. Tasks 12–13 own interrupted recovery. Tasks 14–15 own passage and residual infrastructure stops.

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
|---|---|---|---|
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D1 | no-change | none | Mixed lap classification remains upstream. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D2 | task | task-1, task-2, task-7, task-10, task-13 | Exercise readRemediationCaseJudgement and validateRemediationCaseGraph with a repair with explicit independence and a grounded reason. When either review format is validated, assert that the repair retains its independence evidence. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D3 | task | task-3, task-4, task-5, task-6, task-7, task-8, task-9, task-10, task-11, task-12, task-13, task-14, task-15 | Exercise Conductor.run with bounded scripted steps with repeats A and B, independent X, Y requiring A and Z requiring B. When A is resolved and review cleared, assert that BUILD receives X and Y before another repeat halt and B and Z remain pending. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D4 | no-change | none | Confidence screening precedes the batch. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D5 | no-change | none | Existing lineage caps and narrower transfers still determine eligibility. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D6 | no-change | none | Deferral filing rules remain unchanged. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D7 | no-change | none | Demotion still precedes the judgment. |

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
|---|---|---|---|
| Story 3 happy: Given a repair with explicit independence and a grounded reason, when either review format is validated, then the repair retains its independence evidence. | 1 | "[test] Exercise readRemediationCaseJudgement and validateRemediationCaseGraph with a repair with explicit independence and a grounded reason. When either review format is validated, assert that the repair retains its independence evidence." | diff-local |
| Story 3 negative: Given a cyclic or foreign prerequisite, when the graph is validated, then the judgment is rejected before any effect. | 2 | "[test] Exercise coordinateBuildReviewAdjudication with a cyclic or foreign prerequisite. When the graph is validated, assert that the judgment is rejected before any effect." | diff-local |
| Story 1 happy: Given two attempted repeats, a regression and an exhausted lineage, when review stops, then one halt lists all four cases with reasons and scoped recovery actions. | 3 | "[test] Exercise applyBuildReviewOutcome with two attempted repeats, a regression and an exhausted lineage. When review stops, assert that one halt lists all four cases with reasons and scoped recovery actions." | diff-local |
| Story 1 negative: Given a settled case beside two live repeats, when review stops, then the settled case is absent and neither repeat receives a charge. | 4 | "[test] Exercise coordinateBuildReviewAdjudication with a settled case beside two live repeats. When review stops, assert that the settled case is absent and neither repeat receives a charge." | diff-local |
| Story 2 happy: Given repair X waiting only for A and repair Y waiting for A and B, when review reports both blockers, then resolving A previews BUILD for X alone and resolving B alone previews waiting for A. | 5 | "[test] Exercise applyBuildReviewOutcome with repair X waiting only for A and repair Y waiting for A and B. When review reports both blockers, assert that resolving A previews BUILD for X alone and resolving B alone previews waiting for A." | diff-local |
| Story 2 negative: Given a sole repeat with no remaining repair, when review shows its resolution preview, then the preview says no repair remains and promises no BUILD. | 6 | "[test] Exercise applyBuildReviewOutcome with a sole repeat with no remaining repair. When review shows its resolution preview, assert that the preview says no repair remains and promises no BUILD." | diff-local |
| Story 3 negative: Given an unknown or missing independence judgment, when a partial resume is evaluated, then the uncertain repair stays held. | 7 | "[test] Exercise coordinateBuildReviewAdjudication with an unknown or missing independence judgment. When a partial resume is evaluated, assert that the uncertain repair stays held." | diff-local |
| Story 4 happy: Given a scoped repeat halt, when the operator clears it, then the clearance event names its batch and feature scope. | 8 | "[test] Exercise dispatchHaltClearCommand with a scoped repeat halt. When the operator clears it, assert that the clearance event names its batch and feature scope." | diff-local |
| Story 4 negative: Given a stale batch, another child or clearance without resolution, when review resumes, then no partial order or charge is created. | 9 | "[test] Exercise applyBuildReviewOutcome with a stale batch, another child or clearance without resolution. When review resumes, assert that no partial order or charge is created." | diff-local |
| Story 5 happy: Given repeats A and B, independent X, Y requiring A and Z requiring B, when A is resolved and review cleared, then BUILD receives X and Y before another repeat halt and B and Z remain pending. | 10 | "[test] Exercise Conductor.run with bounded scripted steps with repeats A and B, independent X, Y requiring A and Z requiring B. When A is resolved and review cleared, assert that BUILD receives X and Y before another repeat halt and B and Z remain pending." | diff-local |
| Story 5 negative: Given exhausted retry budget, blocked consistency or escalation, when a partial resume is requested, then no repair dispatch or extra charge occurs. | 11 | "[test] Exercise applyBuildReviewOutcome with exhausted retry budget, blocked consistency or escalation. When a partial resume is requested, assert that no repair dispatch or extra charge occurs." | diff-local |
| Story 6 happy: Given an interruption after charging an eligible order, when the same batch resumes, then the same order is recovered with one total charge and retained prior attempts. | 12 | "[test] Exercise Conductor.run with a restart after a charge with an interruption after charging an eligible order. When the same batch resumes, assert that the same order is recovered with one total charge and retained prior attempts." | diff-local |
| Story 6 negative: Given changed plan or tree evidence, when recovery checks the batch, then the stale preview cannot dispatch work. | 13 | "[test] Exercise applyBuildReviewOutcome with changed plan or tree evidence. When recovery checks the batch, assert that the stale preview cannot dispatch work." | diff-local |
| Story 7 happy: Given all repeat cases resolved with healthy gates and nothing left to repair, when the same review resumes, then review passes without another repeat halt. | 14 | "[test] Exercise applyBuildReviewOutcome with all repeat cases resolved with healthy gates and nothing left to repair. When the same review resumes, assert that review passes without another repeat halt." | diff-local |
| Story 7 negative: Given all repeat cases resolved with an uncovered infrastructure failure, when the review resumes, then the infrastructure gate still blocks passage without another repeat halt. | 15 | "[test] Exercise applyBuildReviewOutcome with all repeat cases resolved with an uncovered infrastructure failure. When the review resumes, assert that the infrastructure gate still blocks passage without another repeat halt." | diff-local |

### Task rem-prd-audit-3r1: Add scoped cap-recovery guidance (inspect findings, accept or fix, clear halt) to the exhausted-lineage stop line in build-review-adjudication-coordinator.ts, and strengthen the 'collects every repeat stop before reserving a sibling action' test in build-review-outcome.test.ts to assert the scoped recovery action on each of the four stop lines (two repeats, the regression, the exhausted lineage), not only the case IDs
**Gate:** prd-audit
**Rationale:** This is conforming implementation and test drift inside approved Task 3, so it needs no architecture, product, or plan decision. Task 3 Step 2 requires the collected stop to 'retain each reason-specific event and recovery text including regression and cap guidance', and its Done-when requires that one halt list all four cases with reasons and scoped recovery actions. As built, the exhausted-lineage stop (build-review-adjudication-coordinator.ts:2202) emits only 'semantic remediation case recurrence limit <id>: lineage … has N applied attempts (limit 3)' and gives no recovery action. The cap recovery (inspect findings, then accept or fix, then clear) appears only in docs/runbooks/stalled-or-stuck-feature.md. The test 'collects every repeat stop before reserving a sibling action' in build-review-outcome.test.ts checks only case IDs. The repair stays inside Task 3's Files list. It must keep the existing repeat resolve-case and regression accept lines, the four semantic_repeat_halt events, and the no-reservation assertions.
**Criterion:** S1.1
**Parent task:** 3
**Done when:**
- [test] S1.1 is satisfied by this task.
- The repair for task rem-prd-audit-3r1 is committed and its targeted tests pass.

### Task rem-prd-audit-10r1: Make the partial-resume evidence check in src/conductor/src/engine/build-review-adjudication-coordinator.ts and build-review-adjudication.ts (inputs from conductor.ts) survive the engine's own .docs/halted/ record commits, for both the tree hash and the aggregate digest, while any other changed path, changed plan, changed review source or unprovable interval still returns stale; and in src/conductor/test/engine/conductor-build-review-adjudication.test.ts add a Conductor.run proof in a real git repository, without mocking currentTreeHash and with the aggregate digest and lap id derived from the current HEAD, where the halt record and its resolved record are really committed between halt and resume, asserting in both resolution orders that BUILD receives X and Y with one charge and no second judge while B and Z stay pending, plus a negative case where a non-bookkeeping commit in the same interval yields no partial dispatch or charge
**Gate:** prd-audit
**Rationale:** This is an implementation and test gap inside approved Task 10, so it needs no architecture, product or plan decision. ADR adr-2026-08-29 D2.1 already requires reusing the validated graph for unchanged review evidence, and D3.5 requires independent admitted work to run after clearance. The engine's own halt-record commits are bookkeeping, not changed review evidence.

Confirmed cause: the batch stores HEAD^{tree} before the halt (build-review-adjudication-coordinator.ts:2363). recordHalt and supersedeHaltRecord then commit .docs/halted/<slug>.md. authorizeBuildReviewPartialResume (build-review-adjudication.ts:81-86) therefore returns 'stale' on every flat feature.

Fixing treeHash alone is not enough. The same check also compares aggregateDigest, which is the source snapshot digest. That digest hashes headSha and the graded diff (build-review-inputs.ts:502, 1194-1228), and MACHINERY_AUTHORED_PATHS (line 344) does not exclude .docs/halted/. A fresh review lap after the halt commits therefore gets a different aggregate digest as well. The batch lapId also encodes the pre-halt HEAD.

Suggested approach, not mandated: reuse the existing rule in replay-preservation-gap.ts, which accepts an interval only when every commit touches only .docs/halted/. The equivalence must also show that the current review sources still match the retained batch graph, so a new or changed finding is re-judged. Anything unprovable must stay stale. Files outside Task 10's Files list are recorded with a Scope: trailer.

Coverage that must survive: Task 9 (S4.2) and Task 13 (S6.2) refusals for changed plan, changed tree, foreign child and missing resolution; Task 12 (S6.1) restart recovery with one charge; and Task 10's existing assertions on X and Y dispatch, pending B and Z, both resolution orders and no second judge dispatch. Do not remove or relax those tests.

Sibling check: the Task 12 restart proof at conductor-build-review-adjudication.test.ts:4966 uses the same constant tree mock. It passes through the same authorization, so the one repair covers it. Child features with durable child state write the halt record to a ref instead of the branch, so this tree movement does not affect them.
**Criterion:** S5.1
**Parent task:** 10
**Done when:**
- [test] S5.1 is satisfied by this task.
- The repair for task rem-prd-audit-10r1 is committed and its targeted tests pass.
