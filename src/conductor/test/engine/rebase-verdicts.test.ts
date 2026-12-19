// Covers: task:19
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  applyRebaseVerdicts,
  emitAcceptedReplayAssignment,
  emitAcceptedScopedReplayAssignment,
  emitGateInvalidationEvents,
  type RebaseOutcome,
} from '../../src/engine/rebase.js';
import { readAllVerdicts, readVerdict, writeVerdict } from '../../src/engine/gate-verdicts.js';
import { ConductorEventEmitter } from '../../src/engine/conductor-event-emitter.js';
import { earliestUnsatisfiedGateIndex } from '../../src/engine/selector.js';
import type { ConductState, StepDefinition, StepName } from '../../src/types/index.js';

function selectorSteps(names: readonly StepName[]): StepDefinition[] {
  return names.map((name) => ({ name, skippableForTiers: [], prerequisites: [] })) as unknown as StepDefinition[];
}

const invalidationOverride = vi.hoisted(() => ({
  result: undefined as { preserved: string[]; invalidated: string[] } | undefined,
}));

vi.mock('../../src/engine/gate-invalidation.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/engine/gate-invalidation.js')>();
  return {
    ...actual,
    classifyGateInvalidation: (...args: Parameters<typeof actual.classifyGateInvalidation>) =>
      invalidationOverride.result ?? actual.classifyGateInvalidation(...args),
  };
});

