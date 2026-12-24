# PRD: Try one task recovery safely

**Date:** 2026-12-24
**Status:** Approved

## Problem / Background

In #3547 a completed repair appeared pending after rebase. Recovering took three failed attempts and about fifteen minutes. A passing test still lacked the required coverage declaration.

## Goals & Non-Goals

Give operators a safe answer about one proposed correction and prevent repeated application. Leave proof authoring and post-rebase accounting outside this feature.

## Users / Personas

The local operator responsible for a halted build needs an actionable refusal or verified recovery.

## Functional Requirements

- FR-1: An authorized operator can try one specific task-record correction per completed-build evidence halt after rebase against the owning verifier in isolation. No restart or alternate proposal replenishes the attempt.
- FR-2: Refused and interrupted trials identify the failed or incomplete check without changing live tasks, branches, approvals or external systems. Missing proof, outstanding judgement and required human decisions remain unresolved.
- FR-3: Only the preauthorized correction that passed may take effect once. A changed revision or relevant evidence invalidates it.
- FR-4: The original gate must verify the corrected live state before normal resume is permitted. A failed or uncertain check keeps the halt.
- FR-5: The operator can inspect the attempt, evidence, refusal or interruption and live gate outcome in ordinary feature history.

## Non-Functional Requirements

Recovery stays local and bounded to one task. Repeated requests cannot silently double the work.

## Acceptance Criteria / Success Metrics

Replay the incident with the missing declaration and report that defect without altering the task. With complete proof and the same required approvals, a fresh halt permits one correction and records whether verification succeeded. Restart at each boundary without any second application.

## Scope

### In Scope

Record corrections using evidence already committed for the feature.

### Out of Scope

Test or branch edits, proof creation, coverage or scope waivers, automatic clearing of halts and repair of the original cause of evidence loss.

## Key Decisions & Rationale

The operator approved records-only recovery because passing tests alone cannot authorize a new coverage claim.

## Dependencies

Existing task evidence rules, operator authority and completed-build verification remain binding.

## Open Questions

None.
