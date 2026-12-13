import { createHash } from 'node:crypto';
import { execFile as execFileCb } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readdir, readFile, readlink, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { redactSafetyText } from '../safety-diagnostics.js';
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  PI_PROVIDER,
  requireProviderCapability,
  type BuiltInProviderId,
  type ProviderWith,
} from '../../execution/provider-catalog.js';
import { type ContainmentVerdict } from './live-containment.js';
import type { SelfHostProviderId } from './provider-home.js';

const execFile = promisify(execFileCb);

interface Surface {
  root: string;
  label: string;
  exclude: readonly string[];
  excludeDirectoryBasenames?: readonly string[];
  semanticEmptyJson?: readonly string[];
  manifest: readonly Entry[];
}
interface Entry {
  path: string;
  digest: string;
}
interface Manifest {
  entries: readonly Entry[];
  elapsedMs: number;
  fileCount: number;
}
export interface LiveBoundarySnapshot {
  readonly surfaces: readonly Surface[];
  readonly measurements: readonly { label: string; elapsedMs: number; fileCount: number }[];
  /** Containment is specific to the live checkout that was probed. */
  readonly containmentByLiveCheckout?: ReadonlyMap<string, ContainmentVerdict>;
}

/**
 * Volatile paths the harness WRITES ITSELF while a self-hosted build runs.
 * Fingerprinting them made the guard fail on its own bookkeeping (#985) — the
 * canary halted at the exact millisecond the daemon appended to `.daemon/`:
 *   `.git`       — the shared git dir; commits/fetches made from inside the
 *                  sandboxed worktree rewrite objects/refs/logs/index here.
 *   `.daemon`    — daemon runtime state; `daemon.log` is appended continuously.
 *   `.worktrees` — the per-feature checkouts the build is SUPPOSED to mutate;
 *                  they only fall inside this surface because the live checkout
 *                  and the project root are the same directory.
 *   `.pipeline`  — per-run pipeline state (task-status, evidence sidecar, gate
 *                  verdicts, `.memory-count-at-start`). The daemon writes into
 *                  the LIVE checkout's own `.pipeline/` while a self-host build
 *                  is in flight, so fingerprinting it halts the run on the
 *                  harness's own bookkeeping.
 *   `.claude/worktrees`
 *                — the throwaway checkouts agents isolate into. They live under
 *                  the live checkout but are NOT reached by `.worktrees` above,
 *                  so isolating an agent tripped the guard mid-run. Scoped to
 *                  this SUBTREE deliberately: `.claude/settings.json` and
 *                  `.claude/hooks/` are harness state the guard must protect,
 *                  and excluding all of `.claude` would blind it to them.
 *   `src/conductor/dist-versions`
 *                — generated versioned distribution snapshots. Scoped to this
 *                  exact subtree so same-named source directories elsewhere
 *                  remain fingerprinted.
 *   `src/conductor/.vitest-tmp`
 *                — Vitest's disposable per-run storage (`scripts/vitest-temp.mjs`).
 *                  Any test run in the live checkout creates, sweeps, and removes
 *                  `ai-conductor-vitest-run-*` roots here, so a run that started
 *                  before the baseline and finished during a build halted it as
 *                  drift (a run root's removed `.owner` marker). Scoped
 *                  to this exact subtree like `dist-versions`.
 *   `node_modules` — dependency and tool-cache trees at any nesting depth. The
 *                    exact directory basename is excluded; lookalikes remain
 *                    fingerprinted, and `.gitignore` is deliberately not used.
 * None of these is harness SOURCE, so everything the guard exists to protect
 * stays fingerprinted. After a mismatch, tracked Git modifications/deletions
 * (`M`/`D`) on this surface are treated as operator edits and do not halt;
 * untracked paths and indeterminate/failed Git classification still halt
 * fail-closed. Git cannot identify the writer, so an escaped process rewriting
 * already-tracked content is indistinguishable from an operator edit and is
 * the accepted residual gap in this guard.
 */
export const LIVE_CHECKOUT_VOLATILE: readonly string[] = [
  '.git',
  '.daemon',
  '.worktrees',
  '.pipeline',
  '.claude/worktrees',
  'src/conductor/dist-versions',
  'src/conductor/.vitest-tmp',
];
const LIVE_CHECKOUT_VOLATILE_DIRECTORY_BASENAMES: readonly string[] = ['node_modules'];

