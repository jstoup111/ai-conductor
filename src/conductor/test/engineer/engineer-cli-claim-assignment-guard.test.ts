import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { dispatchEngineer, type DispatchEngineerOpts } from '../../src/engine/engineer-cli.js';
import { createLedger, type LedgerEntry } from '../../src/engine/engineer/intake/ledger.js';
import { createFileQueue } from '../../src/engine/engineer/intake/queue.js';
import type { Envelope } from '../../src/engine/engineer/intake/port.js';
import { claimAssignmentFixture } from '../engine/engineer/intake/_acceptance-helpers.js';

const SOURCE = 'github-issues';
let workDir: string;
let engineerDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'claim-assignment-guard-'));
  engineerDir = join(workDir, 'engineer');
  await mkdir(engineerDir, { recursive: true });
});

afterEach(async () => rm(workDir, { recursive: true, force: true }));

function makeGh(
  assignees: Record<string, Array<{ login: string }>>,
  states: Record<string, 'OPEN' | 'CLOSED'> = {},
  calls?: string[][],
  assigneeReadResults: Record<string, string | Error> = {},
) {
  return async (args: string[]) => {
    calls?.push(args);
    if (args[0] === 'issue' && args[1] === 'view') {
      const number = String(args[2]);
      const json = args[args.indexOf('--json') + 1];
      if (json === 'assignees') {
        const result = assigneeReadResults[number];
        if (result instanceof Error) throw result;
        return { stdout: result ?? JSON.stringify({ assignees: assignees[number] ?? [] }) };
      }
      if (json === 'state') return { stdout: states[number] ?? 'OPEN' };
    }
    if (args[0] === 'issue' && args[1] === 'list') return { stdout: '[]' };
    if (args[0] === 'api') return { stdout: '[]' };
    return { stdout: '{}' };
  };
}

function envelope(number: number, receivedAt = '2026-11-01T00:00:00.000Z'): Envelope {
  return {
    id: `env-${number}`,
    source: SOURCE,
    sourceRef: `o/a#${number}`,
    text: `issue ${number}`,
    status: 'pending',
    receivedAt,
  };
}

async function seed(
  item: Envelope,
): Promise<{ queue: ReturnType<typeof createFileQueue>; ledger: ReturnType<typeof createLedger> }> {
  const queue = createFileQueue(join(engineerDir, 'inbox'));
  const ledger = createLedger(join(engineerDir, 'ledger.json'));
  await ledger.record({ source: item.source, sourceRef: item.sourceRef });
  await queue.enqueue(item);
  return { queue, ledger };
}

function capture(gh: Awaited<ReturnType<typeof makeGh>>) {
  const out: string[] = [];
  const err: string[] = [];
  const assignment = claimAssignmentFixture({ owner: { resolved: true, id: 'owner' } });
  const opts: DispatchEngineerOpts = {
    engineerDir,
    gh,
    intakeResolveActor: assignment.intakeResolveActor,
    print: (line) => out.push(line),
    printErr: (line) => err.push(line),
  };
  return { out, err, opts };
}

function isGithubWrite(args: string[]): boolean {
  if (args[0] === 'issue' && ['comment', 'edit', 'close'].includes(args[1] ?? '')) return true;
  if (args[0] !== 'api') return false;
  const method = args.indexOf('--method');
  return method >= 0 && ['POST', 'PUT', 'PATCH', 'DELETE'].includes((args[method + 1] ?? '').toUpperCase());
}

