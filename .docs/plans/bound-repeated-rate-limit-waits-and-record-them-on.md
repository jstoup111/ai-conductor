# Implementation Plan: bound repeated rate-limit waits and record them on every step path (#3545)

**Date:** 2026-12-13
**Design:** none (technical track); decision recorded in `.docs/decisions/adr-2026-07-05-daemon-rate-limit-episode-coordinator.md` (decision 3 amended 2026-12-13)
**Stories:** .docs/stories/bound-repeated-rate-limit-waits-and-record-them-on.md
**Conflict check:** skipped (Tier S)

## Summary

Deliver the three outcomes of #3545 that hotfix #3546 left open: record a `rate_limit` event for
validation-group waits, stop a step after a bounded run of consecutive rate-limit waits, and anchor
the Claude adapter's plain rate-limit signature. Eight tasks.

## Technical Approach

- **Event (`src/conductor/src/engine/group-core.ts`, `src/conductor/src/engine/conductor.ts`).** The serial loop already emits `rate_limit`; the group branch's
  `if (result.rateLimited)` branch emits nothing. The branch reports each wait to its lifecycle
  observer, and both group call sites in the conductor turn that into the existing `rate_limit`
  event on the existing spine. No event type, file, or channel is added.
- **Bound (`src/conductor/src/engine/rate-limit-wait-bound.ts`, `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/group-core.ts`).** One pure counter, used by both paths. A wait is dated when
  the result carries `deadline`, undated otherwise. Three undated or thirty dated consecutive waits
  are allowed; the next rate-limited result of that kind is refused. Any result that is not
  rate-limited zeroes both counts. The counts are separate from `attempt`, so the retry budget is
  untouched. The counter is in memory per step execution; a daemon restart starts it again.
- **Halt.** Serial: a `needs-human` HALT written the way the adjacent auth-park timeout halt is.
  Group: a `no-verdict` outcome, which the existing group join already turns into a `needs-human`
  HALT naming the group, the member and the reason. `needs-human` is an operator-action class, so
  `sweepEpisodeHalts` and the mechanical re-kick sweep leave it for a human.
- **Claude signature (`src/conductor/src/execution/claude-provider.ts`).** On a non-zero exit, when the terminal record reports a turn count
  above zero, only an error-prefixed line (start of the trimmed result text or of a stderr line)
  classifies as a rate limit. With a turn count of zero or none, today's unanchored match stays.
  Zero-exit classification and the session-limit and out-of-credits signatures are unchanged.
- **Accepted assumption (operator, 2026-12-13).** A genuine 429 or overloaded failure is printed on
  a line starting `Error` or `API Error`; inferred from the 401 and 404 samples in the Claude
  provider tests. No captured sample exists in the repository.

## Prerequisites

- None.

## Tasks

