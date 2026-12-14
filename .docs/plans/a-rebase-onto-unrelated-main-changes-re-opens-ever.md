# Implementation Plan: Preserve valid review coverage across rebases and restacks

**Date:** 2026-12-13
**Design:** [Approved review coverage decision](../decisions/adr-2026-12-13-review-coverage-across-replay.md)
**Stories:** .docs/stories/a-rebase-onto-unrelated-main-changes-re-opens-ever.md
**Conflict check:** [Passed 2026-12-13](../conflicts/2026-12-13-a-rebase-onto-unrelated-main-changes-re-opens-ever.md)

## Summary

Deliver #3750 in one implementation PR. Nineteen tasks cover eleven stories. A rebase or restack must preserve demonstrably unaffected judgments, review affected work and require full review when the evidence cannot support a narrower decision.

## Technical Approach

- Extend the engine's existing gate records and typed reviewer outputs. The new review-coverage.ts module owns parsing, comparing and joining evidence. Keep Git, provider and filesystem effects in the existing adapters. Version the internal extensions, accept older records for ordinary reads and require fresh evidence before transporting them across bases.
- Start with the complete inventory at each judgment. The engine assigns source-qualified keys and inventories actual evidence from frozen input, declared task and story relations, governing artifacts and current source locations. Bind hunk context to its changed content and relevant enclosing code, excluding offsets. Resolve dependencies through explicit evidence references, caller chains and task ownership. When the inventory cannot establish the extent of a change, widen scope. Do not infer semantic independence from matching hashes alone.
- A fresh structured response may name only assigned units and their supporting references. Validate against the current projection, reject unknown paths or unverifiable support, and compute content identities in the engine. Reuse requires a complete, current inventory and provenance. Reviewers retain substantive judgment. Keep original review identities distinct from the operation applying them.
- Share replay decisions through the existing transition. Persist subset assignments as unsatisfied work until the gate has complete combined coverage. Verify the operation and input identities on every consumption, including a retry. Use the current applied operation as authority, never event history. Keep suite proof, manual participation, routing eligibility and recovery fences independent.

## Prerequisites

Use the existing engine toolchain and scoped runner. No new dependency, configuration or backfill. The approved [component diagram](../architecture/a-rebase-onto-unrelated-main-changes-re-opens-ever.md) defines the ownership boundary. Source verification confirmed both replay drivers call the shared classifier, both rubric paths compute settlement and scope, and DefaultStepRunner validates native judgments before the stores write them. The named review-coverage module and join fixture are new.

## Test boundaries

Use Vitest with isolated temporary roots. Use local Git only for history and ref semantics, with pinned main and repository-local identity. Inject recording providers, GitHub, verifier processes and clocks at production adapter seams. Never contact hosted services. For orchestration fixtures pre-resolve unrelated steps and seed current typed gate artifacts, including all participating validation siblings. Start at the named transition, allow only the listed calls, stop at the first specified outcome or injected sentinel and await cleanup before removing the fixture. Each task owns scoped RED then GREEN. Criteria use controlled inputs and inspect behavior of the changed engine, so the dispositions below are diff-local.

## Tasks

### Task 1: Parse bounded review evidence

**Story:** Story 7
**Type:** infrastructure
**Dependencies:** none
**Files:** src/conductor/src/engine/review-coverage.ts, src/conductor/src/engine/gate-verdicts.ts, src/conductor/test/engine/review-coverage.test.ts

**Steps:**
1. In review-coverage.test.ts, write unit cases for S7.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Follow validRebaseOperationRecord for defensive reads. Add a versioned optional coverage value to existing verdict and operation records. Parse the whole value once, including feature, child or whole-stack scope, gate, attempt, base and head, policy and source digests, unit keys and typed references. Require unique keys and bounded complete inventories within existing projection limits. Reject traversal, absolute or foreign references, duplicate fields after normalization and unresolved objects. Treat an absent extension as unavailable for replay only.
3. Run the same scope to GREEN and commit with the message “Parse bounded review evidence”.

**Done when:**
- [test] Coverage parser unit cases for legacy, unreadable, truncated, out-of-scope and missing-object evidence produce full verification due with no reusable subset or preservation authority.
- [test] Gate verdict round trips retain valid unit ownership and reject a duplicate unit even if one copy is valid.

### Task 2: Compare both sides of a replay

**Story:** Story 7
**Type:** negative-path
**Dependencies:** Task 1
**Files:** src/conductor/src/engine/review-coverage.ts, src/conductor/src/engine/rebase-replay.ts, src/conductor/src/engine/gate-invalidation.ts, src/conductor/test/engine/gate-invalidation.test.ts, src/conductor/test/engine/rebase-replay.test.ts

**Steps:**
1. In gate-invalidation.test.ts, rebase-replay.test.ts, write unit cases for S7.2, S7.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Use compareReplayTree and immutable P (previous tip), B (previous base), O (target), H (completed tip). Compare feature contributions B..P and O..H separately from upstream B..O and actual P..H. Index versioned unit inputs once, including active authority, dependencies and reverse consumers. Match unique unchanged references only. Distinguish new, modified and removed units and their dependents. A clean reconstruction alone cannot attest policy. Compare engineContentStamp, bundle, effective policy and projection/contract versions, refusing an unknown engine identity such as an unqualified dev sentinel. Keep ordinary same-base lap policy separate.
3. Run the same scope to GREEN and commit with the message “Compare both sides of a replay”.

