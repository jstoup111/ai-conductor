---
slug: bound-repeated-rate-limit-waits-and-record-them-on
spec_hash: ba43163d501533a663a652ed05156c67e6dbfb13845c3496c157f45dd66fd9c4
pr: https://github.com/jstoup111/ai-conductor/pull/3845
shipped: 2026-12-15
engine_version: 20261214T014106Z-144dc8c58653
---

## Cost
input: 1665966
output: 162198
cache_read: 28522918
cache_creation: 1859344
cost_usd: 31.0693
dispatches: 47
retries: 4
halts: 2
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 1665806, output: 85346, cache_read: 22377512, cache_creation: 0, cost_usd: 13.4277, dispatches: 26, cost_unmetered: 0
  claude: input: 160, output: 76852, cache_read: 6145406, cache_creation: 1859344, cost_usd: 17.6415, dispatches: 21, cost_unmetered: 0

## Time
state: measured
active_ms: 14460157
provider_active_ms: 4259271
no_provider_active_ms: 10200886

## Build Review
laps_to_pass: 3
skipped: 5
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 0, judged: 5
  implementationQuality: failures: 5, judged: 5
  security: failures: 0, judged: 5
  testQuality: failures: 0, judged: 5
skip_reasons:
  paths-unmatched: 5
