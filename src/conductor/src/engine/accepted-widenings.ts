import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  createConductStateLease,
  type ConductStateLease,
  type ConductStateLeaseOptions,
} from './conduct-state-lease.js';
import { guardReviewEvidenceWrite } from './review-evidence.js';

export const ACCEPTED_WIDENINGS_PATH = '.pipeline/accepted-widenings.json';

const ACCEPTED_WIDENINGS_STORE_VERSION = 2 as const;
const MAX_DECISION_REFERENCE_LENGTH = 256;
const MAX_DECISION_TEXT_LENGTH = 8_000;
const MAX_DECISIONS = 512;

/** Reserved attribution for decisions made by the verified policy engine. */
export const POLICY_DECISION_ACTOR = 'ai-conductor-policy-engine';

/** The separately versioned feature identity that decision authority belongs to. */
export interface AcceptedWideningFeatureIdentity {
  readonly version: 1;
  readonly repository: string;
  readonly feature: string;
}

/** Evidence stamped before an operator can make a finding-level decision. */
export interface AcceptedWideningOriginalSource {
  readonly id: string;
  readonly snapshot: string;
}

/** An engine-ordered reference to the decision an explicit reversal replaces. */
export interface AcceptedWideningDecisionReference {
  readonly id: string;
  readonly revision: number;
}

/** The independently verified rule that governed an automated outcome. */
export interface AcceptedWideningPolicyEvidence {
  readonly sourceId: string;
  readonly revision: string;
  readonly passage: string;
  readonly scope: string;
}

/** Immutable row evidence retained when a legacy authority document is migrated. */
export interface AcceptedWideningLegacyRowEvidence {
  readonly summary: string;
  readonly decidedAt?: string;
}

/**
 * An immutable operator decision. Criterion decisions deliberately omit source
 * references; NC decisions carry the original offer's source and case rather
 * than a lap-local ordinal or later reviewer wording.
 */
interface AcceptedWideningDecisionBase {
  readonly id: string;
  readonly criterion: string;
  readonly authority: 'accept' | 'refuse';
  readonly rationale: string;
  readonly operator: string;
  readonly revision: number;
  readonly originalSource?: AcceptedWideningOriginalSource;
  readonly originalCaseId?: string;
  /** Immutable identity of the editable offer entry that created this decision. */
  readonly offerEntryId?: string;
  readonly supersedes?: AcceptedWideningDecisionReference;
}

/** A direct operator choice. Version-two rows intentionally remain this shape. */
export interface AcceptedWideningHumanDecision extends AcceptedWideningDecisionBase {
  readonly actor?: undefined;
  /** Original row evidence and attribution retained from v1 migration. */
  readonly legacyRow?: AcceptedWideningLegacyRowEvidence;
}

/** A decision made by deterministic policy application, never by an operator. */
export interface AcceptedWideningPolicyDecision extends AcceptedWideningDecisionBase {
  readonly actor: 'policy';
  readonly operator: typeof POLICY_DECISION_ACTOR;
  readonly origin: 'explicit-policy';
  /** Canonical finding content; retained so its identity can be re-verified on every read. */
  readonly finding: string;
  readonly findingId: string;
  readonly evidence: AcceptedWideningPolicyEvidence;
}

export type AcceptedWideningDecision = AcceptedWideningHumanDecision | AcceptedWideningPolicyDecision;

export interface AcceptedWideningDecisionState {
  readonly version: typeof ACCEPTED_WIDENINGS_STORE_VERSION;
  readonly feature: AcceptedWideningFeatureIdentity;
  readonly decisions: readonly AcceptedWideningDecision[];
}

export interface AcceptedWideningHumanDecisionInput {
  readonly criterion: string;
  readonly authority: 'accept' | 'refuse';
  readonly rationale: string;
  readonly operator: string;
  readonly originalSource?: AcceptedWideningOriginalSource;
  readonly originalCaseId?: string;
  readonly offerEntryId?: string;
  readonly supersedes?: AcceptedWideningDecisionReference;
}

export interface AcceptedWideningPolicyDecisionInput extends Omit<AcceptedWideningHumanDecisionInput, 'legacyRow'> {
  readonly actor: 'policy';
  readonly operator: typeof POLICY_DECISION_ACTOR;
  readonly origin: 'explicit-policy';
  readonly finding: string;
  readonly evidence: AcceptedWideningPolicyEvidence;
}

export type AcceptedWideningDecisionInput = AcceptedWideningHumanDecisionInput | AcceptedWideningPolicyDecisionInput;

export interface AcceptedWideningDecisionStoreFilesystem {
  readFile(path: string): Promise<string>;
  mkdir(path: string): Promise<void>;
  writeFile(path: string, contents: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string): Promise<void>;
}

export interface AcceptedWideningDecisionStoreOptions {
  readonly filesystem?: AcceptedWideningDecisionStoreFilesystem;
  readonly lock?: ConductStateLease;
  readonly leaseOptions?: ConductStateLeaseOptions;
  readonly newDecisionId?: () => string;
}

