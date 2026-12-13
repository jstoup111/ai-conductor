# Conflict Check: a recorded PLAN_GAP satisfies prd_audit, and finish-fence re-opens are capped

**Date:** 2026-12-13
**New stories:** `.docs/stories/finish-phase-validator-re-opens-prd-audit-indefini.md` (Stories 1-2)
**Result:** PASSED. No conflicts found.

## Scope examined

Stories: all files in `.docs/stories/`, narrowed to the 12 that mention `PLAN_GAP` and the files
that mention the finish or publication fence together with a kickback, count, cap, or bound.
Every matching criterion was read against Stories 1-2 in both directions.

ADRs examined (subject overlaps the new stories):

- `adr-2026-08-22-prd-audit-stories-authority-and-bounded-kickback` (decisions 7 and 8)
- `adr-2026-08-16-restore-the-current-head-publication-fence` (D5)
- `adr-2026-07-26-cross-dispatch-kickback-livelock-bound` (D1-D4)
- `adr-2026-07-26-rebase-tail-current-branch-before-publication` (decisions 3-5)

ADRs narrowed out: every other APPROVED ADR in `.docs/decisions/`. None addresses how a recorded
`PLAN_GAP` is scored or how a finish-fence redirect is bounded.

## Findings

No contradiction, overlap, or degrading interaction.

- `build-review-re-judges-what-the-plan-architecture-.md` says a negative-path `PLAN_GAP` "is
  noted in the verdict and the shipped record and the feature continues", that a stop-on-any
  setting stops the run, and that an unclassifiable criterion is treated as happy-path. Story 1
  keeps all three and makes "the feature continues" true at the finish fence.
- `prd-audit-receives-bounded-inputs-and-returns-vali.md` says a negative-path `PLAN_GAP`
  "retains the existing record-and-ship behavior unless configured to halt", that it "cannot
  silently take the record-and-ship branch" when unresolved or configured to halt, and that the
  pre-finish fence and shipment "consume the same validated evidence". Story 1 settles a
  `PLAN_GAP` only from the engine's `record` disposition in that same typed verdict, and its
  negative paths keep the halt cases.
- `admitted-whole-feature-fixes-in-a-stacked-feature-.md` requires a happy-path `PLAN_GAP` to
  halt as decision 7 requires. Story 1's first negative path states the same.
- `stale-manual-test-discovered-at-finish-is-unroutab.md` requires one `kickback` from `finish`
  to the earliest non-green validator, green siblings left complete, and a `needs-human` halt
  "naming the gate and the lap count" at the existing cap. Story 2 keeps the redirect and the
  earliest-member rule and makes the cap real; it adds the truthful count.
- `finish-fence-rejects-a-fresh-pass-for-a-gate-the-l.md` and
  `over-scope-accept-stranded-rebase-fence-re-halts-b.md` govern the rebase-preservation blocker
  inside the fence, which neither new story changes.

## ADR alignment

Stories 1-2 apply the four ADRs above and amend none. Decision 7 of the PRD-audit ADR is the
policy Story 1 makes the gate honour; D5 of the publication-fence ADR and D1-D4 of the
kickback-bound ADR are what Story 2 implements.
