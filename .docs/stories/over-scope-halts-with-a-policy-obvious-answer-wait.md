**Status:** Accepted

# Stories: Apply explicit operator policy to over-scope findings

Source: #2204, product track. Each scenario concerns an over-scope finding.

## Story 1: Verify the source of a grant

**Requirement:** FR-1

As an operator, I want my written grants applied only to the work I authorized.

### Acceptance Criteria

#### Happy Path
- Given an independently approved written grant of 10 tasks that is still active, when a build edits its own grant to 20, then the original limit of 10 governs the review.

#### Negative Paths
- Given only a default value of 10 or a branch comment claiming operator approval, when a change requests 20, then the finding stays pending without an automatic decision.
- Given a grant restricted to another feature, when the same setting changes here, then that grant has no effect.

### Done When
- [ ] The review identifies the original approval, exact passage, applicable subject and effective revision.

## Story 2: Enforce numerical ceilings

**Requirement:** FR-2

As an operator, I want a breach refused without another approval cycle.

### Acceptance Criteria

#### Happy Path
- Given a verified ceiling of 10 tasks, when a change raises that allowance to 20, then the finding is automatically refused without waiting for me.

#### Negative Paths
- Given the same ceiling, when the proposed allowance equals 10, then the ceiling produces no refusal.
- Given a limit of 10 tasks, when a finding concerns 10 minutes and no other rule applies, then the review requests a decision.

### Done When
- [ ] The refusal names both quantities and their unit and identifies the applicable ceiling.

## Story 3: Enforce explicit written constraints

**Requirement:** FR-3

As an operator, I want direct violations caught without inventing additional restrictions.

### Acceptance Criteria

#### Happy Path
- Given an accepted plan requiring a specific log line to retain its content, when the change removes its duration, then the review automatically refuses the change.
- Given an applicable prohibition on exporting raw diagnostics, when a finding adds that export, then the review automatically refuses it.

#### Negative Paths
- Given a plan silent on additional reports, when the build adds an unplanned report with no governing rule, then the operator decides.
- Given a prohibition limited to external export, when a finding concerns local display alone and no other rule applies, then the prohibition produces no refusal.

### Done When
- [ ] Each refusal cites the controlling words and identifies the behavior that contradicts them.

## Story 4: Accept only fully authorized behavior

**Requirement:** FR-4

As an operator, I want permission applied within its exact bounds.

### Acceptance Criteria

#### Happy Path
- Given explicit permission to display a particular local notice, when the entire finding is that notice, then the review automatically accepts it.

#### Negative Paths
- Given the same permission, when the finding also includes sending the notice externally without authority, then the whole finding stays pending.
- Given a change below a task ceiling, when it introduces an unrelated startup message without approval, then the message remains unresolved.

### Done When
- [ ] The acceptance identifies the permitted behavior and its full scope. Neither partial case yields an acceptance.

## Story 5: Honor the latest applicable human decision

**Requirement:** FR-5

As an operator, I want my prior judgment preserved when wording changes.

### Acceptance Criteria

#### Happy Path
- Given a human acceptance later revised to refusal, when the same behavior recurs with fresh evidence under different wording, then the refusal governs even if a general allowance would permit it.

#### Negative Paths
- Given a new behavior sharing only an earlier finding number or summary, when it lacks independent authority, then it stays pending.
- Given a policy acceptance for a particular behavior, when a different behavior appears under the same story criterion, then the old acceptance cannot authorize it.

### Done When
- [ ] The review points to the effective decision and retains its superseded history without attributing a human decision to automation.

## Story 6: Return uncertain authority to the operator

**Requirement:** FR-6

As an operator, I want unresolved choices surfaced explicitly.

### Acceptance Criteria

#### Happy Path
- Given two applicable grants with contradictory limits of 10 and 20 and no established precedence, when the proposal is 15, then I receive an unresolved finding explaining the conflict.

#### Negative Paths
- Given an expired or superseded grant with no applicable successor, when the finding is evaluated, then no automatic decision is made.
- Given a temporary grant dependent on unfinished work, when its expiry condition or approval history cannot be verified, then the operator must decide.
- Given a beneficial change with no applicable rule, when reviewed, then the operator must decide.

