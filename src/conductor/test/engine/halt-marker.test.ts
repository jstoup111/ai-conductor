// Covers: task:rem-as-built-rem-as-built-14
import { describe, expect, it, vi, afterEach } from 'vitest';
import { link, mkdtemp, readFile, readdir, rm, stat, writeFile as realWriteFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    writeFile: vi.fn(actual.writeFile),
    rename: vi.fn(actual.rename),
  };
});

import { writeFile, rename, mkdir } from 'node:fs/promises';
import {
  writeHaltMarker,
  readHaltClass,
  readHaltSidecarClassification,
  HALT_MARKER,
  HALT_CLASS_MARKER,
  PLAN_GAP_HALT_CLASS,
  reconcileInterruptedRebaseRecoveryHaltClaims,
} from '../../src/engine/halt-marker';
import type { HaltClass } from '../../src/engine/halt-marker';
import { ConductorEventEmitter } from '../../src/ui/events';
import { GithubBotAuthRefusalError } from '../../src/engine/github-bot-auth-refusal.js';
import { executeRemoteGit } from '../../src/engine/remote-git-operations.js';
import { acquireFeatureDispatchLease } from '../../src/engine/feature-dispatch-lease.js';

// These assertions are checked by `npm run typecheck:test`. They deliberately
// live outside Vitest cases because they describe the TypeScript API contract,
// not runtime behavior.
// @ts-expect-error halt class is required
const missingHaltClass: Parameters<typeof writeHaltMarker> = ['/tmp/root', 'reason'];
// @ts-expect-error unclassified is a read-only fallback
const unwritableFallback: Parameters<typeof writeHaltMarker> = ['/tmp/root', 'reason', 'unclassified'];
type Assert<T extends true> = T;
type ReadDispositionIsWiderThanHaltClass = Assert<
  Awaited<ReturnType<typeof readHaltClass>> extends HaltClass ? false : true
>;
void missingHaltClass;
void unwritableFallback;
const readDispositionIsWiderThanHaltClass: ReadDispositionIsWiderThanHaltClass = true;
void readDispositionIsWiderThanHaltClass;

