# Architecture Review: a recorded PLAN_GAP satisfies prd_audit, and finish-fence re-opens are capped
**Date:** 2026-12-13
**Inputs reviewed:**
- the technical intent for jstoup111/ai-conductor#3326 and the operator's approach decision of 2026-12-13;
- `.docs/track/finish-phase-validator-re-opens-prd-audit-indefini.md` (binding scope boundary);
- the diagram `.docs/architecture/finish-phase-validator-re-opens-prd-audit-indefini.md`;
- the governing ADRs listed under Alignment.

**Mode:** lightweight (tier M): Feasibility and Alignment only.
**Verdict:** APPROVED WITH CONDITIONS

## Feasibility

| Check | Assessment |
|---|---|
| Stack compatibility | TypeScript engine changes only. No new package, service, or provider capability. |
| Prerequisites | None. |
| Integration surface | Two engine modules. `artifacts.ts`: `prdAuditBlockingFindings` (used by the `prd_audit` completion predicate and by stale-evidence preservation) and `classifyPrdAuditGaps`. `conductor.ts`: the `step.name === 'finish'` fence branch, which gains the same `consumeKickbackBudget` call the `finish` publication retry already makes a few hundred lines below it. `kickback-ledger.ts` is used as is. |
| Data implications | None new. The verdict's `recordedDispositions` field and the ledger's per-gate entry already exist; the fence starts writing an entry it previously never wrote. No schema, envelope, or migration change. |
| Performance risk | One ledger read-modify-write per fence re-open. It removes unbounded provider dispatches. |
| Worktree isolation | Both stores live under the per-worktree `.pipeline/`. |

## Alignment

