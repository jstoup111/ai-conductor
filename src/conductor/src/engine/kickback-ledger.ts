import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { BuildReviewRubricId } from '../types/config.js';
import type { ConductorEvent } from '../types/events.js';
import {
  parseBuildReviewInfrastructureFailure,
  type BuildReviewInfrastructureFailureReason,
} from './build-review-domain.js';
import { isBuildReviewCustomInfrastructureFailureReason } from './build-review-artifacts.js';
import { boundedHeadTailExcerpt } from './build-review-test-quality-preflight.js';
import { createConductStateLease } from './conduct-state-lease.js';
import type { ConductStateLeaseFailureKind } from './conduct-state-lease.js';
import { isAsBuiltGoverningReference, type AsBuiltGoverningReference } from './as-built-contract.js';
import { selectFeaturePlan } from './artifacts.js';
import { listExistingChildren, pipelinePathFor, type ChildId } from './child-context.js';
import { resolveActiveChild } from './child-cursor.js';
import { featureSlugOf, parseFeatureBranch } from './feature-branch-identity.js';
import { loadConfig } from './config.js';
import { makeGitRunner } from './rebase.js';
import { routingEligible } from './routing/route-types.js';
import { readState } from './state.js';

/** The latest infrastructure failure charged to a build-review rubric lap. */
export interface KickbackLastMechanicalFault {
  rubric: BuildReviewRubricId;
  reason: BuildReviewInfrastructureFailureReason;
  detail: string;
  lapId: string;
}

export interface KickbackBudgetAdjustment {
  id: string;
  kind: 'raise' | 'reset';
  beforeConsumed: number;
  afterConsumed: number;
  beforeLimit: number;
  afterLimit: number;
  operator: string;
  rationale: string;
  timestamp: string;
  haltGeneration: string;
  allowance?: 'laps' | 'growth' | 'restacks';
}

export interface KickbackCapEvidence {
  gate: string;
  consumed: number;
  limit: number;
  latestReason: string;
  haltGeneration: string;
  allowance?: 'laps' | 'growth' | 'restacks';
}

export interface KickbackResumeAuthorization {
  adjustmentId: string;
  haltGeneration: string;
  consumed: boolean;
}

/** Durable state for a gate's cross-dispatch kickback budget. */
export interface KickbackGateEntry {
  count: number;
  cumulative: number;
  /** Remediation rounds authorized for this gate, independent of plan growth. */
  laps?: number;
  /** Stable build-review work-order effects that already consumed this gate. */
  chargedEffectIds?: string[];
  mechanicalFaults?: number;
  /** Non-charging retry laps for test-suite infrastructure failures. */
  suiteInfrastructureRetries?: number;
  lastMechanicalFault?: KickbackLastMechanicalFault;
  /** Feature-specific cumulative limit authorized by an operator. */
  effectiveLimit?: number;
  /** Feature-specific remediation lap limit authorized by an operator. */
  effectiveLapCap?: number;
  /** Completed operator-authorized budget changes. */
  adjustments?: KickbackBudgetAdjustment[];
  /** Current-schema marker: an absent history is authoritatively empty. */
  adjustmentsKnown?: true;
  /** Read-only marker retained when a persisted adjustment history is malformed. */
  adjustmentsUnavailable?: boolean;
  /** A staged adjustment awaiting its audit event and durable application. */
  pendingAdjustment?: KickbackBudgetAdjustment;
  /** Typed evidence captured before a budget-cap halt. */
  capEvidence?: KickbackCapEvidence;
  /** Authorization for the daemon to resume one matching cap halt. */
  resumeAuthorization?: KickbackResumeAuthorization;
  treeHash: string | null;
  lastReason: string;
  priorVerdict: boolean;
  resolvedBefore: number;
}

/** Durable accounting for plan tasks added after the original plan was authored. */
export interface PlanGrowthRecord {
  authored: number;
  added: number;
  byGate: Record<string, number>;
}

/** Growth accounting with the caller's current task-addition cap applied. */
export interface PlanGrowth extends PlanGrowthRecord {
  remaining: number;
}

/** Growth accounting together with the source of its authored-task denominator. */
export interface PlanGrowthAccounting {
  growth: PlanGrowth;
  authoredSource: 'plan' | 'ledger' | 'unresolved';
}

/** Durable pending state for a remediable as-built finding appended to the plan. */
export interface PendingAsBuiltRemediationFinding {
  gate: 'architecture_review_as_built';
  finding: string;
  class: 'REMEDIABLE';
  governingClause: string;
  reference?: AsBuiltGoverningReference;
  summary: string;
  outcome: 'remediated';
}

/** One gate's uncharged authorization in the durable pending repair. */
export interface PendingRepairGateCharge {
  laps: number;
  growth: number;
}

/** Durable repair authorization that is charged only when BUILD dispatches. */
export interface PendingRepair {
  receiptId: string;
  charges: Partial<Record<'prd_audit' | 'architecture_review_as_built', PendingRepairGateCharge>>;
  taskIds: string[];
  /** Event-history prefix captured at ordinary repair admission. */
  costCheckpoint?: import('./verified-repair-cost.js').FeatureCostCheckpoint;
  /** Authoritative prd_audit criteria that admitted this repair. */
  prdAuditCriteria?: string[];
  /** Frozen review evidence required before the cap exception can be spent. */
  verifiedRepair?: {
    featureId: string;
    repairId: string;
    reviewedRevision: string;
    closedReferences: string[];
    outstandingReferences: string[];
    closureEvidence?: Record<string, string>;
    referenceLinks?: Record<string, string>;
  };
  /**
   * The complete review snapshot that admitted ordinary work.  It is retained
   * only when BUILD actually settles this receipt, so an abandoned plan edit
   * cannot become the next repair's comparison baseline.
   */
  baseline?: PreviousRepairEvidence;
}

export type VerifiedRepairGate = 'prd_audit' | 'architecture_review_as_built';

/** A previous repair's complete review baseline, owned by one feature. */
export interface PreviousRepairEvidence {
  version: 1;
  featureId: string;
  repairId: string;
  reviewedRevision: string;
  gates: Partial<
    Record<
      VerifiedRepairGate,
      {
        provenance: string;
        findings: Array<{ reference: string; summary: string }>;
      }
    >
  >;
  /** Event-log prefix retained across settlements for future cost continuity. */
  costCheckpoint?: import('./verified-repair-cost.js').FeatureCostCheckpoint;
}

/** Immutable feature-wide authorization for the one verified repair extension. */
export interface VerifiedRepairGrant {
  version: 1;
  featureId: string;
  repairId: string;
  settlementId: string;
  /** Gates that consumed the normal lap while admitting this one exception. */
  gates?: readonly VerifiedRepairGate[];
  /** Evidence retained for inspection; it is never inferred from task text. */
  closedReferences?: string[];
  outstandingReferences?: string[];
  /** Evidence is retained per closed baseline finding for inspection. */
  closureEvidence?: Record<string, string>;
  /**
   * The admitting review may stamp a fresh finding id (notably as-built
   * attempt-qualified ids).  Retain its link to the grant's original
   * outstanding reference so post-repair verification closes the right debt.
   */
  referenceLinks?: Record<string, string>;
}

/** Later verification remains attached to the grant and cannot change its owner. */
export interface VerifiedRepairOutcome {
  version: 1;
  featureId: string;
  repairId: string;
  status: 'unverified' | 'passed' | 'partial' | 'no_progress';
  closedReferences?: string[];
  outstandingReferences?: string[];
  blockers?: string[];
}

/** The plan-growth impact that a durable, not-yet-dispatched repair would incur. */
export interface PendingGrowthProjection {
  total: number;
  byGate: Record<string, number>;
  projected: number;
  minimumRaise?: number;
  exceedingGate?: 'prd_audit' | 'architecture_review_as_built';
}

/** Current allowance snapshot for one gate named by a pending repair. */
export interface PendingRepairSettlementBudget {
  gate: 'prd_audit' | 'architecture_review_as_built';
  lapCap: number;
  growthCap: number;
  growth: PlanGrowth;
  authoredSource: 'plan' | 'ledger' | 'unresolved';
}

/**
 * Project a pending repair's plan-growth charge without settling any of its
 * gate laps or durable accounting. Charge order is significant: it identifies
 * the first gate whose cumulative growth would exceed the cap.
 */
export function projectPendingGrowth(
  added: number,
  charges: PendingRepair['charges'] | undefined,
  cap: number | null,
): PendingGrowthProjection | undefined {
  if (charges === undefined) return undefined;

  const byGate: Record<string, number> = {};
  let total = 0;
  let cumulative = added;
  let exceedingGate: PendingGrowthProjection['exceedingGate'];
  for (const [gate, charge] of Object.entries(charges)) {
    if (charge === undefined) continue;
    total += charge.growth;
    cumulative += charge.growth;
    if (charge.growth > 0) byGate[gate] = charge.growth;
    if (cap !== null && exceedingGate === undefined && cumulative > cap) {
      exceedingGate = gate as PendingGrowthProjection['exceedingGate'];
    }
  }

  return {
    total,
    byGate,
    projected: added + total,
    ...(cap === null ? {} : { minimumRaise: Math.max(0, added + total - cap) }),
    ...(exceedingGate === undefined ? {} : { exceedingGate }),
  };
}

export type PendingRepairSettlementResult =
  | { kind: 'none' }
  | { kind: 'settled' }
  | { kind: 'exhausted'; gate: PendingRepairSettlementBudget['gate']; allowance: 'laps' | 'growth' };

export interface PlanGrowthEventSink {
  emit(
    event: Extract<ConductorEvent, { type: 'plan_growth' | 'verified_repair_granted' | 'verified_repair_outcome' }>,
  ): void | Promise<void>;
}

/** Durable, per-feature kickback state stored outside the feature branch. */
export interface KickbackLedger {
  version: 1;
  gates: Record<string, KickbackGateEntry>;
  /** A durable ledger could not be safely interpreted; never authorize writes from it. */
  unreadable?: true;
  /** Invalid entries do not erase healthy sibling accounting, but still fail closed. */
  unreadableGates?: string[];
  /** A malformed pending repair leaves plan-growth accounting unavailable. */
  unreadableGrowth?: true;
  growth?: PlanGrowthRecord;
  /** Feature-specific plan-growth cap authorized by an operator. */
  effectiveGrowthCap?: number;
  pendingAsBuiltRemediationFindings?: PendingAsBuiltRemediationFinding[];
  pendingRepair?: PendingRepair;
  previousRepair?: PreviousRepairEvidence;
  verifiedRepairGrant?: VerifiedRepairGrant;
  verifiedRepairOutcome?: VerifiedRepairOutcome;
  settlementReceipts?: Record<string, { gates: string[] }>;
  /** Applied-rebase operation ids whose build-review convergence laps were refunded. */
  convergenceCreditReceipts?: Record<string, { gate: 'build_review' }>;
  /** One routed repair round may exceed the build-review cumulative bound once. */
  routedRepairCredit?: { roundId: string; consumed?: true };
}

type PersistedKickbackGateEntry = Omit<
  KickbackGateEntry,
  'cumulative' | 'mechanicalFaults' | 'suiteInfrastructureRetries'
> & {
  cumulative?: number;
  mechanicalFaults?: number;
  suiteInfrastructureRetries?: number;
};

interface PersistedKickbackLedger {
  version: 1;
  gates: Record<string, PersistedKickbackGateEntry>;
  growth?: PlanGrowthRecord;
  effectiveGrowthCap?: number;
  pendingAsBuiltRemediationFindings?: PendingAsBuiltRemediationFinding[];
  pendingRepair?: PendingRepair;
  previousRepair?: PreviousRepairEvidence;
  verifiedRepairGrant?: VerifiedRepairGrant;
  verifiedRepairOutcome?: VerifiedRepairOutcome;
  settlementReceipts?: Record<string, { gates: string[] }>;
  convergenceCreditReceipts?: Record<string, { gate: 'build_review' }>;
  routedRepairCredit?: { roundId: string; consumed?: true };
}

export const KICKBACK_LEDGER_PATH = '.pipeline/kickback-ledger.json';

/**
 * Resolve the on-disk path for a kickback ledger record: today's flat
 * `.pipeline/kickback-ledger.json`, or the per-child path for a child branch.
 */
export function kickbackLedgerPathFor(root: string, child?: ChildId): string {
  return pipelinePathFor(root, 'kickback-ledger.json', child);
}

