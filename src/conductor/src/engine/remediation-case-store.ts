import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  createConductStateLease,
  type ConductStateLease,
  type ConductStateLeaseOptions,
} from './conduct-state-lease.js';
import { isBelowSeverityThreshold, type BuildReviewSeverity } from './build-review-domain.js';
import {
  parseRemediationCaseJudgementValue,
  type RemediationCaseConfidence,
  type RemediationCaseDisposition,
  type RemediationCaseEscalationOwner,
  type RemediationCaseJudgement,
  type RemediationCasePriority,
  type RemediationCaseRefutation,
  type RemediationCaseSourceOutcome,
} from './remediation-case-artifact.js';
import type { ConductorEvent } from '../types/events.js';
import { parseChildId, pipelinePathFor, type ChildId } from './child-context.js';

/** Envelope format. Feature identity deliberately retains its own version. */
const STORE_VERSION = 'v4' as const;
const PREVIOUS_STORE_VERSION = 'v3' as const;
const LEGACY_STORE_VERSION = 'v2' as const;
const OLDEST_STORE_VERSION = 'v1' as const;
const FEATURE_VERSION = 'v1' as const;
const MAX_REFERENCE_LENGTH = 256;
const MAX_TEXT_LENGTH = 8_000;
const MAX_CASES = 128;
const MAX_SOURCES_PER_CASE = 512;
const MAX_REFUTATION_ASSERTIONS = 16;
const MAX_REFUTATION_EVIDENCE_PER_ASSERTION = 8;

export interface RemediationCaseFeatureIdentity {
  readonly version: typeof FEATURE_VERSION;
  readonly repository: string;
  readonly feature: string;
}

export interface RemediationCaseSourceLink {
  readonly sourceId: string;
  readonly outcome: RemediationCaseSourceOutcome;
  readonly recordedAt: string;
}

export interface RemediationCaseOperatorAcceptance {
  readonly origins: readonly { readonly sourceId: string; readonly lapId: string }[];
}

export interface RemediationCaseOperatorResolution {
  readonly operator: string;
  readonly rationale: string;
  readonly resolvedAt: string;
}

export type RemediationCaseEffect =
  | { readonly kind: 'none' }
  | { readonly id: string; readonly kind: 'action'; readonly status: 'reserved' }
  | { readonly id: string; readonly kind: 'action'; readonly status: 'applied'; readonly workOrderId: string }
  | { readonly id: string; readonly kind: 'action'; readonly status: 'failed'; readonly diagnostic: string }
  | { readonly id: string; readonly kind: 'deferral'; readonly status: 'reserved' }
  | { readonly id: string; readonly kind: 'deferral'; readonly status: 'applied'; readonly issueUrl: string }
  /**
   * Issue filing is opt-in (`build_review.fileDeferredFindingIssues`). Off, a
   * deferral finalizes as recorded but unfiled; FINISH lists it in the PR body.
   */
  | {
      readonly id: string;
      readonly kind: 'deferral';
      readonly status: 'applied';
      readonly filing: 'unfiled';
      readonly title: string;
    }
  | { readonly id: string; readonly kind: 'deferral'; readonly status: 'failed'; readonly diagnostic: string };

export interface RemediationCaseRecord {
  readonly id: string;
  readonly domain: 'build_review';
  readonly disposition: RemediationCaseDisposition;
  readonly priority: RemediationCasePriority;
  readonly rationale: string;
  readonly confidence: RemediationCaseConfidence;
  readonly resolution: 'open' | 'resolved';
  readonly sources: readonly RemediationCaseSourceLink[];
  readonly effect: RemediationCaseEffect;
  /** Present only for a persisted `refute` disposition; parseState enforces the pairing. */
  readonly refutation?: RemediationCaseRefutation;
  /** Present only for a persisted decision-owner stop; it carries no external effect. */
  readonly escalation?: { readonly owner: RemediationCaseEscalationOwner };
  /** A blocked v2 consistency verdict, retained as the authoritative halt evidence. */
  readonly consistencyStop?: { readonly sourceIds: readonly string[]; readonly rationale: string };
  /** Advisory adjudication records the lowered severity, never an effect. */
  readonly adjudicatedSeverity?: import('./build-review-domain.js').BuildReviewSeverity;
  /** Prior cases that establish this case as a recurrence. */
  readonly recurrenceOf?: readonly string[];
  /** The sole successor that took ownership of an explicitly narrowed remainder. */
  readonly transferredTo?: string;
  /** Prior cases considered and retained as distinct from this case. */
  readonly distinctFrom?: readonly { readonly caseId: string; readonly reason: string }[];
  /** Operator acceptance retained independently from the autonomous disposition. */
  readonly operatorAcceptance?: RemediationCaseOperatorAcceptance;
  /** Operator resolution retained independently from the autonomous disposition. */
  readonly operatorResolution?: RemediationCaseOperatorResolution;
}

/** Immutable evidence captured for the finding that opened a PRD case. */
export interface RemediationCasePrdWideningOriginalSourceSnapshot {
  readonly sourceId: string;
  readonly snapshot: string;
}

/** A later PRD finding, retained as evidence instead of replacing the original. */
export interface RemediationCasePrdWideningCurrentSourceLink {
  readonly sourceId: string;
  readonly snapshot: string;
  readonly recordedAt: string;
}

/**
 * A reconciliation result relates findings only.  It intentionally contains
 * neither an operator decision nor a build-review effect/disposition.
 */
export type RemediationCasePrdWideningRelationship =
  | { readonly currentSourceId: string; readonly kind: 'same-case'; readonly caseId: string; readonly reason: string }
  | { readonly currentSourceId: string; readonly kind: 'different'; readonly reason: string }
  | {
      readonly currentSourceId: string;
      readonly kind: 'uncertain';
      readonly candidateCaseIds: readonly string[];
      readonly reason: string;
    };

/** Effect-free PRD widening history, separate from build-review case authority. */
export interface RemediationCasePrdWideningRecord {
  readonly id: string;
  readonly domain: 'prd_widening';
  /** Immutable criterion stamped with a modern editable offer; absent for legacy provenance. */
  readonly offeredCriterion?: string;
  readonly originalSources: readonly RemediationCasePrdWideningOriginalSourceSnapshot[];
  readonly currentSources: readonly RemediationCasePrdWideningCurrentSourceLink[];
  readonly relationships: readonly RemediationCasePrdWideningRelationship[];
  /** Complete engine-stamped source/code/decision/contract replay identity. */
  readonly reconciliationDigest?: string;
}

export type RemediationCaseAsBuiltRelation = 'same' | 'recurrence' | 'materially-changed' | 'new' | 'needs-human';

/** Kept structural so the durable case store does not depend on the verdict reader layer. */
export type RemediationCaseAsBuiltReference =
  | { readonly kind: 'adr-decision'; readonly stem: string; readonly decision: number }
  | { readonly kind: 'plan-task'; readonly taskId: string };

export interface RemediationCaseAsBuiltSource {
  readonly findingId: string;
  readonly attemptId: string;
  readonly class: 'REMEDIABLE' | 'DESIGN';
  readonly reference?: RemediationCaseAsBuiltReference;
  readonly summary: string;
  readonly relation: RemediationCaseAsBuiltRelation;
  readonly reason: string;
  readonly priorCaseId?: string;
}

/** Effect-free as-built history, separate from all gate authority. */
export interface RemediationCaseAsBuiltRecord {
  readonly id: string;
  readonly domain: 'as_built';
  readonly sources: readonly RemediationCaseAsBuiltSource[];
  readonly status: 'open' | 'resolved' | 'needs-human';
  readonly repairTaskIds: readonly string[];
  readonly changedFrom?: string;
  readonly recurrenceCount: number;
}

/** The tagged case-record vocabulary for the version-two shared envelope. */
export type RemediationCaseDomainRecord =
  RemediationCaseRecord | RemediationCasePrdWideningRecord | RemediationCaseAsBuiltRecord;

/** One source link and the case whose disposition and effect govern it. */
export interface CurrentBuildReviewSourceLink {
  readonly record: RemediationCaseRecord;
  readonly link: RemediationCaseSourceLink;
}

/** Resolved severity policy for one rubric. Absent severity admits no advisory settlement. */
export interface BuildReviewSeverityThresholdPolicy {
  readonly min_severity?: BuildReviewSeverity;
}

/** Projects resolved severity floors into the policy shape case settlement reads. */
export function buildReviewSeverityThresholdPolicies(
  thresholds: Readonly<Partial<Record<string, BuildReviewSeverity>>>,
): Readonly<Partial<Record<string, BuildReviewSeverityThresholdPolicy>>> {
  return Object.fromEntries(Object.entries(thresholds).map(([rubric, min_severity]) => [rubric, { min_severity }]));
}

/**
 * Select the single current link for every rubric-namespaced source. Open
 * cases take precedence over resolved history; otherwise the latest recorded
 * link wins, with later store order resolving an equal timestamp.
 */
export function currentBuildReviewSourceLinks(
  cases: readonly RemediationCaseRecord[],
): ReadonlyMap<string, CurrentBuildReviewSourceLink> {
  const current = new Map<string, CurrentBuildReviewSourceLink>();
  for (const record of cases) {
    for (const link of record.sources) {
      const prior = current.get(link.sourceId);
      if (
        !prior ||
        (prior.record.resolution === 'resolved' &&
          (record.resolution === 'open' || Date.parse(link.recordedAt) >= Date.parse(prior.link.recordedAt)))
      ) {
        current.set(link.sourceId, { record, link });
      }
    }
  }
  return current;
}

/**
 * Resolve a transfer binding to its current owner. A transferred row is
 * historical evidence, not a recurrence owner; retries may still name it
 * after more than one narrowing lap.
 */
export function currentTransferredBuildReviewSuccessor(
  cases: readonly RemediationCaseRecord[],
  predecessorId: string,
): RemediationCaseRecord | undefined {
  const byId = new Map(cases.map((record) => [record.id, record]));
  let current = byId.get(predecessorId);
  const visited = new Set<string>();
  while (current?.transferredTo !== undefined && !visited.has(current.id)) {
    visited.add(current.id);
    current = byId.get(current.transferredTo);
  }
  return current?.id === predecessorId ? undefined : current;
}

/**
 * Recognize the durable successor that an exact transfer retry must reuse.
 * This is shared by preflight and the store lease so a replay is never capped
 * in one place and admitted in the other.
 */
export function transferredBuildReviewReplay(
  cases: readonly RemediationCaseRecord[],
  predecessorId: string,
  sources: readonly Pick<RemediationCaseSourceLink, 'sourceId' | 'outcome'>[],
): RemediationCaseRecord | undefined {
  const successor = currentTransferredBuildReviewSuccessor(cases, predecessorId);
  if (
    successor?.resolution !== 'open' ||
    successor.disposition !== 'act' ||
    successor.sources.length !== sources.length ||
    !sources.every((source) =>
      successor.sources.some((link) => link.sourceId === source.sourceId && link.outcome === source.outcome),
    )
  )
    return undefined;
  return successor;
}

/** A recurrence lineage may consume no more than three applied BUILD attempts. */
export const BUILD_REVIEW_RECURRENCE_ATTEMPT_LIMIT = 3;

