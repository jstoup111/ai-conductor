// Covers: task:6, task:7, task:8, task:11, task:24
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import cp from 'node:child_process';
import { promisify } from 'node:util';
import { acquire, readPidRecord, type KillProbe } from '../../src/engine/daemon-lock.js';
import { openDaemonLog } from '../../src/engine/daemon-log.js';
import {
  computeStatusRow,
  renderExecutorVersionsSection,
  runDaemonStatus,
  runDaemonLogs,
  runDaemonStoriesRefs,
  detectDaemonObserveCommand,
  dispatchDaemonObserve,
} from '../../src/engine/daemon-observe-cli.js';
import { writeExecutorRecord } from '../../src/engine/executor-records.js';
import { renderDashboard, scanInheritedState } from '../../src/engine/daemon-dashboard.js';
import { dispatchKickbackBudgetCommand } from '../../src/engine/kickback-budget-cli.js';

const executorVersionSeam = vi.hoisted(() => ({ currentTarget: vi.fn() }));
vi.mock('../../src/engine/engine-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/engine/engine-store.js')>()),
  currentTarget: executorVersionSeam.currentTarget,
}));

const ENGINE_V1 = '20261019T120000Z-aaaaaaaaaaaa';
const ENGINE_V2 = '20261020T120000Z-bbbbbbbbbbbb';
const execFile = promisify(cp.execFile);

// Liveness probes: ALIVE = no throw; DEAD = throw ESRCH.
const ALIVE: KillProbe = () => {};
const DEAD: KillProbe = () => {
  const e = new Error('no such process') as NodeJS.ErrnoException;
  e.code = 'ESRCH';
  throw e;
};

// Tests live under test/ (outside src/), so they may write the pidfile literal
// directly — the boundary test only scans src/.
async function writePidfile(
  repo: string,
  rec: { pid: number; uuid?: string; startedAt?: string; engineDir?: string } | string,
): Promise<void> {
  await mkdir(join(repo, '.daemon'), { recursive: true });
  const body =
    typeof rec === 'string'
      ? rec
      : JSON.stringify({
          pid: rec.pid,
          uuid: rec.uuid ?? 'u-1',
          startedAt: rec.startedAt ?? '2026-06-27T00:00:00.000Z',
          ...(rec.engineDir !== undefined ? { engineDir: rec.engineDir } : {}),
        });
  await writeFile(join(repo, '.daemon', 'daemon.pid'), body, 'utf8');
}

