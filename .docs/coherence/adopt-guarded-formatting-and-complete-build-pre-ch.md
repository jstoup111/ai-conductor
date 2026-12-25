# Coherence: Guarded formatting and complete diagnostics

Verified 99% by comparing the five product requirements, accepted stories, scope ownership, task assertions and source entry points. The parent selection feeds both validation modes. Preflight deferral leaves the input available for mandatory diagnosis. Independent failures still consume the existing retry policy. No decision record changes.

| Row class | Cited id(s) | Counterpart id(s) | Verdict | Notes |
|---|---|---|---|---|
| outcome | outcome-1 | story-2 | covered | A BUILD attempt whose only defect is non-canonical formatting never halts `needs-human` and never spends a build retry. |
| outcome | outcome-2 | story-2 | covered | An operator is never required to run the formatter by hand to resume a feature. |
| outcome | outcome-3 | story-4 | covered | When the pre-check fails, the reported reason names every failing stage (format, typecheck, test typecheck), not only the first. |
| outcome | outcome-4 | story-5 | covered | A build with a genuine typecheck failure still fails the pre-check and routes back to BUILD. |
| fr | fr-1 | story-1 | covered | Use the verified comparison |
| fr | fr-2 | story-2 | covered | Correct formatting before validation |
| fr | fr-3 | story-3 | covered | Prepare safely |
| fr | fr-4 | story-4 | covered | Report independent failures |
| fr | fr-5 | story-5 | covered | Keep the verification boundary |
| story | story-1 | task-1, task-2 | covered | Use the verified comparison |
| story | story-2 | task-3, task-4 | covered | Correct formatting before validation |
| story | story-3 | task-6 | covered | Prepare safely |
| story | story-4 | task-5 | covered | Report independent failures |
| story | story-5 | task-5 | covered | Keep the verification boundary |
| task | task-1 | story-1 | covered | Deliver verified comparison context |
| task | task-2 | story-1 | covered | Fence stale comparisons |
| task | task-3 | story-2 | covered | Adopt guarded formatting in this repository |
| task | task-4 | story-2 | covered | Protect inherited bytes across automatic correction |
| task | task-5 | story-4, story-5 | covered | Adopt independent diagnostics and retain retry policy |
| task | task-6 | story-3 | covered | Select only owned formatter candidates |

| Row class | Criterion | Task | Verdict | Quote | Disposition |
|---|---|---|---|---|---|
| criterion | Story 1 happy: Given a feature or stacked child with guarded commands, when BUILD validates it, then each command and static check receives the same verified feature base or active parent commit. | task-1 | covered | [test] Conductor guarded completion tests for ordinary and stacked scopes with a deliberately wrong inherited variable, plus tests of both static report modes must show that each command and static check receives the same verified feature base or active parent commit. | diff-local |
| criterion | Story 1 negative: Given an unavailable parent or a changed comparison at unchanged HEAD, when BUILD probes completion, then stale success cannot authorize completion and no command runs with an unverified base. | task-2 | covered | [test] Conductor completion tests that change or lose a child parent after a pass, inject drift during a pass and count launches on an identical repeat must show that stale success cannot authorize completion and no command runs with an unverified base. | diff-local |
| criterion | Story 2 happy: Given eligible formatting-only changes on either completion route, when BUILD reaches validation, then the corrections commit once before the final check with no manual formatting, retry or halt. | task-3 | covered | [test] Conductor completion with project configuration and a local Git fixture counting correction commits, final checked SHA, subsequent dispatches and operator stops on both routes must show that the corrections commit once before the final check with no manual formatting, retry or halt. | diff-local |
| criterion | Story 2 negative: Given a stacked child with an inherited noncanonical file and a changed eligible file, when formatting runs, then the inherited file remains untouched and only the changed file is formatted and committed. | task-4 | covered | [test] A stacked local Git command integration test comparing inherited bytes, child bytes, committed paths and clean repeat must show that the inherited file remains untouched and only the changed file is formatted and committed. | diff-local |
| criterion | Story 4 happy: Given syntax and both type failures, when this project runs its pre-check, then one failure reason names formatting and both type commands in order. | task-5 | covered | [test] The configured completion probe with parser rejection and two failed type commands must show that one failure reason names formatting and both type commands in order. | diff-local |
| criterion | Story 4 negative: Given only a test type failure, when the checks finish, then the reason names only the failed test type command. | task-5 | covered | [test] The configured completion probe with only entry three failing must show that the reason names only the failed test type command. | diff-local |
| criterion | Story 5 happy: Given a production type error and remaining attempts, when the pre-check fails, then BUILD retries with the type failure and completion stays blocked. | task-5 | covered | [test] The bounded retry fixture with genuine local type mismatch and a controlled exhausted variant must show that BUILD retries with the type failure and completion stays blocked. | diff-local |
| criterion | Story 5 negative: Given passing static checks alone, when BUILD completes, then no aggregate proof is issued and the suite remains required. | task-5 | covered | [test] The successful completion fixture and committed project config loader must show that no aggregate proof is issued and the suite remains required. | diff-local |
| criterion | Story 3 happy: Given parseable changed files, when automatic preparation succeeds, then the eligible corrections pass the matching read-only check. | task-6 | covered | [test] Local Git formatter process tests covering parent-only changes, a child file with whitespace, ignored paths, untracked files and a missing or forged base must show that the eligible corrections pass the matching read-only check. | diff-local |
| criterion | Story 3 negative: Given a valid noncanonical file followed by invalid syntax, when preparation runs, then neither file changes and the mandatory formatting check fails naming the invalid file. | task-6 | covered | [test] Local Git process tests comparing original bytes and return codes across preparation and read-only validation must show that neither file changes and the mandatory formatting check fails naming the invalid file. | diff-local |
