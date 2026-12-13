# Track: Bound auth recovery when readiness and real invocations disagree

Track: technical

Scope boundary: The engine counts consecutive auth-recovery redispatches that fail authentication again for the same provider and auth source. After three such failures it stops with a needs-human halt before a fourth redispatch. The halt names the provider and the auth source and tells the operator to sign in again. Any result other than an authentication failure resets the count. The bound applies to the validation-group join and to the serial step loop. Readiness probing, the auth-park timeout, the one-trial rule for a failed probe, and the auxiliary verifier path keep their current behavior. Clearing the halt after re-login resumes the feature at the stopped step. In a validation group, members that already passed in the halted round keep their results, so only the stopped member runs again. The existing timeout and failed-trial halts in the group join are outside this change.

The operator approved this approach for jstoup111/ai-conductor#3689 on 2026-12-13. The change bounds an engine recovery loop and adds no user-facing capability.
