# Conflict check for #3728

**Verdict:** CLEAN

## Pairs examined

**Story 1 and Story 2.** Story 1 keeps the latest observation for each child in memory. Story 2 reads that observation when a child dies. Story 1's negative path stops recording a sample for an exited child; it does not discard the last observation before Story 2 has used it, because Story 2 reads at the exit and Story 1 acts at the next tick. No conflict.

**Story 1 and Story 3.** Story 3 identifies the previous daemon from daemon-source samples. Story 1 adds executor-child samples to the same ledger. Story 1's daemon-source criterion and Story 3's reliance on source keep a child's sample from being read as a daemon's. Story 1 also adds the `interval` samples Story 3 requires before it will assess a pid. No conflict.

**Story 2 and Story 3.** When `systemd-oomd` kills the daemon's control group, the children die with the supervisor and Story 2 records nothing, because no supervisor is left to observe the exits. Story 3 records the daemon's death at the next start. The two stories never record the same process: Story 2 covers process `executor-child` and Story 3 covers process `daemon`. No conflict.

**Deliberate termination.** Story 2 records nothing for a child the supervisor terminated. Story 3 records nothing for a daemon that wrote a shutdown sample. A shutdown drain satisfies both at once. No conflict.

## Accepted stories on main

The exit-witness and daemon memory stories of #2079 require a `daemon_exited` record written by the wrapper and step-boundary samples with their existing fields. Story 1 keeps the step-boundary sample's fields and Story 3 reads the witness without changing who writes it. The pinned-executor stories of #2392 require that a child that exhausts its heap fails alone as an `error` outcome. Story 2 keeps that outcome and its reason. No accepted criterion is contradicted.
