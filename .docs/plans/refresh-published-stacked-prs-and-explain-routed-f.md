# Implementation Plan: Refresh published PRs and explain routed fixes

**Date:** 2026-12-25
**Design:** .docs/specs/2026-12-25-refresh-published-stacked-prs-and-explain-routed-f.md
**Stories:** .docs/stories/refresh-published-stacked-prs-and-explain-routed-f.md
**Conflict check:** Clean as of 2026-12-25

## Summary

#3269. Keep reviewed PRs, prove permission to refresh them and explain only changed contributions. Activate once all protections exist.

## Technical Approach

- Use current main as the contract. Reuse reviewed hunks and focused tests from #3579 by path. Inspect `git diff cab6cefe13 4eb0afba16 -- <owned path>` read-only where available. The parked tree reports 25 of 26 tasks complete but it predates #3872. Never replay the entire branch, import its pipeline, edit parked refs, replace newer leaf safeguards or update goldens. The steps below specify the behavior independently of that checkout.
- Preserve one file owner per child. Keep existing interfaces backwards compatible. Child 1 supplies versioned snapshots, receipt classification, and guarded authority. Child 2 consumes seeded valid snapshots via production FINISH and verifies actual comments and persisted audit. Neither child creates repair authority on a live route. Child 3 supplies that producer and final activation. Verify each child with its focused cases before carrying it forward.
- A member's remote must equal its receipt. A receipt newer than the recorded repair proves coverage only by ancestry, never by inequality. A matching outstanding intent may be adopted only for the precise branch and target. Reconcile proved effects before clearing their audit obligations. Keep original per-round endpoints and explanation inputs independent of the latest push target. No recomputation of earlier paid targets.
- Preserve existing cascade cap, current restack conflict and recovery rules and required gate evidence. If a child restack conflicts or stops, retain the last verified closure and its task evidence, resolve through existing journal recovery, recheck changed paths, then resume at outstanding work. Never build on an unverified resolution. No dependency on #3599 or deferred leaf placement.
- Retain the current guarded transport and refusal path. No external GitHub, daemon, provider or live checkout needed for tests. Use isolated local Git only for ancestry, refs, recovery and leases. Fake the external adapters, clocks and transports. Bound Conductor runs at named transitions with valid evidence and awaited cleanup.

## Prerequisites

Existing routed repair and native stack support on main. Preserve #3860 refusals independently of settings at admission, exit, recovery, FINISH and the final push guard. Refuse uncertain membership, missing data and conflicting external updates. No branch protection changes.

## Slices

| Slice | Title | Tasks |
| --- | --- | --- |
| 1 | Durable evidence and branch protection | 1, 2, 3 |
| 2 | Resume FINISH and deliver audited explanations | 4, 5, 6, 7, 8, 9, 10 |
| 3 | Integrate recovery and enable eligible repairs | 11, 12, 13, 14, 15, 16 |

## Tasks

### Task 1: Preserve repair evidence
**Story:** Story 1
**Type:** infrastructure
**Dependencies:** none

**Steps:**
1. Inspect current stack-refresh-ledger.ts callers and the matching #3579 work (prior tasks 1). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through stack-refresh-ledger ref reader. The checks follow Story 1 in order.
3. Validate versioned CAS state by publication, member, round, expected lease, old and new parent and tip, PR, host, explanation inputs and status. Carry previous unpaid work forward.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise stack-refresh-ledger ref reader with successive repairs on different children. When state is read after restart, assert that both original ranges and unpaid explanations survive.
- [test] Exercise stack-refresh-ledger ref reader with a malformed blob, reused slug or concurrent write. When a writer claims the repair, assert that the claim fails without replacing stored state.

**Files:**
- `src/conductor/src/engine/stack-refresh-ledger.ts`
- `src/conductor/test/engine/stack-refresh-ledger.test.ts`

### Task 2: Avoid backward publication
**Story:** Story 2
**Type:** infrastructure
**Dependencies:** Task 1

**Steps:**
1. Inspect current stack-refresh-ledger.ts callers and the matching #3579 work (prior tasks 1). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through refresh pending classifier with local Git. The checks follow Story 2 in order.
3. Compare recordedTip ancestry before considering the old lease. Separate covered pushes from pending explanations and audit.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise refresh pending classifier with local Git with a receipt equal to or descending from the target. When pending updates are listed, assert that the member has no pending push.
- [test] Exercise refresh pending classifier with local Git with an unrelated receipt other than the original lease or unknown ancestry. When pending work is checked, assert that publication is blocked for that member.

**Files:**
- `src/conductor/src/engine/stack-refresh-ledger.ts`
- `src/conductor/test/engine/stack-refresh-receipts.realgit.test.ts`

### Task 3: Constrain branch updates
**Story:** Story 3
**Type:** infrastructure
**Dependencies:** Tasks 1, 2

