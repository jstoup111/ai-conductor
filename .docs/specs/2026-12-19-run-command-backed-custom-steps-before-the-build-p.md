# PRD: Project automation before BUILD validation

**Date:** 2026-12-19
**Status:** Approved

## Problem / Background
Deterministic defects can consume another builder attempt or require manual cleanup. A project cannot request its own automatic correction immediately before BUILD validation without involving a model.

## Goals & Non-Goals
Let maintainers automate bounded work before validation and keep reviewers able to inspect changes. Selecting a particular formatter and aggregating diagnostics are separate projects.

## Users / Personas
Maintainers choose trusted automation. Operators diagnose failed runs. Reviewers check the resulting change.

## Functional Requirements
- **FR-1:** A maintainer can opt into named project commands without selecting a skill or model. Invalid declarations give an actionable error and existing projects retain their behavior.
- **FR-2:** Eligible builds run the commands in declaration order immediately before the configured pre-check, including when retries are exhausted. Earlier completion requirements remain in force.
- **FR-3:** Commands run without a model, have a time limit and stop on failure. A failure blocks advancement and follows existing BUILD retry or halt rules.
- **FR-4:** By default edits prevent completion. With explicit permission, successful changes become a reviewable commit. Unchanged output creates no commit.
- **FR-5:** Only regular tracked files already changed by this feature or active child relative to its parent qualify. Any other visible edit, protected content or uncertain scope prevents the whole commit.
- **FR-6:** Validation checks the resulting revision, including after an automatic commit. A genuine failure continues to block completion. A repeat evaluation of an already successful revision in the same run avoids duplicate work.
- **FR-7:** Operators can identify each command outcome, failure reason and any commit it produced through existing run reporting.

## Non-Functional Requirements
Respect repository protections and stacked build coordination. Limit diagnostic output. Preserve aggregate validation ownership.

## Acceptance Criteria / Success Metrics
An eligible correction reaches validation without a new builder attempt. A mixed eligible and unrelated edit produces zero automatic commits. Both completion routes refuse failed validation.

## Scope
### In Scope
Project-defined automation at the single pre-check boundary, for ordinary and stacked builds.
### Out of Scope
Other lifecycle points, project adoption and changes to validation criteria.

## Key Decisions & Rationale
Restrict edits to existing feature work so an automatic correction cannot introduce unrelated files.

## Dependencies
Existing BUILD eligibility checks, project validation and repository commit protections.

## Open Questions
None.
