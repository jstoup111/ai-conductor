import { execa } from 'execa';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { RUNTIME_PATH_GUARD } from './git-hook-assets.js';
import { writeGitHooksAndWire } from './worktree-prepare.js';

/**
 * Pure description of the hook directory Git will use in one checkout.
 * Registration supplies the Git observations; this module deliberately never
 * reads configuration or the filesystem itself.
 */
export type RuntimeCommitGuardScope = 'inherited' | 'worktree';
export type RuntimeCommitGuardKind = 'ordinary' | 'prepared';

export interface RuntimeCommitGuardWorktree {
  readonly checkoutRoot: string;
  readonly gitDir: string;
}

/** Private installation data is the only authority for managed ownership. */
export interface OwnedRuntimeCommitGuardInstallation {
  readonly hooksPath: string;
  readonly kind: RuntimeCommitGuardKind;
  readonly originalHooksPath: string | null;
}

export interface RuntimeCommitGuardDestinationInput {
  readonly commonGitDir: string;
  readonly explicitScope: RuntimeCommitGuardScope;
  /** The effective core.hooksPath value; an empty value means Git's default. */
  readonly effectiveHooksPath: string;
  readonly ownedInstallation?: OwnedRuntimeCommitGuardInstallation;
  readonly worktree: RuntimeCommitGuardWorktree;
}

export interface RuntimeCommitGuardDestination {
  readonly kind: RuntimeCommitGuardKind;
  readonly scope: RuntimeCommitGuardScope;
  readonly hooksPath: string;
  /** The project-owned destination to delegate to, never rendered as shell. */
  readonly originalHooksPath: string | null;
}

/**
 * Resolve Git's path values in the checkout where the hook is invoked.
 * core.hooksPath treats relative values as paths from that invocation context.
 */
function resolveGitPath(path: string, checkoutRoot: string): string {
  const candidate = path.startsWith('/') ? path : `${checkoutRoot}/${path}`;
  const segments: string[] = [];
  for (const segment of candidate.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0) segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return `/${segments.join('/')}`;
}

/**
 * Classify a destination without trusting its spelling. A directory merely
 * named git-hooks is ordinary until admission proves it is an owned asset.
 */
export function classifyRuntimeCommitGuardDestination(
  input: RuntimeCommitGuardDestinationInput,
): RuntimeCommitGuardDestination {
  const fallback = `${input.commonGitDir}/hooks`;
  const effective = resolveGitPath(input.effectiveHooksPath || fallback, input.worktree.checkoutRoot);
  const owned = input.ownedInstallation;
  const ownedPath = owned && resolveGitPath(owned.hooksPath, input.worktree.checkoutRoot);

  if (owned && ownedPath === effective) {
    if (owned.kind === 'prepared') {
      return { kind: 'prepared', scope: input.explicitScope, hooksPath: effective, originalHooksPath: null };
    }
    const original =
      owned.originalHooksPath === null ? null : resolveGitPath(owned.originalHooksPath, input.worktree.checkoutRoot);
    return {
      kind: 'ordinary',
      scope: input.explicitScope,
      hooksPath: original ?? effective,
      originalHooksPath: original,
    };
  }

  return { kind: 'ordinary', scope: input.explicitScope, hooksPath: effective, originalHooksPath: effective };
}

/**
 * Private, repository-local installation of the ordinary runtime guard.  This
 * deliberately lives below the common Git directory rather than a checkout:
 * a newly-created linked worktree inherits the local core.hooksPath without
 * becoming an engine-prepared worktree.
 */
const INSTALL_DIRECTORY = join('ai-conductor', 'runtime-commit-guard');
const OWNERSHIP_MARKER = '.owned-by-ai-conductor-runtime-guard';
const HOOK_NAMES = [
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'pre-push',
  'pre-receive',
  'update',
  'post-receive',
  'reference-transaction',
  'push-to-checkout',
] as const;

interface ChangedConfig {
  readonly checkout: string;
  readonly scope: 'local' | 'worktree';
  readonly before: string | null;
  readonly after: string;
}

export interface RuntimeCommitGuardActivation {
  /** Reverts only configuration values still pointing to this activation. */
  rollback(): Promise<void>;
}

async function git(checkout: string, args: string[]): Promise<string> {
  const result = await execa('git', ['-C', checkout, ...args], { all: true });
  return result.stdout.trim();
}

