import { createHash } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';

import type { StackedPrsConfig } from '../../types/config.js';
import type { ChildId } from '../child-context.js';
import {
  readKickbackLedger,
  isUnreadableKickbackLedger,
  MAX_KICKBACKS_PER_GATE,
  updateKickbackLedger,
  withKickbackLedgerLease,
  writeKickbackLedgerUnlocked,
  issueVerifiedRepairGrant,
  grantMatchesVerifiedRepairSettlement,
  type KickbackLedger,
  type PendingRepairSettlementBudget,
  type PlanGrowthEventSink,
} from '../kickback-ledger.js';
import { makeGitRunner, type GitRunner } from '../rebase.js';
import { checkpointsAreContinuous } from '../verified-repair-cost.js';
import { readRouteRecord, writeRouteRecord } from './route-record-store.js';
import { routeRecordRefFor } from './routing-refs.js';
import {
  assertNever,
  currentHostOf,
  emptyUnsettledReceipt,
  parseRoundId,
  routingEligible,
  WHOLE_FEATURE_BUDGET_GATES,
  type ReceiptLapCharges,
  type RoundId,
  type RoundReceipt,
  type RouteRecord,
  type SettledRoundReceipt,
  type TasklessReceiptGate,
  type UnsettledRoundReceipt,
} from './route-types.js';

/** The caller-established routing context required before receipt refs are read. */
export interface ReceiptRoutingScope {
  readonly cursor: { readonly kind: string };
  readonly config: { readonly stacked_prs?: StackedPrsConfig } | undefined;
}

/** Durable context for a routed receipt that cannot fit the current allowance. */
export interface RefusedRoundDetail {
  readonly roundId: string;
  readonly findingIds: readonly string[];
  readonly remTaskIds: readonly string[];
  readonly existingTaskIds: readonly string[];
  readonly pendingAsBuiltFindings: readonly NonNullable<RouteRecord['pendingAsBuiltFindings']>[number][];
  readonly charges: Readonly<Record<string, { readonly laps: number; readonly growth: number }>>;
  readonly settledAdded: number;
  readonly growthCap: number;
  readonly growthCapSource: 'config-derived' | 'raised';
  readonly growthAuthored: number;
  readonly growthAuthoredSource: 'plan' | 'ledger' | 'unresolved';
  readonly settledGrowthByGate: Readonly<Record<string, number>>;
  readonly capEvidence: { readonly consumed: number; readonly limit: number };
}

type RouteReceiptRecord =
  | { readonly kind: 'ok'; readonly roundId: RoundId; readonly record: RouteRecord }
  | { readonly kind: 'malformed'; readonly ref: string }
  | { readonly kind: 'unreadable'; readonly ref?: string };

/**
 * Read every route receipt through the store after the single routing fence.
 * A route namespace is durable state: a listing, id, or record-read failure is
 * an explicit result for its consumer to settle or halt, never an exception.
 */
async function enumerateRouteReceiptRecords(input: {
  readonly projectRoot: string;
  readonly slug: string;
  readonly routing: ReceiptRoutingScope;
  readonly git: GitRunner;
}): Promise<readonly RouteReceiptRecord[]> {
  if (!routingEligible(input.routing.cursor, input.routing.config)) return [];
  const prefix = `refs/conductor/${input.slug}/routes/`;
  let listed: Awaited<ReturnType<GitRunner>>;
  try {
    listed = await input.git(['for-each-ref', '--format=%(refname)', prefix]);
  } catch {
    return [{ kind: 'unreadable' }];
  }
  if (listed.exitCode !== 0) return [{ kind: 'unreadable' }];

  const records: RouteReceiptRecord[] = [];
  for (const ref of listed.stdout.split('\n').filter(Boolean)) {
    const roundId = parseRoundId(ref.split('/').at(-1) ?? '');
    if (!roundId) {
      records.push({ kind: 'malformed', ref });
      continue;
    }
    try {
      const stored = await readRouteRecord(input.projectRoot, input.slug, roundId, { git: input.git });
      if (stored.kind !== 'record') {
        records.push({ kind: 'unreadable', ref });
      } else if (stored.record.roundId !== roundId) {
        records.push({ kind: 'malformed', ref });
      } else {
        records.push({ kind: 'ok', roundId, record: stored.record });
      }
    } catch {
      records.push({ kind: 'unreadable', ref });
    }
  }
  // Git ref enumeration is lexical (r10 precedes r2).  Settlement projection
  // is chronological state, so recovery must replay numeric round order.
  return records.sort((left, right) => {
    const leftNumber = left.kind === 'ok' ? Number(left.roundId.slice(1)) : Number.POSITIVE_INFINITY;
    const rightNumber = right.kind === 'ok' ? Number(right.roundId.slice(1)) : Number.POSITIVE_INFINITY;
    return leftNumber - rightNumber;
  });
}

