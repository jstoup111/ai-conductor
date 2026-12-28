import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

import { pipelinePathFor, type ChildId } from './child-context.js';

export function remediationCaseJudgementPath(projectRoot: string, child?: ChildId): string {
  return pipelinePathFor(projectRoot, 'remediation.json', child);
}

/**
 * Keep the case-artifact boundary independent of the broad artifact registry.
 * A missing freshness check is deliberately treated as stale, matching the
 * gate-level artifact contract without importing the registry back into the
 * durable remediation store.
 */
async function isFreshSinceSession(path: string, sessionStartedAt: number | undefined): Promise<boolean> {
  try {
    const metadata = await stat(path);
    return sessionStartedAt === undefined || metadata.mtimeMs >= sessionStartedAt;
  } catch {
    return false;
  }
}
const MAX_CASE_ROWS = 128;
const MAX_SOURCE_ROWS = 512;
const MAX_REFERENCE_LENGTH = 256;
const MAX_TEXT_LENGTH = 8_000;
const MAX_ACTION_TASKS = 32;
const MAX_REFUTATION_ASSERTIONS = 16;
const MAX_REFUTATION_EVIDENCE = 8;

/**
 * Case history is shared storage, not shared gate authority.  A PRD widening
 * record therefore has a domain of its own rather than borrowing the
 * build-review disposition vocabulary.
 */
export type RemediationCaseDomain = 'build_review' | 'prd_widening' | 'as_built';
/**
 * `carried` is persisted case-store history only. Provider judgements retain
 * their closed source-outcome grammar in `parseSourceRow` below.
 */
export type RemediationCaseSourceOutcome =
  'acted' | 'deferred' | 'rejected' | 'refuted' | 'advisory' | 'merged' | 'escalate' | 'carried';
export type RemediationCaseDisposition = 'act' | 'defer' | 'reject' | 'refute' | 'advisory' | 'escalate';
export type RemediationCasePriority = 'critical' | 'high' | 'medium' | 'low';
export type RemediationCaseConfidence = 'high' | 'medium' | 'low';
export type RemediationCaseEscalationOwner = 'product' | 'plan' | 'architecture';

export interface RemediationCaseSourceRow {
  readonly sourceId: string;
  readonly outcome: RemediationCaseSourceOutcome;
  readonly caseRef: string;
}

export interface RemediationCaseActionTask {
  readonly title: string;
  /** Omitted only by legacy judgements; new judgements use a unique list or `unknown`. */
  readonly requiresCases?: readonly string[] | 'unknown';
  readonly requiresCasesRationale?: string;
}

export interface RemediationCaseActionEffect {
  readonly kind: 'action';
  readonly route: 'build';
  readonly tasks: readonly RemediationCaseActionTask[];
}

export interface RemediationCaseV2ActionEffect {
  readonly kind: 'action';
  readonly route: 'build';
  readonly tasks: readonly (RemediationCaseActionTask & {
    readonly admittedTaskIds: readonly string[];
    readonly admissionRationale: string;
  })[];
}

export interface RemediationCaseDeferralEffect {
  readonly kind: 'deferral';
  readonly title: string;
  readonly body: string;
  readonly exclusionRationale: string;
}

export interface RemediationCaseNoEffect {
  readonly kind: 'none';
}

export type RemediationCaseEffect =
  RemediationCaseActionEffect | RemediationCaseV2ActionEffect | RemediationCaseDeferralEffect | RemediationCaseNoEffect;

export interface RemediationCaseRefutationEvidence {
  readonly path: string;
  readonly excerpt: string;
}

export interface RemediationCaseRefutationAssertion {
  readonly assertion: string;
  readonly verdict: 'refuted' | 'upheld';
  readonly evidence: readonly RemediationCaseRefutationEvidence[];
}

export interface RemediationCaseRefutation {
  readonly claim: string;
  readonly assertions: readonly RemediationCaseRefutationAssertion[];
}

export interface RemediationCaseRow {
  readonly caseRef: string;
  readonly existingCaseId?: string;
  readonly distinctFrom?: readonly { readonly caseId: string; readonly reason: string }[];
  readonly reRaise?: { readonly kind: 'residual-gap' | 'repeat'; readonly reason: string };
  readonly disposition: RemediationCaseDisposition;
  readonly priority: RemediationCasePriority;
  readonly rationale: string;
  readonly confidence: RemediationCaseConfidence;
  readonly effect: RemediationCaseEffect;
  readonly refutation?: RemediationCaseRefutation;
  readonly adjudicatedSeverity?: import('./build-review-domain.js').BuildReviewSeverity;
  readonly escalation?: { readonly owner: RemediationCaseEscalationOwner };
}

