import { dirname, join } from 'node:path';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import type { StepName } from '../types/index.js';
import {
  checkStepCompletion,
  GATE_ONLY_PREDICATES,
  type CompletionContext,
  type CompletionResult,
} from './artifacts.js';
import { isRegionStep, pipelinePathFor, type ChildId } from './child-context.js';
import type { RestackCause } from './restack/restack-types.js';
import { parseReviewCoverage, type ReviewCoverage } from './review-coverage.js';

/**
 * Objective completion check for a gate. Prefers the richer kickback-target
 * predicates (plan/stories) when present, else delegates to the conductor's
 * standard per-step completion check (build/manual_test/finish/glob).
 * This is the single source the verdict layer recomputes from disk.
 */
export async function checkGateCompletion(
  dir: string,
  step: StepName,
  ctx: CompletionContext = {},
): Promise<CompletionResult> {
  const gatePredicate = GATE_ONLY_PREDICATES[step];
  if (gatePredicate) return gatePredicate(dir, ctx);
  return checkStepCompletion(dir, step, ctx);
}

/**
 * A durable, per-feature gate verdict. Written to `.pipeline/gates/<step>.json`
 * inside a feature's worktree. The gate-driven loop's selector reads these to
 * pick the next unsatisfied gate; a downstream step writes an upstream verdict
 * with `satisfied: false` + `kickback` provenance to re-open that gate.
 *
 * The loop OWNS objective verdicts: it recomputes them from on-disk evidence via
 * computeAndWriteVerdict() after each step rather than trusting an agent's
 * self-report. The only agent-authored writes are kickback invalidations, which
 * must carry evidence (enforced at the write boundary — see Phase 3).
 */
/** Immutable identity tuple for the exact replay whose result is being retained. */
export interface ReplayEvidence {
  /** An unavailable reconstruction is a named conservative result, never an
   * empty proved tuple.  Legacy records without this field are proved only
   * when they carry an expected tree. */
  kind?: 'proved' | 'unproved';
  preRebaseHead: string;
  mergeBase: string;
  target: string;
  completedHead: string;
  expectedTree?: string;
}

/** The exact original passing evidence a replay preservation continues to use. */
export interface PreservedJudgeIdentity {
  artifactDigest: string;
  attemptId: string;
  runId: string;
  codeStamp: string;
}

/** One verified hop in a preserved judgement's replay lineage.  The current
 * operation remains the durable transition fence; these links retain the
 * earlier fences after the rebase record is replaced by the next move. */
export interface ReplayPreservationLink {
  operationId: string;
  replay: ReplayEvidence;
  /** The exact bookkeeping-only history between the preceding endpoint and this replay. */
  gap?: ReplayPreservationGap;
}

export interface ReplayPreservationGap {
  from: string;
  to: string;
  commits: readonly string[];
}

/** Keep replay provenance bounded just as other persisted review evidence is.
 * Once the chain is full a fresh review is cheaper and safer than dropping an
 * old hop. */
export const MAX_REPLAY_PRESERVATION_LINKS = 8;

/** Immutable authority needed to complete a preserved rebase after restart. */
export interface RebasePreservedCandidate {
  gate: StepName;
  original: PreservedJudgeIdentity;
  originalVerdictDigest: string;
  relevantInputIdentities: readonly string[];
  /** Ordered old-to-new replay hops, ending at the operation being applied. */
  links?: readonly ReplayPreservationLink[];
}

/**
 * Bounded authority attached to the preserved gate's existing verdict record.
 * It deliberately names the original judge rather than manufacturing a new one.
 */
export interface ReplayPreservationRecord {
  gate: StepName;
  original: PreservedJudgeIdentity;
  replay: ReplayEvidence;
  relevantInputIdentities: readonly string[];
  operationId: string;
  /** Ordered old-to-new replay hops, ending at `operationId`/`replay`. */
  links?: readonly ReplayPreservationLink[];
}

/** Explicit rebase effects, retained on the rebase gate while they are applied. */
export interface RebaseTransitionDescriptor {
  preserved: readonly StepName[];
  invalidated: readonly StepName[];
  reverified: readonly StepName[];
}

/**
 * The cross-file rebase transition is not transactional. Readers therefore
 * treat `applying` as non-publishable until its same-id operation is applied
 * and reconciled by the transition owner.
 */
