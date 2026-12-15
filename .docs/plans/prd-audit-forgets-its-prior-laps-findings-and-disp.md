# Implementation Plan: PRD audit forgets its prior laps' findings and dispositions

**Date:** 2026-12-13
**Stories:** .docs/stories/prd-audit-forgets-its-prior-laps-findings-and-disp.md
**Conflict check:** Clean as of 2026-12-13, one blocking contradiction resolved in DECIDE (.docs/conflicts/2026-12-13-prd-audit-forgets-its-prior-laps-findings-and-disp.md)

## Summary

PRD audit gains a durable lap history. Every audit attempt is recorded as a lap with its
findings, each finding's disposition, and the repairs admitted for it. The next lap's reviewer
receives the prior laps inside its existing `history` input. Each change to the record is
announced on the event spine. Nothing the gate decides changes. 14 tasks, single PR.

## Technical Approach

- **One new module.** `src/conductor/src/engine/prd-audit-history.ts` owns
  `.pipeline/prd-audit-history.json` (`PRD_AUDIT_HISTORY_PATH`). It exports
  `readPrdAuditHistory`, `recordPrdAuditLap`, `recordPrdAuditRepair` and `clearPrdAuditHistory`.
  The envelope is `{ version: 1, laps }`. Every object is parsed with exact keys. A read returns
  `absent`, `unreadable` (with a reason of `corrupt` or `unsupported-version`), or `present`.
  A write replaces the file atomically (temporary sibling, then rename), and never happens when
  the existing file is unreadable.
- **Lap shape.** `{ attemptId, ordinal, codeStamp, complete, passCount, findings, repairs }`.
  A finding is `{ id, kind, key, grade, intentRelation?, ownerTaskId?, evidence, rationale,
  disposition }`, where `kind` is `criterion` or `no-owner`, `key` is the criterion id or the NC
  ordinal, and `disposition` is `{ decision: 'none' }` or `{ decision, authority, rationale }`
  with `decision` one of `record`, `accept`, `refuse`. A repair is `{ receiptId, criteria,
  taskIds }`. Finding ids are `prd-audit:<attempt>:<n>`, numbered from 1 in judgment order,
  criterion findings first.
- **Recording a lap** is done inside `persistPrdAuditVerdict` after the authority file is written,
  so all four existing call sites (two in `step-runners.ts`, two in `conductor.ts`) are covered
  without touching them. `recordPrdAuditLap` takes the persisted verdict: the first write for an
  attempt id appends a lap; a later write replaces that lap's findings and dispositions and keeps
  its ordinal and repairs. Dispositions mirror the verdict's `recordedDispositions`, matched on
  the finding's key and grade. A failure throws `PrdAuditVerdictPersistenceError` with the new
  stage `history`.
- **Recording a repair** is done in the conductor immediately after each of the two
  `recordPendingRepair` calls, inside the same guarded region, only when the pending repair
  carries `prdAuditCriteria`. `recordPrdAuditRepair` attaches the repair to the lap of the
  current verdict's attempt (read with `readPrdAuditVerdict`); when that lap is missing it first
  records the lap from that verdict.
- **Events.** `recordPrdAuditLap` and `recordPrdAuditRepair` accept an optional `events` emitter
  and emit `prd_audit_lap_recorded` after a write that changed the record. `persistPrdAuditVerdict`
  gains an optional `events` dependency that it passes through. The variant gets its
  `EVENT_SINKS` entry, its daemon line shape and a daemon CLI render case.
- **Reviewer input.** `buildPrdAuditProjection` gains an optional dispatching attempt id and adds
  `history.laps` plus `history.lapHistory: { path, digest }`. Repair task statuses come from
  `.pipeline/task-status.json` rows (`id`, `status`), `unknown` when the row is missing; this is
  the lookup the remediation projection already uses for prior as-built cases. The projection
  version stays 6. The existing `history` limit measures the whole `history` value, so it counts
  the laps with no new limit.
- **Lifetime.** The file is not added to the step's run-scoped artifact set or to the rewind
  clearing list. `clearPrdAuditHistory` is called beside `clearKickbackLedger` at a fresh feature
  session.