- **`adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback` decision 7: applied, not
  amended.** It says a negative or edge criterion `PLAN_GAP` is "recorded in the verdict and the
  shipped record, ships, unless configuration requires a halt". The route already records it;
  the gate predicate contradicts it by still blocking. This design makes the gate agree.
  Decision 8 (as amended by #2521) keeps recorded dispositions distinct from the reviewer's
  judgment and engine-owned; the design reads the engine's own disposition and never the report
  text, so it stays inside that rule. Three in-flight specs amend this ADR (#2204, #2429, and
  spec PR #3775); this design does not touch the file, so there is no ADR overlap.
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
- **Event spine: compliant, no new channel.** The re-open is reported by the existing `kickback`
  event with a truthful `count`, and the cap halt by the existing loop-halt event. The ledger is
  durable state read by name, not an occurrence log.
- **Machinery over prompt discipline.** Both corrections are engine checks. No skill or prompt
  text changes.
- **Judgement boundary.** Whether a criterion is a plan gap stays the reviewer's judgement; the
  policy outcome stays the route's. The gate only reads the recorded result.
- **Diagram accuracy.** The diagram matches this design.

### Design decisions settled by this review

1. **One settled case is added.** A criterion judgment graded `PLAN_GAP` is settled when the
   same verdict's `recordedDispositions` holds an entry with that criterion id, grade
   `PLAN_GAP`, decision `record`, and authority `engine`. Any other `PLAN_GAP` still blocks.
2. **The gate does not re-derive the policy.** Story-section lookup and the
   `prd_audit.halt_on_any_plan_gap` setting stay in the route. The route writes a `record`
   disposition only when the policy allowed it at audit time, and only when no other grade
   blocks, so reading the disposition is sufficient. A fresh audit starts with no dispositions.
3. **One rule, every reader.** `prdAuditBlockingFindings` owns the rule; `classifyPrdAuditGaps`
   applies the same rule instead of its own grade filter, so a recorded finding is never
   reported as a blocking gap by one reader and settled by another.
4. **The fence charges the validator it redirects to.** Before redirecting, the fence consumes
   kickback budget keyed on the earliest non-green validator, in the feature-level ledger, with
   the current tree hash, the resolved-task count, and the fence reason. Other non-green members
   are marked stale as today and are not charged. A green fence charges nothing.
5. **The event tells the truth.** The `kickback` event's `count` is the ledger entry's count
   after the charge.
6. **Exhaustion halts, it does not redirect.** When the charge reports the budget exhausted
   (a third re-open of the same validator on an unchanged tree), the fence does not redirect
   and does not dispatch `finish`. It halts `needs-human` with a reason naming the validator,
   the number of re-opens, the cap, and the last fence reason, through the existing halt path.
7. **Recovery is the existing one.** A changed tree restarts the count. No new operator lever,
   counter, or configuration key is introduced.
8. **Remediation allowances are separate.** The charge moves the entry's `count` only. It does
   not consume the `laps` allowance that bounds PRD-audit and as-built remediation.

## Wiring Surface

| New or changed production surface | Called from in production |
|---|---|
| Recorded-`PLAN_GAP` settlement in `prdAuditBlockingFindings` | The `prd_audit` completion predicate and stale-evidence preservation in `artifacts.ts`, both reached by `computeAndWriteVerdict` from the step loop and from `nonGreenFinishValidators` |
| The same rule in `classifyPrdAuditGaps` | Its existing callers in the conductor's PRD-audit routing |
| Fence budget charge, counted event, and cap halt | The existing `step.name === 'finish'` fence branch of the conductor step loop |

Advisory overlap scan: `conductor.ts` is shared with most open spec and feature branches. Open
PR #3373 adds an attribution argument to the two `plan-gap` halt calls, which this design does
not edit. No open branch edits the fence branch, `prdAuditBlockingFindings`, or
`classifyPrdAuditGaps`.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | If wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | The incident's criterion S8.5 was a negative-path criterion, so the record route is what let the audit complete with an unsatisfied gate. The incident files are the external reporter's and were not read; at v1.6.0 no other route completes `prd_audit` with a `PLAN_GAP`. | inferred | 85% | no | The loop in that incident had a second cause this spec does not remove; the fence cap still bounds it at two re-opens. | n/a |
| A2 | No reader other than the PRD-audit remediation allowance reads the ledger entry's `laps`, and nothing treats the entry's `count` as a remediation allowance, so charging `count` for `prd_audit` or `architecture_review_as_built` does not shorten their remediation budget. Read in `conductor.ts` (`refusalReworkAllowanceBlocker`) and `kickback-ledger.ts` (`bumpKickbackGate`). | inferred | 80% | no | A fence re-open would consume a remediation lap; Story 2's separation criterion fails in BUILD and the charge moves to a fence-specific key. | n/a |

## Risks

| Risk | Type | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| A stale or foreign `record` disposition settles a real gap | Data | Low | High | Dispositions are written only by the engine, into the same verdict as the judgment, and every fresh audit starts with none. The rule requires matching criterion, grade, decision, and authority. |
| A legitimate repeated fence re-open halts a converging feature | Technical | Low | Medium | The count restarts whenever the tree changes, and two re-opens of an unchanged tree are allowed. A validator that fails three times on the same tree has shown it cannot converge. |
| Clearing the cap halt without changing anything halts again at once | Technical | Medium | Low | Intended: it costs no dispatch. The halt reason names the validator and reason so the operator knows what to change. |
| The fence charge shares a ledger entry with other kickbacks into the same validator | Technical | Low | Low | That is the existing per-gate meaning of the entry: re-opens of this gate without tree progress. |

## ADRs Created

None. Every structural decision here is already made by the three ADRs above; this review
records how the code is brought into line with them.

## Conditions

1. The policy in `routeCurrentPrdAuditPlanGaps` is not edited, and a happy-path `PLAN_GAP` still
   halts `plan-gap` on its first audit.
2. The gate settles a `PLAN_GAP` only from an engine `record` disposition in the same verdict.
3. The fence never redirects without first charging the ledger, and never dispatches a
   validator after the charge reports exhaustion.
4. No new event type, counter, configuration key, or ledger field.
