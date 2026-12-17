// Covers: task:5
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, mkdir, readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { ConductState } from '../../src/types/index.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { writeState, readState } from '../../src/engine/state.js';
import { readVerdict, writeVerdict } from '../../src/engine/gate-verdicts.js';
import { Conductor } from '../../src/engine/conductor.js';
import type { StepRunner, StepRunOptions, StepRunResult } from '../../src/engine/conductor.js';
import type { GitRunner } from '../../src/engine/pr-labels.js';
import { persistAsBuiltVerdict } from '../../src/engine/as-built-verdict-store.js';
import type { AsBuiltPolicy } from '../../src/engine/as-built-policy.js';
import { persistPrdAuditVerdict } from '../../src/engine/prd-audit-verdict-store.js';
import { buildPrdAuditProjection } from '../../src/engine/prd-audit-projection-runtime.js';
import { buildAsBuiltProjection } from '../../src/engine/as-built-projection.js';
import { asBuiltReviewCoverage, prdAuditReviewCoverage } from '../../src/engine/step-runners.js';
import { seedCleanFeatureSimplifyRecord } from '../fixtures/feature-simplify-record.js';
import { runningEngineStamp } from '../fixtures/running-engine-stamp.js';
import { applyRebaseVerdicts, makeGitRunner, performRebase } from '../../src/engine/rebase.js';
import { applyRebaseTransition } from '../../src/engine/rebase-transition.js';
import { REKICK_SENTINEL, resumeRebaseFirst } from '../../src/engine/daemon-rekick.js';
import { createFilesystemConductStateStore } from '../../src/engine/filesystem-conduct-state-store.js';
import type { ReviewCoverageInventory } from '../../src/engine/review-coverage.js';
import { currentGateReviewCoverage, currentGateReviewCoverageBinding } from '../../src/engine/gate-code-validity.js';
import { loadConfig } from '../../src/engine/config.js';
import { resolveFeaturePlanPath } from '../../src/engine/artifacts.js';

const prospectiveMergeFixture = vi.hoisted(() => ({ forceIndeterminate: false }));
const RUNNING_ENGINE_STAMP = runningEngineStamp(
  new URL('../../src/engine/gate-code-validity.ts', import.meta.url).href,
);

vi.mock('execa', async (importOriginal) => {
  const actual = await importOriginal<typeof import('execa')>();
  return {
    ...actual,
    execa: (...args: Parameters<typeof actual.execa>) => {
      if (
        prospectiveMergeFixture.forceIndeterminate &&
        args[0] === 'git' &&
        Array.isArray(args[1]) &&
        args[1][0] === 'merge-tree'
      ) {
        return Promise.resolve({
          exitCode: 2,
          stdout: '',
          stderr: 'fixture: prospective merge classification unavailable',
        }) as unknown as ReturnType<typeof actual.execa>;
      }
      return actual.execa(...args);
    },
  };
});

// Task 11 (#2253): a real rebase with an unavailable exact-tree comparison
// follows the explicit conservative review transition. It must retain
// completed authoring/BUILD rather than reach either by tail position.

const execFileAsync = promisify(execFile);
const BASE = 'main';

const FRONT_DONE_M: ConductState = {
  complexity_tier: 'M',
  feature_desc: 'add foo',
  worktree: 'done',
  memory: 'done',
  explore: 'done',
  prd: 'done',
  complexity: 'done',
  stories: 'done',
  conflict_check: 'skipped',
  plan: 'done',
  coherence_check: 'done',
  plan_review: 'done',
  architecture_diagram: 'skipped',
  architecture_review: 'done',
  acceptance_specs: 'skipped',
};

const AS_BUILT_TEST_POLICY: AsBuiltPolicy = {
  reachability: { enabled: true, reason: 'test fixture' },
  planGap: { enabled: true, reason: 'test fixture' },
  adrCompliance: { enabled: false, reason: 'test fixture' },
  diagramDrift: { enabled: false, reason: 'test fixture' },
};

