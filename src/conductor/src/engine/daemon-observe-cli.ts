// daemon-observe-cli.ts — Read-only daemon observability: `conduct daemon status`
// and `conduct daemon logs`.
//
//   status — iterate the project registry; for each repo report pidfile liveness
//            (running / stale / stopped), pid, start time, and last log activity.
//   logs   — print or `--follow` a repo's `.daemon/daemon.log` (one repo, or
//            `--all` registered repos).
//
// Both are non-interactive subcommands dispatched before the pipeline boots
// (mirroring registry-cli's detect/dispatch). They reuse the daemon-lock pidfile
// primitives (`isLive`, `readPidRecord`) and the daemon-log readers — they never
// re-encode the pidfile path or write anything.

import { open, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLive, readPidRecord, type KillProbe } from './daemon-lock.js';
import { resolveRegistryPath, readRegistry, type ProjectRecord } from './registry.js';
import { tailDaemonLog, followDaemonLog, daemonLogPath } from './daemon-log.js';
import { hasSession, isPaneDead, sessionNameForRepo } from './daemon-tmux.js';
import { isPaused, readPauseMetadata } from './pause-marker.js';
import { readRestartPending, type RestartIntent } from './restart-marker.js';
import { currentTarget, isEngineVersionId } from './engine-store.js';
import { listExecutorRecords } from './executor-records.js';
import { readGatedSnapshot, type GatedSpecItem, type GatedRepoItem, type Clock } from './gated-snapshot.js';
import { summarizeAccuracyLedger } from './attribution-audit.js';
import { scanInheritedState } from './daemon-dashboard.js';
import { formatHeartbeatAge } from './step-heartbeat.js';
import {
  kickbackBudgetFallbackLimit,
  readPlanGrowthBudget,
  resolveRemediationLapAllowance,
} from './remediation-caps.js';
import { readState } from './state.js';
import { loadMergedConfig } from './config.js';
import { isUnreadableKickbackGate, isUnreadableKickbackLedger, readKickbackLedger } from './kickback-ledger.js';
import { renderKickbackBudgetView, withPendingGrowth } from './kickback-budget-view.js';
import { readWatch } from './mergeable-sweep.js';
import { resolveActiveChild } from './child-cursor.js';
import { resolveExecutionChild } from './routing/execution-child.js';
import { type ChildId } from './child-context.js';
import { renderStoriesRefsReport, scanStoriesRefs, type StoriesRefsScan } from './stories-refs-diagnostic.js';
import { hasDurableChildState, loadSliceTopology, type SliceTopologyUnavailableCause } from './slice-topology.js';
import { readCascadeCounts } from './restack/cascade-cap.js';
import { renderCascadeSummary, resolveCascadeAllowanceForWorktree } from './restack/cascade-allowance.js';
import {
  isDaemonSourceMemorySample,
  readDaemonTimeline,
  type DaemonExitRecord,
  type DaemonMemorySample,
} from './daemon-ledger-readers.js';
import type { HarnessConfig } from '../types/config.js';

/** Fallback label when a pidfile record has no `engineDir`, or its basename
 * isn't a recognized version id (legacy record, dev/unpublished run, etc.). */
const VERSION_UNKNOWN = 'version-unknown';
const OWN_ENGINE_DIR = dirname(fileURLToPath(import.meta.url));

function installedConductorRoot(): string {
  return basename(dirname(dirname(OWN_ENGINE_DIR))) === 'dist-versions'
    ? dirname(dirname(dirname(OWN_ENGINE_DIR)))
    : dirname(dirname(OWN_ENGINE_DIR));
}
/** Chunk size for reverse event-log scans.  Capability events are emitted at
 * startup and can be much older than ordinary daemon telemetry. */
const CAPABILITY_EVENT_SCAN_CHUNK_BYTES = 64 * 1024;

/**
 * Derive a version id label from a pidfile's `engineDir` (FR-14). Pure string
 * inspection only — never stats/reads `engineDir` on disk, so a dangling
 * engineDir (repo stopped, version GC'd) never errors here.
 */
function versionIdFromEngineDir(engineDir: string | undefined): string {
  if (!engineDir) return VERSION_UNKNOWN;
  const id = basename(engineDir);
  return isEngineVersionId(id) ? id : VERSION_UNKNOWN;
}

// Default session probe — routed through daemon-tmux's `hasSession` so ALL tmux
// argv + session-name encoding stays inside daemon-tmux.ts (ADR-014 boundary).
// Wrapped in try/catch: a missing tmux throws TmuxNotInstalledError, which must
// surface as "no session" (false), never crash the status sweep or the bare-run path.
async function defaultSessionProbe(repoPath: string): Promise<boolean> {
  try {
    return await hasSession(sessionNameForRepo(repoPath));
  } catch {
    return false;
  }
}

