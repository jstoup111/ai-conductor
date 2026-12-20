import { execa } from 'execa';
import { createHash } from 'node:crypto';
import { writeFile, readFile, access, lstat, mkdir, rename, unlink } from 'node:fs/promises';
import { join, isAbsolute, relative, basename, resolve, dirname, posix } from 'node:path';
import type { CiRepairDiagnosticReason, StepName } from '../types/index.js';
import { isRegionStep, type ChildId } from './child-context.js';
import {
  isSkipVerdict,
  readVerdict,
  writeVerdict,
  type GateVerdict,
  type RebaseOperationRecord,
} from './gate-verdicts.js';
import { REBASE_RECOVERY_GENERATION_PREFIX, writeHaltMarker } from './halt-marker.js';
import type { HaltMarkerWriteResult } from './halt-marker.js';
import type { ConductorEventEmitter } from './conductor-event-emitter.js';
import { withEngineCommitEnv } from './engine-commit-env.js';
import { isPinnedEngineGitCommand, withPinnedGitConfig } from './git-pinned-config.js';
import { withDaemonCoAuthorTrailer } from './bot-co-author.js';
import { readGithubBotCredential, readGithubBotToken } from './github-bot-credential.js';
import { classifyGitPushAuthRefusal, GithubBotAuthRefusalError } from './github-bot-auth-refusal.js';
import { saveStepStatus } from './state.js';
import {
  classifyGateInvalidation,
  classifyReplayGateInvalidation,
  GATE_SURFACE,
  isTestPath,
  isReviewDocumentPath,
  projectGateSurfaces,
} from './gate-invalidation.js';
import { buildArtifactResolutionContext, resolveFeaturePlanPath, resolveFeaturePrdPaths } from './artifacts.js';
import { resolveFeatureStoriesRef } from './plan-stories-reference.js';
import { resolveFeatureArtifact, worktreeManifestSource } from './feature-manifest-source.js';
import { ALL_STEPS } from './steps.js';
import type { ProviderAttributionMetadata } from './provider-execution.js';
import { PROTECTED_ARTIFACT_SEAL_PATH, verifyProtectedArtifactSeal } from './protected-artifact-seal.js';
import {
  captureReplayIdentity,
  compareReplayTree,
  type ReplayIdentity,
  type ReplayIdentitySeed,
} from './rebase-replay.js';
import {
  matchesRebaseRecoveryAttempt,
  persistRebaseRecoveryAttempt,
  readRebaseRecoveryAttempt,
  type RebaseRecoveryAttempt,
} from './rebase-recovery-attempt.js';
import type { ReplayEvidence } from './gate-verdicts.js';
import {
  currentGateReviewCoverage,
  currentGateReviewCoverageBinding,
  currentPreservedJudgeIdentity,
  gateVerdictStillValid,
  isApplicableOriginalPass,
  replayBoundAuthorityLinks,
} from './gate-code-validity.js';
import type { ReviewCoverageBindingContext } from './gate-code-validity.js';
import { compareReviewCoverage } from './review-coverage.js';
import type { RebasePreservedCandidate, ReplayPreservationLink } from './gate-verdicts.js';
import type { RestackCause } from './restack/restack-types.js';
import {
  REBASE_REGRADE_GATES,
  computeOwnContributionDelta,
  judgeRebaseRegrade,
  type RebaseRegradeGate,
  type RebaseRegradeJudge,
} from './rebase-regrade-judgement.js';
import type { ConductorEvent } from '../types/events.js';
import {
  absentRelevantInputIdentity,
  formatRelevantInputIdentity,
  unavailableRelevantInputIdentity,
} from './relevant-input-identity.js';

const rebaseRecoveryAttemptFilesystem = { mkdir, readFile, rename, unlink, writeFile };

// ── Engine-native `rebase` loopGate (Phase 9.0) ──────────────────────────────
//
// Pure, testable helpers that rebase a daemon worktree branch onto the latest
// discovered base and classify the outcome. The conductor consumes these
// natively (no Claude dispatch) when the gate loop reaches the `rebase` step.
//
// Design keystone (ADR-001 / FR-4): the gate verdict is SATISFIED iff the
// branch is already current with the base. A genuinely stale branch must never
// report satisfied — that is the critical correctness property.

/** Minimal git runner — injected so the helpers are unit-testable without a repo. */
export interface GitRunner {
  (
    args: string[],
    opts?: {
      input?: string;
      credential?: 'operator' | 'write';
      endpoint?: 'https' | 'ssh';
      /** Per-invocation environment, merged over the ambient process environment. */
      env?: NodeJS.ProcessEnv;
    },
  ): Promise<GitResult>;
}

export interface GitResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Result of checking whether merging the base into HEAD would conflict. */
export type ProspectiveMergeResult = 'clean' | 'conflicting' | 'indeterminate';

/**
 * Classify Git's prospective merge result without modifying the worktree.
 *
 * `merge-tree --write-tree` uses exit 0 for a clean merge and 1 for conflicts;
 * every other exit is an operational failure whose mergeability is unknown.
 */
export async function classifyProspectiveMerge(git: GitRunner, baseRef: string): Promise<ProspectiveMergeResult> {
  try {
    const { exitCode } = await git(['merge-tree', '--write-tree', '--quiet', baseRef, 'HEAD']);
    if (exitCode === 0) return 'clean';
    if (exitCode === 1) return 'conflicting';
    return 'indeterminate';
  } catch {
    return 'indeterminate';
  }
}

/** A real git runner rooted at `cwd`, never throwing on non-zero exit. */
export function makeGitRunner(cwd: string): GitRunner {
  return async (
    args: string[],
    opts?: {
      input?: string;
      credential?: 'operator' | 'write';
      endpoint?: 'https' | 'ssh';
      env?: NodeJS.ProcessEnv;
    },
  ): Promise<GitResult> => {
    try {
      // Engine bookkeeping marker (#505 Task 8): any `git commit` this runner
      // spawns is engine-authored (rebase mechanics, quarantine, etc.), never
      // dispatched implementation work — mark it so the commit-msg gate
      // exempts it from the Task: trailer requirement.
      const isCommit = args[0] === 'commit';
      // Callers can safely provide per-command identity without mutating
      // process.env.  Merge it before credentials and pins so both compose
      // into the same environment handed to this git child.
      let env: NodeJS.ProcessEnv | undefined = opts?.env ? { ...process.env, ...opts.env } : undefined;
      let botToken: string | undefined;
      if (opts?.credential === 'write') {
        const credential = await readGithubBotCredential();
        if (credential.kind === 'configured') {
          if (opts.endpoint === 'ssh') throw new GithubBotAuthRefusalError('unsupported-remote-transport');
          const token = await readGithubBotToken(credential.tokenFile);
          if (token.kind === 'unavailable') throw new GithubBotAuthRefusalError('token-unavailable');
          botToken = token.token;
          env = {
            ...(env ?? process.env),
            GH_TOKEN: botToken,
            GIT_CONFIG_COUNT: '2',
            GIT_CONFIG_KEY_0: 'credential.https://github.com.helper',
            GIT_CONFIG_VALUE_0: '',
            GIT_CONFIG_KEY_1: 'credential.https://github.com.helper',
            GIT_CONFIG_VALUE_1: '!gh auth git-credential',
          };
        }
      }
      if (isPinnedEngineGitCommand(args)) {
        env = withPinnedGitConfig(env ?? process.env);
      }
      const r = await execa('git', args, {
        cwd,
        reject: false,
        ...(env ? { env } : isCommit ? { env: withEngineCommitEnv() } : {}),
        ...(opts?.input !== undefined ? { input: opts.input } : {}),
      });
      // Tolerate odd/mocked results (no object, no exitCode) → treat as failure.
      if (!r || typeof r !== 'object') {
        return { exitCode: 1, stdout: '', stderr: '' };
      }
      const result = {
        exitCode: typeof r.exitCode === 'number' ? r.exitCode : 1,
        stdout: typeof r.stdout === 'string' ? r.stdout : '',
        stderr: typeof r.stderr === 'string' ? r.stderr : '',
      };
      if (botToken !== undefined && result.exitCode !== 0 && classifyGitPushAuthRefusal({ stderr: result.stderr })) {
        throw new GithubBotAuthRefusalError('auth-refused');
      }
      return botToken === undefined
        ? result
        : {
            ...result,
            stdout: result.stdout.split(botToken).join('[redacted]'),
            stderr: result.stderr.split(botToken).join('[redacted]'),
          };
    } catch (error) {
      if (error instanceof GithubBotAuthRefusalError) throw error;
      return { exitCode: 1, stdout: '', stderr: '' };
    }
  };
}

// ── Base discovery (FR-2 / FR-3) ─────────────────────────────────────────────

/**
 * A resolved rebase base: the ref to rebase onto and whether it came from a
 * fetched origin (remote) or a local fallback. `remote` bases were
 * `git fetch`ed; `local` bases were not (no origin, or fetch failed).
 */
export interface ResolvedBase {
  /** The ref to rebase onto, e.g. `origin/main` or `main`. */
  ref: string;
  /** Where the base came from — origin's discovered default, or the local branch. */
  kind: 'remote' | 'local';
  /** The bare branch name (without `origin/`), e.g. `main` / `trunk`. */
  branch: string;
  /**
   * Why a `local` base was chosen, when it was chosen as a FALLBACK rather than
   * because the repository genuinely has no origin.
   *
   * The distinction is load-bearing for the mergeable-skip policy. `no-origin`
   * means the local branch IS the truth — nothing it could be stale against.
   * `discovery-failed` / `fetch-failed` mean an origin exists and we simply
   * could not read it, so the local branch may be arbitrarily far behind the
   * base this branch will actually be merged into. Undefined for a `remote`
   * base.
   */
  degraded?: 'no-origin' | 'discovery-failed' | 'fetch-failed';
}

/** True when this base cannot be trusted to represent what the branch merges into. */
export function isDegradedBase(base: ResolvedBase): boolean {
  return base.degraded === 'discovery-failed' || base.degraded === 'fetch-failed';
}

/**
 * origin's default branch NAME (no `origin/` prefix) from
 * `git symbolic-ref refs/remotes/origin/HEAD`, e.g. `main` / `trunk`, or null
 * if there is no origin/HEAD. This deliberately performs only a local ref
 * read: its many callers must not acquire a remote round trip.
 */
export async function originDefaultBranch(git: GitRunner): Promise<string | null> {
  const head = await git(['symbolic-ref', 'refs/remotes/origin/HEAD']);
  if (head.exitCode === 0 && head.stdout.trim()) {
    // e.g. "refs/remotes/origin/main" → "main"
    const m = head.stdout.trim().match(/^refs\/remotes\/origin\/(.+)$/);
    if (m) return m[1];
  }
  return null;
}

/**
 * Discover origin's default branch for the two callers that need the
 * no-fetch remote fallback.  Keep this separate from `originDefaultBranch`:
 * callers such as autoheal intentionally remain origin/HEAD-only.
 */
export async function discoverOriginDefaultBranch(git: GitRunner): Promise<string | null> {
  const fromHead = await originDefaultBranch(git);
  if (fromHead) return fromHead;
  const show = await git(['remote', 'show', 'origin']);
  if (show.exitCode !== 0) return null;
  const match = show.stdout.match(/HEAD branch:\s*(\S+)/);
  return match?.[1] && match[1] !== '(unknown)' ? match[1] : null;
}

/**
 * Discover the base to rebase onto:
 *   - origin's default branch via `git symbolic-ref refs/remotes/origin/HEAD`,
 *     fetched, → `origin/<default>` (kind 'remote');
 *   - if there is no origin, or discovery/fetch fails → the LOCAL `localBase`
 *     branch (kind 'local'), with no hardcoded 'main'.
 *
 * Extracted core seam (build-review-grades-plan-vs-diff-against-a-stale-o,
 * Task 1): shared by `resolveBase` (the rebase gate) and, in Task 2, the
 * ls-remote freshness probe (`resolveFreshBase`) — both need "discover
 * default branch, fetch it, degrade to local on any failure" without
 * duplicating the discover+fetch logic.
 */
export async function resolveBaseCore(git: GitRunner, localBase: string): Promise<ResolvedBase> {
  // Is there an `origin` remote at all?
  const remotes = await git(['remote']);
  const hasOrigin =
    remotes.exitCode === 0 &&
    remotes.stdout
      .split('\n')
      .map((l) => l.trim())
      .includes('origin');
  if (!hasOrigin) {
    return { ref: localBase, kind: 'local', branch: localBase, degraded: 'no-origin' };
  }

  // Discover the default branch name without hardcoding main.
  const defaultBranch = await discoverOriginDefaultBranch(git);
  if (!defaultBranch) {
    // Discovery failed entirely — degrade to the local base, do not assume main.
    return { ref: localBase, kind: 'local', branch: localBase, degraded: 'discovery-failed' };
  }

  // Fetch the default branch. A failed fetch degrades to the caller's local
  // base (FR-3): remote-less/unreachable repos must still complete, not HALT.
  // Use `localBase` (a known-existing local branch) rather than the bare origin
  // default name, which may not exist locally — consistent with the no-origin
  // and discovery-failed fallbacks above.
  const fetched = await git(['fetch', 'origin', defaultBranch]);
  if (fetched.exitCode !== 0) {
    return { ref: localBase, kind: 'local', branch: localBase, degraded: 'fetch-failed' };
  }
  return { ref: `origin/${defaultBranch}`, kind: 'remote', branch: defaultBranch };
}

/**
 * Public entry point used by the rebase gate. Thin delegate over
 * `resolveBaseCore` — kept as a separate name for call-site clarity/back-compat;
 * behavior is identical.
 */
export async function resolveBase(git: GitRunner, localBase: string): Promise<ResolvedBase> {
  return resolveBaseCore(git, localBase);
}

/**
 * A fresh-base resolution: everything `resolveBase` returns, plus the
 * ls-remote freshness evidence (Task 2, ai-conductor
 * build-review-grades-plan-vs-diff-against-a-stale-o). `fresh: true` means the
 * tracking ref already matched `ls-remote`'s reported head (no fetch was
 * needed); `fresh: false` covers both "fetched a stale ref" and "no remote /
 * probe failure — degraded to local" (`remoteHeadSha` is `null` in the latter
 * case).
 */
export interface FreshBaseResolution extends ResolvedBase {
  trackingRefSha: string | null;
  remoteHeadSha: string | null;
  fresh: boolean;
}

/**
 * The current checked-out branch name (short form), or `null` if it cannot be
 * determined (detached HEAD, empty repo, etc). Used as the `localBase`
 * fallback for `resolveBaseCore` when `resolveFreshBase` has no explicit
 * caller-supplied local base (its contract takes none — see
 * `FreshBaseResolution` callers in the acceptance spec).
 */
async function currentBranch(git: GitRunner): Promise<string> {
  const r = await git(['symbolic-ref', '--short', 'HEAD']);
  if (r.exitCode === 0 && r.stdout.trim()) return r.stdout.trim();
  return 'HEAD';
}

/**
 * Purely-local default-branch discovery (no network) — the pre-existing
 * behavior `assembleBuildReviewInputs` relied on before `resolveFreshBase`
 * existed. Tries, in order: origin/HEAD's symbolic-ref (local ref read),
 * `init.defaultBranch` config, then whichever of `main`/`master` exists as a
 * local branch. Used as the fail-soft fallback so a no-remote/probe-failure
 * degrade never collapses the base to `currentBranch(HEAD)` — that makes
 * `merge-base(base, HEAD) === HEAD` and the grader sees an empty diff.
 */
async function localDefaultBranch(git: GitRunner): Promise<string | null> {
  const originBranch = await originDefaultBranch(git);
  if (originBranch) return originBranch;

  const cfg = await git(['config', '--get', 'init.defaultBranch']);
  if (cfg.exitCode === 0 && cfg.stdout.trim()) return cfg.stdout.trim();

  for (const candidate of ['main', 'master']) {
    const check = await git(['show-ref', '--verify', '--quiet', `refs/heads/${candidate}`]);
    if (check.exitCode === 0) return candidate;
  }

  return null;
}

/**
 * Shared fresh-base resolver (build-review-grades-plan-vs-diff-against-a-stale-o,
 * Task 2). Probes `refs/remotes/origin/<default>` (the local tracking ref, NOT
 * re-fetched) against `git ls-remote origin <default>` (the true remote head)
 * to decide whether a fetch is actually needed:
 *
 *   - shas match → `fresh: true`, no fetch performed.
 *   - shas differ → `fresh: false`; fetches (via `resolveBaseCore`) and
 *     resolves to the freshly-fetched ref, UNLESS `opts.probeOnly` is set, in
 *     which case no fetch happens and the pre-existing tracking ref/kind/branch
 *     shape is returned unchanged.
 *   - any git/network error (no origin, discovery failure, ls-remote failure,
 *     rev-parse failure) → fail-soft to `resolveBaseCore`'s local-fallback
 *     shape, with `trackingRefSha: null`, `remoteHeadSha: null`, `fresh: false`.
 *     Never throws.
 */
export async function resolveFreshBase(
  git: GitRunner,
  opts: { probeOnly?: boolean } = {},
): Promise<FreshBaseResolution> {
  const localBase = await currentBranch(git);

  const failSoft = async (): Promise<FreshBaseResolution> => {
    // Prefer the purely-local default-branch discovery (pre-existing
    // behavior) over `localBase` (the current branch) — using the current
    // branch as the merge-base ref makes merge-base(ref, HEAD) === HEAD,
    // handing the grader an empty diff (build-review-grades-plan-vs-diff-
    // against a stale base).
    const fallbackBranch = (await localDefaultBranch(git)) ?? localBase;
    return {
      ref: fallbackBranch,
      kind: 'local',
      branch: fallbackBranch,
      trackingRefSha: null,
      remoteHeadSha: null,
      fresh: false,
    };
  };

  try {
    const remotes = await git(['remote']);
    const hasOrigin =
      remotes.exitCode === 0 &&
      remotes.stdout
        .split('\n')
        .map((l) => l.trim())
        .includes('origin');
    if (!hasOrigin) return failSoft();

    const defaultBranch = await originDefaultBranch(git);
    if (!defaultBranch) return failSoft();

    const trackingRef = await git(['rev-parse', `refs/remotes/origin/${defaultBranch}`]);
    if (trackingRef.exitCode !== 0 || !trackingRef.stdout.trim()) return failSoft();
    const trackingRefSha = trackingRef.stdout.trim();

    const lsRemote = await git(['ls-remote', 'origin', defaultBranch]);
    if (lsRemote.exitCode !== 0) return failSoft();
    const lines = lsRemote.stdout.split('\n');
    const line = lines.find((l) => l.includes(`refs/heads/${defaultBranch}`));
    if (!line) return failSoft();
    const remoteHeadSha = line.split(/\s+/)[0]?.trim();
    if (!remoteHeadSha) return failSoft();

    if (trackingRefSha === remoteHeadSha) {
      return {
        ref: `origin/${defaultBranch}`,
        kind: 'remote',
        branch: defaultBranch,
        trackingRefSha,
        remoteHeadSha,
        fresh: true,
      };
    }

    // Stale: tracking ref lags the true remote head.
    if (opts.probeOnly) {
      return {
        ref: `origin/${defaultBranch}`,
        kind: 'remote',
        branch: defaultBranch,
        trackingRefSha,
        remoteHeadSha,
        fresh: false,
      };
    }

    const fetched = await resolveBaseCore(git, localBase);
    return { ...fetched, trackingRefSha, remoteHeadSha, fresh: false };
  } catch {
    return failSoft();
  }
}

// ── Satisfied predicate (FR-4) ───────────────────────────────────────────────

/**
 * SATISFIED ⇔ the branch is already current with `baseRef`: there are zero
 * commits in `branch..baseRef` (the base has nothing the branch lacks). A
 * genuinely stale branch (base has commits the branch hasn't) is NEVER current.
 */
export async function isBranchCurrent(git: GitRunner, baseRef: string): Promise<boolean> {
  const r = await git(['rev-list', '--count', `HEAD..${baseRef}`]);
  if (r.exitCode !== 0) return false; // unknown ref → not provably current
  return Number.parseInt(r.stdout.trim(), 10) === 0;
}

// ── Path classification (FR-5) ───────────────────────────────────────────────

/**
 * Does a changed path invalidate downstream verification? Only code/test path
 * changes do. Docs-only / CHANGELOG-only changes must NOT invalidate (FR-5
 * resolution of the FR-5×FR-7 overlap). This is a semantic classifier, not an
 * ad-hoc string check.
 */
export function isCodeOrTestPath(path: string): boolean {
  const p = path.trim();
  if (!p) return false;
  // Documentation / metadata that never invalidates build or manual_test.
  if (p === 'CHANGELOG.md') return false;
  if (p.startsWith('.docs/')) return false;
  if (p.startsWith('docs/')) return false;
  if (/(^|\/)README(\.[A-Za-z]+)?$/i.test(p)) return false;
  // Everything else (src/**, test/**, lib/**, config, etc.) is code/test.
  return true;
}

/**
 * Given a `git diff --name-only`-style list, return the subset that are
 * code/test paths (the ones that would invalidate build/manual_test).
 */