/**
 * Noise the CURRENT provider's home accumulates from parties OTHER than the
 * sandboxed build: an unrelated interactive session sharing the machine, or a
 * background job the provider CLI runs on its own schedule. Unlike
 * `LIVE_CHECKOUT_VOLATILE` above, this surface is a LEAK DETECTOR — the
 * sandboxed build gets a throwaway provider home, so the LIVE home should
 * never change at all. Excluding a path here therefore trades away real
 * detection power, not just harness self-bookkeeping; see
 * `.docs/architecture/sequences/provider-neutral-self-host-isolation-907.md`.
 *
 * Every entry below is usage/log/cache telemetry that a genuine leak would
 * not plausibly announce itself through on its own — it is written by any
 * concurrent Claude process regardless of whether a self-host build is
 * running. Verified for #907: 18 files under a live `~/.claude` changed in a
 * 12-minute window during a real self-host run, written by an unrelated
 * interactive session and background jobs, not the sandboxed build:
 * `settings.json`, `history.jsonl`, `.last-cleanup`,
 * `plugins/known_marketplaces.json`, `shell-snapshots/*`, `backups/*`,
 * `sessions/*`. The remaining entries are the same category of noise,
 * confirmed by read-only inspection of a live `~/.claude` (file purpose +
 * observed churn), not by a second incident.
 *
 * DELIBERATELY NOT excluded, despite being verified noise in that same
 * incident: `settings.json`. It is genuinely ambiguous — most of the time an
 * unrelated interactive session changing a permission or hook setting, but a
 * self-host process reaching back and rewriting operator config/hooks is
 * exactly what this surface exists to catch. There is no clean way to tell
 * those apart from a diff alone. Excluding it would blind the guard to a
 * real leak into the most sensitive file this surface protects; keeping it
 * fingerprinted means an interactive settings change can trip a concurrent
 * build. This implementation keeps detection: `settings.json`,
 * `settings.local.json`, `CLAUDE.md`, `rules/`, `skills/`, and any other
 * config-like path not listed below stay fingerprinted.
 *
 * `file-history` added after five halts on 2026-07-28 (build_review,
 * maintain-documentation and three `architecture_review_as_built` steps, all
 * dispatched `via claude`). Every halt window contained fresh
 * `file-history/<session-uuid>/<hash>@vN` entries written by UNRELATED
 * interactive sessions — the CLI snapshots every file it edits there, so any
 * concurrent session editing a file tripped the guard. The sandboxed build
 * writes its own snapshots under its throwaway `CLAUDE_CONFIG_DIR`, so
 * excluding this costs no leak detection: the subtree holds edited-file
 * content only, never config, hooks, or credentials. `paste-cache` is the
 * same category (per-session scratch for large pasted inputs).
 *
 * `downloads`, `settings.json.bak` and `ai-conductor.config.json` were left
 * fingerprinted: no churn was observed for them, and the latter two are
 * config-like — a self-host process rewriting harness config in the operator
 * home is exactly what this surface exists to catch.
 *
 * #3096: `remote-settings.json` is policy config like `policy-limits.json`,
 * but two 2026-10-10 self-host halts found Claude refreshing its semantically
 * empty root file between zero bytes and `{}`. It is normalized rather than
 * excluded, so managed-settings content stays fingerprinted.
 */
