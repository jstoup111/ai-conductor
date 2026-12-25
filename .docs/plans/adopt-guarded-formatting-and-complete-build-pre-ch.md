# Implementation Plan: Guarded formatting and complete BUILD diagnostics

**Design:** .docs/specs/2026-12-25-adopt-guarded-formatting-and-complete-build-pre-ch.md
**Stories:** .docs/stories/adopt-guarded-formatting-and-complete-build-pre-ch.md
**Conflict check:** Clean as of 2026-12-25
**Tier:** M

## Technical Approach
Use the comparison already selected by the guarded command runner as bounded execution input. Resolve through the same child or default branch rules at each safety boundary. Never relax write admission or failure handling. Restrict automatic preparation to the local formatter. Its optional correction can defer on syntax errors because a mandatory independent check on identical input still fails. Keep the existing command and retry event spine and aggregate ownership. No changes to shared decisions.

Use existing local Git fixtures, isolated temporary worktrees and injected provider boundaries. Bound Conductor runs at the first relevant dispatch or halt. For real formatting invoke this repository's script with fixture working directory and local dependencies. For typechecks use tiny local projects or deterministic command fixtures. No live services. Each criterion below has lower-layer behavioral coverage at its owning production entry point. The formatting-only completion sequence merits an acceptance flow in writing-system-tests. Do not invoke the aggregate suite during implementation.

## Tasks

### Task 1: Deliver verified comparison context
**Story:** Story 1
**Type:** happy-path
**Dependencies:** none
**Files:** `src/conductor/src/engine/build-command.ts`, `src/conductor/src/engine/build-pre-check.ts`, `src/conductor/src/engine/conductor.ts`, `src/conductor/test/engine/build-command.test.ts`, `src/conductor/test/engine/build-pre-check.test.ts`, `README.md`, `docs/reference/configuration.md`

**Steps:**
1. Add failing scoped tests for the assertions below using the listed test files. Confirm RED with scoped-run.
2. Use the local makeGitRunner and resolveBuildCommandScope with the same projectRoot, slug and activeRegionChild options as runBuildCommands before guarded command execution. Carry the expected base into that adapter and as a trailing optional parameter of runBuildPreCheck after runner. Pass a fresh process environment overriding AI_CONDUCTOR_BUILD_BASE from verified scope into executeFullSuite at every command and in both pre-check branches. Leave unconfigured project behavior alone. Document the environment contract and opt-in boundaries.
3. Verify GREEN with scoped-run and commit "Deliver verified comparison context".

**Done when:**
- [test] Conductor guarded completion tests for ordinary and stacked scopes with a deliberately wrong inherited variable, plus tests of both static report modes must show that each command and static check receives the same verified feature base or active parent commit.
- [test] The runner environment overrides a forged ambient base and the parent process environment remains unchanged.

### Task 2: Fence stale comparisons
**Story:** Story 1
**Type:** negative-path
**Dependencies:** Task 1
**Files:** `src/conductor/src/engine/conductor.ts`, `src/conductor/src/engine/build-command.ts`, `src/conductor/test/engine/build-command.test.ts`

**Steps:**
1. Add failing scoped tests for the assertions below using the listed test files. Confirm RED with scoped-run.
2. Inspect retained guards first. For configured commands key successful validation by final HEAD, active child and verified base. Refuse missing scope before cache reuse or spawn with a bounded pre-check miss and existing failed command events. Require the same base in every guarded command scope before launch, after commands before validation and before success. Block drift without caching. Preserve existing post-edit checks and recovery. With no commands keep HEAD-only caching.
3. Verify GREEN with scoped-run and commit "Fence stale comparisons".

**Done when:**
- [test] Conductor completion tests that change or lose a child parent after a pass, inject drift during a pass and count launches on an identical repeat must show that stale success cannot authorize completion and no command runs with an unverified base.
- [test] An immediate identical repeat at the same HEAD, child and base produces no additional command or validation launch.

### Task 3: Select only owned formatter candidates
**Story:** Story 3
**Type:** happy-path
**Dependencies:** none
**Files:** `src/conductor/scripts/format.mjs`, `src/conductor/test/format-script.test.ts`

**Steps:**
1. Add failing scoped tests for the assertions below using the listed test files. Confirm RED with scoped-run.
2. Add local --build mode to both existing write and check options. Require the full hexadecimal AI_CONDUCTOR_BUILD_BASE commit, verify commit identity, reject missing, invalid or incompatible --all and --base combinations. Read the exact base to HEAD ACMR tracked diff with NUL delimiters and no trimming. Keep regular files, parser scope, fixture exclusions and manual modes. Never inspect untracked paths for this mode.
3. Verify GREEN with scoped-run and commit "Select only owned formatter candidates".

