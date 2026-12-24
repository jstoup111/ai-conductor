---
slug: execute-routed-late-gate-repairs-on-the-stack-leaf
spec_hash: 15fca0a8287e8cfaddb26607f62630301c76fc7911f1b0414e9deb505c4e03e3
pr: https://github.com/jstoup111/ai-conductor/pull/3872
shipped: 2026-12-24
engine_version: 20261224T134620Z-30109fb42cc9
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "No plan task asks for reformatting. The rewrites change no operator output, CLI result or persisted state. They do bury the routed-leaf changes among thousands of lines of churn, which makes review harder."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-2
    summary: "This test-only environment isolation affects unrelated GitHub bot coverage and ships no behavior. Nothing in the committed evidence or Scope trailers ties it to this feature."
    accepted: false
    authority: engine
  - gate: architecture_review_as_built
    finding: "as-built:56c023e8-f5a1-4d56-b1a4-699005d8ffa4:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-10-12-routed-whole-feature-repair decision 17"
    outcome: remediated
    summary: "Verified, 99% confidence: daemon-rekick.ts:1156-1157 invokes deferredLeafWork for any slug before establishing durable child state. round-admission.ts:87 consequently probes routes refs during N=1 re-kicks, violating the explicit flat-feature routing-ref exclusion. Establish stacked eligibility before the new probe."
  - gate: architecture_review_as_built
    finding: "as-built:56c023e8-f5a1-4d56-b1a4-699005d8ffa4:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 1"
    outcome: remediated
    summary: "Verified, 98% confidence: stack-commit-guard-cli.ts:115-129 authorizes the execution branch from the route without comparing the repair marker's execution mode. readRepairMarker at route-record-store.ts:169 only parses the marker independently. A contradictory host marker and leaf route therefore permit a tracked leaf commit, contrary to rejection before branch mutation. Validate marker/route execution agreement at this commit boundary."
---

## Cost
input: 8151765
output: 721110
cache_read: 181994686
cache_creation: 9332607
cost_usd: 158.7608
dispatches: 141
retries: 36
halts: 12
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 8151239, output: 425138, cache_read: 114235491, cache_creation: 0, cost_usd: 64.6265, dispatches: 96, cost_unmetered: 0
  claude: input: 526, output: 295972, cache_read: 67759195, cache_creation: 9332607, cost_usd: 94.1342, dispatches: 45, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","deea2035-0a5d-4ba9-ab62-bedfceb9f92b","lifecycle-step","finish"]

## Build Review
laps_to_pass: 3
skipped: 9
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 0, judged: 9
  implementationQuality: failures: 9, judged: 9
  security: failures: 0, judged: 9
  testQuality: failures: 0, judged: 9
skip_reasons:
  paths-unmatched: 9


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `3fd3d865-7fd3-4d9c-b7dc-f766434453c7` — source ids: `implementationQuality:sha256:b513e3758e7865aaf87fbbb08402308e16bae3b1ff271a43133c873a9459c0e2`, `implementationQuality:sha256:d94ec711b2de084a0a04d69d490422c009eef738bb33c8e84276d0cf9b582da8`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->