**Steps:**
1. Inspect current stack-tip-guard.ts callers and the matching #3579 work (prior tasks 5–6). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through executeRemoteGit with an isolated bare remote. The checks follow Story 3 in order.
3. Pass explicit FINISH authority to guardPublishedStackWrite. Validate the entire member set against receipts, slug and exact target at execution. Retain existing intents and leaf veto. Keep default callers fast-forward only.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise executeRemoteGit with an isolated bare remote with intact members and a verified repair. When FINISH requests the authorized rewrite, assert that only the intended branch advances under the exact prior lease.
- [test] Exercise executeRemoteGit with an isolated bare remote with missing authorization, wrong target, changed sibling or race at push. When a rewrite is attempted, assert that the update is refused and external edits remain intact.
- [test] Exercise executeRemoteGit with an isolated bare remote with active, deferred or unreadable leaf work after a settings change. When a refresh is requested, assert that the #3860 refusal precedes any push.

**Files:**
- `src/conductor/src/engine/stack-tip-guard.ts`
- `src/conductor/src/engine/push-lease.ts`
- `src/conductor/src/engine/remote-git-operations.ts`
- `src/conductor/src/engine/stack-publication-record.ts`
- `src/conductor/test/engine/stack-tip-guard.test.ts`
- `src/conductor/test/engine/refresh-lease.realgit.test.ts`

### Task 4: Preserve ordinary publication
**Story:** Story 4
**Type:** negative-path
**Dependencies:** Task 3

**Steps:**
1. Inspect current finish-publication-production.ts callers and the matching #3579 work (prior tasks 7, 11). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through production FINISH observation and existing N=1 golden tests. The checks follow Story 4 in order.
3. Require durable child state before any additional Git probes or intent reconciliation. Require an active publication and valid evidence. Preserve unchanged N=1 fixtures and tests.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise production FINISH observation and existing N=1 golden tests with a single PR including a remediated one. When FINISH runs, assert that Git arguments and rendered output remain byte-identical and there is no routed comment.
- [test] Exercise production FINISH observation and existing N=1 golden tests with an unpublished or torn-down stack. When FINISH runs, assert that no refresh or routed comment occurs.

**Files:**
- `src/conductor/src/engine/finish-publication-production.ts`
- `src/conductor/src/engine/finish-publication.ts`
- `src/conductor/test/engine/finish-publication-isolation.test.ts`

### Task 5: Resume in parent order
**Story:** Story 5
**Type:** happy-path
**Dependencies:** Tasks 3, 4

**Steps:**
1. Inspect current finish-publication.ts callers and the matching #3579 work (prior tasks 7–9). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through FINISH production transition using local Git and fake PR responses. The checks follow Story 5 in order.
3. Select refresh_published_members before establish_pr. Adopt only exact intent proof before verifying all receipts and open PR identities. Guard pushes in ascending order. Persist progress per member. Verify native assembly before explanations.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise FINISH production transition using local Git and fake PR responses with a gated three-member repair interrupted after the first push. When publication resumes, assert that only remaining changed members push in parent order with the leaf last and assembly is verified before comments.
- [test] Exercise FINISH production transition using local Git and fake PR responses with a completed remote push with matching intent but missing receipt. When publication resumes, assert that the receipt is adopted without repeating the push.
- [test] Exercise FINISH production transition using local Git and fake PR responses with a newer confirmed descendant receipt. When publication resumes, assert that the branch never moves backward and that member is never pushed again.
- [test] Exercise FINISH production transition using local Git and fake PR responses with a diverged tip, stale intent, lease refusal or failed membership verification. When FINISH reaches the unsafe step, assert that it names the member and issues no further push, comment or outcome.

**Files:**
- `src/conductor/src/engine/finish-publication.ts`
- `src/conductor/src/engine/finish-publication-production.ts`
- `src/conductor/src/engine/stack-publication.ts`
- `src/conductor/test/engine/finish-publication-refresh.realgit.test.ts`
- `src/conductor/test/engine/finish-publication-refresh.test.ts`

### Task 6: Attribute each changed diff
**Story:** Story 6
**Type:** happy-path
**Dependencies:** Tasks 1, 5

**Steps:**
1. Inspect current rewrite-map.ts callers and the matching #3579 work (prior tasks 10–11). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through routedCommentTargets on real parent and child commits. The checks follow Story 6 in order.
3. Compare frozen per-round ranges against their own parents with zero-context stable patch identity and content-sensitive fallback for whitespace and binary changes. Never regenerate settled obligations.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise routedCommentTargets on real parent and child commits with a changed host and changed member above. When targets are selected, assert that the host qualifies once per round and the member above once per resulting tip and PR regardless of host.
- [test] Exercise routedCommentTargets on real parent and child commits with an unchanged tip, pure rebase or abandoned repair. When targets are selected, assert that the unaffected child has no explanation due.
- [test] Exercise routedCommentTargets on real parent and child commits with a paid correction on child one then a repair on child two. When targets are selected, assert that only the second repair earns a new explanation.
- [test] Exercise routedCommentTargets on real parent and child commits with a missing parent object or failed comparison. When targets are selected, assert that selection stops without marking any target paid.

**Files:**
- `src/conductor/src/engine/rewrite-map.ts`
- `src/conductor/src/engine/routed-fix-comment.ts`
- `src/conductor/test/engine/routed-fix-targets.realgit.test.ts`

### Task 7: Explain the decision
**Story:** Story 7
**Type:** happy-path
**Dependencies:** Task 6

