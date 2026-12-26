// Covers: S3.3
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { writeGitHooksAndWire } from '../../src/engine/worktree-prepare.js';

const execFile = promisify(execFileCallback);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function git(root: string, args: string[]): Promise<string> {
  return (await execFile('git', args, { cwd: root })).stdout;
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'managed-runtime-hooks-'));
  roots.push(root);
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.email', 'runtime-hook@example.test']);
  await git(root, ['config', 'user.name', 'Runtime hook']);
  await writeFile(join(root, '.gitignore'), '.pipeline/\n');
  await git(root, ['add', '.gitignore']);
  await git(root, ['commit', '-qm', 'base']);
  await writeGitHooksAndWire(root);
  return root;
}

async function refusedRuntimeStateCommit(
  root: string,
  commitArgs = ['commit', '-m', 'stage runtime state'],
): Promise<string> {
  await mkdir(join(root, '.pipeline'), { recursive: true });
  await writeFile(join(root, '.pipeline', 'task-status.json'), '{"task":"state"}\n');
  await git(root, ['add', '-f', '.pipeline/task-status.json']);
  try {
    await git(root, commitArgs);
  } catch (error) {
    return String((error as { stderr?: string }).stderr ?? '');
  }
  throw new Error('expected managed runtime path guard to refuse the commit');
}

describe('managed runtime hooks', () => {
  // Covers: S3.3
  it.each([
    ['without an active phase', false],
    ['in a stacked BUILD child', true],
  ])('refuses staged runtime state %s before later managed gates', async (_description, stackedBuild) => {
    const root = await fixture();
    if (stackedBuild) {
      await git(root, ['checkout', '-qb', 'feat/c1/demo']);
      await writeFile(join(root, '.pipeline', 'phase-active'), 'phase: BUILD\n');
    }

    const stderr = await refusedRuntimeStateCommit(root);

    expect(stderr).toContain('.pipeline/task-status.json');
    expect(stderr).not.toContain('stack-commit-guard');
    expect(stderr).not.toContain('rejected protected artifact');
  });

  // Covers: task:5
  it('uses prepare-commit-msg to refuse a verification-skipping amend', async () => {
    const root = await fixture();
    const before = (await git(root, ['rev-parse', 'HEAD'])).trim();
    const stderr = await refusedRuntimeStateCommit(root, ['commit', '--amend', '--no-verify', '-m', 'amend runtime']);

    expect(stderr).toContain('.pipeline/task-status.json');
    expect((await git(root, ['rev-parse', 'HEAD'])).trim()).toBe(before);
  });

  // Covers: task:5
  it('uses prepare-commit-msg to refuse a verification-skipping initial commit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'managed-runtime-hooks-unborn-'));
    roots.push(root);
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['config', 'user.email', 'runtime-hook@example.test']);
    await git(root, ['config', 'user.name', 'Runtime hook']);
    await writeGitHooksAndWire(root);

    const stderr = await refusedRuntimeStateCommit(root, ['commit', '--no-verify', '-m', 'initial runtime']);

    expect(stderr).toContain('.pipeline/task-status.json');
    await expect(git(root, ['rev-parse', '--verify', 'HEAD'])).rejects.toBeDefined();
  });

  // Covers: task:5
  it('keeps normal task attribution and does not add it to a message-only amend', async () => {
    const root = await fixture();
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'current-task'), '42\n');
    await writeFile(
      join(root, '.pipeline', 'task-status.json'),
      JSON.stringify({
        tasks: [{ id: '42', status: 'in_progress' }],
      }),
    );
    await writeFile(join(root, 'attributed.txt'), 'normal\n');
    await git(root, ['add', 'attributed.txt']);
    await git(root, ['commit', '-qm', 'attributed commit']);
    expect(await git(root, ['log', '-1', '--format=%B'])).toContain('Task: 42');

    await git(root, ['commit', '--amend', '-qm', 'message only amend']);
    const amended = await git(root, ['log', '-1', '--format=%B']);
    expect(amended).toContain('message only amend');
    expect(amended).not.toContain('Task:');
  });
});
