**Status:** Accepted

# Keep local runtime state out of committed history

## Story 1: Reject reserved entries in the selected change

**Requirement:** FR-1

As a maintainer, I want to identify all accidentally staged state before it enters history.

### Acceptance Criteria

#### Happy Path
- Given forced additions of .memory/index.md and .pipeline/task-status.json alongside source edits, when an agent commits, then the commit fails, names both reserved paths without their contents and leaves the revision unchanged.

#### Negative Paths
- Given a reserved root symlink, replacement, tracked removal or move into or out of either reserved tree, when an operator commits the change, then every affected reserved path is identifiable and no revision is published.
- Given a reserved file selected for an initial commit or amend, when verification is skipped, then the operation still fails naming the path and leaves the prior revision or unborn branch intact.

### Done When
- [ ] A local Git fixture compares branch tips and captures the complete offending name set, including a name containing a newline.

## Story 2: Preserve the developer's selection

**Requirement:** FR-2

As an operator, I want a failed attempt to leave my edits available for correction.

### Acceptance Criteria

#### Happy Path
- Given staged .memory-backup, .pipeline2 and nested docs/.memory/example, when those files alone are committed, then the commit succeeds and contains all three.
- Given a forbidden staged addition and a separate valid source edit, when the operator commits only the source path, then only that edit enters history and the forbidden addition stays staged.

#### Negative Paths
- Given a mixed change that is refused, when the operator inspects the index and working files and then unstages the reserved entries, then the refusal left both selections and contents intact and a retry commits only the valid work.
- Given the check cannot determine the selected changes, when invoked, then it returns failure and identifies an index read error.

### Done When
- [ ] The fixture compares staged object IDs, working file bytes and committed tree paths before and after correction.

## Story 3: Protect human and agent work across checkouts

**Requirement:** FR-3

As an interactive skill user, I want the same refusal outside a managed build.

### Acceptance Criteria

#### Happy Path
- Given a registered repository with a primary checkout and a linked checkout, when a user creates another linked checkout after registration and makes a valid commit in each checkout, then all three succeed without requiring an active build.

#### Negative Paths
- Given those three checkouts without a build session, when ordinary operator or direct skill commits include .memory/index.md, then each checkout rejects the commit naming the path.
- Given a prepared checkout with no active phase or a stacked child in BUILD, when an agent stages .pipeline/task-status.json, then both reject the commit naming the path before any unrelated refusal.

### Done When
- [ ] Isolated Git repositories demonstrate rejection on the primary branch, both linked branches and a managed child branch.

## Story 4: Limit the engine exception

**Requirement:** FR-4

As the engine, I need existing bookkeeping to continue while ordinary commits stay checked.

### Acceptance Criteria

#### Happy Path
- Given an otherwise valid bookkeeping commit with the existing explicit exemption, when it includes a reserved path in an ordinary or managed checkout, then the runtime guard permits that commit in both.

#### Negative Paths
- Given the same change without the exact exemption, when attempted with an unset marker, zero or the word true, then each attempt fails naming the reserved path.

### Done When
- [ ] Only the existing exact engine value permits the reserved entry in the fixture history.

## Story 5: Retain the project's Git behavior

**Requirement:** FR-5

As a project owner, I rely on checks that already govern my repository.

### Acceptance Criteria

#### Happy Path
- Given executable project checks at the default, absolute custom, relative custom or checkout-specific location, when registration is repeated and clean work is committed, then each applicable original check runs exactly once with its original arguments and input, and unrelated hooks still run.

#### Negative Paths
- Given an existing project check that vetoes an otherwise valid commit, when run after adoption, then its failure still prevents the commit and its executable is unchanged.
- Given an existing pre-commit check that adds .pipeline/task-status.json to a valid change and succeeds, when the commit proceeds, then it is refused naming the newly staged path.

### Done When
- [ ] Recorded argument, input and invocation traces match the fixture's expected project checks across two registrations.

## Story 6: Adopt safely and recover from failure

**Requirement:** FR-6

As a consumer maintainer, I need to know whether my checkouts are protected.

### Acceptance Criteria

#### Happy Path
- Given a newly created consumer project or an existing consumer re-registering during upgrade, when admission succeeds, then a forced .pipeline/task-status.json commit fails naming the path and each project has one registry entry with its original provenance.

#### Negative Paths
- Given a recursive hook destination or unwritable installation target, when registration is attempted, then it fails with the location and a corrective action, preserves prior checks and leaves the registry unchanged.
- Given an activation failure after one checkout changed or a failed registry write, when registration returns, then it reports failure with recovery guidance and restores previous owned settings without overwriting concurrent changes.
- Given an interrupted adoption, when a later retry runs after the interruption, then it restores effective protection with a single original check invocation and no duplicate project entry.

### Done When
- [ ] Failure fixtures compare registry bytes and effective hook locations, and the retry fixture rejects a reserved path.

## Negative path review

The local checks cover invalid paths and read failure, permission and storage failure, ambiguous ownership, partial adoption, concurrency, retries and data integrity. Activation failure includes exhausted space. A project-local retry must preserve canonical identity. There are no remote calls, service timeouts, account roles, model inheritance, cascade deletes or exception-class selection rules. All scenarios run with disposable local fixtures without human intervention.
