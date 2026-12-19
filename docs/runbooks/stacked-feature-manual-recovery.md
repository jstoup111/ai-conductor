---
title: Stacked feature manual recovery
parent: Runbooks
nav_order: 9
---

# Stacked feature manual recovery

Recover a stacked feature (sliced children `feat/c<k>/<slug>` under a leaf `feat/daemon-<slug>`,
with routed whole-feature repairs) when the engine halts or stops and the halt text does not say
how to proceed. Each section gives the verbatim symptom, read-only diagnosis, the exact recovery,
and how to verify it. For generic restack reasons, start with
[A stacked restack halted](stalled-or-stuck-feature.md#a-stacked-restack-halted).

Commands below run from the main repository root unless they `cd` into
`.worktrees/<slug>`. Replace `<slug>` with the feature slug and `<k>` with a child id.

> **Agent operators.** `ai-conductor kickback-budget raise|reset`, `ai-conductor halt clear`, and
> `ai-conductor build-review accept|resolve-case` refuse without an interactive terminal. An agent
> acting on an explicit operator decision runs them under a pty:
> `script -qec '<command>' /dev/null`.

## Safety rules

- **Park before touching a feature's branches or worktree**
  (`ai-conductor daemon park <slug>`). Clearing a HALT or writing routing refs while a feature
  is halted needs no park, because the HALT already holds it. Never unpark-then-delete. These are
  the Daemon Operations Safety rules in the repository's `CLAUDE.md`.
- **Never hand-edit durable routing or remediation state.** That means `refs/conductor/<slug>/*`
  blobs (route records, `repairing`, `revalidate`, `cascades`, `restack/*`) and
  `.pipeline/remediation-cases.json` or `.pipeline/children/<k>/remediation-cases.json`. Change
  them only through the CLI or the engine's own transaction functions (section 3).
- **Confirm the feature is not in flight** before any write:
  `ai-conductor daemon status | grep "IN FLIGHT \[<slug>"` must print nothing.
- **Scope every destructive command** to one named path or ref. No globs, no loops.

## 1. Inspect stack and routing state

All of this is read-only.

```bash
cd .worktrees/<slug>
git for-each-ref --format='%(refname) %(objectname:short) %(objecttype)' refs/conductor/<slug>/
```

| Ref | Meaning |
| --- | --- |
| `closed/c<k>` (commit) | Closure tip of child k: its approved end state. |
| `routes/r<N>` (blob) | Route record of routed-repair round N. |
| `repairing` (blob) | Repair marker `{"host":<k>,"roundId":"r<N>"}`: the one host currently repairing. |
| `revalidate` (blob) | Revalidation queue. |
| `cascades` (blob) | Restack cascade counts and limits per originating child. |
| `positions` (blob) | Child order in the stack. |
| `leaf-moved` (commit) | Last leaf tip a restack moved. |
| `restack/journal`, `restack/staging/c<k>` | An in-progress or interrupted restack. |
| `pushed/<branch>`, `push-intent/<branch>` | Last pushed tip per branch. |
| `red/c<k>` | Recorded failing-acceptance baseline for child k. |

Summarize every round and the repair marker:

```bash
ai-conductor stack rounds --slug <slug>
git cat-file -p refs/conductor/<slug>/cascades; echo
```

`stack rounds` prints one line per round (`<id> <kind> <phase> hosts <host>:<state>, ...`) and flags a
wedged round with a `wedge:` line ([reference](../reference/cli.md#routed-rounds)).

A healthy feature has at most one round with `phase` `open`. Each host moves through
`pending → admitted → repairing → built → restacked`, ending in `restacked`, `done` or
`rerouted`. A `closed` round never has a pending, active, or built host.

To see which child the engine thinks is active, run the cursor probe from the
[throwaway-clone procedure](#4-silent-stops-loop-ended-without-done-or-halt-marker) against the
real worktree path. It only reads:

```ts
import { resolveActiveChild } from '<repo>/src/conductor/src/engine/child-cursor.ts';
void (async () => console.log(JSON.stringify(await resolveActiveChild('<repo>/.worktrees/<slug>', '<slug>'), null, 1)))();
```

A routed repair in progress reads `{"kind":"repair-pending", ..., "routedRepair":{"child":<host>,"roundId":"r<N>"}}`.

Budgets per child:

```bash
ai-conductor kickback-budget inspect --feature <slug> --child <k>
```

`inspect` accepts `--feature`, optional `--child` and `--format`. It refuses `--gate`.

## 2. Restack cascade cap

**Symptom** (`.pipeline/HALT`, class `needs-human`):

```text
restack refused (cascade-cap) child 1
originating child 1 reached 3/3 cascades — tier M allowance 3 (default)
Runbook: Routed repair halted on the cascade cap
Child: 2
Kickback budget (restack): 3/3 consumed; 0 remaining
...
Kickback halt generation: <generation>
```

**Diagnosis.** Two child ids appear. `restack refused (cascade-cap) child <origin>` names the
**originating** child whose cascades ran out. `Child: <active>` names the **active** child, which
is where the ledger evidence is recorded. The detail line names the resolved
[allowance](../reference/configuration.md#restack) and ends `; raised to <n>` when the child's limit
was already raised. Inspect the active child to see the exhausted budget:

```bash
ai-conductor kickback-budget inspect --feature <slug> --child <active>   # shows restack 3/3 and the cascade summary
ai-conductor kickback-budget inspect --feature <slug> --child <origin>   # its own restack gate may show 0/3
```

**Recovery.**

1. Make sure `.pipeline/HALT` is still the cascade-cap text above. The resume authorization
   matches the `Kickback halt generation` line. On engines before
   [#3444](https://github.com/jstoup111/ai-conductor/pull/3444), a generic
   `child BUILD region refused: routed exit host N: halted` replaced it. If so, restore the
   original text from the first halt-record commit of that episode:

   ```bash
   cd .worktrees/<slug>
   git log --format='%h %ci %s' -5 -- .docs/halted/<slug>.md
   git show <first-commit>:.docs/halted/<slug>.md | awk '/^```text$/{f=1;next} /^```$/{f=0} f' > .pipeline/HALT
   ```

2. Raise the cap, naming the **originating** child:

   ```bash
   ai-conductor kickback-budget raise --feature <slug> --gate restack --child <origin> --by 2 \
     --rationale "<why more cascades are justified>"
   ```

   The output ends `Resume authorization: pending (live halt not read)`.

3. The daemon consumes the authorization and resumes. If the resume then ends with
   `loop ended without DONE or HALT marker` and `Resume authorization: consumed`, the HALT file
   survived the resume and stack preflight refused on it without saying so. Engines with the
   [#3446](https://github.com/jstoup111/ai-conductor/issues/3446) fix instead report the feature
   `halted` with `live HALT without resume authorization: <first HALT line>`. Either way, clear it:

   ```bash
   rm -f .worktrees/<slug>/.pipeline/HALT .worktrees/<slug>/.pipeline/HALT.class
   ```

**Verification.** `git cat-file -p refs/conductor/<slug>/cascades` shows the raised limit. The next
dispatch records `restack_planned` in `.pipeline/events.jsonl`.

## 3. Two routed rounds open at once

> **Leaf-execution trial:** A route admitted with `stacked_prs.execute_audit_on_leaf: true` remains
> leaf-executing even if configuration later disables the flag. It is intentionally non-publishable
> until #3860 supplies placement; do not try to recover it by changing configuration. Inspect the
> durable round and follow its named halt or wait for the placement release.

Engine defect [#3445](https://github.com/jstoup111/ai-conductor/issues/3445). Engines with the
fix refuse a second audit round while one is open, and drain a feature that already holds two:
the marker's round finishes first, then the older round's pending hosts run
([routed repair](../reference/configuration.md#stacked_prs)). A round that cannot advance
halts with `routing rounds stalled: r<n> (<host>: <state>, …); <cause>`. The first two identical
stalls are `mechanical` and retry on their own. A third halts `needs-human`. Then summarize the
rounds ([section 1](#1-inspect-stack-and-routing-state)), fix the named round as below, and clear
the halt. The rest of this section is for older engines.

**Symptom (older engines).** Every resume ends within seconds with no reason anywhere:

```text
■ done <slug>: error — loop ended without DONE or HALT marker
```

The daemon then writes `feature errored — will re-dispatch on the next scan` as the HALT.

**Diagnosis.** Summarize the rounds ([section 1](#1-inspect-stack-and-routing-state)). The fault
looks like this:

```text
r3 audit open hosts 1:restacked, 2:pending current host 1 ...
r4 audit open hosts 1:built, 2:pending current host 1 ...
repair marker: host 1 round r4
wedge: r3 host 2 pending unadmitted behind marker r4; ...
```

Rounds are reconciled in ref order. The older open round tries to admit its next host and create
a repair marker, but the newer round already owns `repairing`, so the compare-and-swap fails.
Confirm with the [throwaway-clone preflight](#4-silent-stops-loop-ended-without-done-or-halt-marker):

```text
RESULT {"kind":"unavailable","detail":"round advance cas-failed"}
```

**Recovery.** Decide which round supersedes the other. Normally that is the newer one, which
came from a fresh audit. Compare items first:

```bash
for r in r3 r4; do echo "== $r"; git -C .worktrees/<slug> cat-file -p refs/conductor/<slug>/routes/$r |
  python3 -c "import json,sys;[print(' ',i['host'],i['findingId']) for i in json.load(sys.stdin)['items']]"; done
```

Closing the stale round drops its unstarted items. Record that in your halt-clear rationale.
Close it through the engine's compare-and-swap transaction. Never `git update-ref` a route blob by
hand: the serializer enforces round invariants that a hand-written blob skips.

```bash
ai-conductor stack rounds --slug <slug> --close r3 --reason "<why r3 is superseded>"
```

The output names the dropped hosts and finding ids, and `.pipeline/events.jsonl` records
`routing_round_superseded`. A refusal names the blocking state, such as an active host or the
marker holding this round. If the other round already closed, the command performs a leaf return
instead of a supersede. Resolve that state and rerun; see the
[refusal list](../reference/cli.md#routed-rounds). A contested or failed write is also refused;
rerun after the competing write settles.

Then clear the halt with an [audited clear](stalled-or-stuck-feature.md#audited-clear) that names
the closed round and its dropped items.

**Verification.** Section 1 shows exactly one open round. The next dispatch reaches the open
round's routed exit, with a `restack_planned` event or a specific restack HALT.

## 4. Silent stops: "loop ended without DONE or HALT marker"

Engine defect [#3446](https://github.com/jstoup111/ai-conductor/issues/3446): stack preflight
refusals stop the run without writing a reason. Engines with the fix never produce this symptom
from preflight. Every stopping preflight leaves `.pipeline/HALT` stating its reason, or keeps a
HALT that was already live, and emits `loop_halt` with that reason; the daemon reports the feature
`halted`. If the HALT itself cannot be written, the run errors naming both the preflight reason and
the write failure. Use this section only on older engines, or to replay preflight for the
sections that link here.

**Symptom.**

```text
■ done <slug>: error — loop ended without DONE or HALT marker
```

`.pipeline/events.jsonl` shows nothing between `project_setup` and the daemon's halt record.

**Diagnosis.** Common preflight causes are a live HALT with no matching or unconsumed resume
authorization ([section 2](#2-restack-cascade-cap), step 3), two open rounds
([section 3](#3-two-routed-rounds-open-at-once)), and a routed exit that refused. To get the exact
reason, replay preflight in a **throwaway clone**. The clone shares objects with the real
repository but has its own refs, so nothing it does can move the real feature:

```bash
S=<slug>; R=/tmp/<scratch>/replay; WT=<repo>/.worktrees/$S
rm -rf "$R"; git init -q "$R"
echo <repo>/.git/objects > "$R/.git/objects/info/alternates"
cd "$R"
git fetch -q <repo> '+refs/heads/*:refs/heads/*' "+refs/conductor/$S/*:refs/conductor/$S/*" '+refs/remotes/origin/*:refs/remotes/origin/*'
git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
git config user.name "$(git -C "$WT" config user.name)"
git config user.email "$(git -C "$WT" config user.email)"
git checkout -q "$(git -C "$WT" symbolic-ref --short HEAD)"
rsync -a --exclude transcripts --exclude 'HALT*' "$WT/.pipeline/" .pipeline/
```

The identity lines matter. Without them the replay fails on
`cannot determine restack committer identity`, which is an artifact of the clone, not of the
feature.

Run preflight with an ESM `.mts` script. Top-level `await` is not supported, so wrap the call in an
async IIFE:

```ts
import { runStackPreflight } from '<repo>/src/conductor/src/engine/restack/stack-preflight.ts';
import { ConductorEventEmitter } from '<repo>/src/conductor/src/ui/events.ts';
const events = new ConductorEventEmitter();
const emit = events.emit.bind(events);
(events as any).emit = async (e: any) => { console.log('EVT', JSON.stringify(e).slice(0, 300)); return emit(e); };
void (async () => console.log('RESULT', JSON.stringify(await runStackPreflight({ worktree: '<R>', slug: '<slug>', events } as any))))();
```

```bash
<repo>/src/conductor/node_modules/.bin/tsx preflight.mts
```

To replay only a routed exit, import `requestRoutedExit` from
`src/conductor/src/engine/routing/routed-exit.ts` and call it with
`{ worktree: '<R>', slug, roundId: 'r<N>', host: <k>, skipBuiltCompareAndSwap: true, events }`.
It returns `{"kind":"halted","detail":"..."}` with the real reason. Delete the clone afterward.

**Recovery.** Follow the section that matches the reason.

### Halt: `routed host closure moved`

**Symptom.** The HALT's first line reads `routed host closure moved: refs/conductor/<slug>/closed/c<k> is <current>, but open round r<N> pinned host <k> at <pinned>`.

**Cause.** Something outside the engine moved a closure ref while its routed round was repairing that child. If the dispatch continued, the routed exit could read the moved closure as "no commits" and never carry the repair to the children above.

**Recovery.** Run the two commands the HALT prints. The first restores the ref, and fails if it has moved again. Any repair commits stay on the child's branch, and the round carries them when it exits.

```bash
git update-ref refs/conductor/<slug>/closed/c<k> <pinned> <current>
ai-conductor halt clear --feature <slug> --rationale "restored closed/c<k> to the round r<N> pin"
```

**Verification.** The next dispatch re-enters host `<k>` with no HALT.

## 5. Seal or generic HALTs on older engines

Both are fixed by [#3444](https://github.com/jstoup111/ai-conductor/pull/3444). Check the running
engine with `ai-conductor daemon status | grep "EXECUTOR ENGINE CURRENT"`.

- **Seal refusal on the engine's own plan append.**

  ```text
  protected-artifact seal error
  Protected artifact provenance undeterminable: .docs/plans/<slug>.md
  Missing base ref: no base branch was supplied.
  ```

  The plan drift was the engine's committed `chore(plan): append routed remediation for r<N>`, not
  tampering. Once a fixed engine is current, clear the HALT
  (`rm -f .worktrees/<slug>/.pipeline/HALT .worktrees/<slug>/.pipeline/HALT.class`).
- **Generic routed-exit text.**

  ```text
  child BUILD region refused: routed exit host <k>: halted
  ```

  The real reason was overwritten. Read it from the first commit of the halt episode
  (`git -C .worktrees/<slug> log refs/conductor/<slug>/halt-record` on current engines, or
  `git -C .worktrees/<slug> log -- .docs/halted/<slug>.md` for branch-committed records, then
  `git show <commit>:.docs/halted/<slug>.md`) and follow the matching section.

## 6. Restack conflicts

**"restack resolver unavailable"**, fixed by [#3447](https://github.com/jstoup111/ai-conductor/pull/3447):

```text
restack conflict child <k>
commit <sha>; paths: <paths>
restack resolver unavailable
```

Before #3447, routed exits never handed conflicts to the provider resolver. Once a fixed engine is
current, clear the HALT and the next resume tries the resolver.

**The resolver escalated.** The HALT then carries the resolver's own explanation and a
`Missing decision:` line. Settle the conflict on the named child's branch as described in
[A stacked restack halted](stalled-or-stuck-feature.md#a-stacked-restack-halted), then clear.

**Halt-record-only commits.** Current engines store a stacked feature's halt record at
`refs/conductor/<slug>/halt-record` and commit nothing to a child branch. Older engines committed
`.docs/halted/<slug>.md` on the checked-out child branch at every halt, so existing stacks can still
carry those commits. A restack treats them as bookkeeping, on both the plumbing replay and the
`git rebase` resolver fallback, and a leaf move skips them as strays:

- A non-merge commit whose only changed path is the feature's halt record is not replayed and
  never reaches the resolver. Its rewrite entry points at the nearest earlier rewritten commit (or
  the new parent), or at the final tip when no later commit was rewritten, so an unentered leaf
  still moves.
- The rebuilt tip keeps the newer record. The child's record wins only when the child owns the
  path and its `Resolved at:` (or `Halted at:`) time is strictly later than the new parent's;
  ties and unparseable times keep the parent's record.
- When the replayed tip's record differs from the winner, the engine appends one commit whose
  message is exactly `halt record: <slug>`, stamped with the journal's committer identity so a
  recovered replay reproduces the same SHA.

A `halt record: <slug>` commit in a rebuilt child's history is expected; do not remove it.

**Older engines.** Before #3451, a restack replayed those commits onto a branch carrying a newer
record and escalated:

```text
replay commit <sha>; .docs/halted/<slug>.md whole record (...); ... Keeping upstream empties these
halt-record-only commits, which FR-9 featureCommitsPreserved/supersededByBase rejects as 'added
content absent'. ... Missing decision: whether halt-record-only replay commits should be replayed
verbatim (overwriting the newer upstream record) or treated as superseded
```

Fixed by [#3451](https://github.com/jstoup111/ai-conductor/issues/3451). Once a fixed engine is
current, clear the HALT and the next restack handles the record. Only if you must recover on an
older engine, make the upstream child's copy match what the downstream child's commits were made
against. Then the replay applies cleanly and no commit empties.

Terms: child **K** carries the newer halt records, child **K+1** is the downstream child being
replayed, and `<oldParent>` is the K+1 base the restack replays from. That is the K closure tip
recorded before the repair, shown in the journal
(`git cat-file -p refs/conductor/<slug>/restack/journal`) or as the `oldParent` of the K+1 range.

1. Confirm the replayed history starts from `<oldParent>`'s copy of the record. The first commit
   that touches the file must have a parent copy equal to `<oldParent>`'s:

   ```bash
   git log --reverse --format=%H <oldParent>..<K+1 tip> -- .docs/halted/<slug>.md
   git diff <oldParent> <first-commit>^ -- .docs/halted/<slug>.md   # must print nothing
   ```

2. On child K's branch, in the feature worktree, set the record exactly as it stood at
   `<oldParent>` and commit it:

   ```bash
   git show <oldParent>:.docs/halted/<slug>.md > .docs/halted/<slug>.md
   git add .docs/halted/<slug>.md
   git commit -m "chore(stack): align child K halt record with child K+1's base for restack"
   ```

3. Trial-rebase in a throwaway clone that shares objects via alternates
   ([section 4](#4-silent-stops-loop-ended-without-done-or-halt-marker) shows the setup) to confirm
   that only real code conflicts remain:

   ```bash
   git checkout -q --detach <K+1 tip>
   git rebase --onto <aligned child K tip> <oldParent>
   git status --short        # expect no .docs/halted/ conflict
   git rebase --abort
   ```

4. Clear the halt with an [audited clear](stalled-or-stuck-feature.md#audited-clear) that names the
   alignment commit. The next restack replays K+1 over the aligned tip. Any remaining code
   conflicts go to the resolver.

Do not delete halt-record commits from K+1's history, and do not rewrite history by hand to get
past the preservation guard. If code conflicts remain that the resolver cannot settle, follow
[A stacked restack halted](stalled-or-stuck-feature.md#a-stacked-restack-halted).

## 7. build_review halts on a stacked child

In a stacked feature, a child's review state lives under `.pipeline/children/<k>/`:

| File | Contents |
| --- | --- |
| `.pipeline/children/<k>/build-review.json` | The child's aggregate: `lapId` and each rubric's `findings`. |
| `.pipeline/children/<k>/remediation-cases.json` | The child's remediation cases. |

Pass `--child <k>` to inspect or accept against the child's state:

```bash
ai-conductor build-review findings --feature <slug> --child <k>
ai-conductor build-review accept --feature <slug> --child <k> --lap <lap> --finding <id> --rationale "<why>"
```

`--lap` is the child's `lapId`, which `findings --child <k>` prints. Without `--child`, both commands
read `.pipeline/build-review.json`; on a stacked feature with no root aggregate they report it missing
and list the children that have one.

For a `semantic remediation case repeat` or `regression` halt on a child, follow
[semantic case repeat or regression](stalled-or-stuck-feature.md#build_review-halted-on-a-semantic-case-repeat-or-regression).
The child regression halt still says `build-review accept has no --child yet`; that text is stale, and
`accept --child <k>` works.

For the other build_review halts, see
[open action case](stalled-or-stuck-feature.md#build_review-halted-on-an-open-action-or-deferral-case) and
[recurrence limit](stalled-or-stuck-feature.md#build_review-halted-on-a-recurrence-limit).

## 8. Shipped-record hash mismatch on a stacked PR

**Symptom.** The `shipped-record` check fails on the feature PR:

```text
shipped-record: shipped-record-hash-mismatch
```

It typically follows an amendment to the feature's plan or stories after its shipped record was
stamped, such as an operator commit pushed onto the PR.

**Diagnosis.** The daemon's CI-fix session may already have committed the refreshed `spec_hash` in
the `resolve-<slug>` worktree and then stopped pushing once its attempts were exhausted:

```bash
grep "ci_failed\[<slug>\]" .daemon/daemon.log | tail -2          # phase=exhausted
git -C .worktrees/resolve-<slug> log --oneline -3
git -C .worktrees/resolve-<slug> show --stat HEAD                 # .docs/shipped/<slug>.md | 2 +-
git -C .worktrees/resolve-<slug> show HEAD | grep '^[-+]spec_hash'
```

**Recovery.** If that commit is exactly the one-line `spec_hash` change on top of the PR head,
fast-forward the feature worktree to it and push:

```bash
ai-conductor daemon status | grep "IN FLIGHT \[<slug>"           # must print nothing
cd .worktrees/<slug>
git merge --ff-only <fix-commit>
git push origin HEAD:feat/daemon-<slug>
```

If no such commit exists, regenerate the record as described in
[Shipped record reconciliation](shipped-record-reconciliation.md).

**Verification.** `gh pr checks <pr>` shows `shipped-record` passing on the new head.

## 9. Queued revalidation refused at BUILD entry

Engines before this fix halted `needs-human` with `revalidating child <k> has no matching repair
marker` whenever a base refresh queued a closed child that reached BUILD before preflight admitted
it. Fixed engines admit that child at BUILD entry in the same run
([revalidation](../reference/configuration.md#stacked_prs)). On an older engine, clear the HALT
once a fixed engine is current; the next dispatch admits the child.

**Symptom.**

```text
child BUILD region refused: queued child <k>, queue generation <g>; non-closed rounds: <rounds>; marker owner: <owner>; <detail>
```

**Diagnosis.** Read `<detail>` and `.pipeline/HALT.class`:

| Detail | Class | Meaning |
| --- | --- | --- |
| `routing is ineligible` | `needs-human` | The feature no longer satisfies routing eligibility. |
| `routing rounds stalled: …` or a busy fence / marker owner | `mechanical`, then `needs-human` | Another round or admission holds the queue. The first two identical stalls retry on their own; the third needs a human. |
| `region-entry queue admission returned <kind>; resume preflight must recover it` | `mechanical` | Reconciliation has other work first. The next dispatch's preflight handles it. |
| `cannot drain routing outbox: …`, `cannot consume routed revalidation queue`, `unreadable ref: …`, or `revalidate route record is unreadable: …` | `needs-human` | Routing state cannot be read or written. |
| `repair marker does not match the revalidating child` or `revalidate route record is not open` | `needs-human` | The marker and the queue disagree. |

`non-closed rounds` lists each open round with its unsettled hosts; `marker owner` names the
`repairing` holder or `none`. Confirm with [section 1](#1-inspect-stack-and-routing-state).

**Recovery.** For `mechanical` halts, wait for the re-kick. For a stall that reached
`needs-human`, close the superseded round as in [section 3](#3-two-routed-rounds-open-at-once). For
an unreadable ref or a marker mismatch, inspect the named ref with `git cat-file -p` and repair it
through the engine's own commands, never a hand-written `git update-ref` on a route blob. Then
clear the halt with an [audited clear](stalled-or-stuck-feature.md#audited-clear).

**Verification.** The next dispatch enters child `<k>` as the routed host, and
`.pipeline/events.jsonl` later records `child_revalidated` for it.
