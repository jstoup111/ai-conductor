---
slug: bound-repeated-rate-limit-waits-and-record-them-on
spec_hash: ba43163d501533a663a652ed05156c67e6dbfb13845c3496c157f45dd66fd9c4
pr: https://github.com/jstoup111/ai-conductor/pull/3845
shipped: 2026-12-15
engine_version: 20261214T014106Z-144dc8c58653
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "Grouped rate_limit events carry three more fields than the plan and the declared type specify, and they reach the event log. They identify which member waited and contain no provider text."
    accepted: true
    decision: accept
    rationale: "Operator accepts the grouped rate_limit event carrying member, skill and executionContext; the extra context is useful on the event."
    authority: jstoup111
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-2
    summary: "Group members without a shared episode now wait out the limit instead of redispatching at once. The wait bound in Story 2 needs this: without a real wait, its allowance would be spent in seconds and the halt would come too early."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-3
    summary: "One member's expired deadline can no longer cancel the backoff other members are waiting on. This hardens the group wait that Stories 1 and 2 rely on."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-4
    summary: "Sharing one calculation keeps group events on the same fields and cap as the serial loop, which is what Task 2 asks for. The serial loop's event fields and cap are unchanged."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-5
    summary: "These edits change layout only and enlarge the diff. They alter no output, CLI result or persisted state."
    accepted: false
    authority: engine
  - gate: architecture_review_as_built
    finding: "as-built:c93c9fac-61d0-4241-b6f8-e6c9a76811c6:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: src/conductor/src/engine/rate-limit-observation.ts:24 introduces Date.now() in a new module without a clock-boundary allowlist entry, violating D4's prohibition on new unapproved external touches. This is a boundary-ratchet violation, not a pending-clock-port seam bypass. Require the existing now parameter and supply it from the already-allowlisted group caller; the serial caller already supplies it."
---

## Cost
input: 1649126
output: 162051
cache_read: 28493077
cache_creation: 1859344
cost_usd: 31.0502
dispatches: 46
retries: 4
halts: 2
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 1648966, output: 85199, cache_read: 22347671, cache_creation: 0, cost_usd: 13.4087, dispatches: 25, cost_unmetered: 0
  claude: input: 160, output: 76852, cache_read: 6145406, cache_creation: 1859344, cost_usd: 17.6415, dispatches: 21, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","29c80027-d5bc-475f-8582-62a28f2b3d93","lifecycle-step","finish"]

## Build Review
laps_to_pass: 3
skipped: 5
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 0, judged: 5
  implementationQuality: failures: 5, judged: 5
  security: failures: 0, judged: 5
  testQuality: failures: 0, judged: 5
skip_reasons:
  paths-unmatched: 5
