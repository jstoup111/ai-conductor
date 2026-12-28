// Covers: task:5
import { afterEach, describe, expect, it } from 'vitest';

import { AS_BUILT_PROJECTION_LIMITS, buildAsBuiltProjection } from '../../src/engine/as-built-projection.js';
import { updateKickbackLedger, type PendingAsBuiltRemediationFinding } from '../../src/engine/kickback-ledger.js';
import { recordPrdAuditLap } from '../../src/engine/prd-audit-history.js';
import { PRD_AUDIT_PROJECTION_LIMITS } from '../../src/engine/prd-audit-projection.js';
import { buildPrdAuditProjection } from '../../src/engine/prd-audit-projection-runtime.js';
import { AdmissionRepositories, admissionGate, prdVerdict } from './review-admission-fixture.js';
import {
  approvedAsBuiltVerdict,
  passingPrdJudgment,
  reviewerRepository,
  reviewerRunner,
  SLUG,
  succeeded,
} from './review-admission-steps.js';

const repositories = new AdmissionRepositories();
afterEach(() => repositories.cleanup());

const finding = (id: string, summary = `routed finding ${id}`): PendingAsBuiltRemediationFinding => ({
  gate: 'architecture_review_as_built',
  finding: id,
  class: 'REMEDIABLE',
  governingClause: 'adr-plan-one decision 1',
  summary,
  outcome: 'remediated',
});

async function recordPendingFindings(root: string, findings: PendingAsBuiltRemediationFinding[]): Promise<void> {
  await updateKickbackLedger(root, (ledger) => ({
    ledger: { ...ledger, pendingAsBuiltRemediationFindings: findings },
    result: undefined,
  }));
}

function prdProjectionFrom(prompt: string): { history: { laps: { attemptId: string; ordinal: number }[] } } {
  const prefix = 'PRD-AUDIT EVIDENCE (engine-owned, versioned):\n';
  const start = prompt.indexOf(prefix) + prefix.length;
  return JSON.parse(prompt.slice(start, prompt.indexOf('\n\nTerminal judgment shape (engine-owned):', start)));
}

