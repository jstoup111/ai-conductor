// Covers: S1.1, S1.2, S1.3, S1.4, S1.5, S2.1, S2.2, S2.3, S2.4, task:1, task:2, task:3, task:4
/**
 * Acceptance (RED) spec for the gated rebase-conflict resolution sub-loop.
 *
 * Feature: feat/rebase-resolution-skill — PRD .docs/specs/2026-06-29-rebase-resolution-skill.md.
 * The conductor's engine-native `rebase` step today writes `.pipeline/HALT` immediately on any
 * non-CHANGELOG conflict. This feature inserts a bounded resolution loop FIRST: dispatch a resolver
 * up to N times, accept ONLY when the branch is genuinely current (FR-8) with feature commits
 * preserved (FR-9), else HALT.
 *
 * These tests exercise the pure engine helper `resolveRebaseConflicts(git, root, conflictOutcome,
 * resolver, cap)` against a REAL throwaway repo (never the live checkout) with an INJECTED fake
 * resolver — no Claude dispatch. They FAIL until the helper + `featureCommitsPreserved` exist
 * (RED phase).
 *
 * Loop contract pinned here:
 *   - resolver returns {resolved:false, reason}        → short-circuit HALT (FR-6), 1 call.
 *   - resolver returns {resolved:true} but rebase still
 *     in progress (didn't actually complete)           → failed attempt, retry; N such → HALT (FR-5).
 *   - resolver completes the rebase but the branch is
 *     NOT current (FR-8) or a feature commit was
 *     dropped (FR-9)                                    → REJECT → HALT (no unsafe retry), 1 call.
 *   - resolver completes cleanly, current, preserved    → outcome reclassified ('changed'/'noop') (FR-2).
 *   - cap === 0                                          → resolver NOT called; passthrough HALT (FR-7).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile as execFileCb } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

import { initTestRepo } from '../fixtures/git-repo.js';
import {
  performRebase,
  makeGitRunner,
  resolveRebaseConflicts,
  runGatedRebaseResolution,
  featureCommitsPreserved,
  formatFeatureCommitPreservationRejection,
  supersededByBase,
  type GitRunner,
  type ResolutionAttempt,
  type RebaseOutcome,
  runTier1,
  conflictedFiles,
  capturePausedAutostash,
  writeHalt,
} from '../../src/engine/rebase.js';
import { translateAfterRebase } from '../../src/engine/rebase-translate.js';

const execFile = promisify(execFileCb);

describe('engine/rebase — gated resolution loop (real git, fake resolver)', () => {
  let repo: string;
  const g = (args: string[]) => execFile('git', args, { cwd: repo });
  const gc = (args: string[]) => execFile('git', ['-c', 'core.editor=true', ...args], { cwd: repo });

  // Build a repo where rebasing `feat` onto `main` conflicts on a.ts, leaving a
  // single feature commit ("feat: change a") to replay.
  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-resolution-'));
    await initTestRepo(repo);
    await writeFile(join(repo, 'a.ts'), 'base\n');
    await writeFile(join(repo, 'b.ts'), 'base one\nbase two\nbase three\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'feature\n');
    await g(['commit', '-q', '-am', 'feat: change a']);

    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'a.ts'), 'mainchange\n');
    await g(['commit', '-q', '-am', 'main: change a']);

    await g(['checkout', '-q', 'feat']);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  /** Drive performRebase into the paused conflict_halt state the loop consumes. */
  async function intoConflict() {
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');
    return { git, pre };
  }

  it('FR-2: a clean resolution completes the rebase and reclassifies as code-changed', async () => {
    const { git, pre } = await intoConflict();
    let calls = 0;
    const resolver = async (): Promise<ResolutionAttempt> => {
      calls++;
      await writeFile(join(repo, 'a.ts'), 'merged\n');
      await g(['add', 'a.ts']);
      await gc(['rebase', '--continue']);
      return { resolved: true };
    };

    const outcome = await resolveRebaseConflicts(git, repo, pre, resolver, 3);

    expect(calls).toBe(1);
    expect(outcome.kind).toBe('changed'); // a.ts is a code/test path
    // rebase actually finished + branch current with base
    expect((await g(['rev-list', '--count', 'HEAD..main'])).stdout.trim()).toBe('0');
    // feature commit subject survived
    expect((await g(['log', '--format=%s', 'main..HEAD'])).stdout).toContain('feat: change a');
  });

  it('translates evidence citations after a conflict-resolved rebase completes', async () => {
    const originalHead = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    const onto = (await g(['rev-parse', 'main'])).stdout.trim();
    const { git, pre } = await intoConflict();
    const translated: Array<[string, string, string]> = [];

    const outcome = await resolveRebaseConflicts(
      git,
      repo,
      pre,
      async () => {
        await writeFile(join(repo, 'a.ts'), 'merged\n');
        await g(['add', 'a.ts']);
        await gc(['rebase', '--continue']);
        return { resolved: true };
      },
      3,
      {
        translateAfterRebase: async (_git, _root, resolvedOnto, origHead, head) => {
          translated.push([resolvedOnto, origHead, head]);
        },
      },
    );

    expect(outcome.kind).toBe('changed');
    expect(translated).toEqual([[onto, originalHead, (await g(['rev-parse', 'HEAD'])).stdout.trim()]]);
  });

  it('persists patch-id rewrite correspondence after resolver completion', async () => {
    // This commit replays cleanly after the resolver handles a.ts, giving the
    // translation seam one stable patch-id pair even though the conflict
    // resolution itself intentionally lands in residue.
    await writeFile(join(repo, 'b.ts'), 'feature-only\n');
    await g(['add', 'b.ts']);
    await g(['commit', '-q', '-m', 'feat: add b']);
    const originalB = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    const { git, pre } = await intoConflict();

    const outcome = await resolveRebaseConflicts(
      git,
      repo,
      pre,
      async () => {
        await writeFile(join(repo, 'a.ts'), 'merged\n');
        await g(['add', 'a.ts']);
        await gc(['rebase', '--continue']);
        return { resolved: true };
      },
      3,
      {
        translateAfterRebase: (runner, root, onto, origHead, head, flatten) =>
          translateAfterRebase(runner, root, onto, origHead, head, undefined, undefined, flatten),
      },
    );

    expect(outcome.kind).toBe('changed');
    const rewrites = JSON.parse(await readFile(join(repo, '.pipeline', 'rebase-rewrites.json'), 'utf-8')) as Record<
      string,
      string
    >;
    expect(rewrites[originalB]).toMatch(/^[0-9a-f]{40}$/);
    expect(rewrites[originalB]).not.toBe(originalB);
  });

  it('retains the pre-replay P/B/O identities when ORIG_HEAD moves before resolver continuation', async () => {
    const preRebaseHead = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    const mergeBase = (await g(['merge-base', preRebaseHead, 'main'])).stdout.trim();
    const target = (await g(['rev-parse', 'main'])).stdout.trim();
    const { git, pre } = await intoConflict();

    // ORIG_HEAD is mutable recovery state, not replay authority. Move it after
    // performRebase has paused so the resolver must use the captured identity.
    await g(['update-ref', 'ORIG_HEAD', target]);
    const outcome = await resolveRebaseConflicts(
      git,
      repo,
      pre,
      async () => {
        await writeFile(join(repo, 'a.ts'), 'merged\n');
        await g(['add', 'a.ts']);
        await gc(['rebase', '--continue']);
        return { resolved: true };
      },
      3,
    );

    expect(outcome).toMatchObject({
      kind: 'changed',
      replay: { preRebaseHead, mergeBase, target, completedHead: expect.stringMatching(/^[0-9a-f]{40}$/) },
    });
  });

  it('FR-6: an explicit cannot-resolve signal short-circuits to HALT after one attempt', async () => {
    const { git, pre } = await intoConflict();
    let calls = 0;
    const resolver = async (): Promise<ResolutionAttempt> => {
      calls++;
      return { resolved: false, reason: 'semantic conflict — human needed' };
    };

    const outcome = await resolveRebaseConflicts(git, repo, pre, resolver, 3);

    expect(calls).toBe(1); // remaining attempts NOT consumed
    expect(outcome.kind).toBe('conflict_halt');
    if (outcome.kind === 'conflict_halt') {
      expect(outcome.reason).toContain('human needed');
      expect(outcome.resumeShape).toBeUndefined();
    }
  });

  it('setup exhaustion stops after one resolver pass without converting to an ordinary conflict halt', async () => {
    const { git, pre } = await intoConflict();
    let calls = 0;
    const outcome = await resolveRebaseConflicts(
      git,
      repo,
      pre,
      async () => {
        calls += 1;
        return { resolved: false, reason: 'redacted', providerSetupExhaustion: { candidates: [] } } as never;
      },
      3,
    );

    expect(calls).toBe(1);
    expect(outcome.kind).toBe('setup_stop');
  });

  it('FR-5/FR-3: a resolver that never actually completes is retried exactly N times, then HALTs', async () => {
    const { git, pre } = await intoConflict();
    let calls = 0;
    // Claims success but leaves the rebase paused (resolves nothing) → failed attempt.
    const resolver = async (): Promise<ResolutionAttempt> => {
      calls++;
      return { resolved: true };
    };

    const outcome = await resolveRebaseConflicts(git, repo, pre, resolver, 3);

    expect(calls).toBe(3); // exactly N
    expect(outcome.kind).toBe('conflict_halt');
    if (outcome.kind === 'conflict_halt') {
      expect(outcome.reason).toMatch(/3/); // attempt count surfaced
    }
  });

  it('keeps a two-attempt budget available across two paused patches', async () => {
    const { git, pre } = await intoConflict();
    const attempts: number[] = [];

    const outcome = await runGatedRebaseResolution({
      git,
      projectRoot: repo,
      outcome: pre,
      cap: 2,
      resolve: async (ctx): Promise<ResolutionAttempt> => {
        attempts.push(ctx.conflicts.length);
        if (attempts.length === 2) {
          await writeFile(join(repo, 'a.ts'), 'merged a.ts\n');
          await g(['add', 'a.ts']);
          await gc(['rebase', '--continue']);
        }
        return { resolved: true };
      },
    });

    expect(attempts).toEqual([1, 1]);
    expect(outcome.kind).toBe('changed');
  });

  it('FR-8: a completed rebase that leaves the branch NOT current is rejected → HALT', async () => {
    const { git, pre } = await intoConflict();
    let calls = 0;
    // Aborts the rebase (back to pre-rebase feat) but claims success → not current.
    const resolver = async (): Promise<ResolutionAttempt> => {
      calls++;
      await gc(['rebase', '--abort']);
      return { resolved: true };
    };

    const outcome = await resolveRebaseConflicts(git, repo, pre, resolver, 3);

    expect(calls).toBe(1); // no unsafe retry after a completed-but-bad rebase
    expect(outcome.kind).toBe('conflict_halt');
    if (outcome.kind === 'conflict_halt') {
      expect(outcome.resumeShape).toBe('completed-rebase');
    }
    // branch is genuinely NOT current — base still has a commit the branch lacks
    expect((await g(['rev-list', '--count', 'HEAD..main'])).stdout.trim()).not.toBe('0');
  });

  it('FR-9: a resolution that drops the feature commit (--skip) is rejected → HALT', async () => {
    const preRebaseSha = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    const { git, pre } = await intoConflict();
    let calls = 0;
    // `--skip` drops the conflicting feature commit and completes the rebase: branch
    // becomes current, but "feat: change a" is gone — must be caught and HALTed.
    const resolver = async (): Promise<ResolutionAttempt> => {
      calls++;
      await gc(['rebase', '--skip']);
      return { resolved: true };
    };

    let translated = false;
    const outcome = await resolveRebaseConflicts(git, repo, pre, resolver, 3, {
      translateAfterRebase: async () => {
        translated = true;
      },
    });

    expect(calls).toBe(1);
    expect(outcome.kind).toBe('conflict_halt');
    if (outcome.kind === 'conflict_halt') {
      expect(outcome.reason).toContain(`feat: change a (${preRebaseSha.slice(0, 12)}; added content absent: a.ts)`);
    }
    // sanity: the branch WOULD have looked "current" (the trap FR-9 guards against)
    expect((await g(['rev-list', '--count', 'HEAD..main'])).stdout.trim()).toBe('0');
    expect((await g(['log', '--format=%s', 'main..HEAD'])).stdout).not.toContain('feat: change a');
    expect(translated).toBe(false);
  });

  it('FR-9 on a flattened pause uses expectedSubjects rather than mutable ORIG_HEAD topology', async () => {
    const { git, pre } = await intoConflict();
    if (pre.kind !== 'conflict_halt') throw new Error('expected paused rebase');
    const flattenedPause: RebaseOutcome = {
      ...pre,
      expectedSubjects: ['feat: change a'],
      flatten: {
        entries: [],
        audit: { flattenedMerges: ['merge-preimage'], ancestryOnlyMerges: ['ancestry-only'], sideLineageCount: 1 },
        pairs: [],
        absorptionPoints: [],
      },
    };
    const outcome = await resolveRebaseConflicts(
      git,
      repo,
      flattenedPause,
      async () => {
        await writeFile(join(repo, 'a.ts'), 'merged\n');
        await g(['add', 'a.ts']);
        await gc(['rebase', '--continue']);
        return { resolved: true };
      },
      1,
    );
    expect(outcome.kind).toBe('changed');
  });

  it('FR-9 rejects a missing flattened merge subject even when the rebase is current', async () => {
    const { git, pre } = await intoConflict();
    if (pre.kind !== 'conflict_halt') throw new Error('expected paused rebase');
    const outcome = await resolveRebaseConflicts(
      git,
      repo,
      {
        ...pre,
        expectedSubjects: ['feat: change a', 'feat: flattened merge subject'],
        flatten: {
          entries: [],
          audit: { flattenedMerges: ['merge-preimage'], ancestryOnlyMerges: [], sideLineageCount: 0 },
          pairs: [],
          absorptionPoints: [],
        },
      },
      async () => {
        await writeFile(join(repo, 'a.ts'), 'merged\n');
        await g(['add', 'a.ts']);
        await gc(['rebase', '--continue']);
        return { resolved: true };
      },
      1,
    );
    expect(outcome).toMatchObject({ kind: 'conflict_halt', resumeShape: 'completed-rebase' });
    if (outcome.kind === 'conflict_halt') expect(outcome.reason).toContain('feat: flattened merge subject');
  });

  it('FR-7: cap of 0 disables resolution — resolver is never called, HALT passes through', async () => {
    const { git, pre } = await intoConflict();
    let calls = 0;
    const resolver = async (): Promise<ResolutionAttempt> => {
      calls++;
      return { resolved: true };
    };

    const outcome = await resolveRebaseConflicts(git, repo, pre, resolver, 0);

    expect(calls).toBe(0);
    expect(outcome.kind).toBe('conflict_halt');
  });

  it('FR-7: a negative cap also disables resolution (cap <= 0 guard)', async () => {
    const { git, pre } = await intoConflict();
    let calls = 0;
    const resolver = async (): Promise<ResolutionAttempt> => {
      calls++;
      return { resolved: true };
    };

    const outcome = await resolveRebaseConflicts(git, repo, pre, resolver, -1);

    expect(calls).toBe(0);
    expect(outcome.kind).toBe('conflict_halt');
  });
});

