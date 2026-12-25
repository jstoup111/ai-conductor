import { isRegisteredRubric } from './build-review-registry.js';
import { execFile as execFileCallback } from 'node:child_process';
import { readFile as readFileDefault, realpath as realpathDefault } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';

import {
  deriveEffectiveBuildReviewVerdictWithDispositions,
  isBelowBuildReviewBlockingLapLimit,
  isBuildReviewFindingOutOfDelta,
  parseBuildReviewAggregate,
  type BuildReviewAggregate,
  type BuildReviewEffectiveVerdict,
  type BuildReviewEffectiveScope,
} from './build-review-aggregate.js';
import {
  BuildReviewDispositionStore,
  isRetiredBuildReviewRubric,
  matchesBuildReviewDisposition,
  rehydrateBuildReviewAcceptedRiskFinding,
  matchesBuildReviewReducedCoverageDisposition,
  type BuildReviewDispositionListResult,
  type BuildReviewDispositionRecord,
  type BuildReviewFeatureIdentity,
  type BuildReviewReducedCoverageListResult,
} from './build-review-dispositions.js';
import {
  CURRENT_BUILD_REVIEW_RUBRIC_CONTRACT_VERSION,
  isBelowSeverityThreshold,
  type BuildReviewSeverity,
} from './build-review-domain.js';
import {
  buildReviewSeverityThresholdPolicies,
  finalizedBuildReviewSourceIds,
  RemediationCaseStore,
  type RemediationCaseStoreReadResult,
} from './remediation-case-store.js';
import { resolveMainRepoRoot } from './park-marker.js';
import type { ConductorEvent } from '../types/events.js';
import {
  deriveChangedFileReferences,
  renderBuildReviewReducedCoverageEvidence,
  type ChangedFileReference,
} from './build-review-projections.js';
import { projectBuildReviewCustomSuppressionSources } from './build-review-suppression-history.js';
import { parseBuildReviewBranchArtifact } from './build-review-artifacts.js';
import type { ResolvedBuildReviewConfig } from './resolved-config.js';
import { pipelinePathFor, type ChildId } from './child-context.js';

const execFile = promisify(execFileCallback);

/** Projects the shared threshold view into confidence floors for effective verdicts. */
export function buildReviewConfidenceFloors(
  config: Pick<ResolvedBuildReviewConfig, 'catalog' | 'rubrics'>,
): Partial<Record<string, number>> {
  return Object.fromEntries(
    Object.entries(buildReviewThresholds(config)).map(([id, threshold]) => [id, threshold!.minConfidence]),
  );
}

export interface BuildReviewThreshold {
  readonly minConfidence: number;
  readonly minSeverity?: BuildReviewSeverity;
}
/** One resolved policy view shared by the runner, completion gate, and CLI. */
export function buildReviewThresholds(
  config: Pick<ResolvedBuildReviewConfig, 'catalog' | 'rubrics'>,
): Partial<Record<string, BuildReviewThreshold>> {
  return Object.fromEntries([
    ...Object.entries(config.rubrics).map(([id, policy]) => [
      id,
      {
        minConfidence: policy.min_confidence,
        ...(policy.min_severity === undefined || policy.min_severity === 'nit'
          ? {}
          : { minSeverity: policy.min_severity }),
      },
    ]),
    ...config.catalog
      .filter((entry) => entry.kind === 'custom')
      .map((entry) => [
        entry.id,
        {
          minConfidence: entry.policy.min_confidence,
          ...(entry.policy.min_severity === undefined || entry.policy.min_severity === 'nit'
            ? {}
            : { minSeverity: entry.policy.min_severity }),
        },
      ]),
  ]);
}
export function buildReviewSeverityThresholds(
  config: Pick<ResolvedBuildReviewConfig, 'catalog' | 'rubrics'>,
): Partial<Record<string, BuildReviewSeverity>> {
  return Object.fromEntries(
    Object.entries(buildReviewThresholds(config)).flatMap(([id, threshold]) =>
      threshold?.minSeverity === undefined ? [] : [[id, threshold.minSeverity]],
    ),
  );
}

/**
 * Absence can resolve an open action only when this lap itself is mechanically
 * healthy.  Operator coverage records explain a prior fault; they do not make
 * a current fault healthy, nor do they taint a later healthy lap.
 */
