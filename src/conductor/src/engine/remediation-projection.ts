import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  REMEDIATION_EXISTING_TASK_DISPOSITION,
  REMEDIATION_HALT_CATEGORIES,
  REMEDIATION_PUBLICATION_DISPOSITION,
  REMEDIATION_TARGET_STEPS,
  readActivePlanText,
  readCurrentPrdAuditVerdict,
  type CompletionContext,
  type RemediationDisposition,
  type RemediationHaltCategory,
} from './artifacts.js';
import { readAsBuiltVerdict } from './as-built-verdict-store.js';
import type { AsBuiltGoverningReference } from './as-built-contract.js';
import { AS_BUILT_PROJECTION_LIMITS, type AsBuiltProjectionLimits } from './as-built-projection.js';
import {
  isEngineStampedAsBuiltFindingId,
  readKickbackLedgerResult,
  readPendingAsBuiltRemediationFindings,
  type KickbackLedgerReadResult,
  type PendingAsBuiltRemediationFinding,
  type PendingAsBuiltRemediationFindingsReadResult,
} from './kickback-ledger.js';
import { parsePlanTaskDoneWhen, parsePlanTaskTitles } from './plan-task-parse.js';
import type { RefusalReworkEvidence } from './prd-widening-refusal-rework.js';
import {
  asBuiltCasesForState,
  readRemediationCaseStoreFeature,
  RemediationCaseStore,
} from './remediation-case-store.js';
import type { RemediationCaseAsBuiltRecord } from './remediation-case-store.js';
import { slugify } from './worktree.js';

/** Incremented only when the deterministic remediation input contract changes. */
export const REMEDIATION_PROJECTION_VERSION = 3;

export type RemediationProjectionSource =
  'validation-group' | 'prd-audit' | 'as-built' | 'build-stall' | 'finish-verification';

export type RemediationRequiredReference =
  | {
      readonly kind: 'prd-criterion';
      readonly id: string;
      readonly sourceGate: 'prd_audit';
      readonly ownerTaskId: string;
      readonly summary: string;
    }
  | {
      readonly kind: 'as-built-finding';
      readonly id: string;
      readonly sourceGate: 'architecture_review_as_built';
      readonly reference: AsBuiltGoverningReference;
      readonly summary: string;
    }
  | {
      readonly kind: 'refusal';
      readonly id: string;
      readonly sourceGate: 'refusal-rework';
      readonly revision: number;
      readonly rationale: string;
    };

export interface RemediationProjectionTask {
  readonly id: string;
  readonly title: string;
  readonly doneWhen: readonly string[];
}

export interface RemediationProjectionVocabulary {
  readonly dispositions: readonly RemediationDisposition[];
  readonly haltCategories: readonly RemediationHaltCategory[];
}

/** Read-only evidence from sources which have no typed required-reference set. */
export interface RemediationProjectionEvidence {
  readonly excerpts: readonly {
    readonly key: string;
    readonly path: string;
    readonly content: string;
  }[];
  readonly omittedFiles: readonly {
    readonly key: string;
    readonly path: string;
    readonly digest: string;
  }[];
}

export interface RemediationProjectionPriorLap {
  readonly gate: string;
  readonly laps: number;
}

export interface RemediationProjectionPriorAsBuiltCase {
  readonly id: string;
  readonly status: RemediationCaseAsBuiltRecord['status'];
  readonly recurrenceCount: number;
  /**
   * `summary` is omitted when the source finding is still pending: the same text is
   * already in `pendingAsBuiltFindings` under that `findingId`.
   */
  readonly sources: readonly (Pick<
    RemediationCaseAsBuiltRecord['sources'][number],
    'findingId' | 'reference' | 'relation'
  > & { readonly summary?: string })[];
  readonly repairTasks: readonly { readonly id: string; readonly resolution: string }[];
}