export interface BuildReviewRecurrenceDeclaration {
  readonly caseId: string;
  readonly reason: string;
}

export interface BuildReviewRecurrenceClassification {
  readonly recurrenceOf: readonly string[];
  readonly distinctFrom: readonly BuildReviewRecurrenceDeclaration[];
}

/**
 * Classify the resolved action cases that authoritatively own a new row's
 * sources. A judge declaration is retained only when it names one of those
 * owners; the remaining owners establish the recurrence.
 */
export function classifyBuildReviewRecurrence(
  cases: readonly RemediationCaseRecord[],
  sourceIds: readonly string[],
  declared: readonly BuildReviewRecurrenceDeclaration[],
): BuildReviewRecurrenceClassification {
  const owners: string[] = [];
  const ownerIds = new Set<string>();
  // Transferred predecessors retain their original links for auditability, but
  // their successor owns any recurrence decision. Do not let historical links
  // re-enter exact-source ownership beside that successor.
  const sourceLinks = currentBuildReviewSourceLinks(cases.filter((record) => record.transferredTo === undefined));
  for (const sourceId of sourceIds) {
    const source = sourceLinks.get(sourceId);
    if (
      source?.record.resolution !== 'resolved' ||
      source.record.disposition !== 'act' ||
      ownerIds.has(source.record.id)
    )
      continue;
    ownerIds.add(source.record.id);
    owners.push(source.record.id);
  }

  const declarationsByOwner = new Map<string, BuildReviewRecurrenceDeclaration>();
  for (const declaration of declared) {
    if (ownerIds.has(declaration.caseId) && !declarationsByOwner.has(declaration.caseId)) {
      declarationsByOwner.set(declaration.caseId, declaration);
    }
  }
  return {
    recurrenceOf: owners.filter((caseId) => !declarationsByOwner.has(caseId)),
    distinctFrom: owners.flatMap((caseId) => {
      const declaration = declarationsByOwner.get(caseId);
      return declaration === undefined ? [] : [declaration];
    }),
  };
}

export interface BuildReviewRecurrenceLineage {
  readonly caseIds: readonly string[];
  readonly appliedAttempts: number;
}

/**
 * Returns the sole former owner of a transferred successor.  A transfer is a
 * one-to-one identity, not merely one of several recurrence edges: consumers
 * that deliver retry grants and suppress the ordinary application event must
 * make exactly the same decision as persistence validation.
 */
export function transferredPredecessorId(
  cases: readonly RemediationCaseRecord[],
  successor: RemediationCaseRecord,
): string | undefined {
  const predecessors = cases.filter((record) => record.transferredTo === successor.id);
  if (predecessors.length !== 1) return undefined;
  const predecessorId = predecessors[0]!.id;
  // A transfer carries every recurrence owner needed to account for the
  // successor's sources. Its identifying edge is the predecessor's durable
  // `transferredTo` link, while this membership check keeps that edge
  // reciprocal without requiring it to be the successor's only ancestry.
  return successor.recurrenceOf?.includes(predecessorId) === true ? predecessorId : undefined;
}

/** Walk recurrence ancestry once per case and count applied action attempts. */
export function buildReviewRecurrenceLineage(
  cases: readonly RemediationCaseRecord[],
  caseIds: readonly string[],
): BuildReviewRecurrenceLineage {
  const records = new Map(cases.map((record) => [record.id, record]));
  const visited = new Set<string>();
  const lineage: string[] = [];
  let appliedAttempts = 0;
  const visit = (caseId: string): void => {
    if (visited.has(caseId)) return;
    visited.add(caseId);
    const record = records.get(caseId);
    if (record === undefined) return;
    for (const predecessor of record.recurrenceOf ?? []) visit(predecessor);
    lineage.push(record.id);
    if (record.disposition === 'act' && record.effect.kind === 'action' && record.effect.status === 'applied') {
      appliedAttempts += 1;
    }
  };
  for (const caseId of caseIds) visit(caseId);
  return { caseIds: lineage, appliedAttempts };
}

/**
 * Rubric-namespaced source ids (`<rubric>:<findingId>`) that a finalized case
 * durably settles. Each source is read through its authoritative link: a
 * finalized non-action case settles it; a resolved, applied action case
 * settles only a `merged` link. The adjudication coordinator and the effective
 * build_review verdict both read settlement through this predicate, so a lap
 * the coordinator settles is never re-selected by the completion check.
 */
export function finalizedBuildReviewSourceIds(
  cases: readonly RemediationCaseRecord[],
  thresholdPolicies: Readonly<Partial<Record<string, BuildReviewSeverityThresholdPolicy>>>,
): ReadonlySet<string> {
  return new Set(
    [...currentBuildReviewSourceLinks(cases)].flatMap(([sourceId, { record, link }]) =>
      record.operatorResolution !== undefined
        ? [sourceId]
        : link.outcome === 'carried'
          ? [sourceId]
          : record.disposition === 'advisory'
            ? record.adjudicatedSeverity !== undefined &&
              sourceId.includes(':') &&
              (() => {
                const rubric = sourceId.slice(0, sourceId.indexOf(':'));
                const threshold = thresholdPolicies[rubric]?.min_severity;
                return threshold !== undefined && isBelowSeverityThreshold(record.adjudicatedSeverity, threshold);
              })()
              ? [sourceId]
              : []
            : record.disposition === 'refute' && (record.effect.kind === 'none' || record.effect.status === 'applied')
              ? [sourceId]
              : record.disposition !== 'act' && (record.effect.kind === 'none' || record.effect.status === 'applied')
                ? [sourceId]
                : record.resolution === 'resolved' &&
                    record.effect.kind !== 'none' &&
                    record.effect.status === 'applied' &&
                    link.outcome === 'merged'
                  ? [sourceId]
                  : [],
    ),
  );
}

/** Return only autonomous BUILD-review records from the shared domain vocabulary. */
export function selectBuildReviewRemediationCases(
  records: readonly RemediationCaseDomainRecord[],
): readonly RemediationCaseRecord[] {
  return records.filter((record): record is RemediationCaseRecord => record.domain === 'build_review');
}

/** Return only effect-free PRD widening records from the shared domain vocabulary. */
export function selectPrdWideningRemediationCases(
  records: readonly RemediationCaseDomainRecord[],
): readonly RemediationCasePrdWideningRecord[] {
  return records.filter((record): record is RemediationCasePrdWideningRecord => record.domain === 'prd_widening');
}

/** Return only effect-free as-built records from the shared domain vocabulary. */
export function selectAsBuiltRemediationCases(
  records: readonly RemediationCaseDomainRecord[],
): readonly RemediationCaseAsBuiltRecord[] {
  return records.filter((record): record is RemediationCaseAsBuiltRecord => record.domain === 'as_built');
}

/** Read PRD-widening history without coupling consumers to the envelope revision. */
export function prdWideningCasesForState(
  state: RemediationCaseStoreState,
): readonly RemediationCasePrdWideningRecord[] {
  return state.version === OLDEST_STORE_VERSION ? [] : state.prdWideningCases;
}

/** Read as-built history without coupling consumers to the envelope revision. */
export function asBuiltCasesForState(state: RemediationCaseStoreState): readonly RemediationCaseAsBuiltRecord[] {
  return state.version === STORE_VERSION ? state.asBuiltCases : [];
}

/**
 * Replace PRD-widening state while preserving the current envelope and, in
 * v3 and v4, the independently-owned event outbox.
 */
export function withPrdWideningCases(
  state: RemediationCaseStoreState,
  prdWideningCases: readonly RemediationCasePrdWideningRecord[],
): RemediationCaseStoreState {
  if (state.version === STORE_VERSION || state.version === PREVIOUS_STORE_VERSION)
    return { ...state, prdWideningCases };
  return {
    version: LEGACY_STORE_VERSION,
    feature: state.feature,
    cases: state.cases,
    prdWideningCases,
    suppressions: state.suppressions ?? [],
  };
}

/** Engine-owned history of a sub-floor finding; never operator authority. */
export type RemediationCaseSuppressionEntry =
  | {
      readonly kind: 'confidence';
      readonly findingId: string;
      readonly rubric: string;
      readonly summary: string;
      readonly confidence: number;
      readonly floor: number;
      readonly lastSeenLap: string;
    }
  | {
      readonly kind: 'severity';
      readonly findingId: string;
      readonly rubric: string;
      readonly summary: string;
      readonly severity: import('./build-review-domain.js').BuildReviewSeverity;
      readonly threshold: import('./build-review-domain.js').BuildReviewSeverity;
      readonly lastSeenLap: string;
    };

/** Predecessor state accepted at the mutation boundary and upgraded before write. */
export interface RemediationCaseStoreV1State {
  readonly version: typeof OLDEST_STORE_VERSION;
  readonly feature: RemediationCaseFeatureIdentity;
  readonly cases: readonly RemediationCaseRecord[];
  readonly suppressions?: readonly RemediationCaseSuppressionEntry[];
}

/** Legacy shared envelope retained for restart-safe migration. */
export interface RemediationCaseStoreV2State {
  readonly version: typeof LEGACY_STORE_VERSION;
  readonly feature: RemediationCaseFeatureIdentity;
  /** Existing autonomous build-review history. */
  readonly cases: readonly RemediationCaseRecord[];
  /** Effect-free PRD widening history, independent of build-review authority. */
  readonly prdWideningCases: readonly RemediationCasePrdWideningRecord[];
  readonly suppressions: readonly RemediationCaseSuppressionEntry[];
}

type RemediationCaseOutboxEvent = Extract<
  ConductorEvent,
  {
    type:
      | 'build_review_acceptance_carried'
      | 'remediation_case_operator_resolved'
      | 'remediation_case_reconciled'
      | 'remediation_effect_applied'
      | 'as_built_finding_reconciled';
  }
>;

/** Durable event handoff paired atomically with version-three case state. */
export interface RemediationCaseOutboxEntry {
  readonly eventId: string;
  readonly occurredAt: string;
  readonly event: RemediationCaseOutboxEvent;
}

/** Version-three shared envelope retained for restart-safe migration. */
export interface RemediationCaseStoreV3State {
  readonly version: typeof PREVIOUS_STORE_VERSION;
  readonly feature: RemediationCaseFeatureIdentity;
  /** Existing autonomous build-review history. */
  readonly cases: readonly RemediationCaseRecord[];
  /** Effect-free PRD widening history, independent of build-review authority. */
  readonly prdWideningCases: readonly RemediationCasePrdWideningRecord[];
  readonly suppressions: readonly RemediationCaseSuppressionEntry[];
  readonly outbox: readonly RemediationCaseOutboxEntry[];
}

/** Current shared envelope. */
export interface RemediationCaseStoreV4State {
  readonly version: typeof STORE_VERSION;
  readonly feature: RemediationCaseFeatureIdentity;
  readonly cases: readonly RemediationCaseRecord[];
  readonly prdWideningCases: readonly RemediationCasePrdWideningRecord[];
  readonly asBuiltCases: readonly RemediationCaseAsBuiltRecord[];
  readonly suppressions: readonly RemediationCaseSuppressionEntry[];
  readonly outbox: readonly RemediationCaseOutboxEntry[];
  /** A halted semantic-review batch; retained so authorization can be fenced after restart. */
  readonly pendingBuildReviewBatch?: PendingBuildReviewBatch;
}