export interface RemediationCaseV1Judgement {
  readonly mode: 'case-v1';
  readonly domain: RemediationCaseDomain;
  readonly sourceOutcomes: readonly RemediationCaseSourceRow[];
  readonly cases: readonly RemediationCaseRow[];
}

export interface RemediationCaseV2Consistency {
  readonly verdict: 'consistent' | 'blocked';
  readonly sourceIds: readonly string[];
  readonly caseRefs: readonly string[];
  readonly rationale: string;
}

export interface RemediationCaseV2Judgement {
  readonly mode: 'case-v2';
  readonly domain: RemediationCaseDomain;
  readonly sourceOutcomes: readonly RemediationCaseSourceRow[];
  readonly cases: readonly RemediationCaseRow[];
  readonly consistency: RemediationCaseV2Consistency;
}

export type RemediationCaseJudgement = RemediationCaseV1Judgement | RemediationCaseV2Judgement;

export type RemediationCaseArtifactRejection =
  | 'missing-or-stale-artifact'
  | 'invalid-json'
  | 'invalid-top-level-keys'
  | 'unknown-mode'
  | 'unknown-domain'
  | 'invalid-source-keys'
  | 'invalid-source-outcome'
  | 'operator-owned-carried-source-outcome'
  | 'invalid-consistency'
  | 'invalid-case-keys'
  | 'operator-owned-acceptance'
  | 'operator-owned-resolution'
  | 'invalid-case-disposition'
  | 'invalid-case-priority'
  | 'invalid-case-confidence'
  | 'invalid-action-effect'
  | 'invalid-deferral-effect'
  | 'invalid-reject-effect'
  | 'invalid-refute-effect'
  | 'invalid-escalate-effect'
  | 'invalid-escalation'
  | 'invalid-refutation'
  | 'malformed-refutation-evidence';

export type ReadRemediationCaseJudgementResult =
  | { readonly ok: true; readonly judgement: RemediationCaseJudgement }
  | { readonly ok: false; readonly reason: RemediationCaseArtifactRejection };

type ParseResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: RemediationCaseArtifactRejection };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}

function isBoundedString(value: unknown, maxLength = MAX_TEXT_LENGTH): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

function oneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && values.includes(value as T);
}

function parseSourceRow(value: unknown, mode: RemediationCaseJudgement['mode']): ParseResult<RemediationCaseSourceRow> {
  if (!isRecord(value) || !hasExactKeys(value, ['sourceId', 'outcome', 'caseRef'])) {
    return { ok: false, reason: 'invalid-source-keys' };
  }
  if (!isBoundedString(value.sourceId, MAX_REFERENCE_LENGTH) || !isBoundedString(value.caseRef, MAX_REFERENCE_LENGTH)) {
    return { ok: false, reason: 'invalid-source-keys' };
  }
  if (value.outcome === 'carried') {
    return { ok: false, reason: 'operator-owned-carried-source-outcome' };
  }
  if (
    !oneOf(
      value.outcome,
      mode === 'case-v2'
        ? (['acted', 'deferred', 'rejected', 'refuted', 'advisory', 'merged', 'escalate'] as const)
        : (['acted', 'deferred', 'rejected', 'refuted', 'advisory', 'merged'] as const),
    )
  ) {
    return { ok: false, reason: 'invalid-source-outcome' };
  }
  return { ok: true, value: { sourceId: value.sourceId, outcome: value.outcome, caseRef: value.caseRef } };
}

