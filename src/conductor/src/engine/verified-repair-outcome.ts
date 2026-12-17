import type { PreviousRepairEvidence, VerifiedRepairGrant, VerifiedRepairOutcome } from './kickback-ledger.js';
import type { VerifiedRepairComparison } from './verified-repair-comparison.js';

/** Derive the one durable result from complete, current normal-gate evidence. */
export function deriveVerifiedRepairOutcome(input: {
  readonly grant: VerifiedRepairGrant;
  readonly baseline: PreviousRepairEvidence;
  readonly comparisons: readonly {
    readonly gate: 'prd_audit' | 'architecture_review_as_built';
    readonly comparison: VerifiedRepairComparison | undefined;
    readonly ordinaryPass: boolean;
  }[];
}): VerifiedRepairOutcome | undefined {
  const required = input.grant.gates ?? [];
  const matched = required.map((gate) =>
    input.comparisons.find(
      (entry) =>
        entry.gate === gate &&
        entry.comparison?.identity.featureId === input.baseline.featureId &&
        entry.comparison.identity.repairId === input.baseline.repairId &&
        entry.comparison.identity.reviewedRevision === input.baseline.reviewedRevision &&
        entry.comparison.identity.gate === gate,
    ),
  );
  if (matched.some((entry) => entry === undefined)) return undefined;

  const prior = new Set(input.grant.outstandingReferences ?? []);
  const closed = new Set<string>();
  const blockers = new Set<string>();
  for (const entry of matched) {
    const comparison = entry!.comparison!;
    if (!entry!.ordinaryPass) blockers.add(entry!.gate);
    for (const row of comparison.dispositions) {
      const reference = input.grant.referenceLinks?.[row.priorReference] ?? row.priorReference;
      if (!prior.has(reference)) continue;
      if (row.kind === 'closed') closed.add(reference);
      else blockers.add(reference);
    }
    for (const link of comparison.currentLinks) if (link.priorReference === undefined) blockers.add(link.findingId);
  }
  const outstanding = [...prior].filter((reference) => !closed.has(reference));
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
