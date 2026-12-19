/**
 * Covers: task:2, task:6
 *
 * Wiring tests for the gated rebase-conflict resolution sub-loop in the
 * conductor's engine-native `rebase` step (Tasks 3, 10–13 of the
 * rebase-resolution-skill plan).
 *
 * These tests exercise the full Conductor path with:
 *   - daemon: true  (only daemon branches invoke the real git rebase)
 *   - an ISOLATED throwaway git repo  (NEVER the live checkout)
 *   - a fake StepRunner that provides resolveRebaseConflict
 *
 * NO vi.mock('execa') — real git is intentional here. The conductor's git
 * calls in runRebaseStep route through makeGitRunner(projectRoot); all other
 * steps use the fake runner.run() and never touch git.
 *
 * Loop contract exercised:
 *   1. daemon conflict → resolver resolves it  → no HALT, succeeded event
 *   2. cap=0           → resolver never called → HALT written (FR-7)
 *   3. resolver throws → degrades to HALT
 *   4. rebase_resolution_attempt event carries {index, cap}
 */

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { execFile as execFileCb } from 'node:child_process';
import { mkdtemp, rm, writeFile, access, readFile, mkdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

import { Conductor } from '../../src/engine/conductor.js';
import type { StepRunner, StepRunResult } from '../../src/engine/conductor.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { EventPersister } from '../../src/engine/event-persister.js';
import { resumeRebaseFirst, REKICK_SENTINEL } from '../../src/engine/daemon-rekick.js';
import { readState, writeState } from '../../src/engine/state.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import { writeVerdict } from '../../src/engine/gate-verdicts.js';
import type { ConductState } from '../../src/types/index.js';
import type { RebaseResolver, ResolutionContext, ResolutionAttempt, RebaseOutcome } from '../../src/engine/rebase.js';
import { initTestRepo } from '../fixtures/git-repo.js';
import { createProtectedArtifactSeal } from '../../src/engine/protected-artifact-seal.js';
import { seedCleanFeatureSimplifyRecord } from '../fixtures/feature-simplify-record.js';

const execFile = promisify(execFileCb);

// ── Fixture helpers ───────────────────────────────────────────────────────────

/**
 * Seed state with every step BEFORE 'rebase' marked done/skipped so the
 * conductor can start at `fromStep: 'rebase'` without failing gate checks.
 * Every prerequisite before rebase is complete.
 */
async function seedPreRebaseState(statePath: string): Promise<void> {
  const state: ConductState = {};
  for (const s of ALL_STEPS) {
    if (s.name === 'rebase') break;
    (state as Record<string, unknown>)[s.name] = 'done';
  }
  (state as Record<string, unknown>).finish = 'done';
  await writeState(statePath, state);
}

/**
 * Build a throwaway repo where `feat` branch and `main` conflict on `a.ts`.
 * After setup HEAD is on `feat` — the conductor will rebase it onto `main`.
 */
async function buildConflictRepo(): Promise<{
  repo: string;
  g: (args: string[]) => ReturnType<typeof execFile>;
  gc: (args: string[]) => ReturnType<typeof execFile>;
}> {
  const repo = await mkdtemp(join(tmpdir(), 'rebase-wiring-'));
  const g = (args: string[]) => execFile('git', args, { cwd: repo });
  const gc = (args: string[]) => execFile('git', ['-c', 'core.editor=true', ...args], { cwd: repo });

  await initTestRepo(repo);
  await writeFile(join(repo, 'a.ts'), 'base\n');
  await g(['add', '.']);
  await g(['commit', '-q', '-m', 'init']);

  await g(['checkout', '-q', '-b', 'feat']);
  await writeFile(join(repo, 'a.ts'), 'feature\n');
  await g(['commit', '-q', '-am', 'feat: change a']);

  await g(['checkout', '-q', 'main']);
  await writeFile(join(repo, 'a.ts'), 'mainchange\n');
  await g(['commit', '-q', '-am', 'main: change a']);

  // HEAD on feat — conflict guaranteed when conductor rebases onto main
  await g(['checkout', '-q', 'feat']);

  return { repo, g, gc };
}

async function buildUntrackedCollisionRepo(): Promise<{
  repo: string;
  g: (args: string[]) => ReturnType<typeof execFile>;
}> {
  const repo = await mkdtemp(join(tmpdir(), 'rebase-wiring-collision-'));
  const g = (args: string[]) => execFile('git', args, { cwd: repo });
  await initTestRepo(repo);
  await writeFile(join(repo, 'a.ts'), 'initial\n');
  await g(['add', '.']);
  await g(['commit', '-q', '-m', 'initial']);
  await g(['checkout', '-q', '-b', 'feat']);
  await writeFile(join(repo, 'a.ts'), 'feature\n');
  await g(['commit', '-q', '-am', 'feature change']);
  await g(['checkout', '-q', 'main']);
  await writeFile(join(repo, 'generated.txt'), 'base generated\n');
  await g(['add', 'generated.txt']);
  await g(['commit', '-q', '-m', 'base generated']);
  await writeFile(join(repo, 'a.ts'), 'base\n');
  await g(['commit', '-q', '-am', 'base conflict']);
  await g(['checkout', '-q', 'feat']);
  await writeFile(join(repo, 'generated.txt'), 'untracked generated\n');
  return { repo, g };
}

/** A clean replay whose autostash restoration leaves an unmerged saved file. */
async function buildRestorationFailureRepo(): Promise<{
  repo: string;
  g: (args: string[]) => ReturnType<typeof execFile>;
}> {
  const repo = await mkdtemp(join(tmpdir(), 'rebase-wiring-restoration-'));
  const g = (args: string[]) => execFile('git', args, { cwd: repo });
  await initTestRepo(repo);
  await writeFile(join(repo, 'a.ts'), 'base\n');
  await writeFile(join(repo, 'saved.ts'), 'base saved work\n');
  await g(['add', '.']);
  await g(['commit', '-q', '-m', 'init']);
  await g(['checkout', '-q', '-b', 'feat']);
  await writeFile(join(repo, 'a.ts'), 'feature\n');
  await g(['commit', '-q', '-am', 'feat: change a']);
  await g(['checkout', '-q', 'main']);
  await writeFile(join(repo, 'saved.ts'), 'upstream saved work\n');
  await g(['commit', '-q', '-am', 'main: change saved work']);
  await g(['checkout', '-q', 'feat']);
  await writeFile(join(repo, 'saved.ts'), 'local dirty work\n');
  return { repo, g };
}

// ── Wiring tests ──────────────────────────────────────────────────────────────

it('daemon rebase resolver carries the selected provider model policy', async () => {
  const source = await readFile(new URL('../../src/daemon-cli.ts', import.meta.url), 'utf8');
  const marker = source.indexOf('featureDesc: `rebase-resolution-${entry.slug}`');
  const constructorStart = source.lastIndexOf('new DefaultStepRunner(', marker);
  const constructorEnd = source.indexOf('});', marker);

  expect(source.slice(constructorStart, constructorEnd)).toContain('modelPolicy');
});

const flattenRefusal: Extract<RebaseOutcome, { kind: 'flatten_refused' }> = {
  kind: 'flatten_refused',
  mergeSha: 'a'.repeat(40),
  parents: ['b'.repeat(40), 'c'.repeat(40)],
  flattenedSha: 'd'.repeat(40),
  conflicts: ['src/conflicted.ts'],
  reason: 'flattened merge aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa tree mismatch',
  recipe:
    'park the feature, then run git -C <worktree> rebase -i --rebase-merges main; at the merge stop, re-apply git diff <first-parent> <merge>; run git rebase --continue; then clear .pipeline/HALT and .pipeline/HALT.class before re-queueing',
};

describe('flatten_refused callers', () => {
  let repo: string;
  let statePath: string;
  let events: ConductorEventEmitter;
  let persister: EventPersister;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-flatten-refusal-'));
    await initTestRepo(repo);
    const git = (args: string[]) => execFile('git', args, { cwd: repo });
    await writeFile(join(repo, 'README.md'), 'fixture\n');
    await git(['add', 'README.md']);
    await git(['commit', '-q', '-m', 'fixture baseline']);
    statePath = join(repo, 'conduct-state.json');
    events = new ConductorEventEmitter();
    persister = new EventPersister(join(repo, '.pipeline', 'events.jsonl'), events);
    persister.start();
    await seedPreRebaseState(statePath);
    const baselineCommit = (await git(['rev-parse', 'HEAD'])).stdout.toString().trim();
    await createProtectedArtifactSeal({ projectRoot: repo, baselineCommit });
  });

  afterEach(async () => {
    persister.stop();
    await rm(repo, { recursive: true, force: true });
  });

  async function assertRefusalBoundary(resolver: ReturnType<typeof vi.fn>, push: Mock<StepRunner['run']>) {
    const halt = await readFile(join(repo, '.pipeline', 'HALT'), 'utf8');
    const eventsJsonl = await readFile(join(repo, '.pipeline', 'events.jsonl'), 'utf8');
    expect(resolver).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(halt).toContain(flattenRefusal.reason);
    expect(halt).toContain('rebase -i --rebase-merges main');
    expect(halt).not.toContain('reset --hard');
    expect(halt).not.toContain('checkout --');
    expect(halt).not.toContain('No git rebase is in progress');
    expect(eventsJsonl).toContain('"type":"rebase_conflict_halt"');
    expect(eventsJsonl).toContain('"mergeAudit"');
  }

  async function assertFinishIsBlocked(push: Mock<StepRunner['run']>, sealPath: string, beforeSeal: string) {
    await new Conductor({
      stateFilePath: statePath,
      stepRunner: { run: push },
      events,
      projectRoot: repo,
      daemon: true,
      mode: 'auto',
      fromStep: 'finish',
    }).run();
    expect(push).not.toHaveBeenCalled();
    await expect(readFile(sealPath, 'utf8')).resolves.toBe(beforeSeal);
  }

  it('runRebaseStep halts a flattened refusal without entering resolution or finish', async () => {
    const resolver = vi.fn();
    const push = vi.fn<StepRunner['run']>();
    const sealPath = join(repo, '.pipeline', 'protected-artifact-seal.json');
    const beforeSeal = await readFile(sealPath, 'utf8');
    const conductor = new Conductor({
      stateFilePath: statePath,
      stepRunner: { run: push, resolveRebaseConflict: resolver },
      events,
      projectRoot: repo,
      daemon: true,
      mode: 'auto',
      fromStep: 'rebase',
      performRebase: vi.fn().mockResolvedValue(flattenRefusal),
    });

    await conductor.run();

    await assertRefusalBoundary(resolver, push);
    await assertFinishIsBlocked(push, sealPath, beforeSeal);
  });

  it('resumeRebaseFirst halts a flattened refusal without entering resolution or finish', async () => {
    const resolver = vi.fn();
    const push = vi.fn<StepRunner['run']>();
    const sealPath = join(repo, '.pipeline', 'protected-artifact-seal.json');
    const beforeSeal = await readFile(sealPath, 'utf8');
    await mkdir(join(repo, '.pipeline'), { recursive: true });
    await writeFile(join(repo, REKICK_SENTINEL), 'rekick\n');

    await expect(
      resumeRebaseFirst({
        worktreePath: repo,
        localBase: 'main',
        events,
        ranManualTest: false,
        resolveAttempts: 3,
        resolveConflict: resolver,
        performRebase: vi.fn().mockResolvedValue(flattenRefusal),
      }),
    ).resolves.toBe('halted');

    await assertRefusalBoundary(resolver, push);
    await expect(readFile(sealPath, 'utf8')).resolves.toBe(beforeSeal);
  });
});

