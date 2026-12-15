// Covers: task:1, task:5, task:8, task:11, task:21
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  makeVerdictOutcome,
  makeNoVerdictOutcome,
  makeSkippedOutcome,
  buildParallelFailureEvents,
  classifyOutcome,
  runWithConcurrency,
  runGroupBranch as runGroupBranchProduction,
  runAuxiliaryGroupBranch,
  runAuxiliaryGroupBranches,
  type BranchOutcome,
  type BranchExecutorDeps,
  type GroupBranchAdmission,
  type GroupBranchAttempt,
  type GroupBranchLifecycleObserver,
  type GroupBranchRetry,
  type GroupBranchSettlement,
  type GroupMember,
  type GroupMemberStepEvent,
  type GroupResult,
} from '../../src/engine/group-core.js';
import type { StepRunResult, StepRunOptions, StepRunner } from '../../src/engine/conductor.js';
import type { StepName, ConductState } from '../../src/types/index.js';
import type { BuildReviewRubricResult } from '../../src/engine/build-review-domain.js';
import type { ResolvedBuildReviewRubricPolicy } from '../../src/engine/resolved-config.js';
import { mkdtemp, writeFile, mkdir, stat, utimes, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { DefaultStepRunner } from '../../src/engine/step-runners.js';
import { ProviderRuntimeSet } from '../../src/engine/provider-runtime.js';
import { executeProviderCandidates } from '../../src/engine/provider-execution.js';
import { ProviderSessionStore } from '../../src/engine/provider-session.js';
import { ModelAvailability } from '../../src/engine/model-availability.js';
import { CLAUDE_MODEL_POLICY, CODEX_MODEL_POLICY } from '../../src/engine/provider-model-policy.js';
import { SessionManager } from '../../src/execution/session.js';
import type { InvokeOptions, InvokeResult, LLMProvider } from '../../src/execution/llm-provider.js';

const { buildAsBuiltProjection, buildPrdAuditProjection } = vi.hoisted(() => ({
  buildAsBuiltProjection: vi.fn(),
  buildPrdAuditProjection: vi.fn(),
}));

vi.mock('../../src/engine/as-built-projection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/engine/as-built-projection.js')>()),
  buildAsBuiltProjection,
}));

vi.mock('../../src/engine/prd-audit-projection-runtime.js', () => ({
  buildPrdAuditProjection,
}));

/** Explicit test-only observer for fixtures unrelated to lifecycle assertions. */
const TEST_LIFECYCLE_OBSERVER: GroupBranchLifecycleObserver = {
  onAdmitted: () => undefined,
  onAttempt: () => undefined,
  onRetry: () => undefined,
  onSettled: () => undefined,
};

type TestBranchExecutorDeps = Omit<BranchExecutorDeps, 'lifecycleObserver'> & {
  lifecycleObserver?: GroupBranchLifecycleObserver;
};

function runGroupBranch(
  member: GroupMember,
  state: ConductState,
  deps: TestBranchExecutorDeps,
  maxRetries: number,
): Promise<BranchOutcome> {
  return runGroupBranchProduction(
    member,
    state,
    {
      ...deps,
      lifecycleObserver: deps.lifecycleObserver ?? TEST_LIFECYCLE_OBSERVER,
    },
    maxRetries,
  );
}

describe('group-core: BranchOutcome constructors', () => {
  it("makeVerdictOutcome builds a kind:'verdict' outcome carrying pass/fail/blocked", () => {
    const pass = makeVerdictOutcome('pass');
    expect(pass).toEqual({ kind: 'verdict', verdict: 'pass' });

    const fail = makeVerdictOutcome('fail');
    expect(fail).toEqual({ kind: 'verdict', verdict: 'fail' });

    const blocked = makeVerdictOutcome('blocked');
    expect(blocked).toEqual({ kind: 'verdict', verdict: 'blocked' });
  });

  it("makeNoVerdictOutcome builds a kind:'no-verdict' outcome carrying a reason", () => {
    const outcome = makeNoVerdictOutcome('retries exhausted');
    expect(outcome).toEqual({ kind: 'no-verdict', reason: 'retries exhausted' });
  });

  it("makeSkippedOutcome builds a kind:'skipped' outcome", () => {
    const outcome = makeSkippedOutcome();
    expect(outcome).toEqual({ kind: 'skipped' });
  });

  it('skipped is not the same outcome kind as no-verdict (skipped != no-verdict)', () => {
    const skipped = makeSkippedOutcome();
    const noVerdict = makeNoVerdictOutcome('timed out');
    expect(skipped.kind).not.toBe(noVerdict.kind);
    expect(skipped.kind).toBe('skipped');
    expect(noVerdict.kind).toBe('no-verdict');
  });
});

describe('group-core: exhaustive classify helper', () => {
  it('classifies a parked outcome distinctly from no-verdict or aborted', () => {
    expect(classifyOutcome({ kind: 'parked' } as unknown as BranchOutcome)).toBe('parked');
  });

  it('classifies a verdict outcome by its verdict value', () => {
    expect(classifyOutcome(makeVerdictOutcome('pass'))).toBe('verdict:pass');
    expect(classifyOutcome(makeVerdictOutcome('fail'))).toBe('verdict:fail');
    expect(classifyOutcome(makeVerdictOutcome('blocked'))).toBe('verdict:blocked');
  });

  it('classifies a no-verdict outcome', () => {
    expect(classifyOutcome(makeNoVerdictOutcome('infra error'))).toBe('no-verdict');
  });

  it('classifies a skipped outcome distinctly from no-verdict', () => {
    expect(classifyOutcome(makeSkippedOutcome())).toBe('skipped');
  });

  it('exhausts every BranchOutcome kind without a default branch (compile-time exhaustiveness)', () => {
    // This test exercises the runtime behavior of classifyOutcome for every
    // variant of the discriminated union. The implementation of
    // classifyOutcome MUST use a switch with no `default:` clause so that
    // adding a new BranchOutcome kind without updating classifyOutcome is a
    // compile error, not a silent runtime fallthrough.
    const outcomes: BranchOutcome[] = [
      makeVerdictOutcome('pass'),
      makeVerdictOutcome('fail'),
      makeVerdictOutcome('blocked'),
      makeNoVerdictOutcome('reason'),
      makeSkippedOutcome(),
      { kind: 'parked' },
    ];
    for (const outcome of outcomes) {
      expect(() => classifyOutcome(outcome)).not.toThrow();
    }
  });
});

describe('group-core: parked join behavior', () => {
  it('does not emit a parallel failure for a parked member', () => {
    expect(
      buildParallelFailureEvents('manual_test', [
        {
          name: 'parked-member',
          skill: 'manual-test',
          outcome: { kind: 'parked', attempt: 2 },
        },
      ]),
    ).toEqual([]);
  });

  it('emits a member-attributed parallel failure for a permission denial', () => {
    expect(
      buildParallelFailureEvents('manual_test', [
        {
          name: 'manual_test',
          skill: 'manual-test',
          outcome: {
            kind: 'permission-denied',
            provider: 'codex',
            reason: 'permission review denied',
          },
        },
      ]),
    ).toEqual([
      {
        type: 'parallel_failure',
        step: 'manual_test',
        branch: 'manual_test',
        error: 'branch manual_test failed: permission-denied',
      },
    ]);
  });
});

describe('group-core: GroupMember and GroupResult shapes', () => {
  it('accepts a GroupMember with name, skill, and outcome', () => {
    const member: GroupMember = {
      name: 'manual_test',
      skill: 'manual-test',
      outcome: makeVerdictOutcome('pass'),
    };
    expect(member.outcome.kind).toBe('verdict');
  });

  it('accepts a GroupResult aggregating members', () => {
    const result: GroupResult = {
      members: [
        { name: 'manual_test', skill: 'manual-test', outcome: makeVerdictOutcome('pass') },
        { name: 'prd_audit', skill: 'prd-audit', outcome: makeSkippedOutcome() },
      ],
    };
    expect(result.members).toHaveLength(2);
  });
});