// Covers: task:1
describe('engineer claim assignment guard', () => {
  it('keeps a lone unassigned open issue pending without creating a claim record', async () => {
    const item = envelope(1);
    const { queue, ledger } = await seed(item);
    const before = await ledger.get(SOURCE, item.sourceRef);
    const { out, err, opts } = capture(makeGh({ '1': [{ login: 'someone-else' }] }));

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(out).toEqual([JSON.stringify({ kind: 'claim', empty: true })]);
    expect(err).toEqual(['Skipped o/a#1: not assigned to machine owner owner']);
    expect(await ledger.get(SOURCE, item.sourceRef)).toMatchObject({ status: 'pending', attempts: before?.attempts });
    expect(await queue.list()).toEqual([item]);
    expect(await queue.listClaimed()).toEqual([]);
    await expect(
      import('node:fs/promises').then(({ access }) => access(join(engineerDir, 'claims', 'o-a-1.json'))),
    ).rejects.toThrow();
  });

  it('continues past an unassigned issue and serves a later assigned issue', async () => {
    const first = envelope(1, '2026-11-01T00:00:00.000Z');
    const second = envelope(2, '2026-11-02T00:00:00.000Z');
    await seed(first);
    const queue = createFileQueue(join(engineerDir, 'inbox'));
    const ledger = createLedger(join(engineerDir, 'ledger.json'));
    await ledger.record({ source: second.source, sourceRef: second.sourceRef });
    await queue.enqueue(second);
    const { out, err, opts } = capture(makeGh({ '1': [{ login: 'someone-else' }], '2': [{ login: 'owner' }] }));

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(JSON.parse(out[0])).toMatchObject({ kind: 'claim', sourceRef: second.sourceRef });
    expect(err).toContain('Skipped o/a#1: not assigned to machine owner owner');
    expect(await queue.list()).toEqual([first]);
  });

  it('drops a closed unassigned issue before considering assignment', async () => {
    const item = envelope(1);
    const { queue, ledger } = await seed(item);
    const { out, err, opts } = capture(makeGh({ '1': [] }, { '1': 'CLOSED' }));

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(out).toEqual([JSON.stringify({ kind: 'claim', empty: true })]);
    expect(err).toContain('Dropped closed issue o/a#1');
    expect(err.some((line) => line.includes('not assigned'))).toBe(false);
    expect(await ledger.get(SOURCE, item.sourceRef)).toBeUndefined();
    expect(await queue.list()).toEqual([]);
  });

  it('keeps a reaped stale claimed issue pending when it is no longer assigned', async () => {
    const item = envelope(1);
    const ledgerPath = join(engineerDir, 'ledger.json');
    const stale: LedgerEntry = {
      source: SOURCE,
      sourceRef: item.sourceRef,
      status: 'claimed',
      attempts: 4,
      capturedAt: '2026-10-01T00:00:00.000Z',
      lastSeenAt: '2026-10-01T00:00:00.000Z',
    };
    await writeFile(ledgerPath, JSON.stringify({ [`${SOURCE}\0${item.sourceRef}`]: stale }), 'utf8');
    const { out, err, opts } = capture(makeGh({ '1': [{ login: 'someone-else' }] }));

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(out).toEqual([JSON.stringify({ kind: 'claim', empty: true })]);
    expect(err).toContain('Skipped o/a#1: not assigned to machine owner owner');
    expect((await createLedger(ledgerPath).get(SOURCE, item.sourceRef))?.status).toBe('pending');
    expect((await createFileQueue(join(engineerDir, 'inbox')).list()).map((entry) => entry.sourceRef)).toEqual([
      item.sourceRef,
    ]);
  });

  it.each([
    ['unclaim', { kind: 'unclaim', sourceRef: 'o/a#1' } as const],
    ['requeue --stale', { kind: 'requeue', stale: true } as const],
  ])('keeps an unassigned issue pending after %s recovery', async (_name, recovery) => {
    const item = envelope(1);
    const ledgerPath = join(engineerDir, 'ledger.json');
    const claimed: LedgerEntry = {
      source: SOURCE,
      sourceRef: item.sourceRef,
      status: 'claimed',
      attempts: 2,
      capturedAt: '2026-10-01T00:00:00.000Z',
      lastSeenAt: '2026-10-01T00:00:00.000Z',
    };
    await writeFile(ledgerPath, JSON.stringify({ [`${SOURCE}\0${item.sourceRef}`]: claimed }), 'utf8');
    const gh = makeGh({ '1': [{ login: 'someone-else' }] });
    const recovered = capture(gh);
    expect(await dispatchEngineer(recovery, recovered.opts)).toBe(0);

    const claimedAgain = capture(gh);
    expect(await dispatchEngineer({ kind: 'claim' }, claimedAgain.opts)).toBe(0);
    expect(claimedAgain.out).toEqual([JSON.stringify({ kind: 'claim', empty: true })]);
    expect(claimedAgain.err).toContain('Skipped o/a#1: not assigned to machine owner owner');
    expect(await createLedger(ledgerPath).get(SOURCE, item.sourceRef)).toMatchObject({
      status: 'pending',
      attempts: 3,
    });
    expect((await createFileQueue(join(engineerDir, 'inbox')).list()).map((entry) => entry.sourceRef)).toEqual([
      item.sourceRef,
    ]);
  });

  // Covers: task:2
  it('serves an issue after its assignment changes to the machine owner', async () => {
    const item = envelope(1);
    const { ledger } = await seed(item);
    const assignees: Record<string, Array<{ login: string }>> = { '1': [{ login: 'someone-else' }] };
    const { out, opts } = capture(makeGh(assignees));

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(out).toEqual([JSON.stringify({ kind: 'claim', empty: true })]);
    expect((await ledger.get(SOURCE, item.sourceRef))?.status).toBe('pending');

    assignees['1'] = [{ login: 'owner' }];
    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(JSON.parse(out[1])).toMatchObject({
      kind: 'claim',
      text: item.text,
      source: item.source,
      sourceRef: item.sourceRef,
    });
    expect((await ledger.get(SOURCE, item.sourceRef))?.status).toBe('claimed');
  });

  it('serves an issue co-assigned to the machine owner', async () => {
    const item = envelope(1);
    await seed(item);
    const { out, opts } = capture(makeGh({ '1': [{ login: 'someone-else' }, { login: 'owner' }] }));

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(JSON.parse(out[0])).toMatchObject({ kind: 'claim', sourceRef: item.sourceRef });
  });

  it('matches the machine owner case-insensitively', async () => {
    const item = envelope(1);
    await seed(item);
    const { out, opts } = capture(makeGh({ '1': [{ login: 'Owner' }] }));
    opts.intakeResolveActor = async () => ({ resolved: true, id: 'OWNER' });

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(JSON.parse(out[0])).toMatchObject({ kind: 'claim', sourceRef: item.sourceRef });
  });

  it('preserves the established served-claim, ledger, and claim-record shapes', async () => {
    const item = envelope(1);
    const { ledger } = await seed(item);
    const before = await ledger.get(SOURCE, item.sourceRef);
    const { out, err, opts } = capture(makeGh({ '1': [{ login: 'owner' }] }));

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(JSON.parse(out[0])).toEqual({
      kind: 'claim',
      text: item.text,
      body: item.text,
      source: item.source,
      sourceRef: item.sourceRef,
      inbound: item.inbound,
    });
    const claimed = await ledger.get(SOURCE, item.sourceRef);
    expect(claimed).toEqual({ ...before, status: 'claimed', lastSeenAt: expect.any(String) });
    await expect(
      import('node:fs/promises').then(({ readFile }) => readFile(join(engineerDir, 'claims', 'o-a-1.json'), 'utf8')),
    ).resolves.toBe(JSON.stringify({ sourceRef: item.sourceRef, body: item.text, inbound: item.inbound }));
    expect(err.some((line) => line.includes('not assigned') || line.includes('assignment unknown'))).toBe(false);
  });

  it('serves a claude-session envelope without reading GitHub assignees', async () => {
    const item = { ...envelope(9), source: 'claude-session' };
    const queue = createFileQueue(join(engineerDir, 'inbox'));
    await queue.enqueue(item);
    const calls: string[][] = [];
    const { out, err, opts } = capture(makeGh({ '9': [] }, {}, calls));

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(JSON.parse(out[0])).toMatchObject({
      kind: 'claim',
      text: item.text,
      source: item.source,
      sourceRef: item.sourceRef,
    });
    expect(err).toEqual([]);
    expect(calls.some((args) => args[args.indexOf('--json') + 1] === 'assignees')).toBe(false);
  });

  // Covers: task:3
  it.each([
    ['a throwing assignees read', new Error('gh unavailable')],
    ['an assignee without a login', JSON.stringify({ assignees: [{ name: 'x' }] })],
    ['a non-JSON assignees response', 'OPEN'],
  ])('keeps an issue pending when assignment is unknown from %s', async (_name, assigneeReadResult) => {
    const item = envelope(1);
    const { queue, ledger } = await seed(item);
    const before = await ledger.get(SOURCE, item.sourceRef);
    const calls: string[][] = [];
    const { out, err, opts } = capture(makeGh({}, {}, calls, { '1': assigneeReadResult }));

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(out).toEqual([JSON.stringify({ kind: 'claim', empty: true })]);
    expect(err).toEqual(['Skipped o/a#1: assignment unknown (assignees read failed)']);
    expect(await ledger.get(SOURCE, item.sourceRef)).toMatchObject({ status: 'pending', attempts: before?.attempts });
    expect(await queue.list()).toEqual([item]);
    expect(calls.some(isGithubWrite)).toBe(false);
  });

  it('keeps an issue pending when the default machine owner resolver is unresolved', async () => {
    const item = envelope(1);
    const { queue, ledger } = await seed(item);
    const before = await ledger.get(SOURCE, item.sourceRef);
    const calls: string[][] = [];
    const baseGh = makeGh({ '1': [{ login: 'owner' }] }, {}, calls);
    const gh = async (args: string[]) => {
      if (args[0] === 'api' && args[1] === 'user') {
        calls.push(args);
        throw new Error('not authenticated');
      }
      return baseGh(args);
    };
    const { out, err, opts } = capture(gh);
    opts.intakeResolveActor = undefined;
    const priorConfigDir = process.env.AI_CONDUCTOR_USER_CONFIG_DIR;
    const configDir = join(workDir, 'empty-user-config');
    process.env.AI_CONDUCTOR_USER_CONFIG_DIR = configDir;
    try {
      expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    } finally {
      if (priorConfigDir === undefined) delete process.env.AI_CONDUCTOR_USER_CONFIG_DIR;
      else process.env.AI_CONDUCTOR_USER_CONFIG_DIR = priorConfigDir;
    }

    expect(out).toEqual([JSON.stringify({ kind: 'claim', empty: true })]);
    expect(err).toEqual(['Skipped o/a#1: assignment unknown (machine owner unresolved)']);
    expect(await ledger.get(SOURCE, item.sourceRef)).toMatchObject({ status: 'pending', attempts: before?.attempts });
    expect(await queue.list()).toEqual([item]);
    expect(calls.some(isGithubWrite)).toBe(false);
    expect(calls.some((args) => args[0] === 'api' && args[1] === 'user')).toBe(true);
  });

  it('serves an issue after an unreadable assignment becomes readable', async () => {
    const item = envelope(1);
    const { ledger } = await seed(item);
    const assigneeReadResults: Record<string, string | Error> = { '1': new Error('gh unavailable') };
    const { out, err, opts } = capture(makeGh({ '1': [{ login: 'owner' }] }, {}, undefined, assigneeReadResults));

    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(out).toEqual([JSON.stringify({ kind: 'claim', empty: true })]);
    expect(err).toEqual(['Skipped o/a#1: assignment unknown (assignees read failed)']);
    expect((await ledger.get(SOURCE, item.sourceRef))?.status).toBe('pending');

    delete assigneeReadResults['1'];
    expect(await dispatchEngineer({ kind: 'claim' }, opts)).toBe(0);
    expect(JSON.parse(out[1])).toMatchObject({ kind: 'claim', sourceRef: item.sourceRef });
    expect((await ledger.get(SOURCE, item.sourceRef))?.status).toBe('claimed');
  });
});
