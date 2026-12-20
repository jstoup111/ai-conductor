// Covers: task:1, task:2
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import {
  classifyGateInvalidation,
  classifyReplayGateInvalidation,
  featureTestPaths,
  GATE_SURFACE,
  isRuntimeSourcePath,
  partitionDelta,
  projectGateSurfaces,
} from '../../src/engine/gate-invalidation.js';
import { compareReviewCoverage } from '../../src/engine/review-coverage.js';

describe('gate-invalidation path predicates', () => {
  it('classifies a plain src path as runtime source', () => {
    expect(isRuntimeSourcePath('src/x.ts')).toBe(true);
  });

  it('classifies a test path as NOT runtime source', () => {
    expect(isRuntimeSourcePath('src/x.test.ts')).toBe(false);
  });

  it('classifies a docs path as NOT runtime source', () => {
    expect(isRuntimeSourcePath('.docs/y.md')).toBe(false);
  });
});

describe('GATE_SURFACE', () => {
  it('has keys exactly for the judged gates, and explicitly not build', () => {
    const keys = Object.keys(GATE_SURFACE).sort();
    expect(keys).toEqual(
      ['architecture_review_as_built', 'build_review', 'manual_test', 'prd_audit', 'test_suite'].sort(),
    );
    expect(GATE_SURFACE).not.toHaveProperty('build');
  });

  it('binds prd_audit and as-built to their declared document inputs only', () => {
    expect(GATE_SURFACE.architecture_review_as_built).toBe('feature-coverage-inputs');
    expect(GATE_SURFACE.prd_audit).toBe('feature-prd-inputs');
  });
});

describe('partitionDelta', () => {
  it('routes newly recognized test-style paths to test and excludes them from runtime source', () => {
    const paths = ['tests/unit/runner.spec.mts', 'src/a.spec.ts', 'Tests/Foo.cs'];

    expect(partitionDelta(paths, [])).toEqual({
      test: paths,
      featureSrc: [],
      foreignSrc: [],
    });
    for (const path of paths) {
      expect(isRuntimeSourcePath(path)).toBe(false);
    }
  });

  it('splits D into test/featureSrc/foreignSrc groups relative to F', () => {
    const D = ['src/a.ts', 'x.test.ts', 'src/foreign.ts'];
    const F = ['src/a.ts', 'x.test.ts'];

    const result = partitionDelta(D, F);

    expect(result).toEqual({
      test: ['x.test.ts'],
      featureSrc: ['src/a.ts'],
      foreignSrc: ['src/foreign.ts'],
    });

    // The three groups are pairwise disjoint.
    const all = [...result.test, ...result.featureSrc, ...result.foreignSrc];
    expect(new Set(all).size).toBe(all.length);

    // The runtime union (featureSrc ∪ foreignSrc) equals D ∩ runtime paths.
    const runtimeUnion = new Set([...result.featureSrc, ...result.foreignSrc]);
    const expectedRuntime = new Set(D.filter(isRuntimeSourcePath));
    expect(runtimeUnion).toEqual(expectedRuntime);
  });
});

