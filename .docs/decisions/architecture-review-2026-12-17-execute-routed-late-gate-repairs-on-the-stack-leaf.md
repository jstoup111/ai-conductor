# Architecture Review: Leaf execution for #3653

**Date:** 2026-12-17
**Mode:** Medium, lightweight
**Verdict:** APPROVED

## Feasibility

Verified from source (100%). RouteRecord stores items with distinct owner and host, a transient entry and a durable host map. Retain completed intervals separately within the record because entry changes on advancement. child-cursor.ts:398 carries only child and round today. host-region-entry.ts:925 and routing/execution-child.ts choose branches independently. Conductor re-resolves at region entry and continuation. Changing either resolver alone leaves a path back to the child.

## Alignment

adr-2026-12-17-opt-in-leaf-execution-for-routed-audits narrows the October 12 routing and October 10 replay rules to preserve legacy behavior while allowing a deferred exit. Durable child state still controls publication. No new event ledger, global switch or provider integration. The November 15 containment check keys off checkout. It must still protect actual child branches. #3684 is reference material only.

## Wiring Surface

- src/conductor/src/engine/config.ts validates the optional flag for audit admission in src/conductor/src/engine/conductor.ts and routing/round-admission.ts. route-types.ts and route-record-store.ts own decoding, guarded writes and marker validation.
- child-cursor.ts feeds routing/execution-child.ts. Conductor.enterRoutedHostRegion and routing/host-region-entry.ts consume the same target at initial dispatch and resume. stack-commit-guard-cli.ts enforces it via the existing Git hook.
- Conductor.continueRoutedExit reaches routing/routed-exit.ts through existing reconciliation. Store completed intervals there and consult them at admission, base refresh, rebase and finish.
- finish-publication.ts and remote-git-operations.ts must enforce the same stack refusal before side effects, including resumed transitions. Extend existing operator inspection through stack-rounds-cli.ts.

## Risks

High impact if a branch moves unnoticed or an unfinished stack escapes. Require real Git dispatch and negative publication tests. Overlap scan found shared Conductor and config paths including routed leaf acceptance and verify-green work. Preserve their gate requirements and test through actual dispatch. No dependency on unmerged work.

## ADRs Created

adr-2026-12-17-opt-in-leaf-execution-for-routed-audits approved under the operator's opt-in decision. Verified claims clear.
