# PRD: Tell operators what a checkpoint saved

**Date:** 2026-12-13
**Status:** Approved

## Problem / Background

During #3326 the spec branch reached the remote, but draft publication failed. The operator saw only a refusal and could not tell whether to repeat the work or retry publication.

## Goals & Non-Goals

The operator can determine what was saved from one checkpoint result. This work leaves approval, ownership and publication policy unchanged.

## Users / Personas

Spec authors retrying an interrupted save need to know whether another machine can reach their work and whether reviewers can see the latest draft.

## Functional Requirements

- **FR-1:** After a successful push, identify the pushed branch and any draft creation or refresh that failed, retaining the cause. A failed refresh remains a warning. A later failure must preserve any confirmed PR success.
- **FR-2:** When there is nothing new to publish, report that fact and exit successfully. An unchanged retry must still finish any outstanding publication without duplicating work.
- **FR-3:** On failure before or during the push, report that this attempt saved nothing remotely and retain the reason and any existing recovery guidance.

## Non-Functional Requirements

Keep failed attempts retryable without weakening publication safeguards.

## Acceptance Criteria / Success Metrics

Operators can distinguish a failed push, a pushed branch without a completed draft update, a completed draft followed by a later failure, and an unchanged successful checkpoint from the reported results alone.

## Scope

### In Scope

Explicit checkpoint results, including errors, warnings and clean retries.

### Out of Scope

Changes to acceptance decisions, automatic session transitions, remote access or final delivery.

## Key Decisions & Rationale

Report confirmed progress separately for the branch and the draft. An unchanged local copy alone cannot prove that a previous publication succeeded.

## Dependencies

Existing branch publication and draft pull request service.

## Open Questions

None.