/** A feature-local ledger mutation could not obtain its exclusive lease. */
export class KickbackLedgerLeaseError extends Error {
  constructor(
    readonly kind: ConductStateLeaseFailureKind,
    message: string,
  ) {
    super(message);
    this.name = 'KickbackLedgerLeaseError';
  }
}

/**
 * Run one ledger read-modify-write transaction under the feature-local lease.
 * The private writer below deliberately bypasses this wrapper so one
 * transaction never attempts to acquire its own non-reentrant lease.
 */
export async function withKickbackLedgerLease<T>(
  projectRoot: string,
  operation: () => Promise<T>,
  child?: ChildId,
): Promise<T> {
  const lease = createConductStateLease(kickbackLedgerPathFor(projectRoot, child), {
    label: 'kickback-ledger',
  });
  let acquired = await lease.acquire();
  // A competing writer creates the lease directory just before it records
  // owner metadata.  That tiny window is neither a live nor ambiguous owner;
  // retry it briefly so concurrent ledger transactions remain serialized.
  for (
    let retry = 0;
    !acquired.ok &&
    acquired.kind === 'recovery_refused' &&
    acquired.message.includes('owner metadata is unavailable (ENOENT:') &&
    retry < 10;
    retry += 1
  ) {
    await delay(10);
    acquired = await lease.acquire();
  }
  if (!acquired.ok) throw new KickbackLedgerLeaseError(acquired.kind, acquired.message);

  let operationSucceeded = false;
  try {
    const result = await operation();
    operationSucceeded = true;
    return result;
  } finally {
    const released = await acquired.handle.release();
    if (!released.ok && operationSucceeded) throw new KickbackLedgerLeaseError('filesystem', released.message);
  }
}

/** A gate may be kicked back to BUILD this many times for one progress state. */
export const KICKBACK_LEDGER_MAX_PER_GATE = 2;
/** @deprecated Retained for direct-module consumers after the decomposition. */
export { KICKBACK_LEDGER_MAX_PER_GATE as MAX_KICKBACKS_PER_GATE };

/** Cumulative build-review failures allowed before human intervention is required. */
export const MAX_CUMULATIVE_KICKBACKS_BUILD_REVIEW = 5;

/** Mechanical build-review faults allowed before human intervention is required. */
export const MAX_MECHANICAL_FAULTS_BUILD_REVIEW = 3;

/** Test-suite infrastructure retries allowed before human intervention is required. */
export const MAX_SUITE_INFRASTRUCTURE_RETRIES = 2;

/** Matches the raw rubric diagnostic cap before its detail reaches durable state. */
const RUBRIC_FAILURE_DETAIL_CAP_BYTES = 2_048;

export interface BumpKickbackGateInput {
  treeHash: string | null;
  resolvedCount: number;
  reason: string;
}

export interface BumpKickbackGateResult {
  entry: KickbackGateEntry;
  /** True only after the cumulative build-review convergence cap is exceeded. */
  cumulativeExhausted: boolean;
  exhausted: boolean;
}

/** Result of applying a stable build-review effect to the kickback budget. */
export type ChargeBuildReviewEffectResult =
  | ({ status: 'charged' } & BumpKickbackGateResult)
  | { status: 'already-charged'; entry: KickbackGateEntry }
  | { status: 'unreadable'; reason: string };

/** Typed read boundary for callers that must never spend from corrupt state. */
export type KickbackLedgerReadResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'ok'; readonly ledger: KickbackLedger }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** Typed, fail-closed read for the as-built remediation seam. */
export type PendingAsBuiltRemediationFindingsReadResult =
  | { readonly kind: 'ok'; readonly findings: readonly PendingAsBuiltRemediationFinding[] }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** Typed mechanical-fault write for enforcement boundaries that fail closed. */
export type BumpMechanicalFaultsInLedgerResult =
  { readonly kind: 'ok'; readonly entry: KickbackGateEntry } | { readonly kind: 'unreadable'; readonly reason: string };

const NON_LAP_COUNTING_GATE_ENTRY_FIELDS = new Set([
  'count',
  'resolvedBefore',
  'effectiveLimit',
  'effectiveLapCap',
  'adjustments',
  'pendingAdjustment',
  'capEvidence',
  'resumeAuthorization',
]);

function isLapCountingValue(value: unknown): value is number | Record<string, number> {
  return (
    typeof value === 'number' ||
    (typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      Object.values(value).every((item) => typeof item === 'number'))
  );
}

/**
 * Credit every convergence counter carried by an entry without disturbing its
 * per-tree budget or the state used to determine that budget.
 */
export function creditKickbackGateLaps<Entry extends KickbackGateEntry>(entry: Entry): Entry {
  const { lastMechanicalFault: _lastMechanicalFault, ...lapCreditEntry } = entry;
  return Object.fromEntries(
    Object.entries(lapCreditEntry).map(([field, value]) => [
      field,
      !NON_LAP_COUNTING_GATE_ENTRY_FIELDS.has(field) && isLapCountingValue(value)
        ? typeof value === 'number'
          ? 0
          : {}
        : value,
    ]),
  ) as Entry;
}

function emptyLedger(): KickbackLedger {
  return { version: 1, gates: {} };
}

function unreadableLedger(
  gates: Record<string, KickbackGateEntry> = {},
  unreadableGates?: string[],
  unreadableGrowth = false,
): KickbackLedger {
  const ledger: KickbackLedger = { version: 1, gates };
  // Keep the durable-state result structurally compatible with legacy readers;
  // the typed sentinel is intentionally non-enumerable so it can never be
  // persisted accidentally by a spread/write path.
  Object.defineProperty(ledger, 'unreadable', { value: true, enumerable: false });
  if (unreadableGates?.length)
    Object.defineProperty(ledger, 'unreadableGates', { value: unreadableGates, enumerable: false });
  if (unreadableGrowth) Object.defineProperty(ledger, 'unreadableGrowth', { value: true, enumerable: false });
  return ledger;
}

function isLastMechanicalFault(value: unknown): value is KickbackLastMechanicalFault {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;

  const fault = value as Record<string, unknown>;
  const infrastructureFailure = parseBuildReviewInfrastructureFailure({
    kind: 'infrastructure-failure',
    rubric: fault.rubric,
    reason: fault.reason,
    detail: fault.detail,
  });
  // A project-defined rubric charges the same allowance under its own failure
  // vocabulary; rejecting it would make the gate unreadable after one fault.
  const customInfrastructureFailure =
    isNonEmptyString(fault.rubric) &&
    isBuildReviewCustomInfrastructureFailureReason(fault.reason) &&
    isNonEmptyString(fault.detail);
  return (
    (infrastructureFailure !== undefined || customInfrastructureFailure) &&
    typeof fault.lapId === 'string' &&
    fault.lapId.trim().length > 0
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isBudgetAdjustment(value: unknown): value is KickbackBudgetAdjustment {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const adjustment = value as Record<string, unknown>;
  return (
    isNonEmptyString(adjustment.id) &&
    (adjustment.kind === 'raise' || adjustment.kind === 'reset') &&
    isNonNegativeInteger(adjustment.beforeConsumed) &&
    isNonNegativeInteger(adjustment.afterConsumed) &&
    isNonNegativeInteger(adjustment.beforeLimit) &&
    isNonNegativeInteger(adjustment.afterLimit) &&
    isNonEmptyString(adjustment.operator) &&
    isNonEmptyString(adjustment.rationale) &&
    isNonEmptyString(adjustment.timestamp) &&
    isNonEmptyString(adjustment.haltGeneration) &&
    (adjustment.allowance === undefined ||
      adjustment.allowance === 'laps' ||
      adjustment.allowance === 'growth' ||
      adjustment.allowance === 'restacks')
  );
}

function isCapEvidence(value: unknown): value is KickbackCapEvidence {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const evidence = value as Record<string, unknown>;
  return (
    isNonEmptyString(evidence.gate) &&
    isNonNegativeInteger(evidence.consumed) &&
    isNonNegativeInteger(evidence.limit) &&
    isNonEmptyString(evidence.latestReason) &&
    isNonEmptyString(evidence.haltGeneration) &&
    (evidence.allowance === undefined ||
      evidence.allowance === 'laps' ||
      evidence.allowance === 'growth' ||
      evidence.allowance === 'restacks')
  );
}

function isResumeAuthorization(value: unknown): value is KickbackResumeAuthorization {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const authorization = value as Record<string, unknown>;
  return (
    isNonEmptyString(authorization.adjustmentId) &&
    isNonEmptyString(authorization.haltGeneration) &&
    typeof authorization.consumed === 'boolean'
  );
}

function isKickbackGateEntry(value: unknown): value is PersistedKickbackGateEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;

  const entry = value as Record<string, unknown>;
  return (
    typeof entry.count === 'number' &&
    (entry.cumulative === undefined || typeof entry.cumulative === 'number') &&
    (entry.laps === undefined || isNonNegativeInteger(entry.laps)) &&
    (entry.chargedEffectIds === undefined || isChargedEffectIds(entry.chargedEffectIds)) &&
    (entry.mechanicalFaults === undefined ||
      (typeof entry.mechanicalFaults === 'number' &&
        Number.isInteger(entry.mechanicalFaults) &&
        entry.mechanicalFaults >= 0)) &&
    (entry.suiteInfrastructureRetries === undefined || isNonNegativeInteger(entry.suiteInfrastructureRetries)) &&
    (entry.lastMechanicalFault === undefined || isLastMechanicalFault(entry.lastMechanicalFault)) &&
    (entry.effectiveLimit === undefined || isPositiveSafeInteger(entry.effectiveLimit)) &&
    (entry.effectiveLapCap === undefined || isPositiveSafeInteger(entry.effectiveLapCap)) &&
    (entry.adjustments === undefined ||
      (Array.isArray(entry.adjustments) && entry.adjustments.every(isBudgetAdjustment))) &&
    (entry.pendingAdjustment === undefined || isBudgetAdjustment(entry.pendingAdjustment)) &&
    (entry.capEvidence === undefined || isCapEvidence(entry.capEvidence)) &&
    (entry.resumeAuthorization === undefined || isResumeAuthorization(entry.resumeAuthorization)) &&
    (typeof entry.treeHash === 'string' || entry.treeHash === null) &&
    typeof entry.lastReason === 'string' &&
    typeof entry.priorVerdict === 'boolean' &&
    typeof entry.resolvedBefore === 'number'
  );
}

function isChargedEffectIds(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((effectId) => typeof effectId === 'string' && effectId.trim().length > 0) &&
    new Set(value).size === value.length
  );
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isRoutedRepairCredit(value: unknown): value is { roundId: string; consumed?: true } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const credit = value as Record<string, unknown>;
  return (
    /^r[1-9][0-9]*$/.test(typeof credit.roundId === 'string' ? credit.roundId : '') &&
    (credit.consumed === undefined || credit.consumed === true)
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPlanGrowthRecord(value: unknown): value is PlanGrowthRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const growth = value as Record<string, unknown>;
  return (
    isNonNegativeInteger(growth.authored) &&
    isNonNegativeInteger(growth.added) &&
    typeof growth.byGate === 'object' &&
    growth.byGate !== null &&
    !Array.isArray(growth.byGate) &&
    Object.entries(growth.byGate).every(([gate, count]) => gate.trim().length > 0 && isNonNegativeInteger(count))
  );
}

function isPendingAsBuiltRemediationFinding(value: unknown): value is PendingAsBuiltRemediationFinding {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const finding = value as Record<string, unknown>;
  return (
    finding.gate === 'architecture_review_as_built' &&
    typeof finding.finding === 'string' &&
    finding.finding.trim().length > 0 &&
    finding.class === 'REMEDIABLE' &&
    typeof finding.governingClause === 'string' &&
    finding.governingClause.trim().length > 0 &&
    (finding.reference === undefined || isAsBuiltGoverningReference(finding.reference)) &&
    typeof finding.summary === 'string' &&
    finding.summary.trim().length > 0 &&
    finding.outcome === 'remediated'
  );
}

/**
 * v2 is the first contract whose finding ids are engine-stamped. Earlier
 * pending rows retain provider-authored ids and may legitimately collide, so
 * only stamps that this engine can recognize carry a uniqueness invariant.
 */
export function isEngineStampedAsBuiltFindingId(value: string): boolean {
  return /^as-built:[^:]+:[1-9]\d*$/.test(value);
}

function isPendingAsBuiltRemediationFindings(value: unknown): value is PendingAsBuiltRemediationFinding[] {
  if (!Array.isArray(value) || !value.every(isPendingAsBuiltRemediationFinding)) return false;
  const engineStampedIds = value.map((finding) => finding.finding).filter(isEngineStampedAsBuiltFindingId);
  return new Set(engineStampedIds).size === engineStampedIds.length;
}

function isPendingRepairGateCharge(value: unknown): value is PendingRepairGateCharge {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const charge = value as Record<string, unknown>;
  return isPositiveSafeInteger(charge.laps) && isNonNegativeInteger(charge.growth);
}

function isPendingRepair(value: unknown): value is PendingRepair {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const repair = value as Record<string, unknown>;
  if (
    typeof repair.receiptId !== 'string' ||
    repair.receiptId.trim().length === 0 ||
    !Array.isArray(repair.taskIds) ||
    repair.taskIds.length === 0 ||
    !repair.taskIds.every((taskId) => typeof taskId === 'string' && taskId.trim().length > 0) ||
    new Set(repair.taskIds).size !== repair.taskIds.length ||
    typeof repair.charges !== 'object' ||
    repair.charges === null ||
    Array.isArray(repair.charges)
  )
    return false;
  if (repair.costCheckpoint !== undefined) {
    const checkpoint = repair.costCheckpoint as Record<string, unknown>;
    if (
      typeof checkpoint !== 'object' ||
      checkpoint === null ||
      Array.isArray(checkpoint) ||
      !(
        (checkpoint.kind === 'unavailable' && Object.keys(checkpoint).length === 1) ||
        (checkpoint.kind === 'available' &&
          Number.isSafeInteger(checkpoint.byteLength) &&
          (checkpoint.byteLength as number) >= 0 &&
          typeof checkpoint.sha256 === 'string' &&
          /^[a-f0-9]{64}$/.test(checkpoint.sha256))
      )
    )
      return false;
  }
  if (repair.verifiedRepair !== undefined) {
    const evidence = repair.verifiedRepair as Record<string, unknown>;
    if (
      typeof evidence !== 'object' ||
      evidence === null ||
      Array.isArray(evidence) ||
      !['featureId', 'repairId', 'reviewedRevision'].every((key) => isNonEmptyString(evidence[key])) ||
      !['closedReferences', 'outstandingReferences'].every(
        (key) => Array.isArray(evidence[key]) && (evidence[key] as unknown[]).every(isNonEmptyString),
      ) ||
      (evidence.closureEvidence !== undefined &&
        (typeof evidence.closureEvidence !== 'object' ||
          evidence.closureEvidence === null ||
          Array.isArray(evidence.closureEvidence) ||
          !Object.entries(evidence.closureEvidence).every(
            ([reference, text]) => isNonEmptyString(reference) && isNonEmptyString(text),
          ))) ||
      (evidence.referenceLinks !== undefined &&
        (typeof evidence.referenceLinks !== 'object' ||
          evidence.referenceLinks === null ||
          Array.isArray(evidence.referenceLinks) ||
          !Object.entries(evidence.referenceLinks).every(
            ([reference, target]) => isNonEmptyString(reference) && isNonEmptyString(target),
          )))
    )
      return false;
  }
  if (repair.baseline !== undefined && !isVerifiedRepairEvidence(repair.baseline)) return false;
  if (
    repair.prdAuditCriteria !== undefined &&
    (!Array.isArray(repair.prdAuditCriteria) ||
      !repair.prdAuditCriteria.every((criterion) => typeof criterion === 'string' && criterion.trim().length > 0) ||
      new Set(repair.prdAuditCriteria).size !== repair.prdAuditCriteria.length)
  )
    return false;
  const charges = repair.charges as Record<string, unknown>;
  const permittedGates = new Set(['prd_audit', 'architecture_review_as_built']);
  const entries = Object.entries(charges);
  return (
    entries.length > 0 &&
    entries.every(([gate, charge]) => permittedGates.has(gate) && isPendingRepairGateCharge(charge))
  );
}

function isSettlementReceipts(value: unknown): value is Record<string, { gates: string[] }> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([key, receipt]) =>
        key.trim().length > 0 &&
        typeof receipt === 'object' &&
        receipt !== null &&
        Array.isArray((receipt as { gates?: unknown }).gates) &&
        (receipt as { gates: unknown[] }).gates.every((gate) => typeof gate === 'string' && gate.trim().length > 0),
    )
  );
}

