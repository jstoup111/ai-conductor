# Intake origin: validation-group-auth-recovery-redispatches-foreve

Source-Ref: jstoup111/ai-conductor#3689
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3689 digest=3c44add2f3e3e30bc511dea2f710ea13ab87777c0143cf61a399ea79545c4be0 >>>
## Desired outcome

- If a step's provider keeps failing authentication while readiness reports the credential as ready, the feature reaches a bounded stop. It does not loop indefinitely.
- That stop tells the operator that the credential needs re-login and names the provider and auth source.
- After the operator re-authenticates, the feature resumes from the stopped step without redoing earlier steps.
- A transient auth blip that recovers within the bound still proceeds without operator action.
<<< END INBOUND >>>
