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
| adr-2026-10-10-stacked-restack-journaled-replay#D1 | no-change | none | Eligibility. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D2 | no-change | none | Replay ranges. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D3 | no-change | none | Path ownership and replay. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D4 | no-change | none | Journal durability. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D5 | no-change | none | Atomic move and synchronization. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D6 | no-change | none | Resolver escalation. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D7 | task | task-6 | After restart with opt-in off, stack rounds still shows the closed pending interval, host and owner from durable routes. |
| adr-2026-10-10-stacked-restack-journaled-replay#D8 | no-change | none | Gate verdicts. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D9 | task | task-4, task-6 | Through Conductor over two opted-in multi-host audits, each passing nonempty host stores one deferred interval, each closed round reopens whole-feature gates once and restack and invalidation calls both stay at zero. |
| adr-2026-10-10-stacked-restack-journaled-replay#D10 | no-change | none | Cascade accounting. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D11 | no-change | none | Push leases. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D12 | no-change | none | Event routing. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-10-stacked-restack-journaled-replay#D13 | no-change | none | Replay proof. The replay algorithm, journal, resolver and lease rules still govern actual restacks. Deferred exits never invoke them. |
| adr-2026-10-12-routed-whole-feature-repair#D1 | no-change | none | Stack classification. Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D2 | no-change | none | Task-bound routing. Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D3 | no-change | none | Residue judgment. Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D4 | no-change | none | Owner selection. Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D5 | task | task-1 | Conductor host entry and resume refuse a dirty wrong checkout, divergent pin or missing prerequisite with host and reason before build, reset or reroute. |
| adr-2026-10-12-routed-whole-feature-repair#D6 | task | task-2, task-4 | Conductor audit admission with routing and execute_audit_on_leaf enabled writes leaf mode to the stacked route, retains identical owner, host and receipt after a config flip and reload, and stops execution with a route and marker mismatch diagnostic before any branch mutation on inconsistent records. |
| adr-2026-10-12-routed-whole-feature-repair#D7 | task | task-2, task-4 | Conductor audit admission with routing and execute_audit_on_leaf enabled writes leaf mode to the stacked route, retains identical owner, host and receipt after a config flip and reload, and stops execution with a route and marker mismatch diagnostic before any branch mutation on inconsistent records. |
| adr-2026-10-12-routed-whole-feature-repair#D8 | task | task-1 | Conductor.run dispatch probes for hosts 1, 3 and the leaf in sequence read symbolic HEAD at the leaf inside each build, observe separate gate evidence per host and unchanged lower refs. |
| adr-2026-10-12-routed-whole-feature-repair#D9 | task | task-1 | Conductor.run dispatch probes for hosts 1, 3 and the leaf in sequence read symbolic HEAD at the leaf inside each build, observe separate gate evidence per host and unchanged lower refs. |
| adr-2026-10-12-routed-whole-feature-repair#D10 | task | task-4 | Reconciliation of a durable done host with interrupted marker cleanup advances exactly once on repeated resume, without duplicate intervals or receipt charges. |
| adr-2026-10-12-routed-whole-feature-repair#D11 | task | task-1 | Conductor resume of host 1 dispatches its build on the leaf, appends rem blocks there once, credits obligation evidence only within the pinned leaf range and submits the original leaf snapshot as review base. |
| adr-2026-10-12-routed-whole-feature-repair#D12 | task | task-1 | Conductor resume of host 1 dispatches its build on the leaf, appends rem blocks there once, credits obligation evidence only within the pinned leaf range and submits the original leaf snapshot as review base. |
| adr-2026-10-12-routed-whole-feature-repair#D13 | task | task-4 | Through Conductor over two opted-in multi-host audits, each passing nonempty host stores one deferred interval, each closed round reopens whole-feature gates once and restack and invalidation calls both stay at zero. |
| adr-2026-10-12-routed-whole-feature-repair#D14 | no-change | none | Revalidation of moved children. Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D15 | task | task-4 | Through Conductor over two opted-in multi-host audits, each passing nonempty host stores one deferred interval, each closed round reopens whole-feature gates once and restack and invalidation calls both stay at zero. |
| adr-2026-10-12-routed-whole-feature-repair#D16 | no-change | none | Transactional outbox. Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D17 | no-change | none | Single-child parity. Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-12-routed-whole-feature-repair#D18 | no-change | none | Routing availability. Original routing, host selection and budget policy remain authoritative. The exception concerns only checkout and settlement after routing. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D1 | task | task-7 | Finish and direct engine push entry points, initially and on restart retry, block active or deferred leaf work before rebase, remote writes or shipped success, reporting round, host, owner, available range and #3860. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D2 | no-change | none | Child-to-PR mapping. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D3 | task | task-7 | Finish and direct engine push entry points, initially and on restart retry, block active or deferred leaf work before rebase, remote writes or shipped success, reporting round, host, owner, available range and #3860. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D4 | task | task-7 | Finish and direct engine push entry points, initially and on restart retry, block active or deferred leaf work before rebase, remote writes or shipped success, reporting round, host, owner, available range and #3860. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D5 | no-change | none | Stack assembly. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D6 | no-change | none | PR bodies. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D7 | no-change | none | Readiness order. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D8 | no-change | none | Member checks. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D9 | no-change | none | Merge authority. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D10 | no-change | none | Lifecycle observation. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D11 | no-change | none | Published stack freeze. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D12 | no-change | none | Teardown. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D13 | no-change | none | Remote transport. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-10-17-stacked-feature-publication-as-native-stack#D14 | no-change | none | Publication events. Only admission to publication changes. The layout, order, bodies and transport rules after successful admission remain intact. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D1 | no-change | none | Orchestration. This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D2 | no-change | none | Acceptance boundary. This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D3 | no-change | none | Deterministic eligibility. This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D4 | no-change | none | Stored resolutions. This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D5 | no-change | none | Recovery. This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D6 | no-change | none | Escalation. This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-accepted-restack-resolution-reuse#D7 | no-change | none | Reporting. This amendment corrects a withdrawn reference. Accepted conflict resolution is used only during an actual replay, outside deferred execution. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D1 | no-change | none | Containment. Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D2 | no-change | none | Agent wrapper. Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D3 | no-change | none | Reference transaction. Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D4 | no-change | none | Bypass prohibition. Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D5 | no-change | none | Foreign tree checks. Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D6 | no-change | none | Hook diagnostics. Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
| adr-2026-11-15-stack-children-never-gain-higher-child-commits#D7 | no-change | none | Git proof. Containment applies to checked-out child refs. This change neither grants a fold exemption nor changes containment on those refs. |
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

