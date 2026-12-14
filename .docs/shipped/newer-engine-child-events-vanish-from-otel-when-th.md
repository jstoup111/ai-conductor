---
slug: newer-engine-child-events-vanish-from-otel-when-th
spec_hash: e176a749b016ef5ad32be7e052f87ea501d2b1e65ce2fb69ebcbcfc01b2950a2
pr: https://github.com/jstoup111/ai-conductor/pull/3767
shipped: 2026-12-14
engine_version: 20261214T014106Z-144dc8c58653
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "The supervisor now waits for the child to report that its projection started, and keeps projecting itself if the child could not start (for example, its config fails to load). Without it, such a dispatch would lose all OTel. It therefore serves Story 1's aim that traces are not lost and Story 4's complete supervisor-side fallback, and it leaves the protocol version at 1."
    accepted: false
    authority: engine
---

## Cost
input: 7500700
output: 703755
cache_read: 121749664
cache_creation: 4008291
cost_usd: 94.6153
dispatches: 115
retries: 27
halts: 5
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 7500406, output: 544946, cache_read: 110563378, cache_creation: 0, cost_usd: 56.2344, dispatches: 77, cost_unmetered: 0
  claude: input: 294, output: 158809, cache_read: 11186286, cache_creation: 4008291, cost_usd: 38.3809, dispatches: 38, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","29c67250-ea07-4d6c-a476-d2c92add858e","lifecycle-step","finish"]

## Build Review
laps_to_pass: 5
skipped: 8
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 6, judged: 8
  implementationQuality: failures: 8, judged: 8
  security: failures: 0, judged: 8
  testQuality: failures: 0, judged: 8
skip_reasons:
  paths-unmatched: 8


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `7731bc09-a821-4e0b-99ff-f706f6a53433` — source ids: `implementationQuality:sha256:88895213749704c6adcd816d12d2b02de4847b5048e5547d44a3b756af63ab5b`, `implementationQuality:sha256:5ccb1f082d6fa31f8c54cc4670a31fe5f9ef26716eaf154fc2b7dda5e510cb22`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->