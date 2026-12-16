# Implementation plan for verified rebase recovery

**Stories:** .docs/stories/prevent-avoidable-operator-cleanup-after-verified-.md
**Design:** [approved decision](../decisions/adr-2026-11-19-verified-rebase-admission.md)
**Conflict check:** [resolved](../conflicts/prevent-avoidable-operator-cleanup-after-verified-.md)

## Technical Approach

Bind automatic rebase-recovery resume to one verified replay attempt: the rebase writer persists the attempt's inputs and a generation-bound halt, verification checks the completed revision against those inputs, and the daemon's halted-feature maintenance pass reconciles and conditionally clears that exact halt under one owner.

## Tasks

Use scoped RED/GREEN checks for every task. Use local Git fixtures and controlled daemon dependencies for integration proof.

### Task 1: Classify and persist recoverable replay attempts

**Story:** Story 1
**Type:** infrastructure

**Steps:** At replay start, persist the immutable inputs and execution owner in feature-scoped operation state before Git moves HEAD. Publish the new halt disposition only for a matching attempt with durable inputs. Update every halt-class reader and writer inventory. Exercise the ordinary foreground and daemon-started replay entry points.

**Done when:**

- [test] The rebase writer binds rebase-recovery to a distinct generation, pre-replay tip, merge base, target, feature and child. A partial record, absent seed or legacy needs-human halt grants no automatic recovery.
- [test] Base-advance, episode-end, progress and dispatch retry paths retain rebase-recovery; unknown and needs-human remain retained. Kickback authorization cannot clear it.

**Files likely touched:**

- `src/conductor/src/engine/rebase.ts`
- `src/conductor/src/engine/halt-marker.ts`
- `src/conductor/src/types/halt.ts`
- `src/conductor/src/engine/halt-classification.ts`
- `src/conductor/src/engine/daemon-rekick.ts`
- `src/conductor/test/engine/rebase.test.ts`
- `src/conductor/test/engine/daemon-rekick.test.ts`

**Dependencies:** none

### Task 2: Verify the completed revision

**Story:** Story 1
**Type:** negative-path

**Steps:** Extract completion verification from the normal replay path behind the Git runner. Use the immutable attempt inputs and the accepted replay content for the completed revision. Clean reconstruction can prove the exact tree; a conflicted replay needs revision-bound validation of the resolved intent. If that evidence is unavailable or Git fails, return the specific blocker. Never infer authorization from subject matches or a clean tree. Expose the reason through the existing halt diagnostics.

**Done when:**

- [test] On ordinary daemon evaluation an active rebase, dirty checkout, missing or contradictory attempt evidence, or unverifiable feature content each leaves the build halted and reports that specific condition; repeated evaluation spends zero build attempts.
- [test] The verifier rejects a clean revision with matching subjects and missing feature content, and accepts a completed revision whose preserved content and attempt identity are proven.

**Files likely touched:**

- `src/conductor/src/engine/rebase.ts`
- `src/conductor/src/engine/rebase-replay.ts`
- `src/conductor/src/engine/daemon-rekick.ts`
- `src/conductor/test/engine/rebase-replay.test.ts`
- `src/conductor/test/engine/rebase.test.ts`

**Dependencies:** Task 1

### Task 3: Serialize admission against halt and ownership changes

**Story:** Story 2
**Type:** negative-path

**Steps:** Use one feature-scoped ownership boundary for conditional clear and competing halt/park mutations. Include flat features and stacked execution children. Under that boundary compare the live generation, current HEAD, park, execution owner and blockers. Revalidate scheduler ownership at dispatch. Exercise races using controlled barriers between verification and admission.

**Done when:**

- [test] A park present before verification or placed during it survives admission and yields zero dispatches; after explicit release ordinary scheduling resumes the verified feature without another halt clear.
- [test] For an independent blocker, replacement halt with identical wording, changed revision or changed execution child, admission rejects the earlier verification and preserves current state. Recovering one of two halted features leaves the other halt and dispatch count unchanged.

**Files likely touched:**

