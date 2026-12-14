---
slug: a-provider-turn-can-hang-forever-no-watchdog-no-ha
spec_hash: 0367d7381397e1d5a7416885624b93065e88ad24cac17d4a801413fc7cefc5c7
pr: https://github.com/jstoup111/ai-conductor/pull/3838
shipped: 2026-12-14
engine_version: 20261214T014106Z-144dc8c58653
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "This is fail-closed hardening of the new configuration block. Node cannot represent a longer timer interval and would poll almost continuously. The check follows the same limit already applied to timeout_seconds at config.ts:416 and :570, and it names the offending key as Story 4 requires of invalid values."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-2
    summary: "The plan covers only the process-id and observation edits in these files. The remaining changes are layout only and alter no output, CLI result or persisted state. CI runs the format check over files changed since the base (.github/workflows/ci.yml:227, src/conductor/scripts/format.mjs), so touching these files required making them canonical."
    accepted: false
    authority: engine
  - gate: architecture_review_as_built
    finding: "as-built:a0a9029b-6228-4f64-8810-b50ffb099c63:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-dead-provider-turn-ending decision 6"
    outcome: remediated
    summary: "Verified, 99% confidence: step-runners.ts:2050 and :6211 pass separate top-level executor signals; provider-execution.ts:1025 and :1033 overwrite the watchdog-composed options.abortSignal with them. Build/caller-signal dispatches and rubric dispatches therefore do not receive watchdog cancellation. Rubric base options at step-runners.ts:6178 also omit its caller signal. Preserve the composed signal through both executor paths."
  - gate: architecture_review_as_built
    finding: "as-built:a0a9029b-6228-4f64-8810-b50ffb099c63:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-dead-provider-turn-ending decision 3"
    outcome: remediated
    summary: "Verified, 99% confidence: dead-turn-monitor.ts:133-135 unconditionally restarts the spawn-origin idle clock at the first scheduled CPU sample. With end_after_minutes=40 and default polling, warning occurs at minute 21 rather than 20. Establish the initial baseline without discarding the first idle interval. This also diverges from the approved diagram's spawn-to-clock transition."
  - gate: architecture_review_as_built
    finding: "as-built:a0a9029b-6228-4f64-8810-b50ffb099c63:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-dead-provider-turn-ending decision 11"
    outcome: remediated
    summary: "Verified, 99% confidence: dead-turn-monitor.ts:36 initializes lastOutputAt to zero, while spawned():52-68 and candidateClosed():83-93 never reset it. Event construction at :156 and :183 reports epoch time for a never-output invocation or the previous candidate's output timestamp for a silent fallback. Keep output-time evidence invocation-local."
  - gate: architecture_review_as_built
    finding: "as-built:a0a9029b-6228-4f64-8810-b50ffb099c63:4"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: test/structural/boundary-allowlist.txt:296-297 adds filesystem and process exceptions for engine/process-tree-cpu.ts, contrary to the approved shrink-only boundary ratchet. Place the native accesses behind permitted registered adapters instead of expanding the allowlist."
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