/** No invalid storage outcome is ever an empty successful authority history. */
export type AcceptedWideningDecisionReadResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'valid'; readonly state: AcceptedWideningDecisionState }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'unsupported'; readonly version: unknown }
  | { readonly kind: 'foreign-feature' }
  | { readonly kind: 'lease-failed'; readonly reason: 'lock-timeout' | 'lock-failed' | 'unreadable' };

export type AcceptedWideningDecisionAppendResult =
  | { readonly ok: true; readonly decision: AcceptedWideningDecision }
  | {
      readonly ok: false;
      readonly reason:
        | 'invalid-decision'
        | 'malformed-state'
        | 'unsupported-version'
        | 'foreign-feature'
        | 'lock-timeout'
        | 'lock-failed'
        | 'unreadable'
        | 'atomic-replace-failed'
        | 'lease-operation-failed';
    };

/** A version-one authority row retained only long enough to migrate it safely. */
export interface LegacyOverScopeDecision {
  readonly criterion: string;
  readonly summary: string;
  readonly decision: 'accept' | 'refuse';
  readonly rationale: string;
  readonly operator: string;
  readonly decidedAt: string;
}

/** The digest binds deterministic migration identities to this exact legacy input. */
export interface LegacyOverScopeDecisionDocument {
  readonly version: 1;
  readonly documentId: string;
  readonly decisions: readonly LegacyOverScopeDecision[];
}

export type LegacyOverScopeDecisionReadResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'legacy'; readonly document: LegacyOverScopeDecisionDocument }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'unsupported'; readonly version: unknown }
  | { readonly kind: 'unreadable' };

export type AcceptedWideningLegacyMigrationResult =
  | { readonly ok: true; readonly kind: 'migrated' | 'already-migrated' }
  | {
      readonly ok: false;
      readonly reason:
        | 'legacy-changed'
        | 'malformed-state'
        | 'unsupported-version'
        | 'foreign-feature'
        | 'lock-timeout'
        | 'lock-failed'
        | 'unreadable'
        | 'atomic-replace-failed'
        | 'lease-operation-failed';
    };

const decisionStoreFilesystem: AcceptedWideningDecisionStoreFilesystem = {
  readFile: (path) => readFile(path, 'utf8'),
  mkdir: (path) => mkdir(path, { recursive: true }).then(() => undefined),
  writeFile: (path, contents) => writeFile(path, contents, 'utf8').then(() => undefined),
  rename: (from, to) => rename(from, to).then(() => undefined),
  rm: (path) => rm(path, { force: true }).then(() => undefined),
};

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}

function boundedDecisionString(value: unknown, maxLength = MAX_DECISION_TEXT_LENGTH): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

function parseDecisionFeature(value: unknown): AcceptedWideningFeatureIdentity | undefined {
  if (
    !isObjectRecord(value) ||
    !hasExactKeys(value, ['version', 'repository', 'feature']) ||
    value.version !== 1 ||
    !boundedDecisionString(value.repository, MAX_DECISION_REFERENCE_LENGTH) ||
    !boundedDecisionString(value.feature, MAX_DECISION_REFERENCE_LENGTH)
  )
    return undefined;
  return { version: 1, repository: value.repository, feature: value.feature };
}

function sameDecisionFeature(left: AcceptedWideningFeatureIdentity, right: AcceptedWideningFeatureIdentity): boolean {
  return left.version === right.version && left.repository === right.repository && left.feature === right.feature;
}

function parseOriginalSource(value: unknown): AcceptedWideningOriginalSource | undefined {
  if (
    !isObjectRecord(value) ||
    !hasExactKeys(value, ['id', 'snapshot']) ||
    !boundedDecisionString(value.id, MAX_DECISION_REFERENCE_LENGTH) ||
    !boundedDecisionString(value.snapshot)
  )
    return undefined;
  return { id: value.id, snapshot: value.snapshot };
}

function parseDecisionReference(value: unknown): AcceptedWideningDecisionReference | undefined {
  if (
    !isObjectRecord(value) ||
    !hasExactKeys(value, ['id', 'revision']) ||
    !boundedDecisionString(value.id, MAX_DECISION_REFERENCE_LENGTH) ||
    typeof value.revision !== 'number' ||
    !Number.isInteger(value.revision) ||
    value.revision < 1
  )
    return undefined;
  return { id: value.id, revision: value.revision };
}

export function policyFindingIdentity(criterion: string, finding: string): string {
  return `policy-finding-${createHash('sha256').update(criterion.trim()).update('\0').update(finding.trim()).digest('hex')}`;
}

function parsePolicyEvidence(value: unknown): AcceptedWideningPolicyEvidence | undefined {
  if (
    !isObjectRecord(value) ||
    !hasExactKeys(value, ['sourceId', 'revision', 'passage', 'scope']) ||
    !boundedDecisionString(value.sourceId, MAX_DECISION_REFERENCE_LENGTH) ||
    !boundedDecisionString(value.revision, MAX_DECISION_REFERENCE_LENGTH) ||
    !boundedDecisionString(value.passage) ||
    !boundedDecisionString(value.scope)
  )
    return undefined;
  return {
    sourceId: value.sourceId,
    revision: value.revision,
    passage: value.passage,
    scope: value.scope,
  };
}

