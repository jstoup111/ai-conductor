# Implementation Plan: Collect final child events before detaching the dispatch

**Date:** 2026-12-13
**Design:** Technical track, jstoup111/ai-conductor#3650
**Stories:** [Final child telemetry at process exit](../stories/child-executor-may-detach-before-its-final-ipc-eve.md)
**Conflict check:** Small tier. No conflicting requirement identified.

## Summary

Three tasks separate process exit from telemetry detachment, bound the wait on a broken channel and guard the collection boundary.

## Technical Approach

Verified on Node v26.7.0 with two local child processes under load. In five trials a child sent 100 IPC messages and exited in the last send callback. The parent saw zero messages at exit and all 100 by close. On main at d19de3f416 the executor calls finish on exit and the broker marks the attachment detached synchronously on close. This loses the queued events. The regular outcome handshake already closes the visualizer while the child can still persist renderer errors. Preserve that handshake.

Use the existing broker's split between aborting coordination and detaching subscribers. When a child dies first, stop all outbound work immediately and allow pending telemetry through until disconnect or the existing deadline. Keep the existing ConductorEvent schema and event eligibility rules, including suppression of child copies of supervisor dispatch lifecycle events. This changes no OTel ownership under adr-2026-11-07-child-projected-dispatch-otel. The supervisor visualizer remains the fallback where negotiation exists. Never instantiate a second visualizer. Preserve any existing projected meter forwarding while the attachment remains open. Keep process death attribution at exit.

Use injected IPC delivery, the real broker and a fake clock. The FixtureChild in executor-parity.integration.test.ts models exit and disconnect independently. Extend it locally as needed, with deterministic event ordering and no subprocess. The two normal exit orders and both exceptional cases have direct lower-layer proof, so no separate system spec is needed.

## Prerequisites

The existing broker already separates coordination cancellation from subscriber detach. No new module, protocol, dependency or migration is required.

## Tasks

### Task 1: Preserve queued telemetry until disconnect
**Story:** Story 1, S1.1 and S1.2
**Type:** happy-path

**Steps:**
1. In executor-parity.integration.test.ts use FixtureChild, episodeFixture and the real broker as in runChildProcess. Drive execute with an injected child and use the broker attachment's feature listener and attachFeatureOtelVisualizer hook to record delivery and stop order. Queue two distinct valid feature messages before exit but deliver only after exit, then disconnect. Also reverse exit and disconnect. Confirm premature detach fails the first test through scoped-run.
2. Add an optional drainAfterExit method on ExecutorBrokerAttachment implemented by the production broker. Return the existing close promise immediately if closing. Otherwise mark the port dead, remove it from broadcasts, suppress replies and renderer-error sends, and use abortCoordination to release resources. Ignore queued hello and request envelopes only. Preserve normal inbound event eligibility and keep subscribers attached. Where projected meter messages are supported, keep their host open and process every eligible queued meter message on the existing supervisor meter until attachment close, then discard later ones. Cancellation of outstanding requests must leave this delivery intact. Resolve the drain through the existing idempotent close on disconnect, with a cancellable timer using the teardown allowance as a backstop. Attachments with only close still close directly.
3. In launch separate process exit from final collection. Immediately mark ended, cancel process timers and remove the child from running at exit. Guard delayed record callbacks, handshake, outcome acknowledgements and termination against sends or signals after exit. Preserve any outcome already received and the existing error classification otherwise. Await the attachment drain with teardownTimeoutMs before resolving dispatch completion. Keep the existing record publication and removal ordering. Preserve live outcome close and stop ordering without waiting for a disconnect the child cannot yet send.
4. Run affected scoped checks to GREEN and commit the drain and tests.

**Done when:**
- [test] Through createChildProcessFeatureExecutor.execute with the real broker, exit before delivery followed by disconnect within the allowance yields exactly the complete ordered list of eligible feature events once each on both the supervisor feature bus and the enabled dispatch OTel visualizer, with visualizer stop after the last event and before the single feature_dispatch_ended.
- [test] With disconnect before exit the same executor withholds dispatch end until exit, then resolves the dispatch once and emits one feature_dispatch_ended without advancing the teardown clock.
- [test] With a live terminal outcome the executor sends stop after visualizer close and before child exit, and returns that outcome unchanged after exit.

**Files likely touched:**
- src/conductor/src/engine/child-feature-executor.ts
- src/conductor/src/engine/executor-broker.ts
- src/conductor/test/engine/executor-parity.integration.test.ts

**Dependencies:** none

