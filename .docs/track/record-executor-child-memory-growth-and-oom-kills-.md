# Track: Record executor-child memory growth and OOM kills on the event spine

Track: technical

Scope boundary: The daemon samples the memory of every executor-child and of itself on a timer and records the samples on the existing `daemon_memory_sample` event. When an executor-child dies from a kill the supervisor did not send, or the previous daemon died without a deliberate stop, the engine checks the system journal and records the death on the event spine and in the daemon log as an out-of-memory kill, a heap exhaustion, unexplained, or unconfirmed. The work adds no memory limit, no threshold action and no OpenTelemetry instrument. The boundary fingerprint is not changed: PR #3776 already bounded its memory, and release binaries under Codex provider state stay fully fingerprinted.

The operator approved this scope and approach for jstoup111/ai-conductor#3728 on 2026-12-13. The change is harness observability inside the daemon. It has no product surface, so the track is technical.
