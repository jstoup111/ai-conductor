// Covers: task:1, task:2, task:3, task:10, task:16, task:19, task:27, task:rem-prd-audit-r16-1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  joinBuildReviewRubricOutcomes,
  parseBuildReviewAggregate,
  type BuildReviewAggregateInput,
} from '../../src/engine/build-review-aggregate.js';
import {
  parseBuildReviewLapId,
  type BuildReviewFinding,
  type BuildReviewRubricResult,
} from '../../src/engine/build-review-domain.js';
import {
  canonicalizeBuildReviewFindingIdentity,
  stampBuildReviewCustomJudgedResult,
} from '../../src/engine/build-review-finding-identity.js';
import { BuildReviewDispositionStore } from '../../src/engine/build-review-dispositions.js';
import {
  remediationCaseStorePath,
  RemediationCaseStore,
  type RemediationCaseStoreState,
} from '../../src/engine/remediation-case-store.js';
import { parseChildId, type ChildId } from '../../src/engine/child-context.js';
import { readKickbackLedger } from '../../src/engine/kickback-ledger.js';
import type { ConductStateLease } from '../../src/engine/conduct-state-lease.js';
import {
  dispatchBuildReviewAccept,
  dispatchBuildReviewFindings,
  dispatchBuildReviewRecordReducedCoverage,
  dispatchBuildReviewResolveCase,
} from '../../src/engine/build-review-cli.js';
import { detectBuildReviewRecordReducedCoverageCommand } from '../../src/cli.js';
import { resolveEffectiveBuildReviewVerdict } from '../../src/engine/build-review-effective.js';
import { renderExhaustedMechanicalBuildReviewHalt } from '../../src/engine/conductor.js';

vi.mock('../../src/engine/config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/engine/config.js')>()),
  loadConfig: vi.fn(async () => ({ ok: true as const, config: {}, warnings: [] })),
}));

const lapId = parseBuildReviewLapId('lap-current')!;
const finding = {
  concernKind: 'test-insensitive',
  summary: 'A changed test does not observe the behavior it should.',
  severity: 'minor',
  evidenceLocations: ['test/a.test.ts:1'],
  anchor: {
    rubric: 'testQuality' as const,
    locus: {
      path: 'test/a.test.ts',
      contentHash: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      display: 'fixture test',
    },
  },
} satisfies BuildReviewFinding;
const infrastructureAggregate = joinBuildReviewRubricOutcomes({
  lapId,
  snapshotDigest: 'sha256:snapshot',
  results: {
    testQuality: { kind: 'infrastructure-failure', rubric: 'testQuality', reason: 'provider-error', detail: 'offline' },
  },
});

const readOnlyReviewUnavailableAggregate = joinBuildReviewRubricOutcomes({
  lapId,
  snapshotDigest: 'sha256:read-only-review-unavailable',
  results: {
    testQuality: {
      kind: 'judged',
      rubric: 'testQuality',
      lapId,
      snapshotDigest: 'sha256:read-only-review-unavailable',
      contractVersion: 'v3',
      findings: [],
      verdict: 'PASS',
    },
  },
  customResults: {
    portablePolicy: {
      declaration: {
        version: 'v1',
        rubricId: 'portablePolicy',
        semanticSkill: 'portable-policy',
        question: 'Does this preserve the portable policy contract?',
        source: 'project',
        resources: ['criteria.md'],
      },
      result: {
        kind: 'infrastructure-failure',
        rubric: 'portablePolicy',
        reason: 'read-only-review-unavailable',
        detail: 'No installed provider can perform the required read-only review.',
      },
    },
  },
  currentCustomRubrics: ['portablePolicy'],
} satisfies BuildReviewAggregateInput);

const securityInfrastructureAggregate = joinBuildReviewRubricOutcomes({
  lapId,
  snapshotDigest: 'sha256:security',
  results: {
    testQuality: { kind: 'skipped', rubric: 'testQuality', reason: 'disabled' },
    security: {
      kind: 'infrastructure-failure',
      rubric: 'security',
      reason: 'provider-error',
      detail: 'security provider offline',
    },
  },
});

const aggregate = joinBuildReviewRubricOutcomes({
  lapId,
  snapshotDigest: 'sha256:snapshot',
  results: {
    testQuality: {
      kind: 'judged',
      rubric: 'testQuality',
      lapId,
      snapshotDigest: 'sha256:snapshot',
      contractVersion: 'v3',
      findings: [finding],
      verdict: 'FAIL',
    },
  },
});

const scopeIncompleteAggregate = joinBuildReviewRubricOutcomes({
  lapId,
  snapshotDigest: 'sha256:snapshot',
  results: {
    testQuality: {
      kind: 'judged',
      rubric: 'testQuality',
      lapId,
      snapshotDigest: 'sha256:snapshot',
      contractVersion: 'v3',
      findings: [],
      verdict: 'PASS',
      scopeResolutions: [
        {
          candidateId: 'candidate:setup',
          status: 'indeterminate',
          sourceRegion: {
            path: 'test/a.test.ts',
            startLine: 2,
            endLine: 3,
            contentHash: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            display: 'setup binding',
          },
          obligationReferences: ['story:S6.2'],
          missingEvidenceReason: 'the pinned binding is incomplete',
        },
      ],
    },
  },
});

const refutedCaseStore: RemediationCaseStoreState = {
  version: 'v1',
  feature: { version: 'v1', repository: '/main', feature: 'review-rubrics' },
  cases: [
    {
      id: 'case-refuted',
      domain: 'build_review',
      disposition: 'refute',
      priority: 'high',
      rationale: 'The cited assertion is contradicted by the current test.',
      confidence: 'high',
      resolution: 'resolved',
      sources: [{ sourceId: 'testQuality:sha256:refuted', outcome: 'refuted', recordedAt: '2026-09-11T12:00:00.000Z' }],
      effect: { kind: 'none' },
      refutation: {
        claim: 'The changed test does not observe the behavior.',
        assertions: [
          {
            assertion: 'The test omits the observable assertion.',
            verdict: 'refuted',
            evidence: [{ path: 'test/a.test.ts', excerpt: 'expect(result).toBe(true)' }],
          },
          {
            assertion: 'The assertion is reachable.',
            verdict: 'upheld',
            evidence: [{ path: 'src/a.ts', excerpt: 'return result;' }],
          },
        ],
      },
    },
  ],
};

function aggregateWithTestQuality(result: BuildReviewRubricResult) {
  return joinBuildReviewRubricOutcomes({
    lapId,
    snapshotDigest: 'sha256:snapshot',
    results: { ...infrastructureAggregate.results, testQuality: result },
  });
}

