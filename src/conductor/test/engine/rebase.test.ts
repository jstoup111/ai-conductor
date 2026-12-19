// Covers: task:1, task:3, task:5, task:rem-prd-audit-refusal-a62e8e2b-0279-4f2c-96b7-be6c61ed7cfd
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, mkdir, readFile, access, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execa } from 'execa';

import {
  resolveBase,
  resolveBaseCore,
  originDefaultBranch,
  resolveFreshBase,
  isBranchCurrent,
  rebaseStateActive,
  isCodeOrTestPath,
  filterCodeOrTestPaths,
  writeHalt,
  writeRebaseOutcomeHalt,
  writeSealHalt,
  applyRebaseVerdicts,
  recordRebaseStepCompletion,
  emitRebaseEvent,
  emitGateInvalidationEvents,
  makeGitRunner,
  changedPathsSinceMergeBase,
  performRebase,
  type GitRunner,
  type GitResult,
  type RebaseOutcome,
} from '../../src/engine/rebase.js';
import { classifyGateInvalidation } from '../../src/engine/gate-invalidation.js';
import { readVerdict, writeVerdict } from '../../src/engine/gate-verdicts.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { createProtectedArtifactSeal } from '../../src/engine/protected-artifact-seal.js';
import { REBASE_RECOVERY_ATTEMPT_PATH, readRebaseRecoveryAttempt } from '../../src/engine/rebase-recovery-attempt.js';
import { readState, writeState } from '../../src/engine/state.js';
import { Conductor } from '../test-conductor.js';
import type { ConductState } from '../../src/types/index.js';
import type { StepRunResult } from '../../src/engine/conductor.js';

