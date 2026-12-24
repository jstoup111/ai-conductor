# ADR: One-use task recovery after a completed BUILD loses evidence

**Date:** 2026-12-24
**Status:** APPROVED
**Deciders:** Operator option A on #3747 and Composer

## Context

The normal task close can settle repair obligations and write live state. Running it and rolling back would expose changes during verification. A disposable checkout risks losing local evidence and would touch branch metadata. A proposed test patch requires separate coverage attribution.

## Decision

1. **Single local authorization.** A local interactive operator explicitly requests one exact task correction with its indexed committed test citations and rationale. Only an engine-issued completed BUILD evidence halt after rebase can own this allowance. Persist one immutable generation per new halt and consume before checking the candidate, under exclusive feature authority. Refuse missing or incompatible authority. Never key the allowance by mutable evidence or supplied arguments.
2. **Preparation without effects.** Share the ordinary task close verifier up to its first mutation. Prepare one row in memory. Require mechanically verified committed citations and existing approved closure for that exact remediation close where applicable. Refuse any open obligation for the target, missing proof, pending judgement, waiver, unrelated decision or required change outside that row. No provider, tests, branch changes, or external calls. The trial checks eligibility for the correction. Only live revalidation decides BUILD.
3. **Publish once.** Revalidate operator, generation, feature and absence of durable child state, tip, plan, story, evidence, decisions and candidate immediately before atomic publication through the task owner. Invalidate on uncertainty or drift. Never recover an interrupted write by replay. Run the original live post-rebase BUILD predicate under the same scope before permitting normal clearance. Keep the halt for manual clearance even on success. After refusal ordinary human recovery remains available subject to fresh gate verification after possible application.
4. **Account for uncertainty.** Persist attempt and gate outcomes through the shared event stream. A reserved attempt without terminal proof is spent. At next recovery or clearance reconcile under lease, report the interrupted phase and verify live state if application was possible. Never claim success from missing history.

## Consequences

Authority is durable operational state under event-spine exception C. Occurrences use ConductorEvent only. Operators still own test changes and decisions. An interruption can cost the allowance. Existing task close and rebase accounting remain authoritative.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | completeTaskDoneWhen checks committed test references before closing obligations and publishing task status in task-progress.ts. | verified | 100% | yes | Need a different isolation point. | Verified in source |
| A2 | Both completed BUILD evidence halt producers run after stacked handling returns in conductor.ts and daemon-rekick.ts. Durable child state is ineligible. | verified | 100% | yes | Need a child-specific verifier. | Verified in source |
| A3 | The BUILD predicate invokes seedTaskStatus in artifacts.ts. | verified | 100% | yes | Review the live verification boundary. | Verified in source |
