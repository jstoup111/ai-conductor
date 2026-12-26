// Covers: S3.3
import { execFile as execFileCallback } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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

async function fixture({ wire = true }: { wire?: boolean } = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'managed-runtime-hooks-'));
  roots.push(root);
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.email', 'runtime-hook@example.test']);
  await git(root, ['config', 'user.name', 'Runtime hook']);
  await writeFile(join(root, '.gitignore'), '.pipeline/\n');
  await git(root, ['add', '.gitignore']);
  await git(root, ['commit', '-qm', 'base']);
  if (wire) await writeGitHooksAndWire(root);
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

async function refusedCleanCandidate(root: string): Promise<string> {
  await writeFile(join(root, 'candidate.txt'), 'candidate\n');
  await git(root, ['add', 'candidate.txt']);
  try {
    await git(root, ['commit', '-m', 'clean candidate']);
  } catch (error) {
    return String((error as { stderr?: string }).stderr ?? '');
  }
  throw new Error('expected an existing managed gate to refuse the clean candidate');
}

async function writeRefusingStackLauncher(root: string): Promise<string> {
  const launcher = join(root, 'refusing-stack-launcher');
  await writeFile(launcher, '#!/bin/sh\necho "stack routing refused" >&2\nexit 1\n');
  await chmod(launcher, 0o755);
  return launcher;
}

describe('managed runtime hooks', () => {
  // Covers: S3.3
  it('refuses staged runtime state without an active phase', async () => {
    const root = await fixture();
    const stderr = await refusedRuntimeStateCommit(root);
    expect(stderr).toContain('.pipeline/task-status.json');
  });

  // Covers: S3.3, task:4
  it('runs the runtime refusal in pre-commit before stacked and artifact gates', async () => {
    const root = await fixture();
    await git(root, ['checkout', '-qb', 'feat/c1/demo']);
    await writeFile(join(root, '.pipeline', 'phase-active'), 'phase: BUILD\n');
    const launcher = await writeRefusingStackLauncher(root);
    await writeGitHooksAndWire(root, undefined, { launcher });
    const preCommitRan = join(root, 'pre-commit-ran');
    const prepareCommitMsgRan = join(root, 'prepare-commit-msg-ran');
    const preCommit = join(root, '.pipeline', 'git-hooks', 'pre-commit');
    await writeFile(
      preCommit,
      (await readFile(preCommit, 'utf8')).replace(
        '#!/bin/bash',
        `#!/bin/bash\nprintf ran > ${JSON.stringify(preCommitRan)}`,
      ),
      { mode: 0o755 },
    );
    await writeFile(
      join(root, '.pipeline', 'git-hooks', 'prepare-commit-msg'),
      `#!/usr/bin/env bash\nprintf ran > ${JSON.stringify(prepareCommitMsgRan)}\nexit 1\n`,
      {
        mode: 0o755,
      },
    );
    await mkdir(join(root, '.docs', 'plans'), { recursive: true });
    await writeFile(join(root, '.docs', 'plans', 'protected.md'), 'protected\n');
    await git(root, ['add', '.docs/plans/protected.md']);

    const stderr = await refusedRuntimeStateCommit(root);

    expect(await readFile(preCommitRan, 'utf8')).toBe('ran');
    await expect(readFile(prepareCommitMsgRan, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(stderr).toContain('.pipeline/task-status.json');
    expect(stderr).not.toContain('stack-commit-guard');
    expect(stderr).not.toContain('rejected protected artifact');
  });

  // Covers: task:7
  it.each(['pre-commit', 'prepare-commit-msg', 'commit-msg'] as const)(
    'rechecks runtime paths staged by a successful managed %s callback',
    async (hookName) => {
      const root = await fixture();
      const calls = join(root, `${hookName}-callback-calls`);
      const callback = join(root, '.git', 'hooks', hookName);
      await mkdir(join(root, '.pipeline'), { recursive: true });
      // Managed pre-commit intentionally leaves project hooks dormant without
      // an active phase; arm the existing callback path for this assertion.
      await writeFile(join(root, '.pipeline', 'phase-active'), 'phase: BUILD\n');
      await writeFile(join(root, '.pipeline', 'task-status.json'), '{}\n');
      await writeFile(
        callback,
        `#!/usr/bin/env bash\nprintf called >> ${JSON.stringify(calls)}\ngit add -f .pipeline/task-status.json\n`,
        { mode: 0o755 },
      );
      const before = (await git(root, ['rev-parse', 'HEAD'])).trim();
      await writeFile(join(root, `${hookName}.txt`), 'valid\n');
      await git(root, ['add', `${hookName}.txt`]);

      let stderr = '';
      try {
        await git(root, ['commit', '-m', `managed ${hookName}`]);
      } catch (error) {
        stderr = String((error as { stderr?: string }).stderr ?? '');
      }
      expect(stderr).toContain('.pipeline/task-status.json');
      expect(await readFile(calls, 'utf8')).toBe('called');
      expect((await git(root, ['rev-parse', 'HEAD'])).trim()).toBe(before);

      await git(root, ['reset']);
      await writeFile(callback, `#!/usr/bin/env bash\nprintf clean >> ${JSON.stringify(calls)}\n`, { mode: 0o755 });
      await git(root, ['add', `${hookName}.txt`]);
      await git(root, ['commit', '-m', `clean ${hookName}`]);
      expect(await readFile(calls, 'utf8')).toBe('calledclean');
    },
  );

  // Covers: task:4
  it('keeps independent stack, artifact, common-hook, and wiring refusals blocking for clean candidates', async () => {
    const stackRoot = await fixture();
    await git(stackRoot, ['checkout', '-qb', 'feat/c1/demo']);
    const launcher = await writeRefusingStackLauncher(stackRoot);
    await writeGitHooksAndWire(stackRoot, undefined, { launcher });
    await expect(refusedCleanCandidate(stackRoot)).resolves.toContain('stack routing refused');

    const artifactRoot = await fixture();
    await mkdir(join(artifactRoot, '.pipeline'), { recursive: true });
    await writeFile(join(artifactRoot, '.pipeline', 'phase-active'), 'phase: BUILD\n');
    await mkdir(join(artifactRoot, '.docs', 'plans'), { recursive: true });
    await writeFile(join(artifactRoot, '.docs', 'plans', 'other.md'), 'foreign plan\n');
    await git(artifactRoot, ['add', '.docs/plans/other.md']);
    await expect(refusedCleanCandidate(artifactRoot)).resolves.toContain('rejected protected artifact');

    const commonHookRoot = await fixture();
    await mkdir(join(commonHookRoot, '.pipeline'), { recursive: true });
    await writeFile(join(commonHookRoot, '.pipeline', 'phase-active'), 'phase: BUILD\n');
    const reportedCommonDir = (
      await git(commonHookRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    ).trim();
    const commonDir = reportedCommonDir.startsWith('/') ? reportedCommonDir : join(commonHookRoot, reportedCommonDir);
    const commonHook = join(commonDir, 'hooks', 'pre-commit');
    await writeFile(commonHook, '#!/bin/sh\necho "common pre-commit veto" >&2\nexit 1\n');
    await chmod(commonHook, 0o755);
    await expect(refusedCleanCandidate(commonHookRoot)).resolves.toContain('common pre-commit veto');

    const unwiredRoot = await fixture({ wire: false });
    await mkdir(join(unwiredRoot, '.pipeline'), { recursive: true });
    await writeFile(join(unwiredRoot, '.pipeline', 'bin'), 'occupied\n');
    await expect(writeGitHooksAndWire(unwiredRoot)).rejects.toThrow(/preventive git hook installation failed/);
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
