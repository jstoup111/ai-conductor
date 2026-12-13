**Status:** Accepted

# Stories: bound repeated rate-limit waits and record them on every step path (#3545)

Technical track; no PRD. Acceptance criteria derive from issue #3545's desired outcomes 3, 4 and 5
(outcomes 1 and 2 shipped in #3546) and `adr-2026-07-05-daemon-rate-limit-episode-coordinator` decision 3 as amended 2026-12-13.

Terms. A rate-limit wait is *dated* when the rate-limited step result carries a `deadline` and
*undated* otherwise; a duration-only message with no parsed deadline is undated. "Daemon run" means a
conductor constructed with `daemon: true` and `mode: 'auto'`. "Did work" means the Claude terminal
record reports a turn count above zero; "no work done" means a turn count of zero or no parsed turn
count.

Approved by the operator on 2026-12-13: undated limit 3, dated backstop 30, separate from the retry
budget, both step paths; the Claude plain rate-limit signature matches an error-prefixed line, with
today's loose match kept for a non-zero exit with no work done. Accepted assumption (operator,
2026-12-13, inferred from the repository's 401 and 404 samples): a genuine Claude 429 or overloaded
failure is printed on a line that starts with `Error` or `API Error`. The repository holds no
captured sample of one.

## Story 1: Every rate-limit wait in a validation group is recorded

As the operator watching a daemon run, I want a validation-group member's rate-limit wait to appear as a `rate_limit` event, so I see a wait and not a generic failure.

### Acceptance Criteria

#### Happy Path
- Given a validation-group branch whose step result is rate-limited with a deadline, when the branch waits, then its lifecycle observer receives exactly one rate-limit wait observation naming the member, the wait in whole seconds, and that deadline, before the member is dispatched again.
- Given a daemon run whose built-in validation group has a member that is rate-limited once and then passes, when the run completes the group, then exactly one `rate_limit` event is emitted for that wait carrying `waitSeconds` and `deadline`, and it is emitted before the member's second dispatch.
- Given a daemon run whose configured validation group has a member that is rate-limited once and then passes, when the run completes the group, then exactly one `rate_limit` event is emitted for that wait carrying `waitSeconds` and `deadline`.

#### Negative Paths
- Given a validation-group branch whose rate-limited result reports usage exhaustion for provider `codex`, when the branch waits, then the rate-limit wait observation carries reason `usage-exhausted` and provider `codex` and contains none of the provider's output text.
- Given a validation-group branch whose step result fails without being rate-limited, when the branch retries, then its lifecycle observer receives no rate-limit wait observation.

### Done When
- [ ] A group-core test observes one rate-limit wait observation per wait, with the member, wait seconds, deadline, and the closed reason and provider fields, and none for an ordinary failure.
- [ ] Conductor tests observe one `rate_limit` event per group-member wait for a built-in group and for a configured group.

## Story 2: A step that keeps being classified as rate-limited halts after a bounded number of waits

As the operator of a daemon run, I want a step that is classified as rate-limited again and again to stop and name itself, so a misclassified or stuck step cannot re-run for hours.

### Acceptance Criteria

#### Happy Path
- Given the rate-limit wait bound with no waits recorded, when three undated waits are recorded, then a fourth undated rate-limited result is refused with kind `undated` and count 3, and when a result that is not rate-limited is recorded in between, the count starts again from zero.
- Given the rate-limit wait bound with no waits recorded, when thirty dated waits are recorded, then a thirty-first dated rate-limited result is refused with kind `dated` and count 30, while three recorded undated waits do not refuse a dated result.
- Given a daemon run in the serial loop whose step runner returns a rate-limited result with no deadline on every dispatch, when the run ends, then the step was dispatched exactly four times, exactly three `rate_limit` events were emitted, `.pipeline/HALT` names the step and contains `rate-limited` and `3 consecutive waits`, and `.pipeline/HALT.class` is `needs-human`.
- Given a validation-group branch whose step runner returns a rate-limited result with no deadline on every dispatch, when the branch settles, then the runner was invoked exactly four times and the outcome is `no-verdict` with a reason containing `rate-limit waits exhausted` and `3 consecutive waits`.
- Given a daemon run whose validation-group member is rate-limited with no deadline on every dispatch, when the run ends, then `.pipeline/HALT` names the group, names the member, and contains `rate-limit waits exhausted`, and `.pipeline/HALT.class` is `needs-human`.

#### Negative Paths
- Given a daemon run in the serial loop whose step runner returns a rate-limited result carrying a deadline on every dispatch, when the run ends, then the step was dispatched exactly thirty-one times, `.pipeline/HALT` names the step and contains `30 consecutive waits`, and `.pipeline/HALT.class` is `needs-human`.
- Given a daemon run in the serial loop with `maxRetries: 3` whose step runner returns three undated rate-limited results and then fails ordinarily on every later dispatch, when the run ends, then the step was dispatched six times in total, so the three waits consumed none of the three allowed attempts.
- Given a daemon run in the serial loop whose step runner returns two undated rate-limited results, then one ordinary failure, then two more undated rate-limited results, then success, when the run ends, then no `.pipeline/HALT` is written and the step completes.
- Given a validation-group branch whose step runner returns three undated rate-limited results and then passes, when the branch settles, then the outcome is a `pass` verdict and the runner was invoked exactly four times.
- Given a validation-group branch whose step runner returns a rate-limited result carrying a deadline on every dispatch, when the branch settles, then the runner was invoked exactly thirty-one times and the outcome is `no-verdict` with a reason containing `30 consecutive waits`.

### Done When
- [ ] Unit tests of the wait bound assert the undated limit of 3, the dated limit of 30, independent counts, and the reset on a result that is not rate-limited.
- [ ] Serial-loop conductor tests observe the dispatch counts, the `rate_limit` event count, and a `needs-human` HALT naming the step for both the undated and the dated bound.
- [ ] Group-core and conductor tests observe the `no-verdict` outcome and the `needs-human` HALT naming the group and member.

## Story 3: A failed Claude step is not rate-limited just because its output quotes limit wording

As the operator, I want the Claude adapter to treat only error text the CLI or API wrote as a rate limit, so a step that failed for another reason is judged as a failure.

### Acceptance Criteria

#### Happy Path
- Given a Claude dispatch that exits non-zero with a turn count of 5 and a terminal result whose first line is ordinary prose and whose later text quotes `Error 429: rate limit exceeded` and `overloaded`, when the adapter classifies it, then `rateLimited` is not true.
- Given a Claude dispatch that exits non-zero with a turn count of 5 and a terminal result starting `API Error: 429` followed by a JSON error body, when the adapter classifies it, then `rateLimited` is true.
- Given a Claude dispatch that exits non-zero with a turn count of 5 and a stderr line starting `API Error: 529` and containing `Overloaded`, when the adapter classifies it, then `rateLimited` is true.
- Given a Claude dispatch that exits non-zero with a turn count of 5 and a stderr line `Error: rate limit exceeded, please retry later` after an unrelated first stderr line, when the adapter classifies it, then `rateLimited` is true.

#### Negative Paths
- Given a Claude dispatch that exits non-zero with a turn count of 0 and stdout `rate limit exceeded` with no error prefix, when the adapter classifies it, then `rateLimited` is true.
- Given a Claude dispatch that exits non-zero with no parsed turn count and stderr `request failed with status 429`, when the adapter classifies it, then `rateLimited` is true.
- Given a Claude dispatch that exits non-zero with a turn count of 5 and a stderr line starting `Error: ENOENT` that contains none of `429`, `529`, `rate limit`, or `overloaded`, when the adapter classifies it, then `rateLimited` is not true.
- Given a Claude dispatch that exits zero with a turn count of 5 and a terminal result starting `API Error: 429`, when the adapter classifies it, then `rateLimited` is not true.
- Given a Claude dispatch that exits zero with a terminal result starting `You've hit your session limit · resets 3:20pm (America/New_York)`, when the adapter classifies it, then `rateLimited` is true, as it is today.

### Done When
- [ ] Claude provider tests assert the error-prefixed-line match for result text and stderr lines when the session did work, and no match for quoted wording in prose.
- [ ] Claude provider tests assert the loose match is kept for a non-zero exit with no work done, and that zero-exit and session-limit classification are unchanged.
