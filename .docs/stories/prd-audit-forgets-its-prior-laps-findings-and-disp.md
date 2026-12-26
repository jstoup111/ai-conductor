**Status:** Accepted

# Stories: PRD audit forgets its prior laps' findings and dispositions

Technical track (no PRD). Each story names the decisions of
`adr-2026-12-13-prd-audit-lap-history` it delivers. "Lap history" means the engine-owned record
`.pipeline/prd-audit-history.json`. Story 4's policy criteria are written at the policy layer:
the engine delivers the reviewer policy text verbatim, and tests cannot run a live reviewer.

## Story 1: Every audit lap's findings are recorded durably

**Requirement:** adr-2026-12-13-prd-audit-lap-history decisions 1, 2 and 5

As the engine, I want each PRD-audit attempt recorded as a lap so that what a lap found survives the next lap, a re-run and a restart.

### Acceptance Criteria

#### Happy Path
- Given a first audit attempt whose validated judgment grades one criterion FIXABLE, one criterion PLAN_GAP and three criteria PASS and carries one no-owner OVER_SCOPE observation, when its verdict is persisted, then the lap history holds one lap with ordinal 1, that attempt id, the reviewed code stamp, complete true and a PASS count of 3, and exactly three findings in the order FIXABLE criterion, PLAN_GAP criterion, no-owner observation, each with an id of the form `prd-audit:«attempt»:«n»` numbered from 1, its kind, its criterion id or NC ordinal, its grade, and the reviewer's evidence and rationale.
- Given a lap history holding lap 1, when a second audit attempt with a different attempt id persists its verdict, then the lap history holds lap 1 with every field unchanged followed by lap 2 with ordinal 2.
- Given a recorded lap, when the engine process restarts, the `prd_audit` step's run-scoped artifacts are cleared for a re-run, or a rewind clears the PRD verdict, then the lap history still holds that lap with every field unchanged.

#### Negative Paths
- Given an attempt whose judgment fails validation but is persisted with its diagnostics, when its verdict is persisted, then its lap is recorded with complete false and the findings that judgment carried.
- Given a recorded lap for an attempt, when the same attempt persists its verdict again with a different judgment, then that lap's findings are replaced by the new judgment's findings, its ordinal is unchanged, and the history holds no second lap for that attempt.
- Given an existing lap history file that is corrupt or of an unsupported version, when a verdict is persisted, then the `prd_audit` step does not succeed, its output names the history file, and the file's bytes are unchanged.
- Given a lap history write that fails, when a verdict is persisted, then the `prd_audit` step does not succeed and its output reports a PRD-audit persistence failure naming the history file.
- Given a lap history left by an earlier feature session, when a genuinely fresh feature session begins in the same worktree, then the lap history file no longer exists before the first audit of the new session.

### Done When
- [ ] A history-store test persists the six-judgment fixture and asserts the full lap record, including the three finding ids, kinds, keys, grades and prose
- [ ] A test persists two attempts and asserts two laps with ordinals 1 and 2 and lap 1 unchanged
- [ ] Tests over the step's run-scoped artifact clearing and over a rewind assert the history file is left in place
- [ ] Step-runner tests assert the failing output names the history file for an unreadable existing file and for a failed write, with the unreadable file's bytes unchanged
- [ ] A fresh-feature-session test asserts the history file is removed

## Story 2: Each finding's disposition and repair are recorded on its lap

**Requirement:** adr-2026-12-13-prd-audit-lap-history decisions 3, 4 and 5

As the engine, I want the decision recorded for a finding and the repair admitted for it kept on the lap so that a later lap can see how each finding was handled.

### Acceptance Criteria

#### Happy Path
- Given a recorded lap with a PLAN_GAP criterion finding and an OVER_SCOPE no-owner finding, when the engine persists a recorded disposition of record by the engine for the first and refuse by a named operator for the second, then in the lap history the first finding's disposition is record with authority engine and its rationale, and the second finding's disposition is refuse with that operator as authority and its rationale.
- Given a recorded lap for the current verdict's attempt with a FIXABLE finding on criterion X, when a pending repair naming criterion X with appended task ids is recorded, then that lap holds one repair carrying the pending repair's receipt id, criterion X, and exactly those task ids.
- Given a recorded lap for the current verdict's attempt with a FIXABLE finding on criterion X, when an existing-task pending repair naming criterion X is recorded, then that lap holds one repair carrying that receipt id, criterion X, and the bound task ids.

