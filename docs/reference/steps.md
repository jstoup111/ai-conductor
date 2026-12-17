---
title: Steps
parent: Reference
nav_order: 8
---

# Steps

The complete step vocabulary the engine executes: names, order, phase, enforcement, skip rules,
artifacts, and the skill each step dispatches. These names are what `ai-conductor inline --from <step>` accepts.

There are 24 step names: 20 sequential steps in `ALL_STEPS` and 4 out-of-band steps in
`OUT_OF_BAND_STEPS`. `validation` and `build_verification` are step *groups* wrapping existing steps,
not steps themselves — neither can be passed to `--from`.

Tables on this page are source-ordered (the order of `ALL_STEPS`), not alphabetized. The order of that
array *is* the flow.

## Enforcement levels

Enforcement is a property of the engine's step definition, not of the skill's frontmatter. It decides
whether the step can be skipped and whether it can be disabled by config.

| Level | Can be skipped | Can be config-disabled | Used by |
| --- | --- | --- | --- |
| `advisory` | Yes | Yes | `memory`, `explore`, `complexity`, `architecture_diagram`, and all four out-of-band steps |
| `gating` | No | Only with `configDisableAllowed` | `prd`, `architecture_review`, `stories`, `conflict_check`, `plan`, `coherence_check`, `plan_review`, `acceptance_specs`, `build_review`, `test_suite`, `manual_test`, `prd_audit`, `architecture_review_as_built`, `finish` |
| `structural` | No | Never — the flag is ignored entirely | `worktree`, `build`, `rebase` |
| `mechanical` | — | — | Nothing. The level is declared in the type union but no step definition uses it. |

Skippability is exactly `enforcement !== 'gating'`. Tier and track skips (below) are a separate
mechanism and apply to gating steps too. For what a gate *is* and why it fails closed, see
[gates](../explanation/gates.md).

## Sequential steps

