/**
 * Worktree-prepare module — owns **both** sides of the project-script boundary,
 * not preparation alone.
 *
 * A consumer project may supply two conventional entrypoints, and this module
 * is the sole runner for each: `bin/setup` (`SETUP_SCRIPT`, via
 * `runProjectSetup`) provisions whatever a feature build needs before it
 * starts, and `bin/teardown` (`TEARDOWN_SCRIPT`, via `runProjectTeardown`)
 * releases it immediately before the worktree is removed. Setup acquires,
 * teardown releases; keeping the pair here is what lets them share one
 * execution contract — the same executable resolution, the same
 * `sanitizeNamespace(basename(worktreePath))` namespace derivation, the same
 * `CI: 'true'` non-interactive environment, and the same output-tail helper —
 * rather than drifting apart in two modules.
 *
 * The module name says "prepare" while teardown is a removal-time concern.
 * That mismatch is a known, accepted cost of co-location, recorded as Option
 * A's con in `adr-2026-08-07-project-teardown-hook-contract-and-containment`
 * §3; this docblock is the mitigation the ADR requires in its place. Read the
 * name as "the project-script boundary", not "the pre-build step".
 *
 * Two divergences between the two runners are deliberate and easy to erase by
 * copying one onto the other (ADR §1, §2):
 *
 * - **The absent-script path is silent on the teardown side** and rides the
 *   `project_setup` event on the setup side. FR-4 promises a non-adopting
 *   project byte-identical log output, so teardown emits no line at all when
 *   `bin/teardown` is absent; the setup side reports `no-script` on the event
 *   spine and never writes a raw skip line
 *   (adr-2026-08-26-setup-once-per-worktree-marker decision 3).
 * - **Only teardown is time-bound**, via `execa`'s `timeout` (default 120s,
 *   overridable by `teardown_timeout_seconds`). There is deliberately no way
 *   to disable the bound — an unbounded project script sits in the daemon's
 *   critical path, which is the failure the ADR exists to prevent.
 *
 * `runProjectTeardown` is structurally contained (ADR §4): every failure mode
 * — non-zero exit, timeout, spawn error, missing execute permission — is
 * caught inside it and converted to a log entry. Its return type carries no
 * error and it never throws, so each of its three call sites invokes it as a
 * plain statement with no `try`/`catch` and still reaches removal on every
 * branch. Preserve that property when editing: moving a throw out of the
 * runner silently breaks all three callers at once.
 */
import { execa } from 'execa';
import {
  access,
  readFile,
  writeFile,
  mkdir,
  chmod,
  constants,
  rename,
  rm,
  stat,
  lstat,
  realpath,
  readdir,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  PRE_COMMIT_HOOK,
  buildPreCommitHook,
  PREPARE_COMMIT_MSG_HOOK,
  COMMIT_MSG_HOOK,
  REFERENCE_TRANSACTION_HOOK,
  PRE_PUSH_HOOK,
  RUNTIME_PATH_GUARD,
} from './git-hook-assets.js';
import { writeGitGuard } from './git-guard.js';
import { PRE_DISPATCH_HOOK, DOCS_GUARD_HOOK } from './session-hook-assets.js';
import { resolveTeardownTimeoutSeconds } from './resolved-config.js';
import { resolveDispatchStartTimeoutSeconds } from './resolved-config.js';
import type { ConductorEventEmitter } from './conductor-event-emitter.js';
import type { ConductorEvent } from '../types/events.js';
import { refreshWorktreeCoAuthor } from './bot-co-author.js';
import { resolveSkillName } from './skill-names.js';
import {
  classifyRuntimeCommitGuardDestination,
  type OwnedRuntimeCommitGuardInstallation,
  type RuntimeCommitGuardActivation,
  type RuntimeCommitGuardHooksPath,
  type RuntimeCommitGuardScope,
} from './runtime-commit-guard.js';

/** Conventional, project-supplied setup entrypoint run before a feature build. */
export const SETUP_SCRIPT = join('bin', 'setup');

const SETUP_MARKER_VERSION = 1;
const SETUP_MARKER_PATH = join('.daemon', 'setup-ok.json');

export interface SetupMarker {
  version: typeof SETUP_MARKER_VERSION;
  setupScriptHash: string;
  baseSha: string;
  /**
   * The worktree's own HEAD when setup succeeded — provenance only
   * (adr-2026-08-26-setup-once-per-worktree-marker, decision 1). It is
   * deliberately NOT `baseSha`: the base is the resolved identity the gate
   * compares, while HEAD carries the task commits the build has made on top of
   * it, so the pair answers "prepared against which base, at which commit".
   * Never read by `setupDecision`, and never used as a timing source.
   */
  preparedAtCommit: string;
}

/**
 * Resolve the commit the worktree is actually being prepared at (its HEAD).
 *
 * Null when HEAD cannot be resolved (not a repository, unborn branch, git
 * unavailable). The caller then declines to write the marker, which fails
 * closed toward re-running setup on the next dispatch — the marker is only ever
 * an assertion that a *known* code state was provisioned.
 */
async function resolvePreparedAtCommit(worktreePath: string): Promise<string | null> {
  try {
    const { stdout } = await execa('git', ['-C', worktreePath, 'rev-parse', 'HEAD']);
    const sha = stdout.trim();
    return sha.length > 0 ? sha : null;
  } catch {
    return null;
  }
}

/** Return a content-and-mode fingerprint for the project setup script. */
export async function hashSetupScript(worktreePath: string): Promise<string | null> {
  try {
    const script = join(worktreePath, SETUP_SCRIPT);
    const [contents, metadata] = await Promise.all([readFile(script), stat(script)]);
    return createHash('sha256')
      .update(contents)
      .update(String(metadata.mode & 0o777))
      .digest('hex');
  } catch {
    return null;
  }
}

/** Read a valid success marker, treating every malformed shape as absent. */
export async function readSetupMarker(worktreePath: string): Promise<SetupMarker | null> {
  try {
    const raw = await readFile(join(worktreePath, SETUP_MARKER_PATH), 'utf-8');
    const value: unknown = JSON.parse(raw);
    if (
      !value ||
      typeof value !== 'object' ||
      (value as { version?: unknown }).version !== SETUP_MARKER_VERSION ||
      typeof (value as { setupScriptHash?: unknown }).setupScriptHash !== 'string' ||
      typeof (value as { baseSha?: unknown }).baseSha !== 'string' ||
      typeof (value as { preparedAtCommit?: unknown }).preparedAtCommit !== 'string'
    )
      return null;
    return value as SetupMarker;
  } catch {
    return null;
  }
}

/** Atomically persist a marker only after a successful project setup. */
export async function writeSetupMarker(worktreePath: string, marker: SetupMarker): Promise<void> {
  const path = join(worktreePath, SETUP_MARKER_PATH);
  const tempPath = `${path}.tmp-${process.pid}-${Date.now()}`;
  await mkdir(join(worktreePath, '.daemon'), { recursive: true });
  await writeFile(tempPath, `${JSON.stringify(marker)}\n`, 'utf-8');
  await rename(tempPath, path);
}

/** Conventional, project-supplied teardown entrypoint run before worktree removal. */
export const TEARDOWN_SCRIPT = join('bin', 'teardown');
export const DISPATCH_START_SCRIPT = join('bin', 'dispatch-start');

/**
 * Skills declaring `operator_only: true` in their SKILL.md frontmatter.
 *
 * These exist for an operator debugging the harness from the outside; loading
 * one inside a dispatched step is a category error (a step that triages itself
 * reads its own in-flight state as evidence of failure). `bin/install` symlinks
 * every skill to user scope, so a step session would otherwise see them — the
 * suppression has to happen per-worktree, at dispatch, which is what
 * `wireSessionHookSettings` does via `skillOverrides`.
 *
 * Kept as an engine constant rather than parsed from frontmatter at dispatch
 * time: the engine has no reliable handle on the harness checkout from inside a
 * consumer's worktree. `test/test_harness_integrity.sh` asserts this list and
 * the frontmatter agree in both directions, so drift fails the build rather
 * than silently un-suppressing a skill.
 */
