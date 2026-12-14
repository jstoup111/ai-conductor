**Status:** Accepted

# Stories: Checkpoint publication diagnostics

## Story 1: Know what reached the remote

**Requirement:** FR-1, FR-3

As a spec author, I need to see which publication stage succeeded so I can recover without repeating work.

### Acceptance Criteria

#### Happy Path
- Given a successful push and draft creation, when the checkpoint finishes, then it exits zero and reports publication with the draft URL.

#### Negative Paths
- Given a failure before or during push, when the checkpoint exits nonzero, then it says this attempt saved nothing remotely and preserves the cause and any existing recovery guidance.
- Given a pushed branch, when draft lookup, base lookup or draft creation fails, then the checkpoint exits nonzero and names the pushed branch, the failed operation and cause, and the incomplete draft creation or refresh.
- Given a pushed branch with an existing draft, when its refresh fails, then the checkpoint exits zero with a warning naming the pushed branch and refresh failure and its cause.
- Given successful push and draft creation, when subsequent delivery recording fails, then the checkpoint exits nonzero with the pushed branch, confirmed draft URL and recording error.

### Done When
- [ ] Captured command results distinguish the three failure stages by branch status, PR status and cause.
- [ ] Refresh failure leaves the existing PR URL in the successful result.

## Story 2: Retry unchanged work

**Requirement:** FR-2

As a spec author, I need to distinguish an unchanged checkpoint from unfinished publication.

### Acceptance Criteria

#### Happy Path
- Given no new changes and no outstanding publication, when the checkpoint succeeds, then it reports nothing new to publish and exits zero without another commit.

#### Negative Paths
- Given a prior failed push or draft creation, when the unchanged checkpoint is retried after recovery, then it completes publication, reports the draft URL and exits zero without a duplicate commit or PR.

### Done When
- [ ] The unchanged retry keeps the same commit and a single draft across both attempts.
- [ ] The already-current result can be identified without interpreting an absent URL.
