# Architecture Review: Task recovery rehearsal

**Date:** 2026-12-24
**Mode:** Medium, lightweight
**Verdict:** APPROVED

## Feasibility

Verified 99% at e9911e58e7, checked against b8df784ff0. FR-1 and FR-2 can split completeTaskDoneWhen before repairs.close and task publication. The preparation reads committed test blobs and task provenance. FR-3 needs feature dispatch exclusion plus serialization with operator writers. FR-4 uses the post-rebase BUILD predicate with its normal task seeding after application. The predicate's user-input marker is distinct from the live HALT. FR-5 follows the halt-clear event emission pattern. The sequence depicts these proposed boundaries.

## Alignment

Reuse July 5 engine-owned task status, August 22 Done-when evidence D13–19, October 21 remediation closure decisions 1–2 and October 14 CLI catalog. A new citation that changes a remediation close identity needs separate judgement. It cannot advance through this path. No changes to rebase translation, accounting, Git transport or provider policy. No new external systems.

## Wiring Surface

- cli.ts createProgram and detector, cli-pre-dispatch.ts registry and index.ts route the explicit recovery command into a local handler. Reuse halt-clear-cli.ts local identity and feature resolution. Its clear path checks possible applications before removing markers.
- conductor.ts and daemon-rekick.ts issue authority on completed BUILD evidence failures. Existing feature dispatch lease excludes active work. Task and halt writers share mutation exclusion.
- task-progress.ts owns preparation and publication. The local handler supplies current feature context to the same BUILD evaluation used after rebase. No service startup or dispatch.
- types/events.ts and engine/event-sinks.ts register recovery occurrences emitted through the existing emitter and persister. Durable one-use authority carries no alternate observation path.

## Risks

Concurrent mutation or ambiguous application could authorize stale completion. Bind inputs, serialize cooperating writers and refuse uncertain reads. A process crash can leave incomplete history. Reconcile on next access and refuse replay.

## ADRs Created

adr-2026-12-24-task-recovery-rehearsal covers the new authorization and publication boundary.