export interface RoutedRepairCreditInput {
  readonly projectRoot: string;
  readonly child: ChildId;
  readonly roundId: RoundId;
}

type GrantRoutedRepairCreditResult =
  | { readonly kind: 'granted' }
  | { readonly kind: 'already-granted' }
  | { readonly kind: 'refused'; readonly detail: string };

/** Persist the single cumulative-bound allowance attached to a routed repair. */
export async function grantRoutedRepairCredit(
  input: RoutedRepairCreditInput,
): Promise<{ readonly kind: 'granted' | 'already-granted' | 'refused'; readonly detail?: string }> {
  return updateKickbackLedger<GrantRoutedRepairCreditResult>(
    input.projectRoot,
    (ledger) => {
      const existing = ledger.routedRepairCredit;
      if (existing?.roundId === input.roundId) {
        // Resume observes a prior spend; it must not turn a converged round
        // into a new admission refusal or mint another allowance.
        return { result: { kind: 'already-granted' } };
      }
      // Credits are scoped by round.  An unspent prior round must never deny a
      // later admitted repair its own allowance.
      return {
        ledger: { ...ledger, routedRepairCredit: { roundId: input.roundId } },
        result: { kind: 'granted' },
      };
    },
    undefined,
    input.child,
  );
}

/** Spend the routed repair's single extra cumulative build-review lap. */
export async function consumeRoutedRepairCredit(input: RoutedRepairCreditInput): Promise<boolean> {
  return updateKickbackLedger(
    input.projectRoot,
    (ledger) => {
      const credit = ledger.routedRepairCredit;
      if (credit?.roundId !== input.roundId || credit.consumed === true) return { result: false };
      return {
        ledger: { ...ledger, routedRepairCredit: { ...credit, consumed: true } },
        result: true,
      };
    },
    undefined,
    input.child,
  );
}

/** Result of charging a routed round at the final BUILD dispatch boundary. */
export type RoundSettlementResult =
  | { readonly kind: 'settled'; readonly settlementId: string }
  /** Revalidation and operator rounds acknowledge without a receipt settlement. */
  | { readonly kind: 'acknowledged'; readonly settlementId?: string }
  | { readonly kind: 'refused'; readonly reason: 'not-current-host' }
  | {
      readonly kind: 'exhausted';
      readonly gate: string;
      readonly allowance: 'laps' | 'growth';
      readonly round: RefusedRoundDetail;
    }
  | { readonly kind: 'halted'; readonly reason: string };

export interface SettleRoundAtDispatchInput {
  readonly projectRoot: string;
  readonly slug: string;
  readonly roundId: RoundId;
  readonly dispatchingChild: ChildId;
  /** The already-resolved feature allowances. */
  readonly budgets: readonly PendingRepairSettlementBudget[];
  readonly routing: ReceiptRoutingScope;
  /** Re-evaluate extension eligibility from the route record read under the feature lease. */
  readonly revalidateVerifiedRepairGrant?: (input: {
    readonly ledger: KickbackLedger;
    readonly record: RouteRecord;
    readonly settlementId: string;
  }) => Promise<import('../kickback-ledger.js').VerifiedRepairGrant | undefined>;
  /** Emit only after the receipt CAS and feature-ledger projection commit. */
  readonly events?: PlanGrowthEventSink;
  readonly git?: GitRunner;
}

/**
 * The durable identity for both a routed admission baseline and its receipt
 * settlement.  Keeping this public avoids a bare round id being bound at
 * admission while the receipt later spends its content-addressed identity.
 */
export function receiptSettlementId(roundId: RoundId, receipt: RouteRecord['receipt']): string {
  const stable = JSON.stringify({
    laps: receipt.laps ?? {},
    growth: receipt.growth ?? 0,
    taskless: receipt.taskless ?? {},
    echo: receipt.echo ?? {},
  });
  return `${roundId}-${createHash('sha256').update(stable).digest('hex').slice(0, 16)}`;
}

function defaultGateEntry() {
  return {
    count: 0,
    cumulative: 0,
    treeHash: null,
    lastReason: '',
    priorVerdict: true,
    resolvedBefore: 0,
    adjustmentsKnown: true,
  };
}

