// Covers: task:3, task:9, task:14, task:30
// ─────────────────────────────────────────────────────────────────────────────
// Task 12 (adr-2026-07-03-gated-snapshot-status-read-model): the daemon must
// write `.daemon/gated.json` on EVERY discovery pass — populated, explicitly
// empty, and the identity-unresolved early-return alike.
//
// daemon-cli.ts wires this via `localWorkSource`'s `onGatedDiscovered` hook
// (daemon-work-source.ts): `discover()` invokes it with the exact `gated`
// list `discoverBacklog` computed, on every pass, BEFORE priority ordering
// runs. This drives that hook exactly the way daemon-cli.ts wires it —
// `(gated) => writeGatedSnapshot(daemonDir, { gated })` — against the REAL
// `gated-snapshot.ts` writer and a real temp directory, so these specs cover
// the actual single call site rather than a re-implementation of it.
// ─────────────────────────────────────────────────────────────────────────────

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { access, chmod, mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ConductorEventEmitter } from '../../src/ui/events.js';

const execFileAsync = promisify(execFile);
import type { BacklogItem } from '../../src/engine/daemon.js';
import { localWorkSource, type LocalWorkSourceDeps } from '../../src/engine/daemon-work-source.js';
import { writeGatedSnapshot } from '../../src/engine/gated-snapshot.js';
import { acquireScratchHome } from '../../src/engine/self-host/provider-scratch.js';
import { RESTART_MARKER, readRestartPending, writeRestartPending } from '../../src/engine/restart-marker.js';
import { computeStatusRow } from '../../src/engine/daemon-observe-cli.js';
import { getPidfilePath } from '../../src/engine/daemon-lock.js';
import type { ConductState } from '../../src/types/index.js';
import { deriveDaemonBaseState, persistDaemonBaseState } from '../../src/engine/daemon-state.js';
import { renderDaemonEvent, runDaemonMode } from '../../src/daemon-cli.js';
import { createForcedSetupPrepare } from '../../src/engine/daemon-feature-lifecycle.js';
import { terminateFeature } from '../../src/engine/daemon-runner.js';
import type { prepareWorktree } from '../../src/engine/worktree-prepare.js';
import type {
  ConductStateStore,
  NamedAtomicStateMutationBatch,
  PrivilegedStateReplacement,
  StateMutation,
  StateMutationResult,
} from '../../src/engine/conduct-state-store.js';
import { allInstalledProviderDiscoveryRunner } from './boot-test-helpers.js';
import { createInMemoryExecutorFork, useTempEngineStore } from '../fixtures/in-memory-executor-fork.js';
import { commitAll, initTestRepo } from '../fixtures/git-repo.js';

const supportedGhVersion = async () => ({
  kind: 'ok' as const,
  version: { major: 2, minor: 73, patch: 0 },
});
const providerDiscoveryRunner = allInstalledProviderDiscoveryRunner();

class RecordingConductStateStore implements ConductStateStore<ConductState> {
  readonly calls: Array<{ kind: 'batch'; batch: NamedAtomicStateMutationBatch<ConductState> }> = [];

  constructor(private readonly result: StateMutationResult = { kind: 'applied' }) {}

  async apply(_mutation: StateMutation<ConductState>): Promise<StateMutationResult> {
    return this.result;
  }

  async applyBatch(batch: NamedAtomicStateMutationBatch<ConductState>): Promise<StateMutationResult> {
    this.calls.push({ kind: 'batch', batch });
    return this.result;
  }

  async replace(_replacement: PrivilegedStateReplacement<ConductState>): Promise<StateMutationResult> {
    return this.result;
  }
}

