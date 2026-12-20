import { join } from 'node:path';

import type { BuildReviewRubricId } from '../types/config.js';
import {
  parseBuildReviewCanonicalPathReference,
  parseBuildReviewLapId,
  parseBuildReviewRubricResult,
  type BuildReviewInfrastructureFailureReason,
  type BuildReviewLapId,
  type BuildReviewRubricResult,
} from './build-review-domain.js';
import { isRegisteredRubric } from './build-review-registry.js';
import { MAX_POLICY_BUNDLE_BYTES } from './build-review-policy-bundle.js';
import { pipelinePathFor, type ChildId } from './child-context.js';
import {
  captureReviewCoverage,
  parseReviewCoverage,
  type ReviewCoverage,
  type ReviewCoverageAuthority,
  type ReviewCoverageInventory,
} from './review-coverage.js';

const ARTIFACT_VERSION = 2 as const;
const ARTIFACT_DIRECTORY = '.pipeline/build-review';
/** Where each candidate's captured policy bundle is copied before judgment. */
export const BUILD_REVIEW_POLICY_MATERIAL_DIRECTORY = `${ARTIFACT_DIRECTORY}/policy-material`;

type BuildReviewArtifactVersion = 1 | typeof ARTIFACT_VERSION;
export type BuildReviewArtifactRubric = BuildReviewRubricId | string;

export interface ReviewedHunk {
  readonly path: string;
  readonly contentHash: string;
}

/**
 * A rebase operation's bounded proof that an earlier reviewed hunk denotes
 * one current hunk.  The engine supplies the context fingerprint: a reviewer
 * can never grant this transport merely by repeating a hunk hash.
 */
export interface BuildReviewReplayCarriedHunk {
  readonly rubric: string;
  readonly predecessorLapId: BuildReviewLapId;
  readonly prior: ReviewedHunk;
  readonly current: ReviewedHunk;
  readonly contextHash: string;
}

export type BuildReviewReviewScopeReason =
  'first-lap' | 'merge-base-changed' | 'version-changed' | 'record-unreadable' | 'open-source-unmapped' | 'delta';

/** Durable branch-local authority for deciding a rubric's next review scope. */
export interface BuildReviewReviewScope {
  readonly mode: 'full' | 'delta';
  readonly reason: BuildReviewReviewScopeReason;
  readonly sequence: number;
  readonly unreadableLapIds: readonly BuildReviewLapId[];
  readonly mergeBase: string;
  readonly headSha: string;
  readonly policyIdentity: string;
  readonly predecessorLapId?: BuildReviewLapId;
  /** Units carried by replay authority, distinct from hunks judged in this lap. */
  readonly carriedHunks?: readonly ReviewedHunk[];
  /**
   * The lap which actually judged each carried hunk.  `predecessorLapId`
   * identifies the immediately preceding scope record; it is not sufficient
   * provenance when a later delta lap judged only another hunk.
   */
  readonly carriedHunkOrigins?: readonly { readonly hunk: ReviewedHunk; readonly judgingLapId: BuildReviewLapId }[];
  /** Frozen dependency content identity for each judged hunk. */
  readonly dependencyFingerprints?: readonly {
    readonly path: string;
    readonly contentHash: string;
    readonly fingerprint: string;
  }[];
  readonly reviewedHunks: readonly ReviewedHunk[];
  readonly deltaHunks: readonly ReviewedHunk[];
  readonly outOfDeltaSourceIds: readonly string[];
}

export type BuildReviewArtifactReviewScope = BuildReviewReviewScope | { readonly kind: 'unreadable' };

/**
 * Durable, self-describing provenance for a custom policy judgement.  It is
 * intentionally separate from the current catalog: historical evidence must
 * not need today's configuration in order to remain attributable.
 */
export interface BuildReviewCustomDeclaration {
  readonly version: 'v1';
  readonly rubricId: string;
  readonly semanticSkill: string;
  readonly question: string;
  readonly source?: 'project' | 'global' | 'plugin';
  readonly resources: readonly string[];
}