- **Sequencing.** Store first (Tasks 1-2), then the two recording seams (3, 6), lifetime (4, 5),
  the event (7, 8), the reviewer input (9-12), and last the input-only proofs and policy (13, 14).
- **Test pattern.** Store and projection tests use a temporary worktree with real files, as
  `prd-audit-verdict-store.test.ts` and `prd-audit-projection.test.ts` do. Conductor tests follow
  the existing PRD-audit kickback tests in `src/conductor/test/prd-audit-kickback.test.ts`.

## Prerequisites

- None. The typed PRD verdict and the pending-repair record are on main.

## Tasks

### Task 1: Lap-history store records a lap per attempt
**Story:** Story 1
**Type:** infrastructure
**Dependencies:** none

**Steps:**
1. Write failing tests in a new `prd-audit-history.test.ts` for every Done-when check below.
2. Verify RED.
3. Implement `prd-audit-history.ts`: the exact-keys parser, `readPrdAuditHistory`, the atomic writer, and `recordPrdAuditLap` building a lap from a persisted verdict.
4. Verify GREEN and commit.

**Done when:**
- [test] `recordPrdAuditLap` given a first attempt's persisted verdict with one FIXABLE criterion, one PLAN_GAP criterion, three PASS criteria and one no-owner OVER_SCOPE observation writes a history whose single lap has ordinal 1, that attempt id, the verdict's code stamp, complete true, passCount 3, and exactly three findings in the order FIXABLE criterion, PLAN_GAP criterion, no-owner observation, with ids `prd-audit:<attempt>:1`, `:2`, `:3`, each finding's kind, its criterion id or NC ordinal as key, its grade, and the reviewer's evidence and rationale.
- [test] `recordPrdAuditLap` given a second verdict with a different attempt id leaves lap 1 deep-equal to its prior value in every field and appends lap 2 with ordinal 2.
- [test] `recordPrdAuditLap` given a verdict with complete false and diagnostics records a lap with complete false and the findings that judgment carried.
- [test] `recordPrdAuditLap` given the same attempt id again with a different judgment replaces that lap's findings with the new judgment's findings, keeps its ordinal, and leaves exactly one lap for that attempt id.
- [test] `readPrdAuditHistory` returns `absent` for a missing file, `unreadable` with reason `corrupt` for invalid JSON or an unknown key, and `unreadable` with reason `unsupported-version` for a version other than 1.

**Files:** src/conductor/src/engine/prd-audit-history.ts; src/conductor/test/engine/prd-audit-history.test.ts

### Task 2: Dispositions and repairs on a lap
**Story:** Story 2
**Type:** infrastructure
**Dependencies:** Task 1

**Steps:**
1. Write failing tests in `prd-audit-history.test.ts` for every Done-when check below.
2. Verify RED.
3. Mirror `recordedDispositions` onto findings in `recordPrdAuditLap`, and implement `recordPrdAuditRepair`.
4. Verify GREEN and commit.

**Done when:**
- [test] `recordPrdAuditLap` given a verdict whose recorded dispositions are record by `engine` for a PLAN_GAP criterion and refuse by a named operator for an OVER_SCOPE no-owner finding writes the first finding's disposition as record with authority `engine` and its rationale, and the second finding's as refuse with that operator as authority and its rationale.
- [test] `recordPrdAuditLap` given a verdict with no recorded dispositions writes decision `none` on every finding and an empty repairs list on the lap.
- [test] `recordPrdAuditLap` given a finding recorded as refuse and then the same attempt's verdict with an accept disposition for the same key and grade writes that finding's disposition as accept with the new authority, and the finding holds exactly one disposition.
- [test] `recordPrdAuditRepair` given a receipt id already on the lap leaves the lap with exactly one repair for that receipt id and reports no change.
- [test] `recordPrdAuditRepair` given a pending repair with no `prdAuditCriteria` leaves the history file byte-identical and reports no change.

**Files:** same

### Task 3: Record the lap as part of the verdict write
**Story:** Story 1
**Type:** negative-path
**Dependencies:** Task 2