describe('daemon termination guidance', () => {
  it('amends the executor HALT through the dispatcher collection seam when auto-park writing fails', async () => {
    const slug = 'auto-park-write-failed';
    const worktreeBase = join(root, '.worktrees');
    const worktreePath = join(worktreeBase, slug);
    const writeFailure = Object.assign(new Error('EACCES: permission denied writing auto-park marker'), {
      code: 'EACCES',
    });
    await mkdir(worktreePath, { recursive: true });
    await terminateFeature({
      worktreePath,
      reason: 'setup still broken',
      park: true,
      deferAutoPark: true,
      slug,
    });

    const daemonModule = await import('../../src/engine/daemon.js');
    const parkMarkerModule = await import('../../src/engine/park-marker.js');
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const runDaemonSpy = vi.spyOn(daemonModule, 'runDaemon').mockImplementation(async (deps) => {
      await deps.onFeatureTerminalEffects?.({
        slug,
        status: 'error',
        terminalEffects: { autoPark: { reason: 'setup still broken' } },
      });
      return { processed: [], stoppedReason: 'backlog_drained' };
    });
    const writeAutoParkSpy = vi.spyOn(parkMarkerModule, 'writeAutoPark').mockRejectedValue(writeFailure);

    try {
      await runDaemonMode({
        projectRoot: root,
        concurrency: 1,
        baseBranch: 'main',
        ensureFresh: async () => {},
        providerDiscoveryRunner,
        probeGhVersion: supportedGhVersion,
        runHaltClassMigration: async () => worktreeBase,
        workSource: { discover: async () => [] },
        watch: false,
      });

      const halt = await readFile(join(worktreePath, '.pipeline', 'HALT'), 'utf8');
      expect(halt).toMatch(/^feature errored — automatic park failed/);
      expect(halt).toContain('EACCES: permission denied writing auto-park marker');
      expect(halt).toContain(`ai-conductor daemon park ${slug}`);
      expect(halt).not.toContain(`ai-conductor daemon unpark ${slug}`);
      expect(consoleLogSpy.mock.calls.flat().join('\n')).toContain(
        `[daemon-runner] auto-park write failed for ${slug}: EACCES: permission denied writing auto-park marker`,
      );
    } finally {
      runDaemonSpy.mockRestore();
      writeAutoParkSpy.mockRestore();
      consoleLogSpy.mockRestore();
    }
  });

  it('collects a settled auto-park at the main root and preserves its EEXIST re-park', async () => {
    const slug = 'dispatcher-collected-auto-park';
    const worktreeBase = join(root, '.worktrees');
    const worktreePath = join(worktreeBase, slug);
    await mkdir(worktreePath, { recursive: true });
    await terminateFeature({
      worktreePath,
      reason: 'runtime dispatch failure',
      park: true,
      deferAutoPark: true,
      slug,
    });

    const daemonModule = await import('../../src/engine/daemon.js');
    const runDaemonSpy = vi.spyOn(daemonModule, 'runDaemon').mockImplementation(async (deps) => {
      const effect = {
        slug,
        status: 'error' as const,
        terminalEffects: { autoPark: { reason: 'runtime dispatch failure' } },
      };
      await deps.onFeatureTerminalEffects?.(effect);
      await deps.onFeatureTerminalEffects?.({
        ...effect,
        terminalEffects: { autoPark: { reason: 'new reason must not replace an existing park' } },
      });
      return { processed: [], stoppedReason: 'backlog_drained' };
    });

    try {
      await runDaemonMode({
        projectRoot: root,
        concurrency: 1,
        baseBranch: 'main',
        ensureFresh: async () => {},
        providerDiscoveryRunner,
        probeGhVersion: supportedGhVersion,
        runHaltClassMigration: async () => worktreeBase,
        workSource: { discover: async () => [] },
        watch: false,
      });

      const marker = await readFile(join(root, '.daemon', 'parked', slug), 'utf8');
      const halt = await readFile(join(worktreePath, '.pipeline', 'HALT'), 'utf8');
      expect(marker).toMatch(/^auto-parked: runtime dispatch failure\ntimestamp: .+\n$/);
      expect(halt).toMatch(/^feature parked — will not re-dispatch on the next scan/);
      await expect(readFile(join(worktreePath, '.daemon', 'parked', slug), 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      runDaemonSpy.mockRestore();
    }
  });

  // rem-as-built-rem-ab3-1 (adr-2026-08-27 D1): the engineer-store write is a
  // dispatcher-side terminal effect performed from executor-captured content.
  it('emits exactly one engineer signal at collection from executor-captured events content, after the worktree is gone', async () => {
    const slug = 'dispatcher-collected-engineer-signal';
    const engineerDir = join(root, 'engineer-store');
    const savedEnv = process.env.AI_CONDUCTOR_ENGINEER_DIR;
    process.env.AI_CONDUCTOR_ENGINEER_DIR = engineerDir;
    const eventsContent = [
      '{"type":"kickback","from":"build","to":"plan","count":1,"ts":"2026-06-25T00:00:02.000Z"}',
      '',
    ].join('\n');

    const daemonModule = await import('../../src/engine/daemon.js');
    const runDaemonSpy = vi.spyOn(daemonModule, 'runDaemon').mockImplementation(async (deps) => {
      // No worktree exists for this slug — the dispatcher must emit from the
      // captured content, not by re-reading `.pipeline/events.jsonl`.
      await deps.onFeatureTerminalEffects?.({
        slug,
        status: 'done',
        prUrl: 'http://pr/9',
        terminalEffects: {
          engineerSignal: {
            outcome: { slug, status: 'done', prUrl: 'http://pr/9', costTokens: 12 },
            eventsContent,
          },
        },
      });
      return { processed: [], stoppedReason: 'backlog_drained' };
    });

    try {
      await runDaemonMode({
        projectRoot: root,
        concurrency: 1,
        baseBranch: 'main',
        ensureFresh: async () => {},
        providerDiscoveryRunner,
        probeGhVersion: supportedGhVersion,
        runHaltClassMigration: async () => join(root, '.worktrees'),
        workSource: { discover: async () => [] },
        watch: false,
      });

      const lines = (await readFile(join(engineerDir, 'signals.jsonl'), 'utf8')).split('\n').filter(Boolean);
      expect(lines).toHaveLength(1);
      const record = JSON.parse(lines[0]);
      expect(record).toMatchObject({
        project: basename(root),
        feature: slug,
        outcome: 'done',
        kickbacks: [{ from: 'build', to: 'plan', count: 1 }],
      });
    } finally {
      runDaemonSpy.mockRestore();
      if (savedEnv === undefined) delete process.env.AI_CONDUCTOR_ENGINEER_DIR;
      else process.env.AI_CONDUCTOR_ENGINEER_DIR = savedEnv;
    }
  });

  it('an unwritable engineer dir never fails collection (best-effort signal)', async () => {
    const slug = 'engineer-signal-unwritable';
    const blockerFile = join(root, 'blocker-file');
    await writeFile(blockerFile, 'not a directory', 'utf8');
    const savedEnv = process.env.AI_CONDUCTOR_ENGINEER_DIR;
    process.env.AI_CONDUCTOR_ENGINEER_DIR = join(blockerFile, 'engineer');

    const daemonModule = await import('../../src/engine/daemon.js');
    const runDaemonSpy = vi.spyOn(daemonModule, 'runDaemon').mockImplementation(async (deps) => {
      await deps.onFeatureTerminalEffects?.({
        slug,
        status: 'halted',
        terminalEffects: {
          engineerSignal: {
            outcome: { slug, status: 'halted', reason: 'needs human' },
            eventsContent: '',
          },
        },
      });
      return { processed: [], stoppedReason: 'backlog_drained' };
    });

    try {
      // Resolving without throwing IS the assertion: the store write is
      // best-effort and must never fail collection.
      await runDaemonMode({
        projectRoot: root,
        concurrency: 1,
        baseBranch: 'main',
        ensureFresh: async () => {},
        providerDiscoveryRunner,
        probeGhVersion: supportedGhVersion,
        runHaltClassMigration: async () => join(root, '.worktrees'),
        workSource: { discover: async () => [] },
        watch: false,
      });
    } finally {
      runDaemonSpy.mockRestore();
      if (savedEnv === undefined) delete process.env.AI_CONDUCTOR_ENGINEER_DIR;
      else process.env.AI_CONDUCTOR_ENGINEER_DIR = savedEnv;
    }
  });

  // Covers: task:10
  it('keeps parked-feature recovery guidance in the executor HALT', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'daemon-cli-guidance-'));
    const slug = 'canonical-cli-guidance';
    const failedWorktree = join(projectRoot, 'failed-worktree');
    const parkedWorktree = join(projectRoot, 'parked-worktree');
    const nonDirectoryProjectRoot = join(projectRoot, 'not-a-directory');

    try {
      await Promise.all([
        mkdir(failedWorktree, { recursive: true }),
        mkdir(parkedWorktree, { recursive: true }),
        writeFile(nonDirectoryProjectRoot, ''),
      ]);

      await terminateFeature({
        worktreePath: failedWorktree,
        projectRoot: nonDirectoryProjectRoot,
        reason: 'automatic park could not be recorded',
        park: true,
        slug,
      });
      await terminateFeature({
        worktreePath: parkedWorktree,
        projectRoot,
        reason: 'feature needs operator recovery',
        park: true,
        deferAutoPark: true,
        slug,
      });

      const [failedHalt, parkedHalt] = await Promise.all([
        readFile(join(failedWorktree, '.pipeline', 'HALT'), 'utf-8'),
        readFile(join(parkedWorktree, '.pipeline', 'HALT'), 'utf-8'),
      ]);

      expect(failedHalt).toContain('feature errored — will re-dispatch on the next scan');
      expect(parkedHalt).toContain(`ai-conductor daemon unpark ${slug}`);
      expect(`${failedHalt}\n${parkedHalt}`).not.toContain('conduct-ts daemon');
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });
});