function parseEffect(
  value: unknown,
  disposition: RemediationCaseDisposition,
  mode: RemediationCaseJudgement['mode'],
): ParseResult<RemediationCaseEffect> {
  if (!isRecord(value))
    return {
      ok: false,
      reason:
        disposition === 'act'
          ? 'invalid-action-effect'
          : disposition === 'defer'
            ? 'invalid-deferral-effect'
            : disposition === 'refute'
              ? 'invalid-refute-effect'
              : disposition === 'escalate'
                ? 'invalid-escalate-effect'
                : 'invalid-reject-effect',
    };
  if (disposition === 'act') {
    if (
      !hasExactKeys(value, ['kind', 'route', 'tasks']) ||
      value.kind !== 'action' ||
      value.route !== 'build' ||
      !Array.isArray(value.tasks) ||
      value.tasks.length === 0 ||
      value.tasks.length > MAX_ACTION_TASKS
    ) {
      return { ok: false, reason: 'invalid-action-effect' };
    }
    const tasks: (
      | RemediationCaseActionTask
      | (RemediationCaseActionTask & { admittedTaskIds: string[]; admissionRationale: string })
    )[] = [];
    for (const task of value.tasks) {
      const hasRequirements = task !== null && typeof task === 'object' && Object.hasOwn(task, 'requiresCases');
      const expectedKeys =
        mode === 'case-v2'
          ? [
              'title',
              'admittedTaskIds',
              'admissionRationale',
              ...(hasRequirements && (task as Record<string, unknown>).requiresCases !== 'unknown'
                ? ['requiresCases', 'requiresCasesRationale']
                : hasRequirements
                  ? ['requiresCases']
                  : []),
            ]
          : [
              'title',
              ...(hasRequirements && (task as Record<string, unknown>).requiresCases !== 'unknown'
                ? ['requiresCases', 'requiresCasesRationale']
                : hasRequirements
                  ? ['requiresCases']
                  : []),
            ];
      if (!isRecord(task) || !hasExactKeys(task, expectedKeys) || !isBoundedString(task.title)) {
        return { ok: false, reason: 'invalid-action-effect' };
      }
      const prerequisiteEvidence =
        task.requiresCases === undefined
          ? {}
          : task.requiresCases === 'unknown'
            ? { requiresCases: 'unknown' as const }
            : !Array.isArray(task.requiresCases) ||
                task.requiresCases.length > MAX_CASE_ROWS ||
                !task.requiresCases.every((reference) => isBoundedString(reference, MAX_REFERENCE_LENGTH)) ||
                new Set(task.requiresCases).size !== task.requiresCases.length ||
                !isBoundedString(task.requiresCasesRationale)
              ? undefined
              : { requiresCases: task.requiresCases, requiresCasesRationale: task.requiresCasesRationale };
      if (prerequisiteEvidence === undefined) return { ok: false, reason: 'invalid-action-effect' };
      if (mode === 'case-v2') {
        if (
          !Array.isArray(task.admittedTaskIds) ||
          task.admittedTaskIds.length === 0 ||
          task.admittedTaskIds.length > MAX_ACTION_TASKS ||
          !task.admittedTaskIds.every((id) => isBoundedString(id, MAX_REFERENCE_LENGTH)) ||
          !isBoundedString(task.admissionRationale)
        ) {
          return { ok: false, reason: 'invalid-action-effect' };
        }
        tasks.push({
          title: task.title,
          admittedTaskIds: task.admittedTaskIds,
          admissionRationale: task.admissionRationale,
          ...prerequisiteEvidence,
        });
      } else {
        tasks.push({ title: task.title, ...prerequisiteEvidence });
      }
    }
    return {
      ok: true,
      value:
        mode === 'case-v2'
          ? {
              kind: 'action',
              route: 'build',
              tasks: tasks as (RemediationCaseActionTask & { admittedTaskIds: string[]; admissionRationale: string })[],
            }
          : { kind: 'action', route: 'build', tasks: tasks as RemediationCaseActionTask[] },
    };
  }
  if (disposition === 'escalate' || disposition === 'advisory') {
    return hasExactKeys(value, ['kind']) && value.kind === 'none'
      ? { ok: true, value: { kind: 'none' } }
      : { ok: false, reason: 'invalid-escalate-effect' };
  }
  if (disposition === 'defer' || disposition === 'refute') {
    if (disposition === 'refute' && hasExactKeys(value, ['kind']) && value.kind === 'none') {
      return { ok: true, value: { kind: 'none' } };
    }
    if (
      !hasExactKeys(value, ['kind', 'title', 'body', 'exclusionRationale']) ||
      value.kind !== 'deferral' ||
      !isBoundedString(value.title) ||
      !isBoundedString(value.body) ||
      !isBoundedString(value.exclusionRationale)
    ) {
      // Keep parser vocabulary aligned with graph validation: a refute row
      // proposing a deferral has deferral-shaped invalidity, even when one of
      // its required fields is absent or empty. Other non-none refute effects
      // remain invalid refute effects.
      return {
        ok: false,
        reason:
          disposition === 'refute' && value.kind === 'deferral'
            ? 'invalid-deferral-effect'
            : disposition === 'refute'
              ? 'invalid-refute-effect'
              : 'invalid-deferral-effect',
      };
    }
    return {
      ok: true,
      value: {
        kind: 'deferral',
        title: value.title,
        body: value.body,
        exclusionRationale: value.exclusionRationale,
      },
    };
  }
  return hasExactKeys(value, ['kind']) && value.kind === 'none'
    ? { ok: true, value: { kind: 'none' } }
    : { ok: false, reason: 'invalid-reject-effect' };
}

