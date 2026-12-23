# Implementation Plan: One extra attempt for verified repair progress

**Date:** 2026-12-12
**Design:** .docs/specs/2026-12-12-allow-one-extra-repair-attempt-when-verified-fixes.md
**Stories:** .docs/stories/allow-one-extra-repair-attempt-when-verified-fixes.md
**Conflict check:** Clean as of 2026-12-12 (.docs/conflicts/2026-12-12-allow-one-extra-repair-attempt-when-verified-fixes.md)

## Summary

Deliver #3746 in one PR with 18 tasks. PRD audit and as-built review share one optional extension for the entire feature. Ordinary work, build review and recovery after a halt retain their existing rules.

## Technical Approach

- Project permission comes only from the main checkout, even for a linked worktree. Review and settlement use the same authority. Feature evidence and metering stay in the worktree. The proposed verified_repair_extension block accepts enabled and an optional threshold_usd. A threshold alone confers no permission. The threshold governs the decision to start the extra repair. It cannot interrupt work. Measure recorded feature cost including failed attempts via computeCostRollup. The operator accepted that final cost can exceed the threshold.
- Start from the exact prior settled repair. For each gate retain its feature identity, repair identity, source revision, outstanding findings and governing references. Across revisions require the new comparison to target that baseline and the current reviewed work, with no intervening unrelated repair. Bind judgments before remediation changes the plan. Preserve authorization through the existing pending work identity and routed allocation. Refuse stale or unrelated comparisons without denying ordinary work. Never infer closure from the task list.
- An opted-in reviewer receives a bounded previous set and the current evidence in the normal review call. Return typed dispositions linked to prior references and current rows, with evidence for closures. Use the existing strict shape for projects without comparison context. For comparison calls use a separately versioned enriched shape, validate the underlying ordinary verdict independently and persist the validated comparison alongside it. Do not turn missing comparison data into a failed ordinary verdict. Keep actual finding and case authority unchanged. A live blocker must trace to a still-open original defect. A missing, duplicated or uncertain mapping prevents the exception.
- At the serial or joined decision, require all remaining work to be authorized and a verified closure for each exhausted gate. Treat an eligible mixed repair as one settlement. Refusal rework still stops at exhausted admission. The normal no-op, scope, budget, verification and taskless limits stand. Keep the single writer at the join. Any eligibility preview remains provisional.
- On the feature lease, reconcile receipts before checking the grant. Apply ordinary caps first, including live raises. If only laps block, require a single additional lap at most per exhausted participant and the feature grant unused. Recheck current policy, bounds and the immutable request proof. Check recorded dollars only when configured. A denial preserves pending work, leaves the grant unused and follows ordinary operator recovery. A grant records actual lap consumption without raising any cap. A later manual increase still adds to the ordinary limit. A consumed grant stays consumed across recovery, adjustments and gate changes.
- The flat path commits once with pending repair settlement. The routed path commits at first-host receipt settlement, then projects to the feature ledger. Recovery uses that same identity. Child-specific work orders remain child-local. A grant holds its own evidence and remains unverified until fresh verification of that repair. Persist the first matching complete result. Closed original defects plus new blockers mean partial progress with those blockers visible. Only a normal pass is a pass. Until sufficient evidence arrives show unverified. Ordinary verification controls advancement.
- Verified in source (100%) at the spec base: the two review schemas enter through step-runners, the ledger lease serializes flat updates, routed receipt reconciliation precedes dispatch, and the existing feature cost rollup counts incomplete records. The eligibility and result contracts above are proposed changes. No new telemetry channel or provider-specific dependency is needed.

For every ledger access in tasks 4, 5, 8, 9 and 12–14 reuse the Task 2 accessor or an already leased ledger snapshot. Avoid nested lease acquisition. If a new direct read or update is necessary, its owning task must include src/conductor/test/engine/child-region-access-audit.test.ts, classify that specific call as whole-feature-only and adjust its exact per-file count without relaxing the audit.

## Prerequisites

The approved feature decision, accepted stories and resolved conflict report govern scope. Use ordinary scoped RED/GREEN. Each task owns its named checks and files. Replace external providers at the existing adapter seam. For orchestration fixtures pre-resolve unrelated steps, supply fresh evidence for participating gates including the manual-test sibling, and bound execution at the specified dispatch or verdict. Await cleanup. Use temporary worktrees only where persistence or local Git is the subject. The checks below are behavioral. Do not test instruction text by matching strings.

## Tasks

### Task 1: Resolve project authorization and threshold
**Story:** Story 1, Story 10
**Type:** infrastructure

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Use the project configuration validation and resolution paths alongside stacked_prs. Add verified_repair_extension with enabled and optional threshold_usd. In verified-repair-policy.ts follow resolveCascadeAllowanceForWorktree for main-checkout ownership, but use resolveMainRepoRootStrict and loadConfig(mainRoot) to avoid fallback to a linked checkout. Deny a grant on unresolved authority. Register the block and both leaves against this runtime consumer in config-consumer-registry.ts and supply the inactive block and accepted keys in the project config template. Do not let user defaults opt a project in. Threshold alone never enables grants.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] The project policy reader takes permission and threshold only from the resolved main checkout, ignores a conflicting worktree or user setting and denies permission when resolution fails. Config consumer registry and template checks cover the block and both keys.
- [test] loadConfig accepts explicit enablement with or without a finite nonnegative dollar amount, including zero. Missing and disabled projects resolve to no permission.
- [test] Configuration validation rejects nonboolean permission, unknown properties and negative, nonfinite or nonnumeric thresholds with the offending path.

**Files likely touched:**
- src/conductor/src/types/config.ts
- src/conductor/src/engine/config.ts
- src/conductor/src/engine/verified-repair-policy.ts
- src/conductor/test/engine/config-consumer-registry.ts
- templates/project-config.yml.template
- src/conductor/test/engine/config.test.ts

**Dependencies:** none

### Task 2: Bind the previous repair to its feature and gate
**Story:** Story 3, Story 6.1
**Type:** infrastructure

**Steps:**
1. Write focused unit tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Extend the strict ledger reader and writer with optional versioned previous repair evidence by gate and a separate feature grant. Carry feature identity, repair identity, reviewed revision, original references and summaries, and gate provenance. Keep the immutable grant independent of rolling baselines and preserve it during adjustments and child writes. Use the existing malformed ledger result for invalid grant state. Centralize the baseline read in a feature-scoped accessor in kickback-ledger.ts. Classify its readKickbackLedger call as whole-feature-only by stable operation identity in child-region-access-audit.test.ts and update EXPECTED_ACCESS_COUNTS for that file and operation. Keep the audit strict for unrelated calls.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] The child-region access audit accounts for the feature baseline reader, classifies its access as whole-feature-only and still rejects an additional unclassified ledger read.
- [test] A feature ledger round trip retains the complete prior repair and independent grant across gate updates, operator adjustments and child writes. A legacy ledger has no qualifying evidence.
- [test] The ledger reader flags malformed grant or outcome ownership as unreadable instead of returning a fresh allowance.

**Files likely touched:**
- src/conductor/src/engine/kickback-ledger.ts
- src/conductor/src/engine/verified-repair.ts
- src/conductor/test/engine/verified-repair-ledger.test.ts
- src/conductor/test/engine/child-region-access-audit.test.ts

**Dependencies:** none

### Task 3: Validate the reviewer’s comparison
**Story:** Story 3, Story 4
**Type:** negative-path

