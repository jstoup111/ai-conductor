**Status:** Accepted

# Stories: Project commands before BUILD validation

## Story 1: Declare automation

**Requirement:** FR-1

As a maintainer, I want to choose trusted commands independently of skills so that I can rely on BUILD completion.

### Acceptance Criteria

#### Happy Path
- Given a valid command declaration with a pre-check, when configuration loads, then BUILD owns the named command and the ordinary step registry excludes it.

#### Negative Paths
- Given a blank command, invalid timeout or commit setting, missing pre-check, mixed skill or unsupported field, when loading, then configuration rejects the declaration naming the error.
- Given a project without command steps, when loaded and run, then existing skill routing and pre-check behavior remain unchanged.

### Done When
- [ ] BUILD owns the named command and the ordinary step registry excludes it. configuration rejects the declaration naming the error. existing skill routing and pre-check behavior remain unchanged.

## Story 2: Run at the right point

**Requirement:** FR-2

As a operator, I want to apply fixes before validation so that I can rely on BUILD completion.

### Acceptance Criteria

#### Happy Path
- Given eligible normal or exhausted completion, when two commands are configured, then both run in order in the current worktree without model calls before the static check.

#### Negative Paths
- Given an unmet earlier completion requirement, when BUILD evaluates that route, then no command runs.

### Done When
- [ ] both run in order in the current worktree without model calls before the static check. no command runs.

## Story 3: Bound failures

**Requirement:** FR-3

As a operator, I want to avoid runaway corrections so that I can rely on BUILD completion.

### Acceptance Criteria

#### Happy Path
- Given a clean command failure with retry budget, when BUILD evaluates it, then the existing retry reports the step and skips later commands and validation.

#### Negative Paths
- Given a clean timeout at exhaustion, when the time limit expires, then the command is stopped and BUILD halts without advancement.

### Done When
- [ ] the existing retry reports the step and skips later commands and validation. the command is stopped and BUILD halts without advancement.

## Story 4: Commit only by permission

**Requirement:** FR-4

As a reviewer, I want to inspect automatic corrections so that I can rely on BUILD completion.

### Acceptance Criteria

#### Happy Path
- Given a successful authorized edit, when the command finishes, then one guarded commit contains exactly its changes and leaves a clean worktree.

#### Negative Paths
- Given unchanged output, when the command succeeds, then no commit is created.
- Given edits without commit permission, when the command returns, then no commit is made and the edits remain for manual cleanup.

### Done When
- [ ] one guarded commit contains exactly its changes and leaves a clean worktree. no commit is created. no commit is made and the edits remain for manual cleanup.

## Story 5: Restrict the change

**Requirement:** FR-5

As a reviewer, I want to keep unrelated work out so that I can rely on BUILD completion.

### Acceptance Criteria

#### Happy Path
- Given an ordinary feature or stacked child, when an authorized command edits only regular tracked files already changed relative to its own base, then the scoped commit succeeds.

#### Negative Paths
- Given a valid edit mixed with a protected, unrelated, untracked, deleted, staged or nonregular path, when inspected, then the entire commit is refused.
- Given uncertain scope, revision drift or a restack in progress, when committing, then no automatic commit is admitted.

### Done When
- [ ] the scoped commit succeeds. the entire commit is refused. no automatic commit is admitted.

## Story 6: Recover safely

**Requirement:** FR-5

As a operator, I want to keep failed edits inspectable so that I can rely on BUILD completion.

### Acceptance Criteria

#### Happy Path
- Given a stopped owner and manually cleaned tree, when authorized halt clearance with rationale succeeds, then BUILD can resume.

#### Negative Paths
- Given a rejected dirty result or interrupted command, when retry or restart occurs, then the retained guard prevents dispatch and automatic staging and preserves edits.
- Given a live owner or remaining dirt, when clearing the halt, then clearance fails and the guard remains.

### Done When
- [ ] BUILD can resume. the retained guard prevents dispatch and automatic staging and preserves edits. clearance fails and the guard remains.

## Story 7: Validate the final revision

**Requirement:** FR-6

As a operator, I want to trust the revision that advances so that I can rely on BUILD completion.

### Acceptance Criteria

#### Happy Path
- Given a command commit followed by passing validation, when the same revision is evaluated again in process, then validation ran on the new revision and neither commands nor validation repeat.

#### Negative Paths
- Given a failing static check on the resulting revision, when completion is evaluated on either route, then advancement is blocked and the failure is not cached.

### Done When
- [ ] validation ran on the new revision and neither commands nor validation repeat. advancement is blocked and the failure is not cached.

## Story 8: Observe command outcomes

**Requirement:** FR-7

As a operator, I want to trace automated work so that I can rely on BUILD completion.

### Acceptance Criteria

#### Happy Path
- Given successful commands with and without changes, when run events are read, then each named result identifies its outcome and only the committed result includes its revision.

#### Negative Paths
- Given a failed or interrupted command, when its failure is detected, then the recorded result names the command and bounded reason.

### Done When
- [ ] each named result identifies its outcome and only the committed result includes its revision. the recorded result names the command and bounded reason.
