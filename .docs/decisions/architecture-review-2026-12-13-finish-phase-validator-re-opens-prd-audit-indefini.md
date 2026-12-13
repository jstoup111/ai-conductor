# Architecture Review: every PLAN_GAP halts, and finish-fence re-opens are capped
**Date:** 2026-12-13
**Inputs reviewed:**
- the technical intent for jstoup111/ai-conductor#3326 and the operator's decision of 2026-12-13 ("every plan gap should halt");
- `.docs/track/finish-phase-validator-re-opens-prd-audit-indefini.md` (binding scope boundary);
- the diagram `.docs/architecture/finish-phase-validator-re-opens-prd-audit-indefini.md`;
- the governing ADRs listed under Alignment.

**Mode:** lightweight (tier M): Feasibility and Alignment only.
**Verdict:** APPROVED WITH CONDITIONS

## Feasibility

| Check | Assessment |
|---|---|
| Stack compatibility | TypeScript engine changes only. No new package, service, or provider capability. |
| Prerequisites | Sequencing only: open specs #3746 (spec PR #3775) and #2204 amend other decisions of the same ADR. This spec is declared blocked by both. Neither changes the code this design touches. |
| Integration surface | `conductor.ts`: `routeCurrentPrdAuditPlanGaps` loses its story-section test and its record branch, and the `step.name === 'finish'` fence branch gains the `consumeKickbackBudget` call the `finish` publication retry already makes. `prd-audit-routing.ts`: `prdAuditHaltsOnAnyPlanGap` and `criterionStorySection` lose their only caller and are deleted. `config.ts`: the key moves from validated setting to retired key. `artifacts.ts` and `kickback-ledger.ts` are used as they are. |
| Data implications | No schema change. The verdict's `recordedDispositions` field stays, still used for `OVER_SCOPE`; the engine stops writing `PLAN_GAP` `record` entries into it, and a verdict already on disk that holds one still reads. The fence starts writing a ledger entry it previously never wrote. |
| Performance risk | One ledger read-modify-write per fence re-open. It removes unbounded provider dispatches. |
| Worktree isolation | Verdict and ledger live under the per-worktree `.pipeline/`. |

## Alignment

- **`adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback` decision 7: amended.** It
  said a negative or edge criterion `PLAN_GAP` is recorded and ships unless configuration
  requires a halt. The amendment note under decision 7 makes every `PLAN_GAP` halt `plan-gap`
  and retires the setting. Decisions 1-6 and 8 are unchanged; decision 8 keeps governing
  recorded `OVER_SCOPE` dispositions. Open spec PR #3775 (#3746) adds a note to the
  bounded-kickback decision and the #2204 spec adds notes to the grades and scope-as-intent
  decisions. All three amendments are separate notes under different decisions, so they
  reconcile by keeping every note; this spec lands after both.
- **Requirement and stories on main that stated the removed behaviour: amended.** FR-14 of the
  `build-review-re-judges-what-the-plan-architecture-` requirements, Story 11 of its stories,
  and two criteria of `prd-audit-receives-bounded-inputs-and-returns-vali` stories are
  corrected in the conflict check.
- **`adr-2026-08-16-restore-the-current-head-publication-fence` D5: applied, not amended.** D5
  states the fence redirect is "already bounded by `MAX_KICKBACKS_PER_GATE` through the durable
  ledger" and that "exhaustion already halts `needs-human` naming the gate and lap count". The
  code never made that ledger call. This design makes D5 true.
- **`adr-2026-07-26-cross-dispatch-kickback-livelock-bound` D1-D4: applied, not amended.** The
  fence charge uses the durable ledger (D1), the tree-hash progress witness (D2), a budget keyed
  on the tree and never on reason text (D3), and a `needs-human` cap halt naming gate and reason
  (D4).
- **`adr-2026-07-26-rebase-tail-current-branch-before-publication` decisions 3-5: applied.** The
  fence still marks only non-green members stale and emits one `kickback` to the earliest one.
- **Retired configuration: existing pattern.** `config.ts` already keeps retired keys loadable,
  ignores them, and reports each through the `config_deprecated_key` event, because a feature
  branch cut before a retirement still carries the key and is validated by the current engine.
  The key is harness configuration, not the `settings.json` schema, so no migration block is
  owed.
- **Event spine: compliant, no new channel.** The re-open is reported by the existing `kickback`
  event with a truthful `count`, the cap halt by the existing loop-halt event, and the retired
  key by the existing `config_deprecated_key` event.
- **Machinery over prompt discipline.** All changes are engine checks. No skill or prompt text
  changes; the reviewer still grades `PLAN_GAP` exactly as before.
- **Removal over patching.** The record branch and its two helpers are deleted, not left behind
  a flag.
- **Diagram accuracy.** The diagram matches this design.

### Design decisions settled by this review

1. **Every `PLAN_GAP` halts.** When the current complete verdict holds one or more `PLAN_GAP`
   criterion judgments, the route returns the `plan-gap` halt naming every such criterion. The
   story section of the criterion is no longer consulted.
2. **Nothing is recorded as shippable.** The route no longer writes a `record` disposition for
   a `PLAN_GAP`, on the serial path or at the validation-group join. A `PLAN_GAP` beside another
   blocking grade halts `plan-gap` too: the plan gap needs the operator whatever else is open.
