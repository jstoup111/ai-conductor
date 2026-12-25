import { createHash } from 'node:crypto';

import type { BuildReviewRubricId } from '../types/config.js';
import { DEPRECATED_BUILD_REVIEW_RUBRIC_IDS } from './config.js';
import {
  BUILD_REVIEW_SEVERITIES,
  deriveBuildReviewScopeIncompleteFault,
  isBelowSeverityThreshold,
  parseBuildReviewLapId,
  parseBuildReviewRubricResult,
  type BuildReviewLapId,
  type BuildReviewInfrastructureFailure,
  type BuildReviewRubricResult,
  type BuildReviewScopeIncompleteFault,
  type BuildReviewSeverity,
} from './build-review-domain.js';
import { BUILD_REVIEW_RUBRIC_IDS, isRegisteredRubric } from './build-review-registry.js';
import { isRetiredBuildReviewRubric } from './build-review-dispositions.js';
import {
  matchesBuildReviewDisposition,
  matchesBuildReviewReducedCoverageDisposition,
  rehydrateBuildReviewAcceptedRiskFinding,
  type BuildReviewDispositionRecord,
  type BuildReviewFeatureIdentity,
  type BuildReviewReducedCoverageDispositionRecord,
} from './build-review-dispositions.js';
import { canonicalizeBuildReviewFindingIdentity } from './build-review-finding-identity.js';
import {
  parseBuildReviewCustomArtifactMember,
  type BuildReviewCustomArtifactMember,
  type BuildReviewReviewScope,
} from './build-review-artifacts.js';
import { mapBuildReviewFindingToHunks } from './build-review-finding-hunks.js';
import type { ChangedFileReference } from './build-review-projections.js';
import type { BuildReviewCustomFinding, BuildReviewFinding } from './build-review-domain.js';
import { parseReviewCoverage, type ReviewCoverage } from './review-coverage.js';

const AGGREGATE_VERSION = 'v1' as const;
const CUSTOM_AGGREGATE_VERSION = 'v2' as const;
const RUBRICS = BUILD_REVIEW_RUBRIC_IDS;
const RETIRED_REASON_PREFIX = new RegExp(`^\\[(${DEPRECATED_BUILD_REVIEW_RUBRIC_IDS.join('|')})\\]`);

type Coverage = 'judged' | 'skipped' | 'scope-empty' | 'infrastructure-failure' | 'scope-incomplete';
type RubricFlags = Record<BuildReviewRubricId, boolean>;
type LegacyFindings = Record<BuildReviewRubricId, string[]>;

/** A rejected retired-rubric envelope is infrastructure evidence, never a reviewer FAIL. */
export type BuildReviewVerdictEnvelopeValidation =
  | { readonly kind: 'valid'; readonly result: BuildReviewRubricResult }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'mechanical-fault'; readonly fault: BuildReviewInfrastructureFailure };

/**
 * A rubric that had already blocked its limit of review laps when this lap was
 * joined (adr-2026-10-19-build-review-finding-severity-advisory-threshold D8).
 */
export interface BuildReviewBlockingLapLimit {
  readonly rubric: string;
  readonly blockingLaps: number;
  readonly limit: number;
  /** Absent on a legacy stamp, which keeps its unconditional demotion semantics. */
  readonly postLimitMinSeverity?: BuildReviewSeverity;
}

/** A legacy stamp demotes every finding; a stamped floor demotes strictly below it. */
export function isBelowBuildReviewBlockingLapLimit(
  severity: BuildReviewSeverity | undefined,
  limit: BuildReviewBlockingLapLimit | undefined,
): boolean {
  return (
    limit !== undefined &&
    (limit.postLimitMinSeverity === undefined ||
      (severity !== undefined && isBelowSeverityThreshold(severity, limit.postLimitMinSeverity)))
  );
}

/** The sole raw join: four attributable outcomes plus legacy gate fields. */
export interface BuildReviewAggregate {
  readonly aggregateVersion: typeof AGGREGATE_VERSION | typeof CUSTOM_AGGREGATE_VERSION;
  readonly lapId: BuildReviewLapId;
  readonly snapshotDigest: string;
  /**
   * A stacked leaf child reviews security against the whole-feature snapshot
   * while its other rubrics judge the child snapshot; absent means security
   * shares `snapshotDigest`.
   */
  readonly securitySnapshotDigest?: string;
  readonly results: Readonly<Record<BuildReviewRubricId, BuildReviewRubricResult>>;
  /** Derived from persisted, validated judged scope resolutions. */
  readonly scopeIncomplete: readonly BuildReviewScopeIncompleteFault[];
  readonly coverage: Readonly<Record<BuildReviewRubricId, Coverage>>;
  readonly verdict: 'PASS' | 'FAIL';
  readonly rubric: Readonly<RubricFlags>;
  readonly findings: Readonly<LegacyFindings>;
  readonly reasons: readonly string[];
  /** Engine-stamped duplication findings permitted by a declared exact replication. */
  readonly declaredReplicationSuppressions?: readonly {
    readonly findingId: string;
    readonly sourcePath: string;
    readonly targetPath: string;
  }[];
  /** Engine-stamped current-lap reduced-coverage evidence, when an allowance was used. */
  readonly reducedCoverageEvidence?: string;
  /** Engine-stamped rubrics whose otherwise-unresolved findings are advisory on this lap. */
  readonly blockingLapLimits?: readonly BuildReviewBlockingLapLimit[];
  readonly codeStamp?: string | null;
  /** Self-describing evidence remains readable even after its policy is removed. */
  readonly customResults?: Readonly<Record<string, BuildReviewCustomArtifactMember>>;
  /** The current lap catalog, not historical evidence, selects active custom members. */
  readonly currentCustomRubrics?: readonly string[];
  /** Complete current-lap authority assembled from the successful rubric artifacts. */
  readonly reviewCoverage?: ReviewCoverage;
}

