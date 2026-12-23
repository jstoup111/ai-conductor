import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChildId } from '../child-context.js';
import { ConductorEventEmitter } from '../conductor-event-emitter.js';
import { FEATURE_EVENT_LOG_PATH, persistOnActiveEventSpine } from '../event-persister.js';
import { makeGitRunner } from '../rebase.js';
import { operatorRoundEvent, remediationRoutedEvent, withOutboxEvent } from './routing-events.js';
import {
  drainOutbox,
  drainRoutingOutboxes,
  readRepairMarker,
  readRouteRecord,
  transitionHost,
  writeRoutingTransaction,
  type PersistOutboxEvent,
  type RouteRecordStoreDependencies,
} from './route-record-store.js';
import {
  assertNever,
  currentHostOf,
  isLegalRoundPhaseTransition,
  parseRoundId,
  type HostState,
  type RegionGate,
  type RouteRecord,
  type RoundId,
} from './route-types.js';
import { completeRerouteSync } from './prerequisite-claim.js';
import { publishedStackRefusal } from '../stack-publication.js';
import { advanceRound, requestRoutedExit, selectNextHost, type RequestRoutedExitInput } from './routed-exit.js';
import { readRevalidationQueue } from './route-record-store.js';
import { childBranchFor } from '../feature-branch-identity.js';

export type AdmitRoundResult =
  | { readonly kind: 'admitted'; readonly record: RouteRecord }
  | { readonly kind: 'refused'; readonly detail: string; readonly fence?: true };

/**
 * The durable routing state that prevents whole-feature gate selection.
 * This is deliberately a read-only classification: reconciliation remains
 * responsible for making the named work runnable.
 */
export type RoutedWorkOutstanding =
  | { readonly kind: 'none' }
  | { readonly kind: 'child'; readonly child: ChildId }
  | { readonly kind: 'leaf-host' }
  | { readonly kind: 'queue' }
  | { readonly kind: 'open-round'; readonly roundId: RoundId }
  | { readonly kind: 'unreadable'; readonly subject: 'marker' | 'queue' | RoundId };

/** Closed routed work that is deliberately retained on the leaf pending placement. */
export type DeferredLeafWork =
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable'; readonly roundId?: RoundId; readonly ref?: string }
  | {
      /**
       * An admitted leaf round blocks publication before host entry as well as
       * while an entered host awaits its exit. Entry-derived identity is
       * consequently absent during the former interval.
       */
      readonly kind: 'active';
      readonly roundId: RoundId;
      readonly host?: ChildId;
      readonly owner?: ChildId;
      readonly base?: string;
    }
  | {
      readonly kind: 'deferred';
      readonly roundId: RoundId;
      readonly host: ChildId;
      readonly owner: ChildId;
      readonly base: string;
      readonly tip: string;
    };

/**
 * Lists placement debt independently of the current routing setting.  Turning
 * an opt-in off cannot make already committed leaf history safe to rewrite or
 * publish.
 */
export async function deferredLeafWork(
  worktree: string,
  slug: string,
  options: { readonly git?: RouteRecordStoreDependencies['git'] } = {},
): Promise<DeferredLeafWork> {
  const git = options.git ?? makeGitRunner(worktree);
  const listed = await git(['for-each-ref', '--format=%(refname)', `refs/conductor/${slug}/routes/`]);
  if (listed.exitCode !== 0) return { kind: 'unreadable', ref: `refs/conductor/${slug}/routes/` };
  for (const ref of listed.stdout.split('\n').filter(Boolean)) {
    const roundId = parseRoundId(ref.split('/').at(-1) ?? '');
    if (!roundId) return { kind: 'unreadable', ref };
    const stored = await readRouteRecord(worktree, slug, roundId, { git });
    if (stored.kind !== 'record') return { kind: 'unreadable', roundId };
    // An admitted leaf-mode round has not yet recorded a completed interval,
    // and may not have entered its host region yet. Publishing its execution
    // branch during either interval would expose unplaced work.
    if (stored.record.execution === 'leaf' && stored.record.phase === 'open') {
      const entry = stored.record.entry;
      const host = entry?.host ?? currentHostOf(stored.record);
      const owners =
        entry === undefined && host !== undefined
          ? [...new Set(stored.record.items.filter((item) => item.host === host).map((item) => item.owner))]
          : [];
      const owner = entry?.owner ?? (owners.length === 1 ? owners[0] : undefined);
      return {
        kind: 'active',
        roundId,
        ...(host === undefined ? {} : { host }),
        ...(owner === undefined ? {} : { owner }),
        ...(entry === undefined ? {} : { base: entry.pinnedBase }),
      };
    }
    const interval = Object.values(stored.record.deferred ?? {})[0];
    if (interval) return { kind: 'deferred', roundId, ...interval };
  }
  return { kind: 'none' };
}

