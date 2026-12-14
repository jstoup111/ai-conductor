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
  /** Reviewer-supplied, substantive explanation of the observed fix. */
  readonly evidence?: string;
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
      readonly closureEvidence: Readonly<Record<string, string>>;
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
    if (
      row.kind === 'closed' &&
      (row.closure === undefined || row.evidence === undefined || row.evidence.trim().length === 0)
    ) {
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
  return {
    kind: 'eligible',
    closedReferences,
    outstandingReferences,
    closureEvidence: Object.fromEntries(
      rows
        .filter(
          (row): row is VerifiedRepairDisposition & { evidence: string } =>
            row.kind === 'closed' && row.evidence !== undefined,
        )
        .map((row) => [row.priorReference, row.evidence.trim()]),
    ),
  };
}
