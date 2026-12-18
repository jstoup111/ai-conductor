/**
 * Auto-resolve eligibility gate for open PR conflicts.
 *
 * Determines whether a PR is eligible for automatic conflict resolution
 * by checking all gating conditions: feature enabled, PR not merged/closed,
 * no sticky labels, cooldown elapsed, attempts < cap, state is valid.
 */

import type { HarnessConfig } from '../types/config.js';
import { resolveRebaseResolutionAttempts } from './resolved-config.js';
import type { WatchEntry } from './mergeable-sweep.js';
import type { PrMergeState } from './pr-labels.js';
import {
  type GhRunner as PrLabelsGhRunner,
  makeProductionGh,
  guardedPrRunner,
  removeLabel,
  addLabel,
  upsertComment,
  postSupersessionAudit,
  NEEDS_REMEDIATION_MARKER,
} from './pr-labels.js';
import type { ConductorEventEmitter } from './conductor-event-emitter.js';
import {
  resolveRebaseConflicts,
  type RebaseOutcome,
  type RebaseResolver,
  type GitRunner,
  featureCommitsPreserved,
  formatFeatureCommitPreservationRejection,
  isBranchCurrent,
  rebaseStateActive,
  conflictedFiles,
  resolveBase,
  startFeatureReplay,
  runTier1,
  makeGitRunner,
  assertNeverRebaseOutcome,
  capturePausedAutostash,
  verifyAutostashRestoration,
} from './rebase.js';
import { execa } from 'execa';
import type { WorktreeLifecycleQueue } from './worktree.js';
import { rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import { prepareWorktree as defaultPrepareWorktree } from './worktree-prepare.js';
import { executeRemoteGit, resolveFeatureRemoteMutation } from './remote-git-operations.js';
import { createGuardedGithubOperationRunner, type GithubMutationExecutionContext } from './tracker-client.js';
import type { GithubOperationEventEmitter, GithubOperationRunner } from './github-operations.js';
import { isTestPath } from './gate-invalidation.js';
import { hasDurableChildState } from './child-cursor.js';
import { emitRestackRefused } from './restack/restack-events.js';
import { forcePushWithExpectedLease } from './push-lease.js';
import { daemonOwnedSlugOfBranch } from './feature-branch-identity.js';

const execFile = promisify(execFileCb);

/**
 * Classifies a conflict set for resolution routing.
 */
/** Result of the suite gate's injected runner. `summary` is set only on failure. */
export interface SuiteRunResult {
  exitCode: number;
  durationMs: number;
  configured: boolean;
  /** Bounded, operator-readable digest of a failing run's output. */
  summary?: string;
}

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const SUITE_SIGNAL_LINE =
  /(\bFAIL\b|\u00d7|Test Files|Tests\s|AssertionError|Error:|leaked|ELIFECYCLE|exit code|timed out|Killed|out of memory)/;

/**
 * Digest a failing suite run for the operator. The suite gate used to discard
 * all output, so four consecutive autoresolve escalations on 2026-10-10 said
 * only "suite exited with code 1" and their worktrees were reaped before anyone
 * could see which test failed. Keeps the lines that name a failure or the
 * totals, falling back to the run's tail, and bounds the result so it is safe
 * to log and to post in an escalation comment.
 */
export function summarizeSuiteFailure(
  stdout: string,
  stderr: string,
  limits: { maxLines?: number; maxChars?: number } = {},
): string {
  const maxLines = limits.maxLines ?? 30;
  const maxChars = limits.maxChars ?? 3_000;
  const lines = `${stdout}\n${stderr}`
    .replace(ANSI_ESCAPE, '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '');
  const signal = lines.filter((line) => SUITE_SIGNAL_LINE.test(line));
  const picked = (signal.length > 0 ? signal : lines.slice(-maxLines)).slice(0, maxLines);
  const text = picked.join('\n');
  return text.length <= maxChars ? text : `${text.slice(0, maxChars)}\n… (truncated)`;
}

export function classifyConflictScope(conflicts: string[]): 'test-only' | 'mixed' {
  return conflicts.length > 0 && conflicts.every(isTestPath) ? 'test-only' : 'mixed';
}

/**
 * Read-only feature-run activity predicate injected by the daemon pool.
 */
export type IsFeatureInFlight = (slug: string) => boolean | Promise<boolean>;

/**
 * Result of eligibility check. When `eligible` is false, `reason` explains why.
 */
export interface EligibilityResult {
  eligible: boolean;
  reason?: string;
}

/**
 * Binds the daemon pool's live feature ownership predicate into the
 * autoresolve eligibility gate used by mergeable-label sweeps.
 */
export function makeAutoresolveEligibility(
  config: HarnessConfig | undefined,
  isFeatureInFlight: IsFeatureInFlight,
  log: (message: string) => void,
): (entry: WatchEntry, state: PrMergeState) => Promise<EligibilityResult> {
  return (entry, state) => isEligibleForResolve(entry, state, config, new Date(), isFeatureInFlight, log);
}

/**
 * Structured outcome logging (FR-16).
 *
 * Story: "one outcome line per concluded attempt — PR identifier, stage
 * reached, refreshed | escalated | skipped(<reason>)"
 *
 * Emits exactly one log line in a consistent, greppable format so operators
 * can scan the daemon log for what happened to every PR the autoresolve
 * pipeline touched. Used by `isEligibleForResolve` (skipped), `escalate`'s
 * caller (escalated), and `publishResolution` (refreshed/escalated).
 *
 * @param log          Logging function to write the line to.
 * @param prIdentifier The PR being reported on (e.g. its URL or slug).
 * @param stage        The pipeline stage reached when the attempt concluded
 *                     (e.g. "eligibility", "lease-push", "suite-gate").
 * @param result       One of `refreshed`, `escalated`, or a `skipped(<reason>)`
 *                     string built by the caller.
 */
export function logOutcome(
  log: (msg: string) => void,
  prIdentifier: string,
  stage: string,
  result: 'refreshed' | 'escalated' | string,
): void {
  log(`outcome: pr=${prIdentifier} stage=${stage} result=${result}`);
}

/**
 * Determine if a PR is eligible for auto-resolution.
 *
 * Checks all eligibility gates in this order:
 *   1. Feature enabled in config
 *   2. PR state is not MERGED, CLOSED, or UNKNOWN
 *   3. PR does not have needs-remediation label (sticky)
 *   4. Cooldown time has elapsed since last attempt
 *   5. Attempt count is below the configured cap
 *   6. Feature run is not active for this slug
 *
 * Each rejection is logged with a reason. The function returns early on the
 * first rejection for efficiency.
 *
 * @param entry The watch entry for this PR
 * @param prState The current PR merge state (from gh)
 * @param cfg The harness configuration (may be undefined)
 * @param now The current timestamp for cooldown calculation
 * @param isFeatureInFlight Injected daemon-pool activity predicate
 * @param logger Optional logging function (default: console.log). When the PR
 *               is deemed ineligible, one `skipped(<reason>)` outcome line
 *               (FR-16) is emitted via {@link logOutcome}.
 */
export async function isEligibleForResolve(
  entry: WatchEntry,
  prState: PrMergeState,
  cfg: HarnessConfig | undefined,
  now: Date,
  isFeatureInFlight: IsFeatureInFlight,
  logger?: (msg: string) => void,
): Promise<EligibilityResult> {
  const result = await evaluateEligibilityGates(entry, prState, cfg, now, isFeatureInFlight);

  if (!result.eligible) {
    const log = logger ?? console.log;
    logOutcome(log, entry.prUrl, 'eligibility', `skipped(${result.reason})`);
  }

  return result;
}

/**
 * Evaluate the eligibility gates without any logging side effect. Extracted
 * from {@link isEligibleForResolve} so the outcome line is emitted exactly
 * once, at the single call site, regardless of which gate rejected the PR.
 */
async function evaluateEligibilityGates(
  entry: WatchEntry,
  prState: PrMergeState,
  cfg: HarnessConfig | undefined,
  now: Date,
  isFeatureInFlight: IsFeatureInFlight,
): Promise<EligibilityResult> {
  // Gate 0 (Task 18): process-wide in-flight serial guard. While ANY
  // resolution is running (any slug), no other PR may be dispatched — the
  // next tick must defer, not just the same-slug case `inFlightSlugs`
  // already covers inside withResolveWorktree.
  if (isResolutionInFlight()) {
    return {
      eligible: false,
      reason: `resolution already in flight for another PR; serial guard`,
    };
  }

  // Gate 1: Feature enabled
  const autoresolveEnabled = cfg?.mergeable_autoresolve?.enabled ?? false;
  if (!autoresolveEnabled) {
    return {
      eligible: false,
      reason: 'autoresolve disabled in config',
    };
  }

  // Gate 2: PR state is valid (not merged/closed/unknown)
  if (prState.state === 'MERGED') {
    return {
      eligible: false,
      reason: `PR is MERGED; pruned from watch`,
    };
  }
  if (prState.state === 'CLOSED') {
    return {
      eligible: false,
      reason: `PR is CLOSED; pruned from watch`,
    };
  }
  if (prState.state === 'UNKNOWN') {
    return {
      eligible: false,
      reason: `PR state is UNKNOWN; skipped until next sweep`,
    };
  }

  // Gate 3: No needs-remediation label (sticky)
  if (prState.labels.includes('needs-remediation')) {
    return {
      eligible: false,
      reason: `PR has needs-remediation label (sticky escalation)`,
    };
  }

  // Gate 4: Cooldown elapsed
  if (entry.lastResolveAt) {
    const lastAttemptTime = new Date(entry.lastResolveAt);
    const cooldownMinutes = cfg?.mergeable_autoresolve?.cooldownMinutes ?? 60;
    const cooldownMs = cooldownMinutes * 60 * 1000;
    const elapsedMs = now.getTime() - lastAttemptTime.getTime();

    if (elapsedMs < cooldownMs) {
      const remainingMinutes = Math.ceil((cooldownMs - elapsedMs) / (60 * 1000));
      return {
        eligible: false,
        reason: `cooldown not elapsed: ${remainingMinutes} minutes remaining`,
      };
    }
  }

  // Gate 5: Attempts < cap
  const attemptCap = resolveRebaseResolutionAttempts(cfg);
  if ((entry.resolveAttempts ?? 0) >= attemptCap) {
    return {
      eligible: false,
      reason: `attempt limit reached: ${entry.resolveAttempts ?? 0} >= ${attemptCap}`,
    };
  }

  // Gate 6: no active daemon feature run owns this slug. A retained worktree
  // is not proof of ownership and must not affect eligibility.
  if (await isFeatureInFlight(entry.slug)) {
    return {
      eligible: false,
      reason: `active work claim for ${entry.slug}; resolution worktree deferred`,
    };
  }

  // All gates passed
  return { eligible: true };
}

/**
 * Track in-flight resolution worktree operations by slug to prevent concurrent
 * attempts on the same PR (serial guard).
 */
const inFlightSlugs = new Set<string>();

/**
 * Task 18: process-wide in-flight serial guard across ticks.
 *
 * Story: "worktree story negative path — no second resolution while one
 * runs" (.docs/stories/auto-resolve-open-pr-conflicts.md).
 *
 * `inFlightSlugs` above only rejects a second concurrent attempt for the
 * SAME slug. This flag is broader: while ANY resolution is running (e.g. a
 * long suite gate), the next sweep tick must start no second resolution for
 * ANY PR. Set at the top of {@link withResolveWorktree} (before any git
 * work) and always cleared in its `finally`, so a long-running suite, a
 * thrown error, or an escalation all leave the flag clear afterward.
 */
let resolutionInFlight = false;

/**
 * True while a resolution (of any PR) is in flight. Consulted by the
 * eligibility gate (Gate 0) so the next tick defers every other PR until the
 * current resolution finishes.
 */
export function isResolutionInFlight(): boolean {
  return resolutionInFlight;
}

/**
 * Read-only daemon ownership seam for transient resolution-worktree cleanup.
 * The lifecycle checks it again at removal time so an eligibility-to-cleanup
 * race cannot delete a worktree a feature executor has since claimed.
 */
export interface ResolveWorktreeLiveness {
  isFeatureInFlight?: IsFeatureInFlight;
  log?: (message: string) => void;
  worktreeLifecycle?: WorktreeLifecycleQueue;
}

/**
 * Provision a transient worktree for conflict resolution, run the provided
 * function inside it, and always tear it down (even on failure).
 *
 * Implements the "Resolution runs in a dedicated transient worktree" story.
 *
 * Workflow:
 *   1. Check if a resolution is already in flight for this slug (serial guard)
 *   2. Remove any stale worktree directory leftover from a crashed prior run
 *   3. Create a fresh worktree at `.worktrees/resolve-<slug>` checked out at
 *      the PR branch tip
 *   4. Prepare the worktree (write WORKTREE_NAMESPACE to .env, run bin/setup)
 *      using the injected prepareWorktree function (or default)
 *   5. Call the provided async function with the worktree path
 *   6. Always remove the worktree, regardless of success or failure
 *
 * @param slug The PR slug (used to construct the worktree path)
 * @param branch The PR branch to check out at worktree tip
 * @param repoCwd The primary checkout directory
 * @param fn Async function that runs inside the worktree, receives the
 *           worktree path as its only argument, returns any value
 * @param prepareWorktree Optional injected function to prepare the worktree
 *                        (write namespace, run setup). Defaults to the standard
 *                        daemon preparation. Useful for testing and custom flows.
 * @returns The return value of fn
 * @throws If the function throws, or if worktree operations fail (add/remove)
 * @throws If a resolution is already in flight for this slug (serial guard)
 */
export async function withResolveWorktree<T>(
  slug: string,
  branch: string,
  repoCwd: string,
  fn: (worktreePath: string) => Promise<T>,
  prepareWorktree?: (worktreePath: string) => Promise<void>,
  liveness: ResolveWorktreeLiveness = {},
): Promise<T> {
  const removalRefused = async (): Promise<boolean> => {
    if (!(await liveness.isFeatureInFlight?.(slug))) return false;
    liveness.log?.(`[autoresolve] worktree removal refused ${slug} — reason: active work claim`);
    return true;
  };

  // A crashed resolution can leave a stale transient path behind. Do not reap
  // it if the daemon claimed this slug between sweep eligibility and lifecycle
  // setup; continuing would turn that race into a destructive remove.
  if (await removalRefused()) {
    throw new Error(`active work claim for ${slug}; resolution worktree removal refused`);
  }

  // Serial guard: prevent concurrent operations on the same slug
  if (inFlightSlugs.has(slug)) {
    throw new Error(`resolution already in flight for slug ${slug}; concurrent worktree add rejected`);
  }

  inFlightSlugs.add(slug);
  // Task 18: set the process-wide flag for the duration of this resolution,
  // BEFORE any git work runs, so the eligibility gate defers every other PR
  // (any slug) until this attempt's finally clears it below.
  resolutionInFlight = true;
  const worktreePath = join(repoCwd, '.worktrees', `resolve-${slug}`);
  const lifecycle = liveness.worktreeLifecycle;
  const mutateWorktree = <T,>(work: () => Promise<T>): Promise<T> => (lifecycle ? lifecycle.run(work) : work());

  try {
    // Reap this attempt's stale registration before removing its directory.
    // A crashed attempt may have lost either the directory or both its
    // checkout contents and metadata, so an absent registration is harmless.
    try {
      await mutateWorktree(() => execa('git', ['worktree', 'remove', '--force', worktreePath], { cwd: repoCwd }));
    } catch {
      // No prior registration is the usual case.
    }

    // Remove stale worktree directory if it exists (crashed prior run)
    await rm(worktreePath, { recursive: true, force: true });

    // Create the .worktrees directory if needed
    await mkdir(join(repoCwd, '.worktrees'), { recursive: true });

    // A retained feature worktree may already have `branch` checked out. A
    // detached transient checkout still starts at that exact branch tip while
    // avoiding Git's one-worktree-per-branch restriction.
    await mutateWorktree(() => execa('git', ['worktree', 'add', '--detach', worktreePath, branch], { cwd: repoCwd }));

    // Prepare the worktree using the injected prepareWorktree function (or default)
    const prepare = prepareWorktree ?? defaultPrepareWorktree;
    await prepare(worktreePath);

    // Run the function inside the worktree
    return await fn(worktreePath);
  } finally {
    // Always clean up the worktree, even if fn throws
    inFlightSlugs.delete(slug);
    // Task 18: clear the process-wide flag on both success and failure
    // (thrown error / escalation), so the next tick can dispatch again.
    resolutionInFlight = false;

    if (!(await removalRefused())) {
      try {
        await mutateWorktree(() => execa('git', ['worktree', 'remove', '--force', worktreePath], { cwd: repoCwd }));
      } catch (err) {
        // Log but don't throw on cleanup failure; the primary goal is to remove
        // the in-flight marker so future attempts aren't blocked
        console.error(`failed to remove resolution worktree at ${worktreePath}:`, err);
      }
    }
  }
}

/**
 * Tier 2 gated dispatch of `resolveRebaseConflicts` for remaining conflicts.
 *
 * Story: "Remaining conflicts go to the gated /rebase session, bounded"
 * (adr-2026-07-04-widen-rebase-resolution-dispatch-to-sweep)
 *
 * Tier 2 runs after Tier 1's deterministic .docs/ resolver.
 * When remaining conflicts exist, Tier 2 dispatches them to `resolveRebaseConflicts`
 * with a bounded cap read from `rebase_resolution_attempts` in the harness config.
 *
 * Bounded behavior:
 *   - cap <= 0        → no dispatch; return escalation (cap=0 disables)
 *   - cap > 0         → call resolveRebaseConflicts with the cap
 *   - resolver fails  → short-circuit on attempt 1 (FR-6)
 *   - cap exhausted   → abort rebase (`git rebase --abort`) and escalate
 *
 * @param git          Git runner (injected for testability)
 * @param projectRoot  Worktree path where the rebase is paused
 * @param _baseRef      The base reference (e.g., "main" or "origin/main") that the rebase is onto
 * @param remaining    Remaining conflicted files from Tier 1 (if any)
 * @param cap          Maximum attempts for resolution; 0 disables tier 2
 * @param resolver     Injected resolver function (dispatches to /rebase or test stub)
 * @returns            Reclassified RebaseOutcome: unchanged conflict_halt or reclassified as
 *                     'noop' or 'changed' if resolver succeeds
 */
export async function runTier2(
  git: GitRunner,
  projectRoot: string,
  _baseRef: string,
  remaining: string[],
  cap: number,
  resolver: RebaseResolver,
  scope: 'test-only' | 'mixed' = 'mixed',
  replay?: Pick<RebaseOutcome, 'flatten' | 'expectedSubjects'>,
): Promise<RebaseOutcome> {
  // FR-7: cap=0 disables resolution entirely — return the conflict unchanged
  if (cap <= 0) {
    return {
      kind: 'conflict_halt',
      conflicts: remaining,
      reason: 'tier 2 resolution disabled (cap=0)',
      ...(replay?.flatten ? { flatten: replay.flatten, expectedSubjects: replay.expectedSubjects } : {}),
    };
  }

  // Create a conflict_halt outcome from the remaining conflicts
  const conflictOutcome: RebaseOutcome = {
    kind: 'conflict_halt',
    conflicts: remaining,
    reason: 'remaining conflicts after tier 1',
    ...(replay?.flatten ? { flatten: replay.flatten, expectedSubjects: replay.expectedSubjects } : {}),
  };

  // Delegate to resolveRebaseConflicts with the bounded cap
  // This will retry up to `cap` times until success or the resolver explicitly gives up
  return resolveRebaseConflicts(git, projectRoot, conflictOutcome, resolver, cap, {
    supersessionJudgement: scope === 'test-only',
  });
}

/**
 * Work-preservation acceptance guards for sweep-resolution (open-PR auto-resolve).
 *
 * Story: "Work-preservation guards reject lossy resolutions"
 *
 * Applies after a successful Tier 1 + Tier 2 resolution attempt to verify
 * the rebase completed correctly and no work was lost.
 *
 * Guards (in order):
 *   1. rebaseStateActive  — rebase-merge dir must not be present; rebase must be fully finished
 *   2. isBranchCurrent    — branch must be current with the base it rebased onto
 *   3. featureCommitsPreserved — all pre-rebase feature commits (by subject) must survive
 *
 * Subjects MUST be captured BEFORE any rebase work to avoid false negatives.
 *
 * @param git             Git runner (injected for testability)
 * @param baseRef         The base reference the rebase was onto (e.g., "main" or commit hash)
 * @param subjectsBefore  Commit subjects of the feature, captured BEFORE rebase started
 * @returns               { ok: true } if all guards pass, or { ok: false, guard, reason } on failure
 */
export type ExcusedAcceptanceGuardCommit = {
  sha: string;
  subject: string;
  reason: 'declared-superseded-test-only';
  paths: string[];
};

export type AcceptanceGuardResult =
  { ok: true; excused: ExcusedAcceptanceGuardCommit[] } | { ok: false; guard: string; reason: string };

export async function runAcceptanceGuards(
  git: GitRunner,
  baseRef: string,
  subjectsBefore: string[],
  declaredSuperseded?: string[],
): Promise<AcceptanceGuardResult> {
  // Determine the project root from the git runner by asking git where it is.
  // This allows the function to work with git runners bound to any directory.
  const topLevel = await git(['rev-parse', '--show-toplevel']);
  const projectRoot = topLevel.exitCode === 0 ? topLevel.stdout.trim() : '.';

  // Guard 1: rebase-merge dir must be gone (rebase fully finished, not mid-state)
  const active = await rebaseStateActive(git, projectRoot);
  if (active) {
    return {
      ok: false,
      guard: 'rebaseStateActive',
      reason: 'rebase did not fully complete (rebase-merge or rebase-apply still present)',
    };
  }

  // Guard 2: branch must be current with the base it rebased onto
  const current = await isBranchCurrent(git, baseRef);
  if (!current) {
    return {
      ok: false,
      guard: 'isBranchCurrent',
      reason: `branch not current with ${baseRef} after resolution`,
    };
  }

  // Guard 3: all feature commits (by subject) must be preserved
  const preserved = await featureCommitsPreserved(git, baseRef, subjectsBefore, declaredSuperseded);
  if (preserved.kind === 'rejected') {
    return {
      ok: false,
      guard: 'featureCommitsPreserved',
      reason: formatFeatureCommitPreservationRejection(preserved),
    };
  }

  const excused = await Promise.all(
    (preserved.excused ?? []).map(async ({ sha, subject }) => {
      const listing = await git(['show', '--format=', '--name-only', sha]);
      return {
        sha,
        subject,
        reason: 'declared-superseded-test-only' as const,
        paths: listing.stdout
          .split('\n')
          .map((path) => path.trim())
          .filter(Boolean),
      };
    }),
  );
  return { ok: true, excused };
}

/** Persist the audit residue for the excusals a successful guard explicitly allowed. */
export async function emitExcusedRebaseCitationResidue(
  events: ConductorEventEmitter | undefined,
  excused: ReadonlyArray<{ sha: string; reason: string }>,
): Promise<void> {
  if (excused.length === 0) return;
  await events?.emit({
    type: 'rebase_citation_residue',
    residue: excused.map(({ sha, reason }) => ({
      sha,
      citingTaskIds: [],
      citingObligationIds: [],
      reason,
    })),
  });
}

export function validateResolutionVerdict(
  verdict: unknown,
  opts: { scope: 'test-only' | 'mixed'; replayedShas: string[] },
): { ok: true; verdict: import('./rebase.js').ResolutionVerdict } | { ok: false; reason: string } {
  const bad = (reason: string) => ({ ok: false as const, reason: `malformed verdict: ${reason}` });
  if (!verdict || typeof verdict !== 'object') return bad('missing verdict');
  const value = verdict as Record<string, unknown>;
  if (value.choice !== 'superseded' && value.choice !== 'merged' && value.choice !== 'source')
    return bad('unknown choice');
  if (typeof value.rationale !== 'string' || value.rationale.trim() === '') return bad('missing rationale');
  if (!Array.isArray(value.superseded) || !value.superseded.every((sha) => typeof sha === 'string'))
    return bad('invalid superseded');
  if (opts.scope === 'mixed' && value.superseded.length > 0) return bad('superseded commits require test-only scope');
  if (value.superseded.some((sha) => !opts.replayedShas.includes(sha)))
    return bad('superseded commit was not replayed');
  return { ok: true, verdict: value as unknown as import('./rebase.js').ResolutionVerdict };
}

/**
 * Result of the suite gate. On exit 0, the suite passes; on any other exit code, it fails.
 */
export type SuiteGateResult =
  { ok: true; exitCode: 0; duration: number } | { ok: false; exitCode: number; duration: number; reason?: string };

/**
 * Options for running the suite gate.
 */
export interface SuiteGateOptions {
  /**
   * Timeout in milliseconds. If the command takes longer than this,
   * it will be killed and the result will be a timeout failure.
   * If undefined, no timeout is enforced.
   */
  timeoutMs?: number;
}

/**
 * Runs a user-configured test suite command in the resolution worktree.
 *
 * Story: "Full suite must pass before anything publishes" (fail-closed)
 *
 * Execution:
 *   - If `suiteCommand` is undefined/empty, returns success (noop)
 *   - Otherwise, runs the command via sh -c in the worktree directory
 *   - Captures stdout and stderr
 *   - Measures execution duration
 *   - Exit code 0 → success, other codes → failure
 *   - Logs exit code, duration, and command output
 *   - Timeout: if exceeded, kills the process and returns timeout failure
 *   - ENOENT or any spawn error: treated as a suite failure with clear reason
 *
 * @param suiteCommand The shell command to run (e.g., `npm test`, `./verify.sh`)
 *                     If undefined/empty, returns success (no suite configured)
 * @param worktreePath The worktree directory where the command executes
 * @param logger       Optional logging function (default: console.log)
 * @param options      Optional execution options (timeout, etc.)
 * @returns            SuiteGateResult: { ok: true, ... } or { ok: false, exitCode, duration, reason }
 *                     All failures include a clear reason for escalation
 */
export async function runSuiteGate(
  suiteCommand: string | undefined,
  worktreePath: string,
  logger?: (msg: string) => void,
  options?: SuiteGateOptions,
): Promise<SuiteGateResult> {
  const log = logger ?? console.log;

  // If no suite command configured, treat as noop success
  if (!suiteCommand || suiteCommand.trim() === '') {
    log('suite gate: no command configured (noop)');
    return { ok: true, exitCode: 0, duration: 0 };
  }

  // Measure duration
  const startMs = Date.now();

  // Set up timeout if specified
  let timeoutHandle: NodeJS.Timeout | undefined;
  const controller = new AbortController();

  try {
    // If a timeout is specified, set up a timer to abort
    if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        controller.abort();
      }, options.timeoutMs);
    }

    // Run the command in the worktree directory using sh -c
    // This allows complex shell commands with pipes, redirects, etc.
    const result = await execFile('sh', ['-c', suiteCommand], {
      cwd: worktreePath,
      encoding: 'utf-8',
      signal: controller.signal,
    });

    const durationMs = Date.now() - startMs;

    // Exit code 0 = success
    log(`suite gate passed: exit code 0, duration ${durationMs}ms`);
    if (result.stdout) {
      log(`suite output: ${result.stdout.trim()}`);
    }

    return { ok: true, exitCode: 0, duration: durationMs };
  } catch (err: any) {
    const durationMs = Date.now() - startMs;

    // Handle abort (timeout) specially
    if (err.name === 'AbortError' || controller.signal.aborted) {
      log(`suite gate timed out after ${durationMs}ms`);
      return {
        ok: false,
        exitCode: 1,
        duration: durationMs,
        reason: `suite command timed out after ${durationMs}ms`,
      };
    }

    // Handle other errors (ENOENT, permission denied, etc.)
    const exitCode = err.code ?? err.status ?? 1;
    const stdout = err.stdout ? String(err.stdout).trim() : '';
    const stderr = err.stderr ? String(err.stderr).trim() : '';

    // Build failure reason with context
    let reason = `suite command failed`;
    if (err.code === 'ENOENT') {
      reason = `suite command not found or not executable`;
    } else if (exitCode !== 1) {
      reason = `suite command exited with code ${exitCode}`;
    } else if (stderr) {
      reason = `suite command failed: ${stderr}`;
    }

    log(`suite gate failed: exit code ${exitCode}, duration ${durationMs}ms`);
    if (stdout) {
      log(`suite stdout: ${stdout}`);
    }
    if (stderr) {
      log(`suite stderr: ${stderr}`);
    }

    return {
      ok: false,
      exitCode,
      duration: durationMs,
      reason,
    };
  } finally {
    // Clean up the timeout if it's still pending
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

/**
 * Result of a push attempt using --force-with-lease.
 * Success returns { pushed: true }.
 * Failure includes a reason (e.g., lease rejection due to concurrent push).
 *
 * Watch-registry updates (attempts reset, lastResolveAt) are now handled
 * exclusively by the sweep (mergeable-sweep.ts).
 */
export type PushRefreshedResult = { pushed: true } | { pushed: false; reason: string };

export interface PushRefreshedRemoteOptions {
  readonly remoteGit?: typeof executeRemoteGit;
  readonly mutation?: GithubMutationExecutionContext;
  readonly events?: GithubOperationEventEmitter;
  /** Resolver worktree used for the local fetch/tracking-ref lease decision. */
  readonly cwd?: string;
  /** Feature identity already resolved by the caller, when available. */
  readonly slug?: string;
}

/**
 * Push the refreshed branch with lease protection.
 *
 * Story: "The refresh publishes with a lease and never overwrites unseen work"
 *
 * Execution:
 *   - Pushes the current resolution `HEAD` to the branch using
 *     `git push origin HEAD:<branch> --force-with-lease`
 *   - On success (exit 0):
 *     * Logs outcome as "refreshed"
 *     * Returns { pushed: true }
 *   - On failure (non-zero exit):
 *     * Returns { pushed: false, reason: ... }
 *     * Reason includes lease rejection context if available
 *
 * Watch-registry updates (attempts reset, lastResolveAt) are now handled
 * exclusively by the sweep (mergeable-sweep.ts), not by this function.
 *
 * @param git         Git runner (injected for testability)
 * @param branch      The branch name to push (e.g., "feat/widget")
 * @param logger      Optional logging function (default: console.log)
 * @returns           { pushed: true } on success, { pushed: false, reason } on failure
 */
export async function pushRefreshedBranch(
  git: GitRunner,
  branch: string,
  logger?: (msg: string) => void,
  remote: PushRefreshedRemoteOptions = {},
): Promise<PushRefreshedResult> {
  const log = logger ?? console.log;

  const cwd = remote.cwd ?? '.';
  const leaseBranch = branch.replace(/^refs\/heads\//, '');
  const pushResult = await forcePushWithExpectedLease({
    cwd,
    slug: remote.slug ?? daemonOwnedSlugOfBranch(leaseBranch) ?? leaseBranch.replaceAll('/', '-'),
    branch: leaseBranch,
    git: async (args) => {
      const result = await git([...args]);
      return { stdout: result.stdout, exitCode: result.exitCode };
    },
    remoteGit: (args) =>
      (remote.remoteGit ?? executeRemoteGit)(args, {
        cwd,
        config: async (args) => ({ stdout: (await git(args)).stdout }),
        runRemoteGit: async (args, opts) => {
          const result = await git(args, opts);
          if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout || 'push failed');
          return { stdout: result.stdout };
        },
        mutation: remote.mutation,
        events: remote.events,
      }),
    events: remote.events === undefined ? undefined : { emit: (event) => remote.events!.emit(event as never) },
  });

  if (pushResult.kind === 'executed') {
    log(`pushRefreshedBranch: refreshed (${branch} pushed with lease)`);
    return { pushed: true };
  }

  // Failure: lease rejected (concurrent push detected) or other error
  const stderr =
    pushResult.kind === 'failed' ? pushResult.error : pushResult.kind === 'refused' ? pushResult.reason : '';
  let reason = 'push failed';

  // Detect lease rejection (typical error message from git)
  if (stderr.includes('stale') || stderr.includes('lease') || stderr.includes('rejected')) {
    reason = `lease push rejected (stale remote ref or concurrent change): ${stderr.slice(0, 100)}`;
  } else if (pushResult.kind === 'refused') {
    // The expected-SHA decision can detect a moved ref before Git receives
    // the push. Keep that refusal recognisably a lease outcome for callers
    // and operators, just as Git's own stale-lease error is.
    reason = `lease push refused (stale remote ref or concurrent change): ${stderr.slice(0, 100)}`;
  } else if (stderr) {
    reason = `push error: ${stderr.slice(0, 100)}`;
  }

  log(`pushRefreshedBranch failed: ${reason}`);
  return { pushed: false, reason };
}

/**
 * An earlier-stage failure (Tier 2 dispatch gave up, an acceptance guard
 * failed, or the suite gate went red) that must short-circuit
 * {@link publishResolution} BEFORE any git operation runs.
 */
export interface EarlierStageFailure {
  /** The pipeline stage that failed (e.g. "suite-gate", "acceptance-guards"). */
  stage: string;
  /** Human-readable reason, forwarded verbatim to escalation. */
  reason: string;
}

/**
 * Options for {@link publishResolution}.
 */
export interface PublishResolutionOptions {
  /** Injected git runner used for the lease push. */
  git: GitRunner;
  /** The PR branch to push. */
  branch: string;
  /** The PR being published/escalated. */
  prUrl: string;
  /** gh options forwarded to {@link escalate} and the mergeable-label restore. */
  gh: EscalateOpts;
  /**
   * When set, publishResolution short-circuits immediately: no git call is
   * made at all (zero push calls), and the flow escalates with this reason
   * instead of attempting the lease push.
   */
  earlierFailure?: EarlierStageFailure;
  /** Guarded remote-write context for the lease publication. */
  remoteGit?: typeof executeRemoteGit;
  remoteMutation?: GithubMutationExecutionContext;
  events?: GithubOperationEventEmitter;
  /** Resolver checkout; required for an accurate tracking-ref lease decision. */
  cwd?: string;
}

/**
 * Result of {@link publishResolution}.
 */
export type PublishResolutionResult = { published: true } | { published: false; stage: string; reason: string };

/**
 * Orchestrate the final publish of a resolved PR branch: an earlier-stage
 * failure short-circuits before any git call; otherwise the branch is pushed
 * with a lease and, on success, the `mergeable` label is restored
 * (best-effort — a label-restore failure never rolls back the push and is
 * only logged, per the C3 best-effort-labels convention; the next tick's
 * normal label pass reconciles it).
 *
 * Story: "The refresh publishes with a lease and never overwrites unseen
 * work" (negative paths).
 *
 * @param opts See {@link PublishResolutionOptions}.
 */
export async function publishResolution(opts: PublishResolutionOptions): Promise<PublishResolutionResult> {
  const log = opts.gh.log ?? console.log;

  // Earlier-stage failure: short-circuit before touching git at all.
  if (opts.earlierFailure) {
    const { stage, reason } = opts.earlierFailure;
    await escalate(opts.prUrl, stage, reason, opts.gh);
    logOutcome(log, opts.prUrl, stage, 'escalated');
    return { published: false, stage, reason };
  }

  // Lease-protected push. pushRefreshedBranch issues exactly one
  // `--force-with-lease` push call and never retries or falls back to
  // bare `--force`.
  const pushResult = await pushRefreshedBranch(opts.git, opts.branch, log, {
    remoteGit: opts.remoteGit,
    mutation: opts.remoteMutation,
    events: opts.events,
    cwd: opts.cwd,
  });

  if (!pushResult.pushed) {
    // Lease rejected (or other push failure): discard the local result,
    // escalate with the concrete reason, do not retry.
    await escalate(opts.prUrl, 'lease-push', pushResult.reason, opts.gh);
    logOutcome(log, opts.prUrl, 'lease-push', 'escalated');
    return { published: false, stage: 'lease-push', reason: pushResult.reason };
  }

  // Push succeeded: restore the `mergeable` label. This is best-effort —
  // addLabel never throws, so a gh failure here is only logged (via the
  // injected `log`) and never rolls back the push or triggers escalation.
  // The next tick's normal label pass reconciles the label if this fails.
  const runGh = opts.gh.runGh ?? makeProductionGh();
  const prRunner = opts.gh.operations ? guardedPrRunner(runGh, opts.gh.operations) : runGh;
  await addLabel(prRunner, opts.gh.cwd, opts.prUrl, 'mergeable', log);

  logOutcome(log, opts.prUrl, 'lease-push', 'refreshed');
  return { published: true };
}

/**
 * Options for {@link escalate}.
 */
export interface EscalateOpts {
  /** Injectable gh runner (defaults to the production factory). */
  runGh?: PrLabelsGhRunner;
  /** Guarded mutation runner; raw gh remains available only for comment lookup. */
  operations?: GithubOperationRunner;
  /** cwd for gh calls (typically the primary project root). */
  cwd: string;
  /** Optional log callback. All errors are logged here, never thrown. */
  log?: (msg: string) => void;
}

/**
 * Escalate a PR to a human: mark it for manual remediation with a concrete
 * reason.
 *
 * Story: "Escalation marks the PR for a human with a concrete reason"
 *
 * Steps (each best-effort, non-throwing, consistent with the pr-labels seam):
 *   1. Remove the `mergeable` label via the REST endpoint.
 *   2. Add the `needs-remediation` label via the REST endpoint.
 *   3. Upsert (post or edit-in-place) a marker-tagged comment describing the
 *      stage and reason — so repeated escalations on the same PR update a
 *      single comment rather than piling up duplicates.
 *
 * A label failure never blocks the comment attempt (step 3 always runs).
 * A comment failure never throws — upsertComment's own fallback behavior
 * (create-once-on-lookup-failure, no fallback on PATCH failure) governs
 * retry suppression; escalate does not add its own retries on top.
 *
 * @param prUrl  The PR to escalate.
 * @param stage  The pipeline stage at which escalation was triggered (e.g.
 *               "tier2-resolve", "suite-gate").
 * @param reason Human-readable reason for the escalation.
 * @param opts   { runGh, cwd, log } — runGh defaults to the production gh factory.
 */
export async function escalate(prUrl: string, stage: string, reason: string, opts: EscalateOpts): Promise<void> {
  const runGh = opts.runGh ?? makeProductionGh();
  const prRunner = opts.operations ? guardedPrRunner(runGh, opts.operations) : runGh;
  const { cwd, log } = opts;

  // Step 1 + 2: labels (best-effort; removeLabel/addLabel never throw).
  await removeLabel(prRunner, cwd, prUrl, 'mergeable', log);
  await addLabel(prRunner, cwd, prUrl, 'needs-remediation', log);

  // Step 3: marker-tagged comment (best-effort; upsertComment never throws).
  const commentBody = [
    '## Escalation: manual remediation required',
    '',
    `**Stage:** ${stage}`,
    `**Reason:** ${reason}`,
  ].join('\n');

  await upsertComment(prRunner, cwd, prUrl, NEEDS_REMEDIATION_MARKER, commentBody, log);
}

/**
 * Fold every accepted attempt's verdict into the single record published on
 * the event spine and the PR audit comment (adr-2026-07-04 D1). The superseded
 * list is the accumulated declaration set the preservation guards consumed, so
 * a commit excused by an earlier attempt is never omitted from the audit.
 */
export function combineAcceptedVerdicts(
  verdicts: readonly import('./rebase.js').ResolutionVerdict[],
  accumulatedSuperseded: readonly string[],
): import('./rebase.js').ResolutionVerdict | undefined {
  if (verdicts.length === 0) return undefined;
  const last = verdicts[verdicts.length - 1];
  const rationales = [...new Set(verdicts.map((v) => v.rationale.trim()).filter(Boolean))];
  return {
    // A single attempt keeps its own choice; across attempts any declared
    // drop makes the combined judgement a supersession.
    choice: verdicts.length > 1 && accumulatedSuperseded.length > 0 ? 'superseded' : last.choice,
    rationale: rationales.length === 1 ? rationales[0] : rationales.map((r, i) => `(${i + 1}) ${r}`).join(' '),
    superseded: [...accumulatedSuperseded],
  };
}

/**
 * Comprehensive orchestrator for auto-resolving open PR conflicts.
 *
 * Story: "The daemon orchestrates the full resolution pipeline" (Task 20 / FR-3-FR-16)
 *
 * Composes all primitives (worktree isolation, Tier1/Tier2 resolution, acceptance
 * guards, suite gate, lease-protected push) into a single end-to-end pipeline.
 * Deterministic + assistant-resolved conflicts both flow through the same path.
 *
 * Flow:
 *   1. Create isolated worktree at the feature branch tip (withResolveWorktree)
 *   2. Determine the base to rebase onto (resolveBase, auto-discovers origin/main)
 *   3. Capture pre-rebase feature commit subjects (for work-preservation guards)
 *   4. Start the rebase; clean rebases skip resolution, not verification or publication
 *   5. Run Tier1 (deterministic .docs/ resolution)
 *   6. If conflicts remain, run Tier2 (bounded assistant dispatch via resolver)
 *   7. Run acceptance guards (rebase state, branch current, commits preserved)
 *   8. Run suite gate (full suite must pass before pushing)
 *   9. Publish with lease (--force-with-lease) or escalate on any stage failure
 *
 * Deps (injected for testability):
 *   - runGh     Callable that executes `gh` commands (labels, comments)
 *   - runSuite  Callable that runs the user's test suite command
 *   - resolver  Tier2 resolver dispatched for remaining conflicts (RebaseResolver)
 *   - log       Callback for logging outcome lines (one log per stage result)
 *
 * @returns {kind: 'refreshed'} if published successfully,
 *          {kind: 'escalated'} if any stage fails or suite fails.
 */
export async function resolveConflictingPr(
  entry: { prUrl: string; slug: string; repoCwd: string },
  branch: string,
  config: { enabled: boolean; suiteCommand: string; cooldownMinutes: number; attemptCap: number },
  deps: {
    runGh: PrLabelsGhRunner;
    runSuite: (projectRoot: string) => Promise<SuiteRunResult>;
    resolver: RebaseResolver;
    log: (msg: string) => void;
    /** Re-check active daemon ownership at each resolution-worktree removal. */
    isFeatureInFlight?: IsFeatureInFlight;
    worktreeLifecycle?: WorktreeLifecycleQueue;
    /** Test seam for a scoped, already-authorized PR mutation runner. */
    operations?: GithubOperationRunner;
    /** Test seam for local-Git lease behavior; production uses the guarded adapter. */
    remoteGit?: typeof executeRemoteGit;
    /** Existing event spine for remote-Git refusal and supersession telemetry. */
    events?: ConductorEventEmitter;
    /** Injectable preservation guard boundary for resolution-flow tests. */
    runAcceptanceGuards?: typeof runAcceptanceGuards;
    /**
     * Resolver-worktree preparation seam. Production retains the standard
     * preparation; tests use it to model worktree-local saved work.
     */
    prepareWorktree?: (worktreePath: string) => Promise<void>;
    /** Injectable paused-state capture boundary for resolution-flow tests. */
    capturePausedAutostash?: typeof capturePausedAutostash;
  },
): Promise<{ kind: 'refreshed' | 'escalated' | 'setup-stop' | 'published-stack' }> {
  const { prUrl, slug, repoCwd } = entry;
  const { log } = deps;

  // A published stacked feature has one public leaf but several private
  // branches whose replay would rewrite the stack under an already-open PR.
  // Escalate before creating the resolution worktree: no rebase, merge-tree,
  // or remote write is a valid recovery for this state (#2945).
  if ((await hasDurableChildState(repoCwd, slug)) === true) {
    const reason = 'published stacked feature requires manual resolution (#2945)';
    await deps.events?.emit(emitRestackRefused({ reason: 'published-stack', detail: '#2945' }));
    await escalate(prUrl, 'published-stack', reason, {
      runGh: deps.runGh,
      operations: deps.operations,
      cwd: repoCwd,
      log,
    });
    logOutcome(log, prUrl, 'published-stack', 'escalated');
    return { kind: 'published-stack' };
  }

  return withResolveWorktree(
    slug,
    branch,
    repoCwd,
    async (worktreePath) => {
      const emitResolutionStage = async (
        event: Extract<import('../types/events.js').ConductorEvent, { type: 'rebase_resolution_stage' }>,
      ): Promise<void> => {
        try {
          await deps.events?.emit(event);
        } catch (error) {
          log(`${prUrl}: failed to emit rebase resolution stage: ${String(error)}`);
        }
      };

      // Initialize a git runner for the worktree
      const git = makeGitRunner(worktreePath);
      const remoteMutation = await resolveFeatureRemoteMutation({
        cwd: worktreePath,
        slug,
        branch,
        git: async (args) => {
          const result = await git(args);
          if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout || 'git read failed');
          return { stdout: result.stdout };
        },
        gh: deps.runGh,
      });
      // Reads stay on the injected gh transport; every mutation reauthorizes via
      // the typed runner. A missing provenance context is intentionally refused.
      const operations =
        deps.operations ??
        createGuardedGithubOperationRunner(deps.runGh, {
          cwd: repoCwd,
          mutation: remoteMutation,
          events: deps.events,
        });

      // Determine the base to rebase onto
      const baseResolved = await resolveBase(git, 'main');
      const baseRef = baseResolved.ref;

      // Capture pre-rebase feature subjects (for work-preservation guard)
      const subjR = await git(['log', '--format=%s', `${baseRef}..HEAD`]);
      const subjectsBefore =
        subjR.exitCode === 0
          ? subjR.stdout
              .split('\n')
              .map((l) => l.trim())
              .filter((l) => l.length > 0)
          : [];
      const shaR = await git(['log', '--format=%H', `${baseRef}..HEAD`]);
      const replayedShas =
        shaR.exitCode === 0
          ? shaR.stdout
              .split('\n')
              .map((sha) => sha.trim())
              .filter(Boolean)
          : [];
      // Every accepted attempt's verdict is kept: the shared loop's FR-9 check
      // and the acceptance guards consume the accumulated declarations, so the
      // D1 audit surfaces must name that same accumulated set.
      const acceptedVerdicts: import('./rebase.js').ResolutionVerdict[] = [];
      const declaredSuperseded = new Set<string>();
      let verdictFailure: string | undefined;
      const capturingResolver: RebaseResolver = async (ctx) => {
        const result = await deps.resolver(ctx);
        if (!result.resolved) return result;

        const scope = classifyConflictScope(ctx.conflicts);
        // The parser deliberately accepts bare success for strict callers. In
        // the narrowly-enabled judgement path, however, a verdict is the
        // authority for any declared drop and is therefore mandatory.
        if (ctx.supersessionJudgement && result.verdict === undefined) {
          verdictFailure ??= 'malformed verdict: missing verdict';
          // Prevent the shared loop from reaching its preservation guard with
          // unauthorised success. The caller translates this to tier2-verdict.
          return { resolved: false, reason: verdictFailure };
        }
        if (result.verdict !== undefined) {
          // Strict callers do not have the sweep's judgement exception. An
          // unsolicited empty verdict must not become audit or event evidence;
          // a declared drop remains the existing mixed-scope rejection.
          if (!ctx.supersessionJudgement) {
            if (Array.isArray(result.verdict.superseded) && result.verdict.superseded.length > 0) {
              const checked = validateResolutionVerdict(result.verdict, { scope, replayedShas });
              verdictFailure ??= checked.ok
                ? 'malformed verdict: superseded commits require test-only scope'
                : checked.reason;
              return { resolved: false, reason: verdictFailure };
            }
            log(`${prUrl}: supersession verdict ignored because the exception is not in force`);
            return { resolved: true };
          }
          const checked = validateResolutionVerdict(result.verdict, { scope, replayedShas });
          if (!checked.ok) {
            verdictFailure ??= checked.reason;
            return { resolved: false, reason: verdictFailure };
          } else {
            acceptedVerdicts.push(checked.verdict);
            for (const sha of checked.verdict.superseded) declaredSuperseded.add(sha);
          }
        }
        return result;
      };

      // Start through the same primitive as the feature gate.  It either keeps
      // the exact legacy merge-free invocation or proves and starts a flattened
      // todo without letting this open-PR path invent a second replay shape.
      const mergeBaseResult = await git(['merge-base', 'HEAD', baseRef]);
      const mergeBase = mergeBaseResult.exitCode === 0 ? mergeBaseResult.stdout.trim() : '';
      if (!mergeBase) {
        await escalate(prUrl, 'rebase-error', 'could not determine merge base for replay', {
          runGh: deps.runGh,
          operations,
          cwd: repoCwd,
          log,
        });
        logOutcome(log, prUrl, 'rebase-error', 'escalated');
        return { kind: 'escalated' };
      }
      const replayStart = await startFeatureReplay(git, baseRef, mergeBase, worktreePath);
      if (replayStart.kind === 'refused') {
        const escalationReason = replayStart.flattened ? 'merge-flatten-refused' : 'rebase-error';
        await escalate(
          prUrl,
          escalationReason,
          replayStart.flattened
            ? `merge ${replayStart.refusal.mergeSha}: ${replayStart.refusal.reason}; recovery: ${replayStart.refusal.recipe}`
            : replayStart.proof.kind === 'refused'
              ? replayStart.proof.reason
              : `replay conflicts at ${replayStart.proof.sha}`,
          {
            runGh: deps.runGh,
            operations,
            cwd: repoCwd,
            log,
          },
        );
        logOutcome(log, prUrl, escalationReason, 'escalated');
        return { kind: 'escalated' };
      }
      if (replayStart.flatten) {
        await deps.events?.emit({ type: 'rebase_merge_audit', ...replayStart.flatten.audit });
      }
      const rebaseAttempt = replayStart.result;
      const replaySubjects = replayStart.expectedSubjects ?? subjectsBefore;
      const escalateRestorationFailure = async (
        restoration: Awaited<ReturnType<typeof verifyAutostashRestoration>>,
      ) => {
        if (restoration.ok) return false;
        const reason = `autostash restoration could not be verified after replay completed: ${restoration.reason}`;
        await escalate(prUrl, 'rebase-error', reason, { runGh: deps.runGh, operations, cwd: repoCwd, log });
        logOutcome(log, prUrl, 'rebase-error', 'escalated');
        return true;
      };
      if (rebaseAttempt.exitCode === 0) {
        const restoration = await verifyAutostashRestoration(git, rebaseAttempt);
        if (await escalateRestorationFailure(restoration)) return { kind: 'escalated' };
        log(`${prUrl}: rebase completed without conflicts; verifying before publication`);
      } else {
        // Check for actual conflicted files
        const conflicts = await conflictedFiles(git);
        if (conflicts.length === 0) {
          // Rebase failed but no unmerged files — treat as escalation-worthy error
          log(`${prUrl}: rebase failed without conflicts; escalating`);
          await escalate(prUrl, 'rebase-error', rebaseAttempt.stderr.trim(), {
            runGh: deps.runGh,
            operations,
            cwd: repoCwd,
            log,
          });
          logOutcome(log, prUrl, 'rebase-error', 'escalated');
          return { kind: 'escalated' };
        }

        // Rebase paused with conflicts — enter resolution pipeline

        // The autostash state is removed by a successful --continue.  Keep the
        // identity before deterministic resolution so a completed continuation
        // cannot reach Tier 2, guards, suite, or publication unchecked.
        const pausedAutostash = await (deps.capturePausedAutostash ?? capturePausedAutostash)(git, worktreePath);
        if (pausedAutostash.kind === 'failed') {
          await escalate(prUrl, 'rebase-error', pausedAutostash.check, {
            runGh: deps.runGh,
            operations,
            cwd: repoCwd,
            log,
          });
          logOutcome(log, prUrl, 'rebase-error', 'escalated');
          return { kind: 'escalated' };
        }

        // Stage 1: Deterministic .docs/ resolution
        const tier1Result = await runTier1(git, worktreePath);
        log(`${prUrl}: tier1 resolved ${tier1Result.resolved.length} file(s); ${tier1Result.remaining.length} remain`);

        if (!(await rebaseStateActive(git, worktreePath))) {
          const restoration = await verifyAutostashRestoration(
            git,
            { exitCode: 0, stdout: '', stderr: '' },
            pausedAutostash.kind === 'captured' ? pausedAutostash.stashId : undefined,
          );
          if (await escalateRestorationFailure(restoration)) return { kind: 'escalated' };
        }

        // Stage 2: Assistant dispatch for remaining conflicts
        let tier2Outcome: RebaseOutcome | null = null;
        if (tier1Result.remaining.length > 0) {
          const conflictScope = classifyConflictScope(tier1Result.remaining);
          tier2Outcome = await runTier2(
            git,
            worktreePath,
            baseRef,
            tier1Result.remaining,
            config.attemptCap,
            capturingResolver,
            conflictScope,
            replayStart.flatten
              ? { flatten: replayStart.flatten, expectedSubjects: replayStart.expectedSubjects }
              : undefined,
          );
          log(`${prUrl}: tier2 outcome: ${tier2Outcome.kind}`);

          // The resolver wrapper converts malformed successful results to a
          // stopped loop so validation remains before every guard and push.
          if (verdictFailure !== undefined) {
            await escalate(prUrl, 'tier2-verdict', verdictFailure, {
              runGh: deps.runGh,
              operations,
              cwd: repoCwd,
              log,
            });
            logOutcome(log, prUrl, 'tier2-verdict', 'escalated');
            return { kind: 'escalated' };
          }

          // If tier2 failed (unresolved conflicts), escalate immediately.
          switch (tier2Outcome.kind) {
            case 'conflict_halt': {
              const reason = tier2Outcome.reason || 'could not resolve remaining conflicts';
              // Only the judgement (test-only) path names the acceptance-guards
              // stage, for a completed rebase the post-completion guards rejected.
              const stage =
                conflictScope === 'test-only' && tier2Outcome.resumeShape === 'completed-rebase'
                  ? 'acceptance-guards'
                  : 'tier2-resolve';
              await escalate(prUrl, stage, reason, { runGh: deps.runGh, operations, cwd: repoCwd, log });
              logOutcome(log, prUrl, stage, 'escalated');
              return { kind: 'escalated' };
            }
            case 'flatten_refused':
              await escalate(
                prUrl,
                'merge-flatten-refused',
                `merge ${tier2Outcome.mergeSha}: ${tier2Outcome.reason}; recovery: ${tier2Outcome.recipe}`,
                {
                  runGh: deps.runGh,
                  operations,
                  cwd: repoCwd,
                  log,
                },
              );
              logOutcome(log, prUrl, 'merge-flatten-refused', 'escalated');
              return { kind: 'escalated' };
            case 'setup_stop':
              logOutcome(log, prUrl, 'tier2-setup', 'setup-stop');
              return { kind: 'setup-stop' };
            case 'changed':
            case 'noop':
            case 'mergeable_skip':
              break;
            default:
              assertNeverRebaseOutcome(tier2Outcome);
          }
        }
      }

      if (verdictFailure !== undefined) {
        await escalate(prUrl, 'tier2-verdict', verdictFailure, {
          runGh: deps.runGh,
          operations,
          cwd: repoCwd,
          log,
        });
        logOutcome(log, prUrl, 'tier2-verdict', 'escalated');
        return { kind: 'escalated' };
      }

      // Work-preservation guards: verify the rebase succeeded correctly.
      const acceptanceGuards = deps.runAcceptanceGuards ?? runAcceptanceGuards;
      const guardsResult =
        acceptedVerdicts.length === 0
          ? await acceptanceGuards(git, baseRef, replaySubjects)
          : await acceptanceGuards(git, baseRef, replaySubjects, [...declaredSuperseded]);
      if (!guardsResult.ok) {
        const reason = `${guardsResult.guard}: ${guardsResult.reason}`;
        log(`${prUrl}: acceptance guard failed: ${reason}`);
        await escalate(prUrl, 'acceptance-guards', reason, {
          runGh: deps.runGh,
          operations,
          cwd: repoCwd,
          log,
        });
        logOutcome(log, prUrl, 'acceptance-guards', 'escalated');
        return { kind: 'escalated' };
      }

      await emitExcusedRebaseCitationResidue(deps.events, guardsResult.excused);

      // Suite gate: full test suite must pass
      // Use the injected runSuite function which may be a real suite runner or test stub
      log(`${prUrl}: acceptance guards passed; worktree=${worktreePath}`);
      await emitResolutionStage({
        type: 'rebase_resolution_stage',
        stage: 'acceptance-guards',
        status: 'passed',
        prUrl,
        worktreePath,
      });
      log(`${prUrl}: suite gate started; worktree=${worktreePath}`);
      await emitResolutionStage({
        type: 'rebase_resolution_stage',
        stage: 'suite-gate',
        status: 'started',
        prUrl,
        worktreePath,
      });
      const suiteRunResult = await deps.runSuite(worktreePath);
      const suiteOk = suiteRunResult.exitCode === 0 && suiteRunResult.configured !== false;
      if (!suiteOk) {
        const summary = suiteRunResult.summary?.trim();
        const reason =
          suiteRunResult.configured === false
            ? 'no suite command configured'
            : `suite exited with code ${suiteRunResult.exitCode}${
                summary ? `\n\n\`\`\`text\n${summary.replace(/```/g, "'''")}\n\`\`\`` : ''
              }`;
        log(`${prUrl}: suite gate failed: suite exited with code ${suiteRunResult.exitCode}`);
        for (const line of summary ? summary.split('\n') : []) log(`${prUrl}: suite: ${line}`);
        await escalate(prUrl, 'suite-gate', reason, {
          runGh: deps.runGh,
          operations,
          cwd: repoCwd,
          log,
        });
        logOutcome(log, prUrl, 'suite-gate', 'escalated');
        return { kind: 'escalated' };
      }

      // All stages pass — publish the resolution with lease protection
      log(`${prUrl}: suite gate passed; durationMs=${suiteRunResult.durationMs}`);
      await emitResolutionStage({
        type: 'rebase_resolution_stage',
        stage: 'suite-gate',
        status: 'passed',
        prUrl,
        worktreePath,
        durationMs: suiteRunResult.durationMs,
      });
      const publishResult = await publishResolution({
        git,
        branch,
        prUrl,
        gh: {
          runGh: deps.runGh,
          operations,
          cwd: repoCwd,
          log,
        },
        remoteMutation,
        remoteGit: deps.remoteGit,
        events: deps.events,
        cwd: worktreePath,
        // No earlierFailure → attempt the lease push
      });

      if (!publishResult.published) {
        // Lease push failed — already escalated by publishResolution
        return { kind: 'escalated' };
      }

      // A comment or subscriber failure is observability-only and cannot undo a
      // successfully lease-protected publication.
      const resolutionVerdict = combineAcceptedVerdicts(acceptedVerdicts, [...declaredSuperseded]);
      if (resolutionVerdict) {
        // Persist the durable verdict before attempting the best-effort PR
        // comment. A GitHub comment failure must not hide the published
        // resolution from event-spine consumers.
        await deps.events?.emit({
          type: 'rebase_supersession_verdict',
          choice: resolutionVerdict.choice,
          rationale: resolutionVerdict.rationale,
          superseded: [...resolutionVerdict.superseded],
          verification: { command: config.suiteCommand, exitCode: 0 },
        });
        try {
          await postSupersessionAudit(
            guardedPrRunner(deps.runGh, operations),
            repoCwd,
            prUrl,
            {
              ...resolutionVerdict,
              suiteCommand: config.suiteCommand,
            },
            log,
          );
        } catch (err) {
          log(`${prUrl}: supersession audit comment failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // Success
      logOutcome(log, prUrl, 'lease-push', 'refreshed');
      return { kind: 'refreshed' };
    },
    deps.prepareWorktree,
    { isFeatureInFlight: deps.isFeatureInFlight, log, worktreeLifecycle: deps.worktreeLifecycle },
  );
}