**Steps:**
1. Write focused unit tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Define a shared typed comparison with evidence per prior reference and current finding links. Distinguish closed, still open, reopened, new and uncertain. Supply engine-owned identities and match references against the complete gate inputs. Reject invalid evidence for eligibility independently of ordinary finding routing. Use substantive reviewer links, never lexical similarity.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] The comparison validator counts only A closed with current evidence and treats renamed B linked to its original defect as the sole outstanding repair target.
- [test] The eligibility evaluator denies the extension when A disappeared and its task completed without closure evidence, even with fewer current findings.
- [test] The evaluator refuses an extension for a closure from an earlier revision, a different repair or a different feature.
- [test] Omitted, contradictory and duplicate dispositions each return operator review at exhaustion with no further repair authorized.

**Files likely touched:**
- src/conductor/src/engine/verified-repair.ts
- src/conductor/test/engine/verified-repair-comparison.test.ts

**Dependencies:** Task 2

### Task 4: Carry comparisons through PRD audit
**Story:** Story 3, Story 4
**Type:** infrastructure

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Use the PRD audit path in step-runners. Use the main-checkout policy reader to select the comparison path and Task 2’s shared accessor for baseline reads. Project the preceding settled repair for this gate, keeping all prior references within the projection bound or marking evidence unavailable. Extend the native schema and rendered shape together for opted-in comparison and outstanding grant verification. Update managed review instructions and validatePrdAuditJudgment. Bind provider-local current rows to canonical findings after validation. Preserve legacy envelopes without invented evidence.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] Through a fake provider at the normal PRD audit entry, one review receives the prior blocker set, returns a typed comparison and persists it with the current verdict and engine identity.
- [test] The PRD audit verdict reader preserves ordinary results without optional evidence. An oversized prior set, unknown reference or missing comparison yields no extension proof. Individual closures cannot turn a blocked result into approval.

**Files likely touched:**
- src/conductor/src/engine/prd-audit-projection.ts
- src/conductor/src/engine/prd-audit-contract.ts
- src/conductor/src/engine/prd-audit-verdict-store.ts
- src/conductor/src/engine/step-runners.ts
- skills/prd-audit/SKILL.md
- src/conductor/test/engine/prd-audit-contract-progress.test.ts

**Dependencies:** Task 1, Task 3

### Task 5: Carry comparisons through as-built review
**Story:** Story 3, Story 4
**Type:** infrastructure

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Use the as-built review path in step-runners. Use the main-checkout policy reader to select the comparison path and Task 2’s shared accessor for baseline reads. Project the preceding settled repair for this gate, keeping all prior references within the projection bound or marking evidence unavailable. Extend the native schema and rendered shape together for opted-in comparison and outstanding grant verification. Update managed review instructions and validateAsBuiltVerdict. Bind provider-local current rows to canonical findings after validation. Preserve legacy envelopes without invented evidence.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] Through a fake provider at the normal as-built review entry, one review receives the prior blocker set, returns a typed comparison and persists it with the current verdict and engine identity.
- [test] The as-built review verdict reader preserves ordinary results without optional evidence. An oversized prior set, unknown reference or missing comparison yields no extension proof. Individual closures cannot turn a blocked result into approval.

**Files likely touched:**
- src/conductor/src/engine/as-built-projection.ts
- src/conductor/src/engine/as-built-contract.ts
- src/conductor/src/engine/as-built-verdict-store.ts
- src/conductor/src/engine/step-runners.ts
- skills/architecture-review/SKILL.md
- src/conductor/test/engine/as-built-contract-progress.test.ts

**Dependencies:** Task 1, Task 3

### Task 6: Evaluate the entire proposed repair
**Story:** Story 4, Story 2, Story 6
**Type:** happy-path

**Steps:**
1. Write focused unit tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Use the effective per-gate limits supplied by pendingRepairSettlementBudgets. Classify the whole charge vector before selecting a single exception. Require one fresh closure per exhausted gate, every remaining blocker known and authorized across participating reviews, positive repair work and no charge more than one beyond the limit. Keep the existing refusal and no-op guards independent.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] The admission decision authorizes one extra repair containing exactly B and C together after A closes and both remaining defects are known and authorized.
- [test] A new or reopened blocker in either review returns an operator stop without using the extension even when A closed.
- [test] Renaming or narrowing both defects without a closure returns exhaustion and authorizes zero extra repairs.
- [test] The joined admission decision rejects both parts when both gates are exhausted and only one verifies closure. Neither starts and the grant stays unused.

**Files likely touched:**
- src/conductor/src/engine/remediation-caps.ts
- src/conductor/src/engine/verified-repair.ts
- src/conductor/test/engine/verified-repair-eligibility.test.ts

**Dependencies:** Task 3

### Task 7: Read cumulative cost only for a proposed exception
**Story:** Story 10
**Type:** infrastructure

**Steps:**
1. Write focused unit tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Call computeCostRollup at the feature worktree root without child filtering. Bind a byte count and SHA-256 of the complete canonical event prefix to the ordinary settled repair baseline, including on routed receipts. Under the lease verify the previous prefix before advancing it. Carry a broken chain forward as unavailable. Do not restart evidence at zero after a prior settlement with missing proof. Use the same history snapshot for comparison and rollup or reject a changed read. The checkpoint validates continuity only, never stores a second cost total. Use the existing dispatch meter including failed attempts. Reject missing dispatches, read errors, unmetered or cost-unmetered records and invalid totals. Compare finite recorded dollars strictly below threshold without display rounding. Never estimate future usage or introduce a second meter.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] The continuity check rejects a replaced or shortened prefix even after subsequent metered entries and accepts an unchanged prefix with appended events. A broken chain cannot become complete on the next ordinary settlement.
- [test] The cost decision accepts measured zero and $9.99 at $10, refuses equality and higher amounts, and refuses zero observed dispatches, invalid totals and either incomplete metering state.
- [test] With threshold omitted the cost decision does not read the history. A threshold of zero denies every measured total.

**Files likely touched:**
- src/conductor/src/engine/verified-repair-cost.ts
- src/conductor/test/engine/verified-repair-cost.test.ts

**Dependencies:** Task 1

### Task 8: Bind admitted work to review evidence
**Story:** Story 2, Story 3, Story 4
**Type:** infrastructure

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Use the main-checkout policy reader for comparison eligibility at review dispatch. At planRemediation and the serial and joined routes, freeze the exact actionable findings and typed comparisons with pendingRepair or the audit receipt. Carry the current review identity, parent repair, inspected revision, task bindings and gate charges through existing-task, append and combined routes. Use existing sealed evidence at dispatch to reject stale or substituted work. Derive a baseline from every opted-in settled ordinary repair for the next review. A pass bypasses admission. Preserve child-local task evidence while keeping feature identity global.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] The conductor advances on a passing review with all three defects fixed, without creating or spending an extension.
- [test] Serial and joined admission persist the complete current defect set, comparison and exact planned tasks with both flat pending work and routed audit receipts. Neither planning path spends a grant.
- [test] The admission reader rejects a substituted task set, stale verdict or unrelated repair as extension evidence.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/kickback-ledger.ts
- src/conductor/src/engine/routing/round-admission.ts
- src/conductor/src/engine/routing/route-types.ts
- src/conductor/src/engine/verified-repair.ts
- src/conductor/test/engine/verified-repair-admission.test.ts

**Dependencies:** Task 4, Task 5, Task 6