const CLAUDE_PROVIDER_STATE_VOLATILE: readonly string[] = [
  'history.jsonl', // append-only prompt/response log for every session on the machine
  '.last-cleanup', // background cleanup job's last-run timestamp
  'plugins/known_marketplaces.json', // marketplace list cache refreshed by CLI startup/polling
  'plugins/marketplaces', // per-marketplace catalog (marketplace.json, .gcs-sha) the
  // CLI re-syncs on its own schedule — same cache-churn
  // category as known_marketplaces.json above, not operator
  // config; verified 2026-07-29 as the sole diff (2 changed,
  // 0 added/removed) behind a false live-boundary halt
  'shell-snapshots', // per-session recorded shell env for the Bash tool
  'backups', // rolling `.claude.json.backup.*` snapshots the CLI writes on its own save cycle
  'sessions', // per-process session index files, one per running Claude process
  'session-env', // per-session scratch env directories; churns continuously with any session
  'projects', // per-project session transcripts, appended on every turn of every session
  'tasks', // background task/loop bookkeeping (.lock/.highwatermark), unrelated to the build
  '.last-update-result.json', // auto-updater's last-run result stamp
  'stats-cache.json', // usage/statistics aggregation cache
  'mcp-needs-auth-cache.json', // cache of which MCP servers still need an auth prompt
  'cache', // misc read-through caches (issue lists, changelog mirrors, etc.)
  'file-history', // per-session snapshots of every file any concurrent session edits
  'paste-cache', // per-session scratch for large pasted inputs
  'skills/synced/**/.last-complete-round', // claude.ai skill-sync round marker; see below
  // Plugin-sync BOOKKEEPING under ~/.claude/plugins — catalog/directory caches,
  // sweep stamps, bucket markers, and per-bucket sync metadata — that the CLI
  // rewrites on its own plugin-sync cycle. Excluded as one category because each
  // file was otherwise found one false halt at a time on 2026-10-10:
  // `.last-complete-round` (unretryable-input-routing-never-fires-outside-thre,
  // build-loop-cannot-complete-a-feature-child-by-chil), then
  // `plugin-directory-cache-v2.json` + `synced/<id>/.marketplaces.json`
  // (medium-tier-evaluator-policy-enforce-at-the-conduc). Patterns are
  // segment-anchored (see `matchesSegmentPattern`), so a renamed cache version
  // still matches. STAY FINGERPRINTED: `plugins/installed_plugins.json` (what is
  // installed), `plugins/cache/` (installed plugin code), and every synced
  // plugin content file. (`plugins/store` is excluded separately, below.)
  'plugins/plugin-*-cache*.json',
  'plugins/.last_inuse_sweep',
  'plugins/synced/.bucket-*',
  'plugins/synced/**/.marketplaces.json',
  'plugins/synced/**/.last-complete-round',
  'plugins/store', // per-plugin runtime key/value state the CLI's BUILT-IN plugins write, one
  // `cc-plugin-<name>_builtin-<hash>.json` each. Usage telemetry, not
  // installed plugin content: the agents-md plugin rewrites its file
  // (`{"usage-rows-queued": "<uuid> claude-md-or-agents-md ok"}`) whenever
  // ANY Claude session on the machine reads CLAUDE.md/AGENTS.md, so every
  // concurrent session trips the guard. No config, hook wiring, skills,
  // or credential material lives here. Verified 2026-12-13 as the sole
  // diff ("0 added, 0 removed, 1 changed: changed
  // plugins/store/cc-plugin-agents-md_builtin-b049b47b3618.json") behind
  // 2 false halts, one discarding a 19-minute build_review run. Only this
  // subtree: `installed_plugins.json`, `plugins/cache/` and synced plugin
  // content stay fingerprinted.
  'policy-limits.json.stamp.json', // fetch stamp the CLI rewrites on its own policy-limits refresh
  // cycle; verified 2026-09-25 as the sole diff ("changed
  // policy-limits.json.stamp.json", 3 occurrences) behind a false
  // halt of custom-build-review-rubrics-cannot-run-off-linux-o.
  // Only the stamp is excluded: `policy-limits.json` itself is
  // policy config and stays fingerprinted.
  'policy-limits.json.stamp.json.tmp.*', // atomic-write temp files the same refresh leaves behind
  'policy-limits.json.signature.json', // signature sidecar the CLI rewrites on its policy-limits
  'policy-limits.json.signature-iat.json', // refresh; verified 2026-10-20 as the sole diff behind 4
  // false halts across two self-host features (#3323).
  // `policy-limits.json` itself stays fingerprinted.
  'remote-settings.json.synced-at', // epoch-ms stamp the CLI rewrites on every remote-settings
  // sync; verified 2026-10-14 as the sole diff ("changed
  // remote-settings.json.synced-at") behind 2 false halts.
  // `remote-settings.json` itself stays fingerprinted (#3096).
];