export interface BuildReviewCustomEvidenceDescriptor {
  readonly version: 'v1';
  readonly semanticSkill: string;
  readonly declaration: BuildReviewCustomDeclaration;
  readonly installation: {
    readonly source: 'project' | 'global' | 'plugin';
    readonly plugin?: { readonly id: string; readonly version?: string };
  };
  readonly effectivePolicy: { readonly version: 'v1'; readonly bundleDigest: string };
  /**
   * Optional short adjudication criteria; absent means `declaration.resources`.
   * Never package file bodies. Evidence persisted before this rule may carry
   * bodies here, so the reader still accepts the field at the bundle bound.
   */
  readonly criteria?: readonly string[];
  readonly reviewedInput: { readonly version: 'v1'; readonly contentDigest: string };
  readonly producer: { readonly provider: string; readonly model: string; readonly effort: string };
}

export type BuildReviewCustomInfrastructureFailureReason =
  BuildReviewInfrastructureFailureReason | 'policy-load-failed';

const CUSTOM_INFRASTRUCTURE_FAILURE_REASONS = new Set<BuildReviewCustomInfrastructureFailureReason>([
  'policy-load-failed',
  'provider-error',
  'retry-exhausted',
  'missing-artifact',
  'malformed-artifact',
  'stale-artifact',
  'identity-mismatch',
  'preflight-failed',
  'artifact-read-failed',
  'artifact-write-failed',
  'scope-incomplete',
  'projection-oversized',
  'invalid-structured-result',
  'native-schema-unsupported',
  'review-input-mutated',
  'read-only-review-unavailable',
]);

export function isBuildReviewCustomInfrastructureFailureReason(
  value: unknown,
): value is BuildReviewCustomInfrastructureFailureReason {
  return (
    typeof value === 'string' &&
    CUSTOM_INFRASTRUCTURE_FAILURE_REASONS.has(value as BuildReviewCustomInfrastructureFailureReason)
  );
}

export type BuildReviewCustomArtifactResult =
  | {
      readonly kind: 'judged';
      readonly contractVersion: 'custom-v1';
      readonly rubric: string;
      readonly lapId: string;
      readonly declaration: BuildReviewCustomEvidenceDescriptor['declaration'];
      readonly policy: BuildReviewCustomEvidenceDescriptor['effectivePolicy'];
      readonly candidate: BuildReviewCustomEvidenceDescriptor['producer'];
      readonly reviewedInput: BuildReviewCustomEvidenceDescriptor['reviewedInput'];
      readonly findings: readonly unknown[];
      readonly verdict: 'PASS' | 'FAIL';
      readonly identity: { readonly id: string; readonly canonicalPayload: unknown; readonly canonicalJson: string };
    }
  | { readonly kind: 'scope-empty'; readonly rubric: string }
  | { readonly kind: 'unsupported-policy'; readonly rubric: string; readonly requirement: string }
  | {
      readonly kind: 'infrastructure-failure';
      readonly rubric: string;
      readonly reason: BuildReviewCustomInfrastructureFailureReason;
      readonly detail: string;
    };

export interface BuildReviewCustomArtifactMember {
  /** Present for a judged result; never trusted for an infrastructure failure. */
  readonly descriptor?: BuildReviewCustomEvidenceDescriptor;
  /** A declared policy may fail before effective content or producer provenance exists. */
  readonly declaration?: BuildReviewCustomDeclaration;
  readonly result: BuildReviewCustomArtifactResult;
}

export type BuildReviewBranchProvenance =
  | { readonly kind: 'fresh' }
  | {
      readonly kind: 'cache-hit';
      readonly cachedLapId: BuildReviewLapId;
      readonly cachedSnapshotDigest: string;
      readonly projectionDigest: string;
      readonly policyFingerprint: string;
    };

/** Engine-stamped, branch-local evidence for exactly one current rubric lap. */
export interface BuildReviewBranchArtifact {
  readonly version: BuildReviewArtifactVersion;
  readonly rubric: BuildReviewArtifactRubric;
  readonly lapId: BuildReviewLapId;
  readonly snapshotDigest: string;
  readonly result: BuildReviewRubricResult | BuildReviewCustomArtifactResult;
  readonly provenance: BuildReviewBranchProvenance;
  /** Present only for a current lap that reused an earlier judgement. */
  readonly reuse?: { readonly sourceLapId: BuildReviewLapId; readonly sourceSnapshotDigest: string };
  /** Required for custom judged evidence; forbidden for unjudged failures. */
  readonly descriptor?: BuildReviewCustomEvidenceDescriptor;
  /** Validated declared obligation for a custom failure with unavailable content. */
  readonly declaration?: BuildReviewCustomDeclaration;
  /** Absent on legacy or infrastructure-failure artifacts. */
  readonly reviewScope?: BuildReviewArtifactReviewScope;
  /** Complete engine-bound review inventory, absent unless a successful judgement produced it. */
  readonly reviewCoverage?: ReviewCoverage;
}

