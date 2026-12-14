# ADR: Durable PRD widening decision reconciliation

**Date:** 2026-09-07
**Status:** APPROVED
**Deciders:** James Stoup, composer session for #2429
**Approval:** Operator accepted D1-D10 in chat after reviewing the architecture proposal.

## Context and verified implementation basis


The operator explicitly authorized proceeding against #2383 implementation before merge. Inspected immutable PR #2393 head bf6a0336cb184894097b132f9fd227b4f89bf54c. GitHub reports OPEN, draft, with ci-gate SUCCESS; this is implementation evidence, not a claim it shipped. The native #2429 blocked_by #2383 edge remains for implementation ordering.

At that revision, RemediationCaseStoreState adds optional suppressions to version v1, normalizes absent suppressions to [], validates their identities, and preserves them through mutate. persistBuildReviewSuppressions writes through that same store before the effective pass/fail fork. The adjudication context receives prior cases and suppressions; finalized exact source outcomes can skip a repeat judge. RemediationCaseRecord still admits only domain build_review. The class expressly owns autonomous state, never the separate operator dispositions.

At spec base 33ad7de51, routeCurrentPrdAuditOverScope validates cleared decisions against current summaries before recording them. readOverScopeDecisions treats corruption as absence. Both import and completion use the 0.8 summary-overlap matcher. These are the in-scope failures; merely adding reviewer context does not repair them.

Installed CLI help verifies Claude --json-schema and Codex exec --output-schema. InvokeOptions and the inspected provider paths do not expose a shared output-schema option yet. Thus native constrained reconciliation output needs narrow provider plumbing in this slice; it is not already supplied by #2383. No claim is made that the local help probe proves end-to-end invocation behavior.

## Options Considered

1. Extend the real case store with a distinct PRD widening domain, keep operator decisions separate, and use a narrowly typed reconciliation mode of existing remediate. Selected: establishes a second real consumer without granting PRD findings build-review act/defer powers.
2. Keep an entirely independent PRD history and judge stack. Fewer immediate shared edits, but duplicates the bookkeeping the operator wants shared; later consolidation would be another migration.
3. Force PRD widening into build_review case dispositions. Rejected: an operator-only scope decision must not become autonomous act, defer, reject, or a repair task.

## Decision

### D1 — Authority has two separate records

Operator accept/refuse authority remains in accepted-widenings.json, upgraded to version 2 with engine decision IDs, feature identity, original finding/source reference, explicit decision, rationale, operator identity, and an engine-ordered revision. Historical records are immutable; supersession explicitly names an earlier decision for the same case. A provider cannot author these fields or supersede a decision. Existing story-criterion decisions retain criterion-only scope. An NC decision binds the original behavior, not a current report ordinal.

> **Amended 2026-12-13 by #2204:** The same decision store also holds engine-attributed applications of explicit operator policy, bound to the actual finding and current evidence even for a story criterion. Human decisions retain their original scope and precedence. Neither model output nor case similarity creates authority. See adr-2026-12-13-explicit-policy-over-scope-authority D1–D4.

Autonomous relationships belong in remediation-cases.json under a new discriminated prd_widening case shape, with engine case IDs, immutable original source snapshots, current source links, and reconciliation reasons. These records have no build work order, deferral issue, autonomous acceptance, confidence suppression, or act/defer/reject disposition. A relationship alone is never an operator decision.

### D2 — Extend existing storage machinery without losing #2383 data

Use the existing RemediationCaseStore lease and atomic mutate seam. Introduce a version-2 envelope with a tagged union of build_review and prd_widening records. Preserve existing build_review records, effects, suppression entries, and feature identity on v1-to-v2 migration. Preserve the existing feature identity version independently of the envelope version. Validate source uniqueness within its domain namespace; a lap-local NC ordinal is not a global source ID.

Every build-review consumer filters or exhaustively handles its own domain. Build-review mutations preserve PRD records; PRD mutations preserve build-review records and suppressions. Existing build-review source/outcome, suppression, and recurrence behavior is unchanged. Unknown versions/domains and malformed state fail explicitly; never normalize corruption to an empty successful store. Downgrading to an older writer is unsupported and must fail closed rather than overwrite newer state.

This is the first real second-domain implementation. Shared storage and projection primitives are reused; shared gate authority is not inferred. Cross-gate equivalence still belongs to #2441.

### D3 — Capture original decisions before current-report reconciliation

