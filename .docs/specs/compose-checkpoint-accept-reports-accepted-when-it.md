# PRD: Trustworthy Composer checkpoint acceptance

**Date:** 2026-12-13
**Status:** Approved

## Problem / Background

An operator can receive confirmation that a step was accepted even when Composer saved no approval for that step. The operator may continue until delivery reveals the gap. The earlier incident in #3326 required two rounds of history rewriting. Acceptance of work already saved with another step now works, but the result can still mislead when work is missing or cannot be identified.

## Goals & Non-Goals

An operator can trust the acceptance result immediately. Changing how publication progress is reported is outside this work.

## Users / Personas

Operators saving or resuming a specification need to know whether they can proceed.

## Functional Requirements

- **FR-1:** Confirm acceptance of an artifact-bearing step only when the current work for that step has a matching new or existing approval.
- **FR-2:** When the step has no eligible work, refuse acceptance and tell the operator which step received no approval and why.
- **FR-3:** When the branch changes cannot be determined, refuse acceptance and explain the failure even if some local edits are visible.
- **FR-4:** An identical retry of an accepted step confirms acceptance without another commit.

## Non-Functional Requirements

A refusal preserves local work and prior approvals. A failed request cannot appear as an acceptance in the saved history.

## Acceptance Criteria / Success Metrics

For every exercised request, the reported acceptance agrees with the saved approval. Both absent work and unavailable evidence have specific explanations. A repeated valid request adds zero commits.

## Scope

### In Scope

Acceptance reporting for steps whose artifacts require recorded approval, including work already saved on the branch.

### Out of Scope

Publication status, draft saves, delivery checks and changes to which artifacts require approval.

## Key Decisions & Rationale

A partial view of the work cannot justify a complete approval. The operator must be able to correct the problem and retry with the same local work.

## Dependencies

Existing Composer approval and retry guarantees.

## Open Questions

None.