describe('writeHaltMarker', () => {
  let root: string;
  let repositoryRoot: string | undefined;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    if (repositoryRoot) await rm(repositoryRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('writes HALT.class with the given halt class', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    await expect(writeHaltMarker(root, 'reason', 'needs-human')).resolves.toEqual({ status: 'written' });
    const contents = await readFile(join(root, HALT_CLASS_MARKER), 'utf-8');
    expect(contents).toContain('needs-human');
  });

  it('publishes a halt while a live dispatch owner holds the lease', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const lease = await acquireFeatureDispatchLease(root, root.split('/').at(-1)!, 'interactive conductor run');
    expect(lease.kind).toBe('acquired');
    if (lease.kind !== 'acquired') return;
    try {
      await expect(writeHaltMarker(root, 'interactive halt', 'needs-human')).resolves.toEqual({ status: 'written' });
      await expect(readFile(join(root, HALT_MARKER), 'utf8')).resolves.toContain('interactive halt');
      await expect(readFile(join(root, HALT_CLASS_MARKER), 'utf8')).resolves.toContain('needs-human');
    } finally {
      await lease.lease.release();
    }
  });

  it('commits a record and emits its push-refusal outcome for a needs-human halt', async () => {
    ({ worktree: root, repositoryRoot } = await makeFeatureRepository());
    const emitter = new ConductorEventEmitter();
    const emitted: Array<{ type: string; path: string; reason?: string }> = [];
    emitter.on('halt_record_push_failed', (event) => {
      if (event.type === 'halt_record_push_failed') emitted.push(event);
    });

    await expect(writeHaltMarker(root, 'operator decision required\n', 'needs-human', emitter)).resolves.toEqual({
      status: 'written',
    });

    await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).resolves.toBe('operator decision required\n');
    await expect(readFile(join(root, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('needs-human');
    await expect(readFile(join(root, '.docs', 'halted', 'operator-decision.md'), 'utf8')).resolves.toContain(
      'Status: halted',
    );
    expect(emitted).toEqual([
      expect.objectContaining({
        type: 'halt_record_push_failed',
        path: '.docs/halted/operator-decision.md',
        reason: 'could not fetch refs/heads/feat/operator-decision before force push',
      }),
    ]);
  });

  it('uses the marker emitter for a halt-record push credential fallback', async () => {
    ({ worktree: root, repositoryRoot } = await makeFeatureRepository());
    const emitter = new ConductorEventEmitter();
    const emitted: unknown[] = [];
    emitter.on('github_write_credential_fallback', (event) => {
      emitted.push(event);
    });
    const pushes: Array<string | undefined> = [];
    const remoteTip = 'a'.repeat(40);

    await expect(
      writeHaltMarker(root, 'operator decision required\n', 'needs-human', emitter, {
        mutation: {
          provenance: {
            repository: 'acme/repo',
            defaultBranch: 'main',
            specBranch: 'feat/operator-decision',
            featureMarker: '.docs/intake/operator-decision.md',
            publication: 'merged',
          },
          dependencies: {
            resolveMachineOwner: async () => ({ resolved: true, id: 'operator' }),
            provenanceDiscovery: {
              readCommittedRecords: async () => [
                { path: '.docs/intake/operator-decision.md', content: 'Owner: operator\n' },
              ],
            },
          },
        },
        git: async (args) => ({
          stdout: args[0] === 'rev-parse' ? `${remoteTip}\n` : '',
          exitCode: 0,
        }),
        remoteGit: (args, options) =>
          executeRemoteGit(args, {
            ...options,
            config: async () => ({ stdout: 'https://github.com/acme/repo.git\n' }),
            runRemoteGit: async (_args, remoteOptions) => {
              pushes.push(remoteOptions.credential);
              if (remoteOptions.credential === 'write') throw new GithubBotAuthRefusalError('auth-refused');
              return { stdout: '' };
            },
          }),
      }),
    ).resolves.toEqual({ status: 'written' });

    expect(emitted).toEqual([
      expect.objectContaining({
        type: 'github_write_credential_fallback',
        reason: 'auth-refused',
      }),
    ]);
    expect(pushes).toEqual(['write', 'operator']);
  });

  it('does not produce a record for a mechanical halt', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));

    await expect(writeHaltMarker(root, 'retry automatically\n', 'mechanical')).resolves.toEqual({ status: 'written' });

    await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).resolves.toBe('retry automatically\n');
    await expect(readFile(join(root, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('mechanical');
    await expect(stat(join(root, '.docs', 'halted'))).rejects.toThrow();
  });

  it('reports a record write failure without changing the written marker outcome', async () => {
    ({ worktree: root, repositoryRoot } = await makeFeatureRepository());
    const emitter = new ConductorEventEmitter();
    const emitted: Array<{ type: string; path: string; reason?: string }> = [];
    emitter.on('halt_record_write_failed', (event) => {
      if (event.type === 'halt_record_write_failed') emitted.push(event);
    });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(writeFile).mockImplementation(async (path: any, ...rest: any[]) => {
      if (path === join(root, '.docs', 'halted', 'operator-decision.md')) {
        throw new Error('halt record disk full');
      }
      return (actual.writeFile as any)(path, ...rest);
    });

    await expect(writeHaltMarker(root, 'operator decision required\n', 'needs-human', emitter)).resolves.toEqual({
      status: 'written',
    });

    await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).resolves.toBe('operator decision required\n');
    await expect(readFile(join(root, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('needs-human');
    expect(emitted).toEqual([
      expect.objectContaining({
        type: 'halt_record_write_failed',
        path: '.docs/halted/operator-decision.md',
        reason: 'halt record disk full',
      }),
    ]);
  });

  it('reports a failed marker write and emits its path and reason', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const emitter = new ConductorEventEmitter();
    const emitted: Array<{ type: 'halt_marker_write_failed'; path: string; reason: string }> = [];
    emitter.on('halt_marker_write_failed', (event) => {
      if (event.type === 'halt_marker_write_failed') emitted.push(event);
    });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(writeFile).mockImplementation(async (path: any, ...rest: any[]) => {
      if (path === join(root, HALT_MARKER)) throw new Error('disk full');
      return (actual.writeFile as any)(path, ...rest);
    });

    await expect(writeHaltMarker(root, 'reason', 'needs-human', emitter)).resolves.toEqual({
      status: 'failed',
      path: join(root, HALT_MARKER),
      reason: 'disk full',
    });
    expect(emitted).toEqual([
      {
        type: 'halt_marker_write_failed',
        path: join(root, HALT_MARKER),
        reason: 'disk full',
      },
    ]);
  });

  it('returns the write failure even when emitting it fails', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(writeFile).mockImplementation(async (path: any, ...rest: any[]) => {
      if (path === join(root, HALT_MARKER)) throw new Error('disk full');
      return (actual.writeFile as any)(path, ...rest);
    });
    const emitter = { emit: vi.fn().mockRejectedValue(new Error('event sink unavailable')) } as any;

    await expect(writeHaltMarker(root, 'reason', 'needs-human', emitter)).resolves.toEqual({
      status: 'failed',
      path: join(root, HALT_MARKER),
      reason: 'disk full',
    });
  });

  it('removes a stale halt class before replacing the halt body', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await actual.writeFile(join(root, HALT_CLASS_MARKER), 'mechanical\n', 'utf-8');
    const mockedWriteFile = vi.mocked(writeFile);
    mockedWriteFile.mockImplementation(async (path: any, ...rest: any[]) => {
      if (path === join(root, HALT_MARKER)) {
        await expect(readFile(join(root, HALT_CLASS_MARKER), 'utf-8')).rejects.toThrow();
      }
      return (actual.writeFile as any)(path, ...rest);
    });

    await writeHaltMarker(root, 'replacement reason', 'needs-human');
  });

  it('publishes the halt class atomically after the halt body', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const events: string[] = [];
    vi.mocked(writeFile).mockImplementation(async (path: any, ...rest: any[]) => {
      if (path === join(root, HALT_MARKER)) events.push('body');
      if (path === `${join(root, HALT_CLASS_MARKER)}.tmp`) events.push('class-temp');
      return (actual.writeFile as any)(path, ...rest);
    });
    vi.mocked(rename).mockImplementation(async (from: any, to: any) => {
      if (to === join(root, HALT_CLASS_MARKER)) events.push('class-published');
      return (actual.rename as any)(from, to);
    });

    await writeHaltMarker(root, 'reason', 'needs-human');

    expect(events).toEqual(['body', 'class-temp', 'class-published']);
  });

  it('reports a HALT.class-only failure while preserving the written HALT park marker', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await actual.writeFile(join(root, HALT_CLASS_MARKER), 'mechanical\n', 'utf-8');
    const mockedWriteFile = vi.mocked(writeFile);
    mockedWriteFile.mockImplementation(async (path: any, ...rest: any[]) => {
      if (path === `${join(root, HALT_CLASS_MARKER)}.tmp`) {
        throw new Error('interrupted class write');
      }
      return (actual.writeFile as any)(path, ...rest);
    });

    await expect(writeHaltMarker(root, 'reason', 'needs-human')).resolves.toEqual({
      status: 'partial',
      writtenPath: join(root, HALT_MARKER),
      path: join(root, HALT_CLASS_MARKER),
      reason: 'interrupted class write',
    });

    await expect(readFile(join(root, HALT_MARKER), 'utf-8')).resolves.toBe('reason');
    await expect(readHaltClass(root)).resolves.toBe('unclassified');
  });
});