describe('engine/rebase — resolution reclassification: docs-only → noop', () => {
  let repo: string;
  const g = (args: string[]) => execFile('git', args, { cwd: repo });
  const gc = (args: string[]) => execFile('git', ['-c', 'core.editor=true', ...args], { cwd: repo });

  // A repo whose ONLY conflict is on a documentation path. It lives under
  // `docs/` rather than at the root: harness markdown outside the four
  // enumerated documentation exclusions classifies as source (Task 9), so a
  // root-level `notes.md` is code/test and would no longer be docs-only.
  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-resolution-docs-'));
    await initTestRepo(repo);
    await mkdir(join(repo, 'docs'), { recursive: true });
    await writeFile(join(repo, 'docs/notes.md'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'docs/notes.md'), 'feature notes\n');
    await g(['commit', '-q', '-am', 'feat: notes']);

    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'docs/notes.md'), 'main notes\n');
    await g(['commit', '-q', '-am', 'main: notes']);

    await g(['checkout', '-q', 'feat']);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('FR-2/FR-5: docs/notes.md resolves as noop, while a root notes.md conflict resolves as changed', async () => {
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');

    const resolver = async (): Promise<ResolutionAttempt> => {
      await writeFile(join(repo, 'docs/notes.md'), 'merged notes\n');
      await g(['add', 'docs/notes.md']);
      await gc(['rebase', '--continue']);
      return { resolved: true };
    };

    const outcome = await resolveRebaseConflicts(git, repo, pre, resolver, 3);

    // docs/notes.md is a docs path → noop (FR-5: docs never invalidate build/manual_test),
    // even though the rebase completed and the branch is now current.
    expect(outcome.kind).toBe('noop');
    if (outcome.kind === 'noop') expect(outcome.allChangedPaths).toEqual(['docs/notes.md']);
    expect((await g(['rev-list', '--count', 'HEAD..main'])).stdout.trim()).toBe('0');
    expect((await g(['log', '--format=%s', 'main..HEAD'])).stdout).toContain('feat: notes');

    const rootRepo = await mkdtemp(join(tmpdir(), 'rebase-resolution-root-contrast-'));
    const rootGit = (args: string[]) => execFile('git', args, { cwd: rootRepo });
    const rootGc = (args: string[]) => execFile('git', ['-c', 'core.editor=true', ...args], { cwd: rootRepo });
    try {
      await initTestRepo(rootRepo);
      await writeFile(join(rootRepo, 'notes.md'), 'base\n');
      await rootGit(['add', '.']);
      await rootGit(['commit', '-q', '-m', 'init']);
      await rootGit(['checkout', '-q', '-b', 'feat']);
      await writeFile(join(rootRepo, 'notes.md'), 'feature notes\n');
      await rootGit(['commit', '-q', '-am', 'feat: notes']);
      await rootGit(['checkout', '-q', 'main']);
      await writeFile(join(rootRepo, 'notes.md'), 'main notes\n');
      await rootGit(['commit', '-q', '-am', 'main: notes']);
      await rootGit(['checkout', '-q', 'feat']);
      const rootRunner = makeGitRunner(rootRepo);
      const rootPre = await performRebase(rootRunner, rootRepo, 'main');
      expect(rootPre.kind).toBe('conflict_halt');
      const rootOutcome = await resolveRebaseConflicts(
        rootRunner,
        rootRepo,
        rootPre,
        async () => {
          await writeFile(join(rootRepo, 'notes.md'), 'merged notes\n');
          await rootGit(['add', 'notes.md']);
          await rootGc(['rebase', '--continue']);
          return { resolved: true };
        },
        3,
      );
      expect(rootOutcome).toMatchObject({
        kind: 'changed',
        changedCodePaths: ['notes.md'],
        allChangedPaths: ['notes.md'],
      });
      expect((await rootGit(['rev-list', '--count', 'HEAD..main'])).stdout.trim()).toBe('0');
    } finally {
      await rm(rootRepo, { recursive: true, force: true });
    }
  });

  it('resolves without a new halt when the optional complete base-advance base cannot be computed', async () => {
    const onto = (await g(['rev-parse', 'main'])).stdout.trim();
    const preSha = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    const realGit = makeGitRunner(repo);
    const pre = await performRebase(realGit, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');

    const git = async (args: string[], opts?: Parameters<typeof realGit>[1]) => {
      if (args[0] === 'merge-base' && args[1] === 'ORIG_HEAD' && args[2] === onto) {
        return { exitCode: 1, stdout: '', stderr: 'simulated base-advance merge-base failure' };
      }
      return realGit(args, opts);
    };
    const outcome = await resolveRebaseConflicts(
      git,
      repo,
      pre,
      async () => {
        await writeFile(join(repo, 'docs/notes.md'), 'merged notes\n');
        await g(['add', 'docs/notes.md']);
        await gc(['rebase', '--continue']);
        return { resolved: true };
      },
      3,
    );

    // The pre-advance base only feeds `featureSurface`; the tree delta
    // (preTree..HEAD, preTree = the captured replay seed) is still computable, so the resolution still
    // classifies (docs-only → noop) and never degrades into a halt.
    expect(outcome).toMatchObject({ kind: 'noop', allChangedPaths: ['docs/notes.md'] });
    expect(preSha).not.toBe((await g(['rev-parse', 'HEAD'])).stdout.trim());
  });

  it('classifies the true tree delta (preTree..HEAD) and carries the feature surface, like a clean rebase', async () => {
    const deltaRepo = await mkdtemp(join(tmpdir(), 'rebase-resolution-complete-delta-'));
    const deltaGit = (args: string[]) => execFile('git', args, { cwd: deltaRepo });
    const deltaGc = (args: string[]) => execFile('git', ['-c', 'core.editor=true', ...args], { cwd: deltaRepo });
    try {
      await initTestRepo(deltaRepo);
      await writeFile(join(deltaRepo, 'conflict.ts'), 'base\n');
      await writeFile(join(deltaRepo, 'base-only.ts'), 'base\n');
      await deltaGit(['add', '.']);
      await deltaGit(['commit', '-q', '-m', 'init']);

      await deltaGit(['checkout', '-q', '-b', 'feat']);
      await writeFile(join(deltaRepo, 'conflict.ts'), 'feature\n');
      await writeFile(join(deltaRepo, 'feature-only.ts'), 'feature\n');
      await deltaGit(['add', '.']);
      await deltaGit(['commit', '-q', '-m', 'feat: conflict and feature-only']);

      await deltaGit(['checkout', '-q', 'main']);
      await writeFile(join(deltaRepo, 'conflict.ts'), 'main\n');
      await writeFile(join(deltaRepo, 'base-only.ts'), 'main-only\n');
      await deltaGit(['add', '.']);
      await deltaGit(['commit', '-q', '-m', 'main: conflict and base-only']);
      await deltaGit(['checkout', '-q', 'feat']);

      const git = makeGitRunner(deltaRepo);
      const pre = await performRebase(git, deltaRepo, 'main');
      expect(pre.kind).toBe('conflict_halt');
      const outcome = await resolveRebaseConflicts(
        git,
        deltaRepo,
        pre,
        async () => {
          await writeFile(join(deltaRepo, 'conflict.ts'), 'resolved\n');
          await deltaGit(['add', 'conflict.ts']);
          await deltaGc(['rebase', '--continue']);
          return { resolved: true };
        },
        3,
      );

      // D = preTree..HEAD (preTree = seed.preRebaseHead): the base advance plus the resolution. The
      // feature's untouched own file is NOT in the delta — it is in F.
      expect(outcome).toMatchObject({
        kind: 'changed',
        changedCodePaths: ['base-only.ts', 'conflict.ts'],
        allChangedPaths: ['base-only.ts', 'conflict.ts'],
        featureSurface: ['conflict.ts', 'feature-only.ts'],
      });
      if (outcome.kind === 'changed') {
        expect(outcome.changedCodePaths).not.toContain('feature-only.ts');
      }
    } finally {
      await rm(deltaRepo, { recursive: true, force: true });
    }
  });
});

