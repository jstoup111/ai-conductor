# Implementation Plan: Routed audit leaf execution (#3653)

**Date:** 2026-12-17
**Stories:** .docs/stories/execute-routed-late-gate-repairs-on-the-stack-leaf.md
**Conflict check:** Clean, 2026-12-17

## Summary

Seven tasks in one PR. Opt in only on isolated stacks until #3860. No placement, child revalidation for publication, spend reporting or default enablement in this change.

## Technical Approach

Separate durable host identity from physical branch. Use a validated execution discriminator on RouteRecord and the active repair marker. Missing on both means legacy host. A leaf entry pins branch, head, tree, host and unique owner. Retain completed intervals keyed by host on each round after entry replacement. Use the existing route ref transaction, marker and receipt. Preserve unrelated fields through parse and rewrite. A closed round can still owe placement. Never infer ownership from the branch, a proposed task number or a commit message.

## Prerequisites

Start on current main. The parked implementation is only reference material. No dependence on its commits or another issue. Use existing config loader, Git runner and guarded transport. Use scoped RED and GREEN for each task. Never reach real providers, GitHub or remote Git. Use fresh temporary local repositories and injected remote adapters. Follow conductor-routed-leaf-return.realgit.test.ts for fixture conventions.

For dispatch probes pre-resolve unrelated steps, seed the real host region and required current evidence, start at region entry, observe build with an injected runner and stop by expected sentinel with awaited cleanup. Repeat for each admitted host. Use resume only for restart cases. For exit probes supply gate evidence through build_review and stop on whole-feature handoff. Assert calls and durable refs. Do not use elapsed time as a stop condition.

## Tasks

### Task 1: Keep non-leaf host dispatch on the leaf

**Story:** Story 2
**Type:** happy-path

**Steps:**
1. In src/conductor/test/engine/routing/leaf-dispatch.realgit.test.ts, exercise the production boundary and assert the observations below.
2. Run the scoped test and observe the missing behavior fail.
3. Seed a decoded opt-in audit with three ordered hosts. Carry execution through validated marker and cursor resolution. Use leafBranchFor for checkout only. Pin host entry before plan changes and use the pinned range for obligation and review reads. Preserve logical host in every region activation. Stop before reset or fallback if prerequisites fail.
4. Re-run the affected selectors through scoped-run and verify GREEN.
5. Commit the behavior and its proof together as “Keep non-leaf host dispatch on the leaf”.

**Done when:**
- [test] Conductor.run dispatch probes for hosts 1, 3 and the leaf in sequence read symbolic HEAD at the leaf inside each build, observe separate gate evidence per host and unchanged lower refs.
- [test] Conductor resume of host 1 dispatches its build on the leaf, appends rem blocks there once, credits obligation evidence only within the pinned leaf range and submits the original leaf snapshot as review base.
- [test] Conductor host entry and resume refuse a dirty wrong checkout, divergent pin or missing prerequisite with host and reason before build, reset or reroute.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/child-cursor.ts
- src/conductor/src/engine/routing/execution-child.ts
- src/conductor/src/engine/routing/host-region-entry.ts
- src/conductor/src/engine/routing/route-types.ts
- src/conductor/src/engine/routing/route-record-store.ts
- src/conductor/test/engine/routing/leaf-dispatch.realgit.test.ts

**Dependencies:** none

### Task 2: Select and freeze the mode during audit admission

**Story:** Story 1
**Type:** happy-path

**Steps:**
1. In src/conductor/test/engine/routing/leaf-admission.test.ts, exercise the production boundary and assert the observations below.
2. Run the scoped test and observe the missing behavior fail.
3. Extend the stacked_prs allowed keys, type, validator and loader. Set execution on the prepared route at creation before admitRound, preserving it in all record and marker updates. Check marker agreement before running. Document opt-in, default, pending-placement stop and #3860 in the README and both guides.
4. Re-run the affected selectors through scoped-run and verify GREEN.
5. Commit the behavior and its proof together as “Select and freeze the mode during audit admission”.

