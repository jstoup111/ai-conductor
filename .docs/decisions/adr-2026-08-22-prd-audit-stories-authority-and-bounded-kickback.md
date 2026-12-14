# ADR: prd_audit judges stories as authority, runs always, and owns the only bounded kickback
**Date:** 2026-08-22
**Status:** APPROVED
**Deciders:** operator (James Stoup), engineer session for jstoup111/ai-conductor#1805
**Amends:** adr-2026-07-10-validation-group-join, adr-2026-07-20-post-rebase-delta-aware-invalidation, adr-2026-08-13-markdown-default-inversion, adr-2026-06-29-track-marker-location, adr-2026-06-29-explore-prd-split-track-in-explore, adr-2026-07-13-retry-classify-rerun-vs-route, adr-2026-08-12-cumulative-build-review-convergence-bound, adr-2026-07-26-cross-dispatch-kickback-livelock-bound, adr-2026-07-27-protected-artifact-seal-self-amendment-visibility, adr-2026-08-12-operator-reseal-as-second-scope-justification, adr-2026-08-09-non-blocking-plan-scope-containment

## Context

`prd_audit` is skipped on the technical track (`steps.ts:228`) and most features are classified
technical, so the delivered-requirements question is usually never asked. Its kickback appends
`rem-*` tasks through `appendRemediationTasks` (`conductor.ts:2756`) with no per-feature bound.
`.docs/` is excluded from every gate surface (adr-2026-08-13-markdown-default-inversion), so no
gate can currently react to an acceptance-criteria change. Daemon-mode kickbacks to DECIDE must
halt (adr-2026-07-27-daemon-decide-kickback-halt, adr-2026-08-03-fail-closed-decide-entry).

## Options Considered

### Option A: Two gates — prd_audit on FRs plus a new stories audit
- **Cons:** re-creates the one-question-two-judges pattern this feature removes.

### Option B: Rename prd_audit to a stories audit
- **Cons:** a rename touches step names, config, `rem-prd-audit-*` ids in merged plans, telemetry,
  the eval corpus, and needs a consumer migration — for no behavior change.

### Option C: Keep the name; re-key the contract; run always; bound the kickback (chosen)

## Decision

1. **Authority.** The stories' acceptance criteria are the contract. PRD FRs (when a PRD exists) and
   the plan's stated outcome are intent context. Coverage is read through the committed coherence
   mapping where present (adr-2026-07-22-coherence-gate-placement-and-validation-split) and the plan's
   `**Stories:**` resolver (adr-2026-08-05-token-first-stories-reference-normalization).
2. **Run rule.** `prd_audit` runs on every feature, every tier, every track. `skippableForTracks`
   is removed; `configDisableAllowed` stays the only skip. The technical-track default of
   adr-2026-06-29-track-marker-location becomes inert for this step. `GATE_SURFACE.prd_audit`
   adds `.docs/stories/**` and `.docs/specs/**` as declared inputs so a criteria edit invalidates a
   prior PASS (a scoped carve-out to the markdown inversion; the partition itself is unchanged).
