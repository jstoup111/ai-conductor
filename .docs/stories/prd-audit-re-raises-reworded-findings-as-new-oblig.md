**Status:** Accepted

# Stories: One obligation across PRD audit reports

## Story 1: Judge each current finding in the existing audit

**Requirement:** adr-2026-12-13-prd-audit-lap-history D2, D6

As a reviewer, I want prior evidence and decisions beside current findings so I can distinguish changed wording from a changed defect.

### Acceptance Criteria

#### Happy Path
- Given earlier findings and decisions, when a reviewer returns a rephrased criterion and a reordered no-owner observation, then the same audit invocation supplies a reason and an earlier source for each same result despite changed local ids.
- Given fresh evidence, when a repair failed or a defect returned, the issue materially changed, or no predecessor exists, then the reviewer records recurrence, materially-changed or new respectively and explains the evidence for each.

#### Negative Paths
- Given missing, duplicated, stale, foreign, self-referential or unsupported links or blank reasons, when the engine validates the result, then it identifies the affected source and blocks acceptance without inventing a match.
- Given competing plausible predecessors, when the reviewer cannot decide, then the unresolved source, reason and candidates are recorded for human review without automatic approval or work.

### Done When
- [ ] Contract and runner tests cover both source types and ambiguous evidence.

## Story 2: Keep the source trail intact

**Requirement:** adr-2026-12-13-prd-audit-lap-history D1–D6, D8

As an operator, I want to trace any report entry through restarts and attempted repairs.

### Acceptance Criteria

#### Happy Path
- Given a recorded relationship, when a disposition or repair is added, the process restarts and another audit runs, then the history retains the original source, link, reason, authority and receipt once, and the next reviewer sees the relationship.
- Given a scoped audit, when prior settled grades are retained, then the original judgment and link provenance survive without a second judgment or new obligation.

#### Negative Paths
- Given a readable legacy history without links, when the next audit runs, then old evidence stays readable without fabricated relationships.
- Given invalid or excessive history, a failed write or a rotated context, when audit evidence is used, then unavailable evidence cannot authorize reuse and a failed write cannot pass.

### Done When
- [ ] Replay, bounded input and failed writes are covered through production entry points.

## Story 3: Reuse a real repair and respect operator authority

**Requirement:** adr-2026-12-13-prd-audit-lap-history D7

As an operator, I want one outstanding obligation for the same issue and a reason whenever a defect returns.

### Acceptance Criteria

#### Happy Path
- Given a same or recurring repairable finding, when repair is admitted, then it reuses authorized owner work with no duplicate task or growth, records any reopening reason and charges only a genuine repair under existing limits.
- Given a materially changed defect or a new finding, when judged, then current evidence and ordinary authority determine whether repair may proceed and the report explains the result.
- Given an applicable operator widening decision, when the same behavior is rephrased or reordered, then that decision still governs within its original scope.

#### Negative Paths
- Given only an autonomous dismissal, unrelated approval, uncertain match or conflicting comparison, when evaluating the gate, then the relationship supplies neither approval nor a pass.
- Given no valid repair owner or an exhausted allowance, when an unresolved repeat is routed, then it remains blocked with the existing reason and cannot gain a new task or extra allowance.

### Done When
- [ ] Flat and routed repair, widening and failure tests prove these effects.
