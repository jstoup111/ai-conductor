// Covers: task:7
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { detectReviewHistoryRestartCommand } from '../../src/cli.js';
import { HALT_MARKER } from '../../src/engine/halt-marker.js';
import {
  KICKBACK_LEDGER_PATH,
  bumpKickbackGateInLedger,
  recordPendingRepair,
  updateKickbackLedger,
} from '../../src/engine/kickback-ledger.js';
import { PRD_AUDIT_HISTORY_PATH, recordPrdAuditLap } from '../../src/engine/prd-audit-history.js';
import { PRD_AUDIT_PROJECTION_LIMITS } from '../../src/engine/prd-audit-projection.js';
import { dispatchReviewHistoryRestartCommand } from '../../src/engine/review-history-cli.js';
import {
  admitReviewDispatch,
  authorizeReviewHistoryRestart,
  type ReviewHistoryFault,
} from '../../src/engine/review-evidence.js';
import type { ReviewHistoryRestartDispatch } from '../../src/types/cli.js';
import { AdmissionRepositories, admissionGate, prdVerdict } from './review-admission-fixture.js';
import { passingPrdJudgment, reviewerRepository, reviewerRunner, succeeded } from './review-admission-steps.js';

const execFileAsync = promisify(execFile);
const repositories = new AdmissionRepositories();
afterEach(() => repositories.cleanup());

/** A halted prd_audit whose committed lap history was lost, under `<main>/.worktrees/demo`. */
async function haltedOnLostHistory(
  beforeLoss: (worktree: string) => Promise<unknown> = async () => {},
): Promise<{ main: string; worktree: string; fault: ReviewHistoryFault }> {
  const main = await mkdtemp(join(tmpdir(), 'review-history-cli-'));
  repositories.track(main);
  const worktree = join(main, '.worktrees', 'demo');
  await mkdir(worktree, { recursive: true });
  await execFileAsync('git', ['init', '-b', 'main', worktree]);
  await repositories.create({ root: worktree });
  await bumpKickbackGateInLedger(worktree, 'prd_audit', { treeHash: null, resolvedCount: 0, reason: 'lap 1' });
  await recordPrdAuditLap(worktree, prdVerdict('attempt-1'));
  await beforeLoss(worktree);
  await rm(join(worktree, PRD_AUDIT_HISTORY_PATH));
  const admission = await admitReviewDispatch(worktree, { gate: 'prd_audit' });
  if (admission.kind !== 'unavailable') throw new Error('fixture expected an unavailable-history fault');
  await writeFile(join(worktree, HALT_MARKER), `${admission.fault.recovery}\n`);
  return { main, worktree, fault: admission.fault };
}

/** Obtain the real runner-issued token for an authentic oversized PRD lap. */
async function haltedOnOversizedHistory(): Promise<{ worktree: string; fault: ReviewHistoryFault }> {
  const worktree = await reviewerRepository(repositories);
  const verdict = prdVerdict('attempt-1');
  await recordPrdAuditLap(worktree, {
    ...verdict,
    judgment: {
      ...verdict.judgment,
      criterionJudgments: verdict.judgment.criterionJudgments.map((judgment) => ({
        ...judgment,
        rationale: 'x'.repeat(PRD_AUDIT_PROJECTION_LIMITS.historyBytes + 1),
      })),
    },
  });
  const { runner } = reviewerRunner(worktree, 'prd_audit', succeeded(passingPrdJudgment));
  const result = await runner.run('prd_audit', { complexity_tier: 'M' }, { runId: 'over-limit' });
  const fault = result.prdAuditFault;
  if (fault?.kind !== 'review-history' || fault.reviewHistory.cause !== 'over-limit')
    throw new Error('fixture expected an over-limit history fault');
  await writeFile(join(worktree, HALT_MARKER), `${fault.reviewHistory.recovery}\n`);
  return { worktree, fault: fault.reviewHistory };
}