export function isBuildReviewLapHealthyForAbsenceRetirement(aggregate: BuildReviewAggregate): boolean {
  return (
    !Object.values(aggregate.results).some((result) => result.kind === 'infrastructure-failure') &&
    !(aggregate.currentCustomRubrics ?? []).some(
      (rubric) => aggregate.customResults?.[rubric]?.result.kind === 'infrastructure-failure',
    ) &&
    aggregate.scopeIncomplete.length === 0
  );
}

type DispositionStore = {
  list(feature: unknown): Promise<BuildReviewDispositionListResult>;
  listReducedCoverage(feature: unknown): Promise<BuildReviewReducedCoverageListResult>;
};

export interface BuildReviewEffectiveResolverDeps {
  readonly resolveMainRoot?: (projectRoot: string) => Promise<string>;
  readonly realpath?: (path: string) => Promise<string>;
  readonly createStore?: (projectRoot: string) => DispositionStore;
  /** Autonomous remediation cases; a finalized case settles its current sources. */
  readonly createCaseStore?: (
    projectRoot: string,
    feature: BuildReviewFeatureIdentity,
    child?: ChildId,
  ) => { read(): Promise<RemediationCaseStoreReadResult> };
  /** Reports durable dispositions that no longer bind the current contract. */
  readonly emit?: (
    event: Extract<ConductorEvent, { type: 'build_review_disposition_version_invalidated' }>,
  ) => void | Promise<void>;
  /** Reports ignored legacy records supplied by a custom disposition store. */
  readonly log?: (message: string) => void;
  /** Resolved operator floors, supplied by the live build-review runner. */
  readonly minConfidence?: Partial<Record<string, number>>;
  /** Resolved per-rubric advisory thresholds. */
  readonly minSeverity?: Partial<Record<string, BuildReviewSeverity>>;
  /** Current engine-owned delta frontier, never reconstructed from prose. */
  readonly scopes?: Partial<Record<string, BuildReviewEffectiveScope>>;
  /** Testable reader for the exact frozen diff referenced by a persisted lap scope. */
  readonly readCurrentLapChangedFiles?: (input: {
    readonly projectRoot: string;
    readonly mergeBase: string;
    readonly headSha: string;
  }) => Promise<readonly ChangedFileReference[]>;
  /** Testable branch-artifact reader used only when a caller did not supply scopes. */
  readonly readFile?: (path: string) => Promise<string>;
  /** The active stacked child; settled links are never read from its sibling. */
  readonly child: ChildId | undefined;
  /** Disabled adjudication has no case-store authority. */
  readonly adjudicationEnabled: boolean;
}

export type BuildReviewEffectiveResolution =
  | {
      readonly ok: true;
      readonly feature: BuildReviewFeatureIdentity;
      readonly effective: BuildReviewEffectiveVerdict;
      /** Exact shared section to stamp into the current lap artifact, if any. */
      readonly reducedCoverageEvidence?: string;
    }
  | { readonly ok: false; readonly reason: string };

export function rawBuildReviewFailIsEffectivelyAccepted(resolution: BuildReviewEffectiveResolution): boolean {
  return resolution.ok && resolution.effective.verdict === 'PASS' && resolution.effective.acceptedFindingIds.length > 0;
}

function sameFeature(left: BuildReviewFeatureIdentity, right: BuildReviewFeatureIdentity): boolean {
  return left.version === right.version && left.repository === right.repository && left.feature === right.feature;
}