- `src/conductor/src/engine/halt-marker.ts`
- `src/conductor/src/engine/daemon-park-cli.ts`
- `src/conductor/src/engine/daemon-rekick.ts`
- `src/conductor/src/engine/daemon.ts`
- `src/conductor/test/engine/daemon-rekick.test.ts`

**Dependencies:** Task 2

### Task 4: Resume once through the ordinary daemon

**Story:** Story 3, Story 1
**Type:** happy-path

**Steps:** Wire the verifier into halted-feature maintenance at daemon startup and ordinary iterations. Apply the existing rebase transition before clearing exactly the matching halt. Persist consumption so a restart before or after clearing can finish admission once. Use the canonical event spine for the clear and the existing scheduler for dispatch. Update the completed-rebase runbook and README in this behavior change.

**Done when:**

- [test] With upstream unchanged, ordinary daemon evaluation of a verified completed rebase for the halted attempt starts the next required step without operator cleanup or waiver.
- [test] The rebase transition reruns the invalidated check on the recovered revision and retains the result of the still-valid completed check; a failed required rerun blocks delivery at the delivery gate.
- [test] On restart during transition recording or after clear before dispatch, evaluating the same attempt twice produces one effective continuation, executes the next required step once and preserves previously completed work with valid evidence.
- [test] The confirmed clear produces one halt_cleared event for the recovered attempt. The scheduler admits work only if current park, owner and revision still agree.

**Files likely touched:**

- `src/conductor/src/daemon-cli.ts`
- `src/conductor/src/engine/daemon.ts`
- `src/conductor/src/engine/rebase-transition.ts`
- `src/conductor/src/engine/daemon-rekick.ts`
- `src/conductor/src/types/events.ts`
- `src/conductor/test/engine/daemon-rekick.test.ts`
- `src/conductor/test/engine/rebase-transition.test.ts`
- `README.md`
- `docs/runbooks/stalled-or-stuck-feature.md`