describe('integration/rebase-tail-preserve (Task 11, #2253)', () => {
  let dir: string;
  let statePath: string;
  let events: ConductorEventEmitter;

  async function git(...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args]);
    return stdout.trim();
  }

  async function initRepoOnFeatureBranch(featureFile: { path: string; content: string }): Promise<void> {
    await execFileAsync('git', ['init', '-b', BASE, dir]);
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test');
    await git('config', 'commit.gpgsign', 'false');
    await writeFile(join(dir, 'README.md'), '# base\n');
    await mkdir(join(dir, 'notes'), { recursive: true });
    await writeFile(
      join(dir, 'notes/shared.md'),
      'base-value: 1\n' +
        '// replay-separator-1\n// replay-separator-2\n// replay-separator-3\n// replay-separator-4\n' +
        '// replay-separator-5\n// replay-separator-6\n// replay-separator-7\n// replay-separator-8\n' +
        'export const featureValue = 0;\n',
    );
    await mkdir(join(dir, '.ai-conductor'), { recursive: true });
    // Replay preservation reconstructs the effective build-review policy; a
    // fixture without a project config cannot prove that its old policy still
    // applies and must therefore reopen the review.
    await writeFile(
      join(dir, '.ai-conductor', 'config.yml'),
      'build_review:\n  enabled: true\n  rubrics:\n    testQuality:\n      enabled: true\n',
    );
    await mkdir(join(dir, '.docs/specs'), { recursive: true });
    await mkdir(join(dir, '.docs/stories'), { recursive: true });
    await writeFile(
      join(dir, '.docs/specs/add-foo.md'),
      '# Requirements\n\n## Functional Requirements\n\n- **FR-1:** Foo is implemented.\n',
    );
    await mkdir(join(dir, '.docs/plans'), { recursive: true });
    await writeFile(
      join(dir, '.docs/plans/add-foo.md'),
      '# Add foo\n\n**Stories:** .docs/stories/add-foo.md\n\n### Task 1: Implement foo\n\n**Story:** Story 1\n\n**Done when:**\n- Foo is implemented.\n',
    );
    await writeFile(
      join(dir, '.docs/stories/add-foo.md'),
      '**Status:** Accepted\n\n## Story 1: Foo\n\n**Requirements:** FR-1\n\n### Happy Path\n- Given foo, when it runs, then it succeeds.\n\n### Negative Paths\n- Given invalid foo, when it runs, then it fails.\n',
    );
    await mkdir(join(dir, '.docs/coherence'), { recursive: true });
    await writeFile(
      join(dir, '.docs/coherence/add-foo.md'),
      '| Row Class | Criterion | Cited Task Ids | Verdict | Quote | Disposition |\n' +
        '| --- | --- | --- | --- | --- | --- |\n' +
        '| criterion | Foo is implemented | task-1 | covered | "Foo is implemented." | diff-local |\n',
    );
    await git('add', '.');
    await git('commit', '-m', 'initial commit on base');

    await git('checkout', '-b', 'feature/foo');
    await mkdir(join(dir, featureFile.path, '..'), { recursive: true }).catch(() => {});
    await writeFile(join(dir, featureFile.path), featureFile.content);
    await git('add', '.');
    await git('commit', '-m', 'feature work');
  }

  // Base advances with ONLY a genuinely-foreign runtime file (a path the
  // feature branch never touched) — D_foreignSrc != ∅, D_featureSrc == ∅.
  async function advanceBaseForeignRuntimeOnly(): Promise<void> {
    await git('checkout', BASE);
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/foreign-only.ts'), 'export const foreignOnly = 1;\n');
    await git('add', '.');
    await git('commit', '-m', 'foreign runtime change merged to base');
    await git('checkout', 'feature/foo');
  }

  async function advanceBaseWithForeignRuntime(path: string): Promise<void> {
    await git('checkout', BASE);
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, path), `export const ${path.replace(/\W/g, '')} = 1;\n`);
    await git('add', '.');
    await git('commit', '-m', `foreign runtime change at ${path}`);
    await git('checkout', 'feature/foo');
  }

  async function addFeatureSharedFileEdit(): Promise<void> {
    await writeFile(
      join(dir, 'notes/shared.md'),
      'base-value: 1\n' +
        '// replay-separator-1\n// replay-separator-2\n// replay-separator-3\n// replay-separator-4\n' +
        '// replay-separator-5\n// replay-separator-6\n// replay-separator-7\n// replay-separator-8\n' +
        'export const featureValue = 1;\n',
    );
    await git('add', 'notes/shared.md');
    await git('commit', '-m', 'feature adds shared-file contribution');
  }

  async function advanceBaseWithDisjointSharedFileEdit(): Promise<void> {
    await git('checkout', BASE);
    const shared = await readFile(join(dir, 'notes/shared.md'), 'utf8');
    await writeFile(join(dir, 'notes/shared.md'), shared.replace('base-value: 1', 'base-value: 2'));
    await git('add', 'notes/shared.md');
    await git('commit', '-m', 'foreign disjoint shared-file edit');
    await git('checkout', 'feature/foo');
  }

  function coverageInventory(
    gate: 'build_review' | 'prd_audit' | 'architecture_review_as_built',
    head: string,
  ): ReviewCoverageInventory {
    return {
      scope: { feature: 'add-foo' },
      base: head,
      head,
      units: [
        {
          // The build-review aggregate selects its participating catalog
          // members from persisted rubric keys.  Use a real built-in id in
          // the provisional seed; it is immediately replaced with the
          // production reconstruction below.
          key: gate === 'build_review' ? 'testQuality:fixture' : `${gate}:fixture`,
          references: [{ kind: 'git-object', value: head }],
        },
      ],
    };
  }

  const coverageAuthority = {
    engineContentStamp: RUNNING_ENGINE_STAMP,
    bundle: 'fixture-bundle-v1',
    policyDigest: `sha256:${'b'.repeat(64)}`,
    sourceDigest: `sha256:${'c'.repeat(64)}`,
    projectionVersion: 'fixture-projection-v1',
    contractVersion: 'fixture-contract-v1',
  };

  async function seedReplayPreservablePasses(): Promise<void> {
    const head = await git('rev-parse', 'HEAD');
    const fixtureConfig = await loadConfig(dir);
    if (!fixtureConfig.ok) throw new Error(`fixture config is invalid: ${fixtureConfig.error.message}`);
    const fixturePlan = await resolveFeaturePlanPath(dir, 'add-foo');
    if (!fixturePlan) throw new Error('fixture could not resolve feature plan');
    const buildCoverage = {
      version: 1,
      ...coverageInventory('build_review', head),
      gate: 'build_review',
      attempt: 'fixture-build-lap',
      ...coverageAuthority,
    };
    await writeFile(
      join(dir, '.pipeline/build-review.json'),
      JSON.stringify({ verdict: 'PASS', codeStamp: head, lapId: 'fixture-build-lap', reviewCoverage: buildCoverage }),
    );
    if (!(await currentGateReviewCoverage(dir, 'build_review')))
      throw new Error('fixture build review coverage is unreadable');
    // Replace the seed with the engine's reconstructed aggregate binding.
    // This keeps the integration fixture tied to the same policy, contract,
    // and frozen input inventory that a real build-review writer persists.
    const currentBuildCoverage = await currentGateReviewCoverageBinding(dir, 'build_review', makeGitRunner(dir));
    if (!currentBuildCoverage) throw new Error('fixture could not reconstruct build-review replay coverage');
    await writeFile(
      join(dir, '.pipeline/build-review.json'),
      JSON.stringify({
        verdict: 'PASS',
        codeStamp: head,
        lapId: 'fixture-build-lap',
        reviewCoverage: currentBuildCoverage,
      }),
    );
    await writeVerdict(dir, 'build_review', { satisfied: true, checkedAt: Date.now() });

    const prdProjection = await buildPrdAuditProjection(dir, 'add-foo');
    if (!prdProjection.ok)
      throw new Error(`fixture could not build PRD replay coverage: ${JSON.stringify(prdProjection.fault)}`);
    const prdCoverage = await prdAuditReviewCoverage(prdProjection.projection, 'add-foo');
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
              evidence: 'fixture evidence',
              rationale: 'fixture judgment',
              requirementAssociations: [],
              evidenceTaskIds: [],
            },
          ],
          noOwnerObservations: [],
        },
        diagnostics: [],
        recordedDispositions: [],
        reviewCoverageInventory: prdCoverage.reviewCoverageInventory,
        reviewCoverageAuthority: prdCoverage.reviewCoverageAuthority,
      },
      { attemptId: 'fixture-prd-attempt', codeStamp: head },
    );
    await writeVerdict(dir, 'prd_audit', { satisfied: true, checkedAt: Date.now() });

    const asBuiltProjection = await buildAsBuiltProjection(dir, undefined, undefined, '.docs/plans/add-foo.md');
    if (!asBuiltProjection.ok) throw new Error('fixture could not build as-built replay coverage');
    const asBuiltCoverage = await asBuiltReviewCoverage(asBuiltProjection.projection, 'add-foo', head);
    await persistAsBuiltVerdict(
      dir,
      { version: 'v2', verdict: 'APPROVED', reachability: [], driftNotes: [] },
      {
        attemptId: 'fixture-as-built-attempt',
        codeStamp: head,
        policy: AS_BUILT_TEST_POLICY,
        reviewCoverageInventory: asBuiltCoverage.reviewCoverageInventory,
        reviewCoverageAuthority: asBuiltCoverage.reviewCoverageAuthority,
      },
    );
    await writeVerdict(dir, 'architecture_review_as_built', { satisfied: true, checkedAt: Date.now() });
  }

  async function applyCompletedReplay(
    regrade?: Parameters<typeof applyRebaseVerdicts>[5],
  ): Promise<Awaited<ReturnType<typeof applyRebaseVerdicts>>> {
    const gitRunner = makeGitRunner(dir);
    const outcome = await performRebase(gitRunner, dir, BASE);
    expect(outcome.kind).toBe('changed');
    if (outcome.kind !== 'changed') throw new Error('fixture expected a changed replay');
    const decision = await applyRebaseVerdicts(dir, outcome, false, undefined, gitRunner, regrade);
    expect(decision.replay).toBeDefined();
    const transition = await applyRebaseTransition({
      projectRoot: dir,
      stateFilePath: statePath,
      stateStore: createFilesystemConductStateStore(statePath),
      replay: decision.replay!,
      invalidated: decision.kickedBack,
      preserved: decision.preservedGates ?? [],
      preservedCandidates: decision.preservedCandidates ?? [],
      reverified: decision.reverified,
    });
    expect(transition.stateResult).toBe('applied');
    return decision;
  }

  beforeEach(async () => {
    prospectiveMergeFixture.forceIndeterminate = false;
    dir = await mkdtemp(join(tmpdir(), 'rebase-tail-preserve-'));
    statePath = join(dir, '.pipeline', 'conduct-state.json');
    events = new ConductorEventEmitter();
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await mkdir(join(dir, '.docs'), { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function forceIndeterminateProspectiveMerge(): void {
    prospectiveMergeFixture.forceIndeterminate = true;
  }

  function conductorWith(
    runner: StepRunner,
    config: Record<string, unknown> = {},
    suiteVerifier?: NonNullable<ConstructorParameters<typeof Conductor>[0]['fullSuiteVerifier']>,
    fromStep: 'build' = 'build',
  ): Conductor {
    const fakeGit: GitRunner = async (args) =>
      args.includes('--symbolic-full-name') ? { stdout: 'refs/remotes/origin/feature/x\n' } : { stdout: '' };
    return new Conductor({
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      projectRoot: dir,
      daemon: true,
      verifyArtifacts: true,
      mode: 'auto',
      fromStep,
      maxRetries: 1,
      config: { gate_code_validity: { enabled: false }, ...config } as never,
      git: fakeGit,
      shipmentEvidence: async (input) => ({
        kind: 'valid',
        slug: input.slug,
        pr: input.implementationPr,
        recordPath: `.docs/shipped/${input.slug}.md`,
        hash: 'fixture-hash',
        commit: input.candidateCommit,
      }),
      fullSuiteVerifier: suiteVerifier ?? {
        ensure: async () => ({ status: 'REUSED', evidence: {} as never }),
        inspect: async () => ({ status: 'CURRENT', evidence: {} as never }),
      },
    });
  }

  async function satisfy(step: string, options?: StepRunOptions): Promise<StepRunResult> {
    if (step === 'build') {
      await writeFile(
        join(dir, '.pipeline/task-status.json'),
        JSON.stringify({ tasks: [{ id: 't1', status: 'completed' }] }),
      );
      await seedCleanFeatureSimplifyRecord(dir);
    } else if (step === 'build_review') {
      await mkdir(join(dir, '.pipeline'), { recursive: true });
      await writeFile(
        join(dir, '.pipeline/build-review.json'),
        JSON.stringify({
          verdict: 'PASS',
          rubric: { testQuality: false },
        }),
      );
    } else if (step === 'manual_test') {
      await writeFile(join(dir, '.pipeline/manual-test-results.md'), '| Story | Result |\n|---|---|\n| foo | PASS |\n');
    } else if (step === 'prd_audit') {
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
                evidence: 'The fixture supplies a complete typed audit judgment.',
                rationale: 'The rebase-tail fixture requires a current typed verdict.',
                requirementAssociations: [],
                evidenceTaskIds: [],
              },
            ],
            noOwnerObservations: [],
          },
          diagnostics: [],
          recordedDispositions: [],
        },
        { attemptId: options?.runId ?? 'test-run', codeStamp: await git('rev-parse', 'HEAD') },
      );
    } else if (step === 'architecture_review_as_built') {
      await persistAsBuiltVerdict(
        dir,
        {
          version: 'v2',
          verdict: 'APPROVED',
          reachability: [],
          driftNotes: [],
        },
        {
          attemptId: options?.runId ?? 'test-run',
          codeStamp: null,
          policy: AS_BUILT_TEST_POLICY,
        },
      );
    } else if (step === 'finish') {
      await writeFile(join(dir, '.pipeline/finish-choice'), 'pr\n');
      const stateResult = await readState(statePath);
      const state = stateResult.ok ? stateResult.value : {};
      state.pr_url = 'https://github.com/org/repo/pull/1';
      await writeState(statePath, state);
      await writeState(join(dir, '.pipeline/conduct-state.json'), state);
    }
    return { success: true };
  }

  function runCountingRunner(counts: Record<string, number>): StepRunner {
    return {
      run: async (step, _state, options) => {
        counts[step] = (counts[step] ?? 0) + 1;
        return satisfy(step, options);
      },
    };
  }

  it('takes the explicit conservative path when replay proof is unavailable without replaying completed authoring or BUILD by position', async () => {
    await initRepoOnFeatureBranch({
      path: 'src/feature.ts',
      content: 'export const foo = 1;\n',
    });
    await advanceBaseForeignRuntimeOnly();
    forceIndeterminateProspectiveMerge();

    await writeState(statePath, { ...FRONT_DONE_M });
    const counts: Record<string, number> = {};
    await conductorWith(runCountingRunner(counts)).run();

    // Unproved replay conservatively re-runs the affected judged gates.
    expect(counts.prd_audit).toBe(2);
    expect(counts.architecture_review_as_built).toBe(2);

    // Re-run gates: the foreign runtime delta touches their surface, so each
    // must have been re-dispatched a second time after the rebase kickback.
    // (build_review is disabled by default config in this fixture, so it
    // never dispatches at all here; manual_test is what proves the invalidated
    // set actually re-runs while the preserved judged gates above do not.)
    expect(counts.manual_test).toBeGreaterThanOrEqual(2);

    const operation = (await readVerdict(dir, 'rebase'))?.rebaseOperation;
    expect(operation?.transition.invalidated).not.toContain('build');
    expect(operation?.transition.invalidated).not.toContain('acceptance_specs');

    // The selected reviews complete normally after the conservative pass.
    const finalStateResult = await readState(statePath);
    const finalState = finalStateResult.ok ? finalStateResult.value : {};
    expect(finalState.prd_audit).toBe('done');
    expect(finalState.architecture_review_as_built).toBe('done');
  });

  it('establishes current suite proof before every downstream review, and still runs manual testing, after a runtime-changing replay', async () => {
    await initRepoOnFeatureBranch({
      path: 'src/feature.ts',
      content: 'export const foo = 1;\n',
    });
    await advanceBaseForeignRuntimeOnly();
    forceIndeterminateProspectiveMerge();
    await writeState(statePath, { ...FRONT_DONE_M });

    const order: string[] = [];
    let postReplayProofEstablished = false;
    const runner: StepRunner = {
      run: async (step, _state, options) => {
        order.push(step);
        // The ordering observation ends at the first post-replay manual test.
        // Continuing through the rest of the ship tail adds unrelated gates to
        // this fixture and can leave a full Conductor loop running after the
        // behavior under test has already been established.
        if (step === 'manual_test' && postReplayProofEstablished) {
          return { success: false, error: 'expected stop after post-replay ordering observation' };
        }
        return satisfy(step, options);
      },
    };
    // Suite proof is bound to the HEAD it was established on, so the replay
    // (which moves HEAD onto the foreign runtime change) makes it stale.
    let provedHead: string | undefined;
    const headBeforeReplay = await git('rev-parse', 'HEAD');
    await conductorWith(
      runner,
      {},
      {
        inspect: async () =>
          provedHead === (await git('rev-parse', 'HEAD'))
            ? { status: 'CURRENT', evidence: {} as never }
            : { status: 'STALE', reason: 'fingerprint_mismatch' },
        ensure: async () => {
          provedHead = await git('rev-parse', 'HEAD');
          order.push(`suite-proof@${provedHead}`);
          postReplayProofEstablished = provedHead !== headBeforeReplay;
          return {
            status: 'EXECUTED',
            freshness: { status: 'STALE', reason: 'fingerprint_mismatch' },
            evidence: {} as never,
          };
        },
      },
    ).run();

    const replayedHead = await git('rev-parse', 'HEAD');
    expect(replayedHead).not.toBe(headBeforeReplay);
    await expect(git('cat-file', '-e', 'HEAD:src/foreign-only.ts')).resolves.toBe('');

    // Everything from the first CURRENT (post-replay HEAD) proof onward.
    const proofAtInOrder = order.indexOf(`suite-proof@${replayedHead}`);
    expect(proofAtInOrder).toBeGreaterThanOrEqual(0);
    // Reviews dispatched before the replay belong to the pre-replay pass.
    const afterReplay = order.slice(proofAtInOrder);
    const proofAt = afterReplay.indexOf(`suite-proof@${replayedHead}`);
    expect(proofAt).toBeGreaterThanOrEqual(0);

    const reviews = ['build_review', 'prd_audit', 'architecture_review_as_built'];
    const dispatchedReviews = reviews.filter((step) => afterReplay.includes(step));
    expect(dispatchedReviews).toEqual(expect.arrayContaining(['prd_audit', 'architecture_review_as_built']));
    for (const review of dispatchedReviews) {
      expect(afterReplay.indexOf(review)).toBeGreaterThan(proofAt);
    }
    expect(afterReplay.indexOf('manual_test')).toBeGreaterThan(proofAt);
  });

  // Covers: S1.1, S1.2, S1.3
  it('carries all three original review judgments through finish and daemon re-kick replays, including a disjoint shared-file edit, without review or regrade calls', async () => {
    await initRepoOnFeatureBranch({
      path: 'src/feature.ts',
      content: 'export const feature = 1;\n',
    });
    await addFeatureSharedFileEdit();
    await writeState(statePath, {
      ...FRONT_DONE_M,
      build_review: 'done',
      prd_audit: 'done',
      architecture_review_as_built: 'done',
    });
    await seedReplayPreservablePasses();

    const reviewGates = ['build_review', 'prd_audit', 'architecture_review_as_built'] as const;
    const originalAttempts = {
      build_review: 'fixture-build-lap',
      prd_audit: 'fixture-prd-attempt',
      architecture_review_as_built: 'fixture-as-built-attempt',
    } as const;
    const originalJudgments = new Map<string, unknown>();
    const regrade = { judge: vi.fn(async () => ({ success: true, output: '{"reopen":[]}' })) };
    const driverCalls = { review: 0, regrade: 0 };
    const driverRunner: StepRunner = {
      run: async () => {
        driverCalls.review += 1;
        return { success: true };
      },
      dispatchRebaseRegradeJudgement: async () => {
        driverCalls.regrade += 1;
        return { success: true, output: '{"reopen":[]}' };
      },
    };

    async function expectPreservedPasses(operationId: string | undefined): Promise<void> {
      const state = await readState(statePath);
      expect(
        state.ok && {
          build_review: state.value.build_review,
          prd_audit: state.value.prd_audit,
          architecture_review_as_built: state.value.architecture_review_as_built,
        },
      ).toEqual({ build_review: 'done', prd_audit: 'done', architecture_review_as_built: 'done' });

      for (const gate of reviewGates) {
        const verdict = await readVerdict(dir, gate);
        expect(verdict).toMatchObject({
          satisfied: true,
          preservation: { gate, operationId },
        });
        expect(verdict?.preservation?.links).toHaveLength(
          operationId === originalJudgments.get('__firstOperation') ? 1 : 2,
        );
        if (!originalJudgments.has(gate)) {
          expect(verdict?.preservation?.original).toMatchObject({ attemptId: originalAttempts[gate] });
          originalJudgments.set(gate, verdict?.preservation?.original);
        } else {
          expect(verdict?.preservation?.original).toEqual(originalJudgments.get(gate));
        }
      }
    }

    // The first move is a separate runtime path; the second touches the
    // feature's shared file
    // only on a disjoint base-side line. Both leave the reviewed contribution
    // and its input inventory byte-identical after replay.
    await advanceBaseWithForeignRuntime('src/foreign-one.ts');
    // Exercise the finish-time production driver, rather than only its shared
    // replay helper.  The driver must preserve all three real pass artifacts
    // without dispatching a reviewer or semantic regrade.
    const finish = new Conductor({
      stateFilePath: statePath,
      stepRunner: driverRunner,
      events,
      projectRoot: dir,
      daemon: true,
      mode: 'auto',
      featureSlug: 'add-foo',
      baseBranch: BASE,
      config: {
        gate_code_validity: { enabled: false },
        build_review: { enabled: true, rubrics: { testQuality: { enabled: true } } },
      } as never,
    });
    const stateBeforeFinish = await readState(statePath);
    if (!stateBeforeFinish.ok) throw new Error('fixture state is unreadable before finish replay');
    const finishDriver = finish as unknown as {
      persistedStateSnapshot: ConductState;
      runRebaseStep(state: ConductState): Promise<StepRunResult>;
    };
    finishDriver.persistedStateSnapshot = { ...stateBeforeFinish.value };
    await expect(finishDriver.runRebaseStep(stateBeforeFinish.value)).resolves.toEqual({ success: true });
    const first = await readVerdict(dir, 'rebase');
    expect(first?.rebaseOperation?.transition.preserved).toEqual(
      expect.arrayContaining(['build_review', 'prd_audit', 'architecture_review_as_built']),
    );
    expect(
      first?.rebaseOperation?.transition.invalidated.filter((gate) =>
        reviewGates.includes(gate as (typeof reviewGates)[number]),
      ),
    ).toEqual([]);
    originalJudgments.set('__firstOperation', first?.rebaseOperation?.id);
    await expectPreservedPasses(first?.rebaseOperation?.id);
    // The merged-result suite is deliberately independent from review reuse.
    // Settle its ordinary post-replay obligation before the next unrelated
    // move, exactly as the conductor loop does before it reaches finish.
    await writeVerdict(dir, 'test_suite', { satisfied: true, checkedAt: Date.now() });
    const afterFirst = await readState(statePath);
    if (!afterFirst.ok) throw new Error('fixture state is unreadable after first replay');
    await writeState(statePath, { ...afterFirst.value, test_suite: 'done' });

    await advanceBaseWithDisjointSharedFileEdit();
    // Exercise the daemon re-kick production driver for the independent
    // second move.  This is intentionally the same feature history, so the
    // assertion below proves it retains the original (not merely prior-hop)
    // judgment identities across both entry points.
    await writeFile(join(dir, REKICK_SENTINEL), 'rekick\n');
    await expect(
      resumeRebaseFirst({
        worktreePath: dir,
        localBase: BASE,
        slug: 'add-foo',
        events,
        ranManualTest: false,
        preVerify: async () => ({ done: true }),
      }),
    ).resolves.toBe('rebased');
    const second = await readVerdict(dir, 'rebase');
    expect(second?.rebaseOperation?.transition.preserved).toEqual(
      expect.arrayContaining(['build_review', 'prd_audit', 'architecture_review_as_built']),
    );
    expect(
      second?.rebaseOperation?.transition.invalidated.filter((gate) =>
        reviewGates.includes(gate as (typeof reviewGates)[number]),
      ),
    ).toEqual([]);
    await expectPreservedPasses(second?.rebaseOperation?.id);
    await expect(git('show', 'HEAD:notes/shared.md')).resolves.toContain('base-value: 2');
    await expect(git('show', 'HEAD:notes/shared.md')).resolves.toContain('export const featureValue = 1;');
    expect(regrade.judge).not.toHaveBeenCalled();
    expect(driverCalls).toEqual({ review: 0, regrade: 0 });
  });

  // Covers: S1.1
  it('reopens only a gate whose intermediate replay binding is missing on the second unrelated move', async () => {
    await initRepoOnFeatureBranch({ path: 'src/feature.ts', content: 'export const feature = 1;\n' });
    await writeState(statePath, {
      ...FRONT_DONE_M,
      build_review: 'done',
      prd_audit: 'done',
      architecture_review_as_built: 'done',
    });
    await seedReplayPreservablePasses();
    await advanceBaseWithForeignRuntime('src/foreign-one.ts');
    await applyCompletedReplay();
    await writeVerdict(dir, 'test_suite', { satisfied: true, checkedAt: Date.now() });
    const afterFirst = await readState(statePath);
    if (!afterFirst.ok) throw new Error('fixture state is unreadable after first replay');
    await writeState(statePath, { ...afterFirst.value, test_suite: 'done' });

    // A stale artifact cannot silently skip a replay link. Keep the original
    // judgment but erase the operation chain before the next independently
    // proven replay; only this gate must reopen.
    const broken = await readVerdict(dir, 'build_review');
    if (!broken?.preservation) throw new Error('first replay did not establish build-review authority');
    await writeVerdict(dir, 'build_review', {
      ...broken,
      preservation: { ...broken.preservation, links: [] },
    });
    await advanceBaseWithForeignRuntime('src/foreign-two.ts');
    const decision = await applyCompletedReplay();

    expect(decision.kickedBack).toContain('build_review');
    expect(decision.preservedGates).not.toContain('build_review');
    expect(decision.preservedGates).toEqual(expect.arrayContaining(['prd_audit', 'architecture_review_as_built']));
    expect(await readVerdict(dir, 'build_review')).toMatchObject({ satisfied: false, kickback: { from: 'rebase' } });
  });

  // Covers: S1.3
  it('leaves an existing repair pending and a disabled review skipped without resetting completed BUILD', async () => {
    await initRepoOnFeatureBranch({ path: 'src/feature.ts', content: 'export const feature = 1;\n' });
    await writeState(statePath, {
      ...FRONT_DONE_M,
      build: 'done',
      build_review: 'done',
      prd_audit: 'pending',
      architecture_review_as_built: 'skipped',
    });
    await seedReplayPreservablePasses();
    await writeVerdict(dir, 'prd_audit', {
      satisfied: false,
      checkedAt: Date.now(),
      reason: 'prior audit repair remains outstanding',
    });
    await writeVerdict(dir, 'architecture_review_as_built', {
      satisfied: true,
      checkedAt: Date.now(),
      reason: 'skipped: architecture review disabled for this feature',
    });
    await advanceBaseWithForeignRuntime('src/foreign-one.ts');
    const decision = await applyCompletedReplay();

    expect(decision.kickedBack).toContain('prd_audit');
    expect(decision.preservedGates).not.toContain('prd_audit');
    expect(decision.kickedBack).not.toContain('architecture_review_as_built');
    expect(await readVerdict(dir, 'prd_audit')).toMatchObject({
      satisfied: false,
      reason: 'prior audit repair remains outstanding',
    });
    expect(await readVerdict(dir, 'architecture_review_as_built')).toMatchObject({
      satisfied: true,
      reason: 'skipped: architecture review disabled for this feature',
    });
    const state = await readState(statePath);
    expect(
      state.ok && {
        build: state.value.build,
        prd_audit: state.value.prd_audit,
        architecture_review_as_built: state.value.architecture_review_as_built,
      },
    ).toEqual({ build: 'done', prd_audit: 'pending', architecture_review_as_built: 'skipped' });
  });
});
