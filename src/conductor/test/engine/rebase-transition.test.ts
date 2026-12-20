// Covers: task:4, task:6, task:7, task:17, task:21, task:rem-prd-audit-rem-prd-audit-12
import { describe, expect, it, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ConductState, StepDefinition, StepName } from '../../src/types/index.js';
import { createFilesystemConductStateStore } from '../../src/engine/filesystem-conduct-state-store.js';
import {
  readVerdict,
  validRebaseOperationRecord,
  writeVerdict,
  type RebasePreservedCandidate,
} from '../../src/engine/gate-verdicts.js';
import { applyRebaseTransition, completeInterruptedRebaseOperation } from '../../src/engine/rebase-transition.js';
import { readKickbackLedger } from '../../src/engine/kickback-ledger.js';
import { classifyRebaseOperation, rebaseOperationPublicationBlocker } from '../../src/engine/gate-code-validity.js';
import { earliestUnsatisfiedGateIndex } from '../../src/engine/selector.js';
import { readAllVerdicts } from '../../src/engine/gate-verdicts.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { rebaseRecoveryInvalidationSteps } from '../../src/engine/gate-invalidation.js';

function preservedCandidate(gate: 'build_review' | 'prd_audit' | 'test_suite', checkedAt = 2) {
  const original = { satisfied: true, checkedAt, reason: 'approved' };
  // The production caller uses this same JSON digest to bind the candidate to
  // the original verdict captured before transition writes begin.
  const originalVerdictDigest = `sha256:${createHash('sha256').update(JSON.stringify(original)).digest('hex')}`;
  return {
    gate,
    original: {
      artifactDigest: originalVerdictDigest,
      attemptId: `${checkedAt}`,
      runId: `${checkedAt}`,
      codeStamp: 'a',
    },
    originalVerdictDigest,
    relevantInputIdentities: [],
  };
}

async function writeApplyingOperation(
  dir: string,
  operation: {
    id: string;
    preserved: readonly ('build_review' | 'prd_audit' | 'test_suite')[];
    invalidated: readonly ('build_review' | 'prd_audit' | 'test_suite')[];
    evidence?: readonly RebasePreservedCandidate[];
    replay?: { preRebaseHead: string; mergeBase: string; target: string; completedHead: string; expectedTree: string };
  },
) {
  await writeVerdict(dir, 'rebase', {
    satisfied: true,
    checkedAt: 1,
    rebaseOperation: {
      id: operation.id,
      status: 'applying',
      transition: { preserved: operation.preserved, invalidated: operation.invalidated, reverified: [] },
      replay: operation.replay ?? {
        preRebaseHead: 'a',
        mergeBase: 'b',
        target: 'c',
        completedHead: 'd',
        expectedTree: 'e',
      },
      ...(operation.evidence === undefined ? {} : { preservationEvidence: operation.evidence }),
    },
  });
}

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

function selectorSteps(names: readonly StepName[]): StepDefinition[] {
  return names.map((name) => ({ name })) as unknown as StepDefinition[];
}

