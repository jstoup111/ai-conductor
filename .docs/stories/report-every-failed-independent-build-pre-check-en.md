**Status:** Accepted

# Stories: Complete reporting for independent BUILD pre-checks

## Story 1: Choose complete reporting

**Requirement:** FR-1

As a maintainer, I want to declare that independent checks may all run so that one evaluation supports a reliable BUILD decision.

### Acceptance Criteria

#### Happy Path
- Given an independent pre-check list, when complete reporting is enabled, then the project accepts the list with its command text intact.

#### Negative Paths
- Given a malformed opt-in or a missing or oversized list, when loading the project, then validation rejects it before execution with a reason naming the setting.

### Done When
- [ ] Verify that the project accepts the list with its command text intact.
- [ ] Verify that validation rejects it before execution with a reason naming the setting.

## Story 2: Evaluate independent entries

**Requirement:** FR-2

As a builder, I want to see results from every independent step so that one evaluation supports a reliable BUILD decision.

### Acceptance Criteria

#### Happy Path
- Given three opted-in entries with a first failure, when evaluated, then all three run once serially in declaration order with their own directories and time limits.

#### Negative Paths
- Given a timed-out or unlaunchable entry, when evaluated in complete mode, then its failure is retained and the next independent entry is attempted.
- Given a default pre-check or aggregate list, when an entry fails, then execution stops at the first failure.

### Done When
- [ ] Verify that all three run once serially in declaration order with their own directories and time limits.
- [ ] Verify that its failure is retained and the next independent entry is attempted.
- [ ] Verify that execution stops at the first failure.

## Story 3: Preserve every failure

**Requirement:** FR-3

As a operator, I want to identify every failed check in one report so that one evaluation supports a reliable BUILD decision.

### Acceptance Criteria

#### Happy Path
- Given two failed entries with identical commands separated by a success, when reported together, then the report lists only the failures in order with distinct one-based positions, full commands, categories and available output tails.

#### Negative Paths
- Given the maximum accepted list and excessive output, when every stage fails, then the reason stays within 4096 UTF-8 bytes and retains every position, complete command and failure category.

### Done When
- [ ] Verify that the report lists only the failures in order with distinct one-based positions, full commands, categories and available output tails.
- [ ] Verify that the reason stays within 4096 UTF-8 bytes and retains every position, complete command and failure category.

## Story 4: Preserve BUILD gates

**Requirement:** FR-4

As a builder, I want to prevent invalid work from advancing so that one evaluation supports a reliable BUILD decision.

### Acceptance Criteria

#### Happy Path
- Given all entries passing in complete mode, when BUILD rechecks the same revision, then completion succeeds without re-execution or aggregate proof.

#### Negative Paths
- Given multiple failed checks or a lone type failure, when BUILD retries or exhausts its attempts, then advancement is blocked and the full reason reaches the retry event and builder hint on retry or the halt on exhaustion.

### Done When
- [ ] Verify that completion succeeds without re-execution or aggregate proof.
- [ ] Verify that advancement is blocked and the full reason reaches the retry event and builder hint on retry or the halt on exhaustion.
