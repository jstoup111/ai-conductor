# PRD: Report all independent BUILD pre-check failures

**Date:** 2026-12-19
**Status:** Approved

## Problem / Background
A failed early check can hide later failures until a second BUILD attempt. In one project a formatting failure concealed type errors in four test files.

## Goals & Non-Goals
Report all independent failures together. Preserve the behavior of dependent checks, aggregate verification and existing projects.

## Users / Personas
Project maintainers know which checks are independent. Builders and operators need the complete set of actionable failures.

## Functional Requirements
- **FR-1:** A maintainer can opt into complete reporting for independent pre-check entries. Reject invalid choices or declarations that cannot fit the reporting budget before execution.
- **FR-2:** In this mode, attempt each independent entry once in order per evaluation despite earlier failures. Preserve individual time limits and working locations.
- **FR-3:** Each full failure report identifies every failed entry in order by one-based position and complete command with failure category and a bounded excerpt of available output. A noisy entry cannot hide another.
- **FR-4:** Any failure blocks advancement at normal and exhausted completion. The builder receives the full report on retry and the operator receives it on exhaustion. All-pass results retain ordinary completion behavior.

## Non-Functional Requirements
Use a bounded report. Keep existing fail-fast defaults and aggregate execution unchanged. Never count a pre-check as aggregate proof.

## Acceptance Criteria / Success Metrics
Two failures separated by a success appear together in one evaluation. A genuine type failure alone still blocks. A project without the option sees unchanged pre-check behavior.

## Scope
### In Scope
Project-wide choice for the pre-check list and full retry and halt diagnostics.
### Out of Scope
Splitting the internals of one command, changing the compact console preview, automatic repairs, and adoption by a specific project.

## Key Decisions & Rationale
Positions distinguish duplicate commands. Full command text identifies the check without maintaining separate labels.

## Dependencies
The existing BUILD pre-check, validation and retry policies apply.

## Open Questions
None.