export const OPERATOR_ONLY_SKILLS: readonly string[] = ['daemon-triage', 'stack-land'];

/**
 * Thrown when `bin/setup` fails to run or exits non-zero. Carries the tail of
 * the script's output (last 50 lines) for triage.
 */
export class SetupFailureError extends Error {
  outputTail: string;

  constructor(message: string, outputTail: string) {
    super(message);
    this.name = 'SetupFailureError';
    this.outputTail = outputTail;
  }
}

/**
 * The env var the daemon writes into each worktree's `.env` to carry that
 * worktree's identity. Projects translate it into whatever per-worktree
 * resource naming they need (database name, redis namespace, …) in their own
 * config / `bin/setup`. Keeping it generic is what keeps the daemon
 * stack-agnostic.
 */
export const NAMESPACE_VAR = 'WORKTREE_NAMESPACE';

export interface SessionHookRepairOutcome {
  repaired: string[];
  failed: Array<{ file: string; error: string }>;
}

/**
 * Make a freshly-created feature worktree ready to build, before the conductor's
 * gate loop runs in it.
 *
 * Two responsibilities, both the *daemon's* (worktree creation is the daemon's
 * job, so the namespacing that flows from it is too):
 *
 *  1. **Write the namespace.** Set `WORKTREE_NAMESPACE=<worktree>` in the
 *     worktree's `.env` (idempotent). This is the single place per-worktree
 *     identity is established; the project's normal config consumes it (e.g.
 *     `database.yml` builds `app_<env>_<namespace>`), so concurrent worktrees
 *     never collide on one shared database.
 *  2. **Run the project's setup.** Execute the conventional `bin/setup` in the
 *     worktree with `CI=true` (so setup scripts skip interactive steps like
 *     starting a dev server) and `WORKTREE_NAMESPACE` exported. No `bin/setup`
 *     → no-op: the daemon stays infra-agnostic for projects that need nothing.
 *
 * Reusing the standard `bin/setup` (rather than a bespoke daemon-only script)
 * means the daemon runs exactly what a human / CI runs — `db:prepare` already
 * creates the namespaced database, dependencies install the same way, and there
 * is no second setup path to drift.
 *
 * Failure discipline: a non-zero exit from `bin/setup` throws. The caller
 * (`makeRunFeature`) catches it, keeps the worktree, and reports the feature as
 * errored — never building against a half-prepared environment.
 *
 * @param worktreePath Absolute path to the feature worktree.
 * @param log Optional progress sink (daemon log).
 * @param opts.verbose When true, echo `bin/setup`'s full output line-by-line
 *   into the log. Default (false) logs a one-line summary instead — a
 *   successful setup's output is dependency-manager chatter, and it dominated
 *   the daemon log (55% of lines) at no diagnostic value. Failures are
 *   unaffected: `SetupFailureError` still carries a 50-line output tail.
 * @param opts.dispatchStart Opt in to the per-dispatch lifecycle hook. This is
 *   restricted to daemon dispatch and setup-triage preparation by
 *   adr-2026-08-26 decision 7; resolve worktrees retain preparation without it.
 * @param opts.dispatchStartTimeoutSeconds Paired with `dispatchStart` and read
 *   only when it is true, so resolve worktrees cannot acquire hook behavior.
 */
export async function prepareWorktree(
  worktreePath: string,
  log?: (msg: string) => void,
  opts?: {
    verbose?: boolean;
    baseSha?: string;
    force?: boolean;
    events?: ConductorEventEmitter;
    dispatchStart?: boolean;
    dispatchStartTimeoutSeconds?: number;
    /** Harness tree whose frontmatter names are visible to this dispatched session. */
    skillNameRoot?: string | null;
  },
): Promise<void> {
  const namespace = sanitizeNamespace(basename(worktreePath));
  await writeNamespaceEnv(worktreePath, namespace, log);
  // Write git hooks before setup so they exist even if setup fails
  await writeGitHooksAndWire(worktreePath, log);
  await refreshWorktreeCoAuthor(worktreePath, opts?.events, { dispatch: opts?.dispatchStart === true });
  await ensureSessionHooks(worktreePath, log, opts?.skillNameRoot);
  await excludeEngineArtifacts(worktreePath, log);
  const decision = await setupDecision(worktreePath, opts?.baseSha, opts?.force ?? false);
  // The setup decision reaches the operator as a rendered `project_setup`
  // event and nothing else. adr-2026-08-26 decision 3 forbids a parallel raw
  // log write here: two channels for one fact drift, and only the event is
  // visible to the persisted ledger every other consumer reads. The daemon log
  // line is produced by the event's render sink, so removing these writes
  // loses no operator-visible output.
  await opts?.events?.emit({ type: 'project_setup', ran: decision.ran, reason: decision.reason });
  let setupRan = false;
  if (decision.ran) {
    await rm(join(worktreePath, SETUP_MARKER_PATH), { force: true });
    setupRan = await runProjectSetup(worktreePath, namespace, log, opts?.verbose ?? false);
  }
  if (setupRan && opts?.baseSha) {
    const [setupScriptHash, preparedAtCommit] = await Promise.all([
      hashSetupScript(worktreePath),
      resolvePreparedAtCommit(worktreePath),
    ]);
    if (setupScriptHash && preparedAtCommit) {
      await writeSetupMarker(worktreePath, {
        version: SETUP_MARKER_VERSION,
        setupScriptHash,
        baseSha: opts.baseSha,
        preparedAtCommit,
      });
    } else {
      log?.(
        `setup marker not written (${setupScriptHash ? 'unresolved HEAD' : 'unreadable bin/setup'}) — setup re-runs next dispatch`,
      );
    }
  }
  if (opts?.dispatchStart) {
    await runDispatchStart(worktreePath, log, {
      verbose: opts.verbose,
      timeoutSeconds: opts.dispatchStartTimeoutSeconds,
    });
  }
}

type SetupDecision = Extract<ConductorEvent, { type: 'project_setup' }>;

