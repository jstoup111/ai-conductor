import { normalizePlanTaskId, resolvePlanTaskReference } from './plan-task-parse.js';

/** The versioned, engine-owned output contract for PRD-audit judgments. */
export const PRD_AUDIT_JUDGMENT_CONTRACT_VERSION = 'v1' as const;

/** One grammar for the reviewer-facing, non-story observation locator. */
export function formatPrdAuditNoOwnerOrdinal(ordinal: number): string {
  return `NC-${ordinal}`;
}

/** Accept the engine-minted form plus the retired dotted form in historical evidence. */
export function isPrdAuditNoOwnerOrdinal(value: string): boolean {
  return /^NC[-.]\d+$/i.test(value);
}

export const PRD_AUDIT_JUDGMENT_GRADES = ['PASS', 'FIXABLE', 'PLAN_GAP', 'OVER_SCOPE'] as const;
export type PrdAuditJudgmentGrade = (typeof PRD_AUDIT_JUDGMENT_GRADES)[number];
export type PrdAuditIntentRelation = 'within' | 'outside-harmless' | 'outside-visible';

export interface PrdAuditCriterionReference {
  readonly storyId: string;
  readonly ordinal: number;
}

export interface PrdAuditRequirementAssociation {
  readonly path: string;
  readonly requirementId: string;
}

/** An engine-minted dependency identity supporting a fresh criterion grade. */
export type PrdAuditSupportingReference =
  | { readonly kind: 'criterion'; readonly id: string; readonly digest: string }
  | { readonly kind: 'requirement'; readonly path: string; readonly requirementId: string }
  | { readonly kind: 'task-evidence'; readonly taskId: string; readonly digest: string }
  | { readonly kind: 'implementation'; readonly path: string; readonly digest: string };

export interface PrdAuditCriterionJudgment {
  readonly criterion: PrdAuditCriterionReference;
  /** Canonical, active criterion id added by the engine after resolution. */
  readonly criterionId: string;
  /** Engine-stamped attempt that actually produced this criterion's grade.
   * Optional keeps historical verdicts readable. */
  readonly judgingAttempt?: string;
  readonly grade: PrdAuditJudgmentGrade;
  readonly evidence: string;
  readonly rationale: string;
  readonly requirementAssociations: readonly PrdAuditRequirementAssociation[];
  readonly evidenceTaskIds: readonly string[];
  /** Required for scoped fresh judgments; retained legacy results omit it. */
  readonly supportingReferences?: readonly PrdAuditSupportingReference[];
  readonly ownerTaskId?: string;
  readonly intentRelation?: PrdAuditIntentRelation;
}

export interface PrdAuditNoOwnerObservation {
  readonly presentationOrdinal: string;
  readonly grade: 'OVER_SCOPE';
  readonly evidence: string;
  readonly rationale: string;
  readonly intentRelation: PrdAuditIntentRelation;
}

export interface PrdAuditJudgment {
  readonly version: typeof PRD_AUDIT_JUDGMENT_CONTRACT_VERSION;
  readonly criterionJudgments: readonly PrdAuditCriterionJudgment[];
  readonly noOwnerObservations: readonly PrdAuditNoOwnerObservation[];
}

/** The independently resolved, feature-scoped references a reviewer may cite. */
export interface PrdAuditJudgmentContext {
  readonly criteria: readonly {
    readonly id: string;
    /** Canonical source-qualified story coverage from the current projection. */
    readonly requirementAssociations?: readonly PrdAuditRequirementAssociation[];
    /** Legacy unqualified story coverage, accepted only when a requirement id is unique. */
    readonly requirementIds?: readonly string[];
  }[];
  readonly requirements: readonly (
    | { readonly path: string; readonly requirementId: string }
    | { readonly path: string; readonly id: string }
    | { readonly path: string; readonly requirements: readonly { readonly id: string }[] }
  )[];
  /** Requirements discharged by the audited feature's committed coherence waiver. */
  readonly waivedRequirements?: readonly PrdAuditRequirementAssociation[];
  /** Canonical active task ids. `tasks` is retained for projection-shaped callers. */
  readonly activeTaskIds?: ReadonlySet<string> | readonly string[];
  /** Compatibility alias for callers that already hold the active-id set. */
  readonly taskIds?: ReadonlySet<string> | readonly string[];
  readonly tasks?: readonly { readonly id: string }[];
  /** Complete engine-owned references for the currently assigned units. */
  readonly supportingReferences?: readonly PrdAuditSupportingReference[];
  /** Managed scoped dispatches require a bounded structured support claim. */
  readonly requireSupportingReferences?: boolean;
}