// Default pane-liveness probe (FR-12/FR-21 two-layer liveness) — mirrors
// `Supervisor.isUp`'s composition of hasSession + isPaneDead, but split out here
// so status can render "session-up/process-dead" distinctly from both plain
// running and plain stopped. Only meaningful (and only ever called) when the
// session is already known present; wrapped in try/catch so a missing tmux (or
// any probe failure) never crashes the status sweep — "not dead" is the safe
// default when we can't tell.
async function defaultPaneDeadProbe(repoPath: string): Promise<boolean> {
  try {
    return await isPaneDead(sessionNameForRepo(repoPath));
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// status
// ─────────────────────────────────────────────────────────────────────────────

export type DaemonLiveness =
  | 'running' // pidfile present, owner pid alive
  | 'stale' // pidfile present, owner pid dead (reclaimable)
  | 'stopped' // no pidfile (or corrupt → treated as absent)
  | 'path-missing' // registered repo dir no longer exists
  | 'unreadable'; // could not inspect the repo (permission, etc.)

/**
 * Explicit fleet-state enum (FR-5). Derived from `DaemonLiveness` × the durable
 * pause marker (`pause-marker.ts`). `paused_dead` is the composite: the marker
 * is present AND the pidfile owner is dead (`stale`) — an operator needs to see
 * BOTH facts (paused intent + a reclaimable pidfile), not just one.
 */
export type DaemonState =
  | 'running'
  | 'paused'
  | 'paused_dead'
  | 'stopped'
  | 'stale'
  | 'path-missing'
  | 'unreadable'
  /** FR-9: a restart is queued (`.daemon/RESTART-PENDING`), waiting on a busy slug. */
  | 'restart-pending'
  /** FR-12: tmux session exists but its pane has died — process is NOT up, even
   *  though the session persists. Must never be confused with `running`. */
  | 'dead-pane';

/**
 * Total, exhaustive mapping from liveness + pause flag to state. No `default`
 * arm: if `DaemonLiveness` ever gains a member, this switch fails to compile
 * until handled here (AC5).
 */
function computeState(liveness: DaemonLiveness, paused: boolean): DaemonState {
  switch (liveness) {
    case 'running':
      return paused ? 'paused' : 'running';
    case 'stale':
      return paused ? 'paused_dead' : 'stale';
    case 'stopped':
      return paused ? 'paused' : 'stopped';
    case 'path-missing':
      return 'path-missing';
    case 'unreadable':
      return 'unreadable';
  }
}

export interface DaemonStatusRow {
  name: string;
  path: string;
  liveness: DaemonLiveness;
  /** Explicit fleet state (FR-5) — see `DaemonState`. */
  state: DaemonState;
  pid?: number;
  startedAt?: string;
  lastActivity?: string;
  lastActivityAt?: string;
  detail?: string;
  /** True when a tmux session for this repo is currently alive (FR-10). */
  sessionPresent: boolean;
  /** True when the tmux session is present but its pane has died (FR-12). */
  paneDead?: boolean;
  /** Informational pause metadata (never authoritative — see pause-marker.ts). */
  pausedAt?: string;
  pausedBy?: string;
  /** Present when `.daemon/RESTART-PENDING` is queued (FR-9); never consumed here. */
  restartPending?: RestartIntent;
  /** Engine version id derived from the pidfile's `engineDir` (FR-14). Always
   *  set — "version-unknown" when absent/unrecognized (legacy record, no
   *  pidfile, dangling engineDir). */
  versionId: string;
  /** Most recent witnessed death for this row's dead pid, if one was recorded. */
  lastExit?: DaemonExitRecord;
  /** Most recent daemon memory sample for this repository. */
  lastMemorySample?: DaemonMemorySample;
  /** Malformed ledger lines skipped while reading observability records. */
  skippedUnparseable?: number;
}

export interface DaemonStatusDeps {
  /** Override registry path (tests). Defaults to resolveRegistryPath(). */
  registryPath?: string;
  /** Injectable liveness probe (tests). Forwarded to isLive. */
  kill?: KillProbe;
  /** Output sink (tests). Defaults to console.log. */
  out?: (line: string) => void;
  /** Injectable clock (tests) — used only for GATED-section freshness ("Nm ago"). */
  clock?: Clock;
  /** Injectable tmux session probe (tests). */
  hasSessionProbe?: (repoPath: string) => boolean | Promise<boolean>;
  /** Injectable tmux pane-death probe (tests). */
  paneDeadProbe?: (repoPath: string) => boolean | Promise<boolean>;
}

/**
 * Compute one status row for a registered project. Never throws.
 *
 * @param record          — project registry entry.
 * @param kill            — injectable kill probe (forwarded to isLive; tests inject a spy).
 * @param hasSessionProbe — injectable tmux session probe `(repoPath) => boolean`.
 *                          Defaults to a spawnSync tmux has-session check.
 *                          sessionPresent is INDEPENDENT of liveness — the probe is always
 *                          called so stale+session and stale+no-session are distinguishable.
 * @param paneDeadProbe    — injectable tmux pane-liveness probe `(repoPath) => boolean`
 *                          (FR-12 two-layer liveness). Only consulted when the session
 *                          is present — mirrors `Supervisor.isUp`'s composition.
 */
export async function computeStatusRow(
  record: ProjectRecord,
  kill?: KillProbe,
  hasSessionProbe?: (repoPath: string) => boolean | Promise<boolean>,
  paneDeadProbe?: (repoPath: string) => boolean | Promise<boolean>,
): Promise<DaemonStatusRow> {
  const probe = hasSessionProbe ?? defaultSessionProbe;
  const paneDeadCheck = paneDeadProbe ?? defaultPaneDeadProbe;
  const base = { name: record.name, path: record.path };
  try {
    // The registry can outlive the repo it points at (deleted / moved).
    try {
      await stat(record.path);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return {
          ...base,
          liveness: 'path-missing',
          state: computeState('path-missing', false),
          sessionPresent: false,
          versionId: VERSION_UNKNOWN,
        };
      }
      return {
        ...base,
        liveness: 'unreadable',
        state: computeState('unreadable', false),
        detail: (err as Error).message,
        sessionPresent: false,
        versionId: VERSION_UNKNOWN,
      };
    }

    const rec = await readPidRecord(record.path);
    let liveness: DaemonLiveness;
    let pid: number | undefined;
    let startedAt: string | undefined;
    // versionId is derived purely from the string value of engineDir (never
    // stat'd/read from disk) — a dangling engineDir for a stopped repo is
    // just a basename() call, never an fs error (AC3).
    const versionId = versionIdFromEngineDir(rec?.engineDir);
    if (rec === null) {
      // No pidfile, or a corrupt one (readPidRecord shape-guards → null). Both
      // mean "no live daemon owns this repo" from an observer's standpoint.
      liveness = 'stopped';
    } else {
      pid = rec.pid;
      startedAt = rec.startedAt;
      liveness = isLive(rec.pid, kill) ? 'running' : 'stale';
    }

    // sessionPresent is independent of liveness — probe always runs so that a
    // stale pidfile with a live orphaned tmux session is distinguishable from
    // a stale pidfile with no session (operator can inspect/adopt the former).
    const sessionPresent = await probe(record.path);
    // Pane-dead only means something when a session exists at all (mirrors
    // Supervisor.isUp: hasSession && !isPaneDead) — skip the probe otherwise.
    const paneDead = sessionPresent ? await paneDeadCheck(record.path) : false;

    // Pause is read via the existence-authoritative `isPaused` (fail-closed —
    // a corrupt/unreadable marker is still "paused", never mistaken for "not
    // paused"). Metadata (pausedAt/by) is best-effort informational only —
    // `readPauseMetadata` returns undefined on missing/corrupt content and
    // must never throw or block the row.
    const paused = await isPaused(record.path);
    const pauseMeta = paused ? await readPauseMetadata(record.path) : undefined;

    // Restart-pending (FR-9) and dead-pane (FR-12) are read-only overlays on
    // top of the base pidfile/pause state — they take precedence in the
    // rendered `state` because an operator needs to see them first, but the
    // underlying liveness/pause facts are still carried on the row untouched.
    const restartPending = (await readRestartPending(record.path)) ?? undefined;
    let state = computeState(liveness, paused);
    if (paneDead) state = 'dead-pane';
    if (restartPending) state = 'restart-pending';

    const row: DaemonStatusRow = {
      ...base,
      liveness,
      state,
      pid,
      startedAt,
      sessionPresent,
      paneDead,
      versionId,
      ...(pauseMeta?.pausedAt !== undefined ? { pausedAt: pauseMeta.pausedAt } : {}),
      ...(pauseMeta?.pausedBy !== undefined ? { pausedBy: pauseMeta.pausedBy } : {}),
      ...(restartPending !== undefined ? { restartPending } : {}),
    };
    const tail = await tailDaemonLog(record.path, 1);
    if (tail.status === 'ok' && tail.lines.length > 0) {
      row.lastActivity = tail.lines[tail.lines.length - 1];
      row.lastActivityAt = tail.mtime.toISOString();
    } else if (tail.status === 'unreadable') {
      row.detail = `log unreadable: ${tail.error}`;
    }
    return row;
  } catch (err) {
    // Defensive: a single bad repo must never crash the whole sweep.
    return {
      ...base,
      liveness: 'unreadable',
      state: computeState('unreadable', false),
      detail: (err as Error).message,
      sessionPresent: false,
      versionId: VERSION_UNKNOWN,
    };
  }
}

const STATE_BADGE: Record<DaemonState, string> = {
  running: '● running',
  paused: '⏸ paused',
  paused_dead: '⏸ paused (process dead)',
  stale: '○ stale',
  stopped: '· stopped',
  'path-missing': '✗ path missing',
  unreadable: '✗ unreadable',
  'restart-pending': '⏳ restart-pending',
  'dead-pane': '⚠ session-up/process-dead',
};

function formatStatusRow(row: DaemonStatusRow): string {
  const drainSlugs = row.restartPending?.drainSlugs;
  const badge =
    row.state === 'restart-pending' && drainSlugs && drainSlugs.length > 0
      ? `⏳ restart-pending (waiting on ${drainSlugs.join(', ')})`
      : row.state === 'restart-pending' && row.restartPending?.blockingSlug
        ? `⏳ restart-pending (waiting on ${row.restartPending.blockingSlug})`
        : STATE_BADGE[row.state];
  const parts = [`${badge}  ${row.name}`, `  ${row.path}`];
  if (row.pid !== undefined) parts.push(`  pid ${row.pid}`);
  if (row.startedAt) parts.push(`  since ${row.startedAt}`);
  parts.push(`  version:${row.versionId}`);
  if (row.pausedAt) {
    const by = row.pausedBy ? ` by ${row.pausedBy}` : '';
    parts.push(`  paused ${row.pausedAt}${by}`);
  }
  if (row.lastActivity) {
    const at = row.lastActivityAt ? ` (${row.lastActivityAt})` : '';
    parts.push(`  last${at}: ${row.lastActivity}`);
  }
  parts.push(`  session:${row.sessionPresent ? 'up' : 'down'}`);
  if (row.state === 'dead-pane' || row.liveness === 'stale') {
    if (row.lastExit) {
      const cause = row.lastExit.signal ? 'killed by ' + row.lastExit.signal : 'exited ' + row.lastExit.code;
      parts.push('  ' + cause + ' at ' + row.lastExit.at);
    } else {
      parts.push('  exit cause unknown');
    }
  }
  const rss = row.lastMemorySample?.rss;
  if (typeof rss === 'number') {
    parts.push('  mem ' + Math.round(rss / 1024 / 1024) + ' MB at ' + String(row.lastMemorySample?.ts ?? 'unknown'));
  }
  if (row.skippedUnparseable) parts.push('  (skipped ' + row.skippedUnparseable + ' unparseable)');
  if (row.detail) parts.push(`  — ${row.detail}`);
  return parts.join('');
}

/** Slug + reason + remedy line for a gated spec (owner named for `other-owner`), mirrors daemon-dashboard.ts's gatedSpecLine. */
function gatedSpecLine(g: GatedSpecItem): string {
  const owner = g.reason === 'other-owner' && g.otherOwner ? ` (owner: ${g.otherOwner})` : '';
  return `    • ${g.slug} — ${g.reason}${owner} — ${g.remedy}`;
}

/** Section-level warning line for a repo-scoped gated condition (no slug). */
function gatedRepoLine(g: GatedRepoItem): string {
  return `    ⚠ ${g.warning} — ${g.remedy}`;
}

/** Render a snapshot's `writtenAt` ISO timestamp as "Nm ago" relative to `now`. */
function formatGatedAge(writtenAt: string, now: Date): string {
  const writtenMs = Date.parse(writtenAt);
  if (Number.isNaN(writtenMs)) return 'unknown age';
  const minutes = Math.max(0, Math.floor((now.getTime() - writtenMs) / 60000));
  return `${minutes}m ago`;
}

/** Per-pass read model written by daemon-backlog's blocked-spec scan. */
interface BlockedSnapshot {
  schemaVersion: 1;
  writtenAt: string;
  blocked: Array<{ slug: string; reason: string; remedy: string }>;
}

type BlockedSnapshotRead =
  { kind: 'ok'; snapshot: BlockedSnapshot } | { kind: 'unknown'; why: 'missing' | 'unreadable' | 'schema-mismatch' };

/**
 * Read the local blocked-spec snapshot only. This is deliberately a filesystem
 * read: daemon status must not invoke git, GitHub, or a network boundary merely
 * to explain the latest completed scan.
 */
async function readBlockedSnapshot(repoPath: string): Promise<BlockedSnapshotRead> {
  try {
    const raw = await readFile(join(repoPath, '.daemon', 'blocked.json'), 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      (parsed as { schemaVersion?: unknown }).schemaVersion !== 1 ||
      typeof (parsed as { writtenAt?: unknown }).writtenAt !== 'string' ||
      !Array.isArray((parsed as { blocked?: unknown }).blocked) ||
      !(parsed as { blocked: unknown[] }).blocked.every(
        (item) =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as { slug?: unknown }).slug === 'string' &&
          typeof (item as { reason?: unknown }).reason === 'string' &&
          typeof (item as { remedy?: unknown }).remedy === 'string',
      )
    ) {
      return { kind: 'unknown', why: 'schema-mismatch' };
    }
    return { kind: 'ok', snapshot: parsed as BlockedSnapshot };
  } catch (err) {
    return {
      kind: 'unknown',
      why: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable',
    };
  }
}

