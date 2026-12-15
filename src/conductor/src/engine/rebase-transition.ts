import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { ConductState, StateMutation, StepName } from '../types/index.js';
import { isRegionStep, type ChildId } from './child-context.js';
import type { ConductStateStore } from './conduct-state-store.js';
import type { GateVerdict, ReplayEvidence, RebaseOperationRecord, RebasePreservedCandidate } from './gate-verdicts.js';
import { readVerdict, writeVerdict } from './gate-verdicts.js';
import { readState } from './state.js';
import { creditKickbackGateLaps, updateKickbackLedger } from './kickback-ledger.js';
import { makeGitRunner, reverifyOrInvalidateRebaseGate, type RebasePreVerifier } from './rebase.js';
import type { RestackCause } from './restack/restack-types.js';
import { currentRelevantInputIdentity, parseRelevantInputIdentity } from './relevant-input-identity.js';
import { captureReplayPreservationGap } from './replay-preservation-gap.js';

function requiresReplayPreservationGap(gate: StepName): boolean {
  return gate === 'build_review' || gate === 'prd_audit' || gate === 'architecture_review_as_built';
}

function verdictDigest(verdict: unknown): string {
  // Preservation is this transition's transport envelope, not a new judge
  // result. Hash the same canonical authority before and after the envelope
  // is written so interrupted chained replays can reconcile idempotently.
  if (verdict && typeof verdict === 'object' && !Array.isArray(verdict)) {
    const { preservation: _preservation, ...canonical } = verdict as Record<string, unknown>;
    return `sha256:${createHash('sha256').update(JSON.stringify(canonical)).digest('hex')}`;
  }
  return `sha256:${createHash('sha256').update(JSON.stringify(verdict)).digest('hex')}`;
}

/**
 * One operation has one canonical preservation-link shape.  Both the writer
 * and interrupted-operation recovery use this helper so recovery cannot
 * accidentally accept a stamp the writer would never have produced.
 */
async function preservationLink(
  gate: StepName,
  git: (args: string[]) => Promise<{ exitCode: number; stdout: string }>,
  from: string,
  replay: ReplayEvidence,
  relevantInputIdentities: readonly string[],
  operationId: string,
) {
  if (!requiresReplayPreservationGap(gate)) return { operationId, replay };
  const gap = await captureReplayPreservationGap(
    git,
    from,
    replay.preRebaseHead,
    relevantInputIdentities.map((identity) => identity.slice(0, identity.lastIndexOf('@'))),
  );
  return gap === null ? undefined : { operationId, replay, gap };
}

/**
 * The only verdict mutation that can precede an interrupted operation's
 * `applied` marker is its own fully-bound preservation stamp. Compare that
 * shape as the original verdict, but never erase a different operation's
 * stamp or any other concurrent mutation.
 */
async function matchesCandidateVerdict(
  verdict: GateVerdict,
  candidate: RebasePreservedCandidate,
  operation: RebaseOperationRecord,
  git: (args: string[]) => Promise<{ exitCode: number; stdout: string }>,
): Promise<boolean> {
  const preservation = verdict.preservation;
  if (!preservation) return verdictDigest(verdict) === candidate.originalVerdictDigest;
  if (!preservation || typeof preservation !== 'object') return false;
  const stamp = preservation;
  // A second replay can be interrupted before it replaces the first replay's
  // stamp.  The candidate already carries that prior bounded lineage, so the
  // old stamp is still the same original judgement -- it is not a competing
  // operation.  Accept it only when it is an exact member of the candidate's
  // recorded chain; a bare foreign operation remains a refusal.
  const priorLink = candidate.links?.find(
    (link) => link.operationId === stamp.operationId && JSON.stringify(link.replay) === JSON.stringify(stamp.replay),
  );
  const stampedByCurrentOperation =
    stamp.operationId === operation.id && JSON.stringify(stamp.replay) === JSON.stringify(operation.replay);
  const expectedCurrentLink = stampedByCurrentOperation
    ? await preservationLink(
        candidate.gate,
        git,
        candidate.links?.at(-1)?.replay.completedHead ?? candidate.original.codeStamp,
        operation.replay,
        candidate.relevantInputIdentities,
        operation.id,
      )
    : undefined;
  if (
    stamp.gate !== candidate.gate ||
    JSON.stringify(stamp.original) !== JSON.stringify(candidate.original) ||
    JSON.stringify(stamp.relevantInputIdentities) !== JSON.stringify(candidate.relevantInputIdentities) ||
    (!stampedByCurrentOperation && priorLink === undefined) ||
    (stampedByCurrentOperation &&
      (expectedCurrentLink === undefined ||
        stamp.links === undefined ||
        stamp.links.length !== (candidate.links?.length ?? 0) + 1 ||
        JSON.stringify(stamp.links.slice(0, -1)) !== JSON.stringify(candidate.links ?? []) ||
        JSON.stringify(stamp.links.at(-1)) !== JSON.stringify(expectedCurrentLink))) ||
    (priorLink !== undefined &&
      stamp.links !== undefined &&
      JSON.stringify(stamp.links) !== JSON.stringify(candidate.links))
  )
    return false;
  const { preservation: _preservation, ...unpreserved } = verdict;
  return verdictDigest(unpreserved) === candidate.originalVerdictDigest;
}

