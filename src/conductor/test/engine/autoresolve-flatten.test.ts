// Covers: task:4, task:11, task:12
import { execFile as execFileCallback } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import { resolveConflictingPr } from '../../src/engine/autoresolve.js';
import { PASSING_SUITE, buildPrFixture, settleAndContinue } from './autoresolve-pr-fixture.js';

const execFile = promisify(execFileCallback);

describe('resolveConflictingPr flattened replay (Tasks 11–12)', () => {
  it('replays a merge-bearing PR through the shared flattened primitive and emits one audit', async () => {
    const fx = await buildPrFixture({
      initial: { 'base.txt': 'base\n' },
      feature: [{ subject: 'feat: first-parent work', files: { 'feature.ts': 'feature\n' } }],
      main: { 'upstream.txt': 'upstream\n' },
    });
    try {
      const git = (args: string[]) => execFile('git', args, { cwd: fx.repo });
      await git(['checkout', '-q', 'feature']);
      await git(['branch', 'side']);
      await git(['checkout', '-q', 'side']);
      await writeFile(join(fx.repo, 'side.ts'), 'side-only\n');
      await git(['add', 'side.ts']);
      await git(['commit', '-qm', 'side lineage subject']);
      await git(['checkout', '-q', 'feature']);
      await git(['merge', '--no-ff', '-m', 'PR flattened merge subject', 'side']);
      await git(['push', '-q', 'origin', 'feature']);
      const pushesBeforeResolve = await fx.pushes();

      const outcome = await resolveConflictingPr(
        { prUrl: fx.prUrl, slug: 'feature', repoCwd: fx.repo },
        'feature',
        { enabled: true, suiteCommand: 'npm test', cooldownMinutes: 0, attemptCap: 1 },
        {
          ...fx.deps,
          runSuite: PASSING_SUITE,
          resolver: async () => ({ resolved: false, reason: 'not reached' }),
          log: fx.log,
          events: fx.events,
        },
      );
      expect(outcome).toEqual({ kind: 'refreshed' });
      expect(await fx.pushes()).toBe(pushesBeforeResolve + 1);
      expect(fx.emitted.filter((event) => event.type === 'rebase_merge_audit')).toHaveLength(1);
    } finally {
      await fx.cleanup();
    }
  });

  it('keeps merge-free PR replay behavior and emits no flattened audit', async () => {
    const fx = await buildPrFixture({
      initial: { 'a.ts': 'base\n' },
      feature: [{ subject: 'feat: merge-free', files: { 'b.ts': 'feature\n' } }],
      main: { 'a.ts': 'upstream\n' },
    });
    try {
      const outcome = await resolveConflictingPr(
        { prUrl: fx.prUrl, slug: 'feature', repoCwd: fx.repo },
        'feature',
        { enabled: true, suiteCommand: 'npm test', cooldownMinutes: 0, attemptCap: 1 },
        {
          ...fx.deps,
          runSuite: PASSING_SUITE,
          resolver: async () => ({ resolved: false, reason: 'not reached' }),
          log: fx.log,
          events: fx.events,
        },
      );
      expect(outcome).toEqual({ kind: 'refreshed' });
      expect(fx.emitted.filter((event) => event.type === 'rebase_merge_audit')).toEqual([]);
    } finally {
      await fx.cleanup();
    }
  });

  it('escalates a flattened replay refusal with its merge sha and recipe before resolver or push', async () => {
    const fx = await buildPrFixture({
      initial: { 'a.ts': 'base\n' },
      feature: [{ subject: 'feat: first parent', files: { 'feature.ts': 'feature\n' } }],
      main: { 'a.ts': 'upstream\n' },
    });
    try {
      const git = (args: string[]) => execFile('git', args, { cwd: fx.repo });
      await git(['checkout', '-q', 'feature']);
      await git(['branch', 'conflicting-side']);
      await git(['checkout', '-q', 'conflicting-side']);
      await writeFile(join(fx.repo, 'a.ts'), 'side\n');
      await git(['commit', '-qam', 'side creates target conflict']);
      await git(['checkout', '-q', 'feature']);
      await git(['merge', '--no-ff', '-m', 'refused merge subject', 'conflicting-side']);
      await git(['push', '-q', 'origin', 'feature']);
      let resolverCalls = 0;
      const outcome = await resolveConflictingPr(
        { prUrl: fx.prUrl, slug: 'feature', repoCwd: fx.repo },
        'feature',
        { enabled: true, suiteCommand: 'npm test', cooldownMinutes: 0, attemptCap: 1 },
        {
          ...fx.deps,
          runSuite: PASSING_SUITE,
          resolver: async () => {
            resolverCalls++;
            return { resolved: false, reason: 'unreachable' };
          },
          log: fx.log,
          events: fx.events,
        },
      );
      expect(outcome).toEqual({ kind: 'escalated' });
      expect(resolverCalls).toBe(0);
      expect(await fx.pushes()).toBe(1);
      expect(fx.commentBodies().join('\n')).toMatch(/merge-flatten-refused|refused merge subject|recovery/i);
    } finally {
      await fx.cleanup();
    }
  });
});

