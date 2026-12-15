---
slug: validation-group-auth-recovery-redispatches-foreve
spec_hash: f6f06f736af07e40118904bd5fef2d5064fa594ae7cb0c727701cff1705872f5
pr: https://github.com/jstoup111/ai-conductor/pull/3841
shipped: 2026-12-15
engine_version: 20261214T014106Z-144dc8c58653
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "The plan did not call for changes to the mechanical-fault path, and its persisted lifecycle events differ from the base. The change applies Story 3's rule that only join-satisfied siblings count as finished, through one shared settlement path. It is stricter than before and does not complete unproven work, so it falls within intent."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-2
    summary: "The reformatting is not part of any planned task. It is confined to test source and changes no operator-visible output, CLI result or persisted state."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-3
    summary: "No plan task lists this file. The text documents the halt that Stories 1 and 2 introduce and the sign-in and resume procedure from Story 3, so it serves the planned outcome."
    accepted: false
    authority: engine
---

## Cost
input: 2514221
output: 238832
cache_read: 40138343
cache_creation: 1209909
cost_usd: 29.5174
dispatches: 60
retries: 10
halts: 2
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 2514067, output: 171349, cache_read: 34731988, cache_creation: 0, cost_usd: 17.4066, dispatches: 41, cost_unmetered: 0
  claude: input: 154, output: 67483, cache_read: 5406355, cache_creation: 1209909, cost_usd: 12.1108, dispatches: 19, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","d027bc17-a747-4344-a2c9-8f10a690dd49","lifecycle-step","finish"]

## Build Review
laps_to_pass: 3
skipped: 6
cache_hits: 4
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 0, judged: 6
  implementationQuality: failures: 6, judged: 6
  security: failures: 0, judged: 6
  testQuality: failures: 0, judged: 6
skip_reasons:
  paths-unmatched: 6


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `4856d0f0-8d57-442c-bb05-4a9d2bcd9e28` — source ids: `implementationQuality:sha256:1ba342e0b14d1915bc2704b9c8aa49bcf7ce089bfc3f25fdefa7a47d8a4b2819`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->