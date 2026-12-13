# Coherence: a recorded PLAN_GAP satisfies prd_audit, and finish-fence re-opens are capped (#3326)

**Plan:** .docs/plans/finish-phase-validator-re-opens-prd-audit-indefini.md
**Stories:** .docs/stories/finish-phase-validator-re-opens-prd-audit-indefini.md
**Track:** technical, so there are no FR rows. **Tier:** M.
**Source-Ref:** jstoup111/ai-conductor#3326

## Traceability

| Row class | Cited id(s) | Counterpart id(s) | Verdict | Quote / Notes |
| --- | --- | --- | --- | --- |
| outcome | outcome-1 |  | gap | A `PLAN_GAP` grade halts the feature with class `plan-gap` on its first occurrence, so an operator can amend the artifact. |
| outcome | outcome-2 | story-1, story-2 | covered | The same unchanged finding cannot re-run a finish-phase validator indefinitely: it is bounded by the per-gate kickback cap (2). |
| outcome | outcome-3 | story-2 | covered | The kickback count shown in the log increases on each re-open (`×1`, `×2`, ...) instead of staying at `×1`. |
| story | story-1 | task-1, task-2, task-3, task-4, task-5 | covered | A recorded PLAN_GAP no longer re-opens the audit that recorded it |
| story | story-2 | task-6, task-7, task-8, task-9 | covered | Finish-fence re-opens are counted and stop at the cap |
| task | task-1 | story-1 | covered | Serves story 1. |
| task | task-2 | story-1 | covered | Serves story 1. |
| task | task-3 | story-1 | covered | Serves story 1. |
| task | task-4 | story-1 | covered | Serves story 1. |
| task | task-5 | story-1 | covered | Serves story 1. |
| task | task-6 | story-2 | covered | Serves story 2. |
| task | task-7 | story-2 | covered | Serves story 2. |
| task | task-8 | story-2 | covered | Serves story 2. |
| task | task-9 | story-2 | covered | Serves story 2. |
| criterion | Story 1 happy: Given a complete PRD-audit verdict whose only non-PASS judgment is a `PLAN_GAP` on a negative-path criterion, and the default PRD-audit policy, when the `prd_audit` step completes, then the feature does not halt, the persisted `prd_audit` gate verdict is satisfied, and the verdict holds an engine `record` disposition for that criterion. | 3 | covered | "A serial conductor test whose `prd_audit` dispatch returns one negative-path `PLAN_GAP` under the default policy asserts no HALT file exists after the step, the persisted `prd_audit` gate verdict written by `computeAndWriteVerdict` is `satisfied: true`, and the persisted PRD-audit verdict holds a `recordedDispositions` entry for that criterion with decision `record` and authority `engine`." | diff-local |
| criterion | Story 1 happy: Given that recorded verdict and an unchanged HEAD, when the finish validation fence recomputes the validators, then `prd_audit` is green, no `kickback` event from `finish` to `prd_audit` is emitted, and `finish` is dispatched. | 3 | covered | "The same conductor test asserts `nonGreenFinishValidators` at the unchanged HEAD does not list `prd_audit`, no `kickback` event with `from: 'finish'` and `to: 'prd_audit'` is emitted, and the publication coordinator's `advance` is called, showing `finish` is dispatched." | diff-local |
| criterion | Story 1 happy: Given the validation group ran `prd_audit` and the group join recorded a negative-path `PLAN_GAP`, when the finish validation fence recomputes the validators at the same HEAD, then `prd_audit` is green and `finish` is dispatched. | 4 | covered | "A validation-group conductor test whose group join records a negative-path `PLAN_GAP` asserts the finish validation fence's `computeAndWriteVerdict` for `prd_audit` at the same HEAD is `satisfied: true`, so `prd_audit` is green, and that `finish` is dispatched." | diff-local |
| criterion | Story 1 happy: Given a feature whose audit records a negative-path `PLAN_GAP`, when the run continues to `finish`, then the `prd_audit` provider is dispatched exactly once for that HEAD. | 3 | covered | "The same conductor test asserts the step runner is invoked for `prd_audit` exactly once for that HEAD across the whole run through `finish`." | diff-local |
| criterion | Story 1 happy: Given a complete verdict whose only non-PASS judgment is a `PLAN_GAP` carrying an engine `record` disposition, when the engine classifies the audit's gaps for routing, then it reports no blocking gap. | 2 | covered | "A classification test asserts `classifyPrdAuditGaps` returns kind `clean` for a current complete verdict whose only non-PASS judgment is a `PLAN_GAP` carrying an engine `record` disposition for the same criterion." | diff-local |
| criterion | Story 1 negative: Given a complete PRD-audit verdict with a `PLAN_GAP` on a happy-path criterion, when the `prd_audit` step completes, then the feature halts with class `plan-gap` on that first audit, the halt reason names the criterion, and `finish` is not dispatched. | 5 | covered | "A conductor test whose first `prd_audit` dispatch returns a `PLAN_GAP` on a happy-path criterion asserts the HALT class written by `writeHaltMarker` is `plan-gap`, the HALT reason names that criterion, the step runner was invoked for `prd_audit` exactly once, and `finish` is not dispatched." | diff-local |
| criterion | Story 1 negative: Given a complete verdict with a `PLAN_GAP` judgment and no recorded disposition for that criterion, when the `prd_audit` gate is scored, then the gate is unsatisfied and its reason names that criterion with grade `PLAN_GAP`. | 1 | covered | "A gate-scoring test asserts `computeAndWriteVerdict` for `prd_audit` writes `satisfied: false` for a complete verdict with a `PLAN_GAP` judgment and no recorded disposition for that criterion, with a reason from `prdAuditBlockingReason` containing that criterion id followed by `(PLAN_GAP)`." | diff-local |
| criterion | Story 1 negative: Given a complete verdict with a `PLAN_GAP` judgment on one criterion and an engine `record` disposition that names a different criterion, when the `prd_audit` gate is scored, then the gate is unsatisfied and its reason names the criterion that has no disposition. | 1 | covered | "A gate-scoring test asserts `computeAndWriteVerdict` for `prd_audit` writes `satisfied: false` for a verdict with a `PLAN_GAP` judgment on one criterion and an engine `record` disposition naming a different criterion, with a reason naming the criterion that has no disposition." | diff-local |
| criterion | Story 1 negative: Given a complete verdict with a `PLAN_GAP` judgment and a disposition for the same criterion whose decision is not `record` or whose authority is not `engine`, when the `prd_audit` gate is scored, then the gate is unsatisfied and its reason names that criterion. | 1 | covered | "A table test over a same-criterion disposition with decision `accept`, with decision `refuse`, and with decision `record` but an authority other than `engine` asserts `computeAndWriteVerdict` for `prd_audit` writes `satisfied: false` with a reason naming that criterion in each case." | diff-local |
| criterion | Story 1 negative: Given a complete verdict with a `PLAN_GAP` on a negative-path criterion and a `FIXABLE` judgment on another criterion, when the `prd_audit` step completes, then no `record` disposition is written and the gate is unsatisfied with a reason naming both criteria. | 5 | covered | "A conductor test whose `prd_audit` dispatch returns a `PLAN_GAP` on a negative-path criterion and a `FIXABLE` judgment on another criterion asserts the persisted PRD-audit verdict has no `record` disposition and the `prd_audit` gate verdict from `computeAndWriteVerdict` is `satisfied: false` with a reason naming both criteria." | diff-local |
| criterion | Story 1 negative: Given `prd_audit.halt_on_any_plan_gap` is enabled and a verdict with a `PLAN_GAP` on a negative-path criterion, when the `prd_audit` step completes, then the feature halts with class `plan-gap` and no `record` disposition is written. | 5 | covered | "A conductor test with `prd_audit.halt_on_any_plan_gap` enabled whose `prd_audit` dispatch returns a `PLAN_GAP` on a negative-path criterion asserts the HALT class written by `writeHaltMarker` is `plan-gap` and the persisted PRD-audit verdict has no `record` disposition." | diff-local |
| criterion | Story 2 happy: Given a validator that is non-green at the finish validation fence and has no kickback charge, when the fence redirects to it, then the `kickback` event from `finish` to that validator carries count 1 and the feature-level kickback ledger entry for that validator has count 1. | 6 | covered | "A conductor test with one non-green validator and no prior charge asserts the `kickback` event from `finish` to that validator carries `count` 1 and the feature-level kickback ledger entry for that validator written by `bumpKickbackGateInLedger` has `count` 1." | diff-local |
| criterion | Story 2 happy: Given the fence already re-opened a validator once and the working tree is unchanged, when the fence finds the same validator non-green again, then it redirects again and the `kickback` event carries count 2. | 6 | covered | "A conductor test in which the same validator is non-green again on an unchanged tree asserts the fence redirects to it a second time, with the step runner invoked for it a second time, and the second `kickback` event carries `count` 2." | diff-local |
| criterion | Story 2 happy: Given the fence already re-opened a validator twice and the working tree is unchanged, when the fence finds the same validator non-green a third time, then that validator is not dispatched again, `finish` is not dispatched, and the feature halts with class `needs-human`. | 7 | covered | "A conductor test with a validator non-green three times on an unchanged tree asserts the step runner is invoked for that validator exactly twice, the publication coordinator's `advance` is never called, and the HALT class written by the fence's exhausted branch is `needs-human`." | diff-local |
| criterion | Story 2 happy: Given the fence halts at the cap, when the halt is written, then its reason names the validator, the number of re-opens, the cap of 2, and the last fence reason. | 7 | covered | "The same conductor test asserts the HALT reason written by the fence's exhausted branch names the validator, the number of re-opens, `cap 2`, and the last fence reason text." | diff-local |
| criterion | Story 2 happy: Given the fence re-opened a validator once and the conductor process is then replaced by a daemon re-dispatch with the working tree unchanged, when the fence finds the same validator non-green, then the `kickback` event carries count 2. | 6 | covered | "A conductor test that runs one fence re-open, then constructs a new `Conductor` over the same worktree with the tree unchanged, asserts the second run's `kickback` event from `finish` to that validator carries `count` 2." | diff-local |
| criterion | Story 2 happy: Given the fence re-opened a validator and the working tree then changed, when the fence finds the same validator non-green again, then the `kickback` event carries count 1 and the feature does not halt. | 6 | covered | "A conductor test in which the tree hash changes between two fence re-opens of the same validator asserts the second `kickback` event carries `count` 1 and no HALT file is written." | diff-local |
| criterion | Story 2 negative: Given two validators are non-green at the finish validation fence, when the fence redirects, then only the earliest non-green validator's ledger entry is charged and the other validator's ledger entry is unchanged. | 8 | covered | "A conductor test with two non-green validators asserts the kickback ledger entry for the earliest one has `count` 1 after the fence redirect and the other validator's ledger entry is byte-identical to its state before the fence ran." | diff-local |
| criterion | Story 2 negative: Given every applicable validator is green at the finish validation fence, when the fence runs, then no kickback ledger entry is charged, no `kickback` event is emitted, and `finish` is dispatched. | 8 | covered | "A conductor test with every applicable validator green asserts the kickback ledger is byte-identical before and after the fence, no `kickback` event is emitted, and the publication coordinator's `advance` is called." | diff-local |
| criterion | Story 2 negative: Given the fence halts at the cap, when the run ends, then no `kickback` event is emitted for the refused third re-open. | 7 | covered | "The same conductor test asserts exactly two `kickback` events from `finish` to that validator were emitted, so none is emitted for the refused third re-open." | diff-local |
| criterion | Story 2 negative: Given a kickback ledger that is present but unreadable, when the fence finds a validator non-green, then that validator is not dispatched, `finish` is not dispatched, and the run stops with an error naming the kickback ledger. | 9 | covered | "A conductor test with a present but unparseable kickback ledger and one non-green validator asserts the step runner is never invoked for that validator and the publication coordinator's `advance` is never called." | diff-local |
| criterion | Story 2 negative: Given a `prd_audit` ledger entry with a recorded remediation lap count, when the fence charges a re-open of `prd_audit`, then that entry's remediation lap count is unchanged. | 8 | covered | "A conductor test seeding the `prd_audit` ledger entry with `laps` 1 asserts that after the fence charges a re-open of `prd_audit` through `bumpKickbackGateInLedger` the entry's `laps` is still 1." | diff-local |
| criterion | Story 2 negative: Given a `finish` publication retry that kicks back to `build`, when it consumes kickback budget, then it charges the `finish` ledger entry as before and no validator's ledger entry is charged. | 8 | covered | "A conductor test driving a `finish` publication `retry_build` asserts the `finish` ledger entry's `count` rises by 1 and no validator's ledger entry is created or changed." | diff-local |

