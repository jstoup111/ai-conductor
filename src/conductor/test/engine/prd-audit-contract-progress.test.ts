// Covers: task:4
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { persistPrdAuditVerdict, readPrdAuditVerdict } from '../../src/engine/prd-audit-verdict-store.js';
import { validatePrdAuditJudgment } from '../../src/engine/prd-audit-contract.js';

describe('PRD-audit verified-repair evidence', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it('persists optional engine-bound comparison evidence without changing ordinary verdict authority', async () => {
    const root = await mkdtemp(join(tmpdir(), 'prd-audit-progress-'));
    roots.push(root);
    await persistPrdAuditVerdict(
      root,
      {
        complete: true,
        judgment: { version: 'v1', criterionJudgments: [], noOwnerObservations: [] },
        diagnostics: [],
        recordedDispositions: [],
        verifiedRepairComparison: {
          identity: { featureId: 'feature', repairId: 'repair', reviewedRevision: 'a'.repeat(40), gate: 'prd_audit' },
          dispositions: [
            {
              priorReference: 'A',
              kind: 'closed',
              closure: {
                featureId: 'feature',
                repairId: 'repair',
                reviewedRevision: 'a'.repeat(40),
                gate: 'prd_audit',
              },
              evidence: 'The repaired behavior is present in the current review.',
            },
          ],
          currentLinks: [],
        },
      },
      { attemptId: 'attempt', codeStamp: 'a'.repeat(40) },
    );

    await expect(readPrdAuditVerdict(root)).resolves.toMatchObject({
      kind: 'present',
      value: { verifiedRepairComparison: { identity: { repairId: 'repair', gate: 'prd_audit' } } },
    });
  });

  it('retains a validated comparison but leaves an ordinary verdict valid when comparison proof is absent', () => {
    const identity = {
      featureId: 'feature',
      repairId: 'repair',
      reviewedRevision: 'a'.repeat(40),
      gate: 'prd_audit' as const,
    };
    const ordinary = {
      version: 'v1',
      criterionJudgments: [
        {
          criterion: { storyId: '1', ordinal: 1 },
          grade: 'FIXABLE',
          evidence: 'A is still open.',
          rationale: 'Current review identifies A.',
          requirementAssociations: [],
          evidenceTaskIds: [],
          ownerTaskId: '4',
        },
      ],
      noOwnerObservations: [],
    };
    const context = {
      criteria: [{ id: 'S1.1' }],
      requirements: [],
      taskIds: ['4'],
      verifiedRepairComparison: { priorReferences: ['A'], identity },
    };
    expect(validatePrdAuditJudgment(ordinary, context)).toMatchObject({ ok: true });
    expect(
      validatePrdAuditJudgment(
        {
          ...ordinary,
          verifiedRepairComparison: {
            identity,
            dispositions: [{ priorReference: 'A', kind: 'still_open' }],
            currentLinks: [{ findingId: 'S1.1', priorReference: 'A' }],
          },
        },
        context,
      ),
    ).toMatchObject({ ok: true, verifiedRepairComparison: { identity } });
  });
});