// ── Shared gate wrapper both call sites use (#300) ────────────────────────────

describe('engine/rebase — runGatedRebaseResolution (shared gate, real git)', () => {
  let repo: string;
  const g = (args: string[]) => execFile('git', args, { cwd: repo });
  const gc = (args: string[]) => execFile('git', ['-c', 'core.editor=true', ...args], { cwd: repo });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'gated-resolution-'));
    await initTestRepo(repo);
    await writeFile(join(repo, 'a.ts'), 'base\n');
    await writeFile(join(repo, 'saved.ts'), 'base saved work\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'feature\n');
    await g(['commit', '-q', '-am', 'feat: change a']);

    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'a.ts'), 'mainchange\n');
    await g(['commit', '-q', '-am', 'main: change a']);

    await g(['checkout', '-q', 'feat']);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  async function intoConflict() {
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');
    return { git, pre };
  }

  it('passes a non-conflict outcome straight through (no resolver, no callbacks)', async () => {
    const git = makeGitRunner(repo);
    let calls = 0;
    let settled: string | null = null;
    const noop: RebaseOutcome = { kind: 'noop' };
    const out = await runGatedRebaseResolution({
      git,
      projectRoot: repo,
      outcome: noop,
      cap: 3,
      resolve: async () => {
        calls++;
        return { resolved: true };
      },
      onSettled: (k) => {
        settled = k;
      },
    });
    expect(out).toBe(noop);
    expect(calls).toBe(0);
    expect(settled).toBeNull();
  });

  it('cap 0 → resolver never called, conflict returned unchanged (FR-7 parity)', async () => {
    const { git, pre } = await intoConflict();
    let calls = 0;
    const out = await runGatedRebaseResolution({
      git,
      projectRoot: repo,
      outcome: pre,
      cap: 0,
      resolve: async () => {
        calls++;
        return { resolved: true };
      },
    });
    expect(calls).toBe(0);
    expect(out.kind).toBe('conflict_halt');
  });

  it('no resolver wired → conflict returned unchanged (default play-forward behavior)', async () => {
    const { git, pre } = await intoConflict();
    const out = await runGatedRebaseResolution({
      git,
      projectRoot: repo,
      outcome: pre,
      cap: 3,
      // resolve omitted
    });
    expect(out.kind).toBe('conflict_halt');
  });

  it('does not dispatch a resolver or resolution events for a completed-rebase recovery halt', async () => {
    const git = makeGitRunner(repo);
    const outcome: RebaseOutcome = {
      kind: 'conflict_halt',
      conflicts: ['saved.ts'],
      reason: 'autostash restoration could not be verified; saved autostash: deadbeef',
      resumeShape: 'completed-rebase',
    };
    let calls = 0;
    let settled = 0;
    const out = await runGatedRebaseResolution({
      git,
      projectRoot: repo,
      outcome,
      cap: 2,
      resolve: async () => {
        calls++;
        return { resolved: true };
      },
      onSettled: () => {
        settled++;
      },
    });
    expect(out).toBe(outcome);
    expect(calls).toBe(0);
    expect(settled).toBe(0);
  });

  it('resolver resolves → reclassified, onAttempt(1,3) fired, onSettled(succeeded)', async () => {
    const { git, pre } = await intoConflict();
    const attempts: Array<{ index: number; cap: number }> = [];
    let settled: string | null = null;
    const out = await runGatedRebaseResolution({
      git,
      projectRoot: repo,
      outcome: pre,
      cap: 3,
      resolve: async (): Promise<ResolutionAttempt> => {
        await writeFile(join(repo, 'a.ts'), 'merged\n');
        await g(['add', 'a.ts']);
        await gc(['rebase', '--continue']);
        return { resolved: true };
      },
      onAttempt: (index, cap) => {
        attempts.push({ index, cap });
      },
      onSettled: (k) => {
        settled = k;
      },
    });
    expect(out.kind).toBe('changed');
    expect(attempts[0]).toEqual({ index: 1, cap: 3 });
    expect(settled).toBe('succeeded');
  });

  it('Task 4: a resolver that completes the rebase by dropping feature content HALTs with completed-rebase resume shape', async () => {
    const { git, pre } = await intoConflict();
    let calls = 0;

    const out = await runGatedRebaseResolution({
      git,
      projectRoot: repo,
      outcome: pre,
      cap: 3,
      resolve: async (): Promise<ResolutionAttempt> => {
        calls++;
        await gc(['rebase', '--skip']);
        return { resolved: true };
      },
    });

    expect(calls).toBe(1);
    const rebasedContent = (await g(['show', 'HEAD:a.ts'])).stdout;
    expect(rebasedContent).toBe('mainchange\n');
    expect(rebasedContent).not.toContain('feature');
    expect(out).toMatchObject({
      kind: 'conflict_halt',
      resumeShape: 'completed-rebase',
    });
    if (out.kind === 'conflict_halt') {
      await writeHalt(repo, out.conflicts, out.reason, undefined, out.resumeShape);
    }
    const halt = await readFile(join(repo, '.pipeline/HALT'), 'utf8');
    expect(halt).toContain('Review the completed rebase and restore any missing feature content.');
    expect(halt).not.toContain('git rebase --continue');
  });

  it.each([
    { report: { resolved: true } as ResolutionAttempt, label: 'success' },
    {
      report: { resolved: false, reason: 'resolver reported failure after continuing' } as ResolutionAttempt,
      label: 'failure after replay ended',
    },
  ])(
    'stops after one resolver report (%s) when completion leaves the captured autostash conflicted',
    async ({ report }) => {
      await g(['checkout', '-q', 'main']);
      await writeFile(join(repo, 'saved.ts'), 'upstream\n');
      await g(['commit', '-q', '-am', 'main: change saved work']);
      await g(['checkout', '-q', 'feat']);
      await writeFile(join(repo, 'saved.ts'), 'local dirty work\n');
      const { git, pre } = await intoConflict();
      const captured = await capturePausedAutostash(git, repo);
      expect(captured).toMatchObject({ kind: 'captured', stashId: expect.stringMatching(/^[0-9a-f]{40}$/) });
      let calls = 0;
      let translated = 0;
      const out = await runGatedRebaseResolution({
        git,
        projectRoot: repo,
        outcome: pre,
        cap: 2,
        resolve: async (): Promise<ResolutionAttempt> => {
          calls++;
          await writeFile(join(repo, 'a.ts'), 'merged\n');
          await g(['add', 'a.ts']);
          await gc(['rebase', '--continue']);
          return report;
        },
        translateAfterRebase: async () => {
          translated++;
        },
      });
      expect(calls).toBe(1);
      expect(translated).toBe(0);
      expect(out).toMatchObject({ kind: 'conflict_halt', resumeShape: 'completed-rebase', conflicts: ['saved.ts'] });
      if (out.kind === 'conflict_halt') {
        expect(captured.kind).toBe('captured');
        if (captured.kind === 'captured') expect(out.reason).toContain(`saved autostash: ${captured.stashId}`);
      }
    },
  );

  it.each(['empty', 'unreadable', 'invalid', 'unresolvable'] as const)(
    'treats a %s paused autostash state as a failed capture before resolver continuation',
    async (state) => {
      await g(['checkout', '-q', 'main']);
      await writeFile(join(repo, 'saved.ts'), 'upstream\n');
      await g(['commit', '-q', '-am', 'main: change saved work']);
      await g(['checkout', '-q', 'feat']);
      await writeFile(join(repo, 'saved.ts'), 'local dirty work\n');
      const { git, pre } = await intoConflict();
      const statePath = (
        await Promise.all(
          ['rebase-merge/autostash', 'rebase-apply/autostash'].map(async (name) => {
            const pathResult = await git(['rev-parse', '--git-path', name]);
            const path = isAbsolute(pathResult.stdout.trim())
              ? pathResult.stdout.trim()
              : join(repo, pathResult.stdout.trim());
            return (await access(path).then(
              () => true,
              () => false,
            ))
              ? path
              : undefined;
          }),
        )
      ).find((path): path is string => path !== undefined);
      expect(statePath).toBeDefined();
      if (statePath === undefined) throw new Error('expected paused autostash state');
      if (state === 'empty') await writeFile(statePath, '');
      if (state === 'unreadable') {
        await rm(statePath);
        await mkdir(statePath);
      }
      if (state === 'invalid') await writeFile(statePath, 'not-a-sha\n');
      if (state === 'unresolvable') await writeFile(statePath, '0000000000000000000000000000000000000000\n');

      let calls = 0;
      const out = await resolveRebaseConflicts(
        git,
        repo,
        pre,
        async () => {
          calls++;
          return { resolved: true };
        },
        2,
      );

      expect(calls).toBe(0);
      expect(out).toMatchObject({ kind: 'conflict_halt', resumeShape: 'paused-rebase' });
      if (out.kind === 'conflict_halt') expect(out.reason).toContain('before continuation');
    },
  );

  it('treats paused autostash path lookup failure as a failed capture before resolver continuation', async () => {
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'saved.ts'), 'upstream\n');
    await g(['commit', '-q', '-am', 'main: change saved work']);
    await g(['checkout', '-q', 'feat']);
    await writeFile(join(repo, 'saved.ts'), 'local dirty work\n');
    const { git, pre } = await intoConflict();
    const failingGit: GitRunner = async (args) =>
      args.join(' ') === 'rev-parse --git-path rebase-merge/autostash'
        ? { exitCode: 1, stdout: '', stderr: 'lookup failed' }
        : git(args);
    let calls = 0;

    const out = await resolveRebaseConflicts(
      failingGit,
      repo,
      pre,
      async () => {
        calls++;
        return { resolved: true };
      },
      2,
    );

    expect(calls).toBe(0);
    expect(out).toMatchObject({ kind: 'conflict_halt', resumeShape: 'paused-rebase' });
    if (out.kind === 'conflict_halt') expect(out.reason).toContain('could not locate rebase-merge/autostash');
  });

  it('resolver throws → caught as {resolved:false}, short-circuits to HALT, onSettled(exhausted)', async () => {
    const { git, pre } = await intoConflict();
    const attempts: number[] = [];
    let settled: string | null = null;
    const out = await runGatedRebaseResolution({
      git,
      projectRoot: repo,
      outcome: pre,
      cap: 3,
      resolve: async () => {
        throw new Error('resolver session expired');
      },
      onAttempt: (index) => {
        attempts.push(index);
      },
      onSettled: (k) => {
        settled = k;
      },
    });
    expect(out.kind).toBe('conflict_halt');
    // A throw degrades to {resolved:false} → FR-6 short-circuit (no further attempts).
    expect(attempts).toEqual([1]);
    expect(settled).toBe('exhausted');
    if (out.kind === 'conflict_halt') {
      expect(out.reason).toContain('resolver session expired');
    }
  });

  it('throwing observability callbacks never break resolution (best-effort)', async () => {
    const { git, pre } = await intoConflict();
    const out = await runGatedRebaseResolution({
      git,
      projectRoot: repo,
      outcome: pre,
      cap: 3,
      resolve: async (): Promise<ResolutionAttempt> => {
        await writeFile(join(repo, 'a.ts'), 'merged\n');
        await g(['add', 'a.ts']);
        await gc(['rebase', '--continue']);
        return { resolved: true };
      },
      onAttempt: () => {
        throw new Error('telemetry down');
      },
      onSettled: () => {
        throw new Error('telemetry down');
      },
    });
    expect(out.kind).toBe('changed');
  });
});