describe('classifyGateInvalidation', () => {
  // Covers: task:2
  it('requires build review to reopen when identical replay coverage has a changed engine stamp', () => {
    const coverage = {
      version: 1 as const,
      scope: { feature: 'feature-a' },
      gate: 'build_review' as const,
      attempt: 'attempt-a',
      base: 'a'.repeat(40),
      head: 'b'.repeat(40),
      policyDigest: `sha256:${'c'.repeat(64)}`,
      sourceDigest: `sha256:${'d'.repeat(64)}`,
      units: [{ key: 'unit-a', references: [{ kind: 'git-object' as const, value: 'e'.repeat(40) }] }],
      engineContentStamp: 'a'.repeat(12),
      bundle: 'rubric-v1',
      projectionVersion: 'projection-v1',
      contractVersion: 'contract-v1',
    };

    expect(compareReviewCoverage(coverage, { ...coverage, engineContentStamp: 'b'.repeat(12) })).toEqual({
      kind: 'full-verification-due',
    });
  });

  // Covers: task:2
  it('requires full verification when otherwise identical coverage uses the dev engine sentinel', () => {
    const coverage = {
      version: 1 as const,
      scope: { feature: 'feature-a' },
      gate: 'build_review' as const,
      attempt: 'attempt-a',
      base: 'a'.repeat(40),
      head: 'b'.repeat(40),
      policyDigest: `sha256:${'c'.repeat(64)}`,
      sourceDigest: `sha256:${'d'.repeat(64)}`,
      units: [{ key: 'unit-a', references: [{ kind: 'git-object' as const, value: 'e'.repeat(40) }] }],
      engineContentStamp: 'dev',
      bundle: 'rubric-v1',
      projectionVersion: 'projection-v1',
      contractVersion: 'contract-v1',
    };

    expect(compareReviewCoverage(coverage, coverage)).toEqual({ kind: 'full-verification-due' });
  });

  it('preserves everything on an empty delta', () => {
    const result = classifyGateInvalidation([], [], true);

    expect(result.invalidated).toEqual([]);
    expect(result.preserved.sort()).toEqual(
      ['build_review', 'manual_test', 'prd_audit', 'architecture_review_as_built', 'test_suite'].sort(),
    );
  });

  it('foreign test-only delta preserves the feature-scoped judged gates, build_review, and all-runtime gates; only test_suite re-runs', () => {
    // `x.test.ts` is not in F, so it is a FOREIGN test path: it cannot change
    // the feature's own diff, so build_review's plan-vs-diff grade still
    // holds. test_suite stays 'any-codetest' — its proof is of the whole
    // tree, so any delta stales it.
    const D = ['x.test.ts'];
    const F: string[] = [];

    const result = classifyGateInvalidation(D, F, true);

    expect(result.preserved.sort()).toEqual(
      ['build_review', 'manual_test', 'prd_audit', 'architecture_review_as_built'].sort(),
    );
    expect(result.invalidated).toEqual(['test_suite']);
  });

  it('when manual_test never ran, it is excluded from both lists on a test-only delta', () => {
    const D = ['x.test.ts'];
    const F: string[] = [];

    const result = classifyGateInvalidation(D, F, false);

    expect(result.preserved).not.toContain('manual_test');
    expect(result.invalidated).not.toContain('manual_test');
  });

  it('featureSrc touched reopens build_review and runtime gates but preserves document-bound gates', () => {
    const D = ['src/feature.ts'];
    const F = ['src/feature.ts'];

    const result = classifyGateInvalidation(D, F, true);

    expect(result.invalidated.sort()).toEqual(['build_review', 'manual_test', 'test_suite'].sort());
    expect(result.preserved.sort()).toEqual(['prd_audit', 'architecture_review_as_built'].sort());
  });

  it('an uncited upstream ADR preserves document-bound gates; a cited ADR or feature plan reopens them', () => {
    const declared = ['.docs/plans/feat.md', '.docs/stories/feat.md', '.docs/decisions/adr-cited.md'];
    const uncited = classifyGateInvalidation(['.docs/decisions/adr-upstream.md'], [], true, declared);
    expect(uncited.invalidated).toEqual([]);

    const cited = classifyGateInvalidation(['.docs/decisions/adr-cited.md'], [], true, declared);
    expect(cited.invalidated.sort()).toEqual(['architecture_review_as_built'].sort());

    const plan = classifyGateInvalidation(['.docs/plans/feat.md'], [], true, declared);
    expect(plan.invalidated.sort()).toEqual(['architecture_review_as_built'].sort());

    const stories = classifyGateInvalidation(['.docs/stories/feat.md'], [], true, declared);
    expect(stories.invalidated.sort()).toEqual(['architecture_review_as_built', 'prd_audit'].sort());
  });

  // Covers: task:12
  it('keeps the flat DECIDE-touching rebase reopen set at the legacy set minus retired coverage_binding', () => {
    const declared = ['.docs/plans/flat-feature.md'];

    const result = classifyGateInvalidation(['.docs/plans/flat-feature.md'], [], true, declared);

    // The plan is an as-built review input, not a runtime/test-suite or PRD
    // input. Before the retirement this same delta also reopened
    // coverage_binding; its absence is intentional rather than an accidental
    // broad preservation of all DECIDE-bound gates.
    expect(result.invalidated).toEqual(['architecture_review_as_built']);
    expect([...result.invalidated, ...result.preserved]).not.toContain('coverage_binding');
    expect(result.preserved.sort()).toEqual(['build_review', 'manual_test', 'prd_audit', 'test_suite'].sort());
  });

  it('foreignSrc-only touched (feature surface untouched) preserves the feature-scoped judged gates but invalidates all-runtime gates', () => {
    const D = ['src/foreign.ts'];
    const F = ['src/feature.ts'];

    const result = classifyGateInvalidation(D, F, true);

    expect(result.preserved.sort()).toEqual(['build_review', 'prd_audit', 'architecture_review_as_built'].sort());
    expect(result.invalidated.sort()).toEqual(['test_suite', 'manual_test'].sort());
  });
});