function parseLegacyRowEvidence(value: unknown): AcceptedWideningLegacyRowEvidence | undefined {
  if (
    !isObjectRecord(value) ||
    !hasExactKeys(value, ['summary', ...(Object.hasOwn(value, 'decidedAt') ? ['decidedAt'] : [])]) ||
    !boundedDecisionString(value.summary) ||
    (Object.hasOwn(value, 'decidedAt') && !boundedDecisionString(value.decidedAt, MAX_DECISION_REFERENCE_LENGTH))
  )
    return undefined;
  return {
    summary: value.summary,
    ...(Object.hasOwn(value, 'decidedAt') ? { decidedAt: value.decidedAt as string } : {}),
  };
}

type ParsedPolicyFields = Pick<
  AcceptedWideningPolicyDecision,
  'actor' | 'operator' | 'origin' | 'finding' | 'evidence'
> & { readonly findingId?: string };

/** Validates and assembles the policy-only half of both policy codecs. */
function parsePolicyFields(
  value: Record<string, unknown>,
  criterion: string,
  options: { readonly stored: boolean },
): ParsedPolicyFields | undefined {
  const evidence = parsePolicyEvidence(value.evidence);
  if (
    value.operator !== POLICY_DECISION_ACTOR ||
    value.origin !== 'explicit-policy' ||
    !boundedDecisionString(value.finding) ||
    !evidence ||
    (options.stored &&
      (!boundedDecisionString(value.findingId, MAX_DECISION_REFERENCE_LENGTH) ||
        value.findingId !== policyFindingIdentity(criterion, value.finding)))
  )
    return undefined;
  return {
    actor: 'policy',
    operator: POLICY_DECISION_ACTOR,
    origin: 'explicit-policy',
    finding: options.stored ? value.finding : value.finding.trim(),
    evidence,
    ...(options.stored ? { findingId: value.findingId as string } : {}),
  };
}

function sameDecisionCase(
  left: Pick<AcceptedWideningDecision, 'originalCaseId' | 'originalSource'>,
  right: Pick<AcceptedWideningDecision, 'originalCaseId' | 'originalSource'>,
): boolean {
  return (
    left.originalCaseId !== undefined &&
    right.originalCaseId !== undefined &&
    left.originalCaseId === right.originalCaseId &&
    left.originalSource?.id === right.originalSource?.id &&
    left.originalSource?.snapshot === right.originalSource?.snapshot
  );
}

/** Story decisions are criterion-scoped; NC decisions are scoped to the immutable offer case. */
function sameDecisionScope(
  left: Pick<AcceptedWideningDecision, 'criterion' | 'originalCaseId' | 'originalSource'>,
  right: Pick<AcceptedWideningDecision, 'criterion' | 'originalCaseId' | 'originalSource'>,
): boolean {
  return left.originalCaseId !== undefined || right.originalCaseId !== undefined
    ? sameDecisionCase(left, right)
    : left.criterion === right.criterion;
}

function hasValidDecisionRelationships(decisions: readonly AcceptedWideningDecision[]): boolean {
  const offerEntries = new Set<string>();
  for (const decision of decisions) {
    const prior = decisions
      .slice(0, decision.revision - 1)
      .filter((candidate) =>
        decision.actor === 'policy' ? sameDecisionCase(candidate, decision) : sameDecisionScope(candidate, decision),
      )
      .at(-1);
    if (decision.offerEntryId !== undefined && offerEntries.has(decision.offerEntryId)) {
      // A rendered revision names the immutable offer that produced the
      // immediately preceding decision.  No other offer-id reuse is valid.
      if (
        !prior ||
        prior.offerEntryId !== decision.offerEntryId ||
        decision.supersedes?.id !== prior.id ||
        decision.supersedes.revision !== prior.revision
      )
        return false;
    }
    if (decision.offerEntryId !== undefined) offerEntries.add(decision.offerEntryId);
    if (decision.supersedes === undefined) {
      // Policy results are content-bound; separate findings may share an NC
      // case without superseding one another.
      if (
        prior !== undefined &&
        !(decision.actor === 'policy' && prior.actor === 'policy' && decision.findingId !== prior.findingId)
      )
        return false;
      continue;
    }
    // A legacy row with the same authority retains distinct attribution but
    // does not change the effective authority.
    if (
      !prior ||
      decision.supersedes.id !== prior.id ||
      decision.supersedes.revision !== prior.revision ||
      // A policy NC decision is deliberately recorded without an offer id.
      // Its human reversal may retain that shape, but only for that exact
      // policy case.  A human-on-human revision still needs immutable offer
      // provenance.
      (decision.actor !== 'policy' &&
        decision.originalSource !== undefined &&
        decision.offerEntryId === undefined &&
        (prior.actor !== 'policy' || !sameDecisionCase(prior, decision)))
    )
      return false;
  }
  return true;
}