/** The durable result consumed by the conductor and the re-kick path. */
export interface AppliedRebaseTransition {
  operation: RebaseOperationRecord;
  invalidated: readonly StepName[];
  preserved: readonly StepName[];
  stateResult: 'applied' | 'already-applied' | 'refused';
  convergenceCredit?: { gate: 'build_review' };
}

/**
 * Credit a rebase invalidation once, using the durable operation id as receipt.
 * Returns the credit only for the call that actually mutated the ledger.
 */
async function creditBuildReviewConvergence(
  projectRoot: string,
  operationId: string,
  invalidated: readonly StepName[],
  child?: ChildId,
  cause?: RestackCause,
): Promise<{ gate: 'build_review' } | undefined> {
  if (cause === 'feature-repair') return undefined;
  if (!invalidated.includes('build_review')) return undefined;
  return updateKickbackLedger(
    projectRoot,
    (ledger) => {
      // A receipt means the refund already happened. Claiming it again would
      // make the credit-bearing kickback event disagree with the ledger.
      if (ledger.convergenceCreditReceipts?.[operationId]) return { result: undefined };
      const entry = ledger.gates.build_review;
      if (!entry) return { result: undefined };
      return {
        ledger: {
          ...ledger,
          gates: { ...ledger.gates, build_review: creditKickbackGateLaps(entry) },
          convergenceCreditReceipts: {
            ...ledger.convergenceCreditReceipts,
            [operationId]: { gate: 'build_review' },
          },
        },
        result: { gate: 'build_review' } as const,
      };
    },
    'build_review',
    child,
  );
}

/**
 * The preservation candidate captured while applying the replay decision.
 * It is intentionally a snapshot, rather than a gate name that this service
 * re-discovers after writes have begun: a later ordinary verdict must never be
 * retroactively claimed as the original replayed PASS.
 */
export type { RebasePreservedCandidate } from './gate-verdicts.js';

export interface ApplyRebaseTransitionOptions {
  projectRoot: string;
  /**
   * The same state file owned by the caller's ConductStateStore.  Production
   * uses `.pipeline/conduct-state.json`, while isolated callers may inject a
   * different path; reading a second, derived path would turn that valid
   * configuration into a false transition conflict.
   */
  stateFilePath?: string;
  stateStore: ConductStateStore<ConductState>;
  replay: ReplayEvidence;
  invalidated: readonly StepName[];
  preserved: readonly StepName[];
  preservedCandidates: readonly RebasePreservedCandidate[];
  reverified?: readonly StepName[];
  operationId?: string;
  /** Restack injects the Git view that produced its replay tuple. */
  git?: (args: string[]) => Promise<{ exitCode: number; stdout: string }>;
  /** Active stacked BUILD region; only region gate records use it. */
  child?: ChildId;
  cause?: RestackCause;
}

export interface CompleteInterruptedRebaseOperationOptions {
  projectRoot: string;
  stateFilePath?: string;
  stateStore: ConductStateStore<ConductState>;
  operation: RebaseOperationRecord;
  /** The registry-derived gates after rebase, for a pre-transition recovery. */
  downstreamSteps: readonly StepName[];
  preVerify?: RebasePreVerifier;
  child?: ChildId;
}

