# Retain validated restack results across aborts

**Date:** 2026-12-25
**Stories:** .docs/stories/resuming-a-restack-conflict-halt-re-resolves-child.md
**Design:** .docs/decisions/adr-2026-11-15-accepted-restack-resolution-reuse.md

## Technical Approach

#3599 delivers recovery first. Verified by source inspection at e0be1a419f (100%). updateRestackChildStatus writes staging and progress together. Staging disappears after abort. The single live conflict can belong to a higher child. Preserve independent per-child acceptance with an atomic expected-value transaction. No changes to scheduling, deterministic eligibility, publication, provider tiers, spend reporting or flat builds. No dependency on #3861. Remaining optimization and reporting belong to #3632 after renewed DECIDE.

## Prerequisites

Use the existing off-worktree Git runner and local isolated repositories with explicit identity and branches. Inject the resolver at its existing boundary. No provider, operator, remote calls or live stack required. Each task runs only its listed focused cases via ai-conductor scoped-run. Keep new modules outside the restack/rebase value import cycle using type-only domain imports and injected collaborators. Only a crash before durable acceptance may require another invocation with unchanged inputs.

## Tasks

### Task 1: Persist child evidence atomically with progress
**Story:** 1
**Type:** infrastructure

**Steps:**
1. Write failing tests. Race two writers against the same expected record, then remove staging and prune unreachable objects in the disposable repository.
2. Verify the focused cases fail for the intended reason.
3. Define a versioned feature and child record under existing conductor refs. Store old parent and tip, exact replay parent, all replay options affecting selection or output, routed/adapted context, rule version, source, answer identity and original matching conflict snapshot, accepted tip/tree, ordered rewrites and merge audit. Keep one slot per child. Pin the tip and any inputs or rewrite targets unreachable from live ranges or that tip, using a reachable Git commit graph anchor if necessary. Extend childWithStatus and journal parsing with unique bounded per-child receipts for consumed evidence including original answer refs, with legacy singular reads. Reject contradictory forms. Add create/update lines for record and pins to the same update-ref transaction as status and stage using observed old values or expected absence.
4. Verify the focused cases pass.
5. Commit with message "restack: persist child evidence atomically with progress".

**Done when:**
- [test] updateRestackChildStatus concurrent local Git transactions prove the following. Given a concurrent replacement during acceptance, when the prior writer tries to record its result, then the newer record and pin survive and the stale writer cannot advance child progress.
- [implementation] Atomically persist a bounded accepted record, reachable commit pins, exact rewrites and child progress with expected old values. Aborted staging cleanup leaves these objects readable after Git pruning.

**Files:** `src/conductor/src/engine/restack/restack-accepted-result.ts`, `src/conductor/src/engine/restack/restack-journal.ts`, `src/conductor/test/engine/restack/restack-journal.test.ts`, `src/conductor/test/engine/restack/restack-accepted-result.realgit.test.ts`
**Files likely touched:**
- `src/conductor/src/engine/restack/restack-accepted-result.ts`
- `src/conductor/src/engine/restack/restack-journal.ts`
- `src/conductor/test/engine/restack/restack-journal.test.ts`
- `src/conductor/test/engine/restack/restack-accepted-result.realgit.test.ts`

**Dependencies:** none

### Task 2: Validate retained results against the live replay context
**Story:** 3
**Type:** negative-path

