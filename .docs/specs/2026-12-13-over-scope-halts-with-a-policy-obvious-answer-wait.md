# PRD: Apply explicit operator policy to over-scope findings

**Date:** 2026-12-13
**Status:** Approved

## Problem / Background

In [#2204](https://github.com/jstoup111/ai-conductor/issues/2204), a build raised a temporary allowance from 10 tasks to 20. The operator had to intervene to refuse the increase even though the recorded grant already limited it to 10. Waiting for a repeated decision delays delivery. Conversely, treating an improvement as permission to widen scope takes a decision away from the operator.

## Goals & Non-Goals

**Goals**

- Resolve findings without asking the operator again when active, independently authorized policy determines the outcome.
- Preserve the operator's ability to trace, review and revise each decision.

**Non-Goals**

- Infer unstated prohibitions, approve beneficial exceptions or create new grants.
- Eliminate every halt or change existing limits on rework.

## Users / Personas

- Operators want their explicit decisions enforced consistently and unresolved choices brought back to them.
- Reviewers need to identify the authority and reasoning behind each automated outcome.

## Functional Requirements

- **FR-1:** Use only recorded operator authority that applies to the affected work and remains in force. A change under review cannot grant itself permission, including by editing evidence of a limit.
- **FR-2:** Automatically refuse an increase beyond an applicable explicit numerical ceiling. Equality alone does not violate the ceiling.
- **FR-3:** Automatically refuse behavior that directly violates an explicit prohibition or an unambiguous requirement of the accepted plan.
- **FR-4:** Automatically accept a finding only when an applicable explicit allowance or accepted requirement authorizes the entire behavior in question. Merely staying under a limit does not authorize unrelated changes.
- **FR-5:** Honor the latest valid prior decision for the same finding within its original scope. Similar wording or a reused finding number alone cannot transfer authority.
- **FR-6:** Leave a finding for operator review whenever no determinative authority remains, including missing, ambiguous, conflicting, expired, superseded or unverifiable evidence. An inability to establish applicability has the same outcome.
- **FR-7:** Resolve findings independently. When a review contains both determined and unresolved findings, preserve valid decisions and keep the review blocked for outstanding choices.
- **FR-8:** Before acting on an automatic decision, durably record the finding, outcome, governing evidence, rationale and automated origin. If recording fails, keep the review blocked.
- **FR-9:** Preserve decisions across retries without duplicating the same decision or overwriting a later operator revision.
- **FR-10:** Apply the same consequences as an operator decision. Acceptance resolves only the covered finding. Refusal retains existing bounded rework and halt conditions. Other blockers remain effective.

## Non-Functional Requirements

- Equivalent evidence must produce consistent enforcement across supported providers and both individual and grouped reviews.
- Operators must be able to distinguish automated outcomes from human decisions after resuming interrupted work.

## Acceptance Criteria / Success Metrics

- With a verified active grant of 10, raising it to 20 results in a recorded refusal without waiting for the operator. A branch claiming its own replacement grant of 20 cannot change that outcome.
- Explicit permission covering the whole change leads to acceptance. Partial permission, conflicting grants and an improvement justified only by perceived benefit each require review.
- In a mixed review, resuming after an interruption preserves resolved decisions and presents the outstanding choices. A failed decision record cannot authorize progress.
- Evaluate all covered scenarios for unauthorized acceptance and lost decisions. Both counts must be zero. Report the share of distinct findings resolved automatically separately from repeated halts. No minimum automation rate overrides correctness.

## Scope

### In Scope

Explicit limits, allowances, prohibitions, accepted plan requirements and applicable prior decisions in over-scope reviews.

### Out of Scope

Broader interpretation of policy intent, including refusal based solely on an artifact being unplanned. A separate follow-up will consider broader refusal while retaining strict acceptance.

## Key Decisions & Rationale

- Determining whether an explicit rule applies is permitted. Inventing a rule from general intent would expand delegated authority.
- A refusal can cause unnecessary rework. Both outcomes therefore require affirmative evidence.

## Dependencies

Existing operator grants, accepted plans, prior decisions, operator review and refusal rework.

## Open Questions

- How should reviewers verify the origin and continued validity of temporary grants recorded alongside the changes being reviewed?
- How can the review distinguish a direct application of an explicit written requirement from a broader inference about intent?