**Done when:**
- [test] Classifier tests change only engine content version, rubric policy or contract on identical code and require full review of every affected gate, with no carry.
- [test] For a legacy record, unreadable evidence, missing Git object, out-of-scope reference, truncated input preventing proof, unproved replay or incomplete index, gate evaluation permits no partial reuse and requires full verification. A known changed replay exposes separate expected and completed trees.
- [test] The comparison selects the union of changed units and consumers, preserves a proven independent peer, and flags an obligation removed without replacement for assessment.

### Task 3: Capture the evidence for each successful judgment

**Story:** Story 7
**Type:** infrastructure
**Dependencies:** Task 1
**Files:** src/conductor/src/engine/review-coverage.ts, src/conductor/src/engine/build-review-artifacts.ts, src/conductor/src/engine/prd-audit-verdict-store.ts, src/conductor/src/engine/as-built-verdict-store.ts, src/conductor/src/engine/step-runners.ts, src/conductor/test/engine/review-coverage.test.ts

**Steps:**
1. In review-coverage.test.ts, write unit cases for S7.1, S7.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Extend the strict branch artifact reader and both typed verdict round trips. Capture references against an engine-enumerated inventory supplied by each projection. Stamp actual lap or attempt, engineContentStamp, policy, context and content digests in the engine. Use validated repo-relative locations from structured evidence plus declared dependencies, never prose matching or reviewer-supplied provenance. Tie each result to its original artifact. A failed, skipped or incomplete result cannot seed reuse. Preserve the extension through report re-rendering. Gate-specific inventories and reads are wired below.
3. Run the same scope to GREEN and commit with the message “Capture the evidence for each successful judgment”.

**Done when:**
- [test] Persistence tests round-trip a successful post-upgrade judgment for each gate with original attribution and complete policy keys. The next unrelated replay with matching versions accepts the new pass for reuse.
- [test] Legacy, unreadable, foreign or truncated proof and unresolved object references yield no partial reuse and leave full verification due. A reported pass cannot manufacture missing evidence.

### Task 4: Carry review authority across consecutive moves

**Story:** Story 1
**Type:** happy-path
**Dependencies:** Task 2, Task 3
**Files:** src/conductor/src/engine/rebase.ts, src/conductor/src/engine/gate-verdicts.ts, src/conductor/src/engine/gate-code-validity.ts, src/conductor/src/engine/rebase-transition.ts, src/conductor/test/engine/gate-code-validity.test.ts

**Steps:**
1. In gate-code-validity.test.ts, write unit cases for S1.1, S1.2, S1.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. In applyRebaseVerdicts validate the previous applied binding before replacing the rebase record with the applying fence. Tie its completed head to the new preimage and retain original verdict digest, attempt and code stamp. Carry ordered verified links with each operation, cap at the existing evidence budget and require a fresh full pass before exceeding it. Recheck each link and current review inputs in replayBoundAuthorityStillValid before any stamp shortcut. Match actual completed trees for changed resolutions only with unit proof. Keep expected-tree equality mandatory for an unchanged claim. Preserve existing manual and suite handling.
3. Run the same scope to GREEN and commit with the message “Carry review authority across consecutive moves”.

**Done when:**
- [test] Validity tests follow two linked moves, retain original attribution and reject substitution of another verdict, child or feature.
- [test] A missing intermediate binding forces full review of that gate even when the last move is unrelated. A stale prior repair or failure cannot be promoted and a skip cannot supply authority.

### Task 5: Apply the shared decision in both ordinary rebase drivers

**Story:** Story 1
**Type:** happy-path
**Dependencies:** Task 4
**Files:** src/conductor/src/engine/rebase.ts, src/conductor/src/engine/gate-invalidation.ts, src/conductor/src/engine/conductor.ts, src/conductor/src/engine/daemon-rekick.ts, src/conductor/src/engine/rebase-transition.ts, src/conductor/test/integration/rebase-tail-preserve.test.ts, src/conductor/test/engine/daemon-rekick.test.ts

**Steps:**
1. In rebase-tail-preserve.test.ts, daemon-rekick.test.ts, write integration cases for S1.1, S1.2, S1.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Extend the replay partition with per-gate preserve, subset or full decisions. Resolve active inputs with resolveReviewInputs. Only preserve proven applicable passes. Reopen subsets with a pending assignment bound to this operation, never as satisfied. Feed the same decision through applyRebaseTransition for finish and base-moved re-kick. Use the local Git history fixture in rebase-tail-preserve and a recording provider. Stop at the finish fence. Exercise a disjoint same-file edit as well as a separate path.
3. Run the same scope to GREEN and commit with the message “Apply the shared decision in both ordinary rebase drivers”.

**Done when:**
- [test] Conductor finish and daemon re-kick fixtures start with three passes and perform two successive unrelated rebases including a disjoint shared-file edit. After each move build review, audit and as-built stay passed with original judgment identities and zero review or regrade calls.
- [test] With a link missing at the second move, the rebase driver orders full review of the affected gate despite an unrelated final edit.
- [test] An unrelated rebase leaves pending repair and prior failure outstanding, keeps a disabled gate skipped and never resets completed acceptance or BUILD by position.

### Task 6: Allow semantic regrading to widen mandatory scope

**Story:** Story 6
**Type:** negative-path
**Dependencies:** Task 5
**Files:** src/conductor/src/engine/rebase.ts, src/conductor/src/engine/rebase-regrade-judgement.ts, src/conductor/test/engine/rebase-regrade-judgement.test.ts, src/conductor/test/engine/rebase-verdicts.test.ts