describe('build-review findings CLI', () => {
  let caseRead: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    caseRead = vi.spyOn(RemediationCaseStore.prototype, 'read').mockResolvedValue({
      ok: true,
      state: { ...refutedCaseStore, cases: [] },
    });
  });

  afterEach(() => {
    caseRead.mockRestore();
  });

  // Covers: S1.1, S1.2, S1.3, S1.4, S1.5
  it('reads only child 2 aggregate, case state, and ledger when scoped to child 2', async () => {
    const childLapId = parseBuildReviewLapId('lap-child-2')!;
    const childAggregate = joinBuildReviewRubricOutcomes({
      lapId: childLapId,
      snapshotDigest: 'sha256:child-2',
      results: {
        testQuality: {
          kind: 'judged',
          rubric: 'testQuality',
          lapId: childLapId,
          snapshotDigest: 'sha256:child-2',
          contractVersion: 'v3',
          findings: [finding],
          verdict: 'FAIL',
        },
      },
    });
    const rootFinding = {
      ...finding,
      summary: 'Root-only finding.',
      anchor: {
        rubric: 'testQuality' as const,
        locus: { ...finding.anchor.locus, path: 'test/root-only.test.ts' },
      },
    };
    const rootAggregate = joinBuildReviewRubricOutcomes({
      lapId: parseBuildReviewLapId('lap-root')!,
      snapshotDigest: 'sha256:root',
      results: {
        testQuality: {
          kind: 'judged',
          rubric: 'testQuality',
          lapId: parseBuildReviewLapId('lap-root')!,
          snapshotDigest: 'sha256:root',
          contractVersion: 'v3',
          findings: [rootFinding],
          verdict: 'FAIL',
        },
      },
    });
    const identity = canonicalizeBuildReviewFindingIdentity({
      ...finding,
      rubric: 'testQuality',
      contractVersion: 'v3',
    })!;
    const childCase = { ...refutedCaseStore.cases[0]!, id: 'C2' };
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-findings-child-'));
    const worktree = join(root, '.worktrees', 'review-rubrics');
    await mkdir(join(worktree, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(join(worktree, '.pipeline', 'children', '2', 'build-review.json'), JSON.stringify(childAggregate));
    await writeFile(join(worktree, '.pipeline', 'build-review.json'), JSON.stringify(rootAggregate));
    const accepted = {
      version: 'v1' as const,
      feature: { version: 'v1' as const, repository: root, feature: 'review-rubrics' },
      finding: identity,
      sourceLapId: childLapId,
      summary: finding.summary,
      rationale: 'Accepted child risk.',
      operator: 'operator',
      acceptedAt: '2026-10-28T12:00:00.000Z',
    };
    const trackedReadFile = vi.fn(async (path: string) => readFile(path, 'utf8'));
    const createCaseStore = vi.fn((_worktree: string, _feature: unknown, child?: ChildId) => ({
      read: async () => ({
        ok: true as const,
        state: { ...refutedCaseStore, cases: child === 2 ? [childCase] : [{ ...childCase, id: 'C0' }] },
      }),
    }));
    const readKickbackGateEntry = vi.fn(async (_worktree: string, _child?: ChildId) => ({
      mechanicalFaults: 1,
      lastMechanicalFault: {
        rubric: 'testQuality' as const,
        reason: 'malformed-artifact' as const,
        detail: 'child fault',
        lapId: 'lap-child-2',
      },
    }));
    const json = vi.fn();
    const human = vi.fn();
    const deps = {
      cwd: '/main',
      resolveMainRoot: async () => '/main',
      realpath: async (path: string) => path,
      readFile: trackedReadFile,
      createStore: () => ({ list: async () => ({ ok: true as const, records: [accepted] }), append: vi.fn() }),
      createCaseStore,
      readKickbackGateEntry,
    };

    try {
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', child: '2', format: 'json' },
          { ...deps, cwd: root, resolveMainRoot: async () => root, print: json },
        ),
      ).resolves.toBe(0);
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', child: '2', format: 'human' },
          { ...deps, cwd: root, resolveMainRoot: async () => root, print: human },
        ),
      ).resolves.toBe(0);

      expect({
        json: JSON.parse(json.mock.calls[0]![0] as string),
        human: human.mock.calls[0]![0],
        readChildAggregate: trackedReadFile.mock.calls.some(
          ([path]) => path === join(worktree, '.pipeline', 'children', '2', 'build-review.json'),
        ),
        readRootAggregate: trackedReadFile.mock.calls.some(
          ([path]) => path === join(worktree, '.pipeline', 'build-review.json'),
        ),
        childCaseOnly: createCaseStore.mock.calls.every(([, , child]) => child === 2),
        childLedgerOnly: readKickbackGateEntry.mock.calls.every(([, child]) => child === 2),
      }).toMatchObject({
        json: {
          lapId: 'lap-child-2',
          unresolvedFindingIds: [],
          acceptedFindingIds: [identity.id],
          acceptedDispositions: [{ findingId: identity.id }],
          lastMechanicalFault: { lapId: 'lap-child-2' },
        },
        human: expect.stringContaining('Autonomous case outcome: C2'),
        readChildAggregate: true,
        readRootAggregate: false,
        childCaseOnly: true,
        childLedgerOnly: true,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: task:2
  it('names a missing root aggregate and lists stacked children with aggregates', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-findings-stacked-missing-'));
    const worktree = join(root, '.worktrees', 'review-rubrics');
    const print = vi.fn();
    await mkdir(join(worktree, '.pipeline', 'children', '1'), { recursive: true });
    await mkdir(join(worktree, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(join(worktree, '.pipeline', 'children', '1', 'build-review.json'), JSON.stringify(aggregate));
    await writeFile(join(worktree, '.pipeline', 'children', '2', 'build-review.json'), JSON.stringify(aggregate));

    try {
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', format: 'human' },
          {
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path) => path,
            print,
          },
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        "build-review findings: .pipeline/build-review.json is missing for 'review-rubrics'. This feature is stacked; pass --child <k> (children with a build-review aggregate: 1, 2).",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: task:2
  it('names missing root and child aggregates without a stacked hint', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-findings-missing-'));
    const worktree = join(root, '.worktrees', 'review-rubrics');
    const rootPrint = vi.fn();
    const childPrint = vi.fn();
    await mkdir(worktree, { recursive: true });

    try {
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', format: 'human' },
          {
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path) => path,
            print: rootPrint,
          },
        ),
      ).resolves.toBe(1);
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', child: '3', format: 'human' },
          {
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path) => path,
            print: childPrint,
          },
        ),
      ).resolves.toBe(1);

      expect(rootPrint).toHaveBeenCalledWith(
        "build-review findings: .pipeline/build-review.json is missing for 'review-rubrics'.",
      );
      expect(childPrint).toHaveBeenCalledWith(
        "build-review findings: .pipeline/children/3/build-review.json is missing for 'review-rubrics'.",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: task:2
  it('names a malformed child aggregate', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-findings-malformed-'));
    const worktree = join(root, '.worktrees', 'review-rubrics');
    const print = vi.fn();
    await mkdir(join(worktree, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(join(worktree, '.pipeline', 'children', '2', 'build-review.json'), '{bad json');

    try {
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', child: '2', format: 'human' },
          {
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path) => path,
            print,
          },
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        "build-review findings: .pipeline/children/2/build-review.json is malformed for 'review-rubrics' (invalid JSON).",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: task:2
  it('names an unreadable child aggregate', async () => {
    const print = vi.fn();
    const unreadable = Object.assign(new Error('permission denied'), { code: 'EACCES' });

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', child: '2', format: 'human' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => {
            throw unreadable;
          },
          print,
        },
      ),
    ).resolves.toBe(1);

    expect(print).toHaveBeenCalledWith(
      "build-review findings: .pipeline/children/2/build-review.json could not be read for 'review-rubrics' (EACCES).",
    );
  });

  // Covers: task:2
  it.each(['0', 'x'])('refuses invalid child id %j before reading an aggregate', async (child) => {
    const readFile = vi.fn(async () => JSON.stringify(aggregate));
    const print = vi.fn();

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', child, format: 'human' },
        {
          readFile,
          print,
        },
      ),
    ).resolves.toBe(1);

    expect(print).toHaveBeenCalledWith(`build-review findings: invalid child id '${child}'.`);
    expect(readFile).not.toHaveBeenCalled();
  });

  // Covers: task:3
  it('names an unreadable disposition store', async () => {
    const print = vi.fn();
    const store = {
      list: async () => ({ ok: false as const, kind: 'unreadable' as const, message: 'store is corrupt' }),
      append: vi.fn(),
    };

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', child: '2', format: 'human' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => store,
          print,
        },
      ),
    ).resolves.toBe(1);

    expect(print).toHaveBeenCalledWith(
      "build-review findings: .pipeline/build-review-dispositions.json is unreadable for 'review-rubrics' (store is corrupt).",
    );
  });

  // Covers: task:3
  it('names an unreadable child build-review ledger gate', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-findings-unreadable-ledger-'));
    const worktree = join(root, '.worktrees', 'review-rubrics');
    const print = vi.fn();
    await mkdir(join(worktree, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(join(worktree, '.pipeline', 'children', '2', 'build-review.json'), JSON.stringify(aggregate));
    await writeFile(
      join(worktree, '.pipeline', 'children', '2', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: { build_review: { laps: 'unreadable' } },
      }),
    );

    try {
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', child: '2', format: 'human' },
          {
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path) => path,
            print,
          },
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        "build-review findings: .pipeline/children/2/kickback-ledger.json gate 'build_review' is unreadable for 'review-rubrics'.",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: task:3
  it('includes an unavailable configuration error in the fallback refusal', async () => {
    const print = vi.fn();
    const store = { list: async () => ({ ok: true as const, records: [] }), append: vi.fn() };

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', child: '2', format: 'human' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => store,
          loadConfig: async () => ({ ok: false as const, error: { message: 'config is broken' } as never }),
          print,
        },
      ),
    ).resolves.toBe(1);

    expect(print).toHaveBeenCalledWith(
      "build-review findings: current feature state is invalid or unavailable for 'review-rubrics' (config is broken).",
    );
  });

  // Covers: task:19
  it('reports an out-of-delta finding from the shared resolver using the persisted lap scope', async () => {
    const raw = aggregateWithTestQuality({
      kind: 'judged',
      rubric: 'testQuality',
      lapId,
      snapshotDigest: 'sha256:snapshot',
      contractVersion: 'v3',
      findings: [finding],
      verdict: 'FAIL',
    });
    const identity = canonicalizeBuildReviewFindingIdentity({
      ...finding,
      rubric: 'testQuality',
      contractVersion: 'v3',
    })!;
    const reviewScope = {
      mode: 'delta',
      reason: 'delta',
      sequence: 2,
      unreadableLapIds: [],
      mergeBase: 'base',
      headSha: 'head',
      policyIdentity: 'policy',
      reviewedHunks: [{ path: 'test/a.test.ts', contentHash: finding.anchor.locus.contentHash }],
      deltaHunks: [
        {
          path: 'test/a.test.ts',
          contentHash: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        },
      ],
      outOfDeltaSourceIds: [],
    } as const;
    const print = vi.fn();
    const changedFileCalls: unknown[] = [];

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path: string) => path,
          readFile: async (path) =>
            path.endsWith('/testQuality.json')
              ? JSON.stringify({
                  version: 2,
                  rubric: 'testQuality',
                  lapId,
                  snapshotDigest: 'sha256:snapshot',
                  result: raw.results.testQuality,
                  provenance: { kind: 'fresh' },
                  reviewScope,
                })
              : JSON.stringify(raw),
          readCurrentLapChangedFiles: async (input) => {
            changedFileCalls.push(input);
            return [
              {
                path: 'test/a.test.ts',
                changeKind: 'modified',
                hunks: [
                  { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, contentHash: finding.anchor.locus.contentHash },
                  {
                    oldStart: 10,
                    oldCount: 1,
                    newStart: 10,
                    newCount: 1,
                    contentHash: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
                  },
                ],
              },
            ];
          },
          createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
          createCaseStore: () => ({
            read: async () => ({ ok: true as const, state: { ...refutedCaseStore, cases: [] } }),
          }),
          readMechanicalFaults: async () => 0,
          print,
        },
      ),
    ).resolves.toBe(0);

    expect(JSON.parse(print.mock.calls[0]![0])).toMatchObject({
      verdict: 'PASS',
      unresolvedFindingIds: [],
      outOfDeltaFindingIds: [identity.id],
    });
    expect(changedFileCalls).toEqual([
      { projectRoot: '/main/.worktrees/review-rubrics', mergeBase: 'base', headSha: 'head' },
    ]);
  });

  // Covers: task:12
  it('renders refuted autonomous cases separately from operator dispositions in human and JSON output', async () => {
    const identity = canonicalizeBuildReviewFindingIdentity({
      ...finding,
      rubric: 'testQuality',
      contractVersion: 'v3',
    })!;
    const dispositionStore = {
      list: async () => ({
        ok: true as const,
        records: [
          {
            version: 'v1' as const,
            feature: { version: 'v1' as const, repository: '/main', feature: 'review-rubrics' },
            finding: identity,
            sourceLapId: lapId,
            summary: 'accepted',
            rationale: 'operator risk',
            operator: 'operator',
            acceptedAt: '2026-09-11T12:00:00.000Z',
          },
        ],
      }),
      append: vi.fn(),
    };
    const caseStore = { read: async () => ({ ok: true as const, state: refutedCaseStore }) };
    const deps = {
      cwd: '/main',
      resolveMainRoot: async () => '/main',
      realpath: async (path: string) => path,
      readFile: async () => JSON.stringify(aggregate),
      createStore: () => dispositionStore,
      createCaseStore: () => caseStore,
      readMechanicalFaults: async () => 0,
    };
    const human = vi.fn();
    const json = vi.fn();

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        { ...deps, print: human },
      ),
    ).resolves.toBe(0);
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        { ...deps, print: json },
      ),
    ).resolves.toBe(0);

    expect(human).toHaveBeenCalledWith(
      expect.stringMatching(
        /Operator dispositions:[\s\S]*operator risk[\s\S]*Autonomous case outcomes:[\s\S]*case-refuted[\s\S]*disposition: refute[\s\S]*resolution: resolved[\s\S]*testQuality:sha256:refuted[\s\S]*effect: none[\s\S]*The changed test does not observe the behavior\.[\s\S]*The test omits the observable assertion\. \(refuted\)[\s\S]*The assertion is reachable\. \(upheld\)[\s\S]*The cited assertion is contradicted by the current test\./,
      ),
    );
    expect(JSON.parse(json.mock.calls[0]![0])).toMatchObject({
      cases: [
        {
          id: 'case-refuted',
          disposition: 'refute',
          resolution: 'resolved',
          sources: [{ sourceId: 'testQuality:sha256:refuted' }],
          effect: { kind: 'none' },
          refutation: {
            claim: 'The changed test does not observe the behavior.',
            assertions: [
              { assertion: 'The test omits the observable assertion.', verdict: 'refuted' },
              { assertion: 'The assertion is reachable.', verdict: 'upheld' },
            ],
          },
          rationale: 'The cited assertion is contradicted by the current test.',
        },
      ],
      acceptedDispositions: [
        expect.objectContaining({ disposition: expect.objectContaining({ rationale: 'operator risk' }) }),
      ],
    });
  });

  // Covers: task:10
  it('renders recurrence lineage and distinct-case declarations without changing unrelated case rows', async () => {
    const recurring = {
      ...refutedCaseStore.cases[0]!,
      id: 'N',
      disposition: 'act' as const,
      resolution: 'open' as const,
      rationale: 'This recurrence needs another repair attempt.',
      sources: [
        { sourceId: 'testQuality:sha256:recurring', outcome: 'acted' as const, recordedAt: '2026-10-23T10:00:00.000Z' },
      ],
      effect: { id: 'effect-N', kind: 'action' as const, status: 'applied' as const, workOrderId: 'work-order-N' },
      recurrenceOf: ['R'],
      distinctFrom: [{ caseId: 'R', reason: 'The changed anchor is separate.' }],
    };
    const root = {
      ...refutedCaseStore.cases[0]!,
      id: 'R',
      disposition: 'act' as const,
      resolution: 'resolved' as const,
      sources: [
        { sourceId: 'testQuality:sha256:root', outcome: 'acted' as const, recordedAt: '2026-10-22T10:00:00.000Z' },
      ],
      effect: { id: 'effect-R', kind: 'action' as const, status: 'applied' as const, workOrderId: 'work-order-R' },
    };
    const unrelated = { ...refutedCaseStore.cases[0]!, id: 'U', rationale: 'No lineage relationship exists.' };
    const print = vi.fn();

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path: string) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
          createCaseStore: () => ({
            read: async () => ({
              ok: true as const,
              state: { ...refutedCaseStore, cases: [recurring, root, unrelated] },
            }),
          }),
          readMechanicalFaults: async () => 0,
          print,
        },
      ),
    ).resolves.toBe(0);

    expect(
      (print.mock.calls[0]![0] as string)
        .split('\n')
        .filter(
          (line) =>
            line.startsWith('Autonomous case outcome:') ||
            line.startsWith('distinct from ') ||
            line.startsWith('recurs from ') ||
            line.startsWith('declared distinct by '),
        ),
    ).toEqual([
      'Autonomous case outcome: N; disposition: act; resolution: open; source ids: testQuality:sha256:recurring; effect: action/applied; claim: The changed test does not observe the behavior.; assertions: The test omits the observable assertion. (refuted); The assertion is reachable. (upheld); rationale: This recurrence needs another repair attempt.',
      'distinct from R: The changed anchor is separate.',
      'recurs from R; 2 of 3 applied attempts',
      'Autonomous case outcome: R; disposition: act; resolution: resolved; source ids: testQuality:sha256:root; effect: action/applied; claim: The changed test does not observe the behavior.; assertions: The test omits the observable assertion. (refuted); The assertion is reachable. (upheld); rationale: The cited assertion is contradicted by the current test.',
      'declared distinct by N: The changed anchor is separate.',
      'Autonomous case outcome: U; disposition: refute; resolution: resolved; source ids: testQuality:sha256:refuted; effect: none; claim: The changed test does not observe the behavior.; assertions: The test omits the observable assertion. (refuted); The assertion is reachable. (upheld); rationale: No lineage relationship exists.',
    ]);
  });

  // Covers: task:23
  it('renders pending case-store outbox entries from a v4 store alongside child-scoped case state', async () => {
    const originOne = canonicalizeBuildReviewFindingIdentity({
      ...finding,
      rubric: 'testQuality',
      contractVersion: 'v3',
    })!;
    const originTwo = canonicalizeBuildReviewFindingIdentity({
      ...finding,
      rubric: 'testQuality',
      contractVersion: 'v3',
      anchor: {
        rubric: 'testQuality',
        locus: {
          ...finding.anchor.locus,
          path: 'test/b.test.ts',
          contentHash: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        },
      },
    })!;
    const carried = originOne;
    const origins = [
      { sourceId: `testQuality:${originOne.id}`, lapId: 'lap-origin-one' },
      { sourceId: `testQuality:${originTwo.id}`, lapId: 'lap-origin-two' },
    ];
    const childState: RemediationCaseStoreState = {
      version: 'v4',
      feature: { version: 'v1', repository: '/main', feature: 'review-rubrics' },
      prdWideningCases: [],
      asBuiltCases: [],
      suppressions: [],
      cases: [
        {
          ...refutedCaseStore.cases[0]!,
          id: 'case-carried',
          disposition: 'reject',
          rationale: 'Already accepted risk.',
          sources: [
            { sourceId: `testQuality:${carried.id}`, outcome: 'carried', recordedAt: '2026-10-22T10:00:00.000Z' },
          ],
          operatorAcceptance: { origins },
        },
        {
          ...refutedCaseStore.cases[0]!,
          id: 'case-operator-resolved',
          disposition: 'act',
          rationale: 'Original autonomous case.',
          sources: [
            { sourceId: `testQuality:${originOne.id}`, outcome: 'acted', recordedAt: '2026-10-22T10:00:00.000Z' },
          ],
          effect: {
            id: 'effect-operator-resolved',
            kind: 'action',
            status: 'failed',
            diagnostic: 'Resolved by operator.',
          },
          operatorResolution: {
            operator: 'release-operator',
            rationale: 'The remaining risk is accepted.',
            resolvedAt: '2026-10-22T11:00:00.000Z',
          },
        },
      ],
      outbox: [
        {
          eventId: 'pending-operator-resolution',
          occurredAt: '2026-10-22T11:00:00.000Z',
          event: {
            type: 'remediation_case_operator_resolved',
            eventId: 'pending-operator-resolution',
            feature: 'review-rubrics',
            caseId: 'case-operator-resolved',
            sourceIds: [`testQuality:${originOne.id}`],
          },
        },
      ],
    };
    const records = [
      {
        version: 'v1' as const,
        feature: childState.feature,
        finding: originOne,
        sourceLapId: parseBuildReviewLapId('lap-origin-one')!,
        summary: 'origin one',
        rationale: 'First accepted risk.',
        operator: 'first-operator',
        acceptedAt: '2026-10-20T10:00:00.000Z',
      },
      {
        version: 'v1' as const,
        feature: childState.feature,
        finding: originTwo,
        sourceLapId: parseBuildReviewLapId('lap-origin-two')!,
        summary: 'origin two',
        rationale: 'Second accepted risk.',
        operator: 'second-operator',
        acceptedAt: '2026-10-21T10:00:00.000Z',
      },
    ];
    const createCaseStore = vi.fn((_worktree: string, _feature: unknown, child?: number) => {
      expect(child).toBe(1);
      return { read: async () => ({ ok: true as const, state: childState }) };
    });
    const human = vi.fn();
    const json = vi.fn();
    const deps = {
      cwd: '/main',
      resolveMainRoot: async () => '/main',
      realpath: async (path: string) => path,
      readFile: async () => JSON.stringify(aggregate),
      createStore: () => ({ list: async () => ({ ok: true as const, records }), append: vi.fn() }),
      createCaseStore,
      readMechanicalFaults: async () => 0,
    };

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', child: '1', format: 'human' },
        { ...deps, print: human },
      ),
    ).resolves.toBe(0);
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', child: '1', format: 'json' },
        { ...deps, print: json },
      ),
    ).resolves.toBe(0);

    const humanOutput = human.mock.calls[0]![0] as string;
    expect(humanOutput).toContain(
      `Carried source: testQuality:${carried.id}; case: case-carried; origin source ids: testQuality:${originOne.id}, testQuality:${originTwo.id}; origin laps: lap-origin-one, lap-origin-two; origin dispositions: first-operator (First accepted risk.), second-operator (Second accepted risk.)`,
    );
    expect(humanOutput).toContain(
      `Operator-resolved case: case-operator-resolved; source ids: testQuality:${originOne.id}; operator: release-operator; rationale: The remaining risk is accepted.; resolved at: 2026-10-22T11:00:00.000Z`,
    );
    expect(humanOutput).toContain('Pending case-store outbox entry: pending-operator-resolution');
    expect(JSON.parse(json.mock.calls[0]![0] as string)).toMatchObject({
      carriedSources: [
        {
          sourceId: `testQuality:${carried.id}`,
          caseId: 'case-carried',
          originSourceIds: origins.map((origin) => origin.sourceId),
          originLapIds: origins.map((origin) => origin.lapId),
          originDispositions: [
            {
              sourceId: `testQuality:${originOne.id}`,
              lapId: 'lap-origin-one',
              operator: 'first-operator',
              rationale: 'First accepted risk.',
            },
            {
              sourceId: `testQuality:${originTwo.id}`,
              lapId: 'lap-origin-two',
              operator: 'second-operator',
              rationale: 'Second accepted risk.',
            },
          ],
        },
      ],
      operatorResolvedCases: [
        {
          caseId: 'case-operator-resolved',
          sourceIds: [`testQuality:${originOne.id}`],
          operator: 'release-operator',
          rationale: 'The remaining risk is accepted.',
          resolvedAt: '2026-10-22T11:00:00.000Z',
        },
      ],
      pendingOutbox: [
        { eventId: 'pending-operator-resolution', event: { type: 'remediation_case_operator_resolved' } },
      ],
    });
    expect(createCaseStore).toHaveBeenCalledWith('/main/.worktrees/review-rubrics', childState.feature, 1);
  });

  // Covers: task:23
  it('omits carried and operator-resolved rows when the selected store has neither', async () => {
    const print = vi.fn();
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
          createCaseStore: () => ({
            read: async () => ({ ok: true as const, state: { ...refutedCaseStore, cases: [] } }),
          }),
          readMechanicalFaults: async () => 0,
          print,
        },
      ),
    ).resolves.toBe(0);
    const output = JSON.parse(print.mock.calls[0]![0] as string);
    expect(output).not.toHaveProperty('carriedSources');
    expect(output).not.toHaveProperty('operatorResolvedCases');
    expect(output).not.toHaveProperty('pendingOutbox');
  });

  it('passes the coordinator-equivalent unsettled set for resolved R and open N on S to the CLI verdict', async () => {
    const identity = canonicalizeBuildReviewFindingIdentity({
      ...finding,
      rubric: 'testQuality',
      contractVersion: 'v3',
    })!;
    const sourceId = `testQuality:${identity.id}`;
    const resolved = {
      ...refutedCaseStore.cases[0],
      sources: [{ sourceId, outcome: 'refuted' as const, recordedAt: '2026-10-19T12:00:00.000Z' }],
    };
    const open = {
      ...resolved,
      id: 'case-open',
      disposition: 'act' as const,
      resolution: 'open' as const,
      sources: [{ sourceId, outcome: 'acted' as const, recordedAt: '2026-10-20T12:00:00.000Z' }],
      effect: { id: 'case-open-effect', kind: 'action' as const, status: 'reserved' as const },
    };
    caseRead.mockResolvedValue({ ok: true, state: { ...refutedCaseStore, cases: [resolved, open] } });
    const print = vi.fn();

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path: string) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
          readMechanicalFaults: async () => 0,
          print,
        },
      ),
    ).resolves.toBe(0);

    expect(JSON.parse(print.mock.calls[0]![0])).toMatchObject({ verdict: 'FAIL', unresolvedFindingIds: [identity.id] });
  });

  // Covers: task:12
  it.each([
    ['malformed-state', 'malformed-state'],
    ['unknown-version', 'unknown-version'],
  ])('refuses a %s remediation case store instead of omitting autonomous cases', async (_name, reason) => {
    const print = vi.fn();
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
          createCaseStore: (_worktree, _feature) => ({
            read: async () => ({ ok: false as const, reason: reason as 'malformed-state' | 'unknown-version' }),
          }),
          print,
        },
      ),
    ).resolves.toBe(1);
    expect(print).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`remediation case store.*${reason}`, 'i')));
  });

  // Covers: task:12
  it('reports no autonomous cases when the remediation case store is absent', async () => {
    const print = vi.fn();
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
          createCaseStore: () => ({
            read: async () => ({ ok: true as const, state: { ...refutedCaseStore, cases: [] } }),
          }),
          print,
        },
      ),
    ).resolves.toBe(0);
    expect(print).toHaveBeenCalledWith(expect.stringContaining('Autonomous case outcomes: none'));
  });

  it('records reduced coverage for an interactive resolved local operator using the engine-derived cause', async () => {
    const appendReducedCoverageIfCurrent = vi.fn(async (input, validate) => {
      expect(await validate([])).toBe(true);
      return {
        ok: true as const,
        record: {
          kind: 'reduced-coverage' as const,
          version: 'v1' as const,
          feature: input.feature,
          identity: { rubric: input.rubric, reason: input.reason },
          rationale: input.rationale,
          operator: input.operator,
          acceptedAt: '2026-08-19T12:00:00.000Z',
        },
      };
    });
    const store = { appendReducedCoverageIfCurrent };

    await expect(
      dispatchBuildReviewRecordReducedCoverage(
        {
          kind: 'record-reduced-coverage',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          rubric: 'testQuality',
          rationale: 'Provider is unavailable.',
        },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(infrastructureAggregate),
          readMechanicalFaults: async () => 3,
          createStore: () => store,
          print: vi.fn(),
          appendEvent: vi.fn(),
        },
      ),
    ).resolves.toBe(0);

    expect(appendReducedCoverageIfCurrent).toHaveBeenCalledWith(
      {
        feature: { version: 'v1', repository: '/main', feature: 'review-rubrics' },
        rubric: 'testQuality',
        reason: 'provider-error',
        rationale: 'Provider is unavailable.',
        operator: 'local-operator',
      },
      expect.any(Function),
    );
  });

  // Covers: task:15
  it('records reduced coverage for read-only-review-unavailable before the mechanical-fault ceiling', async () => {
    const appendReducedCoverageIfCurrent = vi.fn(async (input, validate) => {
      expect(await validate([])).toBe(true);
      return {
        ok: true as const,
        record: {
          kind: 'reduced-coverage' as const,
          version: 'v1' as const,
          feature: input.feature,
          identity: { rubric: input.rubric, reason: input.reason },
          rationale: input.rationale,
          operator: input.operator,
          acceptedAt: '2026-09-25T00:00:00.000Z',
        },
      };
    });

    await expect(
      dispatchBuildReviewRecordReducedCoverage(
        {
          kind: 'record-reduced-coverage',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          rubric: 'portablePolicy',
          rationale: 'No provider can enforce the required boundary.',
        },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(readOnlyReviewUnavailableAggregate),
          readMechanicalFaults: async () => 2,
          createStore: () => ({ appendReducedCoverageIfCurrent }),
          print: vi.fn(),
          appendEvent: vi.fn(),
        },
      ),
    ).resolves.toBe(0);

    expect(appendReducedCoverageIfCurrent).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'read-only-review-unavailable',
        operator: 'local-operator',
      }),
      expect.any(Function),
    );
  });

  it('accepts the terminal security recovery command and writes its reduced-coverage record', async () => {
    const appendReducedCoverageIfCurrent = vi.fn(async (input, validate) => {
      expect(await validate([])).toBe(true);
      return {
        ok: true as const,
        record: {
          kind: 'reduced-coverage' as const,
          version: 'v1' as const,
          feature: input.feature,
          identity: { rubric: input.rubric, reason: input.reason },
          rationale: input.rationale,
          operator: input.operator,
          acceptedAt: '2026-09-16T00:00:00.000Z',
        },
      };
    });
    const print = vi.fn();
    const renderedRecovery = renderExhaustedMechanicalBuildReviewHalt(
      { mechanicalFaults: 3 },
      securityInfrastructureAggregate,
    );

    expect(renderedRecovery).toContain(
      'ai-conductor build-review record-reduced-coverage --feature <feature-slug> --lap lap-current --rubric security --rationale "<rationale>".',
    );

    await expect(
      dispatchBuildReviewRecordReducedCoverage(
        {
          kind: 'record-reduced-coverage',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          rubric: 'security',
          rationale: 'Security provider is unavailable.',
        },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(securityInfrastructureAggregate),
          readMechanicalFaults: async () => 3,
          createStore: () => ({ appendReducedCoverageIfCurrent }),
          print,
          appendEvent: vi.fn(),
        },
      ),
    ).resolves.toBe(0);

    expect(appendReducedCoverageIfCurrent).toHaveBeenCalledWith(
      expect.objectContaining({
        rubric: 'security',
        reason: 'provider-error',
        operator: 'local-operator',
      }),
      expect.any(Function),
    );
    expect(print).toHaveBeenCalledWith('build-review record-reduced-coverage: recorded security for lap lap-current.');
  });

  it('records exhausted current scope-incomplete coverage through the existing leased action', async () => {
    const appendReducedCoverageIfCurrent = vi.fn(async (input, validate) => {
      expect(await validate([])).toBe(true);
      return {
        ok: true as const,
        record: {
          kind: 'reduced-coverage' as const,
          version: 'v1' as const,
          feature: input.feature,
          identity: { rubric: input.rubric, reason: input.reason },
          rationale: input.rationale,
          operator: input.operator,
          acceptedAt: '2026-09-06T00:00:00.000Z',
        },
      };
    });
    const print = vi.fn();
    const appendEvent = vi.fn();

    await expect(
      dispatchBuildReviewRecordReducedCoverage(
        {
          kind: 'record-reduced-coverage',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          rubric: 'testQuality',
          rationale: 'The pinned association cannot be recovered.',
        },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(scopeIncompleteAggregate),
          readMechanicalFaults: async () => 3,
          createStore: () => ({ appendReducedCoverageIfCurrent }),
          print,
          appendEvent,
        },
      ),
    ).resolves.toBe(0);

    expect(appendReducedCoverageIfCurrent).toHaveBeenCalledWith(
      expect.objectContaining({
        rubric: 'testQuality',
        reason: 'scope-incomplete',
        operator: 'local-operator',
      }),
      expect.any(Function),
    );
    expect(appendEvent).toHaveBeenCalledWith(
      '/main/.worktrees/review-rubrics',
      expect.objectContaining({
        type: 'build_review_reduced_coverage_accepted',
        rubric: 'testQuality',
        reason: 'scope-incomplete',
        operator: 'local-operator',
      }),
    );
    expect(print).toHaveBeenCalledWith(
      'build-review record-reduced-coverage: recorded testQuality for lap lap-current.',
    );
  });

  it('reports the committed decision when acceptance telemetry throws', async () => {
    // A recorded finding disposition is durable once
    // appendReducedCoverageIfCurrent commits. An event-writer throw used to
    // fall into the outer refusal path, so the operator saw a failure for a
    // recovery that had actually succeeded — and the retry they were told to
    // make then refused as a duplicate, leaving the command unusable.
    const appendReducedCoverageIfCurrent = vi.fn(async (_input: never, validate: never) => {
      await (validate as unknown as (r: unknown[]) => Promise<boolean>)([]);
      return {
        ok: true as const,
        record: {
          kind: 'reduced-coverage' as const,
          version: 'v1' as const,
          feature: { version: 'v1' as const, repository: '/main', feature: 'review-rubrics' },
          identity: { rubric: 'testQuality' as const, reason: 'provider-error' as const },
          rationale: 'risk',
          operator: 'local-operator',
          acceptedAt: '2026-08-19T12:00:00.000Z',
        },
      };
    });
    const print = vi.fn();

    await expect(
      dispatchBuildReviewRecordReducedCoverage(
        {
          kind: 'record-reduced-coverage',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          rubric: 'testQuality',
          rationale: 'risk',
        },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(infrastructureAggregate),
          readMechanicalFaults: async () => 3,
          createStore: () => ({ appendReducedCoverageIfCurrent }),
          print,
          appendEvent: () => {
            throw new Error('closeout event sink unavailable');
          },
        },
      ),
    ).resolves.toBe(0);

    expect(appendReducedCoverageIfCurrent).toHaveBeenCalledTimes(1);
    expect(print).toHaveBeenCalledWith(expect.stringContaining('recorded testQuality for lap lap-current'));
  });

  it.each([
    [
      'judged rubric',
      aggregateWithTestQuality({
        kind: 'judged',
        rubric: 'testQuality',
        lapId,
        snapshotDigest: 'sha256:snapshot',
        contractVersion: 'v3',
        findings: [],
        verdict: 'PASS',
      }),
      3,
      [],
      'infrastructure failure',
      false,
    ],
    [
      'skipped rubric',
      aggregateWithTestQuality({ kind: 'skipped', rubric: 'testQuality', reason: 'disabled' }),
      3,
      [],
      'infrastructure failure',
      false,
    ],
    ['remaining allowance', infrastructureAggregate, 2, [], 'allowance', true],
    [
      'duplicate decision',
      infrastructureAggregate,
      3,
      [
        {
          kind: 'reduced-coverage' as const,
          version: 'v1' as const,
          feature: { version: 'v1' as const, repository: '/main', feature: 'review-rubrics' },
          identity: { rubric: 'testQuality' as const, reason: 'provider-error' as const },
          rationale: 'already accepted',
          operator: 'james',
          acceptedAt: '2026-08-19T12:00:00.000Z',
        },
      ],
      'already recorded',
      true,
    ],
    [
      'corrected scope',
      aggregateWithTestQuality({
        kind: 'judged',
        rubric: 'testQuality',
        lapId,
        snapshotDigest: 'sha256:snapshot',
        contractVersion: 'v3',
        findings: [],
        verdict: 'PASS',
        scopeResolutions: [
          {
            candidateId: 'candidate:setup',
            status: 'resolved',
            sourceRegion: {
              path: 'test/a.test.ts',
              startLine: 2,
              endLine: 3,
              contentHash: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              display: 'setup binding',
            },
            obligationReferences: ['story:S6.2'],
            associationReason: 'Corrected pinned binding proves this candidate.',
          },
        ],
      }),
      3,
      [],
      'current.*fault',
      false,
    ],
  ])(
    'refuses %s without storing a reduced-coverage decision',
    async (_caseName, currentAggregate, mechanicalFaults, records, reason, entersLease) => {
      const persisted = [...records];
      const appendReducedCoverageIfCurrent = vi.fn(async (_input, validate) => {
        expect(await validate(records)).toBe(false);
        return { ok: false as const, kind: 'invalid' as const, message: 'not eligible' };
      });
      const print = vi.fn();
      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          {
            kind: 'record-reduced-coverage',
            feature: 'review-rubrics',
            lapId: 'lap-current',
            rubric: 'testQuality',
            rationale: 'risk',
          },
          {
            cwd: '/main',
            isInteractive: true,
            resolveOperator: () => 'local-operator',
            resolveMainRoot: async () => '/main',
            realpath: async (path) => path,
            readFile: async () => JSON.stringify(currentAggregate),
            readMechanicalFaults: async () => mechanicalFaults,
            createStore: () => ({ appendReducedCoverageIfCurrent }),
            print,
          },
        ),
      ).resolves.toBe(1);
      expect(print).toHaveBeenCalledWith(expect.stringMatching(new RegExp(reason, 'i')));
      expect(persisted).toEqual(records);
      if (entersLease) expect(appendReducedCoverageIfCurrent).toHaveBeenCalledOnce();
      else expect(appendReducedCoverageIfCurrent).not.toHaveBeenCalled();
    },
  );

  it('refuses an unknown rubric before store access and a replaced review lap inside the lease', async () => {
    const unknownStore = vi.fn();
    const unknownPrint = vi.fn();
    await expect(
      dispatchBuildReviewRecordReducedCoverage(
        {
          kind: 'record-reduced-coverage',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          rubric: 'unknown',
          rationale: 'risk',
        },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(infrastructureAggregate),
          createStore: unknownStore,
          print: unknownPrint,
        },
      ),
    ).resolves.toBe(1);
    expect(unknownStore).not.toHaveBeenCalled();
    expect(unknownPrint).toHaveBeenCalledWith(expect.stringMatching(/not a known rubric/i));

    const nextLap = joinBuildReviewRubricOutcomes({
      lapId: parseBuildReviewLapId('lap-next')!,
      snapshotDigest: 'sha256:next',
      results: {
        testQuality: {
          kind: 'infrastructure-failure',
          rubric: 'testQuality',
          reason: 'provider-error',
          detail: 'offline',
        },
      },
    });
    let reads = 0;
    const appendReducedCoverageIfCurrent = vi.fn(async (_input, validate) => {
      expect(await validate([])).toBe(false);
      return { ok: false as const, kind: 'invalid' as const, message: 'current reduced-coverage state is invalid' };
    });
    const stalePrint = vi.fn();
    await expect(
      dispatchBuildReviewRecordReducedCoverage(
        {
          kind: 'record-reduced-coverage',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          rubric: 'testQuality',
          rationale: 'risk',
        },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(++reads === 1 ? infrastructureAggregate : nextLap),
          readMechanicalFaults: async () => 3,
          createStore: () => ({ appendReducedCoverageIfCurrent }),
          print: stalePrint,
        },
      ),
    ).resolves.toBe(1);
    expect(stalePrint).toHaveBeenCalledWith(expect.stringMatching(/review lap changed/i));
  });

  it('refuses non-interactive and unresolvable operators before aggregate or store access', async () => {
    const readFile = vi.fn(async () => JSON.stringify(aggregate));
    const createStore = vi.fn();
    const appendEvent = vi.fn();
    for (const deps of [
      { isInteractive: false, resolveOperator: () => 'local-operator' },
      { isInteractive: true, resolveOperator: () => undefined },
    ]) {
      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          {
            kind: 'record-reduced-coverage',
            feature: 'review-rubrics',
            lapId: 'lap-current',
            rubric: 'testQuality',
            rationale: 'risk',
          },
          {
            cwd: '/main',
            resolveMainRoot: async () => '/main',
            realpath: async (path) => path,
            readFile,
            createStore,
            appendEvent,
            print: vi.fn(),
            ...deps,
          },
        ),
      ).resolves.toBe(1);
    }

    expect(readFile).not.toHaveBeenCalled();
    expect(createStore).not.toHaveBeenCalled();
    expect(appendEvent).toHaveBeenCalledTimes(2);
    expect(appendEvent).toHaveBeenCalledWith(
      '/main/.worktrees/review-rubrics',
      expect.objectContaining({
        type: 'build_review_disposition_refused',
        reason: 'non-interactive-or-unidentified-operator',
      }),
    );
  });

  it('accepts exactly one unresolved finding for a verified interactive operator and leaves siblings untouched', async () => {
    const identity = canonicalizeBuildReviewFindingIdentity({
      ...finding,
      rubric: 'testQuality',
      contractVersion: 'v3',
    })!;
    const append = vi.fn(async (input) => ({
      ok: true as const,
      record: { version: 'v1' as const, ...input, acceptedAt: '2026-08-14T12:00:00.000Z' },
    }));
    const store = { list: vi.fn(async () => ({ ok: true as const, records: [] })), append };
    const output = vi.fn();
    const appendEvent = vi.fn();
    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId: identity.id,
          rationale: 'Known migration risk',
        },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => store,
          print: output,
          appendEvent,
        },
      ),
    ).resolves.toBe(0);
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceLapId: lapId,
        finding: identity,
        rationale: 'Known migration risk',
        operator: 'local-operator',
      }),
    );
    expect(output).toHaveBeenCalledWith(expect.stringMatching(/accepted/i));
    expect(appendEvent).toHaveBeenCalledWith('/main/.worktrees/review-rubrics', {
      type: 'build_review_disposition_accepted',
      feature: 'review-rubrics',
      lapId: 'lap-current',
      findingId: identity.id,
      operator: 'local-operator',
      ts: expect.any(String),
    });
  });

  it('emits the refusal event for piped, unidentified, invalid-input, and stale acceptance attempts before mutating state', async () => {
    const append = vi.fn();
    const store = { list: vi.fn(), append };
    const appendEvent = vi.fn();
    for (const deps of [
      { isInteractive: false, resolveOperator: () => 'local-operator' },
      { isInteractive: true, resolveOperator: () => undefined },
      { isInteractive: true, resolveOperator: () => 'local-operator', readFile: async () => JSON.stringify(aggregate) },
      {
        isInteractive: true,
        resolveOperator: () => 'local-operator',
        readFile: async () => JSON.stringify(aggregate),
        lapId: 'not a lap',
      },
      {
        isInteractive: true,
        resolveOperator: () => 'local-operator',
        readFile: async () => JSON.stringify(aggregate),
        rationale: ' ',
      },
    ]) {
      const { lapId = 'lap-stale', rationale = 'risk', ...overrides } = deps;
      await expect(
        dispatchBuildReviewAccept(
          { kind: 'accept', feature: 'review-rubrics', lapId, findingId: 'sha256:unknown', rationale },
          {
            cwd: '/main',
            resolveMainRoot: async () => '/main',
            realpath: async (path) => path,
            createStore: () => store,
            print: vi.fn(),
            appendEvent,
            ...overrides,
          },
        ),
      ).resolves.toBe(1);
    }
    expect(append).not.toHaveBeenCalled();
    expect(store.list).not.toHaveBeenCalled();
    expect(appendEvent).toHaveBeenCalledTimes(5);
    expect(appendEvent).toHaveBeenNthCalledWith(
      1,
      '/main/.worktrees/review-rubrics',
      expect.objectContaining({
        type: 'build_review_disposition_refused',
        feature: 'review-rubrics',
        ts: expect.any(String),
      }),
    );
  });

  it('refuses malformed state, lock failure, and a replacement lap observed after waiting for the shared store', async () => {
    const identity = canonicalizeBuildReviewFindingIdentity({
      ...finding,
      rubric: 'testQuality',
      contractVersion: 'v3',
    })!;
    const nextLap = {
      ...aggregate,
      lapId: parseBuildReviewLapId('lap-next')!,
      results: {
        ...aggregate.results,
        testQuality: { ...aggregate.results.testQuality, lapId: parseBuildReviewLapId('lap-next')! },
      },
    };
    const append = vi.fn();
    const store = { list: vi.fn(async () => ({ ok: true as const, records: [] })), append };
    let reads = 0;
    await expect(
      dispatchBuildReviewAccept(
        { kind: 'accept', feature: 'review-rubrics', lapId: 'lap-current', findingId: identity.id, rationale: 'risk' },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(++reads === 1 ? aggregate : nextLap),
          createStore: () => store,
          print: vi.fn(),
        },
      ),
    ).resolves.toBe(1);
    expect(append).not.toHaveBeenCalled();

    const locked = {
      list: vi.fn(async () => ({ ok: false as const, kind: 'lock' as const, message: 'occupied' })),
      append,
    };
    await expect(
      dispatchBuildReviewAccept(
        { kind: 'accept', feature: 'review-rubrics', lapId: 'lap-current', findingId: identity.id, rationale: 'risk' },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => locked,
          print: vi.fn(),
        },
      ),
    ).resolves.toBe(1);
    expect(append).not.toHaveBeenCalled();
  });

  it('reads the canonical feature worktree and deterministically renders raw, accepted, unresolved, skipped, and infrastructure state', async () => {
    const identity = canonicalizeBuildReviewFindingIdentity({
      ...finding,
      rubric: 'testQuality',
      contractVersion: 'v3',
    })!;
    const print = vi.fn();
    const store = {
      list: vi.fn(async () => ({
        ok: true as const,
        records: [
          {
            version: 'v1' as const,
            feature: { version: 'v1' as const, repository: '/main', feature: 'review-rubrics' },
            finding: identity,
            sourceLapId: lapId,
            summary: 'accepted',
            rationale: 'risk',
            operator: 'operator',
            acceptedAt: '2026-08-14T12:00:00.000Z',
          },
        ],
      })),
      append: vi.fn(),
    };
    const readFile = vi.fn(async (_path: string) => JSON.stringify(aggregate));

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        {
          cwd: '/main/.worktrees/review-rubrics',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile,
          createStore: () => store,
          print,
        },
      ),
    ).resolves.toBe(0);
    expect(readFile.mock.calls.map(([path]) => path)).toEqual([
      '/main/.worktrees/review-rubrics/.pipeline/build-review.json',
      '/main/.worktrees/review-rubrics/.pipeline/build-review/lap-current/testQuality.json',
      '/main/.worktrees/review-rubrics/.pipeline/build-review/lap-current/security.json',
      '/main/.worktrees/review-rubrics/.pipeline/build-review/lap-current/implementationQuality.json',
    ]);
    expect(store.list).toHaveBeenCalledWith({ version: 'v1', repository: '/main', feature: 'review-rubrics' });
    expect(JSON.parse(print.mock.calls[0]![0])).toMatchObject({
      feature: 'review-rubrics',
      lapId: 'lap-current',
      rawVerdict: 'FAIL',
      verdict: 'PASS',
      acceptedFindingIds: [identity.id],
      unresolvedFindingIds: [],
      skippedRubrics: ['security', 'implementationQuality'],
      infrastructureFailureRubrics: [],
      acceptedDispositions: [
        {
          findingId: identity.id,
          disposition: expect.objectContaining({
            sourceLapId: 'lap-current',
            summary: 'accepted',
            rationale: 'risk',
            operator: 'operator',
            acceptedAt: '2026-08-14T12:00:00.000Z',
          }),
        },
      ],
    });

    const humanPrint = vi.fn();
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        {
          cwd: '/main/.worktrees/review-rubrics',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile,
          createStore: () => store,
          print: humanPrint,
        },
      ),
    ).resolves.toBe(0);
    expect(humanPrint).toHaveBeenCalledWith(
      expect.stringContaining(
        `Accepted disposition: ${identity.id} (lap lap-current; operator operator; rationale: risk)`,
      ),
    );
  });

  it('reports an exhausted mechanical fault separately from unresolved findings in machine and human output', async () => {
    const faultOnly = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: {
        testQuality: {
          kind: 'infrastructure-failure',
          rubric: 'testQuality',
          reason: 'provider-error',
          detail: 'offline',
        },
      },
    });
    const deps = {
      cwd: '/main',
      resolveMainRoot: async () => '/main',
      realpath: async (path: string) => path,
      readFile: async () => JSON.stringify(faultOnly),
      readMechanicalFaults: async () => 3,
      createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
    };
    const machine = vi.fn();
    const human = vi.fn();

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        { ...deps, print: machine },
      ),
    ).resolves.toBe(0);
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        { ...deps, print: human },
      ),
    ).resolves.toBe(0);

    expect({ machine: JSON.parse(machine.mock.calls[0]![0]), human: human.mock.calls[0]![0] }).toEqual({
      machine: expect.objectContaining({
        verdict: 'FAIL',
        unresolvedFindingIds: [],
        exhaustedMechanicalFaults: [{ rubric: 'testQuality', cause: 'provider-error', diagnostic: 'offline' }],
      }),
      human: expect.stringMatching(
        /Blocked by exhausted mechanical faults, not unresolved findings\.[\s\S]*Exhausted mechanical fault: testQuality; cause: provider-error; diagnostic: offline/,
      ),
    });
  });

  it("renders the ledger's last mechanical fault only when the record is present", async () => {
    const fault = {
      rubric: 'testQuality' as const,
      reason: 'malformed-artifact' as const,
      detail: 'response omitted a verdict',
      lapId: 'lap-rejected',
    };
    const deps = {
      cwd: '/main',
      resolveMainRoot: async () => '/main',
      realpath: async (path: string) => path,
      readFile: async () => JSON.stringify(infrastructureAggregate),
      createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
      readKickbackGateEntry: async () => ({ mechanicalFaults: 1, lastMechanicalFault: fault }),
    };
    const machine = vi.fn();
    const human = vi.fn();

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        { ...deps, print: machine },
      ),
    ).resolves.toBe(0);
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        { ...deps, print: human },
      ),
    ).resolves.toBe(0);

    const machineOutput = JSON.parse(machine.mock.calls[0]![0]);
    expect(machineOutput.lastMechanicalFault).toEqual(fault);
    expect(Object.keys(machineOutput).sort()).toEqual([
      'acceptedDispositions',
      'acceptedFindingIds',
      'cases',
      'feature',
      'infrastructureFailureRubrics',
      'lapId',
      'lastMechanicalFault',
      'rawVerdict',
      'skippedRubrics',
      'snapshotDigest',
      'suppressedFindingIds',
      'unresolvedFindingIds',
      'verdict',
    ]);
    expect(human).toHaveBeenCalledWith(
      expect.stringContaining(
        'Last mechanical fault: testQuality; cause: malformed-artifact; lap: lap-rejected; diagnostic: response omitted a verdict',
      ),
    );
  });

  it('does not label a mixed lap exhausted while allowance remains, and applies recorded reduced coverage to its effective verdict', async () => {
    const print = vi.fn();
    const decision = {
      kind: 'reduced-coverage' as const,
      version: 'v1' as const,
      feature: { version: 'v1' as const, repository: '/main', feature: 'review-rubrics' },
      identity: { rubric: 'testQuality' as const, reason: 'provider-error' as const },
      rationale: 'approved',
      operator: 'operator',
      acceptedAt: '2026-08-20T00:00:00.000Z',
    };
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(aggregate),
          readMechanicalFaults: async () => 2,
          createStore: () => ({
            list: async () => ({ ok: true as const, records: [] }),
            listReducedCoverage: async () => ({ ok: true as const, records: [decision] }),
            append: vi.fn(),
          }),
          print,
        },
      ),
    ).resolves.toBe(0);
    expect(JSON.parse(print.mock.calls[0]![0])).toMatchObject({
      verdict: 'FAIL',
      unresolvedFindingIds: [expect.any(String)],
    });
    expect(JSON.parse(print.mock.calls[0]![0]).exhaustedMechanicalFaults).toBeUndefined();
  });

  // Covers: task:3
  it('renders a flat-feature report without children byte-identically to the pre-change dispatcher', async () => {
    const faultFree = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: {
        testQuality: {
          kind: 'judged',
          rubric: 'testQuality',
          lapId,
          snapshotDigest: 'sha256:snapshot',
          contractVersion: 'v3',
          findings: [],
          verdict: 'PASS',
        },
      },
    });
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-findings-flat-'));
    const worktree = join(root, '.worktrees', 'review-rubrics');
    const aggregatePath = join(worktree, '.pipeline', 'build-review.json');
    await mkdir(join(worktree, '.pipeline'), { recursive: true });
    await writeFile(aggregatePath, JSON.stringify(faultFree));
    const machine = vi.fn();
    const human = vi.fn();
    const trackedReadFile = vi.fn(async (path: string) =>
      path === aggregatePath ? readFile(path, 'utf8') : JSON.stringify(faultFree),
    );
    const deps = {
      cwd: root,
      resolveMainRoot: async () => root,
      realpath: async (path: string) => path,
      readFile: trackedReadFile,
      createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
      readKickbackGateEntry: async () => ({ mechanicalFaults: 0 }),
    };

    try {
      await expect(access(join(worktree, '.pipeline', 'children'))).rejects.toThrow();
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', format: 'json' },
          {
            ...deps,
            print: machine,
          },
        ),
      ).resolves.toBe(0);
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', format: 'human' },
          {
            ...deps,
            print: human,
          },
        ),
      ).resolves.toBe(0);

      expect(machine).toHaveBeenCalledWith(
        JSON.stringify({
          feature: 'review-rubrics',
          lapId: 'lap-current',
          snapshotDigest: 'sha256:snapshot',
          rawVerdict: 'PASS',
          verdict: 'PASS',
          acceptedFindingIds: [],
          unresolvedFindingIds: [],
          suppressedFindingIds: [],
          skippedRubrics: ['security', 'implementationQuality'],
          infrastructureFailureRubrics: [],
          acceptedDispositions: [],
          cases: [],
        }),
      );
      expect(JSON.parse(machine.mock.calls[0]![0])).not.toHaveProperty('lastMechanicalFault');
      expect(human).toHaveBeenCalledWith(
        [
          'Build review findings: review-rubrics',
          'Lap: lap-current',
          'Raw verdict: PASS',
          'Effective verdict: PASS',
          'Accepted findings: none',
          'Operator dispositions: none',
          'Autonomous case outcomes: none',
          'Unresolved findings: none',
          'Out-of-delta findings: none',
          'Advisory build-review findings: none',
          'Skipped rubrics: security, implementationQuality',
          'Infrastructure failures: none',
        ].join('\n'),
      );
      expect(
        trackedReadFile.mock.calls.map(([path]) => path).filter((path) => path.endsWith('/build-review.json')),
      ).toEqual([aggregatePath, aggregatePath]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not publish uncovered scope routing state in machine findings output', async () => {
    const scopeIncomplete = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: {
        testQuality: {
          kind: 'judged',
          rubric: 'testQuality',
          lapId,
          snapshotDigest: 'sha256:snapshot',
          contractVersion: 'v3',
          findings: [],
          verdict: 'PASS',
          scopeResolutions: [
            {
              candidateId: 'candidate:setup',
              status: 'indeterminate',
              sourceRegion: {
                path: 'test/a.test.ts',
                startLine: 2,
                endLine: 3,
                contentHash: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
                display: 'setup binding',
              },
              obligationReferences: ['story:S6.2'],
              missingEvidenceReason: 'the pinned binding is incomplete',
            },
          ],
        },
      },
    });
    const print = vi.fn();

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(scopeIncomplete),
          createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
          print,
        },
      ),
    ).resolves.toBe(0);

    const output = JSON.parse(print.mock.calls[0]![0]);
    expect(output).toMatchObject({ verdict: 'FAIL', scopeIncompleteRubrics: ['testQuality'] });
    expect(output).not.toHaveProperty('uncoveredScopeIncompleteRubrics');
  });

  it('uses the live runner canonical identity for both findings reads and acceptance writes through an alternate main root', async () => {
    const identity = canonicalizeBuildReviewFindingIdentity({
      ...finding,
      rubric: 'testQuality',
      contractVersion: 'v3',
    })!;
    const realpath = async (path: string) => path.replace('/alternate-main', '/canonical-main');
    const findingsStore = { list: vi.fn(async () => ({ ok: true as const, records: [] })), append: vi.fn() };
    const readFile = vi.fn(async (_path: string) => JSON.stringify(aggregate));
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        {
          cwd: '/alternate-main',
          resolveMainRoot: async () => '/alternate-main',
          realpath,
          readFile,
          createStore: () => findingsStore,
          print: vi.fn(),
        },
      ),
    ).resolves.toBe(0);
    expect(readFile).toHaveBeenCalledWith('/canonical-main/.worktrees/review-rubrics/.pipeline/build-review.json');
    expect(findingsStore.list).toHaveBeenCalledWith({
      version: 'v1',
      repository: '/canonical-main',
      feature: 'review-rubrics',
    });

    const append = vi.fn(async (input) => ({
      ok: true as const,
      record: { version: 'v1' as const, ...input, acceptedAt: '2026-08-14T12:00:00.000Z' },
    }));
    const acceptanceStore = { list: vi.fn(async () => ({ ok: true as const, records: [] })), append };
    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId: identity.id,
          rationale: 'Known migration risk',
        },
        {
          cwd: '/alternate-main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/alternate-main',
          realpath,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => acceptanceStore,
          print: vi.fn(),
          appendEvent: vi.fn(),
        },
      ),
    ).resolves.toBe(0);
    expect(acceptanceStore.list).toHaveBeenCalledWith({
      version: 'v1',
      repository: '/canonical-main',
      feature: 'review-rubrics',
    });
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: { version: 'v1', repository: '/canonical-main', feature: 'review-rubrics' },
      }),
    );
  });

  it('rejects unavailable or mismatched canonical identities before reading or mutating disposition state', async () => {
    const store = { list: vi.fn(async () => ({ ok: true as const, records: [] })), append: vi.fn() };
    const unavailable = {
      resolveMainRoot: async () => {
        throw new Error('no main root');
      },
      realpath: async (path: string) => path,
    };
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        {
          cwd: '/main',
          ...unavailable,
          createStore: () => store,
          readFile: async () => JSON.stringify(aggregate),
          print: vi.fn(),
        },
      ),
    ).resolves.toBe(1);
    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId: 'sha256:unknown',
          rationale: 'risk',
        },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          ...unavailable,
          createStore: () => store,
          readFile: async () => JSON.stringify(aggregate),
          print: vi.fn(),
          appendEvent: vi.fn(),
        },
      ),
    ).resolves.toBe(1);

    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path.replace('review-rubrics', 'other-feature'),
          createStore: () => store,
          readFile: async () => JSON.stringify(aggregate),
          print: vi.fn(),
        },
      ),
    ).resolves.toBe(1);
    expect(store.list).not.toHaveBeenCalled();
    expect(store.append).not.toHaveBeenCalled();
  });

  it('fails closed for absent, malformed, or mismatched current feature state without writing or booting a pipeline', async () => {
    const print = vi.fn();
    const readFile = vi.fn(async () => '{bad json');
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile,
          print,
        },
      ),
    ).resolves.toBe(1);
    expect(print).toHaveBeenCalledWith(
      "build-review findings: .pipeline/build-review.json is malformed for 'review-rubrics' (invalid JSON).",
    );
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it('fails closed on malformed state and cannot apply records outside the canonical feature identity', async () => {
    const malformedPrint = vi.fn();
    const malformedStore = {
      list: vi.fn(async () => ({
        ok: false as const,
        kind: 'invalid' as const,
        message: 'dispositions are malformed',
      })),
      append: vi.fn(),
    };
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => malformedStore,
          print: malformedPrint,
        },
      ),
    ).resolves.toBe(1);
    expect(malformedPrint).toHaveBeenCalledWith(
      "build-review findings: .pipeline/build-review-dispositions.json is invalid for 'review-rubrics' (dispositions are malformed).",
    );

    const print = vi.fn();
    const store = { list: vi.fn(async () => ({ ok: true as const, records: [] })), append: vi.fn() };
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        {
          cwd: '/main',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(aggregate),
          createStore: () => store,
          print,
        },
      ),
    ).resolves.toBe(0);
    expect(store.list).toHaveBeenCalledWith({ version: 'v1', repository: '/main', feature: 'review-rubrics' });
    expect(JSON.parse(print.mock.calls[0]![0]).acceptedFindingIds).toEqual([]);
  });
});

