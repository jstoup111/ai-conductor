**Status:** Accepted

## Story 1: Preserve repair evidence

**Requirement:** FR-4

As an operator, I want to preserve repair evidence so that only authorized changes reach remote branches.

### Acceptance Criteria

#### Happy Path
- Given successive repairs on different children, when state is read after restart, then both original ranges and unpaid explanations survive.

#### Negative Paths
- Given a malformed blob, reused slug or concurrent write, when a writer claims the repair, then the claim fails without replacing stored state.

### Done When
- [ ] Confirm both original ranges and unpaid explanations survive.
- [ ] Confirm the claim fails without replacing stored state.

## Story 2: Avoid backward publication

**Requirement:** FR-4

As an operator, I want to avoid backward publication so that only authorized changes reach remote branches.

### Acceptance Criteria

#### Happy Path
- Given a receipt equal to or descending from the target, when pending updates are listed, then the member has no pending push.

#### Negative Paths
- Given an unrelated receipt other than the original lease or unknown ancestry, when pending work is checked, then publication is blocked for that member.

### Done When
- [ ] Confirm the member has no pending push.
- [ ] Confirm publication is blocked for that member.

## Story 3: Constrain branch updates

**Requirement:** FR-4

As an operator, I want to constrain branch updates so that only authorized changes reach remote branches.

### Acceptance Criteria

#### Happy Path
- Given intact members and a verified repair, when FINISH requests the authorized rewrite, then only the intended branch advances under the exact prior lease.

#### Negative Paths
- Given missing authorization, wrong target, changed sibling or race at push, when a rewrite is attempted, then the update is refused and external edits remain intact.
- Given active, deferred or unreadable leaf work after a settings change, when a refresh is requested, then the #3860 refusal precedes any push.

### Done When
- [ ] Confirm only the intended branch advances under the exact prior lease.
- [ ] Confirm the update is refused and external edits remain intact.
- [ ] Confirm the #3860 refusal precedes any push.

## Story 4: Preserve ordinary publication

**Requirement:** FR-7

As an operator, I want to preserve ordinary publication so that unrelated changes remain protected.

### Acceptance Criteria

#### Happy Path
- Given a single PR including a remediated one, when FINISH runs, then Git arguments and rendered output remain byte-identical and there is no routed comment.

#### Negative Paths
- Given an unpublished or torn-down stack, when FINISH runs, then no refresh or routed comment occurs.

### Done When
- [ ] Confirm Git arguments and rendered output remain byte-identical and there is no routed comment.
- [ ] Confirm no refresh or routed comment occurs.

## Story 5: Resume in parent order

**Requirement:** FR-4

As an operator, I want to resume in parent order so that only authorized changes reach remote branches.

### Acceptance Criteria

#### Happy Path
- Given a gated three-member repair interrupted after the first push, when publication resumes, then only remaining changed members push in parent order with the leaf last and assembly is verified before comments.
- Given a completed remote push with matching intent but missing receipt, when publication resumes, then the receipt is adopted without repeating the push.

#### Negative Paths
- Given a newer confirmed descendant receipt, when publication resumes, then the branch never moves backward and that member is never pushed again.
- Given a diverged tip, stale intent, lease refusal or failed membership verification, when FINISH reaches the unsafe step, then it names the member and issues no further push, comment or outcome.

### Done When
- [ ] Confirm only remaining changed members push in parent order with the leaf last and assembly is verified before comments.
- [ ] Confirm the receipt is adopted without repeating the push.
- [ ] Confirm the branch never moves backward and that member is never pushed again.
- [ ] Confirm it names the member and issues no further push, comment or outcome.

## Story 6: Attribute each changed diff

**Requirement:** FR-5

As a reviewer, I want to attribute each changed diff so that I can trust the explanation on my PR.

### Acceptance Criteria

#### Happy Path
- Given a changed host and changed member above, when targets are selected, then the host qualifies once per round and the member above once per resulting tip and PR regardless of host.

#### Negative Paths
- Given an unchanged tip, pure rebase or abandoned repair, when targets are selected, then the unaffected child has no explanation due.
- Given a paid correction on child one then a repair on child two, when targets are selected, then only the second repair earns a new explanation.
- Given a missing parent object or failed comparison, when targets are selected, then selection stops without marking any target paid.

### Done When
- [ ] Confirm the host qualifies once per round and the member above once per resulting tip and PR regardless of host.
- [ ] Confirm the unaffected child has no explanation due.
- [ ] Confirm only the second repair earns a new explanation.
- [ ] Confirm selection stops without marking any target paid.

