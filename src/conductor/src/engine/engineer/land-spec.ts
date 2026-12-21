// land-spec.ts — deterministic spec-branch landing primitive (Phase 9.3, ADR-008).
//
// PURPOSE:
//   Commit the full DECIDE artifact set the REAL skills already wrote into the target
//   repo's .docs/ dirs, onto a spec/<slug> branch. The engineer authors the WHOLE DECIDE
//   phase, so this lands the PRD/stories/plan + the complexity marker, and (for a
//   non-Small tier) conflict-check/architecture-diagram/architecture-review + ADRs.
//   It validates (stories approved, tier-vs-artifacts consistent, no DRAFT ADR), guards,
//   commits, and returns. It does NOT author (no decide seam, no subprocess).
//
// CONTRACT: landSpec(target, idea, worktreePath, sourceRef?) → Promise<{slug, branch, repoPath}>
//
//   WORKTREE ISOLATION (FR-1/2/9): landSpec operates ENTIRELY inside the per-idea
//   worktree (`worktreePath`) the caller created on the idea's `spec/<slug>` branch.
//   The target's PRIMARY working tree is never touched — no `git checkout` against it.
//   The old `checkout -b <branch> <default>` → commit → `checkout <default>` dance in
//   the shared checkout is GONE; the branch already exists as the worktree's branch, so
//   `land` commits in place.
//
//   1. Validate worktreePath exists (the worktree primitive must have created it) and
//      the registry canonicalPath exists (TargetPathMissingError on failure).
//   2. Guard a clean worktree (fail fast on dirty tracked files; untracked .docs allowed).
//   3. Identify the newest file in each of worktreePath/.docs/{specs,stories,plans}.
//      Use AuthoringGuard(target.canonicalPath) on each path (C1 — worktree ⊂ target).
//   4. C2 regression guards — reject if ANY of:
//      - a required artifact dir/file is missing (at least one spec, one stories, one plan must exist)
//      - any artifact's content is empty/whitespace
//      - any artifact contains "Status: DRAFT" (case-insensitive)
//      - the stories artifact equals the known stub string
//   5. Commit in place: write the intake marker, `git add .docs`, `git commit` — all with
//      cwd = worktreePath. No branch creation, no checkout of the primary tree.
//   6. On failure: leave the worktree in place (keep-on-failure, FR-6) and re-throw. The
//      branch is the worktree's branch — never deleted here.

import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import { TargetPathMissingError } from './target.js';
import { AuthoringGuard } from './authoring-guard.js';
import { slugify } from './spec-branch.js';
import {
  adrApprovalStatus,
  isCanonicalAdrFilename,
  isStoriesApproved,
  featureArtifactPatternsAreRecursive,
  parseAdrDecisions,
  parseComplexityTier,
  parseStackedDeliverySignoff,
  parseTrack,
  planStem,
  splitStoryBlocks,
  validateFeatureArtifactStems,
} from '../artifacts.js';
import type { StepName } from '../../types/index.js';
import { deriveDefaultBranch } from './spec-branch.js';
import { withEngineCommitEnv } from '../engine-commit-env.js';
import { writeIntakeMarker } from './intake-marker.js';
import {
  INTAKE_OUTCOMES_RELATIVE_PATH,
  readStagedIntakeOutcomes,
  readCommittedIntakeOutcomes,
} from './outcome-staging.js';
import { runCoherenceGate } from './coherence-validator.js';
import { runPlanReviewGate } from './plan-review-gate.js';
import { PLAN_REVIEW_ARTIFACT_DIR } from '../plan-review-artifact.js';
import { resolveIdeaFiles } from './spec-change-set.js';
import { resolveDaemonOwner, type OwnerConfig, type GhRunner } from '../owner-gate/identity.js';
import { checkDiagramsForFile, defaultRenderDeps, extractMermaidBlocks, type RenderDeps } from '../mermaid-renderer.js';
import { resolvePlanStoriesPath } from '../plan-stories-reference.js';
import { scanPlanProtectedTargets } from '../plan-protected-targets.js';
import { validatePlanDoneWhen } from '../plan-done-when.js';
import { PLAN_TASK_HARD_STOP_BOUNDARY, validatePlanTaskCount } from '../plan-task-count.js';
import {
  customStepsInPerChildRegion,
  deriveStoryOwnership,
  evaluateStackEligibility,
  validatePlanSlices,
} from '../plan-slices.js';
import { validatePlanDependencies } from '../plan-dependencies.js';
import { assessAcceptedStoryReadability } from '../story-criteria.js';
import { composeSpecCommitMessage } from './spec-commit-message.js';
import { isEngineAppendedRemediationTaskId } from '../remediation-append.js';
import { loadConfig } from '../config.js';
import { resolveFeatureApplicabilityConfig } from '../resolved-config.js';
import { validateApplicability } from '../feature-applicability.js';
import { ALL_STEPS, buildStepRegistry } from '../steps.js';
import type { GitRunner as DependencyGitRunner } from '../rebase.js';
import { computeLandDependencyProposals, decideLandDependencies } from './land-dependency-gate.js';
import type { LandDependencyDecision, LandDependencyProposalResult } from './land-dependency-gate.js';
import { parseSourceRef } from './issue-ref.js';
import { evaluateAdrAssumptionLedgers } from '../adr-assumption-ledger-scope.js';
import {
  buildFeatureManifest,
  featureManifestPath,
  MANIFEST_KIND_LOCATIONS,
  parseFeatureManifest,
  renderFeatureManifest,
  type FeatureManifestEntry,
} from '../feature-manifest.js';
import { DECISION_RECORD_SHAPES, matchesKnownShape } from '../decision-corpus.js';
import {
  classifyArtifacts,
  digestArtifact,
  parseRunRecord,
  type ArtifactDigest,
  type RunRecord,
} from './run-record.js';
import type { LandGateIdentifier, LandGateRejectionIdentifier } from '../../types/land.js';
export type { LandGateIdentifier, LandGateRejectionIdentifier };

const execFile = promisify(execFileCb);

// ── Public types ──────────────────────────────────────────────────────────────

export interface LandSpecTarget {
  name: string;
  canonicalPath: string;
}

/**
 * Owner-resolution injectables (ADR-1 identity chain). Both are optional at the
 * type level; Task 17 threads real config + a gh runner from the CLI. When
 * neither resolves an owner, landSpec FAILS CLOSED (slice B, D3): it throws
 * before any write — a spec is never landed un-owned.
 */
export interface LandSpecOptions {
  /** Config surface for owner resolution (reads `spec_owner`). */
  ownerConfig?: OwnerConfig;
  /** gh runner for the login fallback; injected in tests / by the CLI. */
  gh?: GhRunner;
  /**
   * Mermaid render-check deps for the diagram gate (#810). Defaults to the real
   * mmdc-backed deps; injected in tests to drive the gate without launching a
   * browser.
   */
  renderDeps?: Pick<RenderDeps, 'hasTool' | 'runMmdc' | 'writeTemp'>;
  /** Tracker/git seams for the intake-only dependency proposal gate. */
  dependencyGit?: DependencyGitRunner;
  acceptedDependencies?: string[];
  declinedDependencies?: string[];
  skipDependencyCheck?: string;
}

export interface LandSpecResult {
  slug: string;
  branch: string;
  repoPath: string;
  /** Whether the rendered manifest bytes differ from the prior manifest. */
  manifestChanged: boolean;
  /** Entries newly registered by this land relative to the prior valid manifest. */
  added: readonly FeatureManifestEntry[];
  /** Present only for an intake-originated land that passed the proposal gate. */
  dependency?: LandDependencyContext;
}

export interface LandDependencyContext {
  proposals: LandDependencyProposalResult;
  decision: LandDependencyDecision;
}

