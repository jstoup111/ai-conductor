// Covers: task:1, task:4, task:6, task:7, task:8, task:9, task:10, task:11, task:13, task:14, task:15
import { afterEach, describe, expect, it } from 'vitest';
import { execa } from 'execa';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FULL_SUITE_EVIDENCE_VERSION,
  readFullSuiteEvidence,
  writeFullSuiteEvidence,
  type FullSuitePassEvidence,
} from '../../src/engine/full-suite-evidence.js';
import { executeFullSuite, type FullSuiteExecutionResult } from '../../src/engine/full-suite-executor.js';
import {
  inspectFullSuiteRecoveryClaim,
  deriveFullSuiteScopedSelection,
  FullSuiteVerifier,
  parseLinuxProcessStartToken,
} from '../../src/engine/full-suite-verifier.js';

const scratches: string[] = [];
const CONDUCTOR_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_TEST_SUITE_VERIFICATION = {
  mode: 'aggregate',
  drift_budget: {
    additional_inputs: 'none',
    dependencies: 'none',
    environment: 'none',
    migrations: 'none',
    project_config: 'none',
    source: 'none',
    test_infrastructure: 'none',
    tests: 'none',
  },
} as const;
const TSX_LOADER = join(CONDUCTOR_ROOT, 'node_modules/tsx/dist/loader.mjs');
const CONCURRENT_ENSURE_FIXTURE = join(CONDUCTOR_ROOT, 'test/fixtures/full-suite-concurrent-ensure.mjs');
const CATEGORY_FINGERPRINTS = {
  additional_inputs: 'category:additional_inputs',
  dependencies: 'category:dependencies',
  environment: 'category:environment',
  migrations: 'category:migrations',
  project_config: 'category:project_config',
  source: 'category:source',
  test_infrastructure: 'category:test_infrastructure',
  tests: 'category:tests',
};

function attestedPassEvidence(projectRoot: string): FullSuitePassEvidence {
  return {
    version: FULL_SUITE_EVIDENCE_VERSION,
    outcome: 'PASS',
    reason: 'exit_zero',
    fingerprint: 'sha256:attested',
    categoryFingerprints: CATEGORY_FINGERPRINTS,
    provenanceHeadSha: 'attested-head',
    mode: 'aggregate',
    selectors: [],
    driftLedger: [],
    command: 'node suite.mjs --all',
    workingDirectory: projectRoot,
    startedAt: '2026-08-29T10:00:00.000Z',
    endedAt: '2026-08-29T10:00:01.000Z',
    durationMs: 1_000,
    exitCode: 0,
    stdout: 'all suites passed\n',
    stderr: '',
  };
}

async function writeProjectFile(projectRoot: string, path: string, contents: string): Promise<void> {
  const destination = join(projectRoot, path);
  await mkdir(resolve(destination, '..'), { recursive: true });
  await writeFile(destination, contents, 'utf8');
}

async function makeFingerprintProject(): Promise<string> {
  const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-verifier-matrix-'));
  scratches.push(projectRoot);
  const files: Record<string, string> = {
    '.ai-conductor/config.yml': [
      'test_suite:',
      '  command: node suite.mjs --all',
      '  working_directory: .',
      '  timeout_seconds: 42',
      '  inputs:',
      '    - private/state.bin',
      '  environment:',
      '    - SUITE_MODE',
      '',
    ].join('\n'),
    '.gitignore': 'private/*.bin\n.pipeline/\n',
    'README.md': '# fixture\n',
    'db/migrations/001.sql': 'CREATE TABLE one;\n',
    'package-lock.json': '{"lockfileVersion":3}\n',
    'requirements.txt': 'pytest==8.0.0\n',
    'src/app.ts': 'export const value = 1;\n',
    'test/app.test.ts': 'test("value", () => {});\n',
    'test/setup.ts': 'export const setup = 1;\n',
  };
  for (const [path, contents] of Object.entries(files)) {
    await writeProjectFile(projectRoot, path, contents);
  }
  await writeProjectFile(projectRoot, 'private/state.bin', 'private state one\n');
  await execa('git', ['init', '-q', '-b', 'main'], { cwd: projectRoot });
  await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: projectRoot });
  await execa('git', ['config', 'user.name', 'Test'], { cwd: projectRoot });
  await execa('git', ['add', '.'], { cwd: projectRoot });
  await execa('git', ['commit', '-q', '-m', 'fixture'], { cwd: projectRoot });
  return projectRoot;
}

async function makeConfiguredProject(prefix: string): Promise<string> {
  const projectRoot = await mkdtemp(join(tmpdir(), prefix));
  scratches.push(projectRoot);
  await writeProjectFile(
    projectRoot,
    '.ai-conductor/config.yml',
    'test_suite:\n  command: node suite.mjs --all\n  environment:\n    - SUITE_SECRET\n',
  );
  return projectRoot;
}

afterEach(async () => {
  for (const path of scratches.splice(0)) {
    await rm(path, { recursive: true, force: true });
  }
});

