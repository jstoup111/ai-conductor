// Covers: task:2
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  bumpKickbackGateInLedger,
  recordVerifiedRepairOutcome,
  recordPendingRepair,
  readKickbackLedger,
  settlePendingRepair,
  updateKickbackLedger,
  isVerifiedRepairEvidence,
  isVerifiedRepairGrant,
  issueVerifiedRepairGrant,
} from '../../src/engine/kickback-ledger.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { settleVerifiedRepairGrantForTest as settleVerifiedRepairGrant } from '../kickback-ledger-test-support.js';
import {
  readVerifiedRepairBaseline,
  type VerifiedRepairEvidence,
  type VerifiedRepairGrant,
} from '../../src/engine/verified-repair.js';

const evidence: VerifiedRepairEvidence = {
  version: 1,
  featureId: 'feature-one',
  repairId: 'repair-17',
  reviewedRevision: 'a'.repeat(40),
  gates: {
    prd_audit: {
      provenance: 'prd-audit:run-2',
      findings: [{ reference: 'PRD-4', summary: 'repair preserves feature authority' }],
    },
  },
};

async function writeVerifiedRepairBaseline(
  root: string,
  baseline: VerifiedRepairEvidence,
  grant?: VerifiedRepairGrant,
): Promise<void> {
  if (!isVerifiedRepairEvidence(baseline) || (grant !== undefined && !isVerifiedRepairGrant(grant)))
    throw new Error('verified repair baseline evidence and grant must be well-formed');
  await updateKickbackLedger(root, (ledger) => {
    let next: typeof ledger = { ...ledger, previousRepair: baseline };
    if (grant !== undefined) {
      const issued = issueVerifiedRepairGrant(next, grant);
      if (issued.kind === 'refused')
        throw new Error('verified repair grant is already spent or does not match its baseline');
      next = issued.ledger;
    }
    return { ledger: next, result: undefined };
  });
}

const grant: VerifiedRepairGrant = {
  version: 1,
  featureId: 'feature-one',
  repairId: 'repair-17',
  settlementId: 'settlement-3',
};

