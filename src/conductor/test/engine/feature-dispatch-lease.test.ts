import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acquireFeatureDispatchLease,
  acquireMarkerMutationLock,
  type FeatureDispatchLeaseOwner,
} from '../../src/engine/feature-dispatch-lease.js';
import { writeHaltMarker } from '../../src/engine/halt-marker.js';

// Covers: task:1, task:rem-as-built-rem-as-built-13, task:rem-as-built-rem-as-built-15

const temporaryDirectories: string[] = [];

async function createRepository(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'feature-dispatch-lease-'));
  temporaryDirectories.push(directory);
  return directory;
}

function leasePath(repositoryRoot: string, slug = 'demo'): string {
  return join(repositoryRoot, '.daemon', 'leases', slug);
}

function ownerPath(repositoryRoot: string, slug = 'demo'): string {
  return join(leasePath(repositoryRoot, slug), 'owner.json');
}

function markerLockPath(repositoryRoot: string, slug = 'demo'): string {
  return join(repositoryRoot, '.daemon', 'marker-mutations', slug);
}

function markerOptions(processStarts: Record<number, string | undefined>, token: string, sleeps: number[] = []) {
  return {
    hostname: () => 'local-host',
    pid: 123,
    processStartTime: async (pid: number) => processStarts[pid],
    newToken: () => token,
    sleep: async (milliseconds: number) => {
      sleeps.push(milliseconds);
    },
  };
}

async function writeReclamationChain(path: string, length: number): Promise<Record<number, string | undefined>> {
  const processStarts: Record<number, string | undefined> = { 123: 'current-start' };
  let predecessor: string | undefined;
  for (let index = 0; index < length; index += 1) {
    const pid = 400 + index;
    const token = `dead-${index}`;
    processStarts[pid] = undefined;
    await writeFile(
      join(path, `.reclaiming-${predecessor ? Buffer.from(predecessor).toString('base64url') : 'ownerless'}`),
      JSON.stringify({ host: 'local-host', pid, processStartTime: `dead-${index}`, token, purpose: 'marker mutation' }),
    );
    predecessor = token;
  }
  return processStarts;
}

function leaseOptions(processStarts: Record<number, string | undefined>, token: string) {
  return {
    hostname: () => 'local-host',
    pid: 123,
    processStartTime: async (pid: number) => processStarts[pid],
    newToken: () => token,
  };
}

async function acquire(
  repositoryRoot: string,
  purpose: string,
  processStarts: Record<number, string | undefined> = { 123: 'current-start' },
  token = 'current-token',
) {
  return acquireFeatureDispatchLease(repositoryRoot, 'demo', purpose, leaseOptions(processStarts, token));
}

function expectAcquired(
  result: Awaited<ReturnType<typeof acquireFeatureDispatchLease>>,
): asserts result is Extract<Awaited<ReturnType<typeof acquireFeatureDispatchLease>>, { kind: 'acquired' }> {
  expect(result.kind).toBe('acquired');
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, {
        recursive: true,
        force: true,
      }),
    ),
  );
});

