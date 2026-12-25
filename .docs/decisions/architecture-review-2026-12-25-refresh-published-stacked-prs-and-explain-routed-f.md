# Architecture Review: Refresh routed fixes on published stacks
**Date:** 2026-12-25
**Inputs reviewed:** FR-1 through FR-8, #3269, parked #3579, #3872, publication, routing, operator rounds, guarded GitHub operations and leaf execution decisions
**Verdict:** APPROVED

## Feasibility
Reuse the existing route records, restack transaction and journal, publication receipts, native membership reader, leases and FINISH transitions. The publication freeze currently makes a comment-only implementation unreachable. The three narrow decision amendments admit the authorized exception. Current recovery is the baseline without a dependency on #3599.

## Complexity
L. One failure domain per child with the producer enabled last. The parked head has 25 tasks reported complete but 20 files conflict with the newer baseline. Preserve the original evidence separately and verify selected ports against current main.

## Alignment
Keep Git refs as durable control data under event-spine exception C. Audit flows only through the event spine. Scope is provider-neutral consumer behavior, no new setting, external service or skill. Operation ownership decisions 1, 2, 5 and 6 require named, guarded reads and writes with no raw fallback.

## Domain Integrity
A route describes why a host changed. The publication record describes what was pushed. The refresh ref joins them and never authorizes placement of deferred repairs. A human edit does not prove a completed engine write.

## Wiring Surface
- stack-refresh-ledger.ts exposes parsing, pending classification and expected updates to the existing stack-tip-guard.ts and remote-git-operations.ts, then to routing, daemon and FINISH. The existing push-lease.ts boundary retains its default guard.
- finish-publication.ts schedules refresh and comments through finish-publication-production.ts. It calls routed-fix-comment.ts and rewrite-map.ts for identity and explanations, stack-publication.ts for member verification and guarded GitHub operations for PR lookup and creation.
- types/events.ts extends ConductorEvent consumed by event-sinks.ts and event-persister.ts. FINISH replays proved events.
- conductor.ts, routing/round-admission.ts and routing/operator-round.ts share eligibility. routing/routed-exit.ts, restack/stack-preflight.ts, restack/restack-executor.ts, restack/restack-journal.ts and restack/restack-recovery.ts own verified application. routing/routing-refs.ts enumerates teardown. daemon-backlog.ts, daemon-rekick.ts, daemon.ts and work-claims.ts consume durable reopen state.
- The advisory scan found 17 overlapping specs, notably preflight, route record, routed exit, conductor and FINISH. Keep old signatures compatible, isolate new helpers and recheck current caller contracts per child.

## Risks
An external change between independent writes can halt a partial refresh. Stop before the next effect and preserve completed receipts. Check exact lease at push. Limit retry on missing or uncertain evidence. Never use a changed golden to accept new single-PR work. Verify all new writes against active and retained leaf execution records even when configuration changes.

## ADRs Created
[Published routed refresh](adr-2026-12-25-published-routed-refresh.md). Scoped amendments cover native publication, routed repair and operator rounds.
