// Covers: task:12
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readKickbackLedger } from '../../src/engine/kickback-ledger.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { makeGitRunner } from '../../src/engine/rebase.js';
import { receiptSettlementId, settleRoundAtDispatch } from '../../src/engine/routing/round-receipt.js';
import { createRouteRecord, readRouteRecord } from '../../src/engine/routing/route-record-store.js';
import { emptyUnsettledReceipt, parseRoundId } from '../../src/engine/routing/route-types.js';

const first = parseChildId(1)!;
const second = parseChildId(2)!;
const roundId = parseRoundId('r1')!;
const routing = { cursor: { kind: 'active' }, config: { stacked_prs: { route_whole_feature_fixes: true } } } as const;
const budgets = ['prd_audit', 'architecture_review_as_built'].map((gate) => ({
  gate: gate as 'prd_audit' | 'architecture_review_as_built',
  lapCap: 2,
  growthCap: 3,
  authoredSource: 'plan' as const,
  growth: { authored: 4, added: 0, byGate: {}, remaining: 3 },
}));
const grant = {
  version: 1 as const,
  featureId: 'feature',
  repairId: 'repair',
  settlementId: 'ignored',
  closedReferences: ['A', 'B'],
  outstandingReferences: ['C'],
};
const admissionBaseline = {
  version: 1 as const,
  featureId: 'feature',
  repairId: 'r1-repair',
  reviewedRevision: 'a'.repeat(40),
  gates: {
    prd_audit: {
      provenance: '.pipeline/prd-audit.json',
      comparisonIdentity: {
        featureId: 'feature',
        repairId: 'repair',
        reviewedRevision: 'a'.repeat(40),
        gate: 'prd_audit' as const,
      },
      findings: [{ reference: 'C', summary: 'remaining PRD defect' }],
    },
    architecture_review_as_built: {
      provenance: '.pipeline/architecture-review-as-built.json',
      comparisonIdentity: {
        featureId: 'feature',
        repairId: 'repair',
        reviewedRevision: 'a'.repeat(40),
        gate: 'architecture_review_as_built' as const,
      },
      findings: [{ reference: 'ARCH-C', summary: 'remaining as-built defect' }],
    },
  },
};

