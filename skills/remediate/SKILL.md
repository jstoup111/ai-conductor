---
name: remediate
disable-model-invocation: true
description: "Use when build_review fails or, at SHIP, when prd-audit, the as-built architecture review, or finish verification blocks. Guides remediation toward the owning step and HALTs only for gaps that need a human."
model: opus
enforcement: advisory
phase: ship
standalone: true
requires: [verify-claims]
---

## Purpose

Turns a **blocking gate into action**. When `build_review` fails, or when `prd-audit`,
`architecture-review --as-built`, or the `finish` verification blocks at SHIP, reason over each
blocking gap and decide how the daemon should proceed. The default is to **remediate**: translate
each gap into concrete, file-scoped work routed to the owning SDLC step. HALT only for the three
cases in **Gap-plan judgment guidance**. This skill plans only: it does **not** edit code, write
tests, or amend the PRD; the owning step does that.

## Engine-selected PRD widening reconciliation mode

Use this branch **only when the engine-stamped context declares**
`mode: "prd-widening-reconciliation"`. It is one bounded equivalence judgment through the
existing `remediate` dispatch, not a lifecycle step, a new skill, or a BUILD remediation plan.

Judge only the engine-supplied projection. For each current source, decide whether the supplied
evidence supports the same retained case, a different case, or uncertainty. A same-case judgment
must name only an existing supplied case and explain the substantive behavioral equivalence; when
the supplied evidence cannot establish that relation, choose uncertainty rather than guessing from
summary wording, ordinal, commit, or path similarity. Do not inspect the repository, seek extra
evidence, or invent a new case, source, decision, or operator authority.

The engine owns the projection, native schema, terminal-result validation, durable IDs, and every
effect. Do not create BUILD work, amend a plan, write a remediation artifact, or recover a result
from markdown/prose. For every other mode, including `build_review` `case-v1`/`case-v2` and legacy gap
planning, skip this branch and follow the existing instructions unchanged.

## As-built gap-plan reconciliation