## Story 7: Explain the decision

**Requirement:** FR-5

As a reviewer, I want to explain the decision so that I can trust the explanation on my PR.

### Acceptance Criteria

#### Happy Path
- Given an audit correction, when the host explanation is read, then it gives commit subjects, finding, placement decision, available rationale, matching as-built detail and rebase-only members.
- Given operator and revalidation corrections, when the explanations are read, then they give the change and placement with operator identity and reason or failing gate respectively.
- Given a changed member above, when its explanation is read, then it identifies the changed diff and links its host PR.

#### Negative Paths
- Given embedded markers or absent optional rationale, when the explanation is rendered, then exactly one canonical marker remains with no fabricated rationale.

### Done When
- [ ] Confirm it gives commit subjects, finding, placement decision, available rationale, matching as-built detail and rebase-only members.
- [ ] Confirm they give the change and placement with operator identity and reason or failing gate respectively.
- [ ] Confirm it identifies the changed diff and links its host PR.
- [ ] Confirm exactly one canonical marker remains with no fabricated rationale.

## Story 8: Recover delivery

**Requirement:** FR-6

As a reviewer, I want to recover delivery so that I can follow each fix once.

### Acceptance Criteria

#### Happy Path
- Given two changed hosts and a changed child above, when the verified refresh finishes twice, then each affected PR receives one explanation per earned marker and completion follows delivery.

#### Negative Paths
- Given interruption between create and receipt, when a genuine marker is on the last page during resume, then the comment is adopted without duplicate creation or another push.
- Given timeout, incomplete lookup, spoofed marker, competing claim or unreadable route, when delivery cannot be confirmed, then bounded recovery names the PR and leaves the explanation unpaid without another create or completion.
- Given a paid round followed by a different host repair, when FINISH runs again, then the new host receives only its own explanation without older attribution.

### Done When
- [ ] Confirm each affected PR receives one explanation per earned marker and completion follows delivery.
- [ ] Confirm the comment is adopted without duplicate creation or another push.
- [ ] Confirm bounded recovery names the PR and leaves the explanation unpaid without another create or completion.
- [ ] Confirm the new host receives only its own explanation without older attribution.

## Story 9: Enforce operation ownership

**Requirement:** FR-8

As an operator, I want to enforce operation ownership so that I can trace actions after interruption.

### Acceptance Criteria

#### Happy Path
- Given verified ownership, when an explanation is sent, then guarded lookup and pull-request.comment.create target the intended repository and PR.

#### Negative Paths
- Given a wrong runner or denied ownership, when a comment is attempted, then the refusal is audited and no transport write or completion occurs.

### Done When
- [ ] Confirm guarded lookup and pull-request.comment.create target the intended repository and PR.
- [ ] Confirm the refusal is audited and no transport write or completion occurs.

## Story 10: Replay missing audit evidence

**Requirement:** FR-8

As an operator, I want to replay missing audit evidence so that I can trace actions after interruption.

### Acceptance Criteria

#### Happy Path
- Given fresh, previously receipted or adopted pushes and comments, when FINISH resumes twice, then each proved effect has exactly one success event identifying its member, target or marker and round.

#### Negative Paths
- Given an interrupted audit write, when the next FINISH resumes, then it restores the missing event without repeating the remote effect.
- Given an unpaid or refused effect, when recovery inspects evidence, then there is no success event for that effect.

### Done When
- [ ] Confirm each proved effect has exactly one success event identifying its member, target or marker and round.
- [ ] Confirm it restores the missing event without repeating the remote effect.
- [ ] Confirm there is no success event for that effect.

## Story 11: Journal refresh authority

**Requirement:** FR-3

As an operator, I want to journal refresh authority so that recovery preserves verified work.

### Acceptance Criteria

#### Happy Path
- Given an eligible lower or physical leaf host, when verified work settles, then the repair and its refresh authority commit together exactly once and teardown clears that authority.

#### Negative Paths
- Given a conflicting replay, changed ref or failed transaction, when the exit is attempted, then no partial authority, push or comment appears.
- Given an abandoned operator round, when stack land abandons it, then no new refresh entry or explanation appears.

### Done When
- [ ] Confirm the repair and its refresh authority commit together exactly once and teardown clears that authority.
- [ ] Confirm no partial authority, push or comment appears.
- [ ] Confirm no new refresh entry or explanation appears.