/** Codex counterpart of `CLAUDE_PROVIDER_STATE_VOLATILE` — same leak-detector caveat applies. */
const CODEX_PROVIDER_STATE_VOLATILE: readonly string[] = [
  'history.jsonl', // append-only prompt/response log for every session on the machine
  'sessions', // per-day session transcripts under sessions/YYYY/MM/DD
  'shell_snapshots', // per-session recorded shell env for the exec tool
  'cache', // read-through app-directory/server-info/tools/plugin-catalog caches
  'plugins/cache', // installed-plugin cache refreshed on CLI startup
  'plugins/.remote-plugin-install-staging', // transient staging dir for plugin installs
  'mcp-oauth-locks', // ephemeral lock files for the MCP oauth flow, not credential material
  'thread-writer-locks', // one zero-byte lock per OPEN Codex thread, created and deleted by the
  // CLI as threads come and go. Same category as mcp-oauth-locks above:
  // no config, no hook wiring, no credential material — the file's very
  // existence is the whole signal, and its content is always empty.
  // Verified 2026-08-10 as the sole diff ("4 added, 0 removed, 0 changed")
  // behind a false halt that discarded a build whose step had already
  // succeeded. Because the locks vanish when their thread closes, the halt
  // fired only when a concurrent session happened to hold a thread open at
  // a dispatch boundary — intermittent, and unattributable from the reason.
  '.tmp', // plugin-sync staging/lock files written by the CLI's own updater
  'tmp', // scratch dir (e.g. `arg0`) written by the CLI at startup
  'packages/standalone', // self-update installer bookkeeping (current release, install lock)
  'models_cache.json', // cache of available models, refreshed periodically
  'session_index.jsonl', // append-only {id, thread_name, updated_at} index of every Codex thread on
  // the machine — a session log like history.jsonl, no config, hooks, or
  // credentials. Every Codex session appends on thread start/rename, so any
  // concurrent session (a sibling daemon feature or the operator) trips the
  // guard. Verified 2026-10-10 as the sole diff ("0 added, 0 removed,
  // 1 changed: changed session_index.jsonl") behind 12 false halts across
  // 10 features in one day (codex-cli 0.160.1).
  'app-server-daemon/daemon-updater.stderr.log', // JSONL log the background self-updater appends
  // to every hour (installer_fetch/installer_run/package_selected). Only
  // this log: the daemon's pid files and socket link stay fingerprinted.
  // Verified 2026-11-20 as the sole diff behind 9 false halts across 5
  // features — any self-host build spanning the updater's hourly tick halted.
  'tui-thread-reference-capabilities', // one zero-byte marker per Codex thread id, added as threads
  // open — same category as thread-writer-locks. Verified 2026-11-20 as
  // the sole diff ("1 added") behind 3 false halts.
  'app-server-daemon/daemon.stderr.log', // the app-server daemon's own stderr log, sibling of the
  // updater log above: ERROR lines ("failed to refresh available models:
  // request timed out", "write_stdin failed: Unknown process id") appended
  // by the long-lived daemon whenever any Codex session misbehaves.
  // Verified 2026-12-13 as the sole diff ("0 added, 0 removed, 1 changed:
  // changed app-server-daemon/daemon.stderr.log") behind a false halt.
  // The daemon's pid files and socket link stay fingerprinted.
  'app-server-daemon/daemon.stderr.log.previous', // the same log's rotation target, rewritten when
  // the daemon restarts; entries match exact-or-subtree, so the rotated
  // name needs its own entry.
  'slash_command_usage.json', // recency lists the TUI rewrites on every slash command / @-mention in
  'mention_usage.json', // ANY Codex session: a JSON array of command names (`["model","clear"]`)
  // and one of mentioned file paths. Usage history like history.jsonl —
  // no config, hook wiring, or credential material. Verified 2026-12-13
  // as the sole diff ("0 added, 0 removed, 2 changed: changed
  // mention_usage.json; changed slash_command_usage.json") behind 2
  // false halts. Their zero-byte `.lock` siblings showed no churn and
  // stay fingerprinted.
  // Codex's own SQLite stores at the provider-state ROOT — `goals_1`, `logs_2`,
  // `memories_1`, `state_5` today — plus their WAL sidecars, written continuously
  // by any running session. Matched by pattern rather than enumerated because the
  // trailing digit is Codex's SCHEMA GENERATION: when Codex bumps one (`state_5`
  // -> `state_6`) or adds a store, the enumerated name stops matching, the new
  // file churns through its `-wal`/`-shm`, and every self-host build halts until
  // the list is patched. `*` matches a root-level basename only (see
  // `isExcluded`), so nothing under a subdirectory is affected and the live
  // checkout surface — which declares no patterns — is untouched.
  '*.sqlite',
  '*.sqlite-shm',
  '*.sqlite-wal',
  '*.sqlite-journal',
];

/**
 * DELIBERATELY NOT excluded for Codex, for the same reason as Claude's
 * `settings.json`: `config.toml` (provider config) and `hooks.json` (hook
 * wiring — executes code) stay fingerprinted even though an unrelated
 * interactive Codex session editing either of them will trip a concurrent
 * build. `rules/`, `.sandbox_migration`, `installation_id`, and
 * `version.json` also stay fingerprinted: no churn was observed for them, so
 * excluding them buys no false-positive relief and would only cost
 * detection.
 */
export const PROVIDER_STATE_VOLATILE: Readonly<Record<SelfHostProviderId, readonly string[]>> = {
  [CLAUDE_PROVIDER]: CLAUDE_PROVIDER_STATE_VOLATILE,
  [CODEX_PROVIDER]: CODEX_PROVIDER_STATE_VOLATILE,
  [PI_PROVIDER]: ['sessions', 'models-store.json'],
};