### Task rem-prd-audit-R2.1: Stamp the execution mode on the repair marker (route-types.ts parseRepairMarker/write path), compare it with the route at dispatch, and stop with a route/marker mismatch diagnostic before branch mutation
**Gate:** prd-audit
**Rationale:** Implementation gap inside approved Task 2. The ADR already decides that leaf mode is frozen on the route, so no architecture question is open. Nothing stamps an execution discriminator on the repair marker, and nothing compares the marker with the route. Add the discriminator and a mismatch diagnostic that fires before any branch mutation, then cover it with a Conductor-level admission and reload test.
**Criterion:** S1.3
**Parent task:** 2
**Done when:**
- [test] S1.3 is satisfied by this task.
- The repair for task rem-prd-audit-R2.1 is committed and its targeted tests pass.

### Task rem-prd-audit-R2.2: Add a Conductor audit-admission test: leaf mode is written to the route, owner, host and receipt survive a config flip and reload, and inconsistent records produce the mismatch stop
**Gate:** prd-audit
**Rationale:** Implementation gap inside approved Task 2. The ADR already decides that leaf mode is frozen on the route, so no architecture question is open. Nothing stamps an execution discriminator on the repair marker, and nothing compares the marker with the route. Add the discriminator and a mismatch diagnostic that fires before any branch mutation, then cover it with a Conductor-level admission and reload test.
**Criterion:** S1.3
**Parent task:** 2
**Done when:**
- [test] S1.3 is satisfied by this task.
- The repair for task rem-prd-audit-R2.2 is committed and its targeted tests pass.