**Done when:**
- [test] Conductor audit admission with routing and execute_audit_on_leaf enabled writes leaf mode to the stacked route, retains identical owner, host and receipt after a config flip and reload, and stops execution with a route and marker mismatch diagnostic before any branch mutation on inconsistent records.
- [test] Config loading refuses nonboolean execute_audit_on_leaf with a field diagnostic. Dispatch and exit fixtures with no pending work preserve prior checkout and restack decisions for missing or false settings, legacy records, operator and revalidate rounds and unstacked features.
- README.md, docs/reference/configuration.md and docs/runbooks/stacked-feature-manual-recovery.md document the default-off flag, isolated trial limits and inability to publish by disabling it.

**Files likely touched:**
- src/conductor/src/engine/config.ts
- src/conductor/src/types/config.ts
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/routing/round-admission.ts
- src/conductor/src/engine/routing/round-router.ts
- src/conductor/src/engine/routing/route-types.ts
- src/conductor/src/engine/routing/route-record-store.ts
- src/conductor/test/engine/routing/leaf-admission.test.ts
- README.md
- docs/reference/configuration.md
- docs/runbooks/stacked-feature-manual-recovery.md

**Dependencies:** Task 1

### Task 3: Authorize commits and bind the owner at entry

**Story:** Story 3
**Type:** happy-path

**Steps:**
1. In src/conductor/test/engine/routing/leaf-guard.realgit.test.ts, exercise the production boundary and assert the observations below.
2. Run the scoped test and observe the missing behavior fail.
3. Resolve the unique item owner separately from the host. Persist it on entry. Reuse stack commit hook authorization for the canonical execution branch. At exit walk the first-parent interval, check all parents and prior ranges, and refuse invalid history before transitions.
4. Re-run the affected selectors through scoped-run and verify GREEN.
5. Commit the behavior and its proof together as “Authorize commits and bind the owner at entry”.

**Done when:**
- [test] Host entry rejects zero or multiple owners before any commit and prints affected item identities and candidate children including an explicit empty set.
- [test] The installed stack commit guard accepts a tracked repair on the validated leaf and rejects a wrong-child commit before its ref moves. requestRoutedExit refuses a merge, gap or overlapping assignment with no placement written.

**Files likely touched:**
- src/conductor/src/engine/routing/host-region-entry.ts
- src/conductor/src/engine/routing/route-types.ts
- src/conductor/src/engine/stack-commit-guard-cli.ts
- src/conductor/src/engine/routing/routed-exit.ts
- src/conductor/test/engine/routing/leaf-guard.realgit.test.ts

**Dependencies:** Task 2

### Task 4: Commit deferred ranges at routed exit

**Story:** Story 4
**Type:** happy-path

**Steps:**
1. In src/conductor/test/engine/routing/leaf-exit.realgit.test.ts, exercise the production boundary and assert the observations below.
2. Run the scoped test and observe the missing behavior fail.
3. Handle leaf mode before the closure-based shortcut. Use existing routing transaction and legal host transition to persist the range plus done before marker removal. Retain exact-tip no-work proof. Resume completed state before attempting another exit. Keep returnToLeaf and existing whole-feature gate limits.
4. Re-run the affected selectors through scoped-run and verify GREEN.
5. Commit the behavior and its proof together as “Commit deferred ranges at routed exit”.

**Done when:**
- [test] Through Conductor over two opted-in multi-host audits, each passing nonempty host stores one deferred interval, each closed round reopens whole-feature gates once and restack and invalidation calls both stay at zero.
- [test] requestRoutedExit on a proven empty interval records no placement debt. Failed gates or a refused route write leave the current host and recoverable marker in place.
- [test] Reconciliation of a durable done host with interrupted marker cleanup advances exactly once on repeated resume, without duplicate intervals or receipt charges.

