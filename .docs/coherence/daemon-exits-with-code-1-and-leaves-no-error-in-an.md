# Coherence for supervisor exits

Operator-approved scope waiver, 2026-12-19, #3763 option A. For all three outcomes, failures before the lock is acquired retain existing startup diagnostics. The following mappings apply to the running supervisor only.

| Row class | Cited id(s) | Counterpart id(s) | Verdict | Quote or notes |
| --- | --- | --- | --- | --- |
| outcome | outcome-1 | story-1, story-2 | covered | When the daemon exits non-zero, the reason (error message and stack, or the fatal condition) is recorded on the event spine and in the daemon log before exit, and the exit witness references it. |
| outcome | outcome-2 | story-1 | covered | Unhandled rejections and uncaught exceptions in the supervisor are captured the same way, not only explicit `process.exit(1)` paths. |
| outcome | outcome-3 | story-3 | covered | An operator reading `ai-conductor daemon status` after such an exit sees the recorded reason. |
| fr | fr-1 | story-1 | covered | Both destinations before exit. |
| fr | fr-2 | story-1 | covered | Runtime errors retain their cause. |
| fr | fr-3 | story-2 | covered | Witness identity. |
| fr | fr-4 | story-3 | covered | Separate history line. |
| fr | fr-5 | story-1, story-3 | covered | Nonfatal cases, degraded storage and external attribution. |
| story | story-1 | task-1, task-2, task-3 | covered | Persistence, runtime and deliberate failures. |
| story | story-2 | task-4, task-5 | covered | Launch and matching. |
| story | story-3 | task-6 | covered | Historical status. |
| task | task-1 | story-1 | covered | Persist one sanitized diagnosis |
| task | task-2 | story-1 | covered | Capture failures throughout ownership |
| task | task-3 | story-1 | covered | Record deliberate failure exits before release |
| task | task-4 | story-2 | covered | Carry launch identity across the wrapper |
| task | task-5 | story-2 | covered | Validate and associate evidence |
| task | task-6 | story-3 | covered | Show history separately from health |
| adr | adr-2026-12-13-process-memory-samples-and-death-attribution | story-1, story-2, story-3 | covered | D4's direct record and launch binding are exercised through the reporter and wrapper. D1–3 sampling, D5–7 retrospective evidence and D8 limitations remain unchanged. |

| Row class | Criterion | Tasks | Verdict | Quote | Disposition |
| --- | --- | --- | --- | --- | --- |
| criterion | Story 1 happy: Given an owned supervisor, when headless relink or marker writing fails or forced drain expires, then one fatal event and one matching log diagnosis contain the error and available stack or timeout condition before release and exit 1. | 3 | covered | "Through runDaemonMode headless relink failure and marker write failure each leave exactly one fatal event and one matching log diagnosis with error and available stack before lock release and exit 1. Forced drain expiry does the same with the timeout condition before release and exit 1." | diff-local |
| criterion | Story 1 happy: Given an owned supervisor, when daemon execution rejects, an uncaught exception occurs or a promise rejection goes unhandled, then both destinations synchronously record the first message and available stack once before non-zero termination. | 2 | covered | "Through runDaemonMode, an owned execution rejection, uncaught exception and unhandled rejection each synchronously write the first message and available stack once to event history and daemon log before non-zero termination, including a rejection while opening the log." | diff-local |
| criterion | Story 1 negative: Given a rejected launch, normal shutdown or recoverable hosted restart failure, when control returns or exits, then no fatal record appears and original diagnostics and outcomes remain. | 2, 3 | covered | "A refused launch before ownership and normal shutdown produce no fatal record, preserve existing diagnostics and outcomes and leave no added process listeners." | diff-local |
| criterion | Story 1 negative: Given one unavailable destination, when reporting a fatal error, then the other destination receives the diagnosis and the original failure exit remains. | 2 | covered | "Through runDaemonMode with either destination individually failing, the surviving destination receives the diagnosis and termination retains the original failure code." | diff-local |
| criterion | Story 1 negative: Given an oversized credential-bearing error, when reported, then each recorded diagnosis masks credentials, removes terminal controls and bounds message and stack. | 1 | covered | "The daemon-fatal reporter emits one daemon_fatal and one matching log diagnosis synchronously even with normal persistence active. Oversized credential-bearing messages and stacks in each destination mask tokens and passwords, remove terminal controls and fit 1024 and 8192 UTF-8 bytes respectively." | diff-local |
| criterion | Story 2 happy: Given a wrapped launch with a recorded fatal event, when its child fails, then exactly one exit witness retains PID, time and status and references the same unique launch. | 4 | covered | "The generated wrapper running a failing fixture child records exactly one daemon_exited in the witness ledger with PID, timestamp, original status and the same unique launchId as the child reporter's daemon_fatal, then exits with the child status." | diff-local |
| criterion | Story 2 negative: Given absent, mismatched or ambiguous launch evidence, when reading the witness, then no fatal cause is linked by PID alone and legacy exit details remain readable. | 5 | covered | "Absent, mismatched, ambiguous or reused PID evidence never links a cause on PID alone. Existing witness PID, code, signal and time remain readable." | diff-local |
| criterion | Story 3 happy: Given multiple supervisor failures, when status runs before or after restart, then a distinct history line shows the newest valid fatal reason, PID and time even without a witness while preserving current health and memory. | 6 | covered | "runDaemonStatus before and after restart prints a distinct history line with the newest valid fatal reason, PID and timestamp among several failures, even without a witness. It preserves live health and memory, with no current exit cause on a healthy row." | diff-local |
| criterion | Story 3 negative: Given malformed records or only an external kill, when status runs, then no invented fatal reason appears and existing exit and memory attribution remain intact. | 6 | covered | "With malformed records or only an external kill runDaemonStatus invents no fatal reason, preserves existing witness exit and memory information and leaves retrospective memory attribution intact." | diff-local |
