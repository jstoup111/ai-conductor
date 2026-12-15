---
slug: prd-audit-forgets-its-prior-laps-findings-and-disp
spec_hash: 5f792727d12b4c61782b026c7b8e5d3b1ae3d98e1f9f24818a7f4873a3cd6383
pr: https://github.com/jstoup111/ai-conductor/pull/3848
shipped: 2026-12-15
engine_version: 20261215T151900Z-42d48ef0629d
findings:
  - gate: architecture_review_as_built
    finding: "as-built:a939f052-0aad-461a-a78b-781ee6d12c09:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-prd-audit-lap-history decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: conductor.ts:6225 durably records an appended pending repair, but its history write is deferred to :6713/:6733. Subsequent exits at src/conductor/src/engine/conductor.ts:6237, :6526, :6559, :6629 and :6667 can omit that already-admitted repair. In particular, an appended PRD repair plus a sibling halt reaches :6526 without recording the repair in lap history. Record admitted appended repairs before subsequent exits, without including existing-task bindings that have not yet been admitted."
  - gate: architecture_review_as_built
    finding: "as-built:a939f052-0aad-461a-a78b-781ee6d12c09:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-prd-audit-lap-history decision 1"
    outcome: remediated
    summary: "Verified, 98% confidence: src/conductor/src/engine/conductor.ts:9104 silently catches every fresh-session history-removal failure. Missing files already succeed through force:true at src/conductor/src/engine/prd-audit-history.ts:268. A readable file that cannot be removed can therefore carry the previous feature's laps into the new session. D1 makes this removal the isolation boundary because history has no feature binding. Stop fresh-session progression when removal fails."
  - gate: architecture_review_as_built
    finding: "as-built:926b7395-09b3-4120-934e-3fdac4b2206b:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-prd-audit-lap-history decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: prior finding 1 remains partially unresolved. At src/conductor/src/engine/conductor.ts:6219, append-receipt criteria come from admittedGaps, which includes existing-task and halt dispositions at :5867–5873. The receipt and history are persisted at :6227 and :6236 before existing-task admission at :6667, which can fail at :6676. A sibling halt at :6538 can also exit first. Consequently, history can associate an unadmitted criterion with only the appended task IDs. This is the prior finding's unresolved exclusion requirement, not a new finding against unchanged code."
  - gate: architecture_review_as_built
    finding: "as-built:36eb7ab5-3f6b-4a77-9cc7-756c641d996e:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-prd-audit-lap-history decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: in a mixed round appending only as-built tasks and binding an existing PRD task, conductor.ts:6221 derives no appended PRD criteria, so :6235 leaves admittedPrdAuditRepair undefined. After successful existing-task admission at :6674, :6698 skips receipt creation because appended tasks exist; :6725 then skips receipt extension, and :6751 skips history recording. The admitted PRD criteria and bound tasks are therefore omitted. This path is exposed by the latest repair in commit 579a8c96ed, rather than unchanged code from an earlier review. Extend the admitted pending receipt and initialize its PRD history repair when the first PRD criterion arrives through existing-task admission."
---

## Cost
input: 3479118
output: 365087
cache_read: 57763055
cache_creation: 2654423
cost_usd: 56.6898
dispatches: 77
retries: 13
halts: 4
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 3478882, output: 215223, cache_read: 46652331, cache_creation: 0, cost_usd: 30.234, dispatches: 49, cost_unmetered: 0
  claude: input: 236, output: 149864, cache_read: 11110724, cache_creation: 2654423, cost_usd: 26.4558, dispatches: 28, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","e23dc844-a9c6-490d-a872-9fdd71354e69","lifecycle-step","finish"]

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