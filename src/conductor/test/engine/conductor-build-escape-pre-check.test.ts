// Covers: task:4, task:5, S5.1, S5.2
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execa } from 'execa';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import type { StepRunner } from '../../src/engine/conductor.js';
import type { StepName } from '../../src/types/index.js';
import type { ConductorEvent } from '../../src/types/events.js';
import type { StepRunOptions } from '../../src/engine/step-runner-types.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { loadConfig } from '../../src/engine/config.js';
import { writeState } from '../../src/engine/state.js';
import { initTestRepo } from '../fixtures/git-repo.js';
import { Conductor } from '../test-conductor.js';
import { seedCleanFeatureSimplifyRecord } from '../fixtures/feature-simplify-record.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

// The retries-exhausted escape (`anyAttemptMovedHead`) routes a commit-moving
// BUILD to build_review. adr-2026-08-01 D11 puts the configured pre-check on
// that door as well as on the completion gate.

type MockRunner = StepRunner & { run: ReturnType<typeof vi.fn>; runInteractive: ReturnType<typeof vi.fn> };

async function commit(dir: string, file: string, message: string): Promise<void> {
  await writeFile(join(dir, file), `${file}\n`);
  await execa('git', ['add', file], { cwd: dir });
  await execa('git', ['commit', '-m', message], { cwd: dir });
}

async function seedDecideArtifacts(dir: string): Promise<void> {
  const artifacts: Array<[string, string]> = [
    ['.docs/decisions/technical-assessment-2026-07-23.md', 'x'],
    ['.docs/specs/2026-07-23-feature.md', 'x'],
    ['.docs/stories/epic-1/a.md', 'x'],
    ['.docs/conflicts/2026-07-23.md', 'x'],
    ['.docs/architecture/arch.md', 'x'],
    ['.docs/decisions/adr-001.md', 'x'],
    ['.docs/coherence/coherence.md', 'x'],
    ['spec/acceptance/feature_spec.rb', 'x'],
    [
      '.pipeline/acceptance-specs-red.json',
      JSON.stringify({
        outcome: 'specs-generated',
        command: 'bundle exec rspec spec/acceptance',
        targetSpecs: ['spec/acceptance/feature_spec.rb'],
        executed: 1,
        passed: 0,
        failed: 1,
        skipped: 0,
        errors: 0,
        failingTests: [{ name: 'feature acceptance contract', reason: 'expected behavior is not implemented' }],
        ranAt: '2026-08-10T00:00:00.000Z',
        intentRationale: 'The fixture records an executed, failing feature acceptance spec.',
      }),
    ],
    ['.docs/plans/2026-07-23-plan.md', '# Plan\n\n### Task 1: Step 1\n\n### Task 2: Step 2\n'],
    [
      '.pipeline/task-status.json',
      JSON.stringify({
        tasks: [
          { id: 1, status: 'pending' },
          { id: 2, status: 'pending' },
        ],
      }),
    ],
  ];
  for (const [rel, content] of artifacts) {
    const full = join(dir, rel);
    await mkdir(full.substring(0, full.lastIndexOf('/')), { recursive: true });
    await writeFile(full, content);
  }
  await execa('git', ['add', '.docs', 'spec'], { cwd: dir });
  await execa('git', ['commit', '-m', 'docs: approve decide artifacts'], { cwd: dir });
}