/** Closed identifiers for every rejection produced by the land gate. */
export class LandGateError extends Error {
  constructor(
    public readonly gate: LandGateIdentifier,
    message: string,
    public readonly dependency?: LandDependencyContext,
  ) {
    super(message);
    this.name = 'LandGateError';
  }
}

export function landGateError(
  gate: LandGateIdentifier,
  message: string,
  dependency?: LandDependencyContext,
): LandGateError {
  return new LandGateError(gate, message, dependency);
}

const REASON_LIMIT = 1000;
const TRUNCATION_MARKER = '… [truncated]';
const COMPOSER_RUN_RECORD_DIRECTORY = '.docs/composer-runs';

/** Convert any land failure into its durable, bounded event fields without mutating it. */
export function classifyLandGateRejection(error: unknown): {
  gate: LandGateRejectionIdentifier;
  reason: string;
} {
  const message = error instanceof Error ? error.message : String(error);
  const reason =
    message.length <= REASON_LIMIT
      ? message
      : message.slice(0, REASON_LIMIT - TRUNCATION_MARKER.length) + TRUNCATION_MARKER;
  return {
    gate: error instanceof LandGateError ? error.gate : 'unclassified',
    reason,
  };
}

// ── Implementation ────────────────────────────────────────────────────────────

/**
 * Land the pre-written spec artifacts from the per-idea worktree's .docs/ onto its
 * `spec/<slug>` branch (in place — the branch already exists as the worktree branch).
 *
 * Does NOT author anything — the real /explore, /prd, /stories, /plan skills must
 * have already written the artifacts into the worktree before this is called.
 *
 * @param worktreePath - The per-idea worktree (cwd for ALL git/fs ops). The target's
 *   primary working tree is never touched (FR-2).
 * @param opts - Owner-resolution injectables (owner-gate identity chain).
 */