function applyCurrentCustomEffectiveVerdict(
  aggregate: BuildReviewAggregate,
  effective: BuildReviewEffectiveVerdict,
  feature: BuildReviewFeatureIdentity,
  reducedCoverage: readonly import('./build-review-dispositions.js').BuildReviewReducedCoverageDispositionRecord[],
  dispositions: readonly import('./build-review-dispositions.js').BuildReviewDispositionRecord[],
  minConfidence: Partial<Record<string, number>>,
  settledSourceIds: ReadonlySet<string>,
  minSeverity: Partial<Record<string, BuildReviewSeverity>>,
  scopes: Partial<Record<string, BuildReviewEffectiveScope>>,
): BuildReviewEffectiveVerdict | undefined {
  const customSources = projectBuildReviewCustomSuppressionSources(aggregate);
  if (!customSources) return undefined;
  const customCompleted = (aggregate.currentCustomRubrics ?? []).filter((rubric) => {
    const result = aggregate.customResults?.[rubric]?.result;
    return result?.kind === 'judged' || result?.kind === 'scope-empty';
  }).length;
  const customFailures = (aggregate.currentCustomRubrics ?? []).flatMap((rubric) => {
    const member = aggregate.customResults?.[rubric];
    if (member?.result.kind !== 'infrastructure-failure' || member.declaration === undefined) return [];
    return [{ declaration: member.declaration, reason: member.result.reason }];
  });
  const hasCustomFailure = (aggregate.currentCustomRubrics ?? []).some(
    (rubric) => aggregate.customResults?.[rubric]?.result.kind === 'infrastructure-failure',
  );
  if (customCompleted === 0 && !hasCustomFailure) return effective;
  const uncoveredCustomFailure =
    customFailures.length !==
      (aggregate.currentCustomRubrics ?? []).filter(
        (rubric) => aggregate.customResults?.[rubric]?.result.kind === 'infrastructure-failure',
      ).length ||
    customFailures.some(
      (member) =>
        !matchesBuildReviewReducedCoverageDisposition(
          feature,
          { declaration: member.declaration, reason: member.reason },
          reducedCoverage,
        ),
    );
  const unresolved = [...effective.unresolvedFindingIds];
  const suppressed = [...effective.suppressedFindingIds];
  const advisory = [...(effective.advisoryFindingIds ?? [])];
  const outOfDelta = [...(effective.outOfDeltaFindingIds ?? [])];
  const settled = [...(effective.settledFindingIds ?? [])];
  const lapLimitsByRubric = new Map(aggregate.blockingLapLimits?.map((entry) => [entry.rubric, entry]) ?? []);
  const acceptedCustomFindingIds = new Set(
    Object.values(aggregate.customResults ?? {}).flatMap((member) =>
      member.result.kind !== 'judged'
        ? []
        : member.result.findings.flatMap((finding) => {
            const identity =
              typeof finding === 'object' && finding !== null && 'identity' in finding
                ? rehydrateBuildReviewAcceptedRiskFinding(
                    (finding as { identity?: { canonicalPayload?: unknown } }).identity?.canonicalPayload,
                  )
                : undefined;
            return identity && matchesBuildReviewDisposition(feature, identity, dispositions) ? [identity.id] : [];
          }),
    ),
  );
  for (const source of customSources) {
    if (acceptedCustomFindingIds.has(source.findingId)) continue;
    if (settledSourceIds.has(`${source.rubric}:${source.findingId}`)) {
      settled.push(source.findingId);
      continue;
    }
    const member = aggregate.customResults?.[source.rubric]?.result;
    const finding =
      member?.kind === 'judged'
        ? member.findings.find(
            (candidate) =>
              typeof candidate === 'object' &&
              candidate !== null &&
              'identity' in candidate &&
              (candidate as { identity?: { id?: unknown } }).identity?.id === source.findingId,
          )
        : undefined;
    if (
      finding !== undefined &&
      isBuildReviewFindingOutOfDelta(
        finding as import('./build-review-domain.js').BuildReviewCustomFinding,
        scopes[source.rubric],
      )
    ) {
      outOfDelta.push(source.findingId);
      continue;
    }
    if (source.confidence !== undefined && source.confidence < (minConfidence[source.rubric] ?? 0))
      suppressed.push(source.findingId);
    else if (
      source.severity !== undefined &&
      minSeverity[source.rubric] !== undefined &&
      isBelowSeverityThreshold(source.severity, minSeverity[source.rubric]!)
    )
      advisory.push(source.findingId);
    else if (isBelowBuildReviewBlockingLapLimit(source.severity, lapLimitsByRubric.get(source.rubric)))
      advisory.push(source.findingId);
    else unresolved.push(source.findingId);
  }
  const builtinCompleted = Object.values(aggregate.results).filter(
    (result) => result.kind === 'judged' || result.kind === 'scope-empty',
  ).length;
  return Object.freeze({
    ...effective,
    verdict:
      builtinCompleted + customCompleted > 0 &&
      unresolved.length === 0 &&
      effective.uncoveredInfrastructureFailureRubrics.length === 0 &&
      (effective.uncoveredScopeIncompleteRubrics?.length ?? 0) === 0 &&
      !uncoveredCustomFailure
        ? 'PASS'
        : 'FAIL',
    unresolvedFindingIds: Object.freeze(unresolved),
    acceptedFindingIds: Object.freeze([...new Set([...effective.acceptedFindingIds, ...acceptedCustomFindingIds])]),
    suppressedFindingIds: Object.freeze(suppressed),
    ...(advisory.length === 0 ? {} : { advisoryFindingIds: Object.freeze(advisory) }),
    ...(outOfDelta.length === 0 ? {} : { outOfDeltaFindingIds: Object.freeze(outOfDelta) }),
    ...(settled.length === 0 ? {} : { settledFindingIds: Object.freeze(settled) }),
  });
}

