// Covers: task:2
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { Conductor, type StepRunner } from '../../src/engine/conductor.js';
import { makeFeatureRunnerDeps } from '../../src/engine/daemon-deps.js';
import type { FeatureWorktree } from '../../src/engine/daemon-runner.js';
import { KICKBACK_LEDGER_PATH } from '../../src/engine/kickback-ledger.js';
import { PRD_AUDIT_HISTORY_PATH } from '../../src/engine/prd-audit-history.js';
import {
  readReviewAdmission,
  reviewAdmissionRefFor,
  seedFirstUseReviewAdmission,
  writeReviewAdmission,
} from '../../src/engine/review-admission.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import type { ConductState } from '../../src/types/index.js';

const execFileAsync = promisify(execFile);
const slug = 'demo';
const branch = `feat/daemon-${slug}`;
const git = (cwd: string, args: string[]) => execFileAsync('git', args, { cwd });

type ConductorInternals = {
  initializeRunState(state: ConductState): Promise<boolean>;
  completePendingReviewAdmissionInitialization(state: ConductState): Promise<void>;
};

function dispatchWithState(worktree: FeatureWorktree, state: ConductState): Promise<boolean> {
  const runner: StepRunner = { run: async () => ({ success: true }) };
  const conductor = new Conductor({
    projectRoot: worktree.path,
    stateFilePath: join(worktree.path, '.pipeline', 'conduct-state.json'),
    stepRunner: runner,
    events: new ConductorEventEmitter(),
    featureSlug: slug,
    reviewAdmissionCreation: worktree.reviewAdmissionCreation,
  });
  return (conductor as unknown as ConductorInternals).initializeRunState(state);
}

async function durableState(worktree: FeatureWorktree): Promise<ConductState> {
  return JSON.parse(await readFile(join(worktree.path, '.pipeline', 'conduct-state.json'), 'utf8')) as ConductState;
}

function firstDispatch(worktree: FeatureWorktree): Promise<boolean> {
  const runner: StepRunner = { run: async () => ({ success: true }) };
  const conductor = new Conductor({
    projectRoot: worktree.path,
    stateFilePath: join(worktree.path, '.pipeline', 'conduct-state.json'),
    stepRunner: runner,
    events: new ConductorEventEmitter(),
    featureSlug: slug,
    reviewAdmissionCreation: worktree.reviewAdmissionCreation,
  });
  return (conductor as unknown as ConductorInternals).initializeRunState({ feature_desc: slug });
}

async function finishCreationTransaction(worktree: FeatureWorktree, state: ConductState): Promise<void> {
  const runner: StepRunner = { run: async () => ({ success: true }) };
  const conductor = new Conductor({
    projectRoot: worktree.path,
    stateFilePath: join(worktree.path, '.pipeline', 'conduct-state.json'),
    stepRunner: runner,
    events: new ConductorEventEmitter(),
    featureSlug: slug,
    reviewAdmissionCreation: worktree.reviewAdmissionCreation,
  });
  const internals = conductor as unknown as ConductorInternals;
  await internals.initializeRunState(state);
  await internals.completePendingReviewAdmissionInitialization(state);
}

