# Review history recovery

**Status:** Accepted

## Story 1: Prove first use

As an operator, I want to distinguish a fresh gate from a lost checkout.

### Acceptance Criteria

#### Happy Path
- Given proven new feature creation, when either gate first runs, then it admits empty prior context as first use.

#### Negative Paths
- Given an existing branch with lost local state, when the engine resumes without independent proof of first use, then neither gate claims first use or clears surviving evidence.

### Done When
- [ ] A recreation test compares preserved ledger bytes and admission generations.

## Story 2: Keep evidence current

As an operator, I want to trust the record across remediation and restarts.

### Acceptance Criteria

#### Happy Path
- Given a legitimate repair or pending finding clearance, when review resumes, then both gates recognize the updated evidence and preserve sibling obligations.

#### Negative Paths
- Given an interrupted evidence write or stale concurrent update, when either gate resumes, then it refuses uncertain continuity and preserves the winning state.

### Done When
- [ ] Fault injection checks the ref object and surviving obligations after restart.

## Story 3: Explain unavailable history

As an operator, I want to see why review stopped.

### Acceptance Criteria

#### Happy Path
- Given verified prior evidence within limits, when either gate dispatches, then the reviewer receives the complete applicable prior context.

#### Negative Paths
- Given missing required, corrupt, ambiguously bound or over-limit history for either gate, when dispatch or cached reuse is attempted, then the operator sees the gate, source, cause and recovery action without a dispatch, pass or invented continuity.
- Given loss during review, when a successful result returns, then it cannot settle the gate or resolve pending repairs.

### Done When
- [ ] A fake reviewer records invocation counts and settlement effects for both gates.

## Story 4: Restart deliberately

As an operator, I want to recover without losing enforcement.

### Acceptance Criteria

#### Happy Path
- Given restored and verified enforcement records, when an operator explicitly restarts one blocked gate with a reason, then the choice is durably attributed and that gate runs a fresh review without discarded judgments while preserving active obligations.

#### Negative Paths
- Given uncertain budgets, open repairs or route duties, when restart is requested, then the exact blocking records are named and neither permission nor extra allowance is granted.
- Given unauthorized, stale, replayed or reasonless recovery, when submitted, then no new authorization is issued and no review is started.

### Done When
- [ ] CLI and resume tests compare recorded scope, actor and rationale with delivered reviewer input.

Invalid local inputs, integrity, partial failure, concurrency, dependency loss, resource limits and duplicate recovery are exercised above. Only recovery accepts operator input. No network, model mutation API, cascade deletion or exception inheritance contract is introduced.