type ParsedDecisionInput =
  | Omit<AcceptedWideningHumanDecision, 'id' | 'revision'>
  | Omit<AcceptedWideningPolicyDecision, 'id' | 'revision' | 'findingId'>;

/**
 * The one owner of decision-row validation. A stored row additionally carries
 * its id, revision and (for policy) finding identity and is kept verbatim; an
 * append input is normalized by trimming. The policy variant is recognized,
 * key-checked and assembled here once for both entry points.
 */
function parseDecisionRow(value: unknown, options: { readonly stored: true }): AcceptedWideningDecision | undefined;
function parseDecisionRow(value: unknown, options: { readonly stored: false }): ParsedDecisionInput | undefined;
function parseDecisionRow(
  value: unknown,
  options: { readonly stored: boolean },
): AcceptedWideningDecision | ParsedDecisionInput | undefined {
  if (!isObjectRecord(value)) return undefined;
  const { stored } = options;
  const isPolicy = value.actor === 'policy';
  if (Object.hasOwn(value, 'actor') && !isPolicy) return undefined;
  const hasSource = Object.hasOwn(value, 'originalSource');
  const hasCase = Object.hasOwn(value, 'originalCaseId');
  const hasOffer = Object.hasOwn(value, 'offerEntryId');
  const hasLegacyRow = Object.hasOwn(value, 'legacyRow');
  const hasSupersedes = Object.hasOwn(value, 'supersedes');
  if (hasSource !== hasCase) return undefined;
  // A policy row never carries migrated operator provenance: `legacyRow` is
  // not an allowed policy key, so the exact-key check rejects it.
  const keys = [
    ...(stored ? ['id', 'revision'] : []),
    'criterion',
    'authority',
    'rationale',
    'operator',
    ...(isPolicy ? ['actor', 'origin', 'finding', 'evidence', ...(stored ? ['findingId'] : [])] : []),
    ...(hasSource ? ['originalSource', 'originalCaseId'] : []),
    ...(hasOffer ? ['offerEntryId'] : []),
    ...(!isPolicy && hasLegacyRow ? ['legacyRow'] : []),
    ...(hasSupersedes ? ['supersedes'] : []),
  ];
  if (
    !hasExactKeys(value, keys) ||
    !boundedDecisionString(value.criterion, MAX_DECISION_REFERENCE_LENGTH) ||
    (value.authority !== 'accept' && value.authority !== 'refuse') ||
    !boundedDecisionString(value.rationale) ||
    !boundedDecisionString(value.operator, MAX_DECISION_REFERENCE_LENGTH) ||
    (hasOffer && !boundedDecisionString(value.offerEntryId, MAX_DECISION_REFERENCE_LENGTH)) ||
    (!isPolicy && value.operator === POLICY_DECISION_ACTOR)
  )
    return undefined;
  const originalSource = hasSource ? parseOriginalSource(value.originalSource) : undefined;
  const legacyRow = hasLegacyRow ? parseLegacyRowEvidence(value.legacyRow) : undefined;
  const supersedes = hasSupersedes ? parseDecisionReference(value.supersedes) : undefined;
  const policy = isPolicy ? parsePolicyFields(value, value.criterion, { stored }) : undefined;
  if (
    (hasSource && (!originalSource || !boundedDecisionString(value.originalCaseId, MAX_DECISION_REFERENCE_LENGTH))) ||
    (hasLegacyRow && !legacyRow) ||
    (hasOffer && !hasSource) ||
    (hasSupersedes && !supersedes) ||
    (isPolicy && !policy)
  )
    return undefined;
  const text = (field: string): string => (stored ? field : field.trim());
  const common = {
    criterion: text(value.criterion),
    authority: value.authority as 'accept' | 'refuse',
    rationale: text(value.rationale),
    operator: text(value.operator),
    ...(originalSource === undefined ? {} : { originalSource, originalCaseId: text(value.originalCaseId as string) }),
    ...(hasOffer ? { offerEntryId: text(value.offerEntryId as string) } : {}),
    ...(legacyRow !== undefined ? { legacyRow } : {}),
    ...(supersedes === undefined ? {} : { supersedes }),
  };
  if (!stored) return policy === undefined ? common : { ...common, ...policy };
  if (
    !boundedDecisionString(value.id, MAX_DECISION_REFERENCE_LENGTH) ||
    typeof value.revision !== 'number' ||
    !Number.isInteger(value.revision) ||
    value.revision < 1
  )
    return undefined;
  const identified = { id: value.id, ...common, revision: value.revision };
  return policy === undefined ? identified : { ...identified, ...policy, findingId: policy.findingId! };
}

function parseDecision(value: unknown): AcceptedWideningDecision | undefined {
  return parseDecisionRow(value, { stored: true });
}

