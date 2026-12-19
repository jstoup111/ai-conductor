import { describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';

import {
  confirmUntrackedRebasePaths,
  moveRebaseUntrackedPathsToQuarantine,
  parseUntrackedOverwriteRefusal,
  REBASE_UNTRACKED_QUARANTINE_DIR,
  applyRebaseVerdicts,
  makeGitRunner,
  performRebase,
  resolveRebaseConflicts,
  verifyAutostashRestoration,
  type GitRunner,
} from '../../src/engine/rebase.js';
import { readVerdict, writeVerdict } from '../../src/engine/gate-verdicts.js';

const execFile = promisify(execFileCb);

const refusal = [
  'error: The following untracked working tree files would be overwritten by checkout:',
  '\tgenerated/a.txt',
  '\tnested/generated/b.txt',
  'Please move or remove them before you switch branches.',
].join('\n');

describe('engine/rebase — refusal before rebase starts', () => {
  it('parses only the tab-indented paths in Git’s untracked-overwrite refusal', () => {
    expect(parseUntrackedOverwriteRefusal(refusal)).toEqual(['generated/a.txt', 'nested/generated/b.txt']);
    expect(parseUntrackedOverwriteRefusal('error: cannot rebase: You have unstaged changes.')).toEqual([]);
    expect(parseUntrackedOverwriteRefusal('fatal: could not detach HEAD')).toEqual([]);
    expect(parseUntrackedOverwriteRefusal('')).toEqual([]);
  });

  it('accepts only relative paths Git confirms are untracked', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-'));
    try {
      await writeFile(join(root, 'ok.txt'), 'safe\n');
      const calls: string[][] = [];
      const git: GitRunner = async (args) => {
        calls.push(args);
        return args.at(-1) === 'ok.txt'
          ? { exitCode: 0, stdout: '?? ok.txt\0', stderr: '' }
          : { exitCode: 0, stdout: ' M not-untracked.txt\0', stderr: '' };
      };

      await expect(confirmUntrackedRebasePaths(git, root, ['ok.txt'])).resolves.toEqual(['ok.txt']);
      await expect(confirmUntrackedRebasePaths(git, root, ['/tmp/nope'])).rejects.toThrow('/tmp/nope');
      await expect(confirmUntrackedRebasePaths(git, root, ['../nope'])).rejects.toThrow('../nope');
      await expect(confirmUntrackedRebasePaths(git, root, ['not-untracked.txt'])).rejects.toThrow('not-untracked.txt');
      expect(calls).toContainEqual(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', 'ok.txt']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('moves confirmed paths beneath the pipeline quarantine without overwriting an existing entry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-'));
    try {
      await writeFile(join(root, 'nested.txt'), 'original bytes\n');
      const quarantine = await moveRebaseUntrackedPathsToQuarantine(root, ['nested.txt']);
      expect(quarantine).toBe(join(root, REBASE_UNTRACKED_QUARANTINE_DIR));
      await expect(access(join(root, 'nested.txt'))).rejects.toThrow();
      await expect(readFile(join(quarantine, 'nested.txt'), 'utf8')).resolves.toBe('original bytes\n');

      await writeFile(join(root, 'first.txt'), 'first\n');
      await writeFile(join(root, 'second.txt'), 'second\n');
      await writeFile(join(quarantine, 'second.txt'), 'already here\n');
      await expect(moveRebaseUntrackedPathsToQuarantine(root, ['first.txt', 'second.txt'])).rejects.toThrow(
        'second.txt',
      );
      await expect(readFile(join(root, 'first.txt'), 'utf8')).resolves.toBe('first\n');
      await expect(readFile(join(quarantine, 'second.txt'), 'utf8')).resolves.toBe('already here\n');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('moves an untracked collision aside and retries the rebase once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-git-'));
    const g = (args: string[]) => execFile('git', args, { cwd: root });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'initial.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'initial']);

      await g(['checkout', '-q', '-b', 'feature']);
      await writeFile(join(root, 'feature.txt'), 'feature\n');
      await g(['add', 'feature.txt']);
      await g(['commit', '-q', '-m', 'feature']);
      await g(['checkout', '-q', 'main']);
      await writeFile(join(root, 'generated.txt'), 'base version\n');
      await g(['add', 'generated.txt']);
      await g(['commit', '-q', '-m', 'base']);
      await g(['checkout', '-q', 'feature']);
      await writeFile(join(root, 'generated.txt'), 'untracked version\n');

      const outcome = await performRebase(makeGitRunner(root), root, 'main');

      expect(outcome.kind).not.toBe('conflict_halt');
      await expect(readFile(join(root, 'generated.txt'), 'utf8')).resolves.toBe('base version\n');
      await expect(readFile(join(root, REBASE_UNTRACKED_QUARANTINE_DIR, 'generated.txt'), 'utf8')).resolves.toBe(
        'untracked version\n',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: S1.2, task:1
  it('halts a completed replay when autostash restoration leaves an unmerged index', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-autostash-'));
    const g = (args: string[]) => execFile('git', args, { cwd: root });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'shared.txt'), 'initial\n');
      await writeFile(join(root, 'feature.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'initial']);
      await g(['checkout', '-q', '-b', 'feature']);
      await writeFile(join(root, 'feature.txt'), 'feature\n');
      await g(['commit', '-q', '-am', 'feature']);
      await g(['checkout', '-q', 'main']);
      await writeFile(join(root, 'shared.txt'), 'base\n');
      await g(['commit', '-q', '-am', 'base']);
      await g(['checkout', '-q', 'feature']);
      await writeFile(join(root, 'shared.txt'), 'local dirty\n');

      let translated = 0;
      const outcome = await performRebase(makeGitRunner(root), root, 'main', {
        translateAfterRebase: async () => {
          translated += 1;
        },
      });
      const stash = (await g(['rev-parse', 'refs/stash'])).stdout.trim();

      expect(outcome).toMatchObject({
        kind: 'conflict_halt',
        conflicts: ['shared.txt'],
        resumeShape: 'completed-rebase',
      });
      expect(outcome.kind === 'conflict_halt' && outcome.reason).toContain(`saved autostash: ${stash}`);
      expect(outcome.kind === 'conflict_halt' && outcome.reason).toContain('affected paths: shared.txt');
      expect(translated).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: S1.4, task:1
  it('reports the verified feature autostash when a newer unrelated stash is created before restoration is checked', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-newer-stash-'));
    const stashRoot = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-stash-maker-'));
    const stashWorktree = join(stashRoot, 'worktree');
    const g = (args: string[], cwd = root) => execFile('git', args, { cwd });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'shared.txt'), 'initial\n');
      await writeFile(join(root, 'unrelated.txt'), 'initial\n');
      await writeFile(join(root, 'feature.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-qm', 'initial']);
      await g(['checkout', '-qb', 'feature']);
      await writeFile(join(root, 'feature.txt'), 'feature\n');
      await g(['commit', '-qam', 'feature']);
      await g(['checkout', '-q', 'main']);
      await writeFile(join(root, 'shared.txt'), 'base\n');
      await g(['commit', '-qam', 'base']);
      await g(['worktree', 'add', '-q', '-b', 'unrelated-stash', stashWorktree, 'main']);
      await writeFile(join(stashWorktree, 'unrelated.txt'), 'newer unrelated edits\n');
      await g(['checkout', '-q', 'feature']);
      await writeFile(join(root, 'shared.txt'), 'feature dirty edits\n');

      const real = makeGitRunner(root);
      let stashesBeforeRestoration: string[] = [];
      const git: GitRunner = async (args, opts) => {
        const result = await real(args, opts);
        if (args.join(' ') === 'rebase --autostash main' && result.exitCode === 0) {
          await g(['stash', 'push', '-m', 'newer unrelated stash'], stashWorktree);
          stashesBeforeRestoration = (await g(['stash', 'list', '--format=%H'])).stdout.trim().split('\n');
        }
        return result;
      };

      const outcome = await performRebase(git, root, 'main');
      const [newerUnrelatedStash, featureStash] = stashesBeforeRestoration;

      expect(stashesBeforeRestoration).toHaveLength(2);
      expect(newerUnrelatedStash).toMatch(/^[0-9a-f]{40}$/);
      expect(featureStash).toMatch(/^[0-9a-f]{40}$/);
      expect(outcome).toMatchObject({ kind: 'conflict_halt', resumeShape: 'completed-rebase' });
      expect(outcome.kind === 'conflict_halt' && outcome.reason).toContain(`saved autostash: ${featureStash}`);
      expect(outcome.kind === 'conflict_halt' && outcome.reason).not.toContain('stash@{0}');
      expect((await g(['show', featureStash!])).stdout).toContain('feature dirty edits');
      expect((await g(['stash', 'list', '--format=%H'])).stdout.trim().split('\n')).toEqual(stashesBeforeRestoration);
    } finally {
      await g(['worktree', 'remove', '--force', stashWorktree]).catch(() => undefined);
      await rm(stashRoot, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: S1.2, task:1
  it('halts a flattened replay reported as zero when autostash restoration leaves an unmerged index', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-flattened-autostash-'));
    const g = (args: string[]) => execFile('git', args, { cwd: root });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'shared.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-qm', 'initial']);
      await g(['checkout', '-qb', 'feature']);
      await writeFile(join(root, 'feature.txt'), 'feature\n');
      await g(['add', '.']);
      await g(['commit', '-qm', 'feature']);
      await g(['branch', 'side']);
      await g(['checkout', '-q', 'side']);
      await writeFile(join(root, 'side.txt'), 'side\n');
      await g(['add', '.']);
      await g(['commit', '-qm', 'side']);
      await g(['checkout', '-q', 'feature']);
      await g(['merge', '--no-ff', '-m', 'merge side', 'side']);
      await g(['checkout', '-q', 'main']);
      await writeFile(join(root, 'shared.txt'), 'base\n');
      await g(['commit', '-qam', 'base']);
      await g(['checkout', '-q', 'feature']);
      await writeFile(join(root, 'shared.txt'), 'local dirty\n');

      const real = makeGitRunner(root);
      const git: GitRunner = async (args, opts) => {
        const result = await real(args, opts);
        return args.includes('rebase') ? { ...result, exitCode: 0 } : result;
      };
      let translated = 0;
      const outcome = await performRebase(git, root, 'main', {
        translateAfterRebase: async () => {
          translated += 1;
        },
      });
      const stash = (await g(['rev-parse', 'refs/stash'])).stdout.trim();

      expect(outcome).toMatchObject({
        kind: 'conflict_halt',
        conflicts: ['shared.txt'],
        resumeShape: 'completed-rebase',
        flatten: expect.any(Object),
      });
      expect(outcome.kind === 'conflict_halt' && outcome.reason).toContain(`saved autostash: ${stash}`);
      expect(translated).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: S1.2, task:1
  it('halts a zero-exit quarantine retry when autostash restoration fails, retaining quarantine details', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-retry-autostash-'));
    const g = (args: string[]) => execFile('git', args, { cwd: root });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'shared.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-qm', 'initial']);
      await g(['checkout', '-qb', 'feature']);
      await writeFile(join(root, 'feature.txt'), 'feature\n');
      await g(['add', '.']);
      await g(['commit', '-qm', 'feature']);
      await g(['checkout', '-q', 'main']);
      await writeFile(join(root, 'shared.txt'), 'base\n');
      await writeFile(join(root, 'generated.txt'), 'base generated\n');
      await g(['add', '.']);
      await g(['commit', '-qm', 'base']);
      await g(['checkout', '-q', 'feature']);
      await writeFile(join(root, 'shared.txt'), 'local dirty\n');
      await writeFile(join(root, 'generated.txt'), 'untracked\n');

      const real = makeGitRunner(root);
      let replayCalls = 0;
      const git: GitRunner = async (args, opts) => {
        const result = await real(args, opts);
        if (args.includes('rebase') && ++replayCalls === 2) return { ...result, exitCode: 0 };
        return result;
      };
      let translated = 0;
      const outcome = await performRebase(git, root, 'main', {
        translateAfterRebase: async () => {
          translated += 1;
        },
      });
      const stash = (await g(['rev-parse', 'refs/stash'])).stdout.trim();
      const quarantine = join(root, REBASE_UNTRACKED_QUARANTINE_DIR);

      expect(replayCalls).toBe(2);
      expect(outcome).toMatchObject({
        kind: 'conflict_halt',
        conflicts: ['shared.txt'],
        resumeShape: 'completed-rebase',
        quarantine: { paths: ['generated.txt'], directory: quarantine },
      });
      expect(outcome.kind === 'conflict_halt' && outcome.reason).toContain(`saved autostash: ${stash}`);
      expect(outcome.kind === 'conflict_halt' && outcome.reason).toContain(`quarantine directory: ${quarantine}`);
      expect(outcome.kind === 'conflict_halt' && outcome.reason).toContain('quarantined paths: generated.txt');
      expect(translated).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: S1.1, task:1
  it('keeps a clean disjoint dirty edit and translates exactly once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-clean-autostash-'));
    const g = (args: string[]) => execFile('git', args, { cwd: root });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'feature.txt'), 'initial\n');
      await writeFile(join(root, 'base.txt'), 'initial\n');
      await writeFile(join(root, 'local.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'initial']);
      await g(['checkout', '-q', '-b', 'feature']);
      await writeFile(join(root, 'feature.txt'), 'feature\n');
      await g(['commit', '-q', '-am', 'feature']);
      await g(['checkout', '-q', 'main']);
      await writeFile(join(root, 'base.txt'), 'base\n');
      await g(['commit', '-q', '-am', 'base']);
      await g(['checkout', '-q', 'feature']);
      await writeFile(join(root, 'local.txt'), 'local dirty\n');
      let translated = 0;
      const outcome = await performRebase(makeGitRunner(root), root, 'main', {
        translateAfterRebase: async () => {
          translated += 1;
        },
      });
      expect(outcome.kind).not.toBe('conflict_halt');
      expect(await readFile(join(root, 'local.txt'), 'utf8')).toBe('local dirty\n');
      expect(translated).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: S1.3, S1.4, S1.5, task:1
  it('fails closed on retained or unverifiable saved-work evidence without guessing a stash location', async () => {
    const saved = 'a'.repeat(40);
    const runner =
      (overrides: Partial<Record<string, { exitCode: number; stdout: string; stderr: string }>> = {}): GitRunner =>
      async (args) => {
        const key = args.join(' ');
        if (overrides[key]) return overrides[key]!;
        if (key === 'diff --name-only -z --diff-filter=U') return { exitCode: 0, stdout: '', stderr: '' };
        if (key === `rev-parse --verify deadbeef^{commit}`) return { exitCode: 0, stdout: `${saved}\n`, stderr: '' };
        if (key === 'stash list --format=%H') return { exitCode: 0, stdout: '', stderr: '' };
        return { exitCode: 1, stdout: '', stderr: `unexpected ${key}` };
      };
    const replay = { exitCode: 0, stdout: '', stderr: 'Created autostash: deadbeef\n' };

    const retained = await verifyAutostashRestoration(
      runner({ 'stash list --format=%H': { exitCode: 0, stdout: `${saved}\n${'b'.repeat(40)}\n`, stderr: '' } }),
      replay,
    );
    expect(retained).toMatchObject({ ok: false, conflicts: [] });
    expect(retained.ok ? '' : retained.reason).toContain(`saved autostash: ${saved}`);
    const unreadableIndex = await verifyAutostashRestoration(
      runner({ 'diff --name-only -z --diff-filter=U': { exitCode: 2, stdout: '', stderr: 'broken index' } }),
      replay,
    );
    expect(unreadableIndex.ok ? '' : unreadableIndex.reason).toContain('could not verify autostash restoration index');
    await expect(
      verifyAutostashRestoration(
        runner({ [`rev-parse --verify deadbeef^{commit}`]: { exitCode: 1, stdout: '', stderr: 'missing' } }),
        replay,
      ),
    ).resolves.toMatchObject({ ok: false, reason: 'could not resolve the reported autostash object ID' });
  });

  it('conservatively revalidates aggregate gates for a healed review-input delta whose prior PASS lacks evidence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-git-'));
    const g = (args: string[]) => execFile('git', args, { cwd: root });
    const planPath = '.docs/plans/document-only-rebase.md';
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'initial.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'initial']);

      await g(['checkout', '-q', '-b', 'feature']);
      await mkdir(join(root, 'src'), { recursive: true });
      await writeFile(join(root, 'src', 'feature.ts'), 'export const feature = true;\n');
      await g(['add', 'src/feature.ts']);
      await g(['commit', '-q', '-m', 'feature']);

      await g(['checkout', '-q', 'main']);
      await mkdir(join(root, '.docs', 'plans'), { recursive: true });
      await writeFile(join(root, planPath), '# Active plan\n');
      await g(['add', planPath]);
      await g(['commit', '-q', '-m', 'base review input']);

      await g(['checkout', '-q', 'feature']);
      await mkdir(join(root, '.pipeline'), { recursive: true });
      await writeFile(
        join(root, '.pipeline', 'conduct-state.json'),
        JSON.stringify({ feature_desc: 'document-only-rebase' }),
      );
      await mkdir(join(root, '.docs', 'plans'), { recursive: true });
      await writeFile(join(root, planPath), '# Untracked collision\n');
      await writeVerdict(root, 'build', { satisfied: true, reason: 'prior BUILD', checkedAt: 1 });
      await writeVerdict(root, 'test_suite', { satisfied: true, reason: 'prior aggregate tests', checkedAt: 1 });
      await writeVerdict(root, 'build_review', { satisfied: true, reason: 'prior judged review', checkedAt: 1 });

      const outcome = await performRebase(makeGitRunner(root), root, 'main');

      expect(outcome).toMatchObject({
        kind: 'changed',
        changedCodePaths: [],
        allChangedPaths: [planPath],
        documentInputs: expect.arrayContaining([planPath]),
      });
      const verdicts = await applyRebaseVerdicts(root, outcome, false);
      // The bare PASS verdicts for the candidate
      // preservations carry no durable, applicable evidence, so the selective
      // rebase policy conservatively revalidates them too. BUILD remains
      // untouched for a document-only delta.
      expect(verdicts.kickedBack).toEqual(['build_review', 'test_suite', 'prd_audit', 'architecture_review_as_built']);
      await expect(readVerdict(root, 'build')).resolves.toMatchObject({ satisfied: true, reason: 'prior BUILD' });
      await expect(readVerdict(root, 'test_suite')).resolves.toMatchObject({
        satisfied: false,
        kickback: { from: 'rebase' },
      });
      await expect(readVerdict(root, 'build_review')).resolves.toMatchObject({
        satisfied: false,
        kickback: { from: 'rebase' },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('stops after one retry when the retry is refused again, retaining the quarantine', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-git-'));
    const g = (args: string[]) => execFile('git', args, { cwd: root });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'initial.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'initial']);
      await g(['checkout', '-q', '-b', 'feature']);
      await writeFile(join(root, 'feature.txt'), 'feature\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'feature']);
      await g(['checkout', '-q', 'main']);
      await writeFile(join(root, 'generated.txt'), 'base\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'base']);
      await g(['checkout', '-q', 'feature']);
      await writeFile(join(root, 'generated.txt'), 'untracked\n');

      const real = makeGitRunner(root);
      let rebaseCalls = 0;
      const git: GitRunner = async (args) => {
        if (args.join(' ') === 'rebase --autostash main' && ++rebaseCalls === 2) {
          return { exitCode: 1, stdout: '', stderr: refusal };
        }
        return real(args);
      };
      const outcome = await performRebase(git, root, 'main');

      expect(rebaseCalls).toBe(2);
      expect(outcome).toMatchObject({
        kind: 'conflict_halt',
        startFailure: true,
        quarantine: {
          paths: ['generated.txt'],
          directory: join(root, REBASE_UNTRACKED_QUARANTINE_DIR),
        },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('carries quarantine through a resolver-enabled retry conflict on another file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-git-'));
    const g = (args: string[]) => execFile('git', args, { cwd: root });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'conflict.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'initial']);
      await g(['checkout', '-q', '-b', 'feature']);
      await writeFile(join(root, 'conflict.txt'), 'feature\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'feature conflict']);
      await g(['checkout', '-q', 'main']);
      await writeFile(join(root, 'conflict.txt'), 'base\n');
      await writeFile(join(root, 'generated.txt'), 'base generated\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'base conflict and generated']);
      await g(['checkout', '-q', 'feature']);
      await writeFile(join(root, 'generated.txt'), 'untracked generated\n');

      const outcome = await performRebase(makeGitRunner(root), root, 'main');
      expect(outcome).toMatchObject({
        kind: 'conflict_halt',
        conflicts: ['conflict.txt'],
        quarantine: {
          paths: ['generated.txt'],
          directory: join(root, REBASE_UNTRACKED_QUARANTINE_DIR),
        },
      });
      const resolved = await resolveRebaseConflicts(
        makeGitRunner(root),
        root,
        outcome,
        async () => ({ resolved: false, reason: 'leave for human' }),
        1,
      );
      expect(resolved).toMatchObject({
        kind: 'conflict_halt',
        reason: 'leave for human',
        quarantine: outcome.quarantine,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses a named non-untracked path without moving it or retrying', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-git-'));
    const g = (args: string[]) => execFile('git', args, { cwd: root });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'tracked.txt'), 'tracked\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'initial']);
      await g(['checkout', '-q', '-b', 'feature']);
      await writeFile(join(root, 'feature.txt'), 'feature\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'feature']);
      await g(['checkout', '-q', 'main']);
      await writeFile(join(root, 'base.txt'), 'base\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'base']);
      await g(['checkout', '-q', 'feature']);
      const real = makeGitRunner(root);
      let rebaseCalls = 0;
      const outcome = await performRebase(
        async (args) => {
          if (args.join(' ') === 'rebase --autostash main') {
            rebaseCalls += 1;
            return {
              exitCode: 1,
              stdout: '',
              stderr: refusal.replace('generated/a.txt', 'tracked.txt').replace('\n\tnested/generated/b.txt', ''),
            };
          }
          return real(args);
        },
        root,
        'main',
      );
      expect(outcome).toMatchObject({ kind: 'conflict_halt', startFailure: true });
      expect(rebaseCalls).toBe(1);
      await expect(readFile(join(root, 'tracked.txt'), 'utf8')).resolves.toBe('tracked\n');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses an occupied quarantine destination without moving or retrying', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-start-blocked-git-'));
    const g = (args: string[]) => execFile('git', args, { cwd: root });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@example.test']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(root, 'initial.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'initial']);
      await g(['checkout', '-q', '-b', 'feature']);
      await writeFile(join(root, 'feature.txt'), 'feature\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'feature']);
      await g(['checkout', '-q', 'main']);
      await writeFile(join(root, 'generated.txt'), 'base\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'base']);
      await g(['checkout', '-q', 'feature']);
      await writeFile(join(root, 'generated.txt'), 'untracked\n');
      await mkdir(join(root, REBASE_UNTRACKED_QUARANTINE_DIR), { recursive: true });
      await writeFile(join(root, REBASE_UNTRACKED_QUARANTINE_DIR, 'generated.txt'), 'occupied\n');
      let rebaseCalls = 0;
      const real = makeGitRunner(root);
      const outcome = await performRebase(
        async (args) => {
          if (args.join(' ') === 'rebase --autostash main') rebaseCalls += 1;
          return real(args);
        },
        root,
        'main',
      );
      expect(outcome).toMatchObject({ kind: 'conflict_halt', startFailure: true });
      expect(rebaseCalls).toBe(1);
      await expect(readFile(join(root, 'generated.txt'), 'utf8')).resolves.toBe('untracked\n');
      await expect(readFile(join(root, REBASE_UNTRACKED_QUARANTINE_DIR, 'generated.txt'), 'utf8')).resolves.toBe(
        'occupied\n',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
