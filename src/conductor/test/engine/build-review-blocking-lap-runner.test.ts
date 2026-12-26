// Covers: task:3, task:4, task:5
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DefaultStepRunner } from '../../src/engine/step-runners.js';
import { parseChildId, type ChildId } from '../../src/engine/child-context.js';
import { coordinateBuildReviewRubrics } from '../../src/engine/build-review-coordinator.js';
import { canonicalizeBuildReviewFindingIdentity } from '../../src/engine/build-review-finding-identity.js';
import {
  deriveEffectiveBuildReviewVerdict,
  parseBuildReviewAggregate,
  type BuildReviewAggregate,
} from '../../src/engine/build-review-aggregate.js';
import type { BuildReviewFinding } from '../../src/engine/build-review-domain.js';
import { resolveBuildReviewConfig } from '../../src/engine/resolved-config.js';
import { CLAUDE_MODEL_POLICY } from '../../src/engine/provider-model-policy.js';
import type { HarnessConfig } from '../../src/types/config.js';
import type { LLMProvider } from '../../src/execution/llm-provider.js';
import type { ConductorEvent } from '../../src/types/events.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

vi.mock('../../src/engine/build-review-coordinator.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/engine/build-review-coordinator.js')>()),
  coordinateBuildReviewRubrics: vi.fn(),
}));

const IMPLEMENTATION_QUALITY = 'implementationQuality' as const;
const DIFF = [
  'diff --git a/src/example.ts b/src/example.ts',
  '@@ -1 +1 @@',
  '-export const example = false;',
  '+export const example = true;',
].join('\n');
const FINDING: BuildReviewFinding = {
  concernKind: 'primitive-obsession',
  summary: 'Raw string state permits invalid domain values.',
  evidenceLocations: ['src/example.ts:1'],
  anchor: {
    rubric: IMPLEMENTATION_QUALITY,
    locus: { path: 'src/example.ts', contentHash: `sha256:${'a'.repeat(64)}`, display: 'changed state model' },
  },
  severity: 'critical',
  confidence: 95,
};
const FINDING_ID = canonicalizeBuildReviewFindingIdentity({
  rubric: IMPLEMENTATION_QUALITY,
  contractVersion: 'v4',
  concernKind: FINDING.concernKind,
  anchor: FINDING.anchor,
})!.id;
const MAJOR_FINDING: BuildReviewFinding = {
  ...FINDING,
  concernKind: 'primitive-obsession',
  summary: 'The transition leaves a reachable invalid state.',
  severity: 'major',
  evidenceLocations: ['src/major.ts:1'],
  anchor: {
    rubric: IMPLEMENTATION_QUALITY,
    locus: { path: 'src/major.ts', contentHash: `sha256:${'b'.repeat(64)}`, display: 'missing transition guard' },
  },
};
const MAJOR_FINDING_ID = canonicalizeBuildReviewFindingIdentity({
  rubric: IMPLEMENTATION_QUALITY,
  contractVersion: 'v4',
  concernKind: MAJOR_FINDING.concernKind,
  anchor: MAJOR_FINDING.anchor,
})!.id;
const engineIdentity = {
  engineStamp: 'blocking-lap-fixture',
  skillDigests: { implementationQuality: { kind: 'resolved' as const, digest: 'sha256:blocking-lap-policy' } },
};

