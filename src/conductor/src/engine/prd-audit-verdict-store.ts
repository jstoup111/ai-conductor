import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  PRD_AUDIT_JUDGMENT_CONTRACT_VERSION,
  isPrdAuditNoOwnerOrdinal,
  type PrdAuditSupportingReference,
  type PrdAuditJudgment,
  type PrdAuditIntentRelation,
} from './prd-audit-contract.js';
import { recordPrdAuditLap, type PrdAuditHistoryEvents } from './prd-audit-history.js';
import {
  captureReviewCoverage,
  parseReviewCoverage,
  type ReviewCoverage,
  type ReviewCoverageAuthority,
  type ReviewCoverageInventory,
} from './review-coverage.js';
import { PRD_AUDIT_ASSIGNMENT_VERSION, type PrdAuditAssignment } from './prd-audit-projection.js';

/** Engine-owned authority; the adjacent Markdown report is only a derived view. */
export const PRD_AUDIT_VERDICT_PATH = '.pipeline/prd-audit.json';
export const PRD_AUDIT_REPORT_PATH = '.pipeline/prd-audit.md';

/**
 * Routing supplies these engine-derived projections after it has applied the
 * current policy. They retain the durable decision separately from the
 * reviewer's judgment so later consumers never infer acceptance from intent.
 */
export interface PrdAuditRecordedDisposition {
  readonly criterionId: string;
  readonly grade: 'PLAN_GAP' | 'OVER_SCOPE';
  /** `record` is the engine's non-operator publication decision. */
  readonly decision: 'record' | 'accept' | 'refuse';
  /** Policy or operator rationale for this disposition, never reviewer prose. */
  readonly rationale: string;
  /** The actor authorized an accept/refuse decision; engine for record. */
  readonly authority: string;
}

export interface PersistedPrdAuditVerdict {
  readonly attemptId: string;
  readonly codeStamp: string | null;
  readonly complete: boolean;
  /** The validated reviewer judgment, retained independently of projections. */
  readonly judgment: PrdAuditJudgment;
  /** Engine-authored validation defects; empty only for complete evidence. */
  readonly diagnostics: readonly string[];
  /** Engine-derived routing/display projections, never reviewer or operator authority. */
  readonly recordedDispositions: readonly PrdAuditRecordedDisposition[];
  /** Complete engine-built dependency inventory used to retain prior grades. */
  readonly assignment?: PrdAuditAssignment;
  /** Optional complete replay authority for a successful audit judgment. */
  readonly reviewCoverage?: ReviewCoverage;
}

export interface PrdAuditCoverageAuthority extends Omit<ReviewCoverageAuthority, 'gate' | 'attempt'> {}

export interface PrdAuditVerdictEvidence extends Omit<
  PersistedPrdAuditVerdict,
  'attemptId' | 'codeStamp' | 'reviewCoverage'
> {
  readonly reviewCoverageInventory?: ReviewCoverageInventory;
  readonly reviewCoverageAuthority?: PrdAuditCoverageAuthority;
  /** Re-persist only already validated authority while rendering a decision. */
  readonly retainedReviewCoverage?: ReviewCoverage;
}

export type ReadPrdAuditVerdictResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable'; readonly reason: string }
  | { readonly kind: 'present'; readonly value: PersistedPrdAuditVerdict };

/** Narrow test seam; failure remains a failure and never falls back to Markdown. */
export interface PrdAuditVerdictStoreDependencies {
  readonly write?: (path: string, contents: string) => Promise<void>;
  readonly render?: (value: PersistedPrdAuditVerdict) => string;
  readonly events?: PrdAuditHistoryEvents;
}

