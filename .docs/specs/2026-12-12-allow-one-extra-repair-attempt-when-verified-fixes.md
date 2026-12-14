# PRD: One extra repair attempt for verified progress

**Date:** 2026-12-12
**Status:** Approved

## Problem / Background

In #3746 an operator reported raising the as-built repair allowance after the number of distinct findings fell from eleven to three over several reviews. A project may want to authorize a final attempt in advance. Counts alone cannot tell the operator which defects were fixed or whether a new blocker appeared.

## Goals & Non-Goals

**Goals**
- Avoid a manual budget increase when the latest repair closed known defects and the remaining work is authorized.
- Give the operator enough evidence to judge whether the additional attempt helped.

**Non-Goals**
- Change ordinary lap limits, expand approved scope, or guarantee a passing review.

## Users / Personas

- Project owners decide whether unattended repairs may continue at the limit.
- Operators investigating a run need to distinguish verified progress from repeated attempts.

## Functional Requirements

- **FR-1:** A project owner can authorize this extension in advance. Without that authorization, existing exhaustion behavior remains unchanged.
- **FR-2:** An authorized feature receives one additional repair attempt only when PRD audit or as-built review has exhausted its ordinary lap allowance and all eligibility conditions below hold. A passing review needs no extension.
- **FR-3:** The reviewing gate must confirm that the most recent repair closed at least one previously open defect. A lower count, disappearance from the report, changed identifier or completed task alone cannot establish closure.
- **FR-4:** Every remaining blocker must be a known, still-open defect eligible for repair. A new or reopened blocker, stalled repair, or uncertain comparison requires operator review at exhaustion.
- **FR-5:** The remaining repair must fit approved scope, spending and work limits. An unresolved scope choice or insufficient allowance stops the run for the operator. If explicitly refused behavior persists at the PRD audit limit, the operator retains control even when other defects closed.
- **FR-6:** The entire feature shares one extension across both gates and all stacked children. Repeated requests, restarts, gate changes, renaming or reopening cases cannot renew it.
- **FR-7:** The extra attempt returns through ordinary verification. A further exhausted allowance follows ordinary operator recovery even if more defects closed.
- **FR-8:** Operators can see which gate used the extension, which closures justified it and which defects remained when it was granted.
- **FR-9:** Operators can compare the subsequent verification result with those remaining defects. They can distinguish a pass, partial progress, no progress and an outcome that could not be verified.

- **FR-10:** A project may set a US dollar threshold for the extra attempt alone. At admission, recorded feature spending must be complete and strictly below the configured threshold. If spending is unknown or the threshold has been reached, leave the extension unused and stop for the operator. Without a threshold, no additional cost check applies.

## Non-Functional Requirements

- Concurrent reviews and interrupted runs must preserve the feature-wide limit.
- Evidence for one feature must never authorize an attempt for another.

## Acceptance Criteria / Success Metrics

- With authorization and all other limits satisfied, a final PRD audit confirming two of three defects fixed allows the third to be repaired once. The same scenario succeeds with as-built review first.
- If three findings fall to one because two were omitted, or the remaining finding is new, zero extra attempts are granted. The operator retains control.
- After the first grant, restarting and reaching the other gate's limit on another child grants zero further extensions.
- An operator can identify the original three defects, the two confirmed closures and the result for the third, including an interrupted verification with no confirmed result.

- With a $10 threshold, an otherwise eligible feature at $9.99 can proceed. At $10, above $10, or with incomplete costs it cannot use the extension.

## Scope

### In Scope

- The threshold controls admission only. An admitted attempt may finish above the threshold. Ordinary work remains unaffected.
- Project authorization, eligibility, one shared extension and operator-visible results for PRD audit and as-built review.

### Out of Scope

- Build review, automatic recovery from an existing halt, changes to manual budget increases, extra spending authority and changes to review pass criteria.

## Key Decisions & Rationale

- The gate reviewing the repair verifies individual closures so that a shorter list cannot masquerade as progress.
- One shared allowance keeps the maximum extra work predictable even when responsibility moves between gates.

## Dependencies

- Existing project authorization, feature repair limits and ordinary review outcomes.

## Open Questions

- None for product scope. Architecture review must address how to preserve one grant across simultaneous decisions and interrupted runs.
