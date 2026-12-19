# Implementation Plan: Report every failed independent BUILD pre-check entry

**Stories:** .docs/stories/report-every-failed-independent-build-pre-check-en.md
**Design:** adr-2026-08-01-engine-owned-scoped-test-invocation D11
**Tier:** S

## Technical Approach

Keep the existing static-check command entry shape and use the existing executor in sequence. The maintainer declares independence for the entire pre-check list. A shell chain remains one entry. The existing conductor method handles both exits and caches only success at the current revision. At 763c9e3bcd the retry event and builder hint carry the reason and the ordinary exhausted halt preserves the last pre-check miss. The daemon preview alone uses a 120-character formatRetryReason. Put the count before individual diagnostics. No changes to aggregate behavior, evidence, existing branch automation or telemetry channels.

Each task owns the named checks at the indicated layer. Use local fixtures with injected process adapters and no live providers. Prove default compatibility through existing fail-fast execution. Existing behavior already covered on main should use regression checks alongside the new option.

## Tasks

### Task 1: Accept the project choice
**Story:** Story 1
**Type:** happy-path
**Dependencies:** none
**Files:** `src/conductor/src/engine/config.ts`, `src/conductor/src/types/config.ts`, `src/conductor/test/engine/config-consumer-registry.ts`, `src/conductor/test/engine/config-test-suite-pre-check.test.ts`

**Steps:**
1. Add failing checks for S1.1 in src/conductor/test/engine/config-test-suite-pre-check.test.ts and verify RED through scoped-run.
2. Extend TestSuiteConfig and CONFIG_CONSUMER_KEY_SETS.test_suite with optional pre_check_report_all. Follow pre_check in the test config consumer registry and expose the value to the BUILD consumer without changing entry keys. Use the config loading integration fixture.
3. Verify GREEN through scoped-run on the affected tests and commit "Accept the project choice".

**Done when:**
- [test] A real config load with pre_check_report_all true accepts the boundary list of eight commands totaling 1024 UTF-8 bytes and preserves every command verbatim.
- [test] An explicit false retains the existing pre-check list shape and limits.

### Task 2: Reject invalid opt-ins
**Story:** Story 1
**Type:** negative-path
**Dependencies:** Task 1
**Files:** `src/conductor/src/engine/config.ts`, `src/conductor/test/engine/config-test-suite-pre-check.test.ts`

**Steps:**
1. Add failing checks for S1.2 in src/conductor/test/engine/config-test-suite-pre-check.test.ts and verify RED through scoped-run.
2. After validating pre_check in validateTestSuiteBlock, require a boolean if present. For true only require one to eight entries with total Buffer.byteLength of raw command strings at most 1024. Retain unknown-key, relative directory and positive-timeout validation. Cover exact boundaries and invalid declarations through the loader.
3. Verify GREEN through scoped-run on the affected tests and commit "Reject invalid opt-ins".

**Done when:**
- [test] The config loader rejects a nonboolean option, true without pre_check, nine entries or 1025 combined command bytes before running anything and names the offending setting.
- [test] A multibyte fixture exceeds the byte budget despite a shorter character count and is refused only when opted in.

### Task 3: Run independent entries serially
**Story:** Story 2
**Type:** happy-path
**Dependencies:** Task 1
**Files:** `src/conductor/src/engine/build-pre-check.ts`, `src/conductor/test/engine/build-pre-check.test.ts`

**Steps:**
1. Add failing checks for S2.1 in src/conductor/test/engine/build-pre-check.test.ts and verify RED through scoped-run.
2. In runBuildPreCheck branch only for true. Await executeFullSuite once per entry using commands: [entry], inherited working_directory, timeout_seconds and runner. Keep original positions and discard successful output. Retain failures for formatting, returning null only if all passed. Inject the runner and use controlled promises for execution order.
3. Verify GREEN through scoped-run on the affected tests and commit "Run independent entries serially".

**Done when:**
- [test] The runBuildPreCheck adapter sees three opted-in entries run exactly once in order with no overlap after a first nonzero exit and with their configured directories and timeouts.
- [test] An omitted directory or timeout inherits the suite value through the existing executor.

### Task 4: Retain launch and timeout failures
**Story:** Story 2
**Type:** negative-path
**Dependencies:** Task 3
**Files:** `src/conductor/src/engine/build-pre-check.ts`, `src/conductor/test/engine/build-pre-check.test.ts`