describe('daemon setup-triage prepare wiring', () => {
  // Real local Git: the base SHA the forced prepare stamps into the setup
  // marker is resolved from the project root's refs, so the resolution itself
  // is the boundary under test. No third party is reachable.
  let projectRoot: string;

  async function git(...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', projectRoot, ...args]);
    return stdout.trim();
  }

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'forced-setup-prepare-'));
    await execFileAsync('git', ['init', '-b', 'main', projectRoot]);
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test');
    await git('config', 'commit.gpgsign', 'false');
    await git('commit', '--allow-empty', '-m', 'base');
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('binds the resolved base SHA and the feature emitter into the forced prepare', async () => {
    const prepare = vi.fn(async () => {});
    const log = vi.fn();
    const events = new ConductorEventEmitter();
    const runPrepare = createForcedSetupPrepare(prepare as typeof prepareWorktree, log, true, {
      projectRoot,
      baseBranch: 'main',
      events,
      dispatchStartTimeoutSeconds: 300,
    });

    await runPrepare('/worktrees/after-quarantine');
    await runPrepare('/worktrees/after-fix');

    const baseSha = await git('rev-parse', 'main');
    // Both triage stages share this callback, and each run must carry the base
    // (so a success rewrites the marker) and the emitter (so `forced` rides the
    // spine) — not just `force`.
    //
    // `dispatchStartTimeoutSeconds` is the other half of the `dispatchStart`
    // hook contract: without it `runDispatchStart` silently falls back to the
    // hardcoded 120s default and the project's configured value never reaches
    // the setup-triage path. 300 is deliberately NOT the default, so a
    // regression that drops the forwarding fails here instead of passing on a
    // coincidental match.
    expect(prepare).toHaveBeenNthCalledWith(
      1,
      '/worktrees/after-quarantine',
      log,
      expect.objectContaining({
        verbose: true,
        force: true,
        baseSha,
        events,
        dispatchStart: true,
        dispatchStartTimeoutSeconds: 300,
        skillNameRoot: expect.any(String),
      }),
    );
    expect(prepare).toHaveBeenNthCalledWith(
      2,
      '/worktrees/after-fix',
      log,
      expect.objectContaining({
        verbose: true,
        force: true,
        baseSha,
        events,
        dispatchStart: true,
        dispatchStartTimeoutSeconds: 300,
        skillNameRoot: expect.any(String),
      }),
    );
  });

  it('re-resolves the base on every verification run', async () => {
    const prepare = vi.fn(async () => {});
    const runPrepare = createForcedSetupPrepare(prepare as typeof prepareWorktree, undefined, false, {
      projectRoot,
      baseBranch: 'main',
    });

    await runPrepare('/worktrees/before-advance');
    const firstBase = await git('rev-parse', 'main');
    await git('commit', '--allow-empty', '-m', 'base advances mid-triage');
    await runPrepare('/worktrees/after-advance');
    const secondBase = await git('rev-parse', 'main');

    expect(secondBase).not.toBe(firstBase);
    expect(
      prepare.mock.calls.map((call) => (call as unknown as [string, unknown, { baseSha?: string }])[2].baseSha),
    ).toEqual([firstBase, secondBase]);
  });

  it('keeps forced setup pinned to the dispatched order when the root advances', async () => {
    const prepare = vi.fn(async () => {});
    const pinnedBase = await git('rev-parse', 'main');
    const runPrepare = createForcedSetupPrepare(prepare as typeof prepareWorktree, undefined, false, {
      projectRoot,
      baseBranch: 'main',
      baseSha: pinnedBase,
    });

    await runPrepare('/worktrees/before-advance');
    await git('commit', '--allow-empty', '-m', 'root advances after dispatch');
    await runPrepare('/worktrees/after-advance');

    expect(
      prepare.mock.calls.map((call) => (call as unknown as [string, unknown, { baseSha?: string }])[2].baseSha),
    ).toEqual([pinnedBase, pinnedBase]);
  });
});

describe('daemon state-store command boundary (Task 17)', () => {
  it('records daemon base-state updates through the shared mutation port', async () => {
    const store = new RecordingConductStateStore();
    await persistDaemonBaseState(
      '/tmp/conduct-state.json',
      { build: 'done', pr_url: 'https://github.com/acme/repo/pull/42' },
      { complexity_tier: 'M', track: 'technical', prd: 'skipped', feature_desc: 'demo' },
      store,
    );

    expect(store.calls[0]?.batch.mutations).toEqual([
      { field: 'complexity_tier', expected: undefined, intent: 'seed daemon feature state', next: 'M' },
      { field: 'track', expected: undefined, intent: 'seed daemon feature state', next: 'technical' },
      { field: 'prd', expected: undefined, intent: 'seed daemon feature state', next: 'skipped' },
      { field: 'feature_desc', expected: undefined, intent: 'seed daemon feature state', next: 'demo' },
    ]);
  });

  it('leaves an unresolved tier for the engine to resolve conservatively', async () => {
    const observed: ConductState = { build: 'done', feature_desc: 'legacy-feature' };
    const baseState = deriveDaemonBaseState(
      observed,
      {
        slug: 'demo',
        tier: undefined,
        track: 'technical',
      },
      () => ({ worktree: 'done', prd: 'skipped' }),
    );
    const store = new RecordingConductStateStore();

    await persistDaemonBaseState('/tmp/conduct-state.json', observed, baseState, store);

    expect({ observed, baseState, mutations: store.calls[0]?.batch.mutations }).toEqual({
      observed: { build: 'done', feature_desc: 'legacy-feature' },
      baseState: expect.not.objectContaining({ complexity_tier: expect.anything() }),
      mutations: expect.arrayContaining([
        expect.objectContaining({ field: 'track', expected: undefined, next: 'technical' }),
        expect.objectContaining({ field: 'prd', expected: undefined, next: 'skipped' }),
      ]),
    });
  });

  it('surfaces an actionable typed store failure', async () => {
    await expect(
      persistDaemonBaseState(
        '/tmp/conduct-state.json',
        {},
        { complexity_tier: 'M' },
        new RecordingConductStateStore({ kind: 'lease', message: 'lease held by another daemon' }),
      ),
    ).rejects.toThrow('Daemon base-state update failed (lease): lease held by another daemon');
  });
});