// A scripted GitRunner: matches argv prefixes to canned results.
function fakeGit(script: Array<{ match: string[]; result: Partial<GitResult> }>): {
  git: GitRunner;
  calls: string[][];
} {
  const calls: string[][] = [];
  const git: GitRunner = async (args) => {
    calls.push(args);
    for (const entry of script) {
      if (entry.match.every((tok, i) => args[i] === tok)) {
        return {
          exitCode: entry.result.exitCode ?? 0,
          stdout: entry.result.stdout ?? '',
          stderr: entry.result.stderr ?? '',
        };
      }
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  };
  return { git, calls };
}

describe('changedPathsSinceMergeBase (Task 1)', () => {
  it('diffs the branch from its resolved merge base, never from the base tip', async () => {
    const { git, calls } = fakeGit([
      { match: ['merge-base', 'main', 'spec/sibling'], result: { stdout: 'fork-sha\n' } },
      {
        match: ['diff', '--name-only', 'fork-sha', 'spec/sibling'],
        result: { stdout: 'branch-only.ts\n' },
      },
    ]);

    await expect(changedPathsSinceMergeBase(git, 'main', 'spec/sibling')).resolves.toEqual(['branch-only.ts']);
    expect(calls).not.toContainEqual(['diff', '--name-only', 'main', 'spec/sibling']);
  });

  it.each([
    { name: 'fails', result: { exitCode: 1, stderr: 'unrelated histories' } },
    { name: 'prints no merge-base', result: { stdout: ' \n' } },
  ])('returns null when merge-base $name', async ({ result }) => {
    const { git, calls } = fakeGit([{ match: ['merge-base', 'main', 'spec/sibling'], result }]);

    await expect(changedPathsSinceMergeBase(git, 'main', 'spec/sibling')).resolves.toBeNull();
    expect(calls).toEqual([['merge-base', 'main', 'spec/sibling']]);
  });
});

describe('engine/rebase — finish-only mergeability policy (Task 2)', () => {
  it.each([
    { name: 'resolved', result: { stdout: 'B-current\n' }, expected: 'B-current' },
    { name: 'unresolvable', result: { exitCode: 1 }, expected: null },
  ])('returns a current noop with a $name base tip (Task 5)', async ({ result, expected }) => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-current-base-'));
    try {
      const { git } = fakeGit([
        { match: ['rev-parse', '--is-inside-work-tree'], result: { stdout: 'true\n' } },
        { match: ['diff', '--name-only', '--diff-filter=U'], result: {} },
        { match: ['remote'], result: { stdout: '' } },
        { match: ['rev-parse', 'main'], result },
        { match: ['rev-list', '--count', 'HEAD..main'], result: { stdout: '0\n' } },
      ]);
      const events = new ConductorEventEmitter();
      const seen: Array<string | null> = [];
      events.on('rebase_noop', (event) => {
        seen.push(event.type === 'rebase_noop' ? (event.baseSha ?? null) : null);
      });

      const outcome = await performRebase(git, root, 'main', { finishMergeabilityCheck: true });
      await emitRebaseEvent(events, outcome);

      expect(outcome).toEqual({ kind: 'noop', baseSha: expected });
      expect(seen).toEqual([expected]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('takes both branches of the markdown classifier: docs/base-only.txt skips, while root base-only.txt rebases', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-finish-policy-'));
    try {
      const { git, calls } = fakeGit([
        { match: ['rev-parse', '--is-inside-work-tree'], result: { stdout: 'true\n' } },
        { match: ['diff', '--name-only', '--diff-filter=U'], result: {} },
        { match: ['remote'], result: { stdout: '' } },
        { match: ['rev-list', '--count', 'HEAD..main'], result: { stdout: '1\n' } },
        {
          match: ['merge-tree', '--write-tree', '--quiet', 'main', 'HEAD'],
          result: { exitCode: 0 },
        },
        // The skip is only justified when the base has NOT moved in code since
        // the merge-base — supply that evidence explicitly.
        { match: ['merge-base', 'HEAD', 'main'], result: { stdout: 'bbbb111\n' } },
        { match: ['diff', '--name-only', 'bbbb111', 'main'], result: { stdout: 'docs/x.md\n' } },
        { match: ['rev-parse', 'main'], result: { stdout: 'cccc222\n' } },
      ]);

      const outcome = await performRebase(git, root, 'main', {
        finishMergeabilityCheck: true,
      });

      expect({
        outcome,
        startedRebase: calls.some((args) => args[0] === 'rebase'),
      }).toEqual({
        outcome: {
          kind: 'mergeable_skip',
          baseRef: 'main',
          baseSha: 'cccc222',
          baseKind: 'local',
        },
        startedRebase: false,
      });

      const rootRuntime = fakeGit([
        { match: ['rev-parse', '--is-inside-work-tree'], result: { stdout: 'true\n' } },
        { match: ['diff', '--name-only', '--diff-filter=U'], result: {} },
        { match: ['remote'], result: { stdout: '' } },
        { match: ['rev-list', '--count', 'HEAD..main'], result: { stdout: '1\n' } },
        { match: ['merge-tree', '--write-tree', '--quiet', 'main', 'HEAD'], result: { exitCode: 0 } },
        { match: ['merge-base', 'HEAD', 'main'], result: { stdout: 'bbbb111\n' } },
        { match: ['diff', '--name-only', 'bbbb111', 'main'], result: { stdout: 'base-only.txt\n' } },
        { match: ['rebase', '--autostash', 'main'], result: {} },
      ]);
      const rootOutcome = await performRebase(rootRuntime.git, root, 'main', { finishMergeabilityCheck: true });
      expect(rootOutcome.kind).not.toBe('mergeable_skip');
      expect(rootRuntime.calls.some((args) => args[0] === 'rebase')).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rebases a behind feature when the base advance is a root runtime path (Task 3, real git)', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'rebase-finish-policy-readonly-'));
    const g = (args: string[]) => execa('git', args, { cwd: repo });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@t.com']);
      await g(['config', 'user.name', 'T']);
      await g(['config', 'commit.gpgsign', 'false']);
      await writeFile(join(repo, 'shared.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'init']);

      await g(['checkout', '-q', '-b', 'feature']);
      await writeFile(join(repo, 'feature-only.txt'), 'feature\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'feature change']);

      await g(['checkout', '-q', 'main']);
      await writeFile(join(repo, 'base-only.txt'), 'base\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'base advance']);
      await g(['checkout', '-q', 'feature']);
      await createProtectedArtifactSeal({
        projectRoot: repo,
        baselineCommit: (await g(['rev-parse', 'HEAD'])).stdout.trim(),
      });

      // A clean checkout would let an accidental index/worktree rewrite hide
      // behind empty snapshots. Make both surfaces meaningful before testing
      // the finish-policy's explicitly read-only path.
      await writeFile(join(repo, 'staged.txt'), 'staged\n');
      await g(['add', 'staged.txt']);
      await writeFile(join(repo, 'feature-only.txt'), 'dirty feature\n');

      const git = (await import('../../src/engine/rebase.js')).makeGitRunner(repo);
      const snapshot = async () => ({
        featureRef: (await g(['rev-parse', 'refs/heads/feature'])).stdout.trim(),
        head: (await g(['rev-parse', 'HEAD'])).stdout.trim(),
        indexTree: (await g(['write-tree'])).stdout.trim(),
        worktreeDiff: (await g(['diff', '--binary'])).stdout,
        cachedDiff: (await g(['diff', '--cached', '--binary'])).stdout,
        commitList: (await g(['rev-list', '--all', '--parents', '--topo-order'])).stdout,
        status: (await g(['status', '--porcelain=v2', '--branch', '--untracked-files=all'])).stdout,
        rebaseStateActive: await rebaseStateActive(git, repo),
      });
      const before = await snapshot();
      const sealPath = join(repo, '.pipeline', 'protected-artifact-seal.json');
      const sealBefore = await readFile(sealPath, 'utf8');
      const translateAfterRebase = vi.fn().mockResolvedValue(undefined);
      expect(before.worktreeDiff).not.toBe('');
      expect(before.cachedDiff).not.toBe('');

      const outcome = await performRebase(git, repo, 'main', {
        finishMergeabilityCheck: true,
        translateAfterRebase,
      });
      const baseSha = (await g(['rev-parse', 'main'])).stdout.trim();

      const after = await snapshot();
      expect(outcome).toMatchObject({
        kind: 'changed',
        baseSha,
        changedCodePaths: ['base-only.txt'],
        allChangedPaths: ['base-only.txt'],
      });
      expect(after.featureRef).not.toBe(before.featureRef);
      expect(after.worktreeDiff).toBe(before.worktreeDiff);
      expect(after.cachedDiff).toBe(before.cachedDiff);
      expect(translateAfterRebase).toHaveBeenCalledTimes(1);
      expect(await readFile(sealPath, 'utf8')).toBe(sealBefore);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('falls through to the established conflict outcome when the prospective merge conflicts (Task 4, real git)', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'rebase-finish-policy-conflict-'));
    const g = (args: string[]) => execa('git', args, { cwd: repo });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 't@t.com']);
      await g(['config', 'user.name', 'T']);
      await g(['config', 'commit.gpgsign', 'false']);
      await writeFile(join(repo, 'shared.txt'), 'base\n');
      await g(['add', '.']);
      await g(['commit', '-q', '-m', 'init']);

      await g(['checkout', '-q', '-b', 'feature']);
      await writeFile(join(repo, 'shared.txt'), 'feature\n');
      await g(['commit', '-q', '-am', 'feature change']);

      await g(['checkout', '-q', 'main']);
      await writeFile(join(repo, 'shared.txt'), 'base advance\n');
      await g(['commit', '-q', '-am', 'base change']);
      await g(['checkout', '-q', 'feature']);

      const git = makeGitRunner(repo);
      const outcome = await performRebase(git, repo, 'main', {
        finishMergeabilityCheck: true,
      });

      expect({
        outcome,
        rebaseActive: await rebaseStateActive(git, repo),
      }).toEqual({
        outcome: {
          kind: 'conflict_halt',
          conflicts: ['shared.txt'],
          reason: 'rebase conflict requires human resolution',
          replaySeed: expect.objectContaining({
            preRebaseHead: expect.any(String),
            mergeBase: expect.any(String),
            target: expect.any(String),
          }),
        },
        rebaseActive: true,
      });
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it.each([
    {
      name: 'returns an unexpected prospective-merge exit status',
      prospective: { exitCode: 128, stderr: 'fatal: merge-tree unavailable' },
      rebaseStderr: 'fatal: rebase could not start',
    },
    {
      name: 'loses the prospective target ref before it can be assessed',
      prospective: { exitCode: 128, stderr: "fatal: unknown revision 'main'" },
      rebaseStderr: "fatal: invalid upstream 'main'",
    },
  ])('does not return mergeable_skip when it $name (Task 5)', async ({ prospective, rebaseStderr }) => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-finish-policy-indeterminate-'));
    try {
      const { git, calls } = fakeGit([
        { match: ['rev-parse', '--is-inside-work-tree'], result: { stdout: 'true\n' } },
        { match: ['diff', '--name-only', '--diff-filter=U'], result: {} },
        { match: ['remote'], result: { stdout: '' } },
        { match: ['rev-list', '--count', 'HEAD..main'], result: { stdout: '1\n' } },
        { match: ['merge-tree', '--write-tree', '--quiet', 'main', 'HEAD'], result: prospective },
        { match: ['rebase', '--autostash', 'main'], result: { exitCode: 2, stderr: rebaseStderr } },
      ]);

      // An indeterminate assessment must retain the established actual-rebase
      // failure conversion, rather than claiming the feature is mergeable.
      await expect(performRebase(git, root, 'main', { finishMergeabilityCheck: true })).resolves.toEqual({
        kind: 'conflict_halt',
        conflicts: [],
        reason: rebaseStderr,
        startFailure: true,
        replaySeed: { preRebaseHead: '', mergeBase: '', target: '' },
      });
      expect(calls.some((args) => args[0] === 'rebase')).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not return mergeable_skip when the prospective-merge runner throws (Task 5)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-finish-policy-indeterminate-'));
    const calls: string[][] = [];
    const rebaseStderr = 'fatal: rebase could not start';
    const git: GitRunner = async (args) => {
      calls.push(args);
      if (args[0] === 'merge-tree') throw new Error('simulated merge-tree runner failure');
      if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') {
        return { exitCode: 0, stdout: 'true\n', stderr: '' };
      }
      if (args[0] === 'remote') return { exitCode: 0, stdout: '', stderr: '' };
      // A valid merge id must not mask a later malformed line.
      if (args[0] === 'rev-list') return { exitCode: 0, stdout: `${'a'.repeat(40)}\nmalformed\n`, stderr: '' };
      if (args[0] === 'rebase') return { exitCode: 2, stdout: '', stderr: rebaseStderr };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    try {
      // A malformed merge listing is a pre-mutation start failure: it must
      // never silently fall back to a plain rebase.
      await expect(performRebase(git, root, 'main', { finishMergeabilityCheck: true })).resolves.toMatchObject({
        kind: 'conflict_halt',
        conflicts: [],
        reason: 'rev-list --merges returned malformed output',
        startFailure: true,
      });
      expect(calls.some((args) => args[0] === 'rebase')).toBe(false);
      expect(calls.some((args) => args.includes('commit-tree') || args.includes('--merge-base'))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('engine/rebase — resolveBase (FR-2/FR-3)', () => {
  it('discovers origin default, fetches it, returns origin/<default>', async () => {
    const { git, calls } = fakeGit([
      { match: ['remote'], result: { stdout: 'origin\n' } },
      {
        match: ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        result: { stdout: 'refs/remotes/origin/trunk\n' },
      },
      { match: ['fetch', 'origin', 'trunk'], result: { exitCode: 0 } },
    ]);
    const base = await resolveBase(git, 'main');
    expect(base).toEqual({ ref: 'origin/trunk', kind: 'remote', branch: 'trunk' });
    expect(calls).toContainEqual(['fetch', 'origin', 'trunk']);
  });

  it('no origin → returns the local base, no fetch', async () => {
    const { git, calls } = fakeGit([{ match: ['remote'], result: { stdout: '' } }]);
    const base = await resolveBase(git, 'main');
    expect(base).toEqual({ ref: 'main', kind: 'local', branch: 'main', degraded: 'no-origin' });
    expect(calls.some((c) => c[0] === 'fetch')).toBe(false);
  });

  it('fetch failure degrades to local base (no error/HALT)', async () => {
    const { git } = fakeGit([
      { match: ['remote'], result: { stdout: 'origin\n' } },
      {
        match: ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        result: { stdout: 'refs/remotes/origin/main\n' },
      },
      { match: ['fetch', 'origin', 'main'], result: { exitCode: 1, stderr: 'unreachable' } },
    ]);
    const base = await resolveBase(git, 'main');
    expect(base.kind).toBe('local');
    expect(base.branch).toBe('main');
  });

  it('on fetch failure falls back to the caller localBase, not the bare origin default', async () => {
    // origin's default ('trunk') differs from the local base ('develop'). A
    // fetch failure must degrade to the known-existing localBase, not 'trunk'
    // (which may not exist locally → a spurious rebase failure).
    const { git } = fakeGit([
      { match: ['remote'], result: { stdout: 'origin\n' } },
      {
        match: ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        result: { stdout: 'refs/remotes/origin/trunk\n' },
      },
      { match: ['fetch', 'origin', 'trunk'], result: { exitCode: 1, stderr: 'unreachable' } },
    ]);
    const base = await resolveBase(git, 'develop');
    expect(base.kind).toBe('local');
    expect(base.ref).toBe('develop');
    expect(base.branch).toBe('develop');
  });

  it('default-branch discovery failing entirely (no symbolic-ref, no remote show match) degrades to local base', async () => {
    const { git } = fakeGit([
      { match: ['remote'], result: { stdout: 'origin\n' } },
      { match: ['symbolic-ref', 'refs/remotes/origin/HEAD'], result: { exitCode: 1 } },
      { match: ['remote', 'show', 'origin'], result: { exitCode: 0, stdout: 'no HEAD branch line here' } },
    ]);
    const base = await resolveBase(git, 'main');
    // origin EXISTS but could not be read — a degraded fallback, distinct from
    // a repository that genuinely has no origin.
    expect(base).toEqual({
      ref: 'main',
      kind: 'local',
      branch: 'main',
      degraded: 'discovery-failed',
    });
  });
});

describe('engine/rebase — resolveBaseCore (shared seam, Task 1)', () => {
  it('keeps originDefaultBranch origin/HEAD-only while resolveBaseCore owns the remote-show fallback', async () => {
    const sharedCalls: string[][] = [];
    const sharedRunner: GitRunner = async (args) => {
      sharedCalls.push(args);
      return { exitCode: 1, stdout: '', stderr: 'origin/HEAD is unset' };
    };

    await expect(originDefaultBranch(sharedRunner)).resolves.toBeNull();
    expect(sharedCalls).toEqual([['symbolic-ref', 'refs/remotes/origin/HEAD']]);

    const fallbackCalls: string[][] = [];
    const fallbackRunner: GitRunner = async (args) => {
      fallbackCalls.push(args);
      if (args[0] === 'remote' && args.length === 1) {
        return { exitCode: 0, stdout: 'origin\n', stderr: '' };
      }
      if (args[0] === 'symbolic-ref') {
        return { exitCode: 1, stdout: '', stderr: 'origin/HEAD is unset' };
      }
      if (args.join(' ') === 'remote show origin') {
        return { exitCode: 0, stdout: '  HEAD branch: trunk\n', stderr: '' };
      }
      if (args.join(' ') === 'fetch origin trunk') {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      throw new Error(`unexpected git call: ${args.join(' ')}`);
    };

    await expect(resolveBaseCore(fallbackRunner, 'main')).resolves.toEqual({
      ref: 'origin/trunk',
      kind: 'remote',
      branch: 'trunk',
    });
    expect(fallbackCalls).toContainEqual(['remote', 'show', 'origin']);
  });

  it('is the extracted core that resolveBase delegates to — identical result on success', async () => {
    const { git } = fakeGit([
      { match: ['remote'], result: { stdout: 'origin\n' } },
      {
        match: ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        result: { stdout: 'refs/remotes/origin/trunk\n' },
      },
      { match: ['fetch', 'origin', 'trunk'], result: { exitCode: 0 } },
    ]);
    const core = await resolveBaseCore(git, 'main');
    const viaResolveBase = await resolveBase(git, 'main');
    expect(core).toEqual({ ref: 'origin/trunk', kind: 'remote', branch: 'trunk' });
    expect(core).toEqual(viaResolveBase);
  });

  it('no origin → resolveBaseCore returns the local base directly (same as resolveBase)', async () => {
    const { git } = fakeGit([{ match: ['remote'], result: { stdout: '' } }]);
    const core = await resolveBaseCore(git, 'main');
    expect(core).toEqual({ ref: 'main', kind: 'local', branch: 'main', degraded: 'no-origin' });
  });

  it('fetch failure → resolveBaseCore degrades to local base (same as resolveBase)', async () => {
    const { git } = fakeGit([
      { match: ['remote'], result: { stdout: 'origin\n' } },
      {
        match: ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        result: { stdout: 'refs/remotes/origin/main\n' },
      },
      { match: ['fetch', 'origin', 'main'], result: { exitCode: 1, stderr: 'unreachable' } },
    ]);
    const core = await resolveBaseCore(git, 'main');
    expect(core.kind).toBe('local');
    expect(core.branch).toBe('main');
  });
});

describe('engine/rebase — resolveFreshBase (Task 2)', () => {
  const SHA_A = 'a'.repeat(40);
  const SHA_B = 'b'.repeat(40);

  it('fresh: tracking ref matches ls-remote head → fresh:true, no fetch', async () => {
    const { git, calls } = fakeGit([
      { match: ['symbolic-ref', '--short', 'HEAD'], result: { stdout: 'feature\n' } },
      { match: ['remote'], result: { stdout: 'origin\n' } },
      {
        match: ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        result: { stdout: 'refs/remotes/origin/main\n' },
      },
      { match: ['rev-parse', 'refs/remotes/origin/main'], result: { stdout: `${SHA_A}\n` } },
      { match: ['ls-remote', 'origin', 'main'], result: { stdout: `${SHA_A}\trefs/heads/main\n` } },
    ]);

    const resolution = await resolveFreshBase(git);

    expect(resolution).toEqual({
      ref: 'origin/main',
      kind: 'remote',
      branch: 'main',
      trackingRefSha: SHA_A,
      remoteHeadSha: SHA_A,
      fresh: true,
    });
    expect(calls.some((c) => c[0] === 'fetch')).toBe(false);
  });

  it('stale: shas differ → fetch triggered, returns the fetched ref with fresh:false', async () => {
    const { git, calls } = fakeGit([
      { match: ['symbolic-ref', '--short', 'HEAD'], result: { stdout: 'feature\n' } },
      { match: ['remote'], result: { stdout: 'origin\n' } },
      {
        match: ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        result: { stdout: 'refs/remotes/origin/main\n' },
      },
      { match: ['rev-parse', 'refs/remotes/origin/main'], result: { stdout: `${SHA_A}\n` } },
      { match: ['ls-remote', 'origin', 'main'], result: { stdout: `${SHA_B}\trefs/heads/main\n` } },
      { match: ['fetch', 'origin', 'main'], result: { exitCode: 0 } },
    ]);

    const resolution = await resolveFreshBase(git);

    expect(resolution).toEqual({
      ref: 'origin/main',
      kind: 'remote',
      branch: 'main',
      trackingRefSha: SHA_A,
      remoteHeadSha: SHA_B,
      fresh: false,
    });
    expect(calls).toContainEqual(['fetch', 'origin', 'main']);
  });

  it('stale + probeOnly: no fetch, returns the stale tracking-ref shape unchanged', async () => {
    const { git, calls } = fakeGit([
      { match: ['symbolic-ref', '--short', 'HEAD'], result: { stdout: 'feature\n' } },
      { match: ['remote'], result: { stdout: 'origin\n' } },
      {
        match: ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        result: { stdout: 'refs/remotes/origin/main\n' },
      },
      { match: ['rev-parse', 'refs/remotes/origin/main'], result: { stdout: `${SHA_A}\n` } },
      { match: ['ls-remote', 'origin', 'main'], result: { stdout: `${SHA_B}\trefs/heads/main\n` } },
    ]);

    const resolution = await resolveFreshBase(git, { probeOnly: true });

    expect(resolution).toEqual({
      ref: 'origin/main',
      kind: 'remote',
      branch: 'main',
      trackingRefSha: SHA_A,
      remoteHeadSha: SHA_B,
      fresh: false,
    });
    expect(calls.some((c) => c[0] === 'fetch')).toBe(false);
  });

  it('no origin → fail-soft: fresh:false, trackingRefSha/remoteHeadSha null, degrades to local branch', async () => {
    const { git, calls } = fakeGit([
      { match: ['symbolic-ref', '--short', 'HEAD'], result: { stdout: 'feature\n' } },
      { match: ['remote'], result: { stdout: '' } },
      { match: ['symbolic-ref', 'refs/remotes/origin/HEAD'], result: { exitCode: 1 } },
      { match: ['config', '--get', 'init.defaultBranch'], result: { exitCode: 1 } },
      { match: ['show-ref', '--verify', '--quiet', 'refs/heads/main'], result: { exitCode: 1 } },
      { match: ['show-ref', '--verify', '--quiet', 'refs/heads/master'], result: { exitCode: 1 } },
    ]);

    const resolution = await resolveFreshBase(git);

    expect(resolution).toEqual({
      ref: 'feature',
      kind: 'local',
      branch: 'feature',
      trackingRefSha: null,
      remoteHeadSha: null,
      fresh: false,
    });
    expect(calls.some((c) => c[0] === 'fetch')).toBe(false);
    expect(calls.some((c) => c[0] === 'ls-remote')).toBe(false);
  });

  it('ls-remote failure → fail-soft', async () => {
    const { git } = fakeGit([
      { match: ['symbolic-ref', '--short', 'HEAD'], result: { stdout: 'feature\n' } },
      { match: ['remote'], result: { stdout: 'origin\n' } },
      {
        match: ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        result: { stdout: 'refs/remotes/origin/main\n' },
      },
      { match: ['rev-parse', 'refs/remotes/origin/main'], result: { stdout: `${SHA_A}\n` } },
      { match: ['ls-remote', 'origin', 'main'], result: { exitCode: 1, stderr: 'network error' } },
    ]);

    const resolution = await resolveFreshBase(git);

    // Legacy local-only default-branch discovery still finds `main` via the
    // already-local `refs/remotes/origin/HEAD` symbolic-ref (no network
    // needed) — restoring the pre-existing offline behavior rather than
    // degrading further to the current branch.
    expect(resolution).toEqual({
      ref: 'main',
      kind: 'local',
      branch: 'main',
      trackingRefSha: null,
      remoteHeadSha: null,
      fresh: false,
    });
  });

  it('rev-parse failure (no local tracking ref) → fail-soft', async () => {
    const { git } = fakeGit([
      { match: ['symbolic-ref', '--short', 'HEAD'], result: { stdout: 'feature\n' } },
      { match: ['remote'], result: { stdout: 'origin\n' } },
      {
        match: ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        result: { stdout: 'refs/remotes/origin/main\n' },
      },
      { match: ['rev-parse', 'refs/remotes/origin/main'], result: { exitCode: 1 } },
    ]);

    const resolution = await resolveFreshBase(git);

    // Same legacy-discovery reasoning as the ls-remote-failure case above.
    expect(resolution).toEqual({
      ref: 'main',
      kind: 'local',
      branch: 'main',
      trackingRefSha: null,
      remoteHeadSha: null,
      fresh: false,
    });
  });

  it('default-branch discovery failure → fail-soft', async () => {
    const { git } = fakeGit([
      { match: ['symbolic-ref', '--short', 'HEAD'], result: { stdout: 'feature\n' } },
      { match: ['remote'], result: { stdout: 'origin\n' } },
      { match: ['symbolic-ref', 'refs/remotes/origin/HEAD'], result: { exitCode: 1 } },
      { match: ['remote', 'show', 'origin'], result: { exitCode: 0, stdout: 'no HEAD branch line here' } },
      { match: ['config', '--get', 'init.defaultBranch'], result: { exitCode: 1 } },
      { match: ['show-ref', '--verify', '--quiet', 'refs/heads/main'], result: { exitCode: 1 } },
      { match: ['show-ref', '--verify', '--quiet', 'refs/heads/master'], result: { exitCode: 1 } },
    ]);

    const resolution = await resolveFreshBase(git);

    expect(resolution).toEqual({
      ref: 'feature',
      kind: 'local',
      branch: 'feature',
      trackingRefSha: null,
      remoteHeadSha: null,
      fresh: false,
    });
  });
});

describe('engine/rebase — isBranchCurrent (FR-4)', () => {
  it('true when no commits in HEAD..base', async () => {
    const { git } = fakeGit([{ match: ['rev-list', '--count', 'HEAD..origin/main'], result: { stdout: '0\n' } }]);
    expect(await isBranchCurrent(git, 'origin/main')).toBe(true);
  });

  it('false when the base has commits the branch lacks (stale never satisfied)', async () => {
    const { git } = fakeGit([{ match: ['rev-list', '--count', 'HEAD..origin/main'], result: { stdout: '3\n' } }]);
    expect(await isBranchCurrent(git, 'origin/main')).toBe(false);
  });
});

describe('engine/rebase — path classifier (FR-5)', () => {
  it('code/test paths invalidate', () => {
    expect(isCodeOrTestPath('src/feature.ts')).toBe(true);
    expect(isCodeOrTestPath('test/foo.test.ts')).toBe(true);
    expect(isCodeOrTestPath('lib/x.js')).toBe(true);
  });

  it('CHANGELOG-only / docs-only do NOT invalidate', () => {
    expect(isCodeOrTestPath('CHANGELOG.md')).toBe(false);
    expect(isCodeOrTestPath('.docs/plans/x.md')).toBe(false);
    expect(isCodeOrTestPath('README.md')).toBe(false);
    expect(isCodeOrTestPath('docs/guide.md')).toBe(false);
  });

  it('treats harness markdown outside the documentation paths as code/test', () => {
    expect(
      [
        'agents/planner.md',
        'skills/tdd/SKILL.md',
        'tech-context/x.md',
        'templates/y.md',
        'HARNESS.md',
        'AGENT_INSTRUCTIONS.md',
      ].every(isCodeOrTestPath),
    ).toBe(true);
  });

  it('filterCodeOrTestPaths keeps only invalidating paths', () => {
    expect(filterCodeOrTestPaths(['CHANGELOG.md', 'src/a.ts', 'README.md', 'test/b.ts'])).toEqual([
      'src/a.ts',
      'test/b.ts',
    ]);
  });
});

describe('engine/rebase — HALT (FR-8)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rebase-halt-'));
    await mkdir(join(dir, '.pipeline'), { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes .pipeline/HALT listing conflicted files + resume steps', async () => {
    expect(await writeHalt(dir, ['src/feature.ts'])).toEqual({ status: 'written' });
    await expect(access(join(dir, '.pipeline/HALT'))).resolves.toBeUndefined();
    const note = await readFile(join(dir, '.pipeline/HALT'), 'utf-8');
    expect(note).toContain('src/feature.ts');
    expect(note).toContain('git rebase --continue');
    expect(note).toContain('.pipeline/HALT');
  });

  it('classifies rebase-conflict HALTs as needs-human via the sidecar', async () => {
    await writeHalt(dir, ['src/feature.ts']);
    const cls = await readFile(join(dir, '.pipeline/HALT.class'), 'utf-8');
    expect(cls).toBe('needs-human');
  });

  it('Covers: task:1 binds rebase-recovery to one durable replay generation and rejects partial or mismatched evidence', async () => {
    const seed = { preRebaseHead: 'a'.repeat(40), mergeBase: 'b'.repeat(40), target: 'c'.repeat(40) };
    const path = join(dir, REBASE_RECOVERY_ATTEMPT_PATH);
    await writeFile(path, `${JSON.stringify({ version: 1, generation: 'attempt-1', feature: 'feature', ...seed })}\n`);
    const expected = await readRebaseRecoveryAttempt(dir, { readFile });

    await writeRebaseOutcomeHalt(dir, {
      kind: 'conflict_halt',
      conflicts: ['src/conflict.ts'],
      reason: 'rebase conflict requires human resolution',
      replaySeed: seed,
      recoveryAttempt: expected,
    });
    await expect(readFile(join(dir, '.pipeline/HALT.class'), 'utf8')).resolves.toBe('rebase-recovery');
    await expect(readFile(join(dir, '.pipeline/HALT'), 'utf8')).resolves.toContain(
      'Rebase recovery generation: attempt-1',
    );

    await writeFile(path, '{"version":1,"generation":"partial"}\n');
    await writeRebaseOutcomeHalt(dir, {
      kind: 'conflict_halt',
      conflicts: ['src/conflict.ts'],
      reason: 'rebase conflict requires human resolution',
      replaySeed: seed,
      recoveryAttempt: expected,
    });
    await expect(readFile(join(dir, '.pipeline/HALT.class'), 'utf8')).resolves.toBe('needs-human');

    await writeFile(path, `${JSON.stringify({ version: 1, generation: 'attempt-2', feature: 'feature', ...seed })}\n`);
    await writeRebaseOutcomeHalt(dir, {
      kind: 'conflict_halt',
      conflicts: ['src/conflict.ts'],
      reason: 'rebase conflict requires human resolution',
      replaySeed: seed,
      recoveryAttempt: expected,
    });
    await expect(readFile(join(dir, '.pipeline/HALT.class'), 'utf8')).resolves.toBe('needs-human');
  });

  it('Covers: task:1 persists the feature-owned replay tuple before foreground Git replay and publishes only the matching halt', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'rebase-recovery-attempt-'));
    const g = async (args: string[]) => execa('git', args, { cwd: repo });
    try {
      await g(['init', '-q', '-b', 'main']);
      await g(['config', 'user.email', 'test@example.com']);
      await g(['config', 'user.name', 'Test']);
      await writeFile(join(repo, 'shared.txt'), 'initial\n');
      await g(['add', '.']);
      await g(['commit', '-qm', 'initial']);
      await g(['checkout', '-qb', 'feature']);
      await writeFile(join(repo, 'shared.txt'), 'feature\n');
      await g(['commit', '-qam', 'feature']);
      const preRebaseHead = (await g(['rev-parse', 'HEAD'])).stdout.trim();
      await g(['checkout', '-q', 'main']);
      await writeFile(join(repo, 'shared.txt'), 'base\n');
      await g(['commit', '-qam', 'base']);
      await g(['checkout', '-q', 'feature']);
      await mkdir(join(repo, '.pipeline'), { recursive: true });
      await writeFile(join(repo, '.pipeline', 'conduct-state.json'), JSON.stringify({ feature_desc: 'feature' }));

      const outcome = await performRebase(makeGitRunner(repo), repo, 'main', { executionChild: parseChildId(7)! });
      expect(outcome).toMatchObject({ kind: 'conflict_halt', replaySeed: { preRebaseHead } });
      const attempt = JSON.parse(await readFile(join(repo, REBASE_RECOVERY_ATTEMPT_PATH), 'utf8'));
      expect(attempt).toMatchObject({
        version: 1,
        feature: 'feature',
        child: 7,
        preRebaseHead,
        target: expect.any(String),
        generation: expect.any(String),
      });
      if (outcome.kind !== 'conflict_halt') throw new Error('expected replay conflict');
      await writeRebaseOutcomeHalt(repo, outcome);
      await expect(readFile(join(repo, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('rebase-recovery');
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('writes a completed-rebase recovery procedure without conflict-resolution steps', async () => {
    expect(await writeHalt(dir, [], 'feature content needs review', undefined, 'completed-rebase')).toEqual({
      status: 'written',
    });
    const [note, cls] = await Promise.all([
      readFile(join(dir, '.pipeline/HALT'), 'utf-8'),
      readFile(join(dir, '.pipeline/HALT.class'), 'utf-8'),
    ]);
    expect({ note, cls }).toEqual({
      note:
        `rebase completed — parked for human review\n` +
        `feature content needs review\n\n` +
        `Resume procedure:\n` +
        `  1. Review the completed rebase and restore any missing feature content.\n` +
        `  2. Confirm the working tree is clean.\n` +
        `  3. rm .pipeline/HALT\n` +
        `  4. Re-queue the feature for the daemon.\n`,
      cls: 'needs-human',
    });
  });

  it('uses the byte-identical paused-rebase procedure when no shape is supplied', async () => {
    await writeHalt(dir, ['src/feature.ts'], 'feature content needs review');
    const note = await readFile(join(dir, '.pipeline/HALT'), 'utf-8');
    expect(note).toBe(
      `rebase conflict — parked for human resolution\n` +
        `feature content needs review\n` +
        `Conflicted files: src/feature.ts\n\n` +
        `Resume procedure:\n` +
        `  1. Resolve the conflicts in the listed file(s).\n` +
        `  2. git rebase --continue\n` +
        `  3. rm .pipeline/HALT\n` +
        `  4. Re-queue the feature for the daemon.\n`,
    );
  });

  it('writes a never-started recovery note without a rebase-continue instruction', async () => {
    await writeRebaseOutcomeHalt(dir, {
      kind: 'conflict_halt',
      conflicts: [],
      reason: 'error: The following untracked working tree files would be overwritten by checkout:',
      startFailure: true,
      quarantine: { paths: ['generated.txt'], directory: '.pipeline/rebase-untracked-quarantine' },
    });
    const note = await readFile(join(dir, '.pipeline/HALT'), 'utf-8');
    expect(note).toContain('rebase did not start');
    expect(note).toContain('generated.txt');
    expect(note).toContain('Clear .pipeline/HALT and .pipeline/HALT.class');
    expect(note).toContain('No git rebase is in progress');
    expect(note).not.toContain('  2. git rebase --continue');
  });

  it('keeps the existing halt note byte-identical for paused and already-in-progress outcomes', async () => {
    for (const outcome of [
      { conflicts: ['src/conflict.ts'], reason: 'rebase conflict requires human resolution' },
      { conflicts: [], reason: 'a rebase is already in progress; resolve it before starting another' },
    ]) {
      await writeHalt(dir, outcome.conflicts, outcome.reason);
      const expected = await readFile(join(dir, '.pipeline/HALT'), 'utf8');
      await rm(join(dir, '.pipeline/HALT'), { force: true });
      await rm(join(dir, '.pipeline/HALT.class'), { force: true });
      await writeRebaseOutcomeHalt(dir, { kind: 'conflict_halt', ...outcome });
      await expect(readFile(join(dir, '.pipeline/HALT'), 'utf8')).resolves.toBe(expected);
    }
  });

  it('keeps the existing halt note byte-identical for the actual already-in-progress refusal', async () => {
    await mkdir(join(dir, '.git/rebase-merge'), { recursive: true });
    const git: GitRunner = async (args) => {
      if (args.join(' ') === 'rev-parse --is-inside-work-tree') {
        return { exitCode: 0, stdout: 'true\n', stderr: '' };
      }
      if (args.join(' ') === 'diff --name-only --diff-filter=U') {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (args.join(' ') === 'rev-parse --git-path rebase-merge') {
        return { exitCode: 0, stdout: '.git/rebase-merge\n', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const outcome = await performRebase(git, dir, 'main');
    expect(outcome.kind).toBe('conflict_halt');
    if (outcome.kind !== 'conflict_halt') throw new Error('expected already-in-progress refusal');

    await writeHalt(dir, outcome.conflicts, outcome.reason);
    const expected = await readFile(join(dir, '.pipeline/HALT'), 'utf8');
    await rm(join(dir, '.pipeline/HALT'), { force: true });
    await rm(join(dir, '.pipeline/HALT.class'), { force: true });

    await writeRebaseOutcomeHalt(dir, outcome);
    await expect(readFile(join(dir, '.pipeline/HALT'), 'utf8')).resolves.toBe(expected);
  });

  it('returns the marker write result for seal HALTs without an emitter', async () => {
    expect(await writeSealHalt(dir, 'protected artifact changed')).toEqual({ status: 'written' });
  });

  it('leaves a CHANGELOG conflict paused for the generic resolver', async () => {
    let conflictChecks = 0;
    const git: GitRunner = async (args) => {
      if (args.join(' ') === 'rev-parse --is-inside-work-tree') {
        return { exitCode: 0, stdout: 'true\n', stderr: '' };
      }
      if (args.join(' ') === 'remote') return { exitCode: 0, stdout: '', stderr: '' };
      if (args.join(' ') === 'rev-list --count HEAD..main') {
        return { exitCode: 0, stdout: '1\n', stderr: '' };
      }
      if (args.join(' ') === 'diff --name-only --diff-filter=U') {
        conflictChecks += 1;
        return { exitCode: 0, stdout: conflictChecks === 1 ? '' : 'CHANGELOG.md\n', stderr: '' };
      }
      if (args.join(' ') === 'show HEAD:CHANGELOG.md' || args.join(' ') === 'show main:CHANGELOG.md') {
        return { exitCode: 0, stdout: '# Changelog\n\n## [Unreleased]\n', stderr: '' };
      }
      if (args.join(' ') === 'rebase --autostash main') {
        return { exitCode: 1, stdout: '', stderr: 'conflict' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    await expect(performRebase(git, dir, 'main')).resolves.toEqual({
      kind: 'conflict_halt',
      conflicts: ['CHANGELOG.md'],
      reason: 'rebase conflict requires human resolution',
      replaySeed: { preRebaseHead: '', mergeBase: '', target: '' },
    });
  });
});

describe('engine/rebase — applyRebaseVerdicts (FR-4/FR-5)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rebase-verdict-'));
    await mkdir(join(dir, '.pipeline'), { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('noop → rebase satisfied, no kickback', async () => {
    const r = await applyRebaseVerdicts(dir, { kind: 'noop' }, true);
    expect(r).toEqual({ satisfied: true, kickedBack: [], reverified: [] });
    expect((await readVerdict(dir, 'rebase'))?.satisfied).toBe(true);
  });

  it('mergeable_skip → satisfied verdict and completed rebase with no downstream re-verification', async () => {
    const outcome: RebaseOutcome = {
      kind: 'mergeable_skip',
      baseRef: 'origin/main',
      baseSha: 'c6839018bf47',
      baseKind: 'remote',
    };
    const verdict = await applyRebaseVerdicts(dir, outcome, true);
    await recordRebaseStepCompletion(join(dir, '.pipeline', 'conduct-state.json'), outcome);

    expect({
      verdict,
      rebase: await readVerdict(dir, 'rebase'),
      state: JSON.parse(await readFile(join(dir, '.pipeline', 'conduct-state.json'), 'utf8')) as {
        rebase?: string;
        last_step?: string;
      },
    }).toEqual({
      verdict: { satisfied: true, kickedBack: [], reverified: [] },
      rebase: expect.objectContaining({
        satisfied: true,
        // The verdict names the exact ref, sha and kind the skip rested on.
        reason:
          'branch is mergeable with origin/main@c6839018bf47 (remote), which has no ' +
          'code/test changes since the merge-base; rebase skipped',
      }),
      state: { rebase: 'done', last_step: 'rebase' },
    });
  });

  it('changed (featureSurface uncomputable) → rebase satisfied + full fail-closed set kicked back (from rebase)', async () => {
    // No `featureSurface` on this outcome — F is uncomputable, so this
    // exercises the ADR-2026-07-20 fail-closed fallback, not the delta-aware
    // classifier. Per the ADR's fail-closed invariant, the fallback set must
    // cover every judged gate the classifier could otherwise invalidate —
    // including prd_audit/architecture_review_as_built (ADR amendment; see
    // the "featureSurface missing" test below for the full rationale).
    const outcome: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts'] };
    const r = await applyRebaseVerdicts(dir, outcome, true);
    expect(r.satisfied).toBe(true);
    expect(r.kickedBack).toEqual([
      'build',
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);
    const build = await readVerdict(dir, 'build');
    expect(build?.satisfied).toBe(false);
    expect(build?.kickback?.from).toBe('rebase');
  });

  it('writes BUILD-region rebase invalidations to the active child while retaining feature gates', async () => {
    const outcome: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts'] };

    await applyRebaseVerdicts(dir, outcome, true, undefined, undefined, undefined, parseChildId(2)!);

    expect(await readVerdict(dir, 'build', parseChildId(2)!)).toMatchObject({
      satisfied: false,
      kickback: { from: 'rebase' },
    });
    expect(await readVerdict(dir, 'build_review', parseChildId(2)!)).toMatchObject({
      satisfied: false,
      kickback: { from: 'rebase' },
    });
    expect(await readVerdict(dir, 'build')).toBeNull();
    expect(await readVerdict(dir, 'build_review')).toBeNull();
  });

  it('changed but manual_test did not run (featureSurface uncomputable) → build/deterministic group/build_review/audits kicked back, manual_test excluded', async () => {
    const outcome: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts'] };
    const r = await applyRebaseVerdicts(dir, outcome, false);
    expect(r.kickedBack).toEqual(['build', 'build_review', 'test_suite', 'prd_audit', 'architecture_review_as_built']);
  });

  it('setup_stop → rebase is refused and remains unsatisfied', async () => {
    const outcome: RebaseOutcome = {
      kind: 'setup_stop',
      conflicts: ['src/x.ts'],
      reason: 'every configured provider is unavailable during setup',
    };
    const r = await applyRebaseVerdicts(dir, outcome, true);
    await recordRebaseStepCompletion(join(dir, '.pipeline', 'conduct-state.json'), outcome);
    expect(r.satisfied).toBe(false);
    const verdict = await readVerdict(dir, 'rebase');
    expect(verdict?.satisfied).toBe(false);
    expect(verdict?.reason).toContain('provider setup unavailable');
    const statePath = join(dir, '.pipeline', 'conduct-state.json');
    const state = existsSync(statePath) ? (JSON.parse(await readFile(statePath, 'utf8')) as { rebase?: string }) : {};
    expect(state.rebase).toBe('refused');
  });

  it('conflict_halt → rebase NOT satisfied', async () => {
    const outcome: RebaseOutcome = {
      kind: 'conflict_halt',
      conflicts: ['src/x.ts'],
      reason: 'needs human',
    };
    const r = await applyRebaseVerdicts(dir, outcome, true);
    expect(r.satisfied).toBe(false);
    expect((await readVerdict(dir, 'rebase'))?.satisfied).toBe(false);
  });

  it('preVerify capability absent (undefined, featureSurface uncomputable) → fail-closed set, reverified: []', async () => {
    const outcome: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts'] };
    const r = await applyRebaseVerdicts(dir, outcome, true, undefined);
    expect(r.satisfied).toBe(true);
    expect(r.kickedBack).toEqual([
      'build',
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);
    // Verify new field is present and empty when preVerify is absent
    expect(r.reverified).toEqual([]);
    const build = await readVerdict(dir, 'build');
    expect(build?.satisfied).toBe(false);
    expect(build?.kickback?.from).toBe('rebase');
  });

  it('changed + preVerify(build) returns done:true → build re-verified, deterministic group/build_review/manual_test kicked back', async () => {
    // Pre-seed a stale build verdict so we can verify checkedAt is newer
    const staleTime = Date.now() - 10000;
    await writeVerdict(dir, 'build', {
      satisfied: false,
      reason: 'stale old verdict',
      checkedAt: staleTime,
    });

    const outcome: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts'] };
    const preVerify = async (step: string) => {
      if (step === 'build') {
        return { done: true };
      }
      return { done: false };
    };

    const r = await applyRebaseVerdicts(dir, outcome, true, preVerify);

    // Rebase gate satisfied
    expect(r.satisfied).toBe(true);

    // build is reverified, NOT in kickedBack (featureSurface uncomputable —
    // fail-closed set, includes the judged audits per the ADR amendment)
    expect(r.kickedBack).toEqual([
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);
    expect(r.reverified).toEqual(['build']);

    // build verdict is fresh satisfied
    const build = await readVerdict(dir, 'build');
    expect(build?.satisfied).toBe(true);
    expect(build?.reason).toContain('re-verified mechanically');
    expect(build?.checkedAt).toBeGreaterThan(staleTime);

    // build_review and manual_test are kicked back unconditionally
    const buildReview = await readVerdict(dir, 'build_review');
    expect(buildReview?.satisfied).toBe(false);
    expect(buildReview?.kickback?.from).toBe('rebase');

    const manualTest = await readVerdict(dir, 'manual_test');
    expect(manualTest?.satisfied).toBe(false);
    expect(manualTest?.kickback?.from).toBe('rebase');
  });

  it('changed + preVerify(build) returns done:false → build kicked back (byte-identical to today)', async () => {
    const outcome: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts', 'src/b.ts'] };
    const preVerify = async (step: string) => {
      if (step === 'build') {
        return { done: false, reason: 'task 3 has no evidence' };
      }
      return { done: false };
    };

    const r = await applyRebaseVerdicts(dir, outcome, true, preVerify);

    // Rebase gate satisfied
    expect(r.satisfied).toBe(true);

    // build is kicked back, NOT in reverified (featureSurface uncomputable —
    // fail-closed set, includes the judged audits per the ADR amendment)
    expect(r.kickedBack).toEqual([
      'build',
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);
    expect(r.reverified).toEqual([]);

    // build verdict is unsatisfied with kickback (byte-identical to today)
    const build = await readVerdict(dir, 'build');
    expect(build?.satisfied).toBe(false);
    expect(build?.reason).toBe('invalidated by file-changing rebase');
    expect(build?.kickback?.from).toBe('rebase');
    expect(build?.kickback?.evidence).toContain('src/a.ts');
    expect(build?.kickback?.evidence).toContain('src/b.ts');

    // Verify the verdict shape is byte-identical to the capability-absent case
    const withoutPreVerify: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts', 'src/b.ts'] };
    await applyRebaseVerdicts(dir, withoutPreVerify, true, undefined);
    const buildWithout = await readVerdict(dir, 'build');
    expect(build?.satisfied).toBe(buildWithout?.satisfied);
    expect(build?.reason).toBe(buildWithout?.reason);
    expect(build?.kickback?.from).toBe(buildWithout?.kickback?.from);
  });

  it('changed + preVerify(build) THROWS → fail-closed invalidation with no error escape', async () => {
    const outcome: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts'] };
    const preVerify = async (step: string) => {
      if (step === 'build') {
        throw new Error('git failed');
      }
      return { done: false };
    };

    // Should NOT throw; error is caught internally
    const r = await applyRebaseVerdicts(dir, outcome, true, preVerify);

    // Rebase gate satisfied
    expect(r.satisfied).toBe(true);

    // build is kicked back (fail-closed), NOT in reverified (featureSurface
    // uncomputable here too — fail-closed set includes the judged audits)
    expect(r.kickedBack).toEqual([
      'build',
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);
    expect(r.reverified).toEqual([]);

    // build verdict is unsatisfied with fail-closed kickback
    const build = await readVerdict(dir, 'build');
    expect(build?.satisfied).toBe(false);
    expect(build?.reason).toBe('invalidated by file-changing rebase');
    expect(build?.kickback?.from).toBe('rebase');
    expect(build?.kickback?.evidence).toContain('src/a.ts');

    // build_review and manual_test also kicked back
    const buildReview = await readVerdict(dir, 'build_review');
    expect(buildReview?.satisfied).toBe(false);
    expect(buildReview?.kickback?.from).toBe('rebase');

    const manualTest = await readVerdict(dir, 'manual_test');
    expect(manualTest?.satisfied).toBe(false);
    expect(manualTest?.kickback?.from).toBe('rebase');
  });

  it('Task 6.1: changed + ranManualTest: false + preVerify(build) done:true → deterministic group/build_review kicked back (no manual_test)', async () => {
    const outcome: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts'] };
    const preVerify = async (step: string) => {
      if (step === 'build') {
        return { done: true };
      }
      return { done: false };
    };

    const r = await applyRebaseVerdicts(dir, outcome, false, preVerify);

    // Rebase gate satisfied
    expect(r.satisfied).toBe(true);

    // build is reverified (not in kickedBack), build_review kicked back,
    // manual_test NOT present (ranManualTest: false); featureSurface is
    // uncomputable here too, so the fail-closed set still includes the
    // judged audits (ADR amendment) regardless of ranManualTest.
    expect(r.kickedBack).toEqual(['build_review', 'test_suite', 'prd_audit', 'architecture_review_as_built']);
    expect(r.reverified).toEqual(['build']);

    // build verdict is fresh satisfied
    const build = await readVerdict(dir, 'build');
    expect(build?.satisfied).toBe(true);
    expect(build?.reason).toContain('re-verified mechanically');

    // build_review is kicked back
    const buildReview = await readVerdict(dir, 'build_review');
    expect(buildReview?.satisfied).toBe(false);
    expect(buildReview?.kickback?.from).toBe('rebase');

    // manual_test verdict should NOT be written (ranManualTest: false)
    const manualTest = await readVerdict(dir, 'manual_test');
    expect(manualTest).toBeNull();
  });

  it('Task 6.2: changed + ranManualTest: false + preVerify(build) done:false → build/deterministic group/build_review kicked back (no manual_test)', async () => {
    const outcome: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts'] };
    const preVerify = async (step: string) => {
      if (step === 'build') {
        return { done: false, reason: 'no evidence' };
      }
      return { done: false };
    };

    const r = await applyRebaseVerdicts(dir, outcome, false, preVerify);

    // Rebase gate satisfied
    expect(r.satisfied).toBe(true);

    // build and build_review kicked back, manual_test NOT present
    // (ranManualTest: false); fail-closed set still includes the judged
    // audits (featureSurface uncomputable, ADR amendment).
    expect(r.kickedBack).toEqual(['build', 'build_review', 'test_suite', 'prd_audit', 'architecture_review_as_built']);
    expect(r.reverified).toEqual([]);

    // build verdict is unsatisfied with kickback
    const build = await readVerdict(dir, 'build');
    expect(build?.satisfied).toBe(false);
    expect(build?.reason).toBe('invalidated by file-changing rebase');
    expect(build?.kickback?.from).toBe('rebase');

    // build_review is kicked back
    const buildReview = await readVerdict(dir, 'build_review');
    expect(buildReview?.satisfied).toBe(false);
    expect(buildReview?.kickback?.from).toBe('rebase');

    // manual_test verdict should NOT be written (ranManualTest: false)
    const manualTest = await readVerdict(dir, 'manual_test');
    expect(manualTest).toBeNull();
  });

  it('Task 6: unproved prior passes are revalidated after a foreign runtime + feature test delta', async () => {
    // Feature's claimed surface is src/feature.ts only. The rebase delta
    // touches a foreign runtime file (src/foreign.ts) and one of the
    // feature's own test files (src/feature.test.ts) — no feature runtime
    // source changed.
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/foreign.ts', 'src/feature.test.ts'],
      featureSurface: ['src/feature.ts', 'src/feature.test.ts'],
    };

    // Bare verdicts are not applicable original PASS evidence, so the
    // candidate preservations must be revalidated rather than trusted.
    await writeVerdict(dir, 'prd_audit', { satisfied: true, reason: 'prior audit', checkedAt: 1 });
    await writeVerdict(dir, 'architecture_review_as_built', {
      satisfied: true,
      reason: 'prior review',
      checkedAt: 1,
    });

    const r = await applyRebaseVerdicts(dir, outcome, true);

    expect(r.satisfied).toBe(true);
    // The directly matched gates and every unproved candidate preservation
    // are invalidated. Completed BUILD is not selected by rebase position.
    expect(r.kickedBack).toEqual([
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);
    expect(r.kickedBack).toContain('prd_audit');
    expect(r.kickedBack).toContain('architecture_review_as_built');

    const manualTest = await readVerdict(dir, 'manual_test');
    expect(manualTest?.satisfied).toBe(false);

    // Old, unstamped verdicts are replaced by the rebase invalidation.
    const prdAudit = await readVerdict(dir, 'prd_audit');
    expect(prdAudit?.satisfied).toBe(false);
    expect(prdAudit?.kickback?.from).toBe('rebase');

    const archReview = await readVerdict(dir, 'architecture_review_as_built');
    expect(archReview?.satisfied).toBe(false);
    expect(archReview?.kickback?.from).toBe('rebase');
  });

  it('Task 8: emits rebase_gate_invalidated for each invalidated gate with matched delta paths', async () => {
    // Same delta as the Task 6 fixture above: feature surface is
    // src/feature.ts only; the rebase delta touches a foreign runtime file
    // (src/foreign.ts) and a feature test file (src/feature.test.ts). That
    // invalidates build_review/test_suite ('any-codetest') and manual_test
    // ('all-runtime', foreignSrc non-empty), while preserving the
    // feature-runtime-scoped audits (featureSrc is empty).
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/foreign.ts', 'src/feature.test.ts'],
      featureSurface: ['src/feature.ts', 'src/feature.test.ts'],
    };

    const events = new ConductorEventEmitter();
    const invalidated: Array<{ gate: string; matchedPaths: string[] }> = [];
    events.on('rebase_gate_invalidated', (e) => {
      if (e.type === 'rebase_gate_invalidated') {
        invalidated.push({ gate: e.gate, matchedPaths: e.matchedPaths });
      }
    });

    await emitGateInvalidationEvents(events, outcome, true);

    const byGate = Object.fromEntries(invalidated.map((e) => [e.gate, e.matchedPaths]));
    expect(Object.keys(byGate).sort()).toEqual(['build_review', 'test_suite', 'manual_test'].sort());
    // manual_test is 'all-runtime' — matchedPaths is
    // featureSrc ∪ foreignSrc (foreignSrc: src/foreign.ts; featureSrc empty).
    expect(byGate.manual_test).toEqual(['src/foreign.ts']);
    // build_review is 'feature-codetest' — matchedPaths is featureSrc ∪ the
    // feature's OWN test paths. src/foreign.ts is outside F and so justifies
    // nothing here; src/feature.test.ts is the feature's own test, which is
    // what re-opens the plan-vs-diff grade.
    expect(byGate.build_review).toEqual(['src/feature.test.ts']);
    expect(byGate.test_suite).toEqual(['src/feature.test.ts', 'src/foreign.ts']);
    // Preserved audits must not appear at all.
    expect(byGate.prd_audit).toBeUndefined();
    expect(byGate.architecture_review_as_built).toBeUndefined();
  });

  it('emits no surface event for the mechanical BUILD kickback in an applied decision', async () => {
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/feature.ts'],
      featureSurface: ['src/feature.ts'],
    };
    const events = new ConductorEventEmitter();
    const invalidated: string[] = [];
    events.on('rebase_gate_invalidated', (event) => {
      if (event.type === 'rebase_gate_invalidated') invalidated.push(event.gate);
    });

    await emitGateInvalidationEvents(events, outcome, false, {
      kickedBack: ['build', 'build_review', 'test_suite', 'prd_audit', 'architecture_review_as_built'],
      reverified: [],
    });

    expect(invalidated).not.toContain('build');
    // The applied transition reports every invalidation and its rejection
    // reason. A runner may add a later subset event only after it accepts a
    // bounded inventory.
    expect(invalidated.sort()).toEqual([
      'architecture_review_as_built',
      'build_review',
      'prd_audit',
      'test_suite',
    ]);
  });

  it('Task 9: emits rebase_gate_preserved for each preserved gate with its non-empty declared surface and empty matched delta', async () => {
    // Same fixture as the Task 8 test above: feature surface is
    // src/feature.ts only; the delta touches a foreign runtime file and a
    // feature test file. prd_audit/architecture_review_as_built are
    // feature-runtime scoped and featureSrc is empty, so both are preserved.
    //
    // Field semantics (amended per plan Task 9's own spec — "surface
    // non-empty and deltaConsidered reflecting D" — and the ADR's audit-trail
    // requirement): `surface` is the gate's DECLARED dependency surface (what
    // it depends on — here, the feature's own runtime paths, `F ∩ runtime`),
    // which is real and non-empty even when preserved; `deltaConsidered` is
    // the delta actually matched against that surface (empty here — that
    // emptiness is precisely why the gate was preserved).
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/foreign.ts', 'src/feature.test.ts'],
      featureSurface: ['src/feature.ts', 'src/feature.test.ts'],
    };

    const events = new ConductorEventEmitter();
    const preserved: Array<{ gate: string; surface: string[]; deltaConsidered: string[] }> = [];
    events.on('rebase_gate_preserved', (e) => {
      if (e.type === 'rebase_gate_preserved') {
        preserved.push({ gate: e.gate, surface: e.surface, deltaConsidered: e.deltaConsidered });
      }
    });

    await emitGateInvalidationEvents(events, outcome, true);

    const byGate = Object.fromEntries(preserved.map((e) => [e.gate, e]));
    expect(Object.keys(byGate).sort()).toEqual(['prd_audit', 'architecture_review_as_built'].sort());
    // Document-bound gates declare only their document inputs.
    expect(byGate.prd_audit.surface).toEqual(['<.docs/stories/|.docs/specs/>']);
    // The as-built review consumes the review decision inputs.
    expect(byGate.architecture_review_as_built.surface).toEqual([
      '<.docs/stories/|.docs/specs/|.docs/plans/|.docs/coherence/|.docs/decisions/|.docs/architecture/>',
    ]);
    expect(byGate.prd_audit.deltaConsidered).toEqual([]);
    // The as-built review sees neither feature runtime nor declared inputs.
    expect(byGate.architecture_review_as_built.deltaConsidered).toEqual([]);
    // Invalidated gates must not appear in the preserved set.
    expect(byGate.build_review).toBeUndefined();
    expect(byGate.manual_test).toBeUndefined();
  });

  it('emits only declared document inputs (never runtime) for document-bound gates', async () => {
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: [
        'src/feature.ts',
        'src/foreign.ts',
        '.docs/stories/feature.md',
        '.docs/specs/feature.md',
        'docs/unrelated.md',
      ],
      featureSurface: ['src/feature.ts'],
    };
    const events = new ConductorEventEmitter();
    const invalidated: Array<{ gate: string; matchedPaths: string[] }> = [];
    events.on('rebase_gate_invalidated', (event) => {
      if (event.type === 'rebase_gate_invalidated') invalidated.push(event);
    });

    await emitGateInvalidationEvents(events, outcome, true);

    const byGate = Object.fromEntries(invalidated.map((event) => [event.gate, event.matchedPaths]));
    expect(byGate.prd_audit).toEqual(['.docs/stories/feature.md', '.docs/specs/feature.md']);
  });

  it('emits the applied replay decision rather than recomputing a legacy preservation set', async () => {
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/foreign.ts'],
      featureSurface: ['src/feature.ts'],
    };
    const events = new ConductorEventEmitter();
    const preserved: string[] = [];
    const invalidated: string[] = [];
    events.on('rebase_gate_preserved', (event) => {
      if (event.type === 'rebase_gate_preserved') preserved.push(event.gate);
    });
    events.on('rebase_gate_invalidated', (event) => {
      if (event.type === 'rebase_gate_invalidated') invalidated.push(event.gate);
    });

    await emitGateInvalidationEvents(events, outcome, false, {
      kickedBack: ['build_review'],
      reverified: [],
      preservedGates: ['prd_audit'],
    });

    expect(invalidated).toEqual(['build_review']);
    expect(preserved).toEqual(['prd_audit']);
  });

  it('preserves a within-budget test-suite PASS through the rebase-preserved event', async () => {
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/feature.ts'],
      featureSurface: ['src/feature.ts'],
    };
    const verdict = await applyRebaseVerdicts(dir, outcome, false, async (step) =>
      step === 'test_suite' ? { done: true, preservationBasis: 'test_suite_drift_budget' } : { done: false },
    );
    const events = new ConductorEventEmitter();
    const preserved: Array<Record<string, unknown>> = [];
    const invalidated: string[] = [];
    events.on('rebase_gate_preserved', (event) => {
      if (event.type === 'rebase_gate_preserved') preserved.push(event);
    });
    events.on('rebase_gate_invalidated', (event) => {
      if (event.type === 'rebase_gate_invalidated') invalidated.push(event.gate);
    });

    await emitGateInvalidationEvents(events, outcome, false, verdict.preserved ?? []);

    expect(verdict).toEqual(
      expect.objectContaining({
        kickedBack: expect.not.arrayContaining(['test_suite']),
        preserved: [{ gate: 'test_suite', basis: 'test_suite_drift_budget' }],
      }),
    );
    expect(preserved).toContainEqual(
      expect.objectContaining({
        gate: 'test_suite',
        basis: 'test_suite_drift_budget',
      }),
    );
    expect(invalidated).not.toContain('test_suite');
  });

  /**
   * S7.5: when `featureSurface` is uncomputable, `applyRebaseVerdicts` falls
   * back to legacy invalidate-all — but its pre-verify still runs, so a
   * `test_suite` PASS can be preserved within budget on that very lap. The
   * emitter returned before reading `preverifiedPreserved`, so that
   * preservation reached the spine as nothing at all: no invalidation (it was
   * not invalidated) and no preservation event either. The classification-
   * derived events genuinely cannot be computed without F, but a
   * pre-verified preservation is known independently of F and must still be
   * observable with its budget basis.
   */
  it('S7.5: emits the preserved event with its basis when featureSurface is uncomputable', async () => {
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/feature.ts'],
      featureSurface: undefined,
    };
    const verdict = await applyRebaseVerdicts(dir, outcome, false, async (step) =>
      step === 'test_suite' ? { done: true, preservationBasis: 'test_suite_drift_budget' } : { done: false },
    );
    const events = new ConductorEventEmitter();
    const preserved: Array<Record<string, unknown>> = [];
    const invalidated: string[] = [];
    events.on('rebase_gate_preserved', (event) => {
      if (event.type === 'rebase_gate_preserved') preserved.push(event);
    });
    events.on('rebase_gate_invalidated', (event) => {
      if (event.type === 'rebase_gate_invalidated') invalidated.push(event.gate);
    });

    await emitGateInvalidationEvents(events, outcome, false, verdict.preserved ?? []);

    expect(preserved).toContainEqual(
      expect.objectContaining({
        gate: 'test_suite',
        basis: 'test_suite_drift_budget',
      }),
    );
    // A preserved gate is never also reported invalidated.
    expect(invalidated).not.toContain('test_suite');
  });

  /**
   * S7.5 negative: with no pre-verified preservation there is nothing knowable
   * without F, so the uncomputable-surface path stays the documented no-op —
   * the fix must not start inventing classification events.
   */
  it('emits the applied conservative invalidations when feature surface is uncomputable', async () => {
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/feature.ts'],
      featureSurface: undefined,
    };
    const events = new ConductorEventEmitter();
    const seen: string[] = [];
    events.on('rebase_gate_preserved', (event) => {
      if (event.type === 'rebase_gate_preserved') seen.push(event.gate);
    });
    events.on('rebase_gate_invalidated', (event) => {
      if (event.type === 'rebase_gate_invalidated') seen.push(event.gate);
    });

    await emitGateInvalidationEvents(events, outcome, false, {
      kickedBack: ['build', 'build_review', 'test_suite', 'prd_audit', 'architecture_review_as_built'],
      reverified: [],
    });

    expect(seen.sort()).toEqual([
      'architecture_review_as_built',
      'build_review',
      'prd_audit',
      'test_suite',
    ]);
  });

  it('Task 6: delta-aware — feature runtime source changed → all judged gates invalidated including audits', async () => {
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/feature.ts'],
      featureSurface: ['src/feature.ts'],
    };

    await writeVerdict(dir, 'prd_audit', { satisfied: true, reason: 'prior audit', checkedAt: 1 });
    await writeVerdict(dir, 'architecture_review_as_built', {
      satisfied: true,
      reason: 'prior review',
      checkedAt: 1,
    });

    const r = await applyRebaseVerdicts(dir, outcome, true);

    expect(r.satisfied).toBe(true);
    expect(r.kickedBack).toEqual([
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);

    const prdAudit = await readVerdict(dir, 'prd_audit');
    expect(prdAudit?.satisfied).toBe(false);
    expect(prdAudit?.kickback?.from).toBe('rebase');

    const archReview = await readVerdict(dir, 'architecture_review_as_built');
    expect(archReview?.satisfied).toBe(false);
    expect(archReview?.kickback?.from).toBe('rebase');
  });

  it('Task 6: featureSurface missing → falls back to the FULL fail-closed invalidation set (ADR-2026-07-20 amendment)', async () => {
    // No featureSurface on the outcome — classifyGateInvalidation cannot be
    // applied, so applyRebaseVerdicts must fall back to the fixed
    // invalidation set rather than guess.
    //
    // This assertion was amended by adr-2026-07-20-post-rebase-delta-aware-
    // invalidation.md (Task 14, conflict-check resolution): the ORIGINAL
    // Task 6 behavior left prd_audit/architecture_review_as_built untouched
    // by this fallback (byte-identical to pre-Task-6 behavior), but the ADR's
    // fail-closed invariant explicitly requires the opposite — "fall back to
    // today's invalidate-everything behavior... for every gate whose surface
    // the delta cannot be proven to miss" — which includes the judged audits.
    // An uncomputable F can't prove prd_audit's feature-runtime surface was
    // missed, so leaving it `done` would be an unsound preservation. Tasks
    // 10/11 hardened this fail-closed path; this test now asserts the
    // corrected (full) set.
    const outcome: RebaseOutcome = { kind: 'changed', changedCodePaths: ['src/a.ts'] };
    await writeVerdict(dir, 'prd_audit', { satisfied: true, reason: 'prior audit', checkedAt: 1 });

    const r = await applyRebaseVerdicts(dir, outcome, true);

    expect(r.kickedBack).toEqual([
      'build',
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);
    const prdAudit = await readVerdict(dir, 'prd_audit');
    expect(prdAudit?.satisfied).toBe(false);
    expect(prdAudit?.kickback?.from).toBe('rebase');
  });

  it('Task 13 (Property A): preservation never invents a passed gate — a never-run prd_audit stays pending, not flipped to done', async () => {
    // prd_audit was never run before the rebase (still 'pending' in
    // .pipeline task-status — no verdict file at all, the same state a
    // gate has before its first evaluation). The delta classifies prd_audit
    // as preserved (featureSrc is empty — only a foreign runtime file and a
    // feature test file changed, same fixture shape as the Task 6/8/9 tests
    // above).
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/foreign.ts', 'src/feature.test.ts'],
      featureSurface: ['src/feature.ts', 'src/feature.test.ts'],
    };

    // No verdict written for prd_audit beforehand — it has never run.
    const before = await readVerdict(dir, 'prd_audit');
    expect(before).toBeNull();

    const r = await applyRebaseVerdicts(dir, outcome, true);

    expect(r.satisfied).toBe(true);
    // A candidate preservation without an original PASS is revalidated.
    expect(r.kickedBack).toContain('prd_audit');

    // Revalidation records an unsatisfied rebase kickback; it never
    // manufactures a passing verdict.
    const after = await readVerdict(dir, 'prd_audit');
    expect(after?.satisfied).toBe(false);
    expect(after?.kickback?.from).toBe('rebase');
    expect(after?.satisfied).not.toBe(true);
  });

  it("Task 13 (Property B): build's pre-verify path is unaffected by delta classification — identical treatment across feature-runtime, foreign-runtime, and test-only deltas", async () => {
    // build is excluded from GATE_SURFACE/classifyGateInvalidation (confirmed
    // by grep — it is not a key in GATE_SURFACE). Its invalidation/re-verify
    // decision is driven solely by the ADR-2026-07-08 preVerify('build') pass,
    // never by the delta's feature/foreign/test-only classification. Assert
    // build's outcome (kicked back vs re-verified) is byte-identical across
    // three deltas that classify very differently for the judged gates.
    const preVerifyDone = async () => ({ done: true });
    const preVerifyNotDone = async () => ({ done: false, reason: 'no evidence' });

    const deltas: Array<{ label: string; outcome: RebaseOutcome }> = [
      {
        label: 'feature-runtime delta',
        outcome: {
          kind: 'changed',
          changedCodePaths: ['src/feature.ts'],
          featureSurface: ['src/feature.ts'],
        },
      },
      {
        label: 'foreign-runtime delta',
        outcome: {
          kind: 'changed',
          changedCodePaths: ['src/foreign.ts'],
          featureSurface: ['src/feature.ts'],
        },
      },
      {
        label: 'test-only delta',
        outcome: {
          kind: 'changed',
          changedCodePaths: ['src/feature.test.ts'],
          featureSurface: ['src/feature.ts', 'src/feature.test.ts'],
        },
      },
    ];

    for (const { outcome } of deltas) {
      // Case 1: preVerify('build') confirms evidence-intact → re-verified,
      // regardless of how the delta classifies for the judged gates.
      const dirA = await mkdtemp(join(tmpdir(), 'rebase-build-preverify-'));
      await mkdir(join(dirA, '.pipeline'), { recursive: true });
      try {
        const rA = await applyRebaseVerdicts(dirA, outcome, true, preVerifyDone);
        expect(rA.reverified).toEqual(['build', 'test_suite']);
        expect(rA.kickedBack).not.toContain('build');
        const buildA = await readVerdict(dirA, 'build');
        expect(buildA?.satisfied).toBe(true);
        expect(buildA?.reason).toBe('re-verified mechanically after file-changing rebase — evidence remains intact');
      } finally {
        await rm(dirA, { recursive: true, force: true });
      }

      // Case 2: a stale build pre-verification does not turn the selective
      // review transition into a positional BUILD replay. The conductor's
      // completed-BUILD recovery owner blocks this before application.
      const dirB = await mkdtemp(join(tmpdir(), 'rebase-build-preverify-'));
      await mkdir(join(dirB, '.pipeline'), { recursive: true });
      try {
        const rB = await applyRebaseVerdicts(dirB, outcome, true, preVerifyNotDone);
        expect(rB.kickedBack).not.toContain('build');
        expect(rB.reverified).toEqual([]);
        const buildB = await readVerdict(dirB, 'build');
        expect(buildB).toBeNull();
      } finally {
        await rm(dirB, { recursive: true, force: true });
      }
    }

    // Confirm classifyGateInvalidation itself never reads or emits `build` —
    // it is not a key in GATE_SURFACE (grep-confirmed statically), so
    // invalidated/preserved never contain it regardless of delta shape.
    for (const { outcome } of deltas) {
      if (outcome.kind !== 'changed' || !outcome.featureSurface) continue;
      const { invalidated, preserved } = classifyGateInvalidation(
        outcome.changedCodePaths,
        outcome.featureSurface,
        true,
      );
      expect(invalidated).not.toContain('build');
      expect(preserved).not.toContain('build');
    }
  });
});

describe('engine/rebase — emitRebaseEvent (FR-10)', () => {
  it('records a resolved base in conductor state without replacing it with a later null (Task 5)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-base-state-'));
    const statePath = join(root, 'conduct-state.json');
    const events = new ConductorEventEmitter();
    const perform = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'noop', baseSha: 'B-recorded' })
      .mockResolvedValueOnce({ kind: 'noop', baseSha: null });
    const state: ConductState = { manual_test: 'skipped' };
    try {
      await writeState(statePath, state);
      const conductor = new Conductor({
        stateFilePath: statePath,
        stepRunner: { run: async (): Promise<StepRunResult> => ({ success: true }) },
        events,
        projectRoot: root,
        daemon: true,
        performRebase: perform,
      });
      // The normal loop establishes this snapshot before calling the native
      // seam; seed it here because this focused test invokes that seam directly.
      (conductor as any).persistedStateSnapshot = { ...state };

      await (conductor as any).runRebaseStep(state);
      await (conductor as any).runRebaseStep(state);

      await expect(readState(statePath)).resolves.toMatchObject({
        ok: true,
        value: { rebase_base_sha: 'B-recorded' },
      });
      expect(state.rebase_base_sha).toBe('B-recorded');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('emits the resolved base for every rebase outcome that carries one (Task 5)', async () => {
    const events = new ConductorEventEmitter();
    const seen: Array<{ type: string; baseSha?: string | null }> = [];
    let conflictHalt: { step?: string } | undefined;
    for (const t of [
      'rebase_noop',
      'rebase_mergeable_skip',
      'rebase_changed',
      'rebase_conflict_halt',
      'rebase_untracked_quarantined',
    ] as const) {
      events.on(t, (e) => {
        seen.push('baseSha' in e ? { type: e.type, baseSha: e.baseSha } : { type: e.type });
        if (e.type === 'rebase_conflict_halt') conflictHalt = e;
      });
    }
    await emitRebaseEvent(events, { kind: 'noop', baseSha: 'B-current' });
    await emitRebaseEvent(events, {
      kind: 'mergeable_skip',
      baseRef: 'origin/main',
      baseSha: 'c6839018bf47',
      baseKind: 'remote',
    });
    await emitRebaseEvent(events, {
      kind: 'changed',
      changedCodePaths: ['src/a.ts'],
      baseSha: 'B-changed',
    });
    await emitRebaseEvent(events, { kind: 'noop', baseSha: null });
    await emitRebaseEvent(events, { kind: 'conflict_halt', conflicts: ['x'], reason: 'r' });
    expect(seen).toEqual([
      { type: 'rebase_noop', baseSha: 'B-current' },
      { type: 'rebase_mergeable_skip', baseSha: 'c6839018bf47' },
      { type: 'rebase_changed', baseSha: 'B-changed' },
      { type: 'rebase_noop', baseSha: null },
      { type: 'rebase_conflict_halt' },
    ]);
    expect(conflictHalt).toMatchObject({ step: 'rebase' });
  });

  it('reports a quarantine before its healed outcome', async () => {
    const events = new ConductorEventEmitter();
    const seen: Array<{ type: string; paths?: string[]; directory?: string }> = [];
    for (const type of ['rebase_untracked_quarantined', 'rebase_changed', 'rebase_conflict_halt'] as const) {
      events.on(type, (event) => {
        seen.push(
          event.type === 'rebase_untracked_quarantined'
            ? { type: event.type, paths: event.paths, directory: event.directory }
            : { type: event.type },
        );
      });
    }
    const quarantine = {
      paths: ['generated.txt', 'nested/generated.json'],
      directory: '.pipeline/rebase-untracked-quarantine',
    };

    await emitRebaseEvent(events, {
      kind: 'changed',
      changedCodePaths: ['generated.txt', 'nested/generated.json'],
      quarantine,
    });
    await emitRebaseEvent(events, {
      kind: 'conflict_halt',
      conflicts: [],
      reason: 'still refused',
      startFailure: true,
      quarantine,
    });

    expect(seen).toEqual([
      { type: 'rebase_untracked_quarantined', ...quarantine },
      { type: 'rebase_changed' },
      { type: 'rebase_untracked_quarantined', ...quarantine },
      { type: 'rebase_conflict_halt' },
    ]);
  });

  it('best-effort: emission failure does not throw', async () => {
    const events = new ConductorEventEmitter();
    const orig = events.emit.bind(events);
    events.emit = vi.fn(async () => {
      void orig;
      throw new Error('bus down');
    });
    await expect(emitRebaseEvent(events, { kind: 'noop' })).resolves.toBeUndefined();
  });
});

describe('engine/rebase — rebase_gate_reverified event', () => {
  it('accepts rebase_gate_reverified event with step, skippedDispatch, and optional reason', async () => {
    const events = new ConductorEventEmitter();
    const seen: Array<{
      type: string;
      step?: string;
      skippedDispatch?: boolean;
      reason?: string;
    }> = [];

    events.on('rebase_gate_reverified', (e) => {
      if (e.type !== 'rebase_gate_reverified') return;
      seen.push({
        type: e.type,
        step: e.step,
        skippedDispatch: e.skippedDispatch,
        reason: e.reason,
      });
    });

    await events.emit({
      type: 'rebase_gate_reverified',
      step: 'build',
      skippedDispatch: false,
    });

    await events.emit({
      type: 'rebase_gate_reverified',
      step: 'manual_test',
      skippedDispatch: true,
      reason: 'gate already satisfied',
    });

    expect(seen).toHaveLength(2);
    expect(seen[0]).toEqual({
      type: 'rebase_gate_reverified',
      step: 'build',
      skippedDispatch: false,
      reason: undefined,
    });
    expect(seen[1]).toEqual({
      type: 'rebase_gate_reverified',
      step: 'manual_test',
      skippedDispatch: true,
      reason: 'gate already satisfied',
    });
  });
});

// Task 13's "Evidence bar not lowered — corroboration + forged negatives"
// describe block was removed (Task 17/#773): per-task evidence path
// corroboration and the forged-row H6/H7 sidecar check it exercised were
// both deleted from checkStepCompletion's build predicate (dc2dacc0,
// 98103bab) — per-task evidence is now non-gating telemetry.

// ── Task 14 (RED): performRebase invokes translateAfterRebase on `changed` ──
//
// Story 6/9 (#535, ADR adr-2026-07-12-rebase-evidence-stamp-translation): once
// Task 15 wires it, a clean rebase that changes code paths must invoke a
// deterministic `translateAfterRebase(git, projectRoot, onto, origHead, head)`
// step so sha-anchored evidence citations survive the engine's own rebase.
// `performRebase` accepts the capability via an optional 4th `opts` argument
// (mirroring the existing `resolveRebaseConflict`-style optional-capability DI
// used elsewhere in this module) — today `performRebase(git, projectRoot,
// localBase)` takes no such argument, so it is silently ignored and these
// "invoked on changed" assertions are genuinely RED. The "not invoked"
// assertions are forward-looking regression guards for the no-op/absent case
// and may already trivially pass.
describe('engine/rebase — performRebase translateAfterRebase capability (Task 14, real git)', () => {
  let repo: string;
  const g = (args: string[]) => execa('git', args, { cwd: repo });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-xlate-di-'));
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    await g(['config', 'user.email', 't@t.com']);
    await g(['config', 'user.name', 'T']);
    await g(['config', 'commit.gpgsign', 'false']);
    await writeFile(join(repo, 'base.ts'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('invokes an injected translateAfterRebase(git, projectRoot, onto, origHead, head) after a `changed` clean rebase', async () => {
    const { performRebase, makeGitRunner } = await import('../../src/engine/rebase.js');

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'a1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: a1']);
    // The real pre-rebase tip (what git's own ORIG_HEAD resolves to once the
    // rebase below runs) — captured AFTER the feature commit, not before it,
    // so buildRewriteMap's `rev-list onto..origHead` sees the actual feature
    // commit range.
    const origHead = (await g(['rev-parse', 'HEAD'])).stdout.trim();

    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'unrelated.ts'), 'main1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: unrelated advance']);
    const onto = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    await g(['checkout', '-q', 'feat']);

    const translateAfterRebase = vi.fn().mockResolvedValue(undefined);
    const git = makeGitRunner(repo);
    const outcome = await (
      performRebase as unknown as (
        git: GitRunner,
        projectRoot: string,
        localBase: string,
        opts?: { translateAfterRebase?: typeof translateAfterRebase },
      ) => Promise<RebaseOutcome>
    )(git, repo, 'main', { translateAfterRebase });

    expect(outcome.kind).toBe('changed');
    const newHead = (await g(['rev-parse', 'HEAD'])).stdout.trim();

    expect(translateAfterRebase).toHaveBeenCalledTimes(1);
    expect(translateAfterRebase).toHaveBeenCalledWith(git, repo, onto, origHead, newHead);
  }, 20000);

  it('rotates the seal only after post-rebase translation succeeds', async () => {
    const { performRebase, makeGitRunner } = await import('../../src/engine/rebase.js');
    const { translateAfterRebase: realTranslateAfterRebase } = await import('../../src/engine/rebase-translate.js');

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'a1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: a1']);
    const baselineCommit = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    await createProtectedArtifactSeal({ projectRoot: repo, baselineCommit });
    const sealPath = join(repo, '.pipeline/protected-artifact-seal.json');
    const originalSeal = await readFile(sealPath, 'utf8');
    const originalSealValue = JSON.parse(originalSeal) as {
      baselineCommit: string;
      rebaselines: unknown[];
    };

    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'unrelated.ts'), 'main1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: unrelated advance']);
    await g(['checkout', '-q', 'feat']);

    let sealObservedByTranslation: string | undefined;
    const translateAfterRebase = vi.fn(async (...args: Parameters<typeof realTranslateAfterRebase>) => {
      sealObservedByTranslation = await readFile(sealPath, 'utf8');
      await realTranslateAfterRebase(...args);
    });

    await performRebase(makeGitRunner(repo), repo, 'main', {
      translateAfterRebase: (runner, root, onto, origHead, head, flatten) =>
        translateAfterRebase(runner, root, onto, origHead, head, undefined, undefined, flatten),
    });
    const newHead = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    const finalSeal = JSON.parse(await readFile(sealPath, 'utf8')) as {
      baselineCommit: string;
      rebaselines: Array<{
        fromCommit: string;
        toCommit: string;
        trigger: string;
        paths: string[];
      }>;
    };

    expect({
      observedDuringTranslation: {
        bytes: sealObservedByTranslation,
        baselineCommit: sealObservedByTranslation
          ? (JSON.parse(sealObservedByTranslation) as { baselineCommit: string }).baselineCommit
          : undefined,
      },
      afterPerform: {
        baselineCommit: finalSeal.baselineCommit,
        rebaseline: finalSeal.rebaselines.at(-1),
      },
    }).toEqual({
      observedDuringTranslation: {
        bytes: originalSeal,
        baselineCommit: originalSealValue.baselineCommit,
      },
      afterPerform: {
        baselineCommit: newHead,
        rebaseline: {
          fromCommit: baselineCommit,
          toCommit: newHead,
          trigger: expect.any(String),
          paths: [],
        },
      },
    });
  }, 20000);

  it('does NOT invoke translateAfterRebase on a `noop` outcome (branch already current)', async () => {
    const { performRebase, makeGitRunner } = await import('../../src/engine/rebase.js');

    await g(['checkout', '-q', '-b', 'feat']);
    const translateAfterRebase = vi.fn().mockResolvedValue(undefined);
    const git = makeGitRunner(repo);
    const outcome = await (
      performRebase as unknown as (
        git: GitRunner,
        projectRoot: string,
        localBase: string,
        opts?: { translateAfterRebase?: typeof translateAfterRebase },
      ) => Promise<RebaseOutcome>
    )(git, repo, 'main', { translateAfterRebase });

    expect(outcome.kind).toBe('noop');
    expect(translateAfterRebase).not.toHaveBeenCalled();
  }, 20000);

  it('does NOT invoke translateAfterRebase, and behaves byte-identically to today, when the capability is absent from a `changed` rebase', async () => {
    const { performRebase, makeGitRunner } = await import('../../src/engine/rebase.js');

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'a1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: a1']);
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'unrelated.ts'), 'main1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: unrelated advance']);
    await g(['checkout', '-q', 'feat']);

    const git = makeGitRunner(repo);
    // No 4th argument — today's exact call shape.
    const outcome = await performRebase(git, repo, 'main');

    expect(outcome.kind).toBe('changed');
    // Backward-compat guard: nothing about the outcome changes when the
    // capability is never supplied.
    if (outcome.kind === 'changed') {
      expect(outcome.changedCodePaths.length).toBeGreaterThan(0);
      expect(outcome.replay).toMatchObject({
        preRebaseHead: expect.stringMatching(/^[0-9a-f]{40}$/),
        mergeBase: expect.stringMatching(/^[0-9a-f]{40}$/),
        target: expect.stringMatching(/^[0-9a-f]{40}$/),
        completedHead: expect.stringMatching(/^[0-9a-f]{40}$/),
      });
    }
  }, 20000);

  it('Task 2: retains the complete unfiltered delta on a changed outcome while keeping changedCodePaths filtered', async () => {
    const { performRebase, makeGitRunner } = await import('../../src/engine/rebase.js');

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'feature.ts'), 'feature\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: feature']);
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'unrelated.ts'), 'source advance\n');
    await mkdir(join(repo, '.docs'), { recursive: true });
    await writeFile(join(repo, '.docs', 'base-note.md'), 'excluded advance\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: mixed advance']);
    await g(['checkout', '-q', 'feat']);

    const outcome = await performRebase(makeGitRunner(repo), repo, 'main');

    expect(outcome).toMatchObject({
      kind: 'changed',
      changedCodePaths: ['unrelated.ts'],
      allChangedPaths: ['.docs/base-note.md', 'unrelated.ts'],
    });
  }, 20000);

  it('Task 5: carries the feature claimed surface F (changedPathsBetween(mergeBase, preTree)) on the `changed` outcome', async () => {
    const { performRebase, makeGitRunner, changedPathsBetween } = await import('../../src/engine/rebase.js');

    await g(['checkout', '-q', '-b', 'feat']);
    const mergeBase = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    await writeFile(join(repo, 'a.ts'), 'a1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: a1']);
    const preTree = (await g(['rev-parse', 'HEAD'])).stdout.trim();

    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'unrelated.ts'), 'main1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: unrelated advance']);
    await g(['checkout', '-q', 'feat']);

    const git = makeGitRunner(repo);
    const expectedFeatureSurface = await changedPathsBetween(git, mergeBase, preTree);
    const outcome = await performRebase(git, repo, 'main');

    expect(outcome.kind).toBe('changed');
    if (outcome.kind === 'changed') {
      expect(outcome.featureSurface).toEqual(expectedFeatureSurface);
      expect(outcome.featureSurface).toContain('a.ts');
    }
  }, 20000);

  // Story 9 (amended, FR-9 remediation): translation is independent of the
  // reclassification heuristic. A clean rebase rewrites replayed commit shas,
  // so it must translate sha-anchored evidence (#535).
  it('invokes translateAfterRebase when a clean rebase moves HEAD for a root markdown base advance, with no residue on a pure replay', async () => {
    const { performRebase, makeGitRunner } = await import('../../src/engine/rebase.js');
    const { translateAfterRebase: realTranslate } = await import('../../src/engine/rebase-translate.js');

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'a1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: a1']);
    const origHead = (await g(['rev-parse', 'HEAD'])).stdout.trim();

    // The root markdown base advance is runtime source. The replay gives the
    // feature commit a new parent and therefore a new sha.
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'docs-note.md'), 'docs only\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'docs: base advance']);
    const onto = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    await g(['checkout', '-q', 'feat']);

    // Seed the sha-anchored .pipeline stores with the PRE-rebase sha (kept
    // untracked, and seeded only now — after the base advance — so `git add .`
    // on main can't sweep them into the docs commit), so the "stores
    // translated" half of the amended Story 9 is asserted for real — not just
    // the rewrite map's existence.
    await mkdir(join(repo, '.pipeline'), { recursive: true });
    await writeFile(
      join(repo, '.pipeline/task-status.json'),
      JSON.stringify({
        tasks: [{ id: 'T1', name: 'seeded', status: 'completed', commit: origHead }],
      }),
    );
    await writeFile(
      join(repo, '.pipeline/task-evidence.json'),
      JSON.stringify({
        evidenceStamps: {
          T1: { sha: origHead, form: 'commit', citedShas: [origHead] },
        },
      }),
    );

    // Delegate to the REAL translation (with an emitter, so residue — if any —
    // would actually be written) to prove the pure-replay case leaves none.
    const events = new ConductorEventEmitter();
    const translateAfterRebase = vi.fn((gr: GitRunner, root: string, o: string, oh: string, h: string) =>
      realTranslate(gr, root, o, oh, h, events),
    );
    const git = makeGitRunner(repo);
    const outcome = await performRebase(git, repo, 'main', { translateAfterRebase });

    expect(outcome.kind).toBe('changed');
    // …but the rebase genuinely moved HEAD (shas rewritten)…
    const newHead = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    expect(newHead).not.toBe(origHead);
    // …so translation MUST still run, with the real pre/post HEADs.
    expect(translateAfterRebase).toHaveBeenCalledTimes(1);
    expect(translateAfterRebase).toHaveBeenCalledWith(git, repo, onto, origHead, newHead);

    // Pure replay: patch-ids match, the map covers the replayed commit…
    const rewrites = JSON.parse(await readFile(join(repo, '.pipeline/rebase-rewrites.json'), 'utf-8')) as Record<
      string,
      string
    >;
    expect(rewrites[origHead]).toBe(newHead);

    // The sha-anchored stores are TRANSLATED, not just mapped: every seeded
    // pre-rebase citation now points at the post-rebase sha.
    const status = JSON.parse(await readFile(join(repo, '.pipeline/task-status.json'), 'utf-8')) as {
      tasks: Array<{ id: string; commit?: string }>;
    };
    expect(status.tasks[0].commit).toBe(newHead);
    const evidence = JSON.parse(await readFile(join(repo, '.pipeline/task-evidence.json'), 'utf-8')) as {
      evidenceStamps: Record<string, { sha?: string; citedShas?: string[] }>;
    };
    expect(evidence.evidenceStamps.T1.sha).toBe(newHead);
    expect(evidence.evidenceStamps.T1.citedShas).toEqual([newHead]);

    // …and NO residue is written.
    await expect(access(join(repo, '.pipeline/rebase-residue.json'))).rejects.toThrow();
  }, 20000);

  it('classifies the same clean replay as changed when docs-note.md is root runtime source', async () => {
    const { performRebase, makeGitRunner } = await import('../../src/engine/rebase.js');
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'a1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: a1']);
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'docs-note.md'), 'root markdown source\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: root markdown advance']);
    await g(['checkout', '-q', 'feat']);

    const outcome = await performRebase(makeGitRunner(repo), repo, 'main');

    expect(outcome).toMatchObject({
      kind: 'changed',
      changedCodePaths: ['docs-note.md'],
      allChangedPaths: ['docs-note.md'],
    });
  }, 20000);

  it('proves the complete-versus-runtime delta split, then keeps the established gate set for a mixed source/test/docs rebase', async () => {
    const { performRebase, makeGitRunner } = await import('../../src/engine/rebase.js');
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'base.ts'), 'base\nfeature-owned append\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: source']);
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'base.ts'), 'base advance\nbase\n');
    await writeFile(join(repo, 'base.test.ts'), 'test advance\n');
    await mkdir(join(repo, 'docs'), { recursive: true });
    await writeFile(join(repo, 'docs/note.md'), 'excluded\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: mixed advance']);
    await g(['checkout', '-q', 'feat']);

    const outcome = await performRebase(makeGitRunner(repo), repo, 'main');

    expect(outcome).toMatchObject({
      kind: 'changed',
      changedCodePaths: ['base.test.ts', 'base.ts'],
      allChangedPaths: ['base.test.ts', 'base.ts', 'docs/note.md'],
    });
    if (outcome.kind === 'changed' && outcome.featureSurface) {
      expect(classifyGateInvalidation(outcome.changedCodePaths, outcome.featureSurface, true)).toEqual({
        // Overlapping feature runtime reopens build_review but not the
        // document-bound gates.
        invalidated: ['build_review', 'test_suite', 'manual_test'],
        preserved: ['prd_audit', 'architecture_review_as_built'],
      });
    }
  }, 20000);
});

