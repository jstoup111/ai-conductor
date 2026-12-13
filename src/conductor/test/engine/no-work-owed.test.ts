import { describe, expect, it } from 'vitest';
import { mkdtemp, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  checkNoWorkOwed,
  type NoWorkOwedReaders,
} from '../../src/engine/no-work-owed.js';
import { parseChildId } from '../../src/engine/child-context.js';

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
      ...overrides,
    };
  }

  it('reports no-work-owed when BUILD is complete and every obligation is absent', async () => {
    await expect(checkNoWorkOwed({ projectRoot, planPath, activeChild: child, readers: readers() }))
      .resolves.toEqual({ kind: 'no-work-owed' });
  });

  it('reports the completion reason verbatim when BUILD is incomplete', async () => {
    await expect(checkNoWorkOwed({
      projectRoot,
      planPath,
      activeChild: child,
      readers: readers({ checkCompletion: async () => ({ done: false, reason: 'task 7 is pending' }) }),
    })).resolves.toEqual({ kind: 'work-present', reasons: ['task 7 is pending'] });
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

    await expect(checkNoWorkOwed({ projectRoot: root, readers: readers() }))
      .resolves.toEqual({ kind: 'no-work-owed' });

    await expect(readdir(root)).resolves.toEqual([]);
  });
});
