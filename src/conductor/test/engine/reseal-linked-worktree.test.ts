import { it, expect } from 'vitest';
import { execFile as execFileCallback } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { initTestRepo } from '../fixtures/git-repo.js';

const execFile = promisify(execFileCallback);

function reseal(cwd: string, ...args: string[]) {
  const entry = join(import.meta.dirname, '../../src/index.ts');
  const command = ['reseal', '--slug', 'repair', '--path', '.docs/plans/repair.md', ...args];
  return execFile(process.execPath, ['--import', import.meta.resolve('tsx'), entry, ...command], {
    cwd,
    env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() },
  });
}

// Covers: S4.3
it('audits the operator refusal on the named feature from both primary and linked checkouts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'reseal-linked-'));
  const caller = join(root, '.worktrees', 'caller');
  const target = join(root, '.worktrees', 'repair');
  const decoy = join(caller, '.worktrees', 'repair');
  const audit = join('.pipeline', 'audit-trail', 'events.jsonl');
  try {
    await initTestRepo(root);
    await execFile('git', ['commit', '--allow-empty', '-m', 'initial'], { cwd: root });
    await execFile('git', ['worktree', 'add', '-b', 'caller', caller], { cwd: root });
    await execFile('git', ['worktree', 'add', '-b', 'repair', target], { cwd: root });
    await mkdir(decoy, { recursive: true });

    const refusal = { origin: 'operator', event: 'reseal_refused', condition: 'requires an interactive terminal' };
    for (const cwd of [root, caller]) {
      await expect(reseal(cwd, '--reason', 'Corrected after review.')).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining('reseal: requires an interactive terminal.'),
      });
    }
    await expect(reseal(caller)).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('reseal: missing rationale.'),
    });

    const records = await readFile(join(target, audit), 'utf8');
    expect(
      records
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toMatchObject([refusal, refusal, { ...refusal, condition: 'missing rationale' }]);
    for (const other of [root, caller, decoy]) {
      await expect(access(join(other, audit))).rejects.toMatchObject({ code: 'ENOENT' });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Covers: S4.11
it('reports the unresolved project root outside Git and ignores a same-slug directory when reason is omitted', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'reseal-outside-'));
  const decoy = join(cwd, '.worktrees', 'repair');
  try {
    await mkdir(decoy, { recursive: true });
    const result = reseal(cwd);
    await expect.soft(result).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(cwd) });
    await expect.soft(result).rejects.toMatchObject({ stderr: expect.stringMatching(/project root/i) });
    expect(await readdir(cwd, { recursive: true })).toEqual(['.worktrees', join('.worktrees', 'repair')]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
