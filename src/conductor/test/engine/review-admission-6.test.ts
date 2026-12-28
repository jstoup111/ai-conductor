// Covers: task:6
import { execFileSync } from 'node:child_process';
import { access, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { AS_BUILT_VERDICT_PATH } from '../../src/engine/as-built-verdict-store.js';
import { ConductorEventEmitter } from '../../src/engine/conductor-event-emitter.js';
import { EventPersister } from '../../src/engine/event-persister.js';
import { currentGateReviewCoverageBinding } from '../../src/engine/gate-code-validity.js';
import { HALT_CLASS_MARKER, HALT_MARKER } from '../../src/engine/halt-marker.js';
import {
  KICKBACK_LEDGER_PATH,
  readKickbackLedger,
  recordPendingRepair,
  updateKickbackLedger,
} from '../../src/engine/kickback-ledger.js';
import { PRD_AUDIT_HISTORY_PATH, recordPrdAuditLap } from '../../src/engine/prd-audit-history.js';
import { PRD_AUDIT_VERDICT_PATH } from '../../src/engine/prd-audit-verdict-store.js';
import { makeGitRunner } from '../../src/engine/rebase.js';
import { reviewAdmissionRefFor, verifyReviewAdmissionInputs } from '../../src/engine/review-admission.js';
import {
  admitReviewDispatch,
  guardReviewEvidenceWrite,
  reviewHistoryReusable,
  type ReviewHistoryFault,
} from '../../src/engine/review-evidence.js';
import { writeState } from '../../src/engine/state.js';
import type { ConductState } from '../../src/types/index.js';
import { Conductor } from '../test-conductor.js';
import { AdmissionRepositories, admissionGate, git, prdVerdict } from './review-admission-fixture.js';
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

type Gate = 'prd_audit' | 'architecture_review_as_built';
const CONTEXT: Record<Gate, { source: string; path: string }> = {
  prd_audit: { source: 'history', path: PRD_AUDIT_HISTORY_PATH },
  architecture_review_as_built: { source: 'findings', path: KICKBACK_LEDGER_PATH },
};

/** Commit prior reviewer context for the gate through its production writer. */
async function commitPriorContext(root: string, gate: Gate): Promise<void> {
  if (gate === 'prd_audit') await recordPrdAuditLap(root, prdVerdict('attempt-1'));
  else
    await updateKickbackLedger(root, (ledger) => ({
      ledger: {
        ...ledger,
        pendingAsBuiltRemediationFindings: [
          {
            gate: 'architecture_review_as_built',
            finding: 'ARCH-1',
            class: 'REMEDIABLE',
            governingClause: 'adr-plan-one decision 1',
            summary: 'open route',
            outcome: 'remediated',
          },
        ],
      },
      result: undefined,
    }));
}

async function snapshot(root: string): Promise<Record<string, string | undefined>> {
  const read = (path: string) => readFile(join(root, path), 'utf8').catch(() => undefined);
  const ref = await git(root, 'rev-parse', '-q', '--verify', reviewAdmissionRefFor(SLUG)).then(
    (result) => result.stdout.trim(),
    () => undefined,
  );
  return {
    history: await read(PRD_AUDIT_HISTORY_PATH),
    ledger: await read(KICKBACK_LEDGER_PATH),
    prdVerdict: await read(PRD_AUDIT_VERDICT_PATH),
    asBuiltVerdict: await read(AS_BUILT_VERDICT_PATH),
    ref,
  };
}

const damage = {
  'missing required history': async (root: string, gate: Gate) => rm(join(root, CONTEXT[gate].path)),
  'corrupt history': async (root: string, gate: Gate) => writeFile(join(root, CONTEXT[gate].path), '{ not json'),
  // The ref resolves, but to authority bound to a different feature.
  'ambiguously bound authority': async (root: string) => {
    const blob = execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], {
      input: JSON.stringify({ version: 1, slug: 'another-feature', entries: {} }),
    })
      .toString()
      .trim();
    await git(root, 'update-ref', reviewAdmissionRefFor(SLUG), blob);
  },
} as const;