**Dependencies:** Task 3

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
|---|---|---|---|
| Story 1 happy: Given a completed rebase for the halted attempt whose checks pass, when the daemon evaluates the feature with upstream unchanged, then the next required step starts without operator cleanup or a waiver. | 4 | "With upstream unchanged, ordinary daemon evaluation of a verified completed rebase for the halted attempt starts the next required step without operator cleanup or waiver." | diff-local |
| Story 1 negative: Given an active rebase, a dirty checkout, missing or contradictory attempt evidence, or a revision whose feature content cannot be verified, when the daemon evaluates the feature, then the build stays halted and reports the specific condition. | 2 | "On ordinary daemon evaluation an active rebase, dirty checkout, missing or contradictory attempt evidence, or unverifiable feature content each leaves the build halted and reports that specific condition; repeated evaluation spends zero build attempts." | diff-local |
| Story 2 happy: Given a verified feature parked by its operator, when the operator releases it, then ordinary scheduling can resume it without a separate halt clear. | 3 | "A park present before verification or placed during it survives admission and yields zero dispatches; after explicit release ordinary scheduling resumes the verified feature without another halt clear." | diff-local |
| Story 2 negative: Given a park already in effect or applied during verification, when recovery reaches admission, then the park survives and the feature receives zero dispatches. | 3 | "A park present before verification or placed during it survives admission and yields zero dispatches; after explicit release ordinary scheduling resumes the verified feature without another halt clear." | diff-local |
| Story 2 negative: Given another blocker, a replacement halt with identical wording, a changed revision, or a different execution child, when the daemon attempts to use the earlier verification, then it declines that continuation and preserves current state. | 3 | "For an independent blocker, replacement halt with identical wording, changed revision or changed execution child, admission rejects the earlier verification and preserves current state. Recovering one of two halted features leaves the other halt and dispatch count unchanged." | diff-local |
| Story 3 happy: Given a verified revision with one invalidated check and one still-valid check, when recovery completes, then the invalidated check runs against that revision and the completed check retains its result. | 4 | "The rebase transition reruns the invalidated check on the recovered revision and retains the result of the still-valid completed check; a failed required rerun blocks delivery at the delivery gate." | diff-local |
| Story 3 negative: Given the daemon stops while recording the transition or after clearing the halt but before dispatch, when it restarts and evaluates the same attempt twice, then only one continuation takes effect. | 4 | "On restart during transition recording or after clear before dispatch, evaluating the same attempt twice produces one effective continuation, executes the next required step once and preserves previously completed work with valid evidence." | diff-local |
| Story 3 negative: Given a required rerun fails, when the feature reaches its delivery gate, then delivery stays blocked by the failed check. | 4 | "The rebase transition reruns the invalidated check on the recovered revision and retains the result of the still-valid completed check; a failed required rerun blocks delivery at the delivery gate." | diff-local |

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
|---|---|---|---|
| adr-2026-11-19-verified-rebase-admission#D1 | task | task-1 | The rebase writer binds rebase-recovery to a distinct generation, pre-replay tip, merge base, target, feature and child. A partial record, absent seed or legacy needs-human halt grants no automatic recovery. |
| adr-2026-11-19-verified-rebase-admission#D2 | task | task-2 | The verifier rejects a clean revision with matching subjects and missing feature content, and accepts a completed revision whose preserved content and attempt identity are proven. |
| adr-2026-11-19-verified-rebase-admission#D3 | task | task-4 | On restart during transition recording or after clear before dispatch, evaluating the same attempt twice produces one effective continuation, executes the next required step once and preserves previously completed work with valid evidence. |
| adr-2026-07-28-total-halt-classification-legacy-boundary#D1 | task | task-1 | The rebase writer binds rebase-recovery to a distinct generation, pre-replay tip, merge base, target, feature and child. A partial record, absent seed or legacy needs-human halt grants no automatic recovery. |
| adr-2026-07-28-total-halt-classification-legacy-boundary#D2 | task | task-1 | Base-advance, episode-end, progress and dispatch retry paths retain rebase-recovery; unknown and needs-human remain retained. Kickback authorization cannot clear it. |
| adr-2026-07-28-total-halt-classification-legacy-boundary#D5 | task | task-1 | Base-advance, episode-end, progress and dispatch retry paths retain rebase-recovery; unknown and needs-human remain retained. Kickback authorization cannot clear it. |
| adr-2026-07-28-total-halt-classification-legacy-boundary#D6 | task | task-1 | The rebase writer binds rebase-recovery to a distinct generation, pre-replay tip, merge base, target, feature and child. A partial record, absent seed or legacy needs-human halt grants no automatic recovery. |
| adr-2026-07-28-total-halt-classification-legacy-boundary#D3 | no-change | none | No migration of pre-boundary halts. |
| adr-2026-07-28-total-halt-classification-legacy-boundary#D4 | no-change | none | Canonical marker and class publication continues to fail closed on partial writes. |
| adr-2026-07-28-total-halt-classification-legacy-boundary#D7 | no-change | none | Backlog and generic retry scheduling retain their existing contracts. |

### Task rem-prd-audit-5: In src/conductor/src/engine/daemon-rekick.ts admitVerifiedRebaseRecoveries, stop skipping silently when readAttempt returns no attempt. Log `verified-rebase <slug>: retained — rebase recovery attempt evidence is missing or invalid` and keep the halt, so a missing, partial or malformed attempt reaches the evaluator's specific reason. In src/conductor/test/daemon-cli-progress-rekick-wiring.test.ts and src/conductor/test/engine/daemon-rekick.test.ts, assert that this reason is reported, the halt is retained, and repeated evaluation spends zero build attempts.
**Gate:** prd-audit
**Rationale:** Verified at src/conductor/src/engine/daemon-rekick.ts:205-206: a missing, partial or malformed attempt record hits `if (!expected) continue;` and is skipped silently. Task 2's first Done-when requires that missing or contradictory attempt evidence leaves the build halted and reports that specific condition, so Task 2 admits this repair as BUILD work. Task 1's retained-halt behavior still holds because the halt stays intact. Only the missing diagnostic is added, and the existing wiring test is made stronger rather than looser.
**Criterion:** S1.2
**Parent task:** 2
**Done when:**
- [test] S1.2 is satisfied by this task.
- The repair for task rem-prd-audit-5 is committed and its targeted tests pass.

