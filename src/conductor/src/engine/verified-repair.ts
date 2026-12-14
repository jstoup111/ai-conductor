import {
  isUnreadableKickbackLedger,
  issueVerifiedRepairGrant,
  hasValidVerifiedRepairOwnership,
  isVerifiedRepairEvidence,
  readKickbackLedger,
  updateKickbackLedger,
  type KickbackLedger,
  type PreviousRepairEvidence,
  type VerifiedRepairGrant,
} from './kickback-ledger.js';

export type VerifiedRepairEvidence = PreviousRepairEvidence;
export type { VerifiedRepairGrant } from './kickback-ledger.js';

export type VerifiedRepairBaselineReadResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable'; readonly reason: string }
  | { readonly kind: 'ok'; readonly evidence: VerifiedRepairEvidence; readonly grant?: VerifiedRepairGrant };

export type VerifiedRepairComparisonGate = 'prd_audit' | 'architecture_review_as_built';

/** Engine-owned identity that makes a claimed closure non-transferable. */
export interface VerifiedRepairComparisonIdentity {
  readonly featureId: string;
  readonly repairId: string;
  readonly reviewedRevision: string;
  readonly gate: VerifiedRepairComparisonGate;
}

export interface VerifiedRepairDisposition {
  readonly priorReference: string;
  readonly kind: 'closed' | 'still_open' | 'reopened' | 'uncertain';
  readonly closure?: VerifiedRepairComparisonIdentity;
}

/** Provider rows are linked to engine-owned prior/current identities after parsing. */
export interface VerifiedRepairComparison {
  readonly identity: VerifiedRepairComparisonIdentity;
  readonly dispositions: readonly VerifiedRepairDisposition[];
  readonly currentLinks: readonly { readonly findingId: string; readonly priorReference?: string }[];
}

export type VerifiedRepairComparisonResult =
  | {
      readonly kind: 'eligible';
      readonly closedReferences: readonly string[];
      readonly outstandingReferences: readonly string[];
    }
  | {
      readonly kind: 'operator_review';
      readonly reason:
        | 'incomplete-or-ambiguous-comparison'
        | 'missing-closure-evidence'
        | 'invalid-closure-provenance'
        | 'new-or-unmapped-current-finding';
    };

function sameIdentity(left: VerifiedRepairComparisonIdentity, right: VerifiedRepairComparisonIdentity): boolean {
  return (
    left.featureId === right.featureId &&
    left.repairId === right.repairId &&
    left.reviewedRevision === right.reviewedRevision &&
    left.gate === right.gate
  );
}

/**
 * Validate a reviewer's substantive links against the complete gate inputs.
 * Finding text is intentionally absent: a provider must link canonical ids,
 * rather than earning an extension through lexical similarity.
 */
export function evaluateVerifiedRepairComparison(input: {
  readonly priorReferences: readonly string[];
  readonly currentFindingIds: readonly string[];
  /**
   * The baseline identity is read by the engine, not supplied by the review
   * response.  A comparison that names a different repair/revision cannot
   * authorize a closure even if its rows agree with one another.
   */
  readonly expectedIdentity: VerifiedRepairComparisonIdentity;
  readonly comparison: VerifiedRepairComparison;
}): VerifiedRepairComparisonResult {
  const prior = new Set(input.priorReferences);
  const current = new Set(input.currentFindingIds);
  if (!sameIdentity(input.comparison.identity, input.expectedIdentity)) {
    return { kind: 'operator_review', reason: 'invalid-closure-provenance' };
  }
  if (prior.size !== input.priorReferences.length || current.size !== input.currentFindingIds.length) {
    return { kind: 'operator_review', reason: 'incomplete-or-ambiguous-comparison' };
  }

  const rows = input.comparison.dispositions;
  const dispositionReferences = new Set(rows.map((row) => row.priorReference));
  if (
    rows.length !== prior.size ||
    dispositionReferences.size !== rows.length ||
    [...dispositionReferences].some((reference) => !prior.has(reference)) ||
    [...prior].some((reference) => !dispositionReferences.has(reference))
  ) {
    return { kind: 'operator_review', reason: 'incomplete-or-ambiguous-comparison' };
  }

  for (const row of rows) {
    if (row.kind === 'uncertain' || row.kind === 'reopened') {
      return { kind: 'operator_review', reason: 'incomplete-or-ambiguous-comparison' };
    }
    if (row.kind === 'closed' && row.closure === undefined) {
      return { kind: 'operator_review', reason: 'missing-closure-evidence' };
    }
    if (row.closure !== undefined && !sameIdentity(row.closure, input.expectedIdentity)) {
      return { kind: 'operator_review', reason: 'invalid-closure-provenance' };
    }
  }

  const linkIds = new Set(input.comparison.currentLinks.map((link) => link.findingId));
  if (
    linkIds.size !== input.comparison.currentLinks.length ||
    linkIds.size !== current.size ||
    [...linkIds].some((id) => !current.has(id)) ||
    input.comparison.currentLinks.some((link) => link.priorReference === undefined || !prior.has(link.priorReference))
  ) {
    return { kind: 'operator_review', reason: 'new-or-unmapped-current-finding' };
  }

  const closedReferences = rows.filter((row) => row.kind === 'closed').map((row) => row.priorReference);
  const outstandingReferences = rows.filter((row) => row.kind === 'still_open').map((row) => row.priorReference);
  const linkedOutstanding = new Set(input.comparison.currentLinks.map((link) => link.priorReference));
  if (outstandingReferences.some((reference) => !linkedOutstanding.has(reference))) {
    return { kind: 'operator_review', reason: 'incomplete-or-ambiguous-comparison' };
  }
  if (input.comparison.currentLinks.some((link) => closedReferences.includes(link.priorReference!))) {
    return { kind: 'operator_review', reason: 'incomplete-or-ambiguous-comparison' };
  }
  return { kind: 'eligible', closedReferences, outstandingReferences };
}

