# Implementation plan for bounded auth recovery (#3689)

**Date:** 2026-12-13
**Stories:** .docs/stories/validation-group-auth-recovery-redispatches-foreve.md
**Delivery:** One implementation PR.

## Technical approach

Both recovery call sites in the conductor already receive a disposition from the shared auth-recovery coordinator: recovered, trial-required or halt. The coordinator stays as it is. Each call site counts consecutive recovery redispatches that fail authentication again, keyed by provider and auth source. Before redispatching on a recovered result it checks the count. At three it halts instead. Any dispatch result other than an authentication failure clears the count for that source.

One helper beside the recovery disposition types builds the halt text from the provider display name, the auth source and, for a group, the member name. It takes no provider output. Both call sites use it with the existing halt marker, state persistence and loop-halt path, so no new event or configuration is needed.

The serial halt leaves the step in progress, which is what makes the next run enter at that step. The group halt must first record siblings that satisfied the join and mark the stopped member failed, as the join's existing no-verdict halt does. The existing auth-park tests in src/conductor/test/engine/conductor-auth-park.test.ts drive Conductor.run() with a fake step runner and an injected readiness function. New tests follow that pattern. A second-run test loads the state the first run saved and removes the HALT marker before running again.

## Tasks

### Task 1: Bound rejected recoveries in the serial step loop
**Story:** Story 1
**Type:** negative-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-auth-park.test.ts` for every Done-when check below, using the existing serial cached-login fixtures with a readiness function that always reports ready, and confirm RED.
2. Add the halt-text helper in `src/conductor/src/engine/step-runner-types.ts`. In the serial authentication-failure branch of `src/conductor/src/engine/conductor.ts`, count a failure that follows a recovered result, clear the count on any other dispatch result, and halt through the existing needs-human path when a recovered result arrives with three already counted. Leave the timeout and trial branches unchanged.
3. Verify GREEN with the affected selectors and commit.

**Done when:**
- [test] Through Conductor.run() with a serial step whose readiness check reports ready on every recovery and whose every invocation fails authentication, the step is dispatched exactly four times (the first dispatch and three recovery redispatches), a needs-human HALT marker is then written, and no fifth dispatch occurs.
- [test] That HALT marker text names the provider display name and the auth source of the failed dispatch, states that three recovery redispatches were rejected, and tells the operator to sign in again and re-queue the feature.
- [test] When the recovery redispatch fails authentication once, and separately twice, and the next redispatch succeeds or fails for a non-authentication reason, no HALT marker is written and the result follows ordinary completion or ordinary retry handling; a later sequence of authentication failures in the same run again permits three recovery redispatches before the halt.
- [test] The serial bound HALT text contains none of the fixture's provider output, and at the halt the step's attempt number, selected model and selected provider equal their values before the first authentication failure.
- [test] A serial recovery timeout halt and a serial failed-probe trial halt keep their existing texts, and neither contains the three-rejected-recoveries wording.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/step-runner-types.ts
- src/conductor/test/engine/conductor-auth-park.test.ts

**Dependencies:** none

### Task 2: Bound rejected recoveries in the validation-group join
**Story:** Story 2
**Type:** negative-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-auth-park.test.ts` for every Done-when check below, using the existing grouped-member fixtures, and confirm RED.
2. In the group join's auth-recovery loop in `src/conductor/src/engine/conductor.ts`, keep a count per provider and auth source. Count each redispatched member outcome that is again an authentication failure, clear the source's count when its redispatched members return anything else, and halt with the Task 1 helper, passing the member name, when a recovered result arrives with three already counted for that source.
3. Verify GREEN with the affected selectors and commit.

**Done when:**
- [test] Through Conductor.run() with a validation group in which one member's readiness check reports ready on every recovery and every invocation fails authentication, that member is dispatched exactly four times, a needs-human HALT marker is then written, and no fifth dispatch of that member occurs.
- [test] That group HALT marker text names the group member, the provider display name and the auth source, states that three recovery redispatches were rejected, and tells the operator to sign in again and re-queue the feature.
- [test] When a group member's recovery redispatch fails authentication once, and separately twice, and its next redispatch returns a verdict or a non-authentication failure, no HALT marker for rejected recoveries is written and the group reaches its ordinary join.
- [test] With two group members failing authentication against different provider and auth source pairs, after two rejected recoveries for each pair no HALT marker for rejected recoveries has been written.
- [test] A sibling that produced a verdict in the round is dispatched exactly once across all recovery redispatches of the other member.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/test/engine/conductor-auth-park.test.ts

**Dependencies:** Task 1

### Task 3: Retain passed siblings at the group halt and resume only the stopped member
**Story:** Story 3
**Type:** happy-path

**Steps:**
1. Write failing tests in `src/conductor/test/engine/conductor-groups-and-signals.test.ts` for every Done-when check below. Run the conductor to the group bound halt, remove the HALT marker, and run a second conductor on the saved state. Confirm RED.
2. At the group bound halt in `src/conductor/src/engine/conductor.ts`, apply the join's satisfaction rule to the round's outcomes and commit satisfied siblings as done and the stopped member as failed through the existing group state commit, before the halt returns. Follow the join's existing no-verdict halt.
3. Verify GREEN with the affected selectors and commit.

**Done when:**
- [test] At the group bound halt the saved state records each sibling that satisfied the join's satisfaction rule as done under both its member key and its group key, and records the stopped member as failed.
- [test] A second Conductor.run() on that saved state, with the HALT marker removed and a working credential, dispatches only the stopped member, dispatches no earlier completed step and no passed sibling, and the group reaches its join with the retained sibling results.
- [test] A sibling whose pass did not satisfy the join because its gate verdict was unsatisfied is not recorded done at the halt and is dispatched again together with the stopped member on the second run.
- [test] A second Conductor.run() on the group's saved state with the HALT marker removed and the credential still rejected dispatches the stopped member four times and writes the same needs-human HALT text again.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/test/engine/conductor-groups-and-signals.test.ts