describe('classifyReplayGateInvalidation coverage authority', () => {
  const replayReviewedGates = ['build_review', 'prd_audit', 'architecture_review_as_built'] as const;
  const replay = {
    kind: 'unchanged' as const,
    identity: {
      preRebaseHead: 'a'.repeat(40),
      mergeBase: 'b'.repeat(40),
      target: 'c'.repeat(40),
      completedHead: 'd'.repeat(40),
    },
    expectedTree: 'e'.repeat(40),
    completedTree: 'e'.repeat(40),
  };
  const coverage = {
    version: 1 as const,
    scope: { feature: 'feature-a' },
    gate: 'build_review' as const,
    attempt: 'attempt-a',
    base: 'a'.repeat(40),
    head: 'b'.repeat(40),
    policyDigest: `sha256:${'c'.repeat(64)}`,
    sourceDigest: `sha256:${'d'.repeat(64)}`,
    units: [{ key: 'unit-a', references: [{ kind: 'git-object' as const, value: 'e'.repeat(40) }] }],
    engineContentStamp: 'a'.repeat(12),
    bundle: 'rubric-v1',
    projectionVersion: 'projection-v1',
    contractVersion: 'contract-v1',
  };

  function coverageFor(gate: (typeof replayReviewedGates)[number]) {
    return { ...coverage, gate };
  }

  function coverageForEveryReplayReview(change: (value: ReturnType<typeof coverageFor>) => unknown) {
    return Object.fromEntries(
      replayReviewedGates.map((gate) => {
        const current = coverageFor(gate);
        return [gate, { prior: change(current), current }];
      }),
    );
  }

  function expectFullReplayReview(result: ReturnType<typeof classifyReplayGateInvalidation>) {
    expect(result.invalidated).toEqual(expect.arrayContaining([...replayReviewedGates]));
    for (const gate of replayReviewedGates) {
      expect(result.preserved).not.toContain(gate);
      expect(result.candidates.find((candidate) => candidate.gate === gate)).toMatchObject({
        decision: 'invalidate',
        reason: 'missing-or-incompatible-coverage',
      });
    }
  }

  // Covers: task:2
  it.each([
    ['engine stamp', { engineContentStamp: 'b'.repeat(12) }],
    ['policy bundle', { bundle: 'rubric-v2' }],
    ['projection contract', { contractVersion: 'contract-v2' }],
  ])(
    'requires full review with no carry for every affected gate when identical replay coverage changes only its %s',
    (_name, changed) => {
      const result = classifyReplayGateInvalidation(
        [],
        [],
        false,
        replay,
        [],
        Object.fromEntries(
          replayReviewedGates.map((gate) => {
            const current = coverageFor(gate);
            return [gate, { prior: { ...current, ...changed }, current }];
          }),
        ),
      );

      expectFullReplayReview(result);
    },
  );

  // Covers: task:2
  it.each([
    ['legacy record', (value: ReturnType<typeof coverageFor>) => ({ ...value, engineContentStamp: undefined })],
    ['unreadable evidence', () => '{"coverage":'],
    [
      'missing Git object',
      (value: ReturnType<typeof coverageFor>) => ({
        ...value,
        units: [{ key: 'unit-a', references: [{ kind: 'git-object', value: 'e'.repeat(39) }] }],
      }),
    ],
    [
      'out-of-scope reference',
      (value: ReturnType<typeof coverageFor>) => ({
        ...value,
        units: [{ key: 'unit-a', references: [{ kind: 'artifact', value: '../outside' }] }],
      }),
    ],
    ['truncated input', (value: ReturnType<typeof coverageFor>) => ({ ...value, units: [] })],
    [
      'incomplete index',
      (value: ReturnType<typeof coverageFor>) => ({
        ...value,
        units: [{ ...value.units[0], dependencies: ['missing-unit'] }],
      }),
    ],
  ])('requires full verification with no partial reuse when replay authority has %s', (_name, malformed) => {
    const result = classifyReplayGateInvalidation([], [], false, replay, [], coverageForEveryReplayReview(malformed));

    expectFullReplayReview(result);
  });

  // Covers: task:2
  it('requires full verification with no partial reuse when the replay itself is unproved', () => {
    const result = classifyReplayGateInvalidation(
      [],
      [],
      false,
      {
        kind: 'unproved',
        identity: replay.identity,
        reason: 'fixture cannot reconstruct the completed tree',
      },
      [],
    );

    expect(result.invalidated).toEqual(expect.arrayContaining([...replayReviewedGates]));
    for (const gate of replayReviewedGates) {
      expect(result.preserved).not.toContain(gate);
      expect(result.candidates.find((candidate) => candidate.gate === gate)).toMatchObject({
        decision: 'invalidate',
        reason: 'unproved-replay',
      });
    }
  });

  // Covers: task:2
  it('keeps the expected and completed trees distinct for a known changed replay', () => {
    const changedReplay = {
      ...replay,
      kind: 'changed' as const,
      completedTree: 'f'.repeat(40),
    };
    const result = classifyReplayGateInvalidation(['src/feature.ts'], ['src/feature.ts'], false, changedReplay);

    expect(changedReplay.expectedTree).toBe('e'.repeat(40));
    expect(changedReplay.completedTree).toBe('f'.repeat(40));
    expect(changedReplay.completedTree).not.toBe(changedReplay.expectedTree);
    expect(result.candidates.find((candidate) => candidate.gate === 'build_review')).toMatchObject({
      decision: 'invalidate',
      source: { replay: 'changed', featureContribution: ['src/feature.ts'] },
    });
  });
});

