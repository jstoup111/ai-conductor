// Covers: task:2, task:3, task:6
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { renderExhaustedMechanicalBuildReviewHalt, type StepRunner } from '../../src/engine/conductor.js';
import { joinBuildReviewRubricOutcomes } from '../../src/engine/build-review-aggregate.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { detectBuildReviewRecordReducedCoverageCommand } from '../../src/cli.js';
import { bumpMechanicalFaultsInLedgerResult } from '../../src/engine/kickback-ledger.js';
import type { ConductState, ConductorEvent, StepName } from '../../src/types/index.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { readState, writeState } from '../../src/engine/state.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import { Conductor } from '../test-conductor.js';
import type { FullSuitePassEvidence } from '../../src/engine/full-suite-evidence.js';
import type { FullSuiteVerifyOptions } from '../../src/engine/full-suite-verifier.js';

describe('engine/conductor typed unretryable-input halts', () => {
  let dir: string;
  let statePath: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'conductor-unretryable-halt-'));
    statePath = join(dir, 'conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function runBuildReviewFailure(
    result: Awaited<ReturnType<StepRunner['run']>>,
  ): Promise<{ halt: string; haltClass: string }> {
    const state: Record<string, unknown> = { complexity_tier: 'M' };
    for (const step of ALL_STEPS) {
      if (step.name === 'build_review') break;
      state[step.name] = 'done';
    }
    await writeState(statePath, state as ConductState);
    const runner: StepRunner = {
      run: vi.fn(async (step: StepName) => (step === 'build_review' ? result : { success: true })),
    };
    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'build_review',
      maxRetries: 3,
    }).run();

    return {
      halt: await readFile(join(dir, '.pipeline/HALT'), 'utf8'),
      haltClass: await readFile(join(dir, '.pipeline/HALT.class'), 'utf8'),
    };
  }

  // Covers: task:4
  it('restages the suite after a late build_review proof refusal and resumes that review', async () => {
    const state: Record<string, unknown> = { complexity_tier: 'M' };
    for (const step of ALL_STEPS) {
      if (step.name === 'build_review') break;
      state[step.name] = 'done';
    }
    await writeState(statePath, state as ConductState);

    const evidence = { outcome: 'PASS' } as FullSuitePassEvidence;
    const verifier = {
      inspect: vi.fn(async () => ({ status: 'CURRENT' as const, evidence })),
      ensure: vi.fn(async (_inspection: unknown, options: FullSuiteVerifyOptions) => {
        const admission = await options.recovery?.admit();
        expect(admission?.status).toBe('ADMITTED');
        if (admission?.status === 'ADMITTED') expect(await admission.start()).toBe(true);
        return {
          status: 'EXECUTED' as const,
          freshness: { status: 'STALE' as const, reason: 'source_changed' as const },
          evidence,
        };
      }),
    };
    let buildReviewDispatches = 0;
    const runner: StepRunner = {
      run: vi.fn(async (step: StepName) => {
        if (step !== 'build_review') return { success: true };
        buildReviewDispatches += 1;
        return buildReviewDispatches === 1
          ? {
              success: false,
              output: 'proof changed after the early check',
              unretryableInputs: { retryAfterStep: 'test_suite' as const },
            }
          : (await writeFile(
              join(dir, '.pipeline', 'build-review.json'),
              JSON.stringify({ verdict: 'PASS', rubric: { testQuality: false } }),
            ),
            { success: true });
      }),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'build_review',
      verifyArtifacts: true,
      fullSuiteVerifier: verifier,
    }).run();

    expect(buildReviewDispatches).toBe(2);
    expect(verifier.ensure).toHaveBeenCalledTimes(1);
    await expect(readState(statePath)).resolves.toMatchObject({
      ok: true,
      value: { build_review_proof_recovery: { startedAttempts: 1 } },
    });
  });

  // Covers: task:4
  it('routes a failed late-recovery suite directly to BUILD without another review or recovery attempt', async () => {
    const state: Record<string, unknown> = { complexity_tier: 'M' };
    for (const step of ALL_STEPS) {
      if (step.name === 'build_review') break;
      state[step.name] = 'done';
    }
    await writeState(statePath, state as ConductState);

    const evidence = { outcome: 'PASS' } as FullSuitePassEvidence;
    const verifier = {
      inspect: vi.fn(async () => ({ status: 'CURRENT' as const, evidence })),
      ensure: vi.fn(async (_inspection: unknown, options: FullSuiteVerifyOptions) => {
        const admission = await options.recovery?.admit();
        expect(admission?.status).toBe('ADMITTED');
        if (admission?.status === 'ADMITTED') expect(await admission.start()).toBe(true);
        return { status: 'FAILED' as const, reason: 'nonzero_exit' as const, message: 'suite assertion failed' };
      }),
    };
    const runner: StepRunner = {
      run: vi.fn(async (step: StepName) =>
        step === 'build'
          ? { success: false, output: 'stop after the expected BUILD route' }
          : step === 'build_review'
            ? {
                success: false,
                output: 'proof changed after the early check',
                unretryableInputs: { retryAfterStep: 'test_suite' as const },
              }
            : { success: true },
      ),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'build_review',
      maxRetries: 1,
      verifyArtifacts: true,
      fullSuiteVerifier: verifier,
    }).run();

    expect(vi.mocked(runner.run).mock.calls.map(([step]) => step)).toEqual(['build_review', 'build']);
    expect(verifier.ensure).toHaveBeenCalledTimes(1);
    await expect(readState(statePath)).resolves.toMatchObject({
      ok: true,
      value: { build_review_proof_recovery: { startedAttempts: 1 } },
    });
  });

  // Covers: task:4
  it('bypasses proof recovery when retry routing is disabled while preserving unrelated routes and advisory skips', async () => {
    const buildReviewState: Record<string, unknown> = { complexity_tier: 'M' };
    for (const step of ALL_STEPS) {
      if (step.name === 'build_review') break;
      buildReviewState[step.name] = 'done';
    }
    await writeState(statePath, buildReviewState as ConductState);
    const verifier = {
      inspect: vi.fn(),
      ensure: vi.fn(),
    };
    const disabledRunner: StepRunner = {
      run: vi.fn(async (step: StepName) =>
        step === 'build_review'
          ? {
              success: false,
              unretryableInputs: { retryAfterStep: 'test_suite' as const },
            }
          : { success: true },
      ),
    };
    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: disabledRunner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'build_review',
      maxRetries: 1,
      verifyArtifacts: true,
      fullSuiteVerifier: verifier,
      config: { retry_routing: { enabled: false } },
    }).run();
    expect(vi.mocked(disabledRunner.run).mock.calls.map(([step]) => step)).toEqual(['build_review']);
    expect(verifier.inspect).toHaveBeenCalledWith({});
    expect(verifier.ensure).not.toHaveBeenCalled();

    await rm(join(dir, '.pipeline', 'HALT'), { force: true });
    await rm(join(dir, '.pipeline', 'HALT.class'), { force: true });
    const finishState: Record<string, unknown> = { complexity_tier: 'M' };
    for (const step of ALL_STEPS) {
      if (step.name === 'finish') break;
      finishState[step.name] = 'done';
    }
    await writeState(statePath, finishState as ConductState);
    const routedEvents: ConductorEvent[] = [];
    const routedEmitter = new ConductorEventEmitter();
    routedEmitter.on('retry_decision', (event) => {
      routedEvents.push(event);
    });
    const routedRunner: StepRunner = {
      run: vi.fn(async (step: StepName) =>
        step === 'finish'
          ? { success: false, unretryableInputs: { retryAfterStep: 'test_suite' as const } }
          : { success: true },
      ),
    };
    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: routedRunner,
      events: routedEmitter,
      mode: 'auto',
      daemon: true,
      fromStep: 'finish',
      maxRetries: 1,
    }).run();
    expect(routedEvents).toContainEqual(
      expect.objectContaining({
        step: 'finish',
        decision: 'route',
        signal: 'unretryable-inputs',
      }),
    );

    await rm(join(dir, '.pipeline', 'HALT'), { force: true });
    await rm(join(dir, '.pipeline', 'HALT.class'), { force: true });
    const advisoryState: Record<string, unknown> = { complexity_tier: 'M' };
    for (const step of ALL_STEPS) {
      if (step.name === 'architecture_diagram') break;
      advisoryState[step.name] = 'done';
    }
    for (const step of ALL_STEPS) {
      if (step.name === 'architecture_review') continue;
      if (ALL_STEPS.indexOf(step) > ALL_STEPS.findIndex(({ name }) => name === 'architecture_review')) {
        advisoryState[step.name] = 'done';
      }
    }
    await writeState(statePath, advisoryState as ConductState);
    const advisoryRunner: StepRunner = {
      run: vi.fn(async (step: StepName) =>
        step === 'architecture_diagram'
          ? { success: false, unretryableInputs: { retryAfterStep: 'test_suite' as const } }
          : { success: true },
      ),
    };
    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: advisoryRunner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'architecture_diagram',
      maxRetries: 1,
    }).run();
    expect(vi.mocked(advisoryRunner.run).mock.calls.map(([step]) => step)).toEqual([
      'architecture_diagram',
      'architecture_review',
    ]);
  });

  // Covers: task:5
  it('halts before a third stale-proof recovery and names the exhausted build-review prerequisite', async () => {
    const state: Record<string, unknown> = {
      complexity_tier: 'M',
      build_review_proof_recovery: { startedAttempts: 2 },
    };
    for (const step of ALL_STEPS) {
      if (step.name === 'build_review') break;
      state[step.name] = 'done';
    }
    await writeState(statePath, state as ConductState);

    const verifier = {
      inspect: vi.fn(async () => ({ status: 'STALE' as const, reason: 'source_changed' as const })),
      ensure: vi.fn(async () => ({
        status: 'FAILED' as const,
        reason: 'preflight_failed' as const,
        message: 'test suite must not run after recovery exhaustion',
      })),
    };
    const runner: StepRunner = { run: vi.fn(async () => ({ success: true })) };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'build_review',
      verifyArtifacts: true,
      fullSuiteVerifier: verifier,
    }).run();

    expect(verifier.ensure).not.toHaveBeenCalled();
    expect(runner.run).not.toHaveBeenCalled();
    await expect(readFile(join(dir, '.pipeline', 'HALT'), 'utf8')).resolves.toMatch(
      /unusable test-suite proof.*build_review.*test_suite.*two attempts/is,
    );
    await expect(readFile(join(dir, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('needs-human');
  });

  // Covers: task:2, task:5
  it('halts an exhausted suite recovery after restart instead of treating it as an ordinary suite failure', async () => {
    const state: Record<string, unknown> = {
      complexity_tier: 'M',
      build_review_proof_recovery: {
        startedAttempts: 2,
        pending: { id: 'charged-but-unsettled', reviewContext: 'build_review' },
      },
    };
    for (const step of ALL_STEPS) {
      if (step.name === 'test_suite') break;
      state[step.name] = 'done';
    }
    state.test_suite = 'stale';
    await writeState(statePath, state as ConductState);

    const verifier = {
      inspect: vi.fn(async () => ({ status: 'STALE' as const, reason: 'source_changed' as const })),
      ensure: vi.fn(async () => ({
        status: 'EXHAUSTED' as const,
        message:
          'unusable test-suite proof; build_review requires test_suite recovery, but two attempts have already started',
      })),
    };
    const runner: StepRunner = { run: vi.fn(async () => ({ success: true })) };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'test_suite',
      verifyArtifacts: true,
      fullSuiteVerifier: verifier,
    }).run();

    expect(verifier.ensure).toHaveBeenCalledTimes(1);
    expect(runner.run).not.toHaveBeenCalled();
    await expect(readFile(join(dir, '.pipeline', 'HALT'), 'utf8')).resolves.toMatch(
      /unusable test-suite proof.*build_review.*test_suite.*two attempts/is,
    );
  });

  // Covers: task:2, task:4
  it('keeps a timed-out recovery pending until two admitted starts are spent', async () => {
    const state: Record<string, unknown> = {
      complexity_tier: 'M',
      build_review_proof_recovery: {
        startedAttempts: 0,
        pending: { id: 'timeout-recovery', reviewContext: 'build_review' },
      },
    };
    for (const step of ALL_STEPS) {
      if (step.name === 'test_suite') break;
      state[step.name] = 'done';
    }
    state.test_suite = 'stale';
    await writeState(statePath, state as ConductState);

    let starts = 0;
    const verifier = {
      inspect: vi.fn(async () => ({ status: 'STALE' as const, reason: 'source_changed' as const })),
      ensure: vi.fn(async (_inspection: unknown, options: FullSuiteVerifyOptions) => {
        const admission = await options.recovery?.admit();
        if (admission?.status === 'EXHAUSTED') return admission;
        expect(admission?.status).toBe('ADMITTED');
        if (admission?.status === 'ADMITTED' && (await admission.start())) starts += 1;
        return { status: 'FAILED' as const, reason: 'timeout' as const, message: 'recovery suite timed out' };
      }),
    };
    const runner: StepRunner = { run: vi.fn(async () => ({ success: true })) };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'test_suite',
      verifyArtifacts: true,
      fullSuiteVerifier: verifier,
    }).run();

    expect(starts).toBe(2);
    expect(verifier.ensure).toHaveBeenCalledTimes(3);
    expect(runner.run).not.toHaveBeenCalled();
    await expect(readFile(join(dir, '.pipeline', 'HALT'), 'utf8')).resolves.toMatch(
      /unusable test-suite proof.*two attempts/is,
    );
  });

  // Covers: task:5
  it('halts a late stale-proof refusal before a third suite recovery', async () => {
    const state: Record<string, unknown> = {
      complexity_tier: 'M',
      build_review_proof_recovery: { startedAttempts: 2 },
    };
    for (const step of ALL_STEPS) {
      if (step.name === 'build_review') break;
      state[step.name] = 'done';
    }
    await writeState(statePath, state as ConductState);

    const evidence = { outcome: 'PASS' } as FullSuitePassEvidence;
    const verifier = {
      inspect: vi.fn(async () => ({ status: 'CURRENT' as const, evidence })),
      ensure: vi.fn(),
    };
    const runner: StepRunner = {
      run: vi.fn(async () => ({
        success: false,
        unretryableInputs: { retryAfterStep: 'test_suite' as const },
      })),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'build_review',
      verifyArtifacts: true,
      fullSuiteVerifier: verifier,
    }).run();

    expect(runner.run).toHaveBeenCalledTimes(1);
    expect(verifier.ensure).not.toHaveBeenCalled();
    await expect(readFile(join(dir, '.pipeline', 'HALT'), 'utf8')).resolves.toMatch(
      /unusable test-suite proof.*build_review.*test_suite.*two attempts/is,
    );
  });

  // Covers: task:5
  it('uses the durable second recovery for a late proof refusal and proceeds when it is current', async () => {
    const state: Record<string, unknown> = {
      complexity_tier: 'M',
      build_review_proof_recovery: { startedAttempts: 1 },
    };
    for (const step of ALL_STEPS) {
      if (step.name === 'build_review') break;
      state[step.name] = 'done';
    }
    await writeState(statePath, state as ConductState);

    const evidence = { outcome: 'PASS' } as FullSuitePassEvidence;
    const verifier = {
      inspect: vi.fn(async () => ({ status: 'CURRENT' as const, evidence })),
      ensure: vi.fn(async (_inspection: unknown, options: FullSuiteVerifyOptions) => {
        const admission = await options.recovery?.admit();
        expect(admission?.status).toBe('ADMITTED');
        if (admission?.status === 'ADMITTED') expect(await admission.start()).toBe(true);
        return {
          status: 'EXECUTED' as const,
          freshness: { status: 'STALE' as const, reason: 'source_changed' as const },
          evidence,
        };
      }),
    };
    let reviewDispatches = 0;
    const runner: StepRunner = {
      run: vi.fn(async (step: StepName) => {
        if (step !== 'build_review') return { success: true };
        reviewDispatches += 1;
        return reviewDispatches === 1
          ? { success: false, unretryableInputs: { retryAfterStep: 'test_suite' as const } }
          : (await writeFile(
              join(dir, '.pipeline', 'build-review.json'),
              JSON.stringify({ verdict: 'PASS', rubric: { testQuality: false } }),
            ),
            { success: true });
      }),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'build_review',
      verifyArtifacts: true,
      fullSuiteVerifier: verifier,
    }).run();

    expect(reviewDispatches).toBe(2);
    expect(verifier.ensure).toHaveBeenCalledTimes(1);
    await expect(readState(statePath)).resolves.toMatchObject({
      ok: true,
      value: { build_review_proof_recovery: { startedAttempts: 2 } },
    });
    await expect(readFile(join(dir, '.pipeline', 'HALT'), 'utf8')).resolves.not.toMatch(
      /unusable test-suite proof|two attempts/i,
    );
  });

  // Covers: task:5
  it('persists an early child recovery across restart and uses the second recovery for another child late refusal', async () => {
    const childOne = parseChildId(1)!;
    const childTwo = parseChildId(2)!;
    await mkdir(join(dir, '.pipeline', 'children', '1'), { recursive: true });
    await mkdir(join(dir, '.pipeline', 'children', '2'), { recursive: true });
    const reviewState = (): ConductState => {
      const state: Record<string, unknown> = { complexity_tier: 'M' };
      for (const step of ALL_STEPS) {
        if (step.name === 'build_review') break;
        state[step.name] = 'done';
      }
      return state as ConductState;
    };
    const evidence = { outcome: 'PASS' } as FullSuitePassEvidence;

    await writeState(statePath, reviewState());
    let firstInspection = true;
    const earlyVerifier = {
      inspect: vi.fn(async () =>
        firstInspection
          ? ((firstInspection = false), { status: 'STALE' as const, reason: 'source_changed' as const })
          : { status: 'CURRENT' as const, evidence },
      ),
      ensure: vi.fn(async (_inspection: unknown, options: FullSuiteVerifyOptions) => {
        const admission = await options.recovery?.admit();
        expect(admission?.status).toBe('ADMITTED');
        if (admission?.status === 'ADMITTED') expect(await admission.start()).toBe(true);
        return {
          status: 'EXECUTED' as const,
          freshness: { status: 'STALE' as const, reason: 'source_changed' as const },
          evidence,
        };
      }),
    };
    const earlyRunner: StepRunner = {
      run: vi.fn(async (step: StepName) => {
        if (step === 'build_review') {
          await writeFile(
            join(dir, '.pipeline', 'children', '1', 'build-review.json'),
            JSON.stringify({ verdict: 'PASS', rubric: { testQuality: false } }),
          );
        }
        return { success: true };
      }),
    };
    const first = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: earlyRunner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'build_review',
      verifyArtifacts: true,
      fullSuiteVerifier: earlyVerifier,
      childRegionLifecycle: { resolveActiveChild: async () => ({ kind: 'no-child' }) },
    });
    (first as unknown as { activeRegionChild: typeof childOne; activeRegionIsLeaf: boolean }).activeRegionChild =
      childOne;
    (first as unknown as { activeRegionIsLeaf: boolean }).activeRegionIsLeaf = true;
    await first.run();

    expect(earlyVerifier.ensure).toHaveBeenCalledTimes(1);
    await expect(readState(statePath)).resolves.toMatchObject({
      ok: true,
      value: { build_review_proof_recovery: { startedAttempts: 1 } },
    });
    await rm(join(dir, '.pipeline', 'HALT'), { force: true });
    await rm(join(dir, '.pipeline', 'HALT.class'), { force: true });

    const afterFirst = await readState(statePath);
    if (!afterFirst.ok) throw afterFirst.error;
    await writeState(statePath, { ...afterFirst.value, ...reviewState(), build_review: 'pending' });
    const lateVerifier = {
      inspect: vi.fn(async () => ({ status: 'CURRENT' as const, evidence })),
      ensure: vi.fn(async (_inspection: unknown, options: FullSuiteVerifyOptions) => {
        const admission = await options.recovery?.admit();
        expect(admission?.status).toBe('ADMITTED');
        if (admission?.status === 'ADMITTED') expect(await admission.start()).toBe(true);
        return {
          status: 'EXECUTED' as const,
          freshness: { status: 'STALE' as const, reason: 'source_changed' as const },
          evidence,
        };
      }),
    };
    let lateReviewDispatches = 0;
    const lateRunner: StepRunner = {
      run: vi.fn(async (step: StepName) => {
        if (step !== 'build_review') return { success: true };
        lateReviewDispatches += 1;
        if (lateReviewDispatches === 1) {
          return { success: false, unretryableInputs: { retryAfterStep: 'test_suite' as const } };
        }
        await writeFile(
          join(dir, '.pipeline', 'children', '2', 'build-review.json'),
          JSON.stringify({ verdict: 'PASS', rubric: { testQuality: false } }),
        );
        return { success: true };
      }),
    };
    const second = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: lateRunner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'build_review',
      verifyArtifacts: true,
      fullSuiteVerifier: lateVerifier,
      childRegionLifecycle: { resolveActiveChild: async () => ({ kind: 'no-child' }) },
    });
    (second as unknown as { activeRegionChild: typeof childTwo; activeRegionIsLeaf: boolean }).activeRegionChild =
      childTwo;
    (second as unknown as { activeRegionIsLeaf: boolean }).activeRegionIsLeaf = true;
    await second.run();

    expect(lateReviewDispatches).toBe(2);
    expect(lateVerifier.ensure).toHaveBeenCalledTimes(1);
    await expect(readState(statePath)).resolves.toMatchObject({
      ok: true,
      value: { build_review_proof_recovery: { startedAttempts: 2 } },
    });
    await expect(readFile(join(dir, '.pipeline', 'HALT'), 'utf8')).resolves.not.toMatch(
      /unusable test-suite proof|two attempts/i,
    );
  });

  it('keeps ordinary build_review runner failures on the existing generic halt', async () => {
    await expect(runBuildReviewFailure({ success: false, output: 'ordinary failure' })).resolves.toEqual({
      halt: "step 'build_review' failed in auto mode (retries exhausted)\n",
      haltClass: 'needs-human',
    });
  });

  it('routes finish unretryable inputs to its prerequisite without retrying finish', async () => {
    const state: Record<string, unknown> = { complexity_tier: 'M' };
    for (const step of ALL_STEPS) {
      if (step.name === 'finish') break;
      state[step.name] = 'done';
    }
    await writeState(statePath, state as ConductState);

    const events = new ConductorEventEmitter();
    const emitted: unknown[] = [];
    const emitter = events as unknown as { emit(event: unknown): void };
    const emit = vi.spyOn(emitter, 'emit').mockImplementation((event) => {
      emitted.push(event);
    });
    const runner: StepRunner = {
      run: vi.fn(async (step: StepName) =>
        step === 'finish'
          ? { success: false, unretryableInputs: { retryAfterStep: 'test_suite' as const } }
          : { success: true },
      ),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      mode: 'auto',
      daemon: true,
      fromStep: 'finish',
      maxRetries: 3,
    }).run();

    expect(runner.run).toHaveBeenCalledTimes(1);
    expect(runner.run).toHaveBeenCalledWith('finish', expect.anything(), expect.anything());
    expect(runner.run).not.toHaveBeenCalledWith('remediate', expect.anything(), expect.anything());
    expect(emitted).toContainEqual(
      expect.objectContaining({
        type: 'retry_decision',
        step: 'finish',
        attempt: 1,
        decision: 'route',
        signal: 'unretryable-inputs',
      }),
    );
    expect(emitted.filter((event) => (event as { type?: string }).type === 'retry_decision')).toHaveLength(1);

    const halt = await readFile(join(dir, '.pipeline/HALT'), 'utf8');
    expect(halt).toMatch(/finish.*inputs cannot change.*test_suite/is);
    expect(halt).not.toContain('retries exhausted');
    await expect(readFile(join(dir, '.pipeline/HALT.class'), 'utf8')).resolves.toBe('needs-human');
    emit.mockRestore();
  });

  it('keeps build facet failures on the same retry ladder as ordinary runner failures', async () => {
    const runBuildFailure = async (withFacet: boolean) => {
      const state: Record<string, unknown> = { complexity_tier: 'M' };
      for (const step of ALL_STEPS) {
        if (step.name === 'build') break;
        state[step.name] = 'done';
      }
      await writeState(statePath, state as ConductState);

      const events = new ConductorEventEmitter();
      const retryDecisions: unknown[] = [];
      events.on('retry_decision', (event) => {
        retryDecisions.push(event);
      });
      const runner: StepRunner = {
        run: vi.fn(async (step: StepName) =>
          step === 'build'
            ? {
                success: false,
                output: 'build failure',
                ...(withFacet ? { unretryableInputs: { retryAfterStep: 'test_suite' as const } } : {}),
              }
            : { success: true },
        ),
      };

      await new Conductor({
        projectRoot: dir,
        stateFilePath: statePath,
        stepRunner: runner,
        events,
        mode: 'auto',
        daemon: true,
        fromStep: 'build',
        maxRetries: 3,
      }).run();

      return {
        buildDispatches: vi.mocked(runner.run).mock.calls.filter(([step]) => step === 'build').length,
        unretryableDecisions: retryDecisions.filter(
          (event) => (event as { signal?: string }).signal === 'unretryable-inputs',
        ),
      };
    };

    await expect(runBuildFailure(true)).resolves.toEqual({
      buildDispatches: 3,
      unretryableDecisions: [],
    });
    await expect(runBuildFailure(false)).resolves.toEqual({
      buildDispatches: 3,
      unretryableDecisions: [],
    });
  });

  it('restores ordinary finish retries when retry routing is disabled', async () => {
    const state: Record<string, unknown> = { complexity_tier: 'M' };
    for (const step of ALL_STEPS) {
      if (step.name === 'finish') break;
      state[step.name] = 'done';
    }
    await writeState(statePath, state as ConductState);

    const events = new ConductorEventEmitter();
    const retryDecisions: unknown[] = [];
    events.on('retry_decision', (event) => {
      retryDecisions.push(event);
    });
    const runner: StepRunner = {
      run: vi.fn(async (step: StepName) =>
        step === 'finish'
          ? { success: false, unretryableInputs: { retryAfterStep: 'test_suite' as const } }
          : { success: true },
      ),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      mode: 'auto',
      daemon: true,
      fromStep: 'finish',
      maxRetries: 3,
      config: { retry_routing: { enabled: false } },
    }).run();

    expect(vi.mocked(runner.run).mock.calls.filter(([step]) => step === 'finish')).toHaveLength(3);
    expect(retryDecisions).toEqual([]);
  });

  it('keeps facet-free finish failures on the ordinary retry ladder', async () => {
    const state: Record<string, unknown> = { complexity_tier: 'M' };
    for (const step of ALL_STEPS) {
      if (step.name === 'finish') break;
      state[step.name] = 'done';
    }
    await writeState(statePath, state as ConductState);

    const events = new ConductorEventEmitter();
    const retryDecisions: unknown[] = [];
    events.on('retry_decision', (event) => {
      retryDecisions.push(event);
    });
    const runner: StepRunner = {
      run: vi.fn(async (step: StepName) =>
        step === 'finish' ? { success: false, output: 'ordinary finish failure' } : { success: true },
      ),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      mode: 'auto',
      daemon: true,
      fromStep: 'finish',
      maxRetries: 3,
    }).run();

    expect(vi.mocked(runner.run).mock.calls.filter(([step]) => step === 'finish')).toHaveLength(3);
    expect(retryDecisions.filter((event) => (event as { signal?: string }).signal === 'unretryable-inputs')).toEqual(
      [],
    );
  });

  it('skips an advisory facet failure and advances to the controlled next step', async () => {
    const state: Record<string, unknown> = { complexity_tier: 'M' };
    for (const step of ALL_STEPS) {
      if (step.name === 'architecture_diagram') break;
      state[step.name] = 'done';
    }
    for (const step of ALL_STEPS) {
      if (step.name === 'architecture_review') continue;
      if (ALL_STEPS.indexOf(step) > ALL_STEPS.findIndex(({ name }) => name === 'architecture_review')) {
        state[step.name] = 'done';
      }
    }
    await writeState(statePath, state as ConductState);

    const runner: StepRunner = {
      run: vi.fn(async (step: StepName) =>
        step === 'architecture_diagram'
          ? { success: false, unretryableInputs: { retryAfterStep: 'test_suite' as const } }
          : { success: true },
      ),
    };

    await new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'architecture_diagram',
      maxRetries: 3,
    }).run();

    expect(vi.mocked(runner.run).mock.calls.map(([step]) => step)).toEqual([
      'architecture_diagram',
      'architecture_review',
    ]);
    expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({ architecture_diagram: 'skipped' });
    await expect(readFile(join(dir, '.pipeline/HALT'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

// Covers: task:7
describe('engine/conductor exhausted build-review mechanical allowance halts', () => {
  let dir: string;
  let statePath: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'conductor-build-review-halt-'));
    statePath = join(dir, '.pipeline', 'conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function runExhaustedBuildReview(options: { child?: 2; lapId: string }): Promise<string> {
    const state: Record<string, unknown> = { complexity_tier: 'M', feature_desc: 'review-rubrics' };
    for (const step of ALL_STEPS) {
      if (step.name === 'build_review') break;
      state[step.name] = 'done';
    }
    await writeState(statePath, state as ConductState);

    const child = options.child === undefined ? undefined : parseChildId(options.child)!;
    const pipelineDir =
      child === undefined ? join(dir, '.pipeline') : join(dir, '.pipeline', 'children', String(child));
    await mkdir(pipelineDir, { recursive: true });
    const aggregate = joinBuildReviewRubricOutcomes({
      lapId: options.lapId as never,
      snapshotDigest: 'sha256:current',
      results: {
        testQuality: {
          kind: 'infrastructure-failure',
          rubric: 'testQuality',
          reason: 'provider-error',
          detail: 'current diagnostic',
        },
      },
    } as never);

    const conductor = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: {
        run: vi.fn(async (step: StepName) => {
          if (step !== 'build_review') return { success: true };
          for (let fault = 0; fault < 3; fault++) {
            await bumpMechanicalFaultsInLedgerResult(
              dir,
              'build_review',
              {
                rubric: 'testQuality',
                reason: 'provider-error',
                detail: 'current diagnostic',
                lapId: options.lapId,
              },
              child,
            );
          }
          await writeFile(join(pipelineDir, 'build-review.json'), JSON.stringify(aggregate));
          return { success: false, currentLapMechanicalFault: true };
        }),
      },
      events: new ConductorEventEmitter(),
      mode: 'auto',
      daemon: true,
      fromStep: 'build_review',
      maxRetries: 3,
      childRegionLifecycle:
        child === undefined
          ? undefined
          : {
              resolveActiveChild: async () => ({ kind: 'no-child' }),
            },
    });
    if (child !== undefined) {
      (conductor as unknown as { activeRegionChild: typeof child }).activeRegionChild = child;
    }
    await conductor.run();
    return readFile(join(dir, '.pipeline', 'HALT'), 'utf8');
  }

  // Covers: task:7, task:rem-prd-audit-R1, task:rem-prd-audit-R3
  it('writes a child recovery command that the CLI accepts', async () => {
    const halt = await runExhaustedBuildReview({ child: 2, lapId: 'lap-child-2' });

    expect(halt).toContain(
      'ai-conductor build-review record-reduced-coverage --feature <feature-slug> --child 2 --lap lap-child-2 --rubric testQuality --rationale "<rationale>"',
    );
    expect(halt).toContain('3 of 3 shared faults consumed');

    const commandLine = halt
      .split('\n')
      .find((line) => line.includes('ai-conductor build-review record-reduced-coverage'))!;
    const argv = [
      'node',
      ...commandLine
        .slice(commandLine.indexOf('ai-conductor'))
        .replace(/\.$/, '')
        .replace('<feature-slug>', 'review-rubrics')
        .replace('"<rationale>"', 'risk')
        .split(' '),
    ];

    expect(detectBuildReviewRecordReducedCoverageCommand(argv)).toMatchObject({
      child: '2',
      lapId: 'lap-child-2',
      rubric: 'testQuality',
    });
  });

  // Covers: task:7, task:rem-prd-audit-R2
  it('keeps the flat aggregate-present recovery text byte-for-byte unchanged', async () => {
    const halt = await runExhaustedBuildReview({ lapId: 'lap-current' });

    expect(halt).toBe(
      [
        'build_review mechanical fault allowance exhausted: 3 of 3 shared faults consumed.',
        'Current lap lap-current: testQuality closed cause provider-error (current diagnostic).',
        '1. Record a reduced-coverage decision: ai-conductor build-review record-reduced-coverage --feature <feature-slug> --lap lap-current --rubric testQuality --rationale "<rationale>".',
        '2. Clear the documented terminal state: rm -f .pipeline/HALT .pipeline/HALT.class.',
        '',
      ].join('\n'),
    );
    expect(halt).not.toContain('--child');
  });
});

