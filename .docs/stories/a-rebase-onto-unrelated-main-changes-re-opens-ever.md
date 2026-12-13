**Status:** Accepted

# Review coverage across ordinary rebases and stacked restacks

Technical track for #3750. Decision references point to [Preserve verified review coverage across replay](../decisions/adr-2026-12-13-review-coverage-across-replay.md). A unit is a reviewed hunk for one rubric, an audit criterion, or an enabled architecture check on a component. An unaffected unit has a proven valid judgment with unchanged inputs, including context and dependencies.

## Story 1: Keep passed reviews through unrelated updates

**Requirement:** D1, D2

As an operator, I want merging unrelated work to leave already reviewed features ready to progress.

### Acceptance Criteria

#### Happy Path
- Given passing build, audit and as-built reviews, when two successive rebases bring unrelated changes including a disjoint edit in a shared file, then all three passes survive both moves without review or regrade calls and retain the original judgment identities.

#### Negative Paths
- Given a missing link between the original judgment and the second replay, when the engine checks that gate, then it requires full review of the affected gate even if the latest change alone looks unrelated.
- Given a pending repair, prior failure or disabled gate, when an unrelated rebase completes, then the repair or failure remains outstanding and the disabled gate stays skipped.

### Done When
- [ ] A two-rebase run shows zero additional judge calls and the same original attempts at finish.
- [ ] A broken history identifies the affected gate without erasing unrelated obligations.

## Story 2: Isolate each child and the complete stack

**Requirement:** D1, D4

As a stack owner, I want a parent repair to trigger only the review work its descendants need.

### Acceptance Criteria

#### Happy Path
- Given eligible routing, a repaired parent, a closed child with changed evidence and an active child with proven unchanged inputs, when the stack moves, then the closed child acquires its required revalidation once, the active child keeps its passes and whole-feature reviews use the combined change.

#### Negative Paths
- Given two children with identical hunk text but different parents, when proof from one is offered for the other, then it cannot satisfy the second child's review.
- Given a pending closed-child check, when publication is attempted with a passing leaf, then publication remains blocked until that obligation is resolved.
- Given routing is off, when a restack moves a closed child with affected gates, then the result identifies those gates without reading or writing the queue or changing closed verdicts.

### Done When
- [ ] A repeated restack decision leaves one obligation for the affected child and zero for the unaffected child.
- [ ] The final stack result accounts separately for child and whole-feature reviews.

## Story 3: Review only affected build hunks

**Requirement:** D2, D3

As a reviewer, I want the next review to focus on changes that could alter my verdict.

### Acceptance Criteria

#### Happy Path
- Given settled hunks A and B with unchanged policy, when a verified replay shifts A's line numbers and changes only B, then the affected rubric judges B alone and any required whole-diff preflight retains its original coverage.

#### Negative Paths
- Given unchanged text in A but a changed dependency of A, when review starts, then A returns to scope along with other affected hunks.
- Given indistinguishable hunk matches or an unresolved finding with no identifiable current source, when scope cannot be bounded, then the affected rubric receives a full review.

### Done When
- [ ] The recorded rubric assignment matches the hunks actually submitted for judgment.
- [ ] A required preflight still covers production changes outside the submitted subset.

## Story 4: Regrade affected acceptance criteria

**Requirement:** D2, D3, D4

As an operator, I want an audit to revisit the promises a change could affect.

### Acceptance Criteria

#### Happy Path
- Given three sealed criteria and a shared dependency of the first two, when only that dependency changes, then the audit grades the first two and retains the third judgment with its attribution.

#### Negative Paths
- Given unchanged implementation and a changed governing requirement, when the audit runs, then every criterion relying on that requirement is reassessed.
- Given evidence that cannot be tied to specific criteria, when a dependency changes, then the audit runs in full and still accounts for observations without a task owner.

### Done When
- [ ] The audit shows three current dispositions, two newly graded and one retained in the shared-dependency case.
- [ ] The complete report preserves outstanding scope and intent findings.

## Story 5: Check architecture where the change matters

**Requirement:** D2, D3, D4

As an architecture reviewer, I want a changed caller or governing decision to reopen the checks it affects.

### Acceptance Criteria

#### Happy Path
- Given two independently reviewed components, when a replay changes only the first component's caller, then the reviewer reassesses its affected reachability checks and retains proven results for the second.

#### Negative Paths
- Given a changed cited decision or diagram, when several components depend on it, then all affected checks return to review even if their source files are unchanged.
- Given a global obligation whose impact cannot be isolated, when the engine scopes the architecture review, then the full affected review runs with every enabled check.

### Done When
- [ ] The completed result covers every enabled check and component with current caller evidence where required.
- [ ] A missing production caller still blocks completion.

