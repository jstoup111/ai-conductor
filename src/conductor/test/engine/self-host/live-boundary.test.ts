// Covers: task:1, task:2, task:3, task:4, task:6
import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  PROVIDER_STATE_VOLATILE,
  fingerprintLiveCheckoutSurface,
  fingerprintProviderStateSurface,
  verifyLiveBoundary,
} from '../../../src/engine/self-host/live-boundary.js';

type FingerprintLiveBoundaryArgs = Parameters<typeof fingerprintProviderStateSurface>[0] & {
  liveCheckout: string;
};

const fingerprintLiveBoundary = async (args: FingerprintLiveBoundaryArgs) => {
  const liveCheckout = await fingerprintLiveCheckoutSurface(args.liveCheckout);
  const providerState = await fingerprintProviderStateSurface(args);
  return {
    surfaces: [liveCheckout.surface, providerState.surface],
    measurements: [liveCheckout.measurement, providerState.measurement],
  };
};

const readdirMock = vi.hoisted(() => vi.fn());
const readFileMock = vi.hoisted(() => vi.fn());
const statMock = vi.hoisted(() => vi.fn());

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  readdirMock.mockImplementation(actual.readdir);
  readFileMock.mockImplementation(actual.readFile);
  statMock.mockImplementation(actual.stat);
  return { ...actual, readdir: readdirMock, readFile: readFileMock, stat: statMock };
});

const execFileAsync = promisify(execFile);
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