function receiptCharges(record: RouteRecord): { laps: ReceiptLapCharges; growth: number } {
  // A route records its originating charges at admission. An empty receipt is
  // an existing-task/no-allocation round, never an implicit prd_audit charge.
  const laps = record.receipt.laps;
  const allocated = Object.values(record.allocation).reduce(
    (count, allocation) => count + allocation.remTaskIds.length,
    0,
  );
  // The record parser normalizes an empty receipt to `growth: 0`; that is a
  // legacy placeholder, not an authorization to make frozen rem blocks free.
  // A genuine existing-task repair has no allocation, so it still charges 0.
  const growth = allocated > 0 && record.receipt.growth === 0 ? allocated : record.receipt.growth;
  return { laps, growth };
}

function withTasklessCharge(receipt: RoundReceipt, gate: TasklessReceiptGate): RoundReceipt {
  const taskless = { ...receipt.taskless, [gate]: 1 };
  if (receipt.settlementId === undefined) {
    const unsettled: UnsettledRoundReceipt = { ...emptyUnsettledReceipt(), ...receipt, taskless };
    return unsettled;
  }
  const settled: SettledRoundReceipt = { ...receipt, taskless };
  return settled;
}

/** Apply the durable accounting carried by one already-settled round receipt. */
/**
 * Project a routed settlement into the feature ledger.  Keep the
 * idempotency guard here (rather than solely in reconciliation): recovery
 * may rebuild and then replay the same receipt after an interruption.
 */
export function applySettledReceiptToLedger(
  ledger: KickbackLedger,
  record: RouteRecord,
): { readonly ledger: KickbackLedger; readonly changed: boolean } {
  if (record.receipt.settlementId === undefined) return { ledger, changed: false };
  let settledLedger = ledger;
  let changed = false;
  const settlementId = record.receipt.settlementId;
  if (settledLedger.settlementReceipts?.[settlementId] !== undefined) return { ledger: settledLedger, changed };
  const durableGrant = record.receipt.verifiedRepairGrant;
  if (durableGrant !== undefined) {
    const issued = issueVerifiedRepairGrant(settledLedger, durableGrant);
    if (issued.kind === 'refused')
      throw new Error(`settled route receipt ${record.receipt.settlementId} conflicts with the verified repair grant`);
    settledLedger = issued.ledger;
    changed ||= issued.kind === 'granted';
    if (issued.kind === 'granted') {
      settledLedger = {
        ...settledLedger,
        verifiedRepairOutcome: {
          version: 1,
          featureId: durableGrant.featureId,
          repairId: durableGrant.repairId,
          status: 'unverified',
          outstandingReferences: durableGrant.outstandingReferences,
        },
      };
    }
  }
  if (record.sealedAuthored === undefined) {
    throw new Error(`routing round ${record.roundId} has no sealed authored denominator`);
  }
  // Every ordinary settlement advances the retained checkpoint.  A grant is
  // tied to the already-retained admitting baseline, so it must not replace
  // that baseline with the receipt that merely carries the grant forward.
  if (durableGrant === undefined && record.baseline !== undefined) {
    settledLedger = { ...settledLedger, previousRepair: record.baseline };
    changed = true;
  }
  const charges = receiptCharges(record);
  const gates = { ...settledLedger.gates };
  for (const gate of WHOLE_FEATURE_BUDGET_GATES) {
    const laps = charges.laps[gate];
    if (laps === undefined) continue;
    const entry = gates[gate] ?? defaultGateEntry();
    gates[gate] = { ...entry, laps: (entry.laps ?? 0) + laps };
  }
  const prior = settledLedger.growth ?? { authored: record.sealedAuthored, added: 0, byGate: {} };
  // A joined round charges its single growth value once. The owner is the first
  // charged gate in budget-gate order (prd_audit before as-built), never the
  // receipt's key order, so the ledger attribution is deterministic.
  const owner = WHOLE_FEATURE_BUDGET_GATES.find((gate) => charges.laps[gate] !== undefined) ?? 'prd_audit';
  const growth = {
    authored: prior.authored,
    added: prior.added + charges.growth,
    byGate: { ...prior.byGate, [owner]: (prior.byGate[owner] ?? 0) + charges.growth },
  };
  return {
    changed: true,
    ledger: {
      ...settledLedger,
      gates,
      growth,
      settlementReceipts: {
        ...(settledLedger.settlementReceipts ?? {}),
        [settlementId]: { gates: Object.keys(charges.laps) },
      },
    },
  };
}