/** Distinguish a missing marker from one that exists but cannot prove validity. */
async function setupMarkerExists(worktreePath: string): Promise<boolean> {
  try {
    await lstat(join(worktreePath, SETUP_MARKER_PATH));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** A present but unreadable setup path is distinct from an absent script. */
async function setupScriptExists(worktreePath: string): Promise<boolean> {
  try {
    await lstat(join(worktreePath, SETUP_SCRIPT));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

async function setupDecision(
  worktreePath: string,
  baseSha: string | undefined,
  force: boolean,
): Promise<SetupDecision> {
  if (!(await setupScriptExists(worktreePath))) {
    return { type: 'project_setup', ran: false, reason: 'no-script' };
  }
  if (force) return { type: 'project_setup', ran: true, reason: 'forced' };
  if (!baseSha) return { type: 'project_setup', ran: true, reason: 'no-marker' };
  const [marker, setupScriptHash] = await Promise.all([readSetupMarker(worktreePath), hashSetupScript(worktreePath)]);
  if (marker === null) {
    return {
      type: 'project_setup',
      ran: true,
      reason: (await setupMarkerExists(worktreePath)) ? 'marker-invalid' : 'no-marker',
    };
  }
  if (setupScriptHash === null || marker.setupScriptHash !== setupScriptHash)
    return { type: 'project_setup', ran: true, reason: 'script-changed' };
  if (marker.baseSha !== baseSha) return { type: 'project_setup', ran: true, reason: 'base-moved' };
  return { type: 'project_setup', ran: false, reason: 'marker-valid' };
}

/**
 * Ensure the engine's own provisioned artifacts (`.claude/` for the session
 * hook settings) are invisible to git via the worktree's `info/exclude`.
 * Without this, a freshly-prepared worktree reads as dirty (`?? .claude/`) to
 * any porcelain-based consumer — most critically the setup-triage tree
 * classifier, which would mis-classify a clean tree as dirty and engage
 * quarantine machinery on the engine's own bookkeeping.
 *
 * Idempotent (skips entries already present) and fail-open like its siblings:
 * an exclusion failure never blocks worktree setup.
 */
async function excludeEngineArtifacts(worktreePath: string, log?: (msg: string) => void): Promise<void> {
  try {
    const { stdout } = await execa('git', ['-C', worktreePath, 'rev-parse', '--git-path', 'info/exclude'], {
      all: true,
    });
    const rel = stdout.trim();
    const excludePath = rel.startsWith('/') ? rel : join(worktreePath, rel);

    let existing = '';
    try {
      existing = await readFile(excludePath, 'utf-8');
    } catch {
      // No exclude file yet — start fresh.
    }
    const lines = new Set(existing.split('\n').map((l) => l.trim()));
    const wanted = ['.claude/', '.daemon/'];
    const missing = wanted.filter((w) => !lines.has(w));
    if (missing.length === 0) {
      return;
    }
    await mkdir(join(excludePath, '..'), { recursive: true });
    const sep = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    await writeFile(excludePath, `${existing}${sep}${missing.join('\n')}\n`, 'utf-8');
    log?.(`git exclude: engine artifacts excluded (${missing.join(', ')})`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log?.(`git exclude: skipped (${msg})`);
  }
}

/**
 * Merge active session hook entries into the worktree's
 * `.claude/settings.local.json`, preserving
 * any unrelated
 * settings already present. `.claude/settings.local.json` is untracked, so
 * this is safe to write directly.
 *
 * Merge-preserve semantics: replace only the hook entries whose command
 * points into `.pipeline/session-hooks/` (identified by matcher + command
 * substring), leaving every other key and hook entry untouched. Re-running
 * this is idempotent — a second pass replaces the same entries rather than
 * duplicating them.
 *
 * Fail-open: logs and continues on any error, never throwing — provisioning
 * failures here must never block worktree setup.
 */
async function wireSessionHookSettings(
  worktreePath: string,
  log?: (msg: string) => void,
  skillNameRoot: string | null = null,
): Promise<{ file: string; error: string } | undefined> {
  try {
    const claudeDir = join(worktreePath, '.claude');
    await mkdir(claudeDir, { recursive: true });
    const settingsPath = join(claudeDir, 'settings.local.json');

    let settings: Record<string, unknown> = {};
    try {
      const raw = await readFile(settingsPath, 'utf-8');
      settings = JSON.parse(raw);
    } catch (parseErr) {
      // No file yet is fine — start fresh silently. A file that exists but
      // fails to parse is corrupt: back it up rather than discarding it
      // silently, then continue with a fresh, valid settings object.
      let existed = true;
      try {
        await access(settingsPath);
      } catch {
        existed = false;
      }
      if (existed) {
        const backupPath = `${settingsPath}.bak-${Date.now()}`;
        await rename(settingsPath, backupPath);
        const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
        log?.(`session hook settings: settings.local.json was corrupt/malformed (${msg}) — backed up to ${backupPath}`);
      }
      settings = {};
    }

    if (!settings.hooks || typeof settings.hooks !== 'object') {
      settings.hooks = {};
    }
    const hooks = settings.hooks as Record<string, unknown>;

    const preDispatchPath = join(worktreePath, '.pipeline', 'session-hooks', 'pre-dispatch.sh');

    // Remove retired attribution-enforcement hooks from previously prepared
    // worktrees. They became no-ops under #773 and should not keep spawning a
    // shell process for every dispatch or mutation.
    hooks.PreToolUse = removeSessionHookEntries(hooks.PreToolUse, ['mutation-gate.sh']);
    hooks.PostToolUse = removeSessionHookEntries(hooks.PostToolUse, ['post-dispatch.sh']);

    hooks.PreToolUse = replaceSessionHookEntry(hooks.PreToolUse, 'pre-dispatch.sh', {
      matcher: 'Task|Agent',
      hooks: [{ type: 'command', command: preDispatchPath }],
    });
    // Docs-guard (#788): its own independent PreToolUse entry.
    const docsGuardPath = join(worktreePath, '.pipeline', 'session-hooks', 'docs-guard.sh');
    hooks.PreToolUse = replaceSessionHookEntry(hooks.PreToolUse, 'docs-guard.sh', {
      matcher: 'Edit|Write|NotebookEdit',
      hooks: [{ type: 'command', command: docsGuardPath }],
    });

    // Operator-only skills are suppressed for this dispatched-step session.
    // Merge-preserve: only the keys this engine owns are set, so an operator's
    // own skillOverrides entries in the worktree survive untouched.
    if (OPERATOR_ONLY_SKILLS.length > 0) {
      if (!settings.skillOverrides || typeof settings.skillOverrides !== 'object') {
        settings.skillOverrides = {};
      }
      const overrides = settings.skillOverrides as Record<string, unknown>;
      for (const skill of OPERATOR_ONLY_SKILLS) {
        overrides[await resolveSkillName(skillNameRoot, skill)] = 'off';
      }
    }

    await writeFile(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
    log?.('session hook settings: wired into .claude/settings.local.json');
    if (OPERATOR_ONLY_SKILLS.length > 0) {
      log?.(`operator-only skills suppressed for this session: ${OPERATOR_ONLY_SKILLS.join(', ')}`);
    }
    return undefined;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log?.(`session hook settings: skipped (${msg})`);
    return { file: '.claude/settings.local.json', error: msg };
  }
}

/**
 * Return a copy of `existing` (a hooks array, or anything else on a fresh /
 * malformed file) with any entry that has the *same matcher* AND a command
 * containing `marker` removed, then `entry` appended. Matching on matcher +
 * marker together (not marker alone) keeps independently matched engine
 * entries isolated. Non-matching entries (e.g. an operator's own
 * hooks, or another engine entry with a different matcher) are preserved
 * untouched.
 */
function replaceSessionHookEntry(
  existing: unknown,
  marker: string,
  entry: Record<string, unknown>,
): Record<string, unknown>[] {
  const arr = Array.isArray(existing) ? (existing as Record<string, unknown>[]) : [];
  const entryMatcher = (entry as { matcher?: unknown }).matcher;
  const kept = arr.filter((e) => {
    const eMatcher = (e as { matcher?: unknown }).matcher;
    if (eMatcher !== entryMatcher) return true;
    const entryHooks = (e as { hooks?: Array<{ command?: string }> }).hooks;
    return !entryHooks?.some((h) => typeof h.command === 'string' && h.command.includes(marker));
  });
  kept.push(entry);
  return kept;
}

function removeSessionHookEntries(existing: unknown, markers: string[]): Record<string, unknown>[] {
  const arr = Array.isArray(existing) ? (existing as Record<string, unknown>[]) : [];
  return arr.filter((entry) => {
    const entryHooks = (entry as { hooks?: Array<{ command?: string }> }).hooks;
    return !entryHooks?.some(
      (hook) => typeof hook.command === 'string' && markers.some((marker) => hook.command!.includes(marker)),
    );
  });
}

/**
 * Write the active session hook scripts to .pipeline/session-hooks/ and make
 * them executable. Retired no-op hook assets are removed from old worktrees.
 * Fail-open: logs and continues on any error, never throwing — provisioning
 * failures here must never block worktree setup.
 */
async function writeSessionHooks(worktreePath: string, log?: (msg: string) => void): Promise<SessionHookRepairOutcome> {
  const assets = [
    ['pre-dispatch.sh', PRE_DISPATCH_HOOK],
    ['docs-guard.sh', DOCS_GUARD_HOOK],
  ] as const;
  const outcome: SessionHookRepairOutcome = { repaired: [], failed: [] };
  const hooksDir = join(worktreePath, '.pipeline', 'session-hooks');

  try {
    await mkdir(hooksDir, { recursive: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log?.(`session hooks: skipped (${msg})`);
    return {
      repaired: [],
      failed: assets.map(([file]) => ({ file, error: msg })),
    };
  }

  for (const retired of ['post-dispatch.sh', 'mutation-gate.sh']) {
    try {
      await rm(join(hooksDir, retired), { force: true });
    } catch (err) {
      outcome.failed.push({
        file: retired,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  for (const [file, content] of assets) {
    const path = join(hooksDir, file);
    try {
      const repaired = await sessionHookNeedsRepair(path, content);
      if (repaired) {
        await writeFile(path, content, 'utf-8');
        await chmod(path, 0o755);
        outcome.repaired.push(file);
      }
    } catch (err) {
      outcome.failed.push({
        file,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (outcome.failed.length > 0) {
    log?.(`session hooks: skipped (${outcome.failed.map(({ error }) => error).join('; ')})`);
  } else {
    log?.('session hooks: written to .pipeline/session-hooks/');
  }
  return outcome;
}

async function sessionHookNeedsRepair(path: string, expectedContent: string): Promise<boolean> {
  try {
    const [content, metadata] = await Promise.all([readFile(path, 'utf-8'), stat(path)]);
    return content !== expectedContent || (metadata.mode & 0o777) !== 0o755;
  } catch {
    return true;
  }
}

/**
 * Re-provision the session-hook scripts and their settings wiring without
 * allowing a provisioning error to block the caller. The outcome identifies
 * scripts that changed and every file that could not be restored.
 */
export async function ensureSessionHooks(
  worktreeRoot: string,
  log?: (msg: string) => void,
  skillNameRoot: string | null = null,
): Promise<SessionHookRepairOutcome> {
  const scripts = await writeSessionHooks(worktreeRoot, log);
  const settingsFailure = await wireSessionHookSettings(worktreeRoot, log, skillNameRoot);
  return {
    repaired: scripts.repaired,
    failed: settingsFailure ? [...scripts.failed, settingsFailure] : scripts.failed,
  };
}

/**
 * Attribution hooks fail open, while the preventive pre-commit control fails
 * closed: a worktree without it must never enter BUILD/SHIP.
 */
export async function writeGitHooksAndWire(
  worktreePath: string,
  log?: (msg: string) => void,
  options: { launcher?: string } = {},
): Promise<void> {
  // Some unit-level setup tests exercise the project-script boundary in a
  // plain temporary directory rather than a Git worktree. There is no commit
  // surface to protect in that shape, so leave the historical no-op intact.
  // A present but inaccessible .git is different: it claims to be a checkout
  // but cannot receive the preventive hook, so fail closed before BUILD/SHIP.
  try {
    await lstat(join(worktreePath, '.git'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`preventive git hook installation failed: unable to inspect .git metadata: ${msg}`);
  }
  try {
    await stat(join(worktreePath, '.git'));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`preventive git hook installation failed: unable to access .git metadata: ${msg}`);
  }
  try {
    await writeGitHooks(worktreePath, log, options);
    await wireGitHooks(worktreePath, log);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`preventive git hook installation failed: ${msg}`);
  }
}

/**
 * Write attribution and preventive hook scripts to .pipeline/git-hooks/.
 */
async function writeGitHooks(
  worktreePath: string,
  log?: (msg: string) => void,
  options: { launcher?: string } = {},
): Promise<void> {
  const hooksDir = join(worktreePath, '.pipeline', 'git-hooks');
  await mkdir(hooksDir, { recursive: true });
  await writeFile(join(hooksDir, RUNTIME_GUARD_OWNERSHIP_MARKER), 'prepared\n', 'utf-8');

  const preCommitPath = join(hooksDir, 'pre-commit');
  await writeFile(
    preCommitPath,
    options.launcher === undefined ? PRE_COMMIT_HOOK : buildPreCommitHook(options.launcher),
    'utf-8',
  );
  await chmod(preCommitPath, 0o755);

  const prepareCommitMsgPath = join(hooksDir, 'prepare-commit-msg');
  await writeFile(prepareCommitMsgPath, PREPARE_COMMIT_MSG_HOOK, 'utf-8');
  await chmod(prepareCommitMsgPath, 0o755);

  const commitMsgPath = join(hooksDir, 'commit-msg');
  await writeFile(commitMsgPath, COMMIT_MSG_HOOK, 'utf-8');
  await chmod(commitMsgPath, 0o755);

  const referenceTransactionPath = join(hooksDir, 'reference-transaction');
  await writeFile(referenceTransactionPath, REFERENCE_TRANSACTION_HOOK, 'utf-8');
  await chmod(referenceTransactionPath, 0o755);

  const prePushPath = join(hooksDir, 'pre-push');
  await writeFile(prePushPath, PRE_PUSH_HOOK, 'utf-8');
  await chmod(prePushPath, 0o755);

  await writeGitGuard(worktreePath);

  log?.('git hooks: written to .pipeline/git-hooks/');
}

/**
 * Wire the git hooks via git config: set extensions.worktreeConfig and core.hooksPath
 * to use the worktree-scoped .pipeline/git-hooks/ directory.
 *
 * Note: extensions.worktreeConfig must be enabled in the shared repository config
 * before we can use --worktree flag to set worktree-scoped configs.
 */
async function wireGitHooks(worktreePath: string, log?: (msg: string) => void): Promise<void> {
  try {
    // Check if we have write access to the worktree's .git before attempting config changes.
    // This allows us to fail-open gracefully if .git is inaccessible or read-only.
    const worktreeGit = join(worktreePath, '.git');
    try {
      await access(worktreeGit, constants.W_OK);
    } catch {
      throw new Error(`no write access to git: ${worktreeGit}`);
    }

    // Enable extensions.worktreeConfig in the shared repository config.
    // This must be done once, not per worktree, before --worktree flags work.
    try {
      // Set it without --worktree to enable it in the shared (local) config
      await execa('git', ['-C', worktreePath, 'config', 'extensions.worktreeConfig', 'true'], { all: true });
    } catch {
      // If this fails, it might already be set or the repo might not support it.
      // We'll continue and ensure the worktree-scoped config is also set.
    }

    // Set extensions.worktreeConfig in the worktree-scoped config (redundant safety measure)
    await execa('git', ['-C', worktreePath, 'config', '--worktree', 'extensions.worktreeConfig', 'true'], {
      all: true,
    });

    // Set core.hooksPath to the absolute path of the hooks directory (worktree-scoped only)
    const hooksPath = join(worktreePath, '.pipeline', 'git-hooks');
    await execa('git', ['-C', worktreePath, 'config', '--worktree', 'core.hooksPath', hooksPath], { all: true });

    log?.('git hooks: wired via core.hooksPath');
  } catch (err) {
    // Re-throw so the caller (writeGitHooksAndWire) can catch and log fail-open
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`git config failed: ${msg}`);
  }
}

const RUNTIME_GUARD_INSTALL_DIRECTORY = join('ai-conductor', 'runtime-commit-guard');
const RUNTIME_GUARD_OWNERSHIP_MARKER = '.owned-by-ai-conductor-runtime-guard';
const RUNTIME_GUARD_HOOK_NAMES = [
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'post-rewrite',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'post-index-change',
  'pre-push',
  'pre-receive',
  'update',
  'proc-receive',
  'post-receive',
  'post-update',
  'reference-transaction',
  'push-to-checkout',
  'pre-auto-gc',
  'sendemail-validate',
  'fsmonitor-watchman',
  'p4-changelist',
  'p4-prepare-changelist',
  'p4-post-changelist',
  'p4-pre-submit',
] as const;

interface RuntimeGuardChangedConfig {
  readonly checkout: string;
  readonly scope: 'local' | 'worktree';
  readonly before: string | null;
  readonly after: string;
}

interface RuntimeGuardChangedAsset {
  readonly root: string;
  readonly path: string;
  readonly before: { readonly contents: Buffer; readonly mode: number } | undefined;
  readonly after: { readonly contents: Buffer; readonly mode: number };
}

// stat.mode also carries setuid, setgid, and sticky bits.  Reversible asset
// replacement must retain them: a rollback is not allowed to silently weaken
// or alter the permissions that existed before registration started.
const RUNTIME_GUARD_PERMISSION_MODE_MASK = 0o7777;

async function runtimeGuardGit(checkout: string, args: string[]): Promise<string> {
  const result = await execa('git', ['-C', checkout, ...args], { all: true });
  return result.stdout.trim();
}

async function runtimeGuardGitOptional(checkout: string, args: string[]): Promise<string | null> {
  const result = await execa('git', ['-C', checkout, ...args], { all: true, reject: false });
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

async function rejectRuntimeGuardSymlinkPath(root: string, path: string): Promise<void> {
  const trustedRoot = resolve(root);
  const target = resolve(path);
  const contained = relative(trustedRoot, target);
  if (contained === '..' || contained.startsWith(`..${sep}`) || isAbsolute(contained))
    throw new Error(`runtime guard target ${target} is outside trusted root ${trustedRoot}`);

  let cursor = trustedRoot;
  for (const component of contained.split(sep).filter(Boolean)) {
    cursor = join(cursor, component);
    try {
      const entry = await lstat(cursor);
      if (entry.isSymbolicLink())
        throw new Error(`unsafe symlink at ${cursor}; remove the link and retry registration`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function runtimeGuardStorageFailure(path: string, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(
    `runtime guard storage failure at ${path}: ${detail}; restore write permission or free space, then rerun registration`,
  );
}

async function runtimeGuardAssetSnapshot(path: string): Promise<RuntimeGuardChangedAsset['before']> {
  try {
    const [contents, entry] = await Promise.all([readFile(path), stat(path)]);
    return { contents, mode: entry.mode & RUNTIME_GUARD_PERMISSION_MODE_MASK };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw runtimeGuardStorageFailure(path, error);
  }
}

async function rejectRuntimeGuardSymlinkTarget(root: string, path: string): Promise<void> {
  await rejectRuntimeGuardSymlinkPath(root, path);
}

async function atomicRuntimeGuardWrite(
  root: string,
  path: string,
  contents: string | Uint8Array,
  mode: number,
): Promise<void> {
  try {
    await rejectRuntimeGuardSymlinkTarget(root, path);
    await mkdir(dirname(path), { recursive: true });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('unsafe symlink')) throw error;
    throw runtimeGuardStorageFailure(path, error);
  }
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  let replaced = false;
  try {
    await rejectRuntimeGuardSymlinkTarget(root, temporary);
    await writeFile(temporary, contents, { mode });
    await chmod(temporary, mode);
    await rename(temporary, path);
    replaced = true;
  } catch (error) {
    throw runtimeGuardStorageFailure(path, error);
  } finally {
    if (!replaced) {
      await rejectRuntimeGuardSymlinkPath(root, temporary);
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }
}

function runtimeGuardWrapper(hookName: string): string {
  const beforeGuard = hookName === 'pre-commit' || hookName === 'prepare-commit-msg';
  const afterGuard = beforeGuard || hookName === 'commit-msg';
  const guard = [
    '# Engine bookkeeping is intentionally outside the preventive gate.',
    'if [[ "${CONDUCT_ENGINE_COMMIT:-}" != "1" ]]; then',
    `  ( ${RUNTIME_PATH_GUARD} )`,
    'fi',
  ].join('\n');
  return [
    '#!/usr/bin/env bash',
    'set -e',
    'WRAPPER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"',
    'ORIGINAL_HOOKS_PATH="$(cat "$WRAPPER_DIR/../original-hooks-path")"',
    `HOOK_NAME=${JSON.stringify(hookName)}`,
    beforeGuard ? guard : '',
    'ORIGINAL_HOOK="$ORIGINAL_HOOKS_PATH/$HOOK_NAME"',
    'if [[ -n "$ORIGINAL_HOOKS_PATH" && -x "$ORIGINAL_HOOK" ]]; then',
    '  "$ORIGINAL_HOOK" "$@"',
    'fi',
    afterGuard ? guard : '',
    'exit 0',
    '',
  ]
    .filter(Boolean)
    .join('\n');
}

async function replaceRuntimeGuardAsset(
  root: string,
  path: string,
  contents: string | Uint8Array,
  mode: number,
  assets: RuntimeGuardChangedAsset[],
): Promise<void> {
  await rejectRuntimeGuardSymlinkTarget(root, path);
  const before = await runtimeGuardAssetSnapshot(path);
  await atomicRuntimeGuardWrite(root, path, contents, mode);
  assets.push({ root, path, before, after: { contents: Buffer.from(contents), mode } });
}

async function writeRuntimeGuardWrapperSet(
  trustedRoot: string,
  root: string,
  originalHooksPath: string,
  assets: RuntimeGuardChangedAsset[],
): Promise<void> {
  const hooks = join(root, 'hooks');
  await Promise.all([
    rejectRuntimeGuardSymlinkTarget(trustedRoot, join(root, 'original-hooks-path')),
    ...RUNTIME_GUARD_HOOK_NAMES.map((name) => rejectRuntimeGuardSymlinkTarget(trustedRoot, join(hooks, name))),
  ]);
  try {
    await mkdir(hooks, { recursive: true });
  } catch (error) {
    throw runtimeGuardStorageFailure(hooks, error);
  }
  await replaceRuntimeGuardAsset(
    trustedRoot,
    join(root, 'original-hooks-path'),
    `${originalHooksPath}\n`,
    0o600,
    assets,
  );
  // Deliberately sequential: a failed replacement has an unambiguous reverse-order recovery.
  for (const name of RUNTIME_GUARD_HOOK_NAMES)
    await replaceRuntimeGuardAsset(trustedRoot, join(hooks, name), runtimeGuardWrapper(name), 0o755, assets);
}

function runtimeGuardWorktreeInstallRoot(installRoot: string, checkout: string): string {
  const id = createHash('sha256').update(checkout).digest('hex').slice(0, 20);
  return join(installRoot, 'worktrees', id);
}

async function runtimeGuardWorktrees(checkout: string): Promise<string[]> {
  const output = await runtimeGuardGit(checkout, ['worktree', 'list', '--porcelain', '-z']);
  return output
    .split('\0')
    .map((record) => record.split('\n').find((line) => line.startsWith('worktree ')))
    .filter((line): line is string => line !== undefined)
    .map((line) => line.slice('worktree '.length));
}

async function restoreRuntimeGuardConfig(change: RuntimeGuardChangedConfig): Promise<void> {
  const current = await runtimeGuardGitOptional(change.checkout, [
    'config',
    `--${change.scope}`,
    '--get',
    'core.hooksPath',
  ]);
  if (current !== change.after) return;
  if (change.before === null) {
    const result = await execa(
      'git',
      ['-C', change.checkout, 'config', `--${change.scope}`, '--unset-all', 'core.hooksPath'],
      {
        reject: false,
      },
    );
    if (result.exitCode !== 0)
      throw new Error(`could not remove runtime guard hook setting at ${change.checkout}: ${result.stderr.trim()}`);
  } else {
    await runtimeGuardGit(change.checkout, ['config', `--${change.scope}`, 'core.hooksPath', change.before]);
  }
}

async function observedRuntimeGuardHooksPath(
  checkout: string,
  scope?: 'local' | 'worktree' | 'global' | 'system',
): Promise<RuntimeCommitGuardHooksPath> {
  const scoped = scope === undefined ? [] : [`--${scope}`];
  const value = await runtimeGuardGitOptional(checkout, ['config', ...scoped, '--get', 'core.hooksPath']);
  if (value === null) return { kind: 'unset' };
  // Let Git expand `~/` and `~user/`; a shell wrapper cannot safely reproduce
  // either expansion from a variable.
  const resolvedValue = await runtimeGuardGitOptional(checkout, [
    'config',
    ...scoped,
    '--type=path',
    '--get',
    'core.hooksPath',
  ]);
  return { kind: 'configured', value, resolvedValue: resolvedValue ?? value };
}

async function observedInheritedRuntimeGuardHooksPath(checkout: string): Promise<RuntimeCommitGuardHooksPath> {
  for (const scope of ['local', 'global', 'system'] as const) {
    const hooksPath = await observedRuntimeGuardHooksPath(checkout, scope);
    if (hooksPath.kind === 'configured') return hooksPath;
  }
  return { kind: 'unset' };
}

function sameRuntimeGuardPath(checkout: string, left: string, right: string): boolean {
  return left === right || (left !== '' && right !== '' && resolve(checkout, left) === resolve(checkout, right));
}

async function acquireRuntimeGuardActivationLock(commonGitDir: string, installRoot: string): Promise<string> {
  const lock = join(installRoot, 'activation.lock');
  try {
    await rejectRuntimeGuardSymlinkPath(commonGitDir, lock);
    await mkdir(installRoot, { recursive: true });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('unsafe symlink')) throw error;
    throw runtimeGuardStorageFailure(installRoot, error);
  }
  try {
    await mkdir(lock);
    return lock;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw runtimeGuardStorageFailure(lock, error);
    try {
      const ageMs = Date.now() - (await stat(lock)).mtimeMs;
      if (ageMs <= 5 * 60_000)
        throw new Error('activation already in progress at ' + lock + '; wait for it to finish and retry');
      await rejectRuntimeGuardSymlinkPath(commonGitDir, lock);
      await rm(lock, { recursive: true });
      await mkdir(lock);
      return lock;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('activation already in progress')) throw error;
      throw new Error(runtimeGuardStorageFailure(lock, error).message);
    }
  }
}

async function claimRuntimeGuardInstallation(commonGitDir: string, installRoot: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(installRoot);
  } catch (error) {
    throw runtimeGuardStorageFailure(installRoot, error);
  }
  const ownsInstallation = entries.includes(RUNTIME_GUARD_OWNERSHIP_MARKER);
  const foreignEntries = entries.filter(
    (entry) => entry !== RUNTIME_GUARD_OWNERSHIP_MARKER && entry !== 'activation.lock',
  );
  if (!ownsInstallation && foreignEntries.length > 0) {
    throw new Error(
      'unowned collision at ' +
        installRoot +
        '; remove or relocate ' +
        foreignEntries[0] +
        ' before retrying registration',
    );
  }
  await atomicRuntimeGuardWrite(commonGitDir, join(installRoot, RUNTIME_GUARD_OWNERSHIP_MARKER), 'owned\n', 0o600);
}

async function rememberedRuntimeGuardDelegate(root: string, hooks: string, message: string): Promise<string> {
  try {
    return (await readFile(join(root, 'original-hooks-path'), 'utf8')).trimEnd();
  } catch {
    throw new Error(message + ' at ' + hooks + ' is missing its original destination; restore it before retrying');
  }
}

async function ownedRuntimeGuardInstallation(
  root: string,
  kind: 'ordinary' | 'prepared',
  ownershipRoot = root,
): Promise<OwnedRuntimeCommitGuardInstallation | undefined> {
  try {
    await readFile(join(ownershipRoot, RUNTIME_GUARD_OWNERSHIP_MARKER), 'utf8');
    const originalHooksPath =
      kind === 'ordinary'
        ? await rememberedRuntimeGuardDelegate(root, join(root, 'hooks'), 'owned hook configuration')
        : null;
    return { hooksPath: join(root, 'hooks'), kind, originalHooksPath };
  } catch {
    return undefined;
  }
}

async function ownedPreparedRuntimeGuardInstallation(
  checkout: string,
  effectiveHooksPath: string,
): Promise<OwnedRuntimeCommitGuardInstallation | undefined> {
  if (effectiveHooksPath === '') return undefined;
  const hooksPath = resolve(checkout, effectiveHooksPath);
  try {
    await readFile(join(hooksPath, RUNTIME_GUARD_OWNERSHIP_MARKER), 'utf8');
    return { hooksPath, kind: 'prepared', originalHooksPath: null };
  } catch {
    return undefined;
  }
}

async function canonicalRuntimeGuardPath(checkout: string, path: string): Promise<string> {
  const absolute = resolve(checkout, path);
  try {
    return await realpath(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const suffix: string[] = [];
  let cursor = absolute;
  while (true) {
    try {
      return join(await realpath(cursor), ...suffix.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(cursor);
      if (parent === cursor) return absolute;
      suffix.push(basename(cursor));
      cursor = parent;
    }
  }
}

async function rejectRuntimeGuardRecursiveDelegate(
  checkout: string,
  delegate: string,
  hooks: string,
  installRoot: string,
  message: string,
): Promise<void> {
  const resolvedDelegate = resolve(checkout, delegate);
  const [canonicalDelegate, canonicalHooks, canonicalInstallRoot] = await Promise.all([
    canonicalRuntimeGuardPath(checkout, delegate),
    canonicalRuntimeGuardPath(checkout, hooks),
    canonicalRuntimeGuardPath(checkout, installRoot),
  ]);
  if (
    resolvedDelegate === resolve(hooks) ||
    resolvedDelegate.startsWith(resolve(installRoot) + '/') ||
    canonicalDelegate === canonicalHooks ||
    canonicalDelegate.startsWith(canonicalInstallRoot + '/')
  ) {
    throw new Error(message + ' ' + delegate + '; restore an external project hook path before retrying');
  }
}

async function refreshPreparedRuntimeGuardHooks(checkout: string, assets: RuntimeGuardChangedAsset[]): Promise<void> {
  const hooks = join(checkout, '.pipeline', 'git-hooks');
  // Registration owns only these already-managed commit hooks. Full preparation
  // retains writeGitHooksAndWire and its wider protection surface.
  await Promise.all(
    ['pre-commit', 'prepare-commit-msg', 'commit-msg'].map((name) =>
      rejectRuntimeGuardSymlinkTarget(checkout, join(hooks, name)),
    ),
  );
  await replaceRuntimeGuardAsset(checkout, join(hooks, 'pre-commit'), PRE_COMMIT_HOOK, 0o755, assets);
  await replaceRuntimeGuardAsset(checkout, join(hooks, 'prepare-commit-msg'), PREPARE_COMMIT_MSG_HOOK, 0o755, assets);
  await replaceRuntimeGuardAsset(checkout, join(hooks, 'commit-msg'), COMMIT_MSG_HOOK, 0o755, assets);
}

async function reconcileRuntimeGuardCheckout(
  checkout: string,
  commonGitDir: string,
  installRoot: string,
  changes: RuntimeGuardChangedConfig[],
  assets: RuntimeGuardChangedAsset[],
): Promise<string> {
  const scopedEffective = await runtimeGuardGitOptional(checkout, [
    'config',
    '--show-scope',
    '--get',
    'core.hooksPath',
  ]);
  const scope: RuntimeCommitGuardScope = scopedEffective?.startsWith('worktree\t') ? 'worktree' : 'inherited';
  const configured = await runtimeGuardGitOptional(checkout, [
    'config',
    `--${scope === 'worktree' ? 'worktree' : 'local'}`,
    '--get',
    'core.hooksPath',
  ]);
  const hooksPath = await observedRuntimeGuardHooksPath(checkout);
  const effective =
    hooksPath.kind === 'unset'
      ? join(commonGitDir, 'hooks')
      : hooksPath.value === ''
        ? ''
        : resolve(checkout, hooksPath.resolvedValue);
  const worktreeRoot = runtimeGuardWorktreeInstallRoot(installRoot, checkout);
  const ordinaryInstallations = await Promise.all([
    ownedRuntimeGuardInstallation(installRoot, 'ordinary').then((installation) => [installation, installRoot] as const),
    ownedRuntimeGuardInstallation(worktreeRoot, 'ordinary', installRoot).then(
      (installation) => [installation, worktreeRoot] as const,
    ),
  ]);
  const preparedInstallation = await ownedPreparedRuntimeGuardInstallation(checkout, effective);
  const ownedInstallation =
    preparedInstallation ??
    ordinaryInstallations.find(
      ([installation]) =>
        installation !== undefined && sameRuntimeGuardPath(checkout, installation.hooksPath, effective),
    )?.[0];
  const destination = classifyRuntimeCommitGuardDestination({
    commonGitDir,
    explicitScope: scope,
    hooksPath,
    worktree: {
      checkoutRoot: checkout,
      gitDir: await runtimeGuardGit(checkout, ['rev-parse', '--path-format=absolute', '--git-dir']),
    },
    ownedInstallation,
  });
  if (destination.kind === 'prepared') {
    await refreshPreparedRuntimeGuardHooks(checkout, assets);
    return destination.hooksPath;
  }

  const root =
    ordinaryInstallations.find(
      ([installation]) =>
        installation !== undefined && sameRuntimeGuardPath(checkout, installation.hooksPath, effective),
    )?.[1] ?? (scope === 'worktree' ? worktreeRoot : installRoot);
  const hooks = join(root, 'hooks');
  const delegate = destination.originalHooksPath ?? '';
  if (delegate !== '')
    await rejectRuntimeGuardRecursiveDelegate(checkout, delegate, hooks, installRoot, 'recursive hook destination');
  await writeRuntimeGuardWrapperSet(commonGitDir, root, delegate, assets);
  if (effective !== hooks) {
    const configScope = scope === 'worktree' ? 'worktree' : 'local';
    await runtimeGuardGit(checkout, ['config', `--${configScope}`, 'core.hooksPath', hooks]);
    changes.push({ checkout, scope: configScope, before: configured, after: hooks });
  }
  return hooks;
}

async function reconcileRuntimeGuardPrimaryHooks(
  checkout: string,
  commonGitDir: string,
  installRoot: string,
  changes: RuntimeGuardChangedConfig[],
  assets: RuntimeGuardChangedAsset[],
): Promise<string> {
  return reconcileRuntimeGuardCheckout(checkout, commonGitDir, installRoot, changes, assets);
}

/*
 * Kept as a named boundary while the primary and linked paths share the same
 * classifier-backed reconciliation. This makes the primary's worktree scope
 * observable and rollbackable instead of silently treating it as local.
 */
async function reconcileRuntimeGuardLinkedHooks(
  checkout: string,
  commonGitDir: string,
  installRoot: string,
  changes: RuntimeGuardChangedConfig[],
  assets: RuntimeGuardChangedAsset[],
): Promise<string> {
  return reconcileRuntimeGuardCheckout(checkout, commonGitDir, installRoot, changes, assets);
}

/**
 * A primary worktree override must not leave future linked worktrees outside
 * the guard.  Install an inherited (local) default as well; existing
 * worktree-scoped delegates continue to take precedence over it.
 */
async function reconcileRuntimeGuardFutureLinkedHooks(
  checkout: string,
  commonGitDir: string,
  installRoot: string,
  changes: RuntimeGuardChangedConfig[],
  assets: RuntimeGuardChangedAsset[],
): Promise<string> {
  const configured = await runtimeGuardGitOptional(checkout, ['config', '--local', '--get', 'core.hooksPath']);
  const hooksPath = await observedInheritedRuntimeGuardHooksPath(checkout);
  const effective =
    hooksPath.kind === 'unset'
      ? join(commonGitDir, 'hooks')
      : hooksPath.value === ''
        ? ''
        : resolve(checkout, hooksPath.resolvedValue);
  const installation = await ownedRuntimeGuardInstallation(installRoot, 'ordinary');
  const destination = classifyRuntimeCommitGuardDestination({
    commonGitDir,
    explicitScope: 'inherited',
    hooksPath,
    worktree: {
      checkoutRoot: checkout,
      gitDir: await runtimeGuardGit(checkout, ['rev-parse', '--path-format=absolute', '--git-dir']),
    },
    ...(installation !== undefined && sameRuntimeGuardPath(checkout, installation.hooksPath, effective)
      ? { ownedInstallation: installation }
      : {}),
  });
  const hooks = join(installRoot, 'hooks');
  const delegate = destination.originalHooksPath ?? '';
  if (delegate !== '')
    await rejectRuntimeGuardRecursiveDelegate(checkout, delegate, hooks, installRoot, 'recursive hook destination');
  await writeRuntimeGuardWrapperSet(commonGitDir, installRoot, delegate, assets);
  if (!sameRuntimeGuardPath(checkout, effective, hooks)) {
    await runtimeGuardGit(checkout, ['config', '--local', 'core.hooksPath', hooks]);
    changes.push({ checkout, scope: 'local', before: configured, after: hooks });
  }
  return hooks;
}

async function rollbackRuntimeGuardActivation(
  changes: RuntimeGuardChangedConfig[],
  assets: RuntimeGuardChangedAsset[],
  release: () => Promise<void>,
): Promise<Error | undefined> {
  const failures: string[] = [];
  const unrestoredConfigurations: RuntimeGuardChangedConfig[] = [];
  for (const change of changes.slice().reverse()) {
    try {
      await restoreRuntimeGuardConfig(change);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
      unrestoredConfigurations.push(change);
    }
  }
  for (const asset of assets.slice().reverse()) {
    const stillReferencedBy = unrestoredConfigurations.find((change) => {
      const hooks = resolve(change.after);
      const installationRoot = dirname(hooks);
      const assetPath = resolve(asset.path);
      return assetPath === join(installationRoot, 'original-hooks-path') || assetPath.startsWith(hooks + sep);
    });
    if (stillReferencedBy !== undefined) {
      failures.push(
        `could not restore runtime guard asset ${asset.path}: configuration recovery still references ${stillReferencedBy.after}`,
      );
      continue;
    }
    try {
      await rejectRuntimeGuardSymlinkTarget(asset.root, asset.path);
      const current = await runtimeGuardAssetSnapshot(asset.path);
      if (current === undefined || current.mode !== asset.after.mode || !current.contents.equals(asset.after.contents))
        continue;
      if (asset.before === undefined) {
        await rejectRuntimeGuardSymlinkPath(asset.root, asset.path);
        await rm(asset.path);
      } else {
        await atomicRuntimeGuardWrite(asset.root, asset.path, asset.before.contents, asset.before.mode);
      }
    } catch (error) {
      failures.push(
        `could not restore runtime guard asset ${asset.path}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  try {
    await release();
  } catch (error) {
    failures.push(`could not release activation lock: ${error instanceof Error ? error.message : String(error)}`);
  }
  return failures.length === 0 ? undefined : new Error(`runtime guard recovery incomplete: ${failures.join('; ')}`);
}

function appendRuntimeGuardRecovery(checkout: string, error: unknown, recovery: Error | undefined): Error {
  const message = error instanceof Error ? error.message : String(error);
  return recovery === undefined
    ? new Error(
        `runtime guard activation failed at checkout ${checkout}: ${message}; earlier changes were restored. Correct the cause and rerun registration`,
      )
    : new Error(
        `runtime guard activation failed at checkout ${checkout}: ${message}; ${recovery.message}; earlier changes could not be fully restored. Inspect checkout ${checkout} and its core.hooksPath setting, correct the cause, and rerun registration`,
      );
}

/** Reconcile ordinary commit protection before registry publication. */
export async function adoptRuntimeCommitGuard(checkout: string): Promise<RuntimeCommitGuardActivation> {
  const commonGitDir = await runtimeGuardGit(checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const installRoot = join(commonGitDir, RUNTIME_GUARD_INSTALL_DIRECTORY);
  let lock: string;
  try {
    lock = await acquireRuntimeGuardActivationLock(commonGitDir, installRoot);
  } catch (error) {
    throw appendRuntimeGuardRecovery(checkout, error, undefined);
  }
  const changes: RuntimeGuardChangedConfig[] = [];
  const assets: RuntimeGuardChangedAsset[] = [];
  let released = false;
  const release = async (): Promise<void> => {
    if (released) return;
    await rejectRuntimeGuardSymlinkPath(commonGitDir, lock);
    await rm(lock, { recursive: true, force: true });
    released = true;
  };
  try {
    await claimRuntimeGuardInstallation(commonGitDir, installRoot);
    const selected = new Map<string, string>();
    selected.set(
      resolve(checkout),
      await reconcileRuntimeGuardPrimaryHooks(checkout, commonGitDir, installRoot, changes, assets),
    );
    const primaryScope = await runtimeGuardGitOptional(checkout, ['config', '--show-scope', '--get', 'core.hooksPath']);
    if (primaryScope?.startsWith('worktree\t'))
      await reconcileRuntimeGuardFutureLinkedHooks(checkout, commonGitDir, installRoot, changes, assets);
    for (const worktree of await runtimeGuardWorktrees(checkout)) {
      if (resolve(worktree) === resolve(checkout)) continue;
      selected.set(
        resolve(worktree),
        await reconcileRuntimeGuardLinkedHooks(worktree, commonGitDir, installRoot, changes, assets),
      );
    }
    for (const [path, hooks] of selected) {
      const verified = await runtimeGuardGitOptional(path, ['config', '--get', 'core.hooksPath']);
      if (verified !== hooks)
        throw new Error(`hook activation did not take effect at ${path}; inspect core.hooksPath and retry`);
    }
  } catch (error) {
    throw appendRuntimeGuardRecovery(checkout, error, await rollbackRuntimeGuardActivation(changes, assets, release));
  }
  return {
    rollback: async () => {
      const recovery = await rollbackRuntimeGuardActivation(changes, assets, release);
      if (recovery !== undefined) throw recovery;
    },
    release,
  };
}

/** Reduce a worktree dir name to a token safe as a database / resource name. */
export function sanitizeNamespace(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_]/g, '_');
}

/**
 * Idempotently set `WORKTREE_NAMESPACE=<namespace>` in the worktree's `.env`,
 * preserving any other entries (a fresh worktree usually has none, since `.env`
 * is gitignored and not materialized). Replaces an existing line rather than
 * appending a duplicate.
 */
async function writeNamespaceEnv(worktreePath: string, namespace: string, log?: (msg: string) => void): Promise<void> {
  const envPath = join(worktreePath, '.env');

  let existing = '';
  try {
    existing = await readFile(envPath, 'utf-8');
  } catch {
    // No .env yet — we'll create it.
  }

  const kept = existing.split('\n').filter((l) => !l.startsWith(`${NAMESPACE_VAR}=`));
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
  kept.push(`${NAMESPACE_VAR}=${namespace}`, '');

  await writeFile(envPath, kept.join('\n'), 'utf-8');
  log?.(`worktree env: ${NAMESPACE_VAR}=${namespace}`);
}

/**
 * Run the project's `bin/teardown` if present. Like setup, teardown gets the
 * worktree's isolated namespace and a non-interactive CI environment.
 */
export async function runProjectTeardown(
  worktreePath: string,
  log?: (msg: string) => void,
  opts?: { verbose?: boolean; timeoutSeconds?: number },
): Promise<void> {
  const namespace = sanitizeNamespace(basename(worktreePath));
  const timeoutSeconds = opts?.timeoutSeconds ?? resolveTeardownTimeoutSeconds();

  try {
    await access(join(worktreePath, TEARDOWN_SCRIPT));
  } catch {
    return;
  }

  try {
    const result = await execa(join(worktreePath, TEARDOWN_SCRIPT), [], {
      cwd: worktreePath,
      all: true,
      env: {
        CI: 'true',
        [NAMESPACE_VAR]: namespace,
      },
      timeout: timeoutSeconds * 1000,
    });
    const lines = (result.all ?? '').split('\n').filter((line) => line.trim() !== '');
    if (opts?.verbose) {
      for (const line of lines) log?.(`teardown: ${line}`);
    } else if (lines.length > 0) {
      log?.(`teardown: ${lines.length} line(s) of output suppressed ` + `(set daemon_verbose: true to echo them)`);
    }
  } catch (err) {
    if ((err as { timedOut?: unknown }).timedOut === true) {
      const detail = err instanceof Error ? err.message : String(err);
      const outputText = err !== null && typeof err === 'object' ? (err as { all?: unknown }).all : undefined;
      const outputTail = extractTail(typeof outputText === 'string' && outputText.trim() ? outputText : detail, 50);
      log?.(`teardown: timed out in ${worktreePath} after ${timeoutSeconds} second(s): ${outputTail}`);
      return;
    }
    const detail = err instanceof Error ? err.message : String(err);
    const outputText = (err as { all?: unknown }).all;
    const outputTail = extractTail(typeof outputText === 'string' && outputText.trim() ? outputText : detail, 50);
    log?.(`teardown: failed in ${worktreePath}: ${outputTail}`);
  }
}

/** Run the optional per-dispatch lifecycle script; all failures are contained. */
export async function runDispatchStart(
  worktreePath: string,
  log?: (msg: string) => void,
  opts?: { verbose?: boolean; timeoutSeconds?: number },
): Promise<void> {
  const script = join(worktreePath, DISPATCH_START_SCRIPT);
  const timeoutSeconds = opts?.timeoutSeconds ?? resolveDispatchStartTimeoutSeconds();
  try {
    await access(script);
  } catch {
    return;
  }
  try {
    const result = await execa(script, [], {
      cwd: worktreePath,
      all: true,
      timeout: timeoutSeconds * 1000,
      env: { CI: 'true', [NAMESPACE_VAR]: sanitizeNamespace(basename(worktreePath)) },
    });
    const lines = (result.all ?? '').split('\n').filter((line) => line.trim() !== '');
    if (opts?.verbose) for (const line of lines) log?.(`dispatch-start: ${line}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const text =
      err !== null && typeof err === 'object' && typeof (err as { all?: unknown }).all === 'string'
        ? (err as { all: string }).all
        : detail;
    const timedOut = (err as { timedOut?: unknown }).timedOut === true;
    const prefix = timedOut
      ? `timed out in ${worktreePath} after ${timeoutSeconds} second(s)`
      : `failed in ${worktreePath}`;
    log?.(`dispatch-start: ${prefix}: ${extractTail(text, 50)}`);
  }
}

/**
 * Run the project's `bin/setup`. Only reached when `setupDecision` already
 * resolved `ran: true`, so an absent script is a failure here, not a no-op:
 * the genuinely scriptless project is decided (and reported) upstream as
 * `no-script` and never reaches this runner. Returns true on success; every
 * failure throws `SetupFailureError`.
 */
async function runProjectSetup(
  worktreePath: string,
  namespace: string,
  log?: (msg: string) => void,
  verbose = false,
): Promise<boolean> {
  const script = join(worktreePath, SETUP_SCRIPT);

  try {
    await access(script);
  } catch (err) {
    // TOCTOU window: `setupDecision` observed this path with `lstat`, and the
    // `project_setup` event has already told every consumer setup would run.
    // If the script vanished or lost access in between, the emitted fact can
    // no longer be honored — and adr-2026-08-26 decision 3 forbids correcting
    // it with a raw `log()` write, which would be a second reporting channel
    // contradicting the persisted one. Fail closed onto the setup-failure path
    // `prepareWorktree`'s caller already handles: the run was attempted and
    // could not proceed, so this is a real failure of an actual setup run
    // (decision 4's triage trigger), never a silent skip.
    const detail = err instanceof Error ? err.message : String(err);
    throw new SetupFailureError(
      `project setup (${SETUP_SCRIPT}) became unavailable after the setup decision: ${detail}`,
      detail,
    );
  }

  log?.(`running ${SETUP_SCRIPT}`);
  try {
    const result = await execa(script, [], {
      cwd: worktreePath,
      all: true,
      env: { CI: 'true', [NAMESPACE_VAR]: namespace },
    });
    // On success, `bin/setup`'s output is install/build chatter (npm audit
    // notices, blank spacer lines, publish-engine's machine-readable JSON).
    // Echoing it verbatim made setup passthrough 55% of the daemon log — and
    // it is only ever read when setup FAILS, where the 50-line tail on
    // SetupFailureError already carries it. Default to a one-line summary;
    // `daemon_verbose` restores the full echo. Blank lines are always dropped.
    if (result.all && result.all.trim()) {
      const lines = result.all
        .trim()
        .split('\n')
        .filter((line) => line.trim() !== '');
      if (verbose) {
        for (const line of lines) log?.(`setup: ${line}`);
      } else if (lines.length > 0) {
        log?.(`setup: ${lines.length} line(s) of output suppressed ` + `(set daemon_verbose: true to echo them)`);
      }
    }
    log?.('setup: ok');
    return true;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    // Extract output tail from the error (last 50 lines of combined stdout/stderr).
    // If there's no captured output (e.g., spawn failure), use the error message itself.
    let outputText = (err as any).all || '';
    if (!outputText.trim()) {
      outputText = detail;
    }
    const outputTail = extractTail(outputText, 50);

    throw new SetupFailureError(`project setup (${SETUP_SCRIPT}) failed: ${detail}`, outputTail);
  }
}

/**
 * Extract the last `lines` lines from text, or all text if shorter.
 */
function extractTail(text: string, lines: number): string {
  const allLines = text.split('\n');
  const tail = allLines.slice(Math.max(0, allLines.length - lines));
  return tail.join('\n');
}
