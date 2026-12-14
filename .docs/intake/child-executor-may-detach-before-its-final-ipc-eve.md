# Intake origin: child-executor-may-detach-before-its-final-ipc-eve

Source-Ref: jstoup111/ai-conductor#3650
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3650 digest=d629274e78aee977fbaabffbe9d53d6c51d1684d804c0fd8c0c8642adf3fa170 >>>
## Desired outcome

- Every event a child sends before it exits reaches the supervisor's feature bus and that dispatch's OTel visualizer, including when the child exits right after sending.
- A child that exits without ever closing its IPC channel is still collected within the existing teardown bound, so the dispatch still ends.
- Events a child sends after its dispatch has been collected are still dropped.
<<< END INBOUND >>>