**Steps:**
1. Write failing tests. Corrupt each binding independently, including unreadable storage, missing commits, duplicate or foreign rewrite sources, and a tip outside owned paths. Seed accepted records through Task 1 and exercise the refusal in runRestack and recoverRestackJournal before implementing positive shortcut selection.
2. Verify the focused cases fail for the intended reason.
3. Implement one shared result check with absent, reusable, changed-with-field and unsafe outcomes. Parse exact identities and verify pinned Git objects, ancestry, tree and admissible rewrite pairs against the recorded range and result. Preserve omitted ambiguous correspondences. Compare live context field by field, including exact automatic parent OID even for the same tree, delivered decision, policy and validation version. Exclude the new operation ID from matching. On exact reuse and new acceptance rerun checkResolvedTipOwnership with live adapted paths and preserve resolver intent checks. Call this guard from both current replay loops before pending-answer retirement. At this step reject unsafe evidence, leaving successful selection to Tasks 6 and 9. A valid old range change is a miss. Corrupt or unavailable authority fails closed.
4. Verify the focused cases pass.
5. Commit with message "restack: validate retained results against the live replay context".

**Done when:**
- [test] shared acceptance tests through both runRestack and recoverRestackJournal prove the following. Given malformed evidence, a missing pin, foreign identity or a failed ownership check, when reuse is evaluated, then the invalid candidate cannot be accepted and no stack refs move.
- [implementation] Both replay paths use one acceptance check over complete context, exact output, ownership and provenance. Missing and unreadable records are distinguished, and no invalid record reaches a resolver or move.

**Files:** `src/conductor/src/engine/restack/restack-accepted-result.ts`, `src/conductor/src/engine/restack/restack-executor.ts`, `src/conductor/src/engine/restack/restack-recovery.ts`, `src/conductor/test/engine/restack/restack-accepted-result.realgit.test.ts`
**Files likely touched:**
- `src/conductor/src/engine/restack/restack-accepted-result.ts`
- `src/conductor/src/engine/restack/restack-executor.ts`
- `src/conductor/src/engine/restack/restack-recovery.ts`
- `src/conductor/test/engine/restack/restack-accepted-result.realgit.test.ts`

**Dependencies:** Task 1

### Task 3: Separate accepted provenance from pending operator answers
**Story:** 2
**Type:** negative-path

**Steps:**
1. Write failing tests. Keep a validated lower answer, install a different live conflict, then replace the answer or change its original range. Include a previously unconsumed orphan.
2. Verify the focused cases fail for the intended reason.
3. Read current answer refs and conflict before orphan retirement. Prioritize a matching new live answer through consumeRecordedResolution or prepareRestackDecisionDelivery. Never treat a missing or changed consumed decision as unchanged. Route a superseded acceptance to ordinary replay without reinjecting its obsolete answer. Use an independent validated snapshot only for the exact prior consumed value when the shared record has moved on. An unanswered current conflict for this child blocks shortcut reuse. Preserve pending stale and orphan behavior. For accepted explicit tips only, reuse existing scoped halt-commit descent and masked parent-tree checks. Rebuild mechanically if necessary on that parent and revalidate ownership and correspondences.
4. Verify the focused cases pass.
5. Commit with message "restack: separate accepted provenance from pending operator answers".

**Done when:**
- [test] consumeRecordedResolution local Git tests prove the following. Given a pending operator tip with a real range or parent-tree mismatch, when consumed, then the existing stale-resolution halt names the field and moves no stack refs.
- [implementation] Preserve first-consumption conflict checks, prioritize fresh answers and retain separate child provenance. Only explicit operator tips may use the existing scoped halt-record equivalence.

**Files:** `src/conductor/src/engine/restack/restack-accepted-result.ts`, `src/conductor/src/engine/restack/restack-conflict-record.ts`, `src/conductor/src/engine/restack/restack-decision-delivery.ts`, `src/conductor/test/engine/restack/restack-conflict-record.realgit.test.ts`, `src/conductor/test/engine/restack/restack-decision-delivery.realgit.test.ts`
**Files likely touched:**
- `src/conductor/src/engine/restack/restack-accepted-result.ts`
- `src/conductor/src/engine/restack/restack-conflict-record.ts`
- `src/conductor/src/engine/restack/restack-decision-delivery.ts`
- `src/conductor/test/engine/restack/restack-conflict-record.realgit.test.ts`
- `src/conductor/test/engine/restack/restack-decision-delivery.realgit.test.ts`

