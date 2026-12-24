# Stories for repeat recovery

**Status:** Accepted

## Story 1: See all repeat stops

**Requirement:** FR-1

As an operator, I want to see every blocker in one halt.

### Acceptance Criteria

#### Happy Path
- Given two attempted repeats, a regression and an exhausted lineage, when review stops, then one halt lists all four cases with reasons and scoped recovery actions.

#### Negative Paths
- Given a settled case beside two live repeats, when review stops, then the settled case is absent and neither repeat receives a charge.

### Done When
- [ ] Verify that one halt lists all four cases with reasons and scoped recovery actions.
- [ ] Verify that the settled case is absent and neither repeat receives a charge.

## Story 2: Predict the next dispatch

**Requirement:** FR-2

As an operator, I want to know what each resolution frees.

### Acceptance Criteria

#### Happy Path
- Given repair X waiting only for A and repair Y waiting for A and B, when review reports both blockers, then resolving A previews BUILD for X alone and resolving B alone previews waiting for A.

#### Negative Paths
- Given a sole repeat with no remaining repair, when review shows its resolution preview, then the preview says no repair remains and promises no BUILD.

### Done When
- [ ] Verify that resolving A previews BUILD for X alone and resolving B alone previews waiting for A.
- [ ] Verify that the preview says no repair remains and promises no BUILD.

## Story 3: Prove repair independence

**Requirement:** FR-3

As an operator, I want to avoid dispatching dependent work.

### Acceptance Criteria

#### Happy Path
- Given a repair with explicit independence and a grounded reason, when either review format is validated, then the repair retains its independence evidence.

#### Negative Paths
- Given a cyclic or foreign prerequisite, when the graph is validated, then the judgment is rejected before any effect.
- Given an unknown or missing independence judgment, when a partial resume is evaluated, then the uncertain repair stays held.

### Done When
- [ ] Verify that the repair retains its independence evidence.
- [ ] Verify that the judgment is rejected before any effect and the uncertain repair stays held.

## Story 4: Bind clearance to the correct review

**Requirement:** FR-3

As an operator, I want to keep stale decisions from authorizing work.

### Acceptance Criteria

#### Happy Path
- Given a scoped repeat halt, when the operator clears it, then the clearance event names its batch and feature scope.

#### Negative Paths
- Given a stale batch, another child or clearance without resolution, when review resumes, then no partial order or charge is created.

### Done When
- [ ] Verify that the clearance event names its batch and feature scope.
- [ ] Verify that no partial order or charge is created.

## Story 5: Dispatch eligible repairs first

**Requirement:** FR-3

As an operator, I want to make progress while other cases remain open.

### Acceptance Criteria

#### Happy Path
- Given repeats A and B, independent X, Y requiring A and Z requiring B, when A is resolved and review cleared, then BUILD receives X and Y before another repeat halt and B and Z remain pending.

#### Negative Paths
- Given exhausted retry budget, blocked consistency or escalation, when a partial resume is requested, then no repair dispatch or extra charge occurs.

### Done When
- [ ] Verify that BUILD receives X and Y before another repeat halt and B and Z remain pending.
- [ ] Verify that no repair dispatch or extra charge occurs.

## Story 6: Recover pending work

**Requirement:** FR-3

As an operator, I want to preserve decisions across interruption.

### Acceptance Criteria

#### Happy Path
- Given an interruption after charging an eligible order, when the same batch resumes, then the same order is recovered with one total charge and retained prior attempts.

#### Negative Paths
- Given changed plan or tree evidence, when recovery checks the batch, then the stale preview cannot dispatch work.

### Done When
- [ ] Verify that the same order is recovered with one total charge and retained prior attempts.
- [ ] Verify that the stale preview cannot dispatch work.

## Story 7: Finish a resolved review

**Requirement:** FR-4

As an operator, I want to advance after resolving every case.

### Acceptance Criteria

#### Happy Path
- Given all repeat cases resolved with healthy gates and nothing left to repair, when the same review resumes, then review passes without another repeat halt.

#### Negative Paths
- Given all repeat cases resolved with an uncovered infrastructure failure, when the review resumes, then the infrastructure gate still blocks passage without another repeat halt.

### Done When
- [ ] Verify that review passes without another repeat halt.
- [ ] Verify that the infrastructure gate still blocks passage without another repeat halt.