**Steps:**
1. Inspect current routed-fix-comment.ts callers and the matching #3579 work (prior tasks 12–13). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through rendered routed-fix-comment bodies. The checks follow Story 7 in order.
3. Use subjects, items, placement code, allocation retryHint and matching as-built context. Escape untrusted markers. Render routed-fix:<roundId>:<pr> and routed-refresh:<newTip>:<pr> exactly.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise rendered routed-fix-comment bodies with an audit correction. When the host explanation is read, assert that it gives commit subjects, finding, placement decision, available rationale, matching as-built detail and rebase-only members.
- [test] Exercise rendered routed-fix-comment bodies with operator and revalidation corrections. When the explanations are read, assert that they give the change and placement with operator identity and reason or failing gate respectively.
- [test] Exercise rendered routed-fix-comment bodies with a changed member above. When its explanation is read, assert that it identifies the changed diff and links its host PR.
- [test] Exercise rendered routed-fix-comment bodies with embedded markers or absent optional rationale. When the explanation is rendered, assert that exactly one canonical marker remains with no fabricated rationale.

**Files:**
- `src/conductor/src/engine/routed-fix-comment.ts`
- `src/conductor/test/engine/routed-fix-comment-body.test.ts`

### Task 8: Recover delivery
**Story:** Story 8
**Type:** happy-path
**Dependencies:** Tasks 5, 6, 7

**Steps:**
1. Inspect current finish-publication.ts callers and the matching #3579 work (prior tasks 14–16). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through production FINISH with guarded GitHub fake. The checks follow Story 8 in order.
3. Select post_routed_comments after verification. Use actual selector and renderer. Paginate guarded lookup. CAS owed to attempting before create and save posted on confirmed success. Only definitive no-effect failures can reset to owed. Bound attempts and retain ambiguous claims for read-only reconciliation.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise production FINISH with guarded GitHub fake with two changed hosts and a changed child above. When the verified refresh finishes twice, assert that each affected PR receives one explanation per earned marker and completion follows delivery.
- [test] Exercise production FINISH with guarded GitHub fake with interruption between create and receipt. When a genuine marker is on the last page during resume, assert that the comment is adopted without duplicate creation or another push.
- [test] Exercise production FINISH with guarded GitHub fake with timeout, incomplete lookup, spoofed marker, competing claim or unreadable route. When delivery cannot be confirmed, assert that bounded recovery names the PR and leaves the explanation unpaid without another create or completion.
- [test] Exercise production FINISH with guarded GitHub fake with a paid round followed by a different host repair. When FINISH runs again, assert that the new host receives only its own explanation without older attribution.

**Files:**
- `src/conductor/src/engine/finish-publication.ts`
- `src/conductor/src/engine/finish-publication-production.ts`
- `src/conductor/src/engine/routed-fix-comment.ts`
- `src/conductor/test/engine/routed-fix-comments.test.ts`

### Task 9: Enforce operation ownership
**Story:** Story 9
**Type:** happy-path
**Dependencies:** Task 8

**Steps:**
1. Inspect current finish-publication-production.ts callers and the matching #3579 work (prior tasks 17). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through FINISH through executeGithubOperation and the invocation audit. The checks follow Story 9 in order.
3. Validate member-bound runners before every lookup and create. Preserve refusal telemetry. Register operations in the existing audit.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise FINISH through executeGithubOperation and the invocation audit with verified ownership. When an explanation is sent, assert that guarded lookup and pull-request.comment.create target the intended repository and PR.
- [test] Exercise FINISH through executeGithubOperation and the invocation audit with a wrong runner or denied ownership. When a comment is attempted, assert that the refusal is audited and no transport write or completion occurs.

**Files:**
- `src/conductor/src/engine/finish-publication-production.ts`
- `src/conductor/src/engine/github-invocation-audit.ts`
- `src/conductor/test/engine/routed-fix-comments.test.ts`
- `src/conductor/test/engine/github-ownership/24-enforce-the-production-invocation-boundary-mechanically.test.ts`

### Task 10: Replay missing audit evidence
**Story:** Story 10
**Type:** happy-path
**Dependencies:** Tasks 5, 8, 9

**Steps:**
1. Inspect current events.ts callers and the matching #3579 work (prior tasks 18). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through production FINISH through EventPersister and persisted event lines. The checks follow Story 10 in order.
3. Key stack_member_refreshed and stack_member_comment_posted by deterministic eventId for publication, target and push identity or marker. Persist durably before clearing audit debt. Recover exact intent and marker adoption.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise production FINISH through EventPersister and persisted event lines with fresh, previously receipted or adopted pushes and comments. When FINISH resumes twice, assert that each proved effect has exactly one success event identifying its member, target or marker and round.
- [test] Exercise production FINISH through EventPersister and persisted event lines with an interrupted audit write. When the next FINISH resumes, assert that it restores the missing event without repeating the remote effect.
- [test] Exercise production FINISH through EventPersister and persisted event lines with an unpaid or refused effect. When recovery inspects evidence, assert that there is no success event for that effect.

**Files:**
- `src/conductor/src/types/events.ts`
- `src/conductor/src/engine/event-persister.ts`
- `src/conductor/src/engine/event-sinks.ts`
- `src/conductor/src/engine/finish-publication-production.ts`
- `src/conductor/test/engine/event-persister.test.ts`
- `src/conductor/test/engine/finish-refresh-audit.test.ts`