describe('engine/rebase — featureCommitsPreserved (real git)', () => {
  let repo: string;
  const g = (args: string[]) => execFile('git', args, { cwd: repo });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'commits-preserved-'));
    await initTestRepo(repo);
    await writeFile(join(repo, 'a.ts'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('returns true when the feature commit subjects all survive (even if diffs changed)', async () => {
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'feature\n');
    await g(['commit', '-q', '-am', 'feat: change a']);
    const subjectsBefore = ['feat: change a'];

    const ok = await featureCommitsPreserved(makeGitRunner(repo), 'main', subjectsBefore);
    expect(ok).toMatchObject({ kind: 'preserved' });
  });

  it('returns false when a feature commit subject is missing (dropped)', async () => {
    // base..HEAD has nothing of "feat: change a" → it was dropped.
    const ok = await featureCommitsPreserved(makeGitRunner(repo), 'main', ['feat: change a']);
    expect(ok).toMatchObject({ kind: 'rejected' });
  });

  it('does not false-positive on a legitimately-empty feature (no prior commits to lose)', async () => {
    const ok = await featureCommitsPreserved(makeGitRunner(repo), 'main', []);
    expect(ok).toMatchObject({ kind: 'preserved' });
  });

  it('uses the flattened replay subject list, excluding ancestry-only and side-lineage subjects', async () => {
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'picked.ts'), 'picked\n');
    await g(['add', 'picked.ts']);
    await g(['commit', '-q', '-m', 'feat: picked first parent']);
    await writeFile(join(repo, 'merge.ts'), 'flattened merge content\n');
    await g(['add', 'merge.ts']);
    await g(['commit', '-q', '-m', 'feat: flattened merge subject']);

    const preserved = await featureCommitsPreserved(makeGitRunner(repo), 'main', [
      'feat: picked first parent',
      'feat: flattened merge subject',
    ]);
    expect(preserved).toMatchObject({ kind: 'preserved' });
    // These are deliberately absent: FR-9 receives the generated replay list,
    // not all subjects from ORIG_HEAD's merge topology.
    expect((await featureCommitsPreserved(makeGitRunner(repo), 'main', ['side-only subject'])).kind).toBe('rejected');
    expect((await featureCommitsPreserved(makeGitRunner(repo), 'main', ['ancestry-only subject'])).kind).toBe(
      'rejected',
    );
  });

  it('rejects a missing flattened merge subject without accepting a superseded-by-base excuse', async () => {
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'picked.ts'), 'picked\n');
    await g(['add', 'picked.ts']);
    await g(['commit', '-q', '-m', 'feat: picked first parent']);
    const verdict = await featureCommitsPreserved(makeGitRunner(repo), 'main', [
      'feat: picked first parent',
      'feat: missing flattened merge subject',
    ]);
    expect(verdict).toMatchObject({ kind: 'rejected' });
    if (verdict.kind === 'rejected') {
      expect(formatFeatureCommitPreservationRejection(verdict)).toContain('feat: missing flattened merge subject');
    }
  });

  // Regression (observed on `interrupted-self-host-runs-leak-provider-homes-unt`,
  // 2026-08-13): the branch carried its own fix for a dead test contract; main
  // landed an equivalent fix first. Replaying the feature commit conflicted, the
  // resolver correctly took the upstream shape, the commit became empty, and git
  // dropped it. Subject-set membership alone reads that as lost work and writes a
  // needs-human HALT over a rebase that lost nothing.
  it('returns true when a vanished commit was superseded by an upstream rewrite of the same region', async () => {
    // Both sides delete the same dead contract; main also rewords a neighbour,
    // so the two patches differ textually while sharing an intent.
    await writeFile(join(repo, 'a.ts'), 'keep one\nDEAD one\nDEAD two\nkeep two\n');
    await g(['commit', '-q', '-am', 'seed the dead contract']);

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'keep one\nkeep two\n');
    await g(['commit', '-q', '-am', 'feat: remove the dead contract']);
    const droppedSubject = 'feat: remove the dead contract';

    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'a.ts'), 'keep one\nkeep two, reworded\n');
    await g(['commit', '-q', '-am', 'main: remove the dead contract']);

    // The replay empties the feature commit, so the post-rebase branch is main.
    await g(['checkout', '-q', 'feat']);
    await g(['reset', '-q', '--hard', 'main']);

    const ok = await featureCommitsPreserved(makeGitRunner(repo), 'main', [droppedSubject]);
    expect(ok).toMatchObject({ kind: 'preserved' });
  });

  it('still returns false when a vanished commit applies cleanly and its work is genuinely absent', async () => {
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'b.ts'), 'feature-only work\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: add b']);
    const droppedSubject = 'feat: add b';

    // The commit is --skip'd: nothing upstream touches b.ts, so its work is
    // cleanly re-appliable and therefore genuinely lost.
    await g(['reset', '-q', '--hard', 'main']);

    const ok = await featureCommitsPreserved(makeGitRunner(repo), 'main', [droppedSubject]);
    expect(ok).toMatchObject({ kind: 'rejected' });
  });

  it('renders every independently missing commit in pre-rebase order with stable, repo-relative evidence', async () => {
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'first.ts'), 'first lost content\n');
    await g(['add', 'first.ts']);
    await g(['commit', '-q', '-m', 'feat: first lost change']);
    await writeFile(join(repo, 'second.ts'), 'second lost content\n');
    await g(['add', 'second.ts']);
    await g(['commit', '-q', '-m', 'feat: second lost change']);

    await g(['reset', '-q', '--hard', 'main']);
    const verdict = await featureCommitsPreserved(makeGitRunner(repo), 'main', [
      'feat: first lost change',
      'feat: second lost change',
    ]);

    expect(verdict).toMatchObject({
      kind: 'rejected',
      missing: [
        { subject: 'feat: first lost change', cause: 'added content absent', path: 'first.ts' },
        { subject: 'feat: second lost change', cause: 'added content absent', path: 'second.ts' },
      ],
    });
    if (verdict.kind === 'rejected') {
      const rendered = formatFeatureCommitPreservationRejection(verdict);
      expect(rendered).toBe(formatFeatureCommitPreservationRejection(verdict));
      expect(rendered.indexOf('feat: first lost change')).toBeLessThan(rendered.indexOf('feat: second lost change'));
      expect(rendered).not.toContain(repo);
    }
  });

  it('states how many further missing subjects the bound omitted', () => {
    const verdict = {
      kind: 'rejected' as const,
      missing: [1, 2, 3, 4, 5].map((n) => ({
        subject: `feat: lost change ${n}`,
        cause: 'added content absent' as const,
        path: `lost-${n}.ts`,
      })),
    };

    const rendered = formatFeatureCommitPreservationRejection(verdict);

    expect(rendered).toBe(formatFeatureCommitPreservationRejection(verdict));
    expect(rendered.split('\n')).toHaveLength(1);
    expect(rendered).toContain('feat: lost change 1');
    expect(rendered).toContain('feat: lost change 2');
    expect(rendered).toContain('feat: lost change 3');
    expect(rendered).not.toContain('feat: lost change 4');
    expect(rendered).not.toContain('feat: lost change 5');
    expect(rendered.indexOf('feat: lost change 1')).toBeLessThan(rendered.indexOf('feat: lost change 2'));
    expect(rendered.indexOf('feat: lost change 2')).toBeLessThan(rendered.indexOf('feat: lost change 3'));
    expect(rendered).toContain('; and 2 more missing subject(s) omitted');
  });

  it('states no omitted count when every missing subject fits inside the bound', () => {
    const verdict = {
      kind: 'rejected' as const,
      missing: [1, 2, 3].map((n) => ({
        subject: `feat: lost change ${n}`,
        cause: 'added content absent' as const,
        path: `lost-${n}.ts`,
      })),
    };

    const rendered = formatFeatureCommitPreservationRejection(verdict);

    expect(rendered).toContain('feat: lost change 3');
    expect(rendered).not.toContain('omitted');
    expect(rendered).not.toContain('more');
  });

  it('fails closed on a vanished empty commit, which offers no evidence of supersession', async () => {
    await g(['checkout', '-q', '-b', 'feat']);
    await g(['commit', '-q', '--allow-empty', '-m', 'feat: empty marker commit']);
    const droppedSubject = 'feat: empty marker commit';

    await g(['reset', '-q', '--hard', 'main']);

    const ok = await featureCommitsPreserved(makeGitRunner(repo), 'main', [droppedSubject]);
    expect(ok).toMatchObject({ kind: 'rejected' });
  });

  it('fails closed when the vanished commit cannot be resolved against the pre-rebase tip', async () => {
    const ok = await featureCommitsPreserved(makeGitRunner(repo), 'main', ['feat: never existed']);
    expect(ok).toEqual({
      kind: 'rejected',
      missing: [{ subject: 'feat: never existed', cause: 'could not resolve pre-rebase commit', path: null }],
    });
    if (ok.kind === 'rejected') {
      expect(formatFeatureCommitPreservationRejection(ok)).toContain(
        'feat: never existed (could not resolve pre-rebase commit)',
      );
    }
  });
});

