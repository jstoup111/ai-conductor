import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { execa } from 'execa';
import { scrubTmuxEnvironment } from '../execution/child-environment.js';
import {
  loadConfig,
  UNBUDGETABLE_TEST_SUITE_DRIFT_CATEGORIES,
  type UnbudgetableTestSuiteDriftCategory,
} from './config.js';
import {
  FULL_SUITE_EVIDENCE_VERSION,
  FULL_SUITE_LIST_EVIDENCE_VERSION,
  FULL_SUITE_DIAGNOSTIC_LIMIT,
  readFullSuiteEvidence,
  sanitizeFullSuiteDiagnosticOutput,
  writeFullSuiteEvidence,
  writeFullSuiteOutputLog,
  type FullSuiteEvidenceUnusableReason,
  type FullSuiteFailEvidence,
  type FullSuiteFailureReason,
  type FullSuitePassEvidence,
} from './full-suite-evidence.js';
import type { FullSuiteEvidenceAttempt } from './full-suite-evidence.js';
import {
  FULL_SUITE_FINGERPRINT_CATEGORIES,
  classifyFullSuiteFingerprintPath,
  expandFullSuiteDeclaredInputMembership,
  fingerprintFullSuiteInputs,
  type FullSuiteFingerprintCategory,
  type FullSuiteFingerprint,
  type FullSuiteFingerprintOptions,
  type FullSuiteFingerprintResult,
} from './full-suite-fingerprint.js';
import {
  executeFullSuite,
  FullSuiteRecoveryStartRefusedError,
  type ExecuteFullSuiteOptions,
  type FullSuiteExecutionFailure,
  type FullSuiteExecutionResult,
} from './full-suite-executor.js';
import { runScopedCommand, type ScopedRunRunner } from './scoped-run.js';
import { changedPathsBetween, originDefaultBranch } from './rebase.js';
import { worktreeStatus } from './worktree-shared.js';
import { resolveChildBase } from './child-cursor.js';
import { pipelinePathFor, type ChildId } from './child-context.js';
import type { AggregateTestSuiteConfig, TestSuiteConfig } from '../types/config.js';

export type FullSuiteStaleReason =
  | Exclude<FullSuiteEvidenceUnusableReason, 'io_error'>
  | 'drift_budget_exceeded'
  | 'fingerprint_mismatch'
  | 'additional_inputs_changed'
  | 'dependencies_changed'
  | 'drift_measurement_indeterminate'
  | 'evidence_version_stale'
  | 'environment_changed'
  | 'migrations_changed'
  | 'multiple_categories_changed'
  | 'project_config_changed'
  | 'source_changed'
  | 'test_infrastructure_changed'
  | 'tests_changed'
  | 'unbudgetable_drift'
  /** Changed-only lap PASS presented where an aggregate PASS is required (FINISH fence). */
  | 'aggregate_required';

type FullSuiteBudgetBound = 'none' | number;

type FullSuiteUnbudgetableCategory = Extract<FullSuiteFingerprintCategory, UnbudgetableTestSuiteDriftCategory>;

export type FullSuiteStaleInspection =
  | {
      status: 'STALE';
      reason: Exclude<FullSuiteStaleReason, 'drift_budget_exceeded' | 'unbudgetable_drift'>;
      changedCategories?: FullSuiteFingerprintCategory[];
    }
  | {
      status: 'STALE';
      reason: 'drift_budget_exceeded';
      category: FullSuiteFingerprintCategory;
      count: number;
      bound: FullSuiteBudgetBound;
    }
  | {
      status: 'STALE';
      reason: 'unbudgetable_drift';
      category: FullSuiteUnbudgetableCategory;
      count: number;
      bound: 'none';
    };

export type FullSuiteVerifierResult =
  | {
      status: 'EXECUTED';
      freshness: FullSuiteStaleInspection;
      evidence: FullSuitePassEvidence;
    }
  | { status: 'REUSED'; evidence: FullSuitePassEvidence }
  | {
      /** A recovery-specific refusal, distinct from test or infrastructure failure. */
      status: 'EXHAUSTED';
      message: string;
    }
  | {
      /**
       * The recovery request this dispatch captured is no longer the pending
       * one. Nothing ran and nothing was charged; this is neither exhaustion
       * nor a suite verdict.
       */
      status: 'SUPERSEDED';
      message: string;
    }
  | {
      status: 'FAILED';
      reason: FullSuiteFailureReason;
      message: string;
      freshness?: FullSuiteStaleInspection;
      evidence?: FullSuiteFailEvidence;
    };

export type FullSuiteInspectionResult =
  | { status: 'CURRENT'; evidence: FullSuitePassEvidence }
  | { status: 'PRESERVED_WITHIN_BUDGET'; evidence: FullSuitePassEvidence }
  | FullSuiteStaleInspection
  | { status: 'FAILED'; reason: FullSuiteFailureReason; message: string };

export function testSuiteBudgetVerdict(inspection: FullSuiteInspectionResult) {
  if (inspection.status === 'PRESERVED_WITHIN_BUDGET') {
    const categories = inspection.evidence.driftLedger?.at(-1)?.categories;
    return categories === undefined ? undefined : { outcome: 'preserved_within_budget' as const, categories };
  }
  if (
    inspection.status === 'STALE' &&
    (inspection.reason === 'drift_budget_exceeded' || inspection.reason === 'unbudgetable_drift')
  ) {
    return {
      outcome: 'rerun_required' as const,
      reason: inspection.reason,
      category: inspection.category,
      count: inspection.count,
      bound: inspection.bound,
    };
  }
  return undefined;
}

export function projectExecutionSummaryEntries(
  entries: readonly FullSuiteEvidenceAttempt[],
): Array<Pick<FullSuiteEvidenceAttempt, 'index' | 'result' | 'durationMs'>> {
  return entries.map(({ index, result, durationMs }) => ({ index, result, durationMs }));
}

export interface FullSuiteVerifierOptions {
  projectRoot: string;
  environment?: NodeJS.ProcessEnv;
  fingerprint?: (options: FullSuiteFingerprintOptions) => Promise<FullSuiteFingerprintResult>;
  execute?: (options: ExecuteFullSuiteOptions) => Promise<FullSuiteExecutionResult>;
  /** Test seam; production callers use the centralized evidence reader. */
  readEvidence?: typeof readFullSuiteEvidence;
  /** Test seam; production callers use the centralized atomic evidence writer. */
  writeEvidence?: typeof writeFullSuiteEvidence;
  /** Test seam for bounded lock timing and liveness probes. */
  lock?: FullSuiteLockOptions;
  /** Test seam for Git-backed drift measurement. */
  git?: FullSuiteGitRunner;
  /** Test seam for the fingerprint-time worktree observation. */
  worktreeStatus?: typeof worktreeStatus;
  /** Test seam; production uses the engine-owned scoped-run process adapter. */
  scopedRunner?: ScopedRunRunner;
  /** Default child context for callers that keep one verifier per BUILD region. */
  activeChild?: FullSuiteActiveChild;
}

/** The cursor-owned child that scopes BUILD-region suite evidence. */
export interface FullSuiteActiveChild {
  readonly child: ChildId;
  readonly isLeaf: boolean;
}

export interface FullSuiteGitResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** A Git runner rooted at the verifier's project directory. */
export type FullSuiteGitRunner = (args: string[]) => Promise<FullSuiteGitResult>;

export type FullSuiteScopedSelection =
  { status: 'SELECTED'; selectors: string[] } | { status: 'CHANGED'; base: string } | { status: 'EMPTY' };

/** Options for a single inspection or verification. */
export interface FullSuiteVerifyOptions {
  /**
   * Require aggregate-basis evidence. A `changed` mode lap PASS is STALE
   * (`aggregate_required`) and execution runs the aggregate command. The
   * FINISH validation fence sets this so the full suite runs once before SHIP.
   */
  requireAggregate?: boolean;
  /**
   * The active stacked child.  A closed parent is the authoritative changed
   * surface; an unresolved parent deliberately degrades to aggregate work.
   */
  childBase?: { readonly slug: string; readonly child: ChildId };
  /** Overrides the verifier default for this one region-owned operation. */
  activeChild?: FullSuiteActiveChild;
  /**
   * Optional feature-level recovery admission. It is consulted only after the
   * verifier has rechecked stale proof while holding the suite lock. The
   * returned start callback is deliberately invoked at the executor boundary,
   * so an interrupted reservation has not spent an attempt.
   */
  recovery?: FullSuiteRecoveryAdmission;
}

export interface FullSuiteRecoveryAdmission {
  admit(): Promise<
    | { status: 'ADMITTED'; start: () => Promise<boolean> }
    | { status: 'EXHAUSTED'; message: string }
    /** The request captured by the dispatch was settled or replaced before admission. */
    | { status: 'SUPERSEDED'; message: string }
  >;
}

