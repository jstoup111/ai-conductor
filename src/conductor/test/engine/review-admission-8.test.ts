// Covers: task:8
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { ConductorEventEmitter } from '../../src/engine/conductor-event-emitter.js';
import { EventPersister } from '../../src/engine/event-persister.js';
import { currentGateReviewCoverageBinding } from '../../src/engine/gate-code-validity.js';
import { HALT_MARKER } from '../../src/engine/halt-marker.js';
import { bumpKickbackGateInLedger, readKickbackLedger } from '../../src/engine/kickback-ledger.js';
import { PRD_AUDIT_HISTORY_PATH, readPrdAuditHistory, recordPrdAuditLap } from '../../src/engine/prd-audit-history.js';
import { PRD_AUDIT_VERDICT_PATH, readPrdAuditVerdict } from '../../src/engine/prd-audit-verdict-store.js';
import { makeGitRunner } from '../../src/engine/rebase.js';
import { dispatchReviewHistoryRestartCommand } from '../../src/engine/review-history-cli.js';
import type { ReviewHistoryFault } from '../../src/engine/review-evidence.js';
import { AdmissionRepositories, admissionGate, prdVerdict } from './review-admission-fixture.js';
import { passingPrdJudgment, reviewerRepository, reviewerRunner, SLUG, succeeded } from './review-admission-steps.js';

const repositories = new AdmissionRepositories();
afterEach(() => repositories.cleanup());

const RATIONALE = 'history corrupted by a disk fault; enforcement restored from the branch';

/**
 * A feature with committed budgets and PRD laps plus a prior PASS verdict,
 * whose lap history is then corrupted and the prd_audit dispatch halted on it.
 */
async function blockedOnCorruptHistory() {
  const root = await reviewerRepository(repositories);
  await bumpKickbackGateInLedger(root, 'prd_audit', { treeHash: null, resolvedCount: 0, reason: 'lap 1' });
  await bumpKickbackGateInLedger(root, 'architecture_review_as_built', {
    treeHash: null,
    resolvedCount: 0,
    reason: 'as-built lap 1',
  });
  await recordPrdAuditLap(root, prdVerdict('judged-1'));
  const prior = reviewerRunner(root, 'prd_audit', succeeded(passingPrdJudgment));
  await expect(prior.runner.run('prd_audit', { complexity_tier: 'S' }, { runId: 'judged-2' })).resolves.toMatchObject({
    success: true,
  });
  await writeFile(join(root, PRD_AUDIT_HISTORY_PATH), '{ corrupted');
  const blocked = await reviewerRunner(root, 'prd_audit', succeeded(passingPrdJudgment)).runner.run(
    'prd_audit',
    { complexity_tier: 'S' },
    { runId: 'blocked' },
  );
  if (blocked.prdAuditFault?.kind !== 'review-history') throw new Error('fixture expected a review-history halt');
  await writeFile(join(root, HALT_MARKER), `${blocked.prdAuditFault.reason}\n`);
  return { root, fault: blocked.prdAuditFault.reviewHistory };
}

/** The operator CLI, run against `<main>/.worktrees/<slug>` naming the feature checkout. */
async function operatorRestart(root: string, fault: ReviewHistoryFault): Promise<number> {
  const main = await mkdtemp(join(tmpdir(), 'review-history-main-'));
  repositories.track(main);
  await mkdir(join(main, '.worktrees'));
  await symlink(root, join(main, '.worktrees', SLUG));
  return dispatchReviewHistoryRestartCommand(
    { kind: 'review-history-restart', feature: SLUG, gate: 'prd_audit', fault: fault.fault, rationale: RATIONALE },
    {
      cwd: main,
      resolveMainRoot: async () => main,
      isInteractive: () => true,
      resolveOperator: () => 'operator@example.test',
      print: () => {},
    },
  );
}

