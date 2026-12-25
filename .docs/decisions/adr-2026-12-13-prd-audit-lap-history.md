# ADR: PRD audit keeps a durable lap history and reads it as reviewer input

**Date:** 2026-12-13
**Status:** APPROVED
**Deciders:** operator (approach approved 2026-12-13 in the composer DECIDE for jstoup111/ai-conductor#2440)

<!-- Filename convention: adr-2026-12-13-<kebab-slug>.md (no sequential numbers). -->

## Context

PRD audit judges every lap as if it were the first. `persistPrdAuditVerdict`
(`prd-audit-verdict-store.ts`) writes `.pipeline/prd-audit.json` for the current attempt and never
reads a prior artifact, so each lap overwrites the last. The verdict is also in the step's
run-scoped artifact set, so a re-run or a rewind clears it. The only PRD-audit state that survives
a lap is the kickback ledger's lap count and its `pendingRepair` record (receipt id, task ids, and
the admitting criteria). The reviewer's input (`prd-audit-projection.ts`) has a `history` part,
but it holds only operator widening decisions and `prd_widening` cases.

The cost is visible. On #3053 (2026-10-10) criterion `S4.2` was graded FIXABLE on two consecutive
laps with different stated causes, and the feature spent its whole PRD-audit kickback allowance.
On #2429 an operator-approved widening was invalidated after the reviewer reworded a finding.

Issue #2440 asks for the first half of the remedy: persist every lap's findings with their
dispositions and repair attempts, and hand that history to the next lap, without changing what the
gate decides. Deciding how a current finding relates to a prior one is #3126. Recovery when
history is missing or corrupt is #3128. As-built review already has its own history (#2748, and
the `as_built` case domain of `adr-2026-10-28-as-built-finding-reconciliation`).

## Options Considered

### Option A: A dedicated lap-history record beside the verdict (chosen)
- **Pros:**
  - Holds exactly what a lap is: findings, dispositions and repairs, with no identity claimed
    across laps. That keeps "no reconciliation" honest.
  - No shared-store envelope change, and no approved ADR is amended.
  - Recording hooks into two seams that every lap already passes through.
- **Cons:**
  - #3126 must later either read this record as its source list or absorb it into the case store.
  - One more `.pipeline` state file to keep readable.

### Option B: A `prd_audit` domain in the shared remediation case store
- **Pros:** Matches the as-built precedent and the cross-gate end state of #2441.
- **Cons:**
  - A case implies one defect followed across laps. Keying criterion findings by criterion id is
    itself a mechanical reconciliation, which #3126 owns.
  - Needs a new store envelope version, outbox and replay wiring, and amendments to two approved
    ADRs that other in-flight specs are also amending.

### Option C: Merge this slice with #3126 into one case-store feature
- **Pros:** One design for history and reconciliation.
- **Cons:** Reverses the 2026-10-10 rescope, made after the combined 40-task spec did not converge.

## Decision

Adopt **Option A**.

1. **A dedicated lap-history record.** The engine owns `.pipeline/prd-audit-history.json`, stored
   in the same pipeline scope as the PRD verdict.
   - **Shape:** a versioned envelope (`version: 1`) holding an ordered list of lap records. Every
     object is parsed with exact keys. Like the kickback ledger, it carries no feature binding;
     the fresh-session removal below is what keeps one feature's laps out of the next.
   - **Write:** the whole record is replaced atomically (a temporary sibling, then a rename). The
     conductor process is the only writer.
   - **Lifetime:** the record is not part of the `prd_audit` step's run-scoped artifact set, so a
     step re-run, a rewind and a process restart leave it in place. It is removed where the
     kickback ledger is removed, at a genuinely fresh feature session.
   - **Role:** it is durable state (event-spine exception C). It is read by name as the reviewer's
     prior-lap input and for nothing else.

> **Amended 2026-12-19 by #3128:** Separate review admission authority now binds history to the feature. Only proven creation authorizes fresh cleanup. An explicit verified restart rotates prior context to isolate earlier laps.