/** Render a blocked-spec line from the daemon's per-pass local read model. */
function blockedSpecLine(blocked: BlockedSnapshot['blocked'][number]): string {
  return `    • ${blocked.slug} — ${blocked.reason} — ${blocked.remedy}`;
}

/** Render the per-repository BLOCKED section without querying any external state. */
async function renderBlockedSection(repoPath: string, out: (line: string) => void, clock: Clock): Promise<void> {
  const result = await readBlockedSnapshot(repoPath);
  if (result.kind === 'unknown') {
    const reason =
      result.why === 'missing'
        ? 'no scan recorded'
        : result.why === 'unreadable'
          ? 'snapshot unreadable'
          : 'snapshot schema mismatch';
    out(`  BLOCKED: blocked state unknown — ${reason}`);
    return;
  }

  const { snapshot } = result;
  const age = formatGatedAge(snapshot.writtenAt, clock());
  if (snapshot.blocked.length === 0) {
    out(`  BLOCKED: no specs are blocked (as of ${age})`);
    return;
  }

  out(`  BLOCKED (as of ${age}):`);
  for (const blocked of snapshot.blocked) out(blockedSpecLine(blocked));
}

type ReadOnlyReviewCapability = {
  provider: string;
  platform: string;
  status: 'available' | 'unavailable';
  reason?: string;
};

