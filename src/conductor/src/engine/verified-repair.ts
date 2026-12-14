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
import {
  evaluateVerifiedRepairComparison,
  type VerifiedRepairComparison,
  type VerifiedRepairComparisonGate,
  type VerifiedRepairComparisonIdentity,
  type VerifiedRepairComparisonResult,
  type VerifiedRepairDisposition,
} from './verified-repair-comparison.js';

export type VerifiedRepairEvidence = PreviousRepairEvidence;
export type { VerifiedRepairGrant } from './kickback-ledger.js';

export type VerifiedRepairBaselineReadResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable'; readonly reason: string }
  | { readonly kind: 'ok'; readonly evidence: VerifiedRepairEvidence; readonly grant?: VerifiedRepairGrant };

export {
  evaluateVerifiedRepairComparison,
  type VerifiedRepairComparison,
  type VerifiedRepairComparisonGate,
  type VerifiedRepairComparisonIdentity,
  type VerifiedRepairComparisonResult,
  type VerifiedRepairDisposition,
};

export interface VerifiedRepairEligibilityGate {
  readonly gate: VerifiedRepairComparisonGate;
  readonly closed: readonly string[];
  readonly outstanding: readonly string[];
  readonly laps: number;
  readonly cap: number;
  /** Every charged gate must produce an eligible fresh comparison. */
  readonly comparison?: 'eligible' | 'missing' | 'ineligible';
  readonly blocker?: 'new' | 'reopened' | 'uncertain';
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
    input.gates.some(
      (gate) => gate.comparison === 'missing' || gate.comparison === 'ineligible' || gate.blocker !== undefined,
    )
  )
    return { kind: 'operator_review', reason: 'new-or-reopened-blocker' };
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
