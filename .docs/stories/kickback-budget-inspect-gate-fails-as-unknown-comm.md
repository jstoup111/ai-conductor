**Status:** Accepted

# Stories: Actionable recovery budget errors (#3315)

## Story 1: Correct a malformed request without leaving the recovery workflow

**Requirements:** FR-1, FR-2, FR-3

As an operator recovering a halted feature, I want the CLI to name the argument I need to fix so I can retry safely.

### Acceptance Criteria

#### Happy Path
- Given an operator requesting `kickback-budget --help`, when help is shown, then it exits zero and identifies `--gate` as available only for raise and reset.
- Given valid inspect, raise and reset arguments, when the CLI handles them, then inspection keeps its human and JSON views and both mutations retain their prior authorization, exit status and budget effects.

#### Negative Paths
- Given `kickback-budget inspect --feature demo --gate prd_audit`, when the CLI runs, then it exits 1 with stderr naming `--gate` as unsupported for inspect, without an unknown-command error or inline hint.
- Given a missing or unknown action, stray argument, unknown, repeated or incompatible flag, missing required option or value, or invalid feature, format, child, gate, increase or rationale, when the operator invokes `kickback-budget`, then the CLI exits nonzero, identifies an offending argument or missing input and explains why on stderr, emits neither an unknown-command error nor an inline hint, and leaves budget and recovery state unchanged.

### Done When
- [ ] Executable tests demonstrate the help clarification and the rejected inspection selector.
- [ ] Parser cases identify every listed fault class and valid dispatch retains the existing inspection and adjustment behavior.