function nextLedgerForReceipt(
  ledger: KickbackLedger,
  record: RouteRecord,
  budgets: readonly PendingRepairSettlementBudget[],
  grantBindingBaseline: RouteRecord['baseline'],
  candidateGrant?: import('../kickback-ledger.js').VerifiedRepairGrant,
): {
  readonly ledger: KickbackLedger;
  readonly exhausted?: { gate: string; allowance: 'laps' | 'growth'; round: RefusedRoundDetail };
  /** The grant that must travel with the receipt if its ref CAS wins. */
  readonly durableGrant?: import('../kickback-ledger.js').VerifiedRepairGrant;
} {
  const charges = receiptCharges(record);
  // The callback is an adapter boundary, even though it is called while this
  // lease is held.  Bind its candidate here, at the receipt transition that
  // can actually consume the exception, so no caller can accidentally carry
  // a pre-lease authorization past a changed routed record.
  const settlementId = record.receipt.settlementId;
  const verifiedRepairGrant =
    candidateGrant !== undefined &&
    settlementId !== undefined &&
    grantMatchesVerifiedRepairSettlement({
      ledger,
      receiptId: settlementId,
      charges: Object.fromEntries(
        Object.entries(record.receipt.laps ?? {}).map(([gate, laps]) => [gate, { laps, growth: 0 }]),
      ),
      taskIds: [
        ...record.items.flatMap((item) => (item.existingTask ? item.taskIds : [])),
        ...Object.values(record.allocation).flatMap((allocation) => allocation.remTaskIds),
      ].sort(),
      verifiedRepair: record.verifiedRepair,
      // Cost-history continuity governs whether the incoming baseline may be
      // persisted. It must not erase the lease-read admission identity used
      // to bind a no-threshold verified-repair grant at this settlement.
      baseline: grantBindingBaseline,
      grant: candidateGrant,
    })
      ? candidateGrant
      : undefined;
  const budgetByGate = new Map(budgets.map((budget) => [budget.gate, budget]));
  const exceededGates = WHOLE_FEATURE_BUDGET_GATES.filter((gate) => {
    const charge = charges.laps[gate] ?? 0;
    const cap = ledger.gates[gate]?.effectiveLapCap ?? budgetByGate.get(gate)?.lapCap;
    return cap !== undefined && (ledger.gates[gate]?.laps ?? 0) + charge > cap;
  });
  const growthCap = ledger.effectiveGrowthCap ?? budgets[0]?.growthCap ?? 0;
  const owner = WHOLE_FEATURE_BUDGET_GATES.find((gate) => charges.laps[gate] !== undefined) ?? 'prd_audit';
  const round = {
    roundId: record.roundId,
    findingIds: record.items.map((item) => item.findingId),
    remTaskIds: Object.entries(record.allocation)
      .sort(([left], [right]) => Number(left) - Number(right))
      .flatMap(([, allocation]) => allocation.remTaskIds),
    existingTaskIds: record.items.flatMap((item) => (item.existingTask ? item.taskIds : [])),
    pendingAsBuiltFindings: record.pendingAsBuiltFindings ?? [],
    charges: Object.fromEntries(
      WHOLE_FEATURE_BUDGET_GATES.flatMap((gate) => {
        const laps = charges.laps[gate];
        return laps === undefined ? [] : [[gate, { laps, growth: gate === owner ? charges.growth : 0 }]];
      }),
    ),
    settledAdded: ledger.growth?.added ?? 0,
    growthCap,
    growthCapSource: ledger.effectiveGrowthCap === undefined ? ('config-derived' as const) : ('raised' as const),
    growthAuthored: ledger.growth?.authored ?? record.sealedAuthored ?? 0,
    growthAuthoredSource: budgets[0]?.authoredSource ?? 'unresolved',
    settledGrowthByGate: ledger.growth?.byGate ?? {},
  };
  const exhausted = (gate: string, allowance: 'laps' | 'growth', consumed: number, limit: number) => ({
    ledger,
    exhausted: { gate, allowance, round: { ...round, capEvidence: { consumed, limit } } },
  });
  let settledLedger = ledger;
  let granted: import('../kickback-ledger.js').VerifiedRepairGrant | undefined;
  let durableGrant: import('../kickback-ledger.js').VerifiedRepairGrant | undefined;
  if (exceededGates.length > 0) {
    const grant =
      verifiedRepairGrant === undefined || record.receipt.settlementId === undefined
        ? undefined
        : {
            ...verifiedRepairGrant,
            settlementId: record.receipt.settlementId,
            gates: Object.keys(charges.laps) as Array<'prd_audit' | 'architecture_review_as_built'>,
          };
    if (
      grant === undefined ||
      exceededGates.some(
        (gate) =>
          charges.laps[gate] !== 1 ||
          (ledger.gates[gate]?.laps ?? 0) !== (ledger.gates[gate]?.effectiveLapCap ?? budgetByGate.get(gate)?.lapCap),
      )
    ) {
      const gate = exceededGates[0]!;
      return exhausted(gate, 'laps', ledger.gates[gate]?.laps ?? 0, budgetByGate.get(gate)?.lapCap ?? 0);
    }
    const issued = issueVerifiedRepairGrant(ledger, grant);
    if (issued.kind === 'refused') {
      const gate = exceededGates[0]!;
      return exhausted(gate, 'laps', ledger.gates[gate]?.laps ?? 0, budgetByGate.get(gate)?.lapCap ?? 0);
    }
    settledLedger = issued.ledger;
    durableGrant = grant;
    if (issued.kind === 'granted') granted = grant;
  }
  // Commit and recovery must project the same grant-bearing receipt.  In
  // particular, the grant keeps ownership of the admitting baseline instead
  // of briefly advancing it and making later comparisons unmatchable.
  const grantBearingRecord =
    durableGrant === undefined
      ? record
      : { ...record, receipt: { ...record.receipt, verifiedRepairGrant: durableGrant } };
  const projection = applySettledReceiptToLedger(settledLedger, grantBearingRecord);
  const next =
    granted === undefined
      ? projection.ledger
      : {
          ...projection.ledger,
          verifiedRepairOutcome: {
            version: 1 as const,
            featureId: granted.featureId,
            repairId: granted.repairId,
            status: 'unverified' as const,
            outstandingReferences: granted.outstandingReferences,
          },
        };
  for (const gate of WHOLE_FEATURE_BUDGET_GATES) {
    const laps = charges.laps[gate];
    if (laps === undefined) continue;
    const budget = budgetByGate.get(gate);
    if (!budget) return exhausted(gate, 'laps', ledger.gates[gate]?.laps ?? 0, 0);
    const entry = next.gates[gate] ?? defaultGateEntry();
    const lapCap = entry.effectiveLapCap ?? budget.lapCap;
    if ((entry.laps ?? 0) > lapCap + (exceededGates.includes(gate) ? 1 : 0))
      return exhausted(gate, 'laps', ledger.gates[gate]?.laps ?? 0, lapCap);
  }
  if ((next.growth?.added ?? 0) > growthCap) {
    return exhausted(owner, 'growth', round.settledAdded, growthCap);
  }
  return { ledger: next, ...(durableGrant === undefined ? {} : { durableGrant }) };
}

