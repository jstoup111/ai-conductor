# Architecture Review: Command-backed custom steps

**Date:** 2026-12-19
**Mode:** Medium, lightweight
**Verdict:** APPROVED

## Feasibility
Verified 100% at 763c9e3bcd by source inspection. The normal completion context and retry exhaustion call the same Conductor pre-check method. Its cache currently captures HEAD before validation. The new execution must take place before capturing the final revision. The full-suite executor supplies bounded command execution. Selection of the active parent already exists in full-suite-verifier.ts. Existing protected artifact and restack helpers cover part of the write boundary. A new durable guard is essential because conductor.ts also commits uncommitted settled work before checking completion.

## Alignment
The engine-owned scoped test invocation ADR D11 retains static validation and evidence ownership. The no-work-owed ADR keeps one completion authority including redispatch probes. The uncommitted-work floor D9 and D10 still apply to builder work. Custom-step completion artifacts continue to govern skill steps. No current ADR owns command mutation and recovery across restart. The new ADR covers that boundary. Scope is consumer-facing and provider-neutral with no skill registration. Command results extend the existing event union. The guard stores current write authority under event-spine exception C, with no separate telemetry channel.

## Wiring Surface
| Surface | Production caller |
|---|---|
| Command declarations and selection | Project config validation and registry assembly |
| Guarded command runner and commit checks | Conductor shared BUILD completion method |
| Retained write guard | BUILD entry, settled-work staging and interactive halt clearance |
| Command result event | Existing emitter and EventPersister |

## ADRs Created
adr-2026-12-19-command-backed-build-steps covers the operator-selected active worktree and scoped commit policy. Review the durable recovery boundary before implementation.
