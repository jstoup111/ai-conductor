// Covers: task:6
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Conductor, type StepRunner } from '../../src/engine/conductor.js';
import { publishBuildReviewWorkOrder } from '../../src/engine/build-review-work-order.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { dispatchHaltClearCommand } from '../../src/engine/halt-clear-cli.js';
import { kickbackLedgerPathFor } from '../../src/engine/kickback-ledger.js';
import { readVerdict } from '../../src/engine/gate-verdicts.js';
import type { NoWorkOwedResult } from '../../src/engine/no-work-owed.js';
import { RemediationCaseStore } from '../../src/engine/remediation-case-store.js';
import * as projectPrelude from '../../src/engine/project-prelude.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

const execFile = promisify(execFileCallback);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function git(root: string, args: readonly string[]): Promise<void> {
  await execFile('git', args, { cwd: root });
}

async function fixture(taskStatus: 'pending' | 'completed') {
  const root = await mkdtemp(join(tmpdir(), 'conductor-no-work-owed-negative-'));
  roots.push(root);
  await git(root, ['init', '-q', '-b', 'feat/daemon-demo']);
  await git(root, ['config', 'user.email', 'test@example.test']);
  await git(root, ['config', 'user.name', 'Test']);
  await writeFile(join(root, '.git', 'info', 'exclude'), '.pipeline/\n');
  await mkdir(join(root, '.pipeline', 'audit-trail'), { recursive: true });
  await mkdir(join(root, '.docs', 'plans'), { recursive: true });
  await writeFile(join(root, '.docs', 'plans', 'demo.md'), '### Task 1: Fixture work\n**Dependencies:** none\n');
  await writeFile(join(root, 'fixture.txt'), 'base\n');
  await git(root, ['add', '.']);
  await git(root, ['commit', '-qm', 'base']);
  if (taskStatus === 'completed') {
    await writeFile(join(root, 'fixture.txt'), 'completed\n');
    await git(root, ['add', 'fixture.txt']);
    await git(root, ['commit', '-qm', 'complete fixture', '-m', 'Task: 1']);
  }
  await writeFile(
    join(root, '.pipeline', 'task-status.json'),
    JSON.stringify({
      plan_ref: '.docs/plans/demo.md',
      tasks: [{ id: '1', name: 'fixture work', status: taskStatus, files: [] }],
    }),
  );
  await writeFile(join(root, '.pipeline', 'audit-trail', 'feature-simplification.md'), '## Verdict: CLEAN\n');
  const statePath = join(root, '.pipeline', 'conduct-state.json');
  await writeFile(
    statePath,
    JSON.stringify({
      ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
      build: 'pending',
      test_suite: 'pending',
      feature_desc: 'demo',
      session_started_at: Date.now() - 1_000,
      run_started_at: Date.now() - 1_000,
    }),
  );
  return { root, statePath };
}

async function observeBuild(root: string, statePath: string) {
  const calls: Array<{ step: string; retryReason?: string }> = [];
  const runner: StepRunner = {
    run: vi.fn(async (step, _state, options) => {
      calls.push({ step, retryReason: options?.retryReason });
      if (step === 'build') throw new Error('stop after BUILD dispatch');
      return { success: true };
    }),
  };
  await new Conductor({
    projectRoot: root,
    stateFilePath: statePath,
    mode: 'auto',
    verifyArtifacts: false,
    events: new ConductorEventEmitter(),
    stepRunner: runner,
  })
    .run()
    .catch((error: unknown) => {
      if (!(error instanceof Error) || error.message !== 'stop after BUILD dispatch') throw error;
    });
  return calls;
}

async function observeSuiteNoOpRefusal(root: string, statePath: string) {
  const calls: string[] = [];
  const runner: StepRunner = {
    run: vi.fn(async (step) => {
      calls.push(step);
      if (step === 'build') throw new Error('stop after BUILD dispatch');
      return { success: true };
    }),
  };
  await new Conductor({
    projectRoot: root,
    stateFilePath: statePath,
    mode: 'auto',
    daemon: true,
    resume: true,
    verifyArtifacts: false,
    events: new ConductorEventEmitter(),
    stepRunner: runner,
    config: { defaults: { model: 'test-model', effort: 'medium', max_retries: 1, escalate: false } } as never,
    providerExecution: { modelOverride: 'test-model', effortOverride: 'medium' } as never,
  })
    .run()
    .catch((error: unknown) => {
      if (!(error instanceof Error) || error.message !== 'stop after BUILD dispatch') throw error;
    });
  return calls;
}

