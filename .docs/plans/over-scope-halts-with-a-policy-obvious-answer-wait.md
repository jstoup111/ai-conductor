# Implementation Plan: Apply explicit operator policy to over-scope findings

**Date:** 2026-12-13
**Design:** .docs/specs/2026-12-13-over-scope-halts-with-a-policy-obvious-answer-wait.md
**Stories:** .docs/stories/over-scope-halts-with-a-policy-obvious-answer-wait.md
**Conflict check:** Clean as of 2026-12-13

## Summary

Deliver #2204 in 19 tasks in one implementation PR. Resolve only the findings for which prior human authority or current explicit policy determines the outcome. Independent approval works without a PR, network access or CI. Unstated intent and broader discretionary refusal stay out of scope.

## Technical Approach

### Authority inputs

- Keep direct review evidence independent of the feature. The current review callback can report success for skipped files and the approval cache is populated even for automatic reviews. Use positive per-file confirmations from the trusted terminal only. Bind operator identity, repository, feature, approved target revision, normalized path and exact content digest to the confirmed text. Follow the main-root isolation used by decide-entry-policy.ts for operator grants, with a separate policy namespace under the main checkout's daemon-owned grants, atomically replaced under a lease. This is durable approval state under event-spine exception C. Never use a DECIDE re-entry token, a mutable worktree approval cache or a bare seal as authorization. Do not request a second confirmation or a new grant registration during audit.
- From the active feature resolve approved plan content and its explicitly cited policy sources. Read the local trusted target and its pre-change ancestry via the injected Git runner, never a candidate-supplied ref. Verify the exact approved passage against the referenced blob. Allow an existing accepted plan on the trusted target with matching operator acceptance evidence, a direct harness approval, or a locally verified operator review of the exact revision, including one conveyed by a PR. Prior human decisions remain effective in their original scope. A PR number, merge, commit author, arbitrary comment, an unauthenticated run record or a copied receipt cannot suffice. A PR has no extra weight. No live tracker lookup, new PR, CI wait or background watcher. Unavailable independent proof leaves the finding pending.
- Treat explicit written policy as evidence without imposing new metadata on authors. Enumerate applicable approved sections and exact passages with their source IDs. Admit only explicit ceilings, prohibitions, affirmative permissions or mandatory invariants whose direction and subject are supported by the original words. Extract unambiguous quantities with units from the approved setting and its actual proposed value. Compare the corresponding values rather than numbers appearing in unrelated prose. Use the accepted plan's named restrictions and granted behaviors as constraints. Exclude examples, hypotheses and recommendations. If a clause cannot be classified unambiguously or its relevant evidence is truncated, preserve uncertainty. Do not infer refusal from silence.
- Require current applicability before use. An active temporary grant ending after two features pass requires independent current completion evidence for its named conditions. Missing evidence is unknown. Re-read authoritative revisions and terms for withdrawal, expiry and supersession. Never substitute branch changes for authority. A different feature's grant conveys nothing.

### Decision and data flow

- Route both SHIP modes through routeCurrentPrdAudit. Preserve blocking plan gaps and projection failures. Resolve existing manual choices and current NC (no owning criterion) case relationships first. Uncertain prior identity remains unresolved. Only outside-visible, undecided findings with complete inputs enter policy evaluation. An untouched clear conveys no authorization.
- Keep semantic judgment bounded to applicability. Feed the existing remediate provider path one closed batch per audit of supplied finding IDs, behavior fragments, exact rule references and evidence. Require a single complete typed response covering each supplied source once. Permit match, mismatch or uncertainty with supporting citations. Reject invented clauses, verdicts, malformed links and omissions. Never hold a lease over provider work. Do not ask again to obtain a preferred answer. Independent deterministic outcomes survive an unrelated failed batch.
- Validate a fresh tuple of repository, feature, current finding and case, report, code diff, approval sources and validity witnesses, schema version and latest decision revision. Persist through AcceptedWideningDecisionStore using its lease and atomic replacement. Preserve human history. Deduplicate an identical policy application by subject, evidence and outcome. When a policy row becomes stale, leave its history inert and permit a fresh policy row for that exact subject only when no effective manual decision exists. Reject stale or ambiguous writes and never revive superseded rows. Refresh effective classification after saving.
- Keep the existing operator clear flow. Add an operator-only local revision path because acceptance may produce no halt. The proposed scope-revise action names one feature, active decision ID and revision, replacement outcome and rationale. Surface those references in the review and use the same authorized supersession rules. It does not trigger a new build or clear a halt.
- Stable reporting identity uses repository, feature and reconciled behavior case for NCs. For story findings include criterion and canonical behavior evidence, independent of report order and attempts. Preserve the same identity for a repeated unchanged stop. Use fresh evidence for authorization independently of this counting key. Count each finding with a committed policy outcome once among distinct evaluated findings. Failed writes are never successes. Reuse the existing event stream and report reader, with no separate timing or coverage ledger.

## Prerequisites

The approved explicit-policy decision and its four reconciled predecessor decisions govern. Existing providers, local Git and operator controls suffice. All criterion fixtures are diff-local with synthetic approvals, a controlled clock, local repositories and faithful provider adapters. Never depend on the state of the original grant or a live GitHub service. Each task owns the focused tests in its Files list and follows scoped RED then GREEN. Scope evidence reads to the current feature and bound inputs using existing widening projection limits.

## Tasks

### Task 1: Capture direct human approval
**Story:** Story 1
**Type:** infrastructure
**Dependencies:** none

**Steps:**
1. Add focused integration cases in policy-artifact-approval.test.ts for the outcomes below.
2. Verify RED for the missing behavior.
3. Capture explicit per-file confirmation only for content actually displayed by terminal review. Thread an optional receipt callback through the existing host, index and conductor review options, preserving aggregate response and skip behavior. Persist digest, source, revision, operator and scope outside candidate control via the trusted approval path in Technical Approach. Do not change skip-cache semantics or use cache membership as consent.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Capture direct human approval”.

