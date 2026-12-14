// Covers: task:14
import { describe, expect, it } from 'vitest';

import type { KickbackLedger } from '../../src/engine/kickback-ledger.js';
import { applySettledReceiptToLedger } from '../../src/engine/routing/round-receipt.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { parseRoundId, type RouteRecord } from '../../src/engine/routing/route-types.js';

const child = parseChildId(1)!;
const roundId = parseRoundId('r1')!;

describe('verified repair settlement replay', () => {
  it('replays a settled routed repair by its original settlement id without a second lap or growth charge', () => {
    const record: RouteRecord = {
      roundId,
      kind: 'audit',
      phase: 'open',
      sealedAuthored: 2,
      items: [{ findingId: 'PRD-3', kind: 'audit', owner: child, host: child, reason: 'repair', fallback: [] }],
      allocation: { [child]: { remTaskIds: ['rem-prd-audit-T3'], blockBodies: ['### Task rem-prd-audit-T3\n'] } },
      hosts: { [child]: 'repairing' },
      currentHostIndex: 0,
      receipt: {
        laps: { prd_audit: 1 },
        growth: 1,
        taskless: {},
        echo: {},
        settlementId: 'r1-repair-17',
        acks: { [child]: true },
      },
      outbox: [],
    };
    const initial: KickbackLedger = { version: 1, gates: {} };

    const settled = applySettledReceiptToLedger(initial, record);
    const replayed = applySettledReceiptToLedger(settled, record);

    expect(settled).toMatchObject({
      gates: { prd_audit: { laps: 1 } },
      growth: { authored: 2, added: 1, byGate: { prd_audit: 1 } },
      settlementReceipts: { 'r1-repair-17': { gates: ['prd_audit'] } },
    });
    expect(replayed).toBe(settled);
  });
});
