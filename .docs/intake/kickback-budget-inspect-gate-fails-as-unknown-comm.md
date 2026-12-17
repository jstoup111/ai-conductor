# Intake origin: kickback-budget-inspect-gate-fails-as-unknown-comm

Source-Ref: jstoup111/ai-conductor#3315
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3315 digest=8926abe7836714a56ebf0d86b9b5385b91818017c393ae90e702277622a050f3 >>>
## Desired outcome

- `kickback-budget inspect --gate <g>` either works (scoped to that gate) or fails with a message naming the rejected flag.
- Any malformed `kickback-budget` invocation reports which argument was wrong, and never says "unknown command" or prints the `conduct inline` hint.
- Valid invocations behave exactly as they do today.
<<< END INBOUND >>>
