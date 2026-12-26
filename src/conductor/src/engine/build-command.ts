import { execa } from 'execa';
import { lstat } from 'node:fs/promises';

import type { BuildCommandEntry } from './config.js';
import { executeFullSuite, type FullSuiteCommandRunner } from './full-suite-executor.js';
import { buildCommandEnvironment, matchesBuildCommandBase, resolveBuildCommandScope } from './build-command-scope.js';
import {
  claimBuildCommandGuard,
  releaseBuildCommandGuard,
  type BuildCommandGuardRecord,
} from './build-command-guard.js';
import { commitEngineChange } from './guarded-engine-commit.js';
import type { ChildId } from './child-context.js';
import { isProtectedArtifactPath } from './protected-artifact-seal.js';

export type BuildCommandOutcome =
  | { readonly kind: 'unchanged'; readonly name: string }
  | { readonly kind: 'committed'; readonly name: string; readonly sha: string }
  | {
      readonly kind: 'failed';
      readonly name: string;
      readonly reason: string;
      readonly output: string;
      readonly retained: boolean;
    };

type BuildCommandFailure = Extract<BuildCommandOutcome, { readonly kind: 'failed' }>;

export interface RunBuildCommandsOptions {
  readonly projectRoot: string;
  readonly entries: readonly BuildCommandEntry[];
  readonly guardPath: string;
  readonly slug: string;
  readonly child?: number;
  /** Comparison commit resolved by the caller before BUILD command execution. */
  readonly expectedBase?: string;
  readonly runner?: FullSuiteCommandRunner;
  readonly emit?: (outcome: BuildCommandOutcome) => Promise<void>;
}

const outputTail = (stdout: string, stderr: string) =>
  `${stdout}\n${stderr}`.split('\n').filter(Boolean).slice(-40).join('\n');

const boundedReason = (reason: string) => reason.split('\n').filter(Boolean).slice(-40).join('\n').slice(-4096);

async function git(root: string, args: string[]): Promise<{ stdout: string; exitCode: number }> {
  const result = await execa('git', args, { cwd: root, reject: false });
  return { stdout: result.stdout, exitCode: result.exitCode ?? 1 };
}

async function clean(root: string): Promise<boolean> {
  const status = await git(root, ['status', '--porcelain', '--untracked-files=all']);
  return status.exitCode === 0 && status.stdout === '';
}

async function unchangedRevision(root: string, branch: string, head: string): Promise<boolean> {
  const [currentBranch, currentHead] = await Promise.all([
    git(root, ['branch', '--show-current']),
    git(root, ['rev-parse', '--verify', 'HEAD']),
  ]);
  return (
    currentBranch.exitCode === 0 &&
    currentHead.exitCode === 0 &&
    currentBranch.stdout.trim() === branch &&
    currentHead.stdout.trim() === head
  );
}

async function regularFilePaths(root: string, paths: readonly string[]): Promise<boolean> {
  const entries = await git(root, ['ls-tree', '-z', 'HEAD', '--', ...paths]);
  if (entries.exitCode !== 0) return false;
  const byPath = new Map(
    entries.stdout
      .split('\0')
      .filter(Boolean)
      .map((entry) => {
        const tab = entry.indexOf('\t');
        const metadata = entry.slice(0, tab);
        const path = entry.slice(tab + 1);
        return [path, metadata.split(' ')[0]] as const;
      }),
  );
  return paths.every((path) => {
    const mode = byPath.get(path);
    return mode === '100644' || mode === '100755';
  });
}

async function admittedContent(
  root: string,
  paths: readonly string[],
): Promise<readonly { readonly path: string; readonly mode: string; readonly blob: string }[] | undefined> {
  const content = await Promise.all(
    paths.map(async (path) => {
      const [stat, blob] = await Promise.all([lstat(`${root}/${path}`), git(root, ['hash-object', '--', path])]);
      if (!stat.isFile() || blob.exitCode !== 0 || !blob.stdout.trim()) return undefined;
      return { path, mode: stat.mode & 0o111 ? '100755' : '100644', blob: blob.stdout.trim() };
    }),
  );
  return content.every((entry) => entry !== undefined) ? content : undefined;
}