### Task 11: Journal refresh authority
**Story:** Story 11
**Type:** infrastructure
**Dependencies:** Task 10

**Steps:**
1. Inspect current restack-executor.ts callers and the matching #3579 work (prior tasks 2–4). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through routed exit and teardown with local Git. The checks follow Story 11 in order.
3. Build immutable snapshot with previous applied endpoints or pushed receipts before replacement. Journal with queue and apply in one checked transaction. For physical leaf host settle in route CAS. Enumerate refresh ref at teardown only.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise routed exit and teardown with local Git with an eligible lower or physical leaf host. When verified work settles, assert that the repair and its refresh authority commit together exactly once and teardown clears that authority.
- [test] Exercise routed exit and teardown with local Git with a conflicting replay, changed ref or failed transaction. When the exit is attempted, assert that no partial authority, push or comment appears.
- [test] Exercise routed exit and teardown with local Git with an abandoned operator round. When stack land abandons it, assert that no new refresh entry or explanation appears.

**Files:**
- `src/conductor/src/engine/restack/restack-executor.ts`
- `src/conductor/src/engine/restack/restack-journal.ts`
- `src/conductor/src/engine/routing/routed-exit.ts`
- `src/conductor/src/engine/routing/routing-refs.ts`
- `src/conductor/test/engine/restack/restack-executor-refresh.realgit.test.ts`
- `src/conductor/test/engine/routing/routed-exit.realgit.test.ts`

### Task 12: Reconcile interrupted restacks
**Story:** Story 12
**Type:** negative-path
**Dependencies:** Task 11

**Steps:**
1. Inspect current restack-recovery.ts callers and the matching #3579 work (prior tasks 25). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through stack preflight invoking actual journal recovery. The checks follow Story 12 in order.
3. Revalidate the journal identity, current refs and route proof with existing recovery. Preserve rollback and limits. Apply only a proved transition. Suppress queued base refresh. Do not require a different replay algorithm.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise stack preflight invoking actual journal recovery with interruptions before and after application. When recovery runs twice, assert that completed work is retained once with one settled refresh entry and no base refresh or publication.
- [test] Exercise stack preflight invoking actual journal recovery with mixed, changed or unverifiable heads. When recovery runs, assert that it halts without advancing refs, granting new authority or publishing.

**Files:**
- `src/conductor/src/engine/restack/restack-recovery.ts`
- `src/conductor/src/engine/restack/stack-preflight.ts`
- `src/conductor/test/engine/restack/restack-recovery-refusals.realgit.test.ts`
- `src/conductor/test/engine/restack/refresh-recovery.realgit.test.ts`

### Task 13: Resume outstanding work only
**Story:** Story 13
**Type:** happy-path
**Dependencies:** Task 12

**Steps:**
1. Inspect current daemon-backlog.ts callers and the matching #3579 work (prior tasks 23–24). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through daemon backlog through claims and re-kick. The checks follow Story 13 in order.
3. Gate the processed and completed exemptions on active publication, present worktree, unparked state and open route or proven debt. Respect halt exclusions. Preserve ordinary shipped warnOnce and watched PR handling.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise daemon backlog through claims and re-kick with a completed active feature with open work or unpaid pushes, comments or audit. When the daemon selects eligible work, assert that the present unparked feature is dispatched and after settlement returns to ordinary PR watching.
- [test] Exercise daemon backlog through claims and re-kick with a processed shipped slug with a covered descendant receipt and no debt. When the daemon scans twice, assert that it logs shipped dedup once for that slug and never dispatches it.
- [test] Exercise daemon backlog through claims and re-kick with a parked, halted or missing checkout. When reopening is evaluated, assert that there is no dispatch.

**Files:**
- `src/conductor/src/engine/daemon-backlog.ts`
- `src/conductor/src/engine/daemon-rekick.ts`
- `src/conductor/src/engine/daemon.ts`
- `src/conductor/src/engine/work-claims.ts`
- `src/conductor/src/engine/routing/routed-round-open.ts`
- `src/conductor/test/engine/daemon-backlog.test.ts`
- `src/conductor/test/engine/daemon-rekick.test.ts`
- `src/conductor/test/engine/work-claims.test.ts`
- `src/conductor/test/engine/daemon-refresh.test.ts`

### Task 14: Revalidate before FINISH
**Story:** Story 14
**Type:** happy-path
**Dependencies:** Task 13

**Steps:**
1. Inspect current routed-exit.ts callers and the matching #3579 work (prior tasks 21–22). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through Conductor leaf return through FINISH. The checks follow Story 14 in order.
3. Clear stale DONE and finish-choice only after successful admission. Handle interrupted cleanup idempotently. Re-pend required leaf gates and finish once while preserving published rebase. Require current evidence.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise Conductor leaf return through FINISH with an admitted correction. When the feature returns to the leaf, assert that stale completion choices clear and required leaf gates and FINISH become pending once while the rebase verdict remains byte-identical.
- [test] Exercise Conductor leaf return through FINISH with a failed leaf gate or stale verdict. When the feature reaches validation, assert that no publication or comment occurs.
- [test] Exercise Conductor leaf return through FINISH with an unpublished return. When gates are scheduled, assert that ordinary rebase and FINISH behavior is preserved.