function parseDecisionState(
  value: unknown,
):
  | { readonly kind: 'valid'; readonly state: AcceptedWideningDecisionState }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'unsupported'; readonly version: unknown } {
  if (!isObjectRecord(value)) return { kind: 'malformed' };
  if (value.version !== ACCEPTED_WIDENINGS_STORE_VERSION) return { kind: 'unsupported', version: value.version };
  if (
    !hasExactKeys(value, ['version', 'feature', 'decisions']) ||
    !Array.isArray(value.decisions) ||
    value.decisions.length > MAX_DECISIONS
  )
    return { kind: 'malformed' };
  const feature = parseDecisionFeature(value.feature);
  const decisions = value.decisions.map(parseDecision);
  if (!feature || decisions.some((decision) => decision === undefined)) return { kind: 'malformed' };
  const accepted = decisions as AcceptedWideningDecision[];
  if (
    new Set(accepted.map((decision) => decision.id)).size !== accepted.length ||
    accepted.some((decision, index) => decision.revision !== index + 1) ||
    !hasValidDecisionRelationships(accepted)
  )
    return { kind: 'malformed' };
  return { kind: 'valid', state: { version: ACCEPTED_WIDENINGS_STORE_VERSION, feature, decisions: accepted } };
}

function isMissingDecisionStore(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** Feature-local authority with one leased atomic decision append seam. */
export class AcceptedWideningDecisionStore {
  private readonly filesystem: AcceptedWideningDecisionStoreFilesystem;
  private readonly path: string;
  private readonly lock: ConductStateLease;
  private readonly newDecisionId: () => string;

  constructor(
    private readonly projectRoot: string,
    private readonly feature: AcceptedWideningFeatureIdentity,
    options: AcceptedWideningDecisionStoreOptions = {},
  ) {
    this.filesystem = options.filesystem ?? decisionStoreFilesystem;
    this.path = join(projectRoot, ACCEPTED_WIDENINGS_PATH);
    this.lock =
      options.lock ??
      createConductStateLease(this.path, {
        ...options.leaseOptions,
        label: 'accepted-widening-decision-store',
      });
    this.newDecisionId = options.newDecisionId ?? randomUUID;
  }

  private async acquire(): Promise<
    | { readonly ok: true; readonly release: () => Promise<void> }
    | Extract<AcceptedWideningDecisionReadResult, { readonly kind: 'lease-failed' }>
  > {
    const acquired = await this.lock.acquire();
    if (!acquired.ok)
      return { kind: 'lease-failed', reason: acquired.kind === 'timeout' ? 'lock-timeout' : 'lock-failed' };
    return {
      ok: true,
      release: async () => {
        await acquired.handle.release();
      },
    };
  }

  private async load(): Promise<AcceptedWideningDecisionReadResult> {
    let serialized: string;
    try {
      serialized = await this.filesystem.readFile(this.path);
    } catch (error) {
      return isMissingDecisionStore(error) ? { kind: 'absent' } : { kind: 'lease-failed', reason: 'unreadable' };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(serialized);
    } catch {
      return { kind: 'malformed' };
    }
    const parsed = parseDecisionState(raw);
    if (parsed.kind !== 'valid') return parsed;
    return sameDecisionFeature(parsed.state.feature, this.feature) ? parsed : { kind: 'foreign-feature' };
  }

  private async atomicReplace(state: AcceptedWideningDecisionState): Promise<boolean> {
    const temporaryPath = `${this.path}.${randomUUID()}.tmp`;
    try {
      await guardReviewEvidenceWrite(
        this.projectRoot,
        async () => {
          await this.filesystem.mkdir(dirname(this.path));
          await this.filesystem.writeFile(temporaryPath, `${JSON.stringify(state)}\n`);
          await this.filesystem.rename(temporaryPath, this.path);
        },
        { slug: this.feature.feature },
      );
      return true;
    } catch {
      await this.filesystem.rm(temporaryPath).catch(() => undefined);
      return false;
    }
  }

  async read(): Promise<AcceptedWideningDecisionReadResult> {
    const acquired = await this.acquire();
    if (!('ok' in acquired)) return acquired;
    try {
      return await this.load();
    } finally {
      await acquired.release();
    }
  }

  /**
   * Replaces one verified v1 document with its complete v2 projection in one
   * atomic transition. Case snapshots are deliberately written by the caller
   * first, so a failed transition leaves only harmless source history behind.
   */
  async migrateLegacy(
    document: LegacyOverScopeDecisionDocument,
    decisions: readonly AcceptedWideningDecision[],
  ): Promise<AcceptedWideningLegacyMigrationResult> {
    const next = parseDecisionState({
      version: ACCEPTED_WIDENINGS_STORE_VERSION,
      feature: this.feature,
      decisions,
    });
    if (next.kind !== 'valid') return { ok: false, reason: 'malformed-state' };
    const acquired = await this.acquire();
    if (!('ok' in acquired)) return { ok: false, reason: acquired.reason };
    try {
      let serialized: string;
      try {
        serialized = await this.filesystem.readFile(this.path);
      } catch (error) {
        return isMissingDecisionStore(error)
          ? { ok: false, reason: 'legacy-changed' }
          : { ok: false, reason: 'unreadable' };
      }
      let raw: unknown;
      try {
        raw = JSON.parse(serialized);
      } catch {
        return { ok: false, reason: 'malformed-state' };
      }
      if (!isObjectRecord(raw)) return { ok: false, reason: 'malformed-state' };
      if (raw.version === 1) {
        if (
          !hasExactKeys(raw, ['version', 'decisions']) ||
          !Array.isArray(raw.decisions) ||
          !raw.decisions.every(isOverScopeDecision)
        )
          return { ok: false, reason: 'malformed-state' };
        if (legacyDocumentId(serialized) !== document.documentId) return { ok: false, reason: 'legacy-changed' };
        return (await this.atomicReplace(next.state))
          ? { ok: true, kind: 'migrated' }
          : { ok: false, reason: 'atomic-replace-failed' };
      }
      if (raw.version !== ACCEPTED_WIDENINGS_STORE_VERSION) return { ok: false, reason: 'unsupported-version' };
      const existing = parseDecisionState(raw);
      if (existing.kind !== 'valid') return { ok: false, reason: 'malformed-state' };
      if (!sameDecisionFeature(existing.state.feature, this.feature)) return { ok: false, reason: 'foreign-feature' };
      return JSON.stringify(existing.state.decisions) === JSON.stringify(next.state.decisions)
        ? { ok: true, kind: 'already-migrated' }
        : { ok: false, reason: 'legacy-changed' };
    } catch {
      return { ok: false, reason: 'lease-operation-failed' };
    } finally {
      await acquired.release();
    }
  }

  async append(input: unknown): Promise<AcceptedWideningDecisionAppendResult> {
    const parsedInput = parseDecisionInput(input);
    if (!parsedInput) return { ok: false, reason: 'invalid-decision' };
    const acquired = await this.acquire();
    if (!('ok' in acquired)) return { ok: false, reason: acquired.reason };
    try {
      const loaded = await this.load();
      if (loaded.kind === 'malformed') return { ok: false, reason: 'malformed-state' };
      if (loaded.kind === 'unsupported') return { ok: false, reason: 'unsupported-version' };
      if (loaded.kind === 'foreign-feature') return { ok: false, reason: 'foreign-feature' };
      if (loaded.kind === 'lease-failed') return { ok: false, reason: loaded.reason };
      const state =
        loaded.kind === 'absent'
          ? {
              version: ACCEPTED_WIDENINGS_STORE_VERSION,
              feature: this.feature,
              decisions: [] as readonly AcceptedWideningDecision[],
            }
          : loaded.state;
      // Policy is an automatic first pass, never a revision mechanism.  Keep
      // an operator choice effective even if a delayed policy worker replays.
      if (parsedInput.actor === 'policy') {
        const human = state.decisions.find(
          (decision) => decision.actor !== 'policy' && sameDecisionScope(decision, parsedInput),
        );
        if (human !== undefined) return { ok: true, decision: human };
      }
      const policyReplay =
        parsedInput.actor === 'policy'
          ? state.decisions.find(
              (decision): decision is AcceptedWideningPolicyDecision =>
                decision.actor === 'policy' &&
                decision.authority === parsedInput.authority &&
                decision.findingId === policyFindingIdentity(parsedInput.criterion, parsedInput.finding) &&
                decision.origin === parsedInput.origin &&
                decision.evidence.sourceId === parsedInput.evidence.sourceId &&
                decision.evidence.revision === parsedInput.evidence.revision &&
                decision.evidence.passage === parsedInput.evidence.passage &&
                decision.evidence.scope === parsedInput.evidence.scope &&
                // The case, source, offer and supersession references are part
                // of the reviewed outcome: a decision bound to another case is
                // a different decision even when its evidence is identical.
                decision.originalCaseId === parsedInput.originalCaseId &&
                decision.originalSource?.id === parsedInput.originalSource?.id &&
                decision.originalSource?.snapshot === parsedInput.originalSource?.snapshot &&
                decision.offerEntryId === parsedInput.offerEntryId &&
                decision.supersedes?.id === parsedInput.supersedes?.id &&
                decision.supersedes?.revision === parsedInput.supersedes?.revision,
            )
          : undefined;
      if (policyReplay !== undefined) return { ok: true, decision: policyReplay };
      // Pre-offer legacy clears have no offer entry. Their deterministic
      // source/case reference is their replay key; an exact replay is inert
      // while a different authority still requires an explicit revision.
      const legacyReplay =
        parsedInput.actor !== 'policy' && parsedInput.offerEntryId === undefined && parsedInput.supersedes === undefined
          ? state.decisions.find(
              (decision) =>
                decision.offerEntryId === undefined &&
                decision.criterion === parsedInput.criterion &&
                decision.authority === parsedInput.authority &&
                decision.rationale === parsedInput.rationale &&
                decision.operator === parsedInput.operator &&
                decision.originalCaseId === parsedInput.originalCaseId &&
                decision.originalSource?.id === parsedInput.originalSource?.id &&
                decision.originalSource?.snapshot === parsedInput.originalSource?.snapshot,
            )
          : undefined;
      if (legacyReplay !== undefined) return { ok: true, decision: legacyReplay };
      // A revision deliberately reuses the immutable offer entry.  It is not
      // an old-clear replay: supersession validation below must see it.
      const replay =
        parsedInput.actor === 'policy' || parsedInput.offerEntryId === undefined || parsedInput.supersedes !== undefined
          ? undefined
          : state.decisions.find((decision) => decision.offerEntryId === parsedInput.offerEntryId);
      // Policy decisions have a content-bound finding identity and evidence.
      // A different policy outcome for the same offer is not an old clear to
      // replay: it must continue into supersession validation below.
      if (replay !== undefined && parsedInput.actor !== 'policy') return { ok: true, decision: replay };
      const prior = state.decisions
        .filter((decision) =>
          parsedInput.actor === 'policy'
            ? sameDecisionCase(decision, parsedInput) &&
              decision.actor === 'policy' &&
              decision.findingId === policyFindingIdentity(parsedInput.criterion, parsedInput.finding)
            : sameDecisionScope(decision, parsedInput),
        )
        .at(-1);
      if (parsedInput.supersedes !== undefined) {
        // Re-capturing the same persisted revision (an unchanged HALT.cleared
        // read again) is a replay of the recorded supersession, not a new one.
        if (
          prior !== undefined &&
          prior.supersedes !== undefined &&
          prior.supersedes.id === parsedInput.supersedes.id &&
          prior.supersedes.revision === parsedInput.supersedes.revision &&
          prior.offerEntryId === parsedInput.offerEntryId &&
          prior.authority === parsedInput.authority
        )
          return { ok: true, decision: prior };
        if (
          !prior ||
          parsedInput.supersedes.id !== prior.id ||
          parsedInput.supersedes.revision !== prior.revision ||
          (prior.actor !== 'policy' &&
            parsedInput.originalSource !== undefined &&
            parsedInput.offerEntryId === undefined)
        ) {
          return { ok: false, reason: 'invalid-decision' };
        }
        if (parsedInput.authority === prior.authority) return { ok: true, decision: prior };
      } else if (prior !== undefined) {
        return { ok: false, reason: 'invalid-decision' };
      }
      const id = this.newDecisionId();
      if (
        !boundedDecisionString(id, MAX_DECISION_REFERENCE_LENGTH) ||
        state.decisions.some((decision) => decision.id === id)
      ) {
        return { ok: false, reason: 'invalid-decision' };
      }
      const revision = state.decisions.length + 1;
      const decision: AcceptedWideningDecision =
        parsedInput.actor === 'policy'
          ? {
              id,
              ...parsedInput,
              findingId: policyFindingIdentity(parsedInput.criterion, parsedInput.finding),
              revision,
            }
          : { id, ...parsedInput, revision };
      const nextState: AcceptedWideningDecisionState = { ...state, decisions: [...state.decisions, decision] };
      if (parseDecisionState(nextState).kind !== 'valid') return { ok: false, reason: 'invalid-decision' };
      return (await this.atomicReplace(nextState))
        ? { ok: true, decision }
        : { ok: false, reason: 'atomic-replace-failed' };
    } catch {
      return { ok: false, reason: 'lease-operation-failed' };
    } finally {
      await acquired.release();
    }
  }
}

function parseDecisionInput(value: unknown): ParsedDecisionInput | undefined {
  return parseDecisionRow(value, { stored: false });
}

export type IntentRelation = 'within' | 'outside-harmless' | 'outside-visible';

function isOverScopeDecision(value: unknown): value is LegacyOverScopeDecision {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.criterion === 'string' &&
    entry.criterion.trim().length > 0 &&
    typeof entry.summary === 'string' &&
    entry.summary.trim().length > 0 &&
    (entry.decision === 'accept' || entry.decision === 'refuse') &&
    typeof entry.rationale === 'string' &&
    entry.rationale.trim().length > 0 &&
    typeof entry.operator === 'string' &&
    entry.operator.trim().length > 0 &&
    typeof entry.decidedAt === 'string' &&
    entry.decidedAt.trim().length > 0
  );
}