describe('engine/rebase — supersededByBase rejection evidence (real git)', () => {
  let repo: string;
  const g = (args: string[]) => execFile('git', args, { cwd: repo });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'superseded-by-base-'));
    await initTestRepo(repo);
    await writeFile(join(repo, 'a.ts'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('reports an unreadable commit diff', async () => {
    await expect(supersededByBase(makeGitRunner(repo), 'not-a-commit')).resolves.toEqual({
      kind: 'rejected',
      cause: 'unreadable commit diff',
      path: null,
    });
  });

  it('reports a binary commit diff with its path', async () => {
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'asset.bin'), Buffer.from([0, 1, 2]));
    await g(['add', 'asset.bin']);
    await g(['commit', '-q', '-m', 'feat: add binary asset']);
    const { stdout: sha } = await g(['rev-parse', 'HEAD']);
    await g(['checkout', '-q', 'main']);

    await expect(supersededByBase(makeGitRunner(repo), sha.trim())).resolves.toEqual({
      kind: 'rejected',
      cause: 'binary commit diff',
      path: 'asset.bin',
    });
  });

  it('reports an empty commit diff', async () => {
    await g(['checkout', '-q', '-b', 'feat']);
    await g(['commit', '-q', '--allow-empty', '-m', 'feat: empty marker']);
    const { stdout: sha } = await g(['rev-parse', 'HEAD']);
    await g(['checkout', '-q', 'main']);

    await expect(supersededByBase(makeGitRunner(repo), sha.trim())).resolves.toEqual({
      kind: 'rejected',
      cause: 'empty commit diff',
      path: null,
    });
  });

  it('reports a deletion whose file remains in the resulting tree', async () => {
    await g(['checkout', '-q', '-b', 'feat']);
    await g(['rm', '-q', 'a.ts']);
    await g(['commit', '-q', '-m', 'feat: delete a']);
    const { stdout: sha } = await g(['rev-parse', 'HEAD']);
    await g(['checkout', '-q', 'main']);

    await expect(supersededByBase(makeGitRunner(repo), sha.trim())).resolves.toEqual({
      kind: 'rejected',
      cause: 'deleted file still present',
      path: 'a.ts',
    });
  });

  it('reports added content absent from the resulting tree', async () => {
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'added.ts'), 'feature-only content\n');
    await g(['add', 'added.ts']);
    await g(['commit', '-q', '-m', 'feat: add content']);
    const { stdout: sha } = await g(['rev-parse', 'HEAD']);
    await g(['checkout', '-q', 'main']);

    await expect(supersededByBase(makeGitRunner(repo), sha.trim())).resolves.toEqual({
      kind: 'rejected',
      cause: 'added content absent',
      path: 'added.ts',
    });
  });

  it('reports removed content that reappeared relative to the commit parent', async () => {
    await writeFile(join(repo, 'a.ts'), 'keep\nremoved\n');
    await g(['commit', '-q', '-am', 'seed removable content']);
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'keep\n');
    await g(['commit', '-q', '-am', 'feat: remove content']);
    const { stdout: sha } = await g(['rev-parse', 'HEAD']);
    await g(['checkout', '-q', 'main']);

    await expect(supersededByBase(makeGitRunner(repo), sha.trim())).resolves.toEqual({
      kind: 'rejected',
      cause: 'removed content reappeared',
      path: 'a.ts',
    });
  });
});

