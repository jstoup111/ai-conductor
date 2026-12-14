**Status:** Accepted

# Stories: every PLAN_GAP halts, and finish-fence re-opens are capped

Technical track (no PRD). Each story names the decision of
`architecture-review-2026-12-13-finish-phase-validator-re-opens-prd-audit-indefini` it delivers.
Story 1 delivers decision 7 of `adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback`
as amended by this spec.

## Story 1: Every PLAN_GAP halts on the audit that reports it

**Requirement:** review decisions 1, 2, 3, 4

As an operator running the daemon, I want every plan gap the PRD audit finds to stop the feature for me the first time it is reported so that I can amend the story or plan instead of the feature shipping, or looping, with the gap.

### Acceptance Criteria

#### Happy Path
- Given a complete PRD-audit verdict with a `PLAN_GAP` on a negative-path criterion, when the `prd_audit` step completes, then the feature halts with class `plan-gap` on that first audit, the halt reason names the criterion, and `finish` is not dispatched.
- Given a complete PRD-audit verdict with a `PLAN_GAP` on a happy-path criterion, when the `prd_audit` step completes, then the feature halts with class `plan-gap` on that first audit, the halt reason names the criterion, and `finish` is not dispatched.
- Given a complete PRD-audit verdict with a `PLAN_GAP` on a criterion whose story section cannot be resolved, when the `prd_audit` step completes, then the feature halts with class `plan-gap` on that first audit and the halt reason names the criterion.
- Given the validation group ran `prd_audit` and its verdict has a `PLAN_GAP` on a negative-path criterion, when the group join routes the audit, then the feature halts with class `plan-gap`, the halt reason names the criterion, and `finish` is not dispatched.
- Given a complete PRD-audit verdict with a `PLAN_GAP` on one happy-path criterion and a `PLAN_GAP` on one negative-path criterion, when the `prd_audit` step completes, then the feature halts once with class `plan-gap` and the halt reason names both criteria.
- Given a feature whose audit reports a `PLAN_GAP` on a negative-path criterion, when the run ends, then the `prd_audit` provider was dispatched exactly once.

#### Negative Paths
- Given a complete PRD-audit verdict with a `PLAN_GAP` on a negative-path criterion, when the `prd_audit` step completes, then the persisted verdict holds no `record` disposition for that criterion and the persisted `prd_audit` gate verdict is unsatisfied.
- Given a complete PRD-audit verdict with a `PLAN_GAP` on a negative-path criterion and a `FIXABLE` judgment on another criterion, when the `prd_audit` step completes, then the feature halts with class `plan-gap` naming the `PLAN_GAP` criterion and neither `remediate` nor `build` is dispatched.
- Given a configuration that sets `prd_audit.halt_on_any_plan_gap` to false and a verdict with a `PLAN_GAP` on a negative-path criterion, when the `prd_audit` step completes, then the feature halts with class `plan-gap`.
- Given a configuration that sets `prd_audit.halt_on_any_plan_gap` to true or to false, when the configuration is loaded, then it loads without error, a warning states the key is retired and ignored, and one `config_deprecated_key` event names `prd_audit.halt_on_any_plan_gap`.
- Given a configuration that sets `prd_audit.halt_on_any_plan_gap` to a value that is not a boolean, when the configuration is loaded, then it loads without error and the same retired-and-ignored warning is given.
- Given a configuration that does not set `prd_audit.halt_on_any_plan_gap`, when the configuration is loaded, then no warning and no `config_deprecated_key` event mentions that key.
- Given a PRD-audit verdict already on disk whose `PLAN_GAP` judgment carries an engine `record` disposition, and an unchanged HEAD, when the finish validation fence recomputes the validators, then `prd_audit` is non-green, the fence re-opens `prd_audit`, and `finish` is not dispatched before the audit runs again.
- Given a complete PRD-audit verdict in which every criterion is `PASS`, when the `prd_audit` step completes, then the feature does not halt and the run continues to `finish`.
- Given a complete PRD-audit verdict whose only non-PASS judgment is an `OVER_SCOPE` within intent, when the `prd_audit` step completes, then the finding is still recorded in the verdict and the feature does not halt.

### Done When
- [ ] A conductor test asserts a `PLAN_GAP` on a negative-path, a happy-path, and an unresolvable criterion each halt `plan-gap` on the first audit, naming the criterion
- [ ] A conductor test asserts the validation-group join halts `plan-gap` for a negative-path `PLAN_GAP`
- [ ] A configuration test asserts the retired key loads, is ignored, and is reported as deprecated
- [ ] A conductor test asserts a verdict on disk with a recorded `PLAN_GAP` is re-audited, not published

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