### Task 9: Charge pending repairs at BUILD dispatch
**Story:** Story 1, Story 2, Story 5
**Type:** happy-path

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Pass the policy reader and review bindings through settleBuildPendingRepair. Invoke the reader within the lease immediately before an exception, including resume. Retain the event prefix checkpoint with each opted-in ordinary baseline, including when no threshold applies. A missing checkpoint affects only a threshold-dependent exception. Keep process counters from masking an eligible candidate in serial and joined routes, without granting extra planning retries. Within settlePendingRepair re-read effective limits under the feature lease. On ordinary settlement retain the baseline. For an eligible exception persist the immutable grant and outstanding work with normal lap and growth charges in the same update. Leave cap values unchanged. Test each gate alone through bounded conductor dispatch, including the independent no-op stop before charging.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] With advance authorization and verified progress at exhaustion, Conductor dispatches one extra BUILD repair without a manual raise.
- [test] With either PRD audit or as-built first, the dispatch transition admits exactly one extra attempt for the third defect after verifying the other two closed.
- [test] When an operator raise leaves one ordinary lap, settlement consumes that ordinary attempt and keeps the extension available.
- [test] The independent no-op guard still stops dispatch without charging the requested extension.
- [test] Within scope, spend and growth limits, settlement applies the ordinary lap and growth charges without increasing any limit.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/kickback-ledger.ts
- src/conductor/src/engine/remediation-caps.ts
- src/conductor/src/engine/verified-repair.ts
- src/conductor/test/engine/verified-repair-dispatch.test.ts

**Dependencies:** Task 7, Task 8

### Task 10: Reject unauthorized and independently blocked repairs
**Story:** Story 1, Story 2, Story 4, Story 5
**Type:** negative-path

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Use distinct main and feature roots in the withdrawal fixture. Disable authorization on main after planning while the feature copy remains enabled. Check current main authorization at dispatch before any extra charge. Keep build_review and refusalReworkAllowanceBlocker outside the exception. Preserve unresolved scope, growth, stop and recovery paths, including the earlier persistent refusal halt. Drive the real dispatch guards with a fake runner that fails on unexpected work.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] With permission absent or disabled, the existing exhaustion halt remains and no extra repair starts.
- [test] With permission withdrawn on main between planning and dispatch while the feature copy stays enabled, the conductor stops the pending repair and leaves the extension unused.
- [test] At its own limit build review retains its existing recovery behavior despite comparable progress and leaves the feature extension unused.
- [test] When two open defects are renamed or narrowed without verified closure, the conductor reports exhaustion and starts no extra repair.
- [test] At exhausted PRD audit admission persistent operator-refused behavior retains its refusal halt naming the criterion and recovery options before planning, with zero rework dispatches and no extension spent despite other closures.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/remediation-caps.ts
- src/conductor/src/engine/kickback-ledger.ts
- src/conductor/test/engine/verified-repair-stops.test.ts

**Dependencies:** Task 9

### Task 11: Apply the spending threshold at settlement
**Story:** Story 5, Story 10
**Type:** negative-path

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Obtain the feature cost decision only for a candidate under the lease before commitment. Require the canonical event history to be current through the review. Distinguish an unavailable total from a reached threshold in the existing operator halt. Under ordinary admission skip this check. Use real temporary feature histories and fake provider results. Check spend and growth independently.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] With verified progress at dispatch each of unresolved scope, insufficient spend and excess plan growth retains its own operator stop with no extension spent and no repair charges.
- [test] With no threshold the dispatch path starts the otherwise eligible extra attempt even when cost data is incomplete.
- [test] At a $10 threshold the dispatch guard totals failed attempts and all children, stops for the operator at $10 and $10.01 and neither dispatches nor spends the extension.
- [test] With a threshold, missing, empty, unreadable, corrupt, partially metered and cost-unmetered histories each stop dispatch for the operator with the grant unused. A fully metered zero qualifies below $10.
- [test] Above the threshold an ordinary lap still dispatches under existing limits and the extension remains unused.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/kickback-ledger.ts
- src/conductor/src/engine/verified-repair-cost.ts
- src/conductor/test/engine/verified-repair-spend.test.ts

**Dependencies:** Task 9

### Task 12: Settle one routed grant across gates and hosts
**Story:** Story 6, Story 10
**Type:** happy-path

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Use settleRoundAtDispatch for audit rounds only. After receipt reconciliation apply the same live policy, cost and growth decisions as flat work. Re-read main permission and threshold within the lease. Include the feature event prefix checkpoint in the ordinary audit receipt and retain broken continuity across later settlements. Bind the grant and next baseline to the existing receipt settlement identity at the first host compare-and-swap. Subsequent hosts acknowledge. Preserve bare receipts for nonparticipating work and keep routedRepairCredit independent.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] One combined repair on a stack with both exhausted gates independently eligible charges each gate one normal lap and consumes one feature extension across every participating child.
- [test] Routed dispatch applies the same threshold to total recorded spend across children and withholds the entire settlement when any exhausted gate lacks closure, growth is exceeded or spending is unavailable at a configured threshold.
- [test] A non-host cannot settle and revalidation and operator rounds retain their previous charging rules.

**Files likely touched:**
- src/conductor/src/engine/routing/round-receipt.ts
- src/conductor/src/engine/routing/route-types.ts
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/kickback-ledger.ts
- src/conductor/src/engine/verified-repair.ts
- src/conductor/test/engine/verified-repair-route.test.ts

**Dependencies:** Task 11

### Task 13: Serialize competing claims and isolate damaged state
**Story:** Story 6
**Type:** negative-path

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Use one feature lease for comparison and commit. Force contention deterministically through injected barriers. Reconcile routed receipts before any competing flat grant where routing applies. Check unreadable state before treating an absent grant as available. Never use a child ledger as grant authority.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] With healthy state and two eligible requests concurrently claiming the same feature’s extension, exactly one repair wins settlement, with one charge and no extra work started by the loser.
- [test] After a spent grant, another gate or child requesting a new attempt after restart, identifier change or reopening triggers operator intervention and the prior grant stays spent.
- [test] Damaged or temporarily inaccessible allowance history prevents dispatch of any extra work.

**Files likely touched:**
- src/conductor/src/engine/kickback-ledger.ts
- src/conductor/src/engine/routing/round-receipt.ts
- src/conductor/src/engine/verified-repair.ts
- src/conductor/test/engine/verified-repair-contention.test.ts

**Dependencies:** Task 12

### Task 14: Replay both settlement paths after interruption
**Story:** Story 6.1
**Type:** negative-path

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Use applySettledReceiptToLedger, reconcileReceiptLedgerUnlocked and rebuildLedgerFromReceipts with the original settlement id. Replay evidence, event prefix checkpoint and grant once, retaining any later outcome. A restored receipt proves prior activity even if no old event log survived. Require a matching checkpoint for a threshold-dependent new grant. Already settled repairs resume unchanged. Preserve the ordinary single-ledger commit for flat work. Inject failures immediately before and after durable writes. Never reapply a threshold to an already committed attempt.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] After rebuilding a lost worktree from prior settled audit receipts, one fresh metered event cannot qualify a new repair at a configured threshold. Missing or mismatched prefix evidence stops for the operator with zero new charges or dispatches.
- [test] After a first-host grant and crash before ledger projection, resumed routed dispatch continues the same repair through later children with exactly one charge.
- [test] A crash before durable grant leaves no earlier attempt counted and resume requires fresh qualification including current authorization and cost.
- [test] Repeated recovery of either a single-branch or stacked repair after charge never refunds the grant or starts a second round and yields the same lap and growth totals as uninterrupted work.

**Files likely touched:**
- src/conductor/src/engine/routing/round-receipt.ts
- src/conductor/src/engine/routing/route-types.ts
- src/conductor/src/engine/kickback-ledger.ts
- src/conductor/src/engine/conductor.ts
- src/conductor/test/engine/verified-repair-replay.test.ts

**Dependencies:** Task 12

