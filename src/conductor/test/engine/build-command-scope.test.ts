// Covers: S5.1
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';

import { resolveBuildCommandScope } from '../../src/engine/build-command-scope.js';
import { runBuildCommands } from '../../src/engine/build-command.js';
import { commitEngineChange } from '../../src/engine/guarded-engine-commit.js';
import { inspectBuildCommandGuard } from '../../src/engine/build-command-guard.js';
import { initTestRepo } from '../fixtures/git-repo.js';
import {
  createRestackJournal,
  journalRefFor,
  writeRestackJournalBlob,
} from '../../src/engine/restack/restack-journal.js';
import type { RestackJournalDraft } from '../../src/engine/restack/restack-journal.js';
import type { RestackOpId } from '../../src/engine/restack/restack-types.js';

const roots: string[] = [];
const formatScript = join(dirname(fileURLToPath(import.meta.url)), '../../scripts/format.mjs');

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function featureRepo(extraBaseFiles: readonly string[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'build-command-scope-'));
  roots.push(root);
  await initTestRepo(root);
  await writeFile(join(root, 'tracked.txt'), 'base\n');
  // This is deliberately tracked on the base but absent from the feature
  // diff, so a command cannot smuggle it into its frozen feature surface.
  await writeFile(join(root, 'outside.txt'), 'base\n');
  await mkdir(join(root, '.docs', 'plans'), { recursive: true });
  await mkdir(join(root, '.pipeline'), { recursive: true });
  await writeFile(join(root, '.docs', 'plans', 'feature.md'), 'base\n');
  await writeFile(join(root, '.pipeline', 'state.json'), 'base\n');
  await Promise.all(extraBaseFiles.map((path) => writeFile(join(root, path), 'base sibling\n')));
  await execa(
    'git',
    ['add', '--', 'tracked.txt', 'outside.txt', '.docs/plans/feature.md', '.pipeline/state.json', ...extraBaseFiles],
    {
      cwd: root,
    },
  );
  await execa('git', ['commit', '-m', 'base'], { cwd: root });
  const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
  await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
  await execa('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root });
  await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
  await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
  await writeFile(join(root, 'tracked.txt'), 'feature\n');
  await writeFile(join(root, '.docs/plans/feature.md'), 'feature\n');
  await writeFile(join(root, '.pipeline/state.json'), 'feature\n');
  await execa('git', ['add', 'tracked.txt', '.docs/plans/feature.md', '.pipeline/state.json'], { cwd: root });
  await execa('git', ['commit', '-m', 'feature surface'], { cwd: root });
  return root;
}

