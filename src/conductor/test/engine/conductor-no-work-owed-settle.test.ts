// Covers: task:4
import { execFile as execFileCallback } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Conductor, type StepRunner } from '../../src/engine/conductor.js';
import { checkStepCompletion } from '../../src/engine/artifacts.js';
import { startChild } from '../../src/engine/child-lifecycle.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { resolveActiveChild } from '../../src/engine/child-cursor.js';
import { EventPersister } from '../../src/engine/event-persister.js';
import { readVerdict, writeVerdict } from '../../src/engine/gate-verdicts.js';
import { readKickbackLedger } from '../../src/engine/kickback-ledger.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { writeSliceTopologyFixture } from './slice-topology-fixture.js';

const execFile = promisify(execFileCallback);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function git(root: string, args: readonly string[]): Promise<void> {
  await execFile('git', args, { cwd: root });
}

describe('BUILD no-work-owed dispatch boundary', () => {
  async function storedFlatNoWorkVerdict(withPersistedGateVerdict = false, persistedGateVerdictChild?: number) {
    const root = await mkdtemp(join(tmpdir(), 'conductor-stored-no-work-owed-'));
    roots.push(root);
    await git(root, ['init', '-q', '-b', 'feat/daemon-demo']);
    await git(root, ['config', 'user.email', 'test@example.test']);
    await git(root, ['config', 'user.name', 'Test']);
    await writeFile(join(root, '.git', 'info', 'exclude'), '.pipeline/\n');
    await mkdir(join(root, '.pipeline', 'audit-trail'), { recursive: true });
    await mkdir(join(root, '.docs', 'plans'), { recursive: true });
    await writeFile(join(root, '.docs', 'plans', 'demo.md'), '### Task 1: Completed fixture\n**Dependencies:** none\n');
    await writeFile(join(root, 'fixture.txt'), 'base\n');
    await git(root, ['add', '.']);
    await git(root, ['commit', '-qm', 'base']);
    await writeFile(join(root, 'fixture.txt'), 'completed\n');
    await git(root, ['add', 'fixture.txt']);
    await git(root, ['commit', '-qm', 'complete fixture', '-m', 'Task: 1']);
    await writeFile(
      join(root, '.pipeline', 'task-status.json'),
      JSON.stringify({
        plan_ref: '.docs/plans/demo.md',
        tasks: [{ id: '1', name: 'fixture', status: 'completed', files: [] }],
      }),
    );
    await writeFile(join(root, '.pipeline', 'audit-trail', 'feature-simplification.md'), '## Verdict: CLEAN\n');
    const statePath = join(root, '.pipeline', 'conduct-state.json');
    await writeFile(
      statePath,
      JSON.stringify({
        ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
        build: 'in_progress',
        feature_desc: 'demo',
        session_started_at: Date.now() - 1_000,
      }),
    );
    const checkedAt = Date.now() - 500;
    await writeVerdict(root, 'build', {
      satisfied: true,
      outcome: 'no-work-owed',
      origin: 'dispatch-boundary',
      reason: 'BUILD is complete and owes no work',
      checkedAt,
    });
    if (withPersistedGateVerdict) {
      await writeFile(
        join(root, '.pipeline', 'events.jsonl'),
        JSON.stringify({
          type: 'gate_verdict',
          step: 'build',
          satisfied: true,
          reason: 'BUILD is complete and owes no work',
          ts: new Date().toISOString(),
          ...(persistedGateVerdictChild === undefined ? {} : { child: persistedGateVerdictChild }),
        }) + '\n',
      );
    }
    return { root, statePath };
  }

  it.each([{ withPersistedGateVerdict: false }, { withPersistedGateVerdict: true }])(
    'finishes an interrupted flat no-work settle without duplicating persisted events (gate persisted: $withPersistedGateVerdict)',
    async ({ withPersistedGateVerdict }) => {
      const { root, statePath } = await storedFlatNoWorkVerdict(withPersistedGateVerdict);
      const runner: StepRunner = {
        run: vi.fn(async () => {
          throw new Error('unexpected dispatch');
        }),
      };
      const emitter = new ConductorEventEmitter();
      const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), emitter);
      persister.start();
      const options = {
        projectRoot: root,
        stateFilePath: statePath,
        mode: 'auto' as const,
        verifyArtifacts: false,
        events: emitter,
        stepRunner: runner,
      };
      try {
        await new Conductor(options).run();
        await new Conductor(options).run();
      } finally {
        persister.stop();
      }

      expect(runner.run).not.toHaveBeenCalled();
      expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({ build: 'done' });
      const events = (await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(events.filter((event) => event.type === 'gate_verdict' && event.step === 'build')).toHaveLength(1);
      expect(
        events.filter((event) => event.type === 'step_completed' && event.step === 'build' && event.unmetered),
      ).toHaveLength(1);
    },
  );

  it('publishes an interrupted settle before persisting BUILD done, so a second interruption stays recoverable', async () => {
    const { root, statePath } = await storedFlatNoWorkVerdict();
    const emitter = new ConductorEventEmitter();
    const buildStatusAtCompletion: unknown[] = [];
    emitter.on('step_completed', (event) => {
      if (event.type === 'step_completed' && event.step === 'build')
        buildStatusAtCompletion.push(JSON.parse(readFileSync(statePath, 'utf8')).build);
    });

    await new Conductor({
      projectRoot: root,
      stateFilePath: statePath,
      mode: 'auto',
      verifyArtifacts: false,
      events: emitter,
      stepRunner: {
        run: vi.fn(async () => {
          throw new Error('unexpected dispatch');
        }),
      },
    }).run();

    expect(buildStatusAtCompletion).toEqual(['in_progress']);
    expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({ build: 'done' });
  });

  it('discharges a flat feature suite kickback when the repaired suite passes', async () => {
    const { root, statePath } = await storedFlatNoWorkVerdict();
    const settled = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>;
    await writeFile(statePath, JSON.stringify({ ...settled, build: 'done', test_suite: 'pending' }));
    const stop = 'stop after the suite settles';
    const calls: string[] = [];
    const ensure = vi
      .fn()
      .mockResolvedValueOnce({ status: 'FAILED', reason: 'nonzero_exit', message: 'suite failure' })
      .mockResolvedValue({ status: 'REUSED', evidence: {} });

    await new Conductor({
      projectRoot: root,
      stateFilePath: statePath,
      mode: 'auto',
      daemon: true,
      verifyArtifacts: false,
      events: new ConductorEventEmitter(),
      fromStep: 'test_suite',
      stepRunner: {
        run: vi.fn(async (step) => {
          calls.push(step);
          if (step !== 'build') throw new Error(stop);
          await writeFile(join(root, 'fixture.txt'), 'repaired\n');
          await git(root, ['add', 'fixture.txt']);
          await git(root, ['commit', '-qm', 'repair suite failure', '-m', 'Task: 1']);
          return { success: true };
        }),
      },
      fullSuiteVerifier: { ensure, inspect: async () => ({ status: 'CURRENT' as const, evidence: {} as never }) },
      config: { kickback_escalation: { enabled: false } } as never,
    } as never)
      .run()
      .catch((error: unknown) => {
        if (!(error instanceof Error) || error.message !== stop) throw error;
      });

    expect(calls[0]).toBe('build');
    expect(ensure).toHaveBeenCalledTimes(2);
    expect((await readKickbackLedger(root)).gates.test_suite).toMatchObject({
      count: 1,
      cumulative: 1,
      priorVerdict: true,
      lastReason: expect.stringContaining('suite failure'),
    });
  });

  it('does not let another execution child suppress an interrupted flat settle event', async () => {
    const { root, statePath } = await storedFlatNoWorkVerdict(true, 1);
    const runner: StepRunner = {
      run: vi.fn(async () => {
        throw new Error('unexpected dispatch');
      }),
    };
    const emitter = new ConductorEventEmitter();
    const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), emitter);
    persister.start();
    try {
      await new Conductor({
        projectRoot: root,
        stateFilePath: statePath,
        mode: 'auto',
        verifyArtifacts: false,
        events: emitter,
        stepRunner: runner,
      }).run();
    } finally {
      persister.stop();
    }

    expect(runner.run).not.toHaveBeenCalled();
    const events = (await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events.filter((event) => event.type === 'gate_verdict' && event.step === 'build')).toHaveLength(2);
    expect(
      events.filter((event) => event.type === 'gate_verdict' && event.step === 'build' && event.child === undefined),
    ).toHaveLength(1);
  });

  it('settles a completed BUILD without a provider attempt and records an unmetered verdict', async () => {
    const root = await mkdtemp(join(tmpdir(), 'conductor-no-work-owed-'));
    roots.push(root);
    await git(root, ['init', '-q', '-b', 'feat/daemon-demo']);
    await git(root, ['config', 'user.email', 'test@example.test']);
    await git(root, ['config', 'user.name', 'Test']);
    await writeFile(join(root, '.git', 'info', 'exclude'), '.pipeline/\n');
    await mkdir(join(root, '.pipeline'), { recursive: true });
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
    await expect(startChild(root, 'demo', parseChildId(1)!, new ConductorEventEmitter())).resolves.toEqual({
      kind: 'started',
    });
    await expect(resolveActiveChild(root, 'demo')).resolves.toMatchObject({ kind: 'active', child: 1 });
    await writeFile(
      join(root, '.pipeline', 'task-status.json'),
      JSON.stringify({
        plan_ref: '.docs/plans/demo.md',
        tasks: [{ id: '1', name: 'completed fixture', status: 'completed', files: [] }],
      }),
    );
    await writeFile(join(root, '.pipeline', 'audit-trail', 'child-1-simplification.md'), '## Verdict: CLEAN\n');
    await writeFile(
      join(root, '.pipeline', 'conduct-state.json'),
      JSON.stringify({
        ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
        build: 'pending',
        test_suite: 'pending',
        feature_desc: 'demo',
        session_started_at: Date.now() - 1_000,
      }),
    );
    await mkdir(join(root, '.pipeline', 'children', '1'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'children', '1', 'conduct-state.json'),
      JSON.stringify({
        ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
        build: 'pending',
        test_suite: 'pending',
        feature_desc: 'demo',
        session_started_at: Date.now() - 1_000,
      }),
    );
    await expect(
      checkStepCompletion(root, 'build', {
        projectRoot: root,
        planPath: join(root, '.docs', 'plans', 'demo.md'),
        activeChild: parseChildId(1)!,
        featureDesc: 'demo',
        worktreeStatus: async () => '',
      }),
    ).resolves.toMatchObject({ done: true });

    const calls: string[] = [];
    const runner: StepRunner = {
      run: vi.fn(async (step) => {
        calls.push(step);
        throw new Error('stop after BUILD boundary');
      }),
    };
    const emitter = new ConductorEventEmitter();
    const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), emitter);
    persister.start();
    const conductorOptions = {
      projectRoot: root,
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      mode: 'auto' as const,
      verifyArtifacts: false,
      events: emitter,
      stepRunner: runner,
    };
    try {
      await new Conductor(conductorOptions).run();
      await new Conductor(conductorOptions).run();
      await new Conductor(conductorOptions).run();
    } finally {
      persister.stop();
    }

    expect(calls).toEqual([]);
    const state = JSON.parse(
      await readFile(join(root, '.pipeline', 'children', '1', 'conduct-state.json'), 'utf8'),
    ) as { build: string };
    expect(state).toMatchObject({ build: 'done' });
    await expect(readVerdict(root, 'build', parseChildId(1)!)).resolves.toMatchObject({
      satisfied: true,
      outcome: 'no-work-owed',
      origin: 'dispatch-boundary',
    });
    const events = (await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events).toContainEqual(expect.objectContaining({ type: 'gate_verdict', step: 'build' }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'step_completed', step: 'build', unmetered: true }));
  });

  // Covers: task:5
  it('settles a flat BUILD once when a prior no-work-owed verdict precedes re-entry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'conductor-flat-no-work-owed-'));
    roots.push(root);
    await git(root, ['init', '-q', '-b', 'feat/daemon-demo']);
    await git(root, ['config', 'user.email', 'test@example.test']);
    await git(root, ['config', 'user.name', 'Test']);
    await writeFile(join(root, '.git', 'info', 'exclude'), '.pipeline/\n');
    await mkdir(join(root, '.pipeline', 'audit-trail'), { recursive: true });
    await mkdir(join(root, '.docs', 'plans'), { recursive: true });
    await writeFile(
      join(root, '.docs', 'plans', 'demo.md'),
      ['# Implementation Plan: demo', '', '### Task 1: Completed fixture', '**Dependencies:** none', ''].join('\n'),
    );
    await writeFile(join(root, 'fixture.txt'), 'base\n');
    await git(root, ['add', '.']);
    await git(root, ['commit', '-qm', 'base']);
    await writeFile(join(root, 'fixture.txt'), 'completed\n');
    await git(root, ['add', 'fixture.txt']);
    await git(root, ['commit', '-qm', 'complete flat fixture', '-m', 'Task: 1']);
    await writeFile(
      join(root, '.pipeline', 'task-status.json'),
      JSON.stringify({
        plan_ref: '.docs/plans/demo.md',
        tasks: [{ id: '1', name: 'completed fixture', status: 'completed', files: [] }],
      }),
    );
    await writeFile(join(root, '.pipeline', 'audit-trail', 'feature-simplification.md'), '## Verdict: CLEAN\n');
    const statePath = join(root, '.pipeline', 'conduct-state.json');
    const state = {
      ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
      build: 'pending',
      test_suite: 'pending',
      feature_desc: 'demo',
      session_started_at: Date.now() - 1_000,
    };
    await writeFile(statePath, JSON.stringify(state));
    const calls: string[] = [];
    const runner: StepRunner = {
      run: vi.fn(async (step) => {
        calls.push(step);
        throw new Error('unexpected dispatch');
      }),
    };
    const emitter = new ConductorEventEmitter();
    const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), emitter);
    persister.start();
    const options = {
      projectRoot: root,
      stateFilePath: statePath,
      mode: 'auto' as const,
      verifyArtifacts: false,
      events: emitter,
      stepRunner: runner,
    };
    try {
      await new Conductor(options).run();
      const settled = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, string>;
      await writeFile(statePath, JSON.stringify({ ...settled, build: 'in_progress' }));
      await new Conductor(options).run();
    } finally {
      persister.stop();
    }

    expect(calls).toEqual([]);
    await expect(readVerdict(root, 'build')).resolves.toMatchObject({ satisfied: true, outcome: 'no-work-owed' });
    const events = (await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events.filter((event) => event.type === 'gate_verdict' && event.step === 'build')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'step_completed' && event.step === 'build')).toHaveLength(1);
  });
});
