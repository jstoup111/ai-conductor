import { createHash } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { ConductorEventEmitter } from '../conductor-event-emitter.js';
import { resolveFeaturePlanPath } from '../artifacts.js';
import { checkStepCompletion, type CompletionContext } from '../artifacts.js';
import { writeFrozenBlocks } from '../remediation-append.js';
import { admitRoutedObligation, restageExistingRemediationTaskStatuses } from '../repair-restage.js';
import { seedTaskStatus } from '../task-seed.js';
import { parseCommitSha, type CommitSha } from '../restack/restack-types.js';
import { createRoutedConductStateStore } from '../conduct-state-store.js';
import type { ChildId } from '../child-context.js';
import { childBranchFor, leafBranchFor } from '../feature-branch-identity.js';
import { makeGitRunner, type GitRunner } from '../rebase.js';
import { switchToChild, type ActiveChildLifecycleTarget } from '../child-lifecycle.js';
import type { StateMutation } from '../conduct-state-store.js';
import { readRestackJournal } from '../restack/restack-journal.js';
import { grantRoutedRepairCredit } from './round-receipt.js';
import { resolveGitRef } from './git-ref-resolver.js';
import {
  readRepairMarker,
  readRevalidationQueue,
  readRouteRecord,
  routingFenceOpen,
  transitionHost,
  writeRoutingTransaction,
} from './route-record-store.js';
import { closureRefFor } from './routing-refs.js';
import { redRefFor } from './routing-refs.js';
import {
  parseRoutedAcceptanceRunContract,
  parseRoutedRedRecord,
  type RoutedAcceptanceRunContract,
} from './red-record.js';
import {
  assertNever,
  isDerivedAlreadyCompleteHost,
  type RouteRecord,
  type RouteExecution,
  type RoutedObligation,
  type RoundId,
} from './route-types.js';
import type { ConductState } from '../../types/state.js';
import type { StepName } from '../../types/steps.js';
import { SHIP_VALIDATOR_STEPS } from '../steps.js';

export type EnterHostRegionResult =
  | { readonly kind: 'entered'; readonly pinnedBase: CommitSha }
  | { readonly kind: 'resume'; readonly pinnedBase: CommitSha }
  /** The audit route has no runnable host-local BUILD work. */
  | { readonly kind: 'derived-already-complete'; readonly detail: string }
  | { readonly kind: 'halted'; readonly detail: string }
  | { readonly kind: 'refused'; readonly detail: string };

export interface EnterHostRegionInput {
  readonly worktree: string;
  readonly slug: string;
  readonly roundId: RoundId;
  readonly host: ChildId;
  readonly emitter: ConductorEventEmitter;
  /** The conductor-resolved plan path; direct callers may use feature resolution. */
  readonly planPath?: string;
  /** Freshness/configuration context for the host-local BUILD completion check. */
  readonly completionContext?: CompletionContext;
  /** Injectable completion boundary for the host-entry no-op decision. */
  readonly checkCompletion?: typeof checkStepCompletion;
  readonly git?: GitRunner;
}

export interface VerifyGreenAcceptanceInput {
  readonly worktree: string;
  readonly slug: string;
  readonly roundId: RoundId;
  readonly host: ChildId;
  readonly exec: (command: string, cwd: string) => Promise<unknown>;
  readonly git?: GitRunner;
}

export type VerifyGreenAcceptanceResult =
  { readonly kind: 'verified'; readonly headSha: string } | { readonly kind: 'refused'; readonly reason: string };

const VERIFY_GREEN_RECORD = 'acceptance-verify-green.json';

/** Directory, below a `.pipeline` evidence root, that holds captured validator edits. */
export const FALLBACK_VALIDATOR_HANDOFF_DIRECTORY = 'fallback-validator-handoffs';
const FALLBACK_VALIDATOR_RECOVERY_DIRECTORY = 'fallback-validator-recovery';
/** Route-record finding identity that binds one captured handoff to its routed BUILD owner. */
export const FALLBACK_VALIDATOR_HANDOFF_FINDING_PREFIX = 'ship-validator-handoff:';
const FALLBACK_VALIDATOR_HANDOFF_VERSION = 2;
const HANDOFF_TRANSITION_ORDER = ['committed', 'staged', 'unstaged'] as const;
type HandoffTransitionKind = (typeof HANDOFF_TRANSITION_ORDER)[number];
/** Validator-owned runtime output is never product input for BUILD. */
/**
 * Non-product paths a validator may create while it runs. Keep this list
 * deliberately small: an ignored path is otherwise an ambiguous product
 * addition and must reach BUILD rather than disappearing with the checkout.
 */
export const DECLARED_VALIDATOR_RUNTIME_PATHS = ['.pipeline', '.daemon', '.cache', '.validator-runtime'] as const;

/**
 * The durable content of one fallback validator's product edits.  It holds
 * content only: who must apply it is the route record's decision, and what
 * happened to it is reported on the event spine.
 */
export interface FallbackValidatorHandoff {
  readonly version: typeof FALLBACK_VALIDATOR_HANDOFF_VERSION;
  readonly id: string;
  readonly step: StepName;
  /** The dispatch revision every transition replays from. */
  readonly revision: string;
  /** Base64 `git diff --binary` bytes, replayed in order from `revision`. */
  readonly transitions: readonly { readonly kind: HandoffTransitionKind; readonly patch: string }[];
  /** Untracked entries, which no Git transition carries. */
  readonly additions: readonly (
    | { readonly path: string; readonly type: 'file'; readonly mode: number; readonly bytes: string }
    | { readonly path: string; readonly type: 'symlink'; readonly target: string }
  )[];
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBase64(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value);
}

function isHandoffPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.startsWith('/') &&
    !value.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  );
}

/** A handoff id is also a file name and a route finding suffix. */
export function isFallbackValidatorHandoffId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

/**
 * The one reader of an on-disk handoff.  Every consumer goes through it, so a
 * null, incomplete or mismatched record is malformed everywhere and can never
 * be delivered or acknowledged.
 */
export function parseFallbackValidatorHandoff(
  raw: string,
  expectedId: string,
):
  | { readonly kind: 'valid'; readonly handoff: FallbackValidatorHandoff }
  | { readonly kind: 'malformed'; readonly detail: string } {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { kind: 'malformed', detail: 'is not JSON' };
  }
  if (!isRecordValue(value)) return { kind: 'malformed', detail: 'is not an object' };
  if (value.version !== FALLBACK_VALIDATOR_HANDOFF_VERSION)
    return { kind: 'malformed', detail: 'has an unsupported version' };
  if (!isFallbackValidatorHandoffId(value.id) || value.id !== expectedId) {
    return { kind: 'malformed', detail: 'does not carry its own repair identity' };
  }
  if (!SHIP_VALIDATOR_STEPS.has(value.step as StepName)) {
    return { kind: 'malformed', detail: 'names no SHIP validator' };
  }
  if (typeof value.revision !== 'string' || !parseCommitSha(value.revision)) {
    return { kind: 'malformed', detail: 'has no dispatch revision' };
  }
  if (!Array.isArray(value.transitions)) return { kind: 'malformed', detail: 'has no patches' };
  let previous = -1;
  for (const transition of value.transitions as unknown[]) {
    if (!isRecordValue(transition)) return { kind: 'malformed', detail: 'has an invalid patch' };
    const order = HANDOFF_TRANSITION_ORDER.indexOf(transition.kind as HandoffTransitionKind);
    if (order <= previous || !isBase64(transition.patch) || transition.patch.length === 0) {
      return { kind: 'malformed', detail: 'has an invalid patch' };
    }
    previous = order;
  }
  if (!Array.isArray(value.additions)) return { kind: 'malformed', detail: 'has no additions' };
  for (const addition of value.additions as unknown[]) {
    if (!isRecordValue(addition) || !isHandoffPath(addition.path)) {
      return { kind: 'malformed', detail: 'has an invalid addition' };
    }
    const valid =
      addition.type === 'file'
        ? Number.isInteger(addition.mode) && isBase64(addition.bytes)
        : addition.type === 'symlink' && typeof addition.target === 'string' && addition.target.length > 0;
    if (!valid) return { kind: 'malformed', detail: 'has an invalid addition' };
  }
  if (value.transitions.length === 0 && value.additions.length === 0) {
    return { kind: 'malformed', detail: 'carries no edits' };
  }
  return { kind: 'valid', handoff: value as unknown as FallbackValidatorHandoff };
}

