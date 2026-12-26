import { afterEach, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { RUNTIME_PATH_GUARD } from '../../src/engine/git-hook-assets.js';

const execFileAsync = promisify(execFile);

type GitFailure = { readonly code: number; readonly stderr: string };

async function git(repo: string, ...args: string[]) {
  return execFileAsync('git', ['-C', repo, ...args]);
}

async function failedGitCommit(repo: string, message: string): Promise<GitFailure> {
  try {
    await git(repo, 'commit', '-m', message);
  } catch (error) {
    const failure = error as { code?: number; stderr?: string };
    return { code: failure.code ?? 1, stderr: failure.stderr ?? '' };
  }
  throw new Error('expected commit to fail');
}

// Covers: S1.1, S1.2
describe('runtime commit path guard', () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  async function createRepository(): Promise<string> {
    const repo = await mkdtemp(join(tmpdir(), 'runtime-commit-guard-'));
    roots.push(repo);
    await git(repo, 'init', '-b', 'main');
    await git(repo, 'config', 'user.email', 'guard@example.test');
    await git(repo, 'config', 'user.name', 'Runtime guard');
    await writeFile(join(repo, 'source.txt'), 'initial\n');
    await git(repo, 'add', 'source.txt');
    await git(repo, 'commit', '-m', 'initial');

    const hooks = join(repo, '.git-hooks');
    await mkdir(hooks);
    await writeFile(join(hooks, 'pre-commit'), `#!/bin/bash\nset -e\n${RUNTIME_PATH_GUARD}\n`);
    await chmod(join(hooks, 'pre-commit'), 0o755);
    await git(repo, 'config', 'core.hooksPath', hooks);
    return repo;
  }

  it('rejects mixed forced runtime-state additions without publishing their contents', async () => {
    const repo = await createRepository();
    const before = (await git(repo, 'rev-parse', 'HEAD')).stdout.trim();
    await mkdir(join(repo, '.memory'), { recursive: true });
    await mkdir(join(repo, '.pipeline'), { recursive: true });
    await writeFile(join(repo, '.memory', 'index.md'), 'secret memory\n');
    await writeFile(join(repo, '.pipeline', 'task-status.json'), '{"secret":"state"}\n');
    await writeFile(join(repo, 'source.txt'), 'changed\n');
    await git(repo, 'add', '-f', '.memory/index.md', '.pipeline/task-status.json', 'source.txt');

    const failure = await failedGitCommit(repo, 'mixed runtime state');

    expect(failure.code).not.toBe(0);
    expect(failure.stderr).toContain('.memory/index.md');
    expect(failure.stderr).toContain('.pipeline/task-status.json');
    expect(failure.stderr).not.toContain('secret memory');
    expect(failure.stderr).not.toContain('secret":"state');
    expect((await git(repo, 'rev-parse', 'HEAD')).stdout.trim()).toBe(before);
  });

  // Covers: S2.1
  it('permits similar names outside the reserved roots', async () => {
    const repo = await createRepository();
    await mkdir(join(repo, 'docs', '.memory'), { recursive: true });
    await writeFile(join(repo, '.memory-backup'), 'backup\n');
    await writeFile(join(repo, '.pipeline2'), 'other pipeline\n');
    await writeFile(join(repo, 'docs', '.memory', 'example'), 'nested\n');
    await git(repo, 'add', '.memory-backup', '.pipeline2', 'docs/.memory/example');

    await git(repo, 'commit', '-m', 'keep similar names');

    expect((await git(repo, 'show', '--format=', '--name-only', 'HEAD')).stdout.split('\n').filter(Boolean)).toEqual([
      '.memory-backup',
      '.pipeline2',
      'docs/.memory/example',
    ]);
  });

  // Covers: S2.2
  it('uses Git’s pathspec candidate index without unstaging forbidden work', async () => {
    const repo = await createRepository();
    await mkdir(join(repo, '.memory'));
    await writeFile(join(repo, '.memory', 'index.md'), 'reserved\n');
    await writeFile(join(repo, 'source.txt'), 'selected source\n');
    await git(repo, 'add', '-f', '.memory/index.md', 'source.txt');

    await git(repo, 'commit', '-m', 'commit selected source only', 'source.txt');

    expect((await git(repo, 'show', '--format=', '--name-only', 'HEAD')).stdout.split('\n').filter(Boolean)).toEqual(['source.txt']);
    expect((await git(repo, 'diff', '--cached', '--name-only')).stdout.trim()).toBe('.memory/index.md');
  });

  // Covers: S2.3
  it('leaves refused selections and working bytes available for correction', async () => {
    const repo = await createRepository();
    await mkdir(join(repo, '.memory'));
    await writeFile(join(repo, '.memory', 'index.md'), 'reserved bytes\n');
    await writeFile(join(repo, 'source.txt'), 'valid bytes\n');
    await git(repo, 'add', '-f', '.memory/index.md', 'source.txt');
    const indexBefore = (await git(repo, 'ls-files', '-s')).stdout;
    const memoryBefore = await readFile(join(repo, '.memory', 'index.md'), 'utf8');
    const sourceBefore = await readFile(join(repo, 'source.txt'), 'utf8');

    const failure = await failedGitCommit(repo, 'refuse mixed selection');

    expect(failure.stderr).toContain('.memory/index.md');
    expect((await git(repo, 'ls-files', '-s')).stdout).toBe(indexBefore);
    expect(await readFile(join(repo, '.memory', 'index.md'), 'utf8')).toBe(memoryBefore);
    expect(await readFile(join(repo, 'source.txt'), 'utf8')).toBe(sourceBefore);

    await git(repo, 'restore', '--staged', '.memory/index.md');
    await git(repo, 'commit', '-m', 'commit corrected source');
    expect((await git(repo, 'show', '--format=', '--name-only', 'HEAD')).stdout.split('\n').filter(Boolean)).toEqual(['source.txt']);
  });

  it('identifies reserved roots and descendants across links, replacement, deletion, and moves', async () => {
    const repo = await createRepository();
    const before = (await git(repo, 'rev-parse', 'HEAD')).stdout.trim();

    await symlink('elsewhere', join(repo, '.memory'));
    await git(repo, 'add', '.memory');
    let failure = await failedGitCommit(repo, 'add memory link');
    expect(failure.stderr).toContain('.memory');
    expect((await git(repo, 'rev-parse', 'HEAD')).stdout.trim()).toBe(before);
    await git(repo, 'reset', '--hard');
    await rm(join(repo, '.memory'), { force: true });

    await mkdir(join(repo, '.pipeline'), { recursive: true });
    await writeFile(join(repo, '.pipeline', 'tracked'), 'old\n');
    await git(repo, 'add', '-f', '.pipeline/tracked');
    await git(repo, 'commit', '--no-verify', '-m', 'fixture runtime state');
    await rm(join(repo, '.pipeline', 'tracked'));
    await git(repo, 'add', '-u');
    failure = await failedGitCommit(repo, 'remove runtime state');
    expect(failure.stderr).toContain('.pipeline/tracked');
    await git(repo, 'reset', '--hard');

    await writeFile(join(repo, '.pipeline', 'tracked'), 'replacement\n');
    await git(repo, 'add', '.pipeline/tracked');
    failure = await failedGitCommit(repo, 'replace runtime state');
    expect(failure.stderr).toContain('.pipeline/tracked');
    await git(repo, 'reset', '--hard');

    await mkdir(join(repo, '.memory'));
    await git(repo, 'mv', 'source.txt', '.memory-moved');
    await git(repo, 'mv', '.memory-moved', '.memory/moved');
    failure = await failedGitCommit(repo, 'move into runtime state');
    expect(failure.stderr).toContain('.memory/moved');
    await git(repo, 'reset', '--hard');

    await git(repo, 'mv', '.pipeline/tracked', 'source-from-pipeline');
    failure = await failedGitCommit(repo, 'move out of runtime state');
    expect(failure.stderr).toContain('.pipeline/tracked');
    await git(repo, 'reset', '--hard');

    await writeFile(join(repo, '.pipeline', 'name\nwith-newline'), 'state\n');
    await git(repo, 'add', '-f', '.pipeline/name\nwith-newline');
    failure = await failedGitCommit(repo, 'stage newline runtime path');
    expect(failure.stderr).toContain("$'.pipeline/name\\nwith-newline'");
  });
});