#### Negative Paths
- Given a verdict whose findings have no recorded disposition, when its lap is recorded, then every finding's disposition is none and the lap holds no repair.
- Given a finding whose disposition is refuse, when a later accept decision for the same criterion and grade is persisted, then the finding's disposition is accept with the new authority and the lap holds one disposition for that finding.
- Given a lap that already holds a repair for a receipt id, when a pending repair with that receipt id is recorded again, then the lap still holds exactly one repair for that receipt id.
- Given a pending repair that names no PRD-audit criteria, when it is recorded, then the lap history is unchanged.
- Given a current verdict whose attempt has verified expected absence of its lap in the history, when a pending repair naming PRD-audit criteria is recorded, then the history first gains that attempt's lap with the verdict's findings and that lap holds the repair.
- Given a pending repair naming PRD-audit criteria and a lap history write that fails, when the repair is recorded, then the remediation round does not complete successfully, its failure names the history file, and no `prd_audit_lap_recorded` event with cause repair is emitted.

### Done When
- [ ] A history-store test asserts the record and refuse dispositions with their authority and rationale on the matching findings
- [ ] Conductor remediation tests for the appending path and the existing-task path assert the repair's receipt id, criterion and task ids on the current attempt's lap
- [ ] A test records the same receipt twice and asserts one repair
- [ ] A test with a verdict but no lap asserts the lap is recorded from the verdict and holds the repair
- [ ] A conductor test with a failing history write asserts the round's failure names the history file

## Story 3: The next lap's reviewer receives the prior laps

**Requirement:** adr-2026-12-13-prd-audit-lap-history decision 6

As the PRD-audit reviewer, I want the prior laps' findings, dispositions and repairs in my input so that I can judge the current evidence knowing what was found and tried before.

### Acceptance Criteria

#### Happy Path
- Given a lap history holding lap 1 with a FIXABLE finding on criterion X, a repair naming X with tasks T1 and T2, a task-status record holding T1 as completed and T2 as pending, and a no-owner finding refused by a named operator, when the next attempt's input is prepared, then `history.laps` lists lap 1 with its ordinal, attempt id, code stamp, completeness and PASS count, each finding's id, kind, criterion id or NC ordinal, grade, rationale and disposition with its authority, and the repair's receipt id, criteria and T1 with status completed and T2 with status pending.
- Given a recorded lap history, when the input is prepared, then `history` names the history file's worktree-relative path and its SHA-256 digest, and no finding's evidence text appears in the input.
- Given a recorded lap history and recorded widening decisions, when the input is prepared, then `history` carries the decisions, the cases and the laps together and the input's projection version is unchanged at 6.
- Given the same recorded lap history, when the `prd_audit` step dispatches through a Claude provider and through a Codex provider, then the engine-owned evidence text in both prompts is identical.

#### Negative Paths
- Given verified expected absence of the lap history file and no widening history, when the input is prepared, then `history` is absent and the audit dispatches.
- Given verified expected absence of the lap history file and existing widening decisions, when the input is prepared, then `history.laps` is empty and the audit dispatches.
- Given a lap history that already holds a lap for the dispatching attempt's own id, when the input is prepared, then that lap is not in `history.laps`.
- Given a repair whose task id the task-status record does not hold, when the input is prepared, then that task's status is unknown and the audit dispatches.
- Given a lap history file that is corrupt or of an unsupported version, when the input is prepared, then no audit dispatches, the input fault names the `history` dimension and the history file, and the file's bytes are unchanged.
- Given prior laps whose serialized size takes `history` over its byte limit, when the input is prepared, then no audit dispatches, the input fault names the `history` dimension with the actual size and the limit, and no lap is dropped or shortened to fit.