const PROVIDER_STATE_VOLATILE_DIRECTORY_BASENAMES: Readonly<Record<SelfHostProviderId, readonly string[]>> = {
  /**
   * Lock-marker directories the provider CLI writes ANYWHERE under its home, one
   * file per live process (`plugins/cache/<marketplace>/<plugin>/<version>/.in_use/<pid>`).
   * Excluded by BASENAME rather than by path because the exclusion matcher is
   * deliberately root-level only, and these markers sit several levels deep.
   *
   * This is the narrow form on purpose. Codex's list excludes all of
   * `plugins/cache`; the Claude surface keeps every byte of installed plugin
   * content fingerprinted, because a self-host process rewriting a plugin's
   * skills or hooks in the operator home is exactly what this surface exists to
   * catch. Verified 2026-08-18 behind a false halt (`added
   * plugins/cache/claude-plugins-official/skill-creator/unknown/.in_use/1001617`):
   * of 348 files under a live `plugins/cache`, the ONLY paths that changed in the
   * preceding day were `.in_use` markers, each written by a concurrent Claude
   * process that no longer exists. Widen this only with the same kind of
   * observed-churn evidence.
   */
  [CLAUDE_PROVIDER]: ['.in_use'],
  [CODEX_PROVIDER]: ['.in_use'],
  [PI_PROVIDER]: [],
};

const PROVIDER_STATE_SEMANTIC_EMPTY_JSON: Readonly<Record<SelfHostProviderId, readonly string[]>> = {
  [CLAUDE_PROVIDER]: ['remote-settings.json'],
  [CODEX_PROVIDER]: [],
  [PI_PROVIDER]: [],
};

function providerStateVolatile(provider: ProviderWith<'selfHost'> | undefined): readonly string[] {
  return provider ? PROVIDER_STATE_VOLATILE[provider.id] : [];
}

function providerStateVolatileDirectoryBasenames(provider: ProviderWith<'selfHost'> | undefined): readonly string[] {
  return provider ? PROVIDER_STATE_VOLATILE_DIRECTORY_BASENAMES[provider.id] : ['.in_use'];
}

function providerStateSemanticEmptyJson(provider: ProviderWith<'selfHost'> | undefined): readonly string[] {
  return provider ? PROVIDER_STATE_SEMANTIC_EMPTY_JSON[provider.id] : [];
}

/**
 * True iff `path` matches `pattern` segment for segment, where `*` stands for any
 * run of non-separator characters. Deliberately SEGMENT-ANCHORED: the path must
 * have exactly as many `/`-separated segments as the pattern, so a pattern can
 * never reach into a deeper subdirectory and silently blind the guard. A
 * root-level pattern such as `*.sqlite` therefore still matches only root-level
 * basenames and never (say) `skills/evil/state_9.sqlite`.
 */
function matchesSegmentPattern(path: string, pattern: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`^${source}$`).test(path);
}

/**
 * True iff `path` sits anywhere under `prefix` AND its basename is exactly
 * `basename` — the `<prefix>/**`+`/<basename>` exclusion form (any depth). It excludes ONE
 * named marker, never the subtree around it.
 *
 * Its users are the `.last-complete-round` entries under Claude's `skills/synced` and
 * `plugins/synced`. Claude Code syncs
 * claude.ai skills into `skills/synced/<bucket-uuid>/` and writes, then deletes,
 * a `.last-complete-round` marker every sync round. Verified 2026-09-25 as the
 * sole diff (`1 added / 1 removed: skills/synced/<bucket-uuid>/.last-complete-round`)
 * behind 9 false halts across the features custom-build-review-rubrics-cannot-run-off-linux-o
 * and post-plan-decide-amendments-never-reconcile-with-t. The synced skill
 * content itself (SKILL.md, manifest.json, scripts) stays fingerprinted: a
 * self-host process rewriting an operator skill is exactly what this surface
 * exists to catch. Widen this only with the same kind of observed-churn evidence.
 */
function matchesNestedBasename(path: string, prefix: string, basename: string): boolean {
  return path.startsWith(`${prefix}/`) && path.slice(path.lastIndexOf('/') + 1) === basename;
}

/**
 * True iff `path` (root-relative, POSIX-ish) is an excluded path, sits under one,
 * matches a nested-basename marker (see `matchesNestedBasename`), or matches a segment-anchored `*` pattern (see `matchesSegmentPattern`). An exclusion entry containing `*` is a
 * pattern; every other entry keeps the exact-or-prefix semantics it always had.
 */