**Dependencies:** Task 2

### Task 4: Guard movement and retire only consumed evidence
**Story:** 4
**Type:** infrastructure

**Steps:**
1. Write failing tests. Race a selected pin and a previously absent answer before movement. Apply a mixed set of lower answers and a live higher conflict. Check unrelated refs and teardown.
2. Verify the focused cases fail for the intended reason.
3. Build one deduplicated set of expected lines per ref. Verify record, pin, present or absent answer refs and applicable live conflict pins in applyRestackMove. Only the owner of the matched live conflict can consume its shared record, parent, flattened and refused-tip pins. Keep legacy singular paths. In appliedTransactionLines delete selected evidence with expected values in the existing applied transaction, never at staging cleanup or rollback. Include invalidated old evidence replaced by clean replay in conditional retirement. Preserve the existing recovery path on post-move drift. Extend bounded cleanup through MAX_CHILD_ID.
4. Verify the focused cases pass.
5. Commit with message "restack: guard movement and retire only consumed evidence".

**Done when:**
- [test] applyRestackMove and appliedTransactionLines local Git tests prove the following. Given multiple consumed results and answers, when application succeeds, then it retires their records, pins and answer refs exactly once and leaves unrelated children untouched.
- [test] applyRestackMove and appliedTransactionLines local Git tests prove the following. Given a consumed pin or answer changed before movement, when the move transaction runs, then it refuses without moving any stack ref or deleting the replacement.
- [implementation] Protect every selected record, pin and answer with expected values at movement and retirement. Rollback retains the evidence. Feature teardown enumerates all new refs through featureConductorRefNames.

**Files:** `src/conductor/src/engine/restack/restack-accepted-result.ts`, `src/conductor/src/engine/restack/restack-move.ts`, `src/conductor/src/engine/restack/restack-executor.ts`, `src/conductor/src/engine/restack/restack-refs-cleanup.ts`, `src/conductor/test/engine/restack/restack-move.realgit.test.ts`, `src/conductor/test/engine/restack/restack-refs-cleanup.test.ts`
**Files likely touched:**
- `src/conductor/src/engine/restack/restack-accepted-result.ts`
- `src/conductor/src/engine/restack/restack-move.ts`
- `src/conductor/src/engine/restack/restack-executor.ts`
- `src/conductor/src/engine/restack/restack-refs-cleanup.ts`
- `src/conductor/test/engine/restack/restack-move.realgit.test.ts`
- `src/conductor/test/engine/restack/restack-refs-cleanup.test.ts`

**Dependencies:** Task 1, Task 3

### Task 5: Preserve delivery identity across interrupted restacks
**Story:** 5
**Type:** infrastructure

**Steps:**
1. Write failing tests. Seed a planned journal and accepted receipt with the Task 1 transaction. Exercise delivery on entry through both replay paths before any new selection. Fail append after durable acceptance, restart the persister and journal, and simulate an append whose acknowledgement was lost. Check persisted JSONL IDs and timestamps.
2. Verify the focused cases fail for the intended reason.
3. Extend restack_resolution with a compatible outcome variant, opId, child, available routed identity, source, disposition, reason, changed field, optional tip, eventId and occurredAt. Keep legacy variants and existing sink. Persist immutable pending occurrences with their authority before exposing progress. Use operation, child and transition for ID and capture time once. Drain via persistOnActiveEventSpine before next progress, cleanup or replacement and on both restart paths, including completed children. Add identity and occurrence-time handling in EventPersister. Avoid mutating an accepted record just to acknowledge delivery. A pending occurrence can remain in its durable receipt and be safely redelivered until the next expected-value replacement or retirement after persisted or duplicate. For pre-acceptance misses, store the occurrence in the journal, drain before fallback or abort, and preserve its reason through completion. Failures stop advancement with evidence intact. Allow injected durable persistence in isolated tests. Use the same EventPersister against the feature log for eventless entry points. A configured append failure cannot fall back to a second writer. Preserve legacy emitter-only observations without a second append.
4. Verify the focused cases pass.
5. Commit with message "restack: preserve delivery identity across interrupted restacks".

