**Status:** Accepted

# Saved work after feature replay

## Story 1: Preserve local changes during ordinary replay

**Requirement:** #3824 outcomes 1–4

As an operator, I want to recover edits Git could not restore without guessing which stash belongs to my feature.

### Acceptance Criteria

#### Happy Path
- Given a dirty feature with disjoint upstream edits, when Git restores the saved work cleanly, then the local edits are present and replay keeps its usual classification and evidence translation.

#### Negative Paths
- Given Git exits zero but restoration leaves unmerged files, when finish or daemon re-kick processes the result, then the feature halts before any later step, the halt identifies the affected paths and saved stash by object ID, and no clean result or resolver dispatch occurs.
- Given restoration fails after a retry for an untracked file collision, when the retry exits zero, then the same recovery halt identifies the stash and retains the quarantine details.
- Given a different stash has become newest, when recovery reports the saved work, then it identifies the feature's stash without changing either entry.
- Given unreadable index evidence or an unidentifiable saved stash after failed restoration, when completion is checked, then the engine stops with the failed check named and makes no unsupported claim about the stash location.

### Done When
- [ ] The reported object contains the original local file contents in a temporary Git repository.
- [ ] With conflict resolution enabled, the recovery note omits instructions to continue a finished rebase.

## Story 2: Distinguish paused replay from failed restoration

**Requirement:** #3824 outcomes 1–3

As an operator, I want attempts to resolve replay conflicts to stop once only the saved edits need attention.

### Acceptance Criteria

#### Happy Path
- Given replay is still paused on a patch, when the resolver is enabled and has budget, then the existing bounded resolution remains available.

#### Negative Paths
- Given a resolver finishes replay but restoration leaves conflicts, when the engine checks the result, then it halts with the saved stash identified before another resolver attempt or evidence translation.
- Given automatic PR resolution encounters a restoration failure on initial replay or continuation, when it assesses the result, then it escalates with the stash identified before any further resolver, suite or publication call.

### Done When
- [ ] A continuation fixture records one resolver attempt with budget for two.
- [ ] The PR resolution fixture records zero pushes and zero suite calls on restoration failure.

Verified against the #3824 outcomes, Git 2.53 local conflict reproduction and the existing replay, retry, gated resolution and PR resolution branches on d19de3f416. No new assumptions.
