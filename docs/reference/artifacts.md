---
title: Artifacts and state files
parent: Reference
nav_order: 1
---

# Artifacts and state files

Every file the harness writes, file by file: what creates it, what reads it, whether it is committed,
and what breaks if it disappears. For operators diagnosing a stuck feature and for contributors adding a
step or gate. The reasoning behind the design is in [evidence model](../explanation/evidence-model.md).

## The four trees

| Tree | Contents | Committed | Scope |
| --- | --- | --- | --- |
| `.docs/` | artifacts — the durable spec record | yes | repo |
| `.pipeline/` | state — one run's working evidence | no (`.gitignore`) | one worktree |
| `.daemon/` | daemon-scoped state | no (`.gitignore`) | the main checkout |
| `.worktrees/` | build and spec worktrees | no (`.gitignore`) | repo |

`.memory/` and `.memory*.bak/` are also gitignored siblings. The `.pipeline/`, `.daemon/`, and
`.worktrees/` patterns are unanchored, so they match nested copies such as `src/conductor/.pipeline/`.

`.worktrees/` is the only worktree creation target. `.claude/worktrees/` is a legacy convention the
engine reads (resume probe) and excludes (self-host fingerprint) but never writes.

> **Known limitation.** Removing a worktree directory destroys its `.pipeline/`, including
> `task-status.json` and the `task-evidence.json` sidecar. The branch survives, so already-committed work
> is safe. Reconstructible run state — `task-status.json`, the session hooks, the git hooks — is rebuilt
> mechanically at the next build entry, and completions proven by `Task:` trailers are restored with it
> (see [Reconstruction](#reconstruction-what-self-heals-and-what-must-not)). Everything else, including
> `conduct-state.json` and every gate verdict, is genuinely gone. Park the feature before touching its
> git state, and recover the rest rather than letting the build redo finished tasks — see
> [worktree and evidence recovery](../runbooks/worktree-and-evidence-recovery.md). Tracked in
> [#497](https://github.com/jstoup111/ai-conductor/issues/497).

## `.docs/` — committed artifacts

Twenty-two entries. Alphabetized; the four with no code reference are marked.

| Entry | Naming | Written by | Read by / gate role |
| --- | --- | --- | --- |
| `<slug>/manifest.json` | one folder per feature slug | `compose land`, its only writer | feature-scoped artifact readers in the daemon, conduct, and SHIP — see [feature manifest](#feature-manifest) |
| `applicability/` | `<slug>.md`, with an [undated-stem fallback](#the-undated-stem-fallback) | DECIDE author (`explore` for an operator-confirmed technical maintenance change, declaring only `acceptance_specs`), only when [`feature_applicability`](configuration.md#feature_applicability) is enabled | `land-spec` validates its `Inapplicable: <step> — <reason>` lines; daemon discovery reads the base-branch copy and seeds the feature's declarations — see [per-feature applicability](steps.md#per-feature-applicability) |
| `architecture/` | `YYYY-MM-DD-<topic>.md`, plus fixed `system-context.md`, `containers.md`, `components.md`, `erd.md`, and a `sequences/` subdir | `architecture-diagram`, `architecture-review`, `bootstrap` | `architecture_diagram` completion glob; mermaid render check at land; non-Small artifacts require at least one fenced Mermaid block; protected-artifact seal |
| `audit/` | free-form | manual | **no code reference** |
| `audits/` | free-form JSON | a one-off backfill | `shipment-audit.ts` — one hardcoded path, nothing else |
| `coherence/` | `<plan-stem>.md` | `coherence-check` skill (M and L tiers only) | `coherence_check` completion glob; the land-time coherence validator |
| `coherence-waivers/` | `<plan-stem>.md` | operator, hand-authored | the land-time coherence waiver check; `prd_audit`'s [waived-requirement projection](../explanation/gates.md#waived-prd-requirements). The directory appears when the first waiver is committed — see below |
| `composer-runs/` | `<slug>.json` | `compose checkpoint`, the launcher's draft save, and resume take-over | `compose resume` reads it to find the first unaccepted step; `compose land` refuses unaccepted drafts or steps needing reconfirmation with gate `unaccepted-draft`, then removes the record so it never reaches the base branch. The draft PR's run block only displays it — see [save, switch, hand off, or resume a run](../guides/engineer-loop.md#save-switch-hand-off-or-resume-a-run) |
| `complexity/` | `<slug>.md`, with an [undated-stem fallback](#the-undated-stem-fallback) | `complexity` step, composer loop | `parseComplexityTier` reads a `Tier: <S\|M\|L>` line; an optional `Stacked-Delivery: approved` line records operator sign-off for [stacked delivery](configuration.md#stacked_prs). Missing tier ⇒ the daemon defaults to `M`; other paths differ — see [where the tier comes from](steps.md#where-the-tier-comes-from). The land gate enforces tier agreement |
| `conflicts/` | `YYYY-MM-DD-<slug>.md` | `conflict-check` skill | `conflict_check` completion glob |
| `decisions/` | New ADRs: `adr-YYYY-MM-DD-lowercase-hyphenated-slug.md` with a real calendar date. Existing legacy `adr-<topic>.md` and `NNN-<topic>.md` files remain valid; also `architecture-review-*.md`, `technical-assessment-*.md` | `architecture-review`, `assess`, `bootstrap`, `prd`, `simplify`, `debugging`, `finish` | `architecture_review` and `assess` completion globs; the land gate requires every newly added ADR to use the canonical date-prefixed name, while legacy ADRs already on the default branch are exempt. The land gate and daemon discovery both scan every `adr-*.md` and reject one whose first declared status is not `APPROVED` or `SUPERSEDED` |
| `halted/` | `<slug>.md` | the halt-marker writer | An operator-readable halt record on the feature branch. It records status, slug, halt class, halting step, phase, branch, HEAD SHA, UTC halt time, the full HALT body, and whether the record may be ahead of the remote. It is written and committed for an operator-actionable (`needs-human`, `plan-gap`, or `protected-artifact`) halt off the default branch, then pushed best-effort with `--force-with-lease`; `mechanical` halts produce no record. A feature with durable stacked child state does not commit this file; its record lives at the local ref `refs/conductor/<slug>/halt-record` (see [worktree and branch names](#worktree-and-branch-names)). Clearing the halt changes the record's status to resolved while retaining its original details. |
| `intake/` | `<plan-stem>.md` | `intake` skill | `parseIntakeSourceRef` reads `Source-Ref: owner/repo#N`; `Owner: <id>` drives the daemon owner gate |
| `manual-test-results.md` | loose file | legacy | **no code reference** — superseded by `.pipeline/manual-test-results.md` |
| `observation/` | free-form | manual | **no code reference** |
| `phase7-daemon-validation.md` | loose file | manual | **no code reference** |
| `plan-review/` | `<plan-stem>.md` | the engine, from the `plan-review` reviewer's structured result (M and L tiers only); `compose plan-review --accept`/`--acknowledge` add operator dispositions | `plan_review` completion predicate; the land-time `plan-review` gate. The file carries an `Integrity: sha256:…` line over a JSON block holding the round, authoring host, reviewer provider, `independence`, findings, dispositions, and a reviewed digest of the plan tasks, stories, in-scope ADR decisions, and coherence artifact. Land rejects a missing, unparseable, integrity-mismatched, or stale review, and any `blocking` finding without an `accepted` disposition. Land verifies the record in the authoring worktree and never commits it; a merged spec carries no plan-review record |
| `plans/` | `YYYY-MM-DD-<slug>.md` — the stem is the canonical feature key | `plan` skill; the composer loop writes `.docs/plans/<slug>.md` at land | `plan` completion glob; land requires every parsed task to have a `Done when:` block with 2–5 nonblank list checks and refuses 30 or more tasks without exactly one non-empty `**Scope-exception:**` declaration; seeds `.pipeline/task-status.json`; the build predicate parses `### Task <id>` headings; protected-artifact seal |
| `release-waivers/` | `<plan-stem>.md` | operator, hand-authored in the same diff | the self-host release gate. Also the only `.docs` prefix always writable during BUILD |
| `shipped/` | `<plan-stem>.md` | `ai-conductor shipped-record` | daemon backlog dedup; the only input to `ai-conductor kpi` |
| `specs/` | `YYYY-MM-DD-<slug>.md` | `prd` skill (product track only) | `prd` completion glob; protected-artifact seal |
| `stories/` | `YYYY-MM-DD-<slug>.md`, plus `epics/` and `features/<name>/` subdirs | `stories` skill | `stories` completion glob; plan-coverage check; coherence rows; protected-artifact seal |
| `track/` | `<slug>.md`, with an [undated-stem fallback](#the-undated-stem-fallback) | `explore` skill | `parseTrack` reads a `Track: product\|technical` line. Missing ⇒ defaults to `product`. Decides whether `prd` runs; `prd_audit` runs on both tracks. The file also carries a `Scope boundary:` line recording the operator-confirmed fix breadth, and, for an operator-confirmed maintenance change, a `Change class: refactor\|deletion\|dependency upgrade` line that `plan` uses to route maintenance tasks; `plan` and `stories` read them as binding free-form text — no code parses them |

Every entry above is committed.

Abandoned work leaves no repository artifact; its record is a closed issue — see [abandoning a spec](../runbooks/abandoning-a-spec.md).

`.docs/coherence-waivers/` is the one entry you may not find on disk. Git does not track empty
directories, so the directory appears the first time a waiver is committed — nothing pre-creates it, and
its absence is not a defect. The mechanism behind it is live: the land-time coherence gate calls
`evaluateCoherenceWaiver` (`src/conductor/src/engine/engineer/coherence-waiver.ts`, invoked from
`coherence-validator.ts`) on every run that reports gaps, and blocks unless a fresh, well-formed waiver
covers every gap id. Write the first one as a plain file at `.docs/coherence-waivers/<plan-stem>.md`.

### Feature manifest

`compose land` writes `.docs/<slug>/manifest.json` on every land and commits it with the spec. It
rebuilds the file from the current change set; a prior manifest is never an input, so a stale,
malformed, or mismatched one is overwritten and a deleted artifact drops out. Schema:
`src/conductor/src/engine/feature-manifest.ts`.

```json
{
  "schemaVersion": 1,
  "slug": "2026-10-01-alpha",
  "artifacts": [
    { "kind": "plan", "path": ".docs/plans/2026-10-01-alpha.md" }
  ]
}
```

| Field | Constraint |
| --- | --- |
| `schemaVersion` | `1`; any other value is malformed |
| `slug` | equals the `<slug>` folder name |
| `artifacts[].kind` | `plan`, `stories`, `prd`, `track`, `complexity`, `conflicts`, `coherence`, `coherence-waiver`, `architecture`, `intake`, `applicability`, or `decision` |
| `artifacts[].path` | a `.docs/` path inside that kind's directory |

Exactly one `plan` entry is required. Unknown top-level or entry fields are malformed. Entries are sorted by kind, then path. `plan-review/`,
`shipped/`, `halted/`, and `release-waivers/` files are never registered; ADRs are registered only when
changed by this land and still present.

Readers resolve a feature-scoped artifact manifest-first. When the manifest exists, its entries for that
kind are authoritative, and a listed path absent from the tree is reported missing. Without a manifest,
the reader uses its legacy stem lookup. A malformed manifest fails closed instead of falling back; daemon
discovery reports it as the `malformed-manifest`
[blocked merged spec](../runbooks/stalled-or-stuck-feature.md#blocked-merged-spec). Daemon discovery
also treats every committed manifest as a backlog candidate, alongside `.docs/plans/`.

The manifest is outside `DOCS_RETENTION_POLICY`; `docs-prune` never deletes it.

### Naming

Artifacts are keyed by the **plan stem**: the plan file's basename with only a trailing `.md` stripped.
Interior dots survive, so `.docs/plans/phase-9.3b-intake.md` has the stem `phase-9.3b-intake`. That stem
is the shared key across the daemon backlog, the interactive conduct path, and the land gate — and the
filename of the matching `complexity/`, `track/`, `intake/`, `coherence/`, and `shipped/` entries.

#### The undated-stem fallback

Exactly two entries get a relaxed second lookup, and only in the daemon's backlog discovery:
`complexity/` and `track/`. When `<stem>.md` is absent and the stem carries a leading `YYYY-MM-DD-`
date, the daemon retries under the date-stripped stem — but only when exactly one plan maps to that
undated base. Two plans sharing one undated base refuse the fallback rather than guess between features.

The exact stem always wins. A marker that resolves to nothing after both attempts logs the paths it
tried to `daemon.log`, once per slug, before the daemon applies its default — so the miss is visible in
the log rather than hours later as gate behavior. The relaxed stem is a lookup key only; it never keys
state, and no other artifact gets it.

### Retention

`DOCS_RETENTION_POLICY` (`src/conductor/src/engine/docs-retention.ts`) is the single definition of
which per-feature entries [`ai-conductor docs-prune`](cli.md#ai-conductor-docs-prune) may delete once a
feature has a committed `shipped/` record.

| Class | Entries |
| --- | --- |
| Prunable | `plans/`, `conflicts/`, `coherence/`, `coherence-waivers/`, `track/`, `complexity/`, `halted/`, `plan-review/`, `applicability/`, `retros/` |
| Kept | `stories/`, `specs/`, `decisions/`, `architecture/`, `shipped/`, `intake/`, `release-waivers/` |
| Never touched (repository-wide) | `audit/`, `audits/`, `baselines/`, `observation/`, top-level `.docs/*.md` |

A file matches a stem by exact plan-stem identity. Every prunable entry except `plans/` also matches the
date-stripped stem (so `2026-10-01-alpha` claims `conflicts/alpha.md` and
`retros/2026-10-02-alpha.md`), unless more than one plan shares that undated base. `alpha` never claims
`alpha-two` files.

### Waiver grammar

Both waiver kinds share one two-line idiom:

```markdown
Waives: <comma-separated names>

Rationale: <non-empty prose>
```

A release waiver's names must be drawn from exactly four canonical breaking surfaces: `bin/conduct CLI`,
`skill symlink targets`, `hook wiring`, `settings.json schema`. A coherence waiver's names must be gap
ids the validator reported for *this* change set. Both are fail-closed on freshness: the waiver must
appear as an added or modified file in the `base...HEAD` diff, so a waiver merged by a prior feature can
never satisfy a later one. See [releases](../contributing/releases.md) and
[gates](../explanation/gates.md).

### Coherence mapping shape

An M/L plan whose current change set contains citable decisions in non-deleted land-accepted ADRs
(`APPROVED` or `SUPERSEDED`) carries this table:

```markdown
## Architecture Obligation Coverage

| Decision | Disposition | Task(s) | Evidence |
| --- | --- | --- | --- |
| adr-<stem>#D<n> | task | task-<id>[, ...] | <exact Done-when fragment> |
| adr-<stem>#D<n> | existing | none | <specific existing implementation evidence> |
| adr-<stem>#D<n> | no-change | none | <why no implementation change is required> |
```

The land gate derives the required decision ids from the ADRs rather than trusting the table. `task` rows
must cite real plan tasks and quote an exact substring of one cited task's `Done when:` block after
whitespace normalization. `existing` and `no-change` rows cite no tasks and require non-empty evidence.
Bookkeeping validation is mechanical; `coherence-check` judges whether the evidence semantically satisfies
the decision.

A coherence artifact may contain one mapping table or several. Ordinary trailing Markdown tables and
commentary are ignored. A later table is mapping content only when its first data row begins with a
recognized mapping row class. If a recognized mapping row is stranded in an ignored prose-first table,
the artifact is refused and the parser reports that row.

The five legacy row classes — `outcome`, `fr`, `story`, `task`, and `adr` — use five cells:

```markdown
| Row class | Cited id(s) | Counterpart id(s) | Verdict | Notes |
```

An `outcome` row's quote cell must be the staged intake bullet itself — the sanitized projection in
`.pipeline/intake-outcomes.md` — and the land gate compares the two. Only presentation is normalized
(a leading list marker, surrounding quotation marks, collapsed whitespace); any other difference is
reported as an uncovered outcome naming the quote as the problem, so raw tracker text cannot reach
the committed artifact through this cell.

The `criterion` row class uses six required cells because its subject is the exact criterion text and its
coverage claim needs grounded task evidence plus a locality decision. A seventh, optional `Correction`
cell is permitted only on a `fail` row:

```markdown
| Row class | Criterion | Cited task id(s) | Verdict | Quote | Disposition | Correction |
| criterion | <exact extracted criterion> | task-<id>[, ...] | fail | <verbatim Done when span> | diff-local | plan |
```

Criterion text must match one extracted happy- or negative-path story criterion exactly. The verdict is
one of `covered`, `gap`, or `fail`; the disposition is `diff-local` or `outside-diff`. A correction is
either `plan` or `architecture:adr-<stem>#D<n>`; the latter must name a decision enumerated from a
non-deleted ADR in the current change set. Unknown values, missing required cells, a correction on a
non-`fail` row, an empty criterion, and an empty cited-task list make the row unparseable. The quote may
span lines because comparison normalizes whitespace, but it must otherwise be an exact substring of at
least one cited task's `Done when:` block. A corrected `fail` row reports a waivable
`criterion:cannot-deliver-plan:<n>` or `criterion:cannot-deliver-architecture:<n>` gap; an unresolved
architecture decision additionally reports `criterion:correction-unknown-decision:<n>`. The land gate
requires a one-to-one criterion set and accepts only `covered` plus `diff-local` without a waiver.
Already-landed coherence artifacts with no criterion rows remain valid for daemon discovery and BUILD.

### Write guards

Two independent mechanisms protect `.docs/` during a run.

**Phase write-guard.** While a BUILD or SHIP step is dispatched, the engine stamps
`.pipeline/phase-active` with `allow: <prefix>` lines and `docs-guard.sh` default-denies every other
`.docs/` write. The allowlist is `.docs/release-waivers/` always, plus `.docs/plans/` during the
`remediate` step.

`remediate` holds the plan-write permission because it is the step that reasons about a blocking
gate's dispositions. `build` deliberately does not: a build agent rewriting its own plan to match
what it implemented is the scope violation `build_review` exists to catch, and the repair routes to
the `plan` step, which an autonomous run may not enter.

When the engine appends remediation tasks to the plan after a `remediate` round, it commits that
amendment itself (`chore(plan): record appended remediation tasks`) — the appended heading is engine
bookkeeping, not builder work, and leaving it uncommitted would fail the build step's clean-tree
completion check. Each appended task includes one valid `Done when:` block with two to three
single-line, nonblank checks: the cited criterion, governing clause, rationale, or title as
available, plus a check to re-run the gate. A criterion-bound `prd_audit` remediation task tags its
first check `[test]`. The engine also records every appended task id in
`.pipeline/engine-state.json` (`appendedRemediationTaskIds`), and the build completion predicate
refuses completion while any recorded id's `### Task <id>` heading is missing from the plan:
deleting a remediation task never completes it. The guard disarms only when the engine-state file is
absent (e.g. a recreated worktree), never on a plan edit.

The seal-rotation evaluator honors the same record: an authored plan whose divergence from either the
base tip or the fingerprint-verified content at the seal baseline is exactly an append of the recorded
`### Task rem-*` blocks (anchor content a byte prefix of head, every suffix heading a recorded task
id) is treated as the engine's own amendment and rotates without an operator reseal — the
`protected_artifact_rebaseline` event reports it under `includedEngineAppendedPaths`. The sealed
baseline is an anchor only when its bytes reproduce the recorded fingerprint. Any other authored
divergence (unrecorded ids, extra headings, prose before the first recorded heading, or a non-append
edit) still refuses. A recorded remediation heading that cannot be vouched by either anchor reports
`engine-append-unvouched`; other committed feature-authored divergence reports
`feature-authored:head-differs-from-base` and requires `ai-conductor reseal`.

**Protected-artifact seal.** `.pipeline/protected-artifact-seal.json` fingerprints every file under
`.docs/architecture`, `.docs/decisions`, `.docs/plans`, `.docs/specs`, and `.docs/stories` against a
baseline commit:

```ts
interface ProtectedArtifactSeal {
  version: 2;
  baselineCommit: string;
  protectedArtifacts: { path: string; fingerprint: string }[];
  rebaselines: {
    fromCommit: string;
    toCommit: string;
    trigger: string;
    paths: string[];
    deletedBy?: Record<string, string>; // inherited-base-deletion entries only
  }[];
}
```

The seal is written at first BUILD entry. BUILD and SHIP agents cannot replace its baseline, but the
engine rebaselines it after a proven history rewrite. A clean engine rebase rotates it after
post-rebase evidence translation. Verification also rotates a seal stranded by an earlier rebase
when its baseline is no longer an ancestor of `HEAD`. Both paths require every changed workspace
artifact to equal the blob at `HEAD`. A `HEAD` blob that still differs from the base-branch tip only
blocks rotation when this feature authored that divergence; a path git-provably not touched by this
feature since the merge-base is excluded from the rotation instead (`excludedBaseAheadPaths`), and
rotation proceeds for the rest. An indeterminate authorship probe still fails closed and refuses
rotation. The engine records each rotation in `rebaselines` and logs the trigger, old and new
commits, and paths.

An accepted-artifact correction belongs to DECIDE, before that first BUILD entry. An accepted DECIDE
artifact absent from the base branch — including one this spec branch already committed — is a draft:
DECIDE revises it in place, removes the superseded text, and adds no amendment note or revision log.
For every protected artifact already on the base branch except stories, DECIDE writes the additive
note beside the original assertion:

```markdown
> **Amended YYYY-MM-DD by #NNN:** <what the assertion now says, and why>
```

The original assertion remains present, and no separate amendment artifact is created. Story artifacts
under `.docs/stories/` are the exception: DECIDE replaces the superseded assertion in place and leaves
no amendment record — git history and the spec PR carry the correction's provenance. Either way, this
places the correction in the initial seal baseline. The land gate refuses a draft `.md` artifact
containing a dated `**Amended YYYY-MM-DD` line (`draft-amendment-note`); fold the correction into the
current text, then land again. `ai-conductor plan-protected-targets <plan-path>`
prevents a plan from assigning the same mutation to BUILD, and the land gate independently refuses a
violating plan.

An operator-approved plan or architecture amendment committed after first BUILD leaves this
baseline stale by design. Review the amendment, then reseal the reviewed paths with
[`ai-conductor reseal`](cli.md#ai-conductor-reseal) before the feature is re-queued — it runs only from an
interactive operator terminal, refuses the whole reseal if any unlisted protected path has also
drifted, and records the old and new fingerprints, trigger, and rationale in both the seal's
`rebaselines` entry and the audit trail. Once a stacked feature has child state, a plan reseal that
changes its `## Slices` positions is refused with the recorded and proposed positions; task
membership may change within the recorded positions. Editing the JSON directly is never a valid reseal.

Verification also tolerates these cases without halting:

- **Own-feature amendment** — a changed artifact whose filename stem names the current feature
  (a date prefix on either side is ignored). The engine logs a warning naming each amended path;
  the mutation is not blocked, but `prd_audit`'s scope-as-intent judgement grades it `OVER_SCOPE`
  unless the change stays within the PRD's or stories' stated intent.
- **Base-branch inheritance** — a changed or newly appeared artifact whose current workspace content
  is byte-identical to that path as committed at the base branch tip (`origin/<base>`, falling back
  to the local `<base>`). This is the content the feature's own rebase brought in, and the base
  branch already vouches for it.
- **Branch-untouched inheritance** — the artifact no longer matches the base-branch tip (the base has
  moved again since this feature's last rebase), but this feature never changed the path relative to
  the base (`git diff <base>...HEAD -- <path>` is empty) and the workspace copy still exactly equals
  `HEAD`'s blob. The feature is simply behind an older revision it already carried forward untouched;
  this is neither a local amendment nor an uncommitted edit, so it is tolerated the same as base-branch
  inheritance.
- **Base-inherited deletion** — a sealed artifact is missing because the base branch deleted it and
  this feature never touched the path since the merge-base. Verification resolves the deleting base
  commit (`git log -1 --diff-filter=D <base> -- <path>`) and prunes the path from the seal. It appends
  an `inherited-base-deletion` entry whose `fromCommit` and `toCommit` both equal the current baseline
  and whose `deletedBy` maps each pruned path to its deleting commit. The prune is written only when
  the whole verdict passes; any refusal leaves the seal byte-identical. The
  `protected_artifact_rebaseline` event carries the same `deletedBy` map, and the daemon log reports
  it as `pruned base-deleted paths: <path>@<12-char sha>`. If no deleting commit is
  found, verification refuses with `Protected artifact provenance undeterminable: <path>` and
  `Deleting base commit not found.`

Everything else still halts BUILD/SHIP before dispatch: content that neither the base branch nor a
fingerprint-verified sealed baseline vouches for, any addition neither contains, and any deletion
either still retains.
Tolerance requires the base branch name to be resolvable. When the seal baseline commit is no longer
readable, verification omits the sealed-baseline anchor and decides from the base-tip proof alone; it
does not fail merely because that older object is gone. An unavailable base ref, missing merge base,
or failed inheritance probe still leaves the seal fully protected and reports `Protected artifact
provenance undeterminable: <path>` with the specific cause (`Missing base ref`, `No merge-base exists
between HEAD and <base>`, or `Inheritance probe failed: git diff`) and the recovery step (supply the
base ref, or rebase onto the base branch to establish shared history). A genuine violation instead
reports either `Uncommitted protected artifact changed: <path>` (the workspace differs from `HEAD`;
restore from `HEAD`) or `Protected artifact changed: <path>` with a `Feature-authored committed
change` cause (revert to the committed DECIDE content and route any actual amendment to DECIDE). A
deletion this feature committed, or left uncommitted in the workspace, reports `Protected artifact
deleted: <path>`. Every path-bearing refusal ends with exactly one attribution line:
`Attribution: feature-authored (committed on this branch since merge-base <sha>)`,
`Attribution: uncommitted workspace change`, `Attribution: base-inherited`, or
`Attribution: provenance undeterminable`. Do not delete or hand-edit the seal to recover from a halt; follow the
[stalled-feature runbook](../runbooks/stalled-or-stuck-feature.md).

A seal rejection raised before a re-kick rebase is reported as `protected-artifact seal error`.
Because git has not started a rebase, its recovery procedure is review plus audited resealing—not
conflict resolution or `git rebase --continue`.

## Step to artifact map

`STEP_ARTIFACT_CONTRACTS` (`src/conductor/src/engine/artifacts.ts`) is the hand-authored source of
truth for which step produces which file, and the lifecycle scope each pattern belongs to.
`STEP_ARTIFACT_GLOBS` is a mechanically-derived compatibility projection — pattern strings only, no
scope — kept for callers that still need a plain glob list. Source-ordered; all 26 step names appear.

Every pattern declares one lifecycle scope:

- **`feature`** — the output belongs to the active plan/feature and must be associated with it before
  it counts. Scope is per-pattern, not per-step, so a step can pair a feature-primary report with a
  broader supplemental pattern (e.g. `architecture_review`'s ADR glob) without the second pattern
  being mislabeled feature-scoped.
- **`repository`** — the declared corpus intentionally applies to the whole checkout; no feature
  filtering is applied.
- **`run`** — stable worktree-local `.pipeline` evidence, where the step's existing freshness or
  custom predicate remains the sole authority.

| Step | Glob(s) | Scope |
| --- | --- | --- |
| `bootstrap` | *(none)* | — |
| `memory` | *(none)* | — |
| `assess` | `.docs/decisions/technical-assessment-*.md` | repository |
| `explore` | *(none — advisory and ephemeral)* | — |
| `prd` | `.docs/specs/*.md` | feature |
| `complexity` | *(none)* | — |
| `stories` | `.docs/stories/**/*.md` | feature |
| `conflict_check` | `.docs/conflicts/*.md` | feature |
| `plan` | `.docs/plans/*.md` | feature |
| `coherence_check` | `.docs/coherence/*.md` | feature |
| `plan_review` | `.docs/plan-review/*.md` | feature |
| `architecture_diagram` | `.docs/architecture/*.md` | repository |
| `architecture_review` | `.docs/decisions/architecture-review-*.md` (feature), `.docs/decisions/adr-*.md` (repository) | mixed |
| `worktree` | *(none)* | — |
| `acceptance_specs` | 15 stack-convention test globs — `spec/acceptance/**/*`, `spec/requests/**/*`, `spec/system/**/*`, `test/acceptance/**/*`, `test/**/*`, `tests/**/*`, `__tests__/**/*`, and `*.{test,spec}.{js,ts,jsx,tsx}` — plus any `acceptance_spec_globs` the project declares | repository |
| `build` | `.pipeline/task-status.json` | run |
| `build_review` | `.pipeline/build-review.json` | run |
| `test_suite` | `.pipeline/test-suite-evidence.json` | run |
| `manual_test` | `.pipeline/manual-test-results.md` | run |
| `prd_audit` | `.pipeline/prd-audit.json` | run |
| `architecture_review_as_built` | `.pipeline/architecture-review-as-built.md` | run |
| `rebase` | *(none — verdict computed from git state)* | — |
| `finish` | *(none)* | — |
| `remediate` | *(none — the engine persists and reads `.pipeline/remediation-plan.json` directly)* | — |
| `attribution_verify` | *(none — computed, not a file)* | — |

Totals: 8 steps write into `.docs/`, 7 write into `.pipeline/`, `acceptance_specs` matches project test
sources, and 10 produce no file artifact at all.

### Feature-scoped resolution

`resolveArtifactFiles(dir, step, context)` is what generic completion (`checkStepCompletion`), the
interactive artifact-review prompt, and dashboard status (`getArtifactStatus`, in both the terminal
and create renderers) actually call — never `findArtifactFiles` directly. For each `feature`-scoped
pattern it matches the raw glob, then narrows to the current feature by, in order: files in the
worktree's changed/untracked set, files whose name matches the active plan/feature identity under the
pattern's declared identity strategy (exact plan stem, or a normalized stem with date-prefix and
step-name-prefix stripping), and — only when exactly one candidate remains after those checks fail to
narrow it — a legacy singleton fallback. Several remaining candidates that cannot be associated with
the current feature resolve to an **ambiguous** diagnostic (`done: false` with a reason naming the
candidate count), never an alphabetical, newest-mtime, or first-match guess. `repository`- and
`run`-scoped patterns are returned as-is, with `run` patterns still gated by their own custom
completion predicate.

`findArtifactFiles` remains the low-level, policy-free pattern expander — the raw repository-wide
corpus for callers that explicitly want it, and the primitive `resolveArtifactFiles` builds on
internally. See `adr-2026-07-28-feature-aware-artifact-resolution` for the full design rationale.

The SHIP-tail verdict artifacts (`manual_test`, `prd_audit`, `architecture_review_as_built`,
`build_review`, `test_suite`) live in gitignored `.pipeline/` deliberately. They are
regenerated every run; committing them caused date-stamp sprawl, rebase and merge conflicts, and
dirty-tree HALTs at the finish-time rebase.

For step order, phase, tier-skip, and enforcement, see [steps](steps.md).

## `.pipeline/` — run state

One `.pipeline/` per worktree, at the worktree root. Gitignored wholesale, so nothing here survives a
worktree removal.

### Core state

| File | Shape | Writer | Lifecycle | If lost |
| --- | --- | --- | --- | --- |
| `conduct-state.json` | Backward-compatible `ConductState` formatted as 2-space JSON with a trailing newline; it includes per-step status plus `feature_desc`, `complexity_tier`, `track`, `bootstrap_mode`, `run_started_at`, `session_started_at`, `last_step`, `step_reasons` (why a step was fast-forwarded or skipped, keyed by step), `pr_url`, `rebase_base_sha`, `worktree_dir`, `worktree_branch`, `feature_status`, and `artifact_approvals`. | `filesystem-conduct-state-store.ts` | Created on the first state mutation. Mutations and invariant batches run under a worktree-local lease and persist by atomic replacement; ordinary mutations preserve unowned and omitted fields. Full replacement is reserved for reset/start-over. Missing ⇒ `{}`; **empty or invalid ⇒ hard `corrupted` error**. A legacy `brainstorm` status is migrated forward onto `explore` + `prd` on every load | The feature restarts from step zero and every gate re-runs. `pr_url`, `worktree_branch`, and `session_started_at` are gone, so SHIP-tail freshness gates (which compare artifact mtimes to `session_started_at`) fail open |
| `task-evidence.json` | `{ evidenceStamps: Record<string, EvidenceStamp>, noEvidenceAttempts, noEvidenceReasons?, migrationGrandfather, lastResolvedCount? }`; each stamp is `{ sha, form, citedShas?, verdictAnchor?, testEvidence? }` with `form` ∈ `commit`, `trailer`, `evidence:satisfied-by`, `semantic-verified` | `task-evidence.ts` | Read-modify-write per gate evaluation; the daemon is the sole writer of `lastResolvedCount`, stamping the whole-feature resolved count immediately before each dispatch. Written atomically via a same-directory temp file plus `rename(2)`. Missing or corrupt ⇒ empty state, logged, never throws | `lastResolvedCount` reads 0, so the progress delta degrades to "no progress" rather than crashing the tick; the no-evidence retry budget resets; completed tasks may be re-attempted |
| `task-status.json` | `{ plan_ref?, tasks: [{ id, name?, status?, … }] }`. Duplicate rows merge by status rank: `completed`/`skipped` 3, `in_progress` 2, `pending` 1. A row restored from git evidence also carries `commit` and `restored_from: "task-trailer"`. A started row carries `startHead`, the commit at its first `task start`, kept across re-seed, repair restaging, and rebase translation. A closed row's `doneWhen` records each check's `source`: `verified`, `reported`, `verify-only`, `unverified`, `pending-judgement`, `judged` (with `verdict`), or `operator-accepted`; any other value fails the reader closed | `task-seed.ts::seedTaskStatus` | Re-seeded from the plan on **every** build-gate evaluation and at the build preflight. Written atomically (same-directory temp plus `rename(2)`) and re-read afterwards — a reconstruction that does not land throws rather than reporting success | Self-heals from the plan on the next evaluation, **with completions intact**: see reconstruction below |
| `engine-state.json` | `{ activePlanPath?: string, repairObligations?: { version: 1, records, currentByPlan, admissionsByPlan, citationRefusals?, citationRefusalAdmissions? }, taskDigests?: { version: 1, byPlan: { <plan identity>: { <task id>: "v1:sha256:…" } } }, … }`. Each repair record binds its active plan, owning task ids, finding/authority/instruction, admission commit/tree/progress baseline, settlement state, and per-task open or resolved state. `citationRefusals` counts Done-when citation refusals per task, check number, and check-text digest; `citationRefusalAdmissions` marks admissions already counted, so a replay never counts a refusal twice. `remediationClosure` (`{ version: 1, plans: { <plan identity>: { tasks: { <task id>: { reopenCount, verdicts: { <close identity>: { verdict, rationale, disposition, applied } } } } } } }`) records each [remediation closure judgement](../explanation/gates.md#remediation-closure-judgement); `applied` marks a completed reopen, and a malformed section fails closed. `buildReviewBlockingLaps` (`{ <feature or child-<k>>: { <rubric>: [<lap id>] } }`) lists the build_review laps each rubric blocked, counted against its [`max_blocking_laps`](configuration.md#build_review); absent or unreadable entries count as none. | `task-seed.ts`, `conductor.ts`, `repair-obligations.ts`, `remediation-closure-state.ts` (serialized atomic updates) | Written when the active plan is resolved, when each re-seed records plan task digests, and when existing-task remediation is admitted, settled, or closed. A completed `Done when:` close resolves every live open obligation on that task, not only the newest. An older same-authority obligation superseded by the newer current obligation is not live: it no longer holds its task open, reopens it on re-seed, or accepts a close. An open obligation with no current entry fails closed: `repair state is unavailable: task <id> has an open repair obligation but no current obligation is recorded for it`. `activePlanPath` is recorded only by the interactive plan step, so a daemon-dispatched feature that enters at `build` has none; repair-scoped reads therefore resolve the plan through the full ladder (recorded path, then the slug-scoped convention) instead of keying on that field. An admitted open repair keeps its owner unresolved until current closure evidence or post-admission matching task evidence is accepted. | Resolution falls back to stem match, then to a single plan on disk. With several plans and no match it returns nothing and the build gate **fails closed** rather than guessing. A malformed or incompatible present repair section also fails closed; it is never treated as legacy absence. So does an unresolvable plan while obligations exist — present obligations are never read as legacy absence. |
| `kickback-ledger.json` | `{ version: 1, gates: Record<gate, { count, cumulative, laps?, treeHash, lastReason, priorVerdict, resolvedBefore, mechanicalFaults?, suiteInfrastructureRetries?, effectiveLimit?, effectiveLapCap?, adjustments?, pendingAdjustment?, capEvidence?, resumeAuthorization? }>, pendingRepair? }`. `pendingRepair` (`{ receiptId, charges: { prd_audit?, architecture_review_as_built?: { laps, growth } }, taskIds, prdAuditCriteria? }`) is an appended remediation repair whose lap and growth are charged only when `build` dispatches; a malformed record makes the `prd_audit`, as-built, and growth allowances read as exhausted. `build_review`'s `mechanicalFaults` counts its infrastructure-failure allowance (cap `MAX_MECHANICAL_FAULTS_BUILD_REVIEW`, 3); `effectiveLimit`/`effectiveLapCap`, adjustment history, cap evidence, and a one-use resume authorization record a human-approved budget recovery. | `kickback-ledger.ts` | Every read-modify-write takes the feature-local `kickback-ledger` lease, then atomically replaces the file. A gate's count survives daemon re-dispatch and advances toward its cap; an approved recovery changes only its named gate. Cleared entirely on a fresh feature session. | A missing ledger is the empty base case. An unreadable ledger, or an unreadable gate entry, fails closed: the affected recovery or enforcement path refuses rather than inventing fresh allowance; healthy sibling gates remain readable when only one entry is malformed. |
| `build-outcome.json` | `{ version: 1, records: BuildOutcomeRecord[] }`. Each record carries `outcome` (`moved`/`no-movement`), `terminalOutcome` (`done`/`failed`/`no-verdict`), the kicking-back `gate` (or `null`), the gate `verdict` at entry, the `rung` (`model`, `effort`) dispatched at, both movement witnesses (`treeBefore`/`treeAfter`, `headBefore`/`headAfter`), and an optional bounded `note` (the same last-200-lines tail `step_completed` carries) plus an inferred or agent-declared `category` (`disputes-gate`/`belongs-to-decide`/`silent-no-movement`). Optional `deliveredCaseIds` lists the sorted `build_review` work-order case ids that build attempt received; optional `refusalSpent: true` marks a record whose no-op refusal already halted | `build-outcome.ts`, appended to at every build-step terminal outcome from `conductor.ts`; the refusal path sets `refusalSpent` on the latest record before writing the HALT | Read when the conductor handles an active gate's kickback to `build`: a repeat of the same no-movement cycle halts `needs-human` instead of paying for a repeat dispatch (`sameNoOpCycle`). A kickback that delivers any `build_review` case id the prior record did not receive is new work and dispatches. A spent refusal never refuses again, so clearing that HALT retries BUILD once | Missing, corrupt, or version-mismatched sidecars fail open to an empty record set (never throw, never block dispatch); a lost sidecar just means one already-observed no-op cycle may be repeated once before the guard has evidence again |
| `build-dispute.json` | `{ category: 'disputes-gate' \| 'belongs-to-decide' \| 'silent-no-movement' }` | optional, hand- or agent-authored during a build step | `resolveBuildOutcomeCategory`, preferred over the note-text inference when present and well-formed | Absent, malformed, or shape-invalid content is ignored outright and the category is inferred from the build's note text instead — this artifact is never required for any behavior in the feature |

### Per-child state

A stacked feature keeps per-child region state under `.pipeline/children/<k>/`, where `<k>` is a
child id from 1 to 9. Each child directory holds whole copies of the flat schemas above:
`conduct-state.json`, `kickback-ledger.json`, and `gates/<step>.json` for the child-region steps
`acceptance_specs`, `build`, `test_suite`, and `build_review`. It also holds that child's region
evidence: the acceptance RED marker and `acceptance-specs-run.json`, `test-suite-evidence.json`,
`build-review.json`, and `remediation-cases.json`. The child's BUILD remediation inputs live
there too: `build-review-work-order.json`, `remediation.json` (the engine moves a parsed case
judgement from the flat path into the active child's region), `remediation-plan.json`, and
`build-stall-question.md`. BUILD reads only the input paths its dispatch prompt names. The engine
deletes a region's work order and judgement once its case store holds no open case, the gap plan
once the BUILD it routed to passes or its stall halts, and the stall question once its stall is
routed or halted. A failed delete is retried at the next settlement or BUILD dispatch. Before a
child's BUILD, a flat work order left by an older engine moves to the region whose open case
records one of its effect ids, or is deleted; a flat judgement, gap plan, or stall question is
deleted. Whole-feature verdicts are never stored under a child. Region readers (selector, resume, gates, halt clear, daemon status, dashboard, and the
FINISH checks) see the flat state overlaid with the [active child's](configuration.md#child-by-child-build)
region keys. `task-status.json` and `current-task` stay flat. Each child file uses its own lease. Flat enumerations never descend into `children/`.
A fresh feature session removes each existing child's ledger along with the flat one. A feature with no
`children/` directory reads and writes exactly the flat paths. Operators select a child with
[`--child <k>`](cli.md#per-child-selection---child).

### Reconstruction: what self-heals and what must not

`.pipeline/` is gitignored and lives inside the worktree, so removing or recreating a worktree
destroys all of it. Run state therefore splits in two, and the engine treats the halves oppositely.

**Mechanically reconstructible — rebuilt at the point of use, never halted on.** Anything derivable
from the plan, from git, or from constants in the source:

| Artifact | Rebuilt from | Where |
| --- | --- | --- |
| `.pipeline/` itself | `mkdir -p` | `seedTaskStatus`, `writePhaseMarker` |
| `task-status.json` | The plan's `### Task <id>` headings, plus `Task: <id>` commit trailers on the branch for completion | `task-seed.ts::seedTaskStatus`, called from the build completion predicate and the build preflight |
| `session-hooks/*.sh` | Constants in `git-hook-assets.ts` | `worktree-prepare.ts::ensureSessionHooks`, called from the build preflight |
| `git-hooks/*` | The same constants | `worktree-prepare.ts` |
| `engine-state.json` | Plan-stem match, then a single plan on disk | `task-seed.ts` |
| `task-evidence.json` | Empty state; counters reset | `task-evidence.ts` |

When any plan task has **no row** in `task-status.json` — the file is missing, empty, or
unparseable, or an interrupted write left it partial — the re-seed restores each missing task that
carries a `Task: <id>` trailer on a commit on the branch as `status: "completed"`, stamped with that
`commit` and `restored_from: "task-trailer"`. Missing tasks with no such trailer are written
`pending`. This grants no new authority — `resolveTaskIds` already
resolves those exact task ids from the same trailers for build-step routing
(adr-2026-07-23-trailer-union-build-step-routing), and the per-task `Done when:` evidence check at task
close and `prd_audit`'s criterion-level grading still re-judge the real work — it only stops a row-only
reader from redoing finished, committed work. An **existing** row is never trailer-backfilled, so a
row deliberately reverted to `pending` stays that way.

Immediately before each BUILD dispatch, the re-seed also reclaims stale `in_progress` rows left by an
interrupted run such as daemon death. A row whose task has no branch `Task:` trailer resets to
`pending`, so BUILD picks it up again; a row with one keeps its status. Every other re-seed leaves
`in_progress` rows untouched.

Every re-seed also detects **rewritten plan tasks**. It digests each task's heading title and body
(whitespace-normalized, `v1:sha256:…`) and compares the result with the digests recorded at the
previous seed in `engine-state.json`'s `taskDigests` section. A task whose digest changed gets a
settled `plan_amendment` repair obligation, and its row resets to `pending` even if it was
`completed`, `skipped`, or trailer-backed. BUILD's first attempt receives that obligation's
instruction in its prompt; the task stays open until its `Done when:` checks close it again. A
missing or legacy digest baseline is recorded as-is and never reopens finished work. A malformed
`taskDigests` or `repairObligations` section fails the build gate closed: the reason starts with
`task reopen failed:` when a recorded digest shows a task changed, and with
`failed to seed task-status from plan:` otherwise.

Both reconstructions are **filesystem-authoritative**: after repairing, the engine re-reads the path
and halts if the repair itself could not land. A repair outcome is never evidence on its own.

**Irreplaceable — absence stays meaningful and is never fabricated.** Nothing below is created by
any repair path, because inventing one would let unearned work pass a gate or erase an operator's
decision:

`HALT`, `HALT.class`, `HALT.cleared`, `QUARANTINE`, `REKICK`, `DONE`, `halt-user-input-required`,
`finish-choice`, `version-approval`, `conduct-state.json`, `gates/*.json`, `protected-artifact-seal.json`,
and every verdict/evidence artifact in the two tables below (`build-review.json`,
`test-suite-evidence.json`, `acceptance-specs-red.json`, `manual-test-results.md`, `prd-audit.json`, `prd-audit.md`,
`architecture-review-as-built.md`, …). Losing one of these re-runs its step
or restarts its phase; that cost is correct. `events.jsonl`, `otel.jsonl`, and the audit trail are
append-only history — also never reconstructed, because a fabricated history is worse than none.

### Gate verdicts

`.pipeline/gates/<step>.json`, one per step:

```ts
interface GateVerdict {
  satisfied: boolean;
  reason?: string;
  checkedAt: number;                              // epoch ms
  kickback?: { from: StepName; evidence: string };
  routedRound?: string;                           // child-region verdicts only, e.g. "r2"
  outcome?: 'no-owned-criteria' | 'no-work-owed'; // satisfied verdicts only
  origin?: 'dispatch-boundary' | 'stall-remediation'; // set with outcome 'no-work-owed'
}
```

`outcome: 'no-owned-criteria'` marks an `acceptance_specs` child verdict whose child owns no story
criteria. `outcome: 'no-work-owed'` marks a `build` verdict the engine settled without a provider
session because no BUILD work was owed; `origin` names whether the engine found that at the BUILD
dispatch boundary or a build-stall remediation returned `no-work-owed`. See
[BUILD with no work owed](../explanation/gates.md#build-with-no-work-owed).

With [routed repair](configuration.md#stacked_prs) on, a child-region verdict written while that child
hosts a routed round carries the round id from the repair marker. While the child hosts the round, a
satisfied verdict without the current round id does not count, so the gate re-runs. A failed verdict
always counts.

The loop owns objective verdicts — it recomputes them from on-disk evidence after each step rather than
trusting an agent's self-report. The only agent-authored writes are kickback invalidations, and those
must carry evidence.

### Verdict and evidence artifacts

Agent-authored, engine-validated. Alphabetized.

| File | Shape | Writer |
| --- | --- | --- |
| `acceptance-specs-red.json` | `{ command, targetSpecs[], executed, passed, failed, skipped, errors, failingTests[], ranAt, intentRationale, exception?, summary? }`. Validation hard-fails on `errors > 0`, `skipped > 0`, `executed < 1`, or `failed < 1` unless a recorded `exception` (`{ kind: 'remediation', reason, attribution }`) waives separate RED proof — a RED phase must actually fail, or the waiver must be attributable | `acceptance-red-runner.ts` |
| `architecture-review-as-built.json` | Gate authority: `{ attemptId, codeStamp, verdict, policy, recordedFindings[] }`. `verdict` is the validated reviewer result, contract `version: 'v2'`. The engine stamps each `BLOCKED` finding id as `as-built:<URI-encoded attemptId>:<one-based ordinal>`; a reviewer-supplied finding id is rejected. A valid `v1` envelope reads as prior-version evidence, and the gate requires a fresh `v2` verdict. Written atomically. | engine (`architecture_review_as_built` step) |
| `architecture-review-as-built.md` | Markdown with a `Verdict: <value>` line | as-built review step |
| `architecture-review-as-built-code-stamp.json` | The HEAD sha the review was formed against, plus the engine-stamped `runId` for its latest dispatch | engine |
| `assessment/` | Assessment outputs | `assess` skill |
| `attribution-memo.json` | Fast-lane attribution memo | `attribution-lane.ts` |
| `attribution-verdict.json` | `{ schema?, anchor?: { head?, residue?[] }, results? }` | `attribution-verdict.ts` |
| `audit-trail/` | Per-task `rework-N.json`, `commit.txt`, `summary.json`, plus `events.jsonl` and a `WRITE-FAILED` marker | `audit-trail.ts`, `pipeline` skill |
| `bootstrap-detection.json`, `bootstrap-inventory.md` | Stack detection output | `bootstrap` skill |
| `build-review.json` | `{ verdict: 'PASS'\|'FAIL', reasons?, findings?, rubric: { testQuality, security, implementationQuality }, codeStamp?, declaredReplicationSuppressions? }`. `declaredReplicationSuppressions` lists `{ findingId, sourcePath, targetPath }` for `implementationQuality` `duplication` findings the engine suppressed under a declared pattern replication. A `rubric.<item>: true` means that item failed. A missing or malformed item fails closed; an unknown item (such as a retired rubric — `tautology`, `scope`, `rootCause`, `completeness`, `wiring`) is ignored, so a verdict written before the rubric consolidation still parses. | `build_review` step |
| `build-review-regrade.json` | Per-feature-session regrade counter; bounds stale-mirage regrade to once per session | `build-review-disposition.ts` |
| `build-review/<lap>/<rubric>.json` | One branch artifact per rubric per lap: `{ version, rubric, lapId, snapshotDigest, result, provenance, descriptor?, declaration?, reuse?, reviewScope? }`. `result.kind` is `judged`, `skipped`, `scope-empty`, or a failure kind. `reviewScope` is the durable [lap scope record](../explanation/gates.md#later-laps-judge-only-the-unsettled-delta) the next lap's scope decision reads; an unparseable one forces one `record-unreadable` full lap. | `build-review-artifacts.ts`, `step-runners.ts` |
| `build-review-rejections/<lap>/<rubric>.<attempt>.json` | `{ version: 1, rubric, rubricKind: 'builtin'\|'custom', lapId, attempt, reason: 'invalid-structured-result', detail, rejection?, provider?, model?, structuredResult, output?, outputBytes?, outputTruncated?, promptPath?, promptSha256?, regionComparison? }`. One write-once record per reviewer response rejected by the rubric's structured-result contract; `attempt` increments per rubric within a lap. `output` keeps the first 1 MiB of raw reviewer output (`outputTruncated` marks a cut). Custom-rubric records add `promptPath`/`promptSha256` for the exact delivered prompt, retained at `build-review/<lap>/<rubric>.prompt.txt`, and `regionComparison` for each cited source region checked against the frozen commit. The `build_review_rubric_infrastructure_failure` event names the record in `retainedResponsePath`. Best-effort diagnostic evidence: a failed write never changes the review outcome, and these writes are excluded from the lap input digest. | `build-review-rejection-retention.ts`, `step-runners.ts` |
| `build-review-work-order.json` | `{ version: 'v1', domain: 'build_review', feature, effectId, cases[], attemptedCaseIds? }`. The effect-bound, feature-local ordered BUILD work from a post-join adjudication; BUILD records `attemptedCaseIds` before dispatch so restart recovery and repeat detection remain durable. | build-review adjudication coordinator |
| `build-stall-question.md` | Free-form stall question surfaced to the operator; deleted once its stall is routed or halted (the HALT body keeps the question). A stacked feature writes it in the [active child's region](#per-child-state) | `task-progress.ts` |
| `documentation-delivery.json` | `{ version: 1, branch, prUrl, sourceRef }` with strict source-ref and PR-URL regexes and a staleness check | `documentation-delivery.ts` |
| `fr-coverage.md` | Product-track FR-to-spec coverage table | `writing-system-tests` skill |
| `intake-outcomes.md` | Staged intake outcomes | `engineer/outcome-staging.ts` |
| `manual-test-results.md` | Per-story PASS/WARN/FAIL rows. The recorder stamps attempts containing exact `WARN` cells with `<!-- manual-test:warning -->`; WARN is visible but non-blocking. The gate fails on any FAIL row in the latest attempt, and on an mtime older than session start | `manual-test` skill |
| `manual-test-fail-evidence.json` | Failure detail for the above | engine |
| `manual-test-code-stamp.json` | The revision captured when the latest manual-test dispatch was admitted (never re-derived at settlement), plus that dispatch's engine-stamped `runId`. When the stamp no longer preserves the verdict, the gate reports it as formed against invalidated code and its FAIL rows are not routed | engine |
| `per-task-floor.json` | Per-task commit-floor telemetry | `step-runners.ts` |
| `prd-audit.json` | Gate authority: `{ attemptId, codeStamp, complete, judgment, diagnostics[], recordedDispositions[] }`. `judgment` is the validated reviewer result, contract `version: 'v1'`: `criterionJudgments[]` (`criterion: { storyId, ordinal }`, engine-resolved `criterionId`, `grade` `PASS`\|`FIXABLE`\|`PLAN_GAP`\|`OVER_SCOPE`, `evidence`, `rationale`, `requirementAssociations[] { path, requirementId }`, `evidenceTaskIds[]`, plus `ownerTaskId` for `FIXABLE` or `intentRelation` `within`\|`outside-harmless`\|`outside-visible` for `OVER_SCOPE`) and `noOwnerObservations[]` (`OVER_SCOPE` only, with an engine-minted `NC-N` `presentationOrdinal`). `complete: false` keeps rejected-judgment `diagnostics`. `codeStamp` is the reviewed `HEAD`; `attemptId` is the dispatch's run identity. `recordedDispositions` are engine-derived routing projections, never reviewer or operator authority. Exact keys are enforced on read; an unknown version or envelope reads as unreadable. Written atomically. | engine (`prd_audit` step) |
| `prd-audit.md` | Human-readable rendering of `prd-audit.json`: status, attempt, code stamp, criterion judgments, no-owner observations, diagnostics, and recorded dispositions. No reader treats it as a verdict. | engine |
| `prd-audit-history.json` | Feature-local lap history: `{ version: 1, laps[] }`. Each lap is `{ attemptId, ordinal, codeStamp, complete, passCount, findings[], repairs[] }`. A finding records `id`, `key` (criterion ID or no-owner ordinal), `kind` (`criterion`\|`no-owner`), its non-`PASS` `grade`, `evidence`, `rationale`, `ownerTaskId` or `intentRelation` as the grade requires, and `disposition` (`{ decision: 'none' }` or `{ decision: 'record'\|'accept'\|'refuse', authority, rationale }`). A repair records an admitted remediation `receiptId`, its `criteria[]`, and `taskIds[]`. The engine upserts the lap on every persisted verdict and admitted repair, and emits [`prd_audit_lap_recorded`](#pipelineeventsjsonl) only when the lap changes. The next audit's projection carries every other lap, without `evidence` and with each repair task's current status, plus the file's path and SHA-256 digest. Exact keys are enforced on read: a corrupt file or unknown version faults the projection (`history` dimension), and a failed write fails the step as `prd-audit history file .pipeline/prd-audit-history.json failed`. Deleted at the start of a fresh feature session. Written atomically. | engine (`prd_audit` step) |
| `prd-audit-code-stamp.json` | The engine-stamped `runId` of the latest `prd_audit` dispatch. Freshness is decided from `prd-audit.json`'s `attemptId` and `codeStamp`, not this sidecar | engine |
| `protected-artifact-seal.json` | See above | `protected-artifact-seal.ts` |
| `rebase-recovery-attempt.json` | `{ version: 1, generation, feature, preRebaseHead, mergeBase, target, child? }` — replay inputs captured before a rebase moves HEAD; object ids are 40–64 hex characters. A `rebase-recovery` HALT binds to its `generation`. Written atomically (temp plus rename); a write failure halts before the rebase starts. Missing, partial, or malformed content reads as not recoverable, so the HALT stays for an operator | `rebase-recovery-attempt.ts` |
| `rebase-residue.json` | `[{ sha, citingTaskIds[], reason }]` — citations a rebase could not translate | `rebase-translate.ts` |
| `rebase-rewrites.json` | Pre-to-post rebase sha map, merged transitively; atomic temp plus rename | `rebase-translate.ts` |
| `remediation.json` | Post-join `build_review` adjudication output only, in the strict `{ mode: 'case-v1', domain: 'build_review', sourceOutcomes, cases }` form; the engine validates it before any case or effect state changes. Gap plans use `remediation-plan.json`. Its source outcomes include `refuted`; a `refute` case binds an existing attempted action case, has high confidence, and carries a claim plus assertion verdicts with path/excerpt evidence. | `remediate` skill |
| `remediation-plan.json` | Gap-plan authority: `{ version: 'v1', attemptId, source, requiredReferenceDigest, dispositions[] }`. The engine checks the planner's native structured result against its bounded input projection, then writes it. Each disposition answers one `reference` with `disposition`, `targetStep`, a halt `category` or `null`, `rationale`, new `tasks[]`, and active-plan `boundTaskIds[]`. Every projected PRD criterion, as-built finding, and refusal must be answered exactly once. An as-built finding's disposition also requires `reconciliation` (`{ relation, priorCaseId?, reason }`, relation `same`\|`recurrence`\|`materially-changed`\|`new`); any other reference must omit it. See [as-built case reconciliation](../explanation/gates.md#as-built-case-reconciliation). `source` is `validation-group`, `prd-audit`, `as-built`, `build-stall`, or `finish-verification`. A plan from another attempt reads as absent, and a malformed envelope reads as invalid. Written atomically. | engine (`remediate` step) |
| `remediation-history/<id>.active.json`, `remediation-history/<id>.resolved.json` | Per-attempt gap-plan history snapshot: `{ pendingAsBuiltFindings, priorAsBuiltCases?, priorLaps, refusals }`. The active file holds pending findings, prior laps, refusals, open cases, and resolved cases with a still-pending source; the resolved file holds the remaining resolved cases. The gap-plan input carries only each file's path, digest, and per-dimension ids and counts. Written atomically before the planner dispatches. `build_review` case contexts and PRD-widening reconciliation write none. | engine (`remediate` step) |
| `remediation-cases.json` | Version 4 feature-local case state; versions 1–3 remain readable; an as-built case write upgrades the store to version 4. Version 4 adds `asBuiltCases[]`: each `{ id, domain: 'as_built', sources[], status, repairTaskIds[], changedFrom?, recurrenceCount }`, where `id` is engine-stamped `as-built-case:<uuid>`, `status` is `open`\|`resolved`\|`needs-human`, and each source records `findingId`, `attemptId`, `class`, optional governing `reference`, `summary`, `relation` (`same`\|`recurrence`\|`materially-changed`\|`new`\|`needs-human`), `reason`, and optional `priorCaseId` ([as-built case reconciliation](../explanation/gates.md#as-built-case-reconciliation)). Versions 1 and 2 upgrade to version 3 on the first other write that queues an event. It retains the version-one `build_review` cases, effects, and suppressions, and the version-two `prd_widening` collection with engine-stamped case IDs, immutable original source snapshots, current source links, and validated relationships. PRD records carry no autonomous action/effect or operator authority. A resolved build-review `refute` case retains its refutation record and any residual deferral effect. A build-review `advisory` case carries `adjudicatedSeverity` and effect `none`. Each suppression entry has `kind` `confidence` or `severity` (a below-`min_severity` advisory finding); an entry without `kind` reads as `confidence`. Version 3 adds engine-written operator state: a case's `operatorAcceptance.origins` (each `{ sourceId, lapId }` where an exact operator acceptance was first recorded on that case), a case's `operatorResolution` (`operator`, `rationale`, `resolvedAt`, written only by `build-review resolve-case`), the source outcome `carried`, and an `outbox` of `{ eventId, occurredAt, event }` entries written in the same mutation as the state change and drained onto `.pipeline/events.jsonl` once per `eventId`. A build-review case may carry `recurrenceOf` (prior case IDs it recurs from) and `distinctFrom` (`{ caseId, reason }` entries the judgement declared distinct); `remediation_case_reconciled` repeats both for an opened case. A resolved build-review case may carry `transferredTo`, the open successor that took over its narrower remainder; the successor lists it in `recurrenceOf`, and a dangling, cyclic, shared, or unreciprocated transfer link is refused. A child BUILD keeps its own case store, selected with `--child`. Reads and writes validate the feature identity and replace atomically under the conductor lease; malformed or unsupported history remains intact and halts with named recovery. | build-review adjudication coordinator |
| `summary.json` | At least `{ tasks_completed: number }`; read tolerantly — missing or corrupt reads as 0 | `pipeline` skill |
| `test-failures.md` | Failure detail consumed by the remediation flow | remediate flow |
| `test-suite-environment.key` | Environment fingerprint for suite evidence | `full-suite-fingerprint.ts` |
| `test-suite-evidence.json` | Scalar and scoped verification use version 4. Ordered `test_suite.commands` aggregate verification uses version 5 and records `plannedEntryCount` plus ordered per-entry results; FAIL also records `failedEntryIndex`, so unexecuted entries are distinguishable from successful ones. PASS requires every planned entry to succeed. Both forms include the fingerprint, provenance, timing, diagnostics, and one of nine failure reasons; diagnostics truncate at 16384 bytes. | `full-suite-evidence.ts` |
| `test-suite-output.log` | Complete, secret-redacted stdout and stderr of the last failed suite run. When the failure message drops output (truncation, or a second stream), it leads with this path so BUILD repairs every failure in one round. | `full-suite-evidence.ts` |
| `version-signal.json` | `{ verdict, level, files, classifiedAt }` — the PATCH auto-pass audit | `self-host/version-gate.ts` |
In a post-repair BUILD-verification round, `test_suite` reuses only matching content fingerprints;
the current verifier result, not a file left on disk, decides whether it is satisfied.

All of these are ephemeral. Losing one re-runs its step; none of them is the durable record of anything.

### Sentinel markers

Existence is the signal. Alphabetized.

| Marker | Written by | Effect |
| --- | --- | --- |
| `.memory-count-at-start` | `session-start-context.sh` | Baseline for the stop-time memory-delta reminder |
| `.task-status.lock` | `pre-dispatch.sh` (mkdir lock) | Serializes concurrent `task-status.json` row flips |
| `DONE` | conductor on convergence | Paired with the `loop_converged` event |
| `HALT` | `halt-marker.ts::writeHaltMarker`, best-effort — write failures are swallowed | The daemon treats it as a full stop: it never advances, opens a PR, or merges past it. The first non-empty body line is the reason the dashboard shows |
| `HALT.class` | the same writer, always, plus the daemon's startup migration for halts predating it | `needs-human`, `kickback-cap`, `mechanical`, `rebase-recovery`, `legacy`, `protected-artifact`, or `over-scope`. A `rebase-recovery` HALT body carries a `Rebase recovery generation: <id>` line bound to `rebase-recovery-attempt.json`; ordinary daemon maintenance clears it only when that generation and the replayed revision verify (see [halt classes](../runbooks/stalled-or-stuck-feature.md#1-read-the-halt-marker)). A matching one-use `kickback-budget` authorization is the only automatic path that clears an eligible `needs-human` or `kickback-cap` budget halt. An `over-scope` halt contains an operator-authored fenced `over-scope-decisions` block; its `pending` entries are inert until explicitly changed to `accept` or `refuse` with a rationale, and a refusal is retained as an explicit revision target rather than erased. `protected-artifact` identifies a genuine protected DECIDE-artifact violation; `legacy` is stamped once by the daemon's startup migration for a HALT it finds still unclassified; missing or unrecognized content reads as `unclassified` and never throws. Written atomically (temp file plus rename) after removing any stale sidecar, so a reader never observes a class from a prior HALT paired with a newer body |
| `HALT.cleared` | the re-kick sweep | Records halt lifecycle closure; pairs with the `halt_cleared` event |
| `HALT.rekicked` | the daemon dispatch boundary | Exact body of the last `mechanical` or `legacy` HALT cleared before a re-dispatch; pairs with a `halt_cleared` event. A live HALT whose body differs, or a missing or unreadable `HALT.rekicked`, earns one prompt re-dispatch; see [fresh retryable halts](../guides/running-the-daemon.md#fresh-retryable-halts-re-dispatch-at-the-dispatch-boundary) |
| `accepted-widenings.json` | conductor, [`prd-policy-revise`](cli.md#ai-conductor-prd-policy-revise) | Version 2 durable operator authority: immutable source/case/offer references, engine decision ID, `accept` or `refuse`, rationale, resolved operator, and engine-ordered revision/supersession. An [explicit policy decision](../explanation/gates.md#explicit-policy-decisions) row adds `actor: 'policy'`, `operator: 'ai-conductor-policy-engine'`, `origin: 'explicit-policy'`, the `finding` text, its engine-derived `findingId`, and `evidence` (`sourceId`, `revision`, `passage`, `scope`); a no-owner policy row carries case and source references but no offer ID. Valid legacy rows are preserved as attributed source snapshots in original order; malformed or unsupported history never reads as an empty decision set. |
| `QUARANTINE` | setup triage | The feature is quarantined from dispatch |
| `REKICK` | the re-kick sweep or the daemon dispatch boundary | Body is literally `rekick` |
| `conduct-session-id` | step runners | Durable conductor run identity. It survives daemon restart and redispatch; provider attempts use separate fresh IDs and do not rewrite it |
| `current-task` | `ai-conductor task` | Per-task stamp; the source of the `prepare-commit-msg` auto-stamp. Stale stamps are cleared during seeding |
| `dispatch-count` | `pre-dispatch.sh` | One line per dispatch. Crossing the unattributed threshold emits `unattributed_dispatch` |
| `finish-pr-prose.json` | FINISH `author_pr_prose` pass | `{ "version": 1, "title": string, "body": string }` — the authored PR title and body. The engine deletes it before each authoring dispatch, then reads it, restores every `ai-conductor:step` region from the retained PR, rejects placeholder prose or a dropped `Closes` reference, and performs the `pull-request.edit` itself. Missing ⇒ `prose_not_returned`; malformed or rejected ⇒ `prose_invalid`; both are retried with the failure carried into the next authoring prompt |
| `finish-choice` | FINISH publication coordinator through `ai-conductor finish-record` | Final publication outcome; subject to the session freshness check. Interactive intent is acquired before this marker exists |
| `halt-user-input-required` | `pipeline` skill on a user-requested exit | The build predicate returns not-done while it exists |
| `phase-active` | `phase-marker.ts::writePhaseMarker` | Line-oriented on purpose so bash hooks can read it without a parser: `step: <name>`, `phase: <BUILD\|SHIP>`, `written: <ISO-8601>`, then zero or more `allow: <prefix>` lines. Removed idempotently on step exit |
| `rate-limit-hit` | `rate-limit-wait.sh` | Line 1 epoch, line 2 wait seconds parsed from the Claude `StopFailure` payload; consumed by the legacy bash CLI's rate-limit retry path |
| `review-required-<step>` | review skills | Existence means "found issues". Observed for `prd_audit`, `architecture_review`, and `conflict_check`; `architecture_review_as_built` instead uses its typed verdict |
| `tdd-phase` | nothing in the engine or any skill | Opt-in trigger for both TDD gates. Dormant by default |
| `version-approval` | operator | Records the approved VERSION bump for the self-host approval gate |

To clear a halt safely, use the procedure in
[stalled or stuck feature](../runbooks/stalled-or-stuck-feature.md) — deleting `HALT` by hand leaves
`HALT.class` behind.

### Generated assets and logs

| Path | Contents | Notes |
| --- | --- | --- |
| `session-hooks/` | `pre-dispatch.sh`, `docs-guard.sh` | Written mode 0755 during worktree preparation; retired no-op assets are removed; see [settings and hooks](settings-and-hooks.md) |
| `git-hooks/` | `pre-commit`, `prepare-commit-msg`, `commit-msg`, `reference-transaction`, `pre-push` | Wired via the worktree-local `core.hooksPath` |
| `events.jsonl` | The run event log | Append-only, no rotation — see below |
| `pipeline-events.jsonl` | Externally written `build_review` disposition and kickback-budget authorization events | Separate ledger — see below |
| `composer-events.jsonl` | Compose-loop-owned events (`land_gate_rejected`, `land_dependency_decided`, `feature_artifacts_registered`, and the `composer_run_*` and `composer_provider_switched` run events), written at the target repository root | Separate single-writer ledger, same schema as `events.jsonl`; merged by the run report |
| `audit-trail/events.jsonl` | A separate ledger with a different shape | See below |
| `transcripts/<step>/<runId>-a<attempt>[-<member>]-<provider>/` | Sanitized, allowlisted provider session transcripts captured before a self-host provider home is removed | Self-host only. Pruned after a step completes with progress; otherwise retained, capped at 20 captures / 1 GiB per worktree. Read with [`ai-conductor transcripts`](cli.md#ai-conductor-transcripts); see [provider transcripts](../guides/self-hosting.md#provider-transcripts) |
| `validator-residue/<source>-<timestamp>/` | Untracked, non-ignored files that appeared in the product tree during a validation-group dispatch (`manual_test`, `prd_audit`, `architecture_review_as_built`), moved here with their relative paths preserved. `<source>` is the step name for a serial dispatch or `validation` for a grouped round | The engine lists untracked paths before the dispatch and moves only new ones afterwards, emitting `validator_residue_quarantined`. If the baseline or move cannot run (Git unavailable, destination not ignored, a path no longer confirmed untracked), it logs `WARNING: validator residue …` and leaves every file in place; the validator's own result is unchanged. Inspect or delete by hand; nothing reads it |
| `fallback-validator-handoffs/` | `<id>.json` per captured SHIP-validator product edit set (dispatch revision, ordered binary diffs, untracked entries), plus a `build-inbox/` for the flat BUILD. Routed handoffs are delivered under `children/<host>/fallback-validator-handoffs/<round>/` | Written when a [fallback validator](steps.md#validator-write-protection) leaves product edits; a pending entry blocks every post-BUILD step until BUILD receives it. Do not delete by hand: the edits exist nowhere else |
| `fallback-validator-recovery/` | `<id>.json` recovery record for a fallback checkout whose capture has not been verified | Written before the validator starts; removed after a verified capture. A remaining record is retried before any validator retry or SHIP progression |
| `manual-test-evidence/` | Screenshots, reports, and logs written by the [`manual-test`](../../skills/manual-test/SKILL.md) skill | Skill-owned; keeps evidence out of the product tree |
| `otel.jsonl` | OTLP-JSON, one batch per line | Default file-transport target. Off unless the `otel:` config block is present. For daemon runs, each feature writes its own worktree `.pipeline/otel.jsonl`. Append-only, unbounded |
| `conduct.log` | Session narrative | Written only by the legacy bash CLI; `ai-conductor` never writes it. Read by `rate-limit-wait.sh` |
| `progress.log` | Batch-boundary narrative | Appended by the `pipeline` skill |

> **Known limitation.** No engine code reads `.pipeline/fr-coverage.md`, `.pipeline/otel.jsonl`,
> `.pipeline/audit-trail/events.jsonl`, `.pipeline/audit-trail/WRITE-FAILED`,
> `.pipeline/bootstrap-detection.json`, or `.pipeline/bootstrap-inventory.md`. They are written every run
> and consumed only by skill prose, by external OTLP tooling, or by nobody. Do not treat their presence
> as evidence that anything acted on them. Tracked in
> [#1008](https://github.com/jstoup111/ai-conductor/issues/1008).

## `.daemon/`

Daemon-scoped state at the main checkout root. Gitignored. Eighteen paths.

| Path | Contents | Notes |
| --- | --- | --- |
| `PAUSED` | `{ pausedAt, pausedBy? }` | Existence is authoritative; the body is informational only. **Fail-closed** — any read error other than "not found" is treated as paused |
| `RESTART-PENDING` | `{ requestedAt, requestedBy?, blockingSlug? }` | Consumed once at the next daemon boot; a re-request refreshes rather than duplicating |
| `RESTART_PENDING` | `{ reason, fromIdentity, targetIdentity, at }` | Stale-engine restart marker; this is a separate restart pipeline from `RESTART-PENDING` |
| `RESTART_PENDING.suppression` | Suppression record for the stale-engine restart marker above | Derived from `RESTART_PENDING` with the `.suppression` suffix |
| `attribution-accuracy.jsonl` | Append-only accuracy ledger | `attribution_divergence` events are observational only — they never revoke a stamp or write a halt marker |
| `daemon.log` | The active daemon log | Rotated at open time when it exceeds 1 MB |
| `daemon.log.1` | The rotated log | Overwritten by each rotation |
| `daemon.pid` | pid, uuid, engine dir | `O_EXCL` pidfile. Fleet-wide GC cross-checks every pidfile; any read error other than "not found" aborts GC with zero deletions |
| `executors/<slug>.json` | `{ pid, engineDir, engineVersionId, startedAt }` | Written atomically when a [child executor](configuration.md#daemon-feature-executors) is forked and removed when it exits. Engine-store GC keeps every referenced version and aborts on an unreadable record. At boot a successor removes dead or non-executor records, terminates a live predecessor executor (SIGTERM, then SIGKILL), and fails boot if it survives |
| `gated.json` | Owner-gate snapshot | — |
| `last-base-sha` | Fast-forward tracking | — |
| `mergeable-watch.jsonl` | Append-only mergeable sweep ledger | — |
| `migrations/halt-classification-v1` | `complete\n` once written | One-time watermark. The daemon stamps any pre-existing HALT still missing `.pipeline/HALT.class` as `legacy` before touching worktrees, then writes this file so the sweep never repeats. A lock loser never runs it |
| `otel-spool/` | `traces/` and `metrics/` OTLP/HTTP protobuf batches (`<epoch-ms>-<pid>-<hex>-<items>.pb`), plus `lease.json` (`{ pid, uuid, heartbeatAt }`) and, while a writer holds it, the `.cap.lock/` directory naming its owner pid | Durable [OTel spool](configuration.md#otel-spool). Directories are mode `0700`. Each batch is fsynced, then renamed, so a final `.pb` is always complete; `.tmp` files are ignored. The lease heartbeats every 10 s; a successor reclaims it after 60 s without a heartbeat or when its pid is dead. Bounded by `otel.spool.max_bytes` |
| `policy-approvals/<slug>.json` | `{ version: 1, approvals[] }`; each approval `{ version: 1, repository, feature, step, path, sha256, targetRevision, operator, approvedAt }` | Appended when the operator approves one displayed artifact in the terminal artifact review of a linked feature worktree; a skipped file or aggregate approval writes nothing. Read only as [explicit policy](../explanation/gates.md#explicit-policy-decisions) authority. Kept outside every worktree so a build cannot write its own approval. A malformed store fails the approval write |
| `parked/<slug>` | Per-slug operator park | Resolved against the **main** repo root via `git rev-parse --git-common-dir`, so a worktree and its main checkout share one park namespace |
| `processed/<slug>` | `{"status":"shipped","prUrl":…}` | Legacy plain-text `shipped` still parses |
| `warned/<slug>` | Per-slug warn-once record | — |

Daemon procedures live in [running the daemon](../guides/running-the-daemon.md); recovery lives in
[daemon recovery](../runbooks/daemon-recovery.md).

## Git machinery

### Worktree and branch names

| Actor | Worktree path | Branch |
| --- | --- | --- |
| Daemon build | `<projectRoot>/.worktrees/<slug>` | `feat/daemon-<slug>` |
| Composer loop (spec authoring) | `<canonicalPath>/.worktrees/engineer-<slug>` | `spec/<slug>`, then `-2`, `-3`… on collision |
| Interactive `worktree` step | `<projectRoot>/.worktrees/<slug>` | `feature/<slug>`, then `-2`… on collision |
| Autoresolve | `<repoCwd>/.worktrees/resolve-<slug>` | *(checks out the conflicting ref)* |
| Setup triage quarantine | — | `wip/setup-quarantine-<slug>` |
| Shipment reconciliation | — | `shipment-repair/<prNumber>/<slug>` |

Five branch-name templates in total. The daemon slug is always the plan-file stem, enumerated from the
base branch tree, never from the working tree. The engineer and interactive slugs come from slugifying
the idea or feature description: lowercase, spaces to `-`, strip anything outside `[a-z0-9-]`, collapse
runs of `-`, trim trailing `-`, truncate to 50 characters.

`ensureWorktree` has three outcomes — `reused` (already registered, no git mutation), `attached`
(`git worktree add <path> <branch>`), and `created` (`git worktree add -b <branch> <path> <base>`). The
base is resolved lazily, only in the create case.

On a halt or error the daemon **deliberately leaves the worktree in place** for the operator. Only the
legacy interactive cleanup path also deletes the branch.

A stacked feature's child branch is `feat/c<k>/<slug>`, with `<k>` from 1 to 9 and a single-segment
slug. The build loop creates each child branch at its region entry; only FINISH pushes it, as a
[stacked publication](configuration.md#stacked-publication) member. See
[child-by-child build](configuration.md#child-by-child-build). Closure and sealed positions live
outside `refs/heads` in the shared `.git`, so they survive worktree recreation:
`refs/conductor/<slug>/closed/c<k>` points at a closed child's tip, and
`refs/conductor/<slug>/positions` holds the sealed slice positions. A
[restack](configuration.md#restack) adds `refs/conductor/<slug>/restack/journal` (the in-flight
operation's journal), `refs/conductor/<slug>/restack/staging/c<k>` (replayed tips before the move),
`refs/conductor/<slug>/cascades` (per-originating-child repair counts and raised limits), and
`refs/conductor/<slug>/leaf-moved` (the leaf has been moved onto the last closure). An
operator-actionable halt on a feature with durable child state appends a commit to
`refs/conductor/<slug>/halt-record` instead of committing `.docs/halted/<slug>.md` on a branch. Each
commit's tree holds only `.docs/halted/<slug>.md`, its parent is the previous record, and every
update is a compare-and-swap, so the chain is the halt audit trail. Readers use the ref first and
fall back to `HEAD:.docs/halted/<slug>.md` for a record committed before the ref existed. Under
[`route_whole_feature_fixes`](configuration.md#stacked_prs), routing state lives at
`refs/conductor/<slug>/routes/r<n>` (route records), `rejected/r<n>/<m>`, `repairing` (the repair-host
marker), `revalidate` (the revalidation queue), and `red/c<k>`; teardown deletes them only for a
feature with a closure ref. A published stack records `refs/conductor/<slug>/publication`, a
compare-and-swap blob `{version, retarget?, stack?, members[], tornDown?, unreachableReported?}`
naming each member's position, branch, and PR. `tornDown` retires the record once the worktree is
removed, by the sweep, `daemon reclaim-worktree`, or park reconciliation, while kept children stay listed.
Stack teardown deletes `positions` and `publication` only after every child branch is deleted. For every
feature, `refs/conductor/<slug>/pushed/<branch>` records the tip the engine last force-pushed and
`refs/conductor/<slug>/push-intent/<branch>` an in-flight push; the next engine force push uses the
recorded tip as its expected-SHA lease. None of these refs is pushed. Feature teardown deletes them
by explicit name. Every branch consumer resolves names through
`feature-branch-identity.ts` and recognizes them. A child branch is daemon-owned and is attributed to
its parent feature in intake overlap. Attribution is not authority: halt-PR and GitHub writes from a
child also require its `feat/daemon-<slug>` leaf to exist. `shipped-record` refuses a child branch,
and park reconciliation never deletes or repairs one.

### Commit trailers

Daemon worktrees may contain `.pipeline/co-author`, a hook input written during preparation. It is
not telemetry: it supplies the configured bot's `Co-authored-by:` trailer to build commits and is
removed when no bot identity is available. The root checkout and operator-created worktrees never
receive this hook input.

The engine's Task/Evidence trailer parser recognizes exactly two keys: `Task:` and `Evidence:`. There
is no `Owner:` commit trailer (`Owner:` is a line inside `.docs/intake/<slug>.md`) or
`Shipped-Record:` trailer. `Co-authored-by:` is hook input only; it is not interpreted as task or
evidence telemetry.

**`Task: <id>`** is auto-stamped by `prepare-commit-msg` from `.pipeline/current-task`, but only when no
explicit trailer is already present. A leading `T` before a digit is folded, so `Task: T3` and `Task: 3`
are the same id.

**`Round: r<n>`** is stamped by `prepare-commit-msg` on commits made on the current host of a
[routed repair](configuration.md#stacked_prs). Routing reads it, not the Task/Evidence parser: a
`Round:` line on a closed child other than the host halts with `routing foreign-round commit`.

`Task:` trailers are **partly** telemetry and **partly** load-bearing. The distinction matters:

| Consumer | Gate or telemetry? |
| --- | --- |
| `commit-msg` presence check | **Telemetry.** A commit with no `Task:` trailer is never rejected |
| `commit-msg` format check | **Gate.** A trailer that *is* supplied and uses the `task-N` form, or names an id absent from `task-status.json`, blocks the commit with exit 1 |
| Per-task commit floor | **Telemetry.** Purely additive: it never feeds the build grader, never changes success, never triggers a kickback |
| `derive-feedback` commit-evidence check | **Telemetry.** Advisory only; never writes `task-status.json` or the evidence sidecar |
| Build-completion predicate | **Gate.** Task ids resolved from `Task:` trailers are unioned with `task-status.json` rows; any plan task id in neither set returns not-done |
| Build stall and halt breaker | **Gate.** The resolved-task count drives the `no_task_progress` stall verdict |

A task evidenced **only** by a `Task:` trailer, whose `task-status.json` row was never flipped,
therefore satisfies the build gate. That union is deliberate — it fixed a false halt at 100% real
completion. Final completion authority rests with each task's `Done when:` evidence, shown true before
the task counts as complete, and — once behavior ships — `prd_audit`'s criterion-level grading against
the stories' acceptance criteria, rather than trusting any self-report.

**`Evidence: satisfied-by <sha>` / `Evidence: skipped <reason>`** is telemetry only. The values are
extracted by `commit-msg` and never acted on. This is distinct from the `EvidenceStamp` records in
`.pipeline/task-evidence.json`, whose `form` field can be `trailer` or `evidence:satisfied-by`.

`commit-msg` skips all trailer machinery for merge commits, `--amend`, rebase replay, and any commit
made with `CONDUCT_ENGINE_COMMIT=1`.

### Shipped records

A shipped record is the durable, committed fact that a feature shipped. It lives at
`.docs/shipped/<plan-stem>.md`, committed **on the implementation branch**, so the merge that lands the
work also lands the record.

```markdown
---
slug: <slug>
spec_hash: <sha256-hex>
pr: <pr url | local>
shipped: <YYYY-MM-DD>
engine_version: <engine-version-id | dev>
---
```

`engine_version` is the engine build that shipped the feature — the same id `ai-conductor daemon status`
prints as `version:<id>`, resolved from the running engine's own module path (`dev` for an unpublished
source checkout). The line is emitted only when a value is supplied, so records written before this
field existed, backfill proposals, and repair writes stay byte-identical to the four-field form.
`ai-conductor kpi` reports an unstamped record as `engine=unknown`, keeping unattributed ships visible.

`spec_hash` is SHA-256 over the trimmed plan bytes, a `0x00` separator, and the trimmed stories bytes.
Only trailing newline runs are trimmed; interior bytes are never modified and CRLF is deliberately not
normalized. Changing that computation is a breaking change to persisted identity.

`renderShippedRecordWithCost` appends a `## Cost` block after the closing fence
(`input`, `output`, `cache_read`, `cache_creation`, `cost_usd`, `dispatches`, `retries`, `halts`,
`unmetered`, and a `providers:` sub-block when non-empty). Appending is safe because the parser stops at
the closing `---`. Its dispatch ledger treats invoked `provider_attempt` events as authoritative,
deduplicates their matching successful `step_completed` events, and retains an unmatched completion
as a legacy fallback only when it carries provider evidence (token usage, a provider, or a model).
Provider-free step completions are not dispatches. The OTel dispatch counters use this same projection.
After each terminal step,
the engine emits a non-persisted `feature_cost_snapshot` projection carrying cumulative whole-feature,
per-step cost, and per-step token dimensions. `feature_usage_total` at closeout carries the resulting
whole-feature values to the same OTel `conductor.feature.cost` gauge, so the last successful snapshot,
the closeout gauge, and a shipped record produced from the same event ledger have the same `cost_usd`
value.

A separate `## Time` block follows, computed and rendered independently of Cost so a timing failure
never blocks either section. `state` is one of `measured`, `partial`, or `unavailable`. `measured`
carries `active_ms` (the union of all active step/group execution intervals), `provider_active_ms` (the
portion of active time actually spent inside a provider process), and `no_provider_active_ms`
(`active_ms - provider_active_ms`, engine/code time). `partial` carries `active_ms` only when active
time itself was trustworthy but provider or completeness evidence was not. When the rollup identifies
the downgrade route, `partial` also carries `reason`: `empty-active-union`,
`active-evidence-incomplete`, `open-executions:<ids>`, `provider-outside-active-union`, or
`provider-evidence-incomplete`; records shipped before the reason field existed simply omit that
line. `unavailable` carries no fields. Timing is derived from `.pipeline/events.jsonl` at ship time
and is never a fabricated zero — missing or incomplete evidence downgrades the state instead. Records
written before this section existed simply have no `## Time` block, and `ai-conductor kpi` reports those
as `time=unavailable`.

`ai-conductor shipped-record --slug <plan-stem> --pr <pr-url-or-local>` writes it; both flags are
required and re-running with identical content is a no-op. Its exit code cannot be used to detect
success — it exits 0 even when it wrote nothing. Recording a ship and verifying it landed is in
[shipped-record reconciliation](../runbooks/shipped-record-reconciliation.md#recovery).

The daemon never writes shipped records. A daemon-side write would land on the main checkout's base
branch, never be pushed, and wedge the fast-forward advance.

Backlog dedup reads records from the **base branch tree**, not the working tree, so an uncommitted
record is invisible by construction. Two passes run: stem match, then content-hash match against
`spec_hash` for a renamed spec. A malformed record still dedups by stem, just not by hash.

Reconciliation for a merged PR whose record is missing or wrong is in
[shipped-record reconciliation](../runbooks/shipped-record-reconciliation.md).

## Observability outputs

### `.pipeline/events.jsonl`

One JSON object per line: a `ConductorEvent` spread plus a writer-stamped ISO-8601 `ts`. Append-only —
no rotation, no truncation, no size cap. Path is `<pipelineDir>/events.jsonl` for an interactive run and
`<worktreePath>/.pipeline/events.jsonl` per feature under the daemon. Gitignored, never committed.

`ConductorEvent` is a discriminated union. Any member may carry an optional integer `child` (1–9)
naming a stacked feature's child; it is omitted when no child applies, and cost and time rollups ignore
it. Stacked builds also persist `child_started`, `child_closed` (with the closure `tip`), and
`child_switched`, each carrying the position and branch; `story_reowned` (`story`, `from`, `to`)
when a reseal changes a story's owner without moving a task; and the restack events
`restack_planned` (`opId`, `cause`, `children`), `restack_applied` (per child: `oldTip`, `newTip`,
`wouldInvalidate`, `parentOverlapPaths`, `adaptedPaths`, optional `owner`/`scope`/`reason`, and optional per-gate
`gateDecisions` of `gate`/`scope`/`reason`), `restack_conflict` (`commit`, `paths`), `restack_refused`
(`reason`, optional `detail`), `restack_recovered` (`opId`, `fromState`), `restack_resolution`
(`opId`, `child`, `action` of `recorded`, `consumed`, or `retired`, `tip`, optional `operator`), and
`restack_decision` (`child`, `action` of `recorded`, `applied`, or `stale`, `commit`, `paths`, optional
`operator`, optional `opId`). Routed repair adds
`remediation_routed` (`roundId`, `kind`, `items` of `findingId`/`owner`/`host`/`reason`),
`remediation_rerouted` (`roundId`, `from`, `to`, `evidence`), `routed_repair_phase` (`roundId`, `host`,
`phase`, `credit`, optional `reason` of `derived-already-complete`), `routing_rounds_stalled` (`rounds` of `roundId`/`readable`/`unsettledHosts`, `detail`,
`attempt`), `routing_round_superseded` (`roundId`, `disposition` of `superseded` with `supersededBy`, or
`leaf-return` with empty `findingIds`; `droppedHosts`, `findingIds`, `reason`, `operator`) when
`stack rounds --close` closes an audit round, and `child_revalidated` (`generation`, `closureSha`, `outcome` of `passed` or `fixed`). Stacked
publication adds `stack_member_published` and `stack_member_redrafted` (`child`, `pr`),
`stack_assembled` (`prs`), `stack_member_lifecycle` (`child`, `pr`, `state` of
`merged`/`closed`/`reverted`, de-duplicated by `eventId`), `stack_members_unreachable` (`child`,
`pr`), and `stack_tip_diverged` (`prs`); `finish_publication_transition` gains
`establish_child_prs` and `assemble_stack`. Each routing event carries an
`eventId` and `occurredAt`; the persister writes an `eventId` once and stamps `ts` from `occurredAt`. None appears for a
feature without children; `rebase_skipped_for_stack` remains in the union for older logs but is no
longer emitted. Any feature may persist `push_lease_refused` (`ref`, `expected`, `actual`) when an
engine force push finds the remote tip differs from the recorded pushed tip. Any feature may persist
`validator_residue_quarantined` (`source`, `paths`, `directory`) when a validation dispatch's new
untracked files are moved under `.pipeline/validator-residue/`. Any feature may persist
`ship_validator_fallback` (`step`, `provider`, `reason`) when a SHIP validator launches without
write protection, and `ship_validator_handoff` (`phase: captured` with `handoffId`, `step`,
`revision`, `transitions`, `additions`; or `phase: delivered` with `handoffId` and, for a routed
owner, `host` and `roundId`); see [validator write protection](steps.md#validator-write-protection).
`EventPersister` writes the event types marked
`persist: true` in `event-sinks.ts`; common persisted types include:

`land_gate_rejected`, `contained_live_checkout_drift`, `self_host_containment_verdict`, `self_host_boundary_fingerprint`, `containment_check_unresolved`,
`operator_rewind`, `decide_artifacts_pruned`,
`setup_repair`, `project_setup`,
`build_review_rubric_started`, `build_review_rubric_prompt`, `build_review_rubric_result`, `build_review_rubric_skipped`,
`build_review_review_scope`, `build_review_cache_hit`, `build_review_cache_discarded`, `build_review_rubric_infrastructure_failure`, `build_review_outer_verdict`,
`build_review_stale_aggregate`,
`build_review_disposition_version_invalidated`, `build_review_mechanical_allowance_exhausted`,
`remediation_adjudication_started`, `remediation_adjudication_completed`, `remediation_adjudication_failed`,
`remediation_case_reconciled`, `remediation_case_refuted`, `remediation_case_operator_resolved`, `as_built_finding_reconciled`,
`build_review_acceptance_carried`, `remediation_effect_reserved`, `remediation_effect_applied`,
`remediation_effect_failed`, `remediation_semantic_repeat_halt`,
`step_started`, `deprecated_step`, `step_completed`, `step_failed`, `step_refused`, `provider_discovery`, `provider_attempt`,
`provider_attempt_started`, `provider_stream_progress`, `provider_dead_turn`,
`scratch_cleanup_reclaimed`, `scratch_cleanup_retained`, `scratch_cleanup_failed`,
`provider_transcripts_captured`, `provider_transcripts_harvest_failed`, `provider_transcripts_retained`,
`provider_transcripts_pruned`, `provider_transcripts_evicted`, `provider_transcripts_retention_failed`,
`feature_usage_total`,
`provider_fallback`, `ship_validator_fallback`, `ship_validator_handoff`, `session_policy`, `step_retry`, `checkpoint_reached`, `recovery_needed`,
`gate_blocked`, `tier_skip`, `config_skip`, `navigation_back`, `rate_limit`, `provider_suppressed`, `session_reset`,
`credentials_park`, `operator_park_boundary`, `preemption_boundary`, `credentials_park_progress`,
`finish_publication_transition`, `finish_publication_blocked`, `finish_publication_disposition`,
`feature_complete`, `dashboard_refresh`, `protected_artifact_rebaseline`,
`protected_artifact_rebaseline_refused`, `auto_heal`, `remediation_sealed_artifact_redirect`,
`remediation_disposition_rejected`,
`verdict_freshness`, `build_review_repair_context`, `mode_skip`, `build_done_when_unverified`,
`done_when_citation_judged`, `done_when_citation_accepted`, `remediation_closure_judged`, `build_stall`, `build_stall_stale_citation`, `build_progress`,
`prd_audit_lap_recorded`, `build_command_settled`,
`step_in_flight`, `build_no_progress`, `build_active_stall`, `renderer_error`, `when_skip`, `parallel_started`, `parallel_completed`,
`parallel_failure`, `gate_verdict`, `test_suite_verification`, `build_member_evidence_reused`,
`build_member_evidence_recomputed`, `kickback`, `loop_halt`, `over_scope_decision`,
`halt_marker_write_failed`, `halt_record_written`, `halt_record_write_failed`, `halt_record_push_failed`,
`shipment_evidence_refused`, `step_status_write_refused`, `rebase_changed`, `rebase_gate_preserved`,
`rebase_gate_invalidated` (both with optional `owner`, `scope`, and `reason`; see
[post-rebase gate invalidation](../guides/running-the-daemon.md#post-rebase-gate-invalidation-on-resume)), `rebase_merge_audit`, `rebase_conflict_halt`, `unattributed_progress`, `build_uncommitted_work`,
`attribution_divergence`, `acceptance_red`, `step_inapplicable`, `step_inapplicable_ignored`,
`step_inapplicable_refused`, `rebase_citation_residue`, `rebase_supersession_verdict`,
`session_command_refused`, `github_bypass_attempt`, `github_bypass_result`, `github_possible_bypass`, and
`session_event_delivery_diagnostic`.

#### Managed-session occurrence events

A dispatched provider session is a separate process and cannot reach the engine's emitter. The engine
gives each managed child a per-dispatch producer directory; the child appends bounded records there,
and the engine's event tail projects them onto the ordinary spine. Each event carries `eventId`,
`sourceTime`, `dispatchId`, `provider`, and `scope` (`{kind: 'feature', featureSlug}` or
`{kind: 'project'}`). All five render to the terminal and daemon log and persist to this file.

| Event | Records | Extra field |
| --- | --- | --- |
| `session_command_refused` | The [daemon-session guard](cli.md#daemon-session-refusal) refused an `ai-conductor` command | `subcommand` (bounded; `unknown` for unrecognized text) |
| `github_bypass_attempt` | A PATH-resolved `gh` call classified as mutating, observed before it ran | `operation` |
| `github_bypass_result` | The local exit of that call | `attemptId`, `outcome`: `cli-succeeded`, `cli-failed`, or `unknown` |
| `github_possible_bypass` | A `gh` call that could not be classified read-only (extensions, aliases, GraphQL, `--input` payloads, unknown forms) | `operation` |
| `session_event_delivery_diagnostic` | A producer record that could not be delivered | `code`: `producer-path-invalid`, `record-too-large`, or `write-failed` |

These are observations, not proof. `cli-succeeded` is a local exit status; the daemon log line says
`remote outcome unverified`. Coverage is limited to `gh` resolved through the session's `PATH`: an
absolute binary path, a replaced `PATH`, a custom HTTP or SDK client, or a separate MCP transport is not
observed. A managed session's `step_completed` carries `managedGhObservationCoverage` (`boundary:
managed-path-resolved-gh`, `completeness: unknown`; absent for unmanaged steps) so that an empty event
set is never read as "no GitHub write happened".

The `gh` observer is a wrapper the engine places first on the managed child's `PATH`; it forwards to
the real `gh` resolved from the inherited `PATH`. If no executable `gh` resolves, or the wrapper
cannot be written, the candidate fails provider setup with capability `managed-gh-observation` and
the recovery action names both fixes. Operator shells and other engine subprocesses are unaffected.

`rebase_merge_audit` records a flattened replay of a merge-bearing feature branch or stacked child range: the shas of
flattened merges, the shas of dropped ancestry-only merges, and the count of side-lineage commits not
replayed individually. When a flattened merge blocks the replay, `rebase_conflict_halt` carries an
optional `mergeAudit` field naming that merge, its parents, its flattened sha, and the conflicting
paths. See [merge-bearing feature branches](../guides/running-the-daemon.md#merge-bearing-feature-branches).

`build_done_when_unverified` records a BUILD that completed after its one review pass with `[test]`
checks still closed as unverified; `checks` lists each `taskId` and `check`. The spent pass is stored
in `.pipeline/engine-state.json` under `unverifiedDoneWhenNudges`, keyed by the run start stamp plus the
summed `cumulative` kickback count from `kickback-ledger.json`, so a restart does not grant a second pass
but each kickback back into BUILD starts a new lap with its own pass. See [per-task evidence](../explanation/gates.md#per-task-done-when-evidence).

`done_when_citation_judged` records one BUILD-boundary citation judgement; `citations` lists each
`taskId` and one-based `check` with either its `verdict` (`asserts` or `does-not-assert`) or, when the
judge could not run, `unavailable` naming the cause. `done_when_citation_accepted` records an
[operator acceptance](cli.md#ai-conductor-done-when) with `taskId`, `check`, and `reason`. Both
persist here only; neither renders to the terminal.

`remediation_closure_judged` records one BUILD-boundary
[remediation closure judgement](../explanation/gates.md#remediation-closure-judgement): `outcome`
(`judged` or `unjudged`), `attempts`, and `candidates`, each with `taskId`, `verdict` (`resolved`,
`persists`, `partial`, or `unjudged`), `rationale`, and `disposition` (`reopened`, `left-closed`, or
`bound-exhausted`). It persists here only and does not render to the terminal.

`rebase_supersession_verdict` records a successful mergeable-sweep test-only judgement: its choice,
rationale, and declared superseded replay SHAs. `rebase_citation_residue` records the corresponding
preservation-guard excusals. Both persist in the affected feature worktree's event ledger; neither
is emitted by a finish-time or re-kick rebase, where supersession judgement is unavailable.

`provider_discovery` records the installed built-in provider ids and every missing built-in id with one
of four reasons: `not-found`, `not-executable`, `version-failed`, or `timeout`. It is emitted once when a
provider-dispatching command boots; non-dispatching commands do not run discovery.

`step_retry` and `step_failed` carry an optional `providerExit` object when the failed provider
attempt exited without a classifiable result (not a missing binary, auth, rate-limit,
model-unavailable, or unresolved-command failure). This includes parallel group members. Its
fields, all optional, are `processErrorCode` (`EACCES`, `EAGAIN`, `ENOENT`, `EPERM`, or `UNKNOWN`),
`exitCode` (non-negative integer; omitted for a signal termination), `signal` (`SIGABRT`,
`SIGALRM`, `SIGHUP`, `SIGINT`, `SIGKILL`, `SIGPIPE`, `SIGQUIT`, `SIGTERM`, or `UNKNOWN`),
`stdoutBytes`, and `stderrBytes`. No raw output is retained.

`rate_limit` records the bounded wait and, for usage exhaustion, the provider and retry deadline.
The serial loop and each validation-group member emit one event per wait.
The daemon also writes `provider_suppressed` to its own event ledger. On restart it restores only a
still-valid bounded suppression, so later feature dispatches do not re-invoke the exhausted provider.

`contained_live_checkout_drift` and `self_host_containment_verdict` are the containment boundary's
closure events (`live-containment.ts`): the drift event names a concurrent operator's live-checkout
change once a dispatch is proven contained, and the verdict event records whether that proof
succeeded for each completed self-host dispatch. Both render to the terminal and daemon log and
persist to this file; see [`live_containment`](configuration.md#harness_self_host) and the
[live-boundary runbook](../runbooks/stalled-or-stuck-feature.md#live-boundary-violation-self-host-only).

`self_host_boundary_fingerprint` records the live-boundary fingerprint cost of each surface a
self-host dispatch walks: one `elapsedMs` and `fileCount` measurement per surface. Surfaces are
shared across the dispatch's provider candidates, so the first candidate's event carries `live
checkout` and its `provider state`; a later candidate emits an event only for a provider home not
yet walked, carrying only that `provider state`. It renders those measurements to the terminal and daemon log and persists to
this file; it does not change the boundary's exclusions or enforcement behavior.

`land_gate_rejected` records a failed `engineer land` attempt with its closed gate identifier,
bounded reason, project, worktree path, and optional source reference. The command writes it to the
target repository's `.pipeline/composer-events.jsonl` (a compose-loop-owned sibling ledger, per adr-2026-08-08 D2), rather than the disposable per-idea worktree ledger,
so rejection history remains available after that worktree is removed. The run report merges this ledger with `events.jsonl` by timestamp and renders per-gate counts and latest reasons.

`land_dependency_decided` records a successful intake land's dependency outcome: repository, source
reference, proposed, accepted, and declined targets, any `--skip-dependency-check` reason, and the
status of each post-commit link write. It goes to the same `.pipeline/composer-events.jsonl`.
`feature_artifacts_registered` records a successful land that changed the
[feature manifest](#feature-manifest): the slug and the `{ kind, path }` entries newly added relative to
the prior valid manifest. It goes to the same ledger; a write failure prints a warning and never fails
the land.
Composer run transitions go to the same ledger. `composer_run_started` records `compose worktree`
creating a run inside a launcher session (`slug`, `worktreePath`, `launchId`, `provider`, `actor`); the
launcher uses its `launchId` to find the run when the session exits. `composer_run_checkpointed` records a saved DECIDE
boundary (`slug`, `step`, `state` of `accepted` or `draft`, `published`, `provider`, `actor`).
`composer_run_resumed` records a resume (`provider`, `actor`, `ownership`, optional `previousProvider`
and `previousActor`). `composer_provider_switched` records a deliberate launcher switch (`step`,
`fromProvider`, `toProvider`, `actor`); it is distinct from step-level provider fallback and retry
escalation. `composer_run_handed_off` records a hand-off with its optional `prUrl`. None of these
render to the terminal.
`dependency_drift_swept` records each hourly `intake-loop` drift sweep per repository: `status`
(`swept` or `repository-indeterminate`) and the unlinked, stale, cycle, contradiction, and
indeterminate findings. It persists to `.pipeline/events.jsonl` under the directory where
`intake-loop` was started. Neither event renders to the terminal.

The remediation adjudication events are the durable lifecycle trace for post-join `build_review`
handling. They identify the lap, case, and effect where applicable; they persist only to
`.pipeline/events.jsonl`, not the daemon log, audit trail, or telemetry export.

`step_status_write_refused` records a non-fatal state invariant: a step already marked `skipped`
cannot be restaged as `stale`. It carries the status field, expected `skipped`, requested `stale`,
and the write intent. The conductor keeps the on-disk and in-memory value as `skipped` and continues
the run; operators can use this event to identify a caller that bypassed the normal skip-preserving
restage filter.

`gate_verdict` records `step`, `satisfied`, and an optional `reason`. The serial path emits it
after its gate check; a validation-group join emits it for each member that returned a passing
dispatch outcome and received a computed verdict, including an accepted-risk-adjusted `prd_audit`
result. The ledger is historical observability, not the authority to resume: the engine still
recomputes the on-disk gate evidence before it admits a step.

`gate_verdict` and conductor-emitted `kickback` events carry an optional `tier`: the run's
complexity tier when one is resolved. A `kickback` from `rebase` never carries one. The tier feeds
the `tier` label on the gate counters; see [`otel`](configuration.md#otel).

`build_review_disposition_accepted` and `build_review_disposition_refused` are declared `persist:
false` deliberately: they are written by the external build-review CLI to its own pipeline-owned
ledger and tailed onto the live bus, so re-persisting them here would duplicate the same occurrence.

The BUILD-member settle events carry only a member, decision, and closed basis classification:
`build_member_evidence_reused` is `reuse` with `fingerprint-match`;
`build_member_evidence_recomputed` is `recompute` with `recorded-head-versus-current-head`,
`fingerprint-mismatch`, or `fresh-evidence-required`. They make reuse observable without becoming a
second validity authority; the BUILD group join still decides round satisfaction.

`test_suite_verification` records the resolved verification mode and, when applicable, the closed
drift-budget verdict. A scoped evaluation that has no test selectors records the explicit
`scoped-empty-selection-aggregate` basis, proving the aggregate verifier ran rather than a silent
empty scoped command. Older records without these additive fields remain parseable.

A `build` step's `step_completed` event carries two build-only witnesses, `treeBefore`/`treeAfter`
(absent on every other step and on events from an older engine). Both the daemon-log renderer and
the interactive renderer use them to annotate the line with the tree movement observed for that
step — `(tree abc1234..def5678)` when it moved, `(tree abc1234 unchanged)` when it did not, or
`(tree unknown)` when the hash could not be determined. This is a rendering-only annotation of the
same witness pair persisted in `.pipeline/build-outcome.json`; the two fields do not report the
separate HEAD-commit witness (`adr-2026-07-23-commit-movement-liveness-floor`), which can legitimately
disagree on the same turn (an empty commit moves HEAD without moving the tree).

`provider_attempt_started` records a provider candidate entering invocation for a step, before its
`provider_attempt` outcome exists. It carries `step`, `provider` (`{ kind: 'known', id }` or
`{ kind: 'unknown' }`), optional `model`, and optional `executionContext`. One event is emitted per
candidate and per model-fallback rung. Emission is fire-and-forget and never delays or fails the
invocation. The event is rendered and persisted but not exported to OpenTelemetry.

`provider_dead_turn` records a supervised provider invocation that was silent and CPU-idle. It
carries `step`, `provider`, `attemptId`, and `action` (`warn` | `end_attempt` | `unavailable`). It
also carries `idleMinutes`, `cpuSeconds` (cumulative process-tree CPU), and optional `lastOutputAt`.
An `unavailable` event means CPU could not be measured; its minute and second values are zero. The
event is rendered to the daemon log and persisted, but is not audited or sent to OpenTelemetry. See
[`provider_dead_turn`](configuration.md#provider_dead_turn).

`session_policy` records when the fail-closed `supportsSessionResume` capability seam suppresses a
would-be session resume. All built-in providers declare the capability false, so this is diagnostic
evidence of a prevented resume rather than a path to a later resumed invocation. It is emitted by the
same session-capability contract described in
[Per-step session capability contract](../explanation/architecture.md#per-step-session-capability-contract).

Halt occurrences are consumed by `cost-rollup.halts`, the shipped record's `## Cost` block,
`ai-conductor kpi`, and the engineer-loop signal assembler. `ai-conductor inline --report` renders
kickback tables but not halt tables.

> **Known limitation.** The other 24 event types — including `gate_verdict`, `loop_converged`,
> `auto_park`, `zero_work_product`, `unattributed_dispatch`, `halt_cleared`, and every
> remaining `rebase_*` variant not listed above — are emitted for real but never persisted, because
> the emitter dispatches only to handlers registered for that exact type. `loop_halt`,
> `halt_marker_write_failed`, and `rebase_conflict_halt` are persisted, so `cost-rollup.halts`,
> shipped records' `## Cost` blocks, `ai-conductor kpi`, and the engineer-loop signal assembler can
> consume real halt occurrences. `.pipeline/HALT` remains the durable park signal and the daemon
> log remains a useful immediate diagnostic. `kickback` is likewise persisted, and `--report`
> renders kickback tables but not halt tables. The mergeable sweep's `ci_failed` and
> `shipped_pr_readiness` events persist to `.daemon/events.jsonl`.

`build_progress` events carry an additional `tickReason` (`task-delta` | `head-moved` |
`heartbeat`) and an explicit `headMoved` boolean, letting a reader distinguish "HEAD did not
move" from the older heartbeat ticks that hard-coded an absent `commitCount`.

`build_progress` and `build_no_progress` events carry an `activity` classification: `quiet`,
`active-committing`, or `active-not-committing`. `build_active_stall` records an active build that
reached `build_progress.active_stall_minutes` without task or HEAD movement: `minutes`,
`resolved`, `total`, optional `lastCommitAt`/`lastActivityAt`, and the configured `action`
(`warn` | `end_attempt`). A `build_stall` event with reason `active_stall` records an attempt the
`end_attempt` policy ended. See [`build_progress`](configuration.md#build_progress).

`prd_audit_lap_recorded` summarizes a changed lap in `.pipeline/prd-audit-history.json`
([verdict and evidence artifacts](#verdict-and-evidence-artifacts)): `step` (`prd_audit`), `attemptId`,
`lap` (ordinal), `cause` (`verdict` for a new lap, `disposition` for a re-recorded verdict, `repair` for
an admitted repair), `findings`, `byGrade` (`FIXABLE`, `PLAN_GAP`, `OVER_SCOPE`), and `byDisposition`
(`none`, `record`, `accept`, `refuse`). Finding detail stays in the history file. The daemon log
renders it as `PRD audit lap <n> recorded (<cause>)`. It is not written to the audit trail.

`build_command_settled` records one [BUILD command](configuration.md#build-commands) result: `name`,
`outcome` (`unchanged`, `committed`, or `failed`), `revision` (the commit SHA, when `committed`), and
`reason` and `retained` (whether the writer guard stayed in place, when `failed`). A stacked BUILD
region stamps its active `child`. BUILD also emits a `failed` record for a retained guard it finds at
the pre-check point. The daemon log renders it as
`BUILD command <name>: <outcome> (<12-char revision>) — <reason>`. Persisted and rendered only; not
written to the audit trail or exported to OpenTelemetry.

`prd_policy_finding_observed` records one current outside-visible `OVER_SCOPE` finding observed by
[explicit policy routing](../explanation/gates.md#explicit-policy-decisions): `findingId` (stable case
identity for a no-owner finding, canonical criterion evidence otherwise), `criterion`, `outcome`
(`pending`, `manual-accept`, `manual-refuse`, `policy-accept`, or `policy-refuse`), and optional
`decisionId`. `--report` aggregates it as PRD Policy Coverage. Persisted only; not rendered, audited,
or exported to OpenTelemetry.

`build_stall_stale_citation` records a child BUILD stall question that cites only a case resolved
in, or owned by, another child's case store: `caseId`, `stalledChild`, `ownerChild`, `state`
(`resolved` | `foreign`), `resolvedTasks`, and `attempt`. `attempt` counts the uninterrupted run
of prior events with the same case, child, and resolved-task count in `.pipeline/events.jsonl`, so
a daemon re-kick keeps the count. It is also written to the audit trail. See
[stale case citation](../runbooks/stalled-or-stuck-feature.md#stale-case-citation).

`step_in_flight` records a running non-build step: `step`, `elapsedMs` since the step started, and
optional `featureSlug`. Its cadence is `build_progress.heartbeat_minutes`.

`pipeline_tail_diagnostic` records a recoverable tailing problem in `events.jsonl`. Its `reason`
is `malformed-line` when a completed source-ledger line cannot be parsed, `unadmitted-type` when a
parsed line's `type` is not on the admitted list, or `poll-failed` when a background read fails; it
includes the relative source-ledger `path` and, for a skipped line, its byte `byteOffset`. The event is rendered and persisted, but is not audited or sent to OTel.
It never includes the corrupt line's contents or an exception message.

#### `daemon_maintenance_phase`

Persisted to `.daemon/events.jsonl` only; not rendered, audited, or exported to OpenTelemetry. One
event per occurrence of a [daemon maintenance](../guides/running-the-daemon.md#dispatch-first-maintenance)
phase.

| Field | Value |
|---|---|
| `phase` | `startup-refresh`, `first-claim`, `rekick`, `startup-dashboard`, `halt-pr-reconcile`, `parked-reconcile`, `provider-scratch`, `mergeable-sweep`, or `repair` |
| `durationMs` | Wall-clock duration of the phase |
| `outcome` | `completed` or `failed` for every phase; `skipped-unchanged` is `parked-reconcile` only and `deferred` is `repair` only |
| `prUrl`, `slug` | `repair` only; `prUrl` is required and `slug` is optional |
| `summary` | `parked-reconcile` only, optional: `reconciled`, `deferred`, `orphaned`, `parked`, `refused`, `skipped` counts |

#### Executor engine events

Emitted by the supervisor for [child executors](configuration.md#daemon-feature-executors). Persisted to
`.daemon/events.jsonl` and rendered to the daemon log; not audited or exported to OpenTelemetry.

| Event | Fields |
|---|---|
| `feature_dispatch_started` | Adds optional `engineVersionId` (the build pinned at claim; absent in older ledgers) and `pinFallbackReason` (why the supervisor build was used instead of `dist`) |
| `executor_started` | `slug`, `engineVersionId`, `protocolVersion`, `supervisorEngineVersionId` |
| `executor_protocol_mismatch` | `slug`, `engineVersionId`, `expectedProtocolVersion`, optional `actualProtocolVersion`, `reason`, `restartRequested` (the supervisor drains for restart) |

### `.pipeline/pipeline-events.jsonl`

A sibling ledger for events written outside the engine process. One JSON `ConductorEvent` per
line. `CloseoutEventTail` admits only these types (`ADMITTED_EXTERNAL_PIPELINE_EVENT_TYPES` in
`src/conductor/src/engine/closeout-events.ts`):

- `build_review_disposition_accepted`
- `build_review_reduced_coverage_accepted`
- `build_review_disposition_refused`
- `build_review_outer_verdict`
- `github_operation_failed` — appended by the `github-operation` subcommand when a guarded GitHub
  operation runs and fails. Carries `operation`, `target`, and `error`. `error` is bounded before
  it is written: request payload strings become `«payload»`, a leading `Command failed:` line is
  dropped, and the text is capped at 1000 characters. A ledger write failure never changes the
  operation's own result.
- `kickback_budget_adjustment_authorized` — appended at most once per `adjustmentId`, under a
  writer lease.

Append-only, gitignored, never committed.

When a `build` step is running under the engine, `CloseoutEventTail` tails this file incrementally
(skipping partial trailing lines) and re-emits each admitted complete record onto the live bus
exactly once; a `kickback_budget_adjustment_authorized` already present in `events.jsonl` is not
re-emitted. A malformed or unadmitted complete line is consumed once so later valid records remain
observable; the tail emits one `pipeline_tail_diagnostic` instead of replaying or exposing the line.
`readMergedFeatureEvents` (used by [`ai-conductor build-tail`](cli.md#ai-conductor-build-tail))
merges this ledger with `events.jsonl` by `ts`.

### `.pipeline/audit-trail/events.jsonl`

A separate ledger with a different shape. Do not confuse it with the run event log.

```ts
type AuditRecord = {
  origin: StepName | 'operator'; phase?: Phase; event: string; reason?: string;
  cause?: string; attempt?: number; at: number; kickback_outcome?: string;
  paths?: { path: string; priorFingerprint: string; newFingerprint: string }[];
  condition?: string; path?: string; fromCommit?: string; toCommit?: string;
};
```

`at` is epoch milliseconds, not the ISO `ts` used by `events.jsonl`, and `event` is a derived string,
not a raw event type. `phase` is omitted for an `operator`-origin record — an interactive reseal runs
outside any step's phase. It subscribes to fifteen source events (`gate_verdict`, `step_retry`,
`kickback`, `loop_halt`, `step_completed`, `halt_cleared`, `protected_artifact_reseal`,
`protected_artifact_reseal_refused`, `halt_marker_write_failed`, `halt_record_written`,
`halt_record_write_failed`, `halt_record_push_failed`, `shipment_evidence_refused`,
`remediation_sealed_artifact_redirect`, `verdict_freshness`) and emits fourteen strings (`gate_pass`,
`gate_fail`, `retry`, `kickback`, `intervention`, `halt_cleared`, `reseal`, `reseal_refused`,
`halt_marker_write_failed`, `halt_record_written`, `halt_record_write_failed`,
`halt_record_push_failed`, `shipment_evidence_refused`, `verdict_freshness`). `remediation_sealed_artifact_redirect` is
subscribed but intentionally emits no audit record. A write failure drops a
`WRITE-FAILED` marker beside it and, for
[`ai-conductor reseal`](cli.md#ai-conductor-reseal) specifically, fails the reseal itself — its writer is
constructed fail-closed, unlike every step-attributed writer, because a reseal whose audit record was
lost must not be treated as complete. No TypeScript reader exists.

### Daemon logs

Active log at `<repo>/.daemon/daemon.log`, rotated to `daemon.log.1`. Each line is
`<ISO-8601 timestamp> <line>`; timestamps appear only in the file, not on the live tmux console.

Rotation has a 1 MB cap applied **only at open time**, so a long-running daemon never rotates mid-run.

The log carries every daemon `log()` line, rendered inner-loop events, `console.warn` and
`console.error` tee'd with `[warn]`/`[error]` prefixes and ANSI stripped, and the startup dashboard
snapshot — which deliberately omits the PROCESSED group the console version shows with `--completed`.

#### Line shapes

Every daemon line carries the `[daemon]` prefix. A line a feature owns carries its slug tag
immediately after, with no space between the two:

| Owner | Shape |
| --- | --- |
| The daemon itself — discovery, sweeps, lock, restart | `[daemon] <message>` |
| One feature run — lifecycle records, rendered loop events, provider warnings, subprocess diagnostics | `[daemon][<slug>] <message>` |

The slug is bounded to 24 display characters: a longer one is cut to 23 and closed with `…`. A
multi-line message is split first, so every physical line gets its own prefix, tag, and timestamp
rather than only the first.

The message body after the prefix and tag has one shape:

| Part | Shape |
| --- | --- |
| First line | Leading whitespace stripped; a rendered loop event adds its depth marker first |
| Depth marker | Depth 0: none. Depth 1: `· `. Depth 2: `·   ` |
| Continuation line | Same depth marker, then `│ ` and the original content unchanged; a blank line becomes `│` |
| Trailing newline | Dropped |

Each rendered event type has one fixed depth, declared in `DAEMON_EVENT_DEPTH`
(`src/conductor/src/engine/daemon-line-shape.ts`). Daemon lines, feature lines, and the
`[warn]`/`[error]` console tee use depth 0.

Feature-owned tagging is attribution, not routing — both shapes land in the same file and on the same
console. Untagged lines are the ones emitted directly on the daemon-wide bus; an event forwarded from a
feature's own bus renders once, tagged.

### Review-history admission

The review-admission ref commits the prior inputs for `prd_audit` and `architecture_review_as_built`. Missing, corrupt, changed, or over-limit historical context halts rather than being recreated. Restore the named artifact when possible. An operator may authorize the exact scoped `review-history restart` command emitted by the halt only for discarded historical context; admission authority, ledger budgets, pending repairs, open route records, and pending findings are preserved and block restart.

Lifecycle transitions are deduplicated per slug across both sinks: a repeated `▶ start` or an `■ done`
repeating the recorded outcome is dropped, and `↻ resume` always prints with `(was: <status>)`
appended. A line counts as a transition only when the glyph opens the message, behind at most a
bracketed tag and ANSI codes — so a line that merely quotes another feature's lifecycle text cannot
suppress that feature's real transition.

Read it with `ai-conductor daemon logs`; flags are in [cli](cli.md).

> **Known limitation.** `daemon.log.1` is produced by rotation but no CLI path ever opens it — both the
> tail and follow primitives only open the active log. Rotated history is reachable only by reading the
> file directly. Tracked in [#1008](https://github.com/jstoup111/ai-conductor/issues/1008).

### `ai-conductor kpi`

**Input:** `<cwd>/.docs/shipped/*.md` and nothing else. It re-parses the committed `## Cost` and
`## Time` markdown blocks with regexes; it does not read `events.jsonl`, `.pipeline/`, or `otel.jsonl`.

**Parsed fields** (`KpiCostFields`): `input`, `output`, `cacheRead`, `cacheCreation`, `costUsd`,
`dispatches`, `retries`, `halts`, `unmeteredCount`, `unmeteredDurationMs`, and
`costUnmetered` (from the top-level `cost_unmetered` field). Each `providers:` entry is also
parsed with its input, output, cache, cost, dispatch, and `cost_unmetered` fields.

**Parsed timing fields** (`KpiTimeFields`, mirrors `TimingRollup`): `state` (`measured`, `partial`, or
`unavailable`), plus `activeMs`, `providerActiveMs`, and `noProviderActiveMs` when present. Parsing is
independent of Cost. A `partial` block also parses its optional `reason` downgrade route; records
shipped before the reason field existed simply omit it. A missing, malformed, or absent `## Time`
block never affects Cost output and is reported as `state: unavailable`.

**Output:** a plain-text report on stdout. No file, no JSON. Per feature it prints `input`, `output`,
`tokens` (their sum), cache fields, dispatch fields, `duration_ms`, and `cost_usd`, suffixed
`[PARTIAL — unmetered dispatches present]` when any dispatch went unmetered or
`[COST-PARTIAL — cost-unmetered dispatches present]` when tokens are metered but cost is unknown.
Each provider prints its input, output, tokens, cost, `cost_unmetered`, and dispatch count; a
provider with cost-unmetered dispatches prints `cost_usd=unavailable`. A record with no parsable
`## Cost` block prints `no Cost data available (skipped)`. The aggregate line prints the counted
feature count, total tokens with an input/output breakdown, and total `cost_usd` to four decimal
places; **features with any unmetered dispatch are excluded from the aggregate**, while
cost-unmetered features still contribute tokens but not cost. If no feature has metered cost, the
aggregate cost is `unavailable`. An empty or missing directory prints `No shipped features yet —
.docs/shipped/ is empty or does not exist.`

Each feature row also appends a `time=` suffix: `time=measured active_ms=<n> provider_active_ms=<n>
no_provider_active_ms=<n>` when measured, `time=partial` (with `active_ms=<n>` when active time alone
was trustworthy and `reason=<route>` when the downgrade route is known), or `time=unavailable`.
The aggregate line adds `timing measured=<n> partial=<n> unavailable=<n>` counts, plus
`avg_active_ms`, `avg_provider_active_ms`, and
`avg_no_provider_active_ms` averaged only over `measured` features — partial and unavailable rows
never contribute to or fabricate an average.

The command takes zero flags — anything after `kpi` is ignored — and always exits 0.