export interface FullSuiteSelectionOptions {
  readonly projectRoot?: string;
  readonly childBase?: { readonly slug: string; readonly child: ChildId };
}

/** Shared comparison-base resolution for bounded BUILD writers and suite selection. */
export async function resolveSelectionBase(
  git: FullSuiteGitRunner,
  options: FullSuiteSelectionOptions,
): Promise<string | undefined> {
  if (options.childBase !== undefined) {
    // `projectRoot` is required whenever a child is supplied.  Treat a bad
    // caller identically to an unavailable parent: aggregate is safer than a
    // widened changed-only surface.
    if (options.projectRoot === undefined) return undefined;
    const child = await resolveChildBase(options.projectRoot, options.childBase.slug, options.childBase.child, { git });
    if (child.kind === 'parent') return child.sha;
    if (child.kind !== 'none') return undefined;
  }
  const branch = await originDefaultBranch(git);
  if (!branch) return undefined;
  const mergeBase = await git(['merge-base', `origin/${branch}`, 'HEAD']);
  const base = mergeBase.exitCode === 0 ? mergeBase.stdout.trim() : '';
  return base || undefined;
}

/**
 * Paths whose change cannot be trusted to a changed-only run: anything that
 * is not plain source or a test file (dependencies, config, environment,
 * migrations, declared inputs, test infrastructure), any non-test file under a
 * test directory (setup, helpers, fixtures), test-runner configuration of any
 * name, and build/test scripts.
 */
export function changedOnlyRequiresAggregate(path: string): boolean {
  const category = classifyFullSuiteFingerprintPath(path);
  if (category !== 'source' && category !== 'tests') return true;
  const normalized = path.toLowerCase();
  const base = normalized.split('/').pop() ?? normalized;
  if (/^(vitest|jest|playwright|cypress)(\.[^/]*)?\.config\.[^/]+$/.test(base)) return true;
  if (/(^|\/)scripts\//.test(normalized)) return true;
  if (category === 'tests' && !/\.(test|spec)\.[^/]+$/.test(base)) {
    return true;
  }
  return false;
}

/**
 * Derive the merge-base for a changed-only lap run. Fails closed to EMPTY
 * (aggregate execution) when the base or the changed set cannot be computed,
 * when nothing changed, or when any changed path requires the full suite.
 */
export async function deriveFullSuiteChangedSelection(
  git: FullSuiteGitRunner,
  options: FullSuiteSelectionOptions = {},
): Promise<FullSuiteScopedSelection> {
  try {
    const base = await resolveSelectionBase(git, options);
    if (base === undefined || !/^[0-9a-f]{7,64}$/.test(base)) return { status: 'EMPTY' };
    const paths = await changedPathsBetween(git, base, 'HEAD');
    const status = await git(['status', '--porcelain']);
    if (status.exitCode !== 0) return { status: 'EMPTY' };
    const all = [...paths, ...porcelainPaths(status.stdout)];
    if (all.length === 0 || all.some(changedOnlyRequiresAggregate)) return { status: 'EMPTY' };
    return { status: 'CHANGED', base };
  } catch {
    return { status: 'EMPTY' };
  }
}

/**
 * Derive scoped test selectors from the current feature's merge-base surface.
 * Selector paths stay framework-agnostic; execution belongs to scoped-run.
 */
export async function deriveFullSuiteScopedSelection(
  git: FullSuiteGitRunner,
  options: FullSuiteSelectionOptions = {},
): Promise<FullSuiteScopedSelection> {
  try {
    const base = await resolveSelectionBase(git, options);
    if (!base) return { status: 'EMPTY' };

    const selectors = (await changedPathsBetween(git, base, 'HEAD')).filter(
      (path) => classifyFullSuiteFingerprintPath(path) === 'tests',
    );
    return selectors.length === 0 ? { status: 'EMPTY' } : { status: 'SELECTED', selectors };
  } catch {
    return { status: 'EMPTY' };
  }
}

export type FullSuiteDriftMeasurement =
  | {
      status: 'MEASURED';
      categoryCounts: Record<FullSuiteFingerprintCategory, number>;
    }
  | { status: 'INDETERMINATE' };

export interface FullSuiteLockOptions {
  waitTimeoutMs?: number;
  retryDelayMs?: number;
  maximumRetryDelayMs?: number;
  unownedStaleMs?: number;
  clock?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
  processIsLive?: (pid: number) => boolean;
  /**
   * Stronger than signal-0: proves that a live PID is the process instance
   * which wrote this lock. Returning false permits stale-lock recovery;
   * unknown identity must return true and keep the lock occupied.
   */
  processOwnsRecordedLock?: (owner: FullSuiteLockOwner) => boolean | Promise<boolean>;
}

interface FullSuiteVerificationContext {
  testSuite: AggregateTestSuiteConfig;
  fingerprint: FullSuiteFingerprint;
  selection: FullSuiteScopedSelection;
  worktreeClean?: boolean;
  activeChild?: FullSuiteActiveChild;
}

type FullSuiteInspectionFailure = Extract<FullSuiteInspectionResult, { status: 'FAILED' }> & {
  reason: 'missing_config' | 'invalid_config' | 'invalid_input' | 'preflight_failed' | 'internal_error';
};

type ResolvedInspection =
  | {
      inspection: Extract<FullSuiteInspectionResult, { status: 'CURRENT' | 'PRESERVED_WITHIN_BUDGET' | 'STALE' }>;
      context: FullSuiteVerificationContext;
    }
  | {
      inspection: FullSuiteInspectionFailure;
      testSuite?: TestSuiteConfig;
    };

interface FullSuiteLockOwner {
  version: 1;
  pid: number;
  token: string;
  acquiredAt: string;
  /** Linux `/proc/<pid>` creation timestamp identity when available. */
  processStartToken?: string;
}

interface FullSuiteLockRecoveryClaim {
  version: 1;
  pid: number;
  token: string;
  claimedAt: string;
}

export type FullSuiteRecoveryClaimClassification =
  { status: 'ORPHANED' } | { status: 'OCCUPIED' } | { status: 'VANISHED' } | { status: 'FAILED'; message: string };

interface FullSuiteLockHandle {
  release: () => Promise<{ ok: true } | { ok: false; message: string }>;
}

type FullSuiteLockAcquireResult = { ok: true; handle: FullSuiteLockHandle } | { ok: false; message: string };

const FULL_SUITE_LOCK_DIRECTORY = 'test-suite.lock';
const FULL_SUITE_LOCK_OWNER = 'owner.json';
const FULL_SUITE_LOCK_RECOVERY_CLAIM = 'recovery.json';
const DEFAULT_LOCK_WAIT_MS = 30_000;
const DEFAULT_LOCK_RETRY_MS = 25;
const DEFAULT_LOCK_MAXIMUM_RETRY_MS = 250;
const DEFAULT_UNOWNED_STALE_MS = 5 * 60_000;

function lockErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : 'unknown filesystem error';
}

function isLockOwner(value: unknown): value is FullSuiteLockOwner {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.version === 1 &&
    Number.isInteger(record.pid) &&
    (record.pid as number) > 0 &&
    typeof record.token === 'string' &&
    record.token.length > 0 &&
    typeof record.acquiredAt === 'string' &&
    !Number.isNaN(Date.parse(record.acquiredAt)) &&
    (record.processStartToken === undefined ||
      (typeof record.processStartToken === 'string' && record.processStartToken.length > 0))
  );
}

