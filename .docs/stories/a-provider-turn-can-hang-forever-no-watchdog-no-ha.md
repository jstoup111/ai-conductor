**Status:** Accepted

# Stories: End a provider attempt that is both silent and idle (#1455)

Technical track. Design: `adr-2026-12-13-dead-provider-turn-ending` and
`adr-2026-07-30-provider-preparation-lifecycle-supervision` as amended. "The setting" means the
`provider_dead_turn` configuration block. "Silent" means no provider output was observed. "Idle"
means the CPU time of the spawned provider process and its live descendants grew by less than
`max_cpu_percent` of wall time between samples. "Supervised provider step" means a step or
auxiliary dispatch that runs under the step runner's provider lifecycle supervision boundary.
"Ended" means the invocation's cancellation signal was aborted by the dead-turn monitor.

## Story 1: A silent and idle provider attempt is ended and fails as provider-timeout

As an operator running the daemon unattended, I want a provider attempt that is doing nothing to
be ended and retried so that one dead connection cannot stop the queue for hours.

### Acceptance Criteria

#### Happy Path
- Given the setting with `end_after_minutes` and a supervised provider step whose provider is silent and idle, when the end threshold elapses, then the invocation's cancellation signal is aborted and the step attempt returns a failure whose first output line begins `provider-timeout:` and names the idle minutes and the CPU seconds observed, and which carries a typed provider-timeout marker holding the same two values.
- Given an attempt ended this way, when the event ledger is read, then it holds exactly one `provider_dead_turn` event with action `end_attempt` for that attempt, naming the step, the provider, the attempt identity, the idle minutes and the CPU seconds observed.
- Given a non-build step whose first attempt returned the `provider-timeout:` failure and whose retry budget allows another attempt, when the conductor handles the failure, then the step is dispatched a second time, the ledger holds a `step_retry` event for the step, and no HALT file exists.
- Given a supervised dispatch of the `build` step that carries the caller's own per-attempt cancellation signal, the setting with `end_after_minutes`, and a silent, idle provider, when the end threshold elapses, then the provider invocation is aborted, the result's first output line begins `provider-timeout:`, and the caller's own signal is not aborted.
- Given the conductor's first build attempt returned the `provider-timeout:` failure while the build progress watcher is enabled, when the attempt settles, then the ledger holds no `build_active_stall` event and the build step is dispatched a second time.

#### Negative Paths
- Given a non-build step with `max_retries` of 2 whose every attempt returned the `provider-timeout:` failure, when the second attempt has failed, then the provider was dispatched exactly twice for the step and the ledger holds a `step_failed` event for the step whose error begins `provider-timeout:`.
- Given a second attempt that follows an ended first attempt, when the second attempt has been silent and idle for less than the end threshold, then it is not ended, because idle time is not carried from one attempt to the next.
- Given an attempt ended this way, when the provider lifecycle state is read, then no lifecycle recovery replacement was consumed and no HALT was written by the supervision boundary.
- Given the caller's own cancellation signal aborts before the end threshold, when the invocation settles, then the result is the existing cancelled result, its output does not begin `provider-timeout:`, and no `provider_dead_turn` event with action `end_attempt` is emitted.
- Given an attempt ended this way while a fallback provider candidate is configured, when the attempt settles, then no further candidate was invoked inside that attempt.

### Done When
- [ ] A step-runner test drives a supervised dispatch with a silent provider and an idle CPU sampler past the end threshold and observes the abort, the `provider-timeout:` result and the `end_attempt` event.
- [ ] A conductor test observes the second dispatch and the `step_retry` event after a `provider-timeout:` first attempt, and the `step_failed` event when every attempt returns it.
- [ ] One test per negative path above observes the stated outcome.

## Story 2: A working or unmeasurable provider is never ended

As an operator, I want a provider that is working, or whose activity cannot be measured, to be left
alone so that turning the setting on cannot kill real work.

### Acceptance Criteria

#### Happy Path
- Given the setting and a supervised provider step whose provider is silent while its process tree's CPU time grows by at least `max_cpu_percent` of wall time between samples, when more than the end threshold elapses, then the attempt is not ended, no `provider_dead_turn` event is emitted, and the provider's eventual result is returned unchanged.
- Given the setting and a provider whose CPU time does not grow but which emits output at intervals shorter than the warning threshold, when more than the end threshold elapses, then the attempt is not ended and no `provider_dead_turn` event is emitted.
- Given a spawned provider whose own CPU time does not grow while a descendant process of it accrues CPU time, when the process tree is sampled, then the sampled total includes the descendant's CPU time.

