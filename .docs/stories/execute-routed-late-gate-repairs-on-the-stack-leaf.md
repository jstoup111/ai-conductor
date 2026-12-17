**Status:** Accepted

# Routed audit leaf execution (#3653)

Opt-in trials only. Placement and child validation belong to #3860. Spend reporting belongs to #3861. All fixtures use local Git and controlled external adapters.

## Story 1: Opt in at admission

**Requirement:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits D1

As an operator, I want to choose leaf execution per new audit so I can keep in-flight rounds stable.

### Acceptance Criteria

#### Happy Path
- Given a new stacked audit with routing enabled and explicit opt-in, when admitted, then the persisted round selects leaf execution and preserves owner, host and receipt across a configuration change.
- Given an unset or false option, a legacy record, an operator or revalidation round or an unstacked feature, when execution is selected without outstanding placements, then existing branch and restack behavior remains unchanged.

#### Negative Paths
- Given a nonboolean setting or inconsistent route and repair marker, when loading or resuming, then execution stops with a diagnostic before branch mutation.

### Done When
- [ ] Compare stored route and receipt before and after reload. Inspect the default configuration and published guidance.

## Story 2: Run the right gate on the right branch

**Requirement:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits D2

As an operator, I want to run each host against the whole stack so I can avoid moving child tips.

### Acceptance Criteria

#### Happy Path
- Given opted-in hosts 1, 3 and the leaf, when Conductor dispatches each build, then symbolic HEAD is the leaf in that order, each host owns its own gate evidence and lower child tips stay fixed.
- Given an interrupted non-leaf host with a valid baseline, when dispatch resumes, then the same host builds on the leaf and its plan additions, obligation evidence and review base use the pinned leaf range.

#### Negative Paths
- Given a dirty wrong checkout, a divergent baseline or missing prerequisites, when entering or resuming the host, then the engine identifies the host and reason and stops before build, reset or reroute.

### Done When
- [ ] Capture symbolic refs inside the dispatched runner and inspect per-child state and review inputs after cleanup.

## Story 3: Keep repair ownership verifiable

**Requirement:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits D3

As an operator, I want to trace commits to their routed owners so I can make later placement unambiguous.

### Acceptance Criteria

#### Happy Path
- Given a host with one routed owner, when plan and repair commits land, then each commit can be traced exactly once to its round, host and owner even without task trailers.

#### Negative Paths
- Given missing or mixed ownership, when entering a host, then entry refuses before any commit and identifies the affected items and candidate children.
- Given an active leaf repair, when a tracked commit targets the wrong child or history contains a merge, gap or overlapping assignment, then the guard refuses the wrong-branch commit and exit rejects invalid history without recording placement.

### Done When
- [ ] Check real hook status, ref tips and the exact commit set against recorded boundaries.

## Story 4: Close the round without propagating repairs

**Requirement:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits D4

As an operator, I want to finish audit rounds on the leaf so I can avoid repeating downstream conflict resolution.

### Acceptance Criteria

#### Happy Path
- Given two opted-in multi-host audits, when all host gates pass, then each nonempty interval is deferred once, each round reopens whole-feature gates once and neither round requests restack or child invalidation.
- Given a proven no-work host, when it exits, then no placement debt is created.

#### Negative Paths
- Given failed gates or a failed route write, when exit runs, then the host cannot advance and the marker remains recoverable.
- Given interruption after durable completion before marker cleanup, when reconciliation repeats, then cleanup advances once without duplicating intervals or budget charges.

### Done When
- [ ] Inspect route refs, marker lifecycle, gate transitions, receipt counts and captured restack requests.

## Story 5: Preserve pending history

**Requirement:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits D4

As an operator, I want to protect pending repairs across restarts so I can prevent silent loss of evidence.

### Acceptance Criteria

#### Happy Path
- Given closed deferred work, when inspecting rounds after restart, then the pending range, host and owner remain visible even with opt-in disabled.

#### Negative Paths
- Given pending work, when a base refresh, history rewrite or incompatible host-branch round would change it, then the operation stops before mutation with the affected round identified.

### Done When
- [ ] Compare stack tips and persisted ownership across an attempted refresh and inspect operator output.

## Story 6: Keep incomplete stacks out of review

**Requirement:** adr-2026-12-17-opt-in-leaf-execution-for-routed-audits D5

As an operator, I want to block unsafe publication so I can avoid incomplete child PRs.

### Acceptance Criteria

#### Happy Path
- Given a verified clean legacy stack, when finishing, then the existing publication path remains available.

#### Negative Paths
- Given active or deferred leaf work, when finish or a push is attempted or retried after restart, then the engine stops before rebase, remote writes or a shipped result and names the round, host, owner, available range and #3860.
- Given unreadable route evidence, when publication resumes, then the engine identifies the unreadable ref and blocks all publication effects.

### Done When
- [ ] Check zero remote adapter calls and unchanged local tips on refusal, with a clean-stack positive control.