describe('routed verified repair BUILD dispatch', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
  async function setup(
    receipt = { ...emptyUnsettledReceipt(), laps: { prd_audit: 1, architecture_review_as_built: 1 }, growth: 1 },
    kind: 'audit' | 'revalidate' = 'audit',
    costCheckpoint?: { readonly kind: 'available'; readonly byteLength: number; readonly sha256: string },
  ) {
    const root = await mkdtemp(join(tmpdir(), 'verified-repair-route-'));
    roots.push(root);
    const git = makeGitRunner(root);
    await git(['init', '-q', '-b', 'main']);
    await git(['config', 'user.email', 'route@example.test']);
    await git(['config', 'user.name', 'Route']);
    await writeFile(join(root, 'base'), 'base\n');
    await git(['add', 'base']);
    await git(['commit', '-qm', 'base']);
    const route = {
      roundId,
      baseline: {
        ...admissionBaseline,
        repairId: receiptSettlementId(roundId, receipt),
        ...(costCheckpoint === undefined ? {} : { costCheckpoint }),
      },
      verifiedRepair: {
        featureId: 'feature',
        repairId: 'repair',
        reviewedRevision: 'a'.repeat(40),
        closedReferences: ['A', 'B'],
        outstandingReferences: ['C'],
      },
      items: [{ findingId: 'C', kind: 'audit' as const, owner: first, host: first, reason: 'repair', fallback: [] }],
      allocation: {
        [first]: { remTaskIds: ['rem-prd-C'], blockBodies: ['### Task rem-prd-C\n'] },
        [second]: { remTaskIds: ['rem-as-built-C'], blockBodies: ['### Task rem-as-built-C\n'] },
      },
      receipt,
    };
    const made = await createRouteRecord(
      root,
      'feature',
      kind === 'audit' ? { ...route, kind: 'audit', sealedAuthored: 4 } : { ...route, kind: 'revalidate' },
      { git },
    );
    if (made.kind !== 'created') throw new Error(made.kind);
    return { root, git };
  }
  // Covers: task:8
  it('persists complete joined admission evidence, comparisons, and exact routed tasks without spending a grant', async () => {
    const { root, git } = await setup();
    const stored = await readRouteRecord(root, 'feature', roundId, { git });

    expect(stored).toMatchObject({
      kind: 'record',
      record: {
        baseline: { ...admissionBaseline, repairId: expect.stringMatching(/^r1-/) },
        verifiedRepair: { closedReferences: ['A', 'B'], outstandingReferences: ['C'] },
        allocation: { [first]: { remTaskIds: ['rem-prd-C'] }, [second]: { remTaskIds: ['rem-as-built-C'] } },
        receipt: { laps: { prd_audit: 1, architecture_review_as_built: 1 } },
      },
    });
    if (stored.kind !== 'record') throw new Error('route record missing');
    expect(stored.record.receipt).not.toHaveProperty('verifiedRepairGrant');
    await expect(readKickbackLedger(root)).resolves.not.toMatchObject({ verifiedRepairGrant: expect.anything() });
  });

  it('settles one combined eligible exhausted-gate repair once across routed child allocations', async () => {
    const { root, git } = await setup();
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        previousRepair: {
          version: 1,
          featureId: 'feature',
          repairId: 'repair',
          reviewedRevision: 'a'.repeat(40),
          gates: {},
        },
        gates: Object.fromEntries(
          budgets.map(({ gate }) => [
            gate,
            { count: 0, cumulative: 0, laps: 2, treeHash: null, lastReason: '', priorVerdict: true, resolvedBefore: 0 },
          ]),
        ),
        growth: { authored: 4, added: 0, byGate: {} },
      }),
    );
    await expect(
      settleRoundAtDispatch({
        projectRoot: root,
        slug: 'feature',
        roundId,
        dispatchingChild: first,
        budgets,
        routing,
        git,
        revalidateVerifiedRepairGrant: async ({ record, settlementId }) => {
          expect(record.verifiedRepair).toMatchObject({ repairId: 'repair' });
          return {
            ...grant,
            settlementId,
            admissionRevision: record.baseline?.reviewedRevision,
            gates: ['prd_audit', 'architecture_review_as_built'],
            taskIds: ['rem-as-built-C', 'rem-prd-C'],
          };
        },
      }),
    ).resolves.toMatchObject({ kind: 'settled' });
    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      gates: { prd_audit: { laps: 3 }, architecture_review_as_built: { laps: 3 } },
      verifiedRepairGrant: expect.objectContaining({ gates: ['prd_audit', 'architecture_review_as_built'] }),
    });
    await expect(readRouteRecord(root, 'feature', roundId, { git })).resolves.toMatchObject({
      kind: 'record',
      record: { receipt: { verifiedRepairGrant: expect.any(Object) }, allocation: { [second]: expect.any(Object) } },
    });
  });

  // Covers: task:11, task:rem-prd-audit-11-r1
  it('applies a revalidated grant when no threshold is configured despite discontinuous checkpoints', async () => {
    const { root, git } = await setup(undefined, 'audit', { kind: 'available', byteLength: 0, sha256: 'b'.repeat(64) });
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'events.jsonl'), 'current event history\n');
    await writeFile(
      join(root, '.pipeline', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        previousRepair: {
          version: 1,
          featureId: 'feature',
          repairId: 'repair',
          reviewedRevision: 'a'.repeat(40),
          gates: {},
          costCheckpoint: { kind: 'available', byteLength: 0, sha256: 'a'.repeat(64) },
        },
        gates: Object.fromEntries(
          budgets.map(({ gate }) => [
            gate,
            { count: 0, cumulative: 0, laps: 2, treeHash: null, lastReason: '', priorVerdict: true, resolvedBefore: 0 },
          ]),
        ),
        growth: { authored: 4, added: 0, byGate: {} },
      }),
    );

    await expect(
      settleRoundAtDispatch({
        projectRoot: root,
        slug: 'feature',
        roundId,
        dispatchingChild: first,
        budgets,
        routing,
        git,
        revalidateVerifiedRepairGrant: async ({ settlementId, record }) => ({
          ...grant,
          settlementId,
          admissionRevision: record.baseline?.reviewedRevision,
          gates: ['prd_audit', 'architecture_review_as_built'],
          taskIds: ['rem-as-built-C', 'rem-prd-C'],
        }),
      }),
    ).resolves.toMatchObject({ kind: 'settled' });
    await expect(readKickbackLedger(root)).resolves.toMatchObject({
      verifiedRepairGrant: expect.objectContaining({ gates: ['prd_audit', 'architecture_review_as_built'] }),
    });
    const settled = await readRouteRecord(root, 'feature', roundId, { git });
    expect(settled).toMatchObject({ kind: 'record', record: { receipt: { verifiedRepairGrant: expect.any(Object) } } });
    if (settled.kind !== 'record') throw new Error('route record missing');
    expect(settled.record).not.toHaveProperty('baseline');
  });
  it('withholds the entire routed receipt when exhaustion lacks a grant or growth exceeds its cap', async () => {
    const { root, git } = await setup({
      ...emptyUnsettledReceipt(),
      laps: { prd_audit: 1, architecture_review_as_built: 0 },
      growth: 4,
    });
    await expect(
      settleRoundAtDispatch({
        projectRoot: root,
        slug: 'feature',
        roundId,
        dispatchingChild: first,
        budgets,
        routing,
        git,
      }),
    ).resolves.toMatchObject({ kind: 'exhausted' });
    const record = await readRouteRecord(root, 'feature', roundId, { git });
    expect(record).toMatchObject({ kind: 'record' });
    if (record.kind !== 'record') throw new Error('route record missing');
    expect(record.record.receipt.settlementId).toBeUndefined();
    await expect(readKickbackLedger(root)).resolves.toMatchObject({ gates: {} });
  });
  it('refuses a routed grant whose exact receipt task set no longer matches under the lease', async () => {
    const { root, git } = await setup();
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        previousRepair: {
          version: 1,
          featureId: 'feature',
          repairId: 'repair',
          reviewedRevision: 'a'.repeat(40),
          gates: {},
        },
        gates: Object.fromEntries(
          budgets.map(({ gate }) => [
            gate,
            { count: 0, cumulative: 0, laps: 2, treeHash: null, lastReason: '', priorVerdict: true, resolvedBefore: 0 },
          ]),
        ),
        growth: { authored: 4, added: 0, byGate: {} },
      }),
    );
    await expect(
      settleRoundAtDispatch({
        projectRoot: root,
        slug: 'feature',
        roundId,
        dispatchingChild: first,
        budgets,
        routing,
        git,
        // The candidate otherwise looks current, but its work order was
        // changed before the receipt transition. The lease-held receipt, not
        // the callback's precomputed task list, remains authoritative.
        revalidateVerifiedRepairGrant: async ({ settlementId, record }) => ({
          ...grant,
          settlementId,
          admissionRevision: record.baseline?.reviewedRevision,
          gates: ['prd_audit', 'architecture_review_as_built'],
          taskIds: ['rem-prd-C', 'substituted-task'],
        }),
      }),
    ).resolves.toMatchObject({ kind: 'exhausted' });
    const ledger = await readKickbackLedger(root);
    expect(ledger.gates).toMatchObject({ prd_audit: { laps: 2 }, architecture_review_as_built: { laps: 2 } });
    expect(ledger).not.toHaveProperty('verifiedRepairGrant');
    const record = await readRouteRecord(root, 'feature', roundId, { git });
    expect(record).toMatchObject({ kind: 'record' });
    if (record.kind !== 'record') throw new Error('route record missing');
    expect(record.record.receipt.settlementId).toBeUndefined();
  });
  it('refuses a non-host and keeps revalidation dispatch uncharged', async () => {
    const { root, git } = await setup();
    await expect(
      settleRoundAtDispatch({
        projectRoot: root,
        slug: 'feature',
        roundId,
        dispatchingChild: second,
        budgets,
        routing,
        git,
        revalidateVerifiedRepairGrant: async ({ settlementId }) => ({ ...grant, settlementId }),
      }),
    ).resolves.toEqual({ kind: 'refused', reason: 'not-current-host' });
    await expect(readKickbackLedger(root)).resolves.toMatchObject({ gates: {} });
    const revalidation = await setup(undefined, 'revalidate');
    await expect(
      settleRoundAtDispatch({
        projectRoot: revalidation.root,
        slug: 'feature',
        roundId,
        dispatchingChild: first,
        budgets,
        routing,
        git: revalidation.git,
      }),
    ).resolves.toMatchObject({ kind: 'acknowledged' });
    await expect(readKickbackLedger(revalidation.root)).resolves.toMatchObject({ gates: {} });
  });
});
