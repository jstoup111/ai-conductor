**Status:** Accepted

# Restack recovery for #3599

The November 15 accepted-restack-resolution-reuse decision governs the shared implementation. Historical provider costs motivate the change. No external provider or live operator is needed for proof.

## Story 1: Keep accepted lower children

As a stack owner, I want the next attempt to keep the work already accepted before a later halt.

### Acceptance Criteria

#### Happy Path
- Given a five-child repair originating at child 3 where child 4 was resolved automatically before a child 5 conflict, when the operator answers child 5 and the new operation has identical inputs, then child 4 keeps its exact tip and rewrites with zero repeat resolver calls.
- Given several accepted children below a later ownership refusal, pre-move refusal or completed rollback, when a fresh restack retries with unchanged inputs after cleanup, then every eligible child retains its exact tip without resolver calls.

#### Negative Paths
- Given a resolver result refused for an ownership violation or a crash before acceptance, when replay resumes, then that result cannot count as accepted or authorize a move.
- Given a concurrent replacement during acceptance, when the prior writer tries to record its result, then the newer record and pin survive and the stale writer cannot advance child progress.

### Done When
- [ ] Local Git fixtures compare exact object IDs and rewrite pairs across aborted operations.
- [ ] A fake resolver records calls per child, including a zero-call assertion for each reused child.

## Story 2: Preserve operator answers across distinct conflicts

As an operator, I want a later conflict to leave earlier accepted answers intact.

### Acceptance Criteria

#### Happy Path
- Given an accepted operator tip and an accepted decision-assisted result below a new conflict, when the next operation sees the same inputs, then both accepted tips are identical and neither child invokes the resolver.
- Given an accepted operator tip whose parent differs only by this feature's halt record, when the operation resumes, then plumbing rebuilds it on the live parent without a resolver and rechecks ownership.

#### Negative Paths
- Given a newer answer for an accepted child, when replay resumes, then the newer answer takes precedence and the previous result is not reused.
- Given a pending operator tip with a real range or parent-tree mismatch, when consumed, then the existing stale-resolution halt names the field and moves no stack refs.

### Done When
- [ ] A multi-child fixture exercises both answer types and replacement of the shared conflict record.
- [ ] A local Git comparison distinguishes the scoped bookkeeping exception from genuine input drift.

## Story 3: Invalidate unsafe results

As a reviewer, I want a repair redone whenever the evidence supporting it changes.

### Acceptance Criteria

#### Happy Path
- Given a retained automatic result whose range, exact parent, replay policy, validation version or delivered decision changed, when a conflict still requires a resolver, then the ordinary resolver runs again and the event log identifies the changed field for that child.

#### Negative Paths
- Given malformed evidence, a missing pin, foreign identity or a failed ownership check, when reuse is evaluated, then the invalid candidate cannot be accepted and no stack refs move.
- Given an automatic result and a new parent commit with the same tree, when retrying the unresolved conflict, then the old automatic tip is rejected and the resolver runs again.

### Done When
- [ ] A parameterized input matrix tests each independent invalidator.
- [ ] Identity and ownership refusals preserve original branch and closure refs.

## Story 4: Recover and retire exactly the consumed evidence

As an operator, I want interrupted replay and final application to preserve all accepted children consistently.

### Acceptance Criteria

#### Happy Path
- Given a restarted planned journal with a completed child and a pending child matching retained evidence, when recovery resumes, then both tips and rewrite maps survive without repeated resolution and existing gate revalidation still runs.
- Given multiple consumed results and answers, when application succeeds, then it retires their records, pins and answer refs exactly once and leaves unrelated children untouched.

#### Negative Paths
- Given a consumed pin or answer changed before movement, when the move transaction runs, then it refuses without moving any stack ref or deleting the replacement.
- Given a legacy journal with no accepted-result evidence, when recovery resumes, then it preserves existing single-answer behavior and grants no new automatic reuse.

### Done When
- [ ] Recovery fixtures check planned, rolled-back and applied states using local Git.
- [ ] Expected-value races and legacy fixtures distinguish retained, superseded and consumed records.

## Story 5: Explain the disposition of each child

As an operator, I want persisted evidence distinguishing reused work from repeated resolution.

### Acceptance Criteria

#### Happy Path
- Given one reused child and one re-resolved child, when the event stream is read, then distinct outcomes identify the operation, child, source, disposition and reason for each.

#### Negative Paths
- Given an append failure after acceptance, when persistence resumes after a restart, then the accepted tip stays available and the original event appears exactly once with its original occurrence time.

### Done When
- [ ] Persisted event rows distinguish a repeated delivery from a new operation on the same child.
- [ ] The first failed append has no successful acknowledgment and cannot discard pending delivery.

## Coverage disposition

Local Git integration at runRestack and recoverRestackJournal owns the multi-attempt paths. Use the existing local Git harness and injected resolver at the existing adapter boundary. Focused record, comparison, transaction and persister tests own invalidation permutations, failures and delivery retries. No real GitHub, provider or running daemon is required.