function readOnlyReviewCapability(event: unknown): ReadOnlyReviewCapability | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const record = event as Record<string, unknown>;
  if (
    record.type !== 'build_review_read_only_capability' ||
    typeof record.provider !== 'string' ||
    typeof record.platform !== 'string' ||
    (record.status !== 'available' && record.status !== 'unavailable')
  )
    return undefined;
  if (record.status === 'unavailable' && typeof record.reason !== 'string') return undefined;
  return {
    provider: record.provider,
    platform: record.platform,
    status: record.status,
    ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
  };
}

/** Visit `.daemon/events.jsonl` newest-first until `visit` returns true.
 * Chunks may start mid-record, so only complete lines are parsed; a missing,
 * unreadable, or malformed ledger never makes status fail. */
async function scanEventsNewestFirst(repoPath: string, visit: (event: unknown) => boolean): Promise<boolean> {
  const path = join(repoPath, '.daemon', 'events.jsonl');
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    return false;
  }

  let end = size;
  let suffix = '';
  try {
    const handle = await open(path, 'r');
    try {
      while (end > 0) {
        const start = Math.max(0, end - CAPABILITY_EVENT_SCAN_CHUNK_BYTES);
        const buffer = Buffer.alloc(end - start);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
        const text = buffer.subarray(0, bytesRead).toString('utf8') + suffix;
        const lines = text.split('\n');
        suffix = start > 0 ? (lines.shift() ?? '') : '';
        for (const line of lines.reverse()) {
          if (line.trim() === '') continue;
          let event: unknown;
          try {
            event = JSON.parse(line);
          } catch {
            // A concurrent append or malformed unrelated event does not make status fail.
            continue;
          }
          if (visit(event)) return true;
        }
        end = start;
      }
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
  return true;
}

/** Latest capability record per provider, scanning the whole ledger. */
async function readLatestReadOnlyReviewCapabilities(repoPath: string): Promise<ReadOnlyReviewCapability[]> {
  const latestByProvider = new Map<string, ReadOnlyReviewCapability>();
  await scanEventsNewestFirst(repoPath, (raw) => {
    const event = readOnlyReviewCapability(raw);
    if (event && !latestByProvider.has(event.provider)) latestByProvider.set(event.provider, event);
    return false;
  });
  return [...latestByProvider.values()];
}

/**
 * #2275: when the newest dispatcher tick shows a free slot while an origin
 * refresh is still pending (held behind an open provider window), say so — so
 * an operator can tell refresh-blocked from an empty backlog. Silent otherwise.
 */
export async function renderRootRefreshSection(repoPath: string, out: (line: string) => void): Promise<void> {
  let latest: { busy: number; free: number; pending: boolean } | undefined;
  await scanEventsNewestFirst(repoPath, (raw) => {
    if (typeof raw !== 'object' || raw === null) return false;
    const record = raw as Record<string, unknown>;
    if (record.type !== 'daemon_backlog_snapshot') return false;
    const slots = record.slots as { busy?: unknown; free?: unknown } | undefined;
    if (typeof slots?.busy !== 'number' || typeof slots.free !== 'number') return false;
    latest = { busy: slots.busy, free: slots.free, pending: record.rootRefreshPending === true };
    return true;
  });
  if (!latest?.pending || latest.free === 0) return;
  out(
    `  ROOT REFRESH: pending — ${latest.free} slot(s) free, ${latest.busy} busy; ` +
      'origin refresh waits for an open provider window, free slots still fill from local discovery',
  );
}

async function renderReadOnlyReviewCapabilitySection(repoPath: string, out: (line: string) => void): Promise<void> {
  const capabilities = await readLatestReadOnlyReviewCapabilities(repoPath);
  if (capabilities.length === 0) {
    out('  READ-ONLY REVIEW CAPABILITY: none recorded');
    return;
  }
  for (const capability of capabilities) {
    const reason = capability.reason === undefined ? '' : `: ${capability.reason}`;
    out(
      `  READ-ONLY REVIEW CAPABILITY: ${capability.provider} on ${capability.platform} — ${capability.status}${reason}`,
    );
  }
}

type ShippedPrReadiness = {
  prUrl: string;
  slug: string;
  verdict: 'ready' | 'conflicting' | 'ci-failing' | 'ci-pending' | 'no-checks' | 'draft' | 'indeterminate';
};

const SHIPPED_READINESS_VERDICTS = new Set<ShippedPrReadiness['verdict']>([
  'ready',
  'conflicting',
  'ci-failing',
  'ci-pending',
  'no-checks',
  'draft',
  'indeterminate',
]);

function shippedPrReadiness(event: unknown): ShippedPrReadiness | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const record = event as Record<string, unknown>;
  if (
    record.type !== 'shipped_pr_readiness' ||
    typeof record.prUrl !== 'string' ||
    typeof record.slug !== 'string' ||
    typeof record.verdict !== 'string' ||
    !SHIPPED_READINESS_VERDICTS.has(record.verdict as ShippedPrReadiness['verdict'])
  )
    return undefined;
  return {
    prUrl: record.prUrl,
    slug: record.slug,
    verdict: record.verdict as ShippedPrReadiness['verdict'],
  };
}