export type ValidatePrdAuditJudgmentResult =
  | { readonly ok: true; readonly judgment: PrdAuditJudgment }
  | { readonly ok: false; readonly judgment?: PrdAuditJudgment; readonly diagnostics: readonly string[] };

const NON_BLANK_STRING = { type: 'string', minLength: 1 } as const;
const INTENT_RELATIONS = ['within', 'outside-harmless', 'outside-visible'] as const;

const criterionReferenceSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['storyId', 'ordinal'],
  properties: { storyId: NON_BLANK_STRING, ordinal: { type: 'integer', minimum: 1 } },
} as const;

const requirementAssociationSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'requirementId'],
  properties: { path: NON_BLANK_STRING, requirementId: NON_BLANK_STRING },
} as const;

const supportingReferenceSchema = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'id', 'digest'],
      properties: { kind: { const: 'criterion' }, id: NON_BLANK_STRING, digest: NON_BLANK_STRING },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'path', 'requirementId'],
      properties: { kind: { const: 'requirement' }, path: NON_BLANK_STRING, requirementId: NON_BLANK_STRING },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'taskId', 'digest'],
      properties: { kind: { const: 'task-evidence' }, taskId: NON_BLANK_STRING, digest: NON_BLANK_STRING },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'path', 'digest'],
      properties: { kind: { const: 'implementation' }, path: NON_BLANK_STRING, digest: NON_BLANK_STRING },
    },
  ],
} as const;

const baseCriterionProperties = {
  criterion: criterionReferenceSchema,
  grade: { type: 'string', enum: PRD_AUDIT_JUDGMENT_GRADES },
  evidence: NON_BLANK_STRING,
  rationale: NON_BLANK_STRING,
  requirementAssociations: { type: 'array', items: requirementAssociationSchema },
  evidenceTaskIds: { type: 'array', items: NON_BLANK_STRING },
  supportingReferences: { type: 'array', items: supportingReferenceSchema },
  ownerTaskId: NON_BLANK_STRING,
  intentRelation: { type: 'string', enum: INTENT_RELATIONS },
} as const;

function criterionBranch(grade: PrdAuditJudgmentGrade, optional: readonly ('ownerTaskId' | 'intentRelation')[] = []) {
  const required = [
    'criterion',
    'grade',
    'evidence',
    'rationale',
    'requirementAssociations',
    'evidenceTaskIds',
  ] as string[];
  if (!optional.includes('ownerTaskId') && grade === 'FIXABLE') required.push('ownerTaskId');
  if (!optional.includes('intentRelation') && grade === 'OVER_SCOPE') required.push('intentRelation');
  const properties = {
    ...baseCriterionProperties,
    grade: { const: grade },
  };
  const permitted = Object.fromEntries(
    Object.entries(properties).filter(
      ([key]) =>
        !((key === 'ownerTaskId' && grade !== 'FIXABLE') || (key === 'intentRelation' && grade !== 'OVER_SCOPE')),
    ),
  );
  return { type: 'object', additionalProperties: false, required, properties: permitted } as const;
}

const noOwnerProperties = {
  grade: { const: 'OVER_SCOPE' },
  evidence: NON_BLANK_STRING,
  rationale: NON_BLANK_STRING,
  intentRelation: { type: 'string', enum: INTENT_RELATIONS },
} as const;