export function isVerifiedRepairEvidence(value: unknown): value is PreviousRepairEvidence {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const evidence = value as Record<string, unknown>;
  if (
    evidence.version !== 1 ||
    !isNonEmptyString(evidence.featureId) ||
    !isNonEmptyString(evidence.repairId) ||
    !isNonEmptyString(evidence.reviewedRevision) ||
    typeof evidence.gates !== 'object' ||
    evidence.gates === null ||
    Array.isArray(evidence.gates)
  )
    return false;
  if (evidence.costCheckpoint !== undefined && !isFeatureCostCheckpoint(evidence.costCheckpoint)) return false;
  return Object.entries(evidence.gates).every(
    ([gate, entry]) =>
      (gate === 'prd_audit' || gate === 'architecture_review_as_built') &&
      typeof entry === 'object' &&
      entry !== null &&
      !Array.isArray(entry) &&
      isNonEmptyString((entry as { provenance?: unknown }).provenance) &&
      Array.isArray((entry as { findings?: unknown }).findings) &&
      (entry as { findings: unknown[] }).findings.every(
        (finding) =>
          typeof finding === 'object' &&
          finding !== null &&
          !Array.isArray(finding) &&
          isNonEmptyString((finding as { reference?: unknown }).reference) &&
          isNonEmptyString((finding as { summary?: unknown }).summary),
      ),
  );
}

function isFeatureCostCheckpoint(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const checkpoint = value as Record<string, unknown>;
  return (
    (checkpoint.kind === 'unavailable' && Object.keys(checkpoint).length === 1) ||
    (checkpoint.kind === 'available' &&
      Number.isSafeInteger(checkpoint.byteLength) &&
      (checkpoint.byteLength as number) >= 0 &&
      typeof checkpoint.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(checkpoint.sha256))
  );
}

export function isVerifiedRepairGrant(value: unknown): value is VerifiedRepairGrant {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const grant = value as Record<string, unknown>;
  return (
    grant.version === 1 &&
    isNonEmptyString(grant.featureId) &&
    isNonEmptyString(grant.repairId) &&
    isNonEmptyString(grant.settlementId) &&
    (grant.gates === undefined ||
      (Array.isArray(grant.gates) &&
        grant.gates.every((gate) => gate === 'prd_audit' || gate === 'architecture_review_as_built'))) &&
    (grant.closedReferences === undefined ||
      (Array.isArray(grant.closedReferences) && grant.closedReferences.every(isNonEmptyString))) &&
    (grant.outstandingReferences === undefined ||
      (Array.isArray(grant.outstandingReferences) && grant.outstandingReferences.every(isNonEmptyString))) &&
    (grant.closureEvidence === undefined ||
      (typeof grant.closureEvidence === 'object' &&
        grant.closureEvidence !== null &&
        !Array.isArray(grant.closureEvidence) &&
        Object.entries(grant.closureEvidence).every(
          ([reference, evidence]) => isNonEmptyString(reference) && isNonEmptyString(evidence),
        ))) &&
    (grant.referenceLinks === undefined ||
      (typeof grant.referenceLinks === 'object' &&
        grant.referenceLinks !== null &&
        !Array.isArray(grant.referenceLinks) &&
        Object.entries(grant.referenceLinks).every(
          ([reference, target]) => isNonEmptyString(reference) && isNonEmptyString(target),
        )))
  );
}

/**
 * Apply the one feature-wide verified-repair grant rule to an in-memory
 * ledger. Callers persist the returned ledger while holding its lease.
 */
export function issueVerifiedRepairGrant(
  ledger: KickbackLedger,
  grant: VerifiedRepairGrant,
): { readonly kind: 'granted' | 'already-granted' | 'refused'; readonly ledger: KickbackLedger } {
  if (!isVerifiedRepairGrant(grant)) throw new Error('verified repair grant must be well-formed');
  const existing = ledger.verifiedRepairGrant;
  if (existing !== undefined) {
    if (
      existing.featureId === grant.featureId &&
      existing.settlementId === grant.settlementId &&
      existing.repairId === grant.repairId
    )
      return { kind: 'already-granted', ledger };
    return { kind: 'refused', ledger };
  }
  if (
    ledger.previousRepair === undefined ||
    ledger.previousRepair.featureId !== grant.featureId ||
    ledger.previousRepair.repairId !== grant.repairId
  )
    return { kind: 'refused', ledger };
  return { kind: 'granted', ledger: { ...ledger, verifiedRepairGrant: grant } };
}

function isVerifiedRepairOutcome(value: unknown): value is VerifiedRepairOutcome {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const outcome = value as Record<string, unknown>;
  return (
    outcome.version === 1 &&
    isNonEmptyString(outcome.featureId) &&
    isNonEmptyString(outcome.repairId) &&
    ['unverified', 'passed', 'partial', 'no_progress'].includes(outcome.status as string) &&
    [outcome.closedReferences, outcome.outstandingReferences, outcome.blockers].every(
      (references) => references === undefined || (Array.isArray(references) && references.every(isNonEmptyString)),
    ) &&
    // A passed repair cannot carry a currently blocking defect.  Keeping this
    // at the durable boundary prevents callers from manufacturing a success
    // record that contradicts the review result.
    !((outcome.status as string) === 'passed' &&
      ((Array.isArray(outcome.blockers) && outcome.blockers.length > 0) ||
        (Array.isArray(outcome.outstandingReferences) && outcome.outstandingReferences.length > 0)))
  );
}

/**
 * A baseline rolls forward for one feature, while a verified grant and its
 * outcome remain immutable evidence for the repair that spent the exception.
 */
export function hasValidVerifiedRepairOwnership(input: {
  previousRepair?: PreviousRepairEvidence;
  verifiedRepairGrant?: VerifiedRepairGrant;
  verifiedRepairOutcome?: VerifiedRepairOutcome;
}): boolean {
  const { previousRepair, verifiedRepairGrant: grant, verifiedRepairOutcome: outcome } = input;
  if (grant === undefined && outcome !== undefined) return false;
  if (previousRepair === undefined) return grant === undefined && outcome === undefined;
  if (grant !== undefined && grant.featureId !== previousRepair.featureId) return false;
  return (
    outcome === undefined ||
    (grant !== undefined && outcome.featureId === grant.featureId && outcome.repairId === grant.repairId)
  );
}

/** Atomically record one admitted round's gate charges; replay is a no-op. */
export async function settleRemediationRound(
  projectRoot: string,
  receiptId: string,
  gates: readonly string[],
  lapCap?: number,
): Promise<{ settled: boolean; capExceeded?: string }> {
  return withKickbackLedgerLease(projectRoot, async () => {
    const ledger = await readKickbackLedger(projectRoot);
    if (ledger.settlementReceipts?.[receiptId]) return { settled: false };
    const uniqueGates = [...new Set(gates)];
    for (const gate of uniqueGates) requireReadableGate(ledger, gate);
    if (lapCap !== undefined) {
      const capExceeded = uniqueGates.find((gate) => (ledger.gates[gate]?.laps ?? 0) >= lapCap);
      if (capExceeded !== undefined) return { settled: false, capExceeded };
    }
    const nextGates = { ...ledger.gates };
    for (const gate of uniqueGates) {
      const current = nextGates[gate] ?? {
        count: 0,
        cumulative: 0,
        treeHash: null,
        lastReason: '',
        priorVerdict: true,
        resolvedBefore: 0,
      };
      nextGates[gate] = { ...current, laps: (current.laps ?? 0) + 1 };
    }
    await writeKickbackLedgerUnsafe(projectRoot, {
      ...ledger,
      gates: nextGates,
      settlementReceipts: { ...ledger.settlementReceipts, [receiptId]: { gates: uniqueGates } },
    });
    return { settled: true };
  });
}

function normalizeKickbackLedger(ledger: PersistedKickbackLedger): KickbackLedger {
  return {
    ...ledger,
    gates: Object.fromEntries(
      Object.entries(ledger.gates).map(([gate, entry]) => [
        gate,
        {
          ...entry,
          cumulative: entry.cumulative ?? 0,
          mechanicalFaults: entry.mechanicalFaults ?? 0,
          ...(gate === 'build_review' ? { chargedEffectIds: entry.chargedEffectIds ?? [] } : {}),
        },
      ]),
    ),
  };
}