export interface BuildReviewAggregateInput {
  readonly lapId: BuildReviewLapId;
  readonly snapshotDigest: string;
  readonly securitySnapshotDigest?: string;
  /**
   * Construction compatibility: callers written before the default-off
   * security rubric may omit it. The join seals that omission as the explicit
   * disabled result; persisted aggregates remain exhaustive.
   */
  readonly results: Readonly<Partial<Record<BuildReviewRubricId, BuildReviewRubricResult>>> &
    Readonly<Pick<Record<BuildReviewRubricId, BuildReviewRubricResult>, 'testQuality'>>;
  readonly codeStamp?: string | null;
  readonly customResults?: Readonly<Record<string, BuildReviewCustomArtifactMember>>;
  readonly currentCustomRubrics?: readonly string[];
  readonly declaredReplicationSuppressions?: readonly {
    readonly findingId: string;
    readonly sourcePath: string;
    readonly targetPath: string;
  }[];
  readonly blockingLapLimits?: readonly BuildReviewBlockingLapLimit[];
  readonly reviewCoverage?: ReviewCoverage;
}

/** Raw and accepted-risk state remain independently inspectable after join. */
export interface BuildReviewEffectiveVerdict {
  readonly rawVerdict: 'PASS' | 'FAIL';
  readonly verdict: 'PASS' | 'FAIL';
  readonly acceptedFindingIds: readonly string[];
  readonly unresolvedFindingIds: readonly string[];
  readonly suppressedFindingIds: readonly string[];
  /** Findings observed outside this delta lap's review frontier. */
  readonly outOfDeltaFindingIds?: readonly string[];
  /** Findings below a declared severity threshold; visible but non-blocking. */
  readonly advisoryFindingIds?: readonly string[];
  /**
   * Current findings a finalized autonomous remediation case already settled
   * (`finalizedBuildReviewSourceIds`). Like accepted findings they no longer
   * block PASS; unlike them, no operator accepted any risk.
   */
  readonly settledFindingIds?: readonly string[];
  readonly skippedRubrics: readonly BuildReviewRubricId[];
  readonly infrastructureFailureRubrics: readonly BuildReviewRubricId[];
  /**
   * The subset of `infrastructureFailureRubrics` with no exact current operator
   * reduced-coverage decision. Callers routing the mechanical lane MUST use
   * this, not the undifferentiated list: a branch the operator has already
   * covered is not a reason to keep retrying, and treating it as one made a
   * content-complete PASS unreachable (adr-2026-08-29 D3.3).
   */
  readonly uncoveredInfrastructureFailureRubrics: readonly BuildReviewRubricId[];
  /**
   * The subset of `scopeIncompleteRubrics` with no exact current operator
   * reduced-coverage decision. This is the scope counterpart to uncovered
   * infrastructure and is the mechanical routing authority for that fault.
   * Present from the live reducer; optional for existing injected resolver fakes.
   */
  readonly uncoveredScopeIncompleteRubrics?: readonly BuildReviewRubricId[];
  /** Present from the live reducer; optional for existing injected resolver fakes. */
  readonly scopeIncompleteRubrics?: readonly BuildReviewRubricId[];
  /** Operator-reduced coverage releases retries but is not absence evidence. */
  readonly hasRecordedReducedCoverage?: boolean;
}

/** Ephemeral, engine-computed scope facts shared by all current-lap readers. */
export interface BuildReviewEffectiveScope {
  readonly reviewScope: Pick<BuildReviewReviewScope, 'mode' | 'deltaHunks'>;
  readonly changedFiles: readonly ChangedFileReference[];
}

function scopedHunkKey(hunk: { readonly path: string; readonly contentHash: string }): string {
  return `${hunk.path}\u0000${hunk.contentHash}`;
}

/** Delta bookkeeping is never accepted risk and critical findings remain live. */
export function isBuildReviewFindingOutOfDelta(
  finding: BuildReviewFinding | BuildReviewCustomFinding,
  scope: BuildReviewEffectiveScope | undefined,
): boolean {
  if (scope?.reviewScope.mode !== 'delta' || finding.severity === 'critical') return false;
  const delta = new Set(scope.reviewScope.deltaHunks.map(scopedHunkKey));
  if (finding.causeHunk && delta.has(scopedHunkKey(finding.causeHunk))) return false;
  const targets = mapBuildReviewFindingToHunks(finding, scope.changedFiles);
  return (
    targets.length > 0 &&
    targets.every((target) =>
      target.kind === 'hunks'
        ? target.hunks.every((hunk) => !delta.has(scopedHunkKey(hunk)))
        : !scope.reviewScope.deltaHunks.some((hunk) => hunk.path === target.path),
    )
  );
}

/** Raw, registry-neutral content preserved by the mechanical aggregate join. */
export interface BuildReviewRawSourceProjection {
  /** Built-in and custom rubric ids share the one adjudication source lane. */
  readonly rubric: string;
  readonly findingId: string;
  readonly contractVersion: string;
  readonly concernKind: string;
  readonly summary: string;
  readonly evidenceLocations: readonly string[];
  readonly confidence?: number;
  readonly severity?: BuildReviewSeverity;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function sorted(value: unknown): unknown {
  const source = record(value);
  if (Array.isArray(value)) return value.map(sorted);
  return source === undefined
    ? value
    : Object.fromEntries(
        Object.keys(source)
          .sort()
          .map((key) => [key, sorted(source[key])]),
      );
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sorted(value));
}

function sameJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function customSourceProjection(
  rubric: string,
  result: BuildReviewCustomArtifactMember['result'],
): readonly BuildReviewRawSourceProjection[] | undefined {
  if (result.kind !== 'judged') return [];
  const sources: BuildReviewRawSourceProjection[] = [];
  for (const value of result.findings) {
    const finding = record(value);
    const identity = record(finding?.identity);
    const payload = record(identity?.canonicalPayload);
    const evidenceLocations = finding?.evidenceLocations;
    const confidence = finding?.confidence;
    const severity = finding?.severity;
    if (
      !finding ||
      !identity ||
      !payload ||
      typeof finding.summary !== 'string' ||
      finding.summary.length === 0 ||
      !Array.isArray(evidenceLocations) ||
      evidenceLocations.length === 0 ||
      evidenceLocations.some((location) => typeof location !== 'string' || location.length === 0) ||
      (confidence !== undefined &&
        (typeof confidence !== 'number' || !Number.isInteger(confidence) || confidence < 0 || confidence > 100)) ||
      (severity !== undefined &&
        severity !== 'critical' &&
        severity !== 'major' &&
        severity !== 'minor' &&
        severity !== 'nit') ||
      typeof identity.id !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(identity.id) ||
      typeof identity.canonicalJson !== 'string' ||
      identity.canonicalJson !== canonicalJson(payload) ||
      identity.id !== `sha256:${createHash('sha256').update(identity.canonicalJson).digest('hex')}` ||
      payload.version !== 'v1' ||
      payload.rubric !== rubric ||
      payload.concernId !== finding.concernId ||
      typeof payload.concernId !== 'string' ||
      payload.concernId.length === 0 ||
      !sameJson(payload.declaration, result.declaration) ||
      !sameJson(payload.policy, result.policy) ||
      !sameJson(payload.candidate, result.candidate) ||
      !sameJson(payload.reviewedInput, result.reviewedInput) ||
      !Array.isArray(payload.sourceRegions) ||
      payload.sourceRegions.length === 0
    )
      return undefined;
    sources.push(
      Object.freeze({
        rubric,
        findingId: identity.id,
        contractVersion: result.contractVersion,
        concernKind: payload.concernId,
        summary: finding.summary,
        evidenceLocations: Object.freeze([...evidenceLocations] as string[]),
        ...(confidence === undefined ? {} : { confidence: confidence as number }),
        ...(severity === undefined ? {} : { severity: severity as BuildReviewSeverity }),
      }),
    );
  }
  return new Set(sources.map((source) => source.findingId)).size === sources.length
    ? Object.freeze(sources)
    : undefined;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isCustomRubric(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value) && value !== 'testQuality';
}

function parseCustomResults(
  value: unknown,
  current: unknown,
):
  | { readonly results: Readonly<Record<string, BuildReviewCustomArtifactMember>>; readonly current: readonly string[] }
  | undefined {
  const source = record(value);
  if (
    !source ||
    !Array.isArray(current) ||
    current.some((rubric) => !isCustomRubric(rubric)) ||
    new Set(current).size !== current.length
  )
    return undefined;
  const parsed = Object.entries(source).map(([rubric, member]) => {
    const parsedMember = parseBuildReviewCustomArtifactMember(member);
    return isCustomRubric(rubric) && parsedMember && parsedMember.result.rubric === rubric
      ? ([rubric, parsedMember] as const)
      : undefined;
  });
  if (parsed.some((entry) => !entry) || current.some((rubric) => !(rubric in source))) return undefined;
  return {
    results: Object.freeze(
      Object.fromEntries(parsed as readonly (readonly [string, BuildReviewCustomArtifactMember])[]),
    ),
    current: Object.freeze([...current] as string[]),
  };
}

function strictResult(value: unknown): BuildReviewRubricResult | undefined {
  const candidate = record(value);
  if (!candidate) return undefined;
  const keys =
    candidate.kind === 'judged'
      ? [
          'kind',
          'rubric',
          'lapId',
          'snapshotDigest',
          'contractVersion',
          'findings',
          ...(candidate.scopeResolutions === undefined ? [] : ['scopeResolutions']),
          ...(candidate.relocationAudit === undefined ? [] : ['relocationAudit']),
          ...(candidate.counterfactualSensitivity === undefined ? [] : ['counterfactualSensitivity']),
          'verdict',
        ]
      : candidate.kind === 'skipped'
        ? ['kind', 'rubric', 'reason']
        : candidate.kind === 'scope-empty'
          ? ['kind', 'rubric']
          : candidate.kind === 'infrastructure-failure'
            ? [
                'kind',
                'rubric',
                'reason',
                'detail',
                ...(candidate.providerSetupExhaustion === undefined ? [] : ['providerSetupExhaustion']),
                ...(candidate.rejection === undefined ? [] : ['rejection']),
              ]
            : [];
  return exactKeys(candidate, keys) ? parseBuildReviewRubricResult(candidate) : undefined;
}

/**
 * Keep registry membership at the verdict boundary: a retired rubric cannot
 * turn its provider judgement into a semantic feature failure.
 */
