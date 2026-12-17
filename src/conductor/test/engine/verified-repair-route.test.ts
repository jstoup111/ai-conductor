// Covers: task:12
import { describe, expect, it } from 'vitest';

import type { KickbackLedger } from '../../src/engine/kickback-ledger.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { applySettledReceiptToLedger } from '../../src/engine/routing/round-receipt.js';
import { parseRoundId, type RouteRecord } from '../../src/engine/routing/route-types.js';

describe('routed verified repair settlement', () => {
  it('settles both exhausted gates once and carries the grant and baseline to later hosts', () => {
    const host = parseChildId(1)!;
    const grant = {
      version: 1 as const,
      featureId: 'feature',
      repairId: 'repair',
      settlementId: 'r1',
      outstandingReferences: ['B'],
    };
    const record: RouteRecord = {
      roundId: parseRoundId('r1')!,
      kind: 'audit',
      phase: 'open',
      sealedAuthored: 2,
      items: [],
      allocation: { [host]: { remTaskIds: ['rem-1'], blockBodies: ['### Task rem-1\n'] } },
      hosts: { [host]: 'repairing' },
      currentHostIndex: 0,
      baseline: { version: 1, featureId: 'feature', repairId: 'repair', reviewedRevision: 'a'.repeat(40), gates: {} },
      receipt: {
        laps: { prd_audit: 1, architecture_review_as_built: 1 },
        growth: 1,
        taskless: {},
        echo: {},
        settlementId: 'r1',
        acks: { [host]: true },
        verifiedRepairGrant: grant,
      },
      outbox: [],
    };
    const before: KickbackLedger = {
      version: 1,
      previousRepair: record.baseline,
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
        architecture_review_as_built: {
          count: 0,
          cumulative: 0,
          laps: 2,
          treeHash: null,
          lastReason: '',
          priorVerdict: true,
          resolvedBefore: 0,
        },
      },
    };
    const settled = applySettledReceiptToLedger(before, record);
    expect(settled.ledger).toMatchObject({
      gates: { prd_audit: { laps: 3 }, architecture_review_as_built: { laps: 3 } },
      previousRepair: record.baseline,
      verifiedRepairGrant: grant,
    });
    expect(applySettledReceiptToLedger(settled.ledger, record)).toEqual({ ledger: settled.ledger, changed: false });
  });
});
