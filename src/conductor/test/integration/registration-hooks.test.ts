// Covers: task:7, task:8, task:9, task:10, task:13
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { runCreate, runRegister } from '../../src/engine/registry-cli.js';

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

async function rejectedCommit(root: string, args = ['commit', '--no-verify', '-m', 'runtime']): Promise<string> {
  await mkdir(join(root, '.pipeline'), { recursive: true });
  await writeFile(join(root, '.pipeline', 'task-status.json'), '{}\n');
  await git(root, ['add', '-f', '.pipeline/task-status.json']);
  try {
    await git(root, args);
  } catch (error) {
    return String((error as { stderr?: string }).stderr ?? '');
  }
  throw new Error('expected runtime guard to reject reserved path');
}

describe('registration runtime hooks', () => {
  // Covers: task:8, task:13
  it('protects the primary, existing linked, and future linked checkouts before registration publishes', async () => {
    const root = await fixture();
    const existing = join(root, 'existing linked');
    await git(root, ['worktree', 'add', '-q', '-b', 'existing', existing]);

    expect(await runRegister(root)).toBe(0);
    expect(await rejectedCommit(root)).toContain('.pipeline/task-status.json');
    expect(await rejectedCommit(existing)).toContain('.pipeline/task-status.json');

    const future = join(root, 'future linked');
    await git(root, ['worktree', 'add', '-q', '-b', 'future', future]);
    expect(await rejectedCommit(future)).toContain('.pipeline/task-status.json');

    const records = JSON.parse(await readFile(process.env.AI_CONDUCTOR_REGISTRY!, 'utf8')) as unknown[];
    expect(records).toHaveLength(1);
  });

  // Covers: task:7, task:9
  it('delegates custom project checks once, preserves vetoes, and rechecks changes they stage', async () => {
    const root = await fixture();
    const hooks = join(root, 'project hooks; literal');
    const calls = join(root, 'project-hook-calls');
    await mkdir(hooks);
    await writeFile(join(hooks, 'pre-commit'), [
      '#!/usr/bin/env bash',
      `printf 'called\\n' >> ${JSON.stringify(calls)}`,
      'git add -f .pipeline/task-status.json',
      '',
    ].join('\n'), { mode: 0o755 });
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

    await git(root, ['reset']);
    await writeFile(join(hooks, 'pre-commit'), '#!/usr/bin/env bash\nexit 23\n', { mode: 0o755 });
    await git(root, ['add', 'allowed.txt']);
    try {
      await git(root, ['commit', '-m', 'project veto']);
      throw new Error('expected project veto');
    } catch (error) {
      // Git normalizes hook failures to a failed commit; the wrapper must not
      // continue after the project veto.
      expect((error as { code?: number }).code).not.toBe(0);
    }
  });

  // Covers: task:10
  it('recognizes only the exact engine bookkeeping marker', async () => {
    const root = await fixture();
    expect(await runRegister(root)).toBe(0);
    await mkdir(join(root, '.memory'), { recursive: true });
    await writeFile(join(root, '.memory', 'index.md'), 'state\n');
    await git(root, ['add', '-f', '.memory/index.md']);

    const commit = (marker: string) => execFile('git', ['commit', '--no-verify', '-m', marker], {
      cwd: root,
      env: { ...process.env, CONDUCT_ENGINE_COMMIT: marker },
    });
    await expect(commit('true')).rejects.toMatchObject({ stderr: expect.stringContaining('.memory/index.md') });
    await expect(commit('0')).rejects.toMatchObject({ stderr: expect.stringContaining('.memory/index.md') });
    await expect(commit('1')).resolves.toBeDefined();
  });

  // Covers: task:11, task:12
  it('refuses unsafe links without publishing, and recovers a safely stale interrupted activation', async () => {
    const root = await fixture();
    const registry = process.env.AI_CONDUCTOR_REGISTRY!;
    const redirected = join(root, 'redirected');
    await mkdir(redirected);
    await symlink(redirected, join(root, '.git', 'ai-conductor'));

    expect(await runRegister(root)).toBe(1);
    await expect(readFile(registry, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    await rm(join(root, '.git', 'ai-conductor'));
    const lock = join(root, '.git', 'ai-conductor', 'runtime-commit-guard', 'activation.lock');
    await mkdir(lock, { recursive: true });
    const stale = new Date(Date.now() - 10 * 60_000);
    await utimes(lock, stale, stale);
    expect(await runRegister(root)).toBe(0);
    expect(await rejectedCommit(root)).toContain('.pipeline/task-status.json');
  });

  // Covers: task:13
  it('installs the same protection for a newly scaffolded consumer before recording it', async () => {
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
    const records = JSON.parse(await readFile(process.env.AI_CONDUCTOR_REGISTRY!, 'utf8')) as unknown[];
    expect(records).toHaveLength(1);
  });

  // Covers: task:13
  it('does not publish a create whose guard activation fails and leaves a nonempty target untouched', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'registration-create-failure-'));
    roots.push(parent);
    registries.push(process.env.AI_CONDUCTOR_REGISTRY);
    const registry = join(parent, 'registry.json');
    process.env.AI_CONDUCTOR_REGISTRY = registry;
    const previous = process.cwd();
    process.chdir(parent);
    try {
      await expect(runCreate('activation-fails', {
        adoptRuntimeCommitGuard: async () => { throw new Error('simulated full storage'); },
      })).resolves.toBe(1);
      await mkdir('nonempty');
      await writeFile(join(parent, 'nonempty', 'keep.txt'), 'keep\n');
      await expect(runCreate('nonempty')).resolves.toBe(1);
    } finally {
      process.chdir(previous);
    }
    await expect(readFile(registry, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(parent, 'nonempty', 'keep.txt'), 'utf8')).toBe('keep\n');
  });
});
