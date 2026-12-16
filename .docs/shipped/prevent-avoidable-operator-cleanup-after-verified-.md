---
slug: prevent-avoidable-operator-cleanup-after-verified-
spec_hash: 4cfb054b37beaad67ab9f659b43d0f1f739596010b1b18677e31fbd87bbe0034
pr: https://github.com/jstoup111/ai-conductor/pull/3751
shipped: 2026-12-16
engine_version: 20261215T151900Z-42d48ef0629d
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "These edits isolate test fixtures for telemetry spooling and remediation planning, which are unrelated to rebase recovery. They change no production code, operator-visible output or persisted state."
    accepted: false
    authority: engine
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-2
    summary: "The reflows change no behavior, CLI result or persisted state. The committed halt record shows the test_suite pre-check rejecting files that were not in canonical format, which explains reformatting files the feature touched. The cost is a larger diff to review."
    accepted: false
    authority: engine
  - gate: architecture_review_as_built
    finding: "as-built:c57ce196-6389-4ee2-b0b7-e614388e8754:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 99%: admission checks at src/conductor/src/engine/daemon-rekick.ts:223 and :239 precede substantial asynchronous work, then src/conductor/src/daemon-cli.ts:2613 unconditionally renames HALT and :2614 removes its class. Halt and park writers do not share the dispatch lease (engine/halt-marker.ts:153; engine/park-marker.ts:259). A replacement halt arriving after validation can therefore be cleared as the earlier generation. Serialize these mutations and conditionally clear the exact verified halt."
  - gate: architecture_review_as_built
    finding: "as-built:c57ce196-6389-4ee2-b0b7-e614388e8754:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 99%: src/conductor/src/daemon-cli.ts:2591 omits applyRebaseVerdicts' child argument, so region verdict updates target flat records. The subsequent transition receives child at :2608 and checks child records instead. Carry the verified execution child consistently through verdict evaluation and transition application."
  - gate: architecture_review_as_built
    finding: "as-built:c57ce196-6389-4ee2-b0b7-e614388e8754:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 98%: src/conductor/src/daemon-cli.ts:2591 always recomputes verdicts before inspecting an existing recovery operation. applyRebaseVerdicts overwrites its durable descriptor with a provisional operation at engine/rebase.ts:2849, defeating the prior-operation check at engine/rebase-transition.ts:254. Resume the recorded pending transition, or recognize its completed result, before creating another descriptor."
  - gate: architecture_review_as_built
    finding: "as-built:c57ce196-6389-4ee2-b0b7-e614388e8754:4"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 99%: src/conductor/src/daemon-cli.ts:2615–2618 attaches only AuditTrailWriter to the feature emitter, leaving the recovery event absent from the feature's canonical .pipeline/events.jsonl; the separate daemon emission has no feature identity. Clearing at :2613 also precedes event publication without restart reconciliation. Persist feature-attributed recovery through the existing event spine and reconcile interrupted publication."
  - gate: architecture_review_as_built
    finding: "as-built:c57ce196-6389-4ee2-b0b7-e614388e8754:5"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4"
    outcome: remediated
    summary: "Verified, 99%: src/conductor/test/structural/boundary-allowlist.txt:308 and :309 add filesystem exceptions for rebase-recovery-attempt.ts and rebase-replay.ts, violating the approved shrink-only ratchet. Remove both additions and supply the needed filesystem capabilities through compliant wiring."
  - gate: architecture_review_as_built
    finding: "as-built:2812ed1f-d972-444b-b312-7c86ba3f4777:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-07-04-park-unpark-cli-verbs decision 2"
    outcome: remediated
    summary: "Verified, 99%: the new serialization repair prevents parking a running stacked feature. engine/park-marker.ts:257–258 requires the dispatch lease and throws before publishing the park. The separate operator CLI reaches this through engine/daemon-park-cli.ts:352, while executor-child-runtime.ts:122/:143 or daemon-runner.ts:443/:455 holds that lease throughout dispatch. The park cannot reach the live daemon's next decision point; the same pre-marker refusal also breaks D3's already-parked idempotency. Serialize recovery mutations while preserving operator park publication during an active dispatch."
  - gate: architecture_review_as_built
    finding: "as-built:2812ed1f-d972-444b-b312-7c86ba3f4777:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 99%: prior finding 3 remains unresolved. daemon-cli.ts:2685 and :2723 supply a stable verified-rebase operation ID; engine/rebase.ts:2862 assigns it to the provisional descriptor with empty transition arrays, persisted at :2885. On restart, daemon-cli.ts:2702 invokes completeInterruptedRebaseOperation, but engine/rebase-transition.ts:135 recognizes provisional records only by the preparing- prefix. Its fallback at :145–147 therefore reconciles an empty gate set and can clear HALT without required invalidation. Preserve recognizable provisional state independently of the stable operation ID."
  - gate: architecture_review_as_built
    finding: "as-built:e74de9b5-a6f7-421e-89b3-8f4c683f4d64:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 99%: the newly introduced marker lock creates a durable directory and UUID-only owner at src/conductor/src/engine/feature-dispatch-lease.ts:122–123, removes it only on release at :127, and merely times out on an existing directory at :134. There is no abandoned-owner reconciliation. A process death while holding this lock permanently prevents subsequent recovery clears at src/conductor/src/daemon-cli.ts:2745–2748. Make the new lock recoverable after owner death without requiring operator cleanup."
  - gate: architecture_review_as_built
    finding: "as-built:e74de9b5-a6f7-421e-89b3-8f4c683f4d64:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 98%: the replacement-halt protection remains incomplete in the new conditional-clear helper. src/conductor/src/engine/halt-marker.ts:67–69 checks the old generation, then unconditionally renames the current HALT; claimed-generation validation occurs only at :73–75. Writers may proceed after the lock timeout. If a replacement is published between the check and rename, a crash after rename leaves that replacement hidden under a random claim. No restart reconciliation restores these claims, and engine/daemon-rekick.ts:870 discovers only canonical HALT. Preserve replacement blockers across interruption at this boundary."
  - gate: architecture_review_as_built
    finding: "as-built:e74de9b5-a6f7-421e-89b3-8f4c683f4d64:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4"
    outcome: remediated
    summary: "Verified, 99%: the latest repair adds `engine/feature-dispatch-lease.ts -> clock` at src/conductor/test/structural/boundary-allowlist.txt:176 for new Date.now calls at src/conductor/src/engine/feature-dispatch-lease.ts:118 and :134. Commit 7d738d572d confirms this new exception, violating the approved shrink-only ratchet. Remove the exception and inject the clock capability through compliant wiring or avoid the new boundary touch."
  - gate: architecture_review_as_built
    finding: "as-built:0fc0974c-29ba-4aed-abc9-0b4f4bc226a1:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 98%: prior abandoned-lock finding remains incomplete. In src/conductor/src/engine/feature-dispatch-lease.ts:182, competing reclaimers can both observe the same dead reclamation owner; the unconditional removal at :187 can then delete the other's newly published live claim. Both can pass :199, allowing the delayed contender's rename/removal at :204–205 to displace a freshly acquired live lock. Make interrupted reclamation preserve exclusive ownership even with competing reclaimers."
  - gate: architecture_review_as_built
    finding: "as-built:0fc0974c-29ba-4aed-abc9-0b4f4bc226a1:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 99%: prior interrupted-clear finding remains incomplete. In src/conductor/src/engine/halt-marker.ts:149–165, an absent matching class claim leaves any canonical HALT.class untouched when the body is restored at :167. With a conflicting class, restoration publishes the body at :167 before removing that class at :184; a crash between them leaves a misclassified canonical halt that subsequent reconciliation skips at :128–134. Multiple retained body claims selected at :137 further prevent attributing the surviving canonical class to the restored body. Preserve fail-closed body/class attribution across interruption of reconciliation itself."
  - gate: architecture_review_as_built
    finding: "as-built:ca9af20e-124b-4be0-8f02-929c1ce222be:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 99%: the prior interrupted-reconciliation finding remains incomplete. A crash after halt-marker.ts:312 links the canonical body but before :327 removes its claim leaves both sharing an inode. On restart, :221–224 deletes the matching class and generation claims but :226 returns without removing the body claim. The next reconciliation therefore finds that body claim without proof and deletes the valid canonical class at :211. Startup and maintenance repeat reconciliation through daemon-cli.ts:2426/:2746 and daemon-rekick.ts:875; admission then skips the unclassified halt at :206. Make restoration and claim cleanup restart-safe and idempotent across consecutive passes."
  - gate: architecture_review_as_built
    finding: "as-built:ca9af20e-124b-4be0-8f02-929c1ce222be:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-19-verified-rebase-admission decision 3"
    outcome: remediated
    summary: "Verified, 98%: the latest abandoned-lock repair introduces a permanent recovery limit at feature-dispatch-lease.ts:172–189. Eight successive interruptions after reclamation-claim publication at :177 leave eight dead predecessors. Every later acquisition traverses the same eight claims and returns false without progress, permanently retaining the halt despite no live owner. This newly introduced repair must preserve bounded work while allowing subsequent passes to recover a valid interrupted-reclamation chain."
