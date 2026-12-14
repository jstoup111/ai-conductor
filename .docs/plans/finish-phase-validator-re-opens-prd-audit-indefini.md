# Implementation Plan: every PLAN_GAP halts, and finish-fence re-opens are capped

**Date:** 2026-12-13
**Design:** `.docs/decisions/architecture-review-2026-12-13-finish-phase-validator-re-opens-prd-audit-indefini.md`
**Stories:** `.docs/stories/finish-phase-validator-re-opens-prd-audit-indefini.md`
**Conflict check:** Clean as of 2026-12-13

## Summary

Makes every `PLAN_GAP` criterion finding from `prd_audit` halt the feature `plan-gap` on the
audit that reports it, removes the negative-path record-and-ship branch, retires
`prd_audit.halt_on_any_plan_gap` as an ignored and reported key, and makes every finish-fence
re-open consume the re-opened validator's durable kickback budget, report the real count, and
halt `needs-human` at the cap. 9 tasks, single PR.

## Technical Approach

- **Route.** `routeCurrentPrdAuditPlanGaps` in `src/conductor/src/engine/conductor.ts` collects
  the `PLAN_GAP` criterion judgments of the current complete verdict. Today it halts only for
  those whose story section is not `negative` and otherwise persists an engine `record`
  disposition and returns `record`. Change it to return the `plan-gap` halt whenever there is at
  least one `PLAN_GAP` judgment, naming every such criterion in the detail, and delete the
  record branch (the `hasOtherBlockingGrade` test, the `recordedDispositions` write, and the
  `record` return). The stories file is no longer read there. Both callers already handle the
  halt: the serial tail and the validation-group join through `routeCurrentPrdAudit`.
- **Removal.** `criterionStorySection` and `prdAuditHaltsOnAnyPlanGap` in
  `src/conductor/src/engine/prd-audit-routing.ts` lose their only caller; delete both and their
  imports, following the `code-removal` skill. Keep the `record` kind of the route types: the
  `OVER_SCOPE` route still uses it. Keep the verdict store's acceptance of a `PLAN_GAP`
  disposition so a verdict written before this change still reads.
- **Gate predicate.** `prdAuditBlockingFindings` in `src/conductor/src/engine/artifacts.ts` is
  not changed. It already blocks every `PLAN_GAP`, so a verdict on disk that still carries a
  recorded `PLAN_GAP` is non-green at the finish fence and is audited again.
- **Retired key.** In `src/conductor/src/engine/config.ts`, treat
  `prd_audit.halt_on_any_plan_gap` the way the retired build-review rubric ids are treated:
  whatever its value, push the warning `prd_audit.halt_on_any_plan_gap is retired and ignored
  (<adr stem>).` citing the amended PRD-audit ADR, push a deprecated-key entry with that key and
  ADR stem, and drop the key before validation. Remove it from the validated key list, the
  boolean check, the defaults, and the resolved type, and remove the field from
  `src/conductor/src/types/config.ts`. The existing emitter turns each deprecated-key entry
  into one `config_deprecated_key` event.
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
- **Test pattern.** PRD-audit route tests live in
  `src/conductor/test/engine/conductor-verdicts-and-daemon.test.ts` and
  `src/conductor/test/prd-audit-kickback.test.ts`; the existing tests there that assert a
  negative-path `PLAN_GAP` is recorded and joined as satisfied now assert the halt instead.
  Fence tests live in `src/conductor/test/engine/conductor-finish-publication.test.ts`; follow
  its fixtures (`writeGreenShipValidatorEvidence`, `writePrdAuditFixture`, a
  `finishPublication.advance` spy, `fromStep: 'finish'`). To keep a validator non-green while
  its dispatch succeeds, use the mocked-dispatch mode the fence already supports:
  `verifyArtifacts: false` with `finishPublication.requiresArtifactValidation: true`, so the
  runner result completes the step and the fence still reads the on-disk evidence. This fixture
  shape is inferred from `nonGreenFinishValidators`; if it does not hold, use any fixture in
  which the validator's step completes and its recomputed gate verdict stays unsatisfied.
  Follow `.agents/skills/write-tests/SKILL.md`.

## Prerequisites

- Sequencing only: jstoup111/ai-conductor#3746 and jstoup111/ai-conductor#2204 amend other
  decisions of the same ADR and land first. No code prerequisite.

## Tasks