export function validateBuildReviewVerdictEnvelope(value: unknown): BuildReviewVerdictEnvelopeValidation {
  const result = strictResult(value);
  if (!result) {
    const candidate = record(value);
    if (candidate?.kind === 'judged' && isNonEmptyString(candidate.rubric) && !isRegisteredRubric(candidate.rubric)) {
      return {
        kind: 'mechanical-fault',
        fault: {
          kind: 'infrastructure-failure',
          // The current aggregate has one registered slot. Preserve the rejected
          // id in detail while routing its bad envelope through that slot's
          // established mechanical-fault lane.
          rubric: 'testQuality',
          reason: 'malformed-artifact',
          detail: `unregistered build-review rubric: ${candidate.rubric}`,
        },
      };
    }
    return { kind: 'invalid' };
  }
  if (result.kind !== 'judged' || isRegisteredRubric(result.rubric)) return { kind: 'valid', result };
  return {
    kind: 'mechanical-fault',
    fault: {
      kind: 'infrastructure-failure',
      rubric: result.rubric,
      reason: 'malformed-artifact',
      detail: `unregistered build-review rubric: ${result.rubric}`,
    },
  };
}

function parseResults(
  value: unknown,
  lapId: BuildReviewLapId,
  snapshotDigest: string,
  securitySnapshotDigest: string = snapshotDigest,
): Readonly<Record<BuildReviewRubricId, BuildReviewRubricResult>> | undefined {
  const source = record(value);
  if (!source || !exactKeys(source, RUBRICS)) return undefined;
  const results = {} as Record<BuildReviewRubricId, BuildReviewRubricResult>;
  for (const rubric of RUBRICS) {
    const envelope = validateBuildReviewVerdictEnvelope(source[rubric]);
    if (envelope.kind === 'invalid') return undefined;
    const result = envelope.kind === 'mechanical-fault' ? envelope.fault : envelope.result;
    if (envelope.kind === 'valid' && result.rubric !== rubric) return undefined;
    const expectedDigest = rubric === 'security' ? securitySnapshotDigest : snapshotDigest;
    if (result.kind === 'judged' && (result.lapId !== lapId || result.snapshotDigest !== expectedDigest))
      return undefined;
    results[rubric] = result;
  }
  return results;
}

function scopeFaultFor(result: BuildReviewRubricResult): BuildReviewScopeIncompleteFault | undefined {
  return result.kind === 'judged' ? deriveBuildReviewScopeIncompleteFault(result) : undefined;
}

function coverageFor(result: BuildReviewRubricResult): Coverage {
  return result.kind === 'judged' ? (scopeFaultFor(result) ? 'scope-incomplete' : 'judged') : result.kind;
}

function legacyFindingDetails(result: BuildReviewRubricResult): string[] {
  switch (result.kind) {
    case 'judged':
      return result.findings.map((finding) => finding.concernKind);
    case 'skipped':
      return [`skipped: ${result.reason}`];
    case 'scope-empty':
      return ['scope empty'];
    case 'infrastructure-failure':
      return [`infrastructure failure: ${result.detail}`];
  }
}

function legacyFailure(result: BuildReviewRubricResult): boolean {
  return (
    result.kind === 'infrastructure-failure' ||
    (result.kind === 'judged' && (result.findings.length > 0 || scopeFaultFor(result) !== undefined))
  );
}

function aggregateVerdict(
  results: Readonly<Record<BuildReviewRubricId, BuildReviewRubricResult>>,
  custom?: {
    readonly results: Readonly<Record<string, BuildReviewCustomArtifactMember>>;
    readonly current: readonly string[];
  },
): 'PASS' | 'FAIL' {
  const currentCustom = custom?.current.map((rubric) => custom.results[rubric]!) ?? [];
  const completedCount =
    RUBRICS.filter((name) => results[name].kind === 'judged' || results[name].kind === 'scope-empty').length +
    currentCustom.filter((member) => member.result.kind === 'judged' || member.result.kind === 'scope-empty').length;
  return completedCount > 0 &&
    !RUBRICS.some((name) => legacyFailure(results[name])) &&
    !currentCustom.some(
      (member) =>
        (member.result.kind !== 'judged' && member.result.kind !== 'scope-empty') ||
        (member.result.kind === 'judged' && member.result.verdict === 'FAIL'),
    )
    ? 'PASS'
    : 'FAIL';
}

function normalizeBuildReviewAggregateResults(
  results: BuildReviewAggregateInput['results'],
): Readonly<Record<BuildReviewRubricId, BuildReviewRubricResult>> {
  return Object.freeze({
    testQuality: results.testQuality,
    security: results.security ?? { kind: 'skipped', rubric: 'security', reason: 'disabled' },
    implementationQuality: results.implementationQuality ?? {
      kind: 'skipped',
      rubric: 'implementationQuality',
      reason: 'disabled',
    },
  });
}