export interface RemediationProjection {
  readonly version: typeof REMEDIATION_PROJECTION_VERSION;
  readonly source: RemediationProjectionSource;
  /** Typed obligations the plan validator accounts for exactly once. */
  readonly requiredReferences: readonly RemediationRequiredReference[];
  /** Bounded read-only context for build-stall and finish-verification requests. */
  readonly evidence: RemediationProjectionEvidence;
  /** Active-plan context only for tasks which own a required typed reference. */
  readonly tasks: readonly RemediationProjectionTask[];
  /** Read-only history retained for planning context, never fabricated from a verdict. */
  readonly pendingAsBuiltFindings: readonly PendingAsBuiltRemediationFinding[];
  /** Durable as-built history, supplied only to an as-built remediation round. */
  readonly priorAsBuiltCases?: readonly RemediationProjectionPriorAsBuiltCase[];
  readonly priorLaps: readonly RemediationProjectionPriorLap[];
  /** Durable decisions supplied by the caller's refusal-rework boundary. */
  readonly refusals: readonly RefusalReworkEvidence[];
  readonly vocabulary: RemediationProjectionVocabulary;
}

export interface RemediationHistoryFile {
  readonly path: string;
  readonly digest: string;
}

export interface RemediationHistoryDimension {
  readonly ids: readonly string[];
  readonly count: number;
}

export interface RemediationProjectionHistory {
  readonly active: RemediationHistoryFile;
  readonly resolved: RemediationHistoryFile;
  readonly pendingAsBuiltFindings: RemediationHistoryDimension;
  readonly priorAsBuiltCases: RemediationHistoryDimension;
  readonly priorLaps: RemediationHistoryDimension;
  readonly refusals: RemediationHistoryDimension;
}

/** The compact prompt form never embeds the durable history collections. */
export function renderRemediationPromptProjection(
  projection: RemediationProjection,
  history?: RemediationProjectionHistory,
): RemediationProjection | (Omit<RemediationProjection, 'pendingAsBuiltFindings' | 'priorAsBuiltCases' | 'priorLaps' | 'refusals'> & { readonly history: RemediationProjectionHistory }) {
  if (history === undefined) return projection;
  const { pendingAsBuiltFindings: _pending, priorAsBuiltCases: _cases, priorLaps: _laps, refusals: _refusals, ...prompt } = projection;
  return { ...prompt, history };
}

type RemediationEvidenceLimits = Pick<AsBuiltProjectionLimits, 'perFileHunksBytes' | 'totalDiffBytes'>;

export interface RemediationProjectionRequest {
  readonly source: RemediationProjectionSource;
  /**
   * The authoritative evidence gates admitted by the caller for this round.
   * When present, this is narrower than a source label for a validation-group
   * round whose terminal sibling evidence was deliberately withheld.
   */
  readonly includedGates?: readonly string[];
  /** The engine-recorded active plan path when the caller has already resolved it. */
  readonly activePlanPath?: string;
  readonly featureDesc?: string;
  /** Freshness context for the authoritative PRD-audit verdict reader. */
  readonly attemptRunId?: string;
  readonly config?: CompletionContext['config'];
  readonly git?: CompletionContext['git'];
  readonly refusals?: readonly RefusalReworkEvidence[];
  /** Caller-selected build-stall evidence path; child regions are authoritative. */
  readonly evidenceFile?: string;
}

export type RemediationProjectionResult =
  | { readonly ok: true; readonly projection: RemediationProjection; readonly history: RemediationProjectionHistory }
  | {
      readonly ok: false;
      readonly kind: 'preparation-fault';
      readonly fault: {
        readonly cause: 'prior-repair-task-missing' | 'case-store-unreadable' | 'history-write-failed' | 'input';
        readonly source: string;
        readonly detail: string;
        readonly dimension?: string;
        readonly actual?: number;
        readonly limit?: number;
      };
    };

/** Largest observed serialized structured sections in the repository corpus at BUILD. */
export const REMEDIATION_PROJECTION_CORPUS_MAXIMA_BYTES = {
  requiredReferencesBytes: 3_911,
  tasksBytes: 82_308,
  pendingAsBuiltFindingsBytes: 9_989,
  priorLapsBytes: 111,
  priorAsBuiltCasesBytes: 8_929,
  refusalsBytes: 0,
} as const;

/** D7.2/D7.3 floor for the plan-task and criterion-bearing dimensions. */
export const REMEDIATION_PROJECTION_NAMED_BOUND_FLOOR_BYTES = 256 * 1024;
/** Non-empty allowance when a durable optional-history corpus is absent. */
export const REMEDIATION_PROJECTION_OPTIONAL_CONTEXT_FLOOR_BYTES = 4 * 1024;
/** Covers the version, source, vocabulary, and JSON wrapper outside named dimensions. */
export const REMEDIATION_PROJECTION_ENVELOPE_OVERHEAD_BYTES = 64 * 1024;