## Notes

- **outcome-1 is a deliberate deviation (gap id `outcome-1`).** The intake asked that every
  `PLAN_GAP` halt on its first occurrence. That already holds on main for a happy-path
  criterion, and Story 1's first negative path pins it. For a negative or edge criterion the
  operator chose on 2026-12-13 to keep the approved record-and-ship policy, so that part of the
  outcome is not delivered. The waiver in
  `.docs/coherence-waivers/finish-phase-validator-re-opens-prd-audit-indefini.md` records the
  decision as the outcome's disposition.
- **outcome-2** is met twice over: Story 1 removes the cause of the reported loop, and Story 2
  bounds any finish-fence re-open at two per unchanged tree, then halts.
- **outcome-3** is met at the event: the terminal renderer already prints the `kickback`
  event's `count` as the multiplier, so a truthful count is a truthful log line.
- No ADR is in this spec's change set, so there is no `adr` row class and the plan carries no
  Architecture Obligation Coverage table.

## Achievability (§4g)

Every criterion row was judged from the cited task's `Done when` checks alone.

- Story 1's gate-scoring criteria are asserted through `computeAndWriteVerdict`, the function
  the step loop and the finish fence both call, not through the settlement helper alone.
- Criteria that say the feature halts, continues, or dispatches `finish` are asserted through a
  conductor run (Tasks 3 to 9).
- The unreadable-ledger criterion cites Task 9; its two checks together assert that the
  validator is not dispatched, `finish` is not dispatched, and the run stops with an error
  naming the kickback ledger.
- The daemon re-dispatch criterion is represented by a second `Conductor` instance over the
  same worktree, which is what a re-dispatch is to the durable ledger.
- No row is `fail`.