function parseRefutation(value: unknown): ParseResult<RemediationCaseRefutation> {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['claim', 'assertions']) ||
    !isBoundedString(value.claim) ||
    !Array.isArray(value.assertions) ||
    value.assertions.length === 0 ||
    value.assertions.length > MAX_REFUTATION_ASSERTIONS
  ) {
    return { ok: false, reason: 'invalid-refutation' };
  }
  const assertions: RemediationCaseRefutationAssertion[] = [];
  for (const assertion of value.assertions) {
    if (
      !isRecord(assertion) ||
      !hasExactKeys(assertion, ['assertion', 'verdict', 'evidence']) ||
      !isBoundedString(assertion.assertion) ||
      !oneOf(assertion.verdict, ['refuted', 'upheld'] as const) ||
      !Array.isArray(assertion.evidence) ||
      assertion.evidence.length === 0 ||
      assertion.evidence.length > MAX_REFUTATION_EVIDENCE
    ) {
      return { ok: false, reason: 'invalid-refutation' };
    }
    const evidence: RemediationCaseRefutationEvidence[] = [];
    for (const entry of assertion.evidence) {
      if (
        !isRecord(entry) ||
        !hasExactKeys(entry, ['path', 'excerpt']) ||
        !isBoundedString(entry.path, MAX_REFERENCE_LENGTH) ||
        !isBoundedString(entry.excerpt)
      ) {
        return { ok: false, reason: 'malformed-refutation-evidence' };
      }
      evidence.push({ path: entry.path, excerpt: entry.excerpt });
    }
    assertions.push({ assertion: assertion.assertion, verdict: assertion.verdict, evidence });
  }
  return { ok: true, value: { claim: value.claim, assertions } };
}

function parseDistinctFrom(
  value: unknown,
): ParseResult<readonly { readonly caseId: string; readonly reason: string }[]> {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CASE_ROWS) {
    return { ok: false, reason: 'invalid-case-keys' };
  }
  const distinctFrom: { caseId: string; reason: string }[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      !hasExactKeys(entry, ['caseId', 'reason']) ||
      !isBoundedString(entry.caseId, MAX_REFERENCE_LENGTH) ||
      !isBoundedString(entry.reason)
    ) {
      return { ok: false, reason: 'invalid-case-keys' };
    }
    distinctFrom.push({ caseId: entry.caseId, reason: entry.reason });
  }
  return { ok: true, value: distinctFrom };
}

function parseReRaise(
  value: unknown,
): ParseResult<{ readonly kind: 'residual-gap' | 'repeat'; readonly reason: string }> {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['kind', 'reason']) ||
    !oneOf(value.kind, ['residual-gap', 'repeat'] as const) ||
    !isBoundedString(value.reason)
  ) {
    return { ok: false, reason: 'invalid-case-keys' };
  }
  return { ok: true, value: { kind: value.kind, reason: value.reason } };
}

