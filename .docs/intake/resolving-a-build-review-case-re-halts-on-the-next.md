# Intake origin: resolving-a-build-review-case-re-halts-on-the-next

Source-Ref: jstoup111/ai-conductor#3732
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3732 digest=ba016b29b4fc47829406c0dba975c03fc0ea597bd6825222f42c3da7cb4e8385 >>>
## Desired outcome

- After an operator resolves the case named in a repeat halt and clears it, an open case the remediation plan routed to BUILD gets a BUILD dispatch before build_review halts on it again.
- A single repeat halt names every open already-attempted case it would halt on in that lap, not one per halt.
- An operator can see from the halt whether resolving the named case will dispatch BUILD or only advance to the next case.
- A feature whose open cases have all been resolved by the operator proceeds past build_review without another case-repeat halt from that same lap.
<<< END INBOUND >>>