describe('engine/rebase — featureCommitsPreserved dropped-diff headers', () => {
  const sha = 'a'.repeat(40);
  const subject = 'feat: vanished SQL edit';

  function vanishedCommitGit(diff: string, files: Record<string, string>, parentFiles: Record<string, string>) {
    const calls: string[][] = [];
    const git: GitRunner = async (args) => {
      calls.push(args);
      if (args[0] === 'log' && args[2] === 'main..HEAD') return { exitCode: 0, stdout: '', stderr: '' };
      if (args[0] === 'log' && args[2] === 'main..ORIG_HEAD') {
        return { exitCode: 0, stdout: `${sha}\0${subject}\n`, stderr: '' };
      }
      if (args.join(' ') === `show --format= --unified=0 --no-renames ${sha}`) {
        return { exitCode: 0, stdout: diff, stderr: '' };
      }
      if (args[0] === 'show' && args[1]?.startsWith('HEAD:')) {
        const path = args[1].slice('HEAD:'.length);
        return path in files
          ? { exitCode: 0, stdout: files[path]!, stderr: '' }
          : { exitCode: 128, stdout: '', stderr: `missing ${path}` };
      }
      if (args[0] === 'show' && args[1]?.startsWith(`${sha}^:`)) {
        const path = args[1].slice(`${sha}^:`.length);
        return path in parentFiles
          ? { exitCode: 0, stdout: parentFiles[path]!, stderr: '' }
          : { exitCode: 128, stdout: '', stderr: `missing ${path}` };
      }
      if (args[0] === 'cat-file') return { exitCode: 1, stdout: '', stderr: '' };
      throw new Error(`unexpected git call: ${args.join(' ')}`);
    };
    return { git, calls };
  }

  it('keeps a removed -- comment associated with its header path alongside ordinary removals', async () => {
    const { git, calls } = vanishedCommitGit(
      'diff --git a/schema.sql b/schema.sql\n--- a/schema.sql\n+++ b/schema.sql\n@@ -1,2 +0,0 @@\n--- comment\n-ordinary removal\n',
      { 'schema.sql': '' },
      { 'schema.sql': '-- comment\nordinary removal\n' },
    );

    await expect(featureCommitsPreserved(git, 'main', [subject])).resolves.toMatchObject({ kind: 'preserved' });
    expect(calls.map((args) => args.join(' '))).toContain(`show HEAD:schema.sql`);
    expect(calls.map((args) => args.join(' '))).toContain(`show ${sha}^:schema.sql`);
    expect(calls.map((args) => args.join(' '))).not.toContain(`show ${sha}^:comment`);
  });

  it.each([
    ['present', '++ value\n', true],
    ['absent', '', false],
  ])('accepts an added ++ value only when it is %s in HEAD', async (_state, head, expected) => {
    const { git, calls } = vanishedCommitGit(
      'diff --git a/values.sql b/values.sql\n--- a/values.sql\n+++ b/values.sql\n@@ -0,0 +1 @@\n+++ value\n',
      { 'values.sql': head },
      { 'values.sql': '' },
    );

    expect((await featureCommitsPreserved(git, 'main', [subject])).kind === 'preserved').toBe(expected);
    expect(calls.map((args) => args.join(' '))).toContain('show HEAD:values.sql');
    expect(calls.map((args) => args.join(' '))).not.toContain('show HEAD:value');
  });

  it.each([
    ['absorbed', '', true],
    ['skipped', '-- comment\n', false],
  ])('accepts a comment-only deletion only when it is %s', async (_state, head, expected) => {
    const { git, calls } = vanishedCommitGit(
      'diff --git a/schema.sql b/schema.sql\n--- a/schema.sql\n+++ b/schema.sql\n@@ -1 +0,0 @@\n--- comment\n',
      { 'schema.sql': head },
      { 'schema.sql': '-- comment\n' },
    );

    expect((await featureCommitsPreserved(git, 'main', [subject])).kind === 'preserved').toBe(expected);
    expect(calls.map((args) => args.join(' '))).toContain(`show ${sha}^:schema.sql`);
    expect(calls.map((args) => args.join(' '))).not.toContain(`show ${sha}^:comment`);
  });

  it('checks each file and hunk independently while ignoring the no-newline marker', async () => {
    const { git, calls } = vanishedCommitGit(
      [
        'diff --git a/schema.sql b/schema.sql',
        '--- a/schema.sql',
        '+++ b/schema.sql',
        '@@ -1 +0,0 @@',
        '--- comment',
        '\\ No newline at end of file',
        '@@ -4,0 +4 @@',
        '+++ value',
        'diff --git a/later.sql b/later.sql',
        '--- a/later.sql',
        '+++ b/later.sql',
        '@@ -1 +1 @@',
        '-lost later edit',
      ].join('\n'),
      { 'schema.sql': '++ value\n', 'later.sql': 'lost later edit\n' },
      { 'schema.sql': '-- comment\n', 'later.sql': 'lost later edit\n' },
    );

    await expect(featureCommitsPreserved(git, 'main', [subject])).resolves.toMatchObject({ kind: 'rejected' });
    expect(calls.map((args) => args.join(' '))).toContain('show HEAD:schema.sql');
    expect(calls.map((args) => args.join(' '))).toContain('show HEAD:later.sql');
    expect(calls.map((args) => args.join(' '))).not.toContain('show HEAD:value');
  });

  it('retains whole-file deletion and fails closed for empty, binary, and unreadable-parent diffs', async () => {
    const deleted = vanishedCommitGit(
      'diff --git a/deleted.sql b/deleted.sql\n--- a/deleted.sql\n+++ /dev/null\n@@ -1 +0,0 @@\n-old content\n',
      {},
      { 'deleted.sql': 'old content\n' },
    );
    await expect(featureCommitsPreserved(deleted.git, 'main', [subject])).resolves.toMatchObject({ kind: 'preserved' });
    expect(deleted.calls.map((args) => args.join(' '))).toContain('cat-file -e HEAD:deleted.sql');

    for (const diff of ['', 'diff --git a/blob.bin b/blob.bin\nBinary files a/blob.bin and b/blob.bin differ\n']) {
      const rejected = vanishedCommitGit(diff, {}, {});
      await expect(featureCommitsPreserved(rejected.git, 'main', [subject])).resolves.toMatchObject({
        kind: 'rejected',
      });
    }

    const unreadableParent = vanishedCommitGit(
      'diff --git a/schema.sql b/schema.sql\n--- a/schema.sql\n+++ b/schema.sql\n@@ -1 +0,0 @@\n-removed\n',
      { 'schema.sql': '' },
      {},
    );
    await expect(featureCommitsPreserved(unreadableParent.git, 'main', [subject])).resolves.toMatchObject({
      kind: 'rejected',
    });
  });
});

describe('engine/rebase — featureCommitsPreserved SQL comment deletion (real git)', () => {
  let repo: string;
  const g = (args: string[]) => execFile('git', args, { cwd: repo });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'commits-preserved-sql-'));
    await initTestRepo(repo);
    await writeFile(join(repo, 'schema.sql'), '-- comment\nSELECT 1;\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init schema']);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it.each([
    ['absorbed', '-- comment\nSELECT 1;\n', 'SELECT 1;\n', true],
    ['skipped', '-- comment\nSELECT 1;\n', '-- comment\nSELECT 1;\n', false],
  ])('returns %s when a real .sql comment-only deletion vanished', async (_state, initial, main, expected) => {
    expect(initial).toBe('-- comment\nSELECT 1;\n');
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'schema.sql'), 'SELECT 1;\n');
    await g(['commit', '-q', '-am', 'feat: remove SQL comment']);
    const featureTip = (await g(['rev-parse', 'HEAD'])).stdout.trim();

    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'schema.sql'), main);
    if (main !== initial) await g(['commit', '-q', '-am', 'main: remove SQL comment']);
    await g(['update-ref', 'ORIG_HEAD', featureTip]);

    expect(
      (await featureCommitsPreserved(makeGitRunner(repo), 'main', ['feat: remove SQL comment'])).kind === 'preserved',
    ).toBe(expected);
  });
});

