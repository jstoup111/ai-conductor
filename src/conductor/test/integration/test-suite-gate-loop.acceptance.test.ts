// Covers: task:18
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Conductor } from '../../src/engine/conductor.js';
import type { StepRunner, StepRunOptions } from '../../src/engine/conductor.js';
import type { FullSuiteFailureReason, FullSuitePassEvidence } from '../../src/engine/full-suite-evidence.js';
import type { FullSuiteVerifierResult } from '../../src/engine/full-suite-verifier.js';
import { readState, writeState } from '../../src/engine/state.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import type { ConductState, StepName } from '../../src/types/index.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

const PASS_EVIDENCE: FullSuitePassEvidence = {
  version: 3,
  outcome: 'PASS',
  reason: 'exit_zero',
  fingerprint: 'sha256:current-test-inputs',
  categoryFingerprints: {
    additional_inputs: 'sha256:additional-inputs',
    dependencies: 'sha256:dependencies',
    environment: 'sha256:environment',
    migrations: 'sha256:migrations',
    project_config: 'sha256:project-config',
    source: 'sha256:source',
    test_infrastructure: 'sha256:test-infrastructure',
    tests: 'sha256:tests',
  },
  provenanceHeadSha: '0123456789abcdef',
  command: 'npm test',
  workingDirectory: 'src/conductor',
  startedAt: '2026-07-25T17:00:00.000Z',
  endedAt: '2026-07-25T17:00:01.000Z',
  durationMs: 1_000,
  exitCode: 0,
  stdout: 'all tests passed\n',
  stderr: '',
};

const FRONT_DONE: ConductState = {
  complexity_tier: 'M',
  feature_desc: 'full-suite gate integration',
  worktree: 'done',
  memory: 'done',
  explore: 'done',
  prd: 'done',
  complexity: 'done',
  stories: 'done',
  conflict_check: 'done',
  plan: 'done',
  coherence_check: 'done',
  plan_review: 'done',
  architecture_diagram: 'done',
  architecture_review: 'done',
  acceptance_specs: 'done',
  build: 'done',
  build_review: 'done',
};