/** Commands can only commit content in the feature surface frozen before they ran. */
async function admittedPaths(root: string, allowed: readonly string[]): Promise<readonly string[] | undefined> {
  // Porcelain v1 records are deliberately not rename-folded: an untracked,
  // staged, deleted, mode-changing, or renamed companion makes the entire
  // candidate unsafe before the temporary index can stage anything.
  const status = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (status.exitCode !== 0) return undefined;
  const records = status.stdout.split('\0').filter(Boolean);
  if (records.some((record) => !record.startsWith(' M '))) return undefined;
  const visible = records.map((record) => record.slice(3));
  if (visible.some((path) => path === '.pipeline' || path.startsWith('.pipeline/') || isProtectedArtifactPath(path)))
    return undefined;
  if (visible.some((path) => !allowed.includes(path))) return undefined;
  // ` M` alone does not distinguish a content edit from a mode-only edit.
  // The scoped command contract admits regular-file bytes only; summary output
  // is empty for those edits and names every mode/type transition.
  const summary = await git(root, ['diff', '--summary', 'HEAD']);
  if (summary.exitCode > 1 || summary.stdout !== '') return undefined;
  const changed = await git(root, ['diff', '--name-only', '-z', '--diff-filter=ACMRT', 'HEAD']);
  if (changed.exitCode !== 0) return undefined;
  const paths = changed.stdout.split('\0').filter(Boolean);
  return paths.length > 0 &&
    paths.every((path) => allowed.includes(path)) &&
    paths.every((path) => visible.includes(path))
    ? paths
    : undefined;
}

async function release(path: string, owner: string, record: BuildCommandGuardRecord): Promise<boolean> {
  return (await releaseBuildCommandGuard(path, owner, record)).kind === 'absent';
}

async function resolveCommandScope(options: RunBuildCommandsOptions) {
  return resolveBuildCommandScope(
    async (args) => ({ ...(await git(options.projectRoot, args)), stderr: '' }),
    options.child === undefined
      ? {}
      : { projectRoot: options.projectRoot, childBase: { slug: options.slug, child: options.child as ChildId } },
  );
}

function scopeDriftFailure(
  name: string,
  scope: Awaited<ReturnType<typeof resolveCommandScope>>,
  expectedBase: string | undefined,
  priorBase: string | undefined,
  phase: 'before command start' | 'during command execution',
  retained: boolean,
): BuildCommandFailure | undefined {
  if (matchesBuildCommandBase(scope, expectedBase) && (priorBase === undefined || scope?.base === priorBase))
    return undefined;
  return {
    kind: 'failed',
    name,
    reason: `feature scope changed ${phase}`,
    output: '',
    retained,
  };
}

/**
 * Run BUILD-owned commands serially.  The guard deliberately remains on every
 * unsafe result so a later conductor cannot mistake partially written output
 * for ordinary build work.
 */
