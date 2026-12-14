// Covers: task:13
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseChildId } from '../../src/engine/child-context.js';
import { makeGitRunner } from '../../src/engine/rebase.js';
import { createRouteRecord } from '../../src/engine/routing/route-record-store.js';
import { settleRoundAtDispatch } from '../../src/engine/routing/round-receipt.js';
import { emptyUnsettledReceipt, parseRoundId } from '../../src/engine/routing/route-types.js';

const child = parseChildId(1)!;
const roundId = parseRoundId('r1')!;
const routing = { cursor: { kind: 'active' }, config: { stacked_prs: { route_whole_feature_fixes: true } } } as const;
const budgets = [
  {
    gate: 'prd_audit' as const,
    lapCap: 2,
    growthCap: 4,
    growth: { authored: 4, added: 0, byGate: {}, remaining: 4 },
    authoredSource: 'plan' as const,
  },
];

describe('verified repair contention', () => {
  it('halts a settled route without replacing an unreadable spent verified-repair ledger', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verified-repair-contention-'));
    const git = makeGitRunner(root);
    try {
      await git(['init', '-q', '-b', 'main']);
      await git(['config', 'user.email', 'receipt@example.test']);
      await git(['config', 'user.name', 'Receipt']);
      await writeFile(join(root, 'base.txt'), 'base\n');
      await git(['add', 'base.txt']);
      await git(['commit', '-qm', 'base']);
      await createRouteRecord(root, 'demo', {
        roundId,
        sealedAuthored: 1,
        kind: 'audit',
        items: [{ findingId: 'finding', kind: 'audit', owner: child, host: child, reason: 'repair', fallback: [] }],
        allocation: { [child]: { remTaskIds: ['rem-prd-audit-T1'], blockBodies: ['### Task rem-prd-audit-T1\n'] } },
        receipt: { ...emptyUnsettledReceipt(), laps: { prd_audit: 1 }, growth: 1 },
      });
      await expect(
        settleRoundAtDispatch({
          projectRoot: root,
          slug: 'demo',
          roundId,
          dispatchingChild: child,
          budgets,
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

      await expect(
        settleRoundAtDispatch({
          projectRoot: root,
          slug: 'demo',
          roundId,
          dispatchingChild: child,
          budgets,
          routing,
          git,
        }),
      ).resolves.toMatchObject({ kind: 'halted', reason: expect.stringContaining('unreadable') });
      await expect(readFile(path, 'utf8')).resolves.toBe(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