**Done when:**
- [test] The terminal review through the conductor captures only explicitly approved readable content with its original digest and operator, without opening a PR, contacting GitHub or waiting on CI.
- [test] Skipped, unreadable, rejected, changed, legacy hash-only and auto-reviewed artifacts yield no policy authority in the approval reader.

**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/src/ui/terminal/prompt-host.ts`, `src/conductor/test/engine/policy-artifact-approval.test.ts`, `src/conductor/src/engine/conductor-options.ts`, `src/conductor/src/ui/types.ts`, `src/conductor/src/index.ts`, `src/conductor/src/engine/prd-policy-evidence.ts`

### Task 2: Resolve independent written authority
**Story:** Story 1
**Type:** infrastructure
**Dependencies:** Task 1

**Steps:**
1. Add focused unit cases in prd-policy-evidence.test.ts for the outcomes below (coverage rows c1).
2. Verify RED for the missing behavior.
3. Use injected local Git reads and verified baseline contents. Join the current accepted plan or referenced policy passage to same-scope approval evidence using the authority rules in Technical Approach. Bind grant subject, issuer, revision, exact quote and conditions. Treat the candidate diff only as the proposed change. Load accepted composer entries via parseRunRecord only from independently trusted base history with accepted step, matching machine operator, repository, feature and digest and no pending reconfirmation. Never use a run file from the candidate branch.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Resolve independent written authority”.

**Done when:**
- [test] The evidence resolver keeps the independently approved active 10-task grant governing when the build rewrites its own grant to 20, identifying the original approval, passage, subject and revision.
- [test] Local manual approval, accepted target policy and independently recorded PR approval of identical terms yield equivalent evidence without a network call or a PR prerequisite.

**Files:** `src/conductor/src/engine/prd-policy-evidence.ts`, `src/conductor/src/engine/protected-artifact-seal.ts`, `src/conductor/test/engine/prd-policy-evidence.test.ts`, `src/conductor/src/engine/engineer/run-record.ts`

### Task 3: Exclude untrusted and unrelated evidence
**Story:** Story 1
**Type:** negative-path
**Dependencies:** Task 2

**Steps:**
1. Add focused unit cases in prd-policy-evidence.test.ts for the outcomes below (coverage rows c2, c3).
2. Verify RED for the missing behavior.
3. Validate repository, target ancestry, actor and grant scope before admitting clauses. Require a matching immutable content digest for referenced passages. Do not fall back to candidate files when a base read fails.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Exclude untrusted and unrelated evidence”.

**Done when:**
- [test] The evidence resolver leaves the 20-task request pending with zero automatic decisions for a default of 10 alone, a branch comment claiming approval, or a missing trusted source.
- [test] A grant for another feature has no effect even when its setting matches. A candidate-supplied approval record is ignored.

**Files:** `src/conductor/src/engine/prd-policy-evidence.ts`, `src/conductor/test/engine/prd-policy-evidence.test.ts`

### Task 4: Check expiry and supersession
**Story:** Story 6
**Type:** negative-path
**Dependencies:** Task 2

**Steps:**
1. Add focused unit cases in prd-policy-validity.test.ts for the outcomes below (coverage rows c18, c19).
2. Verify RED for the missing behavior.
3. Evaluate dated and conditional grants against trusted current state. Bind objective conditions to named witnesses, including both feature completions for a temporary two-feature grant. Compare original and current scope and approval evidence. Preserve an unresolved reason for any unknown applicable condition.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Check expiry and supersession”.

**Done when:**
- [test] The validity filter makes no automatic decision from expired or superseded grants without an applicable successor. A grant ending when both features pass expires once both passes are verified.
- [test] An unverifiable expiry condition or approval history returns the temporary grant finding to the operator with the missing evidence identified.

**Files:** `src/conductor/src/engine/prd-policy-validity.ts`, `src/conductor/test/engine/prd-policy-validity.test.ts`

### Task 5: Compare exact numerical limits
**Story:** Story 2
**Type:** happy-path
**Dependencies:** Task 2

**Steps:**
1. Add focused unit cases in prd-widening-policy.test.ts for the outcomes below (coverage rows c4, c5, c6).
2. Verify RED for the missing behavior.
3. Read the old and proposed scalar from the verified baseline and current diff for the same unambiguous setting path. Bind subject and units to the grant. Compare finite quantities mechanically. Return violation only for a strict excess and defer final disposition until conflicting constraints are checked.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Compare exact numerical limits”.

**Done when:**
- [test] For the verified 10-task ceiling the policy evaluator automatically refuses 20 without waiting for human input and reports both quantities, unit and governing grant.
- [test] Equality at 10 yields no refusal from that ceiling and no implicit permission.
- [test] A 10-minute finding against a 10-task ceiling alone requests an operator decision and performs no cross-unit comparison.

**Files:** `src/conductor/src/engine/prd-widening-policy.ts`, `src/conductor/test/engine/prd-widening-policy.test.ts`

### Task 6: Resolve competing limits and missing rules
**Story:** Story 6
**Type:** negative-path
**Dependencies:** Task 4, Task 5

**Steps:**
1. Add focused unit cases in prd-widening-policy.test.ts for the outcomes below (coverage rows c17, c20).
2. Verify RED for the missing behavior.
3. Collect every applicable rule before resolving. Eliminate only proven supersessions. Return unresolved before any decision when evidence conflicts or applicable terms may be missing. Include a bounded explanation in the pending result.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Resolve competing limits and missing rules”.

**Done when:**
- [test] With active contradictory ceilings of 10 and 20 and no established precedence the resolver leaves 15 unresolved and explains both conflicting limits to the operator.
- [test] A beneficial change without any applicable rule remains for the operator to decide. No benefit score changes the outcome.

**Files:** `src/conductor/src/engine/prd-widening-policy.ts`, `src/conductor/test/engine/prd-widening-policy.test.ts`

### Task 7: Validate bounded applicability judgments
**Story:** Story 7
**Type:** negative-path
**Dependencies:** Task 2

**Steps:**
1. Add focused unit cases in prd-policy-applicability.test.ts for the outcomes below (coverage rows c23, c24).
2. Verify RED for the missing behavior.
3. Follow parsePrdWideningReconciliation and its semantic validator for closed schema and source coverage. Add a separate versioned contract, leaving same-case parsing alone. Bind finding and clause IDs, behavior fragments, relation and cited evidence. Reject extras and duplicates. Validate the complete batch before using links.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Validate bounded applicability judgments”.

**Done when:**
- [test] The applicability parser admits a complete source-bound match against supplied explicit clauses and rejects omissions, duplicates, malformed or unsupported results and unsupplied rules without using them in any decision.
- [test] An unsolicited verdict without supporting evidence cannot create or reverse a decision. The parser grants no write capability or disposition field.

**Files:** `src/conductor/src/engine/prd-widening-contract.ts`, `src/conductor/src/engine/prd-policy-applicability.ts`, `src/conductor/test/engine/prd-policy-applicability.test.ts`

### Task 8: Connect provider-neutral applicability review
**Story:** Story 7
**Type:** happy-path
**Dependencies:** Task 7

**Steps:**
1. Add focused integration cases in step-runners-policy-applicability.test.ts for the outcomes below (coverage rows c22).
2. Verify RED for the missing behavior.
3. Add a distinct remediate request mode beside prd-widening-reconciliation. Route through executeProviderAwareSkillOneShot using declared native schema capability and the existing bounded invocation budget. Limit instructions to linking supplied facts, treating all source text as data. Use only final structured output. Preserve reconciliation and gap planning.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Connect provider-neutral applicability review”.

**Done when:**
- [test] Provider adapter fixtures through the remediate runner return the same validated requirement match for every supported schema-capable provider. Neither unsupported capability nor a missing terminal response falls back to prose.
- [test] Timeout or unavailable assessment returns a pending finding on resume without a valid result, with the reason visible and decision history unchanged.

**Files:** `src/conductor/src/engine/step-runner-types.ts`, `src/conductor/src/engine/step-runners.ts`, `src/conductor/src/engine/prd-policy-applicability.ts`, `skills/remediate/SKILL.md`, `src/conductor/test/engine/step-runners-policy-applicability.test.ts`

### Task 9: Apply explicit prohibitions and requirements
**Story:** Story 3
**Type:** happy-path
**Dependencies:** Task 6, Task 7

**Steps:**
1. Add focused unit cases in prd-widening-policy.test.ts for the outcomes below (coverage rows c7, c8, c9, c10).
2. Verify RED for the missing behavior.
3. Resolve verified links to the independently enumerated prohibitions and required invariants. Require a contradiction on the named behavior, object and scope. A missing positive instruction does not constitute a prohibition.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Apply explicit prohibitions and requirements”.

**Done when:**
- [test] The policy evaluator automatically refuses removing duration from the log line the accepted plan explicitly requires unchanged and cites the controlling passage and offending removal.
- [test] An applicable ban automatically refuses export of raw diagnostics with the cited rule. Local display alone produces no refusal under that export-only rule.
- [test] When the plan is silent and no rule governs an unplanned report, the evaluator leaves the operator to decide.

**Files:** `src/conductor/src/engine/prd-widening-policy.ts`, `src/conductor/test/engine/prd-widening-policy.test.ts`

### Task 10: Require permission for the entire finding
**Story:** Story 4
**Type:** happy-path
**Dependencies:** Task 9

**Steps:**
1. Add focused unit cases in prd-widening-policy.test.ts for the outcomes below (coverage rows c11, c12, c13).
2. Verify RED for the missing behavior.
3. Check complete coverage of each behavior against affirmative, matching permission. Preserve uncertain or contradictory findings as pending. Never convert absence of a prohibition into permission.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Require permission for the entire finding”.

**Done when:**
- [test] The evaluator automatically accepts the exact local notice under explicit full permission and records the scope of the allowance.
- [test] A local notice plus unauthorized external transmission leaves the whole finding pending with no acceptance.
- [test] An unrelated startup message remains unresolved without approval even when the numerical change is under its ceiling.

**Files:** `src/conductor/src/engine/prd-widening-policy.ts`, `src/conductor/test/engine/prd-widening-policy.test.ts`

### Task 11: Persist separately attributed policy decisions
**Story:** Story 9
**Type:** infrastructure
**Dependencies:** none

**Steps:**
1. Add focused unit cases in accepted-widenings.test.ts for the outcomes below (coverage rows c28).
2. Verify RED for the missing behavior.
3. Add a discriminated policy variant to the strict decision codec, preserving v2 human rows and existing legacy import. Use a reserved engine actor plus required origin and evidence. Reject reserved identity from human capture. Reuse the existing lease and atomic replace. Bind a content-derived finding identity even for a story.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Persist separately attributed policy decisions”.

**Done when:**
- [test] After restart the decision store returns both automatic acceptance and refusal fixtures with finding, outcome, automated origin, governing passage and revision, scope and rationale distinct from legacy human attribution.
- [test] The reader preserves human rows without invented policy evidence and rejects a malformed policy origin or absent required evidence.

**Files:** `src/conductor/src/engine/accepted-widenings.ts`, `src/conductor/src/engine/prd-widening-migration.ts`, `src/conductor/test/engine/accepted-widenings.test.ts`

### Task 12: Reject replay and stale writes
**Story:** Story 11
**Type:** negative-path
**Dependencies:** Task 11, Task 4

**Steps:**
1. Add focused unit cases in prd-widening-coordinator.test.ts for the outcomes below (coverage rows c34, c35).
2. Verify RED for the missing behavior.
3. Use the optimistic freshness boundary of coordinatePrdWidening. Snapshot the evidence tuple in Technical Approach before judgment, release locks and compare again before publication with expected store revision under lease. Invalidate changed snapshots and retry through existing recovery only.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Reject replay and stale writes”.

**Done when:**
- [test] Repeated unchanged review and outcome append no duplicate decision. The store returns the original identity on replay.
- [test] A newer human revision or changed finding, code or authority during assessment prevents the older result taking effect. The prior history remains intact.

**Files:** `src/conductor/src/engine/accepted-widenings.ts`, `src/conductor/src/engine/prd-widening-coordinator.ts`, `src/conductor/test/engine/prd-widening-coordinator.test.ts`

### Task 13: Resolve current human and policy decisions
**Story:** Story 5
**Type:** happy-path
**Dependencies:** Task 12

**Steps:**
1. Add focused unit cases in prd-widening-classification.test.ts for the outcomes below (coverage rows c14, c15, c16, c36).
2. Verify RED for the missing behavior.
3. Extend classifyPrdWideningProjection and the criterion path with a shared effective-decision selector. Preserve ordinary human criterion scope and fresh same-case binding. Require current matching evidence for policy rows everywhere, including completion and rendering. Never fall back to an older superseded outcome.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Resolve current human and policy decisions”.

**Done when:**
- [test] With fresh same-case evidence for reworded behavior the latest human refusal governs over both earlier human acceptance and a general allowance.
- [test] A different behavior sharing only a finding number or summary stays pending absent independent authority. An old policy acceptance cannot authorize another behavior under the same story criterion.
- [test] When automatic permission expires, recurrence returns to review with history intact and no stale approval in routing, rendering or completion.

**Files:** `src/conductor/src/engine/prd-widening-classification.ts`, `src/conductor/src/engine/prd-widening-context.ts`, `src/conductor/src/engine/prd-audit-routing.ts`, `src/conductor/src/engine/artifacts.ts`, `src/conductor/src/engine/rebase-fence-decision-note.ts`, `src/conductor/test/engine/prd-widening-classification.test.ts`, `src/conductor/src/engine/prd-audit-projection.ts`

### Task 14: Allow explicit human reversal
**Story:** Story 11
**Type:** happy-path
**Dependencies:** Task 13

**Steps:**
1. Add focused integration cases in conductor-prd-widening-capture.test.ts, prd-policy-revise-cli.test.ts for the outcomes below (coverage rows c33).
2. Verify RED for the missing behavior.
3. Extend existing offer capture for criterion and no-owner cases and expose a local scope-revise action even without a halt. Register detection, help and dispatch before provider boot like kickback-budget. Require interactive operator, named feature, current decision ID and revision, explicit opposite outcome and bounded rationale using cli-operator-authority. Reject stale or active mutation under existing quiescence and lease controls. Reuse validated human supersession for either origin, invalidate the old projection and re-evaluate before completion. Never clear unrelated stops, resume implicitly or create a halt to enable revision.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Allow explicit human reversal”.

**Done when:**
- [test] Through the operator command without a pending halt and subsequent audit retry, reversing either automatic outcome persists the new human decision and leaves the original outcome available for inspection.
- [test] A stale revision, machine clear or untouched pending entry cannot change stored decisions. Replayed clears cannot displace a newer operator choice.
- [test] Noninteractive or foreign-feature revision requests are refused without a decision write. A valid change emits an attributed decision event via the existing external-process event path.

**Files:** `src/conductor/src/engine/prd-widening-offers.ts`, `src/conductor/src/engine/prd-widening-capture.ts`, `src/conductor/src/engine/accepted-widenings.ts`, `src/conductor/src/engine/prd-audit-routing.ts`, `src/conductor/test/engine/conductor-prd-widening-capture.test.ts`, `src/conductor/src/engine/prd-policy-revise-cli.ts`, `src/conductor/src/cli.ts`, `src/conductor/src/cli-pre-dispatch.ts`, `src/conductor/src/index.ts`, `src/conductor/test/engine/prd-policy-revise-cli.test.ts`

### Task 15: Route policy findings through the shared audit
**Story:** Story 8
**Type:** happy-path
**Dependencies:** Task 3, Task 8, Task 10, Task 13

**Steps:**
1. Add focused integration cases in conductor-prd-widening-routing.test.ts for the outcomes below (coverage rows c21, c25, c26, c27).
2. Verify RED for the missing behavior.
3. At routeCurrentPrdAuditOverScope after prior reconciliation, feed only eligible sources through the evidence resolver, numeric checks and at most one structured applicability batch. Follow coordinatePrdWidening for case publication. Save original evidence, then decision, then binding. Refresh the classification before returning. Use real conductor fixtures with controlled provider adapters.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Route policy findings through the shared audit”.

**Done when:**
- [test] A conductor audit with a permitted notice, 10-to-20 breach and unsupported addition durably preserves one acceptance and one refusal, offers only the third for decision and dispatches no rework past that pending choice.
- [test] With a verified explicit written match, the conductor follows the requirement across supported providers. Verified local grants work offline without a PR or CI, and an invalid assessment creates no authority.
- [test] Interrupting after one decision and resuming preserves the saved decision exactly once and still blocks on outstanding choices. A refused plus undecided pair cannot start rework.

**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/prd-widening-coordinator.ts`, `src/conductor/src/engine/prd-widening-policy.ts`, `src/conductor/src/engine/prd-policy-evidence.ts`, `src/conductor/src/engine/prd-policy-applicability.ts`, `src/conductor/src/engine/prd-audit-routing.ts`, `src/conductor/test/engine/conductor-prd-widening-routing.test.ts`, `src/conductor/src/engine/prd-widening-context.ts`

