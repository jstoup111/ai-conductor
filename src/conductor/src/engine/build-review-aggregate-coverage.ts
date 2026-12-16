import { createHash } from 'node:crypto';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { ResolvedBuildReviewCatalogEntry } from './resolved-config.js';
import { getBuildReviewRubricDescriptor, readBuildReviewRubricSkill } from './build-review-registry.js';
import { digestInstalledReviewPolicyBundle } from './build-review-policy-bundle.js';
import type { InstalledReviewSkill } from './build-review-policy.js';
import { resolveHarnessRoot } from './install-freshness.js';
import { captureReviewCoverage, type ReviewCoverage, type ReviewCoverageInventory } from './review-coverage.js';

/**
 * The aggregate is the cross-replay authority for build_review.  Keep its
 * serialization here: writers and replay readers independently gather their
 * inputs, but must bind those inputs with exactly the same contract.
 */
export const BUILD_REVIEW_AGGREGATE_BINDING_VERSION = 'build-review-aggregate-v4';

function digest(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')}`;
}

function completeCatalogDeclaration(
  catalog: readonly ResolvedBuildReviewCatalogEntry[],
  contentDigests: ReadonlyMap<string, string>,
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
          contentDigest: contentDigests.get(entry.id),
        }
      : {
          id: entry.id,
          kind: entry.kind,
          policy: entry.policy,
          skill: getBuildReviewRubricDescriptor(entry.id).skillName,
          contract: getBuildReviewRubricDescriptor(entry.id).contract,
          contentDigest: contentDigests.get(entry.id),
        },
  );
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

async function customPolicyDigest(
  projectRoot: string,
  entry: Extract<ResolvedBuildReviewCatalogEntry, { kind: 'custom' }>,
) {
  // The catalog is provider-owned at dispatch time, but a replay may only
  // reuse policy that is independently readable now. Project packages are the
  // portable shared surface; explicit global packages use the selected host's
  // standard catalog homes. Plugin packages deliberately fail closed here: a
  // listing-only plugin is not a durable byte authority.
  const roots =
    entry.source === 'plugin'
      ? []
      : entry.source === 'global'
        ? [
            join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'skills'),
            join(homedir(), '.claude', 'skills'),
          ]
        : [join(projectRoot, '.agents', 'skills'), join(projectRoot, '.claude', 'skills')];
  for (const root of roots) {
    const packageRoot = join(root, entry.skill);
    const canonicalSkillPath = join(packageRoot, 'SKILL.md');
    if (!(await exists(canonicalSkillPath))) continue;
    const policy: InstalledReviewSkill = {
      semanticName: entry.skill,
      source: (entry.source ?? 'project') as InstalledReviewSkill['source'],
      installationOrigin: canonicalSkillPath,
      canonicalSkillPath,
      packageRoot,
      declaredDependencies: entry.resources,
      availability: 'available',
    };
    return digestInstalledReviewPolicyBundle(policy);
  }
  return undefined;
}

/** Resolve every declared policy's current bytes for aggregate authority. */
export async function resolveBuildReviewCatalogContentDigests(
  projectRoot: string,
  catalog: readonly ResolvedBuildReviewCatalogEntry[],
): Promise<ReadonlyMap<string, string> | undefined> {
  const digests = new Map<string, string>();
  const harnessRoot = await resolveHarnessRoot();
  for (const entry of catalog) {
    try {
      const value =
        entry.kind === 'builtin'
          ? harnessRoot === null
            ? undefined
            : `sha256:${createHash('sha256')
                .update(await readBuildReviewRubricSkill(harnessRoot, entry.id), 'utf8')
                .digest('hex')}`
          : await customPolicyDigest(projectRoot, entry);
      if (value === undefined || value === 'unavailable') return undefined;
      digests.set(entry.id, value);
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
  readonly contentDigests: ReadonlyMap<string, string>;
}): ReviewCoverage | undefined {
  const units = input.inventory.units.map((unit) => ({ ...unit, dependencies: unit.dependencies ?? [] }));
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
