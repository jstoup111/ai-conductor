# Intake origin: record-executor-child-memory-growth-and-oom-kills-

Source-Ref: jstoup111/ai-conductor#3728
Owner: jstoup111

<<< INBOUND sourceRef=jstoup111/ai-conductor#3728 digest=c4da4cd4fe2dc56b57294a34da8db88a5772d105138aadf8fe7da79e5f3d6ff7 >>>
## Desired outcome

- A self-host boundary fingerprint pass uses bounded memory: peak RSS no longer scales with the total bytes under provider state or the live checkout.
- Inert provider-installed binaries and release payloads under `~/.codex` do not make the fingerprint slower or more memory-hungry as more releases accumulate. Operator config, hooks and credentials stay fingerprinted (the #907/#1301 guarantees hold).
- An `executor-child` whose memory grows large is visible on the event spine before the kernel kills anything, so a future leak shows up as telemetry and not as an outage.
- Negative path: a real change to fingerprinted provider config is still detected and still halts the run.
<<< END INBOUND >>>
