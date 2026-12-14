---
slug: prd-audit-halts-needs-human-when-as-built-case-his
spec_hash: 9f475e9ce682cf314284ee41b811fc3889958f6944fbdc9ffe147ece7c57b291
pr: https://github.com/jstoup111/ai-conductor/pull/3754
shipped: 2026-12-14
engine_version: 20261213T194418Z-c330fbb41791
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "The trailer rationale holds: Task 4 requires conductor-level tests with a failing history writer, and the plan's injected dependencies parameter is otherwise unreachable from the Conductor. Production leaves it unset and uses the real filesystem."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-2
    summary: "No plan task calls for this line-wrapping. It enlarges the diff but changes no types, operator-visible output, CLI result or persisted state."
    accepted: false
    authority: engine
  - gate: architecture_review_as_built
    finding: "as-built:f846b3d8-5ac8-4284-8714-41508036a212:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-10-28-as-built-finding-reconciliation decision 2"
    outcome: remediated
    summary: "Verified, 99% confidence: D2 requires source reconciliation reasons in prior-case evidence. remediation-projection.ts:566–571 drops each source's reason, and the new snapshot writer persists that incomplete representation into both active history (:348, :359) and resolved history (:354, :360). Preserve source reasons in both history files."
---

## Cost
input: 4117736
output: 323877
cache_read: 81122414
cache_creation: 3283966
cost_usd: 58.0826
dispatches: 77
retries: 14
halts: 7
unmetered: count: 4, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 4117464, output: 218361, cache_read: 67263616, cache_creation: 0, cost_usd: 26.9277, dispatches: 52, cost_unmetered: 0
  claude: input: 272, output: 105516, cache_read: 13858798, cache_creation: 3283966, cost_usd: 31.1549, dispatches: 25, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","e5677ea6-f817-4f9d-97dd-3d67f3467b10","lifecycle-step","finish"]

## Build Review
laps_to_pass: 4
skipped: 7
cache_hits: 0
infrastructure_failures: 1
rubrics:
  eventSpine: failures: 3, judged: 7
  implementationQuality: failures: 7, judged: 7
  security: failures: 0, judged: 7
  testQuality: failures: 7, judged: 7
skip_reasons:
  paths-unmatched: 7


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `8051b88a-6bf9-4bd5-890d-24d9acc09c8b` — source ids: `implementationQuality:sha256:ed6be8fba5980b4be700969d915d65befc209a817979a73aa7eb8bd726ed3741`, `implementationQuality:sha256:fb89f671164e7bbcb58d3cd30222dc039afe82d6b2d5a4ea5efc8b43f6509817`
- Operator-resolved case: `bb333758-7228-4f70-91cc-bfe2c75f9846` — source ids: `testQuality:sha256:284c9e8831dc37f74a1b17e163c5c630f0e196c4c665e593e274572b21fb8460`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->