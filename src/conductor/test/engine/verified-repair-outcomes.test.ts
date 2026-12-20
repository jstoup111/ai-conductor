// Covers: task:16, task:rem-as-built-R16-4
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  readKickbackLedger,
  recordPendingRepair,
  recordVerifiedRepairOutcome,
  settlePendingRepair,
  updateKickbackLedger,
} from '../../src/engine/kickback-ledger.js';
import { deriveVerifiedRepairOutcome } from '../../src/engine/verified-repair-outcome.js';
import { settleVerifiedRepairGrantForTest as settleVerifiedRepairGrant } from '../kickback-ledger-test-support.js';

const evidence = {
  version: 1 as const,
  featureId: 'feature-one',
  repairId: 'repair-17',
  reviewedRevision: 'a'.repeat(40),
  gates: {
    prd_audit: {
      provenance: 'prd-audit',
      findings: [
        { reference: 'B', summary: 'B' },
        { reference: 'C', summary: 'C' },
      ],
    },
  },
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
    const verificationIdentity = {
      featureId: evidence.featureId,
      repairId: evidence.repairId,
      reviewedRevision: 'b'.repeat(40),
    };
    const outcome = deriveVerifiedRepairOutcome({
      grant: {
        ...grant,
        gates: ['prd_audit'],
        outstandingReferences: ['B', 'C'],
      },
      baseline: evidence,
      reviewedRevision: verificationIdentity.reviewedRevision,
      comparisons: [
        {
          gate: 'prd_audit',
          ordinaryPass: true,
          descendantOfBaseline: true,
          comparison: {
            identity: { ...verificationIdentity, gate: 'prd_audit' },
            dispositions: [
              {
                priorReference: 'B',
                kind: 'closed',
                closure: { ...verificationIdentity, gate: 'prd_audit' },
                evidence: 'fixed B',
              },
              {
                priorReference: 'C',
                kind: 'closed',
                closure: { ...verificationIdentity, gate: 'prd_audit' },
                evidence: 'fixed C',
              },
            ],
            currentLinks: [],
          },
        },
        { gate: 'architecture_review_as_built', ordinaryPass: true, comparison: undefined },
      ],
    });
    expect(outcome).toMatchObject({ status: 'passed', closedReferences: ['B', 'C'] });
    await expect(recordVerifiedRepairOutcome(root, outcome!)).resolves.toBe('recorded');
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

  it('derives real settlement-produced grant outcomes without rolling its repair identity', async () => {
    const productionRoot = await mkdtemp(join(tmpdir(), 'verified-repair-production-outcome-'));
    try {
      await writeVerifiedRepairBaseline(productionRoot);
      await updateKickbackLedger(productionRoot, (ledger) => ({
        ledger: {
          ...ledger,
          gates: {
            ...ledger.gates,
            prd_audit: {
              count: 0,
              cumulative: 0,
              laps: 1,
              treeHash: null,
              lastReason: '',
              priorVerdict: true,
              resolvedBefore: 0,
            },
          },
        },
        result: undefined,
      }));
      await recordPendingRepair(productionRoot, {
        receiptId: 'receipt-repair',
        charges: { prd_audit: { laps: 1, growth: 0 } },
        taskIds: ['16'],
        baseline: { ...evidence, repairId: 'receipt-repair', reviewedRevision: 'b'.repeat(40) },
        verifiedRepair: {
          featureId: grant.featureId,
          repairId: grant.repairId,
          reviewedRevision: evidence.reviewedRevision,
          closedReferences: ['B'],
          outstandingReferences: ['C'],
        },
      });
      await expect(
        settlePendingRepair(
          productionRoot,
          [
            {
              gate: 'prd_audit',
              lapCap: 1,
              growthCap: 3,
              growth: { authored: 1, added: 0, byGate: {}, remaining: 3 },
              authoredSource: 'plan',
            },
          ],
          {
            revalidateVerifiedRepairGrant: async () => ({
              ...grant,
              settlementId: 'receipt-repair',
              gates: ['prd_audit'],
              admissionRevision: 'b'.repeat(40),
              taskIds: ['16'],
              outstandingReferences: ['B', 'C'],
            }),
          },
        ),
      ).resolves.toEqual({ kind: 'settled' });
      const ledger = await readKickbackLedger(productionRoot);
      const identity = {
        featureId: grant.featureId,
        repairId: grant.repairId,
        reviewedRevision: 'b'.repeat(40),
        gate: 'prd_audit' as const,
      };
      const derive = (
        dispositions: Array<{
          priorReference: string;
          kind: 'closed' | 'still_open';
          closure?: typeof identity;
          evidence?: string;
        }>,
        currentLinks: Array<{ findingId: string; priorReference?: string }> = [],
      ) =>
        deriveVerifiedRepairOutcome({
          grant: ledger.verifiedRepairGrant!,
          baseline: ledger.previousRepair!,
          reviewedRevision: identity.reviewedRevision,
          comparisons: [
            {
              gate: 'prd_audit',
              ordinaryPass: true,
              descendantOfBaseline: true,
              comparison: { identity, dispositions, currentLinks },
              currentFindingIds: currentLinks.map((link) => link.findingId),
            },
            { gate: 'architecture_review_as_built', ordinaryPass: true, comparison: undefined, currentFindingIds: [] },
          ],
        });
      expect(ledger.previousRepair?.repairId).toBe(grant.repairId);
      expect(
        derive([
          { priorReference: 'B', kind: 'closed', closure: identity, evidence: 'fixed B' },
          { priorReference: 'C', kind: 'closed', closure: identity, evidence: 'fixed C' },
        ]),
      ).toMatchObject({ status: 'passed' });
      expect(
        derive(
          [
            { priorReference: 'B', kind: 'closed', closure: identity, evidence: 'fixed B' },
            { priorReference: 'C', kind: 'still_open' },
          ],
          [{ findingId: 'C-current', priorReference: 'C' }],
        ),
      ).toMatchObject({ status: 'partial', outstandingReferences: ['C'] });
      expect(
        derive(
          [
            { priorReference: 'B', kind: 'still_open' },
            { priorReference: 'C', kind: 'still_open' },
          ],
          [
            { findingId: 'B-current', priorReference: 'B' },
            { findingId: 'C-current', priorReference: 'C' },
          ],
        ),
      ).toMatchObject({ status: 'no_progress' });
      expect(
        derive(
          [
            { priorReference: 'B', kind: 'closed', closure: identity, evidence: 'fixed B' },
            { priorReference: 'C', kind: 'closed', closure: identity, evidence: 'fixed C' },
          ],
          [{ findingId: 'D' }],
        ),
      ).toMatchObject({ status: 'partial', blockers: ['D'] });
    } finally {
      await rm(productionRoot, { recursive: true, force: true });
    }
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

  it('maps attempt-qualified baseline ids back to B and C and passes only when both normal gates approve', () => {
    const baseline = {
      ...evidence,
      repairId: 'admitting-repair',
      gates: {
        architecture_review_as_built: {
          provenance: 'as-built',
          findings: [
            { reference: 'as-built:admission:1', summary: 'B' },
            { reference: 'as-built:admission:2', summary: 'C' },
          ],
        },
      },
    };
    const identity = {
      featureId: baseline.featureId,
      repairId: baseline.repairId,
      reviewedRevision: 'b'.repeat(40),
      gate: 'architecture_review_as_built' as const,
    };
    expect(
      deriveVerifiedRepairOutcome({
        grant: {
          ...grant,
          repairId: baseline.repairId,
          gates: ['architecture_review_as_built'],
          outstandingReferences: ['B', 'C'],
          referenceLinks: { 'as-built:admission:1': 'B', 'as-built:admission:2': 'C' },
        },
        baseline,
        reviewedRevision: identity.reviewedRevision,
        comparisons: [
          {
            gate: 'prd_audit',
            ordinaryPass: true,
            descendantOfBaseline: true,
            comparison: undefined,
          },
          {
            gate: 'architecture_review_as_built',
            ordinaryPass: true,
            descendantOfBaseline: true,
            comparison: {
              identity,
              dispositions: [
                { priorReference: 'as-built:admission:1', kind: 'closed', closure: identity, evidence: 'fixed B' },
                { priorReference: 'as-built:admission:2', kind: 'closed', closure: identity, evidence: 'fixed C' },
              ],
              currentLinks: [],
            },
          },
        ],
      }),
    ).toMatchObject({ status: 'passed', closedReferences: ['B', 'C'] });
  });

  it('leaves the outcome unverified when a completed validation comparison belongs to another repair', () => {
    const baseline = { ...evidence, repairId: 'admitting-repair' };
    const foreignIdentity = {
      featureId: baseline.featureId,
      repairId: 'another-repair',
      reviewedRevision: 'b'.repeat(40),
      gate: 'prd_audit' as const,
    };
    const outcome = deriveVerifiedRepairOutcome({
      grant: { ...grant, repairId: baseline.repairId, gates: ['prd_audit'], outstandingReferences: ['B'] },
      baseline,
      reviewedRevision: 'b'.repeat(40),
      comparisons: [
        {
          gate: 'prd_audit',
          ordinaryPass: true,
          descendantOfBaseline: true,
          comparison: {
            identity: foreignIdentity,
            dispositions: [{ priorReference: 'B', kind: 'closed', closure: foreignIdentity, evidence: 'foreign fix' }],
            currentLinks: [],
          },
        },
        { gate: 'architecture_review_as_built', ordinaryPass: true, comparison: undefined },
      ],
    });

    expect(outcome).toBeUndefined();
  });

  it('leaves the outcome unverified when the retained baseline belongs to a later repair', () => {
    const identity = {
      featureId: evidence.featureId,
      repairId: evidence.repairId,
      reviewedRevision: 'b'.repeat(40),
      gate: 'prd_audit' as const,
    };
    const outcome = deriveVerifiedRepairOutcome({
      grant: { ...grant, gates: ['prd_audit'], outstandingReferences: ['B', 'C'] },
      baseline: { ...evidence, repairId: 'later-repair' },
      reviewedRevision: identity.reviewedRevision,
      comparisons: [
        {
          gate: 'prd_audit',
          ordinaryPass: true,
          descendantOfBaseline: true,
          comparison: {
            identity,
            dispositions: [
              { priorReference: 'B', kind: 'closed', closure: identity, evidence: 'fixed B' },
              { priorReference: 'C', kind: 'closed', closure: identity, evidence: 'fixed C' },
            ],
            currentLinks: [],
          },
        },
        { gate: 'architecture_review_as_built', ordinaryPass: true, comparison: undefined },
      ],
    });

    expect(outcome).toBeUndefined();
  });

  it('leaves the outcome unverified when a completed validation comparison reviewed another revision', () => {
    const baseline = { ...evidence, repairId: 'admitting-repair' };
    const staleIdentity = {
      featureId: baseline.featureId,
      repairId: baseline.repairId,
      reviewedRevision: 'b'.repeat(40),
      gate: 'prd_audit' as const,
    };
    const outcome = deriveVerifiedRepairOutcome({
      grant: { ...grant, repairId: baseline.repairId, gates: ['prd_audit'], outstandingReferences: ['B'] },
      baseline,
      reviewedRevision: 'c'.repeat(40),
      comparisons: [
        {
          gate: 'prd_audit',
          ordinaryPass: true,
          descendantOfBaseline: true,
          comparison: {
            identity: staleIdentity,
            dispositions: [{ priorReference: 'B', kind: 'closed', closure: staleIdentity, evidence: 'stale fix' }],
            currentLinks: [],
          },
        },
        { gate: 'architecture_review_as_built', ordinaryPass: true, comparison: undefined },
      ],
    });

    expect(outcome).toBeUndefined();
  });

  it('records partial, no-progress, and a named new blocker without manufacturing a pass', () => {
    const baseline = { ...evidence, repairId: 'admitting-repair' };
    const identity = {
      featureId: baseline.featureId,
      repairId: baseline.repairId,
      reviewedRevision: 'b'.repeat(40),
      gate: 'prd_audit' as const,
    };
    const outcome = (
      dispositions: Array<{
        priorReference: string;
        kind: 'closed' | 'still_open';
        closure?: typeof identity;
        evidence?: string;
      }>,
      links: Array<{ findingId: string; priorReference?: string }> = [],
    ) =>
      deriveVerifiedRepairOutcome({
        grant: { ...grant, repairId: baseline.repairId, gates: ['prd_audit'], outstandingReferences: ['B', 'C'] },
        baseline,
        reviewedRevision: identity.reviewedRevision,
        comparisons: [
          {
            gate: 'prd_audit',
            ordinaryPass: true,
            descendantOfBaseline: true,
            comparison: { identity, dispositions, currentLinks: links },
          },
          { gate: 'architecture_review_as_built', ordinaryPass: true, comparison: undefined },
        ],
      });
    expect(
      outcome(
        [
          { priorReference: 'B', kind: 'closed', closure: identity, evidence: 'fixed B' },
          { priorReference: 'C', kind: 'still_open' },
        ],
        [{ findingId: 'C-current', priorReference: 'C' }],
      ),
    ).toMatchObject({
      status: 'partial',
      closedReferences: ['B'],
      outstandingReferences: ['C'],
    });
    expect(
      outcome([
        { priorReference: 'B', kind: 'still_open' },
        { priorReference: 'C', kind: 'still_open' },
      ]),
    ).toMatchObject({
      status: 'no_progress',
      outstandingReferences: ['B', 'C'],
    });
    expect(
      outcome(
        [
          { priorReference: 'B', kind: 'closed', closure: identity, evidence: 'fixed B' },
          { priorReference: 'C', kind: 'closed', closure: identity, evidence: 'fixed C' },
        ],
        [{ findingId: 'D' }],
      ),
    ).toMatchObject({ status: 'partial', closedReferences: ['B', 'C'], blockers: ['D'] });
    expect(
      outcome(
        [
          { priorReference: 'B', kind: 'closed', closure: identity, evidence: 'fixed B' },
          { priorReference: 'C', kind: 'closed', closure: identity, evidence: 'fixed C' },
        ],
        [{ findingId: 'D', priorReference: 'unknown-X' }],
      ),
    ).toEqual(
      expect.objectContaining({
        status: 'no_progress',
        outstandingReferences: ['B', 'C'],
        blockers: expect.arrayContaining(['prd_audit', 'D']),
      }),
    );
  });
});