**Done when:**
- [test] Local Git formatter process tests covering parent-only changes, a child file with whitespace, ignored paths, untracked files and a missing or forged base must show that the eligible corrections pass the matching read-only check.
- [test] Missing comparison input exits nonzero without edits, and ordinary manual formatting still uses its prior selection rules.

### Task 4: Defer automatic edits on parser rejection
**Story:** Story 3
**Type:** negative-path
**Dependencies:** Task 3
**Files:** `src/conductor/scripts/format.mjs`, `src/conductor/test/format-script.test.ts`

**Steps:**
1. Add failing scoped tests for the assertions below using the listed test files. Confirm RED with scoped-run.
2. In BUILD write mode compute the entire candidate output in memory before the first write. A parser rejection defers all corrections as a successful no-op. BUILD read-only mode must return nonzero and name invalid input. Preserve nonzero infrastructure and write failures, manual behavior and existing guard recovery. Exercise both file orders.
3. Verify GREEN with scoped-run and commit "Defer automatic edits on parser rejection".

**Done when:**
- [test] Local Git process tests comparing original bytes and return codes across preparation and read-only validation must show that neither file changes and the mandatory formatting check fails naming the invalid file.
- [test] With the invalid file processed first, preparation still exits successfully with no writes and the read-only check exits nonzero.

### Task 5: Adopt independent diagnostics and retain retry policy
**Story:** Story 4
**Story:** Story 5
**Type:** happy-path
**Dependencies:** Task 2
**Files:** `src/conductor/test/engine/build-command.test.ts`, `.ai-conductor/config.yml`, `src/conductor/test/acceptance/full-suite-verification-gate.acceptance.test.ts`, `src/conductor/test/self-host-verification-entries.test.ts`

**Steps:**
1. Add failing scoped tests for the assertions below using the listed test files. Confirm RED with scoped-run.
2. Replace the local pre_check chain with three separate src/conductor entries for npm run format:check --silent, npm run typecheck --silent and npm run typecheck:test --silent. Set pre_check_report_all true and update exact acceptance configuration expectations. Keep aggregate and changed_command unchanged. This task checks existing serial reporting before guarded formatting is activated. Seed the mixed fixture without preparation and use a real tiny local TypeScript project for type failures. Task 6 adds preparation to this same fixture.
3. Using loaded local commands and the bounded fixture, put invalid syntax after an otherwise correctable file. Capture actual format check failure and control both type exits independently. Assert unchanged HEAD. Inspect the retry reason including position, full command and output category for each failed stage.
4. Vary the same fixture with valid formatting and production typing but failed test typing. Inspect one-based positions and exclude successful commands from the reason.
5. Run a bounded Conductor retry with a canonically formatted file and a failing production type command. Capture step_retry and provider calls before the next allowed BUILD. Assert no build_review before repair. Also cover the exhausted route retaining the type failure and blocking review.
6. Use a passing configured pre-check, stop before aggregate execution and inspect verifier evidence and remaining suite obligation. Retain ordered aggregate entry checks and changed-mode checks.
7. Verify GREEN with scoped-run and commit "Adopt independent diagnostics and retain retry policy".

**Done when:**
- [test] The configured completion probe with parser rejection and two failed type commands must show that one failure reason names formatting and both type commands in order.
- [test] The configured completion probe with only entry three failing must show that the reason names only the failed test type command.
- [test] The bounded retry fixture with genuine local type mismatch and a controlled exhausted variant must show that BUILD retries with the type failure and completion stays blocked.
- [test] The successful completion fixture and committed project config loader must show that no aggregate proof is issued and the suite remains required.

### Task 6: Adopt guarded formatting in this repository
**Story:** Story 2
**Type:** happy-path
**Dependencies:** Task 4, Task 5
**Files:** `.ai-conductor/config.yml`, `src/conductor/test/engine/build-command.test.ts`, `src/conductor/test/self-host-verification-entries.test.ts`, `src/conductor/test/acceptance/full-suite-verification-gate.acceptance.test.ts`, `docs/guides/self-hosting.md`, `src/conductor/test/engine/build-command-scope.test.ts`