describe('engine/rebase — Task 10: fail-closed on uncomputable F (real git)', () => {
  let repo: string;
  const g = (args: string[]) => execa('git', args, { cwd: repo });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-f10-'));
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    await g(['config', 'user.email', 't@t.com']);
    await g(['config', 'user.name', 'T']);
    await g(['config', 'commit.gpgsign', 'false']);
    await writeFile(join(repo, 'base.ts'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('mergeBase unavailable (merge-base fails but leaks a bogus ref) → featureSurface undefined, fixed-set fallback applied', async () => {
    const { performRebase, makeGitRunner, applyRebaseVerdicts } = await import('../../src/engine/rebase.js');

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'a1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: a1']);
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'unrelated.ts'), 'main1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: unrelated advance']);
    await g(['checkout', '-q', 'feat']);

    const real = makeGitRunner(repo);
    // Simulate a genuinely uncomputable mergeBase: the underlying `git
    // merge-base` call fails (no common ancestor / shallow clone) but still
    // leaks a non-empty, bogus ref on stdout — the case NOT already covered
    // by the existing `mergeBase || undefined` empty-string check.
    const git: GitRunner = async (args, opts) => {
      if (args[0] === 'merge-base') {
        return {
          exitCode: 1,
          stdout: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n',
          stderr: 'fatal: no merge base',
        };
      }
      return real(args, opts);
    };

    const outcome = await performRebase(git, repo, 'main');

    expect(outcome.kind).toBe('changed');
    if (outcome.kind === 'changed') {
      // Never [] — that would falsely mean "feature touched nothing" and
      // trigger unsound preservation.
      expect(outcome.featureSurface).toBeUndefined();
    }

    const pdir = await mkdtemp(join(tmpdir(), 'rebase-verdict-f10a-'));
    await mkdir(join(pdir, '.pipeline'), { recursive: true });
    const r = await applyRebaseVerdicts(pdir, outcome, true);
    // Fail-closed set (ADR-2026-07-20 amendment): includes the judged
    // audits, not just the pre-#655 fixed four.
    expect(r.kickedBack).toEqual([
      'build',
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);
    await rm(pdir, { recursive: true, force: true });
  }, 20000);

  it('F diff (mergeBase..preTree) throws → featureSurface undefined, performRebase does not throw/reject', async () => {
    const { performRebase, makeGitRunner, applyRebaseVerdicts } = await import('../../src/engine/rebase.js');

    await g(['checkout', '-q', '-b', 'feat']);
    const mergeBase = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    await writeFile(join(repo, 'a.ts'), 'a1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: a1']);
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'unrelated.ts'), 'main1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: unrelated advance']);
    await g(['checkout', '-q', 'feat']);

    const real = makeGitRunner(repo);
    // Only the F diff call (the one addressed by mergeBase) throws — the D
    // diff call (preTree..HEAD) and everything else runs for real.
    const git: GitRunner = async (args, opts) => {
      if (args[0] === 'diff' && args.includes(mergeBase)) {
        throw new Error('simulated git crash computing F');
      }
      return real(args, opts);
    };

    let outcome: RebaseOutcome | undefined;
    await expect(
      (async () => {
        outcome = await performRebase(git, repo, 'main');
      })(),
    ).resolves.not.toThrow();

    expect(outcome?.kind).toBe('changed');
    if (outcome?.kind === 'changed') {
      expect(outcome.featureSurface).toBeUndefined();
    }

    const pdir = await mkdtemp(join(tmpdir(), 'rebase-verdict-f10b-'));
    await mkdir(join(pdir, '.pipeline'), { recursive: true });
    const r = await applyRebaseVerdicts(pdir, outcome as RebaseOutcome, true);
    // Fail-closed set (ADR-2026-07-20 amendment): includes the judged
    // audits, not just the pre-#655 fixed four.
    expect(r.kickedBack).toEqual([
      'build',
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);
    await rm(pdir, { recursive: true, force: true });
  }, 20000);
});