/** Inputs supplied only by the engine when it persists a successful review. */
export interface BuildReviewBranchArtifactCoverageAuthority extends Omit<ReviewCoverageAuthority, 'gate' | 'attempt'> {}

export type BuildReviewBranchArtifactWrite = Omit<BuildReviewBranchArtifact, 'version' | 'reviewCoverage'> & {
  readonly reviewCoverage?: ReviewCoverageInventory;
  readonly reviewCoverageAuthority?: BuildReviewBranchArtifactCoverageAuthority;
};

/** Injected so branch-artifact tests never write to the host filesystem. */
export interface BuildReviewArtifactFilesystem {
  readFile(path: string): Promise<string>;
  mkdir(path: string): Promise<void>;
  writeFile(path: string, contents: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}

function isRubric(value: unknown): value is BuildReviewRubricId {
  return typeof value === 'string' && isRegisteredRubric(value);
}

function isCustomRubric(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value) && value !== 'testQuality';
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}

function strictResult(value: unknown): BuildReviewRubricResult | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  const expected =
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
            ? ['kind', 'rubric', 'reason', 'detail']
            : [];
  return exactKeys(candidate, expected) ? parseBuildReviewRubricResult(candidate) : undefined;
}

function stringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(isNonEmptyString) && new Set(value).size === value.length;
}

function parseReviewedHunks(value: unknown): readonly ReviewedHunk[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const hunks = value.map((hunk) => {
    if (typeof hunk !== 'object' || hunk === null || Array.isArray(hunk)) return undefined;
    const candidate = hunk as Record<string, unknown>;
    return exactKeys(candidate, ['path', 'contentHash']) &&
      isNonEmptyString(candidate.path) &&
      isNonEmptyString(candidate.contentHash)
      ? { path: candidate.path, contentHash: candidate.contentHash }
      : undefined;
  });
  if (hunks.some((hunk) => hunk === undefined)) return undefined;
  const reviewedHunks = hunks as ReviewedHunk[];
  return new Set(reviewedHunks.map((hunk) => `${hunk.path}\u0000${hunk.contentHash}`)).size === reviewedHunks.length
    ? reviewedHunks
    : undefined;
}

function parseDependencyFingerprints(value: unknown): BuildReviewReviewScope['dependencyFingerprints'] | undefined {
  if (!Array.isArray(value)) return undefined;
  const fingerprints = value.map((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined;
    const candidate = entry as Record<string, unknown>;
    return exactKeys(candidate, ['path', 'contentHash', 'fingerprint']) &&
      isNonEmptyString(candidate.path) &&
      isNonEmptyString(candidate.contentHash) &&
      isNonEmptyString(candidate.fingerprint)
      ? { path: candidate.path, contentHash: candidate.contentHash, fingerprint: candidate.fingerprint }
      : undefined;
  });
  if (fingerprints.some((entry) => entry === undefined)) return undefined;
  const parsed = fingerprints as NonNullable<BuildReviewReviewScope['dependencyFingerprints']>;
  return new Set(parsed.map((entry) => `${entry.path}\u0000${entry.contentHash}`)).size === parsed.length
    ? parsed
    : undefined;
}

