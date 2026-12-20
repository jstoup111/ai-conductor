// Covers: task:14
import { describe, expect, it, vi } from 'vitest';

import { type KickbackLedger, readKickbackLedger, updateKickbackLedger } from '../../src/engine/kickback-ledger.js';
import { applySettledReceiptToLedger } from '../../src/engine/routing/round-receipt.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { parseRoundId, type RouteRecord } from '../../src/engine/routing/route-types.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeGitRunner } from '../../src/engine/rebase.js';
import { createRouteRecord, readRouteRecord, writeRouteRecord } from '../../src/engine/routing/route-record-store.js';
import {
  receiptSettlementId,
  reconcileReceiptLedger,
  settleRoundAtDispatch,
} from '../../src/engine/routing/round-receipt.js';
import { emptyUnsettledReceipt } from '../../src/engine/routing/route-types.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { captureFeatureCostCheckpoint, decideVerifiedRepairCost } from '../../src/engine/verified-repair-cost.js';
import type { CostRollup } from '../../src/engine/cost-rollup.js';
import {
  settleVerifiedRepairGrantForTest as settleVerifiedRepairGrant,
  writeKickbackLedger,
} from '../kickback-ledger-test-support.js';

const child = parseChildId(1)!;
const roundId = parseRoundId('r1')!;

