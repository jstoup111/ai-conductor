# ADR: Explain routed repairs on intact published stacks

**Date:** 2026-12-25
**Status:** APPROVED
**Deciders:** Operator, #3269 scope and option A on 2026-12-25

## Context

A lower child may need correction after review. The freeze protects other people's edits. The abandoned #3579 also demonstrated that a later repair can make an older finding appear to explain the wrong change, and a crash can lose evidence of a push.

## Options Considered

### Option A. Refresh intact series and explain changes in place
Preserves review threads. Requires guarded writes, resumable partial success and three independently checked children.

### Option B. Attach comments to existing exits only
Costs less but every published admission currently refuses. This cannot reach the affected reviewer.

## Decision

1. **Check eligibility first.** Only an active intact stack with whole-feature routing and verified host execution may enter from audit, kickback, remediation or stack land. Check every member, expected PR, head, base, open status, native membership, no lastSeen and remote tip equal to the pushed receipt. Name any unsafe member and #3268. Preserve the #3860 veto across all routes for active, deferred or unverifiable leaf execution regardless of settings. Refuse new opted-in leaf execution on published stacks. A regular host located at the leaf is distinct.
2. **Commit authority with application.** Version a CAS blob at refs/conductor/<slug>/refresh. Bind publication identity, member, expected receipt, target and round/host snapshots of previous and resulting parent and tip. Journal the complete update before application and include it with the applied ref transaction, including recovery. Use the settling transaction for a physical leaf host. Keep prior obligations immutable through teardown. On conflict, stale refs, incomplete proof or mixed state publish nothing. Preserve the current restack algorithm, cascade limits and recovery checks.
3. **Only FINISH may refresh.** Before new probes require existing durable stacked child state. After required gates and before ordinary PR establishment, reconcile only a matching push intent and verify all current receipts. Bottom up use executeRemoteGit with a ledger-bound authorization and exact expected lease for the verified target. An exact receipt or a proved newer descendant receipt covers the target. Never reverse it. A changed remote without receipt or exact pending intent halts. Repeat target checks at the boundary. Recheck native assembly before comments. Preserve create-only paths, base refresh freeze, rewind, unrelated repair, CI, sweep and re-kick restrictions.
4. **Freeze attribution.** Compare the member's own change over each captured parent range with stable patch identity, excluding incidental context and accounting for content-sensitive changes. Use the preceding applied snapshot for consecutive repairs before the next push. Freeze each earned target before the next round can obscure it. Only changed hosts and changed members above qualify. Exclude rebases alone, unchanged tips, abandoned, unpublished and single PR work. Give commit subjects, finding, placement and rationale or operator reason and identity or revalidation gate. Identify rebase-only members on the host and link back from changed members above. Sanitize untrusted text.
5. **Deliver once.** Host marker routed-fix:<roundId>:<pr>, member above routed-refresh:<newTip>:<pr>. Persist obligations by marker, retain posted history and never derive new debt for settled rounds. Bind paginated lookup and pull-request.comment.create through executeGithubOperation to the intended repository and PR. Verify author and exact marker. Claim by CAS before create. Confirm or adopt a matching comment, retry known refusals within FINISH bounds and halt naming the PR on uncertainty. An ambiguous attempt permits read reconciliation only. No outcome with unpaid work.
6. **Recover audit evidence.** For each proved refresh or explanation, persist stack_member_refreshed or stack_member_comment_posted through the existing spine with deterministic eventId. Reconcile missing occurrences before completion, including adoption, and deduplicate replay in EventPersister. Preserve ownership refusal events. Git evidence alone authorizes writes.
7. **Reopen narrowly and activate last.** After successful admission clear stale completion choices. On return invalidate required leaf gates and finish while preserving rebase and its verdict. A present unparked active stack with open work or pending receipts, explanations or audit may bypass completed and processed skips until settled. Retain shipped dedup diagnostics. First isolate evidence and guarded push, then FINISH and audit, then enable routing and activation. Existing refusal holds through both earlier children.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | Existing push intents, Git transactions and native assembly can be reused | verified | high | yes | Would require a new authority model | Verified against stack-publication, restack-executor and remote-git-operations |
| A2 | Native membership can persist through a leased update | inferred | medium | yes | Stop on failed verification before explaining or finishing | APPROVED by operator 2026-11-01 |
| A3 | Guarded operations and durable success events satisfy the requested audit | inferred | high | yes | Another audit projection would be needed | APPROVED by operator 2026-11-01 |

## Consequences

### Positive
The reviewer sees the reason at the correct PR. An interrupted refresh resumes from proved effects.

### Negative
Branch updates are sequential. Interruption may leave a temporarily inconsistent series. A refusal by branch protection, lost publication identity or ambiguous comment may require human inspection. Existing repository rules govern approval dismissal.

### Follow-up Actions
Reserve adoption of independently changed or partly merged stacks for #3268. Keep deferred placement with #3860.
