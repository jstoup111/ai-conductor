import type { StepDefinition, StepGroup, StepName, ComplexityTier, BootstrapMode, Track } from '../types/index.js';
import type { HarnessConfig } from '../types/config.js';

export const ALL_STEPS: StepDefinition[] = [
  {
    name: 'worktree',
    label: 'Worktree',
    phase: 'SETUP',
    enforcement: 'structural',
    prerequisites: [],
    skippableForTiers: [],
    isCheckpoint: false,
  },
  {
    name: 'memory',
    label: 'Memory',
    phase: 'UNDERSTAND',
    enforcement: 'advisory',
    prerequisites: [],
    skippableForTiers: [],
    isCheckpoint: false,
    skillName: 'memory',
  },
  {
    // `explore` (divergent: context, questions, approaches) — always runs,
    // advisory. Working notes are ephemeral (.pipeline/); the selected approach
    // + rejected alternatives are promoted to .memory/decisions/. It emits the
    // operator-confirmed Track (product|technical) → .docs/track/<slug>.md.
    name: 'explore',
    label: 'Explore',
    phase: 'DECIDE',
    enforcement: 'advisory',
    prerequisites: [],
    skippableForTiers: [],
    isCheckpoint: false,
    skillName: 'explore',
  },
  {
    name: 'complexity',
    label: 'Complexity',
    phase: 'DECIDE',
    enforcement: 'advisory',
    prerequisites: ['explore'],
    skippableForTiers: [],
    isCheckpoint: false,
  },
  {
    // `prd` (convergent: product-only design doc) — gating, PRODUCT track only.
    // Skipped on the technical track (no product requirements to spec). A
    // conflict rooted in contradictory FRs can re-open it (kickbackTarget).
    name: 'prd',
    label: 'PRD',
    phase: 'DECIDE',
    enforcement: 'gating',
    prerequisites: ['explore'],
    skippableForTiers: [],
    skippableForTracks: ['technical'],
    isCheckpoint: false,
    skillName: 'prd',
    kickbackTarget: true,
  },
  {
    name: 'architecture_diagram',
    label: 'Architecture Diagram',
    phase: 'DECIDE',
    enforcement: 'advisory',
    prerequisites: ['complexity'],
    skippableForTiers: ['S'],
    isCheckpoint: false,
    skillName: 'architecture-diagram',
  },
  {
    // adr-2026-06-29-architecture-before-stories-convergent-kickback: architecture precedes stories so stories derive from the approved
    // design (+ PRD when product) and architecture-induced failure modes become
    // negative-path stories. Re-openable as a targeted amendment (kickbackTarget).
    name: 'architecture_review',
    label: 'Architecture Review',
    phase: 'DECIDE',
    enforcement: 'gating',
    prerequisites: ['architecture_diagram'],
    skippableForTiers: ['S'],
    isCheckpoint: false,
    skillName: 'architecture-review',
    kickbackTarget: true,
  },
  {
    name: 'stories',
    label: 'Stories',
    phase: 'DECIDE',
    enforcement: 'gating',
    prerequisites: ['architecture_review'],
    skippableForTiers: [],
    isCheckpoint: false,
    skillName: 'stories',
    kickbackTarget: true,
  },
  {
    name: 'conflict_check',
    label: 'Conflict Check',
    phase: 'DECIDE',
    enforcement: 'gating',
    prerequisites: ['stories'],
    skippableForTiers: ['S'],
    isCheckpoint: false,
    skillName: 'conflict-check',
  },
  {
    name: 'plan',
    label: 'Plan',
    phase: 'DECIDE',
    enforcement: 'gating',
    prerequisites: ['conflict_check'],
    skippableForTiers: [],
    isCheckpoint: false,
    skillName: 'plan',
    kickbackTarget: true,
  },
  {
    // DECIDE-phase coherence gate: authors the committed traceability mapping
    // (outcomes -> FRs -> stories -> tasks with per-row verdicts) that the
    // land-time coherence gate validates. M/L tier only — S is skippable.
    name: 'coherence_check',
    label: 'Coherence Check',
    phase: 'DECIDE',
    enforcement: 'gating',
    prerequisites: ['plan'],
    skippableForTiers: ['S'],
    isCheckpoint: false,
    skillName: 'coherence-check',
  },
  {
    name: 'plan_review',
    label: 'Plan Review',
    phase: 'DECIDE',
    enforcement: 'gating',
    prerequisites: ['coherence_check'],
    skippableForTiers: ['S'],
    isCheckpoint: false,
    skillName: 'plan-review',
    absentArtifactDisposition: 'skipped',
    absentArtifactReason: 'landed-before-plan-review',
  },
  {
    name: 'acceptance_specs',
    label: 'Acceptance Specs',
    phase: 'BUILD',
    enforcement: 'gating',
    prerequisites: ['plan'],
    skippableForTiers: ['S'],
    isCheckpoint: false,
    skillName: 'writing-system-tests',
    featureInapplicableAllowed: true,
  },
  {
    name: 'build',
    label: 'Build',
    phase: 'BUILD',
    enforcement: 'structural',
    prerequisites: ['plan'],
    skippableForTiers: [],
    isCheckpoint: true,
    skillName: 'pipeline',
    loopGate: true,
    // Re-derives the Task-trailer union from current git history.
    treeAttestingCompletion: true,
  },
  {
    // Native aggregate verification is the other deterministic BUILD branch.
    // Task 16 wires execution through FullSuiteVerifier.
    name: 'test_suite',
    label: 'Test Suite',
    phase: 'BUILD',
    enforcement: 'gating',
    prerequisites: ['build'],
    skippableForTiers: [],
    isCheckpoint: false,
    loopGate: true,
    // Content fingerprint re-verifies the declared inputs of the current tree.
    treeAttestingCompletion: true,
  },
  {
    // Judgement begins only after deterministic suite verification, so a
    // mechanically invalid build never spends model-review tokens.
    name: 'build_review',
    label: 'Build Review',
    phase: 'BUILD',
    enforcement: 'gating',
    prerequisites: ['test_suite'],
    skippableForTiers: [],
    isCheckpoint: false,
    loopGate: true,
    preservableOnStale: true,
  },
  {
    name: 'manual_test',
    label: 'Manual Test',
    phase: 'SHIP',
    // Gating (#367): a failing manual test must be able to block the tail.
    // While advisory, auto mode silently skipped it after retries exhausted —
    // one of the two false-ship paths behind incident PR #364. Matches the
    // enforcement the manual-test SKILL.md frontmatter has always declared.
    enforcement: 'gating',
    prerequisites: ['test_suite'],
    // ADR D5: Small-tier features skip manual testing.
    skippableForTiers: ['S'],
    isCheckpoint: true,
    skillName: 'manual-test',
    featureInapplicableAllowed: true,
    loopGate: true,
    preservableOnStale: true,
    // Opt-in to per-project config disable (`steps.manual_test.disable: true`).
    // Unlike the #367 silent auto-skip this guards against, a committed config
    // key is explicit, validated, and visible in review. A disabled step is
    // marked `skipped`, which satisfies downstream prerequisites (prd_audit,
    // rebase) and the selector, so the tail chain is unaffected.
    configDisableAllowed: true,
  },
  {
    // SHIP-tail compliance gate: audits the shipped implementation against the
    // PRD's functional requirements (FR-N). A non-ALIGNED FR blocks the gate
    // and kicks back to BUILD (impl gap) or DECIDE (intended drift). loopGate
    // so it joins the selector-driven tail; gating so a FAIL cannot advance.
    name: 'prd_audit',
    label: 'PRD Audit',
    phase: 'SHIP',
    enforcement: 'gating',
    prerequisites: ['manual_test'],
    skippableForTiers: [],
    isCheckpoint: false,
    skillName: 'prd-audit',
    loopGate: true,
    preservableOnStale: true,
    // Projects may explicitly opt out when they have a product-track fixture
    // or workflow with no PRD audit to run. This committed, validated setting
    // is observable in review; it is not the silent gating-step skip this
    // enforcement protects against.
    configDisableAllowed: true,
  },
  {
    // SHIP-tail compliance gate: as-built drift sweep of shipped code vs the
    // APPROVED ADRs / approved architecture. A BLOCKED verdict (code violates
    // an APPROVED ADR) halts for a human — fix the code or supersede the ADR.
    // Runs the architecture-review skill in --as-built mode (one skill, one
    // model-table row); see STEP_PROMPTS in step-runners.ts.
    name: 'architecture_review_as_built',
    label: 'Architecture Review (as-built)',
    phase: 'SHIP',
    enforcement: 'gating',
    prerequisites: ['prd_audit'],
    skippableForTiers: [],
    isCheckpoint: false,
    skillName: 'architecture-review',
    loopGate: true,
    preservableOnStale: true,
  },
  {
    // Engine-native loop gate (like `complexity`, no skillName): rebase the
    // feature branch onto the discovered base before finish. Its objective
    // verdict is "branch is current with base" — the conductor runs the rebase
    // natively (see conductor.ts) rather than dispatching a Claude skill.
    name: 'rebase',
    label: 'Rebase',
    phase: 'SHIP',
    enforcement: 'structural',
    prerequisites: ['architecture_review_as_built'],
    skippableForTiers: [],
    isCheckpoint: false,
    loopGate: true,
  },
  {
    name: 'finish',
    label: 'Finish',
    phase: 'SHIP',
    enforcement: 'gating',
    prerequisites: ['rebase'],
    skippableForTiers: [],
    isCheckpoint: false,
    skillName: 'finish',
    loopGate: true,
  },
];