/**
 * The single built-in plus current-custom reduction. The live gate and the
 * operator findings command both call this, so neither can report a verdict
 * the other would not. `dispositions` is the full record list: built-in
 * acceptance is limited to testQuality here, custom acceptance matches by
 * rehydrated identity.
 */
export function deriveComposedBuildReviewEffectiveVerdict(
  aggregate: BuildReviewAggregate,
  feature: BuildReviewFeatureIdentity,
  dispositions: readonly import('./build-review-dispositions.js').BuildReviewDispositionRecord[],
  reducedCoverage: readonly import('./build-review-dispositions.js').BuildReviewReducedCoverageDispositionRecord[],
  minConfidence: Partial<Record<string, number>> = {},
  settledSourceIds: ReadonlySet<string> = new Set(),
  minSeverity: Partial<Record<string, BuildReviewSeverity>> = {},
  scopes: Partial<Record<string, BuildReviewEffectiveScope>> = {},
): BuildReviewEffectiveVerdict | undefined {
  const builtinDispositions = dispositions.filter(
    (record) =>
      isRegisteredRubric(record.finding.canonicalPayload.rubric) && 'concernKind' in record.finding.canonicalPayload,
  );
  const builtinScopes = Object.fromEntries(
    Object.entries(scopes).filter(([rubric]) => isRegisteredRubric(rubric)),
  ) as Partial<Record<import('../types/config.js').BuildReviewRubricId, BuildReviewEffectiveScope>>;
  const builtin = deriveEffectiveBuildReviewVerdictWithDispositions(
    aggregate,
    feature,
    builtinDispositions,
    reducedCoverage,
    minConfidence as Partial<Record<import('../types/config.js').BuildReviewRubricId, number>>,
    settledSourceIds,
    minSeverity as Partial<Record<import('../types/config.js').BuildReviewRubricId, BuildReviewSeverity>>,
    builtinScopes,
  );
  return builtin === undefined
    ? undefined
    : applyCurrentCustomEffectiveVerdict(
        aggregate,
        builtin,
        feature,
        reducedCoverage,
        dispositions,
        minConfidence,
        settledSourceIds,
        minSeverity,
        scopes,
      );
}

/**
 * Turns a linked-worktree path into the one identity used by both the CLI and
 * live build-review runner. A main checkout, nested path, or unresolved path
 * cannot accidentally consume another feature's accepted-risk state.
 */
export async function resolveBuildReviewFeatureIdentity(
  projectRoot: string,
  deps: Pick<BuildReviewEffectiveResolverDeps, 'resolveMainRoot' | 'realpath'> = {},
): Promise<BuildReviewFeatureIdentity | undefined> {
  try {
    const mainRoot = await (deps.resolveMainRoot ?? resolveMainRepoRoot)(projectRoot);
    const realpath = deps.realpath ?? realpathDefault;
    const [repository, worktree] = await Promise.all([realpath(mainRoot), realpath(projectRoot)]);
    const feature = relative(join(repository, '.worktrees'), worktree);
    if (
      !feature ||
      feature === '.' ||
      isAbsolute(feature) ||
      feature === '..' ||
      feature.startsWith(`..${sep}`) ||
      feature.includes(sep)
    ) {
      return undefined;
    }
    return { version: 'v1', repository, feature };
  } catch {
    return undefined;
  }
}

