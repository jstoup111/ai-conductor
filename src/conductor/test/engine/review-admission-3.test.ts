// Covers: task:3
import { access, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  PRD_AUDIT_HISTORY_PATH,
  readPrdAuditHistory,
  recordPrdAuditLap,
  recordPrdAuditRepair,
} from '../../src/engine/prd-audit-history.js';
import { reviewInputDigest } from '../../src/engine/review-admission.js';
import { admitReviewDispatch, ReviewEvidenceContinuityError } from '../../src/engine/review-evidence.js';
import { AdmissionRepositories, admissionGate, prdVerdict } from './review-admission-fixture.js';

const repositories = new AdmissionRepositories();
afterEach(() => repositories.cleanup());

async function historyDigest(root: string): Promise<string> {
  return reviewInputDigest(await readFile(join(root, PRD_AUDIT_HISTORY_PATH), 'utf8'));
}

describe('committed PRD-audit reviewer evidence', () => {
  it('advances the committed history digest through lap, disposition and repair writes and retains earlier attempts', async () => {
    const root = await repositories.create();

    await recordPrdAuditLap(root, prdVerdict('attempt-1'));
    const afterFirstLap = await admissionGate(root, 'prd_audit');
    expect(afterFirstLap.gate.generation).toBe(2);
    expect(afterFirstLap.gate.expected.history).toEqual({ kind: 'digest', value: await historyDigest(root) });

    await recordPrdAuditLap(root, prdVerdict('attempt-2'));
    await recordPrdAuditLap(root, prdVerdict('attempt-2', { disposition: 'accept' }));
    const afterDisposition = await admissionGate(root, 'prd_audit');
    expect(afterDisposition.gate.generation).toBe(4);
    expect(afterDisposition.gate.expected.history).toEqual({ kind: 'digest', value: await historyDigest(root) });

    await recordPrdAuditRepair(root, 'attempt-2', { receiptId: 'receipt-1', criteria: ['S1.1'], taskIds: ['3'] });
    const afterRepair = await admissionGate(root, 'prd_audit');
    expect(afterRepair.gate.generation).toBe(5);
    expect(afterRepair.gate.expected.history).toEqual({ kind: 'digest', value: await historyDigest(root) });
    // Superseded commitments stay durable in the ref, in attempt order.
    expect(afterRepair.gate.evidenceHistory?.map((entry) => entry.generation)).toEqual([1, 2, 3, 4]);

    const history = await readPrdAuditHistory(root);
    expect(history.kind === 'present' && history.value.laps.map((lap) => [lap.attemptId, lap.ordinal])).toEqual([
      ['attempt-1', 1],
      ['attempt-2', 2],
    ]);
    expect(history.kind === 'present' && history.value.laps[1]!.findings[0]!.disposition.decision).toBe('accept');
    expect(history.kind === 'present' && history.value.laps[1]!.repairs).toEqual([
      { receiptId: 'receipt-1', criteria: ['S1.1'], taskIds: ['3'] },
    ]);

    // The sibling gate's commitments are untouched by PRD lap writes.
    expect((await admissionGate(root, 'architecture_review_as_built')).gate.generation).toBe(1);
    await expect(admitReviewDispatch(root, { gate: 'prd_audit' })).resolves.toMatchObject({
      kind: 'admitted',
      generation: 5,
    });
  });

  it('never reconstructs a missing required lap from the latest verdict', async () => {
    const root = await repositories.create();
    await recordPrdAuditLap(root, prdVerdict('attempt-1'));
    await recordPrdAuditLap(root, prdVerdict('attempt-2'));
    const committed = await admissionGate(root, 'prd_audit');

    await rm(join(root, PRD_AUDIT_HISTORY_PATH));
    // The conductor re-records the latest verdict's lap before admitting a
    // repair; with the committed laps lost, that must not mint a new history.
    await expect(recordPrdAuditLap(root, prdVerdict('attempt-2'))).rejects.toBeInstanceOf(
      ReviewEvidenceContinuityError,
    );
    await expect(
      recordPrdAuditRepair(root, 'attempt-2', { receiptId: 'receipt-1', criteria: ['S1.1'], taskIds: ['3'] }),
    ).resolves.toEqual({ changed: false });

    await expect(access(join(root, PRD_AUDIT_HISTORY_PATH))).rejects.toMatchObject({ code: 'ENOENT' });
    const after = await admissionGate(root, 'prd_audit');
    expect(after.stored.blob).toBe(committed.stored.blob);
    await expect(admitReviewDispatch(root, { gate: 'prd_audit' })).resolves.toMatchObject({
      kind: 'unavailable',
      fault: { gate: 'prd_audit', source: 'history', cause: 'missing', generation: committed.gate.generation },
    });
  });
});