describe('projectGateSurfaces', () => {
  it('projects every kind used by the gate map without a fallback', () => {
    const D = [
      'src/feature.ts',
      'src/foreign.ts',
      'src/feature.test.ts',
      '.docs/stories/feature.md',
      '.docs/specs/feature.md',
      'docs/unrelated.md',
    ];
    const F = ['src/feature.ts', 'src/feature.test.ts'];

    const projection = projectGateSurfaces(D, F);

    // This projection intentionally keeps the standalone feature-runtime
    // shape available even when no current gate maps to it, so each declared
    // `GateSurfaceKind` remains explicit rather than relying on a fallback.
    expect(Object.keys(projection).sort()).toEqual(
      [
        'all-runtime',
        'any-codetest',
        'feature-codetest',
        'feature-coverage-inputs',
        'feature-prd-inputs',
        'feature-runtime',
        'feature-runtime-or-coverage-inputs',
        'feature-runtime-or-prd-inputs',
      ].sort(),
    );
    expect(projection['feature-runtime']).toEqual({
      matchedPaths: ['src/feature.ts'],
      declaredSurface: ['src/feature.ts'],
    });
    expect(projection['feature-codetest']).toEqual({
      matchedPaths: ['src/feature.ts', 'src/feature.test.ts'],
      declaredSurface: ['src/feature.ts', 'src/feature.test.ts'],
    });
    expect(projection['feature-runtime-or-prd-inputs']).toEqual({
      matchedPaths: ['src/feature.ts', '.docs/stories/feature.md', '.docs/specs/feature.md'],
      declaredSurface: ['src/feature.ts', '<.docs/stories/|.docs/specs/>'],
    });
    expect(projection['feature-runtime-or-coverage-inputs']).toEqual({
      matchedPaths: ['src/feature.ts', '.docs/stories/feature.md', '.docs/specs/feature.md'],
      declaredSurface: [
        'src/feature.ts',
        '<.docs/stories/|.docs/specs/|.docs/plans/|.docs/coherence/|.docs/decisions/|.docs/architecture/>',
      ],
    });
    expect(projection['feature-prd-inputs']).toEqual({
      matchedPaths: ['.docs/stories/feature.md', '.docs/specs/feature.md'],
      declaredSurface: ['<.docs/stories/|.docs/specs/>'],
    });
    expect(projection['feature-coverage-inputs']).toEqual({
      matchedPaths: ['.docs/stories/feature.md', '.docs/specs/feature.md'],
      declaredSurface: [
        '<.docs/stories/|.docs/specs/|.docs/plans/|.docs/coherence/|.docs/decisions/|.docs/architecture/>',
      ],
    });
    expect(projection['all-runtime']).toEqual({
      matchedPaths: ['src/feature.ts', 'src/foreign.ts'],
      declaredSurface: ['<all runtime source>'],
    });
    expect(projection['any-codetest']).toEqual({
      matchedPaths: ['src/feature.test.ts', 'src/feature.ts', 'src/foreign.ts'],
      declaredSurface: ['<all code or test paths>'],
    });
  });

  it('retains the document-prefix declaration when a runtime-only delta resolves no concrete inputs', () => {
    const projection = projectGateSurfaces(['src/foreign.ts'], ['src/feature.ts'], []);

    expect(projection['feature-runtime-or-prd-inputs']).toEqual({
      matchedPaths: [],
      declaredSurface: ['src/feature.ts', '<.docs/stories/|.docs/specs/>'],
    });
    expect(projection['feature-runtime-or-coverage-inputs']).toEqual({
      matchedPaths: [],
      declaredSurface: [
        'src/feature.ts',
        '<.docs/stories/|.docs/specs/|.docs/plans/|.docs/coherence/|.docs/decisions/|.docs/architecture/>',
      ],
    });
  });
});

