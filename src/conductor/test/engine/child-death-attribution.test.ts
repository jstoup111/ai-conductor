// Covers: task:5, task:6
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { createChildProcessFeatureExecutor, type ForkedExecutor } from '../../src/engine/child-feature-executor.js';
import type { WorkOrder } from '../../src/engine/work-order.js';

const version = '20261214T000000Z-aaaaaaaaaaaa' as WorkOrder['engineVersionId'];
const order: WorkOrder = {
  schemaVersion: 1,
  repository: 'repo',
  slug: 'memory-feature',
  baseSha: 'a'.repeat(40),
  engineVersionId: version,
  manifest: [],
};
let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function exited(
  code: number | null,
  signal: NodeJS.Signals | null,
  evidence:
    | { kind: 'evidence'; killer: 'kernel'; memoryKb: number }
    | { kind: 'none' }
    | { kind: 'unreadable'; reason: string },
  latest: { rss: number; at: Date } | null = { rss: 512 * 1024 * 1024, at: new Date('2026-12-14T00:00:01.000Z') },
) {
  root = await mkdtemp(join(tmpdir(), 'child-death-'));
  let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
  const events = new ConductorEventEmitter();
  const deaths: Record<string, unknown>[] = [];
  events.on('process_death_attributed', (event) => {
    deaths.push(event as Record<string, unknown>);
  });
  const fork: ForkedExecutor = {
    pid: 4242,
    send: () => true,
    on: () => fork,
    once: (_event, listener) => {
      onExit = listener;
      return fork;
    },
    kill: () => true,
  };
  const executor = createChildProcessFeatureExecutor({
    projectRoot: root,
    engineDirForOrder: () => '/engine',
    supervisorEngineVersionId: version,
    rootEvents: events,
    attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
    fork: () => fork,
    readOomEvidence: vi.fn(async () => evidence),
    latestMemory: () => latest ?? undefined,
  });
  const execution = executor.execute(order);
  await vi.waitFor(() => expect(onExit).toBeTypeOf('function'));
  onExit!(code, signal);
  return { outcome: await execution, deaths };
}

describe('executor child death attribution', () => {
  it('records a kernel OOM kill with the final sample and makes the outcome actionable', async () => {
    const { outcome, deaths } = await exited(null, 'SIGKILL', {
      kind: 'evidence',
      killer: 'kernel',
      memoryKb: 768 * 1024,
    });
    expect(deaths).toEqual([
      expect.objectContaining({
        process: 'executor-child',
        pid: 4242,
        slug: 'memory-feature',
        signal: 'SIGKILL',
        cause: 'oom-kill',
        killer: 'kernel',
        lastRss: 512 * 1024 * 1024,
        lastRssAt: '2026-12-14T00:00:01.000Z',
        oomRss: 768 * 1024 * 1024,
      }),
    ]);
    expect(outcome).toEqual(
      expect.objectContaining({
        status: 'error',
        reason: expect.stringContaining(
          'kernel out-of-memory killer killed executor; last observed resident memory 536870912',
        ),
      }),
    );
  });

  it.each([
    { code: 134, signal: null },
    { code: null, signal: 'SIGABRT' as NodeJS.Signals },
  ])('attributes V8 heap exhaustion for code $code / $signal', async ({ code, signal }) => {
    const { outcome, deaths } = await exited(code, signal, { kind: 'none' });
    expect(deaths).toEqual([
      expect.objectContaining({
        process: 'executor-child',
        pid: 4242,
        slug: 'memory-feature',
        cause: 'heap-exhaustion',
        code,
        signal,
        lastRss: 512 * 1024 * 1024,
        lastRssAt: '2026-12-14T00:00:01.000Z',
      }),
    ]);
    expect(outcome).toEqual(
      expect.objectContaining({ status: 'error', reason: 'executor exited from V8 heap exhaustion' }),
    );
  });

  it.each([
    [{ kind: 'none' } as const, 'unexplained', undefined],
    [{ kind: 'unreadable', reason: 'journal reader is missing' } as const, 'unconfirmed', 'journal reader is missing'],
  ])('degrades an unrequested SIGKILL to %s evidence without inventing a killer', async (evidence, cause, reason) => {
    const { outcome, deaths } = await exited(null, 'SIGKILL', evidence);
    expect(deaths).toEqual([expect.objectContaining({ cause, ...(reason === undefined ? {} : { reason }) })]);
    expect(deaths[0]).not.toHaveProperty('killer');
    expect(outcome).toEqual(
      expect.objectContaining({
        status: 'error',
        reason: expect.stringMatching(/signal SIGKILL.*last observed resident memory 536870912/),
      }),
    );
  });

  it.each([{ kind: 'evidence', killer: 'kernel', memoryKb: 1 } as const, { kind: 'none' } as const])(
    'omits memory when no sample exists',
    async (evidence) => {
      const { deaths, outcome } = await exited(null, 'SIGKILL', evidence, null);
      expect(deaths[0]).not.toHaveProperty('lastRss');
      expect(deaths[0]).not.toHaveProperty('lastRssAt');
      expect(outcome.reason).not.toContain('last observed resident memory');
    },
  );
});