### Task rem-prd-audit-R1.1: Make resolveHostEntryTarget leaf-mode keep the host's own leaf identity (isLeaf false for non-leaf hosts) while checking out the leaf branch, consistent with execution-child.ts
**Gate:** prd-audit
**Rationale:** Task 1 owns this. resolveHostEntryTarget at host-region-entry.ts:920 sets isLeaf=true for any leaf-routed host. resolveExecutionChild keeps isLeaf=false, so the two resolvers disagree. The required Conductor.run probe for hosts 1, 3 and the leaf is also missing. This is a conforming implementation fix.
**Criterion:** S2.1
**Parent task:** 1
**Done when:**
- [test] S2.1 is satisfied by this task.
- The repair for task rem-prd-audit-R1.1 is committed and its targeted tests pass.

### Task rem-prd-audit-R1.2: Add a Conductor.run test that dispatches hosts 1, 3 and the leaf, asserting symbolic HEAD at the leaf inside each build, separate per-host gate evidence and unchanged lower refs
**Gate:** prd-audit
**Rationale:** Task 1 owns this. resolveHostEntryTarget at host-region-entry.ts:920 sets isLeaf=true for any leaf-routed host. resolveExecutionChild keeps isLeaf=false, so the two resolvers disagree. The required Conductor.run probe for hosts 1, 3 and the leaf is also missing. This is a conforming implementation fix.
**Criterion:** S2.1
**Parent task:** 1
**Done when:**
- [test] S2.1 is satisfied by this task.
- The repair for task rem-prd-audit-R1.2 is committed and its targeted tests pass.

### Task rem-prd-audit-R1.3: In leaf mode, append rem blocks on the leaf exactly once, scope obligation-evidence crediting to the pinned leaf range and submit the original leaf snapshot as review base on resume
**Gate:** prd-audit
**Rationale:** Task 1's second done-when is unimplemented. In leaf mode, the code does not yet do three things: append rem blocks on the leaf exactly once, credit obligation evidence only within the pinned leaf range, or use the original leaf snapshot as the review base. A Conductor resume test is also owed.
**Criterion:** S2.2
**Parent task:** 1
**Done when:**
- [test] S2.2 is satisfied by this task.
- The repair for task rem-prd-audit-R1.3 is committed and its targeted tests pass.

### Task rem-prd-audit-R1.4: Add a Conductor resume test for host 1 that covers leaf dispatch, a single rem-block append, range-scoped evidence crediting and the review base
**Gate:** prd-audit
**Rationale:** Task 1's second done-when is unimplemented. In leaf mode, the code does not yet do three things: append rem blocks on the leaf exactly once, credit obligation evidence only within the pinned leaf range, or use the original leaf snapshot as the review base. A Conductor resume test is also owed.
**Criterion:** S2.2
**Parent task:** 1
**Done when:**
- [test] S2.2 is satisfied by this task.
- The repair for task rem-prd-audit-R1.4 is committed and its targeted tests pass.

### Task rem-prd-audit-R1.5: Add leaf-mode host entry/resume refusals for a dirty or wrong checkout (symbolic-ref on the leaf branch), a divergent pin and a missing prerequisite, each naming host and reason before build, reset or reroute, with Conductor tests
**Gate:** prd-audit
**Rationale:** Task 1's third done-when is missing: leaf-mode host entry and resume never refuse a dirty or wrong checkout, a divergent pin or a missing prerequisite. Add those refusals before build, reset or reroute, each naming the host and reason, and test them.
**Criterion:** S2.3
**Parent task:** 1
**Done when:**
- [test] S2.3 is satisfied by this task.
- The repair for task rem-prd-audit-R1.5 is committed and its targeted tests pass.

### Task rem-prd-audit-R5.1: Ensure rem-block plan-addition commits land after the leaf pin so the deferred interval covers them, and fix the pin or interval base if they do not
**Gate:** prd-audit
**Rationale:** Task 5 is untested. Its interval base is entry.pinnedBase, so plan-addition commits must land after the pin to be attributed. Verify that ordering, fix it if it is wrong, and add the stack rounds inspection tests.
**Criterion:** S3.1
**Parent task:** 5
**Done when:**
- [test] S3.1 is satisfied by this task.
- The repair for task rem-prd-audit-R5.1 is committed and its targeted tests pass.

### Task rem-prd-audit-R5.2: Add stack rounds inspection tests: each plan and repair commit in the interval maps once to round, host and owner without task trailers, the entry commit is excluded, the exit commit is included and adjacent intervals keep distinct owners
**Gate:** prd-audit
**Rationale:** Task 5 is untested. Its interval base is entry.pinnedBase, so plan-addition commits must land after the pin to be attributed. Verify that ordering, fix it if it is wrong, and add the stack rounds inspection tests.
**Criterion:** S3.1
**Parent task:** 5
**Done when:**
- [test] S3.1 is satisfied by this task.
- The repair for task rem-prd-audit-R5.2 is committed and its targeted tests pass.

