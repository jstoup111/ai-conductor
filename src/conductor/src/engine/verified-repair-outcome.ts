import type { PreviousRepairEvidence, VerifiedRepairGrant, VerifiedRepairOutcome } from './kickback-ledger.js';
import type { VerifiedRepairComparison } from './verified-repair-comparison.js';

const ORDINARY_REVIEW_GATES = ['prd_audit', 'architecture_review_as_built'] as const;

/** Derive the one durable result from complete, current normal-gate evidence. */
export function deriveVerifiedRepairOutcome(input: {
  readonly grant: VerifiedRepairGrant;
  readonly baseline: PreviousRepairEvidence;
  /** Revision the completing normal review(s) were required to inspect. */
  readonly reviewedRevision: string;
  readonly comparisons: readonly {
    readonly gate: 'prd_audit' | 'architecture_review_as_built';
    readonly comparison: VerifiedRepairComparison | undefined;
    readonly ordinaryPass: boolean;
    /** The reviewed checkout must descend from the admission baseline. */
    readonly descendantOfBaseline?: boolean;
    /** Canonical findings in the completing verdict, supplied by the engine. */
    readonly currentFindingIds?: readonly string[];
  }[];
}): VerifiedRepairOutcome | undefined {
  // The baseline is the grant's admitting review identity.  Feature ownership
  // alone is insufficient: a later repair can retain the same feature and
  // otherwise make its comparison look eligible for an already-spent grant.
  if (input.baseline.featureId !== input.grant.featureId || input.baseline.repairId !== input.grant.repairId)
    return undefined;
  const required = input.grant.gates ?? [];
  const matched = required.map((gate) =>
    input.comparisons.find(
      (entry) =>
        entry.gate === gate &&
        entry.comparison !== undefined &&
        entry.comparison.identity.featureId === input.grant.featureId &&
        entry.comparison!.identity.repairId === input.grant.repairId &&
        entry.comparison!.identity.reviewedRevision === input.reviewedRevision &&
        entry.descendantOfBaseline === true &&
        entry.comparison!.identity.gate === gate,
    ),
  );
  if (matched.some((entry) => entry === undefined)) return undefined;

  const outstandingGrantReferences = new Set(input.grant.outstandingReferences ?? []);
  const closed = new Set<string>();
  const blockers = new Set<string>();
  // A passed outcome is a statement about normal verification as a whole, not
  // merely about the gate that spent the extension.  A failed sibling verdict
  // must therefore prevent a pass even when that gate had no prior finding.
  // A grant may be spent by only one gate, but a passed repair result says
  // that the whole ordinary SHIP verification completed cleanly.  Do not let
  // a caller omit its sibling verdict and accidentally manufacture a pass.
  for (const gate of ORDINARY_REVIEW_GATES) {
    const ordinary = input.comparisons.find((entry) => entry.gate === gate);
    if (ordinary?.ordinaryPass !== true) blockers.add(gate);
  }
  for (const entry of matched) {
    const comparison = entry!.comparison!;
    const baselineReferences = new Set(
      input.baseline.gates[entry!.gate]?.findings.map((finding) => finding.reference) ?? [],
    );
    const verifiedClosed = new Set<string>();
    const rows = new Map<string, (typeof comparison.dispositions)[number]>();
    let valid = true;
    for (const row of comparison.dispositions) {
      if (!baselineReferences.has(row.priorReference) || rows.has(row.priorReference)) {
        valid = false;
        continue;
      }
      rows.set(row.priorReference, row);
    }
    if (rows.size !== baselineReferences.size || [...baselineReferences].some((reference) => !rows.has(reference)))
      valid = false;
    const currentFindingIds = entry!.currentFindingIds;
    if (
      currentFindingIds !== undefined &&
      (new Set(currentFindingIds).size !== currentFindingIds.length ||
        new Set(comparison.currentLinks.map((link) => link.findingId)).size !== comparison.currentLinks.length ||
        comparison.currentLinks.length !== currentFindingIds.length ||
        comparison.currentLinks.some((link) => !currentFindingIds.includes(link.findingId)))
    )
      valid = false;
    // A link is evidence about a retained finding, not merely a label supplied
    // by the current verdict. Validate every claimed target before deriving
    // closure; retain the current finding id as the durable blocker when a
    // reviewer links it to an unknown prior reference.
    const invalidLinkFindings = comparison.currentLinks
      .filter((link) => link.priorReference !== undefined && !baselineReferences.has(link.priorReference))
      .map((link) => link.findingId);
    if (invalidLinkFindings.length > 0) valid = false;
    const linked = new Set(
      comparison.currentLinks
        .filter((link) => link.priorReference !== undefined && baselineReferences.has(link.priorReference))
        .map((link) => link.priorReference!),
    );
    for (const [reference, row] of rows) {
      const grantReference = input.grant.referenceLinks?.[reference] ?? reference;
      if (row.kind === 'closed') {
        const closure = row.closure;
        if (
          closure === undefined ||
          closure.featureId !== comparison.identity.featureId ||
          closure.repairId !== comparison.identity.repairId ||
          closure.reviewedRevision !== comparison.identity.reviewedRevision ||
          closure.gate !== comparison.identity.gate ||
          row.evidence === undefined ||
          row.evidence.trim().length === 0 ||
          linked.has(reference)
        )
          valid = false;
        else if (outstandingGrantReferences.has(grantReference)) verifiedClosed.add(grantReference);
      } else if (row.kind !== 'still_open' || !linked.has(reference)) valid = false;
    }
    if (!valid) blockers.add(entry!.gate);
    else for (const reference of verifiedClosed) closed.add(reference);
    for (const link of comparison.currentLinks)
      if (link.priorReference === undefined) blockers.add(link.findingId);
    for (const findingId of invalidLinkFindings) blockers.add(findingId);
  }
  const outstanding = [...outstandingGrantReferences].filter((reference) => !closed.has(reference));
  const status =
    blockers.size === 0 && outstanding.length === 0 ? 'passed' : closed.size > 0 ? 'partial' : 'no_progress';
  return {
    version: 1,
    featureId: input.grant.featureId,
    repairId: input.grant.repairId,
    status,
    closedReferences: [...closed],
    ...(outstanding.length === 0 ? {} : { outstandingReferences: outstanding }),
    ...(blockers.size === 0 ? {} : { blockers: [...blockers] }),
  };
}