describe('runRebaseStep wiring — gated resolution sub-loop (daemon:true, real git)', () => {
  let repo: string;
  let g: (args: string[]) => ReturnType<typeof execFile>;
  let gc: (args: string[]) => ReturnType<typeof execFile>;
  let statePath: string;
  let events: ConductorEventEmitter;

  beforeEach(async () => {
    ({ repo, g, gc } = await buildConflictRepo());
    statePath = join(repo, 'conduct-state.json');
    events = new ConductorEventEmitter();
    await seedPreRebaseState(statePath);
    const baselineCommit = (await g(['rev-parse', 'HEAD'])).stdout.toString().trim();
    await createProtectedArtifactSeal({ projectRoot: repo, baselineCommit });
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  // ── Test 1 ───────────────────────────────────────────────────────────────

  it('resolver resolves conflict → completed-BUILD evidence recovery HALTs when no evidence exists', async () => {
    let resolverCalled = false;
    let succeededEmitted = false;

    events.on('rebase_resolution_succeeded', (e) => {
      if (e.type === 'rebase_resolution_succeeded') succeededEmitted = true;
    });

    const runner: StepRunner = {
      run: vi.fn().mockResolvedValue({ success: true } satisfies StepRunResult),
      resolveRebaseConflict: async (ctx: ResolutionContext): Promise<ResolutionAttempt> => {
        resolverCalled = true;
        // Resolve the conflict: write merged content, stage, and continue
        await writeFile(join(ctx.projectRoot, 'a.ts'), 'merged\n');
        await g(['add', 'a.ts']);
        await gc(['rebase', '--continue']);
        return { resolved: true };
      },
    };

    const conductor = new Conductor({
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      projectRoot: repo,
      daemon: true,
      mode: 'auto',
      fromStep: 'rebase',
    });

    await conductor.run();

    // Resolver was called exactly once
    expect(resolverCalled).toBe(true);

    // Conflict resolution succeeded, but the fixture intentionally has no
    // completed BUILD evidence. A completed file-changing rebase must stop
    // for recovery instead of blindly reopening the completed task list.
    const haltExists = await access(join(repo, '.pipeline/HALT')).then(
      () => true,
      () => false,
    );
    expect(haltExists).toBe(true);
    await expect(readFile(join(repo, '.pipeline/HALT'), 'utf8')).resolves.toContain(
      'completed BUILD evidence is unavailable after rebase',
    );

    // rebase_resolution_succeeded event was emitted
    expect(succeededEmitted).toBe(true);
  });

  // ── Test 2 ───────────────────────────────────────────────────────────────

  it('cap=0 → resolveRebaseConflict never called, HALT written (FR-7: unchanged behavior)', async () => {
    let resolverCalled = false;

    const runner: StepRunner = {
      run: vi.fn().mockResolvedValue({ success: true } satisfies StepRunResult),
      resolveRebaseConflict: async (): Promise<ResolutionAttempt> => {
        resolverCalled = true;
        return { resolved: true };
      },
    };

    const conductor = new Conductor({
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      projectRoot: repo,
      daemon: true,
      mode: 'auto',
      fromStep: 'rebase',
      config: { rebase_resolution_attempts: 0 },
    });
    await writeVerdict(repo, 'rebase', {
      satisfied: false,
      reason: 'routed leaf return requires fresh whole-feature validation for child 3',
      checkedAt: 1,
    });

    await conductor.run();

    // Resolver NEVER called — cap of 0 disables auto-resolution
    expect(resolverCalled).toBe(false);

    // HALT file written (same as pre-resolution behavior)
    const haltExists = await access(join(repo, '.pipeline/HALT')).then(
      () => true,
      () => false,
    );
    expect(haltExists).toBe(true);
    const halt = await readFile(join(repo, '.pipeline/HALT'), 'utf8');
    expect(halt).toContain('rebase conflict — parked for human resolution');
    expect(halt).not.toContain('was not refreshed');
  });

  it('finish-time collision retry preserves the paused-rebase recovery note', async () => {
    const collision = await buildUntrackedCollisionRepo();
    const collisionState = join(collision.repo, 'conduct-state.json');
    await seedPreRebaseState(collisionState);
    const baselineCommit = (await collision.g(['rev-parse', 'HEAD'])).stdout.toString().trim();
    await createProtectedArtifactSeal({ projectRoot: collision.repo, baselineCommit });
    const hook = join(collision.repo, '.git/hooks/pre-rebase');
    await writeFile(
      hook,
      `#!/bin/sh\nprintf '%s\\n' 'error: The following untracked working tree files would be overwritten by checkout:' >&2\nprintf '\\tgenerated.txt\\n' >&2\nprintf '%s\\n' 'Please move or remove them before you switch branches.' >&2\nexit 1\n`,
    );
    await chmod(hook, 0o755);
    const runner: StepRunner = { run: vi.fn().mockResolvedValue({ success: true } satisfies StepRunResult) };
    const conductor = new Conductor({
      stateFilePath: collisionState,
      stepRunner: runner,
      events,
      projectRoot: collision.repo,
      daemon: true,
      mode: 'auto',
      fromStep: 'rebase',
      config: { rebase_resolution_attempts: 0 },
    });
    try {
      await conductor.run();
      const halt = await readFile(join(collision.repo, '.pipeline/HALT'), 'utf8');
      expect(halt).toContain('rebase conflict — parked for human resolution');
      expect(halt).toContain('a.ts');
      expect(halt).toContain('git rebase --continue');
    } finally {
      await rm(collision.repo, { recursive: true, force: true });
    }
  });

  it('finish-time pre-rebase seal refusal bypasses conflict resolution and writes seal recovery', async () => {
    await mkdir(join(repo, '.docs/plans'), { recursive: true });
    await writeFile(join(repo, '.docs/plans/foo.md'), '# Approved amended plan\n');
    await g(['add', '.docs/plans/foo.md']);
    await g(['commit', '-q', '-m', 'decide: approved plan amendment']);

    const resolver = vi.fn().mockResolvedValue({ resolved: true });
    const runner: StepRunner = {
      run: vi.fn().mockResolvedValue({ success: true } satisfies StepRunResult),
      resolveRebaseConflict: resolver,
    };
    const conductor = new Conductor({
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      projectRoot: repo,
      daemon: true,
      mode: 'auto',
    });
    const runRebaseStep = conductor as unknown as {
      runRebaseStep(state: ConductState): Promise<StepRunResult>;
    };

    const result = await runRebaseStep.runRebaseStep(
      await (async () => {
        const state = await readState(statePath);
        if (!state.ok) throw new Error(state.error.message);
        return state.value;
      })(),
    );
    const halt = await readFile(join(repo, '.pipeline/HALT'), 'utf8');

    expect({ result, resolverCalls: resolver.mock.calls.length, halt }).toEqual({
      result: { success: true },
      resolverCalls: 0,
      halt: expect.stringMatching(
        /^protected-artifact seal error[\s\S]*audited reseal[\s\S]*do not run git rebase --continue/m,
      ),
    });
  });

  // ── Test 3 ───────────────────────────────────────────────────────────────

  it('resolver throws → degrades gracefully to HALT (not a crash)', async () => {
    const runner: StepRunner = {
      run: vi.fn().mockResolvedValue({ success: true } satisfies StepRunResult),
      resolveRebaseConflict: async (): Promise<ResolutionAttempt> => {
        throw new Error('Claude session expired during conflict resolution');
      },
    };

    const conductor = new Conductor({
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      projectRoot: repo,
      daemon: true,
      mode: 'auto',
      fromStep: 'rebase',
    });

    // conductor.run() must NOT throw — exceptions in resolveRebaseConflict are
    // caught and converted to resolved:false, which causes a HALT (not a crash).
    await expect(conductor.run()).resolves.not.toThrow();

    // HALT file written
    const haltExists = await access(join(repo, '.pipeline/HALT')).then(
      () => true,
      () => false,
    );
    expect(haltExists).toBe(true);
  });

  it('completed rebase that drops feature content writes completed-rebase recovery at the conductor halt site', async () => {
    const runner: StepRunner = {
      run: vi.fn().mockResolvedValue({ success: true } satisfies StepRunResult),
      resolveRebaseConflict: async (): Promise<ResolutionAttempt> => {
        await gc(['rebase', '--skip']);
        return { resolved: true };
      },
    };
    const conductor = new Conductor({
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      projectRoot: repo,
      daemon: true,
      mode: 'auto',
      fromStep: 'rebase',
    });

    await conductor.run();

    const halt = await readFile(join(repo, '.pipeline/HALT'), 'utf8');
    expect(halt).toContain('Review the completed rebase and restore any missing feature content.');
    expect(halt).not.toContain('git rebase --continue');
  });

  it('keeps an exit-zero autostash restoration halt out of both finish and re-kick resolvers', async () => {
    const resolver = vi.fn<RebaseResolver>();
    const runDriver = async (driver: 'finish' | 'rekick') => {
      const fixture = await buildRestorationFailureRepo();
      const driverEvents = new ConductorEventEmitter();
      const traces: Array<{ type: string; reason?: string }> = [];
      driverEvents.on('rebase_conflict_halt', (event) => {
        traces.push(event);
      });
      driverEvents.on('rebase_resolution_attempt', (event) => {
        traces.push(event);
      });
      driverEvents.on('rebase_resolution_exhausted', (event) => {
        traces.push(event);
      });
      driverEvents.on('rebase_resolution_succeeded', (event) => {
        traces.push(event);
      });
      const laterStep = vi.fn<StepRunner['run']>().mockResolvedValue({ success: true });
      try {
        const fixtureState = join(fixture.repo, 'conduct-state.json');
        await seedPreRebaseState(fixtureState);
        await createProtectedArtifactSeal({
          projectRoot: fixture.repo,
          baselineCommit: (await fixture.g(['rev-parse', 'HEAD'])).stdout.toString().trim(),
        });
        if (driver === 'finish') {
          await new Conductor({
            stateFilePath: fixtureState,
            stepRunner: { run: laterStep, resolveRebaseConflict: resolver },
            events: driverEvents,
            projectRoot: fixture.repo,
            daemon: true,
            mode: 'auto',
            fromStep: 'rebase',
          }).run();
        } else {
          await mkdir(join(fixture.repo, '.pipeline'), { recursive: true });
          await writeFile(join(fixture.repo, REKICK_SENTINEL), 'rekick\n');
          await expect(
            resumeRebaseFirst({
              worktreePath: fixture.repo,
              localBase: 'main',
              events: driverEvents,
              ranManualTest: false,
              resolveAttempts: 3,
              resolveConflict: resolver,
            }),
          ).resolves.toBe('halted');
        }
        const halt = await readFile(join(fixture.repo, '.pipeline/HALT'), 'utf8');
        expect(halt).toContain('affected paths: saved.ts');
        expect(halt).toMatch(/saved autostash: [0-9a-f]{40}/);
        expect(halt).not.toContain('git rebase --continue');
        expect(laterStep).not.toHaveBeenCalled();
        return { halt, traces };
      } finally {
        await rm(fixture.repo, { recursive: true, force: true });
      }
    };

    const [finish, rekick] = await Promise.all([runDriver('finish'), runDriver('rekick')]);
    expect(resolver).not.toHaveBeenCalled();
    for (const { halt, traces } of [finish, rekick]) {
      const conflictEvents = traces.filter((event) => event.type === 'rebase_conflict_halt');
      expect(conflictEvents).toHaveLength(1);
      expect(conflictEvents[0]?.reason).toContain('saved autostash:');
      expect(conflictEvents[0]?.reason).toContain('affected paths: saved.ts');
      expect(traces.filter((event) => event.type !== 'rebase_conflict_halt')).toEqual([]);
      expect(halt).toContain(conflictEvents[0]?.reason ?? 'missing event reason');
    }
  });

  // ── Test 4 ───────────────────────────────────────────────────────────────

  it('rebase_resolution_attempt event emitted with correct {index, cap} on at least one attempt', async () => {
    const attemptEvents: Array<{ index: number; cap: number }> = [];

    events.on('rebase_resolution_attempt', (e) => {
      if (e.type === 'rebase_resolution_attempt') {
        attemptEvents.push({ index: e.index, cap: e.cap });
      }
    });

    const runner: StepRunner = {
      run: vi.fn().mockResolvedValue({ success: true } satisfies StepRunResult),
      resolveRebaseConflict: async (ctx: ResolutionContext): Promise<ResolutionAttempt> => {
        // Resolve the conflict cleanly so the rebase finishes
        await writeFile(join(ctx.projectRoot, 'a.ts'), 'merged\n');
        await g(['add', 'a.ts']);
        await gc(['rebase', '--continue']);
        return { resolved: true };
      },
    };

    const conductor = new Conductor({
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      projectRoot: repo,
      daemon: true,
      mode: 'auto',
      fromStep: 'rebase',
      // Default cap is 3 (DEFAULT_REBASE_RESOLUTION_ATTEMPTS)
    });

    await conductor.run();

    // At least one attempt event was emitted
    expect(attemptEvents.length).toBeGreaterThanOrEqual(1);

    // First attempt: index=1, cap=3 (default)
    expect(attemptEvents[0]).toEqual({ index: 1, cap: 3 });
  });
});

describe('runRebaseStep — completed BUILD with an unverified Done-when nudge (real git)', () => {
  let repo: string;

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('does not halt for missing BUILD evidence when only the unspent Done-when nudge is outstanding', async () => {
    repo = await mkdtemp(join(tmpdir(), 'rebase-done-when-nudge-'));
    const g = (args: string[]) => execFile('git', args, { cwd: repo });
    await initTestRepo(repo);
    await mkdir(join(repo, '.docs/plans'), { recursive: true });
    await writeFile(
      join(repo, '.docs/plans/foo.md'),
      '# Implementation Plan: foo\n\n## Tasks\n\n### Task 1 — Do thing 1\n\nBody.\n',
    );
    await writeFile(join(repo, 'base.ts'), 'base\n');
    await g(['add', '.']);
    await g(['commit', '-q', '-m', 'init']);
    await g(['checkout', '-q', '-b', 'feat']);
    await writeFile(join(repo, 'task-1.ts'), 'export const t1 = 1;\n');
    await g(['add', 'task-1.ts']);
    await g(['commit', '-q', '-m', 'feat: task 1\n\nTask: 1']);
    await g(['checkout', '-q', 'main']);
    await writeFile(join(repo, 'sibling.ts'), 'export const sibling = 3;\n');
    await g(['add', 'sibling.ts']);
    await g(['commit', '-q', '-m', 'sibling merged']);
    await g(['checkout', '-q', 'feat']);

    const statePath = join(repo, 'conduct-state.json');
    await seedPreRebaseState(statePath);
    const state = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>;
    await writeFile(statePath, JSON.stringify({ ...state, feature_desc: 'foo' }, null, 2));
    await mkdir(join(repo, '.pipeline'), { recursive: true });
    await writeFile(
      join(repo, '.pipeline/task-status.json'),
      JSON.stringify(
        {
          plan_ref: '.docs/plans/foo.md',
          tasks: [
            {
              id: '1',
              name: 'Do thing 1',
              status: 'done',
              doneWhen: [
                { source: 'unverified', check: '[test] reviewer writes are refused', reason: 'needs a live provider' },
              ],
            },
          ],
        },
        null,
        2,
      ),
    );
    await seedCleanFeatureSimplifyRecord(repo);
    const baselineCommit = (await g(['rev-parse', 'HEAD'])).stdout.toString().trim();
    await createProtectedArtifactSeal({ projectRoot: repo, baselineCommit });

    const conductor = new Conductor({
      stateFilePath: statePath,
      stepRunner: { run: vi.fn().mockResolvedValue({ success: true } satisfies StepRunResult) },
      events: new ConductorEventEmitter(),
      projectRoot: repo,
      daemon: true,
      mode: 'auto',
      fromStep: 'rebase',
    });
    await conductor.run();

    const halt = await readFile(join(repo, '.pipeline/HALT'), 'utf8').catch(() => '');
    expect(halt).not.toContain('completed BUILD evidence is unavailable after rebase');
    expect((await g(['log', '--format=%s', '-1', 'HEAD~1'])).stdout.toString().trim()).toBe('sibling merged');
  }, 30000);
});