function isExcluded(path: string, exclude: readonly string[]): boolean {
  return exclude.some((ex) =>
    ex.includes('/**/')
      ? matchesNestedBasename(path, ex.slice(0, ex.indexOf('/**/')), ex.slice(ex.indexOf('/**/') + 4))
      : ex.includes('*')
        ? matchesSegmentPattern(path, ex)
        : path === ex || path.startsWith(`${ex}/`),
  );
}

/**
 * How many entries one fingerprint pass digests at once, and how many bytes of each it holds.
 * Together they bound a pass's file-content memory at `FINGERPRINT_DIGEST_CONCURRENCY *
 * FINGERPRINT_READ_CHUNK_BYTES` whatever sits under the surface. Reading every file whole under
 * one `Promise.all` made peak RSS track the surface's TOTAL bytes: Codex keeps a ~290 MB binary
 * per auto-updated release under `packages/app-server-daemon/releases`, so a pass reached 6-11 GB
 * and the kernel OOM-killed the daemon (#3728).
 */
const FINGERPRINT_DIGEST_CONCURRENCY = 8;
const FINGERPRINT_READ_CHUNK_BYTES = 1024 * 1024;

const sha256 = (content: Buffer | string): string => createHash('sha256').update(content).digest('hex');

/** sha256 of a file's bytes, read as a stream: identical to hashing the whole file, at chunk-sized memory. */
async function streamedFileDigest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { highWaterMark: FINGERPRINT_READ_CHUNK_BYTES })) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

/**
 * Digest for one walked entry. A socket, FIFO, or device (directly or through a
 * symlink) is fingerprinted by its kind and link target, never read: reading a socket throws
 * ENXIO and reading a FIFO blocks. Codex's managed app-server leaves exactly such a link at
 * `app-server-control/app-server-control.sock` while an operator session is open.
 *
 * `semanticEmptyJson` names the few small config files whose parsed content decides the digest;
 * only those are read whole. Every other file is streamed.
 */
async function entryDigest(file: string, semanticEmptyJson: boolean): Promise<string> {
  const info = await stat(file).catch(() => undefined);
  if (info && !info.isFile() && !info.isDirectory()) {
    const kind = info.isSocket() ? 'socket' : info.isFIFO() ? 'fifo' : 'device';
    return sha256(`special:${kind}:${await readlink(file).catch(() => '')}`);
  }
  try {
    if (!semanticEmptyJson) return await streamedFileDigest(file);
    const bytes = await readFile(file);
    return isSemanticEmptyJson(bytes) ? sha256('semantic-empty-json') : sha256(bytes);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EISDIR' || code === 'ENOENT') return sha256(await readlink(file));
    throw error;
  }
}

/**
 * `Promise.all(items.map(fn))` with at most `limit` calls in flight; results keep `items` order.
 * After a rejection no further item is started.
 */
async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index] as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function isSemanticEmptyJson(bytes: Buffer): boolean {
  const text = bytes.toString('utf8').trim();
  if (text === '') return true;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) && Object.keys(parsed).length === 0;
  } catch {
    return false;
  }
}

async function manifest(
  root: string,
  exclude: readonly string[],
  excludeDirectoryBasenames: readonly string[] = [],
  semanticEmptyJson: readonly string[] = [],
): Promise<Manifest> {
  const startedAt = performance.now();
  // Filter DURING the walk: an excluded subtree is never descended into, so
  // `.git` is neither hashed nor a source of transient mid-run read errors.
  const walk = async (dir: string): Promise<string[]> => {
    const entries = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => !(entry.isDirectory() && excludeDirectoryBasenames.includes(entry.name)))
      .filter((entry) => !isExcluded(relative(root, join(dir, entry.name)), exclude));
    // `async` on the callback is load-bearing for lint, not for behaviour: it makes
    // every element a promise so `Promise.all` is not handed a mixed array.
    return (
      await Promise.all(
        entries
          .sort((a, b) => a.name.localeCompare(b.name))
          .map(async (entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)])),
      )
    ).flat();
  };
  let files: string[];
  try {
    files = await walk(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        entries: [{ path: '<absent>', digest: '' }],
        elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
        fileCount: 0,
      };
    }
    throw error;
  }
  const entries = await mapBounded(files, FINGERPRINT_DIGEST_CONCURRENCY, async (file) => {
    const path = relative(root, file);
    return { path, digest: await entryDigest(file, semanticEmptyJson.includes(path)) };
  });
  const filteredEntries = entries
    .filter((entry) => !exclude.includes(entry.path))
    .sort((a, b) => a.path.localeCompare(b.path));
  return {
    entries: filteredEntries,
    elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
    fileCount: filteredEntries.length,
  };
}