describe('renderExhaustedMechanicalBuildReviewHalt', () => {
  const entry = {
    mechanicalFaults: 3,
    lastMechanicalFault: {
      rubric: 'testQuality' as const,
      reason: 'provider-error' as const,
      lapId: 'lap-ledger-fault',
      detail: 'provider returned a malformed rubric payload',
    },
  };

  it('falls back to the ledger record when the current-lap aggregate is unavailable', () => {
    expect(renderExhaustedMechanicalBuildReviewHalt(entry, { malformed: true })).toContain(
      'Last recorded fault: testQuality closed cause provider-error on lap lap-ledger-fault (provider returned a malformed rubric payload).',
    );
  });

  it('keeps the aggregate-present recovery text byte-for-byte unchanged', () => {
    const aggregate = joinBuildReviewRubricOutcomes({
      lapId: 'lap-current' as never,
      snapshotDigest: 'sha256:current',
      results: {
        testQuality: {
          kind: 'infrastructure-failure',
          rubric: 'testQuality',
          reason: 'provider-error',
          detail: 'current diagnostic',
        },
      },
    } as never);

    expect(renderExhaustedMechanicalBuildReviewHalt(entry, aggregate)).toBe(
      [
        'build_review mechanical fault allowance exhausted: 3 of 3 shared faults consumed.',
        'Current lap lap-current: testQuality closed cause provider-error (current diagnostic).',
        '1. Record a reduced-coverage decision: ai-conductor build-review record-reduced-coverage --feature <feature-slug> --lap lap-current --rubric testQuality --rationale "<rationale>".',
        '2. Clear the documented terminal state: rm -f .pipeline/HALT .pipeline/HALT.class.',
      ].join('\n'),
    );
  });

  it('renders the child 2 recovery command with the other recovery lines unchanged', () => {
    const aggregate = joinBuildReviewRubricOutcomes({
      lapId: 'lap-current' as never,
      snapshotDigest: 'sha256:current',
      results: {
        testQuality: {
          kind: 'infrastructure-failure',
          rubric: 'testQuality',
          reason: 'provider-error',
          detail: 'current diagnostic',
        },
      },
    } as never);

    expect(renderExhaustedMechanicalBuildReviewHalt(entry, aggregate, parseChildId(2))).toBe(
      [
        'build_review mechanical fault allowance exhausted: 3 of 3 shared faults consumed.',
        'Current lap lap-current: testQuality closed cause provider-error (current diagnostic).',
        '1. Record a reduced-coverage decision: ai-conductor build-review record-reduced-coverage --feature <feature-slug> --child 2 --lap lap-current --rubric testQuality --rationale "<rationale>".',
        '2. Clear the documented terminal state: rm -f .pipeline/HALT .pipeline/HALT.class.',
      ].join('\n'),
    );
  });

  it('renders only child 3 in the reduced-coverage recovery command', () => {
    const aggregate = joinBuildReviewRubricOutcomes({
      lapId: 'lap-current' as never,
      snapshotDigest: 'sha256:current',
      results: {
        testQuality: {
          kind: 'infrastructure-failure',
          rubric: 'testQuality',
          reason: 'provider-error',
          detail: 'current diagnostic',
        },
      },
    } as never);

    expect(renderExhaustedMechanicalBuildReviewHalt(entry, aggregate, parseChildId(3)).split('\n')[2]).toBe(
      '1. Record a reduced-coverage decision: ai-conductor build-review record-reduced-coverage --feature <feature-slug> --child 3 --lap lap-current --rubric testQuality --rationale "<rationale>".',
    );
  });

  it('does not render a child recovery command when the valid current aggregate has no infrastructure failure', () => {
    const aggregate = joinBuildReviewRubricOutcomes({
      lapId: 'lap-current' as never,
      snapshotDigest: 'sha256:current',
      results: {
        testQuality: { kind: 'scope-empty', rubric: 'testQuality' },
      },
    } as never);

    expect(renderExhaustedMechanicalBuildReviewHalt(entry, aggregate, parseChildId(2))).toBe(
      'build_review mechanical fault allowance exhausted: 3 of 3 shared faults consumed; current-lap diagnostic is unavailable; Last recorded fault: testQuality closed cause provider-error on lap lap-ledger-fault (provider returned a malformed rubric payload).',
    );
  });

  it('renders a materialization excerpt from the current aggregate', () => {
    const aggregate = joinBuildReviewRubricOutcomes({
      lapId: 'lap-current' as never,
      snapshotDigest: 'sha256:current',
      results: {
        testQuality: {
          kind: 'infrastructure-failure',
          rubric: 'testQuality',
          reason: 'preflight-failed',
          detail: 'materialization-failed: boom-checkout',
        },
      },
    });

    expect(renderExhaustedMechanicalBuildReviewHalt(entry, aggregate)).toContain('boom-checkout');
  });
});