/**
 * The durable authority for one halted build-review batch.  The HALT text only
 * names `id`; clearance, resumption, and replay all read this record.
 */
export interface PendingBuildReviewBatch {
  /** Opaque per-halt identity; a clearance of an earlier halt never matches a later one. */
  readonly id: string;
  readonly feature: string;
  readonly child?: ChildId;
  readonly lapId: string;
  readonly aggregateDigest: string;
  readonly treeHash: string;
  readonly planDigest: string;
  /** HEAD before the halt record was committed; absent legacy evidence cannot be replayed across a tree change. */
  readonly headSha?: string;
  /** Frozen reviewed source identities; the current lap must still name exactly these sources. */
  readonly reviewSourceIds?: readonly string[];
  /** Every source named by the stop. */
  readonly stoppedSourceIds: readonly string[];
  /** Each stop's durable owner and its graph reference. */
  readonly stops: readonly {
    readonly caseId: string;
    readonly caseRef: string;
    readonly sourceIds: readonly string[];
  }[];
  /** The validated, admitted graph, replayed on resume without another judge. */
  readonly graph: RemediationCaseJudgement;
  /** The ready selection once a partial order was reserved, so a restart restores the same order. */
  readonly dispatchedCaseRefs?: readonly string[];
  /** BUILD-attempt evidence for held cases that a narrower work order would otherwise overwrite. */
  readonly retainedAttemptedCaseIds?: readonly string[];
}

/** Held attempt evidence is unioned into every later adjudication and settlement read. */
export function retainedBuildReviewAttemptedCaseIds(state: RemediationCaseStoreState): readonly string[] {
  return state.version === STORE_VERSION ? (state.pendingBuildReviewBatch?.retainedAttemptedCaseIds ?? []) : [];
}

export type RemediationCaseStoreState =
  RemediationCaseStoreV1State | RemediationCaseStoreV2State | RemediationCaseStoreV3State | RemediationCaseStoreV4State;

/** Upgrade once at the mutation seam and atomically retain an occurrence for delivery. */
export function appendRemediationCaseOutbox(
  state: RemediationCaseStoreState,
  entry: RemediationCaseOutboxEntry,
): RemediationCaseStoreV4State {
  if (state.version === STORE_VERSION) return { ...state, outbox: [...state.outbox, entry] };
  return {
    version: STORE_VERSION,
    feature: state.feature,
    cases: state.cases,
    prdWideningCases: state.version === OLDEST_STORE_VERSION ? [] : state.prdWideningCases,
    asBuiltCases: [],
    suppressions: state.suppressions ?? [],
    outbox:
      state.version === OLDEST_STORE_VERSION || state.version === LEGACY_STORE_VERSION
        ? [entry]
        : [...state.outbox, entry],
  };
}

export interface RemediationCaseStoreFilesystem {
  readFile(path: string): Promise<string>;
  mkdir(path: string): Promise<void>;
  writeFile(path: string, contents: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string): Promise<void>;
}

export interface RemediationCaseStoreOptions {
  readonly filesystem?: RemediationCaseStoreFilesystem;
  readonly lock?: ConductStateLease;
  readonly leaseOptions?: ConductStateLeaseOptions;
  /** Active stacked BUILD child; omitted preserves the feature-wide flat store. */
  readonly child?: ChildId;
}

export type RemediationCaseStoreFailureReason =
  | 'unreadable'
  | 'malformed-json'
  | 'unknown-version'
  | 'foreign-feature'
  | 'foreign-domain'
  | 'malformed-state'
  | 'lock-timeout'
  | 'lock-failed'
  | 'atomic-replace-failed'
  | 'lease-operation-failed'
  | 'rejected-transition';

/** The invariant that refused a proposed next case-store state. */
export interface RemediationCaseTransitionViolation {
  readonly invariant:
    | 'source-linked-by-multiple-cases'
    | 'duplicate-case-id'
    | 'duplicate-effect-id'
    | 'dangling-transfer-target'
    | 'transfer-cycle'
    | 'duplicate-transfer-owner'
    | 'missing-transfer-backlink'
    | 'invalid-next-state';
  readonly caseIds: readonly string[];
  readonly sourceIds: readonly string[];
}

export type RemediationCaseStoreReadResult =
  | { readonly ok: true; readonly state: RemediationCaseStoreState }
  | { readonly ok: false; readonly reason: RemediationCaseStoreFailureReason };

/** Durable feature discovery for restart recovery, with absence kept distinct from corruption. */
export type RemediationCaseStoreFeatureReadResult =
  | { readonly ok: true; readonly feature: RemediationCaseFeatureIdentity | undefined }
  | { readonly ok: false; readonly reason: RemediationCaseStoreFailureReason };

/** The atomic-write outcome of the one leased transition seam, `mutate`. */
export type RemediationCaseStoreReplaceResult =
  | { readonly ok: true; readonly state: RemediationCaseStoreState }
  | { readonly ok: false; readonly reason: RemediationCaseStoreFailureReason };

/** A leased read/modify/write operation may decline to replace state. */
export interface RemediationCaseStoreMutation<Value> {
  readonly value: Value;
  readonly nextState?: RemediationCaseStoreState;
}

export type RemediationCaseStoreMutationResult<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly reason: Exclude<RemediationCaseStoreFailureReason, 'rejected-transition'> }
  | {
      readonly ok: false;
      readonly reason: 'rejected-transition';
      readonly violation?: RemediationCaseTransitionViolation;
    };

export type RemediationCaseOperatorResolutionResult =
  | { readonly kind: 'resolved'; readonly record: RemediationCaseRecord }
  | { readonly kind: 'unknown-case' }
  | { readonly kind: 'already-resolved' };

const defaultFilesystem: RemediationCaseStoreFilesystem = {
  readFile: (path) => readFile(path, 'utf8'),
  mkdir: (path) => mkdir(path, { recursive: true }).then(() => undefined),
  writeFile: (path, contents) => writeFile(path, contents, 'utf8').then(() => undefined),
  rename: (from, to) => rename(from, to).then(() => undefined),
  rm: (path) => rm(path, { force: true }).then(() => undefined),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}

function boundedString(value: unknown, maxLength = MAX_TEXT_LENGTH): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

function validTimestamp(value: unknown): value is string {
  return boundedString(value, MAX_REFERENCE_LENGTH) && !Number.isNaN(Date.parse(value));
}

function oneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && values.includes(value as T);
}

function parseFeature(value: unknown): RemediationCaseFeatureIdentity | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['version', 'repository', 'feature']) ||
    value.version !== FEATURE_VERSION ||
    !boundedString(value.repository, MAX_REFERENCE_LENGTH) ||
    !boundedString(value.feature, MAX_REFERENCE_LENGTH)
  )
    return undefined;
  return { version: FEATURE_VERSION, repository: value.repository, feature: value.feature };
}

function sameFeature(left: RemediationCaseFeatureIdentity, right: RemediationCaseFeatureIdentity): boolean {
  return left.version === right.version && left.repository === right.repository && left.feature === right.feature;
}

function parseSourceLink(value: unknown): RemediationCaseSourceLink | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['sourceId', 'outcome', 'recordedAt']) ||
    !boundedString(value.sourceId, MAX_REFERENCE_LENGTH) ||
    !validTimestamp(value.recordedAt) ||
    !oneOf(value.outcome, [
      'acted',
      'deferred',
      'rejected',
      'refuted',
      'advisory',
      'merged',
      'carried',
      'escalate',
    ] as const)
  )
    return undefined;
  return { sourceId: value.sourceId, outcome: value.outcome, recordedAt: value.recordedAt };
}

function parseEffect(value: unknown, disposition: RemediationCaseDisposition): RemediationCaseEffect | undefined {
  if (!isRecord(value)) return undefined;
  if (
    disposition === 'reject' ||
    disposition === 'advisory' ||
    disposition === 'escalate' ||
    (disposition === 'refute' && exactKeys(value, ['kind']) && value.kind === 'none')
  ) {
    return exactKeys(value, ['kind']) && value.kind === 'none' ? { kind: 'none' } : undefined;
  }
  const expectedKind = disposition === 'act' ? 'action' : 'deferral';
  if (!boundedString(value.id, MAX_REFERENCE_LENGTH) || value.kind !== expectedKind) return undefined;
  if (value.status === 'reserved' && exactKeys(value, ['id', 'kind', 'status'])) {
    return expectedKind === 'action'
      ? { id: value.id, kind: 'action', status: 'reserved' }
      : { id: value.id, kind: 'deferral', status: 'reserved' };
  }
  if (
    value.status === 'failed' &&
    exactKeys(value, ['id', 'kind', 'status', 'diagnostic']) &&
    boundedString(value.diagnostic)
  ) {
    return expectedKind === 'action'
      ? { id: value.id, kind: 'action', status: 'failed', diagnostic: value.diagnostic }
      : { id: value.id, kind: 'deferral', status: 'failed', diagnostic: value.diagnostic };
  }
  if (
    expectedKind === 'action' &&
    value.status === 'applied' &&
    exactKeys(value, ['id', 'kind', 'status', 'workOrderId']) &&
    boundedString(value.workOrderId, MAX_REFERENCE_LENGTH)
  ) {
    return { id: value.id, kind: 'action', status: 'applied', workOrderId: value.workOrderId };
  }
  if (
    expectedKind === 'deferral' &&
    value.status === 'applied' &&
    exactKeys(value, ['id', 'kind', 'status', 'issueUrl']) &&
    boundedString(value.issueUrl, MAX_TEXT_LENGTH)
  ) {
    return { id: value.id, kind: 'deferral', status: 'applied', issueUrl: value.issueUrl };
  }
  if (
    expectedKind === 'deferral' &&
    value.status === 'applied' &&
    exactKeys(value, ['id', 'kind', 'status', 'filing', 'title']) &&
    value.filing === 'unfiled' &&
    boundedString(value.title, MAX_TEXT_LENGTH)
  ) {
    return { id: value.id, kind: 'deferral', status: 'applied', filing: 'unfiled', title: value.title };
  }
  return undefined;
}

function parseRefutation(value: unknown): RemediationCaseRefutation | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['claim', 'assertions']) ||
    !boundedString(value.claim) ||
    !Array.isArray(value.assertions) ||
    value.assertions.length === 0 ||
    value.assertions.length > MAX_REFUTATION_ASSERTIONS
  )
    return undefined;
  const assertions = value.assertions.map((assertion) => {
    if (
      !isRecord(assertion) ||
      !exactKeys(assertion, ['assertion', 'verdict', 'evidence']) ||
      !boundedString(assertion.assertion) ||
      !oneOf(assertion.verdict, ['refuted', 'upheld'] as const) ||
      !Array.isArray(assertion.evidence) ||
      assertion.evidence.length === 0 ||
      assertion.evidence.length > MAX_REFUTATION_EVIDENCE_PER_ASSERTION
    )
      return undefined;
    const evidence = assertion.evidence.map((entry) => {
      if (
        !isRecord(entry) ||
        !exactKeys(entry, ['path', 'excerpt']) ||
        !boundedString(entry.path, MAX_REFERENCE_LENGTH) ||
        !boundedString(entry.excerpt)
      )
        return undefined;
      return { path: entry.path, excerpt: entry.excerpt };
    });
    return evidence.some((entry) => entry === undefined)
      ? undefined
      : {
          assertion: assertion.assertion,
          verdict: assertion.verdict,
          evidence: evidence as { path: string; excerpt: string }[],
        };
  });
  return assertions.some((assertion) => assertion === undefined)
    ? undefined
    : { claim: value.claim, assertions: assertions as RemediationCaseRefutation['assertions'] };
}