### Task rem-prd-audit-R3.1: Include affected item identities (findingIds) in pinHostEntry's owner-uniqueness refusal, and test both zero owners (explicit empty set) and multiple owners, with no commit written
**Gate:** prd-audit
**Rationale:** Task 3 requires the owner refusal to print the affected item identities (findingIds) as well as the candidates, and to test the zero-owner case. Today it prints only the candidate children, and only the two-owner case is tested.
**Criterion:** S3.2
**Parent task:** 3
**Done when:**
- [test] S3.2 is satisfied by this task.
- The repair for task rem-prd-audit-R3.1 is committed and its targeted tests pass.

### Task rem-prd-audit-R4.1: Move the deferred-leaf-history fence in stack-preflight.ts from the top-of-preflight halt to the restack and base-refresh rewrite paths, so routed host advancement, leaf return and gate reopen continue
**Gate:** prd-audit
**Rationale:** Confirmed at stack-preflight.ts:161-177. The deferred-history halt runs before reconciliation, so the second host of a multi-host leaf audit halts. ADR D4 already requires fencing only history rewrites, so this is a conforming implementation fix. The same repair also closes S5.2 and as-built finding 2.
**Criterion:** S4.1
**Parent task:** 4
**Done when:**
- [test] S4.1 is satisfied by this task.
- The repair for task rem-prd-audit-R4.1 is committed and its targeted tests pass.

### Task rem-prd-audit-R4.2: Add a Conductor test over two opted-in multi-host audits: one deferred interval per nonempty host, gates reopened once per round, zero restack and invalidation calls, no interval for an empty host, and the marker kept on failed gates or a refused route write
**Gate:** prd-audit
**Rationale:** Confirmed at stack-preflight.ts:161-177. The deferred-history halt runs before reconciliation, so the second host of a multi-host leaf audit halts. ADR D4 already requires fencing only history rewrites, so this is a conforming implementation fix. The same repair also closes S5.2 and as-built finding 2.
**Criterion:** S4.1
**Parent task:** 4
**Done when:**
- [test] S4.1 is satisfied by this task.
- The repair for task rem-prd-audit-R4.2 is committed and its targeted tests pass.

### Task rem-prd-audit-R4.3: Make reconcileRounds/exitRoutedHostAndReconcile idempotent for a leaf-mode done host with a leftover marker, and test repeated resume for a single advance with no duplicate interval or receipt charge
**Gate:** prd-audit
**Rationale:** Task 4's reconciliation done-when has no test, and reconcileRounds was not checked for leaf mode. When cleanup is interrupted, a durable done host must advance exactly once, with no duplicate intervals or receipt charges.
**Criterion:** S4.4
**Parent task:** 4
**Done when:**
- [test] S4.4 is satisfied by this task.
- The repair for task rem-prd-audit-R4.3 is committed and its targeted tests pass.

### Task rem-prd-audit-R6.1: Fence base refresh and restack rewrites on deferred leaf history regardless of the routing setting, and pass the frozen execution mode at the conductor.ts audit admission call so a compatible leaf audit is admitted
**Gate:** prd-audit
**Rationale:** Confirmed for both halves. The preflight fence runs only when routing is enabled, which contradicts deferredLeafWork's own contract. The call at conductor.ts:6638 omits execution, so every audit admission, compatible leaf audits included, is refused by the debt fence. Task 6 admits both fixes.
**Criterion:** S5.2
**Parent task:** 6
**Done when:**
- [test] S5.2 is satisfied by this task.
- The repair for task rem-prd-audit-R6.1 is committed and its targeted tests pass.