describe('protected artifact rotation rendering', () => {
  // Covers: task:9
  it('keeps the legacy rebaseline line unchanged when deleting commits are absent', () => {
    const lines: string[] = [];

    renderDaemonEvent(
      {
        type: 'protected_artifact_rebaseline',
        trigger: 'defensive-history-rewrite',
        fromCommit: '1234567890abcdef',
        toCommit: 'fedcba0987654321',
        paths: ['.docs/plans/feature.md'],
        excludedBaseAheadPaths: ['.docs/specs/upstream.md'],
      },
      (line) => lines.push(line),
    );

    expect(lines).toEqual([
      '· seal rebaselined 1234567890ab..fedcba098765 (defensive-history-rewrite) — 1 path(s); excluded base-ahead paths: .docs/specs/upstream.md',
    ]);
  });

  it('renders inherited deletion paths with their deleting commits', () => {
    const lines: string[] = [];
    const firstPath = '.docs/plans/retired-a.md';
    const secondPath = '.docs/plans/retired-b.md';
    const firstCommit = '1234567890abcdef1234567890abcdef12345678';
    const secondCommit = 'fedcba0987654321fedcba0987654321fedcba09';

    renderDaemonEvent(
      {
        type: 'protected_artifact_rebaseline',
        trigger: 'inherited-base-deletion',
        fromCommit: firstCommit,
        toCommit: firstCommit,
        paths: [firstPath, secondPath],
        deletedBy: { [firstPath]: firstCommit, [secondPath]: secondCommit },
      },
      (line) => lines.push(line),
    );

    expect(lines).toEqual([
      `· seal rebaselined 1234567890ab..1234567890ab (inherited-base-deletion) — 2 path(s); pruned base-deleted paths: ${firstPath}@1234567890ab, ${secondPath}@fedcba098765`,
    ]);
  });

  it('renders each rotation variant with its provenance evidence', () => {
    const lines: string[] = [];

    renderDaemonEvent(
      {
        type: 'protected_artifact_rebaseline',
        trigger: 'defensive-history-rewrite',
        fromCommit: '1234567890abcdef',
        toCommit: 'fedcba0987654321',
        paths: ['.docs/plans/feature.md'],
        excludedBaseAheadPaths: ['.docs/specs/upstream.md'],
      },
      (line) => lines.push(line),
    );
    renderDaemonEvent(
      {
        type: 'protected_artifact_rebaseline_refused',
        condition: 'feature-authored:head-differs-from-base',
        verdictCondition: 'head-differs-from-base',
        path: '.docs/plans/feature.md',
        mergeBase: 'abcdef1234567890',
        headTouchedPath: true,
      },
      (line) => lines.push(line),
    );

    expect(lines).toEqual([
      '· seal rebaselined 1234567890ab..fedcba098765 (defensive-history-rewrite) — 1 path(s); excluded base-ahead paths: .docs/specs/upstream.md',
      '· seal rebaseline refused .docs/plans/feature.md — head-differs-from-base (feature-authored:head-differs-from-base); merge base: abcdef123456; HEAD touched path: true',
    ]);
  });
});

let daemonDir: string;
let root: string;
const gatedSnapshotRoots = new Set<string>();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'daemon-cli-gated-snapshot-'));
  gatedSnapshotRoots.add(root);
  daemonDir = join(root, '.daemon');
});

describe('daemon event rendering', () => {
  it('prints no closeout obligation line for a completed build review stream', () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);

    renderDaemonEvent({ type: 'step_started', step: 'build', index: 0 }, log);
    renderDaemonEvent({ type: 'gate_verdict', step: 'build', satisfied: true }, log);
    renderDaemonEvent(
      {
        type: 'build_review_outer_verdict',
        lapId: 'lap-1',
        rawVerdict: 'PASS',
        effectiveVerdict: 'PASS',
      },
      log,
    );
    renderDaemonEvent({ type: 'step_completed', step: 'build', status: 'done' }, log);
    renderDaemonEvent({ type: 'feature_complete' }, log);

    expect(lines.join('\n')).not.toMatch(/\bcloseout\s+\w+/i);
  });
});

afterEach(async () => {
  // This fixture shares its setup state across the daemon CLI cases. Retain
  // every allocation until cleanup so each created root is removed even if
  // setup advances before an earlier teardown runs.
  await Promise.all(
    [...gatedSnapshotRoots].map(async (path) => {
      await rm(path, { recursive: true, force: true });
      gatedSnapshotRoots.delete(path);
    }),
  );
});

async function prepareChildDispatchProject(slugs: readonly string[]): Promise<void> {
  await initTestRepo(root);
  await Promise.all([
    mkdir(join(root, '.docs', 'stories'), { recursive: true }),
    mkdir(join(root, '.docs', 'plans'), { recursive: true }),
  ]);
  await Promise.all(
    slugs.flatMap((slug) => [
      writeFile(join(root, '.docs', 'stories', `${slug}.md`), `# ${slug}\n`),
      writeFile(join(root, '.docs', 'plans', `${slug}.md`), `# ${slug}\n`),
    ]),
  );
  await commitAll(root, 'base');
}

function baseDeps(overrides: Partial<LocalWorkSourceDeps> = {}): LocalWorkSourceDeps {
  return {
    projectRoot: root,
    baseBranch: 'main',
    log: vi.fn(),
    isProcessed: vi.fn().mockResolvedValue(false),
    hasWarned: vi.fn().mockResolvedValue(false),
    markWarned: vi.fn().mockResolvedValue(undefined),
    fastForwardRoot: vi.fn().mockResolvedValue(undefined),
    discoverBacklog: vi.fn(),
    // The exact wiring daemon-cli.ts installs at its single call site.
    onGatedDiscovered: (gated) => writeGatedSnapshot(daemonDir, { gated }),
    ...overrides,
  } as LocalWorkSourceDeps;
}

