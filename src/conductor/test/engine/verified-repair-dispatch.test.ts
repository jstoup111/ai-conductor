// Covers: task:9
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readKickbackLedger,
  grantMatchesVerifiedRepairSettlement,
  recordPendingRepair,
  settlePendingRepair,
  updateKickbackLedger,
} from '../../src/engine/kickback-ledger.js';

const evidence = {
  version: 1 as const,
  featureId: 'feature',
  repairId: 'repair',
  reviewedRevision: 'a'.repeat(40),
  gates: {},
};
const admissionBaseline = {
  ...evidence,
  repairId: 'dispatch-1',
  reviewedRevision: 'b'.repeat(40),
};
const gateBudget = (gate: 'prd_audit' | 'architecture_review_as_built', lapCap = 2, growthCap = 3) => ({
  gate,
  lapCap,
  growthCap,
  authoredSource: 'plan' as const,
  growth: { authored: 4, added: 0, byGate: {}, remaining: growthCap },
});
const extension = (gate: 'prd_audit' | 'architecture_review_as_built') => ({
  version: 1 as const,
  featureId: 'feature',
  repairId: 'repair',
  settlementId: 'dispatch-1',
  gates: [gate] as const,
  taskIds: ['rem-C'],
  admissionRevision: admissionBaseline.reviewedRevision,
  closedReferences: ['A', 'B'],
  outstandingReferences: ['C'],
});
const revalidate = (grant: ReturnType<typeof extension>) => ({
  revalidateVerifiedRepairGrant: async () => grant,
});