export async function landSpec(
  target: LandSpecTarget,
  idea: string,
  worktreePath: string,
  sourceRef?: string,
  opts: LandSpecOptions = {},
): Promise<LandSpecResult> {
  const canonical = target.canonicalPath;

  // 1. Validate the worktree exists (the worktree primitive must have created it) and
  //    the registry's canonical target path still exists.
  try {
    await access(worktreePath);
  } catch {
    // ai-conductor:session-command-context=operator-only
    throw landGateError(
      'worktree-missing',
      `landSpec: per-idea worktree "${worktreePath}" does not exist. ` +
        'Create the worktree (ai-conductor compose worktree) before landing — landSpec never ' +
        'falls back to the primary checkout.',
    );
    // /ai-conductor:session-command-context
  }
  try {
    await access(canonical);
  } catch {
    throw new TargetPathMissingError(canonical);
  }

  // 2. Guard against dirty tracked changes IN THE WORKTREE. No stash, no reset — fail fast.
  //
  //    We permit untracked files under .docs/ (the skills' output artifacts that
  //    landSpec is about to commit). We reject any other uncommitted change to
  //    tracked files — staged, modified, deleted, or renamed — so a dirty leftover
  //    worktree never yields a silent stale-artifact land (FR-11 negative).
  //
  //    Implementation: `git status --porcelain` prefixes:
  //      '??' = untracked   → allowed if path starts with .docs/
  //      Any other prefix   → dirty tracked change → fail
  {
    const { stdout: porcelain } = await execFile('git', ['status', '--porcelain'], {
      cwd: worktreePath,
    });
    const lines = porcelain.trim() === '' ? [] : porcelain.trim().split('\n');
    const dirtyLines = lines.filter((line) => {
      const prefix = line.slice(0, 2);
      const path = line
        .slice(3)
        .trim()
        .replace(/^"(.*)"$/, '$1'); // strip optional git-quoting
      if (prefix === '??') {
        // Untracked: allowed if under .docs/
        return !path.startsWith('.docs/') && !path.startsWith('.docs\\');
      }
      // Any other status (staged, modified, deleted, renamed) → dirty
      return true;
    });

    if (dirtyLines.length > 0) {
      const trackedChanges = dirtyLines.filter((line) => line.slice(0, 2) !== '??');
      const untrackedOutsideDocs = dirtyLines.filter((line) => line.slice(0, 2) === '??');
      const conditions = [
        trackedChanges.length > 0
          ? `Uncommitted changes to tracked files (including under .docs/): ${trackedChanges.map((line) => line.trim()).join(', ')}`
          : null,
        untrackedOutsideDocs.length > 0
          ? `Untracked files outside .docs/: ${untrackedOutsideDocs.map((line) => line.trim()).join(', ')}`
          : null,
      ].filter((condition): condition is string => condition !== null);
      const remedies = [
        trackedChanges.length > 0 ? 'Commit or discard the tracked changes' : null,
        untrackedOutsideDocs.length > 0 ? 'remove or relocate the untracked files' : null,
      ].filter((remedy): remedy is string => remedy !== null);
      throw landGateError(
        'worktree-dirty',
        `landSpec: per-idea worktree at "${worktreePath}" has uncommitted (dirty) changes. ` +
          'The landing commit stages only untracked artifacts under .docs/. ' +
          `${conditions.join('. ')}. ${remedies.join('; ')} before running landSpec.`,
      );
    }
  }

  // 2a. Identity resolution gate (fail-closed). The authoring owner must be resolvable
  //     before any write (writeIntakeMarker / git add / commit). This runs early (before
  //     artifact guards) so identity issues are surfaced first, and unresolved identity
  //     never reaches any other validation check.
  const unresolvableGh: GhRunner = async () => {
    throw new Error('landSpec: no gh runner injected for owner resolution');
  };
  const ownerResolution = await resolveDaemonOwner(opts.ownerConfig ?? {}, opts.gh ?? unresolvableGh, canonical);
  if (!ownerResolution.resolved) {
    throw landGateError(
      'owner-identity-unresolved',
      'landSpec: identity is unresolved — spec cannot be authored without a known owner. ' +
        'To resolve, either: (1) configure `spec_owner` in ~/.ai-conductor/config.yml, or ' +
        '(2) run `gh auth login` to authenticate.',
    );
  }
  const specOwner = ownerResolution.id;

  // 3. Identify candidate artifacts inside the worktree. The AuthoringGuard is rooted
  //    at the registry canonical path (C1 cross-repo isolation, ADR-004); the worktree
  //    is a descendant of it, so every worktree/.docs path passes the guard while any
  //    path escaping the target repo is still rejected.
  const guard = new AuthoringGuard(canonical);
  const specsDir = join(worktreePath, '.docs', 'specs');
  const storiesDir = join(worktreePath, '.docs', 'stories');
  const plansDir = join(worktreePath, '.docs', 'plans');

  // Guard the dir paths (C1: must be inside target prefix).
  guard.assertWriteAllowed(specsDir);
  guard.assertWriteAllowed(storiesDir);
  guard.assertWriteAllowed(plansDir);

  // Resolve the work track (adr-2026-06-29-explore-prd-split-track-in-explore/adr-2026-06-29-track-marker-location): a PRD/spec is required only on the
  // PRODUCT track. Technical-only features carry acceptance criteria in stories
  // and have no PRD. Track is read from `.docs/track/<slug>.md` (written by
  // /explore); a missing marker defaults to `product` (back-compat).
  const ideaFiles = await resolveIdeaFiles(worktreePath, canonical);
  const baseDocsPaths = await listDocsPathsAtMergeBase(worktreePath, canonical);
  const draftAmendmentPaths: string[] = [];
  for (const path of ideaFiles) {
    const normalizedPath = path.replaceAll('\\', '/');
    if (baseDocsPaths.has(normalizedPath) || !normalizedPath.endsWith('.md')) continue;
    try {
      if (findDraftAmendmentNoteLines(await readFile(join(worktreePath, normalizedPath), 'utf-8')).length > 0) {
        draftAmendmentPaths.push(normalizedPath);
      }
    } catch (error) {
      // A deleted path may appear in the branch diff but cannot contain a note.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (draftAmendmentPaths.length > 0) {
    throw landGateError(
      'draft-amendment-note',
      `landSpec: draft artifacts contain dated amendment notes: ${draftAmendmentPaths.sort().join(', ')}. ` +
        'Fold the correction into the artifact text, removing the obsolete text, before landing.',
    );
  }
  const featureSlug = slugify(idea);
  const featureFiles = await resolveFeatureFiles(worktreePath, canonical, ideaFiles, featureSlug);
  const trackDir = join(worktreePath, '.docs', 'track');
  const trackFile = await pickIdeaFile(trackDir, featureFiles);
  const track = parseTrack(trackFile ? await readFile(trackFile, 'utf-8') : null) ?? 'product';
  const specRequired = track === 'product';

  // 4. C2: require stories + plan always; spec only on the product track.
  const specFile = await pickIdeaFile(specsDir, featureFiles);
  const storiesFile = await pickIdeaFile(storiesDir, featureFiles);
  const planFile = await pickIdeaFile(plansDir, featureFiles);

  if ((specRequired && !specFile) || !storiesFile || !planFile) {
    const missing: string[] = [];
    if (specRequired && !specFile) missing.push('spec (product track)');
    if (!storiesFile) missing.push('stories');
    if (!planFile) missing.push('plan');
    throw landGateError(
      'required-artifacts-missing',
      `landSpec: required artifact ${missing.join(', ')} ${missing.length === 1 ? 'file is' : 'files are'} missing ` +
        `in ".docs/" under "${worktreePath}". Run the /explore, /prd (product track), /stories, /plan skills first.`,
    );
  }

  // Guard the file paths (C1). spec may be absent on the technical track.
  if (specFile) guard.assertWriteAllowed(specFile);
  guard.assertWriteAllowed(storiesFile);
  guard.assertWriteAllowed(planFile);

  // 4b. Read contents and validate. The spec is validated only when present
  // (always present on product; absent on technical).
  const storiesContent = await readFile(storiesFile, 'utf-8');
  const planContent = await readFile(planFile, 'utf-8');

  if (specFile) {
    validateArtifactContent('spec', await readFile(specFile, 'utf-8'), idea);
  }
  validateArtifactContent('stories', storiesContent, idea);
  validateArtifactContent('plan', planContent, idea);

  const protectedTargetViolations = scanPlanProtectedTargets(planContent, planStem(planFile));
  if (protectedTargetViolations.length > 0) {
    const targets = protectedTargetViolations.map(({ taskId, path }) => `Task ${taskId}: ${path}`).join(', ');
    throw landGateError(
      'plan-protected-targets',
      `landSpec: plan targets sealed artifacts owned by another feature: ${targets}. ` +
        'Amend accepted artifacts during DECIDE, then re-author the plan.',
    );
  }

  const doneWhenViolations = validatePlanDoneWhen(planContent);
  if (doneWhenViolations.length > 0) {
    const violations = doneWhenViolations
      .map(({ taskId, reason, check }) => {
        const description =
          reason === 'missing'
            ? 'no Done when: block'
            : reason === 'malformed-test-tag'
              ? `an invalid Done when check (${check ?? '(missing check)'}; ${reason})`
              : `an invalid Done when: block (${reason})`;
        const attribution = isEngineAppendedRemediationTaskId(taskId)
          ? ' (engine-appended: the engine wrote this remediation block; fix the engine rather than re-authoring the plan)'
          : '';
        return `plan task ${taskId} has ${description}${attribution}`;
      })
      .join('; ');
    throw landGateError('plan-done-when', `landSpec: ${violations}`);
  }

  const taskCountValidation = validatePlanTaskCount(planContent);
  if (taskCountValidation?.kind === 'unauthorized' || taskCountValidation?.kind === 'malformed') {
    const declarationProblem =
      taskCountValidation.kind === 'unauthorized'
        ? 'no scope exception declaration was provided'
        : 'the scope exception declaration is malformed';
    throw landGateError(
      'plan-task-count',
      `landSpec: plan has ${taskCountValidation.taskCount} addressable tasks, reaching hard-stop ` +
        `boundary ${PLAN_TASK_HARD_STOP_BOUNDARY}; ${declarationProblem}.`,
    );
  }

  const planSlicesValidation = validatePlanSlices(planContent);
  if (planSlicesValidation.kind === 'invalid') {
    throw landGateError(
      'plan-slices',
      `landSpec: ${planSlicesValidation.violations.map(({ message }) => message).join('; ')}`,
    );
  }

  const planDependencyViolations = validatePlanDependencies(planContent);
  if (planDependencyViolations.length > 0) {
    throw landGateError(
      'plan-dependencies',
      `landSpec: ${planDependencyViolations.map(({ message }) => message).join('; ')}`,
    );
  }

  // Land and daemon discovery must agree on the exact stories artifact. Resolve
  // the plan's reference with the same machinery backlog discovery uses, then
  // compare it to the idea-scoped artifact selected above. This prevents a
  // valid but unrelated stories file from allowing an undispatchable plan to
  // land (including malformed Markdown-link references).
  const planRepoPath = relative(worktreePath, planFile).replaceAll('\\', '/');
  const storiesRepoPath = relative(worktreePath, storiesFile).replaceAll('\\', '/');
  const referencedStoriesPath = resolvePlanStoriesPath(planRepoPath, planContent);
  if (referencedStoriesPath !== storiesRepoPath) {
    throw landGateError(
      'plan-stories-reference',
      `landSpec: plan Stories reference does not resolve to the selected stories artifact ` +
        `"${storiesRepoPath}" (resolved: ${referencedStoriesPath ?? 'invalid'}). ` +
        'Use a repo-relative path, an inline-code path, or a Markdown link whose target resolves to that artifact; ' +
        'each form may be followed by a trailing annotation.',
    );
  }

  // 4c. Stories MUST carry the canonical approval marker — not merely "not DRAFT".
  // validateArtifactContent only rejects DRAFT/empty/stub, so a stories file with
  // NO status line lands fine here yet is skipped FOREVER by the daemon (which
  // requires "Status: Accepted"). Require the marker at land time so that
  // mismatch can never reach a silently-skipping daemon. (Applied to stories
  // only — the PRD/spec uses "Status: Approved" and the plan has no status.)
  if (!isStoriesApproved(storiesContent)) {
    throw landGateError(
      'stories-not-approved',
      'landSpec: stories artifact is not approved — it must declare "Status: Accepted" ' +
        '(and no "Status: DRAFT"). Run the /stories skill and approve before landing.',
    );
  }

  // Accepted stories are executable input for criterion coverage and later
  // dispatch. Approval alone cannot make a story with no derivable criterion
  // readable, so refuse it before any downstream gate or landing write.
  const readability = assessAcceptedStoryReadability(storiesContent);
  const unreadableStory = readability.stories.find((story) => !story.readable);
  if (unreadableStory) {
    throw landGateError(
      'stories-unreadable',
      `landSpec: accepted stories contain an unreadable Story ${unreadableStory.id ?? 'unnamed'}. ` +
        'Each criterion must be one single-line Given/When/Then bullet under a headed Happy Path or Negative Paths section. ' +
        'Amend the stories artifact before landing.',
    );
  }

  // 4d. Tier-conditional DECIDE completeness. The engineer authors the full
  //     DECIDE phase; the daemon pre-seeds conflict_check + architecture_* as
  //     done and reads the tier from `.docs/complexity/`. Enforce that what the
  //     engineer CLAIMED (the tier) matches what it produced, so a non-Small
  //     spec can never reach the daemon missing conflict-check or architecture.
  const complexityDir = join(worktreePath, '.docs', 'complexity');
  const decisionsDir = join(worktreePath, MANIFEST_KIND_LOCATIONS.decision.directory);
  const complexityFile = await pickIdeaFile(complexityDir, featureFiles);
  const tier = complexityFile ? parseComplexityTier(await readFile(complexityFile, 'utf-8')) : undefined;

  let conflictsFile: string | null = null;
  if (tier && tier !== 'S') {
    conflictsFile = await pickIdeaFile(join(worktreePath, '.docs', 'conflicts'), featureFiles);
    const architectureFile = await pickIdeaFile(join(worktreePath, '.docs', 'architecture'), featureFiles);
    const reviewFile = await pickIdeaFile(decisionsDir, featureFiles);
    const missing: string[] = [];
    if (!conflictsFile) missing.push('conflicts');
    if (!architectureFile) missing.push('architecture');
    if (!reviewFile) missing.push('decisions (architecture-review/ADRs)');
    if (missing.length > 0) {
      throw landGateError(
        'tier-artifacts-missing',
        `landSpec: complexity tier is "${tier}" (non-Small) but required DECIDE artifact ` +
          `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing in ".docs/". ` +
          'Run /conflict-check, /architecture-diagram, and /architecture-review before landing.',
      );
    }
    if (architectureFile && extractMermaidBlocks(await readFile(architectureFile, 'utf-8')).length === 0) {
      throw landGateError(
        'architecture-mermaid-missing',
        `landSpec: non-Small architecture artifact "${architectureFile}" is missing a fenced mermaid diagram. ` +
          'Regenerate the diagram through /architecture-diagram before landing.',
      );
    }
  }

  if (planSlicesValidation.kind === 'sliced') {
    const configResult = await loadConfig(canonical);
    if (!configResult.ok && configResult.error.type !== 'missing') {
      throw landGateError('stacked-delivery', `landSpec: project config is invalid: ${configResult.error.message}`);
    }
    if (configResult.ok && configResult.config.stacked_prs?.enabled === true) {
      const complexityContent = complexityFile ? await readFile(complexityFile, 'utf-8') : null;
      const ownership = deriveStoryOwnership(
        planContent,
        planSlicesValidation.slices,
        new Set(splitStoryBlocks(storiesContent).flatMap(({ id }) => (id === undefined ? [] : [id]))),
      );
      const eligibility = evaluateStackEligibility({
        tier,
        signoff: parseStackedDeliverySignoff(complexityContent) === 'approved' ? 'approved' : undefined,
        slicePositions: planSlicesValidation.slices.map(({ position }) => position),
        maxSlices: configResult.config.stacked_prs.max_slices ?? 1,
        regionCoupledSteps: customStepsInPerChildRegion(buildStepRegistry(configResult.config)),
        complexityPath: complexityFile
          ? relative(worktreePath, complexityFile).replaceAll('\\', '/')
          : `.docs/complexity/${planStem(planFile)}.md`,
      });
      const reasons = [
        ...(ownership.kind === 'invalid' ? ownership.violations.map(({ message }) => message) : []),
        ...(eligibility.kind === 'ineligible' ? eligibility.reasons : []),
      ];
      if (reasons.length > 0) {
        throw landGateError('stacked-delivery', `landSpec: ${reasons.join('; ')}`);
      }
    }
  }

  // An applicability marker is an optional DECIDE artifact. Its declaration
  // semantics are validated here, at the same seam that admits every other
  // DECIDE artifact. A project config is deliberately loaded from the target
  // only: user-level settings must never change a project's pipeline.
  const applicabilityFiles = await listIdeaFiles(join(worktreePath, '.docs', 'applicability'), featureFiles);
  if (applicabilityFiles.length > 0) {
    const configResult = await loadConfig(canonical);
    const config = configResult.ok ? configResult.config : undefined;
    const customStepNames = Object.entries(config?.steps ?? {}).flatMap(([name, step]) =>
      !ALL_STEPS.some((candidate) => candidate.name === name) && step?.at !== 'before_build_pre_check' ? [name] : [],
    );
    for (const applicabilityFile of applicabilityFiles) {
      const applicabilityPath = relative(worktreePath, applicabilityFile).replaceAll('\\', '/');
      if (basename(applicabilityFile, '.md') !== featureSlug) {
        throw landGateError(
          'artifact-stem-mismatch',
          `landSpec: feature-scoped artifact stems do not match the feature: ${applicabilityPath}: ` +
            `expected stem "${featureSlug}" (plan-stem)`,
        );
      }
      const validation = validateApplicability(await readFile(applicabilityFile, 'utf-8'), {
        enabled: resolveFeatureApplicabilityConfig(config).enabled,
        customStepNames,
      });
      if (!validation.ok) {
        const { kind, line, step } = validation.error;
        throw landGateError(
          'applicability-invalid',
          `landSpec: applicability marker "${applicabilityPath}" is invalid: ${kind}` +
            `${step ? ` for step "${step}"` : ''} at line ${line}.`,
        );
      }
    }
  }

  // The coherence gate below reads `.docs/coherence/<plan-stem>.md` BY NAME, so
  // a coherence artifact this idea authored under another feature's stem is
  // invisible to it — it can only report the expected file as missing, never
  // the misnamed one it is looking straight past. Validate it here, through the
  // same feature-stem contract as every other feature-scoped family, so no
  // artifact family keeps a private naming path.
  await pickIdeaFile(join(worktreePath, '.docs', 'coherence'), featureFiles);

  // Validate EVERY current-feature file in each feature-scoped family, not the
  // single `pickIdeaFile` pick. The picks above deliberately reduce a family to
  // its newest file so the gates have one artifact to read, but land stages every
  // `.docs/` file the idea authored (see the `git add` below). Validating only the
  // pick lets a stale mismatched sibling ride along beside a conforming newest
  // file and land unvalidated — exactly the ambiguity forward-walk resolution
  // fails on later (#1743).
  // Enumeration depth comes from each family's own artifact contract: a family
  // whose pattern matches descendants (`stories` is `.docs/stories/**\/*.md`) is
  // walked recursively, so a nested artifact cannot be staged unvalidated.
  const familyPaths = async (step: StepName, dir: string): Promise<string[]> =>
    (
      await listIdeaFiles(dir, featureFiles, {
        recursive: featureArtifactPatternsAreRecursive(step),
      })
    ).map((file) => relative(worktreePath, file));

  const artifactStemViolations = validateFeatureArtifactStems(
    [
      { step: 'prd', paths: await familyPaths('prd', specsDir) },
      { step: 'stories', paths: await familyPaths('stories', storiesDir) },
      { step: 'plan', paths: await familyPaths('plan', plansDir) },
      {
        step: 'conflict_check',
        paths: await familyPaths('conflict_check', join(worktreePath, '.docs', 'conflicts')),
      },
      {
        step: 'coherence_check',
        paths: await familyPaths('coherence_check', join(worktreePath, '.docs', 'coherence')),
      },
      {
        step: 'plan_review',
        paths: await familyPaths('plan_review', join(worktreePath, '.docs', 'plan-review')),
      },
    ],
    featureSlug,
  );
  if (artifactStemViolations.length > 0) {
    const violations = artifactStemViolations
      .map(
        ({ path, expectedStem, strategy }) =>
          `${path.replaceAll('\\', '/')}: expected stem "${expectedStem}" (${strategy})`,
      )
      .join('; ');
    throw landGateError(
      'artifact-stem-mismatch',
      `landSpec: feature-scoped artifact stems do not match the feature: ${violations}`,
    );
  }

  // 4e. ADR hard gates — no spec lands with an unapproved ADR (mirrors the
  //     conduct architecture-review gate). The citability rung applies only to
  //     ADRs this spec added or changed; legacy ADRs remain backwards-compatible.
  const changedAdrPaths = new Set(
    [...ideaFiles, ...(await collectChangedDocsMarkdown(worktreePath)).map((path) => relative(worktreePath, path))]
      .map((path) => path.replaceAll('\\', '/'))
      .filter((path) => /^\.docs\/decisions\/adr-.*\.md$/i.test(path)),
  );
  const defaultBranch = await deriveDefaultBranch(canonical);
  const { stdout: mergeBaseOut } = await execFile('git', ['merge-base', 'HEAD', defaultBranch], { cwd: worktreePath });
  const mergeBase = mergeBaseOut.trim();
  const baseAdrPaths = new Set<string>();
  try {
    const { stdout } = await execFile('git', ['ls-tree', '-r', '--name-only', mergeBase, '--', '.docs/decisions'], {
      cwd: worktreePath,
    });
    for (const path of stdout.split('\n')) {
      if (path !== '') baseAdrPaths.add(path.replaceAll('\\', '/'));
    }
  } catch {
    // A missing tree is equivalent to no pre-existing ADRs.
  }
  const unapprovedAdrs: Array<{ path: string; found: string | null }> = [];
  const uncitableAdrs: string[] = [];
  const nonCanonicalNewAdrs: string[] = [];
  for (const adrFile of await listAdrFiles(decisionsDir)) {
    const adrPath = relative(worktreePath, adrFile).replaceAll('\\', '/');
    const adrContent = await readFile(adrFile, 'utf-8');
    const approval = adrApprovalStatus(adrContent);
    if (!approval.approved) unapprovedAdrs.push({ path: adrFile, found: approval.found });
    if (approval.approved && changedAdrPaths.has(adrPath)) {
      const parsed = parseAdrDecisions(adrContent);
      if (parsed.kind !== 'decisions' || parsed.ids.size === 0) uncitableAdrs.push(adrFile);
    }
    if (changedAdrPaths.has(adrPath) && !baseAdrPaths.has(adrPath) && !isCanonicalAdrFilename(basename(adrFile))) {
      nonCanonicalNewAdrs.push(adrFile);
    }
  }
  if (unapprovedAdrs.length > 0) {
    const offenders = unapprovedAdrs
      .map(({ path, found }) => `${path} (${found === null ? 'no status declaration' : `status "${found}"`})`)
      .join('; ');
    throw landGateError(
      'adr-not-approved',
      `landSpec: ADRs are not approved: ${offenders}. All ADRs must be ` +
        'APPROVED before landing. Approve the ADRs via /architecture-review, then land.',
    );
  }
  if (uncitableAdrs.length > 0) {
    throw landGateError(
      'adr-uncitable-decision',
      `landSpec: approved ADRs have no citable decision: ${uncitableAdrs.join('; ')}. ` +
        'Each added or changed APPROVED ADR must declare at least one citable decision before landing.',
    );
  }
  if (nonCanonicalNewAdrs.length > 0) {
    throw landGateError(
      'adr-filename',
      `landSpec: newly added ADRs must use canonical filenames: ${nonCanonicalNewAdrs.join('; ')}. ` +
        'Required format: adr-YYYY-MM-DD-lowercase-hyphenated-slug.md.',
    );
  }
  const ledgerEvaluation = await evaluateAdrAssumptionLedgers({
    worktreePath,
    baseRef: defaultBranch,
    mergeBase,
  });
  if (ledgerEvaluation.kind === 'merge-base-unresolved') {
    throw landGateError(
      'adr-assumption-ledger',
      `landSpec: ADR assumption-ledger evaluation could not resolve the merge base: ${ledgerEvaluation.detail}. ` +
        'Ensure the feature branch has a resolvable merge base before landing.',
    );
  }
  if (ledgerEvaluation.failures.length > 0) {
    const offenders = ledgerEvaluation.failures
      .flatMap(({ path, diagnostics }) =>
        diagnostics.map(
          (diagnostic) => `${path}: ${diagnostic.rule}${diagnostic.entryId ? ` (${diagnostic.entryId})` : ''}`,
        ),
      )
      .join('; ');
    throw landGateError(
      'adr-assumption-ledger',
      `landSpec: ADR assumption ledgers are invalid: ${offenders}. ` +
        "Repair each ADR using the template's ## Assumptions section before landing.",
    );
  }
  const addedDecisionRecords = await collectAddedDecisionCorpusPaths(
    worktreePath,
    mergeBase,
    MANIFEST_KIND_LOCATIONS.decision.directory,
  );
  const offShapeRecords = addedDecisionRecords.filter((path) => !matchesKnownShape(basename(path)));
  if (offShapeRecords.length > 0) {
    const acceptedShapes = DECISION_RECORD_SHAPES.map((shape) =>
      'prefix' in shape ? `${shape.prefix}*` : shape.filename,
    ).join(', ');
    throw landGateError(
      'decision-record-shape',
      `landSpec: newly added decision records have unknown shapes: ${offShapeRecords.join('; ')}. ` +
        `Accepted shapes: ${acceptedShapes}.`,
    );
  }
  // 4e2. Coherence gate (DECIDE artifact coherence check): the traceability
  //     mapping (outcomes -> FRs -> stories -> tasks) authored by
  //     /coherence-check must be present, parseable, cross-checked against
  //     the real artifacts, and gap-free (or fully waived) before landing.
  //     Disengages entirely for tier S and for legacy change sets that
  //     predate the /coherence-check step (no `.docs/coherence/` signal in
  //     this idea's diff) — all logic lives in coherence-validator.ts /
  //     coherence-waiver.ts; this is the single call-site block.
  const markerSlug = planStem(planFile);
  let stagedOutcomes = await readStagedIntakeOutcomes(worktreePath);
  if (!stagedOutcomes.required && stagedOutcomes.sourceRef === null) {
    // Fallback (FR-2): the gitignored .pipeline/ staging file is absent —
    // possibly because it was never written (broken --source-ref wiring) or
    // was lost on worktree recreation (#497). Fall back to the committed
    // .docs/intake/<planStem>.md marker, which carries the same bullets.
    stagedOutcomes = await readCommittedIntakeOutcomes(worktreePath, markerSlug);
  }
  try {
    await runCoherenceGate({
      worktreePath,
      canonicalPath: canonical,
      tier,
      track,
      sourceRef,
      planStem: markerSlug,
      storiesText: storiesContent,
      planText: planContent,
      prdText: specFile ? await readFile(specFile, 'utf-8') : null,
      outcomeBullets: stagedOutcomes.bullets,
      ideaFiles,
      guard,
      gh: opts.gh,
    });
  } catch (error) {
    throw landGateError('coherence', error instanceof Error ? error.message : String(error));
  }
  try {
    await runPlanReviewGate({
      worktreePath,
      canonicalPath: canonical,
      planStem: markerSlug!,
      tier: tier!,
      planText: planContent,
      storiesText: storiesContent,
    });
  } catch (error) {
    throw landGateError('plan-review', error instanceof Error ? error.message : String(error));
  }

  // D6: intake land is the sole blocking dependency-read path.  Markerless
  // lands remain offline, but still validate accidental decision flags here so
  // the normal land-gate rejection event is emitted by the CLI.
  const acceptedDependencies = opts.acceptedDependencies ?? [];
  const declinedDependencies = opts.declinedDependencies ?? [];
  const emptyProposalResult = { kind: 'computed' as const, proposals: [], satisfied: [], advisory: [] };
  // Native dependency edges exist only for GitHub issue references.  Other
  // tracker refs (for example Jira keys) retain their established no-op land
  // behavior; dependency flags against them are still rejected below.
  const dependencySourceRef = parseSourceRef(sourceRef) ? sourceRef : undefined;
  const proposalResult = dependencySourceRef
    ? await computeLandDependencyProposals({
        sourceRef: dependencySourceRef,
        planText: planContent,
        gh:
          opts.gh ??
          (async () => {
            throw new Error('tracker runner unavailable');
          }),
        git: opts.dependencyGit ?? (async () => ({ exitCode: 1, stdout: '', stderr: '' })),
        cwd: canonical,
        baseRef: defaultBranch,
      })
    : emptyProposalResult;
  const dependencyDecision = decideLandDependencies({
    sourceRef: dependencySourceRef,
    proposalResult,
    accepted: acceptedDependencies,
    declined: declinedDependencies,
    skipReason: opts.skipDependencyCheck,
  });
  const dependency = { proposals: proposalResult, decision: dependencyDecision };
  if (dependencyDecision.kind === 'refused-undecided') {
    throw landGateError(
      'dependency-proposals-undecided',
      `${dependencyDecision.message}${dependencyDecision.skipUnused ? `\n${dependencyDecision.skipUnused}` : ''}`,
      dependency,
    );
  }
  if (dependencyDecision.kind === 'refused-unavailable') {
    throw landGateError('dependency-check-unavailable', dependencyDecision.message, dependency);
  }
  if (dependencyDecision.kind === 'invalid') {
    throw landGateError('dependency-decisions-invalid', dependencyDecision.message, dependency);
  }

  // 4f. Mermaid render hard gate (#810). Broken diagrams shipped because the
  //     render-check was skill prose (not enforced) and fail-opened when mmdc
  //     was absent. Enforce it deterministically at the land seam, fail-closed:
  //     every mermaid block in THIS idea's authored `.docs/**/*.md` MUST render,
  //     and if diagrams are present but cannot be validated (mmdc missing), the
  //     land is refused rather than silently passing an unvalidated diagram.
  //     Scoped to git-changed files so inherited historical diagrams from the
  //     target's `.docs/` history are never re-litigated (see helper).
  const renderDeps = opts.renderDeps ?? defaultRenderDeps(() => {});
  for (const mdFile of await collectChangedDocsMarkdown(worktreePath)) {
    const mdContent = await readFile(mdFile, 'utf-8');
    const check = await checkDiagramsForFile(mdContent, renderDeps, planStem(mdFile));
    if (check.status === 'errors') {
      const first = check.failures[0];
      const firstLine = (first?.error ?? 'parse error').split('\n').find((l) => /error/i.test(l));
      throw landGateError(
        'mermaid-render',
        `landSpec: mermaid diagram ${first?.index ?? '?'} in "${mdFile}" fails to render — ` +
          `${(firstLine ?? first?.error ?? 'parse error').trim()}. Fix the diagram(s) ` +
          '(run `conduct render-diagrams --check <file>`), then re-run land.',
      );
    }
    if (check.status === 'tool-missing') {
      throw landGateError(
        'mermaid-tool-missing',
        `landSpec: "${mdFile}" contains ${check.total} mermaid diagram(s) that cannot be ` +
          'validated — @mermaid-js/mermaid-cli (mmdc) is not installed. Install it so diagrams ' +
          'are verified to render before landing (bin/install mermaid preset, or ' +
          '`npm i -g @mermaid-js/mermaid-cli`).',
      );
    }
  }

  // A Composer run record is the durable authority for DECIDE acceptance. It
  // is intentionally checked only after every established land gate above has
  // passed, so it narrows delivery without changing their rejection precedence.
  const runRecordPath = `${COMPOSER_RUN_RECORD_DIRECTORY}/${featureSlug}.json`;
  const runRecord = await resolveLandRunRecord(worktreePath, runRecordPath);
  if (runRecord !== null) {
    const currentArtifacts = await digestRunRecordArtifacts(worktreePath, ideaFiles, runRecordPath);
    const classification = classifyArtifacts(runRecord.record, currentArtifacts);
    if (classification.draft.length > 0 || classification.needsReconfirm.length > 0) {
      const drafts = classification.draft
        .map(({ path, step }) => (step === undefined ? path : `${path} (${step} is draft)`))
        .join(', ');
      const reconfirmation =
        classification.needsReconfirm.length === 0
          ? ''
          : `; ${classification.needsReconfirm.join(', ')} ${classification.needsReconfirm.length === 1 ? 'needs' : 'need'} reconfirmation`;
      throw landGateError(
        'unaccepted-draft',
        `landSpec: unaccepted Composer run artifacts: ${drafts || 'none'}${reconfirmation}. ` +
          'Accept the draft artifacts and reconfirm dependent steps before landing.',
      );
    }
    if (runRecord.current) {
      await execFile('git', ['rm', '--', runRecordPath], { cwd: worktreePath });
    }
  }

  // 5. Commit in place on the worktree's branch. The branch already exists (it is the
  //    worktree's checked-out branch) — no `checkout -b`, no `checkout back`, and the
  //    primary working tree is never touched (FR-2). On failure we leave the worktree
  //    for inspection (FR-6) and never delete its branch.
  const slug = featureSlug;
  const { stdout: headRef } = await execFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: worktreePath,
  });
  const branch = headRef.trim();

  // Persist the intake origin + owner alongside the spec (inside the worktree) so both
  // survive the spec-PR merge and reach the daemon. The owner is already resolved above
  // (fail-closed gate at step 2a), so specOwner is guaranteed to be non-null here.
  let stagedOutcomesContent: string | null = null;
  try {
    stagedOutcomesContent = await readFile(join(worktreePath, INTAKE_OUTCOMES_RELATIVE_PATH), 'utf-8');
  } catch {
    // No staged outcomes (e.g. chat/CLI-originated idea) — marker carries none.
  }
  const intakeMarker = await writeIntakeMarker(
    worktreePath,
    markerSlug,
    sourceRef,
    specOwner,
    guard,
    stagedOutcomesContent,
  );

  // Land is the manifest's only writer. Rebuild from the current change set,
  // rather than treating a prior manifest as input: it may be stale, malformed,
  // or name another feature, and a re-land after a deletion must remove the
  // vanished entry. ADRs are repository-scoped, so retain only changed ADRs
  // that still exist in this worktree.
  const manifestSlug = markerSlug;
  const manifestRepoPath = featureManifestPath(manifestSlug);
  const manifestFile = join(worktreePath, manifestRepoPath);
  const priorManifest = await readPriorManifest(manifestFile, manifestRepoPath, manifestSlug);
  const presentFeatureFiles = await existingDocsPaths(worktreePath, featureFiles);
  if (intakeMarker !== null) {
    presentFeatureFiles.add(relative(worktreePath, intakeMarker).replaceAll('\\', '/'));
  }
  const presentChangedAdrPaths = await existingDocsPaths(worktreePath, changedAdrPaths);
  const rebuiltManifest = buildFeatureManifest(manifestSlug, presentFeatureFiles, presentChangedAdrPaths);
  const renderedManifest = renderFeatureManifest(rebuiltManifest);
  const manifestChanged = priorManifest.raw !== renderedManifest;
  const manifestDir = join(worktreePath, '.docs', manifestSlug);
  guard.assertWriteAllowed(manifestDir);
  guard.assertWriteAllowed(manifestFile);
  await mkdir(manifestDir, { recursive: true });
  await writeFile(manifestFile, renderedManifest, 'utf8');
  const previousEntryKeys = new Set(priorManifest.entries.map(({ kind, path }) => `${kind}\u0000${path}`));
  const added = rebuiltManifest.artifacts.filter(({ kind, path }) => !previousEntryKeys.has(`${kind}\u0000${path}`));

  // Stage ONLY the `.docs` tree (never `add -A`): the per-idea worktree holds exactly
  // this idea's artifacts, so the commit is idea-scoped and no foreign untracked file
  // can bleed in (FR-9). Commit in place on the worktree's branch — no checkout of the
  // primary tree (FR-2). The plan-review record was verified above and stays
  // uncommitted: nothing downstream reads it from a merged spec.
  await execFile('git', ['add', '--', '.docs', `:(exclude)${PLAN_REVIEW_ARTIFACT_DIR}`], { cwd: worktreePath });
  const hasStagedDocs = await execFile('git', ['diff', '--cached', '--quiet'], { cwd: worktreePath })
    .then(() => false)
    .catch((error: { code?: number }) => {
      if (error.code === 1) return true;
      throw error;
    });
  if (hasStagedDocs) {
    await execFile('git', ['commit', '-m', composeSpecCommitMessage(idea, track, tier, storiesContent, planContent)], {
      cwd: worktreePath,
      env: withEngineCommitEnv(),
    });
  }

  return {
    slug,
    branch,
    repoPath: worktreePath,
    manifestChanged,
    added,
    ...(dependencySourceRef ? { dependency: { proposals: proposalResult, decision: dependencyDecision } } : {}),
  };
}