### Task rem-as-built-6: Route verified-rebase recovery (src/conductor/src/daemon-cli.ts:2585-2618) and the halt and park writers (src/conductor/src/engine/halt-marker.ts, src/conductor/src/engine/park-marker.ts) through one feature-scoped serialization boundary. Under it, recheck generation, HEAD, child, park and blockers, then clear HALT/HALT.class only if the live halt still matches the verified generation. In src/conductor/test/engine/daemon-rekick.test.ts, add barrier-controlled tests in which a replacement halt or a park placed after verification survives and yields zero dispatches.
**Gate:** as-built
**Rationale:** Confirmed at daemon-cli.ts:2613-2614: HALT is renamed and HALT.class removed unconditionally after admission checks that ran much earlier. This is drift from ADR decision 3, which requires serializing recovery with halt, park and ownership mutations and conditionally clearing that exact halt. Task 3 admits this repair: one feature-scoped ownership boundary, and rejection of a replacement halt with identical wording. No architectural decision is open.
**Governing clause:** adr-2026-11-19-verified-rebase-admission decision 3
**Done when:**
- adr-2026-11-19-verified-rebase-admission decision 3 is satisfied by this task.
- The repair for task rem-as-built-6 is committed and its targeted tests pass.

### Task rem-as-built-7: In src/conductor/src/daemon-cli.ts verified-rebase recovery, pass the verified execution child to applyRebaseVerdicts, matching applyRebaseTransition, so verdict evaluation and transition application use the same child-scoped records. In src/conductor/test/engine/rebase-transition.test.ts or the daemon-cli wiring test, add a stacked-child test asserting that child gate verdicts are updated and flat records are untouched.
**Gate:** as-built
**Rationale:** Confirmed at daemon-cli.ts:2591-2597: applyRebaseVerdicts is called without the child argument, while applyRebaseTransition receives child at :2608. Verdicts and the transition therefore target different record scopes. ADR decision 3 requires the existing rebase transition under the verified child, and Tasks 3 and 4 cover stacked execution children. This is a conforming implementation fix.
**Governing clause:** adr-2026-11-19-verified-rebase-admission decision 3
**Done when:**
- adr-2026-11-19-verified-rebase-admission decision 3 is satisfied by this task.
- The repair for task rem-as-built-7 is committed and its targeted tests pass.

### Task rem-as-built-8: In src/conductor/src/daemon-cli.ts verified-rebase recovery, look for a recorded pending or completed rebase operation for operationId `verified-rebase-<completedHead>` before calling applyRebaseVerdicts. Resume a pending one via completeInterruptedRebaseOperation (src/conductor/src/engine/rebase-transition.ts), or accept a completed result, without writing a new provisional descriptor (src/conductor/src/engine/rebase.ts). In src/conductor/test/engine/rebase-transition.test.ts, add a test for a restart during transition recording, asserting one effective continuation.
**Gate:** as-built
**Rationale:** Confirmed: recovery always calls applyRebaseVerdicts before checking for a recorded operation. Per the finding, that call overwrites the durable descriptor (engine/rebase.ts:2849) and defeats the prior-operation check (rebase-transition.ts:254). ADR decision 3 and Task 4's restart Done-when require finishing a pending transition for the same attempt exactly once. ADR assumption A2 names completeInterruptedRebaseOperation as the mechanism, so no architectural decision is open.
**Governing clause:** adr-2026-11-19-verified-rebase-admission decision 3
**Done when:**
- adr-2026-11-19-verified-rebase-admission decision 3 is satisfied by this task.
- The repair for task rem-as-built-8 is committed and its targeted tests pass.

### Task rem-as-built-9: In src/conductor/src/daemon-cli.ts, publish verified-rebase halt_cleared through the canonical feature event spine: attach EventPersister so it lands in the feature's .pipeline/events.jsonl, and attribute the daemon-level emission to the feature slug (src/conductor/src/types/events.ts if a field is needed). Reconcile on restart so a clear whose event was not published emits exactly one halt_cleared. In src/conductor/test/engine/daemon-rekick.test.ts, assert exactly one feature-attributed event across an interrupted-then-resumed clear.
**Gate:** as-built
**Rationale:** Confirmed at daemon-cli.ts:2615-2618: the feature emitter has only an AuditTrailWriter, so halt_cleared never reaches the feature's .pipeline/events.jsonl, and the daemon emission carries no feature identity. The clear also happens before publication. Task 4 requires the canonical event spine for the clear, one halt_cleared per recovered attempt, and restart safety after the clear. This extends the existing spine with no new channel.
**Governing clause:** adr-2026-11-19-verified-rebase-admission decision 3
**Done when:**
- adr-2026-11-19-verified-rebase-admission decision 3 is satisfied by this task.
- The repair for task rem-as-built-9 is committed and its targeted tests pass.