describe('group-core: runWithConcurrency (capped fan-out semaphore)', () => {
  /** Deferred helper so tests can control exactly when a thunk resolves. */
  function deferred<T>(): {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
  } {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it('cap 2 with 3 thunks: the 3rd does not start until one of the first two completes', async () => {
    const started: string[] = [];
    const d1 = deferred<string>();
    const d2 = deferred<string>();
    const d3 = deferred<string>();

    const thunk1 = () => {
      started.push('a');
      return d1.promise;
    };
    const thunk2 = () => {
      started.push('b');
      return d2.promise;
    };
    const thunk3 = () => {
      started.push('c');
      return d3.promise;
    };

    const resultPromise = runWithConcurrency([thunk1, thunk2, thunk3], 2);

    // Let the microtask queue flush so the semaphore has a chance to launch
    // as many thunks as its cap permits.
    await Promise.resolve();
    await Promise.resolve();

    // Cap is 2: only the first two thunks should have started; the 3rd is
    // queued behind the semaphore.
    expect(started).toEqual(['a', 'b']);

    // Completing one of the first two frees a slot for the 3rd to start.
    d1.resolve('a-done');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(started).toEqual(['a', 'b', 'c']);

    d2.resolve('b-done');
    d3.resolve('c-done');

    const results = await resultPromise;
    expect(results).toEqual(['a-done', 'b-done', 'c-done']);
  });

  it('cap 1: execution is strictly sequential', async () => {
    const events: string[] = [];

    const makeThunk = (label: string, delayMs: number) => async () => {
      events.push(`start:${label}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      events.push(`end:${label}`);
      return label;
    };

    const results = await runWithConcurrency([makeThunk('a', 10), makeThunk('b', 5), makeThunk('c', 1)], 1);

    expect(events).toEqual(['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
    expect(results).toEqual(['a', 'b', 'c']);
  });

  it('results are returned in input order regardless of completion order', async () => {
    const makeThunk = (label: string, delayMs: number) => () =>
      new Promise<string>((resolve) => setTimeout(() => resolve(label), delayMs));

    // "b" finishes fastest, then "c", then "a" — but results must still
    // line up with the original thunk order.
    const results = await runWithConcurrency([makeThunk('a', 30), makeThunk('b', 5), makeThunk('c', 15)], 3);

    expect(results).toEqual(['a', 'b', 'c']);
  });

  it('propagates a thunk rejection while still running other thunks to completion', async () => {
    const makeThunk =
      (label: string, delayMs: number, shouldFail = false) =>
      () =>
        new Promise<string>((resolve, reject) => {
          setTimeout(() => {
            if (shouldFail) {
              reject(new Error(`${label} failed`));
            } else {
              resolve(label);
            }
          }, delayMs);
        });

    await expect(
      runWithConcurrency([makeThunk('a', 5), makeThunk('b', 1, true), makeThunk('c', 5)], 3),
    ).rejects.toThrow('b failed');
  });
});

describe('group-core: runAuxiliaryGroupBranch', () => {
  it('dispatches string member IDs through typed policy and outcome callbacks without lifecycle state', async () => {
    const policy: ResolvedBuildReviewRubricPolicy = {
      enabled: true,
      max_projection_bytes: 1_048_576,
      llm_provider: 'claude',
      model: 'sonnet',
      effort: 'medium',
      model_fallback_ladder: ['sonnet'],
      max_retries: 2,
      escalate: false,
      min_confidence: 0,
    };
    const outcome: BuildReviewRubricResult = {
      kind: 'skipped',
      rubric: 'testQuality',
      reason: 'disabled',
    };
    const execute = vi.fn(
      async (
        memberId: 'testQuality',
        receivedPolicy: ResolvedBuildReviewRubricPolicy,
      ): Promise<BuildReviewRubricResult> => {
        expect(memberId).toBe('testQuality');
        expect(receivedPolicy).toBe(policy);
        return outcome;
      },
    );

    await expect(runAuxiliaryGroupBranch('testQuality', policy, execute)).resolves.toBe(outcome);
    expect(execute).toHaveBeenCalledWith('testQuality', policy);
  });

  it('preserves the configured test-quality policy and attributed outcome', async () => {
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    const first = deferred<BuildReviewRubricResult>();
    const started: string[] = [];
    const policies: Record<'testQuality', ResolvedBuildReviewRubricPolicy> = {
      testQuality: {
        enabled: true,
        max_projection_bytes: 1_048_576,
        llm_provider: 'claude',
        model: 'sonnet',
        effort: 'medium',
        model_fallback_ladder: ['sonnet', 'opus'],
        max_retries: 2,
        escalate: false,
        min_confidence: 0,
      },
    };

    const outcomesPromise = runAuxiliaryGroupBranches(
      Object.entries(policies).map(([memberId, policy]) => ({ memberId, policy })),
      1,
      async (memberId, policy) => {
        started.push(memberId);
        expect(policy).toBe(policies[memberId as keyof typeof policies]);
        return first.promise;
      },
    );

    await Promise.resolve();
    expect(started).toEqual(['testQuality']);
    first.resolve({
      kind: 'judged',
      rubric: 'testQuality',
      lapId: 'lap-1' as never,
      snapshotDigest: 'digest',
      contractVersion: 'v1' as never,
      findings: [],
      verdict: 'PASS',
    });

    await expect(outcomesPromise).resolves.toEqual([
      {
        kind: 'judged',
        rubric: 'testQuality',
        lapId: 'lap-1',
        snapshotDigest: 'digest',
        contractVersion: 'v1',
        findings: [],
        verdict: 'PASS',
      },
    ]);
  });
});

describe('group-core: runGroupBranch (per-branch skill dispatch + fresh sessions)', () => {
  /** Minimal runner-spy: captures every (step, opts) call it receives. */
  function spyRunner(results: StepRunResult[]) {
    const calls: Array<{ step: StepName; opts?: StepRunOptions }> = [];
    let i = 0;
    return {
      // A "shared" session id field, mirroring DefaultStepRunner's private
      // this.sessionId — the branch executor must never mutate this.
      sharedSessionId: 'SHARED-MAIN-SESSION',
      calls,
      run: async (step: StepName, _state: ConductState, opts?: StepRunOptions) => {
        calls.push({ step, opts });
        const result = results[i] ?? results.at(-1) ?? { success: true };
        i += 1;
        return result;
      },
    };
  }

  const fakeState = {} as ConductState;

  describe('post-success verification', () => {
    function verificationMember(): GroupMember {
      return {
        name: 'manual_test',
        skill: 'manual-test',
        outcome: makeSkippedOutcome(),
      };
    }

    function successfulRunner() {
      const calls: StepName[] = [];
      return {
        calls,
        run: async (step: StepName): Promise<StepRunResult> => {
          calls.push(step);
          return { success: true };
        },
      };
    }

    it('retries a successful dispatch whose verification fails, then passes', async () => {
      const runner = successfulRunner();
      const retries: GroupBranchRetry[] = [];
      const verifyDispatch = vi
        .fn<NonNullable<BranchExecutorDeps['verifyDispatch']>>()
        .mockResolvedValueOnce('no current verdict')
        .mockResolvedValueOnce(undefined);

      const outcome = await runGroupBranch(
        verificationMember(),
        fakeState,
        {
          stepRunner: runner,
          verifyDispatch,
          lifecycleObserver: {
            ...TEST_LIFECYCLE_OBSERVER,
            onRetry: (observation) => {
              retries.push(observation);
            },
          },
        },
        3,
      );

      expect({ outcome, runnerCalls: runner.calls.length, retries: retries.length }).toEqual({
        outcome: { kind: 'verdict', verdict: 'pass' },
        runnerCalls: 2,
        retries: 1,
      });
    });

    it('returns the final verification failure when verification exhausts retries', async () => {
      const runner = successfulRunner();
      const verifyDispatch = vi
        .fn<NonNullable<BranchExecutorDeps['verifyDispatch']>>()
        .mockResolvedValue('no current verdict');

      const outcome = await runGroupBranch(verificationMember(), fakeState, { stepRunner: runner, verifyDispatch }, 2);

      expect({ outcome, runnerCalls: runner.calls.length }).toEqual({
        outcome: { kind: 'no-verdict', reason: 'no current verdict' },
        runnerCalls: 2,
      });
    });

    it('shares one retry budget between runner and verification failures', async () => {
      const runner = spyRunner([{ success: false, output: 'runner failed' }, { success: true }, { success: true }]);
      const verifyDispatch = vi
        .fn<NonNullable<BranchExecutorDeps['verifyDispatch']>>()
        .mockResolvedValue('no current verdict');

      const outcome = await runGroupBranch(verificationMember(), fakeState, { stepRunner: runner, verifyDispatch }, 2);

      expect({
        outcome,
        runnerCalls: runner.calls.length,
        verificationCalls: verifyDispatch.mock.calls.length,
      }).toEqual({
        outcome: { kind: 'no-verdict', reason: 'no current verdict' },
        runnerCalls: 2,
        verificationCalls: 1,
      });
    });

    it('settles a thrown verifier without rejecting and preserves the one-call result without a verifier', async () => {
      const throwingRunner = successfulRunner();
      const verifyDispatch = vi
        .fn<NonNullable<BranchExecutorDeps['verifyDispatch']>>()
        .mockRejectedValue(new Error('verify crashed'));

      await expect(
        runGroupBranch(verificationMember(), fakeState, { stepRunner: throwingRunner, verifyDispatch }, 1),
      ).resolves.toEqual({ kind: 'no-verdict', reason: 'verify crashed' });
      expect(throwingRunner.calls).toHaveLength(1);

      const unverifiedRunner = successfulRunner();
      const outcome = await runGroupBranch(verificationMember(), fakeState, { stepRunner: unverifiedRunner }, 1);

      expect({ outcome, runnerCalls: unverifiedRunner.calls.length }).toEqual({
        outcome: { kind: 'verdict', verdict: 'pass' },
        runnerCalls: 1,
      });
    });
  });

  it('cold-starts a provider-session branch retry without changing the serial session', async () => {
    const providerExecutor = vi.fn(executeProviderCandidates);
    const invoke = vi
      .fn<LLMProvider['invoke']>()
      .mockResolvedValueOnce({ success: false, output: 'retry', exitCode: 1 })
      .mockResolvedValueOnce({ success: true, output: 'passed', exitCode: 0 });
    const provider: LLMProvider = {
      supportsSessionResume: true,
      lifecycleCapability: { synchronousSpawnPermit: true },
      invoke,
    };
    const sessionIds = ['manual-claude-attempt-1', 'manual-claude-attempt-2'];
    const sessions = new ProviderSessionStore({
      createSessionId: () => sessionIds.shift()!,
    });
    const runtimes = new ProviderRuntimeSet([
      {
        key: 'claude',
        provider,
        policy: CLAUDE_MODEL_POLICY,
        builtIn: true,
        availability: new ModelAvailability(CLAUDE_MODEL_POLICY.modelFallbackLadder),
      },
    ]);
    const runner = new DefaultStepRunner(provider, 'captured-session', '/tmp/project', {
      mode: 'interactive',
      config: {
        llm_provider: 'claude',
        steps: {
          manual_test: {
            llm_provider: 'claude',
            escalate: false,
          },
        },
      },
      sessionStore: sessions,
      providerRuntimes: runtimes,
      configuredProviders: ['claude'],
      providerExecutor,
      providerExecution: {
        configuredProviders: ['claude'],
        runtimes,
        sessions,
        prepareCandidateSelfHost: async () => ({
          executable: 'test-provider',
          env: {},
          args: [],
          shipValidatorProtection: { kind: 'protected' as const, evidence: 'unit fixture: no child process runs' },
          teardown: async () => {},
        }),
      },
    });

    await runGroupBranch(
      {
        name: 'manual_test',
        skill: 'manual-test',
        outcome: makeSkippedOutcome(),
      },
      fakeState,
      { stepRunner: runner },
      2,
    );

    expect({
      retryPolicy: providerExecutor.mock.calls.map(([input]) => ({
        attempt: input.attempt,
        escalate: input.escalate,
      })),
    }).toEqual({
      retryPolicy: [
        { attempt: 1, escalate: false },
        { attempt: 2, escalate: false },
      ],
    });
    // Fresh session per attempt: each retry mints its own unused UUID and
    // never resumes — store-derived ids (removed by design) must not appear.
    const attemptSessions = invoke.mock.calls.map(([options]) => ({
      sessionId: options.sessionId,
      resume: options.resume,
    }));
    expect(attemptSessions.map(({ resume }) => resume)).toEqual([false, false]);
    expect(new Set(attemptSessions.map(({ sessionId }) => sessionId)).size).toBe(2);
    for (const { sessionId } of attemptSessions) {
      expect(sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    }
  });

  it('routes reversed concurrent members through provider-local branch scopes without mutating serial authority', async () => {
    const pipelineDir = await mkdtemp(join(tmpdir(), 'group-provider-routing-'));
    try {
      buildAsBuiltProjection.mockResolvedValue({
        ok: true,
        projection: {
          version: 1,
          diff: { changedFiles: [], hunks: [], omittedFiles: [] },
          tasks: [],
          storyCriteria: [],
          diagrams: [],
          governingAdrs: [],
          priorFindings: [],
          assignment: { version: 1, obligations: [] },
          policy: {
            reachability: { enabled: true, reason: 'test' },
            planGap: { enabled: true, reason: 'test' },
            adrCompliance: { enabled: false, reason: 'test' },
            diagramDrift: { enabled: false, reason: 'test' },
          },
        },
      });
      buildPrdAuditProjection.mockResolvedValue({
        ok: true,
        projection: {
          version: 1,
          plan: { intent: 'Audit the typed verdict.' },
          criteria: [
            {
              id: 'S1.1',
              storyId: '1',
              kind: 'happy',
              text: 'The audit returns a typed verdict.',
              requirementAssociations: [],
            },
          ],
          assignment: {
            version: 1,
            units: [
              {
                criterionId: 'S1.1',
                sealedTextDigest: `sha256:${'a'.repeat(64)}`,
                requirementAssociations: [],
                taskEvidence: [],
                dependencies: [
                  { kind: 'implementation', path: 'src/example.ts', digest: `sha256:${'b'.repeat(64)}` },
                ],
              },
            ],
          },
          tasks: [],
          prd: { kind: 'absent' },
          coherence: { kind: 'absent' },
          unverifiedDoneWhen: [],
          changes: {
            base: 'base',
            head: 'head',
            changedFiles: [{ path: 'src/example.ts', additions: 1, deletions: 0 }],
            excerpts: [],
            omittedFiles: [],
          },
          history: { kind: 'absent' },
        },
      });
      const deferred = <T,>() => {
        let resolve!: (value: T) => void;
        const promise = new Promise<T>((done) => {
          resolve = done;
        });
        return { promise, resolve };
      };
      const manualFirst = deferred<InvokeResult>();
      const prdFirst = deferred<InvokeResult>();
      let manualCalls = 0;
      const manualDispatch = vi.fn(async (): Promise<InvokeResult> => {
        manualCalls += 1;
        return manualCalls === 1 ? manualFirst.promise : { success: true, output: 'manual passed', exitCode: 0 };
      });
      const prdDispatch = vi.fn(async (): Promise<InvokeResult> => prdFirst.promise);
      const architectureDispatch = vi.fn(async (): Promise<InvokeResult> => {
        throw new Error('architecture provider crashed');
      });
      const routeDispatch = (options: InvokeOptions) => {
        if (options.prompt === '/manual-test') return manualDispatch();
        if (options.prompt === '/prd-audit') return prdDispatch();
        return architectureDispatch();
      };
      const capturedDispatch = vi.fn(routeDispatch);
      const codexDispatch = vi.fn((options: InvokeOptions) =>
        options.prompt === '$manual-test' ? manualDispatch() : architectureDispatch(),
      );
      const claudeDispatch = vi.fn((_options: InvokeOptions) => prdDispatch());
      const provider = (dispatch: LLMProvider['invoke']): LLMProvider => ({
        lifecycleCapability: { synchronousSpawnPermit: true },
        invoke: vi.fn(async (options: InvokeOptions) => {
          const permit = options.spawnPermit?.();
          if (permit && !permit.permitted) {
            throw new Error(`provider spawn denied: ${permit.reason}`);
          }
          return dispatch(options);
        }),
      });
      const legacySession = new SessionManager(pipelineDir);
      const ids = [
        'serial-claude-session',
        'manual-codex-attempt-1',
        'prd-claude-session',
        'manual-codex-attempt-2',
        'architecture-codex-session',
      ][Symbol.iterator]();
      const sessions = new ProviderSessionStore({
        createSessionId: () => ids.next().value ?? 'unexpected-session',
        legacy: { providerKey: 'claude', session: legacySession },
      });
      await sessions.beginStep('build');
      await sessions.prepare('claude');
      const serialBefore = {
        session: sessions.current('claude'),
        legacyId: await legacySession.getSessionId(),
        legacyCreated: await legacySession.isSessionCreated(),
      };
      const beginBranch = vi.spyOn(sessions, 'beginBranch');
      const runtimes = new ProviderRuntimeSet([
        {
          key: 'claude',
          provider: provider(claudeDispatch),
          nativeSchemaCapability: { nativeOutputSchema: true },
          policy: CLAUDE_MODEL_POLICY,
          builtIn: true,
          availability: new ModelAvailability(CLAUDE_MODEL_POLICY.modelFallbackLadder),
        },
        {
          key: 'codex',
          provider: provider(codexDispatch),
          nativeSchemaCapability: { nativeOutputSchema: true },
          policy: CODEX_MODEL_POLICY,
          builtIn: true,
          availability: new ModelAvailability(CODEX_MODEL_POLICY.modelFallbackLadder),
        },
      ]);
      const runner = new DefaultStepRunner(provider(capturedDispatch), 'captured-session', '/tmp/project', {
        mode: 'interactive',
        config: {
          llm_provider: ['claude', 'codex'],
          steps: {
            manual_test: { llm_provider: 'codex' },
            prd_audit: { llm_provider: 'claude' },
            architecture_review_as_built: { llm_provider: 'codex' },
          },
        },
        sessionStore: sessions,
        gitRunner: async (args) =>
          args[0] === 'rev-parse' && args[1] === 'HEAD'
            ? { exitCode: 0, stdout: 'head\n', stderr: '' }
            : { exitCode: 1, stdout: '', stderr: 'unexpected git command' },
        providerRuntimes: runtimes,
        configuredProviders: ['claude', 'codex'],
        providerExecution: {
          configuredProviders: ['claude', 'codex'],
          runtimes,
          sessions,
          prepareCandidateSelfHost: async () => ({
            executable: 'test-provider',
            env: {},
            args: [],
            shipValidatorProtection: { kind: 'protected' as const, evidence: 'unit fixture: no child process runs' },
            teardown: async () => {},
          }),
        },
      });
      const members = {
        manual: {
          name: 'manual_test',
          skill: 'manual-test',
          outcome: makeSkippedOutcome(),
        },
        prd: {
          name: 'prd_audit',
          skill: 'prd-audit',
          outcome: makeSkippedOutcome(),
        },
        architecture: {
          name: 'architecture_review_as_built',
          skill: 'architecture-review',
          outcome: makeSkippedOutcome(),
        },
      } satisfies Record<string, GroupMember>;
      const resultEvents: Array<{
        member: string;
        outcome: GroupMemberStepEvent['outcome'];
      }> = [];
      const completionOrder: string[] = [];
      const onMemberEvent = (event: GroupMemberStepEvent) => {
        if (event.phase === 'result') {
          resultEvents.push({
            member: event.member,
            outcome: event.outcome,
          });
        }
      };
      const manualPromise = runGroupBranch(members.manual, fakeState, { stepRunner: runner, onMemberEvent }, 2).then(
        (outcome) => {
          completionOrder.push('manual_test');
          return outcome;
        },
      );
      const prdPromise = runGroupBranch(members.prd, fakeState, { stepRunner: runner, onMemberEvent }, 1).then(
        (outcome) => {
          completionOrder.push('prd_audit');
          return outcome;
        },
      );
      await vi.waitFor(() => {
        expect(manualDispatch).toHaveBeenCalledOnce();
        expect(prdDispatch).toHaveBeenCalledOnce();
      });
      prdFirst.resolve({
        success: true,
        output: 'prd passed',
        exitCode: 0,
        finalStructuredResult: {
          version: 'v1',
          criterionJudgments: [
            {
              criterion: { storyId: '1', ordinal: 1 },
              grade: 'PASS',
              evidence: 'The fixture returns a valid terminal judgment.',
              rationale: 'The only active criterion is satisfied.',
              requirementAssociations: [],
              evidenceTaskIds: [],
            },
          ],
          noOwnerObservations: [],
        },
      });
      await prdPromise;
      manualFirst.resolve({
        success: false,
        output: 'manual retry',
        exitCode: 1,
      });
      const manualOutcome = await manualPromise;
      const prdOutcome = await prdPromise;
      const architectureOutcome = await runGroupBranch(
        members.architecture,
        fakeState,
        { stepRunner: runner, onMemberEvent },
        1,
      );
      const codexCalls = codexDispatch.mock.calls.map(([options]) => ({
        prompt: options.prompt.startsWith('$architecture-review --as-built\n\nAS-BUILT INPUT PROJECTION')
          ? '$architecture-review --as-built'
          : options.prompt,
        sessionId: options.sessionId,
        resume: options.resume,
        cwd: options.cwd,
        interactive: options.interactive,
        dangerouslySkipPermissions: options.dangerouslySkipPermissions,
        model: options.model,
        effort: options.effort,
      }));
      const claudeCalls = claudeDispatch.mock.calls.map(([options]) => ({
        prompt: options.prompt.startsWith('/prd-audit\n\nPRD-AUDIT EVIDENCE') ? '/prd-audit' : options.prompt,
        sessionId: options.sessionId,
        resume: options.resume,
        cwd: options.cwd,
        interactive: options.interactive,
        dangerouslySkipPermissions: options.dangerouslySkipPermissions,
        model: options.model,
        effort: options.effort,
      }));

      // Branch scheduling is concurrent, so the opaque IDs' global minting
      // order is intentionally unspecified. The contract is that each
      // invocation, including the manual retry, owns a fresh branch session.
      expect(new Set([...codexCalls, ...claudeCalls].map(({ sessionId }) => sessionId)).size).toBe(4);

      expect({
        capturedCalls: capturedDispatch.mock.calls,
        beginBranchCalls: beginBranch.mock.calls,
        codexCalls: codexCalls.map(({ sessionId: _sessionId, ...call }) => ({
          ...call,
        })),
        claudeCalls: claudeCalls.map(({ sessionId: _sessionId, ...call }) => ({
          ...call,
        })),
        completionOrder,
        resultEvents,
        outcomes: {
          manual: classifyOutcome(manualOutcome),
          prd: classifyOutcome(prdOutcome),
          architecture: classifyOutcome(architectureOutcome),
        },
        serialBefore,
        serialAfter: {
          session: sessions.current('claude'),
          legacyId: await legacySession.getSessionId(),
          legacyCreated: await legacySession.isSessionCreated(),
        },
      }).toEqual({
        capturedCalls: [],
        beginBranchCalls: [['manual_test'], ['prd_audit'], ['architecture_review_as_built']],
        codexCalls: [
          {
            prompt: '$manual-test',
            resume: false,
            cwd: '/tmp/project',
            interactive: true,
            dangerouslySkipPermissions: false,
            model: 'gpt-5.6-terra',
            effort: 'medium',
          },
          {
            prompt: '$manual-test',
            resume: false,
            cwd: '/tmp/project',
            interactive: true,
            dangerouslySkipPermissions: false,
            model: 'gpt-5.6-terra',
            effort: 'high',
          },
          {
            prompt: '$architecture-review --as-built',
            resume: false,
            cwd: '/tmp/project',
            interactive: false,
            dangerouslySkipPermissions: true,
            model: 'gpt-5.6-sol',
            effort: 'high',
          },
        ],
        claudeCalls: [
          {
            prompt: '/prd-audit',
            resume: false,
            cwd: '/tmp/project',
            interactive: false,
            dangerouslySkipPermissions: true,
            model: 'opus',
            effort: 'high',
          },
        ],
        completionOrder: ['prd_audit', 'manual_test'],
        resultEvents: [
          { member: 'prd_audit', outcome: 'verdict:pass' },
          { member: 'manual_test', outcome: 'verdict:pass' },
          {
            member: 'architecture_review_as_built',
            outcome: 'no-verdict',
          },
        ],
        outcomes: {
          manual: 'verdict:pass',
          prd: 'verdict:pass',
          architecture: 'no-verdict',
        },
        serialBefore: {
          session: { id: 'serial-claude-session' },
          legacyId: 'serial-claude-session',
          legacyCreated: false,
        },
        serialAfter: {
          session: { id: 'serial-claude-session' },
          legacyId: 'serial-claude-session',
          legacyCreated: false,
        },
      });
    } finally {
      buildAsBuiltProjection.mockReset();
      buildPrdAuditProjection.mockReset();
      await rm(pipelineDir, { recursive: true, force: true });
    }
  });

  it('two members dispatch two invocations with their own step names and two distinct fresh session ids', async () => {
    const runnerA = spyRunner([{ success: true }]);
    const runnerB = spyRunner([{ success: true }]);

    const memberA: GroupMember = {
      name: 'manual_test' as StepName as unknown as string,
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };
    const memberB: GroupMember = {
      name: 'prd_audit' as StepName as unknown as string,
      skill: 'prd-audit',
      outcome: makeSkippedOutcome(),
    };

    await runGroupBranch(memberA, fakeState, { stepRunner: runnerA }, 3);
    await runGroupBranch(memberB, fakeState, { stepRunner: runnerB }, 3);

    expect(runnerA.calls).toHaveLength(1);
    expect(runnerB.calls).toHaveLength(1);
    expect(runnerA.calls[0]!.step).toBe('manual_test');
    expect(runnerB.calls[0]!.step).toBe('prd_audit');

    const sessionA = runnerA.calls[0]!.opts?.sessionId;
    const sessionB = runnerB.calls[0]!.opts?.sessionId;
    expect(sessionA).toBeTruthy();
    expect(sessionB).toBeTruthy();
    expect(sessionA).not.toBe(sessionB);

    // First attempt is always a fresh, non-resumed session.
    expect(runnerA.calls[0]!.opts?.resume).toBe(false);
    expect(runnerB.calls[0]!.opts?.resume).toBe(false);
  });

  it('cold-starts a scalar branch retry with a freshly minted session id', async () => {
    const runner = spyRunner([{ success: false, output: 'transient failure' }, { success: true }]);
    const member: GroupMember = {
      name: 'manual_test' as unknown as string,
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };
    const ids = ['manual-attempt-1', 'manual-attempt-2'];

    const outcome = await runGroupBranch(
      member,
      fakeState,
      { stepRunner: runner, mintSessionId: () => ids.shift()! },
      3,
    );

    expect(runner.calls).toHaveLength(2);
    const firstSessionId = runner.calls[0]!.opts?.sessionId;
    const secondSessionId = runner.calls[1]!.opts?.sessionId;
    expect(firstSessionId).toBe('manual-attempt-1');
    expect(secondSessionId).toBe('manual-attempt-2');
    expect(runner.calls[0]!.opts?.resume).toBe(false);
    expect(runner.calls[1]!.opts?.resume).toBe(false);
    expect(classifyOutcome(outcome)).toBe('verdict:pass');
  });

  it('settles a member as parked when the feature parks before its retry', async () => {
    const runner = spyRunner([{ success: false, output: 'retry' }]);
    const member: GroupMember = { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() };
    const outcome = await runGroupBranch(
      member,
      fakeState,
      { stepRunner: runner, operatorParkBoundary: async () => true },
      3,
    );

    expect({ outcome, calls: runner.calls.length }).toEqual({
      outcome: { kind: 'parked', attempt: 2 },
      calls: 1,
    });
  });

  it('fails toward parked when the retry park predicate rejects', async () => {
    const runner = spyRunner([{ success: false, output: 'retry' }]);
    const member: GroupMember = { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() };
    const boundary = vi.fn(async () => {
      throw new Error('park state unavailable');
    });

    const outcome = await runGroupBranch(member, fakeState, { stepRunner: runner, operatorParkBoundary: boundary }, 3);

    expect({ outcome, dispatches: runner.calls.length, boundaryCalls: boundary.mock.calls.length }).toEqual({
      outcome: { kind: 'parked', attempt: 2 },
      dispatches: 1,
      boundaryCalls: 1,
    });
  });

  it.each([['rate limit', { success: false, rateLimited: true }]])(
    'parks after a %s free retry without redispatching the member',
    async (_name, firstResult) => {
      const runner = spyRunner([firstResult]);
      const member: GroupMember = { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() };
      const boundary = vi.fn(async () => true);

      const outcome = await runGroupBranch(
        member,
        fakeState,
        { stepRunner: runner, operatorParkBoundary: boundary, rateLimitSleep: async () => {} },
        1,
      );

      expect({ outcome, dispatches: runner.calls.length, boundaryCalls: boundary.mock.calls.length }).toEqual({
        outcome: { kind: 'parked', attempt: 1 },
        dispatches: 1,
        boundaryCalls: 1,
      });
    },
  );

  it('retains ordered observed intervals from unsuccessful scalar attempts followed by success', async () => {
    const firstInterval = { startedAtMs: 100, durationMs: 10 };
    const secondInterval = { startedAtMs: 200, durationMs: 20 };
    const runner = spyRunner([
      {
        success: false,
        output: 'transient failure',
        observedIntervals: [firstInterval],
      },
      {
        success: true,
        observedIntervals: [secondInterval],
      },
    ]);
    const member: GroupMember = {
      name: 'manual_test',
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };

    const outcome = await runGroupBranch(member, fakeState, { stepRunner: runner }, 2);

    expect(outcome).toEqual({
      kind: 'verdict',
      verdict: 'pass',
      observedIntervals: [firstInterval, secondInterval],
    });
  });

  it('the shared runner session id is unchanged after a group run', async () => {
    const runner = spyRunner([{ success: true }]);
    const member: GroupMember = {
      name: 'manual_test' as unknown as string,
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };

    await runGroupBranch(member, fakeState, { stepRunner: runner }, 3);

    expect(runner.sharedSessionId).toBe('SHARED-MAIN-SESSION');
  });

  it('exhausting max_retries without success returns a no-verdict outcome', async () => {
    const runner = spyRunner([
      { success: false, output: 'fail 1' },
      { success: false, output: 'fail 2' },
    ]);
    const member: GroupMember = {
      name: 'manual_test' as unknown as string,
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };

    const outcome = await runGroupBranch(member, fakeState, { stepRunner: runner }, 2);

    expect(runner.calls).toHaveLength(2);
    expect(classifyOutcome(outcome)).toBe('no-verdict');
  });

  it('retains ordered observed intervals from every scalar attempt when retries are exhausted', async () => {
    const firstInterval = { startedAtMs: 300, durationMs: 30 };
    const secondInterval = { startedAtMs: 400, durationMs: 40 };
    const runner = spyRunner([
      {
        success: false,
        output: 'fail 1',
        observedIntervals: [firstInterval],
      },
      {
        success: false,
        output: 'fail 2',
        observedIntervals: [secondInterval],
      },
    ]);
    const member: GroupMember = {
      name: 'manual_test',
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };

    const outcome = await runGroupBranch(member, fakeState, { stepRunner: runner }, 2);

    expect(outcome).toEqual({
      kind: 'no-verdict',
      reason: 'fail 2',
      observedIntervals: [firstInterval, secondInterval],
    });
  });
});

describe('group-core: runGroupBranch rate-limit pass-through into shared episode', () => {
  /** Minimal runner-spy: captures every (step, opts) call it receives. */
  function spyRunner(results: StepRunResult[]) {
    const calls: Array<{ step: StepName; opts?: StepRunOptions }> = [];
    let i = 0;
    return {
      calls,
      run: async (step: StepName, _state: ConductState, opts?: StepRunOptions) => {
        calls.push({ step, opts });
        const result = results[i] ?? results.at(-1) ?? { success: true };
        i += 1;
        return result;
      },
    };
  }

  /** Fake shared rate-limit episode — spies on enter()/clear() calls. */
  function fakeEpisode() {
    const enterCalls: number[] = [];
    let clearCalls = 0;
    let latestDeadline: number | null = null;
    return {
      enterCalls,
      get clearCalls() {
        return clearCalls;
      },
      get latestDeadline() {
        return latestDeadline;
      },
      enter: (untilMs: number) => {
        enterCalls.push(untilMs);
        if (latestDeadline === null || untilMs > latestDeadline) {
          latestDeadline = untilMs;
        }
      },
      active: (nowMs?: number) => {
        const now = nowMs ?? Date.now();
        return latestDeadline !== null && now < latestDeadline;
      },
      clear: async (_signal?: AbortSignal) => {
        clearCalls += 1;
      },
      nextWaitSeconds: (_baseSeconds?: number) => 60,
    };
  }

  const fakeState = {} as ConductState;

  it('a rate-limited result calls episode.enter(deadline), awaits episode.clear(), and does NOT burn retry budget', async () => {
    const deadline = Date.now() + 60_000;
    const runner = spyRunner([{ success: false, rateLimited: true, deadline }, { success: true }]);
    const episode = fakeEpisode();
    const member: GroupMember = {
      name: 'manual_test' as unknown as string,
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };

    const outcome = await runGroupBranch(member, fakeState, { stepRunner: runner, rateLimitEpisode: episode }, 2);

    // Two run() invocations happened (the rate-limited one + the retry that
    // succeeds), but only ONE counts against the retry budget of 2 — the
    // rate-limited cycle must not consume an attempt. Since it succeeded on
    // the very next call, the branch outcome is a pass.
    expect(runner.calls).toHaveLength(2);
    expect(classifyOutcome(outcome)).toBe('verdict:pass');

    expect(episode.enterCalls).toEqual([deadline]);
    expect(episode.clearCalls).toBe(1);
  });

  it('opens and persists a shared suppression window only for a usage-exhausted group member', async () => {
    const deadline = Date.now() + 60_000;
    const runner = spyRunner([
      { success: false, rateLimited: true, usageExhausted: true, actualProvider: 'codex', deadline },
      { success: true },
    ]);
    const suppress = vi.fn();
    const onProviderSuppressed = vi.fn();
    const providerAvailability = { suppress, isAvailable: () => true };
    const member: GroupMember = { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() };

    await runGroupBranch(
      member,
      fakeState,
      {
        stepRunner: runner,
        rateLimitEpisode: fakeEpisode(),
        providerAvailability,
        onProviderSuppressed,
      },
      1,
    );

    expect({ suppress: suppress.mock.calls, persisted: onProviderSuppressed.mock.calls }).toEqual({
      suppress: [['codex', deadline]],
      persisted: [['codex', deadline]],
    });
  });

  it('does not open or persist a suppression window for authentication failure', async () => {
    const suppress = vi.fn();
    const onProviderSuppressed = vi.fn();
    const providerAvailability = { suppress, isAvailable: () => true };
    const member: GroupMember = { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() };

    await runGroupBranch(
      member,
      fakeState,
      {
        stepRunner: spyRunner([{ success: false, authFailure: true, actualProvider: 'codex' }]),
        providerAvailability,
        onProviderSuppressed,
      },
      1,
    );

    expect({ suppress: suppress.mock.calls, persisted: onProviderSuppressed.mock.calls }).toEqual({
      suppress: [],
      persisted: [],
    });
  });

  it("a rate-limited branch that never gets an extra attempt beyond max_retries still isn't charged for the rate-limit cycle", async () => {
    // maxRetries=1: a single real attempt is allowed. The FIRST call is
    // rate-limited (not a real attempt), so the branch gets exactly one
    // real attempt after that — which fails — producing no-verdict, not
    // an outcome starved by the rate-limit cycle counting against budget.
    const runner = spyRunner([
      { success: false, rateLimited: true, deadline: Date.now() + 1000 },
      { success: false, output: 'real failure' },
    ]);
    const episode = fakeEpisode();
    const member: GroupMember = {
      name: 'manual_test' as unknown as string,
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };

    const outcome = await runGroupBranch(member, fakeState, { stepRunner: runner, rateLimitEpisode: episode }, 1);

    expect(runner.calls).toHaveLength(2);
    expect(classifyOutcome(outcome)).toBe('no-verdict');
    expect(episode.clearCalls).toBe(1);
  });

  it('two branches hitting rate limits concurrently share ONE episode, with the later deadline winning (extension)', async () => {
    const earlierDeadline = Date.now() + 30_000;
    const laterDeadline = Date.now() + 90_000;

    const runnerA = spyRunner([{ success: false, rateLimited: true, deadline: earlierDeadline }, { success: true }]);
    const runnerB = spyRunner([{ success: false, rateLimited: true, deadline: laterDeadline }, { success: true }]);
    const episode = fakeEpisode();

    const memberA: GroupMember = {
      name: 'manual_test' as unknown as string,
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };
    const memberB: GroupMember = {
      name: 'prd_audit' as unknown as string,
      skill: 'prd-audit',
      outcome: makeSkippedOutcome(),
    };

    await Promise.all([
      runGroupBranch(memberA, fakeState, { stepRunner: runnerA, rateLimitEpisode: episode }, 2),
      runGroupBranch(memberB, fakeState, { stepRunner: runnerB, rateLimitEpisode: episode }, 2),
    ]);

    // Both branches fed their deadlines into the SAME shared episode instance.
    expect(episode.enterCalls).toContain(earlierDeadline);
    expect(episode.enterCalls).toContain(laterDeadline);
    // The episode reflects the extended (later) deadline — later-deadline-wins.
    expect(episode.latestDeadline).toBe(laterDeadline);
  });

  it('without a rateLimitEpisode dep, a rate-limited branch waits out its deadline before redispatching, without burning budget', async () => {
    const runner = spyRunner([{ success: false, rateLimited: true, deadline: Date.now() + 60_000 }, { success: true }]);
    const dispatchesAtWait: number[] = [];
    const waits: number[] = [];
    const rateLimitSleep = async (ms: number) => {
      waits.push(ms);
      dispatchesAtWait.push(runner.calls.length);
    };

    const outcome = await runGroupBranch(
      { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() },
      fakeState,
      { stepRunner: runner, rateLimitSleep },
      1,
    );

    expect(dispatchesAtWait).toEqual([1]);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(55_000);
    expect(waits[0]).toBeLessThanOrEqual(60_000);
    expect(runner.calls).toHaveLength(2);
    expect(classifyOutcome(outcome)).toBe('verdict:pass');
  });

  it('an already-expired deadline never enters the shared episode, so other members keep their backoff', async () => {
    const runner = spyRunner([{ success: false, rateLimited: true, deadline: Date.now() - 1_000 }, { success: true }]);
    const episode = fakeEpisode();

    const outcome = await runGroupBranch(
      { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() },
      fakeState,
      { stepRunner: runner, rateLimitEpisode: episode },
      1,
    );

    expect(episode.enterCalls).toEqual([]);
    expect(episode.clearCalls).toBe(1);
    expect(classifyOutcome(outcome)).toBe('verdict:pass');
  });

  it('settles no-verdict after three undated rate-limit waits without a fourth wait', async () => {
    const runner = spyRunner([
      { success: false, rateLimited: true },
      { success: false, rateLimited: true },
      { success: false, rateLimited: true },
      { success: false, rateLimited: true },
    ]);
    const episode = fakeEpisode();
    const outcome = await runGroupBranch(
      { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() },
      fakeState,
      { stepRunner: runner, rateLimitEpisode: episode },
      1,
    );

    expect(runner.calls).toHaveLength(4);
    expect(outcome).toEqual(
      expect.objectContaining({
        kind: 'no-verdict',
        reason: 'rate-limit waits exhausted: classified as rate-limited after 3 consecutive waits without a reset time',
      }),
    );
    expect(episode.clearCalls).toBe(3);
  });

  it('allows three undated rate-limit waits before a passing branch result', async () => {
    const runner = spyRunner([
      { success: false, rateLimited: true },
      { success: false, rateLimited: true },
      { success: false, rateLimited: true },
      { success: true },
    ]);

    const outcome = await runGroupBranch(
      { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() },
      fakeState,
      { stepRunner: runner, rateLimitEpisode: fakeEpisode() },
      1,
    );

    expect(runner.calls).toHaveLength(4);
    expect(classifyOutcome(outcome)).toBe('verdict:pass');
  });

  it('resets the undated rate-limit bound after a thrown runner failure', async () => {
    const outcomes: Array<StepRunResult | Error> = [
      { success: false, rateLimited: true },
      { success: false, rateLimited: true },
      new Error('runner crashed'),
      { success: false, rateLimited: true },
      { success: false, rateLimited: true },
      { success: true },
    ];
    const runner: StepRunner = {
      run: vi.fn(async () => {
        const outcome = outcomes.shift() ?? { success: true };
        if (outcome instanceof Error) throw outcome;
        return outcome;
      }),
    };

    await expect(
      runGroupBranch(
        { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() },
        fakeState,
        { stepRunner: runner, rateLimitEpisode: fakeEpisode() },
        2,
      ),
    ).resolves.toMatchObject({ kind: 'verdict', verdict: 'pass' });
    expect(runner.run).toHaveBeenCalledTimes(6);
  });

  it('settles no-verdict after thirty dated rate-limit waits without a thirty-first wait', async () => {
    const deadline = Date.now() + 60_000;
    const runner = spyRunner(Array.from({ length: 31 }, () => ({ success: false, rateLimited: true, deadline })));
    const outcome = await runGroupBranch(
      { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() },
      fakeState,
      { stepRunner: runner, rateLimitEpisode: fakeEpisode() },
      1,
    );

    expect(runner.calls).toHaveLength(31);
    expect(outcome).toEqual(
      expect.objectContaining({
        kind: 'no-verdict',
        reason: 'rate-limit waits exhausted: classified as rate-limited after 30 consecutive waits with a reset time',
      }),
    );
  });
});

describe('group-core: runGroupBranch authFailure parity and fresh sessions', () => {
  /** Minimal runner-spy: captures every (step, opts) call it receives. */
  function spyRunner(results: StepRunResult[]) {
    const calls: Array<{ step: StepName; opts?: StepRunOptions }> = [];
    let i = 0;
    return {
      calls,
      run: async (step: StepName, _state: ConductState, opts?: StepRunOptions) => {
        calls.push({ step, opts });
        const result = results[i] ?? results.at(-1) ?? { success: true };
        i += 1;
        return result;
      },
    };
  }

  const fakeState = {} as ConductState;

  it('a permission denial stops the branch without consuming retry budget', async () => {
    const runner = spyRunner([
      {
        success: false,
        output: 'Codex automatic permission review denied the required action.',
        permissionDenied: true,
        actualProvider: 'codex',
        authentication: {
          provider: 'codex',
          source: 'api-key',
          state: 'ready',
          // @ts-expect-error Ready authentication metadata must never carry remediation.
          remediation: 'sensitive provider detail',
        },
      },
    ]);
    const member: GroupMember = { name: 'manual_test', skill: 'manual-test', outcome: makeSkippedOutcome() };

    const outcome = await runGroupBranch(member, fakeState, { stepRunner: runner }, 3);

    expect({ calls: runner.calls.length, outcome }).toEqual({
      calls: 1,
      outcome: {
        kind: 'permission-denied',
        provider: 'codex',
        reason: 'Codex automatic permission review denied the required action.',
        authentication: {
          provider: 'codex',
          source: 'api-key',
          state: 'ready',
        },
      },
    });
  });

  it("an authFailure result does NOT burn retry budget and classifies as no-verdict with reason 'authFailure'", async () => {
    // Regression pin for the group JOIN behavior (conductor.ts's
    // `noVerdictIdx !== -1` branch, adr-2026-07-04-auth-failure-park-and-poll.md):
    // this branch-level unit test asserts the invariants runGroupBranch itself
    // owns — (a) the retry counter is never consumed by an authFailure result
    // (a single call against a maxRetries=3 budget produces exactly one
    // dispatch, not a burned attempt), and (b) group-core has no escalation
    // primitive of its own to invoke for this outcome — so an authFailure never
    // burns budget OR triggers escalation at the branch layer. The actual
    // park-then-resume ROUTING (not "retries exhausted") is a JOIN-level
    // concern proven end-to-end by
    // test/acceptance/build-auth-token-check-and-classify.acceptance.test.ts,
    // since a unit test against runGroupBranch alone cannot observe the join's
    // HALT-vs-park decision (see that file's header for why).
    const runner = spyRunner([
      {
        success: false,
        authFailure: true,
        output: '401 unauthorized',
        authentication: {
          provider: 'codex',
          source: 'api-key',
          state: 'unusable',
        },
      },
    ]);
    const member: GroupMember = {
      name: 'manual_test' as unknown as string,
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };

    const outcome = await runGroupBranch(member, fakeState, { stepRunner: runner }, 3);

    // (a) retry budget not consumed: exactly one dispatch occurred even
    // though maxRetries allowed up to 3 — the branch did not burn the
    // remaining budget looping on its own.
    expect(runner.calls).toHaveLength(1);

    // (b) distinguishable from a generic "retries exhausted" no-verdict: the
    // reason is preserved verbatim so the join can special-case it.
    expect(classifyOutcome(outcome)).toBe('no-verdict');
    expect(outcome).toEqual({
      kind: 'no-verdict',
      reason: 'authFailure',
      authentication: {
        provider: 'codex',
        source: 'api-key',
        state: 'unusable',
      },
    });
    expect(outcome).not.toEqual({ kind: 'no-verdict', reason: 'retries exhausted' });
  });

  it('every retry dispatch mints a fresh session id with resume:false', async () => {
    const runner = spyRunner([{ success: false, output: 'first attempt failed' }, { success: true }]);
    const member: GroupMember = {
      name: 'manual_test' as unknown as string,
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };

    let mintCount = 0;
    const mintSessionId = () => {
      mintCount += 1;
      return `SESSION-${mintCount}`;
    };

    const outcome = await runGroupBranch(member, fakeState, { stepRunner: runner, mintSessionId }, 2);

    expect(runner.calls).toHaveLength(2);
    expect(classifyOutcome(outcome)).toBe('verdict:pass');

    // First call uses the freshly minted session, not resumed.
    expect(runner.calls[0]!.opts?.sessionId).toBe('SESSION-1');
    expect(runner.calls[0]!.opts?.resume).toBe(false);

    // The retry mints a NEW session (never the failed one resumed) and
    // dispatches it fresh (resume:false).
    expect(runner.calls[1]!.opts?.sessionId).toBe('SESSION-2');
    expect(runner.calls[1]!.opts?.resume).toBe(false);
  });
});

describe('group-core: abort/SIGINT persistence for in-flight branches (Task 8)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    // Prove no orphaned timers survive an aborted run.
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  /** Minimal runner-spy: captures every (step, opts) call it receives. */
  function spyRunner(results: StepRunResult[]) {
    const calls: Array<{ step: StepName; opts?: StepRunOptions }> = [];
    let i = 0;
    return {
      calls,
      run: async (step: StepName, _state: ConductState, opts?: StepRunOptions) => {
        calls.push({ step, opts });
        const result = results[i] ?? results.at(-1) ?? { success: true };
        i += 1;
        return result;
      },
    };
  }

  /**
   * A rate-limit episode fake that models a real timer-based wait: `clear`
   * schedules a `setTimeout` for the deadline and resolves early (clearing
   * the timer) if the passed signal aborts first.
   */
  function timedEpisode() {
    let latestDeadline: number | null = null;
    return {
      enter: (untilMs: number) => {
        if (latestDeadline === null || untilMs > latestDeadline) {
          latestDeadline = untilMs;
        }
      },
      clear: (signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          const waitMs = Math.max(0, (latestDeadline ?? Date.now()) - Date.now());
          const timer = setTimeout(() => resolve(), waitMs);
          if (signal) {
            const onAbort = () => {
              clearTimeout(timer);
              resolve();
            };
            if (signal.aborted) {
              onAbort();
            } else {
              signal.addEventListener('abort', onAbort, { once: true });
            }
          }
        }),
    };
  }

  const fakeState = {} as ConductState;

  it('aborting during the rate-limit episode wait exits the branch cleanly with a recorded no-verdict outcome', async () => {
    const controller = new AbortController();
    const runner = spyRunner([{ success: false, rateLimited: true, deadline: Date.now() + 60_000 }]);
    const episode = timedEpisode();
    const member: GroupMember = {
      name: 'manual_test' as unknown as string,
      skill: 'manual-test',
      outcome: makeSkippedOutcome(),
    };

    const outcomePromise = runGroupBranch(
      member,
      fakeState,
      { stepRunner: runner, rateLimitEpisode: episode, signal: controller.signal },
      3,
    );

    // Let the branch reach the rate-limited episode wait (setTimeout armed).
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    controller.abort();
    const outcome = await outcomePromise;

    expect(classifyOutcome(outcome)).toBe('no-verdict');
    expect(outcome).toEqual({ kind: 'no-verdict', reason: 'aborted' });
    // Only the single rate-limited call happened — the branch never issued
    // a second dispatch after the abort.
    expect(runner.calls).toHaveLength(1);
  });

  it('aborting mid-group (via runWithConcurrency) returns outcomes collected so far, not thrown-away work', async () => {
    const controller = new AbortController();

    // Branch A finishes immediately (before abort). Branch B is rate-limited
    // and gets cut short by the abort. Branch C never starts (cap=2).
    const runnerA = spyRunner([{ success: true }]);
    const runnerB = spyRunner([{ success: false, rateLimited: true, deadline: Date.now() + 60_000 }]);
    const runnerC = spyRunner([{ success: true }]);
    const episode = timedEpisode();

    const memberA: GroupMember = { name: 'a' as unknown as string, skill: 'a', outcome: makeSkippedOutcome() };
    const memberB: GroupMember = { name: 'b' as unknown as string, skill: 'b', outcome: makeSkippedOutcome() };
    const memberC: GroupMember = { name: 'c' as unknown as string, skill: 'c', outcome: makeSkippedOutcome() };

    const thunkA = () => runGroupBranch(memberA, fakeState, { stepRunner: runnerA, signal: controller.signal }, 3);
    const thunkB = () =>
      runGroupBranch(
        memberB,
        fakeState,
        { stepRunner: runnerB, rateLimitEpisode: episode, signal: controller.signal },
        3,
      );
    const thunkC = () => runGroupBranch(memberC, fakeState, { stepRunner: runnerC, signal: controller.signal }, 3);

    // Cap of 1: strictly sequential, so C cannot start until B settles —
    // and B never settles before the abort cuts it short.
    const groupPromise = runWithConcurrency([thunkA, thunkB, thunkC], 1, controller.signal);

    // Let A resolve (frees the single slot) and B reach its timed
    // rate-limit wait (setTimeout armed).
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);

    controller.abort();
    const outcomes = await groupPromise;

    // C never started (cap=1, abort stopped further launches once B was
    // in flight), so only A's completed outcome is present — completed
    // work (A) is preserved, not thrown away.
    expect(outcomes.length).toBeLessThan(3);
    expect(outcomes.some((o) => classifyOutcome(o) === 'verdict:pass')).toBe(true);
    expect(runnerC.calls).toHaveLength(0);
  });
});

describe('group-core: wall-clock concurrency proof (Task 26)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Fake-timer stub runners with durations 3t/2t/t under cap 2. Proves the
   * semaphore in `runWithConcurrency` genuinely overlaps branches instead of
   * running them one after another: total wall-clock duration must be LESS
   * than the naive serial sum (6t) but at least the longest chain the cap
   * forces (3t, since the 1t branch queues behind the 3t/2t pair and only
   * starts once the 2t branch frees a slot at t=2t, finishing at 3t — same
   * as the 3t branch). Start-event timestamps are recorded to prove actual
   * overlap (not sequential starts): the first two thunks start at the SAME
   * tick, and the third starts mid-flight of the still-running 3t branch.
   */
  it('cap 2 with durations 3t/2t/t: duration < serial sum, >= longest chain, starts interleave', async () => {
    const t = 10;
    const starts: number[] = [];

    const makeThunk = (durationMs: number) => () => {
      starts.push(Date.now());
      return new Promise<void>((resolve) => setTimeout(resolve, durationMs));
    };

    const thunks = [makeThunk(3 * t), makeThunk(2 * t), makeThunk(1 * t)];

    const startTime = Date.now();
    const resultPromise = runWithConcurrency(thunks, 2);

    await vi.runAllTimersAsync();
    await resultPromise;

    const endTime = Date.now();
    const totalDuration = endTime - startTime;

    // Genuine overlap, not serial: 3t + 2t + t (=6t) would be the naive
    // serial sum; the capped-concurrency duration must beat it.
    expect(totalDuration).toBeLessThan(6 * t);
    // But the cap still bounds parallelism: the longest chain under cap 2
    // is the 3t branch (the 1t branch queues and finishes inside that
    // window), so duration can never drop below it.
    expect(totalDuration).toBeGreaterThanOrEqual(3 * t);

    // Start-event interleaving proves overlap, not sequential starts: the
    // first two branches (3t, 2t) start at the exact same tick...
    expect(starts[0]).toBe(startTime);
    expect(starts[1]).toBe(startTime);
    // ...and the third (t) starts later, once the 2t branch frees a slot —
    // strictly BEFORE the 3t branch (still in flight) has finished, proving
    // the third branch's run overlaps the first branch's run rather than
    // waiting for it.
    expect(starts[2]).toBeGreaterThan(startTime);
    expect(starts[2]).toBeLessThan(startTime + 3 * t);
  });
});

describe('group-core: complete member lifecycle observations (Task 11)', () => {
  const fakeState = {} as ConductState;

  function member(name = 'manual_test'): GroupMember {
    return { name, skill: name.replaceAll('_', '-'), outcome: makeSkippedOutcome() };
  }

  it('refuses an omitted lifecycle observer instead of silently running a production branch', async () => {
    const runner = scriptedRunner([{ success: true }]);

    await expect(
      runGroupBranchProduction(member(), fakeState, { stepRunner: runner } as unknown as BranchExecutorDeps, 1),
    ).rejects.toThrow('runGroupBranch requires a lifecycleObserver');
    expect(runner.calls).toEqual([]);
  });

  function lifecycleRecorder() {
    const admissions: GroupBranchAdmission[] = [];
    const attempts: GroupBranchAttempt[] = [];
    const retries: GroupBranchRetry[] = [];
    const settlements: GroupBranchSettlement[] = [];
    const lifecycleObserver: GroupBranchLifecycleObserver = {
      onAdmitted: (observation) => {
        admissions.push(observation);
      },
      onAttempt: (observation) => {
        attempts.push(observation);
      },
      onRetry: (observation) => {
        retries.push(observation);
      },
      onSettled: (observation) => {
        settlements.push(observation);
      },
    };
    return {
      admissions,
      attempts,
      retries,
      settlements,
      lifecycleObserver,
    };
  }

  function scriptedRunner(results: StepRunResult[]) {
    const calls: Array<{ step: StepName; options?: StepRunOptions }> = [];
    let index = 0;
    return {
      calls,
      run: async (step: StepName, _state: ConductState, options?: StepRunOptions) => {
        calls.push({ step, options });
        return results[index++]!;
      },
    };
  }

  it('observes one admitted execution, actual provider attempt metadata, and settlement for ordinary completion', async () => {
    const lifecycle = lifecycleRecorder();
    const executionContext = {
      executionId: 'member-execution-1',
      subject: { kind: 'lifecycle-step' as const, step: 'manual_test' as StepName },
    };
    const runner = scriptedRunner([
      {
        success: true,
        preferredProvider: 'claude',
        actualProvider: 'codex',
        attempts: [
          {
            provider: 'claude',
            preferredProvider: 'claude',
            outcome: 'unavailable',
            invoked: false,
            reason: 'credential unavailable',
          },
          {
            provider: 'codex',
            preferredProvider: 'claude',
            model: 'gpt-5.6',
            effort: 'medium',
            outcome: 'success',
            invoked: true,
            fallbackReason: 'credential unavailable',
          },
        ],
      },
    ]);

    const outcome = await runGroupBranch(
      member(),
      fakeState,
      { stepRunner: runner, lifecycleObserver: lifecycle.lifecycleObserver, executionContext },
      1,
    );

    expect(outcome).toEqual({ kind: 'verdict', verdict: 'pass' });
    expect(lifecycle.admissions).toHaveLength(1);
    expect(lifecycle.attempts).toHaveLength(1);
    expect(lifecycle.settlements).toHaveLength(1);
    expect(lifecycle.retries).toHaveLength(0);
    expect(lifecycle.attempts[0]).toMatchObject({
      attempt: 1,
      executionContext,
      result: {
        actualProvider: 'codex',
        attempts: [
          { provider: 'claude', invoked: false, outcome: 'unavailable' },
          { provider: 'codex', invoked: true, outcome: 'success', fallbackReason: 'credential unavailable' },
        ],
      },
    });
    expect(runner.calls[0]!.options).toMatchObject({ executionContext });
    expect(lifecycle.settlements[0]).toMatchObject({ executionContext, outcome: { kind: 'verdict', verdict: 'pass' } });
  });

  it('keeps one lifecycle through policy retry success and reports each actual invocation', async () => {
    const lifecycle = lifecycleRecorder();
    const runner = scriptedRunner([
      { success: false, output: 'transient', actualProvider: 'claude' },
      { success: true, actualProvider: 'codex' },
    ]);

    await runGroupBranch(
      member(),
      fakeState,
      { stepRunner: runner, lifecycleObserver: lifecycle.lifecycleObserver },
      2,
    );

    expect(lifecycle.admissions).toHaveLength(1);
    expect(lifecycle.attempts).toHaveLength(2);
    expect(lifecycle.attempts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ attempt: 1, result: expect.objectContaining({ actualProvider: 'claude' }) }),
        expect.objectContaining({ attempt: 2, result: expect.objectContaining({ actualProvider: 'codex' }) }),
      ]),
    );
    expect(lifecycle.retries).toEqual([expect.objectContaining({ attempt: 2 })]);
    expect(lifecycle.settlements).toEqual([expect.objectContaining({ outcome: { kind: 'verdict', verdict: 'pass' } })]);
  });

  it('settles retry exhaustion once and does not count rate-limit recovery as a policy retry', async () => {
    const lifecycle = lifecycleRecorder();
    const runner = scriptedRunner([
      { success: false, output: 'rate limited', rateLimited: true },
      { success: false, output: 'first policy failure' },
      { success: false, output: 'final policy failure' },
    ]);

    const outcome = await runGroupBranch(
      member(),
      fakeState,
      { stepRunner: runner, lifecycleObserver: lifecycle.lifecycleObserver, rateLimitSleep: async () => {} },
      2,
    );

    expect(outcome).toMatchObject({ kind: 'no-verdict', reason: 'final policy failure' });
    expect(lifecycle.admissions).toHaveLength(1);
    expect(lifecycle.attempts).toHaveLength(3);
    expect(lifecycle.retries).toEqual([expect.objectContaining({ attempt: 2 })]);
    expect(lifecycle.settlements).toEqual([expect.objectContaining({ outcome })]);
  });

  it('reports a rate-limit wait with the member, whole-second wait, and deadline before redispatch', async () => {
    const now = 1_000_000;
    const deadline = now + 61_001;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const events: string[] = [];
    const waits: unknown[] = [];
    const runner = {
      calls: [] as StepName[],
      run: async (step: StepName) => {
        runner.calls.push(step);
        events.push(`dispatch:${runner.calls.length}`);
        return runner.calls.length === 1 ? { success: false, rateLimited: true, deadline } : { success: true };
      },
    };
    const lifecycleObserver = {
      ...TEST_LIFECYCLE_OBSERVER,
      onRateLimitWait: (observation: unknown) => {
        waits.push(observation);
        events.push('wait');
      },
    } as GroupBranchLifecycleObserver & {
      onRateLimitWait(observation: unknown): void;
    };

    const rateLimitSleep = async (ms: number) => {
      events.push(`sleep:${ms}`);
    };

    const outcome = await runGroupBranch(
      member(),
      fakeState,
      { stepRunner: runner, lifecycleObserver, rateLimitSleep },
      1,
    );

    expect(outcome).toEqual({ kind: 'verdict', verdict: 'pass' });
    expect(waits).toEqual([
      {
        member: 'manual_test',
        skill: 'manual-test',
        waitSeconds: 62,
        deadline,
      },
    ]);
    expect(events).toEqual(['dispatch:1', 'wait', 'sleep:61001', 'dispatch:2']);
  });

  it('reports only closed usage-exhaustion facts for a rate-limit wait', async () => {
    const deadline = Date.now() + 60_000;
    const waits: unknown[] = [];
    const lifecycleObserver = {
      ...TEST_LIFECYCLE_OBSERVER,
      onRateLimitWait: (observation: unknown) => {
        waits.push(observation);
      },
    } as GroupBranchLifecycleObserver & {
      onRateLimitWait(observation: unknown): void;
    };

    await runGroupBranch(
      member(),
      fakeState,
      {
        stepRunner: scriptedRunner([
          {
            success: false,
            rateLimited: true,
            usageExhausted: true,
            actualProvider: 'codex',
            output: 'secret provider output',
            deadline,
          },
          { success: true },
        ]),
        lifecycleObserver,
        rateLimitSleep: async () => {},
      },
      1,
    );

    expect(waits).toEqual([
      expect.objectContaining({
        member: 'manual_test',
        reason: 'usage-exhausted',
        provider: 'codex',
        deadline,
      }),
    ]);
    expect(JSON.stringify(waits)).not.toContain('secret provider output');
  });

  it('does not report a rate-limit wait for an ordinary retryable failure', async () => {
    const waits: unknown[] = [];
    const lifecycleObserver = {
      ...TEST_LIFECYCLE_OBSERVER,
      onRateLimitWait: (observation: unknown) => {
        waits.push(observation);
      },
    } as GroupBranchLifecycleObserver & {
      onRateLimitWait(observation: unknown): void;
    };

    await runGroupBranch(
      member(),
      fakeState,
      {
        stepRunner: scriptedRunner([{ success: false, output: 'ordinary failure' }, { success: true }]),
        lifecycleObserver,
      },
      2,
    );

    expect(waits).toEqual([]);
  });

  it('reports thrown work attempts and settles their exhausted outcome exactly once', async () => {
    const lifecycle = lifecycleRecorder();
    const runner = {
      run: async () => {
        throw new Error('runner exploded');
      },
    };

    const outcome = await runGroupBranch(
      member(),
      fakeState,
      { stepRunner: runner, lifecycleObserver: lifecycle.lifecycleObserver },
      2,
    );

    expect(outcome).toEqual({ kind: 'no-verdict', reason: 'runner exploded' });
    expect(lifecycle.admissions).toHaveLength(1);
    expect(lifecycle.attempts).toEqual([
      expect.objectContaining({ attempt: 1, error: 'runner exploded' }),
      expect.objectContaining({ attempt: 2, error: 'runner exploded' }),
    ]);
    expect(lifecycle.retries).toEqual([expect.objectContaining({ attempt: 2 })]);
    expect(lifecycle.settlements).toEqual([expect.objectContaining({ outcome })]);
  });

  it('settles authentication and permission outcomes without inventing a policy retry', async () => {
    const authLifecycle = lifecycleRecorder();
    const permissionLifecycle = lifecycleRecorder();

    await runGroupBranch(
      member('auth'),
      fakeState,
      {
        stepRunner: scriptedRunner([{ success: false, authFailure: true, actualProvider: 'codex' }]),
        lifecycleObserver: authLifecycle.lifecycleObserver,
      },
      2,
    );
    await runGroupBranch(
      member('permission'),
      fakeState,
      {
        stepRunner: scriptedRunner([{ success: false, permissionDenied: true, actualProvider: 'claude' }]),
        lifecycleObserver: permissionLifecycle.lifecycleObserver,
      },
      2,
    );

    expect(authLifecycle.admissions).toHaveLength(1);
    expect(authLifecycle.attempts).toEqual([
      expect.objectContaining({
        attempt: 1,
        result: expect.objectContaining({ authFailure: true, actualProvider: 'codex' }),
      }),
    ]);
    expect(authLifecycle.retries).toEqual([]);
    expect(authLifecycle.settlements).toEqual([
      expect.objectContaining({
        outcome: { kind: 'no-verdict', reason: 'authFailure' },
      }),
    ]);
    expect(permissionLifecycle.admissions).toHaveLength(1);
    expect(permissionLifecycle.attempts).toEqual([
      expect.objectContaining({
        attempt: 1,
        result: expect.objectContaining({ permissionDenied: true, actualProvider: 'claude' }),
      }),
    ]);
    expect(permissionLifecycle.retries).toEqual([]);
    expect(permissionLifecycle.settlements).toEqual([
      expect.objectContaining({
        outcome: expect.objectContaining({ kind: 'permission-denied', provider: 'claude' }),
      }),
    ]);
  });

  it('keeps absent usage absent while still observing an admitted no-usage completion', async () => {
    const lifecycle = lifecycleRecorder();
    const runner = scriptedRunner([{ success: true, actualProvider: 'codex' }]);

    await runGroupBranch(
      member(),
      fakeState,
      { stepRunner: runner, lifecycleObserver: lifecycle.lifecycleObserver },
      1,
    );

    expect(lifecycle.attempts[0]).toMatchObject({ result: { actualProvider: 'codex' } });
    expect(lifecycle.attempts[0]).not.toMatchObject({ result: { tokenUsage: expect.anything() } });
    expect(lifecycle.settlements).toHaveLength(1);
  });

  it('does not observe a branch cancelled before semaphore admission', async () => {
    let releaseFirst!: () => void;
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const controller = new AbortController();
    const firstLifecycle = lifecycleRecorder();
    const queuedLifecycle = lifecycleRecorder();
    const firstRunner = {
      run: async () => {
        await firstDone;
        return { success: true };
      },
    };
    const queuedRunner = scriptedRunner([{ success: true }]);

    const group = runWithConcurrency(
      [
        () =>
          runGroupBranch(
            member('first'),
            fakeState,
            { stepRunner: firstRunner, lifecycleObserver: firstLifecycle.lifecycleObserver, signal: controller.signal },
            1,
          ),
        () =>
          runGroupBranch(
            member('queued'),
            fakeState,
            {
              stepRunner: queuedRunner,
              lifecycleObserver: queuedLifecycle.lifecycleObserver,
              signal: controller.signal,
            },
            1,
          ),
      ],
      1,
      controller.signal,
    );

    await Promise.resolve();
    controller.abort();
    releaseFirst();
    await group;

    expect(queuedRunner.calls).toHaveLength(0);
    expect(queuedLifecycle.admissions).toEqual([]);
    expect(queuedLifecycle.attempts).toEqual([]);
    expect(queuedLifecycle.settlements).toEqual([]);
  });

  it('settles an admitted abort once without retrying after a rate-limit wait', async () => {
    const lifecycle = lifecycleRecorder();
    const controller = new AbortController();
    const runner = scriptedRunner([{ success: false, rateLimited: true }]);
    const episode = {
      enter: () => undefined,
      clear: async () => {
        controller.abort();
      },
    };

    const outcome = await runGroupBranch(
      member(),
      fakeState,
      {
        stepRunner: runner,
        lifecycleObserver: lifecycle.lifecycleObserver,
        rateLimitEpisode: episode,
        signal: controller.signal,
      },
      1,
    );

    expect(outcome).toEqual({ kind: 'no-verdict', reason: 'aborted' });
    expect(lifecycle.admissions).toHaveLength(1);
    expect(lifecycle.attempts).toHaveLength(1);
    expect(lifecycle.retries).toEqual([]);
    expect(lifecycle.settlements).toEqual([expect.objectContaining({ outcome })]);
  });

  it('starts a queued member only when the concurrency cap admits it', async () => {
    let releaseFirst!: () => void;
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstLifecycle = lifecycleRecorder();
    const secondLifecycle = lifecycleRecorder();
    const firstRunner = {
      run: async () => {
        await firstDone;
        return { success: true };
      },
    };
    const secondRunner = scriptedRunner([{ success: true }]);

    const group = runWithConcurrency(
      [
        () =>
          runGroupBranch(
            member('first'),
            fakeState,
            { stepRunner: firstRunner, lifecycleObserver: firstLifecycle.lifecycleObserver },
            1,
          ),
        () =>
          runGroupBranch(
            member('second'),
            fakeState,
            { stepRunner: secondRunner, lifecycleObserver: secondLifecycle.lifecycleObserver },
            1,
          ),
      ],
      1,
    );

    await Promise.resolve();
    expect(firstLifecycle.admissions).toHaveLength(1);
    expect(secondLifecycle.admissions).toHaveLength(0);
    releaseFirst();
    await group;
    expect(secondLifecycle.admissions).toHaveLength(1);
    expect(secondLifecycle.settlements).toHaveLength(1);
  });
});

describe('group-core: runGroupBranch per-branch stale-sweep isolation (Task 9)', () => {
  /** Minimal runner-stub: always succeeds on first dispatch. */
  function okRunner() {
    return {
      run: async (_step: StepName, _state: ConductState, _opts?: StepRunOptions) => ({ success: true }),
    };
  }

  it("sweeps ONLY the stale member's own marker, leaving the other member's fresh marker untouched", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'group-core-sweep-'));
    try {
      await mkdir(join(dir, '.pipeline'), { recursive: true });

      const sessionStartedAt = Date.now();

      // Member A's marker (manual_test) predates this session — stale.
      const staleMarker = join(dir, '.pipeline', 'manual-test-results.md');
      await writeFile(staleMarker, 'stale content from a crashed prior run');
      await utimes(staleMarker, new Date(sessionStartedAt - 60_000), new Date(sessionStartedAt - 60_000));

      // Member B's marker (prd_audit) is fresh — written THIS session.
      const freshMarker = join(dir, '.pipeline', 'prd-audit.md');
      await writeFile(freshMarker, 'fresh content from this session');
      await utimes(freshMarker, new Date(sessionStartedAt + 60_000), new Date(sessionStartedAt + 60_000));

      const memberA: GroupMember = {
        name: 'manual_test' as unknown as string,
        skill: 'manual-test',
        outcome: makeSkippedOutcome(),
      };
      const memberB: GroupMember = {
        name: 'prd_audit' as unknown as string,
        skill: 'prd-audit',
        outcome: makeSkippedOutcome(),
      };

      await runGroupBranch(
        memberA,
        {} as ConductState,
        { stepRunner: okRunner(), projectRoot: dir, sessionStartedAt },
        3,
      );
      await runGroupBranch(
        memberB,
        {} as ConductState,
        { stepRunner: okRunner(), projectRoot: dir, sessionStartedAt },
        3,
      );

      // A's stale marker was swept before dispatch.
      await expect(stat(staleMarker)).rejects.toThrow();

      // B's fresh marker survived untouched.
      const freshStat = await stat(freshMarker);
      expect(freshStat).toBeTruthy();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not spare a stale partial PRD-audit report when the dispatch state supplies its feature description', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'group-core-prd-audit-sweep-'));
    try {
      await mkdir(join(dir, '.pipeline'), { recursive: true });
      await mkdir(join(dir, '.docs/specs'), { recursive: true });
      await writeFile(
        join(dir, '.docs/specs/current-feature.md'),
        '# PRD\n\n## Functional Requirements\n\nFR-1\nFR-2\n',
      );
      await execa('git', ['init', '-q', '-b', 'main'], { cwd: dir });
      await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execa('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await execa('git', ['add', '.'], { cwd: dir });
      await execa('git', ['commit', '-qm', 'fixture'], { cwd: dir });
      const baseline = (await execa('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout;
      const reportPath = join(dir, '.pipeline/prd-audit.md');
      await writeFile(reportPath, '| FR | Verdict | Evidence |\n|---|---|---|\n| FR-1 | ALIGNED | x |\n');
      await writeFile(join(dir, '.pipeline/prd-audit-code-stamp.json'), JSON.stringify({ codeStamp: baseline }));
      await utimes(reportPath, 1, 1);

      await runGroupBranch(
        { name: 'prd_audit', skill: 'prd-audit', outcome: makeSkippedOutcome() },
        { feature_desc: 'current feature' } as ConductState,
        { stepRunner: okRunner(), projectRoot: dir, sessionStartedAt: Date.now() },
        1,
      );

      await expect(stat(reportPath)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
