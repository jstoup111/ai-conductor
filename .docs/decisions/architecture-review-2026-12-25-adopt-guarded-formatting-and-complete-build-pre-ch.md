# Architecture Review: Guarded formatting

**Date:** 2026-12-25
**Mode:** Medium, lightweight
**Verdict:** APPROVED

## Feasibility
Verified 99% at 6373f41d76. FR-1 uses resolveBuildCommandScope and the explicit environment option of executeFullSuite. FR-2 uses both existing exits through buildPreCheckMissReason. FR-3 needs a local preparation mode because format.mjs writes during iteration. FR-4 and FR-5 use the serial report-all branch of runBuildPreCheck and existing retry policy. The sequence diagram reflects these boundaries. No load-bearing assumptions remain.

## Alignment
Keep adr-2026-12-19-command-backed-build-steps unchanged. D2 already scopes successful reuse to final HEAD and active child. D3 freezes the comparison before writing. Supply that verified commit as input to each project command and its static checks. Keep D1 declaration keys, D4 write exclusion and D5 immediate stop on failed commands. An unparseable candidate defers the entire optional correction as an unchanged result. Its mandatory read-only check reports the syntax error. Keep August 1 scoped verification D11 and November 7 formatter policy including aggregate and manual behavior. No new storage, network calls or external dependencies. Existing command outcomes and retry events carry diagnostics. The comparison commit is execution input, with no parallel reporting channel.

## Wiring Surface
| Production caller | Integration |
|---|---|
| Conductor.buildPreCheckMissReason | Resolve base after guard inspection before cache, compare at execution and validation boundaries, key successful validation by revision, child and base |
| runBuildCommands and runBuildPreCheck | Pass AI_CONDUCTOR_BUILD_BASE via executeFullSuite environment for each command and both static reporting modes |
| Local project configuration | Invoke format.mjs through npm in dedicated preparation and checking modes and run two independent type checks |

## Risks
Reusing a stale parent could broaden edits. Require exact comparison commits including stacked parent, avoid a second merge-base calculation and recheck before caching. Reject missing context in dedicated modes. Keep guard recovery for unexpected write failures. Restrict repository adoption to local configuration, tools and guidance. Shared command behavior is consumer-facing, provider-neutral and requires no skill registration.

## ADRs Created
None. The existing command decision owns scope and execution.
