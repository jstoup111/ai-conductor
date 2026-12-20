---
slug: compose-checkpoint-accept-reports-accepted-when-it
spec_hash: e459ddbcff2183f6383fdeae5c7eddf7fb84fcc49de32626de5a66e8dfe431b0
pr: https://github.com/jstoup111/ai-conductor/pull/3865
shipped: 2026-12-20
engine_version: 20261219T132855Z-b9d117088a11
---

## Cost
input: 1980258
output: 150250
cache_read: 19541645
cache_creation: 1012635
cost_usd: 22.5816
dispatches: 62
retries: 7
halts: 3
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 1980116, output: 101467, cache_read: 17058228, cache_creation: 0, cost_usd: 13.0076, dispatches: 39, cost_unmetered: 0
  claude: input: 142, output: 48783, cache_read: 2483417, cache_creation: 1012635, cost_usd: 9.574, dispatches: 23, cost_unmetered: 0

## Time
state: measured
active_ms: 12601141
provider_active_ms: 4701369
no_provider_active_ms: 7899772

## Build Review
laps_to_pass: 3
skipped: 6
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 0, judged: 6
  implementationQuality: failures: 6, judged: 6
  security: failures: 0, judged: 6
  testQuality: failures: 0, judged: 6
skip_reasons:
  paths-unmatched: 6
