// Covers: task:14
import { describe, expect, it } from 'vitest';

import { type KickbackLedger, settleVerifiedRepairGrant } from '../../src/engine/kickback-ledger.js';
import { applySettledReceiptToLedger } from '../../src/engine/routing/round-receipt.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { parseRoundId, type RouteRecord } from '../../src/engine/routing/route-types.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeVerifiedRepairBaseline } from '../../src/engine/verified-repair.js';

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
    const replayed = applySettledReceiptToLedger(settled.ledger, record);

    expect(settled.ledger).toMatchObject({
      gates: { prd_audit: { laps: 1 } },
      growth: { authored: 2, added: 1, byGate: { prd_audit: 1 } },
      settlementReceipts: { 'r1-repair-17': { gates: ['prd_audit'] } },
    });
    expect(replayed).toEqual({ ledger: settled.ledger, changed: false });
  });

  it('refuses another feature replaying a grant while retaining same-feature idempotence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verified-repair-replay-'));
    try {
      const evidence = {
        version: 1 as const,
        featureId: 'feature-one',
        repairId: 'repair-17',
        reviewedRevision: 'a'.repeat(40),
        gates: {},
      };
      const grant = {
        version: 1 as const,
        featureId: 'feature-one',
        repairId: 'repair-17',
        settlementId: 'settlement-3',
      };
      await writeVerifiedRepairBaseline(root, evidence);
      await expect(settleVerifiedRepairGrant(root, grant)).resolves.toBe('granted');
      await expect(settleVerifiedRepairGrant(root, grant)).resolves.toBe('already-granted');
      await expect(settleVerifiedRepairGrant(root, { ...grant, featureId: 'feature-two' })).resolves.toBe('refused');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
