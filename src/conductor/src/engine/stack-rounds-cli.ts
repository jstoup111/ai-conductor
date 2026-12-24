import { parseChildId, type ChildId } from './child-context.js';
import { resolveCliFeatureWorktree, resolveMachineOperatorIdentity } from './cli-operator-authority.js';
import { loadConfig } from './config.js';
import { acquireFeatureDispatchLease, formatFeatureDispatchLeaseRefusal } from './feature-dispatch-lease.js';
import { resolveMainRepoRoot } from './park-marker.js';
import { makeGitRunner, type GitRunner } from './rebase.js';
import { leafBranchFor } from './feature-branch-identity.js';
import { hasDurableChildState } from './slice-topology.js';
import type { StackRoundsDispatch } from '../types/cli.js';
import {
  readRepairMarker,
  readRouteRecord,
  type StoredRouteRecord,
  writeRoutingTransaction,
  type ReadRepairMarkerResult,
  type ReadRouteRecordResult,
} from './routing/route-record-store.js';
import { routingRoundSupersededEvent, withOutboxEvent } from './routing/routing-events.js';
import { resolveGitRef } from './routing/git-ref-resolver.js';
import { assertNever, parseRoundId, routingSettingOn, type RoundId } from './routing/route-types.js';

export interface DescribedRoutingRound {
  readonly roundId: RoundId;
  readonly stored: ReadRouteRecordResult;
}

export interface RoutingRoundsDescription {
  readonly rounds: readonly DescribedRoutingRound[];
  readonly marker: ReadRepairMarkerResult;
  /** Exact commits in durable leaf-placement intervals, never inferred from trailers. */
  readonly deferredCommits?: readonly {
    readonly sha: string;
    readonly roundId: RoundId;
    readonly host: ChildId;
    readonly owner: ChildId;
  }[];
  readonly readable: boolean;
}

export interface DescribeRoutingRoundsDependencies {
  readonly git?: GitRunner;
  readonly readRouteRecord?: typeof readRouteRecord;
  readonly readRepairMarker?: typeof readRepairMarker;
}

export type RoundSupersessionCheck =
  | {
      readonly kind: 'supersedable';
      readonly stored: Extract<ReadRouteRecordResult, { readonly kind: 'record' }>;
      readonly supersededBy: RoundId;
      readonly survivor: StoredRouteRecord;
      readonly droppedHosts: readonly ChildId[];
      readonly findingIds: readonly string[];
    }
  | {
      readonly kind: 'leaf-return';
      readonly stored: Extract<ReadRouteRecordResult, { readonly kind: 'record' }>;
      readonly hosts: readonly ChildId[];
      readonly marker?: Extract<ReadRepairMarkerResult, { readonly kind: 'marker' }>;
    }
  | { readonly kind: 'refused'; readonly detail: string };

export interface SupersedeRoundInput {
  readonly worktree: string;
  readonly slug: string;
  readonly checked: Exclude<RoundSupersessionCheck, { readonly kind: 'refused' }>;
  readonly reason: string;
  readonly operator: string;
  readonly git?: GitRunner;
  /** Injectable transaction boundary for the atomic-close contract. */
  readonly writeRoutingTransaction?: typeof writeRoutingTransaction;
}

export type SupersedeRoundResult =
  | {
      readonly kind: 'superseded';
      readonly event: Extract<
        import('../types/events.js').ConductorEvent,
        { readonly type: 'routing_round_superseded' }
      >;
    }
  | { readonly kind: 'refused'; readonly detail: string };

