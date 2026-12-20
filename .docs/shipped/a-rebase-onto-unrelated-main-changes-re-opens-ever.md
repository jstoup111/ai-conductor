---
slug: a-rebase-onto-unrelated-main-changes-re-opens-ever
spec_hash: 17675bb220a65549d1cd2da1bb7577489915c5437e529e3b908ceac0dc5b01a4
pr: https://github.com/jstoup111/ai-conductor/pull/3844
shipped: 2026-12-20
engine_version: 20261220T121855Z-8ad4a1e4d6db
---

## Cost
input: 21125917
output: 2399414
cache_read: 623589154
cache_creation: 22631927
cost_usd: 415.4842
dispatches: 278
retries: 66
halts: 15
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 21124751, output: 1536690, cache_read: 481055882, cache_creation: 0, cost_usd: 188.663, dispatches: 190, cost_unmetered: 0
  claude: input: 1166, output: 862724, cache_read: 142533272, cache_creation: 22631927, cost_usd: 226.8212, dispatches: 88, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","f3b813a6-0ad1-4b85-ac1a-6acfa0409f47","lifecycle-step","finish"]

## Build Review
laps_to_pass: 4
skipped: 24
cache_hits: 3
infrastructure_failures: 1
rubrics:
  eventSpine: failures: 0, judged: 23
  implementationQuality: failures: 22, judged: 22
  security: failures: 0, judged: 23
  testQuality: failures: 3, judged: 23
skip_reasons:
  paths-unmatched: 24


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `aa46b439-fec7-42d4-805e-5ef679dc84e5` — source ids: `implementationQuality:sha256:50fc0ff7a6a9c1d85e5792bf963ee3f00eea2b0de41f5828455c564b1d5283c4`, `implementationQuality:sha256:5fbb7e0ecc34d6170c508cb6bd7f31863f0f0f9c42aabce224ee181f6fbc1c0f`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->