**Files likely touched:**
- src/conductor/src/engine/routing/routed-exit.ts
- src/conductor/src/engine/routing/route-record-store.ts
- src/conductor/src/engine/routing/route-types.ts
- src/conductor/src/engine/routing/round-admission.ts
- src/conductor/src/engine/conductor.ts
- src/conductor/test/engine/routing/leaf-exit.realgit.test.ts

**Dependencies:** Task 3

### Task 5: Expose precise commit ownership through round inspection

**Story:** Story 3
**Type:** happy-path

**Steps:**
1. In src/conductor/test/engine/routing/leaf-owners.test.ts, exercise the production boundary and assert the observations below.
2. Run the scoped test and observe the missing behavior fail.
3. Decode completed per-host intervals even after entry is replaced. Project commit membership by range in existing round inspection, preserving unrelated output. Include empty and multi-commit fixtures with distinct host and owner.
4. Re-run the affected selectors through scoped-run and verify GREEN.
5. Commit the behavior and its proof together as “Expose precise commit ownership through round inspection”.

**Done when:**
- [test] Stack rounds inspection after host advancement maps every plan and repair commit in the recorded leaf interval exactly once to round, host and routed owner with no task trailers.
- [test] Stack rounds excludes the entry commit and includes the exit commit, retaining distinct owners for adjacent intervals.

**Files likely touched:**
- src/conductor/src/engine/stack-rounds-cli.ts
- src/conductor/src/engine/routing/route-record-reader.ts
- src/conductor/src/engine/routing/route-types.ts
- src/conductor/test/engine/routing/leaf-owners.test.ts

**Dependencies:** Task 4

### Task 6: Protect deferred history across reload and new work

**Story:** Story 5
**Type:** happy-path

**Steps:**
1. In src/conductor/test/engine/routing/leaf-history.realgit.test.ts, exercise the production boundary and assert the observations below.
2. Run the scoped test and observe the missing behavior fail.
3. Enumerate current feature routes including closed rounds and validate active or deferred intervals independently of settings. Reuse this check before incompatible admission or reset, base refresh and replay. Permit further compatible leaf audits. Preserve output across process reload.
4. Re-run the affected selectors through scoped-run and verify GREEN.
5. Commit the behavior and its proof together as “Protect deferred history across reload and new work”.

**Done when:**
- [test] After restart with opt-in off, stack rounds still shows the closed pending interval, host and owner from durable routes.
- [test] Daemon base refresh, restack history rewrites and incompatible host-branch admission each refuse before mutation naming the pending round, while a compatible leaf audit can still start.

**Files likely touched:**
- src/conductor/src/engine/routing/round-admission.ts
- src/conductor/src/engine/routing/route-record-reader.ts
- src/conductor/src/engine/restack/stack-preflight.ts
- src/conductor/src/engine/restack/restack-executor.ts
- src/conductor/src/engine/daemon-rekick.ts
- src/conductor/src/engine/stack-rounds-cli.ts
- src/conductor/test/engine/routing/leaf-history.realgit.test.ts

**Dependencies:** Task 5

### Task 7: Stop finish and outbound writes before exposing a partial stack

**Story:** Story 6
**Type:** negative-path

**Steps:**
1. In src/conductor/test/engine/routing/leaf-publication.test.ts, exercise the production boundary and assert the observations below.
2. Run the scoped test and observe the missing behavior fail.
3. Use the durable route check before finish rebase, publication transitions and retries, including shipped shortcuts and guarded engine pushes. Scope to affected stack refs. Refuse before network calls with actionable details. Exercise fresh and resumed transitions with injected adapters.
4. Re-run the affected selectors through scoped-run and verify GREEN.
5. Commit the behavior and its proof together as “Stop finish and outbound writes before exposing a partial stack”.

**Done when:**
- [test] Finish and direct engine push entry points, initially and on restart retry, block active or deferred leaf work before rebase, remote writes or shipped success, reporting round, host, owner, available range and #3860.
- [test] Resumed finish identifies an unreadable route ref and makes zero publication effects. A clean legacy stack reaches the existing publication adapter.

