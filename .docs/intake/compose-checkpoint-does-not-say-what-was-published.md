# Intake origin: compose-checkpoint-does-not-say-what-was-published

Source-Ref: jstoup111/ai-conductor#3811
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3811 digest=12d17958830720747f7a34342de04acf29a7b16b66279377469d2b60ecc8ba79 >>>
## Desired outcome

- When a checkpoint fails after the branch is pushed, the output states that the branch is pushed and that the draft PR was not created or refreshed.
- A checkpoint with nothing new to publish reports that and exits zero.
- Negative path: a checkpoint that fails before or during the push still reports that nothing was saved remotely.
<<< END INBOUND >>>