/**
 * Read newest readiness evidence only from the local daemon ledger. Entries
 * are claimed on first sight during its backwards chunk scan, yielding the
 * latest record per PR without invoking GitHub or any other external boundary.
 */
export async function readLatestShippedPrReadiness(
  repoPath: string,
): Promise<readonly ShippedPrReadiness[] | undefined> {
  const latestByPrUrl = new Map<string, ShippedPrReadiness>();
  const readable = await scanEventsNewestFirst(repoPath, (raw) => {
    const event = shippedPrReadiness(raw);
    if (event && !latestByPrUrl.has(event.prUrl)) latestByPrUrl.set(event.prUrl, event);
    return false;
  });
  return readable ? [...latestByPrUrl.values()] : undefined;
}

/** Render local latest readiness only for PRs that remain actively watched. */
async function renderShippedPrsSection(repoPath: string, out: (line: string) => void): Promise<void> {
  const latest = await readLatestShippedPrReadiness(repoPath);
  if (latest === undefined) {
    out('  SHIPPED PRS: shipped-PR readiness unknown');
    return;
  }
  const activePrUrls = new Set((await readWatch(repoPath)).map((entry) => entry.prUrl));
  const needsAttention = latest.filter((event) => activePrUrls.has(event.prUrl) && event.verdict !== 'ready');
  if (needsAttention.length === 0) {
    out('  SHIPPED PRS: no shipped PRs need attention');
    return;
  }
  out('  SHIPPED PRS:');
  for (const event of needsAttention) out(`    • ${event.prUrl} — ${event.verdict} (${event.slug})`);
}

/**
 * Render the per-repo GATED section (Task 15, S5 HP-1/HP-2/NP-4/NP-5) by
 * reading `.daemon/gated.json` via `readGatedSnapshot` — read-only, no git/gh
 * spawns on this path. `unknown` results (missing/unreadable/version) render
 * explicit "gated state unknown" wording, never an implied all-clear.
 */
async function renderGatedSection(repoPath: string, out: (line: string) => void, clock: Clock): Promise<void> {
  const result = await readGatedSnapshot(repoPath);
  if (result.kind === 'unknown') {
    const reason =
      result.why === 'missing'
        ? 'no scan recorded'
        : result.why === 'unreadable'
          ? 'snapshot unreadable'
          : 'snapshot schema mismatch';
    out(`  GATED: gated state unknown — ${reason}`);
    return;
  }

  const age = formatGatedAge(result.writtenAt, clock());
  if (result.gated.length === 0 && result.repoWarnings.length === 0) {
    out(`  GATED: no specs are gated (as of ${age})`);
    return;
  }

  out(`  GATED (as of ${age}):`);
  for (const w of result.repoWarnings) out(gatedRepoLine(w));
  for (const g of result.gated) out(gatedSpecLine(g));
}

/**
 * Render the rolling attribution agreement rate (Task 18, Story 9) for one
 * repo, reading `.daemon/attribution-accuracy.jsonl` via
 * `summarizeAccuracyLedger`. Absent/empty ledger ⇒ nothing is printed — never
 * fabricate a 100% agreement rate when there is no evidence to compute one
 * from.
 */
async function renderAgreementLine(repoPath: string, out: (line: string) => void): Promise<void> {
  const ledgerPath = join(repoPath, '.daemon', 'attribution-accuracy.jsonl');
  const summary = await summarizeAccuracyLedger(ledgerPath);
  if (summary === null) return;
  const pct = (summary.agreementRate * 100).toFixed(1);
  out(`  attribution agreement: ${pct}% (n=${summary.sampleCount})`);
}

type ActiveChildStatusLabel = {
  child: ChildId;
  total: number;
  taskIds: readonly string[];
};

type StackTopologyStatus = { cause: SliceTopologyUnavailableCause };

/**
 * Resolve the one child whose ledger/status is visible. The cursor remains the
 * authority; sealed plan topology supplies the presentation scope.
 */
async function activeChildStatusLabel(
  featureRoot: string,
  slug: string,
): Promise<ActiveChildStatusLabel | StackTopologyStatus | undefined> {
  const topology = await loadSliceTopology(featureRoot, slug);
  if (topology.kind === 'unavailable') {
    return (await hasDurableChildState(featureRoot, slug)) === true ? { cause: topology.cause } : undefined;
  }
  if (topology.kind !== 'sliced' || topology.positions.length < 2) return undefined;
  const cursor = await resolveActiveChild(featureRoot, slug);
  if (cursor.kind !== 'active' && cursor.kind !== 'repair-pending') return undefined;
  const execution = resolveExecutionChild(cursor, slug);
  if (!('target' in execution)) return undefined;
  const executionChild = execution.target.child;
  return {
    child: executionChild,
    total: topology.positions.length,
    taskIds: Object.entries(topology.sliceMembership.taskSlices)
      .filter(([, position]) => position === executionChild)
      .map(([taskId]) => taskId),
  };
}

/**
 * Render cap accounting for every feature the durable dashboard model classifies
 * as in progress. The shared budget owns both cap calculation and growth
 * accounting, while the status view remains a non-persisting observation.
 */