**Done when:**
- [test] runRestack and recoverRestackJournal with a failing then restored EventPersister prove the following. Given an append failure after acceptance, when persistence resumes after a restart, then the accepted tip stays available and the original event appears exactly once with its original occurrence time.
- [implementation] Persist restack_resolution via the active event spine with durable occurrence identity and time. Replaying an acknowledged occurrence yields one row, while a later operation on the same child yields another.

**Files:** `src/conductor/src/engine/restack/restack-events.ts`, `src/conductor/src/engine/restack/restack-journal.ts`, `src/conductor/src/engine/restack/restack-accepted-result.ts`, `src/conductor/src/engine/restack/restack-executor.ts`, `src/conductor/src/engine/restack/restack-recovery.ts`, `src/conductor/src/engine/event-persister.ts`, `src/conductor/src/types/events.ts`, `src/conductor/test/engine/restack/restack-resolution-events.test.ts`
**Files likely touched:**
- `src/conductor/src/engine/restack/restack-events.ts`
- `src/conductor/src/engine/restack/restack-journal.ts`
- `src/conductor/src/engine/restack/restack-accepted-result.ts`
- `src/conductor/src/engine/restack/restack-executor.ts`
- `src/conductor/src/engine/restack/restack-recovery.ts`
- `src/conductor/src/engine/event-persister.ts`
- `src/conductor/src/types/events.ts`
- `src/conductor/test/engine/restack/restack-resolution-events.test.ts`

**Dependencies:** Task 1

### Task 6: Reuse accepted children during fresh replay
**Story:** 1
**Type:** happy-path

**Steps:**
1. Write failing tests. Build the five-child repair and repeat with multiple lower resolutions before each abort class. Compare per-child counters, exact tip and rewrite pairs, closure and branch OIDs before and after retry.
2. Verify the focused cases fail for the intended reason.
3. In runRestack preserve adopted origins and unentered leaf handling. Before consuming a pending answer or calling the resolver, use shared selection and validation. Route hits into normal staging with preserved audit and rewrite data. For a miss run ordinary replay and accept only successful validated resolver or explicit tip outputs. Write acceptance, event and receipts before proceeding to the next child. Keep the move, rollback, queue and gate transitions. Exercise ownership rejection and a failed transaction before acceptance.
4. Verify the focused cases pass.
5. Commit with message "restack: reuse accepted children during fresh replay".

**Done when:**
- [test] runRestack multi-operation local Git tests with per-child fake resolver counters prove the following. Given a five-child repair originating at child 3 where child 4 was resolved automatically before a child 5 conflict, when the operator answers child 5 and the new operation has identical inputs, then child 4 keeps its exact tip and rewrites with zero repeat resolver calls.
- [test] runRestack multi-operation local Git tests with per-child fake resolver counters prove the following. Given several accepted children below a later ownership refusal, pre-move refusal or completed rollback, when a fresh restack retries with unchanged inputs after cleanup, then every eligible child retains its exact tip without resolver calls.
- [test] runRestack multi-operation local Git tests with per-child fake resolver counters prove the following. Given a resolver result refused for an ownership violation or a crash before acceptance, when replay resumes, then that result cannot count as accepted or authorize a move.
- [implementation] Wire fresh replay through shared validation and atomic acceptance before advancing. Preserve merge audit, adapted paths, unentered leaf ownership, gate invalidation and exact rewrite translation across reuse.

**Files:** `src/conductor/src/engine/restack/restack-executor.ts`, `src/conductor/src/engine/restack/restack-accepted-result.ts`, `src/conductor/test/engine/restack/restack-executor.realgit.test.ts`
**Files likely touched:**
- `src/conductor/src/engine/restack/restack-executor.ts`
- `src/conductor/src/engine/restack/restack-accepted-result.ts`
- `src/conductor/test/engine/restack/restack-executor.realgit.test.ts`

