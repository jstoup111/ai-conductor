**Status:** Accepted

# Stories: Automatic formatting at BUILD completion

## Story 1: Use the verified comparison

**Requirement:** FR-1

As a maintainer, I want to give project automation the correct scope so that BUILD completion is reliable.

### Acceptance Criteria

#### Happy Path
- Given a feature or stacked child with guarded commands, when BUILD validates it, then each command and static check receives the same verified feature base or active parent commit.

#### Negative Paths
- Given an unavailable parent or a changed comparison at unchanged HEAD, when BUILD probes completion, then stale success cannot authorize completion and no command runs with an unverified base.

### Done When
- [ ] Verify that each command and static check receives the same verified feature base or active parent commit.
- [ ] Verify that stale success cannot authorize completion and no command runs with an unverified base.


## Story 2: Correct formatting before validation

**Requirement:** FR-2

As a maintainer, I want to finish work without running the formatter manually so that BUILD completion is reliable.

### Acceptance Criteria

#### Happy Path
- Given eligible formatting-only changes on either completion route, when BUILD reaches validation, then the corrections commit once before the final check with no manual formatting, retry or halt.

#### Negative Paths
- Given a stacked child with an inherited noncanonical file and a changed eligible file, when formatting runs, then the inherited file remains untouched and only the changed file is formatted and committed.

### Done When
- [ ] Verify that the corrections commit once before the final check with no manual formatting, retry or halt.
- [ ] Verify that the inherited file remains untouched and only the changed file is formatted and committed.


## Story 3: Prepare safely

**Requirement:** FR-3

As a maintainer, I want to keep edits intact on invalid input so that BUILD completion is reliable.

### Acceptance Criteria

#### Happy Path
- Given parseable changed files, when automatic preparation succeeds, then the eligible corrections pass the matching read-only check.

#### Negative Paths
- Given a valid noncanonical file followed by invalid syntax, when preparation runs, then neither file changes and the mandatory formatting check fails naming the invalid file.

### Done When
- [ ] Verify that the eligible corrections pass the matching read-only check.
- [ ] Verify that neither file changes and the mandatory formatting check fails naming the invalid file.


## Story 4: Report independent failures

**Requirement:** FR-4

As a maintainer, I want to see the full repair list together so that BUILD completion is reliable.

### Acceptance Criteria

#### Happy Path
- Given syntax and both type failures, when this project runs its pre-check, then one failure reason names formatting and both type commands in order.

#### Negative Paths
- Given only a test type failure, when the checks finish, then the reason names only the failed test type command.

### Done When
- [ ] Verify that one failure reason names formatting and both type commands in order.
- [ ] Verify that the reason names only the failed test type command.


## Story 5: Keep the verification boundary

**Requirement:** FR-5

As a maintainer, I want to prevent incorrect work from advancing so that BUILD completion is reliable.

### Acceptance Criteria

#### Happy Path
- Given a production type error and remaining attempts, when the pre-check fails, then BUILD retries with the type failure and completion stays blocked.

#### Negative Paths
- Given passing static checks alone, when BUILD completes, then no aggregate proof is issued and the suite remains required.

### Done When
- [ ] Verify that BUILD retries with the type failure and completion stays blocked.
- [ ] Verify that no aggregate proof is issued and the suite remains required.