function parseCaseRow(value: unknown, mode: RemediationCaseJudgement['mode']): ParseResult<RemediationCaseRow> {
  if (!isRecord(value)) return { ok: false, reason: 'invalid-case-keys' };
  if (Object.hasOwn(value, 'operatorAcceptance')) return { ok: false, reason: 'operator-owned-acceptance' };
  if (Object.hasOwn(value, 'operatorResolution')) return { ok: false, reason: 'operator-owned-resolution' };
  if (
    !oneOf(
      value.disposition,
      mode === 'case-v2'
        ? (['act', 'defer', 'reject', 'refute', 'advisory', 'escalate'] as const)
        : (['act', 'defer', 'reject', 'refute', 'advisory'] as const),
    )
  ) {
    return { ok: false, reason: 'invalid-case-disposition' };
  }
  if (value.disposition === 'refute' && value.refutation === undefined) {
    return { ok: false, reason: 'invalid-refutation' };
  }
  const baseKeys =
    value.disposition === 'refute'
      ? value.existingCaseId === undefined
        ? ['caseRef', 'disposition', 'priority', 'rationale', 'confidence', 'effect', 'refutation']
        : ['caseRef', 'existingCaseId', 'disposition', 'priority', 'rationale', 'confidence', 'effect', 'refutation']
      : value.disposition === 'escalate'
        ? value.existingCaseId === undefined
          ? ['caseRef', 'disposition', 'priority', 'rationale', 'confidence', 'effect', 'escalation']
          : ['caseRef', 'existingCaseId', 'disposition', 'priority', 'rationale', 'confidence', 'effect', 'escalation']
        : value.disposition === 'advisory'
          ? value.existingCaseId === undefined
            ? ['caseRef', 'disposition', 'priority', 'rationale', 'confidence', 'effect', 'adjudicatedSeverity']
            : [
                'caseRef',
                'existingCaseId',
                'disposition',
                'priority',
                'rationale',
                'confidence',
                'effect',
                'adjudicatedSeverity',
              ]
          : value.existingCaseId === undefined
            ? ['caseRef', 'disposition', 'priority', 'rationale', 'confidence', 'effect']
            : ['caseRef', 'existingCaseId', 'disposition', 'priority', 'rationale', 'confidence', 'effect'];
  const expectedKeys = [
    ...baseKeys,
    ...(value.distinctFrom === undefined ? [] : ['distinctFrom']),
    ...(value.reRaise === undefined ? [] : ['reRaise']),
  ];
  if (
    !hasExactKeys(value, expectedKeys) ||
    !isBoundedString(value.caseRef, MAX_REFERENCE_LENGTH) ||
    (value.existingCaseId !== undefined && !isBoundedString(value.existingCaseId, MAX_REFERENCE_LENGTH)) ||
    !isBoundedString(value.rationale)
  ) {
    return { ok: false, reason: 'invalid-case-keys' };
  }
  const distinctFrom = value.distinctFrom === undefined ? undefined : parseDistinctFrom(value.distinctFrom);
  if (distinctFrom !== undefined && !distinctFrom.ok) return distinctFrom;
  const reRaise = value.reRaise === undefined ? undefined : parseReRaise(value.reRaise);
  if (reRaise !== undefined && !reRaise.ok) return reRaise;
  if (!oneOf(value.priority, ['critical', 'high', 'medium', 'low'] as const)) {
    return { ok: false, reason: 'invalid-case-priority' };
  }
  if (!oneOf(value.confidence, ['high', 'medium', 'low'] as const)) {
    return { ok: false, reason: 'invalid-case-confidence' };
  }
  const effect = parseEffect(value.effect, value.disposition, mode);
  if (!effect.ok) return effect;
  const refutation = value.disposition === 'refute' ? parseRefutation(value.refutation) : undefined;
  if (refutation !== undefined && !refutation.ok) return refutation;
  if (
    value.disposition === 'escalate' &&
    (!isRecord(value.escalation) ||
      !hasExactKeys(value.escalation, ['owner']) ||
      !oneOf(value.escalation.owner, ['product', 'plan', 'architecture'] as const))
  ) {
    return { ok: false, reason: 'invalid-escalation' };
  }
  const escalation =
    value.disposition === 'escalate'
      ? (value.escalation as { readonly owner: RemediationCaseEscalationOwner })
      : undefined;
  const adjudicatedSeverity =
    value.disposition === 'advisory'
      ? value.adjudicatedSeverity === 'critical' ||
        value.adjudicatedSeverity === 'major' ||
        value.adjudicatedSeverity === 'minor' ||
        value.adjudicatedSeverity === 'nit'
        ? value.adjudicatedSeverity
        : undefined
      : undefined;
  if (value.disposition === 'advisory' && adjudicatedSeverity === undefined)
    return { ok: false, reason: 'invalid-case-keys' };
  return {
    ok: true,
    value: {
      caseRef: value.caseRef,
      ...(value.existingCaseId === undefined ? {} : { existingCaseId: value.existingCaseId }),
      ...(distinctFrom === undefined ? {} : { distinctFrom: distinctFrom.value }),
      ...(reRaise === undefined ? {} : { reRaise: reRaise.value }),
      disposition: value.disposition,
      priority: value.priority,
      rationale: value.rationale,
      confidence: value.confidence,
      effect: effect.value,
      ...(refutation === undefined ? {} : { refutation: refutation.value }),
      ...(escalation === undefined ? {} : { escalation }),
      ...(adjudicatedSeverity === undefined ? {} : { adjudicatedSeverity }),
    },
  };
}

