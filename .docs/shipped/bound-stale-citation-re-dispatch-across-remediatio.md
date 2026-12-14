---
slug: bound-stale-citation-re-dispatch-across-remediatio
spec_hash: 0f353ea1d842823435dee5fe9edad0e1397761083c468b0dc9cb57ec5a9b821c
pr: https://github.com/jstoup111/ai-conductor/pull/3840
shipped: 2026-12-14
engine_version: 20261214T014106Z-144dc8c58653
---

## Cost
input: 669236
output: 55577
cache_read: 9993924
cache_creation: 361815
cost_usd: 8.1206
dispatches: 24
retries: 2
halts: 0
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 669164, output: 36535, cache_read: 8708134, cache_creation: 0, cost_usd: 4.5878, dispatches: 14, cost_unmetered: 0
  claude: input: 72, output: 19042, cache_read: 1285790, cache_creation: 361815, cost_usd: 3.5328, dispatches: 10, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","4f447473-8191-45e7-bfac-d26dc3c0b00a","lifecycle-step","finish"],step:execution\u0000["timing-rollup","persisted-ledger","4fa4d19b-6577-4967-b063-26c946cc60c8","lifecycle-step","build_review"],step:execution\u0000["timing-rollup","persisted-ledger","5db1fe8a-b2ae-49e8-95ae-de97651c74ee","lifecycle-step","build_review"]

## Build Review
laps_to_pass: 3
skipped: 3
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 0, judged: 3
  implementationQuality: failures: 3, judged: 3
  security: failures: 0, judged: 3
  testQuality: failures: 0, judged: 3
skip_reasons:
  paths-unmatched: 3
