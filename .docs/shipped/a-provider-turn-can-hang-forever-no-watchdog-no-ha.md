---
slug: a-provider-turn-can-hang-forever-no-watchdog-no-ha
spec_hash: 0367d7381397e1d5a7416885624b93065e88ad24cac17d4a801413fc7cefc5c7
pr: https://github.com/jstoup111/ai-conductor/pull/3838
shipped: 2026-12-14
engine_version: 20261214T014106Z-144dc8c58653
---

## Cost
input: 2929437
output: 305847
cache_read: 54859908
cache_creation: 1498417
cost_usd: 36.5703
dispatches: 52
retries: 13
halts: 0
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 2929297, output: 216285, cache_read: 49169271, cache_creation: 0, cost_usd: 21.653, dispatches: 37, cost_unmetered: 0
  claude: input: 140, output: 89562, cache_read: 5690637, cache_creation: 1498417, cost_usd: 14.9173, dispatches: 15, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","61ce16a4-b734-46b9-aaa3-f2ff8b280c16","lifecycle-step","build_review"],step:execution\u0000["timing-rollup","persisted-ledger","65bb0955-b74d-43c0-9639-437f0c64cb8e","lifecycle-step","build_review"],step:execution\u0000["timing-rollup","persisted-ledger","ed690bf2-a541-47a2-a3f3-c5469bdedc98","lifecycle-step","finish"]

## Build Review
laps_to_pass: 4
skipped: 4
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 0, judged: 4
  implementationQuality: failures: 4, judged: 4
  security: failures: 0, judged: 4
  testQuality: failures: 3, judged: 4
skip_reasons:
  paths-unmatched: 4