**Dependencies:** Task 2, Task 3, Task 4, Task 5

### Task 7: Keep lower operator resolutions through higher conflicts
**Story:** 2
**Type:** happy-path

**Steps:**
1. Write failing tests. Resolve one child by tip and another with a decision, replace the shared conflict at a higher child and retry. Vary the parent only by this feature’s halt record, then install a newer answer.
2. Verify the focused cases fail for the intended reason.
3. Carry the independently consumed answer values through fresh acceptance and reuse. Distinguish the original delivered decision from a newly pending decision before invoking replay. Pass only the matching live conflict through shared-ref retirement. Preserve consumedTipCorrespondences and unentered-leaf proof when rebuilding an explicit tip.
4. Verify the focused cases pass.
5. Commit with message "restack: keep lower operator resolutions through higher conflicts".

**Done when:**
- [test] runRestack with a local Git conflict replacement between attempts prove the following. Given an accepted operator tip and an accepted decision-assisted result below a new conflict, when the next operation sees the same inputs, then both accepted tips are identical and neither child invokes the resolver.
- [test] runRestack with a local Git conflict replacement between attempts prove the following. Given an accepted operator tip whose parent differs only by this feature's halt record, when the operation resumes, then plumbing rebuilds it on the live parent without a resolver and rechecks ownership.
- [test] runRestack with a local Git conflict replacement between attempts prove the following. Given a newer answer for an accepted child, when replay resumes, then the newer answer takes precedence and the previous result is not reused.
- [implementation] Keep earlier accepted answers when a higher conflict replaces the live record. Never reuse over an unanswered live conflict or deliver a prior decision against changed inputs.

**Files:** `src/conductor/src/engine/restack/restack-executor.ts`, `src/conductor/src/engine/restack/restack-conflict-record.ts`, `src/conductor/src/engine/restack/restack-decision-delivery.ts`, `src/conductor/test/engine/restack/restack-executor.realgit.test.ts`
**Files likely touched:**
- `src/conductor/src/engine/restack/restack-executor.ts`
- `src/conductor/src/engine/restack/restack-conflict-record.ts`
- `src/conductor/src/engine/restack/restack-decision-delivery.ts`
- `src/conductor/test/engine/restack/restack-executor.realgit.test.ts`

**Dependencies:** Task 6

### Task 8: Explain each invalidation and repeated resolution
**Story:** 3
**Type:** negative-path

**Steps:**
1. Write failing tests. Change one field per attempt, including a same-tree different automatic parent and a valid replacement decision. Inspect persisted rows for a reused sibling and the repeated resolution.
2. Verify the focused cases fail for the intended reason.
3. Persist a changed-field miss before fallback, binding its reason to this attempt through interruption. Carry the prior disposition into final acceptance so reused, first and repeated results differ. Emit repeated only after resolving again. If ordinary replay is clean, retire obsolete evidence on application without claiming a resolver attempt. Preserve explicit halt reasons for unavailable or exhausted resolution.
4. Verify the focused cases pass.
5. Commit with message "restack: explain each invalidation and repeated resolution".

**Done when:**
- [test] runRestack with a real EventPersister and injected resolver prove the following. Given a retained automatic result whose range, exact parent, replay policy, validation version or delivered decision changed, when a conflict still requires a resolver, then the ordinary resolver runs again and the event log identifies the changed field for that child.
- [test] runRestack with a real EventPersister and injected resolver prove the following. Given an automatic result and a new parent commit with the same tree, when retrying the unresolved conflict, then the old automatic tip is rejected and the resolver runs again.
- [test] runRestack with a real EventPersister and injected resolver prove the following. Given one reused child and one re-resolved child, when the event stream is read, then distinct outcomes identify the operation, child, source, disposition and reason for each.
- [implementation] Record each invalidated field before ordinary replay and report redo only for an actual repeated resolution. A clean replay after drift records the miss without claiming a resolver invocation.