async function gitOptional(checkout: string, args: string[]): Promise<string | null> {
  const result = await execa('git', ['-C', checkout, ...args], { all: true, reject: false });
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

async function rejectSymlinkPath(path: string): Promise<void> {
  // Inspect every existing component.  Writing through a substituted link
  // would let registration alter a location it never admitted.
  const absolute = resolve(path);
  let cursor = absolute;
  const pending: string[] = [];
  while (true) {
    try {
      const entry = await lstat(cursor);
      if (entry.isSymbolicLink())
        throw new Error(`unsafe symlink at ${cursor}; remove the link and retry registration`);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      pending.push(cursor);
      const parent = dirname(cursor);
      if (parent === cursor) throw new Error(`unable to resolve installation directory ${path}`);
      cursor = parent;
    }
  }
}

async function atomicWrite(path: string, contents: string, mode: number): Promise<void> {
  await rejectSymlinkPath(dirname(path));
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, contents, { mode });
  await chmod(temporary, mode);
  await rename(temporary, path);
}

function wrapperFor(hookName: string): string {
  const beforeAndAfter = hookName === 'pre-commit';
  const beforeOnly = hookName === 'prepare-commit-msg';
  const guard = [
    '# Engine bookkeeping is intentionally outside the preventive gate.',
    'if [[ "${CONDUCT_ENGINE_COMMIT:-}" != "1" ]]; then',
    // A subshell gives each pass its own trap and temporary candidate list.
    `  ( ${RUNTIME_PATH_GUARD} )`,
    'fi',
  ].join('\n');
  return [
    '#!/usr/bin/env bash',
    'set -e',
    'WRAPPER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"',
    'ORIGINAL_HOOKS_PATH="$(cat "$WRAPPER_DIR/../original-hooks-path")"',
    `HOOK_NAME=${JSON.stringify(hookName)}`,
    beforeAndAfter || beforeOnly ? guard : '',
    'ORIGINAL_HOOK="$ORIGINAL_HOOKS_PATH/$HOOK_NAME"',
    'if [[ -x "$ORIGINAL_HOOK" ]]; then',
    '  "$ORIGINAL_HOOK" "$@"',
    'fi',
    beforeAndAfter ? guard : '',
    'exit 0',
    '',
  ]
    .filter(Boolean)
    .join('\n');
}

async function writeWrapperSet(root: string, originalHooksPath: string): Promise<void> {
  const hooks = join(root, 'hooks');
  await rejectSymlinkPath(root);
  await mkdir(hooks, { recursive: true });
  await atomicWrite(join(root, 'original-hooks-path'), `${originalHooksPath}\n`, 0o600);
  await Promise.all(HOOK_NAMES.map((name) => atomicWrite(join(hooks, name), wrapperFor(name), 0o755)));
}

function isPreparedHooksPath(path: string): boolean {
  return /(?:^|\/)\.pipeline\/git-hooks\/?$/.test(path);
}

function worktreeInstallRoot(installRoot: string, checkout: string): string {
  const id = createHash('sha256').update(checkout).digest('hex').slice(0, 20);
  return join(installRoot, 'worktrees', id);
}

function resolveHookDestination(checkout: string, value: string): string {
  return resolve(checkout, value);
}

async function parseWorktrees(checkout: string): Promise<string[]> {
  const output = await git(checkout, ['worktree', 'list', '--porcelain', '-z']);
  return output
    .split('\0')
    .map((record) => record.split('\n').find((line) => line.startsWith('worktree ')))
    .filter((line): line is string => line !== undefined)
    .map((line) => line.slice('worktree '.length));
}

async function restoreConfig(change: ChangedConfig): Promise<void> {
  const current = await gitOptional(change.checkout, ['config', `--${change.scope}`, '--get', 'core.hooksPath']);
  if (current !== change.after) return;
  if (change.before === null) {
    await execa('git', ['-C', change.checkout, 'config', `--${change.scope}`, '--unset-all', 'core.hooksPath'], {
      reject: false,
    });
  } else {
    await git(change.checkout, ['config', `--${change.scope}`, 'core.hooksPath', change.before]);
  }
}