/**
 * Render the durable routed-work identity consistently at every finish fence.
 * An unreadable record may have a round id or only the ref that could not be
 * decoded; both are useful recovery identifiers.
 */
export function formatDeferredLeafWork(work: Exclude<DeferredLeafWork, { readonly kind: 'none' }>): string {
  if (work.kind === 'unreadable') {
    return `unreadable routed leaf work ${work.roundId ?? work.ref} (#3860)`;
  }
  if (work.kind === 'deferred') {
    return `round ${work.roundId} host ${work.host} owner ${work.owner} range ${work.base}..${work.tip} (#3860)`;
  }
  const identity = [
    `round ${work.roundId}`,
    ...(work.host === undefined ? [] : [`host ${work.host}`]),
    ...(work.owner === undefined ? [] : [`owner ${work.owner}`]),
    work.base === undefined ? 'awaiting host entry' : `range ${work.base}..pending`,
  ];
  return `${identity.join(' ')} (#3860)`;
}

/**
 * Reports routing work that must be reconciled before a whole-feature gate
 * starts. Marker precedence preserves the active host over the queue and
 * historical route records.
 */
export async function routedWorkOutstanding(
  worktree: string,
  slug: string,
  input: {
    readonly routingEnabled: boolean;
    readonly sealedLeaf: ChildId | undefined;
    readonly git?: RouteRecordStoreDependencies['git'];
  },
): Promise<RoutedWorkOutstanding> {
  // Avoid every routing ref read for flat/N=1 features and disabled routing.
  if (!input.routingEnabled || input.sealedLeaf === undefined || input.sealedLeaf <= 1) {
    return { kind: 'none' };
  }

  const git = input.git ?? makeGitRunner(worktree);
  const marker = await readRepairMarker(worktree, slug, { git });
  if (marker.kind === 'unreadable') return { kind: 'unreadable', subject: 'marker' };
  if (marker.kind === 'marker') {
    return marker.marker.host === input.sealedLeaf
      ? { kind: 'leaf-host' }
      : { kind: 'child', child: marker.marker.host };
  }

  const queue = await readRevalidationQueue(worktree, slug, { git });
  if (queue.kind === 'unreadable') return { kind: 'unreadable', subject: 'queue' };
  if (queue.kind === 'queue' && queue.queue.entries.length > 0) return { kind: 'queue' };

  let refs: string[];
  try {
    const listed = await git(['for-each-ref', '--format=%(refname)', `refs/conductor/${slug}/routes/`]);
    // The only safe selector result for an uninspectable round namespace is
    // parking until preflight can produce its bounded routing diagnostic.
    if (listed.exitCode !== 0) return { kind: 'queue' };
    refs = listed.stdout.split('\n').filter(Boolean);
  } catch {
    return { kind: 'queue' };
  }
  for (const ref of refs) {
    const roundId = parseRoundId(ref.split('/').at(-1) ?? '');
    // A malformed route ref cannot be treated as closed history.
    if (roundId === undefined) return { kind: 'queue' };
    const stored = await readRouteRecord(worktree, slug, roundId, { git });
    if (stored.kind !== 'record') return { kind: 'unreadable', subject: roundId };
    if (stored.record.phase !== 'closed') return { kind: 'open-round', roundId };
  }
  return { kind: 'none' };
}

/** Admission may deliver its durable route occurrences only after its marker transaction commits. */
export type AdmitRoundDependencies = RouteRecordStoreDependencies & {
  readonly persist?: PersistOutboxEvent;
};