## Story 6: Preserve mandatory work when judgment widens scope

**Requirement:** D2

As an operator, I want semantic review to catch indirect effects without dismissing known changes.

### Acceptance Criteria

#### Happy Path
- Given a changed contribution requiring an audit, when the regrade judgment also identifies architecture impact, then both gates reopen and any proven independent work remains settled.

#### Negative Paths
- Given a mandatory audit change, when the judge recommends no regrade, then the affected criteria still require fresh judgment.
- Given a required judgment that times out, is unavailable or returns an invalid selection, when the engine decides scope, then every candidate reopens with no unsupported preservation.

### Done When
- [ ] The applied gate list includes every mandatory gate across affirmative, negative and failed judgments.

## Story 7: Reject stale or incomplete proof

**Requirement:** D1, D3

As a maintainer, I want review reuse to respect the rules and evidence in force today.

### Acceptance Criteria

#### Happy Path
- Given a successful full review after an upgrade, when the next unrelated replay has matching versions and complete proof, then the new pass is reusable.

#### Negative Paths
- Given a changed engine version, rubric policy or review contract, when an older affected verdict is considered, then the affected review runs in full even for identical code.
- Given a legacy record, unreadable evidence, missing Git object, out-of-scope reference or truncated input that prevents proof, when the gate is evaluated, then no partial evidence authorizes reuse and full verification remains due.

### Done When
- [ ] The first compatible full result replaces obsolete authority without requiring a manual backfill.
- [ ] A missing proof cannot produce a preservation claim.

## Story 8: Require complete coverage before accepting a partial review

**Requirement:** D3, D4

As a release owner, I want one complete verdict that accounts for retained work and new obligations.

### Acceptance Criteria

#### Happy Path
- Given retained units and a replay that adds, replaces and removes obligations, when reviewers cover the new work and assess the removals, then each current unit has exactly one disposition with its actual reviewer attribution.

#### Negative Paths
- Given a response with missing, duplicate, retired or foreign units, when the gate combines results, then the response cannot complete the gate.
- Given a fresh blocking finding or unresolved global obligation, when all retained units passed, then the blocker follows its existing resolution route and finish remains unavailable.

### Done When
- [ ] The complete verdict reconciles the current inventory against retained and freshly reviewed work with no overlap or gaps.
- [ ] Rejected partial output never becomes reusable passing evidence.

## Story 9: Recover without reviving superseded passes

**Requirement:** D1, D4

As an operator, I want an interruption during revalidation to leave the feature recoverable.

### Acceptance Criteria

#### Happy Path
- Given a replay interrupted while applying decisions, when recovery verifies unchanged authority and completes twice, then the same decisions take effect once and finish accepts the proven passes.

#### Negative Paths
- Given a newer failure or changed input during recovery, when the older operation resumes, then it cannot overwrite the failure or satisfy the changed gate.
- Given a failed evidence write, when completion is checked before reconciliation, then the feature remains unpublished and no incomplete result counts as a pass.

### Done When
- [ ] A restart leaves no duplicate review obligations or duplicate kickback charges.
- [ ] Finish and resume agree about the current attempt after a concurrent failure.

## Story 10: Keep suite and runtime safeguards independent

**Requirement:** D5

As a release owner, I want the merged result to satisfy the existing verification policy even when no reviewer runs.

### Acceptance Criteria

#### Happy Path
- Given unchanged reviews and a merged result covered by valid suite proof, when the configured policy permits reuse, then the recorded proof explains the reuse and any participating manual checks retain their own runtime rules.

#### Negative Paths
- Given a change outside the allowed drift, when the engine validates the result, then the suite runs on the merged result and a failing run blocks finish and follows the existing repair route.
- Given a suite infrastructure fault, when all review gates passed, then the fault follows its existing retry or halt route without becoming a code repair or a suite pass.

### Done When
- [ ] Recorded suite execution counts distinguish authorized reuse from a required rerun.
- [ ] A required runtime check can remain open while all three reviews are preserved.

## Story 11: Explain the review work actually selected

**Requirement:** D5

As an operator, I want to distinguish preserved, narrowed and full reviews when investigating a long run.

### Acceptance Criteria

#### Happy Path
- Given different outcomes across gates, when I inspect a rebase or restack, then I can identify the affected feature or child, each applied review scope and its reason without inferring it from reviewer timing.

#### Negative Paths
- Given a proposed preservation that fails the final evidence check, when I inspect the outcome, then it reports the actual reopening and reason without claiming a pass or exposing raw evidence.

### Done When
- [ ] The reported decisions agree with final gate state and actual review dispatches for both replay paths.