/**
 * Steps that are dispatchable via the runner (so they appear in the `StepName`
 * union, STEP_PROMPTS, and the DEFAULT_STEP_* config maps) but are deliberately
 * NOT part of the linear `ALL_STEPS` gate-loop sequence. The conductor invokes
 * them out-of-band — e.g. `remediate` runs only when a SHIP gate blocks
 * (`prd_audit`, a failed `finish` verification, or a BLOCKED
 * `architecture_review_as_built`), so it must never occupy an ordered slot the
 * main loop would dispatch unconditionally. They still need a `StepDefinition` so the runner can resolve
 * a label, phase, and per-step config when dispatching them. Without this entry
 * `getStepDefinition`/`phaseForStep` throw `Unknown step: remediate`, which the
 * daemon catches and turns into a `.pipeline/HALT`.
 */
export const OUT_OF_BAND_STEPS: Record<string, StepDefinition> = {
  bootstrap: {
    name: 'bootstrap',
    label: 'Bootstrap',
    phase: 'UNDERSTAND',
    enforcement: 'advisory',
    prerequisites: [],
    skippableForTiers: [],
    isCheckpoint: false,
    skillName: 'bootstrap',
  },
  assess: {
    name: 'assess',
    label: 'Assess',
    phase: 'UNDERSTAND',
    enforcement: 'advisory',
    prerequisites: [],
    skippableForTiers: [],
    isCheckpoint: false,
    skillName: 'assess',
  },
  remediate: {
    name: 'remediate',
    label: 'Remediate',
    phase: 'SHIP',
    enforcement: 'advisory',
    prerequisites: ['prd_audit'],
    skippableForTiers: [],
    isCheckpoint: false,
    skillName: 'remediate',
  },
  attribution_verify: {
    name: 'attribution_verify',
    label: 'Attribution Verify',
    phase: 'SHIP',
    enforcement: 'advisory',
    prerequisites: [],
    skippableForTiers: [],
    isCheckpoint: false,
  },
};