describe('FullSuiteVerifier', () => {
  // Covers: task:2
  it('reserves recovery only for a stale proof and starts it at the executor boundary', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-recovery-admission-');
    const events: string[] = [];
    const result = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:recovery-admission',
          headSha: 'recovery-admission-head',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      execute: async ({ beforeExecute }) => {
        events.push('executor');
        expect(await beforeExecute?.()).toBe(true);
        events.push('command');
        return {
          ok: true as const,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-12-12T00:00:00.000Z',
          endedAt: '2026-12-12T00:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0 as const,
          stdout: '',
          stderr: '',
        };
      },
    }).ensure(undefined, {
      recovery: {
        admit: async () => {
          events.push('reserved');
          return {
            status: 'ADMITTED' as const,
            start: async () => {
              events.push('started');
              return true;
            },
          };
        },
      },
    });

    expect({ status: result.status, events }).toEqual({
      status: 'EXECUTED',
      events: ['reserved', 'executor', 'started', 'command'],
    });
  });

  // Covers: task:2
  it('returns an explicit exhausted recovery result before suite execution', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-recovery-exhausted-');
    let executions = 0;
    const result = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:recovery-exhausted',
          headSha: 'recovery-exhausted-head',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      execute: async () => {
        executions += 1;
        throw new Error('suite command must not run after recovery exhaustion');
      },
    }).ensure(undefined, {
      recovery: {
        admit: async () => ({ status: 'EXHAUSTED', message: 'two recovery attempts already started' }),
      },
    });

    expect({ result, executions }).toEqual({
      result: { status: 'EXHAUSTED', message: 'two recovery attempts already started' },
      executions: 0,
    });
  });

  // Covers: task:2
  it.each([
    { name: 'settled', message: 'request old is no longer pending; it was settled' },
    { name: 'replaced', message: 'request old is no longer pending; request newer replaced it' },
  ])(
    'returns a superseded result and releases the suite lock before execution when the request was $name',
    async ({ message }) => {
      const projectRoot = await makeConfiguredProject('full-suite-recovery-superseded-');
      let executions = 0;
      let lockHeldAtAdmission = false;
      const lockPath = join(projectRoot, '.pipeline/test-suite.lock');
      const result = await new FullSuiteVerifier({
        projectRoot,
        fingerprint: async () => ({
          ok: true,
          fingerprint: {
            digest: 'sha256:recovery-superseded',
            headSha: 'recovery-superseded-head',
            categoryFingerprints: CATEGORY_FINGERPRINTS,
          },
        }),
        execute: async () => {
          executions += 1;
          throw new Error('suite command must not run for a superseded recovery request');
        },
      }).ensure(undefined, {
        recovery: {
          admit: async () => {
            lockHeldAtAdmission = (await readdir(lockPath)).includes('owner.json');
            return { status: 'SUPERSEDED', message };
          },
        },
      });

      expect({
        result,
        executions,
        lockHeldAtAdmission,
        lockAfter: await readdir(lockPath).catch((error: NodeJS.ErrnoException) => error.code),
      }).toEqual({
        result: { status: 'SUPERSEDED', message },
        executions: 0,
        lockHeldAtAdmission: true,
        lockAfter: 'ENOENT',
      });
    },
  );

  it('uses Linux stat start-time field rather than mutable proc-directory metadata for lock identity', () => {
    const prefix = '123 (worker name) R 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18';

    expect({
      parsed: parseLinuxProcessStartToken(`${prefix} 987654 20 21`),
      malformed: parseLinuxProcessStartToken('123 worker R 1 2 3'),
    }).toEqual({
      parsed: '987654',
      malformed: null,
    });
  });

  it('classifies existing recovery claims by liveness and bounded age', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-recovery-claim-classification-');
    const lockPath = join(projectRoot, '.pipeline/test-suite.lock');
    const claimPath = join(lockPath, 'recovery.json');
    const now = Date.parse('2026-09-07T12:00:00.000Z');
    const staleThresholdMs = 1_000;
    const inspect = async () =>
      (
        await inspectFullSuiteRecoveryClaim(lockPath, {
          clock: () => now,
          processIsLive: (pid) => pid === 22,
          unownedStaleMs: staleThresholdMs,
        })
      ).classification;

    await writeProjectFile(
      lockPath,
      'recovery.json',
      JSON.stringify({
        version: 1,
        pid: 11,
        token: 'dead-claimant',
        claimedAt: '2026-09-07T11:59:59.900Z',
      }),
    );
    await utimes(claimPath, new Date(now), new Date(now));
    const deadClaim = await inspect();

    await writeFile(
      claimPath,
      JSON.stringify({
        version: 1,
        pid: 22,
        token: 'live-claimant',
        claimedAt: '2026-09-07T11:59:59.900Z',
      }),
    );
    await utimes(claimPath, new Date(now), new Date(now));
    const liveFreshClaim = await inspect();

    await writeFile(claimPath, 'not json');
    await utimes(claimPath, new Date(now), new Date(now));
    const unparseableFreshClaim = await inspect();
    await utimes(claimPath, new Date(now - staleThresholdMs), new Date(now - staleThresholdMs));
    const unparseableStaleClaim = await inspect();

    await writeFile(claimPath, JSON.stringify({ version: 1, pid: 0 }));
    await utimes(claimPath, new Date(now - staleThresholdMs), new Date(now - staleThresholdMs));
    const invalidStaleClaim = await inspect();

    await rm(claimPath);
    const vanishedClaim = await inspect();

    expect({
      deadClaim,
      liveFreshClaim,
      unparseableFreshClaim,
      unparseableStaleClaim,
      invalidStaleClaim,
      vanishedClaim,
    }).toEqual({
      deadClaim: { status: 'ORPHANED' },
      liveFreshClaim: { status: 'OCCUPIED' },
      unparseableFreshClaim: { status: 'OCCUPIED' },
      unparseableStaleClaim: { status: 'ORPHANED' },
      invalidStaleClaim: { status: 'ORPHANED' },
      vanishedClaim: { status: 'VANISHED' },
    });
  });

  it('reports recovery-claim read, liveness, and age probe failures', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-recovery-claim-errors-');
    const lockPath = join(projectRoot, '.pipeline/test-suite.lock');
    const claimPath = join(lockPath, 'recovery.json');
    const now = Date.parse('2026-09-07T12:00:00.000Z');
    await mkdir(claimPath, { recursive: true });
    const readFailure = (
      await inspectFullSuiteRecoveryClaim(lockPath, {
        clock: () => now,
        processIsLive: () => false,
        unownedStaleMs: 1_000,
      })
    ).classification;
    await rm(claimPath, { recursive: true });
    await writeFile(
      claimPath,
      JSON.stringify({
        version: 1,
        pid: 22,
        token: 'live-claimant',
        claimedAt: '2026-09-07T11:59:59.900Z',
      }),
    );
    const livenessFailure = (
      await inspectFullSuiteRecoveryClaim(lockPath, {
        clock: () => now,
        processIsLive: () => {
          throw new Error('liveness denied');
        },
        unownedStaleMs: 1_000,
      })
    ).classification;
    await writeFile(claimPath, 'not json');
    const ageFailure = (
      await inspectFullSuiteRecoveryClaim(lockPath, {
        clock: () => {
          throw new Error('clock denied');
        },
        processIsLive: () => false,
        unownedStaleMs: 1_000,
      })
    ).classification;

    expect({ readFailure, livenessFailure, ageFailure }).toEqual({
      readFailure: expect.objectContaining({
        status: 'FAILED',
        message: expect.stringContaining('recovery claim'),
      }),
      livenessFailure: expect.objectContaining({
        status: 'FAILED',
        message: expect.stringContaining('recovery claim'),
      }),
      ageFailure: expect.objectContaining({
        status: 'FAILED',
        message: expect.stringContaining('recovery claim'),
      }),
    });
  });

  it('derives changed test paths as scoped selectors', async () => {
    const gitCalls: string[][] = [];

    const selection = await deriveFullSuiteScopedSelection(async (args) => {
      gitCalls.push(args);
      if (args[0] === 'symbolic-ref') {
        return { exitCode: 0, stdout: 'refs/remotes/origin/main\n', stderr: '' };
      }
      if (args[0] === 'merge-base') {
        return { exitCode: 0, stdout: 'feature-base\n', stderr: '' };
      }
      return {
        exitCode: 0,
        stdout: ['src/feature.ts', 'test/feature.test.ts', 'spec/widget.spec.ts', 'test/support/helpers.ts'].join('\n'),
        stderr: '',
      };
    });

    expect(selection).toEqual({
      status: 'SELECTED',
      selectors: ['test/feature.test.ts', 'spec/widget.spec.ts'],
    });
    expect(gitCalls).toEqual([
      ['symbolic-ref', 'refs/remotes/origin/HEAD'],
      ['merge-base', 'origin/main', 'HEAD'],
      ['diff', '--name-only', 'feature-base', 'HEAD'],
    ]);
  });

  it('returns an explicit empty selection when the feature surface has no changed tests', async () => {
    const selection = await deriveFullSuiteScopedSelection(async (args) => {
      if (args[0] === 'symbolic-ref') {
        return { exitCode: 0, stdout: 'refs/remotes/origin/main\n', stderr: '' };
      }
      if (args[0] === 'merge-base') {
        return { exitCode: 0, stdout: 'feature-base\n', stderr: '' };
      }
      return { exitCode: 0, stdout: 'src/feature.ts\npackage-lock.json\n', stderr: '' };
    });

    expect(selection).toEqual({ status: 'EMPTY' });
  });

  it('runs scoped verification through the scoped-run interface and records its selected PASS', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-scoped-mode-');
    const scopedCommands: string[] = [];
    const scopedRunner = async (command: string) => {
      scopedCommands.push(command);
      return 0;
    };
    let aggregateCalls = 0;
    const aggregateExecute = async () => {
      aggregateCalls += 1;
      throw new Error('aggregate command must not run in scoped mode');
    };
    await writeProjectFile(
      projectRoot,
      '.ai-conductor/config.yml',
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  scoped_command: npx vitest run {selectors}',
        '  verification:',
        '    mode: scoped',
        '',
      ].join('\n'),
    );

    const verifier = new FullSuiteVerifier({
      projectRoot,
      execute: aggregateExecute,
      scopedRunner,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:scoped-mode',
          headSha: 'scoped-mode-head',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      git: async (args: string[]) => {
        if (args[0] === 'symbolic-ref') {
          return { exitCode: 0, stdout: 'refs/remotes/origin/main\n', stderr: '' };
        }
        if (args[0] === 'merge-base') {
          return { exitCode: 0, stdout: 'scoped-mode-base\n', stderr: '' };
        }
        return { exitCode: 0, stdout: 'test/with space.test.ts\n', stderr: '' };
      },
    } as never);

    const result = await verifier.ensure();

    expect({
      result,
      scopedCommand: scopedCommands[0],
      aggregateCalls,
      inspection: await verifier.inspect(),
    }).toEqual({
      result: expect.objectContaining({
        status: 'EXECUTED',
        evidence: expect.objectContaining({
          mode: 'scoped',
          selectors: ['test/with space.test.ts'],
        }),
      }),
      scopedCommand: "npx vitest run 'test/with space.test.ts'",
      aggregateCalls: 0,
      inspection: expect.objectContaining({ status: 'CURRENT' }),
    });
  });

  it('routes an empty scoped selection through aggregate verification with a recorded basis', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-scoped-empty-selection-');
    const scopedRunner = async () => {
      throw new Error('scoped command must not run with zero selectors');
    };
    let aggregateCalls = 0;
    const aggregateExecute = async () => {
      aggregateCalls += 1;
      return {
        ok: true as const,
        command: 'node suite.mjs --all',
        cwd: projectRoot,
        startedAt: '2026-08-29T10:00:00.000Z',
        endedAt: '2026-08-29T10:00:01.000Z',
        durationMs: 1_000,
        exitCode: 0 as const,
        stdout: '',
        stderr: '',
      };
    };
    await writeProjectFile(
      projectRoot,
      '.ai-conductor/config.yml',
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  scoped_command: npx vitest run {selectors}',
        '  verification:',
        '    mode: scoped',
        '',
      ].join('\n'),
    );

    const result = await new FullSuiteVerifier({
      projectRoot,
      execute: aggregateExecute,
      scopedRunner,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:scoped-empty-selection',
          headSha: 'scoped-empty-selection-head',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      git: async (args: string[]) => {
        if (args[0] === 'symbolic-ref') {
          return { exitCode: 0, stdout: 'refs/remotes/origin/main\n', stderr: '' };
        }
        if (args[0] === 'merge-base') {
          return { exitCode: 0, stdout: 'scoped-empty-selection-base\n', stderr: '' };
        }
        return { exitCode: 0, stdout: 'src/feature.ts\n', stderr: '' };
      },
    } as never).ensure();

    expect({ result, aggregateCalls }).toEqual({
      result: expect.objectContaining({
        status: 'EXECUTED',
        evidence: expect.objectContaining({
          mode: 'scoped',
          selectors: [],
          executionBasis: 'scoped-empty-selection-aggregate',
        }),
      }),
      aggregateCalls: 1,
    });
  });

  it('rebases a project-root scoped selector when the configured runner directory differs', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-scoped-rebase-');
    const scopedCalls: Array<{ command: string; cwd: string | undefined }> = [];
    await writeProjectFile(projectRoot, 'test/with space.test.ts', 'export {}\n');
    await writeProjectFile(projectRoot, 'packages/app/.gitkeep', '');
    await writeProjectFile(
      projectRoot,
      '.ai-conductor/config.yml',
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  scoped_command: npx vitest run {selectors}',
        '  working_directory: packages/app',
        '  verification:',
        '    mode: scoped',
        '',
      ].join('\n'),
    );

    await new FullSuiteVerifier({
      projectRoot,
      execute: async () => {
        throw new Error('aggregate command must not run in scoped mode');
      },
      scopedRunner: async (command, { cwd }) => {
        scopedCalls.push({ command, cwd });
        return 0;
      },
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:scoped-rebase',
          headSha: 'scoped-rebase-head',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      git: async (args: string[]) => {
        if (args[0] === 'symbolic-ref') {
          return { exitCode: 0, stdout: 'refs/remotes/origin/main\n', stderr: '' };
        }
        if (args[0] === 'merge-base') {
          return { exitCode: 0, stdout: 'scoped-rebase-base\n', stderr: '' };
        }
        return { exitCode: 0, stdout: 'test/with space.test.ts\n', stderr: '' };
      },
    }).ensure();

    expect(scopedCalls).toEqual([
      {
        command: "npx vitest run '../../test/with space.test.ts'",
        cwd: join(projectRoot, 'packages/app'),
      },
    ]);
  });

  it('rejects scoped PASS evidence in aggregate mode and executes the aggregate command', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-aggregate-mode-mismatch-');
    const scopedCommands: string[] = [];
    const scopedRunner = async (command: string) => {
      scopedCommands.push(command);
      return 0;
    };
    let aggregateCalls = 0;
    const aggregateExecute = async () => {
      aggregateCalls += 1;
      return {
        ok: true as const,
        command: 'node suite.mjs --all',
        cwd: projectRoot,
        startedAt: '2026-08-29T10:00:00.000Z',
        endedAt: '2026-08-29T10:00:01.000Z',
        durationMs: 1_000,
        exitCode: 0 as const,
        stdout: '',
        stderr: '',
      };
    };
    await writeProjectFile(
      projectRoot,
      '.ai-conductor/config.yml',
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  scoped_command: npx vitest run {selectors}',
        '  verification:',
        '    mode: aggregate',
        '',
      ].join('\n'),
    );
    const evidence = {
      ...attestedPassEvidence(projectRoot),
      fingerprint: 'sha256:aggregate-mode',
      mode: 'scoped' as const,
      selectors: ['test/selected.test.ts'],
    };
    await writeFullSuiteEvidence(projectRoot, evidence);

    const verifier = new FullSuiteVerifier({
      projectRoot,
      execute: aggregateExecute,
      scopedRunner,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:aggregate-mode',
          headSha: 'aggregate-mode-head',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
    });
    const inspection = await verifier.inspect();
    const result = await verifier.ensure();

    expect({ inspection, result, aggregateCalls, scopedCommands }).toEqual({
      inspection: expect.objectContaining({ status: 'STALE' }),
      result: expect.objectContaining({
        status: 'EXECUTED',
        evidence: expect.objectContaining({ mode: 'aggregate', selectors: [] }),
      }),
      aggregateCalls: 1,
      scopedCommands: [],
    });
  });

  it('measures deduplicated changed and dirty paths by shared fingerprint category', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-drift-measurement-');
    const gitCalls: string[][] = [];
    const git = async (args: string[]) => {
      gitCalls.push(args);
      if (args[0] === 'diff') {
        return {
          exitCode: 0,
          stdout: ['src/app.ts', 'package-lock.json', 'test/app.test.ts', 'private/state.bin'].join('\n'),
          stderr: '',
        };
      }
      return {
        exitCode: 0,
        stdout: [
          ' M src/app.ts',
          ' M db/migrations/001.sql',
          '?? test/setup.ts',
          '?? .ai-conductor/config.yml',
          ' M private/state.bin',
        ].join('\n'),
        stderr: '',
      };
    };
    const verifier = new FullSuiteVerifier({ projectRoot, git } as never) as FullSuiteVerifier & {
      measureDriftFromAttestedPass: (
        provenanceHeadSha: string,
        explicitlyDeclaredPaths?: ReadonlySet<string>,
      ) => Promise<unknown>;
    };

    const result = await verifier.measureDriftFromAttestedPass('attested-pass-sha', new Set(['private/state.bin']));

    expect(result).toEqual({
      status: 'MEASURED',
      categoryCounts: {
        additional_inputs: 1,
        dependencies: 1,
        environment: 0,
        migrations: 1,
        project_config: 1,
        source: 1,
        test_infrastructure: 1,
        tests: 1,
      },
    });
    expect(gitCalls).toEqual([
      ['diff', '--name-only', 'attested-pass-sha..HEAD'],
      ['status', '--porcelain'],
      ['ls-files', '--others', '--ignored', '--exclude-standard'],
    ]);
  });

  it('counts a globbed declared-input child as additional input drift', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-globbed-input-drift-');
    await writeProjectFile(projectRoot, 'private/glob/child.bin', 'declared child\n');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  inputs:',
        '    - private/glob/*.bin',
        '  verification:',
        '    drift_budget:',
        '      additional_inputs: unlimited',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    const gitCalls: string[][] = [];
    const inspection = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:globbed-input-current',
          headSha: 'globbed-input-head',
          categoryFingerprints: {
            ...CATEGORY_FINGERPRINTS,
            additional_inputs: 'category:additional_inputs:current',
          },
        },
      }),
      git: async (args) => {
        gitCalls.push(args);
        if (args[0] === 'diff') {
          return { exitCode: 0, stdout: 'private/glob/child.bin\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      worktreeStatus: async () => '',
    }).inspect();

    expect(inspection).toEqual(
      expect.objectContaining({
        status: 'PRESERVED_WITHIN_BUDGET',
        evidence: expect.objectContaining({
          driftLedger: [
            expect.objectContaining({
              categories: expect.objectContaining({ additional_inputs: 1 }),
            }),
          ],
        }),
      }),
    );
    expect(gitCalls).toEqual([
      ['diff', '--name-only', 'attested-head..HEAD'],
      ['status', '--porcelain'],
      ['ls-files', '--others', '--ignored', '--exclude-standard'],
    ]);
  });

  it('counts a declared ignored input as additional input drift', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-ignored-input-drift-');
    const gitCalls: string[][] = [];
    const verifier = new FullSuiteVerifier({
      projectRoot,
      git: async (args) => {
        gitCalls.push(args);
        if (args[0] === 'ls-files') {
          return { exitCode: 0, stdout: 'private/state.bin\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    }) as FullSuiteVerifier & {
      measureDriftFromAttestedPass: (
        provenanceHeadSha: string,
        explicitlyDeclaredPaths?: ReadonlySet<string>,
      ) => Promise<unknown>;
    };

    await expect(
      verifier.measureDriftFromAttestedPass('attested-pass-sha', new Set(['private/state.bin'])),
    ).resolves.toEqual({
      status: 'MEASURED',
      categoryCounts: {
        additional_inputs: 1,
        dependencies: 0,
        environment: 0,
        migrations: 0,
        project_config: 0,
        source: 0,
        test_infrastructure: 0,
        tests: 0,
      },
    });
    expect(gitCalls).toEqual([
      ['diff', '--name-only', 'attested-pass-sha..HEAD'],
      ['status', '--porcelain'],
      ['ls-files', '--others', '--ignored', '--exclude-standard'],
    ]);
  });

  it('returns an indeterminate drift result when ignored-input enumeration fails', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-ignored-input-enumeration-failure-');
    const verifier = new FullSuiteVerifier({
      projectRoot,
      git: async (args: string[]) =>
        args[0] === 'ls-files'
          ? { exitCode: 1, stdout: '', stderr: 'fatal: ignored enumeration failed' }
          : { exitCode: 0, stdout: '', stderr: '' },
    } as never) as FullSuiteVerifier & {
      measureDriftFromAttestedPass: (
        provenanceHeadSha: string,
        explicitlyDeclaredPaths?: ReadonlySet<string>,
      ) => Promise<unknown>;
    };

    await expect(
      verifier.measureDriftFromAttestedPass('attested-pass-sha', new Set(['private/state.bin'])),
    ).resolves.toEqual({ status: 'INDETERMINATE' });
  });

  it('treats declared-input expansion failure as indeterminate drift', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-input-expansion-failure-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  inputs:',
        '    - private/missing.bin',
        '  verification:',
        '    drift_budget:',
        '      additional_inputs: unlimited',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    const gitCalls: string[][] = [];
    const inspection = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:input-expansion-failure-current',
          headSha: 'input-expansion-failure-head',
          categoryFingerprints: {
            ...CATEGORY_FINGERPRINTS,
            additional_inputs: 'category:additional_inputs:current',
          },
        },
      }),
      git: async (args) => {
        gitCalls.push(args);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      worktreeStatus: async () => '',
    }).inspect();

    expect(inspection).toEqual({
      status: 'STALE',
      reason: 'drift_measurement_indeterminate',
    });
    expect(gitCalls).toEqual([]);
  });

  it('returns an indeterminate drift result for an unresolvable attested PASS SHA', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-drift-bad-sha-');
    const gitCalls: string[][] = [];
    const verifier = new FullSuiteVerifier({
      projectRoot,
      git: async (args: string[]) => {
        gitCalls.push(args);
        return { exitCode: 128, stdout: '', stderr: 'fatal: bad object' };
      },
    } as never) as FullSuiteVerifier & {
      measureDriftFromAttestedPass: (provenanceHeadSha: string) => Promise<unknown>;
    };

    await expect(verifier.measureDriftFromAttestedPass('missing-sha')).resolves.toEqual({
      status: 'INDETERMINATE',
    });
    expect(gitCalls).toEqual([['diff', '--name-only', 'missing-sha..HEAD']]);
  });

  it('returns an indeterminate drift result when Git fails while measuring paths', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-drift-git-failure-');
    const verifier = new FullSuiteVerifier({
      projectRoot,
      git: async (args: string[]) => {
        if (args[0] === 'diff') return { exitCode: 0, stdout: 'src/app.ts', stderr: '' };
        throw new Error('git status failed');
      },
    } as never) as FullSuiteVerifier & {
      measureDriftFromAttestedPass: (provenanceHeadSha: string) => Promise<unknown>;
    };

    await expect(verifier.measureDriftFromAttestedPass('attested-pass-sha')).resolves.toEqual({
      status: 'INDETERMINATE',
    });
  });

  it('fails aggregate verification explicitly when only scoped_command is configured', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-scoped-only-'));
    scratches.push(projectRoot);
    await writeProjectFile(
      projectRoot,
      '.ai-conductor/config.yml',
      'test_suite:\n  scoped_command: npx vitest run {selectors}\n',
    );

    const result = await new FullSuiteVerifier({ projectRoot }).ensure();

    expect(result).toMatchObject({
      status: 'FAILED',
      reason: 'invalid_config',
      message: expect.stringMatching(/test_suite\.command.*aggregate verification/i),
    });
  });

  it('persists fingerprint-time worktree cleanliness on PASS and FAIL evidence', async () => {
    const passRoot = await makeFingerprintProject();
    const pass = await new FullSuiteVerifier({
      projectRoot: passRoot,
      execute: async () => {
        // This runs after the fingerprint-time probe. The persisted value
        // must keep the clean snapshot rather than reflect this later edit.
        await writeProjectFile(passRoot, 'src/app.ts', 'export const value = 2;\n');
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: passRoot,
          startedAt: '2026-08-04T12:00:00.000Z',
          endedAt: '2026-08-04T12:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: '',
          stderr: '',
        };
      },
    }).ensure();

    const failRoot = await makeFingerprintProject();
    await writeProjectFile(failRoot, 'src/app.ts', 'export const value = 2;\n');
    const failed = await new FullSuiteVerifier({
      projectRoot: failRoot,
      execute: async () => {
        // Likewise, cleanup after the probe cannot rewrite the dirty
        // fingerprint-time observation carried by FAIL evidence.
        await writeProjectFile(failRoot, 'src/app.ts', 'export const value = 1;\n');
        return {
          ok: false,
          reason: 'nonzero_exit',
          command: 'node suite.mjs --all',
          cwd: failRoot,
          startedAt: '2026-08-04T12:00:00.000Z',
          endedAt: '2026-08-04T12:00:01.000Z',
          durationMs: 1_000,
          exitCode: 1,
          signal: null,
          stdout: '',
          stderr: 'failed',
        };
      },
    }).ensure();

    expect({
      pass: pass.status === 'EXECUTED' ? pass.evidence.worktreeClean : undefined,
      fail: failed.status === 'FAILED' ? failed.evidence?.worktreeClean : undefined,
    }).toEqual({ pass: true, fail: false });
  });

  it('points a truncated FAIL message at the complete, redacted suite output log', async () => {
    const projectRoot = await makeFingerprintProject();
    const secret = 'suite-mode-secret-3219';
    const failures = Array.from(
      { length: 40 },
      (_, index) => `FAIL test/case-${index}.test.ts > case ${index}\n${'x'.repeat(1_000)}\n`,
    ).join('');
    const failed = await new FullSuiteVerifier({
      projectRoot,
      environment: { SUITE_MODE: secret },
      execute: async () => ({
        ok: false,
        reason: 'nonzero_exit',
        command: 'node suite.mjs --all',
        cwd: projectRoot,
        startedAt: '2026-10-13T12:00:00.000Z',
        endedAt: '2026-10-13T12:00:01.000Z',
        durationMs: 1_000,
        exitCode: 1,
        signal: null,
        stdout: 'Test Files  40 failed\n',
        stderr: `${secret}\n${failures}`,
      }),
    }).ensure();
    const log = await readFile(join(projectRoot, '.pipeline/test-suite-output.log'), 'utf8');
    const message = failed.status === 'FAILED' ? failed.message : '';

    expect({
      leadsWithLog: message.startsWith('Excerpt only. The complete suite output ('),
      namesLog: message.split('\n')[0]!.includes(' is in .pipeline/test-suite-output.log;'),
      excerptCutMiddle: message.includes('case-20.test.ts'),
      logHasEveryFailure: Array.from({ length: 40 }, (_, index) => log.includes(`case-${index}.test.ts`)).every(
        Boolean,
      ),
      logHasStdout: log.includes('Test Files  40 failed'),
      logLeaks: log.includes(secret),
    }).toEqual({
      leadsWithLog: true,
      namesLog: true,
      excerptCutMiddle: false,
      logHasEveryFailure: true,
      logHasStdout: true,
      logLeaks: false,
    });
  });

  it('keeps a complete single-stream FAIL message unchanged', async () => {
    const projectRoot = await makeFingerprintProject();
    const failed = await new FullSuiteVerifier({
      projectRoot,
      execute: async () => ({
        ok: false,
        reason: 'nonzero_exit',
        command: 'node suite.mjs --all',
        cwd: projectRoot,
        startedAt: '2026-10-13T12:00:00.000Z',
        endedAt: '2026-10-13T12:00:01.000Z',
        durationMs: 1_000,
        exitCode: 1,
        signal: null,
        stdout: '',
        stderr: 'FAIL test/one.test.ts\n',
      }),
    }).ensure();

    expect(failed.status === 'FAILED' ? failed.message : undefined).toBe('FAIL test/one.test.ts\n');
  });

  it('omits worktreeClean when the fingerprint-time worktree probe is undeterminable', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-verifier-no-git-');
    const result = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:no-git',
          headSha: 'head-no-git',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      execute: async () => ({
        ok: true,
        command: 'node suite.mjs --all',
        cwd: projectRoot,
        startedAt: '2026-08-04T12:00:00.000Z',
        endedAt: '2026-08-04T12:00:01.000Z',
        durationMs: 1_000,
        exitCode: 0,
        stdout: '',
        stderr: '',
      }),
    }).ensure();

    expect(result).toEqual(
      expect.objectContaining({
        status: 'EXECUTED',
        evidence: expect.not.objectContaining({ worktreeClean: expect.anything() }),
      }),
    );
    const persisted = await readFullSuiteEvidence(projectRoot);
    expect(persisted).toEqual(
      expect.objectContaining({
        usable: true,
        evidence: expect.not.objectContaining({ worktreeClean: expect.anything() }),
      }),
    );
  });

  it('keeps raw secret-bearing config in memory while returning only sanitized PASS evidence', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-secret-metadata-pass-'));
    scratches.push(projectRoot);
    const secret = 'configured-metadata-secret-940';
    await writeProjectFile(
      projectRoot,
      '.ai-conductor/config.yml',
      [
        'test_suite:',
        `  command: ${secret}`,
        `  working_directory: ${secret}`,
        '  environment:',
        '    - SUITE_SECRET',
        '',
      ].join('\n'),
    );
    await mkdir(join(projectRoot, secret), { recursive: true });
    let receivedConfig: unknown;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      environment: { SUITE_SECRET: secret },
      fingerprint: async (options) => {
        receivedConfig = options.testSuite;
        return {
          ok: true,
          fingerprint: {
            digest: 'sha256:secret-metadata-pass',
            headSha: 'head-secret-metadata-pass',
            categoryFingerprints: CATEGORY_FINGERPRINTS,
          },
        };
      },
      execute: async (options) => {
        expect(options.testSuite).toEqual({
          command: secret,
          working_directory: secret,
          environment: ['SUITE_SECRET'],
          verification: DEFAULT_TEST_SUITE_VERIFICATION,
        });
        return {
          ok: true,
          command: secret,
          cwd: secret,
          startedAt: '2026-07-25T15:00:00.000Z',
          endedAt: '2026-07-25T15:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: secret,
          stderr: secret,
        };
      },
    });

    const result = await verifier.ensure();
    const serialized = await readFile(join(projectRoot, '.pipeline/test-suite-evidence.json'), 'utf8');

    expect(receivedConfig).toEqual({
      command: secret,
      working_directory: secret,
      environment: ['SUITE_SECRET'],
      verification: DEFAULT_TEST_SUITE_VERIFICATION,
    });
    expect({
      resultLeaks: JSON.stringify(result).includes(secret),
      serializedLeaks: serialized.includes(secret),
      result,
    }).toEqual({
      resultLeaks: false,
      serializedLeaks: false,
      result: {
        status: 'EXECUTED',
        freshness: { status: 'STALE', reason: 'missing' },
        evidence: expect.objectContaining({
          outcome: 'PASS',
          command: null,
          workingDirectory: null,
          stdout: '',
          stderr: '',
        }),
      },
    });
  });

  it('sanitizes secret-bearing config and diagnostics from preflight results', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-secret-preflight-'));
    scratches.push(projectRoot);
    const secret = 'configured-preflight-secret-940';
    await writeProjectFile(
      projectRoot,
      '.ai-conductor/config.yml',
      [
        'test_suite:',
        `  command: ${secret}`,
        `  working_directory: ${secret}`,
        '  environment:',
        '    - SUITE_SECRET',
        '',
      ].join('\n'),
    );
    const verifier = new FullSuiteVerifier({
      projectRoot,
      environment: { SUITE_SECRET: secret },
      fingerprint: async () => ({
        ok: false,
        reason: {
          code: 'input_read_failed',
          message: secret,
          path: secret,
        },
      }),
      execute: async () => {
        throw new Error('preflight failures must not execute');
      },
    });

    const result = await verifier.ensure();
    const serialized = await readFile(join(projectRoot, '.pipeline/test-suite-evidence.json'), 'utf8');

    expect({
      resultLeaks: JSON.stringify(result).includes(secret),
      serializedLeaks: serialized.includes(secret),
      result,
    }).toEqual({
      resultLeaks: false,
      serializedLeaks: false,
      result: {
        status: 'FAILED',
        reason: 'preflight_failed',
        message: '',
        evidence: expect.objectContaining({
          command: null,
          workingDirectory: null,
          stderr: '',
        }),
      },
    });
  });

  it('executes once and atomically records current PASS evidence when none exists', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-verifier-'));
    scratches.push(projectRoot);
    const workingDirectory = join(projectRoot, 'packages/app');
    await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
    await mkdir(workingDirectory, { recursive: true });
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  working_directory: packages/app',
        '  timeout_seconds: 42',
        '  environment:',
        '    - SUITE_MODE',
        '',
      ].join('\n'),
      'utf8',
    );
    const environment = { PATH: '/fixture/bin', SUITE_MODE: 'aggregate' };
    const fingerprintCalls: unknown[] = [];
    const executionCalls: unknown[] = [];
    const executionStdout = 'suite mode: aggregate\nunit: pass\nacceptance: pass\n';
    const expectedEvidence: FullSuitePassEvidence = {
      version: FULL_SUITE_EVIDENCE_VERSION,
      outcome: 'PASS',
      reason: 'exit_zero',
      fingerprint: 'sha256:current-inputs',
      categoryFingerprints: CATEGORY_FINGERPRINTS,
      provenanceHeadSha: '0123456789abcdef',
      mode: 'aggregate',
      selectors: [],
      executionBasis: 'aggregate',
      driftLedger: [],
      command: 'node suite.mjs --all',
      workingDirectory,
      startedAt: '2026-07-25T15:00:00.000Z',
      endedAt: '2026-07-25T15:00:02.500Z',
      durationMs: 2_500,
      exitCode: 0,
      stdout: 'suite mode: \nunit: pass\nacceptance: pass\n',
      stderr: '',
    };

    const verifier = new FullSuiteVerifier({
      projectRoot,
      environment,
      fingerprint: async (options) => {
        fingerprintCalls.push(options);
        return {
          ok: true,
          fingerprint: {
            digest: expectedEvidence.fingerprint,
            headSha: expectedEvidence.provenanceHeadSha,
            categoryFingerprints: CATEGORY_FINGERPRINTS,
          },
        };
      },
      execute: async (options) => {
        executionCalls.push(options);
        return {
          ok: true,
          // Fixture-constructed above with a literal string; FullSuitePassEvidence
          // widens `command` to `string | null` to cover the general artifact
          // shape, but this test's evidence is never actually null.
          command: expectedEvidence.command!,
          cwd: resolve(projectRoot, 'packages/app'),
          startedAt: expectedEvidence.startedAt,
          endedAt: expectedEvidence.endedAt,
          durationMs: expectedEvidence.durationMs,
          exitCode: 0,
          stdout: executionStdout,
          stderr: expectedEvidence.stderr,
        };
      },
    });

    const result = await verifier.ensure();
    const [persisted, serialized, entries] = await Promise.all([
      readFullSuiteEvidence(projectRoot),
      readFile(join(projectRoot, '.pipeline/test-suite-evidence.json'), 'utf8'),
      readdir(join(projectRoot, '.pipeline')),
    ]);
    expect({
      result,
      fingerprintCalls,
      executionCalls,
      persisted,
      serialized: JSON.parse(serialized),
      temporaryFiles: entries.filter((entry) => entry.startsWith('.test-suite-evidence.') && entry.endsWith('.tmp')),
    }).toEqual({
      result: {
        status: 'EXECUTED',
        freshness: { status: 'STALE', reason: 'missing' },
        evidence: expectedEvidence,
      },
      fingerprintCalls: [
        {
          projectRoot,
          testSuite: {
            command: expectedEvidence.command,
            working_directory: 'packages/app',
            timeout_seconds: 42,
            environment: ['SUITE_MODE'],
            verification: DEFAULT_TEST_SUITE_VERIFICATION,
          },
          environmentValues: environment,
        },
      ],
      executionCalls: [
        {
          projectRoot,
          testSuite: {
            command: expectedEvidence.command,
            working_directory: 'packages/app',
            timeout_seconds: 42,
            environment: ['SUITE_MODE'],
            verification: DEFAULT_TEST_SUITE_VERIFICATION,
          },
          environment,
        },
      ],
      persisted: { usable: true, evidence: expectedEvidence },
      serialized: expectedEvidence,
      temporaryFiles: [],
    });
  });

  it('reuses an earlier fallback PASS across callers, reconstruction, and SHA churn', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-verifier-reuse-'));
    scratches.push(projectRoot);
    const workingDirectory = join(projectRoot, 'packages/app');
    await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
    await mkdir(workingDirectory, { recursive: true });
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  working_directory: packages/app',
        '  timeout_seconds: 42',
        '',
      ].join('\n'),
      'utf8',
    );
    const environment = { PATH: '/fixture/bin' };
    const originalHeadSha = '1111111111111111';
    let currentHeadSha = originalHeadSha;
    let currentCategoryFingerprints = CATEGORY_FINGERPRINTS;
    let executionCount = 0;
    let fingerprintCount = 0;
    const expectedEvidence: FullSuitePassEvidence = {
      version: FULL_SUITE_EVIDENCE_VERSION,
      outcome: 'PASS',
      reason: 'exit_zero',
      fingerprint: 'sha256:byte-identical-content',
      categoryFingerprints: CATEGORY_FINGERPRINTS,
      provenanceHeadSha: originalHeadSha,
      mode: 'aggregate',
      selectors: [],
      executionBasis: 'aggregate',
      driftLedger: [],
      command: 'node suite.mjs --all',
      workingDirectory,
      startedAt: '2026-07-25T16:00:00.000Z',
      endedAt: '2026-07-25T16:00:03.000Z',
      durationMs: 3_000,
      exitCode: 0,
      stdout: 'all suites passed\n',
      stderr: '',
    };
    const verifier = () =>
      new FullSuiteVerifier({
        projectRoot,
        environment,
        fingerprint: async () => {
          fingerprintCount += 1;
          return {
            ok: true,
            fingerprint: {
              digest: expectedEvidence.fingerprint,
              headSha: currentHeadSha,
              categoryFingerprints: currentCategoryFingerprints,
            },
          };
        },
        execute: async () => {
          executionCount += 1;
          return {
            ok: true,
            // See the other execute() stub above: fixture-constructed with a
            // literal string, never actually null at runtime.
            command: expectedEvidence.command!,
            cwd: workingDirectory,
            startedAt: expectedEvidence.startedAt,
            endedAt: expectedEvidence.endedAt,
            durationMs: expectedEvidence.durationMs,
            exitCode: 0,
            stdout: expectedEvidence.stdout,
            stderr: expectedEvidence.stderr,
          };
        },
      });
    const inspect = async () => {
      const reconstructed = verifier() as FullSuiteVerifier & {
        inspect?: () => Promise<unknown>;
      };
      return reconstructed.inspect === undefined ? { status: 'UNAVAILABLE' } : reconstructed.inspect();
    };

    const fallback = await verifier().ensure();
    const laterCaller = await verifier().ensure();
    const sameHeadInspection = await inspect();
    currentHeadSha = '2222222222222222';
    currentCategoryFingerprints = {
      ...CATEGORY_FINGERPRINTS,
      source: 'diagnostic-category-metadata-does-not-change-reuse',
    };
    const reconstructedCaller = await verifier().ensure();
    const changedHeadInspection = await inspect();
    const persisted = await readFullSuiteEvidence(projectRoot);

    expect({
      fallback,
      laterCaller,
      sameHeadInspection,
      reconstructedCaller,
      changedHeadInspection,
      executionCount,
      fingerprintCount,
      persisted,
    }).toEqual({
      fallback: {
        status: 'EXECUTED',
        freshness: { status: 'STALE', reason: 'missing' },
        evidence: expectedEvidence,
      },
      laterCaller: { status: 'REUSED', evidence: expectedEvidence },
      sameHeadInspection: { status: 'CURRENT', evidence: expectedEvidence },
      reconstructedCaller: { status: 'REUSED', evidence: expectedEvidence },
      changedHeadInspection: { status: 'CURRENT', evidence: expectedEvidence },
      executionCount: 1,
      fingerprintCount: 5,
      persisted: { usable: true, evidence: expectedEvidence },
    });
  });

  it('preserves a PASS within a declared source drift budget without launching the suite', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-within-source-budget-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: 20',
        '',
      ].join('\n'),
      'utf8',
    );
    const attestedPass = attestedPassEvidence(projectRoot);
    await writeFullSuiteEvidence(projectRoot, attestedPass);
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:current',
          headSha: 'evaluation-head',
          categoryFingerprints: { ...CATEGORY_FINGERPRINTS, source: 'category:source:current' },
        },
      }),
      git: async (args) =>
        args[0] === 'diff'
          ? { exitCode: 0, stdout: 'src/a.ts\nsrc/b.ts\nsrc/c.ts\n', stderr: '' }
          : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        launches += 1;
        throw new Error('The suite must not launch for within-budget drift');
      },
      worktreeStatus: async () => '',
    });

    const evidenceBytesBeforeInspection = await readFile(
      join(projectRoot, '.pipeline', 'test-suite-evidence.json'),
      'utf8',
    );
    const inspection = await verifier.inspect();
    const evidenceBytesAfterInspection = await readFile(
      join(projectRoot, '.pipeline', 'test-suite-evidence.json'),
      'utf8',
    );
    const ensured = await verifier.ensure(inspection);
    if (inspection.status === 'PRESERVED_WITHIN_BUDGET') {
      await verifier.recordPreservation(inspection);
    }
    const persisted = await readFullSuiteEvidence(projectRoot);

    expect(evidenceBytesAfterInspection).toBe(evidenceBytesBeforeInspection);

    expect({ inspection, ensured: ensured.status, launches, persisted }).toEqual({
      inspection: {
        status: 'PRESERVED_WITHIN_BUDGET',
        evidence: {
          ...attestedPass,
          fingerprint: 'sha256:current',
          categoryFingerprints: {
            ...CATEGORY_FINGERPRINTS,
            source: 'category:source:current',
          },
          driftLedger: [
            {
              at: expect.any(String),
              headSha: 'evaluation-head',
              categories: {
                additional_inputs: 0,
                dependencies: 0,
                environment: 0,
                migrations: 0,
                project_config: 0,
                source: 3,
                test_infrastructure: 0,
                tests: 0,
              },
            },
          ],
        },
      },
      ensured: 'REUSED',
      launches: 0,
      persisted: {
        usable: true,
        evidence: {
          ...attestedPass,
          fingerprint: 'sha256:current',
          categoryFingerprints: {
            ...CATEGORY_FINGERPRINTS,
            source: 'category:source:current',
          },
          driftLedger: [
            {
              at: expect.any(String),
              headSha: 'evaluation-head',
              categories: {
                additional_inputs: 0,
                dependencies: 0,
                environment: 0,
                migrations: 0,
                project_config: 0,
                source: 3,
                test_infrastructure: 0,
                tests: 0,
              },
            },
          ],
        },
      },
    });
  });

  it('preserves a PASS when two changed categories are both within their declared budgets', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-two-category-budget-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: 2',
        '      tests: 4',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:current',
          headSha: 'two-category-head',
          categoryFingerprints: {
            ...CATEGORY_FINGERPRINTS,
            source: 'category:source:current',
            tests: 'category:tests:current',
          },
        },
      }),
      git: async (args) =>
        args[0] === 'diff'
          ? { exitCode: 0, stdout: 'src/a.ts\ntest/a.test.ts\ntest/b.test.ts\n', stderr: '' }
          : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        throw new Error('The suite must not launch for within-budget drift');
      },
      worktreeStatus: async () => '',
    });

    await expect(verifier.inspect()).resolves.toMatchObject({
      status: 'PRESERVED_WITHIN_BUDGET',
      evidence: {
        driftLedger: [
          {
            headSha: 'two-category-head',
            categories: {
              source: 1,
              tests: 2,
            },
          },
        ],
      },
    });
  });

  it('measures a second tolerated source drift cumulatively from the attested PASS', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-cumulative-source-budget-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: 20',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    const gitCalls: string[][] = [];
    let fingerprintCount = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => {
        fingerprintCount += 1;
        return {
          ok: true,
          fingerprint: {
            digest: `sha256:preserved-${fingerprintCount}`,
            headSha: `head-${fingerprintCount}`,
            categoryFingerprints: {
              ...CATEGORY_FINGERPRINTS,
              source: `category:source:${fingerprintCount}`,
            },
          },
        };
      },
      git: async (args) => {
        gitCalls.push(args);
        if (args[0] === 'diff') {
          const pathCount = gitCalls.filter(([command]) => command === 'diff').length === 1 ? 15 : 19;
          return {
            exitCode: 0,
            stdout: Array.from({ length: pathCount }, (_, index) => `src/${index}.ts`).join('\n'),
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      execute: async () => {
        throw new Error('The suite must not launch for cumulative within-budget drift');
      },
      worktreeStatus: async () => '',
    });

    const first = await verifier.inspect();
    if (first.status === 'PRESERVED_WITHIN_BUDGET') {
      await verifier.recordPreservation(first);
    }
    const second = await verifier.inspect();

    expect({ first, second, gitCalls }).toEqual({
      first: expect.objectContaining({ status: 'PRESERVED_WITHIN_BUDGET' }),
      second: expect.objectContaining({
        status: 'PRESERVED_WITHIN_BUDGET',
        evidence: expect.objectContaining({
          driftLedger: [
            expect.objectContaining({ categories: expect.objectContaining({ source: 15 }) }),
            expect.objectContaining({ categories: expect.objectContaining({ source: 19 }) }),
          ],
        }),
      }),
      gitCalls: [
        ['diff', '--name-only', 'attested-head..HEAD'],
        ['status', '--porcelain'],
        ['diff', '--name-only', 'attested-head..HEAD'],
        ['status', '--porcelain'],
      ],
    });
  });

  it('reruns when cumulative source drift exceeds the budget instead of ratcheting preservation', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-ratchet-source-budget-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: 20',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    const gitCalls: string[][] = [];
    let fingerprintCount = 0;
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => {
        fingerprintCount += 1;
        return {
          ok: true,
          fingerprint: {
            digest: `sha256:ratchet-${fingerprintCount}`,
            headSha: `head-${fingerprintCount}`,
            categoryFingerprints: {
              ...CATEGORY_FINGERPRINTS,
              source: `category:source:${fingerprintCount}`,
            },
          },
        };
      },
      git: async (args) => {
        gitCalls.push(args);
        if (args[0] === 'diff') {
          const pathCount = gitCalls.filter(([command]) => command === 'diff').length === 1 ? 19 : 21;
          return {
            exitCode: 0,
            stdout: Array.from({ length: pathCount }, (_, index) => `src/${index}.ts`).join('\n'),
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const preserved = await verifier.inspect();
    const ensured = await verifier.ensure();

    expect({ preserved, ensured: ensured.status, launches, gitCalls }).toEqual({
      preserved: expect.objectContaining({ status: 'PRESERVED_WITHIN_BUDGET' }),
      ensured: 'EXECUTED',
      launches: 1,
      gitCalls: [
        ['diff', '--name-only', 'attested-head..HEAD'],
        ['status', '--porcelain'],
        ['diff', '--name-only', 'attested-head..HEAD'],
        ['status', '--porcelain'],
      ],
    });
  });

  it('reruns the same source drift when no drift budget is declared', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-absent-drift-budget-');
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:current',
          headSha: 'unbudgeted-head',
          categoryFingerprints: { ...CATEGORY_FINGERPRINTS, source: 'category:source:current' },
        },
      }),
      git: async (args) =>
        args[0] === 'diff'
          ? { exitCode: 0, stdout: 'src/a.ts\nsrc/b.ts\nsrc/c.ts\n', stderr: '' }
          : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const inspection = await verifier.inspect();
    const ensured = await verifier.ensure();

    expect({ inspection, ensured: ensured.status, launches }).toEqual({
      inspection: { status: 'STALE', reason: 'source_changed' },
      ensured: 'EXECUTED',
      launches: 1,
    });
  });

  it('resolves absent verification as aggregate mode with all-none drift bounds', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-absent-verification-resolution-');
    let resolvedTestSuite: unknown;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:absent-verification',
          headSha: 'absent-verification-head',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      execute: async ({ testSuite }) => {
        resolvedTestSuite = testSuite;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    await expect(verifier.ensure()).resolves.toMatchObject({ status: 'EXECUTED' });

    expect((resolvedTestSuite as { verification: unknown }).verification).toEqual(DEFAULT_TEST_SUITE_VERIFICATION);
  });

  it('reruns one source-path drift without verification using the existing stale reason', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-absent-verification-source-drift-');
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:source-drift',
          headSha: 'source-drift-head',
          categoryFingerprints: { ...CATEGORY_FINGERPRINTS, source: 'category:source:drifted' },
        },
      }),
      git: async (args) =>
        args[0] === 'diff'
          ? { exitCode: 0, stdout: 'src/changed.ts\n', stderr: '' }
          : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const inspection = await verifier.inspect();
    const ensured = await verifier.ensure();

    expect({ inspection, ensured: ensured.status, launches }).toEqual({
      inspection: { status: 'STALE', reason: 'source_changed' },
      ensured: 'EXECUTED',
      launches: 1,
    });
  });

  it('reuses fingerprint-identical evidence without executing when verification is absent', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-absent-verification-reuse-');
    const evidence = attestedPassEvidence(projectRoot);
    await writeFullSuiteEvidence(projectRoot, evidence);
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: evidence.fingerprint,
          headSha: 'reused-head',
          categoryFingerprints: evidence.categoryFingerprints,
        },
      }),
      execute: async () => {
        launches += 1;
        throw new Error('Fingerprint-identical evidence must be reused');
      },
      worktreeStatus: async () => '',
    });

    await expect(verifier.ensure()).resolves.toEqual({ status: 'REUSED', evidence });
    expect(launches).toBe(0);
  });

  it('never appends a drift-ledger entry for absent verification configuration', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-absent-verification-ledger-');
    const evidence = attestedPassEvidence(projectRoot);
    await writeFullSuiteEvidence(projectRoot, evidence);
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:ledger-source-drift',
          headSha: 'ledger-source-drift-head',
          categoryFingerprints: { ...CATEGORY_FINGERPRINTS, source: 'category:source:drifted' },
        },
      }),
      git: async (args) =>
        args[0] === 'diff'
          ? { exitCode: 0, stdout: 'src/changed.ts\n', stderr: '' }
          : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        throw new Error('A stale inspection must not execute the suite');
      },
      worktreeStatus: async () => '',
    });

    await expect(verifier.inspect()).resolves.toEqual({
      status: 'STALE',
      reason: 'source_changed',
    });
    await expect(readFullSuiteEvidence(projectRoot)).resolves.toEqual({
      usable: true,
      evidence,
    });
  });

  it('reruns source drift that exceeds its declared budget with the measured count and bound', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-exhausted-source-budget-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: 5',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:source-exhausted',
          headSha: 'source-exhausted-head',
          categoryFingerprints: { ...CATEGORY_FINGERPRINTS, source: 'category:source:current' },
        },
      }),
      git: async (args) =>
        args[0] === 'diff'
          ? {
              exitCode: 0,
              stdout: Array.from({ length: 6 }, (_, index) => `src/${index}.ts`).join('\n'),
              stderr: '',
            }
          : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const inspection = await verifier.inspect();
    const ensured = await verifier.ensure();

    expect({
      inspection,
      ensured: ensured.status,
      freshness: ensured.status === 'EXECUTED' ? ensured.freshness : undefined,
      launches,
    }).toEqual({
      inspection: {
        status: 'STALE',
        reason: 'drift_budget_exceeded',
        category: 'source',
        count: 6,
        bound: 5,
      },
      ensured: 'EXECUTED',
      freshness: {
        status: 'STALE',
        reason: 'drift_budget_exceeded',
        category: 'source',
        count: 6,
        bound: 5,
      },
      launches: 1,
    });
  });

  it('starts a new drift epoch when an exhausted source budget reruns and passes', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-reset-drift-epoch-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: 5',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, {
      ...attestedPassEvidence(projectRoot),
      driftLedger: [
        {
          at: '2026-08-29T09:00:00.000Z',
          headSha: 'previous-epoch-head',
          categories: {
            additional_inputs: 0,
            dependencies: 0,
            environment: 0,
            migrations: 0,
            project_config: 0,
            source: 3,
            test_infrastructure: 0,
            tests: 0,
          },
        },
      ],
    });
    const gitCalls: string[][] = [];
    let passedRerun = false;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: passedRerun ? 'sha256:post-rerun' : 'sha256:exhausted',
          headSha: passedRerun ? 'post-rerun-head' : 'rerun-head',
          categoryFingerprints: {
            ...CATEGORY_FINGERPRINTS,
            source: passedRerun ? 'category:source:post-rerun' : 'category:source:exhausted',
          },
        },
      }),
      git: async (args) => {
        gitCalls.push(args);
        if (args[0] === 'diff') {
          return {
            exitCode: 0,
            stdout: passedRerun
              ? 'src/post-rerun.ts\n'
              : Array.from({ length: 6 }, (_, index) => `src/${index}.ts`).join('\n'),
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      execute: async () => {
        passedRerun = true;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const rerun = await verifier.ensure();
    const evidenceAfterRerun = await readFullSuiteEvidence(projectRoot);
    const postRerunInspection = await verifier.inspect();

    expect({ rerun, evidenceAfterRerun, postRerunInspection, gitCalls }).toEqual({
      rerun: expect.objectContaining({
        status: 'EXECUTED',
        evidence: expect.objectContaining({
          provenanceHeadSha: 'rerun-head',
          driftLedger: [],
        }),
      }),
      evidenceAfterRerun: {
        usable: true,
        evidence: expect.objectContaining({
          provenanceHeadSha: 'rerun-head',
          driftLedger: [],
        }),
      },
      postRerunInspection: expect.objectContaining({
        status: 'PRESERVED_WITHIN_BUDGET',
        evidence: expect.objectContaining({
          provenanceHeadSha: 'rerun-head',
          driftLedger: [
            expect.objectContaining({
              headSha: 'post-rerun-head',
              categories: expect.objectContaining({ source: 1 }),
            }),
          ],
        }),
      }),
      gitCalls: [
        ['diff', '--name-only', 'attested-head..HEAD'],
        ['status', '--porcelain'],
        ['diff', '--name-only', 'rerun-head..HEAD'],
        ['status', '--porcelain'],
      ],
    });
  });

  it('preserves source drift exactly at its declared budget bound', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-source-budget-boundary-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: 5',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:source-boundary',
          headSha: 'source-boundary-head',
          categoryFingerprints: { ...CATEGORY_FINGERPRINTS, source: 'category:source:current' },
        },
      }),
      git: async (args) =>
        args[0] === 'diff'
          ? {
              exitCode: 0,
              stdout: Array.from({ length: 5 }, (_, index) => `src/${index}.ts`).join('\n'),
              stderr: '',
            }
          : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        throw new Error('The suite must not launch for drift at the declared bound');
      },
      worktreeStatus: async () => '',
    });

    await expect(verifier.inspect()).resolves.toMatchObject({
      status: 'PRESERVED_WITHIN_BUDGET',
      evidence: {
        driftLedger: [
          expect.objectContaining({
            headSha: 'source-boundary-head',
            categories: expect.objectContaining({ source: 5 }),
          }),
        ],
      },
    });
  });

  it.each([
    { category: 'dependencies', path: 'package-lock.json' },
    { category: 'migrations', path: 'db/migrations/001.sql' },
    { category: 'environment', path: '.pipeline/test-suite-environment.key' },
    { category: 'project_config', path: '.ai-conductor/config.yml' },
  ] as const)('reruns unbudgetable $category drift regardless of other declared budget', async ({ category, path }) => {
    const projectRoot = await makeConfiguredProject(`full-suite-unbudgetable-${category}-`);
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: unlimited',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: `sha256:unbudgetable-${category}`,
          headSha: `unbudgetable-${category}-head`,
          categoryFingerprints: {
            ...CATEGORY_FINGERPRINTS,
            [category]: `category:${category}:current`,
          },
        },
      }),
      git: async (args) =>
        args[0] === 'diff' ? { exitCode: 0, stdout: path, stderr: '' } : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const inspection = await verifier.inspect();
    const ensured = await verifier.ensure();

    expect({
      inspection,
      ensured: ensured.status,
      freshness: ensured.status === 'EXECUTED' ? ensured.freshness : undefined,
      launches,
    }).toEqual({
      inspection: {
        status: 'STALE',
        reason: 'unbudgetable_drift',
        category,
        count: 1,
        bound: 'none',
      },
      ensured: 'EXECUTED',
      freshness: {
        status: 'STALE',
        reason: 'unbudgetable_drift',
        category,
        count: 1,
        bound: 'none',
      },
      launches: 1,
    });
  });

  it('reruns mixed drift using the category whose bound is exceeded', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-mixed-exhausted-budget-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: 5',
        '      tests: 5',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:mixed-exhausted',
          headSha: 'mixed-exhausted-head',
          categoryFingerprints: {
            ...CATEGORY_FINGERPRINTS,
            source: 'category:source:current',
            tests: 'category:tests:current',
          },
        },
      }),
      git: async (args) =>
        args[0] === 'diff'
          ? {
              exitCode: 0,
              stdout: [
                ...Array.from({ length: 3 }, (_, index) => `src/${index}.ts`),
                ...Array.from({ length: 6 }, (_, index) => `test/${index}.test.ts`),
              ].join('\n'),
              stderr: '',
            }
          : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const inspection = await verifier.inspect();
    const ensured = await verifier.ensure();

    expect({
      inspection,
      ensured: ensured.status,
      freshness: ensured.status === 'EXECUTED' ? ensured.freshness : undefined,
      launches,
    }).toEqual({
      inspection: {
        status: 'STALE',
        reason: 'drift_budget_exceeded',
        category: 'tests',
        count: 6,
        bound: 5,
      },
      ensured: 'EXECUTED',
      freshness: {
        status: 'STALE',
        reason: 'drift_budget_exceeded',
        category: 'tests',
        count: 6,
        bound: 5,
      },
      launches: 1,
    });
  });

  it('reruns an unlisted budgetable category using the default none bound', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-default-budget-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: 5',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:default-budget',
          headSha: 'default-budget-head',
          categoryFingerprints: { ...CATEGORY_FINGERPRINTS, tests: 'category:tests:current' },
        },
      }),
      git: async (args) =>
        args[0] === 'diff'
          ? { exitCode: 0, stdout: 'test/a.test.ts', stderr: '' }
          : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const inspection = await verifier.inspect();
    const ensured = await verifier.ensure();

    expect({
      inspection,
      ensured: ensured.status,
      freshness: ensured.status === 'EXECUTED' ? ensured.freshness : undefined,
      launches,
    }).toEqual({
      inspection: {
        status: 'STALE',
        reason: 'drift_budget_exceeded',
        category: 'tests',
        count: 1,
        bound: 'none',
      },
      ensured: 'EXECUTED',
      freshness: {
        status: 'STALE',
        reason: 'drift_budget_exceeded',
        category: 'tests',
        count: 1,
        bound: 'none',
      },
      launches: 1,
    });
  });

  it('fails closed when a fingerprint-only environment drift is not represented by measured paths', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-unaccounted-environment-drift-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: unlimited',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:unaccounted-environment',
          headSha: 'unaccounted-environment-head',
          categoryFingerprints: {
            ...CATEGORY_FINGERPRINTS,
            environment: 'category:environment:current',
          },
        },
      }),
      git: async (args) =>
        args[0] === 'diff' ? { exitCode: 0, stdout: 'src/a.ts', stderr: '' } : { exitCode: 0, stdout: '', stderr: '' },
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const inspection = await verifier.inspect();
    const ensured = await verifier.ensure();

    expect({
      inspection,
      ensured: ensured.status,
      freshness: ensured.status === 'EXECUTED' ? ensured.freshness : undefined,
      launches,
    }).toEqual({
      inspection: {
        status: 'STALE',
        reason: 'unbudgetable_drift',
        category: 'environment',
        count: 0,
        bound: 'none',
      },
      ensured: 'EXECUTED',
      freshness: {
        status: 'STALE',
        reason: 'unbudgetable_drift',
        category: 'environment',
        count: 0,
        bound: 'none',
      },
      launches: 1,
    });
  });

  it.each([
    {
      name: 'the attested provenance SHA cannot be resolved',
      git: async (args: string[]) =>
        args[0] === 'diff'
          ? { exitCode: 128, stdout: '', stderr: 'fatal: bad object attested-head' }
          : { exitCode: 0, stdout: '', stderr: '' },
    },
    {
      name: 'Git fails while measuring the worktree',
      git: async (args: string[]) =>
        args[0] === 'diff'
          ? { exitCode: 0, stdout: 'src/a.ts\n', stderr: '' }
          : { exitCode: 1, stdout: '', stderr: 'fatal: status failed' },
    },
  ])('reruns rather than preserving when $name', async ({ git }) => {
    const projectRoot = await makeConfiguredProject('full-suite-indeterminate-drift-');
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  command: node suite.mjs --all',
        '  verification:',
        '    drift_budget:',
        '      source: unlimited',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFullSuiteEvidence(projectRoot, attestedPassEvidence(projectRoot));
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:indeterminate-current',
          headSha: 'indeterminate-evaluation-head',
          categoryFingerprints: { ...CATEGORY_FINGERPRINTS, source: 'category:source:current' },
        },
      }),
      git,
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const inspection = await verifier.inspect();
    const ensured = await verifier.ensure();

    expect({
      inspection,
      ensured: ensured.status,
      freshness: ensured.status === 'EXECUTED' ? ensured.freshness : undefined,
      launches,
    }).toEqual({
      inspection: { status: 'STALE', reason: 'drift_measurement_indeterminate' },
      ensured: 'EXECUTED',
      freshness: { status: 'STALE', reason: 'drift_measurement_indeterminate' },
      launches: 1,
    });
  });

  it('reruns prior-version evidence with a version-staleness reason', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-prior-version-evidence-');
    await writeProjectFile(
      projectRoot,
      '.pipeline/test-suite-evidence.json',
      JSON.stringify({ version: 3, outcome: 'PASS' }),
    );
    let launches = 0;
    const verifier = new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:version-current',
          headSha: 'version-evaluation-head',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-08-29T10:00:00.000Z',
          endedAt: '2026-08-29T10:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'all suites passed\n',
          stderr: '',
        };
      },
      worktreeStatus: async () => '',
    });

    const inspection = await verifier.inspect();
    const ensured = await verifier.ensure();

    expect({
      inspection,
      ensured: ensured.status,
      freshness: ensured.status === 'EXECUTED' ? ensured.freshness : undefined,
      launches,
    }).toEqual({
      inspection: { status: 'STALE', reason: 'evidence_version_stale' },
      ensured: 'EXECUTED',
      freshness: { status: 'STALE', reason: 'evidence_version_stale' },
      launches: 1,
    });
  });

  it('classifies the complete mutation matrix and reruns only content-stale inputs', async () => {
    const mutationCases: Array<{
      name: string;
      mutate: (projectRoot: string) => Promise<void>;
      environment?: NodeJS.ProcessEnv;
      reason?: string;
    }> = [
      {
        name: 'source',
        reason: 'source_changed',
        mutate: (root) => writeProjectFile(root, 'src/app.ts', 'export const value = 2;\n'),
      },
      {
        name: 'tests',
        reason: 'tests_changed',
        mutate: (root) => writeProjectFile(root, 'test/app.test.ts', 'test("changed", () => {});\n'),
      },
      {
        name: 'project config',
        reason: 'project_config_changed',
        mutate: async (root) => {
          const path = join(root, '.ai-conductor/config.yml');
          await writeFile(path, `${await readFile(path, 'utf8')}# changed\n`, 'utf8');
        },
      },
      {
        name: 'package lock',
        reason: 'dependencies_changed',
        mutate: (root) => writeProjectFile(root, 'package-lock.json', '{"lockfileVersion":4}\n'),
      },
      {
        name: 'requirements.txt',
        reason: 'dependencies_changed',
        mutate: (root) => writeProjectFile(root, 'requirements.txt', 'pytest==8.1.0\n'),
      },
      {
        name: 'migration',
        reason: 'migrations_changed',
        mutate: (root) => writeProjectFile(root, 'db/migrations/001.sql', 'CREATE TABLE two;\n'),
      },
      {
        name: 'test infrastructure',
        reason: 'test_infrastructure_changed',
        mutate: (root) => writeProjectFile(root, 'test/setup.ts', 'export const setup = 2;\n'),
      },
      {
        name: 'declared ignored input',
        reason: 'additional_inputs_changed',
        mutate: (root) => writeProjectFile(root, 'private/state.bin', 'private state two\n'),
      },
      {
        name: 'declared environment',
        reason: 'environment_changed',
        environment: { PATH: '/fixture/bin', SUITE_MODE: 'second' },
        mutate: async () => undefined,
      },
      {
        name: 'mixed docs and code',
        reason: 'source_changed',
        mutate: async (root) => {
          await writeProjectFile(root, 'README.md', '# changed docs\n');
          await writeProjectFile(root, 'src/app.ts', 'export const value = 3;\n');
        },
      },
      {
        name: 'docs only',
        mutate: (root) => writeProjectFile(root, 'README.md', '# changed docs only\n'),
      },
    ];
    const observed: unknown[] = [];

    for (const testCase of mutationCases) {
      const projectRoot = await makeFingerprintProject();
      let launches = 0;
      const createVerifier = (environment: NodeJS.ProcessEnv) =>
        new FullSuiteVerifier({
          projectRoot,
          environment,
          execute: async () => {
            launches += 1;
            return {
              ok: true,
              command: 'node suite.mjs --all',
              cwd: projectRoot,
              startedAt: '2026-07-25T17:00:00.000Z',
              endedAt: '2026-07-25T17:00:01.000Z',
              durationMs: 1_000,
              exitCode: 0,
              stdout: 'all suites passed\n',
              stderr: '',
            };
          },
        });
      const initialEnvironment = { PATH: '/fixture/bin', SUITE_MODE: 'first' };
      const baseline = await createVerifier(initialEnvironment).ensure();
      await testCase.mutate(projectRoot);
      const verifier = createVerifier(testCase.environment ?? initialEnvironment);
      const inspection = await verifier.inspect();
      const ensured = await verifier.ensure();
      const freshness = 'freshness' in ensured ? ensured.freshness : undefined;

      observed.push({
        name: testCase.name,
        baseline: baseline.status,
        inspection: inspection.status === 'STALE' ? `${inspection.status}:${inspection.reason}` : inspection.status,
        ensured: ensured.status,
        freshness,
        launches,
      });
    }

    expect(observed).toEqual(
      mutationCases.map((testCase) =>
        testCase.name === 'docs only'
          ? {
              name: testCase.name,
              baseline: 'EXECUTED',
              inspection: 'CURRENT',
              ensured: 'REUSED',
              freshness: undefined,
              launches: 1,
            }
          : {
              name: testCase.name,
              baseline: 'EXECUTED',
              inspection: `STALE:${testCase.reason}`,
              ensured: 'EXECUTED',
              freshness: { status: 'STALE', reason: testCase.reason },
              launches: 2,
            },
      ),
    );
  });

  it('reuses a matching fingerprint without rerunning or rewriting its evidence', async () => {
    const projectRoot = await makeFingerprintProject();
    let executions = 0;
    const createVerifier = () =>
      new FullSuiteVerifier({
        projectRoot,
        environment: { SUITE_MODE: 'unchanged' },
        execute: async () => {
          executions += 1;
          return {
            ok: true,
            command: 'node suite.mjs --all',
            cwd: projectRoot,
            startedAt: '2026-08-03T00:00:00.000Z',
            endedAt: '2026-08-03T00:00:01.000Z',
            durationMs: 1_000,
            exitCode: 0,
            stdout: 'all suites passed\n',
            stderr: '',
          };
        },
      });

    const first = await createVerifier().ensure();
    const evidencePath = join(projectRoot, '.pipeline', 'test-suite-evidence.json');
    const bytesBeforeReuse = await readFile(evidencePath);
    const reused = await createVerifier().ensure();

    expect({
      statuses: [first.status, reused.status],
      executions,
      evidenceBytesUnchanged: (await readFile(evidencePath)).equals(bytesBeforeReuse),
    }).toEqual({
      statuses: ['EXECUTED', 'REUSED'],
      executions: 1,
      evidenceBytesUnchanged: true,
    });
  });

  it('reuses proof when suite execution writes only git-ignored coverage output', async () => {
    const projectRoot = await makeFingerprintProject();
    const sourcePath = join(projectRoot, 'src/app.ts');
    const wiringPath = join(projectRoot, '.ai-conductor/config.yml');
    await writeFile(join(projectRoot, '.gitignore'), 'private/*.bin\n.pipeline/\ncoverage/\n', 'utf8');
    await execa('git', ['add', '.gitignore'], { cwd: projectRoot });
    await execa('git', ['commit', '-q', '-m', 'ignore coverage output'], {
      cwd: projectRoot,
    });
    const [sourceBefore, wiringBefore] = await Promise.all([readFile(sourcePath), readFile(wiringPath)]);
    let executions = 0;
    const createVerifier = () =>
      new FullSuiteVerifier({
        projectRoot,
        environment: { SUITE_MODE: 'coverage' },
        execute: async () => {
          executions += 1;
          await writeProjectFile(projectRoot, 'coverage/coverage-final.json', '{"src/app.ts":{"lines":{"pct":100}}}\n');
          return {
            ok: true,
            command: 'node suite.mjs --all',
            cwd: projectRoot,
            startedAt: '2026-07-29T12:00:00.000Z',
            endedAt: '2026-07-29T12:00:01.000Z',
            durationMs: 1_000,
            exitCode: 0,
            stdout: 'all suites passed\n',
            stderr: '',
          };
        },
      });

    const first = await createVerifier().ensure();
    const second = await createVerifier().ensure();
    const [sourceAfter, wiringAfter, coverage, ignored] = await Promise.all([
      readFile(sourcePath),
      readFile(wiringPath),
      readFile(join(projectRoot, 'coverage/coverage-final.json'), 'utf8'),
      execa('git', ['check-ignore', 'coverage/coverage-final.json'], {
        cwd: projectRoot,
      }),
    ]);

    expect({
      statuses: [first.status, second.status],
      executions,
      coverage,
      ignored: ignored.stdout,
      sourceBytesUnchanged: sourceAfter.equals(sourceBefore),
      wiringBytesUnchanged: wiringAfter.equals(wiringBefore),
    }).toEqual({
      statuses: ['EXECUTED', 'REUSED'],
      executions: 1,
      coverage: '{"src/app.ts":{"lines":{"pct":100}}}\n',
      ignored: 'coverage/coverage-final.json',
      sourceBytesUnchanged: true,
      wiringBytesUnchanged: true,
    });
  });

  it('reports multiple changed input categories in deterministic order', async () => {
    const projectRoot = await makeFingerprintProject();
    let launches = 0;
    const createVerifier = () =>
      new FullSuiteVerifier({
        projectRoot,
        environment: { SUITE_MODE: 'first' },
        execute: async () => {
          launches += 1;
          return {
            ok: true,
            command: 'node suite.mjs --all',
            cwd: projectRoot,
            startedAt: '2026-07-25T17:00:00.000Z',
            endedAt: '2026-07-25T17:00:01.000Z',
            durationMs: 1_000,
            exitCode: 0,
            stdout: 'all suites passed\n',
            stderr: '',
          };
        },
      });
    await createVerifier().ensure();
    await writeProjectFile(projectRoot, 'src/app.ts', 'export const value = 4;\n');
    await writeProjectFile(projectRoot, 'requirements.txt', 'pytest==9.0.0\n');

    const inspection = await createVerifier().inspect();
    const ensured = await createVerifier().ensure();

    expect({
      inspection,
      ensured: ensured.status,
      freshness: 'freshness' in ensured ? ensured.freshness : undefined,
      launches,
    }).toEqual({
      inspection: {
        status: 'STALE',
        reason: 'multiple_categories_changed',
        changedCategories: ['dependencies', 'source'],
      },
      ensured: 'EXECUTED',
      freshness: {
        status: 'STALE',
        reason: 'multiple_categories_changed',
        changedCategories: ['dependencies', 'source'],
      },
      launches: 2,
    });
  });

  it('attributes simultaneous source and environment changes across verifier instances', async () => {
    const projectRoot = await makeFingerprintProject();
    let launches = 0;
    const createVerifier = (suiteMode: string) =>
      new FullSuiteVerifier({
        projectRoot,
        environment: { PATH: '/fixture/bin', SUITE_MODE: suiteMode },
        execute: async () => {
          launches += 1;
          return {
            ok: true,
            command: 'node suite.mjs --all',
            cwd: projectRoot,
            startedAt: '2026-07-25T17:00:00.000Z',
            endedAt: '2026-07-25T17:00:01.000Z',
            durationMs: 1_000,
            exitCode: 0,
            stdout: 'all suites passed\n',
            stderr: '',
          };
        },
      });
    await createVerifier('first').ensure();
    await writeProjectFile(projectRoot, 'src/app.ts', 'export const value = 5;\n');

    const inspection = await createVerifier('second').inspect();
    const ensured = await createVerifier('second').ensure();

    expect({
      inspection,
      ensured: ensured.status,
      freshness: 'freshness' in ensured ? ensured.freshness : undefined,
      launches,
    }).toEqual({
      inspection: {
        status: 'STALE',
        reason: 'multiple_categories_changed',
        changedCategories: ['environment', 'source'],
      },
      ensured: 'EXECUTED',
      freshness: {
        status: 'STALE',
        reason: 'multiple_categories_changed',
        changedCategories: ['environment', 'source'],
      },
      launches: 2,
    });
  });

  it('treats deletion of the private environment key as environment-only staleness', async () => {
    const projectRoot = await makeFingerprintProject();
    const environment = { PATH: '/fixture/bin', SUITE_MODE: 'stable' };
    const execute = async () => ({
      ok: true as const,
      command: 'node suite.mjs --all',
      cwd: projectRoot,
      startedAt: '2026-07-25T17:00:00.000Z',
      endedAt: '2026-07-25T17:00:01.000Z',
      durationMs: 1_000,
      exitCode: 0 as const,
      stdout: 'all suites passed\n',
      stderr: '',
    });
    await new FullSuiteVerifier({ projectRoot, environment, execute }).ensure();
    await rm(join(projectRoot, '.pipeline/test-suite-environment.key'));

    await expect(new FullSuiteVerifier({ projectRoot, environment, execute }).inspect()).resolves.toEqual({
      status: 'STALE',
      reason: 'environment_changed',
    });
  });

  it('reruns once and replaces every computable unusable evidence state', async () => {
    const states: Array<{
      name: string;
      reason: string;
      arrange: (projectRoot: string) => Promise<void>;
    }> = [
      { name: 'missing', reason: 'missing', arrange: async () => undefined },
      {
        name: 'previous FAIL',
        reason: 'not_pass',
        arrange: (projectRoot) =>
          writeFullSuiteEvidence(projectRoot, {
            version: FULL_SUITE_EVIDENCE_VERSION,
            outcome: 'FAIL',
            reason: 'nonzero_exit',
            fingerprint: 'sha256:current',
            provenanceHeadSha: 'head-before',
            command: 'node suite.mjs --all',
            workingDirectory: projectRoot,
            startedAt: '2026-07-25T16:59:00.000Z',
            endedAt: '2026-07-25T16:59:01.000Z',
            durationMs: 1_000,
            exitCode: 7,
            signal: null,
            stdout: '',
            stderr: 'failed\n',
          }),
      },
      {
        name: 'corrupt',
        reason: 'corrupt',
        arrange: (root) => writeProjectFile(root, '.pipeline/test-suite-evidence.json', '{'),
      },
      {
        name: 'unsupported',
        reason: 'evidence_version_stale',
        arrange: (root) =>
          writeProjectFile(
            root,
            '.pipeline/test-suite-evidence.json',
            JSON.stringify({ version: 999, outcome: 'PASS' }),
          ),
      },
      {
        name: 'incomplete',
        reason: 'incomplete_write',
        arrange: (root) => writeProjectFile(root, '.pipeline/.test-suite-evidence.crashed.tmp', 'partial'),
      },
    ];
    const observed: unknown[] = [];

    for (const state of states) {
      const projectRoot = await makeConfiguredProject('full-suite-verifier-state-');
      await state.arrange(projectRoot);
      let launches = 0;
      const verifier = new FullSuiteVerifier({
        projectRoot,
        fingerprint: async () => ({
          ok: true,
          fingerprint: {
            digest: 'sha256:current',
            headSha: 'head-current',
            categoryFingerprints: CATEGORY_FINGERPRINTS,
          },
        }),
        execute: async () => {
          launches += 1;
          return {
            ok: true,
            command: 'node suite.mjs --all',
            cwd: projectRoot,
            startedAt: '2026-07-25T17:00:00.000Z',
            endedAt: '2026-07-25T17:00:01.000Z',
            durationMs: 1_000,
            exitCode: 0,
            stdout: 'passed\n',
            stderr: '',
          };
        },
      });

      const result = await verifier.ensure();
      observed.push({
        name: state.name,
        result: result.status,
        freshness: 'freshness' in result ? result.freshness : undefined,
        launches,
        persisted: await readFullSuiteEvidence(projectRoot),
      });
    }

    expect(observed).toEqual(
      states.map((state) => ({
        name: state.name,
        result: 'EXECUTED',
        freshness: { status: 'STALE', reason: state.reason },
        launches: 1,
        persisted: {
          usable: true,
          evidence: expect.objectContaining({
            outcome: 'PASS',
            fingerprint: 'sha256:current',
            provenanceHeadSha: 'head-current',
          }),
        },
      })),
    );
  });

  it('preserves an active foreign evidence temp while replacing incomplete evidence', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-foreign-temp-');
    const foreignTemporary = join(projectRoot, '.pipeline/.test-suite-evidence.foreign-writer.tmp');
    await writeProjectFile(projectRoot, '.pipeline/.test-suite-evidence.foreign-writer.tmp', 'active foreign writer');
    let launches = 0;
    const result = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:current',
          headSha: 'head-current',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      execute: async () => {
        launches += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-07-25T17:00:00.000Z',
          endedAt: '2026-07-25T17:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'passed\n',
          stderr: '',
        };
      },
    }).ensure();

    expect({
      result: result.status,
      freshness: 'freshness' in result ? result.freshness : undefined,
      foreignTemporary: await readFile(foreignTemporary, 'utf8').catch(() => null),
      persisted: await readFullSuiteEvidence(projectRoot),
      launches,
    }).toMatchObject({
      result: 'EXECUTED',
      freshness: { status: 'STALE', reason: 'incomplete_write' },
      foreignTemporary: 'active foreign writer',
      persisted: { usable: true, evidence: { outcome: 'PASS' } },
      launches: 1,
    });
  });

  it('fails closed with actionable reasons when freshness or persistence is indeterminate', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-verifier-indeterminate-');
    let launches = 0;
    const execution = async () => {
      launches += 1;
      return {
        ok: true as const,
        command: 'node suite.mjs --all',
        cwd: projectRoot,
        startedAt: '2026-07-25T17:00:00.000Z',
        endedAt: '2026-07-25T17:00:01.000Z',
        durationMs: 1_000,
        exitCode: 0 as const,
        stdout: 'passed\n',
        stderr: '',
      };
    };
    const fingerprintFailure = await new FullSuiteVerifier({
      projectRoot,
      execute: execution,
      fingerprint: async () => ({
        ok: false,
        reason: {
          code: 'input_read_failed',
          message: 'Unable to hash verification input: src/app.ts',
          path: 'src/app.ts',
        },
      }),
    }).ensure();
    const readFailure = await new FullSuiteVerifier({
      projectRoot,
      execute: execution,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:current',
          headSha: 'head-current',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      readEvidence: async () => ({ usable: false, reason: 'io_error' }),
    } as ConstructorParameters<typeof FullSuiteVerifier>[0]).ensure();
    const writeFailureRoot = await makeConfiguredProject('full-suite-verifier-write-failure-');
    const writeFailure = await new FullSuiteVerifier({
      projectRoot: writeFailureRoot,
      execute: execution,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:current',
          headSha: 'head-current',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      writeEvidence: async () => {
        throw new Error('fixture write failure');
      },
    } as ConstructorParameters<typeof FullSuiteVerifier>[0]).ensure();
    const invalidConfigRoot = await makeConfiguredProject('full-suite-verifier-invalid-');
    await writeProjectFile(invalidConfigRoot, '.ai-conductor/config.yml', 'test_suite:\n  command: ""\n');
    const invalidConfig = await new FullSuiteVerifier({
      projectRoot: invalidConfigRoot,
      execute: execution,
    }).ensure();
    const preflightWriteRoot = await mkdtemp(join(tmpdir(), 'full-suite-preflight-write-'));
    scratches.push(preflightWriteRoot);
    const preflightWriteFailure = await new FullSuiteVerifier({
      projectRoot: preflightWriteRoot,
      writeEvidence: async () => {
        throw new Error('fixture preflight write failure');
      },
    } as ConstructorParameters<typeof FullSuiteVerifier>[0]).ensure();
    const preflightReadRoot = await mkdtemp(join(tmpdir(), 'full-suite-preflight-read-'));
    scratches.push(preflightReadRoot);
    const preflightReadFailure = await new FullSuiteVerifier({
      projectRoot: preflightReadRoot,
      writeEvidence: async () => undefined,
      readEvidence: async () => {
        throw new Error('fixture preflight read failure');
      },
    } as ConstructorParameters<typeof FullSuiteVerifier>[0]).ensure();

    expect({
      fingerprintFailure,
      readFailure,
      writeFailure,
      invalidConfig,
      preflightWriteFailure,
      preflightReadFailure,
      launches,
    }).toEqual({
      fingerprintFailure: {
        status: 'FAILED',
        reason: 'preflight_failed',
        message: 'Unable to hash verification input: src/app.ts',
        evidence: expect.objectContaining({
          outcome: 'FAIL',
          reason: 'preflight_failed',
          stderr: 'Unable to hash verification input: src/app.ts',
        }),
      },
      readFailure: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to read full-suite evidence',
      },
      writeFailure: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to persist full-suite PASS evidence',
        freshness: { status: 'STALE', reason: 'missing' },
      },
      invalidConfig: {
        status: 'FAILED',
        reason: 'invalid_config',
        message: expect.stringMatching(/test_suite|command/i),
        evidence: expect.objectContaining({
          outcome: 'FAIL',
          reason: 'invalid_config',
          stderr: expect.stringMatching(/test_suite|command/i),
        }),
      },
      preflightWriteFailure: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to persist full-suite preflight FAIL evidence',
      },
      preflightReadFailure: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to read persisted full-suite preflight FAIL evidence',
      },
      launches: 1,
    });
  });

  it('atomically persists every fail-closed preflight result without making it reusable', async () => {
    const secret = 'preflight-secret-value';
    const cases = [
      {
        name: 'missing config',
        reason: 'missing_config',
        message: expect.stringMatching(/config/i),
        arrange: async () => {
          const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-preflight-missing-'));
          scratches.push(projectRoot);
          return { projectRoot, options: {} };
        },
      },
      {
        name: 'invalid config',
        reason: 'invalid_config',
        message: expect.stringMatching(/test_suite|command/i),
        arrange: async () => {
          const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-preflight-invalid-'));
          scratches.push(projectRoot);
          await writeProjectFile(projectRoot, '.ai-conductor/config.yml', 'test_suite:\n  command: ""\n');
          return { projectRoot, options: {} };
        },
      },
      {
        name: 'fingerprint indeterminate',
        reason: 'preflight_failed',
        message: 'Unable to hash verification input: ',
        arrange: async () => {
          const projectRoot = await makeConfiguredProject('full-suite-preflight-fingerprint-');
          return {
            projectRoot,
            options: {
              environment: { SUITE_SECRET: secret },
              fingerprint: async () => ({
                ok: false as const,
                reason: {
                  code: 'input_read_failed' as const,
                  message: `Unable to hash verification input: ${secret}`,
                  path: 'src/app.ts',
                },
              }),
            },
          };
        },
      },
    ];
    const observed: unknown[] = [];

    for (const testCase of cases) {
      const { projectRoot, options } = await testCase.arrange();
      let launches = 0;
      const createVerifier = () =>
        new FullSuiteVerifier({
          projectRoot,
          execute: async () => {
            launches += 1;
            throw new Error('preflight failures must not execute');
          },
          ...options,
        } as ConstructorParameters<typeof FullSuiteVerifier>[0]);
      const first = await createVerifier().ensure();
      const persistedAfterFirst = await readFullSuiteEvidence(projectRoot);
      const second = await createVerifier().ensure();
      const persistedAfterSecond = await readFullSuiteEvidence(projectRoot);

      observed.push({
        name: testCase.name,
        first,
        persistedAfterFirst,
        second,
        persistedAfterSecond,
        launches,
        leaked: JSON.stringify({ first, persistedAfterFirst, second }).includes(secret),
      });
    }

    expect(observed).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        first: {
          status: 'FAILED',
          reason: testCase.reason,
          message: testCase.message,
          evidence: expect.objectContaining({
            outcome: 'FAIL',
            reason: testCase.reason,
            fingerprint: null,
            provenanceHeadSha: null,
            stderr: testCase.message,
          }),
        },
        persistedAfterFirst: {
          usable: false,
          reason: 'not_pass',
          evidence: expect.objectContaining({
            outcome: 'FAIL',
            reason: testCase.reason,
            stderr: testCase.message,
          }),
        },
        second: {
          status: 'FAILED',
          reason: testCase.reason,
          message: testCase.message,
          evidence: expect.objectContaining({
            outcome: 'FAIL',
            reason: testCase.reason,
            stderr: testCase.message,
          }),
        },
        persistedAfterSecond: {
          usable: false,
          reason: 'not_pass',
          evidence: expect.objectContaining({
            outcome: 'FAIL',
            reason: testCase.reason,
            stderr: testCase.message,
          }),
        },
        launches: 0,
        leaked: false,
      })),
    );
  });

  it('persists sanitized correlated FAIL evidence without making it reusable', async () => {
    const failures = [
      { name: 'nonzero', reason: 'nonzero_exit' as const, exitCode: 7, signal: null },
      { name: 'signal', reason: 'signal' as const, exitCode: null, signal: 'SIGTERM' as NodeJS.Signals },
    ];
    const observed: unknown[] = [];

    for (const failure of failures) {
      const projectRoot = await makeConfiguredProject('full-suite-verifier-failure-');
      const secret = `secret-${failure.name}`;
      let launches = 0;
      const verifier = new FullSuiteVerifier({
        projectRoot,
        environment: { SUITE_SECRET: secret },
        fingerprint: async () => ({
          ok: true,
          fingerprint: {
            digest: 'sha256:failing',
            headSha: 'head-failing',
            categoryFingerprints: CATEGORY_FINGERPRINTS,
          },
        }),
        execute: async () => {
          launches += 1;
          return {
            ok: false,
            reason: failure.reason,
            command: 'node suite.mjs --all',
            cwd: projectRoot,
            startedAt: '2026-07-25T17:00:00.000Z',
            endedAt: '2026-07-25T17:00:01.000Z',
            durationMs: 1_000,
            exitCode: failure.exitCode,
            signal: failure.signal,
            stdout: `started ${secret}\n`,
            stderr: `failed ${secret}\n`,
          } as FullSuiteExecutionResult;
        },
      });

      const first = await verifier.ensure();
      const persisted = await readFullSuiteEvidence(projectRoot);
      const second = await verifier.ensure();
      observed.push({
        name: failure.name,
        first,
        persisted,
        second: second.status,
        launches,
        leaked: JSON.stringify({ first, persisted }).includes(secret),
      });
    }

    expect(observed).toEqual(
      failures.map((failure) => ({
        name: failure.name,
        first: {
          status: 'FAILED',
          reason: failure.reason,
          // The excerpt shows stderr only, so the dropped stdout sends the
          // reader to the complete log first.
          message:
            'Excerpt only. The complete suite output (33 bytes, every failure) is in ' +
            '.pipeline/test-suite-output.log; read it and fix every failure it lists before rerunning.\n' +
            'failed \n',
          freshness: { status: 'STALE', reason: 'missing' },
          evidence: expect.objectContaining({
            outcome: 'FAIL',
            reason: failure.reason,
            exitCode: failure.exitCode,
            signal: failure.signal,
            fingerprint: 'sha256:failing',
            provenanceHeadSha: 'head-failing',
            stdout: 'started \n',
            stderr: 'failed \n',
          }),
        },
        persisted: {
          usable: false,
          reason: 'not_pass',
          evidence: expect.objectContaining({
            outcome: 'FAIL',
            reason: failure.reason,
            exitCode: failure.exitCode,
            signal: failure.signal,
          }),
        },
        second: 'FAILED',
        launches: 2,
        leaked: false,
      })),
    );
  });

  it('executes exactly once across concurrent verifier processes for one worktree', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-verifier-processes-'));
    scratches.push(projectRoot);
    await writeProjectFile(projectRoot, '.gitignore', '.pipeline/\n');
    await writeProjectFile(
      projectRoot,
      '.ai-conductor/config.yml',
      'test_suite:\n  command: node suite.mjs\n  timeout_seconds: 10\n',
    );
    await writeProjectFile(projectRoot, 'src/app.ts', 'export const value = 1;\n');
    await writeProjectFile(
      projectRoot,
      'suite.mjs',
      [
        "import { mkdir, writeFile } from 'node:fs/promises';",
        "import { setTimeout as delay } from 'node:timers/promises';",
        "await mkdir('.pipeline/launches', { recursive: true });",
        "await writeFile(`.pipeline/launches/${process.pid}`, 'launched');",
        'await delay(250);',
        "console.log('all suites passed');",
        '',
      ].join('\n'),
    );
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: projectRoot });
    await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: projectRoot });
    await execa('git', ['config', 'user.name', 'Test'], { cwd: projectRoot });
    await execa('git', ['add', '.'], { cwd: projectRoot });
    await execa('git', ['commit', '-q', '-m', 'fixture'], { cwd: projectRoot });

    const resultPaths = [join(projectRoot, '.pipeline/caller-1.json'), join(projectRoot, '.pipeline/caller-2.json')];
    const invoke = (resultPath: string) =>
      execa(process.execPath, ['--import', TSX_LOADER, CONCURRENT_ENSURE_FIXTURE, projectRoot, resultPath], {
        cwd: CONDUCTOR_ROOT,
      });
    await Promise.all(resultPaths.map(invoke));
    const results = await Promise.all(
      resultPaths.map(async (path) => JSON.parse(await readFile(path, 'utf8')) as { status: string }),
    );
    const launches = await readdir(join(projectRoot, '.pipeline/launches'));

    expect({
      statuses: results.map(({ status }) => status).sort(),
      launches: launches.length,
      persisted: await readFullSuiteEvidence(projectRoot),
    }).toMatchObject({
      statuses: ['EXECUTED', 'REUSED'],
      launches: 1,
      persisted: { usable: true, evidence: { outcome: 'PASS' } },
    });
  }, 20_000);

  it('re-resolves stale supplied inspections after lock contention before deciding to execute', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-verifier-inspected-processes-'));
    scratches.push(projectRoot);
    await writeProjectFile(projectRoot, '.gitignore', '.pipeline/\n');
    await writeProjectFile(
      projectRoot,
      '.ai-conductor/config.yml',
      'test_suite:\n  command: node suite.mjs\n  timeout_seconds: 10\n',
    );
    await writeProjectFile(projectRoot, 'src/app.ts', 'export const value = 1;\n');
    await writeProjectFile(
      projectRoot,
      'suite.mjs',
      [
        "import { mkdir, writeFile } from 'node:fs/promises';",
        "import { setTimeout as delay } from 'node:timers/promises';",
        "await mkdir('.pipeline/launches', { recursive: true });",
        "await writeFile(`.pipeline/launches/${process.pid}`, 'launched');",
        'await delay(250);',
        "console.log('all suites passed');",
        '',
      ].join('\n'),
    );
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: projectRoot });
    await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: projectRoot });
    await execa('git', ['config', 'user.name', 'Test'], { cwd: projectRoot });
    await execa('git', ['add', '.'], { cwd: projectRoot });
    await execa('git', ['commit', '-q', '-m', 'fixture'], { cwd: projectRoot });

    const resultPaths = [
      join(projectRoot, '.pipeline/inspected-caller-1.json'),
      join(projectRoot, '.pipeline/inspected-caller-2.json'),
    ];
    const invoke = (resultPath: string) =>
      execa(
        process.execPath,
        ['--import', TSX_LOADER, CONCURRENT_ENSURE_FIXTURE, projectRoot, resultPath, '--with-inspection'],
        { cwd: CONDUCTOR_ROOT },
      );
    await Promise.all(resultPaths.map(invoke));
    const results = await Promise.all(
      resultPaths.map(async (path) => JSON.parse(await readFile(path, 'utf8')) as { status: string }),
    );
    const launches = await readdir(join(projectRoot, '.pipeline/launches'));

    expect({
      statuses: results.map(({ status }) => status).sort(),
      launches: launches.length,
      persisted: await readFullSuiteEvidence(projectRoot),
    }).toMatchObject({
      statuses: ['EXECUTED', 'REUSED'],
      launches: 1,
      persisted: { usable: true, evidence: { outcome: 'PASS' } },
    });
  }, 20_000);

  it('never displaces a replacement canonical lock during stale recovery', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-lock-replacement-');
    const lockPath = join(projectRoot, '.pipeline/test-suite.lock');
    const staleOwner = {
      version: 1,
      pid: 2_147_483_647,
      token: 'stale-owner',
      acquiredAt: '2026-07-25T12:00:00.000Z',
    };
    const replacementOwner = {
      version: 1,
      pid: process.pid,
      token: 'replacement-live-owner',
      acquiredAt: '2026-07-25T19:00:00.000Z',
    };
    await writeProjectFile(projectRoot, '.pipeline/test-suite.lock/owner.json', JSON.stringify(staleOwner));
    let executions = 0;
    const verificationOptions = {
      projectRoot,
      fingerprint: async () => ({
        ok: true as const,
        fingerprint: {
          digest: 'sha256:current',
          headSha: 'head-current',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      execute: async () => {
        executions += 1;
        return {
          ok: true as const,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-07-25T19:00:00.000Z',
          endedAt: '2026-07-25T19:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0 as const,
          stdout: 'passed\n',
          stderr: '',
        };
      },
    };
    const racingResult = await new FullSuiteVerifier({
      ...verificationOptions,
      lock: {
        waitTimeoutMs: 0,
        processIsLive: () => {
          rmSync(lockPath, { recursive: true });
          mkdirSync(lockPath, { recursive: true });
          writeFileSync(join(lockPath, 'owner.json'), `${JSON.stringify(replacementOwner)}\n`, 'utf8');
          return false;
        },
      },
    }).ensure();
    const canonicalOwner = await readFile(join(lockPath, 'owner.json'), 'utf8')
      .then((serialized) => JSON.parse(serialized))
      .catch(() => null);
    const blockedResult = await new FullSuiteVerifier({
      ...verificationOptions,
      lock: { waitTimeoutMs: 0, processOwnsRecordedLock: () => true },
    }).ensure();

    expect({ racingResult, canonicalOwner, blockedResult, executions }).toEqual({
      // Losing the recovery race waits on the replacement owner (here with a
      // zero wait budget) instead of failing as an internal error.
      racingResult: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to acquire full-suite verification lock within 0ms',
      },
      canonicalOwner: replacementOwner,
      blockedResult: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to acquire full-suite verification lock within 0ms',
      },
      executions: 0,
    });
  });

  it('rechecks a PASS published just after a lock-contention timeout', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-contention-publication-');
    await writeProjectFile(
      projectRoot,
      '.pipeline/test-suite.lock/owner.json',
      JSON.stringify({
        version: 1,
        pid: process.pid,
        token: 'live-owner',
        acquiredAt: '2026-09-30T12:00:00.000Z',
      }),
    );
    const evidence = attestedPassEvidence(projectRoot);
    let now = 0;
    let reads = 0;

    const result = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true as const,
        fingerprint: {
          digest: evidence.fingerprint,
          headSha: evidence.provenanceHeadSha,
          categoryFingerprints: evidence.categoryFingerprints,
        },
      }),
      readEvidence: async () => {
        reads += 1;
        return reads === 1
          ? { usable: false as const, reason: 'missing' as const }
          : { usable: true as const, evidence };
      },
      lock: {
        waitTimeoutMs: 1,
        clock: () => now,
        wait: async () => {
          now = 1;
        },
        processOwnsRecordedLock: () => true,
      },
    }).ensure();

    expect({ result, reads }).toEqual({
      result: { status: 'REUSED', evidence },
      reads: 2,
    });
  });

  it('reclaims orphaned recovery claims while recovering a dead full-suite owner', async () => {
    const now = Date.parse('2026-09-07T12:00:00.000Z');
    const cases = [
      {
        name: 'dead-process claim',
        claim: JSON.stringify({
          version: 1,
          pid: 2_147_483_646,
          token: 'dead-recoverer',
          claimedAt: '2026-09-07T11:59:59.999Z',
        }),
        claimMtime: now,
      },
      {
        name: 'stale unparseable claim',
        claim: 'not json',
        claimMtime: now - 1_000,
      },
    ];

    for (const testCase of cases) {
      const projectRoot = await makeConfiguredProject(`full-suite-orphaned-${testCase.name}-`);
      const lockPath = join(projectRoot, '.pipeline/test-suite.lock');
      const claimPath = join(lockPath, 'recovery.json');
      await writeProjectFile(
        lockPath,
        'owner.json',
        JSON.stringify({
          version: 1,
          pid: 2_147_483_647,
          token: 'dead-owner',
          acquiredAt: '2026-09-07T11:00:00.000Z',
        }),
      );
      await writeFile(claimPath, testCase.claim, 'utf8');
      await utimes(claimPath, new Date(testCase.claimMtime), new Date(testCase.claimMtime));
      let executions = 0;

      const result = await new FullSuiteVerifier({
        projectRoot,
        fingerprint: async () => ({
          ok: true as const,
          fingerprint: {
            digest: `sha256:orphaned-${testCase.name}`,
            headSha: 'orphaned-head',
            categoryFingerprints: CATEGORY_FINGERPRINTS,
          },
        }),
        execute: async () => {
          executions += 1;
          return {
            ok: true as const,
            command: 'node suite.mjs --all',
            cwd: projectRoot,
            startedAt: '2026-09-07T12:00:00.000Z',
            endedAt: '2026-09-07T12:00:01.000Z',
            durationMs: 1_000,
            exitCode: 0 as const,
            stdout: 'passed\n',
            stderr: '',
          };
        },
        lock: {
          waitTimeoutMs: 0,
          clock: () => now,
          processIsLive: () => false,
          unownedStaleMs: 100,
        },
      }).ensure();

      expect({
        result: result.status,
        executions,
        lockExists: await readdir(join(projectRoot, '.pipeline')).then((entries) =>
          entries.includes('test-suite.lock'),
        ),
      }).toEqual({ result: 'EXECUTED', executions: 1, lockExists: false });
    }
  });

  it('keeps a replacement recovery claim when it changes after orphan classification', async () => {
    const now = Date.parse('2026-09-07T12:00:00.000Z');
    const projectRoot = await makeConfiguredProject('full-suite-replacement-recovery-claim-');
    const lockPath = join(projectRoot, '.pipeline/test-suite.lock');
    const claimPath = join(lockPath, 'recovery.json');
    const orphanClaim = JSON.stringify({
      version: 1,
      pid: 2_147_483_646,
      token: 'dead-recoverer',
      claimedAt: '2026-09-07T11:59:59.999Z',
    });
    const replacementClaim = JSON.stringify({
      version: 1,
      pid: 22,
      token: 'live-recoverer',
      claimedAt: '2026-09-07T12:00:00.000Z',
    });
    await writeProjectFile(
      lockPath,
      'owner.json',
      JSON.stringify({
        version: 1,
        pid: 2_147_483_647,
        token: 'dead-owner',
        acquiredAt: '2026-09-07T11:00:00.000Z',
      }),
    );
    await writeFile(claimPath, orphanClaim, 'utf8');
    let executions = 0;

    const result = await new FullSuiteVerifier({
      projectRoot,
      execute: async () => {
        executions += 1;
        throw new Error('must not execute while a replacement claim holds the lock');
      },
      lock: {
        waitTimeoutMs: 0,
        clock: () => now,
        processIsLive: (pid) => {
          if (pid === 2_147_483_646) writeFileSync(claimPath, replacementClaim, 'utf8');
          return pid === 22;
        },
      },
    }).ensure();

    expect({ result, executions, claim: await readFile(claimPath, 'utf8') }).toEqual({
      result: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to acquire full-suite verification lock within 0ms',
      },
      executions: 0,
      claim: replacementClaim,
    });

    // This fixture intentionally leaves the replacement claimant holding the
    // lock. Remove that completed fixture state before the shared scratch-root
    // cleanup so it cannot race a recursive parent removal in a busy suite.
    await rm(lockPath, { recursive: true, force: true });
  });

  it('takes a vanished orphaned recovery claim only once during stale-lock recovery', async () => {
    const now = Date.parse('2026-09-07T12:00:00.000Z');
    const projectRoot = await makeConfiguredProject('full-suite-vanished-recovery-claim-');
    const lockPath = join(projectRoot, '.pipeline/test-suite.lock');
    const claimPath = join(lockPath, 'recovery.json');
    await writeProjectFile(
      lockPath,
      'owner.json',
      JSON.stringify({
        version: 1,
        pid: 2_147_483_647,
        token: 'dead-owner',
        acquiredAt: '2026-09-07T11:00:00.000Z',
      }),
    );
    await writeFile(
      claimPath,
      JSON.stringify({
        version: 1,
        pid: 2_147_483_646,
        token: 'vanishing-recoverer',
        claimedAt: '2026-09-07T11:59:59.999Z',
      }),
      'utf8',
    );
    let executions = 0;
    const livenessProbes: number[] = [];

    const result = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true as const,
        fingerprint: {
          digest: 'sha256:vanished-recovery-claim',
          headSha: 'vanished-recovery-claim-head',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      execute: async () => {
        executions += 1;
        return {
          ok: true as const,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-09-07T12:00:00.000Z',
          endedAt: '2026-09-07T12:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0 as const,
          stdout: 'passed\n',
          stderr: '',
        };
      },
      lock: {
        waitTimeoutMs: 0,
        clock: () => now,
        processIsLive: (pid) => {
          livenessProbes.push(pid);
          if (pid === 2_147_483_646) rmSync(claimPath);
          return false;
        },
      },
    }).ensure();

    expect({
      result: result.status,
      executions,
      livenessProbes,
      lockExists: await readdir(join(projectRoot, '.pipeline')).then((entries) => entries.includes('test-suite.lock')),
    }).toEqual({
      result: 'EXECUTED',
      executions: 1,
      livenessProbes: [2_147_483_647, 2_147_483_646],
      lockExists: false,
    });
  });

  it('fails closed when recovery-claim classification cannot probe liveness', async () => {
    const now = Date.parse('2026-09-07T12:00:00.000Z');
    const projectRoot = await makeConfiguredProject('full-suite-recovery-claim-probe-failure-');
    const lockPath = join(projectRoot, '.pipeline/test-suite.lock');
    const claimPath = join(lockPath, 'recovery.json');
    const existingClaim = JSON.stringify({
      version: 1,
      pid: 2_147_483_646,
      token: 'unprobeable-recoverer',
      claimedAt: '2026-09-07T11:59:59.999Z',
    });
    await writeProjectFile(
      lockPath,
      'owner.json',
      JSON.stringify({
        version: 1,
        pid: 2_147_483_647,
        token: 'dead-owner',
        acquiredAt: '2026-09-07T11:00:00.000Z',
      }),
    );
    await writeFile(claimPath, existingClaim, 'utf8');
    let executions = 0;
    let inspections = 0;

    const result = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => {
        inspections += 1;
        return {
          ok: false as const,
          reason: {
            code: 'git_enumeration_failed',
            message: 'lock-classification failure must not inspect the suite',
          },
        };
      },
      execute: async () => {
        executions += 1;
        throw new Error('must not execute after a recovery-claim probe failure');
      },
      lock: {
        waitTimeoutMs: 0,
        clock: () => now,
        processIsLive: (pid) => {
          if (pid === 2_147_483_646) throw new Error('liveness denied');
          return false;
        },
      },
    }).ensure();

    expect({
      result,
      executions,
      inspections,
      claim: await readFile(claimPath, 'utf8'),
    }).toEqual({
      result: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to verify full-suite recovery claim liveness: liveness denied',
      },
      executions: 0,
      inspections: 0,
      claim: existingClaim,
    });
  });

  it('keeps a live recovery claim exclusive until lock acquisition times out', async () => {
    const now = Date.parse('2026-09-07T12:00:00.000Z');
    const projectRoot = await makeConfiguredProject('full-suite-live-recovery-claim-');
    const lockPath = join(projectRoot, '.pipeline/test-suite.lock');
    const claimPath = join(lockPath, 'recovery.json');
    const existingClaim = JSON.stringify({
      version: 1,
      pid: 22,
      token: 'live-recoverer',
      claimedAt: '2026-09-07T11:59:59.999Z',
    });
    await writeProjectFile(
      lockPath,
      'owner.json',
      JSON.stringify({
        version: 1,
        pid: 2_147_483_647,
        token: 'dead-owner',
        acquiredAt: '2026-09-07T11:00:00.000Z',
      }),
    );
    await writeFile(claimPath, existingClaim, 'utf8');
    await utimes(claimPath, new Date(now), new Date(now));
    let executions = 0;

    const result = await new FullSuiteVerifier({
      projectRoot,
      execute: async () => {
        executions += 1;
        throw new Error('must not execute while a live recovery claim holds the lock');
      },
      lock: {
        waitTimeoutMs: 0,
        clock: () => now,
        processIsLive: (pid) => pid === 22,
      },
    }).ensure();

    expect({
      result,
      executions,
      claim: await readFile(claimPath, 'utf8'),
    }).toEqual({
      result: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to acquire full-suite verification lock within 0ms',
      },
      executions: 0,
      claim: existingClaim,
    });
  });

  it('keeps a fresh unparseable recovery claim exclusive without renaming it', async () => {
    const now = Date.parse('2026-09-07T12:00:00.000Z');
    const projectRoot = await makeConfiguredProject('full-suite-fresh-unparseable-recovery-claim-');
    const lockPath = join(projectRoot, '.pipeline/test-suite.lock');
    const claimPath = join(lockPath, 'recovery.json');
    const existingClaim = 'not json';
    await writeProjectFile(
      lockPath,
      'owner.json',
      JSON.stringify({
        version: 1,
        pid: 2_147_483_647,
        token: 'dead-owner',
        acquiredAt: '2026-09-07T11:00:00.000Z',
      }),
    );
    await writeFile(claimPath, existingClaim, 'utf8');
    await utimes(claimPath, new Date(now), new Date(now));
    let executions = 0;

    const result = await new FullSuiteVerifier({
      projectRoot,
      execute: async () => {
        executions += 1;
        throw new Error('must not execute while an unparseable recovery claim is fresh');
      },
      lock: {
        waitTimeoutMs: 0,
        clock: () => now,
        processIsLive: () => false,
        unownedStaleMs: 100,
      },
    }).ensure();

    expect({
      result,
      executions,
      claim: await readFile(claimPath, 'utf8'),
      lockEntries: await readdir(lockPath),
    }).toEqual({
      result: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to acquire full-suite verification lock within 0ms',
      },
      executions: 0,
      claim: existingClaim,
      lockEntries: ['owner.json', 'recovery.json'],
    });
  });

  it('executes exactly once when two verifiers contend over an orphaned lock', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-orphaned-lock-processes-'));
    scratches.push(projectRoot);
    await writeProjectFile(projectRoot, '.gitignore', '.pipeline/\n');
    await writeProjectFile(
      projectRoot,
      '.ai-conductor/config.yml',
      'test_suite:\n  command: node suite.mjs\n  timeout_seconds: 10\n',
    );
    await writeProjectFile(projectRoot, 'src/app.ts', 'export const value = 1;\n');
    await writeProjectFile(
      projectRoot,
      'suite.mjs',
      [
        "import { mkdir, writeFile } from 'node:fs/promises';",
        "import { setTimeout as delay } from 'node:timers/promises';",
        "await mkdir('.pipeline/launches', { recursive: true });",
        "await writeFile(`.pipeline/launches/${process.pid}`, 'launched');",
        'await delay(250);',
        "console.log('all suites passed');",
        '',
      ].join('\n'),
    );
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: projectRoot });
    await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: projectRoot });
    await execa('git', ['config', 'user.name', 'Test'], { cwd: projectRoot });
    await execa('git', ['add', '.'], { cwd: projectRoot });
    await execa('git', ['commit', '-q', '-m', 'fixture'], { cwd: projectRoot });
    await writeProjectFile(
      projectRoot,
      '.pipeline/test-suite.lock/owner.json',
      JSON.stringify({
        version: 1,
        pid: 2_147_483_647,
        token: 'orphaned-owner',
        acquiredAt: '2026-09-07T11:00:00.000Z',
      }),
    );

    const resultPaths = [
      join(projectRoot, '.pipeline/orphaned-caller-1.json'),
      join(projectRoot, '.pipeline/orphaned-caller-2.json'),
    ];
    const invoke = (resultPath: string) =>
      execa(process.execPath, ['--import', TSX_LOADER, CONCURRENT_ENSURE_FIXTURE, projectRoot, resultPath], {
        cwd: CONDUCTOR_ROOT,
      });
    await Promise.all(resultPaths.map(invoke));
    const results = await Promise.all(
      resultPaths.map(async (path) => JSON.parse(await readFile(path, 'utf8')) as { status: string }),
    );
    const launches = await readdir(join(projectRoot, '.pipeline/launches'));

    expect({
      statuses: results.map(({ status }) => status).sort(),
      launches: launches.length,
      persisted: await readFullSuiteEvidence(projectRoot),
    }).toMatchObject({
      statuses: ['EXECUTED', 'REUSED'],
      launches: 1,
      persisted: { usable: true, evidence: { outcome: 'PASS' } },
    });
  }, 20_000);

  it('recovers a provably dead owner but refuses a live verification lock', async () => {
    const makeLockedProject = async (pid: number, token: string) => {
      const projectRoot = await makeConfiguredProject('full-suite-verifier-lock-');
      await writeProjectFile(
        projectRoot,
        '.pipeline/test-suite.lock/owner.json',
        JSON.stringify({
          version: 1,
          pid,
          token,
          acquiredAt: '2026-07-25T12:00:00.000Z',
        }),
      );
      return projectRoot;
    };
    let executions = 0;
    const verifier = (projectRoot: string) =>
      new FullSuiteVerifier({
        projectRoot,
        fingerprint: async () => ({
          ok: true,
          fingerprint: {
            digest: 'sha256:current',
            headSha: 'head-current',
            categoryFingerprints: CATEGORY_FINGERPRINTS,
          },
        }),
        execute: async () => {
          executions += 1;
          return {
            ok: true,
            command: 'node suite.mjs --all',
            cwd: projectRoot,
            startedAt: '2026-07-25T18:00:00.000Z',
            endedAt: '2026-07-25T18:00:01.000Z',
            durationMs: 1_000,
            exitCode: 0,
            stdout: 'passed\n',
            stderr: '',
          };
        },
        lock: {
          waitTimeoutMs: 0,
          wait: async () => undefined,
          // A live owner whose instance cannot be disproved (including an
          // unavailable platform identity probe) must remain protected.
          processOwnsRecordedLock: () => true,
        },
      } as ConstructorParameters<typeof FullSuiteVerifier>[0]);
    const staleRoot = await makeLockedProject(2_147_483_647, 'stale-owner');
    const staleResult = await verifier(staleRoot).ensure();
    const staleLockEntries = await readdir(join(staleRoot, '.pipeline'));
    const liveRoot = await makeLockedProject(process.pid, 'live-owner');
    const liveResult = await verifier(liveRoot).ensure();
    const uncertainRoot = await makeLockedProject(process.pid, 'uncertain-owner');
    const uncertainResult = await new FullSuiteVerifier({
      projectRoot: uncertainRoot,
      execute: async () => {
        executions += 1;
        throw new Error('must not execute while lock ownership is uncertain');
      },
      lock: {
        waitTimeoutMs: 0,
        processIsLive: () => {
          throw new Error('liveness probe denied');
        },
      },
    } as ConstructorParameters<typeof FullSuiteVerifier>[0]).ensure();

    expect({
      staleResult: staleResult.status,
      staleLockRemains: staleLockEntries.includes('test-suite.lock'),
      liveResult,
      uncertainResult,
      executions,
    }).toEqual({
      staleResult: 'EXECUTED',
      staleLockRemains: false,
      liveResult: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to acquire full-suite verification lock within 0ms',
      },
      uncertainResult: {
        status: 'FAILED',
        reason: 'internal_error',
        message: 'Unable to verify full-suite lock owner liveness: liveness probe denied',
      },
      executions: 1,
    });
  });

  it('recovers a stale lock when its PID is live but cannot be its recorded owner instance', async () => {
    const projectRoot = await makeConfiguredProject('full-suite-lock-reused-pid-');
    await writeProjectFile(
      projectRoot,
      '.pipeline/test-suite.lock/owner.json',
      JSON.stringify({
        version: 1,
        // A process in another PID namespace (or a PID-reuse successor) can
        // make this numeric PID look live without being the lock owner.
        pid: process.pid,
        token: 'dead-owner-instance',
        acquiredAt: '2026-07-25T12:00:00.000Z',
      }),
    );
    let executions = 0;

    const result = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'sha256:current',
          headSha: 'head-current',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      execute: async () => {
        executions += 1;
        return {
          ok: true,
          command: 'node suite.mjs --all',
          cwd: projectRoot,
          startedAt: '2026-07-25T18:00:00.000Z',
          endedAt: '2026-07-25T18:00:01.000Z',
          durationMs: 1_000,
          exitCode: 0,
          stdout: 'passed\n',
          stderr: '',
        };
      },
      lock: {
        waitTimeoutMs: 0,
        processIsLive: () => true,
        // This is intentionally a stronger identity check than signal-0:
        // the observed live PID cannot be the instance recorded in owner.json.
        processOwnsRecordedLock: () => false,
      },
    } as ConstructorParameters<typeof FullSuiteVerifier>[0]).ensure();

    expect({ result: result.status, executions }).toEqual({
      result: 'EXECUTED',
      executions: 1,
    });
  });

  it('writes v5 zero-attempt evidence and names a later missing entry directory before any launch', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'full-suite-list-preflight-'));
    scratches.push(projectRoot);
    await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
    await mkdir(join(projectRoot, 'packages/first'), { recursive: true });
    await writeFile(
      join(projectRoot, '.ai-conductor/config.yml'),
      [
        'test_suite:',
        '  commands:',
        '    - command: npm run first',
        '      working_directory: packages/first',
        '    - command: npm run later',
        '      working_directory: packages/missing',
        '',
      ].join('\n'),
    );
    let launches = 0;
    const result = await new FullSuiteVerifier({
      projectRoot,
      fingerprint: async () => ({
        ok: true,
        fingerprint: {
          digest: 'list-preflight',
          headSha: 'head',
          categoryFingerprints: CATEGORY_FINGERPRINTS,
        },
      }),
      execute: async (options) =>
        executeFullSuite({
          ...options,
          runner: async () => {
            launches += 1;
            return { exitCode: 0, stdout: '', stderr: '' };
          },
        }),
    }).ensure();
    expect({ result, launches }).toMatchObject({
      result: {
        status: 'FAILED',
        reason: 'preflight_failed',
        message: expect.stringContaining('test_suite.commands[1].working_directory'),
        evidence: { version: 5, plannedEntryCount: 2, failedEntryIndex: null, entries: [] },
      },
      launches: 0,
    });
  });
});