### Task 2: Bound a missing disconnect and prevent work after exit
**Story:** Story 1, S1.3
**Type:** negative-path

**Steps:**
1. Extend Task 1's FixtureChild integration with a missing disconnect and no outcome. Use fake timers and an injected short teardownTimeoutMs. Hold an eligible event until just before the deadline. Exercise a queued hello, a request, state broadcast and requestYield after exit. Capture sent messages and signals. Use scoped-run to expose any missed dead-port guard or incorrect deadline.
2. Keep one timeout per draining attachment, clear it on early close and let its expiry join the same close promise directly. Never start another grace period. Correct any uncovered outbound path in the owning executor or broker. Await pending work and restore timers in cleanup.
3. Confirm the scoped checks pass and commit the deadline proof and any required correction.

**Done when:**
- [test] With no terminal outcome and no disconnect, execute still forwards a queued event just before teardownTimeoutMs and at that deadline finishes collection once with one terminated feature_dispatch_ended and the original exit error including code and signal, without a second clock advance.
- [test] After exit the executor and broker send zero further messages or signals to the dead child, including no work order, reply, broadcast or yield, and requestYield returns false.

**Files likely touched:**
- src/conductor/test/engine/executor-parity.integration.test.ts
- src/conductor/src/engine/child-feature-executor.ts
- src/conductor/src/engine/executor-broker.ts

**Dependencies:** Task 1

### Task 3: Reject messages after either collection path
**Story:** Story 1, S1.4
**Type:** negative-path

**Steps:**
1. Reuse the FixtureChild cases in executor-parity.integration.test.ts with real attachment subscribers. After completion by disconnect and separately by timeout, inject a distinct valid sentinel event, repeat disconnect and advance the clock past any cancelled timer. Confirm delivery before collection as a positive control.
2. Run scoped checks. Keep the broker's detached guard and shared close promise authoritative. If either case leaks or closes twice, correct that path and confirm GREEN. Commit the regression cases.

**Done when:**
- [test] After each of disconnect collection and timeout collection, an eligible sentinel feature message injected through the child port changes neither the supervisor feature bus event list nor the dispatch OTel visualizer event list, which both contain the pre-collection control.
- [test] Repeated disconnect and advancing beyond the drain deadline leave the broker visualizer stop count and feature_dispatch_ended count at one each on both paths.

**Files likely touched:**
- src/conductor/test/engine/executor-parity.integration.test.ts
- src/conductor/src/engine/executor-broker.ts

**Dependencies:** Task 1, Task 2

## Integration Points

Task 1 owns dispatch entry through the broker to both subscribers. Task 2 owns timeout and dead-process behavior at that entry point. Task 3 owns post-collection rejection.

## Coverage Check

| Criterion | Task id(s) | Done when quote | Disposition |
| --- | --- | --- | --- |
| Story 1 happy: Given a child that sends feature events and exits immediately, when the supervisor sees exit before those queued events and receives them before IPC disconnect within the teardown allowance, then the supervisor feature bus and the dispatch's enabled OTel visualizer each receive every eligible feature event once in send order before collection. | 1 | "Through createChildProcessFeatureExecutor.execute with the real broker, exit before delivery followed by disconnect within the allowance yields exactly the complete ordered list of eligible feature events once each on both the supervisor feature bus and the enabled dispatch OTel visualizer, with visualizer stop after the last event and before the single feature_dispatch_ended." | diff-local |
| Story 1 happy: Given a child whose IPC disconnect arrives before process exit, when the child exits, then the supervisor collects the dispatch once without waiting out the teardown allowance. | 1 | "With disconnect before exit the same executor withholds dispatch end until exit, then resolves the dispatch once and emits one feature_dispatch_ended without advancing the teardown clock." | diff-local |
| Story 1 negative: Given an exited child with no terminal outcome whose IPC channel never disconnects, when the existing teardown allowance expires, then the supervisor finishes collecting that dispatch once with the existing exit error and sends no further work to the dead process. | 2 | "With no terminal outcome and no disconnect, execute still forwards a queued event just before teardownTimeoutMs and at that deadline finishes collection once with one terminated feature_dispatch_ended and the original exit error including code and signal, without a second clock advance." | diff-local |
| Story 1 negative: Given a dispatch already collected after disconnect or timeout, when a further child feature event arrives, then neither the supervisor feature bus nor the dispatch's OTel visualizer receives it. | 3 | "After each of disconnect collection and timeout collection, an eligible sentinel feature message injected through the child port changes neither the supervisor feature bus event list nor the dispatch OTel visualizer event list, which both contain the pre-collection control." | diff-local |
