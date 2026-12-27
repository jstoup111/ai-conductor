// Covers: task:7, task:8, task:9, task:10, task:13
import { execFile as execFileCallback } from 'node:child_process';
import {
  chmod,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runCreate, runRegister } from '../../src/engine/registry-cli.js';
import { writeGitHooksAndWire } from '../../src/engine/worktree-prepare.js';

const execFile = promisify(execFileCallback);
const roots: string[] = [];
const registries: Array<string | undefined> = [];

afterEach(async () => {
  process.env.AI_CONDUCTOR_REGISTRY = registries.pop();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function git(root: string, args: string[]): Promise<string> {
  return (await execFile('git', args, { cwd: root })).stdout;
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'registration-hooks-'));
  roots.push(root);
  registries.push(process.env.AI_CONDUCTOR_REGISTRY);
  process.env.AI_CONDUCTOR_REGISTRY = join(root, 'registry.json');
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.email', 'registration-hook@example.test']);
  await git(root, ['config', 'user.name', 'Registration hook']);
  await writeFile(join(root, 'README.md'), 'base\n');
  await git(root, ['add', 'README.md']);
  await git(root, ['commit', '-qm', 'base']);
  return root;
}

async function rejectedCommit(
  root: string,
  args = ['commit', '--no-verify', '-m', 'runtime'],
  path = '.pipeline/task-status.json',
): Promise<string> {
  await mkdir(join(root, path, '..'), { recursive: true });
  await writeFile(join(root, path), '{}\n');
  await git(root, ['add', '-f', path]);
  try {
    await git(root, args);
  } catch (error) {
    return String((error as { stderr?: string }).stderr ?? '');
  }
  throw new Error('expected runtime guard to reject reserved path');
}

async function allowedCommit(root: string, name: string): Promise<void> {
  await writeFile(join(root, name), `${name}\n`);
  await git(root, ['add', name]);
  await git(root, ['commit', '-qm', `ordinary ${name}`]);
}

async function gitFailure(root: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  try {
    await execFile('git', args, { cwd: root, env: env ?? process.env });
  } catch (error) {
    return String((error as { stderr?: string }).stderr ?? '');
  }
  throw new Error(`expected git ${args.join(' ')} to fail`);
}

async function assetState(path: string): Promise<{ contents: Buffer; mode: number }> {
  const [contents, info] = await Promise.all([readFile(path), stat(path)]);
  return { contents, mode: info.mode & 0o7777 };
}