export type RoundAdmissionFenceResult = Extract<AdmitRoundResult, { readonly kind: 'refused' }> & {
  readonly fence: true;
};

/**
 * Reject a new admission while another active round could still make progress.
 * Revalidation is the sole exception: it may proceed only after every active
 * round has reached its queue handoff under the current durable queue.
 */
export async function checkRoundAdmissionFence(
  worktree: string,
  slug: string,
  record: Pick<RouteRecord, 'roundId' | 'kind' | 'execution'>,
  dependencies: RouteRecordStoreDependencies = {},
): Promise<RoundAdmissionFenceResult | undefined> {
  const git = dependencies.git ?? makeGitRunner(worktree);
  const marker = await readRepairMarker(worktree, slug, { git });
  if (marker.kind === 'unreadable') {
    return { kind: 'refused', detail: 'routing marker is unreadable', fence: true };
  }
  const listed = await git(['for-each-ref', '--format=%(refname)', `refs/conductor/${slug}/routes/`]);
  if (listed.exitCode !== 0) {
    return { kind: 'refused', detail: 'cannot enumerate routing rounds for admission', fence: true };
  }
  const queue = record.kind === 'revalidate' ? await readRevalidationQueue(worktree, slug, { git }) : undefined;
  if (queue?.kind === 'unreadable') return { kind: 'refused', detail: 'revalidation queue is unreadable', fence: true };
  const entries = queue?.kind === 'queue' ? queue.queue.entries : [];
  for (const ref of listed.stdout.split('\n').filter(Boolean)) {
    const id = parseRoundId(ref.split('/').at(-1) ?? '');
    if (!id) return { kind: 'refused', detail: `routing ref ${ref} has an invalid round id`, fence: true };
    if (id === record.roundId) continue;
    const other = await readRouteRecord(worktree, slug, id, { git });
    if (other.kind !== 'record') {
      return {
        kind: 'refused',
        // ai-conductor:session-command-context=operator-only
        detail: `routing round ${id} is unreadable; inspect with ai-conductor stack rounds --slug ${slug}`,
        // /ai-conductor:session-command-context
        fence: true,
      };
    }
    if (Object.keys(other.record.deferred ?? {}).length > 0 && record.execution !== 'leaf') {
      const interval = Object.values(other.record.deferred!)[0]!;
      return {
        kind: 'refused',
        detail: `routing round ${id} retains leaf placement debt for host ${interval.host} owner ${interval.owner}; cannot admit non-leaf ${record.roundId}`,
        fence: true,
      };
    }
    const active =
      other.record.phase === 'open' ||
      (other.record.phase === 'prepared' && marker.kind === 'marker' && marker.marker.roundId === id);
    if (!active) continue;
    const markerHost = marker.kind === 'marker' && marker.marker.roundId === id ? marker.marker.host : undefined;
    const openHost =
      markerHost ??
      Number(
        Object.entries(other.record.hosts).find(
          ([, state]) => state !== 'restacked' && state !== 'done' && state !== 'rerouted' && state !== 'abandoned',
        )?.[0],
      );
    const hostState = Number.isFinite(openHost) ? other.record.hosts[openHost as ChildId] : undefined;
    const roundDetail =
      hostState === undefined
        ? `routing round ${id} is ${other.record.phase}`
        : `routing round ${id} is ${other.record.phase}; host ${openHost} is ${hostState}`;
    // ai-conductor:session-command-context=operator-only
    const recovery = `inspect with ai-conductor stack rounds --slug ${slug}`;
    // /ai-conductor:session-command-context
    if (record.kind === 'audit') {
      return { kind: 'refused', detail: `${roundDetail}; cannot admit ${record.roundId}; ${recovery}`, fence: true };
    }
    if (record.kind === 'revalidate') {
      if (
        Object.values(other.record.hosts).some(
          (state) => state === 'admitted' || state === 'repairing' || state === 'built',
        )
      ) {
        return { kind: 'refused', detail: `${roundDetail}; cannot admit ${record.roundId}; ${recovery}`, fence: true };
      }
      const next = await selectNextHost(worktree, other.record, { entries });
      if (next.kind !== 'queue') {
        return { kind: 'refused', detail: `${roundDetail}; cannot admit ${record.roundId}; ${recovery}`, fence: true };
      }
    }
  }
  return undefined;
}