/**
 * The SHIP-tail validation group (adr-2026-07-10-validation-group-join.md,
 * Decision-1): manual_test, prd_audit, architecture_review_as_built, in that
 * order, positioned immediately after build_review. This is a WRAPPER over
 * the members' existing `StepDefinition`s in `ALL_STEPS` — it does not
 * remove, replace, or reorder them. Fan-out dispatch, join logic, and the
 * auto-mode-only engagement guard are built in later tasks (14+); this
 * entry only proves the registry can describe the grouping.
 */
export const VALIDATION_GROUP: StepGroup = {
  name: 'validation',
  members: ['manual_test', 'prd_audit', 'architecture_review_as_built'],
};

/** The registered validators that make up the SHIP validation group. */
export const SHIP_VALIDATOR_STEPS = new Set<StepName>(VALIDATION_GROUP.members);

/**
 * Registry of built-in concurrent groups, keyed by group name. Ordinary
 * serial steps have no entry here (and no group involvement at all) — only
 * the members of a declared group appear in `stepToGroupMap` below.
 */
export const STEP_GROUPS: Record<string, StepGroup> = {
  [VALIDATION_GROUP.name]: VALIDATION_GROUP,
};

const stepToGroupMap = new Map<StepName, StepGroup>();
for (const group of Object.values(STEP_GROUPS)) {
  for (const member of group.members) {
    stepToGroupMap.set(member, group);
  }
}

