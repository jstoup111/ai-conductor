import type { BuildReviewWorkOrderCase } from './build-review-work-order.js';
import {
  hasReservedOrFailedRemediationEffect,
  isBuildEligibleActionCase,
  isBuildReviewDecisionStop,
  isOpenRemediationCase,
} from './remediation-case-effects.js';
import type { RemediationCaseJudgement } from './remediation-case-artifact.js';
import type { ValidateRemediationCaseGraphResult } from './remediation-case-validator.js';
import { currentBuildReviewSourceLinks, type RemediationCaseRecord } from './remediation-case-store.js';
import type { ChildId } from './child-context.js';

/**
 * The dependency decision used by both the repeat-halt explanation and the
 * later recovery path.  Keeping this projection pure is important: a preview
 * must never make a row eligible that recovery would hold (or vice versa).
 */
export interface BuildReviewPendingAction {
  readonly caseRef: string;
  readonly requiresCases?: readonly string[] | 'unknown';
}

export interface BuildReviewPendingActionProjection {
  readonly readyCaseRefs: readonly string[];
  readonly held: readonly {
    readonly caseRef: string;
    readonly reason: 'unknown-prerequisites' | 'missing-prerequisite' | 'waiting-prerequisite';
    readonly prerequisites: readonly string[];
  }[];
}

/** Durable facts required before a halted review batch may publish a narrower retry. */
export interface BuildReviewPartialResumeAuthorization {
  readonly batchId: string;
  readonly feature: string;
  readonly child?: ChildId;
  readonly aggregateDigest: string;
  readonly treeHash: string;
  /** Absent only for direct callers that predate plan fingerprinting. */
  readonly planDigest?: string;
  readonly lapId?: string;
  /** Sources named by the original stop.  A clear alone is deliberately insufficient. */
  readonly stoppedSourceIds: readonly string[];
}

/** Why a partial resume was refused; the coordinator routes infrastructure differently. */
export type BuildReviewPartialResumeRefusal = 'infrastructure' | 'uncleared' | 'scope' | 'stale' | 'unresolved';

/**
 * Keep the recovery fence independent of the conductor/event reader.  The
 * reader supplies clearance and current authority; this function is the one
 * fail-closed decision shared by a preview and a real partial dispatch.
 */
export function authorizeBuildReviewPartialResume(input: {
  readonly batch: BuildReviewPartialResumeAuthorization;
  readonly clearance?: { readonly batchId: string; readonly feature: string; readonly child?: ChildId };
  readonly feature: string;
  readonly child?: ChildId;
  readonly aggregateDigest: string;
  readonly treeHash: string;
  readonly planDigest?: string;
  readonly lapId?: string;
  /** Proven only when the retained HEAD-to-current interval contains engine halt bookkeeping alone. */
  readonly bookkeepingEquivalent?: boolean;
  readonly resolvedSourceIds: ReadonlySet<string>;
  readonly mechanical: BuildReviewMechanicalState;
}):
  | { readonly ok: true; readonly resolvedSourceIds: ReadonlySet<string> }
  | { readonly ok: false; readonly code: BuildReviewPartialResumeRefusal; readonly reason: string } {
  if (input.mechanical !== 'healthy')
    return { ok: false, code: 'infrastructure', reason: 'review infrastructure remains authoritative' };
  if (!input.clearance) return { ok: false, code: 'uncleared', reason: 'no batch-scoped halt clearance is present' };
  if (
    input.clearance.batchId !== input.batch.batchId ||
    input.clearance.feature !== input.batch.feature ||
    input.clearance.feature !== input.feature ||
    input.clearance.child !== input.batch.child ||
    input.child !== input.batch.child
  )
    return {
      ok: false,
      code: 'scope',
      reason: 'halt clearance does not match the pending build-review batch scope',
    };
  if (input.planDigest !== input.batch.planDigest)
    return { ok: false, code: 'stale', reason: 'pending build-review batch evidence is stale' };
  if (
    (input.aggregateDigest !== input.batch.aggregateDigest ||
      input.treeHash !== input.batch.treeHash ||
      input.lapId !== input.batch.lapId) &&
    input.bookkeepingEquivalent !== true
  )
    return { ok: false, code: 'stale', reason: 'pending build-review batch evidence is stale' };
  const resolved = new Set(input.batch.stoppedSourceIds.filter((id) => input.resolvedSourceIds.has(id)));
  if (resolved.size === 0)
    return { ok: false, code: 'unresolved', reason: 'halt clearance has no fresh resolution for a stopped case' };
  return { ok: true, resolvedSourceIds: resolved };
}