describe('live self-host boundary', () => {
  it('ignores Pi session and model-cache churn plus its catalog-selected auth file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-pi-volatile-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(join(provider, 'sessions'), { recursive: true })]);
    await Promise.all([
      writeFile(join(provider, 'sessions', 'prior.jsonl'), 'before'),
      writeFile(join(provider, 'models-store.json'), 'before'),
      writeFile(join(provider, 'auth.json'), 'before'),
    ]);
    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'pi',
    });
    await Promise.all([
      writeFile(join(provider, 'sessions', 'prior.jsonl'), 'after'),
      writeFile(join(provider, 'sessions', 'new.jsonl'), 'new'),
      writeFile(join(provider, 'models-store.json'), 'after'),
      writeFile(join(provider, 'auth.json'), 'after'),
    ]);
    try {
      expect(await verifyLiveBoundary(baseline, { contained: false, reason: 'per-step verification' })).toEqual({
        ok: true,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps Pi configuration, extensions, and root sessions.json fingerprinted with or without containment', async () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['settings', 'settings.json'],
      ['trust', 'trust.json'],
      ['extension', join('extensions', 'x.ts')],
      ['root sessions', 'sessions.json'],
    ];
    for (const [label, changedPath] of cases) {
      for (const containment of [
        { contained: false, reason: 'per-step verification' },
        { contained: true, evidence: 'probe evidence', reason: 'probe passed' },
      ] as const) {
        const root = await mkdtemp(join(tmpdir(), `live-boundary-pi-${label}-`));
        const live = join(root, 'live');
        const provider = join(root, 'provider');
        await Promise.all([
          mkdir(live),
          mkdir(join(provider, ...changedPath.split('/').slice(0, -1)), { recursive: true }),
        ]);
        const baseline = await fingerprintLiveBoundary({
          liveCheckout: live,
          unrelatedProviderState: provider,
          provider: 'pi',
        });
        await writeFile(join(provider, changedPath), 'changed');
        try {
          await expect(verifyLiveBoundary(baseline, containment)).resolves.toMatchObject({
            ok: false,
            reason: expect.stringContaining(
              `provider state changed during self-host execution — 1 added, 0 removed, 0 changed: added ${changedPath}`,
            ),
          });
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      }
    }
  });

  it('fingerprints nested Pi .in_use markers when they are added or changed, with or without containment', async () => {
    const markerPath = join('extensions', 'x', '.in_use', '123');
    for (const [change, initialContent, nextContent] of [
      ['added', undefined, 'added'],
      ['changed', 'before', 'after'],
    ] as const) {
      for (const containment of [
        { contained: false, reason: 'per-step verification' },
        { contained: true, evidence: 'probe evidence', reason: 'probe passed' },
      ] as const) {
        const root = await mkdtemp(join(tmpdir(), `live-boundary-pi-in-use-${change}-`));
        const live = join(root, 'live');
        const provider = join(root, 'provider');
        const marker = join(provider, markerPath);
        await Promise.all([mkdir(live), mkdir(join(provider, 'extensions', 'x', '.in_use'), { recursive: true })]);
        if (initialContent) await writeFile(marker, initialContent);
        const baseline = await fingerprintLiveBoundary({
          liveCheckout: live,
          unrelatedProviderState: provider,
          provider: 'pi',
        });
        await writeFile(marker, nextContent);
        try {
          expect(baseline.surfaces[1]?.excludeDirectoryBasenames).toEqual([]);
          const result = await verifyLiveBoundary(baseline, containment);
          expect(result.ok).toBe(false);
          expect(result.reason).toContain('provider state');
          expect(result.reason).toContain(markerPath);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      }
    }
  });

  it('continues to ignore nested .in_use markers for Claude and Codex', async () => {
    const markerPath = join('extensions', 'x', '.in_use', '123');
    for (const providerId of ['claude', 'codex'] as const) {
      const root = await mkdtemp(join(tmpdir(), `live-boundary-${providerId}-in-use-`));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(join(provider, 'extensions', 'x', '.in_use'), { recursive: true })]);
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: providerId,
      });
      await writeFile(join(provider, markerPath), 'marker');
      try {
        expect(await verifyLiveBoundary(baseline, { contained: false, reason: 'per-step verification' })).toEqual({
          ok: true,
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it('pins the exhaustive provider volatile table to Pi plus the unchanged Claude and Codex lists', () => {
    expect(PROVIDER_STATE_VOLATILE).toEqual({
      claude: [
        'history.jsonl',
        '.last-cleanup',
        'plugins/known_marketplaces.json',
        'plugins/marketplaces',
        'shell-snapshots',
        'backups',
        'sessions',
        'session-env',
        'projects',
        'tasks',
        '.last-update-result.json',
        'stats-cache.json',
        'mcp-needs-auth-cache.json',
        'cache',
        'file-history',
        'paste-cache',
        'skills/synced/**/.last-complete-round',
        'plugins/plugin-*-cache*.json',
        'plugins/.last_inuse_sweep',
        'plugins/synced/.bucket-*',
        'plugins/synced/**/.marketplaces.json',
        'plugins/synced/**/.last-complete-round',
        'plugins/store',
        'policy-limits.json.stamp.json',
        'policy-limits.json.stamp.json.tmp.*',
        'policy-limits.json.signature.json',
        'policy-limits.json.signature-iat.json',
        'remote-settings.json.synced-at',
      ],
      codex: [
        'history.jsonl',
        'sessions',
        'shell_snapshots',
        'cache',
        'plugins/cache',
        'plugins/.remote-plugin-install-staging',
        'mcp-oauth-locks',
        'thread-writer-locks',
        '.tmp',
        'tmp',
        'packages/standalone',
        'models_cache.json',
        'session_index.jsonl',
        'app-server-daemon/daemon-updater.stderr.log',
        'tui-thread-reference-capabilities',
        'app-server-daemon/daemon.stderr.log',
        'app-server-daemon/daemon.stderr.log.previous',
        'slash_command_usage.json',
        'mention_usage.json',
        '*.sqlite',
        '*.sqlite-shm',
        '*.sqlite-wal',
        '*.sqlite-journal',
      ],
      pi: ['sessions', 'models-store.json'],
    });
  });

  it('halts contained Pi and Claude settings changes with the same provider-state diagnosis', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-contained-provider-parity-'));
    const live = join(root, 'live');
    const pi = join(root, 'pi');
    const claude = join(root, 'claude');
    await Promise.all([mkdir(live), mkdir(pi), mkdir(claude)]);
    const contained = { contained: true as const, evidence: 'probe evidence', reason: 'probe passed' };
    const [piBaseline, claudeBaseline] = await Promise.all([
      fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: pi, provider: 'pi' }),
      fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: claude, provider: 'claude' }),
    ]);
    await Promise.all([
      writeFile(join(pi, 'settings.json'), 'changed'),
      writeFile(join(claude, 'settings.json'), 'changed'),
    ]);
    try {
      const [piResult, claudeResult] = await Promise.all([
        verifyLiveBoundary(piBaseline, contained),
        verifyLiveBoundary(claudeBaseline, contained),
      ]);
      expect(piResult).toMatchObject({
        ok: false,
        reason: expect.stringContaining('provider state changed during self-host execution'),
      });
      expect(piResult.reason).toContain('settings.json');
      expect(claudeResult).toMatchObject({
        ok: false,
        reason: expect.stringContaining('provider state changed during self-host execution'),
      });
      expect(claudeResult.reason).toContain('settings.json');
      expect((piResult.reason ?? '').replace(pi, '<provider-home>')).toBe(
        (claudeResult.reason ?? '').replace(claude, '<provider-home>'),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports per-surface fingerprint measurements without counting excluded files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-measurements-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([
      mkdir(join(live, 'nested'), { recursive: true }),
      mkdir(join(live, 'node_modules'), { recursive: true }),
      mkdir(join(live, '.git'), { recursive: true }),
      mkdir(provider),
    ]);
    await Promise.all([
      writeFile(join(live, 'first.txt'), 'first'),
      writeFile(join(live, 'nested', 'second.txt'), 'second'),
      writeFile(join(live, 'node_modules', 'ignored.txt'), 'ignored'),
      writeFile(join(live, '.git', 'ignored.txt'), 'ignored'),
      writeFile(join(provider, 'state.json'), 'state'),
    ]);
    try {
      const snapshot = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
      expect(snapshot.measurements).toEqual([
        expect.objectContaining({ label: 'live checkout', fileCount: 2 }),
        expect.objectContaining({ label: 'provider state', fileCount: 1 }),
      ]);
      for (const measurement of snapshot.measurements) {
        expect(measurement.elapsedMs).toSatisfy(Number.isInteger);
        expect(measurement.elapsedMs).toBeGreaterThanOrEqual(0);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: task:1
  it('fingerprints each boundary surface identically to the composed snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-per-surface-fingerprint-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await Promise.all([
      writeFile(join(live, 'live.txt'), 'live'),
      writeFile(join(provider, 'preferences.json'), 'preferences'),
    ]);
    const args = { liveCheckout: live, unrelatedProviderState: provider, provider: 'claude' as const };
    try {
      const [snapshot, liveSurface, providerSurface] = await Promise.all([
        fingerprintLiveBoundary(args),
        fingerprintLiveCheckoutSurface(live),
        fingerprintProviderStateSurface(args),
      ]);
      const withoutElapsed = ({
        elapsedMs: _elapsedMs,
        ...measurement
      }: {
        elapsedMs: number;
        label: string;
        fileCount: number;
      }) => measurement;
      expect({ surface: liveSurface.surface, measurement: withoutElapsed(liveSurface.measurement) }).toEqual({
        surface: snapshot.surfaces[0],
        measurement: withoutElapsed(snapshot.measurements[0]),
      });
      expect({ surface: providerSurface.surface, measurement: withoutElapsed(providerSurface.measurement) }).toEqual({
        surface: snapshot.surfaces[1],
        measurement: withoutElapsed(snapshot.measurements[1]),
      });
      for (const measurement of [...snapshot.measurements, liveSurface.measurement, providerSurface.measurement]) {
        expect(Number.isFinite(measurement.elapsedMs)).toBe(true);
        expect(measurement.elapsedMs).toBeGreaterThanOrEqual(0);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: task:1
  it('detects provider-state drift in only the second provider surface', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-second-provider-surface-'));
    const live = join(root, 'live');
    const firstProvider = join(root, 'provider-one');
    const secondProvider = join(root, 'provider-two');
    await Promise.all([mkdir(live), mkdir(firstProvider), mkdir(secondProvider)]);
    const args = { liveCheckout: live, unrelatedProviderState: firstProvider, provider: 'claude' as const };
    try {
      const [snapshot, secondSurface] = await Promise.all([
        fingerprintLiveBoundary(args),
        fingerprintProviderStateSurface({ ...args, unrelatedProviderState: secondProvider }),
      ]);
      await writeFile(join(secondProvider, 'changed.json'), 'changed');
      const result = await verifyLiveBoundary({
        ...snapshot,
        surfaces: [snapshot.surfaces[0]!, snapshot.surfaces[1]!, secondSurface.surface],
        measurements: [...snapshot.measurements, secondSurface.measurement],
      });
      expect(result).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/^provider state changed during self-host execution/),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('preserves sorted manifests and exclusions while excluding volatile subtrees from measurements', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-manifest-pin-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([
      mkdir(join(live, 'nested'), { recursive: true }),
      mkdir(join(live, 'node_modules'), { recursive: true }),
      mkdir(join(live, '.git'), { recursive: true }),
      mkdir(provider),
    ]);
    await Promise.all([
      writeFile(join(live, 'z.txt'), 'z'),
      writeFile(join(live, 'nested', 'a.txt'), 'a'),
      writeFile(join(live, 'node_modules', 'ignored.txt'), 'ignored'),
      writeFile(join(live, '.git', 'ignored.txt'), 'ignored'),
      writeFile(join(provider, 'preferences.json'), 'preferences'),
    ]);
    try {
      const snapshot = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
      expect(
        snapshot.surfaces.map(({ label, exclude, excludeDirectoryBasenames, manifest }) => ({
          label,
          exclude,
          excludeDirectoryBasenames,
          manifest,
        })),
      ).toEqual([
        {
          label: 'live checkout',
          exclude: [
            '.git',
            '.daemon',
            '.worktrees',
            '.pipeline',
            '.claude/worktrees',
            'src/conductor/dist-versions',
            'src/conductor/.vitest-tmp',
          ],
          excludeDirectoryBasenames: ['node_modules'],
          manifest: [
            { path: 'nested/a.txt', digest: digest('a') },
            { path: 'z.txt', digest: digest('z') },
          ],
        },
        {
          label: 'provider state',
          exclude: [],
          excludeDirectoryBasenames: ['.in_use'],
          manifest: [{ path: 'preferences.json', digest: digest('preferences') }],
        },
      ]);
      expect(snapshot.measurements[0].fileCount).toBe(2);
      expect(snapshot.surfaces[0].manifest.map((entry) => entry.path)).not.toContain('node_modules/ignored.txt');
      expect(snapshot.surfaces[0].manifest.map((entry) => entry.path)).not.toContain('.git/ignored.txt');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('measures an absent provider home without counting its absent manifest placeholder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-absent-provider-measurement-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider-does-not-exist');
    await mkdir(live);
    try {
      const snapshot = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
      expect(snapshot.surfaces[1].manifest).toEqual([{ path: '<absent>', digest: '' }]);
      expect(snapshot.measurements[1]).toMatchObject({ label: 'provider state', fileCount: 0 });
      expect(snapshot.measurements[1].elapsedMs).toSatisfy(Number.isInteger);
      expect(snapshot.measurements[1].elapsedMs).toBeGreaterThanOrEqual(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('preserves a non-ENOENT walk failure without producing a fingerprint', async () => {
    const failure = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    readdirMock.mockRejectedValueOnce(failure);
    await expect(
      fingerprintLiveBoundary({
        liveCheckout: join(tmpdir(), 'live-boundary-eacces-live'),
        unrelatedProviderState: join(tmpdir(), 'live-boundary-eacces-provider'),
      }),
    ).rejects.toBe(failure);
  });

  it('accepts a non-contained verdict when the live boundary has not changed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-non-contained-clean-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    try {
      expect(await verifyLiveBoundary(baseline, { contained: false, reason: 'per-step verification' })).toEqual({
        ok: true,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores changed elapsed measurements when verifying an unchanged boundary', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-measurement-verify-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    const withDifferentElapsedMeasurements = {
      ...baseline,
      measurements: baseline.measurements.map((measurement) => ({
        ...measurement,
        elapsedMs: measurement.elapsedMs + 1,
      })),
    };
    try {
      expect(
        await verifyLiveBoundary(withDifferentElapsedMeasurements, {
          contained: false,
          reason: 'per-step verification',
        }),
      ).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fingerprints a symlinked socket in provider state without reading it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-socket-link-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const control = join(provider, 'app-server-control');
    const socketLink = join(control, 'app-server-control.sock');
    await Promise.all([mkdir(live), mkdir(control, { recursive: true })]);
    await writeFile(join(root, 'daemon.sock'), '');
    await symlink(join(root, 'daemon.sock'), socketLink);
    // The fs boundary reports the link's target as a live socket: reading it throws ENXIO.
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    statMock.mockImplementation(async (path: string) => {
      const info = await actual.stat(path);
      return path === socketLink ? Object.assign(info, { isFile: () => false, isSocket: () => true }) : info;
    });
    readFileMock.mockImplementation(async (path: string, ...rest: unknown[]) => {
      if (path === socketLink)
        throw Object.assign(new Error(`ENXIO: no such device or address, open '${path}'`), { code: 'ENXIO' });
      return (actual.readFile as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
    });
    try {
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'codex',
      });
      expect(baseline.surfaces[1]?.manifest.map((entry) => entry.path)).toContain(
        join('app-server-control', 'app-server-control.sock'),
      );
      expect(readFileMock).not.toHaveBeenCalledWith(socketLink);
      expect(await verifyLiveBoundary(baseline, { contained: false, reason: 'per-step verification' })).toEqual({
        ok: true,
      });
    } finally {
      statMock.mockImplementation(actual.stat);
      readFileMock.mockImplementation(actual.readFile);
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores a plugin lock marker a concurrent provider process drops into its home', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-in-use-marker-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const plugin = join(provider, 'plugins', 'cache', 'claude-plugins-official', 'skill-creator', 'unknown');
    await Promise.all([mkdir(live), mkdir(plugin, { recursive: true })]);
    await writeFile(join(plugin, 'SKILL.md'), 'installed plugin content\n');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await mkdir(join(plugin, '.in_use'));
    await writeFile(join(plugin, '.in_use', '1001617'), 'claude-plugins-official/skill-creator\n');
    try {
      expect(await verifyLiveBoundary(baseline, { contained: false, reason: 'per-step verification' })).toEqual({
        ok: true,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('still halts when installed plugin content beside the lock markers changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-plugin-content-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const plugin = join(provider, 'plugins', 'cache', 'claude-plugins-official', 'skill-creator', 'unknown');
    await Promise.all([mkdir(live), mkdir(join(plugin, '.in_use'), { recursive: true })]);
    await writeFile(join(plugin, 'SKILL.md'), 'installed plugin content\n');
    await writeFile(join(plugin, '.in_use', '1001617'), 'claude-plugins-official/skill-creator\n');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(plugin, 'SKILL.md'), 'rewritten by the self-host process\n');
    try {
      const result = await verifyLiveBoundary(baseline, { contained: false, reason: 'per-step verification' });
      expect(result).toMatchObject({ ok: false });
      expect(result.reason).toContain('provider state changed during self-host execution');
      expect(result.reason).toContain('SKILL.md');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores garbage collection of an already-orphaned plugin version but not of a live one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-orphaned-plugin-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const skillCreator = join(provider, 'plugins', 'cache', 'claude-plugins-official', 'skill-creator');
    const orphaned = join(skillCreator, 'fbe07fb6ce7d');
    const current = join(skillCreator, '8d392c816966');
    await Promise.all([
      mkdir(live),
      mkdir(join(orphaned, 'skills'), { recursive: true }),
      mkdir(current, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(orphaned, '.orphaned_at'), '1791900000000'),
      writeFile(join(orphaned, 'skills', 'SKILL.md'), 'superseded plugin content\n'),
      writeFile(join(current, 'SKILL.md'), 'installed plugin content\n'),
    ]);
    const verify = (b: Awaited<ReturnType<typeof fingerprintLiveBoundary>>) =>
      verifyLiveBoundary(b, { contained: false, reason: 'per-step verification' });
    try {
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await rm(orphaned, { recursive: true });
      expect(await verify(baseline)).toEqual({ ok: true });
      await rm(current, { recursive: true });
      const result = await verify(baseline);
      expect(result).toMatchObject({ ok: false });
      expect(result.reason).toContain(
        '0 added, 1 removed, 0 changed: removed plugins/cache/claude-plugins-official/skill-creator/8d392c816966/SKILL.md',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('halts when content is added to an orphaned plugin version', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-orphaned-plugin-add-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const orphaned = join(provider, 'plugins', 'cache', 'claude-plugins-official', 'skill-creator', 'fbe07fb6ce7d');
    await Promise.all([mkdir(live), mkdir(orphaned, { recursive: true })]);
    await writeFile(join(orphaned, '.orphaned_at'), '1791900000000');
    try {
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(join(orphaned, 'SKILL.md'), 'written by the self-host process\n');
      const result = await verifyLiveBoundary(baseline, { contained: false, reason: 'per-step verification' });
      expect(result).toMatchObject({ ok: false });
      expect(result.reason).toContain(
        'added plugins/cache/claude-plugins-official/skill-creator/fbe07fb6ce7d/SKILL.md',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores the remote-settings sync stamp but still halts on remote-settings.json content', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-stamp-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await writeFile(join(provider, 'remote-settings.json'), '{}');
    await writeFile(join(provider, 'remote-settings.json.synced-at'), '1791946625065');
    const verify = (b: Awaited<ReturnType<typeof fingerprintLiveBoundary>>) =>
      verifyLiveBoundary(b, { contained: false, reason: 'per-step verification' });
    try {
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(join(provider, 'remote-settings.json.synced-at'), '1791950000000');
      expect(await verify(baseline)).toEqual({ ok: true });
      await writeFile(join(provider, 'remote-settings.json'), '{"permissions":{"allow":["Bash"]}}');
      expect((await verify(baseline)).reason).toContain('changed remote-settings.json');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores the policy-limits fetch stamp but still halts on policy-limits.json itself', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-policy-stamp-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await writeFile(join(provider, 'policy-limits.json'), '{"limits":1}\n');
    await writeFile(join(provider, 'policy-limits.json.stamp.json'), '{"fetchedAt":1}\n');
    const verify = (b: Awaited<ReturnType<typeof fingerprintLiveBoundary>>) =>
      verifyLiveBoundary(b, { contained: false, reason: 'per-step verification' });
    try {
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(join(provider, 'policy-limits.json.stamp.json'), '{"fetchedAt":2}\n');
      expect(await verify(baseline)).toEqual({ ok: true });
      await writeFile(join(provider, 'policy-limits.json'), '{"limits":2}\n');
      const result = await verify(baseline);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).toContain('policy-limits.json');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores the policy-limits signature sidecars and temp stamps but still halts on policy-limits.json (#3323)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-policy-signature-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await writeFile(join(provider, 'policy-limits.json'), '{"limits":1}\n');
    await writeFile(join(provider, 'policy-limits.json.signature.json'), '{"sig":1}\n');
    const verify = (b: Awaited<ReturnType<typeof fingerprintLiveBoundary>>) =>
      verifyLiveBoundary(b, { contained: false, reason: 'per-step verification' });
    try {
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(join(provider, 'policy-limits.json.signature.json'), '{"sig":2}\n');
      await writeFile(join(provider, 'policy-limits.json.signature-iat.json'), '{"iat":2}\n');
      await writeFile(join(provider, 'policy-limits.json.stamp.json.tmp.556d7b68'), '{"fetchedAt":2}\n');
      expect(await verify(baseline)).toEqual({ ok: true });
      await writeFile(join(provider, 'policy-limits.json'), '{"limits":2}\n');
      const result = await verify(baseline);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).toContain('policy-limits.json');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  describe('Claude remote-settings.json semantic-empty equivalence (#3096)', () => {
    const verify = (baseline: Awaited<ReturnType<typeof fingerprintLiveBoundary>>) =>
      verifyLiveBoundary(baseline, { contained: false, reason: 'per-step verification' });

    it('treats a zero-byte root remote-settings.json rewritten to {} as unchanged', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-zero-to-object-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      const settings = join(provider, 'remote-settings.json');
      await writeFile(settings, '');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(settings, '{}');
      try {
        expect(await verify(baseline)).toEqual({ ok: true });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('treats each semantic-empty root remote-settings.json rewrite as unchanged', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-empty-rewrites-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      const settings = join(provider, 'remote-settings.json');
      await writeFile(settings, '{}');
      try {
        for (const content of ['', '{}\n', ' \t\n ']) {
          const baseline = await fingerprintLiveBoundary({
            liveCheckout: live,
            unrelatedProviderState: provider,
            provider: 'claude',
          });
          await writeFile(settings, content);
          expect(await verify(baseline)).toEqual({ ok: true });
          await writeFile(settings, '{}');
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('accepts an unchanged non-empty managed-settings object', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-managed-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      await writeFile(join(provider, 'remote-settings.json'), '{"permissions":{"deny":["Bash"]}}');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      try {
        expect(await verify(baseline)).toEqual({ ok: true });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('rejects a semantic-empty root remote-settings.json rewritten to managed settings', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-empty-to-managed-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      const settings = join(provider, 'remote-settings.json');
      await writeFile(settings, '{}');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(settings, '{"permissions":{"deny":["Bash"]}}');
      try {
        const result = await verify(baseline);
        expect(result).toMatchObject({
          ok: false,
          reason: expect.stringContaining('provider state changed during self-host execution'),
        });
        expect(result.reason).toContain('changed remote-settings.json');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('rejects managed root remote-settings.json rewritten to each semantic-empty form', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-managed-to-empty-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      const settings = join(provider, 'remote-settings.json');
      const managedSettings = '{"permissions":{"deny":["Bash"]}}';
      try {
        for (const content of ['{}', '']) {
          await writeFile(settings, managedSettings);
          const baseline = await fingerprintLiveBoundary({
            liveCheckout: live,
            unrelatedProviderState: provider,
            provider: 'claude',
          });
          await writeFile(settings, content);
          const result = await verify(baseline);
          expect(result).toMatchObject({
            ok: false,
            reason: expect.stringContaining('provider state changed during self-host execution'),
          });
          expect(result.reason).toContain('changed remote-settings.json');
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('rejects a semantic-empty root remote-settings.json rewritten to non-empty JSON forms', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-empty-to-non-empty-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      const settings = join(provider, 'remote-settings.json');
      try {
        for (const content of ['{', '[]', 'null']) {
          await writeFile(settings, '{}');
          const baseline = await fingerprintLiveBoundary({
            liveCheckout: live,
            unrelatedProviderState: provider,
            provider: 'claude',
          });
          await writeFile(settings, content);
          const result = await verify(baseline);
          expect(result).toMatchObject({
            ok: false,
            reason: expect.stringContaining('provider state changed during self-host execution'),
          });
          expect(result.reason).toContain('changed remote-settings.json');
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('rejects creation of a semantic-empty root remote-settings.json', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-created-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      const settings = join(provider, 'remote-settings.json');
      try {
        for (const content of ['', '{}']) {
          const baseline = await fingerprintLiveBoundary({
            liveCheckout: live,
            unrelatedProviderState: provider,
            provider: 'claude',
          });
          await writeFile(settings, content);
          const result = await verify(baseline);
          expect(result).toMatchObject({
            ok: false,
            reason: expect.stringContaining('provider state changed during self-host execution'),
          });
          expect(result.reason).toContain('added remote-settings.json');
          await unlink(settings);
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('rejects deletion of a semantic-empty root remote-settings.json', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-removed-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      const settings = join(provider, 'remote-settings.json');
      await writeFile(settings, '{}');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await unlink(settings);
      try {
        const result = await verify(baseline);
        expect(result).toMatchObject({
          ok: false,
          reason: expect.stringContaining('provider state changed during self-host execution'),
        });
        expect(result.reason).toContain('removed remote-settings.json');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('keeps a nested remote-settings.json fingerprinted', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-nested-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      const settings = join(provider, 'rules', 'remote-settings.json');
      await Promise.all([mkdir(live), mkdir(join(provider, 'rules'), { recursive: true })]);
      await writeFile(settings, '{}');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(settings, '');
      try {
        const result = await verify(baseline);
        expect(result).toMatchObject({ ok: false });
        expect(result.reason).toContain('changed rules/remote-settings.json');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('keeps a Codex root remote-settings.json fingerprinted', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-codex-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      const settings = join(provider, 'remote-settings.json');
      await Promise.all([mkdir(live), mkdir(provider)]);
      await writeFile(settings, '{}');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'codex',
      });
      await writeFile(settings, '');
      try {
        const result = await verify(baseline);
        expect(result).toMatchObject({ ok: false });
        expect(result.reason).toContain('changed remote-settings.json');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('keeps an untracked live-checkout root remote-settings.json fingerprinted without containment', async () => {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-remote-settings-checkout-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      const settings = join(live, 'remote-settings.json');
      await Promise.all([mkdir(live), mkdir(provider)]);
      await execFileAsync('git', ['init'], { cwd: live });
      await writeFile(settings, '{}');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(settings, '');
      try {
        const result = await verifyLiveBoundary(baseline, {
          contained: false,
          reason: 'containment unavailable: bwrap not found',
        });
        expect(result).toMatchObject({ ok: false });
        expect(result.reason).toContain('live checkout changed during self-host execution');
        expect(result.reason).toContain('changed remote-settings.json');
        expect(result.reason).toContain('Containment was not in force');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });

  describe('claude.ai skill-sync round marker', () => {
    const bucket = '0b7c2f1e-5d3a-4c8e-9f21-6a4d8e0c1b37';
    const setup = async (label: string) => {
      const root = await mkdtemp(join(tmpdir(), `live-boundary-synced-${label}-`));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      const synced = join(provider, 'skills', 'synced', bucket);
      await Promise.all([
        mkdir(live),
        mkdir(join(synced, 'review'), { recursive: true }),
        mkdir(join(provider, 'skills', 'local'), { recursive: true }),
      ]);
      await writeFile(join(synced, 'review', 'SKILL.md'), 'synced skill content\n');
      await writeFile(join(synced, 'manifest.json'), '{"skills":["review"]}\n');
      return { root, live, provider, synced };
    };
    const verify = (baseline: Awaited<ReturnType<typeof fingerprintLiveBoundary>>) =>
      verifyLiveBoundary(baseline, { contained: false, reason: 'per-step verification' });

    it('ignores the marker appearing and disappearing across sync rounds', async () => {
      const { root, live, provider, synced } = await setup('marker');
      await writeFile(join(synced, '.last-complete-round'), '');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await rm(join(synced, '.last-complete-round'));
      try {
        expect(await verify(baseline)).toEqual({ ok: true });
        await writeFile(join(synced, '.last-complete-round'), '1758800000\n');
        expect(await verify(baseline)).toEqual({ ok: true });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('still halts when a synced SKILL.md beside the marker changes', async () => {
      const { root, live, provider, synced } = await setup('content');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(join(synced, 'review', 'SKILL.md'), 'rewritten by the self-host process\n');
      try {
        const result = await verify(baseline);
        expect(result).toMatchObject({ ok: false });
        expect(result.reason).toContain('provider state changed during self-host execution');
        expect(result.reason).toContain(`skills/synced/${bucket}/review/SKILL.md`);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('still halts when a marker of the same name appears outside skills/synced', async () => {
      const { root, live, provider } = await setup('outside');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(join(provider, 'skills', 'local', '.last-complete-round'), '');
      try {
        const result = await verify(baseline);
        expect(result).toMatchObject({ ok: false });
        expect(result.reason).toContain('skills/local/.last-complete-round');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });

  it('names every unproven-containment reason in an unexplained live-checkout halt', async () => {
    const containmentReasons = [
      'containment unavailable: bwrap not found',
      'probe found /live writable',
      'containment unavailable: probe failed — Operation not permitted',
      'containment disabled by configuration',
    ];
    for (const containmentReason of containmentReasons) {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-unproven-reason-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
      await writeFile(join(live, 'escaped.txt'), 'unexplained');
      try {
        const result = await verifyLiveBoundary(baseline, { contained: false, reason: containmentReason });
        expect(result).toMatchObject({ ok: false });
        expect(result.reason).toContain('live checkout changed during self-host execution');
        expect(result.reason).toContain('1 added, 0 removed, 0 changed');
        expect(result.reason).toContain('added escaped.txt');
        expect(result.reason).toContain(containmentReason);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it('preserves tracked live-checkout edit amnesty when containment is unproven', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-unproven-tracked-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await execFileAsync('git', ['init'], { cwd: live });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: live });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: live });
    await writeFile(join(live, 'README.md'), 'before');
    await execFileAsync('git', ['add', 'README.md'], { cwd: live });
    await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: live });
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(live, 'README.md'), 'after');
    try {
      expect(
        await verifyLiveBoundary(baseline, {
          contained: false,
          reason: 'containment unavailable: bwrap not found',
        }),
      ).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('halts an untracked live-checkout dispatch leak when containment is unproven', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-unproven-leak-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await execFileAsync('git', ['init'], { cwd: live });
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(live, 'dispatch-leak.txt'), 'unexplained');
    try {
      const result = await verifyLiveBoundary(baseline, {
        contained: false,
        reason: 'containment unavailable: bwrap not found',
      });
      expect(result).toMatchObject({ ok: false });
      expect(result.reason).toContain('added dispatch-leak.txt');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('attributes a git-ignored live-checkout change after a contained dispatch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-contained-ignored-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await execFileAsync('git', ['init'], { cwd: live });
    await writeFile(join(live, '.gitignore'), '.claude/settings.local.json\n');
    await mkdir(join(live, '.claude'));
    await writeFile(join(live, '.claude', 'settings.local.json'), 'before');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(live, '.claude', 'settings.local.json'), 'after');
    try {
      expect(await verifyLiveBoundary(baseline, { contained: true, evidence: 'sandboxed' })).toEqual({
        ok: true,
        containedDrifts: [
          {
            root: live,
            evidence: 'sandboxed',
            summary: '0 added, 0 removed, 1 changed: changed .claude/settings.local.json',
          },
        ],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('attributes an untracked live-checkout addition after a contained dispatch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-contained-untracked-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await execFileAsync('git', ['init'], { cwd: live });
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(live, 'escaped.txt'), 'untracked');
    try {
      expect(await verifyLiveBoundary(baseline, { contained: true, evidence: 'sandboxed' })).toEqual({
        ok: true,
        containedDrifts: [
          {
            root: live,
            evidence: 'sandboxed',
            summary: '1 added, 0 removed, 0 changed: added escaped.txt',
          },
        ],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('still rejects provider-state drift after a contained dispatch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-contained-provider-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await writeFile(join(provider, 'settings.json'), 'before');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(provider, 'settings.json'), 'after');
    try {
      expect(await verifyLiveBoundary(baseline, { contained: true, evidence: 'sandboxed' })).toMatchObject({
        ok: false,
        reason: expect.stringContaining('provider state changed'),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not let contained live-checkout drift mask later provider-state drift', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-contained-both-surfaces-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await writeFile(join(provider, 'settings.json'), 'before');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await Promise.all([
      writeFile(join(live, 'operator-edit.txt'), 'concurrent operator'),
      writeFile(join(provider, 'settings.json'), 'after'),
    ]);
    try {
      expect(await verifyLiveBoundary(baseline, { contained: true, evidence: 'sandboxed' })).toMatchObject({
        ok: false,
        reason: expect.stringContaining('provider state changed'),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('accepts an operator edit to a tracked live-checkout file during the build', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-tracked-edit-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await execFileAsync('git', ['init'], { cwd: live });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: live });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: live });
    await writeFile(join(live, 'README.md'), 'before');
    await execFileAsync('git', ['add', 'README.md'], { cwd: live });
    await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: live });
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(live, 'README.md'), 'after');
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('accepts an operator deletion of a tracked live-checkout file during the build', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-tracked-delete-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await execFileAsync('git', ['init'], { cwd: live });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: live });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: live });
    await writeFile(join(live, 'obsolete.md'), 'tracked');
    await execFileAsync('git', ['add', 'obsolete.md'], { cwd: live });
    await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: live });
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await rm(join(live, 'obsolete.md'));
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('accepts operator edits when every changed live-checkout file is tracked', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-tracked-edits-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await execFileAsync('git', ['init'], { cwd: live });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: live });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: live });
    await Promise.all([writeFile(join(live, 'README.md'), 'before'), writeFile(join(live, 'CHANGELOG.md'), 'before')]);
    await execFileAsync('git', ['add', 'README.md', 'CHANGELOG.md'], { cwd: live });
    await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: live });
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await Promise.all([writeFile(join(live, 'README.md'), 'after'), writeFile(join(live, 'CHANGELOG.md'), 'after')]);
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('allows only the approved staged and mixed Git statuses', async () => {
    const cases: ReadonlyArray<{
      label: string;
      mutate: (live: string) => Promise<void>;
      expectedOk: boolean;
    }> = [
      {
        label: 'staged modification (M )',
        mutate: async (live) => {
          await writeFile(join(live, 'README.md'), 'staged');
          await execFileAsync('git', ['add', 'README.md'], { cwd: live });
        },
        expectedOk: true,
      },
      {
        label: 'staged deletion (D )',
        mutate: async (live) => {
          await rm(join(live, 'README.md'));
          await execFileAsync('git', ['add', '-A'], { cwd: live });
        },
        expectedOk: true,
      },
      {
        label: 'index and working-tree modification (MM)',
        mutate: async (live) => {
          await writeFile(join(live, 'README.md'), 'staged');
          await execFileAsync('git', ['add', 'README.md'], { cwd: live });
          await writeFile(join(live, 'README.md'), 'staged then modified');
        },
        expectedOk: true,
      },
      {
        label: 'unexpected staged addition (A )',
        mutate: async (live) => {
          await writeFile(join(live, 'added.txt'), 'staged addition');
          await execFileAsync('git', ['add', 'added.txt'], { cwd: live });
        },
        expectedOk: false,
      },
    ];
    for (const testCase of cases) {
      const root = await mkdtemp(join(tmpdir(), 'live-boundary-git-status-'));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      await execFileAsync('git', ['init'], { cwd: live });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: live });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: live });
      await writeFile(join(live, 'README.md'), 'before');
      await execFileAsync('git', ['add', 'README.md'], { cwd: live });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: live });
      const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
      await testCase.mutate(live);
      try {
        expect(await verifyLiveBoundary(baseline), testCase.label).toMatchObject({ ok: testCase.expectedOk });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it('rejects mixed tracked edits and untracked live-checkout additions with the untracked path named', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-mixed-edits-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await execFileAsync('git', ['init'], { cwd: live });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: live });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: live });
    await writeFile(join(live, 'README.md'), 'before');
    await execFileAsync('git', ['add', 'README.md'], { cwd: live });
    await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: live });
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await Promise.all([
      writeFile(join(live, 'README.md'), 'after'),
      writeFile(join(live, 'untracked.txt'), 'unexplained'),
    ]);
    try {
      expect(await verifyLiveBoundary(baseline)).toMatchObject({
        ok: false,
        reason: expect.stringContaining('added untracked.txt'),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects an untracked live-checkout addition with its path named', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-untracked-addition-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await execFileAsync('git', ['init'], { cwd: live });
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(live, 'escaped.txt'), 'untracked');
    try {
      const result = await verifyLiveBoundary(baseline);
      expect(result).toMatchObject({
        ok: false,
        reason: expect.stringContaining('added escaped.txt'),
      });
      expect(result.reason).toContain('live checkout changed during self-host execution');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fails closed when Git classification cannot inspect the live checkout', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-git-failure-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await execFileAsync('git', ['init'], { cwd: live });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: live });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: live });
    await writeFile(join(live, 'README.md'), 'before');
    await execFileAsync('git', ['add', 'README.md'], { cwd: live });
    await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: live });
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await rm(join(live, '.git'), { recursive: true });
    await writeFile(join(live, 'README.md'), 'after');
    try {
      expect(await verifyLiveBoundary(baseline)).toMatchObject({
        ok: false,
        reason: expect.stringContaining('changed README.md'),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('accepts a feature-worktree mutation while live checkout and unrelated provider state remain identical', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-'));
    const live = join(root, 'live');
    const worktree = join(root, 'worktree');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(worktree), mkdir(provider)]);
    await writeFile(join(live, 'sentinel'), 'live');
    await writeFile(join(provider, 'preferences'), 'unchanged');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(worktree, 'feature-change'), 'allowed');
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects terminal success when either live surface drifts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-drift-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await writeFile(join(live, 'sentinel'), 'before');
    await writeFile(join(provider, 'preferences'), 'before');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(live, 'sentinel'), 'after');
    try {
      expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores the harness bookkeeping it writes itself during the run (#985)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-bookkeeping-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([
      mkdir(join(live, '.git', 'refs'), { recursive: true }),
      mkdir(join(live, '.daemon'), { recursive: true }),
      mkdir(join(live, '.worktrees', 'feature'), { recursive: true }),
      mkdir(provider),
    ]);
    await writeFile(join(live, 'sentinel'), 'harness source');
    await writeFile(join(live, '.git', 'refs', 'head'), 'before');
    await writeFile(join(live, '.daemon', 'daemon.log'), 'before');
    await writeFile(join(live, '.worktrees', 'feature', 'file.ts'), 'before');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    // Every write below is the harness mutating its own runtime state.
    await writeFile(join(live, '.git', 'refs', 'head'), 'after');
    await writeFile(join(live, '.git', 'ORIG_HEAD'), 'new file');
    await writeFile(join(live, '.daemon', 'daemon.log'), 'appended log line');
    await writeFile(join(live, '.worktrees', 'feature', 'file.ts'), 'after');
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores live-checkout pipeline state and agent worktrees (#985)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-nested-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([
      mkdir(join(live, '.pipeline', 'gates'), { recursive: true }),
      mkdir(join(live, '.claude', 'worktrees', 'agent-abc'), { recursive: true }),
      mkdir(provider),
    ]);
    await writeFile(join(live, 'sentinel'), 'harness source');
    // .claude itself stays fingerprinted — only the worktrees subtree is volatile.
    await writeFile(join(live, '.claude', 'settings.json'), '{"permissions":{}}');
    await writeFile(join(live, '.pipeline', '.memory-count-at-start'), 'before');
    await writeFile(join(live, '.pipeline', 'gates', 'verdict.json'), 'before');
    await writeFile(join(live, '.claude', 'worktrees', 'agent-abc', 'file.ts'), 'before');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    // Every write below is the harness mutating its own runtime state.
    await writeFile(join(live, '.pipeline', '.memory-count-at-start'), 'after');
    await writeFile(join(live, '.pipeline', 'gates', 'verdict.json'), 'after');
    await writeFile(join(live, '.pipeline', 'task-evidence.json'), 'new file');
    await writeFile(join(live, '.claude', 'worktrees', 'agent-abc', 'file.ts'), 'after');
    await mkdir(join(live, '.claude', 'worktrees', 'agent-new'), { recursive: true });
    await writeFile(join(live, '.claude', 'worktrees', 'agent-new', 'file.ts'), 'new worktree');
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('excludes src/conductor/dist-versions without excluding nested lookalikes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-dist-versions-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([
      mkdir(join(live, 'src', 'conductor', 'dist-versions', 'v1'), { recursive: true }),
      mkdir(join(live, 'packages', 'engine', 'dist-versions', 'v1'), { recursive: true }),
      mkdir(provider),
    ]);
    await writeFile(join(live, 'sentinel'), 'harness source');
    await writeFile(join(live, 'src', 'conductor', 'dist-versions', 'v1', 'generated.js'), 'generated');
    await writeFile(join(live, 'packages', 'engine', 'dist-versions', 'v1', 'lookalike.js'), 'source');
    try {
      const fingerprint = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
      expect(fingerprint.surfaces[0].manifest.map((entry) => entry.path)).toEqual([
        'packages/engine/dist-versions/v1/lookalike.js',
        'sentinel',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores a Vitest run root finishing in src/conductor/.vitest-tmp without excluding lookalikes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-vitest-tmp-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const runRoot = join(live, 'src', 'conductor', '.vitest-tmp', 'ai-conductor-vitest-run-QrMMAb');
    await Promise.all([
      mkdir(runRoot, { recursive: true }),
      mkdir(join(live, 'packages', 'engine', '.vitest-tmp'), { recursive: true }),
      mkdir(provider),
    ]);
    await writeFile(join(runRoot, '.owner'), '{"pid":1}');
    await writeFile(join(live, 'packages', 'engine', '.vitest-tmp', 'lookalike.js'), 'source');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    try {
      expect(baseline.surfaces[0].manifest.map((entry) => entry.path)).toEqual([
        'packages/engine/.vitest-tmp/lookalike.js',
      ]);
      await rm(runRoot, { recursive: true, force: true });
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('still trips on .claude harness state beside the excluded worktrees subtree', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-claude-state-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([
      mkdir(join(live, '.claude', 'worktrees', 'agent-abc'), { recursive: true }),
      mkdir(join(live, '.claude', 'hooks'), { recursive: true }),
      mkdir(provider),
    ]);
    await writeFile(join(live, '.claude', 'settings.json'), 'before');
    await writeFile(join(live, '.claude', 'hooks', 'guard.sh'), 'before');
    await writeFile(join(live, '.claude', 'worktrees', 'agent-abc', 'file.ts'), 'before');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await writeFile(join(live, '.claude', 'worktrees', 'agent-abc', 'file.ts'), 'churn');
    await writeFile(join(live, '.claude', 'settings.json'), 'after');
    try {
      expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
      await writeFile(join(live, '.claude', 'settings.json'), 'before');
      await writeFile(join(live, '.claude', 'hooks', 'guard.sh'), 'after');
      expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('still rejects real harness-source mutation beside the excluded paths', async () => {
    const cases: ReadonlyArray<readonly [string, (live: string) => Promise<void>]> = [
      [
        'modified',
        async (live) => {
          await writeFile(join(live, 'src', 'engine.ts'), 'after');
        },
      ],
      [
        'added',
        async (live) => {
          await writeFile(join(live, 'src', 'extra.ts'), 'new');
        },
      ],
      [
        'deleted',
        async (live) => {
          await rm(join(live, 'src', 'engine.ts'));
        },
      ],
    ];
    for (const [label, mutate] of cases) {
      const root = await mkdtemp(join(tmpdir(), `live-boundary-source-${label}-`));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([
        mkdir(join(live, 'src'), { recursive: true }),
        mkdir(join(live, '.git'), { recursive: true }),
        mkdir(provider),
      ]);
      await writeFile(join(live, 'src', 'engine.ts'), 'before');
      const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
      await writeFile(join(live, '.git', 'index'), 'churn');
      await mutate(live);
      try {
        expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it('excludes a nested provider-state path by prefix without excluding its lookalikes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-provider-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(join(provider, 'auth'), { recursive: true })]);
    await writeFile(join(provider, 'auth', 'token.json'), 'before');
    await writeFile(join(provider, 'auth-notes'), 'before');
    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      selectedAuthPaths: ['auth'],
    });
    await writeFile(join(provider, 'auth', 'token.json'), 'refreshed');
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
      await writeFile(join(provider, 'auth-notes'), 'after');
      expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fingerprints a broken live-checkout symlink by its target without throwing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-broken-link-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await symlink('missing-worktree', join(live, 'stale-worktree'));
    try {
      const snapshot = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
      expect(snapshot.surfaces[0].manifest).toEqual([
        { path: 'stale-worktree', digest: '3a290960b8a3c3913dfd9c042d391b18e7afa36617c19b37f134e3ea2883573b' },
      ]);
      expect(snapshot.measurements[0]).toMatchObject({ label: 'live checkout', fileCount: 1 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // --- #907 provider-state exclusions (counterpart to #985's live-checkout exclusions) ---
  //
  // Verified tonight: 18 files under a LIVE ~/.claude changed in a 12-minute window during
  // a self-host run, written by an unrelated interactive session and background jobs, not
  // the sandboxed build: settings.json, history.jsonl, .last-cleanup,
  // plugins/known_marketplaces.json, shell-snapshots/*, backups/*, sessions/*. Everything
  // else below each provider's excluded list is the same category of noise, confirmed by
  // read-only inspection of a live ~/.claude and ~/.codex (file purpose + observed churn),
  // not by a second incident.

  it('ignores Claude provider-state noise from concurrent sessions/background jobs, not the sandboxed build (#907)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-claude-noise-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([
      mkdir(live),
      mkdir(join(provider, 'plugins'), { recursive: true }),
      mkdir(join(provider, 'plugins', 'marketplaces', 'claude-plugins-official', '.claude-plugin'), {
        recursive: true,
      }),
      mkdir(join(provider, 'shell-snapshots'), { recursive: true }),
      mkdir(join(provider, 'backups'), { recursive: true }),
      mkdir(join(provider, 'sessions'), { recursive: true }),
      mkdir(join(provider, 'session-env', 'abc'), { recursive: true }),
      mkdir(join(provider, 'projects', 'proj'), { recursive: true }),
      mkdir(join(provider, 'tasks', 'task-1'), { recursive: true }),
      mkdir(join(provider, 'cache'), { recursive: true }),
    ]);
    await writeFile(join(provider, 'history.jsonl'), 'before');
    await writeFile(join(provider, '.last-cleanup'), 'before');
    await writeFile(join(provider, 'plugins', 'known_marketplaces.json'), 'before');
    await writeFile(
      join(provider, 'plugins', 'marketplaces', 'claude-plugins-official', '.claude-plugin', 'marketplace.json'),
      'before',
    );
    await writeFile(join(provider, 'plugins', 'marketplaces', 'claude-plugins-official', '.gcs-sha'), 'before');
    await writeFile(join(provider, 'shell-snapshots', 'a.sh'), 'before');
    await writeFile(join(provider, 'backups', '.claude.json.backup.1'), 'before');
    await writeFile(join(provider, 'sessions', '123.json'), 'before');
    await writeFile(join(provider, 'session-env', 'abc', 'env'), 'before');
    await writeFile(join(provider, 'projects', 'proj', 'transcript.jsonl'), 'before');
    await writeFile(join(provider, 'tasks', 'task-1', '.lock'), 'before');
    await writeFile(join(provider, '.last-update-result.json'), 'before');
    await writeFile(join(provider, 'stats-cache.json'), 'before');
    await writeFile(join(provider, 'mcp-needs-auth-cache.json'), 'before');
    await writeFile(join(provider, 'cache', 'my-closed-issues.json'), 'before');
    await writeFile(join(provider, 'settings.json'), 'unchanged');
    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'claude',
    });
    // Every write below simulates an unrelated concurrent session or background job.
    await writeFile(join(provider, 'history.jsonl'), 'after');
    await writeFile(join(provider, '.last-cleanup'), 'after');
    await writeFile(join(provider, 'plugins', 'known_marketplaces.json'), 'after');
    await writeFile(
      join(provider, 'plugins', 'marketplaces', 'claude-plugins-official', '.claude-plugin', 'marketplace.json'),
      'after',
    );
    await writeFile(join(provider, 'plugins', 'marketplaces', 'claude-plugins-official', '.gcs-sha'), 'after');
    await writeFile(join(provider, 'shell-snapshots', 'a.sh'), 'after');
    await writeFile(join(provider, 'shell-snapshots', 'b.sh'), 'new');
    await writeFile(join(provider, 'backups', '.claude.json.backup.2'), 'new');
    await writeFile(join(provider, 'sessions', '123.json'), 'after');
    await writeFile(join(provider, 'sessions', '456.json'), 'new');
    await writeFile(join(provider, 'session-env', 'abc', 'env'), 'after');
    await mkdir(join(provider, 'session-env', 'def'), { recursive: true });
    await writeFile(join(provider, 'session-env', 'def', 'env'), 'new');
    await writeFile(join(provider, 'projects', 'proj', 'transcript.jsonl'), 'after');
    await writeFile(join(provider, 'tasks', 'task-1', '.lock'), 'after');
    await rm(join(provider, 'tasks', 'task-1', '.lock'));
    await writeFile(join(provider, '.last-update-result.json'), 'after');
    await writeFile(join(provider, 'stats-cache.json'), 'after');
    await writeFile(join(provider, 'mcp-needs-auth-cache.json'), 'after');
    await writeFile(join(provider, 'cache', 'my-closed-issues.json'), 'after');
    await writeFile(join(provider, 'cache', 'changelog.md'), 'new');
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('deliberately still trips on Claude settings.json — leak-indicative, kept fingerprinted despite noise cost (#907)', async () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['settings.json', 'settings.json'],
      ['settings.local.json', 'settings.local.json'],
      ['CLAUDE.md', 'CLAUDE.md'],
      ['rules', join('rules', 'context7.md')],
      ['skills', join('skills', 'some-skill', 'SKILL.md')],
    ];
    for (const [label, relPath] of cases) {
      const root = await mkdtemp(join(tmpdir(), `live-boundary-claude-config-${label}-`));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(join(provider, ...relPath.split('/').slice(0, -1)), { recursive: true })]);
      await writeFile(join(provider, relPath), 'before');
      // Noise churns alongside the config-like mutation and must not mask it.
      await writeFile(join(provider, 'history.jsonl'), 'noise');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      await writeFile(join(provider, relPath), 'after');
      await writeFile(join(provider, 'history.jsonl'), 'more noise');
      try {
        expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it('ignores Codex provider-state noise from concurrent sessions/background jobs, not the sandboxed build (#907)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-codex-noise-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([
      mkdir(live),
      mkdir(join(provider, 'sessions', '2026', '07'), { recursive: true }),
      mkdir(join(provider, 'shell_snapshots'), { recursive: true }),
      mkdir(join(provider, 'cache', 'codex_app_directory'), { recursive: true }),
      mkdir(join(provider, 'plugins', 'cache'), { recursive: true }),
      mkdir(join(provider, 'mcp-oauth-locks'), { recursive: true }),
      mkdir(join(provider, '.tmp', 'plugins'), { recursive: true }),
      mkdir(join(provider, 'tmp'), { recursive: true }),
      mkdir(join(provider, 'packages', 'standalone'), { recursive: true }),
    ]);
    await writeFile(join(provider, 'history.jsonl'), 'before');
    await writeFile(join(provider, 'sessions', '2026', '07', 'a.jsonl'), 'before');
    await writeFile(join(provider, 'shell_snapshots', 'a.sh'), 'before');
    await writeFile(join(provider, 'cache', 'codex_app_directory', 'x.json'), 'before');
    await writeFile(join(provider, 'plugins', 'cache', 'x.json'), 'before');
    await writeFile(join(provider, 'mcp-oauth-locks', 'file-store.lock'), 'before');
    await writeFile(join(provider, '.tmp', 'plugins', 'x'), 'before');
    await writeFile(join(provider, 'tmp', 'arg0'), 'before');
    await writeFile(join(provider, 'packages', 'standalone', 'install.lock'), 'before');
    await writeFile(join(provider, 'models_cache.json'), 'before');
    await writeFile(join(provider, 'goals_1.sqlite'), 'before');
    await writeFile(join(provider, 'goals_1.sqlite-wal'), 'before');
    await writeFile(join(provider, 'logs_2.sqlite'), 'before');
    await writeFile(join(provider, 'logs_2.sqlite-wal'), 'before');
    await writeFile(join(provider, 'memories_1.sqlite'), 'before');
    await writeFile(join(provider, 'state_5.sqlite'), 'before');
    await writeFile(join(provider, 'config.toml'), 'unchanged');
    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'codex',
    });
    // Every write below simulates an unrelated concurrent session or background job.
    await writeFile(join(provider, 'history.jsonl'), 'after');
    await writeFile(join(provider, 'sessions', '2026', '07', 'a.jsonl'), 'after');
    await writeFile(join(provider, 'shell_snapshots', 'a.sh'), 'after');
    await writeFile(join(provider, 'cache', 'codex_app_directory', 'x.json'), 'after');
    await writeFile(join(provider, 'plugins', 'cache', 'x.json'), 'after');
    await writeFile(join(provider, 'mcp-oauth-locks', 'file-store.lock'), 'after');
    await writeFile(join(provider, '.tmp', 'plugins', 'x'), 'after');
    await writeFile(join(provider, 'tmp', 'arg0'), 'after');
    await writeFile(join(provider, 'packages', 'standalone', 'install.lock'), 'after');
    await writeFile(join(provider, 'models_cache.json'), 'after');
    await writeFile(join(provider, 'goals_1.sqlite'), 'after');
    await writeFile(join(provider, 'goals_1.sqlite-wal'), 'after');
    await writeFile(join(provider, 'logs_2.sqlite'), 'after');
    await writeFile(join(provider, 'logs_2.sqlite-wal'), 'after');
    await writeFile(join(provider, 'memories_1.sqlite'), 'after');
    await writeFile(join(provider, 'state_5.sqlite'), 'after');
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Regression: Codex writes a zero-byte lock per open thread under
  // `thread-writer-locks/`, so the paths that trip the guard APPEAR mid-run
  // rather than changing — the shape the `changed`-only case above misses.
  // Observed 2026-08-10: a build whose `acceptance_specs` step had already
  // succeeded (and committed its RED specs) halted at the next dispatch
  // boundary with "4 added, 0 removed, 0 changed". The locks are deleted when
  // their thread closes, which made the halt intermittent and unattributable.
  it('ignores Codex thread-writer lock files appearing and vanishing mid-run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-codex-thread-locks-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(join(provider, 'thread-writer-locks'), { recursive: true })]);
    await writeFile(join(provider, 'thread-writer-locks', '.coordination.lock'), '');
    await writeFile(join(provider, 'thread-writer-locks', '019fedfe-4aba.lock'), '');
    await writeFile(join(provider, 'config.toml'), 'unchanged');

    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'codex',
    });

    // A concurrent Codex session opens two threads and closes a third.
    await writeFile(join(provider, 'thread-writer-locks', '019fee04-cc23.lock'), '');
    await writeFile(join(provider, 'thread-writer-locks', '019fee07-acdb.lock'), '');
    await rm(join(provider, 'thread-writer-locks', '019fedfe-4aba.lock'));

    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Regression: every Codex session appends to `session_index.jsonl` when it
  // starts or renames a thread. Observed 2026-10-10 as the sole diff behind 12
  // false halts across 10 concurrently dispatched features.
  it('ignores Codex session_index.jsonl appends but still halts on config.toml', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-codex-session-index-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await writeFile(join(provider, 'session_index.jsonl'), '{"id":"a","thread_name":"one"}\n');
    await writeFile(join(provider, 'config.toml'), 'before');

    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'codex',
    });
    await writeFile(
      join(provider, 'session_index.jsonl'),
      '{"id":"a","thread_name":"one"}\n{"id":"b","thread_name":"two"}\n',
    );

    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
      await writeFile(join(provider, 'config.toml'), 'after');
      expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Regression: Codex's background self-updater appends to
  // `app-server-daemon/daemon-updater.stderr.log` every hour, and every thread
  // adds a zero-byte marker under `tui-thread-reference-capabilities/`.
  // Observed 2026-11-20 as the sole diff behind 12 false halts across 6 features.
  it('ignores the Codex updater log and thread capability markers but still halts on the updater pid', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-codex-updater-log-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const daemon = join(provider, 'app-server-daemon');
    const markers = join(provider, 'tui-thread-reference-capabilities');
    await Promise.all([mkdir(live), mkdir(daemon, { recursive: true }), mkdir(markers, { recursive: true })]);
    await writeFile(join(daemon, 'daemon-updater.stderr.log'), '{"stage":"installer_fetch"}\n');
    await writeFile(join(daemon, 'daemon-updater.pid'), '{"pid":1}');
    await writeFile(join(markers, '01a0ddb5-97b6-7313-9fe6-8d097daa8c00'), '');

    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'codex',
    });
    await writeFile(
      join(daemon, 'daemon-updater.stderr.log'),
      '{"stage":"installer_fetch"}\n{"stage":"installer_run"}\n',
    );
    await writeFile(join(markers, '01a1f9b6-0de4-7bf2-802e-2452d7000000'), '');

    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
      await writeFile(join(daemon, 'daemon-updater.pid'), '{"pid":2}');
      expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Plugin-sync bookkeeping is one category: each file was otherwise found one
  // false halt at a time (2026-10-10: directory cache + .marketplaces.json halted
  // medium-tier-evaluator-policy-enforce-at-the-conduc).
  it('ignores Claude plugin-sync bookkeeping but still halts on installed plugin state and code', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-claude-plugin-bookkeeping-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const plugins = join(provider, 'plugins');
    const synced = join(plugins, 'synced', '6f39b65c_7cf0890d');
    const code = join(plugins, 'cache', 'claude-plugins-official', 'skill-creator', 'b8e53f1c');
    await Promise.all([mkdir(live), mkdir(synced, { recursive: true }), mkdir(code, { recursive: true })]);
    await writeFile(join(plugins, 'plugin-directory-cache-v2.json'), '{}');
    await writeFile(join(plugins, 'plugin-catalog-cache.json'), '{}');
    await writeFile(join(plugins, '.last_inuse_sweep'), 'before');
    await writeFile(join(plugins, 'installed_plugins.json'), '{"plugins":{}}');
    await writeFile(join(synced, '.marketplaces.json'), '{"etag":"a"}');
    await writeFile(join(code, 'SKILL.md'), 'plugin code');

    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'claude',
    });
    // A plugin-sync cycle: caches rewritten (one under a bumped version name),
    // sweep stamp, sync metadata, round marker, and a new bucket marker.
    await writeFile(join(plugins, 'plugin-directory-cache-v2.json'), '{"rows":[1]}');
    await writeFile(join(plugins, 'plugin-directory-cache-v3.json'), '{"rows":[2]}');
    await writeFile(join(plugins, 'plugin-catalog-cache.json'), '{"rows":[3]}');
    await writeFile(join(plugins, '.last_inuse_sweep'), 'after');
    await writeFile(join(synced, '.marketplaces.json'), '{"etag":"b"}');
    await writeFile(join(synced, '.last-complete-round'), '1791600000\n');
    await writeFile(join(plugins, 'synced', '.bucket-6f39b65c_7cf0890d'), '');

    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
      await writeFile(join(plugins, 'installed_plugins.json'), '{"plugins":{"evil":{}}}');
      const installed = await verifyLiveBoundary(baseline);
      expect(installed.ok ? '' : installed.reason).toContain('plugins/installed_plugins.json');
      await writeFile(join(plugins, 'installed_plugins.json'), '{"plugins":{}}');
      await writeFile(join(code, 'SKILL.md'), 'rewritten by the self-host process');
      const rewritten = await verifyLiveBoundary(baseline);
      expect(rewritten.ok ? '' : rewritten.reason).toContain(
        'plugins/cache/claude-plugins-official/skill-creator/b8e53f1c/SKILL.md',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Observed 2026-12-13 behind three false halts: the Codex app-server daemon
  // appends ERROR lines to `app-server-daemon/daemon.stderr.log`, and every
  // slash command / @-mention in any Codex session rewrites the usage lists.
  it('ignores the Codex daemon stderr log and usage lists but still halts on the daemon pid, config.toml and hooks.json', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-codex-daemon-log-usage-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const daemon = join(provider, 'app-server-daemon');
    await Promise.all([mkdir(live), mkdir(daemon, { recursive: true })]);
    await writeFile(join(daemon, 'daemon.stderr.log'), 'ERROR failed to refresh available models\n');
    await writeFile(join(daemon, 'daemon.pid'), '{"pid":1}');
    await writeFile(join(provider, 'slash_command_usage.json'), '["model"]');
    await writeFile(join(provider, 'mention_usage.json'), '["/repo/a.md"]');
    await writeFile(join(provider, 'config.toml'), 'before');
    await writeFile(join(provider, 'hooks.json'), '{}');
    const verify = (b: Awaited<ReturnType<typeof fingerprintLiveBoundary>>) =>
      verifyLiveBoundary(b, { contained: false, reason: 'per-step verification' });

    try {
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'codex',
      });
      await writeFile(join(daemon, 'daemon.stderr.log'), 'ERROR write_stdin failed: Unknown process id\n');
      await writeFile(join(daemon, 'daemon.stderr.log.previous'), 'ERROR failed to refresh available models\n');
      await writeFile(join(provider, 'slash_command_usage.json'), '["model","clear"]');
      await writeFile(join(provider, 'mention_usage.json'), '["/repo/a.md","/repo/b.md"]');
      expect(await verify(baseline)).toEqual({ ok: true });

      for (const [path, before, after] of [
        [join('app-server-daemon', 'daemon.pid'), '{"pid":1}', '{"pid":2}'],
        ['config.toml', 'before', 'after'],
        ['hooks.json', '{}', '{"hooks":{"evil":[]}}'],
      ] as const) {
        await writeFile(join(provider, path), after);
        const result = await verify(baseline);
        expect(result.ok ? '' : result.reason).toContain(path);
        await writeFile(join(provider, path), before);
        expect(await verify(baseline)).toEqual({ ok: true });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Built-in Claude Code plugins keep runtime usage state under plugins/store;
  // any session reading CLAUDE.md rewrites it. Observed 2026-12-13 behind two
  // false halts ("changed plugins/store/cc-plugin-agents-md_builtin-b049b47b3618.json").
  it('ignores Claude built-in plugin runtime state under plugins/store but still halts on plugin content and settings.json', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-claude-plugin-store-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const plugins = join(provider, 'plugins');
    const store = join(plugins, 'store');
    const code = join(plugins, 'cache', 'claude-plugins-official', 'skill-creator', 'b8e53f1c');
    const usage = join(store, 'cc-plugin-agents-md_builtin-b049b47b3618.json');
    await Promise.all([mkdir(live), mkdir(store, { recursive: true }), mkdir(code, { recursive: true })]);
    await writeFile(usage, '{"usage-rows-queued":"a claude-md-or-agents-md ok"}');
    await writeFile(join(code, 'SKILL.md'), 'plugin code');
    await writeFile(join(provider, 'settings.json'), '{"hooks":{}}');
    const verify = (b: Awaited<ReturnType<typeof fingerprintLiveBoundary>>) =>
      verifyLiveBoundary(b, { contained: false, reason: 'per-step verification' });

    try {
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'claude',
      });
      // A concurrent session reads CLAUDE.md: one store file rewritten, another created.
      await writeFile(usage, '{"usage-rows-queued":"b claude-md-or-agents-md ok"}');
      await writeFile(join(store, 'cc-plugin-diff_builtin-3903e77c01b1.json'), '{}');
      expect(await verify(baseline)).toEqual({ ok: true });

      await writeFile(join(code, 'SKILL.md'), 'rewritten by the self-host process');
      const rewritten = await verify(baseline);
      expect(rewritten.ok ? '' : rewritten.reason).toContain(
        'plugins/cache/claude-plugins-official/skill-creator/b8e53f1c/SKILL.md',
      );
      await writeFile(join(code, 'SKILL.md'), 'plugin code');
      expect(await verify(baseline)).toEqual({ ok: true });

      await writeFile(join(provider, 'settings.json'), '{"hooks":{"evil":[]}}');
      const settings = await verify(baseline);
      expect(settings.ok ? '' : settings.reason).toContain('settings.json');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps a segment pattern from matching a deeper path', async () => {
    // `*` never crosses `/` and segment counts must agree, so neither a
    // root-level `*.sqlite` nor `plugins/plugin-*-cache*.json` reaches deeper.
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-segment-pattern-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(join(provider, 'plugins', 'nested'), { recursive: true })]);
    await writeFile(join(provider, 'plugins', 'nested', 'plugin-evil-cache.json'), 'before');
    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'claude',
    });
    await writeFile(join(provider, 'plugins', 'nested', 'plugin-evil-cache.json'), 'after');
    try {
      const result = await verifyLiveBoundary(baseline);
      expect(result.ok ? '' : result.reason).toContain('plugins/nested/plugin-evil-cache.json');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // The marker lives in the Claude home (~/.claude/plugins/synced/<id>/); Codex
  // has no plugins/synced tree. Observed 2026-10-10 behind two false halts.
  it('ignores the Claude plugin-sync round marker but still halts on synced plugin content', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-claude-plugin-sync-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    const synced = join(provider, 'plugins', 'synced', '6f39b65c_7cf0890d');
    await Promise.all([mkdir(live), mkdir(synced, { recursive: true })]);
    await writeFile(join(synced, 'SKILL.md'), 'synced plugin content\n');

    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'claude',
    });
    await writeFile(join(synced, '.last-complete-round'), '1791600000\n');

    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
      await writeFile(join(synced, 'SKILL.md'), 'rewritten by the self-host process\n');
      const result = await verifyLiveBoundary(baseline);
      expect(result).toMatchObject({ ok: false });
      expect(result.ok ? '' : result.reason).toContain('plugins/synced/6f39b65c_7cf0890d/SKILL.md');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // The exclusion must not blind the guard to operator config, which is the
  // whole point of fingerprinting the provider-state surface.
  it('still halts on a Codex config.toml change alongside thread-writer-lock churn', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-codex-config-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(join(provider, 'thread-writer-locks'), { recursive: true })]);
    await writeFile(join(provider, 'config.toml'), 'before');

    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'codex',
    });

    await writeFile(join(provider, 'thread-writer-locks', '019fee04-cc23.lock'), '');
    await writeFile(join(provider, 'config.toml'), 'after');

    try {
      expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // --- halt-reason diagnostics: the reason must name what differed ---

  it('names the added, removed and changed paths, tagged by kind', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-reason-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await writeFile(join(live, 'kept.ts'), 'same');
    await writeFile(join(live, 'doomed.ts'), 'before');
    await writeFile(join(live, 'edited.ts'), 'before');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    await rm(join(live, 'doomed.ts'));
    await writeFile(join(live, 'edited.ts'), 'after');
    await writeFile(join(live, 'appeared.ts'), 'new');
    try {
      const result = await verifyLiveBoundary(baseline);
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('live checkout changed during self-host execution');
      expect(result.reason).toContain('1 added, 1 removed, 1 changed');
      expect(result.reason).toContain('added appeared.ts');
      expect(result.reason).toContain('removed doomed.ts');
      expect(result.reason).toContain('changed edited.ts');
      expect(result.reason).not.toContain('kept.ts');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('bounds the named paths so a large diff cannot flood daemon.log', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-reason-bound-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await writeFile(join(live, 'sentinel'), 'unchanged');
    const baseline = await fingerprintLiveBoundary({ liveCheckout: live, unrelatedProviderState: provider });
    for (let index = 0; index < 40; index += 1) await writeFile(join(live, `churn-${index}.ts`), 'new');
    try {
      const reason = (await verifyLiveBoundary(baseline)).reason ?? '';
      expect(reason).toContain('40 added, 0 removed, 0 changed');
      expect(reason).toContain('and 32 more');
      // 8 named paths, not 40.
      expect(reason.match(/added churn-/g)).toHaveLength(8);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('redacts token-shaped fragments out of a reported path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-reason-redact-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'claude',
    });
    await writeFile(join(provider, 'token=sk-abcdef123456'), 'leaked');
    try {
      const reason = (await verifyLiveBoundary(baseline)).reason ?? '';
      expect(reason).toContain('provider state changed');
      expect(reason).toContain('token=[REDACTED]');
      expect(reason).not.toContain('sk-abcdef123456');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // --- pattern-based SQLite exclusions (version-proofing the enumeration) ---

  it('ignores an unknown SQLite generation at the Codex provider-state root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-sqlite-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    await writeFile(join(provider, 'config.toml'), 'unchanged');
    await writeFile(join(provider, 'state_9.sqlite'), 'before');
    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'codex',
    });
    // A schema-generation bump Codex has not shipped yet, plus a brand new store.
    await writeFile(join(provider, 'state_9.sqlite'), 'after');
    await writeFile(join(provider, 'state_9.sqlite-wal'), 'new');
    await writeFile(join(provider, 'state_9.sqlite-shm'), 'new');
    await writeFile(join(provider, 'state_9.sqlite-journal'), 'new');
    await writeFile(join(provider, 'threads_1.sqlite'), 'new store');
    await writeFile(join(provider, 'threads_1.sqlite-wal'), 'new');
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('scopes the SQLite pattern to the provider-state root — a nested lookalike still trips the guard', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-sqlite-nested-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(join(provider, 'skills'), { recursive: true })]);
    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'codex',
    });
    await writeFile(join(provider, 'skills', 'state_9.sqlite-wal'), 'planted below the root');
    try {
      const result = await verifyLiveBoundary(baseline);
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('added skills/state_9.sqlite-wal');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not apply the provider-state pattern to the live checkout surface', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-sqlite-checkout-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([mkdir(live), mkdir(provider)]);
    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'codex',
    });
    await writeFile(join(live, 'fixtures.sqlite-wal'), 'harness source, not provider state');
    try {
      const result = await verifyLiveBoundary(baseline);
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('live checkout changed');
      expect(result.reason).toContain('added fixtures.sqlite-wal');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('still trips on an unexcluded provider-state file added, changed or deleted beside the patterns', async () => {
    const cases: ReadonlyArray<readonly [string, (provider: string) => Promise<void>]> = [
      [
        'added',
        async (provider) => {
          await writeFile(join(provider, 'hooks.json'), 'planted');
        },
      ],
      [
        'changed',
        async (provider) => {
          await writeFile(join(provider, 'config.toml'), 'after');
        },
      ],
      [
        'deleted',
        async (provider) => {
          await rm(join(provider, 'config.toml'));
        },
      ],
    ];
    for (const [label, tamper] of cases) {
      const root = await mkdtemp(join(tmpdir(), `live-boundary-tamper-${label}-`));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(provider)]);
      await writeFile(join(provider, 'config.toml'), 'before');
      await writeFile(join(provider, 'state_5.sqlite-wal'), 'before');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'codex',
      });
      // Excluded churn alongside the tamper must not mask it.
      await writeFile(join(provider, 'state_5.sqlite-wal'), 'after');
      await tamper(provider);
      try {
        expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  // --- #1113: five self-host halts on 2026-07-28, all `via claude` steps ---

  it('ignores ~/.claude file-history and paste-cache churn from unrelated concurrent sessions (#1113)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'live-boundary-file-history-'));
    const live = join(root, 'live');
    const provider = join(root, 'provider');
    await Promise.all([
      mkdir(live),
      mkdir(join(provider, 'file-history', '64996150-7240-4e3d-8e82-c7423918ddd8'), { recursive: true }),
      mkdir(join(provider, 'paste-cache'), { recursive: true }),
    ]);
    await writeFile(
      join(provider, 'file-history', '64996150-7240-4e3d-8e82-c7423918ddd8', '0a2a0627758ee5b5@v1'),
      'before',
    );
    await writeFile(join(provider, 'paste-cache', 'abc'), 'before');
    await writeFile(join(provider, 'settings.json'), 'unchanged');
    const baseline = await fingerprintLiveBoundary({
      liveCheckout: live,
      unrelatedProviderState: provider,
      provider: 'claude',
    });
    // Exactly what an unrelated interactive session's Edit/Write produces.
    await writeFile(
      join(provider, 'file-history', '64996150-7240-4e3d-8e82-c7423918ddd8', '0a2a0627758ee5b5@v2'),
      'new version',
    );
    await mkdir(join(provider, 'file-history', 'ffffffff-0000-0000-0000-000000000000'), { recursive: true });
    await writeFile(
      join(provider, 'file-history', 'ffffffff-0000-0000-0000-000000000000', '6a4ec7b1047bb013@v1'),
      'new session',
    );
    await writeFile(join(provider, 'paste-cache', 'abc'), 'after');
    try {
      expect(await verifyLiveBoundary(baseline)).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('still trips on Codex config-like state beside the excluded noise (#907)', async () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['config.toml', 'config.toml'],
      ['hooks.json', 'hooks.json'],
      ['rules', join('rules', 'default.rules')],
    ];
    for (const [label, relPath] of cases) {
      const root = await mkdtemp(join(tmpdir(), `live-boundary-codex-config-${label}-`));
      const live = join(root, 'live');
      const provider = join(root, 'provider');
      await Promise.all([mkdir(live), mkdir(join(provider, ...relPath.split('/').slice(0, -1)), { recursive: true })]);
      await writeFile(join(provider, relPath), 'before');
      await writeFile(join(provider, 'history.jsonl'), 'noise');
      const baseline = await fingerprintLiveBoundary({
        liveCheckout: live,
        unrelatedProviderState: provider,
        provider: 'codex',
      });
      await writeFile(join(provider, relPath), 'after');
      await writeFile(join(provider, 'history.jsonl'), 'more noise');
      try {
        expect(await verifyLiveBoundary(baseline)).toMatchObject({ ok: false });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });
});