export interface VerifiedRepairEligibilityGate {
  readonly gate: VerifiedRepairComparisonGate;
  readonly closed: readonly string[];
  readonly outstanding: readonly string[];
  readonly laps: number;
  readonly cap: number;
}

/** Decide a complete joined repair before spending any one gate's exception. */
export function evaluateVerifiedRepairEligibility(input: {
  readonly gates: readonly VerifiedRepairEligibilityGate[];
  readonly proposedReferences: readonly string[];
  readonly blocker?: 'new' | 'reopened';
  readonly refusal?: boolean;
  readonly noOp?: boolean;
}):
  | { readonly kind: 'eligible'; readonly references: readonly string[] }
  | { readonly kind: 'ordinary_capacity' }
  | { readonly kind: 'exhausted' }
  | { readonly kind: 'operator_review'; readonly reason: 'new-or-reopened-blocker' | 'refusal' | 'no-op' } {
  if (input.refusal) return { kind: 'operator_review', reason: 'refusal' };
  if (input.noOp) return { kind: 'operator_review', reason: 'no-op' };
  if (input.blocker !== undefined) return { kind: 'operator_review', reason: 'new-or-reopened-blocker' };
  if (
    input.proposedReferences.length === 0 ||
    new Set(input.proposedReferences).size !== input.proposedReferences.length
  )
    return { kind: 'exhausted' };
  const exhausted = input.gates.filter((gate) => gate.laps >= gate.cap);
  if (exhausted.length === 0) return { kind: 'ordinary_capacity' };
  // The exception consumes exactly the lap immediately following the normal
  // cap.  Once that lap is present, the feature-wide grant is spent and no
  // second exception may be admitted.
  if (exhausted.some((gate) => gate.laps >= gate.cap + 1 || gate.closed.length === 0)) return { kind: 'exhausted' };
  const authorized = new Set(input.gates.flatMap((gate) => gate.outstanding));
  if (input.proposedReferences.some((reference) => !authorized.has(reference)))
    return { kind: 'operator_review', reason: 'new-or-reopened-blocker' };
  return { kind: 'eligible', references: input.proposedReferences };
}

/** Read the feature-wide review baseline once; never derive authority from a child ledger. */
export async function readVerifiedRepairBaseline(projectRoot: string): Promise<VerifiedRepairBaselineReadResult> {
  const ledger = await readKickbackLedger(projectRoot);
  if (isUnreadableKickbackLedger(ledger)) return { kind: 'unreadable', reason: 'verified repair ledger is unreadable' };
  if (ledger.previousRepair === undefined && ledger.verifiedRepairGrant === undefined) return { kind: 'absent' };
  if (ledger.previousRepair === undefined)
    return { kind: 'unreadable', reason: 'verified repair grant has no previous repair evidence' };
  return {
    kind: 'ok',
    evidence: ledger.previousRepair,
    ...(ledger.verifiedRepairGrant === undefined ? {} : { grant: ledger.verifiedRepairGrant }),
  };
}

/** Persist the review baseline and optional immutable grant in one feature-ledger update. */
export async function writeVerifiedRepairBaseline(
  projectRoot: string,
  evidence: VerifiedRepairEvidence,
  grant?: VerifiedRepairGrant,
): Promise<void> {
  if (!isVerifiedRepairEvidence(evidence)) {
    throw new Error('verified repair baseline evidence must be well-formed');
  }
  await updateKickbackLedger(projectRoot, (ledger) => {
    let next: KickbackLedger = { ...ledger, previousRepair: evidence };
    if (grant !== undefined) {
      if (grant.featureId !== evidence.featureId || grant.repairId !== evidence.repairId) {
        throw new Error('verified repair grant owner must match previous repair evidence');
      }
      const issued = issueVerifiedRepairGrant(next, grant);
      if (issued.kind === 'refused')
        throw new Error('verified repair grant is already spent or does not match its baseline');
      next = issued.ledger;
    }
    if (!hasValidVerifiedRepairOwnership(next)) {
      throw new Error('verified repair baseline, grant, and outcome owners are incompatible');
    }
    return { ledger: next, result: undefined };
  });
}
