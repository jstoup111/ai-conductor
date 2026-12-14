# Intake origin: allow-one-extra-repair-attempt-when-verified-fixes

Source-Ref: jstoup111/ai-conductor#3746
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3746 digest=c3d7c15489b18900f67ca3a3e40131fc5c067b5af7be5afc3a5ed82a7567746b >>>
## Desired outcome

- A project can authorize one extra repair attempt in advance when the ordinary lap allowance is exhausted, previously identified defects have verifiably closed, and the remaining fixes are within approved scope and spend limits.
- The extension applies at most once per feature. Reopening a case, changing its identifier, restarting the daemon, or switching gates does not renew it.
- A smaller finding count alone is insufficient. A stalled repair, newly introduced blocker, or required scope decision goes to the operator.
- The run records why the extension was used and returns through ordinary verification. The operator can see whether the extra attempt advanced the build.
- Related: #3739 concerns alternating stale citations; #2892 concerns review findings introduced across laps; #2192 concerns a green feature with spent budget.
<<< END INBOUND >>>