**Steps:**
1. In rebase-regrade-judgement.test.ts, rebase-verdicts.test.ts, write integration cases for S6.1, S6.2, S6.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. In applyRebaseVerdicts keep the mechanical assignment separate from judgeRebaseRegrade candidates. For a changed contribution send the bounded own-diff delta for eligible additional audit or architecture impact, excluding skipped gates. Union the validated result with required work. A newly selected gate with no narrower evidence receives full review. Preserve the existing unavailable-judge fallback for drivers lacking a provider. Keep unrelated verified replays free of judgment calls.
3. Run the same scope to GREEN and commit with the message “Allow semantic regrading to widen mandatory scope”.

**Done when:**
- [test] Through applyRebaseVerdicts a mandatory audit plus a judgment naming architecture reopens both while proven independent work stays settled.
- [test] A negative regrade recommendation leaves every mandatory audit criterion due for fresh judgment.
- [test] Timeout, unavailable judge and invalid selection each reopen every candidate without unsupported preservation.

### Task 7: Join retained and newly judged coverage

**Story:** Story 8
**Type:** infrastructure
**Dependencies:** Task 2, Task 3
**Files:** src/conductor/src/engine/review-coverage.ts, src/conductor/test/engine/review-coverage.test.ts

**Steps:**
1. In review-coverage.test.ts, write unit cases for S8.1, S8.2 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Construct disjoint retained and assigned sets from the current inventory. Keep removal assessments separate from current keys. Validate the fresh result against its assigned keys before joining, require explicit removal dispositions, and reject gaps, duplicate normalized keys or stale attempts. Compute current locations from validated references. Return a complete typed inventory or an incomplete result for existing gate handling. Leave substantive grading to each reviewer.
3. Run the same scope to GREEN and commit with the message “Join retained and newly judged coverage”.

**Done when:**
- [test] Unit tests join retained units with additions and replacements plus assessed removals into exactly one disposition per current unit with its actual reviewer attribution and no retired key.
- [test] Missing, duplicate, retired or foreign response units each prevent the join from completing the gate. An unassessed removal and a claimed retained key in fresh output are rejected.

### Task 8: Carry settled hunks through the rubric frontier

**Story:** Story 3
**Type:** happy-path
**Dependencies:** Task 5, Task 7
**Files:** src/conductor/src/engine/build-review-review-frontier.ts, src/conductor/src/engine/build-review-artifacts.ts, src/conductor/test/engine/build-review-review-frontier.test.ts

**Steps:**
1. In build-review-review-frontier.test.ts, write unit cases for S3.1, S3.2, S3.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Teach both settledBuildReviewHunks and decideBuildReviewReviewScope to admit only the operation-authorized prior units across a base change. Use rubric, path, changed-line content and bound context for matching, ignoring line offsets alone. Keep all existing live-source and full-lap reasons when proof is missing. Retain predecessor identity and separate genuinely reviewed hunks from carried ones in the branch record. Update existing unconditional base-change fixtures to specify missing proof.
3. Run the same scope to GREEN and commit with the message “Carry settled hunks through the rubric frontier”.

**Done when:**
- [test] The frontier unit matrix selects only changed B after A moves lines, selects A as well when its dependency changes, and preserves ordinary same-base outcomes.
- [test] Indistinguishable matches and an open finding without a current source force the affected rubric to full mode. A feature-repair label alone grants no exception.

### Task 9: Dispatch scoped build review without narrowing preflight

**Story:** Story 3
**Type:** happy-path
**Dependencies:** Task 8
**Files:** src/conductor/src/engine/step-runners.ts, src/conductor/src/engine/build-review-inputs.ts, src/conductor/src/engine/build-review-projections.ts, src/conductor/src/engine/build-review-artifacts.ts, src/conductor/test/engine/build-review-lap-scope-runner.test.ts

**Steps:**
1. In build-review-lap-scope-runner.test.ts, write integration cases for S3.1, S3.2, S3.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. At both built-in and installed rubric paths in DefaultStepRunner use the same frontier before projection. Capture hunk references, enclosing context, relevant declarations and dependency inputs from frozen evidence. Treat unknown mapping as full scope. Retain whole-diff preflight inputs and scope-empty handling. Include the assignment in cache identity and validate coverage before aggregate acceptance. Keep existing reference-only history policy, out-of-delta handling, provider parity and lap accounting.
3. Run the same scope to GREEN and commit with the message “Dispatch scoped build review without narrowing preflight”.

**Done when:**
- [test] Runner integration with settled A and B and matching policy records the assigned scope and submits B alone after a verified line shift of A and change to B, while every required whole-diff preflight retains its original coverage, including testQuality over every changed production file.
- [test] Changing a dependency of textually unchanged A submits A and all other affected hunks. Ambiguous matches or an unresolved finding without a current source dispatch full review of the affected rubric.
- [test] Built-in and installed paths give the same assignment to supported providers, skip empty scopes and preserve attribution without recording carried hunks as newly judged.

### Task 10: Bind audit criteria to their supporting evidence

**Story:** Story 4
**Type:** happy-path
**Dependencies:** Task 7
**Files:** src/conductor/src/engine/prd-audit-projection.ts, src/conductor/src/engine/prd-audit-contract.ts, src/conductor/test/engine/prd-audit-projection.test.ts, src/conductor/test/engine/prd-audit-contract.test.ts

**Steps:**
1. In prd-audit-projection.test.ts, prd-audit-contract.test.ts, write unit cases for S4.1, S4.2, S4.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Preserve buildPrdAuditProjection limits and complete sealed context. Add a versioned assignment keyed by criterion, sealed text digest, governing requirement associations and task evidence. Build the reverse dependency index from explicit ownership and validated source references. Require bounded structured references from fresh judgments. Keep no-owner observations separate and require full scope for ambiguous support. Validate assignment membership before whole-inventory requirement coverage.
3. Run the same scope to GREEN and commit with the message “Bind audit criteria to their supporting evidence”.