/**
 * Replays a settled record whose process crashed after the route-ref CAS and
 * before writing the feature ledger.  The settlement id is the idempotency
 * boundary; replaying it twice therefore leaves the ledger byte-stable.
 */
export async function reconcileReceiptLedgerUnlocked(
  projectRoot: string,
  slug: string,
  routing: ReceiptRoutingScope,
  git: GitRunner = makeGitRunner(projectRoot),
): Promise<{ readonly kind: 'reconciled' } | { readonly kind: 'malformed' | 'unreadable'; readonly ref?: string }> {
  const records = await enumerateRouteReceiptRecords({ projectRoot, slug, routing, git });
  let ledger = await readKickbackLedger(projectRoot);
  if (isUnreadableKickbackLedger(ledger)) return { kind: 'unreadable' };
  let changed = false;
  for (const item of records) {
    if (item.kind !== 'ok') return { kind: item.kind, ref: item.ref };
    // Reconciliation deliberately uses the receipt's durable numbers rather
    // than current caps: the admission was already settled by the ref CAS.
    const projection = applySettledReceiptToLedger(ledger, item.record);
    ledger = projection.ledger;
    changed ||= projection.changed;
  }
  if (changed) await writeKickbackLedgerUnlocked(projectRoot, ledger);
  return { kind: 'reconciled' };
}

export async function reconcileReceiptLedger(
  projectRoot: string,
  slug: string,
  routing: ReceiptRoutingScope,
  git?: GitRunner,
): Promise<void> {
  const result = await withKickbackLedgerLease(projectRoot, () =>
    reconcileReceiptLedgerUnlocked(projectRoot, slug, routing, git),
  );
  if (result.kind !== 'reconciled') throw new Error(`route receipt reconciliation is ${result.kind}`);
}