function prdLapsDelivered(prompt: string): unknown[] {
  const prefix = 'PRD-AUDIT EVIDENCE (engine-owned, versioned):\n';
  const start = prompt.indexOf(prefix) + prefix.length;
  const projection = JSON.parse(prompt.slice(start, prompt.indexOf('\n\nTerminal judgment shape', start)));
  return projection.history.kind === 'absent' ? [] : projection.history.laps;
}

async function persistedEvents(root: string): Promise<{ type: string; [key: string]: unknown }[]> {
  const raw = await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8').catch(() => '');
  return raw
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function resume(root: string, runId: string) {
  const events = new ConductorEventEmitter();
  const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), events);
  persister.start();
  try {
    const step = reviewerRunner(root, 'prd_audit', succeeded(passingPrdJudgment), events);
    const result = await step.runner.run('prd_audit', { complexity_tier: 'S' }, { runId });
    return { result, invoke: step.invoke };
  } finally {
    persister.stop();
  }
}

describe('authorized fresh review', () => {
  it('applies an operator restart once: attributed, fresh, obligations preserved and sibling gate untouched', async () => {
    const { root, fault } = await blockedOnCorruptHistory();
    const ledgerBefore = await readKickbackLedger(root);
    const sibling = (await admissionGate(root, 'architecture_review_as_built', SLUG)).gate;
    const blockedGate = (await admissionGate(root, 'prd_audit', SLUG)).gate;

    await expect(operatorRestart(root, fault)).resolves.toBe(0);
    const { result, invoke } = await resume(root, 'fresh-1');

    expect(result.success).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
    // No discarded judgment reaches the reviewer or survives as active history.
    expect(prdLapsDelivered(invoke.mock.calls[0]![0].prompt)).toEqual([]);
    const history = await readPrdAuditHistory(root);
    expect(history.kind === 'present' && history.value.laps.map((lap) => lap.attemptId)).toEqual(['fresh-1']);
    const verdict = await readPrdAuditVerdict(root);
    expect(verdict.kind === 'present' && verdict.value.attemptId).toBe('fresh-1');
    // The damaged bytes were rotated out of active input, not destroyed.
    const discarded = (await readdir(join(root, '.pipeline'))).filter((name) =>
      name.startsWith('prd-audit-history.discarded-'),
    );
    expect(discarded).toEqual([`prd-audit-history.discarded-g${blockedGate.generation}.json`]);
    await expect(readFile(join(root, '.pipeline', discarded[0]!), 'utf8')).resolves.toBe('{ corrupted');

    const restarted = (await admissionGate(root, 'prd_audit', SLUG)).gate;
    expect(restarted.authorization).toMatchObject({
      actor: 'operator@example.test',
      rationale: RATIONALE,
      fault: fault.fault,
      consumed: true,
    });
    expect(restarted.attempt.lineage).toEqual([{ generation: blockedGate.generation, reason: 'restart' }]);
    // Active obligations (budget counts) are retained in full; the sibling gate is untouched.
    expect((await readKickbackLedger(root)).gates).toEqual(ledgerBefore.gates);
    expect((await admissionGate(root, 'architecture_review_as_built', SLUG)).gate).toEqual(sibling);
  });

  it('names the gate and recovery generation in the event ledger and never consumes the restart twice', async () => {
    const { root, fault } = await blockedOnCorruptHistory();
    const blockedGate = (await admissionGate(root, 'prd_audit', SLUG)).gate;
    await expect(operatorRestart(root, fault)).resolves.toBe(0);

    await resume(root, 'fresh-1');
    const restartedEvents = (await persistedEvents(root)).filter((event) => event.type === 'review_history_restarted');
    expect(restartedEvents).toEqual([
      expect.objectContaining({
        type: 'review_history_restarted',
        feature: SLUG,
        gate: 'prd_audit',
        generation: blockedGate.generation + 1,
        actor: 'operator@example.test',
        rationale: RATIONALE,
        fault: fault.fault,
      }),
    ]);

    // A new process resumes the same feature.
    const second = await resume(root, 'fresh-2');
    expect(second.result.success).toBe(true);
    expect((await persistedEvents(root)).filter((event) => event.type === 'review_history_restarted')).toHaveLength(1);
    const gate = (await admissionGate(root, 'prd_audit', SLUG)).gate;
    expect(gate.attempt.lineage).toEqual([{ generation: blockedGate.generation, reason: 'restart' }]);
    expect(gate.authorization).toMatchObject({ consumed: true, rationale: RATIONALE });
    const history = await readPrdAuditHistory(root);
    expect(history.kind === 'present' && history.value.laps.map((lap) => lap.attemptId)).toEqual([
      'fresh-1',
      'fresh-2',
    ]);
  });

  it('accepts a later restart for a new fault after a consumed one, recording both in the recovery lineage', async () => {
    const { root, fault } = await blockedOnCorruptHistory();
    const firstBlocked = (await admissionGate(root, 'prd_audit', SLUG)).gate.generation;
    await expect(operatorRestart(root, fault)).resolves.toBe(0);
    await resume(root, 'fresh-1');

    await writeFile(join(root, PRD_AUDIT_HISTORY_PATH), '{ corrupted again');
    const blocked = await resume(root, 'blocked-again');
    if (blocked.result.prdAuditFault?.kind !== 'review-history') throw new Error('expected a second halt');
    const secondBlocked = (await admissionGate(root, 'prd_audit', SLUG)).gate.generation;
    expect(blocked.result.prdAuditFault.reviewHistory.fault).not.toBe(fault.fault);

    await expect(operatorRestart(root, blocked.result.prdAuditFault.reviewHistory)).resolves.toBe(0);
    await expect(resume(root, 'fresh-2')).resolves.toMatchObject({ result: { success: true } });

    expect((await admissionGate(root, 'prd_audit', SLUG)).gate.attempt.lineage).toEqual([
      { generation: firstBlocked, reason: 'restart' },
      { generation: secondBlocked, reason: 'restart' },
    ]);
  });

  it('consumes no stale permission and reuses no previous PASS once enforcement changes after authorization', async () => {
    const { root, fault } = await blockedOnCorruptHistory();
    const gitRunner = makeGitRunner(root);
    await expect(operatorRestart(root, fault)).resolves.toBe(0);
    const priorVerdict = await readFile(join(root, PRD_AUDIT_VERDICT_PATH), 'utf8');

    // An enforcement record moves after the operator authorized against it.
    await bumpKickbackGateInLedger(root, 'prd_audit', { treeHash: null, resolvedCount: 0, reason: 'lap 2' });

    for (const gate of ['prd_audit', 'architecture_review_as_built'] as const)
      await expect(currentGateReviewCoverageBinding(root, gate, gitRunner)).resolves.toBeNull();
    const { result, invoke } = await resume(root, 'stale');

    expect(invoke).not.toHaveBeenCalled();
    expect(result.prdAuditFault).toMatchObject({
      kind: 'review-history',
      reviewHistory: { gate: 'prd_audit', source: 'ledger', cause: 'changed' },
    });
    const gate = (await admissionGate(root, 'prd_audit', SLUG)).gate;
    expect(gate.authorization?.consumed).toBeUndefined();
    expect(gate.attempt.lineage).toEqual([]);
    await expect(readFile(join(root, PRD_AUDIT_HISTORY_PATH), 'utf8')).resolves.toBe('{ corrupted');
    await expect(readFile(join(root, PRD_AUDIT_VERDICT_PATH), 'utf8')).resolves.toBe(priorVerdict);
    expect((await persistedEvents(root)).some((event) => event.type === 'review_history_restarted')).toBe(false);
    expect((await admissionGate(root, 'architecture_review_as_built', SLUG)).gate.authorization).toBeUndefined();
  });
});
