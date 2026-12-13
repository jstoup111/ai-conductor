# Implementation Plan: a recorded PLAN_GAP satisfies prd_audit, and finish-fence re-opens are capped

**Date:** 2026-12-13
**Design:** `.docs/decisions/architecture-review-2026-12-13-finish-phase-validator-re-opens-prd-audit-indefini.md`
**Stories:** `.docs/stories/finish-phase-validator-re-opens-prd-audit-indefini.md`
**Conflict check:** Clean as of 2026-12-13

## Summary

Makes the `prd_audit` gate treat an engine-recorded `PLAN_GAP` as settled, so the finish
validation fence stops re-opening an audit the routing step already let through, and makes
every finish-fence re-open consume the re-opened validator's durable kickback budget, report
the real count, and halt `needs-human` at the cap. 9 tasks, single PR.

## Technical Approach

- **Settlement rule.** `prdAuditBlockingFindings` in `src/conductor/src/engine/artifacts.ts`
  already skips a decided `OVER_SCOPE` finding. Add the second settled case: a criterion
  judgment graded `PLAN_GAP` is settled when `verdict.recordedDispositions` holds an entry with
  the same `criterionId`, grade `PLAN_GAP`, decision `record`, and authority `engine`. Nothing
  else about a `PLAN_GAP` is settled. The function is reached by the `prd_audit` completion
  predicate and by stale-evidence preservation, so both change together.
- **One rule.** `classifyPrdAuditGaps` in the same file filters grades on its own. Make it skip
  the same recorded `PLAN_GAP` rows through one shared helper, so the two readers cannot
  disagree.
- **The route is not edited.** `routeCurrentPrdAuditPlanGaps` in
  `src/conductor/src/engine/conductor.ts` keeps deciding the policy and writing the `record`
  disposition. After routing, the step loop already re-scores the gate with
  `computeAndWriteVerdict`; with the new rule that re-score is satisfied.
- **Fence charge.** In the `step.name === 'finish'` fence branch of the step loop, before the
  redirect, call the kickback budget for the redirect target (the earliest non-green
  validator) with the reason `finish validation fence: <reason>`. Charge the feature-level
  ledger: validators are feature-wide steps, so pass no child. `bumpKickbackGateInLedger`
  already restarts the count at 1 when the tree hash changed and reports `exhausted` on the
  third charge of an unchanged tree. Follow the `finish` publication `retry_build` branch in
  the same file, which makes the same call and halts the same way; it charges the `finish`
  entry and must keep doing so.
- **Counted event and cap halt.** Emit the `kickback` event with the charged entry's `count`
  instead of the literal `1`. When the charge reports `exhausted`, do not emit a `kickback`, do
  not redirect, and halt `needs-human` through the existing serial halt path with a reason that
  names the validator, the number of re-opens, `cap 2` (from `MAX_KICKBACKS_PER_GATE`), and the
  fence reason.
- **Unreadable ledger.** `bumpKickbackGateInLedger` throws when the ledger is present but
  unreadable. Let that stop the run before any redirect; do not catch it into a fresh budget.
- **Test pattern.** Fence tests live in
  `src/conductor/test/engine/conductor-finish-publication.test.ts`; follow its fixtures
  (`writeGreenShipValidatorEvidence`, `writePrdAuditFixture`, a `finishPublication.advance`
  spy, `fromStep: 'finish'`). To keep a validator non-green while its dispatch succeeds, use
  the mocked-dispatch mode the fence already supports: `verifyArtifacts: false` with
  `finishPublication.requiresArtifactValidation: true`, so the runner result completes the step
  and the fence still reads the on-disk evidence. This fixture shape is inferred from
  `nonGreenFinishValidators`; if it does not hold, use any fixture in which the validator's
  step completes and its recomputed gate verdict stays unsatisfied. PRD-audit route tests live
  in `src/conductor/test/prd-audit-kickback.test.ts` and
  `src/conductor/test/engine/conductor-verdicts-and-daemon.test.ts`. Follow
  `.agents/skills/write-tests/SKILL.md`.

## Prerequisites

- None.

## Tasks

