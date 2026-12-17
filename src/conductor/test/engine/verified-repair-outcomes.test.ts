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
const references = { closed: ['B'], outstanding: ['C'] };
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

  it('records a passing matching verification only after both B and C close in the required reviews', async () => {
    await expect(recordVerifiedRepairOutcome(root, { ...grant, status: 'unverified' })).resolves.toBe('recorded');
    await expect(
      recordVerifiedRepairOutcome(root, {
        ...grant,
        status: 'passed',
        closedReferences: ['B', 'C'],
      }),
    ).resolves.toBe('recorded');
    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      verifiedRepairGrant: grant,
      verifiedRepairOutcome: {
        featureId: grant.featureId,
        repairId: grant.repairId,
        status: 'passed',
        closedReferences: ['B', 'C'],
      },
    });
  });

  it('records partial progress when verification closes B while C remains outstanding', async () => {
    await expect(
      recordVerifiedRepairOutcome(root, {
        ...grant,
        status: 'partial',
        closedReferences: references.closed,
        outstandingReferences: references.outstanding,
      }),
    ).resolves.toBe('recorded');
    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      verifiedRepairOutcome: { status: 'partial', closedReferences: ['B'], outstandingReferences: ['C'] },
    });
  });

  it('records no progress and retains both B and C when completed verification closes neither', async () => {
    await expect(
      recordVerifiedRepairOutcome(root, {
        ...grant,
        status: 'no_progress',
        outstandingReferences: ['B', 'C'],
      }),
    ).resolves.toBe('recorded');
    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      verifiedRepairOutcome: { status: 'no_progress', outstandingReferences: ['B', 'C'] },
    });
  });

  it('leaves the matching outcome unverified and the grant spent after interruption or another repair result', async () => {
    // An interrupted review writes no completed outcome. A later review for a
    // different repair must not be able to attach itself to this grant.
    await expect(
      recordVerifiedRepairOutcome(root, {
        ...grant,
        repairId: 'repair-18',
        status: 'passed',
        closedReferences: ['B', 'C'],
      }),
    ).resolves.toBe('refused');
    const afterInterruptedOrForeignResult = await readKickbackLedger(root);
    expect(afterInterruptedOrForeignResult.verifiedRepairGrant).toEqual(grant);
    expect(afterInterruptedOrForeignResult.verifiedRepairOutcome).toBeUndefined();
    await expect(settleVerifiedRepairGrant(root, grant)).resolves.toBe('already-granted');
    await expect(settleVerifiedRepairGrant(root, { ...grant, settlementId: 'second-spend' })).resolves.toBe('refused');
  });

  it('names new blocker D rather than passing when B and C close but verification is blocked', async () => {
    await expect(
      recordVerifiedRepairOutcome(root, {
        ...grant,
        status: 'partial',
        closedReferences: ['B', 'C'],
        blockers: ['D'],
      }),
    ).resolves.toBe('recorded');
    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      verifiedRepairOutcome: { status: 'partial', closedReferences: ['B', 'C'], blockers: ['D'] },
    });
  });

  it('keeps a completed matching result write-once', async () => {
    await expect(recordVerifiedRepairOutcome(root, { ...grant, status: 'partial', ...references })).resolves.toBe(
      'recorded',
    );
    await expect(
      recordVerifiedRepairOutcome(root, { ...grant, status: 'passed', closedReferences: ['B', 'C'] }),
    ).resolves.toBe('already-recorded');
  });
});