export interface RebaseOperationRecord {
  id: string;
  status: 'applying' | 'applied';
  /** Epoch ms when this operation became publishable. */
  appliedAt?: number;
  transition: RebaseTransitionDescriptor;
  replay: ReplayEvidence;
  /** Present only for a stacked restack; omitted for byte-compatible N=1 records. */
  cause?: RestackCause;
  /**
   * Optional for descriptors written before resume could complete an applying
   * operation. New descriptors persist every candidate before state changes.
   */
  preservationEvidence?: readonly RebasePreservedCandidate[];
  /** Optional versioned coverage retained with the replay operation. */
  reviewCoverage?: ReviewCoverage;
}

/** The one structural contract used by both transition writers and finish
 * readers.  Unproved replay may continue, but cannot retain any review. */
export function validRebaseOperationRecord(operation: RebaseOperationRecord | undefined): boolean {
  if (!operation || !operation.id || !operation.transition || !operation.replay) return false;
  if (operation.status === 'applying' && operation.appliedAt !== undefined) return false;
  if (operation.appliedAt !== undefined && (!Number.isFinite(operation.appliedAt) || operation.appliedAt <= 0))
    return false;
  const { transition, replay } = operation;
  if (![transition.preserved, transition.invalidated, transition.reverified].every(Array.isArray)) return false;
  const named = [...transition.preserved, ...transition.invalidated, ...transition.reverified];
  if (new Set(named).size !== named.length) return false;
  if (
    ![replay.preRebaseHead, replay.mergeBase, replay.target, replay.completedHead].every(
      (value) => typeof value === 'string' && value.length > 0,
    )
  )
    return false;
  if (operation.preservationEvidence !== undefined) {
    const evidence = operation.preservationEvidence as unknown;
    if (!Array.isArray(evidence)) return false;
    if (
      !evidence.every((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const candidate = entry as Partial<RebasePreservedCandidate>;
        return (
          typeof candidate.gate === 'string' &&
          typeof candidate.original?.artifactDigest === 'string' &&
          candidate.original.artifactDigest.length > 0 &&
          typeof candidate.original.attemptId === 'string' &&
          candidate.original.attemptId.length > 0 &&
          typeof candidate.original.runId === 'string' &&
          candidate.original.runId.length > 0 &&
          typeof candidate.original.codeStamp === 'string' &&
          candidate.original.codeStamp.length > 0 &&
          typeof candidate.originalVerdictDigest === 'string' &&
          /^sha256:[a-f0-9]{64}$/.test(candidate.originalVerdictDigest) &&
          Array.isArray(candidate.relevantInputIdentities) &&
          candidate.relevantInputIdentities.every((identity) => typeof identity === 'string') &&
          (candidate.links === undefined || validReplayPreservationLinks(candidate.links))
        );
      })
    )
      return false;
    const evidenceGates = evidence.map((entry) => (entry as RebasePreservedCandidate).gate);
    if (
      evidenceGates.length !== transition.preserved.length ||
      new Set(evidenceGates).size !== evidenceGates.length ||
      evidenceGates.some((gate) => !transition.preserved.includes(gate))
    )
      return false;
  }
  if (operation.reviewCoverage !== undefined && parseReviewCoverage(operation.reviewCoverage).kind !== 'available') {
    return false;
  }
  if (replay.kind === 'unproved') return transition.preserved.length === 0 && replay.expectedTree === undefined;
  return typeof replay.expectedTree === 'string' && replay.expectedTree.length > 0;
}

function validReplayEvidence(replay: unknown): replay is ReplayEvidence {
  if (!replay || typeof replay !== 'object') return false;
  const candidate = replay as Partial<ReplayEvidence>;
  return (
    [candidate.preRebaseHead, candidate.mergeBase, candidate.target, candidate.completedHead].every(
      (value) => typeof value === 'string' && value.length > 0,
    ) &&
    candidate.kind !== 'unproved' &&
    typeof candidate.expectedTree === 'string' &&
    candidate.expectedTree.length > 0
  );
}

