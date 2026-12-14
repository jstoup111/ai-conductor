# Track: Bound stale citations across remediation cases

Track: technical

Scope boundary: For jstoup111/ai-conductor#3739, bound all stale citations by the same
stalled BUILD child without task progress, including alternating and entirely distinct
case IDs. Preserve classification, ordinary BUILD retries, remediation budgets and
unrelated stall paths. Task completion resets both counts. Restarting the engine or
retrying through the daemon preserves them.

Keep the consecutive same-case rule (mechanical halt on three, needs-human from four).
Also count stale citations across cases using the existing event history. Halt mechanically
on five and require human intervention from six. Apply the stronger outcome when both
limits apply. A change of case resets only the same-case count.

This is shared engine recovery policy. Stories specify the behavior without a PRD.