**Steps:**
1. Add failing checks for S2.2 in src/conductor/test/engine/build-pre-check.test.ts and verify RED through scoped-run.
2. Use executor reason categories including timeout, signal, internal_error and unlaunchable. Convert thrown entry setup failures such as a missing directory into bounded unavailable diagnostics at the real position. Continue only with the next configured independent entry. Use deterministic runner failures and local fixture directories.
3. Verify GREEN through scoped-run on the affected tests and commit "Retain launch and timeout failures".

**Done when:**
- [test] For timeout and launch failure, runBuildPreCheck retains the failure category and calls the runner for the next independent entry.
- [test] An invalid contained-directory resolution records the offending stage as unavailable without running that stage or skipping the following valid one.

### Task 5: Keep fail-fast as the default
**Story:** Story 2
**Type:** negative-path
**Dependencies:** Task 3
**Files:** `src/conductor/src/engine/build-pre-check.ts`, `src/conductor/test/engine/build-pre-check.test.ts`

**Steps:**
1. Add failing checks for S2.3 in src/conductor/test/engine/build-pre-check.test.ts and verify RED through scoped-run.
2. Keep the existing whole-list executor invocation and outputTail formatting on the default path. Use the same injected runner to prove the aggregate executor still stops at first failure. Exercise absent and false, and a true opt-in alongside aggregate commands. Preserve original aggregate implementation.
3. Verify GREEN through scoped-run on the affected tests and commit "Keep fail-fast as the default".

**Done when:**
- [test] The default runBuildPreCheck and aggregate executeFullSuite each stop on first failure with no later runner call, even when the aggregate project enables complete pre-check reporting.
- [test] Absent and false options retain the existing single-failure reason text byte for byte.

### Task 6: Render all failed identities
**Story:** Story 3
**Type:** happy-path
**Dependencies:** Task 3, Task 4
**Files:** `src/conductor/src/engine/build-pre-check.ts`, `src/conductor/test/engine/build-pre-check.test.ts`

**Steps:**
1. Add failing checks for S3.1 in src/conductor/test/engine/build-pre-check.test.ts and verify RED through scoped-run.
2. Build a reason starting with BUILD_PRE_CHECK_FAILED_PREFIX and failure count, then one record per failure ordered by original index. Use one-based position, full raw command, category and a per-entry output tail. Preserve duplicate commands. Exercise mixed results through runBuildPreCheck.
3. Verify GREEN through scoped-run on the affected tests and commit "Render all failed identities".

**Done when:**
- [test] For matching commands at positions 1 and 3 separated by a pass, runBuildPreCheck lists only 1 and 3 in order with full command text, each failure category and each available output tail.
- [test] The reason begins with the existing failure prefix and a two-failure count, and does not contain the passing output.

### Task 7: Bound each failure record
**Story:** Story 3
**Type:** negative-path
**Dependencies:** Task 6
**Files:** `src/conductor/src/engine/build-pre-check.ts`, `src/conductor/test/engine/build-pre-check.test.ts`

**Steps:**
1. Add failing checks for S3.2 in src/conductor/test/engine/build-pre-check.test.ts and verify RED through scoped-run.
2. Use a fixed header under 64 UTF-8 bytes. Apart from command text, cap framing and closed category vocabulary together at 64 bytes per entry. Take up to the last 40 nonblank combined output lines and 256 UTF-8 bytes per tail, including truncation indicator, dropping only whole code points. Total upper bound 64 + 1024 + 8 times 320 = 3648 bytes. Test maximum declarations and both Unicode and empty output through the public pre-check function.
3. Verify GREEN through scoped-run on the affected tests and commit "Bound each failure record".

**Done when:**
- [test] With eight failures, 1024 combined command bytes and excessive multibyte output, runBuildPreCheck returns at most 4096 UTF-8 bytes including every position, uncut command and failure category.
- [test] A long first tail cannot crowd out later tails. Valid Unicode remains intact. Empty output still identifies the failure.

### Task 8: Reuse a successful verdict
**Story:** Story 4
**Type:** happy-path
**Dependencies:** Task 3
**Files:** `src/conductor/src/engine/build-pre-check.ts`, `src/conductor/test/engine/build-pre-check.test.ts`

**Steps:**
1. Add failing checks for S4.1 in src/conductor/test/engine/build-pre-check.test.ts and verify RED through scoped-run.
2. Exercise Conductor completion with the injected command boundary in the existing clean fixture. Return null only after the entire enabled sequence passed. Keep existing HEAD cache ownership in Conductor and avoid suite proof writes. Confirm unchanged and moved revisions.
3. Verify GREEN through scoped-run on the affected tests and commit "Reuse a successful verdict".