describe('retries-exhausted escape honors the configured test_suite pre-check', () => {
  let dir: string;
  let statePath: string;
  let events: ConductorEventEmitter;
  let stepStarts: StepName[];
  let retries: Array<Extract<ConductorEvent, { type: 'step_retry' }>>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'conductor-escape-pre-check-'));
    statePath = join(dir, 'conduct-state.json');
    events = new ConductorEventEmitter();
    stepStarts = [];
    retries = [];
    events.on('step_started', (e) => {
      if (e.type === 'step_started') stepStarts.push(e.step);
    });
    events.on('step_retry', (e) => {
      if (e.type === 'step_retry') retries.push(e);
    });
    await initTestRepo(dir);
    await commit(dir, 'README.md', 'Initial commit');
    await seedDecideArtifacts(dir);
    await seedCleanFeatureSimplifyRecord(dir);
    await writeState(statePath, { plan_review: 'done' });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function conductor(
    runner: MockRunner,
    preCheck: Array<{ command: string }>,
    preCheckReportAll = false,
  ): Promise<Conductor> {
    await mkdir(join(dir, '.ai-conductor'), { recursive: true });
    await writeFile(
      join(dir, '.ai-conductor', 'config.yml'),
      [
        'test_suite:',
        '  command: npm test',
        `  pre_check_report_all: ${preCheckReportAll}`,
        '  pre_check:',
        ...preCheck.map(({ command }) => `    - command: ${JSON.stringify(command)}`),
        '',
      ].join('\n'),
    );
    await execa('git', ['add', '.ai-conductor/config.yml'], { cwd: dir });
    await execa('git', ['commit', '-m', 'test: configure build pre-check'], { cwd: dir });
    const loaded = await loadConfig(dir);
    if (!loaded.ok) throw new Error(loaded.error.message);

    return new Conductor({
      config: loaded.config,
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      projectRoot: dir,
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      maxRetries: 3,
    });
  }

  function committingBuildRunner(taskTrailers: string): {
    runner: MockRunner;
    buildHints: string[];
    attempts: () => number;
  } {
    let seq = 0;
    const buildHints: string[] = [];
    const runner: MockRunner = {
      run: vi.fn().mockImplementation(async (step: StepName, _state: unknown, options?: StepRunOptions) => {
        if (step === 'build') {
          if (options?.retryReason) buildHints.push(options.retryReason);
          seq++;
          await commit(dir, `work-${seq}.txt`, `feat: work ${seq}\n\n${taskTrailers}`);
        }
        return { success: true };
      }),
      runInteractive: vi.fn().mockResolvedValue(undefined),
    };
    return { runner, buildHints, attempts: () => seq };
  }

  it.each([
    {
      name: 'halts naming the failing pre-check instead of routing a resolved, committing build',
      preCheck: [{ command: 'echo "format drift"; exit 1' }],
      preCheckReportAll: false,
      expectedDiagnostics: ['format drift'],
    },
    {
      name: 'carries every complete-reporting failure through retries, retry hints, and exhaustion',
      preCheck: [{ command: 'echo "format failure"; exit 1' }, { command: 'echo "type failure"; exit 2' }],
      preCheckReportAll: true,
      expectedDiagnostics: ['format failure', 'type failure'],
    },
    {
      name: 'retries and exhausts an independent production type failure without dispatching review',
      preCheck: [{ command: 'true' }, { command: 'echo "production type failure"; exit 2' }, { command: 'true' }],
      preCheckReportAll: true,
      expectedDiagnostics: ['production type failure'],
    },
  ])('$name', async ({ preCheck, preCheckReportAll, expectedDiagnostics }) => {
    const { runner, buildHints, attempts } = committingBuildRunner('Task: 1\nTask: 2\n');
    await (await conductor(runner, preCheck, preCheckReportAll)).run();

    expect(attempts()).toBeGreaterThan(1);
    expect(stepStarts).not.toContain('build_review');
    expect(retries).not.toHaveLength(0);
    for (const reason of [...retries.map((event) => event.reason), ...buildHints]) {
      for (const output of expectedDiagnostics) expect(reason).toContain(output);
    }
    const halt = await readFile(join(dir, '.pipeline/HALT'), 'utf8');
    for (const output of expectedDiagnostics) expect(halt).toContain(output);
    await expect(readFile(join(dir, '.pipeline', 'test-suite-evidence.json'))).rejects.toThrow();
  });

  it('issues no aggregate proof and retains the required suite with committed project configuration', async () => {
    const committed = await loadConfig(repoRoot);
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    expect(committed.config.test_suite?.commands).toHaveLength(3);
    expect(committed.config.test_suite?.pre_check).toHaveLength(3);

    const { runner } = committingBuildRunner('Task: 1\n');

    await (await conductor(runner, [{ command: 'true' }])).run();

    expect(stepStarts).toContain('build_review');
    // A passing pre-check authorizes BUILD to advance; it is not the
    // aggregate verifier and therefore cannot discharge test_suite.
    expect(stepStarts).toContain('test_suite');
    await expect(readFile(join(dir, '.pipeline', 'test-suite-evidence.json'))).rejects.toThrow();
  });
});