When presenting a new over-scope halt, persist an engine-stamped decision offer with the feature, original finding evidence, report snapshot, and offered case reference before rendering the editable block. Capture runs at PRD-audit entry before dispatch and remains idempotently callable from both existing over-scope routing paths. Explicit accept/refuse plus rationale and resolved operator identity is required; pending or a machine clear grants nothing.

The engine validates the cleared entry against its original offer, never against a replacement report. Only the editable decision and rationale may change; an altered immutable offer reference is a named defect. Save the source/case first, then the decision referring to it, then any effective binding. A crash between these writes leaves a harmless undecided case, never an accepted finding without authority. A stable offer/entry identity prevents re-import of an old clear from overriding a later explicit reversal.

On a refused current finding, expose an explicit revise-decision entry referring to the existing decision, with no default acceptance. This makes a later operator reversal possible without silently treating an unchanged old clear as a new decision.

> **Amended 2026-10-31 by #3548:** Offer validation applies to NC entries, not to a whole cleared
> block. Capture decides scope per entry. An NC entry, or any entry carrying an offer reference,
> must match its persisted offer as above. A story-criterion entry with no offer reference keeps
> D1's criterion-only scope. It is captured from its rendered criterion, summary, explicit
> decision and rationale through the same deterministic criterion-and-summary provenance as a D4
> legacy clear, and becomes effective by criterion name. It is captured only when its criterion is
> an outside-visible OVER_SCOPE finding in the persisted PRD-audit verdict that rendered the halt;
> a criterion the halt never offered, or an unreadable verdict, is a named defect that grants
> nothing. One entry's defect never rejects a
> sibling, and an entry left `pending` grants nothing in any block. Each capture defect names its
> own recovery reason and, when the entry is readable, its criterion. A defect in a cleared block
> is never reported as malformed widening history; that reason belongs to stored history that is
> corrupt. Stored-history failures map exhaustively too: an unknown version or unsupported row is
> unsupported history, another feature's store is a foreign feature, and a failed read or write is
> a persistence failure.

### D4 — Legacy authority is preserved, not guessed away

Read current version-1 decisions and existing fenced HALT.cleared entries before migration. Valid stored rows become legacy source snapshots with their full original evidence and attribution; preserve append order for decision precedence. Identical row replays are inert. Malformed stores remain intact and produce named recovery rather than partial overwrite.

A pre-offer legacy clear can be imported from its original authored summary and explicit decision/rationale using the existing machine-owner resolution; mark its provenance as legacy-clear rather than inventing an offer. It need not match the latest report to enter durable history. It cannot become effective on a current NC finding until reconciliation establishes the relationship. Ambiguous legacy identity remains durable but unresolved; multiple candidate matches do not inherit acceptance. A retired, unsupported format is named with a recovery path; no silent absence.

> **Amended 2026-10-31 by #3548:** A current-format block (a JSON array of rendered entries) is
> never a retired format. The legacy whole-block import above still applies to a block whose
> entries all lack offer references and all carry an explicit decision. Any other array is
> captured per entry under D3 as amended, so a pending row or a mix with offer-bearing NC entries
> never makes it `unsupported`.

### D5 — One source-complete judgment for unmatched current NC findings

After the current PRD report is parsed, the over-scope coordinator assembles all valid current NC widening findings and all feature-local PRD widening history, including accepted, refused, superseded, absent, and unresolved cases. Story-criterion decisions are handled mechanically and are not rematched semantically. Include original and current source evidence, feature diff identity, decision revisions, prior validated relationships, and relevant code evidence pointers.

A validated prior relationship may be reused only for the identical source snapshot, code/diff snapshot, decision revision, and contract version. Report-local key reuse, shared commit/path, token similarity, or an unchanged summary alone is insufficient. Drift enters one existing remediate dispatch in prd-widening-reconciliation mode. This is a separate bounded responsibility from the existing gap-planning mode, not a new lifecycle step or a second cross-gate adjudicator. A lap may still need its existing gap-planning dispatch for unrelated FIXABLE/PLAN_GAP findings; #2060 owns consolidation.

The result covers each supplied current source exactly once with same-case(existing case ID), different, or uncertain(candidate case IDs and reason). New case IDs are stamped only by the engine after validation. A same-case result needs a substantive explanation; incomplete evidence may be uncertain. No judge verdict directly says accepted or refused.

> **Amended 2026-09-30 by #2521:** D5.1 replaces the current-report parse with the validated
> typed PRD finding set and its typed intent relations. Independent-entry diagnostics remain
> blocking; valid siblings remain available as evidence under the existing routing rules.
> Criterion-scoped decisions and the NC semantic reconciliation owner are unchanged. Original
> source/case IDs and historical snapshots remain durable; presentation ordinals and report
> prose grant no authority.

