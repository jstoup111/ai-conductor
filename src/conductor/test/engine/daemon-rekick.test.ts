// Covers: task:8, task:9, task:12, task:29
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile, readFile, access, chmod, link } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';

import {
  clearHaltForResume,
  admitVerifiedRebaseRecoveries,
  consumeResumeAuthorizations,
  evaluateRebaseRecoveryHalt,
  validateRebaseRecoveryAdmission,
  recoverEpisodeHalts,
  resolveHaltRetention,
  rekickSweep,
  resumeRebaseFirst,
  hasRebaseInProgress,
  abortRebase,
  clearOrphanedUnmergedIndex,
  clearMarker,
  clearRetryableHaltMarker,
  listHaltedWorktrees,
  readHaltReason,
  type RekickSweepDeps,
  HALT_MARKER,
  HALT_CLEARED_MARKER,
  REKICK_SENTINEL,
} from '../../src/engine/daemon-rekick.js';
import {
  clearRebaseRecoveryHaltIfGeneration,
  isOperatorActionHalt,
  readHaltClass,
  readRebaseRecoveryHaltGeneration,
  reconcileInterruptedRebaseRecoveryHaltClaims,
  writeHaltMarker,
  type HaltDisposition,
} from '../../src/engine/halt-marker.js';
import { readKickbackLedger } from '../../src/engine/kickback-ledger.js';
import { join as pjoin } from 'node:path';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { Conductor } from '../../src/engine/conductor.js';
import type { ConductState, StepName } from '../../src/types/index.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import { makeRunFeature, type FeatureRunnerDeps, type WorktreeOutcome } from '../../src/engine/daemon-runner.js';
import type { BacklogItem } from '../../src/engine/daemon.js';
import { readVerdict } from '../../src/engine/gate-verdicts.js';
import { emitAcceptedScopedReplayAssignment } from '../../src/engine/rebase.js';
import { readState, writeState } from '../../src/engine/state.js';
import { checkAndAutoPark } from '../../src/engine/daemon-auto-park.js';
import {
  isOperatorParked,
  __resetResolveCacheForTests,
  reconcileStrandedParkMarkers,
  writeOperatorPark,
} from '../../src/engine/park-marker.js';
import { initTestRepo } from '../fixtures/git-repo.js';
import { createProtectedArtifactSeal } from '../../src/engine/protected-artifact-seal.js';
import { FullSuiteVerifier } from '../../src/engine/full-suite-verifier.js';
import type { ConductorEvent } from '../../src/types/events.js';
import { persistPrdAuditVerdict } from '../../src/engine/prd-audit-verdict-store.js';
import { persistFixtureProjectedRemediationPlan } from './remediation-plan-fixtures.js';
import { forwardedFeatureOf } from '../../src/engine/event-persister.js';
import { withGitArgvShim } from './n1-golden-shared.js';

const fsFailures = vi.hoisted(() => ({
  readError: undefined as Error | undefined,
  renameError: undefined as Error | undefined,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const error = fsFailures.readError;
      if (error) {
        fsFailures.readError = undefined;
        throw error;
      }
      return actual.readFile(...args);
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      const error = fsFailures.renameError;
      if (error) {
        fsFailures.renameError = undefined;
        throw error;
      }
      return actual.rename(...args);
    },
  };
});

const execFileAsync = promisify(execFileCb);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);

