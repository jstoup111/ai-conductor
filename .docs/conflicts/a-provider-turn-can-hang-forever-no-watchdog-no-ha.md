# Conflict Check: End a provider attempt that is both silent and idle (#1455)

**Date:** 2026-12-13
**New stories:** `.docs/stories/a-provider-turn-can-hang-forever-no-watchdog-no-ha.md` (4 stories)
**Result:** passed. Zero blocking conflicts. Three overlaps were found and resolved during this
pass; none remains. No ADR was superseded.

**ADR corpus:** repo-wide, 404 ADR files. Narrowed by subject (output silence, heartbeat, provider
process exit, cancellation, spawn notification, in-flight step signals, retry budget) to 25, of
which 8 were examined closely:
- provider lifecycle and activity: `adr-2026-07-30-provider-preparation-lifecycle-supervision`
  (with this spec's amendment note), `adr-2026-07-10-intra-step-build-progress-events`,
  `adr-2026-08-19-live-provider-stream-observation`;
- retries and halts: `adr-2026-07-05-retry-as-escalation-ladder`,
  `adr-2026-07-12-progress-aware-build-halt`,
  `adr-2026-08-05-every-dispatch-outcome-leaves-an-operator-lever`;
- concurrent dispatch: `adr-2026-07-10-concurrent-group-core`,
  `adr-2026-07-10-validation-group-join`.

Narrowed out after a look (17): pidfile-lock-daemon-liveness, async-intake-queue, the OTel
exporter, reactive-model-fallback-ladder, daemon-rate-limit-episode-coordinator,
s-tier-pipeline-knobs, heartbeat-lease-deferred, stale-claim-staleness-window-default,
build-settle-outcome-stamp, publication-progress-is-its-own-disposition,
pipeline-owned-closeout-timestamps, acceptance-red-lifecycle, fail-closed-intake-ledger-durability,
engine-managed-build-review-rubric-branches, daemon-dispatcher-executor-seam,
operator-route-round-for-closed-stacked-children. Their matches were on the words heartbeat or
retry in an unrelated sense (daemon liveness, intake claims, rate-limit episodes).

**Story corpus:** 708 files. Narrowed by subject to 29; 6 examined in the relevant part:
`daemon-build-review-can-wedge-before-provider-laun.md`,
`daemon-records-that-a-build-is-not-advancing-head-.md`,
`non-build-step-in-flight-renders-as-unchanged-buil.md`,
`show-provider-activity-age-on-the-build-quiet-warn.md`,
`daemon-park-does-not-stop-retries-inside-an-alread.md`,
`capture-grader-exit-code-and-signal-auto-park-grad.md`.

Every pair sharing a behaviour, setting, state field or event was checked in both directions.

## Resolved overlaps

| # | Existing artifact | Overlap | Resolution |
|---|---|---|---|
| 1 | `adr-2026-07-30-provider-preparation-lifecycle-supervision` decision 4 (output silence has no termination authority) and decision 5 (recovery never consults external discovery); its accepted consequence that a wedged process after spawn is not ended | The new stories end a spawned provider | The ADR is amended with operator approval (2026-12-13): silence alone still has no authority; reading the CPU time of the engine's own child by process id is stated to be outside decision 5; a new decision 9 names the opt-in dead-turn authority. With the setting absent every existing statement holds. |
| 2 | `daemon-build-review-can-wedge-before-provider-laun.md` Story TI-4: a provider that emits nothing beyond any threshold and later returns is accepted; no production path turns silence into termination | True only while the setting is absent | The happy-path criterion now states that `provider_dead_turn` is not configured, and the Done-when line names the dead-turn end as a distinct authority that needs idle CPU evidence as well as silence. |
| 3 | `daemon-records-that-a-build-is-not-advancing-head-.md`: with `active_stall_action: end_attempt` and a stale heartbeat, "the attempt is not ended" | A quiet build attempt can now be ended by the dead-turn monitor, though still never by the active-stall bound | The criterion now says the active-stall bound does not end the attempt. The build watcher is unchanged, and Story 1 states that a build attempt ended as a dead turn emits no `build_active_stall`. |

## Examined, no conflict

- `adr-2026-08-19-live-provider-stream-observation` describes the stream observer as carrying the
  contract `onActivity` and `onSpawn` already carry: a callback that cannot affect dispatch. That
  stays true. The adapters gain no authority, the stream observer is not read by the monitor, and
  the only authority is the supervision boundary's cancellation signal.
- `adr-2026-07-10-intra-step-build-progress-events` decisions 8 and 9: a `quiet` tick never arms
  the active-stall bound, and the watcher never ends an attempt from silence. Unchanged.
- `adr-2026-07-05-retry-as-escalation-ladder` and `adr-2026-07-12-progress-aware-build-halt`: an
  ended attempt is an ordinary failed attempt, so their rules decide what the retry does.
- `adr-2026-08-05-every-dispatch-outcome-leaves-an-operator-lever`: no new stop is added. An
  exhausted step stops through the existing path with its existing marker.
- Concurrent groups: each member dispatch has its own invocation and so its own monitor. Ending one
  member is that member's failure and is joined as any member failure is.
- `non-build-step-in-flight-renders-as-unchanged-buil.md` and
  `show-provider-activity-age-on-the-build-quiet-warn.md`: `step_in_flight` and `build_no_progress`
  keep their meaning and their rendering. The new event is separate and is emitted only when the
  setting is configured.
- `daemon-park-does-not-stop-retries-inside-an-alread.md`: the park boundary is consulted between
  attempts as today; an ended attempt reaches it like any failed attempt.
- `capture-grader-exit-code-and-signal-auto-park-grad.md`: provider exit facts are recorded for a
  cancelled invocation as they are today.