**Files:** `src/conductor/src/engine/restack/restack-accepted-result.ts`, `src/conductor/src/engine/restack/restack-executor.ts`, `src/conductor/src/engine/restack/restack-events.ts`, `src/conductor/test/engine/restack/restack-resolution-events.test.ts`, `src/conductor/test/engine/restack/restack-executor.realgit.test.ts`
**Files likely touched:**
- `src/conductor/src/engine/restack/restack-accepted-result.ts`
- `src/conductor/src/engine/restack/restack-executor.ts`
- `src/conductor/src/engine/restack/restack-events.ts`
- `src/conductor/test/engine/restack/restack-resolution-events.test.ts`
- `src/conductor/test/engine/restack/restack-executor.realgit.test.ts`

**Dependencies:** Task 6, Task 7

### Task 9: Resume interrupted replay with the same acceptance rules
**Story:** 4
**Type:** happy-path

**Steps:**
1. Write failing tests. Restart after one accepted stage with another matching pending child. Interrupt again and compare stage, exact rewrites, queue invalidation and delivery. Repeat with legacy single-answer state, corrupt evidence and changed inputs.
2. Verify the focused cases fail for the intended reason.
3. In resumePlanned keep completed stages and drain their pending events. Use the same selection, invalidation, fresh acceptance and event handling as runRestack for pending children. Preserve unenteredLeafOwner using the corresponding child receipt. Check consumed evidence before movement through the shared transaction builder. Handle moved, rolled-back and applied recovery without discarding retained results on abort. Legacy state carries no implicit automatic authority.
4. Verify the focused cases pass.
5. Commit with message "restack: resume interrupted replay with the same acceptance rules".

**Done when:**
- [test] recoverRestackJournal local Git restart tests prove the following. Given a restarted planned journal with a completed child and a pending child matching retained evidence, when recovery resumes, then both tips and rewrite maps survive without repeated resolution and existing gate revalidation still runs.
- [test] recoverRestackJournal local Git restart tests prove the following. Given a legacy journal with no accepted-result evidence, when recovery resumes, then it preserves existing single-answer behavior and grants no new automatic reuse.
- [implementation] Resume pending children through the same acceptance and delivery path as fresh replay. Keep staged progress and per-child consumed evidence across a second restart and reject replaced pins before movement.

**Files:** `src/conductor/src/engine/restack/restack-recovery.ts`, `src/conductor/src/engine/restack/restack-accepted-result.ts`, `src/conductor/test/engine/restack/restack-recovery-resolution.realgit.test.ts`
**Files likely touched:**
- `src/conductor/src/engine/restack/restack-recovery.ts`
- `src/conductor/src/engine/restack/restack-accepted-result.ts`
- `src/conductor/test/engine/restack/restack-recovery-resolution.realgit.test.ts`