export function validReplayPreservationLinks(value: unknown): value is readonly ReplayPreservationLink[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REPLAY_PRESERVATION_LINKS) return false;
  const ids = new Set<string>();
  let previous: ReplayPreservationLink | undefined;
  for (const entry of value) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.operationId !== 'string' ||
      !entry.operationId ||
      !validReplayEvidence(entry.replay) ||
      ids.has(entry.operationId)
    )
      return false;
    if (
      previous !== undefined &&
      (entry.gap === undefined ||
        entry.gap.from !== previous.replay.completedHead ||
        entry.gap.to !== entry.replay.preRebaseHead ||
        !Array.isArray(entry.gap.commits) ||
        !entry.gap.commits.every((commit: unknown) => typeof commit === 'string' && commit.length > 0))
    )
      return false;
    ids.add(entry.operationId);
    previous = entry;
  }
  return true;
}

export interface GateVerdict {
  satisfied: boolean;
  /** Routed repair round that produced this child-region verdict. */
  routedRound?: string;
  /**
   * A typed successful resolution for an acceptance gate whose active child
   * owns no story criteria.  Kept on the child verdict rather than inferred
   * from missing evidence so restarts preserve why no authoring ran.
   */
  outcome?: 'no-owned-criteria' | 'no-work-owed';
  /** The engine path that produced a no-work-owed BUILD outcome. */
  origin?: 'dispatch-boundary' | 'stall-remediation';
  /** Why — for an unsatisfied verdict, what's missing. */
  reason?: string;
  /** Epoch ms when this verdict was computed/written. */
  checkedAt: number;
  /** Set only on a kickback invalidation: which step re-opened this gate, and why. */
  kickback?: {
    from: StepName | 'decide-change';
    evidence: string;
    /** A stacked restack's cause; the legacy rebase refund credits only base refreshes. */
    cause?: RestackCause;
  };
  /** Optional additive authority for a previously judged pass after one replay. */
  preservation?: ReplayPreservationRecord;
  /** Optional versioned review coverage used only after defensive validation. */
  reviewCoverage?: ReviewCoverage;
  /** Present only on the existing `rebase` gate record while its effects apply. */
  rebaseOperation?: RebaseOperationRecord;
}

export const GATES_DIR = '.pipeline/gates';

/**
 * Resolve the on-disk path for a gate verdict record. A flat `.pipeline/gates`
 * file for the whole feature, or the per-region child path for a step that can
 * run separately under each child branch.
 */
export function verdictPathFor(dir: string, step: StepName, child?: ChildId): string {
  if (child === undefined) {
    return join(dir, GATES_DIR, `${step}.json`);
  }
  if (isRegionStep(step)) {
    return pipelinePathFor(dir, `gates/${step}.json`, child);
  }
  throw new Error(`gate verdict for whole-feature step "${step}" cannot be stored under a child`);
}

/**
 * Recompute a gate's objective verdict from on-disk evidence and persist it.
 * Wraps the existing per-step completion predicates (build/manual_test/finish)
 * and the new plan/stories predicates — a single uniform path.
 */
export async function computeAndWriteVerdict(
  dir: string,
  step: StepName,
  ctx: CompletionContext = {},
  options: {
    retainReplayPreservation?: boolean;
    outcome?: GateVerdict['outcome'];
    origin?: GateVerdict['origin'];
  } = {},
): Promise<GateVerdict> {
  const result = await checkGateCompletion(dir, step, ctx);
  const child = isRegionStep(step) ? ctx.activeChild : undefined;
  const prior = await readVerdict(dir, step, child);
  const verdict: GateVerdict = {
    satisfied: result.done,
    reason: result.reason,
    checkedAt: Date.now(),
    ...(child !== undefined && ctx.routedRound !== undefined ? { routedRound: ctx.routedRound } : {}),
    ...(!result.done || (options.outcome === undefined && result.acceptanceOutcome === undefined)
      ? {}
      : { outcome: options.outcome ?? result.acceptanceOutcome }),
    ...(!result.done || options.origin === undefined ? {} : { origin: options.origin }),
    // A validation-group join may re-check a preserved sibling without
    // dispatching a new judge. Keep its replay-bound authority while the
    // objective predicate remains satisfied; otherwise that bookkeeping pass
    // would erase the record that the rebase transition and finish fence use.
    ...(options.retainReplayPreservation && result.done && prior?.satisfied && prior.preservation
      ? { preservation: prior.preservation }
      : {}),
  };
  await writeVerdict(dir, step, verdict, child, { routedRound: ctx.routedRound });
  return verdict;
}