function legacyDocumentId(serialized: string): string {
  return `legacy-document-${createHash('sha256').update(serialized).digest('hex')}`;
}

/**
 * Reads the retired authority document without re-binding it to a current
 * report. Corruption stays distinct from absence so migration never replaces
 * an unreadable source with an empty v2 authority history.
 */
export async function readLegacyOverScopeDecisionDocument(
  projectRoot: string,
): Promise<LegacyOverScopeDecisionReadResult> {
  let serialized: string;
  try {
    serialized = await readFile(join(projectRoot, ACCEPTED_WIDENINGS_PATH), 'utf8');
  } catch (error) {
    return isMissingDecisionStore(error) ? { kind: 'absent' } : { kind: 'unreadable' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    return { kind: 'malformed' };
  }
  if (!isObjectRecord(parsed)) return { kind: 'malformed' };
  if (parsed.version !== 1) return { kind: 'unsupported', version: parsed.version };
  if (
    !hasExactKeys(parsed, ['version', 'decisions']) ||
    !Array.isArray(parsed.decisions) ||
    parsed.decisions.length > MAX_DECISIONS ||
    !parsed.decisions.every(isOverScopeDecision)
  ) {
    return { kind: 'malformed' };
  }
  return {
    kind: 'legacy',
    document: { version: 1, documentId: legacyDocumentId(serialized), decisions: parsed.decisions },
  };
}

export interface OverScopeRenderableFinding {
  criterion: string;
  summary: string;
  relation: IntentRelation;
  /** A bounded engine explanation for why policy automation left this editable. */
  pendingReason?: string;
}

/** An editable operator offer reconstructed only from engine-persisted case state. */
export type OverScopePersistedOffer =
  | {
      readonly kind: 'pending';
      readonly criterion: string;
      readonly summary: string;
      readonly relation: 'outside-visible';
      readonly offerEntryId: string;
      readonly originalSource: AcceptedWideningOriginalSource;
      readonly originalCaseId: string;
      /** Presentation-only explanation retained when an offer is persisted. */
      readonly pendingReason?: string;
    }
  | {
      readonly kind: 'revise-decision';
      readonly criterion: string;
      readonly summary: string;
      readonly relation: 'outside-visible';
      readonly offerEntryId: string;
      readonly originalSource: AcceptedWideningOriginalSource;
      readonly originalCaseId: string;
      readonly pendingReason?: string;
      readonly priorDecision: AcceptedWideningDecisionReference;
    };

function isPersistedOffer(
  value: OverScopeRenderableFinding | OverScopePersistedOffer,
): value is OverScopePersistedOffer {
  return 'offerEntryId' in value;
}

/** Names the sanctioned clear: `halt clear` renames HALT to HALT.cleared, the only file the next lap harvests. */
// ai-conductor:session-command-context=operator-only
const OVER_SCOPE_CLEAR_INSTRUCTION =
  'run `ai-conductor halt clear --feature <slug> --rationale "<why>"`, which preserves this block for the next audit lap. Do not delete this file: deleting it discards every decision recorded here.';
// /ai-conductor:session-command-context

export function renderOverScopeDecisionBlock(
  undecided: readonly (OverScopeRenderableFinding | OverScopePersistedOffer)[],
  refused: readonly OverScopeRenderableFinding[] = [],
  defects: readonly { kind: string; criterion?: string; message?: string }[] = [],
): string {
  const parts: string[] = [];
  const editable = undecided.filter((finding) => finding.relation === 'outside-visible');
  const pending = editable.filter((finding) => !isPersistedOffer(finding) || finding.kind === 'pending');
  const revisions = editable.filter(
    (finding): finding is Extract<OverScopePersistedOffer, { kind: 'revise-decision' }> =>
      isPersistedOffer(finding) && finding.kind === 'revise-decision',
  );
  const renderOffer = (finding: OverScopeRenderableFinding | OverScopePersistedOffer) => {
    if (!isPersistedOffer(finding)) {
      return {
        criterion: finding.criterion,
        summary: finding.summary,
        relation: finding.relation,
        decision: 'pending',
      };
    }
    return {
      ...(finding.kind === 'revise-decision' ? { kind: 'revise-decision', priorDecision: finding.priorDecision } : {}),
      criterion: finding.criterion,
      summary: finding.summary,
      relation: finding.relation,
      offerEntryId: finding.offerEntryId,
      originalSource: finding.originalSource,
      originalCaseId: finding.originalCaseId,
      decision: 'pending',
    };
  };
  if (pending.length) {
    parts.push(`Blocking criteria awaiting a decision: ${pending.map((f) => f.criterion).join(', ')}.`);
    const explanations = pending.flatMap((finding) =>
      finding.pendingReason ? [`${finding.criterion}: ${finding.pendingReason}`] : [],
    );
    if (explanations.length) parts.push(`Policy authority pending: ${explanations.join(' ')}`);
    parts.push(
      `Edit each \`decision\` to \`accept\` or \`refuse\` with a \`rationale\`, then ${OVER_SCOPE_CLEAR_INSTRUCTION}`,
    );
    parts.push(`\`\`\`json over-scope-decisions\n${JSON.stringify(pending.map(renderOffer), null, 2)}\n\`\`\``);
  }
  if (revisions.length || refused.length) {
    parts.push(`Refused — rework required: ${[...revisions, ...refused].map((f) => f.criterion).join(', ')}.`);
  }
  if (revisions.length) {
    parts.push(
      `To revise a refusal, edit each \`decision\` to \`accept\` or \`refuse\` with a \`rationale\`; leaving \`decision\` as \`pending\` keeps the prior decision unchanged. Then ${OVER_SCOPE_CLEAR_INSTRUCTION}`,
    );
    parts.push(`\`\`\`json over-scope-decisions\n${JSON.stringify(revisions.map(renderOffer), null, 2)}\n\`\`\``);
  }
  if (defects.length)
    parts.push(
      `Unreadable scope decisions: ${defects.map((d) => (d.message ? `${d.kind} (${d.message})` : d.criterion ? `${d.kind} (${d.criterion})` : d.kind)).join(', ')}.`,
    );
  return parts.join('\n\n');
}