### Done When
- [ ] A projection test over the one-lap fixture asserts every listed lap, finding and repair field and both task statuses
- [ ] A projection test asserts the path, the digest, the absence of evidence text, and projection version 6
- [ ] Projection tests assert the absent, empty-laps, own-attempt and unknown-status results
- [ ] Projection tests assert the `history` fault for a corrupt file, an unsupported version and the size limit
- [ ] A step-runner test asserts the evidence text is the same for a Claude and a Codex dispatch

## Story 4: Only validated links constrain duplicate work and history grants no approval

**Requirement:** adr-2026-12-13-prd-audit-lap-history decision 7

As the operator, I want carried history to constrain duplicate work only through validated links so that the gate still decides on the current judgment and my decisions remain the only approvals.

### Acceptance Criteria

#### Happy Path
- Given the same validated judgment without predecessor links or uncertainty, when it is routed once with a populated lap history and once with none, then the gate outcome, the halt class, the appended tasks and the allowance charges are the same in both runs.
- Given the reviewer policy the engine delivers verbatim to the PRD-audit reviewer, when it addresses prior laps, then it directs the reviewer to grade every criterion on the current evidence and to use prior laps as context for that judgment.

#### Negative Paths
- Given a prior lap whose finding on criterion X shows an accept disposition and an operator decision store that holds no decision for X, when the current judgment grades X OVER_SCOPE outside intent and user-visible, then the gate halts for the operator's decision as it does with no lap history.
- Given pending as-built findings in the kickback ledger and `as_built` and `build_review` cases in the remediation case store, when the PRD-audit input is prepared, then `history.laps` contains none of them.
- Given the reviewer policy the engine delivers verbatim to the PRD-audit reviewer, when it addresses prior laps, then it directs the reviewer never to treat a prior grade, disposition or repair as approval and never to repeat a prior grade without judging the current evidence.
- Given a reviewer judgment whose criterion judgment carries an extra field referring to a prior lap, when the judgment is validated, then it is rejected with a diagnostic naming that judgment entry and stating it has unsupported fields, and the step reports a structured-result fault.

### Done When
- [ ] A routing test runs one unlinked judgment with and without a populated history file and asserts identical outcome, halt class, appended tasks and charges
- [ ] A routing test asserts the over-scope halt when only a prior lap shows accept
- [ ] A projection test with as-built and build_review state present asserts `history.laps` holds PRD-audit laps only
- [ ] A skill-contract test asserts the policy text carries both directions
- [ ] A contract test asserts the unsupported-fields rejection and a step-runner test asserts the structured-result fault

## Story 5: Each change to the lap history is announced on the event spine

**Requirement:** adr-2026-12-13-prd-audit-lap-history decision 8

As an observer of a build, I want an event whenever the lap history changes so that every existing consumer of the spine can see laps, decisions and repairs being recorded.

### Acceptance Criteria

#### Happy Path
- Given a first audit attempt, when its verdict is persisted, then the event ledger gains one `prd_audit_lap_recorded` event carrying the attempt id, lap ordinal 1, cause verdict, and finding counts by grade and by disposition that match the recorded lap.
- Given a recorded lap, when a recorded disposition is persisted for one of its findings, then the event ledger gains one `prd_audit_lap_recorded` event with cause disposition and the updated counts by disposition.
- Given a recorded lap, when a repair is recorded on it, then the event ledger gains one `prd_audit_lap_recorded` event with cause repair for that lap.
- Given a `prd_audit_lap_recorded` event, when the daemon renders it, then the rendered line names the lap ordinal and the cause.

#### Negative Paths
- Given a recorded lap, when the same verdict is persisted again with no change to its findings or dispositions, then no `prd_audit_lap_recorded` event is emitted.
- Given a lap history write that fails, when a verdict is persisted, then no `prd_audit_lap_recorded` event is emitted.
- Given a lap that already holds a repair for a receipt id, when that pending repair is recorded again, then no `prd_audit_lap_recorded` event is emitted.

### Done When
- [ ] A test persists a verdict through the production path and asserts the persisted event line and its counts
- [ ] Tests assert one event each for a disposition update and a repair, with the right cause
- [ ] Tests assert no event for an unchanged write, a failed write and a duplicate receipt
- [ ] The event-sink and daemon-line tests cover the new variant, and a render test asserts the line text
