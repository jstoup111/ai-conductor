---
slug: compose-checkpoint-does-not-say-what-was-published
spec_hash: e73f0084ebe848cee8164e8c48688385fb6501927e9b38f2898f4b909237d3f8
pr: https://github.com/jstoup111/ai-conductor/pull/3877
shipped: 2026-12-20
engine_version: 20261219T132855Z-b9d117088a11
---

## Cost
input: 1165894
output: 100906
cache_read: 19243159
cache_creation: 539155
cost_usd: 13.0462
dispatches: 38
retries: 4
halts: 2
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 1165796, output: 68063, cache_read: 17183314, cache_creation: 0, cost_usd: 7.6637, dispatches: 24, cost_unmetered: 0
  claude: input: 98, output: 32843, cache_read: 2059845, cache_creation: 539155, cost_usd: 5.3825, dispatches: 14, cost_unmetered: 0

## Time
state: measured
active_ms: 6593236
provider_active_ms: 3673106
no_provider_active_ms: 2920130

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