/** Close one already-checked audit round with its durable occurrence in one CAS. */
export async function supersedeRound(input: SupersedeRoundInput): Promise<SupersedeRoundResult> {
  const { worktree, slug, checked } = input;
  const git = input.git ?? makeGitRunner(worktree);
  const leafReturn = checked.kind === 'leaf-return';
  const leafReturnBranch = leafBranchFor(slug);
  const leafReturnHead = leafReturn ? await resolveGitRef(git, leafReturnBranch) : undefined;
  const leafReturnRecord =
    leafReturn && typeof leafReturnHead === 'string' ? { branch: leafReturnBranch, head: leafReturnHead } : undefined;
  if (leafReturn && leafReturnRecord === undefined) {
    return {
      kind: 'refused',
      detail: `cannot resolve leaf return head for routing round ${checked.stored.record.roundId}`,
    };
  }
  const hosts = Object.fromEntries(
    Object.entries(checked.stored.record.hosts).map(([host, state]) => [
      host,
      state === 'pending' || (leafReturn && state === 'admitted') ? 'done' : state,
    ]),
  ) as typeof checked.stored.record.hosts;
  const droppedHosts = leafReturn
    ? checked.hosts.filter((host) => {
        const state = checked.stored.record.hosts[host];
        return state === 'pending' || state === 'admitted';
      })
    : checked.droppedHosts;
  const findingIds = leafReturn ? [] : checked.findingIds;
  const event = routingRoundSupersededEvent(
    checked.stored.record,
    leafReturn ? { disposition: 'leaf-return' } : { disposition: 'superseded', supersededBy: checked.supersededBy },
    droppedHosts,
    findingIds,
    input.reason.trim(),
    input.operator.trim(),
  );
  const record = withOutboxEvent(
    {
      ...checked.stored.record,
      phase: 'closed',
      hosts,
      ...(leafReturnRecord === undefined ? {} : { leafReturn: leafReturnRecord }),
    },
    event,
  );
  const wrote = await (input.writeRoutingTransaction ?? writeRoutingTransaction)(
    worktree,
    slug,
    [
      { kind: 'update-record', previous: checked.stored, record },
      ...(leafReturn
        ? checked.marker === undefined
          ? []
          : [{ kind: 'delete-marker' as const, old: checked.marker.blob }]
        : [
            {
              kind: 'verify-ref' as const,
              ref: `refs/conductor/${slug}/routes/${checked.supersededBy}`,
              value: checked.survivor.blob,
            },
          ]),
    ],
    { ...(input.git === undefined ? {} : { git }) },
  );
  if (wrote.kind === 'updated') return { kind: 'superseded', event };
  const detail =
    wrote.kind === 'cas-failed'
      ? `contested write for routing round ${checked.stored.record.roundId}`
      : `failed write for routing round ${checked.stored.record.roundId} (${wrote.kind})`;
  return { kind: 'refused', detail };
}

export interface StackRoundsCliDeps extends DescribeRoutingRoundsDependencies {
  readonly cwd?: string;
  readonly print?: (message: string) => void;
  readonly resolveMainRoot?: (cwd: string) => Promise<string>;
  readonly resolveWorktree?: (slug: string) => Promise<string | undefined>;
  readonly loadConfig?: typeof loadConfig;
  readonly hasDurableChildState?: typeof hasDurableChildState;
  readonly resolveOperator?: (root: string) => Promise<string | undefined>;
  readonly acquireLease?: typeof acquireFeatureDispatchLease;
  readonly checkSupersession?: typeof checkRoundSupersession;
  readonly supersede?: typeof supersedeRound;
}

type StackRoundsEligibility = { readonly kind: 'eligible' } | { readonly kind: 'refused'; readonly detail: string };

async function checkStackRoundsEligibility(
  worktree: string,
  slug: string,
  deps: StackRoundsCliDeps,
): Promise<StackRoundsEligibility> {
  const config = await (deps.loadConfig ?? loadConfig)(worktree);
  if (!routingSettingOn(config.ok ? config.config : undefined)) {
    return {
      kind: 'refused',
      detail: 'Routing is disabled by stacked_prs.route_whole_feature_fixes; enable it before using stack rounds.',
    };
  }
  const durable = await (deps.hasDurableChildState ?? hasDurableChildState)(worktree, slug);
  if (durable === 'git-error')
    return { kind: 'refused', detail: 'Cannot determine durable child state; refusing stack rounds.' };
  if (!durable)
    return { kind: 'refused', detail: `Feature ${slug} is not a stacked feature; stack rounds is unavailable.` };
  return { kind: 'eligible' };
}

function refused(print: (message: string) => void, detail: string): number {
  print(`stack rounds: refused — ${detail}`);
  return 1;
}

/**
 * Read-only first pass for closing an old audit round. Refusal detail is
 * deliberately expanded by the next task; this task establishes the admitted
 * audit shape and the complete host-state classification seam.
 */