/**
 * One pending-action row per proposed case.  The halt preview and the resumed
 * admission read the same rows, so a preview can never promise a repair that
 * recovery would hold.  A case is only as certain as its least certain task.
 */
export function buildReviewPendingActionsFromCases(
  cases: readonly {
    readonly caseRef: string;
    readonly disposition: string;
    readonly existingCaseId?: string;
    readonly effect: {
      readonly kind: string;
      readonly tasks?: readonly { readonly requiresCases?: readonly string[] | 'unknown' }[];
    };
  }[],
): BuildReviewPendingAction[] {
  return cases.flatMap((caseRow): BuildReviewPendingAction[] => {
    if (caseRow.existingCaseId !== undefined || caseRow.disposition !== 'act' || caseRow.effect.kind !== 'action')
      return [];
    const tasks = caseRow.effect.tasks ?? [];
    if (tasks.some((task) => task.requiresCases === undefined || task.requiresCases === 'unknown'))
      return [{ caseRef: caseRow.caseRef, requiresCases: 'unknown' as const }];
    return [
      {
        caseRef: caseRow.caseRef,
        requiresCases: [...new Set(tasks.flatMap((task) => task.requiresCases as readonly string[]))],
      },
    ];
  });
}

/**
 * The operator-facing name of a halted batch.  halt-clear-cli recognizes this
 * exact rendering only when it matches the durable pending batch.
 */
export function formatBuildReviewBatchMarker(batchId: string, child?: ChildId): string {
  return `build-review batch ${batchId}${child === undefined ? '' : ` child ${child}`}`;
}

/**
 * Whether a HALT body is the engine-rendered build_review stop for exactly this
 * batch.  The batch identity itself always comes from the durable store; this
 * only confirms that the live HALT is that batch's halt and not an unrelated
 * or older one, so a clear of any other halt keeps the ordinary event shape.
 */