function parseOperatorAcceptance(value: unknown): RemediationCaseOperatorAcceptance | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['origins']) ||
    !Array.isArray(value.origins) ||
    value.origins.length > MAX_SOURCES_PER_CASE
  )
    return undefined;
  const origins = value.origins.map((origin) => {
    if (
      !isRecord(origin) ||
      !exactKeys(origin, ['sourceId', 'lapId']) ||
      !boundedString(origin.sourceId, MAX_REFERENCE_LENGTH) ||
      !boundedString(origin.lapId, MAX_REFERENCE_LENGTH)
    )
      return undefined;
    return { sourceId: origin.sourceId, lapId: origin.lapId };
  });
  return origins.some((origin) => origin === undefined)
    ? undefined
    : { origins: origins as { sourceId: string; lapId: string }[] };
}

function parseOperatorResolution(value: unknown): RemediationCaseOperatorResolution | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['operator', 'rationale', 'resolvedAt']) ||
    !boundedString(value.operator, MAX_REFERENCE_LENGTH) ||
    !boundedString(value.rationale) ||
    !validTimestamp(value.resolvedAt)
  )
    return undefined;
  return { operator: value.operator, rationale: value.rationale, resolvedAt: value.resolvedAt };
}

function parseRecurrenceOf(value: unknown, caseId: string): readonly string[] | undefined {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_SOURCES_PER_CASE ||
    !value.every((priorCaseId) => boundedString(priorCaseId, MAX_REFERENCE_LENGTH) && priorCaseId !== caseId)
  )
    return undefined;
  return value;
}

function parseDistinctFrom(
  value: unknown,
  caseId: string,
): readonly { readonly caseId: string; readonly reason: string }[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES_PER_CASE) return undefined;
  const distinctions = value.map((distinction) => {
    if (
      !isRecord(distinction) ||
      !exactKeys(distinction, ['caseId', 'reason']) ||
      !boundedString(distinction.caseId, MAX_REFERENCE_LENGTH) ||
      distinction.caseId === caseId ||
      !boundedString(distinction.reason)
    )
      return undefined;
    return { caseId: distinction.caseId, reason: distinction.reason };
  });
  return distinctions.some((distinction) => distinction === undefined)
    ? undefined
    : (distinctions as { caseId: string; reason: string }[]);
}

function parseCase(
  value: unknown,
):
  | { readonly ok: true; readonly record: RemediationCaseRecord }
  | { readonly ok: false; readonly reason: 'foreign-domain' | 'malformed-state' } {
  if (!isRecord(value)) return { ok: false, reason: 'malformed-state' };
  const optionalOperatorKeys = [
    ...(Object.hasOwn(value, 'operatorAcceptance') ? ['operatorAcceptance'] : []),
    ...(Object.hasOwn(value, 'operatorResolution') ? ['operatorResolution'] : []),
  ];
  const optionalRelationshipKeys = [
    ...(Object.hasOwn(value, 'recurrenceOf') ? ['recurrenceOf'] : []),
    ...(Object.hasOwn(value, 'transferredTo') ? ['transferredTo'] : []),
    ...(Object.hasOwn(value, 'distinctFrom') ? ['distinctFrom'] : []),
  ];
  const expectedKeys =
    value.disposition === 'refute'
      ? [
          'id',
          'domain',
          'disposition',
          'priority',
          'rationale',
          'confidence',
          'resolution',
          'sources',
          'effect',
          'refutation',
          ...optionalRelationshipKeys,
          ...optionalOperatorKeys,
        ]
      : value.disposition === 'escalate'
        ? [
            'id',
            'domain',
            'disposition',
            'priority',
            'rationale',
            'confidence',
            'resolution',
            'sources',
            'effect',
            ...(Object.hasOwn(value, 'escalation') ? ['escalation'] : []),
            ...(Object.hasOwn(value, 'consistencyStop') ? ['consistencyStop'] : []),
            ...optionalRelationshipKeys,
            ...optionalOperatorKeys,
          ]
        : value.disposition === 'advisory'
          ? [
              'id',
              'domain',
              'disposition',
              'priority',
              'rationale',
              'confidence',
              'resolution',
              'sources',
              'effect',
              'adjudicatedSeverity',
              ...optionalRelationshipKeys,
              ...optionalOperatorKeys,
            ]
          : [
              'id',
              'domain',
              'disposition',
              'priority',
              'rationale',
              'confidence',
              'resolution',
              'sources',
              'effect',
              ...optionalRelationshipKeys,
              ...optionalOperatorKeys,
            ];
  if (!exactKeys(value, expectedKeys)) return { ok: false, reason: 'malformed-state' };
  if (value.domain !== 'build_review') return { ok: false, reason: 'foreign-domain' };
  if (
    !boundedString(value.id, MAX_REFERENCE_LENGTH) ||
    !oneOf(value.disposition, ['act', 'defer', 'reject', 'refute', 'advisory', 'escalate'] as const) ||
    !oneOf(value.priority, ['critical', 'high', 'medium', 'low'] as const) ||
    !boundedString(value.rationale) ||
    !oneOf(value.confidence, ['high', 'medium', 'low'] as const) ||
    !oneOf(value.resolution, ['open', 'resolved'] as const) ||
    !Array.isArray(value.sources) ||
    value.sources.length === 0 ||
    value.sources.length > MAX_SOURCES_PER_CASE
  )
    return { ok: false, reason: 'malformed-state' };
  const sources = value.sources.map(parseSourceLink);
  const effect = parseEffect(value.effect, value.disposition);
  const refutation = value.disposition === 'refute' ? parseRefutation(value.refutation) : undefined;
  const escalation =
    value.disposition === 'escalate' &&
    isRecord(value.escalation) &&
    exactKeys(value.escalation, ['owner']) &&
    oneOf(value.escalation.owner, ['product', 'plan', 'architecture'] as const)
      ? { owner: value.escalation.owner }
      : undefined;
  const consistencyStop =
    value.disposition === 'escalate' &&
    isRecord(value.consistencyStop) &&
    exactKeys(value.consistencyStop, ['sourceIds', 'rationale']) &&
    Array.isArray(value.consistencyStop.sourceIds) &&
    value.consistencyStop.sourceIds.length > 0 &&
    value.consistencyStop.sourceIds.length <= MAX_SOURCES_PER_CASE &&
    value.consistencyStop.sourceIds.every((sourceId) => boundedString(sourceId, MAX_REFERENCE_LENGTH)) &&
    boundedString(value.consistencyStop.rationale)
      ? { sourceIds: value.consistencyStop.sourceIds, rationale: value.consistencyStop.rationale }
      : undefined;
  const adjudicatedSeverity =
    value.disposition === 'advisory' &&
    (value.adjudicatedSeverity === 'critical' ||
      value.adjudicatedSeverity === 'major' ||
      value.adjudicatedSeverity === 'minor' ||
      value.adjudicatedSeverity === 'nit')
      ? value.adjudicatedSeverity
      : undefined;
  const recurrenceOf = Object.hasOwn(value, 'recurrenceOf')
    ? parseRecurrenceOf(value.recurrenceOf, value.id)
    : undefined;
  const transferredTo =
    Object.hasOwn(value, 'transferredTo') &&
    boundedString(value.transferredTo, MAX_REFERENCE_LENGTH) &&
    value.transferredTo !== value.id
      ? value.transferredTo
      : undefined;
  const distinctFrom = Object.hasOwn(value, 'distinctFrom')
    ? parseDistinctFrom(value.distinctFrom, value.id)
    : undefined;
  const operatorAcceptance = Object.hasOwn(value, 'operatorAcceptance')
    ? parseOperatorAcceptance(value.operatorAcceptance)
    : undefined;
  const operatorResolution = Object.hasOwn(value, 'operatorResolution')
    ? parseOperatorResolution(value.operatorResolution)
    : undefined;
  if (
    sources.some((source) => source === undefined) ||
    effect === undefined ||
    (value.disposition === 'refute' && refutation === undefined) ||
    (value.disposition === 'escalate' && escalation === undefined && consistencyStop === undefined) ||
    (value.disposition === 'advisory' && (adjudicatedSeverity === undefined || effect.kind !== 'none')) ||
    (Object.hasOwn(value, 'recurrenceOf') && recurrenceOf === undefined) ||
    (Object.hasOwn(value, 'transferredTo') && transferredTo === undefined) ||
    (Object.hasOwn(value, 'distinctFrom') && distinctFrom === undefined) ||
    (Object.hasOwn(value, 'operatorAcceptance') &&
      (operatorAcceptance === undefined ||
        (operatorAcceptance.origins.length === 0 && operatorResolution === undefined))) ||
    (Object.hasOwn(value, 'operatorResolution') && operatorResolution === undefined)
  )
    return { ok: false, reason: 'malformed-state' };
  return {
    ok: true,
    record: {
      id: value.id,
      domain: 'build_review',
      disposition: value.disposition,
      priority: value.priority,
      rationale: value.rationale,
      confidence: value.confidence,
      resolution: value.resolution,
      sources: sources as RemediationCaseSourceLink[],
      effect,
      ...(refutation === undefined ? {} : { refutation }),
      ...(escalation === undefined ? {} : { escalation }),
      ...(consistencyStop === undefined ? {} : { consistencyStop }),
      ...(adjudicatedSeverity === undefined ? {} : { adjudicatedSeverity }),
      ...(recurrenceOf === undefined ? {} : { recurrenceOf }),
      ...(transferredTo === undefined ? {} : { transferredTo }),
      ...(distinctFrom === undefined ? {} : { distinctFrom }),
      ...(operatorAcceptance === undefined ? {} : { operatorAcceptance }),
      ...(operatorResolution === undefined ? {} : { operatorResolution }),
    },
  };
}

function parsePrdWideningOriginalSourceSnapshot(
  value: unknown,
): RemediationCasePrdWideningOriginalSourceSnapshot | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['sourceId', 'snapshot']) ||
    !boundedString(value.sourceId, MAX_REFERENCE_LENGTH) ||
    !boundedString(value.snapshot)
  )
    return undefined;
  return { sourceId: value.sourceId, snapshot: value.snapshot };
}

function parsePrdWideningCurrentSourceLink(value: unknown): RemediationCasePrdWideningCurrentSourceLink | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['sourceId', 'snapshot', 'recordedAt']) ||
    !boundedString(value.sourceId, MAX_REFERENCE_LENGTH) ||
    !boundedString(value.snapshot) ||
    !validTimestamp(value.recordedAt)
  )
    return undefined;
  return { sourceId: value.sourceId, snapshot: value.snapshot, recordedAt: value.recordedAt };
}

