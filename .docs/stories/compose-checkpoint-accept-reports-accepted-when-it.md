**Status:** Accepted

# Trustworthy Composer checkpoint acceptance

## Story 1: Distinguish recorded approval from a missing step

**Requirements:** FR-1, FR-2, FR-4

As an operator saving a step, I want confirmation to reflect the work I approved so that I can continue without a surprise refusal later.

### Acceptance Criteria

#### Happy Path
- Given a stories artifact was saved by an earlier checkpoint but lacks approval, when I accept stories, then Composer records approval for its current contents and reports acceptance.
- Given the current stories were already accepted, when I repeat the identical request, then Composer confirms acceptance without another commit or any change to the saved approval.

#### Negative Paths
- Given no eligible stories artifact exists, when I request acceptance of stories, then Composer refuses, names stories and the missing work, states that no approval was recorded and leaves local work and earlier approvals intact.
- Given the saved stories have since changed, when I accept them again, then the confirmation covers the changed contents and cannot reuse the obsolete approval.

### Done When
- [ ] The saved approval matches the current stories on first acceptance and after an edit.
- [ ] Repeating an unchanged acceptance leaves the commit count and saved approval unchanged.
- [ ] An empty request produces a step-specific refusal with no new approval.

## Story 2: Recognize unavailable evidence

**Requirement:** FR-3

As an operator, I want an explicit failure if Composer cannot determine what changed so that I can repair the branch and retry.

### Acceptance Criteria

#### Happy Path
- Given the branch changes become available after a failed lookup, when I retry acceptance of a step with local and previously committed work, then Composer confirms the step with approval covering both artifacts.

#### Negative Paths
- Given the branch changes cannot be determined even though a local stories edit is visible, when I accept stories, then Composer refuses, names the unavailable branch changes and the step, states that no approval was recorded and preserves local edits and prior approvals.

### Done When
- [ ] The unavailable branch diagnostic is distinguishable from a step with no matching work.
- [ ] Both artifacts appear in the approval after recovery.