### Done When
- [ ] Each unresolved case identifies the missing or conflicting evidence and remains blocking.

## Story 7: Handle failed applicability checks

**Requirement:** FR-6

As an operator, I want a failed review to leave my authority intact.

### Acceptance Criteria

#### Happy Path
- Given an explicit written requirement with a verified match, when the review completes, then the decision follows that requirement across supported providers.

#### Negative Paths
- Given a required applicability assessment that times out or is unavailable, when review resumes without a valid result, then the finding remains pending.
- Given an incomplete, malformed or unsupported assessment or one citing an unsupplied rule, when evaluated, then no decision relies on it.
- Given an assessment offering its own verdict without valid supporting evidence, when evaluated, then it cannot create or reverse a decision.

### Done When
- [ ] The unresolved finding identifies why applicability could not be established. The prior decision history is unchanged.

## Story 8: Separate resolved and pending findings

**Requirement:** FR-7

As an operator, I want only genuine choices returned to me.

### Acceptance Criteria

#### Happy Path
- Given three independent findings with complete permission, an exceeded ceiling and no applicable policy respectively, when reviewed together, then one acceptance and one refusal are preserved and only the third requires my decision.

#### Negative Paths
- Given the same review interrupted after saving a decision, when resumed, then the saved decision survives and outstanding choices still block progress.
- Given a refused finding alongside an undecided finding, when rework is considered, then rework cannot bypass the pending choice.

### Done When
- [ ] After resume the review accounts for all three distinct findings exactly once and identifies the remaining choice.

## Story 9: Keep a durable and attributable decision

**Requirement:** FR-8

As an operator, I want to audit each automated outcome after a restart.

### Acceptance Criteria

#### Happy Path
- Given an automatic acceptance or refusal, when I inspect it after restart, then I can identify the finding, outcome, automated origin, supporting evidence and rationale.

#### Negative Paths
- Given an unavailable decision store, exhausted storage or failed write, when recording cannot finish, then review stays blocked and the unrecorded outcome has no effect.
- Given a saved decision that cannot be reflected in the current review, when progress is attempted, then the review blocks for recovery.

### Done When
- [ ] Both automatic outcomes remain distinguishable from legacy human decisions. A failed save produces no successful decision report.

## Story 10: Measure distinct findings

**Requirement:** FR-8

As an operator, I want repeat halts separated from automation coverage.

### Acceptance Criteria

#### Happy Path
- Given two findings of which one is automatically resolved, when the other halts three times, then the reported automatic share is one of two distinct findings.

#### Negative Paths
- Given a third behavior reusing a previous display number, when reviewed without authority, then the denominator increases to three and the automatic count remains one.

### Done When
- [ ] Review evidence distinguishes the three repeated stops from distinct findings without exposing raw policy text in telemetry.

## Story 11: Preserve operator corrections across retries

**Requirement:** FR-9

As an operator, I want my revisions to prevail over repeated assessments.

### Acceptance Criteria

#### Happy Path
- Given an automatic acceptance or refusal, when I explicitly reverse it and the review retries, then my revision persists with the original outcome available for inspection.

#### Negative Paths
- Given a review repeated with unchanged evidence, when the same outcome is reached, then no duplicate decision is recorded.
- Given a newer operator decision or a change in the finding, code or authority during assessment, when an older result returns, then it cannot take effect.
- Given an automatic permission that has since expired, when the same behavior recurs without other authority, then it returns to review with its history intact.

### Done When
- [ ] The revision history contains one entry per actual decision and no stale result displaces the current authority.

## Story 12: Apply existing review and rework limits

**Requirement:** FR-10

As an operator, I want automatic decisions to have the same consequences as my own.

### Acceptance Criteria

#### Happy Path
- Given all remaining blockers validly refused and rework available, when either serial or grouped review completes, then the existing bounded removal or repair process applies.

#### Negative Paths
- Given an exhausted rework allowance or missing refusal evidence, when the review encounters a refusal, then progress stays blocked without additional work.
- Given an authorized finding alongside an independent blocking plan gap, when either review mode runs, then the gap still blocks progress.

### Done When
- [ ] Both review modes produce the same disposition and consume no extra allowance compared with an equivalent manual decision.
