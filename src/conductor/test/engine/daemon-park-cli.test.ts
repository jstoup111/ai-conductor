import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, mkdir, realpath, writeFile, readFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import {
  detectDaemonParkCommand,
  dispatchDaemonPark,
  validateSlug,
  resolveMainRepoRoot,
} from '../../src/engine/daemon-park-cli.js';
import { isOperatorParked, __resetResolveCacheForTests } from '../../src/engine/park-marker.js';
import { discoverBacklog } from '../../src/engine/daemon-backlog.js';
import { acquireFeatureDispatchLease } from '../../src/engine/feature-dispatch-lease.js';

const execFile = promisify(execFileCb);

describe('engine/daemon-park-cli', () => {
  let root: string;

  const makeWorktree = async (r: string, slug: string) => {
    await mkdir(join(r, '.worktrees', slug), { recursive: true });
  };

  /** Initialize a real git repo at root with a linked worktree. */
  const initGitRepoWithWorktree = async (r: string, slug: string) => {
    const g = (args: string[], cwd = r) => execFile('git', args, { cwd });
    try {
      // Initialize main repo
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@t.com']);
      await g(['config', 'user.name', 'T']);
      await g(['config', 'commit.gpgsign', 'false']);
      await writeFile(join(r, 'README.md'), '# base\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'init']);

      // Create worktree
      const worktreeDir = join(r, '.worktrees', slug);
      await mkdir(worktreeDir, { recursive: true });
      await g(['worktree', 'add', '-b', `spec/${slug}`, worktreeDir, 'main']);
      return worktreeDir;
    } catch (err) {
      // If git commands fail, just create the directory structure
      await mkdir(join(r, '.worktrees', slug), { recursive: true });
      return join(r, '.worktrees', slug);
    }
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'daemon-park-cli-'));
    __resetResolveCacheForTests();
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    __resetResolveCacheForTests();
  });

  describe('resolveMainRepoRoot', () => {
    const git = (cwd: string, ...args: string[]) => execFile('git', args, { cwd });

    it('resolves the same root from the main root, a nested subdir, and a linked worktree', async () => {
      const repoRoot = await realpath(root);
      await git(repoRoot, 'init', '-q');
      await git(repoRoot, 'config', 'user.email', 'test@example.com');
      await git(repoRoot, 'config', 'user.name', 'Test');
      const { writeFile } = await import('node:fs/promises');
      await writeFile(join(repoRoot, 'README.md'), '# repo\n');
      await git(repoRoot, 'add', '.');
      await git(repoRoot, 'commit', '-q', '-m', 'initial');

      const fromRoot = await resolveMainRepoRoot(repoRoot);
      expect(fromRoot).toEqual({ root: repoRoot });

      const nestedDir = join(repoRoot, 'a', 'b', 'c');
      await mkdir(nestedDir, { recursive: true });
      const fromNested = await resolveMainRepoRoot(nestedDir);
      expect(fromNested).toEqual({ root: repoRoot });

      const worktreeParent = await mkdtemp(join(tmpdir(), 'daemon-park-cli-wt-'));
      const worktreePath = join(await realpath(worktreeParent), 'linked-wt');
      await git(repoRoot, 'branch', 'wt-branch');
      await git(repoRoot, 'worktree', 'add', worktreePath, 'wt-branch');
      try {
        const fromWorktree = await resolveMainRepoRoot(worktreePath);
        expect(fromWorktree).toEqual({ root: repoRoot });
      } finally {
        await git(repoRoot, 'worktree', 'remove', '--force', worktreePath).catch(() => {});
        await rm(worktreeParent, { recursive: true, force: true });
      }
    });

    it('returns a clear error (not "slug not found") when called outside any git repo', async () => {
      const outsideDir = await mkdtemp(join(tmpdir(), 'daemon-park-cli-outside-'));
      try {
        const result = await resolveMainRepoRoot(outsideDir);
        expect('error' in result).toBe(true);
        if ('error' in result) {
          expect(result.error.toLowerCase()).toContain('daemon park <slug>');
          expect(result.error.toLowerCase()).not.toContain('slug not found');
        }
      } finally {
        await rm(outsideDir, { recursive: true, force: true });
      }
    });
  });

  describe('reconcile-parked command detection', () => {
    it('recognizes exactly one reconciliation slug and preserves usage errors for pre-boot dispatch', () => {
      expect(detectDaemonParkCommand(['node', 'conduct', 'daemon', 'reconcile-parked', 'done'])).toEqual({
        kind: 'reconcile-parked',
        slug: 'done',
      });
      expect(detectDaemonParkCommand(['node', 'conduct', 'daemon', 'reconcile-parked'])).toMatchObject({
        kind: 'reconcile-parked',
      });
      expect(detectDaemonParkCommand(['node', 'conduct', 'daemon', 'reconcile-parked', 'one', 'two'])).toMatchObject({
        kind: 'reconcile-parked',
      });
    });
  });

  describe('dispatchDaemonPark reconcile-parked', () => {
    it('prints guarded cleanup steps and succeeds independently of the auto-cleanup toggle', async () => {
      const out: string[] = [];
      const reconcileMergedPark = vi.fn().mockResolvedValue({
        slug: 'merged',
        steps: ['worktree-removed', 'branch-deleted', 'unparked'],
      });

      const code = await dispatchDaemonPark(
        { kind: 'reconcile-parked', slug: 'merged' },
        { cwd: root, out: (line) => out.push(line), reconcileMergedPark },
      );

      expect({ code, calls: reconcileMergedPark.mock.calls, out }).toEqual({
        code: 0,
        // rem-adr-003: the verb always supplies the ST-916 record-repair
        // hand-off, so the operator path reaches the same repair flow as the
        // daemon sweep instead of deferring a record-missing park forever.
        calls: [
          [
            {
              projectRoot: root,
              slug: 'merged',
              log: expect.any(Function),
              requestRecordRepair: expect.any(Function),
              teardownTimeoutSeconds: 120,
              verbose: false,
            },
          ],
        ],
        out: ["Reconciled 'merged': worktree-removed, branch-deleted, unparked"],
      });
    });

    it('refuses an ancestry-check failure without offering a force path', async () => {
      const out: string[] = [];
      const reconcileMergedPark = vi.fn().mockResolvedValue({
        slug: 'unmerged',
        steps: [],
        refusal: 'ancestry-check-failed',
      });

      const code = await dispatchDaemonPark(
        { kind: 'reconcile-parked', slug: 'unmerged' },
        { cwd: root, out: (line) => out.push(line), reconcileMergedPark },
      );

      expect(code).toBe(1);
      expect(out.join('\n')).toContain("Could not reconcile 'unmerged': ancestry-check-failed");
      expect(out.join('\n')).not.toMatch(/force/i);
    });

    it('prints the helper-derived in-flight refusal', async () => {
      const out: string[] = [];
      const reconcileMergedPark = vi.fn().mockResolvedValue({
        slug: 'active-feature',
        steps: [],
        refusal: 'in-flight',
      });

      const code = await dispatchDaemonPark(
        { kind: 'reconcile-parked', slug: 'active-feature' },
        { cwd: root, out: (line) => out.push(line), reconcileMergedPark },
      );

      expect({ code, out }).toEqual({
        code: 1,
        out: ["Could not reconcile 'active-feature': in-flight"],
      });
    });

    it('renders unmerged commits and an explicit overflow suffix without offering a force path', async () => {
      const out: string[] = [];
      const reconcileMergedPark = vi.fn().mockResolvedValue({
        slug: 'unmerged',
        steps: [],
        refusal: 'unmerged-commits',
        unmergedCommits: {
          commits: [
            { sha: 'abc1234', subject: 'WIP backup' },
            { sha: 'def5678', subject: 'preserve operator state' },
          ],
          overflow: 2,
        },
      });

      const code = await dispatchDaemonPark(
        { kind: 'reconcile-parked', slug: 'unmerged' },
        { cwd: root, out: (line) => out.push(line), reconcileMergedPark },
      );

      expect(code).toBe(1);
      expect(out).toEqual([
        "Could not reconcile 'unmerged': unmerged-commits",
        'abc1234 WIP backup',
        'def5678 preserve operator state',
        '… and 2 more',
      ]);
      expect(out.join('\n')).not.toMatch(/force/i);
    });

    it('rejects malformed and usage-error arguments without invoking the guarded helper', async () => {
      const reconcileMergedPark = vi.fn();
      const malformedOut: string[] = [];
      const malformedCode = await dispatchDaemonPark(
        { kind: 'reconcile-parked', slug: 'bad/slug' },
        {
          cwd: root,
          out: (line) => malformedOut.push(line),
          reconcileMergedPark,
        },
      );
      const usageOut: string[] = [];
      const usageCode = await dispatchDaemonPark(
        { kind: 'reconcile-parked', invalidArgs: true },
        { cwd: root, out: (line) => usageOut.push(line), reconcileMergedPark },
      );

      expect({ malformedCode, malformedOut, usageCode, usageOut, usageCalls: reconcileMergedPark.mock.calls }).toEqual({
        malformedCode: 1,
        malformedOut: ["Could not reconcile 'bad/slug': invalid-slug"],
        usageCode: 1,
        usageOut: ['Usage: conduct daemon reconcile-parked <slug>'],
        usageCalls: [],
      });
    });
  });

  describe('dispatchDaemonPark reclaim-worktree', () => {
    it('runs bin/teardown before removal without changing the normal reclaim output', async () => {
      const slug = 'retained-worktree';
      const worktreePath = join(root, '.worktrees', slug);
      await mkdir(join(worktreePath, 'bin'), { recursive: true });
      const teardownPath = join(worktreePath, 'bin', 'teardown');
      await writeFile(teardownPath, '#!/bin/sh\nprintf released > teardown-ran\n');
      await chmod(teardownPath, 0o755);
      const out: string[] = [];
      const removeWorktree = vi.fn(async (_repoRoot: string, path: string) => {
        expect(await readFile(join(path, 'teardown-ran'), 'utf-8')).toBe('released');
      });

      const code = await dispatchDaemonPark(
        { kind: 'reclaim-worktree', slug },
        { cwd: root, out: (line) => out.push(line), removeWorktree },
      );

      expect({ code, calls: removeWorktree.mock.calls, out }).toEqual({
        code: 0,
        calls: [[root, worktreePath]],
        out: [`Reclaiming retained worktree: ${worktreePath}`, `Removed retained worktree '${slug}': ${worktreePath}`],
      });
    });

    it.each([
      [true, ['teardown: first release', 'teardown: second release']],
      [false, ['teardown: 2 line(s) of output suppressed (set daemon_verbose: true to echo them)']],
    ])('uses daemon_verbose=%s to control successful teardown output', async (verbose, teardownOutput) => {
      const slug = `verbose-${verbose}`;
      const worktreePath = join(root, '.worktrees', slug);
      await mkdir(join(worktreePath, 'bin'), { recursive: true });
      await mkdir(join(root, '.ai-conductor'), { recursive: true });
      await writeFile(join(root, '.ai-conductor', 'config.yml'), `daemon_verbose: ${verbose}\n`);
      await writeFile(
        join(worktreePath, 'bin', 'teardown'),
        '#!/bin/sh\nprintf "first release\\n\\nsecond release\\n"\n',
      );
      await chmod(join(worktreePath, 'bin', 'teardown'), 0o755);
      const out: string[] = [];

      const code = await dispatchDaemonPark(
        { kind: 'reclaim-worktree', slug },
        { cwd: root, out: (line) => out.push(line), removeWorktree: vi.fn() },
      );

      expect({ code, teardownOutput: out.slice(1, -1) }).toEqual({ code: 0, teardownOutput });
    });

    it('does not run teardown for refused or empty reclaims, and contains a teardown failure', async () => {
      const refusedSlug = 'in-progress-worktree';
      const refusedWorktreePath = join(root, '.worktrees', refusedSlug);
      await mkdir(join(refusedWorktreePath, 'bin'), { recursive: true });
      const refusedTeardownPath = join(refusedWorktreePath, 'bin', 'teardown');
      await writeFile(refusedTeardownPath, '#!/bin/sh\nprintf released > teardown-ran\n');
      await chmod(refusedTeardownPath, 0o755);
      await mkdir(join(refusedWorktreePath, '.pipeline'), { recursive: true });
      await writeFile(
        join(refusedWorktreePath, '.pipeline', 'conduct-state.json'),
        JSON.stringify({ feature_desc: refusedSlug, last_step: 'explore' }),
      );
      const refusedRemove = vi.fn();

      const refusedCode = await dispatchDaemonPark(
        { kind: 'reclaim-worktree', slug: refusedSlug },
        { cwd: root, out: () => {}, removeWorktree: refusedRemove },
      );

      expect(refusedCode).toBe(1);
      expect(refusedRemove).not.toHaveBeenCalled();
      await expect(readFile(join(refusedWorktreePath, 'teardown-ran'), 'utf-8')).rejects.toMatchObject({
        code: 'ENOENT',
      });

      const emptyRemove = vi.fn();
      const emptyCode = await dispatchDaemonPark(
        { kind: 'reclaim-worktree', slug: 'missing-worktree' },
        { cwd: root, out: () => {}, removeWorktree: emptyRemove },
      );

      expect(emptyCode).toBe(0);
      expect(emptyRemove).not.toHaveBeenCalled();

      const failingSlug = 'failing-worktree';
      const failingWorktreePath = join(root, '.worktrees', failingSlug);
      await mkdir(join(failingWorktreePath, 'bin'), { recursive: true });
      const failingTeardownPath = join(failingWorktreePath, 'bin', 'teardown');
      await writeFile(failingTeardownPath, '#!/bin/sh\nexit 1\n');
      await chmod(failingTeardownPath, 0o755);
      const failingRemove = vi.fn();

      const failingCode = await dispatchDaemonPark(
        { kind: 'reclaim-worktree', slug: failingSlug },
        { cwd: root, out: () => {}, removeWorktree: failingRemove },
      );

      expect(failingCode).toBe(0);
      expect(failingRemove).toHaveBeenCalledWith(root, failingWorktreePath);
    });
  });

  describe('detectDaemonParkCommand', () => {
    const argv = (...rest: string[]) => ['node', 'conduct', ...rest];

    it('detects `daemon park <slug>`', () => {
      expect(detectDaemonParkCommand(argv('daemon', 'park', 'my-slug'))).toEqual({
        kind: 'park',
        slug: 'my-slug',
      });
    });

    it('detects `daemon unpark <slug>`', () => {
      expect(detectDaemonParkCommand(argv('daemon', 'unpark', 'my-slug'))).toEqual({
        kind: 'unpark',
        slug: 'my-slug',
      });
    });

    it("does not match a typo'd sub-verb", () => {
      expect(detectDaemonParkCommand(argv('daemon', 'parkk', 'my-slug'))).toBeNull();
    });

    it('does not match unrelated daemon sub-verbs', () => {
      expect(detectDaemonParkCommand(argv('daemon', 'observe'))).toBeNull();
      expect(detectDaemonParkCommand(argv('daemon', 'status'))).toBeNull();
    });

    it('returns null when the slug is missing', () => {
      expect(detectDaemonParkCommand(argv('daemon', 'park'))).toBeNull();
    });
  });

  describe('dispatchDaemonPark', () => {
    it.each(['running', 'preparing'] as const)(
      'reports a %s step and attempt after writing the park marker',
      async (phase) => {
        const slug = `active-${phase}`;
        await makeWorktree(root, slug);
        await mkdir(join(root, '.worktrees', slug, '.pipeline'), { recursive: true });
        await writeFile(
          join(root, '.worktrees', slug, '.pipeline', 'events.jsonl'),
          `${JSON.stringify({
            type: 'provider_attempt',
            step: 'build',
            lifecycle: { phase, attemptId: 'build-2', recoveryCount: 0 },
          })}\n`,
        );
        const out: string[] = [];

        const code = await dispatchDaemonPark(
          { kind: 'park', slug },
          {
            cwd: root,
            out: (line) => out.push(line),
            readPidRecord: async () => ({
              pid: 123,
              uuid: 'daemon',
              startedAt: '2026-09-23T00:00:00.000Z',
              engineDir: '/tmp',
            }),
            isLive: () => true,
          },
        );

        expect(code).toBe(0);
        expect(await isOperatorParked(root, slug)).toBe(true);
        expect(out.join('\n')).toMatch(/still running.*build.*build-2/i);
      },
    );

    it('reports fully stopped when the daemon is not live', async () => {
      const slug = 'stopped-build';
      await makeWorktree(root, slug);
      const out: string[] = [];

      const code = await dispatchDaemonPark(
        { kind: 'park', slug },
        { cwd: root, out: (line) => out.push(line), readPidRecord: async () => null },
      );

      expect(code).toBe(0);
      expect(await isOperatorParked(root, slug)).toBe(true);
      expect(out.join('\n')).toMatch(/fully stopped/i);
    });

    it('reports unknown, never fully stopped, when the pidfile cannot be read', async () => {
      const slug = 'unreadable-pidfile';
      await makeWorktree(root, slug);
      const out: string[] = [];

      const code = await dispatchDaemonPark(
        { kind: 'park', slug },
        {
          cwd: root,
          out: (line) => out.push(line),
          readPidRecordDiagnosed: async () => ({ kind: 'unreadable' }),
        },
      );

      expect(code).toBe(0);
      expect(await isOperatorParked(root, slug)).toBe(true);
      expect(out.join('\n')).toMatch(/unknown/i);
      expect(out.join('\n')).not.toMatch(/fully stopped/i);
    });

    it('reports fully stopped for a settled attempt and for a known slug without a worktree', async () => {
      const settledSlug = 'settled-build';
      await makeWorktree(root, settledSlug);
      await mkdir(join(root, '.worktrees', settledSlug, '.pipeline'), { recursive: true });
      await writeFile(
        join(root, '.worktrees', settledSlug, '.pipeline', 'events.jsonl'),
        `${JSON.stringify({
          type: 'provider_attempt',
          step: 'build',
          lifecycle: { phase: 'settled', attemptId: 'build-2', recoveryCount: 0, outcome: 'completed' },
        })}\n`,
      );
      const settledOut: string[] = [];
      const settledCode = await dispatchDaemonPark(
        { kind: 'park', slug: settledSlug },
        {
          cwd: root,
          out: (line) => settledOut.push(line),
          readPidRecord: async () => ({
            pid: 123,
            uuid: 'daemon',
            startedAt: '2026-09-23T00:00:00.000Z',
            engineDir: '/tmp',
          }),
          isLive: () => true,
        },
      );

      const missingSlug = 'no-worktree';
      await mkdir(join(root, '.docs', 'plans'), { recursive: true });
      await writeFile(join(root, '.docs', 'plans', `${missingSlug}.md`), '# known\n');
      const missingOut: string[] = [];
      const missingCode = await dispatchDaemonPark(
        { kind: 'park', slug: missingSlug },
        { cwd: root, out: (line) => missingOut.push(line), readPidRecord: async () => null },
      );

      expect({ settledCode, missingCode }).toEqual({ settledCode: 0, missingCode: 0 });
      expect(await isOperatorParked(root, settledSlug)).toBe(true);
      expect(await isOperatorParked(root, missingSlug)).toBe(true);
      expect(settledOut.join('\n')).toMatch(/fully stopped/i);
      expect(missingOut.join('\n')).toMatch(/fully stopped/i);
    });

    it.each([
      [
        'unreadable events',
        async (slug: string) => {
          await mkdir(join(root, '.worktrees', slug, '.pipeline', 'events.jsonl'), { recursive: true });
        },
      ],
      [
        'malformed provider attempts',
        async (slug: string) => {
          await mkdir(join(root, '.worktrees', slug, '.pipeline'), { recursive: true });
          await writeFile(
            join(root, '.worktrees', slug, '.pipeline', 'events.jsonl'),
            `${JSON.stringify({ type: 'provider_attempt', step: 'build', lifecycle: { phase: 'nonsense' } })}\n`,
          );
        },
      ],
      ['liveness lookup error', async (_slug: string) => {}],
    ])('reports unknown work without changing park success for %s', async (reason, setup) => {
      const slug = `unknown-${reason.replaceAll(' ', '-')}`;
      await makeWorktree(root, slug);
      await setup(slug);
      const out: string[] = [];
      const lookup =
        reason === 'liveness lookup error'
          ? async () => {
              throw new Error('pidfile unreadable');
            }
          : async () => ({ pid: 123, uuid: 'daemon', startedAt: '2026-09-23T00:00:00.000Z', engineDir: '/tmp' });

      const code = await dispatchDaemonPark(
        { kind: 'park', slug },
        { cwd: root, out: (line) => out.push(line), readPidRecord: lookup, isLive: () => true },
      );

      expect(code).toBe(0);
      expect(await isOperatorParked(root, slug)).toBe(true);
      expect(out.join('\n')).toMatch(/unknown/i);
      expect(out.join('\n')).not.toMatch(/fully stopped/i);
    });

    it('reports work when re-parking an already parked feature', async () => {
      const slug = 'repark-active';
      await makeWorktree(root, slug);
      await dispatchDaemonPark({ kind: 'park', slug }, { cwd: root, out: () => {} });
      const out: string[] = [];

      const code = await dispatchDaemonPark(
        { kind: 'park', slug },
        { cwd: root, out: (line) => out.push(line), readPidRecord: async () => null },
      );

      expect(code).toBe(0);
      expect(out.join('\n')).toMatch(/already parked/i);
      expect(out.join('\n')).toMatch(/fully stopped/i);
    });

    it('park writes the marker and prints a confirmation naming the slug', async () => {
      await makeWorktree(root, 'feat-widgets');
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'park', slug: 'feat-widgets' },
        { cwd: root, out: (l) => out.push(l) },
      );
      expect(code).toBe(0);
      expect(await isOperatorParked(root, 'feat-widgets')).toBe(true);
      const joined = out.join('\n');
      expect(joined).toContain('feat-widgets');
      expect(joined.toLowerCase()).toContain('will not be dispatched or re-kicked until unparked');
    });

    it('parks a stacked feature while its live dispatch owner holds the lease, then preserves that marker on re-park', async () => {
      const slug = 'stacked-live-owner';
      await initGitRepoWithWorktree(root, slug);
      const acquired = await acquireFeatureDispatchLease(root, slug, 'live stacked dispatch');
      expect(acquired.kind).toBe('acquired');
      if (acquired.kind !== 'acquired') return;
      try {
        const first = await dispatchDaemonPark({ kind: 'park', slug }, { cwd: root, out: () => {} });
        const markerPath = join(root, '.daemon', 'parked', slug);
        const original = await readFile(markerPath, 'utf8');

        const second = await dispatchDaemonPark({ kind: 'park', slug }, { cwd: root, out: () => {} });

        expect(first).toBe(0);
        expect(second).toBe(0);
        expect(await isOperatorParked(root, slug)).toBe(true);
        expect(await readFile(markerPath, 'utf8')).toBe(original);
      } finally {
        await acquired.lease.release();
      }
    });

    it('park is idempotent — re-parking an already-parked slug does not throw', async () => {
      await makeWorktree(root, 'feat-widgets');
      const out: string[] = [];
      await dispatchDaemonPark({ kind: 'park', slug: 'feat-widgets' }, { cwd: root, out: () => {} });
      const code = await dispatchDaemonPark(
        { kind: 'park', slug: 'feat-widgets' },
        { cwd: root, out: (l) => out.push(l) },
      );
      expect(code).toBe(0);
      expect(await isOperatorParked(root, 'feat-widgets')).toBe(true);
    });

    it('re-park reports the existing park and preserves the original marker (mtime unchanged)', async () => {
      await makeWorktree(root, 'feat-widgets');
      await dispatchDaemonPark({ kind: 'park', slug: 'feat-widgets' }, { cwd: root, out: () => {} });
      const { stat } = await import('node:fs/promises');
      const markerPath = join(root, '.daemon', 'parked', 'feat-widgets');
      const before = await stat(markerPath);

      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'park', slug: 'feat-widgets' },
        { cwd: root, out: (l) => out.push(l) },
      );
      const after = await stat(markerPath);

      expect(code).toBe(0);
      expect(after.mtimeMs).toBe(before.mtimeMs);
      const joined = out.join('\n').toLowerCase();
      expect(joined).toContain('already parked');
    });

    it('unpark removes the marker and prints a confirmation', async () => {
      await makeWorktree(root, 'feat-widgets');
      await dispatchDaemonPark({ kind: 'park', slug: 'feat-widgets' }, { cwd: root, out: () => {} });
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'unpark', slug: 'feat-widgets' },
        { cwd: root, out: (l) => out.push(l) },
      );
      expect(code).toBe(0);
      expect(await isOperatorParked(root, 'feat-widgets')).toBe(false);
      expect(out.join('\n')).toContain('feat-widgets');
    });

    it.each([
      ['mechanical', 'mechanical', 'mechanical', true],
      ['absent sidecar', undefined, 'unclassified', true],
      ['legacy', 'legacy', 'legacy', true],
      ['over-scope', 'over-scope', 'over-scope', false],
      ['kickback-cap', 'kickback-cap', 'kickback-cap', false],
      ['needs-human', 'needs-human', 'needs-human', false],
      ['plan-gap', 'plan-gap', 'plan-gap', false],
      ['protected-artifact', 'protected-artifact', 'protected-artifact', false],
      ['future class', 'future-class', 'future-class', false],
      ['unreadable sidecar', 'directory', 'unreadable', false],
    ])(
      'unparked parked live HALT %s prints recovery without changing HALT files',
      async (_fixture, haltClass, expectedClass, removesBoth) => {
        const slug = `halt-${expectedClass.replace(/[^a-z0-9]+/g, '-')}`;
        const worktreeDir = join(root, '.worktrees', slug);
        const pipelineDir = join(worktreeDir, '.pipeline');
        await makeWorktree(root, slug);
        await dispatchDaemonPark({ kind: 'park', slug }, { cwd: root, out: () => {} });
        await mkdir(pipelineDir, { recursive: true });

        const haltPath = join(pipelineDir, 'HALT');
        const haltClassPath = join(pipelineDir, 'HALT.class');
        const clearedPath = join(pipelineDir, 'HALT.cleared');
        await writeFile(haltPath, `halt body for ${expectedClass}\n`);
        await writeFile(clearedPath, 'previously cleared\n');
        if (haltClass === 'directory') {
          await mkdir(haltClassPath);
        } else if (haltClass !== undefined) {
          await writeFile(haltClassPath, `${haltClass}\n`);
        }

        const before = {
          halt: await readFile(haltPath, 'utf8'),
          cleared: await readFile(clearedPath, 'utf8'),
          haltClass:
            haltClass === undefined || haltClass === 'directory' ? haltClass : await readFile(haltClassPath, 'utf8'),
        };
        const out: string[] = [];
        const code = await dispatchDaemonPark({ kind: 'unpark', slug }, { cwd: root, out: (line) => out.push(line) });
        const joined = out.join('\n');

        expect(code).toBe(0);
        expect(await isOperatorParked(root, slug)).toBe(false);
        expect(joined).toContain(`Unparked '${slug}' and reset no-evidence counter.`);
        expect(joined).toContain(`class: ${expectedClass}`);
        expect(joined).toContain('will not resume until the HALT is cleared');
        expect(joined).not.toContain('normal dispatch and re-kick resume');
        expect(await readFile(haltPath, 'utf8')).toBe(before.halt);
        expect(await readFile(clearedPath, 'utf8')).toBe(before.cleared);
        if (before.haltClass === undefined) {
          await expect(readFile(haltClassPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        } else if (before.haltClass === 'directory') {
          expect((await (await import('node:fs/promises')).stat(haltClassPath)).isDirectory()).toBe(true);
        } else {
          expect(await readFile(haltClassPath, 'utf8')).toBe(before.haltClass);
        }
        await expect(readFile(join(pipelineDir, 'REKICK'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

        if (removesBoth) {
          expect(joined).toContain(`rm ${haltPath} ${haltClassPath}`);
        } else if (expectedClass !== 'over-scope') {
          expect(joined).not.toContain('rm ');
        }
        if (expectedClass === 'over-scope') {
          expect(joined).toContain(`record each decision in ${haltPath}`);
          expect(joined).toContain(`ai-conductor halt clear --feature ${slug} --rationale "<why>"`);
        }
        if (expectedClass === 'kickback-cap') {
          expect(joined).toContain('ai-conductor kickback-budget');
        }
        if (['needs-human', 'plan-gap', 'protected-artifact', 'future-class', 'unreadable'].includes(expectedClass)) {
          expect(joined).toContain(`resolve the cause recorded in ${haltPath} before the HALT is cleared`);
          expect(joined).toContain('docs/runbooks/stalled-or-stuck-feature.md');
        }
        if (['kickback-cap', 'future-class', 'unreadable'].includes(expectedClass)) {
          const recoveryLines = out
            .filter((line) => line.startsWith('To resume:'))
            .map((line) => line.replaceAll(worktreeDir, '<worktree>'));
          expect(recoveryLines).not.toEqual(
            expect.arrayContaining([expect.stringMatching(/\b(unlink|remove|delete)\b|rm /i)]),
          );
        }
      },
    );

    it('keeps normal resume output for parked worktrees without a live HALT', async () => {
      const slug = 'parked-no-halt';
      await makeWorktree(root, slug);
      await dispatchDaemonPark({ kind: 'park', slug }, { cwd: root, out: () => {} });
      const out: string[] = [];

      const code = await dispatchDaemonPark({ kind: 'unpark', slug }, { cwd: root, out: (line) => out.push(line) });

      expect(code).toBe(0);
      expect(await isOperatorParked(root, slug)).toBe(false);
      expect(out.at(-1)).toBe(`Unparked '${slug}' and reset no-evidence counter — normal dispatch and re-kick resume.`);
      expect(out.join('\n')).not.toContain('HALT');
    });

    it('keeps the worktree-missing fallback output when a parked slug has no worktree', async () => {
      const slug = 'parked-worktree-missing';
      await mkdir(join(root, '.docs', 'plans'), { recursive: true });
      await writeFile(join(root, '.docs', 'plans', `${slug}.md`), '# plan\n');
      await dispatchDaemonPark({ kind: 'park', slug }, { cwd: root, out: () => {} });
      const out: string[] = [];

      const code = await dispatchDaemonPark({ kind: 'unpark', slug }, { cwd: root, out: (line) => out.push(line) });

      expect(code).toBe(0);
      expect(await isOperatorParked(root, slug)).toBe(false);
      expect(out.join('\n')).toContain('normal dispatch and re-kick resume');
      expect(out.join('\n')).not.toContain('will not resume until the HALT is cleared');
    });

    it('unpark removes an automatic marker and restores default backlog eligibility', async () => {
      const slug = 'auto-parked-widgets';
      const worktreeDir = await initGitRepoWithWorktree(root, slug);
      await mkdir(join(root, '.docs', 'plans'), { recursive: true });
      await mkdir(join(root, '.docs', 'stories'), { recursive: true });
      await mkdir(join(root, '.docs', 'coherence'), { recursive: true });
      await writeFile(
        join(root, `.docs/plans/${slug}.md`),
        `# Plan\n**Stories:** .docs/stories/${slug}.md\n### Task 1\n**Dependencies:** none\n`,
      );
      await writeFile(join(root, `.docs/stories/${slug}.md`), '# Stories\n**Status:** Accepted\n');
      await writeFile(
        join(root, `.docs/coherence/${slug}.md`),
        '| Row class | Cited id(s) | Counterpart id(s) | Verdict | Notes |\n|---|---|---|---|---|\n| story | S1 | Task 1 | covered | fixture |\n',
      );
      await execFile('git', ['add', '.docs'], { cwd: root });
      await execFile('git', ['commit', '-q', '-m', 'add eligible spec'], { cwd: root });
      const { writeAutoPark } = await import('../../src/engine/park-marker.js');
      await writeAutoPark(root, slug, 'terminal daemon failure');

      const code = await dispatchDaemonPark({ kind: 'unpark', slug }, { cwd: worktreeDir, out: () => {} });

      const backlog = await discoverBacklog(root);
      expect({ code, parked: await isOperatorParked(root, slug), items: backlog.items }).toMatchObject({
        code: 0,
        parked: false,
        items: [{ slug }],
      });
    });

    it('unpark on a slug that was never parked is a graceful no-op', async () => {
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'unpark', slug: 'never-parked' },
        { cwd: root, out: (l) => out.push(l) },
      );
      expect(code).toBe(0);
      expect(await isOperatorParked(root, 'never-parked')).toBe(false);
      expect(out.join('\n')).toContain('was not operator-parked');
    });

    it.each([
      ['mechanical', 'mechanical'],
      ['over-scope', 'over-scope'],
    ])('unpark on a never-parked slug with a live %s HALT only prints its recovery', async (fixture, haltClass) => {
      const slug = `never-parked-${fixture}`;
      const worktreeDir = join(root, '.worktrees', slug);
      const pipelineDir = join(worktreeDir, '.pipeline');
      const haltPath = join(pipelineDir, 'HALT');
      const haltClassPath = join(pipelineDir, 'HALT.class');
      const clearedPath = join(pipelineDir, 'HALT.cleared');
      const evidencePath = join(pipelineDir, 'task-evidence.json');
      await mkdir(pipelineDir, { recursive: true });
      await writeFile(haltPath, `halt body for ${haltClass}\n`);
      await writeFile(haltClassPath, `${haltClass}\n`);
      await writeFile(clearedPath, 'previously cleared\n');
      await writeFile(evidencePath, '{"noEvidenceAttempts":2}\n');
      const before = {
        halt: await readFile(haltPath),
        haltClass: await readFile(haltClassPath),
        cleared: await readFile(clearedPath),
        evidence: await readFile(evidencePath),
      };
      const out: string[] = [];

      const code = await dispatchDaemonPark({ kind: 'unpark', slug }, { cwd: root, out: (line) => out.push(line) });

      const warning = `'${slug}' still has a live HALT (class: ${haltClass}) — it will not resume until the HALT is cleared.`;
      const recovery =
        haltClass === 'mechanical'
          ? `To resume: rm ${haltPath} ${haltClassPath}`
          : `To resume: record each decision in ${haltPath}, then ai-conductor halt clear --feature ${slug} --rationale "<why>" (do not rm the HALT — that discards the decisions)`;
      expect({ code, out }).toEqual({
        code: 0,
        out: [`'${slug}' was not operator-parked — nothing to do.`, warning, recovery],
      });
      expect(await isOperatorParked(root, slug)).toBe(false);
      await expect(readFile(haltPath)).resolves.toEqual(before.halt);
      await expect(readFile(haltClassPath)).resolves.toEqual(before.haltClass);
      await expect(readFile(clearedPath)).resolves.toEqual(before.cleared);
      await expect(readFile(evidencePath)).resolves.toEqual(before.evidence);
      if (haltClass === 'over-scope') {
        expect(out.join('\n')).toContain(`ai-conductor halt clear --feature ${slug}`);
        expect(out.join('\n')).not.toContain(`rm ${haltPath}`);
      }
    });

    it.each([
      ['no HALT', 'never-parked-no-halt', true],
      ['no worktree', 'never-parked-worktree-missing', false],
    ])(
      'unpark on a never-parked slug with %s leaves the single no-op line unchanged',
      async (_fixture, slug, createWorktree) => {
        if (createWorktree) await makeWorktree(root, slug);
        const out: string[] = [];

        const code = await dispatchDaemonPark({ kind: 'unpark', slug }, { cwd: root, out: (line) => out.push(line) });

        expect({ code, out, parked: await isOperatorParked(root, slug) }).toEqual({
          code: 0,
          out: [`'${slug}' was not operator-parked — nothing to do.`],
          parked: false,
        });
      },
    );

    it('unpark on an entirely unknown slug (no plan, no worktree) is still a graceful no-op', async () => {
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'unpark', slug: 'totally-unknown-slug' },
        { cwd: root, out: (l) => out.push(l) },
      );
      expect(code).toBe(0);
      expect(out.join('\n')).toContain('was not operator-parked');
      expect(await isOperatorParked(root, 'totally-unknown-slug')).toBe(false);
    });

    it('reports an error gracefully instead of throwing (e.g. unreadable/missing repo root)', async () => {
      const out: string[] = [];
      // Even a nonexistent nested root should not throw — writeOperatorPark
      // creates the directory chain, so this should actually succeed; to
      // exercise the error path we simulate a failure by pointing at a path
      // that collides with a file (not a directory), which mkdir must reject.
      const { writeFile } = await import('node:fs/promises');
      const collidingFile = join(root, 'blocker');
      await writeFile(collidingFile, 'x');
      const code = await dispatchDaemonPark(
        { kind: 'park', slug: 'my-slug' },
        { cwd: collidingFile, out: (l) => out.push(l) },
      );
      expect(code).toBe(1);
      expect(out.join('\n').length).toBeGreaterThan(0);
    });

    it('rejects an unknown slug (no plan, no worktree) — exit 1, no marker written', async () => {
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'park', slug: 'totally-unknown-slug' },
        { cwd: root, out: (l) => out.push(l) },
      );
      expect(code).toBe(1);
      expect(out.join('\n')).toContain(
        `not found under ${root} (no .docs/plans/totally-unknown-slug.md or .worktrees/totally-unknown-slug)`,
      );
      expect(await isOperatorParked(root, 'totally-unknown-slug')).toBe(false);
    });

    it('not-found message names the searched root, distinguishing it from a wrong-cwd error', async () => {
      const out: string[] = [];
      const code = await dispatchDaemonPark({ kind: 'park', slug: 'unknown' }, { cwd: root, out: (l) => out.push(l) });
      expect(code).toBe(1);
      const joined = out.join('\n');
      expect(joined).toBe(
        `error: slug 'unknown' not found under ${root} (no .docs/plans/unknown.md or .worktrees/unknown)`,
      );
    });

    it('parks successfully when known by plan file only (no worktree)', async () => {
      await mkdir(join(root, '.docs', 'plans'), { recursive: true });
      const { writeFile } = await import('node:fs/promises');
      await writeFile(join(root, '.docs', 'plans', 'plan-only-slug.md'), '# plan\n');
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'park', slug: 'plan-only-slug' },
        { cwd: root, out: (l) => out.push(l) },
      );
      expect(code).toBe(0);
      expect(await isOperatorParked(root, 'plan-only-slug')).toBe(true);
    });

    it('parks successfully when known by worktree dir only (no plan)', async () => {
      await makeWorktree(root, 'worktree-only-slug');
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'park', slug: 'worktree-only-slug' },
        { cwd: root, out: (l) => out.push(l) },
      );
      expect(code).toBe(0);
      expect(await isOperatorParked(root, 'worktree-only-slug')).toBe(true);
    });

    // Covers: task:rem-as-built-11
    it('parks a live leased worktree and keeps the original marker on re-park', async () => {
      const slug = 'leased-worktree';
      const worktreeDir = await initGitRepoWithWorktree(root, slug);
      const lease = await acquireFeatureDispatchLease(root, slug, 'daemon dispatch');
      expect(lease.kind).toBe('acquired');
      if (lease.kind !== 'acquired') return;
      try {
        expect(await dispatchDaemonPark({ kind: 'park', slug }, { cwd: worktreeDir, out: () => {} })).toBe(0);
        const marker = join(root, '.daemon', 'parked', slug);
        const first = await readFile(marker, 'utf8');
        expect(await dispatchDaemonPark({ kind: 'park', slug }, { cwd: worktreeDir, out: () => {} })).toBe(0);
        await expect(readFile(marker, 'utf8')).resolves.toBe(first);
      } finally {
        await lease.lease.release();
      }
    });

    it('parks successfully on a fresh checkout with no .daemon/ dir yet', async () => {
      await makeWorktree(root, 'fresh-checkout-slug');
      // no .daemon/ directory has been created in this repo root
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'park', slug: 'fresh-checkout-slug' },
        { cwd: root, out: (l) => out.push(l) },
      );
      expect(code).toBe(0);
      expect(await isOperatorParked(root, 'fresh-checkout-slug')).toBe(true);
    });

    it('unpark resets the no-evidence counter in the worktree (Task 11)', async () => {
      // Initialize real git repo with worktree
      const worktreeDir = await initGitRepoWithWorktree(root, 'counter-reset-slug');

      // Simulate an auto-parked feature: seed the counter in the worktree,
      // then write an auto-park marker at the main root (resolved root).
      const { incrementNoEvidenceAttempts, readNoEvidenceAttempts } = await import('../../src/engine/task-evidence.js');
      const { writeAutoPark, getProvenanceType } = await import('../../src/engine/park-marker.js');

      // Increment counter 3 times in the WORKTREE (where build agent runs)
      await incrementNoEvidenceAttempts(worktreeDir);
      await incrementNoEvidenceAttempts(worktreeDir);
      await incrementNoEvidenceAttempts(worktreeDir);

      // Write an auto-park marker at the main root (daemon's perspective)
      await writeAutoPark(root, 'counter-reset-slug', 'no evidence after 3 attempts');

      // Verify the counter is at 3 in the worktree before unpark
      expect(await readNoEvidenceAttempts(worktreeDir)).toBe(3);

      // Verify the marker is auto-parked
      expect(await getProvenanceType(root, 'counter-reset-slug')).toBe('auto');
      expect(await isOperatorParked(root, 'counter-reset-slug')).toBe(true);

      // Unpark from the worktree directory (where the operator runs conduct)
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'unpark', slug: 'counter-reset-slug' },
        { cwd: worktreeDir, out: (l) => out.push(l) },
      );

      // Verify exit success
      expect(code).toBe(0);

      // Verify counter reset message printed
      const joined = out.join('\n');
      expect(joined.toLowerCase()).toContain('reset');

      // Verify marker removed from main root
      expect(await isOperatorParked(root, 'counter-reset-slug')).toBe(false);

      // Verify counter reset to 0 in the WORKTREE
      expect(await readNoEvidenceAttempts(worktreeDir)).toBe(0);
    });

    it('unpark reset is visible at the root the auto-park gate reads from (Story 1.4)', async () => {
      // The daemon constructs its Conductor with `projectRoot: worktree.path`
      // (src/engine/daemon-runner.ts, worktree spawn) and checkAndAutoPark
      // reads `readNoEvidenceAttempts(this.projectRoot)` — i.e. the gate's
      // read root IS the feature worktree directory, the same directory
      // dispatchDaemonPark's unpark branch resets when it exists. This test
      // pins that invariant: after unpark, a read at the worktree root (the
      // exact root the auto-park gate uses) observes 0, not stale history.
      const worktreeDir = await initGitRepoWithWorktree(root, 'gate-root-slug');

      const { incrementNoEvidenceAttempts, readNoEvidenceAttempts } = await import('../../src/engine/task-evidence.js');
      const { writeAutoPark } = await import('../../src/engine/park-marker.js');

      await incrementNoEvidenceAttempts(worktreeDir);
      await incrementNoEvidenceAttempts(worktreeDir);
      await incrementNoEvidenceAttempts(worktreeDir);
      await writeAutoPark(root, 'gate-root-slug', 'no evidence after 3 attempts');

      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'unpark', slug: 'gate-root-slug' },
        { cwd: worktreeDir, out: (l) => out.push(l) },
      );
      expect(code).toBe(0);

      // This is the exact root checkAndAutoPark reads via
      // readNoEvidenceAttempts(projectRoot) when the daemon passes
      // worktree.path as the Conductor's projectRoot.
      const gateRoot = worktreeDir;
      expect(await readNoEvidenceAttempts(gateRoot)).toBe(0);
    });

    it('unpark on an operator-parked feature also resets the no-evidence counter (bug #667, Story 1.1)', async () => {
      // Initialize real git repo with worktree
      const worktreeDir = await initGitRepoWithWorktree(root, 'operator-park-slug');

      // Park via operator verb (not auto-park)
      const out1: string[] = [];
      const code1 = await dispatchDaemonPark(
        { kind: 'park', slug: 'operator-park-slug' },
        { cwd: worktreeDir, out: (l) => out1.push(l) },
      );
      expect(code1).toBe(0);

      // Seed a counter + reasons in the worktree (simulating failed attempts)
      const { incrementNoEvidenceAttempts, readNoEvidenceAttempts, createTaskEvidence } =
        await import('../../src/engine/task-evidence.js');
      await incrementNoEvidenceAttempts(worktreeDir, 'zero_work_product');
      await incrementNoEvidenceAttempts(worktreeDir, 'zero_work_product');
      expect(await readNoEvidenceAttempts(worktreeDir)).toBe(2);

      // Unpark the operator-parked feature
      const out2: string[] = [];
      const code2 = await dispatchDaemonPark(
        { kind: 'unpark', slug: 'operator-park-slug' },
        { cwd: worktreeDir, out: (l) => out2.push(l) },
      );
      expect(code2).toBe(0);

      // Verify marker removed
      expect(await isOperatorParked(root, 'operator-park-slug')).toBe(false);

      // Given: a feature that was operator-parked while noEvidenceAttempts accrued.
      // When: the operator unparks it.
      // Then: the counter resets to 0 and noEvidenceReasons clears too — an
      // operator unpark is a fresh start just like an auto-park unpark; the
      // build agent should not inherit stale failed-attempt history (#667).
      const joined = out2.join('\n');
      expect(joined.toLowerCase()).toContain('reset');
      expect(await readNoEvidenceAttempts(worktreeDir)).toBe(0);
      const evidence = await createTaskEvidence(worktreeDir);
      expect(evidence.noEvidenceReasons).toEqual([]);
    });

    it('park from a non-git cwd falls back to cwd-anchored behavior (pre-#486 semantics): exit 0, marker at cwd', async () => {
      // A non-git directory that is NOT part of any git repository
      const nonGitRoot = await mkdtemp(join(tmpdir(), 'non-git-park-'));
      try {
        // Create a worktree-like directory structure in the non-git root
        await mkdir(join(nonGitRoot, '.worktrees', 'non-git-slug'), { recursive: true });

        const out: string[] = [];
        const code = await dispatchDaemonPark(
          { kind: 'park', slug: 'non-git-slug' },
          { cwd: nonGitRoot, out: (l) => out.push(l) },
        );
        expect(code).toBe(0);
        // Marker should be written to the non-git root (cwd), not resolved to a git root
        expect(await isOperatorParked(nonGitRoot, 'non-git-slug')).toBe(true);
        const markerPath = join(nonGitRoot, '.daemon', 'parked', 'non-git-slug');
        expect(out.join('\n')).toContain(markerPath);
      } finally {
        await rm(nonGitRoot, { recursive: true, force: true });
      }
    });

    it('unpark with missing worktree falls back to reset counter at resolved root (Task 12)', async () => {
      // Initialize real git repo with worktree
      const worktreeDir = await initGitRepoWithWorktree(root, 'missing-worktree-slug');

      // Simulate an auto-parked feature: seed the counter in the worktree
      const { incrementNoEvidenceAttempts, readNoEvidenceAttempts } = await import('../../src/engine/task-evidence.js');
      const { writeAutoPark } = await import('../../src/engine/park-marker.js');

      // Increment counter 2 times in the WORKTREE
      await incrementNoEvidenceAttempts(worktreeDir);
      await incrementNoEvidenceAttempts(worktreeDir);

      // Write an auto-park marker at the main root
      await writeAutoPark(root, 'missing-worktree-slug', 'no evidence after 2 attempts');

      // Verify counter is at 2 in worktree before deletion
      expect(await readNoEvidenceAttempts(worktreeDir)).toBe(2);

      // Also seed counter at main root (so fallback can reset it)
      await incrementNoEvidenceAttempts(root);
      expect(await readNoEvidenceAttempts(root)).toBe(1);

      // Delete the worktree directory (simulate missing worktree)
      await rm(worktreeDir, { recursive: true, force: true });

      // Unpark from the main root
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'unpark', slug: 'missing-worktree-slug' },
        { cwd: root, out: (l) => out.push(l) },
      );

      // Verify exit success
      expect(code).toBe(0);

      // Verify fallback message is printed
      const joined = out.join('\n').toLowerCase();
      expect(joined).toContain('fallback');

      // Verify marker removed
      expect(await isOperatorParked(root, 'missing-worktree-slug')).toBe(false);

      // Verify counter was reset at resolved root (fallback location)
      // Since worktree is deleted, counter should be reset at main root
      expect(await readNoEvidenceAttempts(root)).toBe(0);
    });

    it('unpark on a manually operator-parked slug also resets the counter (bug #667, Story 1.1)', async () => {
      // Initialize real git repo with worktree
      const worktreeDir = await initGitRepoWithWorktree(root, 'operator-park-manual-slug');

      // Manually write an operator-park marker (not auto-park)
      const { writeOperatorPark } = await import('../../src/engine/park-marker.js');
      await writeOperatorPark(root, 'operator-park-manual-slug');

      // Seed a counter in the worktree (simulating failed attempts)
      const { incrementNoEvidenceAttempts, readNoEvidenceAttempts } = await import('../../src/engine/task-evidence.js');
      await incrementNoEvidenceAttempts(worktreeDir);
      await incrementNoEvidenceAttempts(worktreeDir);
      await incrementNoEvidenceAttempts(worktreeDir);
      expect(await readNoEvidenceAttempts(worktreeDir)).toBe(3);

      // Unpark the operator-parked feature
      const out: string[] = [];
      const code = await dispatchDaemonPark(
        { kind: 'unpark', slug: 'operator-park-manual-slug' },
        { cwd: root, out: (l) => out.push(l) },
      );

      // Verify exit success
      expect(code).toBe(0);

      // Verify marker removed
      expect(await isOperatorParked(root, 'operator-park-manual-slug')).toBe(false);

      // Given: a manually operator-parked slug with accrued no-evidence attempts.
      // When: the operator unparks it.
      // Then: the counter resets to 0 (#667) — same contract as the auto-park path.
      const joined = out.join('\n');
      expect(joined.toLowerCase()).toContain('reset');
      expect(await readNoEvidenceAttempts(worktreeDir)).toBe(0);
    });

    it('unpark fails when counter reset fails, marker survives for recovery (Task 12)', async () => {
      // Initialize real git repo with worktree
      const worktreeDir = await initGitRepoWithWorktree(root, 'reset-failure-slug');

      // Simulate an auto-parked feature
      const { incrementNoEvidenceAttempts } = await import('../../src/engine/task-evidence.js');
      const { writeAutoPark } = await import('../../src/engine/park-marker.js');

      // Seed counter in worktree
      await incrementNoEvidenceAttempts(worktreeDir);

      // Write an auto-park marker at the main root
      await writeAutoPark(root, 'reset-failure-slug', 'no evidence');

      // Make the .pipeline/ directory unwritable (simulate permission denial)
      const pipelineDir = join(worktreeDir, '.pipeline');
      await mkdir(pipelineDir, { recursive: true });
      await execFile('chmod', ['000', pipelineDir]);

      try {
        // Attempt to unpark (reset will fail due to permission denial)
        const out: string[] = [];
        const code = await dispatchDaemonPark(
          { kind: 'unpark', slug: 'reset-failure-slug' },
          { cwd: root, out: (l) => out.push(l) },
        );

        // Verify exit failure
        expect(code).toBe(1);

        // Verify marker still exists (was NOT removed)
        expect(await isOperatorParked(root, 'reset-failure-slug')).toBe(true);

        // Verify error message mentions the failure
        const joined = out.join('\n');
        expect(joined.toLowerCase()).toContain('could not unpark');
      } finally {
        // Restore permissions so cleanup doesn't fail
        await execFile('chmod', ['755', pipelineDir]);
      }
    });

    it('unpark on operator-parked slug fails when counter reset fails, marker survives (Story 1.3)', async () => {
      // Initialize real git repo with worktree
      const worktreeDir = await initGitRepoWithWorktree(root, 'operator-reset-failure-slug');

      // Manually operator-park (not auto-park)
      const { writeOperatorPark } = await import('../../src/engine/park-marker.js');
      await writeOperatorPark(root, 'operator-reset-failure-slug');

      // Seed counter in worktree
      const { incrementNoEvidenceAttempts } = await import('../../src/engine/task-evidence.js');
      await incrementNoEvidenceAttempts(worktreeDir);

      // Make the .pipeline/ directory unwritable (simulate permission denial)
      const pipelineDir = join(worktreeDir, '.pipeline');
      await mkdir(pipelineDir, { recursive: true });
      await execFile('chmod', ['000', pipelineDir]);

      try {
        // Given: an operator-parked slug whose counter reset will fail.
        // When: the operator attempts to unpark it.
        const out: string[] = [];
        const code = await dispatchDaemonPark(
          { kind: 'unpark', slug: 'operator-reset-failure-slug' },
          { cwd: root, out: (l) => out.push(l) },
        );

        // Then: non-zero exit, and the marker survives for recovery — the
        // operator-park branch must fail closed on reset failure exactly
        // like the auto-park branch does (#667).
        expect(code).toBe(1);
        expect(await isOperatorParked(root, 'operator-reset-failure-slug')).toBe(true);
        const joined = out.join('\n');
        expect(joined.toLowerCase()).toContain('could not unpark');
      } finally {
        // Restore permissions so cleanup doesn't fail
        await execFile('chmod', ['755', pipelineDir]);
      }
    });
  });

  describe('validateSlug', () => {
    it('returns false when neither plan nor worktree exists', () => {
      expect(validateSlug('nope', root)).toBe(false);
    });

    it('returns true when only the plan file exists', async () => {
      await mkdir(join(root, '.docs', 'plans'), { recursive: true });
      const { writeFile } = await import('node:fs/promises');
      await writeFile(join(root, '.docs', 'plans', 'p.md'), '# p\n');
      expect(validateSlug('p', root)).toBe(true);
    });

    it('returns true when only the worktree dir exists', async () => {
      await makeWorktree(root, 'w');
      expect(validateSlug('w', root)).toBe(true);
    });
  });
});