async function clearSuiteNoOpHalt(root: string): Promise<void> {
  const slug = 'suite-no-op';
  await mkdir(join(root, '.worktrees'), { recursive: true });
  await symlink(root, join(root, '.worktrees', slug), 'dir');
  await expect(
    dispatchHaltClearCommand(
      { kind: 'halt-clear', feature: slug, rationale: 'Retry the recorded suite refusal.' },
      {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'operator@example.test',
        isInteractive: () => true,
        print: () => {},
        supersedeRecord: async () => ({ kind: 'noop' }),
      },
    ),
  ).resolves.toBe(0);
}

async function runClearedSuiteFailureCycle(root: string, statePath: string) {
  const calls: string[] = [];
  const ensure = vi.fn(async () => ({
    status: 'FAILED' as const,
    reason: 'nonzero_exit' as const,
    message: 'suite still fails',
  }));
  await new Conductor({
    projectRoot: root,
    stateFilePath: statePath,
    mode: 'auto',
    daemon: true,
    resume: true,
    verifyArtifacts: false,
    events: new ConductorEventEmitter(),
    stepRunner: {
      run: vi.fn(async (step) => {
        calls.push(step);
        return { success: true };
      }),
    },
    fullSuiteVerifier: {
      ensure,
      inspect: async () => ({ status: 'STALE' as const, reason: 'fingerprint_mismatch' }),
    },
    config: { defaults: { model: 'test-model', effort: 'medium', max_retries: 1, escalate: false } } as never,
    providerExecution: { modelOverride: 'test-model', effortOverride: 'medium' } as never,
  }).run();
  return { calls, ensure };
}

/** Stops at the dispatch seam while retaining the persisted status seen by BUILD. */
async function observeBuildStatus(root: string, statePath: string, fromStep?: 'build') {
  const statuses: string[] = [];
  const runner: StepRunner = {
    run: vi.fn(async (step) => {
      if (step === 'build') {
        statuses.push(JSON.parse(await readFile(statePath, 'utf8')).build);
        throw new Error('stop after BUILD dispatch');
      }
      return { success: true };
    }),
  };
  await new Conductor({
    projectRoot: root,
    stateFilePath: statePath,
    mode: 'auto',
    verifyArtifacts: false,
    events: new ConductorEventEmitter(),
    stepRunner: runner,
    ...(fromStep === undefined ? {} : { fromStep }),
  })
    .run()
    .catch((error: unknown) => {
      if (!(error instanceof Error) || error.message !== 'stop after BUILD dispatch') throw error;
    });
  return { runner, statuses };
}

async function runBuildToTerminal(root: string, statePath: string, fromStep?: 'build') {
  const runner: StepRunner = { run: vi.fn(async () => ({ success: true })) };
  await new Conductor({
    projectRoot: root,
    stateFilePath: statePath,
    mode: 'auto',
    verifyArtifacts: false,
    events: new ConductorEventEmitter(),
    stepRunner: runner,
    maxRetries: 1,
    ...(fromStep === undefined ? {} : { fromStep }),
  }).run();
  return { runner, build: JSON.parse(await readFile(statePath, 'utf8')).build };
}