function parsePrdWideningRelationship(value: unknown): RemediationCasePrdWideningRelationship | undefined {
  if (!isRecord(value) || !boundedString(value.currentSourceId, MAX_REFERENCE_LENGTH) || !boundedString(value.reason))
    return undefined;
  if (
    value.kind === 'same-case' &&
    exactKeys(value, ['currentSourceId', 'kind', 'caseId', 'reason']) &&
    boundedString(value.caseId, MAX_REFERENCE_LENGTH)
  ) {
    return { currentSourceId: value.currentSourceId, kind: 'same-case', caseId: value.caseId, reason: value.reason };
  }
  if (value.kind === 'different' && exactKeys(value, ['currentSourceId', 'kind', 'reason'])) {
    return { currentSourceId: value.currentSourceId, kind: 'different', reason: value.reason };
  }
  if (
    value.kind === 'uncertain' &&
    exactKeys(value, ['currentSourceId', 'kind', 'candidateCaseIds', 'reason']) &&
    Array.isArray(value.candidateCaseIds) &&
    value.candidateCaseIds.length > 0 &&
    value.candidateCaseIds.length <= MAX_CASES &&
    value.candidateCaseIds.every((caseId) => boundedString(caseId, MAX_REFERENCE_LENGTH)) &&
    new Set(value.candidateCaseIds).size === value.candidateCaseIds.length
  ) {
    return {
      currentSourceId: value.currentSourceId,
      kind: 'uncertain',
      candidateCaseIds: value.candidateCaseIds,
      reason: value.reason,
    };
  }
  return undefined;
}

function parsePrdWideningCase(value: unknown): RemediationCasePrdWideningRecord | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      'id',
      'domain',
      'originalSources',
      'currentSources',
      'relationships',
      ...(Object.hasOwn(value, 'offeredCriterion') ? ['offeredCriterion'] : []),
      ...(Object.hasOwn(value, 'reconciliationDigest') ? ['reconciliationDigest'] : []),
    ]) ||
    value.domain !== 'prd_widening' ||
    !boundedString(value.id, MAX_REFERENCE_LENGTH) ||
    (Object.hasOwn(value, 'offeredCriterion') && !boundedString(value.offeredCriterion, MAX_REFERENCE_LENGTH)) ||
    !Array.isArray(value.originalSources) ||
    value.originalSources.length === 0 ||
    value.originalSources.length > MAX_SOURCES_PER_CASE ||
    !Array.isArray(value.currentSources) ||
    value.currentSources.length > MAX_SOURCES_PER_CASE ||
    !Array.isArray(value.relationships) ||
    value.relationships.length > MAX_SOURCES_PER_CASE
  )
    return undefined;
  const originalSources = value.originalSources.map(parsePrdWideningOriginalSourceSnapshot);
  const currentSources = value.currentSources.map(parsePrdWideningCurrentSourceLink);
  const relationships = value.relationships.map(parsePrdWideningRelationship);
  if (
    originalSources.some((source) => source === undefined) ||
    currentSources.some((source) => source === undefined) ||
    relationships.some((relationship) => relationship === undefined)
  )
    return undefined;
  const originalSourceIds = originalSources.map((source) => source!.sourceId);
  const currentSourceIds = currentSources.map((source) => source!.sourceId);
  const relationshipSourceIds = relationships.map((relationship) => relationship!.currentSourceId);
  if (
    new Set(originalSourceIds).size !== originalSourceIds.length ||
    new Set(currentSourceIds).size !== currentSourceIds.length ||
    new Set(relationshipSourceIds).size !== relationshipSourceIds.length ||
    !relationshipSourceIds.every((sourceId) => currentSourceIds.includes(sourceId)) ||
    (Object.hasOwn(value, 'reconciliationDigest') && !boundedString(value.reconciliationDigest, MAX_REFERENCE_LENGTH))
  )
    return undefined;
  return {
    id: value.id,
    domain: 'prd_widening',
    ...(Object.hasOwn(value, 'offeredCriterion') ? { offeredCriterion: value.offeredCriterion as string } : {}),
    originalSources: originalSources as RemediationCasePrdWideningOriginalSourceSnapshot[],
    currentSources: currentSources as RemediationCasePrdWideningCurrentSourceLink[],
    relationships: relationships as RemediationCasePrdWideningRelationship[],
    ...(Object.hasOwn(value, 'reconciliationDigest')
      ? { reconciliationDigest: value.reconciliationDigest as string }
      : {}),
  };
}

function isRemediationCaseAsBuiltReference(value: unknown): value is RemediationCaseAsBuiltReference {
  if (!isRecord(value)) return false;
  if (value.kind === 'adr-decision') {
    return (
      exactKeys(value, ['kind', 'stem', 'decision']) &&
      boundedString(value.stem, MAX_REFERENCE_LENGTH) &&
      Number.isInteger(value.decision)
    );
  }
  return (
    value.kind === 'plan-task' &&
    exactKeys(value, ['kind', 'taskId']) &&
    boundedString(value.taskId, MAX_REFERENCE_LENGTH)
  );
}

function parseAsBuiltSource(value: unknown): RemediationCaseAsBuiltSource | undefined {
  if (
    !isRecord(value) ||
    !boundedString(value.findingId, MAX_REFERENCE_LENGTH) ||
    !boundedString(value.attemptId, MAX_REFERENCE_LENGTH) ||
    !boundedString(value.summary) ||
    !boundedString(value.reason) ||
    !oneOf(value.class, ['REMEDIABLE', 'DESIGN'] as const) ||
    !oneOf(value.relation, ['same', 'recurrence', 'materially-changed', 'new', 'needs-human'] as const)
  )
    return undefined;
  const expectedKeys = [
    'findingId',
    'attemptId',
    'class',
    'summary',
    'relation',
    'reason',
    ...(Object.hasOwn(value, 'reference') ? ['reference'] : []),
    ...(Object.hasOwn(value, 'priorCaseId') ? ['priorCaseId'] : []),
  ];
  if (
    !exactKeys(value, expectedKeys) ||
    (Object.hasOwn(value, 'reference') && !isRemediationCaseAsBuiltReference(value.reference)) ||
    (Object.hasOwn(value, 'priorCaseId') && !boundedString(value.priorCaseId, MAX_REFERENCE_LENGTH))
  )
    return undefined;
  return {
    findingId: value.findingId,
    attemptId: value.attemptId,
    class: value.class,
    ...(Object.hasOwn(value, 'reference') ? { reference: value.reference as RemediationCaseAsBuiltReference } : {}),
    summary: value.summary,
    relation: value.relation,
    reason: value.reason,
    ...(Object.hasOwn(value, 'priorCaseId') ? { priorCaseId: value.priorCaseId as string } : {}),
  };
}

function parseAsBuiltCase(value: unknown): RemediationCaseAsBuiltRecord | undefined {
  if (
    !isRecord(value) ||
    value.domain !== 'as_built' ||
    !boundedString(value.id, MAX_REFERENCE_LENGTH) ||
    !oneOf(value.status, ['open', 'resolved', 'needs-human'] as const) ||
    !Array.isArray(value.sources) ||
    value.sources.length === 0 ||
    value.sources.length > MAX_SOURCES_PER_CASE ||
    !Array.isArray(value.repairTaskIds) ||
    value.repairTaskIds.length > MAX_CASES ||
    !value.repairTaskIds.every((id) => boundedString(id, MAX_REFERENCE_LENGTH)) ||
    typeof value.recurrenceCount !== 'number' ||
    !Number.isInteger(value.recurrenceCount) ||
    value.recurrenceCount < 0
  )
    return undefined;
  const expectedKeys = [
    'id',
    'domain',
    'sources',
    'status',
    'repairTaskIds',
    'recurrenceCount',
    ...(Object.hasOwn(value, 'changedFrom') ? ['changedFrom'] : []),
  ];
  if (
    !exactKeys(value, expectedKeys) ||
    (Object.hasOwn(value, 'changedFrom') && !boundedString(value.changedFrom, MAX_REFERENCE_LENGTH))
  )
    return undefined;
  const sources = value.sources.map(parseAsBuiltSource);
  if (
    sources.some((source) => source === undefined) ||
    new Set(sources.map((source) => source!.findingId)).size !== sources.length
  )
    return undefined;
  return {
    id: value.id,
    domain: 'as_built',
    sources: sources as RemediationCaseAsBuiltSource[],
    status: value.status,
    repairTaskIds: value.repairTaskIds,
    ...(Object.hasOwn(value, 'changedFrom') ? { changedFrom: value.changedFrom as string } : {}),
    recurrenceCount: value.recurrenceCount,
  };
}

/**
 * Parses one member of the shared version-two case envelope.  Task 2 owns
 * migration and envelope loading; this contract stays independently usable by
 * the migration and every domain-specific writer.
 */
export function parseRemediationCaseDomainRecord(
  value: unknown,
):
  | { readonly ok: true; readonly record: RemediationCaseDomainRecord }
  | { readonly ok: false; readonly reason: 'foreign-domain' | 'malformed-state' } {
  if (!isRecord(value)) return { ok: false, reason: 'malformed-state' };
  if (value.domain === 'build_review') return parseCase(value);
  if (value.domain === 'prd_widening') {
    const record = parsePrdWideningCase(value);
    return record === undefined ? { ok: false, reason: 'malformed-state' } : { ok: true, record };
  }
  if (value.domain === 'as_built') {
    const record = parseAsBuiltCase(value);
    return record === undefined ? { ok: false, reason: 'malformed-state' } : { ok: true, record };
  }
  return { ok: false, reason: 'foreign-domain' };
}

function parseSuppression(value: unknown): RemediationCaseSuppressionEntry | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === undefined || value.kind === 'confidence') {
    if (
      !exactKeys(value, [
        ...(value.kind === undefined ? [] : ['kind']),
        'findingId',
        'rubric',
        'summary',
        'confidence',
        'floor',
        'lastSeenLap',
      ]) ||
      !boundedString(value.findingId, MAX_REFERENCE_LENGTH) ||
      !boundedString(value.rubric, MAX_REFERENCE_LENGTH) ||
      !boundedString(value.summary) ||
      !boundedString(value.lastSeenLap, MAX_REFERENCE_LENGTH) ||
      typeof value.confidence !== 'number' ||
      !Number.isInteger(value.confidence) ||
      value.confidence < 0 ||
      value.confidence > 100 ||
      typeof value.floor !== 'number' ||
      !Number.isInteger(value.floor) ||
      value.floor < 0 ||
      value.floor > 100
    )
      return undefined;
    return {
      kind: 'confidence',
      findingId: value.findingId,
      rubric: value.rubric,
      summary: value.summary,
      confidence: value.confidence,
      floor: value.floor,
      lastSeenLap: value.lastSeenLap,
    };
  }
  if (
    !exactKeys(value, ['kind', 'findingId', 'rubric', 'summary', 'severity', 'threshold', 'lastSeenLap']) ||
    value.kind !== 'severity' ||
    !boundedString(value.findingId, MAX_REFERENCE_LENGTH) ||
    !boundedString(value.rubric, MAX_REFERENCE_LENGTH) ||
    !boundedString(value.summary) ||
    !boundedString(value.lastSeenLap, MAX_REFERENCE_LENGTH) ||
    !['critical', 'major', 'minor', 'nit'].includes(value.severity as string) ||
    !['critical', 'major', 'minor', 'nit'].includes(value.threshold as string)
  )
    return undefined;
  return {
    kind: 'severity',
    findingId: value.findingId,
    rubric: value.rubric,
    summary: value.summary,
    severity: value.severity as import('./build-review-domain.js').BuildReviewSeverity,
    threshold: value.threshold as import('./build-review-domain.js').BuildReviewSeverity,
    lastSeenLap: value.lastSeenLap,
  };
}

