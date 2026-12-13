# Intake origin: finish-phase-validator-re-opens-prd-audit-indefini

Source-Ref: jstoup111/ai-conductor#3326
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3326 digest=3dca85c58e9c96939e8bf04eebee47cf40746da498f3740bbd9cd3833c329d3e >>>
## Desired outcome

- A `PLAN_GAP` grade halts the feature with class `plan-gap` on its first occurrence, so an operator can amend the artifact.
- The same unchanged finding cannot re-run a finish-phase validator indefinitely: it is bounded by the per-gate kickback cap (2).
- The kickback count shown in the log increases on each re-open (`×1`, `×2`, ...) instead of staying at `×1`.
<<< END INBOUND >>>