function childForGate(gate: StepName, child: ChildId | undefined): ChildId | undefined {
  return isRegionStep(gate) ? child : undefined;
}

/** Recheck the exact authority inputs before recovery publishes an interrupted
 * preservation.  The persisted candidate is evidence of a prior decision,
 * not permission to clear a gate after HEAD, its judge record, or a bound
 * document changed underneath it. */
async function candidateStillCurrent(
  projectRoot: string,
  candidate: RebasePreservedCandidate,
  operation: RebaseOperationRecord,
): Promise<boolean> {
  const git = makeGitRunner(projectRoot);
  // Historical/unit fixtures can carry synthetic replay identifiers.  A real
  // operation must name an extant commit, and only then does the publication
  // fence require HEAD to be exactly that completed replay.
  const recordedHead = await git(['cat-file', '-e', `${operation.replay.completedHead}^{commit}`]);
  if (recordedHead.exitCode === 0) {
    const head = await git(['rev-parse', 'HEAD']);
    if (head.exitCode !== 0 || head.stdout.trim() !== operation.replay.completedHead) return false;
  }
  for (const identity of candidate.relevantInputIdentities) {
    const parsed = parseRelevantInputIdentity(identity);
    if (!parsed) return false;
    if (
      (await currentRelevantInputIdentity(projectRoot, parsed.path)) !==
      (parsed.kind === 'absent' ? `${parsed.path}@absent` : `${parsed.path}@${parsed.digest}`)
    )
      return false;
  }
  return true;
}

/**
 * Reconcile an interrupted applying descriptor from the candidate evidence it
 * persisted before any state mutation. Candidates whose original verdict is
 * no longer present use the same per-gate reverify-or-kickback writer as the
 * normal rebase path; they can never be stamped as preserved retroactively.
 */
export async function completeInterruptedRebaseOperation(
  options: CompleteInterruptedRebaseOperationOptions,
): Promise<AppliedRebaseTransition> {
  const provisional =
    options.operation.status === 'applying' &&
    options.operation.transition.preserved.length === 0 &&
    options.operation.transition.invalidated.length === 0 &&
    options.operation.transition.reverified.length === 0 &&
    options.operation.preservationEvidence === undefined;
  // A descriptor from before transition construction (or from before durable
  // candidate evidence existed) cannot prove that any old PASS survived the
  // replay.  Re-open every affected gate rather than reconstructing authority
  // from the current tree.  The provisional form has no affected set yet, so
  // its caller supplies the registry's complete downstream tail.
  if (provisional || options.operation.preservationEvidence === undefined) {
    const invalidated = [
      ...new Set(
        provisional
          ? options.downstreamSteps
          : [...options.operation.transition.invalidated, ...options.operation.transition.preserved],
      ),
    ].filter((gate) => gate !== 'rebase');
    for (const gate of invalidated) {
      await reverifyOrInvalidateRebaseGate(
        options.projectRoot,
        gate,
        undefined,
        provisional
          ? 'provisional rebase transition has no durable invalidation set'
          : 'persisted rebase transition has no preservation evidence',
        true,
        options.child,
        options.operation.cause,
      );
    }
    // Earlier provisional descriptors used an empty expectedTree as a
    // placeholder. Normalize it while completing so both the applying record
    // and its applied result satisfy the replay-record contract.
    const replay =
      options.operation.replay.expectedTree === ''
        ? (() => {
            const { expectedTree: _emptyExpectedTree, ...identity } = options.operation.replay;
            return { ...identity, kind: 'unproved' as const };
          })()
        : options.operation.replay;
    return applyRebaseTransition({
      projectRoot: options.projectRoot,
      ...(options.stateFilePath === undefined ? {} : { stateFilePath: options.stateFilePath }),
      stateStore: options.stateStore,
      replay,
      invalidated,
      preserved: [],
      preservedCandidates: [],
      reverified: [],
      operationId: options.operation.id,
      child: options.child,
      ...(options.operation.cause === undefined ? {} : { cause: options.operation.cause }),
    });
  }
  const candidates = options.operation.preservationEvidence ?? [];
  const git = makeGitRunner(options.projectRoot);
  const preserved: StepName[] = [];
  const invalidated = [...options.operation.transition.invalidated];
  const reverified = [...options.operation.transition.reverified];
  const usableCandidates: RebasePreservedCandidate[] = [];

  for (const candidate of candidates) {
    const verdict = await readVerdict(options.projectRoot, candidate.gate, childForGate(candidate.gate, options.child));
    const matchesOriginal =
      verdict?.satisfied === true &&
      !verdict.kickback &&
      (await matchesCandidateVerdict(verdict, candidate, options.operation, git));
    if (matchesOriginal && (await candidateStillCurrent(options.projectRoot, candidate, options.operation))) {
      preserved.push(candidate.gate);
      usableCandidates.push(candidate);
      continue;
    }
    // An ordinary failure or kickback written after the interrupted replay is
    // newer authority than its stale preservation candidate.  It already
    // keeps the gate outstanding; replacing it with a generic rebase
    // invalidation would erase the actionable failure and make recovery
    // non-idempotent.
    if (verdict && (!verdict.satisfied || verdict.kickback)) {
      invalidated.push(candidate.gate);
      continue;
    }
    const result = await reverifyOrInvalidateRebaseGate(
      options.projectRoot,
      candidate.gate,
      options.preVerify,
      'persisted rebase preservation candidate no longer matches its original verdict',
      true,
      options.child,
      options.operation.cause,
    );
    if (result.kind === 'reverified') reverified.push(candidate.gate);
    else invalidated.push(candidate.gate);
  }

  return applyRebaseTransition({
    projectRoot: options.projectRoot,
    ...(options.stateFilePath === undefined ? {} : { stateFilePath: options.stateFilePath }),
    stateStore: options.stateStore,
    replay: options.operation.replay,
    invalidated: [...new Set(invalidated)],
    preserved,
    preservedCandidates: usableCandidates,
    reverified: [...new Set(reverified)],
    operationId: options.operation.id,
    child: options.child,
    ...(options.operation.cause === undefined ? {} : { cause: options.operation.cause }),
  });
}