**Files likely touched:**
- src/conductor/src/engine/conductor.ts
- src/conductor/src/engine/rebase.ts
- src/conductor/src/engine/finish-publication.ts
- src/conductor/src/engine/finish-publication-production.ts
- src/conductor/src/engine/stack-publication.ts
- src/conductor/src/engine/remote-git-operations.ts
- src/conductor/test/engine/routing/leaf-publication.test.ts

**Dependencies:** Task 6

## Integration Points

Task 1 owns Conductor dispatch and resume. Task 2 owns configuration through admission. Task 3 owns Git authorization and history refusal. Task 4 owns exit and reconciliation. Task 5 owns commit inspection. Task 6 owns persistence across reload and rewrite refusal. Task 7 owns finish and outbound effects.

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-10-10-stacked-restack-journaled-replay#D1 | no-change | none | Only stacked features enter the restack — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D2 | no-change | none | What moves and how ranges are computed — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D3 | no-change | none | Replay is off the worktree, and acceptance is a path-ownership che — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D4 | no-change | none | The restack journal is durable, ref-backed, and moves in the same  — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D5 | no-change | none | runs the hooks git commit runs at that site today, in git's orde — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D6 | no-change | none | writes the commit with write-tree and commit-tree, signing wit — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D7 | task | task-6 | After restart with opt-in off, stack rounds still shows the closed pending interval, host and owner from durable routes. |
| adr-2026-10-10-stacked-restack-journaled-replay#D8 | no-change | none | Verdicts: the active child and the whole feature go through existi — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D9 | task | task-4, task-6 | Through Conductor over two opted-in multi-host audits, each passing nonempty host stores one deferred interval, each closed round reopens whole-feature gates once and restack and invalidation calls both stay at zero. |
| adr-2026-10-10-stacked-restack-journaled-replay#D10 | no-change | none | Cause scopes refunds — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D11 | no-change | none | Force pushes lease against the remote tip the engine expects — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D12 | no-change | none | Events ride the existing spine and carry child — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D13 | no-change | none | Proof obligations — The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-12-routed-whole-feature-repair#D1 | no-change | none | Routing is entered only for a feature with durable child state, an — Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D2 | no-change | none | Owner derivation is mechanical for task-bound work — Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D3 | no-change | none | Residue routing is one engine-owned judgement, outside the gate ve — Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D4 | no-change | none | Owner and host are separate; the host moves upward only on evidenc — Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D5 | task | task-1 | Conductor host entry and resume refuse a dirty wrong checkout, divergent pin or missing prerequisite with host and reason before build, reset or reroute. |
| adr-2026-10-12-routed-whole-feature-repair#D6 | task | task-2, task-4 | Conductor audit admission with routing and execute_audit_on_leaf enabled writes leaf mode to the stacked route, retains identical owner, host and receipt after a config flip and reload, and stops execution with a route and marker mismatch diagnostic before any branch mutation on inconsistent records. |
| adr-2026-10-12-routed-whole-feature-repair#D7 | task | task-2, task-4 | Conductor audit admission with routing and execute_audit_on_leaf enabled writes leaf mode to the stacked route, retains identical owner, host and receipt after a config flip and reload, and stops execution with a route and marker mismatch diagnostic before any branch mutation on inconsistent records. |
| adr-2026-10-12-routed-whole-feature-repair#D8 | task | task-1 | Conductor.run dispatch probes for hosts 1, 3 and the leaf in sequence read symbolic HEAD at the leaf inside each build, observe separate gate evidence per host and unchanged lower refs. |
| adr-2026-10-12-routed-whole-feature-repair#D9 | task | task-1 | Conductor.run dispatch probes for hosts 1, 3 and the leaf in sequence read symbolic HEAD at the leaf inside each build, observe separate gate evidence per host and unchanged lower refs. |
| adr-2026-10-12-routed-whole-feature-repair#D10 | task | task-4 | Reconciliation of a durable done host with interrupted marker cleanup advances exactly once on repeated resume, without duplicate intervals or receipt charges. |
| adr-2026-10-12-routed-whole-feature-repair#D11 | task | task-1 | Conductor resume of host 1 dispatches its build on the leaf, appends rem blocks there once, credits obligation evidence only within the pinned leaf range and submits the original leaf snapshot as review base. |
| adr-2026-10-12-routed-whole-feature-repair#D12 | task | task-1 | Conductor resume of host 1 dispatches its build on the leaf, appends rem blocks there once, credits obligation evidence only within the pinned leaf range and submits the original leaf snapshot as review base. |
| adr-2026-10-12-routed-whole-feature-repair#D13 | task | task-4 | Through Conductor over two opted-in multi-host audits, each passing nonempty host stores one deferred interval, each closed round reopens whole-feature gates once and restack and invalidation calls both stay at zero. |
| adr-2026-10-12-routed-whole-feature-repair#D14 | no-change | none | A durable re-validation queue re-judges every closed child a resta — Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D15 | task | task-4 | Through Conductor over two opted-in multi-host audits, each passing nonempty host stores one deferred interval, each closed round reopens whole-feature gates once and restack and invalidation calls both stay at zero. |
| adr-2026-10-12-routed-whole-feature-repair#D16 | no-change | none | Events ride the existing spine through a transactional outbox — Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D17 | no-change | none | N=1 parity is structural and proven by the golden suite — Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D18 | no-change | none | Routing ships dark behind a default-off flag, and delivery is spli — Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D1 | task | task-7 | Finish and direct engine push entry points, initially and on restart retry, block active or deferred leaf work before rebase, remote writes or shipped success, reporting round, host, owner, available range and #3860. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D2 | no-change | none | The child-to-PR map lives in a ref-backed publication record — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D3 | task | task-7 | Finish and direct engine push entry points, initially and on restart retry, block active or deferred leaf work before rebase, remote writes or shipped success, reporting round, host, owner, available range and #3860. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D4 | task | task-7 | Finish and direct engine push entry points, initially and on restart retry, block active or deferred leaf work before rebase, remote writes or shipped success, reporting round, host, owner, available range and #3860. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D5 | no-change | none | The leaf is retargeted and the stack assembled only in assemble_s — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D6 | no-change | none | Child bodies are rendered by the engine — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D7 | no-change | none | Members flip ready top-down, each by a child-only or leaf-only pat — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D8 | no-change | none | Required checks pass on every member through existing contracts pl — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D9 | no-change | none | Only the leaf merging ships the feature, and the ship gate is unch — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D10 | no-change | none | Non-leaf lifecycle is observed by the sweep and reported on the sp — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D11 | no-change | none | A published stack is frozen against engine rewrites — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D12 | no-change | none | Teardown removes a stacked feature's child branches only after the — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D13 | no-change | none | Every new remote write goes through the guarded GitHub boundary un — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D14 | no-change | none | New events extend the existing union and reach no new channel — Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D1 | no-change | none | Preserve existing orchestration — This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D2 | no-change | none | One acceptance boundary — This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D3 | no-change | none | Explicit deterministic eligibility — This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D4 | no-change | none | Durable automatic results — This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D5 | no-change | none | Conservative recovery and lifecycle — This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D6 | no-change | none | Bounded escalation — This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D7 | no-change | none | Report through the event spine — This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D1 | no-change | none | The invariant — Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D2 | no-change | none | The agent-path wrapper refuses before mutation — Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D3 | no-change | none | reference-transaction is the backstop for every ref move — Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D4 | no-change | none | There is no bypass variable — Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D5 | no-change | none | The gates refuse to pass a foreign tree — Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D6 | no-change | none | Hook-layer refusals stay on stderr — Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D7 | no-change | none | Coverage is proven by real-git tests — Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-12-17-opt-in-leaf-execution-for-routed-audits#D1 | task | task-2 | Conductor audit admission with routing and execute_audit_on_leaf enabled writes leaf mode to the stacked route, retains identical owner, host and receipt after a config flip and reload, and stops execution with a route and marker mismatch diagnostic before any branch mutation on inconsistent records. |
| adr-2026-12-17-opt-in-leaf-execution-for-routed-audits#D2 | task | task-1 | Conductor.run dispatch probes for hosts 1, 3 and the leaf in sequence read symbolic HEAD at the leaf inside each build, observe separate gate evidence per host and unchanged lower refs. |
| adr-2026-12-17-opt-in-leaf-execution-for-routed-audits#D3 | task | task-3, task-5 | Host entry rejects zero or multiple owners before any commit and prints affected item identities and candidate children including an explicit empty set. |
| adr-2026-12-17-opt-in-leaf-execution-for-routed-audits#D4 | task | task-4, task-6 | Through Conductor over two opted-in multi-host audits, each passing nonempty host stores one deferred interval, each closed round reopens whole-feature gates once and restack and invalidation calls both stay at zero. |
| adr-2026-12-17-opt-in-leaf-execution-for-routed-audits#D5 | task | task-7 | Finish and direct engine push entry points, initially and on restart retry, block active or deferred leaf work before rebase, remote writes or shipped success, reporting round, host, owner, available range and #3860. |

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given a new stacked audit with routing enabled and explicit opt-in, when admitted, then the persisted round selects leaf execution and preserves owner, host and receipt across a configuration change. | 2 | "Conductor audit admission with routing and execute_audit_on_leaf enabled writes leaf mode to the stacked route, retains identical owner, host and receipt after a config flip and reload, and stops execution with a route and marker mismatch diagnostic before any branch mutation on inconsistent records." | diff-local |
| Story 1 happy: Given an unset or false option, a legacy record, an operator or revalidation round or an unstacked feature, when execution is selected without outstanding placements, then existing branch and restack behavior remains unchanged. | 2 | "Config loading refuses nonboolean execute_audit_on_leaf with a field diagnostic. Dispatch and exit fixtures with no pending work preserve prior checkout and restack decisions for missing or false settings, legacy records, operator and revalidate rounds and unstacked features." | diff-local |
| Story 1 negative: Given a nonboolean setting or inconsistent route and repair marker, when loading or resuming, then execution stops with a diagnostic before branch mutation. | 2 | "Conductor audit admission with routing and execute_audit_on_leaf enabled writes leaf mode to the stacked route, retains identical owner, host and receipt after a config flip and reload, and stops execution with a route and marker mismatch diagnostic before any branch mutation on inconsistent records." | diff-local |
| Story 2 happy: Given opted-in hosts 1, 3 and the leaf, when Conductor dispatches each build, then symbolic HEAD is the leaf in that order, each host owns its own gate evidence and lower child tips stay fixed. | 1 | "Conductor.run dispatch probes for hosts 1, 3 and the leaf in sequence read symbolic HEAD at the leaf inside each build, observe separate gate evidence per host and unchanged lower refs." | diff-local |
| Story 2 happy: Given an interrupted non-leaf host with a valid baseline, when dispatch resumes, then the same host builds on the leaf and its plan additions, obligation evidence and review base use the pinned leaf range. | 1 | "Conductor resume of host 1 dispatches its build on the leaf, appends rem blocks there once, credits obligation evidence only within the pinned leaf range and submits the original leaf snapshot as review base." | diff-local |
| Story 2 negative: Given a dirty wrong checkout, a divergent baseline or missing prerequisites, when entering or resuming the host, then the engine identifies the host and reason and stops before build, reset or reroute. | 1 | "Conductor host entry and resume refuse a dirty wrong checkout, divergent pin or missing prerequisite with host and reason before build, reset or reroute." | diff-local |
| Story 3 happy: Given a host with one routed owner, when plan and repair commits land, then each commit can be traced exactly once to its round, host and owner even without task trailers. | 5 | "Stack rounds inspection after host advancement maps every plan and repair commit in the recorded leaf interval exactly once to round, host and routed owner with no task trailers." | diff-local |
| Story 3 negative: Given missing or mixed ownership, when entering a host, then entry refuses before any commit and identifies the affected items and candidate children. | 3 | "Host entry rejects zero or multiple owners before any commit and prints affected item identities and candidate children including an explicit empty set." | diff-local |
| Story 3 negative: Given an active leaf repair, when a tracked commit targets the wrong child or history contains a merge, gap or overlapping assignment, then the guard refuses the wrong-branch commit and exit rejects invalid history without recording placement. | 3 | "The installed stack commit guard accepts a tracked repair on the validated leaf and rejects a wrong-child commit before its ref moves. requestRoutedExit refuses a merge, gap or overlapping assignment with no placement written." | diff-local |
| Story 4 happy: Given two opted-in multi-host audits, when all host gates pass, then each nonempty interval is deferred once, each round reopens whole-feature gates once and neither round requests restack or child invalidation. | 4 | "Through Conductor over two opted-in multi-host audits, each passing nonempty host stores one deferred interval, each closed round reopens whole-feature gates once and restack and invalidation calls both stay at zero." | diff-local |
| Story 4 happy: Given a proven no-work host, when it exits, then no placement debt is created. | 4 | "requestRoutedExit on a proven empty interval records no placement debt. Failed gates or a refused route write leave the current host and recoverable marker in place." | diff-local |
| Story 4 negative: Given failed gates or a failed route write, when exit runs, then the host cannot advance and the marker remains recoverable. | 4 | "requestRoutedExit on a proven empty interval records no placement debt. Failed gates or a refused route write leave the current host and recoverable marker in place." | diff-local |
| Story 4 negative: Given interruption after durable completion before marker cleanup, when reconciliation repeats, then cleanup advances once without duplicating intervals or budget charges. | 4 | "Reconciliation of a durable done host with interrupted marker cleanup advances exactly once on repeated resume, without duplicate intervals or receipt charges." | diff-local |
| Story 5 happy: Given closed deferred work, when inspecting rounds after restart, then the pending range, host and owner remain visible even with opt-in disabled. | 6 | "After restart with opt-in off, stack rounds still shows the closed pending interval, host and owner from durable routes." | diff-local |
| Story 5 negative: Given pending work, when a base refresh, history rewrite or incompatible host-branch round would change it, then the operation stops before mutation with the affected round identified. | 6 | "Daemon base refresh, restack history rewrites and incompatible host-branch admission each refuse before mutation naming the pending round, while a compatible leaf audit can still start." | diff-local |
| Story 6 happy: Given a verified clean legacy stack, when finishing, then the existing publication path remains available. | 7 | "Resumed finish identifies an unreadable route ref and makes zero publication effects. A clean legacy stack reaches the existing publication adapter." | diff-local |
| Story 6 negative: Given active or deferred leaf work, when finish or a push is attempted or retried after restart, then the engine stops before rebase, remote writes or a shipped result and names the round, host, owner, available range and #3860. | 7 | "Finish and direct engine push entry points, initially and on restart retry, block active or deferred leaf work before rebase, remote writes or shipped success, reporting round, host, owner, available range and #3860." | diff-local |
| Story 6 negative: Given unreadable route evidence, when publication resumes, then the engine identifies the unreadable ref and blocks all publication effects. | 7 | "Resumed finish identifies an unreadable route ref and makes zero publication effects. A clean legacy stack reaches the existing publication adapter." | diff-local |

## Verification

All criteria have scoped behavioral proofs in the task checks. The multi-host handoff uses a real local Git stack. Keep negative permutations at the smallest owning boundary. Aggregate evidence remains with test_suite.