export async function checkRoundSupersession(
  worktree: string,
  slug: string,
  roundId: RoundId,
  dependencies: DescribeRoutingRoundsDependencies = {},
): Promise<RoundSupersessionCheck> {
  if (parseRoundId(roundId) === undefined) {
    return { kind: 'refused', detail: `routing round id ${roundId} is invalid` };
  }
  const git = dependencies.git ?? makeGitRunner(worktree);
  const readRecord = dependencies.readRouteRecord ?? readRouteRecord;
  const stored = await readRecord(worktree, slug, roundId, { git });
  if (stored.kind !== 'record') {
    return {
      kind: 'refused',
      detail: `routing round ${roundId} is ${stored.kind === 'absent' ? 'missing' : 'unreadable'}`,
    };
  }

  if (stored.record.phase !== 'open') {
    return { kind: 'refused', detail: `routing round ${roundId} is ${stored.record.phase}, not open` };
  }
  if (stored.record.kind !== 'audit') {
    // ai-conductor:session-command-context=operator-only
    const abandon = stored.record.kind === 'operator' ? `; use ai-conductor stack land --slug ${slug} --abandon` : '';
    // /ai-conductor:session-command-context
    return {
      kind: 'refused',
      detail: `routing round ${roundId} is ${stored.record.kind}; only audit rounds can be superseded${abandon}`,
    };
  }
  if (stored.record.reroute !== undefined) {
    return { kind: 'refused', detail: `routing round ${roundId} has an in-progress reroute` };
  }

  const droppedHosts: ChildId[] = [];
  const leafReturnHosts: ChildId[] = [];
  let admittedHost: string | undefined;
  let hostRefusal: string | undefined;
  for (const [host, state] of Object.entries(stored.record.hosts)) {
    const child = parseChildId(Number(host));
    if (child === undefined) return { kind: 'refused', detail: `routing round ${roundId} has invalid host ${host}` };
    leafReturnHosts.push(child);
    switch (state) {
      case 'pending':
        droppedHosts.push(child);
        continue;
      case 'restacked':
      case 'done':
      case 'rerouted':
        continue;
      case 'admitted':
        admittedHost ??= host;
        continue;
      case 'repairing':
      case 'reroute-moved':
      case 'built':
      case 'abandoning':
      case 'abandoned':
        hostRefusal ??= `routing round ${roundId} host ${host} is ${state}`;
        continue;
    }
    assertNever(state);
  }
  const readMarker = dependencies.readRepairMarker ?? readRepairMarker;
  const marker = await readMarker(worktree, slug, { git });
  if (marker.kind === 'unreadable') {
    return { kind: 'refused', detail: `routing round ${roundId}: repair marker is unreadable` };
  }

  const listed = await git(['for-each-ref', '--format=%(refname)', `refs/conductor/${slug}/routes/`]);
  if (listed.exitCode !== 0) return { kind: 'refused', detail: `could not list routing rounds for ${slug}` };
  const roundIds = listed.stdout
    .split('\n')
    .filter(Boolean)
    .map((ref) => parseRoundId(ref.slice(`refs/conductor/${slug}/routes/`.length)))
    .filter((id): id is RoundId => id !== undefined)
    .sort((left, right) => Number(left.slice(1)) - Number(right.slice(1)));
  let survivor: StoredRouteRecord | undefined;
  for (const otherRoundId of roundIds) {
    if (otherRoundId === roundId) continue;
    const other = await readRecord(worktree, slug, otherRoundId, { git });
    if (other.kind !== 'record') {
      return {
        kind: 'refused',
        detail: `other routing round ${otherRoundId} is ${other.kind === 'absent' ? 'missing' : 'unreadable'}`,
      };
    }
    if (survivor === undefined && other.record.phase !== 'closed') survivor = other;
  }
  if (survivor === undefined) {
    if (hostRefusal !== undefined) return { kind: 'refused', detail: hostRefusal };
    if (marker.kind === 'marker' && marker.marker.roundId !== roundId) {
      return { kind: 'refused', detail: `routing round ${roundId}: marker holds ${marker.marker.roundId}` };
    }
    return {
      kind: 'leaf-return',
      stored,
      hosts: leafReturnHosts,
      ...(marker.kind === 'marker' ? { marker } : {}),
    };
  }

  if (hostRefusal !== undefined) return { kind: 'refused', detail: hostRefusal };
  if (admittedHost !== undefined)
    return { kind: 'refused', detail: `routing round ${roundId} host ${admittedHost} is admitted` };
  if (marker.kind === 'marker' && marker.marker.roundId === roundId) {
    return { kind: 'refused', detail: `routing round ${roundId}: marker holds ${roundId}` };
  }

  droppedHosts.sort((left, right) => left - right);
  const dropped = new Set(droppedHosts);
  return {
    kind: 'supersedable',
    stored,
    supersededBy: survivor.record.roundId,
    survivor,
    droppedHosts,
    findingIds: stored.record.items.filter((item) => dropped.has(item.host)).map((item) => item.findingId),
  };
}

