// Covers: task:2, task:3, task:4, task:5, task:14, task:rem-prd-audit-rem-prd-audit-S5-2
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';

import { Conductor } from '../test-conductor.js';
import type { StepRunner, StepRunOptions } from '../../src/engine/conductor.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import { readState, writeState } from '../../src/engine/state.js';
import { persistAsBuiltVerdict } from '../../src/engine/as-built-verdict-store.js';
import { persistPrdAuditVerdict } from '../../src/engine/prd-audit-verdict-store.js';
import { readKickbackLedger } from '../../src/engine/kickback-ledger.js';
import { persistFixtureProjectedRemediationPlan } from './remediation-plan-fixtures.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { leafBranchFor } from '../../src/engine/feature-branch-identity.js';
import { makeGitRunner } from '../../src/engine/rebase.js';
import { verdictProducedByRun } from '../../src/engine/gate-code-validity.js';
import { readRouteRecord } from '../../src/engine/routing/route-record-store.js';
import { closureRefFor } from '../../src/engine/routing/routing-refs.js';
import { parseRoundId } from '../../src/engine/routing/route-types.js';
import { writeSliceTopologyFixture } from './slice-topology-fixture.js';
import type { AsBuiltPolicy } from '../../src/engine/as-built-policy.js';
import type { ConductState, ConductorEvent, StepName } from '../../src/types/index.js';

const AS_BUILT_POLICY: AsBuiltPolicy = {
  reachability: { enabled: true, reason: 'fixture' },
  planGap: { enabled: true, reason: 'fixture' },
  adrCompliance: { enabled: false, reason: 'fixture' },
  diagramDrift: { enabled: false, reason: 'fixture' },
};

const fixtures: string[] = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture(): Promise<{ dir: string; statePath: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'validation-group-handshake-retry-'));
  fixtures.push(dir);
  const statePath = join(dir, 'conduct-state.json');
  const state: Record<string, unknown> = {};
  for (const step of ALL_STEPS) {
    if (step.name === 'manual_test') break;
    state[step.name] = 'done';
  }
  Object.assign(state, {
    complexity_tier: 'M',
    track: 'product',
    feature_desc: 'validation-group-handshake-retry',
    build_review: 'done',
    rebase: 'done',
    finish: 'done',
  });
  await writeState(statePath, state as ConductState);
  await mkdir(join(dir, '.pipeline'), { recursive: true });
  await writeFile(
    join(dir, '.pipeline/task-status.json'),
    JSON.stringify({ tasks: [{ id: '1', status: 'completed' }] }),
  );
  return { dir, statePath };
}

async function writePrdPass(dir: string, options?: StepRunOptions, codeStamp = 'fixture-head'): Promise<void> {
  await persistPrdAuditVerdict(
    dir,
    {
      complete: true,
      judgment: {
        version: 'v1',
        criterionJudgments: [
          {
            criterion: { storyId: '1', ordinal: 1 },
            criterionId: 'S1.1',
            grade: 'PASS',
            evidence: 'fixture:1',
            rationale: 'fixture current verdict',
            requirementAssociations: [],
            evidenceTaskIds: [],
          },
        ],
        noOwnerObservations: [],
      },
      diagnostics: [],
      recordedDispositions: [],
    },
    { attemptId: options?.runId ?? 'fixture-run', codeStamp },
  );
}

/** A scoped replay result without the combined inventory is deliberately not
 * reusable.  The validation join, rather than the mocked provider result,
 * owns the refusal. */
async function writeScopedPrdPassWithoutCoverage(dir: string, options?: StepRunOptions): Promise<void> {
  await persistPrdAuditVerdict(
    dir,
    {
      complete: true,
      judgment: {
        version: 'v1',
        criterionJudgments: [
          {
            criterion: { storyId: '1', ordinal: 1 },
            criterionId: 'S1.1',
            grade: 'PASS',
            evidence: 'fixture: scoped pass without coverage',
            rationale: 'fixture',
            requirementAssociations: [],
            evidenceTaskIds: [],
          },
        ],
        noOwnerObservations: [],
      },
      diagnostics: [],
      recordedDispositions: [],
      assignment: {
        version: 1,
        units: [
          {
            criterionId: 'S1.1',
            sealedTextDigest: `sha256:${'a'.repeat(64)}`,
            requirementAssociations: [],
            taskEvidence: [],
            dependencies: [],
          },
        ],
      },
    },
    { attemptId: options?.runId ?? 'fixture-run', codeStamp: 'fixture-head' },
  );
}

async function writePrdFixable(dir: string, options?: StepRunOptions): Promise<void> {
  await persistPrdAuditVerdict(
    dir,
    {
      complete: true,
      judgment: {
        version: 'v1',
        criterionJudgments: [
          {
            criterion: { storyId: '1', ordinal: 1 },
            criterionId: 'S1.1',
            grade: 'FIXABLE',
            evidence: 'fixture: repair remains required',
            rationale: 'fixture current fixable verdict',
            requirementAssociations: [],
            evidenceTaskIds: ['1'],
            ownerTaskId: '1',
          },
        ],
        noOwnerObservations: [],
      },
      diagnostics: [],
      recordedDispositions: [],
    },
    { attemptId: options?.runId ?? 'fixture-run', codeStamp: 'fixture-head' },
  );
}