describe('build_review blocking-lap limit at the lap join', () => {
  let projectDir: string;
  let verdicts: Extract<ConductorEvent, { type: 'build_review_outer_verdict' }>[];
  let resolved: BuildReviewAggregate[];
  let runner: DefaultStepRunner;
  let findings: BuildReviewFinding[];

  function configFor(implementationQuality: Record<string, unknown> = {}) {
    return resolveBuildReviewConfig(
      {
        build_review: {
          enabled: true,
          rubrics: {
            testQuality: { enabled: false },
            security: { enabled: false },
            implementationQuality: { enabled: true, ...implementationQuality },
          },
        },
      } as HarnessConfig,
      CLAUDE_MODEL_POLICY,
    );
  }

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'build-review-blocking-lap-runner-'));
    verdicts = [];
    resolved = [];
    findings = [FINDING];
    const emitter = new ConductorEventEmitter();
    emitter.on('build_review_outer_verdict', (event) => {
      if (event.type === 'build_review_outer_verdict') verdicts.push(event);
    });
    const provider: LLMProvider = { invoke: vi.fn() };
    runner = new DefaultStepRunner(provider, 'blocking-lap-runner', projectDir, {
      config: {} as HarnessConfig,
      events: emitter,
      // The real reducer classifies the stamped aggregate; only feature
      // identity and disposition storage are outside this test's boundary.
      buildReviewEffectiveResolver: async (_projectRoot, aggregate) => {
        resolved.push(aggregate as BuildReviewAggregate);
        return {
          ok: true as const,
          feature: { version: 'v1' as const, repository: projectDir, feature: 'blocking-lap-runner' },
          effective: deriveEffectiveBuildReviewVerdict(aggregate)!,
        };
      },
    });
    vi.spyOn(runner as any, 'resolveBuildReviewEngineIdentity').mockResolvedValue(engineIdentity as never);
    vi.spyOn(runner as any, 'resolvedAppliedBuildReviewActSourceIds').mockResolvedValue(new Set());
    vi.spyOn(runner as any, 'liveBuildReviewActSourceIds').mockResolvedValue({
      unappliedLiveSourceIds: new Set(),
      appliedLiveSourceIds: new Set(),
    });
    vi.mocked(coordinateBuildReviewRubrics).mockReset();
    vi.mocked(coordinateBuildReviewRubrics).mockImplementation(async (input) => {
      const result = {
        kind: 'judged' as const,
        rubric: IMPLEMENTATION_QUALITY,
        lapId: input.lapId,
        snapshotDigest: input.inputs.sourceSnapshot.digest,
        contractVersion: 'v4' as const,
        findings,
        verdict: 'FAIL' as const,
      };
      await input.writeArtifact({
        rubric: IMPLEMENTATION_QUALITY,
        lapId: input.lapId,
        snapshotDigest: input.inputs.sourceSnapshot.digest,
        result,
        provenance: { kind: 'fresh' },
        reviewScope: input.reviewScopes?.[IMPLEMENTATION_QUALITY]!,
      });
      return {
        kind: 'ready',
        branches: [
          { kind: 'skipped', rubric: 'testQuality', reason: 'disabled' },
          { kind: 'skipped', rubric: 'security', reason: 'disabled' },
          { kind: 'dispatched', rubric: IMPLEMENTATION_QUALITY, result },
        ],
      } as never;
    });
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true });
  });

  async function seedState(contents: string): Promise<void> {
    await mkdir(join(projectDir, '.pipeline'), { recursive: true });
    await writeFile(join(projectDir, '.pipeline', 'engine-state.json'), contents);
  }

  async function run(
    headSha: string,
    config = configFor(),
    child?: ChildId,
  ): Promise<{ success: boolean; output: string }> {
    return (
      runner as never as {
        runRubricBuildReviewInner: (...args: unknown[]) => Promise<{ success: boolean; output: string }>;
      }
    ).runRubricBuildReviewInner(
      {
        sourceSnapshot: { digest: `sha256:${headSha}`, mergeBase: 'b'.repeat(40), headSha, diff: DIFF },
      },
      config,
      'M',
      'plan.md',
      undefined,
      undefined,
      child,
    );
  }

  async function engineState(): Promise<any> {
    return JSON.parse(await readFile(join(projectDir, '.pipeline', 'engine-state.json'), 'utf8'));
  }

  async function publishedAggregate(child?: ChildId): Promise<BuildReviewAggregate> {
    const path =
      child === undefined
        ? join(projectDir, '.pipeline', 'build-review.json')
        : join(projectDir, '.pipeline', 'children', String(child), 'build-review.json');
    return parseBuildReviewAggregate(JSON.parse(await readFile(path, 'utf8')))!;
  }

  it('keeps a critical finding blocking after the limit and reports its stamped limit on the aggregate and event', async () => {
    await seedState(
      JSON.stringify({ buildReviewBlockingLaps: { feature: { implementationQuality: ['lap-a', 'lap-b'] } } }),
    );
    const head = 'c'.repeat(40);

    await expect(run(head)).resolves.toMatchObject({ success: true });

    const limit = { rubric: IMPLEMENTATION_QUALITY, blockingLaps: 2, limit: 2, postLimitMinSeverity: 'critical' };
    expect(resolved.at(-1)?.blockingLapLimits).toEqual([limit]);
    expect((await publishedAggregate()).blockingLapLimits).toEqual([limit]);
    expect(verdicts.at(-1)).toMatchObject({
      effectiveVerdict: 'FAIL',
    });
    expect((await engineState()).buildReviewBlockingLaps.feature.implementationQuality).toEqual([
      'lap-a',
      'lap-b',
      `lap-${head}`,
    ]);
  });

  it('keeps a fresh critical blocking while exposing only its major sibling as a lap-limit advisory', async () => {
    findings = [FINDING, MAJOR_FINDING];
    await seedState(
      JSON.stringify({ buildReviewBlockingLaps: { feature: { implementationQuality: ['lap-a', 'lap-b'] } } }),
    );

    await expect(run('c'.repeat(40))).resolves.toMatchObject({ success: true });

    expect(resolved.at(-1)?.blockingLapLimits).toEqual([
      { rubric: IMPLEMENTATION_QUALITY, blockingLaps: 2, limit: 2, postLimitMinSeverity: 'critical' },
    ]);
    expect(verdicts.at(-1)).toMatchObject({
      effectiveVerdict: 'FAIL',
      blockingLapLimits: [{ rubric: IMPLEMENTATION_QUALITY, findingIds: [MAJOR_FINDING_ID] }],
    });
    expect(verdicts.at(-1)?.blockingLapLimits?.[0]?.findingIds).not.toContain(FINDING_ID);
  });

  it('stamps the configured post-limit severity and keeps its saved major floor when a later config becomes critical', async () => {
    findings = [MAJOR_FINDING];
    await seedState(
      JSON.stringify({ buildReviewBlockingLaps: { feature: { implementationQuality: ['lap-a', 'lap-b'] } } }),
    );
    const majorFloor = configFor({ post_limit_min_severity: 'major' });

    await expect(run('c'.repeat(40), majorFloor)).resolves.toMatchObject({ success: true });
    expect(resolved.at(-1)?.blockingLapLimits).toEqual([
      { rubric: IMPLEMENTATION_QUALITY, blockingLaps: 2, limit: 2, postLimitMinSeverity: 'major' },
    ]);
    expect(verdicts.at(-1)?.effectiveVerdict).toBe('FAIL');

    // A later critical override applies only to new laps. Reloading this
    // persisted major-floor lap must preserve the unresolved major finding.
    const laterCriticalFloor = configFor({ post_limit_min_severity: 'critical' });
    expect(laterCriticalFloor.rubrics.implementationQuality.post_limit_min_severity).toBe('critical');
    const reloaded = parseBuildReviewAggregate(
      JSON.parse(await readFile(join(projectDir, '.pipeline', 'build-review.json'), 'utf8')),
    )!;
    expect(reloaded.blockingLapLimits).toEqual([
      { rubric: IMPLEMENTATION_QUALITY, blockingLaps: 2, limit: 2, postLimitMinSeverity: 'major' },
    ]);
    expect(deriveEffectiveBuildReviewVerdict(reloaded)).toMatchObject({
      verdict: 'FAIL',
      unresolvedFindingIds: [MAJOR_FINDING_ID],
    });
  });

  it('passes a major alone at the default limit, excludes pre-limit and unlimited laps, preserves child counts, and projects only event limit fields', async () => {
    findings = [MAJOR_FINDING];
    await seedState(
      JSON.stringify({
        buildReviewBlockingLaps: {
          feature: { implementationQuality: ['lap-a', 'lap-b'] },
          'child-1': { implementationQuality: ['lap-c', 'lap-d'] },
        },
      }),
    );
    const head = 'c'.repeat(40);
    const childOne = parseChildId(1)!;
    const childTwo = parseChildId(2)!;
    const childThree = parseChildId(3)!;

    // A major is advisory once the default critical post-limit floor applies.
    await run(head);
    expect(verdicts.at(-1)?.effectiveVerdict).toBe('PASS');
    expect(verdicts.at(-1)?.blockingLapLimits).toEqual([
      { rubric: IMPLEMENTATION_QUALITY, blockingLaps: 2, limit: 2, findingIds: [MAJOR_FINDING_ID] },
    ]);
    expect(Object.keys(verdicts.at(-1)?.blockingLapLimits?.[0] ?? {}).sort()).toEqual([
      'blockingLaps',
      'findingIds',
      'limit',
      'rubric',
    ]);

    // A different child has no prior laps, so its first lap remains blocking
    // and cannot inherit either the feature or sibling child's count.
    await run('d'.repeat(40), configFor(), childTwo);
    expect(verdicts.at(-1)?.effectiveVerdict).toBe('FAIL');
    expect(verdicts.at(-1)).not.toHaveProperty('blockingLapLimits');
    expect(await publishedAggregate(childTwo)).not.toHaveProperty('blockingLapLimits');

    // An unlimited rubric does not stamp a limit even when another child is
    // already at the finite default limit.
    await run('e'.repeat(40), configFor({ max_blocking_laps: 0 }), childThree);
    expect(verdicts.at(-1)?.effectiveVerdict).toBe('FAIL');
    expect(verdicts.at(-1)).not.toHaveProperty('blockingLapLimits');
    expect(await publishedAggregate(childThree)).not.toHaveProperty('blockingLapLimits');

    // Each child retains its own lap history.
    await run('f'.repeat(40), configFor(), childOne);
    expect(verdicts.at(-1)?.effectiveVerdict).toBe('PASS');
    const state = await engineState();
    expect(state.buildReviewBlockingLaps.feature.implementationQuality).toEqual(['lap-a', 'lap-b']);
    expect(state.buildReviewBlockingLaps['child-1'].implementationQuality).toEqual(['lap-c', 'lap-d']);
    expect(state.buildReviewBlockingLaps['child-2'].implementationQuality).toEqual([`lap-${'d'.repeat(40)}`]);
    expect(state.buildReviewBlockingLaps['child-3'].implementationQuality).toEqual([`lap-${'e'.repeat(40)}`]);
  });

  it('scopes a stacked child lap to its own count', async () => {
    const childOne = parseChildId(1)!;
    const childTwo = parseChildId(2)!;
    await seedState(
      JSON.stringify({ buildReviewBlockingLaps: { 'child-1': { implementationQuality: ['lap-a', 'lap-b'] } } }),
    );

    await run('d'.repeat(40), configFor(), childTwo);
    expect(verdicts.at(-1)?.effectiveVerdict).toBe('FAIL');
    expect(await publishedAggregate(childTwo)).not.toHaveProperty('blockingLapLimits');
    expect((await engineState()).buildReviewBlockingLaps['child-2'].implementationQuality).toEqual([
      `lap-${'d'.repeat(40)}`,
    ]);
    expect((await engineState()).buildReviewBlockingLaps['child-1'].implementationQuality).toEqual(['lap-a', 'lap-b']);

    await run('e'.repeat(40), configFor(), childOne);
    expect(verdicts.at(-1)?.effectiveVerdict).toBe('FAIL');
  });

  it('never limits a lap by its own earlier record', async () => {
    const head = 'f'.repeat(40);
    const config = configFor({ max_blocking_laps: 1 });

    await run(head, config);
    await run(head, config);

    expect(verdicts.map((event) => event.effectiveVerdict)).toEqual(['FAIL', 'FAIL']);
    expect((await engineState()).buildReviewBlockingLaps.feature.implementationQuality).toEqual([`lap-${head}`]);
  });

  it('fails the step without demoting or overwriting when blocking-lap state is unreadable', async () => {
    await seedState('{not json');

    const result = await run('9'.repeat(40));

    expect(result.output).toContain('build_review blocking-lap persistence failed');
    expect(verdicts.at(-1)?.effectiveVerdict).toBe('FAIL');
    expect(await publishedAggregate()).not.toHaveProperty('blockingLapLimits');
    expect(await readFile(join(projectDir, '.pipeline', 'engine-state.json'), 'utf8')).toBe('{not json');
  });
});