describe('bounded, verified reviewer context', () => {
  it('delivers every committed PRD lap to the prd_audit reviewer through the step runner', async () => {
    const root = await reviewerRepository(repositories);
    await recordPrdAuditLap(root, prdVerdict('attempt-1'));
    await recordPrdAuditLap(root, prdVerdict('attempt-2'));
    const { runner, invoke } = reviewerRunner(root, 'prd_audit', succeeded(passingPrdJudgment));

    await expect(runner.run('prd_audit', { complexity_tier: 'S' }, { runId: 'attempt-3' })).resolves.toMatchObject({
      success: true,
    });

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(
      prdProjectionFrom(invoke.mock.calls[0]![0].prompt).history.laps.map((lap) => [lap.attemptId, lap.ordinal]),
    ).toEqual([
      ['attempt-1', 1],
      ['attempt-2', 2],
    ]);
    // The reviewer's own lap is committed by its verified write.
    expect((await admissionGate(root, 'prd_audit', SLUG)).gate.generation).toBe(4);
  });

  it('delivers every committed routed finding to the as-built reviewer through the step runner', async () => {
    const root = await reviewerRepository(repositories);
    await recordPendingFindings(root, [finding('ARCH-1'), finding('ARCH-2')]);
    const { runner, invoke } = reviewerRunner(root, 'architecture_review_as_built', succeeded(approvedAsBuiltVerdict));

    await runner.run('architecture_review_as_built', { complexity_tier: 'M' }, { runId: 'as-built-1' });

    expect(invoke).toHaveBeenCalledTimes(1);
    const prompt = invoke.mock.calls[0]![0].prompt;
    expect(prompt).toContain('routed finding ARCH-1');
    expect(prompt).toContain('routed finding ARCH-2');
  });

  it('admits prior PRD history at exactly its limit and reports actual and maximum one byte over, untrimmed', async () => {
    const root = await reviewerRepository(repositories);
    await recordPrdAuditLap(root, prdVerdict('attempt-1'));
    const unbounded = await buildPrdAuditProjection(root, SLUG, { historyBytes: 1 << 30, totalBytes: 1 << 30 });
    if (!unbounded.ok) throw new Error(`fixture projection failed: ${unbounded.fault.dimension}`);
    const exact = Buffer.byteLength(JSON.stringify(unbounded.projection.history), 'utf8');

    await expect(
      buildPrdAuditProjection(root, SLUG, { historyBytes: exact, totalBytes: 1 << 30 }),
    ).resolves.toMatchObject({ ok: true, projection: { history: unbounded.projection.history } });
    await expect(
      buildPrdAuditProjection(root, SLUG, { historyBytes: exact - 1, totalBytes: 1 << 30 }),
    ).resolves.toEqual({ ok: false, fault: { dimension: 'history', actual: exact, limit: exact - 1 } });
  });

  it('admits prior as-built findings at exactly the shared limit and reports actual and maximum one byte over', async () => {
    const root = await reviewerRepository(repositories);
    await recordPendingFindings(root, [finding('ARCH-1'), finding('ARCH-2')]);
    const exact = Buffer.byteLength(
      JSON.stringify(
        [finding('ARCH-1'), finding('ARCH-2')].map(({ finding: id, class: c, governingClause, summary }) => ({
          finding: id,
          class: c,
          governingClause,
          summary,
        })),
      ),
      'utf8',
    );

    expect(AS_BUILT_PROJECTION_LIMITS.priorFindingsBytes).toBe(PRD_AUDIT_PROJECTION_LIMITS.historyBytes);
    const atLimit = await buildAsBuiltProjection(root, { priorFindingsBytes: exact });
    expect(atLimit.ok && atLimit.projection.priorFindings.map((entry) => entry.finding)).toEqual(['ARCH-1', 'ARCH-2']);
    await expect(buildAsBuiltProjection(root, { priorFindingsBytes: exact - 1 })).resolves.toEqual({
      ok: false,
      fault: { dimension: 'prior-findings', actual: exact, limit: exact - 1 },
    });
  });

  it.each(['prd_audit', 'architecture_review_as_built'] as const)(
    'refuses %s over-limit prior context at dispatch with actual and maximum sizes and no provider call',
    async (gate) => {
      const root = await reviewerRepository(repositories);
      const oversized = 'x'.repeat(PRD_AUDIT_PROJECTION_LIMITS.historyBytes + 1);
      if (gate === 'prd_audit') {
        const verdict = prdVerdict('attempt-1');
        await recordPrdAuditLap(root, {
          ...verdict,
          judgment: {
            ...verdict.judgment,
            criterionJudgments: verdict.judgment.criterionJudgments.map((judgment) => ({
              ...judgment,
              rationale: oversized,
            })),
          },
        });
      } else {
        await recordPendingFindings(root, [finding('ARCH-1', oversized)]);
      }
      const { runner, invoke } = reviewerRunner(root, gate, succeeded({}));

      const result = await runner.run(gate, { complexity_tier: 'M' }, { runId: 'over-limit' });

      const fault = gate === 'prd_audit' ? result.prdAuditFault : result.asBuiltFault;
      expect(invoke).not.toHaveBeenCalled();
      expect(result.success).toBe(false);
      expect(fault).toMatchObject({
        kind: 'review-history',
        reviewHistory: {
          gate,
          source: gate === 'prd_audit' ? 'history' : 'findings',
          cause: 'over-limit',
          limit: PRD_AUDIT_PROJECTION_LIMITS.historyBytes,
        },
      });
      const actual = fault?.kind === 'review-history' ? fault.reviewHistory.actual : undefined;
      expect(actual).toBeGreaterThan(PRD_AUDIT_PROJECTION_LIMITS.historyBytes);
      expect(fault?.reason).toContain(`(actual ${actual}, limit ${PRD_AUDIT_PROJECTION_LIMITS.historyBytes})`);
    },
  );
});
