// Covers: task:2, task:3, task:5
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execa } from 'execa';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkStepCompletion, type CompletionContext } from '../../src/engine/artifacts.js';
import { buildRetryHint, isNoTaskProgressBuildStall } from '../../src/engine/conductor.js';
import { BUILD_PRE_CHECK_FAILED_PREFIX, runBuildPreCheck } from '../../src/engine/build-pre-check.js';
import { executeFullSuite } from '../../src/engine/full-suite-executor.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { initTestRepo } from '../fixtures/git-repo.js';
import { Conductor } from '../test-conductor.js';
import { seedCleanFeatureSimplifyRecord } from '../fixtures/feature-simplify-record.js';
import { parseChildId } from '../../src/engine/child-context.js';

type PreCheckMethods = { buildPreCheckMissReason(): Promise<string | null> };

describe('BUILD runs the configured test_suite pre-check', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'build-pre-check-'));
    await mkdir(join(root, '.docs', 'plans'), { recursive: true });
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await seedCleanFeatureSimplifyRecord(root);
    await writeFile(join(root, '.docs', 'plans', 'feature.md'), '### Task T1: First\n### Task T2: Second\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeStatus(second: 'completed' | 'pending'): Promise<void> {
    await writeFile(
      join(root, '.pipeline', 'task-status.json'),
      JSON.stringify({
        tasks: [
          { id: 'T1', status: 'completed' },
          { id: 'T2', status: second },
        ],
      }),
    );
  }

  function context(extra: CompletionContext = {}): CompletionContext {
    return { projectRoot: root, planPath: join(root, '.docs', 'plans', 'feature.md'), ...extra };
  }

  it('passes when every pre-check command exits zero, and BUILD completes', async () => {
    await writeStatus('completed');
    const miss = await runBuildPreCheck(root, {
      command: 'npm test',
      pre_check: [{ command: 'true' }, { command: 'echo ok' }],
    });

    expect(miss).toBeNull();
    await expect(checkStepCompletion(root, 'build', context({ buildPreCheck: async () => miss }))).resolves.toEqual({
      done: true,
    });
  });

  // Covers: S1.1, task:1
  it('passes the verified BUILD base to both fail-fast and complete-reporting pre-check runners', async () => {
    const calls: Array<{ command: string; base: string | undefined }> = [];
    const runner = vi.fn(async (command: string, options: { env: NodeJS.ProcessEnv }) => {
      calls.push({ command, base: options.env.AI_CONDUCTOR_BUILD_BASE });
      return { exitCode: 0 as const, stdout: '', stderr: '' };
    });

    await expect(
      runBuildPreCheck(
        root,
        { command: 'npm test', pre_check: [{ command: 'first' }, { command: 'second' }] },
        runner,
        'a'.repeat(40),
      ),
    ).resolves.toBeNull();
    await expect(
      runBuildPreCheck(
        root,
        {
          command: 'npm test',
          pre_check_report_all: true,
          pre_check: [{ command: 'third' }, { command: 'fourth' }],
        },
        runner,
        'b'.repeat(40),
      ),
    ).resolves.toBeNull();

    expect(calls).toEqual([
      { command: 'first', base: 'a'.repeat(40) },
      { command: 'second', base: 'a'.repeat(40) },
      { command: 'third', base: 'b'.repeat(40) },
      { command: 'fourth', base: 'b'.repeat(40) },
    ]);
  });

  // Covers: S1.1, task:1
  it.each(['ordinary', 'stacked'] as const)(
    'forwards one verified comparison base to BUILD commands and static checks for a %s feature',
    async (kind) => {
      await initTestRepo(root);
      await writeFile(join(root, '.gitignore'), '.pipeline/\n.test-git-hooks/\n');
      await execa('git', ['add', '-A'], { cwd: root });
      await execa('git', ['commit', '-m', 'fixture'], { cwd: root });
      await writeFile(join(root, 'surface.txt'), 'base\n');
      await execa('git', ['add', 'surface.txt'], { cwd: root });
      await execa('git', ['commit', '-m', 'base'], { cwd: root });
      const main = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
      await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
      await execa('git', ['update-ref', 'refs/remotes/origin/main', main], { cwd: root });
      await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
      await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
      let expectedBase = main;
      if (kind === 'stacked') {
        await writeFile(join(root, 'parent.txt'), 'parent\n');
        await execa('git', ['add', 'parent.txt'], { cwd: root });
        await execa('git', ['commit', '-m', 'parent'], { cwd: root });
        expectedBase = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
        await execa('git', ['update-ref', 'refs/conductor/demo/closed/c1', expectedBase], { cwd: root });
        await execa('git', ['branch', 'feat/c1/demo', expectedBase], { cwd: root });
      }
      await writeFile(join(root, 'surface.txt'), `${kind}\n`);
      await execa('git', ['add', 'surface.txt'], { cwd: root });
      await execa('git', ['commit', '-m', 'feature'], { cwd: root });
      const output = join(root, '..', `build-base-${kind}-${Date.now()}`);
      const command = `printf '%s\\n' \"$AI_CONDUCTOR_BUILD_BASE\" >> ${output}`;
      const conductor = new Conductor({
        stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
        projectRoot: root,
        featureSlug: 'demo',
        events: new ConductorEventEmitter(),
        stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
        config: {
          steps: { command: { at: 'before_build_pre_check', command } },
          test_suite: { command: 'npm test', pre_check: [{ command }] },
        },
      }) as unknown as PreCheckMethods & { activeRegionChild?: ReturnType<typeof parseChildId> };
      if (kind === 'stacked') conductor.activeRegionChild = parseChildId(2)!;
      const original = process.env.AI_CONDUCTOR_BUILD_BASE;
      process.env.AI_CONDUCTOR_BUILD_BASE = 'forged';
      try {
        await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
      } finally {
        if (original === undefined) delete process.env.AI_CONDUCTOR_BUILD_BASE;
        else process.env.AI_CONDUCTOR_BUILD_BASE = original;
      }
      await expect(readFile(output, 'utf8')).resolves.toBe(`${expectedBase}\n${expectedBase}\n`);
    },
  );

  it('withholds BUILD with the failing command and the tail of its output', async () => {
    await writeStatus('completed');
    const miss = await runBuildPreCheck(root, {
      command: 'npm test',
      pre_check: [{ command: 'true' }, { command: 'echo first line; echo "TS2322: type error here"; exit 2' }],
    });

    expect(miss?.startsWith(BUILD_PRE_CHECK_FAILED_PREFIX)).toBe(true);
    expect(miss).toContain('exit 2');
    expect(miss).toContain('TS2322: type error here');
    await expect(checkStepCompletion(root, 'build', context({ buildPreCheck: async () => miss }))).resolves.toEqual({
      done: false,
      reason: miss,
    });
  });

  // Covers: task:3
  it('runs opted-in independent entries serially after a failed entry', async () => {
    await Promise.all(['one', 'inherited', 'three'].map((directory) => mkdir(join(root, directory))));
    const calls: Array<{ command: string; cwd: string; timeoutMs: number }> = [];
    let active = 0;
    let maximumActive = 0;
    let releaseFirst: (() => void) | undefined;
    const firstEntry = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const runner = vi.fn(async (command: string, options: { cwd: string; timeoutMs: number }) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      calls.push({ command, cwd: options.cwd, timeoutMs: options.timeoutMs });
      if (command === 'first') {
        await firstEntry;
        active -= 1;
        throw Object.assign(new Error('first failed'), { exitCode: 1, stdout: '', stderr: '' });
      }
      active -= 1;
      return { exitCode: 0 as const, stdout: `${command} passed`, stderr: '' };
    });

    const pending = runBuildPreCheck(
      root,
      {
        command: 'npm test',
        pre_check_report_all: true,
        working_directory: 'inherited',
        timeout_seconds: 30,
        pre_check: [
          { command: 'first', working_directory: 'one', timeout_seconds: 1 },
          { command: 'second' },
          { command: 'third', working_directory: 'three', timeout_seconds: 3 },
        ],
      },
      runner,
    );

    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ command: 'first', cwd: join(root, 'one'), timeoutMs: 1_000 });
    releaseFirst?.();

    await expect(pending).resolves.not.toBeNull();
    expect(calls).toEqual([
      { command: 'first', cwd: join(root, 'one'), timeoutMs: 1_000 },
      { command: 'second', cwd: join(root, 'inherited'), timeoutMs: 30_000 },
      { command: 'third', cwd: join(root, 'three'), timeoutMs: 3_000 },
    ]);
    expect(maximumActive).toBe(1);
  });

  // Covers: task:4
  it('retains independent timeout and launch failures while continuing past an unavailable directory', async () => {
    await mkdir(join(root, 'valid'));
    const calls: string[] = [];
    const runner = vi.fn(async (command: string) => {
      calls.push(command);
      if (command === 'timeout') {
        throw Object.assign(new Error('timed out'), { timedOut: true, stdout: '', stderr: 'timeout output' });
      }
      if (command === 'unlaunchable') {
        throw Object.assign(new Error('not found'), { code: 'ENOENT', stdout: '', stderr: 'launch output' });
      }
      return { exitCode: 0 as const, stdout: 'passed', stderr: '' };
    });

    const miss = await runBuildPreCheck(
      root,
      {
        command: 'npm test',
        pre_check_report_all: true,
        pre_check: [
          { command: 'missing-directory', working_directory: 'missing' },
          { command: 'timeout' },
          { command: 'unlaunchable' },
          { command: 'after-missing', working_directory: 'valid' },
        ],
      },
      runner,
    );

    expect(calls).toEqual(['timeout', 'unlaunchable', 'after-missing']);
    expect(miss).toContain('unavailable');
  });

  // Covers: task:6
  it('reports every failed independent entry in declaration order', async () => {
    const runner = vi.fn(async (command: string) => {
      if (command === 'duplicate') {
        throw Object.assign(new Error('failed'), { exitCode: 2, stdout: `${command} output`, stderr: '' });
      }
      return { exitCode: 0 as const, stdout: 'passing output', stderr: '' };
    });

    const miss = await runBuildPreCheck(
      root,
      {
        command: 'npm test',
        pre_check_report_all: true,
        pre_check: [{ command: 'duplicate' }, { command: 'passes' }, { command: 'duplicate' }],
      },
      runner,
    );

    expect(miss?.startsWith(`${BUILD_PRE_CHECK_FAILED_PREFIX} 2 failures:`)).toBe(true);
    expect(miss).toMatch(/1\. `duplicate` .*nonzero_exit; output tail:\nduplicate output/);
    expect(miss).toMatch(/3\. `duplicate` .*nonzero_exit; output tail:\nduplicate output/);
    expect(miss).not.toContain('2. `passes`');
    expect(miss).not.toContain('passing output');
  });

  // Covers: task:7
  it('bounds every complete-reporting failure record without splitting Unicode output', async () => {
    const commands = Array.from({ length: 8 }, (_, index) => `${index}${'x'.repeat(127)}`);
    const runner = vi.fn(async (command: string) => {
      const index = commands.indexOf(command);
      throw Object.assign(new Error('failed'), {
        exitCode: 1,
        stdout: index % 2 === 0 ? `${'😀'.repeat(200)}\nlast ${index}` : '',
        stderr: index % 2 === 0 ? `${'界'.repeat(200)}\nerror ${index}` : '',
      });
    });

    const miss = await runBuildPreCheck(
      root,
      {
        command: 'npm test',
        pre_check_report_all: true,
        pre_check: commands.map((command) => ({ command })),
      },
      runner,
    );

    expect(miss).not.toBeNull();
    expect(Buffer.byteLength(miss!, 'utf8')).toBeLessThanOrEqual(4096);
    expect(Buffer.from(miss!, 'utf8').toString('utf8')).toBe(miss);
    for (const [index, command] of commands.entries()) {
      expect(miss).toContain(`${index + 1}. \`${command}\` nonzero_exit`);
    }
    expect(miss).toContain('output tail:\n');
    expect(miss).toContain('error 6');
  });

  // Covers: task:5
  it('keeps default and explicitly disabled pre-checks fail-fast with the original reason', async () => {
    const calls: string[] = [];
    const runner = vi.fn(async (command: string) => {
      calls.push(command);
      if (command === 'first') {
        throw Object.assign(new Error('first failed'), { exitCode: 1, stdout: '', stderr: 'first output' });
      }
      return { exitCode: 0 as const, stdout: '', stderr: '' };
    });
    const base = { command: 'npm test', pre_check: [{ command: 'first' }, { command: 'later' }] };

    const absent = await runBuildPreCheck(root, base, runner);
    expect(calls).toEqual(['first']);
    calls.length = 0;
    const disabled = await runBuildPreCheck(root, { ...base, pre_check_report_all: false }, runner);
    expect(calls).toEqual(['first']);
    expect(disabled).toBe(absent);

    calls.length = 0;
    const aggregate = await executeFullSuite({
      projectRoot: root,
      testSuite: { commands: base.pre_check, pre_check_report_all: true },
      runner,
    });
    expect(aggregate).toMatchObject({ ok: false, command: 'first' });
    expect(calls).toEqual(['first']);
  });

  // Covers: task:5
  it('retains a long single diagnostic line intact on default and explicitly disabled fail-fast paths', async () => {
    const diagnostic = `TS2322: ${'a'.repeat(512)}`;
    const runner = vi.fn(async () => {
      throw Object.assign(new Error('failed'), { exitCode: 1, stdout: '', stderr: diagnostic });
    });
    const base = { command: 'npm test', pre_check: [{ command: 'typecheck' }] };

    const absent = await runBuildPreCheck(root, base, runner);
    const disabled = await runBuildPreCheck(root, { ...base, pre_check_report_all: false }, runner);

    expect(absent).toContain(diagnostic);
    expect(disabled).toBe(absent);
  });

  it('runs nothing when no pre-check is configured, and an absent probe does not block BUILD', async () => {
    await writeStatus('completed');
    const marker = join(root, 'ran');

    await expect(runBuildPreCheck(root, { command: `touch ${marker}` })).resolves.toBeNull();
    await expect(readFile(marker)).rejects.toThrow();
    await expect(checkStepCompletion(root, 'build', context())).resolves.toEqual({ done: true });
  });

  // Covers: task:5
  // Task citation: Respect earlier floors.
  it('Respect earlier floors', async () => {
    await writeStatus('pending');
    const probe = vi.fn(async () => `${BUILD_PRE_CHECK_FAILED_PREFIX} x`);

    const result = await checkStepCompletion(root, 'build', context({ buildPreCheck: probe }));
    expect(result.done).toBe(false);
    expect(result.reason).toContain('T2');
    expect(probe).not.toHaveBeenCalled();
  });

  it('never runs the pre-check while paths are uncommitted', async () => {
    await writeStatus('completed');
    const probe = vi.fn(async () => `${BUILD_PRE_CHECK_FAILED_PREFIX} x`);

    const result = await checkStepCompletion(
      root,
      'build',
      context({
        buildPreCheck: probe,
        worktreeStatus: async () => ' M src/a.ts\n',
      }),
    );
    expect(result.missing).toBe('uncommitted');
    expect(probe).not.toHaveBeenCalled();
  });

  it('holds a PASS for its HEAD and re-runs once HEAD moves', async () => {
    await initTestRepo(root);
    const commit = async (name: string) => {
      await writeFile(join(root, name), name);
      await execa('git', ['add', name], { cwd: root });
      await execa('git', ['commit', '-m', name], { cwd: root });
    };
    await commit('a.txt');
    const counter = join(root, '.pipeline', 'count');
    const conductor = new Conductor({
      stateFilePath: join(root, 'conduct-state.json'),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      events: new ConductorEventEmitter(),
      projectRoot: root,
      config: { test_suite: { command: 'npm test', pre_check: [{ command: `echo x >> ${counter}` }] } },
    }) as unknown as PreCheckMethods;
    const runs = async () => (await readFile(counter, 'utf8')).trim().split('\n').length;

    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    expect(await runs()).toBe(1);
    await expect(readFile(join(root, '.pipeline', 'test-suite-evidence.json'))).rejects.toThrow();

    await commit('b.txt');
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    expect(await runs()).toBe(2);
  });

  it('steers the retry to repair the failure without running the aggregate suite', () => {
    const reason = `${BUILD_PRE_CHECK_FAILED_PREFIX} \`npm run typecheck\` (src/conductor) nonzero_exit; output tail:\nsrc/a.ts(3,1): error TS2322`;
    const hint = buildRetryHint('build', reason);

    expect(hint).toContain('src/a.ts(3,1): error TS2322');
    expect(hint).toContain('fix');
    expect(hint).toContain('commit');
    expect(hint).toContain('`test_suite` owns the aggregate suite');
  });

  it('exempts the pre-check miss from the no-task-progress stall but not a pending-task miss', () => {
    const counts = { attempt: 2, resolvedTasksBefore: 2, resolvedTasksAfter: 2, headMovedThisAttempt: false };

    expect(isNoTaskProgressBuildStall({ ...counts, completionReason: `${BUILD_PRE_CHECK_FAILED_PREFIX} x` })).toBe(
      false,
    );
    expect(isNoTaskProgressBuildStall({ ...counts, completionReason: '1/3 tasks pending/not completed: 2' })).toBe(
      true,
    );
  });
});
