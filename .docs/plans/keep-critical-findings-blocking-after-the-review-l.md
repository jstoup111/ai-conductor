# Implementation Plan: Post-limit review severity

**Date:** 2026-12-19
**Design:** Technical track, #3749, approved amendments listed below
**Stories:** .docs/stories/keep-critical-findings-blocking-after-the-review-l.md
**Conflict check:** skipped (Tier S)

## Summary

Keep critical findings eligible to block past the lap cap by default. Preserve the ordinary threshold and the existing recurrence rules.

## Technical Approach

Follow the existing post-judgement lap policy. Resolve once per rubric and stamp the post-limit floor at join. Replay uses the saved floor. Task 1 owns configuration admission, Task 2 covers internal classification and Task 3 owns runner, reporting and adjudication integration. Tests use local fixtures and fake external boundaries. No new event or reporting channel.

## Prerequisites

Existing lap counters and severity comparisons on main. Verified 100% in build-review-blocking-laps.ts and build-review-aggregate.ts. No pending assumptions.

## Tasks
### Task 1: Resolve post-limit severity for both rubric catalogs
**Story:** Story 1 (happy and negative paths)
**Type:** happy-path

**Steps:**
1. Add RED configuration boundary tests using loadConfig and resolveBuildReviewConfig for omitted, valid and invalid overrides. Compare fingerprints with just this key varied.
2. Follow min_severity in both configuration key lists, type declarations, validators and built-in and custom resolution. Reuse parseBuildReviewSeverity and the four existing values. Default post_limit_min_severity to critical. Register both consumer paths. Keep it separate from ordinary severity and omit it alongside max_blocking_laps from buildReviewScopeDeclarationFingerprint because it changes classification after grading.
3. Document built-in and custom examples, the critical default, stricter threshold, unlimited exception and normal recurrence in the configuration reference, README and gate explanation. Check links and examples. Run scoped tests GREEN and commit the policy and documentation.

**Done when:**
- [test] loadConfig and resolveBuildReviewConfig tests cover both built-in and custom rubrics. Omission resolves to critical, explicit major resolves to major and the configuration reference documents the default and per-rubric override.
- [test] loadConfig rejects bogus, null and numeric post_limit_min_severity values for built-in and custom rubrics with the full offending field path.
- [test] Changing only post_limit_min_severity preserves the review scope declaration and rubric cache fingerprints. README and the gates guide describe how the stricter floor and recurrence work.

**Files:** src/conductor/src/types/config.ts, src/conductor/src/engine/config.ts, src/conductor/src/engine/resolved-config.ts, src/conductor/src/engine/build-review-review-frontier.ts, src/conductor/test/engine/resolved-config.test.ts, src/conductor/test/engine/config-consumer-registry.ts, README.md, docs/reference/configuration.md, docs/explanation/gates.md

**Dependencies:** none

### Task 2: Classify built-in and custom findings from the saved floor
**Story:** Story 2 (happy and negative paths)
**Type:** happy-path

**Steps:**
1. Start RED with parser and reducer tests over stamped entries for both rubric types. Compare severity at, above and below the stamped floor and use controls for legacy, unlimited and malformed cases.
2. Extend BuildReviewBlockingLapLimit with optional postLimitMinSeverity. Permit exactly the legacy shape or that shape plus a valid severity in isBlockingLapLimits. Preserve existing number and rubric validation. Use one shared comparison across deriveEffectiveBuildReviewVerdict and the custom branch of deriveComposedBuildReviewEffectiveVerdict. After confidence, coverage and ordinary severity processing, only demote on a matching stamp with severity strictly below its floor. A legacy entry without the field retains unconditional demotion. Never infer a missing severity on a new finding.
3. Keep ordinary thresholds and case settlement separate. Run scoped tests GREEN and commit the aggregate and reducer changes.

**Done when:**
- [test] Built-in and custom effective verdict tests after the limit with default critical floor and no ordinary floor leave just the fresh critical finding unresolved and classify the fresh major finding advisory.
- [test] Both reducers after the limit with ordinary minor and post-limit major leave a fresh major unresolved and a fresh minor advisory. Critical also remains unresolved.
- [test] With ordinary critical and post-limit major both reducers leave a major finding advisory under the ordinary floor after the limit.
- [test] parseBuildReviewAggregate accepts legacy limited entries that still demote critical, round-trips stamped entries and rejects unknown floor values. Both reducers preserve confidence suppression, infrastructure failure blocking and pre-limit and unlimited verdicts.

**Files:** src/conductor/src/engine/build-review-aggregate.ts, src/conductor/src/engine/build-review-effective.ts, src/conductor/test/engine/build-review-aggregate.test.ts, src/conductor/test/engine/build-review-effective.test.ts

