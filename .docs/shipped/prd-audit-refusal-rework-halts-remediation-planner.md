---
slug: prd-audit-refusal-rework-halts-remediation-planner
spec_hash: 84896a558d8ca35d07c064e258944c555a69a4128b9af9e9dfb36399a28e3638
pr: https://github.com/jstoup111/ai-conductor/pull/3863
shipped: 2026-12-17
engine_version: 20261217T014056Z-c3c52d5677de
---

## Cost
input: 688813
output: 58963
cache_read: 8125379
cache_creation: 392575
cost_usd: 7.8827
dispatches: 25
retries: 2
halts: 0
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 688751, output: 40102, cache_read: 7154648, cache_creation: 0, cost_usd: 4.1705, dispatches: 15, cost_unmetered: 0
  claude: input: 62, output: 18861, cache_read: 970731, cache_creation: 392575, cost_usd: 3.7122, dispatches: 10, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","644f82f0-6ecb-4818-8dad-bccc1412f17f","lifecycle-step","build_review"],step:execution\u0000["timing-rollup","persisted-ledger","9656db73-4fc4-4d2b-9311-ab48a5686486","lifecycle-step","build_review"],step:execution\u0000["timing-rollup","persisted-ledger","a3374d01-1098-4d34-b714-66d772113422","lifecycle-step","finish"]

## Build Review
laps_to_pass: 3
skipped: 3
cache_hits: 0
infrastructure_failures: 1
rubrics:
  eventSpine: failures: 0, judged: 3
  implementationQuality: failures: 2, judged: 3
  security: failures: 0, judged: 3
  testQuality: failures: 0, judged: 2
skip_reasons:
  paths-unmatched: 3