describe('verified repair ledger evidence', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'verified-repair-ledger-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('round trips complete previous repair evidence and its independent grant through adjustment and child writes', async () => {
    await writeVerifiedRepairBaseline(root, evidence, grant);
    await bumpKickbackGateInLedger(root, 'build_review', {
      treeHash: null,
      resolvedCount: 0,
      reason: 'adjusted',
    });
    const child = parseChildId(1);
    if (child === undefined) throw new Error('test child must parse');
    await updateKickbackLedger(
      root,
      (ledger) => ({
        ledger: {
          ...ledger,
          gates: {
            ...ledger.gates,
            build_review: {
              count: 1,
              cumulative: 1,
              treeHash: null,
              lastReason: 'child',
              priorVerdict: true,
              resolvedBefore: 0,
            },
          },
        },
        result: undefined,
      }),
      undefined,
      child,
    );

    await expect(readVerifiedRepairBaseline(root)).resolves.toEqual({ kind: 'ok', evidence, grant });
    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      previousRepair: evidence,
      verifiedRepairGrant: grant,
    });
  });

  it('treats legacy ledgers as having no qualifying evidence', async () => {
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'kickback-ledger.json'), JSON.stringify({ version: 1, gates: {} }));

    await expect(readVerifiedRepairBaseline(root)).resolves.toEqual({ kind: 'absent' });
  });

  it('retains an opted-in ordinary receipt baseline in the same settlement as its lap', async () => {
    await recordPendingRepair(root, {
      receiptId: 'ordinary-repair',
      charges: { prd_audit: { laps: 1, growth: 0 } },
      taskIds: ['2'],
      baseline: evidence,
    });

    await expect(
      settlePendingRepair(root, [
        {
          gate: 'prd_audit',
          lapCap: 3,
          growthCap: 3,
          growth: { authored: 1, added: 0, byGate: {}, remaining: 3 },
          authoredSource: 'plan',
        },
      ]),
    ).resolves.toEqual({ kind: 'settled' });

    await expect(readVerifiedRepairBaseline(root)).resolves.toEqual({ kind: 'ok', evidence });
    await expect(readKickbackLedger(root)).resolves.toMatchObject({ gates: { prd_audit: { laps: 1 } } });
  });

  it('settles an ordinary repair with discontinuous cost history but retains the older checkpoint', async () => {
    const retained = { ...evidence, costCheckpoint: { kind: 'unavailable' as const } };
    const replacement = {
      ...evidence,
      repairId: 'ordinary-repair',
      reviewedRevision: 'b'.repeat(40),
      costCheckpoint: { kind: 'unavailable' as const },
    };
    await writeVerifiedRepairBaseline(root, retained);
    await recordPendingRepair(root, {
      receiptId: 'ordinary-repair',
      charges: { prd_audit: { laps: 1, growth: 0 } },
      taskIds: ['2'],
      baseline: replacement,
      costCheckpoint: replacement.costCheckpoint,
    });

    await expect(
      settlePendingRepair(root, [
        {
          gate: 'prd_audit',
          lapCap: 3,
          growthCap: 3,
          growth: { authored: 1, added: 0, byGate: {}, remaining: 3 },
          authoredSource: 'plan',
        },
      ]),
    ).resolves.toEqual({ kind: 'settled' });

    await expect(readVerifiedRepairBaseline(root)).resolves.toEqual({ kind: 'ok', evidence: retained });
    await expect(readKickbackLedger(root)).resolves.toMatchObject({ gates: { prd_audit: { laps: 1 } } });
  });

  it('keeps the admitting baseline when a flat settlement spends a grant', async () => {
    await writeVerifiedRepairBaseline(root, evidence);
    await updateKickbackLedger(root, (ledger) => ({
      ledger: {
        ...ledger,
        gates: {
          ...ledger.gates,
          prd_audit: {
            count: 0,
            cumulative: 0,
            laps: 1,
            treeHash: null,
            lastReason: '',
            priorVerdict: true,
            resolvedBefore: 0,
          },
        },
      },
      result: undefined,
    }));
    const receiptBaseline = { ...evidence, repairId: 'receipt-repair', reviewedRevision: 'b'.repeat(40) };
    await recordPendingRepair(root, {
      receiptId: 'receipt-repair',
      charges: { prd_audit: { laps: 1, growth: 0 } },
      taskIds: ['16'],
      verifiedRepair: {
        featureId: evidence.featureId,
        repairId: evidence.repairId,
        reviewedRevision: evidence.reviewedRevision,
        closedReferences: ['PRD-1'],
        outstandingReferences: ['PRD-4'],
      },
      baseline: receiptBaseline,
    });

    await expect(
      settlePendingRepair(
        root,
        [
          {
            gate: 'prd_audit',
            lapCap: 1,
            growthCap: 3,
            growth: { authored: 1, added: 0, byGate: {}, remaining: 3 },
            authoredSource: 'plan',
          },
        ],
        {
          revalidateVerifiedRepairGrant: async () => ({
            ...grant,
            settlementId: 'receipt-repair',
            gates: ['prd_audit'],
            taskIds: ['16'],
            admissionRevision: receiptBaseline.reviewedRevision,
            outstandingReferences: ['PRD-4'],
          }),
        },
      ),
    ).resolves.toEqual({ kind: 'settled' });

    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      previousRepair: evidence,
      verifiedRepairGrant: {
        ...grant,
        settlementId: 'receipt-repair',
        gates: ['prd_audit'],
        taskIds: ['16'],
        admissionRevision: receiptBaseline.reviewedRevision,
        outstandingReferences: ['PRD-4'],
      },
      verifiedRepairOutcome: { status: 'unverified', repairId: evidence.repairId },
    });
  });

  it('fails closed when a grant or outcome has a different feature owner', async () => {
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: {},
        previousRepair: evidence,
        verifiedRepairGrant: { ...grant, featureId: 'other-feature' },
      }),
    );

    await expect(readVerifiedRepairBaseline(root)).resolves.toMatchObject({ kind: 'unreadable' });

    await writeFile(
      join(root, '.pipeline', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: {},
        previousRepair: evidence,
        verifiedRepairGrant: grant,
        verifiedRepairOutcome: { version: 1, featureId: 'other-feature', repairId: 'repair-17', status: 'passed' },
      }),
    );

    await expect(readVerifiedRepairBaseline(root)).resolves.toMatchObject({ kind: 'unreadable' });
  });

  it.each([{ outcome: false }, { outcome: true }])(
    'retains the spent R1 grant after R2 becomes the baseline (outcome: $outcome)',
    async ({ outcome }) => {
      await writeVerifiedRepairBaseline(root, evidence);
      await expect(settleVerifiedRepairGrant(root, grant)).resolves.toBe('granted');
      if (outcome) {
        await expect(
          recordVerifiedRepairOutcome(root, {
            version: 1,
            featureId: grant.featureId,
            repairId: grant.repairId,
            status: 'passed',
          }),
        ).resolves.toBe('recorded');
      }
      const laterEvidence = { ...evidence, repairId: 'repair-18', reviewedRevision: 'b'.repeat(40) };

      await writeVerifiedRepairBaseline(root, laterEvidence);

      await expect(readVerifiedRepairBaseline(root)).resolves.toEqual({ kind: 'ok', evidence: laterEvidence, grant });
      await expect(
        settleVerifiedRepairGrant(root, {
          ...grant,
          repairId: laterEvidence.repairId,
          settlementId: 'settlement-4',
        }),
      ).resolves.toBe('refused');
      await expect(readKickbackLedger(root)).resolves.toMatchObject({
        previousRepair: laterEvidence,
        verifiedRepairGrant: grant,
        ...(outcome ? { verifiedRepairOutcome: { repairId: 'repair-17', status: 'passed' } } : {}),
      });
    },
  );

  it('serializes one verified grant and retains only its first matching outcome', async () => {
    await writeVerifiedRepairBaseline(root, evidence);
    const detailedGrant = {
      ...grant,
      gates: ['prd_audit'] as const,
      closedReferences: ['PRD-1'],
      outstandingReferences: ['PRD-4'],
    };
    await expect(
      Promise.all([settleVerifiedRepairGrant(root, detailedGrant), settleVerifiedRepairGrant(root, detailedGrant)]),
    ).resolves.toEqual(expect.arrayContaining(['granted', 'already-granted']));
    await expect(settleVerifiedRepairGrant(root, { ...detailedGrant, settlementId: 'other' })).resolves.toBe('refused');
    await expect(
      recordVerifiedRepairOutcome(root, {
        version: 1,
        featureId: 'feature-one',
        repairId: 'repair-17',
        status: 'partial',
        closedReferences: ['PRD-1'],
        outstandingReferences: ['PRD-4'],
      }),
    ).resolves.toBe('recorded');
    await expect(
      recordVerifiedRepairOutcome(root, {
        version: 1,
        featureId: 'feature-one',
        repairId: 'repair-17',
        status: 'passed',
      }),
    ).resolves.toBe('already-recorded');
    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      verifiedRepairGrant: detailedGrant,
      verifiedRepairOutcome: { status: 'partial', outstandingReferences: ['PRD-4'] },
    });
  });

  it('settles the one-past-cap repair and its grant in one ledger transaction', async () => {
    await writeVerifiedRepairBaseline(root, evidence);
    const admissionBaseline = {
      ...evidence,
      repairId: 'pending-verified-repair',
      reviewedRevision: 'b'.repeat(40),
    };
    await updateKickbackLedger(root, (ledger) => ({
      ledger: {
        ...ledger,
        gates: {
          ...ledger.gates,
          prd_audit: {
            count: 0,
            cumulative: 0,
            laps: 3,
            treeHash: null,
            lastReason: '',
            priorVerdict: true,
            resolvedBefore: 0,
          },
        },
        growth: { authored: 2, added: 0, byGate: {} },
      },
      result: undefined,
    }));
    await recordPendingRepair(root, {
      receiptId: 'pending-verified-repair',
      charges: { prd_audit: { laps: 1, growth: 0 } },
      taskIds: ['9'],
      verifiedRepair: {
        featureId: evidence.featureId,
        repairId: evidence.repairId,
        reviewedRevision: evidence.reviewedRevision,
        closedReferences: ['PRD-1'],
        outstandingReferences: ['PRD-4'],
      },
      baseline: admissionBaseline,
    });

    await expect(
      settlePendingRepair(
        root,
        [
          {
            gate: 'prd_audit',
            lapCap: 3,
            growthCap: 2,
            growth: { authored: 2, added: 0, byGate: {}, remaining: 2 },
            authoredSource: 'ledger',
          },
        ],
        {
          revalidateVerifiedRepairGrant: async () => ({
            ...grant,
            settlementId: 'pending-verified-repair',
            gates: ['prd_audit'],
            taskIds: ['9'],
            admissionRevision: admissionBaseline.reviewedRevision,
            closedReferences: ['PRD-1'],
            outstandingReferences: ['PRD-4'],
          }),
        },
      ),
    ).resolves.toEqual({ kind: 'settled' });
    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      gates: { prd_audit: { laps: 4 } },
      verifiedRepairGrant: { settlementId: 'pending-verified-repair' },
    });
  });

  it('refuses empty or competing baseline grants without rewriting the ledger', async () => {
    await expect(writeVerifiedRepairBaseline(root, evidence, { ...grant, settlementId: '' })).rejects.toThrow(
      'well-formed',
    );
    await expect(readKickbackLedger(root)).resolves.toEqual({ version: 1, gates: {} });

    await writeVerifiedRepairBaseline(root, evidence, grant);
    const path = join(root, '.pipeline', 'kickback-ledger.json');
    const before = await readFile(path, 'utf8');
    await expect(
      writeVerifiedRepairBaseline(root, evidence, { ...grant, settlementId: 'competing-settlement' }),
    ).rejects.toThrow('already spent');
    await expect(readFile(path, 'utf8')).resolves.toBe(before);
  });

  it('rejects a passed outcome that still carries blockers', async () => {
    await writeVerifiedRepairBaseline(root, evidence, grant);
    await expect(
      recordVerifiedRepairOutcome(root, {
        version: 1,
        featureId: grant.featureId,
        repairId: grant.repairId,
        status: 'passed',
        blockers: ['D'],
      }),
    ).rejects.toThrow('well-formed');
  });
});