### Task 1: Every PLAN_GAP halts plan-gap on the serial path
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-verdicts-and-daemon.test.ts` for every Done-when check below, each a serial conductor run whose `prd_audit` dispatch writes a complete typed verdict.
2. Verify the tests fail (RED): today a negative-path `PLAN_GAP` is recorded and the run continues.
3. Change `routeCurrentPrdAuditPlanGaps` to halt on every `PLAN_GAP` and delete the record branch, `criterionStorySection`, and `prdAuditHaltsOnAnyPlanGap` as described in Technical Approach. Update the existing tests that asserted the recorded outcome.
4. Verify the tests pass (GREEN).
5. Commit with message: "fix(prd-audit): every PLAN_GAP halts plan-gap on the audit that reports it"

**Done when:**
- [test] A table-driven conductor test over a `PLAN_GAP` on a negative-path criterion, on a happy-path criterion, and on a criterion whose story section cannot be resolved asserts, for each, that the HALT class written from the `routeCurrentPrdAuditPlanGaps` halt is `plan-gap`, the HALT reason names the criterion, `finish` is never dispatched, and the step runner was invoked for `prd_audit` exactly once by the end of the run.
- [test] A conductor test whose `prd_audit` dispatch returns a `PLAN_GAP` on one happy-path criterion and a `PLAN_GAP` on one negative-path criterion asserts exactly one HALT is written from the `routeCurrentPrdAuditPlanGaps` halt, with class `plan-gap` and a reason naming both criteria.
- [test] A conductor test whose `prd_audit` dispatch returns a `PLAN_GAP` on a negative-path criterion asserts the persisted PRD-audit verdict has no `recordedDispositions` entry with decision `record` for that criterion and the persisted `prd_audit` gate verdict written by `computeAndWriteVerdict` is `satisfied: false`.

**Files likely touched:**
- `src/conductor/src/engine/conductor.ts` — `routeCurrentPrdAuditPlanGaps`
- `src/conductor/src/engine/prd-audit-routing.ts` — delete the two helpers
- `src/conductor/test/engine/conductor-verdicts-and-daemon.test.ts` — route tests

**Dependencies:** none

### Task 2: A PLAN_GAP beside other findings, and the findings that still pass
**Story:** Story 1
**Type:** negative-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-verdicts-and-daemon.test.ts` for every Done-when check below.
2. Verify the first test fails (RED): today a negative-path `PLAN_GAP` beside a `FIXABLE` finding routes to repair. The other two pin behaviour that must survive Task 1.
3. Correct `routeCurrentPrdAuditPlanGaps` if the first check fails after Task 1.
4. Verify the tests pass (GREEN).
5. Commit with message: "test(prd-audit): a PLAN_GAP halts beside other findings; clean and recorded scope findings still pass"

**Done when:**
- [test] A conductor test whose `prd_audit` dispatch returns a `PLAN_GAP` on a negative-path criterion and a `FIXABLE` judgment on another criterion asserts the HALT class written from the `routeCurrentPrdAuditPlanGaps` halt is `plan-gap`, the HALT reason names the `PLAN_GAP` criterion, and the step runner is never invoked for `remediate` or for `build`.
- [test] A conductor test whose `prd_audit` dispatch returns a complete verdict with every criterion `PASS` asserts `routeCurrentPrdAuditPlanGaps` causes no HALT file and the run continues until `finish` is dispatched.
- [test] A conductor test whose `prd_audit` dispatch returns a complete verdict whose only non-PASS judgment is an `OVER_SCOPE` within intent asserts the persisted verdict still holds the recorded disposition for that finding, written by the `OVER_SCOPE` route, and no HALT file is written.

**Files likely touched:**
- `src/conductor/src/engine/conductor.ts` — `routeCurrentPrdAuditPlanGaps`
- `src/conductor/test/engine/conductor-verdicts-and-daemon.test.ts` — mixed-finding and regression tests

**Dependencies:** Task 1

### Task 3: The validation-group join halts on a negative-path PLAN_GAP
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. In `src/conductor/test/prd-audit-kickback.test.ts`, rewrite the existing tests that join a negative-path `PLAN_GAP` as a recorded, satisfied member so they assert every Done-when check below.
2. Verify they fail before Task 1 (RED) and pass after it (GREEN); if the join path still records, route it through the same halt.
3. Commit with message: "test(prd-audit): the validation-group join halts on a negative-path PLAN_GAP"

**Done when:**
- [test] A validation-group conductor test whose `prd_audit` member returns a `PLAN_GAP` on a negative-path criterion asserts the group join's `plan-gap-halt` branch writes a HALT with class `plan-gap` whose reason names the criterion, and `finish` is never dispatched.
- [test] The same validation-group test asserts the persisted PRD-audit verdict has no `recordedDispositions` entry with decision `record` for that criterion and the joined `prd_audit` member verdict is `satisfied: false`.

**Files likely touched:**
- `src/conductor/src/engine/conductor.ts` — group-join PRD-audit routing, only if it still records
- `src/conductor/test/prd-audit-kickback.test.ts` — group-join tests

**Dependencies:** Task 1