export function haltNamesBuildReviewBatch(haltBody: string, batchId: string, child?: ChildId): boolean {
  if (!haltBody.startsWith('build_review adjudication halted: ')) return false;
  const marker = formatBuildReviewBatchMarker(batchId, child).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[\\s;])${marker}(?=;|\\r?\\n|$)`, 'm').test(haltBody);
}

/** Select only the graph rows the authorized recovery may send back to BUILD. */
export function selectAuthorizedBuildReviewActions(input: {
  readonly actions: readonly BuildReviewPendingAction[];
  readonly knownCaseRefs: ReadonlySet<string>;
  readonly resolvedCaseRefs: ReadonlySet<string>;
  readonly authorization: ReturnType<typeof authorizeBuildReviewPartialResume>;
}): BuildReviewPendingActionProjection {
  if (!input.authorization.ok) return { readyCaseRefs: [], held: [] };
  return projectBuildReviewPendingActions(input);
}

/**
 * Project action eligibility from validated case references.  A legacy row
 * without independence evidence is intentionally held during partial resume;
 * it may still follow the ordinary full-lap path.  `resolvedCaseRefs` contains
 * only fresh, batch-scoped operator resolutions, never a guessed acceptance.
 */
export function projectBuildReviewPendingActions(input: {
  readonly actions: readonly BuildReviewPendingAction[];
  /** Every validated graph case, including a repeat blocker with no action. */
  readonly knownCaseRefs?: ReadonlySet<string>;
  readonly resolvedCaseRefs: ReadonlySet<string>;
}): BuildReviewPendingActionProjection {
  const actionRefs = input.knownCaseRefs ?? new Set(input.actions.map((action) => action.caseRef));
  const readyCaseRefs: string[] = [];
  const held: Array<{
    caseRef: string;
    reason: 'unknown-prerequisites' | 'missing-prerequisite' | 'waiting-prerequisite';
    prerequisites: readonly string[];
  }> = [];
  // Unknown independence is contagious for a partial resume.  A dependent
  // action cannot become ready merely because the preview is simulating the
  // unknown row's resolution: that would turn absent evidence into authority.
  const uncertain = new Set(
    input.actions
      .filter((action) => action.requiresCases === undefined || action.requiresCases === 'unknown')
      .map((action) => action.caseRef),
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const action of input.actions) {
      if (!Array.isArray(action.requiresCases) || uncertain.has(action.caseRef)) continue;
      if (action.requiresCases.some((caseRef) => uncertain.has(caseRef))) {
        uncertain.add(action.caseRef);
        changed = true;
      }
    }
  }
  for (const action of input.actions) {
    const requirements = action.requiresCases;
    if (requirements === undefined || requirements === 'unknown') {
      held.push({ caseRef: action.caseRef, reason: 'unknown-prerequisites', prerequisites: [] });
      continue;
    }
    const uncertainPrerequisites = requirements.filter((caseRef) => uncertain.has(caseRef));
    if (uncertainPrerequisites.length > 0) {
      held.push({ caseRef: action.caseRef, reason: 'unknown-prerequisites', prerequisites: uncertainPrerequisites });
      continue;
    }
    const missing = requirements.filter((caseRef) => !actionRefs.has(caseRef) && !input.resolvedCaseRefs.has(caseRef));
    if (missing.length > 0) {
      held.push({ caseRef: action.caseRef, reason: 'missing-prerequisite', prerequisites: missing });
      continue;
    }
    const waiting = requirements.filter((caseRef) => !input.resolvedCaseRefs.has(caseRef));
    if (waiting.length > 0) {
      held.push({ caseRef: action.caseRef, reason: 'waiting-prerequisite', prerequisites: waiting });
      continue;
    }
    readyCaseRefs.push(action.caseRef);
  }
  return { readyCaseRefs, held };
}

/** A stable, effect-free preview for the halt and the later authorized resume. */
export function formatBuildReviewPendingActionPreview(projection: BuildReviewPendingActionProjection): string {
  const detail = formatBuildReviewPendingActionProjection(projection);
  return detail === 'no repair remains; BUILD will not start' ? detail : `resolution preview — ${detail}`;
}

function formatBuildReviewPendingActionProjection(projection: BuildReviewPendingActionProjection): string {
  if (projection.readyCaseRefs.length === 0 && projection.held.length === 0)
    return 'no repair remains; BUILD will not start';
  const ready = projection.readyCaseRefs.length === 0 ? 'none' : projection.readyCaseRefs.join(', ');
  const held =
    projection.held.length === 0
      ? 'none'
      : projection.held
          .map(
            (row) =>
              `${row.caseRef} (${row.reason}${row.prerequisites.length === 0 ? '' : `: ${row.prerequisites.join(', ')}`})`,
          )
          .join(', ');
  return `ready for BUILD: ${ready}; held: ${held}`;
}

/**
 * Preview the distinct consequences of resolving each currently blocking case.
 * This is an effect-free view over the same projection used by recovery.
 */
export function formatBuildReviewResolutionForecasts(input: {
  readonly actions: readonly BuildReviewPendingAction[];
  readonly knownCaseRefs: ReadonlySet<string>;
}): string {
  const blockers = [
    ...new Set(input.actions.flatMap((action) => (Array.isArray(action.requiresCases) ? action.requiresCases : []))),
  ].sort((left, right) => left.localeCompare(right));
  if (blockers.length === 0) {
    return formatBuildReviewPendingActionPreview(
      projectBuildReviewPendingActions({
        actions: input.actions,
        knownCaseRefs: input.knownCaseRefs,
        resolvedCaseRefs: new Set(),
      }),
    );
  }
  return `resolution previews — ${blockers
    .map(
      (caseRef) =>
        `resolving ${caseRef}: ${formatBuildReviewPendingActionProjection(
          projectBuildReviewPendingActions({
            actions: input.actions,
            knownCaseRefs: input.knownCaseRefs,
            resolvedCaseRefs: new Set([caseRef]),
          }),
        )}`,
    )
    .join('; ')}`;
}

/** The only routes a post-join review is allowed to publish. */
export type BuildReviewAdjudicationRoute = 'pass' | 'build' | 'mechanical-retry' | 'halt';

export interface BuildReviewAdjudicationTransition {
  readonly route: BuildReviewAdjudicationRoute;
  /** A mixed lap retains its infrastructure blocker after BUILD is selected. */
  readonly remainingMechanical: boolean;
  readonly reason: string;
}

/**
 * The raw join has already classified infrastructure independently.  The
 * semantic reducer never clears it and never infers operator coverage.
 */
export type BuildReviewMechanicalState = 'healthy' | 'retry' | 'halt';

/** Render the exact operator recovery command for an open action case. */
// ai-conductor:session-command-context=operator-only
export function formatBuildReviewResolveCaseCommand(input: {
  readonly feature: string;
  readonly child: number | undefined;
  readonly caseId: string;
}): string {
  return `ai-conductor build-review resolve-case --feature ${input.feature}${input.child === undefined ? '' : ` --child ${input.child}`} --case ${input.caseId} --rationale "<why>"`;
}
// /ai-conductor:session-command-context

/**
 * The application boundary receives no actionable cases until the whole v2
 * judgement is mechanically valid and free of its declared decision stops.
 * It deliberately consumes the adjudicator's verdict without interpreting
 * finding prose or attempting a second semantic compatibility judgement.
 */
export function authorizeBuildReviewRemediationActionEffects(input: {
  readonly judgement: RemediationCaseJudgement;
  readonly validation: ValidateRemediationCaseGraphResult;
}): readonly string[] {
  if (!input.validation.ok) return [];
  if (
    input.judgement.mode === 'case-v2' &&
    (input.judgement.consistency.verdict === 'blocked' ||
      input.judgement.cases.some((caseRow) => caseRow.disposition === 'escalate'))
  ) {
    return [];
  }
  return input.validation.graph.cases
    .filter(({ case: caseRow }) => caseRow.disposition === 'act')
    .map(({ case: caseRow }) => caseRow.caseRef);
}

function hasUnfinishedEffect(record: RemediationCaseRecord): boolean {
  return (
    (isOpenRemediationCase(record) && record.effect.kind !== 'none' && record.effect.status !== 'applied') ||
    (record.disposition === 'refute' && hasReservedOrFailedRemediationEffect(record))
  );
}

function currentSourceCoverageIsConsistent(
  currentSourceIds: readonly string[],
  cases: readonly RemediationCaseRecord[],
): boolean {
  const current = new Set(currentSourceIds);
  if (current.size !== currentSourceIds.length) return false;
  const sourceLinks = currentBuildReviewSourceLinks(cases);
  const outcomes = new Map<string, string>();
  for (const sourceId of current) {
    const source = sourceLinks.get(sourceId);
    if (source !== undefined) outcomes.set(sourceId, source.link.outcome);
  }
  return currentSourceIds.every((sourceId) => outcomes.has(sourceId));
}

/**
 * Derive an effective route from finalized durable case state.  This is kept
 * pure so the conductor cannot accidentally turn a partial effect into PASS.
 */
export function reduceBuildReviewAdjudication(input: {
  /** Exact current source identity is required to prove no stale case routes BUILD. */
  readonly currentSourceIds: readonly string[];
  /** Scope is required so a durable action obligation gives the operator its exact command. */
  readonly feature: string;
  readonly child: ChildId | undefined;
  readonly cases: readonly RemediationCaseRecord[];
  readonly mechanical: BuildReviewMechanicalState;
}): BuildReviewAdjudicationTransition {
  if (!currentSourceCoverageIsConsistent(input.currentSourceIds, input.cases)) {
    return {
      route: 'halt',
      remainingMechanical: input.mechanical !== 'healthy',
      reason: 'current remediation source coverage is incomplete or contradictory',
    };
  }
  // A failed action can be resolved by an operator only while its source is
  // still live. Name that case and its exact scoped command before the generic
  // unfinished-effect branch so the coordinator does not discard the
  // actionable identity that clean-PASS settlement retains.
  // ai-conductor:session-command-context=operator-only
  const failedActionWithCurrentSource = input.cases.find(
    (record) =>
      record.disposition === 'act' &&
      record.resolution === 'open' &&
      record.effect.kind === 'action' &&
      record.effect.status === 'failed' &&
      record.sources.some((source) => input.currentSourceIds.includes(source.sourceId)),
  );
  if (failedActionWithCurrentSource) {
    return {
      route: 'halt',
      remainingMechanical: input.mechanical !== 'healthy',
      reason: `open action case ${failedActionWithCurrentSource.id} has a failed effect while a current remediation source remains unaccepted; resolve with ${formatBuildReviewResolveCaseCommand({ feature: input.feature, child: input.child, caseId: failedActionWithCurrentSource.id })}`,
    };
  }
  const unfinished = input.cases.filter(hasUnfinishedEffect);
  if (unfinished.length > 0) {
    // An open case (e.g. a deferral whose intake was never filed) has no
    // engine path to `applied`; name the command that resolves it.
    const open = unfinished.find(isOpenRemediationCase);
    return {
      route: 'halt',
      remainingMechanical: input.mechanical !== 'healthy',
      reason:
        open === undefined
          ? 'remediation effect is not finalized'
          : `remediation effect is not finalized for case ${open.id}; resolve with ${formatBuildReviewResolveCaseCommand({ feature: input.feature, child: input.child, caseId: open.id })}`,
    };
  }
  // /ai-conductor:session-command-context
  const currentDecisionOwners = [
    ...new Set(
      input.cases
        .filter(isBuildReviewDecisionStop)
        .filter((record) => record.sources.some((source) => input.currentSourceIds.includes(source.sourceId)))
        .map((record) => record.escalation?.owner)
        .filter((owner): owner is 'product' | 'plan' | 'architecture' => owner !== undefined),
    ),
  ];
  const consistencyStop = input.cases
    .filter(isBuildReviewDecisionStop)
    .find(
      (record) =>
        record.consistencyStop !== undefined &&
        record.sources.some((source) => input.currentSourceIds.includes(source.sourceId)),
    );
  if (consistencyStop?.consistencyStop) {
    return {
      route: 'halt',
      remainingMechanical: input.mechanical !== 'healthy',
      reason: `build-review adjudication consistency is blocked for ${consistencyStop.consistencyStop.sourceIds.join(', ')}: ${consistencyStop.consistencyStop.rationale}`,
    };
  }
  if (currentDecisionOwners.length > 0) {
    return {
      route: 'halt',
      remainingMechanical: input.mechanical !== 'healthy',
      reason: `${currentDecisionOwners.join(', ')} decision is required for current remediation sources`,
    };
  }
  if (
    input.cases.some(
      (record) =>
        isBuildEligibleActionCase(record) &&
        record.sources.some((source) => input.currentSourceIds.includes(source.sourceId)),
    )
  ) {
    return {
      route: 'build',
      remainingMechanical: input.mechanical !== 'healthy',
      reason:
        input.mechanical === 'healthy'
          ? 'applied action effect'
          : 'applied action effect with retained coverage blocker',
    };
  }
  // An open applied action that covers no current source is not benign
  // history: attempted history is resolved by reconciliation before it gets
  // here, so what remains is a published work order BUILD never attempted
  // (typically a lap that halted after applying it). PASS would stamp the gate
  // done around durable unfinished work, and halting held it forever, so the
  // published work goes to BUILD.
  if (input.cases.some(isBuildEligibleActionCase)) {
    return {
      route: 'build',
      remainingMechanical: input.mechanical !== 'healthy',
      reason: 'applied action effect awaits its BUILD attempt',
    };
  }
  if (input.mechanical === 'halt') {
    return { route: 'halt', remainingMechanical: true, reason: 'uncovered build-review coverage failure' };
  }
  if (input.mechanical === 'retry') {
    return { route: 'mechanical-retry', remainingMechanical: true, reason: 'build-review coverage retry is pending' };
  }
  return {
    route: 'pass',
    remainingMechanical: false,
    reason: 'all current findings have finalized non-action outcomes',
  };
}

/** Deterministic work-order ordering shared by action execution and rendering. */
export function orderBuildReviewActionCases(cases: readonly BuildReviewWorkOrderCase[]): BuildReviewWorkOrderCase[] {
  const priority = { critical: 0, high: 1, medium: 2, low: 3 } as const;
  return [...cases].sort(
    (left, right) => priority[left.priority] - priority[right.priority] || left.caseId.localeCompare(right.caseId),
  );
}

/** Render source-to-case state without mutating the raw aggregate artifact. */
export function renderBuildReviewAdjudicationTrace(cases: readonly RemediationCaseRecord[]): string {
  return cases
    .map((record) => {
      const sources = record.sources.map((source) => source.sourceId).join(', ');
      const effect =
        record.effect.kind === 'none' ? 'none' : `${record.effect.kind}:${record.effect.status}:${record.effect.id}`;
      return `${record.id} [${record.disposition}/${record.resolution}] sources: ${sources}; effect: ${effect}`;
    })
    .join('\n');
}