### Task 1: Settle an engine-recorded PLAN_GAP in the prd_audit gate
**Story:** Story 1
**Type:** negative-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/prd-audit-preservation.test.ts` for every Done-when check below, each persisting a complete typed PRD-audit verdict and scoring the gate with `computeAndWriteVerdict`.
2. Verify the tests fail (RED).
3. Implement the settled case in `prdAuditBlockingFindings`.
4. Verify the tests pass (GREEN).
5. Commit with message: "fix(prd-audit): an engine-recorded PLAN_GAP no longer blocks the gate"

**Done when:**
- [test] A gate-scoring test asserts `computeAndWriteVerdict` for `prd_audit` writes `satisfied: true` for a complete verdict whose only non-PASS judgment is a `PLAN_GAP` with a `recordedDispositions` entry of the same criterion id, grade `PLAN_GAP`, decision `record`, and authority `engine`.
- [test] A gate-scoring test asserts `computeAndWriteVerdict` for `prd_audit` writes `satisfied: false` for a complete verdict with a `PLAN_GAP` judgment and no recorded disposition for that criterion, with a reason from `prdAuditBlockingReason` containing that criterion id followed by `(PLAN_GAP)`.
- [test] A gate-scoring test asserts `computeAndWriteVerdict` for `prd_audit` writes `satisfied: false` for a verdict with a `PLAN_GAP` judgment on one criterion and an engine `record` disposition naming a different criterion, with a reason naming the criterion that has no disposition.
- [test] A table test over a same-criterion disposition with decision `accept`, with decision `refuse`, and with decision `record` but an authority other than `engine` asserts `computeAndWriteVerdict` for `prd_audit` writes `satisfied: false` with a reason naming that criterion in each case.

**Files likely touched:**
- `src/conductor/src/engine/artifacts.ts` — settled case in `prdAuditBlockingFindings`
- `src/conductor/test/engine/prd-audit-preservation.test.ts` — gate-scoring tests

**Dependencies:** none

### Task 2: Classify a recorded PLAN_GAP as no blocking gap
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/artifacts.test.ts` for every Done-when check below.
2. Verify the tests fail (RED).
3. Move the settled test into one helper used by both `prdAuditBlockingFindings` and `classifyPrdAuditGaps`.
4. Verify the tests pass (GREEN).
5. Commit with message: "fix(prd-audit): gap classification shares the recorded PLAN_GAP rule"

**Done when:**
- [test] A classification test asserts `classifyPrdAuditGaps` returns kind `clean` for a current complete verdict whose only non-PASS judgment is a `PLAN_GAP` carrying an engine `record` disposition for the same criterion.
- [test] A classification test asserts `classifyPrdAuditGaps` returns kind `needs-decide` with a summary naming the criterion for the same verdict without the recorded disposition.

**Files likely touched:**
- `src/conductor/src/engine/artifacts.ts` — shared settled helper, `classifyPrdAuditGaps`
- `src/conductor/test/engine/artifacts.test.ts` — classification tests

**Dependencies:** Task 1

### Task 3: A recorded negative-path PLAN_GAP reaches finish after one audit
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-finish-publication.test.ts` for every Done-when check below: a serial daemon run whose `prd_audit` runner writes a complete verdict with one `PLAN_GAP` on a negative-path criterion, default PRD-audit configuration, and a publication coordinator spy.
2. Verify the tests fail (RED): before Task 1 the fence re-opens `prd_audit`.
3. Implement nothing beyond Task 1 unless the run exposes a second reader that still blocks; if it does, route it through the shared helper from Task 2.
4. Verify the tests pass (GREEN).
5. Commit with message: "test(prd-audit): a recorded PLAN_GAP publishes after one audit"

**Done when:**
- [test] A serial conductor test whose `prd_audit` dispatch returns one negative-path `PLAN_GAP` under the default policy asserts no HALT file exists after the step, the persisted `prd_audit` gate verdict written by `computeAndWriteVerdict` is `satisfied: true`, and the persisted PRD-audit verdict holds a `recordedDispositions` entry for that criterion with decision `record` and authority `engine`.
- [test] The same conductor test asserts `nonGreenFinishValidators` at the unchanged HEAD does not list `prd_audit`, no `kickback` event with `from: 'finish'` and `to: 'prd_audit'` is emitted, and the publication coordinator's `advance` is called, showing `finish` is dispatched.
- [test] The same conductor test asserts the step runner is invoked for `prd_audit` exactly once for that HEAD across the whole run through `finish`.

**Files likely touched:**
- `src/conductor/test/engine/conductor-finish-publication.test.ts` — end-to-end recorded `PLAN_GAP` test

**Dependencies:** Task 1

### Task 4: A PLAN_GAP recorded at the validation-group join stays green at the fence
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/prd-audit-kickback.test.ts` for every Done-when check below, extending the existing fixture that joins a negative-path `PLAN_GAP` as a recorded member so the run continues to `finish`.
2. Verify the tests fail (RED).
3. Implement nothing beyond Task 1 unless the join path exposes a reader that still blocks; if it does, route it through the shared helper from Task 2.
4. Verify the tests pass (GREEN).
5. Commit with message: "test(prd-audit): a group-joined recorded PLAN_GAP passes the finish fence"