describe('build-review accept', () => {
  const testQualityFinding = {
    concernKind: 'test-insensitive',
    summary: 'the assertion cannot fail',
    evidenceLocations: ['test/widget.test.ts:12'],
    anchor: {
      rubric: 'testQuality' as const,
      locus: {
        path: 'test/widget.test.ts',
        contentHash: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        display: 'widget persists state',
      },
    },
  };
  const testQualityAggregate = joinBuildReviewRubricOutcomes({
    lapId,
    snapshotDigest: 'sha256:snapshot',
    results: {
      testQuality: {
        kind: 'judged',
        rubric: 'testQuality',
        lapId,
        snapshotDigest: 'sha256:snapshot',
        contractVersion: 'v3',
        findings: [testQualityFinding],
        verdict: 'FAIL',
      },
    },
  });
  const testQualityIdentity = canonicalizeBuildReviewFindingIdentity({
    rubric: 'testQuality',
    contractVersion: 'v3',
    concernKind: testQualityFinding.concernKind,
    anchor: testQualityFinding.anchor,
  })!;

  it('suppresses configured sub-floor findings in findings output and refuses to accept them', async () => {
    const lowConfidenceFinding = { ...testQualityFinding, confidence: 60 };
    const lowConfidenceAggregate = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: {
        testQuality: {
          kind: 'judged',
          rubric: 'testQuality',
          lapId,
          snapshotDigest: 'sha256:snapshot',
          contractVersion: 'v3',
          findings: [lowConfidenceFinding],
          verdict: 'FAIL',
        },
      },
    });
    const print = vi.fn();
    const store = { list: vi.fn(async () => ({ ok: true as const, records: [] })), append: vi.fn() };
    const config = vi.fn(async () => ({
      ok: true as const,
      config: { build_review: { rubrics: { testQuality: { min_confidence: 70 } } } },
      warnings: [],
    }));
    const shared = {
      cwd: '/main',
      resolveMainRoot: async () => '/main',
      realpath: async (path: string) => path,
      readFile: async () => JSON.stringify(lowConfidenceAggregate),
      createStore: () => store,
      createCaseStore: () => ({ read: async () => ({ ok: true as const, state: { ...refutedCaseStore, cases: [] } }) }),
      loadConfig: config,
      print,
    };

    await expect(
      dispatchBuildReviewFindings({ kind: 'findings', feature: 'review-rubrics', format: 'json' }, shared),
    ).resolves.toBe(0);
    expect(JSON.parse(print.mock.calls[0]![0] as string)).toMatchObject({
      verdict: 'PASS',
      unresolvedFindingIds: [],
      suppressedFindingIds: [testQualityIdentity.id],
    });

    print.mockClear();
    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId: testQualityIdentity.id,
          rationale: 'Accepted risk',
        },
        { ...shared, isInteractive: true, resolveOperator: () => 'local-operator', appendEvent: vi.fn() },
      ),
    ).resolves.toBe(1);
    expect(config).toHaveBeenNthCalledWith(1, '/main/.worktrees/review-rubrics');
    expect(config).toHaveBeenNthCalledWith(2, '/main/.worktrees/review-rubrics');
    expect(store.append).not.toHaveBeenCalled();
    expect(print).toHaveBeenCalledWith(expect.stringContaining('not actionable'));
  });

  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-accept-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function deps(overrides: Record<string, unknown> = {}) {
    return {
      cwd: '/main',
      isInteractive: true,
      resolveOperator: () => 'local-operator',
      resolveMainRoot: async () => '/main',
      realpath: async (path: string) => path,
      readFile: async () => JSON.stringify(testQualityAggregate),
      createStore: () => new BuildReviewDispositionStore(root),
      createCaseStore: () => ({ read: async () => ({ ok: true as const, state: { ...refutedCaseStore, cases: [] } }) }),
      appendEvent: vi.fn(),
      ...overrides,
    };
  }

  // Covers: task:6
  it('accepts a current flat test-quality finding through the real disposition store and reports it accepted', async () => {
    const print = vi.fn();
    const appendEvent = vi.fn();
    const readAggregate = vi.fn(async (_path: string) => JSON.stringify(testQualityAggregate));
    const request = {
      kind: 'accept' as const,
      feature: 'review-rubrics',
      lapId: 'lap-current',
      findingId: testQualityIdentity.id,
      rationale: 'Accepted risk',
    };
    expect(request).not.toHaveProperty('child');

    await expect(
      dispatchBuildReviewAccept(request, deps({ print, appendEvent, readFile: readAggregate })),
    ).resolves.toBe(0);

    expect(print).toHaveBeenCalledWith(`build-review accept: accepted ${testQualityIdentity.id} for lap lap-current.`);
    expect(readAggregate.mock.calls.map(([path]) => path)).toEqual([
      '/main/.worktrees/review-rubrics/.pipeline/build-review.json',
      '/main/.worktrees/review-rubrics/.pipeline/build-review.json',
    ]);
    expect(appendEvent).toHaveBeenCalledWith(
      '/main/.worktrees/review-rubrics',
      expect.objectContaining({
        type: 'build_review_disposition_accepted',
        findingId: testQualityIdentity.id,
      }),
    );

    const findings = vi.fn();
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'json' },
        deps({ print: findings }),
      ),
    ).resolves.toBe(0);
    expect(JSON.parse(findings.mock.calls[0]![0] as string)).toMatchObject({
      rawVerdict: 'FAIL',
      verdict: 'PASS',
      acceptedFindingIds: [testQualityIdentity.id],
      unresolvedFindingIds: [],
      acceptedDispositions: [{ findingId: testQualityIdentity.id }],
    });
  });

  describe('build-review accept --child', () => {
    const childTwoLap = parseBuildReviewLapId('lap-child-2')!;
    const childOneLap = parseBuildReviewLapId('lap-child-1')!;
    const childTwoFinding = {
      ...testQualityFinding,
      summary: 'child two assertion cannot fail',
      anchor: {
        rubric: 'testQuality' as const,
        locus: { ...testQualityFinding.anchor.locus, path: 'test/child-two.test.ts' },
      },
    };
    const childTwoAggregate = joinBuildReviewRubricOutcomes({
      lapId: childTwoLap,
      snapshotDigest: 'sha256:child-two',
      results: {
        testQuality: {
          kind: 'judged',
          rubric: 'testQuality',
          lapId: childTwoLap,
          snapshotDigest: 'sha256:child-two',
          contractVersion: 'v3',
          findings: [childTwoFinding],
          verdict: 'FAIL',
        },
      },
    });
    const childTwoIdentity = canonicalizeBuildReviewFindingIdentity({
      rubric: 'testQuality',
      contractVersion: 'v3',
      concernKind: childTwoFinding.concernKind,
      anchor: childTwoFinding.anchor,
    })!;
    const childOneAggregate = joinBuildReviewRubricOutcomes({
      lapId: childOneLap,
      snapshotDigest: 'sha256:child-one',
      results: {
        testQuality: {
          kind: 'judged',
          rubric: 'testQuality',
          lapId: childOneLap,
          snapshotDigest: 'sha256:child-one',
          contractVersion: 'v3',
          findings: [testQualityFinding],
          verdict: 'FAIL',
        },
      },
    });

    async function writeChildAggregate(child: string, source: unknown): Promise<string> {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      const path = join(worktree, '.pipeline', 'children', child, 'build-review.json');
      await mkdir(join(worktree, '.pipeline', 'children', child), { recursive: true });
      await writeFile(path, JSON.stringify(source));
      return path;
    }

    function childDeps(overrides: Record<string, unknown> = {}) {
      return deps({
        cwd: root,
        resolveMainRoot: async () => root,
        realpath: async (path: string) => path,
        readFile: undefined,
        createStore: () => new BuildReviewDispositionStore(join(root, '.worktrees', 'review-rubrics')),
        createCaseStore: () => ({
          read: async () => ({ ok: true as const, state: { ...refutedCaseStore, cases: [] } }),
        }),
        readMechanicalFaults: async () => 0,
        ...overrides,
      });
    }

    // Covers: task:4
    it('accepts child 2 on its current lap through the feature-scoped store and findings', async () => {
      // Covers: task:4
      const aggregatePath = await writeChildAggregate('2', childTwoAggregate);
      const before = await readFile(aggregatePath, 'utf8');
      const print = vi.fn();

      await expect(
        dispatchBuildReviewAccept(
          {
            kind: 'accept',
            feature: 'review-rubrics',
            child: '2',
            lapId: 'lap-child-2',
            findingId: childTwoIdentity.id,
            rationale: 'Known child risk',
          },
          childDeps({ print }),
        ),
      ).resolves.toBe(0);

      expect(print).toHaveBeenCalledWith(`build-review accept: accepted ${childTwoIdentity.id} for lap lap-child-2.`);
      expect(await readFile(aggregatePath, 'utf8')).toBe(before);
      await expect(
        new BuildReviewDispositionStore(join(root, '.worktrees', 'review-rubrics')).list({
          version: 'v1',
          repository: root,
          feature: 'review-rubrics',
        }),
      ).resolves.toMatchObject({
        ok: true,
        records: [
          expect.objectContaining({
            finding: expect.objectContaining({ id: childTwoIdentity.id }),
            sourceLapId: 'lap-child-2',
          }),
        ],
      });

      const findings = vi.fn();
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', child: '2', format: 'json' },
          childDeps({ print: findings }),
        ),
      ).resolves.toBe(0);
      expect(JSON.parse(findings.mock.calls[0]![0] as string)).toMatchObject({
        acceptedFindingIds: [childTwoIdentity.id],
        unresolvedFindingIds: [],
      });
    });

    // Covers: task:4
    it('refuses cross-child laps and findings without changing the feature-scoped store', async () => {
      // Covers: task:4
      await writeChildAggregate('1', childOneAggregate);
      await writeChildAggregate('2', childTwoAggregate);
      const storePath = join(root, '.worktrees', 'review-rubrics', '.pipeline', 'build-review-dispositions.json');
      const print = vi.fn();

      await expect(
        dispatchBuildReviewAccept(
          {
            kind: 'accept',
            feature: 'review-rubrics',
            child: '1',
            lapId: 'lap-child-2',
            findingId: childTwoIdentity.id,
            rationale: 'wrong child',
          },
          childDeps({ print }),
        ),
      ).resolves.toBe(1);
      await expect(
        dispatchBuildReviewAccept(
          {
            kind: 'accept',
            feature: 'review-rubrics',
            child: '1',
            lapId: 'lap-child-1',
            findingId: childTwoIdentity.id,
            rationale: 'wrong child',
          },
          childDeps({ print }),
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        expect.stringContaining("lap 'lap-child-2' is not the current lap ('lap-child-1')"),
      );
      expect(print).toHaveBeenCalledWith(
        expect.stringContaining(`'${childTwoIdentity.id}' is not a current judged finding on lap 'lap-child-1'`),
      );
      await expect(readFile(storePath, 'utf8').catch(() => '')).resolves.toBe('');
    });

    // Covers: task:4
    it('refuses if the selected child aggregate changes under the disposition lease', async () => {
      // Covers: task:4
      let reads = 0;
      const nextLap = { ...childTwoAggregate, lapId: parseBuildReviewLapId('lap-child-next')! };
      const print = vi.fn();
      await expect(
        dispatchBuildReviewAccept(
          {
            kind: 'accept',
            feature: 'review-rubrics',
            child: '2',
            lapId: 'lap-child-2',
            findingId: childTwoIdentity.id,
            rationale: 'Known child risk',
          },
          childDeps({ readFile: async () => JSON.stringify(++reads === 1 ? childTwoAggregate : nextLap), print }),
        ),
      ).resolves.toBe(1);
      expect(print).toHaveBeenCalledWith(expect.stringContaining('the disposition store rejected the acceptance'));
      await expect(
        new BuildReviewDispositionStore(join(root, '.worktrees', 'review-rubrics')).list({
          version: 'v1',
          repository: root,
          feature: 'review-rubrics',
        }),
      ).resolves.toMatchObject({ ok: true, records: [] });
    });

    // Covers: task:4
    it('refuses an invalid child before aggregate reads and records the stable refusal reason', async () => {
      // Covers: task:4
      const readFile = vi.fn(async () => JSON.stringify(childTwoAggregate));
      const print = vi.fn();
      const appendEvent = vi.fn();
      await expect(
        dispatchBuildReviewAccept(
          {
            kind: 'accept',
            feature: 'review-rubrics',
            child: 'x',
            lapId: 'lap-child-2',
            findingId: childTwoIdentity.id,
            rationale: 'Known child risk',
          },
          childDeps({ readFile, print, appendEvent }),
        ),
      ).resolves.toBe(1);
      expect(print).toHaveBeenCalledWith("build-review accept: refused for 'review-rubrics'; invalid child id 'x'.");
      expect(appendEvent).toHaveBeenCalledWith(
        join(root, '.worktrees', 'review-rubrics'),
        expect.objectContaining({ reason: 'invalid-child' }),
      );
      expect(readFile).not.toHaveBeenCalled();
    });

    it('names a malformed child aggregate and retains the aggregate-unreadable event reason', async () => {
      // Covers: task:6
      await writeChildAggregate('2', { version: 'not-an-aggregate' });
      const print = vi.fn();
      const appendEvent = vi.fn();

      await expect(
        dispatchBuildReviewAccept(
          {
            kind: 'accept',
            feature: 'review-rubrics',
            child: '2',
            lapId: 'lap-child-2',
            findingId: childTwoIdentity.id,
            rationale: 'Known child risk',
          },
          childDeps({ print, appendEvent }),
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        "build-review accept: refused for 'review-rubrics'; .pipeline/children/2/build-review.json is malformed (does not match the build-review aggregate schema).",
      );
      expect(appendEvent).toHaveBeenCalledWith(
        join(root, '.worktrees', 'review-rubrics'),
        expect.objectContaining({ reason: 'aggregate-unreadable' }),
      );
    });

    // Covers: task:4
    it('keeps the existing non-interactive refusal ahead of child aggregate reads', async () => {
      // Covers: task:4
      const readFile = vi.fn(async () => JSON.stringify(childTwoAggregate));
      const appendEvent = vi.fn();
      const print = vi.fn();
      await expect(
        dispatchBuildReviewAccept(
          {
            kind: 'accept',
            feature: 'review-rubrics',
            child: '2',
            lapId: 'lap-child-2',
            findingId: childTwoIdentity.id,
            rationale: 'Known child risk',
          },
          childDeps({ isInteractive: false, readFile, appendEvent, print }),
        ),
      ).resolves.toBe(1);
      expect(print).toHaveBeenCalledWith(
        'build-review accept: requires an interactive terminal and a verified local operator identity.',
      );
      expect(appendEvent).toHaveBeenCalledWith(
        join(root, '.worktrees', 'review-rubrics'),
        expect.objectContaining({ reason: 'non-interactive-or-unidentified-operator' }),
      );
      expect(readFile).not.toHaveBeenCalled();
    });
  });

  describe('build-review record-reduced-coverage --child', () => {
    // Covers: task:2
    const childTwoLap = parseBuildReviewLapId('lap-child-2')!;
    const childTwoAggregate = joinBuildReviewRubricOutcomes({
      lapId: childTwoLap,
      snapshotDigest: 'sha256:child-two',
      results: {
        testQuality: {
          kind: 'infrastructure-failure',
          rubric: 'testQuality',
          reason: 'provider-error',
          detail: 'child provider offline',
        },
      },
    });
    const childOneAggregate = joinBuildReviewRubricOutcomes({
      lapId: parseBuildReviewLapId('lap-child-1')!,
      snapshotDigest: 'sha256:child-one',
      results: {
        testQuality: {
          kind: 'infrastructure-failure',
          rubric: 'testQuality',
          reason: 'provider-error',
          detail: 'child provider offline',
        },
      },
    });

    async function writeChildAggregate(source: unknown, child = '2'): Promise<string> {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      const path = join(worktree, '.pipeline', 'children', child, 'build-review.json');
      await mkdir(join(worktree, '.pipeline', 'children', child), { recursive: true });
      await writeFile(path, JSON.stringify(source));
      return path;
    }

    async function writeLedger(child: string | undefined, mechanicalFaults?: number): Promise<void> {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      const directory =
        child === undefined ? join(worktree, '.pipeline') : join(worktree, '.pipeline', 'children', child);
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, 'kickback-ledger.json'),
        JSON.stringify({
          version: 1,
          gates:
            mechanicalFaults === undefined
              ? {}
              : {
                  build_review: {
                    count: 0,
                    cumulative: 0,
                    mechanicalFaults,
                    treeHash: null,
                    lastReason: 'test fixture',
                    priorVerdict: false,
                    resolvedBefore: 0,
                  },
                },
        }),
      );
    }

    function command() {
      return detectBuildReviewRecordReducedCoverageCommand([
        'node',
        'ai-conductor',
        'build-review',
        'record-reduced-coverage',
        '--feature',
        'review-rubrics',
        '--child',
        '2',
        '--lap',
        'lap-child-2',
        '--rubric',
        'testQuality',
        '--rationale',
        'The child provider is unavailable.',
      ])!;
    }

    function childDeps(overrides: Record<string, unknown> = {}) {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      return deps({
        cwd: root,
        resolveMainRoot: async () => root,
        realpath: async (path: string) => path,
        readFile: undefined,
        createStore: () => new BuildReviewDispositionStore(worktree),
        readMechanicalFaults: async () => 0,
        ...overrides,
      });
    }

    it('records child 2 infrastructure coverage against its aggregate and exhausted ledger', async () => {
      // Covers: task:2
      const worktree = join(root, '.worktrees', 'review-rubrics');
      const childAggregatePath = await writeChildAggregate(childTwoAggregate);
      await writeLedger(undefined, 0);
      await writeLedger('2', 3);
      const readFile = vi.fn((path: string) =>
        import('node:fs/promises').then(({ readFile }) => readFile(path, 'utf8')),
      );
      const readMechanicalFaults = vi.fn((ledgerRoot: string, child?: ChildId) =>
        readKickbackLedger(ledgerRoot, child).then((ledger) => ledger.gates.build_review?.mechanicalFaults),
      );
      const print = vi.fn();
      const appendEvent = vi.fn();

      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          command(),
          deps({
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path: string) => path,
            readFile,
            readMechanicalFaults,
            print,
            appendEvent,
            createStore: () => new BuildReviewDispositionStore(worktree),
          }),
        ),
      ).resolves.toBe(0);

      expect(print).toHaveBeenCalledWith(
        'build-review record-reduced-coverage: recorded testQuality for lap lap-child-2.',
      );
      expect(readFile.mock.calls.map(([path]) => path)).toEqual([childAggregatePath, childAggregatePath]);
      expect(readMechanicalFaults).toHaveBeenCalledWith(worktree, 2);
      expect(appendEvent).toHaveBeenCalledWith(
        worktree,
        expect.objectContaining({
          type: 'build_review_reduced_coverage_accepted',
          lapId: 'lap-child-2',
        }),
      );

      const store = new BuildReviewDispositionStore(worktree);
      const stored = await store.listReducedCoverage({ version: 'v1', repository: root, feature: 'review-rubrics' });
      expect(stored).toMatchObject({
        ok: true,
        records: [expect.objectContaining({ identity: { rubric: 'testQuality', reason: 'provider-error' } })],
      });
      expect(stored.ok && stored.records).toHaveLength(1);
      await expect(
        resolveEffectiveBuildReviewVerdict(worktree, childTwoAggregate, {
          child: parseChildId(2),
          adjudicationEnabled: false,
          resolveMainRoot: async () => root,
          realpath: async (path: string) => path,
        }),
      ).resolves.toMatchObject({
        ok: true,
        effective: { hasRecordedReducedCoverage: true, uncoveredInfrastructureFailureRubrics: [] },
      });
    });

    it('records a child projection-oversized failure without a child build-review ledger entry', async () => {
      // Covers: task:2
      const projectionAggregate = joinBuildReviewRubricOutcomes({
        lapId: childTwoLap,
        snapshotDigest: 'sha256:child-two-projection',
        results: {
          testQuality: {
            kind: 'infrastructure-failure',
            rubric: 'testQuality',
            reason: 'projection-oversized',
            detail: 'projection is too large',
          },
        },
      });
      const worktree = join(root, '.worktrees', 'review-rubrics');
      await writeChildAggregate(projectionAggregate);
      await writeLedger('2');
      const print = vi.fn();

      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          command(),
          deps({
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path: string) => path,
            readFile: undefined,
            readMechanicalFaults: vi.fn(async () => 0),
            print,
            createStore: () => new BuildReviewDispositionStore(worktree),
          }),
        ),
      ).resolves.toBe(0);

      expect(print).toHaveBeenCalledWith(
        'build-review record-reduced-coverage: recorded testQuality for lap lap-child-2.',
      );
    });

    // Covers: task:3
    it('names the child ledger and its consumed allowance without recording a decision', async () => {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      const storePath = join(worktree, '.pipeline', 'build-review-dispositions.json');
      await writeChildAggregate(childTwoAggregate);
      await writeLedger(undefined, 3);
      await writeLedger('2', 2);
      const print = vi.fn();

      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          command(),
          deps({
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path: string) => path,
            readFile: undefined,
            print,
            createStore: () => new BuildReviewDispositionStore(worktree),
          }),
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        'build-review record-reduced-coverage: refused because the mechanical-fault allowance remains (2 of 3 consumed in .pipeline/children/2/kickback-ledger.json).',
      );
      await expect(access(storePath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    // Covers: task:3
    it('names the root ledger and its consumed allowance on a flat feature', async () => {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      const storePath = join(worktree, '.pipeline', 'build-review-dispositions.json');
      await mkdir(join(worktree, '.pipeline'), { recursive: true });
      await writeFile(join(worktree, '.pipeline', 'build-review.json'), JSON.stringify(infrastructureAggregate));
      await writeLedger(undefined, 1);
      const print = vi.fn();

      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          {
            kind: 'record-reduced-coverage',
            feature: 'review-rubrics',
            lapId: 'lap-current',
            rubric: 'testQuality',
            rationale: 'The provider is unavailable.',
          },
          deps({
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path: string) => path,
            readFile: undefined,
            print,
            createStore: () => new BuildReviewDispositionStore(worktree),
          }),
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        'build-review record-reduced-coverage: refused because the mechanical-fault allowance remains (1 of 3 consumed in .pipeline/kickback-ledger.json).',
      );
      await expect(access(storePath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    // Covers: task:3
    it('refuses a child command whose requested lap is not current and names its aggregate', async () => {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      const storePath = join(worktree, '.pipeline', 'build-review-dispositions.json');
      await writeChildAggregate(childOneAggregate, '1');
      const print = vi.fn();
      const appendEvent = vi.fn();

      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          {
            ...command(),
            child: '1',
            lapId: 'lap-child-2',
          },
          deps({
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path: string) => path,
            readFile: undefined,
            print,
            appendEvent,
            createStore: () => new BuildReviewDispositionStore(worktree),
          }),
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        "build-review record-reduced-coverage: refused for 'review-rubrics'; lap 'lap-child-2' is not the current lap ('lap-child-1') in .pipeline/children/1/build-review.json.",
      );
      expect(appendEvent).toHaveBeenCalledWith(
        worktree,
        expect.objectContaining({ reason: 'requested-lap-not-current' }),
      );
      await expect(access(storePath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    // Covers: task:3
    it('keeps the existing child lease recheck when the aggregate lap changes before writing', async () => {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      const aggregatePath = await writeChildAggregate(childTwoAggregate);
      await writeLedger('2', 3);
      const storePath = join(worktree, '.pipeline', 'build-review-dispositions.json');
      const realStore = new BuildReviewDispositionStore(worktree);
      const print = vi.fn();

      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          command(),
          deps({
            cwd: root,
            resolveMainRoot: async () => root,
            realpath: async (path: string) => path,
            readFile: undefined,
            print,
            createStore: () => ({
              appendReducedCoverageIfCurrent: async (
                ...args: Parameters<BuildReviewDispositionStore['appendReducedCoverageIfCurrent']>
              ) => {
                await writeFile(aggregatePath, JSON.stringify({ ...childTwoAggregate, lapId: 'lap-child-2-replaced' }));
                return realStore.appendReducedCoverageIfCurrent(...args);
              },
            }),
          }),
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        'build-review record-reduced-coverage: refused because the inspected review lap changed.',
      );
      await expect(access(storePath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    // Covers: task:3
    it('keeps one child record when the same reduced coverage is recorded twice', async () => {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      await writeChildAggregate(childTwoAggregate);
      await writeLedger('2', 3);
      const print = vi.fn();
      const recordDeps = deps({
        cwd: root,
        resolveMainRoot: async () => root,
        realpath: async (path: string) => path,
        readFile: undefined,
        print,
        createStore: () => new BuildReviewDispositionStore(worktree),
      });

      await expect(dispatchBuildReviewRecordReducedCoverage(command(), recordDeps)).resolves.toBe(0);
      await expect(dispatchBuildReviewRecordReducedCoverage(command(), recordDeps)).resolves.toBe(1);

      expect(print).toHaveBeenLastCalledWith(
        "build-review record-reduced-coverage: refused because reduced coverage is already recorded for 'testQuality'.",
      );
      const stored = await new BuildReviewDispositionStore(worktree).listReducedCoverage({
        version: 'v1',
        repository: root,
        feature: 'review-rubrics',
      });
      expect(stored.ok && stored.records).toHaveLength(1);
    });

    // Covers: task:3
    it('refuses an invalid child before aggregate or ledger reads', async () => {
      const readFile = vi.fn(async () => JSON.stringify(childTwoAggregate));
      const readMechanicalFaults = vi.fn(async () => 3);
      const print = vi.fn();
      const appendEvent = vi.fn();

      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          { ...command(), child: 'x' },
          childDeps({
            readFile,
            readMechanicalFaults,
            print,
            appendEvent,
          }),
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        "build-review record-reduced-coverage: refused for 'review-rubrics'; invalid child id 'x'.",
      );
      expect(appendEvent).toHaveBeenCalledWith(
        join(root, '.worktrees', 'review-rubrics'),
        expect.objectContaining({ reason: 'invalid-child' }),
      );
      expect(readFile).not.toHaveBeenCalled();
      expect(readMechanicalFaults).not.toHaveBeenCalled();
    });

    // Covers: task:3
    it('refuses a non-interactive child command before aggregate or ledger reads', async () => {
      const readFile = vi.fn(async () => JSON.stringify(childTwoAggregate));
      const readMechanicalFaults = vi.fn(async () => 3);
      const print = vi.fn();
      const appendEvent = vi.fn();

      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          command(),
          childDeps({
            isInteractive: false,
            readFile,
            readMechanicalFaults,
            print,
            appendEvent,
          }),
        ),
      ).resolves.toBe(1);

      expect(print).toHaveBeenCalledWith(
        'build-review record-reduced-coverage: requires an interactive terminal and a verified local operator identity.',
      );
      expect(appendEvent).toHaveBeenCalledWith(
        join(root, '.worktrees', 'review-rubrics'),
        expect.objectContaining({ reason: 'non-interactive-or-unidentified-operator' }),
      );
      expect(readFile).not.toHaveBeenCalled();
      expect(readMechanicalFaults).not.toHaveBeenCalled();
    });

    // Covers: task:4
    it('names unreadable child and root aggregates, including the root stacked hint', async () => {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      await writeChildAggregate(childOneAggregate, '1');
      await writeChildAggregate(childTwoAggregate, '2');
      const rootPrint = vi.fn();
      const rootEvents = vi.fn();

      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          {
            kind: 'record-reduced-coverage',
            feature: 'review-rubrics',
            lapId: 'lap-child-2',
            rubric: 'testQuality',
            rationale: 'risk',
          },
          childDeps({ print: rootPrint, appendEvent: rootEvents }),
        ),
      ).resolves.toBe(1);
      expect(rootPrint).toHaveBeenCalledWith(
        "build-review record-reduced-coverage: refused for 'review-rubrics'; .pipeline/build-review.json is missing. This feature is stacked; pass --child <k> (children with a build-review aggregate: 1, 2).",
      );
      expect(rootEvents).toHaveBeenCalledWith(worktree, expect.objectContaining({ reason: 'aggregate-unreadable' }));

      await writeFile(join(worktree, '.pipeline', 'children', '2', 'build-review.json'), '{bad json');
      const malformedPrint = vi.fn();
      await expect(
        dispatchBuildReviewRecordReducedCoverage(command(), childDeps({ print: malformedPrint })),
      ).resolves.toBe(1);
      expect(malformedPrint).toHaveBeenCalledWith(
        "build-review record-reduced-coverage: refused for 'review-rubrics'; .pipeline/children/2/build-review.json is malformed (invalid JSON).",
      );

      await writeChildAggregate({ version: 'not-an-aggregate' });
      const schemaPrint = vi.fn();
      await expect(
        dispatchBuildReviewRecordReducedCoverage(command(), childDeps({ print: schemaPrint })),
      ).resolves.toBe(1);
      expect(schemaPrint).toHaveBeenCalledWith(
        "build-review record-reduced-coverage: refused for 'review-rubrics'; .pipeline/children/2/build-review.json is malformed (does not match the build-review aggregate schema).",
      );
    });

    // Covers: task:4
    it('does not give a stacked hint for an absent selected child or a flat feature', async () => {
      const selectedPrint = vi.fn();
      await expect(
        dispatchBuildReviewRecordReducedCoverage({ ...command(), child: '3' }, childDeps({ print: selectedPrint })),
      ).resolves.toBe(1);
      expect(selectedPrint).toHaveBeenCalledWith(
        "build-review record-reduced-coverage: refused for 'review-rubrics'; .pipeline/children/3/build-review.json is missing.",
      );

      const flatPrint = vi.fn();
      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          {
            kind: 'record-reduced-coverage',
            feature: 'review-rubrics',
            lapId: 'lap-current',
            rubric: 'testQuality',
            rationale: 'risk',
          },
          childDeps({ print: flatPrint }),
        ),
      ).resolves.toBe(1);
      expect(flatPrint).toHaveBeenCalledWith(
        "build-review record-reduced-coverage: refused for 'review-rubrics'; .pipeline/build-review.json is missing.",
      );
    });

    // Covers: task:5
    it('names an unreadable child ledger and a rejected disposition store', async () => {
      const worktree = join(root, '.worktrees', 'review-rubrics');
      await writeChildAggregate(childTwoAggregate);
      await mkdir(join(worktree, '.pipeline', 'children', '2'), { recursive: true });
      await writeFile(
        join(worktree, '.pipeline', 'children', '2', 'kickback-ledger.json'),
        JSON.stringify({ version: 1, gates: { build_review: {} } }),
      );
      const ledgerPrint = vi.fn();
      const ledgerEvents = vi.fn();
      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          command(),
          childDeps({ print: ledgerPrint, appendEvent: ledgerEvents, readMechanicalFaults: undefined }),
        ),
      ).resolves.toBe(1);
      expect(ledgerPrint).toHaveBeenCalledWith(
        "build-review record-reduced-coverage: refused for 'review-rubrics'; .pipeline/children/2/kickback-ledger.json gate 'build_review' is unreadable.",
      );
      expect(ledgerEvents).toHaveBeenCalledWith(
        worktree,
        expect.objectContaining({ reason: 'kickback-ledger-unreadable' }),
      );

      await writeLedger('2', 3);
      const storePrint = vi.fn();
      const storeEvents = vi.fn();
      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          command(),
          childDeps({
            print: storePrint,
            appendEvent: storeEvents,
            createStore: () => ({
              appendReducedCoverageIfCurrent: async () => ({
                ok: false as const,
                kind: 'invalid' as const,
                message: 'store rejected',
              }),
            }),
          }),
        ),
      ).resolves.toBe(1);
      expect(storePrint).toHaveBeenCalledWith(
        "build-review record-reduced-coverage: refused for 'review-rubrics'; .pipeline/build-review-dispositions.json rejected the decision (invalid): store rejected.",
      );
      expect(storeEvents).toHaveBeenCalledWith(
        worktree,
        expect.objectContaining({ reason: 'disposition-store-invalid' }),
      );
    });

    // Covers: task:5
    it('names an unresolved feature worktree and preserves flat root recording', async () => {
      const unresolvedPrint = vi.fn();
      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          command(),
          childDeps({
            print: unresolvedPrint,
            realpath: async () => join(root, '.worktrees', 'other-feature'),
          }),
        ),
      ).resolves.toBe(1);
      expect(unresolvedPrint).toHaveBeenCalledWith(
        "build-review record-reduced-coverage: refused for 'review-rubrics'; the feature worktree could not be resolved.",
      );

      const worktree = join(root, '.worktrees', 'review-rubrics');
      await mkdir(join(worktree, '.pipeline'), { recursive: true });
      await writeFile(join(worktree, '.pipeline', 'build-review.json'), JSON.stringify(infrastructureAggregate));
      await writeLedger(undefined, 3);
      const reads = vi.fn(async (path: string) => readFile(path, 'utf8'));
      const ledgers = vi.fn(async (ledgerRoot: string, child?: ChildId) =>
        readKickbackLedger(ledgerRoot, child).then((ledger) => ledger.gates.build_review?.mechanicalFaults),
      );
      const flatPrint = vi.fn();
      await expect(
        dispatchBuildReviewRecordReducedCoverage(
          {
            kind: 'record-reduced-coverage',
            feature: 'review-rubrics',
            lapId: 'lap-current',
            rubric: 'testQuality',
            rationale: 'risk',
          },
          childDeps({ readFile: reads, readMechanicalFaults: ledgers, print: flatPrint }),
        ),
      ).resolves.toBe(0);
      expect(flatPrint).toHaveBeenCalledWith(
        'build-review record-reduced-coverage: recorded testQuality for lap lap-current.',
      );
      expect(reads.mock.calls.map(([path]) => path)).toEqual([
        join(worktree, '.pipeline', 'build-review.json'),
        join(worktree, '.pipeline', 'build-review.json'),
      ]);
      expect(ledgers).toHaveBeenCalledWith(worktree, undefined);
    });
  });

  it('names a missing root aggregate with the stacked-child hint', async () => {
    // Covers: task:6
    const worktree = join(root, '.worktrees', 'review-rubrics');
    await mkdir(join(worktree, '.pipeline', 'children', '1'), { recursive: true });
    await mkdir(join(worktree, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(
      join(worktree, '.pipeline', 'children', '1', 'build-review.json'),
      JSON.stringify(testQualityAggregate),
    );
    await writeFile(
      join(worktree, '.pipeline', 'children', '2', 'build-review.json'),
      JSON.stringify(testQualityAggregate),
    );
    const print = vi.fn();
    const appendEvent = vi.fn();

    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId: testQualityIdentity.id,
          rationale: 'Known risk',
        },
        deps({
          cwd: root,
          resolveMainRoot: async () => root,
          realpath: async (path: string) => path,
          readFile: undefined,
          print,
          appendEvent,
        }),
      ),
    ).resolves.toBe(1);

    expect(print).toHaveBeenCalledWith(
      "build-review accept: refused for 'review-rubrics'; .pipeline/build-review.json is missing. This feature is stacked; pass --child <k> (children with a build-review aggregate: 1, 2).",
    );
    expect(appendEvent).toHaveBeenCalledWith(worktree, expect.objectContaining({ reason: 'aggregate-unreadable' }));
  });

  it('accepts one current custom finding through the existing operator CLI operation', async () => {
    const declaration = {
      version: 'v1' as const,
      rubricId: 'portablePolicy',
      semanticSkill: 'portable-policy',
      question: 'Does this preserve the portable policy contract?',
      source: 'project' as const,
      resources: ['criteria.md'],
    };
    const stamp = {
      rubric: 'portablePolicy',
      lapId: 'lap-current',
      declaration,
      policy: { version: 'v1' as const, bundleDigest: `sha256:${'c'.repeat(64)}` },
      candidate: { provider: 'codex', model: 'gpt-5.6-sol', effort: 'medium' },
      reviewedInput: { version: 'v1' as const, contentDigest: `sha256:${'d'.repeat(64)}` },
    };
    const references = {
      sourceRegions: [
        {
          path: 'src/widget.ts',
          startLine: 8,
          endLine: 12,
          contentHash: `sha256:${'a'.repeat(64)}`,
          display: 'public boundary',
        },
      ],
    };
    const judged = stampBuildReviewCustomJudgedResult(
      {
        kind: 'custom-findings',
        version: 'v2',
        findings: [
          {
            concernId: 'portable-policy-gap',
            summary: 'The changed boundary lacks compatibility evidence.',
            severity: 'minor',
            evidenceLocations: ['src/widget.ts:8'],
            sourceRegions: references.sourceRegions,
          },
        ],
      },
      stamp,
      references,
    )!;
    const customInput = {
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: {
        testQuality: {
          kind: 'judged' as const,
          rubric: 'testQuality' as const,
          lapId,
          snapshotDigest: 'sha256:snapshot',
          contractVersion: 'v3' as const,
          findings: [],
          verdict: 'PASS' as const,
        },
      },
      customResults: {
        portablePolicy: {
          descriptor: {
            version: 'v1' as const,
            semanticSkill: 'portable-policy',
            declaration,
            installation: { source: 'project' as const },
            effectivePolicy: stamp.policy,
            reviewedInput: stamp.reviewedInput,
            producer: stamp.candidate,
          },
          result: judged,
        },
      },
      currentCustomRubrics: ['portablePolicy'],
    } satisfies BuildReviewAggregateInput;
    const customAggregate = joinBuildReviewRubricOutcomes(customInput);
    const removedFromCurrentCatalog = joinBuildReviewRubricOutcomes({
      ...customInput,
      currentCustomRubrics: [],
    });
    const findingId = judged.findings[0]!.identity.id;

    let reads = 0;
    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId,
          rationale: 'Stale portability risk',
        },
        deps({ readFile: async () => JSON.stringify(++reads === 1 ? customAggregate : removedFromCurrentCatalog) }),
      ),
    ).resolves.toBe(1);
    await expect(
      new BuildReviewDispositionStore(root).list({ version: 'v1', repository: '/main', feature: 'review-rubrics' }),
    ).resolves.toMatchObject({
      ok: true,
      records: [],
    });

    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId,
          rationale: 'Known portability risk',
        },
        deps({ readFile: async () => JSON.stringify(customAggregate) }),
      ),
    ).resolves.toBe(0);

    const stored = await new BuildReviewDispositionStore(root).list({
      version: 'v1',
      repository: '/main',
      feature: 'review-rubrics',
    });
    expect(stored).toMatchObject({
      ok: true,
      records: [expect.objectContaining({ finding: expect.objectContaining({ id: findingId }) })],
    });

    await expect(
      dispatchBuildReviewAccept(
        { kind: 'accept', feature: 'review-rubrics', lapId: 'lap-current', findingId, rationale: 'Repeated risk' },
        deps({ readFile: async () => JSON.stringify(customAggregate) }),
      ),
    ).resolves.toBe(1);
    const afterDuplicate = await new BuildReviewDispositionStore(root).list({
      version: 'v1',
      repository: '/main',
      feature: 'review-rubrics',
    });
    expect(afterDuplicate).toMatchObject({ ok: true, records: [expect.anything()] });
  });

  it('records custom reduced coverage with the declaration and reason derived from the current engine state', async () => {
    const declaration = {
      version: 'v1' as const,
      rubricId: 'portablePolicy',
      semanticSkill: 'portable-policy',
      question: 'Does this preserve the portable policy contract?',
      source: 'project' as const,
      resources: ['criteria.md'],
    };
    const customFailure = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: {
        testQuality: {
          kind: 'judged' as const,
          rubric: 'testQuality' as const,
          lapId,
          snapshotDigest: 'sha256:snapshot',
          contractVersion: 'v3' as const,
          findings: [],
          verdict: 'PASS' as const,
        },
      },
      customResults: {
        portablePolicy: {
          declaration,
          result: {
            kind: 'infrastructure-failure' as const,
            rubric: 'portablePolicy',
            reason: 'policy-load-failed' as const,
            detail: 'policy could not be loaded',
          },
        },
      },
      currentCustomRubrics: ['portablePolicy'],
    } satisfies BuildReviewAggregateInput);
    const command = {
      kind: 'record-reduced-coverage' as const,
      feature: 'review-rubrics',
      lapId: 'lap-current',
      rubric: 'portablePolicy',
      rationale: 'The policy loader is unavailable.',
    };
    const removedFromCurrentCatalog = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: customFailure.results,
      customResults: customFailure.customResults,
      currentCustomRubrics: [],
    });

    await expect(
      dispatchBuildReviewRecordReducedCoverage(command, {
        cwd: '/main',
        isInteractive: true,
        resolveOperator: () => 'local-operator',
        resolveMainRoot: async () => '/main',
        realpath: async (path) => path,
        readFile: async () => JSON.stringify(removedFromCurrentCatalog),
        readMechanicalFaults: async () => 3,
        createStore: () => new BuildReviewDispositionStore(root),
        print: vi.fn(),
        appendEvent: vi.fn(),
      }),
    ).resolves.toBe(1);
    await expect(
      new BuildReviewDispositionStore(root).listReducedCoverage({
        version: 'v1',
        repository: '/main',
        feature: 'review-rubrics',
      }),
    ).resolves.toMatchObject({
      ok: true,
      records: [],
    });

    await expect(
      dispatchBuildReviewRecordReducedCoverage(command, {
        cwd: '/main',
        isInteractive: true,
        resolveOperator: () => 'local-operator',
        resolveMainRoot: async () => '/main',
        realpath: async (path) => path,
        readFile: async () => JSON.stringify(customFailure),
        readMechanicalFaults: async () => 3,
        createStore: () => new BuildReviewDispositionStore(root),
        print: vi.fn(),
        appendEvent: vi.fn(),
      }),
    ).resolves.toBe(0);

    const store = new BuildReviewDispositionStore(root);
    const stored = await store.listReducedCoverage({ version: 'v1', repository: '/main', feature: 'review-rubrics' });
    expect(stored).toMatchObject({
      ok: true,
      records: [expect.objectContaining({ identity: { declaration, reason: 'policy-load-failed' } })],
    });
    await expect(
      dispatchBuildReviewRecordReducedCoverage(command, {
        cwd: '/main',
        isInteractive: true,
        resolveOperator: () => 'local-operator',
        resolveMainRoot: async () => '/main',
        realpath: async (path) => path,
        readFile: async () => JSON.stringify(customFailure),
        readMechanicalFaults: async () => 3,
        createStore: () => store,
        print: vi.fn(),
        appendEvent: vi.fn(),
      }),
    ).resolves.toBe(1);
    await expect(
      store.listReducedCoverage({ version: 'v1', repository: '/main', feature: 'review-rubrics' }),
    ).resolves.toMatchObject({
      ok: true,
      records: [expect.anything()],
    });
  });

  it('refuses a custom reduced-coverage decision when its subject disappears while the effect lease is held', async () => {
    const declaration = {
      version: 'v1' as const,
      rubricId: 'portablePolicy',
      semanticSkill: 'portable-policy',
      question: 'Does this preserve the portable policy contract?',
      source: 'project' as const,
      resources: [],
    };
    const current = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: {
        testQuality: {
          kind: 'judged' as const,
          rubric: 'testQuality' as const,
          lapId,
          snapshotDigest: 'sha256:snapshot',
          contractVersion: 'v3' as const,
          findings: [],
          verdict: 'PASS' as const,
        },
      },
      customResults: {
        portablePolicy: {
          declaration,
          result: {
            kind: 'infrastructure-failure' as const,
            rubric: 'portablePolicy',
            reason: 'policy-load-failed' as const,
            detail: 'policy could not be loaded',
          },
        },
      },
      currentCustomRubrics: ['portablePolicy'],
    } satisfies BuildReviewAggregateInput);
    const noLongerCurrent = joinBuildReviewRubricOutcomes({ ...current, currentCustomRubrics: [] });
    let reads = 0;
    const appendReducedCoverageIfCurrent = vi.fn(async (_input, validate) => {
      expect(await validate([])).toBe(false);
      return { ok: false as const, kind: 'invalid' as const, message: 'the reviewed subject changed' };
    });

    await expect(
      dispatchBuildReviewRecordReducedCoverage(
        {
          kind: 'record-reduced-coverage',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          rubric: 'portablePolicy',
          rationale: 'The loader is unavailable.',
        },
        {
          cwd: '/main',
          isInteractive: true,
          resolveOperator: () => 'local-operator',
          resolveMainRoot: async () => '/main',
          realpath: async (path) => path,
          readFile: async () => JSON.stringify(++reads === 1 ? current : noLongerCurrent),
          readMechanicalFaults: async () => 3,
          createStore: () => ({ appendReducedCoverageIfCurrent }),
          print: vi.fn(),
          appendEvent: vi.fn(),
        },
      ),
    ).resolves.toBe(1);

    expect(appendReducedCoverageIfCurrent).toHaveBeenCalledTimes(1);
  });

  it('names the failed check in the refusal and in its event reason', async () => {
    const refusals: Array<{ readonly reason: string; readonly message: string }> = [];
    const collect = () => {
      let reason = '';
      return {
        appendEvent: (_root: string, event: { type: string; reason?: string }) => {
          reason = event.reason ?? '';
        },
        print: (message: string) => refusals.push({ reason, message }),
      };
    };

    const unreadable = collect();
    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId: testQualityIdentity.id,
          rationale: 'risk',
        },
        deps({ readFile: async () => 'not json', ...unreadable }),
      ),
    ).resolves.toBe(1);

    const staleLap = collect();
    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-previous',
          findingId: testQualityIdentity.id,
          rationale: 'risk',
        },
        deps({ ...staleLap }),
      ),
    ).resolves.toBe(1);

    const unknownFinding = collect();
    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId: 'sha256:unknown',
          rationale: 'risk',
        },
        deps({ ...unknownFinding }),
      ),
    ).resolves.toBe(1);

    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId: testQualityIdentity.id,
          rationale: 'risk',
        },
        deps({ print: vi.fn() }),
      ),
    ).resolves.toBe(0);
    const alreadyAccepted = collect();
    await expect(
      dispatchBuildReviewAccept(
        {
          kind: 'accept',
          feature: 'review-rubrics',
          lapId: 'lap-current',
          findingId: testQualityIdentity.id,
          rationale: 'risk',
        },
        deps({ ...alreadyAccepted }),
      ),
    ).resolves.toBe(1);

    expect(refusals.map(({ reason }) => reason)).toEqual([
      'aggregate-unreadable',
      'requested-lap-not-current',
      'finding-not-current',
      'disposition-store-invalid',
    ]);
    expect(refusals[0]!.message).toContain('.pipeline/build-review.json is malformed (invalid JSON)');
    expect(refusals[1]!.message).toContain("is not the current lap ('lap-current')");
    expect(refusals[2]!.message).toContain('is not a current judged finding');
    expect(refusals[3]!.message).toContain('the disposition store rejected the acceptance');
    expect(new Set(refusals.map(({ message }) => message)).size).toBe(4);
  });
});