describe('engine/rebase — .docs keep-both resolver (happy path)', () => {
  let repo: string;
  const g = (args: string[]) => execFile('git', args, { cwd: repo });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  /**
   * add/add conflict inside .docs/: same file added with different content
   * on different branches. Expected: both versions kept and staged, rebase continues.
   */
  it('.docs/ add/add conflict: both versions kept and staged', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-docs-addadd-'));
    await initTestRepo(repo);

    // Base: init without .docs file
    await writeFile(join(repo, 'README.md'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature branch: adds .docs/design.md with feature content
    await g(['checkout', '-q', '-b', 'feat']);
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, '.docs/design.md'), 'feature design\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: add design docs']);

    // Main: adds .docs/design.md with main content (add/add conflict)
    await g(['checkout', '-q', 'main']);
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, '.docs/design.md'), 'main design\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: add design docs']);

    // Back to feat, set up for rebase
    await g(['checkout', '-q', 'feat']);

    // Trigger the conflict
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');

    // Use the .docs keep-both resolver
    const { docsKeepBothResolver } = await import('../../src/engine/rebase.js');
    const outcome = await resolveRebaseConflicts(git, repo, pre, docsKeepBothResolver, 3);

    // Should resolve cleanly, both versions kept (side-by-side), reclassify as noop (docs-only)
    expect(outcome.kind).toBe('noop'); // docs-only → no downstream invalidate
    expect((await g(['rev-list', '--count', 'HEAD..main'])).stdout.trim()).toBe('0');
    // Both versions of the file should be preserved (in a keep-both resolution, typically
    // both renamed to avoid collision: design~feature.md and design~main.md)
    const files = await g(['ls-tree', '-r', '--name-only', 'HEAD']);
    const paths = files.stdout.trim().split('\n');
    expect(paths.some((p) => p.includes('.docs') && p.includes('design'))).toBe(true);
  });

  /**
   * rename/rename collision inside .docs/: same file renamed differently
   * on each branch. Expected: both versions kept, staged, rebase continues.
   */
  it('.docs/ rename/rename conflict: both renamed versions kept and staged', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-docs-rename-'));
    await initTestRepo(repo);

    // Base: create a .docs file to rename
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, '.docs/original.md'), 'content\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: rename to feature-name.md
    await g(['checkout', '-q', '-b', 'feat']);
    await g(['mv', '.docs/original.md', '.docs/feature-name.md']);
    await g(['commit', '-q', '-m', 'feat: rename to feature-name']);

    // Main: rename to main-name.md
    await g(['checkout', '-q', 'main']);
    await g(['mv', '.docs/original.md', '.docs/main-name.md']);
    await g(['commit', '-q', '-m', 'main: rename to main-name']);

    // Back to feat
    await g(['checkout', '-q', 'feat']);

    // Trigger the conflict
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');

    // Use the .docs keep-both resolver
    const { docsKeepBothResolver } = await import('../../src/engine/rebase.js');
    const outcome = await resolveRebaseConflicts(git, repo, pre, docsKeepBothResolver, 3);

    // Should resolve cleanly, both renamed versions kept, reclassify as noop
    expect(outcome.kind).toBe('noop'); // docs-only → no downstream invalidate
    expect((await g(['rev-list', '--count', 'HEAD..main'])).stdout.trim()).toBe('0');
    // Both renamed files should exist at HEAD
    const featureName = await execFile('git', ['show', 'HEAD:.docs/feature-name.md'], { cwd: repo });
    const mainName = await execFile('git', ['show', 'HEAD:.docs/main-name.md'], { cwd: repo });
    expect(featureName.stdout).toContain('content');
    expect(mainName.stdout).toContain('content');
  });

  /**
   * Non-.docs/ conflict mixed with .docs/ conflict: resolver should reject
   * since it only handles pure .docs/ conflicts.
   */
  it('.docs/ resolver rejects mixed .docs/ + non-.docs/ conflicts', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-docs-mixed-'));
    await initTestRepo(repo);

    // Base: init with both files
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await execFile('mkdir', ['-p', join(repo, 'src')], {});
    await writeFile(join(repo, 'src/code.ts'), 'base code\n');
    await writeFile(join(repo, '.docs/design.md'), 'base design\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: change both files
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'src/code.ts'), 'feature code\n');
    await writeFile(join(repo, '.docs/design.md'), 'feature design\n');
    await g(['commit', '-q', '-am', 'feat: change both']);

    // Main: change both files differently (conflict on both)
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'src/code.ts'), 'main code\n');
    await writeFile(join(repo, '.docs/design.md'), 'main design\n');
    await g(['commit', '-q', '-am', 'main: change both']);

    // Back to feat
    await g(['checkout', '-q', 'feat']);

    // Trigger the conflict
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');
    if (pre.kind !== 'conflict_halt') throw new Error('expected a conflict_halt outcome');
    expect(pre.conflicts.length).toBe(2);

    // Use the .docs keep-both resolver
    const { docsKeepBothResolver } = await import('../../src/engine/rebase.js');
    const outcome = await resolveRebaseConflicts(git, repo, pre, docsKeepBothResolver, 1);

    // Should reject because src/code.ts is not in .docs/
    expect(outcome.kind).toBe('conflict_halt');
    if (outcome.kind === 'conflict_halt') {
      expect(outcome.reason).toContain('non-.docs/');
    }
  });

  /**
   * .docs/ add/add conflict with proper file staging verification.
   * After resolution, both versions should be committed and properly staged.
   */
  it('.docs/ resolved files are properly committed and in the final tree', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-docs-staging-'));
    await initTestRepo(repo);

    // Base: init without .docs file
    await writeFile(join(repo, 'README.md'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature branch: adds .docs/notes.md with feature content
    await g(['checkout', '-q', '-b', 'feat']);
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, '.docs/notes.md'), 'feature notes\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: add notes']);

    // Main: adds .docs/notes.md with main content (add/add conflict)
    await g(['checkout', '-q', 'main']);
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, '.docs/notes.md'), 'main notes\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: add notes']);

    // Back to feat
    await g(['checkout', '-q', 'feat']);

    // Trigger the conflict
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');

    // Use the .docs keep-both resolver
    const { docsKeepBothResolver } = await import('../../src/engine/rebase.js');
    const outcome = await resolveRebaseConflicts(git, repo, pre, docsKeepBothResolver, 3);

    // Should resolve cleanly
    expect(outcome.kind).toBe('noop');
    expect((await g(['rev-list', '--count', 'HEAD..main'])).stdout.trim()).toBe('0');

    // Both versions should exist in the final tree
    const files = await g(['ls-tree', '-r', '--name-only', 'HEAD']);
    const paths = files.stdout.trim().split('\n');
    const docsFiles = paths.filter((p) => p.startsWith('.docs/'));
    expect(docsFiles.length).toBeGreaterThanOrEqual(2); // At least both versions
    expect(paths.some((p) => p.includes('notes~ours'))).toBe(true);
    expect(paths.some((p) => p.includes('notes~theirs'))).toBe(true);
  });

  /**
   * Non-conflicted .docs/ files remain unchanged when resolving an add/add conflict
   * in a different .docs/ file.
   */
  it('non-conflicted .docs/ files remain unchanged during resolution', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-docs-unchanged-'));
    await initTestRepo(repo);

    // Base: init with a stable .docs file
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, '.docs/stable.md'), 'stable content\n');
    await writeFile(join(repo, 'README.md'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: add .docs/design.md, don't touch stable.md
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, '.docs/design.md'), 'feature design\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: add design']);

    // Main: add .docs/design.md differently, don't touch stable.md (add/add conflict on design only)
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, '.docs/design.md'), 'main design\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: add design']);

    // Back to feat
    await g(['checkout', '-q', 'feat']);

    // Trigger the conflict
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');

    // Use the .docs keep-both resolver
    const { docsKeepBothResolver } = await import('../../src/engine/rebase.js');
    const outcome = await resolveRebaseConflicts(git, repo, pre, docsKeepBothResolver, 3);

    // Should resolve cleanly
    expect(outcome.kind).toBe('noop');
    expect((await g(['rev-list', '--count', 'HEAD..main'])).stdout.trim()).toBe('0');

    // stable.md should still exist with original content
    const stableFile = await execFile('git', ['show', 'HEAD:.docs/stable.md'], { cwd: repo });
    expect(stableFile.stdout).toContain('stable content');

    // Both versions of design.md should exist
    const files = await g(['ls-tree', '-r', '--name-only', 'HEAD']);
    const paths = files.stdout.trim().split('\n');
    expect(paths).toContain('.docs/stable.md');
    expect(paths.some((p) => p.includes('design~ours'))).toBe(true);
    expect(paths.some((p) => p.includes('design~theirs'))).toBe(true);
  });
});

describe('engine/rebase — .docs keep-both resolver (negative scope cases)', () => {
  let repo: string;
  const g = (args: string[]) => execFile('git', args, { cwd: repo });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  /**
   * Edit conflict (both sides modified same file): file has a common ancestor
   * and both sides changed its content. keep-both resolver should NOT resolve
   * these — they require human intervention.
   */
  it('rejects .docs/ edit conflict (content divergence) — not add/add or rename/rename', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-docs-edit-'));
    await initTestRepo(repo);

    // Base: create a .docs file with initial content
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, '.docs/design.md'), 'initial content\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: edit the .docs file
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, '.docs/design.md'), 'feature content\n');
    await g(['commit', '-q', '-am', 'feat: change design']);

    // Main: edit the same .docs file differently (edit conflict, not add/add)
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, '.docs/design.md'), 'main content\n');
    await g(['commit', '-q', '-am', 'main: change design']);

    // Back to feat
    await g(['checkout', '-q', 'feat']);

    // Trigger the conflict
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');

    // Use the .docs keep-both resolver — should reject edit conflicts
    const { docsKeepBothResolver } = await import('../../src/engine/rebase.js');
    const outcome = await resolveRebaseConflicts(git, repo, pre, docsKeepBothResolver, 1);

    // Should NOT resolve: edit conflicts are not in scope (only add/add and rename/rename)
    expect(outcome.kind).toBe('conflict_halt');
    if (outcome.kind === 'conflict_halt') {
      // TS types `expect().toContain()` as returning `void`, so `A || B` can't be
      // typed directly — but at runtime the matcher's real return value is a
      // truthy chainable, so `A || B` short-circuits (skips B) on A's success.
      // try/catch reproduces that exact OR semantics without relying on an
      // untyped truthy return: try the first phrasing, fall back to the second
      // only if the first one didn't match.
      try {
        expect(outcome.reason).toContain('edit conflict');
      } catch {
        expect(outcome.reason).toContain('cannot be keep-both resolved');
      }
    }
  });

  /**
   * Conflicted path outside .docs/ — resolver should reject entirely,
   * even if there might be .docs/ conflicts too.
   */
  it('rejects when any conflict is outside .docs/', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-docs-outside-'));
    await initTestRepo(repo);

    // Base: init with a src file
    await execFile('mkdir', ['-p', join(repo, 'src')], {});
    await writeFile(join(repo, 'src/code.ts'), 'base code\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: edit src/code.ts
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'src/code.ts'), 'feature code\n');
    await g(['commit', '-q', '-am', 'feat: change code']);

    // Main: edit src/code.ts differently (conflict outside .docs/)
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'src/code.ts'), 'main code\n');
    await g(['commit', '-q', '-am', 'main: change code']);

    // Back to feat
    await g(['checkout', '-q', 'feat']);

    // Trigger the conflict
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');
    if (pre.kind !== 'conflict_halt') throw new Error('expected a conflict_halt outcome');
    expect(pre.conflicts).toContain('src/code.ts');

    // Use the .docs keep-both resolver — should reject non-.docs/ conflicts
    const { docsKeepBothResolver } = await import('../../src/engine/rebase.js');
    const outcome = await resolveRebaseConflicts(git, repo, pre, docsKeepBothResolver, 1);

    // Should reject because src/code.ts is not in .docs/
    expect(outcome.kind).toBe('conflict_halt');
    if (outcome.kind === 'conflict_halt') {
      expect(outcome.reason).toContain('non-.docs/');
    }
  });

  /**
   * Mixed conflict: .docs/ add/add + src/ edit conflict.
   * Resolver should reject the entire operation (cannot handle mixed scenarios).
   * The result should indicate which conflicts remain unresolved.
   */
  it('rejects mixed .docs/ add/add + src/ edit — does not partially resolve', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-docs-mixed-addadd-edit-'));
    await initTestRepo(repo);

    // Base: init with a src file
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await execFile('mkdir', ['-p', join(repo, 'src')], {});
    await writeFile(join(repo, 'src/code.ts'), 'base code\n');
    await writeFile(join(repo, 'README.md'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: adds .docs/design.md and edits src/code.ts
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, '.docs/design.md'), 'feature design\n');
    await writeFile(join(repo, 'src/code.ts'), 'feature code\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: add docs and change code']);

    // Main: adds .docs/design.md differently and edits src/code.ts differently
    // This creates: .docs/design.md add/add conflict + src/code.ts edit conflict
    await g(['checkout', '-q', 'main']);
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, '.docs/design.md'), 'main design\n');
    await writeFile(join(repo, 'src/code.ts'), 'main code\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: add docs and change code']);

    // Back to feat
    await g(['checkout', '-q', 'feat']);

    // Trigger the conflict
    const git = makeGitRunner(repo);
    const pre = await performRebase(git, repo, 'main');
    expect(pre.kind).toBe('conflict_halt');
    if (pre.kind !== 'conflict_halt') throw new Error('expected a conflict_halt outcome');
    expect(pre.conflicts.length).toBe(2); // both .docs/design.md and src/code.ts

    // Use the .docs keep-both resolver
    const { docsKeepBothResolver } = await import('../../src/engine/rebase.js');
    const outcome = await resolveRebaseConflicts(git, repo, pre, docsKeepBothResolver, 1);

    // Should reject because src/code.ts (non-.docs/) is in the conflict list
    // Result should indicate the conflicts remain
    expect(outcome.kind).toBe('conflict_halt');
    if (outcome.kind === 'conflict_halt') {
      expect(outcome.reason).toContain('non-.docs/');
      // The src/code.ts conflict should still be listed
      expect(outcome.conflicts).toContain('src/code.ts');
    }
  });
});

