# Intake origin: prd-audit-refusal-rework-halts-remediation-planner

Source-Ref: jstoup111/ai-conductor#3722
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3722 digest=487e6232450eecfa521ae3356293914ea107f54c8c30edc9d407f08b2428f5d3 >>>
## Desired outcome

- A prd_audit OVER_SCOPE refusal routes to BUILD rework with a planned remediation task, with no planner contract rejection.
- When the planner returns a structurally invalid result for a prd_audit finding, the retry prompt or halt names the offending field, so a retry can succeed or the operator knows it is an engine defect.
<<< END INBOUND >>>