### Task 4: Retire prd_audit.halt_on_any_plan_gap
**Story:** Story 1
**Type:** negative-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/config.test.ts` and `src/conductor/test/engine/conductor-verdicts-and-daemon.test.ts` for every Done-when check below.
2. Verify the tests fail (RED).
3. Implement the retired-key handling in `config.ts` and remove the key from the validated list, the boolean check, the defaults, the resolved type, and `types/config.ts`, as described in Technical Approach.
4. Verify the tests pass (GREEN).
5. Commit with message: "refactor(config): retire prd_audit.halt_on_any_plan_gap"

**Done when:**
- [test] A configuration test loading `prd_audit.halt_on_any_plan_gap` set to true, and again set to false, asserts each load returns no error, the warnings include `prd_audit.halt_on_any_plan_gap is retired and ignored`, and the deprecated-key emitter emits exactly one `config_deprecated_key` event whose `key` is `prd_audit.halt_on_any_plan_gap`.
- [test] A configuration test loading `prd_audit.halt_on_any_plan_gap` set to a string asserts the load returns no error and the warnings include the same `prd_audit.halt_on_any_plan_gap is retired and ignored` text.
- [test] A configuration test loading a `prd_audit` block without that key asserts no warning and no `config_deprecated_key` event mentions `halt_on_any_plan_gap`.
- [test] A conductor test configured with `prd_audit.halt_on_any_plan_gap` set to false whose `prd_audit` dispatch returns a `PLAN_GAP` on a negative-path criterion asserts the HALT class written from the `routeCurrentPrdAuditPlanGaps` halt is `plan-gap`.

**Files likely touched:**
- `src/conductor/src/engine/config.ts` — retired-key handling
- `src/conductor/src/types/config.ts` — remove the field
- `src/conductor/test/engine/config.test.ts` — retired-key tests
- `src/conductor/test/engine/conductor-verdicts-and-daemon.test.ts` — ignored-setting test

**Dependencies:** Task 1

### Task 5: A verdict on disk with a recorded PLAN_GAP is audited again
**Story:** Story 1
**Type:** negative-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-finish-publication.test.ts` for every Done-when check below: a persisted PRD-audit verdict whose `PLAN_GAP` judgment carries an engine `record` disposition, `prd_audit` state `done`, and a run started at `finish`.
2. Run them. The first check pins the unchanged gate predicate; the second needs Task 1.
3. Implement nothing beyond Task 1 unless a reader credits the recorded disposition; if one does, remove that credit.
4. Verify the tests pass (GREEN).
5. Commit with message: "test(prd-audit): a recorded PLAN_GAP on disk is re-audited before publication"

**Done when:**
- [test] A conductor test started at the fence over a persisted verdict whose `PLAN_GAP` judgment carries an engine `record` disposition asserts `nonGreenFinishValidators` lists `prd_audit` at the unchanged HEAD, a `kickback` event from `finish` to `prd_audit` is emitted, and the step runner is invoked for `prd_audit` before the publication coordinator's `advance` is ever called.
- [test] The same conductor test, whose re-run `prd_audit` dispatch returns the same `PLAN_GAP`, asserts the HALT class written from the `routeCurrentPrdAuditPlanGaps` halt is `plan-gap` and `advance` is never called.

**Files likely touched:**
- `src/conductor/test/engine/conductor-finish-publication.test.ts` — recorded-verdict test

**Dependencies:** Task 1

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

- Tasks 1 and 3 own the route-to-halt proof on both execution shapes: the serial tail and the
  validation-group join.
- Task 5 owns the route, gate predicate, and fence together for a verdict written before this
  change.
- Tasks 6-9 own the fence-to-ledger boundary through the conductor run, not through the ledger
  helper alone.

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D1 | no-change | none | D1 makes the stories' acceptance criteria the audit contract; which criteria are judged and how they are graded is not changed |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D2 | no-change | none | D2 governs when `prd_audit` runs; the run rule is not changed |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D3 | no-change | none | D3 defines the four grades and their carrier; the reviewer still returns `PLAN_GAP` in the same typed verdict and no grade is added or removed |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D4 | no-change | none | D4 governs `OVER_SCOPE` scope-as-intent judgement; the `OVER_SCOPE` route and its decisions are not edited |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D5 | no-change | none | D5 bounds the `FIXABLE` repair route to BUILD; a `PLAN_GAP` is never a kickback before or after this change, and lap and growth caps are not touched |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D6 | no-change | none | D6 defines the growth ledger record; this feature charges only the per-gate `count` at the finish fence and leaves `growth` unchanged |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D7 | task | task-1, task-4 | the HALT class written from the `routeCurrentPrdAuditPlanGaps` halt is `plan-gap`, the HALT reason names the criterion, `finish` is never dispatched |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D8 | task | task-2 | the persisted verdict still holds the recorded disposition for that finding, written by the `OVER_SCOPE` route, and no HALT file is written |

## Verification

- [ ] Every task has a `Done when:` block of 2-5 falsifiable checks on single lines
- [ ] Dependencies are explicit and acyclic
- [ ] Every story is the first-cited story of at least one task
- [ ] No task edits `prdAuditBlockingFindings` or any `.docs/` artifact