function parseBuildReviewReviewScope(value: unknown): BuildReviewReviewScope | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  const keys =
    candidate.predecessorLapId === undefined
      ? [
          'mode',
          'reason',
          'sequence',
          'unreadableLapIds',
          'mergeBase',
          'headSha',
          'policyIdentity',
          ...(candidate.carriedHunks === undefined ? [] : ['carriedHunks']),
          ...(candidate.carriedHunkOrigins === undefined ? [] : ['carriedHunkOrigins']),
          ...(candidate.dependencyFingerprints === undefined ? [] : ['dependencyFingerprints']),
          'reviewedHunks',
          'deltaHunks',
          'outOfDeltaSourceIds',
        ]
      : [
          'mode',
          'reason',
          'sequence',
          'unreadableLapIds',
          'mergeBase',
          'headSha',
          'policyIdentity',
          'predecessorLapId',
          ...(candidate.carriedHunks === undefined ? [] : ['carriedHunks']),
          ...(candidate.carriedHunkOrigins === undefined ? [] : ['carriedHunkOrigins']),
          ...(candidate.dependencyFingerprints === undefined ? [] : ['dependencyFingerprints']),
          'reviewedHunks',
          'deltaHunks',
          'outOfDeltaSourceIds',
        ];
  if (
    !exactKeys(candidate, keys) ||
    (candidate.mode !== 'full' && candidate.mode !== 'delta') ||
    ![
      'first-lap',
      'merge-base-changed',
      'version-changed',
      'record-unreadable',
      'open-source-unmapped',
      'delta',
    ].includes(candidate.reason as string) ||
    !Number.isInteger(candidate.sequence) ||
    (candidate.sequence as number) < 1 ||
    !isNonEmptyString(candidate.mergeBase) ||
    !isNonEmptyString(candidate.headSha) ||
    !isNonEmptyString(candidate.policyIdentity) ||
    (candidate.predecessorLapId !== undefined && !parseBuildReviewLapId(candidate.predecessorLapId))
  )
    return undefined;
  const unreadableLapIds = Array.isArray(candidate.unreadableLapIds)
    ? candidate.unreadableLapIds.map(parseBuildReviewLapId)
    : undefined;
  const reviewedHunks = parseReviewedHunks(candidate.reviewedHunks);
  const carriedHunks = candidate.carriedHunks === undefined ? [] : parseReviewedHunks(candidate.carriedHunks);
  const carriedHunkOrigins =
    candidate.carriedHunkOrigins === undefined
      ? []
      : Array.isArray(candidate.carriedHunkOrigins)
        ? candidate.carriedHunkOrigins.flatMap((value) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
            const origin = value as { hunk?: unknown; judgingLapId?: unknown };
            const hunks = parseReviewedHunks([origin.hunk]);
            return typeof origin.judgingLapId === 'string' && parseBuildReviewLapId(origin.judgingLapId) && hunks
              ? [{ hunk: hunks[0]!, judgingLapId: origin.judgingLapId as BuildReviewLapId }]
              : [];
          })
        : undefined;
  const dependencyFingerprints =
    candidate.dependencyFingerprints === undefined ? [] : parseDependencyFingerprints(candidate.dependencyFingerprints);
  const deltaHunks = parseReviewedHunks(candidate.deltaHunks);
  if (
    !unreadableLapIds ||
    unreadableLapIds.some((lapId) => lapId === undefined) ||
    new Set(unreadableLapIds).size !== unreadableLapIds.length ||
    !reviewedHunks ||
    !carriedHunks ||
    carriedHunkOrigins === undefined ||
    !dependencyFingerprints ||
    !deltaHunks ||
    !stringArray(candidate.outOfDeltaSourceIds)
  )
    return undefined;
  return {
    mode: candidate.mode,
    reason: candidate.reason as BuildReviewReviewScopeReason,
    sequence: candidate.sequence as number,
    unreadableLapIds: unreadableLapIds as BuildReviewLapId[],
    mergeBase: candidate.mergeBase,
    headSha: candidate.headSha,
    policyIdentity: candidate.policyIdentity,
    ...(candidate.predecessorLapId === undefined
      ? {}
      : { predecessorLapId: candidate.predecessorLapId as BuildReviewLapId }),
    ...(candidate.carriedHunks === undefined ? {} : { carriedHunks }),
    ...(candidate.carriedHunkOrigins === undefined ? {} : { carriedHunkOrigins }),
    ...(candidate.dependencyFingerprints === undefined ? {} : { dependencyFingerprints }),
    reviewedHunks,
    deltaHunks,
    outOfDeltaSourceIds: candidate.outOfDeltaSourceIds,
  };
}