describe('engine/daemon-observe-cli', () => {
  it('renders BUILD REVIEW aggregate and per-rubric metrics from merged feature event ledgers', async () => {
    const worktreeBase = join(root, '.worktrees');
    const featurePipeline = join(worktreeBase, 'build-review-metrics', '.pipeline');
    await mkdir(featurePipeline, { recursive: true });
    await writeFile(
      join(featurePipeline, 'events.jsonl'),
      [
        { type: 'build_review_rubric_result', rubric: 'scope', lapId: 'lap-1', verdict: 'FAIL', ts: 1 },
        { type: 'build_review_rubric_result', rubric: 'scope', lapId: 'lap-2', verdict: 'PASS', ts: 4 },
        { type: 'build_review_outer_verdict', lapId: 'lap-2', effectiveVerdict: 'PASS', ts: 5 },
      ]
        .map((event) => JSON.stringify(event))
        .join('\n') + '\n',
      'utf8',
    );
    await writeFile(
      join(featurePipeline, 'pipeline-events.jsonl'),
      [
        { type: 'build_review_rubric_skipped', rubric: 'tautology', lapId: 'lap-1', reason: 'disabled', ts: 2 },
        { type: 'build_review_cache_hit', rubric: 'scope', lapId: 'lap-2', ts: 3 },
        { type: 'build_review_rubric_infrastructure_failure', rubric: 'rootCause', lapId: 'lap-2', ts: 6 },
      ]
        .map((event) => JSON.stringify(event))
        .join('\n') + '\n',
      'utf8',
    );
    await mkdir(join(worktreeBase, 'broken-ledger', '.pipeline', 'events.jsonl'), { recursive: true });
    const logs: string[] = [];

    const state = await scanInheritedState({
      worktreeBase,
      processedDir: join(root, '.daemon', 'processed'),
      discover: async () => [],
      log: (line) => logs.push(line),
    });

    expect(renderDashboard(state)).toContain(
      'BUILD REVIEW: laps-to-pass=2; reduced coverage (skipped, not pass)=1; cache-hits=1; infrastructure-failures=1\n  raw scope: failures=1/2\n  skip reasons: disabled=1',
    );
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('broken-ledger');
  });

  it('renders present build-review dashboard metrics with skipped coverage explicitly not called pass, and omits absent metrics safely', () => {
    const base = {
      generatedAt: '2026-08-14T00:00:00.000Z',
      daemons: [],
      worktrees: [],
      halted: [],
      inProgress: [],
      pending: [],
      parked: [],
      processed: [],
      gated: [],
      waiting: [],
      eligible: [],
      ownerGate: { enabled: false, summary: 'off' },
    } as any;
    expect(
      renderDashboard({
        ...base,
        buildReviewMetrics: {
          lapsToPass: 2,
          skipped: 1,
          cacheHits: 3,
          infrastructureFailures: 0,
          rubricFailureRates: { scope: { failures: 1, judged: 2 } },
          skipReasons: { disabled: 1 },
        },
      }),
    ).toContain(
      'BUILD REVIEW: laps-to-pass=2; reduced coverage (skipped, not pass)=1; cache-hits=3; infrastructure-failures=0\n  raw scope: failures=1/2\n  skip reasons: disabled=1',
    );
    expect(renderDashboard(base)).not.toContain('BUILD REVIEW:');
  });
  let root: string;

  beforeEach(async () => {
    executorVersionSeam.currentTarget.mockReset().mockResolvedValue(ENGINE_V2);
    root = await mkdtemp(join(tmpdir(), 'daemon-observe-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function record(name: string, path: string) {
    return {
      schemaVersion: 1,
      name,
      path,
      status: 'registered' as const,
      registeredAt: '2026-06-27T00:00:00.000Z',
    };
  }

  describe('daemon-lock pidfile — engineDir (FR-14)', () => {
    it('a pidfile written via acquire() (the real daemon-lock path) carries an engineDir field', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      const result = await acquire(repo, ALIVE);
      expect(result.acquired).toBe(true);
      const rec = await readPidRecord(repo);
      expect(rec).not.toBeNull();
      expect(typeof rec?.engineDir).toBe('string');
      expect(rec?.engineDir?.length).toBeGreaterThan(0);
    });
  });

  describe('computeStatusRow', () => {
    it('classifies running when the pidfile owner is alive', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 4242 });
      const row = await computeStatusRow(record('repo', repo), ALIVE);
      expect(row.liveness).toBe('running');
      expect(row.pid).toBe(4242);
      expect(row.startedAt).toBe('2026-06-27T00:00:00.000Z');
    });

    it('classifies stale when the pidfile owner is dead', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 4242 });
      const row = await computeStatusRow(record('repo', repo), DEAD);
      expect(row.liveness).toBe('stale');
      expect(row.pid).toBe(4242);
    });

    it('classifies stopped when there is no pidfile', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      const row = await computeStatusRow(record('repo', repo), ALIVE);
      expect(row.liveness).toBe('stopped');
      expect(row.pid).toBeUndefined();
    });

    it('treats a corrupt pidfile as stopped (no crash)', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, '{ not json');
      const row = await computeStatusRow(record('repo', repo), ALIVE);
      expect(row.liveness).toBe('stopped');
    });

    it('marks a registered path that no longer exists as path-missing', async () => {
      const row = await computeStatusRow(record('gone', join(root, 'gone')), ALIVE);
      expect(row.liveness).toBe('path-missing');
    });

    it('surfaces the last log line as activity', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      const sink = await openDaemonLog(repo);
      sink.write('[daemon] · ✓ gate loop converged');
      await sink.close();
      const row = await computeStatusRow(record('repo', repo), ALIVE);
      expect(row.lastActivity).toBe('[daemon] · ✓ gate loop converged');
      expect(row.lastActivityAt).toBeDefined();
    });

    it('renders "version:<id>" when the pidfile engineDir contains a dist-versions/<id> segment (FR-14)', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, {
        pid: 4242,
        engineDir: '/opt/app/dist-versions/20260704T000000Z-abc123abc123',
      });
      const registryPath = join(root, 'registry.json');
      await writeFile(registryPath, JSON.stringify([record('repo', repo)]), 'utf8');

      const out: string[] = [];
      await runDaemonStatus({ registryPath, kill: ALIVE, out: (l) => out.push(l) });
      expect(out.join('\n')).toContain('version:20260704T000000Z-abc123abc123');
    });

    it('renders "version-unknown" when the pidfile has no engineDir (legacy record)', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 4242 });
      const registryPath = join(root, 'registry.json');
      await writeFile(registryPath, JSON.stringify([record('repo', repo)]), 'utf8');

      const out: string[] = [];
      await runDaemonStatus({ registryPath, kill: ALIVE, out: (l) => out.push(l) });
      expect(out.join('\n')).toContain('version:version-unknown');
    });
  });

  describe('executor engine versions (Task 24)', () => {
    async function writeExecutor(repo: string, slug: string, engineVersionId: string): Promise<void> {
      await writeExecutorRecord(repo, slug, {
        pid: 99,
        engineDir: `/engine-store/dist-versions/${engineVersionId}`,
        engineVersionId,
        startedAt: '2026-10-20T12:00:00.000Z',
      });
    }

    it('renders live executor pins and an older stale supervisor against current v2', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 42, engineDir: `/engine-store/dist-versions/${ENGINE_V1}` });
      await writeExecutor(repo, 'v1-feature', ENGINE_V1);
      await writeExecutor(repo, 'v2-feature', ENGINE_V2);
      const out: string[] = [];

      await renderExecutorVersionsSection(repo, (line) => out.push(line));

      expect(out).toEqual([
        `  EXECUTOR ENGINE CURRENT: ${ENGINE_V2}`,
        `  SUPERVISOR ENGINE: ${ENGINE_V1} (older than current)`,
        `  EXECUTOR [v1-feature]: ${ENGINE_V1} (older than current)`,
        `  EXECUTOR [v2-feature]: ${ENGINE_V2}`,
      ]);
    });

    it('keeps readable executor rows when another executor record is unreadable', async () => {
      const repo = join(root, 'repo');
      await writeExecutor(repo, 'healthy', ENGINE_V2);
      await mkdir(join(repo, '.daemon', 'executors'), { recursive: true });
      await writeFile(join(repo, '.daemon', 'executors', 'broken.json'), '{not json', 'utf8');
      const out: string[] = [];

      await renderExecutorVersionsSection(repo, (line) => out.push(line));

      expect(out).toContain('  EXECUTOR [broken]: version unknown — record unreadable');
      expect(out).toContain(`  EXECUTOR [healthy]: ${ENGINE_V2}`);
    });

    it('renders an unresolvable current engine and legacy dispatches as unknown without older markers', async () => {
      executorVersionSeam.currentTarget.mockRejectedValueOnce(new Error('dist unavailable'));
      const repo = join(root, 'repo');
      await writeExecutor(repo, 'supervisor-fallback', ENGINE_V2);
      await mkdir(join(repo, '.daemon'), { recursive: true });
      await writeFile(
        join(repo, '.daemon', 'events.jsonl'),
        JSON.stringify({
          type: 'feature_dispatch_started',
          slug: 'legacy-feature',
          kind: 'initial',
        }) + '\n',
        'utf8',
      );
      const out: string[] = [];

      await renderExecutorVersionsSection(repo, (line) => out.push(line));

      expect(out).toContain('  EXECUTOR ENGINE CURRENT: unknown');
      expect(out).toContain(`  EXECUTOR [supervisor-fallback]: ${ENGINE_V2}`);
      expect(out).toContain('  DISPATCH [legacy-feature]: engine unknown');
      expect(out.join('\n')).not.toContain('older than current');
    });
  });

  describe('computeStatusRow — state enum (FR-5)', () => {
    async function writePauseMarker(
      repo: string,
      meta: { pausedAt?: string; pausedBy?: string } | string = {},
    ): Promise<void> {
      await mkdir(join(repo, '.daemon'), { recursive: true });
      const body =
        typeof meta === 'string'
          ? meta
          : JSON.stringify({ pausedAt: meta.pausedAt ?? '2026-07-04T00:00:00.000Z', ...meta });
      await writeFile(join(repo, '.daemon', 'PAUSED'), body, 'utf8');
    }

    it('is "running" when live and not paused', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      const row = await computeStatusRow(record('repo', repo), ALIVE);
      expect(row.state).toBe('running');
    });

    it('is "stopped" when there is no pidfile and not paused', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      const row = await computeStatusRow(record('repo', repo), ALIVE);
      expect(row.state).toBe('stopped');
    });

    it('is "stale" when the pidfile owner is dead and not paused', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      const row = await computeStatusRow(record('repo', repo), DEAD);
      expect(row.state).toBe('stale');
    });

    it('is "paused" when live and the pause marker is present, with pausedAt/by', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      await writePauseMarker(repo, { pausedAt: '2026-07-04T01:00:00.000Z', pausedBy: 'james' });
      const row = await computeStatusRow(record('repo', repo), ALIVE);
      expect(row.state).toBe('paused');
      expect(row.pausedAt).toBe('2026-07-04T01:00:00.000Z');
      expect(row.pausedBy).toBe('james');
    });

    it('is "paused_dead" (composite) when paused and the pidfile owner is dead — shows both facts', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      await writePauseMarker(repo, { pausedAt: '2026-07-04T01:00:00.000Z' });
      const row = await computeStatusRow(record('repo', repo), DEAD);
      expect(row.state).toBe('paused_dead');
      expect(row.liveness).toBe('stale');
      expect(row.pausedAt).toBe('2026-07-04T01:00:00.000Z');
    });

    it('treats corrupt pause-marker metadata as paused, without throwing', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      await writePauseMarker(repo, '{ not json');
      const row = await computeStatusRow(record('repo', repo), ALIVE);
      expect(row.state).toBe('paused');
      expect(row.pausedAt).toBeUndefined();
    });

    it('a four-state fleet renders each state distinctly', async () => {
      const running = join(root, 'running');
      const paused = join(root, 'paused');
      const stopped = join(root, 'stopped');
      const stale = join(root, 'stale');
      await mkdir(running, { recursive: true });
      await mkdir(paused, { recursive: true });
      await mkdir(stopped, { recursive: true });
      await mkdir(stale, { recursive: true });
      await writePidfile(running, { pid: 1 });
      await writePidfile(paused, { pid: 2 });
      await writePauseMarker(paused);
      await writePidfile(stale, { pid: 3 });

      const kill: KillProbe = (pid) => {
        if (pid === 3) {
          const e = new Error('dead') as NodeJS.ErrnoException;
          e.code = 'ESRCH';
          throw e;
        }
      };

      const rows = await Promise.all([
        computeStatusRow(record('running', running), kill),
        computeStatusRow(record('paused', paused), kill),
        computeStatusRow(record('stopped', stopped), kill),
        computeStatusRow(record('stale', stale), kill),
      ]);
      expect(rows.map((r) => r.state)).toEqual(['running', 'paused', 'stopped', 'stale']);
      expect(new Set(rows.map((r) => r.state)).size).toBe(4);
    });
  });

  describe('computeStatusRow — restart-pending + two-layer liveness (FR-9/FR-12, T33)', () => {
    async function writeRestartMarker(
      repo: string,
      intent:
        | {
            requestedAt?: string;
            requestedBy?: string;
            blockingSlug?: string;
            drainSlugs?: string[];
          }
        | string = {},
    ): Promise<void> {
      await mkdir(join(repo, '.daemon'), { recursive: true });
      const body =
        typeof intent === 'string'
          ? intent
          : JSON.stringify({ requestedAt: intent.requestedAt ?? '2026-07-04T00:00:00.000Z', ...intent });
      await writeFile(join(repo, '.daemon', 'RESTART-PENDING'), body, 'utf8');
    }

    it('reports "restart-pending" state and surfaces the blocking slug while the marker is present', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      await writeRestartMarker(repo, { blockingSlug: 'feat-widgets' });
      const row = await computeStatusRow(record('repo', repo), ALIVE);
      expect(row.state).toBe('restart-pending');
      expect(row.restartPending?.blockingSlug).toBe('feat-widgets');
    });

    it('renders the literal "restart-pending (waiting on <slug>)" text via runDaemonStatus', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      await writeRestartMarker(repo, { blockingSlug: 'feat-widgets' });
      const registryPath = join(root, 'registry.json');
      await writeFile(registryPath, JSON.stringify([record('repo', repo)]), 'utf8');

      const out: string[] = [];
      await runDaemonStatus({ registryPath, kill: ALIVE, out: (l) => out.push(l) });
      expect(out.join('\n')).toContain('restart-pending (waiting on feat-widgets)');
    });

    it('renders every worker in a persisted restart drain set via runDaemonStatus', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      await writeRestartMarker(repo, { drainSlugs: ['feat-a', 'feat-b'] });
      const registryPath = join(root, 'registry.json');
      await writeFile(registryPath, JSON.stringify([record('repo', repo)]), 'utf8');

      const out: string[] = [];
      await runDaemonStatus({ registryPath, kill: ALIVE, out: (line) => out.push(line) });
      expect(out.join('\n')).toContain('restart-pending (waiting on feat-a, feat-b)');
    });

    it('does not consume the restart marker — it remains present across repeated status reads', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      await writeRestartMarker(repo, { blockingSlug: 'feat-widgets' });
      await computeStatusRow(record('repo', repo), ALIVE);
      const row2 = await computeStatusRow(record('repo', repo), ALIVE);
      expect(row2.state).toBe('restart-pending');
    });

    it('reports "dead-pane" when the tmux session is present but the pane has died', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      const row = await computeStatusRow(
        record('repo', repo),
        ALIVE,
        () => true, // session present
        () => true, // pane dead
      );
      expect(row.state).toBe('dead-pane');
      expect(row.sessionPresent).toBe(true);
      expect(row.paneDead).toBe(true);
    });

    it('distinguishes dead-pane from plain running (session present, pane alive)', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      await writePidfile(repo, { pid: 1 });
      const row = await computeStatusRow(
        record('repo', repo),
        ALIVE,
        () => true, // session present
        () => false, // pane alive
      );
      expect(row.state).toBe('running');
      expect(row.paneDead).toBe(false);
    });

    it('distinguishes dead-pane from stopped (no pidfile, no session)', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      const row = await computeStatusRow(
        record('repo', repo),
        ALIVE,
        () => false,
        () => false,
      );
      expect(row.state).toBe('stopped');
      expect(row.paneDead).toBe(false);
    });
  });

  describe('runDaemonStatus', () => {
    async function registry(records: unknown[]): Promise<string> {
      const p = join(root, 'registry.json');
      await writeFile(p, JSON.stringify(records), 'utf8');
      return p;
    }

    it('renders honored halted-feature inapplicability but excludes ordinary skipped steps', async () => {
      const repo = join(root, 'repo-inapplicable-halt');
      const declaredPipeline = join(repo, '.worktrees', 'declared-halt', '.pipeline');
      const ordinaryPipeline = join(repo, '.worktrees', 'ordinary-skip-halt', '.pipeline');
      await mkdir(declaredPipeline, { recursive: true });
      await mkdir(ordinaryPipeline, { recursive: true });
      await writeFile(join(declaredPipeline, 'HALT'), 'needs operator', 'utf8');
      await writeFile(join(ordinaryPipeline, 'HALT'), 'needs operator', 'utf8');
      await writeFile(
        join(declaredPipeline, 'conduct-state.json'),
        JSON.stringify({
          manual_test: 'skipped',
          feature_inapplicable: [{ step: 'manual_test', reason: 'no browser surface' }],
        }),
        'utf8',
      );
      await writeFile(
        join(ordinaryPipeline, 'conduct-state.json'),
        JSON.stringify({ manual_test: 'skipped', prd_audit: 'skipped' }),
        'utf8',
      );

      const out: string[] = [];
      await runDaemonStatus({
        registryPath: await registry([record('repo-inapplicable-halt', repo)]),
        out: (line) => out.push(line),
      });

      const output = out.join('\n');
      expect(output).toContain('inapplicable [declared-halt]: manual_test — no browser surface');
      expect(output).not.toContain('inapplicable [ordinary-skip-halt]');
    });

    describe('read-only review capability (Task 12)', () => {
      it('renders the latest persisted capability result for each provider without probing', async () => {
        const repo = join(root, 'repo-capability');
        await mkdir(join(repo, '.daemon'), { recursive: true });
        await writeFile(
          join(repo, '.daemon', 'events.jsonl'),
          [
            { type: 'build_review_read_only_capability', provider: 'codex', platform: 'linux', status: 'available' },
            {
              type: 'build_review_read_only_capability',
              provider: 'claude',
              platform: 'linux',
              status: 'unavailable',
              reason: 'restricted mode flags are unavailable',
            },
            {
              type: 'build_review_read_only_capability',
              provider: 'codex',
              platform: 'linux',
              status: 'unavailable',
              reason: 'sandbox write was not refused',
            },
          ]
            .map((event) => JSON.stringify(event))
            .join('\n') + '\n',
          'utf8',
        );
        const execFileSpy = vi.spyOn(cp, 'execFile');
        const execSpy = vi.spyOn(cp, 'exec');
        const out: string[] = [];

        try {
          await runDaemonStatus({
            registryPath: await registry([record('repo-capability', repo)]),
            out: (line) => out.push(line),
            hasSessionProbe: () => false,
          });

          expect(out.join('\n')).toContain(
            'READ-ONLY REVIEW CAPABILITY: codex on linux — unavailable: sandbox write was not refused',
          );
          expect(out.join('\n')).toContain(
            'READ-ONLY REVIEW CAPABILITY: claude on linux — unavailable: restricted mode flags are unavailable',
          );
          expect(out.join('\n')).not.toContain('codex on linux — available');
          expect(execFileSpy).not.toHaveBeenCalled();
          expect(execSpy).not.toHaveBeenCalled();
        } finally {
          execFileSpy.mockRestore();
          execSpy.mockRestore();
        }
      });

      it('states that no read-only review capability has been recorded when the daemon ledger has none', async () => {
        const repo = join(root, 'repo-no-capability');
        await mkdir(repo, { recursive: true });
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-no-capability', repo)]),
          out: (line) => out.push(line),
          hasSessionProbe: () => false,
        });

        expect(out.join('\n')).toContain('READ-ONLY REVIEW CAPABILITY: none recorded');
      });

      it('finds a startup capability event even after more than 64 KiB of later telemetry', async () => {
        const repo = join(root, 'repo-old-capability');
        await mkdir(join(repo, '.daemon'), { recursive: true });
        await writeFile(
          join(repo, '.daemon', 'events.jsonl'),
          `${JSON.stringify({ type: 'build_review_read_only_capability', provider: 'codex', platform: 'linux', status: 'available' })}\n${JSON.stringify({ type: 'unrelated', payload: 'x'.repeat(70 * 1024) })}\n`,
          'utf8',
        );
        const out: string[] = [];
        await runDaemonStatus({
          registryPath: await registry([record('repo-old-capability', repo)]),
          out: (line) => out.push(line),
          hasSessionProbe: () => false,
        });
        expect(out.join('\n')).toContain('READ-ONLY REVIEW CAPABILITY: codex on linux — available');
      });
    });

    it("renders a dead pane's matching SIGKILL exit cause on its status row", async () => {
      const repo = join(root, 'dead-pane-exit');
      await mkdir(join(repo, '.daemon'), { recursive: true });
      await writePidfile(repo, { pid: 42 });
      await writeFile(
        join(repo, '.daemon', 'exit-events.jsonl'),
        JSON.stringify({
          type: 'daemon_exited',
          pid: 42,
          code: null,
          signal: 'SIGKILL',
          at: '2026-09-23T12:00:00.000Z',
        }) + '\n',
        'utf8',
      );
      const out: string[] = [];

      await runDaemonStatus({
        registryPath: await registry([record('dead-pane-exit', repo)]),
        kill: ALIVE,
        out: (line) => out.push(line),
        hasSessionProbe: () => true,
        paneDeadProbe: () => true,
      });

      expect(out[0]).toMatch(/⚠ session-up\/process-dead.*killed by SIGKILL at 2026-09-23T12:00:00.000Z/);
    });

    it('uses timestamp order rather than exit-ledger append order for a dead pane exit cause', async () => {
      const repo = join(root, 'timestamp-ordered-exit');
      await mkdir(join(repo, '.daemon'), { recursive: true });
      await writePidfile(repo, { pid: 42 });
      await writeFile(
        join(repo, '.daemon', 'exit-events.jsonl'),
        [
          { type: 'daemon_exited', pid: 42, code: null, signal: 'SIGKILL', at: '2026-09-23T12:02:00.000Z' },
          { type: 'daemon_exited', pid: 42, code: 1, signal: null, at: '2026-09-23T12:01:00.000Z' },
        ]
          .map((event) => JSON.stringify(event))
          .join('\n') + '\n',
        'utf8',
      );
      const out: string[] = [];

      await runDaemonStatus({
        registryPath: await registry([record('timestamp-ordered-exit', repo)]),
        kill: ALIVE,
        out: (line) => out.push(line),
        hasSessionProbe: () => true,
        paneDeadProbe: () => true,
      });

      expect(out[0]).toContain('killed by SIGKILL at 2026-09-23T12:02:00.000Z');
      expect(out[0]).not.toContain('exited 1 at 2026-09-23T12:01:00.000Z');
    });

    it('renders exit and memory records selected from the merged timeline', async () => {
      const repo = join(root, 'merged-timeline');
      await mkdir(join(repo, '.daemon'), { recursive: true });
      await writePidfile(repo, { pid: 46 });
      await writeFile(
        join(repo, '.daemon', 'exit-events.jsonl'),
        JSON.stringify({ type: 'daemon_exited', pid: 46, code: 9, signal: null, at: '2026-09-23T12:03:00.000Z' }) +
          '\n',
        'utf8',
      );
      await writeFile(
        join(repo, '.daemon', 'events.jsonl'),
        JSON.stringify({ type: 'daemon_memory_sample', rss: 256 * 1024 * 1024, ts: '2026-09-23T12:04:00.000Z' }) + '\n',
        'utf8',
      );
      const out: string[] = [];

      await runDaemonStatus({
        registryPath: await registry([record('merged-timeline', repo)]),
        kill: ALIVE,
        out: (line) => out.push(line),
        hasSessionProbe: () => true,
        paneDeadProbe: () => true,
      });

      expect(out[0]).toContain('exited 9 at 2026-09-23T12:03:00.000Z');
      expect(out[0]).toContain('mem 256 MB at 2026-09-23T12:04:00.000Z');
    });

    it('renders the latest memory sample for a healthy daemon without an exit cause', async () => {
      const repo = join(root, 'healthy-memory');
      await mkdir(join(repo, '.daemon'), { recursive: true });
      await writePidfile(repo, { pid: 43 });
      await writeFile(
        join(repo, '.daemon', 'events.jsonl'),
        JSON.stringify({ type: 'daemon_memory_sample', rss: 128 * 1024 * 1024, ts: '2026-09-23T12:01:00.000Z' }) + '\n',
        'utf8',
      );
      const out: string[] = [];

      await runDaemonStatus({
        registryPath: await registry([record('healthy-memory', repo)]),
        kill: ALIVE,
        out: (line) => out.push(line),
      });

      expect(out[0]).toContain('mem 128 MB at 2026-09-23T12:01:00.000Z');
      expect(out[0]).not.toContain('exit cause');
    });

    // Covers: S1.9
    it('selects the newest daemon-source memory sample rather than a newer executor-child sample', async () => {
      const repo = join(root, 'daemon-source-memory');
      await mkdir(join(repo, '.daemon'), { recursive: true });
      await writePidfile(repo, { pid: 43 });
      await writeFile(
        join(repo, '.daemon', 'events.jsonl'),
        [
          { type: 'daemon_memory_sample', source: 'daemon', rss: 128 * 1024 * 1024, ts: '2026-09-23T12:01:00.000Z' },
          {
            type: 'daemon_memory_sample',
            source: 'executor-child',
            rss: 512 * 1024 * 1024,
            ts: '2026-09-23T12:02:00.000Z',
          },
        ]
          .map((event) => JSON.stringify(event))
          .join('\n') + '\n',
        'utf8',
      );
      const out: string[] = [];

      const result = await runDaemonStatus({
        registryPath: await registry([record('daemon-source-memory', repo)]),
        kill: ALIVE,
        out: (line) => out.push(line),
      });

      expect(result.rows[0]?.lastMemorySample).toMatchObject({ source: 'daemon', rss: 128 * 1024 * 1024 });
      expect(out[0]).toContain('mem 128 MB at 2026-09-23T12:01:00.000Z');
      expect(out[0]).not.toContain('mem 512 MB');
    });

    it("renders unknown rather than another pid's exit cause and reports malformed lines once", async () => {
      const repo = join(root, 'unknown-exit');
      await mkdir(join(repo, '.daemon'), { recursive: true });
      await writePidfile(repo, { pid: 44 });
      await writeFile(
        join(repo, '.daemon', 'exit-events.jsonl'),
        'not json\n' +
          JSON.stringify({ type: 'daemon_exited', pid: 45, code: 3, signal: null, at: '2026-09-23T12:02:00.000Z' }) +
          '\n',
        'utf8',
      );
      const out: string[] = [];

      await runDaemonStatus({
        registryPath: await registry([record('unknown-exit', repo)]),
        kill: ALIVE,
        out: (line) => out.push(line),
        hasSessionProbe: () => true,
        paneDeadProbe: () => true,
      });

      expect(out[0]).toContain('exit cause unknown');
      expect(out[0]).toContain('(skipped 1 unparseable)');
      expect(out[0].match(/skipped 1 unparseable/g)).toHaveLength(1);
    });

    it('reports each repo and keeps going past a stale/missing one', async () => {
      const live = join(root, 'live');
      const dead = join(root, 'dead');
      await mkdir(live, { recursive: true });
      await mkdir(dead, { recursive: true });
      await writePidfile(live, { pid: 11 });
      await writePidfile(dead, { pid: 22 });
      const registryPath = await registry([
        record('live', live),
        record('dead', dead),
        record('gone', join(root, 'gone')),
      ]);

      const out: string[] = [];
      // One probe can't say both alive and dead; classify per-repo via pid value.
      const kill: KillProbe = (pid) => {
        if (pid === 22) {
          const e = new Error('dead') as NodeJS.ErrnoException;
          e.code = 'ESRCH';
          throw e;
        }
      };
      const { code, rows } = await runDaemonStatus({
        registryPath,
        kill,
        out: (l) => out.push(l),
      });
      expect(code).toBe(0);
      expect(rows.map((r) => r.liveness)).toEqual(['running', 'stale', 'path-missing']);
      // One status line plus capability, GATED, BLOCKED, and SHIPPED PRS section lines per repo
      // repo whose path exists (path-missing repos skip snapshot reads entirely).
      // Each live supervisor now has an explicit engine row in addition to
      // its status line, so a stale version can be compared to current.
      expect(out.length).toBe(13);
    });

    it('prints a friendly message for an empty registry', async () => {
      const registryPath = await registry([]);
      const out: string[] = [];
      const { code, rows } = await runDaemonStatus({ registryPath, out: (l) => out.push(l) });
      expect(code).toBe(0);
      expect(rows).toEqual([]);
      expect(out.join('\n')).toMatch(/No projects registered/);
    });

    describe('GATED section (Task 15, S5 HP-1/HP-2/NP-4/NP-5)', () => {
      async function writeGatedSnapshot(repo: string, body: unknown): Promise<void> {
        const daemonDir = join(repo, '.daemon');
        await mkdir(daemonDir, { recursive: true });
        await writeFile(join(daemonDir, 'gated.json'), typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      }

      it('renders slugs/reasons/remedies and an "as of Nm ago" freshness label using the injected clock', async () => {
        const repo = join(root, 'repo-ok');
        await mkdir(repo, { recursive: true });
        const writtenAt = new Date('2026-06-27T00:00:00.000Z').toISOString();
        const now = new Date('2026-06-27T00:05:00.000Z'); // 5 minutes later
        await writeGatedSnapshot(repo, {
          schemaVersion: 1,
          writtenAt,
          repoWarnings: [{ kind: 'repo', warning: 'no-cutover', remedy: 'run cutover' }],
          gated: [
            { kind: 'spec', slug: 'my-slug', reason: 'other-owner', otherOwner: 'bob', remedy: 'declare ownership' },
          ],
        });
        const registryPath = await registry([record('repo-ok', repo)]);

        const out: string[] = [];
        const { code } = await runDaemonStatus({
          registryPath,
          out: (l) => out.push(l),
          clock: () => now,
        });

        expect(code).toBe(0);
        const output = out.join('\n');
        expect(output).toContain('my-slug');
        expect(output).toContain('other-owner');
        expect(output).toContain('bob');
        expect(output).toContain('declare ownership');
        expect(output).toContain('no-cutover');
        expect(output).toContain('run cutover');
        expect(output.toLowerCase()).toMatch(/as of 5m ago/);
      });

      it('renders an explicit "no specs are gated" line for an empty snapshot', async () => {
        const repo = join(root, 'repo-empty');
        await mkdir(repo, { recursive: true });
        await writeGatedSnapshot(repo, {
          schemaVersion: 1,
          writtenAt: new Date().toISOString(),
          repoWarnings: [],
          gated: [],
        });
        const registryPath = await registry([record('repo-empty', repo)]);

        const out: string[] = [];
        await runDaemonStatus({ registryPath, out: (l) => out.push(l) });

        expect(out.join('\n').toLowerCase()).toContain('no specs are gated');
      });

      it('renders "gated state unknown" verbatim wording for missing/unreadable/version-mismatch snapshots', async () => {
        const repoMissing = join(root, 'repo-missing-snapshot');
        const repoUnreadable = join(root, 'repo-unreadable-snapshot');
        const repoVersion = join(root, 'repo-version-mismatch');
        await mkdir(repoMissing, { recursive: true });
        await mkdir(repoUnreadable, { recursive: true });
        await mkdir(repoVersion, { recursive: true });
        await writeGatedSnapshot(repoUnreadable, '{"schemaVersion": 1, "writ');
        await writeGatedSnapshot(repoVersion, {
          schemaVersion: 999,
          writtenAt: new Date().toISOString(),
          repoWarnings: [],
          gated: [{ kind: 'spec', slug: 'future-shape', reason: 'other-owner', otherOwner: 'x', remedy: 'r' }],
        });
        const registryPath = await registry([
          record('repo-missing-snapshot', repoMissing),
          record('repo-unreadable-snapshot', repoUnreadable),
          record('repo-version-mismatch', repoVersion),
        ]);

        const out: string[] = [];
        const { code } = await runDaemonStatus({ registryPath, out: (l) => out.push(l) });

        expect(code).toBe(0);
        const output = out.join('\n').toLowerCase();
        expect(output).toContain('gated state unknown');
        expect(output).not.toContain('future-shape');
      });

      it('skips the snapshot read entirely for a repo whose registered path is missing', async () => {
        const repoMissing = join(root, 'repo-path-missing-does-not-exist');
        const registryPath = await registry([record('repo-path-missing', repoMissing)]);

        const out: string[] = [];
        const { code, rows } = await runDaemonStatus({ registryPath, out: (l) => out.push(l) });

        expect(code).toBe(0);
        expect(rows[0].liveness).toBe('path-missing');
        const output = out.join('\n').toLowerCase();
        expect(output).not.toContain('gated state unknown');
        expect(output).not.toContain('no specs are gated');
      });

      it('never spawns a git or gh child process while rendering the GATED section', async () => {
        const repo = join(root, 'repo-no-spawn');
        await mkdir(repo, { recursive: true });
        await writeGatedSnapshot(repo, {
          schemaVersion: 1,
          writtenAt: new Date().toISOString(),
          repoWarnings: [],
          gated: [{ kind: 'spec', slug: 'a-slug', reason: 'other-owner', otherOwner: 'z', remedy: 'r' }],
        });
        const registryPath = await registry([record('repo-no-spawn', repo)]);

        const execFileSpy = vi.spyOn(cp, 'execFile');
        const execSpy = vi.spyOn(cp, 'exec');

        const out: string[] = [];
        await runDaemonStatus({ registryPath, out: (l) => out.push(l) });

        expect(execFileSpy).not.toHaveBeenCalled();
        expect(execSpy).not.toHaveBeenCalled();

        execFileSpy.mockRestore();
        execSpy.mockRestore();
      });
    });

    describe('BLOCKED section (Task 10, Story 4 HP-2/HP-4)', () => {
      async function writeBlockedSnapshot(repo: string, body: unknown): Promise<void> {
        const daemonDir = join(repo, '.daemon');
        await mkdir(daemonDir, { recursive: true });
        await writeFile(
          join(daemonDir, 'blocked.json'),
          typeof body === 'string' ? body : JSON.stringify(body),
          'utf8',
        );
      }

      it('renders every blocked slug with its reason, remedy, and snapshot age without git or network calls', async () => {
        const repo = join(root, 'repo-blocked');
        await mkdir(repo, { recursive: true });
        await writeBlockedSnapshot(repo, {
          schemaVersion: 1,
          writtenAt: '2026-08-05T12:00:00.000Z',
          blocked: [
            { slug: 'missing-stories', reason: 'stories-missing', remedy: 'Create the stories file.' },
            { slug: 'needs-graph', reason: 'no-dependency-tree', remedy: 'Add dependency edges.' },
          ],
        });
        const registryPath = await registry([record('repo-blocked', repo)]);
        const execFileSpy = vi.spyOn(cp, 'execFile');
        const execSpy = vi.spyOn(cp, 'exec');
        const out: string[] = [];

        try {
          await runDaemonStatus({
            registryPath,
            out: (line) => out.push(line),
            clock: () => new Date('2026-08-05T12:05:00.000Z'),
          });

          expect({
            output: out.join('\n'),
            execFileCalls: execFileSpy.mock.calls,
            execCalls: execSpy.mock.calls,
          }).toEqual({
            output: expect.stringMatching(
              /BLOCKED \(as of 5m ago\):[\s\S]*missing-stories — stories-missing — Create the stories file\.[\s\S]*needs-graph — no-dependency-tree — Add dependency edges\./,
            ),
            execFileCalls: [],
            execCalls: [],
          });
        } finally {
          execFileSpy.mockRestore();
          execSpy.mockRestore();
        }
      });

      it('reports blocked state as unknown when no blocked snapshot has been recorded', async () => {
        const repo = join(root, 'repo-no-blocked-snapshot');
        await mkdir(repo, { recursive: true });
        const registryPath = await registry([record('repo-no-blocked-snapshot', repo)]);
        const out: string[] = [];

        const result = await runDaemonStatus({ registryPath, out: (line) => out.push(line) });

        expect({ code: result.code, output: out.join('\n') }).toEqual({
          code: 0,
          output: expect.stringContaining('BLOCKED: blocked state unknown — no scan recorded'),
        });
      });

      it('reports an unreadable blocked snapshot as unknown and exits successfully', async () => {
        const repo = join(root, 'repo-malformed-blocked-snapshot');
        await mkdir(repo, { recursive: true });
        await writeBlockedSnapshot(repo, '{"schemaVersion": 1, "writ');
        const registryPath = await registry([record('repo-malformed-blocked-snapshot', repo)]);
        const out: string[] = [];

        const result = await runDaemonStatus({ registryPath, out: (line) => out.push(line) });

        expect({ code: result.code, output: out.join('\n') }).toEqual({
          code: 0,
          output: expect.stringContaining('BLOCKED: blocked state unknown — snapshot unreadable'),
        });
      });
    });

    describe('SHIPPED PRS section (Task 10, Story 6)', () => {
      async function writeShippedPrFixtures(repo: string, events: unknown[], watchUrls: string[]): Promise<void> {
        const daemonDir = join(repo, '.daemon');
        await mkdir(daemonDir, { recursive: true });
        await writeFile(
          join(daemonDir, 'events.jsonl'),
          events.map((event) => (typeof event === 'string' ? event : JSON.stringify(event))).join('\n') + '\n',
          'utf8',
        );
        await writeFile(
          join(daemonDir, 'mergeable-watch.jsonl'),
          watchUrls
            .map((prUrl, index) => JSON.stringify({ prUrl, slug: `feature-${index}`, repoCwd: repo }))
            .join('\n') + '\n',
          'utf8',
        );
      }

      function readiness(prUrl: string, verdict: string) {
        return {
          type: 'shipped_pr_readiness',
          prUrl,
          slug: prUrl.split('/').at(-1),
          verdict,
          headSha: 'abc123',
          mergeable: 'MERGEABLE',
          checksOutcome: 'none',
          isDraft: verdict === 'draft',
        };
      }

      // Covers: task:10
      it('lists only active watched PRs whose latest readiness verdict needs attention, without spawning gh', async () => {
        const repo = join(root, 'repo-shipped-prs');
        const urls = {
          noChecks: 'https://github.test/acme/repo/pull/1',
          ready: 'https://github.test/acme/repo/pull/2',
          draft: 'https://github.test/acme/repo/pull/3',
          removed: 'https://github.test/acme/repo/pull/4',
        };
        await writeShippedPrFixtures(
          repo,
          [
            readiness(urls.noChecks, 'no-checks'),
            readiness(urls.ready, 'no-checks'),
            readiness(urls.draft, 'draft'),
            readiness(urls.ready, 'ready'),
            readiness(urls.removed, 'no-checks'),
          ],
          [urls.noChecks, urls.ready, urls.draft],
        );
        const execFileSpy = vi.spyOn(cp, 'execFile');
        const execSpy = vi.spyOn(cp, 'exec');
        const out: string[] = [];

        try {
          const result = await runDaemonStatus({
            registryPath: await registry([record('repo-shipped-prs', repo)]),
            out: (line) => out.push(line),
          });

          expect({
            code: result.code,
            output: out.join('\n'),
            execFileCalls: execFileSpy.mock.calls,
            execCalls: execSpy.mock.calls,
          }).toEqual({
            code: 0,
            output: expect.stringContaining('SHIPPED PRS:'),
            execFileCalls: [],
            execCalls: [],
          });
          expect(out.join('\n')).toContain('pull/1 — no-checks');
          expect(out.join('\n')).toContain('pull/3 — draft');
          expect(out.join('\n')).not.toContain('pull/2');
          expect(out.join('\n')).not.toContain('pull/4');
        } finally {
          execFileSpy.mockRestore();
          execSpy.mockRestore();
        }
      });

      // Covers: task:10
      it('renders no-attention, unknown, and malformed-ledger states without failing status', async () => {
        const allReady = join(root, 'repo-all-ready');
        const malformed = join(root, 'repo-malformed-readiness');
        const unknown = join(root, 'repo-unknown-readiness');
        const url = 'https://github.test/acme/repo/pull/5';
        await writeShippedPrFixtures(allReady, [readiness(url, 'no-checks'), readiness(url, 'ready')], [url]);
        await writeShippedPrFixtures(malformed, ['{not json', readiness(url, 'no-checks')], [url]);
        await mkdir(unknown, { recursive: true });
        const out: string[] = [];

        const result = await runDaemonStatus({
          registryPath: await registry([
            record('repo-all-ready', allReady),
            record('repo-malformed-readiness', malformed),
            record('repo-unknown-readiness', unknown),
          ]),
          out: (line) => out.push(line),
        });

        expect({ code: result.code, output: out.join('\n') }).toEqual({
          code: 0,
          output: expect.stringMatching(
            /no shipped PRs need attention[\s\S]*SHIPPED PRS:[\s\S]*pull\/5.*no-checks[\s\S]*shipped-PR readiness unknown/,
          ),
        });
      });
    });

    describe('attribution agreement rate (Task 18, Story 9)', () => {
      async function writeLedger(repo: string, lines: unknown[]): Promise<void> {
        const daemonDir = join(repo, '.daemon');
        await mkdir(daemonDir, { recursive: true });
        const body = lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n';
        await writeFile(join(daemonDir, 'attribution-accuracy.jsonl'), body, 'utf8');
      }

      it('prints the rolling agreement rate and sample count when the ledger has entries', async () => {
        const repo = join(root, 'repo-ledger');
        await mkdir(repo, { recursive: true });
        await writeLedger(repo, [
          {
            ts: 1,
            feature: 'f',
            taskId: 't1',
            fastLaneForm: 'commit',
            fastLaneSha: 'a',
            auditVerdict: 'satisfied',
            agree: true,
          },
          {
            ts: 2,
            feature: 'f',
            taskId: 't2',
            fastLaneForm: 'commit',
            fastLaneSha: 'b',
            auditVerdict: 'unsatisfied',
            agree: false,
          },
          {
            ts: 3,
            feature: 'f',
            taskId: 't3',
            fastLaneForm: 'commit',
            fastLaneSha: 'c',
            auditVerdict: 'satisfied',
            agree: true,
          },
        ]);
        const registryPath = await registry([record('repo-ledger', repo)]);

        const out: string[] = [];
        const { code } = await runDaemonStatus({ registryPath, out: (l) => out.push(l) });

        expect(code).toBe(0);
        const output = out.join('\n');
        expect(output).toMatch(/agreement/i);
        // 2 of 3 agree => 66.7%
        expect(output).toMatch(/66\.7%/);
        expect(output).toMatch(/n=3/);
      });

      it('omits the agreement line when the ledger is absent (no fake 100%)', async () => {
        const repo = join(root, 'repo-no-ledger');
        await mkdir(repo, { recursive: true });
        const registryPath = await registry([record('repo-no-ledger', repo)]);

        const out: string[] = [];
        const { code } = await runDaemonStatus({ registryPath, out: (l) => out.push(l) });

        expect(code).toBe(0);
        const output = out.join('\n');
        expect(output).not.toMatch(/agreement/i);
        expect(output).not.toContain('100%');
      });

      it('omits the agreement line when the ledger file exists but is empty', async () => {
        const repo = join(root, 'repo-empty-ledger');
        await mkdir(join(repo, '.daemon'), { recursive: true });
        await writeFile(join(repo, '.daemon', 'attribution-accuracy.jsonl'), '', 'utf8');
        const registryPath = await registry([record('repo-empty-ledger', repo)]);

        const out: string[] = [];
        const { code } = await runDaemonStatus({ registryPath, out: (l) => out.push(l) });

        expect(code).toBe(0);
        expect(out.join('\n')).not.toMatch(/agreement/i);
      });
    });

    describe('plan growth (FR-19)', () => {
      async function writeActivePlan(repo: string, slug: string, taskCount: number): Promise<string> {
        const featureRoot = join(repo, '.worktrees', slug);
        const planPath = join(featureRoot, '.docs', 'plans', `${slug}.md`);
        await mkdir(join(featureRoot, '.pipeline'), { recursive: true });
        await mkdir(join(featureRoot, '.docs', 'plans'), { recursive: true });
        await writeFile(
          planPath,
          Array.from({ length: taskCount }, (_, index) => `### Task ${index + 1}: work`).join('\n'),
          'utf8',
        );
        await writeFile(
          join(featureRoot, '.pipeline', 'conduct-state.json'),
          JSON.stringify({ build: 'in_progress' }),
          'utf8',
        );
        await writeFile(
          join(featureRoot, '.pipeline', 'engine-state.json'),
          JSON.stringify({ activePlanPath: `.docs/plans/${slug}.md` }),
          'utf8',
        );
        return featureRoot;
      }

      async function writeDaemonPlan(
        repo: string,
        slug: string,
        plan: string,
        options: { activePlan?: string; otherPlan?: { name: string; content: string }; planName?: string } = {},
      ): Promise<string> {
        const featureRoot = join(repo, '.worktrees', slug);
        const plansDir = join(featureRoot, '.docs', 'plans');
        await mkdir(join(featureRoot, '.pipeline'), { recursive: true });
        await mkdir(plansDir, { recursive: true });
        await writeFile(join(plansDir, options.planName ?? `${slug}.md`), plan, 'utf8');
        if (options.otherPlan) {
          await writeFile(join(plansDir, options.otherPlan.name), options.otherPlan.content, 'utf8');
        }
        await writeFile(
          join(featureRoot, '.pipeline', 'conduct-state.json'),
          JSON.stringify({ build: 'in_progress', feature_desc: slug }),
          'utf8',
        );
        if (options.activePlan) {
          await writeFile(
            join(featureRoot, '.pipeline', 'engine-state.json'),
            JSON.stringify({ activePlanPath: `.docs/plans/${options.activePlan}` }),
            'utf8',
          );
        }
        return featureRoot;
      }

      function tasks(prefix: string, count: number): string {
        return Array.from({ length: count }, (_, index) => `### Task ${prefix}${index + 1}: work`).join('\n');
      }

      // Covers: task:7
      it('derives plan growth status caps from the main checkout config', async () => {
        const repo = join(root, 'repo-main-growth-cap');
        const slug = 'main-growth-cap-feature';
        const featureRoot = await writeDaemonPlan(repo, slug, tasks('', 26));
        await mkdir(join(repo, '.ai-conductor'), { recursive: true });
        await mkdir(join(featureRoot, '.ai-conductor'), { recursive: true });
        await writeFile(
          join(repo, '.ai-conductor', 'config.yml'),
          'prd_audit:\n  max_appended_tasks: 8\n  max_appended_ratio: 0.8\n',
          'utf8',
        );
        await writeFile(
          join(featureRoot, '.ai-conductor', 'config.yml'),
          'prd_audit:\n  max_appended_tasks: 10\n  max_appended_ratio: 1\n',
          'utf8',
        );
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            gates: {},
            growth: { authored: 20, added: 6, byGate: { prd_audit: 6 } },
          }),
          'utf8',
        );
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-main-growth-cap', repo)]),
          out: (line) => out.push(line),
        });

        expect(out.find((line) => line.startsWith(`  PLAN GROWTH [${slug}]`))).toContain('remaining 2/8');

        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            effectiveGrowthCap: 9,
            gates: {},
            growth: { authored: 20, added: 6, byGate: { prd_audit: 6 } },
          }),
          'utf8',
        );
        const raisedOut: string[] = [];
        await runDaemonStatus({
          registryPath: await registry([record('repo-main-growth-cap', repo)]),
          out: (line) => raisedOut.push(line),
        });

        expect(raisedOut.find((line) => line.startsWith(`  PLAN GROWTH [${slug}]`))).toContain('remaining 3/9');
      });

      // #3705: BUILD enforces the growth cap from the user config merged beneath the main checkout's project config.
      describe('plan growth cap follows the merged config BUILD enforces', () => {
        async function growthSurfaces(repo: string, name: string, slug: string) {
          const status: string[] = [];
          await runDaemonStatus({
            registryPath: await registry([record(name, repo)]),
            out: (line) => status.push(line),
          });
          const inspect: string[] = [];
          expect(
            await dispatchKickbackBudgetCommand(
              { kind: 'kickback-budget', action: 'inspect', feature: slug, format: 'human' },
              { cwd: repo, resolveMainRoot: async () => repo, print: (line) => inspect.push(line) },
            ),
          ).toBe(0);
          return {
            status: status.find((line) => line.startsWith(`  PLAN GROWTH [${slug}]`)),
            inspect: inspect
              .join('\n')
              .split('\n')
              .find((line) => line.startsWith('Plan growth:')),
          };
        }

        async function growthFixture(name: string, slug: string, projectConfig: string, userConfig: string) {
          const repo = join(root, name);
          const featureRoot = await writeDaemonPlan(repo, slug, tasks('', 26));
          await mkdir(join(repo, '.ai-conductor'), { recursive: true });
          await writeFile(join(repo, '.ai-conductor', 'config.yml'), projectConfig, 'utf8');
          const userConfigDir = join(root, `${name}-user-config`);
          await mkdir(userConfigDir, { recursive: true });
          await writeFile(join(userConfigDir, 'config.yml'), userConfig, 'utf8');
          const writeLedger = (extra: Record<string, unknown> = {}) =>
            writeFile(
              join(featureRoot, '.pipeline', 'kickback-ledger.json'),
              JSON.stringify({
                version: 1,
                ...extra,
                gates: {
                  prd_audit: {
                    count: 0,
                    cumulative: 0,
                    laps: 1,
                    treeHash: null,
                    lastReason: '',
                    priorVerdict: false,
                    resolvedBefore: 0,
                  },
                },
                growth: { authored: 20, added: 6, byGate: { prd_audit: 6 } },
              }),
              'utf8',
            );
          await writeLedger();
          return { repo, userConfigDir, writeLedger };
        }

        async function withUserConfigDir<T>(dir: string, run: () => Promise<T>): Promise<T> {
          const previous = process.env.AI_CONDUCTOR_USER_CONFIG_DIR;
          process.env.AI_CONDUCTOR_USER_CONFIG_DIR = dir;
          try {
            return await run();
          } finally {
            if (previous === undefined) delete process.env.AI_CONDUCTOR_USER_CONFIG_DIR;
            else process.env.AI_CONDUCTOR_USER_CONFIG_DIR = previous;
          }
        }

        it('reports a growth cap set only in user config on status and inspect', async () => {
          const slug = 'user-growth-cap-feature';
          const fixture = await growthFixture(
            'repo-user-growth-cap',
            slug,
            'architecture_review_as_built:\n  max_remediation_laps:\n    L: 5\n',
            'prd_audit:\n  max_appended_tasks: 8\n  max_appended_ratio: 0.8\n',
          );

          const surfaces = await withUserConfigDir(fixture.userConfigDir, () =>
            growthSurfaces(fixture.repo, 'repo-user-growth-cap', slug),
          );

          expect(surfaces.status).toContain('remaining 2/8');
          expect(surfaces.inspect).toBe('Plan growth: 6/8 added; 2 remaining (config-derived cap)');
        });

        it('keeps a project growth cap over the user value and still reports a raised cap', async () => {
          const slug = 'project-growth-cap-feature';
          const fixture = await growthFixture(
            'repo-project-growth-cap',
            slug,
            'prd_audit:\n  max_appended_tasks: 8\n  max_appended_ratio: 0.8\n',
            'prd_audit:\n  max_appended_tasks: 10\n  max_appended_ratio: 1\n',
          );

          await withUserConfigDir(fixture.userConfigDir, async () => {
            const configured = await growthSurfaces(fixture.repo, 'repo-project-growth-cap', slug);
            expect(configured.status).toContain('remaining 2/8');
            expect(configured.inspect).toBe('Plan growth: 6/8 added; 2 remaining (config-derived cap)');

            await fixture.writeLedger({ effectiveGrowthCap: 9 });
            const raised = await growthSurfaces(fixture.repo, 'repo-project-growth-cap', slug);
            expect(raised.status).toContain('remaining 3/9');
            expect(raised.inspect).toBe('Plan growth: 6/9 added; 3 remaining (raised cap)');
          });
        });
      });

      // Covers: task:7
      it('resolves a daemon feature plan without an activePlanPath', async () => {
        const repo = join(root, 'repo-daemon-plan');
        const slug = 'daemon-feature';
        const featureRoot = await writeDaemonPlan(repo, slug, tasks('', 17), {
          otherPlan: { name: 'other.md', content: tasks('', 5) },
        });
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({ version: 1, gates: {} }),
          'utf8',
        );
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-daemon-plan', repo)]),
          out: (line) => out.push(line),
        });

        expect(out).toContain('  PLAN GROWTH [daemon-feature]: authored 17; added 0; remaining 4/4');
      });

      // Covers: task:7
      it('honors a recorded active plan over the daemon feature plan', async () => {
        const repo = join(root, 'repo-recorded-plan');
        const slug = 'recorded-feature';
        const featureRoot = await writeDaemonPlan(repo, slug, tasks('', 17), {
          activePlan: 'recorded.md',
          otherPlan: { name: 'recorded.md', content: tasks('', 5) },
        });
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({ version: 1, gates: {} }),
          'utf8',
        );
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-recorded-plan', repo)]),
          out: (line) => out.push(line),
        });

        expect(out.join('\n')).toContain('PLAN GROWTH [recorded-feature]: authored 5;');
      });

      // Covers: task:7
      it('renders an unresolved daemon plan without a zero-cap remainder', async () => {
        const repo = join(root, 'repo-unresolved-plan');
        const slug = 'unresolved-feature';
        const featureRoot = await writeDaemonPlan(repo, slug, tasks('', 3), {
          planName: 'first-other.md',
          otherPlan: { name: 'also-other.md', content: tasks('', 5) },
        });
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({ version: 1, gates: {} }),
          'utf8',
        );
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-unresolved-plan', repo)]),
          out: (line) => out.push(line),
        });

        expect(out).toContain('  PLAN GROWTH [unresolved-feature]: plan unresolved; added 0');
        expect(out.some((line) => line.includes('remaining 0/0'))).toBe(false);
      });

      // Covers: task:7
      it('renders unresolved flat pending growth without inventing a cap or recovery raise', async () => {
        const repo = join(root, 'repo-unresolved-pending-plan');
        const slug = 'unresolved-pending-feature';
        const featureRoot = await writeDaemonPlan(repo, slug, tasks('', 3), {
          planName: 'first-other.md',
          otherPlan: { name: 'also-other.md', content: tasks('', 5) },
        });
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            gates: {},
            pendingRepair: {
              receiptId: 'unresolved-pending',
              taskIds: ['rem-1'],
              charges: { prd_audit: { laps: 1, growth: 4 } },
            },
          }),
          'utf8',
        );
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-unresolved-pending-plan', repo)]),
          out: (line) => out.push(line),
        });

        expect(out).toContain(
          '  PLAN GROWTH [unresolved-pending-feature]: plan unresolved; added 0; pending 4 (prd_audit 4)',
        );
      });

      // Covers: task:7
      it('renders flat pending growth through daemon status and preserves its projection details', async () => {
        const repo = join(root, 'repo-pending-growth');
        const slug = 'pending-growth-feature';
        const featureRoot = await writeDaemonPlan(repo, slug, [tasks('', 40), tasks('rem-', 11)].join('\n'));
        await mkdir(join(repo, '.ai-conductor'), { recursive: true });
        await writeFile(
          join(repo, '.ai-conductor', 'config.yml'),
          'prd_audit:\n  max_appended_tasks: 10\n  max_appended_ratio: 1\n',
          'utf8',
        );
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            gates: {},
            growth: { authored: 40, added: 0, byGate: {} },
            pendingRepair: {
              receiptId: 'pending-growth',
              taskIds: Array.from({ length: 11 }, (_, index) => `rem-${index + 1}`),
              charges: {
                prd_audit: { laps: 1, growth: 3 },
                architecture_review_as_built: { laps: 1, growth: 8 },
              },
            },
          }),
          'utf8',
        );
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-pending-growth', repo)]),
          out: (line) => out.push(line),
        });

        expect(out).toContain(
          '  PLAN GROWTH [pending-growth-feature]: authored 40; added 0; remaining 0/10; pending 11 (prd_audit 3, architecture_review_as_built 8), minimum raise 1',
        );
      });

      // Covers: task:7
      it('shows pending growth only when it is chargeable, and leaves ordinary status lines unchanged', async () => {
        const repo = join(root, 'repo-status-growth-variants');
        const pendingRoot = await writeDaemonPlan(
          repo,
          'partial-pending',
          [tasks('', 40), tasks('rem-', 3)].join('\n'),
        );
        const baseLedger = { version: 1, gates: {}, growth: { authored: 40, added: 2, byGate: { prd_audit: 2 } } };
        await writeFile(
          join(pendingRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            ...baseLedger,
            pendingRepair: {
              receiptId: 'partial',
              taskIds: ['rem-1', 'rem-2', 'rem-3'],
              charges: { prd_audit: { laps: 1, growth: 3 } },
            },
          }),
          'utf8',
        );
        const lapsRoot = await writeDaemonPlan(repo, 'laps-only', [tasks('', 40), tasks('rem-', 1)].join('\n'));
        await writeFile(
          join(lapsRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            ...baseLedger,
            growth: { authored: 39, added: 2, byGate: { prd_audit: 2 } },
            pendingRepair: {
              receiptId: 'laps-only',
              taskIds: ['rem-1'],
              charges: { prd_audit: { laps: 1, growth: 0 } },
            },
          }),
          'utf8',
        );
        // A settled flat ledger's active plan includes its two charged tasks.
        const ordinaryRoot = await writeDaemonPlan(repo, 'ordinary', tasks('', 42));
        await writeFile(join(ordinaryRoot, '.pipeline', 'kickback-ledger.json'), JSON.stringify(baseLedger), 'utf8');
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-status-growth-variants', repo)]),
          out: (line) => out.push(line),
        });

        expect(out).toContain(
          '  PLAN GROWTH [partial-pending]: authored 40; added 2 (prd_audit: 2); remaining 0/5; pending 3 (prd_audit 3)',
        );
        expect(out.find((line) => line.startsWith('  PLAN GROWTH [partial-pending]:'))).not.toContain('minimum raise');
        expect(out).toContain('  PLAN GROWTH [laps-only]: authored 39; added 2 (prd_audit: 2); remaining 3/5');
        expect(out).toContain('  PLAN GROWTH [ordinary]: authored 40; added 2 (prd_audit: 2); remaining 3/5');
      });

      // Covers: task:7
      it('renders config-derived and raised shared budgets for recorded growth', async () => {
        const repo = join(root, 'repo-shared-budget');
        const slug = 'shared-budget-feature';
        const featureRoot = await writeDaemonPlan(repo, slug, [tasks('', 24), tasks('rem-', 9)].join('\n'), {
          otherPlan: { name: 'other.md', content: tasks('', 5) },
        });
        await mkdir(join(repo, '.ai-conductor'), { recursive: true });
        await writeFile(
          join(repo, '.ai-conductor', 'config.yml'),
          'prd_audit:\n  max_appended_tasks: 30\n  max_appended_ratio: 0.5\n',
          'utf8',
        );
        const ledgerPath = join(featureRoot, '.pipeline', 'kickback-ledger.json');
        const growth = { authored: 0, added: 9, byGate: { prd_audit: 5, architecture_review_as_built: 4 } };
        await writeFile(ledgerPath, JSON.stringify({ version: 1, gates: {}, growth }), 'utf8');
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-shared-budget', repo)]),
          out: (line) => out.push(line),
        });

        expect(out).toContain(
          '  PLAN GROWTH [shared-budget-feature]: authored 24; added 9 (prd_audit: 5, architecture_review_as_built: 4); remaining 3/12',
        );

        await writeFile(ledgerPath, JSON.stringify({ version: 1, effectiveGrowthCap: 20, gates: {}, growth }), 'utf8');
        const raisedOut: string[] = [];
        await runDaemonStatus({
          registryPath: await registry([record('repo-shared-budget', repo)]),
          out: (line) => raisedOut.push(line),
        });

        expect(raisedOut.find((line) => line.startsWith('  PLAN GROWTH [shared-budget-feature]'))).toMatch(
          /remaining 11\/20$/,
        );
      });

      it('uses the effective growth cap and reports growth cap evidence without an adjustment', async () => {
        const repo = join(root, 'repo-plan-growth');
        // The active plan includes the three persisted remediation headings;
        // readGrowth validates authored + added against that total.
        const featureRoot = await writeActivePlan(repo, 'growth-feature', 22);
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            effectiveGrowthCap: 12,
            gates: {
              prd_audit: {
                count: 0,
                cumulative: 0,
                treeHash: null,
                lastReason: 'growth exhausted',
                priorVerdict: false,
                resolvedBefore: 0,
                capEvidence: {
                  gate: 'prd_audit',
                  allowance: 'growth',
                  consumed: 3,
                  limit: 4,
                  latestReason: 'growth exhausted',
                  haltGeneration: 'halt-growth-1',
                },
              },
            },
            growth: { authored: 19, added: 3, byGate: { prd_audit: 3 } },
          }),
          'utf8',
        );
        const registryPath = await registry([record('repo-plan-growth', repo)]);
        const out: string[] = [];

        await runDaemonStatus({ registryPath, out: (line) => out.push(line) });

        expect(out).toContain('  PLAN GROWTH [growth-feature]: authored 19; added 3 (prd_audit: 3); remaining 9/12');
        expect(out.join('\n')).toContain('KICKBACK BUDGET [growth-feature]:');
        expect(out.join('\n')).toContain('Allowance: growth');
      });

      it('uses the config-derived growth cap when no effective growth cap exists', async () => {
        const repo = join(root, 'repo-legacy-growth');
        const featureRoot = await writeActivePlan(repo, 'legacy-feature', 19);
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({ version: 1, gates: {} }),
          'utf8',
        );
        const registryPath = await registry([record('repo-legacy-growth', repo)]);
        const out: string[] = [];

        await runDaemonStatus({ registryPath, out: (line) => out.push(line) });

        expect(out).toContain('  PLAN GROWTH [legacy-feature]: authored 19; added 0; remaining 4/4');
      });

      // Covers: task:4, task:9
      it('renders an as-built remediation lap without cap evidence', async () => {
        const repo = join(root, 'repo-remediation-lap');
        const featureRoot = await writeActivePlan(repo, 'laps-feature', 19);
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            gates: {
              architecture_review_as_built: {
                count: 0,
                cumulative: 0,
                laps: 1,
                treeHash: null,
                lastReason: '',
                priorVerdict: false,
                resolvedBefore: 0,
              },
            },
          }),
          'utf8',
        );
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-remediation-lap', repo)]),
          out: (line) => out.push(line),
        });

        expect(
          out.find(
            (line) => line.includes('KICKBACK BUDGET [laps-feature]:') && line.includes('architecture_review_as_built'),
          ),
        ).toContain(
          'Kickback budget (architecture_review_as_built): 1/3 consumed; 2 remaining — tier unrecorded, treated as M; allowance 3 (default)',
        );
      });

      // Covers: task:4
      it('renders each remediation gate exactly once for an empty ledger', async () => {
        const repo = join(root, 'repo-fresh-remediation');
        const featureRoot = await writeActivePlan(repo, 'fresh-feature', 19);
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({ version: 1, gates: {} }),
          'utf8',
        );
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-fresh-remediation', repo)]),
          out: (line) => out.push(line),
        });

        const budgets = out.filter((line) => line.includes('KICKBACK BUDGET [fresh-feature]:'));
        expect(
          budgets.filter((line) =>
            line.includes(
              'Kickback budget (prd_audit): 0/3 consumed; 3 remaining — tier unrecorded, treated as M; allowance 3 (default)',
            ),
          ),
        ).toHaveLength(1);
        expect(
          budgets.filter((line) =>
            line.includes(
              'Kickback budget (architecture_review_as_built): 0/3 consumed; 3 remaining — tier unrecorded, treated as M; allowance 3 (default)',
            ),
          ),
        ).toHaveLength(1);
      });

      // Covers: task:9
      it('uses the default tier-S prd-audit allowance consistently in status and inspect', async () => {
        const repo = join(root, 'repo-tier-s-remediation');
        const featureRoot = await writeActivePlan(repo, 'tier-s-feature', 19);
        await writeFile(
          join(featureRoot, '.pipeline', 'conduct-state.json'),
          JSON.stringify({
            build: 'in_progress',
            complexity_tier: 'S',
          }),
          'utf8',
        );
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            gates: {
              prd_audit: {
                count: 0,
                cumulative: 0,
                laps: 1,
                treeHash: null,
                lastReason: '',
                priorVerdict: false,
                resolvedBefore: 0,
              },
            },
          }),
          'utf8',
        );
        const status: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-tier-s-remediation', repo)]),
          out: (line) => status.push(line),
        });
        const inspect: string[] = [];
        expect(
          await dispatchKickbackBudgetCommand(
            { kind: 'kickback-budget', action: 'inspect', feature: 'tier-s-feature', format: 'human' },
            { cwd: repo, resolveMainRoot: async () => repo, print: (line) => inspect.push(line) },
          ),
        ).toBe(0);

        expect(
          status.find((line) => line.includes('KICKBACK BUDGET [tier-s-feature]:') && line.includes('prd_audit')),
        ).toContain('Kickback budget (prd_audit): 1/2 consumed; 1 remaining — tier S allowance 2 (default)');
        expect(
          inspect
            .join('\n')
            .split('\n')
            .find((line) => line.startsWith('Kickback budget (prd_audit):')),
        ).toContain('Kickback budget (prd_audit): 1/2 consumed; 1 remaining — tier S allowance 2 (default)');
      });

      // #3502: a feature branch cut before a main config change carries stale lap keys.
      it('reports the engine-enforced lap allowance from the main checkout, not the feature worktree config', async () => {
        const repo = join(root, 'repo-drifted-lap-config');
        const featureRoot = await writeActivePlan(repo, 'drifted-feature', 19);
        await writeFile(
          join(featureRoot, '.pipeline', 'conduct-state.json'),
          JSON.stringify({
            build: 'in_progress',
            complexity_tier: 'L',
          }),
          'utf8',
        );
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            gates: {
              prd_audit: {
                count: 0,
                cumulative: 0,
                laps: 1,
                treeHash: null,
                lastReason: '',
                priorVerdict: false,
                resolvedBefore: 0,
              },
            },
          }),
          'utf8',
        );
        // The stale feature branch still carries the keys main has since removed.
        await mkdir(join(featureRoot, '.ai-conductor'), { recursive: true });
        await writeFile(
          join(featureRoot, '.ai-conductor', 'config.yml'),
          'prd_audit:\n  max_remediation_laps: 2\narchitecture_review_as_built:\n  max_remediation_laps: 3\n',
          'utf8',
        );
        // The engine loads the user config merged beneath the main checkout's project config.
        await mkdir(join(repo, '.ai-conductor'), { recursive: true });
        await writeFile(
          join(repo, '.ai-conductor', 'config.yml'),
          'architecture_review_as_built:\n  max_remediation_laps:\n    L: 5\n',
          'utf8',
        );
        const userConfigDir = join(root, 'user-config');
        await mkdir(userConfigDir, { recursive: true });
        await writeFile(join(userConfigDir, 'config.yml'), 'prd_audit:\n  max_remediation_laps:\n    L: 6\n', 'utf8');
        const previousUserConfigDir = process.env.AI_CONDUCTOR_USER_CONFIG_DIR;
        process.env.AI_CONDUCTOR_USER_CONFIG_DIR = userConfigDir;
        try {
          const status: string[] = [];
          await runDaemonStatus({
            registryPath: await registry([record('repo-drifted-lap-config', repo)]),
            out: (line) => status.push(line),
          });
          const inspect: string[] = [];
          expect(
            await dispatchKickbackBudgetCommand(
              { kind: 'kickback-budget', action: 'inspect', feature: 'drifted-feature', format: 'human' },
              { cwd: repo, resolveMainRoot: async () => repo, print: (line) => inspect.push(line) },
            ),
          ).toBe(0);
          const inspectLines = inspect.join('\n').split('\n');

          const prdAudit = 'Kickback budget (prd_audit): 1/6 consumed; 5 remaining — tier L allowance 6 (configured)';
          const asBuilt =
            'Kickback budget (architecture_review_as_built): 0/5 consumed; 5 remaining — tier L allowance 5 (configured)';
          const statusFor = (gate: string) =>
            status.find((line) => line.includes('KICKBACK BUDGET [drifted-feature]:') && line.includes(`(${gate})`));
          expect(statusFor('prd_audit')).toContain(prdAudit);
          expect(statusFor('architecture_review_as_built')).toContain(asBuilt);
          expect(inspectLines.find((line) => line.startsWith('Kickback budget (prd_audit):'))).toBe(prdAudit);
          expect(inspectLines.find((line) => line.startsWith('Kickback budget (architecture_review_as_built):'))).toBe(
            asBuilt,
          );
          expect([...status, ...inspectLines].join('\n')).not.toMatch(/allowance [23] \(configured\)/);
        } finally {
          if (previousUserConfigDir === undefined) delete process.env.AI_CONDUCTOR_USER_CONFIG_DIR;
          else process.env.AI_CONDUCTOR_USER_CONFIG_DIR = previousUserConfigDir;
        }
      });

      // Covers: task:9
      it('reports a malformed remediation-gate entry as unavailable without a tier allowance', async () => {
        const repo = join(root, 'repo-broken-remediation');
        const featureRoot = await writeActivePlan(repo, 'broken-feature', 19);
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            gates: {
              prd_audit: { laps: 'not-a-number' },
            },
          }),
          'utf8',
        );
        const out: string[] = [];

        const { code } = await runDaemonStatus({
          registryPath: await registry([record('repo-broken-remediation', repo)]),
          out: (line) => out.push(line),
        });

        expect(code).toBe(0);
        const budgets = out.filter((line) => line.includes('KICKBACK BUDGET [broken-feature]:'));
        expect(budgets).toContain(
          '  KICKBACK BUDGET [broken-feature]: prd_audit: budget unavailable (durable entry failed validation)',
        );
        const prdBudget = budgets.find((line) => line.includes('prd_audit: budget unavailable'));
        expect(prdBudget).not.toContain('tier');
        expect(prdBudget).not.toContain('allowance');
      });

      // Covers: task:9
      it('keeps build-review cap-evidence output free of remediation allowance metadata', async () => {
        const repo = join(root, 'repo-build-review-cap-evidence');
        const featureRoot = await writeActivePlan(repo, 'build-review-feature', 19);
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            gates: {
              build_review: {
                count: 4,
                cumulative: 4,
                treeHash: null,
                lastReason: 'review cap',
                priorVerdict: false,
                resolvedBefore: 0,
                effectiveLimit: 6,
                adjustmentsKnown: true,
                capEvidence: {
                  gate: 'build_review',
                  consumed: 4,
                  limit: 6,
                  latestReason: 'review cap',
                  haltGeneration: 'halt-1',
                },
              },
            },
          }),
          'utf8',
        );
        const status: string[] = [];
        await runDaemonStatus({
          registryPath: await registry([record('repo-build-review-cap-evidence', repo)]),
          out: (line) => status.push(line),
        });

        const inspect: string[] = [];
        expect(
          await dispatchKickbackBudgetCommand(
            { kind: 'kickback-budget', action: 'inspect', feature: 'build-review-feature', format: 'human' },
            { cwd: repo, resolveMainRoot: async () => repo, print: (line) => inspect.push(line) },
          ),
        ).toBe(0);
        const inspectJson: string[] = [];
        expect(
          await dispatchKickbackBudgetCommand(
            { kind: 'kickback-budget', action: 'inspect', feature: 'build-review-feature', format: 'json' },
            { cwd: repo, resolveMainRoot: async () => repo, print: (line) => inspectJson.push(line) },
          ),
        ).toBe(0);

        const expected = 'Kickback budget (build_review): 4/6 consumed; 2 remaining';
        const statusLine = status.find(
          (line) => line.includes('KICKBACK BUDGET [build-review-feature]:') && line.includes('build_review'),
        );
        const inspectLine = inspect
          .join('\n')
          .split('\n\n')
          .find((block) => block.startsWith('Kickback budget (build_review):'));
        expect(statusLine).toContain(expected);
        expect(inspectLine).toContain(expected);
        expect(statusLine).not.toMatch(/— tier|allowance \d/);
        expect(inspectLine).not.toMatch(/— tier|allowance \d/);
        const buildReview = (JSON.parse(inspectJson[0]) as { gates: Array<Record<string, unknown>> }).gates.find(
          (gate) => gate.gate === 'build_review',
        );
        expect(buildReview).toMatchObject({ gate: 'build_review', consumed: 4, limit: 6, remaining: 2 });
        expect(buildReview).not.toHaveProperty('tier');
        expect(buildReview).not.toHaveProperty('allowanceSource');
      });

      // Covers: task:5
      it('omits build-review budget without cap evidence or adjustment history', async () => {
        const repo = join(root, 'repo-review-without-budget');
        const featureRoot = await writeActivePlan(repo, 'review-feature', 19);
        await writeFile(
          join(featureRoot, '.pipeline', 'kickback-ledger.json'),
          JSON.stringify({
            version: 1,
            gates: {
              build_review: {
                count: 1,
                cumulative: 1,
                treeHash: null,
                lastReason: '',
                priorVerdict: false,
                resolvedBefore: 0,
              },
            },
          }),
          'utf8',
        );
        const out: string[] = [];

        await runDaemonStatus({
          registryPath: await registry([record('repo-review-without-budget', repo)]),
          out: (line) => out.push(line),
        });

        expect(out.filter((line) => line.includes('KICKBACK BUDGET [review-feature]:'))).not.toContainEqual(
          expect.stringContaining('Kickback budget (build_review):'),
        );
      });
    });

    it('prints persisted in-flight steps only for a running daemon', async () => {
      const repo = join(root, 'repo-in-flight');
      await writePidfile(repo, { pid: 42 });
      const writeFeature = async (slug: string, events: unknown[]) => {
        const pipeline = join(repo, '.worktrees', slug, '.pipeline');
        await mkdir(pipeline, { recursive: true });
        await writeFile(join(pipeline, 'conduct-state.json'), JSON.stringify({ test_suite: 'in_progress' }), 'utf8');
        await writeFile(
          join(pipeline, 'events.jsonl'),
          events.map((event) => JSON.stringify(event)).join('\n') + '\n',
          'utf8',
        );
      };
      const startedAt = '2026-10-10T12:00:00.000Z';
      await Promise.all([
        writeFeature('A', [
          { type: 'step_started', step: 'build', ts: '2026-10-10T11:59:00.000Z' },
          { type: 'step_completed', step: 'build', ts: '2026-10-10T11:59:30.000Z' },
          { type: 'step_started', step: 'test_suite', ts: startedAt },
        ]),
        writeFeature('B', [
          { type: 'step_started', step: 'manual_test', ts: startedAt },
          { type: 'step_started', step: 'prd_audit', ts: '2026-10-10T12:01:00.000Z' },
        ]),
        writeFeature('closed', [
          { type: 'step_started', step: 'test_suite', ts: startedAt },
          { type: 'step_refused', step: 'test_suite', ts: '2026-10-10T12:01:00.000Z' },
        ]),
        writeFeature('retry', [
          { type: 'step_started', step: 'test_suite', ts: startedAt },
          { type: 'step_retry', step: 'test_suite', ts: '2026-10-10T12:01:00.000Z' },
        ]),
        writeFeature('malformed', ['not json']),
      ]);
      const clock = () => new Date('2026-10-10T12:06:33.000Z');
      const out: string[] = [];

      const result = await runDaemonStatus({
        registryPath: await registry([record('repo-in-flight', repo)]),
        kill: ALIVE,
        clock,
        out: (line) => out.push(line),
      });

      expect(result.code).toBe(0);
      expect(out).toContain('  IN FLIGHT [A]: test_suite running 6m33s');
      expect(out).toContain('  IN FLIGHT [B]: manual_test running 6m33s');
      expect(out).toContain('  IN FLIGHT [B]: prd_audit running 5m33s');
      expect(out).toContain('  IN FLIGHT [retry]: test_suite running 6m33s');
      expect(out.join('\n')).not.toContain('IN FLIGHT [A]: build');
      expect(out.join('\n')).not.toMatch(/IN FLIGHT \[(?:closed|malformed)\]:/);

      const staleOut: string[] = [];
      await runDaemonStatus({
        registryPath: await registry([record('repo-in-flight', repo)]),
        kill: DEAD,
        clock,
        out: (line) => staleOut.push(line),
      });
      expect(staleOut.join('\n')).not.toContain('IN FLIGHT');

      await rm(join(repo, '.daemon', 'daemon.pid'));
      const stoppedOut: string[] = [];
      await runDaemonStatus({
        registryPath: await registry([record('repo-in-flight', repo)]),
        clock,
        out: (line) => stoppedOut.push(line),
      });
      expect(stoppedOut.join('\n')).not.toContain('IN FLIGHT');
    });
  });

  describe('runDaemonLogs', () => {
    it('prints the tail for a single repo (default cwd via --repo)', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      const sink = await openDaemonLog(repo);
      sink.write('[daemon] alpha');
      sink.write('[daemon] beta');
      await sink.close();

      const out: string[] = [];
      const code = await runDaemonLogs({ repo, follow: false, all: false }, { out: (l) => out.push(l) });
      expect(code).toBe(0);
      expect(out).toContain('[daemon] alpha');
      expect(out).toContain('[daemon] beta');
    });

    it('prints a friendly message when the log is missing', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      const out: string[] = [];
      const code = await runDaemonLogs({ repo, follow: false, all: false }, { out: (l) => out.push(l) });
      expect(code).toBe(0);
      expect(out.join('\n')).toMatch(/no daemon log yet/);
    });

    it('--all iterates the registry', async () => {
      const a = join(root, 'a');
      const b = join(root, 'b');
      await mkdir(a, { recursive: true });
      await mkdir(b, { recursive: true });
      const sa = await openDaemonLog(a);
      sa.write('[daemon] from-a');
      await sa.close();
      const sb = await openDaemonLog(b);
      sb.write('[daemon] from-b');
      await sb.close();
      const registryPath = join(root, 'registry.json');
      await writeFile(registryPath, JSON.stringify([record('a', a), record('b', b)]), 'utf8');

      const out: string[] = [];
      const code = await runDaemonLogs({ follow: false, all: true }, { registryPath, out: (l) => out.push(l) });
      expect(code).toBe(0);
      const joined = out.join('\n');
      expect(joined).toContain('from-a');
      expect(joined).toContain('from-b');
    });

    // Regression: `--follow` printed the snapshot and returned immediately
    // because nothing held the event loop open, so a real `conduct daemon logs
    // --follow` exited in ~0.3s instead of tailing.
    it('--follow holds the event loop open and streams appended lines', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      const sink = await openDaemonLog(repo);
      sink.write('[daemon] existing');
      await sink.close();

      const out: string[] = [];
      let release!: () => void;
      const untilStop = new Promise<void>((r) => {
        release = r;
      });
      const running = runDaemonLogs({ repo, follow: true, all: false }, { out: (l) => out.push(l), untilStop });

      // Give runDaemonLogs a turn to print the tail and arm the follower.
      await vi.waitFor(() => expect(out).toContain('[daemon] existing'));
      // The follower must be a ref'd timer while following, or the CLI exits.
      expect(process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length).toBeGreaterThan(0);

      const sink2 = await openDaemonLog(repo);
      sink2.write('[daemon] appended');
      await sink2.close();
      await vi.waitFor(() => expect(out).toContain('[daemon] appended'), { timeout: 5000 });

      release();
      expect(await running).toBe(0);
    }, 10_000);

    it('--lines N limits the snapshot to the last N lines', async () => {
      const repo = join(root, 'repo');
      await mkdir(repo, { recursive: true });
      const sink = await openDaemonLog(repo);
      sink.write('[daemon] one');
      sink.write('[daemon] two');
      sink.write('[daemon] three');
      await sink.close();

      const out: string[] = [];
      const code = await runDaemonLogs({ repo, follow: false, all: false, lines: 2 }, { out: (l) => out.push(l) });
      expect(code).toBe(0);
      expect(out).toEqual(['[daemon] two', '[daemon] three']);
    });
  });

  describe('detectDaemonObserveCommand', () => {
    const argv = (...rest: string[]) => ['node', 'conduct', ...rest];

    async function commitStoriesRefsFixture(files: Record<string, string>): Promise<string> {
      await execFile('git', ['init', '--initial-branch=main', '--quiet'], { cwd: root });
      await execFile('git', ['config', 'user.email', 'fixture@example.test'], { cwd: root });
      await execFile('git', ['config', 'user.name', 'Stories refs fixture'], { cwd: root });
      for (const [path, content] of Object.entries(files)) {
        const target = join(root, path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content, 'utf8');
      }
      await execFile('git', ['add', '.'], { cwd: root });
      await execFile('git', ['commit', '--quiet', '-m', 'fixture'], { cwd: root });
      return (await execFile('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
    }

    async function dispatchStoriesRefs(repo: string): Promise<{ code: number; output: string }> {
      const command = detectDaemonObserveCommand(argv('daemon', 'stories-refs', '--repo', repo));
      expect(command).toEqual({ kind: 'stories-refs', repo });
      const lines: string[] = [];
      const stdout = vi.spyOn(console, 'log').mockImplementation((line: string) => {
        lines.push(line);
      });
      try {
        return { code: await dispatchDaemonObserve(command!), output: `${lines.join('\n')}\n` };
      } finally {
        stdout.mockRestore();
      }
    }

    async function dispatchStoriesRefsWithStreams(
      repo: string,
    ): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
      const command = detectDaemonObserveCommand(argv('daemon', 'stories-refs', '--repo', repo));
      expect(command).toEqual({ kind: 'stories-refs', repo });
      const stdout: string[] = [];
      const stderr: string[] = [];
      const out = vi.spyOn(console, 'log').mockImplementation((line: string) => {
        stdout.push(line);
      });
      const err = vi.spyOn(console, 'error').mockImplementation((line: string) => {
        stderr.push(line);
      });
      try {
        return { code: await dispatchDaemonObserve(command!), stdout, stderr };
      } finally {
        out.mockRestore();
        err.mockRestore();
      }
    }

    it('detects `daemon status`', () => {
      expect(detectDaemonObserveCommand(argv('daemon', 'status'))).toEqual({ kind: 'status' });
    });

    it('detects `daemon logs` with flags', () => {
      expect(detectDaemonObserveCommand(argv('daemon', 'logs', '--repo', '/x', '--follow', '--all'))).toEqual({
        kind: 'logs',
        repo: '/x',
        follow: true,
        all: true,
      });
    });

    it('parses --lines (and -n) so the flag is not silently ignored', () => {
      expect(detectDaemonObserveCommand(argv('daemon', 'logs', '--lines', '20'))).toMatchObject({
        kind: 'logs',
        lines: 20,
      });
      expect(detectDaemonObserveCommand(argv('daemon', 'logs', '--lines=5'))).toMatchObject({
        lines: 5,
      });
      expect(detectDaemonObserveCommand(argv('daemon', 'logs', '-n', '7'))).toMatchObject({
        lines: 7,
      });
      expect(detectDaemonObserveCommand(argv('daemon', 'logs', '--lines', 'abc'))).toMatchObject({
        lines: undefined,
      });
    });

    it('supports --repo=<p> form', () => {
      expect(detectDaemonObserveCommand(argv('daemon', 'logs', '--repo=/y'))).toEqual({
        kind: 'logs',
        repo: '/y',
        follow: false,
        all: false,
      });
    });

    it('detects stories-refs with --repo <path> and --repo=<path>', () => {
      expect(detectDaemonObserveCommand(argv('daemon', 'stories-refs', '--repo', '/x'))).toEqual({
        kind: 'stories-refs',
        repo: '/x',
      });
      expect(detectDaemonObserveCommand(argv('daemon', 'stories-refs', '--repo=/y'))).toEqual({
        kind: 'stories-refs',
        repo: '/y',
      });
    });

    it('dispatches a clean stories-refs report with its scanned ref, abbreviated commit, and spec count', async () => {
      const sha = await commitStoriesRefsFixture({
        '.docs/plans/clean.md': '# Plan\n**Stories:** .docs/stories/clean.md\n',
        '.docs/stories/clean.md': '# Stories\n',
      });

      const { code, output } = await dispatchStoriesRefs(root);

      expect(code).toBe(0);
      expect(output).toBe(
        `stories-refs: scanned 1 specs at main (${sha.slice(0, 9)})\n` +
          'stories-refs: clean — no spec has an unresolvable Stories reference\n',
      );
    });

    it('dispatches findings and a summary, without a clean line, for broken stories references', async () => {
      const sha = await commitStoriesRefsFixture({
        '.docs/plans/broken.md': '# Plan\n**Stories:** .docs/stories/missing.md\n',
      });

      const { code, output } = await dispatchStoriesRefs(root);

      expect(code).toBe(0);
      expect(output).toContain(`stories-refs: scanned 1 specs at main (${sha.slice(0, 9)})`);
      expect(output).toContain(
        '  • .docs/plans/broken.md — actionable — missing — reference: .docs/stories/missing.md — attempted: .docs/stories/missing.md',
      );
      expect(output).toContain('stories-refs: 1 broken (actionable 1, halted 0, parked 0, shipped 0, processed 0)');
      expect(output).not.toContain('stories-refs: clean');
    });

    it('reports from an already-fetched origin ref after origin becomes unreachable', async () => {
      const sha = await commitStoriesRefsFixture({
        '.docs/plans/broken.md': '# Plan\n**Stories:** .docs/stories/missing.md\n',
      });
      const origin = await mkdtemp(join(tmpdir(), 'daemon-observe-origin-'));
      try {
        await execFile('git', ['init', '--bare', '--initial-branch=main', '--quiet', origin]);
        await execFile('git', ['remote', 'add', 'origin', origin], { cwd: root });
        await execFile('git', ['push', '--quiet', '-u', 'origin', 'main'], { cwd: root });
        await execFile('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: root });
        await execFile('git', ['remote', 'set-url', 'origin', join(origin, 'unreachable')], { cwd: root });

        const { code, output } = await dispatchStoriesRefs(root);

        expect({ code, output }).toMatchObject({
          code: 0,
          output: expect.stringContaining(`stories-refs: scanned 1 specs at origin/main (${sha.slice(0, 9)})`),
        });
      } finally {
        await rm(origin, { recursive: true, force: true });
      }
    });

    it('dispatches a zero-spec header for a committed corpus with no plans or manifests', async () => {
      const sha = await commitStoriesRefsFixture({ 'README.md': '# Empty fixture\n' });

      const { code, output } = await dispatchStoriesRefs(root);

      expect(code).toBe(0);
      expect(output).toBe(
        `stories-refs: scanned 0 specs at main (${sha.slice(0, 9)})\n` +
          'stories-refs: clean — no spec has an unresolvable Stories reference\n',
      );
    });

    it('reports a non-Git repository scan failure only on stderr', async () => {
      const result = await dispatchStoriesRefsWithStreams(root);

      expect(result).toEqual({
        code: 1,
        stdout: [],
        stderr: [`stories-refs: scan failed — ${root} is not inside a Git repository`],
      });
    });

    it('reports an unresolvable base for a repository with no commits only on stderr', async () => {
      await execFile('git', ['init', '--initial-branch=main', '--quiet'], { cwd: root });

      const result = await dispatchStoriesRefsWithStreams(root);

      expect(result).toEqual({
        code: 1,
        stdout: [],
        stderr: ['stories-refs: scan failed — could not resolve base origin/main or main'],
      });
    });

    it('maps a thrown scan to one stderr failure line without reporting clean', async () => {
      const out: string[] = [];
      const err: string[] = [];

      const code = await runDaemonStoriesRefs(
        { repo: root },
        {
          out: (line) => out.push(line),
          err: (line) => err.push(line),
          scan: async () => {
            throw new Error('fixture scan exploded');
          },
        },
      );

      expect({ code, out, err }).toEqual({
        code: 1,
        out: [],
        err: ['stories-refs: scan failed — fixture scan exploded'],
      });
    });

    it('does NOT match the bare `daemon` run command (no status/logs subcommand)', () => {
      // `daemon` + run options is the runner's territory (detectDaemonCommand);
      // the observe detector must yield so it isn't dispatched as status/logs.
      expect(detectDaemonObserveCommand(argv('daemon', '--concurrency', '3'))).toBeNull();
      expect(detectDaemonObserveCommand(argv('daemon'))).toBeNull();
    });

    it('returns null for an unknown daemon subcommand', () => {
      expect(detectDaemonObserveCommand(argv('daemon', 'frobnicate'))).toBeNull();
    });
  });
});
