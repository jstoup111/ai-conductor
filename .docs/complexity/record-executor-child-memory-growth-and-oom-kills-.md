# Complexity: Record executor-child memory growth and OOM kills on the event spine

Tier: M

The issue is labelled `size: S`. The operator approved Tier M on 2026-12-13 after adding a requirement that every out-of-memory kill of an executor-child or the daemon be recorded with its cause.

The work crosses three boundaries inside the daemon. A timer in the supervisor reads process memory from the operating system. The child exit path and the daemon start path each consult the system journal through a new bounded process boundary. Both paths record a new event that the daemon log renders. One approved decision record changes: the pinned-executor record said the memory sampler measures only the supervisor. This warrants a lightweight architecture review. The scope stays within the daemon's existing memory sampler, child executor adapter and start sequence.

Delivery: Single implementation PR. The plan declares no slices.