export function parseBuildReviewCustomDeclaration(value: unknown): BuildReviewCustomDeclaration | undefined {
  const declaration = value as Record<string, unknown> | undefined;
  const sourceKeys =
    declaration?.source === undefined
      ? ['version', 'rubricId', 'semanticSkill', 'question', 'resources']
      : ['version', 'rubricId', 'semanticSkill', 'question', 'source', 'resources'];
  if (
    !declaration ||
    !exactKeys(declaration, sourceKeys) ||
    declaration.version !== 'v1' ||
    !isCustomRubric(declaration.rubricId) ||
    !isNonEmptyString(declaration.semanticSkill) ||
    !isNonEmptyString(declaration.question) ||
    (declaration.source !== undefined && !['project', 'global', 'plugin'].includes(declaration.source as string)) ||
    !stringArray(declaration.resources) ||
    !declaration.resources.every((resource) => parseBuildReviewCanonicalPathReference(resource) !== undefined)
  )
    return undefined;
  return declaration as unknown as BuildReviewCustomDeclaration;
}

function parseCustomDescriptor(value: unknown): BuildReviewCustomEvidenceDescriptor | undefined {
  const source =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const descriptorKeys =
    source?.criteria === undefined
      ? ['version', 'semanticSkill', 'declaration', 'installation', 'effectivePolicy', 'reviewedInput', 'producer']
      : [
          'version',
          'semanticSkill',
          'declaration',
          'installation',
          'effectivePolicy',
          'criteria',
          'reviewedInput',
          'producer',
        ];
  if (
    !source ||
    !exactKeys(source, descriptorKeys) ||
    source.version !== 'v1' ||
    !isNonEmptyString(source.semanticSkill) ||
    (source.criteria !== undefined &&
      (!stringArray(source.criteria) ||
        source.criteria.some((criterion) => Buffer.byteLength(criterion, 'utf8') > MAX_POLICY_BUNDLE_BYTES)))
  )
    return undefined;
  const installation = source.installation as Record<string, unknown> | undefined;
  const policy = source.effectivePolicy as Record<string, unknown> | undefined;
  const input = source.reviewedInput as Record<string, unknown> | undefined;
  const producer = source.producer as Record<string, unknown> | undefined;
  const declaration = parseBuildReviewCustomDeclaration(source.declaration);
  if (
    !declaration ||
    !installation ||
    !policy ||
    !input ||
    !producer ||
    declaration.semanticSkill !== source.semanticSkill ||
    !exactKeys(policy, ['version', 'bundleDigest']) ||
    policy.version !== 'v1' ||
    !isNonEmptyString(policy.bundleDigest) ||
    !exactKeys(input, ['version', 'contentDigest']) ||
    input.version !== 'v1' ||
    !isNonEmptyString(input.contentDigest) ||
    !exactKeys(producer, ['provider', 'model', 'effort']) ||
    !isNonEmptyString(producer.provider) ||
    !isNonEmptyString(producer.model) ||
    !isNonEmptyString(producer.effort)
  )
    return undefined;
  const plugin = installation.plugin as Record<string, unknown> | undefined;
  const installationKeys = plugin === undefined ? ['source'] : ['source', 'plugin'];
  const pluginKeys = plugin?.version === undefined ? ['id'] : ['id', 'version'];
  if (
    !exactKeys(installation, installationKeys) ||
    !['project', 'global', 'plugin'].includes(installation.source as string) ||
    (plugin !== undefined &&
      (!exactKeys(plugin, pluginKeys) ||
        !isNonEmptyString(plugin.id) ||
        (plugin.version !== undefined && !isNonEmptyString(plugin.version)))) ||
    (installation.source === 'plugin' && plugin === undefined)
  )
    return undefined;
  return source as unknown as BuildReviewCustomEvidenceDescriptor;
}

