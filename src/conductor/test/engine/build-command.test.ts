import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';

import {
  claimBuildCommandGuard,
  inspectBuildCommandGuard,
  releaseBuildCommandGuard,
  retainedBuildCommandGuardReason,
} from '../../src/engine/build-command-guard.js';
import { commitUncommittedBuildWork } from '../../src/engine/build-work-commit.js';
import { Conductor } from '../test-conductor.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { initTestRepo } from '../fixtures/git-repo.js';
import { prepareBuildExitFixture, prepareScope } from '../fixtures/build-exit.js';
import { runBuildCommands } from '../../src/engine/build-command.js';
import { loadConfig } from '../../src/engine/config.js';

const roots: string[] = [];
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

async function installCommittedPreCheckScripts(root: string): Promise<void> {
  await mkdir(join(root, 'src', 'conductor'), { recursive: true });
  await writeFile(
    join(root, 'src', 'conductor', 'package.json'),
    JSON.stringify({
      scripts: {
        'format:check': 'node ../../pre-check.mjs format',
        typecheck: 'node ../../pre-check.mjs production-type',
        'typecheck:test': 'node ../../pre-check.mjs test-type',
      },
    }),
  );
  await writeFile(
    join(root, 'pre-check.mjs'),
    "const kind = process.argv[2]; console.log(kind); process.exit(process.env.PRE_CHECK_FAILURES?.split(',').includes(kind) ? 1 : 0);\n",
  );
}

