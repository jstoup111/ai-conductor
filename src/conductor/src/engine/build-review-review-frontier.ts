import { createHash } from 'node:crypto';

import type { BuildReviewRubricId } from '../types/config.js';
import type {
  BuildReviewArtifactReviewScope,
  BuildReviewReplayCarriedHunk,
  BuildReviewReviewScope,
  ReviewedHunk,
} from './build-review-artifacts.js';
import type { BuildReviewLapId } from './build-review-domain.js';
import type { ResolvedBuildReviewRubricPolicy } from './resolved-config.js';
import type { BuildReviewCustomFinding, BuildReviewFinding } from './build-review-domain.js';
import type { BuildReviewCandidateScopeResolutionIndeterminate } from './build-review-domain.js';
import type { ChangedFileReference } from './build-review-projections.js';
import type { BuildReviewUnresolvedMarker } from './build-review-inputs.js';
import { buildReviewAdjudicationSourceId } from './build-review-adjudication-context.js';
import { canonicalizeBuildReviewFindingIdentity } from './build-review-finding-identity.js';
import { mapBuildReviewFindingToHunks, type BuildReviewFindingHunkTarget } from './build-review-finding-hunks.js';
import type { RemediationCaseRow } from './remediation-case-artifact.js';
import { currentBuildReviewSourceLinks, type RemediationCaseRecord } from './remediation-case-store.js';

/** Test-quality analysis facts that determine whether a prior lap is reusable. */
export interface BuildReviewTestScopePolicyIdentity {
  readonly analysisVersion: string;
  readonly bindingIdentity: string;
}

/**
 * The resolved policy facts that determine one rubric's review scope.
 *
 * `engineStamp` is deliberately accepted but excluded: an engine rebuild does
 * not change what the policy asks the rubric to review.
 */
export interface BuildReviewPolicyIdentityInputs {
  readonly contractVersion: string;
  readonly projectionVersion: string;
  readonly declarationFingerprint: string;
  readonly effectiveBundleDigest: string;
  readonly provider: string;
  readonly model: string;
  readonly effort: string;
  readonly engineStamp: string;
  readonly testScope?: BuildReviewTestScopePolicyIdentity;
}

/**
 * The declaration part of a rubric's lap-scope identity. `max_blocking_laps`
 * and `post_limit_min_severity` are applied after judgement (adr-2026-10-19
 * D8), so they are omitted: declaring or changing either never resets a
 * rubric's delta scope.
 */
export function buildReviewScopeDeclarationFingerprint(policy: ResolvedBuildReviewRubricPolicy): string {
  const {
    max_blocking_laps: _appliedAfterJudgement,
    post_limit_min_severity: _postLimitMinSeverity,
    ...judgedPolicy
  } = policy;
  return `sha256:${createHash('sha256').update(JSON.stringify(judgedPolicy)).digest('hex')}`;
}

/**
 * Canonical, path-free identity for the policy governing one rubric's lap.
 *
 * This is intentionally narrower than a semantic cache key: per-lap review
 * scope must survive a source-diff change and an engine-only rebuild.
 */
export function buildReviewPolicyIdentity(
  rubric: BuildReviewRubricId | string,
  inputs: BuildReviewPolicyIdentityInputs,
): string {
  const canonical = {
    version: 1,
    rubric,
    contractVersion: inputs.contractVersion,
    projectionVersion: inputs.projectionVersion,
    declarationFingerprint: inputs.declarationFingerprint,
    effectiveBundleDigest: inputs.effectiveBundleDigest,
    provider: inputs.provider,
    model: inputs.model,
    effort: inputs.effort,
    ...(rubric === 'testQuality'
      ? {
          testScopeAnalysisVersion: inputs.testScope?.analysisVersion ?? null,
          testScopeBindingIdentity: inputs.testScope?.bindingIdentity ?? null,
        }
      : {}),
  };
  return `sha256:${createHash('sha256').update(JSON.stringify(canonical)).digest('hex')}`;
}

/** One readable or unreadable branch-artifact scope from an earlier lap. */
export interface BuildReviewReviewScopePriorLap {
  readonly lapId: BuildReviewLapId;
  readonly reviewScope?: BuildReviewArtifactReviewScope;
}