async function acquireActivationLock(installRoot: string): Promise<string> {
  const lock = join(installRoot, 'activation.lock');
  await rejectSymlinkPath(installRoot);
  await mkdir(installRoot, { recursive: true });
  try {
    await mkdir(lock);
    return lock;
  } catch {
    // A dead installer must not permanently wedge upgrades. A recent lock is
    // still an active competing owner and is never stolen.
    try {
      const ageMs = Date.now() - (await stat(lock)).mtimeMs;
      if (ageMs <= 5 * 60_000) {
        throw new Error('activation already in progress at ' + lock + '; wait for it to finish and retry');
      }
      await rm(lock, { recursive: true });
      await mkdir(lock);
      return lock;
    } catch (error) {
      throw new Error(
        'cannot safely activate runtime commit guard at ' +
          lock +
          ': ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}

async function claimInstallation(installRoot: string): Promise<void> {
  const entries = await readdir(installRoot);
  const ownsInstallation = entries.includes(OWNERSHIP_MARKER);
  const foreignEntries = entries.filter((entry) => entry !== OWNERSHIP_MARKER && entry !== 'activation.lock');
  if (!ownsInstallation && foreignEntries.length > 0) {
    throw new Error(
      'unowned collision at ' +
        installRoot +
        '; remove or relocate ' +
        foreignEntries[0] +
        ' before retrying registration',
    );
  }
  await atomicWrite(join(installRoot, OWNERSHIP_MARKER), 'owned\n', 0o600);
}

async function rememberedDelegate(root: string, hooks: string, message: string): Promise<string> {
  try {
    return (await readFile(join(root, 'original-hooks-path'), 'utf8')).trimEnd();
  } catch {
    throw new Error(message + ' at ' + hooks + ' is missing its original destination; restore it before retrying');
  }
}

function rejectRecursiveDelegate(
  checkout: string,
  delegate: string,
  hooks: string,
  installRoot: string,
  message: string,
): void {
  const resolvedDelegate = resolveHookDestination(checkout, delegate);
  if (resolvedDelegate === resolve(hooks) || resolvedDelegate.startsWith(resolve(installRoot) + '/')) {
    throw new Error(message + ' ' + delegate + '; restore an external project hook path before retrying');
  }
}

async function reconcilePrimaryHooks(
  checkout: string,
  commonGitDir: string,
  installRoot: string,
  changes: ChangedConfig[],
): Promise<string> {
  const mainHooks = join(installRoot, 'hooks');
  const configuredLocal = await gitOptional(checkout, ['config', '--local', '--get', 'core.hooksPath']);
  const effective = await gitOptional(checkout, ['config', '--get', 'core.hooksPath']);
  const original =
    effective === mainHooks
      ? await rememberedDelegate(installRoot, mainHooks, 'owned hook configuration')
      : effective || join(commonGitDir, 'hooks');
  rejectRecursiveDelegate(checkout, original, mainHooks, installRoot, 'recursive hook destination');
  await writeWrapperSet(installRoot, original);
  if (effective !== mainHooks) {
    await git(checkout, ['config', '--local', 'core.hooksPath', mainHooks]);
    changes.push({ checkout, scope: 'local', before: configuredLocal, after: mainHooks });
  }
  return mainHooks;
}

/**
 * Reconcile ordinary commit protection before a project is published in the
 * registry.  Assets are fully written before config publication.  Any failed
 * configuration change is restored in reverse order, and the caller receives
 * a rollback handle until registry publication succeeds.
 */
export async function adoptRuntimeCommitGuard(checkout: string): Promise<RuntimeCommitGuardActivation> {
  const commonGitDir = await git(checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const installRoot = join(commonGitDir, INSTALL_DIRECTORY);
  const lock = await acquireActivationLock(installRoot);
  const changes: ChangedConfig[] = [];
  try {
    await claimInstallation(installRoot);
    const mainHooks = await reconcilePrimaryHooks(checkout, commonGitDir, installRoot, changes);
    for (const worktree of await parseWorktrees(checkout)) {
      if (resolve(worktree) === resolve(checkout)) continue;
      const explicit = await gitOptional(worktree, ['config', '--worktree', '--get', 'core.hooksPath']);
      if (explicit === null || explicit === '') continue;
      // A prepared worktree owns its worktree-specific hook path.  It must
      // retain that path rather than inherit the ordinary wrapper, but an
      // admission is also the refresh point for its generated hook assets.
      if (isPreparedHooksPath(explicit)) {
        await writeGitHooksAndWire(worktree);
        continue;
      }
      const root = worktreeInstallRoot(installRoot, worktree);
      const hooks = join(root, 'hooks');
      let delegate = explicit;
      if (explicit === hooks) {
        try {
          delegate = (await readFile(join(root, 'original-hooks-path'), 'utf8')).trimEnd();
        } catch {
          throw new Error(
            `owned worktree hook configuration at ${hooks} is missing its original destination; restore it before retrying`,
          );
        }
      }
      const resolvedDelegate = resolveHookDestination(worktree, delegate);
      if (resolvedDelegate === resolve(hooks) || resolvedDelegate.startsWith(`${resolve(installRoot)}/`)) {
        throw new Error(`recursive worktree hook destination ${delegate}; restore it before retrying`);
      }
      await writeWrapperSet(root, delegate);
      if (explicit !== hooks) {
        await git(worktree, ['config', '--worktree', 'core.hooksPath', hooks]);
        changes.push({ checkout: worktree, scope: 'worktree', before: explicit, after: hooks });
      }
    }

    const verified = await gitOptional(checkout, ['config', '--get', 'core.hooksPath']);
    if (verified !== mainHooks)
      throw new Error(`hook activation did not take effect at ${checkout}; inspect core.hooksPath and retry`);
  } catch (error) {
    await Promise.all(changes.reverse().map((change) => restoreConfig(change)));
    throw error;
  } finally {
    await rm(lock, { recursive: true, force: true });
  }

  return {
    rollback: async () => {
      await Promise.all(
        changes
          .slice()
          .reverse()
          .map((change) => restoreConfig(change)),
      );
    },
  };
}