**Steps:**
1. Write failing tests in `prd-audit-verdict-store.test.ts` and `step-runners-prd-audit.test.ts` for every Done-when check below.
2. Verify RED.
3. Call `recordPrdAuditLap` from `persistPrdAuditVerdict` after the authority write; throw `PrdAuditVerdictPersistenceError` with stage `history` on failure; make the `prd_audit` step runner's failure output name `.pipeline/prd-audit-history.json` for that stage.
4. Verify GREEN and commit.

**Done when:**
- [test] `persistPrdAuditVerdict` called through the `prd_audit` step runner, for a valid judgment and for a judgment persisted with diagnostics, passes the persisted verdict unchanged to `recordPrdAuditLap`, so `.pipeline/prd-audit-history.json` holds exactly the lap `recordPrdAuditLap` builds for that attempt, including its findings and mirrored dispositions.
- [test] The `prd_audit` step runner, given an existing history file that is corrupt, returns success false with output naming `.pipeline/prd-audit-history.json`, and the file's bytes are identical to before the run.
- [test] The `prd_audit` step runner, given an existing history file with an unsupported version, returns success false with output naming `.pipeline/prd-audit-history.json`, and the file's bytes are identical to before the run.
- [test] The `prd_audit` step runner, given a history write that throws, returns success false with output that reports a PRD-audit persistence failure and names `.pipeline/prd-audit-history.json`.

**Files:** src/conductor/src/engine/prd-audit-verdict-store.ts; src/conductor/src/engine/step-runners.ts; src/conductor/test/engine/prd-audit-verdict-store.test.ts; src/conductor/test/engine/step-runners-prd-audit.test.ts

### Task 4: The history outlives a re-run, a rewind and a restart
**Story:** Story 1
**Type:** happy-path
**Dependencies:** Task 3

