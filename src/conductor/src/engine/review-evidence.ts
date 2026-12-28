// review-evidence.ts — the production seams of review-history admission.
//
// `review-admission.ts` owns the durable ref and its transitions.  This module
// connects that authority to the evidence it protects: it observes the PRD
// lap history and the kickback ledger, commits engine-owned writes to them,
// refuses reviewer dispatch, settlement and cached reuse when continuity is
// uncertain, and applies an operator-authorized restart exactly once.

import { access, readFile, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { isFeatureSlug } from '../execution/feature-slug.js';
import type { ConductorEvent } from '../types/events.js';
import { AS_BUILT_VERDICT_PATH } from './as-built-verdict-store.js';
import {
  KICKBACK_LEDGER_PATH,
  readKickbackLedgerResult,
  readPendingAsBuiltRemediationFindings,
} from './kickback-ledger.js';
import { PRD_AUDIT_HISTORY_PATH, readPrdAuditHistory } from './prd-audit-history.js';
import { PRD_AUDIT_REPORT_PATH, PRD_AUDIT_VERDICT_PATH } from './prd-audit-verdict-store.js';
import {
  advanceReviewAdmissionGates,
  authorizeReviewRestart,
  consumeReviewRestart,
  readReviewAdmission,
  reviewHistoryFaultToken,
  reviewInputDigest,
  verifyReviewAdmissionInputs,
  type ExpectedReviewInput,
  type ReviewAdmissionDependencies,
  type ReviewAdmissionGate,
  type ReviewAdmissionScope,
  type ReviewGate,
  type ReviewInputObservation,
  type StoredReviewAdmission,
} from './review-admission.js';
import { readState } from './state.js';
import { resolveRepairPlanBinding } from './repair-plan-binding.js';
import { resolveFeaturePlanPath } from './artifacts.js';
import { planStem } from './plan-stem.js';
import { PRD_AUDIT_PROJECTION_LIMITS } from './prd-audit-projection.js';
import { loadConfig } from './config.js';
import { resolveActiveChild } from './child-cursor.js';
import { routingEligible } from './routing/route-types.js';
import { enumerateRouteReceiptRecords } from './routing/round-receipt.js';
import { makeGitRunner } from './rebase.js';

export const REVIEW_GATES: readonly ReviewGate[] = ['prd_audit', 'architecture_review_as_built'];

/** Reviewer context: discarded by an authorized restart. */
export const REVIEW_CONTEXT_SOURCE = {
  prd_audit: 'history',
  architecture_review_as_built: 'findings',
} as const satisfies Record<ReviewGate, string>;

/** Enforcement record shared by both gates: budgets, pending repairs and pending findings. */
export const REVIEW_ENFORCEMENT_SOURCE = 'ledger';

export type ReviewEvidenceSource = 'history' | 'findings' | 'ledger' | 'widening';

const SOURCE_PATH: Readonly<Record<ReviewEvidenceSource, string>> = {
  history: PRD_AUDIT_HISTORY_PATH,
  findings: `${KICKBACK_LEDGER_PATH}#pendingAsBuiltRemediationFindings`,
  ledger: KICKBACK_LEDGER_PATH,
  // The PRD projection joins these two stores.  Treat them as one source so
  // an unrelated remediation case cannot perturb the admission digest.
  widening: '.pipeline/accepted-widenings.json + .pipeline/remediation-cases.json#prdWideningCases',
};

const FLAT: ReviewAdmissionScope = { kind: 'flat' };

export type ReviewHistoryCause = 'missing' | 'changed' | 'unreadable' | 'over-limit';

/** One fail-closed review-history refusal, shared by the halt and its event. */
export interface ReviewHistoryFault {
  readonly feature: string;
  readonly gate: ReviewGate;
  readonly source: string;
  readonly cause: ReviewHistoryCause;
  readonly generation: number;
  readonly fault: string;
  readonly recovery: string;
  readonly actual?: number;
  readonly limit?: number;
}

export type ReviewDispatchAdmission =
  | { readonly kind: 'unenforced' }
  | { readonly kind: 'admitted'; readonly slug: string; readonly generation: number; readonly ordinal: number }
  | { readonly kind: 'unavailable'; readonly fault: ReviewHistoryFault };

export interface ReviewEvidenceEvents {
  emit(event: ConductorEvent): Promise<void> | void;
}

export interface ReviewEvidenceDependencies extends ReviewAdmissionDependencies {
  readonly events?: ReviewEvidenceEvents;
}

/** Raised instead of writing reviewer evidence whose prior commitment cannot be verified. */
export class ReviewEvidenceContinuityError extends Error {
  constructor(readonly fault: Pick<ReviewHistoryFault, 'gate' | 'source' | 'cause'>) {
    super(
      `review history continuity is uncertain for ${fault.gate}: ${fault.source} is ${fault.cause}; ` +
        'refusing to write over or reconstruct committed review evidence',
    );
    this.name = 'ReviewEvidenceContinuityError';
  }
}

export function reviewHistorySourcePath(source: string): string {
  return (SOURCE_PATH as Record<string, string>)[source] ?? source;
}

/** The operator-facing halt text; the event carries the same structured facts. */
export function renderReviewHistoryFault(fault: ReviewHistoryFault): string {
  const bounds =
    fault.actual === undefined || fault.limit === undefined ? '' : ` (actual ${fault.actual}, limit ${fault.limit})`;
  return (
    `review history unavailable for ${fault.gate}: source ${fault.source} (${reviewHistorySourcePath(fault.source)}) ` +
    `is ${fault.cause}${bounds}; generation ${fault.generation}, fault ${fault.fault}. Recovery: ${fault.recovery}`
  );
}

export function reviewHistoryFault(input: {
  readonly slug: string;
  readonly gate: ReviewGate;
  readonly source: string;
  readonly cause: ReviewHistoryCause;
  readonly generation: number;
  readonly actual?: number;
  readonly limit?: number;
}): ReviewHistoryFault {
  const fault = reviewHistoryFaultToken({ ...input, scope: FLAT });
  // ai-conductor:session-command-context=operator-only
  const restart =
    `ai-conductor review-history restart --feature ${input.slug} --gate ${input.gate} --fault ${fault} ` +
    `--rationale "<reason>", then ai-conductor halt clear --feature ${input.slug} --rationale "<reason>"`;
  // /ai-conductor:session-command-context
  const recovery =
    input.source === REVIEW_ENFORCEMENT_SOURCE || input.source === 'widening'
      ? `restore ${reviewHistorySourcePath(input.source)} to its committed state; enforcement records cannot be reset by restart`
      : input.source === 'review-admission'
        ? `restore refs/conductor/${input.slug}/review-admission to its committed state; admission authority cannot be reset by restart`
        : input.cause === 'over-limit' && input.source === 'history'
          ? `authorize a fresh review to rotate the oversized PRD lap history: ${restart}`
          : input.cause === 'over-limit'
            ? `resolve the active prior context below the limit; active duties cannot be discarded by restart`
            : `restore ${reviewHistorySourcePath(input.source)} to its committed state, or authorize a fresh review: ${restart}`;
  return {
    feature: input.slug,
    gate: input.gate,
    source: input.source,
    cause: input.cause,
    generation: input.generation,
    fault,
    recovery,
    ...(input.actual === undefined ? {} : { actual: input.actual }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  };
}

async function readBytes(path: string): Promise<ReviewInputObservation> {
  try {
    return { kind: 'present', bytes: await readFile(path, 'utf8') };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'unreadable' };
  }
}

/**
 * Observe every source a gate may commit.  Absence is reported only for a
 * confirmed ENOENT (or an empty pending-findings set in a readable ledger);
 * every damaged or failed read is `unreadable`, never an empty set.
 */
export async function observeReviewInputs(
  worktree: string,
): Promise<Readonly<Record<ReviewEvidenceSource, ReviewInputObservation>>> {
  const [history, ledgerBytes, ledger, decisions, cases] = await Promise.all([
    readPrdAuditHistory(worktree),
    readBytes(join(worktree, KICKBACK_LEDGER_PATH)),
    readKickbackLedgerResult(worktree),
    readBytes(join(worktree, '.pipeline', 'accepted-widenings.json')),
    readBytes(join(worktree, '.pipeline', 'remediation-cases.json')),
  ]);
  const historyObservation: ReviewInputObservation =
    history.kind === 'present'
      ? { kind: 'present', bytes: history.bytes }
      : history.kind === 'absent'
        ? { kind: 'absent' }
        : { kind: 'unreadable' };
  if (ledger.kind === 'unreadable' || ledgerBytes.kind === 'unreadable' || ledgerBytes.kind !== ledgerKind(ledger))
    return {
      history: historyObservation,
      ledger: { kind: 'unreadable' },
      findings: { kind: 'unreadable' },
      widening: { kind: 'unreadable' },
    };
  const pending = ledger.kind === 'ok' ? (ledger.ledger.pendingAsBuiltRemediationFindings ?? []) : [];
  const widening = canonicalWideningObservation(await resolveReviewFeatureSlug(worktree), decisions, cases);
  return {
    history: historyObservation,
    ledger: ledgerBytes,
    findings: pending.length === 0 ? { kind: 'absent' } : { kind: 'present', bytes: JSON.stringify(pending) },
    widening,
  };
}

/** Commit only PRD widening obligations, never unrelated case/outbox bytes. */
function canonicalWideningObservation(
  slug: string | undefined,
  decisions: ReviewInputObservation,
  cases: ReviewInputObservation,
): ReviewInputObservation {
  if (decisions.kind === 'unreadable' || cases.kind === 'unreadable') return { kind: 'unreadable' };
  if (decisions.kind === 'absent' && cases.kind === 'absent') return { kind: 'absent' };
  try {
    const decisionDocument = decisions.kind === 'present' ? JSON.parse(decisions.bytes) : undefined;
    const caseDocument = cases.kind === 'present' ? JSON.parse(cases.bytes) : undefined;
    // These are the canonical projections consumed by the PRD gate.  Parsing
    // here makes malformed/foreign-shaped stores fail closed rather than
    // committing their incidental serialized envelope.
    const accepted = decisionDocument === undefined ? [] : decisionDocument.decisions;
    const wideningCases = caseDocument === undefined ? [] : caseDocument.prdWideningCases;
    const decisionFeature = decisionDocument?.feature?.feature;
    const caseFeature = caseDocument?.feature?.feature;
    if (
      !Array.isArray(accepted) ||
      !Array.isArray(wideningCases) ||
      (decisionDocument !== undefined && (typeof decisionFeature !== 'string' || decisionFeature !== slug)) ||
      (caseDocument !== undefined && (typeof caseFeature !== 'string' || caseFeature !== slug))
    )
      return { kind: 'unreadable' };
    if (accepted.length === 0 && wideningCases.length === 0) return { kind: 'absent' };
    return { kind: 'present', bytes: JSON.stringify({ decisions: accepted, prdWideningCases: wideningCases }) };
  } catch {
    return { kind: 'unreadable' };
  }
}

function ledgerKind(ledger: Awaited<ReturnType<typeof readKickbackLedgerResult>>): 'present' | 'absent' | 'unreadable' {
  return ledger.kind === 'ok' ? 'present' : ledger.kind;
}

function committed(observation: ReviewInputObservation): ExpectedReviewInput | undefined {
  if (observation.kind === 'unreadable') return undefined;
  return observation.kind === 'absent'
    ? { kind: 'absent' }
    : { kind: 'digest', value: reviewInputDigest(observation.bytes) };
}

function sameExpected(left: ExpectedReviewInput | undefined, right: ExpectedReviewInput | undefined): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Open routing receipts are active work even when they contain no optional finding list. */
async function openRouteDuties(worktree: string, slug: string): Promise<readonly string[]> {
  const config = await loadConfig(worktree);
  // A feature without stacked-routing configuration has no route namespace;
  // this is an ordinary flat feature, not damaged route state.
  if (!config.ok) return [];
  const cursor = await resolveActiveChild(worktree, slug);
  if (!cursor || !routingEligible(cursor, config.config)) return [];
  const records = await enumerateRouteReceiptRecords({
    projectRoot: worktree,
    slug,
    routing: { cursor, config: config.config },
    git: makeGitRunner(worktree),
  });
  const duties: string[] = [];
  for (const record of records) {
    if (record.kind !== 'ok') throw new Error(`route receipt ${record.kind}`);
    if (record.record.phase === 'prepared' || record.record.phase === 'open')
      duties.push(`route duty ${record.roundId} (refs/conductor/${slug}/routes/${record.roundId})`);
  }
  return duties;
}

/** The feature slug that keys the admission ref for this worktree, if any. */
export async function resolveReviewFeatureSlug(worktree: string, hint?: string): Promise<string | undefined> {
  // Admission authority lives in the feature checkout's Git refs.  A
  // directory that is not itself a checkout root has no such authority.
  try {
    await access(join(worktree, '.git'));
  } catch {
    return undefined;
  }
  if (isFeatureSlug(hint)) return hint;
  // Foreground inline runs retain the operator's free-text description in
  // state, while first-use authority is keyed by the authored plan stem.
  // Resolve through that same binding before falling back to no authority.
  const planPath = await resolveFeaturePlanPath(worktree, undefined);
  if (planPath) return planStem(planPath);
  const state = await readState(join(worktree, '.pipeline', 'conduct-state.json'));
  return state.ok && isFeatureSlug(state.value.feature_desc) ? state.value.feature_desc : undefined;
}

async function isGitCheckout(worktree: string): Promise<boolean> {
  try {
    await access(join(worktree, '.git'));
    return true;
  } catch {
    return false;
  }
}

function gateOf(stored: StoredReviewAdmission, gate: ReviewGate): ReviewAdmissionGate | undefined {
  return stored.record.entries.flat?.gates[gate];
}

function verifyGate(
  stored: StoredReviewAdmission,
  gate: ReviewGate,
  observed: Readonly<Record<string, ReviewInputObservation>>,
) {
  return verifyReviewAdmissionInputs(stored, FLAT, gate, observed);
}

/** A committed admission belongs only to the stable authored plan path. */
async function planIdentityFault(
  worktree: string,
  stored: StoredReviewAdmission,
  gate: ReviewGate,
): Promise<'missing' | 'changed' | undefined> {
  const authority = gateOf(stored, gate);
  if (!authority) return 'missing';
  const binding = await resolveRepairPlanBinding(worktree);
  if (binding.kind !== 'bound') return 'missing';
  return binding.identity === authority.planIdentity ? undefined : 'changed';
}

function admissionFault(
  slug: string,
  gate: ReviewGate,
  cause: ReviewHistoryCause,
  generation = 0,
): ReviewDispatchAdmission {
  return {
    kind: 'unavailable',
    fault: reviewHistoryFault({ slug, gate, source: 'review-admission', cause, generation }),
  };
}

/**
 * Wrap one engine-owned write to the PRD lap history or the kickback ledger.
 *
 * The prior bytes must match the committed generation before the write may
 * advance it; an unexpected loss is never adopted as the new commitment.  With
 * `strictGate`, the write itself is refused when that gate's prior evidence is
 * uncertain, so a lost lap is never silently reconstructed from later data.
 */
export async function guardReviewEvidenceWrite<T>(
  worktree: string,
  write: () => Promise<T>,
  options: { readonly strictGate?: ReviewGate; readonly slug?: string } & ReviewAdmissionDependencies = {},
): Promise<T> {
  const slug = await resolveReviewFeatureSlug(worktree, options.slug);
  if (!slug) {
    if (options.strictGate && (await isGitCheckout(worktree)))
      throw new ReviewEvidenceContinuityError({
        gate: options.strictGate,
        source: 'review-admission',
        cause: 'missing',
      });
    return write();
  }
  let stored = await readReviewAdmission(worktree, slug, options);
  if (stored.kind === 'absent') {
    if (options.strictGate)
      throw new ReviewEvidenceContinuityError({
        gate: options.strictGate,
        source: 'review-admission',
        cause: 'missing',
      });
    return write();
  }
  if (stored.kind === 'unavailable') {
    if (options.strictGate)
      throw new ReviewEvidenceContinuityError({
        gate: options.strictGate,
        source: 'review-admission',
        cause: 'unreadable',
      });
    return write();
  }
  const before = await observeReviewInputs(worktree);
  if (options.strictGate) {
    const planFault = await planIdentityFault(worktree, stored, options.strictGate);
    if (planFault)
      throw new ReviewEvidenceContinuityError({
        gate: options.strictGate,
        source: 'review-admission',
        cause: planFault,
      });
    const check = verifyGate(stored, options.strictGate, before);
    if (check.kind === 'unavailable')
      throw new ReviewEvidenceContinuityError({ gate: options.strictGate, source: check.source, cause: check.cause });
  }
  const result = await write();
  const after = await observeReviewInputs(worktree);
  for (let attempt = 0; attempt < 3 && stored.kind === 'record'; attempt += 1) {
    const updates: Partial<Record<ReviewGate, { generation: number; expected: Record<string, ExpectedReviewInput> }>> =
      {};
    for (const gate of REVIEW_GATES) {
      const current = gateOf(stored, gate);
      if (!current || verifyGate(stored, gate, before).kind !== 'admitted') continue;
      const expected: Record<string, ExpectedReviewInput> = {};
      let commitable = true;
      for (const source of Object.keys(current.expected)) {
        const observation = (after as Record<string, ReviewInputObservation | undefined>)[source];
        const next = observation === undefined ? undefined : committed(observation);
        if (!next) commitable = false;
        else expected[source] = next;
      }
      if (!commitable) continue;
      if (Object.keys(expected).every((source) => sameExpected(expected[source], current.expected[source]))) continue;
      updates[gate] = { generation: current.generation, expected };
    }
    if (Object.keys(updates).length === 0) break;
    const written = await advanceReviewAdmissionGates(worktree, stored, FLAT, updates, options);
    if (written.kind !== 'cas-failed') break;
    // A concurrent writer won.  Re-read and retry only gates whose winning
    // commitment still matches this write's verified prior bytes.
    stored = await readReviewAdmission(worktree, slug, options);
  }
  return result;
}

function admittedOrFault(
  slug: string,
  stored: StoredReviewAdmission,
  gate: ReviewGate,
  observed: Readonly<Record<string, ReviewInputObservation>>,
): ReviewDispatchAdmission {
  const authority = gateOf(stored, gate)!;
  const check = verifyGate(stored, gate, observed);
  if (check.kind === 'unavailable')
    return {
      kind: 'unavailable',
      fault: reviewHistoryFault({
        slug,
        gate,
        source: check.source,
        cause: check.cause,
        generation: authority.generation,
      }),
    };
  return { kind: 'admitted', slug, generation: authority.generation, ordinal: authority.attempt.ordinal };
}

async function rotateContext(worktree: string, gate: ReviewGate, generation: number): Promise<void> {
  if (gate === 'prd_audit') {
    await rename(
      join(worktree, PRD_AUDIT_HISTORY_PATH),
      join(worktree, '.pipeline', `prd-audit-history.discarded-g${generation}.json`),
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await rm(join(worktree, PRD_AUDIT_VERDICT_PATH), { force: true });
    await rm(join(worktree, PRD_AUDIT_REPORT_PATH), { force: true });
    return;
  }
  await rm(join(worktree, AS_BUILT_VERDICT_PATH), { force: true });
}

/**
 * Admit one reviewer dispatch.  A pending operator restart is consumed here,
 * exactly once and only while the enforcement records still equal the
 * restoration evidence it was granted against.
 */
export async function admitReviewDispatch(
  worktree: string,
  input: { readonly gate: ReviewGate; readonly slug?: string },
  dependencies: ReviewEvidenceDependencies = {},
): Promise<ReviewDispatchAdmission> {
  const slug = await resolveReviewFeatureSlug(worktree, input.slug);
  if (!slug) {
    const fallbackSlug = basename(worktree);
    return !(await isGitCheckout(worktree))
      ? { kind: 'unenforced' }
      : admissionFault(fallbackSlug, input.gate, 'missing');
  }
  const stored = await readReviewAdmission(worktree, slug, dependencies);
  if (stored.kind === 'absent') return admissionFault(slug, input.gate, 'missing');
  if (stored.kind === 'unavailable')
    return {
      kind: 'unavailable',
      fault: reviewHistoryFault({
        slug,
        gate: input.gate,
        source: 'review-admission',
        cause: 'unreadable',
        generation: 0,
      }),
    };
  const authority = gateOf(stored, input.gate);
  if (!authority)
    return {
      kind: 'unavailable',
      fault: reviewHistoryFault({
        slug,
        gate: input.gate,
        source: 'review-admission',
        cause: 'missing',
        generation: 0,
      }),
    };
  const planFault = await planIdentityFault(worktree, stored, input.gate);
  if (planFault) return admissionFault(slug, input.gate, planFault, authority.generation);
  const observed = await observeReviewInputs(worktree);
  const authorization = authority.authorization;
  if (!authorization || authorization.consumed) return admittedOrFault(slug, stored, input.gate, observed);

  const context = REVIEW_CONTEXT_SOURCE[input.gate];
  for (const [source, expected] of Object.entries(authority.expected)) {
    if (source === context) continue;
    const current = committed((observed as Record<string, ReviewInputObservation>)[source] ?? { kind: 'unreadable' });
    if (!sameExpected(current, expected) || !sameExpected(current, authorization.restoration[source]))
      return {
        kind: 'unavailable',
        fault: reviewHistoryFault({
          slug,
          gate: input.gate,
          source,
          cause: 'changed',
          generation: authority.generation,
        }),
      };
  }
  // Active as-built duties are enforcement, not discardable context.
  const joinedFindings = await readPendingAsBuiltRemediationFindings(worktree);
  if (joinedFindings.kind !== 'ok') return admissionFault(slug, input.gate, 'unreadable', authority.generation);
  if (input.gate === 'architecture_review_as_built' && joinedFindings.findings.length > 0)
    return {
      kind: 'unavailable',
      fault: reviewHistoryFault({
        slug,
        gate: input.gate,
        source: 'findings',
        cause: 'changed',
        generation: authority.generation,
      }),
    };
  try {
    const duties = await openRouteDuties(worktree, slug);
    if (duties.length > 0)
      return {
        kind: 'unavailable',
        fault: reviewHistoryFault({
          slug,
          gate: input.gate,
          source: 'findings',
          cause: 'changed',
          generation: authority.generation,
        }),
      };
  } catch {
    return admissionFault(slug, input.gate, 'unreadable', authority.generation);
  }
  await rotateContext(worktree, input.gate, authority.generation);
  const consumed = await consumeReviewRestart(worktree, stored, FLAT, input.gate, dependencies);
  const reread = await readReviewAdmission(worktree, slug, dependencies);
  if (consumed.kind !== 'updated' || reread.kind !== 'record')
    return {
      kind: 'unavailable',
      fault: reviewHistoryFault({
        slug,
        gate: input.gate,
        source: 'review-admission',
        cause: 'changed',
        generation: authority.generation,
      }),
    };
  const restarted = gateOf(reread, input.gate)!;
  await dependencies.events?.emit({
    type: 'review_history_restarted',
    feature: slug,
    gate: input.gate,
    generation: restarted.generation,
    actor: authorization.actor,
    rationale: authorization.rationale,
    fault: authorization.fault,
  });
  return admittedOrFault(slug, reread, input.gate, await observeReviewInputs(worktree));
}

/**
 * Re-verify an admitted dispatch before its result may settle.  Evidence lost
 * during review, or a restart interleaved with it, leaves nothing to settle.
 */
export async function confirmReviewSettlement(
  worktree: string,
  gate: ReviewGate,
  admitted: Extract<ReviewDispatchAdmission, { kind: 'admitted' }>,
  dependencies: ReviewAdmissionDependencies = {},
): Promise<ReviewHistoryFault | undefined> {
  const stored = await readReviewAdmission(worktree, admitted.slug, dependencies);
  if (stored.kind !== 'record' || !gateOf(stored, gate))
    return reviewHistoryFault({
      slug: admitted.slug,
      gate,
      source: 'review-admission',
      cause: stored.kind === 'record' ? 'missing' : 'unreadable',
      generation: admitted.generation,
    });
  const planFault = await planIdentityFault(worktree, stored, gate);
  if (planFault)
    return reviewHistoryFault({
      slug: admitted.slug,
      gate,
      source: 'review-admission',
      cause: planFault,
      generation: admitted.generation,
    });
  if (gateOf(stored, gate)!.attempt.ordinal !== admitted.ordinal)
    return reviewHistoryFault({
      slug: admitted.slug,
      gate,
      source: 'review-admission',
      cause: 'changed',
      generation: admitted.generation,
    });
  const check = admittedOrFault(admitted.slug, stored, gate, await observeReviewInputs(worktree));
  return check.kind === 'unavailable' ? check.fault : undefined;
}

/** Cached reuse needs the same continuity as a dispatch, and never a pending restart. */
export async function reviewHistoryReusable(
  worktree: string,
  slug: string | undefined,
  gate: ReviewGate,
  dependencies: ReviewAdmissionDependencies = {},
): Promise<boolean> {
  const resolved = await resolveReviewFeatureSlug(worktree, slug);
  if (!resolved) return !(await isGitCheckout(worktree));
  const stored = await readReviewAdmission(worktree, resolved, dependencies);
  if (stored.kind === 'absent') return false;
  if (stored.kind !== 'record') return false;
  const authority = gateOf(stored, gate);
  if (!authority || (authority.authorization && !authority.authorization.consumed)) return false;
  if (await planIdentityFault(worktree, stored, gate)) return false;
  return verifyGate(stored, gate, await observeReviewInputs(worktree)).kind === 'admitted';
}

export type ReviewRestartAuthorizationResult =
  | {
      readonly kind: 'authorized';
      readonly generation: number;
      readonly restoration: Record<string, ExpectedReviewInput>;
    }
  | { readonly kind: 'refused'; readonly reason: string; readonly blocking: readonly string[] };

function refused(reason: string, blocking: readonly string[] = []): ReviewRestartAuthorizationResult {
  return { kind: 'refused', reason, blocking };
}

/**
 * Record one operator-attributed restart of a blocked gate.  Only a current
 * reviewer-context fault qualifies; every enforcement record must verify
 * against its independent commitment, and no active duty may depend on the
 * context being discarded.
 */
export async function authorizeReviewHistoryRestart(
  worktree: string,
  input: {
    readonly slug: string;
    readonly gate: ReviewGate;
    readonly fault: string;
    readonly actor: string;
    readonly rationale: string;
  },
  dependencies: ReviewAdmissionDependencies = {},
): Promise<ReviewRestartAuthorizationResult> {
  const stored = await readReviewAdmission(worktree, input.slug, dependencies);
  if (stored.kind === 'absent') return refused(`no review admission authority exists for '${input.slug}'`);
  if (stored.kind === 'unavailable')
    return refused('review admission authority is unreadable', [
      `review-admission (refs/conductor/${input.slug}/review-admission)`,
    ]);
  const authority = gateOf(stored, input.gate);
  if (!authority) return refused(`no ${input.gate} admission is recorded for '${input.slug}'`);
  if (authority.authorization && !authority.authorization.consumed)
    return refused(`a ${input.gate} restart is already authorized for generation ${authority.generation}`);
  const planFault = await planIdentityFault(worktree, stored, input.gate);
  if (planFault)
    return refused('review admission is bound to a different or unavailable authored plan', [
      `review-admission (refs/conductor/${input.slug}/review-admission)`,
    ]);

  const observed = await observeReviewInputs(worktree);
  const context = REVIEW_CONTEXT_SOURCE[input.gate];
  const uncertain = Object.entries(authority.expected)
    .filter(([source]) => source !== context)
    .filter(([source, expected]) => {
      const observation = (observed as Record<string, ReviewInputObservation | undefined>)[source];
      return !sameExpected(observation === undefined ? undefined : committed(observation), expected);
    })
    .map(([source]) => `${source} (${reviewHistorySourcePath(source)})`);
  if (uncertain.length > 0)
    return refused('enforcement records do not match their committed state; restore them first', uncertain);

  const verified = verifyGate(stored, input.gate, observed);
  let check: { kind: 'admitted' } | { kind: 'unavailable'; source: string; cause: ReviewHistoryCause } = verified;
  // Projection limits apply after admission digest verification.  A lap file
  // can therefore be authentic yet too large to dispatch; it is historical
  // context and is the sole over-limit input that may be rotated.
  if (check.kind === 'admitted' && input.gate === 'prd_audit') {
    const history = await readPrdAuditHistory(worktree);
    if (
      history.kind === 'present' &&
      Buffer.byteLength(history.bytes, 'utf8') > PRD_AUDIT_PROJECTION_LIMITS.historyBytes
    )
      check = { kind: 'unavailable', source: 'history', cause: 'over-limit' };
  }
  if (check.kind === 'admitted') return refused(`${input.gate} review history is available; no restart is needed`);
  const current = reviewHistoryFaultToken({
    slug: input.slug,
    scope: FLAT,
    gate: input.gate,
    generation: authority.generation,
    source: check.source,
    cause: check.cause,
  });
  if (current !== input.fault) return refused(`fault ${input.fault} is stale or does not name the current fault`);

  const ledger = await readKickbackLedgerResult(worktree);
  if (ledger.kind === 'unreadable')
    return refused('kickback ledger is unreadable', [`ledger (${KICKBACK_LEDGER_PATH})`]);
  const blocking: string[] = [];
  if (ledger.kind === 'ok') {
    if (ledger.ledger.pendingRepair)
      blocking.push(`pending repair ${ledger.ledger.pendingRepair.receiptId} (${KICKBACK_LEDGER_PATH}#pendingRepair)`);
  }
  const joinedFindings = await readPendingAsBuiltRemediationFindings(worktree);
  if (joinedFindings.kind !== 'ok') return refused('routed pending findings are unreadable', [joinedFindings.reason]);
  for (const finding of joinedFindings.findings)
    blocking.push(`pending as-built finding ${finding.finding} (${SOURCE_PATH.findings})`);
  try {
    blocking.push(...(await openRouteDuties(worktree, input.slug)));
  } catch (error) {
    return refused('routed active duties are unreadable', [error instanceof Error ? error.message : String(error)]);
  }
  if (blocking.length > 0) return refused('active duties must be resolved before a restart', blocking);

  const restoration = Object.fromEntries(Object.entries(authority.expected).filter(([source]) => source !== context));
  const written = await authorizeReviewRestart(
    worktree,
    stored,
    FLAT,
    input.gate,
    {
      actor: input.actor,
      rationale: input.rationale,
      fault: input.fault,
      generation: authority.generation,
      restoration,
    },
    dependencies,
  );
  if (written.kind !== 'updated') return refused('review admission authority changed concurrently; re-read the fault');
  return { kind: 'authorized', generation: authority.generation, restoration };
}