#### Negative Paths
- Given the setting and an adapter that reported no process id at spawn, when a silent provider passes the end threshold, then the attempt is not ended and the ledger holds exactly one `provider_dead_turn` event with action `unavailable` for that invocation.
- Given the setting and a CPU sample that fails or a host platform the sampler does not support, when a silent provider passes the end threshold, then the attempt is not ended and the ledger holds exactly one `provider_dead_turn` event with action `unavailable` for that invocation.
- Given a silent provider whose sampled CPU total is lower than the previous sample, when the next tick runs, then the idle clock restarts and the attempt is not ended at the end threshold counted from spawn.
- Given a silent, idle provider and a poll tick that arrives more than three poll intervals after the previous tick, when that tick runs with more than the end threshold elapsed since spawn, then the idle clock restarts and neither a `warn` nor an `end_attempt` event is emitted on that tick.
- Given a provider that was silent and idle past the warning threshold and then emits output, when a further silent, idle period shorter than the end threshold follows, then the attempt is not ended.

### Done When
- [ ] Step-runner tests with a fake timer and a fake CPU sampler observe no abort and no event for the CPU-active case and for the output-active case.
- [ ] A sampler test against a process tree fixture observes the descendant's CPU time in the total.
- [ ] One test per negative path above observes no abort and the stated event count.

## Story 3: A stalled provider turn is announced before it is ended

As an operator reading the daemon log, I want a line that says a provider has gone silent and idle
so that I can see the stall without inspecting the process table.

### Acceptance Criteria

#### Happy Path
- Given the setting with both thresholds and a supervised provider step whose provider is silent and idle, when the warning threshold elapses, then the ledger holds one `provider_dead_turn` event with action `warn` naming the step, the provider, the attempt identity and the idle minutes, and that event precedes any `end_attempt` event for the same attempt.
- Given the setting with `warn_after_minutes` alone, when a silent, idle provider passes the warning threshold and stays silent and idle for a further ten times that threshold, then exactly one `warn` event is emitted and the attempt is not ended.
- Given the setting with only `end_after_minutes` of 40, when a silent, idle provider has been idle for 20 minutes, then a `warn` event is emitted.
- Given a persisted `provider_dead_turn` event with action `warn`, when the daemon log renders it, then the line names the step and the provider, states the idle minutes with no output and no CPU activity, and names the action.

#### Negative Paths
- Given an idle episode that has already emitted its `warn` event, when further ticks pass without a restart of the idle clock, then no second `warn` event is emitted for that episode.
- Given a provider that was warned, then emitted output, then became silent and idle again, when a full warning threshold of new idle time has passed, then a second `warn` event is emitted and it reports the idle minutes of the new episode.

### Done When
- [ ] A step-runner test observes the `warn` event before the `end_attempt` event in the persisted ledger.
- [ ] A daemon log rendering test observes the warning line for a `provider_dead_turn` event.
- [ ] One test per remaining criterion above observes the stated event count.

## Story 4: The setting is opt-in and validated

As a project maintainer, I want nothing to change until I configure the setting, and a mistake in
it to be reported, so that an upgrade cannot introduce a kill and a typo cannot disable the bound.

### Acceptance Criteria

#### Happy Path
- Given a configuration with no `provider_dead_turn` block, when a supervised provider step runs with a provider that is silent and idle for any length of time, then the CPU sampler is never called, no `provider_dead_turn` event is emitted, no cancellation is raised by the supervision boundary, and the provider's eventual result is returned unchanged.
- Given a block that sets only `end_after_minutes` to 45, when the configuration is resolved, then the resolved values are a warning threshold of 22.5 minutes, an end threshold of 45 minutes, `max_cpu_percent` 1 and `poll_seconds` 60.

#### Negative Paths
- Given a block that sets neither `warn_after_minutes` nor `end_after_minutes`, when a supervised provider step runs, then the CPU sampler is never called and no `provider_dead_turn` event is emitted.
- Given a block whose `warn_after_minutes` is not below its `end_after_minutes`, when the configuration is validated, then validation reports an error that names `provider_dead_turn.warn_after_minutes`.
- Given a block with a threshold that is zero, negative, not a number or not finite, a `max_cpu_percent` that is not above 0 and at most 100, or a `poll_seconds` that is not a positive number, when the configuration is validated, then validation reports an error that names the offending key.
- Given a block whose `poll_seconds` is longer than its warning threshold, when the configuration is validated, then validation reports an error that names `provider_dead_turn.poll_seconds`.
- Given a block that contains a key other than the four defined keys, when the configuration is validated, then the unknown key is reported the way an unknown key in the `build_progress` block is reported.

### Done When
- [ ] A step-runner test with the block absent observes zero sampler calls, zero `provider_dead_turn` events and the provider result unchanged.
- [ ] Configuration tests observe the resolved defaults and one error per invalid input above.
