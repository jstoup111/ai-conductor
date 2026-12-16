---
slug: manual-test-gate-commits-product-code-invalidating
spec_hash: e0654ffe7393dad0d079795d990c682318389e0c597c32d3dbfd05d5c5ddcb77
pr: https://github.com/jstoup111/ai-conductor/pull/3768
shipped: 2026-12-16
engine_version: 20261215T151900Z-42d48ef0629d
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "No plan task asks for these line-wrap and quote-style changes, but the trailer's reason holds because the suite pre-check enforces formatting. They change no operator output, CLI result or persisted state."
    accepted: false
    authority: engine
  - gate: architecture_review_as_built
    finding: "as-built:d8e3a6ce-aaea-434a-a703-a5c5fb485d96:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-ship-validator-protection-fallback decision 2"
    outcome: remediated
    summary: "Verified, 97% confidence: ambiguous ignored additions can be lost. host-region-entry.ts:250 excludes every ignored untracked file, :314 can therefore declare the checkout empty, and :386 removes it forcibly. A new source/config file matching an ignore rule is discarded without BUILD classification, contrary to D2's requirement to preserve ambiguous new files. Preserve unclassified additions while excluding declared evidence and known provisioned inputs."
  - gate: architecture_review_as_built
    finding: "as-built:d8e3a6ce-aaea-434a-a703-a5c5fb485d96:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-ship-validator-protection-fallback decision 2"
    outcome: remediated
    summary: "Verified, 99% confidence: capture failure can strand edits across a successful retry. provider-execution.ts:1269 converts capture failure to ordinary failure; step-runners.ts:2424 retains only its diagnostic text; conductor.ts:14191 permits ordinary retry; step-runners.ts:1196 allocates a fresh checkout identity. No production recovery reader consumes retained fallback checkouts. If capture fails before writing handoff JSON, a clean retry can advance without delivering the original edits. Preserve recovery identity and settle the retained edits before progression."
  - gate: architecture_review_as_built
    finding: "as-built:d8e3a6ce-aaea-434a-a703-a5c5fb485d96:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-ship-validator-protection-fallback decision 1"
    outcome: remediated
    summary: "Verified, 98% confidence: the parallel join can route obsolete manual-test findings. conductor.ts:10827 recomputes gate validity, but :10841 reads FAIL rows without requiring current evidence. Those rows influence consolidated ownership at :11280 and reach remediation/kickback at :11467, :11610, :11683, :11712, :11774, and :11789. A result that becomes stale after its branch handshake can therefore trigger repair. These existing integration sites remain contrary to D1 and the feature diagram's freshness-before-routing requirement; no prior findings were supplied. Gate every consumer on current evidence and redispatch invalidated validation."
  - gate: architecture_review_as_built
    finding: "as-built:aa2c47ab-2390-4367-bcab-a4203aa7c3a2:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-ship-validator-protection-fallback decision 2"
    outcome: remediated
    summary: "Prior finding 2 remains unresolved. Verified, 99% confidence: provider-execution.ts:1269-1277 returns capture failure, but step-runners.ts:2441-2454 reduces its recovery metadata to diagnostic text. conductor.ts:14274 permits ordinary retry, and step-runners.ts:1196 allocates a fresh checkout identity. No production reader recovers retained fallback checkouts. A capture failure before handoff publication can therefore be followed by a successful clean retry without delivering the original edits to BUILD."
  - gate: architecture_review_as_built
    finding: "as-built:aa2c47ab-2390-4367-bcab-a4203aa7c3a2:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-ship-validator-protection-fallback decision 1"
    outcome: remediated
    summary: "Prior finding 3 is partially repaired but remains unresolved. Verified, 99% confidence: conductor.ts:10884 exits stale-member redispatch when its allowance is exhausted without making the stale findings unusable; :10924 then reads manual-test FAIL rows unconditionally. Those rows still influence routing at :11363, :11550-11552, :11678-11693, :11766-11768, :11795, :11857 and :11872. Thus obsolete findings can still trigger BUILD repair, contrary to D1 and the approved diagram's freshness-before-routing boundary."
  - gate: architecture_review_as_built
    finding: "as-built:0af495a9-9c55-43f8-9ffd-f57ba02dc491:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-ship-validator-protection-fallback decision 1"
    outcome: remediated
    summary: "Prior stale-findings finding remains unresolved. Verified, 99% confidence: src/conductor/src/engine/conductor.ts:10930 exits exhausted stale-member reruns without suppressing stale findings; :10970 reads manual-test FAIL rows unconditionally. Those rows influence repair ownership at :11409, consolidated remediation at :11596 and :11812, direct kickback at :11724/:11739, BUILD instructions at :11841, and fallback kickbacks at :11903/:11918. A retained passing runner outcome can therefore route obsolete defects despite known code drift, violating D1 and the approved diagram's freshness-before-routing boundary."
  - gate: architecture_review_as_built
    finding: "as-built:5fff1ed9-a5d0-492d-a41f-bb0b1748eb26:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-ship-validator-protection-fallback decision 1"
    outcome: remediated
    summary: "Verified, 97% confidence: conductor.ts:11280 caches manualTestFailRows before stale-member redispatch. An invalidated result yields []; when BUILD proof is current, :11310 permits redispatch at :11419. That redispatch refreshes outcomes and gate verdicts at :11425–11439 but never refreshes finding rows. A new current FAIL therefore misses repair consumers at :11874, :12061, :12189, :12204, :12277, :12306, :12368 and :12383, reaching the generic halt at :12554 instead. All locations are in src/conductor/src/engine/conductor.ts. This defect is in the changed freshness repair; the previously reported exhausted-stale routing path is resolved."
