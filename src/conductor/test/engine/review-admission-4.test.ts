// Covers: task:4
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  bumpKickbackGateInLedger,
  discardPendingRepair,
  KICKBACK_LEDGER_PATH,
  readKickbackLedger,
  recordPendingRepair,
  updateKickbackLedger,
  type PendingAsBuiltRemediationFinding,
} from '../../src/engine/kickback-ledger.js';
import { guardReviewEvidenceWrite, admitReviewDispatch } from '../../src/engine/review-evidence.js';
import { AdmissionRepositories, admissionGate } from './review-admission-fixture.js';

const repositories = new AdmissionRepositories();
afterEach(() => repositories.cleanup());

const finding = (id: string): PendingAsBuiltRemediationFinding => ({
  gate: 'architecture_review_as_built',
  finding: id,
  class: 'REMEDIABLE',
  governingClause: 'adr-example decision 1',
  summary: `open route ${id}`,
  outcome: 'remediated',
});

async function openDuties(root: string): Promise<void> {
  await bumpKickbackGateInLedger(root, 'architecture_review_as_built', {
    treeHash: null,
    resolvedCount: 0,
    reason: 'as-built remediation lap',
  });
  await updateKickbackLedger(root, (ledger) => ({
    ledger: { ...ledger, pendingAsBuiltRemediationFindings: [finding('ARCH-1'), finding('ARCH-2')] },
    result: undefined,
  }));
  await recordPendingRepair(root, {
    receiptId: 'receipt-1',
    charges: { prd_audit: { laps: 1, growth: 1 } },
    taskIds: ['7'],
  });
}

describe('review enforcement continuity', () => {
  it('recognizes a legitimate repair and pending-finding clearance on resume of either gate and keeps sibling obligations', async () => {
    const root = await repositories.create();
    await openDuties(root);

    // Legitimate clearance through the production writers: the repair is
    // discarded and one routed finding is resolved.
    await discardPendingRepair(root);
    await updateKickbackLedger(root, (ledger) => ({
      ledger: { ...ledger, pendingAsBuiltRemediationFindings: [finding('ARCH-2')] },
      result: undefined,
    }));

    for (const gate of ['prd_audit', 'architecture_review_as_built'] as const) {
      await expect(admitReviewDispatch(root, { gate })).resolves.toMatchObject({ kind: 'admitted' });
    }
    const ledger = await readKickbackLedger(root);
    expect(ledger.pendingRepair).toBeUndefined();
    expect(ledger.pendingAsBuiltRemediationFindings?.map((entry) => entry.finding)).toEqual(['ARCH-2']);
    expect(ledger.gates.architecture_review_as_built?.count).toBe(1);
    // Both gates committed every enforcement write in one generation sequence.
    const prd = await admissionGate(root, 'prd_audit');
    const asBuilt = await admissionGate(root, 'architecture_review_as_built');
    expect(prd.gate.generation).toBe(asBuilt.gate.generation);
    expect(prd.gate.expected.ledger).toEqual(asBuilt.gate.expected.ledger);
  });

  it('refuses uncertain continuity after an interrupted evidence write, leaving the committed authority and duties intact', async () => {
    const root = await repositories.create();
    await openDuties(root);
    const committed = await admissionGate(root, 'architecture_review_as_built');
    const ledgerPath = join(root, KICKBACK_LEDGER_PATH);

    // A write that reached disk without its commitment (an interrupted writer).
    const interrupted = JSON.parse(await readFile(ledgerPath, 'utf8'));
    delete interrupted.pendingRepair;
    await writeFile(ledgerPath, JSON.stringify(interrupted, null, 2));

    for (const gate of ['prd_audit', 'architecture_review_as_built'] as const) {
      await expect(admitReviewDispatch(root, { gate })).resolves.toMatchObject({
        kind: 'unavailable',
        fault: { gate, source: 'ledger', cause: 'changed' },
      });
    }
    // A later legitimate write cannot launder the unexpected change into a commitment.
    await bumpKickbackGateInLedger(root, 'prd_audit', { treeHash: null, resolvedCount: 0, reason: 'later lap' });
    const after = await admissionGate(root, 'architecture_review_as_built');
    expect(after.stored.blob).toBe(committed.stored.blob);
    expect(after.gate.generation).toBe(committed.gate.generation);
    expect((await readKickbackLedger(root)).pendingAsBuiltRemediationFindings?.map((entry) => entry.finding)).toEqual([
      'ARCH-1',
      'ARCH-2',
    ]);
  });

  it('keeps the winning concurrent commitment and refuses the stale writer', async () => {
    const root = await repositories.create();
    await openDuties(root);
    const ledgerPath = join(root, KICKBACK_LEDGER_PATH);
    const original = await readFile(ledgerPath, 'utf8');

    // The stale writer observed the original ledger; the winner commits a
    // repair clearance while the stale write is in flight.
    await guardReviewEvidenceWrite(root, async () => {
      await discardPendingRepair(root);
      const stale = JSON.parse(original);
      stale.gates.architecture_review_as_built.count = 2;
      await writeFile(ledgerPath, JSON.stringify(stale, null, 2));
    });

    const winner = await admissionGate(root, 'prd_audit');
    // Seed (1), three duty writes and the winning clearance: the stale writer added nothing.
    expect(winner.gate.generation).toBe(5);
    await expect(admitReviewDispatch(root, { gate: 'prd_audit' })).resolves.toMatchObject({
      kind: 'unavailable',
      fault: { source: 'ledger', cause: 'changed', generation: 5 },
    });
    await expect(admitReviewDispatch(root, { gate: 'architecture_review_as_built' })).resolves.toMatchObject({
      kind: 'unavailable',
      fault: { source: 'ledger', cause: 'changed', generation: 5 },
    });
  });
});