describe('applyRebaseTransition', () => {
  // Covers: task:4
  it('persists every preservation candidate in the applying descriptor before the state batch and retains it after apply', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ test_suite: 'done' }));
    await writeVerdict(dir, 'test_suite', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    await writeVerdict(dir, 'build_review', { satisfied: true, checkedAt: 2, reason: 'approved' });
    await writeVerdict(dir, 'prd_audit', { satisfied: true, checkedAt: 3, reason: 'approved' });

    const candidates = [preservedCandidate('build_review', 2), preservedCandidate('prd_audit', 3)];
    const stateStore = createFilesystemConductStateStore(statePath);
    const applyBatch = stateStore.applyBatch.bind(stateStore);
    let applyingEvidence: unknown;
    stateStore.applyBatch = async (batch) => {
      applyingEvidence = (await readVerdict(dir, 'rebase'))?.rebaseOperation?.preservationEvidence;
      return applyBatch(batch);
    };

    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateStore,
      operationId: 'preservation-evidence-operation',
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['test_suite'],
      preserved: ['build_review', 'prd_audit'],
      preservedCandidates: candidates,
    });

    expect(result.stateResult).toBe('applied');
    expect(applyingEvidence).toEqual(candidates);
    const applied = (await readVerdict(dir, 'rebase'))?.rebaseOperation;
    expect(applied?.preservationEvidence).toEqual(candidates);
    expect(validRebaseOperationRecord(applied)).toBe(true);
  });

  it('uses one expected-value batch and leaves skipped gates alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(
      join(dir, '.pipeline/conduct-state.json'),
      JSON.stringify({ build_review: 'done', manual_test: 'skipped', acceptance_specs: 'done' }),
    );
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    await writeVerdict(dir, 'prd_audit', { satisfied: true, checkedAt: 2, reason: 'approved' });
    const startedAt = Date.now();
    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(join(dir, '.pipeline/conduct-state.json')),
      operationId: 'operation-1',
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      // The rebase verdict writer removes skipped gates before the shared
      // transition receives its durable operation set.
      invalidated: ['build_review'],
      preserved: ['prd_audit'],
      preservedCandidates: [preservedCandidate('prd_audit')],
    });
    expect(result.stateResult).toBe('applied');
    expect(
      JSON.parse(await (await import('node:fs/promises')).readFile(join(dir, '.pipeline/conduct-state.json'), 'utf8')),
    ).toMatchObject({ build_review: 'pending', manual_test: 'skipped', acceptance_specs: 'done' });
    const appliedOperation = (await readVerdict(dir, 'rebase'))?.rebaseOperation;
    expect(appliedOperation).toMatchObject({ id: 'operation-1', status: 'applied' });
    expect(appliedOperation?.appliedAt).toSatisfy((value) => Number.isFinite(value) && value >= startedAt);
    expect(validRebaseOperationRecord(appliedOperation)).toBe(true);
    expect((await readVerdict(dir, 'prd_audit'))?.preservation).toMatchObject({
      gate: 'prd_audit',
      operationId: 'operation-1',
      original: {
        attemptId: '2',
        runId: '2',
        codeStamp: 'a',
      },
      replay: { expectedTree: 'e' },
    });
  });

  // Covers: task:4
  it('recognizes the same replay operation on a restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(join(dir, '.pipeline/conduct-state.json'), JSON.stringify({ build_review: 'done' }));
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    const input = {
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(join(dir, '.pipeline/conduct-state.json')),
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['build_review'] as const,
      preserved: [] as const,
      preservedCandidates: [] as const,
    };
    expect((await applyRebaseTransition(input)).stateResult).toBe('applied');
    const operation = (await readVerdict(dir, 'rebase'))?.rebaseOperation;
    expect(operation?.preservationEvidence).toEqual([]);
    expect(validRebaseOperationRecord(operation)).toBe(true);
    expect((await applyRebaseTransition(input)).stateResult).toBe('already-applied');
  });

  it('credits an applied build-review invalidation once per operation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(join(dir, '.pipeline/conduct-state.json'), JSON.stringify({ build_review: 'done' }));
    await writeFile(
      join(dir, '.pipeline/kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: {
          build_review: {
            count: 1,
            cumulative: 2,
            laps: 3,
            treeHash: null,
            lastReason: '',
            priorVerdict: true,
            resolvedBefore: 0,
          },
        },
      }),
    );
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    const input = {
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(join(dir, '.pipeline/conduct-state.json')),
      operationId: 'credited-operation',
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['build_review'] as const,
      preserved: [] as const,
      preservedCandidates: [] as const,
    };
    expect((await applyRebaseTransition(input)).convergenceCredit).toEqual({ gate: 'build_review' });
    // A receipted operation performs no second refund, so it claims none.
    const repeated = await applyRebaseTransition(input);
    expect(repeated.stateResult).toBe('already-applied');
    expect(repeated).not.toHaveProperty('convergenceCredit');
    const ledger = await readKickbackLedger(dir);
    expect(ledger.gates.build_review?.cumulative).toBe(0);
    expect(ledger.convergenceCreditReceipts).toEqual({ 'credited-operation': { gate: 'build_review' } });
  });

  it('records a feature-repair cause without crediting convergence laps', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(join(dir, '.pipeline/conduct-state.json'), JSON.stringify({ build_review: 'done' }));
    await writeFile(
      join(dir, '.pipeline/kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: {
          build_review: {
            count: 1,
            cumulative: 2,
            laps: 3,
            treeHash: null,
            lastReason: '',
            priorVerdict: true,
            resolvedBefore: 0,
          },
        },
      }),
    );
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });

    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(join(dir, '.pipeline/conduct-state.json')),
      operationId: 'repair-operation',
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['build_review'],
      preserved: [],
      preservedCandidates: [],
      cause: 'feature-repair',
    });

    expect(result.convergenceCredit).toBeUndefined();
    expect((await readVerdict(dir, 'rebase'))?.rebaseOperation).toMatchObject({ cause: 'feature-repair' });
    expect((await readKickbackLedger(dir)).gates.build_review?.cumulative).toBe(2);
  });

  it('refuses to apply an operation that names a preserved gate without its bound candidate', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(join(dir, '.pipeline/conduct-state.json'), JSON.stringify({ build_review: 'done' }));

    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(join(dir, '.pipeline/conduct-state.json')),
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: [],
      preserved: ['build_review'],
      preservedCandidates: [],
    });

    expect(result.stateResult).toBe('refused');
    expect(await readVerdict(dir, 'rebase')).toBeNull();
  });

  it('uses the caller-owned state path instead of assuming the pipeline default', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const stateFilePath = join(dir, 'conduct-state.json');
    await writeFile(stateFilePath, JSON.stringify({ build_review: 'done' }));
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });

    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateFilePath,
      stateStore: createFilesystemConductStateStore(stateFilePath),
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['build_review'],
      preserved: [],
      preservedCandidates: [],
    });

    expect(result.stateResult).toBe('applied');
  });

  it('applies a rebase invalidation through the active child state and verdict paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const stateFilePath = join(dir, '.pipeline/children/2/conduct-state.json');
    await mkdir(join(dir, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(stateFilePath, JSON.stringify({ build_review: 'done' }));
    await writeVerdict(
      dir,
      'build_review',
      {
        satisfied: false,
        checkedAt: 1,
        kickback: { from: 'rebase', evidence: 'changed replay' },
      },
      parseChildId(2)!,
    );

    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateFilePath,
      stateStore: createFilesystemConductStateStore(stateFilePath),
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['build_review'],
      preserved: [],
      preservedCandidates: [],
      child: parseChildId(2)!,
    });

    expect(result.stateResult).toBe('applied');
    expect(await readVerdict(dir, 'build_review', parseChildId(2)!)).toMatchObject({
      satisfied: false,
      kickback: { from: 'rebase' },
    });
    expect(await readVerdict(dir, 'build_review')).toBeNull();
    expect(JSON.parse(await (await import('node:fs/promises')).readFile(stateFilePath, 'utf8'))).toMatchObject({
      build_review: 'pending',
    });
  });

  // Covers: task:17
  it('does not attach an older replay preservation record to a newer ordinary verdict', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(join(dir, '.pipeline/conduct-state.json'), JSON.stringify({ build_review: 'done' }));
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    await writeVerdict(dir, 'prd_audit', { satisfied: true, checkedAt: 1, reason: 'original judgement' });

    const stateStore = createFilesystemConductStateStore(join(dir, '.pipeline/conduct-state.json'));
    const originalApplyBatch = stateStore.applyBatch.bind(stateStore);
    stateStore.applyBatch = async (batch) => {
      await writeVerdict(dir, 'prd_audit', { satisfied: true, checkedAt: 2, reason: 'newer ordinary judgement' });
      return originalApplyBatch(batch);
    };

    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateStore,
      operationId: 'operation-2',
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['build_review'],
      preserved: ['prd_audit'],
      preservedCandidates: [preservedCandidate('prd_audit', 1)],
    });

    // The original verdict was replaced while the transition was applying,
    // so the declared preservation effect cannot be made durable.  Refusal
    // leaves that newer ordinary judgement authoritative.
    expect(result.stateResult).toBe('refused');
    expect(await readVerdict(dir, 'prd_audit')).toEqual({
      satisfied: true,
      checkedAt: 2,
      reason: 'newer ordinary judgement',
    });
  });

  // Covers: task:17
  it('keeps publication blocked when the rebase state evidence write fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ build_review: 'done' }));
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    const stateStore = createFilesystemConductStateStore(statePath);
    stateStore.applyBatch = async () => ({ kind: 'persistence', message: 'injected evidence write failure' });

    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateStore,
      operationId: 'write-failure-publication-fence',
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['build_review'],
      preserved: [],
      preservedCandidates: [],
    });

    expect(result.stateResult).toBe('refused');
    expect((await readVerdict(dir, 'rebase'))?.rebaseOperation).toMatchObject({
      id: 'write-failure-publication-fence',
      status: 'applying',
    });
    await expect(rebaseOperationPublicationBlocker(dir)).resolves.toContain('still applying');
  });

  it('applies when an invalidated gate retains its own ordinary failure instead of a rebase kickback', async () => {
    // Production shape: prd_audit halted FAIL on its kickback cap, then a
    // proactive rebase listed it as invalidated while keeping that newer
    // failure verdict (no `kickback.from: 'rebase'`).
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ test_suite: 'done', prd_audit: 'pending' }));
    await writeVerdict(dir, 'test_suite', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    const retainedFailure = {
      satisfied: false,
      checkedAt: 1,
      reason: 'prd-audit found blocking criterion grades: S2.1 (FIXABLE)',
    };
    await writeVerdict(dir, 'prd_audit', retainedFailure);

    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operationId: 'retained-failure-operation',
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['test_suite', 'prd_audit'],
      preserved: [],
      preservedCandidates: [],
    });

    expect(result.stateResult).toBe('applied');
    expect((await readVerdict(dir, 'rebase'))?.rebaseOperation).toMatchObject({
      id: 'retained-failure-operation',
      status: 'applied',
    });
    expect(await readVerdict(dir, 'prd_audit')).toEqual(retainedFailure);
  });

  it('refuses when a concurrent writer publishes a PASS for an invalidated gate', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ test_suite: 'done' }));
    await writeVerdict(dir, 'test_suite', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    const store = createFilesystemConductStateStore(statePath);
    const applyBatch = store.applyBatch.bind(store);
    store.applyBatch = async (batch) => {
      await writeVerdict(dir, 'test_suite', { satisfied: true, checkedAt: 2, reason: 'concurrent pass' });
      return applyBatch(batch);
    };

    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateStore: store,
      operationId: 'raced-operation',
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['test_suite'],
      preserved: [],
      preservedCandidates: [],
    });

    expect(result.stateResult).toBe('refused');
    expect((await readVerdict(dir, 'rebase'))?.rebaseOperation?.status).not.toBe('applied');
  });

  it('refuses a persisted same-field conflict without overwriting state or publishing an applied operation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ build_review: 'done' }));
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    const store = createFilesystemConductStateStore(statePath);
    const applyBatch = store.applyBatch.bind(store);
    store.applyBatch = async (batch) => {
      // A concurrent owner changes the exact field after transition snapshot
      // and before its expected-value mutation reaches persistent storage.
      await writeFile(statePath, JSON.stringify({ build_review: 'in_progress' }));
      return applyBatch(batch);
    };

    const result = await applyRebaseTransition({
      projectRoot: dir,
      stateStore: store,
      operationId: 'conflicted-operation',
      replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      invalidated: ['build_review'],
      preserved: [],
      preservedCandidates: [],
    });

    expect(result.stateResult).toBe('refused');
    expect(JSON.parse(await (await import('node:fs/promises')).readFile(statePath, 'utf8'))).toMatchObject({
      build_review: 'in_progress',
    });
    expect((await readVerdict(dir, 'rebase'))?.rebaseOperation?.status).not.toBe('applied');
  });
});