### Task 1: The group branch reports each rate-limit wait to its lifecycle observer
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/group-core.test.ts` beside `a rate-limited result calls episode.enter(deadline), awaits episode.clear(), and does NOT burn retry budget` for every Done-when check below.
2. Verify the new tests fail (RED).
3. Implement: In `src/conductor/src/engine/group-core.ts`, add an optional rate-limit wait callback to `GroupBranchLifecycleObserver` and call it from the `if (result.rateLimited)` branch of the branch executor, after the deadline is computed and before the episode wait. The observation carries the member name, the wait in whole seconds (`Math.ceil` of deadline minus now, minimum 1), the deadline, reason `usage-exhausted` only when `result.usageExhausted` is true, and the provider only when `result.actualProvider` is a non-empty string. It never carries `result.output`.
4. Verify the new tests and the file's existing tests pass (GREEN).
5. Commit: "feat(engine): report validation-group rate-limit waits to the lifecycle observer".

**Done when:**
- [test] A validation-group branch whose step result is rate-limited with a deadline, when the branch waits, then its lifecycle observer receives exactly one rate-limit wait observation naming the member, the wait in whole seconds, and that deadline, before the member is dispatched again.
- [test] A validation-group branch whose rate-limited result reports usage exhaustion for provider `codex`, when the branch waits, then the rate-limit wait observation carries reason `usage-exhausted` and provider `codex` and contains none of the provider's output text.
- [test] A validation-group branch whose step result fails without being rate-limited, when the branch retries, then its lifecycle observer receives no rate-limit wait observation.

**Files likely touched:**
- `src/conductor/src/engine/group-core.ts` — observer callback and its call in the rate-limit branch
- `src/conductor/test/engine/group-core.test.ts` — observer tests

**Dependencies:** none

### Task 2: Both validation-group call sites record a `rate_limit` event per wait
**Story:** Story 1
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-groups-and-signals.test.ts` (pattern: `describe('no-verdict branch fails the group (Task 18)')` for a built-in group fixture, and the file's existing configured-group fixtures) for every Done-when check below.
2. Verify the new tests fail (RED).
3. Implement: In `src/conductor/src/engine/conductor.ts`, implement the new observer callback in both `lifecycleObserver` objects passed to the group branch executor: the built-in group site (beside its `onRetry` that emits `step_retry` through `emitTracked`) and the configured group site (beside its `onRetry` that emits through `this.emitExecutionEvent`). Each emits `{ type: 'rate_limit', waitSeconds, deadline }` plus `reason` and `provider` when the observation carries them, the same fields the serial loop's `rate_limit` emission uses. No event type is added.
4. Verify the new tests and the file's existing tests pass (GREEN).
5. Commit: "feat(conductor): record rate_limit events for validation-group waits".

**Done when:**
- [test] A daemon run whose built-in validation group has a member that is rate-limited once and then passes, when the run completes the group, then exactly one `rate_limit` event is emitted for that wait carrying `waitSeconds` and `deadline`, and it is emitted before the member's second dispatch.
- [test] A daemon run whose configured validation group has a member that is rate-limited once and then passes, when the run completes the group, then exactly one `rate_limit` event is emitted for that wait carrying `waitSeconds` and `deadline`.

**Files likely touched:**
- `src/conductor/src/engine/conductor.ts` — observer callback at both group call sites
- `src/conductor/test/engine/conductor-groups-and-signals.test.ts` — event tests

**Dependencies:** Task 1

### Task 3: A pure wait bound counts consecutive dated and undated waits
**Story:** Story 2
**Type:** happy-path

**Steps:**
1. Write failing tests in a new `src/conductor/test/engine/rate-limit-wait-bound.test.ts` for every Done-when check below.
2. Verify the new tests fail (RED).
3. Implement: Create `src/conductor/src/engine/rate-limit-wait-bound.ts`: export the two limits (undated 3, dated 30) and a small pure factory holding two counts. It answers, for a rate-limited result of a given kind (`dated` or `undated`), either that the wait may proceed (and records it) or that it is refused with that kind and the count of waits already taken; a separate call records a result that is not rate-limited and zeroes both counts. No clock, timer, or I/O.
4. Verify the new tests and the file's existing tests pass (GREEN).
5. Commit: "feat(engine): add the consecutive rate-limit wait bound".

**Done when:**
- [test] The rate-limit wait bound with no waits recorded, when three undated waits are recorded, then a fourth undated rate-limited result is refused with kind `undated` and count 3, and when a result that is not rate-limited is recorded in between, the count starts again from zero.
- [test] The rate-limit wait bound with no waits recorded, when thirty dated waits are recorded, then a thirty-first dated rate-limited result is refused with kind `dated` and count 30, while three recorded undated waits do not refuse a dated result.

**Files likely touched:**
- `src/conductor/src/engine/rate-limit-wait-bound.ts` — new pure bound
- `src/conductor/test/engine/rate-limit-wait-bound.test.ts` — unit tests

**Dependencies:** none

### Task 4: The serial loop halts needs-human when the wait bound is exhausted
**Story:** Story 2
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-groups-and-signals.test.ts` inside `describe('rate-limit handling')` (pattern: `waits and retries without burning retry budget on rate limit`; read `.pipeline/HALT` and `.pipeline/HALT.class` as `src/conductor/test/engine/conductor-halt.test.ts` does) for every Done-when check below.
2. Verify the new tests fail (RED).
3. Implement: In `src/conductor/src/engine/conductor.ts`, create one wait bound per step before the serial attempt loop. In the `if (result.rateLimited)` branch, ask the bound first, with kind `dated` when `result.deadline` is defined and `undated` otherwise. When refused: emit no `rate_limit` event and do not wait; halt the way the adjacent auth-park timeout halt does (`closeOpenExecutions`, `writeHaltMarker(reason, 'needs-human')`, `persistPendingStateChanges`, `surfaceRemediationPr`, `emitLoopHalt`, remove the signal handlers, return). The reason reads: `Step "<step>" halted: classified as rate-limited after <count> consecutive waits <with|without> a reset time and never produced a result.` When allowed, the existing wait and `attempt--` run unchanged. On every result that is not rate-limited, record it on the bound.
4. Verify the new tests and the file's existing tests pass (GREEN).
5. Commit: "fix(conductor): bound consecutive rate-limit waits in the serial loop".

**Done when:**
- [test] A daemon run in the serial loop whose step runner returns a rate-limited result with no deadline on every dispatch, when the run ends, then the step was dispatched exactly four times, exactly three `rate_limit` events were emitted, `.pipeline/HALT` names the step and contains `rate-limited` and `3 consecutive waits`, and `.pipeline/HALT.class` is `needs-human`.
- [test] A daemon run in the serial loop whose step runner returns a rate-limited result carrying a deadline on every dispatch, when the run ends, then the step was dispatched exactly thirty-one times, `.pipeline/HALT` names the step and contains `30 consecutive waits`, and `.pipeline/HALT.class` is `needs-human`.
- [test] A daemon run in the serial loop with `maxRetries: 3` whose step runner returns three undated rate-limited results and then fails ordinarily on every later dispatch, when the run ends, then the step was dispatched six times in total, so the three waits consumed none of the three allowed attempts.
- [test] A daemon run in the serial loop whose step runner returns two undated rate-limited results, then one ordinary failure, then two more undated rate-limited results, then success, when the run ends, then no `.pipeline/HALT` is written and the step completes.

**Files likely touched:**
- `src/conductor/src/engine/conductor.ts` — bound in the serial rate-limit branch
- `src/conductor/test/engine/conductor-groups-and-signals.test.ts` — serial bound tests

**Dependencies:** Task 3

### Task 5: The group branch settles no-verdict when the wait bound is exhausted
**Story:** Story 2
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/group-core.test.ts` beside the rate-limit tests named in Task 1 for every Done-when check below.
2. Verify the new tests fail (RED).
3. Implement: In `src/conductor/src/engine/group-core.ts`, create one wait bound per branch execution. In the `if (result.rateLimited)` branch, ask the bound first (kind by `result.deadline`). When refused, do not notify the observer of a wait, do not enter the episode, and return `makeNoVerdictOutcome` with reason `rate-limit waits exhausted: classified as rate-limited after <count> consecutive waits <with|without> a reset time`, passing the accumulated observed intervals as the abort return beside it does. When allowed, the existing wait and `attempt -= 1` run unchanged. Record every result that is not rate-limited on the bound.
4. Verify the new tests and the file's existing tests pass (GREEN).
5. Commit: "fix(engine): bound consecutive rate-limit waits in the validation-group branch".

**Done when:**
- [test] A validation-group branch whose step runner returns a rate-limited result with no deadline on every dispatch, when the branch settles, then the runner was invoked exactly four times and the outcome is `no-verdict` with a reason containing `rate-limit waits exhausted` and `3 consecutive waits`.
- [test] A validation-group branch whose step runner returns three undated rate-limited results and then passes, when the branch settles, then the outcome is a `pass` verdict and the runner was invoked exactly four times.
- [test] A validation-group branch whose step runner returns a rate-limited result carrying a deadline on every dispatch, when the branch settles, then the runner was invoked exactly thirty-one times and the outcome is `no-verdict` with a reason containing `30 consecutive waits`.

**Files likely touched:**
- `src/conductor/src/engine/group-core.ts` — bound in the branch rate-limit branch
- `src/conductor/test/engine/group-core.test.ts` — branch bound tests

**Dependencies:** Task 1, Task 3

### Task 6: A group member's exhausted wait bound halts the run needs-human
**Story:** Story 2
**Type:** happy-path

**Steps:**
1. Write a failing test in `src/conductor/test/engine/conductor-groups-and-signals.test.ts` inside `describe('no-verdict branch fails the group (Task 18)')` for every Done-when check below.
2. Verify the new tests fail (RED).
3. Implement: No production change is expected: the group join in `src/conductor/src/engine/conductor.ts` already writes a `needs-human` HALT for a `no-verdict` outcome and includes the outcome's reason. Fix any defect the test exposes in that path.
4. Verify the new tests and the file's existing tests pass (GREEN).
5. Commit: "test(conductor): pin the needs-human halt for an exhausted group rate-limit bound".

**Done when:**
- [test] A daemon run whose validation-group member is rate-limited with no deadline on every dispatch, when the run ends, then `.pipeline/HALT` names the group, names the member, and contains `rate-limit waits exhausted`, and `.pipeline/HALT.class` is `needs-human`.
- [test] In that run the member's step runner was dispatched exactly four times and no `kickback` event was emitted.

**Files likely touched:**
- `src/conductor/test/engine/conductor-groups-and-signals.test.ts` — group halt test

**Dependencies:** Task 5

### Task 7: The Claude plain rate-limit signature matches only an error-prefixed line once the session did work
**Story:** Story 3
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/execution/claude-provider.test.ts` beside `flags rateLimited (not modelUnavailable) for a 429 overloaded response` for every Done-when check below.
2. Verify the new tests fail (RED).
3. Implement: In `src/conductor/src/execution/claude-provider.ts`, add an anchored signature that matches a line starting with `Error` or `API Error` and containing `429`, `529`, `rate limit`, or `overloaded` on that same line (case-insensitive), and apply it through `isCliNotice` (start of the trimmed terminal result text, or start of any stderr line). In the classification block, replace `exitCode !== 0 && RATE_LIMIT_RE.test(output)` so that on a non-zero exit the anchored signature decides when `parsed.numTurns` is above zero. Session-limit, out-of-credits, model-unavailable and auth precedence stay as they are.
4. Verify the new tests and the file's existing tests pass (GREEN).
5. Commit: "fix(claude-provider): anchor the plain rate-limit signature to error-prefixed lines".

**Done when:**
- [test] A Claude dispatch that exits non-zero with a turn count of 5 and a terminal result whose first line is ordinary prose and whose later text quotes `Error 429: rate limit exceeded` and `overloaded`, when the adapter classifies it, then `rateLimited` is not true.
- [test] A Claude dispatch that exits non-zero with a turn count of 5 and a terminal result starting `API Error: 429` followed by a JSON error body, when the adapter classifies it, then `rateLimited` is true.
- [test] A Claude dispatch that exits non-zero with a turn count of 5 and a stderr line starting `API Error: 529` and containing `Overloaded`, when the adapter classifies it, then `rateLimited` is true.
- [test] A Claude dispatch that exits non-zero with a turn count of 5 and a stderr line `Error: rate limit exceeded, please retry later` after an unrelated first stderr line, when the adapter classifies it, then `rateLimited` is true.
- [test] A Claude dispatch that exits non-zero with a turn count of 5 and a stderr line starting `Error: ENOENT` that contains none of `429`, `529`, `rate limit`, or `overloaded`, when the adapter classifies it, then `rateLimited` is not true.

**Files likely touched:**
- `src/conductor/src/execution/claude-provider.ts` — anchored signature and classification
- `src/conductor/test/execution/claude-provider.test.ts` — anchoring tests

**Dependencies:** none

### Task 8: The loose match survives for a failed Claude dispatch that did no work
**Story:** Story 3
**Type:** negative-path

**Steps:**
1. Write tests in `src/conductor/test/execution/claude-provider.test.ts` beside the Task 7 tests for every Done-when check below; prove each can fail by temporarily removing the no-work fallback (first two checks) or the non-zero-exit condition (third check), then restore.
2. Verify the new tests fail (RED).
3. Implement: In `src/conductor/src/execution/claude-provider.ts`, keep the existing unanchored `RATE_LIMIT_RE` test over the whole output for a non-zero exit when `parsed.numTurns` is zero or undefined. Fix any defect the tests expose; the existing rate-limit tests in the file stay green unchanged.
4. Verify the new tests and the file's existing tests pass (GREEN).
5. Commit: "test(claude-provider): pin the no-work loose match and unchanged zero-exit classification".

**Done when:**
- [test] A Claude dispatch that exits non-zero with a turn count of 0 and stdout `rate limit exceeded` with no error prefix, when the adapter classifies it, then `rateLimited` is true.
- [test] A Claude dispatch that exits non-zero with no parsed turn count and stderr `request failed with status 429`, when the adapter classifies it, then `rateLimited` is true.
- [test] A Claude dispatch that exits zero with a turn count of 5 and a terminal result starting `API Error: 429`, when the adapter classifies it, then `rateLimited` is not true.
- [test] A Claude dispatch that exits zero with a terminal result starting `You've hit your session limit · resets 3:20pm (America/New_York)`, when the adapter classifies it, then `rateLimited` is true, as it is today.

**Files likely touched:**
- `src/conductor/src/execution/claude-provider.ts` — no-work fallback
- `src/conductor/test/execution/claude-provider.test.ts` — fallback tests

**Dependencies:** Task 7

## Task Dependency Graph

```
Task 1 → Task 2
Task 3 → Task 4
Task 1, Task 3 → Task 5 → Task 6
Task 7 → Task 8
```

## Integration Points

- After Task 2: a validation-group rate-limit wait appears as a `rate_limit` event through `Conductor.run()`.
- After Task 4 and Task 6: a step that is rate-limited without end halts `needs-human` on either path.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given a validation-group branch whose step result is rate-limited with a deadline, when the branch waits, then its lifecycle observer receives exactly one rate-limit wait observation naming the member, the wait in whole seconds, and that deadline, before the member is dispatched again. | 1 | "A validation-group branch whose step result is rate-limited with a deadline, when the branch waits, then its lifecycle observer receives exactly one rate-limit wait observation naming the member, the wait in whole seconds, and that deadline, before the member is dispatched again." | diff-local |
| Story 1 happy: Given a daemon run whose built-in validation group has a member that is rate-limited once and then passes, when the run completes the group, then exactly one `rate_limit` event is emitted for that wait carrying `waitSeconds` and `deadline`, and it is emitted before the member's second dispatch. | 2 | "A daemon run whose built-in validation group has a member that is rate-limited once and then passes, when the run completes the group, then exactly one `rate_limit` event is emitted for that wait carrying `waitSeconds` and `deadline`, and it is emitted before the member's second dispatch." | diff-local |
| Story 1 happy: Given a daemon run whose configured validation group has a member that is rate-limited once and then passes, when the run completes the group, then exactly one `rate_limit` event is emitted for that wait carrying `waitSeconds` and `deadline`. | 2 | "A daemon run whose configured validation group has a member that is rate-limited once and then passes, when the run completes the group, then exactly one `rate_limit` event is emitted for that wait carrying `waitSeconds` and `deadline`." | diff-local |
| Story 1 negative: Given a validation-group branch whose rate-limited result reports usage exhaustion for provider `codex`, when the branch waits, then the rate-limit wait observation carries reason `usage-exhausted` and provider `codex` and contains none of the provider's output text. | 1 | "A validation-group branch whose rate-limited result reports usage exhaustion for provider `codex`, when the branch waits, then the rate-limit wait observation carries reason `usage-exhausted` and provider `codex` and contains none of the provider's output text." | diff-local |
| Story 1 negative: Given a validation-group branch whose step result fails without being rate-limited, when the branch retries, then its lifecycle observer receives no rate-limit wait observation. | 1 | "A validation-group branch whose step result fails without being rate-limited, when the branch retries, then its lifecycle observer receives no rate-limit wait observation." | diff-local |
| Story 2 happy: Given the rate-limit wait bound with no waits recorded, when three undated waits are recorded, then a fourth undated rate-limited result is refused with kind `undated` and count 3, and when a result that is not rate-limited is recorded in between, the count starts again from zero. | 3 | "The rate-limit wait bound with no waits recorded, when three undated waits are recorded, then a fourth undated rate-limited result is refused with kind `undated` and count 3, and when a result that is not rate-limited is recorded in between, the count starts again from zero." | diff-local |
| Story 2 happy: Given the rate-limit wait bound with no waits recorded, when thirty dated waits are recorded, then a thirty-first dated rate-limited result is refused with kind `dated` and count 30, while three recorded undated waits do not refuse a dated result. | 3 | "The rate-limit wait bound with no waits recorded, when thirty dated waits are recorded, then a thirty-first dated rate-limited result is refused with kind `dated` and count 30, while three recorded undated waits do not refuse a dated result." | diff-local |
| Story 2 happy: Given a daemon run in the serial loop whose step runner returns a rate-limited result with no deadline on every dispatch, when the run ends, then the step was dispatched exactly four times, exactly three `rate_limit` events were emitted, `.pipeline/HALT` names the step and contains `rate-limited` and `3 consecutive waits`, and `.pipeline/HALT.class` is `needs-human`. | 4 | "A daemon run in the serial loop whose step runner returns a rate-limited result with no deadline on every dispatch, when the run ends, then the step was dispatched exactly four times, exactly three `rate_limit` events were emitted, `.pipeline/HALT` names the step and contains `rate-limited` and `3 consecutive waits`, and `.pipeline/HALT.class` is `needs-human`." | diff-local |
| Story 2 happy: Given a validation-group branch whose step runner returns a rate-limited result with no deadline on every dispatch, when the branch settles, then the runner was invoked exactly four times and the outcome is `no-verdict` with a reason containing `rate-limit waits exhausted` and `3 consecutive waits`. | 5 | "A validation-group branch whose step runner returns a rate-limited result with no deadline on every dispatch, when the branch settles, then the runner was invoked exactly four times and the outcome is `no-verdict` with a reason containing `rate-limit waits exhausted` and `3 consecutive waits`." | diff-local |
| Story 2 happy: Given a daemon run whose validation-group member is rate-limited with no deadline on every dispatch, when the run ends, then `.pipeline/HALT` names the group, names the member, and contains `rate-limit waits exhausted`, and `.pipeline/HALT.class` is `needs-human`. | 6 | "A daemon run whose validation-group member is rate-limited with no deadline on every dispatch, when the run ends, then `.pipeline/HALT` names the group, names the member, and contains `rate-limit waits exhausted`, and `.pipeline/HALT.class` is `needs-human`." | diff-local |
| Story 2 negative: Given a daemon run in the serial loop whose step runner returns a rate-limited result carrying a deadline on every dispatch, when the run ends, then the step was dispatched exactly thirty-one times, `.pipeline/HALT` names the step and contains `30 consecutive waits`, and `.pipeline/HALT.class` is `needs-human`. | 4 | "A daemon run in the serial loop whose step runner returns a rate-limited result carrying a deadline on every dispatch, when the run ends, then the step was dispatched exactly thirty-one times, `.pipeline/HALT` names the step and contains `30 consecutive waits`, and `.pipeline/HALT.class` is `needs-human`." | diff-local |
| Story 2 negative: Given a daemon run in the serial loop with `maxRetries: 3` whose step runner returns three undated rate-limited results and then fails ordinarily on every later dispatch, when the run ends, then the step was dispatched six times in total, so the three waits consumed none of the three allowed attempts. | 4 | "A daemon run in the serial loop with `maxRetries: 3` whose step runner returns three undated rate-limited results and then fails ordinarily on every later dispatch, when the run ends, then the step was dispatched six times in total, so the three waits consumed none of the three allowed attempts." | diff-local |
| Story 2 negative: Given a daemon run in the serial loop whose step runner returns two undated rate-limited results, then one ordinary failure, then two more undated rate-limited results, then success, when the run ends, then no `.pipeline/HALT` is written and the step completes. | 4 | "A daemon run in the serial loop whose step runner returns two undated rate-limited results, then one ordinary failure, then two more undated rate-limited results, then success, when the run ends, then no `.pipeline/HALT` is written and the step completes." | diff-local |
| Story 2 negative: Given a validation-group branch whose step runner returns three undated rate-limited results and then passes, when the branch settles, then the outcome is a `pass` verdict and the runner was invoked exactly four times. | 5 | "A validation-group branch whose step runner returns three undated rate-limited results and then passes, when the branch settles, then the outcome is a `pass` verdict and the runner was invoked exactly four times." | diff-local |
| Story 2 negative: Given a validation-group branch whose step runner returns a rate-limited result carrying a deadline on every dispatch, when the branch settles, then the runner was invoked exactly thirty-one times and the outcome is `no-verdict` with a reason containing `30 consecutive waits`. | 5 | "A validation-group branch whose step runner returns a rate-limited result carrying a deadline on every dispatch, when the branch settles, then the runner was invoked exactly thirty-one times and the outcome is `no-verdict` with a reason containing `30 consecutive waits`." | diff-local |
| Story 3 happy: Given a Claude dispatch that exits non-zero with a turn count of 5 and a terminal result whose first line is ordinary prose and whose later text quotes `Error 429: rate limit exceeded` and `overloaded`, when the adapter classifies it, then `rateLimited` is not true. | 7 | "A Claude dispatch that exits non-zero with a turn count of 5 and a terminal result whose first line is ordinary prose and whose later text quotes `Error 429: rate limit exceeded` and `overloaded`, when the adapter classifies it, then `rateLimited` is not true." | diff-local |
| Story 3 happy: Given a Claude dispatch that exits non-zero with a turn count of 5 and a terminal result starting `API Error: 429` followed by a JSON error body, when the adapter classifies it, then `rateLimited` is true. | 7 | "A Claude dispatch that exits non-zero with a turn count of 5 and a terminal result starting `API Error: 429` followed by a JSON error body, when the adapter classifies it, then `rateLimited` is true." | diff-local |
| Story 3 happy: Given a Claude dispatch that exits non-zero with a turn count of 5 and a stderr line starting `API Error: 529` and containing `Overloaded`, when the adapter classifies it, then `rateLimited` is true. | 7 | "A Claude dispatch that exits non-zero with a turn count of 5 and a stderr line starting `API Error: 529` and containing `Overloaded`, when the adapter classifies it, then `rateLimited` is true." | diff-local |
| Story 3 happy: Given a Claude dispatch that exits non-zero with a turn count of 5 and a stderr line `Error: rate limit exceeded, please retry later` after an unrelated first stderr line, when the adapter classifies it, then `rateLimited` is true. | 7 | "A Claude dispatch that exits non-zero with a turn count of 5 and a stderr line `Error: rate limit exceeded, please retry later` after an unrelated first stderr line, when the adapter classifies it, then `rateLimited` is true." | diff-local |
| Story 3 negative: Given a Claude dispatch that exits non-zero with a turn count of 0 and stdout `rate limit exceeded` with no error prefix, when the adapter classifies it, then `rateLimited` is true. | 8 | "A Claude dispatch that exits non-zero with a turn count of 0 and stdout `rate limit exceeded` with no error prefix, when the adapter classifies it, then `rateLimited` is true." | diff-local |
| Story 3 negative: Given a Claude dispatch that exits non-zero with no parsed turn count and stderr `request failed with status 429`, when the adapter classifies it, then `rateLimited` is true. | 8 | "A Claude dispatch that exits non-zero with no parsed turn count and stderr `request failed with status 429`, when the adapter classifies it, then `rateLimited` is true." | diff-local |
| Story 3 negative: Given a Claude dispatch that exits non-zero with a turn count of 5 and a stderr line starting `Error: ENOENT` that contains none of `429`, `529`, `rate limit`, or `overloaded`, when the adapter classifies it, then `rateLimited` is not true. | 7 | "A Claude dispatch that exits non-zero with a turn count of 5 and a stderr line starting `Error: ENOENT` that contains none of `429`, `529`, `rate limit`, or `overloaded`, when the adapter classifies it, then `rateLimited` is not true." | diff-local |
| Story 3 negative: Given a Claude dispatch that exits zero with a turn count of 5 and a terminal result starting `API Error: 429`, when the adapter classifies it, then `rateLimited` is not true. | 8 | "A Claude dispatch that exits zero with a turn count of 5 and a terminal result starting `API Error: 429`, when the adapter classifies it, then `rateLimited` is not true." | diff-local |
| Story 3 negative: Given a Claude dispatch that exits zero with a terminal result starting `You've hit your session limit · resets 3:20pm (America/New_York)`, when the adapter classifies it, then `rateLimited` is true, as it is today. | 8 | "A Claude dispatch that exits zero with a terminal result starting `You've hit your session limit · resets 3:20pm (America/New_York)`, when the adapter classifies it, then `rateLimited` is true, as it is today." | diff-local |

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D1 | existing | none | `create` in `src/conductor/src/engine/rate-limit-episode.ts` provides `enter`, `active` and `clear` with the bounded escalating re-probe. This feature does not change the module. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D2 | existing | none | The daemon dispatch loop consults `deps.rateLimitEpisode?.active?.()` before dispatching new features (`src/conductor/src/engine/daemon.ts`). Unchanged. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D3 | task | task-3, task-4, task-5 | A daemon run in the serial loop whose step runner returns a rate-limited result with no deadline on every dispatch, when the run ends, then the step was dispatched exactly four times, exactly three `rate_limit` events were emitted, `.pipeline/HALT` names the step and contains `rate-limited` and `3 consecutive waits`, and `.pipeline/HALT.class` is `needs-human`. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D4 | existing | none | `invokeSkill` in `src/conductor/src/engine/project-prelude.ts` propagates `result.rateLimited`. Unchanged. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D5 | task | task-7, task-8 | A Claude dispatch that exits non-zero with a turn count of 5 and a terminal result whose first line is ordinary prose and whose later text quotes `Error 429: rate limit exceeded` and `overloaded`, when the adapter classifies it, then `rateLimited` is not true. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D6 | existing | none | `parseRateLimitWaitSeconds` in `src/conductor/src/execution/claude-provider.ts` returns a `deadline` when the reset time parses, and the serial loop caps it with `MAX_RATE_LIMIT_DEADLINE_MS`. This feature only reads whether `deadline` is present. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D7 | existing | none | `clear()` in `src/conductor/src/engine/rate-limit-episode.ts` applies jitter up to `MAX_JITTER_MS` on resume. Unchanged. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D8 | existing | none | `createEpisodeHaltTracker` (`src/conductor/src/engine/episode-halt-tracker.ts`) and `sweepEpisodeHalts` (`src/conductor/src/daemon-cli.ts`) recover episode-caused HALTs and skip operator-action classes, which is why the new halt is `needs-human`. Unchanged. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D9 | existing | none | `clear()` in `src/conductor/src/engine/rate-limit-episode.ts` re-checks the deadline at wake time. Unchanged. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D10 | existing | none | The escalation counter and grace-period reset live inside `src/conductor/src/engine/rate-limit-episode.ts`. Unchanged; the new wait bound is a separate per-step counter. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D11 | existing | none | Autonomous restarts are gated on the episode state in `src/conductor/src/engine/daemon.ts` (`episodeActive`). Unchanged. |
| adr-2026-07-05-daemon-rate-limit-episode-coordinator#D12 | existing | none | The process-level SIGTERM handler lives in `src/conductor/src/daemon-cli.ts`. Unchanged. |

## Verification
- [x] All happy path criteria covered by at least one task
- [x] All negative path criteria covered by at least one task
- [x] No task exceeds 5 minutes of work
- [x] Every task has a `Done when:` block of falsifiable checks
- [x] Dependencies are explicit and acyclic

### Task rem-as-built-rem-as-built-rate-limit-observation-clock: In src/conductor/src/engine/rate-limit-observation.ts make the `now: number` parameter of observeRateLimitWait required (remove the Date.now() default), and in src/conductor/src/engine/group-core.ts pass Date.now() explicitly at the observeRateLimitWait call in the rate-limited branch. Do not add a src/conductor/test/structural/boundary-allowlist.txt entry; keep observation fields and wait behavior unchanged. Verify with the existing boundary-ratchet structural test and the rate-limit tests in src/conductor/test/engine/group-core.test.ts.
**Gate:** as-built
**Rationale:** Verified in source: rate-limit-observation.ts:24 defaults `now = Date.now()`, and test/structural/boundary-allowlist.txt has no `engine/rate-limit-observation.ts -> clock` entry. The approved ADR decision 4 is authoritative and unambiguous (shrink-only ratchet), so this is implementation drift, not an architecture decision. Plan Task 1 admits the repair: it owns computing the group-branch wait observation in group-core.ts; the extra module is a Scope-trailer matter, not a planning omission. The only two callers are group-core.ts:886, which omits `now`, and conductor.ts:13713, which already passes it; both files are already allowlisted for the clock. Observation fields, the suppression cap, and Task 1 and Task 4 behavior and tests must be preserved. Sibling check: the other new module, rate-limit-wait-bound.ts, has no Date.now() or new Date() call, so no sibling repair is needed.
**Governing clause:** adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4
**Done when:**
- adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4 is satisfied by this task.
- The repair for task rem-as-built-rem-as-built-rate-limit-observation-clock is committed and its targeted tests pass.
