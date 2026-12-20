import type { FeatureCostCheckpoint } from './verified-repair-cost.js';
import type { VerifiedRepairComparisonIdentity } from './verified-repair-comparison.js';

/** One gate's uncharged authorization in the durable pending repair. */
export interface PendingRepairGateCharge {
  laps: number;
  growth: number;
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
        /** Exact review artifact stamp retained for BUILD-admission freshness. */
        codeStamp?: string | null;
        /** Optional because an ordinary first review has no prior-repair comparison. */
        comparisonIdentity?: VerifiedRepairComparisonIdentity;
        findings: Array<{ reference: string; summary: string }>;
      }
    >
  >;
  /** Event-log prefix retained across settlements for future cost continuity. */
  costCheckpoint?: FeatureCostCheckpoint;
}

/** Durable repair authorization that is charged only when BUILD dispatches. */
export interface PendingRepair {
  receiptId: string;
  charges: Partial<Record<VerifiedRepairGate, PendingRepairGateCharge>>;
  taskIds: string[];
  /** Event-history prefix captured at ordinary repair admission. */
  costCheckpoint?: FeatureCostCheckpoint;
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
  /** The review snapshot retained only when BUILD settles this receipt. */
  baseline?: PreviousRepairEvidence;
}

/** Immutable feature-wide authorization for the one verified repair extension. */
export interface VerifiedRepairGrant {
  version: 1;
  featureId: string;
  repairId: string;
  settlementId: string;
  /** Gates that consumed the normal lap while admitting this one exception. */
  gates?: readonly VerifiedRepairGate[];
  /** Exact authorized repair tasks rebound at the settlement lease. */
  taskIds?: readonly string[];
  /** Revision whose review evidence admitted the receipt at settlement. */
  admissionRevision?: string;
  /** Evidence retained for inspection; it is never inferred from task text. */
  closedReferences?: string[];
  outstandingReferences?: string[];
  /** Evidence is retained per closed baseline finding for inspection. */
  closureEvidence?: Record<string, string>;
  /** Links a current finding id to its original outstanding reference. */
  referenceLinks?: Record<string, string>;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFeatureCostCheckpoint(value: unknown): value is FeatureCostCheckpoint {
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

/** Validate a complete, feature-owned review baseline at durable boundaries. */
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
        ((entry as { codeStamp?: unknown }).codeStamp === undefined ||
          (entry as { codeStamp?: unknown }).codeStamp === null ||
          isNonEmptyString((entry as { codeStamp?: unknown }).codeStamp)) &&
        ((entry as { comparisonIdentity?: unknown }).comparisonIdentity === undefined ||
          (typeof (entry as { comparisonIdentity?: unknown }).comparisonIdentity === 'object' &&
            (entry as { comparisonIdentity: Record<string, unknown> }).comparisonIdentity !== null &&
            !Array.isArray((entry as { comparisonIdentity: unknown }).comparisonIdentity) &&
            isNonEmptyString((entry as { comparisonIdentity: Record<string, unknown> }).comparisonIdentity.featureId) &&
            isNonEmptyString((entry as { comparisonIdentity: Record<string, unknown> }).comparisonIdentity.repairId) &&
            isNonEmptyString(
              (entry as { comparisonIdentity: Record<string, unknown> }).comparisonIdentity.reviewedRevision,
            ) &&
            (entry as { comparisonIdentity: Record<string, unknown> }).comparisonIdentity.gate === gate)) &&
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
