**Status:** Accepted

# Final child telemetry at process exit

## Story 1: Deliver queued events before collecting an exited child

**Requirement:** jstoup111/ai-conductor#3650, all three outcomes

As a daemon operator, I want the last events of a dispatch visible even if its child exits immediately after sending them, so I can tell how the work ended.

### Acceptance Criteria

#### Happy Path
- Given a child that sends feature events and exits immediately, when the supervisor sees exit before those queued events and receives them before IPC disconnect within the teardown allowance, then the supervisor feature bus and the dispatch's enabled OTel visualizer each receive every eligible feature event once in send order before collection.
- Given a child whose IPC disconnect arrives before process exit, when the child exits, then the supervisor collects the dispatch once without waiting out the teardown allowance.

#### Negative Paths
- Given an exited child with no terminal outcome whose IPC channel never disconnects, when the existing teardown allowance expires, then the supervisor finishes collecting that dispatch once with the existing exit error and sends no further work to the dead process.
- Given a dispatch already collected after disconnect or timeout, when a further child feature event arrives, then neither the supervisor feature bus nor the dispatch's OTel visualizer receives it.

### Done When
- [ ] An injected child and real supervisor broker produce matching ordered event lists on the feature listener and visualizer with teardown after the final event.
- [ ] A virtual clock records one dispatch end and the expected result for each order of exit and disconnect and for a missing disconnect.
- [ ] The outbound child message count stays fixed after exit, and a sentinel event injected after collection leaves both subscriber lists unchanged.
