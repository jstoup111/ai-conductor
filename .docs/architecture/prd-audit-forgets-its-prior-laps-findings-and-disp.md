# Components and Sequence: PRD-audit lap history

**Last updated:** 2026-12-13
**Scope:** issue #2440. PRD audit gains a durable lap history. Every audit attempt is recorded as
one lap: its criterion findings, its no-owner (NC) findings, the disposition recorded for each
finding, and the repairs admitted for them. The next audit lap reads the prior laps as a bounded
part of its existing engine-owned `history` input, identical for Claude and Codex. A
`prd_audit_lap_recorded` spine event announces each change to the record. Reconciliation of a
current finding against a prior one (#3126) and recovery of unavailable history (#3128) are out of
scope.

## Diagram

```mermaid
graph TD
    subgraph Reviewer["PRD-audit reviewer (LLM judgement, native schema; Claude and Codex identical)"]
        PROMPT["PRD-AUDIT EVIDENCE prompt<br/>step-runners.ts"]
        JUDGE["typed judgment v1 (unchanged)<br/>criterion judgments + no-owner observations"]
        PROMPT --> JUDGE
    end

    subgraph History["PRD-audit lap history (NEW)"]
        STORE["prd-audit-history.ts (NEW)<br/>.pipeline/prd-audit-history.json<br/>versioned, exact-keys<br/>atomic temporary file + rename"]
        LAP["lap record<br/>attempt id, lap ordinal, code stamp, complete,<br/>pass count, findings"]
        FIND["finding<br/>engine id prd-audit:«attempt»:«n»<br/>criterion or NC, grade, relation, prose"]
        DISP["disposition<br/>none / record / accept / refuse + authority"]
        REPAIR["repair<br/>receipt id, admitting criteria, task ids"]
        STORE --- LAP --- FIND --- DISP
        LAP --- REPAIR
    end

    subgraph Engine["Engine (existing seams)"]
        PERSIST["persistPrdAuditVerdict<br/>prd-audit-verdict-store.ts<br/>(every verdict and disposition write)"]
        REMED["repair admission<br/>conductor.ts recordPendingRepair sites"]
        TASKS["task status<br/>current status of each repair task"]
        PROJ["buildPrdAuditProjection<br/>prd-audit-projection.ts<br/>history gains laps (additive)"]
        FRESH["fresh feature session<br/>clears with the kickback ledger"]
    end

    subgraph Spine["Event spine (existing)"]
        EMIT["ConductorEventEmitter"]
        EVT["prd_audit_lap_recorded (NEW variant)<br/>attempt, lap, cause, counts by grade and disposition"]
        PERS["EventPersister to .pipeline/events.jsonl"]
        EMIT --> EVT --> PERS
    end

    POLICY["skills/prd-audit/SKILL.md<br/>prior laps are context, never authority"]

    JUDGE --> PERSIST
    PERSIST -->|record lap findings and dispositions| STORE
    REMED -->|record repair on the current attempt lap| STORE
    STORE -->|after each changed write| EMIT
    STORE -->|prior laps| PROJ
    TASKS -->|resolved at projection time| PROJ
    PROJ --> PROMPT
    POLICY --> PROMPT
    FRESH -.->|removes| STORE
```

## Sequence: two audit laps with a repair in between

```mermaid
sequenceDiagram
    participant C as Conductor
    participant R as PRD-audit reviewer
    participant V as verdict store
    participant H as lap history
    participant S as event spine
    participant B as BUILD

    C->>H: read prior laps
    H-->>C: none (first lap)
    C->>R: evidence with history absent
    R-->>C: judgment, S2.1 FIXABLE, one NC OVER_SCOPE
    C->>V: persist verdict (attempt A1)
    V->>H: record lap 1 findings
    H->>S: prd_audit_lap_recorded (verdict)
    C->>V: persist recorded dispositions (NC refused by operator)
    V->>H: update lap 1 dispositions
    H->>S: prd_audit_lap_recorded (disposition)
    C->>C: admit repair, record pending repair
    C->>H: record repair (receipt, criteria, task ids)
    H->>S: prd_audit_lap_recorded (repair)
    C->>B: kick back to BUILD
    B-->>C: repair tasks completed
    C->>H: read prior laps
    H-->>C: lap 1
    C->>C: resolve repair task status
    C->>R: evidence with history.laps
    R-->>C: judgment on current evidence (gate decides by its own rules)
    C->>V: persist verdict (attempt A2)
    V->>H: record lap 2
    H->>S: prd_audit_lap_recorded (verdict)
```

## Legend

- **NEW** marks what this feature adds; everything else already exists on main.
- The lap history is durable state (event-spine exception C). `prd_audit_lap_recorded` is the
  occurrence on the existing spine. No second telemetry format is introduced.
- The history is reviewer input only. Grades, routing, allowances, halt classes and operator
  authority are unchanged, and nothing in the history grants approval.
- An unreadable history fails the audit's input preparation, naming the file, as widening history
  already does. A typed recovery path belongs to #3128.

## Change Log

| Date | Change | Reason |
|------|--------|--------|
| 2026-12-13 | Initial generation | #2440 PRD-audit lap history |