function parseConsistency(value: unknown): ParseResult<RemediationCaseV2Consistency> {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['verdict', 'sourceIds', 'caseRefs', 'rationale']) ||
    !oneOf(value.verdict, ['consistent', 'blocked'] as const) ||
    !Array.isArray(value.sourceIds) ||
    value.sourceIds.length === 0 ||
    value.sourceIds.length > MAX_SOURCE_ROWS ||
    !value.sourceIds.every((sourceId) => isBoundedString(sourceId, MAX_REFERENCE_LENGTH)) ||
    !Array.isArray(value.caseRefs) ||
    value.caseRefs.length === 0 ||
    value.caseRefs.length > MAX_CASE_ROWS ||
    !value.caseRefs.every((caseRef) => isBoundedString(caseRef, MAX_REFERENCE_LENGTH)) ||
    !isBoundedString(value.rationale)
  ) {
    return { ok: false, reason: 'invalid-consistency' };
  }
  return {
    ok: true,
    value: { verdict: value.verdict, sourceIds: value.sourceIds, caseRefs: value.caseRefs, rationale: value.rationale },
  };
}

function parseRemediationCaseJudgement(value: unknown): ParseResult<RemediationCaseJudgement> {
  if (!isRecord(value)) {
    return { ok: false, reason: 'invalid-top-level-keys' };
  }
  if (value.mode !== 'case-v1' && value.mode !== 'case-v2') return { ok: false, reason: 'unknown-mode' };
  const mode = value.mode;
  if (
    !hasExactKeys(
      value,
      mode === 'case-v2'
        ? ['mode', 'domain', 'sourceOutcomes', 'cases', 'consistency']
        : ['mode', 'domain', 'sourceOutcomes', 'cases'],
    )
  ) {
    return { ok: false, reason: 'invalid-top-level-keys' };
  }
  if (value.domain !== 'build_review') return { ok: false, reason: 'unknown-domain' };
  if (
    !Array.isArray(value.sourceOutcomes) ||
    value.sourceOutcomes.length > MAX_SOURCE_ROWS ||
    !Array.isArray(value.cases) ||
    value.cases.length > MAX_CASE_ROWS
  ) {
    return { ok: false, reason: 'invalid-top-level-keys' };
  }
  const sourceOutcomes: RemediationCaseSourceRow[] = [];
  for (const source of value.sourceOutcomes) {
    const parsed = parseSourceRow(source, mode);
    if (!parsed.ok) return parsed;
    sourceOutcomes.push(parsed.value);
  }
  const cases: RemediationCaseRow[] = [];
  for (const judgement of value.cases) {
    const parsed = parseCaseRow(judgement, mode);
    if (!parsed.ok) return parsed;
    cases.push(parsed.value);
  }
  if (mode === 'case-v1') return { ok: true, value: { mode, domain: 'build_review', sourceOutcomes, cases } };
  const consistency = parseConsistency(value.consistency);
  return consistency.ok
    ? { ok: true, value: { mode, domain: 'build_review', sourceOutcomes, cases, consistency: consistency.value } }
    : consistency;
}

/**
 * Parses an already-materialized judgement value with the same strict contract
 * as the provider artifact.  The case store uses it to revalidate the graph it
 * retained for a halted build-review batch before that graph is replayed.
 */
export function parseRemediationCaseJudgementValue(
  value: unknown,
): { readonly ok: true; readonly judgement: RemediationCaseJudgement } | { readonly ok: false } {
  const parsed = parseRemediationCaseJudgement(value);
  return parsed.ok ? { ok: true, judgement: parsed.value } : { ok: false };
}

/**
 * Reads only the additive case-mode remediation result. Legacy remediation
 * artifacts remain isolated from the typed remediation-plan store.
 */
export async function readRemediationCaseJudgement(
  projectRoot: string,
  sessionStartedAt: number | undefined,
): Promise<ReadRemediationCaseJudgementResult> {
  const path = remediationCaseJudgementPath(projectRoot);
  if (!(await isFreshSinceSession(path, sessionStartedAt))) {
    return { ok: false, reason: 'missing-or-stale-artifact' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
  const result = parseRemediationCaseJudgement(parsed);
  return result.ok ? { ok: true, judgement: result.value } : result;
}

export async function relocateRemediationCaseJudgement(projectRoot: string, child: ChildId): Promise<void> {
  const destination = remediationCaseJudgementPath(projectRoot, child);
  await mkdir(dirname(destination), { recursive: true });
  await rename(remediationCaseJudgementPath(projectRoot), destination);
}

export async function removeRemediationCaseJudgement(projectRoot: string, child?: ChildId): Promise<void> {
  await rm(remediationCaseJudgementPath(projectRoot, child), { force: true });
}
