---
slug: reject-commits-that-stage-memory-or-pipeline-paths
spec_hash: a531463e66eef204e9a4529701d03d1569e1665f1bb69a4b4e103b7dea289b94
pr: https://github.com/jstoup111/ai-conductor/pull/3902
shipped: 2026-12-27
engine_version: 20261224T214949Z-4d195da28ebc
---

## Cost
input: 3578869
output: 549971
cache_read: 75083806
cache_creation: 3112781
cost_usd: 57.1964
dispatches: 76
retries: 15
halts: 3
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 3578635, output: 338584, cache_read: 62739383, cache_creation: 0, cost_usd: 25.5966, dispatches: 52, cost_unmetered: 0
  claude: input: 234, output: 211387, cache_read: 12344423, cache_creation: 3112781, cost_usd: 31.5998, dispatches: 24, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","c732c18b-5085-44fd-bb03-e887896116d6","lifecycle-step","finish"]

## Build Review
laps_to_pass: 5
skipped: 8
cache_hits: 0
infrastructure_failures: 1
rubrics:
  eventSpine: failures: 0, judged: 7
  implementationQuality: failures: 7, judged: 7
  security: failures: 0, judged: 7
  testQuality: failures: 5, judged: 6
skip_reasons:
  paths-unmatched: 8