2. **One lap per audit attempt.** A lap is keyed by the attempt id that the verdict already
   carries. The first write for an attempt appends a lap with the next ordinal; a later write for
   the same attempt replaces that lap's findings and dispositions and keeps its ordinal and
   repairs.
   - **Lap fields:** attempt id, ordinal, reviewed code stamp, whether the judgment was complete,
     the count of PASS judgments, the findings, and the repairs.
   - **Findings:** every criterion judgment whose grade is not PASS, and every no-owner
     observation. A PASS judgment is counted, not listed.
   - **Finding fields:** an engine-stamped id `prd-audit:«attempt»:«n»`, numbered in judgment
     order with criterion findings first; the kind (`criterion` or `no-owner`); the criterion id
     or the report-local NC ordinal; the grade; the intent relation and owner task when the
     judgment has them; and the reviewer's evidence and rationale.
   - **No identity across laps.** The finding id names one finding on one lap. Nothing in the
     record states that two laps' findings are the same.

> **Amended 2026-12-25 by #3126:** Keep per-lap ids. Each fresh non-PASS source, including no-owner observations, receives one structured comparison in the existing audit judgment. The reviewer reads prior evidence, decisions and language and explains same (same outstanding defect), recurrence (defect persists after repair or returns), materially-changed (substantive difference from a cited source), or new (no predecessor). The first three link to a prior admitted finding id. New forbids a link. Wording, position and local ids cannot by themselves decide identity. Ambiguous evidence instead records needs-human with reason and candidate ids, blocking autonomous action. Preserve original evidence and historical records lacking comparisons. Retained judgments keep original provenance.

3. **A disposition per finding.** Each finding carries a disposition from the closed set
   `none | record | accept | refuse`, with the deciding authority and rationale when one exists.
   - **Source:** it mirrors the verdict's recorded dispositions, matched on the finding's
     criterion key and grade. A later decision for the same finding replaces the earlier one, as
     the verdict already does.
   - **`none`:** a finding with no recorded decision. A FIXABLE finding's handling is its repair
     (decision 4). A halt is not a disposition: a finding the gate halted on stays `none` until a
     decision or a repair is recorded.
4. **A repair per admitted pending repair.** When a pending repair that names PRD-audit criteria
   is recorded in the kickback ledger, the engine adds a repair to the lap of the current
   verdict's attempt: the receipt id, the admitting criteria, and the task ids. This covers
   appended tasks, existing-task bindings and refusal rework alike.
   - **Missing lap:** when the history holds no lap for that attempt (a verdict written before
     this feature, or a lost history file), the lap is first recorded from the current verdict
     and the repair is then added.
   - **Idempotent:** a receipt id already on the lap is not added again.
   - **Outcome:** the repair stores no outcome. Each task's current status is resolved when the
     history is read (decision 6).

> **Amended 2026-12-19 by #3128:** Backfill from a current verdict requires verified expected absence. Unexpected loss first blocks admission.

5. **Recording fails closed.** The lap write is part of the verdict write, and the repair write is
   part of recording the pending repair.
   - A failed lap write is a verdict persistence failure, handled as that write's failure is
     today, with the history file named.
   - A failed repair write is handled as a failure to record the pending repair is today.
   - An existing history file that cannot be read is never overwritten; the write fails and names
     it.
6. **The reviewer receives prior laps in its existing `history` input.** `history` gains `laps`
   beside `decisions` and `cases`.
   - **Contents:** every recorded lap except the dispatching attempt's own, in ordinal order. Each
     lap shows its ordinal, attempt id, code stamp, completeness and PASS count. Each finding
     shows its id, kind, criterion id or NC ordinal, grade, intent relation, owner task,
     rationale, and disposition with authority. Each repair shows its receipt id, criteria, and
     each task id with its current status from the task-status record, or `unknown` when that
     record does not hold the task.
   - **Prose by reference:** the reviewer's evidence text stays in the history file. The input
     names the file's worktree-relative path and SHA-256 digest so the reviewer can read it.
   - **Bound:** `laps` counts toward the existing `history` byte limit. Exceeding it is the
     existing named input fault; laps are never truncated.
   - **Absence and faults:** with no history file, `laps` is empty, and `history` stays `absent`
     when there is also no widening history. A file that is corrupt or of an unsupported version
     is the existing named `history` input fault and is left in place.
   - **One contract:** `laps` is an additive part of `history`. The projection version stays 6,
     because nothing persists or compares a projection and an approved story pins that number.
     The serialized input is the same for every provider.