describe('engine/rebase — runTier1 driver (.docs keep-both resolver)', () => {
  let repo: string;
  const g = (args: string[]) => execFile('git', args, { cwd: repo });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  /**
   * Mixed: CHANGELOG + code conflict.
   * Tier 1 leaves both conflicts for the generic resolver.
   */
  it('CHANGELOG + code conflict: both remain for generic resolution', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-tier1-changelog-code-'));
    await initTestRepo(repo);

    // Base: CHANGELOG + code file
    const baseChangelog = `# Changelog

## [Unreleased]

## [1.0.0]
- Initial release
`;
    await execFile('mkdir', ['-p', join(repo, 'src')], {});
    await writeFile(join(repo, 'CHANGELOG.md'), baseChangelog);
    await writeFile(join(repo, 'src/code.ts'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: add to CHANGELOG [Unreleased] + edit code
    await g(['checkout', '-q', '-b', 'feat']);
    const featureChangelog = `# Changelog

## [Unreleased]

### Added
- Feature X

## [1.0.0]
- Initial release
`;
    await writeFile(join(repo, 'CHANGELOG.md'), featureChangelog);
    await writeFile(join(repo, 'src/code.ts'), 'feature\n');
    await g(['commit', '-q', '-am', 'feat: add X and change code']);

    // Main: also adds to CHANGELOG [Unreleased] + edit code differently (both conflict)
    await g(['checkout', '-q', 'main']);
    const mainChangelog = `# Changelog

## [Unreleased]

### Fixed
- Bug Y

## [1.0.0]
- Initial release
`;
    await writeFile(join(repo, 'CHANGELOG.md'), mainChangelog);
    await writeFile(join(repo, 'src/code.ts'), 'main\n');
    await g(['commit', '-q', '-am', 'main: fix Y and change code']);

    // Back to feat, manually trigger rebase (catch the error)
    await g(['checkout', '-q', 'feat']);
    const git = makeGitRunner(repo);
    try {
      await g(['rebase', 'main']);
    } catch {
      // Expected: rebase fails due to conflicts
    }

    // Now we should have both CHANGELOG and src/code.ts in conflicts
    const conflicted = await conflictedFiles(git);
    expect(conflicted.length).toBeGreaterThan(0);
    expect(conflicted).toContain('CHANGELOG.md');
    expect(conflicted).toContain('src/code.ts');

    // Run tier1 resolver
    const result = await runTier1(git, repo);

    expect(result.resolved).toEqual([]);
    expect(result.remaining).toContain('CHANGELOG.md');
    expect(result.remaining).toContain('src/code.ts');
  });

  /**
   * CHANGELOG-only conflicts stay paused for generic resolution.
   */
  it('CHANGELOG-only conflict: remains for generic resolution', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-tier1-changelog-only-'));
    await initTestRepo(repo);

    // Base: CHANGELOG with [Unreleased]
    const baseChangelog = `# Changelog

## [Unreleased]

## [1.0.0]
- Initial release
`;
    await writeFile(join(repo, 'CHANGELOG.md'), baseChangelog);
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: add to [Unreleased]
    await g(['checkout', '-q', '-b', 'feat']);
    const featureChangelog = `# Changelog

## [Unreleased]

### Added
- Feature X

## [1.0.0]
- Initial release
`;
    await writeFile(join(repo, 'CHANGELOG.md'), featureChangelog);
    await g(['commit', '-q', '-am', 'feat: add X']);

    // Main: add different entry to [Unreleased]
    await g(['checkout', '-q', 'main']);
    const mainChangelog = `# Changelog

## [Unreleased]

### Fixed
- Bug Y

## [1.0.0]
- Initial release
`;
    await writeFile(join(repo, 'CHANGELOG.md'), mainChangelog);
    await g(['commit', '-q', '-am', 'main: fix Y']);

    // Back to feat, manually trigger rebase (catch the error)
    await g(['checkout', '-q', 'feat']);
    const git = makeGitRunner(repo);
    try {
      await g(['rebase', 'main']);
    } catch {
      // Expected: rebase fails due to CHANGELOG conflict
    }

    // Verify CHANGELOG conflict
    const conflicted = await conflictedFiles(git);
    expect(conflicted).toContain('CHANGELOG.md');

    // Now test runTier1
    const result = await runTier1(git, repo);
    expect(result.resolved).toEqual([]);
    expect(result.remaining).toEqual(['CHANGELOG.md']);
  });

  /**
   * .docs/-only add/add conflict: resolved by keep-both resolver.
   * Returns {resolved: ['.docs/...'], remaining: []}
   */
  it('.docs/-only add/add conflict: resolved by keep-both', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-tier1-docs-addadd-'));
    await initTestRepo(repo);

    // Base: no .docs file
    await writeFile(join(repo, 'README.md'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: adds .docs/design.md
    await g(['checkout', '-q', '-b', 'feat']);
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, '.docs/design.md'), 'feature design\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: add design']);

    // Main: adds same .docs/design.md with different content (add/add conflict)
    await g(['checkout', '-q', 'main']);
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, '.docs/design.md'), 'main design\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: add design']);

    // Back to feat, manually trigger rebase to pause
    await g(['checkout', '-q', 'feat']);
    const git = makeGitRunner(repo);
    try {
      await g(['rebase', 'main']);
    } catch {
      // Expected: rebase fails due to .docs conflict
    }

    // Verify conflict
    const conflicted = await conflictedFiles(git);
    expect(conflicted).toContain('.docs/design.md');

    // Run tier1 resolver
    const result = await runTier1(git, repo);

    expect(result.resolved.some((f) => f.includes('.docs/design'))).toBe(true);
    expect(result.remaining).not.toContain('.docs/design.md');
    // Rebase complete, both versions kept
    expect((await g(['rev-list', '--count', 'HEAD..main'])).stdout.trim()).toBe('0');
  });

  /**
   * Mixed CHANGELOG + .docs/ conflicts: only the generic .docs resolver applies.
   */
  it('mixed CHANGELOG + .docs/ conflicts: docs resolves while changelog remains', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-tier1-mixed-'));
    await initTestRepo(repo);

    // Base: CHANGELOG + .docs exists
    const baseChangelog = `# Changelog

## [Unreleased]

## [1.0.0]
- Initial
`;
    await execFile('mkdir', ['-p', join(repo, '.docs')], {});
    await writeFile(join(repo, 'CHANGELOG.md'), baseChangelog);
    await writeFile(join(repo, '.docs/design.md'), 'base design\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: add to CHANGELOG [Unreleased] + add .docs/spec.md
    await g(['checkout', '-q', '-b', 'feat']);
    const featureChangelog = `# Changelog

## [Unreleased]

### Added
- Feature X

## [1.0.0]
- Initial
`;
    await writeFile(join(repo, 'CHANGELOG.md'), featureChangelog);
    await writeFile(join(repo, '.docs/spec.md'), 'feature spec\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: add X and spec']);

    // Main: also adds to CHANGELOG + add .docs/spec.md (both add/add)
    await g(['checkout', '-q', 'main']);
    const mainChangelog = `# Changelog

## [Unreleased]

### Fixed
- Bug Y

## [1.0.0]
- Initial
`;
    await writeFile(join(repo, 'CHANGELOG.md'), mainChangelog);
    await writeFile(join(repo, '.docs/spec.md'), 'main spec\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: fix Y and add spec']);

    // Back to feat, manually trigger rebase (catch error)
    await g(['checkout', '-q', 'feat']);
    const git = makeGitRunner(repo);
    try {
      await g(['rebase', 'main']);
    } catch {
      // Expected: rebase fails due to conflicts
    }

    // Verify both conflicts
    const conflicted = await conflictedFiles(git);
    expect(conflicted.length).toBe(2);
    expect(conflicted).toContain('CHANGELOG.md');
    expect(conflicted.some((f) => f.includes('.docs/spec'))).toBe(true);

    // Run tier1 resolver
    const result = await runTier1(git, repo);

    expect(result.resolved).not.toContain('CHANGELOG.md');
    expect(result.resolved.some((f) => f.includes('.docs/spec'))).toBe(true);
    expect(result.remaining).toContain('CHANGELOG.md');
  });

  /**
   * Conflict on non-.docs/, non-CHANGELOG file: should remain unresolved.
   * Returns {resolved: [], remaining: ['src/code.ts']}
   */
  it('non-.docs/ non-CHANGELOG conflict: remains unresolved', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-tier1-other-'));
    await initTestRepo(repo);

    // Base: source file
    await execFile('mkdir', ['-p', join(repo, 'src')], {});
    await writeFile(join(repo, 'src/code.ts'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // Feature: edit src/code.ts
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'src/code.ts'), 'feature\n');
    await g(['commit', '-q', '-am', 'feat: change code']);

    // Main: edit src/code.ts differently (conflict)
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'src/code.ts'), 'main\n');
    await g(['commit', '-q', '-am', 'main: change code']);

    // Back to feat, manually trigger rebase to pause (catch error)
    await g(['checkout', '-q', 'feat']);
    const git = makeGitRunner(repo);
    try {
      await g(['rebase', 'main']);
    } catch {
      // Expected: rebase fails due to conflicts
    }

    // Verify conflict
    const conflicted = await conflictedFiles(git);
    expect(conflicted).toContain('src/code.ts');

    // Run tier1 resolver
    const result = await runTier1(git, repo);

    // Should remain unresolved
    expect(result.resolved).not.toContain('src/code.ts');
    expect(result.remaining).toContain('src/code.ts');
  });
});
