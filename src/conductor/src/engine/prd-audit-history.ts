import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { ConductorEvent } from '../types/events.js';
import type { PersistedPrdAuditVerdict } from './prd-audit-verdict-store.js';

export const PRD_AUDIT_HISTORY_PATH = '.pipeline/prd-audit-history.json';

export type PrdAuditLapDisposition =
  | { readonly decision: 'none' }
  | { readonly decision: 'record' | 'accept' | 'refuse'; readonly authority: string; readonly rationale: string };
interface PrdAuditLapFindingBase {
  readonly id: string;
  readonly key: string;
  readonly evidence: string;
  readonly rationale: string;
  readonly disposition: PrdAuditLapDisposition;
}
export type PrdAuditLapFinding =
  | (PrdAuditLapFindingBase & { readonly kind: 'criterion'; readonly grade: 'FIXABLE'; readonly ownerTaskId: string })
  | (PrdAuditLapFindingBase & { readonly kind: 'criterion'; readonly grade: 'PLAN_GAP' })
  | (PrdAuditLapFindingBase & {
      readonly kind: 'criterion';
      readonly grade: 'OVER_SCOPE';
      readonly intentRelation: 'within' | 'outside-harmless' | 'outside-visible';
    })
  | (PrdAuditLapFindingBase & {
      readonly kind: 'no-owner';
      readonly grade: 'OVER_SCOPE';
      readonly intentRelation: 'within' | 'outside-harmless' | 'outside-visible';
    });
export interface PrdAuditLapRepair {
  readonly receiptId: string;
  readonly criteria: readonly string[];
  readonly taskIds: readonly string[];
}

/** Combine newly appended repair tasks with reopened existing tasks once. */
export function prdAuditRepairTaskIds(appendedTaskIds: readonly string[], boundTaskIds: readonly string[]): string[] {
  return [...new Set([...appendedTaskIds, ...boundTaskIds])];
}

/** Extract the task ids represented by one routed PRD-audit repair round. */
export function routedPrdAuditRepairTaskIds(round: {
  readonly items: readonly { readonly taskIds?: readonly string[] }[];
  readonly allocation: Readonly<Record<number, { readonly remTaskIds: readonly string[] }>>;
}): string[] {
  return prdAuditRepairTaskIds(
    Object.values(round.allocation).flatMap((allocation) => allocation.remTaskIds),
    round.items.flatMap((item) => item.taskIds ?? []),
  );
}

export interface PrdAuditLap {
  readonly attemptId: string;
  readonly ordinal: number;
  readonly codeStamp: string | null;
  readonly complete: boolean;
  readonly passCount: number;
  readonly findings: readonly PrdAuditLapFinding[];
  readonly repairs: readonly PrdAuditLapRepair[];
}
export interface PrdAuditHistory {
  readonly version: 1;
  readonly laps: readonly PrdAuditLap[];
}
export type ReadPrdAuditHistoryResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable'; readonly reason: 'corrupt' | 'unsupported-version'; readonly detail: string }
  | { readonly kind: 'present'; readonly value: PrdAuditHistory; readonly bytes: string };
export interface PrdAuditHistoryEvents {
  emit(event: ConductorEvent): Promise<void>;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function keys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return Object.keys(value).length === expected.length && Object.keys(value).every((k) => expected.includes(k));
}
function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function disposition(value: unknown): value is PrdAuditLapDisposition {
  return (
    record(value) &&
    ((keys(value, ['decision']) && value.decision === 'none') ||
      (keys(value, ['decision', 'authority', 'rationale']) &&
        ['record', 'accept', 'refuse'].includes(String(value.decision)) &&
        text(value.authority) &&
        text(value.rationale)))
  );
}
function finding(value: unknown): value is PrdAuditLapFinding {
  if (
    !record(value) ||
    !text(value.id) ||
    !text(value.key) ||
    !text(value.evidence) ||
    !text(value.rationale) ||
    !disposition(value.disposition)
  )
    return false;
  const base = ['id', 'kind', 'key', 'grade', 'evidence', 'rationale', 'disposition'];
  const relation = value.intentRelation;
  const validRelation = relation === 'within' || relation === 'outside-harmless' || relation === 'outside-visible';
  if (value.kind === 'criterion' && value.grade === 'FIXABLE')
    return keys(value, [...base, 'ownerTaskId']) && text(value.ownerTaskId);
  if (value.kind === 'criterion' && value.grade === 'PLAN_GAP') return keys(value, base);
  if (value.kind === 'criterion' && value.grade === 'OVER_SCOPE')
    return keys(value, [...base, 'intentRelation']) && validRelation;
  return (
    value.kind === 'no-owner' &&
    value.grade === 'OVER_SCOPE' &&
    keys(value, [...base, 'intentRelation']) &&
    validRelation
  );
}
function lap(value: unknown): value is PrdAuditLap {
  return (
    record(value) &&
    keys(value, ['attemptId', 'ordinal', 'codeStamp', 'complete', 'passCount', 'findings', 'repairs']) &&
    text(value.attemptId) &&
    Number.isInteger(value.ordinal) &&
    (value.ordinal as number) > 0 &&
    (value.codeStamp === null || text(value.codeStamp)) &&
    typeof value.complete === 'boolean' &&
    Number.isInteger(value.passCount) &&
    (value.passCount as number) >= 0 &&
    Array.isArray(value.findings) &&
    value.findings.every(finding) &&
    Array.isArray(value.repairs) &&
    value.repairs.every(
      (r) =>
        record(r) &&
        keys(r, ['receiptId', 'criteria', 'taskIds']) &&
        text(r.receiptId) &&
        Array.isArray(r.criteria) &&
        r.criteria.every(text) &&
        Array.isArray(r.taskIds) &&
        r.taskIds.every(text),
    )
  );
}