### Task 16: Block incomplete publication
**Story:** Story 9
**Type:** negative-path
**Dependencies:** Task 15

**Steps:**
1. Add focused integration cases in prd-audit-recorded-projection.test.ts for the outcomes below (coverage rows c29, c30).
2. Verify RED for the missing behavior.
3. Project automated attribution and rationale only after a successful durable transition. Reuse existing named recovery on storage or projection errors. Keep source evidence by decision identity and invalidate stale projections. Exercise faults via the conductor audit path.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Block incomplete publication”.

**Done when:**
- [test] Unavailable storage, exhausted space or a failed write leaves the review blocked, the unrecorded outcome ineffective and no successful decision reported.
- [test] A saved decision that cannot be projected blocks progress with recovery instructions. After restart the operator can distinguish automation and inspect the finding, outcome, evidence and rationale.

**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/prd-audit-verdict-store.ts`, `src/conductor/src/engine/prd-widening-recovery.ts`, `src/conductor/src/engine/prd-audit-routing.ts`, `src/conductor/test/engine/prd-audit-recorded-projection.test.ts`

### Task 17: Publish finding observations on the existing spine
**Story:** Story 10
**Type:** infrastructure
**Dependencies:** Task 15

**Steps:**
1. Add focused integration cases in prd-widening-events.test.ts for the outcomes below.
2. Verify RED for the missing behavior.
3. Extend the existing typed event union with an evaluation observation, declare sinks and emit via ConductorEventEmitter for every eligible finding including unresolved, reused and failed outcomes. Use stable scoped identity in Technical Approach. Emit automatic success only after durable publication.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Publish finding observations on the existing spine”.

**Done when:**
- [test] Conductor events persisted by EventPersister retain one stable identity for repeated halts and a distinct identity when a display number is reused for different behavior.
- [test] Event records distinguish pending, manual and automated outcomes without raw grant passages. A failed store write emits no automatic success.

**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/src/types/events.ts`, `src/conductor/src/engine/event-sinks.ts`, `src/conductor/test/engine/prd-widening-events.test.ts`