function normalizeKickbackGateEntry(value: unknown): PersistedKickbackGateEntry | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const entry = value as Record<string, unknown>;
  const withoutHistory: Record<string, unknown> = {
    ...entry,
    ...(entry.capEvidence === undefined
      ? {}
      : {
          capEvidence: {
            ...(entry.capEvidence as Record<string, unknown>),
            allowance: (entry.capEvidence as Record<string, unknown>).allowance ?? 'laps',
          },
        }),
  };
  const historyIsValid =
    entry.adjustments === undefined ||
    (Array.isArray(entry.adjustments) && entry.adjustments.every(isBudgetAdjustment));
  if (!historyIsValid) {
    delete withoutHistory.adjustments;
    withoutHistory.adjustmentsUnavailable = true;
  }

  return isKickbackGateEntry(withoutHistory) ? withoutHistory : undefined;
}

function parseKickbackLedger(value: unknown): KickbackLedger | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const ledger = value as Record<string, unknown>;
  if (
    ledger.version !== 1 ||
    typeof ledger.gates !== 'object' ||
    ledger.gates === null ||
    Array.isArray(ledger.gates)
  ) {
    return undefined;
  }

  const unreadableGates: string[] = [];
  const gates = Object.fromEntries(
    Object.entries(ledger.gates as Record<string, unknown>).flatMap(([gate, entry]) => {
      const normalized = normalizeKickbackGateEntry(entry);
      if (normalized === undefined) {
        unreadableGates.push(gate);
        return [];
      }
      return [[gate, normalized]];
    }),
  );
  // These are ledger-level enforcement records. Silently omitting either
  // creates fresh allowance or loses a durable remediation finding.
  if (ledger.growth !== undefined && !isPlanGrowthRecord(ledger.growth)) {
    return unreadableLedger(normalizeKickbackLedger({ version: 1, gates }).gates);
  }
  if (ledger.effectiveGrowthCap !== undefined && !isPositiveSafeInteger(ledger.effectiveGrowthCap)) {
    return unreadableLedger(normalizeKickbackLedger({ version: 1, gates }).gates);
  }
  if (
    ledger.pendingAsBuiltRemediationFindings !== undefined &&
    !isPendingAsBuiltRemediationFindings(ledger.pendingAsBuiltRemediationFindings)
  )
    return unreadableLedger(normalizeKickbackLedger({ version: 1, gates }).gates);
  if (ledger.pendingRepair !== undefined && !isPendingRepair(ledger.pendingRepair)) {
    return unreadableLedger(
      normalizeKickbackLedger({ version: 1, gates }).gates,
      ['prd_audit', 'architecture_review_as_built'],
      true,
    );
  }
  if (ledger.settlementReceipts !== undefined && !isSettlementReceipts(ledger.settlementReceipts)) {
    return unreadableLedger(normalizeKickbackLedger({ version: 1, gates }).gates);
  }
  const previousRepair = ledger.previousRepair;
  if (previousRepair !== undefined && !isVerifiedRepairEvidence(previousRepair)) {
    return unreadableLedger(normalizeKickbackLedger({ version: 1, gates }).gates);
  }
  const verifiedRepairGrant = ledger.verifiedRepairGrant;
  if (verifiedRepairGrant !== undefined && !isVerifiedRepairGrant(verifiedRepairGrant)) {
    return unreadableLedger(normalizeKickbackLedger({ version: 1, gates }).gates);
  }
  const verifiedRepairOutcome = ledger.verifiedRepairOutcome;
  if (verifiedRepairOutcome !== undefined && !isVerifiedRepairOutcome(verifiedRepairOutcome)) {
    return unreadableLedger(normalizeKickbackLedger({ version: 1, gates }).gates);
  }
  if (!hasValidVerifiedRepairOwnership({ previousRepair, verifiedRepairGrant, verifiedRepairOutcome })) {
    return unreadableLedger(normalizeKickbackLedger({ version: 1, gates }).gates);
  }
  const receipts = ledger.convergenceCreditReceipts;
  if (
    receipts !== undefined &&
    (typeof receipts !== 'object' ||
      receipts === null ||
      Array.isArray(receipts) ||
      !Object.entries(receipts).every(
        ([id, receipt]) =>
          id.trim().length > 0 &&
          typeof receipt === 'object' &&
          receipt !== null &&
          !Array.isArray(receipt) &&
          (receipt as { gate?: unknown }).gate === 'build_review',
      ))
  )
    return unreadableLedger(normalizeKickbackLedger({ version: 1, gates }).gates);
  if (ledger.routedRepairCredit !== undefined && !isRoutedRepairCredit(ledger.routedRepairCredit)) {
    return unreadableLedger(normalizeKickbackLedger({ version: 1, gates }).gates);
  }
  const parsed: PersistedKickbackLedger = {
    version: 1,
    gates,
    ...(ledger.growth !== undefined && isPlanGrowthRecord(ledger.growth) ? { growth: ledger.growth } : {}),
    ...(ledger.effectiveGrowthCap !== undefined && isPositiveSafeInteger(ledger.effectiveGrowthCap)
      ? { effectiveGrowthCap: ledger.effectiveGrowthCap }
      : {}),
    ...(ledger.pendingAsBuiltRemediationFindings !== undefined &&
    isPendingAsBuiltRemediationFindings(ledger.pendingAsBuiltRemediationFindings)
      ? { pendingAsBuiltRemediationFindings: ledger.pendingAsBuiltRemediationFindings }
      : {}),
    ...(ledger.pendingRepair !== undefined && isPendingRepair(ledger.pendingRepair)
      ? { pendingRepair: ledger.pendingRepair }
      : {}),
    ...(previousRepair === undefined ? {} : { previousRepair }),
    ...(verifiedRepairGrant === undefined ? {} : { verifiedRepairGrant }),
    ...(verifiedRepairOutcome === undefined ? {} : { verifiedRepairOutcome }),
    ...(ledger.settlementReceipts === undefined ? {} : { settlementReceipts: ledger.settlementReceipts }),
    ...(receipts === undefined
      ? {}
      : { convergenceCreditReceipts: receipts as Record<string, { gate: 'build_review' }> }),
    ...(ledger.routedRepairCredit === undefined ? {} : { routedRepairCredit: ledger.routedRepairCredit }),
  };
  const normalized = normalizeKickbackLedger(parsed);
  return unreadableGates.length > 0 ? unreadableLedger(normalized.gates, unreadableGates) : normalized;
}

/**
 * True when the ledger ENVELOPE could not be interpreted — an unsupported
 * version, a corrupt document, or an unreadable file. adr-2026-08-31 decision 3
 * reserves whole-ledger rejection for exactly that: one malformed gate entry
 * never invalidates a sibling gate's counts, so a per-gate invalidity is
 * reported by `isUnreadableKickbackGate` instead.
 */
export function isUnreadableKickbackLedger(ledger: KickbackLedger): boolean {
  return ledger.unreadable === true && ledger.unreadableGates === undefined;
}

/** True when THIS gate's durable state must not be used to authorize anything. */
export function isUnreadableKickbackGate(ledger: KickbackLedger, gate: string): boolean {
  return isUnreadableKickbackLedger(ledger) || (ledger.unreadableGates?.includes(gate) ?? false);
}

/** True when durable plan-growth accounting must not authorize new work. */
export function isUnreadableKickbackGrowth(ledger: KickbackLedger): boolean {
  return isUnreadableKickbackLedger(ledger) || ledger.unreadableGrowth === true;
}

/** Every gate whose own entry failed validation, for reporting it as unavailable. */
export function unreadableKickbackGates(ledger: KickbackLedger): readonly string[] {
  return ledger.unreadableGates ?? [];
}

function requireReadableLedger(ledger: KickbackLedger): void {
  if (isUnreadableKickbackLedger(ledger)) {
    throw new Error('kickback ledger is unreadable');
  }
}

function requireReadableGrowth(ledger: KickbackLedger): void {
  if (isUnreadableKickbackGrowth(ledger)) {
    throw new Error('plan growth is unreadable');
  }
}

function requireReadableGate(ledger: KickbackLedger, gate: string): void {
  requireReadableLedger(ledger);
  if (isUnreadableKickbackGate(ledger, gate)) {
    throw new Error(`kickback ledger gate '${gate}' is unreadable`);
  }
}

/**
 * Read durable kickback state. Only ENOENT is an empty base case. Every other
 * failure is typed so callers retain their existing needs-human boundary rather
 * than accidentally treating damaged accounting as fresh allowance.
 */