/** Derives an immutable, backward-compatible aggregate from every raw branch. */
export function joinBuildReviewRubricOutcomes(input: BuildReviewAggregateInput): BuildReviewAggregate {
  const results = normalizeBuildReviewAggregateResults(input.results);
  const coverage = {} as Record<BuildReviewRubricId, Coverage>;
  const rubric = {} as RubricFlags;
  const findings = {} as LegacyFindings;
  const reasons: string[] = [];
  const scopeIncomplete: BuildReviewScopeIncompleteFault[] = [];
  for (const name of RUBRICS) {
    const result = results[name];
    const scopeFault = scopeFaultFor(result);
    coverage[name] = coverageFor(result);
    rubric[name] = legacyFailure(result);
    findings[name] = legacyFindingDetails(result);
    // The default-on rubric's disabled compatibility placeholder is coverage,
    // not a reader-facing reason. This preserves old aggregate rendering while
    // still retaining the exhaustive result in the typed map.
    if (!(name === 'implementationQuality' && results[name].kind === 'skipped')) {
      reasons.push(
        ...findings[name].map((detail) => (detail.startsWith('[relocation-audit]') ? detail : `[${name}] ${detail}`)),
      );
    }
    if (scopeFault) {
      scopeIncomplete.push(scopeFault);
      reasons.push(`[${name}] scope incomplete: ${scopeFault.detail}`);
    }
  }
  const hasCustom = input.customResults !== undefined || input.currentCustomRubrics !== undefined;
  const custom = hasCustom
    ? parseCustomResults(input.customResults ?? {}, input.currentCustomRubrics ?? [])
    : undefined;
  if (hasCustom && !custom) throw new Error('build-review aggregate requires valid self-describing custom evidence');
  const aggregate: BuildReviewAggregate = {
    aggregateVersion: hasCustom ? CUSTOM_AGGREGATE_VERSION : AGGREGATE_VERSION,
    lapId: input.lapId,
    snapshotDigest: input.snapshotDigest,
    ...(input.securitySnapshotDigest === undefined || input.securitySnapshotDigest === input.snapshotDigest
      ? {}
      : { securitySnapshotDigest: input.securitySnapshotDigest }),
    results,
    scopeIncomplete: Object.freeze(scopeIncomplete),
    coverage,
    verdict: aggregateVerdict(results, custom),
    rubric,
    findings,
    reasons,
    ...(input.codeStamp !== undefined ? { codeStamp: input.codeStamp } : {}),
    ...(input.declaredReplicationSuppressions === undefined
      ? {}
      : { declaredReplicationSuppressions: Object.freeze([...input.declaredReplicationSuppressions]) }),
    ...(input.blockingLapLimits === undefined || input.blockingLapLimits.length === 0
      ? {}
      : { blockingLapLimits: Object.freeze([...input.blockingLapLimits]) }),
    ...(input.reviewCoverage === undefined ? {} : { reviewCoverage: input.reviewCoverage }),
    ...(custom === undefined ? {} : { customResults: custom.results, currentCustomRubrics: custom.current }),
  };
  const validated = parseBuildReviewAggregate(aggregate);
  if (!validated) throw new Error('build-review aggregate requires four current, valid rubric results');
  return validated;
}