**Dependencies:** Task 2

### Task 4: Prove a serial halt resumes at the stopped step
**Story:** Story 3
**Type:** happy-path

**Steps:**
1. Write tests in `src/conductor/test/engine/conductor-auth-park.test.ts` for every Done-when check below. Run the conductor to the serial bound halt with earlier steps completed, remove the HALT marker, and run a second conductor on the saved state.
2. If either check fails, correct the serial halt in `src/conductor/src/engine/conductor.ts` so the stopped step stays in progress and completed steps keep their status. Verify GREEN and commit.

**Done when:**
- [test] A second Conductor.run() on the state saved by the serial bound halt, with the HALT marker removed and a working credential, makes the stopped step its first dispatch and dispatches no earlier completed step.
- [test] A second Conductor.run() on the serial saved state with the HALT marker removed and the credential still rejected dispatches the stopped step four times and writes the same needs-human HALT text again.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/test/engine/conductor-auth-park.test.ts

**Dependencies:** Task 1

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-07-29-codex-readiness-probe-failure-disposition#D1 | no-change | none | The readiness result types and the probe are not edited. |
| adr-2026-07-29-codex-readiness-probe-failure-disposition#D2 | no-change | none | Ordinary dispatch on a failed probe is not edited. |
| adr-2026-07-29-codex-readiness-probe-failure-disposition#D3 | task | task-1 | A serial recovery timeout halt and a serial failed-probe trial halt keep their existing texts, and neither contains the three-rejected-recoveries wording. |
| adr-2026-07-29-codex-readiness-probe-failure-disposition#D4 | no-change | none | The doctor timeout configuration is not edited. |
| adr-2026-07-29-codex-readiness-probe-failure-disposition#D5 | no-change | none | The halt uses the existing halt marker and loop-halt path and adds no event, datastore or configuration key. |
| adr-2026-07-29-codex-readiness-probe-failure-disposition#D6 | task | task-1, task-2 | Through Conductor.run() with a serial step whose readiness check reports ready on every recovery and whose every invocation fails authentication, the step is dispatched exactly four times (the first dispatch and three recovery redispatches), a needs-human HALT marker is then written, and no fifth dispatch occurs. |

### Task rem-prd-audit-R1: In src/conductor/src/engine/conductor.ts serial step loop, reset the rejected-recovery count and clear recoveredRedispatchSource when a result is rate-limited (before the rate-limit `continue`), and add a RED-first test in src/conductor/test/engine/conductor-auth-park.test.ts: two rejected recoveries, then a rate-limited result, then authentication failures, must allow three more recovery redispatches before the halt
**Gate:** prd-audit
**Rationale:** Implementation drift within approved Task 1: the serial rate-limit branch (conductor.ts ~13747-13809) does `attempt--; continue;` before the rejected-recovery reset at ~13816, so a rate-limited (non-authentication) result keeps the count and recoveredRedispatchSource set. S1.3 and ADR D6 require any non-authentication result to reset the count. The architecture is still authoritative, so this is conforming BUILD work that Task 1 admits.
**Criterion:** S1.3
**Parent task:** 1
**Done when:**
- [test] S1.3 is satisfied by this task.
- The repair for task rem-prd-audit-R1 is committed and its targeted tests pass.

### Task rem-as-built-R2: Verify in src/conductor/src/engine/conductor.ts that every non-authentication serial result path (success, ordinary failure, rate-limit retry) resets rejected-recovery accounting, per adr-2026-07-29-codex-readiness-probe-failure-disposition D6, with conductor-auth-park.test.ts coverage for the rate-limit path
**Gate:** as-built
**Rationale:** Same defect as S1.3, seen from ADR D6: the serial rate-limit path skips the count reset. D6 is unambiguous that every non-authentication result resets the count, so no architecture decision is needed. Task 1 admits the fix, and repair R1 covers both references.
**Governing clause:** adr-2026-07-29-codex-readiness-probe-failure-disposition decision 6
**Done when:**
- adr-2026-07-29-codex-readiness-probe-failure-disposition decision 6 is satisfied by this task.
- The repair for task rem-as-built-R2 is committed and its targeted tests pass.

### Task rem-as-built-R3: In src/conductor/src/engine/conductor.ts, reset the grouped rejected-recovery count for a member's provider and auth source in the group attempt observer whenever an observed attempt result is not an authentication failure, so intermediate retries inside src/conductor/src/engine/group-core.ts reset accounting. Add a RED-first test in src/conductor/test/engine/conductor-auth-park.test.ts: two rejected recoveries, then an intermediate non-authentication retry inside the group, then authentication failures, must not halt before three further rejected recoveries
**Gate:** as-built
**Rationale:** The grouped join resets its count only on final branch outcomes (conductor.ts ~10930). Non-authentication results that group-core.ts retries internally (thrown attempts, verification failures, rate limits, ordinary failures at ~771/832/856/922) pass through the attempt observer (~10647) without resetting accounting. A later authentication failure can therefore trip the bound at ~10873 too early. Plan Task 2 step 2 already requires clearing the source's count when redispatched members return anything else, and ADR D6 is unambiguous. This is conforming BUILD work that Task 2 admits; the owner task cited in the input is Task 1, the shared bound/helper task.
**Governing clause:** adr-2026-07-29-codex-readiness-probe-failure-disposition decision 6
**Done when:**
- adr-2026-07-29-codex-readiness-probe-failure-disposition decision 6 is satisfied by this task.
- The repair for task rem-as-built-R3 is committed and its targeted tests pass.
