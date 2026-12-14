# Intake origin: compose-checkpoint-accept-reports-accepted-when-it

Source-Ref: jstoup111/ai-conductor#3826
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3826 digest=a06713b3f1a08d21751970bf49a20d53341501689ed34199ab8b68ee11cae15a >>>
## Desired outcome

- `compose checkpoint --accept` reports `accepted` only when it recorded, or had already recorded, acceptance for that step's artifacts.
- When it records nothing, the output says so and says why.
- When the branch's change set cannot be determined, the command says so; it does not silently use a narrower rule.
- Negative path: an identical retry of an accepted step still reports accepted and makes no new commit.
<<< END INBOUND >>>