describe('prd_audit declared document inputs', () => {
  let fixtureRoot: string;

  beforeEach(async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), 'gate-invalidation-'));
  });

  afterEach(async () => {
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  async function editFixture(path: string): Promise<string> {
    const fixturePath = join(fixtureRoot, path);
    await mkdir(dirname(fixturePath), { recursive: true });
    await writeFile(fixturePath, 'changed after prd_audit PASS\n');
    return relative(fixtureRoot, fixturePath);
  }

  it('invalidates prd_audit when its fixture stories file changes after PASS', async () => {
    const story = await editFixture('.docs/stories/fixture.md');

    const result = classifyGateInvalidation([story], [story], true);

    expect(result.invalidated).toContain('prd_audit');
  });

  it('invalidates prd_audit when its fixture PRD file changes after PASS', async () => {
    const prd = await editFixture('.docs/specs/fixture.md');

    const result = classifyGateInvalidation([prd], [prd], true);

    expect(result.invalidated).toContain('prd_audit');
  });
});

/**
 * build_review grades THE FEATURE'S OWN diff against its plan, so a rebase
 * delta that never touches the feature's own code or tests cannot change that
 * grade. It therefore sits on 'feature-codetest', not the maximally
 * aggressive 'any-codetest'.
 *
 * A NEW kind is required rather than plain 'feature-runtime' because
 * `partitionDelta` tests `isTestPath` FIRST and never consults `F` for a test
 * path — so a feature's OWN changed test file lands in `test`, never in
 * `featureSrc`. Under 'feature-runtime' (preserve iff `featureSrc` is empty)
 * build_review would be preserved across a change to the feature's own tests,
 * which is exactly what its "were the plan's tests written?" rubric grades.
 */