/** Persist a verdict (objective or kickback) to `.pipeline/gates/<step>.json`. */
export async function writeVerdict(
  dir: string,
  step: StepName,
  verdict: GateVerdict,
  child?: ChildId,
  options: { routedRound?: string } = {},
): Promise<void> {
  const path = verdictPathFor(dir, step, child);
  await mkdir(dirname(path), { recursive: true });
  // A normal rebase completion write (notably a no-op after a daemon restart)
  // must not erase an in-flight cross-file transition.  The descriptor is the
  // durable publication fence and restart authority until the transition
  // owner explicitly replaces it with its applied result.
  const prior = step === 'rebase' ? await readVerdict(dir, step) : undefined;
  const persistedVerdict =
    verdict.rebaseOperation === undefined && prior?.rebaseOperation !== undefined
      ? { ...verdict, rebaseOperation: prior.rebaseOperation }
      : { ...verdict };
  if (child !== undefined && isRegionStep(step) && options.routedRound !== undefined) {
    persistedVerdict.routedRound = options.routedRound;
  }
  // A transition spans gate records and state, so it cannot be one transaction.
  // Replacing each individual record atomically prevents a reader from seeing
  // truncated evidence and mistaking it for a legacy record.
  const temporaryPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(persistedVerdict, null, 2) + '\n', 'utf-8');
  await rename(temporaryPath, path);
}

/**
 * Prefix every skip-origin verdict `reason` carries, so a reader (and the
 * dashboard) can tell "this gate was deliberately not run" apart from "this
 * gate ran and its evidence passed".
 */
export const SKIP_VERDICT_PREFIX = 'skipped: ';

/** Verdict files from the retired pre-BUILD coverage judge can remain in
 * worktrees recreated from an older branch. They are not lifecycle evidence. */
const RETIRED_VERDICT_FILES = new Set(['coverage_binding.json']);

/**
 * Record a verdict-bearing gate that was resolved by a SKIP rather than by a
 * run (tier skip, track skip, config disable, `when:` false, upstream skip, or
 * an auto-mode advisory-step skip).
 *
 * Why this exists: `advanceTail` is the only place a run-step's objective
 * verdict is computed, and it is reached exclusively on the success tail. Every
 * skip path resolves the step and `continue`s, so the gate used to end the run
 * with NO verdict on disk at all — and `gateSatisfied` (selector.ts) then falls
 * back to the step-state flag, i.e. exactly the self-report the verdict layer
 * exists to distrust. A verdict-bearing step skipped for a tier or in auto
 * mode could therefore ship "done" with no `.pipeline/gates/<step>.json`
 * anywhere in the audit record.
 *
 * The verdict is `satisfied: true` because that is what the selector already
 * does with a skipped gate (`isSkipped` short-circuits ahead of
 * `gateSatisfied`) — this writes the fact down instead of changing it. The
 * `reason` names the skip cause so a skip is never mistaken for passing
 * evidence.
 */
export async function recordSkipVerdict(dir: string, step: StepName, cause: string): Promise<GateVerdict> {
  const verdict: GateVerdict = {
    satisfied: true,
    reason: `${SKIP_VERDICT_PREFIX}${cause}`,
    checkedAt: Date.now(),
  };
  await writeVerdict(dir, step, verdict);
  return verdict;
}

/** True when a persisted verdict records a skip rather than evaluated evidence. */
export function isSkipVerdict(verdict: GateVerdict | null | undefined): boolean {
  return verdict?.reason?.startsWith(SKIP_VERDICT_PREFIX) === true;
}

/** Read one gate's verdict, or null if absent/unreadable/malformed. */
export async function readVerdict(dir: string, step: StepName, child?: ChildId): Promise<GateVerdict | null> {
  try {
    const parsed = JSON.parse(await readFile(verdictPathFor(dir, step, child), 'utf-8'));
    if (!parsed || typeof parsed.satisfied !== 'boolean') return null;
    return parsed as GateVerdict;
  } catch {
    return null;
  }
}

/** Read every persisted gate verdict, keyed by step name. */
export async function readAllVerdicts(dir: string): Promise<Partial<Record<StepName, GateVerdict>>> {
  const out: Partial<Record<StepName, GateVerdict>> = {};
  let entries: string[];
  try {
    entries = await readdir(join(dir, GATES_DIR));
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.endsWith('.json') || RETIRED_VERDICT_FILES.has(entry)) continue;
    const step = entry.slice(0, -'.json'.length) as StepName;
    const v = await readVerdict(dir, step);
    if (v) out[step] = v;
  }
  return out;
}
