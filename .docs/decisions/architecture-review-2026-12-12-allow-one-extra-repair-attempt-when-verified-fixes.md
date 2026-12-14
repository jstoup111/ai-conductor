# Architecture Review: One extra repair attempt for verified progress

**Date:** 2026-12-12
**Mode:** Medium, lightweight
**Inputs reviewed:** #3746, approved PRD FR-1 through FR-9, approved sequence, feature scope and existing settlement decisions.
**Verdict:** APPROVED WITH CONDITIONS

## Feasibility

- Verified 100% in remediation-caps.ts and config.ts. The two review gates have separate configurable lap limits. Add one project opt-in, absent means disabled. Preserve configured, tier-derived and manually raised limits.
- Verified 100% in conductor.ts and as-built-case-reconciliation.ts. The ordinary as-built approval path resolves open cases together. A blocked review needs separate explicit evidence for individual closures. Reuse normal review calls and typed contracts. Never derive progress from absence or rewrite the verdict.
- Verified 100% in kickback-ledger.ts and routing/round-receipt.ts. Both settlement paths project per-gate charges and growth. Routed settlement can precede ledger projection. An independent check in review alone would race. Use existing settlement identities and the lease.
- Feasibility assessment 95% inferred from those seams. The main cost is additional review context. Bound the evidence and refuse an exception whenever completeness cannot be established. No external service or provider-specific behavior is required.

## Alignment

Reuse the validation group join (adr-2026-07-10-validation-group-join), lease and operator recovery (adr-2026-08-29-kickback-budget-recovery-uses-needs-human-halt-class), and fail-closed reads (adr-2026-08-31-kickback-ledger-read-fails-closed). Existing decisions bound the two gates independently. None owns a shared, nonrenewable exception. The proposed ADR adds that durable transition and preserves the routed receipt commit point.

## Wiring Surface

Paths below are relative to src/conductor/src unless otherwise stated.

- types/config.ts and engine/config.ts expose and validate the project opt-in consumed by engine/conductor.ts at review and settlement.
- engine/step-runners.ts and engine/as-built-projection.ts supply prior evidence to existing review calls. Repository skills/prd-audit/SKILL.md and skills/architecture-review/SKILL.md define the reviewing responsibilities. engine/prd-audit-contract.ts and engine/as-built-contract.ts validate the returned comparisons for the conductor's join.
- For a configured threshold only, the settlement check reads computeCostRollup from engine/cost-rollup.ts at the feature root. Verified in source (100%). A valid empty history can have zero unmetered records, so require recorded dispatches in addition to complete costs. Existing provider metering stays unchanged.
- engine/remediation-caps.ts supplies the shared eligibility decision to engine/kickback-ledger.ts for pending repair settlement and engine/routing/round-receipt.ts for routed settlement and recovery. All existing prechecks must agree with settlement without spending the grant early.
- engine/conductor.ts associates verification with the charge. types/events.ts and engine/event-sinks.ts carry grant and outcome through the existing emitter and persister. engine/kickback-budget-view.ts presents them in inspection and daemon status.

## ADRs Created

[One feature-wide settlement decision](adr-2026-12-12-verified-progress-extension.md) was approved by the operator on 2026-12-12.

## Conditions

1. Satisfied before stories. The operator approved the shared settlement decision and the four exhaustion clauses now reference it. Conflict review also qualified the manual recovery decision D5 for preauthorized repairs before a halt. Persistent refusal still stops before planning under the 2026-10-03 refusal decision D5.
2. Preserve existing projects and in-flight repairs without trustworthy comparison evidence. Never infer a grant from a legacy or damaged record.
3. Demonstrate one charge across competing requests, combined gates, restarts and routed receipt replay. Verify that a refused grant leaves other limits and operator recovery intact.
4. Show unverified, pass, partial and stalled outcomes through normal verification and existing operator views.

## Overlap

The advisory scan reported 15 distinct sibling branch names across local and remote refs. Shared areas include conductor, ledger, route settlement, configuration and event wiring. Review the restack raise and revalidation budget changes before planning. File overlap alone establishes no dependency.