describe('consumeResumeAuthorizations', () => {
  const gateEntry = {
    count: 1,
    cumulative: 5,
    treeHash: null,
    lastReason: 'cap',
    priorVerdict: false,
    resolvedBefore: 0,
    capEvidence: { gate: 'build_review', consumed: 5, limit: 5, latestReason: 'cap', haltGeneration: 'g1' },
    resumeAuthorization: { adjustmentId: 'a1', haltGeneration: 'g1', consumed: false },
  };

  async function seed(
    entry: Record<string, unknown> = gateEntry,
    gate = 'build_review',
  ): Promise<{ root: string; worktree: string }> {
    const root = await mkdtemp(join(tmpdir(), 'kickback-resume-'));
    const worktree = join(root, 'feature');
    await mkdir(join(worktree, '.pipeline'), { recursive: true });
    await writeKickbackLedger(worktree, { version: 1, gates: { [gate]: entry } } as never);
    return { root, worktree };
  }

  const base = (worktree: string, over: Record<string, unknown>) => ({
    listHaltedWorktrees: async () => ['feature'],
    worktreePath: () => worktree,
    isOperatorParked: async () => false,
    readLiveHaltClass: async () => 'needs-human',
    readLiveHaltGeneration: async () => 'g1',
    clearHalt: async () => 'confirmed' as const,
    ...over,
  });

  it('clears the halt first and consumes the authorization only after a confirmed clear', async () => {
    const { root, worktree } = await seed();
    try {
      const trace: string[] = [];
      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            clearHalt: async () => {
              const ledger = await readKickbackLedger(worktree);
              // The authorization is still unconsumed while the clear is running:
              // a `partial` clear must be able to leave it untouched.
              expect(ledger.gates.build_review.resumeAuthorization?.consumed).toBe(false);
              trace.push('clear');
              return 'confirmed' as const;
            },
            emit: async () => {
              trace.push('event');
            },
          }) as never,
        ),
      ).resolves.toEqual(['feature']);
      expect(trace).toEqual(['clear', 'event']);
      expect((await readKickbackLedger(worktree)).gates.build_review.resumeAuthorization?.consumed).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads and consumes the active child ledger rather than a flat authorization', async () => {
    const { root, worktree } = await seed();
    try {
      const child = 2 as import('../../src/engine/child-context.js').ChildId;
      await mkdir(join(worktree, '.pipeline', 'children', '2'), { recursive: true });
      await writeFile(
        join(worktree, '.pipeline', 'children', '2', 'kickback-ledger.json'),
        JSON.stringify({ version: 1, gates: { build_review: gateEntry } }),
      );

      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            resolveActiveChild: async () => ({
              kind: 'active',
              child,
              position: child,
              isLeaf: true,
              branch: 'feat/feature',
            }),
          }) as never,
        ),
      ).resolves.toEqual(['feature']);

      expect((await readKickbackLedger(worktree)).gates.build_review.resumeAuthorization?.consumed).toBe(false);
      expect((await readKickbackLedger(worktree, child)).gates.build_review.resumeAuthorization?.consumed).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads the active child ledger when stack repair is pending', async () => {
    const { root, worktree } = await seed();
    try {
      const child = 2 as import('../../src/engine/child-context.js').ChildId;
      await mkdir(join(worktree, '.pipeline', 'children', '2'), { recursive: true });
      await writeFile(
        join(worktree, '.pipeline', 'children', '2', 'kickback-ledger.json'),
        JSON.stringify({ version: 1, gates: { build_review: gateEntry } }),
      );

      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            resolveActiveChild: async () => ({
              kind: 'repair-pending',
              child,
              position: child,
              isLeaf: true,
              branch: 'feat/feature',
              repairChildren: [1],
            }),
          }) as never,
        ),
      ).resolves.toEqual(['feature']);

      expect((await readKickbackLedger(worktree)).gates.build_review.resumeAuthorization?.consumed).toBe(false);
      expect((await readKickbackLedger(worktree, child)).gates.build_review.resumeAuthorization?.consumed).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps a restack authorization in the cursor leaf ledger while a routed host is repairing', async () => {
    const { root, worktree } = await seed();
    try {
      const host = 1 as import('../../src/engine/child-context.js').ChildId;
      const leaf = 3 as import('../../src/engine/child-context.js').ChildId;
      await writeFile(join(worktree, '.pipeline', 'kickback-ledger.json'), JSON.stringify({ version: 1, gates: {} }));
      await mkdir(join(worktree, '.pipeline', 'children', '1'), { recursive: true });
      await mkdir(join(worktree, '.pipeline', 'children', '3'), { recursive: true });
      const restackEntry = {
        ...gateEntry,
        capEvidence: { gate: 'restack', consumed: 5, limit: 5, latestReason: 'cap', haltGeneration: 'g1' },
      };
      await writeFile(
        join(worktree, '.pipeline', 'children', '3', 'kickback-ledger.json'),
        JSON.stringify({ version: 1, gates: { restack: restackEntry } }),
      );
      await writeFile(
        join(worktree, '.pipeline', 'children', '1', 'kickback-ledger.json'),
        JSON.stringify({
          version: 1,
          gates: {
            restack: {
              ...restackEntry,
              resumeAuthorization: { adjustmentId: 'host', haltGeneration: 'g1', consumed: false },
            },
          },
        }),
      );

      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            readLiveHaltClass: async () => 'needs-human',
            resolveActiveChild: async () => ({
              kind: 'repair-pending',
              child: leaf,
              position: leaf,
              isLeaf: true,
              branch: 'feat/feature',
              repairChildren: [host],
              routedRepair: { child: host, roundId: 'r1' as import('../../src/engine/routing/route-types.js').RoundId },
            }),
          }) as never,
        ),
      ).resolves.toEqual(['feature']);

      expect((await readKickbackLedger(worktree, leaf)).gates.restack.resumeAuthorization?.consumed).toBe(true);
      expect((await readKickbackLedger(worktree, host)).gates.restack.resumeAuthorization?.consumed).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('retains the halt with an unconsumed authorization when the clear reports partial', async () => {
    const { root, worktree } = await seed();
    try {
      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            clearHalt: async () => 'partial' as const,
          }) as never,
        ),
      ).resolves.toEqual([]);
      expect((await readKickbackLedger(worktree)).gates.build_review.resumeAuthorization?.consumed).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("retains the halt when the live class is not the gate's recoverable cap halt", async () => {
    const { root, worktree } = await seed();
    try {
      let cleared = false;
      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            readLiveHaltClass: async () => 'kickback-cap',
            clearHalt: async () => {
              cleared = true;
              return 'confirmed' as const;
            },
          }) as never,
        ),
      ).resolves.toEqual([]);
      expect(cleared).toBe(false);
      expect((await readKickbackLedger(worktree)).gates.build_review.resumeAuthorization?.consumed).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('accepts a remediation gate whose live halt class is kickback-cap', async () => {
    const { root, worktree } = await seed(
      {
        ...gateEntry,
        laps: 1,
        capEvidence: { gate: 'prd_audit', consumed: 1, limit: 1, latestReason: 'lap cap', haltGeneration: 'g1' },
      },
      'prd_audit',
    );
    try {
      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            readLiveHaltClass: async () => 'kickback-cap\n',
          }) as never,
        ),
      ).resolves.toEqual(['feature']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("leaves a processed (already shipped) feature's authorization unconsumed", async () => {
    const { root, worktree } = await seed();
    try {
      let cleared = false;
      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            isProcessed: async () => true,
            clearHalt: async () => {
              cleared = true;
              return 'confirmed' as const;
            },
          }) as never,
        ),
      ).resolves.toEqual([]);
      expect(cleared).toBe(false);
      expect((await readKickbackLedger(worktree)).gates.build_review.resumeAuthorization?.consumed).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('retains an operator-parked feature before it reads the ledger', async () => {
    const { root, worktree } = await seed();
    try {
      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            isOperatorParked: async () => true,
          }) as never,
        ),
      ).resolves.toEqual([]);
      expect((await readKickbackLedger(worktree)).gates.build_review.resumeAuthorization?.consumed).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('retains a stale-generation authorization', async () => {
    const { root, worktree } = await seed({
      ...gateEntry,
      resumeAuthorization: { adjustmentId: 'a1', haltGeneration: 'g0', consumed: false },
    });
    try {
      let cleared = false;
      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            clearHalt: async () => {
              cleared = true;
              return 'confirmed' as const;
            },
          }) as never,
        ),
      ).resolves.toEqual([]);
      expect(cleared).toBe(false);
      expect((await readKickbackLedger(worktree)).gates.build_review.resumeAuthorization?.consumed).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('retains a prd-audit cap halt without a raise authorization', async () => {
    const { root, worktree } = await seed(
      {
        ...gateEntry,
        laps: 1,
        capEvidence: { gate: 'prd_audit', consumed: 1, limit: 1, latestReason: 'lap cap', haltGeneration: 'g1' },
        resumeAuthorization: undefined,
      },
      'prd_audit',
    );
    try {
      let cleared = false;
      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            readLiveHaltClass: async () => 'kickback-cap',
            clearHalt: async () => {
              cleared = true;
              return 'confirmed' as const;
            },
          }) as never,
        ),
      ).resolves.toEqual([]);
      expect(cleared).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('retains an authorization when a newer same-class halt replaced its cap marker', async () => {
    const { root, worktree } = await seed();
    try {
      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            readLiveHaltGeneration: async () => 'g2',
          }) as never,
        ),
      ).resolves.toEqual([]);
      expect((await readKickbackLedger(worktree)).gates.build_review.resumeAuthorization?.consumed).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('consumes the authorization bound to the live halt and leaves stale sibling authorizations untouched', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kickback-resume-matching-generation-'));
    const worktree = join(root, 'feature');
    try {
      await mkdir(join(worktree, '.pipeline'), { recursive: true });
      await writeKickbackLedger(worktree, {
        version: 1,
        gates: {
          prd_audit: {
            ...gateEntry,
            capEvidence: { gate: 'prd_audit', consumed: 1, limit: 1, latestReason: 'cap', haltGeneration: 'g0' },
            resumeAuthorization: { adjustmentId: 'a0', haltGeneration: 'g0', consumed: false },
          },
          architecture_review_as_built: {
            ...gateEntry,
            capEvidence: {
              gate: 'architecture_review_as_built',
              consumed: 1,
              limit: 1,
              latestReason: 'cap',
              haltGeneration: 'g1',
            },
            resumeAuthorization: { adjustmentId: 'a1', haltGeneration: 'g1', consumed: false },
          },
        },
      } as never);
      const logs: string[] = [];
      const clearHalt = vi.fn(async () => 'confirmed' as const);

      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            readLiveHaltClass: async () => 'kickback-cap',
            readLiveHaltGeneration: async () => 'g1',
            clearHalt,
            log: (message: string) => {
              logs.push(message);
            },
          }) as never,
        ),
      ).resolves.toEqual(['feature']);

      expect(clearHalt).toHaveBeenCalledTimes(1);
      const ledger = await readKickbackLedger(worktree);
      expect(ledger.gates.prd_audit.resumeAuthorization?.consumed).toBe(false);
      expect(ledger.gates.architecture_review_as_built.resumeAuthorization?.consumed).toBe(true);
      expect(logs).toContainEqual(expect.stringContaining('kickback-budget feature: prd_audit authorization is stale'));
      expect(logs).toContainEqual(expect.stringContaining('bound to generation g0 rather than live generation g1'));
      expect(logs).toContainEqual(expect.stringContaining('was not consumed'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not clear a kickback-cap halt when only build_review matches its generation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kickback-resume-class-mismatch-'));
    const worktree = join(root, 'feature');
    try {
      await mkdir(join(worktree, '.pipeline'), { recursive: true });
      await writeKickbackLedger(worktree, {
        version: 1,
        gates: {
          build_review: gateEntry,
          prd_audit: {
            ...gateEntry,
            capEvidence: { gate: 'prd_audit', consumed: 1, limit: 1, latestReason: 'cap', haltGeneration: 'g0' },
            resumeAuthorization: { adjustmentId: 'a0', haltGeneration: 'g0', consumed: false },
          },
        },
      } as never);
      const clearHalt = vi.fn(async () => 'confirmed' as const);

      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            readLiveHaltClass: async () => 'kickback-cap',
            readLiveHaltGeneration: async () => 'g1',
            clearHalt,
          }) as never,
        ),
      ).resolves.toEqual([]);

      expect(clearHalt).not.toHaveBeenCalled();
      const ledger = await readKickbackLedger(worktree);
      expect(ledger.gates.build_review.resumeAuthorization?.consumed).toBe(false);
      expect(ledger.gates.prd_audit.resumeAuthorization?.consumed).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not clear when no authorization matches the live halt generation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kickback-resume-no-generation-match-'));
    const worktree = join(root, 'feature');
    try {
      await mkdir(join(worktree, '.pipeline'), { recursive: true });
      await writeKickbackLedger(worktree, {
        version: 1,
        gates: {
          prd_audit: {
            ...gateEntry,
            capEvidence: { gate: 'prd_audit', consumed: 1, limit: 1, latestReason: 'cap', haltGeneration: 'g0' },
            resumeAuthorization: { adjustmentId: 'a0', haltGeneration: 'g0', consumed: false },
          },
          architecture_review_as_built: {
            ...gateEntry,
            capEvidence: {
              gate: 'architecture_review_as_built',
              consumed: 1,
              limit: 1,
              latestReason: 'cap',
              haltGeneration: 'g2',
            },
            resumeAuthorization: { adjustmentId: 'a2', haltGeneration: 'g2', consumed: false },
          },
        },
      } as never);
      const clearHalt = vi.fn(async () => 'confirmed' as const);

      await expect(
        consumeResumeAuthorizations(
          base(worktree, {
            readLiveHaltClass: async () => 'kickback-cap',
            readLiveHaltGeneration: async () => 'g1',
            clearHalt,
          }) as never,
        ),
      ).resolves.toEqual([]);

      expect(clearHalt).not.toHaveBeenCalled();
      const ledger = await readKickbackLedger(worktree);
      expect(ledger.gates.prd_audit.resumeAuthorization?.consumed).toBe(false);
      expect(ledger.gates.architecture_review_as_built.resumeAuthorization?.consumed).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not let an authorization from one remediation gate clear another gate's cap halt", async () => {
    const { root, worktree } = await seed(
      {
        ...gateEntry,
        capEvidence: {
          gate: 'architecture_review_as_built',
          consumed: 1,
          limit: 1,
          latestReason: 'cap',
          haltGeneration: 'g1',
        },
      },
      'prd_audit',
    );
    try {
      await expect(
        consumeResumeAuthorizations(base(worktree, { readLiveHaltClass: async () => 'kickback-cap' }) as never),
      ).resolves.toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  async function runGrowthRemediation(
    worktree: string,
    options: { requested: number; added: number; effectiveGrowthCap: number },
  ): Promise<{ kind: string; target?: string; detail?: string; haltClass?: string }> {
    const planPath = join(worktree, '.docs', 'plans', 'feature.md');
    const criteria = Array.from({ length: options.requested }, (_, index) => `S2.${index + 1}`);
    const authoredTasks = Array.from({ length: 10 }, (_, index) => `### Task ${index + 1}: authored work ${index + 1}`);
    const priorRemediationTasks = Array.from(
      { length: options.added },
      (_, index) => `### Task rem-prior-${index + 1}: prior remediation ${index + 1}`,
    );
    await mkdir(join(worktree, '.docs', 'plans'), { recursive: true });
    await mkdir(join(worktree, '.docs', 'stories'), { recursive: true });
    await writeFile(planPath, [...authoredTasks, ...priorRemediationTasks].join('\n'));
    await writeFile(join(worktree, '.pipeline', 'engine-state.json'), JSON.stringify({ activePlanPath: planPath }));
    await writeFile(
      join(worktree, '.docs', 'stories', 'feature.md'),
      [
        '# Stories',
        '',
        '## Story 2: remediation',
        '',
        '#### Happy Path',
        ...criteria.map((criterion) => `- Given ${criterion}, when repaired, then it holds.`),
      ].join('\n'),
    );
    await persistPrdAuditVerdict(
      worktree,
      {
        complete: true,
        judgment: {
          version: 'v1',
          criterionJudgments: criteria.map((criterion, index) => ({
            criterion: { storyId: '2', ordinal: index + 1 },
            criterionId: criterion,
            grade: 'FIXABLE' as const,
            evidence: `Missing ${criterion} behavior`,
            rationale: `Fixture repair for ${criterion}.`,
            requirementAssociations: [],
            evidenceTaskIds: [String(index + 1)],
            ownerTaskId: String(index + 1),
          })),
          noOwnerObservations: [],
        },
        diagnostics: [],
        recordedDispositions: [],
      },
      { attemptId: 'growth-remediation-fixture', codeStamp: null },
    );

    const conductor = new Conductor({
      stateFilePath: join(worktree, '.pipeline', 'conduct-state.json'),
      stepRunner: {
        run: async (_step, _state, options) => {
          await persistFixtureProjectedRemediationPlan(
            worktree,
            options,
            criteria.map((criterion) => ({
              id: criterion,
              disposition: 'build',
              category: null,
              rationale: `Repair ${criterion}.`,
              tasks: [{ id: `rem-${criterion.toLowerCase()}`, title: `Repair ${criterion}` }],
            })),
          );
          return { success: true };
        },
      },
      events: new ConductorEventEmitter(),
      projectRoot: worktree,
      mode: 'auto',
      daemon: true,
      verifyArtifacts: false,
      maxRetries: 1,
      config: { prd_audit: { max_remediation_laps: 1, max_appended_tasks: 10, max_appended_ratio: 1 } } as never,
    });
    return (
      conductor as unknown as {
        planRemediation: (
          state: ConductState,
          steps: typeof ALL_STEPS,
          dispatchContext: string,
          hintSource: { source: string; evidence: Array<{ gate: StepName; evidenceFile: string }> },
        ) => Promise<{ kind: string; target?: string; detail?: string; haltClass?: string }>;
      }
    ).planRemediation(
      { session_started_at: Date.now() - 1_000, feature_desc: 'feature' } as ConductState,
      ALL_STEPS,
      'prd audit blocked',
      { source: 'prd-audit', evidence: [{ gate: 'prd_audit', evidenceFile: '.pipeline/prd-audit.md' }] },
    );
  }

  async function seedGrowthRaisedHalt(
    worktree: string,
    options: { added: number; effectiveGrowthCap: number },
  ): Promise<void> {
    await mkdir(join(worktree, '.pipeline'), { recursive: true });
    await writeKickbackLedger(worktree, {
      version: 1,
      effectiveGrowthCap: options.effectiveGrowthCap,
      growth: { authored: 10, added: options.added, byGate: { prd_audit: options.added } },
      gates: {
        prd_audit: {
          count: 0,
          cumulative: 0,
          laps: 0,
          treeHash: null,
          lastReason: 'growth cap',
          priorVerdict: false,
          resolvedBefore: 0,
          capEvidence: {
            gate: 'prd_audit',
            allowance: 'growth',
            consumed: options.added,
            limit: 10,
            latestReason: 'growth cap',
            haltGeneration: 'g1',
          },
          resumeAuthorization: { adjustmentId: 'raise-1', haltGeneration: 'g1', consumed: false },
        },
      },
    });
    await writeFile(join(worktree, HALT_MARKER), 'growth cap\nKickback halt generation: g1\n');
    await writeFile(join(worktree, '.pipeline', 'HALT.class'), 'kickback-cap\n');
  }

  function authorizationDeps(
    worktree: string,
    events: ConductorEvent[],
  ): Parameters<typeof consumeResumeAuthorizations>[0] {
    return {
      listHaltedWorktrees: async () => ['feature'],
      worktreePath: () => worktree,
      isOperatorParked: async () => false,
      readLiveHaltClass: async () => readFile(join(worktree, '.pipeline', 'HALT.class'), 'utf8'),
      readLiveHaltGeneration: async () => {
        const marker = await readFile(join(worktree, HALT_MARKER), 'utf8');
        return /^Kickback halt generation: ([^\s]+)$/m.exec(marker)?.[1] ?? '';
      },
      clearHalt: async () => {
        await clearMarker(worktree);
        return 'confirmed';
      },
      emit: async (_slug, event) => {
        events.push(event);
      },
    };
  }

  it('clears a growth-raised halt through the authorization boundary and appends all six fixes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'growth-raised-rekick-'));
    const worktree = join(root, 'feature');
    try {
      await seedGrowthRaisedHalt(worktree, { added: 6, effectiveGrowthCap: 12 });
      const events: ConductorEvent[] = [];

      await expect(consumeResumeAuthorizations(authorizationDeps(worktree, events))).resolves.toEqual(['feature']);
      expect(
        await access(join(worktree, HALT_MARKER)).then(
          () => false,
          () => true,
        ),
      ).toBe(true);
      expect((await readKickbackLedger(worktree)).gates.prd_audit.resumeAuthorization?.consumed).toBe(true);
      expect(events).toEqual([{ type: 'halt_cleared', cause: 'kickback-budget' }]);

      await expect(
        runGrowthRemediation(worktree, { requested: 6, added: 6, effectiveGrowthCap: 12 }),
      ).resolves.toMatchObject({ kind: 'route', target: 'build' });
      const plan = await readFile(join(worktree, '.docs', 'plans', 'feature.md'), 'utf8');
      expect([...plan.matchAll(/^\*\*Criterion:\*\* S2\.\d+$/gm)]).toHaveLength(6);
      expect(
        await access(join(worktree, HALT_MARKER)).then(
          () => true,
          () => false,
        ),
      ).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('retains a new growth halt at BUILD when a one-task raise still leaves two requested fixes over budget', async () => {
    const root = await mkdtemp(join(tmpdir(), 'growth-raised-rekick-'));
    const worktree = join(root, 'feature');
    try {
      await seedGrowthRaisedHalt(worktree, { added: 10, effectiveGrowthCap: 11 });
      const events: ConductorEvent[] = [];
      await expect(consumeResumeAuthorizations(authorizationDeps(worktree, events))).resolves.toEqual(['feature']);

      const outcome = await runGrowthRemediation(worktree, { requested: 2, added: 10, effectiveGrowthCap: 11 });
      expect(outcome).toMatchObject({ kind: 'route', target: 'build' });
      const pending = await readKickbackLedger(worktree);
      expect(pending.pendingRepair).toMatchObject({
        charges: { prd_audit: { laps: 1, growth: 2 } },
        taskIds: ['rem-prd-audit-rem-s2.1', 'rem-prd-audit-rem-s2.2'],
      });

      const statePath = join(worktree, '.pipeline', 'conduct-state.json');
      await writeState(statePath, {
        ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
        build: 'pending',
        session_started_at: Date.now() - 1_000,
        run_started_at: Date.now() - 1_000,
        feature_desc: 'feature',
      });
      const build = vi.fn(async () => ({ success: true }));
      await new Conductor({
        stateFilePath: statePath,
        projectRoot: worktree,
        events: new ConductorEventEmitter(),
        mode: 'auto',
        daemon: true,
        resume: true,
        fromStep: 'build',
        verifyArtifacts: false,
        config: { prd_audit: { max_remediation_laps: 1, max_appended_tasks: 10, max_appended_ratio: 1 } } as never,
        stepRunner: { run: async (step) => (step === 'build' ? build() : { success: true }) },
      }).run();

      expect(build).not.toHaveBeenCalled();
      const nextEvidence = (await readKickbackLedger(worktree)).gates.prd_audit.capEvidence!;
      expect(nextEvidence).toMatchObject({ allowance: 'growth', consumed: 10, limit: 11 });
      expect(nextEvidence.haltGeneration).not.toBe('g1');
      await expect(readFile(join(worktree, HALT_MARKER), 'utf8')).resolves.toContain(
        `Kickback halt generation: ${nextEvidence.haltGeneration}`,
      );

      await expect(consumeResumeAuthorizations(authorizationDeps(worktree, events))).resolves.toEqual([]);
      expect(
        await access(join(worktree, HALT_MARKER)).then(
          () => true,
          () => false,
        ),
      ).toBe(true);
      expect(events).toEqual([{ type: 'halt_cleared', cause: 'kickback-budget' }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('clearHaltForResume', () => {
  it('repairs the presentation before removing the marker and supersedes the record', async () => {
    const trace: string[] = [];
    const result = await clearHaltForResume({
      worktreePath: '/wt',
      slug: 'feature',
      clearMarker: async () => {
        trace.push('marker');
      },
      resolvePrUrl: async () => 'https://example/pr/1',
      cleanupPresentation: async () => {
        trace.push('presentation');
        return 'confirmed';
      },
      resolveCommittedRecord: async () => {
        trace.push('record');
      },
    });
    expect(result).toBe('confirmed');
    expect(trace).toEqual(['presentation', 'record', 'marker']);
  });

  it('reports partial and leaves the marker in place when presentation repair fails', async () => {
    const trace: string[] = [];
    const result = await clearHaltForResume({
      worktreePath: '/wt',
      slug: 'feature',
      clearMarker: async () => {
        trace.push('marker');
      },
      resolvePrUrl: async () => 'https://example/pr/1',
      cleanupPresentation: async () => 'partial',
      resolveCommittedRecord: async () => {
        trace.push('record');
      },
    });
    expect(result).toBe('partial');
    expect(trace).toEqual([]);
  });

  it('confirms when the feature has no PR to repair', async () => {
    const trace: string[] = [];
    const result = await clearHaltForResume({
      worktreePath: '/wt',
      slug: 'feature',
      clearMarker: async () => {
        trace.push('marker');
      },
      resolvePrUrl: async () => undefined,
      cleanupPresentation: async () => {
        trace.push('presentation');
        return 'confirmed';
      },
    });
    expect(result).toBe('confirmed');
    expect(trace).toEqual(['marker']);
  });

  it('retains the marker when the committed record cannot be superseded', async () => {
    const result = await clearHaltForResume({
      worktreePath: '/wt',
      slug: 'feature',
      clearMarker: async () => {},
      resolveCommittedRecord: async () => {
        throw new Error('no record');
      },
    });
    expect(result).toBe('partial');
  });

  it('retains the marker when committed-record supersession reports a typed failure', async () => {
    const trace: string[] = [];
    const logs: string[] = [];
    const result = await clearHaltForResume({
      worktreePath: '/wt',
      slug: 'feature',
      clearMarker: async () => {
        trace.push('marker');
      },
      resolveCommittedRecord: async () => ({ kind: 'failed', reason: 'EISDIR: illegal operation' }),
      log: (message) => {
        logs.push(message);
      },
    });
    expect(result).toBe('partial');
    expect(trace).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('halt record not superseded');
    expect(logs[0]).toContain('EISDIR: illegal operation');
  });
});

// ── Pure sweep core (injected primitives — no real git) ───────────────────────

interface Trace {
  events: string[];
  cleared: Set<string>;
}

function fakeDeps(opts: {
  halted: string[];
  rebasing?: Set<string>;
  abortFails?: Set<string>;
  clearFails?: Set<string>;
  lastRekickSha?: Map<string, string>;
  isProcessed?: (slug: string) => Promise<boolean>;
  warned?: Set<string>;
  isOperatorParked?: (slug: string) => Promise<boolean>;
  markRekicked?: (slug: string, sha: string) => Promise<void>;
  readHaltClass?: (slug: string) => Promise<HaltDisposition>;
}): { deps: RekickSweepDeps; trace: Trace } {
  const trace: Trace = { events: [], cleared: new Set() };
  const warned = opts.warned ?? new Set<string>();
  const deps: RekickSweepDeps = {
    listHaltedWorktrees: async () => opts.halted,
    readHaltReason: async (slug) => `reason:${slug}`,
    hasRebaseInProgress: async (slug) => {
      trace.events.push(`hasRebaseInProgress:${slug}`);
      return opts.rebasing?.has(slug) ?? false;
    },
    abortRebase: async (slug) => {
      trace.events.push(`abort:${slug}`);
      if (opts.abortFails?.has(slug)) throw new Error('abort failed');
    },
    clearMarker: async (slug) => {
      trace.events.push(`clear:${slug}`);
      if (opts.clearFails?.has(slug)) throw new Error('clear failed');
      trace.cleared.add(slug);
    },
    lastRekickSha: opts.lastRekickSha ?? new Map(),
    log: (m) => trace.events.push(`log:${m}`),
    ...(opts.isProcessed
      ? {
          isProcessed: async (slug: string) => {
            trace.events.push(`isProcessed:${slug}`);
            return opts.isProcessed!(slug);
          },
        }
      : {}),
    ...(opts.isOperatorParked ? { isOperatorParked: opts.isOperatorParked } : {}),
    ...(opts.markRekicked ? { markRekicked: opts.markRekicked } : {}),
    ...(opts.readHaltClass
      ? {
          readHaltClass: async (slug: string) => {
            trace.events.push(`readHaltClass:${slug}`);
            return opts.readHaltClass!(slug);
          },
        }
      : {}),
    hasWarned: async (slug) => warned.has(slug),
    markWarned: async (slug) => {
      warned.add(slug);
    },
  };
  return { deps, trace };
}

describe('engine/daemon-rekick — rekickSweep (FR-7/FR-9)', () => {
  it('clears an orphaned unmerged index (no rebase in progress) before clearing the marker, and logs the paths', async () => {
    const { deps, trace } = fakeDeps({ halted: ['orphan'] });
    deps.clearOrphanedUnmergedIndex = async (slug) => {
      trace.events.push(`reset:${slug}`);
      return ['src/a.ts', 'src/b.ts'];
    };

    await expect(rekickSweep(deps, SHA_B)).resolves.toEqual({ cleared: ['orphan'], skipped: [] });
    expect(trace.events).toContain('log:re-kick orphan: cleared orphaned unmerged index (src/a.ts, src/b.ts)');
    expect(trace.events.indexOf('reset:orphan')).toBeLessThan(trace.events.indexOf('clear:orphan'));
    expect(trace.events).not.toContain('abort:orphan');
  });

  it('never resets the index of a worktree whose rebase is really in progress', async () => {
    const { deps, trace } = fakeDeps({ halted: ['mid-rebase'], rebasing: new Set(['mid-rebase']) });
    deps.clearOrphanedUnmergedIndex = async (slug) => {
      trace.events.push(`reset:${slug}`);
      return ['src/a.ts'];
    };

    await expect(rekickSweep(deps, SHA_B)).resolves.toEqual({ cleared: ['mid-rebase'], skipped: [] });
    expect(trace.events).toContain('abort:mid-rebase');
    expect(trace.events).not.toContain('reset:mid-rebase');
  });

  it('leaves the marker intact and skips when the orphaned-index reset fails', async () => {
    const { deps, trace } = fakeDeps({ halted: ['stuck'] });
    deps.clearOrphanedUnmergedIndex = async () => {
      throw new Error('reset refused');
    };

    await expect(rekickSweep(deps, SHA_B)).resolves.toEqual({ cleared: [], skipped: ['stuck'] });
    expect(trace.events).not.toContain('clear:stuck');
    expect(trace.events).toContain(
      'log:re-kick stuck: unmerged-index reset FAILED (reset refused); leaving marker intact',
    );
  });

  it('clears every halted worktree and records the triggering SHA', async () => {
    const last = new Map<string, string>();
    const { deps, trace } = fakeDeps({ halted: ['a', 'b', 'c'], lastRekickSha: last });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.cleared.sort()).toEqual(['a', 'b', 'c']);
    expect([...trace.cleared].sort()).toEqual(['a', 'b', 'c']);
    expect(last.get('a')).toBe(SHA_B);
    expect(last.get('c')).toBe(SHA_B);
  });

  it('persists a cleared slug only after its marker clear resolves', async () => {
    const trace: string[] = [];
    const { deps } = fakeDeps({
      halted: ['clear-me'],
      markRekicked: async (slug, sha) => {
        trace.push(`record:${slug}:${sha}`);
      },
    });
    const originalClear = deps.clearMarker;
    deps.clearMarker = async (slug) => {
      await originalClear(slug);
      trace.push(`clear:${slug}`);
    };

    await expect(rekickSweep(deps, SHA_B)).resolves.toEqual({ cleared: ['clear-me'], skipped: [] });
    expect(trace).toEqual(['clear:clear-me', `record:clear-me:${SHA_B}`]);
  });

  it.each(['abort', 'clear'] as const)('does not persist a slug whose %s path fails', async (failure) => {
    const recorded: string[] = [];
    const { deps } = fakeDeps({
      halted: ['broken'],
      rebasing: failure === 'abort' ? new Set(['broken']) : undefined,
      abortFails: failure === 'abort' ? new Set(['broken']) : undefined,
      clearFails: failure === 'clear' ? new Set(['broken']) : undefined,
      markRekicked: async (slug) => {
        recorded.push(slug);
      },
    });

    await expect(rekickSweep(deps, SHA_B)).resolves.toEqual({ cleared: [], skipped: ['broken'] });
    expect(recorded).toEqual([]);
  });

  it('logs a failed durable write and continues sweeping siblings', async () => {
    const { deps, trace } = fakeDeps({
      halted: ['bad-record', 'good-record'],
      markRekicked: async (slug) => {
        if (slug === 'bad-record') throw new Error('disk full');
      },
    });

    await expect(rekickSweep(deps, SHA_B)).resolves.toEqual({
      cleared: ['bad-record', 'good-record'],
      skipped: [],
    });
    expect(deps.lastRekickSha.get('bad-record')).toBe(SHA_B);
    expect(deps.lastRekickSha.get('good-record')).toBe(SHA_B);
    expect(trace.events.some((event) => event.includes('bad-record') && event.includes('durable record anomaly'))).toBe(
      true,
    );
  });

  it('aborts an in-progress rebase BEFORE clearing the marker', async () => {
    const { deps, trace } = fakeDeps({ halted: ['r'], rebasing: new Set(['r']) });
    await rekickSweep(deps, SHA_B);
    const abortIdx = trace.events.indexOf('abort:r');
    const clearIdx = trace.events.indexOf('clear:r');
    expect(abortIdx).toBeGreaterThanOrEqual(0);
    expect(clearIdx).toBeGreaterThan(abortIdx);
  });

  it('a FAILED abort leaves the marker intact (no clear, no sentinel)', async () => {
    const last = new Map<string, string>();
    const { deps, trace } = fakeDeps({
      halted: ['r'],
      rebasing: new Set(['r']),
      abortFails: new Set(['r']),
      lastRekickSha: last,
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.cleared).toEqual([]);
    expect(res.skipped).toEqual(['r']);
    expect(trace.cleared.has('r')).toBe(false); // clearMarker never called
    expect(last.has('r')).toBe(false); // not recorded → a later advance still re-kicks
  });

  it('a non-halted worktree is simply not in the list (untouched)', async () => {
    const { deps, trace } = fakeDeps({ halted: [] });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.cleared).toEqual([]);
    expect(trace.events.filter((e) => e.startsWith('clear:'))).toEqual([]);
  });

  it('FR-9: a worktree already re-kicked at this SHA is skipped', async () => {
    const last = new Map<string, string>([['x', SHA_B]]);
    const { deps, trace } = fakeDeps({ halted: ['x'], lastRekickSha: last });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.skipped).toEqual(['x']);
    expect(res.cleared).toEqual([]);
    expect(trace.cleared.has('x')).toBe(false);
  });

  it('FR-9: a later SHA advance re-kicks the still-halted feature again', async () => {
    const last = new Map<string, string>([['x', SHA_B]]);
    const { deps } = fakeDeps({ halted: ['x'], lastRekickSha: last });
    const res = await rekickSweep(deps, SHA_C);
    expect(res.cleared).toEqual(['x']);
    expect(last.get('x')).toBe(SHA_C);
  });

  it.each(['needs-human', 'rebase-recovery', 'plan-gap', 'protected-artifact', 'unclassified'] as const)(
    'a %s halt has no retry side effects across base advances',
    async (disposition) => {
      const last = new Map<string, string>();
      const { deps, trace } = fakeDeps({
        halted: ['h'],
        lastRekickSha: last,
        rebasing: new Set(['h']),
        readHaltClass: async () => disposition,
      });

      const first = await rekickSweep(deps, SHA_B);
      const second = await rekickSweep(deps, SHA_C);

      expect(first).toEqual({ cleared: [], skipped: ['h'] });
      expect(second).toEqual({ cleared: [], skipped: ['h'] });
      expect(trace.events.some((e) => e.startsWith('hasRebaseInProgress:'))).toBe(false);
      expect(trace.events.some((e) => e.startsWith('abort:'))).toBe(false);
      expect(trace.events.some((e) => e.startsWith('clear:'))).toBe(false);
      expect(trace.cleared).toEqual(new Set());
      expect(last.has('h')).toBe(false);
      const skipLogs = trace.events.filter((e) => e.startsWith('log:') && e.includes('h') && e.includes(disposition));
      expect(skipLogs).toHaveLength(2);
    },
  );

  // Covers: task:1
  it('retains rebase-recovery across base advance, episode-end, progress and dispatch retry, and kickback authorization', async () => {
    const { deps, trace } = fakeDeps({
      halted: ['rebase'],
      readHaltClass: async () => 'rebase-recovery',
    });
    await expect(rekickSweep(deps, SHA_B)).resolves.toEqual({ cleared: [], skipped: ['rebase'] });

    const episodeClears: string[] = [];
    await expect(
      recoverEpisodeHalts({
        stampedHalts: async () => ['rebase'],
        readHaltClass: async () => 'rebase-recovery',
        clearMarker: async (slug) => {
          episodeClears.push(slug);
        },
      }),
    ).resolves.toEqual([]);

    // Both daemon retry admission boundaries use this shared operator-action
    // predicate before a progress retry or before clearing for dispatch.
    expect(isOperatorActionHalt('rebase-recovery')).toBe(true);
    await expect(resolveHaltRetention(async () => 'needs-human')).resolves.toMatchObject({ retained: true });
    await expect(resolveHaltRetention(async () => 'unknown-future-class')).resolves.toMatchObject({ retained: true });
    expect(episodeClears).toEqual([]);
    expect(trace.cleared).toEqual(new Set());

    const root = await mkdtemp(join(tmpdir(), 'rebase-recovery-auth-'));
    const worktree = join(root, 'feature');
    await mkdir(join(worktree, '.pipeline'), { recursive: true });
    await writeKickbackLedger(worktree, {
      version: 1,
      gates: {
        build_review: {
          count: 1,
          cumulative: 5,
          treeHash: null,
          lastReason: 'cap',
          priorVerdict: false,
          resolvedBefore: 0,
          capEvidence: { gate: 'build_review', consumed: 5, limit: 5, latestReason: 'cap', haltGeneration: 'g1' },
          resumeAuthorization: { adjustmentId: 'a1', haltGeneration: 'g1', consumed: false },
        },
      },
    } as never);
    try {
      const clearHalt = vi.fn(async () => 'confirmed' as const);
      await expect(
        consumeResumeAuthorizations({
          listHaltedWorktrees: async () => ['feature'],
          worktreePath: () => worktree,
          isOperatorParked: async () => false,
          readLiveHaltClass: async () => 'rebase-recovery',
          readLiveHaltGeneration: async () => 'g1',
          clearHalt,
        } as never),
      ).resolves.toEqual([]);
      expect(clearHalt).not.toHaveBeenCalled();
      expect((await readKickbackLedger(worktree)).gates.build_review.resumeAuthorization?.consumed).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('a mechanical-classified halt clears normally and the log line names the halt class', async () => {
    const last = new Map<string, string>();
    const { deps, trace } = fakeDeps({
      halted: ['m'],
      lastRekickSha: last,
      readHaltClass: async () => 'mechanical',
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.cleared).toEqual(['m']);
    expect(trace.cleared.has('m')).toBe(true);
    expect(last.get('m')).toBe(SHA_B);
    const logLine = trace.events.find((e) => e.startsWith('log:') && e.includes('m') && e.includes('mechanical'));
    expect(logLine).toBeDefined();
  });

  it('applies the exhaustive halt disposition matrix through the real sweep', async () => {
    const expectedActionByDisposition = {
      'needs-human': 'retain',
      'plan-gap': 'retain',
      'protected-artifact': 'retain',
      'rebase-recovery': 'retain',
      unclassified: 'retain',
      mechanical: 'retry',
      'kickback-cap': 'retain',
      'over-scope': 'retain',
      'stack-tip-diverged': 'retain',
      legacy: 'retry',
    } satisfies Record<HaltDisposition, 'retain' | 'retry'>;

    const matrix = Object.entries(expectedActionByDisposition);
    const retryable = matrix.filter(([, action]) => action === 'retry').map(([disposition]) => disposition);
    const retained = matrix.filter(([, action]) => action === 'retain').map(([disposition]) => disposition);
    const isMatrixDisposition = (disposition: string): disposition is HaltDisposition =>
      Object.hasOwn(expectedActionByDisposition, disposition);
    const last = new Map<string, string>();
    const { deps, trace } = fakeDeps({
      halted: matrix.map(([disposition]) => disposition),
      lastRekickSha: last,
      readHaltClass: async (slug) => {
        if (!isMatrixDisposition(slug)) throw new Error(`unexpected disposition: ${slug}`);
        return slug;
      },
    });

    const first = await rekickSweep(deps, SHA_B);

    expect(first).toEqual({ cleared: retryable, skipped: retained });
    expect([...trace.cleared]).toEqual(retryable);
    expect(trace.events.filter((event) => event.startsWith('clear:'))).toEqual(
      retryable.map((disposition) => `clear:${disposition}`),
    );
    for (const disposition of retryable) {
      expect(last.get(disposition)).toBe(SHA_B);
    }
    for (const disposition of retained) {
      expect(last.has(disposition)).toBe(false);
    }

    const second = await rekickSweep(deps, SHA_B);

    expect(second).toEqual({ cleared: [], skipped: matrix.map(([disposition]) => disposition) });
    expect(trace.events.filter((event) => event.startsWith('clear:'))).toEqual(
      retryable.map((disposition) => `clear:${disposition}`),
    );
    for (const [disposition, action] of matrix) {
      const dispositionLogs = trace.events.filter((event) => event.startsWith('log:') && event.includes(disposition));
      expect(dispositionLogs).toHaveLength(action === 'retain' ? 2 : 1);
    }
  });

  it('no readHaltClass dep at all still clears the slug normally (backward-compat)', async () => {
    const last = new Map<string, string>();
    const { deps } = fakeDeps({ halted: ['n'], lastRekickSha: last });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.cleared).toEqual(['n']);
    expect(last.get('n')).toBe(SHA_B);
  });

  it('a mechanical-classified slug already re-kicked at SHA X is still skipped by the FR-9 per-SHA guard', async () => {
    const last = new Map<string, string>([['m', SHA_B]]);
    const { deps, trace } = fakeDeps({
      halted: ['m'],
      lastRekickSha: last,
      readHaltClass: async () => 'mechanical',
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.skipped).toEqual(['m']);
    expect(res.cleared).toEqual([]);
    expect(trace.cleared.has('m')).toBe(false);
  });

  it('operator-parked AND needs-human: park check fires first, readHaltClass is never called', async () => {
    const last = new Map<string, string>();
    let classCalled = false;
    const { deps, trace } = fakeDeps({
      halted: ['h'],
      lastRekickSha: last,
      isOperatorParked: async () => true,
      readHaltClass: async () => {
        classCalled = true;
        return 'needs-human';
      },
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.skipped).toEqual(['h']);
    expect(classCalled).toBe(false);
    expect(trace.events.some((e) => e.startsWith('readHaltClass:'))).toBe(false);
    const logLine = trace.events.find((e) => e.startsWith('log:') && e.includes('operator-parked'));
    expect(logLine).toBeDefined();
  });

  it('processed AND mechanical: processed check fires before classification', async () => {
    const { deps, trace } = fakeDeps({
      halted: ['shipped'],
      isProcessed: async () => true,
      readHaltClass: async () => 'mechanical',
    });

    const res = await rekickSweep(deps, SHA_B);

    expect(res).toEqual({ cleared: [], skipped: ['shipped'] });
    expect(trace.events.some((e) => e.startsWith('readHaltClass:'))).toBe(false);
    expect(trace.events.some((e) => e.startsWith('clear:'))).toBe(false);
  });

  it.each(['mechanical', 'legacy'] as const)(
    'the once-per-SHA guard remains authoritative for %s halts',
    async (disposition) => {
      const last = new Map<string, string>([['retryable', SHA_B]]);
      const { deps, trace } = fakeDeps({
        halted: ['retryable'],
        lastRekickSha: last,
        readHaltClass: async () => disposition,
      });

      const res = await rekickSweep(deps, SHA_B);

      expect(res).toEqual({ cleared: [], skipped: ['retryable'] });
      expect(trace.events.some((e) => e.startsWith('hasRebaseInProgress:'))).toBe(false);
      expect(trace.events.some((e) => e.startsWith('clear:'))).toBe(false);
      expect(last.get('retryable')).toBe(SHA_B);
    },
  );

  it('a per-worktree clear error is isolated; the sweep continues', async () => {
    const { deps } = fakeDeps({ halted: ['a', 'bad', 'c'], clearFails: new Set(['bad']) });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.cleared.sort()).toEqual(['a', 'c']);
    expect(res.skipped).toEqual(['bad']);
  });

  it('isProcessed=true → slug is skipped entirely, no abort/clear work, one-time skip log', async () => {
    const { deps, trace } = fakeDeps({
      halted: ['shipped-slug'],
      isProcessed: async () => true,
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.skipped).toEqual(['shipped-slug']);
    expect(res.cleared).toEqual([]);
    expect(trace.events.some((e) => e.startsWith('hasRebaseInProgress:'))).toBe(false);
    expect(trace.events.some((e) => e.startsWith('abort:'))).toBe(false);
    expect(trace.events.some((e) => e.startsWith('clear:'))).toBe(false);
    expect(trace.events.some((e) => e.includes('skipping re-kick') && e.includes('shipped-slug'))).toBe(true);
  });

  it('isProcessed=false → behavior byte-identical to the no-isProcessed sweep', async () => {
    const last = new Map<string, string>();
    const { deps, trace } = fakeDeps({
      halted: ['a', 'b'],
      lastRekickSha: last,
      isProcessed: async () => false,
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.cleared.sort()).toEqual(['a', 'b']);
    expect(res.skipped).toEqual([]);
    expect(trace.events.some((e) => e.startsWith('clear:'))).toBe(true);
  });

  it('isProcessed throws → treated as NOT processed (fail-open), error logged, sweep continues', async () => {
    const last = new Map<string, string>();
    const { deps, trace } = fakeDeps({
      halted: ['a', 'boom'],
      lastRekickSha: last,
      isProcessed: async (slug) => {
        if (slug === 'boom') throw new Error('isProcessed exploded');
        return false;
      },
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.cleared.sort()).toEqual(['a', 'boom']);
    expect(res.skipped).toEqual([]);
    expect(trace.events.some((e) => e.includes('boom') && e.toLowerCase().includes('isprocessed'))).toBe(true);
  });

  it('warn-once: the skip log for the same slug does not repeat on a second poll at a different SHA', async () => {
    const warned = new Set<string>();
    const { deps: deps1, trace: trace1 } = fakeDeps({
      halted: ['shipped'],
      isProcessed: async () => true,
      warned,
    });
    await rekickSweep(deps1, SHA_B);
    expect(trace1.events.some((e) => e.includes('skipping re-kick'))).toBe(true);

    const { deps: deps2, trace: trace2 } = fakeDeps({
      halted: ['shipped'],
      isProcessed: async () => true,
      warned,
    });
    await rekickSweep(deps2, SHA_C);
    expect(trace2.events.some((e) => e.includes('skipping re-kick'))).toBe(false);
  });

  // ── operator-park: skip ordered FIRST, ahead of isProcessed and SHA guard ──

  it('operator-parked slug → skipped, no abort/clear/sentinel, log line present', async () => {
    const { deps, trace } = fakeDeps({
      halted: ['parked-slug'],
      isOperatorParked: async () => true,
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.skipped).toEqual(['parked-slug']);
    expect(res.cleared).toEqual([]);
    expect(trace.events.some((e) => e.startsWith('hasRebaseInProgress:'))).toBe(false);
    expect(trace.events.some((e) => e.startsWith('abort:'))).toBe(false);
    expect(trace.events.some((e) => e.startsWith('clear:'))).toBe(false);
    expect(trace.events.some((e) => e === 'log:re-kick parked-slug: skipped — operator-parked')).toBe(true);
  });

  it('operator-parked slug with isProcessed also true → isProcessed is never called (ordering)', async () => {
    const { deps, trace } = fakeDeps({
      halted: ['parked-slug'],
      isOperatorParked: async () => true,
      isProcessed: async () => true,
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.skipped).toEqual(['parked-slug']);
    expect(trace.events.some((e) => e.startsWith('isProcessed:'))).toBe(false);
  });

  it('operator-parked slug is skipped across multiple sweeps at different SHAs; no lastRekickSha set', async () => {
    const last = new Map<string, string>();
    const { deps } = fakeDeps({
      halted: ['parked-slug'],
      lastRekickSha: last,
      isOperatorParked: async () => true,
    });
    const res1 = await rekickSweep(deps, SHA_B);
    expect(res1.skipped).toEqual(['parked-slug']);
    expect(last.has('parked-slug')).toBe(false);

    const res2 = await rekickSweep(deps, SHA_C);
    expect(res2.skipped).toEqual(['parked-slug']);
    expect(last.has('parked-slug')).toBe(false);
  });

  it('one slug parked + one slug halted → parked slug skipped, halted slug cleared, in one sweep', async () => {
    const { deps, trace } = fakeDeps({
      halted: ['parked-a', 'halted-b'],
      isOperatorParked: async (slug) => slug === 'parked-a',
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.skipped).toEqual(['parked-a']);
    expect(res.cleared).toEqual(['halted-b']);
    expect(trace.events.some((e) => e === 'clear:halted-b')).toBe(true);
    expect(trace.events.some((e) => e === 'clear:parked-a')).toBe(false);
  });

  it('isOperatorParked throws for one slug → that slug is skipped with an anomaly log, sibling still cleared', async () => {
    const { deps, trace } = fakeDeps({
      halted: ['boom-slug', 'halted-b'],
      isOperatorParked: async (slug) => {
        if (slug === 'boom-slug') throw new Error('parked-check exploded');
        return false;
      },
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.skipped).toEqual(['boom-slug']);
    expect(res.cleared).toEqual(['halted-b']);
    expect(trace.events.some((e) => e === 'clear:halted-b')).toBe(true);
    expect(trace.events.some((e) => e === 'clear:boom-slug')).toBe(false);
    expect(trace.events.some((e) => e.includes('boom-slug') && e.toLowerCase().includes('anomaly'))).toBe(true);
  });

  // ── FR-5 regression: operator-park must never weaken existing guards ──────

  it('FR-5 regression: mixed sweep — parked sibling untouched, un-parked sibling clears normally in one pass', async () => {
    const last = new Map<string, string>();
    const { deps, trace } = fakeDeps({
      halted: ['parked-a', 'halted-b'],
      lastRekickSha: last,
      isOperatorParked: async (slug) => slug === 'parked-a',
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.skipped).toEqual(['parked-a']);
    expect(res.cleared).toEqual(['halted-b']);
    expect(trace.cleared.has('parked-a')).toBe(false);
    expect(trace.cleared.has('halted-b')).toBe(true);
    expect(last.has('parked-a')).toBe(false);
    expect(last.get('halted-b')).toBe(SHA_B);
  });

  it('FR-5 regression: no parked slugs — sweep output is byte-identical to the pre-park sweep', async () => {
    const last = new Map<string, string>();
    const { deps, trace } = fakeDeps({
      halted: ['a', 'b', 'c'],
      lastRekickSha: last,
      isOperatorParked: async () => false,
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.cleared.sort()).toEqual(['a', 'b', 'c']);
    expect(res.skipped).toEqual([]);
    expect([...trace.cleared].sort()).toEqual(['a', 'b', 'c']);
    expect(last.get('a')).toBe(SHA_B);
    expect(last.get('b')).toBe(SHA_B);
    expect(last.get('c')).toBe(SHA_B);
  });

  it('FR-5 regression: SHA guard still applies to an un-parked slug already re-kicked at this SHA', async () => {
    const last = new Map<string, string>([['b', SHA_B]]);
    const { deps, trace } = fakeDeps({
      halted: ['a', 'b'],
      lastRekickSha: last,
      isOperatorParked: async () => false,
    });
    const res = await rekickSweep(deps, SHA_B);
    // 'a' is not yet recorded at SHA_B, so it clears; 'b' was already re-kicked
    // at SHA_B and the SHA guard skips it — the parked check does not bypass this.
    expect(res.cleared).toEqual(['a']);
    expect(res.skipped).toEqual(['b']);
    expect(trace.cleared.has('b')).toBe(false);
  });

  it('FR-5 regression: isOperatorParked undefined behaves identically to today (backward-compat)', async () => {
    const last = new Map<string, string>([['b', SHA_B]]);
    const { deps, trace } = fakeDeps({
      halted: ['a', 'b'],
      lastRekickSha: last,
      // no isOperatorParked at all
    });
    const res = await rekickSweep(deps, SHA_B);
    expect(res.cleared).toEqual(['a']);
    expect(res.skipped).toEqual(['b']);
    expect(trace.cleared.has('b')).toBe(false);
  });
});

// ── Real fs/git primitives (isolated repos) ───────────────────────────────────

describe('engine/daemon-rekick — real primitives (isolated repo)', () => {
  let base: string;
  let dir: string;
  async function git(...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args]);
    return stdout.trim();
  }
  async function fileExists(p: string): Promise<boolean> {
    return access(p).then(
      () => true,
      () => false,
    );
  }

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'rekick-prim-'));
    dir = join(base, 'wt-halted');
    await mkdir(dir, { recursive: true });
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  // Build a repo with a real conflicting rebase paused mid-flight.
  async function repoWithPausedRebase(): Promise<void> {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 0;\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    await git('checkout', '-b', 'feature/foo');
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 1; // branch\n');
    await git('add', '.');
    await git('commit', '-m', 'branch');
    await git('checkout', 'main');
    await writeFile(join(dir, 'generated.txt'), 'base generated\n');
    await git('add', 'generated.txt');
    await git('commit', '-m', 'base generated');
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 2; // base\n');
    await git('add', '.');
    await git('commit', '-m', 'base');
    await git('checkout', 'feature/foo');
    await git('rebase', 'main').catch(() => undefined); // stops at conflict
  }

  it('hasRebaseInProgress: true mid-rebase, false after abort', async () => {
    await repoWithPausedRebase();
    expect(await hasRebaseInProgress(dir)).toBe(true);
    await abortRebase(dir);
    expect(await hasRebaseInProgress(dir)).toBe(false);
  });

  it('hasRebaseInProgress: false on a clean repo', async () => {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await writeFile(join(dir, 'README.md'), '# x\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    expect(await hasRebaseInProgress(dir)).toBe(false);
  });

  it('clearOrphanedUnmergedIndex resets unmerged paths left with no rebase state and reports them', async () => {
    // A rebase that succeeds but whose autostash pop conflicts: git exits 0,
    // removes the rebase state, and leaves the index unmerged.
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await writeFile(join(dir, 'f.txt'), 'init\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    await git('checkout', '-b', 'feature/foo');
    await writeFile(join(dir, 'g.txt'), 'branch\n');
    await git('add', '.');
    await git('commit', '-m', 'branch');
    await git('checkout', 'main');
    await writeFile(join(dir, 'f.txt'), 'base\n');
    await git('commit', '-am', 'base');
    await git('checkout', 'feature/foo');
    await writeFile(join(dir, 'f.txt'), 'dirty\n');
    await git('rebase', '--autostash', 'main');
    expect(await hasRebaseInProgress(dir)).toBe(false);
    expect(await git('diff', '--name-only', '--diff-filter=U')).toBe('f.txt');

    expect(await clearOrphanedUnmergedIndex(dir)).toEqual(['f.txt']);
    expect(await git('status', '--porcelain')).toBe('');
    expect(await clearOrphanedUnmergedIndex(dir)).toEqual([]);
  });

  it('abortRebase throws when there is no rebase to abort', async () => {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await writeFile(join(dir, 'README.md'), '# x\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    await expect(abortRebase(dir)).rejects.toThrow();
  });

  it('clearMarker preserves reason → removes HALT → writes REKICK sentinel; listHalted/readReason agree', async () => {
    const p = join(dir, '.pipeline');
    await mkdir(p, { recursive: true });
    await writeFile(join(p, 'HALT'), 'prd-audit gap\nFR-3 missing\n', 'utf-8');
    // worktreeBase = dedicated base dir (1 entry: wt-halted); slug = basename(dir)
    const worktreeBase = base;
    const slug = basename(dir);
    expect(await listHaltedWorktrees(worktreeBase)).toContain(slug);
    expect(await readHaltReason(worktreeBase, slug)).toBe('prd-audit gap');

    await clearMarker(dir);
    expect(await fileExists(join(dir, HALT_MARKER))).toBe(false);
    expect(await fileExists(join(dir, REKICK_SENTINEL))).toBe(true);
    expect(await readFile(join(dir, HALT_CLEARED_MARKER), 'utf-8')).toContain('prd-audit gap');
  }, 20000); // real-git/fs under parallel load; matches rebase-autostash.test.ts convention

  it('clearMarker overwrites a prior .cleared', async () => {
    const p = join(dir, '.pipeline');
    await mkdir(p, { recursive: true });
    await writeFile(join(p, 'HALT.cleared'), 'OLD reason\n', 'utf-8');
    await writeFile(join(p, 'HALT'), 'NEW reason\n', 'utf-8');
    await clearMarker(dir);
    const cleared = await readFile(join(p, 'HALT.cleared'), 'utf-8');
    expect(cleared).toContain('NEW reason');
    expect(cleared).not.toContain('OLD reason');
  });

  it('clearMarker on an absent HALT is a no-op (still drops sentinel)', async () => {
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await expect(clearMarker(dir)).resolves.toBeUndefined();
    expect(await fileExists(join(dir, REKICK_SENTINEL))).toBe(true);
  });

  it('clearMarker also removes .pipeline/HALT.class when present (Task 5)', async () => {
    const p = join(dir, '.pipeline');
    await mkdir(p, { recursive: true });
    await writeFile(join(p, 'HALT'), 'gate loop budget exceeded\n', 'utf-8');
    await writeFile(join(p, 'HALT.class'), 'mechanical\n', 'utf-8');

    await clearMarker(dir);

    expect(await fileExists(join(p, 'HALT.class'))).toBe(false);
  });

  it('clearMarker is a no-op-safe when .pipeline/HALT.class is absent (Task 5)', async () => {
    const p = join(dir, '.pipeline');
    await mkdir(p, { recursive: true });
    await writeFile(join(p, 'HALT'), 'some reason\n', 'utf-8');

    await expect(clearMarker(dir)).resolves.toBeUndefined();
    expect(await fileExists(join(p, 'HALT.class'))).toBe(false);
  });

  it('clearMarker tolerates an unreadable class sidecar and remains idempotent', async () => {
    const p = join(dir, '.pipeline');
    await mkdir(p, { recursive: true });
    await writeFile(join(p, 'HALT'), 'mechanical retry\n', 'utf-8');
    await mkdir(join(p, 'HALT.class'));

    await expect(clearMarker(dir)).resolves.toBeUndefined();
    await expect(clearMarker(dir)).resolves.toBeUndefined();

    expect(await fileExists(join(p, 'HALT'))).toBe(false);
    expect(await fileExists(join(p, 'REKICK'))).toBe(true);
  });

  it('clearRetryableHaltMarker archives only the retry body and preserves an operator decision carrier', async () => {
    const p = join(dir, '.pipeline');
    const haltBody = 'mechanical prerequisite is pending\n';
    const operatorDecision = '```json\n[{"decision":"accept"}]\n```\n';
    await mkdir(p, { recursive: true });
    await writeFile(join(p, 'HALT'), haltBody, 'utf-8');
    await writeFile(join(p, 'HALT.class'), 'mechanical\n', 'utf-8');
    await writeFile(join(p, 'HALT.cleared'), operatorDecision, 'utf-8');

    await expect(clearRetryableHaltMarker(dir)).resolves.toBe(true);

    await expect(readFile(join(p, 'HALT.rekicked'), 'utf-8')).resolves.toBe(haltBody);
    await expect(access(join(p, 'HALT'))).rejects.toThrow();
    await expect(access(join(p, 'HALT.class'))).rejects.toThrow();
    await expect(readFile(join(p, 'REKICK'), 'utf-8')).resolves.toBe('rekick\n');
    await expect(readFile(join(p, 'HALT.cleared'), 'utf-8')).resolves.toBe(operatorDecision);
  });

  it('clearRetryableHaltMarker is a complete no-op when HALT raced away', async () => {
    const p = join(dir, '.pipeline');
    await mkdir(p, { recursive: true });
    await writeFile(join(p, 'HALT.class'), 'mechanical\n', 'utf-8');
    await writeFile(join(p, 'HALT.cleared'), 'operator decision\n', 'utf-8');

    await expect(clearRetryableHaltMarker(dir)).resolves.toBe(false);

    await expect(access(join(p, 'HALT.rekicked'))).rejects.toThrow();
    await expect(access(join(p, 'REKICK'))).rejects.toThrow();
    await expect(readFile(join(p, 'HALT.class'), 'utf-8')).resolves.toBe('mechanical\n');
    await expect(readFile(join(p, 'HALT.cleared'), 'utf-8')).resolves.toBe('operator decision\n');
  });

  it('clearRetryableHaltMarker rethrows a non-absence rename failure without writing retry state', async () => {
    const p = join(dir, '.pipeline');
    const haltBody = 'mechanical prerequisite is pending\n';
    await mkdir(p, { recursive: true });
    await writeFile(join(p, 'HALT'), haltBody, 'utf-8');
    await writeFile(join(p, 'HALT.class'), 'mechanical\n', 'utf-8');
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    fsFailures.renameError = error;

    await expect(clearRetryableHaltMarker(dir)).rejects.toBe(error);

    await expect(readFile(join(p, 'HALT'), 'utf-8')).resolves.toBe(haltBody);
    await expect(access(join(p, 'HALT.rekicked'))).rejects.toThrow();
    await expect(access(join(p, 'REKICK'))).rejects.toThrow();
  });

  it('clearRetryableHaltMarker rethrows a non-absence pre-read failure without writing retry state', async () => {
    const p = join(dir, '.pipeline');
    const haltBody = 'mechanical prerequisite is pending\n';
    await mkdir(p, { recursive: true });
    await writeFile(join(p, 'HALT'), haltBody, 'utf-8');
    await writeFile(join(p, 'HALT.class'), 'mechanical\n', 'utf-8');
    const error = Object.assign(new Error('I/O error'), { code: 'EIO' });
    fsFailures.readError = error;

    await expect(clearRetryableHaltMarker(dir)).rejects.toBe(error);

    await expect(readFile(join(p, 'HALT'), 'utf-8')).resolves.toBe(haltBody);
    await expect(access(join(p, 'HALT.rekicked'))).rejects.toThrow();
    await expect(access(join(p, 'REKICK'))).rejects.toThrow();
  });
});

// ── Verified recovery admission preflight ───────────────────────────────────

describe('evaluateRebaseRecoveryHalt', () => {
  const attempt = {
    version: 1,
    generation: 'attempt-2',
    feature: 'feature',
    preRebaseHead: 'a'.repeat(40),
    mergeBase: 'b'.repeat(40),
    target: 'c'.repeat(40),
  } as const;

  function scriptedGit(results: Array<{ exitCode: number; stdout?: string }>) {
    let index = 0;
    return async () => {
      const result = results[index++] ?? { exitCode: 1 };
      return { exitCode: result.exitCode, stdout: result.stdout ?? '', stderr: '' };
    };
  }

  async function withAttempt(run: (root: string) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), 'rebase-recovery-evaluate-'));
    try {
      await mkdir(join(root, '.pipeline'), { recursive: true });
      await writeFile(join(root, '.pipeline', 'rebase-recovery-attempt.json'), `${JSON.stringify(attempt)}\n`);
      await run(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  // Covers: task:2
  it('retains every blocked completed-rebase candidate with a specific diagnostic and performs zero dispatches on repeats', async () => {
    await withAttempt(async (root) => {
      await mkdir(join(root, '.git', 'rebase-merge'), { recursive: true });
      const active = await evaluateRebaseRecoveryHalt({
        worktreePath: root,
        feature: 'feature',
        git: scriptedGit([{ exitCode: 0, stdout: '.git/rebase-merge\n' }]),
      });
      expect(active).toEqual({ kind: 'retained', reason: 'rebase is still active' });
      await rm(join(root, '.git'), { recursive: true, force: true });

      const dirtyResults = [
        { exitCode: 0, stdout: '.git/rebase-merge\n' },
        { exitCode: 0, stdout: '.git/rebase-apply\n' },
        { exitCode: 0, stdout: ' M changed.ts\n' },
        { exitCode: 0, stdout: `${'d'.repeat(40)}\n` },
        { exitCode: 0 },
      ];
      const firstDirty = await evaluateRebaseRecoveryHalt({
        worktreePath: root,
        feature: 'feature',
        git: scriptedGit(dirtyResults),
      });
      const repeatedDirty = await evaluateRebaseRecoveryHalt({
        worktreePath: root,
        feature: 'feature',
        git: scriptedGit(dirtyResults),
      });
      expect(firstDirty).toEqual({ kind: 'retained', reason: 'checkout is dirty after completed rebase' });
      expect(repeatedDirty).toEqual(firstDirty);

      const mismatchedFeature = await evaluateRebaseRecoveryHalt({
        worktreePath: root,
        feature: 'other',
        git: scriptedGit([]),
      });
      expect(mismatchedFeature).toEqual({
        kind: 'retained',
        reason: 'rebase recovery attempt feature does not match the halted feature',
      });

      const unverifiable = await evaluateRebaseRecoveryHalt({
        worktreePath: root,
        feature: 'feature',
        git: scriptedGit([
          { exitCode: 0, stdout: '.git/rebase-merge\n' },
          { exitCode: 0, stdout: '.git/rebase-apply\n' },
          { exitCode: 0, stdout: '' },
          { exitCode: 0, stdout: `${'d'.repeat(40)}\n` },
          { exitCode: 0 },
          { exitCode: 2 },
          { exitCode: 1 },
        ]),
      });
      expect(unverifiable).toEqual({ kind: 'retained', reason: 'cannot inspect preserved feature content' });
    });

    const missingRoot = await mkdtemp(join(tmpdir(), 'rebase-recovery-missing-'));
    try {
      const missing = await evaluateRebaseRecoveryHalt({ worktreePath: missingRoot, feature: 'feature' });
      expect(missing).toEqual({ kind: 'retained', reason: 'rebase recovery attempt evidence is missing or invalid' });
    } finally {
      await rm(missingRoot, { recursive: true, force: true });
    }
  });

  // Covers: task:rem-as-built-rem-as-built-14
  it('restores a replacement halt hidden in an interrupted clear before admission, then dispatches nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rebase-recovery-hidden-claim-'));
    const worktreeBase = join(root, '.worktrees');
    const slug = 'feature';
    const pipeline = join(worktreeBase, slug, '.pipeline');
    let dispatches = 0;
    try {
      await mkdir(pipeline, { recursive: true });
      await writeFile(
        join(pipeline, 'HALT.verified-rebase-clear-crashed'),
        'replacement\nRebase recovery generation: g2\n',
      );
      await writeFile(join(pipeline, 'HALT.class.verified-rebase-clear-crashed'), 'rebase-recovery\n');
      await writeFile(join(pipeline, 'HALT.generation.verified-rebase-clear-crashed'), 'g2\n');

      const halted = await listHaltedWorktrees(worktreeBase);
      expect(halted).toEqual([slug]);
      await admitVerifiedRebaseRecoveries({
        listHaltedWorktrees: async () => halted,
        worktreePath: () => join(worktreeBase, slug),
        readAttempt: async () => ({ ...attempt, generation: 'g1' }),
        verify: async () => ({
          kind: 'verified' as const,
          proof: { attemptGeneration: 'g1', completedHead: 'd'.repeat(40) },
        }),
        readHead: async () => 'd'.repeat(40),
        readExecutionChild: async () => undefined,
        isOperatorParked: async () => false,
        readHaltClass: async () => 'rebase-recovery',
        readHaltGeneration: () => readRebaseRecoveryHaltGeneration(join(worktreeBase, slug)),
        acquireFeatureDispatchLease: async () => ({
          kind: 'acquired' as const,
          lease: { release: async () => ({ ok: true as const }) },
        }),
        recheckScheduler: async () => true,
        admit: async () => {
          dispatches += 1;
        },
      });
      expect(dispatches).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('validateRebaseRecoveryAdmission', () => {
  const attempt = {
    version: 1 as const,
    generation: 'g1',
    feature: 'feature',
    child: 7,
    preRebaseHead: 'a'.repeat(40),
    mergeBase: 'b'.repeat(40),
    target: 'c'.repeat(40),
  };
  const base = {
    expectedGeneration: attempt.generation,
    liveAttempt: attempt,
    expectedHead: 'd'.repeat(40),
    liveHead: 'd'.repeat(40),
    expectedChild: 7,
    liveChild: 7,
    operatorParked: false,
    independentBlocker: false,
    liveHaltClass: 'rebase-recovery',
    liveHaltGeneration: attempt.generation,
  };

  // Covers: task:3
  it('retains a park or any replaced recovery identity before admission', () => {
    expect(validateRebaseRecoveryAdmission({ ...base, operatorParked: true })).toEqual({
      kind: 'retained',
      reason: 'feature is operator-parked',
    });
    expect(validateRebaseRecoveryAdmission({ ...base, independentBlocker: true })).toEqual({
      kind: 'retained',
      reason: 'an independent halt blocker is present',
    });
    expect(validateRebaseRecoveryAdmission({ ...base, liveHaltClass: 'needs-human' })).toEqual({
      kind: 'retained',
      reason: 'rebase recovery halt was replaced',
    });
    expect(validateRebaseRecoveryAdmission({ ...base, liveHead: 'e'.repeat(40) })).toEqual({
      kind: 'retained',
      reason: 'completed revision changed before admission',
    });
    expect(validateRebaseRecoveryAdmission({ ...base, liveChild: 8 })).toEqual({
      kind: 'retained',
      reason: 'execution child changed before admission',
    });
    expect(validateRebaseRecoveryAdmission({ ...base, liveAttempt: { ...attempt, generation: 'g2' } })).toEqual({
      kind: 'retained',
      reason: 'rebase recovery attempt changed before admission',
    });
    expect(validateRebaseRecoveryAdmission({ ...base, liveHaltGeneration: 'g2' })).toEqual({
      kind: 'retained',
      reason: 'rebase recovery halt generation changed before admission',
    });
    expect(validateRebaseRecoveryAdmission(base)).toEqual({ kind: 'admitted' });
  });
});

describe('admitVerifiedRebaseRecoveries', () => {
  const attempt = {
    version: 1 as const,
    generation: 'g1',
    feature: 'feature',
    child: 7,
    preRebaseHead: 'a'.repeat(40),
    mergeBase: 'b'.repeat(40),
    target: 'c'.repeat(40),
  };

  // Covers: S1.2, task:rem-prd-audit-5
  it('reports a missing recovery attempt and spends no dispatch attempts on repeated maintenance', async () => {
    const logs: string[] = [];
    const verify = vi.fn();
    const acquire = vi.fn();
    const admit = vi.fn();
    const run = () =>
      admitVerifiedRebaseRecoveries({
        listHaltedWorktrees: async () => ['feature'],
        worktreePath: () => '/feature',
        readAttempt: async () => undefined,
        verify,
        readHead: async () => 'd'.repeat(40),
        readExecutionChild: async () => undefined,
        isOperatorParked: async () => false,
        readHaltClass: async () => 'rebase-recovery',
        readHaltGeneration: async () => 'g1',
        acquireFeatureDispatchLease: acquire,
        recheckScheduler: async () => true,
        admit,
        log: (message) => logs.push(message),
      });

    await expect(run()).resolves.toEqual([]);
    await expect(run()).resolves.toEqual([]);

    expect(logs).toEqual([
      'verified-rebase feature: retained — rebase recovery attempt evidence is missing or invalid',
      'verified-rebase feature: retained — rebase recovery attempt evidence is missing or invalid',
    ]);
    expect(verify).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
    expect(admit).not.toHaveBeenCalled();
  });

  // Covers: task:3
  it('keeps parks and replacement ownership that race verification from reaching admission', async () => {
    let parked = false;
    let liveAttempt = attempt;
    let liveHead = 'd'.repeat(40);
    let liveChild = 7;
    let haltClass = 'rebase-recovery';
    const admitted: string[] = [];
    const acquire = vi.fn(async () => ({
      kind: 'acquired' as const,
      lease: { release: async () => ({ ok: true as const }) },
    }));

    const run = async (duringVerification: () => void) =>
      admitVerifiedRebaseRecoveries({
        listHaltedWorktrees: async () => ['feature'],
        worktreePath: () => '/feature',
        readAttempt: async () => liveAttempt,
        verify: async () => ({
          kind: 'verified' as const,
          proof: { attemptGeneration: attempt.generation, completedHead: 'd'.repeat(40) },
        }),
        readHead: async () => liveHead,
        readExecutionChild: async () => liveChild,
        isOperatorParked: async () => parked,
        readHaltClass: async () => haltClass,
        readHaltGeneration: async () => attempt.generation,
        acquireFeatureDispatchLease: acquire,
        beforeAdmission: async () => duringVerification(),
        recheckScheduler: async () => !parked,
        admit: async (slug) => {
          admitted.push(slug);
        },
      });

    parked = true;
    await run(() => {});
    expect(admitted).toEqual([]);
    expect(acquire).not.toHaveBeenCalled();

    parked = false;
    await run(() => {
      parked = true;
    });
    expect(admitted).toEqual([]);

    parked = false;
    await run(() => {
      haltClass = 'needs-human';
    });
    expect(admitted).toEqual([]);

    haltClass = 'rebase-recovery';
    await run(() => {
      liveHead = 'e'.repeat(40);
    });
    expect(admitted).toEqual([]);

    liveHead = 'd'.repeat(40);
    await run(() => {
      liveChild = 8;
    });
    expect(admitted).toEqual([]);

    liveChild = 7;
    await run(() => {
      liveAttempt = { ...attempt, generation: 'g2' };
    });
    expect(admitted).toEqual([]);
  });

  // Covers: task:rem-as-built-6
  it.each(['replacement halt', 'operator park'] as const)(
    'keeps a real %s written after verification and dispatches nothing',
    async (race) => {
      const worktree = await mkdtemp(join(tmpdir(), 'verified-rebase-writer-race-'));
      const slug = basename(worktree);
      let verified = false;
      let dispatches = 0;
      try {
        await initTestRepo(worktree);
        await writeHaltMarker(
          worktree,
          `rebase recovery\nRebase recovery generation: ${attempt.generation}\n`,
          'rebase-recovery',
        );

        const recovery = admitVerifiedRebaseRecoveries({
          listHaltedWorktrees: async () => [slug],
          worktreePath: () => worktree,
          readAttempt: async () => attempt,
          verify: async () => {
            verified = true;
            return {
              kind: 'verified' as const,
              proof: { attemptGeneration: attempt.generation, completedHead: 'd'.repeat(40) },
            };
          },
          readHead: async () => 'd'.repeat(40),
          readExecutionChild: async () => 7,
          isOperatorParked: () => isOperatorParked(worktree, slug),
          readHaltClass: async () => readFile(join(worktree, '.pipeline', 'HALT.class'), 'utf8').catch(() => ''),
          readHaltGeneration: () => readRebaseRecoveryHaltGeneration(worktree),
          acquireFeatureDispatchLease: async () => ({
            kind: 'acquired' as const,
            lease: { release: async () => ({ ok: true as const }) },
          }),
          beforeAdmission: async () => {
            // This is the barrier: the writer runs strictly after verification
            // but before the lease-held identity recheck.
            expect(verified).toBe(true);
            if (race === 'replacement halt') {
              await writeHaltMarker(
                worktree,
                'replacement recovery\nRebase recovery generation: g2\n',
                'rebase-recovery',
              );
            } else {
              await writeOperatorPark(worktree, slug);
            }
          },
          recheckScheduler: async () => !(await isOperatorParked(worktree, slug)),
          admit: async () => {
            dispatches += 1;
          },
        });

        await expect(recovery).resolves.toEqual([]);
        expect(dispatches).toBe(0);
        if (race === 'replacement halt') {
          await expect(readRebaseRecoveryHaltGeneration(worktree)).resolves.toBe('g2');
          await expect(readFile(join(worktree, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('rebase-recovery');
        } else {
          await expect(isOperatorParked(worktree, slug)).resolves.toBe(true);
        }
      } finally {
        __resetResolveCacheForTests();
        await rm(worktree, { recursive: true, force: true });
      }
    },
  );

  // Covers: task:rem-as-built-11
  it.each(['replacement halt', 'operator park'] as const)(
    'preserves a %s that arrives immediately before the verified final clear',
    async (race) => {
      const worktree = await mkdtemp(join(tmpdir(), 'verified-rebase-final-clear-'));
      const slug = basename(worktree);
      try {
        await initTestRepo(worktree);
        await writeHaltMarker(
          worktree,
          `rebase recovery\nRebase recovery generation: ${attempt.generation}\n`,
          'rebase-recovery',
        );
        if (race === 'replacement halt') {
          await writeHaltMarker(worktree, 'replacement recovery\nRebase recovery generation: g2\n', 'rebase-recovery');
          await expect(clearRebaseRecoveryHaltIfGeneration(worktree, attempt.generation)).resolves.toBe(false);
          await expect(readRebaseRecoveryHaltGeneration(worktree)).resolves.toBe('g2');
          await expect(readFile(join(worktree, '.pipeline', 'HALT.class'), 'utf8')).resolves.toBe('rebase-recovery');
        } else {
          await writeOperatorPark(worktree, slug);
          await expect(clearRebaseRecoveryHaltIfGeneration(worktree, attempt.generation)).resolves.toBe(true);
          await expect(isOperatorParked(worktree, slug)).resolves.toBe(true);
        }
      } finally {
        __resetResolveCacheForTests();
        await rm(worktree, { recursive: true, force: true });
      }
    },
  );

  // Covers: task:3
  it('admits only the verified feature and leaves an independent halted feature untouched', async () => {
    const admitted: string[] = [];
    const attempts = new Map([
      ['one', { ...attempt, feature: 'one', child: undefined }],
      ['two', { ...attempt, feature: 'two', child: undefined }],
    ]);
    const outcome = await admitVerifiedRebaseRecoveries({
      listHaltedWorktrees: async () => ['one', 'two'],
      worktreePath: (slug) => `/${slug}`,
      readAttempt: async (slug) => attempts.get(slug),
      verify: async (slug) =>
        slug === 'one'
          ? {
              kind: 'verified' as const,
              proof: { attemptGeneration: attempt.generation, completedHead: 'd'.repeat(40) },
            }
          : { kind: 'retained' as const, reason: 'independent blocker' },
      readHead: async () => 'd'.repeat(40),
      readExecutionChild: async () => undefined,
      isOperatorParked: async () => false,
      readHaltClass: async (slug) => (slug === 'one' ? 'rebase-recovery' : 'needs-human'),
      readHaltGeneration: async () => attempt.generation,
      acquireFeatureDispatchLease: async () => ({
        kind: 'acquired' as const,
        lease: { release: async () => ({ ok: true as const }) },
      }),
      recheckScheduler: async () => true,
      admit: async (slug) => {
        admitted.push(slug);
      },
    });
    expect(outcome).toEqual(['one']);
    expect(admitted).toEqual(['one']);
  });

  // Covers: task:4
  it('publishes one halt_cleared event only after the current park, owner, and revision agree', async () => {
    let parked = false;
    let liveAttempt = attempt;
    let liveHead = 'd'.repeat(40);
    let haltClass = 'rebase-recovery';
    let duringAdmission = () => {};
    const worktree = await mkdtemp(join(tmpdir(), 'verified-rebase-admission-event-'));
    const globalEvents = new ConductorEventEmitter();
    const admitted: string[] = [];
    const run = () =>
      admitVerifiedRebaseRecoveries({
        listHaltedWorktrees: async () => ['feature'],
        worktreePath: () => '/feature',
        readAttempt: async () => liveAttempt,
        verify: async () => ({
          kind: 'verified' as const,
          proof: { attemptGeneration: attempt.generation, completedHead: 'd'.repeat(40) },
        }),
        readHead: async () => liveHead,
        readExecutionChild: async () => 7,
        isOperatorParked: async () => parked,
        readHaltClass: async () => haltClass,
        readHaltGeneration: async () => attempt.generation,
        acquireFeatureDispatchLease: async () => ({
          kind: 'acquired' as const,
          lease: { release: async () => ({ ok: true as const }) },
        }),
        beforeAdmission: async () => duringAdmission(),
        recheckScheduler: async () => !parked,
        admit: async (slug) => {
          admitted.push(slug);
          const { publishVerifiedRebaseHaltCleared } = await import('../../src/daemon-cli.js');
          await publishVerifiedRebaseHaltCleared({
            worktreePath: worktree,
            globalEvents,
            featureSlug: slug,
            completedHead: 'd'.repeat(40),
          });
          haltClass = '';
        },
      });

    try {
      duringAdmission = () => {
        parked = true;
      };
      await run();
      parked = false;

      duringAdmission = () => {
        liveAttempt = { ...attempt, generation: 'replacement-owner' };
      };
      await run();
      liveAttempt = attempt;

      duringAdmission = () => {
        liveHead = 'e'.repeat(40);
      };
      await run();
      liveHead = 'd'.repeat(40);

      duringAdmission = () => {};
      await run();
      await run();

      expect(admitted).toEqual(['feature']);
      const events = (await readFile(join(worktree, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as ConductorEvent);
      expect(events).toEqual([
        expect.objectContaining({
          type: 'halt_cleared',
          cause: 'verified-rebase',
          eventId: `verified-rebase-halt-cleared:feature:${'d'.repeat(40)}`,
        }),
      ]);
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  // Covers: task:4
  it('publishes one feature-attributed halt clear when an interrupted recovery resumes', async () => {
    let haltClass = 'rebase-recovery';
    let interruptedBeforePublication = true;
    const worktree = await mkdtemp(join(tmpdir(), 'verified-rebase-halt-clear-'));
    const globalEvents = new ConductorEventEmitter();
    const forwardedFeatures: string[] = [];
    globalEvents.on('halt_cleared', (event) => {
      if (event.type === 'halt_cleared') forwardedFeatures.push(forwardedFeatureOf(event) ?? 'missing');
    });
    const run = () =>
      admitVerifiedRebaseRecoveries({
        listHaltedWorktrees: async () => ['feature'],
        worktreePath: () => '/feature',
        readAttempt: async () => attempt,
        verify: async () => ({
          kind: 'verified' as const,
          proof: { attemptGeneration: attempt.generation, completedHead: 'd'.repeat(40) },
        }),
        readHead: async () => 'd'.repeat(40),
        readExecutionChild: async () => 7,
        isOperatorParked: async () => false,
        readHaltClass: async () => haltClass,
        readHaltGeneration: async () => attempt.generation,
        acquireFeatureDispatchLease: async () => ({
          kind: 'acquired' as const,
          lease: { release: async () => ({ ok: true as const }) },
        }),
        recheckScheduler: async () => true,
        admit: async () => {
          // Model a daemon dying after admission but before the occurrence is
          // published. The retained HALT makes the next maintenance pass own
          // the one durable feature event.
          if (interruptedBeforePublication) {
            interruptedBeforePublication = false;
            throw new Error('interrupted before halt-clear publication');
          }
          const { publishVerifiedRebaseHaltCleared } = await import('../../src/daemon-cli.js');
          await publishVerifiedRebaseHaltCleared({
            worktreePath: worktree,
            globalEvents,
            featureSlug: 'feature',
            completedHead: 'd'.repeat(40),
          });
          haltClass = '';
        },
      });
    try {
      await run();
      await run();
      await run();
      // A duplicate durable occurrence is a retry acknowledgement, not a new
      // daemon-bus delivery. This models a retry that reaches publication
      // after its first append succeeded but before HALT cleanup completed.
      const { publishVerifiedRebaseHaltCleared } = await import('../../src/daemon-cli.js');
      await publishVerifiedRebaseHaltCleared({
        worktreePath: worktree,
        globalEvents,
        featureSlug: 'feature',
        completedHead: 'd'.repeat(40),
      });

      const events = (await readFile(join(worktree, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as ConductorEvent);
      expect(events).toEqual([
        expect.objectContaining({
          type: 'halt_cleared',
          cause: 'verified-rebase',
          eventId: `verified-rebase-halt-cleared:feature:${'d'.repeat(40)}`,
        }),
      ]);
      expect(forwardedFeatures).toEqual(['feature']);
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  it('admits a restored verified halt after repeated claim reconciliation and emits one clear event', async () => {
    const worktree = await mkdtemp(join(tmpdir(), 'verified-rebase-reconciled-admission-'));
    const globalEvents = new ConductorEventEmitter();
    const suffix = 'admission-restart';
    const body = `rebase recovery\nRebase recovery generation: ${attempt.generation}\n`;
    try {
      const pipeline = join(worktree, '.pipeline');
      const claimedBody = join(pipeline, `HALT.verified-rebase-clear-${suffix}`);
      await mkdir(pipeline, { recursive: true });
      await writeFile(claimedBody, body);
      await link(claimedBody, join(pipeline, 'HALT'));
      await writeFile(join(pipeline, `HALT.class.verified-rebase-clear-${suffix}`), 'rebase-recovery\n');
      await writeFile(join(pipeline, `HALT.generation.verified-rebase-clear-${suffix}`), `${attempt.generation}\n`);
      for (let pass = 0; pass < 3; pass += 1) await reconcileInterruptedRebaseRecoveryHaltClaims(worktree);

      const admitted: string[] = [];
      await admitVerifiedRebaseRecoveries({
        listHaltedWorktrees: async () => ['feature'],
        worktreePath: () => worktree,
        readAttempt: async () => attempt,
        verify: async () => ({
          kind: 'verified' as const,
          proof: { attemptGeneration: attempt.generation, completedHead: 'd'.repeat(40) },
        }),
        readHead: async () => 'd'.repeat(40),
        readExecutionChild: async () => 7,
        isOperatorParked: async () => false,
        readHaltClass: async () => readHaltClass(worktree),
        readHaltGeneration: async () => readRebaseRecoveryHaltGeneration(worktree),
        acquireFeatureDispatchLease: async () => ({
          kind: 'acquired' as const,
          lease: { release: async () => ({ ok: true as const }) },
        }),
        recheckScheduler: async () => true,
        admit: async (slug, proof) => {
          admitted.push(slug);
          const { publishVerifiedRebaseHaltCleared } = await import('../../src/daemon-cli.js');
          await publishVerifiedRebaseHaltCleared({
            worktreePath: worktree,
            globalEvents,
            featureSlug: slug,
            completedHead: proof.completedHead,
          });
        },
      });
      expect(admitted).toEqual(['feature']);
      const events = (await readFile(join(worktree, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as ConductorEvent);
      expect(events.filter((event) => event.type === 'halt_cleared')).toHaveLength(1);
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });
});

// ── FR-12: resumeRebaseFirst (isolated repo, daemon-equivalent real git) ───────

describe('engine/daemon-rekick — resumeRebaseFirst (FR-12)', () => {
  let dir: string;
  let events: ConductorEventEmitter;
  async function git(...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args]);
    return stdout.trim();
  }
  async function fileExists(p: string): Promise<boolean> {
    return access(p).then(
      () => true,
      () => false,
    );
  }
  async function branchContains(sha: string): Promise<boolean> {
    return execFileAsync('git', ['-C', dir, 'merge-base', '--is-ancestor', sha, 'feature/foo']).then(
      () => true,
      () => false,
    );
  }
  async function initFeatureRepo(): Promise<void> {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/feature.ts'), 'export const foo = 1;\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    await git('checkout', '-b', 'feature/foo');
    await writeFile(join(dir, 'src/other.ts'), 'export const bar = 2;\n');
    await git('add', '.');
    await git('commit', '-m', 'feature work');
  }
  async function writeSentinel(): Promise<void> {
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(join(dir, REKICK_SENTINEL), 'rekick\n', 'utf-8');
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rekick-resume-'));
    events = new ConductorEventEmitter();
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('no sentinel → skipped (no rebase forced)', async () => {
    await initFeatureRepo();
    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
    });
    expect(res).toBe('skipped');
  });

  it('keeps a flat re-kick out of every routed-ref probe while consuming REKICK', async () => {
    await initFeatureRepo();
    await writeSentinel();

    let result: Awaited<ReturnType<typeof resumeRebaseFirst>> | undefined;
    const argv = await withGitArgvShim(dir, async () => {
      result = await resumeRebaseFirst({
        worktreePath: dir,
        localBase: 'main',
        events,
        ranManualTest: false,
        slug: 'feature/foo',
      });
    });

    expect(result).toBe('rebased');
    expect(argv.flat().filter((arg) => arg.startsWith('refs/conductor/feature/foo/routes/'))).toEqual([]);
    expect(await fileExists(join(dir, REKICK_SENTINEL))).toBe(false);
  });

  it('Covers: task:1 gives daemon-started replay the current execution child before it can move HEAD', async () => {
    await initFeatureRepo();
    await writeSentinel();
    let seenChild: number | undefined;
    const result = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      slug: 'feature/foo',
      resolveActiveChild: async () => ({ kind: 'active', child: 7 }) as never,
      performRebase: async (_git, _root, _base, options) => {
        seenChild = options?.executionChild;
        return { kind: 'conflict_halt', conflicts: [], reason: 'controlled conflict' };
      },
    });
    expect({ result, seenChild }).toEqual({ result: 'halted', seenChild: 7 });
  });

  it('with sentinel + advanced base → rebases the branch onto the base, consumes the sentinel', async () => {
    await initFeatureRepo();
    // Advance base non-conflicting.
    await git('checkout', 'main');
    await writeFile(join(dir, 'SIBLING.md'), '# merged\n');
    await git('add', '.');
    await git('commit', '-m', 'sibling merged');
    const baseSha = await git('rev-parse', 'HEAD');
    await git('checkout', 'feature/foo');
    expect(await branchContains(baseSha)).toBe(false);

    await writeSentinel();
    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: true,
    });
    expect(res).toBe('rebased');
    // The advanced base is now integrated BEFORE any gate resumes.
    expect(await branchContains(baseSha)).toBe(true);
    // One-shot: sentinel consumed.
    expect(await fileExists(join(dir, REKICK_SENTINEL))).toBe(false);
  });

  it('play-forwards a cleanly mergeable base commit before the pending gate retries', async () => {
    await initFeatureRepo();
    await git('checkout', 'main');
    await writeFile(join(dir, 'src/pending-gate-input.ts'), 'export const requiredByPendingGate = true;\n');
    await git('add', 'src/pending-gate-input.ts');
    await git('commit', '-m', 'base: add pending gate input');
    const baseSha = await git('rev-parse', 'HEAD');
    await git('checkout', 'feature/foo');
    expect(await branchContains(baseSha)).toBe(false);

    await writeSentinel();
    let pendingGateObservedBaseInput = false;
    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      preVerify: async (step) => {
        expect(step).toBe('build');
        expect(await branchContains(baseSha)).toBe(true);
        await expect(readFile(join(dir, 'src/pending-gate-input.ts'), 'utf8')).resolves.toContain(
          'requiredByPendingGate',
        );
        pendingGateObservedBaseInput = true;
        return { done: true };
      },
    });

    // A finish-only mergeable skip would leave the base commit out of the
    // worktree and never call this pending-gate retry seam.
    expect(res).toBe('rebased');
    expect(pendingGateObservedBaseInput).toBe(true);
    expect(await branchContains(baseSha)).toBe(true);
  });

  // Branch and base edit the SAME file differently → guaranteed rebase conflict.
  async function initConflictRepo(): Promise<void> {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 0;\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    await git('checkout', '-b', 'feature/foo');
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 1; // branch\n');
    await git('add', '.');
    await git('commit', '-m', 'branch');
    await git('checkout', 'main');
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 2; // base\n');
    await git('add', '.');
    await git('commit', '-m', 'base');
    await git('checkout', 'feature/foo');
  }

  it('a re-conflict on the new base with NO resolver wired → halted immediately (backward compatible)', async () => {
    await initConflictRepo();

    await writeSentinel();
    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
    });
    expect(res).toBe('halted');
    expect(await fileExists(join(dir, HALT_MARKER))).toBe(true);
    expect(await fileExists(join(dir, REKICK_SENTINEL))).toBe(false);
    // The rebase is left paused (9.0's existing conflict→HALT path).
    const inProgress =
      (await fileExists(join(dir, '.git/rebase-merge'))) || (await fileExists(join(dir, '.git/rebase-apply')));
    expect(inProgress).toBe(true);
  });

  it('play-forward collision retry preserves the paused-rebase recovery note', async () => {
    await initConflictRepo();
    await writeFile(join(dir, 'generated.txt'), 'untracked generated\n');
    expect(await git('status', '--porcelain')).toContain('?? generated.txt');
    const hook = join(dir, '.git/hooks/pre-rebase');
    await writeFile(
      hook,
      `#!/bin/sh\nprintf '%s\\n' 'error: The following untracked working tree files would be overwritten by checkout:' >&2\nprintf '\\tgenerated.txt\\n' >&2\nprintf '%s\\n' 'Please move or remove them before you switch branches.' >&2\nexit 1\n`,
    );
    await chmod(hook, 0o755);
    await writeSentinel();

    await expect(
      resumeRebaseFirst({
        worktreePath: dir,
        localBase: 'main',
        events,
        ranManualTest: false,
      }),
    ).resolves.toBe('halted');

    const halt = await readFile(join(dir, HALT_MARKER), 'utf8');
    expect(halt).toContain('rebase conflict — parked for human resolution');
    expect(halt).toContain('src/feature.ts');
    expect(halt).toContain('git rebase --continue');
  });

  it('a re-conflict whose resolver reports setup-only exhaustion → halted, rebase left paused, never stamped done', async () => {
    await initConflictRepo();

    await writeSentinel();
    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      resolveAttempts: 2,
      resolveConflict: async () =>
        ({
          resolved: false,
          reason: 'no provider',
          providerSetupExhaustion: true,
        }) as unknown as Awaited<ReturnType<NonNullable<Parameters<typeof resumeRebaseFirst>[0]['resolveConflict']>>>,
    });
    expect(res).toBe('halted');
    expect(await fileExists(join(dir, HALT_MARKER))).toBe(true);
    expect(await readFile(join(dir, HALT_MARKER), 'utf8')).toContain('provider setup unavailable');
    const inProgress =
      (await fileExists(join(dir, '.git/rebase-merge'))) || (await fileExists(join(dir, '.git/rebase-apply')));
    expect(inProgress).toBe(true);
    const statePath = join(dir, '.pipeline', 'conduct-state.json');
    const state = (await fileExists(statePath))
      ? (JSON.parse(await readFile(statePath, 'utf8')) as { rebase?: string })
      : {};
    expect(state.rebase).not.toBe('done');
  });

  it('a stale seal before rebase halts as a seal error without claiming a rebase conflict', async () => {
    await initFeatureRepo();
    await mkdir(join(dir, '.docs/plans'), { recursive: true });
    await writeFile(join(dir, '.docs/plans/foo.md'), '# Original plan\n');
    await git('add', '.docs/plans/foo.md');
    await git('commit', '-m', 'decide: original plan');
    const sealedHead = await git('rev-parse', 'HEAD');
    await createProtectedArtifactSeal({ projectRoot: dir, baselineCommit: sealedHead });

    await writeFile(join(dir, '.docs/plans/foo.md'), '# Approved amended plan\n');
    await git('add', '.docs/plans/foo.md');
    await git('commit', '-m', 'decide: approved plan amendment');
    await git('checkout', 'main');
    await writeFile(join(dir, 'SIBLING.md'), '# merged\n');
    await git('add', 'SIBLING.md');
    await git('commit', '-m', 'sibling merged');
    await git('checkout', 'feature/foo');
    await writeSentinel();

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
    });
    const halt = await readFile(join(dir, HALT_MARKER), 'utf8');
    const rebaseActive =
      (await fileExists(join(dir, '.git/rebase-merge'))) || (await fileExists(join(dir, '.git/rebase-apply')));

    expect({ res, halt, rebaseActive }).toEqual({
      res: 'halted',
      halt: expect.stringMatching(
        /^protected-artifact seal error[\s\S]*audited reseal[\s\S]*does not start a git rebase/m,
      ),
      rebaseActive: false,
    });
  });

  // #300: a conflict reached via the re-kick play-forward must get the SAME
  // gated /rebase resolution loop the finish-time step uses before a human HALT.

  it('#300: a wired resolver that resolves the conflict → rebased, no HALT, sentinel consumed', async () => {
    await initConflictRepo();
    await writeSentinel();

    let attempts = 0;
    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      resolveAttempts: 3,
      resolveConflict: async () => {
        attempts += 1;
        await writeFile(join(dir, 'src/feature.ts'), 'export const v = 3; // merged\n');
        await git('add', 'src/feature.ts');
        // core.editor=true → non-interactive `rebase --continue`
        await execFileAsync('git', ['-C', dir, '-c', 'core.editor=true', 'rebase', '--continue']);
        return { resolved: true };
      },
    });

    expect(res).toBe('rebased');
    expect(attempts).toBe(1);
    expect(await fileExists(join(dir, HALT_MARKER))).toBe(false);
    expect(await fileExists(join(dir, REKICK_SENTINEL))).toBe(false);
    // Rebase actually completed — nothing left paused.
    const inProgress =
      (await fileExists(join(dir, '.git/rebase-merge'))) || (await fileExists(join(dir, '.git/rebase-apply')));
    expect(inProgress).toBe(false);
  });

  it('#300: a wired resolver that never completes → halted only AFTER exhausting the cap', async () => {
    await initConflictRepo();
    await writeSentinel();

    let attempts = 0;
    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      resolveAttempts: 3,
      // Claims success but leaves the rebase paused → failed attempt, retried.
      resolveConflict: async () => {
        attempts += 1;
        return { resolved: true };
      },
    });

    expect(res).toBe('halted');
    expect(attempts).toBe(3); // exhausted the cap before parking
    expect(await fileExists(join(dir, HALT_MARKER))).toBe(true);
    expect(await fileExists(join(dir, REKICK_SENTINEL))).toBe(false);
  });

  it('completed rebase that drops feature content writes completed-rebase recovery at the re-kick halt site', async () => {
    await initConflictRepo();
    await writeSentinel();

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      resolveAttempts: 3,
      resolveConflict: async () => {
        await git('rebase', '--skip');
        return { resolved: true };
      },
    });

    const halt = await readFile(join(dir, HALT_MARKER), 'utf8');
    expect(res).toBe('halted');
    expect(halt).toContain('Review the completed rebase and restore any missing feature content.');
    expect(halt).not.toContain('git rebase --continue');
  });

  // A completed replay carries the explicit selective decision.  It may
  // re-open affected review gates, but never rewinds completed authoring or
  // BUILD merely because they precede a pending verification gate.
  // build_review is surface-scoped ('feature-codetest') and a foreign-only
  // delta preserves it.
  it('play-forward rebase with changed code paths keeps BUILD out of the selective review transition', async () => {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await mkdir(join(dir, 'src'), { recursive: true });

    // Init commit: base state
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 0;\n');
    await git('add', '.');
    await git('commit', '-m', 'init');

    // Feature branch: modify feature code
    await git('checkout', '-b', 'feature/foo');
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 1;\n');
    await git('add', '.');
    await git('commit', '-m', 'feature work');

    // Advance base: add new code file (non-conflicting)
    await git('checkout', 'main');
    await writeFile(join(dir, 'src/base-code.ts'), 'export const base = true;\n');
    await git('add', '.');
    await git('commit', '-m', 'base advance with code');

    // Back to feature for rebase
    await git('checkout', 'feature/foo');

    // Write sentinel and run rebase-first
    await writeSentinel();
    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: true,
    });

    // Clean rebase, no conflicts
    expect(res).toBe('rebased');
    expect(await fileExists(join(dir, REKICK_SENTINEL))).toBe(false);

    // BUILD is not a review surface and this fixture has no completed-BUILD
    // authority to recover.  The rebase must not invent a BUILD kickback just
    // because a downstream review needs verification.
    const build = await readVerdict(dir, 'build');
    expect(build).toBeNull();

    // build_review is 'feature-codetest': the base advance added
    // src/base-code.ts, foreign to this feature's surface, so the diff it
    // graded is unchanged and its verdict is preserved. Fail-closed still
    // governs the gates whose surface the delta actually hits (build,
    // manual_test below).
    // A surface miss is only a preservation candidate. Without a durable
    // original PASS it must reopen rather than manufacture review authority.
    expect((await readVerdict(dir, 'build_review'))?.satisfied).toBe(false);

    const manualTest = await readVerdict(dir, 'manual_test');
    expect(manualTest?.satisfied).toBe(false);
    expect(manualTest?.kickback?.from).toBe('rebase');
  });
});

// ── Task 11 wiring: rekickSweep over the REAL primitives the CLI assembles ─────

describe('engine/daemon-rekick — real-primitive sweep composition (FR-7/FR-8/FR-9)', () => {
  let base: string; // stands in for `<projectRoot>/.worktrees`
  async function gitIn(dir: string, ...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args]);
    return stdout.trim();
  }
  async function fileExists(p: string): Promise<boolean> {
    return access(p).then(
      () => true,
      () => false,
    );
  }

  // Build the EXACT RekickSweepDeps daemon-cli.ts assembles for `worktreeBase`.
  function realDeps(worktreeBase: string, last: Map<string, string>): RekickSweepDeps {
    return {
      listHaltedWorktrees: () => listHaltedWorktrees(worktreeBase),
      readHaltReason: (slug) => readHaltReason(worktreeBase, slug),
      hasRebaseInProgress: (slug) => hasRebaseInProgress(pjoin(worktreeBase, slug)),
      abortRebase: (slug) => abortRebase(pjoin(worktreeBase, slug)),
      clearMarker: (slug) => clearMarker(pjoin(worktreeBase, slug)),
      lastRekickSha: last,
      log: () => {},
    };
  }

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'rekick-compose-'));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('clears a plain halt and a mid-rebase halt (abort first), is FR-9-bounded at the same SHA', async () => {
    // Worktree A: a plain gate halt (no rebase).
    const a = join(base, 'feat-a', '.pipeline');
    await mkdir(a, { recursive: true });
    await writeFile(join(a, 'HALT'), 'prd-audit gap\n', 'utf-8');

    // Worktree B: a real conflicting rebase paused mid-flight + a HALT marker.
    const b = join(base, 'feat-b');
    await mkdir(b, { recursive: true });
    await initTestRepo(b);
    await gitIn(b, 'config', 'commit.gpgsign', 'false');
    await mkdir(join(b, 'src'), { recursive: true });
    await writeFile(join(b, 'src/x.ts'), 'export const v = 0;\n');
    await gitIn(b, 'add', '.');
    await gitIn(b, 'commit', '-m', 'init');
    await gitIn(b, 'checkout', '-b', 'feature/foo');
    await writeFile(join(b, 'src/x.ts'), 'export const v = 1; // branch\n');
    await gitIn(b, 'add', '.');
    await gitIn(b, 'commit', '-m', 'branch');
    await gitIn(b, 'checkout', 'main');
    await writeFile(join(b, 'src/x.ts'), 'export const v = 2; // base\n');
    await gitIn(b, 'add', '.');
    await gitIn(b, 'commit', '-m', 'base');
    await gitIn(b, 'checkout', 'feature/foo');
    await gitIn(b, 'rebase', 'main').catch(() => undefined); // pauses at conflict
    await mkdir(join(b, '.pipeline'), { recursive: true });
    await writeFile(join(b, '.pipeline/HALT'), 'rebase conflict\n', 'utf-8');
    expect(await hasRebaseInProgress(b)).toBe(true);

    const last = new Map<string, string>();
    const deps = realDeps(base, last);
    const res = await rekickSweep(deps, SHA_B);

    expect(res.cleared.sort()).toEqual(['feat-a', 'feat-b']);
    // A: marker cleared, reason preserved, sentinel written.
    expect(await fileExists(join(base, 'feat-a', HALT_MARKER))).toBe(false);
    expect(await fileExists(join(base, 'feat-a', REKICK_SENTINEL))).toBe(true);
    expect(await readFile(join(base, 'feat-a', HALT_CLEARED_MARKER), 'utf-8')).toContain('prd-audit gap');
    // B: the paused rebase was aborted BEFORE the marker cleared.
    expect(await hasRebaseInProgress(b)).toBe(false);
    expect(await fileExists(join(b, HALT_MARKER))).toBe(false);
    expect(await fileExists(join(b, REKICK_SENTINEL))).toBe(true);

    // FR-9: a second sweep at the SAME SHA clears nothing (both bounded).
    // (re-create markers to prove the guard, not the absence of markers)
    await writeFile(join(base, 'feat-a', HALT_MARKER), 'halted again\n', 'utf-8');
    const res2 = await rekickSweep(deps, SHA_B);
    expect(res2.cleared).toEqual([]);
    expect(res2.skipped).toContain('feat-a');
  });
});

// ── Task 8: strict merged-history verification on rekick play-forward ──────
//
// `resumeRebaseFirst` accepts `runGh`/`prUrl`/`slug` and only returns
// `'already_shipped'` after the injected strict verifier returns valid.
// Missing or unavailable evidence writes HALT; non-merged PRs keep the normal
// rebase-resolution flow.
describe('engine/daemon-rekick — strict merged-history verification', () => {
  let dir: string;
  let events: ConductorEventEmitter;
  const PR_URL = 'https://github.com/jstoup111/ai-conductor/pull/358';

  async function git(...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args]);
    return stdout.trim();
  }
  async function fileExists(p: string): Promise<boolean> {
    return access(p).then(
      () => true,
      () => false,
    );
  }

  function makeGhFake(opts: { state?: string; throws?: boolean } = {}): {
    runGh: (args: string[], o: { cwd: string }) => Promise<{ stdout: string }>;
    calls: string[][];
  } {
    const calls: string[][] = [];
    const runGh = async (args: string[]) => {
      calls.push([...args]);
      if (opts.throws) throw new Error('gh runner failed');
      return {
        stdout: JSON.stringify({
          state: opts.state ?? 'OPEN',
          mergeable: 'MERGEABLE',
          statusCheckRollup: [],
          labels: [],
        }),
      };
    };
    return { runGh, calls };
  }

  // Non-conflicting: advanced base, clean rebase (same shape as the FR-12
  // "advanced base" test above).
  async function initAdvancingRepo(): Promise<{ baseSha: string }> {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/feature.ts'), 'export const foo = 1;\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    await git('checkout', '-b', 'feature/foo');
    await writeFile(join(dir, 'src/other.ts'), 'export const bar = 2;\n');
    await git('add', '.');
    await git('commit', '-m', 'feature work');
    await git('checkout', 'main');
    await writeFile(join(dir, 'SIBLING.md'), '# merged\n');
    await git('add', '.');
    await git('commit', '-m', 'sibling merged');
    const baseSha = await git('rev-parse', 'HEAD');
    await git('checkout', 'feature/foo');
    return { baseSha };
  }

  async function writeSentinel(): Promise<void> {
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(join(dir, REKICK_SENTINEL), 'rekick\n', 'utf-8');
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rekick-guard-'));
    events = new ConductorEventEmitter();
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("happy: MERGED verdict — no performRebase-driven rebase, resumeRebaseFirst returns 'already_shipped', log names the out-of-band merge", async () => {
    const { baseSha } = await initAdvancingRepo();
    const branchBefore = await git('rev-parse', 'feature/foo');
    await writeSentinel();
    const { runGh } = makeGhFake({ state: 'MERGED' });

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      runGh,
      prUrl: PR_URL,
      slug: 'feature-a',
      verifyMergedShipment: async () => ({ kind: 'verified' }),
    });

    expect(res).toBe('already_shipped');
    // The advanced base must NOT have been integrated — no rebase ran.
    const branchAfter = await git('rev-parse', 'feature/foo');
    expect(branchAfter).toBe(branchBefore);
    expect(await fileExists(join(dir, HALT_MARKER))).toBe(false);
    void baseSha;
  });

  it('recordless merged history preserves work and writes a durable-evidence HALT', async () => {
    await initAdvancingRepo();
    await writeSentinel();
    const { runGh } = makeGhFake({ state: 'MERGED' });

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      runGh,
      prUrl: PR_URL,
      slug: 'feature-a',
      verifyMergedShipment: async () => ({ kind: 'halt', reason: 'shipped-record-missing' }),
    });

    expect(await readFile(join(dir, HALT_MARKER), 'utf-8')).toContain('shipped-record-missing');
    expect(res).toBe('halted');
  });

  it.each([
    ['OPEN', { state: 'OPEN' }],
    ['CLOSED', { state: 'CLOSED' }],
    ['NOTFOUND', { state: 'NOTFOUND' }],
    ['UNKNOWN', { state: 'UNKNOWN' }],
  ] as const)(
    'negative: %s verdict — byte-identical pass-through to the existing gated rebase-resolution flow (rebases as today)',
    async (_label, ghOpts) => {
      const { baseSha } = await initAdvancingRepo();
      await writeSentinel();
      const { runGh } = makeGhFake(ghOpts);

      const res = await resumeRebaseFirst({
        worktreePath: dir,
        localBase: 'main',
        events,
        ranManualTest: true,
        runGh,
        prUrl: PR_URL,
        slug: 'feature-a',
      });

      // Existing flow: the advanced base IS integrated (rebased), unchanged.
      expect(res).toBe('rebased');
      const branchContainsBase = await execFileAsync('git', [
        '-C',
        dir,
        'merge-base',
        '--is-ancestor',
        baseSha,
        'feature/foo',
      ]).then(
        () => true,
        () => false,
      );
      expect(branchContainsBase).toBe(true);
      expect(await fileExists(join(dir, REKICK_SENTINEL))).toBe(false);
    },
  );

  it('merge-state unavailability halts without rebasing', async () => {
    await initAdvancingRepo();
    await writeSentinel();
    const { runGh } = makeGhFake({ throws: true });

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: true,
      runGh,
      prUrl: PR_URL,
      slug: 'feature-a',
    });

    expect(res).toBe('halted');
  });

  it('negative: no pr_url recorded — zero gh calls, existing flow proceeds unchanged', async () => {
    const { baseSha } = await initAdvancingRepo();
    await writeSentinel();
    const { runGh, calls } = makeGhFake({ state: 'MERGED' });

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: true,
      runGh,
      // prUrl deliberately omitted.
    } as never);

    expect(calls).toHaveLength(0);
    expect(res).toBe('rebased');
    const branchContainsBase = await execFileAsync('git', [
      '-C',
      dir,
      'merge-base',
      '--is-ancestor',
      baseSha,
      'feature/foo',
    ]).then(
      () => true,
      () => false,
    );
    expect(branchContainsBase).toBe(true);
  });

  it('missing feature identity halts rather than treating a merged PR as shipped', async () => {
    await initAdvancingRepo();
    await writeSentinel();

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: true,
      prUrl: PR_URL,
      // No slug means durable evidence cannot be evaluated.
    });

    expect(res).toBe('halted');
  });
});

