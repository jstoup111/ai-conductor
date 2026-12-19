# Track: Execute routed late-gate repairs on the stack leaf

Track: technical

Scope boundary: For jstoup111/ai-conductor#3653, run opted-in stacked audit repairs on the leaf while preserving routing, owner evidence, per-host gates and recovery. No per-host exit restack in this mode. Block publication of deferred work. Keep existing defaults, operator repairs, revalidation and ordinary builds. #3860 owns placement, revalidation for publication and eventual default enablement. #3861 owns reporting.

This is shared, provider-independent execution machinery used by consumer projects. No skill or registration changes. Operator approved this split and approach A on 2026-12-17. Immediate activation would strand existing stacks before #3860. Merging between children still propagates changes each round. Splitting an entire feature at publish would replace the routing and child lifecycle we need to preserve.

Verified (100%, source inspection) that the parked #3684 execution-child.ts selects a child branch for a routed non-leaf and #3778 withdrew the original spec. Neither the parked code nor the withdrawn ADR is a prerequisite. Real dispatch through Conductor is the acceptance boundary.