describe('registration runtime hooks', () => {
  // Covers: task:8, task:13
  it('admits ordinary commits and rejects runtime state in the primary, existing, and future linked checkouts', async () => {
    const root = await fixture();
    const existing = join(root, 'existing linked');
    await git(root, ['worktree', 'add', '-q', '-b', 'existing', existing]);

    expect(await runRegister(root)).toBe(0);
    await allowedCommit(root, 'ordinary-primary.txt');
    await allowedCommit(existing, 'ordinary-existing.txt');
    expect(await rejectedCommit(root, undefined, '.memory/index.md')).toContain('.memory/index.md');
    expect(await rejectedCommit(existing, undefined, '.memory/index.md')).toContain('.memory/index.md');

    const future = join(root, 'future linked');
    await git(root, ['worktree', 'add', '-q', '-b', 'future', future]);
    await allowedCommit(future, 'ordinary-future.txt');
    // Both the ordinary operator command and the direct-skill --no-verify
    // shape reach prepare-commit-msg and name the staged memory path.
    expect(await rejectedCommit(future, ['commit', '-m', 'operator runtime'], '.memory/index.md')).toContain(
      '.memory/index.md',
    );
    expect(
      await rejectedCommit(future, ['commit', '--no-verify', '-m', 'direct skill runtime'], '.memory/index.md'),
    ).toContain('.memory/index.md');

    const records = JSON.parse(await readFile(process.env.AI_CONDUCTOR_REGISTRY!, 'utf8')) as unknown[];
    expect(records).toHaveLength(1);
  });

  // Covers: task:8, rem-as-built-rem-bounded-managed-refresh
  it('refreshes only prepared commit hooks while retaining every other managed asset and configuration', async () => {
    const root = await fixture();
    const prepared = join(root, 'prepared');
    await git(root, ['worktree', 'add', '-q', '-b', 'prepared', prepared]);
    await writeGitHooksAndWire(prepared);
    const preparedHooks = await git(prepared, ['config', '--worktree', '--get', 'core.hooksPath']);
    expect(preparedHooks).toContain('.pipeline/git-hooks');
    const hooksRoot = join(prepared, '.pipeline', 'git-hooks');
    await writeFile(join(hooksRoot, 'pre-commit'), '# stale generated hook\n', { mode: 0o700 });
    await writeFile(join(hooksRoot, 'prepare-commit-msg'), '# stale prepare hook\n', { mode: 0o700 });
    await writeFile(join(hooksRoot, 'commit-msg'), '# stale commit hook\n', { mode: 0o700 });
    // These assets belong to worktree preparation, not registration refresh.
    const untouched = [
      join(hooksRoot, 'reference-transaction'),
      join(hooksRoot, 'pre-push'),
      join(prepared, '.pipeline', 'bin', 'git'),
      join(hooksRoot, '.owned-by-ai-conductor-runtime-guard'),
    ];
    for (const path of untouched) await writeFile(path, `sentinel ${path}\n`, { mode: 0o700 });
    const before = await Promise.all(untouched.map(assetState));

    expect(await runRegister(root)).toBe(0);
    expect(await git(prepared, ['config', '--worktree', '--get', 'core.hooksPath'])).toBe(preparedHooks);
    expect(await readFile(join(prepared, '.pipeline', 'git-hooks', 'pre-commit'), 'utf8')).not.toContain(
      'stale generated hook',
    );
    for (const name of ['pre-commit', 'prepare-commit-msg', 'commit-msg']) {
      const refreshed = await assetState(join(hooksRoot, name));
      expect(refreshed.contents.toString()).toContain('CONDUCT_ENGINE_COMMIT');
      expect(refreshed.mode).toBe(0o755);
    }
    await expect(Promise.all(untouched.map(assetState))).resolves.toEqual(before);
    expect(await rejectedCommit(prepared, undefined, '.memory/index.md')).toContain('.memory/index.md');
    expect(await git(root, ['config', '--get', 'core.hooksPath'])).not.toContain('.pipeline/git-hooks');
  });

  // Covers: task:8, task:9
  it('delegates standard post-rewrite and post-index-change hooks after registration', async () => {
    const root = await fixture();
    const hooks = join(root, 'standard-hooks');
    const rewritten = join(root, 'rewritten');
    const indexChanged = join(root, 'index-changed');
    await mkdir(hooks);
    await writeFile(
      join(hooks, 'post-rewrite'),
      `#!/usr/bin/env bash\nprintf rewrite > ${JSON.stringify(rewritten)}\n`,
      {
        mode: 0o755,
      },
    );
    await writeFile(
      join(hooks, 'post-index-change'),
      `#!/usr/bin/env bash\nprintf '%s' "$*" > ${JSON.stringify(indexChanged)}\n`,
      { mode: 0o755 },
    );
    await git(root, ['config', 'core.hooksPath', hooks]);
    expect(await runRegister(root)).toBe(0);

    await writeFile(join(root, 'rewrite.txt'), 'rewrite\n');
    await git(root, ['add', 'rewrite.txt']);
    await git(root, ['commit', '-qm', 'rewrite']);
    await git(root, ['commit', '--amend', '--no-edit']);
    await git(root, ['update-index', '--add', 'README.md']);

    expect(await readFile(rewritten, 'utf8')).toBe('rewrite');
    expect(await readFile(indexChanged, 'utf8')).not.toBe('');
  });

  // Covers: task:6, task:8, task:12
  it('reconciles a primary worktree-scoped hook path at worktree scope and delegates it', async () => {
    const root = await fixture();
    const hooks = join(root, 'primary-worktree-hooks');
    const calls = join(root, 'primary-worktree-calls');
    await mkdir(hooks);
    await git(root, ['config', 'extensions.worktreeConfig', 'true']);
    await git(root, ['config', '--worktree', 'core.hooksPath', hooks]);
    await writeFile(join(hooks, 'pre-commit'), `#!/usr/bin/env bash\nprintf called >> ${JSON.stringify(calls)}\n`, {
      mode: 0o755,
    });

    expect(await runRegister(root)).toBe(0);
    expect(await git(root, ['config', '--show-scope', '--get', 'core.hooksPath'])).toMatch(/^worktree\t/);
    await allowedCommit(root, 'primary-worktree.txt');
    expect(await readFile(calls, 'utf8')).toBe('called');
    expect(await rejectedCommit(root)).toContain('.pipeline/task-status.json');
  });

  // Covers: task:8, task:12
  it('installs an inherited guard for linked worktrees created after a primary worktree override', async () => {
    const root = await fixture();
    const hooks = join(root, 'primary-only-hooks');
    await mkdir(hooks);
    await git(root, ['config', 'extensions.worktreeConfig', 'true']);
    await git(root, ['config', '--worktree', 'core.hooksPath', hooks]);

    expect(await runRegister(root)).toBe(0);
    const future = join(root, 'future-after-primary-override');
    await git(root, ['worktree', 'add', '-q', '-b', 'future-after-primary-override', future]);
    expect(await rejectedCommit(future)).toContain('.pipeline/task-status.json');
  });

  // Covers: task:6, task:9
  it('preserves Git empty and home-prefixed hook configuration semantics', async () => {
    const emptyRoot = await fixture();
    const defaultHookCalls = join(emptyRoot, 'default-hook-calls');
    await writeFile(
      join(emptyRoot, '.git', 'hooks', 'pre-commit'),
      `#!/usr/bin/env bash\nprintf default >> ${JSON.stringify(defaultHookCalls)}\n`,
      { mode: 0o755 },
    );
    await git(emptyRoot, ['config', 'core.hooksPath', '']);
    await allowedCommit(emptyRoot, 'before-empty-registration.txt');
    await expect(readFile(defaultHookCalls, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await runRegister(emptyRoot)).toBe(0);
    await allowedCommit(emptyRoot, 'after-empty-registration.txt');
    await expect(readFile(defaultHookCalls, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    const tildeRoot = await fixture();
    const home = await mkdtemp(join(tmpdir(), 'registration-hooks-home-'));
    roots.push(home);
    const hooks = join(home, 'hooks');
    const calls = join(tildeRoot, 'tilde-hook-calls');
    await mkdir(hooks);
    await writeFile(join(hooks, 'pre-commit'), `#!/usr/bin/env bash\nprintf called >> ${JSON.stringify(calls)}\n`, {
      mode: 0o755,
    });
    const previousHome = process.env.HOME;
    process.env.HOME = home;
    try {
      await git(tildeRoot, ['config', 'core.hooksPath', '~/hooks']);
      await allowedCommit(tildeRoot, 'before-tilde-registration.txt');
      expect(await readFile(calls, 'utf8')).toBe('called');
      await writeFile(calls, '');
      expect(await runRegister(tildeRoot)).toBe(0);
      await allowedCommit(tildeRoot, 'after-tilde-registration.txt');
      expect(await readFile(calls, 'utf8')).toBe('called');
    } finally {
      process.env.HOME = previousHome;
    }
  });

  // Covers: task:6, task:8
  it('does not mistake a project directory ending in .pipeline/git-hooks for prepared ownership', async () => {
    const root = await fixture();
    const linked = join(root, 'project-owned-linked');
    await git(root, ['worktree', 'add', '-q', '-b', 'project-owned-linked', linked]);
    const hooks = join(linked, 'project-owned.pipeline', 'git-hooks');
    const calls = join(linked, 'project-owned-calls');
    await mkdir(hooks, { recursive: true });
    await writeFile(join(hooks, 'pre-commit'), `#!/usr/bin/env bash\nprintf called > ${JSON.stringify(calls)}\n`, {
      mode: 0o755,
    });
    const original = await readFile(join(hooks, 'pre-commit'));
    await git(linked, ['config', 'extensions.worktreeConfig', 'true']);
    await git(linked, ['config', '--worktree', 'core.hooksPath', hooks]);

    expect(await runRegister(root)).toBe(0);
    await allowedCommit(linked, 'project-owned.txt');
    expect(await readFile(calls, 'utf8')).toBe('called');
    expect(await readFile(join(hooks, 'pre-commit'))).toEqual(original);
  });

  // Covers: task:7, task:9
  it('delegates executable project checks once, preserves their bytes and vetoes, and rechecks their staged changes', async () => {
    const root = await fixture();
    const hooks = join(root, 'project hooks; literal');
    const calls = join(root, 'project-hook-calls');
    await mkdir(hooks);
    await writeFile(
      join(hooks, 'pre-commit'),
      [
        '#!/usr/bin/env bash',
        `printf 'called\\n' >> ${JSON.stringify(calls)}`,
        'git add -f .pipeline/task-status.json',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    await chmod(join(hooks, 'pre-commit'), 0o755);
    const original = await readFile(join(hooks, 'pre-commit'));
    await git(root, ['config', 'core.hooksPath', 'project hooks; literal']);
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'task-status.json'), '{}\n');

    expect(await runRegister(root)).toBe(0);
    // A repeat must retain the project path in data rather than treating the
    // first wrapper as the next delegate (which would nest or double-run it).
    expect(await runRegister(root)).toBe(0);
    await writeFile(join(root, 'allowed.txt'), 'allowed\n');
    await git(root, ['add', 'allowed.txt']);
    try {
      await git(root, ['commit', '-m', 'project stages runtime state']);
      throw new Error('expected delegated staged runtime state to be rejected');
    } catch (error) {
      expect(String((error as { stderr?: string }).stderr ?? '')).toContain('.pipeline/task-status.json');
    }
    expect((await readFile(calls, 'utf8')).trim().split('\n')).toHaveLength(1);
    expect(await readFile(join(hooks, 'pre-commit'))).toEqual(original);

    await git(root, ['reset']);
    await writeFile(
      join(hooks, 'pre-commit'),
      `#!/usr/bin/env bash\nprintf veto >> ${JSON.stringify(calls)}\nexit 23\n`,
      { mode: 0o755 },
    );
    await git(root, ['add', 'allowed.txt']);
    const beforeVeto = (await git(root, ['rev-parse', 'HEAD'])).trim();
    let vetoFailure: { code?: unknown } | undefined;
    try {
      await git(root, ['commit', '-m', 'project veto']);
    } catch (error) {
      vetoFailure = error as { code?: unknown };
    }
    expect(typeof vetoFailure?.code).toBe('number');
    expect(vetoFailure?.code).not.toBe(0);
    expect(await readFile(calls, 'utf8')).toContain('veto');
    expect(await git(root, ['rev-parse', 'HEAD'])).toBe(`${beforeVeto}\n`);
    expect(await git(root, ['status', '--short'])).toContain('allowed.txt');
  });

  // Covers: task:7, rem-as-built-rem-callback-recheck
  it.each(['prepare-commit-msg', 'commit-msg'] as const)(
    'rechecks runtime paths staged by a successful ordinary %s callback',
    async (hookName) => {
      const root = await fixture();
      const hooks = join(root, 'post-callback-hooks');
      const calls = join(root, `${hookName}-calls`);
      await mkdir(hooks);
      await mkdir(join(root, '.pipeline'), { recursive: true });
      await writeFile(join(root, '.pipeline', 'task-status.json'), '{}\n');
      await writeFile(
        join(hooks, hookName),
        `#!/usr/bin/env bash\nprintf called >> ${JSON.stringify(calls)}\ngit add -f .pipeline/task-status.json\n`,
        { mode: 0o755 },
      );
      await git(root, ['config', 'core.hooksPath', hooks]);
      expect(await runRegister(root)).toBe(0);
      const before = (await git(root, ['rev-parse', 'HEAD'])).trim();
      await writeFile(join(root, `${hookName}.txt`), 'valid\n');
      await git(root, ['add', `${hookName}.txt`]);

      expect(await gitFailure(root, ['commit', '-m', `callback ${hookName}`])).toContain('.pipeline/task-status.json');
      expect(await readFile(calls, 'utf8')).toBe('called');
      expect((await git(root, ['rev-parse', 'HEAD'])).trim()).toBe(before);

      await git(root, ['reset']);
      await writeFile(join(hooks, hookName), `#!/usr/bin/env bash\nprintf clean >> ${JSON.stringify(calls)}\n`, {
        mode: 0o755,
      });
      await git(root, ['add', `${hookName}.txt`]);
      await git(root, ['commit', '-m', `clean callback ${hookName}`]);
      expect(await readFile(calls, 'utf8')).toBe('calledclean');
    },
  );

  // Covers: task:7
  it('does not execute non-executable or shell-looking hook paths, and invokes an executable delegate exactly once', async () => {
    const root = await fixture();
    const hooks = join(root, 'hooks;$(touch injected)');
    const observed = join(root, 'observed.json');
    await mkdir(hooks);
    const nonExecutableSideEffect = join(root, 'non-executable-ran');
    await writeFile(
      join(hooks, 'pre-commit'),
      `#!/usr/bin/env bash\nprintf ran > ${JSON.stringify(nonExecutableSideEffect)}\n`,
      { mode: 0o644 },
    );
    await git(root, ['config', 'core.hooksPath', 'hooks;$(touch injected)']);
    expect(await runRegister(root)).toBe(0);
    await allowedCommit(root, 'non-executable.txt');
    await expect(readFile(join(root, 'injected'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(nonExecutableSideEffect, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    await writeFile(
      join(hooks, 'pre-commit'),
      ['#!/usr/bin/env bash', `printf ran >> ${JSON.stringify(observed)}`, ''].join('\n'),
      { mode: 0o755 },
    );
    await chmod(join(hooks, 'pre-commit'), 0o755);
    await allowedCommit(root, 'executable.txt');
    expect(await readFile(observed, 'utf8')).toBe('ran');
  });

  // Covers: task:9
  it('passes Git pre-push arguments and stdin unchanged to the executable project delegate', async () => {
    const root = await fixture();
    const remote = join(root, 'remote.git');
    const hooks = join(root, 'push-hooks');
    const argsFile = join(root, 'push-args');
    const inputFile = join(root, 'push-input');
    await git(root, ['init', '--bare', '-q', remote]);
    await mkdir(hooks);
    await writeFile(
      join(hooks, 'pre-push'),
      [
        '#!/usr/bin/env bash',
        `printf '%s\\n' "$@" > ${JSON.stringify(argsFile)}`,
        `cat > ${JSON.stringify(inputFile)}`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    await git(root, ['config', 'core.hooksPath', hooks]);
    await git(root, ['remote', 'add', 'origin', remote]);
    expect(await runRegister(root)).toBe(0);
    expect((await git(root, ['config', '--get', 'core.hooksPath'])).trim()).toBe(
      join(root, '.git', 'ai-conductor', 'runtime-commit-guard', 'hooks'),
    );

    const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
    await git(root, ['push', 'origin', 'main']);
    expect(await readFile(argsFile, 'utf8')).toBe(`origin\n${remote}\n`);
    expect(await readFile(inputFile, 'utf8')).toBe(`refs/heads/main ${head} refs/heads/main ${'0'.repeat(40)}\n`);
  });

  // Covers: task:9
  it('preserves default, absolute, relative, and worktree-specific delegates exactly once across repeat adoption', async () => {
    const root = await fixture();
    const absoluteCheckout = join(root, 'absolute-checkout');
    const relativeCheckout = join(root, 'relative-checkout');
    await git(root, ['worktree', 'add', '-q', '-b', 'absolute-checkout', absoluteCheckout]);
    await git(root, ['worktree', 'add', '-q', '-b', 'relative-checkout', relativeCheckout]);
    await git(root, ['config', 'extensions.worktreeConfig', 'true']);

    const defaultCalls = join(root, 'default-calls');
    const input = join(root, 'commit-msg-input');
    const defaultHooks = join(root, '.git', 'hooks');
    await writeFile(
      join(defaultHooks, 'pre-commit'),
      `#!/usr/bin/env bash\nprintf default >> ${JSON.stringify(defaultCalls)}\n`,
      { mode: 0o755 },
    );
    await writeFile(join(defaultHooks, 'commit-msg'), `#!/usr/bin/env bash\ncat "$1" > ${JSON.stringify(input)}\n`, {
      mode: 0o755,
    });

    const absoluteHooks = join(root, 'absolute hooks');
    const relativeHooks = join(relativeCheckout, 'relative hooks');
    const absoluteCalls = join(root, 'absolute-calls');
    const relativeCalls = join(root, 'relative-calls');
    await mkdir(absoluteHooks);
    await mkdir(relativeHooks);
    await writeFile(
      join(absoluteHooks, 'pre-commit'),
      `#!/usr/bin/env bash\nprintf absolute >> ${JSON.stringify(absoluteCalls)}\n`,
      { mode: 0o755 },
    );
    await writeFile(
      join(relativeHooks, 'pre-commit'),
      `#!/usr/bin/env bash\nprintf relative >> ${JSON.stringify(relativeCalls)}\n`,
      { mode: 0o755 },
    );
    await git(absoluteCheckout, ['config', '--worktree', 'core.hooksPath', absoluteHooks]);
    await git(relativeCheckout, ['config', '--worktree', 'core.hooksPath', 'relative hooks']);
    const originals = await Promise.all([
      readFile(join(defaultHooks, 'pre-commit')),
      readFile(join(defaultHooks, 'commit-msg')),
      readFile(join(absoluteHooks, 'pre-commit')),
      readFile(join(relativeHooks, 'pre-commit')),
    ]);

    expect(await runRegister(root)).toBe(0);
    expect(await runRegister(root)).toBe(0);
    await allowedCommit(root, 'default-delegate.txt');
    await allowedCommit(absoluteCheckout, 'absolute-delegate.txt');
    await allowedCommit(relativeCheckout, 'relative-delegate.txt');
    expect(await readFile(defaultCalls, 'utf8')).toBe('default');
    expect(await readFile(absoluteCalls, 'utf8')).toBe('absolute');
    expect(await readFile(relativeCalls, 'utf8')).toBe('relative');
    expect(await readFile(input, 'utf8')).toContain('ordinary default-delegate.txt');
    await expect(
      Promise.all([
        readFile(join(defaultHooks, 'pre-commit')),
        readFile(join(defaultHooks, 'commit-msg')),
        readFile(join(absoluteHooks, 'pre-commit')),
        readFile(join(relativeHooks, 'pre-commit')),
      ]),
    ).resolves.toEqual(originals);
  });

  // Covers: task:8, task:9
  it('keeps an inherited relative delegate in each checkout context, including a future worktree', async () => {
    const root = await fixture();
    const existing = join(root, 'relative-existing');
    await git(root, ['worktree', 'add', '-q', '-b', 'relative-existing', existing]);
    await git(root, ['config', 'core.hooksPath', 'project-hooks']);
    const calls = join(root, 'relative-delegate-calls');
    for (const [checkout, label] of [
      [root, 'primary'],
      [existing, 'existing'],
    ] as const) {
      await mkdir(join(checkout, 'project-hooks'));
      await writeFile(
        join(checkout, 'project-hooks', 'pre-commit'),
        [
          '#!/usr/bin/env bash',
          `printf ${JSON.stringify(`${label}\\n`)} >> ${JSON.stringify(calls)}`,
          'test ! -f project-hooks/veto',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
    }
    expect(await runRegister(root)).toBe(0);
    const future = join(root, 'relative-future');
    await git(root, ['worktree', 'add', '-q', '-b', 'relative-future', future]);
    await mkdir(join(future, 'project-hooks'));
    await writeFile(
      join(future, 'project-hooks', 'pre-commit'),
      [
        '#!/usr/bin/env bash',
        `printf 'future\\n' >> ${JSON.stringify(calls)}`,
        'test ! -f project-hooks/veto',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    await allowedCommit(root, 'relative-primary.txt');
    await allowedCommit(existing, 'relative-existing.txt');
    await allowedCommit(future, 'relative-future.txt');
    expect(await readFile(calls, 'utf8')).toBe('primary\nexisting\nfuture\n');

    for (const [checkout, name] of [
      [root, 'primary-veto.txt'],
      [existing, 'existing-veto.txt'],
      [future, 'future-veto.txt'],
    ] as const) {
      await writeFile(join(checkout, 'project-hooks', 'veto'), 'veto\n');
      await writeFile(join(checkout, name), 'veto\n');
      await git(checkout, ['add', name]);
      await expect(git(checkout, ['commit', '-m', `veto ${name}`])).rejects.toBeDefined();
      await git(checkout, ['reset', '-q', name]);
    }
  });

  // Covers: task:10
  it('recognizes only the exact engine bookkeeping marker in ordinary and prepared checkouts, without bypassing project vetoes', async () => {
    const root = await fixture();
    expect(await runRegister(root)).toBe(0);
    const prepared = join(root, 'prepared-marker');
    await git(root, ['worktree', 'add', '-q', '-b', 'prepared-marker', prepared]);
    await writeGitHooksAndWire(prepared);
    for (const checkout of [root, prepared]) {
      for (const marker of [undefined, '0', 'true']) {
        await mkdir(join(checkout, '.memory'), { recursive: true });
        await writeFile(join(checkout, '.memory', 'index.md'), `${marker ?? 'unset'}\n`);
        await git(checkout, ['add', '-f', '.memory/index.md']);
        const stderr = await gitFailure(
          checkout,
          ['commit', '--no-verify', '-m', marker ?? 'unset'],
          marker === undefined
            ? { ...process.env, CONDUCT_ENGINE_COMMIT: undefined }
            : { ...process.env, CONDUCT_ENGINE_COMMIT: marker },
        );
        expect(stderr).toContain('.memory/index.md');
        await git(checkout, ['reset', '-q', '.memory/index.md']);
      }
      await writeFile(join(checkout, '.memory', 'index.md'), 'allowed\n');
      await git(checkout, ['add', '-f', '.memory/index.md']);
      await expect(
        execFile('git', ['commit', '--no-verify', '-m', 'one'], {
          cwd: checkout,
          env: { ...process.env, CONDUCT_ENGINE_COMMIT: '1' },
        }),
      ).resolves.toBeDefined();
    }

    const veto = join(root, 'veto-hooks');
    await mkdir(veto);
    await writeFile(join(veto, 'pre-commit'), '#!/usr/bin/env bash\nexit 23\n', { mode: 0o755 });
    await git(root, ['config', 'core.hooksPath', veto]);
    expect(await runRegister(root)).toBe(0);
    await writeFile(join(root, 'marker-veto.txt'), 'veto\n');
    await git(root, ['add', 'marker-veto.txt']);
    await gitFailure(root, ['commit', '-m', 'veto'], { ...process.env, CONDUCT_ENGINE_COMMIT: '1' });
    expect(await git(root, ['status', '--short'])).toContain('marker-veto.txt');
  });

  // Covers: task:11, task:12
  it('refuses unsafe links without publishing, and recovers a safely stale interrupted activation', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    const redirected = join(root, 'redirected');
    await mkdir(redirected);
    await symlink(redirected, join(root, '.git', 'ai-conductor'));

    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await runRegister(root)).toBe(1);
      expect(errors).toHaveBeenCalledWith(
        expect.stringContaining(`unsafe symlink at ${join(root, '.git', 'ai-conductor')}`),
      );
    } finally {
      errors.mockRestore();
    }
    await expect(readFile(registry, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(redirected)).toEqual([]);

    await rm(join(root, '.git', 'ai-conductor'));
    const projectHooks = join(root, 'interrupted-project-hooks');
    const projectCalls = join(root, 'interrupted-project-calls');
    await mkdir(projectHooks);
    await writeFile(
      join(projectHooks, 'pre-commit'),
      `#!/usr/bin/env bash\nprintf called >> ${JSON.stringify(projectCalls)}\n`,
      { mode: 0o755 },
    );
    await git(root, ['config', 'core.hooksPath', projectHooks]);
    const lock = join(root, '.git', 'ai-conductor', 'runtime-commit-guard', 'activation.lock');
    await mkdir(lock, { recursive: true });
    const stale = new Date(Date.now() - 10 * 60_000);
    await utimes(lock, stale, stale);
    expect(await runRegister(root)).toBe(0);
    expect(await rejectedCommit(root)).toContain('.pipeline/task-status.json');
    await git(root, ['reset', '-q', '.pipeline/task-status.json']);
    await allowedCommit(root, 'after-interruption.txt');
    expect(await readFile(projectCalls, 'utf8')).toBe('called');
    const records = JSON.parse(await readFile(registry, 'utf8')) as unknown[];
    expect(records).toHaveLength(1);
  });

  // Covers: task:12
  it('does not steal an active owner and safely recovers a stale lock without nesting delegates', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    const projectHooks = join(root, 'project-hooks');
    await mkdir(projectHooks);
    await writeFile(join(projectHooks, 'pre-commit'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
    await git(root, ['config', 'core.hooksPath', projectHooks]);
    const lock = join(root, '.git', 'ai-conductor', 'runtime-commit-guard', 'activation.lock');
    await mkdir(lock, { recursive: true });
    expect(await runRegister(root)).toBe(1);
    expect((await git(root, ['config', '--get', 'core.hooksPath'])).trim()).toBe(projectHooks);
    await expect(readFile(registry, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    const stale = new Date(Date.now() - 10 * 60_000);
    await utimes(lock, stale, stale);
    expect(await runRegister(root)).toBe(0);
    expect(await runRegister(root)).toBe(0);
    const common = (await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    const original = await readFile(
      join(common, 'ai-conductor', 'runtime-commit-guard', 'original-hooks-path'),
      'utf8',
    );
    expect(original.trim()).toBe(projectHooks);
  });

  // Covers: task:11
  it('refuses recursive and storage-failed activation without publishing or touching an existing hook', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    await writeFile(registry, '[]\n');
    const beforeRegistry = await readFile(registry, 'utf8');
    const common = (await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    await git(root, ['config', 'core.hooksPath', join(common, 'ai-conductor', 'runtime-commit-guard', 'hooks')]);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await runRegister(root)).toBe(1);
      expect(errors).toHaveBeenCalledWith(
        expect.stringContaining(
          `recursive hook destination ${join(common, 'ai-conductor', 'runtime-commit-guard', 'hooks')}`,
        ),
      );
      expect(errors).toHaveBeenCalledWith(
        expect.stringContaining('restore an external project hook path before retrying'),
      );
    } finally {
      errors.mockRestore();
    }
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);

    // A lexical alias to an owned generated directory must be caught before
    // registration can rewrite it into a self-delegating wrapper.
    const installRoot = join(common, 'ai-conductor', 'runtime-commit-guard');
    const generatedHooks = join(installRoot, 'hooks');
    const alias = join(root, 'generated-hook-alias');
    await mkdir(generatedHooks, { recursive: true });
    await writeFile(join(installRoot, '.owned-by-ai-conductor-runtime-guard'), 'owned\n');
    await symlink(generatedHooks, alias);
    await git(root, ['config', 'core.hooksPath', alias]);
    const aliasErrors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await runRegister(root)).toBe(1);
      expect(aliasErrors).toHaveBeenCalledWith(expect.stringContaining(`recursive hook destination ${alias}`));
      expect(aliasErrors).toHaveBeenCalledWith(expect.stringContaining('restore an external project hook path'));
    } finally {
      aliasErrors.mockRestore();
    }
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);

    const calls = join(root, 'existing-hook-calls');
    const hooks = join(root, 'existing-hooks');
    await mkdir(hooks);
    await writeFile(join(hooks, 'pre-commit'), `#!/usr/bin/env bash\nprintf called > ${JSON.stringify(calls)}\n`, {
      mode: 0o755,
    });
    await git(root, ['config', 'core.hooksPath', hooks]);
    const failedAsset = join(installRoot, 'hooks', 'pre-commit');
    // This is below the real activation boundary, so it reaches the real
    // snapshot/write path while remaining independent of the test host's uid.
    await mkdir(failedAsset, { recursive: true });
    const storageErrors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await runRegister(root)).toBe(1);
      expect(storageErrors).toHaveBeenCalledWith(expect.stringContaining(failedAsset));
      expect(storageErrors).toHaveBeenCalledWith(expect.stringContaining('EISDIR'));
      expect(storageErrors).toHaveBeenCalledWith(expect.stringContaining('restore write permission or free space'));
    } finally {
      storageErrors.mockRestore();
    }
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);
    await expect(readFile(calls, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(hooks, 'pre-commit'), 'utf8')).toContain('printf called');
    await allowedCommit(root, 'after-storage-failure.txt');
    expect(await readFile(calls, 'utf8')).toBe('called');
  });

  // Covers: task:11
  it('refuses an unowned installation collision without publishing or writing through its target', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    const common = (await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    const installRoot = join(common, 'ai-conductor', 'runtime-commit-guard');
    await mkdir(installRoot, { recursive: true });
    const collision = join(installRoot, 'unowned');
    await writeFile(collision, 'do not replace\n');
    expect(await runRegister(root)).toBe(1);
    expect(await readFile(collision, 'utf8')).toBe('do not replace\n');
    await expect(readFile(registry, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // Covers: task:12
  it('rolls back a failed registry publication while preserving a concurrent hook-path edit', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    await writeFile(registry, '[]\n');
    const beforeRegistry = await readFile(registry, 'utf8');
    const original = join(root, 'original-hooks');
    await mkdir(original);
    await git(root, ['config', 'core.hooksPath', original]);

    const concurrent = join(root, 'concurrent-hooks');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(
        await runRegister(root, {
          upsertProject: async () => {
            await git(root, ['config', 'core.hooksPath', concurrent]);
            throw new Error('plain registry publication failure');
          },
        }),
      ).toBe(1);
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('plain registry publication failure'));
      expect(errors).toHaveBeenCalledWith(expect.stringContaining(`registry publication at ${registry}`));
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('Correct the cause and rerun registration'));
    } finally {
      errors.mockRestore();
    }
    expect((await git(root, ['config', '--get', 'core.hooksPath'])).trim()).toBe(concurrent);
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);
  });

  // Covers: task:12
  it('restores changed primary and linked checkouts after a later Git update fails with recovery guidance', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    await writeFile(registry, '[]\n');
    const beforeRegistry = await readFile(registry, 'utf8');
    const linked = join(root, 'later-update-fails');
    await git(root, ['worktree', 'add', '-q', '-b', 'later-update-fails', linked]);
    await git(root, ['config', 'extensions.worktreeConfig', 'true']);

    const calls = join(root, 'restored-project-checks');
    const primaryHooks = join(root, 'primary-project-hooks');
    const linkedHooks = join(linked, 'linked-project-hooks');
    await mkdir(primaryHooks);
    await mkdir(linkedHooks);
    await writeFile(
      join(primaryHooks, 'pre-commit'),
      `#!/usr/bin/env bash\nprintf 'primary\\n' >> ${JSON.stringify(calls)}\n`,
      { mode: 0o755 },
    );
    await writeFile(
      join(linkedHooks, 'pre-commit'),
      `#!/usr/bin/env bash\nprintf 'linked\\n' >> ${JSON.stringify(calls)}\n`,
      { mode: 0o755 },
    );
    await git(root, ['config', '--local', 'core.hooksPath', primaryHooks]);
    await git(linked, ['config', '--worktree', 'core.hooksPath', linkedHooks]);

    const shim = join(root, 'fail-linked-git-update');
    const marker = join(root, 'linked-config-failed');
    const realGit = (await execFile('sh', ['-c', 'command -v git'])).stdout.trim();
    await mkdir(shim);
    await writeFile(
      join(shim, 'git'),
      [
        '#!/bin/sh',
        `if [ "$1" = "-C" ] && [ "$2" = ${JSON.stringify(linked)} ] && [ "$3" = "config" ] && [ "$4" = "--worktree" ] && [ "$5" = "core.hooksPath" ] && [ ! -e ${JSON.stringify(marker)} ]; then`,
        `  : > ${JSON.stringify(marker)}`,
        '  echo "injected linked checkout config failure" >&2',
        '  exit 73',
        'fi',
        `exec ${JSON.stringify(realGit)} "$@"`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const originalPath = process.env.PATH;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      process.env.PATH = `${shim}:${originalPath ?? ''}`;
      expect(await runRegister(root)).toBe(1);
      expect(errors).toHaveBeenCalledWith(expect.stringContaining(linked));
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('injected linked checkout config failure'));
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('earlier changes were restored'));
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('Correct the cause and rerun registration'));
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      errors.mockRestore();
    }
    expect((await git(root, ['config', '--local', '--get', 'core.hooksPath'])).trim()).toBe(primaryHooks);
    expect((await git(linked, ['config', '--worktree', '--get', 'core.hooksPath'])).trim()).toBe(linkedHooks);
    await allowedCommit(root, 'primary-restored.txt');
    await allowedCommit(linked, 'linked-restored.txt');
    expect(await readFile(calls, 'utf8')).toBe('primary\nlinked\n');
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);
  });

  // Covers: task:12
  it('restores the original scoped hook setting and delegate when registry publication fails', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    await writeFile(registry, '[]\n');
    const beforeRegistry = await readFile(registry, 'utf8');
    const hooks = join(root, 'rollback-hooks');
    const calls = join(root, 'rollback-calls');
    await mkdir(hooks);
    await git(root, ['config', 'extensions.worktreeConfig', 'true']);
    await git(root, ['config', '--worktree', 'core.hooksPath', hooks]);
    await writeFile(join(hooks, 'pre-commit'), `#!/usr/bin/env bash\nprintf called > ${JSON.stringify(calls)}\n`, {
      mode: 0o755,
    });

    expect(
      await runRegister(root, {
        upsertProject: async () => {
          throw new Error('simulated registry publication failure');
        },
      }),
    ).toBe(1);
    expect(await git(root, ['config', '--show-scope', '--get', 'core.hooksPath'])).toBe(`worktree\t${hooks}\n`);
    await allowedCommit(root, 'rollback.txt');
    expect(await readFile(calls, 'utf8')).toBe('called');
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);
  });

  // Covers: task:rem-as-built-rem-reversible-asset-refresh
  it('restores a failed prepared refresh while preserving a concurrent hook edit', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    await writeFile(registry, '[]\n');
    const beforeRegistry = await readFile(registry, 'utf8');
    const prepared = join(root, 'prepared-refresh-rollback');
    await git(root, ['worktree', 'add', '-q', '-b', 'prepared-refresh-rollback', prepared]);
    await writeGitHooksAndWire(prepared);
    const hooks = join(prepared, '.pipeline', 'git-hooks');
    const preCommit = join(hooks, 'pre-commit');
    const prepareCommitMsg = join(hooks, 'prepare-commit-msg');
    const commitMsg = join(hooks, 'commit-msg');
    await writeFile(preCommit, '# old pre-commit\n', { mode: 0o700 });
    await writeFile(prepareCommitMsg, '# old prepare-commit-msg\n', { mode: 0o700 });
    await writeFile(commitMsg, '# old commit-msg\n', { mode: 0o700 });
    const originalPrepare = await assetState(prepareCommitMsg);
    const originalCommit = await assetState(commitMsg);

    expect(
      await runRegister(root, {
        upsertProject: async () => {
          await writeFile(preCommit, '# concurrent pre-commit edit\n', { mode: 0o700 });
          await chmod(preCommit, 0o700);
          throw new Error('plain publication failure');
        },
      }),
    ).toBe(1);
    expect(await assetState(preCommit)).toEqual({
      contents: Buffer.from('# concurrent pre-commit edit\n'),
      mode: 0o700,
    });
    await expect(assetState(prepareCommitMsg)).resolves.toEqual(originalPrepare);
    await expect(assetState(commitMsg)).resolves.toEqual(originalCommit);
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);
  });

  // Covers: task:rem-as-built-rem-reversible-asset-refresh
  it('reverses an interrupted prepared refresh after its first hook replacement', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    const prepared = join(root, 'prepared-refresh-interrupted');
    await git(root, ['worktree', 'add', '-q', '-b', 'prepared-refresh-interrupted', prepared]);
    await writeGitHooksAndWire(prepared);
    const hooks = join(prepared, '.pipeline', 'git-hooks');
    const preCommit = join(hooks, 'pre-commit');
    await writeFile(preCommit, '# original pre-commit\n', { mode: 0o700 });
    const original = await assetState(preCommit);
    await rm(join(hooks, 'prepare-commit-msg'));
    await mkdir(join(hooks, 'prepare-commit-msg'));

    expect(await runRegister(root)).toBe(1);
    await expect(assetState(preCommit)).resolves.toEqual(original);
    await expect(readFile(registry, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // Covers: task:rem-as-built-rem-reversible-asset-refresh
  it('restores prepared hooks when an unrelated configuration restore fails', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    await writeFile(registry, '[]\n');
    const beforeRegistry = await readFile(registry, 'utf8');
    const prepared = join(root, 'prepared-config-restore-failure');
    await git(root, ['worktree', 'add', '-q', '-b', 'prepared-config-restore-failure', prepared]);
    await writeGitHooksAndWire(prepared);
    const hooks = join(prepared, '.pipeline', 'git-hooks');
    const hookPaths = ['pre-commit', 'prepare-commit-msg', 'commit-msg'].map((name) => join(hooks, name));
    for (const path of hookPaths) await writeFile(path, `# original ${path}\n`, { mode: 0o700 });
    const before = await Promise.all(hookPaths.map(assetState));

    const shim = join(root, 'failing-config-restore');
    const realGit = (await execFile('sh', ['-c', 'command -v git'])).stdout.trim();
    await mkdir(shim);
    await writeFile(
      join(shim, 'git'),
      [
        '#!/bin/sh',
        'case "$*" in',
        '  *"--unset-all core.hooksPath"*) echo "injected configuration restore failure" >&2; exit 75 ;;',
        'esac',
        `exec ${JSON.stringify(realGit)} "$@"`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const originalPath = process.env.PATH;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(
        await runRegister(root, {
          upsertProject: async () => {
            process.env.PATH = `${shim}:${originalPath ?? ''}`;
            throw new Error('registry publication failure');
          },
        }),
      ).toBe(1);
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('injected configuration restore failure'));
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      errors.mockRestore();
    }
    await expect(Promise.all(hookPaths.map(assetState))).resolves.toEqual(before);
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);
  });

  // Covers: task:rem-as-built-rem-reversible-asset-refresh
  it('restores existing ordinary wrapper bytes and modes when repeat adoption publication fails', async () => {
    const root = await fixture();
    expect(await runRegister(root)).toBe(0);
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    const beforeRegistry = await readFile(registry, 'utf8');
    const common = (await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    const installRoot = join(common, 'ai-conductor', 'runtime-commit-guard');
    const hooks = join(installRoot, 'hooks');
    const wrapperPaths = [
      join(installRoot, 'original-hooks-path'),
      ...(await readdir(hooks)).map((name) => join(hooks, name)),
    ];
    // Make every replacement target observably different from the wrapper set
    // that a repeat adoption writes.  The special bit also proves the rollback
    // snapshot retains the complete permission mode, not only rwx bits.
    await writeFile(wrapperPaths[0], '\n\n');
    await chmod(wrapperPaths[0], 0o4600);
    for (const [index, path] of wrapperPaths.slice(1).entries()) {
      await writeFile(path, `#!/usr/bin/env bash\n# preexisting wrapper ${index}\n`);
      await chmod(path, 0o4750);
    }
    const before = await Promise.all(wrapperPaths.map(assetState));

    expect(
      await runRegister(root, {
        upsertProject: async () => {
          throw new Error('repeat registry publication failure');
        },
      }),
    ).toBe(1);
    await expect(Promise.all(wrapperPaths.map(assetState))).resolves.toEqual(before);
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);
  });

  // Covers: task:rem-as-built-rem-reversible-asset-refresh
  it.each(['hook-file', 'hook-directory'] as const)(
    'refuses a symlinked prepared %s without writing through its target',
    async (kind) => {
      const root = await fixture();
      const registry = process.env.AI_CONDUCTOR_REGISTRY!;
      const prepared = join(root, `prepared-${kind}-link`);
      await git(root, ['worktree', 'add', '-q', '-b', `prepared-${kind}-link`, prepared]);
      await writeGitHooksAndWire(prepared);
      const hooks = join(prepared, '.pipeline', 'git-hooks');
      const redirected = join(root, `${kind}-redirected`);
      if (kind === 'hook-file') {
        await writeFile(redirected, '# external hook\n', { mode: 0o700 });
        await rm(join(hooks, 'pre-commit'));
        await symlink(redirected, join(hooks, 'pre-commit'));
      } else {
        await mkdir(redirected);
        await writeFile(join(redirected, '.owned-by-ai-conductor-runtime-guard'), 'prepared\n');
        await writeFile(join(redirected, 'pre-commit'), '# external directory hook\n', { mode: 0o700 });
        await rm(hooks, { recursive: true });
        await symlink(redirected, hooks);
      }
      const before =
        kind === 'hook-file' ? await assetState(redirected) : await assetState(join(redirected, 'pre-commit'));

      expect(await runRegister(root)).toBe(1);
      const target = kind === 'hook-file' ? redirected : join(redirected, 'pre-commit');
      await expect(assetState(target)).resolves.toEqual(before);
      await expect(readFile(registry, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    },
  );

  // Covers: task:rem-as-built-rem-reversible-asset-refresh
  it('refuses a symlinked prepared .pipeline ancestor without changing the owned hooks', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    await writeFile(registry, '[]\n');
    const beforeRegistry = await readFile(registry, 'utf8');
    const prepared = join(root, 'prepared-ancestor-link');
    await git(root, ['worktree', 'add', '-q', '-b', 'prepared-ancestor-link', prepared]);
    await writeGitHooksAndWire(prepared);
    const redirected = join(root, 'prepared-ancestor-redirected');
    const pipeline = join(prepared, '.pipeline');
    await rename(pipeline, redirected);
    await symlink(redirected, pipeline);
    const redirectedHooks = join(redirected, 'git-hooks');
    const hookPaths = ['pre-commit', 'prepare-commit-msg', 'commit-msg'].map((name) => join(redirectedHooks, name));
    const before = await Promise.all(hookPaths.map(assetState));

    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await runRegister(root)).toBe(1);
      expect(errors).toHaveBeenCalledWith(expect.stringContaining(`unsafe symlink at ${pipeline}`));
    } finally {
      errors.mockRestore();
    }
    await expect(Promise.all(hookPaths.map(assetState))).resolves.toEqual(before);
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);
  });

  // Covers: task:rem-as-built-rem-reversible-asset-refresh
  it('refuses an ordinary installation through a symlinked ancestor with existing hooks', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    await writeFile(registry, '[]\n');
    const beforeRegistry = await readFile(registry, 'utf8');
    const common = (await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    const redirected = join(root, 'ordinary-ancestor-redirected');
    const installRoot = join(redirected, 'runtime-commit-guard');
    const hooks = join(installRoot, 'hooks');
    await mkdir(hooks, { recursive: true });
    await writeFile(join(installRoot, '.owned-by-ai-conductor-runtime-guard'), 'owned\n');
    const redirectedHook = join(hooks, 'pre-commit');
    await writeFile(redirectedHook, '# external ordinary hook\n', { mode: 0o700 });
    const before = await assetState(redirectedHook);
    const ancestor = join(common, 'ai-conductor');
    await symlink(redirected, ancestor);

    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await runRegister(root)).toBe(1);
      expect(errors).toHaveBeenCalledWith(expect.stringContaining(`unsafe symlink at ${ancestor}`));
    } finally {
      errors.mockRestore();
    }
    await expect(assetState(redirectedHook)).resolves.toEqual(before);
    expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);
  });

  // Covers: task:rem-as-built-rem-reversible-asset-refresh
  it('registers a project reached through a symlinked parent', async () => {
    const root = await fixture();
    const linkedParent = `${root}-linked-parent`;
    await symlink(root, linkedParent);
    try {
      expect(await runRegister(linkedParent)).toBe(0);
      const records = JSON.parse(await readFile(process.env.AI_CONDUCTOR_REGISTRY!, 'utf8')) as unknown[];
      expect(records).toHaveLength(1);
    } finally {
      await rm(linkedParent, { force: true });
    }
  });

  // Covers: task:12
  it('reports each failed restore while releasing the activation lock after a failed publication', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    await writeFile(registry, '[]\n');
    const beforeRegistry = await readFile(registry, 'utf8');
    const linked = join(root, 'rollback-linked');
    await git(root, ['worktree', 'add', '-q', '-b', 'rollback-linked', linked]);
    await git(root, ['config', 'extensions.worktreeConfig', 'true']);
    for (const checkout of [root, linked]) {
      const hooks = join(checkout, 'restore-hooks');
      await mkdir(hooks);
      await git(checkout, ['config', '--worktree', 'core.hooksPath', hooks]);
    }

    const shim = join(root, 'failing-git');
    const realGit = (await execFile('sh', ['-c', 'command -v git'])).stdout.trim();
    await mkdir(shim);
    await writeFile(
      join(shim, 'git'),
      [
        '#!/bin/sh',
        'case "$*" in',
        '  *"--unset-all core.hooksPath"*) echo "injected unset failure" >&2; exit 75 ;;',
        '  *"--worktree core.hooksPath"*) echo "injected restore failure" >&2; exit 76 ;;',
        'esac',
        `exec ${JSON.stringify(realGit)} "$@"`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const originalPath = process.env.PATH;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(
        await runRegister(root, {
          upsertProject: async () => {
            process.env.PATH = `${shim}:${originalPath ?? ''}`;
            throw new Error('registry publication failed');
          },
        }),
      ).toBe(1);
      expect(await readFile(registry, 'utf8')).toBe(beforeRegistry);
      expect(errors).toHaveBeenCalledTimes(1);
      const [message] = errors.mock.calls[0] ?? [];
      expect(String(message)).toContain('registry publication failed');
      expect(String(message)).toContain('runtime guard recovery incomplete');
      expect(String(message)).toContain('injected restore failure');
      expect(String(message)).toContain('injected unset failure');
      expect(String(message)).toContain('could not restore runtime guard asset');
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      errors.mockRestore();
    }

    // A fresh activation would fail while the old lock remains. This proves
    // recovery released it even though every configuration restoration failed.
    expect(await runRegister(root)).toBe(0);
  });

  // Covers: task:12
  it('keeps publication serialized while a pending owner fails, then publishes an active guard', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    await writeFile(registry, '[]\n');
    let competingResult: number | undefined;
    expect(
      await runRegister(root, {
        upsertProject: async () => {
          competingResult = await runRegister(root);
          throw new Error('first publication fails');
        },
      }),
    ).toBe(1);
    expect(competingResult).toBe(1);
    expect(await runRegister(root)).toBe(0);
    expect(await rejectedCommit(root)).toContain('.pipeline/task-status.json');
    const records = JSON.parse(await readFile(registry, 'utf8')) as unknown[];
    expect(records).toHaveLength(1);
  });

  // Covers: task:12, task:13
  it('reports the original publication failure with failed recovery for both register and create', async () => {
    const root = await fixture();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const brokenActivation = {
      release: async () => undefined,
      rollback: async () => {
        throw new Error('restore and lock release failed; recover core.hooksPath before retrying');
      },
    };
    try {
      expect(
        await runRegister(root, {
          adoptRuntimeCommitGuard: async () => brokenActivation,
          upsertProject: async () => {
            throw new Error('registry publication failed');
          },
        }),
      ).toBe(1);

      const parent = await mkdtemp(join(tmpdir(), 'registration-create-recovery-'));
      roots.push(parent);
      process.env.AI_CONDUCTOR_REGISTRY = join(parent, 'registry.json');
      const previous = process.cwd();
      process.chdir(parent);
      try {
        expect(
          await runCreate('recoverable', {
            adoptRuntimeCommitGuard: async () => brokenActivation,
            upsertProject: async () => {
              throw new Error('registry publication failed');
            },
          }),
        ).toBe(1);
      } finally {
        process.chdir(previous);
      }
      expect(errors).toHaveBeenCalledTimes(2);
      for (const [message] of errors.mock.calls) {
        expect(String(message)).toContain('registry publication failed');
        expect(String(message)).toContain('recovery incomplete');
        expect(String(message)).toContain('recover core.hooksPath before retrying');
      }
      await expect(readFile(process.env.AI_CONDUCTOR_REGISTRY!, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      errors.mockRestore();
    }
  });

  // Covers: task:13
  it('keeps created provenance through upgrade registration and protects created and registered consumers exactly once', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'registration-create-'));
    roots.push(parent);
    registries.push(process.env.AI_CONDUCTOR_REGISTRY);
    process.env.AI_CONDUCTOR_REGISTRY = join(parent, 'registry.json');
    const previous = process.cwd();
    process.chdir(parent);
    try {
      expect(await runCreate('consumer')).toBe(0);
    } finally {
      process.chdir(previous);
    }
    const consumer = join(parent, 'consumer');
    await git(consumer, ['config', 'user.email', 'created-hook@example.test']);
    await git(consumer, ['config', 'user.name', 'Created hook']);
    expect(await rejectedCommit(consumer)).toContain('.pipeline/task-status.json');
    expect(await runRegister(consumer)).toBe(0);
    const records = JSON.parse(await readFile(process.env.AI_CONDUCTOR_REGISTRY!, 'utf8')) as Array<{ status: string }>;
    expect(records).toHaveLength(1);
    expect(records[0]?.status).toBe('created');

    const registered = join(parent, 'registered');
    await mkdir(registered);
    await git(registered, ['init', '-q', '-b', 'main']);
    await git(registered, ['config', 'user.email', 'registered-hook@example.test']);
    await git(registered, ['config', 'user.name', 'Registered hook']);
    await writeFile(join(registered, 'README.md'), 'base\n');
    await git(registered, ['add', 'README.md']);
    await git(registered, ['commit', '-qm', 'base']);
    expect(await runRegister(registered)).toBe(0);
    expect(await runRegister(registered)).toBe(0);
    expect(await rejectedCommit(registered)).toContain('.pipeline/task-status.json');
    const both = JSON.parse(await readFile(process.env.AI_CONDUCTOR_REGISTRY!, 'utf8')) as Array<{ status: string }>;
    expect(both).toHaveLength(2);
    expect(both.filter((record) => record.status === 'registered')).toHaveLength(1);
  });

  // Covers: task:13
  it('does not publish a create whose guard activation fails and leaves a nonempty target untouched', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'registration-create-failure-'));
    roots.push(parent);
    registries.push(process.env.AI_CONDUCTOR_REGISTRY);
    const registry = join(parent, 'registry.json');
    process.env.AI_CONDUCTOR_REGISTRY = registry;
    const unrelated = join(parent, 'unrelated');
    await mkdir(unrelated);
    await git(unrelated, ['init', '-q', '-b', 'main']);
    const unrelatedConfig = await readFile(join(unrelated, '.git', 'config'), 'utf8');
    const previous = process.cwd();
    process.chdir(parent);
    try {
      await expect(
        runCreate('activation-fails', {
          adoptRuntimeCommitGuard: async () => {
            throw new Error('simulated full storage');
          },
        }),
      ).resolves.toBe(1);
      await mkdir('nonempty');
      await writeFile(join(parent, 'nonempty', 'keep.txt'), 'keep\n');
      await expect(runCreate('nonempty')).resolves.toBe(1);
    } finally {
      process.chdir(previous);
    }
    await expect(readFile(registry, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(parent, 'nonempty', 'keep.txt'), 'utf8')).toBe('keep\n');
    expect(await readFile(join(unrelated, '.git', 'config'), 'utf8')).toBe(unrelatedConfig);
  });
});
