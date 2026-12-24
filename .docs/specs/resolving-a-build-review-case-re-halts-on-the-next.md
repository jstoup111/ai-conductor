# PRD: Make progress after resolving review cases

**Date:** 2026-12-24
**Status:** Approved

## Problem / Background

On November 20, operators encountered 12 repeat, regression or recurrence-limit stops across five features. In one instance review stopped on another case a minute after resolution, without a repair in between. Newly eligible narrower repairs still compete with unresolved repeats.

## Goals & Non-Goals

Show all blocking repeats together, explain progress and let eligible work run after clearance. No extra retries or cross-feature scheduling.

## Users / Personas

An operator resolving review findings needs to predict the effect of resuming a feature.

## Functional Requirements

- **FR-1:** Show every blocking repeat in the current review together, with its reason and recovery action, excluding already settled cases.
- **FR-2:** For each blocker, explain whether resolving it and clearing review would send work to BUILD or leave another obstacle, including when no repair remains.
- **FR-3:** After resolution and clearance, dispatch independent eligible repairs before another repeat stop while retaining unrelated unresolved cases and all retry limits.
- **FR-4:** Once all cases are resolved, advance without another repeat stop for that review while continuing to enforce other gates.

## Non-Functional Requirements

A restart must preserve decisions and never duplicate a charge or authorize a second attempt.

## Acceptance Criteria / Success Metrics

For two blocking repeats and one independent repair, show both blockers on the first stop and run the repair after one resolution and clearance. With no independent work, identify what still blocks progress. No stale decision grants permission.

## Scope

In scope are build review repeats, regressions and exhausted recurrences in one review. Other gates and changes to operator retry authority are out of scope.

## Key Decisions & Rationale

The operator selected independent progress so that a separate blocked case cannot strand an admitted repair.

## Dependencies

Existing review decisions, attempt limits and operator authorization remain binding.

## Open Questions

Architecture review determines how to preserve the remaining stops across interruption and validate that a repair is independent.