/** Lets the runner name the output that failed after authority was durable. */
export class PrdAuditVerdictPersistenceError extends Error {
  constructor(
    readonly stage: 'authority' | 'report' | 'history',
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'PrdAuditVerdictPersistenceError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}

function nonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validAssociation(value: unknown): boolean {
  return (
    isRecord(value) &&
    exactKeys(value, ['path', 'requirementId']) &&
    nonEmptyText(value.path) &&
    nonEmptyText(value.requirementId)
  );
}

function validSupportingReference(value: unknown): value is PrdAuditSupportingReference {
  if (!isRecord(value) || typeof value.kind !== 'string') return false;
  if (value.kind === 'criterion')
    return (
      exactKeys(value, ['kind', 'id', 'digest']) &&
      nonEmptyText(value.id) &&
      /^sha256:[a-f0-9]{64}$/.test(String(value.digest))
    );
  if (value.kind === 'requirement')
    return (
      exactKeys(value, ['kind', 'path', 'requirementId', ...('digest' in value ? ['digest'] : [])]) &&
      nonEmptyText(value.path) &&
      nonEmptyText(value.requirementId) &&
      (value.digest === undefined || /^sha256:[a-f0-9]{64}$/.test(String(value.digest)))
    );
  if (value.kind === 'implementation')
    return (
      exactKeys(value, ['kind', 'path', 'digest']) &&
      nonEmptyText(value.path) &&
      /^sha256:[a-f0-9]{64}$/.test(String(value.digest))
    );
  return (
    value.kind === 'task-evidence' &&
    exactKeys(value, ['kind', 'taskId', 'digest']) &&
    nonEmptyText(value.taskId) &&
    /^sha256:[a-f0-9]{64}$/.test(String(value.digest))
  );
}

function validOptionalSupportingReferences(value: Record<string, unknown>): boolean {
  return (
    !('supportingReferences' in value) ||
    (Array.isArray(value.supportingReferences) &&
      value.supportingReferences.length > 0 &&
      value.supportingReferences.length <= 100 &&
      value.supportingReferences.every(validSupportingReference))
  );
}

function validCriterionJudgment(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !isRecord(value.criterion) ||
    !exactKeys(value.criterion, ['storyId', 'ordinal']) ||
    !nonEmptyText(value.criterion.storyId) ||
    typeof value.criterion.ordinal !== 'number' ||
    !Number.isInteger(value.criterion.ordinal) ||
    value.criterion.ordinal < 1 ||
    !nonEmptyText(value.criterionId) ||
    (value.judgingAttempt !== undefined && !nonEmptyText(value.judgingAttempt)) ||
    !nonEmptyText(value.evidence) ||
    !nonEmptyText(value.rationale) ||
    !Array.isArray(value.requirementAssociations) ||
    !value.requirementAssociations.every(validAssociation) ||
    !Array.isArray(value.evidenceTaskIds) ||
    !value.evidenceTaskIds.every(nonEmptyText) ||
    !validOptionalSupportingReferences(value)
  )
    return false;

  if (value.grade === 'FIXABLE') {
    return (
      exactKeys(value, [
        'criterion',
        'criterionId',
        ...('judgingAttempt' in value ? ['judgingAttempt'] : []),
        'grade',
        'evidence',
        'rationale',
        'requirementAssociations',
        'evidenceTaskIds',
        'ownerTaskId',
        ...('supportingReferences' in value ? ['supportingReferences'] : []),
      ]) && nonEmptyText(value.ownerTaskId)
    );
  }
  if (value.grade === 'OVER_SCOPE') {
    return (
      exactKeys(value, [
        'criterion',
        'criterionId',
        ...('judgingAttempt' in value ? ['judgingAttempt'] : []),
        'grade',
        'evidence',
        'rationale',
        'requirementAssociations',
        'evidenceTaskIds',
        'intentRelation',
        ...('supportingReferences' in value ? ['supportingReferences'] : []),
      ]) &&
      (value.intentRelation === 'within' ||
        value.intentRelation === 'outside-harmless' ||
        value.intentRelation === 'outside-visible')
    );
  }
  return (
    (value.grade === 'PASS' || value.grade === 'PLAN_GAP') &&
    exactKeys(value, [
      'criterion',
      'criterionId',
      ...('judgingAttempt' in value ? ['judgingAttempt'] : []),
      'grade',
      'evidence',
      'rationale',
      'requirementAssociations',
      'evidenceTaskIds',
      ...('supportingReferences' in value ? ['supportingReferences'] : []),
    ])
  );
}

function validNoOwnerObservation(value: unknown): boolean {
  return (
    isRecord(value) &&
    exactKeys(value, ['presentationOrdinal', 'grade', 'evidence', 'rationale', 'intentRelation']) &&
    nonEmptyText(value.presentationOrdinal) &&
    isPrdAuditNoOwnerOrdinal(value.presentationOrdinal) &&
    value.grade === 'OVER_SCOPE' &&
    nonEmptyText(value.evidence) &&
    nonEmptyText(value.rationale) &&
    (value.intentRelation === 'within' ||
      value.intentRelation === 'outside-harmless' ||
      value.intentRelation === 'outside-visible')
  );
}

function validJudgment(value: unknown): value is PrdAuditJudgment {
  return (
    isRecord(value) &&
    exactKeys(value, ['version', 'criterionJudgments', 'noOwnerObservations']) &&
    value.version === PRD_AUDIT_JUDGMENT_CONTRACT_VERSION &&
    Array.isArray(value.criterionJudgments) &&
    value.criterionJudgments.every(validCriterionJudgment) &&
    Array.isArray(value.noOwnerObservations) &&
    value.noOwnerObservations.every(validNoOwnerObservation) &&
    new Set(value.noOwnerObservations.map((observation) => observation.presentationOrdinal)).size ===
      value.noOwnerObservations.length
  );
}

function validRecordedDisposition(value: unknown): value is PrdAuditRecordedDisposition {
  return (
    isRecord(value) &&
    exactKeys(value, ['criterionId', 'grade', 'decision', 'rationale', 'authority']) &&
    nonEmptyText(value.criterionId) &&
    (value.grade === 'PLAN_GAP' || value.grade === 'OVER_SCOPE') &&
    (value.decision === 'record' || value.decision === 'accept' || value.decision === 'refuse') &&
    nonEmptyText(value.rationale) &&
    nonEmptyText(value.authority)
  );
}

/**
 * The same settled outcome that closes the audit is eligible to carry replay
 * authority.  In particular, an OVER_SCOPE finding that is already within
 * intent, harmless outside intent, or explicitly accepted is not a latent
 * review failure.  An operator acceptance becomes authority only after its
 * durable disposition has been recorded; FIXABLE, PLAN_GAP, refusals, and
 * incomplete observations remain ineligible.
 */
export function hasSettledPrdAuditJudgment(
  value: PrdAuditJudgment,
  recordedDispositions: readonly PrdAuditRecordedDisposition[],
): boolean {
  const accepted = (id: string, grade: string) =>
    recordedDispositions.some(
      (disposition) =>
        disposition.criterionId === id && disposition.grade === grade && disposition.decision === 'accept',
    );
  const settled = (id: string, grade: string, relation: PrdAuditIntentRelation | undefined) =>
    grade === 'PASS' ||
    (grade === 'OVER_SCOPE' && (relation === 'within' || relation === 'outside-harmless' || accepted(id, grade)));
  return (
    value.criterionJudgments.every((judgment) =>
      settled(judgment.criterionId, judgment.grade, judgment.intentRelation),
    ) &&
    value.noOwnerObservations.every((observation) =>
      settled(observation.presentationOrdinal, observation.grade, observation.intentRelation),
    )
  );
}

/** A durable complete audit may not silently omit a projected criterion. */
function hasCompleteAssignmentJudgment(value: PrdAuditJudgment, assignment: PrdAuditAssignment | undefined): boolean {
  // Legacy typed evidence predates the assignment inventory. It cannot be
  // replay authority, but remains readable; whenever an assignment is
  // present it is authoritative and completeness is exact.
  if (assignment === undefined) return true;
  const expected = assignment.units.map((unit) => unit.criterionId.toLowerCase());
  const actual = value.criterionJudgments.map((judgment) => judgment.criterionId.toLowerCase());
  return (
    expected.length === actual.length &&
    new Set(expected).size === expected.length &&
    new Set(actual).size === actual.length &&
    actual.every((criterion) => expected.includes(criterion))
  );
}

function validAssignment(value: unknown): value is PrdAuditAssignment {
  if (!isRecord(value) || value.version !== PRD_AUDIT_ASSIGNMENT_VERSION || !Array.isArray(value.units)) return false;
  const keys = new Set<string>();
  const unitsValid = value.units.every((unit) => {
    if (!isRecord(unit) || typeof unit.criterionId !== 'string' || keys.has(unit.criterionId)) return false;
    keys.add(unit.criterionId);
    return (
      /^sha256:[a-f0-9]{64}$/.test(String(unit.sealedTextDigest)) &&
      Array.isArray(unit.requirementAssociations) &&
      unit.requirementAssociations.every(validAssociation) &&
      Array.isArray(unit.taskEvidence) &&
      Array.isArray(unit.dependencies) &&
      unit.dependencies.every(validSupportingReference)
    );
  });
  return (
    unitsValid &&
    (value.unassignableImplementation === undefined ||
      (Array.isArray(value.unassignableImplementation) &&
        value.unassignableImplementation.every(
          (entry) =>
            isRecord(entry) &&
            exactKeys(entry, ['path', 'digest']) &&
            nonEmptyText(entry.path) &&
            /^sha256:[a-f0-9]{64}$/.test(String(entry.digest)),
        )))
  );
}

/** Render a human-readable view. No machine reader may treat this text as authority. */
export function renderPrdAuditReport(value: PersistedPrdAuditVerdict): string {
  const lines = [
    '# PRD audit',
    '',
    `Status: ${value.complete ? 'complete' : 'incomplete'}`,
    `Attempt: ${value.attemptId}`,
    `Code stamp: ${value.codeStamp ?? 'unavailable'}`,
    '',
    '## Criterion judgments',
    ...value.judgment.criterionJudgments.map(
      (judgment) => `- ${judgment.criterionId}: ${judgment.grade} — ${judgment.evidence}`,
    ),
  ];
  if (value.judgment.noOwnerObservations.length > 0) {
    lines.push(
      '',
      '## No-owner observations',
      ...value.judgment.noOwnerObservations.map(
        (observation) => `- ${observation.presentationOrdinal}: ${observation.grade} — ${observation.evidence}`,
      ),
    );
  }
  if (value.diagnostics.length > 0)
    lines.push('', '## Diagnostics', ...value.diagnostics.map((diagnostic) => `- ${diagnostic}`));
  if (value.recordedDispositions.length > 0) {
    lines.push(
      '',
      '## Recorded dispositions',
      ...value.recordedDispositions.map(
        (disposition) =>
          `- ${disposition.criterionId}: ${disposition.grade} (${disposition.decision} by ${disposition.authority}) — ${disposition.rationale}`,
      ),
    );
  }
  return `${lines.join('\n')}\n`;
}

async function atomicWrite(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, 'utf8');
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/**
 * Persist only the current engine-supplied attempt identity and code stamp.
 * This writer never reads a prior artifact, so an older file cannot satisfy a
 * current-dispatch write handshake.
 */
export async function persistPrdAuditVerdict(
  worktree: string,
  evidence: PrdAuditVerdictEvidence,
  identity: Pick<PersistedPrdAuditVerdict, 'attemptId' | 'codeStamp'>,
  dependencies: PrdAuditVerdictStoreDependencies = {},
): Promise<PersistedPrdAuditVerdict> {
  if ((evidence.reviewCoverageInventory === undefined) !== (evidence.reviewCoverageAuthority === undefined)) {
    throw new PrdAuditVerdictPersistenceError(
      'authority',
      new Error('review coverage inventory and authority must be supplied together'),
    );
  }
  const capturedCoverage =
    evidence.reviewCoverageInventory === undefined
      ? undefined
      : captureReviewCoverage(evidence.reviewCoverageInventory, {
          ...evidence.reviewCoverageAuthority!,
          gate: 'prd_audit',
          attempt: identity.attemptId,
        });
  if (evidence.retainedReviewCoverage !== undefined && evidence.reviewCoverageInventory !== undefined) {
    throw new PrdAuditVerdictPersistenceError('authority', new Error('review coverage has two persistence sources'));
  }
  const coverage = capturedCoverage ?? evidence.retainedReviewCoverage;
  if (
    evidence.reviewCoverageInventory !== undefined &&
    (!evidence.complete ||
      !hasSettledPrdAuditJudgment(evidence.judgment, evidence.recordedDispositions) ||
      !hasCompleteAssignmentJudgment(evidence.judgment, evidence.assignment))
  ) {
    throw new PrdAuditVerdictPersistenceError(
      'authority',
      new Error('review coverage requires a complete successful judgment with valid engine bindings'),
    );
  }
  if (evidence.complete && !hasCompleteAssignmentJudgment(evidence.judgment, evidence.assignment)) {
    throw new PrdAuditVerdictPersistenceError(
      'authority',
      new Error('complete PRD audit requires exactly one judgment for every assigned criterion'),
    );
  }
  if (
    coverage !== undefined &&
    (!evidence.complete ||
      !hasSettledPrdAuditJudgment(evidence.judgment, evidence.recordedDispositions) ||
      coverage.gate !== 'prd_audit' ||
      coverage.attempt !== identity.attemptId)
  ) {
    throw new PrdAuditVerdictPersistenceError('authority', new Error('review coverage has an invalid settled binding'));
  }
  const {
    reviewCoverageInventory: _inventory,
    reviewCoverageAuthority: _authority,
    retainedReviewCoverage: _retainedCoverage,
    ...bareEvidence
  } = evidence;
  const value: PersistedPrdAuditVerdict = {
    ...bareEvidence,
    ...identity,
    ...(coverage === undefined ? {} : { reviewCoverage: coverage }),
  };
  const write = dependencies.write ?? atomicWrite;
  const render = dependencies.render ?? renderPrdAuditReport;
  try {
    await write(join(worktree, PRD_AUDIT_VERDICT_PATH), `${JSON.stringify(value, null, 2)}\n`);
  } catch (error) {
    throw new PrdAuditVerdictPersistenceError('authority', error);
  }
  try {
    await write(join(worktree, PRD_AUDIT_REPORT_PATH), render(value));
  } catch (error) {
    throw new PrdAuditVerdictPersistenceError('report', error);
  }
  try {
    await recordPrdAuditLap(worktree, value, dependencies.events);
  } catch (error) {
    throw new PrdAuditVerdictPersistenceError('history', error);
  }
  return value;
}

/** The sole authority reader for PRD-audit verdict consumers. */
export async function readPrdAuditVerdict(worktree: string): Promise<ReadPrdAuditVerdictResult> {
  const path = join(worktree, PRD_AUDIT_VERDICT_PATH);
  let contents: string;
  try {
    contents = await readFile(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT'
      ? { kind: 'absent' }
      : {
          kind: 'unreadable',
          reason: `${PRD_AUDIT_VERDICT_PATH} has invalid evidence: unreadable typed evidence: ${error instanceof Error ? error.message : String(error)}`,
        };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(contents);
  } catch (error) {
    return {
      kind: 'unreadable',
      reason: `${PRD_AUDIT_VERDICT_PATH} has invalid evidence: corrupt typed evidence: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (
    isRecord(raw) &&
    isRecord(raw.judgment) &&
    typeof raw.judgment.version === 'string' &&
    raw.judgment.version !== PRD_AUDIT_JUDGMENT_CONTRACT_VERSION
  ) {
    return {
      kind: 'unreadable',
      reason: `${PRD_AUDIT_VERDICT_PATH} has invalid evidence: unsupported typed evidence version ${raw.judgment.version}`,
    };
  }
  const expectedKeys = [
    'attemptId',
    'codeStamp',
    'complete',
    'judgment',
    'diagnostics',
    'recordedDispositions',
    ...(raw && isRecord(raw) && raw.assignment !== undefined ? ['assignment'] : []),
    ...(raw && isRecord(raw) && raw.reviewCoverage !== undefined ? ['reviewCoverage'] : []),
  ];
  if (
    !isRecord(raw) ||
    !exactKeys(raw, expectedKeys) ||
    !nonEmptyText(raw.attemptId) ||
    (raw.codeStamp !== null && !nonEmptyText(raw.codeStamp)) ||
    typeof raw.complete !== 'boolean' ||
    !validJudgment(raw.judgment) ||
    !Array.isArray(raw.diagnostics) ||
    !raw.diagnostics.every(nonEmptyText) ||
    !Array.isArray(raw.recordedDispositions) ||
    !raw.recordedDispositions.every(validRecordedDisposition) ||
    (raw.assignment !== undefined && !validAssignment(raw.assignment)) ||
    (raw.complete &&
      !hasCompleteAssignmentJudgment(
        raw.judgment as PrdAuditJudgment,
        raw.assignment as PrdAuditAssignment | undefined,
      ))
  ) {
    return { kind: 'unreadable', reason: `${PRD_AUDIT_VERDICT_PATH} has invalid evidence: invalid persisted envelope` };
  }
  const coverage = raw.reviewCoverage === undefined ? undefined : parseReviewCoverage(raw.reviewCoverage);
  if (
    coverage !== undefined &&
    (coverage.kind !== 'available' ||
      coverage.coverage.gate !== 'prd_audit' ||
      coverage.coverage.attempt !== raw.attemptId ||
      !raw.complete ||
      raw.diagnostics.length > 0 ||
      !hasSettledPrdAuditJudgment(
        raw.judgment as PrdAuditJudgment,
        raw.recordedDispositions as PrdAuditRecordedDisposition[],
      ))
  ) {
    return {
      kind: 'unreadable',
      reason: `${PRD_AUDIT_VERDICT_PATH} has invalid evidence: invalid review coverage binding`,
    };
  }
  return {
    kind: 'present',
    value: {
      attemptId: raw.attemptId,
      codeStamp: raw.codeStamp,
      complete: raw.complete,
      judgment: raw.judgment,
      diagnostics: raw.diagnostics,
      recordedDispositions: raw.recordedDispositions,
      ...(raw.assignment === undefined ? {} : { assignment: raw.assignment }),
      ...(coverage?.kind === 'available' ? { reviewCoverage: coverage.coverage } : {}),
    },
  };
}
