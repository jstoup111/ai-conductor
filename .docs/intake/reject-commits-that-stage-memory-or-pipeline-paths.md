# Intake origin: reject-commits-that-stage-memory-or-pipeline-paths

Source-Ref: jstoup111/ai-conductor#3708
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3708 digest=5aa4bf402d96cfae7056d1706cc676fc49a17e95eaf022b28c406e141f3bbe91 >>>
## Desired outcome

- A commit that stages any path under `.memory` or `.pipeline` is rejected at commit time, for both agent and operator commits, with a message naming the offending path(s). The rejection does not depend on whether `-f` was used.
- Engine bookkeeping commits that legitimately need an exemption keep it explicitly. The existing `CONDUCT_ENGINE_COMMIT=1` bypass is one example.
- Consumer projects get the same guard, because they use the same `.memory` symlink convention.
<<< END INBOUND >>>