### D6 — Engine-owned native output contract

Define the closed versioned input projection and JSON output schema in the engine. Thread a narrowly optional schema contract through InvokeOptions and the existing selected-provider execution path. Claude passes its native JSON-schema option; Codex uses an engine-created schema file under the feature invocation scratch directory and its native output-schema option. The adapter consumes the provider's final structured result, not markdown or arbitrary intermediate tool text. The engine validates the schema again and validates all cross-record relationships.

No other step's parser is migrated in #2429. Skills carry judgment guidance for this mode, not output-table formatting or a duplicate schema. Unsupported schema capability, absent terminal output, malformed JSON, or field violations are named mechanical failures. Existing invocations with no schema option remain unchanged. Both providers must be covered with faithful adapter fixtures; real provider calls are opt-in smoke-only. Preserve self-host write containment for the schema file.

This supplies only the contract needed here and is an incremental implementation of #2188's direction. Consume a compatible shared seam if it lands before BUILD; do not introduce a competing second option. Coordinate that ownership in #2188 before land.

> **Amended 2026-09-30 by #2521:** D6.3 adds `prd_audit` as the fourth consumer of the
> existing native-schema seam, using the one-shot skill path in managed auto and interactive
> runs. Its versioned engine-rendered input contains sealed criteria, plan ownership/Done-when
> and intent, applicable PRD/coherence context, scoped changes and available prior findings
> and attributable decisions. Its terminal output carries only judgment. One engine schema
> supplies native enforcement and the rendered output shape; validation resolves references
> against the supplied authoritative feature artifacts. The engine persists the typed verdict,
> renders the report, and supplies every consumer through one reader. Skills keep judgment
> guidance and standalone human use, not machine input recipes or table grammar. No provider
> option, adapter, registry, decision authority or reconciliation responsibility is added.

> **Amended 2026-10-06 by #2522:** D6.4 adds `remediate` gap planning as the fifth consumer of
> the existing native-schema seam, as a second mode on the existing remediation request. Its
> versioned engine-rendered input carries the requesting source, required typed references
> (PRD-audit FIXABLE criteria and engine-stamped as-built REMEDIABLE findings), untyped source
> evidence under its existing key grammar, owning plan tasks, applicable prior decisions already
> held in engine state, and the code-owned disposition vocabulary. One static engine schema
> supplies native enforcement and the rendered shape; the engine validates reference accounting,
> vocabulary, and owner binding, persists the plan stamped with its attempt, and supplies
> `planRemediation` through one reader. The skill keeps judgment guidance, not output format,
> vocabulary, or input recipes. D5's reconciliation mode and the build_review case adjudication
> mode are unchanged. No provider option, adapter, or step is added.

### D7 — Bounded inputs and retries never erase obligations

Initial bounds: 512 current sources, 128 PRD cases, 512 source links per case, 64 evidence pointers per source, 256 bytes per identifier/reference, 8000 bytes per prose field, and 128 KiB total serialized reconciliation input. These are explicit approved engineering limits based on the existing build-review context precedent, not measurements of this feature's needs. Overflow names the dimension, actual size, and limit and blocks reconciliation without truncation or history pruning.

At most one successful semantic reconciliation is accepted per unchanged frozen input. An uncertain result is terminal for that snapshot and asks for an explicit operator decision; it does not retry for a more agreeable answer. Mechanical dispatch failures use the configured remediate attempt allowance and then a named halt. Reconciliation never charges a BUILD or plan-growth allowance. Restart reuses committed evidence for the same input rather than replaying a completed judgment.

> **Amended 2026-09-30 by #2521:** D7.2 applies the named-bound rule to the full PRD-audit
> input projection. Required structured dimensions and total size have finite engine constants
> based on the corresponding corpus at BUILD; plan-task and criterion limits have a 256 KiB
> floor and fit the largest observed corresponding input. PRD/coherence/available-history
> constants are measured and rounded up, and the total accommodates documented component
> limits plus envelope overhead. Missing/unreadable/over-limit required input faults before
> invocation, naming source/dimension and actual/limit for overflow, with no truncation or
> repeated provider call. Diff caps follow as-built (256 KiB per file, 512 KiB total), with
> explicit omitted paths/digests for read-only inspection. Optional absent PRD/history is
> represented honestly; present corrupt/foreign/unsupported authority is never absence.
> Existing widening-reconciliation limits and allowances remain unchanged.