describe('build command scope', () => {
  // Covers: task:6, S2.1
  it('commits one guarded build-format correction and remains clean on repeat', async () => {
    const root = await featureRepo();
    const inherited = join(root, 'src', 'conductor', 'src', 'inherited.ts');
    const owned = join(root, 'src', 'conductor', 'src', 'owned.ts');
    await writeFile(join(root, '.prettierrc.json'), '{}\n');
    await mkdir(dirname(owned), { recursive: true });
    await writeFile(inherited, 'export const inherited={value:1}\n');
    await execa('git', ['add', '.prettierrc.json', 'src/conductor/src/inherited.ts'], { cwd: root });
    await execa('git', ['commit', '-m', 'add inherited format candidate'], { cwd: root });
    const parent = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['update-ref', 'refs/conductor/feature/closed/c1', parent], { cwd: root });
    await execa('git', ['branch', 'feat/c1/feature', parent], { cwd: root });
    await writeFile(owned, 'export const owned={value:1}\n');
    await execa('git', ['add', 'src/conductor/src/owned.ts'], { cwd: root });
    await execa('git', ['commit', '-m', 'add owned format candidate'], { cwd: root });
    const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    const base = parent;
    expect((await execa('git', ['merge-base', 'origin/main', 'HEAD'], { cwd: root })).stdout).not.toBe(base);
    const options = {
      projectRoot: root,
      guardPath: join(root, '.git', 'command-guard.json'),
      slug: 'feature',
      child: 2,
      expectedBase: base,
      entries: [{ name: 'format-before-build', command: 'format', timeoutSeconds: 30, commit: true }],
      runner: async (_command: string, execution: { env: NodeJS.ProcessEnv }) => {
        const result = await execa(process.execPath, [formatScript, '--write', '--build'], {
          cwd: root,
          env: execution.env,
        });
        return { exitCode: 0 as const, stdout: result.stdout, stderr: result.stderr };
      },
    };

    await expect(runBuildCommands(options)).resolves.toBeNull();
    const corrected = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    expect(corrected).not.toBe(before);
    await expect(readFile(inherited, 'utf8')).resolves.toBe('export const inherited={value:1}\n');
    await expect(readFile(owned, 'utf8')).resolves.toBe('export const owned = { value: 1 };\n');
    await expect(execa('git', ['show', '--format=', '--name-only', 'HEAD'], { cwd: root })).resolves.toMatchObject({
      stdout: 'src/conductor/src/owned.ts',
    });
    await expect(runBuildCommands(options)).resolves.toBeNull();
    await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: corrected });
    await expect(execa('git', ['status', '--porcelain'], { cwd: root })).resolves.toMatchObject({ stdout: '' });
  });

  // Covers: task:6, S2.2
  it('formats only the child-owned build diff when a stacked parent has inherited noncanonical bytes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-stacked-format-'));
    roots.push(root);
    await initTestRepo(root);
    const inherited = join(root, 'src', 'conductor', 'src', 'inherited.ts');
    const child = join(root, 'src', 'conductor', 'src', 'child.ts');
    await writeFile(join(root, '.prettierrc.json'), '{}\n');
    await mkdir(dirname(inherited), { recursive: true });
    await writeFile(inherited, 'export const inherited={value:1}\n');
    await execa('git', ['add', '.'], { cwd: root });
    await execa('git', ['commit', '-m', 'parent noncanonical file'], { cwd: root });
    const parent = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['update-ref', 'refs/conductor/demo/closed/c1', parent], { cwd: root });
    await execa('git', ['branch', 'feat/c1/demo', parent], { cwd: root });
    await execa('git', ['checkout', '-b', 'feat/c2/demo'], { cwd: root });
    await writeFile(child, 'export const child={value:2}\n');
    await execa('git', ['add', 'src/conductor/src/child.ts'], { cwd: root });
    await execa('git', ['commit', '-m', 'child format candidate'], { cwd: root });
    const options = {
      projectRoot: root,
      guardPath: join(root, '.git', 'command-guard.json'),
      slug: 'demo',
      child: 2,
      expectedBase: parent,
      entries: [{ name: 'format-before-build', command: 'format', timeoutSeconds: 30, commit: true }],
      runner: async (_command: string, execution: { env: NodeJS.ProcessEnv }) => {
        const result = await execa(process.execPath, [formatScript, '--write', '--build'], {
          cwd: root,
          env: execution.env,
        });
        return { exitCode: 0 as const, stdout: result.stdout, stderr: result.stderr };
      },
    };

    await expect(runBuildCommands(options)).resolves.toBeNull();
    await expect(readFile(inherited, 'utf8')).resolves.toBe('export const inherited={value:1}\n');
    await expect(readFile(child, 'utf8')).resolves.toBe('export const child = { value: 2 };\n');
    await expect(execa('git', ['show', '--format=', '--name-only', 'HEAD'], { cwd: root })).resolves.toMatchObject({
      stdout: 'src/conductor/src/child.ts',
    });
    const corrected = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await expect(runBuildCommands(options)).resolves.toBeNull();
    await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: corrected });
    await expect(execa('git', ['status', '--porcelain'], { cwd: root })).resolves.toMatchObject({ stdout: '' });
  });

  it('Resolve feature scope', async () => {
    const calls: string[][] = [];
    const git = async (args: string[]) => {
      calls.push(args);
      if (args[0] === 'symbolic-ref') return { exitCode: 0, stdout: 'refs/remotes/origin/main\n', stderr: '' };
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: 'abc1234\n', stderr: '' };
      if (args[0] === 'diff') return { exitCode: 0, stdout: 'src/a.ts\0nested/file.ts\0', stderr: '' };
      return { exitCode: 1, stdout: '', stderr: '' };
    };

    await expect(resolveBuildCommandScope(git)).resolves.toEqual({
      base: 'abc1234',
      paths: ['src/a.ts', 'nested/file.ts'],
    });
    expect(calls).toContainEqual(['diff', '--name-only', '-z', '--diff-filter=ACMRT', 'abc1234', 'HEAD']);
  });

  it('refuses an indeterminate feature scope before starting the runner', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-unknown-base-'));
    roots.push(root);
    await initTestRepo(root);
    const runner = vi.fn();
    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: join(root, '.git', 'command-guard.json'),
      slug: 'feature',
      entries: [{ name: 'unknown-base', command: 'true', timeoutSeconds: 1, commit: true }],
      runner,
    });
    expect(result).toMatchObject({ kind: 'failed', reason: 'feature scope is indeterminate', retained: false });
    expect(runner).not.toHaveBeenCalled();
  });

  // Covers: S4.1
  describe('build command commits', () =>
    it('Write approved results', async () => {
      const root = await featureRepo();
      const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
      const guard = join(root, '.git', 'command-guard.json');
      const result = await runBuildCommands({
        projectRoot: root,
        guardPath: guard,
        slug: 'feature',
        entries: [{ name: 'format', command: 'format', timeoutSeconds: 1, commit: true }],
        runner: async () => {
          await writeFile(join(root, 'tracked.txt'), 'formatted bytes\n');
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      });
      expect(result).toBeNull();
      expect((await execa('git', ['rev-parse', 'HEAD^'], { cwd: root })).stdout).toBe(before);
      await expect(execa('git', ['show', '--format=', '--name-only', 'HEAD'], { cwd: root })).resolves.toMatchObject({
        stdout: 'tracked.txt',
      });
      await expect(execa('git', ['show', 'HEAD:tracked.txt'], { cwd: root })).resolves.toMatchObject({
        stdout: 'formatted bytes',
      });
      await expect(execa('git', ['status', '--porcelain'], { cwd: root })).resolves.toMatchObject({ stdout: '' });
      await expect(execa('git', ['log', '-1', '--format=%B'], { cwd: root })).resolves.not.toMatchObject({
        stdout: expect.stringContaining('Task:'),
      });
    }));

  // Covers: S4.1, task:8, task:12
  it.each([
    ['multiple tabs', 'eligible\twith\tmultiple-tabs.txt'],
    ['glob characters', 'eligible-?.txt'],
  ])('Write approved results: preserves an eligible filename with %s', async (_kind, filename) => {
    const root = await featureRepo(filename.includes('?') ? ['eligible-x.txt'] : []);
    await writeFile(join(root, filename), 'feature bytes\n');
    await execa('git', ['--literal-pathspecs', 'add', '--', filename], { cwd: root });
    await execa('git', ['commit', '-m', 'feature special filename'], { cwd: root });
    const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;

    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: join(root, '.git', 'command-guard.json'),
      slug: 'feature',
      entries: [{ name: 'format', command: 'format', timeoutSeconds: 1, commit: true }],
      runner: async () => {
        await writeFile(join(root, filename), 'formatted special bytes\n');
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    expect(result).toBeNull();
    await expect(execa('git', ['rev-parse', 'HEAD^'], { cwd: root })).resolves.toMatchObject({ stdout: before });
    await expect(
      execa('git', ['diff-tree', '--no-commit-id', '--name-only', '-z', '-r', 'HEAD'], { cwd: root }),
    ).resolves.toMatchObject({ stdout: `${filename}\0` });
    await expect(execa('git', ['show', `HEAD:${filename}`], { cwd: root })).resolves.toMatchObject({
      stdout: 'formatted special bytes',
    });
    await expect(execa('git', ['status', '--porcelain'], { cwd: root })).resolves.toMatchObject({ stdout: '' });
  });

  // Covers: S4.1, task:8
  it('Write approved results: retains inspectable output when pre-commit refuses', async () => {
    const root = await featureRepo();
    const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    const guard = join(root, '.git', 'command-guard.json');
    const hooks = await mkdtemp(join(tmpdir(), 'build-command-hooks-'));
    roots.push(hooks);
    await execa('git', ['config', 'core.hooksPath', hooks], { cwd: root });
    const hook = join(hooks, 'pre-commit');
    await writeFile(hook, '#!/bin/sh\nexit 1\n');
    await chmod(hook, 0o755);

    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: guard,
      slug: 'feature',
      entries: [{ name: 'format', command: 'format', timeoutSeconds: 1, commit: true }],
      runner: async () => {
        await writeFile(join(root, 'tracked.txt'), 'refused bytes\n');
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    expect(result).toMatchObject({ kind: 'failed', reason: 'pre-commit hook failed', retained: true });
    await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: before });
    await expect(execa('git', ['diff', '--cached', '--name-only'], { cwd: root })).resolves.toMatchObject({
      stdout: '',
    });
    await expect(execa('git', ['diff', '--name-only'], { cwd: root })).resolves.toMatchObject({
      stdout: 'tracked.txt',
    });
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'retained' });
  });

  // Covers: S4.2
  describe('build command no-ops', () =>
    it('Skip empty results', async () => {
      const root = await featureRepo();
      const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
      const called: string[] = [];
      const result = await runBuildCommands({
        projectRoot: root,
        guardPath: join(root, '.git', 'command-guard.json'),
        slug: 'feature',
        entries: [
          { name: 'noop', command: 'noop', timeoutSeconds: 1, commit: true },
          { name: 'next', command: 'next', timeoutSeconds: 1, commit: true },
        ],
        runner: async (command) => {
          called.push(command);
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      });
      expect(result).toBeNull();
      expect(called).toEqual(['noop', 'next']);
      await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: before });
      await expect(execa('git', ['status', '--porcelain'], { cwd: root })).resolves.toMatchObject({ stdout: '' });
    }));

  // Covers: S4.3
  describe('build command authorization', () =>
    it('Refuse unauthorized edits', async () => {
      const root = await featureRepo();
      const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
      const result = await runBuildCommands({
        projectRoot: root,
        guardPath: join(root, '.git', 'command-guard.json'),
        slug: 'feature',
        entries: [{ name: 'edit', command: 'edit', timeoutSeconds: 1, commit: false }],
        runner: async () => {
          await writeFile(join(root, 'tracked.txt'), 'manual cleanup\n');
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      });
      expect(result).toMatchObject({
        kind: 'failed',
        retained: true,
        reason: 'command edited files without commit permission',
      });
      await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: before });
      await expect(execa('git', ['diff', '--cached', '--name-only'], { cwd: root })).resolves.toMatchObject({
        stdout: '',
      });
      await expect(execa('git', ['diff', '--name-only'], { cwd: root })).resolves.toMatchObject({
        stdout: 'tracked.txt',
      });
    }));

  // Covers: S5.2, task:12
  // Task citation: Reject mixed edits.
  describe('build command scope fences', () =>
    it.each([
      [
        'protected artifact',
        async (root: string) => {
          await writeFile(join(root, '.docs/plans/feature.md'), 'protected edit\n');
        },
      ],
      [
        'pipeline artifact',
        async (root: string) => {
          await writeFile(join(root, '.pipeline/state.json'), 'run-state edit\n');
        },
      ],
      [
        'unrelated tracked file outside feature diff',
        async (root: string) => {
          await writeFile(join(root, 'outside.txt'), 'unrelated edit\n');
        },
      ],
      [
        'untracked nested',
        async (root: string) => {
          await writeFile(join(root, 'nested-untracked.txt'), 'x');
        },
      ],
      [
        'deleted',
        async (root: string) => {
          await rm(join(root, 'tracked.txt'));
        },
      ],
      [
        'staged',
        async (root: string) => {
          await execa('git', ['add', 'tracked.txt'], { cwd: root });
        },
      ],
      [
        'mode change',
        async (root: string) => {
          await chmod(join(root, 'tracked.txt'), 0o755);
        },
      ],
      [
        'symbolic link',
        async (root: string) => {
          await symlink('tracked.txt', join(root, 'tracked-link'));
        },
      ],
    ])('Reject mixed edits', async (_kind, mix) => {
      const root = await featureRepo();
      const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
      const guard = join(root, '.git', 'command-guard.json');
      const result = await runBuildCommands({
        projectRoot: root,
        guardPath: guard,
        slug: 'feature',
        entries: [{ name: 'commit', command: 'commit', timeoutSeconds: 1, commit: true }],
        runner: async () => {
          await writeFile(join(root, 'tracked.txt'), 'candidate\n');
          await mix(root);
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      });
      expect(result).toMatchObject({
        kind: 'failed',
        reason: 'command edits are outside the frozen feature scope',
        retained: true,
      });
      await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: before });
      await expect(execa('git', ['diff', '--cached', '--name-only'], { cwd: root })).resolves.toMatchObject({
        stdout: _kind === 'staged' ? 'tracked.txt' : '',
      });
      if (
        _kind === 'protected artifact' ||
        _kind === 'pipeline artifact' ||
        _kind === 'unrelated tracked file outside feature diff'
      ) {
        await expect(execa('git', ['diff', '--name-only'], { cwd: root })).resolves.toMatchObject({
          stdout: expect.stringContaining(
            _kind === 'protected artifact'
              ? '.docs/plans/feature.md'
              : _kind === 'pipeline artifact'
                ? '.pipeline/state.json'
                : 'outside.txt',
          ),
        });
      }
      await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'retained' });
    }));

  // Covers: S5.3, task:13
  // Task citation: Fence stale results.
  describe('build command revision fences', () =>
    it('Fence stale results', async () => {
      const root = await featureRepo();
      await writeFile(join(root, 'tracked.txt'), 'candidate\n');
      const head = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
      await expect(
        commitEngineChange({
          worktree: root,
          slug: 'feature',
          pathspec: ['tracked.txt'],
          message: 'candidate',
          expectedHead: `${head}-stale`,
        }),
      ).resolves.toMatchObject({ kind: 'refused', reason: 'HEAD changed before command commit admission' });
      await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: head });
    }));

  it('Fence stale results: refuses hook-altered staged bytes before publishing the candidate', async () => {
    const root = await featureRepo();
    const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    const hooks = await mkdtemp(join(tmpdir(), 'build-command-hooks-'));
    roots.push(hooks);
    await execa('git', ['config', 'core.hooksPath', hooks], { cwd: root });
    await writeFile(
      join(hooks, 'prepare-commit-msg'),
      '#!/bin/sh\nprintf hook-bytes > tracked.txt\ngit add tracked.txt\n',
    );
    await chmod(join(hooks, 'prepare-commit-msg'), 0o755);
    await writeFile(join(root, 'tracked.txt'), 'candidate bytes\n');
    const blob = (await execa('git', ['hash-object', '--', 'tracked.txt'], { cwd: root })).stdout;

    await expect(
      commitEngineChange({
        worktree: root,
        slug: 'feature',
        pathspec: ['tracked.txt'],
        message: 'candidate',
        expectedContent: [{ path: 'tracked.txt', mode: '100644', blob }],
      }),
    ).resolves.toMatchObject({ kind: 'refused', reason: 'command commit hooks changed the admitted candidate' });
    await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: before });
    await expect(execa('git', ['show', 'HEAD:tracked.txt'], { cwd: root })).resolves.toMatchObject({
      stdout: 'feature',
    });
  });

  it('Fence stale results: leaves a hook-moved ref at the other writer tip and never publishes the candidate', async () => {
    const root = await featureRepo();
    const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    const other = (
      await execa('git', ['commit-tree', `${before}^{tree}`, '-p', before, '-m', 'other writer'], { cwd: root })
    ).stdout;
    const hooks = await mkdtemp(join(tmpdir(), 'build-command-hooks-'));
    roots.push(hooks);
    await execa('git', ['config', 'core.hooksPath', hooks], { cwd: root });
    await writeFile(join(hooks, 'prepare-commit-msg'), `#!/bin/sh\ngit update-ref HEAD ${other} ${before}\n`);
    await chmod(join(hooks, 'prepare-commit-msg'), 0o755);
    await writeFile(join(root, 'tracked.txt'), 'candidate bytes\n');

    await expect(
      commitEngineChange({ worktree: root, slug: 'feature', pathspec: ['tracked.txt'], message: 'candidate' }),
    ).resolves.toMatchObject({ kind: 'refused', reason: 'HEAD changed while command commit hooks ran' });
    await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: other });
    await expect(execa('git', ['show', 'HEAD:tracked.txt'], { cwd: root })).resolves.toMatchObject({
      stdout: 'feature',
    });
  });

  it('Fence stale results: refuses while a restack journal is moving refs', async () => {
    const root = await featureRepo();
    const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    const draft: RestackJournalDraft = {
      opId: 'build-command-fence' as RestackOpId,
      cause: 'feature-repair',
      committer: { name: 'Test', email: 'test@example.invalid', date: '2030-01-01T00:00:00Z' },
      dirtyPaths: [],
      refs: [],
      ranges: [],
      children: [],
    };
    const created = await createRestackJournal(root, 'feature', draft);
    if (created.kind !== 'created') throw new Error('journal setup failed');
    const moving = await writeRestackJournalBlob(root, { ...created.journal.journal, state: 'ready' });
    await execa('git', ['update-ref', journalRefFor('feature'), moving, created.journal.blob], { cwd: root });
    await writeFile(join(root, 'tracked.txt'), 'candidate bytes\n');

    await expect(
      commitEngineChange({ worktree: root, slug: 'feature', pathspec: ['tracked.txt'], message: 'candidate' }),
    ).resolves.toMatchObject({ kind: 'refused', reason: 'restack journal is moving refs' });
    await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: before });
    await expect(execa('git', ['show', 'HEAD:tracked.txt'], { cwd: root })).resolves.toMatchObject({
      stdout: 'feature',
    });
  });

  // Covers: S5.3, task:8, task:13
  it('refuses an edited result after the command switches branches at the frozen revision', async () => {
    const root = await featureRepo();
    const guard = join(root, '.git', 'command-guard.json');
    const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: guard,
      slug: 'feature',
      entries: [{ name: 'switch', command: 'switch', timeoutSeconds: 1, commit: true }],
      runner: async () => {
        await writeFile(join(root, 'tracked.txt'), 'candidate\n');
        await execa('git', ['checkout', '-b', 'other'], { cwd: root });
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    expect(result).toMatchObject({ kind: 'failed', reason: 'command changed branch or HEAD', retained: true });
    await expect(execa('git', ['rev-parse', 'refs/heads/feature'], { cwd: root })).resolves.toMatchObject({
      stdout: before,
    });
    await expect(execa('git', ['rev-parse', 'refs/heads/other'], { cwd: root })).resolves.toMatchObject({
      stdout: before,
    });
    await expect(execa('git', ['diff', '--name-only'], { cwd: root })).resolves.toMatchObject({
      stdout: 'tracked.txt',
    });
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'retained' });
  });

  // Covers: S5.2, task:8, task:10
  it('refuses a retargeted tracked symlink before staging and retains its guard', async () => {
    const root = await featureRepo();
    await symlink('tracked.txt', join(root, 'tracked-link'));
    await execa('git', ['add', 'tracked-link'], { cwd: root });
    await execa('git', ['commit', '-m', 'feature symlink'], { cwd: root });
    const before = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    const guard = join(root, '.git', 'command-guard.json');
    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: guard,
      slug: 'feature',
      entries: [{ name: 'retarget', command: 'retarget', timeoutSeconds: 1, commit: true }],
      runner: async () => {
        await unlink(join(root, 'tracked-link'));
        await symlink('other-target', join(root, 'tracked-link'));
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    expect(result).toMatchObject({
      kind: 'failed',
      reason: 'command edits are outside the frozen feature scope',
      retained: true,
    });
    await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: root })).resolves.toMatchObject({ stdout: before });
    await expect(execa('git', ['diff', '--cached', '--name-only'], { cwd: root })).resolves.toMatchObject({
      stdout: '',
    });
    await expect(execa('git', ['diff', '--name-only'], { cwd: root })).resolves.toMatchObject({
      stdout: 'tracked-link',
    });
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'retained' });
  });
});