/** Engine-owned schema passed unchanged to provider-native schema adapters. */
export const PRD_AUDIT_JUDGMENT_SCHEMA = deepFreeze({
  type: 'object',
  additionalProperties: false,
  required: ['version', 'criterionJudgments', 'noOwnerObservations'],
  properties: {
    version: { const: PRD_AUDIT_JUDGMENT_CONTRACT_VERSION },
    criterionJudgments: {
      type: 'array',
      items: {
        oneOf: [
          criterionBranch('PASS'),
          criterionBranch('FIXABLE'),
          criterionBranch('PLAN_GAP'),
          criterionBranch('OVER_SCOPE'),
        ],
      },
    },
    noOwnerObservations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['grade', 'evidence', 'rationale', 'intentRelation'],
        properties: noOwnerProperties,
      },
    },
  },
} as const);

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Render the provider-visible result shape by walking any JSON Schema object. */
export function renderPrdAuditJudgmentShape(schema: unknown): string {
  if (!record(schema)) return 'unknown';
  if (Array.isArray(schema.enum)) return `one of ${schema.enum.map((value) => JSON.stringify(value)).join(', ')}`;
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.oneOf))
    return schema.oneOf.map((alternative) => renderPrdAuditJudgmentShape(alternative)).join(' | ');
  if (schema.type === 'array') return `array of ${renderPrdAuditJudgmentShape(schema.items)}`;
  if (schema.type === 'object' || record(schema.properties)) {
    const properties = record(schema.properties) ? schema.properties : {};
    return `{ ${Object.entries(properties)
      .map(([name, property]) => `\`${name}\`: ${renderPrdAuditJudgmentShape(property)}`)
      .join(', ')} }`;
  }
  return typeof schema.type === 'string' ? schema.type : 'unknown';
}

function nonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}

function isGrade(value: unknown): value is PrdAuditJudgmentGrade {
  return typeof value === 'string' && (PRD_AUDIT_JUDGMENT_GRADES as readonly string[]).includes(value);
}

function isIntentRelation(value: unknown): value is PrdAuditIntentRelation {
  return typeof value === 'string' && (INTENT_RELATIONS as readonly string[]).includes(value);
}

function criterionId(reference: PrdAuditCriterionReference): string {
  return `S${reference.storyId}.${reference.ordinal}`;
}

function activeTaskIds(context: PrdAuditJudgmentContext): ReadonlySet<string> {
  const ids = context.activeTaskIds ?? context.taskIds ?? context.tasks?.map((task) => task.id) ?? [];
  return new Set(Array.from(ids, normalizePlanTaskId));
}

function requirementKeys(context: PrdAuditJudgmentContext): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const source of context.requirements) {
    if ('requirements' in source) {
      for (const requirement of source.requirements) keys.add(`${source.path}\u0000${requirement.id}`);
    } else {
      keys.add(`${source.path}\u0000${'requirementId' in source ? source.requirementId : source.id}`);
    }
  }
  return keys;
}

function parseAssociations(
  value: unknown,
  field: string,
  requirements: ReadonlySet<string>,
  diagnostics: string[],
): PrdAuditRequirementAssociation[] | undefined {
  if (!Array.isArray(value)) {
    diagnostics.push(`${field} must be an array of path-qualified requirement associations`);
    return undefined;
  }
  const associations: PrdAuditRequirementAssociation[] = [];
  let invalid = false;
  for (const [index, entry] of value.entries()) {
    const entryField = `${field}[${index}]`;
    if (
      !record(entry) ||
      !exactKeys(entry, ['path', 'requirementId']) ||
      !nonEmptyText(entry.path) ||
      !nonEmptyText(entry.requirementId)
    ) {
      diagnostics.push(`${entryField} requires exactly non-empty path and requirementId`);
      invalid = true;
      continue;
    }
    if (!requirements.has(`${entry.path}\u0000${entry.requirementId}`)) {
      diagnostics.push(`${entryField} does not resolve requirement ${entry.path}:${entry.requirementId}`);
      invalid = true;
      continue;
    }
    associations.push({ path: entry.path, requirementId: entry.requirementId });
  }
  return invalid ? undefined : associations;
}

function parseEvidenceTaskIds(
  value: unknown,
  field: string,
  taskIds: ReadonlySet<string>,
  diagnostics: string[],
): string[] | undefined {
  if (!Array.isArray(value) || !value.every(nonEmptyText)) {
    diagnostics.push(`${field} must be an array of non-empty task ids`);
    return undefined;
  }
  const resolved: string[] = [];
  let invalid = false;
  for (const [index, raw] of value.entries()) {
    const resolution = resolvePlanTaskReference(raw, taskIds);
    if (resolution.kind !== 'resolved') {
      diagnostics.push(
        `${field}[${index}] ${resolution.kind === 'unresolvable' ? `does not resolve active task ${resolution.ids.join(', ')}` : 'must use the shared active-plan task-id grammar'}`,
      );
      invalid = true;
      continue;
    }
    for (const id of resolution.ids) if (!resolved.includes(id)) resolved.push(id);
  }
  return invalid ? undefined : resolved;
}

function supportingReferenceIdentity(reference: PrdAuditSupportingReference): string {
  return reference.kind === 'criterion'
    ? `criterion\u0000${reference.id}\u0000${reference.digest}`
    : reference.kind === 'requirement'
      ? `requirement\u0000${reference.path}\u0000${reference.requirementId}`
      : reference.kind === 'task-evidence'
        ? `task-evidence\u0000${reference.taskId}\u0000${reference.digest}`
        : `implementation\u0000${reference.path}\u0000${reference.digest}`;
}

function parseSupportingReferences(
  value: unknown,
  field: string,
  allowed: ReadonlySet<string>,
  required: boolean,
  diagnostics: string[],
): PrdAuditSupportingReference[] | undefined {
  if (value === undefined && !required) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    diagnostics.push(`${field} must be a non-empty bounded array of engine-assigned structured references`);
    return undefined;
  }
  if (value.length > 100) {
    diagnostics.push(`${field} exceeds the 100-reference limit`);
    return undefined;
  }
  const parsed: PrdAuditSupportingReference[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const entryField = `${field}[${index}]`;
    if (!record(entry) || typeof entry.kind !== 'string') {
      diagnostics.push(`${entryField} must be an engine-assigned structured reference`);
      continue;
    }
    let reference: PrdAuditSupportingReference | undefined;
    if (
      entry.kind === 'criterion' &&
      exactKeys(entry, ['kind', 'id', 'digest']) &&
      nonEmptyText(entry.id) &&
      typeof entry.digest === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(entry.digest)
    ) {
      reference = { kind: 'criterion', id: entry.id, digest: entry.digest };
    } else if (
      entry.kind === 'requirement' &&
      exactKeys(entry, ['kind', 'path', 'requirementId']) &&
      nonEmptyText(entry.path) &&
      nonEmptyText(entry.requirementId)
    ) {
      reference = { kind: 'requirement', path: entry.path, requirementId: entry.requirementId };
    } else if (
      entry.kind === 'task-evidence' &&
      exactKeys(entry, ['kind', 'taskId', 'digest']) &&
      nonEmptyText(entry.taskId) &&
      typeof entry.digest === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(entry.digest)
    ) {
      reference = { kind: 'task-evidence', taskId: entry.taskId, digest: entry.digest };
    } else if (
      entry.kind === 'implementation' &&
      exactKeys(entry, ['kind', 'path', 'digest']) &&
      nonEmptyText(entry.path) &&
      typeof entry.digest === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(entry.digest)
    ) {
      reference = { kind: 'implementation', path: entry.path, digest: entry.digest };
    }
    if (reference === undefined) {
      diagnostics.push(
        `${entryField} must identify exactly one bounded criterion, requirement, task-evidence, or implementation reference`,
      );
      continue;
    }
    const identity = supportingReferenceIdentity(reference);
    if (!allowed.has(identity))
      diagnostics.push(`${entryField} does not resolve an engine-assigned supporting reference`);
    else if (seen.has(identity)) diagnostics.push(`${entryField} duplicates a supporting reference`);
    else {
      seen.add(identity);
      parsed.push(reference);
    }
  }
  return diagnostics.some((diagnostic) => diagnostic.startsWith(field)) ? undefined : parsed;
}

function parseCriterionReference(
  value: unknown,
  field: string,
  criteria: ReadonlyMap<string, string>,
  diagnostics: string[],
): { reference: PrdAuditCriterionReference; id: string } | undefined {
  if (
    !record(value) ||
    !exactKeys(value, ['storyId', 'ordinal']) ||
    !nonEmptyText(value.storyId) ||
    typeof value.ordinal !== 'number' ||
    !Number.isInteger(value.ordinal) ||
    value.ordinal < 1
  ) {
    diagnostics.push(`${field} requires exactly non-empty storyId and positive whole-number ordinal`);
    return undefined;
  }
  const reference = { storyId: value.storyId, ordinal: value.ordinal };
  const id = criteria.get(criterionId(reference).toLowerCase());
  if (id === undefined) {
    diagnostics.push(`${field} does not resolve active criterion ${criterionId(reference)}`);
    return undefined;
  }
  return { reference, id };
}

function validBase(
  value: Record<string, unknown>,
  field: string,
  diagnostics: string[],
): value is Record<string, unknown> & {
  evidence: string;
  rationale: string;
  grade: PrdAuditJudgmentGrade;
} {
  if (!isGrade(value.grade)) {
    diagnostics.push(`${field}.grade must be one of ${PRD_AUDIT_JUDGMENT_GRADES.join(', ')}`);
    return false;
  }
  if (!nonEmptyText(value.evidence)) {
    diagnostics.push(`${field}.evidence must be non-empty`);
    return false;
  }
  if (!nonEmptyText(value.rationale)) {
    diagnostics.push(`${field}.rationale must be non-empty`);
    return false;
  }
  return true;
}

/**
 * Strip every engine-added field (criterionId, judgingAttempt, presentationOrdinal) so an
 * already-validated judgment can be re-run through `validatePrdAuditJudgment`, which rejects
 * reviewer-supplied engine fields.
 */
export function toReviewerShapedPrdAuditJudgment(
  judgment: Pick<PrdAuditJudgment, 'criterionJudgments' | 'noOwnerObservations'>,
) {
  return {
    version: PRD_AUDIT_JUDGMENT_CONTRACT_VERSION,
    criterionJudgments: judgment.criterionJudgments.map(
      ({ criterionId: _criterionId, judgingAttempt: _judgingAttempt, ...reviewerFields }) => reviewerFields,
    ),
    noOwnerObservations: judgment.noOwnerObservations.map(
      ({ presentationOrdinal: _presentationOrdinal, ...reviewerFields }) => reviewerFields,
    ),
  };
}

/**
 * Validate a provider's terminal structured result and resolve every reference against the
 * independently prepared feature context. The engine, never the reviewer, adds display IDs.
 */
export function validatePrdAuditJudgment(
  input: unknown,
  context: PrdAuditJudgmentContext,
): ValidatePrdAuditJudgmentResult {
  const diagnostics: string[] = [];
  if (!record(input)) return { ok: false, diagnostics: ['root must be a judgment object'] };
  const rootKeys = ['version', 'criterionJudgments', 'noOwnerObservations'];
  const reviewerAuthorityRootFields = ['accept', 'refuse', 'engineIdentity', 'codeStamp', 'recordedDisposition'];
  const unsupportedRootFields = Object.keys(input).filter((key) => !rootKeys.includes(key));
  if (
    unsupportedRootFields.length > 0 &&
    unsupportedRootFields.every((field) => reviewerAuthorityRootFields.includes(field))
  ) {
    return {
      ok: false,
      diagnostics: unsupportedRootFields.map(
        (field) => `root.${field} is an unsupported reviewer-supplied authority field`,
      ),
    };
  }
  if (!exactKeys(input, rootKeys)) {
    return { ok: false, diagnostics: ['root permits only version, criterionJudgments, and noOwnerObservations'] };
  }
  if (input.version !== PRD_AUDIT_JUDGMENT_CONTRACT_VERSION) {
    return { ok: false, diagnostics: [`version must be ${PRD_AUDIT_JUDGMENT_CONTRACT_VERSION}`] };
  }
  if (!Array.isArray(input.criterionJudgments) || !Array.isArray(input.noOwnerObservations)) {
    return { ok: false, diagnostics: ['criterionJudgments and noOwnerObservations must be arrays'] };
  }

  const criteria = new Map<string, string>();
  for (const criterion of context.criteria) {
    if (nonEmptyText(criterion.id)) criteria.set(criterion.id.toLowerCase(), criterion.id);
  }
  const requirements = requirementKeys(context);
  const waivedRequirements = new Set(
    (context.waivedRequirements ?? []).map((requirement) => `${requirement.path}\u0000${requirement.requirementId}`),
  );
  const taskIds = activeTaskIds(context);
  const criterionJudgments: PrdAuditCriterionJudgment[] = [];
  const criterionJudgmentIndexes: number[] = [];

  for (const [index, raw] of input.criterionJudgments.entries()) {
    const field = `criterionJudgments[${index}]`;
    if (!record(raw)) {
      diagnostics.push(`${field} must be a judgment object`);
      continue;
    }
    if (!validBase(raw, field, diagnostics)) continue;
    const permitted =
      raw.grade === 'FIXABLE'
        ? ['criterion', 'grade', 'evidence', 'rationale', 'requirementAssociations', 'evidenceTaskIds', 'ownerTaskId']
        : raw.grade === 'OVER_SCOPE'
          ? [
              'criterion',
              'grade',
              'evidence',
              'rationale',
              'requirementAssociations',
              'evidenceTaskIds',
              'intentRelation',
            ]
          : ['criterion', 'grade', 'evidence', 'rationale', 'requirementAssociations', 'evidenceTaskIds'];
    const permittedWithSupporting = [...permitted, 'supportingReferences'];
    if (!exactKeys(raw, 'supportingReferences' in raw ? permittedWithSupporting : permitted)) {
      diagnostics.push(
        raw.grade === 'OVER_SCOPE' && !('intentRelation' in raw)
          ? `${field}.intentRelation is required for OVER_SCOPE`
          : `${field} has unsupported fields or is missing required fields for grade ${raw.grade}`,
      );
      continue;
    }
    const criterion = parseCriterionReference(raw.criterion, `${field}.criterion`, criteria, diagnostics);
    const associations = parseAssociations(
      raw.requirementAssociations,
      `${field}.requirementAssociations`,
      requirements,
      diagnostics,
    );
    const evidenceTaskIds = parseEvidenceTaskIds(raw.evidenceTaskIds, `${field}.evidenceTaskIds`, taskIds, diagnostics);
    const allowedSupportingReferences = new Set((context.supportingReferences ?? []).map(supportingReferenceIdentity));
    const supportingReferences = parseSupportingReferences(
      raw.supportingReferences,
      `${field}.supportingReferences`,
      allowedSupportingReferences,
      context.requireSupportingReferences === true,
      diagnostics,
    );
    if (
      criterion === undefined ||
      associations === undefined ||
      evidenceTaskIds === undefined ||
      (context.requireSupportingReferences === true && supportingReferences === undefined)
    )
      continue;
    if (raw.grade === 'FIXABLE') {
      if (!nonEmptyText(raw.ownerTaskId)) {
        diagnostics.push(`${field}.ownerTaskId must identify exactly one active task for FIXABLE`);
        continue;
      }
      const owner = resolvePlanTaskReference(raw.ownerTaskId, taskIds);
      if (owner.kind !== 'resolved' || owner.ids.length !== 1) {
        diagnostics.push(`${field}.ownerTaskId must identify exactly one active task for FIXABLE`);
        continue;
      }
      criterionJudgments.push({
        criterion: criterion.reference,
        criterionId: criterion.id,
        grade: raw.grade,
        evidence: raw.evidence,
        rationale: raw.rationale,
        requirementAssociations: associations,
        evidenceTaskIds,
        ...(supportingReferences === undefined ? {} : { supportingReferences }),
        ownerTaskId: owner.ids[0],
      });
      criterionJudgmentIndexes.push(index);
      continue;
    }
    if (raw.grade === 'OVER_SCOPE') {
      if (!isIntentRelation(raw.intentRelation)) {
        diagnostics.push(`${field}.intentRelation must be one of ${INTENT_RELATIONS.join(', ')}`);
        continue;
      }
      criterionJudgments.push({
        criterion: criterion.reference,
        criterionId: criterion.id,
        grade: raw.grade,
        evidence: raw.evidence,
        rationale: raw.rationale,
        requirementAssociations: associations,
        evidenceTaskIds,
        ...(supportingReferences === undefined ? {} : { supportingReferences }),
        intentRelation: raw.intentRelation,
      });
      criterionJudgmentIndexes.push(index);
      continue;
    }
    criterionJudgments.push({
      criterion: criterion.reference,
      criterionId: criterion.id,
      grade: raw.grade,
      evidence: raw.evidence,
      rationale: raw.rationale,
      requirementAssociations: associations,
      evidenceTaskIds,
      ...(supportingReferences === undefined ? {} : { supportingReferences }),
    });
    criterionJudgmentIndexes.push(index);
  }

  const carriersByCriterionId = new Map<string, number[]>();
  for (const [index, judgment] of criterionJudgments.entries()) {
    const normalizedCriterionId = judgment.criterionId.toLowerCase();
    const carriers = carriersByCriterionId.get(normalizedCriterionId) ?? [];
    carriers.push(index);
    carriersByCriterionId.set(normalizedCriterionId, carriers);
  }
  const duplicateCriterionIndexes = new Set<number>();
  for (const carriers of carriersByCriterionId.values()) {
    if (carriers.length < 2) continue;
    const duplicateCriterionId = criterionJudgments[carriers[0]].criterionId;
    for (const carrier of carriers) {
      duplicateCriterionIndexes.add(carrier);
      diagnostics.push(
        `criterionJudgments[${criterionJudgmentIndexes[carrier]}].criterion duplicates normalized criterion ${duplicateCriterionId}`,
      );
    }
  }

  const noOwnerObservations: PrdAuditNoOwnerObservation[] = [];
  for (const [index, raw] of input.noOwnerObservations.entries()) {
    const field = `noOwnerObservations[${index}]`;
    if (!record(raw)) {
      diagnostics.push(`${field} must be a judgment object`);
      continue;
    }
    if (!validBase(raw, field, diagnostics)) continue;
    const permitted = ['grade', 'evidence', 'rationale', 'intentRelation'];
    const unexpected = Object.keys(raw).find((key) => !permitted.includes(key));
    if (!exactKeys(raw, permitted) || raw.grade !== 'OVER_SCOPE') {
      diagnostics.push(
        raw.grade === 'OVER_SCOPE' && !('intentRelation' in raw)
          ? `${field}.intentRelation is required for OVER_SCOPE`
          : `${field}${unexpected === undefined ? '' : `.${unexpected}`} permits only OVER_SCOPE with evidence, rationale, and intentRelation`,
      );
      continue;
    }
    if (!isIntentRelation(raw.intentRelation)) {
      diagnostics.push(`${field}.intentRelation must be one of ${INTENT_RELATIONS.join(', ')}`);
      continue;
    }
    noOwnerObservations.push({
      presentationOrdinal: formatPrdAuditNoOwnerOrdinal(noOwnerObservations.length + 1),
      grade: 'OVER_SCOPE',
      evidence: raw.evidence,
      rationale: raw.rationale,
      intentRelation: raw.intentRelation,
    });
  }

  const judgment = {
    version: PRD_AUDIT_JUDGMENT_CONTRACT_VERSION,
    criterionJudgments: criterionJudgments.filter((_, index) => !duplicateCriterionIndexes.has(index)),
    noOwnerObservations,
  };
  const judgedCriteria = new Set(judgment.criterionJudgments.map((entry) => entry.criterionId.toLowerCase()));
  for (const [normalizedCriterionId, criterionId] of criteria) {
    if (!judgedCriteria.has(normalizedCriterionId)) diagnostics.push(`criterion ${criterionId} is missing a judgment`);
  }
  // An association says a reviewer considered a requirement; it is not story
  // coverage. A requirement is discharged only by the engine-projected story
  // mapping or by an explicit PLAN_GAP judgment for that requirement.
  const planGapRequirements = new Set(
    judgment.criterionJudgments
      .filter((entry) => entry.grade === 'PLAN_GAP')
      .flatMap((entry) =>
        entry.requirementAssociations.map((association) => `${association.path}\u0000${association.requirementId}`),
      ),
  );
  const requirementsById = new Map<string, string[]>();
  for (const requirement of requirements) {
    const [, requirementId] = requirement.split('\u0000');
    const matchingRequirements = requirementsById.get(requirementId.toUpperCase()) ?? [];
    matchingRequirements.push(requirement);
    requirementsById.set(requirementId.toUpperCase(), matchingRequirements);
  }
  const sourceQualifiedStoryCoverage = new Set(
    context.criteria.flatMap((criterion) =>
      (criterion.requirementAssociations ?? [])
        .map((association) => `${association.path}\u0000${association.requirementId}`)
        .filter((association) => requirements.has(association)),
    ),
  );
  const hasSourceQualifiedCoverage = context.criteria.some(
    (criterion) => criterion.requirementAssociations !== undefined,
  );
  const legacyStoryCoverage = new Set(
    context.criteria.flatMap((criterion) =>
      (criterion.requirementIds ?? []).flatMap((requirementId) => {
        const matchingRequirements = requirementsById.get(requirementId.toUpperCase()) ?? [];
        return matchingRequirements.length === 1 ? matchingRequirements : [];
      }),
    ),
  );
  const storyCoveredRequirements = hasSourceQualifiedCoverage ? sourceQualifiedStoryCoverage : legacyStoryCoverage;
  const hasProjectedCoverage = context.criteria.some(
    (criterion) => criterion.requirementAssociations !== undefined || criterion.requirementIds !== undefined,
  );
  const associatedRequirements = new Set(
    judgment.criterionJudgments.flatMap((entry) =>
      entry.requirementAssociations.map((association) => `${association.path}\u0000${association.requirementId}`),
    ),
  );
  for (const requirement of requirements) {
    if (waivedRequirements.has(requirement)) continue;
    // Compatibility callers that predate the projection have no story map;
    // the managed runner always supplies one and never takes this fallback.
    const coveredByStory = hasProjectedCoverage
      ? storyCoveredRequirements.has(requirement)
      : associatedRequirements.has(requirement);
    if (!coveredByStory && !planGapRequirements.has(requirement)) {
      const [path, requirementId] = requirement.split('\u0000');
      diagnostics.push(`requirement ${path}:${requirementId} lacks a criterion association or valid PLAN_GAP evidence`);
    }
  }
  if (diagnostics.length === 0) return { ok: true, judgment };
  return judgment.criterionJudgments.length > 0 || judgment.noOwnerObservations.length > 0
    ? { ok: false, judgment, diagnostics }
    : { ok: false, diagnostics };
}