/**
 * Apply the state half of a replay decision through the sole state mutation
 * port. Gate records are deliberately written around it: their `applying`
 * descriptor makes an interrupted cross-file operation non-publishable until
 * this function (or its retry) has observed the exact completed result.
 */
export async function applyRebaseTransition(options: ApplyRebaseTransitionOptions): Promise<AppliedRebaseTransition> {
  // Rebase publishes its own operation descriptor as satisfied.  A legacy
  // interrupted descriptor may have listed it as an invalidated lifecycle
  // gate; never let that self-contradiction make recovery refuse forever.
  const invalidated = options.invalidated.filter((gate) => gate !== 'rebase');
  options = { ...options, invalidated };
  const statePath = options.stateFilePath ?? join(options.projectRoot, '.pipeline', 'conduct-state.json');
  const preservationCandidates = new Map(options.preservedCandidates.map((candidate) => [candidate.gate, candidate]));
  // A candidate may have been written by an older engine before replay-gap
  // evidence existed, or its lineage may no longer be provable. That is not a
  // transition-integrity fault: reopen that individual gate through the
  // ordinary invalidation path. Refusing the entire transition would leave a
  // known-invalid review and its downstream repair stranded behind an
  // `applying` fence.
  const unprovablePreservations = new Set<StepName>();
  for (const gate of options.preserved) {
    const candidate = preservationCandidates.get(gate);
    if (!candidate) continue;
    const priorEndpoint = candidate.links?.at(-1)?.replay.completedHead ?? candidate.original.codeStamp;
    if (requiresReplayPreservationGap(gate)) {
      const gap = await captureReplayPreservationGap(
        options.git ?? makeGitRunner(options.projectRoot),
        priorEndpoint,
        options.replay.preRebaseHead,
        candidate.relevantInputIdentities.map((identity) => identity.slice(0, identity.lastIndexOf('@'))),
      );
      if (gap === null) unprovablePreservations.add(gate);
    }
  }
  const effective = {
    ...options,
    preserved: options.preserved.filter((gate) => !unprovablePreservations.has(gate)),
    invalidated: [...new Set([...options.invalidated, ...unprovablePreservations])],
  };
  const operation: RebaseOperationRecord = {
    // The replay tuple is immutable. Its digest makes a resumed application
    // identify the same cross-file operation instead of reopening gates again.
    id:
      options.operationId ??
      createHash('sha256')
        .update(
          JSON.stringify({
            replay: options.replay,
            invalidated: [...effective.invalidated].sort(),
            preserved: [...effective.preserved].sort(),
            reverified: [...(options.reverified ?? [])].sort(),
          }),
        )
        .digest('hex'),
    status: 'applying',
    transition: {
      preserved: [...effective.preserved],
      invalidated: [...effective.invalidated],
      reverified: [...(options.reverified ?? [])],
    },
    replay: options.replay,
    ...(options.cause === undefined ? {} : { cause: options.cause }),
    preservationEvidence: effective.preserved.flatMap((gate) => {
      const candidate = preservationCandidates.get(gate);
      return candidate === undefined ? [] : [candidate];
    }),
  };
  const priorRebase = await readVerdict(options.projectRoot, 'rebase');
  if (priorRebase?.rebaseOperation?.id === operation.id && priorRebase.rebaseOperation.status === 'applied') {
    const complete = await Promise.all(
      effective.preserved.map(
        async (gate) =>
          (await readVerdict(options.projectRoot, gate, childForGate(gate, options.child)))?.preservation
            ?.operationId === operation.id,
      ),
    );
    if (complete.every(Boolean)) {
      const convergenceCredit = await creditBuildReviewConvergence(
        options.projectRoot,
        operation.id,
        effective.invalidated,
        options.child,
        options.cause,
      );
      return {
        operation: priorRebase.rebaseOperation,
        invalidated: effective.invalidated,
        preserved: effective.preserved,
        stateResult: 'already-applied',
        ...(convergenceCredit ? { convergenceCredit } : {}),
      };
    }
    // A prior process exposed an applied descriptor before writing every
    // preservation effect. Re-open its fence and reconcile below; publication
    // remains blocked throughout.
  }

  // Preservation is authority for the verdict that existed when this replay
  // transition began.  Do not discover that verdict after applying the state
  // batch: another writer may have recorded a genuine later judgement in the
  // meantime, and attaching this replay to that newer authority would make it
  // look as though the old judgement survived it.
  // A named preservation without its immutable original authority is not an
  // incomplete optimization; it is an inconsistent transition.  Refuse
  // before writing `applying` so no reader can publish a bare old PASS.
  if (effective.preserved.some((gate) => !preservationCandidates.has(gate))) {
    return {
      operation: {
        id: options.operationId ?? createHash('sha256').update(JSON.stringify(options.replay)).digest('hex'),
        status: 'applying',
        transition: {
          preserved: [...effective.preserved],
          invalidated: [...effective.invalidated],
          reverified: [...(options.reverified ?? [])],
        },
        replay: options.replay,
      },
      invalidated: effective.invalidated,
      preserved: effective.preserved,
      stateResult: 'refused',
    };
  }
  const originalPreserved = new Map<StepName, RebasePreservedCandidate>();
  for (const gate of effective.preserved) {
    const candidate = preservationCandidates.get(gate);
    if (!candidate) continue;
    const verdict = await readVerdict(options.projectRoot, gate, childForGate(gate, options.child));
    if (
      !verdict?.satisfied ||
      verdict.kickback ||
      !options.replay.expectedTree ||
      verdictDigest(verdict) !== candidate.originalVerdictDigest
    )
      continue;
    originalPreserved.set(gate, candidate);
  }

  for (const gate of unprovablePreservations) {
    await reverifyOrInvalidateRebaseGate(
      options.projectRoot,
      gate,
      undefined,
      'replay preservation gap is unavailable',
      true,
      options.child,
      options.cause,
    );
  }

  await writeVerdict(options.projectRoot, 'rebase', {
    satisfied: true,
    checkedAt: Date.now(),
    ...(priorRebase?.reason ? { reason: priorRebase.reason } : {}),
    rebaseOperation: operation,
  });

  const snapshot = await readState(statePath);
  if (!snapshot.ok)
    return { operation, invalidated: effective.invalidated, preserved: effective.preserved, stateResult: 'refused' };
  const mutations = [...new Set(effective.invalidated)].map(
    (gate) =>
      ({
        field: gate,
        expected: snapshot.value[gate],
        next: 'pending' as const,
        intent: `apply rebase operation ${operation.id}`,
      }) as StateMutation<ConductState>,
  );
  const result =
    mutations.length === 0
      ? { kind: 'idempotent' as const }
      : await options.stateStore.applyBatch({ name: `apply rebase operation ${operation.id}`, mutations });
  if ('message' in result)
    return { operation, invalidated: effective.invalidated, preserved: effective.preserved, stateResult: 'refused' };

  // Do not turn the cross-file descriptor into publication authority until
  // both durable halves agree. A successful state-store response alone is not
  // enough: another writer could have changed a gate record while the batch
  // was applying.
  const settled = await readState(statePath);
  const effectiveInvalidated = effective.invalidated;
  // Agreement means every invalidated gate is held open. `applyRebaseVerdicts`
  // deliberately retains a gate's own newer ordinary failure (e.g. a prd_audit
  // FAIL that halted on its kickback cap) instead of overwriting it with a
  // rebase-origin kickback; that failure keeps the gate open just as well.
  // Only a concurrent PASS (or a vanished record) contradicts the operation.
  const verdictsAgree = await Promise.all(
    effectiveInvalidated.map(async (gate) => {
      const verdict = await readVerdict(options.projectRoot, gate, childForGate(gate, options.child));
      return verdict?.satisfied === false;
    }),
  );
  if (
    !settled.ok ||
    effectiveInvalidated.some((gate) => settled.value[gate] !== 'pending') ||
    verdictsAgree.some((ok) => !ok)
  ) {
    return { operation, invalidated: effective.invalidated, preserved: effective.preserved, stateResult: 'refused' };
  }

  // Preserve the original verdict rather than minting a second judge result.
  // The operation id makes this authority usable only with this exact applied
  // replay; an ordinary later verdict replaces this whole record naturally.
  for (const gate of effective.preserved) {
    const original = originalPreserved.get(gate);
    if (!original) continue;
    const verdict = await readVerdict(options.projectRoot, gate, childForGate(gate, options.child));
    // A newer ordinary verdict wins.  Do not overwrite it and do not add this
    // operation's preservation metadata to it.
    if (!verdict?.satisfied || verdict.kickback || verdictDigest(verdict) !== original.originalVerdictDigest) continue;
    const priorLinks = original.links ?? [];
    const priorEndpoint = priorLinks.at(-1)?.replay.completedHead ?? original.original.codeStamp;
    const link = await preservationLink(
      gate,
      options.git ?? makeGitRunner(options.projectRoot),
      priorEndpoint,
      options.replay,
      original.relevantInputIdentities,
      operation.id,
    );
    if (link === undefined) continue;
    await writeVerdict(
      options.projectRoot,
      gate,
      {
        ...verdict,
        preservation: {
          gate,
          original: original.original,
          replay: options.replay,
          relevantInputIdentities: original.relevantInputIdentities,
          operationId: operation.id,
          links: [...priorLinks, link],
        },
      },
      childForGate(gate, options.child),
    );
  }
  const preservationRecordsAgree = await Promise.all(
    effective.preserved.map(async (gate) => {
      const verdict = await readVerdict(options.projectRoot, gate, childForGate(gate, options.child));
      return (
        verdict?.satisfied === true &&
        verdict.preservation?.gate === gate &&
        verdict.preservation.operationId === operation.id
      );
    }),
  );
  if (preservationRecordsAgree.some((ok) => !ok)) {
    return { operation, invalidated: effective.invalidated, preserved: effective.preserved, stateResult: 'refused' };
  }
  // Applied is the commit marker: every preservation effect precedes it, so a
  // restart can safely distinguish a completed operation from an interrupted
  // one without publishing a half-written pair.
  const applied: RebaseOperationRecord = { ...operation, status: 'applied', appliedAt: Date.now() };
  const convergenceCredit = await creditBuildReviewConvergence(
    options.projectRoot,
    operation.id,
    effective.invalidated,
    options.child,
    options.cause,
  );
  await writeVerdict(options.projectRoot, 'rebase', {
    satisfied: true,
    checkedAt: Date.now(),
    ...(priorRebase?.reason ? { reason: priorRebase.reason } : {}),
    rebaseOperation: applied,
  });
  return {
    operation: applied,
    invalidated: effective.invalidated,
    preserved: effective.preserved,
    stateResult: result.kind === 'idempotent' ? 'already-applied' : 'applied',
    ...(convergenceCredit ? { convergenceCredit } : {}),
  };
}