function parseOutboxEvent(value: unknown): RemediationCaseOutboxEvent | undefined {
  if (!isRecord(value) || !boundedString(value.eventId, MAX_REFERENCE_LENGTH)) return undefined;
  if (
    value.type === 'build_review_acceptance_carried' &&
    exactKeys(value, [
      'type',
      'eventId',
      'feature',
      'lapId',
      'sourceId',
      'caseId',
      'originSourceIds',
      'originLapIds',
    ]) &&
    boundedString(value.feature, MAX_REFERENCE_LENGTH) &&
    boundedString(value.lapId, MAX_REFERENCE_LENGTH) &&
    boundedString(value.sourceId, MAX_REFERENCE_LENGTH) &&
    boundedString(value.caseId, MAX_REFERENCE_LENGTH) &&
    Array.isArray(value.originSourceIds) &&
    value.originSourceIds.length <= MAX_SOURCES_PER_CASE &&
    value.originSourceIds.every((sourceId) => boundedString(sourceId, MAX_REFERENCE_LENGTH)) &&
    Array.isArray(value.originLapIds) &&
    value.originLapIds.length <= MAX_SOURCES_PER_CASE &&
    value.originLapIds.every((lapId) => boundedString(lapId, MAX_REFERENCE_LENGTH))
  ) {
    return {
      type: value.type,
      eventId: value.eventId,
      feature: value.feature,
      lapId: value.lapId,
      sourceId: value.sourceId,
      caseId: value.caseId,
      originSourceIds: value.originSourceIds,
      originLapIds: value.originLapIds,
    };
  }
  if (
    value.type === 'remediation_case_operator_resolved' &&
    exactKeys(value, ['type', 'eventId', 'feature', 'caseId', 'sourceIds']) &&
    boundedString(value.feature, MAX_REFERENCE_LENGTH) &&
    boundedString(value.caseId, MAX_REFERENCE_LENGTH) &&
    Array.isArray(value.sourceIds) &&
    value.sourceIds.length > 0 &&
    value.sourceIds.length <= MAX_SOURCES_PER_CASE &&
    value.sourceIds.every((sourceId) => boundedString(sourceId, MAX_REFERENCE_LENGTH))
  ) {
    return {
      type: value.type,
      eventId: value.eventId,
      feature: value.feature,
      caseId: value.caseId,
      sourceIds: value.sourceIds,
    };
  }
  if (
    value.type === 'remediation_case_reconciled' &&
    exactKeys(value, ['type', 'eventId', 'domain', 'lapId', 'caseId', 'resolution']) &&
    value.domain === 'build_review' &&
    boundedString(value.lapId, MAX_REFERENCE_LENGTH) &&
    boundedString(value.caseId, MAX_REFERENCE_LENGTH) &&
    oneOf(value.resolution, ['open', 'resolved'] as const)
  ) {
    return {
      type: value.type,
      eventId: value.eventId,
      domain: 'build_review',
      lapId: value.lapId,
      caseId: value.caseId,
      resolution: value.resolution,
    };
  }
  if (
    value.type === 'remediation_effect_applied' &&
    exactKeys(
      value,
      value.boundCaseId === undefined && value.appliedAttempts === undefined
        ? ['type', 'eventId', 'domain', 'lapId', 'caseId', 'effectId', 'effectKind']
        : ['type', 'eventId', 'domain', 'lapId', 'caseId', 'effectId', 'effectKind', 'boundCaseId', 'appliedAttempts'],
    ) &&
    value.domain === 'build_review' &&
    boundedString(value.lapId, MAX_REFERENCE_LENGTH) &&
    boundedString(value.caseId, MAX_REFERENCE_LENGTH) &&
    boundedString(value.effectId, MAX_REFERENCE_LENGTH) &&
    oneOf(value.effectKind, ['action', 'deferral'] as const) &&
    ((value.boundCaseId === undefined && value.appliedAttempts === undefined) ||
      (value.effectKind === 'action' &&
        boundedString(value.boundCaseId, MAX_REFERENCE_LENGTH) &&
        typeof value.appliedAttempts === 'number' &&
        Number.isInteger(value.appliedAttempts) &&
        value.appliedAttempts > 0))
  ) {
    return {
      type: value.type,
      eventId: value.eventId,
      domain: 'build_review',
      lapId: value.lapId,
      caseId: value.caseId,
      effectId: value.effectId,
      effectKind: value.effectKind,
      ...(value.boundCaseId === undefined
        ? {}
        : { boundCaseId: value.boundCaseId, appliedAttempts: value.appliedAttempts! }),
    };
  }
  if (
    value.type === 'as_built_finding_reconciled' &&
    exactKeys(
      value,
      value.priorCaseId === undefined
        ? ['type', 'eventId', 'findingId', 'caseId', 'attemptId', 'outcome', 'reason']
        : ['type', 'eventId', 'findingId', 'caseId', 'attemptId', 'outcome', 'priorCaseId', 'reason'],
    ) &&
    boundedString(value.findingId, MAX_REFERENCE_LENGTH) &&
    boundedString(value.caseId, MAX_REFERENCE_LENGTH) &&
    boundedString(value.attemptId, MAX_REFERENCE_LENGTH) &&
    boundedString(value.reason) &&
    oneOf(value.outcome, ['same', 'recurrence', 'materially-changed', 'new', 'needs-human'] as const) &&
    (value.priorCaseId === undefined || boundedString(value.priorCaseId, MAX_REFERENCE_LENGTH))
  ) {
    return {
      type: value.type,
      eventId: value.eventId,
      findingId: value.findingId,
      caseId: value.caseId,
      attemptId: value.attemptId,
      outcome: value.outcome,
      ...(value.priorCaseId === undefined ? {} : { priorCaseId: value.priorCaseId }),
      reason: value.reason,
    };
  }
  return undefined;
}

function parseOutbox(value: unknown): RemediationCaseOutboxEntry[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_CASES) return undefined;
  const entries = value.map((entry) => {
    if (
      !isRecord(entry) ||
      !exactKeys(entry, ['eventId', 'occurredAt', 'event']) ||
      !boundedString(entry.eventId, MAX_REFERENCE_LENGTH) ||
      !validTimestamp(entry.occurredAt)
    )
      return undefined;
    const event = parseOutboxEvent(entry.event);
    return event === undefined || event.eventId !== entry.eventId
      ? undefined
      : { eventId: entry.eventId, occurredAt: entry.occurredAt, event };
  });
  return entries.some((entry) => entry === undefined) ||
    new Set(entries.map((entry) => entry?.eventId)).size !== entries.length
    ? undefined
    : (entries as RemediationCaseOutboxEntry[]);
}

type ParsedState =
  | { readonly ok: true; readonly state: RemediationCaseStoreState }
  | {
      readonly ok: false;
      readonly reason: 'unknown-version' | 'foreign-domain' | 'malformed-state';
      readonly violation?: RemediationCaseTransitionViolation;
    };

function parseSuppressions(value: unknown): RemediationCaseSuppressionEntry[] | undefined {
  const suppressions = value === undefined ? [] : Array.isArray(value) ? value.map(parseSuppression) : undefined;
  return !suppressions ||
    suppressions.some((entry) => entry === undefined) ||
    new Set(suppressions.map((entry) => entry!.findingId)).size !== suppressions.length
    ? undefined
    : (suppressions as RemediationCaseSuppressionEntry[]);
}

