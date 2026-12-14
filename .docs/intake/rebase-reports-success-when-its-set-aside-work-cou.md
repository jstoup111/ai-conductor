# Intake origin: rebase-reports-success-when-its-set-aside-work-cou

Source-Ref: jstoup111/ai-conductor#3824
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3824 digest=9964cff3ca07a231c7bf9a743dd5a09145a0717f5777e61e816e268908be7ea3 >>>
## Desired outcome

- A rebase whose autostash could not be re-applied is not reported as a clean rebase.
- The uncommitted work that was set aside is either restored or reported, naming where it is; it is never silently left in a stash.
- No later step runs against a working tree that contains unmerged files.
- Negative path: a rebase whose autostash re-applies cleanly behaves as today.
<<< END INBOUND >>>