describe('build_review feature-codetest surface (foreign-only deltas preserve the verdict)', () => {
  it('partitionDelta routes a FEATURE-OWNED test path to `test`, never to `featureSrc`', () => {
    const D = ['src/feature.test.ts'];
    const F = ['src/feature.test.ts']; // the feature owns this test file

    const result = partitionDelta(D, F);

    expect(result.test).toEqual(['src/feature.test.ts']);
    expect(result.featureSrc).toEqual([]);
    expect(result.foreignSrc).toEqual([]);
  });

  it('featureTestPaths selects only the delta test paths inside F', () => {
    const D = ['src/feature.test.ts', 'test/foreign.test.ts', 'src/feature.ts'];
    const F = ['src/feature.test.ts', 'src/feature.ts'];

    expect(featureTestPaths(D, F)).toEqual(['src/feature.test.ts']);
  });

  it('declares build_review on feature-codetest and leaves test_suite on any-codetest', () => {
    expect(GATE_SURFACE.build_review).toBe('feature-codetest');
    expect(GATE_SURFACE.test_suite).toBe('any-codetest');
  });

  it('a foreign-only runtime delta PRESERVES build_review', () => {
    const D = ['src/foreign.ts'];
    const F = ['src/feature.ts', 'src/feature.test.ts'];

    const result = classifyGateInvalidation(D, F, true);

    expect(result.preserved).toContain('build_review');
    expect(result.invalidated).not.toContain('build_review');
  });

  it('a foreign-only TEST delta PRESERVES build_review', () => {
    const D = ['test/foreign.test.ts'];
    const F = ['src/feature.ts', 'src/feature.test.ts'];

    const result = classifyGateInvalidation(D, F, true);

    expect(result.preserved).toContain('build_review');
  });

  it("a delta touching the feature's OWN source INVALIDATES build_review", () => {
    const D = ['src/feature.ts'];
    const F = ['src/feature.ts', 'src/feature.test.ts'];

    const result = classifyGateInvalidation(D, F, true);

    expect(result.invalidated).toContain('build_review');
    expect(result.preserved).not.toContain('build_review');
  });

  it("a delta touching the feature's OWN tests INVALIDATES build_review", () => {
    const D = ['src/feature.test.ts'];
    const F = ['src/feature.ts', 'src/feature.test.ts'];

    const result = classifyGateInvalidation(D, F, true);

    expect(result.invalidated).toContain('build_review');
    expect(result.preserved).not.toContain('build_review');
  });

  it('regression guard: test_suite still invalidates on EVERY non-empty code/test delta', () => {
    const F = ['src/feature.ts', 'src/feature.test.ts'];
    const deltas = [['src/foreign.ts'], ['test/foreign.test.ts'], ['src/feature.ts'], ['src/feature.test.ts']];

    for (const D of deltas) {
      const result = classifyGateInvalidation(D, F, true);
      expect(result.invalidated, `delta ${D[0]}`).toContain('test_suite');
      expect(result.preserved, `delta ${D[0]}`).not.toContain('test_suite');
    }
  });
});