describe('resolveConflictingPr — saved-work restoration (Task 4)', () => {
  it('escalates a failed paused-autostash capture before deterministic or provider continuation', async () => {
    const fx = await buildPrFixture({
      initial: { 'a.ts': 'base\n' },
      feature: [{ subject: 'feat: replay work', files: { 'a.ts': 'feature\n' } }],
      main: { 'a.ts': 'upstream\n' },
    });
    try {
      let captures = 0;
      let resolverCalls = 0;
      let guardCalls = 0;
      let suiteCalls = 0;
      const outcome = await resolveConflictingPr(
        { prUrl: fx.prUrl, slug: 'feature', repoCwd: fx.repo },
        'feature',
        { enabled: true, suiteCommand: 'npm test', cooldownMinutes: 0, attemptCap: 2 },
        {
          ...fx.deps,
          capturePausedAutostash: async () => {
            captures++;
            return { kind: 'failed', check: 'could not locate rebase-merge/autostash before continuation' };
          },
          resolver: async () => {
            resolverCalls++;
            return { resolved: false, reason: 'unreachable' };
          },
          runAcceptanceGuards: async () => {
            guardCalls++;
            return { ok: true, excused: [] };
          },
          runSuite: async () => {
            suiteCalls++;
            return PASSING_SUITE();
          },
          log: fx.log,
          events: fx.events,
        },
      );

      expect(outcome).toEqual({ kind: 'escalated' });
      expect(captures).toBe(1);
      expect(resolverCalls).toBe(0);
      expect(guardCalls).toBe(0);
      expect(suiteCalls).toBe(0);
      expect(await fx.pushes()).toBe(0);
      expect(fx.commentBodies().join('\n')).toContain('could not locate rebase-merge/autostash before continuation');
    } finally {
      await fx.cleanup();
    }
  });

  async function assertRestorationEscalates(mode: 'initial' | 'deterministic' | 'provider'): Promise<void> {
    const conflictPath = mode === 'deterministic' ? '.docs/conflict.md' : 'a.ts';
    const fx = await buildPrFixture({
      // Tier 1's deterministic keep-both resolver handles the documented
      // add/add shape; ordinary provider continuation uses a modified file.
      initial: { ...(mode === 'deterministic' ? {} : { [conflictPath]: 'base\n' }), 'saved.ts': 'base saved work\n' },
      feature: [{ subject: 'feat: replay work', files: { [conflictPath]: 'feature\n' } }],
      main: {
        ...(mode === 'initial' ? {} : { [conflictPath]: 'upstream\n' }),
        'saved.ts': 'upstream saved work\n',
      },
    });
    try {
      let resolverCalls = 0;
      let guardCalls = 0;
      let suiteCalls = 0;
      const outcome = await resolveConflictingPr(
        { prUrl: fx.prUrl, slug: 'feature', repoCwd: fx.repo },
        'feature',
        { enabled: true, suiteCommand: 'npm test', cooldownMinutes: 0, attemptCap: 2 },
        {
          ...fx.deps,
          // The resolver checkout is the only place the replay runs; model
          // feature-local saved work there, before Git creates its autostash.
          prepareWorktree: async (worktreePath) => writeFile(join(worktreePath, 'saved.ts'), 'local saved work\n'),
          resolver: async (ctx) => {
            resolverCalls++;
            if (mode === 'provider') await settleAndContinue(ctx.projectRoot, { 'a.ts': 'merged\n' });
            return { resolved: false, reason: 'provider should not run' };
          },
          runAcceptanceGuards: async () => {
            guardCalls++;
            return { ok: true, excused: [] };
          },
          runSuite: async () => {
            suiteCalls++;
            return PASSING_SUITE();
          },
          log: fx.log,
          events: fx.events,
        },
      );

      expect(outcome).toEqual({ kind: 'escalated' });
      expect(resolverCalls).toBe(mode === 'provider' ? 1 : 0);
      expect(guardCalls).toBe(0);
      expect(suiteCalls).toBe(0);
      expect(await fx.pushes()).toBe(0);
      const escalation = fx.commentBodies().join('\n');
      expect(escalation).toContain(`**Stage:** ${mode === 'provider' ? 'tier2-resolve' : 'rebase-error'}`);
      expect(escalation).toMatch(/saved autostash: [0-9a-f]{40}/);
    } finally {
      await fx.cleanup();
    }
  }

  it.each(['initial', 'deterministic', 'provider'] as const)(
    'escalates a failed saved-work restoration after %s replay before guards, suite, or publication',
    assertRestorationEscalates,
  );

  it('reaches acceptance guards and the configured suite when saved work restores cleanly', async () => {
    const fx = await buildPrFixture({
      initial: { 'a.ts': 'base\n', 'saved.ts': 'base saved work\n' },
      feature: [{ subject: 'feat: replay work', files: { 'a.ts': 'feature\n' } }],
      main: { 'saved.ts': 'upstream saved work\n' },
    });
    try {
      let guardCalls = 0;
      let suiteCalls = 0;
      const outcome = await resolveConflictingPr(
        { prUrl: fx.prUrl, slug: 'feature', repoCwd: fx.repo },
        'feature',
        { enabled: true, suiteCommand: 'npm test', cooldownMinutes: 0, attemptCap: 1 },
        {
          ...fx.deps,
          runAcceptanceGuards: async () => {
            guardCalls++;
            return { ok: true, excused: [] };
          },
          runSuite: async () => {
            suiteCalls++;
            return PASSING_SUITE();
          },
          resolver: async () => ({ resolved: false, reason: 'not reached' }),
          log: fx.log,
          events: fx.events,
        },
      );
      expect(outcome).toEqual({ kind: 'refreshed' });
      expect(guardCalls).toBe(1);
      expect(suiteCalls).toBe(1);
      expect(await fx.pushes()).toBe(1);
      expect(fx.commentBodies().join('\n')).not.toContain('autostash restoration could not be verified');
    } finally {
      await fx.cleanup();
    }
  });
});