export async function fingerprintLiveCheckoutSurface(liveCheckoutRoot: string): Promise<{
  surface: Surface;
  measurement: { label: string; elapsedMs: number; fileCount: number };
}> {
  const liveCheckout = await manifest(
    liveCheckoutRoot,
    LIVE_CHECKOUT_VOLATILE,
    LIVE_CHECKOUT_VOLATILE_DIRECTORY_BASENAMES,
  );
  return {
    surface: {
      root: liveCheckoutRoot,
      label: 'live checkout',
      exclude: LIVE_CHECKOUT_VOLATILE,
      excludeDirectoryBasenames: LIVE_CHECKOUT_VOLATILE_DIRECTORY_BASENAMES,
      manifest: liveCheckout.entries,
    },
    measurement: {
      label: 'live checkout',
      elapsedMs: liveCheckout.elapsedMs,
      fileCount: liveCheckout.fileCount,
    },
  };
}

export async function fingerprintProviderStateSurface(args: {
  unrelatedProviderState: string;
  provider?: BuiltInProviderId;
  selectedAuthPaths?: readonly string[];
}): Promise<{
  surface: Surface;
  measurement: { label: string; elapsedMs: number; fileCount: number };
}> {
  const provider = args.provider ? requireProviderCapability(args.provider, 'selfHost') : undefined;
  const excluded = [
    ...providerStateVolatile(provider),
    ...(provider ? [provider.selfHostShape.selectedAuthPath] : []),
    ...(args.selectedAuthPaths ?? []),
  ];
  const excludeDirectoryBasenames = providerStateVolatileDirectoryBasenames(provider);
  const semanticEmptyJson = providerStateSemanticEmptyJson(provider);
  const providerState = await manifest(
    args.unrelatedProviderState,
    excluded,
    excludeDirectoryBasenames,
    semanticEmptyJson,
  );
  return {
    surface: {
      root: args.unrelatedProviderState,
      label: 'provider state',
      exclude: excluded,
      excludeDirectoryBasenames,
      semanticEmptyJson,
      manifest: providerState.entries,
    },
    measurement: {
      label: 'provider state',
      elapsedMs: providerState.elapsedMs,
      fileCount: providerState.fileCount,
    },
  };
}

/**
 * True iff `path` was removed from a Claude plugin-cache version directory that the
 * BASELINE already marked orphaned (`plugins/cache/<marketplace>/<plugin>/<version>/.orphaned_at`).
 * The CLI stamps that marker on a superseded version and later garbage-collects the whole
 * directory. Verified 2026-10-13 as the sole diff ("0 added, 22 removed": every file of
 * `plugins/cache/claude-plugins-official/skill-creator/fbe07fb6ce7d/`, `.orphaned_at`
 * included) behind a false halt of source-grounded-plan-defects-pass-every-decide-gat.
 * Only removals qualify, and only from a version already orphaned before the dispatch:
 * an addition or rewrite of plugin content, or removal of a live version, still halts.
 */
function isOrphanedPluginRemoval(path: string, baseline: ReadonlySet<string>): boolean {
  const segments = path.split('/');
  if (segments.length < 6 || segments[0] !== 'plugins' || segments[1] !== 'cache') return false;
  return baseline.has(`${segments.slice(0, 5).join('/')}/.orphaned_at`);
}

/** Most paths named in a halt reason before it collapses to a bare count. */
const MAX_REPORTED_PATHS = 8;

/**
 * The differing entries between two manifests, split by KIND. Added vs removed
 * vs changed are diagnostically different: a removal is a deletion in the
 * operator's live environment, an addition is usually unlisted churn from a
 * concurrent session, and a digest change is a rewrite.
 */