export async function readKickbackLedgerResult(
  projectRoot: string,
  child?: ChildId,
): Promise<KickbackLedgerReadResult> {
  const ledgerPath = kickbackLedgerPathFor(projectRoot, child);

  try {
    const parsed: unknown = JSON.parse(await readFile(ledgerPath, 'utf-8'));
    const ledger = parseKickbackLedger(parsed);
    if (ledger && !isUnreadableKickbackLedger(ledger)) return { kind: 'ok', ledger };

    if (typeof parsed === 'object' && parsed !== null && (parsed as { version?: unknown }).version !== 1) {
      return { kind: 'unreadable', reason: 'kickback ledger has an unsupported version' };
    }
    return { kind: 'unreadable', reason: 'kickback ledger is corrupt' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
    return {
      kind: 'unreadable',
      reason: `kickback ledger is unreadable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Read pending as-built remediation findings without mutating the ledger.
 * Damaged durable state remains unavailable so callers cannot mistake it for
 * an empty prior-findings set.
 */
export async function readPendingAsBuiltRemediationFindings(
  projectRoot: string,
): Promise<PendingAsBuiltRemediationFindingsReadResult> {
  const result = await readKickbackLedgerResult(projectRoot);
  if (result.kind === 'unreadable') {
    return {
      kind: 'unreadable',
      reason: `${result.reason} at ${join(projectRoot, KICKBACK_LEDGER_PATH)}`,
    };
  }
  const findings = [...(result.kind === 'ok' ? (result.ledger.pendingAsBuiltRemediationFindings ?? []) : [])];
  // Open route records are durable pending-remediation state too.  They are
  // intentionally read through the routing parser so a damaged ref is never
  // silently projected as an empty prior-findings set.
  const state = await readState(join(projectRoot, '.pipeline', 'conduct-state.json'));
  // The branch identity survives a recreated worktree; conduct-state does
  // not.  Prefer it when the flat state file was lost.
  let slug = state.ok ? state.value.feature_desc : undefined;
  if (!slug) {
    try {
      const branch = await makeGitRunner(projectRoot)(['symbolic-ref', '--quiet', '--short', 'HEAD']);
      if (branch.exitCode === 0) slug = featureSlugOf(parseFeatureBranch(branch.stdout.trim()));
    } catch {
      /* no branch identity means no routed projection */
    }
  }
  if (slug) {
    try {
      const config = await loadConfig(projectRoot);
      const cursor = config.ok ? await resolveActiveChild(projectRoot, slug) : undefined;
      if (config.ok && cursor && routingEligible(cursor, config.config)) {
        const { pendingAsBuiltFindingsFromRoutes } = await import('./routing/round-receipt.js');
        for (const finding of await pendingAsBuiltFindingsFromRoutes(projectRoot, slug, {
          cursor,
          config: config.config,
        })) {
          if (
            !findings.some((existing) => existing.finding === finding.finding && existing.summary === finding.summary)
          )
            findings.push(finding);
        }
      }
    } catch (error) {
      return {
        kind: 'unreadable',
        reason: `routed pending findings are unreadable: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  return { kind: 'ok', findings };
}

/** Read durable state while retaining valid sibling gates for diagnostics. */
export async function readKickbackLedger(projectRoot: string, child?: ChildId): Promise<KickbackLedger> {
  const ledgerPath = kickbackLedgerPathFor(projectRoot, child);
  const result = await readKickbackLedgerResult(projectRoot, child);
  if (result.kind === 'ok') {
    if (result.ledger.unreadable) {
      console.warn(`[kickback-ledger] corrupt ledger gate entry at ${ledgerPath}; retaining sibling counts`);
    }
    return result.ledger;
  }
  if (result.kind === 'absent') return emptyLedger();
  if (result.reason.includes('unsupported version')) {
    console.warn(`[kickback-ledger] unsupported ledger version at ${ledgerPath}`);
  } else if (result.reason.startsWith('kickback ledger is unreadable:')) {
    console.warn(
      `[kickback-ledger] unable to read ledger at ${ledgerPath}: ${result.reason.slice('kickback ledger is unreadable: '.length)}`,
    );
  } else {
    console.warn(`[kickback-ledger] corrupt ledger at ${ledgerPath}`);
  }
  return unreadableLedger();
}

/**
 * Read the test-suite infrastructure retry counter. Unlike ordinary ledger
 * reads, this counter fails closed for corrupt durable state. A fresh ledger
 * (or one without a test_suite entry) has spent no retry allowance yet.
 * Pass the same `child` the bump writes to, or a stacked child never sees
 * its own count (#3571).
 */
export async function readSuiteInfrastructureRetries(
  projectRoot: string,
  child?: ChildId,
): Promise<number | 'unreadable'> {
  const ledger = await readKickbackLedger(projectRoot, child);
  if (isUnreadableKickbackGate(ledger, 'test_suite')) return 'unreadable';
  return ledger.gates.test_suite?.suiteInfrastructureRetries ?? 0;
}

/**
 * Re-attach, verbatim, any on-disk gate entry that failed validation and is not
 * being rewritten. adr-2026-08-31 decision 4 forbids repairing, defaulting, or
 * inferring a failed value; scoping invalidity to its own gate (decision 3)
 * must therefore not silently erase that gate's durable record when a sibling
 * gate is written. Runs under the ledger lease, so the read is not racy.
 */
async function withPreservedUnreadableGates(ledgerPath: string, ledger: KickbackLedger): Promise<KickbackLedger> {
  let stored: unknown;
  try {
    stored = JSON.parse(await readFile(ledgerPath, 'utf-8'));
  } catch {
    return ledger;
  }
  const storedLedger = stored as { gates?: unknown; pendingRepair?: unknown } | null;
  const gates = storedLedger?.gates;
  if (typeof gates !== 'object' || gates === null || Array.isArray(gates)) return ledger;
  const preserved: Record<string, unknown> = {};
  for (const [gate, entry] of Object.entries(gates as Record<string, unknown>)) {
    if (gate in ledger.gates) continue;
    if (normalizeKickbackGateEntry(entry) === undefined) preserved[gate] = entry;
  }
  const withPreservedGates =
    Object.keys(preserved).length === 0
      ? ledger
      : ({ ...ledger, gates: { ...ledger.gates, ...preserved } } as KickbackLedger);
  // A malformed pending repair must remain durable across a healthy sibling
  // write. Otherwise that write would silently turn a fail-closed repair
  // allowance into a fresh one on the next read.
  if (storedLedger?.pendingRepair !== undefined && !isPendingRepair(storedLedger.pendingRepair)) {
    return { ...withPreservedGates, pendingRepair: storedLedger.pendingRepair } as unknown as KickbackLedger;
  }
  return withPreservedGates;
}

/** Write the ledger atomically, so readers never observe a partially written file. */
async function writeKickbackLedgerUnsafe(projectRoot: string, ledger: KickbackLedger, child?: ChildId): Promise<void> {
  if (
    child !== undefined &&
    (ledger.growth !== undefined || ledger.effectiveGrowthCap !== undefined || ledger.pendingRepair !== undefined)
  ) {
    throw new Error('child kickback ledgers cannot contain plan growth, effective growth caps, or pending repairs');
  }
  const ledgerPath = kickbackLedgerPathFor(projectRoot, child);
  const ledgerDir = dirname(ledgerPath);
  const tempPath = join(ledgerDir, `.kickback-ledger.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);

  await mkdir(ledgerDir, { recursive: true });
  try {
    await writeFile(tempPath, JSON.stringify(await withPreservedUnreadableGates(ledgerPath, ledger), null, 2));
    await rename(tempPath, ledgerPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Write a feature ledger while its caller already owns the ledger lease.
 *
 * Routing receipt settlement needs to atomically coordinate a ref CAS with a
 * ledger update.  Exporting the unlocked half keeps that operation from
 * accidentally taking the non-reentrant lease a second time; callers must
 * therefore be inside `withKickbackLedgerLease`.
 */
export async function writeKickbackLedgerUnlocked(projectRoot: string, ledger: KickbackLedger): Promise<void> {
  await writeKickbackLedgerUnsafe(projectRoot, ledger);
}

/** Remove the ledger when a genuinely fresh feature session begins. */
export async function clearKickbackLedger(projectRoot: string): Promise<void> {
  await withKickbackLedgerLease(projectRoot, async () => {
    await rm(join(projectRoot, KICKBACK_LEDGER_PATH), { force: true });
  });
  for (const child of await listExistingChildren(projectRoot)) {
    await withKickbackLedgerLease(
      projectRoot,
      async () => {
        await rm(kickbackLedgerPathFor(projectRoot, child), { force: true });
      },
      child,
    );
  }
}

function withRemaining(growth: PlanGrowthRecord, cap: number): PlanGrowth {
  return {
    ...growth,
    byGate: { ...growth.byGate },
    remaining: Math.max(0, cap - growth.added),
  };
}

function growthTotalsAgree(growth: PlanGrowthRecord): boolean {
  return Object.values(growth.byGate).reduce((total, count) => total + count, 0) === growth.added;
}

const AUTHORED_TASK_HEADING = /^#{1,6}\s+Task\s+([A-Za-z0-9._-]+)(?::|\s[—–]|\s*$)/gim;

/** Count the sealed plan's authored headings, excluding remediation and pending work. */
export function countAuthoredTaskHeadings(plan: string, pendingTaskIds: ReadonlySet<string> = new Set()): number {
  return [...plan.matchAll(AUTHORED_TASK_HEADING)].filter(
    (match) => !match[1]!.startsWith('rem-') && !pendingTaskIds.has(match[1]!),
  ).length;
}

/** The legacy flat ledger counts every plan task except an uncharged pending repair. */
function countFlatPlanTaskHeadings(plan: string, pendingTaskIds: ReadonlySet<string>): number {
  return [...plan.matchAll(AUTHORED_TASK_HEADING)].filter((match) => !pendingTaskIds.has(match[1]!)).length;
}

async function deriveGrowthFromActivePlan(
  projectRoot: string,
  pendingTaskIds: ReadonlySet<string> = new Set(),
  { routed = false }: { readonly routed?: boolean } = {},
): Promise<{ growth: PlanGrowthRecord; resolved: boolean }> {
  const state = await readState(join(projectRoot, '.pipeline', 'conduct-state.json'));
  const featureDesc = state.ok ? state.value.feature_desc : undefined;
  const selection = await selectFeaturePlan(projectRoot, featureDesc);
  if (selection.kind !== 'resolved') {
    return { growth: { authored: 0, added: 0, byGate: {} }, resolved: false };
  }

  try {
    const plan = await readFile(selection.path, 'utf-8');
    const authored = routed
      ? countAuthoredTaskHeadings(plan, pendingTaskIds)
      : countFlatPlanTaskHeadings(plan, pendingTaskIds);
    return { growth: { authored, added: 0, byGate: {} }, resolved: true };
  } catch (error) {
    console.warn(
      `[kickback-ledger] unable to derive growth from active plan ${selection.path}: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
    return { growth: { authored: 0, added: 0, byGate: {} }, resolved: false };
  }
}

/** One accounting view, resolved before its flat or routed reconciliation runs. */
type GrowthAccountingSnapshot =
  | { readonly kind: 'flat'; readonly configurationUnavailable: boolean }
  | {
      readonly kind: 'routed';
      readonly pendingAllocationTaskIds: ReadonlySet<string>;
      readonly sealedAuthored: number | undefined;
    };

/**
 * Resolve the routed receipt exactly once. Its pending allocations and sealed
 * denominator must always come from that one durable view.
 */
async function resolveGrowthAccountingSnapshot(projectRoot: string): Promise<GrowthAccountingSnapshot> {
  const state = await readState(join(projectRoot, '.pipeline', 'conduct-state.json'));
  const slug = state.ok ? state.value.feature_desc : undefined;
  const hasChildState = await access(join(projectRoot, '.pipeline', 'children'))
    .then(() => true)
    .catch(() => false);
  if (!slug || !hasChildState) return { kind: 'flat', configurationUnavailable: false };

  try {
    const config = await loadConfig(projectRoot);
    if (!config.ok) return { kind: 'flat', configurationUnavailable: true };
    const cursor = await resolveActiveChild(projectRoot, slug);
    if (!routingEligible(cursor, config.config)) return { kind: 'flat', configurationUnavailable: false };

    const { readRoutedGrowthSnapshot } = await import('./routing/round-receipt.js');
    const snapshot = await readRoutedGrowthSnapshot(projectRoot, slug, { cursor, config: config.config });
    return {
      kind: 'routed',
      pendingAllocationTaskIds: new Set(snapshot.pendingAllocationTaskIds),
      sealedAuthored: snapshot.sealedAuthored,
    };
  } catch (error) {
    // A route snapshot is indivisible: falling back after only one of its
    // inputs failed could pair stale pending ids with a leaf denominator.
    throw new Error(
      `routed sealed growth denominator is unreadable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function reconcileFlatGrowth(
  projectRoot: string,
  cap: number,
  options: { persist: boolean },
  ledger: KickbackLedger,
  pendingGrowth: boolean,
  snapshot: Extract<GrowthAccountingSnapshot, { kind: 'flat' }>,
): Promise<PlanGrowthAccounting> {
  if (snapshot.configurationUnavailable) {
    return {
      growth: withRemaining(ledger.growth ?? { authored: 0, added: 0, byGate: {} }, cap),
      authoredSource: 'unresolved',
    };
  }

  const stored = ledger.growth;
  const derived = await deriveGrowthFromActivePlan(
    projectRoot,
    new Set(pendingGrowth ? (ledger.pendingRepair?.taskIds ?? []) : []),
  );
  const authoredSource = derived.resolved ? 'plan' : stored ? 'ledger' : 'unresolved';

  if (!stored) return { growth: withRemaining(derived.growth, cap), authoredSource };

  const matchesPlan =
    !derived.resolved ||
    (pendingGrowth
      ? stored.authored === derived.growth.authored
      : stored.authored + stored.added === derived.growth.authored);
  if (growthTotalsAgree(stored) && matchesPlan) return { growth: withRemaining(stored, cap), authoredSource };
  if (growthTotalsAgree(stored) && derived.resolved) {
    const reconciled = {
      authored: Math.max(0, derived.growth.authored - stored.added),
      added: stored.added,
      byGate: { ...stored.byGate },
    };
    if (options.persist) await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, growth: reconciled });
    return { growth: withRemaining(reconciled, cap), authoredSource };
  }
  console.warn('[kickback-ledger] impossible growth record; recomputing from the active plan');
  if (options.persist) await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, growth: derived.growth });
  return { growth: withRemaining(derived.growth, cap), authoredSource };
}

async function reconcileRoutedGrowth(
  projectRoot: string,
  cap: number,
  options: { persist: boolean },
  ledger: KickbackLedger,
  pendingGrowth: boolean,
  snapshot: Extract<GrowthAccountingSnapshot, { kind: 'routed' }>,
): Promise<PlanGrowthAccounting> {
  const stored = ledger.growth;
  if (snapshot.sealedAuthored !== undefined) {
    if (stored && (!growthTotalsAgree(stored) || stored.authored !== snapshot.sealedAuthored)) {
      throw new Error(
        `stored authored denominator ${stored.authored} disagrees with routed sealed denominator ${snapshot.sealedAuthored}`,
      );
    }
    const growth = stored ?? { authored: snapshot.sealedAuthored, added: 0, byGate: {} };
    if (!stored && options.persist) await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, growth });
    return { growth: withRemaining(growth, cap), authoredSource: stored ? 'ledger' : 'plan' };
  }

  const derived = await deriveGrowthFromActivePlan(
    projectRoot,
    new Set([...(pendingGrowth ? (ledger.pendingRepair?.taskIds ?? []) : []), ...snapshot.pendingAllocationTaskIds]),
    { routed: true },
  );
  // A shared repair may be admitted again against the rem task that an
  // earlier round already appended and settled. Its task id is present in
  // the new receipt, but excluding it would erase that settled growth from
  // the comparison. Keep a view that excludes routed allocations only so
  // either shape can prove the same sealed denominator.
  const derivedWithFlatPending = pendingGrowth
    ? await deriveGrowthFromActivePlan(projectRoot, snapshot.pendingAllocationTaskIds, { routed: true })
    : derived;
  const authoredSource = derived.resolved ? 'plan' : stored ? 'ledger' : 'unresolved';

  if (!stored) {
    // The first plan read seals the authored denominator. Later routed
    // entries can write rem blocks on another child branch, so deriving again
    // from whichever plan happens to be checked out would turn that branch
    // movement into free (or phantom) feature growth.
    if (options.persist && derived.resolved) {
      await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, growth: derived.growth });
    }
    return { growth: withRemaining(derived.growth, cap), authoredSource };
  }

  if (stored.authored === 0 && derived.resolved && derived.growth.authored > 0) {
    throw new Error(`stored authored denominator 0 disagrees with sealed plan denominator ${derived.growth.authored}`);
  }

  // `deriveGrowthFromActivePlan` already excludes every `rem-*` heading, so
  // its authored count is the sealed baseline, not the plan's total task
  // count. A settled append therefore changes `added` but must never be
  // folded back into the denominator being reconciled.
  //
  // A pending new task is excluded from `derived`, retaining every earlier
  // settled append. If the receipt instead reuses an already-settled task,
  // `derivedWithFlatPending` preserves that task in the count. Both forms
  // must agree with the sealed baseline; no other denominator is accepted.
  const expectedDerivedAuthored = stored.authored;
  const legacyExpectedDerivedAuthored = stored.authored + stored.added;
  const matchesPlan =
    !derived.resolved ||
    expectedDerivedAuthored === derived.growth.authored ||
    legacyExpectedDerivedAuthored === derived.growth.authored ||
    (derivedWithFlatPending.resolved &&
      (expectedDerivedAuthored === derivedWithFlatPending.growth.authored ||
        legacyExpectedDerivedAuthored === derivedWithFlatPending.growth.authored));
  if (growthTotalsAgree(stored) && matchesPlan) {
    return { growth: withRemaining(stored, cap), authoredSource };
  }

  // The sealed authored denominator is immutable. Re-deriving it from a
  // leaf plan can silently refund routed growth, so disagreement fails
  // closed instead of rewriting the denominator.
  if (growthTotalsAgree(stored) && derived.resolved && !matchesPlan) {
    throw new Error(
      `stored authored denominator ${stored.authored} disagrees with sealed plan denominator ${derived.growth.authored}`,
    );
  }

  console.warn('[kickback-ledger] impossible growth record; recomputing from the active plan');
  if (options.persist) {
    await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, growth: derived.growth });
  }
  return { growth: withRemaining(derived.growth, cap), authoredSource };
}

/**
 * Read growth accounting, deriving its initial authored denominator only from
 * the feature's resolved plan. Routed receipts retain their sealed denominator;
 * flat features retain their established active-plan reconciliation.
 */
export async function readGrowthAccounting(
  projectRoot: string,
  cap: number,
  options: { persist: boolean },
): Promise<PlanGrowthAccounting> {
  return withKickbackLedgerLease(projectRoot, async () => {
    const ledger = await readKickbackLedger(projectRoot);
    requireReadableLedger(ledger);
    requireReadableGrowth(ledger);
    const pendingGrowth = Object.values(ledger.pendingRepair?.charges ?? {}).some((charge) => charge.growth > 0);
    const snapshot = await resolveGrowthAccountingSnapshot(projectRoot);
    switch (snapshot.kind) {
      case 'flat':
        return reconcileFlatGrowth(projectRoot, cap, options, ledger, pendingGrowth, snapshot);
      case 'routed':
        return reconcileRoutedGrowth(projectRoot, cap, options, ledger, pendingGrowth, snapshot);
    }
  });
}

export async function readGrowth(projectRoot: string, cap: number): Promise<PlanGrowth> {
  return (await readGrowthAccounting(projectRoot, cap, { persist: true })).growth;
}

/** Persist a growth update and publish the resulting cap state on the event spine. */
export async function recordGrowth(
  projectRoot: string,
  growth: PlanGrowthRecord,
  options: { cap?: number; events?: PlanGrowthEventSink; prepareOnly?: true } = {},
): Promise<PlanGrowth> {
  if (!isPlanGrowthRecord(growth) || !growthTotalsAgree(growth)) {
    throw new Error('plan growth must have non-negative counts whose gate total equals added');
  }

  const cap = options.cap ?? growth.added;
  // Settlement already owns the ledger lease and must remain all-or-nothing
  // with its lap writes. Reuse this growth transition there without taking a
  // nested lease; the caller persists the returned record in its one write.
  if (options.prepareOnly) return withRemaining(growth, cap);
  const recorded = await withKickbackLedgerLease(projectRoot, async () => {
    const ledger = await readKickbackLedger(projectRoot);
    requireReadableLedger(ledger);
    requireReadableGrowth(ledger);
    const next = withRemaining(growth, cap);
    await writeKickbackLedgerUnsafe(projectRoot, {
      ...ledger,
      growth: { authored: growth.authored, added: growth.added, byGate: { ...growth.byGate } },
    });
    return next;
  });
  await options.events?.emit({ type: 'plan_growth', ...recorded });
  return recorded;
}

/**
 * Consume a gate's kickback budget, resetting it only when observable progress
 * occurred. Failure text is diagnostic data, never part of the budget key.
 */
export function bumpKickbackGate(
  entry: KickbackGateEntry | undefined,
  input: BumpKickbackGateInput,
): BumpKickbackGateResult {
  const previous: KickbackGateEntry = entry ?? {
    count: 0,
    cumulative: 0,
    treeHash: null,
    lastReason: '',
    // `true` is the consumed/no-pending-baseline state. The conductor writes
    // `false` only while a D2 kickback-to-build baseline is waiting to be
    // checked, then clears it back to true after that single use.
    priorVerdict: true,
    resolvedBefore: input.resolvedCount,
    adjustmentsKnown: true,
  };
  const madeProgress = previous.treeHash !== input.treeHash || input.resolvedCount > previous.resolvedBefore;
  const nextCount = madeProgress ? 1 : Math.min(previous.count + 1, KICKBACK_LEDGER_MAX_PER_GATE);

  const nextEntry: KickbackGateEntry = {
    ...previous,
    ...(entry === undefined ? { adjustmentsKnown: true as const } : {}),
    count: nextCount,
    cumulative: previous.cumulative + 1,
    treeHash: input.treeHash,
    lastReason: input.reason,
    resolvedBefore: input.resolvedCount,
  };

  return {
    entry: nextEntry,
    cumulativeExhausted: nextEntry.cumulative > (nextEntry.effectiveLimit ?? MAX_CUMULATIVE_KICKBACKS_BUILD_REVIEW),
    exhausted: !madeProgress && previous.count >= KICKBACK_LEDGER_MAX_PER_GATE,
  };
}

/**
 * Charge one stable build-review effect. Replaying an already charged id is a
 * no-op, so an interrupted work-order route cannot spend the same lap twice.
 */
export function chargeBuildReviewEffect(
  entry: KickbackGateEntry | undefined,
  effectId: string,
  input: BumpKickbackGateInput,
): ChargeBuildReviewEffectResult {
  const chargedEffectIds = entry?.chargedEffectIds ?? [];
  if (chargedEffectIds.includes(effectId)) {
    return { status: 'already-charged', entry: entry! };
  }

  const result = bumpKickbackGate(entry, input);
  return {
    status: 'charged',
    ...result,
    entry: { ...result.entry, chargedEffectIds: [...chargedEffectIds, effectId] },
  };
}

/** Load, update, and atomically persist one gate's durable kickback budget. */
export async function bumpKickbackGateInLedger(
  projectRoot: string,
  gate: string,
  input: BumpKickbackGateInput,
  child?: ChildId,
): Promise<BumpKickbackGateResult & { before: KickbackGateEntry | undefined }> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      const ledger = await readKickbackLedger(projectRoot, child);
      requireReadableGate(ledger, gate);
      const result = bumpKickbackGate(ledger.gates[gate], input);
      await writeKickbackLedgerUnsafe(
        projectRoot,
        {
          ...ledger,
          gates: { ...ledger.gates, [gate]: result.entry },
        },
        child,
      );
      return { ...result, before: ledger.gates[gate] };
    },
    child,
  );
}

/** Undo a build-review budget charge without restoring an obsolete whole ledger. */
export async function refundBuildReviewKickback(
  projectRoot: string,
  before: KickbackGateEntry | undefined,
  child?: ChildId,
): Promise<void> {
  await withKickbackLedgerLease(
    projectRoot,
    async () => {
      const ledger = await readKickbackLedger(projectRoot, child);
      requireReadableGate(ledger, 'build_review');
      const current = ledger.gates.build_review;
      if (!current) return;
      if (before === undefined) {
        // The charge created this gate entry.  Restoring its prior absence must
        // remove it rather than materializing a zero-valued legacy entry: a
        // dropped raw FAIL has consumed neither budget nor durable gate state.
        const { build_review: _chargedEntry, ...gates } = ledger.gates;
        await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, gates }, child);
        return;
      }
      // Only fields `bumpKickbackGate` changes are restored.  Any operator
      // authorization, cap evidence, or sibling-gate update read under this
      // lease remains authoritative.
      const prior = before;
      const restored = {
        ...current,
        count: prior.count,
        cumulative: prior.cumulative,
        treeHash: prior.treeHash,
        lastReason: prior.lastReason,
        resolvedBefore: prior.resolvedBefore,
      };
      await writeKickbackLedgerUnsafe(
        projectRoot,
        {
          ...ledger,
          gates: { ...ledger.gates, build_review: restored },
        },
        child,
      );
    },
    child,
  );
}

/** Load, idempotently charge, and atomically persist one build-review effect. */
export async function chargeBuildReviewEffectInLedger(
  projectRoot: string,
  effectId: string,
  input: BumpKickbackGateInput,
  child?: ChildId,
): Promise<ChargeBuildReviewEffectResult> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      const ledger = await readKickbackLedger(projectRoot, child);
      if (isUnreadableKickbackGate(ledger, 'build_review')) {
        return { status: 'unreadable', reason: "kickback ledger gate 'build_review' is unreadable" };
      }
      const result = chargeBuildReviewEffect(ledger.gates.build_review, effectId, input);

      if (result.status === 'charged') {
        await writeKickbackLedgerUnsafe(
          projectRoot,
          {
            ...ledger,
            gates: { ...ledger.gates, build_review: result.entry },
          },
          child,
        );
      }

      return result;
    },
    child,
  );
}
/** Purely consume one build-review mechanical-fault allowance. */
export function bumpMechanicalFaults(entry: KickbackGateEntry, fault?: KickbackLastMechanicalFault): KickbackGateEntry {
  return {
    ...entry,
    mechanicalFaults: Math.min((entry.mechanicalFaults ?? 0) + 1, MAX_MECHANICAL_FAULTS_BUILD_REVIEW),
    ...(fault === undefined
      ? {}
      : {
          lastMechanicalFault: {
            ...fault,
            detail: boundedHeadTailExcerpt(fault.detail, RUBRIC_FAILURE_DETAIL_CAP_BYTES),
          },
        }),
  };
}

function emptyKickbackGateEntry(gate: string): KickbackGateEntry {
  return {
    count: 0,
    cumulative: 0,
    ...(gate === 'build_review' ? { chargedEffectIds: [] } : {}),
    mechanicalFaults: 0,
    treeHash: null,
    lastReason: '',
    priorVerdict: true,
    resolvedBefore: 0,
  };
}

async function bumpMechanicalFaultsInLedgerFromLedger(
  projectRoot: string,
  ledger: KickbackLedger,
  gate: string,
  fault?: KickbackLastMechanicalFault,
  child?: ChildId,
): Promise<KickbackGateEntry> {
  const entry = ledger.gates[gate] ?? emptyKickbackGateEntry(gate);

  const nextEntry = bumpMechanicalFaults(entry, fault);
  await writeKickbackLedgerUnsafe(
    projectRoot,
    {
      ...ledger,
      gates: { ...ledger.gates, [gate]: nextEntry },
    },
    child,
  );

  return nextEntry;
}

/**
 * Load, update, and atomically persist one mechanical-fault allowance without
 * ever treating unreadable enforcement state as an empty budget.
 */
export async function bumpMechanicalFaultsInLedgerResult(
  projectRoot: string,
  gate: string,
  fault?: KickbackLastMechanicalFault,
  child?: ChildId,
): Promise<BumpMechanicalFaultsInLedgerResult> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      const ledger = await readKickbackLedger(projectRoot, child);
      if (isUnreadableKickbackGate(ledger, gate)) {
        return { kind: 'unreadable', reason: `kickback ledger gate '${gate}' is unreadable` };
      }
      return {
        kind: 'ok',
        entry: await bumpMechanicalFaultsInLedgerFromLedger(projectRoot, ledger, gate, fault, child),
      };
    },
    child,
  );
}

/**
 * Legacy callers intentionally retain the historical fail-open behavior.
 * New enforcement boundaries use bumpMechanicalFaultsInLedgerResult instead.
 */
export async function bumpMechanicalFaultsInLedger(
  projectRoot: string,
  gate: string,
  fault?: KickbackLastMechanicalFault,
  child?: ChildId,
): Promise<KickbackGateEntry> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      const ledger = await readKickbackLedger(projectRoot, child);
      requireReadableGate(ledger, gate);
      return bumpMechanicalFaultsInLedgerFromLedger(projectRoot, ledger, gate, fault, child);
    },
    child,
  );
}

/** Increment the non-charging test-suite infrastructure retry allowance. */
export async function bumpSuiteInfrastructureRetriesInLedger(
  projectRoot: string,
  child?: ChildId,
): Promise<KickbackGateEntry> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      const ledger = await readKickbackLedger(projectRoot, child);
      requireReadableGate(ledger, 'test_suite');
      const entry = ledger.gates.test_suite ?? {
        count: 0,
        cumulative: 0,
        treeHash: null,
        lastReason: '',
        priorVerdict: true,
        resolvedBefore: 0,
        adjustmentsKnown: true,
      };
      const nextEntry: KickbackGateEntry = {
        ...entry,
        adjustmentsKnown: true,
        suiteInfrastructureRetries: (entry.suiteInfrastructureRetries ?? 0) + 1,
      };
      await writeKickbackLedgerUnsafe(
        projectRoot,
        {
          ...ledger,
          gates: { ...ledger.gates, test_suite: nextEntry },
        },
        child,
      );
      return nextEntry;
    },
    child,
  );
}

/**
 * Run one ledger read-modify-write as a SINGLE lease transaction.
 *
 * adr-2026-08-29 D4 requires every ledger read-modify-write path to share the
 * bounded feature-local lease. Reading with `readKickbackLedger` and writing
 * with a write-only leased wrapper takes the lease only for the write half, so a
 * concurrent operator adjustment landing in between is silently overwritten.
 * Callers that derive their next ledger from its current contents use this.
 *
 * Returning no `ledger` from the transaction writes nothing.
 */
export async function updateKickbackLedger<T>(
  projectRoot: string,
  transaction: (
    ledger: KickbackLedger,
  ) => { ledger?: KickbackLedger; result: T } | Promise<{ ledger?: KickbackLedger; result: T }>,
  gate?: string,
  child?: ChildId,
): Promise<T> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      const current = await readKickbackLedger(projectRoot, child);
      if (gate === undefined) requireReadableLedger(current);
      else requireReadableGate(current, gate);
      const { ledger, result } = await transaction(current);
      if (ledger !== undefined) await writeKickbackLedgerUnsafe(projectRoot, ledger, child);
      return result;
    },
    child,
  );
}

/**
 * Persist an admitted repair's authorization without spending its eventual
 * lap or plan-growth charges. The receipt makes admission replay-safe.
 */
export async function recordPendingRepair(projectRoot: string, pendingRepair: PendingRepair): Promise<void> {
  if (!isPendingRepair(pendingRepair)) throw new Error('pending repair must be well-formed');
  await withKickbackLedgerLease(projectRoot, async () => {
    const ledger = await readKickbackLedger(projectRoot);
    requireReadableLedger(ledger);
    requireReadableGrowth(ledger);
    for (const gate of Object.keys(pendingRepair.charges)) requireReadableGate(ledger, gate);
    const existing = ledger.pendingRepair;
    if (existing !== undefined) {
      if (existing.receiptId === pendingRepair.receiptId) {
        if (JSON.stringify(existing.charges) !== JSON.stringify(pendingRepair.charges)) {
          throw new Error(`pending repair '${existing.receiptId}' cannot change its charges`);
        }
        const merged: PendingRepair = {
          ...existing,
          taskIds: [...new Set([...existing.taskIds, ...pendingRepair.taskIds])],
          ...(existing.prdAuditCriteria === undefined && pendingRepair.prdAuditCriteria === undefined
            ? {}
            : {
                prdAuditCriteria: [
                  ...new Set([...(existing.prdAuditCriteria ?? []), ...(pendingRepair.prdAuditCriteria ?? [])]),
                ],
              }),
        };
        if (JSON.stringify(existing) === JSON.stringify(merged)) return;
        await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, pendingRepair: merged });
        return;
      }
      throw new Error(`pending repair '${existing.receiptId}' is already recorded`);
    }
    await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, pendingRepair });
  });
}

/** Remove an unsettled repair authorization without charging its allowances. */
export async function discardPendingRepair(projectRoot: string): Promise<void> {
  await withKickbackLedgerLease(projectRoot, async () => {
    const ledger = await readKickbackLedger(projectRoot);
    requireReadableLedger(ledger);
    if (ledger.pendingRepair === undefined) return;
    const { pendingRepair: _pendingRepair, ...withoutPendingRepair } = ledger;
    await writeKickbackLedgerUnsafe(projectRoot, withoutPendingRepair);
  });
}

/**
 * Atomically consume the durable repair authorization at BUILD dispatch.
 * Budget helpers acquire their own lease, so settlement performs their same
 * ledger transitions together here rather than exposing a partial charge.
 */
export async function settlePendingRepair(
  projectRoot: string,
  budgets: readonly PendingRepairSettlementBudget[],
  options: { events?: PlanGrowthEventSink; verifiedRepairGrant?: VerifiedRepairGrant } = {},
): Promise<PendingRepairSettlementResult> {
  const settled: { result: PendingRepairSettlementResult; growth?: PlanGrowth; grant?: VerifiedRepairGrant } =
    await withKickbackLedgerLease(projectRoot, async () => {
      let ledger = await readKickbackLedger(projectRoot);
      requireReadableLedger(ledger);
      requireReadableGrowth(ledger);
      const pendingRepair = ledger.pendingRepair;
      if (pendingRepair === undefined) return { result: { kind: 'none' } as const };

      const budgetByGate = new Map(budgets.map((budget) => [budget.gate, budget]));
      const charges = Object.entries(pendingRepair.charges) as Array<
        [PendingRepairSettlementBudget['gate'], PendingRepairGateCharge]
      >;
      const initialGrowth = ledger.growth ?? budgets[0]?.growth;
      if (initialGrowth === undefined) throw new Error('pending repair settlement requires a growth budget');
      const cap = charges.length === 0 ? null : (budgetByGate.get(charges[0]![0])?.growthCap ?? null);
      const projection = projectPendingGrowth(initialGrowth.added, pendingRepair.charges, cap);
      const nextGrowth: PlanGrowthRecord = {
        authored: initialGrowth.authored,
        added: initialGrowth.added,
        byGate: { ...initialGrowth.byGate },
      };
      const nextGates = { ...ledger.gates };
      let issuedGrant: VerifiedRepairGrant | undefined;

      // Decide whether this settlement needs the one feature-wide exception
      // before changing any local accounting.  The grant itself is written in
      // the same lease as the ordinary charges, so an interruption cannot
      // leave a spent grant beside an uncharged repair.
      const lapExceeded = charges.filter(([gate, charge]) => {
        const current = nextGates[gate] ?? { laps: 0 };
        return (current.laps ?? 0) + charge.laps > budgetByGate.get(gate)!.lapCap;
      });
      if (lapExceeded.length > 0) {
        const grant = options.verifiedRepairGrant;
        if (
          grant === undefined ||
          lapExceeded.some(([gate, charge]) => {
            const current = nextGates[gate] ?? { laps: 0 };
            const budget = budgetByGate.get(gate)!;
            return charge.laps !== 1 || (current.laps ?? 0) !== budget.lapCap;
          })
        ) {
          const [gate] = lapExceeded[0]!;
          return { result: { kind: 'exhausted', gate, allowance: 'laps' } as const };
        }
        const issued = issueVerifiedRepairGrant(ledger, grant);
        if (issued.kind === 'refused') {
          const [gate] = lapExceeded[0]!;
          return { result: { kind: 'exhausted', gate, allowance: 'laps' } as const };
        }
        // Carry the immutable grant into the final write below. A replay with
        // the same settlement id is safe; any other grant remains refused.
        ledger = issued.ledger;
        // Announce only a newly durable allowance. An idempotent replay
        // observes the already-written grant but never creates a second event.
        if (issued.kind === 'granted') issuedGrant = grant;
      }

      for (const [gate, charge] of charges) {
        const budget = budgetByGate.get(gate);
        if (budget === undefined) throw new Error(`pending repair settlement is missing '${gate}' budget`);
        requireReadableGate(ledger, gate);
        const current = nextGates[gate] ?? {
          count: 0,
          cumulative: 0,
          treeHash: null,
          lastReason: '',
          priorVerdict: true,
          resolvedBefore: 0,
        };
        if ((current.laps ?? 0) + charge.laps > budget.lapCap + (lapExceeded.some(([name]) => name === gate) ? 1 : 0)) {
          return { result: { kind: 'exhausted', gate, allowance: 'laps' } as const };
        }
        if (projection?.exceedingGate === gate) {
          return { result: { kind: 'exhausted', gate, allowance: 'growth' } as const };
        }
        nextGates[gate] = { ...current, laps: (current.laps ?? 0) + charge.laps };
        if (charge.growth > 0) {
          nextGrowth.added += charge.growth;
          nextGrowth.byGate[gate] = (nextGrowth.byGate[gate] ?? 0) + charge.growth;
        }
      }

      const { pendingRepair: _pendingRepair, ...withoutPendingRepair } = ledger;
      const growthChanged = charges.some(([, charge]) => charge.growth > 0);
      const recordedGrowth = growthChanged
        ? await recordGrowth(projectRoot, nextGrowth, {
            cap: cap ?? nextGrowth.added,
            prepareOnly: true,
          })
        : undefined;
      const nextLedger: KickbackLedger = {
        ...withoutPendingRepair,
        gates: nextGates,
        ...(growthChanged ? { growth: nextGrowth } : {}),
        // A committed extension is deliberately not a successful repair.
        // Keep its durable result explicitly unverified until normal fresh
        // verification supplies a matching outcome.
        ...(issuedGrant === undefined
          ? {}
          : {
              verifiedRepairOutcome: {
                version: 1,
                featureId: issuedGrant.featureId,
                repairId: issuedGrant.repairId,
                status: 'unverified' as const,
                outstandingReferences: issuedGrant.outstandingReferences,
              },
            }),
        // An ordinary opted-in settlement is the only point at which review
        // evidence becomes a future baseline.  Keeping it in this write makes
        // the baseline and its lap charges crash-consistent.
        ...(pendingRepair.baseline === undefined
          ? {}
          : {
              previousRepair: {
                ...pendingRepair.baseline,
                ...(pendingRepair.costCheckpoint === undefined ? {} : { costCheckpoint: pendingRepair.costCheckpoint }),
              },
            }),
      };
      await writeKickbackLedgerUnsafe(projectRoot, nextLedger);
      return {
        result: { kind: 'settled' } as const,
        ...(recordedGrowth === undefined ? {} : { growth: recordedGrowth }),
        ...(issuedGrant === undefined ? {} : { grant: issuedGrant }),
      };
    });
  if (settled.growth !== undefined) await options.events?.emit({ type: 'plan_growth', ...settled.growth });
  if (settled.grant !== undefined) {
    await options.events?.emit({
      type: 'verified_repair_granted',
      featureId: settled.grant.featureId,
      repairId: settled.grant.repairId,
      settlementId: settled.grant.settlementId,
      gates: settled.grant.gates ?? [],
      closedReferences: settled.grant.closedReferences ?? [],
      outstandingReferences: settled.grant.outstandingReferences ?? [],
      closureEvidence: settled.grant.closureEvidence ?? {},
    });
  }
  return settled.result;
}

/**
 * Atomically claim the feature-wide verified-progress exception.  This is the
 * single authority for both flat and recovered/routed callers: a second
 * settlement id observes the durable spend and cannot mint another attempt.
 * Charging the ordinary pending repair remains the caller's responsibility;
 * this operation deliberately does not alter caps or task planning state.
 */
export async function settleVerifiedRepairGrant(
  projectRoot: string,
  grant: VerifiedRepairGrant,
): Promise<'granted' | 'already-granted' | 'refused'> {
  if (!isVerifiedRepairGrant(grant)) throw new Error('verified repair grant must be well-formed');
  return withKickbackLedgerLease(projectRoot, async () => {
    const ledger = await readKickbackLedger(projectRoot);
    requireReadableLedger(ledger);
    const issued = issueVerifiedRepairGrant(ledger, grant);
    if (issued.kind === 'granted') await writeKickbackLedgerUnsafe(projectRoot, issued.ledger);
    return issued.kind;
  });
}

/** Record the first matching verification result; a later/replayed result cannot rewrite it. */
export async function recordVerifiedRepairOutcome(
  projectRoot: string,
  outcome: VerifiedRepairOutcome,
  events?: PlanGrowthEventSink,
): Promise<'recorded' | 'already-recorded' | 'refused'> {
  if (!isVerifiedRepairOutcome(outcome)) throw new Error('verified repair outcome must be well-formed');
  const result = await withKickbackLedgerLease(projectRoot, async () => {
    const ledger = await readKickbackLedger(projectRoot);
    requireReadableLedger(ledger);
    const grant = ledger.verifiedRepairGrant;
    if (grant === undefined || grant.featureId !== outcome.featureId || grant.repairId !== outcome.repairId)
      return 'refused';
    const existing = ledger.verifiedRepairOutcome;
    if (existing !== undefined) {
      if (existing.status !== 'unverified' || outcome.status === 'unverified') return 'already-recorded';
    }
    await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, verifiedRepairOutcome: outcome });
    return 'recorded';
  });
  if (result === 'recorded') {
    await events?.emit({
      type: 'verified_repair_outcome',
      featureId: outcome.featureId,
      repairId: outcome.repairId,
      status: outcome.status,
      closedReferences: outcome.closedReferences ?? [],
      outstandingReferences: outcome.outstandingReferences ?? [],
      blockers: outcome.blockers ?? [],
    });
  }
  return result;
}

/**
 * Consume one remediation lap for `gate` under a SINGLE lease transaction.
 *
 * adr-2026-08-29 D4 carries forward "all ledger read-modify-write paths share
 * the existing bounded lease". Reading the entry outside the lease and writing
 * the derived value inside it is not that: a concurrent operator adjustment
 * landing between the two silently loses. The prior lap count is therefore read
 * here, inside the same transaction that writes its successor.
 *
 * Returns the growth record observed under the lease so the caller merges its
 * growth update from durable state rather than from a pre-lease snapshot.
 */
export async function recordRemediationGateLap(
  projectRoot: string,
  gate: string,
  consumesLap: boolean,
): Promise<{ entry: KickbackGateEntry & { laps: number }; growth: PlanGrowthRecord | undefined }> {
  return withKickbackLedgerLease(projectRoot, async () => {
    const ledger = await readKickbackLedger(projectRoot);
    requireReadableGate(ledger, gate);
    const existing = ledger.gates[gate] ?? {
      count: 0,
      cumulative: 0,
      treeHash: null,
      lastReason: '',
      priorVerdict: true,
      resolvedBefore: 0,
    };
    const entry = { ...existing, laps: (existing.laps ?? 0) + (consumesLap ? 1 : 0) };
    await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, gates: { ...ledger.gates, [gate]: entry } });
    return { entry, growth: ledger.growth };
  });
}

/** Persist the evidence that makes an operator budget recovery eligible. */
export async function recordKickbackCapEvidence(
  projectRoot: string,
  gate: string,
  evidence: Omit<KickbackCapEvidence, 'gate' | 'haltGeneration'> & { haltGeneration?: string },
  child?: ChildId,
): Promise<KickbackGateEntry> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      const ledger = await readKickbackLedger(projectRoot, child);
      requireReadableGate(ledger, gate);
      const existing = ledger.gates[gate] ?? {
        count: 0,
        cumulative: 0,
        treeHash: null,
        lastReason: '',
        priorVerdict: true,
        resolvedBefore: 0,
      };
      const next = {
        ...existing,
        capEvidence: {
          gate,
          ...evidence,
          haltGeneration: evidence.haltGeneration ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        },
      };
      await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, gates: { ...ledger.gates, [gate]: next } }, child);
      return next;
    },
    child,
  );
}

/** Mark a matching recovery authorization consumed without changing budget state. */
export async function consumeKickbackResumeAuthorization(
  projectRoot: string,
  gate: string,
  adjustmentId: string,
  child?: ChildId,
): Promise<boolean> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      const ledger = await readKickbackLedger(projectRoot, child);
      requireReadableGate(ledger, gate);
      const entry = ledger.gates[gate];
      if (
        !entry?.resumeAuthorization ||
        entry.resumeAuthorization.adjustmentId !== adjustmentId ||
        entry.resumeAuthorization.consumed
      )
        return false;
      const next = { ...entry, resumeAuthorization: { ...entry.resumeAuthorization, consumed: true } };
      await writeKickbackLedgerUnsafe(projectRoot, { ...ledger, gates: { ...ledger.gates, [gate]: next } }, child);
      return true;
    },
    child,
  );
}

/** Durably stage an operator adjustment before its external authorization event. */
export async function stageKickbackBudgetAdjustment(
  projectRoot: string,
  gate: string,
  createAdjustment: (entry: KickbackGateEntry, ledger: KickbackLedger) => KickbackBudgetAdjustment,
  verifyLiveHalt?: () => Promise<void>,
  child?: ChildId,
): Promise<KickbackBudgetAdjustment> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      await verifyLiveHalt?.();
      const ledger = await readKickbackLedger(projectRoot, child);
      requireReadableGate(ledger, gate);
      const entry = ledger.gates[gate];
      if (!entry) throw new Error('current cap evidence is missing or no longer matches the live halt');
      const adjustment = createAdjustment(entry, ledger);
      if (!capEvidenceAgreesWithAdjustment(entry, ledger, gate, adjustment, undefined)) {
        throw new Error('current cap evidence is missing or no longer matches the live halt');
      }
      if (entry.pendingAdjustment && entry.pendingAdjustment.id !== adjustment.id) {
        throw new Error('another kickback adjustment is awaiting reconciliation');
      }
      await writeKickbackLedgerUnsafe(
        projectRoot,
        {
          ...ledger,
          gates: { ...ledger.gates, [gate]: { ...entry, pendingAdjustment: adjustment } },
        },
        child,
      );
      return adjustment;
    },
    child,
  );
}

/** Remove an eventless interrupted stage without changing the active budget. */
export async function discardPendingKickbackBudgetAdjustment(
  projectRoot: string,
  gate: string,
  adjustmentId: string,
  child?: ChildId,
): Promise<boolean> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      const ledger = await readKickbackLedger(projectRoot, child);
      requireReadableGate(ledger, gate);
      const entry = ledger.gates[gate];
      if (!entry?.pendingAdjustment || entry.pendingAdjustment.id !== adjustmentId) return false;
      await writeKickbackLedgerUnsafe(
        projectRoot,
        {
          ...ledger,
          gates: { ...ledger.gates, [gate]: { ...entry, pendingAdjustment: undefined } },
        },
        child,
      );
      return true;
    },
    child,
  );
}

export async function applyKickbackBudgetAdjustment(
  projectRoot: string,
  gate: string,
  adjustment: KickbackBudgetAdjustment,
  defaultLimit: number,
  child?: ChildId,
): Promise<KickbackGateEntry> {
  return withKickbackLedgerLease(
    projectRoot,
    async () => {
      const ledger = await readKickbackLedger(projectRoot, child);
      requireReadableGate(ledger, gate);
      const entry = ledger.gates[gate];
      if (!entry || !capEvidenceAgreesWithAdjustment(entry, ledger, gate, adjustment, defaultLimit)) {
        throw new Error('current cap evidence is missing or no longer matches the live halt');
      }
      const alreadyApplied = entry.adjustments?.find((item) => item.id === adjustment.id);
      if (alreadyApplied) return entry;
      if (entry.pendingAdjustment && entry.pendingAdjustment.id !== adjustment.id) {
        throw new Error('staged adjustment does not match the requested authorization');
      }
      const allowance = entry.capEvidence?.allowance ?? 'laps';
      const remediation = gate === 'prd_audit' || gate === 'architecture_review_as_built';
      const growth = allowance === 'growth';
      const restack = allowance === 'restacks';
      // A restack limit is per originating child in the `cascades` ref; the cap
      // evidence snapshots that child's limit. The ledger entry is shared by
      // every originating child, so it never stores a restack limit (#3475).
      const beforeLimit = growth
        ? (ledger.effectiveGrowthCap ?? entry.capEvidence!.limit)
        : remediation
          ? (entry.effectiveLapCap ?? entry.capEvidence!.limit)
          : restack
            ? entry.capEvidence!.limit
            : (entry.effectiveLimit ?? defaultLimit);
      const beforeConsumed = growth
        ? (ledger.growth?.added ?? 0)
        : restack
          ? entry.capEvidence!.consumed
          : remediation
            ? (entry.laps ?? 0)
            : entry.cumulative;
      const raised = adjustment.kind === 'raise' ? adjustment.afterLimit : beforeLimit;
      const next: KickbackGateEntry = {
        ...entry,
        adjustmentsKnown: true,
        ...(growth || restack
          ? {}
          : remediation
            ? { effectiveLapCap: raised, laps: adjustment.kind === 'reset' ? 0 : (entry.laps ?? 0) }
            : { effectiveLimit: raised, cumulative: adjustment.kind === 'reset' ? 0 : entry.cumulative }),
        adjustments: [
          ...(entry.adjustments ?? []),
          {
            ...adjustment,
            beforeLimit,
            beforeConsumed,
            afterLimit: raised,
            afterConsumed: adjustment.kind === 'reset' ? 0 : beforeConsumed,
          },
        ],
        pendingAdjustment: undefined,
        resumeAuthorization: {
          adjustmentId: adjustment.id,
          haltGeneration: adjustment.haltGeneration,
          consumed: false,
        },
      };
      await writeKickbackLedgerUnsafe(
        projectRoot,
        {
          ...ledger,
          ...(growth ? { effectiveGrowthCap: raised } : {}),
          gates: { ...ledger.gates, [gate]: next },
        },
        child,
      );
      return next;
    },
    child,
  );
}

/**
 * D2's cap evidence is a snapshot of the exact budget the operator is
 * authorizing.  Generation alone binds it to a halt, but cannot prove that a
 * later gate update did not make its gate, count, or limit stale.  Both stage
 * and apply use this one comparison so their lease-time eligibility cannot
 * drift apart.
 */
function capEvidenceAgreesWithAdjustment(
  entry: KickbackGateEntry,
  ledger: KickbackLedger,
  gate: string,
  adjustment: KickbackBudgetAdjustment,
  defaultLimit: number | undefined,
): boolean {
  const evidence = entry.capEvidence;
  if (!evidence || evidence.haltGeneration !== adjustment.haltGeneration || evidence.gate !== gate) return false;
  const allowance = evidence.allowance ?? 'laps';
  const remediation = gate === 'prd_audit' || gate === 'architecture_review_as_built';
  const growth = allowance === 'growth';
  const restack = allowance === 'restacks';
  const currentConsumed = growth
    ? (ledger.growth?.added ?? 0)
    : restack
      ? evidence.consumed
      : remediation
        ? (entry.laps ?? 0)
        : entry.cumulative;
  const currentLimit = growth
    ? (ledger.effectiveGrowthCap ?? evidence.limit)
    : remediation
      ? (entry.effectiveLapCap ?? evidence.limit)
      : restack
        ? evidence.limit
        : (entry.effectiveLimit ?? defaultLimit ?? adjustment.beforeLimit);
  // Pre-allowance plan-growth evidence was persisted with the growth count in
  // `consumed`.  Task 1 deliberately reads it as the safe `laps` default, but
  // the original snapshot remains a valid legacy recovery when it exactly
  // matches the durable growth counter.
  const legacyGrowthEvidence =
    !growth && remediation && evidence.consumed !== currentConsumed && ledger.growth?.added === evidence.consumed;
  // Staging supplies adjustment values from this same entry. At apply, the
  // values also reject a tampered/replayed authorization.
  return (
    currentLimit !== undefined &&
    (legacyGrowthEvidence || evidence.consumed === currentConsumed) &&
    evidence.limit === currentLimit &&
    adjustment.beforeConsumed === currentConsumed &&
    adjustment.beforeLimit === currentLimit
  );
}