describe('reconcileInterruptedRebaseRecoveryHaltClaims', () => {
  let root: string;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('restores a body and only its matching class claim after an interrupted clear', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const pipeline = join(root, '.pipeline');
    await actual.mkdir(pipeline, { recursive: true });
    await actual.writeFile(
      join(pipeline, 'HALT.verified-rebase-clear-body-id'),
      'Rebase recovery generation: generation-id\nreplacement halt\n',
    );
    await actual.writeFile(join(pipeline, 'HALT.class.verified-rebase-clear-body-id'), 'rebase-recovery');
    await actual.writeFile(join(pipeline, 'HALT.generation.verified-rebase-clear-body-id'), 'generation-id');
    await actual.writeFile(join(pipeline, 'HALT.class.verified-rebase-clear-other-id'), 'mechanical');

    await expect(reconcileInterruptedRebaseRecoveryHaltClaims(root)).resolves.toBe(true);
    await expect(readFile(join(root, HALT_MARKER), 'utf8')).resolves.toBe(
      'Rebase recovery generation: generation-id\nreplacement halt\n',
    );
    await expect(readFile(join(root, HALT_CLASS_MARKER), 'utf8')).resolves.toBe('rebase-recovery');
    await expect(readFile(join(pipeline, 'HALT.class.verified-rebase-clear-other-id'), 'utf8')).resolves.toBe(
      'mechanical',
    );
  });

  it('restores the original class when death follows the class rename before the body rename', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const pipeline = join(root, '.pipeline');
    await mkdir(pipeline, { recursive: true });
    await writeFile(join(pipeline, 'HALT'), 'Rebase recovery generation: original-generation\noriginal halt\n');
    // This is the durable state left by a process which wrote its proof and
    // renamed HALT.class, then died before it could rename HALT.
    await writeFile(join(pipeline, 'HALT.class.verified-rebase-clear-id'), 'rebase-recovery\n');
    await writeFile(join(pipeline, 'HALT.generation.verified-rebase-clear-id'), 'original-generation\n');

    await expect(reconcileInterruptedRebaseRecoveryHaltClaims(root)).resolves.toBe(true);
    await expect(readFile(join(root, HALT_MARKER), 'utf8')).resolves.toBe(
      'Rebase recovery generation: original-generation\noriginal halt\n',
    );
    await expect(readFile(join(root, HALT_CLASS_MARKER), 'utf8')).resolves.toBe('rebase-recovery\n');
  });

  it('does not attach a class claim to a canonical body without matching generation proof', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const pipeline = join(root, '.pipeline');
    await mkdir(pipeline, { recursive: true });
    await writeFile(join(pipeline, 'HALT'), 'Rebase recovery generation: replacement-generation\nreplacement halt\n');
    await writeFile(join(pipeline, 'HALT.class.verified-rebase-clear-id'), 'rebase-recovery\n');
    await writeFile(join(pipeline, 'HALT.generation.verified-rebase-clear-id'), 'original-generation\n');

    await expect(reconcileInterruptedRebaseRecoveryHaltClaims(root)).resolves.toBe(false);
    await expect(readHaltClass(root)).resolves.toBe('unclassified');
  });

  it('never overwrites a newer canonical halt and leaves a classless claim unclassified', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const pipeline = join(root, '.pipeline');
    await actual.mkdir(pipeline, { recursive: true });
    await actual.writeFile(join(pipeline, 'HALT.verified-rebase-clear-id'), 'claimed halt\n');
    await actual.writeFile(join(root, HALT_MARKER), 'newer halt\n');
    await expect(reconcileInterruptedRebaseRecoveryHaltClaims(root)).resolves.toBe(false);
    await expect(readFile(join(root, HALT_MARKER), 'utf8')).resolves.toBe('newer halt\n');

    await actual.rm(join(root, HALT_MARKER));
    await expect(reconcileInterruptedRebaseRecoveryHaltClaims(root)).resolves.toBe(true);
    await expect(readHaltClass(root)).resolves.toBe('unclassified');
  });

  it('restores a claimed body unclassified when a canonical class is unrelated', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const pipeline = join(root, '.pipeline');
    await mkdir(pipeline, { recursive: true });
    await writeFile(join(pipeline, 'HALT.verified-rebase-clear-id'), 'claimed halt\n');
    await writeFile(join(pipeline, 'HALT.class.verified-rebase-clear-id'), 'rebase-recovery\n');
    await writeFile(join(pipeline, 'HALT.class'), 'needs-human\n');

    await expect(reconcileInterruptedRebaseRecoveryHaltClaims(root)).resolves.toBe(true);
    await expect(readFile(join(root, HALT_MARKER), 'utf8')).resolves.toBe('claimed halt\n');
    await expect(readHaltClass(root)).resolves.toBe('unclassified');
  });

  it('removes an unrelated class when a prior reconciliation restored the body before it crashed', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const pipeline = join(root, '.pipeline');
    await mkdir(pipeline, { recursive: true });
    const body = 'Rebase recovery generation: generation-id\nclaimed halt\n';
    await writeFile(join(pipeline, 'HALT.verified-rebase-clear-id'), body);
    // Reconciliation publishes by hard link. Preserve that provenance in the
    // interrupted state rather than merely copying equal bytes.
    await link(join(pipeline, 'HALT.verified-rebase-clear-id'), join(pipeline, 'HALT'));
    await writeFile(join(pipeline, 'HALT.class.verified-rebase-clear-id'), 'rebase-recovery\n');
    await writeFile(join(pipeline, 'HALT.generation.verified-rebase-clear-id'), 'generation-id\n');
    // This is a sidecar published by a different writer between the class
    // link and the body link.  It must not classify the restored body.
    await writeFile(join(pipeline, 'HALT.class'), 'needs-human\n');

    await expect(reconcileInterruptedRebaseRecoveryHaltClaims(root)).resolves.toBe(true);
    await expect(readFile(join(root, HALT_MARKER), 'utf8')).resolves.toBe(body);
    await expect(readFile(join(root, HALT_CLASS_MARKER), 'utf8')).resolves.toBe('rebase-recovery\n');
  });

  it('uses the linked body claim rather than equal body text when several claims exist', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const pipeline = join(root, '.pipeline');
    await mkdir(pipeline, { recursive: true });
    const body = 'Rebase recovery generation: generation-id\nidentical halt\n';
    const first = join(pipeline, 'HALT.verified-rebase-clear-first');
    const second = join(pipeline, 'HALT.verified-rebase-clear-second');
    await writeFile(first, body);
    await writeFile(second, body);
    await writeFile(join(pipeline, 'HALT.class.verified-rebase-clear-first'), 'mechanical\n');
    await writeFile(join(pipeline, 'HALT.generation.verified-rebase-clear-first'), 'generation-id\n');
    await writeFile(join(pipeline, 'HALT.class.verified-rebase-clear-second'), 'rebase-recovery\n');
    await writeFile(join(pipeline, 'HALT.generation.verified-rebase-clear-second'), 'generation-id\n');
    await link(second, join(pipeline, 'HALT'));
    await writeFile(join(pipeline, 'HALT.class'), 'needs-human\n');

    await expect(reconcileInterruptedRebaseRecoveryHaltClaims(root)).resolves.toBe(true);
    await expect(readHaltClass(root)).resolves.toBe('rebase-recovery');
    await expect(readFile(first, 'utf8')).resolves.toBe(body);
  });

  it.each([
    ['after publishing the body', true, true, true],
    ['after removing the body claim', false, true, true],
    ['after removing the class claim', false, false, true],
    ['after removing every claim', false, false, false],
  ])('converges after a crash %s', async (_point, bodyClaimExists, classClaimExists, generationClaimExists) => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const pipeline = join(root, '.pipeline');
    const suffix = 'restart-safe';
    const body = 'Rebase recovery generation: generation-id\nclaimed halt\n';
    const claimedBody = join(pipeline, `HALT.verified-rebase-clear-${suffix}`);
    const claimedClass = join(pipeline, `HALT.class.verified-rebase-clear-${suffix}`);
    const claimedGeneration = join(pipeline, `HALT.generation.verified-rebase-clear-${suffix}`);
    await mkdir(pipeline, { recursive: true });
    await realWriteFile(claimedBody, body, { encoding: 'utf8', flag: 'w' });
    await link(claimedBody, join(root, HALT_MARKER));
    if (classClaimExists) await realWriteFile(claimedClass, 'rebase-recovery\n');
    else await realWriteFile(join(root, HALT_CLASS_MARKER), 'rebase-recovery\n');
    if (generationClaimExists) await realWriteFile(claimedGeneration, 'generation-id\n');
    if (!bodyClaimExists) await rm(claimedBody);

    for (let pass = 0; pass < 3; pass += 1) await reconcileInterruptedRebaseRecoveryHaltClaims(root);

    await expect(readFile(join(root, HALT_MARKER), 'utf8')).resolves.toBe(body);
    await expect(readFile(join(root, HALT_CLASS_MARKER), 'utf8')).resolves.toBe('rebase-recovery\n');
    expect((await readdir(pipeline)).filter((entry) => entry.includes(suffix))).toEqual([]);
  });

  it('retires an unproven linked body claim so a later writer class survives', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    const pipeline = join(root, '.pipeline');
    const suffix = 'unproven';
    const body = 'Rebase recovery generation: generation-id\nclaimed halt\n';
    const claimedBody = join(pipeline, `HALT.verified-rebase-clear-${suffix}`);
    await mkdir(pipeline, { recursive: true });
    await realWriteFile(claimedBody, body, { encoding: 'utf8', flag: 'w' });
    await link(claimedBody, join(root, HALT_MARKER));
    await realWriteFile(join(pipeline, `HALT.class.verified-rebase-clear-${suffix}`), 'mechanical\n');
    await realWriteFile(join(pipeline, `HALT.generation.verified-rebase-clear-${suffix}`), 'generation-id\n');

    await expect(reconcileInterruptedRebaseRecoveryHaltClaims(root)).resolves.toBe(true);
    await realWriteFile(join(root, HALT_CLASS_MARKER), 'needs-human\n');
    for (let pass = 0; pass < 3; pass += 1) await reconcileInterruptedRebaseRecoveryHaltClaims(root);

    await expect(readFile(join(root, HALT_CLASS_MARKER), 'utf8')).resolves.toBe('needs-human\n');
    expect((await readdir(pipeline)).filter((entry) => entry.includes(suffix))).toEqual([]);
  });
});