---

## Cost
input: 10172491
output: 862863
cache_read: 187719897
cache_creation: 7244787
cost_usd: 149.1034
dispatches: 168
retries: 37
halts: 17
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 0
providers:
  codex: input: 10172049, output: 612047, cache_read: 162699938, cache_creation: 0, cost_usd: 80.2121, dispatches: 118, cost_unmetered: 0
  claude: input: 442, output: 250816, cache_read: 25019959, cache_creation: 7244787, cost_usd: 68.8913, dispatches: 50, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","10c6e30c-0666-46e6-b56b-89291fb8f61b","lifecycle-step","build"],step:execution\u0000["timing-rollup","persisted-ledger","6b34cba7-0c42-40f7-bb3f-1e14a3cdd92d","lifecycle-step","finish"],step:execution\u0000["timing-rollup","persisted-ledger","c919bbfa-aaa5-4e8d-b25e-32fd2bb3b73f","lifecycle-step","build"],step:execution\u0000["timing-rollup","persisted-ledger","ef7ba227-ce4d-445d-8130-5a828656bac0","lifecycle-step","test_suite"],step:execution\u0000["timing-rollup","persisted-ledger","fea68b13-a027-418b-a753-9b986d4f4ff5","lifecycle-step","test_suite"]

## Build Review
laps_to_pass: 3
skipped: 11
cache_hits: 0
infrastructure_failures: 0
rubrics:
  eventSpine: failures: 0, judged: 11
  implementationQuality: failures: 11, judged: 11
  security: failures: 0, judged: 11
  testQuality: failures: 3, judged: 11
skip_reasons:
  paths-unmatched: 11


<!-- build-review-accepted-risk:start -->
## Accepted build-review risk

Accepted findings: 0


- Operator-resolved case: `9373641d-67c6-4e41-8da6-aedad80db133` — source ids: `implementationQuality:sha256:88bd7ac8a19e9a7f2f33034e0a80ac178d8192d52a69dfbcb9f5e2c6af33811b`, `implementationQuality:sha256:5cdf92cbc6162fcf7856a930d817874a658719addec05acbf2105457ff41d081`

Details are retained in the feature's local build-review disposition store.
<!-- build-review-accepted-risk:end -->