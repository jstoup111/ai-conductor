# Complexity: Bound stale citations across remediation cases

Tier: S

The engine can derive the cumulative count from the existing stale-citation events
for the stalled child and completed-task count. The change extends one retry decision
with two thresholds. It introduces no new data model, external integration, permission
check or independent state machine. Two stories should cover escalation and recovery,
including restart, progress reset and interaction with the existing same-case limit.