/** Atomically records the first host marker and the corresponding event outbox. */
export async function admitRound(
  worktree: string,
  slug: string,
  record: RouteRecord,
  firstHost: ChildId,
  dependencies: AdmitRoundDependencies = {},
): Promise<AdmitRoundResult> {
  const fence = await checkRoundAdmissionFence(worktree, slug, record, dependencies);
  if (fence !== undefined) return fence;
  // The conductor performs this check before allocating a route record. Keep
  // the same fence at the durable admission boundary so a publication that
  // lands between route planning and this transaction cannot open the round.
  if (await publishedStackRefusal(worktree, slug, { git: dependencies.git })) {
    return { kind: 'refused', detail: 'routing admission refused: published-stack' };
  }
  const marker = await readRepairMarker(worktree, slug, dependencies);
  if (marker.kind !== 'absent')
    return {
      kind: 'refused',
      detail:
        marker.kind === 'marker'
          ? `routing round ${marker.marker.roundId} is already open; cannot admit ${record.roundId}`
          : 'routing marker is unreadable',
    };
  const stored = await readRouteRecord(worktree, slug, record.roundId, dependencies);
  if (stored.kind !== 'record') return { kind: 'refused', detail: 'routing record is unavailable before admission' };
  const hostTransition = transitionHost(stored, firstHost, 'admitted', { credit: false });
  if (hostTransition.kind !== 'updated' || !isLegalRoundPhaseTransition(stored.record.phase, 'open')) {
    return { kind: 'refused', detail: `routing round ${record.roundId} is not prepared for host ${firstHost}` };
  }
  let next: RouteRecord = { ...hostTransition.record, phase: 'open' };
  if (next.kind === 'operator' && next.operator !== undefined) {
    next = withOutboxEvent(next, operatorRoundEvent(next.roundId, next.operator, firstHost, 'opened'));
  }
  next = withOutboxEvent(next, remediationRoutedEvent(next));
  const wrote = await writeRoutingTransaction(
    worktree,
    slug,
    [
      { kind: 'update-record', previous: stored, record: next },
      {
        kind: 'create-marker',
        marker: {
          host: firstHost,
          roundId: record.roundId,
          ...(record.execution === undefined ? {} : { execution: record.execution }),
        },
      },
    ],
    dependencies,
  );
  if (wrote.kind !== 'updated') return { kind: 'refused', detail: `routing admission refused: ${wrote.kind}` };

  // The outbox is the transaction's durable handoff: do not return a BUILD
  // route until every admission occurrence has reached the canonical spine.
  // A failed or contested removal leaves the event envelope durable for the
  // resume preflight to replay, but refuses this attempt to navigate early.
  if (dependencies.persist !== undefined) {
    const admitted = await readRouteRecord(worktree, slug, record.roundId, dependencies);
    if (admitted.kind !== 'record') {
      return { kind: 'refused', detail: 'routing admission record is unavailable after marker transaction' };
    }
    const drained = await drainOutbox(worktree, admitted, dependencies.persist, dependencies);
    if (drained.kind !== 'drained') {
      return { kind: 'refused', detail: `routing admission event delivery refused: ${drained.kind}` };
    }
  }
  return { kind: 'admitted', record: next };
}

export type ReconcileRoundsResult =
  | { readonly kind: 'none' }
  | { readonly kind: 'aborted'; readonly roundId: string }
  | {
      readonly kind: 'navigate-leaf-to-build';
      readonly roundId: string;
      readonly host: ChildId;
      readonly entryStep?: undefined;
    }
  | {
      readonly kind: 'navigate-leaf-to-build';
      readonly roundId: string;
      readonly host: ChildId;
      readonly entryStep: RegionGate;
    }
  /** A crash occurred after the host's entry CAS and before it journaled its exit. */
  | { readonly kind: 'resume-exit'; readonly roundId: RoundId; readonly host: ChildId }
  | { readonly kind: 'navigate-host'; readonly roundId: RoundId; readonly host: ChildId }
  /** The current call durably returned from the last host to the leaf. */
  | { readonly kind: 'leaf-returned'; readonly roundId: RoundId }
  /** Route records remain only as closed history; no marker or queue work remains. */
  | { readonly kind: 'quiescent' }
  | { readonly kind: 'deferred' }
  /** A named routing round could not advance without risking durable state. */
  | { readonly kind: 'stalled'; readonly detail: string; readonly rounds: readonly RoundStallEntry[] }
  | { readonly kind: 'unavailable'; readonly detail: string };