/**
 * Reads the durable routing namespace without acquiring a lease or touching
 * feature state.  Listing first means one malformed record never hides the
 * rounds that remain useful to an operator.
 */
export async function describeRoutingRounds(
  worktree: string,
  slug: string,
  dependencies: DescribeRoutingRoundsDependencies = {},
): Promise<RoutingRoundsDescription> {
  const git = dependencies.git ?? makeGitRunner(worktree);
  const readRecord = dependencies.readRouteRecord ?? readRouteRecord;
  const readMarker = dependencies.readRepairMarker ?? readRepairMarker;
  let roundIds: RoundId[] = [];
  let listedReadable = true;
  try {
    const listed = await git(['for-each-ref', '--format=%(refname)', `refs/conductor/${slug}/routes/`]);
    if (listed.exitCode !== 0) {
      listedReadable = false;
    } else {
      roundIds = listed.stdout
        .split('\n')
        .filter(Boolean)
        .map((ref) => parseRoundId(ref.slice(`refs/conductor/${slug}/routes/`.length)))
        .filter((roundId): roundId is RoundId => roundId !== undefined)
        .sort((left, right) => Number(left.slice(1)) - Number(right.slice(1)));
    }
  } catch {
    listedReadable = false;
  }

  const rounds = await Promise.all(
    roundIds.map(async (roundId) => ({
      roundId,
      stored: await readRecord(worktree, slug, roundId, { git }),
    })),
  );
  const marker = await readMarker(worktree, slug, { git });
  const deferredCommits: { sha: string; roundId: RoundId; host: ChildId; owner: ChildId }[] = [];
  let deferredReadable = true;
  for (const { roundId, stored } of rounds) {
    if (stored.kind !== 'record') continue;
    for (const interval of Object.values(stored.record.deferred ?? {})) {
      const listed = await git(['rev-list', '--first-parent', `${interval.base}..${interval.tip}`]);
      if (listed.exitCode !== 0) {
        deferredReadable = false;
        continue;
      }
      for (const sha of listed.stdout.split('\n').filter(Boolean)) {
        deferredCommits.push({ sha, roundId, host: interval.host, owner: interval.owner });
      }
    }
  }
  return {
    rounds,
    deferredCommits,
    marker,
    readable:
      listedReadable &&
      deferredReadable &&
      rounds.every((round) => round.stored.kind === 'record') &&
      (marker.kind === 'absent' || marker.kind === 'marker'),
  };
}

function receiptState(receipt: { readonly settlementId?: string }): 'settled' | 'unsettled' {
  return receipt.settlementId === undefined ? 'unsettled' : 'settled';
}

function currentHost(record: Extract<ReadRouteRecordResult, { readonly kind: 'record' }>['record']): string {
  return Object.keys(record.hosts)[record.currentHostIndex] ?? 'unknown';
}

function wedges(slug: string, description: RoutingRoundsDescription): readonly string[] {
  if (description.marker.kind !== 'marker') return [];
  const marker = description.marker.marker;
  const active = new Set(['admitted', 'repairing', 'built', 'reroute-moved', 'abandoning', 'abandoned']);
  return description.rounds.flatMap(({ roundId, stored }) => {
    if (stored.kind !== 'record' || stored.record.phase !== 'open' || roundId === marker.roundId) return [];
    if (Object.values(stored.record.hosts).some((state) => active.has(state))) return [];
    const pending = Object.entries(stored.record.hosts).find(([, state]) => state === 'pending');
    // ai-conductor:session-command-context=operator-only
    return pending === undefined
      ? []
      : [
          `wedge: ${roundId} host ${pending[0]} pending unadmitted behind marker ${marker.roundId}; ai-conductor stack rounds --slug ${slug} --close ${roundId} --reason <text>`,
        ];
    // /ai-conductor:session-command-context
  });
}

