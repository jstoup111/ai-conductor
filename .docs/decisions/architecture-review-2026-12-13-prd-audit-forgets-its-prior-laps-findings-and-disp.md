# Architecture Review: PRD audit forgets its prior laps' findings and dispositions
**Date:** 2026-12-13
**Inputs reviewed:**
- the explore output and technical intent for jstoup111/ai-conductor#2440 (technical track);
- `.docs/track/prd-audit-forgets-its-prior-laps-findings-and-disp.md` (binding scope boundary);
- the diagram `.docs/architecture/prd-audit-forgets-its-prior-laps-findings-and-disp.md`;
- the governing ADRs listed under Alignment.

**Mode:** lightweight (tier M): Feasibility and Alignment only.
**Verdict:** APPROVED

## Feasibility

| Check | Assessment |
|---|---|
| Stack compatibility | Built entirely in the existing TypeScript engine. No new dependency or service. |
| Prerequisites | None. The typed PRD verdict (#2521) and the pending-repair record (#2753) are on main. |
| Integration surface | Four engine areas: the verdict store, the conductor's two pending-repair sites, the reviewer projection, and the event union with its sinks. One reviewer policy file. |
| Data implications | One new `.pipeline` state file with its own version. No existing file changes shape. The reviewer projection gains an additive `laps` part and keeps version 6. |
| Performance risk | One small atomic file write per verdict write and per admitted repair. The reviewer input grows by a bounded index counted under the existing `history` limit. |
| Worktree isolation | The file lives under the worktree's own `.pipeline/`; nothing is shared between worktrees. |

Technical-intent items and their feasibility:

- **Persist each lap's findings, dispositions and repairs.** Feasible. Every verdict and
  disposition write already passes through `persistPrdAuditVerdict`, and every admitted repair
  through `recordPendingRepair` with its admitting criteria (ADR assumptions A1 and A2, both
  verified by reading the call sites).
- **Durable across laps and restarts.** Feasible. The file is outside the step's run-scoped
  artifact set (`artifacts.ts`), so the re-run and rewind clearing that remove the verdict do not
  touch it. It does not survive removal of the worktree's `.pipeline/`; that loss is #3128's
  subject.
- **Bounded, engine-owned input with one contract.** Feasible. The projection already has a
  `history` part with a named byte limit and a single serialized prompt for every provider.
- **No change to what the gate decides.** Feasible by construction: the validator and routing do
  not read the new file.

## Alignment

- **`adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback`.** Not amended. Decision 8
  keeps the verdict artifact as the engine-owned typed state for the current lap; the lap history
  is additive and no decision's text is falsified. Authority (decision 1), grades (decision 3)
  and the bounded kickback (decisions 5 and 6) are untouched.
- **`adr-2026-09-07-durable-prd-widening-decision-reconciliation`.** Not amended. Operator
  decisions stay in their own store and remain the only approval authority. The lap history
  mirrors a recorded disposition for display; it is never read as a decision.
- **`adr-2026-10-28-as-built-finding-reconciliation`.** Not amended. No case-store domain or
  envelope change is made. Its by-reference handoff of history (as amended by #3677) is the local
  pattern for keeping long prose out of the prompt.
- **Event spine.** The record is durable state read by name (exception C). The change to it is an
  occurrence and is emitted as a new `ConductorEvent` variant through the existing emitter,
  persister and sinks. No second format or reader is introduced.
- **State management.** Dispositions are a closed set. A lap is keyed by one attempt id. The
  record cannot state that two laps' findings are the same, so it cannot pre-empt #3126.
- **Seam conformance.** The design reaches no external system.
- **Domain boundaries.** The history module depends on the PRD-audit contract and verdict types
  only. Routing, the validator and other gates do not import it.

**Local pattern basis.** The kickback ledger and the PRD verdict store are the precedents for an
engine-owned `.pipeline` state file: exact-keys parsing, a typed read result that separates
absent from unreadable, and an atomic replace. The new store should keep those traits. It may
differ in holding a list that grows per lap. Rediscovery hints: `readPrdAuditVerdict` and
`persistPrdAuditVerdict` in the verdict store; `clearKickbackLedger` in the kickback ledger; the
repair-task status lookup the remediation projection uses for prior as-built cases.

## Wiring Surface

| New production surface | Where it is called from |
|---|---|
| Lap-history store (record a lap, record a repair, read laps) | Lap recording from `persistPrdAuditVerdict`; repair recording from the conductor's two pending-repair sites; reading from `buildPrdAuditProjection` |
| History removal | The conductor's fresh-feature-session reset, beside `clearKickbackLedger` |
| `history.laps` in the reviewer projection | Serialized into the PRD-audit evidence prompt by the `prd_audit` step runner |
| `prd_audit_lap_recorded` event | Emitted by the conductor and the step runner through their existing emitter; consumed by the event sinks, the daemon line shape and the daemon CLI renderer |
| Reviewer policy text | Loaded as the `prd-audit` skill on every managed audit dispatch |

The advisory overlap scan over these paths reported only `src/conductor/src/types/events.ts`,
shared with two in-flight specs that each add an unrelated union member.

## Risks

| Risk | Type | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| A history write failure fails an audit that would otherwise have passed | Technical | Low | Medium | Same atomic-write path as the verdict; the failure names the file; #3128 adds recovery |
| The reviewer anchors on prior grades and repeats them | Knowledge | Medium | Medium | Policy text directs judging on current evidence; routing never reads history; #3126 adds the governed relation |
| A stacked feature admits a repair on a path that skips the recording sites | Integration | Low | Low | Findings and dispositions are still recorded; the lap shows no repair (ADR assumption A5) |
| The history input grows past the `history` limit | Performance | Low | Medium | Evidence prose stays in the file; laps are bounded by the lap allowance; overflow is the existing named fault |

## ADRs Created

- `adr-2026-12-13-prd-audit-lap-history` (APPROVED). It records a new durable state record and a
  new spine event, which is a state-architecture decision no existing ADR covers.