**Files:**
- `src/conductor/src/engine/routing/routed-exit.ts`
- `src/conductor/src/engine/routing/round-admission.ts`
- `src/conductor/src/engine/routing/operator-round.ts`
- `src/conductor/src/engine/conductor.ts`
- `src/conductor/test/engine/routing/routed-exit.realgit.test.ts`
- `src/conductor/test/engine/conductor-finish-publication.test.ts`

### Task 15: Admit eligible host repairs
**Story:** Story 15
**Type:** happy-path
**Dependencies:** Tasks 12, 14

**Steps:**
1. Inspect current round-admission.ts callers and the matching #3579 work (prior tasks 19–20). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through route admission and stack land under the dispatch lease. The checks follow Story 15 in order.
3. Replace blanket refusal only for eligible host-mode entry. Verify every receipt, lastSeen, native membership and PR identity. Preserve all #3872 checks first. Use operator reason and repair eligibility. Never change execution mode.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise route admission and stack land under the dispatch lease with an intact published stack with routing enabled. When audit, kickback, remediation or stack land admits an eligible host repair, assert that one authorized host round opens for each independent case.
- [test] Exercise route admission and stack land under the dispatch lease with missing, closed, retargeted, lastSeen or diverged members. When admission is requested, assert that it names the member and #3268 without opening a round or changing completion state.
- [test] Exercise route admission and stack land under the dispatch lease with new opted-in leaf execution or active, deferred or unreadable leaf work. When admission is requested even after settings change, assert that it refuses before mutation and names #3860.

**Files:**
- `src/conductor/src/engine/routing/round-admission.ts`
- `src/conductor/src/engine/routing/operator-round.ts`
- `src/conductor/src/engine/conductor.ts`
- `src/conductor/src/engine/routing/published-admission.ts`
- `src/conductor/src/engine/restack/stack-preflight.ts`
- `src/conductor/test/engine/routing/round-admission-published.test.ts`
- `src/conductor/test/engine/routing/operator-round-open.realgit.test.ts`
- `src/conductor/test/engine/conductor-routing-published.test.ts`

### Task 16: Activate only eligible exits
**Story:** Story 16
**Type:** negative-path
**Dependencies:** Task 15

**Steps:**
1. Inspect current routed-exit.ts callers and the matching #3579 work (prior tasks 25–26). Port only compatible behavior. Preserve the live caller contract and deferred leaf guards.
2. Run focused failing cases through production routing matrix and Conductor through FINISH. The checks follow Story 16 in order.
3. Connect eligible published exits last. Recheck at exit and recovery. Exercise the actual lower-host path through restack, gates, FINISH, guarded fake GitHub and persisted audit. Parameterize every unrelated producer with bounded fixtures.
4. Run the focused tests to green and commit the scoped change.

**Done when:**
- [test] Exercise production routing matrix and Conductor through FINISH with an eligible three-child correction. When a lower host exits and the feature resumes through FINISH twice, assert that changed PRs get exactly one explanation and audit each, unchanged PRs get none and no push repeats.
- [test] Exercise production routing matrix and Conductor through FINISH with a raw post-closure commit. When preflight checks it, assert that it directs intact eligible work to stack land and names the blocking member for divergence without automatic repair.
- [test] Exercise production routing matrix and Conductor through FINISH with routing disabled, unrelated repair, base refresh, rewind, CI fix, autoresolve or base re-kick. When the published path is exercised, assert that no unauthorized rewrite or routed comment occurs and published rewind refuses with #3268.
- [test] Exercise production routing matrix and Conductor through FINISH with stale or diverged heads or new leaf debt after admission. When the exit is requested, assert that it refuses before restack or publication.

**Files:**
- `src/conductor/src/engine/routing/routed-exit.ts`
- `src/conductor/src/engine/restack/stack-preflight.ts`
- `src/conductor/src/engine/conductor.ts`
- `src/conductor/test/engine/published-route-matrix.realgit.test.ts`
- `src/conductor/test/engine/restack/stack-preflight-unlanded.realgit.test.ts`
- `src/conductor/test/engine/routing/routed-exit.realgit.test.ts`

## Integration Points

Task 3 owns the guarded Git boundary. Task 4 proves N=1 isolation. Task 5 owns resumed branch publication. Task 8 proves attribution through delivery, task 9 owns transport refusal and task 10 owns durable success replay. Tasks 11–12 cover the transaction, teardown and journal recovery. Task 13 owns daemon selection, task 14 owns leaf validation, task 15 owns admission, and task 16 owns activation across routes.