async function renderPlanGrowthSection(repoPath: string, out: (line: string) => void): Promise<void> {
  const state = await scanInheritedState({
    worktreeBase: join(repoPath, '.worktrees'),
    processedDir: join(repoPath, '.daemon', 'processed'),
    discover: async () => [],
  });

  // A fresh authorization normally belongs to a halted feature; excluding it
  // would hide the only recovery budget the operator needs to inspect.
  const visibleFeatures = [...state.inProgress, ...state.halted].filter(
    (feature, index, features) => features.findIndex((item) => item.slug === feature.slug) === index,
  );
  for (const feature of visibleFeatures) {
    const featureRoot = join(repoPath, '.worktrees', feature.slug);
    const stackStatus = await activeChildStatusLabel(featureRoot, feature.slug);
    const activeChild = stackStatus && 'child' in stackStatus ? stackStatus : undefined;
    const child = activeChild?.child;
    const childStatus = activeChild
      ? ` child ${activeChild.child}/${activeChild.total}${activeChild.taskIds.length ? `; tasks ${activeChild.taskIds.join(', ')}` : ''}`
      : stackStatus && 'cause' in stackStatus
        ? ` stack unavailable: ${stackStatus.cause}`
        : '';
    // Lap allowances and the growth cap use the config the dispatching executor enforces (#3502, #3705).
    const config = await loadMergedConfig(repoPath);
    const ledger = await readKickbackLedger(featureRoot, child);
    try {
      const { growth, cap, capSource, authoredSource } = await readPlanGrowthBudget(
        featureRoot,
        config.ok ? config.config : ({} as HarnessConfig),
        { persist: false },
      );
      const byGate = Object.entries(growth.byGate)
        .map(([gate, count]) => `${gate}: ${count}`)
        .join(', ');
      const added = `added ${growth.added}${byGate ? ` (${byGate})` : ''}`;
      // The shared view is the sole pending-growth projection: status only
      // decides its compact presentation. An unresolved plan has no reliable
      // cap, so intentionally withhold its projection rather than inventing
      // one from an otherwise-raised ledger cap.
      const view = withPendingGrowth(
        { ...growth, cap: authoredSource === 'unresolved' ? null : cap, capSource, authoredSource },
        ledger.pendingRepair,
      );
      const pending = view.pendingGrowth;
      const pendingSummary =
        pending === undefined
          ? ''
          : `; pending ${pending.total} (${Object.entries(pending.byGate)
              .map(([gate, amount]) => `${gate} ${amount}`)
              .join(', ')})` + (pending.minimumRaise === undefined ? '' : `, minimum raise ${pending.minimumRaise}`);
      const summary =
        authoredSource === 'unresolved'
          ? `plan unresolved; ${added}${pendingSummary || (capSource === 'raised' ? `; remaining ${growth.remaining}/${cap}` : '')}`
          : `authored ${growth.authored}; ${added}; remaining ${view.remaining}/${cap}${pendingSummary}`;
      out(`  PLAN GROWTH [${feature.slug}${childStatus}]: ${summary}`);
    } catch (error) {
      out(
        `  PLAN GROWTH [${feature.slug}${childStatus}]: unavailable (` +
          `${error instanceof Error ? error.message : String(error)})`,
      );
    }
    if (activeChild) {
      try {
        const cascades = await readCascadeCounts(featureRoot, feature.slug);
        if (cascades.kind === 'unreadable') {
          out(`  RESTACK CASCADES [${feature.slug}]: unavailable (${cascades.detail})`);
        } else {
          const allowance = await resolveCascadeAllowanceForWorktree(featureRoot);
          out(
            `  RESTACK CASCADES [${feature.slug}]: ${renderCascadeSummary(cascades.counts, allowance).statusFragment}`,
          );
        }
      } catch (error) {
        out(
          `  RESTACK CASCADES [${feature.slug}]: unavailable (` +
            `${error instanceof Error ? error.message : String(error)})`,
        );
      }
    }
    const budgetConfig = config.ok ? config.config : ({} as HarnessConfig);
    const state = await readState(join(featureRoot, '.pipeline', 'conduct-state.json'));
    const tier = state.ok ? state.value.complexity_tier : undefined;
    const renderBudget = (gate: 'build_review' | 'prd_audit' | 'architecture_review_as_built') => {
      const entry = ledger.gates[gate];
      const pendingLaps = gate === 'build_review' ? 0 : (ledger.pendingRepair?.charges[gate]?.laps ?? 0);
      const view = renderKickbackBudgetView(
        entry,
        gate,
        kickbackBudgetFallbackLimit(gate, budgetConfig, tier),
        undefined,
        undefined,
        child,
        pendingLaps,
        gate === 'build_review' ? undefined : resolveRemediationLapAllowance(gate, budgetConfig, tier),
        ledger.verifiedRepairGrant === undefined
          ? undefined
          : {
              grant: ledger.verifiedRepairGrant,
              ...(ledger.verifiedRepairOutcome === undefined ? {} : { outcome: ledger.verifiedRepairOutcome }),
            },
      ).replace(/\n/g, ' | ');
      const allowance = entry?.capEvidence ? `Allowance: ${entry.capEvidence.allowance}; ` : '';
      out(`  KICKBACK BUDGET [${feature.slug}]: ${allowance}${view}`);
    };
    for (const gate of ['prd_audit', 'architecture_review_as_built'] as const) {
      if (isUnreadableKickbackLedger(ledger) || isUnreadableKickbackGate(ledger, gate)) {
        out(`  KICKBACK BUDGET [${feature.slug}]: ${gate}: budget unavailable (durable entry failed validation)`);
      } else {
        renderBudget(gate);
      }
    }
    const buildReview = ledger.gates.build_review;
    if (buildReview && (buildReview.capEvidence || (buildReview.adjustments?.length ?? 0) > 0)) {
      renderBudget('build_review');
    }
  }
}

/** Reuse the dashboard's state scan so status has no separate applicability parser. */
async function renderInapplicableSection(repoPath: string, out: (line: string) => void): Promise<void> {
  const state = await scanInheritedState({
    worktreeBase: join(repoPath, '.worktrees'),
    processedDir: join(repoPath, '.daemon', 'processed'),
    discover: async () => [],
  });
  for (const feature of [...state.halted, ...state.inProgress]) {
    for (const entry of feature.inapplicable ?? []) {
      out(`  inapplicable [${feature.slug}]: ${entry.step} — ${entry.reason}`);
    }
  }
}

/** Render persisted active steps only while the daemon owning them is live. */
export async function renderInFlightSection(
  repoPath: string,
  out: (line: string) => void,
  clock: () => Date,
): Promise<void> {
  const state = await scanInheritedState({
    worktreeBase: join(repoPath, '.worktrees'),
    processedDir: join(repoPath, '.daemon', 'processed'),
    discover: async () => [],
    now: () => clock().getTime(),
  });
  const now = clock().getTime();
  for (const feature of state.inProgress) {
    for (const step of feature.inFlight ?? []) {
      out(
        `  IN FLIGHT [${feature.slug}]: ${step.step} running ${formatHeartbeatAge(Math.max(0, now - step.startedAtMs))}`,
      );
    }
  }
}