export async function readPrdAuditHistory(worktree: string): Promise<ReadPrdAuditHistoryResult> {
  const path = join(worktree, PRD_AUDIT_HISTORY_PATH);
  let bytes: string;
  try {
    bytes = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
    return { kind: 'unreadable', reason: 'corrupt', detail: `${PRD_AUDIT_HISTORY_PATH} is unreadable` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(bytes);
  } catch {
    return { kind: 'unreadable', reason: 'corrupt', detail: `${PRD_AUDIT_HISTORY_PATH} is corrupt` };
  }
  if (record(raw) && raw.version !== 1)
    return {
      kind: 'unreadable',
      reason: 'unsupported-version',
      detail: `${PRD_AUDIT_HISTORY_PATH} has unsupported version`,
    };
  if (
    !record(raw) ||
    !keys(raw, ['version', 'laps']) ||
    raw.version !== 1 ||
    !Array.isArray(raw.laps) ||
    !raw.laps.every(lap)
  )
    return { kind: 'unreadable', reason: 'corrupt', detail: `${PRD_AUDIT_HISTORY_PATH} is corrupt` };
  return { kind: 'present', value: { version: 1, laps: raw.laps }, bytes };
}
/**
 * Every lap, disposition and repair mutation is guarded by review admission:
 * the prior history must match its committed digest, so a lost lap is never
 * silently reconstructed from a later verdict, and the write advances it.
 */
async function guardedHistoryWrite(worktree: string, value: PrdAuditHistory): Promise<void> {
  const { guardReviewEvidenceWrite } = await import('./review-evidence.js');
  await guardReviewEvidenceWrite(worktree, () => atomicWrite(join(worktree, PRD_AUDIT_HISTORY_PATH), value), {
    strictGate: 'prd_audit',
  });
}
async function atomicWrite(path: string, value: PrdAuditHistory): Promise<void> {
  let temp: string | undefined;
  try {
    await mkdir(dirname(path), { recursive: true });
    temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rename(temp, path);
  } catch (error) {
    throw new Error(
      `could not write ${PRD_AUDIT_HISTORY_PATH}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  } finally {
    if (temp !== undefined) await rm(temp, { force: true }).catch(() => undefined);
  }
}
function findings(verdict: PersistedPrdAuditVerdict): PrdAuditLapFinding[] {
  const all = [...verdict.judgment.criterionJudgments, ...verdict.judgment.noOwnerObservations];
  return all
    .filter((j): j is typeof j & { grade: 'FIXABLE' | 'PLAN_GAP' | 'OVER_SCOPE' } => j.grade !== 'PASS')
    .map((judgment, index): PrdAuditLapFinding => {
      const key = 'criterionId' in judgment ? judgment.criterionId : judgment.presentationOrdinal;
      const match = verdict.recordedDispositions.find((d) => d.criterionId === key && d.grade === judgment.grade);
      const base: PrdAuditLapFindingBase = {
        id: `prd-audit:${verdict.attemptId}:${index + 1}`,
        key,
        evidence: judgment.evidence,
        rationale: judgment.rationale,
        disposition: match
          ? { decision: match.decision, authority: match.authority, rationale: match.rationale }
          : { decision: 'none' },
      };
      if (!('criterionId' in judgment))
        return { ...base, kind: 'no-owner', grade: 'OVER_SCOPE', intentRelation: judgment.intentRelation };
      if (judgment.grade === 'FIXABLE')
        return { ...base, kind: 'criterion', grade: 'FIXABLE', ownerTaskId: judgment.ownerTaskId! };
      if (judgment.grade === 'OVER_SCOPE')
        return { ...base, kind: 'criterion', grade: 'OVER_SCOPE', intentRelation: judgment.intentRelation! };
      return { ...base, kind: 'criterion', grade: 'PLAN_GAP' };
    });
}
function counts(
  lap: PrdAuditLap,
): Pick<Extract<ConductorEvent, { type: 'prd_audit_lap_recorded' }>, 'findings' | 'byGrade' | 'byDisposition'> {
  const byGrade = { FIXABLE: 0, PLAN_GAP: 0, OVER_SCOPE: 0 };
  const byDisposition = { none: 0, record: 0, accept: 0, refuse: 0 };
  for (const f of lap.findings) {
    byGrade[f.grade]++;
    byDisposition[f.disposition.decision]++;
  }
  return { findings: lap.findings.length, byGrade, byDisposition };
}
async function emit(
  events: PrdAuditHistoryEvents | undefined,
  lap: PrdAuditLap,
  cause: 'verdict' | 'disposition' | 'repair',
): Promise<void> {
  if (events)
    await events.emit({
      type: 'prd_audit_lap_recorded',
      step: 'prd_audit',
      attemptId: lap.attemptId,
      lap: lap.ordinal,
      cause,
      ...counts(lap),
    });
}
export async function recordPrdAuditLap(
  worktree: string,
  verdict: PersistedPrdAuditVerdict,
  events?: PrdAuditHistoryEvents,
): Promise<{ readonly lap: PrdAuditLap; readonly changed: boolean }> {
  const prior = await readPrdAuditHistory(worktree);
  if (prior.kind === 'unreadable') throw new Error(prior.detail);
  const history = prior.kind === 'present' ? prior.value : { version: 1 as const, laps: [] as readonly PrdAuditLap[] };
  const old = history.laps.find((l) => l.attemptId === verdict.attemptId);
  const next: PrdAuditLap = {
    attemptId: verdict.attemptId,
    ordinal: old?.ordinal ?? history.laps.length + 1,
    codeStamp: verdict.codeStamp,
    complete: verdict.complete,
    passCount: verdict.judgment.criterionJudgments.filter((j) => j.grade === 'PASS').length,
    findings: findings(verdict),
    repairs: old?.repairs ?? [],
  };
  if (old && JSON.stringify(old) === JSON.stringify(next)) return { lap: old, changed: false };
  const updated: PrdAuditHistory = {
    version: 1,
    laps: old ? history.laps.map((l) => (l.attemptId === verdict.attemptId ? next : l)) : [...history.laps, next],
  };
  await guardedHistoryWrite(worktree, updated);
  await emit(events, next, old ? 'disposition' : 'verdict');
  return { lap: next, changed: true };
}
export async function recordPrdAuditRepair(
  worktree: string,
  attemptId: string,
  repair: PrdAuditLapRepair,
  events?: PrdAuditHistoryEvents,
): Promise<{ readonly changed: boolean }> {
  if (repair.criteria.length === 0) return { changed: false };
  const prior = await readPrdAuditHistory(worktree);
  if (prior.kind === 'unreadable') throw new Error(prior.detail);
  if (prior.kind === 'absent') return { changed: false };
  const lap = prior.value.laps.find((l) => l.attemptId === attemptId);
  if (!lap) return { changed: false };
  const priorRepair = lap.repairs.find((r) => r.receiptId === repair.receiptId);
  const mergedRepair: PrdAuditLapRepair = priorRepair
    ? {
        receiptId: priorRepair.receiptId,
        criteria: [...new Set([...priorRepair.criteria, ...repair.criteria])],
        taskIds: [...new Set([...priorRepair.taskIds, ...repair.taskIds])],
      }
    : repair;
  if (priorRepair && JSON.stringify(priorRepair) === JSON.stringify(mergedRepair)) return { changed: false };
  const updatedLap = {
    ...lap,
    repairs: priorRepair
      ? lap.repairs.map((existing) => (existing === priorRepair ? mergedRepair : existing))
      : [...lap.repairs, mergedRepair],
  };
  const updated = { version: 1 as const, laps: prior.value.laps.map((l) => (l === lap ? updatedLap : l)) };
  await guardedHistoryWrite(worktree, updated);
  await emit(events, updatedLap, 'repair');
  return { changed: true };
}
export async function clearPrdAuditHistory(worktree: string): Promise<void> {
  await rm(join(worktree, PRD_AUDIT_HISTORY_PATH), { force: true });
}
export function prdAuditHistoryDigest(bytes: string): string {
  return createHash('sha256').update(bytes).digest('hex');
}