describe('engine/rebase — Task 11: fail-closed on uncomputable D (real git)', () => {
  let repo: string;
  const g = (args: string[]) => execa('git', args, { cwd: repo });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-d11-'));
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    await g(['config', 'user.email', 't@t.com']);
    await g(['config', 'user.name', 'T']);
    await g(['config', 'commit.gpgsign', 'false']);
    await writeFile(join(repo, 'base.ts'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('D diff (preTree..HEAD) throws → performRebase does not throw/reject, fixed-set fallback applied', async () => {
    const { performRebase, makeGitRunner, applyRebaseVerdicts } = await import('../../src/engine/rebase.js');

    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'a.ts'), 'a1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'feat: a1']);
    const preTree = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'unrelated.ts'), 'main1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'main: unrelated advance']);
    await g(['checkout', '-q', 'feat']);

    const real = makeGitRunner(repo);
    // Only the D diff call (the one addressed by preTree..HEAD) throws —
    // everything else (mergeBase, F diff, rebase itself) runs for real.
    const git: GitRunner = async (args, opts) => {
      if (args[0] === 'diff' && args.includes(preTree) && args.includes('HEAD')) {
        throw new Error('simulated git crash computing D');
      }
      return real(args, opts);
    };

    let outcome: RebaseOutcome | undefined;
    await expect(
      (async () => {
        outcome = await performRebase(git, repo, 'main');
      })(),
    ).resolves.not.toThrow();

    // Uncomputable D must not be silently treated as "no code/test paths
    // changed" (would falsely noop) or as a delta-aware-eligible outcome —
    // it must force fallback to the fixed invalidation set, exactly like
    // an uncomputable F.
    expect(outcome?.kind).toBe('changed');
    if (outcome?.kind === 'changed') {
      expect(outcome.allChangedPaths).toBeUndefined();
      expect(outcome.featureSurface).toBeUndefined();
    }

    // Contrast: the SAME rebase with a computable D carries the unfiltered
    // delta — proving the undefined above is the fail-closed withholding of
    // an otherwise-populated field, not a field that never exists.
    await g(['reset', '-q', '--hard', preTree]);
    const computable = await performRebase(real, repo, 'main');
    expect(computable.kind).toBe('changed');
    if (computable.kind === 'changed') {
      expect(computable.allChangedPaths).toEqual(['unrelated.ts']);
    }

    const pdir = await mkdtemp(join(tmpdir(), 'rebase-verdict-d11-'));
    await mkdir(join(pdir, '.pipeline'), { recursive: true });
    const r = await applyRebaseVerdicts(pdir, outcome as RebaseOutcome, true);
    // Fail-closed set (ADR-2026-07-20 amendment): includes the judged
    // audits, not just the pre-#655 fixed four.
    expect(r.kickedBack).toEqual([
      'build',
      'build_review',
      'test_suite',
      'manual_test',
      'prd_audit',
      'architecture_review_as_built',
    ]);
    await rm(pdir, { recursive: true, force: true });
  }, 20000);
});