// ── Valid merged-history resume continues through the ordinary completion
// boundary without manufacturing terminal markers. ─────────────────────────
//
// Per the ADR/plan (Task 8), `resumeRebaseFirst`'s `'already_shipped'`
// outcome is consumed by daemon-cli.ts's `runConductorInWorktree` closure
// (wired through `makeFeatureRunnerDeps`, daemon-deps.ts:62/99) — NOT by
// `rekickSweep` (that function only ever clears/aborts HALT markers; it does
// not call `resumeRebaseFirst` at all, confirmed by inspection). That closure
// is unexported and requires a full daemon/provider/tmux harness to invoke
// directly (see test/engine/daemon-cli-rekick-sentinel-park-guard.test.ts's
// header comment, which documents the same constraint for a neighboring call
// site and resorts to source-assembly assertions for that reason).
//
// This test instead drives the REAL production seam one layer down: the
// `runConductor` injection point of `makeRunFeature` (daemon-runner.ts). It
// mirrors daemon-cli: a verified `'already_shipped'` result continues through
// the ordinary conductor boundary rather than creating finish-choice/DONE or
// a processed marker itself.
describe('engine/daemon-rekick — verified merged-history continuation', () => {
  let dir: string;
  let worktreeBase: string;
  let processedDir: string;
  let events: ConductorEventEmitter;
  const PR_URL = 'https://github.com/jstoup111/ai-conductor/pull/358';
  const SLUG = 'merged-out-of-band';

  async function git(...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args]);
    return stdout.trim();
  }
  async function fileExists(p: string): Promise<boolean> {
    return access(p).then(
      () => true,
      () => false,
    );
  }

  function makeGhFake(opts: { state?: string; throws?: boolean } = {}): {
    runGh: (args: string[], o: { cwd: string }) => Promise<{ stdout: string }>;
    calls: string[][];
  } {
    const calls: string[][] = [];
    const runGh = async (args: string[]) => {
      calls.push([...args]);
      if (opts.throws) throw new Error('gh runner failed');
      return {
        stdout: JSON.stringify({
          state: opts.state ?? 'OPEN',
          mergeable: 'MERGEABLE',
          statusCheckRollup: [],
          labels: [],
        }),
      };
    };
    return { runGh, calls };
  }

  async function initAdvancingRepo(): Promise<void> {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/feature.ts'), 'export const foo = 1;\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    await git('checkout', '-b', 'feature/foo');
    await writeFile(join(dir, 'src/other.ts'), 'export const bar = 2;\n');
    await git('add', '.');
    await git('commit', '-m', 'feature work');
    await git('checkout', 'main');
    await writeFile(join(dir, 'SIBLING.md'), '# merged\n');
    await git('add', '.');
    await git('commit', '-m', 'sibling merged');
    await git('checkout', 'feature/foo');
  }

  async function writeSentinel(): Promise<void> {
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(join(dir, REKICK_SENTINEL), 'rekick\n', 'utf-8');
  }

  beforeEach(async () => {
    worktreeBase = await mkdtemp(join(tmpdir(), 'rekick-sweep-wt-'));
    dir = join(worktreeBase, SLUG);
    await mkdir(dir, { recursive: true });
    processedDir = await mkdtemp(join(tmpdir(), 'rekick-sweep-processed-'));
    events = new ConductorEventEmitter();
  });
  afterEach(async () => {
    await rm(worktreeBase, { recursive: true, force: true });
    await rm(processedDir, { recursive: true, force: true });
  });

  it('verified merged history continues through the ordinary completion boundary without synthetic markers', async () => {
    await initAdvancingRepo();
    await writeSentinel();
    const branchBefore = await git('rev-parse', 'feature/foo');
    const { runGh } = makeGhFake({ state: 'MERGED' });

    const logs: string[] = [];
    const log = (m: string) => logs.push(m);
    let realConductorInvoked = false;

    const deps: FeatureRunnerDeps = {
      dispatchAdmission: 'acquire',
      createWorktree: async () => ({ path: dir, branch: 'feature/foo' }),
      // A valid merged record allows the normal conductor path to continue;
      // it must not manufacture finish-choice/DONE markers or process-cache
      // state before that ordinary completion boundary verifies the result.
      runConductor: async (wt) => {
        const res = await resumeRebaseFirst({
          worktreePath: wt.path,
          localBase: 'main',
          events,
          ranManualTest: false,
          runGh,
          prUrl: PR_URL,
          slug: SLUG,
          verifyMergedShipment: async () => ({ kind: 'verified' }),
          log,
        });
        if (res === 'already_shipped') {
          log(`merged shipment evidence verified; continuing normal completion from ${branchBefore}`);
        }
        realConductorInvoked = true;
      },
      readOutcome: async (wt): Promise<WorktreeOutcome> => {
        const done = await fileExists(join(wt.path, '.pipeline', 'DONE'));
        if (!done) return { done: false, halted: false };
        const finishChoice = (
          await readFile(join(wt.path, '.pipeline', 'finish-choice'), 'utf-8').catch(() => '')
        ).trim();
        return {
          done: true,
          halted: false,
          finishChoice: finishChoice as WorktreeOutcome['finishChoice'],
          prUrl: PR_URL,
        };
      },
      teardownWorktree: async () => {},
      markProcessed: async (slug, prUrl) => {
        await mkdir(processedDir, { recursive: true });
        await writeFile(
          join(processedDir, slug),
          `${JSON.stringify({ status: 'shipped', prUrl: prUrl ?? null })}\n`,
          'utf-8',
        );
      },
      daemon: false,
      provider: { invoke: async () => ({ success: true, output: '', exitCode: 0 }) },
      project: 'test-project',
      log,
    };

    const run = makeRunFeature(deps);
    const item: BacklogItem = { slug: SLUG };
    const outcome = await run(item);

    expect(realConductorInvoked).toBe(true);
    expect(await fileExists(join(processedDir, SLUG))).toBe(false);
    expect(await fileExists(join(dir, '.pipeline', 'finish-choice'))).toBe(false);
    expect(await fileExists(join(dir, '.pipeline', 'DONE'))).toBe(false);
    expect(logs.some((l) => /merged shipment evidence verified/.test(l))).toBe(true);
    expect(outcome.status).toBe('error');
  });
});

