// Covers: task:10, task:rem-prd-audit-rem-s2-2-discharge-every-gate-kickback-on-pass
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Conductor, type StepRunner } from '../../../src/engine/conductor.js';
import { startChild } from '../../../src/engine/child-lifecycle.js';
import { parseChildId } from '../../../src/engine/child-context.js';
import { EventPersister } from '../../../src/engine/event-persister.js';
import { readVerdict, writeVerdict } from '../../../src/engine/gate-verdicts.js';
import { kickbackLedgerPathFor, readKickbackLedger } from '../../../src/engine/kickback-ledger.js';
import { makeGitRunner } from '../../../src/engine/rebase.js';
import { admitRound } from '../../../src/engine/routing/round-admission.js';
import { createRouteRecord } from '../../../src/engine/routing/route-record-store.js';
import { parseRoundId } from '../../../src/engine/routing/route-types.js';
import { ALL_STEPS } from '../../../src/engine/steps.js';
import { ConductorEventEmitter } from '../../../src/ui/events.js';
import { writeSliceTopologyFixture } from '../slice-topology-fixture.js';

const execFile = promisify(execFileCallback);
const roots: string[] = [];
const activeChild = parseChildId(1)!;
const sibling = parseChildId(2)!;
const STOP = 'stop after the suite settles';

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function git(root: string, args: readonly string[]): Promise<void> {
  await execFile('git', args, { cwd: root });
}

/** A stacked feature whose child 1 is active, complete, and awaiting its suite. */
async function activeChildFixture() {
  const root = await mkdtemp(join(tmpdir(), 'conductor-revalidate-no-work-owed-'));
  roots.push(root);
  await git(root, ['init', '-q', '-b', 'feat/daemon-demo']);
  await git(root, ['config', 'user.email', 'test@example.test']);
  await git(root, ['config', 'user.name', 'Test']);
  await writeFile(join(root, '.git', 'info', 'exclude'), '.pipeline/\n');
  await mkdir(join(root, '.pipeline', 'audit-trail'), { recursive: true });
  await mkdir(join(root, '.ai-conductor'), { recursive: true });
  await writeFile(join(root, '.ai-conductor', 'config.yml'), 'stacked_prs:\n  enabled: true\n  max_slices: 2\n');
  await writeFile(join(root, 'fixture.txt'), 'base\n');
  await git(root, ['add', '.']);
  await git(root, ['commit', '-qm', 'base']);
  await writeSliceTopologyFixture(root, {
    slug: 'demo',
    materializeTopologyCommit: true,
    sliceMembership: { taskSlices: { '1': 1, '2': 2 }, titles: ['first', 'second'] },
  });
  await writeFile(join(root, 'fixture.txt'), 'completed\n');
  await git(root, ['add', 'fixture.txt']);
  await git(root, ['commit', '-qm', 'complete child one fixture', '-m', 'Task: 1']);
  await expect(startChild(root, 'demo', activeChild, new ConductorEventEmitter())).resolves.toEqual({
    kind: 'started',
  });
  await writeFile(
    join(root, '.pipeline', 'task-status.json'),
    JSON.stringify({
      plan_ref: '.docs/plans/demo.md',
      tasks: [{ id: '1', name: 'completed fixture', status: 'completed', files: [] }],
    }),
  );
  await writeFile(join(root, '.pipeline', 'audit-trail', 'child-1-simplification.md'), '## Verdict: CLEAN\n');
  const state = {
    ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
    test_suite: 'pending',
    feature_desc: 'demo',
    session_started_at: Date.now() - 1_000,
    run_started_at: Date.now() - 1_000,
  };
  const statePath = join(root, '.pipeline', 'conduct-state.json');
  const childStatePath = join(root, '.pipeline', 'children', '1', 'conduct-state.json');
  await mkdir(join(root, '.pipeline', 'children', '1'), { recursive: true });
  await writeFile(statePath, JSON.stringify(state));
  await writeFile(childStatePath, JSON.stringify(state));
  return { root, statePath, childStatePath };
}

async function seedPendingSuiteKickback(root: string, child: typeof activeChild, entry: object): Promise<void> {
  const path = kickbackLedgerPathFor(root, child);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify({ version: 1, gates: { test_suite: entry } }));
}

async function seedPendingKickback(
  root: string,
  child: typeof activeChild,
  gate: 'build_review',
  entry: object,
): Promise<void> {
  const path = kickbackLedgerPathFor(root, child);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify({ version: 1, gates: { [gate]: entry } }));
}