**Steps:**
1. Add failing scoped tests for the assertions below using the listed test files. Confirm RED with scoped-run.
2. Add a project steps entry format-before-build at before_build_pre_check using cd src/conductor && npm run format --silent -- --build with commit true. Append -- --build only to the format:check pre_check entry from Task 5. Preserve commands and changed_command. Update the exact project-config acceptance expectation without weakening aggregate assertions. Exercise loaded config via prepareBuildExitFixture on normal, no-work and exhausted routes with a real local formatter, controlled static type commands and local Git. Document correction, parse deferral and guard recovery.
3. Exercise the actual configured formatter through runBuildCommands with the real saved child parent and a divergent default reference. Use two noncanonical files, one inherited and one changed. Inspect the final tree and commit path set and verify stable repeat execution. Retain existing mixed-scope refusal and guard tests.
4. Adapt the Task 5 mixed-error fixture to the enabled preparation path. Require unchanged bytes, no retained guard and all independent diagnostics. Exercise the production type failure after a successful correction, preserving retry behavior.
5. Verify GREEN with scoped-run and commit "Adopt guarded formatting in this repository".

**Done when:**
- [test] Conductor completion with project configuration and a local Git fixture counting correction commits, final checked SHA, subsequent dispatches and operator stops on both routes must show that the corrections commit once before the final check with no manual formatting, retry or halt.
- [test] A stacked local Git command integration test comparing inherited bytes, child bytes, committed paths and clean repeat must show that the inherited file remains untouched and only the changed file is formatted and committed.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
|---|---|---|---|
| Story 1 happy: Given a feature or stacked child with guarded commands, when BUILD validates it, then each command and static check receives the same verified feature base or active parent commit. | 1 | [test] Conductor guarded completion tests for ordinary and stacked scopes with a deliberately wrong inherited variable, plus tests of both static report modes must show that each command and static check receives the same verified feature base or active parent commit. | diff-local |
| Story 1 negative: Given an unavailable parent or a changed comparison at unchanged HEAD, when BUILD probes completion, then stale success cannot authorize completion and no command runs with an unverified base. | 2 | [test] Conductor completion tests that change or lose a child parent after a pass, inject drift during a pass and count launches on an identical repeat must show that stale success cannot authorize completion and no command runs with an unverified base. | diff-local |
| Story 2 happy: Given eligible formatting-only changes on either completion route, when BUILD reaches validation, then the corrections commit once before the final check with no manual formatting, retry or halt. | 6 | [test] Conductor completion with project configuration and a local Git fixture counting correction commits, final checked SHA, subsequent dispatches and operator stops on both routes must show that the corrections commit once before the final check with no manual formatting, retry or halt. | diff-local |
| Story 2 negative: Given a stacked child with an inherited noncanonical file and a changed eligible file, when formatting runs, then the inherited file remains untouched and only the changed file is formatted and committed. | 6 | [test] A stacked local Git command integration test comparing inherited bytes, child bytes, committed paths and clean repeat must show that the inherited file remains untouched and only the changed file is formatted and committed. | diff-local |
| Story 4 happy: Given syntax and both type failures, when this project runs its pre-check, then one failure reason names formatting and both type commands in order. | 5 | [test] The configured completion probe with parser rejection and two failed type commands must show that one failure reason names formatting and both type commands in order. | diff-local |
| Story 4 negative: Given only a test type failure, when the checks finish, then the reason names only the failed test type command. | 5 | [test] The configured completion probe with only entry three failing must show that the reason names only the failed test type command. | diff-local |
| Story 5 happy: Given a production type error and remaining attempts, when the pre-check fails, then BUILD retries with the type failure and completion stays blocked. | 5 | [test] The bounded retry fixture with genuine local type mismatch and a controlled exhausted variant must show that BUILD retries with the type failure and completion stays blocked. | diff-local |
| Story 5 negative: Given passing static checks alone, when BUILD completes, then no aggregate proof is issued and the suite remains required. | 5 | [test] The successful completion fixture and committed project config loader must show that no aggregate proof is issued and the suite remains required. | diff-local |
| Story 3 happy: Given parseable changed files, when automatic preparation succeeds, then the eligible corrections pass the matching read-only check. | 3 | [test] Local Git formatter process tests covering parent-only changes, a child file with whitespace, ignored paths, untracked files and a missing or forged base must show that the eligible corrections pass the matching read-only check. | diff-local |
| Story 3 negative: Given a valid noncanonical file followed by invalid syntax, when preparation runs, then neither file changes and the mandatory formatting check fails naming the invalid file. | 4 | [test] Local Git process tests comparing original bytes and return codes across preparation and read-only validation must show that neither file changes and the mandatory formatting check fails naming the invalid file. | diff-local |