### Task 15: Return the charged repair through normal verification
**Story:** Story 7, Story 10
**Type:** happy-path

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Continue the existing BUILD and validation transitions. Preserve required gate freshness across serial execution and the validation join. Stop a bounded fake-provider run immediately after observing the validation decision. Do not add an alternative completion path or treat partial progress as renewed authority.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] After an extra repair the conductor runs ordinary required checks and advances through the normal workflow when they all pass.
- [test] If another defect closes but the exhausted gate remains blocked, a further request requires ordinary operator recovery and starts no second automatic attempt.
- [test] A failed or missing required verdict prevents completion even with a recorded grant.
- [test] At a $10 threshold a qualifying extra attempt starts at $9.99 and continues through ordinary verification without threshold interruption when its total exceeds $10.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/verified-repair.ts
- src/conductor/test/engine/verified-repair-verification.test.ts

**Dependencies:** Task 10, Task 13, Task 14

### Task 16: Record the matching verification result
**Story:** Story 9
**Type:** happy-path

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. At serial completion or the validation join compare the charged outstanding set against fresh results from the same repair. Store unverified until a matching comparison is available. Attach the bounded outcome to the immutable grant through updateKickbackLedger in kickback-ledger.ts under its existing lease. In child-region-access-audit.test.ts register the new call in EXPECTED_ACCESS_COUNTS, classify this specific operation as whole-feature-only and verify no child ledger receives the result. Preserve existing audit rejection of unclassified sites. Additional blockers remain visible alongside resolved defects. Preserve ordinary verdict authority.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] When verification confirms both outstanding defects B and C fixed and all required reviews pass, the matching result shows a pass with both B and C closed.
- [test] The result records partial progress with B closed and C outstanding when only B is verified fixed.
- [test] Completed verification with neither B nor C closed records no progress and retains both outstanding defects.
- [test] Interruption or a result for another repair leaves the outcome unverified and the grant spent even after restart.
- [test] If B and C close but D blocks verification the result names D and does not report a pass.

**Files likely touched:**
- src/conductor/src/engine/verified-repair.ts
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/kickback-ledger.ts
- src/conductor/test/engine/verified-repair-outcomes.test.ts
- src/conductor/test/engine/child-region-access-audit.test.ts

**Dependencies:** Task 15

### Task 17: Publish grant and outcome through the event spine
**Story:** Story 8, Story 9
**Type:** infrastructure

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Extend ConductorEvent and EVENT_SINKS. Add both persisted variants to PINNED_PERSISTED_EVENT_TYPES and the audit integration classification and fixture maps. Emit at durable grant and matching result using the existing emitter and EventPersister, preserving the routed transactional outbox for routed occurrences. Carry feature, settlement, gates, closure reasons and remaining references. Deduplicate recovered occurrences by settlement and kind. Never use event delivery as grant authority.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] The persisted event set equals the pinned set. EVENT_TYPE_CLASSIFICATION and EVENT_FIXTURES cover grant and outcome with valid typed payloads.
- [test] Persisted run events for flat and routed repairs identify the grant, its gates, closure evidence and remaining defects, followed by the matching verification outcome. Routed replay does not create a second logical grant.
- [test] A refusal produces no successful grant event and losing notification after commit cannot make the durable allowance available.

**Files likely touched:**
- src/conductor/src/types/events.ts
- src/conductor/src/engine/event-sinks.ts
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/routing/round-receipt.ts
- src/conductor/src/engine/routing/route-types.ts
- src/conductor/src/engine/routing/routing-events.ts
- src/conductor/test/engine/event-sinks.test.ts
- src/conductor/test/integration/audit-trail-completeness.integration.test.ts
- src/conductor/test/engine/verified-repair-events.test.ts

**Dependencies:** Task 16

### Task 18: Expose the explanation and outcome in budget views
**Story:** Story 8, Story 9
**Type:** happy-path

**Steps:**
1. Write focused integration tests in the listed test files for the outcomes below. Establish RED through the scoped runner.
2. Extend kickbackBudgetView and renderKickbackBudgetView for the feature-level charge and result in inspect and daemon status, including child inspection. Read recovered feature state even if announcement failed. Preserve the ordinary limit and manual adjustment arithmetic. Where consumption exceeds the limit, show the actual increment needed for a further ordinary lap. Use the existing halt recovery hint.
3. Verify GREEN on the affected selectors and commit this behavior and its tests together.

**Done when:**
- [test] After PRD audit closes A and B with C remaining, budget inspection and daemon status identify PRD audit, the evidence for A and B, and C as outstanding in agreement with run history.
- [test] After interruption before announcement, recovered inspection still identifies the granting gate, closure evidence and remaining defects with exactly one charge.
- [test] A denied extension has no successful grant attributed to it in inspection. The effective cap remains unchanged and recovery guidance accounts for the consumed extra lap.
- [test] Inspection distinguishes pass, partial progress, no progress and unverified after restart, listing closures and outstanding or new blockers for the matching repair.

**Files likely touched:**
- src/conductor/src/engine/kickback-budget-view.ts
- src/conductor/src/engine/kickback-budget-cli.ts
- src/conductor/src/engine/daemon-observe-cli.ts
- src/conductor/src/engine/conductor.ts
- src/conductor/test/engine/verified-repair-inspect.test.ts

**Dependencies:** Task 17

## Integration Points