describe('BUILD no-work-owed dispatch boundary negatives', () => {
  it('dispatches BUILD when an authored task remains pending', async () => {
    const { root, statePath } = await fixture('pending');

    await expect(observeBuild(root, statePath)).resolves.toEqual([{ step: 'build', retryReason: undefined }]);
  });

  it('dispatches BUILD with the published work order for an open build-eligible case', async () => {
    const { root, statePath } = await fixture('completed');
    const feature = { version: 'v1' as const, repository: 'repo', feature: 'demo' };
    const store = new RemediationCaseStore(root, feature);
    await store.mutate(async (state) => ({
      value: undefined,
      nextState: {
        ...state,
        cases: [
          {
            id: 'case-owed-build',
            domain: 'build_review',
            disposition: 'act',
            priority: 'high',
            confidence: 'high',
            rationale: 'The published repair is still owed.',
            resolution: 'open',
            sources: [
              { sourceId: 'testQuality:case-owed-build', outcome: 'acted', recordedAt: '2026-12-13T00:00:00.000Z' },
            ],
            effect: { id: 'effect-owed-build', kind: 'action', status: 'applied', workOrderId: 'order-owed-build' },
          },
        ],
      },
    }));
    await expect(
      publishBuildReviewWorkOrder(root, {
        version: 'v1',
        domain: 'build_review',
        feature,
        effectId: 'effect-owed-build',
        cases: [{ caseId: 'case-owed-build', priority: 'high', tasks: [{ title: 'Repair the owed BUILD case.' }] }],
      }),
    ).resolves.toMatchObject({ ok: true });

    const calls = await observeBuild(root, statePath);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      step: 'build',
      retryReason: expect.stringContaining('Repair the owed BUILD case.'),
    });
  });

  // Covers: task:8
  async function expectUnreadableStatusDispatch(corruptStatus: (root: string) => Promise<void>) {
    const { root, statePath } = await fixture('completed');
    await corruptStatus(root);

    const { runner, statuses } = await observeBuildStatus(root, statePath);
    expect(runner.run).toHaveBeenCalledWith('build', expect.anything(), expect.anything());
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).not.toBe('done');
    await expect(readVerdict(root, 'build')).resolves.not.toMatchObject({ outcome: 'no-work-owed' });
  }

  it('dispatches BUILD before marking it done when the task-status file is missing', async () => {
    await expectUnreadableStatusDispatch(async (root) => rm(join(root, '.pipeline', 'task-status.json')));
  });

  it('dispatches BUILD before marking it done when the task-status file is invalid JSON', async () => {
    await expectUnreadableStatusDispatch(async (root) =>
      writeFile(join(root, '.pipeline', 'task-status.json'), '{not json'),
    );
  });

  // Covers: task:8
  it('dispatches BUILD before marking it done when completed worktree content is uncommitted', async () => {
    const { root, statePath } = await fixture('completed');
    await writeFile(join(root, 'uncommitted.txt'), 'still owed\n');

    // `fromStep` is the comparison control: it disables only the settle
    // shortcut, leaving the ordinary BUILD attempt and its dirty-tree
    // completion path intact.
    const { runner, statuses } = await observeBuildStatus(root, statePath, 'build');
    expect(runner.run).toHaveBeenCalledWith('build', expect.anything(), expect.anything());
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).not.toBe('done');
    await expect(readVerdict(root, 'build')).resolves.not.toMatchObject({ outcome: 'no-work-owed' });
  });

  // Covers: task:8
  async function expectEmptyPlanTerminalPath(prepare: (root: string) => Promise<void>) {
    const settled = await fixture('completed');
    const bypassed = await fixture('completed');
    await Promise.all([prepare(settled.root), prepare(bypassed.root)]);

    // `fromStep: build` is the no-settle control. Both routes must preserve
    // the completion authority's existing empty-plan refusal, not invent a
    // successful no-work outcome.
    const [settledRun, bypassedRun] = await Promise.all([
      runBuildToTerminal(settled.root, settled.statePath),
      runBuildToTerminal(bypassed.root, bypassed.statePath, 'build'),
    ]);
    expect(settledRun.build).toBe(bypassedRun.build);
    expect(settledRun.build).toBeDefined();
    await expect(readVerdict(settled.root, 'build')).resolves.not.toMatchObject({ outcome: 'no-work-owed' });
    await expect(readVerdict(bypassed.root, 'build')).resolves.not.toMatchObject({ outcome: 'no-work-owed' });
  }

  it('takes the existing empty-plan terminal path when the plan file is missing', async () => {
    await expectEmptyPlanTerminalPath(async (root) => rm(join(root, '.docs', 'plans', 'demo.md')));
  });

  it('takes the existing empty-plan terminal path when the plan has no parseable tasks', async () => {
    await expectEmptyPlanTerminalPath(async (root) =>
      writeFile(join(root, '.docs', 'plans', 'demo.md'), '# Plan without task headings\n'),
    );
  });

  // Covers: task:8
  it('routes a halt marker through build_stall instead of a no-work-owed BUILD verdict', async () => {
    const { root, statePath } = await fixture('completed');
    await writeFile(join(root, '.pipeline', 'halt-user-input-required'), 'Need operator input\n');
    const events = new ConductorEventEmitter();
    const stalls: unknown[] = [];
    events.on('build_stall', (event) => {
      stalls.push(event);
    });
    const runner: StepRunner = { run: vi.fn(async () => ({ success: true })) };

    await new Conductor({
      projectRoot: root,
      stateFilePath: statePath,
      mode: 'auto',
      verifyArtifacts: true,
      events,
      stepRunner: runner,
      maxRetries: 1,
    }).run();

    expect(runner.run).toHaveBeenCalledWith('build', expect.anything(), expect.anything());
    expect(stalls).toContainEqual(expect.objectContaining({ type: 'build_stall', reason: 'halt_marker' }));
    await expect(readVerdict(root, 'build')).resolves.not.toMatchObject({ outcome: 'no-work-owed' });
  });

  // Covers: task:7
  it.each([
    [
      'alone',
      {
        test_suite: {
          count: 0,
          cumulative: 0,
          treeHash: null,
          lastReason: 'suite failure',
          priorVerdict: false,
          resolvedBefore: 0,
        },
      },
    ],
    [
      'beside another pending gate',
      {
        test_suite: {
          count: 0,
          cumulative: 0,
          treeHash: null,
          lastReason: 'suite failure',
          priorVerdict: false,
          resolvedBefore: 0,
        },
        prd_audit: {
          count: 0,
          cumulative: 0,
          treeHash: null,
          lastReason: 'audit finding',
          priorVerdict: false,
          resolvedBefore: 0,
        },
      },
    ],
  ])('refuses a same-tree test_suite kickback before no-work-owed settlement when it is $0', async (_case, gates) => {
    const { root, statePath } = await fixture('completed');
    const currentTree = 'same-suite-tree';
    const treeSpy = vi.spyOn(projectPrelude, 'currentTreeHash').mockResolvedValue(currentTree);
    await writeLedger(root, { version: 1, gates });
    await writeFile(
      join(root, '.pipeline', 'build-outcome.json'),
      JSON.stringify({
        version: 1,
        records: [
          {
            outcome: 'no-movement',
            terminalOutcome: 'done',
            gate: 'test_suite',
            verdict: false,
            rung: { model: 'test-model', effort: 'medium' },
            treeBefore: currentTree,
            treeAfter: currentTree,
            headBefore: null,
            headAfter: null,
          },
        ],
      }),
    );

    try {
      await expect(observeSuiteNoOpRefusal(root, statePath)).resolves.toEqual([]);
      await expect(readVerdict(root, 'build')).resolves.not.toMatchObject({ outcome: 'no-work-owed' });
      await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).resolves.toContain(
        'test_suite kickback-to-build refused',
      );
      await expect(readFile(join(root, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('needs-human');
    } finally {
      treeSpy.mockRestore();
    }
  });

  // Covers: task:7
  it('dispatches BUILD when a test_suite no-op outcome belongs to a moved tree', async () => {
    const { root, statePath } = await fixture('completed');
    const treeSpy = vi.spyOn(projectPrelude, 'currentTreeHash').mockResolvedValue('current-suite-tree');
    await writeLedger(root, {
      version: 1,
      gates: {
        test_suite: {
          count: 0,
          cumulative: 0,
          treeHash: null,
          lastReason: 'suite failure',
          priorVerdict: false,
          resolvedBefore: 0,
        },
      },
    });
    await writeFile(
      join(root, '.pipeline', 'build-outcome.json'),
      JSON.stringify({
        version: 1,
        records: [
          {
            outcome: 'no-movement',
            terminalOutcome: 'done',
            gate: 'test_suite',
            verdict: false,
            rung: { model: 'test-model', effort: 'medium' },
            treeBefore: 'previous-tree',
            treeAfter: 'previous-tree',
            headBefore: null,
            headAfter: null,
          },
        ],
      }),
    );

    try {
      await expect(observeSuiteNoOpRefusal(root, statePath)).resolves.toEqual(['build']);
      await expect(readVerdict(root, 'build')).resolves.not.toMatchObject({ outcome: 'no-work-owed' });
    } finally {
      treeSpy.mockRestore();
    }
  });

  // Covers: task:7
  it('re-halts a cleared same-tree test_suite refusal without repeatedly dispatching BUILD', async () => {
    const { root, statePath } = await fixture('completed');
    const currentTree = 'cleared-suite-tree';
    const treeSpy = vi.spyOn(projectPrelude, 'currentTreeHash').mockResolvedValue(currentTree);
    await writeLedger(root, {
      version: 1,
      gates: {
        test_suite: {
          count: 0,
          cumulative: 0,
          treeHash: null,
          lastReason: 'suite failure',
          priorVerdict: false,
          resolvedBefore: 0,
        },
      },
    });
    await writeFile(
      join(root, '.pipeline', 'build-outcome.json'),
      JSON.stringify({
        version: 1,
        records: [
          {
            outcome: 'no-movement',
            terminalOutcome: 'done',
            gate: 'test_suite',
            verdict: false,
            rung: { model: 'test-model', effort: 'medium' },
            treeBefore: currentTree,
            treeAfter: currentTree,
            headBefore: null,
            headAfter: null,
          },
        ],
      }),
    );

    try {
      await expect(observeSuiteNoOpRefusal(root, statePath)).resolves.toEqual([]);
      await clearSuiteNoOpHalt(root);
      await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      const secondRun = await runClearedSuiteFailureCycle(root, statePath);
      expect(secondRun.calls.filter((step) => step === 'build')).toHaveLength(1);
      expect(secondRun.ensure).toHaveBeenCalledTimes(1);
      await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).resolves.toContain(
        'test_suite kickback-to-build refused',
      );
      await expect(readFile(join(root, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('needs-human');
    } finally {
      treeSpy.mockRestore();
    }
  });
});

/**
 * Asks the conductor's own BUILD obligation check, bound to `child` when the
 * feature is executing a stacked child, without dispatching anything.
 */
async function checkObligations(root: string, statePath: string, child?: number): Promise<NoWorkOwedResult> {
  const conductor = new Conductor({
    projectRoot: root,
    stateFilePath: statePath,
    mode: 'auto',
    verifyArtifacts: false,
    events: new ConductorEventEmitter(),
    stepRunner: { run: vi.fn(async () => ({ success: true })) },
  }) as unknown as {
    activeRegionChild?: ReturnType<typeof parseChildId>;
    checkBuildNoWorkOwed(state: object, completionContext: object): Promise<NoWorkOwedResult>;
  };
  if (child !== undefined) conductor.activeRegionChild = parseChildId(child);
  return conductor.checkBuildNoWorkOwed(
    { feature_desc: 'demo' },
    { projectRoot: root, planPath: join(root, '.docs', 'plans', 'demo.md') },
  );
}

async function writeLedger(root: string, ledger: object, child?: number): Promise<void> {
  const path = kickbackLedgerPathFor(root, child === undefined ? undefined : parseChildId(child));
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify(ledger));
}

const pendingRepair = { receiptId: 'receipt-1', taskIds: ['rem-1'], charges: { prd_audit: { laps: 1, growth: 0 } } };

describe('BUILD no-work-owed kickback-ledger obligations', () => {
  it.each([{ child: undefined }])(
    'owes no work when every task is complete and no ledger exists (child: $child)',
    async ({ child }) => {
      const { root, statePath } = await fixture('completed');

      await expect(checkObligations(root, statePath, child)).resolves.toEqual({ kind: 'no-work-owed' });
    },
  );

  it('treats unavailable stacked-child task membership as work present', async () => {
    const { root, statePath } = await fixture('completed');
    await expect(checkObligations(root, statePath, 2)).resolves.toEqual({
      kind: 'work-present',
      reasons: ['BUILD state was unreadable'],
    });
  });

  it('finds a feature-root repair receipt while a stacked child is active', async () => {
    const { root, statePath } = await fixture('completed');
    await writeLedger(root, { version: 1, gates: {}, pendingRepair });

    await expect(checkObligations(root, statePath, 2)).resolves.toEqual({
      kind: 'work-present',
      reasons: ['pending repair receipt-1'],
    });
  });

  it.each([{ child: undefined }, { child: 2 }])(
    'treats a malformed feature-root repair receipt as work present (child: $child)',
    async ({ child }) => {
      const { root, statePath } = await fixture('completed');
      await writeLedger(root, { version: 1, gates: {}, pendingRepair: { ...pendingRepair, taskIds: [] } });

      await expect(checkObligations(root, statePath, child)).resolves.toEqual({
        kind: 'work-present',
        reasons: ['BUILD state was unreadable'],
      });
    },
  );

  it.each([{ child: undefined }, { child: 2 }])(
    'treats a malformed gate entry in the active ledger as work present (child: $child)',
    async ({ child }) => {
      const { root, statePath } = await fixture('completed');
      await writeLedger(root, { version: 1, gates: { build_review: 'not-an-entry' } }, child);

      await expect(checkObligations(root, statePath, child)).resolves.toEqual({
        kind: 'work-present',
        reasons: ['BUILD state was unreadable'],
      });
    },
  );
});
