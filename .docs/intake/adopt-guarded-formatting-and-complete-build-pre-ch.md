# Intake origin: adopt-guarded-formatting-and-complete-build-pre-ch

Source-Ref: jstoup111/ai-conductor#3852
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3852 digest=9c040e706c5162d7e316aead9fab3f1031d263b3e283135d8a532586bd20c2d0 >>>
## Desired outcome

- A BUILD attempt whose only defect is non-canonical formatting never halts `needs-human` and never spends a build retry.
- An operator is never required to run the formatter by hand to resume a feature.
- When the pre-check fails, the reported reason names every failing stage (format, typecheck, test typecheck), not only the first.
- A build with a genuine typecheck failure still fails the pre-check and routes back to BUILD.
<<< END INBOUND >>>