/** Strict parser for the aggregate boundary; legacy top-level fields are cross-checked, never trusted. */
export function parseBuildReviewAggregate(value: unknown): BuildReviewAggregate | undefined {
  const raw = record(value);
  // In-flight v1 aggregates may still carry the retired branch.  It was
  // informational only, so read it tolerantly while projecting the closed
  // four-rubric contract to every current consumer.
  //
  // Tolerance covers ALL state derived from the retired member, not just its
  // maps: an aggregate whose stored top-level verdict was FAIL solely because
  // Wiring failed or skipped must re-derive its verdict from the surviving
  // four rubrics rather than be rejected as inconsistent. The relaxation is
  // scoped to aggregates that verifiably carried the retired member — a
  // four-rubric aggregate with a mismatched verdict is still corruption.
  const carriedRetiredRubric =
    !!raw &&
    (['results', 'coverage', 'rubric', 'findings'] as const).some((key) => {
      const memberMap = record(raw[key]);
      return !!memberMap && Object.keys(memberMap).some(isRetiredBuildReviewRubric);
    });
  const source =
    raw &&
    Object.fromEntries(
      Object.entries(raw).map(([key, entry]) => {
        const memberMap =
          key === 'results' || key === 'coverage' || key === 'rubric' || key === 'findings' ? record(entry) : undefined;
        // A retired Wiring member also contributed legacy reason strings.  Drop
        // those alongside its derived maps before validating the four-rubric view.
        return [
          key,
          carriedRetiredRubric && key === 'reasons' && Array.isArray(entry)
            ? entry.filter((reason) => typeof reason !== 'string' || !RETIRED_REASON_PREFIX.test(reason))
            : carriedRetiredRubric && memberMap
              ? Object.fromEntries(Object.entries(memberMap).filter(([member]) => !isRetiredBuildReviewRubric(member)))
              : entry,
        ];
      }),
    );
  const isV1 = source?.aggregateVersion === AGGREGATE_VERSION;
  const isV2 = source?.aggregateVersion === CUSTOM_AGGREGATE_VERSION;
  if (
    !source ||
    !exactKeys(source, [
      'aggregateVersion',
      'lapId',
      'snapshotDigest',
      'results',
      'scopeIncomplete',
      'coverage',
      'verdict',
      'rubric',
      'findings',
      'reasons',
      ...(source.securitySnapshotDigest === undefined ? [] : ['securitySnapshotDigest']),
      ...(source.reducedCoverageEvidence === undefined ? [] : ['reducedCoverageEvidence']),
      ...(source.codeStamp === undefined ? [] : ['codeStamp']),
      ...(source.declaredReplicationSuppressions === undefined ? [] : ['declaredReplicationSuppressions']),
      ...(source.blockingLapLimits === undefined ? [] : ['blockingLapLimits']),
      ...(source.reviewCoverage === undefined ? [] : ['reviewCoverage']),
      ...(isV2 ? ['customResults', 'currentCustomRubrics'] : []),
    ]) ||
    (!isV1 && !isV2) ||
    !isNonEmptyString(source.snapshotDigest) ||
    (source.securitySnapshotDigest !== undefined && !isNonEmptyString(source.securitySnapshotDigest)) ||
    (source.reducedCoverageEvidence !== undefined && !isNonEmptyString(source.reducedCoverageEvidence)) ||
    (source.codeStamp !== undefined && source.codeStamp !== null && !isNonEmptyString(source.codeStamp)) ||
    (source.declaredReplicationSuppressions !== undefined &&
      (!Array.isArray(source.declaredReplicationSuppressions) ||
        source.declaredReplicationSuppressions.some((entry) => {
          const item = record(entry);
          return (
            !item ||
            !exactKeys(item, ['findingId', 'sourcePath', 'targetPath']) ||
            !isNonEmptyString(item.findingId) ||
            !isNonEmptyString(item.sourcePath) ||
            !isNonEmptyString(item.targetPath)
          );
        }))) ||
    (source.blockingLapLimits !== undefined && !isBlockingLapLimits(source.blockingLapLimits))
  )
    return undefined;
  const reviewCoverage = source.reviewCoverage === undefined ? undefined : parseReviewCoverage(source.reviewCoverage);
  // Coverage is replay authority, never a decorative record on a failing or
  // incomplete aggregate.  Legacy aggregates remain readable without it.
  if (
    (reviewCoverage !== undefined && reviewCoverage.kind !== 'available') ||
    (reviewCoverage?.kind === 'available' &&
      (reviewCoverage.coverage.gate !== 'build_review' || source.verdict !== 'PASS'))
  )
    return undefined;
  const lapId = parseBuildReviewLapId(source.lapId);
  if (!lapId) return undefined;
  const securitySnapshotDigest = source.securitySnapshotDigest as string | undefined;
  const results = parseResults(source.results, lapId, source.snapshotDigest, securitySnapshotDigest);
  const custom = isV2 ? parseCustomResults(source.customResults, source.currentCustomRubrics) : undefined;
  const coverage = record(source.coverage);
  const rubric = record(source.rubric);
  const findings = record(source.findings);
  if (
    !results ||
    (isV2 && !custom) ||
    !coverage ||
    !rubric ||
    !findings ||
    !Array.isArray(source.scopeIncomplete) ||
    !Array.isArray(source.reasons) ||
    source.reasons.some((reason) => typeof reason !== 'string') ||
    !exactKeys(coverage, RUBRICS) ||
    !exactKeys(rubric, RUBRICS) ||
    !exactKeys(findings, RUBRICS)
  )
    return undefined;
  const expectedCoverage = {} as Record<BuildReviewRubricId, Coverage>;
  const expectedRubric = {} as RubricFlags;
  const expectedFindings = {} as LegacyFindings;
  const expectedReasons: string[] = [];
  const expectedScopeIncomplete: BuildReviewScopeIncompleteFault[] = [];
  for (const name of RUBRICS) {
    if (
      (coverage[name] !== 'judged' &&
        coverage[name] !== 'skipped' &&
        coverage[name] !== 'scope-empty' &&
        coverage[name] !== 'infrastructure-failure' &&
        coverage[name] !== 'scope-incomplete') ||
      typeof rubric[name] !== 'boolean' ||
      !Array.isArray(findings[name]) ||
      findings[name].some((finding) => typeof finding !== 'string')
    )
      return undefined;
    expectedCoverage[name] = coverageFor(results[name]);
    expectedRubric[name] = legacyFailure(results[name]);
    expectedFindings[name] = legacyFindingDetails(results[name]);
    if (!(name === 'implementationQuality' && results[name].kind === 'skipped')) {
      expectedReasons.push(
        ...expectedFindings[name].map((detail) =>
          detail.startsWith('[relocation-audit]') ? detail : `[${name}] ${detail}`,
        ),
      );
    }
    const scopeFault = scopeFaultFor(results[name]);
    if (scopeFault) {
      expectedScopeIncomplete.push(scopeFault);
      expectedReasons.push(`[${name}] scope incomplete: ${scopeFault.detail}`);
    }
  }
  const verdict = aggregateVerdict(results, custom);
  const verdictTolerated = carriedRetiredRubric && (source.verdict === 'PASS' || source.verdict === 'FAIL');
  if (
    (source.verdict !== verdict && !verdictTolerated) ||
    JSON.stringify(coverage) !== JSON.stringify(expectedCoverage) ||
    JSON.stringify(rubric) !== JSON.stringify(expectedRubric) ||
    JSON.stringify(findings) !== JSON.stringify(expectedFindings) ||
    JSON.stringify(source.scopeIncomplete) !== JSON.stringify(expectedScopeIncomplete) ||
    JSON.stringify(source.reasons) !== JSON.stringify(expectedReasons)
  )
    return undefined;
  return {
    aggregateVersion: isV2 ? CUSTOM_AGGREGATE_VERSION : AGGREGATE_VERSION,
    lapId,
    snapshotDigest: source.snapshotDigest,
    ...(securitySnapshotDigest === undefined ? {} : { securitySnapshotDigest }),
    results,
    scopeIncomplete: Object.freeze(expectedScopeIncomplete),
    coverage: expectedCoverage,
    verdict,
    rubric: expectedRubric,
    findings: expectedFindings,
    reasons: expectedReasons,
    ...(source.reducedCoverageEvidence !== undefined
      ? { reducedCoverageEvidence: source.reducedCoverageEvidence as string }
      : {}),
    ...(source.codeStamp !== undefined ? { codeStamp: source.codeStamp as string | null } : {}),
    ...(source.declaredReplicationSuppressions === undefined
      ? {}
      : {
          declaredReplicationSuppressions: Object.freeze(
            source.declaredReplicationSuppressions as {
              readonly findingId: string;
              readonly sourcePath: string;
              readonly targetPath: string;
            }[],
          ),
        }),
    ...(source.blockingLapLimits === undefined
      ? {}
      : { blockingLapLimits: Object.freeze(source.blockingLapLimits as BuildReviewBlockingLapLimit[]) }),
    ...(reviewCoverage?.kind === 'available' ? { reviewCoverage: reviewCoverage.coverage } : {}),
    ...(custom === undefined ? {} : { customResults: custom.results, currentCustomRubrics: custom.current }),
  };
}