describe('performRebase protected-artifact self-amendment (#1379, real git)', () => {
  // #1047 lets a feature amend its OWN protected DECIDE artifact: the seal
  // records it for build_review to judge rather than halting. That tolerance is
  // guarded on `featureDesc`, so a caller that omits it silently disables the
  // behavior and reports the feature's own plan as a foreign mutation. The
  // rebase pre-flight was such a caller.
  const setupAmendedFeatureRepo = async (
    slug: string,
    opts?: { stateFeatureDesc?: string },
  ): Promise<{ repo: string; g: (args: string[]) => Promise<{ stdout: string }> }> => {
    const repo = await mkdtemp(join(tmpdir(), 'rebase-self-amend-'));
    const g = (args: string[]) => execa('git', args, { cwd: repo });
    await g(['init', '-q', '-b', 'main']);
    await g(['config', 'user.email', 't@e']);
    await g(['config', 'user.name', 'T']);
    await g(['config', 'commit.gpgsign', 'false']);
    await mkdir(join(repo, '.docs', 'plans'), { recursive: true });
    await writeFile(join(repo, '.docs', 'plans', `${slug}.md`), '# Plan\n\nTask 1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    await g(['checkout', '-q', '-b', 'feature']);
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'base-only.txt'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'base advance']);
    await g(['checkout', '-q', 'feature']);

    await createProtectedArtifactSeal({
      projectRoot: repo,
      baselineCommit: (await g(['rev-parse', 'HEAD'])).stdout.trim(),
    });

    await writeFile(
      join(repo, '.pipeline', 'conduct-state.json'),
      `${JSON.stringify({ feature_desc: opts?.stateFeatureDesc ?? slug }, null, 2)}\n`,
    );

    // The feature amends its own plan and commits it — exactly the shape the
    // build produced in the observed incident.
    await writeFile(join(repo, '.docs', 'plans', `${slug}.md`), '# Plan\n\nTask 1 (amended)\n');
    await g(['add', '.docs']);
    await g(['commit', '-q', '-m', 'spec: amend own plan']);

    return { repo, g };
  };

  it('rebases a feature that amended its own plan instead of rejecting it as a foreign mutation', async () => {
    const { repo, g } = await setupAmendedFeatureRepo('my-feature');
    try {
      const git = makeGitRunner(repo);
      const outcome = await performRebase(git, repo, 'main');

      expect(outcome.kind).not.toBe('conflict_halt');
      // The rebase actually moved HEAD onto the advanced base.
      const baseSha = (await g(['rev-parse', 'main'])).stdout.trim();
      const ancestry = await execa('git', ['merge-base', '--is-ancestor', baseSha, 'HEAD'], {
        cwd: repo,
        reject: false,
      });
      expect(ancestry.exitCode).toBe(0);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  }, 20000);

  it('still rejects an amendment to a protected artifact belonging to a different feature', async () => {
    const { repo } = await setupAmendedFeatureRepo('my-feature', {
      stateFeatureDesc: 'a-completely-different-feature',
    });
    try {
      const git = makeGitRunner(repo);
      await expect(performRebase(git, repo, 'main')).rejects.toThrow(
        /Protected artifact changed: \.docs\/plans\/my-feature\.md/,
      );
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  }, 20000);
});

// ── Resolved rebase classifies by its true tree delta (preTree..HEAD) ────────
//
// Observed on projects-cannot-add (2026-09-21): main had advanced by one
// unrelated template file, yet the conflict-resolved path reported the whole
// `onto..HEAD` feature diff (110 paths) as the rebase delta and re-opened
// every gate. The clean path (`classifyClean`) already classifies the true
// delta `preTree..HEAD` and carries `featureSurface` so invalidation can be
// delta-aware; the resolved path must produce the same outcome shape.
describe('resolveRebaseConflicts — delta classification matches the clean path', () => {
  let repo: string;
  const g = (args: string[]) => execa('git', args, { cwd: repo });
  const gc = (args: string[]) => execa('git', ['-c', 'core.editor=true', ...args], { cwd: repo });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-resolved-delta-'));
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    await g(['config', 'user.email', 't@t.com']);
    await g(['config', 'user.name', 'T']);
    await writeFile(join(repo, 'shared.ts'), 'base\n');
    await mkdir(join(repo, 'docs'));
    await writeFile(join(repo, 'docs', 'template.md'), 'template v1\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);

    // A feature with MANY commits touching many code files, one of which
    // (shared.ts) will conflict with main.
    await g(['checkout', '-q', '-b', 'feat']);
    for (let i = 0; i < 6; i++) {
      await writeFile(join(repo, `feature-${i}.ts`), `export const f${i} = ${i};\n`);
      await g(['add', '.']);
      await g(['commit', '-q', '-m', `feat: add feature-${i}`]);
    }
    await writeFile(join(repo, 'shared.ts'), 'feature\n');
    await g(['commit', '-q', '-am', 'feat: change shared']);

    // main advances by ONE unrelated file plus the conflicting edit.
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'docs', 'template.md'), 'template v2\n');
    await g(['commit', '-q', '-am', 'main: bump template']);
    await writeFile(join(repo, 'shared.ts'), 'mainchange\n');
    await g(['commit', '-q', '-am', 'main: change shared']);

    await g(['checkout', '-q', 'feat']);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  async function intoConflict(): Promise<{ git: GitRunner; conflict: RebaseOutcome }> {
    const git = makeGitRunner(repo);
    const conflict = await performRebase(git, repo, 'main');
    expect(conflict.kind).toBe('conflict_halt');
    return { git, conflict };
  }

  it('reports only the true preTree..HEAD delta and sets featureSurface, not the whole feature', async () => {
    const { resolveRebaseConflicts } = await import('../../src/engine/rebase.js');
    const { git, conflict } = await intoConflict();
    const resolver = async () => {
      // Resolve the one conflict; no other feature file is touched.
      await writeFile(join(repo, 'shared.ts'), 'merged\n');
      await g(['add', 'shared.ts']);
      await gc(['rebase', '--continue']);
      return { resolved: true as const };
    };

    const outcome = await resolveRebaseConflicts(git, repo, conflict, resolver, 1);

    expect(outcome.kind).toBe('changed');
    if (outcome.kind !== 'changed') return;
    // The tree delta from the pre-rebase feature tip: main's template bump
    // and the resolved shared.ts. NOT feature-0..5.
    expect(outcome.allChangedPaths).toEqual(['docs/template.md', 'shared.ts']);
    expect(outcome.changedCodePaths).toEqual(['shared.ts']);
    expect(outcome.changedCodePaths).not.toContain('feature-0.ts');
    // The feature's own claimed surface (mergeBase..preTree) must be carried
    // so gate invalidation can be delta-aware instead of invalidate-all.
    expect(outcome.featureSurface).toBeDefined();
    expect(outcome.featureSurface).toEqual(expect.arrayContaining(['feature-0.ts', 'feature-5.ts', 'shared.ts']));
    expect(outcome.featureSurface).not.toContain('docs/template.md');
  });

  it('includes a feature file that the resolution itself changed in the delta', async () => {
    const { resolveRebaseConflicts } = await import('../../src/engine/rebase.js');
    const { git, conflict } = await intoConflict();
    const resolver = async () => {
      // The resolution rewrites shared.ts AND touches an unrelated feature file.
      await writeFile(join(repo, 'shared.ts'), 'merged\n');
      await writeFile(join(repo, 'feature-3.ts'), 'export const f3 = 33;\n');
      await g(['add', 'shared.ts', 'feature-3.ts']);
      await gc(['rebase', '--continue']);
      return { resolved: true as const };
    };

    const outcome = await resolveRebaseConflicts(git, repo, conflict, resolver, 1);

    expect(outcome.kind).toBe('changed');
    if (outcome.kind !== 'changed') return;
    expect(outcome.changedCodePaths).toEqual(['feature-3.ts', 'shared.ts']);
    expect(outcome.allChangedPaths).toEqual(['docs/template.md', 'feature-3.ts', 'shared.ts']);
    expect(outcome.featureSurface).toBeDefined();
  });
});