interface LandRunRecord {
  readonly record: RunRecord;
  /** A present record is stripped into this land commit; a historical one is read-only. */
  readonly current: boolean;
}

/** Find the land commit that removed a Composer run record, if this branch has one. */
export async function findComposerRunRecordRemovalCommit(
  worktreePath: string,
  recordPath: string,
): Promise<string | undefined> {
  try {
    const { stdout } = await execFile('git', ['log', '--format=%H', '--diff-filter=D', '--', recordPath], {
      cwd: worktreePath,
    });
    return stdout.split('\n').find((line) => line.length > 0);
  } catch {
    return undefined;
  }
}

/** Resolve the current record, or the parent of its most recent removal commit on a re-land. */
async function resolveLandRunRecord(worktreePath: string, recordPath: string): Promise<LandRunRecord | null> {
  try {
    return { record: parseRunRecord(await readFile(join(worktreePath, recordPath), 'utf8')), current: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw landGateError(
        'unaccepted-draft',
        `landSpec: Composer run record "${recordPath}" is invalid: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const stripCommit = await findComposerRunRecordRemovalCommit(worktreePath, recordPath);
  if (stripCommit === undefined) return null;

  try {
    const { stdout } = await execFile('git', ['show', `${stripCommit}^:${recordPath}`], { cwd: worktreePath });
    return { record: parseRunRecord(stdout), current: false };
  } catch (error) {
    throw landGateError(
      'unaccepted-draft',
      `landSpec: unable to read Composer run record before removal commit ${stripCommit}: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** D3 excludes engine bookkeeping from digest acceptance; every other changed DECIDE artifact is bound. */
async function digestRunRecordArtifacts(
  worktreePath: string,
  ideaFiles: Iterable<string>,
  recordPath: string,
): Promise<ArtifactDigest[]> {
  const artifacts: ArtifactDigest[] = [];
  for (const rawPath of ideaFiles) {
    const path = rawPath.replaceAll('\\', '/');
    if (!isRunRecordArtifactPath(path, recordPath)) continue;
    try {
      artifacts.push(digestArtifact(path, await readFile(join(worktreePath, path))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // A missing accepted path remains absent so classifyArtifacts marks it draft.
    }
  }
  return artifacts;
}

function isRunRecordArtifactPath(path: string, recordPath: string): boolean {
  return (
    path.startsWith('.docs/') &&
    path !== recordPath &&
    !path.startsWith(`${COMPOSER_RUN_RECORD_DIRECTORY}/`) &&
    !path.startsWith('.docs/intake/') &&
    !path.startsWith('.docs/plan-review/') &&
    path !== '.docs/coherence/.gitkeep' &&
    !/^\.docs\/[^/]+\/manifest\.json$/.test(path)
  );
}

/** Keep only change-set paths that are currently present. `resolveIdeaFiles` includes
 * deletions so the gates can validate the full diff, whereas a rebuilt manifest must
 * describe only durable files that can be read after this land. */
async function existingDocsPaths(worktreePath: string, paths: Iterable<string>): Promise<Set<string>> {
  const present = new Set<string>();
  for (const rawPath of paths) {
    const path = rawPath.replaceAll('\\', '/');
    if (!path.startsWith('.docs/')) continue;
    try {
      await access(join(worktreePath, path));
      present.add(path);
    } catch {
      // A deleted path is deliberately absent from the rebuilt manifest.
    }
  }
  return present;
}

/** A malformed or mismatched manifest is not a land gate: it is overwritten by
 * the deterministic rebuild. Only a valid prior manifest contributes to the
 * registration delta reported to the caller, while its raw bytes still determine
 * whether the rebuild changed the manifest. */
async function readPriorManifest(
  manifestFile: string,
  manifestRepoPath: string,
  slug: string,
): Promise<{ raw: string | null; entries: readonly FeatureManifestEntry[] }> {
  let raw: string;
  try {
    raw = await readFile(manifestFile, 'utf8');
  } catch {
    return { raw: null, entries: [] };
  }
  const parsed = parseFeatureManifest(raw, manifestRepoPath, slug);
  return { raw, entries: parsed.kind === 'parsed' ? parsed.manifest.artifacts : [] };
}

/** Existing paths retain their owning feature during DECIDE amendments. New paths,
 * including rename destinations, still belong to this feature and must match its stem.
 * Keep the full change set separately for ADR/coherence checks and the final commit.
 */
async function resolveFeatureFiles(
  worktreePath: string,
  canonicalPath: string,
  ideaFiles: Set<string>,
  featureSlug: string,
): Promise<Set<string>> {
  const existing = await listDocsPathsAtMergeBase(worktreePath, canonicalPath);
  const families: Array<{ step: StepName; directory: string }> = [
    { step: 'prd', directory: 'specs' },
    { step: 'stories', directory: 'stories' },
    { step: 'plan', directory: 'plans' },
    { step: 'conflict_check', directory: 'conflicts' },
    { step: 'coherence_check', directory: 'coherence' },
    { step: 'plan_review', directory: 'plan-review' },
  ];
  const amendments = validateFeatureArtifactStems(
    families.map(({ step, directory }) => ({
      step,
      paths: [...ideaFiles].filter((path) => path.startsWith(`.docs/${directory}/`) && existing.has(path)),
    })),
    featureSlug,
  );
  const featureFiles = new Set(ideaFiles);
  for (const amendment of amendments) featureFiles.delete(amendment.path);
  return featureFiles;
}

/** Return the `.docs` paths present at this worktree's merge base. Shared by
 * feature attribution and draft-artifact gates so both use the same lifecycle
 * boundary rather than independently deriving it. */
async function listDocsPathsAtMergeBase(worktreePath: string, canonicalPath: string): Promise<Set<string>> {
  const defaultBranch = await deriveDefaultBranch(canonicalPath);
  const { stdout: base } = await execFile('git', ['merge-base', 'HEAD', defaultBranch], { cwd: worktreePath });
  const { stdout: tree } = await execFile('git', ['ls-tree', '-r', '-z', base.trim(), '--', '.docs'], {
    cwd: worktreePath,
  });
  return new Set(
    tree.split('\0').flatMap((entry) => {
      const match = entry.match(/^100(?:644|755) blob [a-f0-9]+\t([\s\S]+)$/);
      return match ? [match[1].replaceAll('\\', '/')] : [];
    }),
  );
}

/** Locate the dated amendment-note form. Templates retain YYYY-MM-DD and do
 * not match; a real date makes the note an obsolete draft correction. */
export function findDraftAmendmentNoteLines(content: string): string[] {
  return content.split(/\r?\n/).filter((line) => /^\s*(?:>\s*)*\*\*Amended \d{4}-\d{2}-\d{2}\b/.test(line));
}

// ── Idea-scoped attribution (foundational helper; wired in later tasks) ───────

/**
 * Resolve the set of `.docs/`-relative paths attributable to THIS idea's worktree
 * — the union of artifacts committed on the idea's branch (since it diverged from
 * the target's default branch) and artifacts left untracked in the worktree.
 *
 * This is the attribution universe later pickers (Tasks 2-3) filter candidates
 * against, so a corpus-wide directory scan can never pick up a legacy file that
 * merely happens to live on `main`.
 *
 * @param worktreePath - cwd for all git ops (shares the target repo's object store).
 * @param canonicalPath - the target's registry canonical path, used to derive the
 *   default branch the same way the worktree primitive did at creation time.
 */
export { resolveIdeaFiles } from './spec-change-set.js';

/**
 * List EVERY artifact `.md` file in `dir` attributable to this idea — the files
 * ALSO present in `ideaFiles` (the attribution universe from `resolveIdeaFiles`),
 * sorted for deterministic reporting. `pickIdeaFile` reduces this set to one file
 * for the gates that need a single artifact; stem validation needs the whole set,
 * because land stages every `.docs/` file the idea authored, not just the pick.
 *
 * `recursive` walks descendant directories too. It is off by default because
 * `pickIdeaFile`'s consumers resolve one artifact per family from that family's
 * own directory. Stem validation turns it on for exactly the families whose
 * artifact contract is itself recursive — see
 * `featureArtifactPatternsAreRecursive`. Attribution already spans nested paths
 * (`resolveIdeaFiles` admits any `.docs/` path), so a one-level walk would leave a
 * nested artifact staged but unvalidated.
 */
export async function listIdeaFiles(
  dir: string,
  ideaFiles: Set<string>,
  options: { recursive?: boolean } = {},
): Promise<string[]> {
  try {
    await access(dir);
  } catch {
    return [];
  }

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  // ideaFiles paths are `.docs/...`-relative to the worktree root. `dir` is an
  // absolute path somewhere under `<worktreeRoot>/.docs/...`, so recover each
  // candidate's `.docs/`-relative path by slicing from the last `.docs` segment.
  const docsRel = (abs: string): string | null => {
    const normalized = abs.split('\\').join('/');
    const idx = normalized.lastIndexOf('/.docs/');
    if (idx === -1) return null;
    return normalized.slice(idx + 1);
  };

  const matches: string[] = [];
  for (const e of entries) {
    const abs = join(dir, String(e.name));
    if (e.isDirectory()) {
      if (options.recursive) matches.push(...(await listIdeaFiles(abs, ideaFiles, options)));
      continue;
    }
    if (!e.isFile() || !String(e.name).endsWith('.md')) continue;
    const rel = docsRel(abs);
    if (rel !== null && ideaFiles.has(rel)) {
      matches.push(abs);
    }
  }

  return matches.sort();
}

/**
 * Pick the artifact `.md` file in `dir` to use, restricted to files ALSO present
 * in `ideaFiles` (the attribution universe from `resolveIdeaFiles`). Zero matching
 * candidates → `null` (missing-artifact semantics, unchanged from `findNewestFile`).
 * Multiple candidates → newest mtime, but ONLY among the idea's own candidates —
 * mtime is never used to compare against a legacy file outside the attribution set.
 */
export async function pickIdeaFile(dir: string, ideaFiles: Set<string>): Promise<string | null> {
  const matches = await listIdeaFiles(dir, ideaFiles);
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];

  let newest = matches[0];
  let newestMtime = 0;
  for (const m of matches) {
    try {
      const { mtimeMs } = await import('node:fs/promises').then((mod) => mod.stat(m));
      if (mtimeMs > newestMtime) {
        newestMtime = mtimeMs;
        newest = m;
      }
    } catch {
      // ignore stat errors; keep current best
    }
  }
  return newest;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/**
 * Collect the `.docs/**\/*.md` files THIS idea authored — the new/modified
 * markdown in the worktree — for the mermaid render gate (absolute paths).
 *
 * Scoped to git-changed files ON PURPOSE (not the whole `.docs/` tree): the
 * per-idea worktree is branched off the target's default branch and inherits
 * the target's ENTIRE committed `.docs/` history (hundreds of prior specs). The
 * gate must validate only this design phase's own artifacts — never re-litigate
 * an unrelated historical diagram (which would false-fail the land and is slow
 * to re-render). `git status --porcelain` surfaces exactly the untracked/
 * modified/added set, which for a per-idea worktree is this idea's authored
 * artifacts. Mermaid can live in any of them (architecture, ADRs, review,
 * plans); files without a block resolve to `no-diagrams` cheaply.
 */
async function collectChangedDocsMarkdown(worktreePath: string): Promise<string[]> {
  // `--untracked-files=all` (-uall) expands untracked directories to individual
  // files — without it, an entirely-untracked `.docs/` collapses to a single
  // `?? .docs/` entry and no per-file `.md` path is surfaced.
  const { stdout } = await execFile('git', ['status', '--porcelain', '--untracked-files=all', '--', '.docs'], {
    cwd: worktreePath,
  });
  const out = new Set<string>();
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue;
    // porcelain: `XY <path>`; a rename is `R  old -> new` — take the new path.
    let path = line
      .slice(3)
      .trim()
      .replace(/^"(.*)"$/, '$1');
    if (path.includes(' -> ')) path = path.split(' -> ')[1].replace(/^"(.*)"$/, '$1');
    if (/^\.docs\/.*\.md$/i.test(path)) {
      out.add(join(worktreePath, path));
    }
  }
  return [...out].sort();
}

/** Collect only additions, untracked files, and rename targets under the decision corpus. */
async function collectAddedDecisionCorpusPaths(
  worktreePath: string,
  mergeBase: string,
  corpusDirectory: string,
): Promise<string[]> {
  const directory = corpusDirectory.replace(/\/$/, '');
  const added = new Set<string>();
  const { stdout: committed } = await execFile(
    'git',
    ['diff', '--name-status', '-M', mergeBase, 'HEAD', '--', directory],
    { cwd: worktreePath },
  );
  for (const line of committed.split('\n')) {
    if (line === '') continue;
    const [status, ...paths] = line.split('\t');
    if (status === 'A' && paths[0]) added.add(paths[0]);
    if (status?.startsWith('R') && paths[1]) added.add(paths[1]);
  }
  const { stdout: porcelain } = await execFile(
    'git',
    ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', directory],
    { cwd: worktreePath },
  );
  const entries = porcelain.split('\0');
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry === '') continue;
    const status = entry.slice(0, 2);
    const path = entry.slice(3).replaceAll('\\', '/');
    if (status === '??' || status.includes('A') || status.includes('R')) added.add(path);
    if (status.includes('R')) {
      index += 1;
    }
  }
  return [...added].sort();
}

/**
 * List `.docs/decisions/adr-*.md` files (absolute paths). Returns [] when the
 * directory is absent or holds no ADR files.
 */
async function listAdrFiles(decisionsDir: string): Promise<string[]> {
  try {
    await access(decisionsDir);
  } catch {
    return [];
  }
  let entries;
  try {
    entries = await readdir(decisionsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && /^adr-.*\.md$/i.test(String(e.name)))
    .map((e) => join(decisionsDir, String(e.name)));
}

/** Known stub string fragments (the shipped bug). */
const STUB_PATTERN = /_Generated by engineer\._/i;

/**
 * Validate a single artifact's content per C2 rules.
 * Throws a field-named error on any violation.
 */
function validateArtifactContent(label: string, content: string, _idea: string): void {
  if (content.trim() === '') {
    throw landGateError(
      'artifact-empty',
      `landSpec: ${label} artifact is empty/blank. Run the corresponding DECIDE skill to produce real content.`,
    );
  }

  // Match "Status: DRAFT" in plain YAML (`status: draft`), markdown bold
  // (`**Status:** DRAFT`), or any variant — the DECIDE skills use different formats.
  // We match "status" followed (on the same line) by "draft", ignoring markdown
  // bold/italic markers and arbitrary whitespace/punctuation between them.
  if (/status[^:\n]*:\s*[\*_]*\s*draft/i.test(content)) {
    throw landGateError(
      'artifact-draft-status',
      `landSpec: ${label} artifact contains "Status: DRAFT" and has not been approved. ` +
        'The artifact must be accepted/approved before landing.',
    );
  }

  if (STUB_PATTERN.test(content)) {
    throw landGateError(
      'artifact-stub',
      `landSpec: ${label} artifact contains a stub/generated placeholder ("_Generated by engineer._"). ` +
        'Replace it with real content from the /stories skill before landing.',
    );
  }
}