/** Settle exactly once at the current routed host's BUILD dispatch. */
export async function settleRoundAtDispatch(input: SettleRoundAtDispatchInput): Promise<RoundSettlementResult> {
  const git = input.git ?? makeGitRunner(input.projectRoot);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await withKickbackLedgerLease(input.projectRoot, async () => {
      const stored = await readRouteRecord(input.projectRoot, input.slug, input.roundId, { git });
      if (stored.kind !== 'record')
        return {
          kind: 'halted',
          reason: `route record ${routeRecordRefFor(input.slug, input.roundId)} is ${stored.kind}`,
        } as const;
      if (currentHostOf(stored.record) !== input.dispatchingChild)
        return { kind: 'refused', reason: 'not-current-host' } as const;
      // Revalidation replays an already-accounted child contribution. An
      // operator round is likewise charged only through its host-local caps;
      // neither kind settles a whole-feature receipt at BUILD dispatch.
      switch (stored.record.kind) {
        case 'revalidate':
          return { kind: 'acknowledged', settlementId: `revalidate-${input.roundId}` } as const;
        case 'operator':
          return { kind: 'acknowledged' } as const;
        case 'audit':
          break;
      }
      if (stored.record.kind !== 'audit') return assertNever(stored.record.kind);
      const reconciled = await reconcileReceiptLedgerUnlocked(input.projectRoot, input.slug, input.routing, git);
      if (reconciled.kind !== 'reconciled')
        return {
          kind: 'halted',
          reason: `route record ${reconciled.ref ?? input.roundId} is ${reconciled.kind}`,
        } as const;
      const receipt = stored.record.receipt;
      if (receipt.settlementId !== undefined) {
        if (receipt.acks[input.dispatchingChild])
          return { kind: 'acknowledged', settlementId: receipt.settlementId } as const;
        const acknowledgedReceipt: SettledRoundReceipt = {
          ...receipt,
          acks: { ...receipt.acks, [input.dispatchingChild]: true },
        };
        const wrote = await writeRouteRecord(
          input.projectRoot,
          stored,
          { ...stored.record, receipt: acknowledgedReceipt },
          { git },
        );
        return wrote.kind === 'updated'
          ? ({ kind: 'acknowledged', settlementId: receipt.settlementId } as const)
          : wrote.kind === 'restack-journal-open'
            ? ({ kind: 'halted', reason: `routing round ${input.roundId} has an open restack journal` } as const)
            : { kind: 'retry' as const };
      }
      const settlementId = receiptSettlementId(input.roundId, receipt);
      const settledReceipt: SettledRoundReceipt = {
        ...receipt,
        settlementId,
        acks: { [input.dispatchingChild]: true },
      };
      const ledger = await readKickbackLedger(input.projectRoot);
      // Do not reject a normal routed settlement merely because a historical
      // prefix cannot be proven.  Retaining the prior baseline instead keeps
      // the break visible to the next threshold-qualified admission.
      const retainPriorBaseline =
        stored.record.baseline !== undefined &&
        ledger.previousRepair?.costCheckpoint !== undefined &&
        !(await checkpointsAreContinuous(
          input.projectRoot,
          ledger.previousRepair.costCheckpoint,
          stored.record.baseline.costCheckpoint,
        ));
      const recordForSettlement = retainPriorBaseline ? { ...stored.record, baseline: undefined } : stored.record;
      const unsettledRecord = {
        ...recordForSettlement,
        receipt: settledReceipt,
      };
      // An exceptional routed receipt is authorized only from the record read
      // under this lease.  Never accept a precomputed grant from before the
      // host, receipt, or review identity was rechecked.
      const verifiedRepairGrant =
        input.revalidateVerifiedRepairGrant === undefined
          ? undefined
          : await input.revalidateVerifiedRepairGrant({ ledger, record: stored.record, settlementId });
      const next = nextLedgerForReceipt(
        ledger,
        unsettledRecord,
        input.budgets,
        stored.record.baseline,
        verifiedRepairGrant,
      );
      if (next.exhausted) return { kind: 'exhausted', ...next.exhausted } as const;
      const settledRecord = {
        ...unsettledRecord,
        receipt: {
          ...settledReceipt,
          ...(next.durableGrant === undefined ? {} : { verifiedRepairGrant: next.durableGrant }),
        },
      };
      const wrote = await writeRouteRecord(input.projectRoot, stored, settledRecord, { git });
      if (wrote.kind === 'restack-journal-open')
        return { kind: 'halted', reason: `routing round ${input.roundId} has an open restack journal` } as const;
      if (wrote.kind !== 'updated') return { kind: 'retry' as const };
      await writeKickbackLedgerUnlocked(input.projectRoot, next.ledger);
      return { kind: 'settled', settlementId, grant: next.durableGrant } as const;
    });
    if (result.kind === 'settled' && result.grant !== undefined) {
      await input.events?.emit({
        type: 'verified_repair_granted',
        featureId: result.grant.featureId,
        repairId: result.grant.repairId,
        settlementId: result.grant.settlementId,
        gates: result.grant.gates ?? [],
        closedReferences: result.grant.closedReferences ?? [],
        outstandingReferences: result.grant.outstandingReferences ?? [],
        closureEvidence: result.grant.closureEvidence ?? {},
      });
    }
    if (result.kind === 'settled') return { kind: 'settled', settlementId: result.settlementId };
    if (result.kind !== 'retry') return result;
  }
  return { kind: 'halted', reason: `routing round ${input.roundId} settlement lost compare-and-swap three times` };
}