async function writeAsBuiltPass(dir: string, options?: StepRunOptions, codeStamp: string | null = null): Promise<void> {
  await persistAsBuiltVerdict(
    dir,
    {
      version: 'v2',
      verdict: 'APPROVED',
      reachability: [],
      driftNotes: [],
    },
    { attemptId: options?.runId ?? 'fixture-run', codeStamp, policy: AS_BUILT_POLICY },
  );
}

async function seedRoutedTasklessFixture(dir: string): Promise<void> {
  await execa('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  await execa('git', ['config', 'user.name', 'Test User'], { cwd: dir });
  await writeFile(join(dir, 'README.md'), '# fixture\n');
  await execa('git', ['add', 'README.md'], { cwd: dir });
  await execa('git', ['commit', '-q', '-m', 'fixture: initialize'], { cwd: dir });
  await execa('git', ['branch', leafBranchFor('validation-group-handshake-retry')], { cwd: dir });
  await execa('git', ['update-ref', closureRefFor('validation-group-handshake-retry', parseChildId(1)!), 'HEAD'], {
    cwd: dir,
  });
  await Promise.all([
    mkdir(join(dir, '.pipeline', 'children', '1'), { recursive: true }),
    mkdir(join(dir, '.ai-conductor'), { recursive: true }),
  ]);
  await writeFile(join(dir, '.ai-conductor', 'config.yml'), 'stacked_prs:\n  enabled: true\n  max_slices: 2\n');
  await writeSliceTopologyFixture(dir, {
    slug: 'validation-group-handshake-retry',
    sliceMembership: { taskSlices: { '1': 1, '2': 2 }, titles: ['first', 'leaf'] },
    storyOwnership: { S1: 1, S2: 2 },
  });
}

describe('validation-group dispatch handshake retries', () => {
  // Covers: task:14
  it('keeps a scoped PRD pass with missing combined replay coverage out of the validation join', async () => {
    const { dir, statePath } = await fixture();
    const emitter = new ConductorEventEmitter();
    const gateVerdicts: Extract<ConductorEvent, { type: 'gate_verdict' }>[] = [];
    emitter.on('gate_verdict', (event) => {
      if (event.type === 'gate_verdict') gateVerdicts.push(event);
    });
    const runner: StepRunner = {
      run: vi.fn(async (step, _state, options) => {
        if (step === 'manual_test') {
          await writeFile(
            join(dir, '.pipeline/manual-test-results.md'),
            '# Results\n\n| Story | Result |\n|--|--|\n| s1 | PASS |\n',
          );
        } else if (step === 'prd_audit') {
          await writeScopedPrdPassWithoutCoverage(dir, options);
        } else if (step === 'architecture_review_as_built') {
          await writeAsBuiltPass(dir, options);
        }
        return { success: true };
      }),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: emitter,
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      config: { gate_code_validity: { enabled: false }, defaults: { max_retries: 1 } },
    }).run();

    const state = await readState(statePath);
    expect(state.ok).toBe(true);
    if (!state.ok) throw new Error('state read failed');
    expect(state.value?.prd_audit).not.toBe('done');
    expect(gateVerdicts).toContainEqual(
      expect.objectContaining({
        step: 'prd_audit',
        satisfied: false,
        reason: 'validation join rejected incomplete scoped replay coverage',
      }),
    );
    expect(runner.run).toHaveBeenCalledWith('prd_audit', expect.anything(), expect.anything());
  });

  // Covers: task:5
  it('invalidates a PRD-audit verdict when its reviewed code revision changes', async () => {
    const { dir } = await fixture();
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await execa('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'runtime.ts'), 'export const version = 1;\n');
    await execa('git', ['add', 'src/runtime.ts'], { cwd: dir });
    await execa('git', ['commit', '-qm', 'fixture: baseline'], { cwd: dir });
    const reviewedRevision = (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await execa('git', ['remote', 'add', 'origin', dir], { cwd: dir });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', reviewedRevision], { cwd: dir });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir });
    await writePrdPass(dir, { runId: 'prior-audit' }, reviewedRevision);
    await writeFile(join(dir, 'src', 'runtime.ts'), 'export const version = 2;\n');
    await execa('git', ['add', 'src/runtime.ts'], { cwd: dir });
    await execa('git', ['commit', '-qm', 'fixture: independent code change'], { cwd: dir });

    await expect(
      verdictProducedByRun(dir, 'prd_audit', 'current-audit', { gate_code_validity: { enabled: true } }),
    ).resolves.toEqual({
      state: 'invalidated-code-stamp',
      runId: 'prior-audit',
      reason: 'gate-code-validity-rerun',
    });
  });

  it.each(['manual_test', 'architecture_review_as_built'] as const)(
    'invalidates %s evidence when its reviewed code revision changes',
    async (gate) => {
      const { dir } = await fixture();
      await execa('git', ['init', '-q', '-b', 'main'], { cwd: dir });
      await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execa('git', ['config', 'user.name', 'Test User'], { cwd: dir });
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src', 'runtime.ts'), 'export const version = 1;\n');
      await execa('git', ['add', 'src/runtime.ts'], { cwd: dir });
      await execa('git', ['commit', '-qm', 'fixture: baseline'], { cwd: dir });
      const reviewedRevision = (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
      await execa('git', ['remote', 'add', 'origin', dir], { cwd: dir });
      await execa('git', ['update-ref', 'refs/remotes/origin/main', reviewedRevision], { cwd: dir });
      await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir });

      if (gate === 'manual_test') {
        await writeFile(
          join(dir, '.pipeline/manual-test-code-stamp.json'),
          JSON.stringify({
            runId: 'prior-run',
            codeStamp: reviewedRevision,
          }),
        );
      } else {
        await writeAsBuiltPass(dir, { runId: 'prior-run' }, reviewedRevision);
      }
      await writeFile(join(dir, 'src', 'runtime.ts'), 'export const version = 2;\n');
      await execa('git', ['add', 'src/runtime.ts'], { cwd: dir });
      await execa('git', ['commit', '-qm', 'fixture: independent code change'], { cwd: dir });

      await expect(
        verdictProducedByRun(dir, gate, 'prior-run', { gate_code_validity: { enabled: true } }),
      ).resolves.toEqual({
        state: 'invalidated-code-stamp',
        runId: 'prior-run',
        reason: 'gate-code-validity-rerun',
      });
    },
  );

  it('persists a current taskless manual-test product defect and restages BUILD, test_suite, and build_review on the routed repair host', async () => {
    const { dir, statePath } = await fixture();
    await seedRoutedTasklessFixture(dir);
    await writeFile(join(dir, 'product.ts'), 'export const value = 1;\n');
    await execa('git', ['add', 'product.ts'], { cwd: dir });
    await execa('git', ['commit', '-qm', 'fixture: clean manual-test pass'], { cwd: dir });
    const baseline = (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await execa('git', ['remote', 'add', 'origin', dir], { cwd: dir });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', baseline], { cwd: dir });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir });
    await writeFile(join(dir, '.pipeline/manual-test-fail-evidence.json'), JSON.stringify({ codeStamp: baseline }));
    await writeFile(join(dir, 'product.ts'), 'export const value = 2;\n');
    await execa('git', ['add', 'product.ts'], { cwd: dir });
    await execa('git', ['commit', '-qm', 'fixture: product change before current FAIL'], { cwd: dir });
    const roundId = parseRoundId('r1');
    if (roundId === undefined) throw new Error('invalid fixture round');
    const routedHost = parseChildId(2);
    if (routedHost === undefined) throw new Error('invalid fixture child');
    await expect(readRouteRecord(dir, 'validation-group-handshake-retry', roundId)).resolves.toEqual({
      kind: 'absent',
    });

    const failRows = '| Story | Result |\n|--|--|\n| s1 | FAIL |\n| s2 | FAIL |';
    const runner: StepRunner = {
      run: vi.fn(async (step, _state, options) => {
        if (step === 'manual_test') {
          await writeFile(join(dir, '.pipeline/manual-test-results.md'), `# Results\n\n${failRows}\n`);
        } else if (step === 'prd_audit') {
          await writePrdPass(dir, options, (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim());
        } else if (step === 'architecture_review_as_built') {
          await writeAsBuiltPass(dir, options);
        } else if (step === 'build') {
          return { success: false, output: 'stop after routed receipt observation' };
        }
        return { success: true };
      }),
      dispatchResidueRoutingJudgement: vi.fn(async (prompt) => {
        const itemId = JSON.parse(prompt.split('\n\n').at(-1)!).items[0].itemId;
        return {
          success: true,
          output: JSON.stringify({
            version: 'v2',
            items: [{ itemId, child: 2, candidates: [2], rationale: 'fixture routes to host 2' }],
          }),
        };
      }),
    };
    const conductor = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      git: makeGitRunner(dir),
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      config: {
        gate_code_validity: { enabled: true },
        defaults: { max_retries: 1 },
        stacked_prs: { enabled: true, max_slices: 2, route_whole_feature_fixes: true },
      },
      childRegionLifecycle: {
        resolveActiveChild: async () =>
          ({
            kind: 'active',
            child: 1,
            position: 1,
            isLeaf: true,
            branch: 'feat/validation-group-handshake-retry',
          }) as never,
      },
    });

    await conductor.run();

    const stored = await readRouteRecord(dir, 'validation-group-handshake-retry', roundId);
    if (stored.kind !== 'record') throw new Error('taskless route record was not created');
    expect({
      taskless: stored.record.receipt.taskless,
      retryHint: stored.record.allocation[routedHost]?.retryHint,
    }).toEqual({
      taskless: { manual_test: 1 },
      retryHint: expect.stringMatching(/\| s1 \| FAIL \|\n\| s2 \| FAIL \|/),
    });
    expect(runner.run).toHaveBeenCalledWith('prd_audit', expect.anything(), expect.anything());
    expect(runner.run).toHaveBeenCalledWith('architecture_review_as_built', expect.anything(), expect.anything());
    const state = await readState(statePath);
    expect(state.ok && state.value).toMatchObject({
      build: 'pending',
      test_suite: 'stale',
      build_review: 'stale',
    });
  });

  it('retains valid parallel siblings while automatically rerunning a stale audit to a current verdict', async () => {
    const { dir, statePath } = await fixture();
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await execa('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'audited.ts'), 'export const value = 1;\n');
    await execa('git', ['add', 'src/audited.ts'], { cwd: dir });
    await execa('git', ['commit', '-qm', 'fixture: audited baseline'], { cwd: dir });
    const baseline = (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await execa('git', ['remote', 'add', 'origin', dir], { cwd: dir });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', baseline], { cwd: dir });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir });
    const calls: StepName[] = [];
    const events: ConductorEvent[] = [];
    const emitter = new ConductorEventEmitter();
    for (const type of ['step_retry', 'loop_halt', 'kickback'] as const)
      emitter.on(type, (event) => {
        events.push(event);
      });
    let prdAttempts = 0;
    let suiteInspections = 0;
    const fullSuiteEnsure = vi.fn(async () => ({
      status: 'EXECUTED',
      evidence: { mode: 'aggregate' },
      freshness: { reason: 'fixture-drift' },
    }));
    let firstAuditWritten: (() => void) | undefined;
    const firstAudit = new Promise<void>((resolve) => {
      firstAuditWritten = resolve;
    });
    const runner: StepRunner = {
      run: vi.fn(async (step, _state, options) => {
        calls.push(step);
        if (step === 'manual_test') {
          await writeFile(
            join(dir, '.pipeline/manual-test-results.md'),
            '# Results\n\n| Story | Result |\n|--|--|\n| s1 | PASS |\n',
          );
          await writeFile(
            join(dir, '.pipeline/manual-test-fail-evidence.json'),
            JSON.stringify({ codeStamp: (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim() }),
          );
        } else if (step === 'prd_audit') {
          prdAttempts += 1;
          await writePrdPass(dir, options, (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim());
          if (prdAttempts === 1) firstAuditWritten?.();
        } else if (step === 'architecture_review_as_built') {
          await firstAudit;
          await writeFile(join(dir, 'src', 'audited.ts'), 'export const value = 2;\n');
          await execa('git', ['add', 'src/audited.ts'], { cwd: dir });
          await execa('git', ['commit', '-qm', 'fixture: independent audited change'], { cwd: dir });
          await writeAsBuiltPass(dir, options, (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim());
        } else if (step === 'build_review') {
          await writeFile(
            join(dir, '.pipeline', 'build-review.json'),
            JSON.stringify({
              verdict: 'PASS',
              rubric: { testQuality: false },
              codeStamp: (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim(),
            }),
          );
        }
        return { success: true };
      }),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: emitter,
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      config: { gate_code_validity: { enabled: true }, defaults: { max_retries: 2 } },
      fullSuiteVerifier: {
        inspect: vi.fn(async () => {
          suiteInspections += 1;
          return suiteInspections === 1
            ? ({ status: 'STALE', reason: 'fixture-drift' } as never)
            : ({ status: 'CURRENT', evidence: {} } as never);
        }),
        ensure: fullSuiteEnsure as never,
      },
    }).run();

    expect(calls.filter((step) => step === 'prd_audit')).toHaveLength(2);
    // manual_test owns the all-runtime surface, so a sibling's product
    // commit invalidates it just as it invalidates the audited verdict.
    expect(calls.filter((step) => step === 'manual_test')).toHaveLength(2);
    expect(calls.filter((step) => step === 'architecture_review_as_built')).toHaveLength(1);
    expect(calls.filter((step) => step === 'build')).toHaveLength(0);
    expect(calls.filter((step) => step === 'build_review')).toHaveLength(1);
    expect(fullSuiteEnsure).toHaveBeenCalledOnce();
    // The rerun wrote a second, current typed audit verdict; valid siblings
    // were not relaunched while the group restaged around the changed input.
    expect(prdAttempts).toBe(2);
    expect(events.filter((event) => event.type === 'kickback')).toHaveLength(0);
  });

  // Covers: task:4
  it('routes a current manual-test FAIL written by a stale-member rerun through repaired BUILD gates', async () => {
    const { dir, statePath } = await fixture();
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await execa('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'product.ts'), 'export const value = 1;\n');
    await execa('git', ['add', 'src/product.ts'], { cwd: dir });
    await execa('git', ['commit', '-qm', 'fixture: baseline'], { cwd: dir });
    const baseline = (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await execa('git', ['remote', 'add', 'origin', dir], { cwd: dir });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', baseline], { cwd: dir });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir });

    const calls: StepName[] = [];
    const events: ConductorEvent[] = [];
    const emitter = new ConductorEventEmitter();
    for (const type of ['kickback', 'loop_halt'] as const) {
      emitter.on(type, (event) => {
        events.push(event);
      });
    }
    let manualAttempts = 0;
    let prdAttempts = 0;
    let firstManualWritten: (() => void) | undefined;
    const firstManual = new Promise<void>((resolve) => {
      firstManualWritten = resolve;
    });
    let driftCommitted: (() => void) | undefined;
    const drift = new Promise<void>((resolve) => {
      driftCommitted = resolve;
    });
    let suiteInspections = 0;
    const suiteHeads: string[] = [];
    const buildReviewHeads: string[] = [];
    let repairedHead: string | undefined;
    const fullSuiteEnsure = vi.fn(async () => ({
      status: 'EXECUTED',
      evidence: { mode: 'aggregate' },
      freshness: { reason: 'fixture drift' },
    }));
    const runner: StepRunner = {
      run: vi.fn(async (step, _state, options) => {
        calls.push(step);
        const head = async () => (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
        if (step === 'manual_test') {
          manualAttempts += 1;
          const currentHead = await head();
          const failed = manualAttempts === 2;
          await writeFile(
            join(dir, '.pipeline/manual-test-results.md'),
            `# Results\n\n| Story | Result |\n|--|--|\n| s1 | ${failed ? 'FAIL' : 'PASS'} |\n`,
          );
          await writeFile(
            join(dir, '.pipeline/manual-test-fail-evidence.json'),
            JSON.stringify(
              failed
                ? { codeStamp: currentHead, headSha: currentHead, failRows: ['| s1 | FAIL |'] }
                : { codeStamp: currentHead },
            ),
          );
          if (manualAttempts === 1) firstManualWritten?.();
        } else if (step === 'prd_audit') {
          await drift;
          prdAttempts += 1;
          await writePrdPass(dir, options, await head());
        } else if (step === 'architecture_review_as_built') {
          await firstManual;
          await writeFile(join(dir, 'src', 'product.ts'), 'export const value = 2;\n');
          await execa('git', ['add', 'src/product.ts'], { cwd: dir });
          await execa('git', ['commit', '-qm', 'fixture: sibling product drift'], { cwd: dir });
          driftCommitted?.();
          await writeAsBuiltPass(dir, options, await head());
        } else if (step === 'build_review') {
          buildReviewHeads.push(await head());
          await writeFile(
            join(dir, '.pipeline', 'build-review.json'),
            JSON.stringify({ verdict: 'PASS', rubric: { testQuality: false }, codeStamp: await head() }),
          );
        } else if (step === 'build') {
          await writeFile(join(dir, 'src', 'product.ts'), 'export const value = 3;\n');
          await execa('git', ['add', 'src/product.ts'], { cwd: dir });
          await execa('git', ['commit', '-qm', 'fixture: repair manual-test defect'], { cwd: dir });
          repairedHead = await head();
        }
        return { success: true };
      }),
    };

    const conductor = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: emitter,
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      config: { gate_code_validity: { enabled: true }, defaults: { max_retries: 2 } },
      fullSuiteVerifier: {
        inspect: vi.fn(async () => {
          suiteInspections += 1;
          return suiteInspections === 1
            ? ({ status: 'STALE', reason: 'fixture drift' } as never)
            : ({ status: 'CURRENT', evidence: {} } as never);
        }),
        ensure: vi.fn(async () => {
          suiteHeads.push((await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim());
          return fullSuiteEnsure();
        }) as never,
      },
    });
    vi.spyOn(
      conductor as unknown as { routeCurrentPrdAudit: () => Promise<{ kind: 'none' }> },
      'routeCurrentPrdAudit',
    ).mockResolvedValue({ kind: 'none' });
    await conductor.run();

    expect(manualAttempts).toBeGreaterThanOrEqual(3);
    expect(prdAttempts).toBeGreaterThanOrEqual(2);
    expect(repairedHead).toBeDefined();
    expect(calls.filter((step) => step === 'build')).toHaveLength(1);
    expect(suiteHeads.at(-1)).toBe(repairedHead);
    expect(buildReviewHeads.at(-1)).toBe(repairedHead);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'kickback',
        from: 'manual_test',
        to: 'build',
        evidence: expect.stringContaining('| s1 | FAIL |'),
      }),
    );
  });

  it('does not retain a handshake-failed sibling while restaging BUILD for stale peers', async () => {
    const { dir, statePath } = await fixture();
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await execa('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'product.ts'), 'export const value = 1;\n');
    await execa('git', ['add', 'src/product.ts'], { cwd: dir });
    await execa('git', ['commit', '-qm', 'fixture: baseline'], { cwd: dir });
    const baseline = (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await execa('git', ['remote', 'add', 'origin', dir], { cwd: dir });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', baseline], { cwd: dir });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir });

    const calls: StepName[] = [];
    let prdWritten: (() => void) | undefined;
    const firstPrd = new Promise<void>((resolve) => {
      prdWritten = resolve;
    });
    let suiteInspections = 0;
    const fullSuiteEnsure = vi.fn(async () => ({ status: 'EXECUTED', evidence: { mode: 'aggregate' } }));
    const conductor = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: {
        run: vi.fn(async (step, _state, options) => {
          calls.push(step);
          if (step === 'manual_test') {
            await writeFile(
              join(dir, '.pipeline/manual-test-results.md'),
              '| Story | Result |\n|--|--|\n| s1 | PASS |\n',
            );
            await writeFile(
              join(dir, '.pipeline/manual-test-fail-evidence.json'),
              JSON.stringify({ codeStamp: (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim() }),
            );
          } else if (step === 'prd_audit') {
            await writePrdPass(dir, options, (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim());
            prdWritten?.();
          } else if (step === 'architecture_review_as_built') {
            await firstPrd;
            if (calls.filter((candidate) => candidate === 'architecture_review_as_built').length === 1) {
              await writeFile(join(dir, 'src', 'product.ts'), 'export const value = 2;\n');
              await execa('git', ['add', 'src/product.ts'], { cwd: dir });
              await execa('git', ['commit', '-qm', 'fixture: drift'], { cwd: dir });
              await rm(join(dir, '.pipeline', 'build-review.json'), { force: true });
            }
            await writeAsBuiltPass(
              dir,
              options,
              (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim(),
            );
          } else if (step === 'build_review') {
            await writeFile(
              join(dir, '.pipeline/build-review.json'),
              JSON.stringify({
                verdict: 'PASS',
                rubric: { testQuality: false },
                codeStamp: (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim(),
              }),
            );
          }
          return { success: true };
        }),
      },
      events: new ConductorEventEmitter(),
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      config: { gate_code_validity: { enabled: true }, defaults: { max_retries: 2 } },
      fullSuiteVerifier: {
        inspect: vi.fn(async () => {
          suiteInspections += 1;
          return suiteInspections === 1
            ? ({ status: 'STALE', reason: 'fixture drift' } as never)
            : ({ status: 'CURRENT', evidence: {} } as never);
        }),
        ensure: fullSuiteEnsure as never,
      },
    });
    let asBuiltHandshakeFailures = 0;
    vi.spyOn(
      conductor as unknown as {
        verdictDispatchHandshake: (
          step: StepName,
        ) => Promise<{ done: false; routeClass: 'absent'; reason: string } | undefined>;
      },
      'verdictDispatchHandshake',
    ).mockImplementation(async (step) => {
      if (step === 'architecture_review_as_built' && asBuiltHandshakeFailures++ === 0) {
        return { done: false, routeClass: 'absent', reason: 'fixture failed as-built handshake' };
      }
      return undefined;
    });

    await conductor.run();

    // The failed handshake may not be stamped done while stale peers restage.
    // It must run again after BUILD, rather than being skipped by resume state.
    expect(calls.filter((step) => step === 'architecture_review_as_built')).toHaveLength(2);
    expect(fullSuiteEnsure).toHaveBeenCalledOnce();
    const state = await readState(statePath);
    expect(state.ok && state.value).toMatchObject({ architecture_review_as_built: 'done' });
  });

  it('does not route an exhausted stale manual-test FAIL row or restamp its code evidence', async () => {
    const { dir, statePath } = await fixture();
    await execa('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await execa('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    await writeFile(join(dir, 'product.ts'), 'export const value = 1;\n');
    await execa('git', ['add', 'product.ts'], { cwd: dir });
    await execa('git', ['commit', '-qm', 'fixture: baseline'], { cwd: dir });
    const baseline = (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await execa('git', ['remote', 'add', 'origin', dir], { cwd: dir });
    await execa('git', ['update-ref', 'refs/remotes/origin/main', baseline], { cwd: dir });
    await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir });
    const calls: StepName[] = [];
    const events: ConductorEvent[] = [];
    const emitter = new ConductorEventEmitter();
    emitter.on('kickback', (event) => {
      events.push(event);
    });
    const runner: StepRunner = {
      run: vi.fn(async (step, _state, options) => {
        calls.push(step);
        if (step === 'manual_test') {
          await writeFile(
            join(dir, '.pipeline/manual-test-results.md'),
            '| Story | Result |\n|--|--|\n| s1 | FAIL |\n',
          );
          await writeFile(
            join(dir, '.pipeline/manual-test-fail-evidence.json'),
            JSON.stringify({
              codeStamp: baseline,
              headSha: baseline,
              failRows: ['| s1 | FAIL |'],
              observedAt: Date.now(),
            }),
          );
          await writeFile(
            join(dir, '.pipeline/manual-test-code-stamp.json'),
            JSON.stringify({ codeStamp: baseline, runId: options?.runId }),
          );
        } else if (step === 'prd_audit') {
          await writeFile(join(dir, 'product.ts'), 'export const value = 2;\n');
          await execa('git', ['add', 'product.ts'], { cwd: dir });
          await execa('git', ['commit', '-qm', 'fixture: drift'], { cwd: dir });
          await writePrdPass(dir, options, baseline);
        } else if (step === 'architecture_review_as_built') {
          await writeAsBuiltPass(dir, options, baseline);
        }
        return { success: true };
      }),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: emitter,
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      config: { gate_code_validity: { enabled: true }, defaults: { max_retries: 1 } },
    }).run();

    expect(calls).not.toContain('remediate');
    expect(calls).not.toContain('build');
    expect(events).toHaveLength(0);
    await expect(readFile(join(dir, '.pipeline/HALT'), 'utf8')).resolves.toContain('produced no-verdict');
    await expect(readFile(join(dir, '.pipeline/manual-test-fail-evidence.json'), 'utf8')).resolves.toContain(baseline);
  });

  it.each(['manual_test', 'prd_audit', 'architecture_review_as_built'] as const)(
    'does not consume obsolete %s evidence and retries it exactly once with its handshake reason',
    async (member) => {
      const { dir, statePath } = await fixture();
      const retries: ConductorEvent[] = [];
      const calls: StepName[] = [];
      const emitter = new ConductorEventEmitter();
      emitter.on('step_retry', (event) => {
        retries.push(event);
      });
      const runner: StepRunner = {
        run: vi.fn(async (step) => {
          calls.push(step);
          return { success: true };
        }),
      };
      const conductor = new Conductor({
        projectRoot: dir,
        stateFilePath: statePath,
        stepRunner: runner,
        events: emitter,
        fromStep: 'manual_test',
        mode: 'auto',
        daemon: true,
        verifyArtifacts: true,
        config: { gate_code_validity: { enabled: false }, defaults: { max_retries: 2 } },
      });
      let memberHandshakeAttempts = 0;
      (
        conductor as unknown as {
          verdictDispatchHandshake(
            step: StepName,
          ): Promise<{ done: false; routeClass: 'absent'; reason: string } | undefined>;
        }
      ).verdictDispatchHandshake = async (step) => {
        if (step !== member || ++memberHandshakeAttempts > 1) return undefined;
        return { done: false, routeClass: 'absent', reason: `${member} handshake absent` };
      };

      await conductor.run();

      for (const validationMember of ['manual_test', 'prd_audit', 'architecture_review_as_built'] as const) {
        expect(calls.filter((step) => step === validationMember)).toHaveLength(validationMember === member ? 2 : 1);
      }
      expect(retries).toContainEqual(
        expect.objectContaining({
          type: 'step_retry',
          step: member,
          reason: expect.stringContaining(`${member} handshake absent`),
        }),
      );
    },
  );

  it('takes the existing evidence-failure path for a wrong PRD-audit run identity without established code drift', async () => {
    const { dir, statePath } = await fixture();
    const calls: StepName[] = [];
    const runner: StepRunner = {
      run: vi.fn(async (step, _state, options) => {
        calls.push(step);
        if (step === 'manual_test') {
          await writeFile(
            join(dir, '.pipeline/manual-test-results.md'),
            '# Results\n\n| Story | Result |\n|--|--|\n| s1 | PASS |\n',
          );
        } else if (step === 'prd_audit') {
          await writePrdPass(dir, { ...options, runId: 'wrong-run-identity' });
        } else if (step === 'architecture_review_as_built') {
          await writeAsBuiltPass(dir, options);
        }
        return { success: true };
      }),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      config: { gate_code_validity: { enabled: false }, defaults: { max_retries: 1 } },
    }).run();

    expect(calls.filter((step) => step === 'prd_audit')).toHaveLength(1);
    await expect(readFile(join(dir, '.pipeline/HALT'), 'utf8')).resolves.toContain('produced no-verdict');
    await expect(readFile(join(dir, '.pipeline/HALT.class'), 'utf8')).resolves.toBe('needs-human');
    expect(calls).not.toContain('remediate');
  });

  it('dispatches a current complete but FIXABLE prd_audit verdict once before one remediation dispatch', async () => {
    const { dir, statePath } = await fixture();
    const calls: StepName[] = [];
    await mkdir(join(dir, '.docs', 'plans'), { recursive: true });
    await writeFile(
      join(dir, '.docs', 'plans', 'validation-group-handshake-retry.md'),
      '### Task 1: Fixture repair\n\nDone when: the fixture repair is complete.\n',
    );
    const runner: StepRunner = {
      run: vi.fn(async (step, _state, options) => {
        calls.push(step);
        if (step === 'manual_test') {
          await writeFile(
            join(dir, '.pipeline/manual-test-results.md'),
            '# Results\n\n| Story | Result |\n|--|--|\n| s1 | PASS |\n',
          );
        } else if (step === 'prd_audit') {
          await writePrdFixable(dir, options);
        } else if (step === 'architecture_review_as_built') {
          await writeAsBuiltPass(dir, options);
        } else if (step === 'remediate') {
          await persistFixtureProjectedRemediationPlan(dir, options, [
            {
              id: 'S1.1',
              disposition: 'build',
              category: null,
              rationale: 'Repair the current PRD-audit gap.',
              tasks: [{ id: 'rem-s1-1', title: 'Repair the fixture gap' }],
            },
          ]);
        }
        return { success: true };
      }),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      config: { gate_code_validity: { enabled: false }, defaults: { max_retries: 1 } },
    }).run();

    // These passes are retained: the fresh PRD blocker must not re-dispatch
    // either successful sibling before following its remediation route.
    expect(calls.filter((step) => step === 'manual_test')).toHaveLength(1);
    expect(calls.filter((step) => step === 'prd_audit')).toHaveLength(1);
    expect(calls.filter((step) => step === 'architecture_review_as_built')).toHaveLength(1);
    expect(calls.filter((step) => step === 'remediate')).toHaveLength(1);
    // The current PRD blocker is restaged through that existing remediation
    // route, which makes FINISH unavailable until the repaired round passes.
    const result = await readState(statePath);
    expect(result.ok && result.value).toMatchObject({
      prd_audit: 'stale',
      finish: 'stale',
    });
    expect(calls).not.toContain('finish');
  });

  it('settles harness-only validation evidence without scheduling BUILD and retains the prior build proof', async () => {
    const { dir, statePath } = await fixture();
    const calls: StepName[] = [];
    const events: ConductorEvent[] = [];
    const emitter = new ConductorEventEmitter();
    emitter.on('parallel_completed', (event) => {
      events.push(event);
    });
    const conductor = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: {
        run: vi.fn(async (step) => {
          calls.push(step);
          return { success: true };
        }),
      },
      events: emitter,
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: false,
      config: { defaults: { max_retries: 2 } },
    });
    const handshake = vi
      .spyOn(
        conductor as unknown as {
          verdictDispatchHandshake: (step: StepName) => Promise<{ done: false; routeClass: 'absent'; reason: string }>;
        },
        'verdictDispatchHandshake',
      )
      .mockResolvedValue({ done: false, routeClass: 'absent', reason: 'missing verdict' });

    await conductor.run();

    for (const member of ['manual_test', 'prd_audit', 'architecture_review_as_built'] as const) {
      expect(calls.filter((step) => step === member)).toHaveLength(1);
    }
    expect(calls.filter((step) => step === 'prd_audit')).toHaveLength(1);
    expect(handshake.mock.calls.map(([step]) => step).sort()).toEqual([
      'architecture_review_as_built',
      'manual_test',
      'prd_audit',
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'parallel_completed',
        step: 'manual_test',
        branches: ['manual_test', 'prd_audit', 'architecture_review_as_built'],
      }),
    );
    const result = await readState(statePath);
    expect(result.ok && result.value).toMatchObject({
      manual_test: 'done',
      prd_audit: 'done',
      architecture_review_as_built: 'done',
      build: 'done',
      test_suite: 'done',
      build_review: 'done',
    });
    expect(calls).not.toContain('build');
  });

  it('observes a failed prd_audit dispatch at terminal settlement', async () => {
    const { dir, statePath } = await fixture();
    const emitter = new ConductorEventEmitter();
    const conductor = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: {
        run: vi.fn(async (step) =>
          step === 'prd_audit' ? { success: false, output: 'audit failed' } : { success: true },
        ),
      },
      events: emitter,
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      config: { gate_code_validity: { enabled: false }, defaults: { max_retries: 1 } },
    });
    const handshake = vi
      .spyOn(
        conductor as unknown as { verdictDispatchHandshake: (step: StepName) => Promise<undefined> },
        'verdictDispatchHandshake',
      )
      .mockResolvedValue(undefined);

    await conductor.run();

    expect(handshake).toHaveBeenCalledWith('prd_audit', expect.any(String), expect.any(Number), 'audit failed');
  });

  it('handshakes a successful fresh verifier pass once', async () => {
    const { dir, statePath } = await fixture();
    const conductor = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: {
        run: vi.fn(async (step, _state, options) => {
          if (step === 'manual_test') {
            await writeFile(
              join(dir, '.pipeline/manual-test-results.md'),
              '# Results\n\n| Story | Result |\n|--|--|\n| s1 | PASS |\n',
            );
          } else if (step === 'prd_audit') {
            await writePrdPass(dir, options);
          } else if (step === 'architecture_review_as_built') {
            await writeAsBuiltPass(dir, options);
          }
          return { success: true };
        }),
      },
      events: new ConductorEventEmitter(),
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      verifyArtifacts: true,
      config: { gate_code_validity: { enabled: false }, defaults: { max_retries: 1 } },
    });
    const handshake = vi
      .spyOn(
        conductor as unknown as {
          verdictDispatchHandshake: (step: StepName) => Promise<undefined>;
        },
        'verdictDispatchHandshake',
      )
      .mockResolvedValue(undefined);

    await conductor.run();

    expect(handshake.mock.calls.filter(([step]) => step === 'prd_audit')).toHaveLength(1);
  });

  it.each([2, 1])(
    'halts after %i prd_audit success-without-verdict attempt(s), retaining its satisfied validation siblings',
    async (maxRetries) => {
      const { dir, statePath } = await fixture();
      const calls: StepName[] = [];
      const events: ConductorEvent[] = [];
      const emitter = new ConductorEventEmitter();
      for (const type of ['kickback', 'loop_halt'] as const)
        emitter.on(type, (event) => {
          events.push(event);
        });
      const runner: StepRunner = {
        run: vi.fn(async (step, _state, options) => {
          calls.push(step);
          if (step === 'manual_test') {
            await writeFile(
              join(dir, '.pipeline/manual-test-results.md'),
              '# Results\n\n| Story | Result |\n|--|--|\n| s1 | PASS |\n',
            );
          } else if (step === 'prd_audit') {
            await writePrdPass(dir, options);
          } else if (step === 'architecture_review_as_built') {
            await writeAsBuiltPass(dir, options);
          }
          return { success: true };
        }),
      };
      const conductor = new Conductor({
        projectRoot: dir,
        stateFilePath: statePath,
        stepRunner: runner,
        events: emitter,
        fromStep: 'manual_test',
        mode: 'auto',
        daemon: true,
        verifyArtifacts: true,
        config: { gate_code_validity: { enabled: false }, defaults: { max_retries: maxRetries } },
      });
      const commitStateChanges = vi.spyOn(
        conductor as unknown as {
          commitStateChanges: (state: ConductState, name: string, changes: Record<string, unknown>) => Promise<void>;
        },
        'commitStateChanges',
      );
      vi.spyOn(
        conductor as unknown as {
          verdictDispatchHandshake: (step: StepName) => Promise<
            | {
                done: false;
                routeClass: 'absent';
                reason: string;
              }
            | undefined
          >;
        },
        'verdictDispatchHandshake',
      ).mockImplementation(async (step) =>
        step === 'prd_audit'
          ? {
              done: false,
              routeClass: 'absent',
              reason: 'post-dispatch verdict write handshake failed for prd_audit: fixture verdict is stale',
            }
          : undefined,
      );

      await conductor.run();

      expect(calls.filter((step) => step === 'prd_audit')).toHaveLength(maxRetries);
      expect(calls.filter((step) => step === 'manual_test')).toHaveLength(1);
      expect(calls.filter((step) => step === 'architecture_review_as_built')).toHaveLength(1);
      const halt = await readFile(join(dir, '.pipeline/HALT'), 'utf8');
      expect(halt).toContain('branch "prd_audit"');
      expect(halt).toContain(`after ${maxRetries} attempts`);
      expect(halt).toContain('produced no-verdict');
      expect(halt).toContain('post-dispatch verdict write handshake failed for prd_audit');
      await expect(readFile(join(dir, '.pipeline/HALT.class'), 'utf8')).resolves.toBe('needs-human');
      expect(commitStateChanges).toHaveBeenCalledWith(
        expect.anything(),
        'fail manual_test validation group',
        expect.objectContaining({
          manual_test: 'done',
          validation__manual_test: 'done',
          architecture_review_as_built: 'done',
          validation__architecture_review_as_built: 'done',
          prd_audit: 'failed',
          last_step: 'manual_test',
        }),
      );
      expect(events.filter((event) => event.type === 'kickback')).toHaveLength(0);
      expect(events.filter((event) => event.type === 'loop_halt')).toHaveLength(1);
      expect(calls).not.toContain('remediate');
      expect((await readKickbackLedger(dir)).gates.prd_audit).toBeUndefined();
    },
  );
});