| Unresolved #3579 evidence | Owner and regression |
|---|---|
| S4.6 | Children 1, 2 and 3 separately prove descendant classification (2), no reverse push (5) and drained dispatch (13) |
| S4.8 | Child 3, task 13 checks the same processed slug twice |
| S8.7 and as-built 3 | Child 2, tasks 6 and 8 use actual successive diffs and real selection |
| S9.3 | Child 2, task 10 interrupts the production path before persistence and reads recovered events |
| S10.3 and as-built 1 | Child 2, task 4 preserves unmodified goldens. Child 3, task 16 supplies the missing producer matrix |
| As-built 2 | Child 2, tasks 6–8 key the member above by resulting tip and PR alone |

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-12-25-published-routed-refresh#D1 | task | task-15, task-16, task-3 | one authorized host round opens for each independent case |
| adr-2026-12-25-published-routed-refresh#D2 | task | task-11, task-12, task-1 | the repair and its refresh authority commit together exactly once and teardown clears that authority |
| adr-2026-12-25-published-routed-refresh#D3 | task | task-5, task-2, task-3, task-4, task-16 | only remaining changed members push in parent order with the leaf last and assembly is verified before comments |
| adr-2026-12-25-published-routed-refresh#D4 | task | task-6, task-7, task-11 | the host qualifies once per round and the member above once per resulting tip and PR regardless of host |
| adr-2026-12-25-published-routed-refresh#D5 | task | task-8, task-9 | each affected PR receives one explanation per earned marker and completion follows delivery |
| adr-2026-12-25-published-routed-refresh#D6 | task | task-10, task-9 | each proved effect has exactly one success event identifying its member, target or marker and round |
| adr-2026-12-25-published-routed-refresh#D7 | task | task-13, task-14, task-16 | the present unparked feature is dispatched and after settlement returns to ordinary PR watching |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D1 | no-change | none | Durable child state still decides stack publication. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D2 | no-change | none | The publication record's schema is unchanged. the ledger is a separate ref. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D3 | no-change | none | The two publication transitions are unchanged. two others are added under the new ADR. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D4 | no-change | none | `establish_child_prs` and `pushChildClosure` stay create-only. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D5 | no-change | none | `assemble_stack` is unchanged. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D6 | no-change | none | Member bodies are not re-rendered, as the new ADR records. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D7 | no-change | none | The ready flip is unchanged. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D8 | no-change | none | Required-check contracts are unchanged. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D9 | no-change | none | Only the leaf merge ships the feature. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D10 | no-change | none | Non-leaf lifecycle observation is unchanged. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D11 | task | task-3, task-5, task-15, task-16 | only the intended branch advances under the exact prior lease |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D12 | no-change | none | Teardown's proof is unchanged. it deletes the ledger through the routing ref list. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D13 | no-change | none | New writes use the existing guarded boundary. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D14 | no-change | none | New events extend the existing union. |
| adr-2026-10-12-routed-whole-feature-repair#D1 | no-change | none | Routing entry and classification are unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D2 | no-change | none | Owner derivation is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D3 | no-change | none | Residue routing is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D4 | no-change | none | Host movement is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D5 | no-change | none | Prerequisite claims are unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D6 | no-change | none | The route record is read, not reshaped. |
| adr-2026-10-12-routed-whole-feature-repair#D7 | no-change | none | Admission order is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D8 | no-change | none | The cursor is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D9 | no-change | none | Routed task appending is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D10 | no-change | none | The round receipt is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D11 | no-change | none | Repair obligations are unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D12 | no-change | none | The host's `build_review` is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D13 | task | task-11 | the repair and its refresh authority commit together exactly once and teardown clears that authority |
| adr-2026-10-12-routed-whole-feature-repair#D14 | no-change | none | The re-validation queue is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D15 | task | task-14 | stale completion choices clear and required leaf gates and FINISH become pending once while the rebase verdict remains byte-identical |
| adr-2026-10-12-routed-whole-feature-repair#D16 | no-change | none | The outbox is unchanged. |
| adr-2026-10-12-routed-whole-feature-repair#D17 | task | task-4 | Git arguments and rendered output remain byte-identical and there is no routed comment |
| adr-2026-10-12-routed-whole-feature-repair#D18 | no-change | none | The flag is unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D1 | no-change | none | The operator route kind is unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D2 | no-change | none | The dispatch lease is unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D3 | no-change | none | The owned park is unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D4 | task | task-15 | one authorized host round opens for each independent case |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D5 | task | task-14 | stale completion choices clear and required leaf gates and FINISH become pending once while the rebase verdict remains byte-identical |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D6 | no-change | none | The commit guard is unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D7 | no-change | none | Branch tip checks are unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D8 | task | task-16 | it directs intact eligible work to stack land and names the blocking member for divergence without automatic repair |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D9 | no-change | none | `stack land --done` is unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D10 | no-change | none | Operator halt clearing is unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D11 | task | task-16 | no unauthorized rewrite or routed comment occurs and published rewind refuses with #3268 |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D12 | no-change | none | Operator rounds still charge no gate budget. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D13 | task | task-11 | no new refresh entry or explanation appears |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D14 | no-change | none | `stack owners` is unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D15 | no-change | none | The ownership skill is unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D16 | no-change | none | Operator-round events are unchanged. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D17 | no-change | none | N=1 and routing-off parity hold through the unchanged predicate order. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D18 | no-change | none | Shipped guidance is not part of this change. |
| adr-2026-10-24-operator-route-round-for-closed-stacked-children#D19 | no-change | none | That spec's delivery shape is a past decision. |

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given successive repairs on different children, when state is read after restart, then both original ranges and unpaid explanations survive. | 1 | "both original ranges and unpaid explanations survive" | diff-local |
| Story 1 negative: Given a malformed blob, reused slug or concurrent write, when a writer claims the repair, then the claim fails without replacing stored state. | 1 | "the claim fails without replacing stored state" | diff-local |
| Story 2 happy: Given a receipt equal to or descending from the target, when pending updates are listed, then the member has no pending push. | 2 | "the member has no pending push" | diff-local |
| Story 2 negative: Given an unrelated receipt other than the original lease or unknown ancestry, when pending work is checked, then publication is blocked for that member. | 2 | "publication is blocked for that member" | diff-local |
| Story 3 happy: Given intact members and a verified repair, when FINISH requests the authorized rewrite, then only the intended branch advances under the exact prior lease. | 3 | "only the intended branch advances under the exact prior lease" | diff-local |
| Story 3 negative: Given missing authorization, wrong target, changed sibling or race at push, when a rewrite is attempted, then the update is refused and external edits remain intact. | 3 | "the update is refused and external edits remain intact" | diff-local |
| Story 3 negative: Given active, deferred or unreadable leaf work after a settings change, when a refresh is requested, then the #3860 refusal precedes any push. | 3 | "the #3860 refusal precedes any push" | diff-local |
| Story 4 happy: Given a single PR including a remediated one, when FINISH runs, then Git arguments and rendered output remain byte-identical and there is no routed comment. | 4 | "Git arguments and rendered output remain byte-identical and there is no routed comment" | diff-local |
| Story 4 negative: Given an unpublished or torn-down stack, when FINISH runs, then no refresh or routed comment occurs. | 4 | "no refresh or routed comment occurs" | diff-local |
| Story 5 happy: Given a gated three-member repair interrupted after the first push, when publication resumes, then only remaining changed members push in parent order with the leaf last and assembly is verified before comments. | 5 | "only remaining changed members push in parent order with the leaf last and assembly is verified before comments" | diff-local |
| Story 5 happy: Given a completed remote push with matching intent but missing receipt, when publication resumes, then the receipt is adopted without repeating the push. | 5 | "the receipt is adopted without repeating the push" | diff-local |
| Story 5 negative: Given a newer confirmed descendant receipt, when publication resumes, then the branch never moves backward and that member is never pushed again. | 5 | "the branch never moves backward and that member is never pushed again" | diff-local |
| Story 5 negative: Given a diverged tip, stale intent, lease refusal or failed membership verification, when FINISH reaches the unsafe step, then it names the member and issues no further push, comment or outcome. | 5 | "it names the member and issues no further push, comment or outcome" | diff-local |
| Story 6 happy: Given a changed host and changed member above, when targets are selected, then the host qualifies once per round and the member above once per resulting tip and PR regardless of host. | 6 | "the host qualifies once per round and the member above once per resulting tip and PR regardless of host" | diff-local |
| Story 6 negative: Given an unchanged tip, pure rebase or abandoned repair, when targets are selected, then the unaffected child has no explanation due. | 6 | "the unaffected child has no explanation due" | diff-local |
| Story 6 negative: Given a paid correction on child one then a repair on child two, when targets are selected, then only the second repair earns a new explanation. | 6 | "only the second repair earns a new explanation" | diff-local |
| Story 6 negative: Given a missing parent object or failed comparison, when targets are selected, then selection stops without marking any target paid. | 6 | "selection stops without marking any target paid" | diff-local |
| Story 7 happy: Given an audit correction, when the host explanation is read, then it gives commit subjects, finding, placement decision, available rationale, matching as-built detail and rebase-only members. | 7 | "it gives commit subjects, finding, placement decision, available rationale, matching as-built detail and rebase-only members" | diff-local |
| Story 7 happy: Given operator and revalidation corrections, when the explanations are read, then they give the change and placement with operator identity and reason or failing gate respectively. | 7 | "they give the change and placement with operator identity and reason or failing gate respectively" | diff-local |
| Story 7 happy: Given a changed member above, when its explanation is read, then it identifies the changed diff and links its host PR. | 7 | "it identifies the changed diff and links its host PR" | diff-local |
| Story 7 negative: Given embedded markers or absent optional rationale, when the explanation is rendered, then exactly one canonical marker remains with no fabricated rationale. | 7 | "exactly one canonical marker remains with no fabricated rationale" | diff-local |
| Story 8 happy: Given two changed hosts and a changed child above, when the verified refresh finishes twice, then each affected PR receives one explanation per earned marker and completion follows delivery. | 8 | "each affected PR receives one explanation per earned marker and completion follows delivery" | diff-local |
| Story 8 negative: Given interruption between create and receipt, when a genuine marker is on the last page during resume, then the comment is adopted without duplicate creation or another push. | 8 | "the comment is adopted without duplicate creation or another push" | diff-local |
| Story 8 negative: Given timeout, incomplete lookup, spoofed marker, competing claim or unreadable route, when delivery cannot be confirmed, then bounded recovery names the PR and leaves the explanation unpaid without another create or completion. | 8 | "bounded recovery names the PR and leaves the explanation unpaid without another create or completion" | diff-local |
| Story 8 negative: Given a paid round followed by a different host repair, when FINISH runs again, then the new host receives only its own explanation without older attribution. | 8 | "the new host receives only its own explanation without older attribution" | diff-local |
| Story 9 happy: Given verified ownership, when an explanation is sent, then guarded lookup and pull-request.comment.create target the intended repository and PR. | 9 | "guarded lookup and pull-request.comment.create target the intended repository and PR" | diff-local |
| Story 9 negative: Given a wrong runner or denied ownership, when a comment is attempted, then the refusal is audited and no transport write or completion occurs. | 9 | "the refusal is audited and no transport write or completion occurs" | diff-local |
| Story 10 happy: Given fresh, previously receipted or adopted pushes and comments, when FINISH resumes twice, then each proved effect has exactly one success event identifying its member, target or marker and round. | 10 | "each proved effect has exactly one success event identifying its member, target or marker and round" | diff-local |
| Story 10 negative: Given an interrupted audit write, when the next FINISH resumes, then it restores the missing event without repeating the remote effect. | 10 | "it restores the missing event without repeating the remote effect" | diff-local |
| Story 10 negative: Given an unpaid or refused effect, when recovery inspects evidence, then there is no success event for that effect. | 10 | "there is no success event for that effect" | diff-local |
| Story 11 happy: Given an eligible lower or physical leaf host, when verified work settles, then the repair and its refresh authority commit together exactly once and teardown clears that authority. | 11 | "the repair and its refresh authority commit together exactly once and teardown clears that authority" | diff-local |
| Story 11 negative: Given a conflicting replay, changed ref or failed transaction, when the exit is attempted, then no partial authority, push or comment appears. | 11 | "no partial authority, push or comment appears" | diff-local |
| Story 11 negative: Given an abandoned operator round, when stack land abandons it, then no new refresh entry or explanation appears. | 11 | "no new refresh entry or explanation appears" | diff-local |
| Story 12 happy: Given interruptions before and after application, when recovery runs twice, then completed work is retained once with one settled refresh entry and no base refresh or publication. | 12 | "completed work is retained once with one settled refresh entry and no base refresh or publication" | diff-local |
| Story 12 negative: Given mixed, changed or unverifiable heads, when recovery runs, then it halts without advancing refs, granting new authority or publishing. | 12 | "it halts without advancing refs, granting new authority or publishing" | diff-local |
| Story 13 happy: Given a completed active feature with open work or unpaid pushes, comments or audit, when the daemon selects eligible work, then the present unparked feature is dispatched and after settlement returns to ordinary PR watching. | 13 | "the present unparked feature is dispatched and after settlement returns to ordinary PR watching" | diff-local |
| Story 13 negative: Given a processed shipped slug with a covered descendant receipt and no debt, when the daemon scans twice, then it logs shipped dedup once for that slug and never dispatches it. | 13 | "it logs shipped dedup once for that slug and never dispatches it" | diff-local |
| Story 13 negative: Given a parked, halted or missing checkout, when reopening is evaluated, then there is no dispatch. | 13 | "there is no dispatch" | diff-local |
| Story 14 happy: Given an admitted correction, when the feature returns to the leaf, then stale completion choices clear and required leaf gates and FINISH become pending once while the rebase verdict remains byte-identical. | 14 | "stale completion choices clear and required leaf gates and FINISH become pending once while the rebase verdict remains byte-identical" | diff-local |
| Story 14 negative: Given a failed leaf gate or stale verdict, when the feature reaches validation, then no publication or comment occurs. | 14 | "no publication or comment occurs" | diff-local |
| Story 14 negative: Given an unpublished return, when gates are scheduled, then ordinary rebase and FINISH behavior is preserved. | 14 | "ordinary rebase and FINISH behavior is preserved" | diff-local |
| Story 15 happy: Given an intact published stack with routing enabled, when audit, kickback, remediation or stack land admits an eligible host repair, then one authorized host round opens for each independent case. | 15 | "one authorized host round opens for each independent case" | diff-local |
| Story 15 negative: Given missing, closed, retargeted, lastSeen or diverged members, when admission is requested, then it names the member and #3268 without opening a round or changing completion state. | 15 | "it names the member and #3268 without opening a round or changing completion state" | diff-local |
| Story 15 negative: Given new opted-in leaf execution or active, deferred or unreadable leaf work, when admission is requested even after settings change, then it refuses before mutation and names #3860. | 15 | "it refuses before mutation and names #3860" | diff-local |
| Story 16 happy: Given an eligible three-child correction, when a lower host exits and the feature resumes through FINISH twice, then changed PRs get exactly one explanation and audit each, unchanged PRs get none and no push repeats. | 16 | "changed PRs get exactly one explanation and audit each, unchanged PRs get none and no push repeats" | diff-local |
| Story 16 negative: Given a raw post-closure commit, when preflight checks it, then it directs intact eligible work to stack land and names the blocking member for divergence without automatic repair. | 16 | "it directs intact eligible work to stack land and names the blocking member for divergence without automatic repair" | diff-local |
| Story 16 negative: Given routing disabled, unrelated repair, base refresh, rewind, CI fix, autoresolve or base re-kick, when the published path is exercised, then no unauthorized rewrite or routed comment occurs and published rewind refuses with #3268. | 16 | "no unauthorized rewrite or routed comment occurs and published rewind refuses with #3268" | diff-local |
| Story 16 negative: Given stale or diverged heads or new leaf debt after admission, when the exit is requested, then it refuses before restack or publication. | 16 | "it refuses before restack or publication" | diff-local |

## Verification

Use targeted Vitest runs per owning task and unchanged N=1 golden cases. Recheck the isolated three-child route through bounded FINISH using real local Git and guarded fake GitHub. Aggregate execution belongs to test_suite. No unverified implementation dependency.