### Task rem-as-built-10: Remove the `engine/rebase-recovery-attempt.ts -> filesystem` and `engine/rebase-replay.ts -> filesystem` lines from src/conductor/test/structural/boundary-allowlist.txt. Refactor src/conductor/src/engine/rebase-recovery-attempt.ts and src/conductor/src/engine/rebase-replay.ts to take filesystem access through the existing injected port, wired from their callers (src/conductor/src/daemon-cli.ts, src/conductor/src/engine/rebase.ts), so the structural boundary test passes and the existing attempt-persistence and replay-verification tests stay green.
**Gate:** as-built
**Rationale:** Confirmed at src/conductor/test/structural/boundary-allowlist.txt:308-309: two new filesystem exceptions were added, for engine/rebase-recovery-attempt.ts and engine/rebase-replay.ts. ADR adr-2026-11-07 decision 4 makes the allowlist shrink-only, so this is conforming implementation drift. Tasks 1 and 2, which own those modules, admit the repair. Behavior is preserved by injecting the existing filesystem port, and the Task 1 and Task 2 tests must keep passing.
**Governing clause:** adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4
**Done when:**
- adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4 is satisfied by this task.
- The repair for task rem-as-built-10 is committed and its targeted tests pass.

### Task rem-prd-audit-refusal-f9b2c713-a80e-45df-9685-626a7a7df4ac: In src/conductor/src/engine/park-marker.ts (writeOperatorPark, writeAutoPark) and src/conductor/src/engine/halt-marker.ts (writeHaltMarker), remove the acquireFeatureDispatchLease call and the 'feature serialization boundary unavailable' failure, so marker writes never depend on who holds the feature dispatch lease. Keep the in-process withFeatureDispatchSerialization queue, and coordinate with another process's recovery clear only through a briefly held marker-mutation lock, separate from the dispatch lease and provided by src/conductor/src/engine/feature-dispatch-lease.ts. A writer waits a short bounded time for that lock and then writes its marker anyway; it never refuses. Keep the exclusive-create park idempotency and the existing filesystem failure results.
**Gate:** prd-audit
**Rationale:** Verified at src/conductor/src/engine/park-marker.ts (writeOperatorPark, writeAutoPark) and src/conductor/src/engine/halt-marker.ts (writeHaltMarker): all three acquire the dispatch lease and fail with 'feature serialization boundary unavailable' when another owner holds it. The repair removes that refusal and adds no capability. The writers return to publishing their markers whoever owns the dispatch. The process-local lease registry existed only to make those writers re-entrant, so it becomes orphaned and goes too. Interactive runs then need no registration, because their halt writes no longer consult the lease. Tasks 3 and rem-as-built-6 keep their behavior: a replacement halt or a park placed after verification must still survive and yield zero dispatches, and their barrier-controlled tests stay. The recovery-side protection is covered by the as-built park finding's task. No architectural decision is open, since the recorded refusal settles the required behavior
**Criterion:** NC-1
**Governing clause:** Refused NC-1 (decision f9b2c713-a80e-45df-9685-626a7a7df4ac r1)
**Done when:**
- [test] NC-1 is satisfied by this task.
- Refused NC-1 (decision f9b2c713-a80e-45df-9685-626a7a7df4ac r1) is satisfied by this task.
- The repair for task rem-prd-audit-refusal-f9b2c713-a80e-45df-9685-626a7a7df4ac is committed and its targeted tests pass.

