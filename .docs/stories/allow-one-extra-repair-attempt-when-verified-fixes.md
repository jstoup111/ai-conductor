**Status:** Accepted

# One extra repair attempt for verified progress (#3746)

Unless stated otherwise, the project has opted in, the feature has its extension available, the reviewing gate has reached its effective lap limit, and all other limits permit repair.

## Story 1: Authorize extra work in advance

**Requirement:** FR-1

As a project owner, I want to decide whether a run may attempt one more repair without asking me.

### Acceptance Criteria

#### Happy Path
- Given advance authorization and verified progress on an eligible repair, when the ordinary allowance runs out, then the repair can start without a manual raise.

#### Negative Paths
- Given the same repair with authorization omitted or disabled, when the allowance runs out, then the existing exhaustion halt remains and no extra repair starts.
- Given authorization was withdrawn before dispatch, when the pending repair requests an extension, then the run stops without consuming it.

### Done When
- [ ] Comparing otherwise identical runs shows one extra dispatch for the enabled project and zero for the others, with the same ordinary cap.

## Story 2: Use the extension only at the eligible limit

**Requirement:** FR-2

As an operator, I want ordinary attempts used first so that the exception remains available when needed.

### Acceptance Criteria

#### Happy Path
- Given either PRD audit or as-built review confirms two of three defects closed and the third remains eligible for ordinary repair, when the next repair would exceed that gate's ordinary limit by one, then the run admits one extra repair for the third defect.

#### Negative Paths
- Given a manual raise leaves one ordinary attempt, when the same repair starts, then it uses that attempt and leaves the extension available.
- Given all three defects are fixed, when the review passes, then no extra attempt is spent.
- Given build review reaches its limit, when it reports comparable progress, then its existing recovery rules apply and the shared extension remains unused.

### Done When
- [ ] Separate runs with each eligible gate first show the extra repair targets only the outstanding defect and retains the original effective cap.

## Story 3: Prove closure on the latest repair

**Requirement:** FR-3

As an operator, I want the reviewing gate to establish which defects the last repair fixed.

### Acceptance Criteria

#### Happy Path
- Given defects A and B were open, when the gate verifies A was fixed by the latest repair and recognizes B under a changed identifier, then A counts as closed and B remains the only repair target.

#### Negative Paths
- Given A disappears and its task is marked complete, when the reviewer provides no evidence that A was fixed, then the smaller list earns no extension.
- Given a closure belongs to an earlier revision or another feature, when it is offered for the current repair, then the run refuses the extension.
- Given the reviewer omits a prior defect, gives conflicting dispositions or counts the same defect twice, when progress is assessed, then the operator must resolve the uncertainty before further repair.

### Done When
- [ ] The verified comparison accounts for both original defects exactly once and ties A's closure to the current repair. Each invalid comparison yields zero extra dispatches.

## Story 4: Keep new and stalled work with the operator

**Requirement:** FR-4

As an operator, I want automatic continuation limited to existing unresolved work.

### Acceptance Criteria

#### Happy Path
- Given A closed and B and C remain open, when both outstanding defects are recognized as previously authorized work, then the extra attempt may address B and C together.

#### Negative Paths
- Given A closed, when a new blocker or a previously resolved defect appears in either review, then the feature stops for operator review without using the extension.
- Given two open defects are renamed or narrowed, when neither is verified closed, then the run reports exhaustion and starts no extra repair.

### Done When
- [ ] The eligible repair contains exactly B and C. A new blocker, recurrence and unchanged open set each leave the allowance available.

## Story 5: Preserve independent limits

**Requirement:** FR-5

As a project owner, I want the exception to cover only the exhausted repair attempt.

### Acceptance Criteria

#### Happy Path
- Given the remaining repair fits approved scope, spending and plan growth, when the extension is granted, then the ordinary charges apply without increasing those limits.

#### Negative Paths
- Given progress is verified, when the repair needs an unresolved scope decision, exceeds available spend or exceeds remaining plan growth, then the applicable stop remains and no extension is spent.
- Given an independent no-op stop applies, when the gate requests an extension, then that stop still prevents a dispatch.
- Given an operator explicitly refused out-of-scope behavior and it persists after the PRD audit allowance is spent, when the review confirms other defects closed, then the run preserves the refusal halt before planning rework and spends no extension.

### Done When
- [ ] Persistent refusal produces the refused criterion and its operator recovery options with zero rework dispatches.
- [ ] Before and after budget views show unchanged limits. Refused attempts add zero repair charges and preserve the reason for stopping.

## Story 6: Share one attempt across the whole feature

**Requirement:** FR-6

As a project owner, I want the same upper bound for a single branch and a stack of children.

### Acceptance Criteria

#### Happy Path
- Given both exhausted gates independently verify progress, when their remaining work is admitted as one combined repair, then each gate incurs its lap and the feature spends one extension across all participating children.