### Task rem-prd-audit-R6.2: Add tests: base refresh, restack rewrite and incompatible host-branch admission each refuse before mutation and name the pending round, a compatible leaf audit starts, and stack rounds still show the interval after a restart with opt-in off
**Gate:** prd-audit
**Rationale:** Confirmed for both halves. The preflight fence runs only when routing is enabled, which contradicts deferredLeafWork's own contract. The call at conductor.ts:6638 omits execution, so every audit admission, compatible leaf audits included, is refused by the debt fence. Task 6 admits both fixes.
**Criterion:** S5.2
**Parent task:** 6
**Done when:**
- [test] S5.2 is satisfied by this task.
- The repair for task rem-prd-audit-R6.2 is committed and its targeted tests pass.

### Task rem-prd-audit-R7.1: Guard active or deferred leaf work before the finish-time rebase and other remote writes (finish-publication.ts), and propagate round, host, owner, range and #3860 through finish-publication-production.ts and ship-draft-pr.ts diagnostics
**Gate:** prd-audit
**Rationale:** Task 7 requires the guard to run before the finish-time rebase and the diagnostics to carry the round, host, owner, range and #3860. Today only the push is guarded, and both finish-publication-production.ts and ship-draft-pr.ts drop those fields.
**Criterion:** S6.2
**Parent task:** 7
**Done when:**
- [test] S6.2 is satisfied by this task.
- The repair for task rem-prd-audit-R7.1 is committed and its targeted tests pass.

### Task rem-prd-audit-R7.2: Add finish and direct-push tests, initially and on restart retry, covering the block before rebase, remote write or shipped success, with full diagnostics
**Gate:** prd-audit
**Rationale:** Task 7 requires the guard to run before the finish-time rebase and the diagnostics to carry the round, host, owner, range and #3860. Today only the push is guarded, and both finish-publication-production.ts and ship-draft-pr.ts drop those fields.
**Criterion:** S6.2
**Parent task:** 7
**Done when:**
- [test] S6.2 is satisfied by this task.
- The repair for task rem-prd-audit-R7.2 is committed and its targeted tests pass.

### Task rem-prd-audit-R7.3: Preserve the unreadable route roundId/ref through guardPublishedStackPushes, executeRemoteGit and ship-draft-pr.ts, and test that a resumed finish names the ref with zero publication effects and that a clean legacy stack reaches the publication adapter
**Gate:** prd-audit
**Rationale:** guardPublishedStackPushes discards the unreadable roundId, so the refusal cannot name the ref. Task 7 also requires a resumed-finish test proving zero publication effects, and a test that a clean legacy stack still reaches the adapter.
**Criterion:** S6.3
**Parent task:** 7
**Done when:**
- [test] S6.3 is satisfied by this task.
- The repair for task rem-prd-audit-R7.3 is committed and its targeted tests pass.

### Task rem-as-built-R1.6: In stack-preflight.ts, check leaf-mode entries against the leaf tip versus the recorded leaf pin rather than the host closure versus pinnedBase, with a resume test for a lower host
**Gate:** as-built
**Rationale:** Confirmed at stack-preflight.ts:232. The closure-moved check compares the host closure with entry.pinnedBase, which in leaf mode is the leaf pin, so a valid resume falsely halts. ADR D2 is authoritative, so the fix is to validate against the recorded leaf baseline. That falls within Task 1's resume and refusal scope.
**Governing clause:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 2
**Done when:**
- adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 2 is satisfied by this task.
- The repair for task rem-as-built-R1.6 is committed and its targeted tests pass.

### Task rem-as-built-R6.3: Relocate the deferred-history fence out of the routing-enabled top-of-preflight block into config-independent rewrite paths (shared with R4.1/R6.1)
**Gate:** as-built
**Rationale:** Same defect as S4.1 and S5.2, under ADR D4, which already prescribes fencing history rewrites independently of configuration. It is a conforming implementation fix with no architecture change, and it is repaired by the preflight fence relocation (Tasks 4 and 6).
**Governing clause:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 4
**Done when:**
- adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 4 is satisfied by this task.
- The repair for task rem-as-built-R6.3 is committed and its targeted tests pass.

### Task rem-as-built-R7.4: Extend deferredLeafWork/round-admission.ts to report active leaf rounds without a completed interval, so remote-git-operations.ts refuses the push, and cover it with a test
**Gate:** as-built
**Rationale:** ADR D5 requires publication to block active leaf rounds as well as completed intervals, and to preserve diagnostic identity. round-admission.ts inspects only completed intervals. Task 7 admits extending the guard and restoring the identity fields (overlapping S6.2/S6.3).
**Governing clause:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 5
**Done when:**
- adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 5 is satisfied by this task.
- The repair for task rem-as-built-R7.4 is committed and its targeted tests pass.