**Done when:**
- [test] Projection tests assign only criteria one and two of three on shared dependency drift and all dependent criteria on requirement drift with unchanged implementation.
- [test] Unmappable evidence selects full audit with no-owner observations present. Required structured inputs over limit stop preparation without dispatch.

### Task 11: Route a complete audit after scoped grading

**Story:** Story 4
**Type:** happy-path
**Dependencies:** Task 6, Task 10
**Files:** src/conductor/src/engine/step-runners.ts, src/conductor/src/engine/prd-audit-contract.ts, src/conductor/src/engine/prd-audit-verdict-store.ts, src/conductor/test/engine/step-runners-prd-audit.test.ts

**Steps:**
1. In step-runners-prd-audit.test.ts, write integration cases for S4.1, S4.2, S4.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. At the managed audit entry use the native schema and distinguish context from requested grades. Join validated fresh grades with proven retained grades before validatePrdAuditJudgment checks the entire current set. Persist and render one complete result with per-unit origins and current references. Preserve retry, invalid envelope, scope, owner and requirement-gap behavior. Use a recording native provider with real projections and typed reads.
3. Run the same scope to GREEN and commit with the message “Route a complete audit after scoped grading”.

**Done when:**
- [test] DefaultStepRunner audit integration on three sealed criteria sends only the first two for grading on their shared dependency change and stores all three, retaining the third judgment and original attribution.
- [test] Changing only a governing requirement regrades every dependent criterion. A changed dependency with unassignable evidence dispatches a full audit and keeps unowned observations and outstanding intent findings.

### Task 12: Identify obligations for each enabled architecture check

**Story:** Story 5
**Type:** happy-path
**Dependencies:** Task 7
**Files:** src/conductor/src/engine/as-built-projection.ts, src/conductor/src/engine/as-built-contract.ts, src/conductor/test/as-built-projection.test.ts, src/conductor/test/as-built-contract.test.ts

**Steps:**
1. In as-built-projection.test.ts, as-built-contract.test.ts, write unit cases for S5.1, S5.2, S5.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Extend buildAsBuiltProjection and the native result schema with a versioned assignment. Inventory enabled checks using changed production components, primitive references, governing decisions, diagram membership and caller chains. Key components by their source-qualified production identity, never a display label. Include explicit positive coverage and source references even when findings are empty. Keep global obligations and prior findings in context. Bound inputs as today and widen an unisolatable obligation to the full enabled inventory.
3. Run the same scope to GREEN and commit with the message “Identify obligations for each enabled architecture check”.

**Done when:**
- [test] Projection tests select first-component reachability on a caller-only edit and every affected check for a changed cited decision or diagram even when component source is unchanged.
- [test] An inseparable global obligation selects every enabled check. Missing positive coverage cannot prove a clean component from an empty findings list.

### Task 13: Reconcile scoped architecture judgments

**Story:** Story 5
**Type:** happy-path
**Dependencies:** Task 6, Task 12
**Files:** src/conductor/src/engine/step-runners.ts, src/conductor/src/engine/as-built-contract.ts, src/conductor/src/engine/as-built-verdict-store.ts, src/conductor/test/engine/step-runners-as-built.test.ts

**Steps:**
1. In step-runners-as-built.test.ts, write integration cases for S5.1, S5.2, S5.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Use the engine-owned schema in the managed as-built dispatch. Retain bounded context, request only assigned checks, validate current caller locations and combine original and fresh results before resolveAsBuiltReferences and persistence. Stamp new findings only on the fresh attempt. Preserve reconciliation of outstanding findings, disabled checks and existing reachability and plan-gap routing.
3. Run the same scope to GREEN and commit with the message “Reconcile scoped architecture judgments”.

**Done when:**
- [test] DefaultStepRunner integration changes only the first component caller and observes reassessment of its affected reachability checks, retained proven results for the second component and current caller evidence. A missing required caller blocks completion.
- [test] A cited decision or diagram change submits all affected checks across components with unchanged source. An unisolatable global obligation submits the entire enabled check set.

### Task 14: Enforce complete verdicts at the validation join

**Story:** Story 8
**Type:** negative-path
**Dependencies:** Task 9, Task 11, Task 13
**Files:** src/conductor/src/engine/conductor.ts, src/conductor/src/engine/prd-audit-verdict-store.ts, src/conductor/src/engine/as-built-verdict-store.ts, src/conductor/test/integration/replay-coverage-join.test.ts

**Steps:**
1. In replay-coverage-join.test.ts, write integration cases for S8.1, S8.2, S8.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Exercise the real validation-group join with pre-resolved prerequisites, isolated typed stores and deterministic provider responses. Keep per-unit origins when the conductor projects recorded findings and rewrites reports. Check the combined inventory again before marking a member satisfied. Route incomplete results through existing invalid-output handling. Preserve sibling success only under its own authority. End at the selected remediation or finish boundary.
3. Run the same scope to GREEN and commit with the message “Enforce complete verdicts at the validation join”.

**Done when:**
- [test] The validation join accepts a mix of retained, added and replaced units with assessed removals only with exactly one disposition per current unit and its actual reviewer attribution.
- [test] Missing, duplicate, retired and foreign response units each leave the gate incomplete and cannot become reusable evidence on reread.
- [test] A fresh blocker or unresolved global obligation alongside retained passes follows its existing resolution route and keeps finish unavailable.

### Task 15: Separate active child and whole-stack decisions