/**
 * Returns the built-in group `step` belongs to, or `undefined` for an
 * ordinary serial step (every step not listed as a member of some
 * `STEP_GROUPS` entry). Does not affect `tryGetStepIndex`/state keys — a
 * member step still resolves its own linear-list index independently of
 * this lookup.
 */
export function getGroupForStep(step: StepName): StepGroup | undefined {
  return stepToGroupMap.get(step);
}

const stepMap = new Map(ALL_STEPS.map((s) => [s.name, s]));
const stepIndexMap = new Map(ALL_STEPS.map((s, i) => [s.name, i]));

/**
 * Definitions for config-declared CUSTOM steps, recorded by `buildStepRegistry`
 * as it assembles them.
 *
 * A custom step is dispatched from the resolved registry (`buildStepRegistry`),
 * which carries full `StepDefinition`s — but several lookups on the dispatch
 * path resolve a step by NAME with no registry in scope (`phaseForStep`,
 * `isGatingStep`, `resolveSkill`, the audit trail). Those consulted only the
 * static `ALL_STEPS` table, so a correctly scheduled and dispatched custom step
 * killed the run with `Unknown step: <name>` mid-flight.
 *
 * Only names an assembled config actually declared land here, so an undeclared
 * name (a typo) still throws — this is not a permissive lookup.
 *
 * Entries accumulate rather than replace: one process may assemble several
 * configs (the daemon runs feature after feature), and a stale entry is inert
 * because dispatch order comes from the registry, never from this map.
 */
const customStepMap = new Map<string, StepDefinition>();

/**
 * Test-only: drop every recorded custom-step definition so a test can assert
 * the pre-registration behaviour (an undeclared name throws) without being
 * polluted by an earlier test's config.
 */
export function __resetCustomStepRegistrations(): void {
  customStepMap.clear();
}

export function getStepDefinition(name: StepName): StepDefinition {
  // Built-in wins, then out-of-band, then config-declared custom — so a custom
  // step can never shadow a step the engine defines itself.
  const def = stepMap.get(name) ?? OUT_OF_BAND_STEPS[name] ?? customStepMap.get(name);
  if (!def) throw new Error(`Unknown step: ${name}`);
  return def;
}

export function getStepIndex(name: StepName): number {
  const idx = stepIndexMap.get(name);
  if (idx === undefined) throw new Error(`Unknown step: ${name}`);
  return idx;
}

/**
 * Like `getStepIndex` but returns `null` for steps with no position in the
 * linear sequence (out-of-band steps such as `remediate`) instead of throwing.
 * The caller decides how to present a step that has no "N/total" slot.
 */
export function tryGetStepIndex(name: StepName): number | null {
  const idx = stepIndexMap.get(name);
  return idx === undefined ? null : idx;
}

export function getStepByIndex(index: number): StepDefinition {
  if (index < 0 || index >= ALL_STEPS.length) {
    throw new Error(`Step index out of range: ${index}`);
  }
  return ALL_STEPS[index];
}

export function shouldSkipForTier(step: StepName, tier: ComplexityTier): boolean {
  const def = getStepDefinition(step);
  return def.skippableForTiers.includes(tier);
}

/**
 * True when `step` is skipped for the given work `track` (adr-2026-06-29-explore-prd-split-track-in-explore/adr-2026-06-29-track-marker-location). `prd`
 * declares `skippableForTracks: ['technical']`, so a technical-only feature
 * skips PRD authoring. A missing track defaults to `product` (back-compat), so
 * nothing is track-skipped when the track is unknown.
 */
export function shouldSkipForTrack(step: StepName, track: Track | undefined): boolean {
  const def = getStepDefinition(step);
  return (def.skippableForTracks ?? []).includes(track ?? 'product');
}

/**
 * Steps that have nothing to do when the project has no codebase yet
 * (bootstrap mode = 'new' — bootstrap is the one scaffolding it). For these
 * the conductor short-circuits with a `mode_skip` event rather than
 * dispatching the skill and letting the completion gate fail.
 *
 * Currently just `assess` — the nine-specialist review has no material in
 * a project that was an empty directory a minute ago. Add to this list
 * sparingly; most steps are still meaningful on a freshly-scaffolded
 * codebase.
 */