async function gitOrThrow(git: GitRunner, args: string[], purpose: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const result = await git(args, env === undefined ? undefined : { env });
  if (result.exitCode !== 0) {
    throw new Error(
      `cannot ${purpose}: git ${args[0]} exited ${result.exitCode}${result.stderr ? ` — ${result.stderr.trim()}` : ''}`,
    );
  }
  return result.stdout;
}

async function writeDurably(path: string, raw: string): Promise<void> {
  const temporary = `${path}.tmp`;
  await writeFile(temporary, raw);
  await rename(temporary, path);
  if ((await readFile(path, 'utf8')) !== raw) throw new Error(`${path} was not durably written`);
}

/**
 * A fallback validator is allowed to change its detached checkout.  Before
 * that checkout can be removed, retain its exact delta from the dispatch
 * revision in the feature worktree's durable evidence area.
 *
 * The delta is three ordered Git transitions (dispatch revision → HEAD →
 * index → working tree) plus the untracked entries.  Git writes each patch to
 * a file itself, so its bytes are exact.  The capture counts only once the
 * patches are proven to replay from the dispatch revision to the checkout's
 * own trees.  Any failed query throws: the caller then keeps the checkout,
 * which is still the only copy.
 */
export async function captureFallbackValidatorHandoff(input: {
  readonly fallbackRoot: string;
  readonly evidenceRoot: string;
  readonly id: string;
  readonly revision: string;
  readonly step: StepName;
  readonly git: GitRunner;
  /** Engine-provisioned project inputs in the checkout; never validator edits. */
  readonly provisionedPaths?: readonly string[];
  readonly emitter?: ConductorEventEmitter;
}): Promise<{ readonly kind: 'empty' } | { readonly kind: 'captured'; readonly path: string }> {
  if (!isFallbackValidatorHandoffId(input.id)) throw new Error(`invalid fallback handoff id ${input.id}`);
  const destination = join(input.evidenceRoot, FALLBACK_VALIDATOR_HANDOFF_DIRECTORY);
  const scratch = join(destination, `.capture-${input.id}`);
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch, { recursive: true });
  try {
    const git = input.git;
    const diff = ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-renames'];
    const patchFile = (kind: HandoffTransitionKind): string => join(scratch, `${kind}.patch`);
    await gitOrThrow(
      git,
      [...diff, `--output=${patchFile('committed')}`, input.revision, 'HEAD'],
      'capture committed validator edits',
    );
    await gitOrThrow(
      git,
      [...diff, `--output=${patchFile('staged')}`, '--cached', 'HEAD'],
      'capture staged validator edits',
    );
    await gitOrThrow(git, [...diff, `--output=${patchFile('unstaged')}`], 'capture unstaged validator edits');
    // `--ignored` is deliberate. A validator can create a source/config file
    // matching a project's broad ignore rule; losing it before BUILD sees it
    // is worse than preserving an ambiguous addition. Provisioned dependency
    // trees and declared runtime output remain the only exclusions.
    const untracked = await gitOrThrow(
      git,
      ['ls-files', '--others', '--exclude-standard', '-z'],
      'list untracked validator additions',
    );
    const ignored = await gitOrThrow(
      git,
      ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'],
      'list ignored validator additions',
    );

    // The trees the checkout itself holds at each stage.  An index copy keeps
    // the working-tree probe from touching the validator's real index.
    const headTree = (await gitOrThrow(git, ['rev-parse', 'HEAD^{tree}'], 'resolve the fallback HEAD tree')).trim();
    const indexPath = resolve(
      input.fallbackRoot,
      (await gitOrThrow(git, ['rev-parse', '--git-path', 'index'], 'locate the fallback index')).trim(),
    );
    const worktreeIndex = join(scratch, 'worktree-index');
    await copyFile(indexPath, worktreeIndex);
    const indexTree = (
      await gitOrThrow(git, ['write-tree'], 'resolve the fallback index tree', { GIT_INDEX_FILE: worktreeIndex })
    ).trim();
    await gitOrThrow(git, ['add', '-u'], 'resolve the fallback working tree', { GIT_INDEX_FILE: worktreeIndex });
    const worktreeTree = (
      await gitOrThrow(git, ['write-tree'], 'resolve the fallback working tree', { GIT_INDEX_FILE: worktreeIndex })
    ).trim();

    // Replay from the dispatch revision in a scratch index.  A patch that Git
    // cannot apply, or that lands on a different tree, is not a recoverable copy.
    const replayIndex = join(scratch, 'replay-index');
    const replayEnv = { GIT_INDEX_FILE: replayIndex };
    await gitOrThrow(git, ['read-tree', input.revision], 'replay from the dispatch revision', replayEnv);
    const transitions: { kind: HandoffTransitionKind; patch: string }[] = [];
    for (const [kind, expected] of [
      ['committed', headTree],
      ['staged', indexTree],
      ['unstaged', worktreeTree],
    ] as const) {
      const bytes = await readFile(patchFile(kind));
      if (bytes.length > 0) {
        await gitOrThrow(git, ['apply', '--cached', patchFile(kind)], `replay ${kind} validator edits`, replayEnv);
        transitions.push({ kind, patch: bytes.toString('base64') });
      }
      const replayed = (await gitOrThrow(git, ['write-tree'], `verify ${kind} validator edits`, replayEnv)).trim();
      if (replayed !== expected) {
        throw new Error(`captured ${kind} validator edits replay to ${replayed}, not the checkout's ${expected}`);
      }
    }

    const additions: FallbackValidatorHandoff['additions'][number][] = [];
    for (const path of [...new Set([...untracked.split('\0'), ...ignored.split('\0')])].sort()) {
      if (!path) continue;
      if (DECLARED_VALIDATOR_RUNTIME_PATHS.some((root) => path === root || path.startsWith(`${root}/`))) continue;
      if (input.provisionedPaths?.some((root) => path === root || path.startsWith(`${root}/`))) continue;
      const absolute = join(input.fallbackRoot, path);
      // lstat, never stat: a link is captured as a link, dangling or not.
      const details = await lstat(absolute);
      if (details.isSymbolicLink()) {
        additions.push({ path, type: 'symlink', target: await readlink(absolute) });
      } else if (details.isFile()) {
        additions.push({
          path,
          type: 'file',
          mode: details.mode & 0o777,
          bytes: (await readFile(absolute)).toString('base64'),
        });
      } else {
        throw new Error(`untracked validator addition ${path} is neither a file nor a symlink`);
      }
    }
    if (transitions.length === 0 && additions.length === 0) return { kind: 'empty' };

    const handoff: FallbackValidatorHandoff = {
      version: FALLBACK_VALIDATOR_HANDOFF_VERSION,
      id: input.id,
      step: input.step,
      revision: input.revision,
      transitions,
      additions,
    };
    const raw = JSON.stringify(handoff) + '\n';
    if (parseFallbackValidatorHandoff(raw, input.id).kind !== 'valid') {
      throw new Error(`captured fallback handoff ${input.id} does not satisfy its own contract`);
    }
    const path = join(destination, `${input.id}.json`);
    await writeDurably(path, raw);
    await input.emitter?.emit({
      type: 'ship_validator_handoff',
      phase: 'captured',
      step: input.step,
      handoffId: input.id,
      revision: input.revision,
      transitions: transitions.map((transition) => transition.kind),
      additions: additions.length,
    });
    return { kind: 'captured', path };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Allocates the dispatch-owned checkout an unprotected SHIP validator runs in:
 * a detached worktree at the dispatch revision, so a validator commit moves
 * no shared branch, with only the validator's evidence destination linked
 * back to the feature worktree.
 *
 * `settle` captures the checkout's edits and throws when it cannot prove a
 * durable copy.  `release` removes and deregisters this checkout and nothing
 * else; the caller invokes it only after `settle` resolved.
 */
export async function prepareShipValidatorFallbackCheckout(input: {
  readonly worktree: string;
  readonly step: StepName;
  readonly providerKey: string;
  readonly runId: string;
  readonly attempt: number;
  /** Distinguishes concurrent checkouts of one dispatch; a UUID in production. */
  readonly nonce: string;
  readonly emitter?: ConductorEventEmitter;
  readonly git?: GitRunner;
  readonly gitFor?: (cwd: string) => GitRunner;
}): Promise<{
  readonly cwd: string;
  readonly handoffId: string;
  readonly revision: string;
  settle(): Promise<void>;
  release(): Promise<void>;
}> {
  const git = input.git ?? makeGitRunner(input.worktree);
  const segment = (value: string): string => value.replace(/[^A-Za-z0-9._-]/g, '_');
  const fallbackRoot = join(
    input.worktree,
    '.daemon',
    'fallback-validators',
    segment(input.runId),
    String(input.attempt),
    input.step,
    `${segment(input.providerKey)}-${segment(input.nonce)}`,
  );
  const revision = (
    await gitOrThrow(git, ['rev-parse', '--verify', 'HEAD^{commit}'], 'resolve the dispatch revision')
  ).trim();
  if (!parseCommitSha(revision))
    throw new Error('cannot provision a SHIP validator fallback without a dispatch revision');
  await mkdir(dirname(fallbackRoot), { recursive: true });
  await gitOrThrow(git, ['worktree', 'add', '--detach', fallbackRoot, revision], 'create the fallback checkout');
  const release = async (): Promise<void> => {
    await gitOrThrow(git, ['worktree', 'remove', '--force', fallbackRoot], 'remove the fallback checkout');
  };
  const evidenceRoot = join(input.worktree, '.pipeline');
  const fallbackGit = (input.gitFor ?? makeGitRunner)(fallbackRoot);
  const provisionedPaths: string[] = [];
  try {
    // Validators own evidence below .pipeline; link only that destination
    // back to the feature worktree.  Where the project tracks files there,
    // the checkout's own index stops comparing them with the working tree, so
    // the link is never mistaken for a product edit.
    const trackedEvidence = (
      await gitOrThrow(fallbackGit, ['ls-files', '-z', '--', '.pipeline'], 'list tracked validator evidence')
    )
      .split('\0')
      .filter((path) => path.length > 0);
    if (trackedEvidence.length > 0) {
      await gitOrThrow(
        fallbackGit,
        ['update-index', '--skip-worktree', '--', ...trackedEvidence],
        'detach tracked validator evidence',
      );
      await rm(join(fallbackRoot, '.pipeline'), { recursive: true, force: true });
    }
    await mkdir(evidenceRoot, { recursive: true });
    await symlink(evidenceRoot, join(fallbackRoot, '.pipeline'), 'dir');
    // Installed dependency trees are ignored, so the checkout has none.  Link
    // the feature worktree's so the validator can run the project's own tools.
    const ignored = await gitOrThrow(
      git,
      ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
      'list ignored project inputs',
    );
    for (const entry of ignored.split('\0')) {
      const path = entry.endsWith('/') ? entry.slice(0, -1) : entry;
      if (basename(path) !== 'node_modules') continue;
      await mkdir(dirname(join(fallbackRoot, path)), { recursive: true });
      await symlink(join(input.worktree, path), join(fallbackRoot, path), 'dir');
      provisionedPaths.push(path);
    }
  } catch (error) {
    // Nothing has run in it yet, so there is nothing to preserve.
    await release().catch(() => undefined);
    throw error;
  }
  const id = segment(`${input.runId}-${input.attempt}-${input.step}-${input.nonce}`);
  // Persist before returning the launch descriptor: if the process dies or
  // capture fails, this is enough to recapture the exact retained checkout
  // under its original handoff identity after restart.
  const recoveryPath = join(evidenceRoot, FALLBACK_VALIDATOR_RECOVERY_DIRECTORY, `${id}.json`);
  await mkdir(dirname(recoveryPath), { recursive: true });
  await writeDurably(
    recoveryPath,
    JSON.stringify({ id, revision, step: input.step, checkout: fallbackRoot, provisionedPaths }) + '\n',
  );
  return {
    cwd: fallbackRoot,
    handoffId: id,
    revision,
    settle: async () => {
      await captureFallbackValidatorHandoff({
        fallbackRoot,
        evidenceRoot,
        id,
        revision,
        step: input.step,
        git: fallbackGit,
        provisionedPaths,
        ...(input.emitter === undefined ? {} : { emitter: input.emitter }),
      });
      await unlink(recoveryPath).catch(() => undefined);
    },
    release,
  };
}

/** Recover retained fallback checkouts before a validator is retried or SHIP advances. */
export async function recoverRetainedFallbackValidatorHandoffs(
  worktree: string,
): Promise<
  | { readonly kind: 'recovered'; readonly ids: readonly string[] }
  | { readonly kind: 'blocked'; readonly checkout: string; readonly detail: string }
> {
  const directory = join(worktree, '.pipeline', FALLBACK_VALIDATOR_RECOVERY_DIRECTORY);
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => name.endsWith('.json')).sort();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'recovered', ids: [] };
    return { kind: 'blocked', checkout: directory, detail: String(error) };
  }
  const recovered: string[] = [];
  for (const name of names) {
    let record: { id?: unknown; revision?: unknown; step?: unknown; checkout?: unknown; provisionedPaths?: unknown };
    try {
      record = JSON.parse(await readFile(join(directory, name), 'utf8'));
    } catch (error) {
      return {
        kind: 'blocked',
        checkout: join(directory, name),
        detail: `recovery record is unreadable: ${String(error)}`,
      };
    }
    if (
      !isFallbackValidatorHandoffId(record.id) ||
      typeof record.revision !== 'string' ||
      !parseCommitSha(record.revision) ||
      !SHIP_VALIDATOR_STEPS.has(record.step as StepName) ||
      typeof record.checkout !== 'string' ||
      !Array.isArray(record.provisionedPaths) ||
      !record.provisionedPaths.every((path) => typeof path === 'string')
    ) {
      return {
        kind: 'blocked',
        checkout: String(record.checkout ?? join(directory, name)),
        detail: 'recovery record is malformed',
      };
    }
    try {
      const result = await captureFallbackValidatorHandoff({
        fallbackRoot: record.checkout,
        evidenceRoot: join(worktree, '.pipeline'),
        id: record.id,
        revision: record.revision,
        step: record.step as StepName,
        git: makeGitRunner(record.checkout),
        provisionedPaths: record.provisionedPaths as string[],
      });
      // Empty and captured checkouts are safe to release; retain failures.
      await makeGitRunner(worktree)(['worktree', 'remove', '--force', record.checkout]);
      await unlink(join(directory, name));
      recovered.push(record.id);
      void result;
    } catch (error) {
      return {
        kind: 'blocked',
        checkout: record.checkout,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return { kind: 'recovered', ids: recovered };
}

async function readHandoffDirectory(directory: string): Promise<
  | {
      readonly kind: 'listed';
      readonly entries: readonly {
        readonly id: string;
        readonly step: StepName;
        readonly path: string;
        readonly raw: string;
      }[];
    }
  | { readonly kind: 'refused'; readonly detail: string }
> {
  let names: string[];
  try {
    names = (await readdir(directory)).filter((entry) => entry.endsWith('.json')).sort();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'listed', entries: [] };
    return {
      kind: 'refused',
      detail: `cannot read fallback handoffs: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const entries: { id: string; step: StepName; path: string; raw: string }[] = [];
  for (const name of names) {
    const id = name.slice(0, -'.json'.length);
    const path = join(directory, name);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      return { kind: 'refused', detail: `fallback handoff ${name} is unreadable` };
    }
    const parsed = parseFallbackValidatorHandoff(raw, id);
    if (parsed.kind === 'malformed') {
      return { kind: 'refused', detail: `fallback handoff ${name} is malformed: it ${parsed.detail}` };
    }
    entries.push({ id, step: parsed.handoff.step, path, raw });
  }
  return { kind: 'listed', entries };
}

function pendingHandoffDirectory(worktree: string): string {
  return join(worktree, '.pipeline', FALLBACK_VALIDATOR_HANDOFF_DIRECTORY);
}

/** Where a BUILD owner reads the handoffs it must apply: its child and round, or the flat feature. */
export function fallbackValidatorHandoffInbox(
  worktree: string,
  owner: { readonly host: ChildId; readonly roundId: RoundId } | undefined,
): string {
  return owner === undefined
    ? join(pendingHandoffDirectory(worktree), 'build-inbox')
    : join(
        worktree,
        '.pipeline',
        'children',
        String(owner.host),
        FALLBACK_VALIDATOR_HANDOFF_DIRECTORY,
        String(owner.roundId),
      );
}

/** Captured validator edits that no BUILD owner has received yet. */
export async function pendingFallbackValidatorHandoffs(
  worktree: string,
): Promise<
  | { readonly kind: 'listed'; readonly handoffs: readonly { readonly id: string; readonly step: StepName }[] }
  | { readonly kind: 'refused'; readonly detail: string }
> {
  const listed = await readHandoffDirectory(pendingHandoffDirectory(worktree));
  return listed.kind === 'refused'
    ? listed
    : { kind: 'listed', handoffs: listed.entries.map((entry) => ({ id: entry.id, step: entry.step })) };
}

/** The handoffs a BUILD owner currently holds, as paths it can be told to apply. */
export async function heldFallbackValidatorHandoffs(
  worktree: string,
  owner: { readonly host: ChildId; readonly roundId: RoundId } | undefined,
): Promise<
  { readonly kind: 'listed'; readonly paths: readonly string[] } | { readonly kind: 'refused'; readonly detail: string }
> {
  const listed = await readHandoffDirectory(fallbackValidatorHandoffInbox(worktree, owner));
  return listed.kind === 'refused' ? listed : { kind: 'listed', paths: listed.entries.map((entry) => entry.path) };
}

/** The handoff ids a route record binds to one of its hosts. */
export function routedFallbackValidatorHandoffIds(record: RouteRecord, host: ChildId): string[] {
  return record.items
    .filter((item) => item.host === host && item.findingId.startsWith(FALLBACK_VALIDATOR_HANDOFF_FINDING_PREFIX))
    .map((item) => item.findingId.slice(FALLBACK_VALIDATOR_HANDOFF_FINDING_PREFIX.length))
    .sort();
}

/**
 * Moves captured validator edits to the BUILD owner that must apply them.
 *
 * Ownership is not recorded here.  A routed owner is the host its route
 * record binds the handoff to, in that record's round; the flat feature is
 * its own owner.  The pending copy is released only after the owner holds a
 * verified identical copy, so an interrupted delivery repeats harmlessly and
 * a completed one is never repeated.  Delivery is reported on the event spine.
 */
export async function deliverFallbackValidatorHandoffs(input: {
  readonly worktree: string;
  /** The exact handoffs this owner is entitled to; anything else stays pending. */
  readonly ids: readonly string[];
  readonly owner: { readonly host: ChildId; readonly roundId: RoundId } | undefined;
  readonly emitter?: ConductorEventEmitter;
}): Promise<
  | { readonly kind: 'delivered'; readonly ids: readonly string[] }
  | { readonly kind: 'refused'; readonly detail: string }
> {
  if (input.ids.length === 0) return { kind: 'delivered', ids: [] };
  const pending = await readHandoffDirectory(pendingHandoffDirectory(input.worktree));
  if (pending.kind === 'refused') return pending;
  const inbox = fallbackValidatorHandoffInbox(input.worktree, input.owner);
  const held = await readHandoffDirectory(inbox);
  if (held.kind === 'refused') return held;
  const ownerLabel = input.owner === undefined ? 'the feature BUILD' : `routed owner ${input.owner.host}`;
  const delivered: string[] = [];
  for (const id of [...new Set(input.ids)].sort()) {
    const source = pending.entries.find((entry) => entry.id === id);
    const existing = held.entries.find((entry) => entry.id === id);
    if (source === undefined) {
      // Already delivered by an earlier, completed entry; never deliver twice.
      if (existing !== undefined) continue;
      return { kind: 'refused', detail: `fallback handoff ${id} bound to ${ownerLabel} has no durable copy` };
    }
    if (existing !== undefined && existing.raw !== source.raw) {
      return { kind: 'refused', detail: `fallback handoff ${id} conflicts with the copy held by ${ownerLabel}` };
    }
    try {
      if (existing === undefined) {
        await mkdir(inbox, { recursive: true });
        await writeDurably(join(inbox, `${id}.json`), source.raw);
      }
      await rm(source.path);
    } catch (error) {
      return {
        kind: 'refused',
        detail: `fallback handoff ${id} was not durably delivered: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    await input.emitter?.emit(
      input.owner === undefined
        ? { type: 'ship_validator_handoff', phase: 'delivered', handoffId: id }
        : {
            type: 'ship_validator_handoff',
            phase: 'delivered',
            handoffId: id,
            host: input.owner.host,
            roundId: input.owner.roundId,
          },
    );
    delivered.push(id);
  }
  return { kind: 'delivered', ids: delivered };
}

/**
 * The flat feature BUILD has finished with the handoffs it held.  Retire them
 * so a later BUILD is never told to apply the same edits again.
 */
export async function retireFlatFallbackValidatorHandoffs(worktree: string): Promise<void> {
  const inbox = fallbackValidatorHandoffInbox(worktree, undefined);
  let names: string[];
  try {
    names = (await readdir(inbox)).filter((entry) => entry.endsWith('.json'));
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (names.length === 0) return;
  const applied = join(pendingHandoffDirectory(worktree), 'applied');
  await mkdir(applied, { recursive: true });
  for (const name of names) await rename(join(inbox, name), join(applied, name));
}

async function redMarkerDigestRefusal(
  marker: string | undefined,
  ref: string,
  refExitCode: number,
  refSha: string,
  git: GitRunner,
  host: ChildId,
): Promise<string | undefined> {
  if (marker === undefined || refExitCode === 1) return undefined;
  const parsed = JSON.parse(marker) as Record<string, unknown>;
  if (!Array.isArray(parsed.failingTests) || typeof parsed.intentRationale !== 'string') return undefined;
  const blob = await git(['cat-file', '-p', refSha.trim()]);
  const digest = createHash('sha256').update(marker, 'utf8').digest('hex');
  return blob.exitCode === 0 && parseRoutedRedRecord(blob.stdout)?.digest === digest
    ? undefined
    : `child ${host} RED marker digest differs from ${ref}`;
}

async function durableRedContract(
  git: GitRunner,
  slug: string,
  host: ChildId,
): Promise<RoutedAcceptanceRunContract | undefined> {
  const ref = redRefFor(slug, host);
  const resolved = await git(['rev-parse', '-q', '--verify', ref]);
  if (resolved.exitCode !== 0) return undefined;
  const blob = await git(['cat-file', '-p', resolved.stdout.trim()]);
  return blob.exitCode === 0 ? parseRoutedRedRecord(blob.stdout)?.contract : undefined;
}

/**
 * Re-runs an already-closed routed child's recorded acceptance contract.  It
 * intentionally does not create or heal RED evidence: a routed repair proves
 * its own current green result, while the retained RED marker is only an
 * optional integrity comparison with the close-time ref.
 */
export async function verifyGreenAcceptance(input: VerifyGreenAcceptanceInput): Promise<VerifyGreenAcceptanceResult> {
  const git = input.git ?? makeGitRunner(input.worktree);
  const childDir = join(input.worktree, '.pipeline', 'children', String(input.host));
  const recordPath = join(childDir, VERIFY_GREEN_RECORD);
  let contract: RoutedAcceptanceRunContract | undefined;
  try {
    contract = parseRoutedAcceptanceRunContract(
      JSON.parse(await readFile(join(childDir, 'acceptance-specs-run.json'), 'utf8')),
    );
  } catch {
    // The worktree overlay is disposable; the close-time red ref retains the
    // executable pair needed after recreation.
  }
  if (contract === undefined) {
    try {
      contract = await durableRedContract(git, input.slug, input.host);
    } catch {
      return { kind: 'refused', reason: `child ${input.host} acceptance run contract is missing or invalid` };
    }
  }
  if (contract === undefined) {
    // A disposition-only child closed with no acceptance run: every criterion
    // is proven below this layer, so there is nothing to re-run.  Only the
    // close-time digest can vouch for the marker, so it must match exactly.
    const verified = await dispositionOnlyVerified(childDir, git, input.slug, input.host);
    if (verified) return recordVerifiedGreen(git, childDir, recordPath, input);
    return { kind: 'refused', reason: `child ${input.host} acceptance run contract is missing command or cwd` };
  }
  let observed: Record<string, unknown>;
  try {
    const value = await input.exec(contract.command, resolve(input.worktree, contract.cwd));
    observed =
      typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch (error) {
    return {
      kind: 'refused',
      reason: `child ${input.host} verify-green execution failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const executed = observed.executed;
  const passed = observed.passed;
  const failed = observed.failed;
  const skipped = observed.skipped;
  const errors = observed.errors;
  if (!(
    typeof executed === 'number' &&
    executed >= 1 &&
    typeof passed === 'number' &&
    passed === executed &&
    failed === 0 &&
    skipped === 0 &&
    errors === 0
  )) {
    return {
      kind: 'refused',
      reason: `child ${input.host} verify-green requires every spec to pass (executed >= 1, failed/skipped/errors == 0)`,
    };
  }
  let marker: string | undefined;
  try {
    marker = await readFile(join(childDir, 'acceptance-specs-red.json'), 'utf8');
  } catch {
    /* legacy marker is optional */
  }
  try {
    const ref = redRefFor(input.slug, input.host);
    const refResult = await git(['rev-parse', '-q', '--verify', ref]);
    if (refResult.exitCode !== 0 && refResult.exitCode !== 1) {
      return { kind: 'refused', reason: `cannot resolve ${ref}` };
    }
    const refusal = await redMarkerDigestRefusal(marker, ref, refResult.exitCode, refResult.stdout, git, input.host);
    if (refusal !== undefined) return { kind: 'refused', reason: refusal };
  } catch {
    return { kind: 'refused', reason: `child ${input.host} RED marker or ref is invalid` };
  }
  return recordVerifiedGreen(git, childDir, recordPath, input);
}

async function dispositionOnlyVerified(
  childDir: string,
  git: GitRunner,
  slug: string,
  host: ChildId,
): Promise<boolean> {
  try {
    const marker = await readFile(join(childDir, 'acceptance-specs-red.json'), 'utf8');
    if ((JSON.parse(marker) as Record<string, unknown>).outcome !== 'disposition-only') return false;
    const ref = await git(['rev-parse', '-q', '--verify', redRefFor(slug, host)]);
    if (ref.exitCode !== 0) return false;
    const blob = await git(['cat-file', '-p', ref.stdout.trim()]);
    const digest = createHash('sha256').update(marker, 'utf8').digest('hex');
    return blob.exitCode === 0 && parseRoutedRedRecord(blob.stdout)?.digest === digest;
  } catch {
    return false;
  }
}

async function recordVerifiedGreen(
  git: GitRunner,
  childDir: string,
  recordPath: string,
  input: VerifyGreenAcceptanceInput,
): Promise<VerifyGreenAcceptanceResult> {
  const resolvedHead = await resolveGitRef(git, 'HEAD');
  if (typeof resolvedHead !== 'string')
    return { kind: 'refused', reason: `cannot resolve child ${input.host} host tip for verify-green` };
  const head = resolvedHead;
  await mkdir(childDir, { recursive: true });
  await writeFile(
    recordPath,
    JSON.stringify({ roundId: input.roundId, host: input.host, headSha: head, done: true }) + '\n',
  );
  return { kind: 'verified', headSha: head };
}

function terminalJournal(journal: Awaited<ReturnType<typeof readRestackJournal>>): boolean {
  return routingFenceOpen(journal);
}

export async function resolveHostEntryTarget(
  git: GitRunner,
  slug: string,
  host: ChildId,
  execution: RouteExecution = 'host',
): Promise<
  | { readonly target: ActiveChildLifecycleTarget; readonly pinnedBase: CommitSha; readonly tree: CommitSha }
  | { readonly detail: string }
> {
  let closure: CommitSha | undefined;
  try {
    const result = await git(['rev-parse', '-q', '--verify', closureRefFor(slug, host)]);
    if (result.exitCode === 0) {
      closure = parseCommitSha(result.stdout.trim());
      if (!closure) return { detail: `cannot parse host ${host} closure` };
    } else if (result.exitCode !== 1) {
      return { detail: `cannot resolve host ${host} closure` };
    }
  } catch {
    return { detail: `cannot resolve host ${host} closure` };
  }
  // Execution selects the checkout branch; it must not rewrite the host's
  // logical leaf identity.  Region/gate ownership remains with this host.
  const isLeaf = closure === undefined;
  const resolvedBase =
    execution === 'leaf'
      ? await resolveGitRef(git, `refs/heads/${leafBranchFor(slug)}`)
      : (closure ?? (await resolveGitRef(git, `refs/heads/${leafBranchFor(slug)}`)));
  if (typeof resolvedBase !== 'string') return { detail: `cannot resolve host ${host} closure or leaf tip` };
  const pinnedBase = resolvedBase;
  const resolvedTree = await resolveGitRef(git, `${pinnedBase}^{tree}`);
  if (typeof resolvedTree !== 'string') return { detail: `cannot resolve tree for host ${host} base ${pinnedBase}` };
  const tree = resolvedTree;
  if (isLeaf)
    return { target: { child: host, position: host, isLeaf: true, branch: leafBranchFor(slug) }, pinnedBase, tree };
  const branch = childBranchFor(slug, host);
  if (!branch.ok) return { detail: branch.reason };
  return {
    target: {
      child: host,
      position: host,
      isLeaf: false,
      branch: execution === 'leaf' ? leafBranchFor(slug) : branch.branch,
    },
    pinnedBase,
    tree,
  };
}

async function verifyOrSwitch(
  input: EnterHostRegionInput,
  target: ActiveChildLifecycleTarget,
  git: GitRunner,
): Promise<{ readonly kind: 'completed' } | { readonly kind: 'refused'; readonly detail: string }> {
  try {
    const current = await git(['symbolic-ref', '--short', 'HEAD']);
    if (current.exitCode !== 0)
      return { kind: 'refused', detail: 'cannot determine current branch before host switch' };
    if (current.stdout.trim() === target.branch) return { kind: 'completed' };
    // A leaf-mode host owns the leaf branch.  Never switch away from a dirty
    // unrelated checkout: doing so can strand an operator's work while a
    // replay attempts to resume this host.
    if (target.isLeaf) {
      const status = await git(['status', '--porcelain']);
      if (status.exitCode !== 0)
        return { kind: 'refused', detail: `cannot inspect checkout before leaf host ${target.position} resume` };
      if (status.stdout.trim())
        return { kind: 'refused', detail: `cannot resume leaf host ${target.position}: wrong checkout is dirty` };
    }
  } catch {
    return { kind: 'refused', detail: 'cannot determine current branch before host switch' };
  }
  const switched = await switchToChild(input.worktree, target, input.emitter, undefined, { git });
  return switched.kind === 'completed'
    ? switched
    : {
        kind: 'refused',
        detail: 'reason' in switched ? switched.reason : `cannot switch to host branch ${target.branch}`,
      };
}

export async function restageHostRegion(
  worktree: string,
  slug: string,
  host: ChildId,
  record: RouteRecord,
  git: GitRunner,
): Promise<{ readonly kind: 'restaged' } | { readonly kind: 'refused'; readonly detail: string }> {
  switch (record.kind) {
    case 'audit': {
      const state = createRoutedConductStateStore(worktree, host);
      const current = await state.read();
      if (!current.ok)
        return { kind: 'refused', detail: `cannot read host ${host} region state: ${current.error.message}` };
      const result = await state.applyBatch({
        name: `restage routed host ${host} region`,
        mutations: (['acceptance_specs', 'build', 'test_suite', 'build_review'] as const).map(
          (step) =>
            ({
              field: step,
              expected: current.value[step],
              next: 'pending',
              intent: `restage routed host ${host} ${step}`,
            }) as StateMutation<ConductState>,
        ),
      });
      return 'message' in result
        ? { kind: 'refused', detail: `cannot restage host ${host} region: ${result.message}` }
        : { kind: 'restaged' };
    }
    case 'revalidate': {
      const queue = await readRevalidationQueue(worktree, slug, { git });
      const entry =
        queue.kind === 'queue' ? queue.queue.entries.find((candidate) => candidate.child === host) : undefined;
      if (!entry) return { kind: 'refused', detail: `revalidate host ${host} has no queued entry` };
      const state = createRoutedConductStateStore(worktree, host);
      const current = await state.read();
      if (!current.ok)
        return { kind: 'refused', detail: `cannot read host ${host} region state: ${current.error.message}` };
      const mutations = entry.gates
        .filter((step) => current.value[step] !== 'pending')
        .map(
          (step) =>
            ({
              field: step,
              expected: current.value[step],
              next: 'pending',
              intent: `restage revalidate host ${host} ${step}`,
            }) as StateMutation<ConductState>,
        );
      if (mutations.length === 0) return { kind: 'restaged' };
      const result = await state.applyBatch({ name: `restage revalidate host ${host} region`, mutations });
      return 'message' in result
        ? { kind: 'refused', detail: `cannot restage revalidate host ${host}: ${result.message}` }
        : { kind: 'restaged' };
    }
    case 'operator': {
      const operator = record.operator;
      if (operator === undefined) return { kind: 'refused', detail: `operator host ${host} has no operator context` };
      const state = createRoutedConductStateStore(worktree, host);
      const current = await state.read();
      if (!current.ok)
        return { kind: 'refused', detail: `cannot read host ${host} region state: ${current.error.message}` };
      const orderedSteps = ['acceptance_specs', 'build', 'test_suite', 'build_review'] as const;
      const restageSteps =
        operator.origin === 'land'
          ? (['acceptance_specs', 'test_suite', 'build_review'] as const)
          : orderedSteps.slice(orderedSteps.indexOf(operator.entryStep));
      const missingPriorSteps =
        operator.origin === 'rewind'
          ? orderedSteps
              .slice(0, orderedSteps.indexOf(operator.entryStep))
              .filter((step) => current.value[step] === undefined)
              .map(
                (step) =>
                  ({
                    field: step,
                    expected: undefined,
                    next: 'done',
                    intent: `restore closed rewind host ${host} ${step}`,
                  }) as StateMutation<ConductState>,
              )
          : [];
      const mutations = [
        ...missingPriorSteps,
        ...restageSteps
          .filter((step) => current.value[step] !== 'pending')
          .map(
            (step) =>
              ({
                field: step,
                expected: current.value[step],
                next: 'pending',
                intent: `restage operator host ${host} ${step}`,
              }) as StateMutation<ConductState>,
          ),
      ];
      if (mutations.length === 0) return { kind: 'restaged' };
      const result = await state.applyBatch({ name: `restage operator host ${host} region`, mutations });
      return 'message' in result
        ? { kind: 'refused', detail: `cannot restage operator host ${host}: ${result.message}` }
        : { kind: 'restaged' };
    }
  }
  return assertNever(record.kind);
}

export type PinHostEntryResult =
  | {
      readonly kind: 'pinned';
      readonly stored: Awaited<ReturnType<typeof readRouteRecord>> & { readonly kind: 'record' };
      readonly target: ActiveChildLifecycleTarget;
      readonly pinnedBase: CommitSha;
    }
  | { readonly kind: 'refused'; readonly detail: string };

/**
 * Persist the host's closure/tree baseline before any caller switches its
 * worktree.  Operator landings and conductor-driven routing share this exact
 * durable entry fence so a crash cannot grade against the post-closure tip.
 */
export async function pinHostEntry(
  worktree: string,
  slug: string,
  stored: Awaited<ReturnType<typeof readRouteRecord>> & { readonly kind: 'record' },
  host: ChildId,
  git: GitRunner,
): Promise<PinHostEntryResult> {
  const resolved = await resolveHostEntryTarget(git, slug, host, stored.record.execution ?? 'host');
  if ('detail' in resolved) return { kind: 'refused', detail: resolved.detail };
  // Only leaf execution needs an immutable item owner: host execution retains
  // its established completion-derived no-op path, which has no hosted item.
  const owner = (() => {
    if (stored.record.execution !== 'leaf') return undefined;
    const hostedItems = stored.record.items.filter((item) => item.host === host);
    const owners = [...new Set(hostedItems.map((item) => item.owner))];
    if (owners.length === 1) return owners[0]!;
    const candidates = owners.length === 0 ? '[]' : `[${owners.join(', ')}]`;
    const findingIds = `[${hostedItems.map((item) => item.findingId).join(', ')}]`;
    return `routing host ${host} requires exactly one routed owner; findingIds ${findingIds}; candidates ${candidates}`;
  })();
  if (typeof owner === 'string') return { kind: 'refused', detail: owner };
  let current = stored;
  let pinnedBase = current.record.entry?.host === host ? current.record.entry.pinnedBase : undefined;
  if (current.record.entry?.host !== host) {
    const queue = await readRevalidationQueue(worktree, slug, { git });
    const queued =
      queue.kind === 'queue' ? queue.queue.entries.find((candidate) => candidate.child === host) : undefined;
    const pinContext = (() => {
      switch (current.record.kind) {
        case 'revalidate':
          return !queued || queue.kind !== 'queue'
            ? { kind: 'refused' as const }
            : {
                kind: 'ready' as const,
                revalidation: {
                  queueBlob: queue.blob,
                  generation: queue.queue.generation,
                  closureSha: queued.closureSha,
                },
              };
        case 'audit':
          return {
            kind: 'ready' as const,
            revalidation:
              queued && queue.kind === 'queue'
                ? { queueBlob: queue.blob, generation: queue.queue.generation, closureSha: queued.closureSha }
                : undefined,
          };
        case 'operator':
          return { kind: 'ready' as const, revalidation: undefined };
      }
      return assertNever(current.record.kind);
    })();
    if (pinContext.kind === 'refused')
      return { kind: 'refused', detail: `revalidate host ${host} has no queued entry to pin` };
    const { revalidation } = pinContext;
    const next = {
      ...current.record,
      entry: {
        host,
        ...(owner === undefined ? {} : { owner }),
        pinnedBase: resolved.pinnedBase,
        tree: resolved.tree,
        ...(revalidation === undefined ? {} : { revalidation }),
      },
    };
    const wrote = await writeRoutingTransaction(
      worktree,
      slug,
      [{ kind: 'update-record', previous: current, record: next }],
      { git },
    );
    if (wrote.kind !== 'updated') return { kind: 'refused', detail: `cannot pin routing host entry: ${wrote.kind}` };
    pinnedBase = resolved.pinnedBase;
    const reread = await readRouteRecord(worktree, slug, current.record.roundId, { git });
    if (reread.kind !== 'record')
      return { kind: 'refused', detail: `routing record ${current.record.roundId} is unavailable after pin` };
    current = reread;
  }
  return { kind: 'pinned', stored: current, target: resolved.target, pinnedBase: pinnedBase! };
}

async function bindHostObligations(
  input: EnterHostRegionInput,
  record: RouteRecord,
  planPath: string,
  branch: string,
  head: CommitSha,
): Promise<
  { readonly kind: 'bound'; readonly record: RouteRecord } | { readonly kind: 'refused'; readonly detail: string }
> {
  if (record.entry === undefined || record.entry.host !== input.host) {
    return { kind: 'refused', detail: `routing host ${input.host} entry is missing its durable tree baseline` };
  }
  const bindings = new Map<string, RoutedObligation>();
  for (const item of record.items) {
    if (item.host !== input.host || item.existingTask !== true) continue;
    const admitted = await admitRoutedObligation({
      projectRoot: input.worktree,
      planPath,
      roundId: record.roundId,
      findingId: item.findingId,
      taskIds: item.taskIds,
      branch,
      head,
      tree: record.entry.tree,
    });
    if (admitted.kind === 'failed') return { kind: 'refused', detail: admitted.detail };
    const admittedHead = parseCommitSha(admitted.obligation.baseline.head);
    const admittedTree = parseCommitSha(admitted.obligation.baseline.tree);
    if (admitted.obligation.baseline.branch === undefined || !admittedHead || !admittedTree) {
      return { kind: 'refused', detail: `routed obligation ${admitted.obligation.id} has an invalid host boundary` };
    }
    bindings.set(item.findingId, {
      branch: admitted.obligation.baseline.branch,
      head: admittedHead,
      tree: admittedTree,
    });
    if (item.restage !== false) {
      const restaged = await restageExistingRemediationTaskStatuses(input.worktree, planPath, new Set(item.taskIds));
      if (restaged.kind === 'failed') return { kind: 'refused', detail: restaged.detail };
    }
  }
  return {
    kind: 'bound',
    record: {
      ...record,
      items: record.items.map((item) => {
        const obligation = bindings.get(item.findingId);
        return obligation === undefined || item.existingTask !== true ? item : { ...item, obligation };
      }),
    },
  };
}

async function reconcileHostObligations(
  input: EnterHostRegionInput,
  record: RouteRecord,
  planPath: string,
): Promise<{ readonly kind: 'reconciled' } | { readonly kind: 'refused'; readonly detail: string }> {
  for (const item of record.items) {
    if (item.host !== input.host || item.existingTask !== true) continue;
    if (item.obligation === undefined) {
      return { kind: 'refused', detail: `routing item ${item.findingId} is missing its host obligation binding` };
    }
    const admitted = await admitRoutedObligation({
      projectRoot: input.worktree,
      planPath,
      roundId: record.roundId,
      findingId: item.findingId,
      taskIds: item.taskIds,
      ...item.obligation,
    });
    if (admitted.kind === 'failed') return { kind: 'refused', detail: admitted.detail };
  }
  return { kind: 'reconciled' };
}

/** A hosted, taskless audit obligation must enter BUILD even after task completion. */
export function hostCarriesTasklessObligation(record: RouteRecord, host: ChildId): boolean {
  const allocation = record.allocation[host];
  const hostedItems = record.items.filter((item) => item.host === host);
  return (
    allocation !== undefined &&
    allocation.remTaskIds.length === 0 &&
    hostedItems.length > 0 &&
    hostedItems.every((item) => item.taskIds === undefined)
  );
}

/**
 * Pins and enters the selected routed host exactly once before its BUILD
 * region can run.  Frozen blocks are committed before the host becomes
 * repairing, so a resume cannot dispatch an unseeded, uncommitted repair.
 */
export async function enterHostRegion(input: EnterHostRegionInput): Promise<EnterHostRegionResult> {
  const git = input.git ?? makeGitRunner(input.worktree);
  const journal = await readRestackJournal(input.worktree, input.slug, { git });
  if (!terminalJournal(journal)) {
    return {
      kind: 'refused',
      detail: journal.kind === 'unreadable' ? 'restack journal is unreadable' : 'restack journal is non-terminal',
    };
  }

  let loaded = await readRouteRecord(input.worktree, input.slug, input.roundId, { git });
  if (loaded.kind !== 'record') return { kind: 'refused', detail: `routing record ${input.roundId} is unavailable` };
  let stored = loaded;
  if (stored.record.kind === 'operator' && stored.record.operator?.declaration === undefined) {
    return {
      kind: 'refused',
      detail:
        `operator-round-undeclared: landing ${input.roundId} on child ${input.host} is awaiting ` +
        // ai-conductor:session-command-context=operator-only
        'ai-conductor stack land --done or ai-conductor stack land --abandon',
      // /ai-conductor:session-command-context
    };
  }
  const hostState = stored.record.hosts[input.host];
  if (hostState !== 'admitted' && hostState !== 'repairing') {
    return { kind: 'refused', detail: `routing round ${input.roundId} host ${input.host} is not admitted` };
  }
  // This state is written before an ordinary exit begins.  It must bypass all
  // repairing-entry effects (including task seeding and repair credit) after a
  // crash, even once its outbox event has been drained.
  if (isDerivedAlreadyCompleteHost(stored.record, input.host)) {
    return { kind: 'derived-already-complete', detail: 'persisted derived-already-complete settle' };
  }

  // The marker is the dispatch-time counterpart of the durable route. Its
  // frozen mode must agree before pinning or switching branches.
  const marker = await readRepairMarker(input.worktree, input.slug, { git });
  if (marker.kind !== 'marker' || marker.marker.roundId !== input.roundId || marker.marker.host !== input.host) {
    return {
      kind: 'refused',
      detail: `routing round ${input.roundId} host ${input.host} repair marker is unavailable or belongs to another host`,
    };
  }
  if (marker.marker.execution !== stored.record.execution) {
    return {
      kind: 'refused',
      detail:
        `routing route/marker execution mismatch for round ${input.roundId} host ${input.host}: ` +
        `route ${stored.record.execution ?? 'legacy-host'} marker ${marker.marker.execution ?? 'legacy-host'}`,
    };
  }

  const pinned = await pinHostEntry(input.worktree, input.slug, stored, input.host, git);
  if (pinned.kind === 'refused') return pinned;
  const resolved = { target: pinned.target };
  const pinnedBase = pinned.pinnedBase;
  stored = pinned.stored;

  const switched = await verifyOrSwitch(input, resolved.target, git);
  if (switched.kind === 'refused') return switched;
  const planPath = input.planPath ?? (await resolveFeaturePlanPath(input.worktree, input.slug));
  if (!planPath) return { kind: 'refused', detail: `cannot resolve routed host plan for ${input.slug}` };
  // Only the host this round's record binds a handoff to receives it.  A
  // sibling host, or any host of another round, leaves it untouched.
  const delivered = await deliverFallbackValidatorHandoffs({
    worktree: input.worktree,
    ids: routedFallbackValidatorHandoffIds(stored.record, input.host),
    owner: { host: input.host, roundId: input.roundId },
    emitter: input.emitter,
  });
  if (delivered.kind === 'refused') return { kind: 'refused', detail: delivered.detail };
  if (stored.record.hosts[input.host] === 'repairing') {
    const reconciled = await reconcileHostObligations(input, stored.record, planPath);
    if (reconciled.kind === 'refused') return reconciled;
    try {
      await seedTaskStatus(input.worktree, planPath, undefined, {
        childBase: { slug: input.slug, child: input.host },
      });
    } catch (error) {
      return {
        kind: 'refused',
        detail: `cannot reconcile routed task status: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const credit = await grantRoutedRepairCredit({
      projectRoot: input.worktree,
      child: input.host,
      roundId: input.roundId,
    });
    return credit.kind === 'refused'
      ? { kind: 'refused', detail: `cannot reconcile routed repair credit: ${credit.detail}` }
      : { kind: 'resume', pinnedBase: pinnedBase! };
  }

  const restaged = await restageHostRegion(input.worktree, input.slug, input.host, stored.record, git);
  if (restaged.kind === 'refused') return restaged;

  const resolvedEntryHead = await resolveGitRef(git, 'HEAD');
  if (typeof resolvedEntryHead !== 'string')
    return { kind: 'refused', detail: `cannot resolve host ${input.host} tip at region entry` };
  const entryHead = resolvedEntryHead;
  const allocation = stored.record.allocation[input.host];
  if (!allocation)
    return {
      kind: 'refused',
      detail: `routing round ${input.roundId} has no frozen allocation for host ${input.host}`,
    };
  const appended = await writeFrozenBlocks({
    worktree: input.worktree,
    planPath,
    roundId: input.roundId,
    host: input.host,
    allocation,
    slug: input.slug,
    git,
  });
  if (appended.kind === 'halted') return appended;
  if (appended.kind === 'refused') return appended;

  // In leaf execution the durable entry pin is the evidence boundary.  HEAD
  // may already include the frozen-block append after a crash replay.
  const bound = await bindHostObligations(
    input,
    stored.record,
    planPath,
    resolved.target.branch,
    stored.record.execution === 'leaf' ? pinnedBase! : entryHead,
  );
  if (bound.kind === 'refused') return bound;

  try {
    await seedTaskStatus(input.worktree, planPath, undefined, {
      childBase: { slug: input.slug, child: input.host },
    });
  } catch (error) {
    return {
      kind: 'refused',
      detail: `cannot seed routed task status: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  // An audit route can arrive after every task it projected to this host has
  // already acquired current evidence.  Check at the host boundary, after
  // frozen blocks and existing-task restages are visible, so a pending frozen
  // task still dispatches and an N=1 route keeps its established planner-side
  // guard.  Do not transition to repairing: no provider may run for a
  // derived no-op round.
  const auditAlreadyComplete = await (async (): Promise<boolean> => {
    switch (stored.record.kind) {
      case 'audit':
        if (hostCarriesTasklessObligation(stored.record, input.host)) return false;
        return (
          await (input.checkCompletion ?? checkStepCompletion)(input.worktree, 'build', {
            ...input.completionContext,
            projectRoot: input.worktree,
            planPath,
            featureDesc: input.slug,
            activeChild: input.host,
          })
        ).done;
      case 'revalidate':
      case 'operator':
        return false;
    }
    return assertNever(stored.record.kind);
  })();
  if (auditAlreadyComplete) {
    return {
      kind: 'derived-already-complete',
      detail:
        `routing audit round ${input.roundId} host ${input.host} has no dispatchable BUILD work; ` +
        'every routed task is already evidence-complete',
    };
  }
  loaded = await readRouteRecord(input.worktree, input.slug, input.roundId, { git });
  if (loaded.kind !== 'record')
    return { kind: 'refused', detail: `routing record ${input.roundId} is unavailable before repairing transition` };
  stored = loaded;
  const recordWithBindings = { ...stored, record: bound.record };
  const repairing = transitionHost(recordWithBindings, input.host, 'repairing', { credit: true });
  if (repairing.kind !== 'updated')
    return { kind: 'refused', detail: `routing round ${input.roundId} host ${input.host} cannot enter repairing` };
  const transitioned = await writeRoutingTransaction(
    input.worktree,
    input.slug,
    [{ kind: 'update-record', previous: stored, record: repairing.record }],
    { git },
  );
  if (transitioned.kind !== 'updated')
    return { kind: 'refused', detail: `cannot enter repairing: ${transitioned.kind}` };
  const credit = await grantRoutedRepairCredit({
    projectRoot: input.worktree,
    child: input.host,
    roundId: input.roundId,
  });
  if (credit.kind === 'refused')
    return { kind: 'refused', detail: `cannot grant routed repair credit: ${credit.detail}` };
  return { kind: 'entered', pinnedBase: pinnedBase! };
}