describe('daemon-cli discover-path gated snapshot wiring (Task 12)', () => {
  it('a pass with 2 gated + 1 warning writes a full snapshot', async () => {
    const deps = baseDeps({
      discoverBacklog: vi.fn().mockResolvedValue({
        items: [{ slug: 'buildable' } satisfies BacklogItem],
        waiting: [],
        gated: [
          { kind: 'spec', slug: 'foo', reason: 'other-owner', otherOwner: 'alice', remedy: 'declare owner' },
          { kind: 'spec', slug: 'bar', reason: 'unowned-post-cutover', remedy: 'add Owner: marker' },
          { kind: 'repo', warning: 'no-cutover', remedy: 'set owner_gate_cutover' },
        ],
      }),
    });

    const source = localWorkSource(deps);
    await source.discover({ refresh: false });

    const raw = await readFile(join(daemonDir, 'gated.json'), 'utf-8');
    const parsed = JSON.parse(raw);
    expect(parsed.gated).toHaveLength(2);
    expect(parsed.repoWarnings).toEqual(expect.arrayContaining([expect.objectContaining({ warning: 'no-cutover' })]));
  });

  it('the NEXT pass with zero gated overwrites the stale file with an explicit empty snapshot and a fresh writtenAt', async () => {
    const deps = baseDeps({
      discoverBacklog: vi
        .fn()
        .mockResolvedValueOnce({
          items: [],
          waiting: [],
          gated: [{ kind: 'spec', slug: 'stale-gated', reason: 'unowned-indeterminate', remedy: 'set cutover' }],
        })
        .mockResolvedValueOnce({ items: [], waiting: [], gated: [] }),
    });

    const source = localWorkSource(deps);
    await source.discover({ refresh: false });
    const firstRaw = JSON.parse(await readFile(join(daemonDir, 'gated.json'), 'utf-8'));
    expect(firstRaw.gated).toHaveLength(1);
    const firstWrittenAt = firstRaw.writtenAt;

    // Ensure a distinguishable clock tick between passes.
    await new Promise((r) => setTimeout(r, 5));

    await source.discover({ refresh: false });
    const secondRaw = JSON.parse(await readFile(join(daemonDir, 'gated.json'), 'utf-8'));
    expect(secondRaw.gated).toEqual([]);
    expect(secondRaw.writtenAt).not.toBe(firstWrittenAt);
  });

  it('the identity-unresolved early return (repo warning, empty gated) still writes a snapshot', async () => {
    const deps = baseDeps({
      discoverBacklog: vi.fn().mockResolvedValue({
        items: [],
        waiting: [],
        gated: [{ kind: 'repo', warning: 'identity-unresolved', remedy: 'authenticate gh' }],
      }),
    });

    const source = localWorkSource(deps);
    await source.discover({ refresh: false });

    const raw = JSON.parse(await readFile(join(daemonDir, 'gated.json'), 'utf-8'));
    expect(raw.gated).toEqual([]);
    expect(raw.repoWarnings).toEqual(
      expect.arrayContaining([expect.objectContaining({ warning: 'identity-unresolved' })]),
    );
  });

  it('Task 13: a snapshot write failure (unwritable .daemon/) is advisory — discover() still resolves with the full item list and never throws', async () => {
    const blockerFile = join(root, 'blocker-file');
    await (await import('node:fs/promises')).writeFile(blockerFile, 'x');
    // Point the snapshot sink at a directory whose parent is a plain file, so
    // `mkdir(daemonDir, { recursive: true })` inside writeGatedSnapshot can
    // never succeed — mirrors the real "unwritable .daemon/" negative path.
    const unwritableDaemonDir = join(blockerFile, 'nested', '.daemon');

    const deps = baseDeps({
      onGatedDiscovered: (gated) => writeGatedSnapshot(unwritableDaemonDir, { gated }),
      discoverBacklog: vi.fn().mockResolvedValue({
        items: [{ slug: 'buildable' } satisfies BacklogItem],
        waiting: [],
        gated: [{ kind: 'spec', slug: 'foo', reason: 'other-owner', otherOwner: 'alice', remedy: 'declare owner' }],
      }),
    });

    const source = localWorkSource(deps);
    const items = await source.discover({ refresh: false });

    // Discovery/dispatch is entirely unaffected by the snapshot failure: the
    // scan result (and thus dashboard/dispatch consumption of it) proceeds
    // exactly as if the sink were unwired.
    expect(items).toEqual([{ slug: 'buildable' }]);
  });

  it('Task 13: concurrent writes never produce a torn/partial gated.json — the file always parses as one complete snapshot from either pass', async () => {
    const deps = baseDeps();
    // Fire two overlapping discover() passes against the SAME daemonDir; the
    // atomic temp+rename write in gated-snapshot.ts must ensure a concurrent
    // reader can only ever observe one complete file, never an interleaving
    // of both writers' bytes.
    (deps.discoverBacklog as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        items: [],
        waiting: [],
        gated: [{ kind: 'spec', slug: 'from-pass-a', reason: 'other-owner', otherOwner: 'a', remedy: 'r' }],
      })
      .mockResolvedValueOnce({
        items: [],
        waiting: [],
        gated: [{ kind: 'spec', slug: 'from-pass-b', reason: 'other-owner', otherOwner: 'b', remedy: 'r' }],
      });
    const source = localWorkSource(deps);

    const passA = source.discover({ refresh: false });
    const passB = source.discover({ refresh: false });
    await Promise.all([passA, passB]);

    const raw = await readFile(join(daemonDir, 'gated.json'), 'utf-8');
    const parsed = JSON.parse(raw); // throws (fails the test) on any torn/partial content
    expect(parsed.gated).toHaveLength(1);
    expect(['from-pass-a', 'from-pass-b']).toContain(parsed.gated[0].slug);
  });

  it('daemon-cli.ts wires onGatedDiscovered to writeGatedSnapshot at a single call site in localWorkSource construction', () => {
    // Static wiring check: guards against the call site being silently
    // dropped/duplicated in a future refactor of daemon-cli.ts.
    const src = readFileSync(join(__dirname, '../../src/daemon-cli.ts'), 'utf-8');
    const matches = src.match(/onGatedDiscovered:/g) ?? [];
    expect(matches).toHaveLength(1);
    expect(src).toContain('writeGatedSnapshot(daemonDir, { gated })');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Task 22: Process-level SIGTERM in daemon-cli; per-conductor stays
// interactive-only (RED then GREEN)
//
// Story: "In-flight rate-limit wait is interruptible + SIGTERM-responsive"
// — N>1 negative paths (ADR 12)
//
// RED specs: These tests fail without the Task 22 implementation
// ─────────────────────────────────────────────────────────────────────────────

describe('Task 22: Process-level SIGTERM handler in daemon-cli', () => {
  it('daemon-cli.ts source code has process-level SIGTERM handler wiring', () => {
    // Static check: daemon-cli.ts must wire ONE process-level handler that
    // aborts all in-flight waits, awaits state saves, then exits.
    const src = readFileSync(join(__dirname, '../../src/daemon-cli.ts'), 'utf-8');

    // Verify daemon-cli has the allWaitSignals tracking set
    expect(src).toContain('allWaitSignals');
    // Verify daemon-cli installs process-level SIGTERM handler
    expect(src).toContain(`process.on('SIGTERM'`);
    // Verify the handler aborts in-flight waits
    expect(src).toContain('abort()');
  });

  it('conductor.ts per-conductor SIGTERM handler is scoped to interactive mode only', () => {
    // Task 11 added per-conductor SIGTERM in conductor.ts.
    // Task 22 requirement: scope it to interactive mode only, so daemon path
    // uses the process-level handler (one per daemon) instead of N per-conductor handlers.
    const src = readFileSync(join(__dirname, '../../src/engine/conductor.ts'), 'utf-8');

    // Verify scoping: per-conductor handler should only be installed when NOT daemon mode
    // Look for the mode check guarding the per-conductor SIGTERM handler
    expect(src).toContain('!this.daemon');
    expect(src).toContain("process.on('SIGTERM'");
  });

  it('daemon-cli tracks conductor-level AbortController references for process-level handler', () => {
    // The daemon-cli process-level handler must be able to abort all in-flight
    // rate-limit waits across N concurrent conductors. This requires tracking
    // AbortControllers at the daemon process level (not per-conductor).
    const src = readFileSync(join(__dirname, '../../src/daemon-cli.ts'), 'utf-8');

    // Daemon must have a mechanism to collect AbortSignals/Controllers from conductors
    // so the process-level handler can abort them all on SIGTERM
    expect(src).toContain('allWaitSignals');
  });

  it('per-conductor handler installs only in interactive mode', async () => {
    // When daemon=false (interactive), per-conductor handler should be installed.
    // When daemon=true, per-conductor handler should be skipped (process-level handles it).
    // This guards against N redundant handlers in daemon mode.

    const dir = await mkdtemp(join(tmpdir(), 'conductor-interactive-test-'));

    try {
      await mkdir(join(dir, '.pipeline'), { recursive: true });

      // Verify the guard condition exists in source
      const src = readFileSync(join(__dirname, '../../src/engine/conductor.ts'), 'utf-8');

      // The handler should be guarded by: if (!this.daemon)
      expect(src).toContain('if (!this.daemon)');
      expect(src).toMatch(/if\s*\(\s*!this\.daemon\s*\)\s*\{[\s\S]*?process\.on\('SIGTERM'/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Task 21 (adr-2026-07-03-gate-writeback-daemon-tick): the daemon tick must
  // also announce every owner-gated spec on its implementation PR (Task 17-19)
  // and its originating Source-Ref issue (Task 20) — not just snapshot the
  // gated list. Static wiring check mirroring the Task 12 guard above: real
  // end-to-end coverage of the underlying `gh` calls already lives in
  // gate-writeback.test.ts / owner-gate-pr-writeback.acceptance.test.ts /
  // owner-gate-issue-writeback.acceptance.test.ts — this only pins the
  // single call site in daemon-cli.ts so a future refactor can't silently
  // drop the wiring.
  // ───────────────────────────────────────────────────────────────────────────
  it('daemon-cli.ts wires announceGatedPr and announceGatedIssue exactly once each, imported from gate-writeback.js', () => {
    const src = readFileSync(join(__dirname, '../../src/daemon-cli.ts'), 'utf-8');
    expect(src).toContain("import { announceGatedPr, announceGatedIssue } from './engine/gate-writeback.js';");
    expect(src.match(/announceGatedPr\(/g) ?? []).toHaveLength(1);
    expect(src.match(/announceGatedIssue\(/g) ?? []).toHaveLength(1);
  });

  it('the gated write-back announcer skips specs cleanly when no PR/state exists on disk (never throws, never calls gh)', async () => {
    const { announceGatedPr, announceGatedIssue } = await import('../../src/engine/gate-writeback.js');
    const logs: string[] = [];
    const entry = {
      kind: 'spec' as const,
      slug: 'never-built-slug',
      reason: 'other-owner' as const,
      otherOwner: 'alice',
      remedy: 'declare an owner',
    };
    // No prUrl (never dispatched) and no sourceRef (hand-authored spec) — both
    // orchestrator calls must no-op without ever invoking `gh`.
    await expect(
      announceGatedPr(entry, undefined as unknown as string, { cwd: '/repo', log: (m) => logs.push(m) }),
    ).resolves.toBeUndefined();
    await expect(
      announceGatedIssue(entry, undefined, { cwd: '/repo', log: (m) => logs.push(m) }),
    ).resolves.toBeUndefined();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Task 15 (wire-episode-daemon-cli): daemon-cli must construct and wire the
  // RateLimitEpisode into both the Conductor (for wait coordination) and the
  // runDaemon deps (for dispatch gating). Static wiring check to catch a
  // future refactor that silently drops the episode construction or wiring.
  // ───────────────────────────────────────────────────────────────────────────
  it('daemon-cli.ts wires RateLimitEpisode: imports create, constructs one episode, passes to Conductor and runDaemon', () => {
    const src = [
      readFileSync(join(__dirname, '../../src/daemon-cli.ts'), 'utf-8'),
      readFileSync(join(__dirname, '../../src/engine/daemon-feature-lifecycle.ts'), 'utf-8'),
    ].join('\n');
    // Verify import
    expect(src).toContain("import { create as createRateLimitEpisode } from './engine/rate-limit-episode.js';");
    // Verify construction
    expect(src).toContain('const rateLimitEpisode = createRateLimitEpisode();');
    // Verify wiring to Conductor
    expect(src).toContain('rateLimitEpisode,');
    expect(src).toMatch(/new Conductor\({[\s\S]*?rateLimitEpisode,/);
    // Verify wiring to the daemon executor deps (the injectable production
    // seam defaults to runDaemon).
    expect(src).toMatch(/await dispatchDaemon\(\s*\{[\s\S]*?rateLimitEpisode,/);
  });

  it('persists each CLI-created provider scratch cleanup decision to its feature ledger', async () => {
    const worktreeBase = join(root, '.worktrees');
    const feature = join(worktreeBase, 'provider-scratch');
    await mkdir(feature, { recursive: true });
    const deadHome = await acquireScratchHome({
      worktreeRoot: feature,
      repository: 'owner/repo',
      featureSlug: 'provider-scratch',
      runId: 'R',
      attempt: 1,
      provider: 'codex',
      ownerPid: 99999999,
    });
    const liveHome = await acquireScratchHome({
      worktreeRoot: feature,
      repository: 'owner/repo',
      featureSlug: 'provider-scratch',
      runId: 'R',
      attempt: 2,
      provider: 'claude',
      ownerPid: process.pid,
    });
    const failedHome = await acquireScratchHome({
      worktreeRoot: feature,
      repository: 'owner/repo',
      featureSlug: 'provider-scratch',
      runId: 'F',
      attempt: 3,
      provider: 'codex',
      ownerPid: 99999998,
    });
    const failedRun = join(feature, '.daemon', 'scratch', 'F');
    await chmod(failedRun, 0o555);
    const daemonModule = await import('../../src/engine/daemon.js');
    const runDaemonSpy = vi.spyOn(daemonModule, 'runDaemon').mockImplementation(async (deps) => {
      await deps.sweepProviderScratch?.();
      return { processed: [], stoppedReason: 'backlog_drained' };
    });
    try {
      await runDaemonMode({
        projectRoot: root,
        concurrency: 1,
        baseBranch: 'main',
        ensureFresh: async () => {},
        providerDiscoveryRunner,
        probeGhVersion: supportedGhVersion,
        runHaltClassMigration: async () => worktreeBase,
        workSource: { discover: async () => [] },
        watch: false,
      });

      expect(runDaemonSpy).toHaveBeenCalledOnce();
      await expect(access(deadHome)).rejects.toThrow();
      await expect(access(liveHome)).resolves.toBeUndefined();
      await expect(access(failedHome)).resolves.toBeUndefined();
      const ledger = (await readFile(join(feature, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      const cleanupEvents = ledger.map((event) => ({
        type: event.type,
        repository: event.repository,
        featureSlug: event.featureSlug,
        runId: event.runId,
        attempt: event.attempt,
        path: event.path,
        reason: event.reason,
      }));
      expect(cleanupEvents).toHaveLength(3);
      expect(cleanupEvents).toEqual(
        expect.arrayContaining([
          {
            type: 'scratch_cleanup_reclaimed',
            repository: 'owner/repo',
            featureSlug: 'provider-scratch',
            runId: 'R',
            attempt: 1,
            path: deadHome,
            reason: 'dead-owner',
          },
          {
            type: 'scratch_cleanup_retained',
            repository: 'owner/repo',
            featureSlug: 'provider-scratch',
            runId: 'R',
            attempt: 2,
            path: liveHome,
            reason: 'live-owner',
          },
          {
            type: 'scratch_cleanup_failed',
            repository: 'owner/repo',
            featureSlug: 'provider-scratch',
            runId: 'F',
            attempt: 3,
            path: failedHome,
            reason: expect.any(String),
          },
        ]),
      );
    } finally {
      await chmod(failedRun, 0o755);
      vi.restoreAllMocks();
    }
  });

  it('releases the lock then exits after the daemon consumes a queued restart marker', async () => {
    const events: string[] = [];
    const started: string[] = [];
    await prepareChildDispatchProject(['first', 'second', 'later']);
    // Keep injected child worktrees out of the daemon's real worktree base.
    // This case owns supervisor draining, not the concurrent recovery sweep
    // that inventories root/.worktrees and briefly serializes marker writes.
    const childWorktreeBase = await mkdtemp(join(tmpdir(), 'daemon-cli-restart-children-'));
    const childWorktrees = new Map(['first', 'second', 'later'].map((slug) => [slug, join(childWorktreeBase, slug)]));
    const store = await useTempEngineStore();
    await mkdir(join(root, '.ai-conductor'), { recursive: true });
    await writeFile(
      join(root, '.ai-conductor', 'config.yml'),
      'daemon_concurrency: 2\nharness_self_host:\n  build_auth:\n    mode: api-key\n',
    );
    let releaseWorkers: (() => void) | undefined;
    const workersReleased = new Promise<void>((resolve) => {
      releaseWorkers = resolve;
    });
    let observeDrainStatus!: () => void;
    const drainStatusObserved = new Promise<void>((resolve) => {
      observeDrainStatus = resolve;
    });
    // Keep the daemon promise under test control.  If the drain-set assertion
    // fails, the workers must still be released and the daemon awaited; leaving
    // them blocked turns a useful assertion failure into Vitest's 20-second
    // timeout and leaks work into later files.
    const daemon = runDaemonMode({
      projectRoot: root,
      engineRoot: store.engineRoot,
      concurrency: 2,
      idlePollSeconds: 0,
      baseBranch: 'main',
      ensureFresh: async () => {},
      providerDiscoveryRunner,
      probeGhVersion: supportedGhVersion,
      runHaltClassMigration: async () => join(root, '.worktrees'),
      workSource: {
        discover: async () => [{ slug: 'first' }, { slug: 'second' }, { slug: 'later' }],
      },
      watch: false,
      executorFork: createInMemoryExecutorFork({
        projectRoot: root,
        // Restart draining is a supervisor concern. Supply the child worktree
        // seam so this test does not also exercise real worktree preparation,
        // whose marker-maintenance work continues independently of the
        // supervisor outcome and races this fixture's root cleanup.
        createWorktree: async (order) => {
          const path = childWorktrees.get(order.slug);
          if (path === undefined) throw new Error(`unexpected child ${order.slug}`);
          await mkdir(path, { recursive: true });
          return { path };
        },
        // This fixture only observes supervisor drain behavior. Capturing
        // child console output locally keeps the in-memory process double
        // from intercepting supervisor console lines while both run.
        consoleSinks: new Map(),
        run: async ({ order }) => {
          started.push(order.slug);
          if (started.length === 2) {
            await writeRestartPending(root, { blockingSlug: 'first' });
            await vi.waitFor(async () => {
              await expect(readRestartPending(root)).resolves.toMatchObject({
                drainSlugs: ['first', 'second'],
              });
            });
            const status = await computeStatusRow(
              {
                schemaVersion: 1,
                name: 'repo',
                path: root,
                status: 'registered',
                registeredAt: '2026-08-30T00:00:00.000Z',
              },
              () => true,
              async () => false,
            );
            events.push(`status:${status.restartPending?.drainSlugs?.join(',')}`);
            observeDrainStatus();
            releaseWorkers?.();
          }
          await workersReleased;
          return { slug: order.slug, status: 'done' };
        },
      }),
      exitProcess: () => {
        events.push(existsSync(join(root, RESTART_MARKER)) ? 'marker-present' : 'marker-consumed');
        events.push(existsSync(getPidfilePath(root)) ? 'lock-held' : 'lock-released');
        events.push('exited');
      },
    });

    try {
      await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 1_000 });
      await drainStatusObserved;
      await daemon;
      const durableDrainLines = (await readFile(join(root, '.daemon', 'daemon.log'), 'utf8'))
        .split('\n')
        .filter((line) => line.includes('drain started: restart-pending'));
      expect(durableDrainLines).toEqual([
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[^ ]+ \[daemon\] drain started: restart-pending$/),
      ]);
      expect({ started, events }).toEqual({
        started: ['first', 'second'],
        events: ['status:first,second', 'marker-consumed', 'lock-released', 'exited'],
      });
    } finally {
      releaseWorkers?.();
      await daemon;
      await store.teardown();
      await rm(childWorktreeBase, { recursive: true, force: true });
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Task 3 (#561, daemon-releases-the-lock-only-after-draining-in-fl): SIGTERM
// must drain (via runDaemon's shouldStop) before the lock is released, with a
// bounded force-release if the drain never completes.
// ─────────────────────────────────────────────────────────────────────────────

describe('Task 3: SIGTERM drains then releases lock; bounded force-release', () => {
  it('daemonSigtermHandler body does not call process.exit directly and calls teardown.requestStop', () => {
    const src = readFileSync(join(__dirname, '../../src/daemon-cli.ts'), 'utf-8');

    const handlerMatch = src.match(/const daemonSigtermHandler = async \(\) => \{([\s\S]*?)\n  \};/);
    expect(handlerMatch).not.toBeNull();
    const handlerBody = handlerMatch![1];

    // The handler must no longer force-exit the process directly — that now
    // happens only via the bounded teardown's onForceRelease callback.
    expect(handlerBody).not.toContain('process.exit');
    // The handler must request the drain-then-release teardown instead.
    expect(handlerBody).toContain('teardown.requestStop()');
  });

  it('fans SIGTERM out to child executors before beginning the daemon lock drain', () => {
    const src = readFileSync(join(__dirname, '../../src/daemon-cli.ts'), 'utf-8');
    const handlerMatch = src.match(/const daemonSigtermHandler = async \(\) => \{([\s\S]*?)\n  \};/);
    expect(handlerMatch).not.toBeNull();
    const handlerBody = handlerMatch![1];

    // stopAll resolves only after its scaled grace window and SIGKILL fallback,
    // so awaiting it before requestStop keeps the lock-release path behind
    // child teardown.
    expect(handlerBody).toContain('await stopChildExecutors?.()');
    expect(handlerBody.indexOf('await stopChildExecutors?.()')).toBeLessThan(
      handlerBody.indexOf('teardown.requestStop()'),
    );
  });

  it('runDaemon is invoked with a shouldStop dep wired to the teardown controller', () => {
    const src = readFileSync(join(__dirname, '../../src/daemon-cli.ts'), 'utf-8');

    expect(src).toMatch(/await dispatchDaemon\(\s*\{[\s\S]*?shouldStop:\s*\(\)\s*=>\s*teardown\.shouldStop\(\),/);
  });

  it('force-release logs its marker and releases the lock before non-zero exit', () => {
    const src = readFileSync(join(__dirname, '../../src/daemon-cli.ts'), 'utf-8');
    const releaseBackstopStart = src.indexOf('const releaseBackstop = (): void => {');
    const releaseBackstopEnd = src.indexOf('\n  };', releaseBackstopStart);
    const daemonTeardownStart = src.indexOf('const teardown = createScaledDaemonTeardown({');
    const forceReleaseStart = src.indexOf('onForceRelease: () => {', daemonTeardownStart);
    const forceReleaseEnd = src.indexOf('\n    },', forceReleaseStart);

    expect(releaseBackstopStart).toBeGreaterThanOrEqual(0);
    expect(releaseBackstopEnd).toBeGreaterThan(releaseBackstopStart);
    expect(daemonTeardownStart).toBeGreaterThanOrEqual(0);
    expect(forceReleaseStart).toBeGreaterThanOrEqual(0);
    expect(forceReleaseEnd).toBeGreaterThan(forceReleaseStart);

    const releaseBackstopBody = src.slice(releaseBackstopStart, releaseBackstopEnd);
    const forceReleaseBody = src.slice(forceReleaseStart, forceReleaseEnd);
    expect(releaseBackstopBody).toContain('lock.releaseSync()');
    expect(forceReleaseBody).toContain('[daemon] teardown force-release:');
    expect(forceReleaseBody.indexOf('releaseBackstop()')).toBeLessThan(forceReleaseBody.indexOf('exitProcess(1)'));
  });

  it('drains two child executors after SIGTERM before releasing the lock and exiting once', async () => {
    const started: string[] = [];
    const settledOnAbort: string[] = [];
    const exits: Array<{ code: number; lockPresent: boolean }> = [];
    await prepareChildDispatchProject(['first', 'second']);
    // This case owns signal-driven child shutdown, not worktree preparation.
    // Keep child worktrees outside the daemon's maintenance root so its
    // best-effort recovery sweeps cannot race this fixture's root cleanup.
    const childWorktreeBase = await mkdtemp(join(tmpdir(), 'daemon-cli-sigterm-children-'));
    const childWorktrees = new Map(['first', 'second'].map((slug) => [slug, join(childWorktreeBase, slug)]));
    const store = await useTempEngineStore();
    let discoveryPass = 0;
    let daemon: ReturnType<typeof runDaemonMode> | undefined;

    try {
      await mkdir(join(root, '.ai-conductor'), { recursive: true });
      await writeFile(
        join(root, '.ai-conductor', 'config.yml'),
        'daemon_concurrency: 2\nteardown_timeout_seconds: 0.001\nharness_self_host:\n  build_auth:\n    mode: api-key\n',
      );

      daemon = runDaemonMode({
        projectRoot: root,
        engineRoot: store.engineRoot,
        concurrency: 2,
        continuous: true,
        idlePollSeconds: 0.01,
        baseBranch: 'main',
        ensureFresh: async () => {},
        providerDiscoveryRunner,
        probeGhVersion: supportedGhVersion,
        runHaltClassMigration: async () => join(root, '.worktrees'),
        // Keep the daemon at an idle boundary until SIGTERM's child-first
        // shutdown finishes; a one-shot fixture can otherwise refill during
        // stopAll's grace wait, before the handler arms the drain flag.
        workSource: {
          discover: async () => (discoveryPass++ < 2 ? [{ slug: 'first' }, { slug: 'second' }] : []),
        },
        watch: false,
        executorFork: createInMemoryExecutorFork({
          projectRoot: root,
          createWorktree: async (order) => {
            const path = childWorktrees.get(order.slug);
            if (path === undefined) throw new Error(`unexpected child ${order.slug}`);
            await mkdir(path, { recursive: true });
            return { path };
          },
          run: async ({ order, signal }) => {
            started.push(order.slug);
            await new Promise<void>((resolve) => {
              signal.addEventListener(
                'abort',
                () => {
                  settledOnAbort.push(order.slug);
                  resolve();
                },
                { once: true },
              );
            });
            return { slug: order.slug, status: 'parked', reason: 'supervisor shutdown' };
          },
        }),
        exitProcess: (code) => {
          exits.push({ code, lockPresent: existsSync(getPidfilePath(root)) });
        },
      });

      await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 1_000 });
      process.emit('SIGTERM');
      await daemon;

      expect(settledOnAbort).toHaveLength(2);
      expect(new Set(settledOnAbort)).toEqual(new Set(['first', 'second']));
      expect(exits).toEqual([{ code: 0, lockPresent: false }]);
      await expect(readFile(join(root, '.daemon', 'daemon.log'), 'utf8')).resolves.not.toContain(
        'teardown force-release',
      );
    } finally {
      await daemon;
      await store.teardown();
      await rm(childWorktreeBase, { recursive: true, force: true });
    }
  });

  it('normal-completion path cancels the teardown controller before/around releasing the lock', () => {
    const src = readFileSync(join(__dirname, '../../src/daemon-cli.ts'), 'utf-8');

    expect(src).toMatch(/teardown\.cancel\(\);[\s\S]*?await lock\.release\(\);/);
  });
});