describe('verified repair settlement replay', () => {
  it('refuses a fresh threshold-qualified repair after lost-worktree recovery when the retained metered prefix is missing or mismatched', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verified-repair-cost-refusal-'));
    const git = makeGitRunner(root);
    const routing = {
      cursor: { kind: 'active' },
      config: { stacked_prs: { route_whole_feature_fixes: true } },
    } as const;
    let history = 'settled audit receipt\n';
    const checkpoint = await captureFeatureCostCheckpoint(root, { readEventHistory: async () => history });
    const rollup = (): CostRollup => ({
      tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
      costUsd: 1,
      dispatches: 1,
      retries: 0,
      halts: 0,
      unmetered: { count: 0, durationMs: 0 },
      costUnmetered: { count: 0 },
      readErrors: 0,
    });
    try {
      await git(['init', '-q', '-b', 'main']);
      await git(['config', 'user.email', 'receipt@example.test']);
      await git(['config', 'user.name', 'Receipt']);
      await writeFile(join(root, 'base.txt'), 'base\n');
      await git(['add', 'base.txt']);
      await git(['commit', '-qm', 'base']);
      const made = await createRouteRecord(
        root,
        'demo',
        {
          roundId,
          sealedAuthored: 2,
          kind: 'audit',
          items: [{ findingId: 'B', kind: 'audit', owner: child, host: child, reason: 'repair', fallback: [] }],
          allocation: { [child]: { remTaskIds: ['rem-B'], blockBodies: ['### Task rem-B\n'] } },
          receipt: { ...emptyUnsettledReceipt(), laps: { prd_audit: 1 }, growth: 1 },
        },
        { git },
      );
      if (made.kind !== 'created') throw new Error(made.kind);
      await writeKickbackLedger(root, {
        version: 1,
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
        },
        growth: { authored: 2, added: 0, byGate: {} },
        previousRepair: {
          version: 1,
          featureId: 'feature',
          repairId: 'repair',
          reviewedRevision: 'a'.repeat(40),
          gates: {},
        },
      });
      const before = await readKickbackLedger(root);
      history = 'fresh metered event only\n';
      const decision = await decideVerifiedRepairCost(
        { worktreeRoot: root, thresholdUsd: 10, previousCheckpoint: checkpoint },
        {
          readEventHistory: async () => history,
          computeCostRollup: async () => rollup(),
        },
      );
      expect(decision).toEqual({ kind: 'unavailable' });

      // Resume always reconciles durable receipts. Dispatch would settle the
      // open round with the extension, so this boundary must remain unopened.
      await expect(reconcileReceiptLedger(root, 'demo', routing, git)).resolves.toBeUndefined();
      const dispatch = vi.fn(async () =>
        settleRoundAtDispatch({
          projectRoot: root,
          slug: 'demo',
          roundId,
          dispatchingChild: child,
          budgets: [
            {
              gate: 'prd_audit' as const,
              lapCap: 2,
              growthCap: 4,
              growth: { authored: 2, added: 0, byGate: {}, remaining: 4 },
              authoredSource: 'plan' as const,
            },
          ],
          routing,
          git,
          revalidateVerifiedRepairGrant: async ({ settlementId }) => ({
            version: 1,
            featureId: 'feature',
            repairId: 'repair',
            settlementId,
            outstandingReferences: ['B'],
          }),
        }),
      );
      if (decision.kind !== 'unavailable') await dispatch();

      expect(dispatch).not.toHaveBeenCalled();
      expect(await readKickbackLedger(root)).toEqual(before);
      const route = await readRouteRecord(root, 'demo', roundId, { git });
      expect(route).toMatchObject({ kind: 'record', record: { phase: 'prepared' } });
      if (route.kind !== 'record') throw new Error('missing route record');
      expect(route.record.receipt).not.toHaveProperty('settlementId');
      expect(route.record.receipt).not.toHaveProperty('verifiedRepairGrant');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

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
      await updateKickbackLedger(root, (ledger) => ({
        ledger: { ...ledger, previousRepair: evidence },
        result: undefined,
      }));
      await expect(settleVerifiedRepairGrant(root, grant)).resolves.toBe('granted');
      await expect(settleVerifiedRepairGrant(root, grant)).resolves.toBe('already-granted');
      await expect(settleVerifiedRepairGrant(root, { ...grant, featureId: 'feature-two' })).resolves.toBe('refused');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('recovers a routed grant after the first host crashes before projection and acknowledges the later child without a second charge', async () => {
    const record: RouteRecord = {
      roundId,
      kind: 'audit',
      phase: 'open',
      sealedAuthored: 2,
      items: [{ findingId: 'B', kind: 'audit', owner: child, host: child, reason: 'repair', fallback: [] }],
      allocation: { [child]: { remTaskIds: ['rem-B'], blockBodies: ['### Task rem-B\n'] } },
      hosts: { [child]: 'repairing' },
      currentHostIndex: 0,
      receipt: {
        laps: { prd_audit: 1 },
        growth: 1,
        taskless: {},
        echo: {},
        settlementId: 'r1-grant',
        acks: { [child]: true },
      },
      outbox: [],
    };
    const grant = {
      version: 1 as const,
      featureId: 'feature',
      repairId: 'repair',
      settlementId: 'r1-grant',
      outstandingReferences: ['B'],
    };
    const crashedBeforeProjection: KickbackLedger = {
      version: 1,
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
      },
      verifiedRepairGrant: grant,
    };
    const recovered = applySettledReceiptToLedger(crashedBeforeProjection, record);
    const resumed = applySettledReceiptToLedger(recovered.ledger, record);
    expect(recovered.ledger).toMatchObject({
      gates: { prd_audit: { laps: 3 } },
      settlementReceipts: { 'r1-grant': { gates: ['prd_audit'] } },
      verifiedRepairGrant: grant,
    });
    expect(resumed).toEqual({ ledger: recovered.ledger, changed: false });
  });

  it('restores a stacked grant from the first-host receipt after its CAS succeeds but ledger projection crashes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verified-repair-routed-crash-'));
    const git = makeGitRunner(root);
    const laterChild = parseChildId(2)!;
    const routing = {
      cursor: { kind: 'active' },
      config: { stacked_prs: { route_whole_feature_fixes: true } },
    } as const;
    try {
      await git(['init', '-q', '-b', 'main']);
      await git(['config', 'user.email', 'receipt@example.test']);
      await git(['config', 'user.name', 'Receipt']);
      await writeFile(join(root, 'base.txt'), 'base\n');
      await git(['add', 'base.txt']);
      await git(['commit', '-qm', 'base']);
      await writeKickbackLedger(root, {
        version: 1,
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
        previousRepair: {
          version: 1,
          featureId: 'feature',
          repairId: 'repair',
          reviewedRevision: 'a'.repeat(40),
          gates: {},
        },
      });
      expect(await readKickbackLedger(root)).toMatchObject({
        gates: { prd_audit: { laps: 2 }, architecture_review_as_built: { laps: 2 } },
        previousRepair: { featureId: 'feature', repairId: 'repair' },
      });
      const made = await createRouteRecord(
        root,
        'demo',
        {
          roundId,
          sealedAuthored: 1,
          kind: 'audit',
          items: [
            { findingId: 'B', kind: 'audit', owner: child, host: child, reason: 'repair', fallback: [] },
            { findingId: 'C', kind: 'audit', owner: laterChild, host: laterChild, reason: 'repair', fallback: [] },
          ],
          allocation: {
            [child]: { remTaskIds: ['rem-B'], blockBodies: ['### Task rem-B\n'] },
            [laterChild]: { remTaskIds: ['rem-C'], blockBodies: ['### Task rem-C\n'] },
          },
          receipt: { ...emptyUnsettledReceipt(), laps: { prd_audit: 1, architecture_review_as_built: 1 }, growth: 1 },
        },
        { git },
      );
      if (made.kind !== 'created') throw new Error(made.kind);
      const settlementId = receiptSettlementId(roundId, made.record.receipt);
      const admissionBaseline = {
        version: 1 as const,
        featureId: 'feature',
        repairId: settlementId,
        reviewedRevision: 'b'.repeat(40),
        gates: {},
      };
      const stored = await readRouteRecord(root, 'demo', roundId, { git });
      if (stored.kind !== 'record') throw new Error('missing route record to bind');
      const boundRecord = await writeRouteRecord(
        root,
        stored,
        {
          ...made.record,
          verifiedRepair: {
            featureId: 'feature',
            repairId: 'repair',
            reviewedRevision: 'a'.repeat(40),
            closedReferences: ['A'],
            outstandingReferences: ['B', 'C'],
          },
          baseline: admissionBaseline,
        },
        { git },
      );
      if (boundRecord.kind !== 'updated') throw new Error(`bind route record: ${boundRecord.kind}`);
      let interrupted = false;
      const crashAfterReceiptCas: typeof git = async (args, options) => {
        const result = await git(args, options);
        if (!interrupted && args[0] === 'update-ref' && args[1] === '--stdin' && result.exitCode === 0) {
          interrupted = true;
          throw new Error('simulated crash after receipt CAS');
        }
        return result;
      };
      const budgets = ['prd_audit', 'architecture_review_as_built'].map((gate) => ({
        gate: gate as 'prd_audit' | 'architecture_review_as_built',
        lapCap: 2,
        growthCap: 4,
        growth: { authored: 4, added: 0, byGate: {}, remaining: 4 },
        authoredSource: 'plan' as const,
      }));
      const grant = {
        version: 1 as const,
        featureId: 'feature',
        repairId: 'repair',
        settlementId: 'ignored',
        gates: ['prd_audit', 'architecture_review_as_built'] as const,
        taskIds: ['rem-B', 'rem-C'],
        admissionRevision: admissionBaseline.reviewedRevision,
        outstandingReferences: ['B', 'C'],
      };
      await settleRoundAtDispatch({
        projectRoot: root,
        slug: 'demo',
        roundId,
        dispatchingChild: child,
        budgets,
        routing,
        git: crashAfterReceiptCas,
        revalidateVerifiedRepairGrant: async ({ settlementId }) => ({ ...grant, settlementId }),
      });
      expect(interrupted).toBe(true);

      const crashedRecord = await readRouteRecord(root, 'demo', roundId, { git });
      expect(crashedRecord).toMatchObject({
        kind: 'record',
        record: { receipt: { verifiedRepairGrant: { featureId: 'feature' } } },
      });
      // The retry's reconciliation is the resumed process: it must restore
      // the grant from the receipt, not merely the lap charges.
      const recovered = await readKickbackLedger(root);
      expect(recovered).toMatchObject({
        verifiedRepairGrant: { featureId: 'feature', repairId: 'repair' },
        verifiedRepairOutcome: { status: 'unverified', outstandingReferences: ['B', 'C'] },
        gates: { prd_audit: { laps: 3 }, architecture_review_as_built: { laps: 3 } },
      });

      if (crashedRecord.kind !== 'record') throw new Error('missing crashed receipt');
      await expect(
        writeRouteRecord(
          root,
          crashedRecord,
          {
            ...crashedRecord.record,
            phase: 'open',
            hosts: { [child]: 'restacked', [laterChild]: 'admitted' },
            currentHostIndex: 1,
          },
          { git },
        ),
      ).resolves.toMatchObject({ kind: 'updated' });
      await expect(
        settleRoundAtDispatch({
          projectRoot: root,
          slug: 'demo',
          roundId,
          dispatchingChild: laterChild,
          budgets,
          routing,
          git,
        }),
      ).resolves.toMatchObject({ kind: 'acknowledged' });
      expect(await readKickbackLedger(root)).toEqual(recovered);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not count a crash before durable grant and requires fresh authorization and current cost on resume', async () => {
    const beforeDurableGrant: KickbackLedger = {
      version: 1,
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
      },
    };
    expect(beforeDurableGrant.verifiedRepairGrant).toBeUndefined();
    await expect(
      decideVerifiedRepairCost(
        { worktreeRoot: '/resume', thresholdUsd: 10 },
        {
          readEventHistory: async () => 'current metered event\n',
          computeCostRollup: async () => ({
            tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
            costUsd: 1,
            dispatches: 1,
            retries: 0,
            halts: 0,
            unmetered: { count: 0, durationMs: 0 },
            costUnmetered: { count: 0 },
            readErrors: 0,
          }),
        },
      ),
    ).resolves.toMatchObject({ kind: 'eligible', costUsd: 1 });
  });

  it('keeps single-branch and stacked settled recovery totals equal to uninterrupted work without refunding or starting another round', () => {
    const makeRecord = (id: string, laps: RouteRecord['receipt']['laps']): RouteRecord => ({
      roundId: parseRoundId(id)!,
      kind: 'audit',
      phase: 'open',
      sealedAuthored: 2,
      items: [{ findingId: id, kind: 'audit', owner: child, host: child, reason: 'repair', fallback: [] }],
      allocation: { [child]: { remTaskIds: [`rem-${id}`], blockBodies: ['x'] } },
      hosts: { [child]: 'repairing' },
      currentHostIndex: 0,
      receipt: { laps, growth: 1, taskless: {}, echo: {}, settlementId: `${id}-settled`, acks: { [child]: true } },
      outbox: [],
    });
    for (const record of [
      makeRecord('r2', { prd_audit: 1 }),
      makeRecord('r3', { prd_audit: 1, architecture_review_as_built: 1 }),
    ]) {
      const uninterrupted = applySettledReceiptToLedger({ version: 1, gates: {} }, record).ledger;
      const recoveredOnce = applySettledReceiptToLedger(uninterrupted, record);
      const recoveredTwice = applySettledReceiptToLedger(recoveredOnce.ledger, record);
      expect(recoveredOnce.changed).toBe(false);
      expect(recoveredTwice).toEqual({ ledger: uninterrupted, changed: false });
    }
  });

  it('does not rebuild an unreadable spent ledger while replaying a settled receipt', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verified-repair-replay-unreadable-'));
    const git = makeGitRunner(root);
    const routing = {
      cursor: { kind: 'active' },
      config: { stacked_prs: { route_whole_feature_fixes: true } },
    } as const;
    try {
      await git(['init', '-q', '-b', 'main']);
      await git(['config', 'user.email', 'receipt@example.test']);
      await git(['config', 'user.name', 'Receipt']);
      await writeFile(join(root, 'base.txt'), 'base\n');
      await git(['add', 'base.txt']);
      await git(['commit', '-qm', 'base']);
      const made = await createRouteRecord(root, 'demo', {
        roundId,
        sealedAuthored: 1,
        kind: 'audit',
        items: [{ findingId: 'finding', kind: 'audit', owner: child, host: child, reason: 'repair', fallback: [] }],
        allocation: { [child]: { remTaskIds: ['rem-prd-audit-T1'], blockBodies: ['### Task rem-prd-audit-T1\n'] } },
        receipt: { ...emptyUnsettledReceipt(), laps: { prd_audit: 1 }, growth: 1 },
      });
      if (made.kind !== 'created') throw new Error(made.kind);
      await expect(
        settleRoundAtDispatch({
          projectRoot: root,
          slug: 'demo',
          roundId,
          dispatchingChild: child,
          budgets: [
            {
              gate: 'prd_audit',
              lapCap: 2,
              growthCap: 4,
              growth: { authored: 4, added: 0, byGate: {}, remaining: 4 },
              authoredSource: 'plan',
            },
          ],
          routing,
          git,
        }),
      ).resolves.toMatchObject({ kind: 'settled' });
      const path = join(root, '.pipeline', 'kickback-ledger.json');
      await mkdir(join(root, '.pipeline'), { recursive: true });
      await writeFile(
        path,
        JSON.stringify({
          version: 1,
          gates: {},
          previousRepair: {
            version: 1,
            featureId: 'feature',
            repairId: 'repair',
            reviewedRevision: 'a'.repeat(40),
            gates: {},
          },
          verifiedRepairGrant: { version: 1, featureId: 'feature', repairId: 'repair', settlementId: 'spent' },
          verifiedRepairOutcome: { version: 1, featureId: 'other-feature', repairId: 'repair', status: 'passed' },
        }),
      );
      const before = await readFile(path, 'utf8');

      await expect(reconcileReceiptLedger(root, 'demo', routing, git)).rejects.toThrow('unreadable');
      await expect(readFile(path, 'utf8')).resolves.toBe(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
