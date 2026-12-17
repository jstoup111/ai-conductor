// Covers: task:9
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  readKickbackLedger,
  recordPendingRepair,
  settlePendingRepair,
  updateKickbackLedger,
} from '../../src/engine/kickback-ledger.js';

describe('verified repair BUILD dispatch', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it('charges the normal lap and grants one eligible exhausted repair atomically', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verified-repair-dispatch-'));
    roots.push(root);
    const evidence = {
      version: 1 as const,
      featureId: 'feature',
      repairId: 'repair',
      reviewedRevision: 'a'.repeat(40),
      gates: {},
    };
    await updateKickbackLedger(root, (ledger) => ({
      ledger: {
        ...ledger,
        previousRepair: evidence,
        gates: {
          prd_audit: {
            count: 0,
            cumulative: 0,
            laps: 2,
            treeHash: null,
            lastReason: '',
            priorVerdict: true,
            resolvedBefore: 0,
          },
        },
        growth: { authored: 1, added: 0, byGate: {} },
      },
      result: undefined,
    }));
    await recordPendingRepair(root, {
      receiptId: 'dispatch-1',
      charges: { prd_audit: { laps: 1, growth: 0 } },
      taskIds: ['9'],
      baseline: evidence,
    });
    const grant = {
      version: 1 as const,
      featureId: 'feature',
      repairId: 'repair',
      settlementId: 'dispatch-1',
      gates: ['prd_audit'] as const,
      closedReferences: ['A'],
      outstandingReferences: ['B'],
    };
    await expect(
      settlePendingRepair(
        root,
        [
          {
            gate: 'prd_audit',
            lapCap: 2,
            growthCap: 2,
            growth: { authored: 1, added: 0, byGate: {}, remaining: 2 },
            authoredSource: 'plan',
          },
        ],
        { verifiedRepairGrant: grant },
      ),
    ).resolves.toEqual({ kind: 'settled' });
    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      gates: { prd_audit: { laps: 3 } },
      verifiedRepairGrant: grant,
      verifiedRepairOutcome: { status: 'unverified', outstandingReferences: ['B'] },
    });
  });
});