**Steps:**
1. Write failing tests in `rewind-prd-audit-pair.test.ts` for every Done-when check below, creating the lap through `persistPrdAuditVerdict`.
2. Verify RED (no lap exists before Task 3's wiring is exercised by these tests).
3. Keep `.pipeline/prd-audit-history.json` out of the step's run-scoped artifact set and out of the rewind clearing list; add no production change beyond what the tests require.
4. Verify GREEN and commit.

**Done when:**
- [test] After a lap is recorded through `persistPrdAuditVerdict`, the stale sweep that clears the `prd_audit` step's run-scoped artifacts removes the verdict and leaves the recorded lap deep-equal to its prior value.
- [test] After a lap is recorded through `persistPrdAuditVerdict`, a rewind to `prd_audit` clears the PRD verdict and leaves the recorded lap deep-equal to its prior value.
- [test] A lap recorded by one call is returned deep-equal by `readPrdAuditHistory` from a fresh module state reading only the file on disk, which is what a restarted engine process does.

**Files:** src/conductor/test/engine/rewind-prd-audit-pair.test.ts

### Task 5: Remove the history at a fresh feature session
**Story:** Story 1
**Type:** negative-path
**Dependencies:** Task 1

**Steps:**
1. Write failing tests for every Done-when check below.
2. Verify RED.
3. Implement `clearPrdAuditHistory` and call it in the conductor's fresh-feature-session reset beside `clearKickbackLedger`.
4. Verify GREEN and commit.

**Done when:**
- [test] A conductor run that begins a genuinely fresh feature session in a worktree holding a prior session's `.pipeline/prd-audit-history.json` leaves no such file before the first `prd_audit` dispatch of the new session.
- [test] A conductor run that resumes an existing feature session in a worktree holding `.pipeline/prd-audit-history.json` leaves the file byte-identical.

**Files:** src/conductor/src/engine/prd-audit-history.ts; src/conductor/src/engine/conductor.ts; src/conductor/test/engine/prd-audit-history-lifecycle.test.ts

### Task 6: Record admitted repairs from the conductor
**Story:** Story 2
**Type:** happy-path
**Dependencies:** Task 3

**Steps:**
1. Write failing tests in `prd-audit-kickback.test.ts` for every Done-when check below, driving the conductor's remediation path.
2. Verify RED.
3. After each of the two `recordPendingRepair` calls in the conductor, inside the same guarded region, call `recordPrdAuditRepair` when the pending repair carries `prdAuditCriteria`. In `recordPrdAuditRepair`, read the current verdict with `readPrdAuditVerdict` and record its lap first when the history has no lap for that attempt.
4. Verify GREEN and commit.

**Done when:**
- [test] A conductor remediation round that appends tasks for a FIXABLE finding on criterion X leaves, on the lap of the current verdict's attempt, exactly one repair carrying the pending repair's receipt id, criterion X, and exactly the appended task ids.
- [test] A conductor remediation round that binds existing tasks for a FIXABLE finding on criterion X leaves, on the lap of the current verdict's attempt, exactly one repair carrying that pending repair's receipt id, criterion X, and the bound task ids.
- [test] A conductor remediation round whose pending repair names only as-built findings leaves `.pipeline/prd-audit-history.json` byte-identical.
- [test] A conductor remediation round run with a current verdict but no lap for its attempt leaves a history whose lap for that attempt holds the verdict's findings and the repair.
- [test] A conductor remediation round whose history write throws does not complete successfully, and its failure text names `.pipeline/prd-audit-history.json`.

**Files:** src/conductor/src/engine/prd-audit-history.ts; src/conductor/src/engine/conductor.ts; src/conductor/test/prd-audit-kickback.test.ts

### Task 7: The prd_audit_lap_recorded event variant
**Story:** Story 5
**Type:** infrastructure
**Dependencies:** none

**Steps:**
1. Write failing tests in `event-sinks.test.ts` and the daemon CLI render test for every Done-when check below.
2. Verify RED.
3. Add the `prd_audit_lap_recorded` member to the `ConductorEvent` union with `step: 'prd_audit'`, `attemptId`, `lap`, `cause` (`verdict`, `disposition` or `repair`), `findings`, `byGrade` and `byDisposition`; add its `EVENT_SINKS` entry with render and persist on, its daemon line shape, and a daemon CLI render case.
4. Verify GREEN and commit.

**Done when:**
- [test] The `EVENT_SINKS` table carries a `prd_audit_lap_recorded` entry with `persist` true and `render` true, and the exhaustive event-sink test passes with the new union member.
- [test] The daemon CLI renderer given a `prd_audit_lap_recorded` event with lap 2 and cause `repair` logs one line containing the lap ordinal `2` and the cause `repair`.

**Files:** src/conductor/src/types/events.ts; src/conductor/src/engine/event-sinks.ts; src/conductor/src/engine/daemon-line-shape.ts; src/conductor/src/daemon-cli.ts; src/conductor/test/engine/event-sinks.test.ts; src/conductor/test/daemon-cli-lap-recorded.test.ts

### Task 8: Emit the event on every changed write
**Story:** Story 5
**Type:** happy-path
**Dependencies:** Task 6, Task 7

**Steps:**
1. Write failing tests in `prd-audit-history.test.ts`, `step-runners-prd-audit.test.ts` and `prd-audit-kickback.test.ts` for every Done-when check below.
2. Verify RED.
3. Give `recordPrdAuditLap` and `recordPrdAuditRepair` an optional `events` emitter and emit after a write that changed the record; add an `events` dependency to `persistPrdAuditVerdict`; pass the step runner's and the conductor's emitter at every call site.
4. Verify GREEN and commit.

**Done when:**
- [test] A first verdict persisted through the `prd_audit` step runner with a real event persister appends exactly one `prd_audit_lap_recorded` line to `.pipeline/events.jsonl` carrying that attempt id, lap 1, cause `verdict`, and `byGrade` and `byDisposition` counts equal to the counts of the recorded lap's findings.
- [test] Persisting a recorded disposition for a finding of a recorded lap through the conductor with a real event persister appends exactly one `prd_audit_lap_recorded` line to `.pipeline/events.jsonl` with cause `disposition` whose `byDisposition` counts equal the updated lap's.
- [test] A conductor remediation round that records a repair, run with a real event persister, appends exactly one `prd_audit_lap_recorded` line to `.pipeline/events.jsonl` with cause `repair` and that lap's ordinal.
- [test] Persisting the same verdict again with unchanged findings and dispositions, and recording a pending repair whose receipt id is already on the lap, each emit no `prd_audit_lap_recorded` event.
- [test] A history write that throws during a verdict persist, and one that throws during a repair record, each emit no `prd_audit_lap_recorded` event of any cause.

**Files:** src/conductor/src/engine/prd-audit-history.ts; src/conductor/src/engine/prd-audit-verdict-store.ts; src/conductor/src/engine/step-runners.ts; src/conductor/src/engine/conductor.ts; src/conductor/test/engine/prd-audit-history.test.ts; src/conductor/test/engine/step-runners-prd-audit.test.ts; src/conductor/test/prd-audit-kickback.test.ts

### Task 9: Prior laps in the reviewer's history input
**Story:** Story 3
**Type:** happy-path
**Dependencies:** Task 2

**Steps:**
1. Write failing tests in `prd-audit-projection.test.ts` for every Done-when check below.
2. Verify RED.
3. In `buildPrdAuditProjection`, read the lap history and add `history.laps` and `history.lapHistory`; resolve each repair task's status from `.pipeline/task-status.json`.
4. Verify GREEN and commit.

**Done when:**
- [test] `buildPrdAuditProjection` over a history holding lap 1 (a FIXABLE finding on criterion X, a repair naming X with tasks T1 and T2, a no-owner finding refused by a named operator) and a task-status file holding T1 `completed` and T2 `pending` returns `history.laps` with lap 1's ordinal, attempt id, code stamp, completeness and passCount, each finding's id, kind, key, grade, rationale and disposition with its authority, and the repair's receipt id, criteria, and T1 with status `completed` and T2 with status `pending`.
- [test] The same projection's `history.lapHistory` carries the path `.pipeline/prd-audit-history.json` and the SHA-256 digest of that file's bytes, and the serialized projection contains no finding's evidence text.
- [test] `buildPrdAuditProjection` over a lap history plus recorded widening decisions returns `history` carrying `decisions`, `cases` and `laps` together, and the projection's `version` is 6.

**Files:** src/conductor/src/engine/prd-audit-projection.ts; src/conductor/test/engine/prd-audit-projection.test.ts

### Task 10: Absent history, own-attempt exclusion and gate isolation in the input
**Story:** Story 3
**Story:** Story 4
**Type:** negative-path
**Dependencies:** Task 9

**Steps:**
1. Write failing tests in `prd-audit-projection.test.ts` for every Done-when check below.
2. Verify RED.
3. Add the optional dispatching attempt id to `buildPrdAuditProjection` and exclude that attempt's lap; keep `history` absent only when there is neither a lap nor widening history; build `laps` from the lap-history file alone.
4. Verify GREEN and commit.

**Done when:**
- [test] `buildPrdAuditProjection` with no history file and no widening history returns a successful projection whose `history` is `{ kind: 'absent' }`.
- [test] `buildPrdAuditProjection` with no history file and recorded widening decisions returns a successful projection whose `history.laps` is an empty list.
- [test] `buildPrdAuditProjection` given a dispatching attempt id that already has a lap in the history returns `history.laps` without that lap.
- [test] `buildPrdAuditProjection` over a repair whose task id the task-status file does not hold returns a successful projection with that task's status `unknown`.
- [test] `buildPrdAuditProjection` in a worktree holding pending as-built findings in the kickback ledger and `as_built` and `build_review` cases in the remediation case store returns `history.laps` containing only the laps of `.pipeline/prd-audit-history.json` and none of those findings or cases.

**Files:** same

### Task 11: Unreadable or oversized history stops the audit input
**Story:** Story 3
**Type:** negative-path
**Dependencies:** Task 9

**Steps:**
1. Write failing tests in `prd-audit-projection.test.ts` and `step-runners-prd-audit.test.ts` for every Done-when check below.
2. Verify RED.
3. Return the existing `history` fault from `buildPrdAuditProjection` when `readPrdAuditHistory` is `unreadable`, with a detail naming the file; rely on the existing `history` limit check for size.
4. Verify GREEN and commit.

**Done when:**
- [test] `buildPrdAuditProjection` over a corrupt history file, and over one with an unsupported version, each return a fault with dimension `history` and a detail naming `.pipeline/prd-audit-history.json`, and the file's bytes are identical afterwards.
- [test] The `prd_audit` step runner over a corrupt history file, and over one with an unsupported version, invokes no provider and returns the input projection fault naming `history` and `.pipeline/prd-audit-history.json`.
- [test] `buildPrdAuditProjection` over prior laps whose serialized size exceeds a supplied `historyBytes` limit returns a fault with dimension `history`, the actual size and the limit, and the history file still holds every lap with every field unchanged.
- [test] The `prd_audit` step runner over that oversized history invokes no provider.

**Files:** src/conductor/src/engine/prd-audit-projection.ts; src/conductor/test/engine/prd-audit-projection.test.ts; src/conductor/test/engine/step-runners-prd-audit.test.ts

### Task 12: Dispatch the same lap evidence to every provider
**Story:** Story 3
**Type:** happy-path
**Dependencies:** Task 3, Task 10

**Steps:**
1. Write failing tests in `step-runners-prd-audit.test.ts` for every Done-when check below.
2. Verify RED.
3. Pass the dispatch's attempt id from the `prd_audit` step runner into `buildPrdAuditProjection`.
4. Verify GREEN and commit.

**Done when:**
- [test] The `prd_audit` step runner dispatched over the same recorded lap history through a Claude provider and through a Codex provider sends prompts whose `PRD-AUDIT EVIDENCE` text is byte-identical and contains the prior lap's finding id.
- [test] The `prd_audit` step runner dispatched with an attempt id that already has a lap sends evidence whose `history.laps` omits that attempt's lap.
- [test] The `prd_audit` step runner invokes the provider exactly once when there is no history file and no widening history, when there is no history file and widening decisions exist, and when a recorded repair's task has status `unknown`.

**Files:** src/conductor/src/engine/step-runners.ts; src/conductor/test/engine/step-runners-prd-audit.test.ts

### Task 13: Prove history changes no gate decision
**Story:** Story 4
**Type:** verification
**Verify-only:** yes
**Dependencies:** Task 6

**Steps:**
1. Add tests in `prd-audit-kickback.test.ts`, `prd-audit-contract.test.ts` and `step-runners-prd-audit.test.ts` for every Done-when check below. They assert behavior the routing and the validator already have, with a populated history file present.
2. Confirm they pass without a production change; if one fails, stop and report it rather than changing routing.

**Done when:**
- [test] The conductor's PRD-audit routing, given one validated FIXABLE judgment, run once in a worktree with a populated `.pipeline/prd-audit-history.json` and once with none, produces the same gate outcome, the same halt class, the same appended task ids and the same lap and growth charges in both runs.
- [test] The conductor's PRD-audit routing, given a history whose prior lap shows an accept disposition on criterion X, an operator decision store with no decision for X, and a current judgment grading X OVER_SCOPE with intent relation `outside-visible`, halts with the over-scope halt class and the same halt text as the run with no history file.
- [test] The PRD-audit judgment validator, given a criterion judgment carrying an extra field `priorLap`, returns not ok with a diagnostic that names that judgment entry and states it has unsupported fields, and the `prd_audit` step runner given that judgment returns success false with output beginning `structured-result-rejected:`.

**Files:** src/conductor/test/prd-audit-kickback.test.ts; src/conductor/test/engine/prd-audit-contract.test.ts; src/conductor/test/engine/step-runners-prd-audit.test.ts

### Task 14: Reviewer policy for prior laps
**Story:** Story 4
**Type:** happy-path
**Dependencies:** none

**Steps:**
1. Write failing skill-contract tests in `prd-audit-coverage.test.ts` for every Done-when check below.
2. Verify RED.
3. Add a prior-laps rule to `skills/prd-audit/SKILL.md`, in the section the engine delivers to the managed reviewer.
4. Verify GREEN and commit.

**Done when:**
- [test] The skill-contract test asserts `skills/prd-audit/SKILL.md` directs the reviewer to grade every criterion on the current evidence and to use prior laps as context for that judgment.
- [test] The skill-contract test asserts `skills/prd-audit/SKILL.md` directs the reviewer never to treat a prior grade, disposition or repair as approval, and never to repeat a prior grade without judging the current evidence.

**Files:** skills/prd-audit/SKILL.md; src/conductor/test/prd-audit-coverage.test.ts

## Task Dependency Graph

```text
1 -> 2 -> 3 -> 4
1 -> 5
3 -> 6 -> 13
6, 7 -> 8
2 -> 9 -> 10 -> 12
9 -> 11
3 -> 12
14 (independent)
```

## Integration Points

- After Task 3: a real `prd_audit` step run leaves a lap on disk.
- After Task 6: a real remediation round leaves the repair on that lap.
- After Task 8: both show on the event spine.
- After Task 12: the next audit dispatch carries the prior laps to either provider.

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-12-13-prd-audit-lap-history#D1 | task | task-4, task-5 | a rewind to `prd_audit` clears the PRD verdict and leaves the recorded lap deep-equal to its prior value |
| adr-2026-12-13-prd-audit-lap-history#D2 | task | task-1 | leaves lap 1 deep-equal to its prior value in every field and appends lap 2 with ordinal 2 |
| adr-2026-12-13-prd-audit-lap-history#D3 | task | task-2 | writes decision `none` on every finding and an empty repairs list on the lap |
| adr-2026-12-13-prd-audit-lap-history#D4 | task | task-6 | exactly one repair carrying the pending repair's receipt id, criterion X, and exactly the appended task ids |
| adr-2026-12-13-prd-audit-lap-history#D5 | task | task-3, task-6 | returns success false with output that reports a PRD-audit persistence failure and names `.pipeline/prd-audit-history.json` |
| adr-2026-12-13-prd-audit-lap-history#D6 | task | task-9, task-10, task-11, task-12 | the serialized projection contains no finding's evidence text |
| adr-2026-12-13-prd-audit-lap-history#D7 | task | task-13, task-14 | produces the same gate outcome, the same halt class, the same appended task ids and the same lap and growth charges in both runs |
| adr-2026-12-13-prd-audit-lap-history#D8 | task | task-7, task-8 | each emit no `prd_audit_lap_recorded` event of any cause |

## Verification

- [ ] All happy path criteria covered by at least one task
- [ ] All negative path criteria covered by at least one task
- [ ] No task exceeds 5 minutes of work
- [ ] Every task has a `Done when:` block of falsifiable checks
- [ ] Dependencies are explicit and acyclic

### Task rem-prd-audit-refusal-90547d00-2ee2-4bb7-a3d5-69786b93dc3a: Remove reopened task ids from the extended ledger receipt: in src/conductor/src/engine/conductor.ts (~6731-6738) keep admittedPendingRepair.taskIds appended-only while still merging prdAuditCriteria, leaving the lap-history repair's appended-plus-bound ids unchanged; in src/conductor/test/prd-audit-kickback.test.ts correct the 'extends the one appended receipt' ledger expectation to taskIds exactly ['rem-prd-audit-append-s21'], and add a settlement-level test where a 4-task plan with one appended and one reopened PRD task under default config yields growth cap 1 from pendingRepairSettlementBudgets and settlePendingRepair returns settled, not growth-exhausted
**Gate:** prd-audit
**Rationale:** Verified in source: src/conductor/src/engine/conductor.ts:6731-6738 extends admittedPendingRepair.taskIds with boundTaskIds, and recordPendingRepair persists the union. While growth is pending, reconcileFlatGrowth (kickback-ledger.ts:1177-1180) subtracts those ids from the authored-task count, so a 4-task plan with one append and one reopen derives a cap of 0 instead of 1. Removal-only rework: stop adding reopened ids to the ledger receipt and keep the merged prdAuditCriteria. The lap-history repair still lists appended and bound ids, as ADR decision 4 and Task 6 require, because it does not feed growth accounting. The existing-task-only receipt (growth 0) keeps its bound ids. Preserve Task 6 coverage: in test/prd-audit-kickback.test.ts 'extends the one appended receipt after successful sibling existing-task admission', correct only the ledger taskIds expectation and keep its criteria and history assertions.
**Criterion:** NC-1
**Governing clause:** Refused NC-1 (decision 90547d00-2ee2-4bb7-a3d5-69786b93dc3a r2)
**Done when:**
- [test] NC-1 is satisfied by this task.
- Refused NC-1 (decision 90547d00-2ee2-4bb7-a3d5-69786b93dc3a r2) is satisfied by this task.
- The repair for task rem-prd-audit-refusal-90547d00-2ee2-4bb7-a3d5-69786b93dc3a is committed and its targeted tests pass.