describe('build-review findings with current custom rubrics', () => {
  const feature = { version: 'v1' as const, repository: '/main', feature: 'review-rubrics' };
  const declaration = {
    version: 'v1' as const,
    rubricId: 'portablePolicy',
    semanticSkill: 'portable-policy',
    question: 'Does this preserve the portable policy contract?',
    source: 'project' as const,
    resources: ['criteria.md'],
  };
  const stamp = {
    rubric: 'portablePolicy',
    lapId: 'lap-current',
    declaration,
    policy: { version: 'v1' as const, bundleDigest: `sha256:${'c'.repeat(64)}` },
    candidate: { provider: 'codex', model: 'gpt-5.6-sol', effort: 'medium' },
    reviewedInput: { version: 'v1' as const, contentDigest: `sha256:${'d'.repeat(64)}` },
  };
  const references = {
    sourceRegions: [
      {
        path: 'src/widget.ts',
        startLine: 8,
        endLine: 12,
        contentHash: `sha256:${'a'.repeat(64)}`,
        display: 'public boundary',
      },
    ],
  };
  const passingBuiltin = {
    testQuality: {
      kind: 'judged' as const,
      rubric: 'testQuality' as const,
      lapId,
      snapshotDigest: 'sha256:snapshot',
      contractVersion: 'v3' as const,
      findings: [],
      verdict: 'PASS' as const,
    },
  };

  function customJudgedAggregate(
    input: { readonly confidence?: number; readonly severity?: 'critical' | 'major' | 'minor' | 'nit' } = {},
  ) {
    const finding = {
      concernId: 'portable-policy-gap',
      summary: 'The changed boundary lacks compatibility evidence.',
      evidenceLocations: ['src/widget.ts:8'],
      sourceRegions: references.sourceRegions,
      ...(input.severity === undefined ? {} : { severity: input.severity }),
      ...(input.confidence === undefined ? {} : { confidence: input.confidence }),
    };
    const judged = stampBuildReviewCustomJudgedResult(
      {
        kind: 'custom-findings',
        version: 'v2',
        findings: [{ ...finding, severity: input.severity ?? 'minor' }],
      },
      stamp,
      references,
    )!;
    const aggregate = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: passingBuiltin,
      customResults: {
        portablePolicy: {
          descriptor: {
            version: 'v1' as const,
            semanticSkill: 'portable-policy',
            declaration,
            installation: { source: 'project' as const },
            effectivePolicy: stamp.policy,
            reviewedInput: stamp.reviewedInput,
            producer: stamp.candidate,
          },
          result: judged,
        },
      },
      currentCustomRubrics: ['portablePolicy'],
    } satisfies BuildReviewAggregateInput);
    return { aggregate, identity: judged.findings[0]!.identity };
  }

  function findingsDeps(aggregate: unknown, overrides: Record<string, unknown> = {}) {
    return {
      cwd: '/main',
      resolveMainRoot: async () => '/main',
      realpath: async (path: string) => path,
      readFile: async () => JSON.stringify(aggregate),
      createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
      createCaseStore: () => ({ read: async () => ({ ok: true as const, state: { ...refutedCaseStore, cases: [] } }) }),
      readMechanicalFaults: async () => 0,
      ...overrides,
    };
  }

  async function jsonFindings(deps: Record<string, unknown>) {
    const print = vi.fn();
    await expect(
      dispatchBuildReviewFindings({ kind: 'findings', feature: 'review-rubrics', format: 'json' }, { ...deps, print }),
    ).resolves.toBe(0);
    return JSON.parse(print.mock.calls[0]![0] as string) as Record<string, unknown>;
  }

  it('fails the effective verdict on an unresolved custom finding while built-in rubrics pass', async () => {
    const { aggregate, identity } = customJudgedAggregate({ severity: 'minor' });

    const output = await jsonFindings(findingsDeps(aggregate));

    expect(output).toMatchObject({ verdict: 'FAIL', unresolvedFindingIds: [identity.id], acceptedFindingIds: [] });
    expect(output).not.toHaveProperty('uncoveredInfrastructureFailureRubrics');
    expect(output).not.toHaveProperty('uncoveredScopeIncompleteRubrics');
  });

  it('renders the operator disposition of an accepted custom finding', async () => {
    const { aggregate, identity } = customJudgedAggregate();
    const record = {
      version: 'v1' as const,
      feature,
      finding: identity,
      sourceLapId: 'lap-current',
      operator: 'local-operator',
      rationale: 'Known portability risk',
      recordedAt: '2026-09-11T12:00:00.000Z',
    };
    const store = { list: async () => ({ ok: true as const, records: [record] }) };

    const output = await jsonFindings(findingsDeps(aggregate, { createStore: () => store }));

    expect(output).toMatchObject({
      verdict: 'PASS',
      unresolvedFindingIds: [],
      acceptedFindingIds: [identity.id],
      acceptedDispositions: [
        { findingId: identity.id, disposition: { operator: 'local-operator', rationale: 'Known portability risk' } },
      ],
    });
  });

  it('suppresses a custom finding below the floor its own catalog entry declares', async () => {
    const { aggregate, identity } = customJudgedAggregate({ confidence: 60, severity: 'minor' });
    const loadConfig = async () => ({
      ok: true as const,
      warnings: [],
      config: {
        build_review: {
          custom_rubrics: {
            portablePolicy: {
              skill: 'portable-policy',
              enabled: true,
              question: declaration.question,
              min_confidence: 70,
            },
          },
        },
      },
    });

    const output = await jsonFindings(findingsDeps(aggregate, { loadConfig }));

    expect(output).toMatchObject({ verdict: 'PASS', unresolvedFindingIds: [], suppressedFindingIds: [identity.id] });
  });

  // Covers: task:16, task:rem-prd-audit-r16-1, task:rem-prd-audit-r16-2, task:rem-as-built-r16-3
  it('projects threshold and adjudicated advisory findings with their source metadata and renders their local advisory details', async () => {
    const adjudicated = customJudgedAggregate({ severity: 'critical' });
    const thresholdFinding = {
      concernKind: 'test-insensitive',
      summary: 'The minor finding is below the configured threshold.',
      severity: 'minor' as const,
      evidenceLocations: ['test/a.test.ts:1'],
      anchor: finding.anchor,
    };
    const aggregate = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: {
        testQuality: {
          kind: 'judged',
          rubric: 'testQuality',
          lapId,
          snapshotDigest: 'sha256:snapshot',
          contractVersion: 'v4',
          findings: [thresholdFinding],
          verdict: 'FAIL',
        },
      },
      customResults: adjudicated.aggregate.customResults,
      currentCustomRubrics: ['portablePolicy'],
    });
    const thresholdId = canonicalizeBuildReviewFindingIdentity({
      ...thresholdFinding,
      rubric: 'testQuality',
      contractVersion: 'v4',
    })!.id;
    const adjudicatedId = adjudicated.identity.id;
    const state: RemediationCaseStoreState = {
      version: 'v3',
      feature,
      prdWideningCases: [],
      suppressions: [],
      outbox: [],
      cases: [
        {
          id: 'case-advisory',
          domain: 'build_review',
          disposition: 'advisory',
          priority: 'low',
          rationale: 'The reviewer downgraded this finding.',
          confidence: 'high',
          resolution: 'resolved',
          sources: [
            {
              sourceId: `portablePolicy:${adjudicatedId}`,
              outcome: 'advisory',
              recordedAt: '2026-10-23T00:00:00.000Z',
            },
          ],
          effect: { kind: 'none' },
          adjudicatedSeverity: 'nit',
        },
      ],
    };
    const output = await jsonFindings(
      findingsDeps(aggregate, {
        createCaseStore: () => ({ read: async () => ({ ok: true as const, state }) }),
        loadConfig: async () => ({
          ok: true as const,
          warnings: [],
          config: {
            build_review: {
              custom_rubrics: {
                portablePolicy: {
                  skill: 'portable-policy',
                  enabled: true,
                  question: declaration.question,
                  min_severity: 'minor',
                },
              },
              rubrics: { testQuality: { min_severity: 'major' } },
            },
          },
        }),
      }),
    );

    expect(output).toMatchObject({
      advisoryFindings: [
        { id: thresholdId, rubric: 'testQuality', severity: 'minor', threshold: 'major', origin: 'threshold' },
        { id: adjudicatedId, rubric: 'portablePolicy', severity: 'nit', threshold: 'minor', origin: 'adjudicated' },
      ],
    });
    expect(JSON.stringify(output)).not.toContain('The reviewer downgraded this finding.');

    const human = vi.fn();
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        {
          ...findingsDeps(aggregate, {
            createCaseStore: () => ({ read: async () => ({ ok: true as const, state }) }),
            loadConfig: async () => ({
              ok: true as const,
              warnings: [],
              config: {
                build_review: {
                  custom_rubrics: {
                    portablePolicy: {
                      skill: 'portable-policy',
                      enabled: true,
                      question: declaration.question,
                      min_severity: 'minor',
                    },
                  },
                  rubrics: { testQuality: { min_severity: 'major' } },
                },
              },
            }),
          }),
          print: human,
        },
      ),
    ).resolves.toBe(0);

    expect(human).toHaveBeenCalledWith(
      expect.stringContaining(
        `Advisory finding: ${thresholdId}; rubric: testQuality; severity: minor; summary: The minor finding is below the configured threshold.`,
      ),
    );
    expect(human).toHaveBeenCalledWith(
      expect.stringContaining(
        `Advisory finding: ${adjudicatedId}; rubric: portablePolicy; severity: nit; summary: The changed boundary lacks compatibility evidence.; adjudicator rationale: The reviewer downgraded this finding.`,
      ),
    );
  });

  // Covers: task:rem-as-built-rem-as-built-r16-4
  it('reports a carried source attached to an operator-resolved advisory case only as carried', async () => {
    const { aggregate, identity } = customJudgedAggregate({ severity: 'critical' });
    const sourceId = `portablePolicy:${identity.id}`;
    const state: RemediationCaseStoreState = {
      version: 'v3',
      feature,
      prdWideningCases: [],
      suppressions: [],
      outbox: [],
      cases: [
        {
          id: 'case-carried-advisory',
          domain: 'build_review',
          disposition: 'advisory',
          priority: 'low',
          rationale: 'This source was already carried by the operator.',
          confidence: 'high',
          resolution: 'resolved',
          sources: [{ sourceId, outcome: 'carried', recordedAt: '2026-10-23T00:00:00.000Z' }],
          effect: { kind: 'none' },
          adjudicatedSeverity: 'nit',
          operatorResolution: {
            operator: 'release-operator',
            rationale: 'The carried risk remains accepted.',
            resolvedAt: '2026-10-23T01:00:00.000Z',
          },
        },
      ],
    };
    const loadConfig = async () => ({
      ok: true as const,
      warnings: [],
      config: {
        build_review: {
          custom_rubrics: {
            portablePolicy: {
              skill: 'portable-policy',
              enabled: true,
              question: declaration.question,
              min_severity: 'minor',
            },
          },
        },
      },
    });

    const output = await jsonFindings(
      findingsDeps(aggregate, {
        createCaseStore: () => ({ read: async () => ({ ok: true as const, state }) }),
        loadConfig,
      }),
    );

    expect(output).toMatchObject({ carriedSources: [{ sourceId, caseId: 'case-carried-advisory' }] });
    expect(output).not.toHaveProperty('advisoryFindings');

    const human = vi.fn();
    await expect(
      dispatchBuildReviewFindings(
        { kind: 'findings', feature: 'review-rubrics', format: 'human' },
        {
          ...findingsDeps(aggregate, {
            createCaseStore: () => ({ read: async () => ({ ok: true as const, state }) }),
            loadConfig,
          }),
          print: human,
        },
      ),
    ).resolves.toBe(0);

    const humanOutput = human.mock.calls[0]![0] as string;
    expect(humanOutput).toContain(`Carried source: ${sourceId}; case: case-carried-advisory;`);
    expect(humanOutput).not.toContain(`Advisory finding: ${identity.id};`);
  });

  // Covers: task:16, task:rem-prd-audit-r16-1
  it('reads persisted v3 and custom-v1 findings with no severity without creating advisories', async () => {
    const builtin = {
      concernKind: 'test-insensitive',
      summary: 'The legacy finding has no severity.',
      evidenceLocations: ['test/a.test.ts:1'],
      anchor: finding.anchor,
    };
    const custom = customJudgedAggregate({ severity: 'minor' }).aggregate;
    const persisted = structuredClone(
      joinBuildReviewRubricOutcomes({
        ...custom,
        results: {
          testQuality: {
            kind: 'judged',
            rubric: 'testQuality',
            lapId,
            snapshotDigest: 'sha256:snapshot',
            contractVersion: 'v3',
            findings: [builtin],
            verdict: 'FAIL',
          },
        },
      }),
    );
    const customResult = persisted.customResults!.portablePolicy!.result;
    if (customResult.kind !== 'judged') throw new Error('expected a persisted custom judged result');
    delete (customResult.findings[0] as { severity?: unknown }).severity;
    const aggregate = parseBuildReviewAggregate(persisted)!;

    const output = await jsonFindings(findingsDeps(aggregate));

    expect([
      output.verdict,
      Object.hasOwn(output, 'advisoryFindingIds'),
      Object.hasOwn(output, 'advisoryFindings'),
    ]).toEqual(['FAIL', false, false]);
  });

  it('reports an exhausted custom infrastructure failure and fails the effective verdict', async () => {
    const aggregate = joinBuildReviewRubricOutcomes({
      lapId,
      snapshotDigest: 'sha256:snapshot',
      results: passingBuiltin,
      customResults: {
        portablePolicy: {
          declaration,
          result: {
            kind: 'infrastructure-failure' as const,
            rubric: 'portablePolicy',
            reason: 'policy-load-failed' as const,
            detail: 'policy could not be loaded',
          },
        },
      },
      currentCustomRubrics: ['portablePolicy'],
    } satisfies BuildReviewAggregateInput);

    const output = await jsonFindings(findingsDeps(aggregate, { readMechanicalFaults: async () => 3 }));

    expect(output).toMatchObject({
      verdict: 'FAIL',
      exhaustedMechanicalFaults: [
        { rubric: 'portablePolicy', cause: 'policy-load-failed', diagnostic: 'policy could not be loaded' },
      ],
    });
    await expect(
      jsonFindings(findingsDeps(aggregate, { readMechanicalFaults: async () => 2 })),
    ).resolves.not.toHaveProperty('exhaustedMechanicalFaults');
  });
});