async function readSettledBuildReviewSourceIds(
  projectRoot: string,
  feature: BuildReviewFeatureIdentity,
  deps: BuildReviewEffectiveResolverDeps,
): Promise<ReadonlySet<string>> {
  if (deps.adjudicationEnabled === false) return new Set();
  try {
    const create =
      deps.createCaseStore ??
      ((root: string, caseFeature: BuildReviewFeatureIdentity, child?: ChildId) =>
        new RemediationCaseStore(root, caseFeature, child === undefined ? {} : { child }));
    const read = await create(projectRoot, feature, deps.child).read();
    if (read.ok)
      return finalizedBuildReviewSourceIds(
        read.state.cases,
        buildReviewSeverityThresholdPolicies(deps.minSeverity ?? {}),
      );
    deps.log?.(`remediation case state unavailable (${read.reason}); no finding treated as settled`);
  } catch {
    deps.log?.('remediation case state unavailable; no finding treated as settled');
  }
  return new Set();
}

/**
 * Recover the durable frontier for readers entered after the runner exited
 * (CLI, gate completion and conductor).  Exact hunk identity is retained for
 * built-ins; custom regions without full line references fall back safely to
 * their delta path and therefore cannot be incorrectly excluded.
 */
async function readCurrentLapScopes(
  projectRoot: string,
  aggregate: BuildReviewAggregate,
  deps: Pick<BuildReviewEffectiveResolverDeps, 'readCurrentLapChangedFiles' | 'readFile' | 'child'>,
): Promise<Partial<Record<string, BuildReviewEffectiveScope>>> {
  const readCurrentLapChangedFiles =
    deps.readCurrentLapChangedFiles ??
    (async ({
      projectRoot: scopeProjectRoot,
      mergeBase,
      headSha,
    }: {
      readonly projectRoot: string;
      readonly mergeBase: string;
      readonly headSha: string;
    }) => {
      const { stdout } = await execFile('git', ['diff', '--no-ext-diff', `${mergeBase}..${headSha}`, '--', '.'], {
        cwd: scopeProjectRoot,
      });
      return deriveChangedFileReferences(stdout);
    });
  const readBranchArtifact = deps.readFile ?? ((path: string) => readFileDefault(path, 'utf8'));
  const changedFilesBySnapshot = new Map<string, Promise<readonly ChangedFileReference[]>>();
  const changedFilesFor = (mergeBase: string, headSha: string): Promise<readonly ChangedFileReference[]> => {
    const key = `${mergeBase}\u0000${headSha}`;
    let changedFiles = changedFilesBySnapshot.get(key);
    if (changedFiles === undefined) {
      changedFiles = readCurrentLapChangedFiles({ projectRoot, mergeBase, headSha });
      changedFilesBySnapshot.set(key, changedFiles);
    }
    return changedFiles;
  };
  const rubrics = [...Object.keys(aggregate.results), ...(aggregate.currentCustomRubrics ?? [])];
  const entries = await Promise.all(
    rubrics.map(async (rubric) => {
      try {
        const artifact = parseBuildReviewBranchArtifact(
          JSON.parse(
            await readBranchArtifact(
              pipelinePathFor(projectRoot, join('build-review', aggregate.lapId, `${rubric}.json`), deps.child),
            ),
          ),
        );
        if (!artifact?.reviewScope || 'kind' in artifact.reviewScope) return undefined;
        const changedFiles = await changedFilesFor(artifact.reviewScope.mergeBase, artifact.reviewScope.headSha);
        return [
          rubric,
          {
            reviewScope: artifact.reviewScope,
            changedFiles,
          },
        ] as const;
      } catch {
        return undefined;
      }
    }),
  );
  return Object.fromEntries(entries.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined));
}

/**
 * The only live join of raw current-lap evidence and operator state. The
 * aggregate is validated before state is read; a state failure is a failed
 * review rather than an implicit absence of accepted findings.
 */