describe('readHaltClass', () => {
  let root: string;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('returns needs-human when HALT.class contains needs-human (with trailing whitespace)', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await (actual.writeFile as any)(join(root, HALT_CLASS_MARKER), 'needs-human\n', 'utf-8');

    await expect(readHaltClass(root)).resolves.toBe('needs-human');
  });

  it('returns mechanical when HALT.class contains mechanical (trimmed)', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await (actual.writeFile as any)(join(root, HALT_CLASS_MARKER), '  mechanical  ', 'utf-8');

    await expect(readHaltClass(root)).resolves.toBe('mechanical');
  });

  it('returns legacy when HALT.class contains legacy', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await (actual.writeFile as any)(join(root, HALT_CLASS_MARKER), 'legacy', 'utf-8');

    await expect(readHaltClass(root)).resolves.toBe('legacy');
  });

  it('returns plan-gap when HALT.class contains the approved-plan insufficiency class', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await (actual.writeFile as any)(join(root, HALT_CLASS_MARKER), PLAN_GAP_HALT_CLASS, 'utf-8');

    await expect(readHaltClass(root)).resolves.toBe(PLAN_GAP_HALT_CLASS);
  });

  it('returns unclassified when the file is absent', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));

    await expect(readHaltClass(root)).resolves.toBe('unclassified');
  });

  it('returns unclassified when the file is unreadable', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    await mkdir(join(root, '.pipeline'), { recursive: true });

    await expect(readHaltClass('/nonexistent/root/that/does/not/exist')).resolves.toBe('unclassified');
  });

  it('returns unclassified for unrecognized garbage content', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-marker-'));
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await (actual.writeFile as any)(join(root, HALT_CLASS_MARKER), 'garbage-value', 'utf-8');

    await expect(readHaltClass(root)).resolves.toBe('unclassified');
  });
});