/** Strictly distinguishes a self-describing custom judgement from an uncovered failure. */
export function parseBuildReviewCustomArtifactMember(value: unknown): BuildReviewCustomArtifactMember | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const result = source.result as Record<string, unknown> | undefined;
  if (!result) return undefined;
  if (result.kind === 'infrastructure-failure') {
    const declaration =
      source.declaration === undefined ? undefined : parseBuildReviewCustomDeclaration(source.declaration);
    if (
      !exactKeys(source, declaration === undefined ? ['result'] : ['declaration', 'result']) ||
      !exactKeys(result, ['kind', 'rubric', 'reason', 'detail']) ||
      !isCustomRubric(result.rubric) ||
      !isBuildReviewCustomInfrastructureFailureReason(result.reason) ||
      !isNonEmptyString(result.detail) ||
      (declaration !== undefined && declaration.rubricId !== result.rubric)
    )
      return undefined;
    return {
      ...(declaration === undefined ? {} : { declaration }),
      result: result as Extract<BuildReviewCustomArtifactResult, { readonly kind: 'infrastructure-failure' }>,
    };
  }
  if (result.kind === 'scope-empty') {
    const declaration =
      source.declaration === undefined ? undefined : parseBuildReviewCustomDeclaration(source.declaration);
    if (
      !exactKeys(source, declaration === undefined ? ['result'] : ['declaration', 'result']) ||
      !exactKeys(result, ['kind', 'rubric']) ||
      !isCustomRubric(result.rubric) ||
      (declaration !== undefined && declaration.rubricId !== result.rubric)
    )
      return undefined;
    return {
      ...(declaration === undefined ? {} : { declaration }),
      result: result as Extract<BuildReviewCustomArtifactResult, { readonly kind: 'scope-empty' }>,
    };
  }
  if (result.kind === 'unsupported-policy') {
    const declaration =
      source.declaration === undefined ? undefined : parseBuildReviewCustomDeclaration(source.declaration);
    if (
      !exactKeys(source, declaration === undefined ? ['result'] : ['declaration', 'result']) ||
      !exactKeys(result, ['kind', 'rubric', 'requirement']) ||
      !isCustomRubric(result.rubric) ||
      !isNonEmptyString(result.requirement) ||
      (declaration !== undefined && declaration.rubricId !== result.rubric)
    )
      return undefined;
    return {
      ...(declaration === undefined ? {} : { declaration }),
      result: result as Extract<BuildReviewCustomArtifactResult, { readonly kind: 'unsupported-policy' }>,
    };
  }
  if (result.kind !== 'judged' || !exactKeys(source, ['descriptor', 'result'])) return undefined;
  const descriptor = parseCustomDescriptor(source.descriptor);
  const expected = [
    'kind',
    'contractVersion',
    'rubric',
    'lapId',
    'declaration',
    'policy',
    'candidate',
    'reviewedInput',
    'findings',
    'verdict',
    'identity',
  ];
  const identity = result.identity as Record<string, unknown> | undefined;
  if (
    !descriptor ||
    !exactKeys(result, expected) ||
    result.contractVersion !== 'custom-v1' ||
    result.rubric !== descriptor.declaration.rubricId ||
    !isCustomRubric(result.rubric) ||
    !isNonEmptyString(result.lapId) ||
    JSON.stringify(result.declaration) !== JSON.stringify(descriptor.declaration) ||
    JSON.stringify(result.policy) !== JSON.stringify(descriptor.effectivePolicy) ||
    JSON.stringify(result.candidate) !== JSON.stringify(descriptor.producer) ||
    JSON.stringify(result.reviewedInput) !== JSON.stringify(descriptor.reviewedInput) ||
    !Array.isArray(result.findings) ||
    (result.verdict !== 'PASS' && result.verdict !== 'FAIL') ||
    !identity ||
    !exactKeys(identity, ['id', 'canonicalPayload', 'canonicalJson']) ||
    !isNonEmptyString(identity.id) ||
    !isNonEmptyString(identity.canonicalJson)
  )
    return undefined;
  return { descriptor, result: result as BuildReviewCustomArtifactResult };
}

function parseProvenance(value: unknown): BuildReviewBranchProvenance | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === 'fresh' && exactKeys(candidate, ['kind'])) return { kind: 'fresh' };
  if (
    candidate.kind !== 'cache-hit' ||
    !exactKeys(candidate, ['kind', 'cachedLapId', 'cachedSnapshotDigest', 'projectionDigest', 'policyFingerprint'])
  )
    return undefined;
  const cachedLapId = parseBuildReviewLapId(candidate.cachedLapId);
  return cachedLapId &&
    isNonEmptyString(candidate.cachedSnapshotDigest) &&
    isNonEmptyString(candidate.projectionDigest) &&
    isNonEmptyString(candidate.policyFingerprint)
    ? {
        kind: 'cache-hit',
        cachedLapId,
        cachedSnapshotDigest: candidate.cachedSnapshotDigest,
        projectionDigest: candidate.projectionDigest,
        policyFingerprint: candidate.policyFingerprint,
      }
    : undefined;
}

/** The path has one owner: a rubric may write only its own current-lap file. */
export function buildReviewBranchArtifactPath(
  projectRoot: string,
  lapId: BuildReviewLapId,
  rubric: BuildReviewArtifactRubric,
  child?: ChildId,
): string {
  return pipelinePathFor(projectRoot, join('build-review', lapId, `${rubric}.json`), child);
}

