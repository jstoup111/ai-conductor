import { createHash } from 'node:crypto';

import type { ResolvedBuildReviewCatalogEntry } from './resolved-config.js';
import { getBuildReviewRubricDescriptor, readBuildReviewRubricSkill } from './build-review-registry.js';
import { resolveHarnessRoot } from './install-freshness.js';
import { captureReviewCoverage, type ReviewCoverage, type ReviewCoverageInventory } from './review-coverage.js';

/**
 * The aggregate is the cross-replay authority for build_review.  Keep its
 * serialization here: writers and replay readers independently gather their
 * inputs, but must bind those inputs with exactly the same contract.
 */
export const BUILD_REVIEW_AGGREGATE_BINDING_VERSION = 'build-review-aggregate-v4';

/**
 * The selected custom package is part of the policy binding.  A semantic
 * skill name on its own is deliberately insufficient: two providers (or two
 * origins under one provider) can expose the same name with different bytes.
 * The writer gets this from the package it actually captured; replay resolves
 * the same tuple again before it compares the digest.
 */
export interface BuildReviewCustomPolicySelection {
  readonly provider: string;
  readonly source: 'project' | 'global' | 'plugin';
  readonly skill: string;
  readonly bundleDigest: string;
}

export interface BuildReviewCatalogContentBinding {
  readonly digest: string;
  readonly selection?: BuildReviewCustomPolicySelection;
}

function digest(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')}`;
}

function completeCatalogDeclaration(
  catalog: readonly ResolvedBuildReviewCatalogEntry[],
  contentDigests: ReadonlyMap<string, BuildReviewCatalogContentBinding>,
) {
  return catalog.map((entry) =>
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
          contentDigest: contentDigests.get(entry.id)?.digest,
          ...(contentDigests.get(entry.id)?.selection === undefined
            ? {}
            : {
                selection: {
                  provider: contentDigests.get(entry.id)!.selection!.provider,
                  source: contentDigests.get(entry.id)!.selection!.source,
                  skill: contentDigests.get(entry.id)!.selection!.skill,
                },
              }),
        }
      : {
          id: entry.id,
          kind: entry.kind,
          policy: entry.policy,
          skill: getBuildReviewRubricDescriptor(entry.id).skillName,
          contract: getBuildReviewRubricDescriptor(entry.id).contract,
          contentDigest: contentDigests.get(entry.id)?.digest,
        },
  );
}

/**
 * Resolve every declared policy's current bytes for aggregate authority.
 *
 * Custom packages are selected by a provider catalog at dispatch. This module
 * deliberately does not rediscover them from arbitrary filesystem homes: a
 * same-name package from another provider is not evidence of what was judged.
 * Until a caller supplies the provider-qualified captured selection, omit
 * aggregate replay authority rather than guessing.
 */
export async function resolveBuildReviewCatalogContentDigests(
  _projectRoot: string,
  catalog: readonly ResolvedBuildReviewCatalogEntry[],
  customSelections: ReadonlyMap<string, BuildReviewCustomPolicySelection> = new Map(),
): Promise<ReadonlyMap<string, BuildReviewCatalogContentBinding> | undefined> {
  const digests = new Map<string, BuildReviewCatalogContentBinding>();
  const harnessRoot = await resolveHarnessRoot();
  for (const entry of catalog) {
    try {
      const builtinDigest =
        entry.kind === 'builtin'
          ? harnessRoot === null
            ? undefined
            : `sha256:${createHash('sha256')
                .update(await readBuildReviewRubricSkill(harnessRoot, entry.id), 'utf8')
                .digest('hex')}`
          : undefined;
      if (entry.kind === 'builtin') {
        if (builtinDigest === undefined || builtinDigest === 'unavailable') return undefined;
        digests.set(entry.id, { digest: builtinDigest });
        continue;
      }
      const selection = customSelections.get(entry.id);
      // Do not rediscover a policy by semantic name at the writer boundary.
      // The only authority here is the exact package selected by its provider
      // candidate and captured for this lap.
      if (
        selection === undefined ||
        selection.skill !== entry.skill ||
        (entry.source !== undefined && selection.source !== entry.source)
      )
        return undefined;
      digests.set(entry.id, { digest: selection.bundleDigest, selection });
    } catch {
      return undefined;
    }
  }
  return digests;
}

/** Construct a fresh aggregate binding; never feed a persisted aggregate back into it. */
export function captureBuildReviewAggregateCoverage(input: {
  readonly inventory: ReviewCoverageInventory;
  readonly attempt: string;
  readonly engineContentStamp: string;
  readonly catalog: readonly ResolvedBuildReviewCatalogEntry[];
  /** Every declared policy is content-bound. */
  readonly contentDigests: ReadonlyMap<string, BuildReviewCatalogContentBinding>;
}): ReviewCoverage | undefined {
  const units = input.inventory.units.map((unit) => {
    const rubric = unit.key.split(':', 1)[0] ?? '';
    const selection = input.contentDigests.get(rubric)?.selection;
    // Retain the selection tuple in the inventory, rather than the package
    // path. Replay needs provider/source/semantic identity to resolve the
    // current package through the normal provider catalog, while paths from a
    // prior candidate home are neither stable nor authority.
    const selectionReference =
      selection === undefined
        ? []
        : [
            {
              kind: 'artifact' as const,
              value: `policy:${selection.provider}:${selection.source}:${selection.skill}`,
            },
          ];
    return {
      ...unit,
      dependencies: unit.dependencies ?? [],
      references: [...unit.references, ...selectionReference],
    };
  });
  if (units.length === 0 || new Set(units.map((unit) => unit.key)).size !== units.length) return undefined;
  if (input.catalog.some((entry) => input.contentDigests.get(entry.id) === undefined)) return undefined;
  const declaration = completeCatalogDeclaration(input.catalog, input.contentDigests);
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