/** Render child executor pins from their durable supervisor-owned records. */
export async function renderExecutorVersionsSection(repoPath: string, out: (line: string) => void): Promise<void> {
  // Status observes the installed engine which is actually running, not a
  // source tree which consumer repositories do not possess.
  const current = await currentTarget(installedConductorRoot()).catch(() => undefined);
  const supervisor = await readPidRecord(repoPath).catch(() => null);
  const entries = await listExecutorRecords(repoPath).catch(() => []);
  const dispatches = await readFile(join(repoPath, '.daemon', 'events.jsonl'), 'utf8')
    .then((content) =>
      content.split('\n').flatMap((line) => {
        try {
          const event = JSON.parse(line) as { type?: unknown; slug?: unknown; engineVersionId?: unknown };
          return event.type === 'feature_dispatch_started' && typeof event.slug === 'string'
            ? [
                {
                  slug: event.slug,
                  version: typeof event.engineVersionId === 'string' ? event.engineVersionId : 'unknown',
                },
              ]
            : [];
        } catch {
          return [];
        }
      }),
    )
    .catch(() => [] as Array<{ slug: string; version: string }>);
  if (entries.length === 0 && !supervisor && dispatches.length === 0) return;
  out(`  EXECUTOR ENGINE CURRENT: ${current ?? 'unknown'}`);
  if (supervisor) {
    const version = versionIdFromEngineDir(supervisor.engineDir);
    const older =
      current !== undefined && version !== VERSION_UNKNOWN && version !== current ? ' (older than current)' : '';
    out(`  SUPERVISOR ENGINE: ${version}${older}`);
  }
  for (const entry of entries) {
    if (entry.kind === 'unreadable') {
      out(`  EXECUTOR [${entry.slug}]: version unknown — record unreadable`);
      continue;
    }
    const older = current !== undefined && entry.record.engineVersionId !== current ? ' (older than current)' : '';
    out(`  EXECUTOR [${entry.slug}]: ${entry.record.engineVersionId}${older}`);
  }
  // Legacy dispatch records predate engineVersionId. Render their absence as
  // an explicit unknown instead of silently pretending they were current.
  for (const dispatch of dispatches) out(`  DISPATCH [${dispatch.slug}]: engine ${dispatch.version}`);
}

/**
 * `conduct daemon status` — read-only sweep of the registry. Always exits 0
 * (stale/missing entries are reported, not errors). Returns the rows for testing.
 */
export async function runDaemonStatus(deps: DaemonStatusDeps = {}): Promise<{ code: number; rows: DaemonStatusRow[] }> {
  const out = deps.out ?? ((l: string) => console.log(l));
  const registryPath = deps.registryPath ?? resolveRegistryPath();
  const clock = deps.clock ?? (() => new Date());

  let records: ProjectRecord[];
  try {
    records = await readRegistry(registryPath);
  } catch (err) {
    out(`Could not read registry at ${registryPath}: ${(err as Error).message}`);
    return { code: 1, rows: [] };
  }

  if (records.length === 0) {
    out('No projects registered. Use `conduct register [path]` to add one.');
    return { code: 0, rows: [] };
  }

  const rows: DaemonStatusRow[] = [];
  for (const record of records) {
    const row = await computeStatusRow(record, deps.kill, deps.hasSessionProbe, deps.paneDeadProbe);
    const timeline = await readDaemonTimeline(record.path);
    if ('event' in timeline) {
      const newest = [...(timeline.event ?? [])].reverse();
      if ((row.state === 'dead-pane' || row.liveness === 'stale') && row.pid !== undefined) {
        const exit = newest.find(
          (entry): entry is DaemonExitRecord => entry.type === 'daemon_exited' && entry.pid === row.pid,
        );
        if (exit) row.lastExit = exit;
      }
      const sample = newest.find(
        (entry): entry is DaemonMemorySample =>
          entry.type === 'daemon_memory_sample' && isDaemonSourceMemorySample(entry),
      );
      if (sample) row.lastMemorySample = sample;
      row.skippedUnparseable = timeline.skipped;
    }
    rows.push(row);
    out(formatStatusRow(row));
    // path-missing repos have no `.daemon/` directory to read from — never
    // attempt the snapshot read for them (AC: "path-missing repo skips the read").
    if (row.liveness !== 'path-missing') {
      await renderReadOnlyReviewCapabilitySection(record.path, out);
      await renderGatedSection(record.path, out, clock);
      await renderBlockedSection(record.path, out, clock);
      await renderShippedPrsSection(record.path, out);
      await renderAgreementLine(record.path, out);
      await renderInapplicableSection(record.path, out);
      if (row.liveness === 'running') {
        await renderRootRefreshSection(record.path, out);
        await renderInFlightSection(record.path, out, clock);
        await renderExecutorVersionsSection(record.path, out);
      }
      await renderPlanGrowthSection(record.path, out);
    }
  }
  return { code: 0, rows };
}

// ─────────────────────────────────────────────────────────────────────────────
// logs
// ─────────────────────────────────────────────────────────────────────────────

export interface DaemonLogsArgs {
  /** Target repo path; defaults to cwd. Ignored when `all` is set. */
  repo?: string;
  follow: boolean;
  all: boolean;
  /** Lines to show (non-follow). Defaults to all current-file lines. */
  lines?: number;
}

export interface DaemonLogsDeps {
  registryPath?: string;
  cwd?: string;
  out?: (line: string) => void;
  /** Resolve when following should stop (tests). Defaults to a SIGINT promise. */
  untilStop?: Promise<void>;
}

/** Print the tail of one repo's log to `out`. Returns an exit-code contribution. */
async function printRepoTail(
  repoPath: string,
  lines: number,
  out: (l: string) => void,
  withHeader: boolean,
): Promise<number> {
  if (withHeader) out(`==> ${repoPath} <==`);
  const res = await tailDaemonLog(repoPath, lines);
  if (res.status === 'missing') {
    out(`(no daemon log yet for ${repoPath})`);
    return 0;
  }
  if (res.status === 'unreadable') {
    out(`Could not read daemon log for ${repoPath}: ${res.error}`);
    return 1;
  }
  for (const line of res.lines) out(line);
  return 0;
}