3. **Grades.** Each finding carries exactly one of `PASS | FIXABLE | PLAN_GAP | OVER_SCOPE`, schema-
   constrained; the engine derives the gate outcome. `FIXABLE` must name an owning plan task id and
   a story criterion id; a finding naming neither is rejected as malformed by the same parser that
   validates the verdict table, and never becomes work. The existing `ALIGNED|PARTIAL|DIVERGED|MISSING`
   per-FR table remains as evidence rows; the grade is what routes.

   > **Amended 2026-08-25 by #1848:** An `OVER_SCOPE` finding that owns no story criterion is a
   > legitimate first-class finding, not malformed: it is reported under the
   > `## Findings without an owning criterion` section with a report-scoped `NC.<n>` key (key
   > semantics and decision binding: adr-2026-08-24-over-scope-decision-block-and-durable-refusals
   > D4 as amended by #1848). The malformed-rejection rule above continues to apply to
   > `FIXABLE`/`PLAN_GAP`/`PASS` rows and to any row whose key matches neither the
   > story-criterion form nor an in-section `NC.<n>` form — but rejection is now per-row: rows
   > carrying an invalid or duplicated key are rejected individually with a named diagnostic
   > while sibling rows stay consumed (departing from adr-2026-08-13 §1's whole-result failure —
   > prd-audit rows are independently meaningful verdicts). A rejected row still blocks the gate
   > and the halt names each rejected row and why; report-level faults (missing PRD marker or
   > Verdict Table) remain whole-report mechanical faults. Findings with no owning criterion
   > still never become work — they route only to the operator decision block.
   > **Amended 2026-10-03 by #2931:** The exception is a finding the operator has explicitly *refused*. It may become bounded removal/rework through the existing append seam. The refusal decision id binds that task in place of an owning criterion or parent task. Unrefused no-owner findings still never become work. See adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework.

   > **Amended 2026-12-13 by #2204:** An independently verified policy refusal also qualifies for bounded removal under the same limits. Unresolved findings without an owning criterion still require the operator. See adr-2026-12-13-explicit-policy-over-scope-authority D1–D4.
   > **Amended 2026-09-30 by #2521:** Decision 3's machine carrier is now the engine-validated
   > typed PRD verdict, with structured criterion/task/requirement references and explicit
   > intent relations. The Markdown tables become a human view, never a parser contract.
   > Preserve all four grades, one FIXABLE parent, shared reference resolution, complete
   > criterion coverage, and independent-entry rejection with valid siblings retained.
   > Every carrier of a duplicated normalized criterion is rejected. Incomplete evidence
   > blocks satisfaction and cannot become a repair task or gain an approval through an
   > override. No-owner observations still admit only OVER_SCOPE; the engine assigns their
   > presentation ordinals, which grant no identity or authority. PRD/story traceability
   > gaps remain explicit and blocking; no fabricated criterion or new repair authority
   > is introduced. A malformed/absent result envelope is a mechanical no-verdict fault.

> **Amended 2026-10-12 by #2944:** In a stacked feature, refusal rework admitted under the #2931
> amendment is placed in a host child by the engine's residue routing call, and appended there
> through the same seam and caps (`adr-2026-10-12-routed-whole-feature-repair` decisions 3 and 9).


4. **Scope-as-intent.** `OVER_SCOPE` judges shipped behavior against the plan and intent (PRD
   Goals/Non-Goals and In/Out Scope, else stories + plan outcome). Within intent → self-accepted and
   recorded as a widening; outside intent, not user-visible → recorded, ships; outside intent,
   user-visible → HALT. Operator-reseal rationale justification (formerly a Scope sub-rule) is judged
   here; seal detection stays mechanical at commit.

   > **Amended 2026-12-13 by #2204:** Apply adr-2026-12-13-explicit-policy-over-scope-authority D1–D4 before requesting a human decision on a visible widening. Retain valid human decisions. Only independently verified explicit policy can settle a remaining finding automatically. Unresolved findings still halt, and neither acceptance nor bounded refusal rework bypasses other blockers.

   > **Amended 2026-08-24 by #1846:** The outside-intent, user-visible HALT now carries a fourth
   > durable disposition: an operator **refusal**, recorded per criterion (with rationale,
   > operator identity, and time) alongside accepted widenings. A refused criterion still blocks
   > the gate; the subsequent halt names it as refused — rework required — instead of re-offering
   > acceptance. A later acceptance overrides a refusal; a refusal is moot once the audit no
   > longer flags the criterion. See adr-2026-08-24-over-scope-decision-block-and-durable-refusals.
> **Amended 2026-09-07 by #2429:** Explicit refusal revision and NC relationship authority now follow adr-2026-09-07-durable-prd-widening-decision-reconciliation D1-D4/D8. An old cleared acceptance cannot override a newer refusal; an explicit revision names the prior decision. The report-local NC key remains presentation, and valid original decisions are captured before current-report reconciliation. No NC case becomes a BUILD task, and the existing FIXABLE/PLAN_GAP routing and allowances below remain unchanged.
> **Amended 2026-10-03 by #2931:** An operator-*refused* finding, NC or story-criterion, may now become bounded removal/rework through the existing remediation append seam, sharing decision 5's `gates.prd_audit` lap and growth caps. A finding that is not refused still never becomes work. See adr-2026-10-03-over-scope-refusal-routes-to-bounded-build-rework.

> **Amended 2026-10-12 by #2944:** In a stacked feature, the bounded rework a refused finding
> becomes is routed to a host child as residue and charged once through the round receipt
> (`adr-2026-10-12-routed-whole-feature-repair` decisions 3 and 10).


5. **Bounded kickback.** `FIXABLE` findings route to BUILD through the existing remediation append
   seam — the only plan appender — under engine-enforced caps: **one lap per feature**, at most
   **5** added tasks and at most **25% of the authored task count**, whichever is lower; all three
   operator-configurable. Each appended task carries `Criterion:` and its parent task. Exceeding a
   cap, or a second lap, converts to a needs-human HALT listing every finding. The lap rides the
   durable per-gate kickback ledger (`gates.prd_audit`), never the build_review cumulative counter.

   > **Amended 2026-08-31 by #2119:** A `FIXABLE` finding whose remedy is owned by task ids
   > already in the active plan may instead take the non-appending `existing-task` disposition
   > (adr-2026-08-25-as-built-remediable-findings-bounded-build-route decision 9). It routes to
   > BUILD without the append seam, adds no tasks, and is bounded by the gate's lap cap alone;
   > the 5-task and 25% caps continue to govern appending dispositions only.
   > **Amended 2026-09-29 by #2753:** The caps above are enforced where the repair would dispatch
   > BUILD, not where it appends. Admitted `FIXABLE` tasks (and `existing-task` bindings) are
   > appended, committed and re-staged `pending` first, and the lap and growth are charged when
   > BUILD next dispatches. An exhausted allowance halts there, still with the `kickback-cap` class and
   > listing every finding, and leaves BUILD not done so that a consumed `kickback-budget raise`
   > resumes directly into BUILD on the same tasks instead of re-auditing. The one-lap, five-task
   > and 25% bounds are unchanged; only their enforcement point moves. A halt with no appended or
   > bound repair keeps the prior behavior.

> **Amended 2026-10-12 by #2944:** In a stacked feature (the cursor reports durable children),
> FIXABLE work is routed after admission to the child that owns its task. Every host's rem-* blocks
> are allocated and frozen at admission. Each block is appended on its host child at region entry,
> not on the leaf. The lap and the declared growth are charged once, at the first host's BUILD
> dispatch, by the route record's settlement compare-and-swap after the cap check
> (`adr-2026-10-12-routed-whole-feature-repair` decisions 2, 9 and 10). N=1 is unchanged.

> **Amended 2026-10-25 by #2413:** The lap allowance is no longer one lap per feature. It is
> derived from the feature's complexity tier: Small 2, Medium 3, Large 4, with a feature that has
> no recorded tier treated as Medium. `prd_audit.max_remediation_laps` may set a positive integer
> (every tier) or a map of `S`/`M`/`L` to positive integers (unset tiers keep their default). An
> operator `kickback-budget raise` still takes precedence. The 5-task and 25% growth caps, the
> halt class, and the enforcement point are unchanged.

> **Amended 2026-12-12 by #3746:** An opted-in PRD audit may exceed the effective lap cap by one only for a verified repair, because the latest repair closed known defects. Growth and scope limits still apply. See [the shared extension decision](adr-2026-12-12-verified-progress-extension.md).

6. **Growth ledger.** The kickback ledger gains a per-feature `growth` record:
   `{authored, added, byGate, remaining}`; pre-existing `rem-*` tasks found in a plan at first read
   count toward `authored`. Surfaced by `conduct-ts` status output and emitted on the spine.
   (Extending the ledger was chosen over a new spine record because the ledger already owns
   per-feature kickback state and the removal guard reads appended ids from it.)

   > **Amended 2026-08-31 by #2119:** An `existing-task` disposition leaves `added` and
   > `remaining` untouched by design — a plan that did not grow records no growth.
   > **Amended 2026-09-29 by #2753:** The ledger gains an optional, non-lap-counting
   > `pendingRepair` record (receipt id, per-gate lap and growth charges, task ids). It is written
   > in the append's lease and settled atomically at BUILD dispatch, which charges every gate or
   > none. Growth derivation and reconciliation subtract its uncharged task count, so appended but
   > unsettled tasks are never reclassified as `authored`. It survives rebase credit, clears with
   > a genuinely fresh session, and reads as absent with no version bump. A present but malformed
   > `pendingRepair` fails closed (adr-2026-08-31-kickback-ledger-read-fails-closed D1): the
   > `prd_audit` and `architecture_review_as_built` allowances and the growth allowance read as
   > exhausted, and that invalidity is scoped to those gates and the growth record.

> **Amended 2026-10-12 by #2944:** For a stacked feature, the round receipt in the route record is
> the charge authority. The ledger is written after that commit point and reconciled by receipt id.
> `authored` is stored on first record and never re-derived. The pending-task exclusion reads the
> frozen allocation rather than the active plan (`adr-2026-10-12-routed-whole-feature-repair`
> decision 10). N=1 is unchanged.

7. **PLAN_GAP.** Happy-path criterion unmet with no owning task → HALT (class `plan-gap`); negative/
   edge criterion → recorded in the verdict and the shipped record, ships, unless configuration
   requires a halt. Never a kickback; the daemon DECIDE-halt rule is unchanged.

   > **Amended 2026-12-13 by #3326:** Every `PLAN_GAP` criterion finding halts with class
   > `plan-gap` on the audit that reports it, whichever story section the criterion sits under.
   > The negative and edge record-and-ship branch is removed: no `PLAN_GAP` is recorded as a
   > shippable disposition and none ships. `prd_audit.halt_on_any_plan_gap` is retired; a
   > configuration that still sets it loads, the key is ignored, and it is reported as a
   > deprecated key. Still never a kickback, and the daemon DECIDE-halt rule is unchanged.
   > Decision 8 continues to apply to `OVER_SCOPE` dispositions.
8. **Recorded findings** are persisted in the verdict artifact and copied into the shipped record
   in a shape #1810 can consume without re-review. Every halt carries a class and a clearable lever.

   > **Amended 2026-09-30 by #2521:** Decision 8's verdict artifact is engine-owned typed
   > state. Recorded dispositions remain distinct from the original judgment and retain
   > their existing provenance, grade, decision and rationale. The engine projects them into
   > the human report and shipped record through the shared typed reader; report wording,
   > formatting and mtime have no routing, satisfaction, approval or replay authority.
   > Operator decisions stay in their separate durable store and cannot be supplied by
   > the reviewer. Existing PLAN_GAP delivery and OVER_SCOPE decision semantics are unchanged.

## Consequences

### Positive
- One gate answers "built as expected", on every feature; growth is bounded and visible.

### Negative
- Every feature now pays a prd_audit dispatch at SHIP, including S-tier refactors (empty criteria → fast PASS).
- The validation group's single `planRemediation` dispatch now receives graded input; the try-1
  short-circuit classifier must map the new grades.

### Follow-up Actions
- [ ] Remove `skippableForTracks`; extend `GATE_SURFACE.prd_audit`.
- [ ] Grade schema + parser rejection; cap enforcement around `appendRemediationTasks`; growth record.
- [ ] Verdict/shipped-record recorded-findings shape.
