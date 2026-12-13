**Status:** Accepted

# Stories: a recorded PLAN_GAP satisfies prd_audit, and finish-fence re-opens are capped

Technical track (no PRD). Each story names the decision of
`architecture-review-2026-12-13-finish-phase-validator-re-opens-prd-audit-indefini` it delivers.

## Story 1: A recorded PLAN_GAP no longer re-opens the audit that recorded it

**Requirement:** review decisions 1, 2, 3

As an operator running the daemon, I want a PRD-audit finding the engine has already recorded as a shippable plan gap to count as settled at every later check so that the feature publishes instead of re-running the same audit.

### Acceptance Criteria

#### Happy Path
- Given a complete PRD-audit verdict whose only non-PASS judgment is a `PLAN_GAP` on a negative-path criterion, and the default PRD-audit policy, when the `prd_audit` step completes, then the feature does not halt, the persisted `prd_audit` gate verdict is satisfied, and the verdict holds an engine `record` disposition for that criterion.
- Given that recorded verdict and an unchanged HEAD, when the finish validation fence recomputes the validators, then `prd_audit` is green, no `kickback` event from `finish` to `prd_audit` is emitted, and `finish` is dispatched.
- Given the validation group ran `prd_audit` and the group join recorded a negative-path `PLAN_GAP`, when the finish validation fence recomputes the validators at the same HEAD, then `prd_audit` is green and `finish` is dispatched.
- Given a feature whose audit records a negative-path `PLAN_GAP`, when the run continues to `finish`, then the `prd_audit` provider is dispatched exactly once for that HEAD.
- Given a complete verdict whose only non-PASS judgment is a `PLAN_GAP` carrying an engine `record` disposition, when the engine classifies the audit's gaps for routing, then it reports no blocking gap.

#### Negative Paths
- Given a complete PRD-audit verdict with a `PLAN_GAP` on a happy-path criterion, when the `prd_audit` step completes, then the feature halts with class `plan-gap` on that first audit, the halt reason names the criterion, and `finish` is not dispatched.
- Given a complete verdict with a `PLAN_GAP` judgment and no recorded disposition for that criterion, when the `prd_audit` gate is scored, then the gate is unsatisfied and its reason names that criterion with grade `PLAN_GAP`.
- Given a complete verdict with a `PLAN_GAP` judgment on one criterion and an engine `record` disposition that names a different criterion, when the `prd_audit` gate is scored, then the gate is unsatisfied and its reason names the criterion that has no disposition.
- Given a complete verdict with a `PLAN_GAP` judgment and a disposition for the same criterion whose decision is not `record` or whose authority is not `engine`, when the `prd_audit` gate is scored, then the gate is unsatisfied and its reason names that criterion.
- Given a complete verdict with a `PLAN_GAP` on a negative-path criterion and a `FIXABLE` judgment on another criterion, when the `prd_audit` step completes, then no `record` disposition is written and the gate is unsatisfied with a reason naming both criteria.
- Given `prd_audit.halt_on_any_plan_gap` is enabled and a verdict with a `PLAN_GAP` on a negative-path criterion, when the `prd_audit` step completes, then the feature halts with class `plan-gap` and no `record` disposition is written.

### Done When
- [ ] A gate-scoring test asserts a verdict whose only non-PASS judgment is an engine-recorded `PLAN_GAP` scores satisfied, and the same verdict without the disposition scores unsatisfied naming the criterion
- [ ] A conductor test drives a negative-path `PLAN_GAP` through `prd_audit` to `finish` and asserts one `prd_audit` dispatch, no fence kickback, and a `finish` dispatch
- [ ] A conductor test asserts a happy-path `PLAN_GAP` still halts `plan-gap` on the first audit

## Story 2: Finish-fence re-opens are counted and stop at the cap

**Requirement:** review decisions 4, 5, 6, 7, 8

As an operator running the daemon, I want every re-open made by the finish validation fence to consume the re-opened validator's kickback budget so that a validator failing the same way on an unchanged tree halts for me instead of re-running without limit.

### Acceptance Criteria

#### Happy Path
- Given a validator that is non-green at the finish validation fence and has no kickback charge, when the fence redirects to it, then the `kickback` event from `finish` to that validator carries count 1 and the feature-level kickback ledger entry for that validator has count 1.
- Given the fence already re-opened a validator once and the working tree is unchanged, when the fence finds the same validator non-green again, then it redirects again and the `kickback` event carries count 2.
- Given the fence already re-opened a validator twice and the working tree is unchanged, when the fence finds the same validator non-green a third time, then that validator is not dispatched again, `finish` is not dispatched, and the feature halts with class `needs-human`.
- Given the fence halts at the cap, when the halt is written, then its reason names the validator, the number of re-opens, the cap of 2, and the last fence reason.
- Given the fence re-opened a validator once and the conductor process is then replaced by a daemon re-dispatch with the working tree unchanged, when the fence finds the same validator non-green, then the `kickback` event carries count 2.
- Given the fence re-opened a validator and the working tree then changed, when the fence finds the same validator non-green again, then the `kickback` event carries count 1 and the feature does not halt.

#### Negative Paths
- Given two validators are non-green at the finish validation fence, when the fence redirects, then only the earliest non-green validator's ledger entry is charged and the other validator's ledger entry is unchanged.
- Given every applicable validator is green at the finish validation fence, when the fence runs, then no kickback ledger entry is charged, no `kickback` event is emitted, and `finish` is dispatched.
- Given the fence halts at the cap, when the run ends, then no `kickback` event is emitted for the refused third re-open.
- Given a kickback ledger that is present but unreadable, when the fence finds a validator non-green, then that validator is not dispatched, `finish` is not dispatched, and the run stops with an error naming the kickback ledger.
- Given a `prd_audit` ledger entry with a recorded remediation lap count, when the fence charges a re-open of `prd_audit`, then that entry's remediation lap count is unchanged.
- Given a `finish` publication retry that kicks back to `build`, when it consumes kickback budget, then it charges the `finish` ledger entry as before and no validator's ledger entry is charged.

### Done When
- [ ] A conductor test with a validator that stays non-green on an unchanged tree asserts kickback counts 1 then 2, then a `needs-human` halt with no third dispatch
- [ ] A conductor test asserts the halt reason names the validator, the re-open count, the cap, and the fence reason
- [ ] A conductor test asserts a tree change between re-opens restarts the count at 1
- [ ] A conductor test asserts a green fence charges nothing and dispatches `finish`