### Task rem-prd-audit-refusal-f9b2c713-a80e-45df-9685-626a7a7df4ac-2: In src/conductor/src/engine/feature-dispatch-lease.ts, remove the now-orphaned locallyOwnedLeases registry, registerFeatureDispatchLease and the allowReentrant option, and their uses in src/conductor/src/engine/daemon-runner.ts, src/conductor/src/engine/executor-child-runtime.ts and src/conductor/src/daemon-cli.ts, so a second dispatch acquisition is refused as a live owner as it was before. Replace the re-entrancy tests in src/conductor/test/engine/feature-dispatch-lease.test.ts, and in src/conductor/test/engine/park-marker.test.ts, src/conductor/test/engine/halt-marker.test.ts and src/conductor/test/engine/interactive-run-lease.test.ts assert that operator park, auto-park and halt writes all succeed while a live owner holds the on-disk dispatch lease, including a halt written by an interactive run that holds its own lease.
**Gate:** prd-audit
**Rationale:** Verified at src/conductor/src/engine/park-marker.ts (writeOperatorPark, writeAutoPark) and src/conductor/src/engine/halt-marker.ts (writeHaltMarker): all three acquire the dispatch lease and fail with 'feature serialization boundary unavailable' when another owner holds it. The repair removes that refusal and adds no capability. The writers return to publishing their markers whoever owns the dispatch. The process-local lease registry existed only to make those writers re-entrant, so it becomes orphaned and goes too. Interactive runs then need no registration, because their halt writes no longer consult the lease. Tasks 3 and rem-as-built-6 keep their behavior: a replacement halt or a park placed after verification must still survive and yield zero dispatches, and their barrier-controlled tests stay. The recovery-side protection is covered by the as-built park finding's task. No architectural decision is open, since the recorded refusal settles the required behavior
**Criterion:** NC-1
**Governing clause:** Refused NC-1 (decision f9b2c713-a80e-45df-9685-626a7a7df4ac r1)
**Done when:**
- [test] NC-1 is satisfied by this task.
- Refused NC-1 (decision f9b2c713-a80e-45df-9685-626a7a7df4ac r1) is satisfied by this task.
- The repair for task rem-prd-audit-refusal-f9b2c713-a80e-45df-9685-626a7a7df4ac-2 is committed and its targeted tests pass.

### Task rem-as-built-11: In the verified-rebase admit closure in src/conductor/src/daemon-cli.ts, keep the dispatch lease for execution ownership, and take the separate marker-mutation lock from src/conductor/src/engine/feature-dispatch-lease.ts only around the final recheck, halt_cleared publication and HALT/HALT.class clear, never across transition or gate verification work. If recovery cannot take that lock, it retains the halt. Make the clear conditional on the exact verified generation, so a replacement halt from a writer that stopped waiting for the lock survives with its class. In src/conductor/test/engine/daemon-park-cli.test.ts, assert that parking a stacked feature whose dispatch lease is held by a live owner returns 0 and publishes the marker, and that parking it again returns 0 with the marker unchanged. In src/conductor/test/engine/daemon-rekick.test.ts, keep the existing writer-race tests and add cases where a replacement halt or a park arrives just before the final clear and survives with zero dispatches.
**Gate:** as-built
**Rationale:** Verified: writeOperatorPark throws before publishing when the dispatch lease is held, and the park command calls it even for an already-parked slug, so both the running-feature park and the idempotent re-park fail. The refusal tasks remove the writer-side refusal. This task supplies the other half, which is protecting recovery's clear without blocking writers, and proves the operator command end to end. Task 3 admits it: it owns the conditional clear against competing halt and park mutations, and it names src/conductor/src/engine/daemon-park-cli.ts. ADR verified-rebase-admission decision 3 still holds because recovery keeps the dispatch lease for execution ownership and serializes its final recheck and clear with marker writers. The race coverage from rem-as-built-6 is kept. No architectural decision is open
**Governing clause:** adr-2026-07-04-park-unpark-cli-verbs decision 2
**Done when:**
- adr-2026-07-04-park-unpark-cli-verbs decision 2 is satisfied by this task.
- The repair for task rem-as-built-11 is committed and its targeted tests pass.