describe('feature dispatch lease', () => {
  describe('marker mutation lock', () => {
    it('reclaims a dead owner and records a full process identity', async () => {
      const repositoryRoot = await createRepository();
      const abandoned = await acquireMarkerMutationLock(repositoryRoot, 'demo', 0, {
        ...markerOptions({ 456: 'dead-start' }, 'dead-token'),
        pid: 456,
      });
      expect(abandoned).toBeDefined();

      const recovered = await acquireMarkerMutationLock(
        repositoryRoot,
        'demo',
        0,
        markerOptions({ 123: 'current-start', 456: undefined }, 'replacement-token'),
      );
      expect(recovered).toBeDefined();
      await expect(readFile(join(markerLockPath(repositoryRoot), 'marker-owner.json'), 'utf8')).resolves.toSatisfy(
        (text) => {
          expect(JSON.parse(text)).toMatchObject({
            pid: 123,
            processStartTime: 'current-start',
            token: 'replacement-token',
          });
          return true;
        },
      );
      await recovered?.release();
    });

    it('reclaims a reused pid but retains a live owner through bounded retries', async () => {
      const repositoryRoot = await createRepository();
      const held = await acquireMarkerMutationLock(
        repositoryRoot,
        'demo',
        0,
        markerOptions({ 123: 'old-start' }, 'old-token'),
      );
      expect(held).toBeDefined();
      const reclaimed = await acquireMarkerMutationLock(
        repositoryRoot,
        'demo',
        0,
        markerOptions({ 123: 'new-start' }, 'new-token'),
      );
      expect(reclaimed).toBeDefined();
      await reclaimed?.release();

      const live = await acquireMarkerMutationLock(
        repositoryRoot,
        'demo',
        0,
        markerOptions({ 123: 'live-start' }, 'live-token'),
      );
      expect(live).toBeDefined();
      const sleeps: number[] = [];
      await expect(
        acquireMarkerMutationLock(
          repositoryRoot,
          'demo',
          10,
          markerOptions({ 123: 'live-start' }, 'other-token', sleeps),
        ),
      ).resolves.toBeUndefined();
      expect(sleeps).toEqual([5, 5]);
      await live?.release();
    });

    it('reclaims an unreadable owner after the wait and only one contender wins', async () => {
      const repositoryRoot = await createRepository();
      await mkdir(markerLockPath(repositoryRoot), { recursive: true });
      await writeFile(join(markerLockPath(repositoryRoot), 'marker-owner.json'), 'not json');
      const [first, second] = await Promise.all([
        acquireMarkerMutationLock(repositoryRoot, 'demo', 0, markerOptions({ 123: 'start' }, 'first-token')),
        acquireMarkerMutationLock(repositoryRoot, 'demo', 0, markerOptions({ 123: 'start' }, 'second-token')),
      ]);
      expect([first, second].filter(Boolean)).toHaveLength(1);
      await first?.release();
      await second?.release();
    });

    it.each([
      [
        'a dead owner',
        JSON.stringify({
          host: 'local-host',
          pid: 456,
          processStartTime: 'dead',
          token: 'dead',
          purpose: 'marker mutation',
        }),
      ],
      ['a missing owner', undefined],
      ['an unreadable owner', 'not json'],
    ])('allows only one contender to reclaim %s after both observed it', async (_label, staleOwner) => {
      const repositoryRoot = await createRepository();
      const path = markerLockPath(repositoryRoot);
      await mkdir(path, { recursive: true });
      if (staleOwner !== undefined) await writeFile(join(path, 'marker-owner.json'), staleOwner);
      let arrived = 0;
      let markArrived!: () => void;
      const bothArrived = new Promise<void>((resolve) => {
        markArrived = resolve;
      });
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let releaseSecond!: () => void;
      const secondGate = new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      const contender = (pid: number, token: string, gate: Promise<void>) =>
        acquireMarkerMutationLock(repositoryRoot, 'demo', 0, {
          hostname: () => 'local-host',
          pid,
          newToken: () => token,
          processStartTime: async (candidate) => {
            const waitAt = staleOwner !== undefined && staleOwner !== 'not json' ? 456 : pid;
            if (candidate === waitAt) {
              arrived += 1;
              if (arrived === 2) markArrived();
              await gate;
              return candidate === pid ? `${token}-start` : undefined;
            }
            if (candidate === 123) return 'first-start';
            if (candidate === 124) return 'second-start';
            return undefined;
          },
        });
      const first = contender(123, 'first', firstGate);
      const second = contender(124, 'second', secondGate);
      await bothArrived;
      releaseFirst();
      const firstResult = await first;
      releaseSecond();
      const secondResult = await second;
      expect([firstResult, secondResult].filter(Boolean)).toHaveLength(1);
      const winner = firstResult ?? secondResult;
      await expect(readFile(join(path, 'marker-owner.json'), 'utf8')).resolves.toContain(
        firstResult ? 'first' : 'second',
      );
      await winner?.release();
    });

    it('recovers an interrupted reclamation claim before acquiring the lock', async () => {
      const repositoryRoot = await createRepository();
      const path = markerLockPath(repositoryRoot);
      await mkdir(path, { recursive: true });
      await writeFile(
        join(path, '.reclaiming-ownerless'),
        JSON.stringify({
          host: 'local-host',
          pid: 456,
          processStartTime: 'dead-start',
          token: 'dead',
          purpose: 'marker mutation',
        }),
      );
      await writeFile(join(path, 'marker-owner.json'), 'not json');

      const recovered = await acquireMarkerMutationLock(
        repositoryRoot,
        'demo',
        0,
        markerOptions({ 123: 'start', 456: undefined }, 'replacement'),
      );
      expect(recovered).toBeDefined();
      await recovered?.release();
    });

    it('follows successive dead reclamation claims without removing either claim in place', async () => {
      const repositoryRoot = await createRepository();
      const path = markerLockPath(repositoryRoot);
      const first = {
        host: 'local-host',
        pid: 456,
        processStartTime: 'first-start',
        token: 'first-claimant',
        purpose: 'marker mutation',
      };
      const second = {
        host: 'local-host',
        pid: 457,
        processStartTime: 'second-start',
        token: 'second-claimant',
        purpose: 'marker mutation',
      };
      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'marker-owner.json'), 'not json');
      await writeFile(join(path, '.reclaiming-ownerless'), JSON.stringify(first));
      await writeFile(
        join(path, `.reclaiming-${Buffer.from(first.token).toString('base64url')}`),
        JSON.stringify(second),
      );

      const recovered = await acquireMarkerMutationLock(
        repositoryRoot,
        'demo',
        0,
        markerOptions({ 123: 'start', 456: undefined, 457: undefined }, 'replacement'),
      );

      expect(recovered).toBeDefined();
      await expect(readFile(join(path, 'marker-owner.json'), 'utf8')).resolves.toContain('replacement');
      await recovered?.release();
    });

    it.each([8, 12])('recovers a chain of %i dead reclamation claims', async (length) => {
      const repositoryRoot = await createRepository();
      const path = markerLockPath(repositoryRoot);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'marker-owner.json'), 'not json');
      const starts = await writeReclamationChain(path, length);

      const recovered = await acquireMarkerMutationLock(
        repositoryRoot,
        'demo',
        0,
        markerOptions(starts, 'replacement'),
      );

      expect(recovered).toBeDefined();
      await recovered?.release();
    });

    it('does not displace a live claimant at the end of a long reclamation chain', async () => {
      const repositoryRoot = await createRepository();
      const path = markerLockPath(repositoryRoot);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'marker-owner.json'), 'not json');
      const starts = await writeReclamationChain(path, 12);
      starts[411] = 'dead-11';

      await expect(
        acquireMarkerMutationLock(repositoryRoot, 'demo', 0, markerOptions(starts, 'replacement')),
      ).resolves.toBeUndefined();
      await expect(readFile(join(path, 'marker-owner.json'), 'utf8')).resolves.toBe('not json');
    });

    it('keeps long dead-chain contenders exclusive and refuses a cyclic chain', async () => {
      const repositoryRoot = await createRepository();
      const path = markerLockPath(repositoryRoot);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'marker-owner.json'), 'not json');
      const starts = await writeReclamationChain(path, 12);
      const [first, second] = await Promise.all([
        acquireMarkerMutationLock(repositoryRoot, 'demo', 0, markerOptions(starts, 'first')),
        acquireMarkerMutationLock(repositoryRoot, 'demo', 0, markerOptions(starts, 'second')),
      ]);
      expect([first, second].filter(Boolean)).toHaveLength(1);
      await first?.release();
      await second?.release();

      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'marker-owner.json'), 'not json');
      const loop = {
        host: 'local-host',
        pid: 456,
        processStartTime: 'dead',
        token: 'loop',
        purpose: 'marker mutation',
      };
      await writeFile(join(path, '.reclaiming-ownerless'), JSON.stringify(loop));
      await writeFile(join(path, `.reclaiming-${Buffer.from(loop.token).toString('base64url')}`), JSON.stringify(loop));
      await expect(
        acquireMarkerMutationLock(
          repositoryRoot,
          'demo',
          0,
          markerOptions({ 123: 'current-start', 456: undefined }, 'replacement'),
        ),
      ).resolves.toBeUndefined();
    });

    it('does not displace a live reclamation claim', async () => {
      const repositoryRoot = await createRepository();
      const path = markerLockPath(repositoryRoot);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'marker-owner.json'), 'not json');
      const claimant = {
        host: 'local-host',
        pid: 456,
        processStartTime: 'live-start',
        token: 'reclaiming',
        purpose: 'marker mutation',
      };
      await writeFile(join(path, '.reclaiming-ownerless'), JSON.stringify(claimant));

      await expect(
        acquireMarkerMutationLock(
          repositoryRoot,
          'demo',
          0,
          markerOptions({ 123: 'start', 456: 'live-start' }, 'other'),
        ),
      ).resolves.toBeUndefined();
      await expect(readFile(join(path, '.reclaiming-ownerless'), 'utf8')).resolves.toBe(JSON.stringify(claimant));
    });

    it('acquires when a live owner releases during the bounded wait', async () => {
      const repositoryRoot = await createRepository();
      const held = await acquireMarkerMutationLock(repositoryRoot, 'demo', 0, markerOptions({ 123: 'start' }, 'held'));
      expect(held).toBeDefined();
      let released = false;
      const acquired = await acquireMarkerMutationLock(repositoryRoot, 'demo', 10, {
        ...markerOptions({ 123: 'start' }, 'waiting'),
        sleep: async () => {
          if (!released) {
            released = true;
            await held?.release();
          }
        },
      });
      expect(acquired).toBeDefined();
      await acquired?.release();
    });
  });

  it('writes the dispatch owner record for a free feature lease and removes it on release', async () => {
    const repositoryRoot = await createRepository();
    const acquired = await acquire(repositoryRoot, 'daemon dispatch');
    expectAcquired(acquired);

    await expect(readFile(ownerPath(repositoryRoot), 'utf8')).resolves.toSatisfy((serialized) => {
      expect(JSON.parse(serialized)).toEqual({
        host: 'local-host',
        pid: 123,
        processStartTime: 'current-start',
        token: 'current-token',
        purpose: 'daemon dispatch',
      } satisfies FeatureDispatchLeaseOwner);
      return true;
    });

    await expect(acquired.lease.release()).resolves.toEqual({ ok: true });
    await expect(readFile(ownerPath(repositoryRoot), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a live owner without changing its record', async () => {
    const repositoryRoot = await createRepository();
    const held = await acquire(repositoryRoot, 'operator stack land');
    expectAcquired(held);
    const before = await readFile(ownerPath(repositoryRoot), 'utf8');

    const refused = await acquire(repositoryRoot, 'daemon dispatch');

    expect(refused).toEqual({
      kind: 'live-owner',
      owner: {
        host: 'local-host',
        pid: 123,
        processStartTime: 'current-start',
        token: 'current-token',
        purpose: 'operator stack land',
      },
    });
    await expect(readFile(ownerPath(repositoryRoot), 'utf8')).resolves.toBe(before);
    await held.lease.release();
  });

  // Covers: task:rem-prd-audit-refusal-f9b2c713-a80e-45df-9685-626a7a7df4ac-2
  it('refuses a second dispatch acquisition while still publishing a halt marker for the live owner', async () => {
    const repositoryRoot = await createRepository();
    const dispatch = await acquire(repositoryRoot, 'daemon dispatch');
    expectAcquired(dispatch);

    await expect(acquire(repositoryRoot, 'halt marker write')).resolves.toMatchObject({
      kind: 'live-owner',
      owner: { purpose: 'daemon dispatch' },
    });
    await expect(readFile(ownerPath(repositoryRoot), 'utf8')).resolves.toContain('daemon dispatch');
    await expect(writeHaltMarker(repositoryRoot, 'operator intervention\n', 'needs-human')).resolves.toEqual({
      status: 'written',
    });
    await expect(readFile(join(repositoryRoot, '.pipeline', 'HALT'), 'utf8')).resolves.toBe('operator intervention\n');
    await expect(readFile(join(repositoryRoot, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('needs-human');

    await expect(dispatch.lease.release()).resolves.toEqual({ ok: true });
    await expect(readFile(ownerPath(repositoryRoot), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a second acquisition while this process owns the dispatch lease', async () => {
    const repositoryRoot = await createRepository();
    const dispatch = await acquire(repositoryRoot, 'daemon dispatch');
    expectAcquired(dispatch);

    await expect(
      acquireFeatureDispatchLease(
        repositoryRoot,
        'demo',
        'verified rebase recovery',
        leaseOptions({ 123: 'current-start' }, 'recovery-token'),
      ),
    ).resolves.toMatchObject({ kind: 'live-owner', owner: { purpose: 'daemon dispatch' } });
    await expect(readFile(ownerPath(repositoryRoot), 'utf8')).resolves.toContain('daemon dispatch');

    await dispatch.lease.release();
  });

  it('reclaims a lease from a dead pid', async () => {
    const repositoryRoot = await createRepository();
    const held = await acquireFeatureDispatchLease(repositoryRoot, 'demo', 'operator stack land', {
      ...leaseOptions({ 456: 'dead-owner-start' }, 'dead-owner-token'),
      pid: 456,
    });
    expectAcquired(held);

    const reclaimed = await acquire(
      repositoryRoot,
      'daemon dispatch',
      { 123: 'replacement-start' },
      'replacement-token',
    );
    expectAcquired(reclaimed);
    await expect(readFile(ownerPath(repositoryRoot), 'utf8')).resolves.toContain('replacement-token');
    await reclaimed.lease.release();
  });

  it('reclaims a lease from a reused pid with a different process start time', async () => {
    const repositoryRoot = await createRepository();
    const held = await acquire(repositoryRoot, 'operator stack land');
    expectAcquired(held);

    const reclaimed = await acquire(
      repositoryRoot,
      'daemon dispatch',
      { 123: 'replacement-start' },
      'replacement-token',
    );
    expectAcquired(reclaimed);
    await expect(readFile(ownerPath(repositoryRoot), 'utf8')).resolves.toContain('replacement-token');
    await reclaimed.lease.release();
  });

  it('refuses an unreadable owner record without reclaiming its lease', async () => {
    const repositoryRoot = await createRepository();
    const directory = leasePath(repositoryRoot);
    await mkdir(directory, { recursive: true });
    await writeFile(ownerPath(repositoryRoot), 'this is not json');
    const before = await readFile(ownerPath(repositoryRoot), 'utf8');

    const refused = await acquire(repositoryRoot, 'daemon dispatch');

    expect(refused).toEqual({ kind: 'unreadable-owner', leasePath: directory });
    await expect(readFile(ownerPath(repositoryRoot), 'utf8')).resolves.toBe(before);
  });
});