/**
 * The exact rubric prompt a lap dispatched, kept beside its artifact so an
 * offline eval can re-grade the frozen projection (#1612). Never read by the
 * engine; the `.txt` suffix keeps it out of every `.json` artifact reader.
 */
export function buildReviewRubricPromptPath(
  projectRoot: string,
  lapId: BuildReviewLapId,
  rubric: BuildReviewArtifactRubric,
  child?: ChildId,
): string {
  return pipelinePathFor(projectRoot, join('build-review', lapId, `${rubric}.prompt.txt`), child);
}

function artifactDirectory(projectRoot: string, lapId: BuildReviewLapId, child?: ChildId): string {
  return pipelinePathFor(projectRoot, join('build-review', lapId), child);
}

/** Strictly parses an envelope and verifies provider output against engine identity. */
export function parseBuildReviewBranchArtifact(value: unknown): BuildReviewBranchArtifact | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  const isV1 = candidate.version === 1;
  const isV2 = candidate.version === ARTIFACT_VERSION;
  const expected = isV1
    ? ['version', 'rubric', 'lapId', 'snapshotDigest', 'result', 'provenance']
    : [
        'version',
        'rubric',
        'lapId',
        'snapshotDigest',
        'result',
        'provenance',
        ...(candidate.descriptor === undefined ? [] : ['descriptor']),
        ...(candidate.declaration === undefined ? [] : ['declaration']),
        ...(candidate.reuse === undefined ? [] : ['reuse']),
        ...(candidate.reviewScope === undefined ? [] : ['reviewScope']),
        ...(candidate.reviewCoverage === undefined ? [] : ['reviewCoverage']),
      ];
  if (!exactKeys(candidate, expected) || (!isV1 && !isV2) || !isNonEmptyString(candidate.snapshotDigest))
    return undefined;
  const lapId = parseBuildReviewLapId(candidate.lapId);
  const provenance = parseProvenance(candidate.provenance);
  if (!lapId || !provenance) return undefined;
  const builtin = isRubric(candidate.rubric) ? strictResult(candidate.result) : undefined;
  const custom =
    isV2 && isCustomRubric(candidate.rubric)
      ? parseBuildReviewCustomArtifactMember({
          ...(candidate.descriptor === undefined ? {} : { descriptor: candidate.descriptor }),
          ...(candidate.declaration === undefined ? {} : { declaration: candidate.declaration }),
          result: candidate.result,
        })
      : undefined;
  const result = builtin ?? custom?.result;
  if (!result || result.rubric !== candidate.rubric) return undefined;
  if (
    builtin &&
    builtin.kind === 'judged' &&
    (builtin.lapId !== lapId || builtin.snapshotDigest !== candidate.snapshotDigest)
  )
    return undefined;
  if (custom && custom.result.kind === 'judged' && custom.result.lapId !== lapId) return undefined;
  const reuse = candidate.reuse as Record<string, unknown> | undefined;
  if (
    reuse !== undefined &&
    (!custom ||
      custom.result.kind !== 'judged' ||
      !exactKeys(reuse, ['sourceLapId', 'sourceSnapshotDigest']) ||
      !parseBuildReviewLapId(reuse.sourceLapId) ||
      !isNonEmptyString(reuse.sourceSnapshotDigest))
  )
    return undefined;
  const reviewScope =
    candidate.reviewScope === undefined
      ? undefined
      : (parseBuildReviewReviewScope(candidate.reviewScope) ?? { kind: 'unreadable' as const });
  const parsedCoverage =
    candidate.reviewCoverage === undefined ? undefined : parseReviewCoverage(candidate.reviewCoverage);
  const reviewCoverage = parsedCoverage?.kind === 'available' ? parsedCoverage.coverage : undefined;
  if (candidate.reviewCoverage !== undefined && reviewCoverage === undefined) return undefined;
  const successfulJudgment =
    (builtin?.kind === 'judged' && builtin.verdict === 'PASS') ||
    (custom?.result.kind === 'judged' && custom.result.verdict === 'PASS');
  if (
    reviewCoverage !== undefined &&
    (!successfulJudgment || reviewCoverage.gate !== 'build_review' || reviewCoverage.attempt !== lapId)
  )
    return undefined;
  return {
    version: candidate.version as BuildReviewArtifactVersion,
    rubric: candidate.rubric as BuildReviewArtifactRubric,
    lapId,
    snapshotDigest: candidate.snapshotDigest,
    result,
    provenance,
    ...(custom?.descriptor === undefined ? {} : { descriptor: custom.descriptor }),
    ...(custom?.declaration === undefined ? {} : { declaration: custom.declaration }),
    ...(reuse === undefined
      ? {}
      : {
          reuse: {
            sourceLapId: reuse.sourceLapId as BuildReviewLapId,
            sourceSnapshotDigest: reuse.sourceSnapshotDigest as string,
          },
        }),
    ...(reviewScope === undefined ? {} : { reviewScope }),
    ...(reviewCoverage === undefined ? {} : { reviewCoverage }),
  };
}