/** Pure, human-readable projection of the read-only routing model. */
export function renderRoutingRounds(slug: string, description: RoutingRoundsDescription): string {
  if (description.rounds.length === 0 && description.marker.kind === 'absent') {
    return `Feature ${slug} has no routed rounds and no repair marker.`;
  }
  const lines = description.rounds.map(({ roundId, stored }) => {
    if (stored.kind === 'record') {
      const hosts = Object.entries(stored.record.hosts)
        .map(([host, state]) => `${host}:${state}`)
        .join(', ');
      return `${roundId} ${stored.record.kind} ${stored.record.phase} hosts ${hosts} current host ${currentHost(stored.record)} ${receiptState(stored.record.receipt)} outbox ${stored.record.outbox.length}`;
    }
    return `${roundId} ${stored.kind}${stored.kind === 'unreadable' && stored.blob !== undefined ? ` ${stored.blob}` : ''}`;
  });
  for (const commit of description.deferredCommits ?? []) {
    lines.push(`commit ${commit.sha} round ${commit.roundId} host ${commit.host} owner ${commit.owner}`);
  }
  switch (description.marker.kind) {
    case 'marker':
      lines.push(`repair marker: host ${description.marker.marker.host} round ${description.marker.marker.roundId}`);
      break;
    case 'absent':
      lines.push('repair marker: absent');
      break;
    case 'unreadable':
      lines.push(
        `repair marker: unreadable${description.marker.blob === undefined ? '' : ` ${description.marker.blob}`}`,
      );
      break;
  }
  lines.push(...wedges(slug, description));
  return lines.join('\n');
}

/**
 * Dispatch the operator-facing routed-rounds commands. Inspection deliberately
 * has no lease; the close path takes one only after all read-only refusals.
 */
export async function dispatchStackRoundsCommand(
  command: StackRoundsDispatch,
  deps: StackRoundsCliDeps = {},
): Promise<number> {
  const print = deps.print ?? ((message: string) => process.stderr.write(`${message}\n`));
  const cwd = deps.cwd ?? process.cwd();
  const root = await (deps.resolveMainRoot ?? resolveMainRepoRoot)(cwd);
  const worktree = await (
    deps.resolveWorktree ??
    ((slug) =>
      resolveCliFeatureWorktree(slug, {
        cwd,
        resolveMainRoot: deps.resolveMainRoot,
      }))
  )(command.slug);
  if (worktree === undefined) return refused(print, `feature '${command.slug}' is unavailable.`);

  const eligibility = await checkStackRoundsEligibility(worktree, command.slug, deps);
  if (eligibility.kind === 'refused') return refused(print, eligibility.detail);

  if (command.kind === 'stack-rounds-inspect') {
    const described = await describeRoutingRounds(worktree, command.slug, deps);
    print(renderRoutingRounds(command.slug, described));
    return described.readable ? 0 : 1;
  }

  const operator = await (deps.resolveOperator ?? resolveMachineOperatorIdentity)(root);
  if (!operator?.trim()) return refused(print, 'no approved operator identity is available.');
  const reason = command.reason.trim();
  if (!reason) return refused(print, 'a non-empty --reason is required.');
  const roundId = parseRoundId(command.roundId);
  if (roundId === undefined) return refused(print, `routing round id ${command.roundId} is invalid`);
  const checked = await (deps.checkSupersession ?? checkRoundSupersession)(worktree, command.slug, roundId, deps);
  if (checked.kind === 'refused') return refused(print, checked.detail);

  const acquired = await (deps.acquireLease ?? acquireFeatureDispatchLease)(root, command.slug, 'stack rounds --close');
  if (acquired.kind !== 'acquired') return refused(print, formatFeatureDispatchLeaseRefusal(acquired));
  try {
    const result = await (deps.supersede ?? supersedeRound)({
      worktree,
      slug: command.slug,
      checked,
      reason,
      operator: operator.trim(),
      ...(deps.git === undefined ? {} : { git: deps.git }),
    } as SupersedeRoundInput);
    if (result.kind === 'refused') return refused(print, result.detail);
    // ai-conductor:session-command-context=operator-only
    if (checked.kind === 'leaf-return') {
      print(
        `stack rounds: leaf return closed ${roundId}; closed hosts ${checked.hosts.join(', ') || 'none'}; reason ${reason}. Clear any HALT with ai-conductor halt clear before the daemon resumes.`,
      );
    } else {
      print(
        `stack rounds: closed ${roundId}; dropped hosts ${checked.droppedHosts.join(', ') || 'none'}; finding ids ${checked.findingIds.join(', ') || 'none'}; reason ${reason}. Clear any HALT with ai-conductor halt clear before the daemon resumes.`,
      );
    }
    // /ai-conductor:session-command-context
    return 0;
  } catch (error) {
    return refused(print, error instanceof Error ? error.message : String(error));
  } finally {
    const released = await acquired.lease.release();
    if (!released.ok) print(`stack rounds: refused — ${released.message}`);
  }
}