function roundUpPowerOfTwo(bytes: number): number {
  let rounded = 1;
  while (rounded < bytes) rounded *= 2;
  return rounded;
}

const REMEDIATION_PROJECTION_COMPONENT_LIMITS = {
  // `.pipeline/prd-audit.json` + `.pipeline/architecture-review-as-built.json`: 3,911 B union; D7.2 floor → 262,144 B.
  requiredReferencesBytes: roundUpPowerOfTwo(
    Math.max(
      REMEDIATION_PROJECTION_NAMED_BOUND_FLOOR_BYTES,
      REMEDIATION_PROJECTION_CORPUS_MAXIMA_BYTES.requiredReferencesBytes,
    ),
  ),
  // Largest current plan-task projection in the repository corpus; D7.2 floor → 262,144 B.
  tasksBytes: roundUpPowerOfTwo(
    Math.max(REMEDIATION_PROJECTION_NAMED_BOUND_FLOOR_BYTES, REMEDIATION_PROJECTION_CORPUS_MAXIMA_BYTES.tasksBytes),
  ),
  // `.pipeline/kickback-ledger.json`: 9,989 B for 15 pending findings; D7.2 floor → 262,144 B.
  // Each finding carries its governing clause, so the set is criterion-bearing and the
  // optional-history floor would fault any as-built lap with roughly eight or more findings.
  pendingAsBuiltFindingsBytes: roundUpPowerOfTwo(
    Math.max(4 * 1024 * 1024, REMEDIATION_PROJECTION_CORPUS_MAXIMA_BYTES.pendingAsBuiltFindingsBytes),
  ),
  // `.pipeline/kickback-ledger.json`: 111 B prior-lap set; optional-history floor → 4,096 B.
  priorLapsBytes: roundUpPowerOfTwo(
    Math.max(4 * 1024 * 1024, REMEDIATION_PROJECTION_CORPUS_MAXIMA_BYTES.priorLapsBytes),
  ),
  // No `.docs/shipped` refusal record at BUILD (0 B); optional-history floor → 4,096 B.
  refusalsBytes: roundUpPowerOfTwo(Math.max(4 * 1024 * 1024, REMEDIATION_PROJECTION_CORPUS_MAXIMA_BYTES.refusalsBytes)),
  // `.pipeline/remediation-cases.json` asBuiltCases: 8,929 B projected for 11 open
  // cases (#3677). Each case carries its source summaries, so the optional-history
  // floor faulted any as-built lap with roughly five or more open cases; D7.2 floor → 262,144 B.
  priorAsBuiltCasesBytes: roundUpPowerOfTwo(
    Math.max(4 * 1024 * 1024, REMEDIATION_PROJECTION_CORPUS_MAXIMA_BYTES.priorAsBuiltCasesBytes),
  ),
} as const;

const REMEDIATION_PROJECTION_TOTAL_LIMIT_BYTES = roundUpPowerOfTwo(
  REMEDIATION_PROJECTION_COMPONENT_LIMITS.requiredReferencesBytes +
    REMEDIATION_PROJECTION_COMPONENT_LIMITS.tasksBytes +
    REMEDIATION_PROJECTION_COMPONENT_LIMITS.pendingAsBuiltFindingsBytes +
    REMEDIATION_PROJECTION_COMPONENT_LIMITS.priorLapsBytes +
    REMEDIATION_PROJECTION_COMPONENT_LIMITS.refusalsBytes +
    REMEDIATION_PROJECTION_COMPONENT_LIMITS.priorAsBuiltCasesBytes +
    REMEDIATION_PROJECTION_ENVELOPE_OVERHEAD_BYTES,
);