---

## Cost
input: 7547179
output: 757425
cache_read: 185894019
cache_creation: 8086487
cost_usd: 141.8764
dispatches: 126
retries: 30
halts: 9
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 7546715, output: 503208, cache_read: 142408459, cache_creation: 0, cost_usd: 63.4012, dispatches: 85, cost_unmetered: 0
  claude: input: 464, output: 254217, cache_read: 43485560, cache_creation: 8086487, cost_usd: 78.4752, dispatches: 41, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","1ddb5d16-bb89-43ff-a7bc-d1708c380ac0","lifecycle-step","finish"]

## Build Review
laps_to_pass: 3
skipped: 12
cache_hits: 4
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 2, judged: 11
  implementationQuality: failures: 11, judged: 11
  security: failures: 0, judged: 11
  testQuality: failures: 3, judged: 11
skip_reasons:
  paths-unmatched: 12


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `6123fa36-fc61-4f06-a9ca-3565d478e4af` — source ids: `implementationQuality:sha256:53d84e2966bb5c6c9a5add722eb41d5ee61a75a203e460ec5e73eaee51f6d3b4`
- Operator-resolved case: `ebbb7fc5-c614-4e23-a151-45ec9dcf27da` — source ids: `implementationQuality:sha256:e82dd460ce21ecfb1a9c3bfb402f65466e5cd038e08c86310eaeafa5bb648063`
- Operator-resolved case: `28a207df-6f84-43de-8f82-6fbbda303ada` — source ids: `implementationQuality:sha256:deb5941adf40462f0a709f175f80d26b33163271fd04090f005db304d01ec648`
- Operator-resolved case: `27f1c148-4a95-466a-8b31-853e60636593` — source ids: `implementationQuality:sha256:9ad8337a5dc35eec035276c636bb23d6f7422d0f62108e13f33f2c7137957da6`
- Operator-resolved case: `cf573c95-e8d2-4cc5-8c9f-4bb9d7425bd3` — source ids: `implementationQuality:sha256:0dac7ee12e49ea9cc47853db973a68cae11198f7fab95665cdca64bc6d268a75`
- Operator-resolved case: `8541e3d9-14e7-44c0-a8ae-54512b72e3f0` — source ids: `implementationQuality:sha256:c95fcfb12028e3094c68b7d4e7207c1f90322365573d5f610bf7b96ad367317e`
- Operator-resolved case: `992dc0a0-3924-49d0-8861-6ff4ba2a86cd` — source ids: `eventSpine:sha256:8405f96c200837f01e26e068b1d974c316c11829ea639ffcd73f43be3ef8f4c5`, `implementationQuality:sha256:e9cad19d5a9818003e611a697ffb0649d014974c0ff5cd639caef97580aa406f`, `implementationQuality:sha256:12a2476e1d096089813cf39b73fb8237bebfc8b0062faf09cc9b3d13d923b957`
- Operator-resolved case: `f8a43598-7f00-485b-b344-c17bd6e2b901` — source ids: `implementationQuality:sha256:556518d6f318422f648a8a6549f005d6b138dd153f37ba6eea345a7f969ae5b1`
- Operator-resolved case: `8c335218-8e38-4f84-8a39-d0cbeef1694f` — source ids: `testQuality:sha256:0a2b5ad9d491bcaa4dcb8aeb248c7340ad70950a8afbb288f3e5f6a4c056f3f4`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->