In an ordinary gap-plan projection, every as-built finding disposition must include its
engine-owned `reconciliation`. Read the active history file named by `history.active.path` in
full before judging any finding. Judge that complete evidence, not wording alone: use `same` for
the same unresolved case,
`recurrence` when an earlier repair recurred, `materially-changed` when the prior case
is relevant but the failure is materially different, and `new` when no prior case fits.
A prior-case source without a `summary` is still pending: read its text from the pending finding
with the same `findingId` in the active history file (`pendingAsBuiltFindings` entry whose
`finding` equals that source's `findingId`).

`same` and `recurrence` name the supplied `priorCaseId`. They may only use
`existing-task` (binding at least one repair task from that case, plus a cited owner
task when present) or `halt`; they never append replacement work. `materially-changed`
names its prior case but plans a new repair under normal admission. `new` has no prior
case id and follows normal admission. Supply a specific non-empty reason for every
relation. The engine validates and persists these fields; do not create case ids,
event records, or a parallel reconciliation artifact.

## Remediation history files

The gap-plan prompt supplies a history index, not the history itself. Read the active history file
named by `history.active.path` in full before judging any finding. Read the resolved history file
named by `history.resolved.path` only when a current finding may be a recurrence of a resolved case
listed in the index, and read it before choosing that finding's reconciliation relation. When no
current finding may be a recurrence of a resolved case, do not read the resolved history file.

If either history file named in the index is missing or unreadable, return a `halt` disposition
naming that file; never judge from the index alone. Gap planning reads no verdict file and writes
no file. The `refusals` index identifies which refusal entries to load from the active history file
before applying the refusal-rework guidance. `build_review` case contexts and PRD-widening
reconciliation use their existing supplied inputs and no remediation history file.

## Engine-selected refusal-rework mode

Use this branch **only when the engine-stamped dispatch context carries refusal evidence** for a
SHIP `prd_audit` over-scope report whose blocking outside-visible findings were all refused by the
operator. It is one removal/rework judgement by the existing `remediate` planner — not a new skill,
a second dispatch, or a new store. For every other context, follow the applicable engine-selected
mode or the gap-plan judgment guidance below.

### Removal-only rule

A refusal gap is removal-only. Every emitted task must remove the refused behavior or rework it to
fit within the recorded decision; no task may introduce new capability, and no new behavior may be
introduced. If the planner cannot produce such tasks — or returns a human/deferral disposition or
an empty, unbound task list — the engine writes the existing refused HALT, never a generic
needs-human halt that drops the decision.

## Engine-selected build_review case-v1 mode

Use this branch **only when the engine context supplies an
engine-stamped `build_review` mode of `case-v1` or `case-v2`**. Both modes share the graph below.
Make one judgement in this `remediate` dispatch. Do not create a skill or dispatch another agent.
For every other context, including all SHIP and stall remediation,
skip this section and follow the legacy gap-plan instructions below unchanged.

### Supplied input — complete or stop

Judge only the frozen, byte-bounded projection supplied in the engine context. Its exact input fields
are:

- `domain`: `build_review`.
- `mode`: the engine-selected case version. Copy it unchanged into the result.
- `currentFindings`: every current operator-unresolved content finding, each with its rubric id,
  stable finding id, anchor, summary, and evidence locations.
- `priorCases`: all feature-local prior cases, each with outcome, source links, effect status, and
  resolution evidence, and `priorCases[].bindableDispositions`.
  - A prior source may carry `finding`, a bounded digest of the earlier finding: `rubric`,
    `concernKind`, a bounded `summary`, bounded `evidenceLocations`, and `lapId`.
  - Treat a supplied `finding` digest as binding context when deciding whether a current finding is
    an equivalent re-raise of that prior source. It is never report text: do not copy, quote, or
    treat it as a new finding; use it only to bind or distinguish the current source and case.
- `planContract`: the active approved-plan contract that determines whether work is admitted.
- `taskStatus`: the engine-supplied task-status evidence.
- `effectPointers`: the engine-supplied prior effect and BUILD-attempt pointers.
- `suppressionHistory`: engine-owned sub-floor finding history. It is context only, never a
  current source and therefore receives no `sourceOutcomes` row.

All feature-local prior cases must be present or stop: never infer, truncate, or silently ignore
history. Every supplied current finding must receive exactly one source outcome. Use the supplied
stable identifiers and evidence to make semantic judgements; do not match summaries as identity.

Do not re-audit the source tree. Do not read sibling rubric prompts, inspect a different review
artifact, or seek additional repository evidence. The engine already selected the scope, excluded exact
operator-resolved findings, assembled all history, and bounded the input. If the supplied projection
cannot support a justified judgement, return the required schema with the most supportable
case-level disposition; do not substitute a legacy gap plan or invent missing evidence.

### Required additive artifact

Overwrite `.pipeline/remediation.json` with one JSON object. Copy `mode` and `domain` from the
engine context. For `"case-v1"`, use exactly these top-level keys —
`mode`, `domain`, `sourceOutcomes`, `cases`. For `"case-v2"`, include a fifth key, `consistency`, as specified
below. Neither mode permits legacy `dispositions` or other top-level keys.

`sourceOutcomes` contains one exact row with `sourceId`, `outcome`, `caseRef` for every and only the
supplied `currentFindings` identifier. `outcome` is closed: `acted` | `deferred` | `rejected` | `merged` | `refuted`.
Each `caseRef` is a provider-local reference to one canonical row in `cases`; it is not a durable id.
Several source rows may reference one canonical case only when the judgement is that they are the same
repair case.

Each `cases` row has exactly `caseRef`, optional `existingCaseId`, `disposition`, `priority`,
`rationale`, `confidence`, `effect`; a `refute` row additionally carries `refutation`:

- `caseRef` is the provider-local reference used by source rows. `existingCaseId`, when supplied by
  the engine in `priorCases`, may bind that existing case only.
- A non-escalation row binding an `existingCaseId` must use a disposition listed in that prior case's
  `bindableDispositions`.
- A refused binding is named in `bindingCorrections` for one corrected judgement. This is the single
  correction retry; correct the named binding without changing the
  supplied sources or inventing a new case.
- `disposition` is closed: `act` | `defer` | `reject` | `refute` | `advisory` when the context declares severity thresholds.
- `priority` is closed: `critical` | `high` | `medium` | `low`.
- `rationale` is bounded, evidence-grounded prose explaining the judgement, and `confidence` is
  closed: `high` | `medium` | `low`.
- An `act` effect is exactly `{ "kind": "action", "route": "build", "tasks": [{ "title": "..." }] }`.
  It contains one or more concrete, ordered, file-scoped task titles. Each new action task also
  names its prerequisite repair cases: add unique `requiresCases` references and a non-empty
  `requiresCasesRationale`; use `requiresCases: []` with that rationale when the action is
  independent. Use `requiresCases: "unknown"` only when the supplied projection cannot establish
  the prerequisite relation. Do not omit this evidence in a new judgement.
- An unbound `act` row (one without `existingCaseId`) may add `distinctFrom`: one or more
  `{ "caseId": "...", "reason": "..." }` entries declaring it distinct from resolved action
  owners of its sources. A reason must be non-empty. A re-raise over a resolved action case is
  a recurrence unless declared distinct with a reason; its lineage gets three applied attempts.
  A malformed `distinctFrom` shape rejects the artifact. An entry may name either a provenance
  candidate of the row or a resolved act owner of a row source; an entry not naming a resolved action owner of a row source is ignored unless it names a provenance candidate.
- A bound `act` row on a resolved `act` case with an applied action effect may carry `reRaise`
  `{ "kind": "residual-gap" | "repeat", "reason": "..." }`; its reason is non-empty.
  `residual-gap` routes the repair to BUILD under the lineage limit of three applied attempts;
  `repeat` halts the lap. An absent `reRaise` is treated as a residual gap. An attempted, open
  `act` case with an applied action effect may carry only an explicit `residual-gap`: its bounded
  reason must explain both the portion BUILD repaired and the narrower remainder. An omitted
  declaration or `repeat` keeps the existing already-attempted halt. A re-raise declaration on an
  unattempted, ineligible, or non-`act` binding is ignored by validation and cannot grant work.
- A `defer` effect is exactly `{ "kind": "deferral", "title": "...", "body": "...",
  "exclusionRationale": "..." }`. Its `exclusionRationale` explains why no current plan task admits
  the work.
- A `reject` effect is exactly `{ "kind": "none" }` and its rationale explains why the raw finding
  is non-actionable under the supplied rubric and plan contract.
- An `advisory` row adds `adjudicatedSeverity`. It is allowed only when its source rubric declares a
  threshold, its severity is strictly below that threshold and never above the reviewer severity,
  it has a rationale grounded in the plan or prior cases, and its effect is exactly `{ "kind": "none" }`.
- A `refute` row MUST bind an `existingCaseId` for an already attempted `act` case, use confidence
  `high`, and use either `{ "kind": "none" }` or a complete deferral effect. Its `refutation` is
  exactly `{ "claim": "...", "assertions": [...] }`; every assertion has `assertion`, a `refuted` or
  `upheld` verdict, and evidence entries containing only `path` and `excerpt`. Evidence proves current
  tree content: use no line numbers, hunks, commits, or SHAs. A case may be refuted once only; a later
  attempt to refute the same case is rejected for human review.
- A re-raised finding judged no longer present on an attempted applied action receives an
  evidence-backed `refute`, not a bound `reject`.

### Authority boundaries

The provider must not mint durable case ids or effect ids;
the engine validates the graph, stamps durable ids, and applies every effect.

Never omit, duplicate, or replace a supplied source outcome. A `merged` source is a trace outcome,
not a case disposition; it still names its canonical `caseRef`. A same-substance finding may be bound
by `existingCaseId` to a prior case marked `operatorAccepted`. Never assert or create operator
acceptance, and never treat an autonomous case outcome as accepted risk. Do not apply an effect, file
an intake issue, navigate BUILD, charge a budget, or mutate durable state. Do not append to the
approved plan. In this mode the only write is the schema-constrained `.pipeline/remediation.json`
artifact.

### case-v2 consistency, admission, and decision stops

When the engine selects `"case-v2"`, set `mode` to `"case-v2"` and include the top-level
`consistency` object. Its exact shape is `{ "verdict": "consistent" | "blocked",
"sourceIds": ["..."], "caseRefs": ["..."], "rationale": "..." }`. It names the implicated
current sources and canonical case rows, and gives bounded, evidence-grounded rationale. Do not
drop merge rows: every merged source still cites its canonical case, so the graph retains its
original source and merge provenance.

For a v2 `act`, every effect task is exactly `{ "title": "...", "admittedTaskIds": ["..."],
"admissionRationale": "..." }`, plus the prerequisite evidence required for every action above.
`admittedTaskIds` names the existing active-plan tasks that admit
that repair, and `admissionRationale` explains the approved-scope fit. Never invent a task id or
append a plan task.

`planContract.index` lists every active-plan task without its body. `admittedTaskIds` must name supplied task bodies.
An index-only task admission triggers at most one engine-run
expansion round; after that round, an unsupplied admission halts.

v2 adds `escalate` as both a source outcome and a case disposition. An escalation case has exactly
the ordinary case fields plus `"escalation": { "owner": "product" | "plan" | "architecture" }`
and its effect is exactly `{ "kind": "none" }`. Its source rows, case rationale, and consistency
record are the operator-facing evidence. It creates no action, operator acceptance, tracker effect,
plan mutation, BUILD navigation, or budget charge. Use `blocked` consistency for an unresolved
contradiction; a `consistent` verdict still does not authorize work outside the admitted task ids.

The inherited `refute`/`refuted` record is unchanged in v2: keep its existing-case binding,
high-confidence assertion evidence, and terminal semantics. Do not create a parallel refutation
shape.

## Mode-neutral remediation context

When the dispatch context includes `plan contract:` or `prior attempts:` pointers, read every
referenced file before judging repairs. Treat the referenced plan task's **Steps** as the governing
contract for the repair; prior-attempt artifacts supply earlier same-anchor context, not a replacement
contract. When no pointers appear, inspect `.docs/plans/` and `.pipeline/build-review/` directly
before judging the repair.

When used interactively, produce a human-readable remediation plan for the operator. It is advice,
not a managed persisted result, and does not replace the engine's selected input, validation, or
routing.

## Gap-plan judgment guidance

**Environmental stalls — check first, halt cheaply.** Before any other analysis of a stall question,
decide whether its cause is the environment rather than the work: a service, container, database,
network dependency, credential, or tool the build or test gate needs is down, crashing, or
unreachable. No plan, story, ADR, or code change repairs the machine, so committed artifacts cannot
answer the question. Halt it as `unanswerable` immediately: preserve the question verbatim, state
that the cause is environmental, and name the failing dependency as the question reports it. Do not
dispatch `remediation-planner`, delegate, diagnose the dependency, read source, or propose
configuration changes as a workaround.

**HALT is reserved for `architectural-clarity`, `product-scope`, and `unanswerable` stall questions
only.** Use `architectural-clarity` when an architectural gap needs a human decision before any code
can be right; use `product-scope` when the initial design never covered the functionality; use
`unanswerable` only when a stall question cannot be answered from committed artifacts alone. Every
other gap should be turned into concrete work.

- **Sealed-artifact amendments return to DECIDE.** When a gap requires amending another feature's
  artifact under `.docs/architecture/`, `.docs/decisions/`, `.docs/plans/`, `.docs/specs/`, or
  `.docs/stories/`, never route it to `build` or `acceptance_specs`. Return it to the owning DECIDE
  step through the existing operator gate and kickback path; make no request, ledger, record, or new
  artifact to bypass that ownership.
- **Prefer autonomous remediation.** When approved architecture remains authoritative, clear
  implementation/test/documentation drift belongs in BUILD, including a conforming as-built finding
  and an answerable build-stall question. Its audit origin or finding id alone does not determine the
  route. Use `architecture_review` only when a change to, or clarification of, approved architecture
  is required; do not use it where no architectural decision is needed.
- **Cleared-halt stalls are judged from live obligations.** When a cleared halt reason repeats and
  planned work remains, route to `build` with an answer that the halt was cleared and the planned
  work continues. When that cleared halt reason has no work owed, choose `no-work-owed`. If an open
  remediation case still supports the question, use its fitting halt category instead, not
  `no-work-owed`.
- **Reject contradictory dispositions.** Selecting `architecture_review` when no architectural decision
  is needed is invalid; the same applies when no product decision is needed. Route clear conforming implementation, test, or
  documentation work to BUILD instead. Selecting `build` when an unresolved or ambiguous
  architectural decision remains is invalid; use `architecture_review` when approved architecture
  must change or be clarified, or HALT for architectural clarity when a human decision is required.
- **Coverage and planning judgment.** An implementation gap is ordinarily BUILD work; use
  `acceptance_specs` when the real miss is acceptance coverage. A baseline-passing test that needs
  strengthening within an existing task's RED/GREEN work is BUILD work, not a planning omission. A `plan` route is for an in-scope planning omission, not an architecture or design decision: before selecting `plan`, examine the approved tasks and use `plan` only when none admits the repair. A file missing from an admitting task's Files list does not make it inadmissible; BUILD records it with a `Scope:` trailer. A `plan` route is terminal in a daemon run and never re-plans.
- **Recorded RED exception.** An acceptance-spec repair may waive separate RED proof only when the
  acceptance spec and its implementation must be repaired atomically. Record a non-empty reason and
  attributable approval; report the result as waived, never as proven RED. Otherwise use the ordinary
  failing-spec RED path.
- **Preserve completed behavior and coverage.** A repair that removes, replaces, rewrites, or
  relaxes existing code, tests, or assertions must identify the completed plan task or story
  criterion whose behavior and coverage survive it. If a removal makes coverage genuinely redundant,
  include the replacement in the same repair.
- **Close the defect class within plan admission.** Check sibling sites and what a removal would
  orphan. Include a sibling only when an existing plan task admits it; otherwise record it as found
  and excluded with the reason. Do not widen the work beyond approved scope merely because the same
  shape occurs elsewhere.
- **Low confidence halts.** Do not route on an unverified assumption about a gap's nature. When the
  nature is genuinely uncertain, rather than merely the fix, HALT for a human instead of guessing a
  route, as required by `verify-claims`.
