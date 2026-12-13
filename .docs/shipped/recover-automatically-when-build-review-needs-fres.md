---
slug: recover-automatically-when-build-review-needs-fres
spec_hash: 1310c80153bcc3e3da9c89a886bccb3a6063142f43a2478c97d78509751137ca
pr: https://github.com/jstoup111/ai-conductor/pull/3789
shipped: 2026-12-13
engine_version: 20261213T194418Z-c330fbb41791
---

## Cost
input: 1635703
output: 125379
cache_read: 25208774
cache_creation: 1254163
cost_usd: 21.1658
dispatches: 34
retries: 5
halts: 1
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 1635593, output: 89277, cache_read: 21730560, cache_creation: 0, cost_usd: 9.7143, dispatches: 21, cost_unmetered: 0
  claude: input: 110, output: 36102, cache_read: 3478214, cache_creation: 1254163, cost_usd: 11.4514, dispatches: 13, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","10d19aec-9411-4cc8-8527-b769da419664","lifecycle-step","build"],step:execution\u0000["timing-rollup","persisted-ledger","8ad497d0-27ae-40b7-9f9b-d8d973a4985d","lifecycle-step","finish"],step:execution\u0000["timing-rollup","persisted-ledger","ea45f43c-959a-4acc-8130-fe474c50a0e7","lifecycle-step","build"]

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


- Operator-resolved case: `7225a77f-dfcd-42a8-9480-82d20b355894` — source ids: `implementationQuality:sha256:7d7bda150bc6b4c64dcfb2e0fbb606a43d9d9acdb617d313c07ba497a739209b`, `implementationQuality:sha256:a5a3af5530f33cd61581e1f4572e0b4b6ab663363e940a2606bccf8d536d25b9`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->