function diffManifests(
  before: readonly Entry[],
  after: readonly Entry[],
): {
  added: string[];
  removed: string[];
  changed: string[];
} {
  const priorDigests = new Map(before.map((entry) => [entry.path, entry.digest]));
  const currentDigests = new Map(after.map((entry) => [entry.path, entry.digest]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [path, digest] of currentDigests) {
    if (!priorDigests.has(path)) added.push(path);
    else if (priorDigests.get(path) !== digest) changed.push(path);
  }
  for (const path of priorDigests.keys()) if (!currentDigests.has(path)) removed.push(path);
  return { added, removed, changed };
}

/**
 * Distinguishes tracked working-tree edits from unexplained live-checkout drift.
 * Git cannot identify the writer, so a sandbox escape that rewrites a tracked
 * file is indistinguishable from an operator edit and receives the same result.
 */
async function classifyLiveCheckoutDiff(
  root: string,
  paths: readonly string[],
): Promise<Map<string, 'operator-edit' | 'unexplained'>> {
  const classifications = new Map<string, 'operator-edit' | 'unexplained'>(paths.map((path) => [path, 'unexplained']));
  try {
    const { stdout } = await execFile('git', ['-C', root, 'status', '--porcelain=v1', '-z', '--', ...paths]);
    for (const record of stdout.split('\0').filter(Boolean)) {
      if (record.length < 4 || record[2] !== ' ') continue;
      const status = record.slice(0, 2);
      const path = record.slice(3);
      if (classifications.has(path) && ['M ', ' M', 'MM', 'D ', ' D'].includes(status)) {
        classifications.set(path, 'operator-edit');
      }
    }
  } catch {
    // Fail closed: every requested path remains unexplained.
  }
  return classifications;
}

/**
 * A bounded, redacted, kind-tagged rendering of a manifest diff.
 *
 * Bounded because this string lands in `daemon.log`: a diff of a few thousand
 * entries (a cache directory the exclusion list does not cover yet) would
 * otherwise flood the log and bury the halt itself. Redacted because a provider
 * state path is operator-supplied text — paths under `~/.codex` and `~/.claude`
 * are not secret in themselves, and the credential files (`auth.json`,
 * `.credentials.json`) are already excluded via `selectedAuthPaths` so they can
 * never appear here, but a filename can still embed a token-shaped fragment and
 * `redactSafetyText` is what this codebase uses for exactly that concern.
 */
function describeDiff(diff: { added: string[]; removed: string[]; changed: string[] }): string {
  const total = diff.added.length + diff.removed.length + diff.changed.length;
  const labelled = [
    ...diff.added.map((path) => `added ${path}`),
    ...diff.removed.map((path) => `removed ${path}`),
    ...diff.changed.map((path) => `changed ${path}`),
  ];
  const shown = labelled.slice(0, MAX_REPORTED_PATHS).map(redactSafetyText);
  const elided = total - shown.length;
  const counts = `${diff.added.length} added, ${diff.removed.length} removed, ${diff.changed.length} changed`;
  return `${counts}: ${shown.join('; ')}${elided > 0 ? `; and ${elided} more` : ''}`;
}

export async function verifyLiveBoundary(
  snapshot: LiveBoundarySnapshot,
  containmentVerdict: ContainmentVerdict = { contained: false, reason: 'containment not evaluated' },
): Promise<{
  ok: boolean;
  reason?: string;
  containedDrifts?: Array<{ root: string; evidence: string; summary: string }>;
}> {
  const containedDrifts: Array<{ root: string; evidence: string; summary: string }> = [];
  for (const surface of snapshot.surfaces) {
    const current = (
      await manifest(
        surface.root,
        surface.exclude,
        surface.excludeDirectoryBasenames ?? [],
        surface.semanticEmptyJson ?? [],
      )
    ).entries;
    if (JSON.stringify(current) !== JSON.stringify(surface.manifest)) {
      const diff = diffManifests(surface.manifest, current);
      if (surface.label === 'provider state') {
        const baseline = new Set(surface.manifest.map((entry) => entry.path));
        diff.removed = diff.removed.filter((path) => !isOrphanedPluginRemoval(path, baseline));
        if (diff.added.length + diff.removed.length + diff.changed.length === 0) continue;
      }
      if (surface.label === 'live checkout') {
        const surfaceContainment = snapshot.containmentByLiveCheckout?.get(surface.root) ?? containmentVerdict;
        if (surfaceContainment.contained) {
          containedDrifts.push({
            root: surface.root,
            evidence: surfaceContainment.evidence,
            summary: describeDiff(diff),
          });
          continue;
        }
        const paths = [...diff.added, ...diff.removed, ...diff.changed];
        const classifications = await classifyLiveCheckoutDiff(surface.root, paths);
        if (paths.every((path) => classifications.get(path) === 'operator-edit')) continue;
        return {
          ok: false,
          reason: `${surface.label} changed during self-host execution — ${describeDiff(diff)}. Containment was not in force: ${surfaceContainment.reason}.`,
        };
      }
      return { ok: false, reason: `${surface.label} changed during self-host execution — ${describeDiff(diff)}.` };
    }
  }
  return containedDrifts.length > 0 ? { ok: true, containedDrifts } : { ok: true };
}