#### Negative Paths
- Given both gates are exhausted but only one verifies closure, when a combined repair requests admission, then neither part starts and the extension remains unused.
- Given two eligible repairs compete, when they request the same feature's extension concurrently, then at most one wins and no losing request starts extra work.
- Given a grant was spent, when another gate or child requests a new attempt after a restart, rename or reopening, then the operator must intervene and the prior grant remains spent.
- Given the run cannot confirm the feature's allowance because its history is damaged or temporarily inaccessible, when dispatch is requested, then no extra work begins.

### Done When
- [ ] A combined round shows one feature grant and one lap for each gate. Competing eligible requests with healthy state yield exactly one winning repair.

## Story 6.1: Recover an interrupted repair

**Requirement:** FR-6

As an operator, I want resuming a feature to preserve the original repair decision.

### Acceptance Criteria

#### Happy Path
- Given a stacked repair was authorized at the first child's dispatch but the run stopped before its budget view updated, when the feature resumes and later children participate, then the same repair continues with exactly one charge.

#### Negative Paths
- Given an interruption before any grant became durable, when the feature resumes, then the repair must qualify again and no earlier attempt is counted.
- Given the same single-branch or stacked repair resumes repeatedly after a durable charge, when the run recovers its work, then it neither refunds the grant nor starts another repair round.

### Done When
- [ ] Recovery on either side of admission yields the same final grant count, lap charges and plan growth as an uninterrupted run for the same eligible work.

## Story 7: Return to normal verification

**Requirement:** FR-7

As an operator, I want the extra repair held to the ordinary completion standard.

### Acceptance Criteria

#### Happy Path
- Given an extra repair completes, when all required checks pass, then the feature advances through the ordinary workflow.

#### Negative Paths
- Given the extra repair closes another defect but the exhausted gate remains blocked, when a further attempt is requested, then ordinary operator recovery is required.
- Given a required check fails or has no verdict, when the run evaluates completion, then the grant cannot substitute for that check.

### Done When
- [ ] The run history shows the normal verification steps after repair and no second automatic extension in the blocked run.

## Story 8: Explain the grant

**Requirement:** FR-8

As an operator, I want to see which gate justified the extra attempt and what remained.

### Acceptance Criteria

#### Happy Path
- Given PRD audit verified A and B closed with C still open, when I inspect the grant, then I see PRD audit, the evidence for both closures and C as the remaining work.

#### Negative Paths
- Given the run stopped after admission but before announcing the grant, when I inspect the recovered feature, then the same explanation remains available with one charge.
- Given an extension was refused, when I inspect the feature, then no successful grant is attributed to that refusal.

### Done When
- [ ] Run history and budget inspection agree on the granting review and outstanding defect after a normal grant. Inspection recovers the same facts after interruption.

## Story 9: Show whether the extra attempt helped

**Requirement:** FR-9

As an operator, I want to compare the result against the defects outstanding at admission.

### Acceptance Criteria

#### Happy Path
- Given B and C remained at admission, when verification confirms both fixed and the required reviews pass, then the result shows a pass with both closures.
- Given B and C remained, when verification confirms only B fixed, then the result shows partial progress and identifies C as outstanding.

#### Negative Paths
- Given neither defect closed, when verification completes, then the result shows no progress and retains both defects.
- Given verification is interrupted or its result belongs to another repair, when I inspect the grant, then the outcome remains unverified and the grant remains spent.
- Given B and C closed but D now blocks the review, when the outcome is reported, then D is visible and the feature is not reported as passing.

### Done When
- [ ] The operator can distinguish pass, partial progress, no progress and unverified results for the same starting defect set, including after a restart.

## Story 10: Check recorded spending before granting an extra attempt

**Requirement:** FR-10

As a project owner, I want an optional dollar threshold for starting the extra repair so I can limit further work on expensive features.

### Acceptance Criteria

#### Happy Path
- Given a $10 threshold and complete feature costs of $9.99, when an eligible extra attempt starts and the total rises above $10, then the attempt continues through ordinary verification without a threshold interruption.
- Given no threshold and incomplete cost data, when an otherwise eligible extension is requested, then missing cost data alone does not prevent the extra attempt.

#### Negative Paths
- Given a $10 threshold, when recorded feature costs including failed attempts and all children equal or exceed $10, then the run stops for the operator without dispatching or spending the extension.
- Given a threshold and missing, empty, unreadable or partially metered cost history, when a grant is requested, then the run stops for the operator without dispatching or spending the extension.
- Given ordinary laps remain, when recorded costs exceed the extension threshold, then ordinary work proceeds under existing limits and the extension remains unused.

### Done When
- [ ] The same feature with complete recorded totals of $9.99, $10 and $10.01 produces one, zero and zero extra starts respectively at a $10 threshold.
- [ ] Unavailable spending and measured zero dollars produce distinct admission results with a positive threshold and an otherwise eligible repair.