- Tasks 1, 4 and 5 own the project load and the two normal review entry points. Tasks 2, 3, 6 and 7 prove the corresponding state and decision rules at their lowest sufficient layer.
- Task 8 owns freezing the work at admission. Tasks 9–11 own flat dispatch, refusal and spend behavior respectively. Task 12 owns the routed commit. Tasks 13 and 14 own contention and crash recovery.
- Tasks 15 and 16 own normal verification and durable result classification. Tasks 17 and 18 own event publication and operator inspection respectively.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given advance authorization and verified progress on an eligible repair, when the ordinary allowance runs out, then the repair can start without a manual raise. | 9 | "[test] With advance authorization and verified progress at exhaustion, Conductor dispatches one extra BUILD repair without a manual raise." | diff-local |
| Story 1 negative: Given the same repair with authorization omitted or disabled, when the allowance runs out, then the existing exhaustion halt remains and no extra repair starts. | 10 | "[test] With permission absent or disabled, the existing exhaustion halt remains and no extra repair starts." | diff-local |
| Story 1 negative: Given authorization was withdrawn before dispatch, when the pending repair requests an extension, then the run stops without consuming it. | 10 | "[test] With permission withdrawn on main between planning and dispatch while the feature copy stays enabled, the conductor stops the pending repair and leaves the extension unused." | diff-local |
| Story 2 happy: Given either PRD audit or as-built review confirms two of three defects closed and the third remains eligible for ordinary repair, when the next repair would exceed that gate's ordinary limit by one, then the run admits one extra repair for the third defect. | 9 | "[test] With either PRD audit or as-built first, the dispatch transition admits exactly one extra attempt for the third defect after verifying the other two closed." | diff-local |
| Story 2 negative: Given a manual raise leaves one ordinary attempt, when the same repair starts, then it uses that attempt and leaves the extension available. | 9 | "[test] When an operator raise leaves one ordinary lap, settlement consumes that ordinary attempt and keeps the extension available." | diff-local |
| Story 2 negative: Given all three defects are fixed, when the review passes, then no extra attempt is spent. | 8 | "[test] The conductor advances on a passing review with all three defects fixed, without creating or spending an extension." | diff-local |
| Story 2 negative: Given build review reaches its limit, when it reports comparable progress, then its existing recovery rules apply and the shared extension remains unused. | 10 | "[test] At its own limit build review retains its existing recovery behavior despite comparable progress and leaves the feature extension unused." | diff-local |
| Story 3 happy: Given defects A and B were open, when the gate verifies A was fixed by the latest repair and recognizes B under a changed identifier, then A counts as closed and B remains the only repair target. | 3 | "[test] The comparison validator counts only A closed with current evidence and treats renamed B linked to its original defect as the sole outstanding repair target." | diff-local |
| Story 3 negative: Given A disappears and its task is marked complete, when the reviewer provides no evidence that A was fixed, then the smaller list earns no extension. | 3 | "[test] The eligibility evaluator denies the extension when A disappeared and its task completed without closure evidence, even with fewer current findings." | diff-local |
| Story 3 negative: Given a closure belongs to an earlier revision or another feature, when it is offered for the current repair, then the run refuses the extension. | 3 | "[test] The evaluator refuses an extension for a closure from an earlier revision, a different repair or a different feature." | diff-local |
| Story 3 negative: Given the reviewer omits a prior defect, gives conflicting dispositions or counts the same defect twice, when progress is assessed, then the operator must resolve the uncertainty before further repair. | 3 | "[test] Omitted, contradictory and duplicate dispositions each return operator review at exhaustion with no further repair authorized." | diff-local |
| Story 4 happy: Given A closed and B and C remain open, when both outstanding defects are recognized as previously authorized work, then the extra attempt may address B and C together. | 6 | "[test] The admission decision authorizes one extra repair containing exactly B and C together after A closes and both remaining defects are known and authorized." | diff-local |
| Story 4 negative: Given A closed, when a new blocker or a previously resolved defect appears in either review, then the feature stops for operator review without using the extension. | 6 | "[test] A new or reopened blocker in either review returns an operator stop without using the extension even when A closed." | diff-local |
| Story 4 negative: Given two open defects are renamed or narrowed, when neither is verified closed, then the run reports exhaustion and starts no extra repair. | 10 | "[test] When two open defects are renamed or narrowed without verified closure, the conductor reports exhaustion and starts no extra repair." | diff-local |
| Story 5 happy: Given the remaining repair fits approved scope, spending and plan growth, when the extension is granted, then the ordinary charges apply without increasing those limits. | 9 | "[test] Within scope, spend and growth limits, settlement applies the ordinary lap and growth charges without increasing any limit." | diff-local |
| Story 5 negative: Given progress is verified, when the repair needs an unresolved scope decision, exceeds available spend or exceeds remaining plan growth, then the applicable stop remains and no extension is spent. | 11 | "[test] With verified progress at dispatch each of unresolved scope, insufficient spend and excess plan growth retains its own operator stop with no extension spent and no repair charges." | diff-local |
| Story 5 negative: Given an independent no-op stop applies, when the gate requests an extension, then that stop still prevents a dispatch. | 9 | "[test] The independent no-op guard still stops dispatch without charging the requested extension." | diff-local |
| Story 5 negative: Given an operator explicitly refused out-of-scope behavior and it persists after the PRD audit allowance is spent, when the review confirms other defects closed, then the run preserves the refusal halt before planning rework and spends no extension. | 10 | "[test] At exhausted PRD audit admission persistent operator-refused behavior retains its refusal halt naming the criterion and recovery options before planning, with zero rework dispatches and no extension spent despite other closures." | diff-local |
| Story 6 happy: Given both exhausted gates independently verify progress, when their remaining work is admitted as one combined repair, then each gate incurs its lap and the feature spends one extension across all participating children. | 12 | "[test] One combined repair on a stack with both exhausted gates independently eligible charges each gate one normal lap and consumes one feature extension across every participating child." | diff-local |
| Story 6 negative: Given both gates are exhausted but only one verifies closure, when a combined repair requests admission, then neither part starts and the extension remains unused. | 6 | "[test] The joined admission decision rejects both parts when both gates are exhausted and only one verifies closure. Neither starts and the grant stays unused." | diff-local |
| Story 6 negative: Given two eligible repairs compete, when they request the same feature's extension concurrently, then at most one wins and no losing request starts extra work. | 13 | "[test] With healthy state and two eligible requests concurrently claiming the same feature’s extension, exactly one repair wins settlement, with one charge and no extra work started by the loser." | diff-local |
| Story 6 negative: Given a grant was spent, when another gate or child requests a new attempt after a restart, rename or reopening, then the operator must intervene and the prior grant remains spent. | 13 | "[test] After a spent grant, another gate or child requesting a new attempt after restart, identifier change or reopening triggers operator intervention and the prior grant stays spent." | diff-local |
| Story 6 negative: Given the run cannot confirm the feature's allowance because its history is damaged or temporarily inaccessible, when dispatch is requested, then no extra work begins. | 13 | "[test] Damaged or temporarily inaccessible allowance history prevents dispatch of any extra work." | diff-local |
| Story 6.1 happy: Given a stacked repair was authorized at the first child's dispatch but the run stopped before its budget view updated, when the feature resumes and later children participate, then the same repair continues with exactly one charge. | 14 | "[test] After a first-host grant and crash before ledger projection, resumed routed dispatch continues the same repair through later children with exactly one charge." | diff-local |
| Story 6.1 negative: Given an interruption before any grant became durable, when the feature resumes, then the repair must qualify again and no earlier attempt is counted. | 14 | "[test] A crash before durable grant leaves no earlier attempt counted and resume requires fresh qualification including current authorization and cost." | diff-local |
| Story 6.1 negative: Given the same single-branch or stacked repair resumes repeatedly after a durable charge, when the run recovers its work, then it neither refunds the grant nor starts another repair round. | 14 | "[test] Repeated recovery of either a single-branch or stacked repair after charge never refunds the grant or starts a second round and yields the same lap and growth totals as uninterrupted work." | diff-local |
| Story 7 happy: Given an extra repair completes, when all required checks pass, then the feature advances through the ordinary workflow. | 15 | "[test] After an extra repair the conductor runs ordinary required checks and advances through the normal workflow when they all pass." | diff-local |
| Story 7 negative: Given the extra repair closes another defect but the exhausted gate remains blocked, when a further attempt is requested, then ordinary operator recovery is required. | 15 | "[test] If another defect closes but the exhausted gate remains blocked, a further request requires ordinary operator recovery and starts no second automatic attempt." | diff-local |
| Story 7 negative: Given a required check fails or has no verdict, when the run evaluates completion, then the grant cannot substitute for that check. | 15 | "[test] A failed or missing required verdict prevents completion even with a recorded grant." | diff-local |
| Story 8 happy: Given PRD audit verified A and B closed with C still open, when I inspect the grant, then I see PRD audit, the evidence for both closures and C as the remaining work. | 18 | "[test] After PRD audit closes A and B with C remaining, budget inspection and daemon status identify PRD audit, the evidence for A and B, and C as outstanding in agreement with run history." | diff-local |
| Story 8 negative: Given the run stopped after admission but before announcing the grant, when I inspect the recovered feature, then the same explanation remains available with one charge. | 18 | "[test] After interruption before announcement, recovered inspection still identifies the granting gate, closure evidence and remaining defects with exactly one charge." | diff-local |
| Story 8 negative: Given an extension was refused, when I inspect the feature, then no successful grant is attributed to that refusal. | 18 | "[test] A denied extension has no successful grant attributed to it in inspection. The effective cap remains unchanged and recovery guidance accounts for the consumed extra lap." | diff-local |
| Story 9 happy: Given B and C remained at admission, when verification confirms both fixed and the required reviews pass, then the result shows a pass with both closures. | 16 | "[test] When verification confirms both outstanding defects B and C fixed and all required reviews pass, the matching result shows a pass with both B and C closed." | diff-local |
| Story 9 happy: Given B and C remained, when verification confirms only B fixed, then the result shows partial progress and identifies C as outstanding. | 16 | "[test] The result records partial progress with B closed and C outstanding when only B is verified fixed." | diff-local |
| Story 9 negative: Given neither defect closed, when verification completes, then the result shows no progress and retains both defects. | 16 | "[test] Completed verification with neither B nor C closed records no progress and retains both outstanding defects." | diff-local |
| Story 9 negative: Given verification is interrupted or its result belongs to another repair, when I inspect the grant, then the outcome remains unverified and the grant remains spent. | 16 | "[test] Interruption or a result for another repair leaves the outcome unverified and the grant spent even after restart." | diff-local |
| Story 9 negative: Given B and C closed but D now blocks the review, when the outcome is reported, then D is visible and the feature is not reported as passing. | 16 | "[test] If B and C close but D blocks verification the result names D and does not report a pass." | diff-local |
| Story 10 happy: Given a $10 threshold and complete feature costs of $9.99, when an eligible extra attempt starts and the total rises above $10, then the attempt continues through ordinary verification without a threshold interruption. | 15 | "[test] At a $10 threshold a qualifying extra attempt starts at $9.99 and continues through ordinary verification without threshold interruption when its total exceeds $10." | diff-local |
| Story 10 happy: Given no threshold and incomplete cost data, when an otherwise eligible extension is requested, then missing cost data alone does not prevent the extra attempt. | 11 | "[test] With no threshold the dispatch path starts the otherwise eligible extra attempt even when cost data is incomplete." | diff-local |
| Story 10 negative: Given a $10 threshold, when recorded feature costs including failed attempts and all children equal or exceed $10, then the run stops for the operator without dispatching or spending the extension. | 11 | "[test] At a $10 threshold the dispatch guard totals failed attempts and all children, stops for the operator at $10 and $10.01 and neither dispatches nor spends the extension." | diff-local |
| Story 10 negative: Given a threshold and missing, empty, unreadable or partially metered cost history, when a grant is requested, then the run stops for the operator without dispatching or spending the extension. | 11 | "[test] With a threshold, missing, empty, unreadable, corrupt, partially metered and cost-unmetered histories each stop dispatch for the operator with the grant unused. A fully metered zero qualifies below $10." | diff-local |
| Story 10 negative: Given ordinary laps remain, when recorded costs exceed the extension threshold, then ordinary work proceeds under existing limits and the extension remains unused. | 11 | "[test] Above the threshold an ordinary lap still dispatches under existing limits and the extension remains unused." | diff-local |

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D1 | no-change | none | Stories retain acceptance authority. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D2 | no-change | none | Audit applicability and tier rules stay unchanged. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D3 | no-change | none | Existing grades and ownership rules stay unchanged. Comparison evidence has separate authority. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D4 | no-change | none | No change to intent or scope decisions. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D5 | task | task-8, task-9, task-10, task-11 | With either PRD audit or as-built first, the dispatch transition admits exactly one extra attempt for the third defect after verifying the other two closed. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D6 | no-change | none | The shared growth denominator and per-gate accounting remain unchanged. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D7 | no-change | none | PLAN_GAP routing is unchanged. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D8 | no-change | none | The existing publication of ordinary findings is preserved. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D1 | no-change | none | Keep current finding classes and review authority. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D2 | no-change | none | Keep the existing invalid verdict rejection policy separate from comparison eligibility. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D3 | no-change | none | The existing planner remains the only route for admitted as-built repairs. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D4 | task | task-8, task-9, task-10, task-11 | With either PRD audit or as-built first, the dispatch transition admits exactly one extra attempt for the third defect after verifying the other two closed. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D5 | no-change | none | No new task appender. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D6 | no-change | none | Existing lifecycle terminals keep their meanings. New grant events are independent. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D7 | no-change | none | Pending remediation findings retain the existing restart contract. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D8 | no-change | none | Manual-test failure retains precedence at the validation join. |
| adr-2026-08-25-as-built-remediable-findings-bounded-build-route#D9 | no-change | none | Existing-task binding keeps its zero growth charge. |
| adr-2026-08-29-kickback-budget-recovery-uses-needs-human-halt-class#D1 | no-change | none | Existing halt classification is preserved. |
| adr-2026-08-29-kickback-budget-recovery-uses-needs-human-halt-class#D2 | no-change | none | Existing typed cap evidence still identifies the exhausted allowance. |
| adr-2026-08-29-kickback-budget-recovery-uses-needs-human-halt-class#D3 | no-change | none | A grant cannot consume a resume authorization or clear an existing halt. |
| adr-2026-08-29-kickback-budget-recovery-uses-needs-human-halt-class#D4 | no-change | none | Manual operator recovery keeps the same lease, authorization and adjustment ownership. |
| adr-2026-08-29-kickback-budget-recovery-uses-needs-human-halt-class#D5 | task | task-1, task-9, task-10, task-11, task-18 | With advance authorization and verified progress at exhaustion, Conductor dispatches one extra BUILD repair without a manual raise. |
| adr-2026-10-12-routed-whole-feature-repair#D1 | no-change | none | Route eligibility still requires durable child state. |
| adr-2026-10-12-routed-whole-feature-repair#D2 | no-change | none | Owner selection is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D3 | no-change | none | Residue routing stays outside review. |
| adr-2026-10-12-routed-whole-feature-repair#D4 | no-change | none | No host reassignment rule changes. |
| adr-2026-10-12-routed-whole-feature-repair#D5 | no-change | none | Prerequisite validation stays with the engine. |
| adr-2026-10-12-routed-whole-feature-repair#D6 | no-change | none | The route record remains authoritative for a round. |
| adr-2026-10-12-routed-whole-feature-repair#D7 | no-change | none | Keep marker-first routing admission and journal recovery. |
| adr-2026-10-12-routed-whole-feature-repair#D8 | no-change | none | No new cursor kind or execution child. |
| adr-2026-10-12-routed-whole-feature-repair#D9 | no-change | none | No changes to host branch placement or task identity. |
| adr-2026-10-12-routed-whole-feature-repair#D10 | task | task-8, task-12, task-13, task-14 | One combined repair on a stack with both exhausted gates independently eligible charges each gate one normal lap and consumes one feature extension across every participating child. |
| adr-2026-10-12-routed-whole-feature-repair#D11 | no-change | none | Branch-scoped obligations are unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D12 | no-change | none | Host build review retains its own charged allowance. |
| adr-2026-10-12-routed-whole-feature-repair#D13 | no-change | none | No restack trigger changes. |
| adr-2026-10-12-routed-whole-feature-repair#D14 | no-change | none | Child revalidation remains a replay without a feature repair grant. |
| adr-2026-10-12-routed-whole-feature-repair#D15 | task | task-12, task-15 | Routed dispatch applies the same threshold to total recorded spend across children and withholds the entire settlement when any exhausted gate lacks closure, growth is exceeded or spending is unavailable at a configured threshold. |
| adr-2026-10-12-routed-whole-feature-repair#D16 | task | task-17 | Persisted run events for flat and routed repairs identify the grant, its gates, closure evidence and remaining defects, followed by the matching verification outcome. Routed replay does not create a second logical grant. |
| adr-2026-10-12-routed-whole-feature-repair#D17 | no-change | none | One-child parity remains required through the existing golden suite. |
| adr-2026-10-12-routed-whole-feature-repair#D18 | no-change | none | Existing routing flag and delivery policy stay unchanged. |
| adr-2026-10-28-as-built-finding-reconciliation#D1 | no-change | none | Keep the existing as-built domain in the case store. |
| adr-2026-10-28-as-built-finding-reconciliation#D2 | no-change | none | No changes to gap-plan case projection. |
| adr-2026-10-28-as-built-finding-reconciliation#D3 | no-change | none | Planner dispositions retain existing relations. |
| adr-2026-10-28-as-built-finding-reconciliation#D4 | no-change | none | No change to relation-specific routing effects. |
| adr-2026-10-28-as-built-finding-reconciliation#D5 | task | task-5, task-6, task-9, task-15 | A new or reopened blocker in either review returns an operator stop without using the extension even when A closed. |
| adr-2026-10-28-as-built-finding-reconciliation#D6 | no-change | none | The case store still records normal reconciliation results. Closure evidence grants no authority to mutate cases. |
| adr-2026-10-28-as-built-finding-reconciliation#D7 | no-change | none | Per-source events remain separate from the grant and its outcome. |
| adr-2026-12-12-verified-progress-extension#D1 | task | task-2, task-3, task-4, task-5, task-8 | The comparison validator counts only A closed with current evidence and treats renamed B linked to its original defect as the sole outstanding repair target. |
| adr-2026-12-12-verified-progress-extension#D2 | task | task-1, task-6, task-7, task-9, task-10, task-11, task-12 | One combined repair on a stack with both exhausted gates independently eligible charges each gate one normal lap and consumes one feature extension across every participating child. |
| adr-2026-12-12-verified-progress-extension#D3 | task | task-2, task-8, task-9, task-12, task-13, task-14 | Repeated recovery of either a single-branch or stacked repair after charge never refunds the grant or starts a second round and yields the same lap and growth totals as uninterrupted work. |
| adr-2026-12-12-verified-progress-extension#D4 | task | task-15, task-16, task-17, task-18 | Inspection distinguishes pass, partial progress, no progress and unverified after restart, listing closures and outstanding or new blockers for the matching repair. |

