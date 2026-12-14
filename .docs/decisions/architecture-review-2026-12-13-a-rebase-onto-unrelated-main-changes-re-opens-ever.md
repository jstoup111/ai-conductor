# Architecture Review: Keep valid reviews across replay

**Date:** 2026-12-13
**Inputs reviewed:** [Technical scope](../track/a-rebase-onto-unrelated-main-changes-re-opens-ever.md), [approved diagram](../architecture/a-rebase-onto-unrelated-main-changes-re-opens-ever.md), #3750
**Verdict:** APPROVED

## Feasibility

The engine can make this decision with the current TypeScript, injected Git runner and structured review adapters. The issue reports four kickbacks together. Source inspection establishes the following distinct decision points, without establishing the cause of any particular historical kickback.

| Intent | Verified basis | Required change |
|---|---|---|
| Keep valid passes | Both replay drivers call classifyReplayGateInvalidation. A candidate must still bind to the original verdict. | Check the scope of evidence before applying the decision. Use the same binding at completion, resume and finish. |
| Narrow build review | decideBuildReviewReviewScope forces full review on base change. settledBuildReviewHunks separately filters prior laps by base. | Change both predicates together. Keep the full mechanical preflight and existing open finding rules. |
| Narrow audit | PrdAuditProjection carries criterion IDs, text, requirement and task associations. Judgments cite task IDs and free text. | Require explicit, validated evidence references per criterion. Free text cannot prove independence. |
| Narrow architecture review | AsBuiltProjection carries hunks, omitted files, diagrams, decisions and policy. Findings alone do not enumerate passed checks. | Bind each enabled check to its covered components, including successful checks. Keep global checks global where the impact cannot be partitioned. |
| Protect combined behavior | FullSuiteVerifier owns drift tolerance under [D3–D6](adr-2026-08-28-test-suite-drift-budget-and-verification-mode.md). | Preserve its inspection, recorded coverage, retry and repair paths. Neither a partial review nor a clean replay waives a required run. |

## Complexity

Large. Estimate 16 tasks across evidence and validation (3), rebase and restack decisions (3), build frontier (2), audit and architecture projections and joins (4), recovery and finish (2), reporting and operator documentation (2). Each area includes its boundary proof. One specification keeps the readers and writers consistent. No new service, dependency, public setting, backfill or shared worktree resource is required.

## Alignment

The [selective verification decision](adr-2026-09-11-selective-post-rebase-verification.md) D2–D7 owns replay proof, state writes, freshness and event delivery. Keep the [restack journal](adr-2026-10-10-stacked-restack-journaled-replay.md) D8–D10, including separate child and whole-stack identities, existing normalization, obligations and budgets. The diagram shows logical dependencies. Existing transition owners retain dispatch order.

Git access stays behind the injected runner of selective verification D2. The existing regrade and managed review runners retain provider selection, bounded inputs and validated structured results. No new external call site or direct provider process is needed. Production authority remains filesystem-backed in the appropriate worktree and child. Persist digests and validated references, exclude raw evidence text from telemetry, and reject out-of-scope paths.

## Domain Integrity

Parse versioned evidence once into gate-specific unit identities. Model outcomes as an exhaustive union of preserve, review a nonempty subset, or full review, each with a reason. A candidate cannot satisfy a gate. The transition must validate the original attempt, current inputs and completed operation. Missing or malformed optional reuse evidence disables reuse without converting a failed review into a pass.

## Wiring Surface

Paths below are relative to src/conductor/src/engine unless specified.

| Owner | Production caller and responsibility |
|---|---|
| gate-invalidation.ts, rebase-regrade-judgement.ts | rebase.ts applyRebaseVerdicts and restack/restack-transition.ts applyRestackTransition and queueInvalidation consume the shared decision for their own revision ranges. |
| gate-verdicts.ts, gate-code-validity.ts | rebase-transition.ts applyRebaseTransition and completeInterruptedRebaseOperation bind and reconcile the decision. conductor.ts completion and finish paths consume the same validated authority. |
| build-review-artifacts.ts, build-review-review-frontier.ts | The build reviewer records scope and applies validated settlement before rubric projection. |
| prd-audit-projection.ts, prd-audit-contract.ts, prd-audit-verdict-store.ts | step-runners.ts selects criteria, validates coverage and persists the complete audit before existing routing. |
| as-built-projection.ts, as-built-contract.ts, as-built-verdict-store.ts | step-runners.ts selects enabled check/component pairs and reconciles complete coverage before persistence and routing. |
| ../types/events.ts | Existing rebase and restack emitters report applied choices through ConductorEvent. Gate records alone authorize reuse. |

## Risks

| Risk | Type | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| Same hunk depends on a changed helper | Technical | Medium | High | Include context and dependency evidence. Widen when independence is unknown. |
| Interrupted application revives an old pass | Data | Medium | High | Recheck attempt and operation at every consuming boundary. New failures win. |
| Scoped output drops an obligation | Integration | Medium | High | Require exact disjoint coverage and keep global checks, unresolved findings and no-owner observations. |
| Large diffs exhaust projection limits | Performance | Medium | Medium | Index inputs once per replay, bound the evidence and reuse existing overflow handling. Never infer success from truncation. |

## ADRs Created

[Preserve verified review coverage across replay](adr-2026-12-13-review-coverage-across-replay.md) governs the new durable evidence and scoped join. The operator approved the cross-base exception to build review D2–D3 and the narrowing of the October regrade judgment. The existing rules still govern ordinary laps and all unrelated gates.