const EXPECTED: Record<keyof typeof damage, (gate: Gate) => { source: string; cause: string }> = {
  'missing required history': (gate) => ({ source: CONTEXT[gate].source, cause: 'missing' }),
  'corrupt history': (gate) =>
    gate === 'prd_audit' ? { source: 'history', cause: 'unreadable' } : { source: 'findings', cause: 'unreadable' },
  'ambiguously bound authority': () => ({ source: 'review-admission', cause: 'unreadable' }),
};

describe('fail-closed reviewer admission', () => {
  it.each(['prd_audit', 'architecture_review_as_built'] as const)(
    '%s: a missing authority ref refuses dispatch, cached reuse, and strict evidence writes',
    async (gate) => {
      const root = await repositories.create();
      const evidence = await snapshot(root);
      await git(root, 'update-ref', '-d', reviewAdmissionRefFor(SLUG));

      await expect(admitReviewDispatch(root, { gate, slug: SLUG })).resolves.toMatchObject({
        kind: 'unavailable',
        fault: { source: 'review-admission', cause: 'missing' },
      });
      await expect(reviewHistoryReusable(root, SLUG, gate)).resolves.toBe(false);
      await expect(
        guardReviewEvidenceWrite(root, async () => undefined, { strictGate: gate, slug: SLUG }),
      ).rejects.toMatchObject({
        name: 'ReviewEvidenceContinuityError',
      });
      const after = await snapshot(root);
      expect({ ...after, ref: evidence.ref }).toEqual(evidence);
    },
  );

  for (const gate of ['prd_audit', 'architecture_review_as_built'] as const) {
    for (const scenario of Object.keys(damage) as (keyof typeof damage)[]) {
      it(`${gate}: ${scenario} reports gate, source, cause and recovery with zero provider calls and intact evidence`, async () => {
        const root = await reviewerRepository(repositories);
        await commitPriorContext(root, gate);
        await damage[scenario](root, gate);
        const before = await snapshot(root);
        const { runner, invoke } = reviewerRunner(
          root,
          gate,
          succeeded(gate === 'prd_audit' ? passingPrdJudgment : approvedAsBuiltVerdict),
        );

        const result = await runner.run(gate, { complexity_tier: 'M' }, { runId: 'attempt-2' });

        expect(invoke).not.toHaveBeenCalled();
        expect(result.success).toBe(false);
        const fault = gate === 'prd_audit' ? result.prdAuditFault : result.asBuiltFault;
        expect(fault).toMatchObject({ kind: 'review-history', reviewHistory: { gate, ...EXPECTED[scenario](gate) } });
        const recovery = fault?.kind === 'review-history' ? fault.reviewHistory.recovery : '';
        expect(recovery).toMatch(/restore /);
        expect(fault?.reason).toContain(`review history unavailable for ${gate}`);
        expect(await snapshot(root)).toEqual(before);
      });
    }
  }

  it('never treats an unobserved source as a confirmed absence', async () => {
    const root = await repositories.create();
    const { stored } = await admissionGate(root, 'prd_audit');
    // The seeded first-use grant expects absence; only an observed absence satisfies it.
    expect(verifyReviewAdmissionInputs(stored, { kind: 'flat' }, 'prd_audit', {})).toEqual({
      kind: 'unavailable',
      source: 'history',
      cause: 'missing',
    });
    expect(
      verifyReviewAdmissionInputs(stored, { kind: 'flat' }, 'prd_audit', {
        history: { kind: 'absent' },
        widening: { kind: 'absent' },
        ledger: { kind: 'unreadable' },
      }),
    ).toEqual({ kind: 'unavailable', source: 'ledger', cause: 'unreadable' });
  });

  it('refuses cached reuse of a settled verdict once its committed history is lost', async () => {
    const root = await reviewerRepository(repositories);
    const { runner } = reviewerRunner(root, 'prd_audit', succeeded(passingPrdJudgment));
    await expect(runner.run('prd_audit', { complexity_tier: 'S' }, { runId: 'attempt-1' })).resolves.toMatchObject({
      success: true,
    });
    const gitRunner = makeGitRunner(root);
    await expect(currentGateReviewCoverageBinding(root, 'prd_audit', gitRunner)).resolves.not.toBeNull();

    await rm(join(root, PRD_AUDIT_HISTORY_PATH));

    await expect(currentGateReviewCoverageBinding(root, 'prd_audit', gitRunner)).resolves.toBeNull();
  });

  it.each(['prd_audit', 'architecture_review_as_built'] as const)(
    '%s: a success returned after evidence was lost during review cannot settle the gate or resolve pending repairs',
    async (gate) => {
      const root = await reviewerRepository(repositories);
      await commitPriorContext(root, gate);
      await recordPendingRepair(root, {
        receiptId: 'receipt-1',
        charges: { [gate]: { laps: 1, growth: 1 } },
        taskIds: ['2'],
      });
      const { runner, invoke } = reviewerRunner(root, gate, async () => {
        await rm(join(root, CONTEXT[gate].path));
        return succeeded(gate === 'prd_audit' ? passingPrdJudgment : approvedAsBuiltVerdict);
      });

      const result = await runner.run(gate, { complexity_tier: 'M' }, { runId: 'attempt-2' });

      expect(invoke).toHaveBeenCalledTimes(1);
      expect(result.success).toBe(false);
      expect(gate === 'prd_audit' ? result.prdAuditFault : result.asBuiltFault).toMatchObject({
        kind: 'review-history',
        reviewHistory: { gate, cause: 'missing' },
      });
      await expect(
        access(join(root, gate === 'prd_audit' ? PRD_AUDIT_VERDICT_PATH : AS_BUILT_VERDICT_PATH)),
      ).rejects.toMatchObject({ code: 'ENOENT' });
      if (gate === 'prd_audit') {
        await expect(access(join(root, PRD_AUDIT_HISTORY_PATH))).rejects.toMatchObject({ code: 'ENOENT' });
        expect((await readKickbackLedger(root)).pendingRepair?.receiptId).toBe('receipt-1');
      }
    },
  );

  it('persists a review_history_unavailable event naming the same gate, source and cause as the needs-human halt', async () => {
    const root = await reviewerRepository(repositories);
    await commitPriorContext(root, 'prd_audit');
    await rm(join(root, PRD_AUDIT_HISTORY_PATH));
    const statePath = join(root, '.pipeline', 'conduct-state.json');
    const state = { feature_desc: SLUG, complexity_tier: 'M', prd_audit: 'pending' } as ConductState;
    await writeState(statePath, state);
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), events);
    persister.start();
    const { runner, invoke } = reviewerRunner(root, 'prd_audit', succeeded(passingPrdJudgment), events);
    const conductor = new Conductor({
      projectRoot: root,
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      featureSlug: SLUG,
    });

    try {
      // The dispatch result's structured refusal is what both the serial and
      // validation-group halt sites hand to the conductor.
      const result = await runner.run('prd_audit', state, { runId: 'attempt-2' });
      if (result.prdAuditFault?.kind !== 'review-history') throw new Error('expected a review-history refusal');
      const internals = conductor as unknown as {
        persistedStateSnapshot: ConductState;
        haltReviewHistoryUnavailable(state: ConductState, fault: ReviewHistoryFault): Promise<void>;
      };
      // run() establishes this baseline when it loads durable state.
      internals.persistedStateSnapshot = { ...state };
      await internals.haltReviewHistoryUnavailable(state, result.prdAuditFault.reviewHistory);
    } finally {
      persister.stop();
    }

    expect(invoke).not.toHaveBeenCalled();
    const persisted = (await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(
        (line) => JSON.parse(line) as { type: string; gate?: string; source?: string; cause?: string; fault?: string },
      );
    const unavailable = persisted.filter((event) => event.type === 'review_history_unavailable');
    expect(unavailable).toHaveLength(1);
    expect(unavailable[0]).toMatchObject({ gate: 'prd_audit', source: 'history', cause: 'missing' });
    expect(persisted.some((event) => event.type === 'loop_halt')).toBe(true);
    const halt = await readFile(join(root, HALT_MARKER), 'utf8');
    expect(halt).toContain('review history unavailable for prd_audit: source history');
    expect(halt).toContain('is missing');
    expect(halt).toContain(unavailable[0]!.fault!);
    expect((await readFile(join(root, HALT_CLASS_MARKER), 'utf8')).trim()).toBe('needs-human');
  });
});