**Story:** Story 2
**Type:** happy-path
**Dependencies:** Task 5, Task 6
**Files:** src/conductor/src/engine/restack/restack-transition.ts, src/conductor/src/engine/gate-code-validity.ts, src/conductor/src/engine/rebase-transition.ts, src/conductor/test/engine/restack/restack-transition.test.ts

**Steps:**
1. In restack-transition.test.ts, write integration cases for S2.1, S2.2 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Apply the same decision to each active child against its old and new parent and to the leaf against the whole-stack tuple. Use withActiveChildProjection and existing normalization for inherited remediation blocks. Bind evidence reads to the correct child and worktree. Keep adapted paths as changes. Never let identical content substitute for parent or feature identity. Respect existing regrade fallback when the restack lacks a judge.
3. Run the same scope to GREEN and commit with the message “Separate active child and whole-stack decisions”.

**Done when:**
- [test] Through applyRestackTransition a repaired parent with an unaffected active child leaves its proven passes in child state and selects whole-feature reviews against the combined change, even when the default branch did not move.
- [test] Two children with identical hunk text and different parents cannot satisfy the second review with the first proof. An adapted test or affected parent dependency reopens the relevant child work.

### Task 16: Respect closed-child routing and publication order

**Story:** Story 2
**Type:** happy-path
**Dependencies:** Task 15
**Files:** src/conductor/src/engine/restack/restack-transition.ts, src/conductor/src/engine/restack/restack-executor.ts, src/conductor/src/engine/restack/restack-journal.ts, src/conductor/src/engine/restack/restack-recovery.ts, src/conductor/test/engine/restack/restack-executor.realgit.test.ts, src/conductor/test/engine/routing/conductor-routing-resume.test.ts

**Steps:**
1. In restack-executor.realgit.test.ts, conductor-routing-resume.test.ts, write integration cases for S2.1, S2.3, S2.4 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Derive wouldInvalidate and queueInvalidation from the same checked decisions for moved closed children. Journal the decision with existing generation data. Leave closed verdicts untouched. Only queueTrackingAtCreation eligible stacks access the queue. Keep mergeQueueGeneration and acknowledgement ownership, including replay after interruption. Use private local refs and a recording Git adapter to distinguish no reads from no writes.
3. Run the same scope to GREEN and commit with the message “Respect closed-child routing and publication order”.

**Done when:**
- [test] With routing eligible, a parent repair causes exactly one revalidation obligation for the changed closed child across retry, leaves the unaffected active child passed and applies the combined change to whole-feature reviews.
- [test] The routed publication path refuses a passing leaf while a closed-child check is pending and permits progress only after resolution.
- [test] With routing off the restack result identifies affected gates but records zero queue reads and writes and leaves closed verdicts byte-identical.

### Task 17: Reconcile interrupted decisions before publication

**Story:** Story 9
**Type:** negative-path
**Dependencies:** Task 14, Task 16
**Files:** src/conductor/src/engine/rebase-transition.ts, src/conductor/src/engine/gate-code-validity.ts, src/conductor/src/engine/gate-verdicts.ts, src/conductor/src/engine/conductor.ts, src/conductor/test/engine/rebase-transition.test.ts, src/conductor/test/integration/rebase-preserved-readers.test.ts

**Steps:**
1. In rebase-transition.test.ts, rebase-preserved-readers.test.ts, write integration cases for S9.1, S9.2, S9.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Retain the applying fence until persisted verdicts, pending assignments and the conduct-state batch agree. In completeInterruptedRebaseOperation compare original digest, attempt, child, operation, replay objects and current input inventory before retry. Reuse same-operation effects only. On mismatch leave a fresh failure intact and require reevaluation. Guard the finish and resume paths with the same publication blocker. Inject interruption between writes and await cleanup.
3. Run the same scope to GREEN and commit with the message “Reconcile interrupted decisions before publication”.

**Done when:**
- [test] After interruption while applying replay decisions between verdict and state writes, recovery invoked twice on matching authority applies the same decisions once, charges no duplicate kickbacks or obligations and the finish fence accepts the proven passes.
- [test] A newer failure or changed input during resume prevents overwriting the failure or satisfying the changed gate. Resume and finish agree on current authority.
- [test] An injected evidence write failure keeps publication blocked before reconciliation and no incomplete result satisfies completion.

### Task 18: Keep merged-result checks independent of review reuse

**Story:** Story 10
**Type:** happy-path
**Dependencies:** Task 5, Task 15
**Files:** src/conductor/src/engine/rebase.ts, src/conductor/src/engine/conductor.ts, src/conductor/src/engine/daemon-rekick.ts, src/conductor/test/integration/test-suite-gate-loop.acceptance.test.ts, src/conductor/test/engine/rebase-verdicts.test.ts

**Steps:**
1. In test-suite-gate-loop.acceptance.test.ts, rebase-verdicts.test.ts, write integration cases for S10.1, S10.2, S10.3 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Separate the three review assignments from tree-attesting preverification and manual participation in the rebase and re-kick result. Keep FullSuiteVerifier inspection and its cumulative drift baseline authoritative. Exercise within-budget and exceeded drift with a fake verifier process and actual gate selection. Bound tests at the first selected repair, retry, halt or finish fence. Keep infrastructure failure distinct from a completed failing run.
3. Run the same scope to GREEN and commit with the message “Keep merged-result checks independent of review reuse”.

**Done when:**
- [test] The merged-result gate records the existing permitted suite reuse basis and drift without a suite launch. Participating manual checks retain their whole-runtime rules and can stay pending while all three reviews remain passed.
- [test] Outside permitted drift the suite executes on the merged result and its failing exit blocks finish and enters the existing bounded repair route.
- [test] A suite infrastructure fault with passing reviews follows the existing retry or halt route with neither a code repair nor a suite pass.