**Dependencies:** Task 6, Task 7, Task 8

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given a five-child repair originating at child 3 where child 4 was resolved automatically before a child 5 conflict, when the operator answers child 5 and the new operation has identical inputs, then child 4 keeps its exact tip and rewrites with zero repeat resolver calls. | 6 | [test] runRestack multi-operation local Git tests with per-child fake resolver counters prove the following. Given a five-child repair originating at child 3 where child 4 was resolved automatically before a child 5 conflict, when the operator answers child 5 and the new operation has identical inputs, then child 4 keeps its exact tip and rewrites with zero repeat resolver calls. | diff-local |
| Story 1 happy: Given several accepted children below a later ownership refusal, pre-move refusal or completed rollback, when a fresh restack retries with unchanged inputs after cleanup, then every eligible child retains its exact tip without resolver calls. | 6 | [test] runRestack multi-operation local Git tests with per-child fake resolver counters prove the following. Given several accepted children below a later ownership refusal, pre-move refusal or completed rollback, when a fresh restack retries with unchanged inputs after cleanup, then every eligible child retains its exact tip without resolver calls. | diff-local |
| Story 1 negative: Given a resolver result refused for an ownership violation or a crash before acceptance, when replay resumes, then that result cannot count as accepted or authorize a move. | 6 | [test] runRestack multi-operation local Git tests with per-child fake resolver counters prove the following. Given a resolver result refused for an ownership violation or a crash before acceptance, when replay resumes, then that result cannot count as accepted or authorize a move. | diff-local |
| Story 1 negative: Given a concurrent replacement during acceptance, when the prior writer tries to record its result, then the newer record and pin survive and the stale writer cannot advance child progress. | 1 | [test] updateRestackChildStatus concurrent local Git transactions prove the following. Given a concurrent replacement during acceptance, when the prior writer tries to record its result, then the newer record and pin survive and the stale writer cannot advance child progress. | diff-local |
| Story 2 happy: Given an accepted operator tip and an accepted decision-assisted result below a new conflict, when the next operation sees the same inputs, then both accepted tips are identical and neither child invokes the resolver. | 7 | [test] runRestack with a local Git conflict replacement between attempts prove the following. Given an accepted operator tip and an accepted decision-assisted result below a new conflict, when the next operation sees the same inputs, then both accepted tips are identical and neither child invokes the resolver. | diff-local |
| Story 2 happy: Given an accepted operator tip whose parent differs only by this feature's halt record, when the operation resumes, then plumbing rebuilds it on the live parent without a resolver and rechecks ownership. | 7 | [test] runRestack with a local Git conflict replacement between attempts prove the following. Given an accepted operator tip whose parent differs only by this feature's halt record, when the operation resumes, then plumbing rebuilds it on the live parent without a resolver and rechecks ownership. | diff-local |
| Story 2 negative: Given a newer answer for an accepted child, when replay resumes, then the newer answer takes precedence and the previous result is not reused. | 7 | [test] runRestack with a local Git conflict replacement between attempts prove the following. Given a newer answer for an accepted child, when replay resumes, then the newer answer takes precedence and the previous result is not reused. | diff-local |
| Story 2 negative: Given a pending operator tip with a real range or parent-tree mismatch, when consumed, then the existing stale-resolution halt names the field and moves no stack refs. | 3 | [test] consumeRecordedResolution local Git tests prove the following. Given a pending operator tip with a real range or parent-tree mismatch, when consumed, then the existing stale-resolution halt names the field and moves no stack refs. | diff-local |
| Story 3 happy: Given a retained automatic result whose range, exact parent, replay policy, validation version or delivered decision changed, when a conflict still requires a resolver, then the ordinary resolver runs again and the event log identifies the changed field for that child. | 8 | [test] runRestack with a real EventPersister and injected resolver prove the following. Given a retained automatic result whose range, exact parent, replay policy, validation version or delivered decision changed, when a conflict still requires a resolver, then the ordinary resolver runs again and the event log identifies the changed field for that child. | diff-local |
| Story 3 negative: Given malformed evidence, a missing pin, foreign identity or a failed ownership check, when reuse is evaluated, then the invalid candidate cannot be accepted and no stack refs move. | 2 | [test] shared acceptance tests through both runRestack and recoverRestackJournal prove the following. Given malformed evidence, a missing pin, foreign identity or a failed ownership check, when reuse is evaluated, then the invalid candidate cannot be accepted and no stack refs move. | diff-local |
| Story 3 negative: Given an automatic result and a new parent commit with the same tree, when retrying the unresolved conflict, then the old automatic tip is rejected and the resolver runs again. | 8 | [test] runRestack with a real EventPersister and injected resolver prove the following. Given an automatic result and a new parent commit with the same tree, when retrying the unresolved conflict, then the old automatic tip is rejected and the resolver runs again. | diff-local |
| Story 4 happy: Given a restarted planned journal with a completed child and a pending child matching retained evidence, when recovery resumes, then both tips and rewrite maps survive without repeated resolution and existing gate revalidation still runs. | 9 | [test] recoverRestackJournal local Git restart tests prove the following. Given a restarted planned journal with a completed child and a pending child matching retained evidence, when recovery resumes, then both tips and rewrite maps survive without repeated resolution and existing gate revalidation still runs. | diff-local |
| Story 4 happy: Given multiple consumed results and answers, when application succeeds, then it retires their records, pins and answer refs exactly once and leaves unrelated children untouched. | 4 | [test] applyRestackMove and appliedTransactionLines local Git tests prove the following. Given multiple consumed results and answers, when application succeeds, then it retires their records, pins and answer refs exactly once and leaves unrelated children untouched. | diff-local |
| Story 4 negative: Given a consumed pin or answer changed before movement, when the move transaction runs, then it refuses without moving any stack ref or deleting the replacement. | 4 | [test] applyRestackMove and appliedTransactionLines local Git tests prove the following. Given a consumed pin or answer changed before movement, when the move transaction runs, then it refuses without moving any stack ref or deleting the replacement. | diff-local |
| Story 4 negative: Given a legacy journal with no accepted-result evidence, when recovery resumes, then it preserves existing single-answer behavior and grants no new automatic reuse. | 9 | [test] recoverRestackJournal local Git restart tests prove the following. Given a legacy journal with no accepted-result evidence, when recovery resumes, then it preserves existing single-answer behavior and grants no new automatic reuse. | diff-local |
| Story 5 happy: Given one reused child and one re-resolved child, when the event stream is read, then distinct outcomes identify the operation, child, source, disposition and reason for each. | 8 | [test] runRestack with a real EventPersister and injected resolver prove the following. Given one reused child and one re-resolved child, when the event stream is read, then distinct outcomes identify the operation, child, source, disposition and reason for each. | diff-local |
| Story 5 negative: Given an append failure after acceptance, when persistence resumes after a restart, then the accepted tip stays available and the original event appears exactly once with its original occurrence time. | 5 | [test] runRestack and recoverRestackJournal with a failing then restored EventPersister prove the following. Given an append failure after acceptance, when persistence resumes after a restart, then the accepted tip stays available and the original event appears exactly once with its original occurrence time. | diff-local |

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-11-15-accepted-restack-resolution-reuse#D1 | task | task-6, task-4, task-9 | [implementation] Wire fresh replay through shared validation and atomic acceptance before advancing. Preserve merge audit, adapted paths, unentered leaf ownership, gate invalidation and exact rewrite translation across reuse. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D2 | task | task-2, task-6, task-9 | [implementation] Both replay paths use one acceptance check over complete context, exact output, ownership and provenance. Missing and unreadable records are distinguished, and no invalid record reaches a resolver or move. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D3 | no-change | none | No extension to eligible bookkeeping paths or candidate selection. Existing replay rules remain in force. Additional composition remains in #3632. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D4 | task | task-1, task-2, task-3, task-6, task-9 | [implementation] Atomically persist a bounded accepted record, reachable commit pins, exact rewrites and child progress with expected old values. Aborted staging cleanup leaves these objects readable after Git pruning. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D5 | task | task-4, task-1, task-8, task-9 | [implementation] Protect every selected record, pin and answer with expected values at movement and retirement. Rollback retains the evidence. Feature teardown enumerates all new refs through featureConductorRefNames. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D6 | no-change | none | No change to resolver tier, exhaustion, bookkeeping rejection or memory policy. #3632 retains additional escalation protections. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D7 | task | task-5, task-8 | [implementation] Persist restack_resolution via the active event spine with durable occurrence identity and time. Replaying an acknowledged occurrence yields one row, while a later operation on the same child yields another. |
