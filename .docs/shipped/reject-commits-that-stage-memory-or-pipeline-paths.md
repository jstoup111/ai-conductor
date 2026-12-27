---
slug: reject-commits-that-stage-memory-or-pipeline-paths
spec_hash: a531463e66eef204e9a4529701d03d1569e1665f1bb69a4b4e103b7dea289b94
pr: https://github.com/jstoup111/ai-conductor/pull/3902
shipped: 2026-12-27
engine_version: 20261224T214949Z-4d195da28ebc
---

## Cost
input: 3586894
output: 550115
cache_read: 75122792
cache_creation: 3112781
cost_usd: 57.2071
dispatches: 77
retries: 15
halts: 3
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 3586660, output: 338728, cache_read: 62778369, cache_creation: 0, cost_usd: 25.6073, dispatches: 53, cost_unmetered: 0
  claude: input: 234, output: 211387, cache_read: 12344423, cache_creation: 3112781, cost_usd: 31.5998, dispatches: 24, cost_unmetered: 0

## Time
state: measured
active_ms: 20726902
provider_active_ms: 14572205
no_provider_active_ms: 6154697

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
