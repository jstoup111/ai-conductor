# Conflict Check: every PLAN_GAP halts, and finish-fence re-opens are capped

**Date:** 2026-12-13
**New stories:** `.docs/stories/finish-phase-validator-re-opens-prd-audit-indefini.md` (Stories 1-2)
**Result:** PASSED after resolution. Three blocking conflicts found; all resolved. Zero remain.

## Scope examined

Stories: all files in `.docs/stories/`, narrowed to the 12 that mention `PLAN_GAP` and the files
that mention the finish or publication fence together with a kickback, count, cap, or bound.
Every matching criterion was read against Stories 1-2 in both directions.

ADRs examined (subject overlaps the new stories):

- `adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback` (decisions 7 and 8)
- `adr-2026-08-16-restore-the-current-head-publication-fence` (D5)
- `adr-2026-07-26-cross-dispatch-kickback-livelock-bound` (D1-D4)
- `adr-2026-07-26-rebase-tail-current-branch-before-publication` (decisions 3-5)

ADRs narrowed out: every other APPROVED ADR in `.docs/decisions/`. None addresses what a
PRD-audit `PLAN_GAP` does or how a finish-fence redirect is bounded. The as-built review's own
`PLAN_GAP` verdict is governed by separate decisions and is outside the track boundary.

## Conflict: A negative or edge PLAN_GAP is recorded and ships

**Stories involved:** Story 1 vs ADR: PRD-audit stories authority and bounded kickback
**Files:** `.docs/stories/finish-phase-validator-re-opens-prd-audit-indefini.md` vs `.docs/decisions/adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback.md`
**Type:** contradiction
**Severity:** blocking
**ADR filename stem:** adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback
**Story ID:** Story 1
**ADR opposing sentence (verbatim):** "negative/ edge criterion → recorded in the verdict and the shipped record, ships, unless configuration requires a halt."
**Story opposing sentence (verbatim):** "Given a complete PRD-audit verdict with a `PLAN_GAP` on a negative-path criterion, when the `prd_audit` step completes, then the feature halts with class `plan-gap` on that first audit, the halt reason names the criterion, and `finish` is not dispatched."

**Description:** Decision 7 ships a negative or edge plan gap; Story 1 halts it. Both cannot hold.

**Root:** requirement. The operator decided on 2026-12-13 that every plan gap halts.

**Resolution Options:**
1. Amend decision 7 with a note: every `PLAN_GAP` halts and the setting is retired.
2. Supersede the ADR with a new one.
3. Keep decision 7 and narrow Story 1 to happy-path criteria.

**Resolution applied:** Option 1. Only decision 7 changes, so an amendment note is enough.
Option 3 is the design the operator rejected.

## Conflict: FR-14 and Story 11 let an edge-case plan gap ship

**Stories involved:** Story 1 vs Story 11 of the build-review re-judging feature, and its FR-14
**Files:** `.docs/stories/finish-phase-validator-re-opens-prd-audit-indefini.md` vs `.docs/stories/build-review-re-judges-what-the-plan-architecture-.md` and `.docs/specs/build-review-re-judges-what-the-plan-architecture-.md`
**Type:** contradiction
**Severity:** blocking

**Description:** FR-14 said a negative-path or edge `PLAN_GAP` "is recorded in the verdict and
the shipped record and the feature may ship, unless operator configuration requires a halt".
Story 11 said such a gap "is noted in the verdict and the shipped record and the feature
continues", and that a stop-on-any setting stops the run. Story 1 halts every plan gap and
retires the setting.

**Resolution applied:** Amended on main's text in this spec. FR-14 carries an amendment note.
Story 11's two happy-path criteria are rewritten in place to state the halt and the retired
setting, with an amendment note; its two negative-path criteria (a happy-path gap stops, an
unresolvable criterion stops) already agree and are unchanged.

## Conflict: The typed-verdict stories preserve record-and-ship

**Stories involved:** Story 1 vs the PRD-audit bounded-inputs stories
**Files:** `.docs/stories/finish-phase-validator-re-opens-prd-audit-indefini.md` vs `.docs/stories/prd-audit-receives-bounded-inputs-and-returns-vali.md`
**Type:** contradiction
**Severity:** blocking

**Description:** Two criteria there said a negative-path `PLAN_GAP` "retains the existing
record-and-ship behavior unless configured to halt" and that an unresolved classification or a
halt-all configuration "cannot silently take the record-and-ship branch". There is no longer a
record-and-ship branch for a `PLAN_GAP`.

**Resolution applied:** Both criteria rewritten in place to state that every `PLAN_GAP` halts
as a plan gap, each marked with its amendment. The neighbouring criteria about recorded
dispositions being distinguishable, and about a recordable widening not overriding other
blockers, still hold for `OVER_SCOPE` and are unchanged.

## No conflict

- `admitted-whole-feature-fixes-in-a-stacked-feature-.md` requires a happy-path `PLAN_GAP` to
  halt as decision 7 requires. Story 1 keeps that.
- `stale-manual-test-discovered-at-finish-is-unroutab.md` requires one `kickback` from `finish`
  to the earliest non-green validator, green siblings left complete, and a `needs-human` halt
  "naming the gate and the lap count" at the existing cap. Story 2 keeps the redirect and the
  earliest-member rule and makes the cap real; it adds the truthful count.
- `finish-fence-rejects-a-fresh-pass-for-a-gate-the-l.md` and
  `over-scope-accept-stranded-rebase-fence-re-halts-b.md` govern the rebase-preservation blocker
  inside the fence, which neither new story changes.
- `as-built-review-receives-bounded-inputs-and-return.md` and Story 13 of the build-review
  re-judging feature let an as-built `PLAN_GAP` with a delivered outcome ship. That is the
  as-built review's verdict, not a PRD-audit criterion grade, and is outside this spec.

## In-flight specs amending the same ADR

- jstoup111/ai-conductor#3746 (spec PR #3775, open) adds a note to the bounded-kickback decision.
- jstoup111/ai-conductor#2204 (spec in progress) adds notes to the grades and scope-as-intent
  decisions.

Neither touches decision 7. This spec is declared blocked by both; when they merge, main is
merged into this branch and every note is kept. The #2429 worktree still on disk belongs to a
closed issue whose spec merged in September and is not an in-flight amendment.