> **Amended 2026-10-06 by #2522:** D7.3 applies the named-bound rule to the remediation gap-plan
> projection. Required structured dimensions have finite engine constants sized from the
> corresponding corpus at BUILD and rounded up; untyped evidence text follows the as-built
> per-file and total caps with explicit omission digests. Missing, unreadable, or over-limit
> required input faults before invocation, naming the dimension, source, and actual/limit, with
> no truncation and no repeated provider call. Mechanical output failures use the configured
> remediate attempt allowance. Existing reconciliation limits and allowances are unchanged.

> **Amended 2026-11-15 by #3677:** D7.4 removes the named-bound rule from the four history
> dimensions of the remediation gap-plan projection: prior as-built cases, pending as-built
> findings, prior laps, and refusals. The engine writes them in full to frozen per-attempt
> files under `.pipeline/remediation-history/` before every gap-plan dispatch: an active
> snapshot the agent always reads, and a resolved archive of resolved prior cases that the agent
> reads only when a current finding may be a recurrence. A resolved case whose source carries a
> current pending finding id stays in the active snapshot. The prompt carries only an index of
> ids and counts with each file's path and digest. They
> have no byte limit and cannot raise an over-limit fault. D7.3 still governs required
> references, tasks, untyped evidence, and the total inlined payload. A snapshot write failure
> is a named mechanical fault. A projection size overflow is never a needs-human halt; that
> class is kept for a prior repair task missing from the active plan and an unreadable case
> store. Plan validation keeps using the engine's in-memory projection, never the files. The
> caps were sized from a past corpus and halted a feature on ordinary history.

### D8 — Commit relationships with optimistic freshness, classify mechanically

Capture a digest of the report/source set, code/diff snapshot, feature identity, and decision-store revision before dispatch. Recheck all of them under the state transition boundary before publishing relationships. A newer decision or changed report invalidates the proposed result; leave the prior authority intact and request fresh reconciliation rather than committing stale output. Do not hold the store lease across a provider call.

Once relationships are durable, derive accepted, blocking-refused, blocking-undecided, or not-blocking from those relationships plus current authoritative decisions. Routing, verdict projection, artifact completion, and ship rendering consume that same classification and freshness evidence. They never call an LLM or re-run summary similarity independently. A raw reviewer statement that an approval exists cannot satisfy completion.

An absent current finding may make its refusal presently moot, but does not delete the refusal or history. Recurrence is reconciled against the retained case. A changed/refused widening cannot be silently converted into a repair task by this slice.

> **Amended 2026-10-03 by #2931:** A refused widening is now explicitly, not silently, converted into bounded removal/rework when every blocking finding is refused. Routing consumes this decision's classification unchanged, and the task binds the refusal decision id. See adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework.

> **Amended 2026-09-30 by #2521:** D8.1 computes current-source freshness from the canonical
> source-bearing typed judgment, excluding derived report formatting and recorded-disposition
> projections. Keep source/code/feature/decision-revision/version checks and increment the
> projection contract version when its representation changes. Historical original Markdown
> snapshots remain immutable context, never a current verdict; existing provenance fields
> may store a bounded deterministic rendering of validated source without parsing it for
> authority. Existing decisions and cases survive; representation change may require fresh
> reconciliation, never re-approval solely for presentation drift.

### D9 — Recovery and observability follow existing ownership

Persist decision and relation state as state, using the existing durable stores. Extend the existing ConductorEvent spine for offers, imports, relationship results, stale/invalid rejection, legacy recovery, and exact-result reuse. Events carry IDs and bounded reasons; original operator rationale remains attributable in the state/report. No watcher, separate event schema, or telemetry sidecar is added.

Missing attribution, write/lease failure, ambiguous legacy binding, corrupted stores, malformed current rows, stale output, and projection failure each have explicit recovery text. A valid sibling decision may be saved while another cleared row is defective, but defects stay visible and cannot yield a clean gate. Report parser completeness remains independently blocking.

### D10 — Architectural amendments and delivery boundary

After approval, amend the older over-scope ADR beside D3/D4/D5/D7/D8 to replace current-report/prose binding and corruption-as-absence with this capture/reconciliation contract. Preserve original ADR text with the harness amendment form. Replace the old no-owner story 4 assertions that require re-asking solely for rewording/renumbering, and the stale clear-time current-key requirement, in place without amendment records. Do this in DECIDE, never as BUILD tasks. Limit amendments to assertions actually superseded.

The existing mixed-build-review ADR and #2383's suppression/recurrence behavior remain authoritative for build_review. No NC confidence floor, plan task append, cross-gate equivalence, rubric expansion, or combined-budget redesign is introduced. Architecture/plan authoring proceeds against the inspected #2383 head as authorized; BUILD waits for the dependency. Recheck a materially changed dependency diff before land and adapt affected contracts, without reopening unrelated scope.