function parseLockOwner(serialized: string | null): FullSuiteLockOwner | null {
  if (serialized === null) return null;
  try {
    const parsed: unknown = JSON.parse(serialized);
    return isLockOwner(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isLockRecoveryClaim(value: unknown): value is FullSuiteLockRecoveryClaim {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.version === 1 &&
    Number.isInteger(record.pid) &&
    (record.pid as number) > 0 &&
    typeof record.token === 'string' &&
    record.token.length > 0 &&
    typeof record.claimedAt === 'string' &&
    !Number.isNaN(Date.parse(record.claimedAt))
  );
}

function parseLockRecoveryClaim(serialized: string | null): FullSuiteLockRecoveryClaim | null {
  if (serialized === null) return null;
  try {
    const parsed: unknown = JSON.parse(serialized);
    return isLockRecoveryClaim(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

interface FullSuiteRecoveryClaimInspection {
  classification: FullSuiteRecoveryClaimClassification;
  serialized?: string;
}

export async function inspectFullSuiteRecoveryClaim(
  lockPath: string,
  options: Required<Pick<FullSuiteLockOptions, 'clock' | 'processIsLive'>> & {
    unownedStaleMs: number;
  },
): Promise<FullSuiteRecoveryClaimInspection> {
  const claimPath = join(lockPath, FULL_SUITE_LOCK_RECOVERY_CLAIM);
  let serialized: string;
  try {
    serialized = await readFile(claimPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { classification: { status: 'VANISHED' } };
    }
    return {
      classification: {
        status: 'FAILED',
        message: `Unable to read full-suite recovery claim: ${lockErrorMessage(error)}`,
      },
    };
  }

  const claim = parseLockRecoveryClaim(serialized);
  if (claim !== null) {
    let claimIsLive: boolean;
    try {
      claimIsLive = options.processIsLive(claim.pid);
    } catch (error) {
      return {
        classification: {
          status: 'FAILED',
          message: `Unable to verify full-suite recovery claim liveness: ${lockErrorMessage(error)}`,
        },
      };
    }
    if (!claimIsLive) return { classification: { status: 'ORPHANED' }, serialized };
  }

  let ageMs: number;
  try {
    ageMs = options.clock() - (await stat(claimPath)).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { classification: { status: 'VANISHED' } };
    }
    return {
      classification: {
        status: 'FAILED',
        message: `Unable to inspect full-suite recovery claim: ${lockErrorMessage(error)}`,
      },
    };
  }
  return {
    classification: ageMs < options.unownedStaleMs ? { status: 'OCCUPIED' } : { status: 'ORPHANED' },
    serialized,
  };
}

function defaultProcessIsLive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

interface ProcessStartIdentity {
  startedAt: number;
  token: string;
}

type ProcessStartIdentityProbe =
  { status: 'FOUND'; identity: ProcessStartIdentity } | { status: 'MISSING' } | { status: 'UNKNOWN' };

/**
 * Linux exposes process start time as field 22 of `/proc/<pid>/stat`. The
 * command name is parenthesized and may itself contain spaces or parentheses,
 * so split only after its final closing parenthesis.
 */
export function parseLinuxProcessStartToken(processStat: string): string | null {
  const closingParenthesis = processStat.lastIndexOf(')');
  if (closingParenthesis < 0) return null;
  const fields = processStat
    .slice(closingParenthesis + 1)
    .trim()
    .split(/\s+/);
  const startTime = fields[19];
  return startTime !== undefined && /^\d+$/.test(startTime) ? startTime : null;
}

async function processStartIdentity(pid: number): Promise<ProcessStartIdentityProbe> {
  try {
    // `/proc` is deliberately an optional strengthening probe. Platforms
    // without it retain signal-0's conservative occupied result.
    const startToken = parseLinuxProcessStartToken(await readFile(`/proc/${pid}/stat`, 'utf8'));
    if (startToken === null) return { status: 'UNKNOWN' };
    const processDirectory = await stat(`/proc/${pid}`, { bigint: true });
    return {
      status: 'FOUND',
      identity: {
        // The token is authoritative when persisted. Legacy records carry an
        // epoch acquisition time, so retain the compatible epoch-shaped
        // comparison value for their PID-reuse check.
        startedAt: Number(processDirectory.ctimeNs / 1_000_000n),
        token: startToken,
      },
    };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'MISSING' } : { status: 'UNKNOWN' };
  }
}

async function defaultProcessOwnsRecordedLock(owner: FullSuiteLockOwner): Promise<boolean> {
  const observed = await processStartIdentity(owner.pid);
  if (observed.status === 'MISSING') {
    // An owner which vanished after signal-0 cannot still own the lock.
    return false;
  }
  if (observed.status === 'UNKNOWN') return true;
  const { identity: observedIdentity } = observed;
  if (owner.processStartToken !== undefined) {
    return observedIdentity.token === owner.processStartToken;
  }
  // Legacy owner records lack an instance token. A process born after the
  // lock was acquired is nevertheless a conclusive PID-reuse mismatch.
  return observedIdentity.startedAt <= Date.parse(owner.acquiredAt);
}

async function readLockOwner(lockPath: string): Promise<string | null> {
  try {
    return await readFile(join(lockPath, FULL_SUITE_LOCK_OWNER), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function removeOwnedRecoveryClaim(
  lockPath: string,
  expectedClaim: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const claimPath = join(lockPath, FULL_SUITE_LOCK_RECOVERY_CLAIM);
  let currentClaim: string;
  try {
    currentClaim = await readFile(claimPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true };
    return {
      ok: false,
      message: `Unable to verify full-suite recovery claim: ${lockErrorMessage(error)}`,
    };
  }
  if (currentClaim !== expectedClaim) {
    return {
      ok: false,
      message: 'Full-suite recovery claim ownership changed',
    };
  }
  try {
    await rm(claimPath);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: `Unable to release full-suite recovery claim: ${lockErrorMessage(error)}`,
    };
  }
}

async function stealOrphanedRecoveryClaim(
  lockPath: string,
  expectedClaim: string,
): Promise<
  { status: 'RECLAIMED' } | { status: 'VANISHED' } | { status: 'OCCUPIED' } | { status: 'FAILED'; message: string }
> {
  const claimPath = join(lockPath, FULL_SUITE_LOCK_RECOVERY_CLAIM);
  const stolenPath = join(lockPath, `${FULL_SUITE_LOCK_RECOVERY_CLAIM}.stale.${process.pid}.${randomUUID()}`);
  try {
    await rename(claimPath, stolenPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'VANISHED' };
    return {
      status: 'FAILED',
      message: `Unable to reclaim stale full-suite recovery claim: ${lockErrorMessage(error)}`,
    };
  }
  let stolenClaim: string;
  try {
    stolenClaim = await readFile(stolenPath, 'utf8');
  } catch (error) {
    return {
      status: 'FAILED',
      message: `Unable to verify reclaimed full-suite recovery claim: ${lockErrorMessage(error)}`,
    };
  }
  if (stolenClaim !== expectedClaim) {
    try {
      await writeFile(claimPath, stolenClaim, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { status: 'OCCUPIED' };
      return {
        status: 'FAILED',
        message: `Unable to restore replacement full-suite recovery claim: ${lockErrorMessage(error)}`,
      };
    }
    await rm(stolenPath).catch(() => undefined);
    return { status: 'OCCUPIED' };
  }
  await rm(stolenPath).catch(() => undefined);
  return { status: 'RECLAIMED' };
}

async function quarantineClaimedStaleLock(
  lockPath: string,
  expectedOwner: string | null,
  options: Required<Pick<FullSuiteLockOptions, 'clock' | 'processIsLive'>> & {
    unownedStaleMs: number;
  },
): Promise<{ status: 'RECOVERED' } | { status: 'OCCUPIED' } | { status: 'FAILED'; message: string }> {
  const claim: FullSuiteLockRecoveryClaim = {
    version: 1,
    pid: process.pid,
    token: randomUUID(),
    claimedAt: new Date(options.clock()).toISOString(),
  };
  const serializedClaim = `${JSON.stringify(claim)}\n`;
  const claimPath = join(lockPath, FULL_SUITE_LOCK_RECOVERY_CLAIM);
  try {
    await writeFile(claimPath, serializedClaim, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { status: 'RECOVERED' };
    if (code !== 'EEXIST') {
      return {
        status: 'FAILED',
        message: `Unable to claim stale full-suite lock recovery: ${lockErrorMessage(error)}`,
      };
    }

    const inspection = await inspectFullSuiteRecoveryClaim(lockPath, options);
    const { classification } = inspection;
    if (classification.status === 'FAILED') {
      return { status: 'FAILED', message: classification.message };
    }
    if (classification.status === 'OCCUPIED') return { status: 'OCCUPIED' };
    if (classification.status === 'ORPHANED') {
      if (inspection.serialized === undefined) {
        return {
          status: 'FAILED',
          message: 'Unable to verify reclaimed full-suite recovery claim',
        };
      }
      const reclaimed = await stealOrphanedRecoveryClaim(lockPath, inspection.serialized);
      if (reclaimed.status === 'FAILED') return reclaimed;
      if (reclaimed.status === 'OCCUPIED') return reclaimed;
    }
    try {
      await writeFile(claimPath, serializedClaim, { encoding: 'utf8', flag: 'wx' });
    } catch (retryError) {
      const retryCode = (retryError as NodeJS.ErrnoException).code;
      if (retryCode === 'ENOENT') return { status: 'RECOVERED' };
      if (retryCode === 'EEXIST') return { status: 'OCCUPIED' };
      return {
        status: 'FAILED',
        message: `Unable to claim stale full-suite lock recovery: ${lockErrorMessage(retryError)}`,
      };
    }
  }

  let currentOwner: string | null;
  let currentClaim: string;
  try {
    [currentOwner, currentClaim] = await Promise.all([
      readLockOwner(lockPath),
      readFile(join(lockPath, FULL_SUITE_LOCK_RECOVERY_CLAIM), 'utf8'),
    ]);
  } catch (error) {
    const released = await removeOwnedRecoveryClaim(lockPath, serializedClaim);
    const detail = `Unable to revalidate stale full-suite lock ownership: ${lockErrorMessage(error)}`;
    return {
      status: 'FAILED',
      message: released.ok ? detail : `${detail}; ${released.message}`,
    };
  }
  if (currentOwner !== expectedOwner || currentClaim !== serializedClaim) {
    // Another caller recovered the stale lock first and now owns a fresh one.
    // Losing that race is contention, not a fault: wait on the new owner.
    const released = await removeOwnedRecoveryClaim(lockPath, serializedClaim);
    return released.ok ? { status: 'OCCUPIED' } : { status: 'FAILED', message: released.message };
  }

  const quarantine = `${lockPath}.stale.${process.pid}.${randomUUID()}`;
  try {
    await rename(lockPath, quarantine);
  } catch (error) {
    const released = await removeOwnedRecoveryClaim(lockPath, serializedClaim);
    const detail = `Unable to quarantine stale full-suite lock: ${lockErrorMessage(error)}`;
    return {
      status: 'FAILED',
      message: released.ok ? detail : `${detail}; ${released.message}`,
    };
  }
  let quarantinedOwner: string | null;
  let quarantinedClaim: string;
  try {
    [quarantinedOwner, quarantinedClaim] = await Promise.all([
      readLockOwner(quarantine),
      readFile(join(quarantine, FULL_SUITE_LOCK_RECOVERY_CLAIM), 'utf8'),
    ]);
  } catch (error) {
    const released = await removeOwnedRecoveryClaim(quarantine, serializedClaim);
    const detail = `Unable to verify stale full-suite lock ownership: ${lockErrorMessage(error)}`;
    return {
      status: 'FAILED',
      message: released.ok ? detail : `${detail}; ${released.message}`,
    };
  }
  if (quarantinedOwner !== expectedOwner || quarantinedClaim !== serializedClaim) {
    const released = await removeOwnedRecoveryClaim(quarantine, serializedClaim);
    return {
      status: 'FAILED',
      message: released.ok ? 'Full-suite lock ownership changed during stale recovery' : released.message,
    };
  }
  try {
    await rm(quarantine, { recursive: true });
  } catch (error) {
    const released = await removeOwnedRecoveryClaim(quarantine, serializedClaim);
    const detail = `Unable to remove stale full-suite lock: ${lockErrorMessage(error)}`;
    return {
      status: 'FAILED',
      message: released.ok ? detail : `${detail}; ${released.message}`,
    };
  }
  return { status: 'RECOVERED' };
}

async function recoverLockIfProvablyStale(
  lockPath: string,
  options: Required<Pick<FullSuiteLockOptions, 'clock' | 'processIsLive' | 'processOwnsRecordedLock'>> & {
    unownedStaleMs: number;
  },
): Promise<{ status: 'RECOVERED' } | { status: 'OCCUPIED' } | { status: 'FAILED'; message: string }> {
  let serialized: string | null;
  try {
    serialized = await readLockOwner(lockPath);
  } catch (error) {
    return {
      status: 'FAILED',
      message: `Unable to read full-suite lock ownership: ${lockErrorMessage(error)}`,
    };
  }
  const owner = parseLockOwner(serialized);
  if (owner !== null) {
    let ownerIsLive: boolean;
    try {
      ownerIsLive = options.processIsLive(owner.pid);
    } catch (error) {
      return {
        status: 'FAILED',
        message: `Unable to verify full-suite lock owner liveness: ${lockErrorMessage(error)}`,
      };
    }
    if (ownerIsLive) {
      let ownsRecordedLock: boolean;
      try {
        ownsRecordedLock = await options.processOwnsRecordedLock(owner);
      } catch (error) {
        return {
          status: 'FAILED',
          message: `Unable to verify full-suite lock owner identity: ${lockErrorMessage(error)}`,
        };
      }
      if (ownsRecordedLock) return { status: 'OCCUPIED' };
    }
  } else {
    let ageMs: number;
    try {
      ageMs = options.clock() - (await stat(lockPath)).mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { status: 'RECOVERED' };
      }
      return {
        status: 'FAILED',
        message: `Unable to inspect full-suite lock ownership: ${lockErrorMessage(error)}`,
      };
    }
    if (ageMs < options.unownedStaleMs) return { status: 'OCCUPIED' };
  }
  return quarantineClaimedStaleLock(lockPath, serialized, {
    clock: options.clock,
    processIsLive: options.processIsLive,
    unownedStaleMs: options.unownedStaleMs,
  });
}

async function releaseFullSuiteLock(
  lockPath: string,
  token: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  let serialized: string | null;
  try {
    serialized = await readLockOwner(lockPath);
  } catch (error) {
    return {
      ok: false,
      message: `Unable to read owned full-suite lock: ${lockErrorMessage(error)}`,
    };
  }
  if (parseLockOwner(serialized)?.token !== token) {
    return { ok: false, message: 'Full-suite lock ownership was lost before release' };
  }
  const releasedPath = `${lockPath}.release.${process.pid}.${token}`;
  try {
    await rename(lockPath, releasedPath);
    if (parseLockOwner(await readLockOwner(releasedPath))?.token !== token) {
      return { ok: false, message: 'Full-suite lock ownership changed during release' };
    }
    await rm(releasedPath, { recursive: true });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: `Unable to release owned full-suite lock: ${lockErrorMessage(error)}`,
    };
  }
}

async function acquireFullSuiteLock(
  projectRoot: string,
  supplied: FullSuiteLockOptions = {},
  child?: ChildId,
): Promise<FullSuiteLockAcquireResult> {
  const waitTimeoutMs = supplied.waitTimeoutMs ?? DEFAULT_LOCK_WAIT_MS;
  const maximumRetryDelayMs = supplied.maximumRetryDelayMs ?? DEFAULT_LOCK_MAXIMUM_RETRY_MS;
  const unownedStaleMs = supplied.unownedStaleMs ?? DEFAULT_UNOWNED_STALE_MS;
  const clock = supplied.clock ?? Date.now;
  const wait = supplied.wait ?? delay;
  const processIsLive = supplied.processIsLive ?? defaultProcessIsLive;
  const processOwnsRecordedLock = supplied.processOwnsRecordedLock ?? defaultProcessOwnsRecordedLock;
  const pipelinePath = join(pipelinePathFor(projectRoot, 'test-suite-evidence.json', child), '..');
  const lockPath = join(pipelinePath, FULL_SUITE_LOCK_DIRECTORY);
  const startedAt = clock();
  let retryDelayMs = supplied.retryDelayMs ?? DEFAULT_LOCK_RETRY_MS;
  try {
    await mkdir(pipelinePath, { recursive: true });
  } catch (error) {
    return {
      ok: false,
      message: `Unable to create full-suite lock directory: ${lockErrorMessage(error)}`,
    };
  }

  while (true) {
    const token = randomUUID();
    try {
      await mkdir(lockPath);
      const ownerProcessIdentity = await processStartIdentity(process.pid);
      const owner: FullSuiteLockOwner = {
        version: 1,
        pid: process.pid,
        token,
        acquiredAt: new Date(clock()).toISOString(),
        ...(ownerProcessIdentity.status !== 'FOUND' ? {} : { processStartToken: ownerProcessIdentity.identity.token }),
      };
      try {
        await writeFile(join(lockPath, FULL_SUITE_LOCK_OWNER), `${JSON.stringify(owner)}\n`, {
          encoding: 'utf8',
          flag: 'wx',
        });
      } catch (error) {
        await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
        return {
          ok: false,
          message: `Unable to record full-suite lock ownership: ${lockErrorMessage(error)}`,
        };
      }
      return {
        ok: true,
        handle: { release: () => releaseFullSuiteLock(lockPath, token) },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        return {
          ok: false,
          message: `Unable to acquire full-suite verification lock: ${lockErrorMessage(error)}`,
        };
      }
    }

    const recovery = await recoverLockIfProvablyStale(lockPath, {
      clock,
      processIsLive,
      processOwnsRecordedLock,
      unownedStaleMs,
    });
    if (recovery.status === 'FAILED') return { ok: false, message: recovery.message };
    if (recovery.status === 'RECOVERED') continue;

    const elapsedMs = clock() - startedAt;
    if (elapsedMs >= waitTimeoutMs) {
      return {
        ok: false,
        message: `Unable to acquire full-suite verification lock within ${waitTimeoutMs}ms`,
      };
    }
    const remainingMs = waitTimeoutMs - elapsedMs;
    try {
      await wait(Math.min(retryDelayMs, remainingMs));
    } catch (error) {
      return {
        ok: false,
        message: `Interrupted while waiting for full-suite verification lock: ${lockErrorMessage(error)}`,
      };
    }
    retryDelayMs = Math.min(retryDelayMs * 2, maximumRetryDelayMs);
  }
}

export class FullSuiteVerifier {
  /**
   * Inspection is deliberately read-only. Keep its execution context in memory
   * so an actor can hand its one resolved result to ensure() without asking the
   * verifier to inspect the tree a second time.
   */
  private readonly resolvedInspections = new WeakMap<object, ResolvedInspection>();
  private readonly recordedPreservations = new WeakSet<object>();

  constructor(private readonly options: FullSuiteVerifierOptions) {}

  /**
   * Measures every path that changed after a PASS's attested HEAD, including
   * paths still dirty in the worktree. A failed Git observation never returns
   * a partial count, because later freshness policy must fail closed.
   */
  async measureDriftFromAttestedPass(
    provenanceHeadSha: string,
    explicitlyDeclaredPaths: ReadonlySet<string> = new Set(),
  ): Promise<FullSuiteDriftMeasurement> {
    const git = this.options.git ?? productionFullSuiteGitRunner(this.options.projectRoot);
    try {
      const diff = await git(['diff', '--name-only', `${provenanceHeadSha}..HEAD`]);
      if (diff.exitCode !== 0) return { status: 'INDETERMINATE' };

      const status = await git(['status', '--porcelain']);
      if (status.exitCode !== 0) return { status: 'INDETERMINATE' };

      const ignored =
        explicitlyDeclaredPaths.size === 0
          ? { exitCode: 0, stdout: '', stderr: '' }
          : await git(['ls-files', '--others', '--ignored', '--exclude-standard']);
      if (ignored.exitCode !== 0) return { status: 'INDETERMINATE' };

      const paths = new Set([
        ...newlineSeparatedPaths(diff.stdout),
        ...porcelainPaths(status.stdout),
        ...newlineSeparatedPaths(ignored.stdout).filter((path) => explicitlyDeclaredPaths.has(path)),
      ]);
      const categoryCounts = Object.fromEntries(
        FULL_SUITE_FINGERPRINT_CATEGORIES.map((category) => [category, 0]),
      ) as Record<FullSuiteFingerprintCategory, number>;
      for (const path of paths) {
        const category = classifyFullSuiteFingerprintPath(path, explicitlyDeclaredPaths.has(path));
        categoryCounts[category] += 1;
      }
      return { status: 'MEASURED', categoryCounts };
    } catch {
      return { status: 'INDETERMINATE' };
    }
  }

  async inspect(options: FullSuiteVerifyOptions = {}): Promise<FullSuiteInspectionResult> {
    const resolved = await this.resolveInspection(options);
    this.resolvedInspections.set(resolved.inspection, resolved);
    return resolved.inspection;
  }

  /** Persist one already-inspected preservation at the caller-owned boundary. */
  async recordPreservation(
    inspection: Extract<FullSuiteInspectionResult, { status: 'PRESERVED_WITHIN_BUDGET' }>,
  ): Promise<void> {
    if (this.recordedPreservations.has(inspection)) return;
    const resolved = this.resolvedInspections.get(inspection);
    if (resolved === undefined || !('context' in resolved)) {
      throw new Error('Cannot record a full-suite preservation that was not resolved by this verifier');
    }
    const { environment = process.env, writeEvidence = writeFullSuiteEvidence } = this.options;
    await writeEvidence(
      this.options.projectRoot,
      inspection.evidence,
      declaredEnvironmentValues(resolved.context.testSuite, environment),
      resolved.context.activeChild?.child,
    );
    this.recordedPreservations.add(inspection);
  }

  async ensure(
    inspection?: FullSuiteInspectionResult,
    options: FullSuiteVerifyOptions = {},
  ): Promise<FullSuiteVerifierResult> {
    const acquired = await acquireFullSuiteLock(
      this.options.projectRoot,
      this.options.lock,
      this.activeChildFor(options)?.child,
    );
    if (!acquired.ok) {
      // A peer may have completed and persisted an exact-current PASS while
      // this contender was resolving a stale-lock race. That PASS remains the
      // same authority used after a normal lock acquisition, so recover only
      // when the ordinary read-only inspection can prove it current. Do not
      // turn a stale or indeterminate result into a reuse.
      // Failures while *classifying* the lock (for example an unavailable
      // recovery-claim liveness probe) are not contention. They must retain
      // their original fail-closed diagnostic and must not start an unrelated
      // inspection after acquisition has already failed.
      if (acquired.message.startsWith('Unable to acquire full-suite verification lock within ')) {
        const reused = await this.reuseCurrentEvidenceAfterLockContention(options);
        if (reused !== undefined) return reused;

        // PASS is written before release, but a contender can observe its
        // timeout in the narrow publication window. Yield once, then re-read
        // the proof before reporting an internal error.
        try {
          await (this.options.lock?.wait ?? delay)(this.options.lock?.retryDelayMs ?? DEFAULT_LOCK_RETRY_MS);
        } catch {
          // Retain the original contention diagnostic if this best-effort
          // settlement wait is interrupted.
        }
        const settledReuse = await this.reuseCurrentEvidenceAfterLockContention(options);
        if (settledReuse !== undefined) return settledReuse;
      }
      return {
        status: 'FAILED',
        reason: 'internal_error',
        message: acquired.message,
      };
    }
    const result = await this.ensureLocked(inspection, options);
    const released = await acquired.handle.release();
    if (!released.ok) {
      return {
        status: 'FAILED',
        reason: 'internal_error',
        message: released.message,
        ...('freshness' in result ? { freshness: result.freshness } : {}),
      };
    }
    return result;
  }

  private async reuseCurrentEvidenceAfterLockContention(
    options: FullSuiteVerifyOptions,
  ): Promise<Extract<FullSuiteVerifierResult, { status: 'REUSED' }> | undefined> {
    const resolved = await this.resolveInspection(options);
    if (
      'context' in resolved &&
      (resolved.inspection.status === 'CURRENT' || resolved.inspection.status === 'PRESERVED_WITHIN_BUDGET')
    ) {
      return { status: 'REUSED', evidence: resolved.inspection.evidence };
    }
    return undefined;
  }

  private async ensureLocked(
    inspection: FullSuiteInspectionResult | undefined,
    options: FullSuiteVerifyOptions,
  ): Promise<FullSuiteVerifierResult> {
    const {
      projectRoot,
      environment = process.env,
      execute = executeFullSuite,
      readEvidence = readFullSuiteEvidence,
      writeEvidence: rawWriteEvidence = writeFullSuiteEvidence,
    } = this.options;

    try {
      // `changed` mode: carry the feature's first aggregate-PASS marker across
      // every evidence write so `full_suite: once` is durable.
      const activeChild = this.activeChildFor(options);
      const priorAggregatePassedAt = await this.priorAggregatePassedAt(activeChild);
      const writeEvidence: typeof writeFullSuiteEvidence = (root, evidence, secrets) =>
        rawWriteEvidence(
          root,
          priorAggregatePassedAt === undefined || evidence.aggregatePassedAt !== undefined
            ? evidence
            : { ...evidence, aggregatePassedAt: priorAggregatePassedAt },
          secrets,
          activeChild?.child,
        );
      // An inspection supplied by an execution-owning caller is also its record of
      // pre-lock drift. Do not mutate or replace that object. A stale result, though,
      // cannot decide whether to execute after waiting for another verifier: that
      // verifier may have published a current PASS while this caller waited.
      const resolved =
        inspection === undefined || (inspection.status !== 'CURRENT' && inspection.status !== 'PRESERVED_WITHIN_BUDGET')
          ? await this.resolveInspection(options)
          : (this.resolvedInspections.get(inspection) ?? (await this.resolveInspection(options)));
      if (!('context' in resolved)) {
        const failure = resolved.inspection;
        if (failure.reason === 'internal_error') return failure;
        const secretValues =
          resolved.testSuite === undefined ? [] : declaredEnvironmentValues(resolved.testSuite, environment);
        const message = sanitizeFullSuiteDiagnosticOutput(failure.message, secretValues);
        const evidence = buildPreflightFailEvidence(failure.reason, message, resolved.testSuite);
        try {
          await writeEvidence(projectRoot, evidence, secretValues);
        } catch {
          return {
            status: 'FAILED',
            reason: 'internal_error',
            message: 'Unable to persist full-suite preflight FAIL evidence',
          };
        }
        let persisted;
        try {
          persisted = await readEvidence(projectRoot, activeChild?.child);
        } catch {
          return {
            status: 'FAILED',
            reason: 'internal_error',
            message: 'Unable to read persisted full-suite preflight FAIL evidence',
          };
        }
        if (persisted.usable || persisted.reason !== 'not_pass' || persisted.evidence === undefined) {
          return {
            status: 'FAILED',
            reason: 'internal_error',
            message: 'Persisted preflight FAIL evidence is unavailable',
          };
        }
        return { ...failure, message, evidence: persisted.evidence };
      }
      if (resolved.inspection.status === 'CURRENT' || resolved.inspection.status === 'PRESERVED_WITHIN_BUDGET') {
        return { status: 'REUSED', evidence: resolved.inspection.evidence };
      }

      const { testSuite, fingerprint, worktreeClean } = resolved.context;
      const freshness = resolved.inspection;
      const secretValues = declaredEnvironmentValues(testSuite, environment);
      const verificationMode = testSuite.verification?.mode ?? 'aggregate';
      const selection = resolved.context.selection;
      const admission = options.recovery === undefined ? undefined : await options.recovery.admit();
      // Either refusal returns before an executor is selected, so the suite
      // lock is released without a command having started.
      if (admission?.status === 'EXHAUSTED') {
        return { status: 'EXHAUSTED', message: admission.message };
      }
      if (admission?.status === 'SUPERSEDED') {
        return { status: 'SUPERSEDED', message: admission.message };
      }
      const beforeExecute = admission === undefined ? undefined : async () => admission.start();
      let execution: FullSuiteExecutionResult;
      try {
        execution =
          verificationMode === 'changed' && selection.status === 'CHANGED'
            ? await execute({
                projectRoot,
                testSuite: changedOnlyTestSuite(testSuite, selection.base),
                environment,
                beforeExecute,
              })
            : verificationMode === 'scoped' && selection.status === 'SELECTED'
              ? await executeScopedFullSuite({
                  projectRoot,
                  testSuite,
                  environment,
                  selectors: selection.selectors,
                  runner: this.options.scopedRunner,
                  beforeExecute,
                })
              : await execute({ projectRoot, testSuite, environment, beforeExecute });
      } catch (error) {
        if (error instanceof FullSuiteRecoveryStartRefusedError) {
          return { status: 'EXHAUSTED', message: error.message };
        }
        const message = error instanceof Error ? error.message : 'Unable to resolve full-suite command entries';
        if (testSuite.commands === undefined || !/^test_suite\.commands\[\d+\]\.working_directory/.test(message))
          throw error;
        const evidence = buildPreflightFailEvidence('preflight_failed', message, testSuite);
        try {
          await writeEvidence(projectRoot, evidence, secretValues);
          const persisted = await readEvidence(projectRoot, activeChild?.child);
          if (!persisted.usable && persisted.reason === 'not_pass' && persisted.evidence !== undefined) {
            return { status: 'FAILED', reason: 'preflight_failed', message, freshness, evidence: persisted.evidence };
          }
        } catch {
          // Preserve the outer catch for genuine persistence faults.
        }
        return {
          status: 'FAILED',
          reason: 'internal_error',
          message: 'Unable to persist full-suite preflight FAIL evidence',
          freshness,
        };
      }
      if (!execution.ok) {
        const evidence = buildFailEvidence(fingerprint, execution, worktreeClean);
        try {
          await writeEvidence(projectRoot, evidence, secretValues);
        } catch {
          return {
            status: 'FAILED',
            reason: 'internal_error',
            message: 'Unable to persist full-suite FAIL evidence',
            freshness,
          };
        }
        let persisted;
        try {
          persisted = await readEvidence(projectRoot, activeChild?.child);
        } catch {
          return {
            status: 'FAILED',
            reason: 'internal_error',
            message: 'Unable to read persisted full-suite FAIL evidence',
            freshness,
          };
        }
        if (persisted.usable || persisted.reason !== 'not_pass' || persisted.evidence === undefined) {
          return {
            status: 'FAILED',
            reason: 'internal_error',
            message: 'Persisted FAIL evidence is unavailable',
            freshness,
          };
        }
        let outputLog: { path: string; bytes: number } | undefined;
        try {
          outputLog = await writeFullSuiteOutputLog(projectRoot, execution, secretValues, activeChild?.child);
        } catch {
          // The bounded message below still carries the head and tail.
        }
        const message = buildExecutionFailureMessage(execution, secretValues, outputLog);
        return {
          status: 'FAILED',
          reason: execution.reason,
          message,
          freshness,
          evidence: persisted.evidence,
        };
      }

      const evidence: FullSuitePassEvidence = {
        version: FULL_SUITE_EVIDENCE_VERSION,
        outcome: 'PASS',
        reason: 'exit_zero',
        fingerprint: fingerprint.digest,
        categoryFingerprints: fingerprint.categoryFingerprints,
        provenanceHeadSha: fingerprint.headSha,
        ...(worktreeClean === undefined ? {} : { worktreeClean }),
        command: execution.entries === undefined ? execution.command : null,
        workingDirectory: execution.entries === undefined ? execution.cwd : null,
        startedAt: execution.startedAt,
        endedAt: execution.endedAt,
        durationMs: execution.durationMs,
        exitCode: execution.exitCode,
        stdout: execution.stdout,
        stderr: execution.stderr,
        ...(execution.entries === undefined
          ? {}
          : {
              plannedEntryCount: execution.plannedEntryCount!,
              entries: execution.entries,
            }),
        mode: verificationMode,
        selectors: verificationMode === 'scoped' && selection.status === 'SELECTED' ? selection.selectors : [],
        executionBasis:
          verificationMode === 'changed'
            ? selection.status === 'CHANGED'
              ? 'changed'
              : 'aggregate'
            : verificationMode === 'scoped'
              ? selection.status === 'SELECTED'
                ? 'scoped'
                : 'scoped-empty-selection-aggregate'
              : 'aggregate',
        ...(verificationMode === 'changed' && selection.status !== 'CHANGED'
          ? { aggregatePassedAt: priorAggregatePassedAt ?? execution.endedAt }
          : {}),
      };
      try {
        await writeEvidence(projectRoot, evidence, secretValues);
      } catch {
        return {
          status: 'FAILED',
          reason: 'internal_error',
          message: 'Unable to persist full-suite PASS evidence',
          freshness,
        };
      }
      let persisted;
      try {
        persisted = await readEvidence(projectRoot, activeChild?.child);
      } catch {
        return {
          status: 'FAILED',
          reason: 'internal_error',
          message: 'Unable to read persisted full-suite PASS evidence',
          freshness,
        };
      }
      if (!persisted.usable) {
        return {
          status: 'FAILED',
          reason: 'internal_error',
          message: `Persisted PASS evidence is unavailable: ${persisted.reason}`,
          freshness,
        };
      }
      return { status: 'EXECUTED', freshness, evidence: persisted.evidence };
    } catch {
      return {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Full-suite verification failed',
      };
    }
  }

  private activeChildFor(options: FullSuiteVerifyOptions): FullSuiteActiveChild | undefined {
    return options.activeChild ?? this.options.activeChild;
  }

  private async priorAggregatePassedAt(activeChild?: FullSuiteActiveChild): Promise<string | undefined> {
    const { readEvidence = readFullSuiteEvidence } = this.options;
    try {
      const prior = await readEvidence(this.options.projectRoot, activeChild?.child);
      return prior.evidence?.aggregatePassedAt;
    } catch {
      return undefined;
    }
  }

  /**
   * Apply `test_suite.verification.full_suite` to a caller's aggregate
   * requirement: `skip` drops it; `once` drops it after the feature's first
   * recorded aggregate PASS; `before_publish` keeps it.
   */
  private async effectiveRequireAggregate(
    testSuite: TestSuiteConfig,
    options: FullSuiteVerifyOptions,
  ): Promise<boolean> {
    if (options.requireAggregate !== true) return false;
    if (testSuite.verification?.mode !== 'changed') return true;
    const policy = testSuite.verification.full_suite ?? 'before_publish';
    if (policy === 'skip') return false;
    if (policy === 'once') {
      const activeChild = this.activeChildFor(options);
      if (activeChild !== undefined && !activeChild.isLeaf) return false;
      return (await this.priorAggregatePassedAt(activeChild)) === undefined;
    }
    return true;
  }

  private async resolveInspection(options: FullSuiteVerifyOptions = {}): Promise<ResolvedInspection> {
    const {
      projectRoot,
      environment = process.env,
      fingerprint = fingerprintFullSuiteInputs,
      readEvidence = readFullSuiteEvidence,
      worktreeStatus: inspectWorktreeStatus = worktreeStatus,
    } = this.options;

    try {
      const config = await loadConfig(projectRoot);
      if (!config.ok) {
        return {
          inspection: {
            status: 'FAILED',
            reason: config.error.type === 'missing' ? 'missing_config' : 'invalid_config',
            message: config.error.message,
          },
        };
      }
      if (config.config.test_suite === undefined) {
        return {
          inspection: {
            status: 'FAILED',
            reason: 'missing_config',
            message: 'Project config must declare test_suite',
          },
        };
      }
      const testSuite = config.config.test_suite;
      if (testSuite.command === undefined && testSuite.commands === undefined) {
        return {
          inspection: {
            status: 'FAILED',
            reason: 'invalid_config',
            message: 'Project config must declare test_suite.command or test_suite.commands for aggregate verification',
          },
          testSuite,
        };
      }
      const aggregateTestSuite: AggregateTestSuiteConfig = testSuite as AggregateTestSuiteConfig;
      const activeChild = this.activeChildFor(options);
      const verificationMode = aggregateTestSuite.verification?.mode ?? 'aggregate';
      const requireAggregate = await this.effectiveRequireAggregate(aggregateTestSuite, options);
      const selection: FullSuiteScopedSelection =
        verificationMode === 'scoped'
          ? await deriveFullSuiteScopedSelection(this.options.git ?? productionFullSuiteGitRunner(projectRoot), {
              projectRoot,
              childBase: options.childBase,
            })
          : verificationMode === 'changed' && !requireAggregate
            ? await deriveFullSuiteChangedSelection(this.options.git ?? productionFullSuiteGitRunner(projectRoot), {
                projectRoot,
                childBase: options.childBase,
              })
            : { status: 'EMPTY' as const };
      const fingerprintResult = await fingerprint({
        projectRoot,
        testSuite: aggregateTestSuite,
        ...(verificationMode === 'scoped'
          ? { scopedSelectors: selection.status === 'SELECTED' ? selection.selectors : [] }
          : {}),
        environmentValues: environment,
      });
      if (!fingerprintResult.ok) {
        const secretValues = declaredEnvironmentValues(aggregateTestSuite, environment);
        return {
          inspection: {
            status: 'FAILED',
            reason: fingerprintResult.reason.code === 'invalid_input' ? 'invalid_input' : 'preflight_failed',
            message: sanitizeFullSuiteDiagnosticOutput(fingerprintResult.reason.message, secretValues),
          },
          testSuite: aggregateTestSuite,
        };
      }

      const context = {
        testSuite: aggregateTestSuite,
        fingerprint: fingerprintResult.fingerprint,
        selection,
        worktreeClean: await fingerprintTimeWorktreeCleanliness(projectRoot, inspectWorktreeStatus),
        ...(activeChild === undefined ? {} : { activeChild }),
      };
      const persisted = await readEvidence(projectRoot, activeChild?.child);
      if (!persisted.usable) {
        if (persisted.reason === 'io_error') {
          return {
            inspection: {
              status: 'FAILED',
              reason: 'internal_error',
              message: 'Unable to read full-suite evidence',
            },
          };
        }
        return {
          inspection: {
            status: 'STALE',
            reason: persisted.reason === 'unsupported_version' ? 'evidence_version_stale' : persisted.reason,
          },
          context,
        };
      }
      if (persisted.evidence.mode !== verificationMode) {
        return {
          inspection: { status: 'STALE', reason: 'fingerprint_mismatch' },
          context,
        };
      }
      if (requireAggregate && persisted.evidence.executionBasis === 'changed') {
        return {
          inspection: { status: 'STALE', reason: 'aggregate_required' },
          context,
        };
      }
      if (persisted.evidence.fingerprint !== fingerprintResult.fingerprint.digest) {
        let declaredInputMembership: ReadonlySet<string>;
        try {
          declaredInputMembership = await expandFullSuiteDeclaredInputMembership(
            projectRoot,
            aggregateTestSuite.inputs ?? [],
          );
        } catch {
          return {
            inspection: { status: 'STALE', reason: 'drift_measurement_indeterminate' },
            context,
          };
        }
        const measurement = await this.measureDriftFromAttestedPass(
          persisted.evidence.provenanceHeadSha,
          declaredInputMembership,
        );
        if (measurement.status === 'INDETERMINATE') {
          return {
            inspection: { status: 'STALE', reason: 'drift_measurement_indeterminate' },
            context,
          };
        }
        const driftRejection = driftBudgetRejection(
          measurement,
          aggregateTestSuite,
          changedFingerprintCategories(persisted.evidence, fingerprintResult.fingerprint),
        );
        if (!driftRejection) {
          const evidence: FullSuitePassEvidence = {
            ...persisted.evidence,
            fingerprint: fingerprintResult.fingerprint.digest,
            categoryFingerprints: fingerprintResult.fingerprint.categoryFingerprints,
            driftLedger: [
              ...(persisted.evidence.driftLedger ?? []),
              {
                at: new Date().toISOString(),
                headSha: fingerprintResult.fingerprint.headSha,
                categories: measurement.categoryCounts,
              },
            ],
          };
          return {
            inspection: { status: 'PRESERVED_WITHIN_BUDGET', evidence },
            context,
          };
        }
        return {
          inspection: driftRejection,
          context,
        };
      }
      return {
        inspection: { status: 'CURRENT', evidence: persisted.evidence },
        context,
      };
    } catch {
      return {
        inspection: {
          status: 'FAILED',
          reason: 'internal_error',
          message: 'Full-suite verification failed',
        },
      };
    }
  }
}

function buildFailEvidence(
  fingerprint: FullSuiteFingerprint,
  execution: FullSuiteExecutionFailure,
  worktreeClean: boolean | undefined,
): FullSuiteFailEvidence {
  const common = {
    version: FULL_SUITE_EVIDENCE_VERSION,
    outcome: 'FAIL' as const,
    fingerprint: fingerprint.digest,
    provenanceHeadSha: fingerprint.headSha,
    ...(worktreeClean === undefined ? {} : { worktreeClean }),
    command: execution.entries === undefined ? execution.command : execution.command,
    workingDirectory: execution.entries === undefined ? execution.cwd : execution.cwd,
    startedAt: execution.startedAt,
    endedAt: execution.endedAt,
    durationMs: execution.durationMs,
    stdout: execution.stdout,
    stderr: execution.stderr,
    ...(execution.entries === undefined
      ? {}
      : {
          plannedEntryCount: execution.plannedEntryCount!,
          failedEntryIndex: execution.failedEntryIndex!,
          entries: execution.entries,
        }),
  };
  if (execution.reason === 'signal') {
    return {
      ...common,
      reason: execution.reason,
      exitCode: execution.exitCode,
      signal: execution.signal,
    };
  }
  return {
    ...common,
    reason: execution.reason,
    exitCode: execution.exitCode,
    signal: execution.signal,
  };
}

/** The changed-only lap command, substituted for the aggregate sequence. */
function changedOnlyTestSuite(testSuite: AggregateTestSuiteConfig, base: string): AggregateTestSuiteConfig {
  const { commands: _commands, ...rest } = testSuite;
  return {
    ...rest,
    command: (testSuite.changed_command ?? '').replaceAll('{base}', base),
  };
}

interface ExecuteScopedFullSuiteOptions {
  projectRoot: string;
  testSuite: AggregateTestSuiteConfig;
  environment: NodeJS.ProcessEnv;
  selectors: string[];
  runner?: ScopedRunRunner;
  beforeExecute?: () => Promise<boolean>;
}

async function executeScopedFullSuite({
  projectRoot,
  testSuite,
  environment,
  selectors,
  runner = productionScopedRunRunner(projectRoot, environment),
  beforeExecute,
}: ExecuteScopedFullSuiteOptions): Promise<FullSuiteExecutionResult> {
  const cwd = resolve(projectRoot, testSuite.working_directory ?? '.');
  const startedAt = new Date();
  let command = testSuite.scoped_command ?? '';
  if (beforeExecute !== undefined && !(await beforeExecute())) {
    throw new FullSuiteRecoveryStartRefusedError();
  }
  const result = await runScopedCommand({
    template: testSuite.scoped_command,
    selectors: selectors.map((selector) => rebaseScopedSelector(selector, projectRoot, cwd)),
    cwd,
    timeoutMs: (testSuite.timeout_seconds ?? 30 * 60) * 1_000,
    runner: async (scopedCommand, options) => {
      command = scopedCommand;
      return runner(scopedCommand, options);
    },
  });
  const endedAt = new Date();
  const common = {
    command,
    cwd,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationMs: endedAt.getTime() - startedAt.getTime(),
    stdout: '',
    stderr: result.reason === 'passed' ? '' : result.message,
  };
  if (result.reason === 'passed') {
    return { ok: true, ...common, exitCode: 0 };
  }
  if (result.reason === 'timeout') {
    return { ok: false, ...common, reason: 'timeout', exitCode: null, signal: null };
  }
  if (result.reason === 'launch_failure' || result.reason === 'unavailable') {
    return { ok: false, ...common, reason: 'unlaunchable', exitCode: 127, signal: null };
  }
  return {
    ok: false,
    ...common,
    reason: 'nonzero_exit',
    exitCode: result.exitCode,
    signal: null,
  };
}

/**
 * Scoped selectors are derived as project-root-relative feature paths. Keep
 * the scoped CLI's established runner-directory contract when this verifier
 * executes the same interface directly.
 */
function rebaseScopedSelector(selector: string, projectRoot: string, cwd: string): string {
  if (selector.startsWith('-') || isAbsolute(selector)) return selector;
  if (existsSync(resolve(cwd, selector))) return selector;
  const fromRoot = resolve(projectRoot, selector);
  if (!existsSync(fromRoot)) return selector;
  const rebased = relative(cwd, fromRoot);
  return rebased === '' ? selector : rebased;
}

function productionScopedRunRunner(projectRoot: string, environment: NodeJS.ProcessEnv): ScopedRunRunner {
  return async (command, { signal, cwd }) => {
    const result = await execa(command, {
      cwd: cwd ?? projectRoot,
      env: scrubTmuxEnvironment(environment),
      extendEnv: false,
      shell: true,
      reject: false,
      cancelSignal: signal,
    });
    return result.exitCode ?? 1;
  };
}

function productionFullSuiteGitRunner(projectRoot: string): FullSuiteGitRunner {
  return async (args) => {
    const result = await execa('git', args, { cwd: projectRoot, reject: false });
    return {
      exitCode: result.exitCode ?? 1,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  };
}

function newlineSeparatedPaths(stdout: string): string[] {
  return stdout.split('\n').filter((path) => path.length > 0);
}

function porcelainPaths(stdout: string): string[] {
  return newlineSeparatedPaths(stdout)
    .filter((line) => line.length >= 4)
    .map((line) => line.slice(3));
}

async function fingerprintTimeWorktreeCleanliness(
  projectRoot: string,
  inspectWorktreeStatus: typeof worktreeStatus = worktreeStatus,
): Promise<boolean | undefined> {
  try {
    return (await inspectWorktreeStatus(projectRoot)).length === 0;
  } catch {
    return undefined;
  }
}

function driftBudgetRejection(
  measurement: Extract<FullSuiteDriftMeasurement, { status: 'MEASURED' }>,
  testSuite: AggregateTestSuiteConfig,
  fingerprintChangedCategories: FullSuiteFingerprintCategory[],
): FullSuiteStaleInspection | undefined {
  if (!hasDeclaredDriftAllowance(testSuite)) {
    return changedFingerprintInspectionFromCategories(fingerprintChangedCategories);
  }
  const measuredCategories = FULL_SUITE_FINGERPRINT_CATEGORIES.filter(
    (category) => measurement.categoryCounts[category] > 0,
  );
  const driftedCategories = FULL_SUITE_FINGERPRINT_CATEGORIES.filter(
    (category) => fingerprintChangedCategories.includes(category) || measuredCategories.includes(category),
  );
  const unbudgetableCategory = driftedCategories.find((category): category is FullSuiteUnbudgetableCategory =>
    UNBUDGETABLE_TEST_SUITE_DRIFT_CATEGORIES.includes(category as FullSuiteUnbudgetableCategory),
  );
  if (unbudgetableCategory) {
    return {
      status: 'STALE',
      reason: 'unbudgetable_drift',
      category: unbudgetableCategory,
      count: measurement.categoryCounts[unbudgetableCategory],
      bound: 'none',
    };
  }

  if (
    fingerprintChangedCategories.length === 0 ||
    fingerprintChangedCategories.some((category) => measurement.categoryCounts[category] === 0)
  ) {
    return changedFingerprintInspectionFromCategories(fingerprintChangedCategories);
  }

  for (const category of fingerprintChangedCategories) {
    const count = measurement.categoryCounts[category];
    const bound = testSuite.verification?.drift_budget[category] ?? 'none';
    if (bound !== 'unlimited' && (bound === 'none' || count > bound)) {
      return {
        status: 'STALE',
        reason: 'drift_budget_exceeded',
        category,
        count,
        bound,
      };
    }
  }
  return undefined;
}

function hasDeclaredDriftAllowance(testSuite: AggregateTestSuiteConfig): boolean {
  return Object.values(testSuite.verification?.drift_budget ?? {}).some((bound) => bound !== 'none');
}

function buildPreflightFailEvidence(
  reason: Exclude<FullSuiteInspectionFailure['reason'], 'internal_error'>,
  message: string,
  testSuite?: TestSuiteConfig,
): FullSuiteFailEvidence {
  const timestamp = new Date().toISOString();
  const listDeclaration = testSuite?.commands !== undefined;
  return {
    version: listDeclaration ? FULL_SUITE_LIST_EVIDENCE_VERSION : FULL_SUITE_EVIDENCE_VERSION,
    outcome: 'FAIL',
    reason,
    fingerprint: null,
    provenanceHeadSha: null,
    command: listDeclaration ? null : (testSuite?.command ?? null),
    workingDirectory: null,
    startedAt: timestamp,
    endedAt: timestamp,
    durationMs: 0,
    exitCode: null,
    signal: null,
    stdout: '',
    stderr: message,
    ...(listDeclaration
      ? {
          plannedEntryCount: testSuite.commands!.length,
          failedEntryIndex: null,
          entries: [],
        }
      : {}),
  };
}

function buildExecutionFailureMessage(
  execution: FullSuiteExecutionFailure,
  secretValues: readonly string[],
  outputLog?: { path: string; bytes: number },
): string {
  // The excerpt below shows one stream, head and tail only. When that drops
  // output, lead with the full log's location so every failure gets fixed in
  // one round instead of one visible batch per test_suite retry.
  const omitsOutput =
    (execution.stderr !== '' && execution.stdout !== '') ||
    Buffer.byteLength(execution.stderr || execution.stdout, 'utf8') > FULL_SUITE_DIAGNOSTIC_LIMIT;
  const logNote =
    outputLog !== undefined && omitsOutput
      ? `Excerpt only. The complete suite output (${outputLog.bytes} bytes, every failure) is in ${outputLog.path}; read it and fix every failure it lists before rerunning.\n`
      : '';
  if (execution.entries === undefined || execution.failedEntryIndex === undefined) {
    const diagnostic = sanitizeFullSuiteDiagnosticOutput(execution.stderr || execution.stdout, secretValues);
    return diagnostic === '' ? `${logNote}Full test suite failed` : `${logNote}${diagnostic}`;
  }
  const attempt = execution.entries[execution.failedEntryIndex]!;
  const command = boundedMessagePart(execution.command, secretValues);
  const directory = boundedMessagePart(attempt.workingDirectory, secretValues);
  const termination =
    attempt.signal !== null
      ? `signal ${attempt.signal}`
      : attempt.exitCode !== null
        ? `exit code ${attempt.exitCode}`
        : `reason ${attempt.terminationReason ?? execution.reason}`;
  const header = `${logNote}Suite #${attempt.index + 1}/${execution.plannedEntryCount} (index ${attempt.index}) failed: command ${command}; directory ${directory}; duration ${attempt.durationMs}ms; ${termination}; ${execution.plannedEntryCount! - attempt.index - 1} unexecuted.`;
  const diagnostic = sanitizeFullSuiteDiagnosticOutput(execution.stderr || execution.stdout, secretValues);
  if (diagnostic === '') return header;
  const available = FULL_SUITE_DIAGNOSTIC_LIMIT - Buffer.byteLength(header, 'utf8') - 1;
  return available <= 0
    ? header
    : `${header}\n${Buffer.from(diagnostic, 'utf8').subarray(0, available).toString('utf8')}`;
}

function boundedMessagePart(value: string, secretValues: readonly string[]): string {
  const sanitized = sanitizeFullSuiteDiagnosticOutput(value, secretValues);
  const maximumBytes = 2_048;
  const bytes = Buffer.from(sanitized, 'utf8');
  return bytes.length <= maximumBytes
    ? sanitized
    : `${bytes.subarray(0, maximumBytes - 22).toString('utf8')}...[output truncated]...`;
}

function declaredEnvironmentValues(testSuite: TestSuiteConfig, environment: NodeJS.ProcessEnv): string[] {
  return (testSuite.environment ?? [])
    .map((name) => environment[name])
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
}

const CATEGORY_STALE_REASONS: Record<
  FullSuiteFingerprintCategory,
  Exclude<FullSuiteStaleReason, 'drift_budget_exceeded' | 'unbudgetable_drift'>
> = {
  additional_inputs: 'additional_inputs_changed',
  dependencies: 'dependencies_changed',
  environment: 'environment_changed',
  migrations: 'migrations_changed',
  project_config: 'project_config_changed',
  source: 'source_changed',
  test_infrastructure: 'test_infrastructure_changed',
  tests: 'tests_changed',
};

function changedFingerprintCategories(
  persisted: FullSuitePassEvidence,
  current: FullSuiteFingerprint,
): FullSuiteFingerprintCategory[] {
  return FULL_SUITE_FINGERPRINT_CATEGORIES.filter(
    (category) => persisted.categoryFingerprints[category] !== current.categoryFingerprints[category],
  );
}

function changedFingerprintInspectionFromCategories(
  changedCategories: FullSuiteFingerprintCategory[],
): FullSuiteStaleInspection {
  if (changedCategories.length === 1) {
    return {
      status: 'STALE',
      reason: CATEGORY_STALE_REASONS[changedCategories[0]],
    };
  }
  if (changedCategories.length > 1) {
    return {
      status: 'STALE',
      reason: 'multiple_categories_changed',
      changedCategories,
    };
  }
  return { status: 'STALE', reason: 'fingerprint_mismatch' };
}
