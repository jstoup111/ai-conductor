// Covers: task:3, task:4, task:rem-prd-audit-4a, task:rem-prd-audit-4b, task:rem-as-built-rem-as-built-4c, task:rem-as-built-rem-as-built-4d
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, open, readdir, readFile, rename, rmdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SpoolStore, type SpoolFilesystem } from '../../../src/engine/otel/spool-store.js';

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'otel-spool-store-'));
  directories.push(directory);
  return directory;
}

function filesystem(overrides: Partial<SpoolFilesystem> = {}): SpoolFilesystem {
  return {
    mkdir: (path, options) => import('node:fs/promises').then((fs) => fs.mkdir(path, options)),
    open,
    readdir,
    readFile,
    rename,
    rmdir,
    rm,
    stat,
    ...overrides,
  };
}

function owner(pid: number, token: string): string {
  return JSON.stringify({ pid, token, createdAt: 0 });
}

function ownerEntry(pid: number, token: string): string {
  return `owner-${pid}-${token}`;
}

async function seedCapLock(directory: string, pid: number, token: string): Promise<string> {
  const lockPath = join(directory, '.cap.lock');
  await mkdir(lockPath, { recursive: true });
  await writeFile(join(lockPath, ownerEntry(pid, token)), owner(pid, token));
  return lockPath;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('SpoolStore', () => {
  it('fsyncs a temporary batch before atomically publishing its complete protobuf body', async () => {
    const directory = await temporaryDirectory();
    const events: string[] = [];
    const store = new SpoolStore(directory, {
      filesystem: filesystem({
        open: async (path, flags) => {
          const handle = await open(path, flags);
          return {
            writeFile: handle.writeFile.bind(handle),
            sync: async () => {
              events.push('sync');
              await handle.sync();
            },
            close: handle.close.bind(handle),
          };
        },
        rename: async (source, destination) => {
          events.push('rename');
          await rename(source, destination);
        },
      }),
    });
    const body = Buffer.from([0x0a, 0x02, 0x08, 0x01]);

    const batch = await store.write('traces', body);

    expect({ events, bytes: await readFile(batch.path), name: batch.name.endsWith('.pb') }).toEqual({
      events: ['sync', 'rename'],
      bytes: body,
      name: true,
    });
  });

  it('removes its temporary file and does not expose a final protobuf file when publication rename fails', async () => {
    const directory = await temporaryDirectory();
    const store = new SpoolStore(directory, {
      filesystem: filesystem({
        rename: vi.fn(async () => {
          throw new Error('rename failed');
        }),
      }),
    });

    await expect(store.write('metrics', Buffer.from('metric-batch'))).rejects.toThrow('rename failed');

    expect({
      listed: await store.list('metrics'),
      files: await readdir(join(directory, 'metrics')),
    }).toEqual({ listed: [], files: [] });
  });

  it('removes stale temporary files during a capped write without disturbing a fresh writer', async () => {
    const directory = await temporaryDirectory();
    const now = 1_727_000_000_000;
    const traces = join(directory, 'traces');
    await new SpoolStore(directory, { maxBytes: 1024, now: () => now }).write('traces', Buffer.from('seed'));
    const stale = join(traces, 'crashed.tmp');
    const fresh = join(traces, 'writer-in-flight.tmp');
    await open(stale, 'w').then((handle) => handle.close());
    await open(fresh, 'w').then((handle) => handle.close());
    await utimes(stale, (now - 60_001) / 1000, (now - 60_001) / 1000);
    await utimes(fresh, now / 1000, now / 1000);

    await new SpoolStore(directory, { maxBytes: 1024, now: () => now }).write('traces', Buffer.from('next'));

    await expect(readdir(traces)).resolves.toEqual(expect.arrayContaining(['writer-in-flight.tmp']));
    await expect(readdir(traces)).resolves.not.toContain('crashed.tmp');
  });

  it('keeps same-millisecond writes from independent stores distinct and intact', async () => {
    const directory = await temporaryDirectory();
    const fixedNow = () => 1_727_000_000_000;
    const first = new SpoolStore(directory, { now: fixedNow });
    const second = new SpoolStore(directory, { now: fixedNow });

    await Promise.all([
      first.write('traces', Buffer.from('first-batch')),
      second.write('traces', Buffer.from('second-batch')),
    ]);
    const batches = await first.list('traces');

    expect({
      names: new Set(batches.map((batch) => batch.name)).size,
      bodies: await Promise.all(batches.map((batch) => first.read(batch))),
    }).toEqual({ names: 2, bodies: expect.arrayContaining([Buffer.from('first-batch'), Buffer.from('second-batch')]) });
  });

  it('lists only final protobuf batches oldest-first, deletes one, and totals remaining bytes', async () => {
    const directory = await temporaryDirectory();
    let now = 1_727_000_000_000;
    const store = new SpoolStore(directory, { now: () => now });
    const oldest = await store.write('traces', Buffer.from('old'));
    now += 1;
    const newest = await store.write('traces', Buffer.from('newer'));
    await open(join(directory, 'traces', 'ignored.tmp'), 'w').then((handle) => handle.close());

    const beforeDelete = await store.list('traces');
    await store.delete(oldest);

    expect({
      beforeDelete: beforeDelete.map((batch) => batch.name),
      listed: (await store.list('traces')).map((batch) => batch.name),
      totalBytes: await store.totalBytes('traces'),
    }).toEqual({
      beforeDelete: [oldest.name, newest.name],
      listed: [newest.name],
      totalBytes: Buffer.byteLength('newer'),
    });
  });

  it('evicts the oldest batches and reports their item counts when a write exceeds the byte cap', async () => {
    const directory = await temporaryDirectory();
    let now = 1_727_000_000_000;
    const store = new SpoolStore(directory, { maxBytes: 1_048_576, now: () => now });
    await store.write('traces', Buffer.alloc(524_288), 2);
    now += 1;
    const retained = await store.write('traces', Buffer.alloc(524_288));
    now += 1;
    const result = await store.write('traces', Buffer.alloc(102_400), 7);
    if (result.rejectedOversize) throw new Error('expected the batch to be stored');

    expect({
      result: { evictedBatches: result.evictedBatches, evictedItems: result.evictedItems },
      names: (await store.list('traces')).map((batch) => batch.name),
      totalBytes: await store.totalBytes('traces'),
    }).toEqual({
      result: { evictedBatches: 1, evictedItems: 2 },
      names: [retained.name, result.name],
      totalBytes: 626_688,
    });
  });

  it('rejects an oversize batch with its item count without changing retained files', async () => {
    const directory = await temporaryDirectory();
    const store = new SpoolStore(directory, { maxBytes: 1_048_576 });
    const retained = await store.write('metrics', Buffer.from('retained'));
    const result = await store.write('metrics', Buffer.alloc(2_097_152), 11);

    expect({
      result: { rejectedOversize: result.rejectedOversize, rejectedItems: result.rejectedItems },
      batches: (await store.list('metrics')).map((batch) => batch.name),
      body: await store.read(retained),
    }).toEqual({
      result: { rejectedOversize: true, rejectedItems: 11 },
      batches: [retained.name],
      body: Buffer.from('retained'),
    });
  });

  it('reclaims a cap lock held by a dead writer so trace and metric writers both complete', async () => {
    const directory = await temporaryDirectory();
    await mkdir(directory, { recursive: true });
    await seedCapLock(directory, 41_001, 'dead-cap-owner');
    const store = new SpoolStore(directory, {
      maxBytes: 1024,
      isProcessAlive: (pid) => pid !== 41_001,
    });

    await expect(
      Promise.all([store.write('traces', Buffer.from('span')), store.write('metrics', Buffer.from('metric'))]),
    ).resolves.toHaveLength(2);

    await expect(Promise.all([store.list('traces'), store.list('metrics')])).resolves.toEqual([
      [expect.objectContaining({ size: 4 })],
      [expect.objectContaining({ size: 6 })],
    ]);
    await expect(readdir(join(directory, '.cap.lock'))).resolves.toEqual([]);
  });

  it('bounds acquisition when a cap lock has no provable owner', async () => {
    const directory = await temporaryDirectory();
    const lockPath = join(directory, '.cap.lock');
    await mkdir(directory, { recursive: true });
    await mkdir(lockPath, { recursive: true });
    await writeFile(join(lockPath, 'unprovable-owner'), 'incomplete owner record');
    let lockNow = 0;
    const store = new SpoolStore(directory, {
      maxBytes: 1024,
      capLockAcquireTimeoutMs: 2,
      lockNow: () => lockNow,
      yieldForCapLock: async () => {
        lockNow += 1;
      },
    });

    await expect(store.write('traces', Buffer.from('span'))).rejects.toThrow(
      'Timed out acquiring spool cap lock after 2ms',
    );
    await expect(readFile(join(lockPath, 'unprovable-owner'), 'utf8')).resolves.toBe('incomplete owner record');
  });

  it('does not reclaim a lock entry until its recorded owner matches its owner-tagged name', async () => {
    const directory = await temporaryDirectory();
    const lockPath = await seedCapLock(directory, 41_001, 'named-dead-owner');
    await writeFile(join(lockPath, ownerEntry(41_001, 'named-dead-owner')), owner(41_002, 'recorded-live-owner'));
    let lockNow = 0;
    const store = new SpoolStore(directory, {
      maxBytes: 1024,
      capLockAcquireTimeoutMs: 2,
      lockNow: () => lockNow,
      isProcessAlive: (pid) => pid === 41_002,
      yieldForCapLock: async () => {
        lockNow += 1;
      },
    });

    await expect(store.write('traces', Buffer.from('span'))).rejects.toThrow(
      'Timed out acquiring spool cap lock after 2ms',
    );
    await expect(readFile(join(lockPath, ownerEntry(41_001, 'named-dead-owner')), 'utf8')).resolves.toBe(
      owner(41_002, 'recorded-live-owner'),
    );
  });

  it('does not retry acquisition after reclaiming a lock consumes its deadline', async () => {
    const directory = await temporaryDirectory();
    await mkdir(directory, { recursive: true });
    await seedCapLock(directory, 41_002, 'expired-cap-owner');
    let lockNow = 0;
    const store = new SpoolStore(directory, {
      maxBytes: 1024,
      lockNow: () => lockNow,
      capLockAcquireTimeoutMs: 5,
      isProcessAlive: () => {
        lockNow = 5;
        return false;
      },
    });

    await expect(store.write('traces', Buffer.from('span'))).rejects.toThrow(
      'Timed out acquiring spool cap lock after 5ms',
    );
  });

  it('cleans a dead private acquisition directory before trace and metric writes complete', async () => {
    const directory = await temporaryDirectory();
    await mkdir(directory, { recursive: true });
    let lockNow = 1_727_000_000_000;
    const abandonedAttempt = join(directory, '.cap.lock.acquire.41004.dead-reclaimer');
    await mkdir(abandonedAttempt, { recursive: true });
    await writeFile(join(abandonedAttempt, ownerEntry(41_004, 'dead-reclaimer')), owner(41_004, 'dead-reclaimer'));
    const store = new SpoolStore(directory, {
      maxBytes: 1024,
      capLockAcquireTimeoutMs: 10,
      lockNow: () => lockNow,
      isProcessAlive: () => false,
      yieldForCapLock: async () => {
        lockNow += 1;
      },
    });

    await expect(store.write('traces', Buffer.from('span'))).resolves.toMatchObject({ size: 4 });
    await expect(store.write('metrics', Buffer.from('metric'))).resolves.toMatchObject({ size: 6 });
    await expect(readdir(directory)).resolves.not.toContain('.cap.lock.acquire.41004.dead-reclaimer');
  });

  it('preserves a live recovery entry installed after a stale reclaimer observes its owner', async () => {
    const directory = await temporaryDirectory();
    await mkdir(directory, { recursive: true });
    const recoveryPath = join(directory, '.cap.lock.acquire.41005.stale-recovery-token');
    const staleEntry = ownerEntry(41_005, 'stale-recovery-token');
    const liveEntry = ownerEntry(41_006, 'live-recovery-token');
    await mkdir(recoveryPath, { recursive: true });
    await writeFile(join(recoveryPath, staleEntry), owner(41_005, 'stale-recovery-token'));
    let removalReached!: () => void;
    const removal = new Promise<void>((resolve) => {
      removalReached = resolve;
    });
    let resumeRemoval!: () => void;
    const resume = new Promise<void>((resolve) => {
      resumeRemoval = resolve;
    });
    let pauseStaleRemoval = true;
    const store = new SpoolStore(directory, {
      maxBytes: 12,
      isProcessAlive: (pid) => pid === 41_006,
      filesystem: filesystem({
        async rm(path, options): Promise<void> {
          if (pauseStaleRemoval && path === join(recoveryPath, staleEntry)) {
            pauseStaleRemoval = false;
            removalReached();
            await resume;
          }
          await rm(path, options);
        },
      }),
    });

    const write = store.write('traces', Buffer.alloc(8));
    await removal;
    await writeFile(join(recoveryPath, liveEntry), owner(41_006, 'live-recovery-token'));
    resumeRemoval();
    await write;

    await expect(readdir(recoveryPath)).resolves.toEqual([liveEntry]);
    await expect(store.totalBytes()).resolves.toBe(8);
  });

  it('does not remove a live successor recovery attempt when stale cleanup resumes', async () => {
    const directory = await temporaryDirectory();
    await mkdir(directory, { recursive: true });
    const attemptPath = join(directory, '.cap.lock.acquire.41005.reused-recovery-token');
    const staleEntry = ownerEntry(41_005, 'reused-recovery-token');
    const successorToken = '07070707070707070707070707070707';
    const successorAttemptPath = join(directory, `.cap.lock.acquire.41007.${successorToken}`);
    const successorEntry = ownerEntry(41_007, successorToken);
    await mkdir(attemptPath, { recursive: true });
    await writeFile(join(attemptPath, staleEntry), owner(41_005, 'reused-recovery-token'));
    let removalReached!: () => void;
    const removal = new Promise<void>((resolve) => {
      removalReached = resolve;
    });
    let resumeRemoval!: () => void;
    const resume = new Promise<void>((resolve) => {
      resumeRemoval = resolve;
    });
    let pauseStaleRemoval = true;
    let successorRecoveryReached!: () => void;
    const successorRecovery = new Promise<void>((resolve) => {
      successorRecoveryReached = resolve;
    });
    let resumeSuccessorRecovery!: () => void;
    const resumeSuccessor = new Promise<void>((resolve) => {
      resumeSuccessorRecovery = resolve;
    });
    let holdFirstPublication = false;
    let firstCriticalSectionReached!: () => void;
    const firstCriticalSection = new Promise<void>((resolve) => {
      firstCriticalSectionReached = resolve;
    });
    let releaseFirstCriticalSection!: () => void;
    const releaseFirst = new Promise<void>((resolve) => {
      releaseFirstCriticalSection = resolve;
    });
    let activeCriticalSections = 0;
    let maximumCriticalSections = 0;
    const contenderFilesystem = filesystem({
      async rm(path, options): Promise<void> {
        if (pauseStaleRemoval && path === join(attemptPath, staleEntry)) {
          pauseStaleRemoval = false;
          removalReached();
          await resume;
        }
        await rm(path, options);
      },
      async rename(source, destination): Promise<void> {
        if (source === successorAttemptPath && destination === join(directory, '.cap.lock')) {
          successorRecoveryReached();
          await resumeSuccessor;
        }
        if (destination.endsWith('.pb')) {
          activeCriticalSections += 1;
          maximumCriticalSections = Math.max(maximumCriticalSections, activeCriticalSections);
          if (holdFirstPublication) {
            firstCriticalSectionReached();
            await releaseFirst;
          }
          activeCriticalSections -= 1;
        }
        await rename(source, destination);
      },
    });
    const first = new SpoolStore(directory, {
      maxBytes: 12,
      pid: 41_006,
      randomBytes: (size) => Buffer.alloc(size, 6),
      isProcessAlive: (pid) => pid !== 41_005,
      filesystem: contenderFilesystem,
    });
    const successor = new SpoolStore(directory, {
      maxBytes: 12,
      pid: 41_007,
      randomBytes: (size) => Buffer.alloc(size, 7),
      isProcessAlive: (pid) => pid !== 41_005,
      filesystem: contenderFilesystem,
    });

    const staleReclaimer = first.write('traces', Buffer.alloc(8));
    await removal;
    const successorWrite = successor.write('metrics', Buffer.alloc(8));
    await successorRecovery;
    holdFirstPublication = true;
    resumeRemoval();
    await firstCriticalSection;

    // .cap.lock.acquire.* is the recovery-lock representation.  The stale
    // reclaimer has made its final owner observation and has now completed
    // cleanup; its old entry must not erase the successor's live attempt.
    expect(JSON.parse(await readFile(join(successorAttemptPath, successorEntry), 'utf8'))).toMatchObject({
      pid: 41_007,
      token: successorToken,
    });

    resumeSuccessorRecovery();
    releaseFirstCriticalSection();
    await Promise.all([staleReclaimer, successorWrite]);

    expect({ maximumCriticalSections, totalBytes: await first.totalBytes() }).toEqual({
      maximumCriticalSections: 1,
      totalBytes: 8,
    });
  });

  it("keeps a second contender's recovered cap owner when a stale recovery cleanup resumes", async () => {
    const directory = await temporaryDirectory();
    await mkdir(directory, { recursive: true });
    const attemptPath = join(directory, '.cap.lock.acquire.41005.reused-recovery-token');
    const staleEntry = ownerEntry(41_005, 'reused-recovery-token');
    await mkdir(attemptPath, { recursive: true });
    await writeFile(join(attemptPath, staleEntry), owner(41_005, 'reused-recovery-token'));
    let removalReached!: () => void;
    const removal = new Promise<void>((resolve) => {
      removalReached = resolve;
    });
    let resumeRemoval!: () => void;
    const resume = new Promise<void>((resolve) => {
      resumeRemoval = resolve;
    });
    let pauseStaleRemoval = true;
    let holdSuccessorPublication = false;
    let successorCriticalSectionReached!: () => void;
    const successorCriticalSection = new Promise<void>((resolve) => {
      successorCriticalSectionReached = resolve;
    });
    let releaseSuccessorCriticalSection!: () => void;
    const releaseSuccessor = new Promise<void>((resolve) => {
      releaseSuccessorCriticalSection = resolve;
    });
    let firstWaitedForSuccessor!: () => void;
    const firstWaited = new Promise<void>((resolve) => {
      firstWaitedForSuccessor = resolve;
    });
    let resumeFirstWait!: () => void;
    const resumeFirst = new Promise<void>((resolve) => {
      resumeFirstWait = resolve;
    });
    let activeCriticalSections = 0;
    let maximumCriticalSections = 0;
    const contenderFilesystem = filesystem({
      async rm(path, options): Promise<void> {
        if (pauseStaleRemoval && path === join(attemptPath, staleEntry)) {
          pauseStaleRemoval = false;
          removalReached();
          await resume;
        }
        await rm(path, options);
      },
      async rename(source, destination): Promise<void> {
        if (destination.endsWith('.pb')) {
          activeCriticalSections += 1;
          maximumCriticalSections = Math.max(maximumCriticalSections, activeCriticalSections);
          if (holdSuccessorPublication) {
            successorCriticalSectionReached();
            await releaseSuccessor;
          }
          activeCriticalSections -= 1;
        }
        await rename(source, destination);
      },
    });
    const first = new SpoolStore(directory, {
      maxBytes: 12,
      pid: 41_006,
      randomBytes: (size) => Buffer.alloc(size, 6),
      isProcessAlive: (pid) => pid !== 41_005,
      filesystem: contenderFilesystem,
      yieldForCapLock: async () => {
        firstWaitedForSuccessor();
        await resumeFirst;
      },
    });
    const successor = new SpoolStore(directory, {
      maxBytes: 12,
      pid: 41_007,
      randomBytes: (size) => Buffer.alloc(size, 7),
      isProcessAlive: (pid) => pid !== 41_005,
      filesystem: contenderFilesystem,
    });

    const staleReclaimer = first.write('traces', Buffer.alloc(8));
    await removal;
    await successor.write('metrics', Buffer.alloc(8));
    holdSuccessorPublication = true;
    const successorWrite = successor.write('metrics', Buffer.alloc(8));
    await successorCriticalSection;
    resumeRemoval();
    await firstWaited;

    await expect(readdir(join(directory, '.cap.lock'))).resolves.toEqual([
      ownerEntry(41_007, '07070707070707070707070707070707'),
    ]);
    await expect(readdir(directory)).resolves.not.toContain('.cap.lock.acquire.41005.reused-recovery-token');

    releaseSuccessorCriticalSection();
    resumeFirstWait();
    await Promise.all([staleReclaimer, successorWrite]);

    expect({ maximumCriticalSections, totalBytes: await first.totalBytes() }).toEqual({
      maximumCriticalSections: 1,
      totalBytes: 8,
    });
  });

  it('keeps a fresh cap owner through a stale reclaimer and delayed release without overlapping capped writes', async () => {
    const directory = await temporaryDirectory();
    await mkdir(directory, { recursive: true });
    const staleOwner = { pid: 41_012, token: 'stale-cap-owner' };
    const lockPath = await seedCapLock(directory, staleOwner.pid, staleOwner.token);
    const staleEntryPath = join(lockPath, ownerEntry(staleOwner.pid, staleOwner.token));
    let pauseStaleRemoval = true;
    let staleRemovalReached!: () => void;
    const staleRemoval = new Promise<void>((resolve) => {
      staleRemovalReached = resolve;
    });
    let resumeStaleRemoval!: () => void;
    const resumeStale = new Promise<void>((resolve) => {
      resumeStaleRemoval = resolve;
    });
    let holdFreshCriticalSection = false;
    let freshCriticalSectionReached!: () => void;
    const freshCriticalSection = new Promise<void>((resolve) => {
      freshCriticalSectionReached = resolve;
    });
    let releaseFreshCriticalSection!: () => void;
    const releaseFresh = new Promise<void>((resolve) => {
      releaseFreshCriticalSection = resolve;
    });
    let activeCriticalSections = 0;
    let maximumCriticalSections = 0;
    const raceFilesystem = filesystem({
      async rm(path, options): Promise<void> {
        if (pauseStaleRemoval && path === staleEntryPath) {
          pauseStaleRemoval = false;
          staleRemovalReached();
          await resumeStale;
        }
        await rm(path, options);
      },
      async rename(source, destination): Promise<void> {
        if (destination.endsWith('.pb')) {
          activeCriticalSections += 1;
          maximumCriticalSections = Math.max(maximumCriticalSections, activeCriticalSections);
          if (holdFreshCriticalSection) {
            freshCriticalSectionReached();
            await releaseFresh;
          }
          activeCriticalSections -= 1;
        }
        await rename(source, destination);
      },
    });
    const liveness = (pid: number): boolean => pid !== staleOwner.pid;
    const first = new SpoolStore(directory, {
      maxBytes: 12,
      pid: 41_013,
      randomBytes: (size) => Buffer.alloc(size, 1),
      isProcessAlive: liveness,
      filesystem: raceFilesystem,
    });
    const second = new SpoolStore(directory, {
      maxBytes: 12,
      pid: 41_014,
      randomBytes: (size) => Buffer.alloc(size, 2),
      isProcessAlive: liveness,
      filesystem: raceFilesystem,
    });

    const firstWrite = first.write('traces', Buffer.alloc(8));
    await staleRemoval;
    await second.write('metrics', Buffer.alloc(8));
    holdFreshCriticalSection = true;
    const secondWrite = second.write('metrics', Buffer.alloc(8));
    await freshCriticalSection;
    resumeStaleRemoval();
    await vi.waitFor(async () =>
      expect(await readdir(lockPath)).toEqual([ownerEntry(41_014, '02020202020202020202020202020202')]),
    );
    releaseFreshCriticalSection();
    await Promise.all([firstWrite, secondWrite]);

    expect({ maximumCriticalSections, totalBytes: await first.totalBytes() }).toEqual({
      maximumCriticalSections: 1,
      totalBytes: 8,
    });
  });

  it('does not let a delayed release remove a successor cap owner', async () => {
    const directory = await temporaryDirectory();
    await mkdir(directory, { recursive: true });
    const releasedOwner = { pid: 41_015, token: 'released-cap-owner' };
    const lockPath = await seedCapLock(directory, releasedOwner.pid, releasedOwner.token);
    const releasedEntryPath = join(lockPath, ownerEntry(releasedOwner.pid, releasedOwner.token));
    let releaseRemovalReached!: () => void;
    const releaseRemoval = new Promise<void>((resolve) => {
      releaseRemovalReached = resolve;
    });
    let resumeReleaseRemoval!: () => void;
    const resumeRelease = new Promise<void>((resolve) => {
      resumeReleaseRemoval = resolve;
    });
    let pauseReleaseRemoval = true;
    let activeCriticalSections = 0;
    let maximumCriticalSections = 0;
    let successorCriticalSectionReached!: () => void;
    const successorCriticalSection = new Promise<void>((resolve) => {
      successorCriticalSectionReached = resolve;
    });
    let releaseSuccessorCriticalSection!: () => void;
    const releaseSuccessor = new Promise<void>((resolve) => {
      releaseSuccessorCriticalSection = resolve;
    });
    const raceFilesystem = filesystem({
      async rm(path, options): Promise<void> {
        if (pauseReleaseRemoval && path === releasedEntryPath) {
          pauseReleaseRemoval = false;
          releaseRemovalReached();
          await resumeRelease;
        }
        await rm(path, options);
      },
      async rename(source, destination): Promise<void> {
        if (destination.endsWith('.pb')) {
          activeCriticalSections += 1;
          maximumCriticalSections = Math.max(maximumCriticalSections, activeCriticalSections);
          successorCriticalSectionReached();
          await releaseSuccessor;
          activeCriticalSections -= 1;
        }
        await rename(source, destination);
      },
    });
    const releaser = new SpoolStore(directory, { maxBytes: 12, filesystem: raceFilesystem });
    const successor = new SpoolStore(directory, {
      maxBytes: 12,
      pid: 41_016,
      randomBytes: (size) => Buffer.alloc(size, 3),
      isProcessAlive: (pid) => pid !== releasedOwner.pid,
      filesystem: raceFilesystem,
    });

    const delayedRelease = (
      releaser as unknown as {
        releaseCapLock(lock: { close(): Promise<void> }, ownerEntryPath: string): Promise<unknown[]>;
      }
    ).releaseCapLock({ close: async () => undefined }, releasedEntryPath);
    await releaseRemoval;
    const successorWrite = successor.write('traces', Buffer.alloc(8));
    await successorCriticalSection;
    resumeReleaseRemoval();
    await delayedRelease;
    await expect(readdir(lockPath)).resolves.toEqual([ownerEntry(41_016, '03030303030303030303030303030303')]);
    releaseSuccessorCriticalSection();
    await successorWrite;

    expect({ maximumCriticalSections, totalBytes: await successor.totalBytes() }).toEqual({
      maximumCriticalSections: 1,
      totalBytes: 8,
    });
  });

  it('serializes two reclaimers through one abandoned cap-lock incarnation and preserves the byte cap', async () => {
    const directory = await temporaryDirectory();
    await mkdir(directory, { recursive: true });
    await seedCapLock(directory, 41_009, 'dead-cap-owner');
    let activeCriticalSections = 0;
    let maximumCriticalSections = 0;
    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstPublication = true;
    const criticalFilesystem = filesystem({
      rename: async (source, destination) => {
        if (destination.endsWith('.pb')) {
          activeCriticalSections += 1;
          maximumCriticalSections = Math.max(maximumCriticalSections, activeCriticalSections);
          if (firstPublication) {
            firstPublication = false;
            await firstEntered;
          }
          activeCriticalSections -= 1;
        }
        await rename(source, destination);
      },
    });
    const first = new SpoolStore(directory, {
      maxBytes: 12,
      pid: 41_010,
      randomBytes: (size) => Buffer.alloc(size, 1),
      isProcessAlive: (pid) => pid !== 41_009,
      filesystem: criticalFilesystem,
    });
    const second = new SpoolStore(directory, {
      maxBytes: 12,
      pid: 41_011,
      randomBytes: (size) => Buffer.alloc(size, 2),
      isProcessAlive: (pid) => pid !== 41_009,
      filesystem: criticalFilesystem,
    });

    const firstWrite = first.write('traces', Buffer.alloc(8));
    await vi.waitFor(() => expect(activeCriticalSections).toBe(1));
    const secondWrite = second.write('metrics', Buffer.alloc(8));
    releaseFirst();
    await Promise.all([firstWrite, secondWrite]);

    expect({ maximumCriticalSections, totalBytes: await first.totalBytes() }).toEqual({
      maximumCriticalSections: 1,
      totalBytes: 8,
    });
  });

  it('rejects a capped write when a live cap lock remains held past its acquisition deadline', async () => {
    const directory = await temporaryDirectory();
    await mkdir(directory, { recursive: true });
    await seedCapLock(directory, 41_002, 'live-cap-owner');
    const store = new SpoolStore(directory, {
      maxBytes: 1024,
      capLockAcquireTimeoutMs: 5,
      isProcessAlive: () => true,
    });

    await expect(store.write('metrics', Buffer.from('metric'))).rejects.toThrow(
      'Timed out acquiring spool cap lock after 5ms',
    );
  });

  it('surfaces cap-lock release failures after attempting cleanup', async () => {
    const directory = await temporaryDirectory();
    const store = new SpoolStore(directory, {
      maxBytes: 1024,
      filesystem: filesystem({
        open: async (path, flags) => {
          const handle = await open(path, flags);
          if (!path.includes('.cap.lock.acquire.')) return handle;
          return {
            writeFile: handle.writeFile.bind(handle),
            sync: handle.sync.bind(handle),
            close: async () => {
              await handle.close();
              throw new Error('cap lock close failed');
            },
          };
        },
      }),
    });

    await expect(store.write('traces', Buffer.from('span'))).rejects.toThrow(
      'Spool cap lock operation or release failed',
    );
    await expect(readdir(join(directory, '.cap.lock'))).resolves.toEqual([]);
  });
});