/** Finite engine bounds for required structured input; required values are never truncated. */
export const REMEDIATION_PROJECTION_LIMITS = {
  ...REMEDIATION_PROJECTION_COMPONENT_LIMITS,
  // Sum of every structured component plus the version/source/vocabulary envelope → 1,048,576 B.
  totalBytes: REMEDIATION_PROJECTION_TOTAL_LIMIT_BYTES,
  // Untyped-evidence per-file corpus bound is owned by the as-built projection.
  perFileHunksBytes: AS_BUILT_PROJECTION_LIMITS.perFileHunksBytes,
  // Untyped-evidence total corpus bound is owned by the as-built projection.
  totalDiffBytes: AS_BUILT_PROJECTION_LIMITS.totalDiffBytes,
} as const;

export interface RemediationProjectionLimits extends RemediationEvidenceLimits {
  readonly requiredReferencesBytes: number;
  readonly tasksBytes: number;
  readonly pendingAsBuiltFindingsBytes: number;
  readonly priorLapsBytes: number;
  readonly priorAsBuiltCasesBytes: number;
  readonly refusalsBytes: number;
  readonly totalBytes: number;
}

/** Narrow test seam for required durable-state reads. */
export interface RemediationProjectionDependencies {
  readonly readKickbackLedgerResult?: typeof readKickbackLedgerResult;
  readonly readPendingAsBuiltRemediationFindings?: typeof readPendingAsBuiltRemediationFindings;
  readonly filesystem?: {
    readonly mkdir: typeof mkdir;
    readonly writeFile: typeof writeFile;
    readonly rename: typeof rename;
  };
}

const REMEDIATION_DISPOSITIONS: readonly RemediationDisposition[] = [
  ...REMEDIATION_TARGET_STEPS,
  REMEDIATION_PUBLICATION_DISPOSITION,
  REMEDIATION_EXISTING_TASK_DISPOSITION,
  'halt',
];

function includesPrdAudit(request: RemediationProjectionRequest): boolean {
  return (
    request.includedGates?.includes('prd_audit') ??
    (request.source === 'prd-audit' || request.source === 'validation-group')
  );
}

function includesAsBuilt(request: RemediationProjectionRequest): boolean {
  return (
    request.includedGates?.includes('architecture_review_as_built') ??
    (request.source === 'as-built' || request.source === 'validation-group')
  );
}

function preparationFault(
  source: string,
  detail: string,
  fields: Pick<
    Extract<RemediationProjectionResult, { readonly ok: false }>['fault'],
    'dimension' | 'actual' | 'limit'
  > = {},
  cause: Extract<RemediationProjectionResult, { readonly ok: false }>['fault']['cause'] = 'input',
): RemediationProjectionResult {
  return { ok: false, kind: 'preparation-fault', fault: { source, detail, cause, ...fields } };
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf-8');
}

function serializedBytes(value: unknown): number {
  return utf8Bytes(JSON.stringify(value));
}

function structuredProjection(projection: RemediationProjection): Omit<RemediationProjection, 'evidence'> {
  const { evidence: _evidence, ...structured } = projection;
  return structured;
}

type RemediationHistoryContents = Pick<RemediationProjection, 'pendingAsBuiltFindings' | 'priorLaps' | 'refusals'> & {
  readonly priorAsBuiltCases?: readonly RemediationProjectionPriorAsBuiltCase[];
};