describe('verified repair BUILD dispatch settlement', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
  const root = async () => {
    const project = await mkdtemp(join(tmpdir(), 'verified-repair-dispatch-'));
    roots.push(project);
    return project;
  };
  async function seed(project: string, gate: 'prd_audit' | 'architecture_review_as_built', laps = 2) {
    await updateKickbackLedger(project, (ledger) => ({
      ledger: {
        ...ledger,
        previousRepair: evidence,
        gates: {
          [gate]: {
            count: 0,
            cumulative: 0,
            laps,
            treeHash: null,
            lastReason: '',
            priorVerdict: true,
            resolvedBefore: 0,
          },
        },
        growth: { authored: 4, added: 0, byGate: {} },
      },
      result: undefined,
    }));
  }

  // Covers: task:8
  it('persists complete serial admission evidence, comparisons, and exact flat tasks without spending a grant', async () => {
    const project = await root();
    const baseline = {
      ...admissionBaseline,
      gates: {
        prd_audit: {
          provenance: '.pipeline/prd-audit.json',
          comparisonIdentity: {
            featureId: 'feature',
            repairId: 'repair',
            reviewedRevision: evidence.reviewedRevision,
            gate: 'prd_audit' as const,
          },
          findings: [
            { reference: 'A', summary: 'fixed A' },
            { reference: 'B', summary: 'fixed B' },
            { reference: 'C', summary: 'remaining C' },
          ],
        },
      },
    };
    await recordPendingRepair(project, {
      receiptId: 'dispatch-1',
      charges: { prd_audit: { laps: 1, growth: 1 } },
      taskIds: ['repair-A', 'repair-B', 'repair-C'],
      baseline,
      verifiedRepair: {
        featureId: 'feature',
        repairId: 'repair',
        reviewedRevision: evidence.reviewedRevision,
        closedReferences: ['A', 'B'],
        outstandingReferences: ['C'],
      },
    });

    await expect(readKickbackLedger(project)).resolves.toMatchObject({
      pendingRepair: {
        taskIds: ['repair-A', 'repair-B', 'repair-C'],
        baseline,
        verifiedRepair: { closedReferences: ['A', 'B'], outstandingReferences: ['C'] },
      },
    });
    await expect(readKickbackLedger(project)).resolves.not.toMatchObject({ verifiedRepairGrant: expect.anything() });
  });

  it.each(['prd_audit', 'architecture_review_as_built'] as const)(
    'at BUILD dispatch admits exactly one exhausted %s repair after verified A and B closure',
    async (gate) => {
      const project = await root();
      await seed(project, gate);
      await recordPendingRepair(project, {
        receiptId: 'dispatch-1',
        charges: { [gate]: { laps: 1, growth: 1 } },
        taskIds: ['rem-C'],
        verifiedRepair: {
          featureId: evidence.featureId,
          repairId: evidence.repairId,
          reviewedRevision: evidence.reviewedRevision,
          closedReferences: ['A', 'B'],
          outstandingReferences: ['C'],
        },
        baseline: admissionBaseline,
      });
      await expect(settlePendingRepair(project, [gateBudget(gate)], revalidate(extension(gate)))).resolves.toEqual({
        kind: 'settled',
      });
      await expect(readKickbackLedger(project)).resolves.toMatchObject({
        gates: { [gate]: { laps: 3 } },
        growth: { added: 1, byGate: { [gate]: 1 } },
        verifiedRepairGrant: extension(gate),
        verifiedRepairOutcome: { outstandingReferences: ['C'] },
      });
      await expect(settlePendingRepair(project, [gateBudget(gate)], revalidate(extension(gate)))).resolves.toEqual({
        kind: 'none',
      });
    },
  );

  it('requalifies an exhausted extension from the pending receipt and exact tasks inside the lease', async () => {
    const project = await root();
    await seed(project, 'prd_audit');
    await recordPendingRepair(project, {
      receiptId: 'dispatch-1',
      charges: { prd_audit: { laps: 1, growth: 1 } },
      taskIds: ['rem-C'],
      verifiedRepair: {
        featureId: evidence.featureId,
        repairId: evidence.repairId,
        reviewedRevision: evidence.reviewedRevision,
        closedReferences: ['A', 'B'],
        outstandingReferences: ['C'],
      },
      baseline: admissionBaseline,
    });
    await expect(
      settlePendingRepair(project, [gateBudget('prd_audit')], {
        revalidateVerifiedRepairGrant: async ({ pendingRepair }) => {
          expect(pendingRepair).toMatchObject({ receiptId: 'dispatch-1', taskIds: ['rem-C'] });
          return { ...extension('prd_audit'), taskIds: [...pendingRepair.taskIds] };
        },
      }),
    ).resolves.toEqual({ kind: 'settled' });
    await expect(readKickbackLedger(project)).resolves.toMatchObject({
      verifiedRepairGrant: { taskIds: ['rem-C'] },
    });
  });

  // Covers: task:8
  it('rejects a substituted task set, stale verdict, or unrelated repair as extension evidence', () => {
    const verifiedRepair = {
      featureId: 'feature',
      repairId: 'prior-repair',
      reviewedRevision: 'a'.repeat(40),
      closedReferences: ['A'],
      outstandingReferences: ['B'],
    };
    const baseline = { ...evidence, repairId: 'dispatch-1', reviewedRevision: 'b'.repeat(40) };
    const grant = {
      version: 1 as const,
      featureId: 'feature',
      repairId: 'prior-repair',
      settlementId: 'dispatch-1',
      gates: ['prd_audit'] as const,
      taskIds: ['rem-B'],
      admissionRevision: baseline.reviewedRevision,
    };
    const binding = (candidate = grant) =>
      grantMatchesVerifiedRepairSettlement({
        ledger: { version: 1, gates: {}, previousRepair: { ...evidence, repairId: 'prior-repair' } },
        receiptId: 'dispatch-1',
        charges: { prd_audit: { laps: 1, growth: 0 } },
        taskIds: ['rem-B'],
        verifiedRepair,
        baseline,
        grant: candidate,
      });
    expect(binding()).toBe(true);
    expect(binding({ ...grant, settlementId: 'other-receipt' })).toBe(false);
    expect(binding({ ...grant, taskIds: ['other-task'] })).toBe(false);
    expect(binding({ ...grant, repairId: 'unrelated-repair' })).toBe(false);
    expect(binding({ ...grant, admissionRevision: 'c'.repeat(40) })).toBe(false);
  });

  // Covers: task:8
  it('settles a passing review after A, B, and C close without creating or spending a verified extension', async () => {
    const project = await root();
    await seed(project, 'prd_audit');
    await updateKickbackLedger(project, (ledger) => ({
      ledger: { ...ledger, gates: { prd_audit: { ...ledger.gates.prd_audit!, effectiveLapCap: 3 } } },
      result: undefined,
    }));
    await recordPendingRepair(project, {
      receiptId: 'ordinary',
      charges: { prd_audit: { laps: 1, growth: 0 } },
      taskIds: ['verify-A-B-C'],
      baseline: { ...evidence, gates: { prd_audit: { provenance: 'prd-audit', findings: [] } } },
      verifiedRepair: {
        featureId: evidence.featureId,
        repairId: evidence.repairId,
        reviewedRevision: evidence.reviewedRevision,
        closedReferences: ['A', 'B', 'C'],
        outstandingReferences: [],
      },
    });
    // The dispatch budget was resolved before the lease.  The raised cap in
    // the ledger, not this stale default, must decide whether the charge is
    // an ordinary lap.
    await expect(settlePendingRepair(project, [gateBudget('prd_audit', 2)])).resolves.toEqual({ kind: 'settled' });
    const settled = await readKickbackLedger(project);
    expect(settled).toMatchObject({ gates: { prd_audit: { laps: 3, effectiveLapCap: 3 } } });
    expect(settled.verifiedRepairGrant).toBeUndefined();
  });

  it('keeps the independent no-work dispatch guard before the requested extension charge', async () => {
    const project = await root();
    await seed(project, 'prd_audit');
    await expect(
      settlePendingRepair(project, [gateBudget('prd_audit')], revalidate(extension('prd_audit'))),
    ).resolves.toEqual({ kind: 'none' });
    const untouched = await readKickbackLedger(project);
    expect(untouched).toMatchObject({ gates: { prd_audit: { laps: 2 } } });
    expect(untouched.verifiedRepairGrant).toBeUndefined();
  });

  it('charges an in-scope ordinary lap and growth without increasing any limit', async () => {
    const project = await root();
    await seed(project, 'prd_audit', 1);
    await updateKickbackLedger(project, (ledger) => ({
      ledger: {
        ...ledger,
        effectiveGrowthCap: 3,
        gates: { prd_audit: { ...ledger.gates.prd_audit!, effectiveLapCap: 2 } },
      },
      result: undefined,
    }));
    await recordPendingRepair(project, {
      receiptId: 'ordinary',
      charges: { prd_audit: { laps: 1, growth: 1 } },
      taskIds: ['scoped-remediation'],
      baseline: evidence,
    });
    await expect(settlePendingRepair(project, [gateBudget('prd_audit')])).resolves.toEqual({ kind: 'settled' });
    const settled = await readKickbackLedger(project);
    expect(settled).toMatchObject({
      gates: { prd_audit: { laps: 2, effectiveLapCap: 2 } },
      effectiveGrowthCap: 3,
      growth: { added: 1, byGate: { prd_audit: 1 } },
    });
    expect(settled.verifiedRepairGrant).toBeUndefined();
  });
});