function parseBuildReviewCases(value: unknown):
  | { readonly ok: true; readonly cases: RemediationCaseRecord[] }
  | {
      readonly ok: false;
      readonly reason: 'foreign-domain' | 'malformed-state';
      readonly violation?: RemediationCaseTransitionViolation;
    } {
  if (!Array.isArray(value) || value.length > MAX_CASES) return { ok: false, reason: 'malformed-state' };
  // Canonical identity: one row per case id, one case per durable effect id,
  // one link per source within a case. Downstream readers index by these ids
  // (`new Map(cases.map(...))`), which would silently collapse a duplicate
  // while the array kept both rows — so duplicates are rejected here, before
  // any caller can consume or mutate the state.
  const caseIds = new Set<string>();
  const effectOwners = new Map<string, string>();
  const openSourceOwners = new Map<string, string>();
  const cases: RemediationCaseRecord[] = [];
  for (const caseValue of value) {
    const parsed = parseRemediationCaseDomainRecord(caseValue);
    if (!parsed.ok) return parsed;
    const record = parsed.record;
    if (record.domain !== 'build_review') return { ok: false, reason: 'foreign-domain' };
    if (caseIds.has(record.id)) {
      return {
        ok: false,
        reason: 'malformed-state',
        violation: { invariant: 'duplicate-case-id', caseIds: [record.id], sourceIds: [] },
      };
    }
    caseIds.add(record.id);
    if (record.effect.kind !== 'none') {
      const owner = effectOwners.get(record.effect.id);
      if (owner !== undefined) {
        return {
          ok: false,
          reason: 'malformed-state',
          violation: { invariant: 'duplicate-effect-id', caseIds: [owner, record.id], sourceIds: [] },
        };
      }
      effectOwners.set(record.effect.id, record.id);
    }
    const sourceIdsInCase = new Set<string>();
    for (const source of record.sources) {
      if (sourceIdsInCase.has(source.sourceId)) return { ok: false, reason: 'malformed-state' };
      sourceIdsInCase.add(source.sourceId);
      if (record.resolution === 'open') {
        // Only live build-review cases own a source. Resolved history remains
        // durable evidence, but a new open case may legitimately re-raise it.
        const owner = openSourceOwners.get(source.sourceId);
        if (owner !== undefined) {
          return {
            ok: false,
            reason: 'malformed-state',
            violation: {
              invariant: 'source-linked-by-multiple-cases',
              caseIds: [owner, record.id],
              sourceIds: [source.sourceId],
            },
          };
        }
        openSourceOwners.set(source.sourceId, record.id);
      }
    }
    cases.push(record);
  }
  const byId = new Map(cases.map((record) => [record.id, record]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visitTransfer = (id: string): boolean => {
    if (visited.has(id)) return true;
    if (visiting.has(id)) return false;
    visiting.add(id);
    const next = byId.get(id)?.transferredTo;
    if (next !== undefined && !visitTransfer(next)) return false;
    visiting.delete(id);
    visited.add(id);
    return true;
  };
  if (!cases.every((record) => visitTransfer(record.id)))
    return {
      ok: false,
      reason: 'malformed-state',
      violation: { invariant: 'transfer-cycle', caseIds: [], sourceIds: [] },
    };
  const successorOwners = new Map<string, string>();
  // Reject ambiguous transfer ownership before asking the reciprocal-link
  // helper for a sole predecessor. This preserves the more specific malformed
  // state diagnostic while keeping `transferredPredecessorId` strict for
  // callers that need one durable transfer edge.
  for (const predecessor of cases) {
    if (predecessor.transferredTo === undefined) continue;
    const owner = successorOwners.get(predecessor.transferredTo);
    if (owner !== undefined)
      return {
        ok: false,
        reason: 'malformed-state',
        violation: {
          invariant: 'duplicate-transfer-owner',
          caseIds: [owner, predecessor.id],
          sourceIds: [],
        },
      };
    successorOwners.set(predecessor.transferredTo, predecessor.id);
  }
  for (const predecessor of cases) {
    if (predecessor.transferredTo === undefined) continue;
    const successor = byId.get(predecessor.transferredTo);
    if (successor === undefined)
      return {
        ok: false,
        reason: 'malformed-state',
        violation: { invariant: 'dangling-transfer-target', caseIds: [predecessor.id], sourceIds: [] },
      };
    if (
      predecessor.resolution !== 'resolved' ||
      predecessor.disposition !== 'act' ||
      predecessor.effect.kind !== 'action' ||
      predecessor.effect.status !== 'applied' ||
      (successor.disposition !== 'act' && successor.disposition !== 'defer' && successor.disposition !== 'refute') ||
      transferredPredecessorId(cases, successor) !== predecessor.id
    )
      return {
        ok: false,
        reason: 'malformed-state',
        violation: { invariant: 'missing-transfer-backlink', caseIds: [predecessor.id, successor.id], sourceIds: [] },
      };
  }
  return { ok: true, cases };
}

function parsePrdWideningCases(value: unknown): RemediationCasePrdWideningRecord[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_CASES) return undefined;
  const parsed = value.map(parseRemediationCaseDomainRecord);
  if (parsed.some((record) => !record.ok || (record.ok && record.record.domain !== 'prd_widening'))) return undefined;
  const cases = parsed.map(
    (record) => (record as Extract<typeof record, { readonly ok: true }>).record as RemediationCasePrdWideningRecord,
  );
  const caseIds = new Set<string>();
  const sourceOwners = new Map<string, string>();
  for (const record of cases) {
    if (caseIds.has(record.id)) return undefined;
    caseIds.add(record.id);
    for (const source of [...record.originalSources, ...record.currentSources]) {
      const owner = sourceOwners.get(source.sourceId);
      if (owner !== undefined && owner !== record.id) return undefined;
      sourceOwners.set(source.sourceId, record.id);
    }
  }
  return cases;
}

function parseAsBuiltCases(
  value: unknown,
):
  | { readonly ok: true; readonly cases: RemediationCaseAsBuiltRecord[] }
  | { readonly ok: false; readonly reason: 'foreign-domain' | 'malformed-state' } {
  if (!Array.isArray(value) || value.length > MAX_CASES) return { ok: false, reason: 'malformed-state' };
  const cases: RemediationCaseAsBuiltRecord[] = [];
  const caseIds = new Set<string>();
  const sourceIds = new Set<string>();
  for (const caseValue of value) {
    const parsed = parseRemediationCaseDomainRecord(caseValue);
    if (!parsed.ok) return parsed;
    if (parsed.record.domain !== 'as_built') return { ok: false, reason: 'foreign-domain' };
    if (caseIds.has(parsed.record.id)) return { ok: false, reason: 'malformed-state' };
    caseIds.add(parsed.record.id);
    for (const source of parsed.record.sources) {
      if (sourceIds.has(source.findingId)) return { ok: false, reason: 'malformed-state' };
      sourceIds.add(source.findingId);
    }
    cases.push(parsed.record);
  }
  return { ok: true, cases };
}

function parseV1State(value: Record<string, unknown>): ParsedState {
  if (
    !Object.keys(value).every((key) => ['version', 'feature', 'cases', 'suppressions'].includes(key)) ||
    !['version', 'feature', 'cases'].every((key) => Object.hasOwn(value, key))
  )
    return { ok: false, reason: 'malformed-state' };
  const feature = parseFeature(value.feature);
  const cases = parseBuildReviewCases(value.cases);
  const suppressions = parseSuppressions(value.suppressions);
  if (!feature || !cases.ok || !suppressions) return !cases.ok ? cases : { ok: false, reason: 'malformed-state' };
  return {
    ok: true,
    state: {
      version: LEGACY_STORE_VERSION,
      feature,
      cases: selectBuildReviewRemediationCases(cases.cases),
      prdWideningCases: selectPrdWideningRemediationCases([]),
      suppressions,
    },
  };
}

function parseV2State(value: Record<string, unknown>): ParsedState {
  if (!exactKeys(value, ['version', 'feature', 'cases', 'prdWideningCases', 'suppressions']))
    return { ok: false, reason: 'malformed-state' };
  const feature = parseFeature(value.feature);
  const cases = parseBuildReviewCases(value.cases);
  const prdWideningCases = parsePrdWideningCases(value.prdWideningCases);
  const suppressions = parseSuppressions(value.suppressions);
  if (!feature || !cases.ok || !prdWideningCases || !suppressions)
    return !cases.ok ? cases : { ok: false, reason: 'malformed-state' };
  const domainRecords: readonly RemediationCaseDomainRecord[] = [...cases.cases, ...prdWideningCases];
  return {
    ok: true,
    state: {
      version: LEGACY_STORE_VERSION,
      feature,
      cases: selectBuildReviewRemediationCases(domainRecords),
      prdWideningCases: selectPrdWideningRemediationCases(domainRecords),
      suppressions,
    },
  };
}

function parseV3State(value: Record<string, unknown>): ParsedState {
  if (!exactKeys(value, ['version', 'feature', 'cases', 'prdWideningCases', 'suppressions', 'outbox'])) {
    return { ok: false, reason: 'malformed-state' };
  }
  const feature = parseFeature(value.feature);
  const cases = parseBuildReviewCases(value.cases);
  const prdWideningCases = parsePrdWideningCases(value.prdWideningCases);
  const suppressions = parseSuppressions(value.suppressions);
  const outbox = parseOutbox(value.outbox);
  if (!feature || !cases.ok || !prdWideningCases || !suppressions || !outbox) {
    return !cases.ok ? cases : { ok: false, reason: 'malformed-state' };
  }
  const domainRecords: readonly RemediationCaseDomainRecord[] = [...cases.cases, ...prdWideningCases];
  return {
    ok: true,
    state: {
      version: PREVIOUS_STORE_VERSION,
      feature,
      cases: selectBuildReviewRemediationCases(domainRecords),
      prdWideningCases: selectPrdWideningRemediationCases(domainRecords),
      suppressions,
      outbox,
    },
  };
}

function boundedIdList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_SOURCES_PER_CASE &&
    value.every((id) => boundedString(id, MAX_REFERENCE_LENGTH)) &&
    new Set(value).size === value.length
  );
}

/** Strict, closed parse; `null` marks a malformed batch. */
function parsePendingBatch(value: unknown): PendingBuildReviewBatch | null {
  if (!isRecord(value)) return null;
  const required = [
    'id',
    'feature',
    'lapId',
    'aggregateDigest',
    'treeHash',
    'planDigest',
    'stoppedSourceIds',
    'stops',
    'graph',
  ];
  const optional = ['child', 'dispatchedCaseRefs', 'retainedAttemptedCaseIds', 'headSha', 'reviewSourceIds'];
  const keys = Object.keys(value);
  if (!required.every((key) => keys.includes(key)) || !keys.every((key) => [...required, ...optional].includes(key)))
    return null;
  const child = value.child === undefined ? undefined : parseChildId(value.child as string | number);
  if (value.child !== undefined && (child === undefined || typeof value.child !== 'number')) return null;
  if (
    !['id', 'feature', 'lapId', 'aggregateDigest', 'treeHash', 'planDigest'].every((key) =>
      boundedString(value[key], MAX_REFERENCE_LENGTH),
    ) ||
    (value.headSha !== undefined && !boundedString(value.headSha, MAX_REFERENCE_LENGTH)) ||
    (value.reviewSourceIds !== undefined && !boundedIdList(value.reviewSourceIds)) ||
    !boundedIdList(value.stoppedSourceIds) ||
    (value.dispatchedCaseRefs !== undefined && !boundedIdList(value.dispatchedCaseRefs)) ||
    (value.retainedAttemptedCaseIds !== undefined && !boundedIdList(value.retainedAttemptedCaseIds)) ||
    !Array.isArray(value.stops) ||
    value.stops.length > MAX_CASES
  )
    return null;
  const stops: PendingBuildReviewBatch['stops'][number][] = [];
  for (const stop of value.stops) {
    if (
      !isRecord(stop) ||
      !exactKeys(stop, ['caseId', 'caseRef', 'sourceIds']) ||
      !boundedString(stop.caseId, MAX_REFERENCE_LENGTH) ||
      !boundedString(stop.caseRef, MAX_REFERENCE_LENGTH) ||
      !boundedIdList(stop.sourceIds)
    )
      return null;
    stops.push({ caseId: stop.caseId, caseRef: stop.caseRef, sourceIds: stop.sourceIds });
  }
  const graph = parseRemediationCaseJudgementValue(value.graph);
  if (!graph.ok) return null;
  return {
    id: value.id as string,
    feature: value.feature as string,
    ...(child === undefined ? {} : { child }),
    lapId: value.lapId as string,
    aggregateDigest: value.aggregateDigest as string,
    treeHash: value.treeHash as string,
    planDigest: value.planDigest as string,
    ...(value.headSha === undefined ? {} : { headSha: value.headSha as string }),
    ...(value.reviewSourceIds === undefined ? {} : { reviewSourceIds: value.reviewSourceIds as string[] }),
    stoppedSourceIds: value.stoppedSourceIds as string[],
    stops,
    graph: graph.judgement,
    ...(value.dispatchedCaseRefs === undefined ? {} : { dispatchedCaseRefs: value.dispatchedCaseRefs as string[] }),
    ...(value.retainedAttemptedCaseIds === undefined
      ? {}
      : { retainedAttemptedCaseIds: value.retainedAttemptedCaseIds as string[] }),
  };
}

