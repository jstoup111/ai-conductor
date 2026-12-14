import {
  isUnreadableKickbackLedger,
  readKickbackLedger,
  updateKickbackLedger,
  type PreviousRepairEvidence,
  type VerifiedRepairGrant,
} from './kickback-ledger.js';

export type VerifiedRepairEvidence = PreviousRepairEvidence;
export type { VerifiedRepairGrant } from './kickback-ledger.js';

export type VerifiedRepairBaselineReadResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable'; readonly reason: string }
  | { readonly kind: 'ok'; readonly evidence: VerifiedRepairEvidence; readonly grant?: VerifiedRepairGrant };

/** Read the feature-wide review baseline once; never derive authority from a child ledger. */
export async function readVerifiedRepairBaseline(projectRoot: string): Promise<VerifiedRepairBaselineReadResult> {
  const ledger = await readKickbackLedger(projectRoot);
  if (isUnreadableKickbackLedger(ledger)) return { kind: 'unreadable', reason: 'verified repair ledger is unreadable' };
  if (ledger.previousRepair === undefined && ledger.verifiedRepairGrant === undefined) return { kind: 'absent' };
  if (ledger.previousRepair === undefined) return { kind: 'unreadable', reason: 'verified repair grant has no previous repair evidence' };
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
  if (grant !== undefined && (grant.featureId !== evidence.featureId || grant.repairId !== evidence.repairId)) {
    throw new Error('verified repair grant owner must match previous repair evidence');
  }
  await updateKickbackLedger(projectRoot, (ledger) => ({
    ledger: {
      ...ledger,
      previousRepair: evidence,
      ...(grant === undefined ? {} : { verifiedRepairGrant: ledger.verifiedRepairGrant ?? grant }),
    },
    result: undefined,
  }));
}