## Verification

All 42 criteria have explicit local proof in the task checks. The feature uses the normal aggregate and SHIP gates.

### Task rem-prd-audit-R16-1: conductor.ts outcome block and kickback-ledger.ts settlePendingRepair: resolve post-repair comparison dispositions to the grant's outstanding defects through retained identity links. For as-built, map attempt-qualified IDs from the admitting baseline back to grant.outstandingReferences, so closed B and C are recorded as closed. Add a test through the normal SHIP entry that confirms both B and C closed and records passed with closedReferences [B, C].
**Gate:** prd-audit
**Rationale:** I confirmed this at conductor.ts:16189-16238. The outcome block keeps only a reference that appears in grant.outstandingReferences. After settlement, previousRepair rolls forward to the admitting review, and the as-built IDs are attempt-qualified, so the post-repair dispositions never match the grant's references. As a result, the block records 'passed' with nothing closed. The approved architecture already covers this, so it is a conforming implementation defect owned by Task 16 and belongs in BUILD.
**Criterion:** S9.2
**Parent task:** 16
**Done when:**
- [test] S9.2 is satisfied by this task.
- The repair for task rem-prd-audit-R16-1 is committed and its targeted tests pass.

### Task rem-prd-audit-R16-2: conductor.ts outcome derivation and the isVerifiedRepairOutcome validator: derive passed only when every outstanding reference is closed and no blocker remains. Derive partial when some references closed and others remain, and no_progress when none closed. Reject a passed outcome that still has outstanding references. Add tests for partial (B closed, C outstanding) and for no progress (neither closed, both retained) through the normal SHIP entry.
**Gate:** prd-audit
**Rationale:** I confirmed this in the same block. Status is 'passed' whenever blockers.size === 0, so a completed review that closes nothing can record passed with B and C still outstanding. isVerifiedRepairOutcome does not reject passed-with-outstanding. This is a conforming defect under Task 16.
**Criterion:** S9.3
**Parent task:** 16
**Done when:**
- [test] S9.3 is satisfied by this task.
- The repair for task rem-prd-audit-R16-2 is committed and its targeted tests pass.

