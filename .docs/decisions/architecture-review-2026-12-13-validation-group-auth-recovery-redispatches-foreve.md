# Architecture review for bounded auth recovery

**Date:** 2026-12-13
**Inputs reviewed:** Approved technical track and recovery sequence for #3689
**Verdict:** APPROVED

## Feasibility

Verified in src/conductor/src/engine/conductor.ts on main at f087c53f3a. The serial step loop and the validation-group join both call the shared auth-recovery coordinator. On a recovered result both redispatch with no limit. Only the failed-probe trial is bounded. The Codex readiness check reads the doctor's credential check, which accepted a cached login whose refresh token was already spent. A failed real invocation still reports the credential state as ready, so the next recovery returns at once. The auxiliary verifier already redispatches at most once and needs no change.

The count can live in the running conductor. A halt ends the run, and a later run starts a new count and reaches the same bound if the credential is still dead. No persisted counter is needed to keep the loop finite.

Resume was checked against the code, not assumed. The serial path leaves the stopped step in progress, and the next run enters at that step and skips completed steps. The group path differs. Members that pass in a round are held in memory until the join. The existing auth halts in the join return before that point, so a cleared halt would run passed members again. The join's existing no-verdict halt already records satisfied siblings as done and the failed member as failed before it stops. The bound halt in the group must do the same.

## Alignment

adr-2026-07-04-auth-failure-park-and-poll stays in force. The bound spends no retry, escalation or fallback budget, and the park still only waits on the credential source. adr-2026-07-29-codex-readiness-probe-failure-disposition D3 said recovery resumes normally when a probe returns ready. That sentence is amended by D6 in the same file. D2 already treats the real invocation as authoritative on ordinary dispatch, and D6 applies the same view to recovery. D5 holds: the halt uses the existing halt marker and loop-halt event, and no new event, datastore or configuration key is added.

adr-2026-07-10-validation-group-join keeps the join as the single writer of group state. Recording satisfied siblings at the bound halt goes through the join's own satisfaction rule and its existing state commit, as the no-verdict halt does today.

The rule is provider-neutral. It counts recovered results from any provider and auth source, including providers that recover by a credential file change.

## Wiring Surface

- The contradicted-recovery count and the bound are applied inside the conductor's serial step loop, at the point where it handles an authentication failure after a recovered result.
- The same count and bound are applied inside the validation-group join's auth-recovery loop, keyed by provider and auth source.
- The bound halt text is built by one helper beside the existing recovery disposition types and is used by both call sites. It is reached in production through Conductor.run().
- No new exported command, configuration key, hook or event is introduced.

The overlap scan over conductor.ts and step-runner-types.ts listed other spec branches that touch conductor.ts. The matches were file-level only. None changes auth recovery.

## Risks

- A provider that needs more than three sign-in attempts to recover would halt early. The operator clears the halt after a working sign-in, and the run resumes at the stopped step.
- The existing timeout and failed-trial halts in the group join still return before siblings are recorded. That gap is outside this change.

## ADRs Created

None. adr-2026-07-29-codex-readiness-probe-failure-disposition is amended with D6, approved by the operator on 2026-12-13.