export async function resolveEffectiveBuildReviewVerdict(
  projectRoot: string,
  value: unknown,
  deps: BuildReviewEffectiveResolverDeps,
): Promise<BuildReviewEffectiveResolution> {
  const aggregate = parseBuildReviewAggregate(value);
  if (!aggregate) return { ok: false, reason: 'build-review aggregate is invalid' };
  const feature = await resolveBuildReviewFeatureIdentity(projectRoot, deps);
  if (!feature) return { ok: false, reason: 'build-review feature identity is unavailable' };
  let listed: BuildReviewDispositionListResult;
  let reducedCoverage: BuildReviewReducedCoverageListResult;
  try {
    const store = (deps.createStore ?? ((root: string) => new BuildReviewDispositionStore(root)))(projectRoot);
    listed = await store.list(feature);
    reducedCoverage = await store.listReducedCoverage(feature);
  } catch {
    return { ok: false, reason: 'build-review disposition state is unavailable' };
  }
  if (!listed.ok) return { ok: false, reason: `build-review disposition state is unavailable: ${listed.message}` };
  if (!reducedCoverage.ok)
    return { ok: false, reason: `build-review disposition state is unavailable: ${reducedCoverage.message}` };
  if (listed.records.some((record) => !sameFeature(record.feature, feature))) {
    return { ok: false, reason: 'build-review disposition state returned a foreign feature record' };
  }
  const dispositions = listed.records.filter((record) => {
    const rubric = record?.finding?.canonicalPayload?.rubric;
    if (!isRetiredBuildReviewRubric(rubric)) return true;
    deps.log?.(`ignored retired rubric record: ${rubric}`);
    return false;
  });
  const reducedCoverageRecords = reducedCoverage.records.filter((record) => {
    const rubric = record?.identity?.rubric;
    if (!isRetiredBuildReviewRubric(rubric)) return true;
    deps.log?.(`ignored retired rubric record: ${rubric}`);
    return false;
  });
  for (const record of dispositions) {
    const payload = record.finding.canonicalPayload;
    if (!('contractVersion' in payload)) continue;
    if (payload.contractVersion !== CURRENT_BUILD_REVIEW_RUBRIC_CONTRACT_VERSION) {
      await deps.emit?.({
        type: 'build_review_disposition_version_invalidated',
        feature: feature.feature,
        findingId: record.finding.id,
        rubric: record.finding.canonicalPayload.rubric,
        contractVersion: payload.contractVersion,
      });
    }
  }
  let effective: BuildReviewEffectiveVerdict | undefined;
  const scopes = deps.scopes ?? (await readCurrentLapScopes(projectRoot, aggregate, deps));
  try {
    effective = deriveComposedBuildReviewEffectiveVerdict(
      aggregate,
      feature,
      dispositions,
      reducedCoverageRecords,
      deps.minConfidence ?? {},
      new Set(),
      deps.minSeverity ?? {},
      scopes,
    );
    // The adjudication coordinator finalizes cases and marks the step done; this
    // completion check must honor the same settlement or the gate re-selects a
    // settled lap until the loop guard halts it. Unreadable case state settles
    // nothing, so it can only keep a finding unresolved, never pass one.
    const settledSourceIds = await readSettledBuildReviewSourceIds(projectRoot, feature, deps);
    if (effective && settledSourceIds.size > 0) {
      effective = deriveComposedBuildReviewEffectiveVerdict(
        aggregate,
        feature,
        dispositions,
        reducedCoverageRecords,
        deps.minConfidence ?? {},
        settledSourceIds,
        deps.minSeverity ?? {},
        scopes,
      );
    }
  } catch {
    return { ok: false, reason: 'build-review disposition state is invalid' };
  }
  if (!effective) return { ok: false, reason: 'build-review disposition state cannot resolve current findings' };
  const renderedReducedCoverage = renderBuildReviewReducedCoverageEvidence({
    state: 'known',
    records: reducedCoverageRecords,
    currentFailures: [
      ...Object.values(aggregate.results).filter((result) => result.kind === 'infrastructure-failure'),
      ...aggregate.scopeIncomplete,
      ...(aggregate.currentCustomRubrics ?? []).flatMap((rubric) => {
        const member = aggregate.customResults?.[rubric];
        return member?.result.kind === 'infrastructure-failure' && member.declaration !== undefined
          ? [{ rubric, reason: member.result.reason, detail: member.result.detail, declaration: member.declaration }]
          : [];
      }),
    ],
  });
  if (!renderedReducedCoverage.ok) return { ok: false, reason: renderedReducedCoverage.message };
  return {
    ok: true,
    feature,
    effective,
    ...(renderedReducedCoverage.section === undefined
      ? {}
      : { reducedCoverageEvidence: renderedReducedCoverage.section }),
  };
}

export type {
  BuildReviewAggregate,
  BuildReviewEffectiveVerdict,
  BuildReviewDispositionRecord,
  BuildReviewFeatureIdentity,
};
