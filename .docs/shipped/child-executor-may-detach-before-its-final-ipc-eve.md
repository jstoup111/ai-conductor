---
slug: child-executor-may-detach-before-its-final-ipc-eve
spec_hash: 08ba87af0e5651192795b25c558ab0d8b16ea336ea033b0fe72c7851b8ea425e
pr: https://github.com/jstoup111/ai-conductor/pull/3864
shipped: 2026-12-20
engine_version: 20261220T121855Z-8ad4a1e4d6db
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "No story criterion covers outcome messages; the criteria cover only feature events. Dispatch results and death-attribution events can change, which is visible to the operator. The change directly serves the plan intent, though: messages the child sent before exit were being lost and should be drained. It is the same defect class, applied to the outcome message."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-2
    summary: "This is fail-closed hardening that the plan did not list. It became necessary because the drain keeps the attachment alive after exit, so late projection decisions and teardown failures can now occur. It serves S1.3 and S1.4, which require collection exactly once and nothing leaked or received afterwards."
    accepted: false
    authority: engine
---

## Cost
input: 1231038
output: 89113
cache_read: 15705614
cache_creation: 490180
cost_usd: 11.1163
dispatches: 38
retries: 4
halts: 5
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 1230958, output: 66972, cache_read: 14563827, cache_creation: 0, cost_usd: 6.5233, dispatches: 24, cost_unmetered: 0
  claude: input: 80, output: 22141, cache_read: 1141787, cache_creation: 490180, cost_usd: 4.5929, dispatches: 14, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","40637bac-5114-4c4a-82d9-88e84afe68b2","lifecycle-step","build"],step:execution\u0000["timing-rollup","persisted-ledger","5f8b7ea2-283d-4429-a8a1-03e69e45bb37","lifecycle-step","finish"]

## Build Review
laps_to_pass: 5
skipped: 7
cache_hits: 6
infrastructure_failures: 4
rubrics:
  eventSpine: failures: 0, judged: 7
  implementationQuality: failures: 4, judged: 4
  security: failures: 0, judged: 7
  testQuality: failures: 0, judged: 6
skip_reasons:
  paths-unmatched: 7


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `537ad6e6-59a8-4e68-b421-0b2826293482` — source ids: `implementationQuality:sha256:d03167857fe616f7d0d04845a5d13b8608835625b90dd501a2bf3a9f2156239f`
- Operator-resolved case: `cf893200-6fa3-4457-9914-9459415c5a15` — source ids: `implementationQuality:sha256:fee8d7f1b503d31ad7bcdead4a481ed0f0a164403161c95fe9726eb42aa3b439`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->