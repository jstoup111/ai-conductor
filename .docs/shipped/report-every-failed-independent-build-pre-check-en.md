---
slug: report-every-failed-independent-build-pre-check-en
spec_hash: f2c8f281be9d38077b148e244a3d36bae168a627265c04e2f9e7aefe07ece53c
pr: https://github.com/jstoup111/ai-conductor/pull/3882
shipped: 2026-12-23
engine_version: 20261223T192239Z-0b64793d146b
---

## Cost
input: 1154078
output: 92289
cache_read: 12132632
cache_creation: 653212
cost_usd: 17.0901
dispatches: 38
retries: 7
halts: 3
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 1153988, output: 60203, cache_read: 10466359, cache_creation: 0, cost_usd: 10.889, dispatches: 24, cost_unmetered: 0
  claude: input: 90, output: 32086, cache_read: 1666273, cache_creation: 653212, cost_usd: 6.201, dispatches: 14, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","bcdfd617-d27e-4dfe-a974-7c1011de1e88","lifecycle-step","build_review"]

## Build Review
laps_to_pass: 3
skipped: 5
cache_hits: 3
infrastructure_failures: 2
rubrics:
  eventSpine: failures: 0, judged: 5
  implementationQuality: failures: 5, judged: 5
  security: failures: 0, judged: 5
  testQuality: failures: 0, judged: 3
skip_reasons:
  paths-unmatched: 5