async function guardPath() {
  const root = await mkdtemp(join(tmpdir(), 'build-command-guard-'));
  roots.push(root);
  return join(root, 'git', 'ai-conductor-build-command-guard.json');
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('build command guard', () => {
  // Covers: S1.3, task:3
  it('Preserve skill routing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-routing-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await prepareScope(root);
    const order = join(root, '..', `build-command-routing-${Date.now()}`);
    roots.push(order);
    const events = new ConductorEventEmitter();
    const settled = vi.fn();
    events.on('build_command_settled', settled);
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events,
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      config: { test_suite: { command: 'npm test', pre_check: [{ command: `printf static > ${order}` }] } },
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    await expect(readFile(order, 'utf8')).resolves.toBe('static');
    expect(settled).not.toHaveBeenCalled();
  });

  // Covers: S2.1, S7.1, task:4, task:17
  // Task citations: Execute at both exits; Cache final validation.
  it('Execute at both exits and Cache final validation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-final-validation-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'surface.txt'), 'base\n');
    await execa('git', ['add', 'surface.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
    const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
    await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
    await writeFile(join(root, 'surface.txt'), 'feature\n');
    await execa('git', ['add', 'surface.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'feature'], { cwd: root });
    const order = join(root, '..', `build-command-order-${Date.now()}`);
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events: new ConductorEventEmitter(),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      config: {
        steps: {
          first: { at: 'before_build_pre_check', command: `printf first >> ${order}` },
          second: { at: 'before_build_pre_check', command: `printf second >> ${order}` },
        },
        test_suite: { command: 'npm test', pre_check: [{ command: `printf static >> ${order}` }] },
      },
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    await expect(readFile(order, 'utf8')).resolves.toBe('firstsecondstatic');
  });

  // Covers: S2.1, task:4
  // Task citations: Execute at both exits; no-work confirmation.
  it('runs guarded commands at normal, exhausted, and no-work exits before the static check', async () => {
    const commandSequence = async (route: 'normal' | 'exhausted' | 'no-work') => {
      const root = await mkdtemp(join(tmpdir(), 'build-command-exit-'));
      roots.push(root);
      const { statePath } = await prepareBuildExitFixture(root, route === 'exhausted');
      const order = join(root, '..', `build-command-exit-order-${Date.now()}`);
      roots.push(order);
      const calls: string[] = [];
      const ensure = vi.fn(async () => ({ status: 'REUSED' as const, evidence: {} as never }));
      const runner = {
        run: vi.fn(async (step: string) => {
          calls.push(step);
          if (route === 'exhausted' && step === 'build') {
            const attempt = calls.filter((call) => call === 'build').length;
            const file = `routed-${attempt}.txt`;
            await writeFile(join(root, file), 'unattributed build output\n');
            await execa('git', ['add', file], { cwd: root });
            await execa('git', ['commit', '-m', `unattributed build output ${attempt}`], { cwd: root });
          }
          if (step !== 'build') throw new Error('stop after BUILD exit');
          return { success: true };
        }),
        runInteractive: vi.fn(),
      };
      const conductor = new Conductor({
        projectRoot: root,
        stateFilePath: statePath,
        ...(route === 'no-work' ? {} : { fromStep: 'build' as const }),
        mode: 'auto',
        verifyArtifacts: true,
        events: new ConductorEventEmitter(),
        stepRunner: runner,
        fullSuiteVerifier: {
          ensure,
          inspect: async () => ({ status: 'CURRENT' as const, evidence: {} as never }),
        },
        config: {
          kickback_escalation: { enabled: false },
          steps: {
            first: { at: 'before_build_pre_check', command: `printf first >> ${order}` },
            second: { at: 'before_build_pre_check', command: `printf second >> ${order}` },
          },
          test_suite: { command: 'npm test', pre_check: [{ command: `printf static >> ${order}` }] },
        },
      });
      await conductor.run().catch((error: unknown) => {
        if (!(error instanceof Error) || error.message !== 'stop after BUILD exit') throw error;
      });
      return {
        order: await readFile(order, 'utf8').catch(() => '<missing>'),
        calls,
        ensure,
        root,
      };
    };

    // --from build skips the no-work shortcut and reaches ordinary completion
    // after exactly one BUILD dispatch.
    const normal = await commandSequence('normal');
    expect(normal.calls).toEqual(['build', 'build_review']);
    expect(normal.order).toBe('firstsecondstatic');

    // A BUILD attempt that moves HEAD but cannot resolve its task escapes only
    // after its ordinary retry budget. Its final completion route must execute
    // the same worktree-local sequence before advancing to static validation.
    const exhausted = await commandSequence('exhausted');
    expect(exhausted.calls).toEqual(['build', 'build', 'build', 'build_review']);
    expect(exhausted.order).toBe('firstsecondstatic');

    // With the same completed work and no explicit dispatch, BUILD settles at
    // the no-work confirmation boundary: no model call, suite evidence, or
    // second checkout is needed before the guarded sequence has run.
    const noWork = await commandSequence('no-work');
    expect(noWork.order).toBe('firstsecondstatic');
    expect(noWork.calls).toEqual(['build_review']);
    expect(noWork.ensure).toHaveBeenCalledOnce();
    await expect(readFile(join(noWork.root, '.pipeline', 'task-status.json'), 'utf8')).resolves.toContain('completed');
    await expect(readFile(join(noWork.root, '.pipeline', 'test-suite-evidence.json'), 'utf8')).rejects.toThrow();
    const worktrees = await execa('git', ['worktree', 'list', '--porcelain'], { cwd: noWork.root });
    expect(worktrees.stdout.match(/^worktree /gm)).toHaveLength(1);
  });

  // Covers: S7.2, task:18
  // Task citation: Reject failed validation.
  it('Reject failed validation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-retry-validation-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await prepareScope(root);
    const order = join(root, '..', `build-command-failed-validation-${Date.now()}`);
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events: new ConductorEventEmitter(),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      config: {
        steps: { format: { at: 'before_build_pre_check', command: `printf command >> ${order}` } },
        test_suite: { command: 'npm test', pre_check: [{ command: `printf static >> ${order}; exit 1` }] },
      },
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    await expect(conductor.buildPreCheckMissReason()).resolves.toContain('test_suite pre-check failed');
    await expect(conductor.buildPreCheckMissReason()).resolves.toContain('test_suite pre-check failed');
    await expect(readFile(order, 'utf8')).resolves.toBe('commandstaticcommandstatic');
  });

  // Covers: task:5, S4.1, S4.2
  it('reports every independent configured pre-check failure in command order', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-report-all-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await prepareScope(root);
    await installCommittedPreCheckScripts(root);
    const loaded = await loadConfig(repositoryRoot);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    vi.stubEnv('PRE_CHECK_FAILURES', 'format,production-type,test-type');
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events: new ConductorEventEmitter(),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      config: {
        test_suite: {
          ...loaded.config.test_suite,
        },
      },
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    const miss = await conductor.buildPreCheckMissReason();
    expect(miss).toContain('3 failures');
    expect(miss).toMatch(
      /1\. `npm run format:check --silent -- --build`[\s\S]*2\. `npm run typecheck --silent`[\s\S]*3\. `npm run typecheck:test --silent`/,
    );
  });

  // Covers: task:5, S4.2
  it('reports only the failed test type pre-check entry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-report-third-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await prepareScope(root);
    await installCommittedPreCheckScripts(root);
    const loaded = await loadConfig(repositoryRoot);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    vi.stubEnv('PRE_CHECK_FAILURES', 'test-type');
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events: new ConductorEventEmitter(),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      config: {
        test_suite: {
          ...loaded.config.test_suite,
        },
      },
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    const miss = await conductor.buildPreCheckMissReason();
    expect(miss).toContain('1 failures');
    expect(miss).toContain('3. `npm run typecheck:test --silent`');
    expect(miss).not.toContain('npm run format:check --silent -- --build');
    expect(miss).not.toContain('npm run typecheck --silent`');
  });

  // Covers: S3.1, S3.2, task:6, task:7
  // Task citations: Retry clean failures; Bound command execution.
  it('Retry clean failures and Bound command execution', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-failures-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await prepareScope(root);
    const seen: string[] = [];
    const lines = Array.from({ length: 50 }, (_, index) => String(index)).join('\n');
    const failed = await runBuildCommands({
      projectRoot: root,
      guardPath: join(root, '.git', 'command-guard.json'),
      slug: 'feature',
      entries: [
        { name: 'broken', command: 'broken', timeoutSeconds: 1, commit: false },
        { name: 'later', command: 'later', timeoutSeconds: 1, commit: false },
      ],
      runner: async (command) => {
        seen.push(command);
        throw Object.assign(new Error('failed'), { timedOut: true, stdout: lines, stderr: '' });
      },
    });
    expect(seen).toEqual(['broken']);
    expect(failed).toMatchObject({ kind: 'failed', name: 'broken', reason: 'timeout', retained: false });
    expect(failed?.kind === 'failed' && failed.output.split('\n')).toHaveLength(40);
  });

  // Covers: S2.2, task:4
  it('refuses a dirty start before spawning the configured command', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-dirty-start-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'tracked.txt'), 'base\n');
    await execa('git', ['add', 'tracked.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await prepareScope(root);
    await writeFile(join(root, 'tracked.txt'), 'dirty\n');
    const runner = vi.fn();

    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: join(root, '.git', 'command-guard.json'),
      slug: 'feature',
      entries: [{ name: 'format', command: 'format', timeoutSeconds: 1, commit: true }],
      runner,
    });

    expect(result).toMatchObject({ kind: 'failed', reason: 'feature worktree is not clean before command start' });
    expect(runner).not.toHaveBeenCalled();
  });

  // Covers: S2.1, S2.2, S3.1, S3.2, S7.1, S7.2, S8.1, S8.2
  it('executes entries in order, publishes bounded outcomes, and stops on a clean failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-run-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await prepareScope(root);
    const guard = join(root, '.git', 'command-guard.json');
    const seen: string[] = [];
    const outcomes: string[] = [];
    const runner = async (command: string) => {
      seen.push(command);
      if (command === 'fail') throw Object.assign(new Error('failed'), { exitCode: 1, stdout: '', stderr: 'one\ntwo' });
      return { exitCode: 0 as const, stdout: '', stderr: '' };
    };
    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: guard,
      slug: 'feature',
      entries: [
        { name: 'first', command: 'pass', timeoutSeconds: 1, commit: false },
        { name: 'broken', command: 'fail', timeoutSeconds: 1, commit: false },
        { name: 'later', command: 'later', timeoutSeconds: 1, commit: false },
      ],
      runner,
      emit: async (outcome) => {
        outcomes.push(`${outcome.name}:${outcome.kind}`);
      },
    });
    expect(seen).toEqual(['pass', 'fail']);
    expect(outcomes).toEqual(['first:unchanged', 'broken:failed']);
    expect(result).toMatchObject({
      kind: 'failed',
      name: 'broken',
      reason: 'nonzero_exit',
      retained: false,
      output: 'one\ntwo',
    });
    await expect(inspectBuildCommandGuard(guard)).resolves.toEqual({ kind: 'absent' });
  });

  // Covers: S1.1, task:1
  it('overrides a forged ambient BUILD base for guarded commands without mutating the parent environment', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-verified-base-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
    await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
    await writeFile(join(root, 'base.txt'), 'feature\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'feature'], { cwd: root });
    const seen: string[] = [];
    const original = process.env.AI_CONDUCTOR_BUILD_BASE;
    process.env.AI_CONDUCTOR_BUILD_BASE = 'forged';
    try {
      await expect(
        runBuildCommands({
          projectRoot: root,
          guardPath: join(root, '.git', 'command-guard.json'),
          slug: 'feature',
          entries: [{ name: 'verify', command: 'verify', timeoutSeconds: 1, commit: false }],
          expectedBase: base,
          runner: async (_command, options) => {
            seen.push(options.env.AI_CONDUCTOR_BUILD_BASE ?? '');
            return { exitCode: 0, stdout: '', stderr: '' };
          },
        }),
      ).resolves.toBeNull();
      expect(process.env.AI_CONDUCTOR_BUILD_BASE).toBe('forged');
    } finally {
      if (original === undefined) delete process.env.AI_CONDUCTOR_BUILD_BASE;
      else process.env.AI_CONDUCTOR_BUILD_BASE = original;
    }
    expect(seen).toEqual([base]);
  });

  // Covers: task:2, S1.2
  it('refuses a guarded command before launch when its verified comparison changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-stale-base-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
    await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
    await writeFile(join(root, 'base.txt'), 'feature\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'feature'], { cwd: root });
    const runner = vi.fn();

    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: join(root, '.git', 'command-guard.json'),
      slug: 'feature',
      entries: [{ name: 'verify', command: 'verify', timeoutSeconds: 1, commit: false }],
      expectedBase: 'f'.repeat(40),
      runner,
    });

    expect(result).toMatchObject({ kind: 'failed', reason: 'feature scope changed before command start' });
    expect(runner).not.toHaveBeenCalled();
  });

  // Covers: task:2, S1.2
  it('refuses a stacked command after its active parent changes without relaunching', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-stale-parent-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
    await writeFile(join(root, 'parent.txt'), 'parent\n');
    await execa('git', ['add', 'parent.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'parent'], { cwd: root });
    const parent = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['update-ref', 'refs/conductor/demo/closed/c1', parent], { cwd: root });
    await execa('git', ['branch', 'feat/c1/demo', parent], { cwd: root });
    await writeFile(join(root, 'child.txt'), 'child\n');
    await execa('git', ['add', 'child.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'child'], { cwd: root });
    const runner = vi.fn(async () => ({ exitCode: 0 as const, stdout: '', stderr: '' }));
    const options = {
      projectRoot: root,
      guardPath: join(root, '.git', 'command-guard.json'),
      slug: 'demo',
      child: 2,
      entries: [{ name: 'verify', command: 'verify', timeoutSeconds: 1, commit: false }],
      expectedBase: parent,
      runner,
    };

    await expect(runBuildCommands(options)).resolves.toBeNull();
    await execa('git', ['update-ref', 'refs/conductor/demo/closed/c1', base], { cwd: root });
    await expect(runBuildCommands(options)).resolves.toMatchObject({
      kind: 'failed',
      reason: 'feature scope changed before command start',
    });
    expect(runner).toHaveBeenCalledOnce();
  });

  // Covers: task:2, S1.2
  it('refuses scope drift introduced by a guarded command before it can succeed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-drift-during-run-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'initial.txt'), 'initial\n');
    await execa('git', ['add', 'initial.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'initial'], { cwd: root });
    const initial = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
    await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
    await writeFile(join(root, 'feature.txt'), 'feature\n');
    await execa('git', ['add', 'feature.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'feature'], { cwd: root });

    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: join(root, '.git', 'command-guard.json'),
      slug: 'feature',
      entries: [{ name: 'verify', command: 'verify', timeoutSeconds: 1, commit: false }],
      expectedBase: base,
      runner: async () => {
        await execa('git', ['update-ref', 'refs/remotes/origin/main', initial], { cwd: root });
        return { exitCode: 0 as const, stdout: '', stderr: '' };
      },
    });

    expect(result).toMatchObject({ kind: 'failed', reason: 'feature scope changed during command execution' });
  });

  // Covers: task:2, S1.2
  it('rechecks a changed comparison before reusing guarded completion at the same HEAD', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-cache-base-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'initial\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'initial'], { cwd: root });
    const initial = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
    await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
    await writeFile(join(root, 'base.txt'), 'feature\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'feature'], { cwd: root });
    const calls: string[] = [];
    const preCheckOutput = join(root, '..', `build-command-cache-static-${Date.now()}`);
    roots.push(preCheckOutput);
    const events = new ConductorEventEmitter();
    events.on('build_command_settled', (event) => {
      if (event.type === 'build_command_settled') calls.push(`${event.name}:${event.outcome}`);
    });
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events,
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      config: {
        steps: { command: { at: 'before_build_pre_check', command: 'true' } },
        test_suite: { command: 'npm test', pre_check: [{ command: `printf static >> ${preCheckOutput}` }] },
      },
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    await execa('git', ['update-ref', 'refs/remotes/origin/main', initial], { cwd: root });
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();

    expect(calls).toEqual(['command:unchanged', 'command:unchanged']);
    await expect(readFile(preCheckOutput, 'utf8')).resolves.toBe('staticstatic');
  });

  // Covers: task:2, S1.2
  it('rejects comparison drift introduced during static validation before caching success', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-static-drift-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'initial.txt'), 'initial\n');
    await execa('git', ['add', 'initial.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'initial'], { cwd: root });
    const initial = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
    await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
    await writeFile(join(root, 'feature.txt'), 'feature\n');
    await execa('git', ['add', 'feature.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'feature'], { cwd: root });
    const launches: string[] = [];
    const events = new ConductorEventEmitter();
    events.on('build_command_settled', (event) => {
      if (event.type === 'build_command_settled') launches.push(`${event.name}:${event.outcome}`);
    });
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events,
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      config: {
        steps: { command: { at: 'before_build_pre_check', command: 'true' } },
        test_suite: {
          command: 'npm test',
          pre_check: [{ command: `git update-ref refs/remotes/origin/main ${initial}` }],
        },
      },
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    await expect(conductor.buildPreCheckMissReason()).resolves.toContain(
      'feature scope changed during static validation',
    );
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    expect(launches).toEqual(['command:unchanged', 'command:unchanged']);
  });

  // Covers: task:2, S1.2
  it('rejects HEAD drift introduced during static validation without caching the command pass', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-static-head-drift-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
    await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
    await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
    await writeFile(join(root, 'feature.txt'), 'feature\n');
    await execa('git', ['add', 'feature.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'feature'], { cwd: root });
    const launches: string[] = [];
    const events = new ConductorEventEmitter();
    events.on('build_command_settled', (event) => {
      if (event.type === 'build_command_settled') launches.push(`${event.name}:${event.outcome}`);
    });
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events,
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      config: {
        steps: { command: { at: 'before_build_pre_check', command: 'true' } },
        test_suite: {
          command: 'npm test',
          pre_check: [
            {
              command:
                'test -f .static-drift || { touch .static-drift && git add .static-drift && git commit -m static-drift; }',
            },
          ],
        },
      },
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    await expect(conductor.buildPreCheckMissReason()).resolves.toContain(
      'feature revision changed during static validation',
    );
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    expect(launches).toEqual(['command:unchanged', 'command:unchanged']);
  });

  // Covers: task:2, S1.2
  it('rejects static-only HEAD drift without caching its validation pass', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-static-only-head-drift-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    const output = join(root, '..', `build-command-static-only-${Date.now()}`);
    roots.push(output);
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events: new ConductorEventEmitter(),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      config: {
        test_suite: {
          command: 'npm test',
          pre_check: [
            {
              command: `printf static >> ${output}; test -f .static-only-drift || { touch .static-only-drift && git add .static-only-drift && git commit -m static-only-drift; }`,
            },
          ],
        },
      },
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    await expect(conductor.buildPreCheckMissReason()).resolves.toContain(
      'feature revision changed during static validation',
    );
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    await expect(readFile(output, 'utf8')).resolves.toBe('staticstatic');
  });

  // Covers: S4.2, S4.3
  it('releases a no-op but retains authority for unauthorized edits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-edits-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await prepareScope(root);
    const guard = join(root, '.git', 'command-guard.json');
    const unchanged = await runBuildCommands({
      projectRoot: root,
      guardPath: guard,
      slug: 'feature',
      entries: [{ name: 'noop', command: 'true', timeoutSeconds: 1, commit: false }],
      runner: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    });
    expect(unchanged).toBeNull();
    const refused = await runBuildCommands({
      projectRoot: root,
      guardPath: guard,
      slug: 'feature',
      entries: [{ name: 'edit', command: 'true', timeoutSeconds: 1, commit: false }],
      runner: async () => {
        await writeFile(join(root, 'unapproved.txt'), 'visible edit');
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    expect(refused).toMatchObject({
      kind: 'failed',
      reason: 'command edited files without commit permission',
      retained: true,
    });
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'retained' });
  });

  it('launches exactly one overlapping same-process command', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-overlap-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await prepareScope(root);
    const guard = join(root, '.git', 'command-guard.json');
    let launches = 0;
    let releaseRunner!: () => void;
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      releaseRunner = resolve;
    });
    const startedRunning = new Promise<void>((resolve) => {
      started = resolve;
    });
    const options = {
      projectRoot: root,
      guardPath: guard,
      slug: 'feature',
      entries: [{ name: 'noop', command: 'true', timeoutSeconds: 1, commit: false }],
      runner: async () => {
        launches += 1;
        started();
        await running;
        return { exitCode: 0 as const, stdout: '', stderr: '' };
      },
    };
    const first = runBuildCommands(options);
    await startedRunning;
    const second = await runBuildCommands(options);
    releaseRunner();
    await expect(first).resolves.toBeNull();
    expect(second).toMatchObject({ kind: 'failed', reason: 'command writer guard is already retained' });
    expect(launches).toBe(1);
  });

  it.each([0, 1])('retains the guard when a clean command exit moves HEAD (%s)', async (exitCode) => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-revision-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'base.txt'), 'base\n');
    await execa('git', ['add', 'base.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'base'], { cwd: root });
    await prepareScope(root);
    const guard = join(root, '.git', 'command-guard.json');
    const result = await runBuildCommands({
      projectRoot: root,
      guardPath: guard,
      slug: 'feature',
      entries: [{ name: 'moves-head', command: 'true', timeoutSeconds: 1, commit: false }],
      runner: async () => {
        await execa('git', ['commit', '--allow-empty', '-m', 'moved by command'], { cwd: root });
        if (exitCode === 1) throw Object.assign(new Error('failed'), { exitCode: 1, stdout: '', stderr: '' });
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    expect(result).toMatchObject({ kind: 'failed', retained: true });
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'retained' });
  });

  // Covers: S4.1, S5.2, S5.3
  it('refuses mixed staged or untracked edits before an automatic command commit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-scope-fence-'));
    roots.push(root);
    await initTestRepo(root);
    await writeFile(join(root, 'tracked.txt'), 'feature surface\n');
    await execa('git', ['add', 'tracked.txt'], { cwd: root });
    await execa('git', ['commit', '-m', 'feature surface'], { cwd: root });
    await prepareScope(root);
    const refused = await runBuildCommands({
      projectRoot: root,
      guardPath: join(root, '.git', 'command-guard.json'),
      slug: 'feature',
      entries: [{ name: 'commit', command: 'true', timeoutSeconds: 1, commit: true }],
      runner: async () => {
        await writeFile(join(root, 'tracked.txt'), 'command candidate\n');
        await writeFile(join(root, 'outside.txt'), 'untracked companion\n');
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    expect(refused).toMatchObject({
      kind: 'failed',
      reason: 'command edits are outside the frozen feature scope',
      retained: true,
    });
    await expect(execa('git', ['status', '--porcelain'], { cwd: root })).resolves.toMatchObject({
      stdout: expect.stringContaining('outside.txt'),
    });
  });
  // Covers: S6.2
  it('Protect interrupted output: grants exclusive ownership and preserves a retained writer for recovery', async () => {
    const path = await guardPath();
    const first = await claimBuildCommandGuard(path, {
      owner: 'owner-a',
      command: 'format',
      branch: 'feat/example',
      child: 1,
    });
    expect(first.kind).toBe('acquired');

    const second = await claimBuildCommandGuard(path, {
      owner: 'owner-b',
      command: 'format',
      branch: 'feat/example',
      child: 1,
    });
    if (second.kind !== 'retained') throw new Error(`expected retained guard, got ${second.kind}`);
    expect(second).toMatchObject({ kind: 'retained', record: { owner: 'owner-a' } });
    expect(retainedBuildCommandGuardReason(second)).toContain('owner-a');
    await expect(inspectBuildCommandGuard(path)).resolves.toMatchObject({
      kind: 'retained',
      record: { command: 'format' },
    });
  });

  // Covers: S6.2
  it('refuses a different owner release and only clears the exact owner record', async () => {
    const path = await guardPath();
    await claimBuildCommandGuard(path, { owner: 'owner-a', command: 'format', branch: 'feat/example' });

    await expect(releaseBuildCommandGuard(path, 'owner-b')).resolves.toMatchObject({ kind: 'malformed' });
    await expect(inspectBuildCommandGuard(path)).resolves.toMatchObject({
      kind: 'retained',
      record: { owner: 'owner-a' },
    });
    await expect(releaseBuildCommandGuard(path, 'owner-a')).resolves.toEqual({ kind: 'absent' });
  });

  // Covers: S6.2
  it('Protect interrupted output: blocks settled-work staging while interrupted ownership is retained', async () => {
    const path = await guardPath();
    await claimBuildCommandGuard(path, { owner: 'interrupted', command: 'format', branch: 'feat/example' });
    const calls: string[][] = [];
    const result = await commitUncommittedBuildWork({
      projectRoot: join(path, '..', '..'),
      paths: ['src/changed.ts'],
      attempt: 1,
      git: async (args) => {
        calls.push(args);
        if (args.join(' ') === 'rev-parse --git-path ai-conductor-build-command-guard.json') {
          return { stdout: path };
        }
        return { stdout: '' };
      },
    });

    expect(result).toMatchObject({ kind: 'failed' });
    expect(result.kind === 'failed' && result.reason).toContain('retained command writer');
    expect(calls).not.toContainEqual(['add', '--', 'src/changed.ts']);
    await expect(inspectBuildCommandGuard(path)).resolves.toMatchObject({ kind: 'retained' });
  });

  // Covers: S6.2
  it('Protect interrupted output: a restarted Conductor with removed command config refuses a retained writer before validation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-restart-'));
    roots.push(root);
    await initTestRepo(root);
    const git = async (args: string[], options: { cwd?: string } = {}) => {
      const result = await execa('git', args, { cwd: options.cwd ?? root });
      return { stdout: result.stdout };
    };
    const guard = join(root, (await git(['rev-parse', '--git-path', 'ai-conductor-build-command-guard.json'])).stdout);
    await claimBuildCommandGuard(guard, { owner: 'interrupted', command: 'format', branch: 'feat/example' });
    const preCheck = join(root, 'pre-check-ran');
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events: new ConductorEventEmitter(),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      git,
      config: {},
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    const reason = await conductor.buildPreCheckMissReason();

    expect(reason).toContain('retained command writer');
    expect(reason).toContain('operator authorization');
    await expect(execa('test', ['-e', preCheck])).rejects.toThrow();
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({
      kind: 'retained',
      record: { owner: 'interrupted' },
    });
  });

  // Covers: S6.2, task:15
  it('Protect interrupted output: a retained restart guard halts the Conductor before any provider dispatch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-retained-run-'));
    roots.push(root);
    await initTestRepo(root);
    const guard = join(
      root,
      (await execa('git', ['rev-parse', '--git-path', 'ai-conductor-build-command-guard.json'], { cwd: root })).stdout,
    );
    await claimBuildCommandGuard(guard, { owner: 'interrupted', command: 'format', branch: 'feat/example' });
    const run = vi.fn(async () => ({ success: true }));
    const events = new ConductorEventEmitter();
    const retries = vi.fn();
    events.on('step_retry', retries);

    await new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events,
      stepRunner: { run, runInteractive: vi.fn() },
      config: {},
      fromStep: 'build',
      daemon: true,
      mode: 'auto',
      verifyArtifacts: false,
      maxRetries: 1,
    } as never).run();

    expect(run).not.toHaveBeenCalled();
    expect(retries).not.toHaveBeenCalled();
    await expect(execa('git', ['diff', '--cached', '--name-only'], { cwd: root })).resolves.toMatchObject({
      stdout: '',
    });
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'retained' });
  });

  // Covers: S6.2
  it('Protect interrupted output: a restarted Conductor refuses a malformed guard without clearing it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-malformed-'));
    roots.push(root);
    await initTestRepo(root);
    const git = async (args: string[], options: { cwd?: string } = {}) => {
      const result = await execa('git', args, { cwd: options.cwd ?? root });
      return { stdout: result.stdout };
    };
    const guard = join(root, (await git(['rev-parse', '--git-path', 'ai-conductor-build-command-guard.json'])).stdout);
    await writeFile(guard, '{not-json\n');
    const conductor = new Conductor({
      stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
      projectRoot: root,
      events: new ConductorEventEmitter(),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      git,
      config: {},
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };

    await expect(conductor.buildPreCheckMissReason()).resolves.toContain('indeterminate command writer guard');
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'malformed' });
  });
});
