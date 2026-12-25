# Intake origin: daemon-exits-with-code-1-and-leaves-no-error-in-an

Source-Ref: jstoup111/ai-conductor#3763
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3763 digest=0dbd1928db515dd30f0d515b670f0b24e753e8c3e6e150806a4d14e17c7e5b62 >>>
## Desired outcome

- When the daemon exits non-zero, the reason (error message and stack, or the fatal condition) is recorded on the event spine and in the daemon log before exit, and the exit witness references it.
- Unhandled rejections and uncaught exceptions in the supervisor are captured the same way, not only explicit `process.exit(1)` paths.
- An operator reading `ai-conductor daemon status` after such an exit sees the recorded reason.
<<< END INBOUND >>>