describe('engine/rebase — tree-attesting gate pre-verification (Task 8)', () => {
  let projectRoot: string;

  const changed: RebaseOutcome = {
    kind: 'changed',
    changedCodePaths: ['src/base-change.ts'],
  };

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'rebase-verdicts-'));
    await mkdir(join(projectRoot, '.pipeline'), { recursive: true });
  });

  afterEach(async () => {
    invalidationOverride.result = undefined;
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('retains an identical suite fingerprint by mechanically re-verifying test_suite instead of kicking it back', async () => {
    const preVerified: string[] = [];

    const result = await applyRebaseVerdicts(projectRoot, changed, false, async (step) => {
      preVerified.push(step);
      return { done: step === 'build' || step === 'test_suite' };
    });

    expect({
      preVerified,
      result,
      testSuite: await readVerdict(projectRoot, 'test_suite'),
    }).toEqual({
      preVerified: ['build', 'test_suite'],
      result: {
        satisfied: true,
        kickedBack: ['build_review', 'prd_audit', 'architecture_review_as_built'],
        reverified: ['build', 'test_suite'],
        gateOutcomes: {
          build_review: { scope: 'full', reason: 'feature surface uncomputable' },
          prd_audit: { scope: 'full', reason: 'feature surface uncomputable' },
          architecture_review_as_built: { scope: 'full', reason: 'feature surface uncomputable' },
        },
      },
      testSuite: expect.objectContaining({
        satisfied: true,
        reason: expect.stringContaining('re-verified mechanically'),
      }),
    });
  });

  it('invalidates test_suite when its mechanical fingerprint re-check is stale', async () => {
    const preVerified: string[] = [];

    const result = await applyRebaseVerdicts(projectRoot, changed, false, async (step) => {
      preVerified.push(step);
      return { done: step === 'build' };
    });

    expect({
      preVerified,
      kickedBack: result.kickedBack,
      testSuite: await readVerdict(projectRoot, 'test_suite'),
    }).toEqual({
      preVerified: ['build', 'test_suite'],
      kickedBack: ['build_review', 'test_suite', 'prd_audit', 'architecture_review_as_built'],
      testSuite: expect.objectContaining({
        satisfied: false,
        reason: 'invalidated by file-changing rebase',
      }),
    });
  });

  // Covers: task:4
  it('preserves a verified completed-rebase gate while reopening only its failed required recheck', async () => {
    const result = await applyRebaseVerdicts(projectRoot, changed, false, async (step) => ({
      done: step === 'build',
      ...(step === 'test_suite' ? { reason: 'required evidence is stale' } : {}),
    }));
    expect(result.reverified).toEqual(['build']);
    expect(result.kickedBack).toContain('test_suite');
    expect((await readVerdict(projectRoot, 'build'))?.satisfied).toBe(true);
    expect((await readVerdict(projectRoot, 'test_suite'))?.satisfied).toBe(false);
    // A stale required rerun cannot fall through to finish/delivery merely
    // because build was preserved on the recovered revision.
    expect(
      earliestUnsatisfiedGateIndex({
        steps: selectorSteps(['build', 'test_suite', 'finish']),
        state: { build: 'done', test_suite: 'done', finish: 'done' } as ConductState,
        verdicts: await readAllVerdicts(projectRoot),
        regionStart: 'build',
      }),
    ).toBe(1);
  });

  it('writes a non-publishable rebase operation before downstream gate effects', async () => {
    await applyRebaseVerdicts(projectRoot, changed, false, async (step) => {
      if (step === 'build') {
        const rebase = await readVerdict(projectRoot, 'rebase');
        expect(rebase?.rebaseOperation).toMatchObject({
          status: 'applying',
          transition: { preserved: [], invalidated: [], reverified: [] },
        });
      }
      return { done: false };
    });
  });

  it('invalidates test_suite when its mechanical pre-verification throws', async () => {
    const preVerified: string[] = [];

    const result = await applyRebaseVerdicts(projectRoot, changed, false, async (step) => {
      preVerified.push(step);
      if (step === 'test_suite') throw new Error('suite inspection failed');
      return { done: true };
    });

    expect({
      preVerified,
      kickedBack: result.kickedBack,
      testSuite: await readVerdict(projectRoot, 'test_suite'),
    }).toEqual({
      preVerified: ['build', 'test_suite'],
      kickedBack: ['build_review', 'test_suite', 'prd_audit', 'architecture_review_as_built'],
      testSuite: expect.objectContaining({
        satisfied: false,
        reason: 'invalidated by file-changing rebase',
      }),
    });
  });

  it('does not pre-verify build_review or manual_test and still invalidates both after a changed rebase', async () => {
    const preVerified: string[] = [];
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['src/feature-change.ts'],
      featureSurface: ['src/feature-change.ts'],
    };

    const result = await applyRebaseVerdicts(projectRoot, outcome, true, async (step) => {
      preVerified.push(step);
      return { done: false };
    });

    expect({
      preVerified,
      kickedBack: result.kickedBack,
      buildReview: await readVerdict(projectRoot, 'build_review'),
      manualTest: await readVerdict(projectRoot, 'manual_test'),
    }).toEqual({
      preVerified: ['build', 'test_suite'],
      kickedBack: ['build_review', 'test_suite', 'manual_test', 'prd_audit', 'architecture_review_as_built'],
      buildReview: expect.objectContaining({ satisfied: false, reason: 'invalidated by file-changing rebase' }),
      manualTest: expect.objectContaining({ satisfied: false, reason: 'invalidated by file-changing rebase' }),
    });
  });

  it("uses classifyGateInvalidation's partition as the invalidation source", async () => {
    invalidationOverride.result = {
      preserved: ['test_suite', 'build_review'],
      invalidated: ['manual_test'],
    };
    const outcome: RebaseOutcome = {
      kind: 'changed',
      changedCodePaths: ['docs/unrelated.md'],
      featureSurface: ['src/feature-change.ts'],
    };

    const result = await applyRebaseVerdicts(projectRoot, outcome, false, async () => ({ done: false }));

    // manual_test is otherwise excluded when it did not run. The unproved
    // test_suite/build_review candidates prove that preservation additionally
    // requires their original PASS evidence, rather than trusting the
    // classifier partition alone.
    expect(result.kickedBack).toEqual(['build_review', 'test_suite', 'manual_test']);
  });

  it.each([
    ['a failing verdict', { satisfied: false, checkedAt: 1, reason: 'judge rejected the feature' }],
    [
      'an ordinary repair kickback',
      {
        satisfied: false,
        checkedAt: 1,
        reason: 'repair required',
        kickback: { from: 'build' as const, evidence: 'ordinary repair' },
      },
    ],
    ['a skipped verdict', { satisfied: true, checkedAt: 1, reason: 'skipped: tier policy' }],
  ])('does not turn %s into a preserved PASS', async (_caseName, original) => {
    invalidationOverride.result = { preserved: ['build_review'], invalidated: [] };
    await writeVerdict(projectRoot, 'build_review', original);

    const result = await applyRebaseVerdicts(
      projectRoot,
      {
        kind: 'changed',
        changedCodePaths: ['src/feature-change.ts'],
        featureSurface: ['src/feature-change.ts'],
      },
      false,
    );

    if (original.reason?.startsWith('skipped: ')) {
      expect(result.kickedBack).not.toContain('build_review');
    } else {
      expect(result.kickedBack).toContain('build_review');
    }
    expect(await readVerdict(projectRoot, 'build_review')).toEqual(original);
  });

  it('invalidates a preservation candidate with no original verdict evidence', async () => {
    invalidationOverride.result = { preserved: ['build_review'], invalidated: [] };

    const result = await applyRebaseVerdicts(
      projectRoot,
      {
        kind: 'changed',
        changedCodePaths: ['src/feature-change.ts'],
        featureSurface: ['src/feature-change.ts'],
      },
      false,
    );

    expect(result.kickedBack).toContain('build_review');
    expect(await readVerdict(projectRoot, 'build_review')).toMatchObject({
      satisfied: false,
      reason: 'invalidated by file-changing rebase',
    });
  });

  it('reopens an otherwise applicable PASS when it lacks bounded original-judge authority', async () => {
    invalidationOverride.result = { preserved: ['build_review'], invalidated: [] };
    const original = { satisfied: true, checkedAt: 2, reason: 'later reviewed PASS' };
    await writeFile(
      join(projectRoot, '.pipeline', 'build-review.json'),
      JSON.stringify({
        verdict: 'PASS',
        rubric: { testQuality: false },
        findings: {},
      }),
    );
    await writeVerdict(projectRoot, 'build_review', original);

    const result = await applyRebaseVerdicts(
      projectRoot,
      {
        kind: 'changed',
        changedCodePaths: ['src/feature-change.ts'],
        featureSurface: ['src/feature-change.ts'],
      },
      false,
    );

    expect(result.kickedBack).toContain('build_review');
    expect(await readVerdict(projectRoot, 'build_review')).toMatchObject({
      satisfied: false,
      kickback: { from: 'rebase' },
    });
  });

  // Covers: task:19
  it('reports the applied replay reopening with bounded owner scope and reason', async () => {
    const events = new ConductorEventEmitter();
    const observed: unknown[] = [];
    events.on('rebase_gate_invalidated', (event) => {
      observed.push(event);
    });

    await emitGateInvalidationEvents(
      events,
      {
        kind: 'changed',
        changedCodePaths: ['src/feature-change.ts'],
        featureSurface: ['src/feature-change.ts'],
      },
      false,
      {
        kickedBack: ['build_review'],
        reverified: [],
      },
      { kind: 'child', id: '2' },
    );

    expect(observed).toEqual([
      expect.objectContaining({
        type: 'rebase_gate_invalidated',
        gate: 'build_review',
        owner: { kind: 'child', id: '2' },
        scope: 'full',
        reason: 'preservation evidence unavailable',
        matchedPaths: ['src/feature-change.ts'],
      }),
    ]);
  });

  it('reports the accepted scoped audit and as-built assignments without provisional replay events', async () => {
    const events = new ConductorEventEmitter();
    const observed: unknown[] = [];
    events.on('rebase_gate_invalidated', (event) => {
      observed.push(event);
    });

    await emitGateInvalidationEvents(
      events,
      {
        kind: 'changed',
        changedCodePaths: ['src/feature-change.ts'],
        featureSurface: ['src/feature-change.ts'],
      },
      false,
      {
        kickedBack: ['prd_audit', 'architecture_review_as_built'],
        reverified: [],
        gateOutcomes: {
          prd_audit: { scope: 'full', reason: 'missing-or-incompatible-coverage' },
          architecture_review_as_built: { scope: 'full', reason: 'changed reviewed inputs' },
        },
      },
    );
    await writeVerdict(projectRoot, 'rebase', {
      satisfied: true,
      checkedAt: 1,
      rebaseOperation: {
        id: 'scoped-replay',
        status: 'applied',
        transition: { preserved: [], invalidated: ['prd_audit', 'architecture_review_as_built'], reverified: [] },
        replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      },
    });
    await emitAcceptedScopedReplayAssignment(events, projectRoot, 'prd_audit', 'replay retained independent criteria');
    await emitAcceptedScopedReplayAssignment(
      events,
      projectRoot,
      'architecture_review_as_built',
      'replay retained independent obligations',
    );

    expect(observed).toEqual([
      expect.objectContaining({
        gate: 'prd_audit',
        scope: 'subset',
        reason: 'replay retained independent criteria',
      }),
      expect.objectContaining({
        gate: 'architecture_review_as_built',
        scope: 'subset',
        reason: 'replay retained independent obligations',
      }),
    ]);
  });

  it('reports a full audit and as-built replay reopening with its applied scope and reason', async () => {
    const events = new ConductorEventEmitter();
    const observed: unknown[] = [];
    events.on('rebase_gate_invalidated', (event) => {
      observed.push(event);
    });
    await writeVerdict(projectRoot, 'rebase', {
      satisfied: true,
      checkedAt: 1,
      rebaseOperation: {
        id: 'full-replay',
        status: 'applied',
        transition: { preserved: [], invalidated: ['prd_audit', 'architecture_review_as_built'], reverified: [] },
        replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      },
    });

    await emitAcceptedReplayAssignment(events, projectRoot, 'prd_audit', {
      scope: 'full',
      reason: 'unmappable-dependency',
    });
    await emitAcceptedReplayAssignment(events, projectRoot, 'architecture_review_as_built', {
      scope: 'full',
      reason: 'review coverage requires full verification',
    });

    expect(observed).toEqual([
      expect.objectContaining({
        gate: 'prd_audit',
        owner: { kind: 'feature' },
        scope: 'full',
        reason: 'unmappable-dependency',
      }),
      expect.objectContaining({
        gate: 'architecture_review_as_built',
        owner: { kind: 'feature' },
        scope: 'full',
        reason: 'review coverage requires full verification',
      }),
    ]);
  });

  it('reports no replay assignment for a review dispatch the rebase did not invalidate', async () => {
    const events = new ConductorEventEmitter();
    const observed: unknown[] = [];
    events.on('rebase_gate_invalidated', (event) => {
      observed.push(event);
    });
    await writeVerdict(projectRoot, 'rebase', {
      satisfied: true,
      checkedAt: 1,
      rebaseOperation: {
        id: 'unrelated-replay',
        status: 'applied',
        transition: { preserved: ['prd_audit'], invalidated: [], reverified: [] },
        replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      },
    });

    await emitAcceptedReplayAssignment(events, projectRoot, 'prd_audit', {
      scope: 'full',
      reason: 'invalid-assignment',
    });

    expect(observed).toEqual([]);
  });
});