/** Atomically writes a validated artifact to the single branch-local location. */
export async function writeBuildReviewBranchArtifact(
  projectRoot: string,
  artifact: BuildReviewBranchArtifactWrite,
  fs: BuildReviewArtifactFilesystem,
  child?: ChildId,
): Promise<BuildReviewBranchArtifact> {
  if (artifact.reviewScope && 'kind' in artifact.reviewScope) {
    throw new Error('build-review branch artifact cannot write an unreadable review scope');
  }
  if ((artifact.reviewCoverage === undefined) !== (artifact.reviewCoverageAuthority === undefined)) {
    throw new Error('build-review branch artifact coverage requires both inventory and engine authority');
  }
  const reviewCoverage =
    artifact.reviewCoverage === undefined
      ? undefined
      : captureReviewCoverage(artifact.reviewCoverage, {
          ...artifact.reviewCoverageAuthority!,
          gate: 'build_review',
          attempt: artifact.lapId,
        });
  if (artifact.reviewCoverage !== undefined && reviewCoverage === undefined) {
    throw new Error('build-review branch artifact coverage must be complete and valid');
  }
  const { reviewCoverage: _inventory, reviewCoverageAuthority: _authority, ...persisted } = artifact;
  const validated = parseBuildReviewBranchArtifact({
    version: ARTIFACT_VERSION,
    ...persisted,
    ...(reviewCoverage === undefined ? {} : { reviewCoverage }),
  });
  if (!validated) throw new Error('build-review branch artifact must carry matching engine identity');
  const path = buildReviewBranchArtifactPath(projectRoot, validated.lapId, validated.rubric, child);
  await fs.mkdir(artifactDirectory(projectRoot, validated.lapId, child));
  await fs.writeFile(`${path}.tmp`, JSON.stringify(validated));
  await fs.rename(`${path}.tmp`, path);
  return validated;
}

/** Reads only the requested branch path and rejects stale/mismatched evidence. */
export function readBuildReviewBranchArtifact(
  projectRoot: string,
  rubric: BuildReviewRubricId,
  lapId: BuildReviewLapId,
  snapshotDigest: string,
  fs: BuildReviewArtifactFilesystem,
  child?: ChildId,
): Promise<
  | (BuildReviewBranchArtifact & { readonly rubric: BuildReviewRubricId; readonly result: BuildReviewRubricResult })
  | undefined
>;
export function readBuildReviewBranchArtifact(
  projectRoot: string,
  rubric: BuildReviewArtifactRubric,
  lapId: BuildReviewLapId,
  snapshotDigest: string,
  fs: BuildReviewArtifactFilesystem,
  child?: ChildId,
): Promise<BuildReviewBranchArtifact | undefined>;
export async function readBuildReviewBranchArtifact(
  projectRoot: string,
  rubric: BuildReviewArtifactRubric,
  lapId: BuildReviewLapId,
  snapshotDigest: string,
  fs: BuildReviewArtifactFilesystem,
  child?: ChildId,
): Promise<BuildReviewBranchArtifact | undefined> {
  try {
    const artifact = parseBuildReviewBranchArtifact(
      JSON.parse(await fs.readFile(buildReviewBranchArtifactPath(projectRoot, lapId, rubric, child))),
    );
    return artifact &&
      artifact.rubric === rubric &&
      artifact.lapId === lapId &&
      artifact.snapshotDigest === snapshotDigest
      ? artifact
      : undefined;
  } catch {
    return undefined;
  }
}