describe('completeInterruptedRebaseOperation', () => {
  it('keeps a same-operation preservation stamped before the applying descriptor commits', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ build_review: 'done', test_suite: 'done' }));
    // test_suite deliberately has no review-gap requirement; the companion
    // build-review recovery cases exercise the gap-bound writer path.
    const candidate = preservedCandidate('test_suite');
    const replay = { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' };
    // Model the only safe partial effect: the preservation stamp was written,
    // then the process died before it could mark the descriptor applied.
    await writeVerdict(dir, 'test_suite', {
      satisfied: true,
      checkedAt: 2,
      reason: 'approved',
      preservation: {
        gate: 'test_suite',
        original: candidate.original,
        replay,
        relevantInputIdentities: candidate.relevantInputIdentities,
        operationId: 'stamped-before-applied',
        links: [{ operationId: 'stamped-before-applied', replay }],
      },
    });
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    await writeApplyingOperation(dir, {
      id: 'stamped-before-applied',
      preserved: ['test_suite'],
      invalidated: ['build_review'],
      evidence: [candidate],
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: [],
    });

    expect(result).toMatchObject({
      stateResult: 'applied',
      operation: { id: 'stamped-before-applied', status: 'applied' },
    });
    expect((await readVerdict(dir, 'test_suite'))?.preservation?.operationId).toBe('stamped-before-applied');
    await expect(classifyRebaseOperation(dir)).resolves.toEqual({ kind: 'clear' });
  });

  it('does not treat a different operation preservation stamp as its original verdict', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ build_review: 'done' }));
    const candidate = preservedCandidate('build_review');
    const replay = { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' };
    await writeVerdict(dir, 'build_review', {
      satisfied: true,
      checkedAt: 2,
      reason: 'approved',
      preservation: {
        gate: 'build_review',
        original: candidate.original,
        replay,
        relevantInputIdentities: candidate.relevantInputIdentities,
        operationId: 'other-operation',
      },
    });
    await writeApplyingOperation(dir, {
      id: 'stamped-before-applied',
      preserved: ['build_review'],
      invalidated: [],
      evidence: [candidate],
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: [],
    });

    expect(result.operation.transition).toMatchObject({ preserved: [], invalidated: ['build_review'] });
    expect((await readVerdict(dir, 'build_review'))?.preservation).toBeUndefined();
  });

  // Covers: task:17
  it('reconciles a second interrupted replay from its matching prior-operation stamp', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ build_review: 'done' }));
    const firstReplay = { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' };
    const secondReplay = { preRebaseHead: 'd', mergeBase: 'c', target: 'f', completedHead: 'g', expectedTree: 'h' };
    const base = preservedCandidate('build_review');
    const candidate = { ...base, links: [{ operationId: 'first-replay', replay: firstReplay }] };
    await writeVerdict(dir, 'build_review', {
      satisfied: true,
      checkedAt: 2,
      reason: 'approved',
      preservation: {
        gate: 'build_review',
        original: candidate.original,
        replay: firstReplay,
        relevantInputIdentities: candidate.relevantInputIdentities,
        operationId: 'first-replay',
        links: candidate.links,
      },
    });
    await writeApplyingOperation(dir, {
      id: 'second-replay',
      preserved: ['build_review'],
      invalidated: [],
      evidence: [candidate],
      replay: secondReplay,
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: [],
    });

    expect(result).toMatchObject({ operation: { id: 'second-replay', status: 'applied' } });
    expect((await readVerdict(dir, 'build_review'))?.preservation).toMatchObject({
      operationId: 'second-replay',
      links: [{ operationId: 'first-replay' }, { operationId: 'second-replay' }],
    });
    const retry = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: [],
    });
    expect(retry).toMatchObject({ stateResult: 'already-applied', operation: { id: 'second-replay' } });
  });

  it('leaves a newer failed preservation candidate byte-identical and outstanding during recovery', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ build_review: 'done' }));
    const candidate = preservedCandidate('build_review');
    const newerFailure = {
      satisfied: false,
      checkedAt: 42,
      reason: 'newer ordinary review failure',
      kickback: { from: 'build_review' as const, evidence: 'finding remains unresolved' },
    };
    await writeVerdict(dir, 'build_review', newerFailure);
    await writeApplyingOperation(dir, {
      id: 'do-not-overwrite-newer-failure',
      preserved: ['build_review'],
      invalidated: [],
      evidence: [candidate],
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: [],
    });

    expect(result.operation.transition).toMatchObject({ preserved: [], invalidated: ['build_review'] });
    expect(await readVerdict(dir, 'build_review')).toEqual(newerFailure);
  });

  it('stamps matching persisted candidates, invalidates recorded gates, and commits the applying operation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ test_suite: 'done', build_review: 'done', prd_audit: 'done' }));
    await writeVerdict(dir, 'test_suite', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    await writeVerdict(dir, 'build_review', { satisfied: true, checkedAt: 2, reason: 'approved' });
    await writeVerdict(dir, 'prd_audit', { satisfied: true, checkedAt: 3, reason: 'approved' });
    const evidence = [preservedCandidate('build_review', 2), preservedCandidate('prd_audit', 3)];
    await writeApplyingOperation(dir, {
      id: 'complete-matching',
      preserved: ['build_review', 'prd_audit'],
      invalidated: ['test_suite'],
      evidence,
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: [],
    });

    expect(result.stateResult).toBe('applied');
    expect(result.operation).toMatchObject({ id: 'complete-matching', status: 'applied' });
    expect(result.operation.appliedAt).toSatisfy(Number.isFinite);
    for (const gate of ['build_review', 'prd_audit'] as const) {
      expect((await readVerdict(dir, gate))?.preservation?.operationId).toBe('complete-matching');
    }
    expect(JSON.parse(await (await import('node:fs/promises')).readFile(statePath, 'utf8'))).toMatchObject({
      test_suite: 'pending',
    });
    expect((await readVerdict(dir, 'test_suite'))?.satisfied).toBe(false);
    await expect(classifyRebaseOperation(dir)).resolves.toEqual({ kind: 'clear' });
  });

  it('removes a changed non-tree-attesting candidate and invalidates it for rerun', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ build_review: 'done', prd_audit: 'done' }));
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    await writeVerdict(dir, 'prd_audit', { satisfied: true, checkedAt: 3, reason: 'later judgement' });
    const evidence = [preservedCandidate('prd_audit', 2)];
    await writeApplyingOperation(dir, {
      id: 'complete-prd-rerun',
      preserved: ['prd_audit'],
      invalidated: ['build_review'],
      evidence,
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: [],
      preVerify: async () => ({ done: true }),
    });

    expect(result.operation.transition).toMatchObject({ preserved: [], invalidated: ['build_review', 'prd_audit'] });
    expect(await readVerdict(dir, 'prd_audit')).toMatchObject({ satisfied: false, kickback: { from: 'rebase' } });
    expect((await readVerdict(dir, 'prd_audit'))?.preservation).toBeUndefined();
    expect(JSON.parse(await (await import('node:fs/promises')).readFile(statePath, 'utf8'))).toMatchObject({
      prd_audit: 'pending',
    });
    await expect(classifyRebaseOperation(dir)).resolves.toEqual({ kind: 'clear' });
  });

  it('mechanically re-verifies a changed test-suite candidate instead of invalidating it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ build_review: 'done', test_suite: 'done' }));
    await writeVerdict(dir, 'build_review', {
      satisfied: false,
      checkedAt: 1,
      kickback: { from: 'rebase', evidence: 'changed replay' },
    });
    await writeVerdict(dir, 'test_suite', { satisfied: true, checkedAt: 3, reason: 'later suite result' });
    const evidence = [preservedCandidate('test_suite', 2)];
    await writeApplyingOperation(dir, {
      id: 'complete-suite-reverify',
      preserved: ['test_suite'],
      invalidated: ['build_review'],
      evidence,
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: [],
      preVerify: async (gate) => {
        expect(gate).toBe('test_suite');
        return { done: true };
      },
    });

    expect(result.operation.transition).toMatchObject({
      preserved: [],
      invalidated: ['build_review'],
      reverified: ['test_suite'],
    });
    expect(await readVerdict(dir, 'test_suite')).toMatchObject({ satisfied: true });
    expect((await readVerdict(dir, 'test_suite'))?.preservation).toBeUndefined();
    expect(JSON.parse(await (await import('node:fs/promises')).readFile(statePath, 'utf8'))).toMatchObject({
      test_suite: 'done',
    });
    await expect(classifyRebaseOperation(dir)).resolves.toEqual({ kind: 'clear' });
  });

  it('fails closed for a full applying record without preservation evidence', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(
      statePath,
      JSON.stringify({ build_review: 'done', prd_audit: 'done', test_suite: 'done', finish: 'done' }),
    );
    for (const gate of ['build_review', 'prd_audit', 'test_suite'] as const) {
      await writeVerdict(dir, gate, { satisfied: true, checkedAt: 1, reason: 'pre-rebase pass' });
    }
    await writeApplyingOperation(dir, {
      id: 'legacy-full-without-evidence',
      invalidated: ['test_suite'],
      preserved: ['build_review', 'prd_audit'],
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: ['build_review', 'test_suite', 'prd_audit', 'finish'],
    });

    expect(result.operation).toMatchObject({ status: 'applied', transition: { preserved: [] } });
    const state = JSON.parse(await (await import('node:fs/promises')).readFile(statePath, 'utf8')) as ConductState;
    for (const gate of ['build_review', 'prd_audit', 'test_suite'] as const) {
      expect(state[gate]).toBe('pending');
      expect(await readVerdict(dir, gate)).toMatchObject({ satisfied: false });
      expect((await readVerdict(dir, gate))?.preservation).toBeUndefined();
    }
    expect(await rebaseOperationPublicationBlocker(dir)).toBeNull();
    const verdicts = await readAllVerdicts(dir);
    expect(
      earliestUnsatisfiedGateIndex({
        steps: selectorSteps(['build_review', 'test_suite', 'prd_audit', 'finish']),
        state,
        verdicts,
        regionStart: 'build_review',
      }),
    ).toBe(0);
  });

  it('fails closed for a provisional preparing record across every downstream gate', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    const downstreamSteps = ['build_review', 'test_suite', 'prd_audit', 'finish'] as const;
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify(Object.fromEntries(downstreamSteps.map((gate) => [gate, 'done']))));
    for (const gate of downstreamSteps) {
      await writeVerdict(dir, gate, { satisfied: true, checkedAt: 1, reason: 'pre-rebase pass' });
    }
    await writeVerdict(dir, 'rebase', {
      satisfied: true,
      checkedAt: 1,
      rebaseOperation: {
        id: 'preparing-before-transition',
        status: 'applying',
        transition: { preserved: [], invalidated: [], reverified: [] },
        replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: 'e' },
      },
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps,
    });

    expect(result.operation).toMatchObject({ status: 'applied', transition: { preserved: [] } });
    const state = JSON.parse(await (await import('node:fs/promises')).readFile(statePath, 'utf8')) as ConductState;
    for (const gate of downstreamSteps) {
      expect(state[gate]).toBe('pending');
      expect(await readVerdict(dir, gate)).toMatchObject({ satisfied: false });
    }
    expect(await rebaseOperationPublicationBlocker(dir)).toBeNull();
    const verdicts = await readAllVerdicts(dir);
    expect(
      earliestUnsatisfiedGateIndex({
        steps: selectorSteps(downstreamSteps),
        state,
        verdicts,
        regionStart: 'build_review',
      }),
    ).toBe(0);
  });

  // Covers: task:rem-as-built-8
  it('reopens every downstream gate for an interrupted verified-rebase provisional record', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    const downstreamSteps = rebaseRecoveryInvalidationSteps({ manual_test: 'skipped' } as ConductState);
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(
      statePath,
      JSON.stringify({
        ...Object.fromEntries(downstreamSteps.map((gate) => [gate, 'done'])),
        plan: 'done',
        build: 'done',
      }),
    );
    for (const gate of downstreamSteps) {
      await writeVerdict(dir, gate, { satisfied: true, checkedAt: 1, reason: 'pre-rebase pass' });
    }
    // This is the exact durable shape written by applyRebaseVerdicts when the
    // verified-rebase recovery is interrupted immediately after its fence.
    await writeVerdict(dir, 'rebase', {
      satisfied: true,
      checkedAt: 1,
      rebaseOperation: {
        id: 'verified-rebase-d',
        status: 'applying',
        transition: { preserved: [], invalidated: [], reverified: [] },
        replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: '' },
      },
    });

    const first = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps,
    });
    expect(first.operation).toMatchObject({
      id: 'verified-rebase-d',
      status: 'applied',
      replay: { kind: 'unproved' },
    });
    expect(validRebaseOperationRecord(first.operation)).toBe(true);
    for (const gate of downstreamSteps) expect(await readVerdict(dir, gate)).toMatchObject({ satisfied: false });
    expect(JSON.parse(await (await import('node:fs/promises')).readFile(statePath, 'utf8'))).toMatchObject({
      plan: 'done',
      build: 'done',
    });
    await expect(classifyRebaseOperation(dir)).resolves.toEqual({ kind: 'clear' });

    const second = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps,
    });
    expect(second.stateResult).toBe('already-applied');
    await expect(classifyRebaseOperation(dir)).resolves.toEqual({ kind: 'clear' });
  });

  it('completes a legacy applying record that incorrectly lists rebase as invalidated', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ build_review: 'done', rebase: 'done' }));
    await writeVerdict(dir, 'build_review', { satisfied: true, checkedAt: 1, reason: 'pre-rebase pass' });
    await writeVerdict(dir, 'rebase', {
      satisfied: true,
      checkedAt: 1,
      rebaseOperation: {
        id: 'legacy-self-invalidating',
        status: 'applying',
        transition: { preserved: [], invalidated: ['build_review', 'rebase'], reverified: [] },
        replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: '' },
      },
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: rebaseRecoveryInvalidationSteps({ manual_test: 'skipped' } as ConductState),
    });
    expect(result.stateResult).toBe('applied');
    expect(result.operation.transition.invalidated).toEqual(['build_review']);
    const again = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps: rebaseRecoveryInvalidationSteps({ manual_test: 'skipped' } as ConductState),
    });
    expect(again.stateResult).toBe('already-applied');
  });

  it('uses the shared recovery set without reopening skipped validation gates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rebase-transition-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline/conduct-state.json');
    const state = {
      manual_test: 'skipped',
      prd_audit: 'skipped',
      build_review: 'done',
      test_suite: 'done',
      architecture_review_as_built: 'done',
      finish: 'done',
      plan: 'done',
      build: 'done',
    } as ConductState;
    const downstreamSteps = rebaseRecoveryInvalidationSteps(state);
    expect(downstreamSteps).not.toContain('manual_test');
    expect(downstreamSteps).not.toContain('prd_audit');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeFile(statePath, JSON.stringify(state));
    for (const gate of downstreamSteps)
      await writeVerdict(dir, gate, { satisfied: true, checkedAt: 1, reason: 'pass' });
    await writeVerdict(dir, 'rebase', {
      satisfied: true,
      checkedAt: 1,
      rebaseOperation: {
        id: 'skip-preserving-provisional',
        status: 'applying',
        transition: { preserved: [], invalidated: [], reverified: [] },
        replay: { preRebaseHead: 'a', mergeBase: 'b', target: 'c', completedHead: 'd', expectedTree: '' },
      },
    });

    const result = await completeInterruptedRebaseOperation({
      projectRoot: dir,
      stateStore: createFilesystemConductStateStore(statePath),
      operation: (await readVerdict(dir, 'rebase'))!.rebaseOperation!,
      downstreamSteps,
    });
    expect(result.stateResult).toBe('applied');
    const settled = JSON.parse(await (await import('node:fs/promises')).readFile(statePath, 'utf8')) as ConductState;
    expect(settled.prd_audit).toBe('skipped');
    expect(settled.manual_test).toBe('skipped');
    expect(settled.build).toBe('done');
    expect(settled.plan).toBe('done');
  });
});