### Task rem-prd-audit-rem-prd-audit-12: In the verified-rebase admit closure in src/conductor/src/daemon-cli.ts, stop passing every ALL_STEPS name as downstreamSteps to completeInterruptedRebaseOperation. Pass the gates a file-changing rebase can make stale, derived from the same GATE_SURFACE registry (src/conductor/src/engine/gate-invalidation.ts) that applyRebaseVerdicts uses on its fail-closed path, including manual_test only when it ran, plus finish. Export one shared helper for that set so production and tests use the same value. Never include rebase, DECIDE steps or a completed build, and leave skipped gates skipped. In src/conductor/src/engine/rebase-transition.ts, never treat rebase as a gate invalidated by its own operation, including when an already persisted applying record lists it, so such a record completes instead of being refused on every pass. In src/conductor/test/engine/rebase-transition.test.ts, keep the existing provisional-record test and add cases that use the shared production set and a persisted record listing rebase. Assert that the operation becomes applied, affected validation gates reopen, completed DECIDE and BUILD state is unchanged, and a second evaluation returns already-applied. In src/conductor/test/engine/daemon-cli-progress-rekick-wiring.test.ts, drive the real admit closure from an interrupted provisional record and assert that the halt clears once, with one halt_cleared event and no refusal.
**Gate:** prd-audit
**Rationale:** Both restart windows are implementation defects inside task 4's approved restart criterion, and adr-2026-11-19 decision 3 already requires a pending transition to finish once. Confirmed in source: daemon-cli.ts passes all of ALL_STEPS, including rebase and completed DECIDE and BUILD steps, as downstreamSteps. completeInterruptedRebaseOperation then invalidates rebase, applyRebaseTransition rewrites it as satisfied, and its agreement check refuses. Copying conductor.ts's slice(rebaseIndex + 1) is not a fix, because ALL_STEPS has only finish after rebase, so the validation gates a rebase makes stale would stay passed. The correct set is the affected gates applyRebaseVerdicts already uses on its fail-closed path. This task repairs window 1 and proves recovery end to end. Window 2, the abandoned marker lock, is repaired by rem-as-built-13. The existing restart test in rebase-transition.test.ts keeps its coverage and is extended, not replaced. The conductor.ts caller is a sibling site but is excluded: it serves the ordinary rebase path, which this criterion does not cover.
**Criterion:** S3.2
**Parent task:** 4
**Done when:**
- [test] S3.2 is satisfied by this task.
- The repair for task rem-prd-audit-rem-prd-audit-12 is committed and its targeted tests pass.

### Task rem-as-built-rem-as-built-13: In src/conductor/src/engine/feature-dispatch-lease.ts, make acquireMarkerMutationLock recover from a dead owner. Record host, pid, process start time and token as the owner, using the existing linuxProcessStartTime and owner parsing, and publish the lock directory and its owner together so a crash cannot leave a lock without an owner. When the lock exists, reclaim it only if its recorded process is no longer the same live process or its owner record is missing or unreadable after the bounded wait. Recheck the exact owner before atomically moving the stale directory aside, so two contenders cannot both acquire it or remove a fresh lock. A crash during reclamation must also be recoverable by the next caller. Never reclaim from a live owner. Keep the bounded wait, writers publishing their marker without the lock, and recovery retaining the halt while a live owner holds it. In src/conductor/test/engine/feature-dispatch-lease.test.ts, cover a dead owner, a reused pid with a different start time, a missing or unreadable owner, an interrupted reclamation, a live owner that is not displaced, and two contenders reclaiming at once. In src/conductor/test/engine/daemon-cli-progress-rekick-wiring.test.ts, assert that an abandoned marker lock left after the transition does not stop the next recovery pass from clearing the halt once.
**Gate:** as-built
**Rationale:** The approved architecture already requires restart recovery without operator cleanup, so this is conforming BUILD work under adr-2026-11-19 decision 3. Confirmed in source: acquireMarkerMutationLock stores only a UUID and returns undefined when the directory already exists, so a dead owner blocks every later clear. The repair must also cover a death between creating the directory and writing the owner, and a death during reclamation. The dispatch lease's recovery.json claim can itself be abandoned, so it must not be copied unchanged. The repair keeps the behaviour required by rem-as-built-11 and the refusal rework: writers wait briefly and then publish anyway, and recovery keeps the halt while a live owner holds the lock.
**Governing clause:** adr-2026-11-19-verified-rebase-admission decision 3
**Done when:**
- adr-2026-11-19-verified-rebase-admission decision 3 is satisfied by this task.
- The repair for task rem-as-built-rem-as-built-13 is committed and its targeted tests pass.