function parseV4State(value: Record<string, unknown>): ParsedState {
  if (
    !exactKeys(value, ['version', 'feature', 'cases', 'prdWideningCases', 'asBuiltCases', 'suppressions', 'outbox']) &&
    !exactKeys(value, [
      'version',
      'feature',
      'cases',
      'prdWideningCases',
      'asBuiltCases',
      'suppressions',
      'outbox',
      'pendingBuildReviewBatch',
    ])
  ) {
    return { ok: false, reason: 'malformed-state' };
  }
  const feature = parseFeature(value.feature);
  const cases = parseBuildReviewCases(value.cases);
  const prdWideningCases = parsePrdWideningCases(value.prdWideningCases);
  const asBuiltCases = parseAsBuiltCases(value.asBuiltCases);
  const suppressions = parseSuppressions(value.suppressions);
  const outbox = parseOutbox(value.outbox);
  const pending =
    value.pendingBuildReviewBatch === undefined ? undefined : parsePendingBatch(value.pendingBuildReviewBatch);
  if (pending === null) return { ok: false, reason: 'malformed-state' };
  if (!feature || !cases.ok || !prdWideningCases || !asBuiltCases.ok || !suppressions || !outbox) {
    return !cases.ok ? cases : !asBuiltCases.ok ? asBuiltCases : { ok: false, reason: 'malformed-state' };
  }
  const records: readonly RemediationCaseDomainRecord[] = [...cases.cases, ...prdWideningCases, ...asBuiltCases.cases];
  return {
    ok: true,
    state: {
      version: STORE_VERSION,
      feature,
      cases: selectBuildReviewRemediationCases(records),
      prdWideningCases: selectPrdWideningRemediationCases(records),
      asBuiltCases: selectAsBuiltRemediationCases(records),
      suppressions,
      outbox,
      ...(pending === undefined ? {} : { pendingBuildReviewBatch: pending }),
    },
  };
}

function parseState(value: unknown): ParsedState {
  if (!isRecord(value)) return { ok: false, reason: 'malformed-state' };
  if (value.version === OLDEST_STORE_VERSION) return parseV1State(value);
  if (value.version === LEGACY_STORE_VERSION) return parseV2State(value);
  if (value.version === PREVIOUS_STORE_VERSION) return parseV3State(value);
  if (value.version === STORE_VERSION) return parseV4State(value);
  return { ok: false, reason: 'unknown-version' };
}

function migrateForWrite(state: RemediationCaseStoreState): RemediationCaseStoreV4State {
  if (state.version === STORE_VERSION) return state;
  return {
    version: STORE_VERSION,
    feature: state.feature,
    cases: state.cases,
    prdWideningCases: state.version === OLDEST_STORE_VERSION ? [] : state.prdWideningCases,
    asBuiltCases: [],
    suppressions: state.suppressions ?? [],
    outbox: state.version === OLDEST_STORE_VERSION || state.version === LEGACY_STORE_VERSION ? [] : state.outbox,
  };
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** Stable feature-worktree path for engine-owned remediation case control state. */
export function remediationCaseStorePath(projectRoot: string, child?: ChildId): string {
  return pipelinePathFor(projectRoot, 'remediation-cases.json', child);
}

/**
 * A feature-local, versioned case store.  The store owns autonomous case state
 * only; it never reads or writes the separate operator disposition collection.
 */
export class RemediationCaseStore {
  private readonly filesystem: RemediationCaseStoreFilesystem;
  private readonly statePath: string;
  private readonly lock: ConductStateLease;

  constructor(
    projectRoot: string,
    private readonly feature: RemediationCaseFeatureIdentity,
    options: RemediationCaseStoreOptions = {},
  ) {
    this.filesystem = options.filesystem ?? defaultFilesystem;
    this.statePath = remediationCaseStorePath(projectRoot, options.child);
    this.lock =
      options.lock ??
      createConductStateLease(this.statePath, {
        ...options.leaseOptions,
        label: 'remediation-case-store',
      });
  }

  private async acquire(): Promise<
    | { readonly ok: true; readonly release: () => Promise<void> }
    | { readonly ok: false; readonly reason: RemediationCaseStoreFailureReason }
  > {
    const acquired = await this.lock.acquire();
    if (!acquired.ok) {
      return { ok: false, reason: acquired.kind === 'timeout' ? 'lock-timeout' : 'lock-failed' };
    }
    return {
      ok: true,
      release: async () => {
        await acquired.handle.release();
      },
    };
  }

  private async load(): Promise<RemediationCaseStoreReadResult> {
    let serialized: string;
    try {
      serialized = await this.filesystem.readFile(this.statePath);
    } catch (error) {
      return isMissing(error)
        ? {
            ok: true,
            state: {
              version: STORE_VERSION,
              feature: this.feature,
              cases: [],
              prdWideningCases: [],
              asBuiltCases: [],
              suppressions: [],
              outbox: [],
            },
          }
        : { ok: false, reason: 'unreadable' };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(serialized);
    } catch {
      return { ok: false, reason: 'malformed-json' };
    }
    const parsed = parseState(raw);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    return sameFeature(parsed.state.feature, this.feature) ? parsed : { ok: false, reason: 'foreign-feature' };
  }

  private async atomicReplace(state: RemediationCaseStoreState): Promise<RemediationCaseStoreReplaceResult> {
    const temporaryPath = `${this.statePath}.${randomUUID()}.tmp`;
    try {
      await this.filesystem.mkdir(dirname(this.statePath));
      await this.filesystem.writeFile(temporaryPath, `${JSON.stringify(state)}\n`);
      await this.filesystem.rename(temporaryPath, this.statePath);
      return { ok: true, state };
    } catch {
      await this.filesystem.rm(temporaryPath).catch(() => undefined);
      return { ok: false, reason: 'atomic-replace-failed' };
    }
  }

  async read(): Promise<RemediationCaseStoreReadResult> {
    const acquired = await this.acquire();
    if (!acquired.ok) return acquired;
    try {
      return await this.load();
    } finally {
      await acquired.release();
    }
  }

  /**
   * Runs an admitted state transition under the same lease used for reads.
   * Omitting `nextState` leaves the exact stored bytes intact.
   *
   * This is the store's ONLY write seam. An unconditional `replace` and a bare
   * `withLease` escape hatch both existed here and neither had a production
   * caller: every durable transition already goes through this method, which
   * keeps the read, the admissibility decision, and the atomic write inside one
   * lease. A second public way to write the same file is a second transactional
   * authority, so they were removed rather than left as reachable-by-accident
   * surface.
   */
  async mutate<Value>(
    operation: (state: RemediationCaseStoreState) => Promise<RemediationCaseStoreMutation<Value>>,
  ): Promise<RemediationCaseStoreMutationResult<Value>> {
    const acquired = await this.acquire();
    if (!acquired.ok) return acquired;
    try {
      const loaded = await this.load();
      if (!loaded.ok) return loaded;
      const mutation = await operation(loaded.state);
      if (!mutation.nextState) return { ok: true, value: mutation.value };

      const parsed = parseState(mutation.nextState);
      if (!parsed.ok) {
        return {
          ok: false,
          reason: 'rejected-transition',
          violation: parsed.violation ?? { invariant: 'invalid-next-state', caseIds: [], sourceIds: [] },
        };
      }
      if (!sameFeature(parsed.state.feature, this.feature)) return { ok: false, reason: 'foreign-feature' };
      const replaced = await this.atomicReplace(migrateForWrite(parsed.state));
      return replaced.ok ? { ok: true, value: mutation.value } : replaced;
    } catch {
      return { ok: false, reason: 'lease-operation-failed' };
    } finally {
      await acquired.release();
    }
  }

  /**
   * The sole operator-owned case-state transition.  Its outbox occurrence is
   * committed with the resolution and intentionally left for a later engine
   * pass to drain through the event spine.
   */
  async resolveByOperator(input: {
    readonly caseId: string;
    readonly operator: string;
    readonly rationale: string;
    readonly resolvedAt: string;
  }): Promise<RemediationCaseStoreMutationResult<RemediationCaseOperatorResolutionResult>> {
    return this.mutate<RemediationCaseOperatorResolutionResult>(async (state) => {
      const record = state.cases.find((candidate) => candidate.id === input.caseId);
      if (!record) return { value: { kind: 'unknown-case' } };
      if (record.resolution !== 'open') return { value: { kind: 'already-resolved' } };

      const resolved: RemediationCaseRecord = {
        ...record,
        resolution: 'resolved',
        operatorResolution: {
          operator: input.operator,
          rationale: input.rationale,
          resolvedAt: input.resolvedAt,
        },
        effect:
          record.effect.kind !== 'none' && record.effect.status === 'reserved'
            ? { ...record.effect, status: 'failed', diagnostic: 'Resolved by operator.' }
            : record.effect,
      };
      const eventId = randomUUID();
      const upgraded: RemediationCaseStoreV4State =
        state.version === STORE_VERSION
          ? state
          : {
              version: STORE_VERSION,
              feature: state.feature,
              cases: state.cases,
              prdWideningCases: state.version === OLDEST_STORE_VERSION ? [] : state.prdWideningCases,
              asBuiltCases: [],
              suppressions: state.suppressions ?? [],
              outbox:
                state.version === OLDEST_STORE_VERSION || state.version === LEGACY_STORE_VERSION ? [] : state.outbox,
            };
      return {
        value: { kind: 'resolved', record: resolved },
        nextState: {
          ...upgraded,
          cases: upgraded.cases.map((candidate) => (candidate.id === input.caseId ? resolved : candidate)),
          outbox: [
            ...upgraded.outbox,
            {
              eventId,
              occurredAt: input.resolvedAt,
              event: {
                type: 'remediation_case_operator_resolved',
                eventId,
                feature: this.feature.feature,
                caseId: input.caseId,
                sourceIds: record.sources.map((source) => source.sourceId),
              },
            },
          ],
        },
      };
    });
  }
}

/**
 * Delivers the case-store's durable occurrence handoff through the canonical
 * event spine. Persisting precedes the independent removal mutation, so a
 * crash in between replays the same eventId and is deduplicated by the spine.
 */
export async function drainRemediationCaseOutbox(
  store: RemediationCaseStore,
  emitOrThrow: (event: ConductorEvent) => Promise<unknown>,
): Promise<void> {
  while (true) {
    const loaded = await store.read();
    if (!loaded.ok || loaded.state.version !== STORE_VERSION) return;
    const entry = loaded.state.outbox[0];
    if (!entry) return;

    const event = { ...entry.event, eventId: entry.eventId, occurredAt: entry.occurredAt } as unknown as ConductorEvent;
    try {
      await emitOrThrow(event);
    } catch {
      return;
    }

    const removed = await store.mutate(async (state) => {
      if (state.version !== STORE_VERSION || state.outbox[0]?.eventId !== entry.eventId) {
        return { value: false };
      }
      return {
        value: true,
        nextState: { ...state, outbox: state.outbox.slice(1) },
      };
    });
    if (!removed.ok) return;
  }
}

/**
 * The feature identity recorded in the durable case store, without needing to
 * know it first.
 *
 * BUILD-side restart recovery has no in-memory feature and no git available to
 * re-derive one, but the case store and the work order are written as a pair:
 * the store's own identity is the durable one to bind the order against.
 */
export async function readRemediationCaseStoreFeature(
  projectRoot: string,
  filesystem: RemediationCaseStoreFilesystem = defaultFilesystem,
  child?: ChildId,
): Promise<RemediationCaseStoreFeatureReadResult> {
  let serialized: string;
  try {
    serialized = await filesystem.readFile(remediationCaseStorePath(projectRoot, child));
  } catch (error) {
    return isMissing(error) ? { ok: true, feature: undefined } : { ok: false, reason: 'unreadable' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(serialized);
  } catch {
    return { ok: false, reason: 'malformed-json' };
  }
  const parsed = parseState(raw);
  return parsed.ok ? { ok: true, feature: parsed.state.feature } : { ok: false, reason: parsed.reason };
}
