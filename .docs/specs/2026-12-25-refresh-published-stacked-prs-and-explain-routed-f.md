# PRD: Explain routed changes to published stacked pull requests

**Date:** 2026-12-25
**Status:** Approved

## Problem / Background
A reviewer may already have approved an earlier child in a series when a subsequent finding demands a correction there. Today a published series refuses routed corrections. Allowing updates without explanations would make the earlier review unreliable.

## Goals & Non-Goals
Keep valid corrections reviewable on their original pull requests. Protect other people's work and let operators resume safely. Recovery of partially merged or independently rewritten stacks belongs to #3268.

## Users / Personas
Reviewers compare their earlier approval with the new change. Operators land corrections and need to see what remains after an interruption.

## Functional Requirements
- **FR-1:** Only an intact, eligible published stack can accept a routed correction. Name a blocking member or unresolved placement before allowing unsafe changes.
- **FR-2:** Reopen the affected feature for an authorized correction and stop redispatching it after all pending work is complete.
- **FR-3:** Preserve completed work across restack interruption. A conflict, failed check or ambiguous recovery prevents unsafe publication.
- **FR-4:** Publish verified corrections in parent order and resume after interruption without repeating successful updates, overwriting external work or moving an advanced branch backward.
- **FR-5:** Explain each affected reviewable change on its published child pull request, identifying the change, finding or operator reason and why the repair was placed there.
- **FR-6:** Deliver each explanation once across retries, interruption and later repairs. Withhold completion while a required explanation is outstanding.
- **FR-7:** Keep unchanged, abandoned, unpublished and single-request cases quiet. Preserve ordinary operation and unrelated publication restrictions.
- **FR-8:** Guard each comment for its intended pull request and make successful updates and explanations auditable, including recovered successes.

## Non-Functional Requirements
Uncertain remote outcomes must stop safely. Keep retry effort bounded and report the affected review target. Preserve existing independent review and verification requirements.

## Acceptance Criteria / Success Metrics
An eligible repair of a lower member of a three-request series reaches each affected reviewer exactly once. Replaying the operation adds no explanation or publication. A changed remote branch or unresolved conflict prevents an unsafe update. An unrelated feature sees no change.

## Scope
### In Scope
Published stacks with established member ownership and routing enabled. Include operator corrections and eligible review-driven fixes.
### Out of Scope
Resolving deferred ownership or placement (#3860), altering the stack recovery algorithm, and changes to branch protection or approval policy.

## Key Decisions & Rationale
Keep existing review threads intact and notify reviewers only when their own reviewable change differs. A later correction cannot revive an earlier explanation.

## Dependencies
Existing GitHub permissions, stacked publication and routed repair. The system must respect a repository refusal to update a branch.

## Open Questions
None.

## Verification
Verified from #3269 and its operator scope clarification, the active publication freeze and the parked review findings. No unconfirmed load-bearing product assumption remains.