**Done when:**
- [test] A validation-group conductor test whose group join records a negative-path `PLAN_GAP` asserts the finish validation fence's `computeAndWriteVerdict` for `prd_audit` at the same HEAD is `satisfied: true`, so `prd_audit` is green, and that `finish` is dispatched.
- [test] The same validation-group test asserts the step runner is invoked for `prd_audit` exactly once and no `kickback` event with `from: 'finish'` is emitted.

**Files likely touched:**
- `src/conductor/test/prd-audit-kickback.test.ts` — group-join fence test

**Dependencies:** Task 1

### Task 5: The PLAN_GAP policy halts are unchanged
**Story:** Story 1
**Type:** negative-path
**Verify-only:** yes

**Steps:**
1. In `src/conductor/test/engine/conductor-verdicts-and-daemon.test.ts`, add or extend conductor tests for every Done-when check below. These pin behaviour that exists today and must survive Tasks 1-2.
2. Run them; they pass against the Task 1-2 implementation without a production change.
3. Commit with message: "test(prd-audit): pin the PLAN_GAP halt policy beside the recorded case"

**Done when:**
- [test] A conductor test whose first `prd_audit` dispatch returns a `PLAN_GAP` on a happy-path criterion asserts the HALT class written by `writeHaltMarker` is `plan-gap`, the HALT reason names that criterion, the step runner was invoked for `prd_audit` exactly once, and `finish` is not dispatched.
- [test] A conductor test whose `prd_audit` dispatch returns a `PLAN_GAP` on a negative-path criterion and a `FIXABLE` judgment on another criterion asserts the persisted PRD-audit verdict has no `record` disposition and the `prd_audit` gate verdict from `computeAndWriteVerdict` is `satisfied: false` with a reason naming both criteria.
- [test] A conductor test with `prd_audit.halt_on_any_plan_gap` enabled whose `prd_audit` dispatch returns a `PLAN_GAP` on a negative-path criterion asserts the HALT class written by `writeHaltMarker` is `plan-gap` and the persisted PRD-audit verdict has no `record` disposition.

**Files likely touched:**
- `src/conductor/test/engine/conductor-verdicts-and-daemon.test.ts` — policy halt tests

**Dependencies:** Task 2

### Task 6: The finish fence charges the kickback ledger and reports the real count
**Story:** Story 2
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-finish-publication.test.ts` for every Done-when check below, using a validator whose step completes while its recomputed gate verdict stays unsatisfied.
2. Verify the tests fail (RED): today the event count is always 1 and the ledger is never written.
3. Implement the charge in the fence branch and pass the charged entry's `count` to the `kickback` event. Leave the exhausted case for Task 7.
4. Verify the tests pass (GREEN).
5. Commit with message: "fix(finish): fence re-opens consume the validator's kickback budget"

**Done when:**
- [test] A conductor test with one non-green validator and no prior charge asserts the `kickback` event from `finish` to that validator carries `count` 1 and the feature-level kickback ledger entry for that validator written by `bumpKickbackGateInLedger` has `count` 1.
- [test] A conductor test in which the same validator is non-green again on an unchanged tree asserts the fence redirects to it a second time, with the step runner invoked for it a second time, and the second `kickback` event carries `count` 2.
- [test] A conductor test that runs one fence re-open, then constructs a new `Conductor` over the same worktree with the tree unchanged, asserts the second run's `kickback` event from `finish` to that validator carries `count` 2.
- [test] A conductor test in which the tree hash changes between two fence re-opens of the same validator asserts the second `kickback` event carries `count` 1 and no HALT file is written.

**Files likely touched:**
- `src/conductor/src/engine/conductor.ts` — fence branch charge and counted event
- `src/conductor/test/engine/conductor-finish-publication.test.ts` — fence count tests

**Dependencies:** none

### Task 7: The finish fence halts at the kickback cap
**Story:** Story 2
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-finish-publication.test.ts` for every Done-when check below, with a validator that stays non-green on an unchanged tree.
2. Verify the tests fail (RED).
3. Implement the exhausted branch: no event, no redirect, `needs-human` halt through the existing serial halt path with the reason described in Technical Approach.
4. Verify the tests pass (GREEN).
5. Commit with message: "fix(finish): halt when a fence re-open exhausts the kickback cap"