// ── #436: pre-loop rebase (resumeRebaseFirst) must stamp conduct-state's
// `rebase` field the SAME way the finish-time `runRebaseStep` does ─────────
//
// `runRebaseStep` (conductor.ts) runs the rebase step INSIDE the gate loop:
// on a successful step it falls through to the generic step-completion path
// (conductor.ts ~2947) which calls `saveStepStatus(this.stateFilePath,
// 'rebase', 'done')` — so conduct-state.json's `rebase` field is stamped
// `'done'` in lockstep with the `.pipeline/gates/rebase.json` verdict that
// `applyRebaseVerdicts` writes.
//
// The daemon's re-kick play-forward path calls `resumeRebaseFirst` BEFORE
// the conductor's gate loop starts (a "pre-loop" rebase) — it writes the
// SAME `.pipeline/gates/rebase.json` verdict via `applyRebaseVerdicts`, but
// it never touches conduct-state.json. When the gate loop resumes it reads
// a `satisfied: true` gate verdict for `rebase`, yet conduct-state.json's
// `rebase` field is still `undefined`/`'pending'` — a silent, unmarked-state
// divergence between the two records of "did the rebase step run".
describe('engine/daemon-rekick — #436: pre-loop rebase must stamp state.rebase', () => {
  let dir: string;
  let events: ConductorEventEmitter;
  const STATE_PATH_REL = '.pipeline/conduct-state.json';

  async function git(...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args]);
    return stdout.trim();
  }

  async function initFeatureRepo(): Promise<void> {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/feature.ts'), 'export const foo = 1;\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    await git('checkout', '-b', 'feature/foo');
    await writeFile(join(dir, 'src/other.ts'), 'export const bar = 2;\n');
    await git('add', '.');
    await git('commit', '-m', 'feature work');
  }

  async function writeSentinel(): Promise<void> {
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(join(dir, REKICK_SENTINEL), 'rekick\n', 'utf-8');
  }

  async function writeInitialConductState(): Promise<void> {
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    // A feature mid-flight, having reached the `rebase` gate but not yet
    // run it — the shape conduct-state.json is in the instant BEFORE a
    // daemon re-kick fires resumeRebaseFirst pre-loop.
    await writeFile(
      join(dir, STATE_PATH_REL),
      JSON.stringify({ build: 'done', last_step: 'build' }, null, 2) + '\n',
      'utf-8',
    );
  }

  async function fileExists(p: string): Promise<boolean> {
    return access(p).then(
      () => true,
      () => false,
    );
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rekick-436-'));
    events = new ConductorEventEmitter();
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('halts a clean play-forward rebase when recorded completed BUILD evidence is unavailable', async () => {
    await initFeatureRepo();
    await writeInitialConductState();

    // Advance base non-conflicting (mirrors the FR-12 "advanced base" fixture).
    await git('checkout', 'main');
    await writeFile(join(dir, 'SIBLING.md'), '# merged\n');
    await git('add', '.');
    await git('commit', '-m', 'sibling merged');
    await git('checkout', 'feature/foo');

    await writeSentinel();
    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: true,
    });
    expect(res).toBe('halted');
    await expect(readFile(join(dir, HALT_MARKER), 'utf8')).resolves.toContain(
      'completed BUILD evidence is unavailable after rebase',
    );
    expect(await readVerdict(dir, 'rebase')).toBeNull();
  });

  // Negative path: a conflicted pre-loop rebase must NOT stamp state.rebase.
  // recordRebaseStepCompletion is still called (same call site as the clean
  // path above) but is a no-op on 'conflict_halt' outcomes — the shared
  // helper gates on outcome kind, not on whether it ran at all. This test
  // distinguishes "never ran" (state.rebase undefined, no HALT) from "ran
  // but conflicted" (state.rebase ALSO undefined, but a HALT is present) —
  // only the HALT file tells the two apart.
  it('conflicted play-forward rebase (resolution exhausted): state.rebase stays unset and HALT is left in place', async () => {
    // Branch and base edit the SAME file differently → guaranteed conflict
    // (mirrors initConflictRepo in the FR-12 describe block above).
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 0;\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    await git('checkout', '-b', 'feature/foo');
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 1; // branch\n');
    await git('add', '.');
    await git('commit', '-m', 'branch');
    await git('checkout', 'main');
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 2; // base\n');
    await git('add', '.');
    await git('commit', '-m', 'base');
    await git('checkout', 'feature/foo');

    await writeInitialConductState();

    // Confirm the "never ran" baseline: no HALT, no state.rebase, before
    // resumeRebaseFirst is even invoked.
    expect(await readVerdict(dir, 'rebase')).toBeNull();
    const beforeState = await readState(join(dir, STATE_PATH_REL));
    const before = beforeState.ok ? beforeState.value : {};
    expect(before.rebase).toBeUndefined();

    await writeSentinel();
    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      // No resolver wired → resolution is exhausted immediately and the
      // conflict is re-parked via the existing HALT path (mirrors the
      // FR-12 "no resolver wired" test above).
    });

    expect(res).toBe('halted');

    // The HALT is present — the rebase DID run and DID hit a real conflict.
    expect(await fileExists(join(dir, HALT_MARKER))).toBe(true);

    // Yet conduct-state.json's `rebase` field is STILL undefined — the
    // shared helper's outcome gate means a conflict_halt outcome is a
    // no-op, so this is indistinguishable from "never ran" by state alone.
    // Only the HALT file (asserted above) tells the two states apart.
    const stateResult = await readState(join(dir, STATE_PATH_REL));
    expect(stateResult.ok).toBe(true);
    const state = stateResult.ok ? stateResult.value : {};
    expect(state.rebase).toBeUndefined();

    // Sanity: unaffected fields from before the re-kick are left untouched.
    expect(state.build).toBe('done');
  });

  it('refuses setup-only play-forward resolution once and preserves the paused-rebase recovery', async () => {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 0;\n');
    await git('add', '.');
    await git('commit', '-m', 'init');
    await git('checkout', '-b', 'feature/foo');
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 1; // branch\n');
    await git('add', '.');
    await git('commit', '-m', 'branch');
    await git('checkout', 'main');
    await writeFile(join(dir, 'src/feature.ts'), 'export const v = 2; // base\n');
    await git('add', '.');
    await git('commit', '-m', 'base');
    await git('checkout', 'feature/foo');
    await writeInitialConductState();
    await writeSentinel();

    let calls = 0;
    const refusals: ConductorEvent[] = [];
    events.on('step_refused', (event) => {
      refusals.push(event);
    });
    const result = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      resolveAttempts: 3,
      resolveConflict: async () => {
        calls += 1;
        return {
          resolved: false,
          reason: 'provider setup unavailable',
          providerSetupExhaustion: { candidates: [] },
        } as never;
      },
    });

    expect(result).toBe('halted');
    expect(calls).toBe(1);
    const stateResult = await readState(join(dir, STATE_PATH_REL));
    expect(stateResult.ok).toBe(true);
    expect(stateResult.ok && stateResult.value.rebase).toBe('refused');
    expect((await readVerdict(dir, 'rebase'))?.satisfied).toBe(false);
    await expect(readFile(join(dir, HALT_MARKER), 'utf8')).resolves.toContain('git rebase --continue');
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({ step: 'rebase', kind: 'needs-human' });
  });
});