/** Durable round context supplied to the bounded routing-stall recorder. */
export type RoundStallEntry =
  | { readonly roundId: RoundId; readonly readable: false }
  | {
      readonly roundId: RoundId;
      readonly readable: true;
      readonly unsettledHosts: Readonly<Record<ChildId, HostState>>;
    };

/** A non-mutating view of route records which still require routing work. */
export type AffectedRoundsDiagnostic =
  | { readonly kind: 'affected'; readonly rounds: readonly RoundStallEntry[] }
  | { readonly kind: 'unavailable'; readonly detail: string };

export interface RecordedRoundStall {
  readonly detail: string;
  readonly haltClass?: 'mechanical';
}

/** Persist a bounded, progress-resetting reconciliation failure on the event spine. */
export async function recordRoundStall(
  worktree: string,
  _slug: string,
  stall: Extract<ReconcileRoundsResult, { readonly kind: 'stalled' }>,
  events: ConductorEventEmitter,
): Promise<RecordedRoundStall> {
  const rounds = stall.rounds.map((round) =>
    round.readable
      ? { roundId: round.roundId, readable: true as const, unsettledHosts: round.unsettledHosts }
      : { roundId: round.roundId, readable: false as const },
  );
  const key = JSON.stringify(rounds);
  let prior = 0;
  try {
    const lines = (await readFile(join(worktree, FEATURE_EVENT_LOG_PATH), 'utf8')).trim().split('\n').reverse();
    for (const line of lines) {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (!event || typeof event !== 'object') continue;
      const typed = event as { type?: string; rounds?: unknown };
      if (typed.type === 'routed_repair_phase' || typed.type === 'remediation_routed') break;
      if (typed.type === 'routing_rounds_stalled') {
        // Attempts are for one consecutive identical stall, not every
        // occurrence of that shape in the feature's history. A different
        // round set is progress in the diagnostic state and starts over.
        if (JSON.stringify(typed.rounds) !== key) break;
        prior += 1;
      }
    }
  } catch {
    /* no earlier feature log is the first attempt */
  }
  const attempt = prior + 1;
  const rendered = rounds
    .map((round) =>
      round.readable
        ? `${round.roundId} (${Object.entries(round.unsettledHosts)
            .map(([host, state]) => `${host}: ${state}`)
            .join(', ')})`
        : `${round.roundId} (unreadable)`,
    )
    .join('; ');
  const detail = `routing rounds stalled: ${rendered}; ${stall.detail}`;
  try {
    // Only the ledger write decides retryability; an unrelated listener's
    // failure must not turn a recorded stall into a needs-human halt.
    await persistOnActiveEventSpine(events, { type: 'routing_rounds_stalled', rounds, detail, attempt });
  } catch {
    // A retryable halt without its attempt in the event spine could retry
    // forever, so leave the class unset for the caller's needs-human halt.
    return { detail };
  }
  return attempt <= 2 ? { detail, haltClass: 'mechanical' } : { detail };
}

export type ExitRoutedHostAndReconcileResult =
  | { readonly kind: 'exit-halted'; readonly detail: string; readonly unreadableRoundId?: RoundId }
  | { readonly kind: 'continued'; readonly next: ReconcileRoundsResult };