export async function runBuildCommands(options: RunBuildCommandsOptions): Promise<BuildCommandOutcome | null> {
  for (const entry of options.entries) {
    const settle = async (outcome: BuildCommandOutcome): Promise<BuildCommandOutcome> => {
      await options.emit?.(outcome);
      return outcome;
    };
    // A clean feature still admits an idempotent/no-op command; any resulting
    // edit is refused because its frozen path set is empty.
    const scope = await resolveCommandScope(options);
    if (scope === undefined) {
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: 'feature scope is indeterminate',
        output: '',
        retained: false,
      });
    }
    const initialScopeDrift = scopeDriftFailure(
      entry.name,
      scope,
      options.expectedBase,
      undefined,
      'before command start',
      false,
    );
    if (initialScopeDrift !== undefined) return settle(initialScopeDrift);
    const expectedHead = await git(options.projectRoot, ['rev-parse', '--verify', 'HEAD']);
    const branch = await git(options.projectRoot, ['branch', '--show-current']);
    if (branch.exitCode !== 0 || !branch.stdout || expectedHead.exitCode !== 0 || !expectedHead.stdout) {
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: 'feature scope is unavailable',
        output: '',
        retained: false,
      });
    }
    const frozenRevision = () =>
      unchangedRevision(options.projectRoot, branch.stdout.trim(), expectedHead.stdout.trim());
    // Recovery verifies that the original conductor has stopped before an
    // operator can clear a retained guard, so the owner must be a live PID.
    const owner = String(process.pid);
    const claimed = await claimBuildCommandGuard(options.guardPath, {
      owner,
      command: entry.name,
      branch: branch.stdout.trim(),
      child: options.child,
    });
    if (claimed.kind !== 'acquired') {
      return settle({
        kind: 'failed',
        name: entry.name,
        reason:
          claimed.kind === 'claim-failed'
            ? `could not claim command writer guard: ${boundedReason(claimed.reason)}`
            : 'command writer guard is already retained',
        output: '',
        retained: claimed.kind !== 'claim-failed',
      });
    }
    // Claiming serializes writers, but does not make pre-existing work command
    // output. Re-prove the frozen revision and pristine index/worktree at the
    // last point before the runner can spawn.
    if (!(await clean(options.projectRoot)) || !(await frozenRevision())) {
      const released = await release(options.guardPath, owner, claimed.record);
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: !(await frozenRevision())
          ? 'feature revision changed before command start'
          : 'feature worktree is not clean before command start',
        output: '',
        retained: !released,
      });
    }
    const environment = buildCommandEnvironment(options.expectedBase);
    const result = await executeFullSuite({
      projectRoot: options.projectRoot,
      testSuite: { command: entry.command, timeout_seconds: entry.timeoutSeconds },
      ...(environment === undefined ? {} : { environment }),
      ...(options.runner === undefined ? {} : { runner: options.runner }),
    });
    if (!result.ok) {
      const released =
        (await clean(options.projectRoot)) &&
        (await frozenRevision()) &&
        (await release(options.guardPath, owner, claimed.record));
      const outcome: BuildCommandOutcome = {
        kind: 'failed',
        name: entry.name,
        reason: result.reason,
        output: outputTail(result.stdout, result.stderr),
        retained: !released,
      };
      return settle(outcome);
    }
    if (await clean(options.projectRoot)) {
      if (!(await frozenRevision())) {
        return settle({
          kind: 'failed',
          name: entry.name,
          reason: 'command changed branch or HEAD',
          output: '',
          retained: true,
        });
      }
      const resolvedAfter = await resolveCommandScope(options);
      if (resolvedAfter === undefined) {
        const released = await release(options.guardPath, owner, claimed.record);
        return settle({
          kind: 'failed',
          name: entry.name,
          reason: 'feature scope is indeterminate',
          output: '',
          retained: !released,
        });
      }
      const scopeDrift = scopeDriftFailure(
        entry.name,
        resolvedAfter,
        options.expectedBase,
        scope.base,
        'during command execution',
        false,
      );
      if (scopeDrift !== undefined) {
        const released = await release(options.guardPath, owner, claimed.record);
        return settle({ ...scopeDrift, retained: !released });
      }
      const outcome: BuildCommandOutcome = { kind: 'unchanged', name: entry.name };
      if (!(await release(options.guardPath, owner, claimed.record)))
        return settle({
          kind: 'failed',
          name: entry.name,
          reason: 'could not release command writer guard',
          output: '',
          retained: true,
        });
      await settle(outcome);
      continue;
    }
    if (!entry.commit) {
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: 'command edited files without commit permission',
        output: '',
        retained: true,
      });
    }
    const paths = await admittedPaths(options.projectRoot, scope.paths);
    const content = paths === undefined ? undefined : await admittedContent(options.projectRoot, paths);
    if (!paths || !content || !(await regularFilePaths(options.projectRoot, paths)))
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: 'command edits are outside the frozen feature scope',
        output: '',
        retained: true,
      });
    if (!(await frozenRevision()))
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: 'command changed branch or HEAD',
        output: '',
        retained: true,
      });
    const resolvedAfter = await resolveCommandScope(options);
    if (resolvedAfter === undefined)
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: 'feature scope is indeterminate',
        output: '',
        retained: true,
      });
    const scopeDrift = scopeDriftFailure(
      entry.name,
      resolvedAfter,
      options.expectedBase,
      scope.base,
      'during command execution',
      true,
    );
    if (
      scopeDrift !== undefined ||
      resolvedAfter.paths.length !== scope.paths.length ||
      resolvedAfter.paths.some((path, index) => path !== scope.paths[index])
    )
      return settle(
        scopeDrift ?? {
          kind: 'failed',
          name: entry.name,
          reason: 'feature scope changed during command execution',
          output: '',
          retained: true,
        },
      );
    const written = await commitEngineChange({
      worktree: options.projectRoot,
      slug: options.slug,
      pathspec: paths,
      message: `chore(build): apply ${entry.name}`,
      expectedHead: expectedHead.stdout.trim(),
      expectedBranch: branch.stdout.trim(),
      expectedContent: content,
    });
    if (written.kind !== 'written')
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: written.kind === 'noop' ? 'command result was not committed' : written.reason,
        output: '',
        retained: true,
      });
    // The helper's temporary index protects unrelated staged work.  Command
    // commits require a clean caller index as a postcondition.
    const reset = await git(options.projectRoot, ['reset', '--', ...paths]);
    if (reset.exitCode !== 0 || !(await clean(options.projectRoot)))
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: 'command commit did not settle cleanly',
        output: '',
        retained: true,
      });
    if (!(await unchangedRevision(options.projectRoot, branch.stdout.trim(), written.sha)))
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: 'command changed branch or HEAD',
        output: '',
        retained: true,
      });
    if (!(await release(options.guardPath, owner, claimed.record)))
      return settle({
        kind: 'failed',
        name: entry.name,
        reason: 'could not release command writer guard',
        output: '',
        retained: true,
      });
    const outcome: BuildCommandOutcome = { kind: 'committed', name: entry.name, sha: written.sha };
    await settle(outcome);
  }
  return null;
}
