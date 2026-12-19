# Explain unexpected supervisor exits

**Status:** Approved

## Problem and background
On November 22 a supervisor stopped with code 1. The operator restarted it, but no surviving record explained the outage.

## Goals and non-goals
Preserve the cause of a running supervisor failure before the process ends. Recovery, automatic restart and diagnosing the historical incident are outside scope.

## Users
Operators managing unattended builds need to decide whether a failure is likely to recur.

## Functional requirements
- FR-1: Before a running supervisor terminates with a failure, record its fatal condition or error message and available stack in both event history and the daemon log, including failures during restart.
- FR-2: Give uncaught exceptions and unhandled rejections the same protection, preserving failure semantics and recording the original cause once.
- FR-3: When the exit witness runs, associate its observation with the corresponding recorded failure. Never link an ambiguous or unrelated failure.
- FR-4: Show the most recent recorded supervisor failure and its time in daemon status, even after restart, clearly separated from current health.
- FR-5: Preserve clean shutdowns and existing external death diagnosis. When evidence is unavailable, never invent an explanation or mask the failure.

## Non-functional requirements
Bound diagnostic output, protect secrets and keep each available destination useful independently.

## Acceptance criteria
For explicit failure, uncaught error and rejected promise, an operator can match the reason across history, log, available witness and status without a live process. A successful restart retains historical context without reporting a new crash.

## Scope and decisions
From lock acquisition through release. The operator waived all three #3763 outcomes for earlier launch failures on December 19 because a competing launch must leave the active owner's evidence alone. Preserve startup diagnostics. A process killed externally without the opportunity to report remains subject to retrospective diagnosis.

## Dependencies
Existing daemon event history, log, exit witness and status facilities.

## Open questions
None.