### Task rem-prd-audit-R16-3: prd-audit-contract.ts, as-built-contract.ts and step-runners.ts: persist post-repair comparisons rejected for new, reopened or unmapped blockers as verification evidence that is ineligible for an extension, rather than discarding them. In the conductor.ts outcome block, record those findings as named blockers so the status is not passed. Add an end-to-end test through the normal gate entry: B and C close and new finding D blocks, so the recorded outcome names D and is not passed.
**Gate:** prd-audit
**Rationale:** The step runners (prd-audit-contract.ts validatePrdAuditJudgment and step-runners.ts validateVerifiedRepairComparison) drop any comparison that has a new or unmapped current finding. The comparison count then never equals grant.gates.length, so the outcome stays unverified and the new blocker D is never named. Task 16 owns this conforming repair.
**Criterion:** S9.5
**Parent task:** 16
**Done when:**
- [test] S9.5 is satisfied by this task.
- The repair for task rem-prd-audit-R16-3 is committed and its targeted tests pass.

### Task rem-as-built-R16-4: conductor.ts: move outcome recording into one helper and invoke it from serial as-built success, validation-group completion (~:11650) and validation-group failure (~:12445). Match each comparison to the grant by gate, repairId and reviewed revision rather than by count. Require ordinary verdicts before passed is recorded. Add tests showing that validation-group completion records the matching outcome and that a comparison for another repair leaves the outcome unverified.
**Gate:** as-built
**Rationale:** The earlier case said the outcome writer had no caller. It now has one at conductor.ts:16189, but that caller is wrong in a different way. It runs only on serial as-built success, uses comparison count in place of gate, repair and revision matching, records passed with outstanding references, ignores as-built ID rollover, and loses rejected comparisons. This is a conforming implementation repair under Task 16. The prd-criterion tasks above cover ID matching, status derivation and rejected comparisons, so the added work here is reachability and matching.
**Governing clause:** adr-2026-12-12-verified-progress-extension decision 4
**Done when:**
- adr-2026-12-12-verified-progress-extension decision 4 is satisfied by this task.
- The repair for task rem-as-built-R16-4 is committed and its targeted tests pass.

### Task rem-prd-audit-rem-S1.1-review-revision: conductor.ts verifiedRepairForPending (~:5927): take reviewedRevision from the persisted gate verdict/comparison identity, which is the review-time HEAD stamped in step-runners.ts:1541/1728, instead of currentCommitSha after the appended-plan commit (~:6537). At flat BUILD dispatch, qualifyVerifiedRepairGrant/admissionEvidenceIsCurrent (~:13413) must accept HEAD when it equals the reviewed revision or descends from it only through the engine's own plan-record commit. Add a Conductor-level test that drives a fake provider through an exhausted prd_audit with an appended-plan remediation and asserts that one extra BUILD repair dispatches without a manual raise and without stubbing revalidate.
**Gate:** prd-audit
**Rationale:** Verified from source: conductor.ts:5927 captures reviewedRevision as HEAD after the 'record appended remediation tasks' plan commit at :6537, while the reviewer stamps the review-time HEAD (step-runners.ts:1541, 1728). The identity check therefore always fails on the appended-plan path. This is conforming implementation drift under ADR adr-2026-12-12-verified-progress-extension decision 3, and task 9 admits it, so the route is BUILD.
**Criterion:** S1.1
**Parent task:** 9
**Done when:**
- [test] S1.1 is satisfied by this task.
- The repair for task rem-prd-audit-rem-S1.1-review-revision is committed and its targeted tests pass.

