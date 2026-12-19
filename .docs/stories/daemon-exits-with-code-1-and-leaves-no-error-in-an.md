**Status:** Accepted

## Story 1: Preserve the first supervisor fault
**Requirement:** FR-1, FR-2, FR-5

As an operator I want the cause to survive abrupt termination so I can diagnose an unattended outage.

### Acceptance Criteria
#### Happy Path
- Given an owned supervisor, when headless relink or marker writing fails or forced drain expires, then one fatal event and one matching log diagnosis contain the error and available stack or timeout condition before release and exit 1.
- Given an owned supervisor, when daemon execution rejects, an uncaught exception occurs or a promise rejection goes unhandled, then both destinations synchronously record the first message and available stack once before non-zero termination.
#### Negative Paths
- Given a rejected launch, normal shutdown or recoverable hosted restart failure, when control returns or exits, then no fatal record appears and original diagnostics and outcomes remain.
- Given one unavailable destination, when reporting a fatal error, then the other destination receives the diagnosis and the original failure exit remains.
- Given an oversized credential-bearing error, when reported, then each recorded diagnosis masks credentials, removes terminal controls and bounds message and stack.
### Done When
- [ ] Supervisor faults survive termination and keep failure semantics, including partial storage outages.

## Story 2: Match the wrapper to the correct launch
**Requirement:** FR-3

As an operator I want an exit witness tied to one run so reused process IDs cannot mislead me.

### Acceptance Criteria
#### Happy Path
- Given a wrapped launch with a recorded fatal event, when its child fails, then exactly one exit witness retains PID, time and status and references the same unique launch.
#### Negative Paths
- Given absent, mismatched or ambiguous launch evidence, when reading the witness, then no fatal cause is linked by PID alone and legacy exit details remain readable.
### Done When
- [ ] The wrapper retains its own ledger and passes through child status.

## Story 3: Explain the last failure after recovery
**Requirement:** FR-4, FR-5

As an operator I want historical context separate from present health.

### Acceptance Criteria
#### Happy Path
- Given multiple supervisor failures, when status runs before or after restart, then a distinct history line shows the newest valid fatal reason, PID and time even without a witness while preserving current health and memory.
#### Negative Paths
- Given malformed records or only an external kill, when status runs, then no invented fatal reason appears and existing exit and memory attribution remain intact.
### Done When
- [ ] A healthy live row carries no current exit cause and recovery preserves diagnosis.