describe('proven first-use review admission', () => {
  const roots: string[] = [];

  async function createRepository(withOrigin = false): Promise<{ root: string; origin?: string }> {
    const root = await mkdtemp(join(tmpdir(), 'review-admission-'));
    roots.push(root);
    await git(root, ['init', '--initial-branch=main']);
    await git(root, ['config', 'user.email', 'review-admission@example.test']);
    await git(root, ['config', 'user.name', 'Review Admission']);
    await mkdir(join(root, '.docs', 'plans'), { recursive: true });
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(join(root, '.docs', 'plans', `${slug}.md`), '# Demo plan\n');
    await writeFile(join(root, '.pipeline', 'conduct-state.json'), JSON.stringify({ feature_desc: slug }));
    await git(root, ['add', '.']);
    await git(root, ['commit', '-m', 'initial feature plan']);
    if (!withOrigin) return { root };

    const origin = await mkdtemp(join(tmpdir(), 'review-admission-origin-'));
    roots.push(origin);
    await git(origin, ['init', '--bare']);
    await git(root, ['remote', 'add', 'origin', origin]);
    await git(root, ['push', '-u', 'origin', 'main']);
    return { root, origin };
  }

  function featureDeps(root: string) {
    return makeFeatureRunnerDeps({
      projectRoot: root,
      worktreeBase: join(root, '.worktrees'),
      baseBranch: 'main',
      runConductorInWorktree: async () => {},
    });
  }

  async function writeSurvivingEvidence(worktree: string): Promise<Record<string, string>> {
    const bytes = {
      ledger: '{"version":1,"gate":"architecture_review_as_built"}\n',
      history: '{"version":1,"laps":[]}\n',
    };
    await writeFile(join(worktree, KICKBACK_LEDGER_PATH), bytes.ledger);
    await writeFile(join(worktree, PRD_AUDIT_HISTORY_PATH), bytes.history);
    return bytes;
  }

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it('creates a feature and, on its first dispatch, independently grants both gates empty prior context', async () => {
    const { root } = await createRepository();
    const worktree = await featureDeps(root).createWorktree(slug);

    expect(worktree.reviewAdmissionCreation).toBe('created');
    // A foreground worktree can inherit files before its first common
    // dispatch boundary.  Proven creation clears those bytes before the
    // empty-context grants are committed.
    await writeSurvivingEvidence(worktree.path);
    await finishCreationTransaction(worktree, await durableState(worktree));

    const stored = await readReviewAdmission(worktree.path, slug);
    if (stored.kind !== 'record') throw new Error(`expected authority at ${reviewAdmissionRefFor(slug)}`);
    expect(stored.record.entries.flat?.gates).toMatchObject({
      prd_audit: { generation: 1, expected: { history: { kind: 'absent' } } },
      architecture_review_as_built: { generation: 1, expected: { findings: { kind: 'absent' } } },
    });
    expect((await durableState(worktree)).review_admission_initialized).toBe(true);
    await expect(access(join(worktree.path, KICKBACK_LEDGER_PATH))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(join(worktree.path, PRD_AUDIT_HISTORY_PATH))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps proven creation durable across a failed first dispatch so a reused worktree still seeds before starting', async () => {
    const { root } = await createRepository();
    const worktree = await featureDeps(root).createWorktree(slug);
    expect(worktree.reviewAdmissionCreation).toBe('created');
    // The admission write fails between plan resolution and the run start.
    await writeFile(join(worktree.path, '.pipeline', 'broken-admission.json'), '{ not an admission record');
    const broken = (await git(worktree.path, ['hash-object', '-w', '.pipeline/broken-admission.json'])).stdout.trim();
    await git(worktree.path, ['update-ref', reviewAdmissionRefFor(slug), broken]);

    const brokenState = await durableState(worktree);
    await expect(dispatchWithState(worktree, brokenState)).resolves.toBe(true);
    await expect(finishCreationTransaction(worktree, brokenState)).rejects.toThrow(/review admission/);
    const afterFailure = await durableState(worktree);
    expect(afterFailure.run_started_at).toEqual(expect.any(Number));
    expect(afterFailure.review_admission_initialization_pending).toBe(true);

    // The daemon reuses the worktree: the lifecycle's ephemeral creation flag is gone.
    await git(worktree.path, ['update-ref', '-d', reviewAdmissionRefFor(slug)]);
    const reused: FeatureWorktree = { ...worktree, reviewAdmissionCreation: undefined };
    await finishCreationTransaction(reused, afterFailure);

    expect((await durableState(worktree)).run_started_at).toEqual(expect.any(Number));
    const stored = await readReviewAdmission(worktree.path, slug);
    expect(stored.kind === 'record' && Object.keys(stored.record.entries.flat!.gates).sort()).toEqual([
      'architecture_review_as_built',
      'prd_audit',
    ]);
  });

  it('consumes a stale creation marker without clearing evidence after first-use admission was already seeded', async () => {
    const { root } = await createRepository();
    const worktree = await featureDeps(root).createWorktree(slug);
    await finishCreationTransaction(worktree, await durableState(worktree));
    const evidence = await writeSurvivingEvidence(worktree.path);
    const resumed: ConductState = { ...(await durableState(worktree)), review_admission_initialization_pending: true };
    await writeFile(join(worktree.path, '.pipeline', 'conduct-state.json'), JSON.stringify(resumed));

    await finishCreationTransaction(worktree, resumed);

    const after = await durableState(worktree);
    expect(after.review_admission_initialization_pending).toBeUndefined();
    await expect(readFile(join(worktree.path, KICKBACK_LEDGER_PATH), 'utf8')).resolves.toBe(evidence.ledger);
    await expect(readFile(join(worktree.path, PRD_AUDIT_HISTORY_PATH), 'utf8')).resolves.toBe(evidence.history);
    await expect(readReviewAdmission(worktree.path, slug)).resolves.toMatchObject({ kind: 'record' });
  });

  it('refuses to treat a partially written admission record as proven first use', async () => {
    const { root } = await createRepository();
    await writeReviewAdmission(root, { kind: 'absent', slug }, { kind: 'flat' }, 'prd_audit', {
      generation: 1,
      planIdentity: 'plan',
      expected: { history: { kind: 'absent' } },
      attempt: { ordinal: 1, lineage: [] },
    });
    const partial = await readReviewAdmission(root, slug);

    await expect(
      seedFirstUseReviewAdmission(root, { slug, scope: { kind: 'flat' }, planIdentity: 'plan', provenCreated: true }),
    ).resolves.toBe('refused');
    await expect(readReviewAdmission(root, slug)).resolves.toEqual(partial);
  });

  it.each(['attached', 'reused', 'fetched'] as const)(
    'does not mint first-use authority or clear ledger/history bytes when an existing branch is %s',
    async (mode) => {
      const { root } = await createRepository(mode === 'fetched');
      const deps = featureDeps(root);
      let worktree: FeatureWorktree;

      if (mode === 'attached') {
        await git(root, ['branch', branch]);
        worktree = await deps.createWorktree(slug);
      } else if (mode === 'reused') {
        await git(root, ['branch', branch]);
        await deps.createWorktree(slug);
        worktree = await deps.createWorktree(slug);
      } else {
        await git(root, ['branch', branch]);
        await git(root, ['push', 'origin', `${branch}:${branch}`]);
        await git(root, ['fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
        await git(root, ['branch', '--delete', branch]);
        worktree = await deps.createWorktree(slug);
      }

      const evidence = await writeSurvivingEvidence(worktree.path);
      expect(worktree.reviewAdmissionCreation).toBeUndefined();
      await expect(firstDispatch(worktree)).resolves.toBe(true);

      await expect(readReviewAdmission(worktree.path, slug)).resolves.toEqual({ kind: 'absent' });
      await expect(readFile(join(worktree.path, KICKBACK_LEDGER_PATH), 'utf8')).resolves.toBe(evidence.ledger);
      await expect(readFile(join(worktree.path, PRD_AUDIT_HISTORY_PATH), 'utf8')).resolves.toBe(evidence.history);
    },
  );
});
