**Status:** Accepted

# Refused scope reaches BUILD rework

Technical track for jstoup111/ai-conductor#3722. A refusal records the operator's
decision to remove behavior outside the agreed scope. Reconciliation describes how
an as-built finding relates to a prior case.

## Story 1: Give the planner the legal response for each finding

As an operator, I want a refusal to produce a planned repair without wasting planner attempts on an inapplicable field.

### Acceptance Criteria

#### Happy Path
- Given an eligible PRD audit OVER_SCOPE refusal with budget available, when the planner returns one decision-bound removal task without reconciliation, then the first attempt routes to BUILD with that task appended exactly once and no contract rejection.
- Given a mixed PRD and as-built round, when the planner receives its native schema and rendered shape, then both allow reconciliation only on as-built findings and require it there.

#### Negative Paths
- Given a refusal or PRD criterion carrying reconciliation, when checked against the dispatched schema, then the row is forbidden even if the reconciliation is otherwise valid.
- Given a provider still returns a refusal with reconciliation, when a retry is available, then the whole plan is rejected without appending work and the retry names dispositions[0].reconciliation for the offending first row.
- Given a PRD criterion with malformed tasks on the first row, when a retry is available, then the retry names dispositions[0].tasks and no task is appended from the rejected plan.

### Done When
- [ ] A controlled planner run shows one dispatch and one repair for a valid refusal.
- [ ] The native contract and retry traces distinguish the two invalid fields above.