The 21 steps of `ALL_STEPS`, in execution order. "Skips" lists tier and track exclusions; see
[Tier skips](#tier-skips) and [Track skips](#track-skips).

| # | Step | Phase | Enforcement | Prerequisites | Skips | Dispatches |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | `worktree` | SETUP | structural | — | — | `/conduct worktree` |
| 1 | `memory` | UNDERSTAND | advisory | — | — | `/memory` |
| 2 | `explore` | DECIDE | advisory | — | — | `/explore` |
| 3 | `complexity` | DECIDE | advisory | `explore` | — | `/conduct complexity` |
| 4 | `prd` | DECIDE | gating | `explore` | track `technical` | `/prd` |
| 5 | `architecture_diagram` | DECIDE | advisory | `complexity` | tier S | `/architecture-diagram` |
| 6 | `architecture_review` | DECIDE | gating | `architecture_diagram` | tier S | `/architecture-review` |
| 7 | `stories` | DECIDE | gating | `architecture_review` | — | `/stories` |
| 8 | `conflict_check` | DECIDE | gating | `stories` | tier S | `/conflict-check` |
| 9 | `plan` | DECIDE | gating | `conflict_check` | — | `/plan` |
| 10 | `coherence_check` | DECIDE | gating | `plan` | tier S | `/coherence-check` |
| 11 | `plan_review` | DECIDE | gating | `coherence_check` | tier S | `/plan-review`, through an engine-owned read-only reviewer session |
| 12 | `acceptance_specs` | BUILD | gating | `plan` | tier S | `/writing-system-tests` |
| 13 | `build` | BUILD | structural | `plan` | — | `/pipeline` |
| 14 | `test_suite` | BUILD | gating | `build` | — | engine-native |
| 15 | `build_review` | BUILD | gating | `test_suite` | — | engine-native |
| 16 | `manual_test` | SHIP | gating | `test_suite` | tier S | `/manual-test` |
| 17 | `prd_audit` | SHIP | gating | `manual_test` | — (runs at every tier and on both tracks; trivially passes when a feature has no acceptance criteria to grade) | `/prd-audit` |
| 18 | `architecture_review_as_built` | SHIP | gating | `prd_audit` | — (runs at every tier; individual checks are conditional on tier and artifact presence, see [gates](../explanation/gates.md#the-as-built-architecture-reviews-checks-and-verdict)) | `/architecture-review --as-built` |
| 19 | `rebase` | SHIP | structural | `architecture_review_as_built` | — | native; `/rebase` only on conflict |
| 20 | `finish` | SHIP | gating | `rebase` | — | `/finish` |

Per phase: SETUP 1, UNDERSTAND 1, DECIDE 10, BUILD 4, SHIP 5.

`plan_review` is skipped for landed specs. When a daemon run reaches it without an operator grant and
this feature's `.docs/plan-review/<plan-stem>.md` is absent, the engine records the step `skipped` and
writes `landed-before-plan-review` under `step_reasons` in `conduct-state.json` instead of authoring a
review. This is the normal path for a composer-landed spec: land verifies the record in the authoring
worktree but never commits it.

`test_suite` is the sole engine-native BUILD verifier. Static wiring reachability is retired.
`build_review` runs the default-on `implementationQuality` rubric plus any enabled `testQuality`,
`security`, or custom rubric. For `testQuality`, the engine freezes the base/HEAD
source and active feature artifacts, then derives established test regions and concrete uncertain
candidates from changed declarations, current-feature-owned `Covers` bindings introduced or updated
after the review base, and relevant shared setup or helper evidence. An unchanged bare marker remains
owned by the feature that landed it; a coincidentally matching active-plan ordinal cannot make it
current authority. Only a `Covers` marker in a real comment binds; `Covers:` text inside a string or
template literal is test data, not a marker. Test paths use `.test.` or `.spec.` filenames and `test`, `tests`, `__tests__`, or `spec` trees; a changed file with a well-formed `Covers:` reference is also analyzed wherever it lives. The engine does not make every title in a changed marked file a review target. A candidate's
file can be selected for conservative counterfactual execution without making unchanged sibling tests
quality targets.

When `testQuality` is enabled, a changed test declaration with no resolving `Covers` reference whose
introduced marker carries a token matching none of `task:<id>`, `S<story>.<n>`, or `FR-<n>` is not
reviewed. `build_review` fails before dispatch, and the conductor routes it to BUILD as a
`build_review` kickback naming the file, line, and token. This route never charges the
mechanical-fault allowance and halts `needs-human` once the kickback cap is spent.

Enabled `testQuality` with no established targets or concrete candidates is a valid empty-scope PASS: it does
not dispatch its reviewer or counterfactual preflight. Enabled `security` and `implementationQuality` rubrics still review the diff
and participate in the joined verdict. This preserves production-only refactors and pure
moves/renames as non-coverage work; the aggregate suite and CI remain responsible for broad regression
execution. An admitted non-convention marker file that cannot be reviewed is named with its reason on the persisted `build_review_scope_summary` event. For each concrete candidate, the normal reviewer returns one source-bound scope resolution:
`resolved`, `out-of-scope`, or `indeterminate`. An indeterminate candidate preserves any otherwise valid
findings but creates a derived `scope-incomplete` fault. It follows the existing bounded mechanical-fault
and explicit reduced-coverage recovery path rather than inventing a test-insensitive finding or silently
passing. See [stalled or stuck feature](../runbooks/stalled-or-stuck-feature.md#build_review-has-a-scope-incomplete-candidate).

### Retiring a step safely

Step retirement has two phases: first remove the step's machinery while retaining its name as a
deprecated no-op; only in a later, separate change may the name be deleted, after no live state or
consumer configuration can reference it. This preserves in-flight `conduct-state.json`, configured
step keys, historical artifacts, and downstream prerequisites while operators receive an observable
deprecation notice. See `adr-2026-08-11-deprecated-no-op-step-retirement`.

Two steps are checkpoints (`isCheckpoint: true`) — the engine pauses for the operator after them in
default and interactive mode: `build` and `manual_test`.

`build` is the first `loopGate` step, which makes index 14 the boundary between the front (DECIDE-ish,
one-way) region and the gate loop. Everything from `build` to `finish` is a loop gate and can be
re-entered when a downstream gate kicks back. The kickback targets — the steps a blocking gate can send
work back to — are `prd`, `architecture_review`, `stories`, and `plan`.

## Repository-local self-host tail

This repository adds two configured SHIP gates without changing the static `ALL_STEPS` index:
`rebase → maintain-documentation → release-disposition → finish`. `release-disposition` is gating,
writes the authoritative structured metadata inside its project-owned region on the retained SHIP
draft PR, and records only its completion evidence in `.pipeline/release-disposition-pass`. The later
`finish` step preserves every project-owned region while supplying the reader-facing PR body.

Each region is owned by one configured custom SHIP step and carries opaque body bytes. The engine
prepares a missing region before its owner runs, captures the owner's non-empty result after success,
and restores captured regions after PR-body authoring. See the
[template-region contract](configuration.md#pull-request-template-regions).

Before FINISH begins publication, it also checks every configured custom step that occurs earlier in
the resolved flow and declares both `enforcement: gating` and a `completion_artifact`. Each such step
must be `done` and have a fresh regular-file marker for the current run. A blocked publication names
all unsatisfied custom step keys; advisory and structural custom steps, steps without a completion
marker, and steps after FINISH are not FINISH publication prerequisites.

Both configured gates read the **retained SHIP PR**, which the engine adopts at SHIP-phase entry. If
that PR is a reused `needs-remediation` halt placeholder, the engine makes it presentable whenever
that identity is resolved — at adoption, at the pre-finish snapshot, or at the finish-time
restore — so a SHIP step scheduled ahead of `finish` never reads a remediation placeholder. A
lighter clear also runs once at the start of every dispatch, regardless of phase, so a resumed
`BUILD` step is not left holding the placeholder either. The draft→ready flip remains finish-only.
See [running the daemon](../guides/running-the-daemon.md#a-reused-halt-pr-is-made-presentable-at-resolution-and-at-the-dispatch-boundary-not-only-at-finish).

## Out-of-band steps

These have full step definitions and are dispatchable, but hold no slot in the sequential loop.
`--from` cannot start at them; the engine invokes them itself when a condition fires.

| Step | Phase | Enforcement | Prerequisites | Dispatches | When it runs |
| --- | --- | --- | --- | --- | --- |
| `bootstrap` | UNDERSTAND | advisory | — | `/bootstrap` | Prelude, before the loop |
| `assess` | UNDERSTAND | advisory | — | `/assess` | Prelude; short-circuited when `bootstrap_mode` is `new` |
| `remediate` | SHIP | advisory | `prd_audit` | `/remediate` | When a SHIP gate blocks (a `prd_audit` `FIXABLE` grade or the as-built review's `BLOCKED` verdict), or on a build stall |
| `attribution_verify` | SHIP | advisory | — | engine-native | Out-of-band commit-attribution audit |

They exist as definitions because `getStepDefinition` throws `Unknown step: <name>` without one, and
the daemon turns that throw into a `.pipeline/HALT`. Config-declared custom steps resolve from a third
table that `buildStepRegistry` populates, consulted after these two — see
[configuration](configuration.md#custom-step-registry-contract).

## The validation group

`validation` is a `StepGroup` over three members already present in `ALL_STEPS`, in this order:
`manual_test`, `prd_audit`, `architecture_review_as_built`. It does not remove, replace, or reorder
them, and it does not change their state keys.

The group only fans out when all of these hold:

1. The step belongs to a group.
2. The run mode is `auto`. Interactive and default mode never engage the group.
3. The entry step's own prerequisite gate passes.
4. More than one member is dispatchable. A width-1 group degrades silently to the serial path.

Fan-out width is capped by the `validation_concurrency` config key (default 4, which covers the
three-member group in a single wave; see
[configuration](configuration.md)). Branches never write `conduct-state.json` or `.pipeline/gates/*` —
only the loop thread does, after every branch settles.

A member dispatch that succeeds but leaves no current, complete verdict for its own run — missing,
stale from an earlier attempt, or a rejected structured result — counts as a failed attempt. The
branch re-dispatches within the member's ordinary retry budget, and the `step_retry` event's
`reason` carries the handshake failure (for example `prd_audit dispatch <run-id> produced no
verdict; …`). A branch that exhausts its budget this way halts naming the branch, the attempt count,
and the missing verdict; it is not routed to `remediate`.

### Validator write protection

The three members are SHIP validators: they read product code and write only their own
`.pipeline/` evidence. Every launch — serial, grouped, or retried — takes one of two modes:

| Mode | When | Behavior |
| --- | --- | --- |
| Protected | Self-host run with [`live_containment`](configuration.md#harness_self_host) on, and the validator probe passes | The provider runs under `bwrap` with the feature worktree, its Git directory, and the live checkout read-only. `.pipeline/`, the provider home, and runtime scratch stay writable. The probe exercises a product write and a Git ref write from inside the wrapper; both must be refused |
| Fallback | Any other launch, including every non-self-host run | The engine emits `ship_validator_fallback` (rendered as `⚠ SHIP VALIDATOR FALLBACK: <step> — <provider>: <reason>`) and launches the validator in a detached checkout of the dispatch revision under `<worktree>/.daemon/fallback-validators/`. Its `.pipeline/` links to the feature's evidence. No acknowledgment is required |

After a fallback dispatch settles, the engine compares the checkout against the dispatch revision
across HEAD, index, and working tree. Product edits — committed, staged, or unstaged, including
binary files, modes, and deletions — are captured to
`.pipeline/fallback-validator-handoffs/<id>.json` before the checkout is removed, and
`ship_validator_handoff` (`phase: captured`) is emitted. Evidence under `.pipeline/`, `.daemon/`,
`.cache/`, and `.validator-runtime/` is never captured. Validator edits never reach the feature
branch directly.

While a captured handoff is pending, no step after BUILD runs. The run kicks back to `build` (or
to the routed child that owns the round), which receives the handoff (`phase: delivered`), applies
it, and must re-pass `test_suite` and `build_review` before SHIP resumes. Evidence-only writes
schedule no BUILD and keep existing build proof. After two handoff kickbacks, a third pending
handoff halts the run. A capture that fails keeps the checkout and a recovery record under
`.pipeline/fallback-validator-recovery/`; recovery retries that capture before any validator retry,
group join, or SHIP progression.

### Stale validator evidence

Each member's verdict is stamped with the revision captured when its dispatch was admitted, never
at settlement. When gate code validity is enabled and a member's stamped revision no longer
[preserves](configuration.md#gate_code_validity) its verdict — for example because a sibling or a
handoff changed code mid-round — the join:

1. Restages BUILD verification (`test_suite`, then `build_review`) when its proof no longer covers
   the new revision.
2. Keeps siblings whose own evidence is still current.
3. Re-dispatches only the stale members through the same launch path, within their retry budget. An
   exhausted budget takes the no-verdict path.

A stale verdict never advances SHIP, and stale `manual_test` FAIL rows never route a repair. Missing
or malformed evidence, or a wrong run identity without established code drift, still takes the
no-verdict path above.

## The build verification group

`test_suite` is the sole BUILD verifier. It runs after `build` and before `build_review`. After a
BUILD repair, it reuses a matching content fingerprint or derives a fresh suite result. Reuse does
not consume retry or kickback budget.

In daemon runs with retry routing enabled (`retry_routing.enabled`, default `true`), `build_review`
checks suite proof for its own scope (the feature, or the active stacked child) before every
dispatch, including routed entry and resume. Current or preserved proof proceeds unchanged. Stale
proof restages `test_suite` and returns to `build_review`; the review's own refusal of stale input
takes the same route. Each recovery rerun that reaches the suite command counts against one
feature-wide allowance of two, persisted as `build_review_proof_recovery` in `conduct-state.json`
and shared by all children and daemon restarts. Ordinary `test_suite` runs are not charged. A
failing suite takes the ordinary test-failure route. A third request HALTs `needs-human`; see
[build review proof recovery exhausted](../runbooks/stalled-or-stuck-feature.md#build-review-proof-recovery-exhausted).

## Tier skips

Tier S skips 7 steps. Tiers M and L skip none.

| Tier | Steps skipped |
| --- | --- |
| S | `architecture_diagram`, `architecture_review`, `conflict_check`, `coherence_check`, `plan_review`, `acceptance_specs`, `manual_test` |
| M | none |
| L | none |

Tier S additionally disengages the land-time coherence and plan-review gates entirely.

Steps that are **not** tier-skippable at any tier include the whole BUILD spine — `build`,
`build_review`, `test_suite` — plus `plan`, `stories`, `prd`, `rebase`, `finish`,
`prd_audit`, and `architecture_review_as_built`. The latter two used to tier-skip at S; they now run at
every tier, with only their individual checks (as-built) or applicability (whether any acceptance
criterion changed, `prd_audit`) conditional — see [gates](../explanation/gates.md#the-as-built-architecture-reviews-checks-and-verdict).

A skipped step is marked `skipped`, which satisfies downstream prerequisites. The chain never breaks
because of a skip.

## Where the tier comes from

Three separate paths resolve a feature's tier, and each has its own fallback. They are not
reconciled with one another — the path in play decides which fallback you get.

| Path | Where the tier is read | When no tier is found |
| --- | --- | --- |
| Daemon dispatch | `.docs/complexity/<slug>.md` on the base-branch tree, via the `Tier: <S\|M\|L>` line; a dated slug falls back once to the date-stripped stem when that stem is unambiguous | `M` — the daemon's own fallback for an absent or garbled marker, logged once per slug with the paths tried |
| `ai-conductor inline --interactive`, and the default run mode | The persisted tier, else the `complexity` step's assessment, confirmed by the operator | `L`, when the assessment fails and there is no prompt to fall back on |

The marker file is the only durable carrier. A tier chosen in an interactive run reaches a later
daemon build only if the `complexity` step committed `.docs/complexity/<slug>.md` under the plan stem —
or under its date-stripped form, the one relaxation the daemon allows
([undated-stem fallback](artifacts.md#the-undated-stem-fallback)) — because that file is the only thing
the daemon looks at. To pin a tier for a daemon build, commit the marker. See
[artifacts](artifacts.md) for the marker's format.

## Track skips

The track split touches exactly one step plus one land-gate layer.

| Difference | `product` | `technical` |
| --- | --- | --- |
| `prd` (index 4) | Runs | Skipped — no product requirements to spec |
| `prd_audit` (index 18) | Runs — stories' acceptance criteria are the audit key on both tracks; PRD FRs are context only when a PRD exists | Runs |
| Land-time coherence `fr` layer | Required | Not required; the layer degrades away |

Everything else is identical on both tracks. The track is decided in `explore` and recorded in
`.docs/track/<slug>.md`, which the daemon reads with the same
[undated-stem fallback](artifacts.md#the-undated-stem-fallback) as the tier marker. A missing track
resolves to `product`, so nothing is track-skipped when the track is unknown.

## Other skip mechanisms

| Mechanism | Rule | Steps affected |
| --- | --- | --- |
| `skipWhenSkipped` | Skip when a named upstream step ended `skipped`, for any reason | The mechanism (`shouldSkipForUpstreamSkip`) still exists but no current step definition declares it — `architecture_review_as_built` dropped its use when it stopped mirroring `architecture_review`'s tier-S skip |
| Bootstrap mode | `bootstrap_mode: new` skips the step with a `mode_skip` event | `assess` only |
| `configDisableAllowed` | Opt-in to `steps.<name>.disable: true`. Config validation rejects disabling any other gating or structural built-in | `manual_test` only |
| `when:` | Per-step conditional expression in config. It has the same authority boundary as config disable: advisory steps and the opted-in built-in are allowed; other gating and structural steps are rejected | Advisory steps and `manual_test` |
| `featureInapplicableAllowed` | Opt-in to a per-feature `Inapplicable:` declaration; see [per-feature applicability](#per-feature-applicability) | `acceptance_specs` and `manual_test` only |

### Per-feature applicability

With [`feature_applicability.enabled: true`](configuration.md#feature_applicability), a feature can
declare a step inapplicable in `.docs/applicability/<slug>.md`. Each declaration is one line:

```text
Inapplicable: manual_test — no user-facing surface changes
```

The separator is ` — ` (an em dash with surrounding spaces) and the reason must be non-empty. Lines
that do not start with `Inapplicable:` are treated as prose.

`explore` writes this marker for an operator-confirmed technical maintenance change (refactor,
deletion, or dependency upgrade). Its marker declares only `acceptance_specs`, and the reason starts
with the class name. Example: `Inapplicable: acceptance_specs — refactor: the existing suite is the
specification`. Every other gate still runs.

Only built-ins with `featureInapplicableAllowed` are declarable: `acceptance_specs` and
`manual_test`. Custom steps never are. `land-spec` refuses the marker with gate
`applicability-invalid` for a malformed line, an empty reason, an unknown step, a non-declarable
step, a duplicate step, or any marker while the capability is disabled. A marker whose stem is not
the feature slug fails `artifact-stem-mismatch`.

Rules at dispatch:

- Only the marker on the daemon's pinned base commit counts. The daemon records its declarations,
  its content hash, and the decider: the author and committer of the latest first-parent base commit
  that touched the marker, or `unknown`.
- An invalid base marker is ignored with `step_inapplicable_ignored` (`cause: invalid`).
- A marker that exists only on the feature branch, or differs from the base copy, is ignored with
  `cause: branch-only`. A run the daemon did not seed ignores a checkout marker with
  `cause: interactive`.
- Tier, track, `disable: true`, and dependency skips take precedence.
- A still-`pending` declared step is marked `skipped`, recorded in the feature's
  `feature_inapplicable` state, and reported as `step_inapplicable` with its reason and decider. A
  skip verdict, when the step writes one, reads `skipped: inapplicable: <reason>`.
- A declared step that already left `pending` keeps its outcome and emits
  `step_inapplicable_refused` with its prior status.

`ai-conductor daemon status` and the daemon dashboard list honored declarations as
`inapplicable: <step> — <reason>`; the step dashboard shows them with a `⊘` icon and the reason.
The OTel counter `conductor.step.applicability` counts all three events by `event`, `step`,
`cause`, and `priorStatus`; reasons and deciders stay on the event spine.

## Step artifacts and gate behavior

Each step's completion gate reads evidence from disk. The engine recomputes verdicts from that
evidence rather than trusting an agent's self-report. Committed artifacts live under `.docs/`;
uncommitted run evidence lives under `.pipeline/`. See [artifacts](artifacts.md) for file-by-file
detail.

| Step | Evidence | Committed | What satisfies the gate |
| --- | --- | --- | --- |
| `worktree` | — | — | Prerequisites only; no artifact check |
| `memory` | — | — | Prerequisites only |
| `explore` | — | — | Prerequisites only. Notes are ephemeral; the track marker is written but is not a completion glob |
| `complexity` | — | — | Prerequisites only |
| `prd` | `.docs/specs/*.md` | yes | At least one matching file |
| `architecture_diagram` | `.docs/architecture/*.md` | yes | At least one matching file |
| `architecture_review` | `.docs/decisions/architecture-review-*.md`, `.docs/decisions/adr-*.md` | yes | At least one matching file |
| `stories` | `.docs/stories/**/*.md` | yes | At least one matching file. The verdict layer additionally requires this feature's stories doc to carry `### Happy Path` and `### Negative Path(s)` sections, each with at least one Given/When/Then bullet, and no `Status: DRAFT` |
| `conflict_check` | `.docs/conflicts/*.md` | yes | At least one matching file |
| `plan` | `.docs/plans/*.md` | yes | At least one matching file. The verdict layer additionally requires every story unit in this feature's plan to be covered by at least one task, and fails when the feature's plan cannot be resolved among several |
| `coherence_check` | `.docs/coherence/*.md` | yes | At least one matching file, named with the plan's filename stem |
| `plan_review` | `.docs/plan-review/<plan-stem>.md` | yes | This feature's artifact parses, its integrity line matches, and every `blocking` finding carries an `accepted` or `resolved` disposition |
| `acceptance_specs` | spec files in the project's test dirs, plus `.pipeline/acceptance-specs-red.json` | specs yes, evidence no | At least one spec file **and** RED evidence proving the feature's own specs ran and failed. A spec that was skipped, deselected, or hit a collection error does not establish RED |
| `build` | `.pipeline/task-status.json` | no | No `.pipeline/halt-user-input-required` marker, every task completed or skipped, **and** a clean working tree whenever the status probe establishes one. The post-rebase closure applies the same conjunct: a reapplied autostash blocks BUILD until the named paths are committed or discarded. An absent or failed probe fails open to the legacy behavior. Task status is re-seeded and re-derived on each evaluation, so forged rows fail |
| `build_review` | `.pipeline/build-review.json` | no | A fresh, valid effective `PASS` from the enabled rubric set (`implementationQuality` by default; `testQuality` and `security` opt in — an empty enabled set is a vacuous `PASS`). An enabled test-quality rubric with a valid empty typed scope also passes without a reviewer or counterfactual dispatch. Missing, prior-session, malformed, unresolved findings, or uncovered `scope-incomplete`/infrastructure faults all block. Raw outcomes and valid findings remain recorded; effective dispositions control routing. |
| `test_suite` | `.pipeline/test-suite-evidence.json` | no | A live re-inspection returning `CURRENT`. File presence alone can never satisfy this gate |
| `manual_test` | `.pipeline/manual-test-results.md` | no | The latest attempt section has no FAIL rows and is fresh. `WARN` rows record unavailable browser capability without blocking. After a recorded FAIL, HEAD must have moved before a later FAIL-free attempt is accepted |
| `prd_audit` | `.pipeline/prd-audit.json` | no | A typed, engine-persisted judgment from the current dispatch (or one whose reviewed code stamp `gate_code_validity` still preserves), with a non-null code stamp and `complete: true`. Completeness requires exactly one judgment per active story criterion — `PASS`, `FIXABLE`, `PLAN_GAP`, or `OVER_SCOPE` — each resolving its criterion, cited tasks, and requirement associations against the projection; a `FIXABLE` names exactly one active owner task and an `OVER_SCOPE` carries an intent relation. Every supplied PRD requirement needs a criterion association or `PLAN_GAP` evidence, except one the feature's coherence waiver discharges ([waived requirements](../explanation/gates.md#waived-prd-requirements)). Any non-`PASS` judgment or no-owner observation blocks unless it is an `OVER_SCOPE` that is `within` intent, `outside-harmless`, or operator-accepted. Missing, unreadable, unsupported-version, incomplete, stale, or unstamped evidence blocks. `.pipeline/prd-audit.md` is a rendered view and is never read as a verdict |
| `architecture_review_as_built` | `.pipeline/architecture-review-as-built.md` | no | A standalone `Verdict:` line — optionally decorated as a Markdown heading, such as `### **Verdict: APPROVED** ###` — reading `APPROVED`, `APPROVED WITH DRIFT NOTES`, or `PLAN_GAP` with `Outcome delivered: yes`. A `BLOCKED` report must carry one `## Blocking Findings` table (`Finding`, `Class`, `Governing clause`, `Summary`): a `DESIGN` finding halts for a human decision and names its governing clause; an all-`REMEDIABLE` table may take the enabled bounded remediation route. If that route cannot run or produces no usable plan, its halt names the disabled/non-daemon/planner cause and lists the findings. Malformed or exhausted reports halt needs-human. `PLAN_GAP` with `Outcome delivered: no`, missing, or unrecognized evidence also blocks |
| `rebase` | — | — | Computed from live git state, not a file |
| `finish` | `.pipeline/finish-choice` | no | A fresh final-outcome marker. Interactive intent is acquired by the foreground prompt host before publication; the coordinator writes `pr` or `keep` through `finish-record` only after the corresponding evidence is coherent. Legacy `merge-local` and `discard` markers remain readable but are never synthesized by unattended FINISH |
| `bootstrap`, `remediate`, `attribution_verify` | — | — | No completion glob. A `remediate` gap plan is a provider-native structured result; the engine validates it, persists it to `.pipeline/remediation-plan.json`, and routes from that store. A `build_review` case judgment writes `.pipeline/remediation.json` instead |
| `assess` | `.docs/decisions/technical-assessment-*.md` | yes | At least one matching file |

Every predicate is fail-closed: missing, stale, malformed, or non-passing evidence leaves the gate
unsatisfied. Durable verdicts are written to `.pipeline/gates/<step>.json`.

A step the engine resolves by *skipping* never runs its predicate, but it still writes a verdict:
`{"satisfied": true, "reason": "skipped: <cause>"}`. The `skipped: ` prefix marks a gate that was
deliberately not run, so it is never mistaken for evidence that passed. This covers every skip —
tier, track, bootstrap mode, upstream skip, `disable: true`, a false `when:`, a per-feature
inapplicable declaration, and an advisory step
auto-skipped after a failed completion check (whose reason carries the failure). See
[gates](../explanation/gates.md#what-a-gate-is).

## Starting from a step

`--from <step>` sets the loop's starting index by a linear name lookup over the resolved step
registry:

```bash
ai-conductor inline "<feature description>" --from build
```

Accepted values are the 20 sequential step names above, in underscore form, plus any custom step name
inserted through the `steps` config key. There is no dash normalization in the engine — `--from
conflict-check` is not the same string as `conflict_check`.

> **Known limitation.** `--from` is unvalidated. An unrecognized name resolves to index `-1` with no
> error and no event, and the run proceeds from that index. Check spelling and underscore form before
> relying on it. Tracked in [#1027](https://github.com/jstoup111/ai-conductor/issues/1027).

## Step-to-skill mapping

Dispatch reads a single map keyed by step name. That map is the authority for what a step invokes; the
`skillName` field on the step definition is not consulted at dispatch time.

Three steps dispatch no skill at all and run entirely in the engine: `build_review`, `test_suite`,
and `attribution_verify`. Of these, `build_review` dispatches its enabled rubric set (by default
only `implementationQuality`) and `attribution_verify` dispatches its own attribution-audit logic, both from
engine code; `test_suite` is a deterministic aggregate verifier.

Two steps dispatch the `conduct` skill with an argument rather than a skill of their own name:
`worktree` runs `/conduct worktree` and `complexity` runs `/conduct complexity`.

Every `skillName` on a built-in step must name an existing `skills/<name>/` directory, and that
skill's `enforcement:` frontmatter must match the strictest step mapped to it.
`src/conductor/test/skill-frontmatter-engine-drift.test.ts` fails on either drift. Neither `worktree`
nor `attribution_verify` carries a `skillName`.

## Related pages

- [skills](skills.md) — the catalog of skills these steps dispatch.
- [artifacts](artifacts.md) — every `.docs/` artifact and `.pipeline/` state file.
- [gates](../explanation/gates.md) — what a gate is and why it fails closed.
- [sdlc-phases](../explanation/sdlc-phases.md) — why there are five phases, tracks, and tiers.
- [cli](cli.md) — every command and flag, including `--from`.
- [configuration](configuration.md) — disabling steps, custom steps, `validation_concurrency`.