/** Task ids in open, uncharged frozen allocations are not authored-plan work. */
export async function pendingAllocationTaskIds(
  projectRoot: string,
  slug: string,
  routing: ReceiptRoutingScope,
  git: GitRunner = makeGitRunner(projectRoot),
): Promise<string[]> {
  return (await readRoutedGrowthSnapshot(projectRoot, slug, routing, git)).pendingAllocationTaskIds;
}

/**
 * One durable routing view for plan-growth accounting. Reading pending
 * allocations and the denominator together prevents a route update between
 * separate enumerations from producing a mixed accounting snapshot.
 */
export async function readRoutedGrowthSnapshot(
  projectRoot: string,
  slug: string,
  routing: ReceiptRoutingScope,
  git: GitRunner = makeGitRunner(projectRoot),
): Promise<{ readonly pendingAllocationTaskIds: string[]; readonly sealedAuthored: number | undefined }> {
  const records = await enumerateRouteReceiptRecords({ projectRoot, slug, routing, git });
  const ids = new Set<string>();
  let sealedAuthored: number | undefined;
  for (const item of records) {
    if (item.kind !== 'ok') throw new Error(`route receipt ${item.kind}${item.ref ? `: ${item.ref}` : ''}`);
    if (!item.record.receipt.settlementId)
      for (const allocation of Object.values(item.record.allocation))
        for (const taskId of allocation.remTaskIds) ids.add(taskId);
    // A revalidate round authors no remediation tasks and has no denominator;
    // rounds written before #3389's placeholder was removed still carry 0.
    if (item.record.sealedAuthored === undefined || item.record.kind === 'revalidate') continue;
    if (sealedAuthored !== undefined && sealedAuthored !== item.record.sealedAuthored) {
      throw new Error('route receipts disagree on sealed authored denominator');
    }
    sealedAuthored = item.record.sealedAuthored;
  }
  return { pendingAllocationTaskIds: [...ids].sort(), sealedAuthored };
}

/**
 * Charge the one taskless manual-test admission on its route receipt.  This
 * intentionally does not touch the feature ledger: taskless retries are
 * reconstructed from route receipts and retain the legacy self-heal cap.
 */
export async function chargeTasklessAtAdmission(input: {
  readonly projectRoot: string;
  readonly slug: string;
  readonly roundId: RoundId;
  readonly gate: TasklessReceiptGate;
  readonly routing: ReceiptRoutingScope;
  readonly git?: GitRunner;
}): Promise<
  | { readonly kind: 'charged'; readonly count: number }
  | { readonly kind: 'exhausted'; readonly count: number }
  | { readonly kind: 'halted'; readonly reason: string }
> {
  const git = input.git ?? makeGitRunner(input.projectRoot);
  const capacity = await tasklessAdmissionCapacity({ ...input, git });
  if (capacity.kind !== 'available') return capacity;
  const count = capacity.count;
  const current = await readRouteRecord(input.projectRoot, input.slug, input.roundId, { git });
  if (current.kind !== 'record') return { kind: 'halted', reason: `route receipt ${input.roundId} is unreadable` };
  const present = current.record.receipt.taskless[input.gate] ?? 0;
  if (present > 0) return { kind: 'charged', count };
  const receipt = current.record.receipt;
  const wrote = await writeRouteRecord(
    input.projectRoot,
    current,
    {
      ...current.record,
      receipt: withTasklessCharge(receipt, input.gate),
    },
    { git },
  );
  return wrote.kind === 'updated'
    ? { kind: 'charged', count: count + 1 }
    : { kind: 'halted', reason: `taskless receipt write refused: ${wrote.kind}` };
}

/**
 * Read the taskless budget before a caller creates its route record.  This
 * makes an exhausted admission side-effect free: no prepared route ref is
 * left behind merely to discover that the legacy self-heal allowance is gone.
 */
