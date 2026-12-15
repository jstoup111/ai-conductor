import { createHash } from 'node:crypto';

import type { ResolvedBuildReviewCatalogEntry } from './resolved-config.js';
import { getBuildReviewRubricDescriptor } from './build-review-registry.js';
import {
  captureReviewCoverage,
  type ReviewCoverage,
  type ReviewCoverageInventory,
} from './review-coverage.js';

/**
 * The aggregate is the cross-replay authority for build_review.  Keep its
 * serialization here: writers and replay readers independently gather their
 * inputs, but must bind those inputs with exactly the same contract.
 */
export const BUILD_REVIEW_AGGREGATE_BINDING_VERSION = 'build-review-aggregate-v3';

function digest(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')}`;
}

function completeCatalogDeclaration(catalog: readonly ResolvedBuildReviewCatalogEntry[]) {
  return catalog.map((entry) => (
    entry.kind === 'custom'
      ? {
          id: entry.id,
          kind: entry.kind,
          policy: entry.policy,
          skill: entry.skill,
          question: entry.question,
          resources: [...entry.resources],
          ...(entry.source === undefined ? {} : { source: entry.source }),
          contract: entry.contract,
        }
      : {
          id: entry.id,
          kind: entry.kind,
          policy: entry.policy,
          skill: getBuildReviewRubricDescriptor(entry.id).skillName,
          contract: getBuildReviewRubricDescriptor(entry.id).contract,
        }
  ));
}

/** Construct a fresh aggregate binding; never feed a persisted aggregate back into it. */
export function captureBuildReviewAggregateCoverage(input: {
  readonly inventory: ReviewCoverageInventory;
  readonly attempt: string;
  readonly engineContentStamp: string;
  readonly catalog: readonly ResolvedBuildReviewCatalogEntry[];
}): ReviewCoverage | undefined {
  const units = input.inventory.units.map((unit) => ({ ...unit, dependencies: unit.dependencies ?? [] }));
  if (units.length === 0 || new Set(units.map((unit) => unit.key)).size !== units.length) return undefined;
  const declaration = completeCatalogDeclaration(input.catalog);
  return captureReviewCoverage(
    { ...input.inventory, units },
    {
      gate: 'build_review',
      attempt: input.attempt,
      engineContentStamp: input.engineContentStamp,
      bundle: BUILD_REVIEW_AGGREGATE_BINDING_VERSION,
      // Policy includes the complete declaration. In particular resource,
      // source, question, and selected skill changes cannot reuse a prior PASS.
      policyDigest: digest(declaration),
      sourceDigest: digest(units),
      projectionVersion: BUILD_REVIEW_AGGREGATE_BINDING_VERSION,
      contractVersion: digest(declaration.map((entry) => ({ id: entry.id, contract: entry.contract }))),
    },
  );
}