describe('build-review resolve-case', () => {
  const feature = { version: 'v1' as const, repository: '/main', feature: 'review-rubrics' };

  async function openCaseStore(root: string, child?: ChildId) {
    const caseStore = new RemediationCaseStore(root, feature, { child });
    await caseStore.mutate(async (state) => ({
      value: undefined,
      nextState: {
        ...state,
        cases: [
          {
            id: 'case-open',
            domain: 'build_review',
            disposition: 'act',
            priority: 'high',
            rationale: 'Missing behavioral coverage.',
            confidence: 'high',
            resolution: 'open',
            sources: [{ sourceId: 'testQuality:finding-1', outcome: 'acted', recordedAt: '2026-10-22T12:00:00.000Z' }],
            effect: { id: 'effect-open', kind: 'action', status: 'reserved' },
          },
        ],
      },
    }));
    return caseStore;
  }

  function command(child?: string) {
    return {
      kind: 'resolve-case' as const,
      feature: 'review-rubrics',
      caseId: 'case-open',
      rationale: 'Accepted for this release.',
      ...(child === undefined ? {} : { child }),
    };
  }

  function deps(caseStore: RemediationCaseStore, overrides: Record<string, unknown> = {}) {
    return {
      cwd: '/main',
      isInteractive: true,
      resolveOperator: () => 'local-operator',
      resolveMainRoot: async () => '/main',
      realpath: async (path: string) => path,
      createCaseStore: () => caseStore,
      print: vi.fn(),
      now: () => new Date('2026-10-22T13:00:00.000Z'),
      ...overrides,
    };
  }

  it('resolves an open remediation case for a verified interactive operator', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-resolve-case-'));
    const caseStore = await openCaseStore(root);
    const print = vi.fn();
    const eventPath = join(root, '.pipeline', 'events.jsonl');
    await writeFile(eventPath, '{"type":"existing"}\n');

    try {
      const result = await dispatchBuildReviewResolveCase(command(), deps(caseStore, { print }));
      const stored = await caseStore.read();

      expect({ result, stored, events: await readFile(eventPath, 'utf8'), output: print.mock.calls }).toMatchObject({
        result: 0,
        stored: {
          ok: true,
          state: {
            cases: [
              {
                id: 'case-open',
                resolution: 'resolved',
                operatorResolution: {
                  operator: 'local-operator',
                  rationale: 'Accepted for this release.',
                  resolvedAt: '2026-10-22T13:00:00.000Z',
                },
                sources: [
                  { sourceId: 'testQuality:finding-1', outcome: 'acted', recordedAt: '2026-10-22T12:00:00.000Z' },
                ],
                effect: { id: 'effect-open', kind: 'action', status: 'failed', diagnostic: 'Resolved by operator.' },
              },
            ],
            outbox: [
              {
                eventId: expect.any(String),
                occurredAt: '2026-10-22T13:00:00.000Z',
                event: {
                  type: 'remediation_case_operator_resolved',
                  eventId: expect.any(String),
                  feature: 'review-rubrics',
                  caseId: 'case-open',
                  sourceIds: ['testQuality:finding-1'],
                },
              },
            ],
          },
        },
        events: '{"type":"existing"}\n',
        output: [['build-review resolve-case: resolved case-open.']],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('writes only the requested child case store', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-resolve-case-child-'));
    await openCaseStore(root);
    const child = await openCaseStore(root, parseChildId(1)!);
    const flatBefore = await readFile(remediationCaseStorePath(root), 'utf8');

    try {
      await expect(
        dispatchBuildReviewResolveCase(
          command('1'),
          deps(child, {
            createCaseStore: (_worktree: string, _feature: unknown, selectedChild?: number) => {
              expect(selectedChild).toBe(1);
              return child;
            },
          }),
        ),
      ).resolves.toBe(0);

      expect({
        flat: await readFile(remediationCaseStorePath(root), 'utf8'),
        child: await child.read(),
      }).toMatchObject({
        flat: flatBefore,
        child: { ok: true, state: { cases: [{ resolution: 'resolved' }] } },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses invalid operator requests without changing the case store', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-resolve-case-refusal-'));
    const caseStore = await openCaseStore(root);
    const before = await readFile(remediationCaseStorePath(root), 'utf8');
    const print = vi.fn();

    try {
      const results = await Promise.all([
        dispatchBuildReviewResolveCase(command(), deps(caseStore, { isInteractive: false, print })),
        dispatchBuildReviewResolveCase(command(), deps(caseStore, { resolveOperator: () => undefined, print })),
        dispatchBuildReviewResolveCase({ ...command(), rationale: '   ' }, deps(caseStore, { print })),
        dispatchBuildReviewResolveCase({ ...command(), caseId: 'unknown-case' }, deps(caseStore, { print })),
        dispatchBuildReviewResolveCase(
          command(),
          deps(new RemediationCaseStore(root, { ...feature, feature: 'other-feature' }), { print }),
        ),
      ]);

      expect({
        results,
        after: await readFile(remediationCaseStorePath(root), 'utf8'),
        messages: print.mock.calls.flat(),
      }).toMatchObject({
        results: [1, 1, 1, 1, 1],
        after: before,
        messages: expect.arrayContaining([
          expect.stringContaining('interactive terminal'),
          expect.stringContaining('non-empty rationale'),
          expect.stringContaining('unknown case'),
          expect.stringContaining('feature mismatch'),
        ]),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses an already resolved case and a lease timeout without changing the store', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-resolve-case-locked-'));
    const caseStore = await openCaseStore(root);
    const print = vi.fn();

    try {
      await expect(dispatchBuildReviewResolveCase(command(), deps(caseStore, { print }))).resolves.toBe(0);
      const resolved = await readFile(remediationCaseStorePath(root), 'utf8');
      const lock: ConductStateLease = {
        acquire: async () => ({ ok: false, kind: 'timeout', message: 'case store remains held' }),
      };
      const lockedStore = new RemediationCaseStore(root, feature, { lock });
      const outcomes = await Promise.all([
        dispatchBuildReviewResolveCase(command(), deps(caseStore, { print })),
        dispatchBuildReviewResolveCase({ ...command(), caseId: 'other-case' }, deps(lockedStore, { print })),
      ]);

      expect({
        outcomes,
        after: await readFile(remediationCaseStorePath(root), 'utf8'),
        messages: print.mock.calls.flat(),
      }).toMatchObject({
        outcomes: [1, 1],
        after: resolved,
        messages: expect.arrayContaining([
          expect.stringContaining('already resolved'),
          expect.stringContaining('lock-timeout'),
        ]),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// Covers: task:3, task:6
describe('build-review findings CLI lap-limited advisories', () => {
  it('lists only a post-limit major sibling as a lap-limit advisory while the critical finding remains blocking', async () => {
    const caseRead = vi.spyOn(RemediationCaseStore.prototype, 'read').mockResolvedValue({
      ok: true,
      state: { ...refutedCaseStore, cases: [] },
    });
    const limitedLapId = parseBuildReviewLapId('lap-limited')!;
    const qualityFinding = {
      concernKind: 'primitive-obsession',
      summary: 'Raw string state permits invalid domain values.',
      severity: 'critical',
      evidenceLocations: ['src/a.ts:8'],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/a.ts', contentHash: `sha256:${'b'.repeat(64)}`, display: 'state model' },
      },
    } satisfies BuildReviewFinding;
    const majorFinding = {
      ...qualityFinding,
      summary: 'The transition leaves a reachable invalid state.',
      severity: 'major' as const,
      evidenceLocations: ['src/major.ts:8'],
      anchor: {
        rubric: 'implementationQuality' as const,
        locus: { path: 'src/major.ts', contentHash: `sha256:${'c'.repeat(64)}`, display: 'transition guard' },
      },
    } satisfies BuildReviewFinding;
    const aggregate = joinBuildReviewRubricOutcomes({
      lapId: limitedLapId,
      snapshotDigest: 'sha256:limited',
      results: {
        testQuality: { kind: 'skipped', rubric: 'testQuality', reason: 'disabled' },
        implementationQuality: {
          kind: 'judged',
          rubric: 'implementationQuality',
          lapId: limitedLapId,
          snapshotDigest: 'sha256:limited',
          contractVersion: 'v4',
          findings: [qualityFinding, majorFinding],
          verdict: 'FAIL',
        },
      },
      blockingLapLimits: [
        { rubric: 'implementationQuality', blockingLaps: 2, limit: 2, postLimitMinSeverity: 'critical' },
      ],
    });
    const majorId = canonicalizeBuildReviewFindingIdentity({
      ...majorFinding,
      rubric: 'implementationQuality',
      contractVersion: 'v4',
    })!.id;
    const root = await mkdtemp(join(process.env.TMPDIR!, 'build-review-findings-lap-limit-'));
    const worktree = join(root, '.worktrees', 'review-rubrics');
    await mkdir(join(worktree, '.pipeline'), { recursive: true });
    await writeFile(join(worktree, '.pipeline', 'build-review.json'), JSON.stringify(aggregate));
    const json = vi.fn();
    const human = vi.fn();
    const deps = {
      cwd: root,
      resolveMainRoot: async () => root,
      realpath: async (path: string) => path,
      readFile: async (path: string) => readFile(path, 'utf8'),
      createStore: () => ({ list: async () => ({ ok: true as const, records: [] }), append: vi.fn() }),
      readKickbackGateEntry: async () => undefined,
    };

    try {
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', format: 'json' },
          { ...deps, print: json },
        ),
      ).resolves.toBe(0);
      await expect(
        dispatchBuildReviewFindings(
          { kind: 'findings', feature: 'review-rubrics', format: 'human' },
          { ...deps, print: human },
        ),
      ).resolves.toBe(0);

      expect(JSON.parse(json.mock.calls[0]![0] as string)).toMatchObject({
        verdict: 'FAIL',
        advisoryFindings: [
          {
            id: majorId,
            rubric: 'implementationQuality',
            severity: 'major',
            origin: 'lap-limit',
            blockingLaps: 2,
            limit: 2,
          },
        ],
      });
      expect(human.mock.calls[0]![0]).toContain(
        `Advisory finding: ${majorId}; rubric: implementationQuality; severity: major; origin: lap-limit (blocked 2 of 2 laps)`,
      );
    } finally {
      caseRead.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });
});