export function filterCodeOrTestPaths(paths: string[]): string[] {
  return paths.filter(isCodeOrTestPath);
}

/**
 * Rebuild the same delta and feature surface a normal completed rebase would
 * have carried into gate invalidation. Recovery has immutable replay refs, so
 * empty arrays must never stand in for a failed inspection.
 */
export async function deriveRecoveredRebaseOutcome(
  git: GitRunner,
  projectRoot: string,
  replay: ReplayIdentity,
): Promise<Extract<RebaseOutcome, { kind: 'changed' }>> {
  const [delta, feature] = await Promise.all([
    git(['diff', '--name-only', replay.preRebaseHead, replay.completedHead]),
    git(['diff', '--name-only', replay.mergeBase, replay.preRebaseHead]),
  ]);
  if (delta.exitCode !== 0 || feature.exitCode !== 0) throw new Error('cannot derive recovered rebase change surfaces');
  const allChangedPaths = delta.stdout
    .split('\n')
    .map((path) => path.trim())
    .filter(Boolean);
  const featureSurface = feature.stdout
    .split('\n')
    .map((path) => path.trim())
    .filter(Boolean);
  const documentInputs = await resolveReviewInputs(projectRoot, allChangedPaths);
  return {
    kind: 'changed',
    changedCodePaths: filterCodeOrTestPaths(allChangedPaths),
    allChangedPaths,
    featureSurface,
    documentInputs,
    replay,
  };
}

/** The set of paths that differ between two tree-ish refs (name-only). */
export async function changedPathsBetween(git: GitRunner, fromRef: string, toRef: string): Promise<string[]> {
  const r = await git(['diff', '--name-only', fromRef, toRef]);
  if (r.exitCode !== 0) return [];
  return r.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/**
 * The paths contributed by a branch since it diverged from a base ref. A
 * missing merge base is distinguishable from a successful, empty comparison.
 */
export async function changedPathsSinceMergeBase(
  git: GitRunner,
  baseRef: string,
  branchRef: string,
): Promise<string[] | null> {
  const mergeBase = await git(['merge-base', baseRef, branchRef]);
  const fromRef = mergeBase.stdout.trim();
  if (mergeBase.exitCode !== 0 || !fromRef) return null;
  // This scan must distinguish a failed diff from a clean, empty result.
  // Keep the legacy helper and its other callers' behavior unchanged.
  const checkedGit: GitRunner = async (args) => {
    const result = await git(args);
    if (result.exitCode !== 0) {
      throw new Error(`git diff failed (exit ${result.exitCode}): ${result.stderr.trim()}`);
    }
    return result;
  };
  return changedPathsBetween(checkedGit, fromRef, branchRef);
}

// ── Conflict inspection ──────────────────────────────────────────────────────

/** Files git reports as unmerged (conflicted) during a paused rebase. */
export async function conflictedFiles(git: GitRunner): Promise<string[]> {
  const r = await git(['diff', '--name-only', '--diff-filter=U']);
  if (r.exitCode !== 0) return [];
  return r.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/**
 * Check the result of Git restoring an autostash after a replay that itself
 * exited successfully.  `conflictedFiles` deliberately degrades a failed
 * probe to an empty list for callers inspecting an ordinary paused rebase;
 * that is unsafe here: this check decides whether a completed replay may be
 * certified at all.
 */
export async function verifyAutostashRestoration(
  git: GitRunner,
  replay: GitResult,
  savedAutostash?: string,
): Promise<{ ok: true } | { ok: false; conflicts: string[]; reason: string }> {
  const index = await git(['diff', '--name-only', '-z', '--diff-filter=U']);
  if (index.exitCode !== 0) {
    return {
      ok: false,
      conflicts: [],
      reason: `could not verify autostash restoration index (git diff exit ${index.exitCode})`,
    };
  }
  const conflicts = index.stdout.split('\0').filter(Boolean);
  const output = `${replay.stdout}\n${replay.stderr}`;
  const created = savedAutostash ?? [...output.matchAll(/^Created autostash:\s*([0-9a-f]+)\s*$/gim)].at(-1)?.[1];
  const restorationFailed = /(?:Applying autostash resulted in conflicts|could not apply autostash)/i.test(output);

  if (!created) {
    if (conflicts.length > 0 || restorationFailed) {
      return {
        ok: false,
        conflicts,
        reason: restorationFailed
          ? 'could not identify the saved autostash after restoration failed'
          : 'unmerged index remains after replay; no autostash identity was reported',
      };
    }
    return { ok: true };
  }

  if (!/^[0-9a-f]+$/i.test(created)) {
    return { ok: false, conflicts, reason: 'could not verify the reported autostash object ID' };
  }
  const resolved =
    savedAutostash === undefined
      ? await git(['rev-parse', '--verify', `${created}^{commit}`])
      : { exitCode: 0, stdout: savedAutostash, stderr: '' };
  const stashId = resolved.exitCode === 0 ? resolved.stdout.trim() : '';
  if (!/^[0-9a-f]{40,}$/i.test(stashId)) {
    return { ok: false, conflicts, reason: 'could not resolve the reported autostash object ID' };
  }
  const stashes = await git(['stash', 'list', '--format=%H']);
  if (stashes.exitCode !== 0) {
    return {
      ok: false,
      conflicts,
      reason: `could not verify whether saved autostash ${stashId} remains (git stash list exit ${stashes.exitCode})`,
    };
  }
  const retained = stashes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .includes(stashId);
  if (conflicts.length > 0 || restorationFailed || retained) {
    const details = [
      conflicts.length > 0 ? `affected paths: ${conflicts.join(', ')}` : undefined,
      `saved autostash: ${stashId}`,
      retained ? 'saved autostash remains in stash list' : undefined,
      restorationFailed ? 'Git reported autostash restoration failure' : undefined,
    ].filter(Boolean);
    return { ok: false, conflicts, reason: details.join('; ') };
  }
  return { ok: true };
}

/**
 * Capture the autostash identity while a rebase is paused.  `autostash` is
 * removed with the rebase state, so continuation must read it before asking a
 * resolver to run `git rebase --continue`.
 */
export async function capturePausedAutostash(
  git: GitRunner,
  projectRoot: string,
): Promise<{ kind: 'absent' } | { kind: 'captured'; stashId: string } | { kind: 'failed'; check: string }> {
  for (const name of ['rebase-merge/autostash', 'rebase-apply/autostash']) {
    const pathResult = await git(['rev-parse', '--git-path', name]);
    if (pathResult.exitCode !== 0 || !pathResult.stdout.trim()) {
      return { kind: 'failed', check: `could not locate ${name} before continuation` };
    }
    const candidatePath = pathResult.stdout.trim();
    try {
      const candidate = (
        await readFile(isAbsolute(candidatePath) ? candidatePath : join(projectRoot, candidatePath), 'utf8')
      ).trim();
      if (!candidate)
        return { kind: 'failed', check: `could not read saved autostash from ${name} before continuation` };
      if (!/^[0-9a-f]+$/i.test(candidate)) {
        return { kind: 'failed', check: 'could not verify the saved autostash object ID before continuation' };
      }
      const resolved = await git(['rev-parse', '--verify', `${candidate}^{commit}`]);
      const stashId = resolved.exitCode === 0 ? resolved.stdout.trim() : '';
      return /^[0-9a-f]{40,}$/i.test(stashId)
        ? { kind: 'captured', stashId }
        : { kind: 'failed', check: 'could not resolve the saved autostash object ID before continuation' };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        return { kind: 'failed', check: `could not read saved autostash from ${name} before continuation` };
      }
      // A missing state file is normal for the other rebase backend.
    }
  }
  return { kind: 'absent' };
}

/**
 * Is a rebase paused mid-flight? True when git's rebase state directory
 * (`rebase-merge` or `rebase-apply`) exists for this worktree. This catches an
 * in-progress rebase even when the operator staged the resolution (`git add`)
 * but never ran `git rebase --continue`, so there are no unmerged paths left.
 * `--git-path` resolves the correct dir for linked worktrees too.
 */
export async function rebaseStateActive(git: GitRunner, projectRoot: string): Promise<boolean> {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const r = await git(['rev-parse', '--git-path', name]);
    if (r.exitCode !== 0) continue;
    const p = r.stdout.trim();
    if (!p) continue;
    const abs = isAbsolute(p) ? p : join(projectRoot, p);
    if (
      await access(abs).then(
        () => true,
        () => false,
      )
    )
      return true;
  }
  return false;
}

/** Git's fixed header for a refusal that happens before a rebase starts. */
const UNTRACKED_OVERWRITE_HEADER =
  'error: The following untracked working tree files would be overwritten by checkout:';
const UNTRACKED_OVERWRITE_FOOTER = 'Please move or remove them';

/** A gitignored, worktree-local home for files moved aside before retrying. */
export const REBASE_UNTRACKED_QUARANTINE_DIR = '.pipeline/rebase-untracked-quarantine';

/**
 * Parse only Git's structured untracked-overwrite list. Similar failures (such
 * as a dirty index or a detached HEAD) must never be treated as movable files.
 */
export function parseUntrackedOverwriteRefusal(stderr: string): string[] {
  const lines = stderr.split(/\r?\n/);
  const header = lines.findIndex((line) => line === UNTRACKED_OVERWRITE_HEADER);
  if (header === -1) return [];

  const paths: string[] = [];
  for (const line of lines.slice(header + 1)) {
    if (line.startsWith(UNTRACKED_OVERWRITE_FOOTER)) return paths;
    if (!line.startsWith('\t')) return [];
    const path = line.slice(1);
    if (!path) return [];
    paths.push(path);
  }
  return [];
}

function confinedWorktreePath(projectRoot: string, path: string): string | null {
  if (!path || isAbsolute(path)) return null;
  const root = resolve(projectRoot);
  const candidate = resolve(root, path);
  const fromRoot = relative(root, candidate);
  if (
    !fromRoot ||
    fromRoot === '..' ||
    fromRoot.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) ||
    isAbsolute(fromRoot)
  ) {
    return null;
  }
  return candidate;
}

/** Confirm every parser-produced name is still a confined, untracked worktree path. */
export async function confirmUntrackedRebasePaths(
  git: GitRunner,
  projectRoot: string,
  paths: string[],
): Promise<string[]> {
  for (const path of paths) {
    const source = confinedWorktreePath(projectRoot, path);
    if (!source) throw new Error(`refusing to quarantine unsafe rebase path: ${path}`);
    try {
      await lstat(source);
    } catch {
      throw new Error(`refusing to quarantine missing rebase path: ${path}`);
    }
    const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', path], {
      env: { GIT_LITERAL_PATHSPECS: '1' },
    });
    if (status.exitCode !== 0 || status.stdout !== `?? ${path}\0`) {
      throw new Error(`refusing to quarantine path Git does not report untracked: ${path}`);
    }
  }
  return paths;
}

/**
 * Move a fully confirmed path set aside without overwriting prior quarantine.
 * Every source and destination is checked before the first rename.
 */
