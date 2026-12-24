**Status:** Accepted

# Task recovery rehearsal (#3747)

Governed by adr-2026-12-24-task-recovery-rehearsal.

## Story 1: Authorize one trial

**Requirement:** FR-1

As the operator, I want to try a single correction without repeating failed work.

### Acceptance Criteria

#### Happy Path
- Given an interactive authorized operator and a new completed BUILD evidence halt after rebase, when the operator supplies one task, indexed test citations and rationale, then the owning verifier tries that correction once in isolation.

#### Negative Paths
- Given a consumed halt, when a restarted process requests another trial with different citations, then it refuses without running the verifier again.

### Done When
- [ ] Confirm that the owning verifier tries that correction once in isolation.
- [ ] Confirm that it refuses without running the verifier again.

## Story 2: Protect missing proof

**Requirement:** FR-2

As the operator, I want to understand why a correction would fail.

### Acceptance Criteria

#### Happy Path
- Given the corrected #3547 replay with committed title, coverage marker, task provenance and a matching resolved judgement, when the operator tries the citation, then the verifier prepares the correction without editing tests.

#### Negative Paths
- Given the original missing marker, an open obligation or a missing required judgement, when the trial runs, then it names the failed check without changing tasks, branches, approvals or external systems.

### Done When
- [ ] Confirm that the verifier prepares the correction without editing tests.
- [ ] Confirm that it names the failed check without changing tasks, branches, approvals or external systems.

## Story 3: Apply the exact correction

**Requirement:** FR-3

As the operator, I want to prevent stale evidence from replacing live work.

### Acceptance Criteria

#### Happy Path
- Given a passing trial with unchanged authority and inputs, when the engine publishes the correction, then only the approved task record changes once.

#### Negative Paths
- Given a changed revision or relevant evidence after preparation, when publication is attempted, then the proposal expires with no task write.

### Done When
- [ ] Confirm that only the approved task record changes once.
- [ ] Confirm that the proposal expires with no task write.

## Story 4: Verify before resume

**Requirement:** FR-4

As the operator, I want to know if the original gate accepted the repair.

### Acceptance Criteria

#### Happy Path
- Given a published correction and passing original live gate, when verification finishes, then the feature remains halted until normal operator clearance.

#### Negative Paths
- Given an applied correction and failing or uncertain live gate, when clearance is requested, then the feature stays halted until that gate passes.

### Done When
- [ ] Confirm that the feature remains halted until normal operator clearance.
- [ ] Confirm that the feature stays halted until that gate passes.

## Story 5: Inspect recovery

**Requirement:** FR-5

As the operator, I want to see what happened across restarts.

### Acceptance Criteria

#### Happy Path
- Given a completed attempt, when the operator reads ordinary feature history, then it shows the task, evidence reference, trial result and whether the gate advanced.

#### Negative Paths
- Given interruption during rehearsal, when the operator next accesses recovery, then history identifies the incomplete check and the attempt stays spent with tasks, branches, approvals and external systems unchanged.

### Done When
- [ ] Confirm that it shows the task, evidence reference, trial result and whether the gate advanced.
- [ ] Confirm that history identifies the incomplete check and the attempt stays spent with tasks, branches, approvals and external systems unchanged.
