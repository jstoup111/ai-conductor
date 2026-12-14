import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkNoWorkOwed, type NoWorkOwedReaders } from '../../src/engine/no-work-owed.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { isBuildEligibleActionCase } from '../../src/engine/remediation-case-effects.js';
import { RemediationCaseStore, remediationCaseStorePath } from '../../src/engine/remediation-case-store.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// Covers: task:1
describe('checkNoWorkOwed', () => {
  const child = parseChildId('3')!;
  const projectRoot = '/project';
  const planPath = '/project/.docs/plans/feature.md';

  function readers(overrides: Partial<NoWorkOwedReaders> = {}): NoWorkOwedReaders {
    return {
      checkCompletion: async () => ({ done: true }),
      readEligibleBuildCase: async () => null,
      readTasklessObligation: async () => null,
      readPendingRepair: async () => null,
      readPendingBuildKickback: async () => null,
      readRawTaskStatus: async () => null,
      readUncommittedCompletedTasks: async () => null,
      ...overrides,
    };
  }

  it('reports no-work-owed when BUILD is complete and every obligation is absent', async () => {
    await expect(checkNoWorkOwed({ projectRoot, planPath, activeChild: child, readers: readers() })).resolves.toEqual({
      kind: 'no-work-owed',
    });
  });

  it('reports the completion reason verbatim when BUILD is incomplete', async () => {
    await expect(
      checkNoWorkOwed({
        projectRoot,
        planPath,
        activeChild: child,
        readers: readers({ checkCompletion: async () => ({ done: false, reason: 'task 7 is pending' }) }),
      }),
    ).resolves.toEqual({ kind: 'work-present', reasons: ['task 7 is pending'] });
  });

  it('reports unreadable state when the completion reader throws', async () => {
    await expect(
      checkNoWorkOwed({
        projectRoot,
        readers: readers({
          checkCompletion: async () => {
            throw new Error('completion unreadable');
          },
        }),
      }),
    ).resolves.toEqual({ kind: 'work-present', reasons: ['BUILD state was unreadable'] });
  });

  it('checks raw task status before invoking completion', async () => {
    const calls: string[] = [];
    await expect(
      checkNoWorkOwed({
        projectRoot,
        completionContext: { planPath },
        readers: readers({
          readRawTaskStatus: async () => {
            calls.push('raw');
            return 'task-status.json is missing, unreadable, or has no usable task rows';
          },
          checkCompletion: async () => {
            calls.push('completion');
            return { done: true };
          },
        }),
      }),
    ).resolves.toEqual({
      kind: 'work-present',
      reasons: ['task-status.json is missing, unreadable, or has no usable task rows'],
    });
    expect(calls).toEqual(['raw']);
  });

  it('refuses to settle when a supplied completion context has no plan path', async () => {
    await expect(checkNoWorkOwed({ projectRoot, completionContext: {}, readers: readers() })).resolves.toEqual({
      kind: 'work-present',
      reasons: ['active BUILD plan is unresolved'],
    });
  });

  it('calls the completion reader for BUILD with the active child and plan path', async () => {
    let received: unknown;
    await checkNoWorkOwed({
      projectRoot,
      planPath,
      activeChild: child,
      readers: readers({
        checkCompletion: async (input) => {
          received = input;
          return { done: true };
        },
      }),
    });

    expect(received).toMatchObject({ projectRoot, step: 'build', activeChild: child, planPath });
  });

  it('does not write under the project root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'no-work-owed-'));

    await expect(checkNoWorkOwed({ projectRoot: root, readers: readers() })).resolves.toEqual({ kind: 'no-work-owed' });

    await expect(readdir(root)).resolves.toEqual([]);
  });

  // Covers: task:2
  it('reports work present for an eligible open remediation case from the production case store', async () => {
    const root = await mkdtemp(join(tmpdir(), 'no-work-owed-case-'));
    roots.push(root);
    const store = new RemediationCaseStore(root, { version: 'v1', repository: 'repo', feature: 'feature' }, { child });
    const seeded = await store.mutate(async (state) => ({
      value: undefined,
      nextState: {
        ...state,
        cases: [
          {
            id: 'case-pending-build',
            domain: 'build_review',
            disposition: 'act',
            priority: 'high',
            confidence: 'high',
            rationale: 'The repair remains owed.',
            resolution: 'open',
            sources: [
              { sourceId: 'testQuality:case-pending-build', outcome: 'acted', recordedAt: '2026-12-13T00:00:00.000Z' },
            ],
            effect: { id: 'effect-pending-build', kind: 'action', status: 'applied', workOrderId: 'repair-1' },
          },
        ],
      },
    }));
    expect(seeded).toMatchObject({ ok: true });

    await expect(
      checkNoWorkOwed({
        projectRoot: root,
        activeChild: child,
        readers: readers({
          readEligibleBuildCase: async () => {
            const state = await store.read();
            if (!state.ok) throw new Error(`case store ${state.reason}`);
            return state.state.cases.find(isBuildEligibleActionCase)?.id ?? null;
          },
        }),
      }),
    ).resolves.toEqual({ kind: 'work-present', reasons: ['case-pending-build'] });
  });

  // Covers: task:2
  it('reports work present for a hosted taskless obligation', async () => {
    await expect(
      checkNoWorkOwed({
        projectRoot,
        readers: readers({ readTasklessObligation: async () => 'taskless obligation on host 3' }),
      }),
    ).resolves.toEqual({ kind: 'work-present', reasons: ['taskless obligation on host 3'] });
  });

  // Covers: task:2
  it('reports work present for a pending repair receipt', async () => {
    await expect(
      checkNoWorkOwed({
        projectRoot,
        readers: readers({ readPendingRepair: async () => 'pending repair receipt-7' }),
      }),
    ).resolves.toEqual({ kind: 'work-present', reasons: ['pending repair receipt-7'] });
  });

  // Covers: task:2
  it('reports work present for a gate kickback pending against BUILD', async () => {
    await expect(
      checkNoWorkOwed({
        projectRoot,
        readers: readers({ readPendingBuildKickback: async () => 'test_suite kickback pending' }),
      }),
    ).resolves.toEqual({ kind: 'work-present', reasons: ['test_suite kickback pending'] });
  });

  // Covers: task:2
  it('reports unreadable state when an obligation reader throws', async () => {
    await expect(
      checkNoWorkOwed({
        projectRoot,
        readers: readers({
          readPendingRepair: async () => {
            throw new Error('ledger unreadable');
          },
        }),
      }),
    ).resolves.toEqual({ kind: 'work-present', reasons: ['BUILD state was unreadable'] });
  });

  // Covers: task:2
  it('reports unreadable state when the production case store returns not-ok', async () => {
    const root = await mkdtemp(join(tmpdir(), 'no-work-owed-unreadable-case-'));
    roots.push(root);
    const store = new RemediationCaseStore(root, { version: 'v1', repository: 'repo', feature: 'feature' }, { child });
    const storePath = remediationCaseStorePath(root, child);
    await mkdir(dirname(storePath), { recursive: true });
    await writeFile(storePath, '{not json');

    await expect(
      checkNoWorkOwed({
        projectRoot: root,
        activeChild: child,
        readers: readers({
          readEligibleBuildCase: async () => {
            const state = await store.read();
            if (!state.ok) throw new Error(`case store ${state.reason}`);
            return null;
          },
        }),
      }),
    ).resolves.toEqual({ kind: 'work-present', reasons: ['BUILD state was unreadable'] });
  });
});
