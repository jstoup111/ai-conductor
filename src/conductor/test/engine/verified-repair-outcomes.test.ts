// Covers: task:16
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  readKickbackLedger,
  recordVerifiedRepairOutcome,
  settleVerifiedRepairGrant,
  updateKickbackLedger,
} from '../../src/engine/kickback-ledger.js';

const evidence = {
  version: 1 as const,
  featureId: 'feature-one',
  repairId: 'repair-17',
  reviewedRevision: 'a'.repeat(40),
  gates: {},
};
const grant = { version: 1 as const, featureId: 'feature-one', repairId: 'repair-17', settlementId: 'settlement-3' };
const writeVerifiedRepairBaseline = (root: string) =>
  updateKickbackLedger(root, (ledger) => ({ ledger: { ...ledger, previousRepair: evidence }, result: undefined }));

describe('verified repair outcomes', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'verified-repair-outcomes-'));
    await writeVerifiedRepairBaseline(root);
    await expect(settleVerifiedRepairGrant(root, grant)).resolves.toBe('granted');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('replaces a matching unverified outcome with its completed verification result', async () => {
    await expect(recordVerifiedRepairOutcome(root, { ...grant, status: 'unverified' })).resolves.toBe('recorded');
    await expect(recordVerifiedRepairOutcome(root, { ...grant, status: 'passed' })).resolves.toBe('recorded');
    await expect(readKickbackLedger(root)).resolves.toMatchObject({ verifiedRepairOutcome: { status: 'passed' } });
  });

  it('keeps a completed outcome write-once and refuses another repair', async () => {
    await expect(recordVerifiedRepairOutcome(root, { ...grant, status: 'partial' })).resolves.toBe('recorded');
    await expect(recordVerifiedRepairOutcome(root, { ...grant, status: 'passed' })).resolves.toBe('already-recorded');
    await expect(
      recordVerifiedRepairOutcome(root, { ...grant, repairId: 'repair-18', status: 'passed' }),
    ).resolves.toBe('refused');
  });

  it('retains the spent grant across a restart after an unverified outcome', async () => {
    await expect(recordVerifiedRepairOutcome(root, { ...grant, status: 'unverified' })).resolves.toBe('recorded');
    await expect(settleVerifiedRepairGrant(root, grant)).resolves.toBe('already-granted');
    await expect(settleVerifiedRepairGrant(root, { ...grant, settlementId: 'second-spend' })).resolves.toBe('refused');
  });
});