export async function tasklessAdmissionCapacity(input: {
  readonly projectRoot: string;
  readonly slug: string;
  readonly gate: TasklessReceiptGate;
  readonly routing: ReceiptRoutingScope;
  readonly git?: GitRunner;
}): Promise<
  | { readonly kind: 'available'; readonly count: number }
  | { readonly kind: 'exhausted'; readonly count: number }
  | { readonly kind: 'halted'; readonly reason: string }
> {
  const git = input.git ?? makeGitRunner(input.projectRoot);
  const records = await enumerateRouteReceiptRecords({ ...input, git });
  let count = 0;
  for (const item of records) {
    if (item.kind !== 'ok') return { kind: 'halted', reason: `route receipt is ${item.kind}` };
    count += item.record.receipt.taskless[input.gate] ?? 0;
  }
  // Keep this numeric literal local to routing so taskless admission doesn't
  // import the legacy self-heal machinery and accidentally bump its ledger.
  return count >= MAX_KICKBACKS_PER_GATE ? { kind: 'exhausted', count } : { kind: 'available', count };
}

/** Recreate only receipt-derived accounting after a disposable worktree loss. */
export async function rebuildLedgerFromReceipts(
  projectRoot: string,
  slug: string,
  routing: ReceiptRoutingScope,
  git: GitRunner = makeGitRunner(projectRoot),
): Promise<{ readonly kind: 'rebuilt' | 'present' | 'unreadable' }> {
  const exists = await access(join(projectRoot, '.pipeline', 'kickback-ledger.json'))
    .then(() => true)
    .catch(() => false);
  if (exists) return { kind: 'present' };
  return withKickbackLedgerLease(projectRoot, async () => {
    const records = await enumerateRouteReceiptRecords({ projectRoot, slug, routing, git });
    // An empty, successfully listed namespace is the first routed resume, not
    // a corrupted receipt ledger.  There is nothing to reconstruct and no
    // denominator or accounting entry to manufacture.
    if (records.length === 0) return { kind: 'rebuilt' } as const;
    let sealedAuthored: number | undefined;
    let ledger: KickbackLedger = {
      version: 1,
      gates: {},
      settlementReceipts: {},
    };
    for (const item of records) {
      if (item.kind !== 'ok') return { kind: 'unreadable' } as const;
      if (item.record.sealedAuthored !== undefined) {
        if (sealedAuthored !== undefined && sealedAuthored !== item.record.sealedAuthored)
          return { kind: 'unreadable' } as const;
        sealedAuthored = item.record.sealedAuthored;
      }
      const receipt = item.record.receipt;
      for (const [gate, amount] of Object.entries(receipt.taskless ?? {})) {
        const entry = ledger.gates[gate] ?? defaultGateEntry();
        ledger = { ...ledger, gates: { ...ledger.gates, [gate]: { ...entry, count: entry.count + amount } } };
      }
      ledger = applySettledReceiptToLedger(ledger, item.record).ledger;
    }
    // A receipt reconstruction without the sealed denominator would turn a
    // lost worktree into free growth. Refuse rather than inventing a zero.
    if (sealedAuthored === undefined) return { kind: 'unreadable' } as const;
    await writeKickbackLedgerUnlocked(projectRoot, ledger);
    return { kind: 'rebuilt' } as const;
  });
}

/** The sealed authored denominator is route state, never a checkout projection. */
export async function routedSealedAuthored(
  projectRoot: string,
  slug: string,
  routing: ReceiptRoutingScope,
  git: GitRunner = makeGitRunner(projectRoot),
): Promise<number | undefined> {
  return (await readRoutedGrowthSnapshot(projectRoot, slug, routing, git)).sealedAuthored;
}

export async function pendingAsBuiltFindingsFromRoutes(
  projectRoot: string,
  slug: string,
  routing: ReceiptRoutingScope,
  git: GitRunner = makeGitRunner(projectRoot),
): Promise<NonNullable<RouteRecord['pendingAsBuiltFindings']>> {
  const records = await enumerateRouteReceiptRecords({ projectRoot, slug, routing, git });
  const findings = new Map<string, NonNullable<RouteRecord['pendingAsBuiltFindings']>[number]>();
  for (const item of records) {
    if (item.kind !== 'ok') throw new Error(`route receipt ${item.kind}`);
    // Settlement and host movement do not resolve an as-built finding. Its
    // route lifecycle is the sole authority: it remains pending until close.
    switch (item.record.phase) {
      case 'prepared':
      case 'open':
        for (const finding of item.record.pendingAsBuiltFindings ?? []) findings.set(finding.finding, finding);
        continue;
      case 'closed':
        continue;
    }
    assertNever(item.record.phase);
  }
  return [...findings.values()];
}
