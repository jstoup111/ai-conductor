# Intake origin: execute-routed-late-gate-repairs-on-the-stack-leaf

Source-Ref: jstoup111/ai-conductor#3653
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3653 digest=e0d13753e6c2fb8ad8d581e08525d5136afdec5de2d71e9636a19bc5468949a6 >>>
## Desired outcome

- During final-gate repair rounds, landing a routed fix doesn't restack the children above its owner each round. Total restack work for a feature grows with the number of publishes, not the number of repair rounds.
- At publish, every fix is in the PR of the child that owns its code (the child routing already picks today). A reviewer reading child N's PR sees child N's work complete, without needing a later PR.
- After fixes are moved to their owning children, each child still passes its own gates. A child that only passes because of a fix owned by a higher child is caught before publish and never reaches review.
- The owner choice routing makes for each finding is still the authority for where a fix ends up, and is visible per fix (for example, in the round record or in commit metadata).
- Negative path: a fix whose correct owner is unclear, or that can't move cleanly onto its owner, halts with the specific fix and child named. It's never silently left in a higher PR.
- Restack spend is reported per feature and per round, so the reduction can be measured against this feature's baseline (33 resolver runs, $68.55).
<<< END INBOUND >>>