### Task 18: Show distinct coverage in the feature report
**Story:** Story 10
**Type:** happy-path
**Dependencies:** Task 17

**Steps:**
1. Add focused integration cases in report-renderer.test.ts for the outcomes below (coverage rows c31, c32).
2. Verify RED for the missing behavior.
3. Add a scoped aggregation to renderReport using parseEvents. Count unique evaluated findings and those durably resolved by policy, once each. Keep halt counts separate and leave older reports with no observations free of fabricated rates.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Show distinct coverage in the feature report”.

**Done when:**
- [test] The report entry point reads two distinct findings with one automatically resolved and three stops for the other and reports 1/2 automatic plus three separate stops.
- [test] Adding a third behavior without authority under a reused display number changes the reported denominator to three and leaves the automatic count at one.

**Files:** `src/conductor/src/engine/report-renderer.ts`, `src/conductor/test/engine/report-renderer.test.ts`

### Task 19: Preserve bounded routing across both SHIP paths
**Story:** Story 12
**Type:** happy-path
**Dependencies:** Task 16

**Steps:**
1. Add focused integration cases in conductor-prd-widening-routing.test.ts for the outcomes below (coverage rows c37, c38, c39).
2. Verify RED for the missing behavior.
3. Carry policy refusal evidence into the existing all-refused route. Preserve original case snapshots, decision IDs, one remediation admission and the current caps. Reuse routeCurrentPrdAudit for serial and grouped routes. Keep projection and plan-gap precedence.
4. Verify GREEN for the affected selectors.
5. Commit the behavior and evidence together as “Preserve bounded routing across both SHIP paths”.