### Task rem-prd-audit-rem-prd-audit-R4.4: In src/conductor/src/engine/routing/round-admission.ts reconcileRounds, decide leftover leaf-marker cleanup from the state of the host named by the marker (hosts[marker.host] is 'done') rather than the first done host, leaving markers for unsettled or successor hosts untouched
**Gate:** prd-audit
**Rationale:** Confirmed in round-admission.ts reconcileRounds: settledHost is the first 'done' host found, and cleanup requires marker.host to equal it. A leftover marker for any later done host is never cleared, so the round stalls or stays deferred. Look up the state of the host the marker names instead. Task 4's third done-when admits this repair. The earlier R4.3 test never calls reconcileRounds with several done hosts. Keep the existing single-host cleanup and the rule that a successor's marker is never touched.
**Criterion:** S4.4
**Parent task:** 4
**Done when:**
- [test] S4.4 is satisfied by this task.
- The repair for task rem-prd-audit-rem-prd-audit-R4.4 is committed and its targeted tests pass.

### Task rem-prd-audit-rem-prd-audit-R4.5: Add reconcileRounds tests in src/conductor/test/engine/routing/round-admission.realgit.test.ts for leaf execution with hosts {1: done, 3: done, 5: pending} and a leftover marker for host 3, and with host 3 as the last host: repeated resume advances or returns to the leaf exactly once, removes the marker, and adds no duplicate interval or receipt charge
**Gate:** prd-audit
**Rationale:** Confirmed in round-admission.ts reconcileRounds: settledHost is the first 'done' host found, and cleanup requires marker.host to equal it. A leftover marker for any later done host is never cleared, so the round stalls or stays deferred. Look up the state of the host the marker names instead. Task 4's third done-when admits this repair. The earlier R4.3 test never calls reconcileRounds with several done hosts. Keep the existing single-host cleanup and the rule that a successor's marker is never touched.
**Criterion:** S4.4
**Parent task:** 4
**Done when:**
- [test] S4.4 is satisfied by this task.
- The repair for task rem-prd-audit-rem-prd-audit-R4.5 is committed and its targeted tests pass.

### Task rem-prd-audit-rem-prd-audit-R7.5: Run one shared deferredLeafWork check for stacked features before any finish publication transition is selected or executed (src/conductor/src/engine/finish-publication.ts, wired in finish-publication-production.ts), and at the start of establishChildPrs before the retained-PR re-draft, refusing with round, host, owner, available range and #3860; correct the misleading assembleStack guard comment
**Gate:** prd-audit
**Rationale:** Confirmed: establishChildPrs in finish-publication-production.ts can issue pull-request.draft before any leaf-work check, and the only publication-level guard is in assembleStack, which runs later. The establish_pr branch in finish-publication.ts also returns draft_pr_<outcome> without draftPr.reason, so the round, host, owner, range and #3860 are lost. Task 7 step 3 requires the durable route check before publication transitions and retries, so it admits both repairs. One shared check ahead of transition selection covers the sibling transitions (prose, shipped record, assembly, ready) as well. Keep the existing push-seam and finish-rebase guards and their tests.
**Criterion:** S6.2
**Parent task:** 7
**Done when:**
- [test] S6.2 is satisfied by this task.
- The repair for task rem-prd-audit-rem-prd-audit-R7.5 is committed and its targeted tests pass.

### Task rem-prd-audit-rem-prd-audit-R7.6: In src/conductor/src/engine/finish-publication.ts establish_pr, carry the openShipDraftPr refusal reason into the returned result's detail so round, host, owner, range and #3860 reach the operator
**Gate:** prd-audit
**Rationale:** Confirmed: establishChildPrs in finish-publication-production.ts can issue pull-request.draft before any leaf-work check, and the only publication-level guard is in assembleStack, which runs later. The establish_pr branch in finish-publication.ts also returns draft_pr_<outcome> without draftPr.reason, so the round, host, owner, range and #3860 are lost. Task 7 step 3 requires the durable route check before publication transitions and retries, so it admits both repairs. One shared check ahead of transition selection covers the sibling transitions (prose, shipped record, assembly, ready) as well. Keep the existing push-seam and finish-rebase guards and their tests.
**Criterion:** S6.2
**Parent task:** 7
**Done when:**
- [test] S6.2 is satisfied by this task.
- The repair for task rem-prd-audit-rem-prd-audit-R7.6 is committed and its targeted tests pass.