export async function moveRebaseUntrackedPathsToQuarantine(
  projectRoot: string,
  paths: string[],
  directory = REBASE_UNTRACKED_QUARANTINE_DIR,
): Promise<string> {
  const quarantine = join(projectRoot, directory);
  const moves = paths.map((path) => {
    const source = confinedWorktreePath(projectRoot, path);
    if (!source) throw new Error(`refusing to quarantine unsafe rebase path: ${path}`);
    return { path, source, destination: join(quarantine, path) };
  });

  for (const move of moves) {
    try {
      await lstat(move.source);
    } catch {
      throw new Error(`refusing to quarantine missing rebase path: ${move.path}`);
    }
    try {
      await access(move.destination);
      throw new Error(`refusing to overwrite quarantined rebase path: ${move.path}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  for (const move of moves) {
    await mkdir(dirname(move.destination), { recursive: true });
  }
  const moved: typeof moves = [];
  try {
    for (const move of moves) {
      await rename(move.source, move.destination);
      moved.push(move);
    }
  } catch (error) {
    let rollbackError: unknown;
    for (const move of moved.reverse()) {
      try {
        await mkdir(dirname(move.source), { recursive: true });
        await rename(move.destination, move.source);
      } catch (rollback) {
        rollbackError ??= rollback;
      }
    }
    if (rollbackError !== undefined) {
      const original = error instanceof Error ? error.message : String(error);
      const rollback = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
      throw new Error(`quarantine move failed (${original}); rollback failed (${rollback})`);
    }
    throw error;
  }
  return quarantine;
}

// ── HALT (FR-8) ──────────────────────────────────────────────────────────────

export type RebaseResumeShape = 'paused-rebase' | 'completed-rebase';

/**
 * Park for a human: write `.pipeline/HALT` with the appropriate resume
 * procedure. A paused-rebase halt leaves the rebase paused (no `--abort`); the
 * caller must not mark the feature processed, continue, or open a PR.
 */
export async function writeHalt(
  projectRoot: string,
  conflicts: string[],
  extraReason?: string,
  events?: ConductorEventEmitter,
  resumeShape: RebaseResumeShape = 'paused-rebase',
): Promise<HaltMarkerWriteResult> {
  return writeRebaseHalt(projectRoot, conflicts, extraReason, events, resumeShape, 'needs-human');
}

/** Only the rebase writer may select its evidence-bound recovery class. */
async function writeRebaseHalt(
  projectRoot: string,
  conflicts: string[],
  extraReason: string | undefined,
  events: ConductorEventEmitter | undefined,
  resumeShape: RebaseResumeShape,
  haltClass: 'needs-human' | 'rebase-recovery',
  recoveryGeneration?: string,
): Promise<HaltMarkerWriteResult> {
  const note =
    resumeShape === 'completed-rebase'
      ? `rebase completed — parked for human review\n` +
        (extraReason ? `${extraReason}\n` : '') +
        `\nResume procedure:\n` +
        `  1. Review the completed rebase and restore any missing feature content.\n` +
        `  2. Confirm the working tree is clean.\n` +
        `  3. rm .pipeline/HALT\n` +
        `  4. Re-queue the feature for the daemon.\n`
      : `rebase conflict — parked for human resolution\n` +
        (extraReason ? `${extraReason}\n` : '') +
        `Conflicted files: ${conflicts.length > 0 ? conflicts.join(', ') : '(unknown)'}\n\n` +
        `Resume procedure:\n` +
        `  1. Resolve the conflicts in the listed file(s).\n` +
        `  2. git rebase --continue\n` +
        `  3. rm .pipeline/HALT\n` +
        `  4. Re-queue the feature for the daemon.\n`;
  const boundNote =
    haltClass === 'rebase-recovery' && recoveryGeneration
      ? `${note}${REBASE_RECOVERY_GENERATION_PREFIX}${recoveryGeneration}\n`
      : note;
  return writeHaltMarker(projectRoot, boundNote, haltClass, events);
}

/** Park a seal refusal that happened before git started a rebase. */
export async function writeSealHalt(
  projectRoot: string,
  reason: string,
  events?: ConductorEventEmitter,
): Promise<HaltMarkerWriteResult> {
  const note =
    `protected-artifact seal error\n` +
    `${reason}\n\n` +
    `Recovery procedure:\n` +
    `  1. Review the protected-artifact diff and confirm the amendment is authorized.\n` +
    `  2. Perform an audited reseal with the engine rotation function.\n` +
    `  3. Clear .pipeline/HALT and .pipeline/HALT.class, then re-queue the feature.\n\n` +
    `This refusal happens before and does not start a git rebase; do not run git rebase --continue.\n`;
  return writeHaltMarker(projectRoot, note, 'needs-human', events);
}

// ── Outcome model ────────────────────────────────────────────────────────────

export interface RebaseQuarantine {
  paths: string[];
  directory: string;
}

type RebaseOutcomeKind =
  | {
      kind: 'noop';
      /** The resolved base tip, or null when Git could not resolve it. */
      baseSha?: string | null;
      /** Complete rebase delta when the base advanced without touching code/test paths. */
      allChangedPaths?: string[];
      replay?: ReplayIdentity;
    }
  | {
      kind: 'mergeable_skip';
      /** The ref the skip decision was taken against, e.g. `origin/main`. */
      baseRef: string;
      /** That ref's resolved sha, or null when it could not be read. */
      baseSha?: string | null;
      /** Whether that ref came from origin or from a local branch. */
      baseKind: 'remote' | 'local';
    }
  | {
      kind: 'changed';
      changedCodePaths: string[];
      /** The resolved base tip, or null when Git could not resolve it. */
      baseSha?: string | null;
      /** Complete pre-filter rebase delta; absent when the delta is uncomputable. */
      allChangedPaths?: string[];
      featureSurface?: string[];
      /** Exact active feature review inputs, resolved through existing artifact conventions. */
      documentInputs?: string[];
      /** Present only when the completed replay has a complete immutable identity. */
      replay?: ReplayIdentity;
    }
  | {
      kind: 'conflict_halt';
      conflicts: string[];
      reason: string;
      /** Immutable P/B/O captured before replay; not completed replay authority. */
      replaySeed?: ReplayIdentitySeed;
      /** Durable replay operation captured before Git moved HEAD. */
      recoveryAttempt?: RebaseRecoveryAttempt;
      /** A completed rebase failed a post-resolution acceptance guard. */
      resumeShape?: RebaseResumeShape;
      /** Git refused before creating rebase state; `--continue` is invalid. */
      startFailure?: boolean;
    }
  | {
      /** A flattened merge conflicted during the pre-mutation replay proof. */
      kind: 'flatten_refused';
      mergeSha: string;
      parents: [string, string];
      flattenedSha: string;
      conflicts: string[];
      reason: string;
      recipe: string;
    }
  | {
      /** Provider setup was refused before a rebase resolver invocation. */
      kind: 'setup_stop';
      conflicts: string[];
      reason: string;
    };

/** A quarantine applies to every outcome after an untracked-collision heal. */
export type RebaseOutcome = RebaseOutcomeKind & {
  quarantine?: RebaseQuarantine;
  flatten?: FlattenedReplayPlan;
  /** The generated flattened todo's subjects, retained for FR-9 after a pause. */
  expectedSubjects?: string[];
};

/**
 * Make outcome consumers fail to typecheck when the discriminated union gains
 * a member they have not consciously routed.  Rebase outcomes cross daemon,
 * foreground, and autoresolve boundaries, so a silent fall-through here is a
 * safety bug rather than merely unreachable code.
 */
export function assertNeverRebaseOutcome(outcome: never): never {
  throw new Error(`unhandled rebase outcome: ${JSON.stringify(outcome)}`);
}

export type FlattenedReplayEntry =
  | { kind: 'ordinary'; sha: string }
  | {
      kind: 'flattened';
      sha: string;
      mergeSha: string;
      firstParent: string;
      subject: string;
    };

export interface FlattenedReplayPlan {
  entries: FlattenedReplayEntry[];
  audit: {
    flattenedMerges: string[];
    ancestryOnlyMerges: string[];
    sideLineageCount: number;
  };
  pairs: Array<{ from: string; to: string }>;
  /** Pre-image shas absorbed by a flattened entry or a surviving successor. */
  absorptionPoints: Array<{ from: string; to: string }>;
}

/** The replay treatment for one two-parent merge. */
export type ReplayMergeClassification =
  | { kind: 'ancestry-only'; mergeSha: string; firstParent: string; secondParent: string; mergeTree: string }
  | {
      kind: 'q-carried';
      mergeSha: string;
      firstParent: string;
      secondParent: string;
      mergeTree: string;
      autoTree: string;
    }
  | { kind: 'flattened'; mergeSha: string; firstParent: string; secondParent: string; mergeTree: string };

/**
 * Classify a merge before replaying it.  N=1 deliberately preserves the
 * established two-class result; stacked replays can distinguish a carried Q
 * side from a side that must be flattened.
 */
export async function classifyReplayMerge(
  git: GitRunner,
  merge: string,
  newParent: string,
  mode: 'n1' | 'stacked',
): Promise<ReplayMergeClassification> {
  const parentsResult = await git(['rev-list', '--parents', '-n', '1', merge]);
  if (parentsResult.exitCode !== 0) throw new Error(`could not read parents for replay entry ${merge}`);
  const parents = parentsResult.stdout.trim().split(/\s+/).slice(1);
  if (parents.length < 2) throw new Error(`replay entry ${merge} is not a merge`);
  const [firstParent, secondParent] = parents as [string, string];

  const [mergeTreeResult, firstParentTreeResult] = await Promise.all([
    git(['rev-parse', `${merge}^{tree}`]),
    git(['rev-parse', `${merge}^1^{tree}`]),
  ]);
  if (mergeTreeResult.exitCode !== 0 || firstParentTreeResult.exitCode !== 0) {
    throw new Error(`could not read tree identity for merge ${merge}`);
  }
  if (mode === 'n1') {
    return mergeTreeResult.stdout.trim() === firstParentTreeResult.stdout.trim()
      ? { kind: 'ancestry-only', mergeSha: merge, firstParent, secondParent, mergeTree: mergeTreeResult.stdout.trim() }
      : { kind: 'flattened', mergeSha: merge, firstParent, secondParent, mergeTree: mergeTreeResult.stdout.trim() };
  }

  const [automatic, carried] = await Promise.all([
    git(['merge-tree', '--write-tree', firstParent, secondParent]),
    git(['merge-base', '--is-ancestor', secondParent, newParent]),
  ]);
  if (automatic.exitCode !== 0)
    throw new Error(`could not calculate automatic merge for ${merge}: ${automatic.stderr}`);
  if (carried.exitCode !== 0 && carried.exitCode !== 1) {
    throw new Error(`could not determine whether merge side is carried for ${merge}: ${carried.stderr}`);
  }
  if (carried.exitCode === 0 && mergeTreeResult.stdout.trim() === automatic.stdout.trim()) {
    return {
      kind: 'ancestry-only',
      mergeSha: merge,
      firstParent,
      secondParent,
      mergeTree: mergeTreeResult.stdout.trim(),
    };
  }
  if (carried.exitCode === 0) {
    return {
      kind: 'q-carried',
      mergeSha: merge,
      firstParent,
      secondParent,
      mergeTree: mergeTreeResult.stdout.trim(),
      autoTree: automatic.stdout.trim(),
    };
  }
  return { kind: 'flattened', mergeSha: merge, firstParent, secondParent, mergeTree: mergeTreeResult.stdout.trim() };
}

export type FlattenedReplayProof =
  | { kind: 'proven'; inPlaceTree: string; targetTree: string }
  | { kind: 'refused'; reason: string }
  | {
      kind: 'target_conflict';
      index: number;
      sha: string;
      entryKind: FlattenedReplayEntry['kind'];
      conflicts: string[];
    };

export type FeatureReplayStart =
  | {
      kind: 'started';
      result: GitResult;
      rebaseArgs: string[];
      expectedSubjects?: string[];
      flatten?: FlattenedReplayPlan;
      proof?: FlattenedReplayProof;
    }
  | {
      kind: 'refused';
      plan: FlattenedReplayPlan;
      proof: Extract<FlattenedReplayProof, { kind: 'refused' | 'target_conflict' }>;
      /** True only after a merge-bearing range selected flattened replay handling. */
      flattened: false;
    }
  | {
      kind: 'refused';
      plan: FlattenedReplayPlan;
      proof: Extract<FlattenedReplayProof, { kind: 'refused' | 'target_conflict' }>;
      /** True only after a merge-bearing range selected flattened replay handling. */
      flattened: true;
      /** D5 refusal payload, built once here and consumed by both callers. */
      refusal: Extract<RebaseOutcome, { kind: 'flatten_refused' }>;
    };

async function replayFlattenedEntries(
  git: GitRunner,
  entries: readonly FlattenedReplayEntry[],
  base: string,
  targetRun: boolean,
): Promise<
  | { kind: 'complete'; tree: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'conflict'; index: number; entry: FlattenedReplayEntry; conflicts: string[] }
> {
  let accumulator = base;
  let finalTree = '';
  for (const [index, entry] of entries.entries()) {
    const merged = await git(['merge-tree', '--write-tree', '--merge-base', `${entry.sha}^`, accumulator, entry.sha]);
    if (merged.exitCode === 1) {
      return targetRun
        ? { kind: 'conflict', index, entry, conflicts: conflictedPathsFromMergeTree(merged.stdout, merged.stderr) }
        : { kind: 'refused', reason: `merge-tree conflict while proving replay at entry ${index} (${entry.sha})` };
    }
    if (merged.exitCode !== 0) {
      return {
        kind: 'refused',
        reason: `merge-tree failed while proving replay at entry ${index} (${entry.sha}): ${merged.stderr}`,
      };
    }
    finalTree = merged.stdout.trim();
    // ai-conductor:session-command-context=operator-only
    const committed = await git(['commit-tree', finalTree, '-p', accumulator], {
      input: withDaemonCoAuthorTrailer('ai-conductor flattened replay proof\n'),
    });
    // /ai-conductor:session-command-context
    if (committed.exitCode !== 0) {
      return {
        kind: 'refused',
        reason: `commit-tree failed while proving replay at entry ${index} (${entry.sha}): ${committed.stderr}`,
      };
    }
    accumulator = committed.stdout.trim();
  }
  if (entries.length === 0) {
    const baseTree = await git(['rev-parse', `${base}^{tree}`]);
    if (baseTree.exitCode !== 0) {
      return { kind: 'refused', reason: `rev-parse ${base}^{tree} failed: ${baseTree.stderr}` };
    }
    finalTree = baseTree.stdout.trim();
  }
  return { kind: 'complete', tree: finalTree };
}

/** `merge-tree --write-tree` reports paths without touching the worktree. */
function conflictedPathsFromMergeTree(stdout: string, stderr: string): string[] {
  const paths = new Set<string>();
  for (const line of `${stdout}\n${stderr}`.split('\n')) {
    const match = line.match(/CONFLICT .*? in\s+(.+)$/);
    if (match?.[1]?.trim()) paths.add(match[1].trim());
  }
  return [...paths];
}

/**
 * Prove a planned replay produces HEAD's tree before dry-running it on target.
 * All operations create Git objects only; refs, index, and worktree stay intact.
 */
export async function proveFlattenedReplay(
  git: GitRunner,
  plan: FlattenedReplayPlan,
  mergeBase: string,
  target: string,
): Promise<FlattenedReplayProof> {
  const inPlace = await replayFlattenedEntries(git, plan.entries, mergeBase, false);
  if (inPlace.kind === 'refused') return inPlace;
  if (inPlace.kind === 'conflict')
    return { kind: 'refused', reason: `unexpected in-place replay conflict at ${inPlace.entry.sha}` };

  const headTreeResult = await git(['rev-parse', 'HEAD^{tree}']);
  if (headTreeResult.exitCode !== 0) {
    return { kind: 'refused', reason: `rev-parse HEAD^{tree} failed: ${headTreeResult.stderr}` };
  }
  const headTree = headTreeResult.stdout.trim();
  if (inPlace.tree !== headTree) {
    return { kind: 'refused', reason: `tree mismatch: replay produced ${inPlace.tree}, HEAD is ${headTree}` };
  }

  const targetReplay = await replayFlattenedEntries(git, plan.entries, target, true);
  if (targetReplay.kind === 'refused') return targetReplay;
  if (targetReplay.kind === 'conflict') {
    return {
      kind: 'target_conflict',
      index: targetReplay.index,
      sha: targetReplay.entry.sha,
      entryKind: targetReplay.entry.kind,
      conflicts: targetReplay.conflicts,
    };
  }
  return { kind: 'proven', inPlaceTree: inPlace.tree, targetTree: targetReplay.tree };
}

/**
 * Build the first-parent replay list for a merge-bearing feature branch.
 *
 * The only writes are `commit-tree` object writes through the injected runner;
 * this helper never advances a ref or touches the index/worktree.
 */
export async function planFlattenedReplay(git: GitRunner, mergeBase: string): Promise<FlattenedReplayPlan> {
  const range = `${mergeBase}..HEAD`;
  const firstParentResult = await git(['rev-list', '--reverse', '--first-parent', range]);
  if (firstParentResult.exitCode !== 0) {
    throw new Error(`could not list first-parent replay history: ${firstParentResult.stderr}`);
  }
  const firstParent = firstParentResult.stdout
    .split('\n')
    .map((sha) => sha.trim())
    .filter(Boolean);
  const allResult = await git(['rev-list', range]);
  if (allResult.exitCode !== 0) {
    throw new Error(`could not list replay history: ${allResult.stderr}`);
  }
  const allCommits = allResult.stdout
    .split('\n')
    .map((sha) => sha.trim())
    .filter(Boolean);

  const entries: FlattenedReplayEntry[] = [];
  const flattenedMerges: string[] = [];
  const ancestryOnlyMerges: string[] = [];
  const pairs: Array<{ from: string; to: string }> = [];
  const absorptionPoints: Array<{ from: string; to: string }> = [];

  for (const sha of firstParent) {
    const parentsResult = await git(['rev-list', '--parents', '-n', '1', sha]);
    if (parentsResult.exitCode !== 0) {
      throw new Error(`could not read parents for replay entry ${sha}`);
    }
    const parents = parentsResult.stdout.trim().split(/\s+/).slice(1);
    if (parents.length < 2) {
      entries.push({ kind: 'ordinary', sha });
      continue;
    }

    const classification = await classifyReplayMerge(git, sha, mergeBase, 'n1');
    if (classification.kind === 'ancestry-only') {
      ancestryOnlyMerges.push(sha);
      continue;
    }
    const firstParentSha = classification.firstParent;
    const mergeTree = classification.mergeTree;

    const metadata = await git(['show', '-s', '--format=%an%n%ae%n%cn%n%ce%n%s', sha]);
    if (metadata.exitCode !== 0) {
      throw new Error(`could not read author metadata for merge ${sha}`);
    }
    const [authorName, authorEmail, _committerName, _committerEmail, subject] = metadata.stdout.trim().split('\n');
    const commitTree = await git(
      [
        '-c',
        `author.name=${authorName}`,
        '-c',
        `author.email=${authorEmail}`,
        'commit-tree',
        mergeTree,
        '-p',
        firstParentSha,
      ],
      { input: withDaemonCoAuthorTrailer(`${subject}\n\nFlattened-merge: ${sha}`) },
    );
    if (commitTree.exitCode !== 0) {
      throw new Error(`could not create flattened merge commit for ${sha}: ${commitTree.stderr}`);
    }
    const flattenedSha = commitTree.stdout.trim();
    entries.push({ kind: 'flattened', sha: flattenedSha, mergeSha: sha, firstParent: firstParentSha, subject });
    flattenedMerges.push(sha);
    pairs.push({ from: sha, to: flattenedSha });
    const side = await git(['rev-list', `${firstParentSha}..${classification.secondParent}`]);
    if (side.exitCode !== 0) {
      throw new Error(`could not list side lineage for merge ${sha}`);
    }
    for (const sideSha of side.stdout
      .split('\n')
      .map((value) => value.trim())
      .filter(Boolean)) {
      // `to` is deliberately the pre-image merge sha.  The translation pass
      // first maps that merge to the post-image flattened commit, then follows
      // this absorption edge.  A planning-only commit-tree sha is not a key in
      // the rewrite map.
      absorptionPoints.push({ from: sideSha, to: sha });
    }
  }

  // An ancestry-only merge is absorbed by the first following replay entry
  // that survives.  Record every candidate in first-parent order; translation
  // adds without overwriting, so dropped/empty candidates naturally fall
  // through to the first mapped successor.
  // Store that relationship while the immutable first-parent plan is known;
  // translation must not reconstruct it from post-replay history.
  for (const merge of ancestryOnlyMerges) {
    const mergeIndex = firstParent.indexOf(merge);
    const successors = firstParent
      .slice(mergeIndex + 1)
      .map((sha) => entries.find((entry) => (entry.kind === 'ordinary' ? entry.sha === sha : entry.mergeSha === sha)))
      .filter((entry): entry is FlattenedReplayEntry => entry !== undefined);
    for (const successor of successors) {
      absorptionPoints.push({
        from: merge,
        to: successor.kind === 'flattened' ? successor.mergeSha : successor.sha,
      });
    }
  }

  return {
    entries,
    audit: {
      flattenedMerges,
      ancestryOnlyMerges,
      sideLineageCount: Math.max(0, allCommits.length - firstParent.length),
    },
    pairs,
    absorptionPoints,
  };
}

/**
 * Start the one sanctioned replay shape for a feature branch.  Merge-free
 * ranges deliberately retain the historical command byte-for-byte; a range
 * carrying merges is proven before its generated todo is handed to git.
 */
export async function startFeatureReplay(
  git: GitRunner,
  baseRef: string,
  mergeBase: string,
  projectRoot?: string,
): Promise<FeatureReplayStart> {
  const merges = await git(['rev-list', '--merges', `${baseRef}..HEAD`]);
  const emptyPlan = (): FlattenedReplayPlan => ({
    entries: [],
    audit: { flattenedMerges: [], ancestryOnlyMerges: [], sideLineageCount: 0 },
    pairs: [],
    absorptionPoints: [],
  });
  const refusal = async (
    plan: FlattenedReplayPlan,
    proof: Extract<FlattenedReplayProof, { kind: 'refused' | 'target_conflict' }>,
    flattened: boolean,
  ): Promise<FeatureReplayStart> => {
    if (!flattened) return { kind: 'refused', plan, proof, flattened };
    const conflicted = proof.kind === 'target_conflict' ? plan.entries[proof.index] : undefined;
    const merge =
      conflicted?.kind === 'flattened'
        ? conflicted
        : plan.entries.find(
            (entry): entry is Extract<FlattenedReplayEntry, { kind: 'flattened' }> => entry.kind === 'flattened',
          );
    const mergeSha = merge?.mergeSha ?? '';
    const parentResult = mergeSha
      ? await git(['rev-list', '--parents', '-n', '1', mergeSha])
      : { exitCode: 1, stdout: '', stderr: '' };
    const parents = parentResult.exitCode === 0 ? parentResult.stdout.trim().split(/\s+/).slice(1, 3) : [];
    const reason = proof.kind === 'refused' ? proof.reason : `flattened merge conflicts at ${proof.sha}`;
    // A merge-specific recovery recipe is useful only when it identifies a
    // real merge, both parents, and its synthetic flattened commit.  Earlier
    // failures are ordinary start failures, never placeholder-filled refusals.
    if (!mergeSha || parents.length !== 2 || !merge?.sha) {
      return { kind: 'refused', plan, proof, flattened: false };
    }
    const [firstParent, secondParent] = parents as [string, string];
    const refusalOutcome: Extract<RebaseOutcome, { kind: 'flatten_refused' }> = {
      kind: 'flatten_refused',
      mergeSha,
      parents: [firstParent, secondParent],
      flattenedSha: merge.sha,
      conflicts: proof.kind === 'target_conflict' ? proof.conflicts : [],
      reason,
      recipe: flattenRefusalRecipe(projectRoot ?? '<worktree>', baseRef, firstParent, mergeSha),
    };
    return { kind: 'refused', plan, proof, flattened, refusal: refusalOutcome };
  };
  if (merges.exitCode !== 0) {
    return refusal(emptyPlan(), { kind: 'refused', reason: `rev-list --merges failed: ${merges.stderr}` }, false);
  }
  if (merges.stdout.trim() === '') {
    const rebaseArgs = ['rebase', '--autostash', baseRef];
    return { kind: 'started', result: await git(rebaseArgs), rebaseArgs };
  }
  const mergeLines = merges.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (mergeLines.some((line) => !/^[0-9a-f]{40}$/i.test(line))) {
    return refusal(emptyPlan(), { kind: 'refused', reason: 'rev-list --merges returned malformed output' }, true);
  }
  let plan: FlattenedReplayPlan;
  try {
    plan = await planFlattenedReplay(git, mergeBase);
  } catch (error) {
    return refusal(
      emptyPlan(),
      { kind: 'refused', reason: `flattened replay planning failed: ${(error as Error).message}` },
      true,
    );
  }
  const targetResult = await git(['rev-parse', baseRef]);
  if (targetResult.exitCode !== 0 || targetResult.stdout.trim() === '') {
    return refusal(plan, { kind: 'refused', reason: `rev-parse ${baseRef} failed: ${targetResult.stderr}` }, true);
  }
  const target = targetResult.stdout.trim();
  const proof = await proveFlattenedReplay(git, plan, mergeBase, target);
  if (
    proof.kind === 'refused' ||
    (proof.kind === 'target_conflict' && plan.entries[proof.index]?.kind === 'flattened')
  ) {
    return refusal(plan, proof, true);
  }
  // Read every subject before writing the todo or starting the real rebase.
  // A missing ordinary subject would otherwise silently shrink FR-9's guard.
  const expectedSubjects: string[] = [];
  for (const entry of plan.entries) {
    if (entry.kind === 'flattened') {
      expectedSubjects.push(entry.subject);
      continue;
    }
    const subject = await git(['show', '-s', '--format=%s', entry.sha]);
    if (subject.exitCode !== 0) {
      return refusal(
        plan,
        { kind: 'refused', reason: `could not read replay subject for ${entry.sha}: ${subject.stderr}` },
        true,
      );
    }
    expectedSubjects.push(subject.stdout.trim());
  }
  const todoPathResult = await git(['rev-parse', '--git-path', 'ai-conductor-flatten-todo']);
  if (todoPathResult.exitCode !== 0 || todoPathResult.stdout.trim() === '') {
    return refusal(plan, { kind: 'refused', reason: 'could not determine flattened replay todo path' }, true);
  }
  const todoPath = todoPathResult.stdout.trim();
  try {
    await writeFile(
      projectRoot && !isAbsolute(todoPath) ? join(projectRoot, todoPath) : todoPath,
      `${plan.entries.map((entry) => `pick ${entry.sha}`).join('\n')}\n`,
    );
  } catch (error) {
    return refusal(
      plan,
      { kind: 'refused', reason: `could not write flattened replay todo: ${(error as Error).message}` },
      true,
    );
  }
  const rebaseArgs = ['-c', `sequence.editor=cp ${todoPath}`, 'rebase', '-i', '--autostash', baseRef];
  return {
    kind: 'started',
    result: await git(rebaseArgs),
    rebaseArgs,
    expectedSubjects,
    flatten: plan,
    proof,
  };
}

/**
 * Select the human recovery note from the classified rebase outcome. A refusal
 * before git created rebase state must never instruct the operator to continue
 * a rebase that does not exist.
 */
export async function writeRebaseOutcomeHalt(
  projectRoot: string,
  outcome: Extract<RebaseOutcome, { kind: 'conflict_halt' | 'flatten_refused' }>,
  events?: ConductorEventEmitter,
): Promise<HaltMarkerWriteResult> {
  if (outcome.kind === 'flatten_refused') {
    return writeHaltMarker(
      projectRoot,
      `flattened rebase refused\n${outcome.reason}\n\nRecovery procedure:\n  1. Park the feature.\n  2. ${outcome.recipe}\n  3. Clear .pipeline/HALT and .pipeline/HALT.class, then re-queue the feature.\n`,
      'needs-human',
      events,
    );
  }
  if (!outcome.startFailure) {
    const attempt = await readRebaseRecoveryAttempt(projectRoot, rebaseRecoveryAttemptFilesystem);
    const haltClass = matchesRebaseRecoveryAttempt(attempt, outcome.recoveryAttempt)
      ? 'rebase-recovery'
      : 'needs-human';
    return writeRebaseHalt(
      projectRoot,
      outcome.conflicts,
      outcome.reason,
      events,
      outcome.resumeShape ?? 'paused-rebase',
      haltClass,
      haltClass === 'rebase-recovery' ? outcome.recoveryAttempt?.generation : undefined,
    );
  }
  const quarantine = outcome.quarantine
    ? `\nQuarantined files: ${outcome.quarantine.paths.join(', ')}\nQuarantine directory: ${outcome.quarantine.directory}\n`
    : '';
  const note =
    `rebase did not start — parked for human recovery\n` +
    `${outcome.reason}\n` +
    quarantine +
    `\nRecovery procedure:\n` +
    `  1. Review any quarantined files and restore only the content you still need.\n` +
    `  2. Clear .pipeline/HALT and .pipeline/HALT.class.\n` +
    `  3. Re-queue the feature for the daemon.\n\n` +
    `No git rebase is in progress; do not run git rebase --continue.\n`;
  return writeHaltMarker(projectRoot, note, 'needs-human', events);
}

/** One human recovery procedure for every pre-mutation flattened-replay refusal. */
export function flattenRefusalRecipe(
  worktree = '<worktree>',
  base = '<base>',
  firstParent = '<first-parent>',
  merge = '<merge>',
): string {
  return `park the feature, then run git -C ${worktree} rebase -i --rebase-merges ${base}; at the merge stop, re-apply git diff ${firstParent} ${merge}; run git rebase --continue; then clear .pipeline/HALT and .pipeline/HALT.class before re-queueing`;
}

/** A protected-artifact refusal raised before git starts a rebase. */
export class ProtectedArtifactSealRejection extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ProtectedArtifactSealRejection';
  }
}

/**
 * Perform the rebase end to end and return a classified outcome. Pure of the
 * conductor's verdict/selector wiring — the caller writes verdicts + events.
 *
 *   noop               → branch already current; nothing to do (FR-4).
 *   mergeable_skip      → behind but cleanly mergeable at normal finish.
 *   changed            → clean rebase that changed code/test paths (FR-5).
 *   conflict_halt      → a conflict or rebase error; rebase left paused.
 */
/**
 * Decide whether a TEXTUALLY clean prospective merge is enough to skip the
 * rebase entirely.
 *
 * `git merge-tree --write-tree --quiet` proves only that the two trees do not
 * collide. It proves nothing about whether this branch's gates — `build_review`
 * grades the plan against the diff, `test_suite` proves an exact tree,
 * `manual_test` exercises runtime behavior — were formed against the base that
 * is actually going to be merged into. Skipping on textual cleanliness alone
 * ships a feature validated against a base that has moved on.
 *
 * Two refusals, both deterministic and both fail-closed:
 *
 *   - **Degraded base.** When origin exists but discovery or `git fetch`
 *     failed, `resolveBase` silently compares against LOCAL `<base>`, which in
 *     a daemon worktree can be arbitrarily far behind origin — so the 'clean'
 *     verdict is meaningless. A repository with genuinely NO origin is not
 *     degraded: its local base is the truth.
 *   - **The base moved in code.** When the base has gained code or test paths
 *     since this branch's merge-base, every gate verdict on this branch predates
 *     them. Rebase and let the existing delta-aware invalidation decide what to
 *     re-verify.
 *
 * An uncomputable merge-base or delta is not skippable: the justification for
 * the skip could not be established, and shipping on an unestablished
 * justification is exactly the failure this guard exists for.
 */
export async function classifyMergeableSkip(
  git: GitRunner,
  base: ResolvedBase,
  projectRoot?: string,
): Promise<
  | { skippable: true; baseSha: string | null }
  | {
      skippable: false;
      reason: 'degraded-base' | 'base-moved-in-code' | 'base-delta-uncomputable' | 'base-moved-in-review-inputs';
    }
> {
  if (isDegradedBase(base)) {
    return { skippable: false, reason: 'degraded-base' };
  }

  const mergeBaseResult = await git(['merge-base', 'HEAD', base.ref]);
  const mergeBase = mergeBaseResult.exitCode === 0 ? mergeBaseResult.stdout.trim() : '';
  if (!mergeBase) {
    return { skippable: false, reason: 'base-delta-uncomputable' };
  }

  let baseDelta: string[];
  try {
    baseDelta = await changedPathsBetween(git, mergeBase, base.ref);
  } catch {
    return { skippable: false, reason: 'base-delta-uncomputable' };
  }
  if (baseDelta.some(isCodeOrTestPath)) {
    return { skippable: false, reason: 'base-moved-in-code' };
  }

  if (projectRoot && (await resolveReviewInputs(projectRoot, baseDelta)).some((path) => baseDelta.includes(path))) {
    return { skippable: false, reason: 'base-moved-in-review-inputs' };
  }

  const shaResult = await git(['rev-parse', base.ref]);
  const baseSha = shaResult.exitCode === 0 && shaResult.stdout.trim() ? shaResult.stdout.trim() : null;
  return { skippable: true, baseSha };
}

/** Optional capabilities injectable into `performRebase` (Task 15). */
/**
 * The running feature's `feature_desc`, read from the worktree's own conduct
 * state. Returns undefined when no state file exists or it carries no usable
 * value — a repository with no feature identity is indistinguishable from one
 * whose protected artifacts all belong to other features, and the seal's
 * fail-closed branch is the correct outcome for both.
 */
async function resolveFeatureDesc(projectRoot: string): Promise<string | undefined> {
  try {
    const raw = await readFile(join(projectRoot, '.pipeline', 'conduct-state.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { feature_desc?: unknown };
    return typeof parsed.feature_desc === 'string' && parsed.feature_desc.trim() ? parsed.feature_desc : undefined;
  } catch {
    return undefined;
  }
}

/** Resolve review inputs.  Ordinary callers resolve only for a document
 * delta; preservation additionally requests the full declared set to bind
 * authority against later input edits. */
export async function resolveReviewInputs(projectRoot: string, delta: string[], force = false): Promise<string[]> {
  if (!force && !delta.some(isReviewDocumentPath)) return [];
  const featureDesc = await resolveFeatureDesc(projectRoot);
  const planPath = await resolveFeaturePlanPath(projectRoot, featureDesc);
  const context = await buildArtifactResolutionContext(projectRoot, { planPath, featureDesc });
  if (context.featureIdentities.length === 0) return delta.filter(isReviewDocumentPath);
  const repoPath = (path: string) => (isAbsolute(path) ? relative(projectRoot, path) : path);
  const manifestSlug = featureDesc ?? (planPath ? basename(planPath, '.md') : undefined);
  const prd =
    manifestSlug === undefined
      ? {
          origin: 'legacy' as const,
          paths: await resolveFeaturePrdPaths(projectRoot, context).then((paths) => paths.map(repoPath)),
        }
      : await resolveFeatureArtifact(worktreeManifestSource(projectRoot), manifestSlug, 'prd', async () =>
          (await resolveFeaturePrdPaths(projectRoot, context)).map(repoPath),
        );
  const inputs = prd.paths.filter((path) => prd.origin === 'legacy' || !prd.missing.includes(path));
  // The manifest-backed plan path is authoritative when one exists. The
  // context's cached active-plan identity remains the legacy fallback.
  const activePlan = planPath ?? context.activePlanPath;
  if (activePlan) {
    const plan = repoPath(activePlan);
    const stem = basename(plan, '.md');
    const coherence = await resolveFeatureArtifact(
      worktreeManifestSource(projectRoot),
      featureDesc ?? stem,
      'coherence',
      async () => [`.docs/coherence/${stem}.md`],
    );
    const coherencePath = coherence.paths.find(
      (path) => coherence.origin === 'legacy' || !coherence.missing.includes(path),
    );
    inputs.push(plan);
    if (coherencePath) inputs.push(coherencePath);
    const body = await readFile(join(projectRoot, plan), 'utf8').catch(() => '');
    const storiesResolution = await resolveFeatureArtifact(
      worktreeManifestSource(projectRoot),
      featureDesc ?? stem,
      'stories',
      async () => {
        const legacyStories = await resolveFeatureStoriesRef(worktreeManifestSource(projectRoot), plan, body);
        return legacyStories === null ? [] : [legacyStories];
      },
    );
    const stories = storiesResolution.paths.find(
      (path) => storiesResolution.origin === 'legacy' || !storiesResolution.missing.includes(path),
    );
    if (stories) inputs.push(stories);
  }
  // Same-stem paths also cover removed documents that no longer appear in a glob.
  for (const identity of context.featureIdentities) {
    for (const prefix of ['stories', 'specs', 'plans', 'coherence', 'architecture']) {
      inputs.push(`.docs/${prefix}/${identity}.md`);
    }
    inputs.push(`.docs/decisions/adr-${identity}.md`);
  }
  // Decision records and diagrams are inputs only when the feature CITES
  // them. Binding every artifact in either directory made each upstream edit reopen
  // prd_audit / as-built on nearly every rebase, although
  // none of those gates read an uncited decision.  Scan the feature's own
  // documents (plan, coherence, stories, specs/PRD) for decision paths or
  // `adr-<stem>` references; a cited ADR edit still reopens its reviews.
  const cited = new Set<string>();
  const citedDiagrams = new Set<string>();
  for (const doc of [...new Set(inputs.map(repoPath))]) {
    if (doc.startsWith('.docs/decisions/')) continue;
    const text = await readFile(join(projectRoot, doc), 'utf8').catch(() => '');
    for (const stem of citedDecisionStems(text)) cited.add(`.docs/decisions/${stem}.md`);
    for (const diagram of citedArchitecturePaths(text, doc)) citedDiagrams.add(diagram);
  }
  inputs.push(...cited);
  inputs.push(...citedDiagrams);
  return [...new Set(inputs.map(repoPath))];
}

/** Decision-record stems (`adr-...`) a feature document references, by
 * path or by bare stem. */
export function citedDecisionStems(text: string): string[] {
  const stems = new Set<string>();
  for (const match of text.matchAll(/(?<![A-Za-z0-9_-])(adr-[A-Za-z0-9][A-Za-z0-9._-]*)/g)) {
    stems.add(match[1].replace(/\.md$/, '').replace(/[._-]+$/, ''));
  }
  return [...stems];
}

/** Diagrams follow the same explicit-citation rule as ADR records. */
export function citedArchitecturePaths(text: string, citingDocument = ''): string[] {
  const paths = new Set<string>();
  const add = (raw: string) => {
    const target = raw.split(/[?#]/, 1)[0] ?? '';
    if (!target.endsWith('.md')) return;
    const resolved = target.startsWith('.docs/')
      ? target
      : citingDocument
        ? posix.normalize(posix.join(posix.dirname(citingDocument), target))
        : target;
    if (/^\.docs\/architecture\/[A-Za-z0-9][A-Za-z0-9._/-]*\.md$/.test(resolved)) paths.add(resolved);
  };
  for (const match of text.matchAll(/\[[^\]]*\]\(([^\s)]+)(?:\s+[^)]*)?\)/g)) add(match[1]!);
  for (const match of text.matchAll(/(?:\.\/)?(\.docs\/architecture\/[A-Za-z0-9][A-Za-z0-9._/-]*\.md)/g)) {
    add(match[1]!);
  }
  return [...paths];
}

function reviewDelta(outcome: Extract<RebaseOutcome, { kind: 'changed' }>): string[] {
  return [...new Set([...outcome.changedCodePaths, ...(outcome.allChangedPaths ?? []).filter(isReviewDocumentPath)])];
}

export interface PerformRebaseOpts {
  /** Execution child that owns this replay; absent for an ordinary flat feature. */
  executionChild?: ChildId;
  /**
   * Enables the normal-finish-only prospective-merge policy. Omitted callers
   * retain the mandatory rebase required by recovery/re-kick paths.
   */
  finishMergeabilityCheck?: boolean;

  /**
   * Post-rebase evidence-citation translation (adr-2026-07-12-rebase-evidence-
   * stamp-translation.md), invoked on ANY clean rebase that actually ran
   * (commit shas are rewritten by every real rebase, independent of whether
   * the diff is code-classified as `changed` or `noop`), BEFORE the caller
   * applies rebase verdicts. Absent -> today's behavior, byte-identical no-op
   * (legacy/unit-test callers that don't pass a 4th argument).
   */
  translateAfterRebase?: (
    git: GitRunner,
    projectRoot: string,
    onto: string,
    origHead: string,
    head: string,
    flatten?: FlattenedReplayPlan,
  ) => Promise<void>;
}

export async function performRebase(
  git: GitRunner,
  projectRoot: string,
  localBase: string,
  opts?: PerformRebaseOpts,
): Promise<RebaseOutcome> {
  // No usable git work tree (e.g. a non-repo fixture, or git unavailable):
  // degrade to a no-op so the feature still completes (FR-3 spirit) rather
  // than HALTing on a missing remote/repo.
  const inRepo = await git(['rev-parse', '--is-inside-work-tree']);
  if (inRepo.exitCode !== 0 || inRepo.stdout.trim() !== 'true') {
    return { kind: 'noop', baseSha: null };
  }

  // FR-9 (negative path): a rebase already in progress — the operator cleared
  // .pipeline/HALT but did not finish — leaves HEAD detached at the base. That
  // state would otherwise look "current" to isBranchCurrent (HEAD..base == 0)
  // and ship a half-/un-rebased tree. Detect it BEFORE the current-branch check
  // and re-park. We check unmerged paths AND git's rebase state dir, so a
  // staged-but-not-`--continue`d rebase (no unmerged paths) is still caught.
  const preexistingConflicts = await conflictedFiles(git);
  if (preexistingConflicts.length > 0 || (await rebaseStateActive(git, projectRoot))) {
    return {
      kind: 'conflict_halt',
      conflicts: preexistingConflicts,
      reason:
        'rebase already in progress — finish resolving and run `git rebase --continue`, ' +
        'then clear .pipeline/HALT before re-queueing',
    };
  }

  const base = await resolveBase(git, localBase);

  // FR-4: already current → no-op, no re-verification.
  if (await isBranchCurrent(git, base.ref)) {
    return { kind: 'noop', baseSha: await resolveBaseSha(git, base.ref) };
  }

  // Normal finish needs merge readiness, while recovery callers need the base
  // commit in their worktree. Only the explicit finish policy may skip a real
  // rebase, and it does so before all rebase-only mutation/preflight work.
  const prospectiveMerge = opts?.finishMergeabilityCheck ? await classifyProspectiveMerge(git, base.ref) : undefined;
  if (prospectiveMerge === 'clean') {
    const skip = await classifyMergeableSkip(git, base, projectRoot);
    if (skip.skippable) {
      return {
        kind: 'mergeable_skip',
        baseRef: base.ref,
        baseSha: skip.baseSha,
        baseKind: base.kind,
      };
    }
    // Not skippable: fall through to the real rebase below. A textually clean
    // merge rebases cleanly too, so this costs a `changed`/`noop` outcome and a
    // downstream re-verification — never a conflict-resolution loop.
  }
  // A reported conflict (and an indeterminate assessment) deliberately falls
  // through to the established seal, rebase, and bounded resolver path below.

  // The mergeable-skip branch above owns its legacy base lookup and event
  // payload unchanged. Every remaining successful path carries this one
  // resolved base tip through its noop/changed outcome.
  const baseSha = await resolveBaseSha(git, base.ref);

  // A real rebase is about to move HEAD. Verify the durable DECIDE-artifact
  // authority first so a stale or tampered seal fails before history changes.
  // Repositories predating seals retain the legacy rebase behavior.
  try {
    await access(join(projectRoot, PROTECTED_ARTIFACT_SEAL_PATH));
    const verdict = await verifyProtectedArtifactSeal({
      projectRoot,
      // #1379: the #1047 self-amendment tolerance is guarded on this field, so
      // omitting it silently reports a feature's OWN amended DECIDE artifact as
      // a foreign mutation. Resolved here rather than accepted from the caller
      // so no call site can disable the tolerance by forgetting to pass it.
      featureDesc: await resolveFeatureDesc(projectRoot),
      baseBranch: base.branch,
    });
    if (!verdict.ok) throw new ProtectedArtifactSealRejection(verdict.reason);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  // Snapshot the pre-rebase tree before the rebase moves HEAD so clean replay
  // classification and evidence translation can use the original commit.
  const replaySeed: ReplayIdentitySeed = {
    preRebaseHead: (await git(['rev-parse', 'HEAD'])).stdout.trim(),
    mergeBase: (await git(['merge-base', 'HEAD', base.ref])).stdout.trim(),
    target: (await git(['rev-parse', base.ref])).stdout.trim(),
  };
  const persistedRecoveryAttempt = await persistRebaseRecoveryAttempt(
    projectRoot,
    replaySeed,
    rebaseRecoveryAttemptFilesystem,
    opts?.executionChild,
  );
  if (persistedRecoveryAttempt.kind === 'failed') {
    return {
      kind: 'conflict_halt',
      conflicts: [],
      reason: `could not persist rebase recovery attempt: ${persistedRecoveryAttempt.reason}`,
      startFailure: true,
      replaySeed,
    };
  }
  const recoveryAttempt = persistedRecoveryAttempt.kind === 'persisted' ? persistedRecoveryAttempt.attempt : undefined;
  const { preRebaseHead: preTree, mergeBase, target } = replaySeed;
  const attachReplayIdentity = async (outcome: RebaseOutcome): Promise<RebaseOutcome> => {
    if (outcome.kind !== 'changed' && outcome.kind !== 'noop') return outcome;
    const replay = await captureReplayIdentity(git, preTree, mergeBase, target);
    return replay === undefined ? outcome : { ...outcome, replay };
  };
  const attachReplaySeed = (outcome: Extract<RebaseOutcome, { kind: 'conflict_halt' }>): RebaseOutcome => ({
    ...outcome,
    replaySeed,
    ...(recoveryAttempt === undefined ? {} : { recoveryAttempt }),
  });
  const translateCompletedRebase = async (flatten?: FlattenedReplayPlan): Promise<void> => {
    if (!opts?.translateAfterRebase) return;
    const ontoSha = (await git(['rev-parse', base.ref])).stdout.trim();
    const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
    if (flatten) await opts.translateAfterRebase(git, projectRoot, ontoSha, preTree, head, flatten);
    else await opts.translateAfterRebase(git, projectRoot, ontoSha, preTree, head);
  };
  // `--autostash`: a daemon build/lint step can leave uncommitted changes in the
  // worktree (e.g. a formatter dropping an unused import without committing).
  // Plain `git rebase` refuses with "cannot rebase: You have unstaged changes",
  // which surfaces below as a 0-conflict failure and gets mis-parked as a "rebase
  // conflict" the operator can't resolve. Autostash stashes those changes, rebases,
  // and reapplies them — so a clean rebase still succeeds with a dirty tree. (A
  // genuine overlap makes the autostash pop conflict, still caught below.)
  const replayStart = await startFeatureReplay(git, base.ref, mergeBase, projectRoot);
  if (replayStart.kind === 'refused') {
    if (!replayStart.flattened) {
      return attachReplaySeed({
        kind: 'conflict_halt',
        conflicts: [],
        reason:
          replayStart.proof.kind === 'refused'
            ? replayStart.proof.reason
            : `replay conflicts at ${replayStart.proof.sha}`,
        startFailure: true,
      });
    }
    return replayStart.refusal;
  }
  const rebaseArgs = replayStart.rebaseArgs;
  const rebase = replayStart.result;
  const haltFailedRestoration = async (
    result: GitResult,
    quarantine?: RebaseQuarantine,
  ): Promise<RebaseOutcome | undefined> => {
    const restoration = await verifyAutostashRestoration(git, result);
    if (restoration.ok) return undefined;
    const quarantineDetail = quarantine
      ? `; quarantine directory: ${quarantine.directory}; quarantined paths: ${quarantine.paths.join(', ')}`
      : '';
    return attachReplaySeed({
      kind: 'conflict_halt',
      conflicts: restoration.conflicts,
      reason: `autostash restoration could not be verified after replay completed: ${restoration.reason}${quarantineDetail}`,
      resumeShape: 'completed-rebase',
      ...(quarantine === undefined ? {} : { quarantine }),
      ...(replayStart.flatten ? { flatten: replayStart.flatten, expectedSubjects: replayStart.expectedSubjects } : {}),
    });
  };
  if (rebase.exitCode === 0) {
    const restorationHalt = await haltFailedRestoration(rebase);
    if (restorationHalt) return restorationHalt;
    const outcome = await classifyClean(git, preTree, mergeBase, projectRoot, baseSha);
    // Every clean rebase that reaches here rewrites commit shas (the parent
    // changed), regardless of whether classifyClean's code-path heuristic
    // calls it `changed` or `noop` — a docs/config-only rebase still orphans
    // any evidence citation pinned to the pre-rebase shas. Translate
    // unconditionally on any real rebase, not gated on that heuristic.
    await translateCompletedRebase(replayStart.flatten);
    return attachReplayIdentity({
      ...(replayStart.flatten
        ? { ...outcome, flatten: replayStart.flatten, expectedSubjects: replayStart.expectedSubjects }
        : outcome),
    });
  }

  // Non-zero → conflicts (or another error). Inspect unmerged paths.
  const conflicts = await conflictedFiles(git);
  if (conflicts.length === 0) {
    // Git can refuse before it creates rebase state when an untracked file
    // would be overwritten. Heal only that exact, parser-confirmed refusal;
    // all other zero-conflict failures remain a never-started human halt.
    if (!(await rebaseStateActive(git, projectRoot))) {
      const paths = parseUntrackedOverwriteRefusal(rebase.stderr);
      if (paths.length > 0) {
        let quarantine: RebaseQuarantine | undefined;
        try {
          const confirmed = await confirmUntrackedRebasePaths(git, projectRoot, paths);
          const directory = await moveRebaseUntrackedPathsToQuarantine(projectRoot, confirmed);
          quarantine = { paths: confirmed, directory };
          const retry = await git(rebaseArgs);
          if (retry.exitCode === 0) {
            const restorationHalt = await haltFailedRestoration(retry, quarantine);
            if (restorationHalt) return restorationHalt;
            const outcome = await classifyClean(git, preTree, mergeBase, projectRoot, baseSha);
            await translateCompletedRebase(replayStart.flatten);
            return attachReplayIdentity({
              ...outcome,
              quarantine,
              ...(replayStart.flatten
                ? { flatten: replayStart.flatten, expectedSubjects: replayStart.expectedSubjects }
                : {}),
            });
          }
          const retryConflicts = await conflictedFiles(git);
          if (retryConflicts.length > 0) {
            return attachReplaySeed({
              kind: 'conflict_halt',
              conflicts: retryConflicts,
              reason: 'rebase conflict requires human resolution',
              quarantine,
              ...(replayStart.flatten
                ? { flatten: replayStart.flatten, expectedSubjects: replayStart.expectedSubjects }
                : {}),
            });
          }
          return attachReplaySeed({
            kind: 'conflict_halt',
            conflicts: [],
            reason: retry.stderr.trim() || 'rebase failed without reported conflicts',
            startFailure: !(await rebaseStateActive(git, projectRoot)),
            quarantine,
            ...(replayStart.flatten
              ? { flatten: replayStart.flatten, expectedSubjects: replayStart.expectedSubjects }
              : {}),
          });
        } catch (error) {
          return attachReplaySeed({
            kind: 'conflict_halt',
            conflicts: [],
            reason: `${rebase.stderr.trim() || 'rebase failed without reported conflicts'}\n${(error as Error).message}`,
            startFailure: true,
            ...(quarantine === undefined ? {} : { quarantine }),
            ...(replayStart.flatten
              ? { flatten: replayStart.flatten, expectedSubjects: replayStart.expectedSubjects }
              : {}),
          });
        }
      }
    }
    // No unmerged files but rebase failed — treat as a HALT-worthy error,
    // leaving the rebase in whatever state git left it.
    return attachReplaySeed({
      kind: 'conflict_halt',
      conflicts: [],
      reason: rebase.stderr.trim() || 'rebase failed without reported conflicts',
      startFailure: !(await rebaseStateActive(git, projectRoot)),
      ...(replayStart.flatten ? { flatten: replayStart.flatten, expectedSubjects: replayStart.expectedSubjects } : {}),
    });
  }

  // Any conflict remains paused for the generic resolver or a human.
  return attachReplaySeed({
    kind: 'conflict_halt',
    conflicts,
    reason: 'rebase conflict requires human resolution',
    ...(replayStart.flatten ? { flatten: replayStart.flatten, expectedSubjects: replayStart.expectedSubjects } : {}),
  });
}

/** Resolve a base ref to a stable provenance value without changing rebase control flow. */
async function resolveBaseSha(git: GitRunner, baseRef: string): Promise<string | null> {
  const result = await git(['rev-parse', baseRef]);
  return result.exitCode === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

/** Classify a clean rebase by whether it touched any code/test path. */
async function classifyClean(
  git: GitRunner,
  preTree: string,
  mergeBase?: string,
  projectRoot?: string,
  baseSha: string | null = null,
): Promise<RebaseOutcome> {
  // D: the rebase delta (preTree..HEAD). If this diff itself throws (a git
  // process crash, not just a non-zero exit — `changedPathsBetween` already
  // treats a non-zero exit as `[]`), D is uncomputable. A delta-aware
  // decision requires D to be trustworthy — an uncomputable D must never be
  // silently treated as "no code/test paths changed" (that would falsely
  // noop) nor left eligible for delta-aware invalidation. Fail closed by
  // treating it as if code/test paths changed AND forcing featureSurface to
  // undefined, so `applyRebaseVerdicts`/`classifyGateInvalidation` fall back
  // to the fixed invalidation set exactly like an uncomputable F.
  let changed: string[];
  let dUncomputable = false;
  try {
    changed = await changedPathsBetween(git, preTree, 'HEAD');
  } catch {
    changed = [];
    dUncomputable = true;
  }
  const codePaths = filterCodeOrTestPaths(changed);
  const documentInputs = projectRoot ? await resolveReviewInputs(projectRoot, changed) : [];
  if (!dUncomputable && codePaths.length === 0 && !changed.some((path) => documentInputs.includes(path))) {
    return { kind: 'noop', baseSha, allChangedPaths: changed };
  }
  // F: the feature's own claimed surface — files the feature's commits
  // touched, before the rebase (mergeBase..preTree). Threaded onto the
  // outcome for the delta-aware gate-invalidation classifier (Task 6+);
  // this task only computes and carries it through.
  let featureSurface: string[] | undefined;
  if (!dUncomputable && mergeBase) {
    try {
      const r = await git(['diff', '--name-only', mergeBase, preTree]);
      featureSurface =
        r.exitCode !== 0
          ? undefined
          : r.stdout
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line.length > 0);
    } catch {
      featureSurface = undefined;
    }
  }
  return {
    kind: 'changed',
    baseSha,
    changedCodePaths: codePaths,
    ...(dUncomputable ? {} : { allChangedPaths: changed }),
    featureSurface: !dUncomputable && codePaths.length === 0 ? [] : featureSurface,
    ...(dUncomputable ? {} : { documentInputs }),
  };
}

// ── Resolution loop (feat/rebase-resolution-skill) ───────────────────────────

export interface ResolutionVerdict {
  choice: 'superseded' | 'merged' | 'source';
  rationale: string;
  superseded: string[];
}

export type ResolutionAttempt = ({ resolved: true } | { resolved: false; reason: string }) & {
  verdict?: ResolutionVerdict;
} & ProviderAttributionMetadata;
export interface ResolutionContext {
  conflicts: string[];
  projectRoot: string;
  baseRef: string;
  /** An operator answer recorded for the conflicting replay, when available. */
  operatorDecision?: { answer: string; commit: string; paths: readonly string[] };
  /** Environment the resolver session's git commands must run under. */
  environment?: NodeJS.ProcessEnv;
  /** Explicit sweep-only exception; all normal callers remain strict. */
  supersessionJudgement?: boolean;
}
export type RebaseResolver = (ctx: ResolutionContext) => Promise<ResolutionAttempt>;

// ── Setup failure resolution (TS-3 / Task 9) ────────────────────────────────

export type SetupFailureAttempt = { attempted: true } & ProviderAttributionMetadata;
export interface SetupFailureContext {
  worktreePath: string;
  outputTail: string;
  slug: string;
}
export type SetupFailureResolver = (ctx: SetupFailureContext) => Promise<SetupFailureAttempt>;

// ── CI failure resolution (ci-fix resolver autofix) ─────────────────────────

/** A repair session result.  Session completion is deliberately not proof that
 * it produced a commit, passed verification, or was published. */
export type CiFailureAttempt = (
  | { kind: 'not-started'; reason?: CiRepairDiagnosticReason }
  | { kind: 'failed'; reason?: CiRepairDiagnosticReason }
  | { kind: 'session-completed' }
) &
  ProviderAttributionMetadata;
export interface CiFailureContext {
  worktreePath: string;
  prUrl: string;
  hint: string;
  slug: string;
}
export type CiFailureResolver = (ctx: CiFailureContext) => Promise<CiFailureAttempt>;

/**
 * Was a vanished feature commit's INTENT already realized by the base, rather
 * than lost?
 *
 * A rebase legitimately drops a commit whose work the new base already carries:
 * the replay empties it, either because the change is verbatim upstream or
 * because it conflicted with an upstream edit to the same region that a
 * resolver then settled in the base's favour. Both erase the subject this
 * guard looks for while losing nothing.
 *
 * End-state alone cannot separate that from a `--skip`: after either, HEAD
 * simply holds the base's shape of the region. What separates them is whether
 * the dropped commit's own intent survives — so this compares the commit's
 * diff against HEAD's content of the paths it touched:
 *
 *   - every line the commit ADDED is present in HEAD, and
 *   - no line it REMOVED is back in HEAD
 *
 * The upstream-equivalent fix (both sides delete the same dead code) passes:
 * its removals are gone and it added nothing. A `--skip`'d commit fails: the
 * content it introduced is simply absent.
 *
 * Fails closed — a rename, a binary hunk, or any git failure reports "not
 * superseded" and the HALT stands.
 */
interface DroppedFileEdit {
  oldPath: string | null;
  newPath: string | null;
  added: string[];
  removed: string[];
}

export type SupersessionVerdict =
  | { kind: 'superseded' }
  | {
      kind: 'rejected';
      cause:
        | 'unreadable commit diff'
        | 'binary commit diff'
        | 'empty commit diff'
        | 'deleted file still present'
        | 'added content absent'
        | 'unreadable parent file'
        | 'removed content reappeared';
      path: string | null;
    };

export type FeatureCommitPreservationVerdict =
  { kind: 'preserved' } | { kind: 'rejected'; missing: FeatureCommitPreservationFailure[] };

export interface FeatureCommitPreservationFailure {
  subject: string;
  sha?: string;
  cause:
    | Extract<SupersessionVerdict, { kind: 'rejected' }>['cause']
    | 'could not resolve pre-rebase commit'
    | 'could not inspect declared superseded commit'
    | 'declared superseded commit touches a non-test path'
    | 'undeclared superseded commit';
  path: string | null;
}

/** Render missing feature-commit evidence for the two acceptance-guard callers. */
export function formatFeatureCommitPreservationRejection(
  verdict: Extract<FeatureCommitPreservationVerdict, { kind: 'rejected' }>,
): string {
  const limit = 3;
  const entries = verdict.missing.slice(0, limit).map(({ subject, sha, cause, path }) => {
    const identity = sha ? ` (${sha.slice(0, 12)}; ` : ' (';
    const evidence = path ? `${cause}: ${path}` : cause;
    return `${subject}${identity}${evidence})`;
  });
  const omitted = verdict.missing.length - limit;
  const more = omitted > 0 ? `; and ${omitted} more missing subject(s) omitted` : '';
  return `feature commit(s) lost during resolution: ${entries.join('; ')}${more}`;
}

/** Count each line of `content`, trimmed. Blank lines are not counted. */
function lineCounts(content: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const raw of content.split('\n')) {
    const line = raw.trim();
    if (line) counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return counts;
}

/** Split a `git show -U0` body into one record per file it touched. */
function parseDroppedCommitDiff(diff: string): DroppedFileEdit[] | { binaryPath: string | null } {
  const edits: DroppedFileEdit[] = [];
  let current: DroppedFileEdit | null = null;
  let currentPath: string | null = null;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = { oldPath: null, newPath: null, added: [], removed: [] };
      edits.push(current);
      currentPath = /^diff --git a\/.+ b\/(.+)$/.exec(line)?.[1] ?? null;
      inHunk = false;
      continue;
    }
    if (line.startsWith('Binary files')) {
      const target = /^Binary files a\/.+ and b\/(.+) differ$/.exec(line)?.[1];
      return { binaryPath: target ?? current?.newPath ?? current?.oldPath ?? currentPath };
    }
    if (line.startsWith('GIT binary patch')) {
      return { binaryPath: current?.newPath ?? current?.oldPath ?? currentPath };
    }
    if (current === null) continue;
    if (line.startsWith('@@')) {
      inHunk = true;
      continue;
    }
    if (inHunk) {
      if (line.startsWith('+')) {
        const body = line.slice(1).trim();
        if (body) current.added.push(body);
      } else if (line.startsWith('-')) {
        const body = line.slice(1).trim();
        if (body) current.removed.push(body);
      }
      continue;
    }
    if (line.startsWith('--- ')) {
      const source = line.slice(4).trim();
      current.oldPath = source === '/dev/null' ? null : source.replace(/^a\//, '');
    } else if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      current.newPath = target === '/dev/null' ? null : target.replace(/^b\//, '');
    }
  }
  return edits;
}

export async function supersededByBase(git: GitRunner, sha: string): Promise<SupersessionVerdict> {
  // -U0: hunk bodies carry only the commit's own +/- lines, no context.
  const show = await git(['show', '--format=', '--unified=0', '--no-renames', sha]);
  if (show.exitCode !== 0) return { kind: 'rejected', cause: 'unreadable commit diff', path: null };
  const edits = parseDroppedCommitDiff(show.stdout);
  if (!Array.isArray(edits)) return { kind: 'rejected', cause: 'binary commit diff', path: edits.binaryPath };
  // A commit with no diff offers no evidence that its intent survives. Absence
  // of evidence is not supersession: fail closed and let the HALT stand.
  if (edits.length === 0) return { kind: 'rejected', cause: 'empty commit diff', path: null };

  for (const edit of edits) {
    if (edit.newPath === null) {
      // The commit deleted the file: its intent survives only if HEAD has no
      // such file either.
      if (edit.oldPath === null) return { kind: 'rejected', cause: 'unreadable commit diff', path: null };
      const stillThere = await git(['cat-file', '-e', `HEAD:${edit.oldPath}`]);
      if (stillThere.exitCode === 0)
        return { kind: 'rejected', cause: 'deleted file still present', path: edit.oldPath };
      continue;
    }

    const head = await git(['show', `HEAD:${edit.newPath}`]);
    if (head.exitCode !== 0) {
      // HEAD dropped the file. Anything the commit added is gone with it; a
      // pure deletion's intent is satisfied.
      if (edit.added.length > 0) return { kind: 'rejected', cause: 'added content absent', path: edit.newPath };
      continue;
    }
    const headCounts = lineCounts(head.stdout);

    // Additions must be present at least as often as the commit introduced them.
    for (const [line, count] of lineCounts(edit.added.join('\n'))) {
      if ((headCounts.get(line) ?? 0) < count)
        return { kind: 'rejected', cause: 'added content absent', path: edit.newPath };
    }

    // Removals are judged against the commit's OWN parent, not by bare presence:
    // a structural line like `});` legitimately survives elsewhere in the file.
    // What must hold is that HEAD carries no more copies than the removal left.
    if (edit.removed.length === 0) continue;
    const parentPath = edit.oldPath ?? edit.newPath;
    const parent = await git(['show', `${sha}^:${parentPath}`]);
    if (parent.exitCode !== 0) return { kind: 'rejected', cause: 'unreadable parent file', path: parentPath };
    const parentCounts = lineCounts(parent.stdout);
    for (const [line, count] of lineCounts(edit.removed.join('\n'))) {
      if ((headCounts.get(line) ?? 0) > (parentCounts.get(line) ?? 0) - count)
        return { kind: 'rejected', cause: 'removed content reappeared', path: edit.newPath };
    }
  }
  return { kind: 'superseded' };
}

/**
 * Check whether every commit subject from before the rebase is still present in
 * the current `baseRef..HEAD` range. Subject-set membership (not patch-id) lets
 * a conflict resolution legitimately change a commit's diff while keeping its
 * subject; a --skip'd commit loses its subject entirely and is caught here.
 *
 * A missing subject is not lost work on its own: when the base already carries
 * the commit's change, the replay empties it and git drops it. Each missing
 * subject is therefore resolved back to its pre-rebase commit (via `ORIG_HEAD`,
 * the tip git recorded before replaying) and put through {@link supersededByBase}
 * before the guard reports loss. A subject that cannot be resolved fails closed.
 *
 * Empty `subjectsBefore` → preserved (nothing to lose).
 */
export async function featureCommitsPreserved(
  git: GitRunner,
  baseRef: string,
  subjectsBefore: string[],
  declaredSuperseded?: string[],
): Promise<FeatureCommitPreservationVerdict & { excused?: Array<{ sha: string; subject: string }> }> {
  if (subjectsBefore.length === 0) return { kind: 'preserved' };
  const r = await git(['log', '--format=%s', `${baseRef}..HEAD`]);
  if (r.exitCode !== 0)
    return {
      kind: 'rejected',
      missing: subjectsBefore.map((subject) => ({ subject, cause: 'could not resolve pre-rebase commit', path: null })),
    };
  const currentSubjects = new Set(
    r.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0),
  );
  const missing = subjectsBefore.filter((s) => !currentSubjects.has(s));
  // Judgement mode checks every declaration on its own, not only those whose
  // subject went missing: a declared non-test commit is refused even when its
  // subject survived the rebase.
  const invalidDeclarations =
    declaredSuperseded === undefined ? [] : await invalidSupersededDeclarations(git, declaredSuperseded);
  if (missing.length === 0) {
    return invalidDeclarations.length === 0
      ? { kind: 'preserved' }
      : { kind: 'rejected', missing: invalidDeclarations };
  }

  // NUL-delimited so a subject containing whitespace still splits correctly.
  const pre = await git(['log', '--format=%H%x00%s', `${baseRef}..ORIG_HEAD`]);
  if (pre.exitCode !== 0)
    return {
      kind: 'rejected',
      missing: missing.map((subject) => ({ subject, cause: 'could not resolve pre-rebase commit', path: null })),
    };
  const shaBySubject = new Map<string, string>();
  for (const line of pre.stdout.split('\n')) {
    const [sha, subject] = line.split('\0');
    if (!sha?.trim() || subject === undefined) continue;
    // First writer wins: the newest commit carrying a repeated subject.
    if (!shaBySubject.has(subject.trim())) shaBySubject.set(subject.trim(), sha.trim());
  }

  const rejected: FeatureCommitPreservationFailure[] = [];
  const excused: Array<{ sha: string; subject: string }> = [];
  for (const subject of missing) {
    const sha = shaBySubject.get(subject);
    if (!sha) {
      rejected.push({ subject, cause: 'could not resolve pre-rebase commit', path: null });
      continue;
    }
    if (declaredSuperseded !== undefined) {
      if (!declaredSuperseded.includes(sha)) {
        // An array, even an empty one, selects judgement mode. Its declared
        // drops are the sole authority; do not let the legacy heuristic turn
        // an undeclared omission into an accepted resolution.
        rejected.push({ subject, sha, cause: 'undeclared superseded commit', path: null });
        continue;
      }
      // Already refused by the per-declaration check above.
      if (invalidDeclarations.some((failure) => failure.sha === sha)) continue;
      const paths = await git(['show', '--format=', '--name-only', sha]);
      const changed = paths.stdout
        .split('\n')
        .map((path) => path.trim())
        .filter(Boolean);
      const testOnly = paths.exitCode === 0 && changed.length > 0 && changed.every(isTestPath);
      if (testOnly) {
        excused.push({ sha, subject });
        continue;
      }
      // A declaration is a test-only exception. Never let an invalid
      // declaration fall through to the generic supersession heuristic.
      rejected.push({
        subject,
        sha,
        cause:
          paths.exitCode !== 0
            ? 'could not inspect declared superseded commit'
            : 'declared superseded commit touches a non-test path',
        path: changed.find((path) => !isTestPath(path)) ?? null,
      });
      continue;
    }
    // Omitted declarations preserve legacy strict callers: their existing
    // supersededByBase evidence remains the only permitted exception.
    const supersession = await supersededByBase(git, sha);
    if (supersession.kind === 'rejected') {
      rejected.push({ subject, sha, cause: supersession.cause, path: supersession.path });
    }
  }
  const failures = [...invalidDeclarations, ...rejected];
  return failures.length === 0 ? { kind: 'preserved', excused } : { kind: 'rejected', missing: failures };
}

/** Every declared superseded commit must be inspectable and touch only test paths. */
async function invalidSupersededDeclarations(
  git: GitRunner,
  declaredSuperseded: string[],
): Promise<FeatureCommitPreservationFailure[]> {
  const failures: FeatureCommitPreservationFailure[] = [];
  for (const sha of new Set(declaredSuperseded)) {
    const shown = await git(['show', '--format=%s', '--name-only', sha]);
    const [subject = sha, ...rest] = shown.stdout.split('\n').map((line) => line.trim());
    const changed = rest.filter(Boolean);
    if (shown.exitCode !== 0) {
      failures.push({ subject: sha, sha, cause: 'could not inspect declared superseded commit', path: null });
    } else if (changed.length === 0 || !changed.every(isTestPath)) {
      failures.push({
        subject,
        sha,
        cause: 'declared superseded commit touches a non-test path',
        path: changed.find((path) => !isTestPath(path)) ?? null,
      });
    }
  }
  return failures;
}

/**
 * Bounded resolution loop: dispatch `resolver` up to `cap` times attempting to
 * complete the paused rebase in `conflictOutcome`. Returns a reclassified
 * outcome when the resolver succeeds cleanly, or a `conflict_halt` when it
 * fails, gives up, or exhausts the cap.
 *
 * Acceptance guards (applied ONLY after the rebase completes, no retry):
 *   FR-8 isBranchCurrent  — branch must be current with the base it rebased onto.
 *   FR-9 featureCommitsPreserved — every pre-rebase feature commit subject must
 *        survive (catches --skip drops; tolerates diff-changing resolutions).
 *
 * The helper is PURE and git-injected (no event emission, no writeHalt, no
 * config reads). Callers wire those as needed.
 */
async function resolveRebaseConflictsInner(
  git: GitRunner,
  projectRoot: string,
  conflictOutcome: RebaseOutcome,
  resolver: RebaseResolver,
  cap: number,
  opts?: Pick<PerformRebaseOpts, 'translateAfterRebase'> & { supersessionJudgement?: boolean },
): Promise<RebaseOutcome> {
  // FR-7: cap of 0 disables resolution entirely.
  if (cap <= 0) return conflictOutcome;

  // Capture rebase state BEFORE calling the resolver (the --continue that
  // completes the rebase will remove the state directory).
  let onto: string | null = null;
  for (const name of ['rebase-merge/onto', 'rebase-apply/onto']) {
    const r = await git(['rev-parse', '--git-path', name]);
    if (r.exitCode !== 0) continue;
    const filePath = r.stdout.trim();
    if (!filePath) continue;
    const absPath = isAbsolute(filePath) ? filePath : join(projectRoot, filePath);
    try {
      const content = await readFile(absPath, 'utf-8');
      onto = content.trim();
      break;
    } catch {
      // file does not exist yet — try the next state dir name
    }
  }

  if (onto === null) {
    // Not actually mid-rebase — nothing to do.
    return conflictOutcome;
  }

  // This file disappears when a resolver completes the rebase.  Capture its
  // identity now so the completed-replay postcondition can still prove that
  // saved work was restored before any retry, translation, or guard.
  const pausedAutostash = await capturePausedAutostash(git, projectRoot);
  if (pausedAutostash.kind === 'failed') {
    return {
      kind: 'conflict_halt',
      conflicts: conflictOutcome.kind === 'conflict_halt' ? conflictOutcome.conflicts : [],
      reason: pausedAutostash.check,
      resumeShape: 'paused-rebase',
    };
  }

  // The rebase state retains ORIG_HEAD while paused: it is the feature tip
  // before replay began (the clean path's `preTree`). Its merge-base with
  // `onto` is the base before the advance (the clean path's `mergeBase`), so
  // the feature's own surface is preAdvanceBase..<pre-rebase tip>.
  const preAdvanceBaseResult = await git(['merge-base', 'ORIG_HEAD', onto]);
  const preAdvanceBase =
    preAdvanceBaseResult.exitCode === 0 && preAdvanceBaseResult.stdout.trim()
      ? preAdvanceBaseResult.stdout.trim()
      : undefined;
  const replaySeed = conflictOutcome.kind === 'conflict_halt' ? conflictOutcome.replaySeed : undefined;
  const attachResolvedReplay = async (outcome: RebaseOutcome): Promise<RebaseOutcome> => {
    if (outcome.kind !== 'changed' && outcome.kind !== 'noop') return outcome;
    // Recovery never reconstructs P/B/O from mutable ORIG_HEAD or rebase
    // state. If the driver did not capture a seed before replay, no completed
    // replay authority may escape this continuation.
    if (!replaySeed) return outcome;
    const replay = await captureReplayIdentity(git, replaySeed.preRebaseHead, replaySeed.mergeBase, replaySeed.target);
    return replay === undefined ? outcome : { ...outcome, replay };
  };

  // A flattened todo deliberately omits side lineage and ancestry-only merges.
  // Its captured list, rather than mutable ORIG_HEAD history, is FR-9's authority.
  // Merge-free replays retain the historical ORIG_HEAD calculation.
  const subjectsBefore =
    conflictOutcome.expectedSubjects ??
    (await (async () => {
      const subjR = await git(['log', '--format=%s', `${onto}..ORIG_HEAD`]);
      return subjR.exitCode === 0
        ? subjR.stdout
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.length > 0)
        : [];
    })());

  // Use the conflict list already captured in the outcome (avoids a redundant
  // git call and is consistent with the snapshot at conflict time).
  const conflicts = conflictOutcome.kind === 'conflict_halt' ? conflictOutcome.conflicts : await conflictedFiles(git);
  // A rebase can need several resolver calls. Keep every declaration made by
  // a successful call so the terminal FR-9 check sees the whole judgement.
  const declaredSuperseded = new Set<string>();

  for (let attempt = 1; attempt <= cap; attempt++) {
    // Refresh the conflicted-file list each attempt: a multi-patch rebase can
    // pause again on a DIFFERENT set of files after a partial `--continue`, so a
    // retry must see the current conflicts, not the snapshot from conflict time.
    const attemptConflicts = await conflictedFiles(git);
    const ctxConflicts = attemptConflicts.length > 0 ? attemptConflicts : conflicts;
    // The sweep-only exception is scoped to the conflict set for *this*
    // replay attempt. A later runtime conflict must immediately return to the
    // ordinary strict resolver path.
    const supersessionJudgement =
      opts?.supersessionJudgement === true && ctxConflicts.length > 0 && ctxConflicts.every(isTestPath);
    const result = await resolver({ conflicts: ctxConflicts, projectRoot, baseRef: onto, supersessionJudgement });
    // Strict callers may receive an unsolicited verdict from a provider, but
    // it must never relax their preservation guard.
    if (supersessionJudgement) {
      for (const sha of result.verdict?.superseded ?? []) declaredSuperseded.add(sha);
    }

    // A resolver can report failure after its own continuation command has
    // already completed the replay. Check restoration before treating that
    // report as an ordinary paused-rebase failure, because retrying cannot
    // repair a completed replay with saved-work residue.
    const replayCompleted = !(await rebaseStateActive(git, projectRoot));
    const completedRestorationHalt = async (): Promise<RebaseOutcome | undefined> => {
      if (!replayCompleted) return undefined;
      const restoration = await verifyAutostashRestoration(
        git,
        { exitCode: 0, stdout: '', stderr: '' },
        pausedAutostash.kind === 'captured' ? pausedAutostash.stashId : undefined,
      );
      return restoration.ok
        ? undefined
        : {
            kind: 'conflict_halt',
            conflicts: restoration.conflicts,
            reason: `autostash restoration could not be verified after replay completed: ${restoration.reason}`,
            resumeShape: 'completed-rebase',
          };
    };
    if (!result.resolved) {
      const restorationHalt = await completedRestorationHalt();
      if (restorationHalt) return restorationHalt;
      if (result.providerSetupExhaustion) {
        return {
          kind: 'setup_stop',
          conflicts,
          reason: 'every configured provider is unavailable during setup',
        };
      }
      // FR-6: resolver gave up — short-circuit, no further attempts.
      return {
        kind: 'conflict_halt',
        conflicts,
        reason: (result as { resolved: false; reason: string }).reason || 'resolver gave up',
      };
    }

    // result.resolved === true — check whether the rebase actually finished.
    const restorationHalt = await completedRestorationHalt();
    if (restorationHalt) return restorationHalt;
    if (!replayCompleted) {
      // Rebase did NOT complete — count as a failed attempt and retry.
      continue;
    }

    // Rebase completed. Run acceptance guards (NO retry on failure — a
    // completed-but-bad rebase is a definitive rejection, not a transient error).

    // FR-8: branch must be current with the base it rebased onto.
    if (!(await isBranchCurrent(git, onto))) {
      return {
        kind: 'conflict_halt',
        conflicts,
        reason: 'rebase resolution left the branch not current with base',
        resumeShape: 'completed-rebase',
      };
    }

    // FR-9: every pre-rebase feature commit subject must still be present.
    const preservationDeclarations = opts?.supersessionJudgement === true ? [...declaredSuperseded] : undefined;
    const preserved = await featureCommitsPreserved(git, onto, subjectsBefore, preservationDeclarations);
    if (preserved.kind === 'rejected') {
      return {
        kind: 'conflict_halt',
        conflicts,
        reason: formatFeatureCommitPreservationRejection(preserved),
        resumeShape: 'completed-rebase',
      };
    }

    // Both guards pass. Classify exactly as a clean rebase would
    // (adr-2026-07-20-post-rebase-delta-aware-invalidation): the delta is the
    // true tree change preTree..HEAD (pre-rebase tip → post-rebase tip), NOT
    // `onto..HEAD` — that is the whole feature diff against main and
    // reporting it re-opened every gate for a one-file base advance
    // (projects-cannot-add, 2026-09-21: 110 paths reported, 9 real). The
    // feature surface is preAdvanceBase..preTree so gate invalidation can be
    // delta-aware; an unavailable merge-base leaves it undefined and
    // `applyRebaseVerdicts` falls back to the fixed invalidation set.
    // preTree is the seed's `preRebaseHead`, captured by the driver before the
    // initial rebase moved HEAD — never mutable ORIG_HEAD, which the resolver
    // may have clobbered.
    const resolvedBase = await git(['rev-parse', onto]);
    const baseSha = resolvedBase.exitCode === 0 && resolvedBase.stdout.trim() ? resolvedBase.stdout.trim() : null;
    const resolvedOutcome: RebaseOutcome = replaySeed
      ? await classifyClean(git, replaySeed.preRebaseHead, preAdvanceBase, projectRoot, baseSha)
      : await classifyResolvedWithoutSeed(git, onto, preAdvanceBase, projectRoot, baseSha);
    // Resolver completion rewrites the same feature commits as the clean
    // `performRebase` path. The seed was captured before the initial rebase
    // moved HEAD; never reconstruct its original head from mutable ORIG_HEAD.
    // Guard failures return above, so no rewrite map is persisted for a
    // rejected or unresolved continuation.
    if (replaySeed && opts?.translateAfterRebase) {
      const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
      if (conflictOutcome.flatten) {
        await opts.translateAfterRebase(
          git,
          projectRoot,
          onto,
          replaySeed.preRebaseHead,
          head,
          conflictOutcome.flatten,
        );
      } else {
        await opts.translateAfterRebase(git, projectRoot, onto, replaySeed.preRebaseHead, head);
      }
    }
    return attachResolvedReplay({
      ...(conflictOutcome.flatten ? { ...resolvedOutcome, flatten: conflictOutcome.flatten } : resolvedOutcome),
    });
  }

  // All cap attempts consumed without the rebase completing.
  return {
    kind: 'conflict_halt',
    conflicts,
    reason: `rebase resolution failed after ${cap} attempt(s)`,
  };
}

/**
 * Fallback classification for a resolved rebase whose driver captured no
 * replay seed: the pre-rebase tip is unknowable, so the true delta cannot be
 * computed. Fail closed on the established `onto..HEAD` replayed-path set
 * with no featureSurface (→ fixed invalidation set); the pre-advance-base..onto
 * delta is optional attribution metadata only and never turns a successfully
 * resolved rebase into a conflict halt.
 */
async function classifyResolvedWithoutSeed(
  git: GitRunner,
  onto: string,
  preAdvanceBase: string | undefined,
  projectRoot: string,
  baseSha: string | null,
): Promise<RebaseOutcome> {
  let changedCodePaths: string[];
  try {
    const replayed = await git(['diff', '--name-only', onto, 'HEAD']);
    if (replayed.exitCode !== 0) {
      return { kind: 'changed', baseSha, changedCodePaths: [] };
    }
    changedCodePaths = filterCodeOrTestPaths(
      replayed.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    );
  } catch {
    return { kind: 'changed', baseSha, changedCodePaths: [] };
  }

  let allChangedPaths: string[] | undefined;
  if (preAdvanceBase !== undefined) {
    try {
      const delta = await git(['diff', '--name-only', preAdvanceBase, onto]);
      if (delta.exitCode === 0) {
        allChangedPaths = delta.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0);
      }
    } catch {
      // Complete-delta attribution is optional after resolution succeeds.
    }
  }
  const documentInputs = await resolveReviewInputs(projectRoot, allChangedPaths ?? []);
  const documentsChanged = allChangedPaths?.some((path) => documentInputs.includes(path)) ?? false;
  return changedCodePaths.length > 0 || documentsChanged
    ? {
        documentInputs,
        ...(changedCodePaths.length === 0 ? { featureSurface: [] } : {}),
        kind: 'changed',
        baseSha,
        changedCodePaths,
        ...(allChangedPaths === undefined ? {} : { allChangedPaths }),
      }
    : { kind: 'noop', baseSha, ...(allChangedPaths === undefined ? {} : { allChangedPaths }) };
}

/**
 * Resolve a paused rebase while retaining any recovery record created before
 * the conflict. Both the finish-time and autoresolve callers use this export,
 * so quarantine metadata must survive every rebuilt outcome here.
 */
export async function resolveRebaseConflicts(
  git: GitRunner,
  projectRoot: string,
  conflictOutcome: RebaseOutcome,
  resolver: RebaseResolver,
  cap: number,
  opts?: Pick<PerformRebaseOpts, 'translateAfterRebase'> & { supersessionJudgement?: boolean },
): Promise<RebaseOutcome> {
  const resolved = await resolveRebaseConflictsInner(git, projectRoot, conflictOutcome, resolver, cap, opts);
  return conflictOutcome.quarantine === undefined ? resolved : { ...resolved, quarantine: conflictOutcome.quarantine };
}

/**
 * Gated wrapper around {@link resolveRebaseConflicts}. This is the piece of the
 * daemon's rebase mechanism that BOTH `conductor.ts`'s finish-time `runRebaseStep`
 * and `daemon-rekick.ts`'s FR-12 play-forward `resumeRebaseFirst` must share so a
 * conflict reached on EITHER path gets the same bounded automated `/rebase`
 * resolution before a human HALT (#300 — the play-forward path previously wrote a
 * bare HALT on the first conflict).
 *
 *   - A non-`conflict_halt` outcome passes through untouched.
 *   - `cap <= 0` or no `resolve` fn → the conflict is returned unchanged (FR-7);
 *     the caller writes the HALT, exactly the pre-resolution behavior.
 *   - Otherwise `resolve` is dispatched up to `cap` times; a throwing `resolve`
 *     degrades to a failed attempt (→ eventual HALT) and never propagates.
 *
 * Event emission stays at the call site via the optional `onAttempt` / `onSettled`
 * callbacks so this helper preserves `rebase.ts`'s "pure, git-injected, no event
 * coupling" contract. A throwing callback is swallowed (best-effort observability
 * must never block resolution).
 */
export async function runGatedRebaseResolution(opts: {
  git: GitRunner;
  projectRoot: string;
  outcome: RebaseOutcome;
  cap: number;
  resolve?: RebaseResolver;
  /** Carries the caller's evidence-translation seam across resolver completion. */
  translateAfterRebase?: PerformRebaseOpts['translateAfterRebase'];
  /** Fired before each resolver dispatch with the 1-based attempt index + cap. */
  onAttempt?: (index: number, cap: number) => void | Promise<void>;
  /** Fired once after the loop settles: `succeeded` (rebase completed) or `exhausted`. */
  onSettled?: (kind: 'succeeded' | 'exhausted') => void | Promise<void>;
}): Promise<RebaseOutcome> {
  const { git, projectRoot, outcome, cap, resolve, translateAfterRebase, onAttempt, onSettled } = opts;
  if (outcome.kind !== 'conflict_halt') return outcome;
  // A replay which has already completed but failed its restoration
  // postcondition has no paused rebase for a resolver to advance.
  if (outcome.resumeShape === 'completed-rebase') return outcome;
  if (cap <= 0 || !resolve) return outcome;

  let attempt = 0;
  const countingResolver: RebaseResolver = async (ctx) => {
    attempt += 1;
    if (onAttempt) {
      try {
        await onAttempt(attempt, cap);
      } catch {
        /* best-effort: observability must not block resolution */
      }
    }
    try {
      return await resolve(ctx);
    } catch (err) {
      return { resolved: false, reason: err instanceof Error ? err.message : String(err) };
    }
  };

  const resolved = await resolveRebaseConflicts(git, projectRoot, outcome, countingResolver, cap, {
    translateAfterRebase,
  });
  if (onSettled) {
    try {
      await onSettled(resolved.kind === 'changed' || resolved.kind === 'noop' ? 'succeeded' : 'exhausted');
    } catch {
      /* best-effort */
    }
  }
  return resolved.kind === 'conflict_halt' && outcome.recoveryAttempt !== undefined
    ? { ...resolved, recoveryAttempt: outcome.recoveryAttempt }
    : resolved;
}

// ── Verdict + event wiring (consumed by the conductor) ───────────────────────

/**
 * A classifier can say that a gate's inputs were untouched, but that is not
 * evidence that the gate ever passed.  Preserve only a durable, non-skip PASS
 * with a verifiable original judge identity.
 *
 */
async function applicableOriginalPass(
  projectRoot: string,
  gate: StepName,
  preRebaseHead: string,
  git: GitRunner | undefined,
  child?: ChildId,
  priorOperation?: RebaseOperationRecord,
  effectiveCoverageContext?: ReviewCoverageBindingContext,
): Promise<{ verdict: GateVerdict; priorLinks?: readonly ReplayPreservationLink[] } | undefined> {
  const verdict = await readVerdict(projectRoot, gate, isRegionStep(gate) ? child : undefined);
  if (!isApplicableOriginalPass(verdict)) return undefined;
  const requiresCoverage = gate === 'build_review' || gate === 'prd_audit' || gate === 'architecture_review_as_built';
  if (requiresCoverage) {
    if (!git) return undefined;
    const coverage = await currentGateReviewCoverage(projectRoot, gate);
    const currentCoverage = await currentGateReviewCoverageBinding(projectRoot, gate, git, effectiveCoverageContext);
    if (
      coverage === null ||
      currentCoverage === null ||
      compareReviewCoverage(coverage, currentCoverage).kind !== 'available'
    )
      return undefined;
  }
  const identity = await currentPreservedJudgeIdentity(projectRoot, gate);
  if (!git || !identity) return undefined;
  if (verdict!.preservation) {
    const priorLinks = await replayBoundAuthorityLinks(
      { projectRoot, git },
      gate,
      identity.codeStamp,
      preRebaseHead,
      priorOperation,
      effectiveCoverageContext,
    );
    return priorLinks === null ? undefined : { verdict: verdict!, priorLinks };
  }
  return (await gateVerdictStillValid(
    { projectRoot, git },
    gate,
    identity.codeStamp,
    preRebaseHead,
    effectiveCoverageContext,
  )) === 'preserve'
    ? { verdict: verdict! }
    : undefined;
}

function canonicalVerdictDigest(verdict: GateVerdict): string {
  const { preservation: _preservation, ...canonical } = verdict;
  return `sha256:${createHash('sha256').update(JSON.stringify(canonical)).digest('hex')}`;
}

/**
 * Write the gate verdicts implied by a rebase outcome and return whether the
 * rebase gate itself is satisfied (→ proceed to finish) or the loop must HALT.
 *
 *   noop / mergeable_skip → rebase satisfied (no downstream invalidation).
 *   changed                   → rebase satisfied, BUT downstream gates
 *                               (build, + manual_test if it ran) are kicked
 *                               back unsatisfied so the loop re-verifies.
 *   conflict_halt             → rebase NOT satisfied; caller writes HALT.
 */
export type RebasePreVerifier = (step: StepName) => Promise<{
  done: boolean;
  reason?: string;
  preservationBasis?: 'test_suite_drift_budget';
}>;

/**
 * The one writer for a gate that lost replay preservation.  A tree-attesting
 * completion check may replace it with fresh objective evidence; every other
 * gate is re-opened with the ordinary rebase kickback record.
 */
export async function reverifyOrInvalidateRebaseGate(
  projectRoot: string,
  gate: StepName,
  preVerify: RebasePreVerifier | undefined,
  evidence: string,
  invalidateOnFailure = true,
  child?: ChildId,
  cause?: RestackCause,
): Promise<
  | { kind: 'reverified'; preservationBasis?: 'test_suite_drift_budget' }
  | { kind: 'invalidated' }
  | { kind: 'unverified' }
> {
  const gateChild = isRegionStep(gate) ? child : undefined;
  const definition = ALL_STEPS.find((step) => step.name === gate);
  if (definition?.treeAttestingCompletion && preVerify) {
    try {
      const verification = await preVerify(gate);
      if (verification.done) {
        await writeVerdict(
          projectRoot,
          gate,
          {
            satisfied: true,
            reason:
              verification.preservationBasis === 'test_suite_drift_budget'
                ? 're-verified mechanically after file-changing rebase — test-suite PASS preserved within drift budget'
                : 're-verified mechanically after file-changing rebase — evidence remains intact',
            checkedAt: Date.now(),
          },
          gateChild,
        );
        return {
          kind: 'reverified',
          ...(verification.preservationBasis === undefined
            ? {}
            : { preservationBasis: verification.preservationBasis }),
        };
      }
    } catch {
      // An unavailable mechanical check falls through to the fail-closed rerun.
    }
  }
  if (!invalidateOnFailure) return { kind: 'unverified' };
  await writeVerdict(
    projectRoot,
    gate,
    {
      satisfied: false,
      reason: 'invalidated by file-changing rebase',
      checkedAt: Date.now(),
      kickback: { from: 'rebase', evidence, ...(cause === undefined ? {} : { cause }) },
    },
    gateChild,
  );
  return { kind: 'invalidated' };
}

export async function applyRebaseVerdicts(
  projectRoot: string,
  outcome: RebaseOutcome,
  ranManualTest: boolean,
  preVerify?: RebasePreVerifier,
  git?: GitRunner,
  regrade?: {
    /** Provider boundary for the post-rebase regrade judgement. */
    judge?: RebaseRegradeJudge;
    /** Event-spine sink for the `rebase_regrade_judged` verdict. */
    emit?: (event: Extract<ConductorEvent, { type: 'rebase_regrade_judged' }>) => Promise<void>;
  },
  child?: ChildId,
  cause?: RestackCause,
  effectiveCoverageContext?: ReviewCoverageBindingContext,
  /** Stable recovery identity, so an interrupted provisional fence can resume. */
  operationId?: string,
): Promise<{
  satisfied: boolean;
  kickedBack: StepName[];
  reverified: StepName[];
  preserved?: Array<{ gate: StepName; basis: 'test_suite_drift_budget' }>;
  /** The replay-aware decision actually applied to gate records. */
  preservedGates?: StepName[];
  /** Immutable original PASS candidates consumed by the transition service. */
  preservedCandidates?: RebasePreservedCandidate[];
  replay?: ReplayEvidence;
  /** Applied dispatch decision, not a post-hoc path-count inference. */
  gateOutcomes?: Partial<Record<StepName, { scope: 'subset' | 'full'; reason: string }>>;
}> {
  switch (outcome.kind) {
    case 'conflict_halt':
    case 'flatten_refused':
    case 'setup_stop': {
      // A setup-only resolver exhaustion leaves the rebase paused exactly like an
      // unresolved conflict: the gate stays unsatisfied and the run parks.
      await writeVerdict(projectRoot, 'rebase', {
        satisfied: false,
        reason:
          outcome.kind === 'setup_stop'
            ? `rebase resolution paused — provider setup unavailable: ${outcome.reason}`
            : outcome.kind === 'flatten_refused'
              ? `rebase flatten refused: ${outcome.reason}`
              : `rebase conflict: ${outcome.reason}`,
        checkedAt: Date.now(),
      });
      return { satisfied: false, kickedBack: [], reverified: [] };
    }
    case 'noop':
    case 'mergeable_skip':
    case 'changed':
      break;
    default:
      return assertNeverRebaseOutcome(outcome);
  }

  // The preceding applied operation is the authority for a chained replay.
  // Capture it before publishing this move's provisional `applying` fence:
  // reading it afterwards observes the new descriptor and makes a valid
  // second rebase look like it has no predecessor.
  const previousRebaseOperation = (await readVerdict(projectRoot, 'rebase'))?.rebaseOperation;

  // A completed file-changing rebase is a cross-file operation.  Publish its
  // `applying` fence before pre-verification or any downstream gate record is
  // touched, so an interruption cannot expose a mixture of old PASS evidence
  // and new rebase effects as eligible for finish.  The shared transition
  // replaces this provisional descriptor with the exact decision and marks it
  // applied only after its state batch and gate records agree.
  const provisionalReplay: ReplayEvidence | undefined =
    outcome.kind === 'changed'
      ? {
          preRebaseHead: outcome.replay?.preRebaseHead ?? '',
          mergeBase: outcome.replay?.mergeBase ?? '',
          target: outcome.replay?.target ?? '',
          completedHead: outcome.replay?.completedHead ?? '',
          kind: 'unproved' as const,
        }
      : undefined;
  const provisionalOperation =
    provisionalReplay === undefined
      ? undefined
      : {
          id:
            operationId ?? `preparing-${createHash('sha256').update(JSON.stringify(provisionalReplay)).digest('hex')}`,
          status: 'applying' as const,
          transition: { preserved: [], invalidated: [], reverified: [] },
          replay: provisionalReplay,
        };

  // rebase gate is satisfied (branch now current with base).
  const satisfiedVerdict: GateVerdict = {
    satisfied: true,
    reason:
      outcome.kind === 'noop'
        ? 'branch already current with base'
        : outcome.kind === 'mergeable_skip'
          ? `branch is mergeable with ${outcome.baseRef}@${outcome.baseSha ?? 'unknown'} ` +
            `(${outcome.baseKind}), which has no code/test changes since the merge-base; rebase skipped`
          : outcome.kind === 'changed' && outcome.changedCodePaths.length === 0 && outcome.documentInputs !== undefined
            ? 'rebased onto base (review inputs changed — affected reviews re-verify)'
            : outcome.kind === 'changed' && outcome.featureSurface === undefined
              ? 'rebased onto base (code changed — feature surface F uncomputable, fail-closed to legacy invalidate-all)'
              : 'rebased onto base (code changed — downstream re-verify)',
    checkedAt: Date.now(),
    ...(provisionalOperation === undefined ? {} : { rebaseOperation: provisionalOperation }),
  };
  await writeVerdict(projectRoot, 'rebase', satisfiedVerdict);

  if (outcome.kind !== 'changed') {
    return { satisfied: true, kickedBack: [], reverified: [] };
  }

  // FR-5: code/test paths changed → invalidate downstream gates kickback-shaped.
  const delta = reviewDelta(outcome);
  const documentOnly = outcome.changedCodePaths.length === 0 && outcome.documentInputs !== undefined;
  const evidence =
    `rebase changed paths: ${delta.slice(0, 5).join(', ')}` + (delta.length > 5 ? ` (+${delta.length - 5} more)` : '');
  const kickedBack: StepName[] = [];
  const reverified: StepName[] = [];
  const preserved: Array<{ gate: StepName; basis: 'test_suite_drift_budget' }> = [];

  // Pre-verify every gate whose registry declaration says its completion
  // predicate mechanically attests the current tree/history. A successful
  // check refreshes its objective verdict; a false result, unavailable
  // capability, or thrown check falls through to the normal fail-closed
  // kickback below.
  const reverifiedGates = new Set<StepName>();
  if (preVerify && !documentOnly) {
    for (const gate of ALL_STEPS.filter((step) => step.treeAttestingCompletion)) {
      const rerun = await reverifyOrInvalidateRebaseGate(projectRoot, gate.name, preVerify, evidence, false, child);
      if (rerun.kind === 'reverified') {
        reverified.push(gate.name);
        reverifiedGates.add(gate.name);
        if (rerun.preservationBasis === 'test_suite_drift_budget') {
          preserved.push({ gate: gate.name, basis: rerun.preservationBasis });
        }
      }
    }
  }

  // test_suite forms the deterministic BUILD gate after build; build_review
  // follows it. A file-changing rebase can stale
  // any of those proofs, so each must be invalidated before SHIP can resume.
  // Task 6 (ADR-2026-07-20): when the feature's claimed surface (F) is
  // available, select the invalidation set via classifyGateInvalidation
  // instead of the fixed set — a delta that never touches the feature's own
  // runtime source (only foreign runtime, or test/docs paths) preserves the
  // feature-runtime-scoped judged gates (prd_audit,
  // architecture_review_as_built) rather than blindly re-opening them.
  //
  // Fallback (Tasks 10-11 harden this further): if `featureSurface` is
  // missing on the outcome, F is uncomputable — fall back to the FULL
  // legacy invalidate-all set as a safe default rather than guess. Per the
  // ADR's fail-closed invariant, this must cover every judged gate this
  // feature's classifier can invalidate — not just the pre-#655 fixed four
  // — or a gate whose surface can't be proven to miss the delta would be
  // silently left un-re-verified (prd_audit/architecture_review_as_built
  // included).
  // Path overlap alone cannot distinguish an upstream edit in the same file
  // from a changed replay. Use the exact reconstructed merge tree whenever
  // the completed replay supplied immutable identities; an unavailable proof
  // remains conservative through the replay classifier.
  const replayComparison = git && outcome.replay ? await compareReplayTree(git, outcome.replay) : undefined;
  // The classifier owns the complete replay decision.  Feed it each
  // gate's durable coverage rather than accepting a path/tree preservation
  // and attempting to reject stale authority later in the writer.  A gate
  // without typed coverage is explicitly represented as unavailable, which
  // makes the classifier order full verification for that gate.
  const replayCoverageByGate =
    outcome.featureSurface !== undefined && replayComparison
      ? Object.fromEntries(
          await Promise.all(
            Object.keys(GATE_SURFACE).map(async (gate) => {
              const coverage = await currentGateReviewCoverage(projectRoot, gate as StepName);
              const current = await currentGateReviewCoverageBinding(
                projectRoot,
                gate as StepName,
                git!,
                effectiveCoverageContext,
              );
              return [gate, coverage === null || current === null ? undefined : { prior: coverage, current }] as const;
            }),
          ),
        )
      : undefined;
  const classifiedReplay =
    outcome.featureSurface !== undefined && replayComparison
      ? classifyReplayGateInvalidation(
          delta,
          outcome.featureSurface,
          ranManualTest,
          replayComparison,
          outcome.documentInputs,
          replayCoverageByGate,
        )
      : undefined;
  // ADR-2026-07-20 amendment: a replay that CHANGED the feature's own
  // contribution leaves the document-bound judged gates' inputs intact, so
  // the path classifier preserves them — but whether the resolved diff now
  // warrants a new grade is a judgement call.  Machinery scopes the bounded
  // own-diff delta and validates the closed verdict; an LLM judges.  Missing,
  // failed, or invalid judgement reopens every candidate (fail-closed).
  let replayPartition = classifiedReplay;
  if (classifiedReplay && replayComparison?.kind === 'changed' && git) {
    const candidates: RebaseRegradeGate[] = [];
    for (const gate of REBASE_REGRADE_GATES) {
      if (!classifiedReplay.preserved.includes(gate)) continue;
      if (isSkipVerdict(await readVerdict(projectRoot, gate, isRegionStep(gate) ? child : undefined))) continue;
      candidates.push(gate);
    }
    if (candidates.length > 0) {
      const decision = await judgeRebaseRegrade(
        () => computeOwnContributionDelta(git, replayComparison.identity, candidates),
        candidates,
        regrade?.judge,
      );
      await regrade?.emit?.({
        type: 'rebase_regrade_judged',
        step: 'rebase',
        outcome: decision.outcome,
        candidates: [...decision.candidates],
        reopened: [...decision.reopen],
        changedFiles: [...decision.changedFiles],
        completedHead: replayComparison.identity.completedHead,
        ...(decision.rationale === undefined ? {} : { rationale: decision.rationale }),
        ...(decision.reason === undefined ? {} : { reason: decision.reason }),
      });
      if (decision.reopen.length > 0) {
        const reopen = new Set<string>(decision.reopen);
        replayPartition = {
          preserved: classifiedReplay.preserved.filter((gate) => !reopen.has(gate)),
          invalidated: [...classifiedReplay.invalidated, ...decision.reopen],
          candidates: classifiedReplay.candidates.map((candidate) =>
            reopen.has(candidate.gate) ? { ...candidate, decision: 'invalidate' as const } : candidate,
          ),
        };
      }
    }
  }
  const partition =
    outcome.featureSurface !== undefined
      ? (replayPartition ??
        classifyGateInvalidation(delta, outcome.featureSurface, ranManualTest, outcome.documentInputs))
      : undefined;
  // The classifier is an input boundary: persisted or cross-version callers
  // can still name a retired gate. Apply replay effects only to the current
  // lifecycle registry, so an old `coverage_binding` decision cannot recreate
  // its gate verdict after the step has been removed.
  const activeGates = new Set<StepName>(ALL_STEPS.map((step) => step.name));
  const activePartition =
    partition === undefined
      ? undefined
      : {
          preserved: partition.preserved.filter((gate): gate is StepName => activeGates.has(gate as StepName)),
          invalidated: partition.invalidated.filter((gate): gate is StepName => activeGates.has(gate as StepName)),
        };
  // A current original PASS is enough to retain a classifier-preserved gate.
  // Capturing replay identity is stricter: it grants the PASS durable bounded
  // replay authority for later readers.  A gate is never named preserved
  // unless it has that authority: the transition descriptor and the durable
  // preservation records are one matched pair.
  const applicableOriginalPasses = new Set<StepName>();
  const preservedCandidates: RebasePreservedCandidate[] = [];
  const fullReviewInputs = replayPartition === undefined ? [] : await resolveReviewInputs(projectRoot, [], true);
  // Bind documents to their content, not the replay head.  A second
  // unrelated rebase necessarily has a different commit even when every
  // governing document is byte-for-byte identical.
  const relevantInputIdentities = await Promise.all(
    fullReviewInputs.map(async (path) => {
      try {
        return formatRelevantInputIdentity(path, await readFile(join(projectRoot, path), 'utf8'));
      } catch (error) {
        // Same-stem documents are optional derived inputs. Their confirmed
        // absence is a real, stable state; an explicitly cited/declarative
        // input remains unprovable when it cannot be read.
        if (
          (error as NodeJS.ErrnoException).code === 'ENOENT' &&
          /^\.docs\/(?:stories|specs|plans|coherence|architecture)\/[^/]+\.md$|^\.docs\/decisions\/adr-[^/]+\.md$/.test(
            path,
          )
        )
          return absentRelevantInputIdentity(path);
        // An unreadable declared input is deliberately unprovable.  Preserve
        // the path shape so downstream authority validation rejects it rather
        // than silently dropping a governing input.
        return unavailableRelevantInputIdentity(path);
      }
    }),
  );
  // Only the replay classifier has immutable candidate provenance. The legacy
  // path retains its existing gate-selection behavior but cannot mint bounded
  // replay authority from a path-only preservation.
  const replayCandidates = (replayPartition?.candidates ?? []).filter((candidate) =>
    activeGates.has(candidate.gate as StepName),
  );
  if (activePartition !== undefined) {
    for (const gate of activePartition.preserved) {
      const applicable = await applicableOriginalPass(
        projectRoot,
        gate,
        outcome.replay?.preRebaseHead ?? '',
        git,
        child,
        previousRebaseOperation,
        effectiveCoverageContext,
      );
      const classified = replayCandidates.find((candidate) => candidate.gate === gate);
      if (applicable) {
        applicableOriginalPasses.add(gate);
      }
      if (applicable && classified) {
        const identity = await currentPreservedJudgeIdentity(projectRoot, gate);
        if (identity && git) {
          const links = applicable.priorLinks;
          // A chain is bounded; the next replay would be the ninth link and
          // therefore needs a fresh judgement rather than an unreadable stamp.
          if (links !== undefined && links.length >= 8) continue;
          if (links === undefined) {
            const ancestry = await git([
              'merge-base',
              '--is-ancestor',
              identity.codeStamp,
              outcome.replay?.preRebaseHead ?? '',
            ]);
            if (ancestry.exitCode !== 0) continue;
          }
          preservedCandidates.push({
            gate,
            original: identity,
            originalVerdictDigest: canonicalVerdictDigest(applicable.verdict),
            // `activeInputs` is only the changed slice.  Bound every resolved
            // review document instead, so a later story/plan/coherence/ADR
            // edit cannot silently retain this replay authority.
            relevantInputIdentities,
            ...(links === undefined ? {} : { links }),
          });
        }
      }
    }
  }
  // A classifier candidate is not an applied preservation effect.  Every
  // candidate must either carry the bounded original-judge identity consumed
  // by the transition or be explicitly re-opened.  In particular this keeps
  // coverage/build/test-suite passes that lack stampable provenance out of
  // the gap between the classifier and the applied decision.
  const boundPreservations = new Set(preservedCandidates.map(({ gate }) => gate));
  const unprovedPreservations =
    activePartition === undefined ? [] : activePartition.preserved.filter((gate) => !boundPreservations.has(gate));
  const targets: StepName[] =
    activePartition !== undefined
      ? // A completed BUILD is attested before this decision is applied. Replay
        // equivalence changes which reviews need another judgement, not whether
        // the already-established authoring/BUILD work is selected again by tail
        // position. Current combined-tree verification remains in test_suite.
        [...activePartition.invalidated, ...unprovedPreservations]
      : ([
          'build',
          ...Object.keys(GATE_SURFACE).filter((gate) => ranManualTest || gate !== 'manual_test'),
        ] as StepName[]);
  // Applying the classifier's invalidated and unproved-preservation buckets
  // directly makes observable verdict/event order depend on why a gate
  // reopened. Keep effects in lifecycle order, with changed requirement
  // inputs refreshing their audit first.
  const activePrdInputChanged = reviewDelta(outcome).some(
    (path) => path.startsWith('.docs/stories/') || path.startsWith('.docs/specs/'),
  );
  const gateOrder = new Map<StepName, number>([
    ['prd_audit', activePrdInputChanged ? 0 : 3],
    ['build_review', Number(activePrdInputChanged)],
    ['test_suite', 1 + Number(activePrdInputChanged)],
    ['manual_test', 2 + Number(activePrdInputChanged)],
    ['architecture_review_as_built', 4],
  ]);
  const orderedTargets = [...new Set(targets)].sort(
    (left, right) => (gateOrder.get(left) ?? -1) - (gateOrder.get(right) ?? -1),
  );
  const gateOutcomes: Partial<Record<StepName, { scope: 'subset' | 'full'; reason: string }>> = {};
  for (const target of orderedTargets) {
    const targetChild = isRegionStep(target) ? child : undefined;
    const before = await readVerdict(projectRoot, target, targetChild);
    if (isSkipVerdict(before)) continue;
    // A successful tree-attesting pre-verify has already written this gate's
    // fresh satisfied verdict, so it is not kicked back.
    if (reverifiedGates.has(target)) {
      continue;
    }
    // An ordinary failure/kickback is newer authority than this rebase's
    // failed preservation candidate.  It already keeps the gate open; do not
    // replace its evidence with a generic rebase invalidation.
    if (unprovedPreservations.includes(target)) {
      const current = await readVerdict(projectRoot, target, targetChild);
      if (current && (!current.satisfied || current.kickback || isSkipVerdict(current))) {
        kickedBack.push(target);
        continue;
      }
    }
    await reverifyOrInvalidateRebaseGate(projectRoot, target, undefined, evidence, true, child, cause);
    kickedBack.push(target);
    const matched =
      outcome.featureSurface === undefined
        ? []
        : (projectGateSurfaces(delta, outcome.featureSurface, outcome.documentInputs)[GATE_SURFACE[target] ?? 'build']
            ?.matchedPaths ?? []);
    const classifiedReason = replayPartition?.candidates.find((candidate) => candidate.gate === target)?.reason;
    const regradeReopened =
      replayPartition?.candidates.find((candidate) => candidate.gate === target)?.decision === 'invalidate' &&
      classifiedReplay?.preserved.includes(target);
    gateOutcomes[target] = {
      // A path match is not a dispatch assignment.  Until the gate's runner
      // has accepted a bounded assignment, report the conservative full
      // review that is actually being scheduled.
      scope: 'full',
      reason: unprovedPreservations.includes(target)
        ? 'preservation evidence unavailable'
        : (classifiedReason ??
          (regradeReopened
            ? 'regrade reopened reviewed contribution'
            : matched.length > 0
              ? 'replay changed reviewed inputs'
              : 'feature surface uncomputable')),
    };
  }
  // A completed changed rebase without P/B/O is still a first-class,
  // conservative transition. The current HEAD supplies only an operation
  // identity; `unproved` prohibits every preservation.
  const missingReplayHead = !replayComparison && git ? (await git(['rev-parse', 'HEAD'])).stdout.trim() : '';
  const transitionReplay = replayComparison
    ? {
        preRebaseHead: replayComparison.identity.preRebaseHead,
        mergeBase: replayComparison.identity.mergeBase,
        target: replayComparison.identity.target,
        completedHead: replayComparison.identity.completedHead,
        ...(replayComparison.kind === 'unproved'
          ? { kind: 'unproved' as const }
          : { kind: 'proved' as const, expectedTree: replayComparison.expectedTree }),
      }
    : missingReplayHead
      ? {
          preRebaseHead: missingReplayHead,
          mergeBase: missingReplayHead,
          target: missingReplayHead,
          completedHead: missingReplayHead,
          kind: 'unproved' as const,
        }
      : undefined;
  return {
    satisfied: true,
    kickedBack,
    reverified,
    ...(preservedCandidates.length === 0 ? {} : { preservedGates: preservedCandidates.map(({ gate }) => gate) }),
    ...(preservedCandidates.length === 0 ? {} : { preservedCandidates }),
    ...(preserved.length === 0 ? {} : { preserved }),
    ...(transitionReplay ? { replay: transitionReplay } : {}),
    ...(Object.keys(gateOutcomes).length === 0 ? {} : { gateOutcomes }),
  };
}

/**
 * Record rebase-step completion in engine state (#436 refactor).
 *
 * A rebase outcome is "done" for state-recording purposes whenever
 * `applyRebaseVerdicts` wrote a satisfied gate verdict — i.e. every outcome
 * kind except `conflict_halt` (noop / changed leave
 * the branch current with base). A `conflict_halt` outcome parks the step for
 * human resolution and must NOT be stamped — the gate stays
 * unsatisfied and a resumed run needs to re-attempt the rebase.
 *
 * Shared by the in-loop `runRebaseStep` (conductor.ts) and the pre-loop
 * `resumeRebaseFirst` re-kick path (daemon-rekick.ts) so both call sites
 * record identically instead of drifting (#436).
 */
export async function recordRebaseStepCompletion(stateFilePath: string, outcome: RebaseOutcome): Promise<void> {
  switch (outcome.kind) {
    case 'conflict_halt':
    case 'flatten_refused':
      return;
    case 'setup_stop':
      await saveStepStatus(stateFilePath, 'rebase', 'refused');
      return;
    case 'noop':
    case 'mergeable_skip':
    case 'changed':
      await saveStepStatus(stateFilePath, 'rebase', 'done');
      return;
    default:
      return assertNeverRebaseOutcome(outcome);
  }
}

/**
 * Emit a `rebase_gate_invalidated` or `rebase_gate_preserved` event for
 * every judged gate `classifyGateInvalidation` classified (Tasks 8-9,
 * ADR-2026-07-20).
 *
 * For invalidated gates, `matchedPaths` carries only the delta paths that
 * justify invalidating THIS specific gate, per its `GATE_SURFACE` kind:
 *   - 'feature-prd-inputs' (prd_audit): changed declared stories/spec/PRD
 *     inputs only.
 *   - 'feature-coverage-inputs' (architecture_review_as_built): changed declared plan, coherence,
 *     stories, spec and cited-ADR inputs only.
 *   - 'feature-codetest' (build_review): featureSrc ∪ the feature's own test
 *     paths.
 *   - 'all-runtime' (manual_test): featureSrc ∪ foreignSrc.
 *   - 'any-codetest' (test_suite): the full delta (test ∪ featureSrc ∪
 *     foreignSrc).
 *
 * For preserved gates, `surface` is the gate's DECLARED dependency surface
 * (non-empty — what the gate depends on, per the ADR decision table), not
 * the (empty, by construction) intersection with the delta — a preserved
 * gate still has a real declared surface, it simply wasn't hit. For
 * 'feature-runtime' kind this is `F ∩ runtime` (the feature's own runtime
 * paths), for 'feature-codetest' it is `F ∩ (runtime ∪ test)`, and for
 * 'feature-runtime-or-prd-inputs' it also declares the document prefixes;
 * for 'all-runtime'/'any-codetest' kind — whose declared surface is
 * the whole runtime tree and isn't a finite path list derivable from this
 * rebase's delta — a descriptive sentinel is used instead.
 * `deltaConsidered` carries the same per-kind matched-path computation as
 * `matchedPaths` above (empty for a preserved gate, by construction — that
 * emptiness is precisely why it was preserved).
 *
 * A no-op when the outcome isn't a file-changing rebase. When `featureSurface`
 * is unavailable, `classifyGateInvalidation` cannot be applied — see the
 * fixed-set fallback in applyRebaseVerdicts — so no classification-derived
 * event is emitted. A `preverifiedPreserved` gate is still emitted on that
 * path (S7.5): its preservation was established mechanically by the
 * pre-verify, independently of F, so it is knowable when nothing else is.
 * Omitting it left a real preservation invisible on the spine — neither
 * invalidated nor preserved.
 */
type RebaseGatePreservation = {
  gate: StepName;
  basis: 'test_suite_drift_budget';
};

type AppliedRebaseGateDecision = {
  kickedBack: readonly StepName[];
  reverified: readonly StepName[];
  /** Replay-aware candidate gates that survived original-PASS validation. */
  preservedGates?: readonly StepName[];
  preserved?: readonly RebaseGatePreservation[];
  convergenceCredit?: { gate: 'build_review' };
  gateOutcomes?: Partial<Record<StepName, { scope: 'subset' | 'full'; reason: string }>>;
};

/** The state scope whose replay decision this event records. */
export type RebaseReplayEventOwner = { readonly kind: 'feature' | 'child'; readonly id?: string };

/**
 * Record the assignment a replay-invalidated review gate actually dispatched.
 *
 * The replay transition has already reported its full-scope applied decision
 * and evidence reason. A runner can add one correlated event only after it
 * proves that the current inventory permits a narrower assignment.
 */
export async function emitAcceptedScopedReplayAssignment(
  events: ConductorEventEmitter | undefined,
  projectRoot: string,
  gate: 'prd_audit' | 'architecture_review_as_built',
  reason: 'replay retained independent criteria' | 'replay retained independent obligations',
): Promise<void> {
  const pendingReplay = (await readVerdict(projectRoot, 'rebase'))?.rebaseOperation;
  if (pendingReplay?.status !== 'applied' || !pendingReplay.transition.invalidated.includes(gate)) return;
  await events?.emit({
    type: 'rebase_gate_invalidated',
    gate,
    owner: { kind: 'feature' },
    matchedPaths: [`<scoped ${gate} assignment>`],
    scope: 'subset',
    reason,
  });
}

function isAppliedRebaseGateDecision(
  applied: AppliedRebaseGateDecision | readonly RebaseGatePreservation[] | undefined,
): applied is AppliedRebaseGateDecision {
  // `Array.isArray` does not narrow a readonly-array union sufficiently for
  // the declarations build.  The decision has required object-only fields,
  // so use that contract as the discriminator for the legacy list overload.
  return applied !== undefined && !Array.isArray(applied);
}

function isRebaseGatePreservationList(
  applied: AppliedRebaseGateDecision | readonly RebaseGatePreservation[] | undefined,
): applied is readonly RebaseGatePreservation[] {
  return Array.isArray(applied);
}

export async function emitGateInvalidationEvents(
  events: ConductorEventEmitter,
  outcome: RebaseOutcome,
  ranManualTest: boolean,
  applied?: AppliedRebaseGateDecision | readonly RebaseGatePreservation[],
  owner: RebaseReplayEventOwner = { kind: 'feature' },
): Promise<void> {
  if (outcome.kind !== 'changed') return;

  // A candidate preservation without valid prior evidence is a kickback after
  // application. Report that actual effect, never the pre-application guess.
  // Array.isArray's built-in predicate only narrows mutable arrays. This
  // explicit guard preserves the readonly list alternative, so both call
  // shapes remain type-safe: the applied decision or its preservation list.
  const application = isAppliedRebaseGateDecision(applied) ? applied : undefined;
  const preverifiedPreserved: readonly RebaseGatePreservation[] = application
    ? (application.preserved ?? [])
    : isRebaseGatePreservationList(applied)
      ? applied
      : [];

  if (outcome.featureSurface === undefined) {
    // F is uncomputable: no declared surface and no delta partition exist, so
    // the event carries the pre-verified fact alone rather than fabricating a
    // surface it cannot derive.
    for (const { gate, basis } of preverifiedPreserved) {
      await events.emit({
        type: 'rebase_gate_preserved',
        gate,
        surface: ['<feature surface uncomputable>'],
        deltaConsidered: [],
        basis,
        owner,
        scope: 'preserve',
      });
    }
    // The applied fail-closed invalidation is known even when its ordinary
    // surface projection is not.  Reuse the preservation placeholder rather
    // than creating a parallel observability channel.
    for (const gate of (application?.kickedBack ?? []).filter((gate) => GATE_SURFACE[gate] !== undefined)) {
      if (!preverifiedPreserved.some((preserved) => preserved.gate === gate)) {
        await events.emit({
          type: 'kickback',
          from: 'rebase',
          to: gate as StepName,
          count: 1,
          ...(application?.convergenceCredit?.gate === gate
            ? { convergenceCredit: application.convergenceCredit }
            : {}),
        });
        await events.emit({
          type: 'rebase_gate_invalidated',
          gate,
          matchedPaths: ['<feature surface uncomputable>'],
          owner,
          scope: application?.gateOutcomes?.[gate as StepName]?.scope ?? 'full',
          reason: application?.gateOutcomes?.[gate as StepName]?.reason ?? 'feature surface uncomputable',
        });
      }
    }
    return;
  }

  const projections = projectGateSurfaces(reviewDelta(outcome), outcome.featureSurface, outcome.documentInputs);
  const preservationBases = new Map(preverifiedPreserved.map(({ gate, basis }) => [gate, basis]));
  // The state transition and events must describe the same applied decision.
  // Only the legacy optional call shape computes a path-only fallback.
  const legacy =
    application === undefined
      ? classifyGateInvalidation(reviewDelta(outcome), outcome.featureSurface, ranManualTest, outcome.documentInputs)
      : undefined;
  const invalidated = application ? application.kickedBack : legacy!.invalidated;
  const preserved = application
    ? (application.preservedGates ?? []).filter((gate) => !invalidated.includes(gate))
    : legacy!.preserved;

  // `applyRebaseVerdicts` also reports the mechanical BUILD gate in its
  // applied kickbacks. BUILD deliberately has no declared review surface and
  // therefore no rebase_gate_invalidated event shape. Emit only surface-map
  // gates here; attempting to project BUILD used an undefined key and turned
  // an otherwise successful rebase into a HALT.
  for (const gate of invalidated.filter((gate) => GATE_SURFACE[gate] !== undefined)) {
    if (preservationBases.has(gate as StepName)) continue;
    // The generic kickback is the lifecycle occurrence consumed by existing
    // kickback observers; emit it from this shared applied-result path so
    // foreground and daemon re-kick each see precisely the same decision.
    if (application) {
      await events.emit({
        type: 'kickback',
        from: 'rebase',
        to: gate as StepName,
        count: 1,
        ...(application.convergenceCredit?.gate === gate ? { convergenceCredit: application.convergenceCredit } : {}),
      });
    }
    await events.emit({
      type: 'rebase_gate_invalidated',
      gate: gate as StepName,
      matchedPaths: projections[GATE_SURFACE[gate]!].matchedPaths,
      owner,
      scope: application?.gateOutcomes?.[gate as StepName]?.scope ?? 'full',
      reason: application?.gateOutcomes?.[gate as StepName]?.reason ?? 'preservation evidence unavailable',
    });
  }

  for (const gate of new Set([...preserved, ...preservationBases.keys()])) {
    if (GATE_SURFACE[gate] === undefined) continue;
    await events.emit({
      type: 'rebase_gate_preserved',
      gate: gate as StepName,
      surface: projections[GATE_SURFACE[gate]!].declaredSurface,
      deltaConsidered: projections[GATE_SURFACE[gate]!].matchedPaths,
      owner,
      scope: 'preserve',
      reason: 'replay preserved reviewed inputs',
      ...(preservationBases.has(gate as StepName) ? { basis: preservationBases.get(gate as StepName)! } : {}),
    });
  }
}

/** Map a rebase outcome to its structured event. Best-effort emission. */
export async function emitRebaseEvent(events: ConductorEventEmitter, outcome: RebaseOutcome): Promise<void> {
  try {
    if (outcome.quarantine) {
      await events.emit({
        type: 'rebase_untracked_quarantined',
        paths: outcome.quarantine.paths,
        directory: outcome.quarantine.directory,
      });
    }
    // The audit is an observation of a flattened replay, independent of the
    // later changed/noop classification.  Emit it once and only on the event
    // spine; it deliberately has no sidecar or daemon-log representation.
    if (outcome.flatten) {
      await events.emit({ type: 'rebase_merge_audit', ...outcome.flatten.audit });
    }
    switch (outcome.kind) {
      case 'noop':
        await events.emit(
          outcome.allChangedPaths === undefined
            ? { type: 'rebase_noop', baseSha: outcome.baseSha ?? null }
            : {
                type: 'rebase_changed',
                changedPaths: [],
                allChangedPaths: outcome.allChangedPaths,
                baseSha: outcome.baseSha ?? null,
              },
        );
        break;
      case 'mergeable_skip':
        await events.emit({
          type: 'rebase_mergeable_skip',
          baseRef: outcome.baseRef,
          baseSha: outcome.baseSha,
          baseKind: outcome.baseKind,
        });
        break;
      case 'changed':
        await events.emit({
          type: 'rebase_changed',
          changedPaths: outcome.changedCodePaths,
          baseSha: outcome.baseSha ?? null,
          ...(outcome.allChangedPaths === undefined ? {} : { allChangedPaths: outcome.allChangedPaths }),
        });
        break;
      case 'conflict_halt':
        await events.emit({
          type: 'rebase_conflict_halt',
          step: 'rebase',
          reason: outcome.reason,
          conflicts: outcome.conflicts,
        });
        break;
      case 'flatten_refused':
        await events.emit({
          type: 'rebase_conflict_halt',
          step: 'rebase',
          reason: outcome.reason,
          conflicts: outcome.conflicts,
          mergeAudit: {
            flattenedMerges: outcome.mergeSha ? [outcome.mergeSha] : [],
            ancestryOnlyMerges: [],
            sideLineageCount: 0,
            parents: outcome.parents,
            flattenedSha: outcome.flattenedSha,
            conflicts: outcome.conflicts,
          },
        });
        break;
      case 'setup_stop':
        // Same parked terminal as a conflict halt; the reason names setup so the
        // observation stays distinguishable from resolver exhaustion.
        await events.emit({
          type: 'rebase_conflict_halt',
          step: 'rebase',
          reason: `provider setup unavailable: ${outcome.reason}`,
          conflicts: outcome.conflicts,
        });
        break;
      default:
        assertNeverRebaseOutcome(outcome);
    }
  } catch {
    /* best-effort: event failure must not affect the rebase result */
  }
}

// ── .docs keep-both resolver ────────────────────────────────────────────────

/**
 * Deterministic resolver for .docs/ conflicts: keep both sides of add/add or
 * rename/rename conflicts by preserving both versions with distinct names,
 * then stage and continue the rebase.
 *
 * STRICT SCOPE: Only processes add/add and rename/rename conflicts within .docs/.
 * Rejects:
 *   - Any conflict outside .docs/
 *   - Edit conflicts (content collision on same file)
 *   - Mixed scenarios (some .docs/, some non-.docs/)
 *
 * Returns {resolved: true} when all .docs/ conflicts are kept-both resolved
 * and the rebase --continue succeeds. Returns {resolved: false, reason} if
 * any conflict is out of scope or if rebase --continue fails.
 */
export const docsKeepBothResolver: RebaseResolver = async (ctx) => {
  const { conflicts, projectRoot } = ctx;

  // Only resolve .docs/ conflicts; anything else is not our domain.
  if (!conflicts.every((f) => f.startsWith('.docs/'))) {
    return { resolved: false, reason: 'non-.docs/ conflicts cannot be keep-both resolved' };
  }

  const git = makeGitRunner(projectRoot);

  try {
    // Resolve each .docs/ conflict by keeping both sides.
    // For rename/rename conflicts, multiple paths might be in the conflicts list but belong
    // to the same conflict (original file + both renamed versions). We process them and then
    // use git add -A to stage everything in .docs/.
    for (const conflictedFile of conflicts) {
      await resolveDocsConflictKeepBoth(git, projectRoot, conflictedFile);
    }

    // Stage all changes in .docs/ directory (covers add/add and rename/rename resolutions).
    const stageResult = await git(['add', '-A', '.docs/']);
    if (stageResult.exitCode !== 0) {
      return { resolved: false, reason: 'failed to stage resolved .docs/ files' };
    }

    // Continue the rebase.
    const cont = await git(['-c', 'core.editor=true', 'rebase', '--continue']);
    if (cont.exitCode !== 0) {
      return { resolved: false, reason: 'rebase --continue failed after .docs keep-both resolution' };
    }

    return { resolved: true };
  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e);
    // Distinguish between scope rejections (edit conflicts) and unexpected errors.
    if (errorMsg.includes('edit conflict')) {
      return {
        resolved: false,
        reason: `${errorMsg} — not in keep-both scope`,
      };
    }
    return { resolved: false, reason: `unexpected error during .docs resolution: ${errorMsg}` };
  }
};

/**
 * Resolve a single .docs/ conflict by keeping both versions. Handles ONLY:
 *   - add/add: write both stage 2 and stage 3 to distinct filenames
 *   - rename/rename: both renamed versions already distinct, just keep both
 *
 * REJECTS:
 *   - edit conflicts: same file with common ancestor, both sides edited content
 *   - delete/edit or other asymmetric conflicts
 *
 * Throws an error if the conflict is not add/add or rename/rename.
 * Returns the paths of resolved files to be staged (for valid conflicts only).
 */
async function resolveDocsConflictKeepBoth(
  git: GitRunner,
  projectRoot: string,
  conflictedFile: string,
): Promise<string[]> {
  const resolvedPaths: string[] = [];

  // Get the unmerged status to determine conflict type.
  const statusR = await git(['ls-files', '--stage', conflictedFile]);
  const stages = statusR.stdout
    .trim()
    .split('\n')
    .filter((l) => l.length > 0);

  if (stages.length === 0) {
    // File not in index — shouldn't happen, but no-op.
    return resolvedPaths;
  }

  // Parse stages: each line is "mode hash stage\tpath"
  // Stages: 1 = common ancestor, 2 = ours (base), 3 = theirs (feature).
  const stageMap = new Map<number, string>();
  for (const line of stages) {
    const m = line.match(/^(\d+)\s+[0-9a-f]+\s+(\d+)\t(.+)$/);
    if (m) {
      const stage = parseInt(m[2], 10);
      const path = m[3];
      stageMap.set(stage, path);
    }
  }

  // Determine the conflict type by which stages are present.
  const hasStage1 = stageMap.has(1);
  const hasStage2 = stageMap.has(2);
  const hasStage3 = stageMap.has(3);

  if (!hasStage2 || !hasStage3) {
    // Not a typical conflict with both sides — shouldn't happen.
    return resolvedPaths;
  }

  if (!hasStage1) {
    // add/add conflict: both sides added the file, no common ancestor.
    // Write both versions with suffixes to distinguish them.
    const { dir, name, ext } = parsePath(conflictedFile);
    const base2 = await git(['show', `:2:${conflictedFile}`]);
    const base3 = await git(['show', `:3:${conflictedFile}`]);

    if (base2.exitCode === 0 && base3.exitCode === 0) {
      const path2 = join(dir, `${name}~ours${ext}`);
      const path3 = join(dir, `${name}~theirs${ext}`);
      await writeFile(join(projectRoot, path2), base2.stdout, 'utf-8');
      await writeFile(join(projectRoot, path3), base3.stdout, 'utf-8');
      resolvedPaths.push(path2, path3);
      // Remove the conflicted entry itself from the index.
      await git(['rm', conflictedFile]);
    }
  } else {
    // hasStage1 = true: either edit conflict or rename/rename.
    // Distinguish: rename/rename has stage2Path !== stage3Path; edit conflict has them equal.
    const stage2Path = stageMap.get(2);
    const stage3Path = stageMap.get(3);

    // If stage 2 and stage 3 point to the same path, it's an edit conflict → reject.
    if (stage2Path === stage3Path) {
      throw new Error(
        `edit conflict (content divergence) in ${conflictedFile} — keep-both can only resolve add/add or rename/rename`,
      );
    }

    // rename/rename conflict: both sides renamed the same file differently.
    if (stage2Path && stage3Path) {
      // Extract the content from both stages.
      const stage2Content = await git(['show', `:2:${conflictedFile}`]);
      const stage3Content = await git(['show', `:3:${conflictedFile}`]);

      // If the git show commands fail, try using the renamed paths directly.
      let content2: string = '';
      let content3: string = '';

      if (stage2Content.exitCode === 0) {
        content2 = stage2Content.stdout;
      } else {
        // Fallback: try to read from the renamed path in the index
        const fallback2 = await git(['show', `:2:${stage2Path}`]);
        if (fallback2.exitCode === 0) content2 = fallback2.stdout;
      }

      if (stage3Content.exitCode === 0) {
        content3 = stage3Content.stdout;
      } else {
        // Fallback: try to read from the renamed path in the index
        const fallback3 = await git(['show', `:3:${stage3Path}`]);
        if (fallback3.exitCode === 0) content3 = fallback3.stdout;
      }

      // Write both versions to their renamed paths if we have content.
      if (content2 || content3) {
        if (content2) {
          await writeFile(join(projectRoot, stage2Path), content2, 'utf-8');
          resolvedPaths.push(stage2Path);
        }
        if (content3) {
          await writeFile(join(projectRoot, stage3Path), content3, 'utf-8');
          resolvedPaths.push(stage3Path);
        }
        // Remove the original conflicted file from the index.
        await git(['rm', '--cached', conflictedFile]);
      }
    }
  }

  return resolvedPaths;
}

/** Parse a path into {dir, name, ext} for suffix manipulation. */
function parsePath(path: string): { dir: string; name: string; ext: string } {
  const lastSlash = path.lastIndexOf('/');
  const dir = lastSlash >= 0 ? path.slice(0, lastSlash) : '.';
  const file = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;

  const lastDot = file.lastIndexOf('.');
  const name = lastDot >= 0 ? file.slice(0, lastDot) : file;
  const ext = lastDot >= 0 ? file.slice(lastDot) : '';

  return { dir, name, ext };
}

// ── Tier 1 resolver driver ──────────────────────────────────────────────────

/**
 * Tier 1 deterministic resolution driver for safe .docs/ keep-both conflicts
 * on a paused rebase.
 *
 * Returns {resolved: string[], remaining: string[]} tracking which conflicted
 * files were resolved and which remain. A file is considered resolved if:
 *   - It was in the original conflict list AND
 *   - A resolver successfully handled it (staged the resolution)
 *
 * Strategy: Stage all resolvable conflicts, then attempt ONE rebase --continue.
 * If it succeeds, all staged files are considered resolved. If it fails
 * (due to unresolvable conflicts), we keep the staging and report what was
 * attempted. The rebase remains paused with a mix of staged + unstaged conflicts.
 *
 * Operates in one pass:
 *   1. Identify .docs/ conflicts and attempt resolution (stage only, no continue)
 *   2. Attempt ONE rebase --continue
 *   3. Check what conflicts remain
 */
export async function runTier1(
  git: GitRunner,
  projectRoot: string,
): Promise<{ resolved: string[]; remaining: string[] }> {
  const originalConflicts = await conflictedFiles(git);

  // If no conflicts, nothing to do.
  if (originalConflicts.length === 0) {
    return { resolved: [], remaining: [] };
  }

  const staged: string[] = [];

  // Attempt to stage .docs/ resolutions for .docs/ conflicts.
  const docsConflicts = originalConflicts.filter((f) => f.startsWith('.docs/'));
  if (docsConflicts.length > 0) {
    const docsStaged = await tier1StageDocsKeepBoth(git, projectRoot, docsConflicts);
    if (docsStaged) {
      staged.push(...docsConflicts);
    }
  }

  // If nothing was staged, nothing was resolved.
  if (staged.length === 0) {
    return { resolved: [], remaining: originalConflicts };
  }

  // Attempt to continue the rebase with staged resolutions.
  const cont = await git(['-c', 'core.editor=true', 'rebase', '--continue']);
  const continueSucceeded = cont.exitCode === 0;

  // If --continue succeeded, the rebase advanced (either completed or paused on new conflicts).
  // All staged files are considered resolved.
  if (continueSucceeded) {
    const remaining = await conflictedFiles(git);
    return { resolved: staged, remaining };
  }

  // If --continue failed (e.g., new conflicts surfaced), the staged files are still staged
  // but the rebase didn't advance. Report them as attempted (staged) but not fully resolved.
  const finalConflicts = await conflictedFiles(git);
  return { resolved: staged, remaining: finalConflicts };
}

/**
 * Attempt to stage .docs/ conflict resolutions using the keep-both resolver.
 * Resolves all .docs/ conflicts at once by keeping both sides of add/add
 * and rename/rename conflicts, and stages the results.
 * Does NOT run rebase --continue.
 *
 * Returns true if all .docs/ conflicts were staged, false if any conflict
 * is out of scope.
 */
async function tier1StageDocsKeepBoth(git: GitRunner, projectRoot: string, docsConflicts: string[]): Promise<boolean> {
  try {
    // Resolve each .docs/ conflict.
    for (const conflictedFile of docsConflicts) {
      await resolveDocsConflictKeepBoth(git, projectRoot, conflictedFile);
    }

    // Stage all changes in .docs/.
    const stageResult = await git(['add', '-A', '.docs/']);
    if (stageResult.exitCode !== 0) return false;

    return true;
  } catch {
    // Any error (edit conflict, unexpected state) → resolver cannot proceed.
    return false;
  }
}