### Task rem-as-built-rem-as-built-14: In src/conductor/src/engine/halt-marker.ts, make an interrupted clearRebaseRecoveryHaltIfGeneration recoverable. Use discoverable claim names for HALT and HALT.class, and add a reconciliation function that restores an abandoned claim to the canonical HALT, with its class, whenever no canonical HALT exists. It must never overwrite a newer canonical HALT or pair one halt's body with another halt's class; when the class cannot be established, leave the halt unclassified so it is retained. Reconcile under the marker-mutation lock so a clear in progress in a live process is not undone. Call it from src/conductor/src/daemon-cli.ts at daemon startup and before each verified-rebase recovery pass, ahead of listHaltedWorktrees in src/conductor/src/engine/daemon-rekick.ts and ahead of any dispatch decision. A restored verified generation must go through normal admission again and still produce only one halt_cleared event. In src/conductor/test/engine/halt-marker.test.ts, simulate a process death after each rename in the clear, with the original halt and with a replacement published between the check and the rename, and assert that the blocker is canonical again after reconciliation with its class, or unclassified when the class is unknown. In src/conductor/test/engine/daemon-rekick.test.ts, assert that a replacement halt hidden by an interrupted clear is restored and yields zero dispatches, and keep the existing writer-race tests.
**Gate:** as-built
**Rationale:** adr-2026-11-19 decision 3 already requires clearing only the exact verified halt and finishing safely after a restart, so no architectural decision is open. Confirmed in source: clearRebaseRecoveryHaltIfGeneration renames whatever HALT is live to a randomly named claim before checking the claimed bytes, and no code looks for that claim afterwards. A crash there hides a replacement halt, and listHaltedWorktrees checks only the canonical HALT. Because writers may publish without the lock, the window cannot be closed by locking alone, so the claim must be discoverable and restored before any halt listing or dispatch decision. The existing generation check, the survival of replacements in the uninterrupted path, and the writer-race tests from rem-as-built-6 and rem-as-built-11 are preserved.
**Governing clause:** adr-2026-11-19-verified-rebase-admission decision 3
**Done when:**
- adr-2026-11-19-verified-rebase-admission decision 3 is satisfied by this task.
- The repair for task rem-as-built-rem-as-built-14 is committed and its targeted tests pass.

### Task rem-as-built-rem-as-built-15: In src/conductor/src/engine/feature-dispatch-lease.ts, replace the Date.now deadline in acquireMarkerMutationLock with a fixed number of retry delays derived from waitMs and MARKER_MUTATION_RETRY_MS, so the wait stays bounded without reading the clock. Include the abandoned-owner reclamation from rem-as-built-13 in the same bounded loop and add no other clock read. Remove the `engine/feature-dispatch-lease.ts -> clock` line from src/conductor/test/structural/boundary-allowlist.txt and add no replacement exception. In src/conductor/test/engine/feature-dispatch-lease.test.ts, assert that a lock held by a live owner returns undefined after the bounded retries and that a lock released during the wait is acquired. The structural boundary test must pass with the line removed.
**Gate:** as-built
**Rationale:** The approved shrink-only ratchet in adr-2026-11-07 decision 4 is authoritative, and the branch diff confirms one added allowlist line for this module. The clock is read only to bound a 40 ms wait. The same ADR puts timers outside the clock boundary, so a bounded number of retry delays gives the same wait without a clock read or a new port. The lock's existing wait and retry behaviour must survive. The module's filesystem line and the clock lines for halt-marker.ts and park-marker.ts are excluded because this branch did not add them.
**Governing clause:** adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4
**Done when:**
- adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4 is satisfied by this task.
- The repair for task rem-as-built-rem-as-built-15 is committed and its targeted tests pass.
