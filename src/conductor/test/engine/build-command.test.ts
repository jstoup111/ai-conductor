import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';

import {
  claimBuildCommandGuard,
  inspectBuildCommandGuard,
  releaseBuildCommandGuard,
  retainedBuildCommandGuardReason,
} from '../../src/engine/build-command-guard.js';
import { commitUncommittedBuildWork } from '../../src/engine/build-work-commit.js';
import { Conductor } from '../test-conductor.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { initTestRepo } from '../fixtures/git-repo.js';
import { runBuildCommands } from '../../src/engine/build-command.js';

const roots: string[] = [];

async function guardPath() {
  const root = await mkdtemp(join(tmpdir(), 'build-command-guard-'));
  roots.push(root);
  return join(root, 'git', 'ai-conductor-build-command-guard.json');
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('build command guard', () => {
  // Covers: S2.1, S2.2, S3.1, S3.2, S7.1, S7.2, S8.1, S8.2
  it('executes entries in order, publishes bounded outcomes, and stops on a clean failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-run-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    const guard = join(root, '.git', 'command-guard.json');
    const seen: string[] = [];
    const outcomes: string[] = [];
    const runner = async (command: string) => {
      seen.push(command);
      if (command === 'fail') throw Object.assign(new Error('failed'), { exitCode: 1, stdout: '', stderr: 'one\ntwo' });
      return { exitCode: 0 as const, stdout: '', stderr: '' };
    };
    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: guard,
      slug: 'feature',
      entries: [
        { name: 'first', command: 'pass', timeoutSeconds: 1, commit: false },
        { name: 'broken', command: 'fail', timeoutSeconds: 1, commit: false },
        { name: 'later', command: 'later', timeoutSeconds: 1, commit: false },
      ],
      runner,
      emit: async (outcome) => { outcomes.push(`${outcome.name}:${outcome.kind}`); },
    });
    expect(seen).toEqual(['pass', 'fail']);
    expect(outcomes).toEqual(['first:unchanged', 'broken:failed']);
    expect(result).toMatchObject({ kind: 'failed', name: 'broken', reason: 'nonzero_exit', retained: false, output: 'one\ntwo' });
    await expect(inspectBuildCommandGuard(guard)).resolves.toEqual({ kind: 'absent' });
  });

  // Covers: S4.2, S4.3
  it('releases a no-op but retains authority for unauthorized edits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-edits-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    const guard = join(root, '.git', 'command-guard.json');
    const unchanged = await runBuildCommands({
      projectRoot: root, guardPath: guard, slug: 'feature',
      entries: [{ name: 'noop', command: 'true', timeoutSeconds: 1, commit: false }],
      runner: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    });
    expect(unchanged).toBeNull();
    await writeFile(join(root, 'unapproved.txt'), 'visible edit');
    const refused = await runBuildCommands({
      projectRoot: root, guardPath: guard, slug: 'feature',
      entries: [{ name: 'edit', command: 'true', timeoutSeconds: 1, commit: false }],
      runner: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    });
    expect(refused).toMatchObject({ kind: 'failed', reason: 'command edited files without commit permission', retained: true });
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'retained' });
  });

  // Covers: S4.1, S5.2, S5.3
  it('refuses mixed staged or untracked edits before an automatic command commit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-scope-fence-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'tracked.txt'), 'feature surface\n');
    await execa('git', ['add', 'tracked.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'feature surface'], { cwd: root });
    await writeFile(join(root, 'tracked.txt'), 'command candidate\n');
    await writeFile(join(root, 'outside.txt'), 'untracked companion\n');
    const refused = await runBuildCommands({
      projectRoot: root, guardPath: join(root, '.git', 'command-guard.json'), slug: 'feature',
      entries: [{ name: 'commit', command: 'true', timeoutSeconds: 1, commit: true }],
      runner: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    });
    expect(refused).toMatchObject({ kind: 'failed', reason: 'command edits are outside the frozen feature scope', retained: true });
    await expect(execa('git', ['status', '--porcelain'], { cwd: root })).resolves.toMatchObject({ stdout: expect.stringContaining('outside.txt') });
  });
  // Covers: S6.2
  it('Protect interrupted output: grants exclusive ownership and preserves a retained writer for recovery', async () => {
    const path = await guardPath();
    const first = await claimBuildCommandGuard(path, {
      owner: 'owner-a', command: 'format', branch: 'feat/example', child: 1,
    });
    expect(first.kind).toBe('retained');

    const second = await claimBuildCommandGuard(path, {
      owner: 'owner-b', command: 'format', branch: 'feat/example', child: 1,
    });
    expect(second).toMatchObject({ kind: 'retained', record: { owner: 'owner-a' } });
    expect(retainedBuildCommandGuardReason(second)).toContain('owner-a');
    await expect(inspectBuildCommandGuard(path)).resolves.toMatchObject({ kind: 'retained', record: { command: 'format' } });
  });

  // Covers: S6.2
  it('refuses a different owner release and only clears the exact owner record', async () => {
    const path = await guardPath();
    await claimBuildCommandGuard(path, { owner: 'owner-a', command: 'format', branch: 'feat/example' });

    await expect(releaseBuildCommandGuard(path, 'owner-b')).resolves.toMatchObject({ kind: 'malformed' });
    await expect(inspectBuildCommandGuard(path)).resolves.toMatchObject({ kind: 'retained', record: { owner: 'owner-a' } });
    await expect(releaseBuildCommandGuard(path, 'owner-a')).resolves.toEqual({ kind: 'absent' });
  });

  // Covers: S6.2
  it('Protect interrupted output: blocks settled-work staging while interrupted ownership is retained', async () => {
    const path = await guardPath();
    await claimBuildCommandGuard(path, { owner: 'interrupted', command: 'format', branch: 'feat/example' });
    const calls: string[][] = [];
    const result = await commitUncommittedBuildWork({
      projectRoot: join(path, '..', '..'),
      paths: ['src/changed.ts'],
      attempt: 1,
      git: async (args) => {
        calls.push(args);
        if (args.join(' ') === 'rev-parse --git-path ai-conductor-build-command-guard.json') {
          return { stdout: path };
        }
        return { stdout: '' };
      },
    });

    expect(result).toMatchObject({ kind: 'failed' });
    expect(result.kind === 'failed' && result.reason).toContain('retained command writer');
    expect(calls).not.toContainEqual(['add', '--', 'src/changed.ts']);
    await expect(inspectBuildCommandGuard(path)).resolves.toMatchObject({ kind: 'retained' });
  });

  // Covers: S6.2
  it('Protect interrupted output: a restarted Conductor with removed command config refuses a retained writer before validation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-restart-'));
    roots.push(root);
    await initTestRepo(root);
    const git = async (args: string[], options: { cwd?: string } = {}) => {
      const result = await execa('git', args, { cwd: options.cwd ?? root });
      return { stdout: result.stdout };
    };
    const guard = join(root, (await git(['rev-parse', '--git-path', 'ai-conductor-build-command-guard.json'])).stdout);
    await claimBuildCommandGuard(guard, { owner: 'interrupted', command: 'format', branch: 'feat/example' });
    const preCheck = join(root, 'pre-check-ran');
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events: new ConductorEventEmitter(),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      git,
      config: {},
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    const reason = await conductor.buildPreCheckMissReason();

    expect(reason).toContain('retained command writer');
    expect(reason).toContain('operator authorization');
    await expect(execa('test', ['-e', preCheck])).rejects.toThrow();
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'retained', record: { owner: 'interrupted' } });
  });

  // Covers: S6.2
  it('Protect interrupted output: a restarted Conductor refuses a malformed guard without clearing it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-malformed-'));
    roots.push(root);
    await initTestRepo(root);
    const git = async (args: string[], options: { cwd?: string } = {}) => {
      const result = await execa('git', args, { cwd: options.cwd ?? root });
      return { stdout: result.stdout };
    };
    const guard = join(root, (await git(['rev-parse', '--git-path', 'ai-conductor-build-command-guard.json'])).stdout);
    await writeFile(guard, '{not-json\n');
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events: new ConductorEventEmitter(),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      git,
      config: {},
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    await expect(conductor.buildPreCheckMissReason()).resolves.toContain('indeterminate command writer guard');
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'malformed' });
  });
});
