---
slug: record-executor-child-memory-growth-and-oom-kills-
spec_hash: 02640593e797d36a119bce344b2df2e79b5419bcb89450ff4443831be42c7f06
pr: https://github.com/jstoup111/ai-conductor/pull/3849
shipped: 2026-12-15
engine_version: 20261214T014106Z-144dc8c58653
findings:
  - gate: architecture_review_as_built
    finding: "as-built:16a17afc-3af8-456c-b088-404bfc021d8a:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-process-memory-samples-and-death-attribution decision 2"
    outcome: remediated
    summary: "Verified, 100% confidence: daemon-memory.ts:108 and :165 discard successful observations below the recording threshold. The child cache updates only from emitted samples at :186–188, so deaths report the last recorded memory/time rather than the latest observation. Retain successful observations independently of persistence throttling."
  - gate: architecture_review_as_built
    finding: "as-built:16a17afc-3af8-456c-b088-404bfc021d8a:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-process-memory-samples-and-death-attribution decision 7"
    outcome: remediated
    summary: "Verified, 100% confidence: src/conductor/src/engine/daemon-death-attribution.ts:123 uses only the newest sample's controlGroup. Step-boundary samples omit that field (daemon-memory.ts:294), so a newer step sample hides the preceding interval's recorded group and disables systemd-oomd matching. Recover the predecessor's recorded group while preserving its newest memory/time."
  - gate: architecture_review_as_built
    finding: "as-built:16a17afc-3af8-456c-b088-404bfc021d8a:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-process-memory-samples-and-death-attribution decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: src/conductor/src/daemon-cli.ts:1616 emits predecessor attribution before the rendering subscriber starts at :1724. The subscriber registers live listeners without replay (ui/subscriber.ts:33–71), so predecessor deaths persist but never reach the promised daemon log. Install rendering before attribution."
  - gate: architecture_review_as_built
    finding: "as-built:16a17afc-3af8-456c-b088-404bfc021d8a:4"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-process-memory-samples-and-death-attribution decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: src/conductor/src/engine/child-feature-executor.ts:172 emits heap-exhaustion attribution without consulting latestMemory or including known memory/time. Only the SIGKILL branch reads that cache at :186. Include available observations for heap-abort events too."
  - gate: architecture_review_as_built
    finding: "as-built:16a17afc-3af8-456c-b088-404bfc021d8a:5"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-process-memory-samples-and-death-attribution decision 6"
    outcome: remediated
    summary: "Verified, 99% confidence: src/conductor/src/engine/child-feature-executor.ts:201 and :203 omit available last-observed memory from unexplained and unconfirmed SIGKILL outcome reasons. D6 requires the dispatch error reason to name the cause and that memory; currently only confirmed OOM reasons do so."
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