const STEPS_SKIPPED_WHEN_NEW: ReadonlySet<StepName> = new Set<StepName>(['assess']);

export function shouldSkipForBootstrapMode(step: StepName, mode: BootstrapMode | undefined): boolean {
  if (mode !== 'new') return false;
  return STEPS_SKIPPED_WHEN_NEW.has(step);
}

/**
 * True when a step declares `skipWhenSkipped` and that upstream step is
 * `skipped` in the current state — e.g. `architecture_review_as_built` skips
 * when `architecture_review` was skipped (no ADRs to audit). Covers every skip
 * reason (tier, config-disable, `when:`), not just the tier case.
 */
export function shouldSkipForUpstreamSkip(
  step: StepDefinition,
  state: import('../types/index.js').ConductState,
): boolean {
  // Takes the resolved StepDefinition (NOT a name) so it works for custom
  // config steps that aren't in the static registry — getStepDefinition would
  // throw on those.
  const dep = step.skipWhenSkipped;
  if (!dep) return false;
  return state[dep] === 'skipped';
}

export function getSkippableSteps(tier: ComplexityTier): StepName[] {
  return ALL_STEPS.filter((s) => s.skippableForTiers.includes(tier)).map((s) => s.name);
}

export type FeatureDeclarabilityResult = { ok: true } | { ok: false; step: string; reason: 'not-declarable' };

/**
 * Returns whether a feature's merged DECIDE marker may declare this step
 * inapplicable. Only explicitly opted-in built-ins qualify; custom steps are
 * always rejected, including before a name could be looked up as a built-in.
 */
export function isFeatureDeclarable(name: string, customStepNames: readonly string[]): FeatureDeclarabilityResult {
  if (customStepNames.includes(name)) {
    return { ok: false, step: name, reason: 'not-declarable' };
  }

  const definition = stepMap.get(name as StepName);
  if (definition?.featureInapplicableAllowed) return { ok: true };
  return { ok: false, step: name, reason: 'not-declarable' };
}

/** Custom skill steps eligible for feature-applicability validation. */
export function featureApplicabilityCustomStepNames(config: HarnessConfig | undefined): string[] {
  return Object.entries(config?.steps ?? {}).flatMap(([name, step]) =>
    !ALL_STEPS.some((candidate) => candidate.name === name) && step?.at !== 'before_build_pre_check' ? [name] : [],
  );
}

export function isCheckpointStep(step: StepName): boolean {
  return getStepDefinition(step).isCheckpoint;
}

export function getPrerequisites(step: StepName): StepName[] {
  return getStepDefinition(step).prerequisites;
}