describe('test_suite native gate loop', () => {
  let projectRoot: string;
  let stateFilePath: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'test-suite-gate-loop-'));
    stateFilePath = join(projectRoot, 'conduct-state.json');
    await writeState(stateFilePath, { ...FRONT_DONE });
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('holds every SHIP validator until native verification passes, then advances to manual_test', async () => {
    const timeline: string[] = [];
    let releasePass!: (result: FullSuiteVerifierResult) => void;
    const pendingPass = new Promise<FullSuiteVerifierResult>((resolve) => {
      releasePass = resolve;
    });
    const ensure = vi.fn(async () => {
      timeline.push('test_suite');
      return pendingPass;
    });
    const inspect = vi.fn(async () => ({ status: 'CURRENT', evidence: PASS_EVIDENCE }) as const);
    const runner: StepRunner = {
      run: async (step: StepName) => {
        timeline.push(step);
        if (step === 'manual_test') return { success: false, output: 'stop after ordering proof' };
        return { success: true };
      },
    };
    const conductor = new Conductor({
      stateFilePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      projectRoot,
      mode: 'auto',
      fromStep: 'test_suite',
      maxRetries: 1,
      verifyArtifacts: true,
      fullSuiteVerifier: { ensure, inspect },
    });

    const run = conductor.run();
    await vi.waitFor(() => expect(ensure).toHaveBeenCalledTimes(1));
    expect(timeline).toEqual(['test_suite']);
    expect(timeline).not.toContain('manual_test');
    expect(timeline).not.toContain('prd_audit');
    expect(timeline).not.toContain('architecture_review_as_built');

    releasePass({
      status: 'EXECUTED',
      freshness: { status: 'STALE', reason: 'missing' },
      evidence: PASS_EVIDENCE,
    });
    await run;

    expect(timeline.slice(0, 1)).toEqual(['test_suite']);
    expect(timeline.indexOf('manual_test')).toBeGreaterThan(timeline.indexOf('test_suite'));
    expect(timeline.slice(1).sort()).toEqual(['architecture_review_as_built', 'manual_test', 'prd_audit']);
    expect(inspect).toHaveBeenCalled();
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it('reuses a current suite proof once and retains the serial pass through finish', async () => {
    await writeState(stateFilePath, {
      ...FRONT_DONE,
      build_review: 'pending',
    });
    const timeline: string[] = [];
    const ensure = vi.fn(async () => {
      timeline.push('test_suite');
      return {
        status: 'REUSED',
        freshness: { status: 'CURRENT', evidence: PASS_EVIDENCE },
        evidence: PASS_EVIDENCE,
      } as const;
    });
    const inspect = vi.fn(async () => ({ status: 'CURRENT', evidence: PASS_EVIDENCE }) as const);
    const events = new ConductorEventEmitter();
    const conductor = new Conductor({
      stateFilePath,
      stepRunner: {
        run: async (step: StepName) => {
          timeline.push(step);
          if (step === 'finish') {
            return { success: false, output: 'stop at finish proof boundary' };
          }
          return { success: true };
        },
      },
      events,
      projectRoot,
      mode: 'auto',
      fromStep: 'test_suite',
      maxRetries: 1,
      verifyArtifacts: false,
      config: { validation_concurrency: 2 },
      fullSuiteVerifier: {
        inspect,
        ensure,
      },
      onRecovery: async () => 'quit',
    });

    await conductor.run();
    const persisted = await readState(stateFilePath);
    const finalState = persisted.ok ? persisted.value : {};

    expect({
      ensureCalls: ensure.mock.calls.length,
      inspectCalls: inspect.mock.calls.length,
      reachedFinish: timeline.at(-1),
      retainedSuiteState: finalState.test_suite,
    }).toEqual({
      ensureCalls: 1,
      inspectCalls: 1,
      reachedFinish: 'finish',
      retainedSuiteState: 'done',
    });
  });

  it('emits stale native verification freshness before executing the verifier', async () => {
    await writeState(stateFilePath, {
      ...FRONT_DONE,
      test_suite: 'pending',
      manual_test: 'pending',
      prd_audit: 'pending',
      architecture_review_as_built: 'pending',
    });
    const observed: unknown[] = [];
    const events = new ConductorEventEmitter();
    events.on('test_suite_verification', (event) => {
      observed.push({
        type: event.type,
        freshness: (event as { freshness?: unknown }).freshness,
      });
    });
    const conductor = new Conductor({
      stateFilePath,
      stepRunner: { run: async () => ({ success: true }) },
      events,
      projectRoot,
      mode: 'auto',
      fromStep: 'test_suite',
      maxRetries: 1,
      fullSuiteVerifier: {
        inspect: async () => ({ status: 'STALE', reason: 'source_changed' }),
        ensure: async () => {
          observed.push('ensure');
          return {
            status: 'EXECUTED',
            freshness: { status: 'STALE', reason: 'source_changed' },
            evidence: PASS_EVIDENCE,
          };
        },
      },
    });

    // This assertion targets the native verifier seam itself. A synthetic
    // all-success conductor run would continue into the unrelated SHIP
    // convergence loop after the verifier completes.
    await (conductor as unknown as { runTestSuiteStep: () => Promise<unknown> }).runTestSuiteStep();

    expect(observed).toEqual([
      'ensure',
      {
        type: 'test_suite_verification',
        freshness: { status: 'STALE', reason: 'source_changed' },
      },
    ]);
  });

  it('emits preserved verification once when completion rechecks a done test_suite', async () => {
    // Covers: rem-ab4-1
    const state = Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])) as ConductState;
    // This test owns the test_suite completion-recheck path only. BUILD is the
    // other tree-attesting gate, so retain its prior scheduling decision rather
    // than asking this fixture to create unrelated BUILD evidence.
    state.build = 'skipped';
    state.complexity_tier = 'M';
    state.feature_desc = 'test-suite-completion-recheck';
    await writeState(stateFilePath, state);

    const categories = {
      additional_inputs: 0,
      dependencies: 0,
      environment: 0,
      migrations: 0,
      project_config: 0,
      source: 3,
      test_infrastructure: 0,
      tests: 0,
    };
    const evidence: FullSuitePassEvidence = {
      ...PASS_EVIDENCE,
      mode: 'scoped',
      driftLedger: [
        {
          at: '2026-08-29T00:00:00.000Z',
          headSha: 'fedcba9876543210',
          categories,
        },
      ],
    };
    const inspect = vi.fn(async () => ({
      status: 'PRESERVED_WITHIN_BUDGET' as const,
      evidence,
    }));
    const ensure = vi.fn();
    const recordPreservation = vi.fn(async () => undefined);
    const observed: unknown[] = [];
    const events = new ConductorEventEmitter();
    events.on('test_suite_verification', (event) => {
      observed.push(event);
    });
    const run = vi.fn<StepRunner['run']>(async () => ({ success: true }));
    const runner: StepRunner = { run };
    const conductor = new Conductor({
      stateFilePath,
      stepRunner: runner,
      events,
      projectRoot,
      verifyArtifacts: true,
      fullSuiteVerifier: { inspect, ensure, recordPreservation },
    });

    await conductor.run();

    expect({
      inspectCalls: inspect.mock.calls.length,
      ensureCalls: ensure.mock.calls.length,
      recordCalls: recordPreservation.mock.calls.length,
      dispatched: run.mock.calls.map(([step]) => step),
      observed,
    }).toEqual({
      inspectCalls: 1,
      ensureCalls: 0,
      recordCalls: 1,
      dispatched: [],
      observed: [
        {
          type: 'test_suite_verification',
          freshness: { status: 'CURRENT' },
          mode: 'scoped',
          budgetVerdict: { outcome: 'preserved_within_budget', categories },
        },
      ],
    });
  });

  // Covers: task:5
  it.each<{
    label: string;
    reason: FullSuiteFailureReason;
    message: string;
  }>([
    {
      label: 'missing config',
      reason: 'missing_config',
      message: 'Project config must declare test_suite',
    },
    {
      label: 'launch error',
      reason: 'unlaunchable',
      message: 'Unable to launch configured aggregate command',
    },
    {
      label: 'timeout',
      reason: 'timeout',
      message: 'Aggregate suite timed out after 30 seconds',
    },
    {
      label: 'fingerprint preflight failure',
      reason: 'preflight_failed',
      message: 'Unable to fingerprint declared test input',
    },
  ])(
    'preserves persistent $label infrastructure evidence without charging a BUILD kickback',
    async ({ reason, message }) => {
      await writeState(stateFilePath, {
        ...FRONT_DONE,
        test_suite: 'pending',
        manual_test: 'pending',
        prd_audit: 'pending',
        architecture_review_as_built: 'pending',
      });
      const timeline: string[] = [];
      const buildRetryReasons: Array<string | undefined> = [];
      const ensure = vi.fn(async () => {
        timeline.push('test_suite');
        return { status: 'FAILED', reason, message } as const;
      });
      const runner: StepRunner = {
        run: async (step: StepName, _state: ConductState, options?: StepRunOptions) => {
          timeline.push(step);
          if (step === 'build') buildRetryReasons.push(options?.retryReason);
          return { success: true };
        },
      };
      const events = new ConductorEventEmitter();
      const kickbacks: Array<{ evidence?: string; count: number }> = [];
      const retries: Array<{ step: StepName }> = [];
      const unsatisfiedVerdicts: Array<{ step: StepName }> = [];
      let haltReason = '';
      events.on('kickback', (event) => {
        if (event.type === 'kickback' && event.from === 'test_suite') {
          kickbacks.push({ evidence: event.evidence, count: event.count });
        }
      });
      events.on('step_retry', (event) => {
        if (event.type === 'step_retry') retries.push({ step: event.step });
      });
      events.on('gate_verdict', (event) => {
        if (event.type === 'gate_verdict' && !event.satisfied) {
          unsatisfiedVerdicts.push({ step: event.step });
        }
      });
      events.on('loop_halt', (event) => {
        if (event.type === 'loop_halt') haltReason = event.reason;
      });
      const conductor = new Conductor({
        stateFilePath,
        stepRunner: runner,
        events,
        projectRoot,
        mode: 'auto',
        fromStep: 'test_suite',
        // Infrastructure failures use their own bounded, non-charging retry
        // allowance rather than the generic step retry policy.
        maxRetries: 7,
        fullSuiteVerifier: {
          ensure,
          inspect: async () => ({ status: 'FAILED', reason, message }),
        },
      });

      await conductor.run();

      const persisted = await readState(stateFilePath);
      const finalState = persisted.ok ? persisted.value : {};
      const haltMarker = await readFile(join(projectRoot, '.pipeline/HALT'), 'utf-8');
      const haltClass = await readFile(join(projectRoot, '.pipeline/HALT.class'), 'utf-8');
      const infrastructureFailure =
        `test_suite infrastructure failure (${reason}): ${message}\n` +
        'retries spent: 2 (cap 2)\n' +
        'Evidence: .pipeline/test-suite-evidence.json';
      expect({
        ensureCalls: ensure.mock.calls.length,
        relevantTimeline: timeline.filter((step) => step === 'test_suite' || step === 'build'),
        shipDispatches: timeline.filter((step) =>
          ['manual_test', 'prd_audit', 'architecture_review_as_built'].includes(step),
        ),
        kickbacks,
        retries,
        unsatisfiedVerdicts,
        buildRetryReasons,
        haltReason,
        haltMarker,
        haltClass,
        finalGateState: finalState.test_suite,
        restagedDownstreamState: finalState.rebase,
      }).toEqual({
        ensureCalls: 3,
        relevantTimeline: ['test_suite', 'test_suite', 'test_suite'],
        shipDispatches: [],
        kickbacks: [],
        retries: [{ step: 'test_suite' }, { step: 'test_suite' }],
        unsatisfiedVerdicts: [],
        buildRetryReasons: [],
        haltReason: infrastructureFailure,
        haltMarker: `${infrastructureFailure}\n`,
        haltClass: 'needs-human',
        finalGateState: 'failed',
        restagedDownstreamState: undefined,
      });
    },
  );
});