> **Amended 2026-12-19 by #3128:** Empty input on absence now requires verified admission or deliberate recorded restart. Unavailable history blocks review before grading.


> **Amended 2026-12-25 by #3126:** Expose validated links and reasons in the same bounded history. Validate against the exact admitted earlier laps supplied for this attempt. Reject unsupported, stale, duplicate or missing references. Keep history admission, size limits and restart rules intact.

7. **History is input only.** The judgment contract, its validator, the grades, routing,
   allowances, halt classes and the operator decision store are unchanged, and none of them reads
   the lap history.
   - Only PRD-audit laps appear in `laps`. As-built findings and cases, and build_review cases,
     are never included.
   - The reviewer policy (`skills/prd-audit/SKILL.md`) directs the reviewer to judge every
     criterion on the current evidence, to treat prior laps as context, and never to treat a
     prior grade, disposition or repair as approval.

> **Amended 2026-12-25 by #3126:** Only a validated relationship may constrain duplicate work. Same and recurrence preserve the obligation and restrict FIXABLE repair to current authorized owner reuse or explicit halt. Reopen a recurrence with its reason. Material change and new receive normal current routing. No relationship authorizes a grade, new approval, plan expansion, allowance change or override of a halt. Widening and policy authority remain separate. Validate consistency with any repair comparison for the same sources. Conflicting evidence blocks automated reuse. No separate comparison dispatch or store.

8. **Each change to the record is announced on the spine.** After a write that changes the
   record, the engine emits `prd_audit_lap_recorded` with the attempt id, the lap ordinal, the
   cause (`verdict`, `disposition` or `repair`), and finding counts by grade and by disposition.
   A write that changes nothing emits nothing. The event is persisted and rendered through the
   existing sinks.

## Assumptions

| # | Assumption | Basis | Confidence | Load-bearing | Impact if wrong | Approval |
|---|---|---|---|---|---|---|
| A1 | Every write of the PRD verdict, including each recorded-disposition update, goes through `persistPrdAuditVerdict` (two call sites in `step-runners.ts`, two in `conductor.ts`) | verified | 95% | yes | A lap or a disposition could be written without reaching the history | n/a |
| A2 | A pending repair is recorded only through `recordPendingRepair`, called from two sites in the conductor's remediation path, and it carries the admitting PRD-audit criteria | verified | 95% | yes | A repair could be admitted without reaching the history | n/a |
| A3 | Each audit dispatch gets its own attempt id: the serial path mints one per dispatch and the validation group mints one per member per round (`conductor.ts`) | verified | 90% | yes | Two laps could share an id and the later would replace the earlier | n/a |
| A4 | The kickback ledger is removed only at a genuinely fresh feature session (`clearKickbackLedger`, one caller) | verified | 90% | no | History could outlive or predate the allowance it describes | n/a |
| A5 | A stacked feature records its pending repair through the same `recordPendingRepair` call | inferred | 75% | no | A stacked feature's laps would show findings without their repairs until that path also records them | n/a |
| A6 | The reviewer can read a `.pipeline` file by path under both providers, as it already does for omitted diff files | inferred | 80% | no | Evidence prose would be unavailable to the reviewer; the inline rationale and dispositions remain | n/a |

## Consequences

### Positive
- A lap can see what earlier laps found, what was decided, and what repair was tried.
- #3126 and #3128 get a concrete record to reconcile against and to recover.
- No approved decision changes, so no other in-flight spec is blocked by this one.

### Negative
- The history is a second PRD-audit state file, and #3126 must decide whether to absorb it.
- A history file that cannot be written or read now fails an audit that would otherwise have run.
- A halt leaves no disposition on a finding; the reader has to infer it from the missing decision.

### Follow-up Actions
- [ ] #3126 decides how reconciliation results attach to these finding ids.
- [ ] #3128 adds the typed recovery path for missing, corrupt and over-limit history.