export function buildStepRegistry(config: HarnessConfig): StepDefinition[] {
  const result = [...ALL_STEPS];

  // Custom steps are entries under config.steps whose name isn't in ALL_STEPS.
  // Each has `after` (insertion target — either a built-in step OR another
  // custom step earlier in the chain) and `skill` (SKILL.md path). Entries
  // that match built-in step names are treated as per-step overrides, not
  // additions, and are ignored here.
  //
  // Ordering policy (Option B in the design discussion): steps are inserted
  // in the order they appear in the config file. When two customs share the
  // same `after`, the one that appears first in the file runs first (since
  // we splice each immediately after its target, the latter gets pushed to
  // index target+1 and the earlier slides to target+2 — so we walk in
  // reverse when siblings share a target, or more simply: we insert each
  // sibling after the previous sibling so file order == execution order).
  const builtInNames = new Set(result.map((s) => s.name as string));
  type Addition = {
    name: string;
    after: string;
    skill?: string;
    enforcement: import('../types/index.js').EnforcementLevel;
    gate?: boolean;
    kickbackTarget?: boolean;
  };
  const additions: Addition[] = [];
  for (const [name, cfg] of Object.entries(config.steps ?? {})) {
    if (builtInNames.has(name)) continue;
    if (!cfg || typeof cfg !== 'object') continue;
    const c = cfg as {
      at?: string;
      after?: string;
      skill?: string;
      parallel?: unknown[];
      enforcement?: import('../types/index.js').EnforcementLevel;
      gate?: boolean;
      kickback_target?: boolean;
    };
    if (c.at === 'before_build_pre_check') continue;
    if (!c.after || (!c.skill && (!Array.isArray(c.parallel) || c.parallel.length === 0))) continue;
    additions.push({
      name,
      after: c.after,
      skill: c.skill,
      enforcement: c.enforcement ?? 'advisory',
      gate: c.gate,
      kickbackTarget: c.kickback_target,
    });
  }

  // Resolve insertions iteratively. Each pass inserts every custom whose
  // `after` target is already present in `result`, then repeats. Within a
  // pass, customs are processed in config-file order; for same-target
  // siblings we track the last inserted index so each subsequent sibling
  // lands AFTER the previous one (preserving file order for execution).
  //
  // Customs whose `after` target never resolves (typo, broken chain) are
  // skipped here — the validator catches that separately and surfaces the
  // error.
  const pending = [...additions];
  let progress = true;
  while (pending.length > 0 && progress) {
    progress = false;
    const stillPending: Addition[] = [];
    // Track, for each `after` target processed this pass, the index at which
    // the LAST sibling was inserted. The next sibling goes one slot later.
    const lastInsertByTarget = new Map<string, number>();
    for (const custom of pending) {
      const existingIdx = result.findIndex((s) => s.name === custom.after);
      if (existingIdx === -1) {
        stillPending.push(custom);
        continue;
      }
      const siblingAnchor = lastInsertByTarget.get(custom.after);
      const insertAt = (siblingAnchor !== undefined ? siblingAnchor : existingIdx) + 1;
      const targetStep = result[existingIdx];
      const newStep: StepDefinition = {
        name: custom.name as StepName,
        label: custom.name,
        phase: targetStep.phase,
        enforcement: custom.enforcement,
        prerequisites: [custom.after as StepName],
        skippableForTiers: [],
        isCheckpoint: false,
        skillName: custom.skill,
        // A custom step joins the gate loop iff it's inserted among loop steps:
        // it inherits the `after` target's loopGate (explicit config `gate`
        // overrides). kickbackTarget is opt-in only (explicit `kickback_target`).
        loopGate: custom.gate ?? targetStep.loopGate,
        kickbackTarget: custom.kickbackTarget ?? false,
      };
      result.splice(insertAt, 0, newStep);
      // Make this definition resolvable by name for the dispatch-path lookups
      // that have no registry in scope (see `customStepMap`). Recorded only
      // for customs that actually resolved their `after:` target, so a broken
      // chain stays unresolvable rather than becoming silently dispatchable.
      customStepMap.set(custom.name, newStep);
      lastInsertByTarget.set(custom.after, insertAt);
      progress = true;
    }
    pending.length = 0;
    pending.push(...stillPending);
  }

  return result;
}

/**
 * Validate a `--from <step>` CLI value against the resolved step registry
 * (built-ins + any config-declared custom steps). Left unvalidated, an
 * unrecognized step name silently resolves to `Array.prototype.findIndex`'s
 * not-found sentinel (-1) and the run proceeds from "before the first step"
 * instead of reporting the typo (#1027).
 *
 * Returns `null` when `from` is absent or names a real step; otherwise
 * returns a human-readable error message naming the bad value and listing
 * every valid step name.
 */
export function validateFromStep(from: string | undefined, config: HarnessConfig): string | null {
  if (!from) return null;
  const validStepNames = buildStepRegistry(config).map((s) => s.name);
  if (validStepNames.includes(from as StepName)) return null;
  return `Invalid --from step "${from}".\nValid steps: ${validStepNames.join(', ')}`;
}

/**
 * The first SHIP-phase step in a RESOLVED step registry — i.e. the first step
 * that can consume the retained SHIP PR.
 *
 * Derived from the registry, never from a step NAME. Pass the same resolved
 * list the conductor loop walks (`buildStepRegistry(config)`, the resolution
 * {@link validateFromStep} uses), so config-declared custom SHIP steps count
 * exactly like built-ins: a custom step inherits its `after:` target's phase, so
 * one inserted anywhere in the SHIP tail can legitimately be the first consumer.
 *
 * The engine opens/adopts the retained PR at SHIP-phase entry, so every repair
 * the consumers depend on must have happened by then — this is what "the first
 * SHIP consumer" means, and why no consumer may be identified by name.
 *
 * Returns undefined for a registry with no SHIP-phase step.
 */
export function firstShipConsumer(steps: StepDefinition[]): StepDefinition | undefined {
  return steps.find((s) => s.phase === 'SHIP');
}