// ── Task 7 (#486): Regression — capped worktree feature is skipped by the sweep ──
//
// The regression this test proves: when a feature is built inside a worktree,
// reaches the no-evidence cap, and gets auto-parked (marker written), the
// daemon's sweep (bound to main root) must see the marker and skip the feature
// in the SAME sweep, without attempting abort/clear.
describe('engine/daemon-rekick — Task 7 regression (#486)', () => {
  let mainRepoDir: string;
  let worktreeDir: string;
  const SLUG = 'test-feature-task7';
  const MAX_ATTEMPTS = 3;

  async function git(dir: string, ...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args]);
    return stdout.trim();
  }

  async function fileExists(p: string): Promise<boolean> {
    return access(p).then(
      () => true,
      () => false,
    );
  }

  beforeEach(async () => {
    // Create a temp parent for both main repo and worktree
    const base = await mkdtemp(join(tmpdir(), 'task7-regression-'));
    mainRepoDir = join(base, 'main-repo');
    worktreeDir = join(base, 'worktrees', SLUG);

    // Initialize main repo
    await mkdir(mainRepoDir, { recursive: true });
    await initTestRepo(mainRepoDir);
    await git(mainRepoDir, 'config', 'commit.gpgsign', 'false');

    // Create initial commit
    await mkdir(join(mainRepoDir, 'src'), { recursive: true });
    await writeFile(join(mainRepoDir, 'src/main.ts'), 'export const main = true;\n');
    await git(mainRepoDir, 'add', '.');
    await git(mainRepoDir, 'commit', '-m', 'init: main repo');

    // Create feature branch
    await git(mainRepoDir, 'checkout', '-b', `feature/${SLUG}`);
    await mkdir(join(mainRepoDir, 'src'), { recursive: true });
    await writeFile(join(mainRepoDir, 'src/feature.ts'), 'export const feature = 1;\n');
    await git(mainRepoDir, 'add', '.');
    await git(mainRepoDir, 'commit', '-m', 'feat: initial feature work');

    // Back to main before creating worktree
    await git(mainRepoDir, 'checkout', 'main');

    // Add a linked worktree from the feature branch
    await mkdir(join(base, 'worktrees'), { recursive: true });
    await git(mainRepoDir, 'worktree', 'add', '-b', `wt-${SLUG}`, worktreeDir, `feature/${SLUG}`);

    // Worktree is now checked out on the feature branch
    // Reset cache before test runs
    __resetResolveCacheForTests();
  });

  afterEach(async () => {
    // Clean up the git worktree before removing directories
    try {
      await git(mainRepoDir, 'worktree', 'remove', '--force', worktreeDir);
    } catch {
      // Worktree might already be gone
    }
    // Clean up entire temp tree
    const base = join(mainRepoDir, '..');
    await rm(base, { recursive: true, force: true });
    __resetResolveCacheForTests();
  });

  it('capped worktree feature parks at main root and sweep skips it (#486)', async () => {
    // Step 1: Seed no-evidence attempts >= cap in the worktree
    const pipelineDir = join(worktreeDir, '.pipeline');
    await mkdir(pipelineDir, { recursive: true });
    const evidenceData = {
      noEvidenceAttempts: MAX_ATTEMPTS,
      stamps: [],
    };
    await writeFile(join(pipelineDir, 'task-evidence.json'), JSON.stringify(evidenceData, null, 2), 'utf-8');

    // Step 2: Call checkAndAutoPark from the worktree
    // This should write the marker to the MAIN root, not the worktree
    const parkResult = await checkAndAutoPark(worktreeDir, SLUG, {
      daemon: true,
      // `maxAttempts` (the no-evidence durable-counter park path) was
      // removed (#773 Task 13); a park now only fires from an explicit
      // `reason`, which this test still supplies.
      reason: `no completion evidence after ${MAX_ATTEMPTS} attempts`,
    });

    expect(parkResult.parked).toBe(true);

    // Step 3: Verify marker is written at MAIN root, not worktree
    const mainMarkerPath = join(mainRepoDir, '.daemon', 'parked', SLUG);
    const worktreeMarkerPath = join(worktreeDir, '.daemon', 'parked', SLUG);

    expect(await fileExists(mainMarkerPath)).toBe(true);
    expect(await fileExists(worktreeMarkerPath)).toBe(false); // Key assertion for #486

    // Verify marker content contains auto-parked provenance
    const markerContent = await readFile(mainMarkerPath, 'utf-8');
    expect(markerContent).toContain('auto-parked:');

    // Step 4: Verify isOperatorParked sees the marker from the main root
    const isParked = await isOperatorParked(mainRepoDir, SLUG);
    expect(isParked).toBe(true);

    // Also verify from worktree root (resolves to main root)
    const isParkedFromWorktree = await isOperatorParked(worktreeDir, SLUG);
    expect(isParkedFromWorktree).toBe(true);

    // Step 5: Create HALT marker for the sweep to find
    await writeFile(join(pipelineDir, 'HALT'), 'capped at no-evidence\n', 'utf-8');

    // Step 6: Set up sweep deps (bound to main root, as daemon-cli does)
    const traces: string[] = [];
    const deps: RekickSweepDeps = {
      listHaltedWorktrees: async () => [SLUG],
      readHaltReason: async () => 'capped at no-evidence',
      hasRebaseInProgress: async () => false,
      abortRebase: async () => {
        traces.push('abortRebase called');
        throw new Error('should not be called for operator-parked slug');
      },
      clearMarker: async () => {
        traces.push('clearMarker called');
        throw new Error('should not be called for operator-parked slug');
      },
      lastRekickSha: new Map(),
      log: (msg) => traces.push(`log: ${msg}`),
      // Key: isOperatorParked bound to main root as daemon-cli does
      isOperatorParked: async (slug) => isOperatorParked(mainRepoDir, slug),
    };

    // Step 7: Run the sweep
    const sweepResult = await rekickSweep(deps, SHA_B);

    // Step 8: Verify sweep behavior
    // Feature should be skipped (not cleared)
    expect(sweepResult.skipped).toContain(SLUG);
    expect(sweepResult.cleared).not.toContain(SLUG);

    // Verify no abort or clear was attempted
    expect(traces).not.toContain('abortRebase called');
    expect(traces).not.toContain('clearMarker called');

    // Verify the operator-parked skip log line
    expect(traces.some((t) => t === `log: re-kick ${SLUG}: skipped — operator-parked`)).toBe(true);

    // Verify marker is still intact at main root (untouched by sweep)
    expect(await fileExists(mainMarkerPath)).toBe(true);
    expect(await readFile(mainMarkerPath, 'utf-8')).toContain('auto-parked:');
  });

  it('automatic marker skips the re-kick without changing HALT, adding REKICK, or recording its SHA', async () => {
    const pipelineDir = join(worktreeDir, '.pipeline');
    const haltPath = join(pipelineDir, 'HALT');
    const rekickPath = join(pipelineDir, REKICK_SENTINEL);
    await mkdir(pipelineDir, { recursive: true });
    await writeFile(haltPath, 'terminal daemon failure\n', 'utf-8');
    await checkAndAutoPark(worktreeDir, SLUG, { daemon: true, reason: 'terminal daemon failure' });
    const lastRekickSha = new Map<string, string>();

    const result = await rekickSweep(
      {
        listHaltedWorktrees: async () => [SLUG],
        readHaltReason: async () => 'terminal daemon failure',
        hasRebaseInProgress: async () => false,
        abortRebase: async () => {
          throw new Error('must not abort an automatic park');
        },
        clearMarker: async () => {
          throw new Error('must not clear an automatic park');
        },
        lastRekickSha,
        isOperatorParked: async (slug) => isOperatorParked(mainRepoDir, slug),
      },
      SHA_B,
    );

    expect({
      result,
      halt: await readFile(haltPath, 'utf-8'),
      rekickExists: await fileExists(rekickPath),
      hasLastRekickSha: lastRekickSha.has(SLUG),
    }).toEqual({
      result: { cleared: [], skipped: [SLUG] },
      halt: 'terminal daemon failure\n',
      rekickExists: false,
      hasLastRekickSha: false,
    });
  });
});