### Task 19: Report the applied decision for each replay

**Story:** Story 11
**Type:** happy-path
**Dependencies:** Task 17, Task 18
**Files:** src/conductor/src/types/events.ts, src/conductor/src/engine/rebase.ts, src/conductor/src/engine/conductor.ts, src/conductor/src/engine/daemon-rekick.ts, src/conductor/src/engine/restack/restack-executor.ts, src/conductor/src/engine/restack/restack-journal.ts, src/conductor/src/engine/restack/restack-recovery.ts, src/conductor/test/engine/rebase-verdicts.test.ts, src/conductor/test/engine/restack/restack-recovery.realgit.test.ts

**Steps:**
1. In rebase-verdicts.test.ts, restack-recovery.realgit.test.ts, write integration cases for S11.1, S11.2 with the inputs and assertions below. Run the affected selectors through ai-conductor scoped-run and confirm RED for the missing behavior.
2. Extend existing rebase_gate_preserved, rebase_gate_invalidated and restack_applied payloads with optional typed owner, scope and bounded reason fields. Derive them from the applied transition or reconciled journal, including rejected candidates. Keep path matches separate from evidence reasons, preserve drift basis and avoid inventing paths. Use the existing emitter and persistence path, including recovery. Never serialize raw reviewer inputs or infer authority from events.
3. Run the same scope to GREEN and commit with the message “Report the applied decision for each replay”.

**Done when:**
- [test] Recording subscribers on ordinary rebase, daemon re-kick and stacked restack including recovery identify the feature or child, each applied preserve, subset or full review scope and its reason, matching dispatches without timing inference.
- [test] When final evidence checks reject proposed preservation the emitted outcome reports the actual reopening and reason, never a passing claim or raw evidence.

## Integration Points

