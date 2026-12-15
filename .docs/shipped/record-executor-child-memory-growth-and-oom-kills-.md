---
slug: record-executor-child-memory-growth-and-oom-kills-
spec_hash: 02640593e797d36a119bce344b2df2e79b5419bcb89450ff4443831be42c7f06
pr: https://github.com/jstoup111/ai-conductor/pull/3849
shipped: 2026-12-15
engine_version: 20261214T014106Z-144dc8c58653
---

## Cost
input: 3397228
output: 335020
cache_read: 50051127
cache_creation: 1659844
cost_usd: 39.7112
dispatches: 70
retries: 18
halts: 2
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 3397036, output: 227626, cache_read: 42021572, cache_creation: 0, cost_usd: 22.6779, dispatches: 49, cost_unmetered: 0
  claude: input: 192, output: 107394, cache_read: 8029555, cache_creation: 1659844, cost_usd: 17.0333, dispatches: 21, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","d05dd17d-e8d4-44fc-a460-ad485fe104c4","lifecycle-step","finish"]

## Build Review
laps_to_pass: 4
skipped: 6
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 0, judged: 6
  implementationQuality: failures: 6, judged: 6
  security: failures: 0, judged: 6
  testQuality: failures: 2, judged: 6
skip_reasons:
  paths-unmatched: 6


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `b9167c7b-ac43-40a2-8563-94ddddf4bb73` — source ids: `implementationQuality:sha256:218f4f7599bfa254fc740b0318a6dfbdfce2295b91892c48b5615dc989158924`, `implementationQuality:sha256:2a948dcd393b5063d8d2b23098b056c89eca756c9e3f781d879c35bd6c1af85e`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->