## Story 12: Reconcile interrupted restacks

**Requirement:** FR-3

As an operator, I want to reconcile interrupted restacks so that recovery preserves verified work.

### Acceptance Criteria

#### Happy Path
- Given interruptions before and after application, when recovery runs twice, then completed work is retained once with one settled refresh entry and no base refresh or publication.

#### Negative Paths
- Given mixed, changed or unverifiable heads, when recovery runs, then it halts without advancing refs, granting new authority or publishing.

### Done When
- [ ] Confirm completed work is retained once with one settled refresh entry and no base refresh or publication.
- [ ] Confirm it halts without advancing refs, granting new authority or publishing.

## Story 13: Resume outstanding work only

**Requirement:** FR-2

As an operator, I want to resume outstanding work only so that repairs return through validation.

### Acceptance Criteria

#### Happy Path
- Given a completed active feature with open work or unpaid pushes, comments or audit, when the daemon selects eligible work, then the present unparked feature is dispatched and after settlement returns to ordinary PR watching.

#### Negative Paths
- Given a processed shipped slug with a covered descendant receipt and no debt, when the daemon scans twice, then it logs shipped dedup once for that slug and never dispatches it.
- Given a parked, halted or missing checkout, when reopening is evaluated, then there is no dispatch.

### Done When
- [ ] Confirm the present unparked feature is dispatched and after settlement returns to ordinary PR watching.
- [ ] Confirm it logs shipped dedup once for that slug and never dispatches it.
- [ ] Confirm there is no dispatch.

## Story 14: Revalidate before FINISH

**Requirement:** FR-2

As an operator, I want to revalidate before finish so that repairs return through validation.

### Acceptance Criteria

#### Happy Path
- Given an admitted correction, when the feature returns to the leaf, then stale completion choices clear and required leaf gates and FINISH become pending once while the rebase verdict remains byte-identical.

#### Negative Paths
- Given a failed leaf gate or stale verdict, when the feature reaches validation, then no publication or comment occurs.
- Given an unpublished return, when gates are scheduled, then ordinary rebase and FINISH behavior is preserved.

### Done When
- [ ] Confirm stale completion choices clear and required leaf gates and FINISH become pending once while the rebase verdict remains byte-identical.
- [ ] Confirm no publication or comment occurs.
- [ ] Confirm ordinary rebase and FINISH behavior is preserved.

## Story 15: Admit eligible host repairs

**Requirement:** FR-1

As an operator, I want to admit eligible host repairs so that only reviewed work enters the series.

### Acceptance Criteria

#### Happy Path
- Given an intact published stack with routing enabled, when audit, kickback, remediation or stack land admits an eligible host repair, then one authorized host round opens for each independent case.

#### Negative Paths
- Given missing, closed, retargeted, lastSeen or diverged members, when admission is requested, then it names the member and #3268 without opening a round or changing completion state.
- Given new opted-in leaf execution or active, deferred or unreadable leaf work, when admission is requested even after settings change, then it refuses before mutation and names #3860.

### Done When
- [ ] Confirm one authorized host round opens for each independent case.
- [ ] Confirm it names the member and #3268 without opening a round or changing completion state.
- [ ] Confirm it refuses before mutation and names #3860.

## Story 16: Activate only eligible exits

**Requirement:** FR-7

As an operator, I want to activate only eligible exits so that unrelated changes remain protected.

### Acceptance Criteria

#### Happy Path
- Given an eligible three-child correction, when a lower host exits and the feature resumes through FINISH twice, then changed PRs get exactly one explanation and audit each, unchanged PRs get none and no push repeats.

#### Negative Paths
- Given a raw post-closure commit, when preflight checks it, then it directs intact eligible work to stack land and names the blocking member for divergence without automatic repair.
- Given routing disabled, unrelated repair, base refresh, rewind, CI fix, autoresolve or base re-kick, when the published path is exercised, then no unauthorized rewrite or routed comment occurs and published rewind refuses with #3268.
- Given stale or diverged heads or new leaf debt after admission, when the exit is requested, then it refuses before restack or publication.

### Done When
- [ ] Confirm changed PRs get exactly one explanation and audit each, unchanged PRs get none and no push repeats.
- [ ] Confirm it directs intact eligible work to stack land and names the blocking member for divergence without automatic repair.
- [ ] Confirm no unauthorized rewrite or routed comment occurs and published rewind refuses with #3268.
- [ ] Confirm it refuses before restack or publication.