### Task rem-prd-audit-rem-S2.1-admission-coverage: Add Conductor-level tests (no stubbed revalidate callback) for both prd_audit-first and as-built-first exhaustion with an appended-plan remediation. Each test asserts that the persisted pending repair carries verifiedRepair with the review-time reviewedRevision, the complete defect set and the exact planned tasks. Also assert that a verdict re-run at a different revision is rejected as stale evidence.
**Gate:** prd-audit
**Rationale:** This is the same admission defect as S1.1, viewed from task 8's binding criteria: the persisted pending repair never receives verifiedRepair on the appended-plan path for either gate. The fix belongs to rem-S1.1-review-revision. Task 8 still owes Conductor-level coverage for both gates, because verified-repair-dispatch.test.ts stubs the grant.
**Criterion:** S2.1
**Parent task:** 8
**Done when:**
- [test] S2.1 is satisfied by this task.
- The repair for task rem-prd-audit-rem-S2.1-admission-coverage is committed and its targeted tests pass.

### Task rem-prd-audit-rem-S6.1-routed-freshness: conductor.ts admissionEvidenceIsCurrent (~:13413-13421): for routed-host settlement, check freshness against the retained reviewed leaf branch identity recorded on the routed round receipt (the leaf branch tip still equals the admission's reviewedRevision, plus any engine plan-record commit) instead of the checked-out host HEAD. Keep the existing dispatch-host ownership check and the verdict/finding equality checks. Add a Conductor-level routed test in which a lower host whose child tip differs from the leaf settles exactly one grant, and in which a changed leaf revision is still refused.
**Gate:** prd-audit
**Rationale:** Verified from source: admissionEvidenceIsCurrent (conductor.ts:13420) compares currentCommitSha to baseline.reviewedRevision. For a routed-host child, region entry has already checked out that host's child tip, so the comparison rejects a valid grant. This is implementation drift within ADR decision 3 freshness and is admitted by task 12, so the route is BUILD.
**Criterion:** S6.1
**Parent task:** 12
**Done when:**
- [test] S6.1 is satisfied by this task.
- The repair for task rem-prd-audit-rem-S6.1-routed-freshness is committed and its targeted tests pass.

### Task rem-prd-audit-rem-S9.1-prd-comparison-preserved: src/conductor/src/engine/conductor.ts: in routeCurrentPrdAuditOverScope (~:5206) and the recorded PLAN_GAP rewrite (~:4619), pass the stored value.verifiedRepairComparison through persistPrdAuditVerdict when present, leaving every other field and the projection-refusal handling unchanged. In src/conductor/test/engine/verified-repair-outcomes.test.ts, add Conductor-level tests, RED first, with a charged grant for B and C, both closed by the reviews, every PRD criterion PASS, and a non-visible OVER_SCOPE note that routes to 'record'. Cover both the validation-group join and the serial prd_audit entry. Assert that prd-audit.json keeps the comparison alongside the new recordedDispositions, and that the ledger outcome is passed with closedReferences [B, C]. Also assert that the recorded PLAN_GAP rewrite retains the comparison.
**Gate:** prd-audit
**Rationale:** Verified in source: all three conductor.ts verdict rewrites (routeCurrentPrdAuditOverScope ~:5206, recorded PLAN_GAP ~:4619, projectPendingAsBuiltRemediationFindings ~:2029) rebuild the persisted verdict field by field and omit verifiedRepairComparison. persistPrdAuditVerdict and persistAsBuiltVerdict already accept the field, and the store readers already validate it. The rewrites run before recordVerifiedRepairOutcomeFromShip at both the validation-group join (~:12210) and the serial tail (~:17222), so the comparison is lost and the outcome stays unverified. This is an implementation and test defect admitted by plan Task 16 (record the matching verification result, conductor.ts). The approved architecture is unchanged and no product or architecture decision is needed. Those three are the only persist calls in conductor.ts; the two step-runners.ts writers already carry the comparison, so no other sibling site needs repair. The repair must keep the existing recordedDispositions/recordedFindings projection, attempt and code-stamp identity, projection-refusal halts, and outcome matching rules, along with their current tests.
**Criterion:** S9.1
**Parent task:** 16
**Done when:**
- [test] S9.1 is satisfied by this task.
- The repair for task rem-prd-audit-rem-S9.1-prd-comparison-preserved is committed and its targeted tests pass.

### Task rem-prd-audit-rem-S9.1-as-built-comparison-preserved: src/conductor/src/engine/conductor.ts projectPendingAsBuiltRemediationFindings (~:2029): pass stored.value.verifiedRepairComparison through persistAsBuiltVerdict when present, keeping the recordedFindings projection and the clearing of pending findings unchanged. In src/conductor/test/engine/verified-repair-outcomes.test.ts, add a Conductor-level test, RED first, that runs serial as-built SHIP with pending remediated findings and a matching comparison closing B and C. Assert that the persisted as-built verdict contains both recordedFindings and the comparison, and that the ledger outcome is passed with closedReferences [B, C] instead of unverified.
**Gate:** prd-audit
**Rationale:** Verified in source: all three conductor.ts verdict rewrites (routeCurrentPrdAuditOverScope ~:5206, recorded PLAN_GAP ~:4619, projectPendingAsBuiltRemediationFindings ~:2029) rebuild the persisted verdict field by field and omit verifiedRepairComparison. persistPrdAuditVerdict and persistAsBuiltVerdict already accept the field, and the store readers already validate it. The rewrites run before recordVerifiedRepairOutcomeFromShip at both the validation-group join (~:12210) and the serial tail (~:17222), so the comparison is lost and the outcome stays unverified. This is an implementation and test defect admitted by plan Task 16 (record the matching verification result, conductor.ts). The approved architecture is unchanged and no product or architecture decision is needed. Those three are the only persist calls in conductor.ts; the two step-runners.ts writers already carry the comparison, so no other sibling site needs repair. The repair must keep the existing recordedDispositions/recordedFindings projection, attempt and code-stamp identity, projection-refusal halts, and outcome matching rules, along with their current tests.
**Criterion:** S9.1
**Parent task:** 16
**Done when:**
- [test] S9.1 is satisfied by this task.
- The repair for task rem-prd-audit-rem-S9.1-as-built-comparison-preserved is committed and its targeted tests pass.

### Task rem-prd-audit-11-r1: src/conductor/src/engine/routing/round-receipt.ts: bind the routed verified-repair grant in nextLedgerForReceipt against the lease-read stored.record.baseline, not the checkpoint-stripped unsettledRecord. Keep retainPriorBaseline's stripped baseline for the persisted record and ledger only. Add a routed-settlement test in which the checkpoints are not continuous and no threshold is set. Assert that the revalidated grant is applied, the round settles, and it does not report 'exhausted', matching the flat path.
**Gate:** prd-audit
**Rationale:** Verified in code: in routing/round-receipt.ts the routed settlement builds recordForSettlement with baseline: undefined whenever retainPriorBaseline is true (prior and new cost checkpoints not continuous), and passes that stripped unsettledRecord to nextLedgerForReceipt (line 591). nextLedgerForReceipt binds the candidate grant through grantMatchesVerifiedRepairSettlement using record.baseline, which returns false when baseline is undefined (kickback-ledger.ts ~765), so a legitimately revalidated routed grant is dropped and the over-cap round reports 'exhausted'. The flat path keeps the grant when the cost decision is 'not-configured', so routed and flat settlement disagree. Approved architecture is unchanged and task 11 (apply the spending threshold at settlement) admits the fix: bind the grant against the baseline read under the lease (stored.record.baseline) and keep stripping the baseline only for what is persisted. This is conforming implementation and test work, not an architecture or product decision. Keep task 11's existing threshold-stop and no-threshold dispatch tests passing.
**Criterion:** S10.2
**Parent task:** 11
**Done when:**
- [test] S10.2 is satisfied by this task.
- The repair for task rem-prd-audit-11-r1 is committed and its targeted tests pass.