function restart(
  main: string,
  command: Partial<ReviewHistoryRestartDispatch> & Pick<ReviewHistoryRestartDispatch, 'fault'>,
  deps: { operator?: string | undefined; interactive?: boolean } = {},
) {
  const printed: string[] = [];
  const exit = dispatchReviewHistoryRestartCommand(
    {
      kind: 'review-history-restart',
      feature: 'demo',
      gate: 'prd_audit',
      rationale: 'lost checkout restored from branch; laps unrecoverable',
      ...command,
    },
    {
      cwd: main,
      resolveMainRoot: async () => main,
      isInteractive: () => deps.interactive ?? true,
      resolveOperator: () => ('operator' in deps ? deps.operator : 'operator@example.test'),
      print: (message) => printed.push(message),
    },
  );
  return { exit, printed };
}

async function unchanged(worktree: string, slug = 'demo') {
  const { stored } = await admissionGate(worktree, 'prd_audit', slug);
  return {
    blob: stored.blob,
    ledger: await readFile(join(worktree, KICKBACK_LEDGER_PATH), 'utf8').catch(() => undefined),
  };
}

describe('review-history restart authorization', () => {
  it('parses the operator command and keeps a missing rationale for explicit refusal', () => {
    const argv = ['node', 'ai-conductor', 'review-history', 'restart', '--feature', 'demo', '--gate', 'prd_audit'];
    expect(detectReviewHistoryRestartCommand([...argv, '--fault', 'rh-1', '--rationale', 'why'])).toEqual({
      kind: 'review-history-restart',
      feature: 'demo',
      gate: 'prd_audit',
      fault: 'rh-1',
      rationale: 'why',
    });
    expect(detectReviewHistoryRestartCommand([...argv, '--fault', 'rh-1'])).toMatchObject({ rationale: undefined });
    expect(
      detectReviewHistoryRestartCommand([...argv.slice(0, 6), '--gate', 'build_review', '--fault', 'x']),
    ).toBeNull();
  });

  it.each([
    [
      'an uncertain budget',
      async (worktree: string) => {
        const ledger = JSON.parse(await readFile(join(worktree, KICKBACK_LEDGER_PATH), 'utf8'));
        ledger.gates.prd_audit.count = 0;
        await writeFile(join(worktree, KICKBACK_LEDGER_PATH), JSON.stringify(ledger, null, 2));
      },
      `ledger (${KICKBACK_LEDGER_PATH})`,
    ],
    [
      'an open repair',
      (worktree: string) =>
        recordPendingRepair(worktree, {
          receiptId: 'receipt-7',
          charges: { prd_audit: { laps: 1, growth: 1 } },
          taskIds: ['7'],
        }),
      `pending repair receipt-7 (${KICKBACK_LEDGER_PATH}#pendingRepair)`,
    ],
    [
      'a route duty',
      (worktree: string) =>
        updateKickbackLedger(worktree, (ledger) => ({
          ledger: {
            ...ledger,
            pendingAsBuiltRemediationFindings: [
              {
                gate: 'architecture_review_as_built',
                finding: 'ARCH-9',
                class: 'REMEDIABLE',
                governingClause: 'adr decision 1',
                summary: 'open route',
                outcome: 'remediated',
              },
            ],
          },
          result: undefined,
        })),
      `pending as-built finding ARCH-9 (${KICKBACK_LEDGER_PATH}#pendingAsBuiltRemediationFindings)`,
    ],
  ])('refuses restart with %s, naming the blocking record and granting nothing', async (name, open, record) => {
    // Committed duties exist before the loss; an uncertain budget appears after it.
    const uncertain = name === 'an uncertain budget';
    const { main, worktree, fault } = await haltedOnLostHistory(uncertain ? undefined : open);
    if (uncertain) await open(worktree);
    const before = await unchanged(worktree);

    const { exit, printed } = restart(main, { fault: fault.fault });

    await expect(exit).resolves.toBe(1);
    expect(printed.join('\n')).toContain(`blocking: ${record}`);
    expect(await unchanged(worktree)).toEqual(before);
    expect((await admissionGate(worktree, 'prd_audit')).gate.authorization).toBeUndefined();
  });

  it('refuses unauthorized, non-interactive, reasonless, stale and replayed requests without a new authorization or review', async () => {
    const { main, worktree, fault } = await haltedOnLostHistory();
    const before = await unchanged(worktree);

    await expect(restart(main, { fault: fault.fault }, { operator: undefined }).exit).resolves.toBe(1);
    await expect(restart(main, { fault: fault.fault }, { interactive: false }).exit).resolves.toBe(2);
    await expect(restart(main, { fault: fault.fault, rationale: '   ' }).exit).resolves.toBe(2);
    await expect(restart(main, { fault: fault.fault, rationale: undefined }).exit).resolves.toBe(2);
    const stale = restart(main, { fault: 'rh-0000000000000000' });
    await expect(stale.exit).resolves.toBe(1);
    expect(stale.printed.join('\n')).toContain('stale');
    expect(await unchanged(worktree)).toEqual(before);
    // No review was started: the gate is still refused at dispatch.
    await expect(admitReviewDispatch(worktree, { gate: 'prd_audit' })).resolves.toMatchObject({
      kind: 'unavailable',
      fault: { fault: fault.fault },
    });

    await expect(restart(main, { fault: fault.fault }).exit).resolves.toBe(0);
    const authorized = await unchanged(worktree);
    const replay = restart(main, { fault: fault.fault, rationale: 'second attempt' });
    await expect(replay.exit).resolves.toBe(1);
    expect(replay.printed.join('\n')).toContain('already authorized');
    expect(await unchanged(worktree)).toEqual(authorized);
    expect((await admissionGate(worktree, 'prd_audit')).gate.authorization?.rationale).toBe(
      'lost checkout restored from branch; laps unrecoverable',
    );
  });

  it('binds over-limit recovery to the runner-issued fault token', async () => {
    const { worktree, fault } = await haltedOnOversizedHistory();
    const before = await unchanged(worktree, 'feature');

    await expect(
      authorizeReviewHistoryRestart(worktree, {
        slug: 'feature',
        gate: 'prd_audit',
        fault: 'rh-0000000000000000',
        actor: 'operator@example.test',
        rationale: 'oversized authenticated history',
      }),
    ).resolves.toMatchObject({ kind: 'refused', reason: expect.stringContaining('stale') });
    expect(await unchanged(worktree, 'feature')).toEqual(before);
    await expect(
      authorizeReviewHistoryRestart(worktree, {
        slug: 'feature',
        gate: 'prd_audit',
        fault: fault.fault,
        actor: 'operator@example.test',
        rationale: 'oversized authenticated history',
      }),
    ).resolves.toMatchObject({ kind: 'authorized' });
    const authorized = await admissionGate(worktree, 'prd_audit', 'feature');
    expect(authorized.gate.authorization?.fault).toBe(fault.fault);
    await expect(
      authorizeReviewHistoryRestart(worktree, {
        slug: 'feature',
        gate: 'prd_audit',
        fault: fault.fault,
        actor: 'operator@example.test',
        rationale: 'replay',
      }),
    ).resolves.toMatchObject({ kind: 'refused', reason: expect.stringContaining('already authorized') });
  });

  it('refuses a feature that is not halted', async () => {
    const { main, worktree, fault } = await haltedOnLostHistory();
    await rm(join(worktree, HALT_MARKER));
    await expect(restart(main, { fault: fault.fault }).exit).resolves.toBe(1);
    expect((await admissionGate(worktree, 'prd_audit')).gate.authorization).toBeUndefined();
  });

  it('durably records operator, reason, fault, gate, generation and verified restoration evidence in the local ref', async () => {
    const { main, worktree, fault } = await haltedOnLostHistory();
    const before = await admissionGate(worktree, 'prd_audit');
    const sibling = (await admissionGate(worktree, 'architecture_review_as_built')).gate;

    const { exit, printed } = restart(main, { fault: fault.fault });

    await expect(exit).resolves.toBe(0);
    expect(printed.join('\n')).toContain(`authorized a fresh prd_audit review at generation ${before.gate.generation}`);
    const after = await admissionGate(worktree, 'prd_audit');
    expect(after.gate.authorization).toEqual({
      actor: 'operator@example.test',
      rationale: 'lost checkout restored from branch; laps unrecoverable',
      fault: fault.fault,
      generation: before.gate.generation,
      restoration: { ledger: before.gate.expected.ledger, widening: { kind: 'absent' } },
    });
    expect(after.gate.expected).toEqual(before.gate.expected);
    expect((await admissionGate(worktree, 'architecture_review_as_built')).gate).toEqual(sibling);
  });
});