**Done when:**
- [test] A conductor test started at the fence (`fromStep: 'finish'`) with a validator non-green three times on an unchanged tree asserts the step runner is invoked for that validator exactly twice, once per admitted re-open, the publication coordinator's `advance` is never called, and the HALT class written by the fence's exhausted branch is `needs-human`.
- [test] The same conductor test asserts the HALT reason written by the fence's exhausted branch names the validator, the number of re-opens, `cap 2`, and the last fence reason text.
- [test] The same conductor test asserts exactly two `kickback` events from `finish` to that validator were emitted, so none is emitted for the refused third re-open.

**Files likely touched:**
- `src/conductor/src/engine/conductor.ts` — fence exhausted branch
- `src/conductor/test/engine/conductor-finish-publication.test.ts` — cap halt tests

**Dependencies:** Task 6

### Task 8: The fence charge touches only the validator it redirects to
**Story:** Story 2
**Type:** negative-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-finish-publication.test.ts` for every Done-when check below.
2. Verify the tests fail or, for behaviour Task 6 already delivers, pass (RED where new).
3. Correct the fence charge if any check fails: charge only the redirect target, only when the fence is non-green, and only the entry's `count`.
4. Verify the tests pass (GREEN).
5. Commit with message: "test(finish): scope the fence kickback charge to the redirect target"

**Done when:**
- [test] A conductor test with two non-green validators asserts the kickback ledger entry for the earliest one has `count` 1 after the fence redirect and the other validator's ledger entry is byte-identical to its state before the fence ran.
- [test] A conductor test with every applicable validator green asserts the kickback ledger is byte-identical before and after the fence, no `kickback` event is emitted, and the publication coordinator's `advance` is called.
- [test] A conductor test seeding the `prd_audit` ledger entry with `laps` 1 asserts that after the fence charges a re-open of `prd_audit` through `bumpKickbackGateInLedger` the entry's `laps` is still 1.
- [test] A conductor test driving a `finish` publication `retry_build` asserts the `finish` ledger entry's `count` rises by 1 and no validator's ledger entry is created or changed.

**Files likely touched:**
- `src/conductor/src/engine/conductor.ts` — fence branch charge scope
- `src/conductor/test/engine/conductor-finish-publication.test.ts` — charge scope tests

**Dependencies:** Task 6

### Task 9: An unreadable kickback ledger stops the fence
**Story:** Story 2
**Type:** negative-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-finish-publication.test.ts` for every Done-when check below, with a kickback ledger file whose content does not parse.
2. Verify the tests fail (RED).
3. Make the fence charge run before any state change or redirect, and let the ledger's unreadable error stop the run.
4. Verify the tests pass (GREEN).
5. Commit with message: "fix(finish): an unreadable kickback ledger stops the fence redirect"

**Done when:**
- [test] A conductor test with a present but unparseable kickback ledger and one non-green validator asserts the step runner is never invoked for that validator and the publication coordinator's `advance` is never called.
- [test] The same conductor test asserts the run stops with an error, raised from the fence's `bumpKickbackGateInLedger` call, whose text names the kickback ledger.

**Files likely touched:**
- `src/conductor/src/engine/conductor.ts` — fence branch ordering
- `src/conductor/test/engine/conductor-finish-publication.test.ts` — unreadable ledger test

**Dependencies:** Task 6

## Integration Points

- Task 3 and Task 4 own the cross-boundary proof for Story 1: route, verdict store, gate
  predicate, and fence in one run, on the serial path and the validation-group path.
- Tasks 6-9 own the fence-to-ledger boundary through the conductor run, not through the ledger
  helper alone.

## Verification

- [ ] Every task has a `Done when:` block of 2-5 falsifiable checks on single lines
- [ ] Dependencies are explicit and acyclic
- [ ] Every story is the first-cited story of at least one task
- [ ] No task edits `routeCurrentPrdAuditPlanGaps` or any `.docs/` artifact
