# Intake origin: build-review-halts-needs-human-on-the-first-re-rai

Source-Ref: jstoup111/ai-conductor#3519
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3519 digest=d113be361c32294c7cd9806e219ced5acd98c815f727cc57ec64be1d531b7804 >>>
## Desired outcome

- When a re-raised case is a narrower leftover of an attempted repair, the feature gets another repair lap instead of halting needs-human.
- Retries per case are bounded. A case still re-raised after the cap halts needs-human with the current recovery instructions.
- A re-raise that is not narrower (same scope, or a regression of a resolved case) still halts as it does today.
- Each extra lap granted for a repeat is visible on the event spine, with the case id and attempt count.
<<< END INBOUND >>>
