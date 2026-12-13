# Conflict Check: PRD audit forgets its prior laps' findings and dispositions

**Date:** 2026-12-13
**Stories checked:** `.docs/stories/prd-audit-forgets-its-prior-laps-findings-and-disp.md` (Stories 1 to 5) against the repository's story corpus and approved ADRs.
**Result:** Conflict check passed. One blocking conflict was found and resolved in this spec's own draft story. No degrading conflict remains.

## Scope of the scan

The corpus holds 710 story files and 390 ADRs. It was narrowed by subject: 98 story files mention
PRD audit, and each was searched for the behaviors this spec touches (PRD-audit history and prior
laps, the reviewer input and its version, verdict persistence and attempt identity, rewind and
re-run clearing, the fresh-session reset, the pending repair, and spine events for PRD audit).
The pairs below share a behavior, file or gate with this spec and were reasoned through in both
directions.

## Conflict: The reviewer input's version number

**Stories involved:** Story 3 of this spec (draft) vs "prd_audit routes a coherence-waived FR as an append gap" Story 1
**Files:** [.docs/stories/prd-audit-forgets-its-prior-laps-findings-and-disp.md] vs [.docs/stories/prd-audit-routes-a-coherence-waived-fr-as-an-appen.md]
**Type:** contradiction
**Severity:** blocking

**Description:**
The draft of Story 3 said the reviewer input's version becomes 7. The approved story on main says
"the dispatched PRD-audit evidence is projection version 6". Both describe the same dispatched
evidence, so both cannot hold.

**Resolution Options:**
1. Keep the version at 6 and add `laps` as an additive part of `history`.
2. Raise the version to 7 and replace the number in the approved story in place.
3. Introduce a separate version for the `history` part.

**Recommendation:** Option 1 because nothing persists or compares a projection, so the number
guards no stored data, and it leaves another feature's approved story untouched.

**Resolution applied:** Option 1. Story 3, the ADR's decision 6, the diagram, the complexity
rationale and the architecture review were revised in place (none is on main).

## Pairs examined and found compatible

| Other story or ADR | Shared subject | Why both hold |
|---|---|---|
| `prd-audit-receives-bounded-inputs-and-returns-vali` Story 1 | Reviewer input and its history | It requires "attributable available history", explicit absence, and a corrupt history named and preserved. This spec adds laps to that history and keeps the same absence and fault behavior. |
| `prd-audit-halts-on-a-stale-report-when-the-audit-d` | Attempt identity of the verdict | It requires the verdict to carry the dispatching attempt's id. This spec keys a lap by that same id and does not let a prior lap stand in for a current verdict. |
| `engine-cannot-represent-more-than-one-branch-step-` (rewind stories) | Rewind marks `prd_audit` stale | The verdict is cleared and the step re-runs. The lap history is a different file and stays, so the re-run records a new lap. Neither story asserts that no PRD-audit state survives a rewind. |
| `whole-feature-audit-fixes-cannot-land-in-the-stack` | The flat `pendingRepair` on an N=1 feature | It requires the pending repair to be recorded "exactly as before". This spec adds a history write beside that record and changes neither its content nor its order. |
| `refusing-a-newly-raised-over-scope-criterion-halts` | Malformed widening history | That file is `.pipeline/accepted-widenings.json`. The lap history is a separate file with its own fault. |
| `fence-ship-validator-verdict-artifacts-from-build-` | BUILD sessions and SHIP verdict files | It names five verdict files as read-only for BUILD. The lap history is not one of them and no story lets BUILD write it. Reading by path stays allowed. |
| `prd-audit-halts-needs-human-when-as-built-case-his` | Remediation history files | Those files feed the remediation planner. This spec feeds the PRD-audit reviewer and writes a different file. |
| `as-built-review-re-raises-reworded-findings-as-new` | Prior-case history | As-built cases live in the case store and go to the planner. Story 4 keeps them out of `history.laps`. |

## ADRs examined

- `adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback`: decisions 1 to 8 compared with
  Stories 1 to 5. No story changes authority, grades, routing, caps or the verdict artifact.
- `adr-2026-09-07-durable-prd-widening-decision-reconciliation`: operator decisions stay the only
  approval authority; Story 4 asserts a prior lap's disposition grants none.
- `adr-2026-10-28-as-built-finding-reconciliation`: no case-store change; no story touches the
  `as_built` domain.
- `adr-2026-10-12-routed-whole-feature-repair`, and the pending-repair amendment (#2753) inside
  `adr-2026-08-22`: the pending repair's content and settlement are unchanged.
- `adr-2026-08-31-kickback-ledger-read-fails-closed`: the ledger's read rules are untouched.

## ADRs narrowed out

All other approved ADRs were narrowed out by subject: they govern build_review rubrics and
cases, rebase and stacking mechanics, daemon and halt handling, intake and composer flow,
providers, release and installation. None addresses PRD-audit findings, the reviewer input, or
PRD-audit state files. No ADR was excluded as superseded.

## Oscillation check

For each pair above the question "if this spec's story is fully satisfied, does the other still
hold, and the reverse" was answered yes in both directions after the version resolution. No
oscillating pair was found.
