---
slug: compose-checkpoint-does-not-say-what-was-published
spec_hash: e73f0084ebe848cee8164e8c48688385fb6501927e9b38f2898f4b909237d3f8
pr: https://github.com/jstoup111/ai-conductor/pull/3877
shipped: 2026-12-20
engine_version: 20261219T132855Z-b9d117088a11
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "This changes operator-visible stderr on the interactive host-exit path, outside the `compose checkpoint` command the tasks target. Without it, the new post-push error type would still be labelled local-only even though the branch, and possibly a confirmed draft, were published. That would contradict FR-1. It serves the stated intent."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-2
    summary: "The documentation describes exactly the delivered story behavior, and the other two files are engine bookkeeping. None changes a CLI result, exit code or persisted run state."
    accepted: false
    authority: engine
---

## Cost
input: 1158391
output: 100790
cache_read: 19204354
cache_creation: 539155
cost_usd: 13.0362
dispatches: 37
retries: 4
halts: 2
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 1158293, output: 67947, cache_read: 17144509, cache_creation: 0, cost_usd: 7.6537, dispatches: 23, cost_unmetered: 0
  claude: input: 98, output: 32843, cache_read: 2059845, cache_creation: 539155, cost_usd: 5.3825, dispatches: 14, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","62f3fbfc-df05-4637-9886-0384364a59e7","lifecycle-step","finish"]

## Build Review
laps_to_pass: 3
skipped: 4
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 0, judged: 4
  implementationQuality: failures: 4, judged: 4
  security: failures: 0, judged: 4
  testQuality: failures: 0, judged: 4
skip_reasons:
  paths-unmatched: 4


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `4660627c-55c2-4c53-ad08-c57b025e787c` — source ids: `implementationQuality:sha256:621a04c8dce43b142997824c533a2696067695febf24a30dbbf0bc3842220047`, `implementationQuality:sha256:01824b3834032495b3b5b3878ac017fc0d84037df4b26ad640e95c4839704fa8`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->