**Done when:**
- [test] Serial and grouped conductor runs with all blockers validly refused and room for rework take the same bounded removal or repair route and charge the same allowance as manual refusal.
- [test] Exhausted allowance or missing refusal evidence keeps progress blocked without additional work.
- [test] An independent blocking plan gap still stops both review modes despite an authorized finding. No acceptance bypasses that gap.

**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/prd-widening-refusal-rework.ts`, `src/conductor/src/engine/prd-audit-routing.ts`, `src/conductor/test/engine/conductor-prd-widening-routing.test.ts`

## Integration Points

Task 1 owns manual approval capture. Task 8 owns structured provider dispatch. Task 14 owns human revision. Task 15 owns shared adjudication and resume. Task 16 owns failed publication and inspection. Tasks 17 and 18 own event delivery and report aggregation respectively. Task 19 owns bounded remediation and parity between SHIP modes.

## Coverage Check

Rows c1 through c39 follow story order. Each cited check is a required assertion in its task’s test layer.

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given an independently approved written grant of 10 tasks that is still active, when a build edits its own grant to 20, then the original limit of 10 governs the review. | 2 | "[test] The evidence resolver keeps the independently approved active 10-task grant governing when the build rewrites its own grant to 20, identifying the original approval, passage, subject and revision." | diff-local |
| Story 1 negative: Given only a default value of 10 or a branch comment claiming operator approval, when a change requests 20, then the finding stays pending without an automatic decision. | 3 | "[test] The evidence resolver leaves the 20-task request pending with zero automatic decisions for a default of 10 alone, a branch comment claiming approval, or a missing trusted source." | diff-local |
| Story 1 negative: Given a grant restricted to another feature, when the same setting changes here, then that grant has no effect. | 3 | "[test] A grant for another feature has no effect even when its setting matches. A candidate-supplied approval record is ignored." | diff-local |
| Story 2 happy: Given a verified ceiling of 10 tasks, when a change raises that allowance to 20, then the finding is automatically refused without waiting for me. | 5 | "[test] For the verified 10-task ceiling the policy evaluator automatically refuses 20 without waiting for human input and reports both quantities, unit and governing grant." | diff-local |
| Story 2 negative: Given the same ceiling, when the proposed allowance equals 10, then the ceiling produces no refusal. | 5 | "[test] Equality at 10 yields no refusal from that ceiling and no implicit permission." | diff-local |
| Story 2 negative: Given a limit of 10 tasks, when a finding concerns 10 minutes and no other rule applies, then the review requests a decision. | 5 | "[test] A 10-minute finding against a 10-task ceiling alone requests an operator decision and performs no cross-unit comparison." | diff-local |
| Story 3 happy: Given an accepted plan requiring a specific log line to retain its content, when the change removes its duration, then the review automatically refuses the change. | 9 | "[test] The policy evaluator automatically refuses removing duration from the log line the accepted plan explicitly requires unchanged and cites the controlling passage and offending removal." | diff-local |
| Story 3 happy: Given an applicable prohibition on exporting raw diagnostics, when a finding adds that export, then the review automatically refuses it. | 9 | "[test] An applicable ban automatically refuses export of raw diagnostics with the cited rule. Local display alone produces no refusal under that export-only rule." | diff-local |
| Story 3 negative: Given a plan silent on additional reports, when the build adds an unplanned report with no governing rule, then the operator decides. | 9 | "[test] When the plan is silent and no rule governs an unplanned report, the evaluator leaves the operator to decide." | diff-local |
| Story 3 negative: Given a prohibition limited to external export, when a finding concerns local display alone and no other rule applies, then the prohibition produces no refusal. | 9 | "[test] An applicable ban automatically refuses export of raw diagnostics with the cited rule. Local display alone produces no refusal under that export-only rule." | diff-local |
| Story 4 happy: Given explicit permission to display a particular local notice, when the entire finding is that notice, then the review automatically accepts it. | 10 | "[test] The evaluator automatically accepts the exact local notice under explicit full permission and records the scope of the allowance." | diff-local |
| Story 4 negative: Given the same permission, when the finding also includes sending the notice externally without authority, then the whole finding stays pending. | 10 | "[test] A local notice plus unauthorized external transmission leaves the whole finding pending with no acceptance." | diff-local |
| Story 4 negative: Given a change below a task ceiling, when it introduces an unrelated startup message without approval, then the message remains unresolved. | 10 | "[test] An unrelated startup message remains unresolved without approval even when the numerical change is under its ceiling." | diff-local |
| Story 5 happy: Given a human acceptance later revised to refusal, when the same behavior recurs with fresh evidence under different wording, then the refusal governs even if a general allowance would permit it. | 13 | "[test] With fresh same-case evidence for reworded behavior the latest human refusal governs over both earlier human acceptance and a general allowance." | diff-local |
| Story 5 negative: Given a new behavior sharing only an earlier finding number or summary, when it lacks independent authority, then it stays pending. | 13 | "[test] A different behavior sharing only a finding number or summary stays pending absent independent authority. An old policy acceptance cannot authorize another behavior under the same story criterion." | diff-local |
| Story 5 negative: Given a policy acceptance for a particular behavior, when a different behavior appears under the same story criterion, then the old acceptance cannot authorize it. | 13 | "[test] A different behavior sharing only a finding number or summary stays pending absent independent authority. An old policy acceptance cannot authorize another behavior under the same story criterion." | diff-local |
| Story 6 happy: Given two applicable grants with contradictory limits of 10 and 20 and no established precedence, when the proposal is 15, then I receive an unresolved finding explaining the conflict. | 6 | "[test] With active contradictory ceilings of 10 and 20 and no established precedence the resolver leaves 15 unresolved and explains both conflicting limits to the operator." | diff-local |
| Story 6 negative: Given an expired or superseded grant with no applicable successor, when the finding is evaluated, then no automatic decision is made. | 4 | "[test] The validity filter makes no automatic decision from expired or superseded grants without an applicable successor. A grant ending when both features pass expires once both passes are verified." | diff-local |
| Story 6 negative: Given a temporary grant dependent on unfinished work, when its expiry condition or approval history cannot be verified, then the operator must decide. | 4 | "[test] An unverifiable expiry condition or approval history returns the temporary grant finding to the operator with the missing evidence identified." | diff-local |
| Story 6 negative: Given a beneficial change with no applicable rule, when reviewed, then the operator must decide. | 6 | "[test] A beneficial change without any applicable rule remains for the operator to decide. No benefit score changes the outcome." | diff-local |
| Story 7 happy: Given an explicit written requirement with a verified match, when the review completes, then the decision follows that requirement across supported providers. | 15 | "[test] With a verified explicit written match, the conductor follows the requirement across supported providers. Verified local grants work offline without a PR or CI, and an invalid assessment creates no authority." | diff-local |
| Story 7 negative: Given a required applicability assessment that times out or is unavailable, when review resumes without a valid result, then the finding remains pending. | 8 | "[test] Timeout or unavailable assessment returns a pending finding on resume without a valid result, with the reason visible and decision history unchanged." | diff-local |
| Story 7 negative: Given an incomplete, malformed or unsupported assessment or one citing an unsupplied rule, when evaluated, then no decision relies on it. | 7 | "[test] The applicability parser admits a complete source-bound match against supplied explicit clauses and rejects omissions, duplicates, malformed or unsupported results and unsupplied rules without using them in any decision." | diff-local |
| Story 7 negative: Given an assessment offering its own verdict without valid supporting evidence, when evaluated, then it cannot create or reverse a decision. | 7 | "[test] An unsolicited verdict without supporting evidence cannot create or reverse a decision. The parser grants no write capability or disposition field." | diff-local |
| Story 8 happy: Given three independent findings with complete permission, an exceeded ceiling and no applicable policy respectively, when reviewed together, then one acceptance and one refusal are preserved and only the third requires my decision. | 15 | "[test] A conductor audit with a permitted notice, 10-to-20 breach and unsupported addition durably preserves one acceptance and one refusal, offers only the third for decision and dispatches no rework past that pending choice." | diff-local |
| Story 8 negative: Given the same review interrupted after saving a decision, when resumed, then the saved decision survives and outstanding choices still block progress. | 15 | "[test] Interrupting after one decision and resuming preserves the saved decision exactly once and still blocks on outstanding choices. A refused plus undecided pair cannot start rework." | diff-local |
| Story 8 negative: Given a refused finding alongside an undecided finding, when rework is considered, then rework cannot bypass the pending choice. | 15 | "[test] Interrupting after one decision and resuming preserves the saved decision exactly once and still blocks on outstanding choices. A refused plus undecided pair cannot start rework." | diff-local |
| Story 9 happy: Given an automatic acceptance or refusal, when I inspect it after restart, then I can identify the finding, outcome, automated origin, supporting evidence and rationale. | 11 | "[test] After restart the decision store returns both automatic acceptance and refusal fixtures with finding, outcome, automated origin, governing passage and revision, scope and rationale distinct from legacy human attribution." | diff-local |
| Story 9 negative: Given an unavailable decision store, exhausted storage or failed write, when recording cannot finish, then review stays blocked and the unrecorded outcome has no effect. | 16 | "[test] Unavailable storage, exhausted space or a failed write leaves the review blocked, the unrecorded outcome ineffective and no successful decision reported." | diff-local |
| Story 9 negative: Given a saved decision that cannot be reflected in the current review, when progress is attempted, then the review blocks for recovery. | 16 | "[test] A saved decision that cannot be projected blocks progress with recovery instructions. After restart the operator can distinguish automation and inspect the finding, outcome, evidence and rationale." | diff-local |
| Story 10 happy: Given two findings of which one is automatically resolved, when the other halts three times, then the reported automatic share is one of two distinct findings. | 18 | "[test] The report entry point reads two distinct findings with one automatically resolved and three stops for the other and reports 1/2 automatic plus three separate stops." | diff-local |
| Story 10 negative: Given a third behavior reusing a previous display number, when reviewed without authority, then the denominator increases to three and the automatic count remains one. | 18 | "[test] Adding a third behavior without authority under a reused display number changes the reported denominator to three and leaves the automatic count at one." | diff-local |
| Story 11 happy: Given an automatic acceptance or refusal, when I explicitly reverse it and the review retries, then my revision persists with the original outcome available for inspection. | 14 | "[test] Through the operator command without a pending halt and subsequent audit retry, reversing either automatic outcome persists the new human decision and leaves the original outcome available for inspection." | diff-local |
| Story 11 negative: Given a review repeated with unchanged evidence, when the same outcome is reached, then no duplicate decision is recorded. | 12 | "[test] Repeated unchanged review and outcome append no duplicate decision. The store returns the original identity on replay." | diff-local |
| Story 11 negative: Given a newer operator decision or a change in the finding, code or authority during assessment, when an older result returns, then it cannot take effect. | 12 | "[test] A newer human revision or changed finding, code or authority during assessment prevents the older result taking effect. The prior history remains intact." | diff-local |
| Story 11 negative: Given an automatic permission that has since expired, when the same behavior recurs without other authority, then it returns to review with its history intact. | 13 | "[test] When automatic permission expires, recurrence returns to review with history intact and no stale approval in routing, rendering or completion." | diff-local |
| Story 12 happy: Given all remaining blockers validly refused and rework available, when either serial or grouped review completes, then the existing bounded removal or repair process applies. | 19 | "[test] Serial and grouped conductor runs with all blockers validly refused and room for rework take the same bounded removal or repair route and charge the same allowance as manual refusal." | diff-local |
| Story 12 negative: Given an exhausted rework allowance or missing refusal evidence, when the review encounters a refusal, then progress stays blocked without additional work. | 19 | "[test] Exhausted allowance or missing refusal evidence keeps progress blocked without additional work." | diff-local |
| Story 12 negative: Given an authorized finding alongside an independent blocking plan gap, when either review mode runs, then the gap still blocks progress. | 19 | "[test] An independent blocking plan gap still stops both review modes despite an authorized finding. No acceptance bypasses that gap." | diff-local |

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D1 | no-change | none | Stories retain authority for intent and existing product traceability. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D2 | no-change | none | Tier and audit scheduling stay unchanged. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D3 | no-change | none | Typed grades remain unchanged. Only dispositions after classification change. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D4 | task | task-15 | With a verified explicit written match, the conductor follows the requirement across supported providers. Verified local grants work offline without a PR or CI, and an invalid assessment creates no authority. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D5 | task | task-19 | Serial and grouped conductor runs with all blockers validly refused and room for rework take the same bounded removal or repair route and charge the same allowance as manual refusal. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D6 | no-change | none | The existing growth ledger remains the only charge path. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D7 | task | task-19 | An independent blocking plan gap still stops both review modes despite an authorized finding. No acceptance bypasses that gap. |
| adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback#D8 | task | task-16 | A saved decision that cannot be projected blocks progress with recovery instructions. After restart the operator can distinguish automation and inspect the finding, outcome, evidence and rationale. |
| adr-2026-08-24-over-scope-decision-block-and-durable-refusals#D1 | task | task-13 | When automatic permission expires, recurrence returns to review with history intact and no stale approval in routing, rendering or completion. |
| adr-2026-08-24-over-scope-decision-block-and-durable-refusals#D2 | task | task-15 | A conductor audit with a permitted notice, 10-to-20 breach and unsupported addition durably preserves one acceptance and one refusal, offers only the third for decision and dispatches no rework past that pending choice. |
| adr-2026-08-24-over-scope-decision-block-and-durable-refusals#D3 | task | task-14 | A stale revision, machine clear or untouched pending entry cannot change stored decisions. Replayed clears cannot displace a newer operator choice. |
| adr-2026-08-24-over-scope-decision-block-and-durable-refusals#D4 | task | task-11 | After restart the decision store returns both automatic acceptance and refusal fixtures with finding, outcome, automated origin, governing passage and revision, scope and rationale distinct from legacy human attribution. |
| adr-2026-08-24-over-scope-decision-block-and-durable-refusals#D5 | task | task-11 | The reader preserves human rows without invented policy evidence and rejects a malformed policy origin or absent required evidence. |
| adr-2026-08-24-over-scope-decision-block-and-durable-refusals#D6 | task | task-19 | Exhausted allowance or missing refusal evidence keeps progress blocked without additional work. |
| adr-2026-08-24-over-scope-decision-block-and-durable-refusals#D7 | task | task-16 | Unavailable storage, exhausted space or a failed write leaves the review blocked, the unrecorded outcome ineffective and no successful decision reported. |
| adr-2026-08-24-over-scope-decision-block-and-durable-refusals#D8 | task | task-17 | Conductor events persisted by EventPersister retain one stable identity for repeated halts and a distinct identity when a display number is reused for different behavior. |
| adr-2026-09-07-durable-prd-widening-decision-reconciliation#D1 | task | task-11 | After restart the decision store returns both automatic acceptance and refusal fixtures with finding, outcome, automated origin, governing passage and revision, scope and rationale distinct from legacy human attribution. |
| adr-2026-09-07-durable-prd-widening-decision-reconciliation#D2 | no-change | none | The existing remediation case domain and build-review suppression storage stay separate. |
| adr-2026-09-07-durable-prd-widening-decision-reconciliation#D3 | task | task-14 | A stale revision, machine clear or untouched pending entry cannot change stored decisions. Replayed clears cannot displace a newer operator choice. |
| adr-2026-09-07-durable-prd-widening-decision-reconciliation#D4 | task | task-11 | The reader preserves human rows without invented policy evidence and rejects a malformed policy origin or absent required evidence. |
| adr-2026-09-07-durable-prd-widening-decision-reconciliation#D5 | task | task-13 | With fresh same-case evidence for reworded behavior the latest human refusal governs over both earlier human acceptance and a general allowance. |
| adr-2026-09-07-durable-prd-widening-decision-reconciliation#D6 | task | task-8 | Provider adapter fixtures through the remediate runner return the same validated requirement match for every supported schema-capable provider. Neither unsupported capability nor a missing terminal response falls back to prose. |
| adr-2026-09-07-durable-prd-widening-decision-reconciliation#D7 | task | task-8 | Timeout or unavailable assessment returns a pending finding on resume without a valid result, with the reason visible and decision history unchanged. |
| adr-2026-09-07-durable-prd-widening-decision-reconciliation#D8 | task | task-12 | A newer human revision or changed finding, code or authority during assessment prevents the older result taking effect. The prior history remains intact. |
| adr-2026-09-07-durable-prd-widening-decision-reconciliation#D9 | task | task-17 | Event records distinguish pending, manual and automated outcomes without raw grant passages. A failed store write emits no automatic success. |
| adr-2026-09-07-durable-prd-widening-decision-reconciliation#D10 | no-change | none | The historic delivery boundary remains in place for prior reconciliation. Policy authority is separate. |
| adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework#D1 | task | task-19 | Serial and grouped conductor runs with all blockers validly refused and room for rework take the same bounded removal or repair route and charge the same allowance as manual refusal. |
| adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework#D2 | task | task-19 | Exhausted allowance or missing refusal evidence keeps progress blocked without additional work. |
| adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework#D3 | no-change | none | Removal-only planner output and its single appender are unchanged. |
| adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework#D4 | no-change | none | No changes to task IDs, append seam or cap accounting. |
| adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework#D5 | task | task-19 | Exhausted allowance or missing refusal evidence keeps progress blocked without additional work. |
| adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework#D6 | task | task-19 | Serial and grouped conductor runs with all blockers validly refused and room for rework take the same bounded removal or repair route and charge the same allowance as manual refusal. |
| adr-2026-12-13-explicit-policy-over-scope-authority#D1 | task | task-2 | The evidence resolver keeps the independently approved active 10-task grant governing when the build rewrites its own grant to 20, identifying the original approval, passage, subject and revision. |
| adr-2026-12-13-explicit-policy-over-scope-authority#D2 | task | task-15 | With a verified explicit written match, the conductor follows the requirement across supported providers. Verified local grants work offline without a PR or CI, and an invalid assessment creates no authority. |
| adr-2026-12-13-explicit-policy-over-scope-authority#D3 | task | task-11 | After restart the decision store returns both automatic acceptance and refusal fixtures with finding, outcome, automated origin, governing passage and revision, scope and rationale distinct from legacy human attribution. |
| adr-2026-12-13-explicit-policy-over-scope-authority#D4 | task | task-18 | The report entry point reads two distinct findings with one automatically resolved and three stops for the other and reports 1/2 automatic plus three separate stops. |

## Verification

Check all 39 rows against scoped evidence. Ensure failed or stale authorization cannot produce an acceptance, a counted automatic success or unauthorized rework. Aggregate verification remains with the configured gate.