/** The sole production continuation after a routed host exit. */
export async function exitRoutedHostAndReconcile(
  input: RequestRoutedExitInput & {
    readonly exit?: typeof requestRoutedExit;
    readonly reconcile?: typeof reconcileRounds;
  },
): Promise<ExitRoutedHostAndReconcileResult> {
  const exited = await (input.exit ?? requestRoutedExit)(input);
  if (exited.kind === 'halted') {
    const record = await readRouteRecord(input.worktree, input.slug, input.roundId, {
      ...(input.git === undefined ? {} : { git: input.git }),
    });
    return record.kind === 'record'
      ? { kind: 'exit-halted', detail: exited.detail }
      : { kind: 'exit-halted', detail: exited.detail, unreadableRoundId: input.roundId };
  }
  const persist =
    input.persist ??
    (input.events === undefined
      ? undefined
      : (event: Parameters<typeof persistOnActiveEventSpine>[1]) => persistOnActiveEventSpine(input.events!, event));
  if (persist !== undefined) {
    const drained = await drainRoutingOutboxes(input.worktree, input.slug, persist, {
      ...(input.git === undefined ? {} : { git: input.git }),
    });
    if (drained.kind !== 'drained') {
      const record = await readRouteRecord(input.worktree, input.slug, input.roundId, {
        ...(input.git === undefined ? {} : { git: input.git }),
      });
      return record.kind === 'record'
        ? { kind: 'exit-halted', detail: `routing round ${input.roundId} outbox refused: ${drained.kind}` }
        : {
            kind: 'exit-halted',
            detail: `routing round ${input.roundId} outbox refused: ${drained.kind}`,
            unreadableRoundId: input.roundId,
          };
    }
  }
  return {
    kind: 'continued',
    next: await (input.reconcile ?? reconcileRounds)(input.worktree, input.slug, {
      ...(input.git === undefined ? {} : { git: input.git }),
    }),
  };
}

function unsettledHosts(record: RouteRecord): Readonly<Record<ChildId, HostState>> {
  return Object.fromEntries(
    Object.entries(record.hosts)
      .filter(([, state]) => state !== 'restacked' && state !== 'done' && state !== 'rerouted' && state !== 'abandoned')
      .map(([host, state]) => [Number(host) as ChildId, state]),
  ) as Readonly<Record<ChildId, HostState>>;
}

async function stalledRounds(
  worktree: string,
  slug: string,
  roundIds: readonly RoundId[],
  git: RouteRecordStoreDependencies['git'],
): Promise<readonly RoundStallEntry[]> {
  const rounds: RoundStallEntry[] = [];
  for (const roundId of roundIds) {
    const stored = await readRouteRecord(worktree, slug, roundId, { git });
    if (stored.kind !== 'record') {
      rounds.push({ roundId, readable: false });
    } else if (stored.record.phase !== 'closed') {
      rounds.push({ roundId, readable: true, unsettledHosts: unsettledHosts(stored.record) });
    }
  }
  return rounds;
}

/**
 * Read the durable rounds affected by a failed routing operation without
 * recovering them.  In particular, this must remain safe to call after an
 * outbox persistence failure: it neither advances a pending host nor repairs
 * the marker/records it is describing.
 */
export async function diagnoseAffectedRounds(
  worktree: string,
  slug: string,
  dependencies: RouteRecordStoreDependencies = {},
): Promise<AffectedRoundsDiagnostic> {
  const git = dependencies.git ?? makeGitRunner(worktree);
  const marker = await readRepairMarker(worktree, slug, { git });
  if (marker.kind === 'unreadable') return { kind: 'unavailable', detail: 'routing marker is unreadable' };
  let refs: string[];
  try {
    const listed = await git(['for-each-ref', '--format=%(refname)', `refs/conductor/${slug}/routes/`]);
    if (listed.exitCode !== 0) return { kind: 'unavailable', detail: 'cannot enumerate route records' };
    refs = listed.stdout.split('\n').filter(Boolean);
  } catch {
    return { kind: 'unavailable', detail: 'cannot enumerate route records' };
  }
  const ids: RoundId[] = [];
  for (const ref of refs) {
    const id = parseRoundId(ref.split('/').at(-1) ?? '');
    if (!id) return { kind: 'unavailable', detail: 'routing ref has an invalid round id' };
    ids.push(id);
  }
  const orderedIds =
    marker.kind === 'marker' ? [marker.marker.roundId, ...ids.filter((id) => id !== marker.marker.roundId)] : ids;
  return { kind: 'affected', rounds: await stalledRounds(worktree, slug, orderedIds, git) };
}