**Done when:**
- [test] A bounded Conductor completion fixture passes all opted-in entries, then succeeds again at unchanged HEAD with no further runner calls and no aggregate evidence.
- [test] A changed HEAD triggers fresh static evaluation.

### Task 9: Carry failures to retry and exhaustion
**Story:** Story 4
**Type:** negative-path
**Dependencies:** Task 5, Task 7, Task 8
**Files:** `src/conductor/src/engine/build-pre-check.ts`, `src/conductor/test/engine/conductor-build-escape-pre-check.test.ts`

**Steps:**
1. Add failing checks for S4.2 in src/conductor/test/engine/conductor-build-escape-pre-check.test.ts and verify RED through scoped-run.
2. Exercise both pre-check routes with bounded Conductor fixtures and finite attempts. Follow the existing escape test setup. Assert persisted step_retry reason, buildRetryHint, failed re-evaluation and exhaustion HALT for multiple failures and a sole type failure. Preserve the miss prefix used by isNoTaskProgressBuildStall and existing gate priority. Stop before unrelated steps.
3. Verify GREEN through scoped-run on the affected tests and commit "Carry failures to retry and exhaustion".

**Done when:**
- [test] For both multiple failures and a lone type failure, Conductor refuses advancement. On retry the persisted step_retry and builder hint carry the full reason. On exhaustion the HALT contains that same complete reason.
- [test] No successful verdict is cached for a failure, no build_review dispatch occurs while failing and no aggregate proof is written.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
|---|---|---|---|
| Story 1 happy: Given an independent pre-check list, when complete reporting is enabled, then the project accepts the list with its command text intact. | 1 | A real config load with pre_check_report_all true accepts the boundary list of eight commands totaling 1024 UTF-8 bytes and preserves every command verbatim. | diff-local |
| Story 1 negative: Given a malformed opt-in or a missing or oversized list, when loading the project, then validation rejects it before execution with a reason naming the setting. | 2 | The config loader rejects a nonboolean option, true without pre_check, nine entries or 1025 combined command bytes before running anything and names the offending setting. | diff-local |
| Story 2 happy: Given three opted-in entries with a first failure, when evaluated, then all three run once serially in declaration order with their own directories and time limits. | 3 | The runBuildPreCheck adapter sees three opted-in entries run exactly once in order with no overlap after a first nonzero exit and with their configured directories and timeouts. | diff-local |
| Story 2 negative: Given a timed-out or unlaunchable entry, when evaluated in complete mode, then its failure is retained and the next independent entry is attempted. | 4 | For timeout and launch failure, runBuildPreCheck retains the failure category and calls the runner for the next independent entry. | diff-local |
| Story 2 negative: Given a default pre-check or aggregate list, when an entry fails, then execution stops at the first failure. | 5 | The default runBuildPreCheck and aggregate executeFullSuite each stop on first failure with no later runner call, even when the aggregate project enables complete pre-check reporting. | diff-local |
| Story 3 happy: Given two failed entries with identical commands separated by a success, when reported together, then the report lists only the failures in order with distinct one-based positions, full commands, categories and available output tails. | 6 | For matching commands at positions 1 and 3 separated by a pass, runBuildPreCheck lists only 1 and 3 in order with full command text, each failure category and each available output tail. | diff-local |
| Story 3 negative: Given the maximum accepted list and excessive output, when every stage fails, then the reason stays within 4096 UTF-8 bytes and retains every position, complete command and failure category. | 7 | With eight failures, 1024 combined command bytes and excessive multibyte output, runBuildPreCheck returns at most 4096 UTF-8 bytes including every position, uncut command and failure category. | diff-local |
| Story 4 happy: Given all entries passing in complete mode, when BUILD rechecks the same revision, then completion succeeds without re-execution or aggregate proof. | 8 | A bounded Conductor completion fixture passes all opted-in entries, then succeeds again at unchanged HEAD with no further runner calls and no aggregate evidence. | diff-local |
| Story 4 negative: Given multiple failed checks or a lone type failure, when BUILD retries or exhausts its attempts, then advancement is blocked and the full reason reaches the retry event and builder hint on retry or the halt on exhaustion. | 9 | For both multiple failures and a lone type failure, Conductor refuses advancement. On retry the persisted step_retry and builder hint carry the full reason. On exhaustion the HALT contains that same complete reason. | diff-local |