/**
 * `conduct daemon logs [--repo <p>] [--follow] [--all]`. Reads `.daemon/daemon.log`
 * for one repo (default cwd) or every registered repo (`--all`). `--follow`
 * streams appended lines (single repo only) until interrupted.
 */
export async function runDaemonLogs(args: DaemonLogsArgs, deps: DaemonLogsDeps = {}): Promise<number> {
  const out = deps.out ?? ((l: string) => console.log(l));
  const cwd = deps.cwd ?? process.cwd();
  const lines = args.lines ?? 0; // 0 → all current-file lines

  if (args.all) {
    const registryPath = deps.registryPath ?? resolveRegistryPath();
    let records: ProjectRecord[];
    try {
      records = await readRegistry(registryPath);
    } catch (err) {
      out(`Could not read registry at ${registryPath}: ${(err as Error).message}`);
      return 1;
    }
    if (records.length === 0) {
      out('No projects registered.');
      return 0;
    }
    if (args.follow) {
      out('--follow is not supported with --all; showing a static snapshot.');
    }
    let code = 0;
    for (const record of records) {
      code = (await printRepoTail(record.path, lines, out, true)) || code;
    }
    return code;
  }

  const target = args.repo ?? cwd;
  const code = await printRepoTail(target, lines, out, false);

  if (args.follow) {
    // Follow from current EOF so only newly-appended lines stream.
    let startOffset = 0;
    try {
      startOffset = (await stat(daemonLogPath(target))).size;
    } catch {
      startOffset = 0; // log not created yet — follow from the top
    }
    // unref: false — the poll timer is the only thing holding the event loop
    // open while following; a SIGINT listener does not keep node alive, so an
    // unref'd follower would exit immediately after the snapshot.
    const handle = followDaemonLog(target, (l) => out(l), { startOffset, unref: false });
    const stop = deps.untilStop ?? waitForSigint();
    await stop;
    handle.stop();
  }

  return code;
}

/** Resolve when the user presses Ctrl-C (SIGINT). Used to end `logs --follow`. */
function waitForSigint(): Promise<void> {
  return new Promise<void>((resolve) => {
    process.once('SIGINT', () => resolve());
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// dispatch — mirrors registry-cli's detect/dispatch (hand-rolled argv parsing)
// ─────────────────────────────────────────────────────────────────────────────

export type DaemonDispatch =
  | { kind: 'status' }
  | { kind: 'logs'; repo?: string; follow: boolean; all: boolean; lines?: number }
  | { kind: 'stories-refs'; repo?: string };

/**
 * Detect a `conduct daemon <status|logs|stories-refs …>` observability sub-subcommand. Returns
 * null for anything else — including the bare `conduct daemon …` *run* command
 * (handled by `detectDaemonCommand` in daemon-command.ts), which has no
 * `status`/`logs` second positional. index.ts checks this BEFORE the run command
 * so `daemon status`/`logs` are never dispatched as a daemon launch.
 */
export function detectDaemonObserveCommand(argv: string[]): DaemonDispatch | null {
  const args = argv.slice(2);
  if (args[0] !== 'daemon') return null;
  const sub = args[1];
  if (sub === 'status') return { kind: 'status' };
  if (sub === 'stories-refs') {
    const rest = args.slice(2);
    let repo: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === '--repo') {
        repo = rest[i + 1];
        i++;
      } else if (arg.startsWith('--repo=')) {
        repo = arg.slice('--repo='.length);
      }
    }
    return { kind: 'stories-refs', repo };
  }
  if (sub === 'logs') {
    const rest = args.slice(2);
    let repo: string | undefined;
    let follow = false;
    let all = false;
    let lines: number | undefined;
    // A non-numeric or non-positive count is ignored (undefined → whole file)
    // rather than silently truncating the snapshot to nothing.
    const parseLines = (raw: string | undefined): number | undefined => {
      const n = Number(raw);
      return Number.isInteger(n) && n > 0 ? n : undefined;
    };
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === '--follow' || a === '-f') follow = true;
      else if (a === '--all') all = true;
      else if (a === '--repo') {
        repo = rest[i + 1];
        i++;
      } else if (a.startsWith('--repo=')) {
        repo = a.slice('--repo='.length);
      } else if (a === '--lines' || a === '-n') {
        lines = parseLines(rest[i + 1]);
        i++;
      } else if (a.startsWith('--lines=')) {
        lines = parseLines(a.slice('--lines='.length));
      }
    }
    return { kind: 'logs', repo, follow, all, lines };
  }
  return null;
}

export interface DaemonStoriesRefsArgs {
  /** Target repo path; defaults to cwd. */
  repo?: string;
}

export interface DaemonStoriesRefsDeps {
  cwd?: string;
  out?: (line: string) => void;
  err?: (line: string) => void;
  scan?: (repoPath: string) => Promise<StoriesRefsScan>;
}

/**
 * `conduct daemon stories-refs [--repo <path>]` — report committed specs whose
 * Stories references cannot resolve at the daemon's pinned base. This is an
 * observe-only command: findings are a completed report, not an error.
 */
export async function runDaemonStoriesRefs(
  args: DaemonStoriesRefsArgs,
  deps: DaemonStoriesRefsDeps = {},
): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));
  let scan: StoriesRefsScan;
  try {
    scan = await (deps.scan ?? scanStoriesRefs)(args.repo ?? deps.cwd ?? process.cwd());
  } catch (error) {
    err(`stories-refs: scan failed — ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (scan.kind !== 'ok') {
    err(`stories-refs: scan failed — ${scan.reason}`);
    return 1;
  }

  for (const line of renderStoriesRefsReport(scan)) out(line);
  if (scan.broken.length === 0) {
    out('stories-refs: clean — no spec has an unresolvable Stories reference');
  }
  return 0;
}

export async function dispatchDaemonObserve(d: DaemonDispatch): Promise<number> {
  if (d.kind === 'status') {
    const { code } = await runDaemonStatus();
    return code;
  }
  if (d.kind === 'stories-refs') return runDaemonStoriesRefs({ repo: d.repo });
  return runDaemonLogs({ repo: d.repo, follow: d.follow, all: d.all, lines: d.lines });
}