> **Amended 2026-09-22 by #2384:** D6 introduced the narrowly optional native output-schema contract
> on `InvokeOptions` and said "No other step's parser is migrated in #2429" and "do not introduce a
> competing second option". This amendment records the second consumer.
>
> **D6.1 — build_review rubric dispatch consumes the same native-schema seam.** Every build_review
> catalog member's dispatch passes its rubric contract descriptor's JSON Schema through the existing
> `nativeSchema` invocation option and consumes the provider's terminal structured result, exactly as
> the PRD-widening reconciliation does. No second option, adapter flag, or scratch-home lifecycle is
> introduced; Claude's native JSON-schema option and Codex's engine-owned schema file under the
> invocation scratch directory are reused unchanged, and self-host write containment for the schema
> file is preserved. Unsupported schema capability, an absent terminal structured result, malformed
> JSON, and field violations remain named mechanical failures; for build_review they are routed
> through the mechanical-fault lane of adr-2026-08-18-mechanical-rubric-faults-are-their-own-lane
> under its closed causes.

> **Amended 2026-09-23 by #2188:** D6 and D6.1 record the first two consumers of the native
> output contract. This amendment records the third and gives the as-built step bounded,
> engine-rendered inputs.
>
> **D6.2 — `architecture_review_as_built` consumes the same seam, with an engine-rendered input
> projection.** The as-built step dispatches through the existing `nativeSchema` option on the
> one-shot skill path with `interactive: false`, and consumes only the terminal structured
> result. `interactive` is false because the Claude adapter refuses native schemas
> interactively and the Codex REPL returns plain text. The engine owns a versioned as-built input
> projection containing:
>
> - the changed-file stat and per-file hunks at default context;
> - the plan's task ids and `Done when` blocks (`parsePlanTaskDoneWhen`);
> - the sealed story criteria;
> - the resolved as-built check policy and the approved diagram paths;
> - pending remediation findings; and
> - the decision ids and text of the governing APPROVED ADRs.
>
> The governing ADRs are those the plan's Architecture Obligation Coverage table cites, together
> with ADRs added or modified in the feature diff, filtered to APPROVED
> (adr-2026-08-08-single-adr-approval-parser-three-rungs rung 3). The reviewer may still read
> code, and any other APPROVED ADR, on demand. The engine also owns a versioned output
> contract. Its JSON Schema is the single source: the same schema is handed to the provider and
> rendered as the prompt's shape. No second option, adapter flag, or scratch lifecycle is added.
> Auth, rate-limit, and model-availability classification runs before any structured-output
> fault. The as-built section of the skill carries judgement guidance only, and the provider
> skill-contract audit fails if as-built input recipes or output-format prose return.
>
> **D7.1 — As-built input bounds.** D7's named-overflow rule applies to the as-built projection.
> Its limits are explicit engineering constants, each no smaller than the largest corresponding
> input in the repository's `.docs/` corpus when BUILD starts. Diff content over its per-file or
> total cap is not a fault: the projection lists each omitted file with its path and content
> digest, and the reviewer reads it on demand. A required structured dimension (plan tasks and
> `Done when` blocks, sealed story criteria, a governing ADR's decisions) that is missing,
> unreadable, or over its limit is a deterministic fault. It names the dimension, the actual
> size, and the limit, and halts without retry and without truncation. An empty governing-ADR set
> is not a fault: the projection states that no ADR is pre-selected, and ADR compliance keeps
> today's enablement (on whenever APPROVED ADRs exist in the repository), judged against APPROVED
> ADRs the reviewer reads on demand. An absent diagram set is not a fault and disables diagram
> drift as today (adr-2026-08-22-as-built-review-runs-always-with-plan-gap decision 1).

## Consequences

### Positive

Original operator authority survives reviewer wording drift. A second real case-history domain reuses existing persistent machinery while retaining separate gate authority. Invalid and uncertain outcomes remain visible without erasing decisions.

### Negative

This slice requires two versioned store migrations and narrow provider schema support. Semantic equivalence remains a fallible judgment; validation guarantees authority and source completeness, not the truth of an incorrect same-case judgment. The original decision and source trace support inspection and correction.

### Follow-up Actions

- Author acceptance stories and a mechanism-based implementation plan under this ADR.
- Preserve the native dependency on #2383 and verify changed predecessor contracts before land.
- Continue later review-history, combined-routing, and cross-gate slices under #2440, #2060, and #2441.
