---
slug: prd-audit-forgets-its-prior-laps-findings-and-disp
spec_hash: 5f792727d12b4c61782b026c7b8e5d3b1ae3d98e1f9f24818a7f4873a3cd6383
pr: https://github.com/jstoup111/ai-conductor/pull/3848
shipped: 2026-12-15
engine_version: 20261215T151900Z-42d48ef0629d
---

## Cost
input: 3496136
output: 365257
cache_read: 57793149
cache_creation: 2654423
cost_usd: 56.7091
dispatches: 78
retries: 13
halts: 4
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 3495900, output: 215393, cache_read: 46682425, cache_creation: 0, cost_usd: 30.2534, dispatches: 50, cost_unmetered: 0
  claude: input: 236, output: 149864, cache_read: 11110724, cache_creation: 2654423, cost_usd: 26.4558, dispatches: 28, cost_unmetered: 0

## Time
state: partial
reason: provider-outside-active-union

## Build Review
laps_to_pass: 3
skipped: 10
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 3, judged: 7
  implementationQuality: failures: 7, judged: 7
  security: failures: 0, judged: 7
  testQuality: failures: 0, judged: 4
skip_reasons:
  paths-unmatched: 7
  test_quality_empty_scope: 3


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `9c353962-0fb6-4f16-a18e-d286703933e9` — source ids: `implementationQuality:sha256:620d6cfd4867fcc9c2895d8267a8f387fc96780be329baec2b0ad12ca5ba6f9e`, `implementationQuality:sha256:41a76cf1ab98bea9af289e27d582b93f2e42f721bc6e418f654a524c34cdb918`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->