/** A limited rubric has a positive limit and has already used all of it. */
function isBlockingLapLimits(value: unknown): value is BuildReviewBlockingLapLimit[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => {
      const item = record(entry);
      return (
        !!item &&
        exactKeys(item, [
          'rubric',
          'blockingLaps',
          'limit',
          ...(item.postLimitMinSeverity === undefined ? [] : ['postLimitMinSeverity']),
        ]) &&
        isNonEmptyString(item.rubric) &&
        Number.isInteger(item.limit) &&
        (item.limit as number) > 0 &&
        Number.isInteger(item.blockingLaps) &&
        (item.blockingLaps as number) >= (item.limit as number) &&
        (item.postLimitMinSeverity === undefined ||
          (typeof item.postLimitMinSeverity === 'string' &&
            BUILD_REVIEW_SEVERITIES.includes(item.postLimitMinSeverity as BuildReviewSeverity)))
      );
    })
  );
}

/**
 * Projects every raw adjudicable content finding without changing the stored
 * aggregate shape. Coverage failures are intentionally excluded: they are not
 * semantic sources for the post-join remediate judgement.
 */
export function projectBuildReviewAggregateSources(
  value: unknown,
): readonly BuildReviewRawSourceProjection[] | undefined {
  const aggregate = parseBuildReviewAggregate(value);
  if (!aggregate) return undefined;
  const sources: BuildReviewRawSourceProjection[] = [];
  for (const rubric of RUBRICS) {
    const result = aggregate.results[rubric];
    if (result.kind !== 'judged') continue;
    for (const finding of result.findings) {
      const identity = canonicalizeBuildReviewFindingIdentity({
        rubric,
        contractVersion: result.contractVersion,
        concernKind: finding.concernKind,
        anchor: finding.anchor,
      });
      if (!identity) return undefined;
      sources.push(
        Object.freeze({
          rubric,
          findingId: identity.id,
          contractVersion: result.contractVersion,
          concernKind: finding.concernKind,
          summary: finding.summary,
          evidenceLocations: Object.freeze([...finding.evidenceLocations]),
          ...(finding.confidence === undefined ? {} : { confidence: finding.confidence }),
          ...(finding.severity === undefined ? {} : { severity: finding.severity }),
        }),
      );
    }
  }
  for (const rubric of aggregate.currentCustomRubrics ?? []) {
    const result = aggregate.customResults?.[rubric]?.result;
    if (!result) return undefined;
    const custom = customSourceProjection(rubric, result);
    if (!custom) return undefined;
    sources.push(...custom);
  }
  return Object.freeze(sources);
}

/**
 * Applies only already-verified canonical finding IDs after strict raw join.
 * Legacy objects cannot enter this reducer, and skips/infrastructure failures
 * remain blocking even when every content finding has an accepted ID.
 */
