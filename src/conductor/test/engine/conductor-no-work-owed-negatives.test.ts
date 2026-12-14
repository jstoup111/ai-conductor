// Covers: task:6
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Conductor, type StepRunner } from '../../src/engine/conductor.js';
import { publishBuildReviewWorkOrder } from '../../src/engine/build-review-work-order.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { kickbackLedgerPathFor } from '../../src/engine/kickback-ledger.js';
import type { NoWorkOwedResult } from '../../src/engine/no-work-owed.js';
import { RemediationCaseStore } from '../../src/engine/remediation-case-store.js';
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