describe('engine/rebase — resolveReviewInputs decision scoping', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'review-inputs-'));
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await mkdir(join(root, '.docs', 'plans'), { recursive: true });
    await mkdir(join(root, '.docs', 'decisions'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'conduct-state.json'), JSON.stringify({ feature_desc: 'active' }));
    await writeFile(
      join(root, '.docs', 'plans', 'active.md'),
      '# plan\n\nBound by `.docs/decisions/adr-2026-01-01-cited.md` and adr-2026-01-02-bare.\n',
    );
    await writeFile(join(root, '.docs', 'decisions', 'adr-2026-01-01-cited.md'), 'cited\n');
    await writeFile(join(root, '.docs', 'decisions', 'adr-2026-01-03-upstream.md'), 'upstream\n');
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('binds only decision records the feature cites, never every ADR in the checkout', async () => {
    const { resolveReviewInputs } = await import('../../src/engine/rebase.js');
    const inputs = await resolveReviewInputs(root, ['.docs/decisions/adr-2026-01-03-upstream.md']);

    expect(inputs).toContain('.docs/plans/active.md');
    expect(inputs).toContain('.docs/decisions/adr-2026-01-01-cited.md');
    expect(inputs).toContain('.docs/decisions/adr-2026-01-02-bare.md');
    expect(inputs).not.toContain('.docs/decisions/adr-2026-01-03-upstream.md');
    expect(
      classifyGateInvalidation(['.docs/decisions/adr-2026-01-03-upstream.md'], [], true, inputs).invalidated,
    ).toEqual([]);
    expect(
      classifyGateInvalidation(['.docs/decisions/adr-2026-01-01-cited.md'], [], true, inputs).invalidated.sort(),
    ).toEqual(['architecture_review_as_built']);
  });

  it('Task 13: treats a plan-cited ADR as a review rebase input', async () => {
    const { resolveReviewInputs } = await import('../../src/engine/rebase.js');
    const citedAdr = '.docs/decisions/adr-2026-01-01-cited.md';

    const inputs = await resolveReviewInputs(root, [citedAdr]);
    const invalidation = classifyGateInvalidation([citedAdr], [], true, inputs);

    expect(inputs).toContain(citedAdr);
    expect(invalidation.invalidated).toEqual(['architecture_review_as_built']);
  });
});