Task 5 owns ordinary replay through finish and daemon re-kick. Task 6 owns the regrade boundary. Tasks 9, 11 and 13 own the three reviewer dispatch boundaries. Task 14 owns complete validation outcomes. Tasks 15 and 16 own distinct active and closed-child transitions. Task 17 owns interrupted recovery and finish authority, Task 18 owns merged-result gate selection and Task 19 owns emitted results. The remaining tasks establish the local invariants used at those boundaries.

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-07-20-post-rebase-delta-aware-invalidation#D1 | task | task-6, task-2, task-5, task-15, task-18, task-19 | Through applyRebaseVerdicts a mandatory audit plus a judgment naming architecture reopens both while proven independent work stays settled. |
| adr-2026-10-24-lap-monotonic-build-review-scope#D1 | task | task-8, task-3, task-9 | The frontier unit matrix selects only changed B after A moves lines, selects A as well when its dependency changes, and preserves ordinary same-base outcomes. |
| adr-2026-10-24-lap-monotonic-build-review-scope#D2 | task | task-8, task-9 | The frontier unit matrix selects only changed B after A moves lines, selects A as well when its dependency changes, and preserves ordinary same-base outcomes. |
| adr-2026-10-24-lap-monotonic-build-review-scope#D3 | task | task-9, task-8 | Changing a dependency of textually unchanged A submits A and all other affected hunks. Ambiguous matches or an unresolved finding without a current source dispatch full review of the affected rubric. |
| adr-2026-10-24-lap-monotonic-build-review-scope#D4 | task | task-9 | Built-in and installed paths give the same assignment to supported providers, skip empty scopes and preserve attribution without recording carried hunks as newly judged. |
| adr-2026-10-24-lap-monotonic-build-review-scope#D5 | no-change | none | Existing cause-hunk mapping and blocking rules still apply after scope selection. |
| adr-2026-10-24-lap-monotonic-build-review-scope#D6 | no-change | none | The existing effective verdict continues to exclude out-of-delta findings from charges and judgment. |
| adr-2026-10-24-lap-monotonic-build-review-scope#D7 | no-change | none | No change to case lineage or provenance ownership when a repair creates a new finding. |
| adr-2026-10-24-lap-monotonic-build-review-scope#D8 | no-change | none | Existing remediate context caps and prior finding visibility remain independent of scope selection. |
| adr-2026-10-24-lap-monotonic-build-review-scope#D9 | task | task-9 | Built-in and installed paths give the same assignment to supported providers, skip empty scopes and preserve attribution without recording carried hunks as newly judged. |
| adr-2026-10-24-lap-monotonic-build-review-scope#D10 | no-change | none | The approved behavior uses no new flag or configuration. Existing routing and suite settings keep their meanings. |
| adr-2026-12-13-review-coverage-across-replay#D1 | task | task-5, task-1, task-2, task-3, task-4, task-15, task-17 | Conductor finish and daemon re-kick fixtures start with three passes and perform two successive unrelated rebases including a disjoint shared-file edit. After each move build review, audit and as-built stay passed with original judgment identities and zero review or regrade calls. |
| adr-2026-12-13-review-coverage-across-replay#D2 | task | task-6, task-2, task-5, task-15, task-16 | A negative regrade recommendation leaves every mandatory audit criterion due for fresh judgment. |
| adr-2026-12-13-review-coverage-across-replay#D3 | task | task-9, task-8, task-10, task-11, task-12, task-13 | Runner integration with settled A and B and matching policy records the assigned scope and submits B alone after a verified line shift of A and change to B, while every required whole-diff preflight retains its original coverage, including testQuality over every changed production file. |
| adr-2026-12-13-review-coverage-across-replay#D4 | task | task-14, task-7, task-16, task-17 | The validation join accepts a mix of retained, added and replaced units with assessed removals only with exactly one disposition per current unit and its actual reviewer attribution. |
| adr-2026-12-13-review-coverage-across-replay#D5 | task | task-18, task-19, task-1 | The merged-result gate records the existing permitted suite reuse basis and drift without a suite launch. Participating manual checks retain their whole-runtime rules and can stay pending while all three reviews remain passed. |

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given passing build, audit and as-built reviews, when two successive rebases bring unrelated changes including a disjoint edit in a shared file, then all three passes survive both moves without review or regrade calls and retain the original judgment identities. | 5 | "[test] Conductor finish and daemon re-kick fixtures start with three passes and perform two successive unrelated rebases including a disjoint shared-file edit. After each move build review, audit and as-built stay passed with original judgment identities and zero review or regrade calls." | diff-local |
| Story 1 negative: Given a missing link between the original judgment and the second replay, when the engine checks that gate, then it requires full review of the affected gate even if the latest change alone looks unrelated. | 5 | "[test] With a link missing at the second move, the rebase driver orders full review of the affected gate despite an unrelated final edit." | diff-local |
| Story 1 negative: Given a pending repair, prior failure or disabled gate, when an unrelated rebase completes, then the repair or failure remains outstanding and the disabled gate stays skipped. | 5 | "[test] An unrelated rebase leaves pending repair and prior failure outstanding, keeps a disabled gate skipped and never resets completed acceptance or BUILD by position." | diff-local |
| Story 2 happy: Given eligible routing, a repaired parent, a closed child with changed evidence and an active child with proven unchanged inputs, when the stack moves, then the closed child acquires its required revalidation once, the active child keeps its passes and whole-feature reviews use the combined change. | 16 | "[test] With routing eligible, a parent repair causes exactly one revalidation obligation for the changed closed child across retry, leaves the unaffected active child passed and applies the combined change to whole-feature reviews." | diff-local |
| Story 2 negative: Given two children with identical hunk text but different parents, when proof from one is offered for the other, then it cannot satisfy the second child's review. | 15 | "[test] Two children with identical hunk text and different parents cannot satisfy the second review with the first proof. An adapted test or affected parent dependency reopens the relevant child work." | diff-local |
| Story 2 negative: Given a pending closed-child check, when publication is attempted with a passing leaf, then publication remains blocked until that obligation is resolved. | 16 | "[test] The routed publication path refuses a passing leaf while a closed-child check is pending and permits progress only after resolution." | diff-local |
| Story 2 negative: Given routing is off, when a restack moves a closed child with affected gates, then the result identifies those gates without reading or writing the queue or changing closed verdicts. | 16 | "[test] With routing off the restack result identifies affected gates but records zero queue reads and writes and leaves closed verdicts byte-identical." | diff-local |
| Story 3 happy: Given settled hunks A and B with unchanged policy, when a verified replay shifts A's line numbers and changes only B, then the affected rubric judges B alone and any required whole-diff preflight retains its original coverage. | 9 | "[test] Runner integration with settled A and B and matching policy records the assigned scope and submits B alone after a verified line shift of A and change to B, while every required whole-diff preflight retains its original coverage, including testQuality over every changed production file." | diff-local |
| Story 3 negative: Given unchanged text in A but a changed dependency of A, when review starts, then A returns to scope along with other affected hunks. | 9 | "[test] Changing a dependency of textually unchanged A submits A and all other affected hunks. Ambiguous matches or an unresolved finding without a current source dispatch full review of the affected rubric." | diff-local |
| Story 3 negative: Given indistinguishable hunk matches or an unresolved finding with no identifiable current source, when scope cannot be bounded, then the affected rubric receives a full review. | 9 | "[test] Changing a dependency of textually unchanged A submits A and all other affected hunks. Ambiguous matches or an unresolved finding without a current source dispatch full review of the affected rubric." | diff-local |
| Story 4 happy: Given three sealed criteria and a shared dependency of the first two, when only that dependency changes, then the audit grades the first two and retains the third judgment with its attribution. | 11 | "[test] DefaultStepRunner audit integration on three sealed criteria sends only the first two for grading on their shared dependency change and stores all three, retaining the third judgment and original attribution." | diff-local |
| Story 4 negative: Given unchanged implementation and a changed governing requirement, when the audit runs, then every criterion relying on that requirement is reassessed. | 11 | "[test] Changing only a governing requirement regrades every dependent criterion. A changed dependency with unassignable evidence dispatches a full audit and keeps unowned observations and outstanding intent findings." | diff-local |
| Story 4 negative: Given evidence that cannot be tied to specific criteria, when a dependency changes, then the audit runs in full and still accounts for observations without a task owner. | 11 | "[test] Changing only a governing requirement regrades every dependent criterion. A changed dependency with unassignable evidence dispatches a full audit and keeps unowned observations and outstanding intent findings." | diff-local |
| Story 5 happy: Given two independently reviewed components, when a replay changes only the first component's caller, then the reviewer reassesses its affected reachability checks and retains proven results for the second. | 13 | "[test] DefaultStepRunner integration changes only the first component caller and observes reassessment of its affected reachability checks, retained proven results for the second component and current caller evidence. A missing required caller blocks completion." | diff-local |
| Story 5 negative: Given a changed cited decision or diagram, when several components depend on it, then all affected checks return to review even if their source files are unchanged. | 13 | "[test] A cited decision or diagram change submits all affected checks across components with unchanged source. An unisolatable global obligation submits the entire enabled check set." | diff-local |
| Story 5 negative: Given a global obligation whose impact cannot be isolated, when the engine scopes the architecture review, then the full affected review runs with every enabled check. | 13 | "[test] A cited decision or diagram change submits all affected checks across components with unchanged source. An unisolatable global obligation submits the entire enabled check set." | diff-local |
| Story 6 happy: Given a changed contribution requiring an audit, when the regrade judgment also identifies architecture impact, then both gates reopen and any proven independent work remains settled. | 6 | "[test] Through applyRebaseVerdicts a mandatory audit plus a judgment naming architecture reopens both while proven independent work stays settled." | diff-local |
| Story 6 negative: Given a mandatory audit change, when the judge recommends no regrade, then the affected criteria still require fresh judgment. | 6 | "[test] A negative regrade recommendation leaves every mandatory audit criterion due for fresh judgment." | diff-local |
| Story 6 negative: Given a required judgment that times out, is unavailable or returns an invalid selection, when the engine decides scope, then every candidate reopens with no unsupported preservation. | 6 | "[test] Timeout, unavailable judge and invalid selection each reopen every candidate without unsupported preservation." | diff-local |
| Story 7 happy: Given a successful full review after an upgrade, when the next unrelated replay has matching versions and complete proof, then the new pass is reusable. | 3 | "[test] Persistence tests round-trip a successful post-upgrade judgment for each gate with original attribution and complete policy keys. The next unrelated replay with matching versions accepts the new pass for reuse." | diff-local |
| Story 7 negative: Given a changed engine version, rubric policy or review contract, when an older affected verdict is considered, then the affected review runs in full even for identical code. | 2 | "[test] Classifier tests change only engine content version, rubric policy or contract on identical code and require full review of every affected gate, with no carry." | diff-local |
| Story 7 negative: Given a legacy record, unreadable evidence, missing Git object, out-of-scope reference or truncated input that prevents proof, when the gate is evaluated, then no partial evidence authorizes reuse and full verification remains due. | 2 | "[test] For a legacy record, unreadable evidence, missing Git object, out-of-scope reference, truncated input preventing proof, unproved replay or incomplete index, gate evaluation permits no partial reuse and requires full verification. A known changed replay exposes separate expected and completed trees." | diff-local |
| Story 8 happy: Given retained units and a replay that adds, replaces and removes obligations, when reviewers cover the new work and assess the removals, then each current unit has exactly one disposition with its actual reviewer attribution. | 14 | "[test] The validation join accepts a mix of retained, added and replaced units with assessed removals only with exactly one disposition per current unit and its actual reviewer attribution." | diff-local |
| Story 8 negative: Given a response with missing, duplicate, retired or foreign units, when the gate combines results, then the response cannot complete the gate. | 14 | "[test] Missing, duplicate, retired and foreign response units each leave the gate incomplete and cannot become reusable evidence on reread." | diff-local |
| Story 8 negative: Given a fresh blocking finding or unresolved global obligation, when all retained units passed, then the blocker follows its existing resolution route and finish remains unavailable. | 14 | "[test] A fresh blocker or unresolved global obligation alongside retained passes follows its existing resolution route and keeps finish unavailable." | diff-local |
| Story 9 happy: Given a replay interrupted while applying decisions, when recovery verifies unchanged authority and completes twice, then the same decisions take effect once and finish accepts the proven passes. | 17 | "[test] After interruption while applying replay decisions between verdict and state writes, recovery invoked twice on matching authority applies the same decisions once, charges no duplicate kickbacks or obligations and the finish fence accepts the proven passes." | diff-local |
| Story 9 negative: Given a newer failure or changed input during recovery, when the older operation resumes, then it cannot overwrite the failure or satisfy the changed gate. | 17 | "[test] A newer failure or changed input during resume prevents overwriting the failure or satisfying the changed gate. Resume and finish agree on current authority." | diff-local |
| Story 9 negative: Given a failed evidence write, when completion is checked before reconciliation, then the feature remains unpublished and no incomplete result counts as a pass. | 17 | "[test] An injected evidence write failure keeps publication blocked before reconciliation and no incomplete result satisfies completion." | diff-local |
| Story 10 happy: Given unchanged reviews and a merged result covered by valid suite proof, when the configured policy permits reuse, then the recorded proof explains the reuse and any participating manual checks retain their own runtime rules. | 18 | "[test] The merged-result gate records the existing permitted suite reuse basis and drift without a suite launch. Participating manual checks retain their whole-runtime rules and can stay pending while all three reviews remain passed." | diff-local |
| Story 10 negative: Given a change outside the allowed drift, when the engine validates the result, then the suite runs on the merged result and a failing run blocks finish and follows the existing repair route. | 18 | "[test] Outside permitted drift the suite executes on the merged result and its failing exit blocks finish and enters the existing bounded repair route." | diff-local |
| Story 10 negative: Given a suite infrastructure fault, when all review gates passed, then the fault follows its existing retry or halt route without becoming a code repair or a suite pass. | 18 | "[test] A suite infrastructure fault with passing reviews follows the existing retry or halt route with neither a code repair nor a suite pass." | diff-local |
| Story 11 happy: Given different outcomes across gates, when I inspect a rebase or restack, then I can identify the affected feature or child, each applied review scope and its reason without inferring it from reviewer timing. | 19 | "[test] Recording subscribers on ordinary rebase, daemon re-kick and stacked restack including recovery identify the feature or child, each applied preserve, subset or full review scope and its reason, matching dispatches without timing inference." | diff-local |
| Story 11 negative: Given a proposed preservation that fails the final evidence check, when I inspect the outcome, then it reports the actual reopening and reason without claiming a pass or exposing raw evidence. | 19 | "[test] When final evidence checks reject proposed preservation the emitted outcome reports the actual reopening and reason, never a passing claim or raw evidence." | diff-local |