**Dependencies:** Task 1

### Task 3: Stamp new laps and expose only true demotions
**Story:** Story 3 (happy and negative paths)
**Type:** happy-path

**Steps:**
1. Start RED at the build_review runner with two earlier blocking laps in a temporary project. Extend the blocking-lap runner fixture with deterministic fake reviewer output, real join and effective classification. Use major for the existing demotion example and add critical plus major together. Reuse the published aggregate in CLI and replay integration checks.
2. At the shared lapLimitedBuildReviewRubricsFor seam used by both joins, enrich each reached limit with the resolved built-in or custom post-limit floor. Follow buildReviewBlockingLapLimits for custom catalog lookup. Preserve child isolation, id deduplication and current-lap exclusion. In lapLimitedFindingsByRubric explicitly project rubric, limit, blockingLaps and findingIds to avoid leaking the stamp into the event. Keep only effective advisory ids unclaimed by ordinary severity. Verify the existing CLI classification against that set.
3. Extend the coordinator integration fixture for a chained residual with three applied attempts using a real effective verdict from a limited critical source. Retain ordinary semantic repeat and recurrence handling. Use injected judge responses and stop at the halt. Run scoped tests GREEN and commit runner wiring and integration tests.

**Done when:**
- [test] After two earlier blocking implementation quality laps, DefaultStepRunner joins a fresh critical and major pair under defaults with effective FAIL, only critical unresolved and only major reported as lap-limit advisory by build_review_outer_verdict and the build-review findings CLI.
- [test] For built-in and custom rubrics the runner saves postLimitMinSeverity major when overridden to major. Reloading that lap after changing the override to critical leaves its otherwise unresolved major finding blocking.
- [test] The adjudication coordinator receives a post-limit critical source under defaults and halts on the ordinary recurrence limit with remediation_semantic_repeat_halt reason recurrence-limit after three applied lineage attempts. A repeated attempted action still triggers its ordinary semantic repeat halt.
- [test] Runner tests show a major alone at the limit under defaults passes as advisory, no stamp before the limit or for unlimited rubrics, and unchanged lap counting per child. Event entries retain only rubric, blockingLaps, limit and findingIds.

**Files:** src/conductor/src/engine/step-runners.ts, src/conductor/src/engine/build-review-blocking-laps.ts, src/conductor/test/engine/build-review-blocking-lap-runner.test.ts, src/conductor/test/engine/build-review-blocking-laps.test.ts, src/conductor/test/engine/build-review-cli.test.ts, src/conductor/test/engine/build-review-adjudication-coordinator.test.ts

**Dependencies:** Task 2

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given a built-in or custom rubric, when its post-limit floor is omitted or set to major, then the resolved floor is critical or major respectively and the configuration reference documents the default and override. | 1 | "[test] loadConfig and resolveBuildReviewConfig tests cover both built-in and custom rubrics. Omission resolves to critical, explicit major resolves to major and the configuration reference documents the default and per-rubric override." | diff-local |
| Story 1 negative: Given an invalid post-limit severity on either rubric type, when loading configuration, then validation fails naming the offending field. | 1 | "[test] loadConfig rejects bogus, null and numeric post_limit_min_severity values for built-in and custom rubrics with the full offending field path." | diff-local |
| Story 2 happy: Given a built-in or custom rubric past its limit with default floors, when fresh critical and major findings are judged together, then only critical remains unresolved and major is advisory. | 2 | "[test] Built-in and custom effective verdict tests after the limit with default critical floor and no ordinary floor leave just the fresh critical finding unresolved and classify the fresh major finding advisory." | diff-local |
| Story 2 happy: Given a limited rubric with ordinary floor minor and post-limit floor major, when fresh major and minor findings are judged, then major remains unresolved and minor is advisory. | 2 | "[test] Both reducers after the limit with ordinary minor and post-limit major leave a fresh major unresolved and a fresh minor advisory. Critical also remains unresolved." | diff-local |
| Story 2 negative: Given an ordinary floor of critical and a post-limit floor of major, when a major finding arrives after the limit, then it stays advisory under the ordinary floor. | 2 | "[test] With ordinary critical and post-limit major both reducers leave a major finding advisory under the ordinary floor after the limit." | diff-local |
| Story 3 happy: Given two earlier blocking implementation quality laps, when a new lap reports fresh critical and major findings under defaults, then the effective verdict fails and only major is reported as lap-limit advisory by the verdict event and findings CLI. | 3 | "[test] After two earlier blocking implementation quality laps, DefaultStepRunner joins a fresh critical and major pair under defaults with effective FAIL, only critical unresolved and only major reported as lap-limit advisory by build_review_outer_verdict and the build-review findings CLI." | diff-local |
| Story 3 happy: Given a previously joined lap with a major post-limit floor, when the override changes to critical and the saved lap is read back, then its otherwise unresolved major finding still blocks. | 3 | "[test] For built-in and custom rubrics the runner saves postLimitMinSeverity major when overridden to major. Reloading that lap after changing the override to critical leaves its otherwise unresolved major finding blocking." | diff-local |
| Story 3 negative: Given a post-limit critical finding meeting the ordinary recurrence halt conditions under defaults, when reviewed again, then the normal recurrence halt still occurs. | 3 | "[test] The adjudication coordinator receives a post-limit critical source under defaults and halts on the ordinary recurrence limit with remediation_semantic_repeat_halt reason recurrence-limit after three applied lineage attempts. A repeated attempted action still triggers its ordinary semantic repeat halt." | diff-local |

## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-2026-10-19-build-review-finding-severity-advisory-threshold#D1 | task | task-2 | [test] Built-in and custom effective verdict tests after the limit with default critical floor and no ordinary floor leave just the fresh critical finding unresolved and classify the fresh major finding advisory. |
| adr-2026-10-19-build-review-finding-severity-advisory-threshold#D2 | no-change | none | Reviewer result versions and finding identity stay unchanged because the stamp belongs to the joined aggregate. |
| adr-2026-10-19-build-review-finding-severity-advisory-threshold#D3 | task | task-1 | [test] loadConfig and resolveBuildReviewConfig tests cover both built-in and custom rubrics. Omission resolves to critical, explicit major resolves to major and the configuration reference documents the default and per-rubric override. |
| adr-2026-10-19-build-review-finding-severity-advisory-threshold#D4 | task | task-2 | [test] Both reducers after the limit with ordinary minor and post-limit major leave a fresh major unresolved and a fresh minor advisory. Critical also remains unresolved. |
| adr-2026-10-19-build-review-finding-severity-advisory-threshold#D5 | no-change | none | Ordinary severity suppression history and PR projection retain their existing format. |
| adr-2026-10-19-build-review-finding-severity-advisory-threshold#D6 | no-change | none | Only the ordinary threshold authorizes adjudicator downgrade. |
| adr-2026-10-19-build-review-finding-severity-advisory-threshold#D7 | task | task-3 | [test] The adjudication coordinator receives a post-limit critical source under defaults and halts on the ordinary recurrence limit with remediation_semantic_repeat_halt reason recurrence-limit after three applied lineage attempts. A repeated attempted action still triggers its ordinary semantic repeat halt. |
| adr-2026-10-19-build-review-finding-severity-advisory-threshold#D8 | task | task-3 | [test] For built-in and custom rubrics the runner saves postLimitMinSeverity major when overridden to major. Reloading that lap after changing the override to critical leaves its otherwise unresolved major finding blocking. |
| adr-2026-10-19-build-review-finding-severity-advisory-threshold#D9 | task | task-3 | [test] Runner tests show a major alone at the limit under defaults passes as advisory, no stamp before the limit or for unlimited rubrics, and unchanged lap counting per child. Event entries retain only rubric, blockingLaps, limit and findingIds. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D1 | task | task-2 | [test] parseBuildReviewAggregate accepts legacy limited entries that still demote critical, round-trips stamped entries and rejects unknown floor values. Both reducers preserve confidence suppression, infrastructure failure blocking and pre-limit and unlimited verdicts. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D2 | no-change | none | The single remediate dispatch continues to own live sources. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D3 | no-change | none | Infrastructure and content actions retain their separate outcomes. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D4 | task | task-2 | [test] parseBuildReviewAggregate accepts legacy limited entries that still demote critical, round-trips stamped entries and rejects unknown floor values. Both reducers preserve confidence suppression, infrastructure failure blocking and pre-limit and unlimited verdicts. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D5 | task | task-3 | [test] The adjudication coordinator receives a post-limit critical source under defaults and halts on the ordinary recurrence limit with remediation_semantic_repeat_halt reason recurrence-limit after three applied lineage attempts. A repeated attempted action still triggers its ordinary semantic repeat halt. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D6 | no-change | none | Deferred issue filing is independent of severity classification. |
| adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D7 | task | task-3 | [test] The adjudication coordinator receives a post-limit critical source under defaults and halts on the ordinary recurrence limit with remediation_semantic_repeat_halt reason recurrence-limit after three applied lineage attempts. A repeated attempted action still triggers its ordinary semantic repeat halt. |