function historyDigest(contents: RemediationHistoryContents): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(contents)).digest('hex')}`;
}

async function writeHistoryFile(
  filesystem: NonNullable<RemediationProjectionDependencies['filesystem']>,
  path: string,
  contents: RemediationHistoryContents,
): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await filesystem.writeFile(temporaryPath, JSON.stringify(contents), 'utf8');
  await filesystem.rename(temporaryPath, path);
}

async function writeRemediationHistory(
  worktree: string,
  attemptRunId: string | undefined,
  projection: RemediationProjection,
  filesystem: NonNullable<RemediationProjectionDependencies['filesystem']>,
): Promise<RemediationProjectionHistory> {
  const attemptId = attemptRunId ?? 'unknown-attempt';
  const relativeDirectory = '.pipeline/remediation-history';
  const directory = join(worktree, relativeDirectory);
  const activePath = join(directory, `${attemptId}.active.json`);
  const resolvedPath = join(directory, `${attemptId}.resolved.json`);
  const priorCases = projection.priorAsBuiltCases;
  const pendingFindingIds = new Set(projection.pendingAsBuiltFindings.map((finding) => finding.finding));
  const activeCases = priorCases?.filter(
    (entry) => entry.status !== 'resolved' || entry.sources.some((source) => pendingFindingIds.has(source.findingId)),
  );
  const resolvedCases = priorCases?.filter(
    (entry) => entry.status === 'resolved' && !entry.sources.some((source) => pendingFindingIds.has(source.findingId)),
  );
  const active: RemediationHistoryContents = {
    pendingAsBuiltFindings: projection.pendingAsBuiltFindings,
    ...(priorCases === undefined ? {} : { priorAsBuiltCases: activeCases }),
    priorLaps: projection.priorLaps,
    refusals: projection.refusals,
  };
  const resolved: RemediationHistoryContents = {
    pendingAsBuiltFindings: [],
    ...(priorCases === undefined ? {} : { priorAsBuiltCases: resolvedCases }),
    priorLaps: [],
    refusals: [],
  };
  await filesystem.mkdir(directory, { recursive: true });
  await writeHistoryFile(filesystem, activePath, active);
  await writeHistoryFile(filesystem, resolvedPath, resolved);
  return {
    active: { path: `${relativeDirectory}/${attemptId}.active.json`, digest: historyDigest(active) },
    resolved: { path: `${relativeDirectory}/${attemptId}.resolved.json`, digest: historyDigest(resolved) },
    pendingAsBuiltFindings: {
      ids: projection.pendingAsBuiltFindings.map((finding) => finding.finding),
      count: projection.pendingAsBuiltFindings.length,
    },
    priorAsBuiltCases: {
      ids: priorCases?.map((entry) => entry.id) ?? [],
      count: priorCases?.length ?? 0,
    },
    priorLaps: {
      ids: projection.priorLaps.map((lap) => lap.gate),
      count: projection.priorLaps.length,
    },
    refusals: {
      ids: projection.refusals.map((refusal) => refusal.decisionId),
      count: projection.refusals.length,
    },
  };
}

function projectionLimitFault(
  projection: RemediationProjection,
  source: RemediationProjectionSource,
  limits: RemediationProjectionLimits,
): RemediationProjectionResult | undefined {
  const dimensions: readonly { readonly dimension: string; readonly actual: number; readonly limit: number }[] = [
    {
      dimension: 'required-references',
      actual: serializedBytes(projection.requiredReferences),
      limit: limits.requiredReferencesBytes,
    },
    { dimension: 'tasks', actual: serializedBytes(projection.tasks), limit: limits.tasksBytes },
    {
      dimension: 'pending-as-built-findings',
      actual: serializedBytes(projection.pendingAsBuiltFindings),
      limit: limits.pendingAsBuiltFindingsBytes,
    },
    { dimension: 'prior-laps', actual: serializedBytes(projection.priorLaps), limit: limits.priorLapsBytes },
    ...(projection.priorAsBuiltCases === undefined
      ? []
      : [
          {
            dimension: 'prior-as-built-cases',
            actual: serializedBytes(projection.priorAsBuiltCases),
            limit: limits.priorAsBuiltCasesBytes,
          },
        ]),
    { dimension: 'refusals', actual: serializedBytes(projection.refusals), limit: limits.refusalsBytes },
    // Evidence is bounded and omitted by its independent as-built caps. The
    // total named bound governs structured remediation input only (D7.3).
    { dimension: 'total', actual: serializedBytes(structuredProjection(projection)), limit: limits.totalBytes },
  ];
  const overflow = dimensions.find(({ actual, limit }) => actual > limit);
  return overflow === undefined
    ? undefined
    : preparationFault(source, `${overflow.dimension} exceeds its required structured-input limit`, overflow);
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function verdictFault(source: string, detail: string): RemediationProjectionResult {
  const normalized = detail.toLowerCase().includes('version') ? `unsupported typed verdict version: ${detail}` : detail;
  return preparationFault(source, normalized);
}

async function safelyReadLedger(read: () => Promise<KickbackLedgerReadResult>): Promise<KickbackLedgerReadResult> {
  try {
    return await read();
  } catch (error) {
    return { kind: 'unreadable', reason: `kickback ledger is unreadable: ${errorDetail(error)}` };
  }
}

async function safelyReadPendingFindings(
  read: () => Promise<PendingAsBuiltRemediationFindingsReadResult>,
): Promise<PendingAsBuiltRemediationFindingsReadResult> {
  try {
    return await read();
  } catch (error) {
    return { kind: 'unreadable', reason: `kickback ledger is unreadable: ${errorDetail(error)}` };
  }
}

function untypedEvidenceSource(
  worktree: string,
  request: RemediationProjectionRequest,
): { readonly key: string; readonly path: string } | undefined {
  if (request.source === 'build-stall') {
    const slug = slugify(request.featureDesc ?? basename(worktree));
    return { key: `stall:${slug}`, path: request.evidenceFile ?? '.pipeline/build-stall-question.md' };
  }
  if (request.source === 'finish-verification') {
    return { key: 'test:test-failures', path: '.pipeline/test-failures.md' };
  }
  return undefined;
}

async function projectUntypedEvidence(
  worktree: string,
  request: RemediationProjectionRequest,
  limits: RemediationEvidenceLimits,
): Promise<
  | { readonly ok: true; readonly evidence: RemediationProjectionEvidence }
  | { readonly ok: false; readonly detail: string }
> {
  const source = untypedEvidenceSource(worktree, request);
  if (source === undefined) return { ok: true, evidence: { excerpts: [], omittedFiles: [] } };

  let content: string;
  try {
    content = await readFile(join(worktree, source.path), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: true, evidence: { excerpts: [], omittedFiles: [] } };
    }
    return { ok: false, detail: `untyped evidence is unreadable: ${source.path}: ${errorDetail(error)}` };
  }

  const bytes = utf8Bytes(content);
  if (bytes > limits.perFileHunksBytes || bytes > limits.totalDiffBytes) {
    return {
      ok: true,
      evidence: {
        excerpts: [],
        omittedFiles: [
          {
            ...source,
            digest: `sha256:${createHash('sha256').update(content).digest('hex')}`,
          },
        ],
      },
    };
  }
  return { ok: true, evidence: { excerpts: [{ ...source, content }], omittedFiles: [] } };
}

function projectPriorLaps(
  gates: Readonly<Record<string, { readonly laps?: number }>>,
): readonly RemediationProjectionPriorLap[] {
  return Object.entries(gates)
    .map(([gate, entry]) => ({ gate, laps: entry.laps ?? 0 }))
    .sort((left, right) => left.gate.localeCompare(right.gate));
}

async function projectActiveTasks(
  worktree: string,
  request: RemediationProjectionRequest,
  ownerTaskIds: ReadonlySet<string>,
): Promise<
  | { readonly ok: true; readonly tasks: readonly RemediationProjectionTask[] }
  | { readonly ok: false; readonly detail: string; readonly missingTaskId?: string }
> {
  if (ownerTaskIds.size === 0) return { ok: true, tasks: [] };

  const plan = await readActivePlanText(worktree, request.activePlanPath, request.featureDesc);
  if (plan === undefined) return { ok: false, detail: 'active plan is unavailable' };

  const titles = parsePlanTaskTitles(plan);
  const doneWhen = parsePlanTaskDoneWhen(plan);
  const tasks: RemediationProjectionTask[] = [];
  for (const id of [...ownerTaskIds].sort((left, right) => left.localeCompare(right))) {
    const title = titles.get(id);
    if (title === undefined) {
      return { ok: false, detail: `active plan does not declare owning task ${id}`, missingTaskId: id };
    }
    tasks.push({ id, title, doneWhen: doneWhen.get(id) ?? [] });
  }
  return { ok: true, tasks };
}

async function projectPriorAsBuiltCases(worktree: string): Promise<
  | {
      readonly ok: true;
      readonly cases: readonly RemediationProjectionPriorAsBuiltCase[];
      readonly repairTaskIds: ReadonlySet<string>;
    }
  | { readonly ok: false; readonly detail: string }
> {
  const feature = await readRemediationCaseStoreFeature(worktree);
  if (!feature.ok) return { ok: false, detail: `remediation case store is unreadable: ${feature.reason}` };
  if (feature.feature === undefined) return { ok: true, cases: [], repairTaskIds: new Set() };
  const read = await new RemediationCaseStore(worktree, feature.feature).read();
  if (!read.ok) return { ok: false, detail: `remediation case store is unreadable: ${read.reason}` };

  let taskStatus: unknown = undefined;
  try {
    taskStatus = JSON.parse(await readFile(join(worktree, '.pipeline', 'task-status.json'), 'utf8'));
  } catch {
    // The case history remains useful before BUILD has created task status.
  }
  const resolutions = new Map<string, string>();
  if (
    typeof taskStatus === 'object' &&
    taskStatus !== null &&
    Array.isArray((taskStatus as { tasks?: unknown }).tasks)
  ) {
    for (const task of (taskStatus as { tasks: unknown[] }).tasks) {
      if (typeof task !== 'object' || task === null) continue;
      const row = task as { id?: unknown; status?: unknown };
      if (typeof row.id === 'string' && typeof row.status === 'string') resolutions.set(row.id, row.status);
    }
  }

  const repairTaskIds = new Set<string>();
  const cases = asBuiltCasesForState(read.state).map((record) => {
    record.repairTaskIds.forEach((id) => repairTaskIds.add(id));
    return {
      id: record.id,
      status: record.status,
      recurrenceCount: record.recurrenceCount,
      sources: record.sources.map(({ findingId, summary, reference, relation }) => ({
        findingId,
        summary,
        reference,
        relation,
      })),
      repairTasks: record.repairTaskIds.map((id) => ({ id, resolution: resolutions.get(id) ?? 'unknown' })),
    };
  });
  return { ok: true, cases, repairTaskIds };
}

/**
 * Build the read-only, engine-owned input for one remediation planning attempt.
 * Typed verdicts remain authoritative; their derived Markdown reports are never
 * read here.
 */
export async function buildRemediationProjection(
  worktree: string,
  request: RemediationProjectionRequest,
  limitOverrides: Partial<RemediationProjectionLimits> = {},
  dependencies: RemediationProjectionDependencies = {},
): Promise<RemediationProjectionResult> {
  const requiredReferences: RemediationRequiredReference[] = [];
  const ownerTaskIds = new Set<string>();

  if (includesPrdAudit(request)) {
    let current: Awaited<ReturnType<typeof readCurrentPrdAuditVerdict>>;
    try {
      current = await readCurrentPrdAuditVerdict(worktree, {
        attemptRunId: request.attemptRunId,
        config: request.config,
        git: request.git,
      });
    } catch (error) {
      return preparationFault('prd-audit verdict', `typed verdict is unreadable: ${errorDetail(error)}`);
    }
    if (current.kind !== 'present') return verdictFault('prd-audit verdict', current.reason);
    for (const judgment of current.value.judgment.criterionJudgments) {
      if (judgment.grade !== 'FIXABLE') continue;
      if (judgment.ownerTaskId === undefined) continue;
      requiredReferences.push({
        kind: 'prd-criterion',
        id: judgment.criterionId,
        sourceGate: 'prd_audit',
        ownerTaskId: judgment.ownerTaskId,
        summary: judgment.evidence,
      });
      ownerTaskIds.add(judgment.ownerTaskId);
    }
  }

  if (includesAsBuilt(request)) {
    let current: Awaited<ReturnType<typeof readAsBuiltVerdict>>;
    try {
      current = await readAsBuiltVerdict(worktree);
    } catch (error) {
      return preparationFault('as-built verdict', `typed verdict is unreadable: ${errorDetail(error)}`);
    }
    if (current.kind !== 'present') {
      return verdictFault(
        'as-built verdict',
        current.kind === 'absent'
          ? 'architecture-review-as-built typed verdict is missing'
          : current.kind === 'prior-version'
            ? `architecture-review-as-built typed verdict uses prior contract version ${current.version}`
            : current.reason,
      );
    }
    if (current.value.verdict.verdict === 'BLOCKED') {
      for (const finding of current.value.verdict.findings) {
        if (finding.class !== 'REMEDIABLE') continue;
        requiredReferences.push({
          kind: 'as-built-finding',
          id: finding.id,
          sourceGate: 'architecture_review_as_built',
          reference: finding.reference,
          summary: finding.summary,
        });
        if (finding.reference.kind === 'plan-task') ownerTaskIds.add(finding.reference.taskId);
      }
    }
  }

  const refusals = request.refusals ?? [];
  for (const refusal of refusals) {
    requiredReferences.push({
      kind: 'refusal',
      id: refusal.decisionId,
      sourceGate: 'refusal-rework',
      revision: refusal.revision,
      rationale: refusal.rationale,
    });
  }

  const limits: RemediationProjectionLimits = { ...REMEDIATION_PROJECTION_LIMITS, ...limitOverrides };
  const readPending = dependencies.readPendingAsBuiltRemediationFindings ?? readPendingAsBuiltRemediationFindings;
  const readLedger = dependencies.readKickbackLedgerResult ?? readKickbackLedgerResult;
  const priorCases = includesAsBuilt(request) ? await projectPriorAsBuiltCases(worktree) : undefined;
  if (priorCases !== undefined && !priorCases.ok)
    return preparationFault('remediation case store', priorCases.detail, {}, 'case-store-unreadable');
  if (priorCases !== undefined) priorCases.repairTaskIds.forEach((id) => ownerTaskIds.add(id));
  const [pending, ledger, taskContext, evidence] = await Promise.all([
    safelyReadPendingFindings(() => readPending(worktree)),
    safelyReadLedger(() => readLedger(worktree)),
    projectActiveTasks(worktree, request, ownerTaskIds),
    projectUntypedEvidence(worktree, request, limits),
  ]);
  if (pending.kind === 'unreadable') return preparationFault('kickback ledger', pending.reason);
  if (ledger.kind === 'unreadable') return preparationFault('kickback ledger', ledger.reason);
  if (!taskContext.ok) {
    // A repair-task id recorded in prior as-built history is operator-owned
    // context.  Its disappearance is not a generic plan parse failure: the
    // next repair cannot safely decide whether that prior case was superseded.
    const isMissingPriorAsBuiltRepair =
      priorCases !== undefined &&
      priorCases.ok &&
      taskContext.missingTaskId !== undefined &&
      priorCases.repairTaskIds.has(taskContext.missingTaskId);
    return preparationFault(
      'active plan',
      taskContext.detail,
      isMissingPriorAsBuiltRepair ? { dimension: 'prior-as-built-cases' } : {},
      isMissingPriorAsBuiltRepair ? 'prior-repair-task-missing' : 'input',
    );
  }
  if (!evidence.ok) {
    return preparationFault(
      request.source === 'build-stall' ? 'build-stall question' : 'finish test failures',
      evidence.detail,
    );
  }

  // Pre-v2 provider ids remain in the ledger for historical shipment
  // records, but are not planning context or remediation obligations.
  const pendingAsBuiltFindings = pending.findings.filter((finding) => isEngineStampedAsBuiltFindingId(finding.finding));
  const pendingFindingIds = new Set(pendingAsBuiltFindings.map((finding) => finding.finding));

  const projection: RemediationProjection = {
    version: REMEDIATION_PROJECTION_VERSION,
    source: request.source,
    requiredReferences,
    evidence: evidence.evidence,
    tasks: taskContext.tasks,
    pendingAsBuiltFindings,
    ...(priorCases === undefined
      ? {}
      : {
          priorAsBuiltCases: priorCases.cases.map((record) => ({
            ...record,
            sources: record.sources.map(({ summary, ...source }) =>
              pendingFindingIds.has(source.findingId) ? source : { ...source, summary },
            ),
          })),
        }),
    priorLaps: ledger.kind === 'ok' ? projectPriorLaps(ledger.ledger.gates) : [],
    refusals,
    vocabulary: {
      dispositions: REMEDIATION_DISPOSITIONS,
      haltCategories: REMEDIATION_HALT_CATEGORIES,
    },
  };
  const fault = projectionLimitFault(projection, request.source, limits);
  if (fault !== undefined) return fault;
  const filesystem = dependencies.filesystem ?? { mkdir, writeFile, rename };
  let history: RemediationProjectionHistory;
  try {
    history = await writeRemediationHistory(worktree, request.attemptRunId, projection, filesystem);
  } catch (error) {
    return preparationFault(
      'history snapshot',
      `history snapshot write failed: ${errorDetail(error)}`,
      {},
      'history-write-failed',
    );
  }
  return { ok: true, projection, history };
}
