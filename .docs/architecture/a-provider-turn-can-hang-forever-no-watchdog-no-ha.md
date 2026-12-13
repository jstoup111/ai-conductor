# Flow: Ending a dead provider turn (#1455)

**Last updated:** 2026-12-13
**Scope:** How the engine decides that a spawned provider attempt is dead, warns, and ends it.
The decisions are in `adr-2026-12-13-dead-provider-turn-ending`.

Covered:
- where the dead-turn monitor lives and when it exists;
- the two signals it combines and what counts as unknown;
- the warning, the end of the attempt, and the path the failed attempt takes.

Out of scope:
- preparation timeout before spawn (unchanged);
- the build active-stall bound (unchanged);
- provider dispatch that does not run under lifecycle supervision.

## Definitions

- **Dead-turn monitor.** One in-process object per spawned provider invocation. It exists only
  when the `provider_dead_turn` configuration block sets a threshold.
- **Idle.** No provider output has been observed, and the CPU time of the provider process and
  its live descendants has grown by less than the configured share of wall time, since the idle
  clock last restarted.
- **Unknown.** The adapter reported no process id, or a CPU sample failed or is unsupported on
  the host. Unknown counts as activity.

## Diagram

```mermaid
flowchart TD
    D["Provider step dispatch enters lifecycle supervision"] --> C{"provider_dead_turn threshold configured?"}
    C -- "no" --> RUN0["Run the provider as today; no monitor, no sampling"]
    C -- "yes" --> SP["Adapter spawns the provider and reports its process id"]
    SP --> M["Dead-turn monitor starts its idle clock for this invocation"]
    M --> T{"Poll tick"}
    T --> L{"Tick arrived late enough to mean host suspend?"}
    L -- "yes" --> RST["Restart the idle clock"]
    L -- "no" --> O{"Output since last tick?"}
    O -- "yes" --> RST
    O -- "no" --> S{"CPU sample of the child process tree"}
    S -- "unknown" --> UNK["Emit one provider_dead_turn 'unavailable' event; restart the idle clock"]
    S -- "grew at or above the share" --> RST
    S -- "below the share" --> I{"Idle time reached?"}
    I -- "below warn threshold" --> T
    I -- "warn threshold, not yet warned" --> W["Emit provider_dead_turn 'warn' on the event spine"]
    W --> T
    I -- "end threshold configured and reached" --> E["Emit provider_dead_turn 'end_attempt'; abort the invocation's cancellation signal"]
    RST --> T
    UNK --> T
    E --> K["Adapter terminates its child; supervision returns a failed result with reason provider-timeout"]
    K --> R["Ordinary failed-attempt path: step retry within max_retries, then the existing exhaustion handling"]
    R --> D
```

## Legend

- Diamonds are engine decisions made from in-process facts and from the process table entries of
  the engine's own child, looked up by process id. No process is found by name.
- The monitor is stopped when the invocation settles for any reason. Nothing is persisted, so a
  retry, a fallback candidate or a daemon restart starts a new idle clock.
- The event rides the existing spine: the `ConductorEvent` union, `EventPersister`, and the
  daemon log renderer.
