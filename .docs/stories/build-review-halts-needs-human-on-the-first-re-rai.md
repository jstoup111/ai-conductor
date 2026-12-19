**Status:** Accepted

# Partial repairs in build review

These technical stories cover #3519. An attempted case is an open action with an applied repair and evidence that BUILD attempted it. A grant is a successfully applied follow-up action.

## Story 1: Decide whether a repair made progress

**Requirement:** #3519 outcomes 1 and 3, mixed-lap D5.16

As an operator I want the reviewer to explain what remains so genuine progress can continue.

### Acceptance Criteria

#### Happy Path

- Given an attempted duplication repair that centralized record creation, when the judge explicitly binds that case and explains that only parent selection remains duplicated, then the eligible remainder proceeds to ordinary repair admission.

#### Negative Paths

- Given the same open case, when the judge reports a repeat or omits the progress verdict, then review halts as already attempted with the case and recovery guidance.
- Given malformed or blank progress evidence, when review validates it, then no follow-up work is granted.
- Given a resolved applied case, when the judge declares a repeat, then the regression halt remains. A missing declaration retains the existing resolved-case recurrence behavior.
- Given a case without evidence of a BUILD attempt, when a judge claims progress, then that claim grants no extra attempt.

### Done When

- [ ] Review results distinguish an admitted remainder, a repeat halt, a regression halt and invalid input with no repair charge for a rejected proposal.

## Story 2: Preserve ownership during the handoff

**Requirement:** #3519 outcome 1, mixed-lap D5.17 and operator acceptance D5

As an operator I want one active owner for outstanding work and an intact record of prior repairs.

### Acceptance Criteria

#### Happy Path

- Given a valid smaller remainder that retains the original finding ID, when the handoff succeeds, then one linked successor owns the remaining work and the closed predecessor retains its original evidence.
- Given an accepted part and a remaining part, when the transfer succeeds, then only the previously accepted part retains its approval and the remainder still requires repair.

#### Negative Paths

- Given an unaccounted live finding or a conflicting open owner, when a transfer is attempted, then review refuses it without closing the predecessor or reserving another action.
- Given interruption after reservation, when the same transfer resumes, then it uses the existing successor and effect. A competing stale proposal cannot create a sibling.
- Given a predecessor with some accepted findings, when a later judgment rebinds it, then the transfer cannot make the other findings accepted or bypass its successor.

### Done When

- [ ] Reloaded history shows one active owner per remaining finding, the prior repair evidence and no duplicate reservation after replay.

## Story 3: Bound and expose each retry

**Requirement:** #3519 outcomes 2 and 4, mixed-lap D5.17–18

As an operator I want the full attempt count and actionable instructions when repairs stop.

### Acceptance Criteria

#### Happy Path

- Given one applied attempt and sufficient ordinary budget, when two successive repairs each leave a proven smaller remainder, then each follow-up takes its ordinary charge and the event stream records predecessor and successor IDs and attempt numbers two and three respectively.

#### Negative Paths

- Given three linked applied attempts including the original, when a narrower finding returns, then review stops with recurrence-limit evidence, the affected case and existing recovery guidance, without a fourth repair or charge.
- Given exhausted ordinary budget, when a narrower repair is reserved, then normal budget refusal wins and no grant is reported.
- Given interruption after a grant commits, when delivery resumes, then the same grant remains observable under a stable identity without a second charge or distinct grant.

### Done When

- [ ] A three-attempt history reconciles with charged work orders and two distinct follow-up grants. The next review gives the operator a recoverable halt.
