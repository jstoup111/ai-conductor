// Covers: task:17
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  recordPendingRepair,
  recordVerifiedRepairOutcome,
  settlePendingRepair,
  updateKickbackLedger,
} from '../../src/engine/kickback-ledger.js';
import type { ConductorEvent } from '../../src/types/events.js';

describe('verified repair event spine', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it('emits one persisted grant and its matching outcome without making delivery grant authority', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verified-repair-events-'));
    roots.push(root);
    const evidence = {
      version: 1 as const,
      featureId: 'feature',
      repairId: 'repair',
      reviewedRevision: 'a'.repeat(40),
      gates: {},
    };
    const grant = {
      version: 1 as const,
      featureId: 'feature',
      repairId: 'repair',
      settlementId: 'event-1',
      gates: ['prd_audit'] as const,
      taskIds: ['17'],
      admissionRevision: 'b'.repeat(40),
      closedReferences: ['A'],
      outstandingReferences: ['B'],
      closureEvidence: { A: 'audit' },
    };
    const events: ConductorEvent[] = [];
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
      receiptId: 'event-1',
      charges: { prd_audit: { laps: 1, growth: 0 } },
      taskIds: ['17'],
      verifiedRepair: {
        featureId: evidence.featureId,
        repairId: evidence.repairId,
        reviewedRevision: evidence.reviewedRevision,
        closedReferences: ['A'],
        outstandingReferences: ['B'],
      },
      baseline: { ...evidence, repairId: 'event-1', reviewedRevision: 'b'.repeat(40) },
    });
    await settlePendingRepair(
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
      {
        revalidateVerifiedRepairGrant: async () => grant,
        events: {
          emit: async (event) => {
            events.push(event);
          },
        },
      },
    );
    await recordVerifiedRepairOutcome(
      root,
      { version: 1, featureId: grant.featureId, repairId: grant.repairId, status: 'passed', closedReferences: ['B'] },
      {
        emit: async (event) => {
          events.push(event);
        },
      },
    );
    expect(events.map((event) => event.type)).toEqual(['verified_repair_granted', 'verified_repair_outcome']);
    expect(events[0]).toMatchObject({
      type: 'verified_repair_granted',
      settlementId: 'event-1',
      outstandingReferences: ['B'],
      closureEvidence: { A: 'audit' },
    });
    expect(events[1]).toMatchObject({ type: 'verified_repair_outcome', status: 'passed', closedReferences: ['B'] });
  });
});