### Task rem-prd-audit-rem-prd-audit-R7.7: Add src/conductor/test/engine/routing/leaf-publication.test.ts covering finish publication and direct engine push with active and with deferred leaf work, initially and on restart retry: no re-draft, PR creation, push, shipped record or shipped success occurs, and the result names round, host, owner, available range and #3860; extend stacked-finish-rebase.test.ts with the deferred case before rebase
**Gate:** prd-audit
**Rationale:** Confirmed: establishChildPrs in finish-publication-production.ts can issue pull-request.draft before any leaf-work check, and the only publication-level guard is in assembleStack, which runs later. The establish_pr branch in finish-publication.ts also returns draft_pr_<outcome> without draftPr.reason, so the round, host, owner, range and #3860 are lost. Task 7 step 3 requires the durable route check before publication transitions and retries, so it admits both repairs. One shared check ahead of transition selection covers the sibling transitions (prose, shipped record, assembly, ready) as well. Keep the existing push-seam and finish-rebase guards and their tests.
**Criterion:** S6.2
**Parent task:** 7
**Done when:**
- [test] S6.2 is satisfied by this task.
- The repair for task rem-prd-audit-rem-prd-audit-R7.7 is committed and its targeted tests pass.

### Task rem-prd-audit-rem-prd-audit-R7.8: Name the unreadable round or, when no round id exists, the unreadable ref in the finish rebase guard in src/conductor/src/engine/conductor.ts and in the shared finish publication check, sharing one leaf-work detail formatter across these guards instead of separate inline strings
**Gate:** prd-audit
**Rationale:** Confirmed: on a resumed finish with the leaf already pushed, transitions before assemble_stack (child PRs, prose authoring, shipped record) run without a publication-level route check, so an unreadable route does not give zero publication effects. The finish rebase guard in conductor.ts also omits leafWork.ref when there is no roundId. Task 7's second done-when admits this. The shared pre-transition check from S6.2 supplies the block; the work here is the unreadable identity and proof with a real unreadable ref, not a mocked deferredLeafWork. Clean legacy stacks must still publish.
**Criterion:** S6.3
**Parent task:** 7
**Done when:**
- [test] S6.3 is satisfied by this task.
- The repair for task rem-prd-audit-rem-prd-audit-R7.8 is committed and its targeted tests pass.

### Task rem-prd-audit-rem-prd-audit-R7.9: Add tests in src/conductor/test/engine/routing/leaf-publication.test.ts that use a real unreadable route ref without mocking deferredLeafWork: a resumed finish with the leaf and children already pushed names the round or ref and makes zero publication effects (no re-draft, child PR, prose write, shipped record or assembly), a malformed ref is named at the rebase guard, and a clean legacy stack reaches the existing publication adapter
**Gate:** prd-audit
**Rationale:** Confirmed: on a resumed finish with the leaf already pushed, transitions before assemble_stack (child PRs, prose authoring, shipped record) run without a publication-level route check, so an unreadable route does not give zero publication effects. The finish rebase guard in conductor.ts also omits leafWork.ref when there is no roundId. Task 7's second done-when admits this. The shared pre-transition check from S6.2 supplies the block; the work here is the unreadable identity and proof with a real unreadable ref, not a mocked deferredLeafWork. Clean legacy stacks must still publish.
**Criterion:** S6.3
**Parent task:** 7
**Done when:**
- [test] S6.3 is satisfied by this task.
- The repair for task rem-prd-audit-rem-prd-audit-R7.9 is committed and its targeted tests pass.