// ── Task 15 (#486): Wire reconciliation at sweep start + same-sweep skip e2e ───
//
// Pre-seed a stranded marker at worktree `.daemon/parked/<slug>`, invoke the sweep
// wrapper, and verify: (1) marker moved to main root, (2) slug skipped in SAME sweep
describe('engine/daemon-rekick — Task 15: reconcile stranded markers at sweep start (#486)', () => {
  let mainRepoDir: string;
  let worktreeDir: string;
  const SLUG = 'test-feature-task15';

  async function git(dir: string, ...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args]);
    return stdout.trim();
  }

  async function fileExists(p: string): Promise<boolean> {
    return access(p).then(
      () => true,
      () => false,
    );
  }

  beforeEach(async () => {
    // Create a temp parent for the main repo
    const base = await mkdtemp(join(tmpdir(), 'task15-reconcile-'));
    mainRepoDir = join(base, 'main-repo');
    // Worktrees are stored inside the main repo at .worktrees/<slug>
    worktreeDir = join(mainRepoDir, '.worktrees', SLUG);

    // Initialize main repo
    await mkdir(mainRepoDir, { recursive: true });
    await initTestRepo(mainRepoDir);
    await git(mainRepoDir, 'config', 'commit.gpgsign', 'false');

    // Create initial commit
    await mkdir(join(mainRepoDir, 'src'), { recursive: true });
    await writeFile(join(mainRepoDir, 'src/main.ts'), 'export const main = true;\n');
    await git(mainRepoDir, 'add', '.');
    await git(mainRepoDir, 'commit', '-m', 'init: main repo');

    // Create feature branch
    await git(mainRepoDir, 'checkout', '-b', `feature/${SLUG}`);
    await mkdir(join(mainRepoDir, 'src'), { recursive: true });
    await writeFile(join(mainRepoDir, 'src/feature.ts'), 'export const feature = 1;\n');
    await git(mainRepoDir, 'add', '.');
    await git(mainRepoDir, 'commit', '-m', 'feat: initial feature work');

    // Back to main before creating worktree
    await git(mainRepoDir, 'checkout', 'main');

    // Add a linked worktree from the feature branch (stored inside .worktrees/)
    await mkdir(join(mainRepoDir, '.worktrees'), { recursive: true });
    await git(mainRepoDir, 'worktree', 'add', '-b', `wt-${SLUG}`, worktreeDir, `feature/${SLUG}`);

    // Reset cache before test runs
    __resetResolveCacheForTests();
  });

  afterEach(async () => {
    // Clean up the git worktree before removing directories
    try {
      await git(mainRepoDir, 'worktree', 'remove', '--force', worktreeDir);
    } catch {
      // Worktree might already be gone
    }
    // Clean up entire temp tree
    const base = join(mainRepoDir, '..');
    await rm(base, { recursive: true, force: true });
    __resetResolveCacheForTests();
  });

  it('pre-seeded stranded marker: reconciliation runs at sweep start, marker moves to main, slug skipped in same sweep', async () => {
    // Step 1: Pre-seed a stranded marker at worktree .daemon/parked/
    // (simulating a marker that was written from a worktree before the fix)
    const strandedMarkerDir = join(worktreeDir, '.daemon', 'parked');
    await mkdir(strandedMarkerDir, { recursive: true });
    const strandedMarkerBody = `auto-parked: reason for parking
date: 2026-07-10
`;
    await writeFile(join(strandedMarkerDir, SLUG), strandedMarkerBody, 'utf-8');

    // Verify pre-condition: marker is at worktree, not at main
    const worktreeMarkerPath = join(worktreeDir, '.daemon', 'parked', SLUG);
    const mainMarkerPath = join(mainRepoDir, '.daemon', 'parked', SLUG);
    expect(await fileExists(worktreeMarkerPath)).toBe(true);
    expect(await fileExists(mainMarkerPath)).toBe(false);

    // Step 2: Create HALT marker so the sweep will find the slug
    const pipelineDir = join(worktreeDir, '.pipeline');
    await mkdir(pipelineDir, { recursive: true });
    await writeFile(join(pipelineDir, 'HALT'), 'pre-existing halt\n', 'utf-8');

    // Step 3: Set up sweep deps (bound to main root, as daemon-cli does)
    // The critical test: when rekickSweep runs, it should FIRST call
    // reconcileStrandedParkMarkers (not done here yet — this test should FAIL),
    // which moves the marker, then the sweep gate sees it at the main root
    // and skips the slug in the SAME sweep.
    const traces: string[] = [];
    const deps: RekickSweepDeps = {
      listHaltedWorktrees: async () => [SLUG],
      readHaltReason: async () => 'pre-existing halt',
      hasRebaseInProgress: async () => false,
      abortRebase: async () => {
        traces.push('abortRebase called');
        throw new Error('should not call abort for operator-parked slug');
      },
      clearMarker: async () => {
        traces.push('clearMarker called');
        throw new Error('should not call clear for operator-parked slug');
      },
      lastRekickSha: new Map(),
      log: (msg) => traces.push(`log: ${msg}`),
      // isOperatorParked bound to main root as daemon-cli does
      isOperatorParked: async (slug) => isOperatorParked(mainRepoDir, slug),
    };

    // Step 4: Reconcile stranded markers (as daemon-cli does at the top of the sweep wrapper)
    const logs: string[] = [];
    await reconcileStrandedParkMarkers(mainRepoDir, (msg) => logs.push(msg));

    // Step 5: Run the sweep (which now sees the marker at main root and skips in same sweep)
    const sweepResult = await rekickSweep(deps, SHA_B);

    // Step 6: Verify the marker was moved to main root
    expect(await fileExists(worktreeMarkerPath)).toBe(false);
    expect(await fileExists(mainMarkerPath)).toBe(true);
    const mainMarkerContent = await readFile(mainMarkerPath, 'utf-8');
    expect(mainMarkerContent).toBe(strandedMarkerBody);

    // Step 7: Verify sweep saw the marker at main root and skipped the slug
    expect(sweepResult.skipped).toContain(SLUG);
    expect(sweepResult.cleared).not.toContain(SLUG);

    // Verify no abort or clear was attempted
    expect(traces).not.toContain('abortRebase called');
    expect(traces).not.toContain('clearMarker called');

    // Verify the operator-parked skip log line
    expect(traces.some((t) => t === `log: re-kick ${SLUG}: skipped — operator-parked`)).toBe(true);
  });
});