export function deriveEffectiveBuildReviewVerdict(
  value: unknown,
  acceptedFindingIds: ReadonlySet<string> = new Set(),
  reducedCoverage: readonly BuildReviewReducedCoverageDispositionRecord[] = [],
  minConfidence: Partial<Record<BuildReviewRubricId, number>> = {},
  settledSourceIds: ReadonlySet<string> = new Set(),
  minSeverity: Partial<Record<BuildReviewRubricId, BuildReviewSeverity>> = {},
  scopes: Partial<Record<BuildReviewRubricId, BuildReviewEffectiveScope>> = {},
): BuildReviewEffectiveVerdict | undefined {
  const aggregate = parseBuildReviewAggregate(value);
  if (!aggregate) return undefined;
  const accepted: string[] = [];
  const settled: string[] = [];
  const unresolved: string[] = [];
  const suppressed: string[] = [];
  const advisory: string[] = [];
  const outOfDelta: string[] = [];
  const declaredReplicationIds = new Set(
    aggregate.declaredReplicationSuppressions?.map((entry) => entry.findingId) ?? [],
  );
  const lapLimitsByRubric = new Map(aggregate.blockingLapLimits?.map((entry) => [entry.rubric, entry]) ?? []);
  const skipped: BuildReviewRubricId[] = [];
  const infrastructure: BuildReviewRubricId[] = [];
  const uncoveredInfrastructure: BuildReviewRubricId[] = [];
  const scopeIncomplete: BuildReviewRubricId[] = [];
  const uncoveredScopeIncomplete: BuildReviewRubricId[] = [];
  let completedCount = 0;
  for (const rubric of RUBRICS) {
    const result = aggregate.results[rubric];
    if (result.kind === 'skipped') {
      skipped.push(rubric);
      continue;
    }
    if (result.kind === 'scope-empty') {
      completedCount += 1;
      continue;
    }
    if (result.kind === 'infrastructure-failure') {
      infrastructure.push(rubric);
      if (
        !reducedCoverage.some((decision) =>
          matchesBuildReviewReducedCoverageDisposition(decision.feature, { rubric, reason: result.reason }, [decision]),
        )
      )
        uncoveredInfrastructure.push(rubric);
      continue;
    }
    completedCount += 1;
    const scopeFault = scopeFaultFor(result);
    if (scopeFault) {
      scopeIncomplete.push(rubric);
      if (
        !reducedCoverage.some((decision) =>
          matchesBuildReviewReducedCoverageDisposition(decision.feature, { rubric, reason: scopeFault.reason }, [
            decision,
          ]),
        )
      )
        uncoveredScopeIncomplete.push(rubric);
    }
    for (const finding of result.findings) {
      const identity = canonicalizeBuildReviewFindingIdentity({
        rubric,
        contractVersion: result.contractVersion,
        concernKind: finding.concernKind,
        anchor: finding.anchor,
      });
      if (!identity) return undefined;
      if (acceptedFindingIds.has(identity.id)) accepted.push(identity.id);
      else if (settledSourceIds.has(`${rubric}:${identity.id}`)) settled.push(identity.id);
      else if (isBuildReviewFindingOutOfDelta(finding, scopes[rubric])) outOfDelta.push(identity.id);
      else if (declaredReplicationIds.has(identity.id)) suppressed.push(identity.id);
      else if (finding.confidence !== undefined && finding.confidence < (minConfidence[rubric] ?? 0))
        suppressed.push(identity.id);
      else if (
        finding.severity !== undefined &&
        minSeverity[rubric] !== undefined &&
        isBelowSeverityThreshold(finding.severity, minSeverity[rubric]!)
      )
        advisory.push(identity.id);
      else if (isBelowBuildReviewBlockingLapLimit(finding.severity, lapLimitsByRubric.get(rubric)))
        advisory.push(identity.id);
      else unresolved.push(identity.id);
    }
  }
  return Object.freeze({
    rawVerdict: aggregate.verdict,
    verdict:
      completedCount > 0 &&
      unresolved.length === 0 &&
      uncoveredInfrastructure.length === 0 &&
      uncoveredScopeIncomplete.length === 0
        ? 'PASS'
        : 'FAIL',
    acceptedFindingIds: Object.freeze(accepted),
    unresolvedFindingIds: Object.freeze(unresolved),
    suppressedFindingIds: Object.freeze(suppressed),
    ...(advisory.length === 0 ? {} : { advisoryFindingIds: Object.freeze(advisory) }),
    ...(outOfDelta.length === 0 ? {} : { outOfDeltaFindingIds: Object.freeze(outOfDelta) }),
    ...(settled.length === 0 ? {} : { settledFindingIds: Object.freeze(settled) }),
    skippedRubrics: Object.freeze(skipped),
    infrastructureFailureRubrics: Object.freeze(infrastructure),
    uncoveredInfrastructureFailureRubrics: Object.freeze(uncoveredInfrastructure),
    uncoveredScopeIncompleteRubrics: Object.freeze(uncoveredScopeIncomplete),
    ...(scopeIncomplete.length > 0 ? { scopeIncompleteRubrics: Object.freeze(scopeIncomplete) } : {}),
    ...(reducedCoverage.length === 0 ? {} : { hasRecordedReducedCoverage: true }),
  });
}

/**
 * Resolves accepted risk only after strict raw join. Dispositions match the
 * complete canonical payload within their feature; human-facing wording and
 * evidence locations never participate in this comparison.
 */
export function deriveEffectiveBuildReviewVerdictWithDispositions(
  value: unknown,
  feature: BuildReviewFeatureIdentity,
  dispositions: readonly BuildReviewDispositionRecord[],
  reducedCoverage: readonly BuildReviewReducedCoverageDispositionRecord[] = [],
  minConfidence: Partial<Record<BuildReviewRubricId, number>> = {},
  settledSourceIds: ReadonlySet<string> = new Set(),
  minSeverity: Partial<Record<BuildReviewRubricId, BuildReviewSeverity>> = {},
  scopes: Partial<Record<BuildReviewRubricId, BuildReviewEffectiveScope>> = {},
): BuildReviewEffectiveVerdict | undefined {
  const aggregate = parseBuildReviewAggregate(value);
  if (!aggregate) return undefined;
  const acceptedIds = new Set<string>();
  for (const rubric of RUBRICS) {
    const result = aggregate.results[rubric];
    if (result.kind !== 'judged') continue;
    for (const finding of result.findings) {
      const identity = canonicalizeBuildReviewFindingIdentity({
        rubric,
        contractVersion: result.contractVersion,
        concernKind: finding.concernKind,
        anchor: finding.anchor,
      });
      if (!identity) return undefined;
      if (matchesBuildReviewDisposition(feature, identity, dispositions)) acceptedIds.add(identity.id);
    }
  }
  // Dynamic members are not part of the closed built-in registry, but their
  // engine-stamped identities use the same disposition authority.
  for (const rubric of aggregate.currentCustomRubrics ?? []) {
    const member = aggregate.customResults?.[rubric];
    if (!member || member.result.kind !== 'judged') continue;
    for (const finding of member.result.findings) {
      const payload =
        typeof finding === 'object' && finding !== null && 'identity' in finding
          ? (finding as { identity?: { canonicalPayload?: unknown } }).identity?.canonicalPayload
          : undefined;
      const identity = rehydrateBuildReviewAcceptedRiskFinding(payload);
      if (!identity) return undefined;
      if (matchesBuildReviewDisposition(feature, identity, dispositions)) acceptedIds.add(identity.id);
    }
  }
  return deriveEffectiveBuildReviewVerdict(
    aggregate,
    acceptedIds,
    reducedCoverage.filter(
      (decision) =>
        decision.kind === 'reduced-coverage' &&
        matchesBuildReviewReducedCoverageDisposition(feature, decision.identity, [decision]),
    ),
    minConfidence,
    settledSourceIds,
    minSeverity,
    scopes,
  );
}
