# Intake origin: resuming-a-restack-conflict-halt-re-resolves-child

Source-Ref: jstoup111/ai-conductor#3599
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3599 digest=91cad8555cbb86f032422dfa3ccf2ebd2f2bc145f084a65a72702c87e8f3ac42 >>>
## Desired outcome

- After a restack halts on child K and the operator resolves it, the next restack attempt reuses the resolutions of children below K that the halted op already settled. Their tips stay identical and no resolver call is made for them, as long as their parent and the inputs they were resolved against haven't changed.
- If a lower child's inputs did change since its resolution (for example, its parent moved), it is re-resolved, and the event log says why.
- The event log or daemon log shows, per child, whether its resolution was reused or redone.
<<< END INBOUND >>>
