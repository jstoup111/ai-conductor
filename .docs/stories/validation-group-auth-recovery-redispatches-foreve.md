**Status:** Accepted

# Auth recovery stops when a recovered credential keeps failing (#3689)

These scenarios apply to any provider and auth source whose recovery reports the credential as recovered. A recovery redispatch is a dispatch of the same step or group member made after such a report.

## Story 1: Stop a serial step after three rejected recoveries

As an operator, I want a step to stop when its recovered credential keeps being rejected, so a dead login cannot redispatch the step without limit.

### Acceptance Criteria

#### Happy Path

- Given a serial step whose recovery redispatch has failed authentication three consecutive times for one provider and auth source, when recovery reports the credential recovered again, then the run stops with a needs-human halt before a fourth recovery redispatch.
- Given that halt, when the operator reads it, then it names the provider and the auth source, says that three recovery redispatches were rejected, and tells the operator to sign in again and re-queue the feature.

#### Negative Paths

- Given a serial step whose recovery redispatch fails authentication once or twice, when the next redispatch returns any result other than an authentication failure, then no halt is written, that result takes its ordinary handling, and a later run of authentication failures is counted from zero.
- Given the halt for three rejected recoveries, when it is written, then it contains no provider output, and the step's retry attempt, model selection and provider selection are the same as before the first authentication failure.
- Given a recovery that times out, or a failed probe whose single trial fails authentication, when the run halts, then the halt keeps its existing timeout or trial wording and does not report three rejected recoveries.

### Done When

- [ ] A serial step against a credential that readiness reports ready and every invocation rejects is dispatched four times in total, then halts needs-human.
- [ ] The halt text names the provider and the auth source and asks for a new sign-in.
- [ ] One or two rejected recoveries followed by a success leave no halt marker.

## Story 2: Stop a validation group after three rejected recoveries

As an operator, I want a validation group to stop when one member's recovered credential keeps being rejected, so the group cannot redispatch that member without limit.

### Acceptance Criteria

#### Happy Path

- Given a validation-group member whose recovery redispatch has failed authentication three consecutive times for one provider and auth source, when recovery reports the credential recovered again, then the group stops with a needs-human halt before a fourth recovery redispatch of that member.
- Given that halt, when the operator reads it, then it names the group member, the provider and the auth source, says that three recovery redispatches were rejected, and tells the operator to sign in again and re-queue the feature.

#### Negative Paths

- Given a group member whose recovery redispatch fails authentication once or twice, when its next redispatch returns a verdict or a failure other than authentication, then no halt for rejected recoveries is written and the group continues to its ordinary join.
- Given two group members that fail authentication against different providers or auth sources, when each has had two rejected recoveries, then neither source has reached its bound and no halt for rejected recoveries is written.
- Given a sibling that already produced a verdict in the round, when another member is redispatched during recovery, then the sibling is not dispatched again.

### Done When

- [ ] A group member against a credential that readiness reports ready and every invocation rejects is dispatched four times in total, then the group halts needs-human.
- [ ] The halt text names the member, the provider and the auth source and asks for a new sign-in.
- [ ] A sibling that passed is dispatched exactly once in that run.

## Story 3: Resume at the stopped step after signing in again

As an operator, I want a cleared halt to resume at the stopped step, so signing in again does not repeat finished work.

### Acceptance Criteria

#### Happy Path

- Given a serial step halted for three rejected recoveries and a credential that now works, when the operator clears the halt and the feature runs again, then the first dispatch is the stopped step and no earlier completed step is dispatched.
- Given a validation group halted for three rejected recoveries in which other members passed in that round, when the operator clears the halt and the feature runs again with a credential that now works, then only the stopped member is dispatched and the members that passed keep their results.

#### Negative Paths

- Given a validation group halted for three rejected recoveries in which another member's pass did not satisfy the group's join, when the feature runs again after the halt is cleared, then that member is dispatched again along with the stopped member.
- Given a halt for three rejected recoveries that is cleared while the credential is still rejected, when the feature runs again, then the stopped step or member is dispatched four times and the run halts again with the same needs-human halt.

### Done When

- [ ] After a serial halt and a cleared marker, the next run's first dispatch is the stopped step.
- [ ] After a group halt and a cleared marker, the next run dispatches only the stopped member.
- [ ] A second run against a still-rejected credential ends in the same halt after four dispatches.