3. **Old recorded verdicts do not ship.** A verdict already on disk with a `PLAN_GAP` `record`
   disposition gets no credit for it: the gate predicate is unchanged and still blocks, the
   fence re-opens the audit once, and the fresh audit halts `plan-gap` if the gap is still there.
4. **The setting is retired, not rejected.** `prd_audit.halt_on_any_plan_gap` with either
   boolean value loads without error, has no effect, produces the retired-and-ignored warning,
   and is reported once as a deprecated key citing the amended ADR. The engine no longer reads
   it, and it leaves the configuration type and defaults.
5. **The fence charges the validator it redirects to.** Before redirecting, the fence consumes
   kickback budget keyed on the earliest non-green validator, in the feature-level ledger, with
   the current tree hash, the resolved-task count, and the fence reason. Other non-green members
   are marked stale as today and are not charged. A green fence charges nothing.
6. **The event tells the truth.** The `kickback` event's `count` is the ledger entry's count
   after the charge.
7. **Exhaustion halts, it does not redirect.** When the charge reports the budget exhausted
   (a third re-open of the same validator on an unchanged tree), the fence does not redirect
   and does not dispatch `finish`. It halts `needs-human` with a reason naming the validator,
   the number of re-opens, the cap, and the last fence reason, through the existing halt path.
8. **Recovery is the existing one.** A changed tree restarts the count. No new operator lever,
   counter, or configuration key is introduced.
9. **Remediation allowances are separate.** The charge moves the entry's `count` only. It does
   not consume the `laps` allowance that bounds PRD-audit and as-built remediation.

## Wiring Surface

| New or changed production surface | Called from in production |
|---|---|
| `routeCurrentPrdAuditPlanGaps` halting on every `PLAN_GAP` | `routeCurrentPrdAudit`, called by the serial step loop after a `prd_audit` dispatch and by the validation-group join |
| Retired-key handling for `prd_audit.halt_on_any_plan_gap` | The configuration loader in `config.ts`, on every engine start |
| Fence budget charge, counted event, and cap halt | The existing `step.name === 'finish'` fence branch of the conductor step loop |

Advisory overlap scan: `conductor.ts` is shared with most open spec and feature branches. Open
PR #3373 adds an attribution argument to the two `plan-gap` halt calls, which this design does
not edit. No open branch edits `routeCurrentPrdAuditPlanGaps`, the fence branch, or the
`prd_audit` configuration block.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | If wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | The incident's criterion S8.5 was a negative-path criterion, so the record route is what let the audit complete with an unsatisfied gate. The incident files are the external reporter's and were not read; at v1.6.0 no other route completes `prd_audit` with a `PLAN_GAP`. | inferred | 85% | no | The loop in that incident had a second cause this spec does not remove; the fence cap still bounds it at two re-opens. | n/a |
| A2 | Nothing treats the ledger entry's `count` as a remediation allowance, so charging `count` for `prd_audit` or `architecture_review_as_built` does not shorten their remediation budget. Read in `conductor.ts` (`refusalReworkAllowanceBlocker`) and `kickback-ledger.ts` (`bumpKickbackGate`). | inferred | 80% | no | A fence re-open would consume a remediation lap; Story 2's separation criterion fails in BUILD and the charge moves to a fence-specific key. | n/a |
| A3 | `criterionStorySection` and `prdAuditHaltsOnAnyPlanGap` have no caller other than `routeCurrentPrdAuditPlanGaps`. Searched `src/conductor/src` for both names. | verified | 95% | no | A surviving caller keeps the helper; only the route's use is removed. | n/a |

## Risks

| Risk | Type | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| More operator halts: plan gaps on edge criteria that used to ship now stop the feature | Technical | High | Medium | Intended and operator-chosen. The halt names each criterion so the operator can amend the story or plan. |
| An in-flight feature holding a recorded `PLAN_GAP` verdict halts after upgrade | Technical | Low | Low | Intended (decision 3). It costs one re-audit, charged to the fence budget. |
| A legitimate repeated fence re-open halts a converging feature | Technical | Low | Medium | The count restarts whenever the tree changes, and two re-opens of an unchanged tree are allowed. |
| Clearing the cap halt without changing anything halts again at once | Technical | Medium | Low | Intended: it costs no dispatch. The halt reason names the validator and reason. |
| The ADR amendment collides with #3746 or #2204 at merge | Integration | Medium | Low | One self-contained note under decision 7; the other specs' notes sit under other decisions. This spec is blocked by both and is reconciled by merging main and keeping every note. |

## ADRs Created

None. The policy change is an amendment to decision 7 of the existing PRD-audit ADR; the fence
bound is already decided by the publication-fence and kickback-bound ADRs.

## Conditions

1. No path writes a `record` disposition for a `PLAN_GAP`, and no `PLAN_GAP` verdict reaches
   `finish`.
2. A configuration carrying the retired key never fails to load because of it.
3. The fence never redirects without first charging the ledger, and never dispatches a
   validator after the charge reports exhaustion.
4. No new event type, counter, configuration key, or ledger field.
5. The as-built review's `PLAN_GAP` verdict and `OVER_SCOPE` recording are untouched.
