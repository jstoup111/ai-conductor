# Intake origin: let-halted-builds-prove-a-recovery-before-changing

Source-Ref: jstoup111/ai-conductor#3747
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3747 digest=bef0c02109fb78a51f5adb510e0b78a1e9866d39f4fe70ec240357d1c82de1ba >>>
## Desired outcome

- For an eligible task-evidence halt, the harness can try one bounded candidate repair in isolation, using the verifier that owns the evidence. Start with the post-rebase incident as a replay case.
- A failed or interrupted rehearsal leaves live task state, branches, approvals, and external systems untouched. It reports the failed check so the operator can act on it.
- A passing rehearsal permits only the specific preauthorized repair. If the live revision or relevant evidence changes, the proposal expires. After applying it once the original gate verifies the live state before the feature resumes.
- Missing behavioral proof, a required human decision, and a scope or coverage waiver cannot be manufactured by rehearsal. Restarting the daemon cannot reapply the repair or refresh the attempt allowance.
- The existing event history shows what was tried, its evidence, and whether it advanced the live gate.
<<< END INBOUND >>>