async function persistedEvents(root: string): Promise<Array<Record<string, unknown>>> {
  return (await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('routed revalidation no-work settlement', () => {
  it('discharges only the active child suite kickback on a repaired pass, then settles the next BUILD without dispatch', async () => {
    const { root, statePath, childStatePath } = await activeChildFixture();
    const siblingEntry = {
      count: 1,
      cumulative: 2,
      treeHash: 'b'.repeat(40),
      lastReason: 'sibling suite failure',
      priorVerdict: false,
      resolvedBefore: 4,
    };
    await seedPendingSuiteKickback(root, sibling, siblingEntry);

    const calls: string[] = [];
    const runner: StepRunner = {
      run: vi.fn(async (step) => {
        calls.push(step);
        if (step !== 'build') throw new Error(STOP);
        await writeFile(join(root, 'fixture.txt'), 'repaired\n');
        await git(root, ['add', 'fixture.txt']);
        await git(root, ['commit', '-qm', 'repair suite failure', '-m', 'Task: 1']);
        return { success: true };
      }),
    };
    const ensure = vi
      .fn()
      .mockResolvedValueOnce({ status: 'FAILED', reason: 'nonzero_exit', message: 'suite failure' })
      .mockResolvedValue({ status: 'REUSED', evidence: {} });
    const emitter = new ConductorEventEmitter();
    const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), emitter);
    persister.start();
    const options = {
      projectRoot: root,
      stateFilePath: statePath,
      mode: 'auto' as const,
      daemon: true,
      verifyArtifacts: false,
      events: emitter,
      stepRunner: runner,
      fullSuiteVerifier: { ensure, inspect: async () => ({ status: 'CURRENT' as const, evidence: {} as never }) },
      config: { kickback_escalation: { enabled: false } } as never,
    };
    const stopAtSentinel = (error: unknown) => {
      if (!(error instanceof Error) || error.message !== STOP) throw error;
    };
    try {
      // Round 1: the suite fails, BUILD repairs it, and the suite then passes.
      await new Conductor({ ...options, fromStep: 'test_suite' }).run().catch(stopAtSentinel);
      expect(calls).toEqual(['build', 'build_review']);
      expect(ensure).toHaveBeenCalledTimes(2);
      const discharged = (await readKickbackLedger(root, activeChild)).gates.test_suite;
      expect(discharged).toMatchObject({
        count: 1,
        cumulative: 1,
        priorVerdict: true,
        resolvedBefore: 1,
        lastReason: expect.stringContaining('suite failure'),
      });
      expect(discharged?.treeHash).toMatch(/^[0-9a-f]{40}$/);
      expect((await readKickbackLedger(root, sibling)).gates.test_suite).toMatchObject(siblingEntry);

      // Round 2: the same child is restaged for revalidation with nothing to
      // repair. The sentinel stop of round 1 is not part of the scenario.
      await rm(join(root, '.pipeline', 'HALT'), { force: true });
      await rm(join(root, '.pipeline', 'HALT.class'), { force: true });
      const restaged = JSON.parse(await readFile(childStatePath, 'utf8')) as Record<string, unknown>;
      await writeFile(
        childStatePath,
        JSON.stringify({ ...restaged, build: 'pending', test_suite: 'pending', build_review: 'pending' }),
      );
      calls.length = 0;
      await new Conductor(options).run().catch(stopAtSentinel);
    } finally {
      persister.stop();
    }

    expect(calls).toEqual(['build_review']);
    expect(ensure).toHaveBeenCalledTimes(3);
    await expect(readVerdict(root, 'build', activeChild)).resolves.toMatchObject({
      satisfied: true,
      outcome: 'no-work-owed',
    });
    expect(JSON.parse(await readFile(childStatePath, 'utf8'))).toMatchObject({ build: 'done', test_suite: 'done' });
    const builds = (await persistedEvents(root)).filter((event) => event.step === 'build');
    expect(builds.filter((event) => event.type === 'step_started')).toHaveLength(1);
    expect((await readKickbackLedger(root, sibling)).gates.test_suite).toMatchObject(siblingEntry);
  });

  it('discharges only the active child build-review kickback on pass', async () => {
    const { root, statePath, childStatePath } = await activeChildFixture();
    const activeEntry = {
      count: 3,
      cumulative: 7,
      treeHash: 'a'.repeat(40),
      lastReason: 'active build review failure',
      priorVerdict: false,
      resolvedBefore: 4,
    };
    const siblingEntry = {
      count: 2,
      cumulative: 5,
      treeHash: 'b'.repeat(40),
      lastReason: 'sibling build review failure',
      priorVerdict: false,
      resolvedBefore: 3,
    };
    await seedPendingKickback(root, activeChild, 'build_review', activeEntry);
    await seedPendingKickback(root, sibling, 'build_review', siblingEntry);

    const calls: string[] = [];
    const runner: StepRunner = {
      run: vi.fn(async (step) => {
        calls.push(step);
        if (step === 'build') {
          await writeFile(join(root, 'fixture.txt'), 'repaired build review\n');
          await git(root, ['add', 'fixture.txt']);
          await git(root, ['commit', '-qm', 'repair build review finding', '-m', 'Task: 1']);
          return { success: true };
        }
        if (step === 'build_review') return { success: true };
        return { success: true };
      }),
    };
    const options = {
      projectRoot: root,
      stateFilePath: statePath,
      mode: 'auto' as const,
      daemon: true,
      verifyArtifacts: false,
      events: new ConductorEventEmitter(),
      stepRunner: runner,
      fullSuiteVerifier: {
        ensure: vi
          .fn()
          .mockResolvedValueOnce({ status: 'FAILED', reason: 'nonzero_exit', message: 'suite failure' })
          .mockResolvedValue({ status: 'REUSED', evidence: {} as never }),
        inspect: async () => ({ status: 'CURRENT' as const, evidence: {} as never }),
      },
      config: { kickback_escalation: { enabled: false } } as never,
    };
    // Round 1: a suite kickback enters BUILD, then the active child's
    // build-review gate passes and consumes only its own pending baseline.
    await new Conductor({ ...options, fromStep: 'test_suite' }).run();
    expect(calls.slice(0, 2)).toEqual(['build', 'build_review']);
    expect((await readKickbackLedger(root, activeChild)).gates.build_review).toMatchObject({
      ...activeEntry,
      priorVerdict: true,
    });
    expect((await readKickbackLedger(root, sibling)).gates.build_review).toMatchObject(siblingEntry);

    expect((await readKickbackLedger(root, sibling)).gates.build_review).toMatchObject(siblingEntry);
  });

  it('settles a restaged host afresh instead of accepting a no-work verdict stamped by an earlier round', async () => {
    const { root, statePath, childStatePath } = await activeChildFixture();
    const restaged = JSON.parse(await readFile(childStatePath, 'utf8')) as Record<string, unknown>;
    await writeFile(childStatePath, JSON.stringify({ ...restaged, build: 'pending', test_suite: 'done' }));
    await writeFile(statePath, JSON.stringify({ ...restaged, build: 'pending', test_suite: 'done' }));
    const earlierCheckedAt = Date.now() - 500;
    await writeVerdict(
      root,
      'build',
      { satisfied: true, outcome: 'no-work-owed', origin: 'dispatch-boundary', checkedAt: earlierCheckedAt },
      activeChild,
      { routedRound: 'r1' },
    );
    const currentRound = parseRoundId('r2')!;
    const created = await createRouteRecord(root, 'demo', {
      roundId: currentRound,
      kind: 'audit',
      sealedAuthored: 0,
      items: [],
      allocation: { [activeChild]: { remTaskIds: [], blockBodies: [] } },
    });
    if (created.kind !== 'created') throw new Error(`route fixture creation failed: ${created.kind}`);
    await expect(
      admitRound(root, 'demo', created.record, activeChild, { git: makeGitRunner(root) }),
    ).resolves.toMatchObject({ kind: 'admitted' });

    const calls: string[] = [];
    await new Conductor({
      projectRoot: root,
      stateFilePath: statePath,
      mode: 'auto',
      verifyArtifacts: false,
      events: new ConductorEventEmitter(),
      config: { stacked_prs: { enabled: true, max_slices: 2, route_whole_feature_fixes: true } },
      // The host is already entered; entry itself is not under test.
      childRegionLifecycle: {
        resolveActiveChild: async () => ({
          kind: 'repair-pending' as const,
          child: sibling,
          position: sibling,
          isLeaf: true,
          branch: 'feat/daemon-demo',
          repairChildren: [activeChild],
          routedRepair: { child: activeChild, roundId: currentRound },
        }),
        enterHostRegion: async () => ({ kind: 'resume', pinnedBase: 'a'.repeat(40) }) as never,
        enterChildRegion: async () => ({ kind: 'completed' }) as never,
      },
      stepRunner: {
        run: vi.fn(async (step) => {
          calls.push(step);
          throw new Error(STOP);
        }),
      },
    })
      .run()
      .catch((error: unknown) => {
        if (!(error instanceof Error) || error.message !== STOP) throw error;
      });

    expect(calls).not.toContain('build');
    const verdict = await readVerdict(root, 'build', activeChild);
    expect(verdict).toMatchObject({ satisfied: true, outcome: 'no-work-owed', routedRound: 'r2' });
    expect(verdict?.checkedAt).toBeGreaterThan(earlierCheckedAt);
    expect(JSON.parse(await readFile(childStatePath, 'utf8'))).toMatchObject({ build: 'done' });
  });
});