### Task rem-as-built-rem-as-built-R8.1: In src/conductor/src/engine/daemon-rekick.ts, establish stacked eligibility (hasDurableChildState: true, git-error refused) before calling deferredLeafWork, so flat N=1 re-kicks never probe refs/conductor/<slug>/routes/; keep the stacked deferred-base-refresh refusal
**Gate:** as-built
**Rationale:** A clear implementation drift against approved architecture. At daemon-rekick.ts:1155-1167, the deferredLeafWork base-refresh fence added by Task 6 (commit 3ca69ebba2) runs for any slug before the existing hasDurableChildState check at line 1213. Flat N=1 re-kicks therefore enumerate refs/conductor/<slug>/routes/, which ADR routed-whole-feature-repair decision 17 excludes. The ADR needs no change: move the probe behind stacked eligibility, meaning durable child state is present. Task 6 admits the repair because it lists daemon-rekick.ts and round-admission.ts and owns the daemon base-refresh fence. The fence's coverage for stacked features must survive the repair.
**Governing clause:** adr-2026-10-12-routed-whole-feature-repair decision 17
**Done when:**
- adr-2026-10-12-routed-whole-feature-repair decision 17 is satisfied by this task.
- The repair for task rem-as-built-rem-as-built-R8.1 is committed and its targeted tests pass.

### Task rem-as-built-rem-as-built-R8.2: Add re-kick tests: a flat feature re-kick makes no routes-ref git call and proceeds; a stacked feature with active or deferred leaf work still refuses deferred-base-refresh and keeps the REKICK sentinel
**Gate:** as-built
**Rationale:** A clear implementation drift against approved architecture. At daemon-rekick.ts:1155-1167, the deferredLeafWork base-refresh fence added by Task 6 (commit 3ca69ebba2) runs for any slug before the existing hasDurableChildState check at line 1213. Flat N=1 re-kicks therefore enumerate refs/conductor/<slug>/routes/, which ADR routed-whole-feature-repair decision 17 excludes. The ADR needs no change: move the probe behind stacked eligibility, meaning durable child state is present. Task 6 admits the repair because it lists daemon-rekick.ts and round-admission.ts and owns the daemon base-refresh fence. The fence's coverage for stacked features must survive the repair.
**Governing clause:** adr-2026-10-12-routed-whole-feature-repair decision 17
**Done when:**
- adr-2026-10-12-routed-whole-feature-repair decision 17 is satisfied by this task.
- The repair for task rem-as-built-rem-as-built-R8.2 is committed and its targeted tests pass.

### Task rem-as-built-rem-as-built-R8.3: In src/conductor/src/engine/stack-commit-guard-cli.ts, refuse the commit with a route/marker execution-mismatch diagnostic (round, marker vs route execution) when the repair marker's execution disagrees with the route record's execution, before computing the authorized branch
**Gate:** as-built
**Rationale:** A clear implementation gap against ADR opt-in-leaf-execution decision 1, which already requires a marker/route mismatch to be rejected before branch mutation, so no architecture decision is open. The repair marker already carries an optional execution field (route-types.ts:1256-1263). stack-commit-guard-cli.ts:115-129 nevertheless derives hostIsLeaf from stored.record.execution alone and never compares the marker's execution. Task 3 admits the repair because it owns stack commit hook authorization for the execution branch and lists stack-commit-guard-cli.ts. R2.1 already added the same comparison at dispatch, and this extends it to the commit boundary.
**Governing clause:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 1
**Done when:**
- adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 1 is satisfied by this task.
- The repair for task rem-as-built-rem-as-built-R8.3 is committed and its targeted tests pass.

### Task rem-as-built-rem-as-built-R8.4: Extend src/conductor/test/engine/routing/leaf-guard.realgit.test.ts: a host-execution marker with a leaf route (and the converse) rejects a tracked commit on the leaf with the ref unmoved, while agreeing leaf marker/route still accepts
**Gate:** as-built
**Rationale:** A clear implementation gap against ADR opt-in-leaf-execution decision 1, which already requires a marker/route mismatch to be rejected before branch mutation, so no architecture decision is open. The repair marker already carries an optional execution field (route-types.ts:1256-1263). stack-commit-guard-cli.ts:115-129 nevertheless derives hostIsLeaf from stored.record.execution alone and never compares the marker's execution. Task 3 admits the repair because it owns stack commit hook authorization for the execution branch and lists stack-commit-guard-cli.ts. R2.1 already added the same comparison at dispatch, and this extends it to the commit boundary.
**Governing clause:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 1
**Done when:**
- adr-2026-12-17-opt-in-leaf-execution-for-routed-audits decision 1 is satisfied by this task.
- The repair for task rem-as-built-rem-as-built-R8.4 is committed and its targeted tests pass.