// ── Post-rebase build pre-verify on the re-kick path ──────────────────────────
//
// Regression cover for the 2026-07-28 incident on
// `codex-fresh-session-per-step-contract`: a daemon re-kick rebased an
// evidence-complete branch (all 10 `Task:` trailers present) onto latest main
// and unconditionally re-opened the `build` gate, which dispatched a full
// build agent that redid already-committed work. `task-status.json` rows are
// never flipped to `completed` by anything in the engine, so the durable
// authority is the `Task:` trailer union on the branch — the build predicate
// already unions them (adr-2026-07-23), but the re-kick path never asked it.
//
// Real local git (rebase semantics are the subject); no third-party calls.
describe('engine/daemon-rekick — post-rebase build pre-verify (adr-2026-07-08)', () => {
  let dir: string;
  let events: ConductorEventEmitter;

  async function git(...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args]);
    return stdout.trim();
  }

  /**
   * Feature branch whose plan declares `taskIds`, with a `Task:` trailer commit
   * for each id in `trailered`. `.pipeline/task-status.json` is written all
   * `pending` — exactly the live shape, since no engine writer sets `completed`.
   */
  async function initFeatureRepo(taskIds: string[], trailered: string[]): Promise<void> {
    await initTestRepo(dir);
    await git('config', 'commit.gpgsign', 'false');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/feature.ts'), 'export const foo = 1;\n');
    await mkdir(join(dir, '.docs/plans'), { recursive: true });
    await writeFile(
      join(dir, '.docs/plans/foo.md'),
      '# Implementation Plan: foo\n\n## Tasks\n\n' +
        taskIds.map((id) => `### Task ${id} — Do thing ${id}\n\nBody.\n`).join('\n'),
    );
    await git('add', '.');
    await git('commit', '-m', 'init');
    await git('checkout', '-b', 'feature/foo');
    for (const id of trailered) {
      await writeFile(join(dir, `src/task-${id}.ts`), `export const t${id} = ${id};\n`);
      await git('add', '.');
      await git('commit', '-m', `feat: task ${id}\n\nTask: ${id}`);
    }
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(join(dir, '.pipeline/conduct-state.json'), JSON.stringify({ feature_desc: 'foo' }, null, 2));
    await writeFile(
      join(dir, '.pipeline/task-status.json'),
      JSON.stringify(
        {
          plan_ref: '.docs/plans/foo.md',
          tasks: taskIds.map((id) => ({ id, name: `Do thing ${id}`, status: 'pending' })),
        },
        null,
        2,
      ) + '\n',
    );
    await seedCleanFeatureSimplifyRecord(dir);
    await writeFile(join(dir, REKICK_SENTINEL), 'rekick\n', 'utf-8');
  }

  /** Advance `main` with a runtime-code change so the rebase outcome is `changed`. */
  async function advanceBaseWithCode(): Promise<void> {
    await git('checkout', 'main');
    await writeFile(join(dir, 'src/sibling.ts'), 'export const sibling = 3;\n');
    // Add ONLY the sibling file: `git add .` here would sweep the untracked
    // `.pipeline/` fixture (sentinel included) into the base commit, and the
    // checkout back to the feature branch would then delete it.
    await git('add', 'src/sibling.ts');
    await git('commit', '-m', 'sibling merged');
    await git('checkout', 'feature/foo');
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rekick-preverify-'));
    events = new ConductorEventEmitter();
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps the build gate satisfied when every plan task carries a Task: trailer, despite all-pending rows', async () => {
    await initFeatureRepo(['1', '2'], ['1', '2']);
    await advanceBaseWithCode();

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
    });

    expect(res).toBe('rebased');
    const build = await readVerdict(dir, 'build');
    expect(build?.satisfied).toBe(true);
    expect(build?.kickback).toBeUndefined();

    // Rows stayed pending — the trailer union, not the file, carried the day.
    const rows = JSON.parse(await readFile(join(dir, '.pipeline/task-status.json'), 'utf-8'));
    expect(rows.tasks.every((t: { status: string }) => t.status === 'pending')).toBe(true);
  });

  it('records a rebase_gate_reverified event for test_suite when its current fingerprint skips dispatch', async () => {
    await initFeatureRepo(['1', '2'], ['1', '2']);
    await advanceBaseWithCode();
    const reverified: Array<{ step: string; skippedDispatch: boolean }> = [];
    events.on('rebase_gate_reverified', (event) => {
      if (event.type !== 'rebase_gate_reverified') return;
      reverified.push({ step: event.step, skippedDispatch: event.skippedDispatch });
    });

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      preVerify: async () => ({ done: true }),
    });

    expect({ res, reverified }).toEqual({
      res: 'rebased',
      reverified: expect.arrayContaining([{ step: 'test_suite', skippedDispatch: true }]),
    });
  });

  it('emits every judged gate decision and mechanical re-verification on resume', async () => {
    await initFeatureRepo(['1'], ['1']);
    await advanceBaseWithCode();
    const invalidated: Extract<ConductorEvent, { type: 'rebase_gate_invalidated' }>[] = [];
    const preserved: Extract<ConductorEvent, { type: 'rebase_gate_preserved' }>[] = [];
    const reverified: Extract<ConductorEvent, { type: 'rebase_gate_reverified' }>[] = [];
    events.on('rebase_gate_invalidated', (event) => {
      if (event.type === 'rebase_gate_invalidated') invalidated.push(event);
    });
    events.on('rebase_gate_preserved', (event) => {
      if (event.type === 'rebase_gate_preserved') preserved.push(event);
    });
    events.on('rebase_gate_reverified', (event) => {
      if (event.type === 'rebase_gate_reverified') reverified.push(event);
    });

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: true,
      preVerify: async (step) => (step === 'build' ? { done: true } : { done: false }),
    });

    expect(res).toBe('rebased');
    await emitAcceptedScopedReplayAssignment(events, dir, 'prd_audit', 'replay retained independent criteria');
    await emitAcceptedScopedReplayAssignment(
      events,
      dir,
      'architecture_review_as_built',
      'replay retained independent obligations',
    );
    expect(invalidated).toEqual([
      {
        type: 'rebase_gate_invalidated',
        gate: 'build_review',
        matchedPaths: [],
        owner: { kind: 'feature' },
        reason: 'missing-or-incompatible-coverage',
        scope: 'full',
      },
      {
        type: 'rebase_gate_invalidated',
        gate: 'test_suite',
        matchedPaths: ['src/sibling.ts'],
        owner: { kind: 'feature' },
        reason: 'changed-inputs',
        scope: 'full',
      },
      {
        type: 'rebase_gate_invalidated',
        gate: 'manual_test',
        matchedPaths: ['src/sibling.ts'],
        owner: { kind: 'feature' },
        reason: 'changed-inputs',
        scope: 'full',
      },
      {
        type: 'rebase_gate_invalidated',
        gate: 'prd_audit',
        matchedPaths: [],
        owner: { kind: 'feature' },
        reason: 'missing-or-incompatible-coverage',
        scope: 'full',
      },
      {
        type: 'rebase_gate_invalidated',
        gate: 'architecture_review_as_built',
        matchedPaths: [],
        owner: { kind: 'feature' },
        reason: 'missing-or-incompatible-coverage',
        scope: 'full',
      },
      {
        type: 'rebase_gate_invalidated',
        gate: 'prd_audit',
        matchedPaths: ['<scoped prd_audit assignment>'],
        owner: { kind: 'feature' },
        reason: 'replay retained independent criteria',
        scope: 'subset',
      },
      {
        type: 'rebase_gate_invalidated',
        gate: 'architecture_review_as_built',
        matchedPaths: ['<scoped architecture_review_as_built assignment>'],
        owner: { kind: 'feature' },
        reason: 'replay retained independent obligations',
        scope: 'subset',
      },
    ]);
    // Every applied invalidation is emitted before dispatch from the replay
    // decision, including the two validation-group review gates. Candidate
    // preservation must never be emitted here.
    expect(preserved).toEqual([]);
    expect(reverified).toEqual([
      expect.objectContaining({ type: 'rebase_gate_reverified', step: 'build', skippedDispatch: true }),
    ]);
    const replayDecisions = invalidated.filter((event) => event.scope === 'full');
    const scopedAssignments = invalidated.filter((event) => event.scope === 'subset');
    const judgedGates = new Set([...replayDecisions, ...preserved].map(({ gate }) => gate));
    expect(judgedGates.has('build')).toBe(false);
    expect(judgedGates.size).toBe(replayDecisions.length + preserved.length);
    expect(scopedAssignments.map(({ gate }) => gate)).toEqual(['prd_audit', 'architecture_review_as_built']);
    expect(new Set(replayDecisions.map(({ gate }) => gate)).size).toBe(replayDecisions.length);
    expect(new Set(preserved.map(({ gate }) => gate)).size).toBe(preserved.length);
    const applied = (await readVerdict(dir, 'rebase'))?.rebaseOperation;
    expect(new Set([...replayDecisions, ...scopedAssignments].map(({ gate }) => gate))).toEqual(
      new Set((applied?.transition.invalidated ?? []).filter((gate) => gate !== 'build')),
    );
    expect(applied?.transition.invalidated).toEqual(
      expect.arrayContaining(['prd_audit', 'architecture_review_as_built']),
    );
    expect(new Set(preserved.map(({ gate }) => gate))).toEqual(new Set(applied?.transition.preserved ?? []));
  });

  it('inspects a budget-preserved test suite once and carries its basis into the preserved event', async () => {
    await initFeatureRepo(['1', '2'], ['1', '2']);
    await advanceBaseWithCode();
    const inspect = vi.spyOn(FullSuiteVerifier.prototype, 'inspect').mockResolvedValue({
      status: 'PRESERVED_WITHIN_BUDGET' as const,
      evidence: {} as import('../../src/engine/full-suite-evidence.js').FullSuitePassEvidence,
    });
    const recordPreservation = vi.spyOn(FullSuiteVerifier.prototype, 'recordPreservation').mockResolvedValue(undefined);
    const preserved: Array<{ gate: string; basis?: string }> = [];
    events.on('rebase_gate_preserved', (event) => {
      if (event.type !== 'rebase_gate_preserved') return;
      preserved.push({ gate: event.gate, basis: event.basis });
    });

    try {
      const res = await resumeRebaseFirst({
        worktreePath: dir,
        localBase: 'main',
        events,
        ranManualTest: false,
      });

      expect({
        res,
        inspectCalls: inspect.mock.calls.length,
        recordCalls: recordPreservation.mock.calls.length,
        preserved,
      }).toEqual({
        res: 'rebased',
        inspectCalls: 1,
        recordCalls: 1,
        preserved: expect.arrayContaining([{ gate: 'test_suite', basis: 'test_suite_drift_budget' }]),
      });
    } finally {
      inspect.mockRestore();
      recordPreservation.mockRestore();
    }
  });

  it('still invalidates the non-tree-attesting downstream gates on the same rebase', async () => {
    await initFeatureRepo(['1', '2'], ['1', '2']);
    await advanceBaseWithCode();

    await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
    });

    // build_review is 'feature-codetest': the base advance added src/sibling.ts,
    // which is outside the feature's surface and so cannot change the diff
    // build_review graded. Its verdict survives rather than paying for another
    // LLM re-grade.
    expect((await readVerdict(dir, 'build_review'))?.satisfied).toBe(false);
  });

  it('does not reopen BUILD when a non-completed plan has no Task: trailer', async () => {
    await initFeatureRepo(['1', '2'], ['1']);
    await advanceBaseWithCode();

    const res = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
    });

    expect(res).toBe('rebased');
    const build = await readVerdict(dir, 'build');
    expect(build).toBeNull();
  });

  it('does not reopen BUILD when non-completed pre-verification throws', async () => {
    await initFeatureRepo(['1', '2'], ['1', '2']);
    await advanceBaseWithCode();

    await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      preVerify: async () => {
        throw new Error('pre-verify exploded');
      },
    });

    const build = await readVerdict(dir, 'build');
    expect(build).toBeNull();
  });

  it('halts when completed BUILD pre-verification throws instead of treating the error as missing legacy state', async () => {
    await initFeatureRepo(['1', '2'], ['1', '2']);
    await advanceBaseWithCode();
    const statePath = join(dir, '.pipeline', 'conduct-state.json');
    const state = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>;
    await writeFile(statePath, JSON.stringify({ ...state, build: 'done' }, null, 2));

    const result = await resumeRebaseFirst({
      worktreePath: dir,
      localBase: 'main',
      events,
      ranManualTest: false,
      preVerify: async () => {
        throw new Error('unreadable completed evidence');
      },
    });

    expect(result).toBe('halted');
    const halt = await readFile(join(dir, '.pipeline', 'HALT'), 'utf8');
    expect(halt).toContain('completed BUILD evidence is unavailable after rebase: unreadable completed evidence');
    expect(halt).toMatch(/^rebase completed — parked for human review/);
    expect(halt).not.toContain('Conflicted files');
  });

  it('keeps a completed BUILD with an unspent unverified Done-when nudge after rebase instead of halting', async () => {
    await initFeatureRepo(['1', '2'], ['1', '2']);
    await advanceBaseWithCode();
    const statePath = join(dir, '.pipeline', 'conduct-state.json');
    const state = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>;
    await writeFile(statePath, JSON.stringify({ ...state, build: 'done' }, null, 2));
    const statusPath = join(dir, '.pipeline', 'task-status.json');
    await writeFile(
      statusPath,
      JSON.stringify(
        {
          plan_ref: '.docs/plans/foo.md',
          tasks: [
            {
              id: '1',
              name: 'Do thing 1',
              status: 'done',
              doneWhen: [
                { source: 'unverified', check: '[test] reviewer writes are refused', reason: 'needs a live provider' },
              ],
            },
            { id: '2', name: 'Do thing 2', status: 'done' },
          ],
        },
        null,
        2,
      ) + '\n',
    );

    const result = await resumeRebaseFirst({ worktreePath: dir, localBase: 'main', events, ranManualTest: false });

    expect(result).toBe('rebased');
    await expect(access(join(dir, '.pipeline', 'HALT'))).rejects.toThrow();
  });

  it.each([
    ['a changed rebase', true],
    ['a no-op rebase', false],
  ])('dispatches pending BUILD before re-opened gates after %s', async (_caseName, changeBase) => {
    await initFeatureRepo(['1'], ['1']);
    if (changeBase) await advanceBaseWithCode();

    const statePath = join(dir, '.pipeline', 'conduct-state.json');
    await writeState(statePath, {
      ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
      build: 'pending',
      feature_desc: 'foo',
      session_started_at: Date.now() - 1_000,
      run_started_at: Date.now() - 1_000,
    });
    await writeKickbackLedger(dir, {
      version: 1,
      gates: {
        prd_audit: {
          count: 0,
          cumulative: 0,
          laps: 1,
          treeHash: null,
          lastReason: 'cap',
          priorVerdict: true,
          resolvedBefore: 0,
          effectiveLapCap: 2,
        },
      },
      growth: { authored: 1, added: 0, byGate: {} },
      pendingRepair: {
        receiptId: 'raised-repair',
        taskIds: ['rem-1'],
        charges: { prd_audit: { laps: 1, growth: 0 } },
      },
    } as never);

    const logs: string[] = [];
    await expect(
      resumeRebaseFirst({
        worktreePath: dir,
        localBase: 'main',
        events,
        ranManualTest: true,
        preVerify: async () => {
          throw new Error('BUILD must not be re-verified');
        },
        log: (message) => {
          logs.push(message);
        },
      }),
    ).resolves.toBe('rebased');
    if (changeBase) {
      await Promise.all(
        (
          [
            'test_suite',
            'build_review',
            'prd_audit',
            'architecture_review_as_built',
          ] as const satisfies readonly StepName[]
        ).map(async (gate) => {
          expect((await readVerdict(dir, gate))?.satisfied).toBe(false);
        }),
      );
    }

    const dispatched: string[] = [];
    let releaseBuild: (() => void) | undefined;
    let signalBuildStarted: (() => void) | undefined;
    const buildStarted = new Promise<void>((resolve) => {
      signalBuildStarted = resolve;
    });
    const waitForBuildRelease = new Promise<void>((resolve) => {
      releaseBuild = resolve;
    });
    const run = new Conductor({
      stateFilePath: statePath,
      projectRoot: dir,
      events,
      mode: 'auto',
      daemon: true,
      resume: true,
      verifyArtifacts: false,
      config: { prd_audit: { max_remediation_laps: 1 } } as never,
      stepRunner: {
        run: async (step) => {
          dispatched.push(step);
          if (step === 'build') {
            signalBuildStarted?.();
            await waitForBuildRelease;
          }
          return { success: true };
        },
      },
    }).run();

    await buildStarted;
    expect(dispatched).toEqual(['build']);
    expect(logs).not.toContain(expect.stringMatching(/build gate re-verified mechanically/i));
    releaseBuild?.();
    await run;
  });
});

import { writeKickbackLedger } from '../kickback-ledger-test-support.js';
import { seedCleanFeatureSimplifyRecord } from '../fixtures/feature-simplify-record.js';