/** Recover the durable record/marker handshake without inferring a round from a branch. */
export async function reconcileRounds(
  worktree: string,
  slug: string,
  dependencies: RouteRecordStoreDependencies = {},
): Promise<ReconcileRoundsResult> {
  const git = dependencies.git ?? makeGitRunner(worktree);
  let refs: string[];
  try {
    const listed = await git(['for-each-ref', '--format=%(refname)', `refs/conductor/${slug}/routes/`]);
    if (listed.exitCode !== 0) return { kind: 'unavailable', detail: 'cannot enumerate route records' };
    refs = listed.stdout.split('\n').filter(Boolean);
  } catch {
    return { kind: 'unavailable', detail: 'cannot enumerate route records' };
  }
  if (refs.length === 0) return { kind: 'none' };
  const marker = await readRepairMarker(worktree, slug, { git });
  if (marker.kind === 'unreadable') return { kind: 'unavailable', detail: 'routing marker is unreadable' };
  const ids: RoundId[] = [];
  for (const ref of refs) {
    const id = parseRoundId(ref.split('/').at(-1) ?? '');
    if (!id) return { kind: 'unavailable', detail: 'routing ref has an invalid round id' };
    ids.push(id);
  }
  const orderedIds =
    marker.kind === 'marker' ? [marker.marker.roundId, ...ids.filter((id) => id !== marker.marker.roundId)] : ids;
  const stalled = async (roundId: RoundId, detail: string): Promise<ReconcileRoundsResult> => ({
    kind: 'stalled',
    detail: `routing round ${roundId} stalled: ${detail}`,
    rounds: await stalledRounds(worktree, slug, orderedIds, git),
  });
  let deferred = false;
  for (const id of orderedIds) {
    const stored = await readRouteRecord(worktree, slug, id, { git });
    if (stored.kind !== 'record') return stalled(id, 'routing record is unreadable');
    // Replays can observe a settled/closed leaf record before the marker
    // deletion committed.  The marker is consumed only when it still names
    // this exact round and settled host; a successor is never touched.
    const markerHostState =
      marker.kind === 'marker' && marker.marker.roundId === id
        ? stored.record.hosts[marker.marker.host as keyof typeof stored.record.hosts]
        : undefined;
    if (
      stored.record.execution === 'leaf' &&
      marker.kind === 'marker' &&
      marker.marker.roundId === id &&
      markerHostState === 'done'
    ) {
      const cleared = await writeRoutingTransaction(worktree, slug, [{ kind: 'delete-marker', old: marker.blob }], {
        git,
      });
      if (cleared.kind !== 'updated') return stalled(id, `cannot clear settled leaf marker: ${cleared.kind}`);
      return reconcileRounds(worktree, slug, { git });
    }
    const abandonHost = Object.entries(stored.record.hosts).find(
      ([, state]) => state === 'abandoning' || state === 'abandoned',
    );
    if (abandonHost !== undefined) {
      if (stored.record.kind !== 'operator' || stored.record.operator?.abandon === undefined) {
        return { kind: 'unavailable', detail: `operator abandon state is unavailable for routing round ${id}` };
      }
      const host = Number(abandonHost[0]) as ChildId;
      let current = stored;
      if (abandonHost[1] === 'abandoning') {
        const branch = childBranchFor(slug, host);
        if (!branch.ok) return { kind: 'unavailable', detail: branch.reason };
        const checkedOut = await git(['symbolic-ref', '--short', 'HEAD']);
        if (checkedOut.exitCode !== 0)
          return { kind: 'unavailable', detail: `cannot determine operator abandon host ${host} branch` };
        if (checkedOut.stdout.trim() !== branch.branch) {
          const { noOpChildLifecycleEvents, switchToChild } = await import('../child-lifecycle.js');
          const switched = await switchToChild(
            worktree,
            { child: host, position: host, branch: branch.branch },
            noOpChildLifecycleEvents,
            undefined,
            { git },
          );
          if (switched.kind !== 'completed')
            return {
              kind: 'unavailable',
              detail: 'reason' in switched ? switched.reason : `cannot switch to operator abandon host ${host}`,
            };
        }
        // Keep the stage writer in its owning module. The dynamic edge avoids
        // making operator-round's existing admission dependency cyclic at
        // module initialization time.
        const { abandonOperatorRound } = await import('./operator-round.js');
        const abandoned = await abandonOperatorRound({ worktree, slug, roundId: id, host, git });
        if (abandoned.kind !== 'abandoned') return { kind: 'unavailable', detail: abandoned.detail };
        const reread = await readRouteRecord(worktree, slug, id, { git });
        if (reread.kind !== 'record')
          return { kind: 'unavailable', detail: `cannot reread abandoned operator round ${id}` };
        current = reread;
      }
      const returned = await (
        await import('./routed-exit.js')
      ).returnToLeaf(worktree, slug, current, { git, abandon: true });
      if (returned.kind === 'unavailable') return returned;
      if (returned.kind === 'leaf-returned') return { kind: 'leaf-returned', roundId: id };
      deferred = true;
      continue;
    }
    if (Object.values(stored.record.hosts).includes('reroute-moved')) {
      const synced = await completeRerouteSync({ worktree, slug, roundId: id, git });
      if (synced.kind === 'refused') return { kind: 'unavailable', detail: synced.detail };
      const recoveredHost = Object.entries(synced.record.hosts).find(([, state]) => state === 'admitted');
      if (recoveredHost === undefined) {
        return {
          kind: 'unavailable',
          detail: `routing round ${id} reroute sync completed without an admitted destination`,
        };
      }
      return { kind: 'navigate-host', roundId: id, host: Number(recoveredHost[0]) as ChildId };
    }
    if (stored.record.phase === 'prepared' && (marker.kind !== 'marker' || marker.marker.roundId !== id)) {
      const deleted = await writeRoutingTransaction(worktree, slug, [{ kind: 'delete-record', previous: stored }], {
        git,
      });
      return deleted.kind === 'updated'
        ? { kind: 'aborted', roundId: id }
        : stalled(id, `cannot abort prepared routing round: ${deleted.kind}`);
    }
    const builtHost = Object.entries(stored.record.hosts).find(([, state]) => state === 'built');
    if (builtHost) return { kind: 'resume-exit', roundId: id, host: Number(builtHost[0]) as ChildId };
    const activeHost = Object.entries(stored.record.hosts).find(
      ([, state]) => state === 'admitted' || state === 'repairing',
    );
    if (activeHost) {
      const navigation = {
        kind: 'navigate-leaf-to-build' as const,
        roundId: id,
        host: Number(activeHost[0]) as ChildId,
      };
      return stored.record.kind === 'operator'
        ? { ...navigation, entryStep: stored.record.operator!.entryStep }
        : navigation;
    }
    if (stored.record.phase === 'open') {
      const advanced = await advanceRound(worktree, slug, stored, { git });
      switch (advanced.kind) {
        case 'admitted':
          return { kind: 'navigate-host', roundId: id, host: advanced.host };
        case 'leaf-returned':
          return { kind: 'leaf-returned', roundId: id };
        case 'unavailable':
          return stalled(id, advanced.detail);
        case 'closed':
          continue;
        case 'queue':
          deferred = true;
          continue;
      }
      return assertNever(advanced);
    }
  }
  return marker.kind === 'absent' && !deferred ? { kind: 'quiescent' } : { kind: 'deferred' };
}

/** True when routing durability says that automatic base movement would race a round. */
export async function routedRoundOpen(
  worktree: string,
  slug: string,
  dependencies: RouteRecordStoreDependencies = {},
): Promise<boolean> {
  const git = dependencies.git ?? makeGitRunner(worktree);
  const queue = await readRevalidationQueue(worktree, slug, { git });
  if (queue.kind === 'unreadable') return true;
  if (queue.kind === 'queue' && queue.queue.entries.length > 0) return true;
  const listed = await git(['for-each-ref', '--format=%(refname)', `refs/conductor/${slug}/routes/`]);
  if (listed.exitCode !== 0) return true;
  for (const ref of listed.stdout.split('\n').filter(Boolean)) {
    const id = parseRoundId(ref.split('/').at(-1) ?? '');
    if (!id) return true;
    const record = await readRouteRecord(worktree, slug, id, { git });
    if (record.kind !== 'record' || record.record.phase !== 'closed') return true;
  }
  return false;
}