describe('readHaltSidecarClassification', () => {
  let root: string;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('fails closed for absent and unreadable sidecars while preserving stamped classifications', async () => {
    root = await mkdtemp(join(tmpdir(), 'halt-sidecar-'));
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await actual.writeFile(join(root, HALT_MARKER), 'old halt', 'utf8');
    await expect(readHaltSidecarClassification(root)).resolves.toBe('unclassified');
    await actual.writeFile(join(root, HALT_CLASS_MARKER), 'kickback-cap', 'utf8');
    await expect(readHaltSidecarClassification(root)).resolves.toBe('kickback-cap');
    await actual.writeFile(join(root, HALT_CLASS_MARKER), 'mechanical', 'utf8');
    await expect(readHaltSidecarClassification(root)).resolves.toBe('mechanical');
    await actual.writeFile(join(root, HALT_CLASS_MARKER), 'legacy', 'utf8');
    await expect(readHaltSidecarClassification(root)).resolves.toBe('legacy');
    await actual.writeFile(join(root, HALT_CLASS_MARKER), 'over-scope', 'utf8');
    await expect(readHaltSidecarClassification(root)).resolves.toBe('over-scope');

    const fs = await import('node:fs/promises');
    const unreadable = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(new Error('permission denied'));
    await expect(readHaltSidecarClassification(root)).resolves.toBe('unclassified');
    unreadable.mockRestore();
  });
});

async function makeFeatureRepository(): Promise<{ worktree: string; repositoryRoot: string }> {
  const main = await mkdtemp(join(tmpdir(), 'halt-marker-main-'));
  const worktree = join(main, '.worktrees', 'operator-decision');
  const remote = join(main, 'remote.git');
  await execa('git', ['init', '-q', '-b', 'main'], { cwd: main });
  await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: main });
  await execa('git', ['config', 'user.name', 'Test User'], { cwd: main });
  await (
    await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  ).writeFile(join(main, 'README.md'), 'test\n');
  await execa('git', ['add', 'README.md'], { cwd: main });
  await execa('git', ['commit', '-q', '-m', 'initial'], { cwd: main });
  await execa('git', ['init', '--bare', '-b', 'main', '-q', remote]);
  await execa('git', ['worktree', 'add', '-q', '-b', 'feat/operator-decision', worktree], { cwd: main });
  await execa('git', ['remote', 'add', 'origin', remote], { cwd: worktree });
  await execa('git', ['push', '-q', '--set-upstream', 'origin', 'feat/operator-decision'], { cwd: worktree });
  return { worktree, repositoryRoot: main };
}