/** Facts needed to decide one rubric's scope before its projection is built. */
export interface DecideBuildReviewReviewScopeInput {
  readonly lapId: BuildReviewLapId;
  readonly changedFiles: readonly ChangedFileReference[];
  readonly mergeBase: string;
  readonly headSha: string;
  readonly policyIdentity: string;
  readonly priorLaps: readonly BuildReviewReviewScopePriorLap[];
  /** Exact operation-authorized transport from a prior base into this one. */
  readonly replayCarriedHunks?: readonly BuildReviewReplayCarriedHunk[];
  /** The current rubric; authority for another rubric is never interchangeable. */
  readonly rubric?: string;
  /** Hunks made safe by the current, policy-compatible evidence view. */
  readonly settledHunks?: readonly ReviewedHunk[];
  /** An unapplied open case has no current hunk on its source path. */
  readonly openSourceUnmapped: boolean;
}

function isReadableReviewScope(
  reviewScope: BuildReviewArtifactReviewScope | undefined,
): reviewScope is BuildReviewReviewScope {
  return reviewScope !== undefined && !('kind' in reviewScope);
}

function currentHunks(changedFiles: readonly ChangedFileReference[]): readonly ReviewedHunk[] {
  const seen = new Set<string>();
  const hunks: ReviewedHunk[] = [];
  for (const file of changedFiles) {
    for (const hunk of file.hunks) {
      const key = `${file.path}\u0000${hunk.contentHash}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hunks.push({ path: file.path, contentHash: hunk.contentHash });
    }
  }
  return hunks;
}

function carriesFromPriorLaps(
  priorLaps: readonly (BuildReviewReviewScopePriorLap & { readonly reviewScope: BuildReviewReviewScope })[],
  input: Pick<DecideBuildReviewReviewScopeInput, 'replayCarriedHunks' | 'rubric'>,
): readonly BuildReviewReplayCarriedHunk[] {
  if (!input.rubric) return [];
  const byLap = new Map(priorLaps.map((lap) => [lap.lapId, lap]));
  const current = new Map<string, ReviewedHunk>();
  const carries: BuildReviewReplayCarriedHunk[] = [];
  for (const carry of input.replayCarriedHunks ?? []) {
    if (carry.rubric !== input.rubric || !carry.contextHash || carry.prior.path !== carry.current.path) continue;
    const judgingLap = byLap.get(carry.predecessorLapId);
    if (!judgingLap || !judgingLap.reviewScope.reviewedHunks.some((hunk) => hunkKey(hunk) === hunkKey(carry.prior)))
      continue;
    const key = hunkKey(carry.current);
    if (current.has(key)) return [];
    current.set(key, carry.current);
    carries.push(carry);
  }
  return carries;
}

/**
 * Decides whether a rubric must judge the complete current diff before any
 * settled-hunk reduction.  Rebase provenance intentionally is not an input:
 * only the durable merge-base identity controls that full-lap boundary.
 */
export function decideBuildReviewReviewScope(
  input: DecideBuildReviewReviewScopeInput,
): BuildReviewReviewScope | undefined {
  const reviewedHunks = currentHunks(input.changedFiles);
  const readablePriorLaps = input.priorLaps.filter((lap) =>
    isReadableReviewScope(lap.reviewScope),
  ) as readonly (BuildReviewReviewScopePriorLap & { readonly reviewScope: BuildReviewReviewScope })[];
  // A retry at the same lap is a replay, not new evidence.  Keeping the
  // original record also makes cache recovery and disposition-only rejoin
  // idempotent.
  const currentRecord = readablePriorLaps.find(
    (lap) =>
      lap.lapId === input.lapId &&
      lap.reviewScope.mergeBase === input.mergeBase &&
      lap.reviewScope.policyIdentity === input.policyIdentity,
  );
  if (currentRecord !== undefined) return currentRecord.reviewScope;
  const latestReadable = readablePriorLaps.reduce<(typeof readablePriorLaps)[number] | undefined>(
    (latest, lap) => (latest === undefined || lap.reviewScope.sequence > latest.reviewScope.sequence ? lap : latest),
    undefined,
  );
  const sequence = latestReadable === undefined ? 1 : latestReadable.reviewScope.sequence + 1;
  const accountedUnreadableLapIds = new Set(readablePriorLaps.flatMap((lap) => lap.reviewScope.unreadableLapIds));
  const unreadableLapIds = input.priorLaps
    .filter(
      (lap) => lap.reviewScope !== undefined && 'kind' in lap.reviewScope && !accountedUnreadableLapIds.has(lap.lapId),
    )
    .map((lap) => lap.lapId);
  const authorizedCarryRecords = carriesFromPriorLaps(readablePriorLaps, input);
  const authorizedCarries = authorizedCarryRecords.map((carry) => carry.current);
  const reason =
    unreadableLapIds.length > 0
      ? 'record-unreadable'
      : latestReadable === undefined
        ? 'first-lap'
        : latestReadable.reviewScope.mergeBase !== input.mergeBase && authorizedCarries.length === 0
          ? 'merge-base-changed'
          : latestReadable.reviewScope.policyIdentity !== input.policyIdentity
            ? 'version-changed'
            : input.openSourceUnmapped
              ? 'open-source-unmapped'
              : undefined;

  if (reason === undefined) {
    // `settledBuildReviewHunks` has already applied live-finding ownership to
    // replay carries. Do not re-add carries here: doing so would let a carry
    // override the open finding that deliberately kept the hunk unsettled.
    const settled = new Set((input.settledHunks ?? []).map(hunkKey));
    const deltaHunks = reviewedHunks.filter((hunk) => !settled.has(hunkKey(hunk)));
    return {
      mode: 'delta',
      reason: 'delta',
      sequence,
      unreadableLapIds: [],
      mergeBase: input.mergeBase,
      headSha: input.headSha,
      policyIdentity: input.policyIdentity,
      predecessorLapId: latestReadable!.lapId,
      ...(authorizedCarries.length === 0 ? {} : { carriedHunks: authorizedCarries }),
      ...(authorizedCarryRecords.length === 0
        ? {}
        : {
            carriedHunkOrigins: authorizedCarryRecords.map((carry) => ({
              hunk: carry.current,
              judgingLapId: carry.predecessorLapId,
            })),
          }),
      // `reviewedHunks` is evidence of what this lap actually judged, not
      // the candidate frontier from which that judgment was selected.  A
      // scope-empty delta therefore contributes no settlement evidence.
      reviewedHunks: deltaHunks,
      deltaHunks,
      outOfDeltaSourceIds: [],
    };
  }

  return {
    mode: 'full',
    reason,
    sequence,
    unreadableLapIds: reason === 'record-unreadable' ? unreadableLapIds : [],
    mergeBase: input.mergeBase,
    headSha: input.headSha,
    policyIdentity: input.policyIdentity,
    ...(latestReadable === undefined ? {} : { predecessorLapId: latestReadable.lapId }),
    reviewedHunks,
    deltaHunks: reviewedHunks,
    outOfDeltaSourceIds: [],
  };
}

export { mapBuildReviewFindingToHunks, type BuildReviewFindingHunkTarget } from './build-review-finding-hunks.js';

function hunkKey(hunk: ReviewedHunk): string {
  return `${hunk.path}\u0000${hunk.contentHash}`;
}

export interface BuildReviewSettledHunkFinding {
  readonly sourceId: string;
  readonly finding: BuildReviewFinding | BuildReviewCustomFinding;
}

/** Current act cases that remain a frontier risk, split by applied effect. */
export interface BuildReviewLiveActSourceIds {
  /** Live actions without an applied effect retain conservative file fallback. */
  readonly unappliedLiveSourceIds: ReadonlySet<string>;
  /** Applied-open actions retain only their concrete current-hunk risk. */
  readonly appliedLiveSourceIds: ReadonlySet<string>;
}

/**
 * Open action work remains live even after an effect has been applied; a
 * failed or reserved action is likewise still a live obligation.  Resolve
 * source ownership first so superseded case links cannot revive old risk.
 */
export function buildReviewLiveActSourceIds(cases: readonly RemediationCaseRecord[]): BuildReviewLiveActSourceIds {
  const unappliedLiveSourceIds = new Set<string>();
  const appliedLiveSourceIds = new Set<string>();
  for (const [sourceId, { record }] of currentBuildReviewSourceLinks(cases)) {
    if (record.disposition !== 'act') continue;
    const applied = record.effect.kind === 'action' && record.effect.status === 'applied';
    const live =
      record.resolution === 'open' ||
      (record.effect.kind === 'action' && (record.effect.status === 'failed' || record.effect.status === 'reserved'));
    if (!live) continue;
    if (applied) appliedLiveSourceIds.add(sourceId);
    else unappliedLiveSourceIds.add(sourceId);
  }
  return { unappliedLiveSourceIds, appliedLiveSourceIds };
}

/**
 * Unknown test-scope facts are modeled as synthetic sources so the frontier
 * uses the same hunk/file mapping as ordinary findings.  They never enter
 * adjudication; their identifiers exist solely to keep uncertainty in scope.
 */
export function buildReviewTestScopeUnknownSources(input: {
  readonly unresolvedMarkers: readonly BuildReviewUnresolvedMarker[];
  readonly indeterminateCandidates: readonly BuildReviewCandidateScopeResolutionIndeterminate[];
}): readonly BuildReviewSettledHunkFinding[] {
  const markerSources = input.unresolvedMarkers.map((marker) => {
    const sourceId = `testQuality:unknown-marker:${createHash('sha256').update(`${marker.selector}\u0000${marker.reference}`).digest('hex')}`;
    return {
      sourceId,
      finding: {
        concernKind: 'test-scope-unresolved',
        summary: `Unresolved test marker: ${marker.reference}`,
        evidenceLocations: [],
        anchor: {
          rubric: 'testQuality' as const,
          locus: { path: marker.selector, contentHash: sourceId, display: marker.reference },
        },
      },
    } satisfies BuildReviewSettledHunkFinding;
  });
  const candidateSources = input.indeterminateCandidates.map((candidate) => {
    const sourceId = `testQuality:unknown-candidate:${createHash('sha256').update(candidate.candidateId).digest('hex')}`;
    return {
      sourceId,
      finding: {
        concernKind: 'test-scope-indeterminate',
        summary: `Indeterminate test candidate: ${candidate.candidateId}`,
        evidenceLocations: [],
        anchor: { rubric: 'testQuality' as const, locus: candidate.sourceRegion },
      },
    } satisfies BuildReviewSettledHunkFinding;
  });
  return [...markerSources, ...candidateSources];
}

/**
 * Only an unapplied source can require a full review when its path vanished
 * from the current diff.  An applied open source intentionally does not: its
 * repair's changed hunks are already part of the ordinary unsettled delta.
 */
export function hasUnappliedLiveSourceWithoutCurrentHunk(input: {
  readonly sources: readonly BuildReviewSettledHunkFinding[];
  readonly unappliedLiveSourceIds: ReadonlySet<string>;
  readonly changedFiles: readonly ChangedFileReference[];
}): boolean {
  return input.sources.some((source) => {
    if (!input.unappliedLiveSourceIds.has(source.sourceId)) return false;
    const targets = mapBuildReviewFindingToHunks(source.finding, input.changedFiles);
    // An unresolved source which no longer maps anywhere is not evidence
    // that it was fixed. It must drive the rubric's full review just like a
    // file fallback with no current hunk.
    return (
      targets.length === 0 ||
      targets.some(
        (target) =>
          target.kind === 'file' && !input.changedFiles.find((file) => file.path === target.path)?.hunks.length,
      )
    );
  });
}

/** Evidence from one policy-compatible, successfully judged rubric lap. */
export interface BuildReviewSettledHunkLap {
  /** Needed to bind cross-base carry authority to the actual judged lap. */
  readonly lapId?: BuildReviewLapId;
  readonly reviewScope: BuildReviewReviewScope;
  readonly findings: readonly BuildReviewSettledHunkFinding[];
}

export interface SettledBuildReviewHunksInput {
  readonly changedFiles: readonly ChangedFileReference[];
  readonly mergeBase: string;
  readonly policyIdentity: string;
  readonly laps: readonly BuildReviewSettledHunkLap[];
  /** Exact operation-authorized hunk transport across a merge-base change. */
  readonly replayCarriedHunks?: readonly BuildReviewReplayCarriedHunk[];
  /** The current rubric; replay authority is scoped to it. */
  readonly rubric?: string;
  /** Exact sources made non-blocking by dispositions, cases or thresholds. */
  readonly nonBlockingSourceIds?: ReadonlySet<string>;
  /**
   * A resolved `act` case whose action effect was applied settles every source
   * it owns for frontier purposes.  This is intentionally distinct from
   * `finalizedBuildReviewSourceIds`, which retains its merged-link-only
   * completion semantics.
   */
  readonly resolvedAppliedActSourceIds?: ReadonlySet<string>;
  /** Unapplied live sources retain their concrete or conservative file target. */
  readonly unappliedLiveSourceIds?: ReadonlySet<string>;
  /** Applied-open sources retain only concrete current-hunk targets. */
  readonly appliedLiveSourceIds?: ReadonlySet<string>;
  /** Test-quality unresolved candidates are unknown risk, not absence. */
  readonly unknownSourceIds?: ReadonlySet<string>;
  /** Location-bearing unknown test scope facts, keyed by `unknownSourceIds`. */
  readonly unknownSources?: readonly BuildReviewSettledHunkFinding[];
}

/**
 * Settles only hunks backed by current-policy evidence.  A live or unknown
 * source wins over a later clean lap, preventing a repair retry from hiding a
 * defect that still needs action.
 */
export function settledBuildReviewHunks(input: SettledBuildReviewHunksInput): readonly ReviewedHunk[] {
  const current = currentHunks(input.changedFiles);
  const namedLaps = input.laps.filter(
    (lap): lap is BuildReviewSettledHunkLap & { readonly lapId: NonNullable<BuildReviewSettledHunkLap['lapId']> } =>
      lap.lapId !== undefined,
  );
  const authorizedCarryRecords = carriesFromPriorLaps(namedLaps, {
    replayCarriedHunks: input.replayCarriedHunks,
    rubric: input.rubric,
  });
  const authorizedCarries = authorizedCarryRecords.map((carry) => carry.current);
  const authorizedCarryKeys = new Set(authorizedCarries.map(hunkKey));
  const eligible = input.laps.filter((lap) => {
    if (lap.reviewScope.policyIdentity !== input.policyIdentity) return false;
    if (lap.reviewScope.mergeBase === input.mergeBase) return true;
    return authorizedCarryRecords.some((carry) => carry.predecessorLapId === lap.lapId);
  });
  const nonBlocking = input.nonBlockingSourceIds ?? new Set<string>();
  const resolvedAppliedAct = input.resolvedAppliedActSourceIds ?? new Set<string>();
  const unappliedLive = input.unappliedLiveSourceIds ?? new Set<string>();
  const appliedLive = input.appliedLiveSourceIds ?? new Set<string>();
  const unknown = input.unknownSourceIds ?? new Set<string>();
  const unknownSources = input.unknownSources ?? [];
  return current.filter((hunk) => {
    const key = hunkKey(hunk);
    const reviewed = eligible.some((lap) => {
      if (lap.reviewScope.mergeBase === input.mergeBase)
        return lap.reviewScope.reviewedHunks.some((candidate) => hunkKey(candidate) === key);
      return (
        authorizedCarryKeys.has(key) &&
        authorizedCarryRecords.some(
          (carry) =>
            carry.predecessorLapId === lap.lapId &&
            carry.contextHash.length > 0 &&
            carry.prior.path === carry.current.path &&
            hunkKey(carry.current) === key &&
            lap.reviewScope.reviewedHunks.some((candidate) => hunkKey(candidate) === hunkKey(carry.prior)),
        )
      );
    });
    if (!reviewed) return false;
    if (
      unknownSources.some(
        (source) =>
          unknown.has(source.sourceId) &&
          mapBuildReviewFindingToHunks(source.finding, input.changedFiles).some((target) =>
            target.kind === 'hunks'
              ? target.hunks.some((candidate) => hunkKey(candidate) === key)
              : target.path === hunk.path,
          ),
      )
    )
      return false;
    for (const lap of eligible) {
      for (const source of lap.findings) {
        const targets = mapBuildReviewFindingToHunks(source.finding, input.changedFiles);
        const mapsHere = targets.some((target) =>
          target.kind === 'hunks'
            ? target.hunks.some((candidate) => hunkKey(candidate) === key)
            : target.path === hunk.path,
        );
        if (!mapsHere) continue;
        if (unknown.has(source.sourceId) || unappliedLive.has(source.sourceId)) return false;
        if (appliedLive.has(source.sourceId)) {
          // A repair can rewrite its old anchor. Its file fallback must not
          // re-open unrelated hunks; only a concrete current anchor stays live.
          if (
            targets.some(
              (target) => target.kind === 'hunks' && target.hunks.some((candidate) => hunkKey(candidate) === key),
            )
          )
            return false;
          continue;
        }
        // Scope records predate the adjudication source-id prefix. A rubric
        // already namespaces its own record, so preserve those durable bare
        // finding IDs while accepting newer fully-qualified values too.
        const bareFindingId = source.sourceId.slice(source.sourceId.indexOf(':') + 1);
        const outOfDelta =
          lap.reviewScope.outOfDeltaSourceIds.includes(source.sourceId) ||
          lap.reviewScope.outOfDeltaSourceIds.includes(bareFindingId);
        if (!nonBlocking.has(source.sourceId) && !resolvedAppliedAct.has(source.sourceId) && !outOfDelta) return false;
      }
    }
    return true;
  });
}

/** The branch-artifact facts needed to join predecessor findings to case sources. */
export interface BuildReviewProvenanceArtifact {
  readonly rubric: string;
  readonly result: {
    readonly kind: string;
    readonly contractVersion?: string;
    readonly findings?: readonly unknown[];
  };
}

export interface BuildReviewProvenanceCaseSource {
  readonly sourceId: string;
  readonly targets: readonly BuildReviewFindingHunkTarget[];
}

export interface BuildReviewProvenanceCandidatesInput {
  readonly caseRow: RemediationCaseRow;
  readonly caseSources: readonly BuildReviewProvenanceCaseSource[];
  readonly deltaHunks: readonly ReviewedHunk[];
  readonly predecessorArtifacts: readonly BuildReviewProvenanceArtifact[];
  readonly cases: readonly RemediationCaseRecord[];
}

function predecessorSourcePaths(
  artifacts: readonly BuildReviewProvenanceArtifact[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const pathsBySource = new Map<string, Set<string>>();
  const add = (sourceId: string, path: string): void => {
    const paths = pathsBySource.get(sourceId) ?? new Set<string>();
    paths.add(path);
    pathsBySource.set(sourceId, paths);
  };
  for (const artifact of artifacts) {
    const result = artifact.result;
    if (result.kind !== 'judged' || result.findings === undefined) continue;
    if (
      artifact.rubric === 'testQuality' ||
      artifact.rubric === 'security' ||
      artifact.rubric === 'implementationQuality'
    ) {
      for (const finding of result.findings) {
        const identity = canonicalizeBuildReviewFindingIdentity({
          ...(finding as Record<string, unknown>),
          rubric: artifact.rubric,
          contractVersion: result.contractVersion,
        });
        if (identity)
          add(
            buildReviewAdjudicationSourceId({ rubric: artifact.rubric, findingId: identity.id }),
            identity.canonicalPayload.anchor.locus.path,
          );
      }
      continue;
    }
    for (const finding of result.findings) {
      const source = finding as {
        readonly identity?: { readonly id?: unknown };
        readonly sourceRegions?: readonly { readonly path?: unknown }[];
      };
      if (typeof source.identity?.id !== 'string') continue;
      for (const region of source.sourceRegions ?? []) {
        if (typeof region.path === 'string')
          add(buildReviewAdjudicationSourceId({ rubric: artifact.rubric, findingId: source.identity.id }), region.path);
      }
    }
  }
  return pathsBySource;
}

/**
 * Finds applied repairs whose predecessor-lap source shares a path with a new
 * delta-hunk source. This deliberately joins only durable branch artifacts and
 * the case store; commit history (including Task trailers) is not provenance.
 */
export function buildReviewProvenanceCandidates(
  input: BuildReviewProvenanceCandidatesInput,
): readonly RemediationCaseRecord[] {
  if (input.caseRow.disposition !== 'act' || input.caseRow.existingCaseId !== undefined) return [];
  const sourceLinks = currentBuildReviewSourceLinks(input.cases);
  if (
    input.caseSources.some(({ sourceId }) => {
      const owner = sourceLinks.get(sourceId)?.record;
      return owner?.resolution === 'resolved' && owner.disposition === 'act';
    })
  )
    return [];

  const delta = new Set(input.deltaHunks.map(hunkKey));
  const deltaPaths = new Set(
    input.caseSources.flatMap(({ targets }) =>
      targets.flatMap((target) =>
        target.kind === 'hunks' ? target.hunks.filter((hunk) => delta.has(hunkKey(hunk))).map((hunk) => hunk.path) : [],
      ),
    ),
  );
  if (deltaPaths.size === 0) return [];

  const predecessor = predecessorSourcePaths(input.predecessorArtifacts);
  return input.cases.filter((record) => {
    if (record.disposition !== 'act' || record.effect.kind !== 'action' || record.effect.status !== 'applied')
      return false;
    return record.sources.some(({ sourceId }) =>
      [...(predecessor.get(sourceId) ?? [])].some((path) => deltaPaths.has(path)),
    );
  });
}
