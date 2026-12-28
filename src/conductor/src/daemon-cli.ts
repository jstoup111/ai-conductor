import chalk from 'chalk';
import { runSighupPersistence } from './engine/sighup-persistence.js';
import { v4 as uuidv4 } from 'uuid';
import {
  createWorkOrderGitRunner,
  prepareDaemonFeatureManagedSessionContext,
} from './engine/daemon-feature-lifecycle.js';
import { basename, join, dirname, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { access, mkdir, readFile, readlink } from 'node:fs/promises';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import {
  formatRetryReason,
  formatProgressDelta,
  formatRetryCounter,
  displayBuildPosition,
  formatCommitAge,
} from './engine/format-retry-line.js';
import { formatHeartbeatAge } from './engine/step-heartbeat.js';
import { FULL_SUITE_OUTPUT_LOG } from './engine/full-suite-evidence.js';
import { formatDiagnosticDuration, formatFeatureUsageTotal } from './execution/provider-diagnostics.js';
import { leafBranchFor } from './engine/feature-branch-identity.js';
import { emitEngineerSignal, resolveEngineerDir } from './engine/engineer-store.js';
import { makeAutoresolveEligibility, resolveConflictingPr, summarizeSuiteFailure } from './engine/autoresolve.js';
import { isEligibleForCiFix } from './engine/ci-fix.js';
import {
  ciRepairOutcomeDiagnostic,
  ciRepairPreDispatchDisposition,
  classifyCiContextFailure,
  createDaemonCiFixDispatch,
} from './engine/daemon-ci-fix.js';
import {
  resolveRebaseResolutionAttempts,
  resolveDispatchStartTimeoutSeconds,
  resolveSelfHostConfig,
  resolveTeardownTimeoutSeconds,
  resolveBuildReviewConfig,
  resolveFeatureApplicabilityConfig,
} from './engine/resolved-config.js';
import {
  probeManagedObservationDestination,
  probeReadOnlyReviewCapability,
  type ReadOnlyReviewCapability,
} from './engine/build-review-read-only-capability.js';
import { readDaemonBuildToken } from './engine/self-host/daemon-build-token.js';
import { buildAuthRemediationMessage } from './engine/self-host/build-auth-message.js';
import { sweepFeatureWorktreeScratch } from './engine/self-host/provider-scratch.js';
import { PluginRegistry } from './engine/plugin-registry.js';
import { discoverPlugins, registerBuiltins } from './engine/plugin-loader.js';
import { registerTerminalBuiltins } from './terminal-builtins.js';
import { ConductorEventEmitter } from './ui/events.js';
import { formatProviderStartLine } from './ui/provider-start-line.js';
import type { TerminalRendererOptions } from './ui/terminal-renderer.js';
import type { UIRenderer } from './ui/types.js';
import { ALL_STEPS, featureApplicabilityCustomStepNames } from './engine/steps.js';
import { rebaseRecoveryInvalidationSteps } from './engine/gate-invalidation.js';
import { pipelinePathFor } from './engine/child-context.js';
import { DefaultStepRunner } from './engine/step-runners.js';
import { createProviderRuntimeSet } from './engine/provider-runtime.js';
import { ProviderSessionStore } from './engine/provider-session.js';
import type { ProviderExecutionContext } from './engine/provider-execution.js';
import { createCandidateSafetyBoundary, providerExecutionEventCallbacks } from './engine/provider-execution.js';
import { CODEX_PROVIDER, providerDescriptor } from './execution/provider-catalog.js';
import { createManagedSessionObservationPreparer } from './execution/managed-session-preparation.js';
import { createSessionEventIdentity } from './execution/session-event-identity.js';
import {
  createProviderAvailability,
  restoreProviderAvailabilityFromDaemonLedger,
} from './engine/provider-availability.js';
import {
  normalizeProviderSelection,
  validateProviderInstallation,
  validateRegisteredProviderSelections,
} from './engine/provider-selection.js';
import { discoverInstalledProviders, type ProviderVersionProbeRunner } from './engine/provider-discovery.js';
import {
  resolveProviderModelTiers,
  validateConfiguredProviderModels,
  type ProviderModelProbeRunner,
} from './engine/provider-model-probe.js';
import { ensureInstallFresh, relinkSkillsForSelfBuild, resolveHarnessRoot } from './engine/install-freshness.js';
import { skillNameRootFor } from './engine/skill-names.js';
import { Conductor } from './engine/conductor.js';
import { makeProductionGit as makeFinishPublicationGit } from './engine/pr-labels.js';
import { AuditTrailWriter } from './engine/audit-trail.js';
import {
  forwardedFeatureOf,
  isForwardedFromFeature,
  startDaemonEventPersistence,
  startFeatureEventPersistence,
  persistFeatureEventDurably,
  withFeatureEventPersistence,
  withSessionEventTail,
} from './engine/event-persister.js';
import {
  heapDumpOptionsFromConfig,
  startDaemonMemorySampler,
  createDaemonSamplingGate,
  recordShutdownAroundRestartTrigger,
  startDaemonProcessMemorySampler,
} from './engine/daemon-memory.js';
import { attributePreviousDaemonDeath } from './engine/daemon-death-attribution.js';
import {
  describeShipValidatorHandoff,
  formatSessionOccurrence,
  renderedEventTypes,
  renderedSessionOccurrenceTypes,
  type RenderedEventType,
} from './engine/event-sinks.js';
import { composeDaemonLineBodies, DAEMON_EVENT_DEPTH } from './engine/daemon-line-shape.js';
import { resolveExecutionIdentity } from './engine/execution-identity.js';
import {
  formatGithubCredentialFallback,
  formatGithubOperationRefusal,
  formatGithubOperationTarget,
} from './engine/github-operations.js';
import { formatBotCoAuthorSkipped } from './engine/bot-co-author.js';
import { installDaemonProcessServices } from './engine/daemon-process-bootstrap.js';
import { wireDaemonOtel, wireOtelVisualizer } from './engine/otel/wire.js';
import { buildDispatchTraceIdentity } from './engine/otel/child-otel.js';
import { resolveOtelConfig, resolveWorkerName } from './engine/otel/otel-config.js';
import { classifySelfHost, defaultSelfHostDetector } from './engine/self-host/detector.js';
import { LiveBoundaryCoordinator } from './engine/self-host/live-boundary-coordinator.js';
import { emitDeprecatedConfigKeyEvents, loadMergedConfig, BUILD_PROGRESS_HALT_DEFAULTS } from './engine/config.js';
import type { HarnessConfig } from './types/config.js';
import { readLastResolvedCount, stampDispatchBaseline } from './engine/task-evidence.js';
import { countResolvedTasks } from './engine/task-progress.js';
import { holdLock, readPidRecord, ownsLock, selfGuardEnv } from './engine/daemon-lock.js';
import {
  openDaemonLog,
  formatDaemonLogLine,
  formatDaemonActivityLine,
  formatDaemonFeatureTag,
  createDaemonModeLogger,
  createFeatureDaemonLogger,
  createOwnershipAwareDaemonLogger,
  formatDaemonConsoleTeeLine,
  type DaemonLogSink,
} from './engine/daemon-log.js';
import type { ConductorEvent } from './types/index.js';
import { runDaemon, type BacklogItem, type DaemonResult } from './engine/daemon.js';
import { createDaemonTeardown, type DaemonTeardown, type DaemonTeardownOptions } from './engine/daemon-teardown.js';
import { discoverBacklog, fastForwardRoot, gitTreeSource, type DiscoveryLogger } from './engine/daemon-backlog.js';
import { createRefreshThrottle, createStalenessWarner, probeStampedShaBehindOrigin } from './engine/engine-refresh.js';
import { makeIsProcessed, resolveEngineVersion } from './engine/shipped-record.js';
import { installedHarnessVersionForConfig, resolveHarnessVersion } from './engine/version-report.js';
import { localWorkSource, type WorkSource } from './engine/daemon-work-source.js';
import { type GhRunner } from './engine/owner-gate/identity.js';
import {
  createGithubTrackerClient,
  createGuardedGithubOperationRunner,
  makeProductionGh,
  runTrackerUrlRead,
  type TrackerClient,
} from './engine/tracker-client.js';
import { createGithubIntakeAuthorization } from './engine/engineer/intake/github-issues.js';
import { createDaemonHaltPrOperations } from './engine/daemon-halt-pr-operations.js';
import { GH_VERSION_FLOOR, probeGhVersion } from './engine/gh-version-floor.js';
import { makeMachineOwnerResolver } from './engine/owner-gate/machine-identity.js';
import { readSpecOwnerStamp } from './engine/owner-gate/provenance.js';
import { firstAppearanceTime } from './engine/owner-gate/merge-time.js';
import { gitRefManifestSource, resolveFeatureArtifact } from './engine/feature-manifest-source.js';
import {
  formatDaemonStartupLog,
  formatDaemonConcurrencyWarning,
  resolveDaemonCommandConcurrency,
} from './engine/daemon-command.js';
import { hasDurableChildState, resolveActiveChild } from './engine/child-cursor.js';
import { resolveExecutionChild } from './engine/routing/execution-child.js';
import { acquireFeatureDispatchLease, acquireMarkerMutationLock } from './engine/feature-dispatch-lease.js';
import { createChildProcessFeatureExecutor, type ChildFeatureExecutorDeps } from './engine/child-feature-executor.js';
import { createExecutorBroker } from './engine/executor-broker.js';
import { sweepExecutorRecordsOnBoot } from './engine/executor-records.js';
import { buildWorkOrder, type WorkOrder } from './engine/work-order.js';
import { resolveEnginePin } from './engine/engine-pin.js';
import { resolveEngineStoreRoot } from './engine/engine-store.js';
import { createDaemonOrderingReaders } from './engine/daemon-ordering-readers.js';
import { cleanupHaltPresentation, parseIssueRef, resolveSpecPrUrl } from './engine/pr-labels.js';
import { createStaleEngineChecker } from './engine/engine-identity.js';
import { initStaleEngineState } from './engine/stale-engine-init.js';
import { isSuppressed, writeRestartMarker } from './engine/restart-intent.js';
import {
  isHalted,
  isProcessed,
  hasWarned,
  markWarned,
  markRekicked,
  readRekicked,
  repairProcessed,
  makeFeatureRunnerDeps,
  makeWorkClaimLivenessPredicate,
  makeWorktreeRemovalPredicate,
  makeWatchHaltClearedSeam,
  appendHaltClearedRecord,
  resolveDaemonBaseSha,
} from './engine/daemon-deps.js';
import { encodeClaimKey, featureSlugs, InMemoryWorkClaims } from './engine/work-claims.js';
import { WorktreeLifecycleQueue } from './engine/worktree.js';
import { isOperatorParked, reconcileStrandedParkMarkers, writeAutoPark } from './engine/park-marker.js';
import { amendDeferredAutoParkHaltAtWorktree } from './engine/auto-park-halt.js';
import { listOperatorParkedSlugs, getProvenanceType } from './engine/park-marker.js';
import { readState } from './engine/state.js';
import { supersedeHaltRecord } from './engine/halt-record.js';
import {
  applyRebaseVerdicts,
  deriveRecoveredRebaseOutcome,
  makeGitRunner,
  originDefaultBranch,
  type RebaseResolver,
} from './engine/rebase.js';
import { applyRebaseTransition, completeInterruptedRebaseOperation } from './engine/rebase-transition.js';
import { createFilesystemConductStateStore } from './engine/filesystem-conduct-state-store.js';
import { readRebaseRecoveryAttempt } from './engine/rebase-recovery-attempt.js';
import { readVerdict } from './engine/gate-verdicts.js';
import type { GitRunner } from './engine/setup-triage.js';
import { readBaseSha, readPersistedBaseSha, writePersistedBaseSha } from './engine/daemon-sha.js';
import {
  scanInheritedState,
  renderDashboard,
  resolveRowBudget,
  type InheritedState,
  type ParkedEntry,
  type ScanInheritedStateDeps,
} from './engine/daemon-dashboard.js';
import {
  createParkedReconciliationMemo,
  isReclaimOperationFailure,
  reconcileParkedFeatures,
  type ParkClassification,
  type ParkedSweepResult,
} from './engine/park-reconciliation.js';
import { makeRecordRepairRequester } from './engine/shipment-evidence-cli.js';
import { writeGatedSnapshot } from './engine/gated-snapshot.js';
import { announceGatedPr, announceGatedIssue } from './engine/gate-writeback.js';
import {
  rekickSweep,
  listHaltedWorktrees,
  readHaltReason,
  hasRebaseInProgress,
  abortRebase,
  clearOrphanedUnmergedIndex,
  clearMarker,
  clearRetryableHaltMarker,
  clearHaltForResume,
  consumeResumeAuthorizations,
  readRawHaltClass,
  readKickbackHaltGeneration,
  recoverEpisodeHalts,
  resolveHaltRetention,
  admitVerifiedRebaseRecoveries,
  evaluateRebaseRecoveryHalt,
  makeRekickBuildPreVerify,
  type RekickSweepDeps,
} from './engine/daemon-rekick.js';
import {
  HALT_MARKER,
  isOperatorActionHalt,
  readHaltClass,
  readRebaseRecoveryHaltGeneration,
  clearRebaseRecoveryHaltIfGeneration,
  reconcileInterruptedRebaseRecoveryHaltClaims,
} from './engine/halt-marker.js';
import { migrateLegacyHaltClasses } from './engine/halt-class-migration.js';
import {
  applyPooledRepairOutcome,
  enrollWatch,
  sweepMergeableLabels,
  updateWatch,
  type SweepOpts,
  type WatchEntry,
} from './engine/mergeable-sweep.js';
import { RepairQueue, type RepairCompletion, type RepairRequest } from './engine/repair-queue.js';
import type { PrMergeState } from './engine/pr-labels.js';
import { reconcileHaltPrs, type PrSweepOutcome } from './engine/halt-pr-reconciliation.js';
import { isPaused } from './engine/pause-marker.js';
import { readRestartPending, consumeOnBoot, recordRestartPendingDrain } from './engine/restart-marker.js';
import { create as createRateLimitEpisode } from './engine/rate-limit-episode.js';
import { createEpisodeHaltTracker, type EpisodeHaltTracker } from './engine/episode-halt-tracker.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const execFile = promisify(execFileCb);

/**
 * Recover only episode-caused HALTs that remain safe for daemon re-kick.
 * Operator parks retain their historical precedence over halt classification.
 */
export async function sweepEpisodeHalts(
  episodeHaltTracker: EpisodeHaltTracker,
  worktreeBase: string,
  log: (message: string) => void,
  isParkedDep?: (slug: string) => Promise<boolean>,
): Promise<void> {
  const stamped = await episodeHaltTracker.getEpisodeHalts((slug) => isHalted(worktreeBase, slug));
  for (const slug of stamped) {
    // Operator intent outranks automatic recovery (same rule as rekickSweep).
    if (isParkedDep && (await isParkedDep(slug))) {
      log(`episode-end sweep: ${slug} operator-parked — left for a human`);
      continue;
    }
    const disposition = await readHaltClass(join(worktreeBase, slug));
    if (isOperatorActionHalt(disposition)) {
      log(`episode-end sweep: ${slug} ${disposition} — left for a human`);
      continue;
    }
    await clearMarker(join(worktreeBase, slug));
    log(
      `episode-end sweep: re-kicked ${slug} (episode-caused HALT cleared)` +
        (disposition === 'legacy' ? ' (halt class: legacy)' : ''),
    );
  }
}

/** Resolve the two documents carried into a daemon work order at its pinned base. */
export async function resolveDaemonWorkOrderDocumentRefs(
  projectRoot: string,
  baseSha: string,
  slug: string,
  legacy: { storiesPath?: string; planPath?: string } = {},
): Promise<readonly string[]> {
  const source = gitRefManifestSource(projectRoot, baseSha);
  const [stories, plan] = await Promise.all([
    resolveFeatureArtifact(source, slug, 'stories', async () => [legacy.storiesPath ?? `.docs/stories/${slug}.md`]),
    resolveFeatureArtifact(source, slug, 'plan', async () => [legacy.planPath ?? `.docs/plans/${slug}.md`]),
  ]);
  return [...stories.paths, ...plan.paths];
}

/** Read the owner-gate merge time from the manifest-authoritative plan path. */
export async function readDaemonMergeTime(
  git: GitRunner,
  projectRoot: string,
  slug: string,
  baseRef: string,
): Promise<string | null> {
  const plan = await resolveFeatureArtifact(gitRefManifestSource(projectRoot, baseRef), slug, 'plan', async () => [
    `.docs/plans/${slug}.md`,
  ]);
  const path = plan.paths[0];
  if (path === undefined || (plan.origin === 'manifest' && plan.missing.includes(path))) return null;
  return firstAppearanceTime(git, baseRef, path);
}

/** The only transformation from the serializable executor contract to runner input. */
export function workOrderToBacklogItem(order: WorkOrder): BacklogItem {
  return {
    slug: order.slug,
    ...(order.tier ? { tier: order.tier } : {}),
    ...(order.sourceRef ? { sourceRef: order.sourceRef } : {}),
    ...(order.track ? { track: order.track } : {}),
    ...(order.band ? { band: order.band } : {}),
    ...(order.resolutionMode ? { resolutionMode: order.resolutionMode } : {}),
    ...(order.applicabilityDeclarations ? { applicabilityDeclarations: order.applicabilityDeclarations } : {}),
    ...(order.applicabilityBaseContentSha256
      ? { applicabilityBaseContentSha256: order.applicabilityBaseContentSha256 }
      : {}),
    ...(order.applicabilityIgnored ? { applicabilityIgnored: order.applicabilityIgnored } : {}),
  };
}

/**
 * Task 17: Create a transition-aware discovery logger that tracks fetch state
 * and logs only on state transitions (idle→failed, failed→succeeded).
 * Logs once on first failure (onset) and once on recovery, suppressing
 * consecutive retries to avoid spam in the persistent daemon log.
 */
export function createDiscoveryLogger(log: (msg: string) => void): DiscoveryLogger {
  let lastState: 'idle' | 'failed' | 'succeeded' = 'idle';

  return {
    onFetchFailed(err: Error) {
      if (lastState !== 'failed') {
        log(`[fetch] FAILED: ${err.message}`);
        lastState = 'failed';
      }
    },
    onFetchSucceeded() {
      if (lastState === 'failed') {
        log(`[fetch] recovered`);
        lastState = 'succeeded';
      }
    },
  };
}

export interface ScaledDaemonTeardown extends DaemonTeardown {
  /** Re-arm the remaining drain budget after one executor has settled. */
  executorSettled(): void;
}

export interface ScaledDaemonTeardownOptions<T = ReturnType<typeof setTimeout>> extends Omit<
  DaemonTeardownOptions<T>,
  'timeoutMs'
> {
  /** The existing grace period granted to one in-flight executor. */
  perExecutorTimeoutMs: number;
  /** The live drain set; it is read each time the bound is armed. */
  liveExecutorCount: () => number;
}

/**
 * Give each executor in a SIGTERM drain one full grace period. The active
 * controller is re-armed as executors settle, so a routine N-worker drain
 * cannot consume a single worker's budget while it is making progress.
 */
export function createScaledDaemonTeardown<T = ReturnType<typeof setTimeout>>(
  opts: ScaledDaemonTeardownOptions<T>,
): ScaledDaemonTeardown {
  let stopRequested = false;
  let forceReleased = false;
  let current: DaemonTeardown | undefined;

  const arm = (): void => {
    const liveExecutors = Math.max(1, opts.liveExecutorCount());
    current = createDaemonTeardown<T>({
      timeoutMs: opts.perExecutorTimeoutMs * liveExecutors,
      onForceRelease: () => {
        forceReleased = true;
        opts.onForceRelease();
      },
      setTimer: opts.setTimer,
      clearTimer: opts.clearTimer,
    });
    current.requestStop();
  };

  return {
    requestStop(): void {
      if (stopRequested) return;
      stopRequested = true;
      arm();
    },
    shouldStop(): boolean {
      return stopRequested;
    },
    executorSettled(): void {
      if (!stopRequested || forceReleased) return;
      current?.cancel();
      arm();
    },
    cancel(): void {
      current?.cancel();
    },
  };
}

/**
 * Rebuild the engine from source into the versioned store (self-host only),
 * so the stale-engine checker can observe merge-driven drift that the untracked
 * `dist` artifact (#309) would otherwise hide. Runs the package's own
 * `npm run build` — a content-addressed `publish` that no-ops when unchanged
 * and atomically flips `dist` when it changes — in a subprocess, so the running
 * daemon (executing from its pinned `dist-versions/<id>`) is never disturbed.
 * Throws on a non-zero build so the caller (daemon loop) logs it and degrades
 * to the current engine; it never restarts on a failed rebuild.
 */
async function rebuildEngineFromSource(conductorRoot: string): Promise<void> {
  const { stderr } = await execFile('npm', ['run', 'build'], {
    cwd: conductorRoot,
    maxBuffer: 32 * 1024 * 1024,
  }).catch((err: unknown) => {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`engine rebuild (\`npm run build\`) failed: ${detail}`);
  });
  void stderr;
}

/**
 * Absolute path to the running engine's entry file for a harness checkout:
 * `<projectRoot>/src/conductor/dist/index.js` — the `<conductorRoot>/dist`
 * symlink target that `publish`/`flipCurrent` maintain (`engine-store.ts`).
 * The stale-engine checker hashes THIS file to detect drift, so it must be the
 * real engine artifact. The prior wiring hashed the repo root's `dist/index.js`
 * (`join(projectRoot, 'dist', ...)`), which never exists — capture always
 * failed and silently disabled the checker, so no daemon ever auto-restarted.
 */
export function engineEntryPathForRepo(projectRoot: string): string {
  return join(projectRoot, 'src', 'conductor', 'dist', 'index.js');
}

/**
 * Development engines run from `<conductor>/dist`; installed engines run from
 * `<conductor>/dist-versions/<id>`. Only the latter needs the extra parent
 * traversal to find the package-owned floating `dist` link.
 */
export function conductorRootForModuleDir(moduleDir: string): string {
  return basename(dirname(moduleDir)) === 'dist-versions' ? dirname(dirname(moduleDir)) : dirname(moduleDir);
}

/** Sidecar filename stamped by `publish-engine.mjs` at finalize (Task 4). */
const ENGINE_SOURCE_SHA_SIDECAR = '.engine-source-sha';

/**
 * Read the source-commit SHA stamped into the pinned `dist-versions/<id>`
 * directory this daemon is booting out of (`.engine-source-sha`, written by
 * `publish-engine.mjs` at finalize — Task 4). Resolves `dist` (a symlink to
 * `dist-versions/<id>`) relative to the given engine entry path
 * (`<conductorRoot>/dist/index.js`).
 *
 * Never throws: returns `'unknown'` whenever `dist` isn't a symlink (e.g. a
 * plain directory in tests, or a corrupt layout) or the sidecar is absent
 * (pre-feature published versions never wrote it) — the boot log must never
 * crash over a missing/optional stamp.
 */
export async function readEngineSourceSha(engineEntryPath: string): Promise<string> {
  const distDir = dirname(engineEntryPath);
  try {
    const target = await readlink(distDir);
    const versionDir = isAbsolute(target) ? target : join(dirname(distDir), target);
    const sha = await readFile(join(versionDir, ENGINE_SOURCE_SHA_SIDECAR), 'utf-8');
    return sha.trim();
  } catch {
    return 'unknown';
  }
}

/**
 * RestartRequester is the injected dependency for restart sequence execution.
 * Called when a stale engine is detected in the idle branch (Task 14+).
 * Implements: write marker → release lock → exit(0).
 * On error, the catch block ensures lock release + exit(1).
 * Task 5: Returns { fired: boolean } to indicate if restart was fired (true) or aborted (false).
 */
export type RestartRequester = (opts: {
  fromIdentity: string | null;
  targetIdentity: string | null;
}) => Promise<{ fired: boolean }>;

/** The process boundary owned by daemon signal wiring. */
export interface DaemonProcessAdapter {
  readonly pid: number;
  on(signal: NodeJS.Signals, listener: () => void): void;
  off(signal: NodeJS.Signals, listener: () => void): void;
  kill(pid: number, signal: NodeJS.Signals): void;
}

const productionDaemonProcessAdapter: DaemonProcessAdapter = {
  get pid() {
    return process.pid;
  },
  on: (signal, listener) => {
    process.on(signal, listener);
  },
  off: (signal, listener) => {
    process.off(signal, listener);
  },
  kill: (pid, signal) => {
    process.kill(pid, signal);
  },
};

/** Matches the bounded OTel export lifecycle window. */
export const DAEMON_OTEL_SIGHUP_STOP_TIMEOUT_MS = 5_000;

export type AwaitDaemonOtelStop = (operation: Promise<void>, timeoutMs: number) => Promise<void | 'timed-out'>;

async function awaitDaemonOtelStop(operation: Promise<void>, timeoutMs: number): Promise<void | 'timed-out'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<'timed-out'>((resolve) => {
        timer = setTimeout(() => resolve('timed-out'), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function stopDispatchVisualizer(
  visualizer: { stop: () => Promise<void> },
  active: Set<{ stop: () => Promise<void> }>,
): Promise<void> {
  try {
    await visualizer.stop();
  } finally {
    active.delete(visualizer);
  }
}

type DaemonDispatchVisualizers = ReadonlySet<{ stop: () => Promise<void> }> | undefined;

interface DaemonOtelSignalHandlerOptions {
  activeDispatchVisualizers?: DaemonDispatchVisualizers;
  processAdapter?: DaemonProcessAdapter;
  awaitStop?: AwaitDaemonOtelStop;
  /** Records the daemon's final memory sample before a signal is re-raised. */
  recordShutdown?: () => Promise<void>;
}

async function stopActiveDispatchVisualizers(active: DaemonDispatchVisualizers): Promise<void> {
  await Promise.allSettled([...(active ?? [])].map((visualizer) => visualizer.stop()));
}

/**
 * Run a bounded OTel flush, then hand `signal` back to its remaining
 * listeners or default disposition. The listener removes itself first, so the
 * re-raised signal cannot recurse through this handler.
 */
function installDaemonOtelFlushThenReraise(
  signal: NodeJS.Signals,
  options: DaemonOtelSignalHandlerOptions,
  flush: () => Promise<void>,
): () => void {
  const processAdapter = options.processAdapter ?? productionDaemonProcessAdapter;
  const awaitStop = options.awaitStop ?? awaitDaemonOtelStop;
  let handling = false;
  const handler = async (): Promise<void> => {
    if (handling) return;
    handling = true;
    try {
      // The final sample must precede every bounded flush: a wedged exporter
      // must not erase the memory evidence for an operator-initiated stop.
      try {
        await options.recordShutdown?.();
      } catch {
        // Sampling evidence is best-effort; preserve the existing flush and
        // signal disposition even when its recorder fails.
      }
      await awaitStop(Promise.resolve().then(flush), DAEMON_OTEL_SIGHUP_STOP_TIMEOUT_MS);
    } catch {
      // The signal must retain its normal behavior even when the exporter
      // itself fails while releasing the durable spool lease.
    } finally {
      processAdapter.off(signal, handler);
      processAdapter.kill(processAdapter.pid, signal);
    }
  };
  processAdapter.on(signal, handler);
  return () => processAdapter.off(signal, handler);
}

/**
 * Flush daemon-owned OTel state before handing SIGHUP back to its default
 * disposition.
 */
export function installDaemonOtelSighupHandler(
  options: DaemonOtelSignalHandlerOptions & { daemonOtel: { stop: () => Promise<void> } | null },
): () => void {
  return installDaemonOtelFlushThenReraise('SIGHUP', options, async () => {
    await runSighupPersistence();
    await stopActiveDispatchVisualizers(options.activeDispatchVisualizers);
    await options.daemonOtel?.stop();
  });
}

/**
 * Dispatch visualizers do not install their own process signal handlers in
 * daemon mode, so the daemon owns the best-effort Ctrl-C trace flush: stop
 * every active dispatch visualizer, then re-raise SIGINT.
 */
export function installDaemonOtelSigintHandler(options: DaemonOtelSignalHandlerOptions): () => void {
  return installDaemonOtelFlushThenReraise('SIGINT', options, () =>
    stopActiveDispatchVisualizers(options.activeDispatchVisualizers),
  );
}

export interface DaemonModeOptions {
  projectRoot: string;
  /**
   * Engine paths used to create immutable dispatch pins. Production derives
   * both from this module; tests can provide a complete temporary store.
   */
  engineRoot?: {
    conductorRoot: string;
    ownEngineDir: string;
  };
  /** Parallel workers (>= 1). */
  concurrency: number;
  /** Stop after this many features (default: drain the backlog once). */
  maxItems?: number;
  /** Branch the worktrees fork from. */
  baseBranch?: string;
  /** Continuous: idle-poll for new features instead of draining once. */
  continuous?: boolean;
  /** Global output-token ceiling across all features. */
  maxCostTokens?: number;
  /** Wall-clock ceiling in seconds. */
  maxRuntimeSeconds?: number;
  /** Idle poll interval in seconds (continuous mode). */
  idlePollSeconds?: number;
  /** Stop after this many consecutive empty polls (continuous mode). */
  maxIdlePolls?: number;
  /**
   * Override the backlog discovery source (tests / alternative adapters).
   * Defaults to the local git-backed adapter that reproduces the former
   * discoverTick closure.
   */
  workSource?: WorkSource;
  /**
   * Install-freshness backstop (tests inject a spy). Defaults to a
   * NON-interactive ensureInstallFresh: every daemon launch path (daemon start,
   * engineer handoff auto-launch, manual `daemon --continuous`) funnels through
   * runDaemonMode, so a stale install crashes here with an actionable message
   * rather than silently HALTing features on unregistered skills. The
   * interactive prompt lives at `daemon start` (dispatchDaemonSupervisor).
   */
  ensureFresh?: () => Promise<void>;
  /** Machine-level gh capability probe; injectable at the daemon composition boundary. */
  probeGhVersion?: typeof probeGhVersion;
  /** Provider read-only review capability probe; injectable at daemon startup. */
  probeReadOnlyReviewCapability?: typeof probeReadOnlyReviewCapability;
  /** Injectable process boundary for the provider installation probes at boot. */
  providerDiscoveryRunner?: ProviderVersionProbeRunner;
  /** Injectable process boundary for provider-native model catalog probes at boot. */
  providerModelProbeRunner?: ProviderModelProbeRunner;
  /**
   * Startup migration boundary (tests inject an ordering probe). Production
   * uses runOwnedHaltClassMigration.
   */
  runHaltClassMigration?: typeof runOwnedHaltClassMigration;
  /**
   * Task T28: callback to fire when a restart marker is queued and the daemon
   * reaches idle boundary. Injected from supervisor-cli or bare-run handler.
   * Must handle async failures gracefully: a throw is logged and retried at
   * the next idle boundary. Absent → no self-restart (default, for tests).
   */
  triggerSelfRestart?: () => Promise<void>;
  /**
   * Task 14: Enable event-driven HALT marker watching (default: true).
   * When true, the daemon watches for HALT marker removal and re-kicks halted
   * features immediately without waiting for the next idle poll. When false,
   * the daemon relies on polling alone.
   */
  watch?: boolean;
  /**
   * Task 14: Injectable exit seam for lock-loser explicit exit (default: process.exit).
   * Called with exit code when another daemon holds the lock.
   * Tests inject a fake to verify the exit call is made.
   */
  exitProcess?: (code: number) => void;
  /** Injectable process seam for daemon SIGHUP OTel shutdown. */
  processAdapter?: DaemonProcessAdapter;
  /** Injectable bounded wait seam; production uses the OTel export timeout. */
  awaitDaemonOtelStop?: AwaitDaemonOtelStop;
  /** Injectable scheduler boundary for daemon composition tests. */
  runDaemon?: typeof runDaemon;
  /** Injectable retryable-HALT dependency factory for daemon composition tests. */
  buildRetryableHaltDeps?: typeof buildRetryableHaltDeps;
  /** Injectable process boundary for child-executor composition tests. */
  executorFork?: ChildFeatureExecutorDeps['fork'];
  /**
   * Task 3: Show completed (PROCESSED) features in the startup dashboard's
   * console output. Defaults to false/undefined — the persisted log sink
   * NEVER includes PROCESSED regardless of this flag.
   */
  showCompleted?: boolean;
}

/**
 * Return each provider named by an enabled custom build-review policy, in its
 * configured candidate order. Startup owns this one daemon-scoped observation
 * so feature dispatches share a stable capability result.
 */
export function collectReadOnlyReviewCapabilityProviders(config?: HarnessConfig): readonly string[] {
  const providers: string[] = [];
  const seen = new Set<string>();
  for (const entry of resolveBuildReviewConfig(config).catalog) {
    if (entry.kind !== 'custom') continue;
    for (const provider of normalizeProviderSelection(entry.policy.llm_provider)) {
      if (!seen.has(provider)) {
        seen.add(provider);
        providers.push(provider);
      }
    }
  }
  return Object.freeze(providers);
}

interface HaltClassMigrationStartupDeps {
  ensureWorktreeBase: (worktreeBase: string) => Promise<void>;
  migrateHaltClasses: (projectRoot: string, worktreeBase: string, log: (message: string) => void) => Promise<void>;
  log: (message: string) => void;
}

/**
 * Establish the halt-class compatibility boundary only after daemon ownership.
 * Returning null keeps lock-loser startup unable to mutate worktrees or begin
 * any migration-dependent normal work.
 *
 * Not exported: the only production caller is `runDaemonMode` in this same
 * file (via the `opts.runHaltClassMigration ?? runOwnedHaltClassMigration`
 * DI-seam default just below), and its unit tests drive it through that seam
 * (`runDaemonMode({ runHaltClassMigration: ... })`) rather than importing it
 * directly.
 */
async function runOwnedHaltClassMigration(
  lock: object | null,
  projectRoot: string,
  deps: HaltClassMigrationStartupDeps,
): Promise<string | null> {
  if (lock === null) return null;

  const worktreeBase = join(projectRoot, '.worktrees');
  await deps.ensureWorktreeBase(worktreeBase);
  await deps.migrateHaltClasses(projectRoot, worktreeBase, deps.log);
  return worktreeBase;
}

/**
 * Copy the observed snapshot before deriving daemon-owned defaults and
 * front-half statuses. The copy is also the mutation payload, so the store
 * can compare it with the unmodified observed snapshot field by field.
 */
// Strip ANSI SGR color codes (chalk, #88) so the persistent daemon.log is always
// plain text. When the daemon runs non-interactively (no attached TTY) chalk is already disabled, so
// this is a no-op there; it only matters for a foreground/TTY `conduct daemon` run.
// eslint-disable-next-line no-control-regex -- ESC (\x1b) is intrinsic to ANSI SGR
const ANSI_SGR = /\x1b\[[0-9;]*m/g;
export function stripAnsi(s: string): string {
  return s.replace(ANSI_SGR, '');
}

/**
 * Task 4: RestartRequester accepts injected relink + trigger; session-hosted happy ordering
 * Task 5: Handle relink failure with abort-alive semantics in session-hosted mode
 *
 * ADR-2026-07-07-single-generation-stale-respawn Decision item 1:
 * Predecessor must terminate unconditionally on FIRED trigger.
 *
 * Create a RestartRequester that implements two flows:
 *
 * Session-hosted mode (triggerSelfRestart provided):
 *   1. Call relink (if provided)
 *   2. Write restart marker
 *   3. Call triggerSelfRestart
 *   4. On success (fired): Release lock and exit(0) — predecessor terminates unconditionally
 *   5. On error: Stay alive, don't release lock, don't exit (abort-alive)
 *
 * Headless mode (triggerSelfRestart not provided):
 *   1. Call relink (if provided)
 *   2. Write restart marker
 *   3. Release lock
 *   4. Exit with code 0
 *
 * Error handling:
 * - If relink throws in session-hosted mode: log error, return alive (abort-alive)
 * - If relink throws in headless mode: log error, release lock, exit(1)
 * - If marker write throws in headless mode: release lock, exit(1)
 * - If marker write throws in session-hosted mode: log error, return alive
 *
 * @param daemonDir - project root directory
 * @param log - logging function
 * @param lock - lock object with releaseSync method
 * @param process - Node process object (injected for testability)
 * @param deps - optional dependencies: { relink, triggerSelfRestart, recordShutdown }
 * @returns RestartRequester function
 */
export function createRestartRequester(
  daemonDir: string,
  log: (msg: string) => void,
  lock: { releaseSync(): void },
  process: NodeJS.Process,
  deps?: {
    relink?: () => Promise<void>;
    triggerSelfRestart?: () => Promise<void>;
    recordShutdown?: () => Promise<void>;
  },
): RestartRequester {
  return async (opts: { fromIdentity: string | null; targetIdentity: string | null }) => {
    const triggerSelfRestart = deps?.triggerSelfRestart;
    const isSessionHosted = triggerSelfRestart !== undefined;
    const recordHeadlessShutdown = async (): Promise<void> => {
      try {
        await deps?.recordShutdown?.();
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log(`shutdown sample failed: ${detail}`);
      }
    };

    // Step 1: Call relink if provided (Task 5: separate error handling for relink)
    if (deps?.relink) {
      try {
        await deps.relink();
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log(`relink failed: ${detail}`);
        // Task 5: abort-alive in session-hosted mode
        if (isSessionHosted) {
          // Don't release lock, don't exit, just return and stay alive
          return { fired: false };
        }
        // In headless mode: release lock and exit(1)
        await recordHeadlessShutdown();
        lock.releaseSync();
        process.exit(1);
        return { fired: false }; // Never reached but clarifies intent
      }
    }

    try {
      // Step 2: Write marker (can fail)
      await writeRestartMarker(
        {
          reason: 'stale-engine',
          fromIdentity: opts.fromIdentity,
          targetIdentity: opts.targetIdentity,
          at: Date.now(),
        },
        daemonDir,
        log,
      );
    } catch (err) {
      // Backstop: ensure lock is released even if marker write fails
      // Only applies to headless mode (session-hosted should not reach here)
      const detail = err instanceof Error ? err.message : String(err);
      log(`marker write failed: ${detail}`);
      if (!isSessionHosted) {
        await recordHeadlessShutdown();
        lock.releaseSync();
        process.exit(1);
      }
      return { fired: false }; // Never reached in production, but clarifies intent
    }

    // Step 3: Handle session-hosted vs headless paths
    // (moved outside try-catch so exit(0) is not caught on failure in tests)
    if (isSessionHosted && triggerSelfRestart) {
      // Session-hosted: call triggerSelfRestart and release lock + exit on success
      // Task 7: catch errors from trigger and stay alive (marker already written)
      try {
        await triggerSelfRestart();
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log(`triggerSelfRestart failed: ${detail}`);
        // Stay alive: don't release lock, don't exit
        // Marker is already written, so this can be retried at next idle boundary
        return { fired: false };
      }
      // Trigger succeeded: release lock and exit (ADR Decision item 1)
      lock.releaseSync();
      process.exit(0);
      return { fired: true };
    } else {
      // Headless: release lock and exit(0)
      await recordHeadlessShutdown();
      lock.releaseSync();
      process.exit(0);
      return { fired: true };
    }
  };
}

/**
 * T14 (daemon-halts-a-build-that-is-making-forward-progre): construct the
 * REAL `DaemonDeps.isProgressReKickEligible` predicate and
 * `progressReKickDispatchCeiling` from `config.build_progress_halt` — the
 * production wiring that was missing despite T8/T9/T10's full unit coverage
 * at the daemon.ts/pickEligible level (with hand-injected stub predicates)
 * and `readLastResolvedCount`'s existence in task-evidence.ts. Without this,
 * a parked-but-progressing build in the real daemon stayed parked exactly as
 * it did before the feature shipped.
 *
 * Gated on `build_progress_halt.enabled`: when disabled (or config/the block
 * is absent), `isProgressReKickEligible` is OMITTED entirely (not merely a
 * function that always returns false) so pickEligible's optional-chaining
 * guard (`ctx.isProgressReKickEligible && ...`) never even consults it —
 * true end-to-end inertness, matching the pre-feature behavior byte for
 * byte. `progressReKickDispatchCeiling` is always threaded (mirrors
 * `BUILD_PROGRESS_HALT_DEFAULTS.dispatch_ceiling` when the block/field is
 * absent), since daemon.ts already defaults it — this just avoids a second,
 * possibly-drifting default living in two places.
 *
 * Eligibility per slug: the live resolved-task count in that slug's worktree
 * (`countResolvedTasks`, reads the pipeline task-status sidecar) strictly
 * exceeds the count its last build-step dispatch stamped to the
 * `TaskEvidence` sidecar (`readLastResolvedCount`, reads
 * `.pipeline/task-evidence.json`) —
 * i.e. forward progress happened since the dispatch that halted/parked it.
 * Both readers are tolerant of a missing/corrupt file (read as 0), so an
 * absent worktree degrades to "no progress" rather than throwing.
 */
export function buildProgressReKickDeps(
  config: HarnessConfig | undefined,
  worktreeBase: string,
  log?: (message: string) => void,
): {
  isProgressReKickEligible?: (slug: string) => Promise<boolean>;
  progressReKickDispatchCeiling: number;
} {
  const block = config?.build_progress_halt;
  const progressReKickDispatchCeiling = block?.dispatch_ceiling ?? BUILD_PROGRESS_HALT_DEFAULTS.dispatch_ceiling;

  if (!block?.enabled) {
    return { progressReKickDispatchCeiling };
  }

  return {
    progressReKickDispatchCeiling,
    isProgressReKickEligible: async (slug: string) => {
      const slugRoot = join(worktreeBase, slug);
      // Sealed Story 3: a classified human halt is retained by EVERY automatic
      // path, not only the base-advance sweep. Forward task progress is not
      // authority to re-dispatch a halt only an operator can resolve, so the
      // shared retention predicate is consulted before the progress compare.
      const retention = await resolveHaltRetention(() => readRawHaltClass(slugRoot));
      if (retention.retained) {
        log?.(`progress re-kick: ${slug} retained — halt disposition ${retention.haltClass}`);
        return false;
      }
      const [lastResolvedCount, liveResolvedCount] = await Promise.all([
        readLastResolvedCount(slugRoot),
        countResolvedTasks(slugRoot),
      ]);
      return liveResolvedCount > lastResolvedCount;
    },
  };
}

/** Production seams for retryable HALTs; intentionally independent of progress config. */
export function buildRetryableHaltDeps(
  worktreeBase: string,
  recordRemote: import('./engine/halt-record.js').HaltRecordRemoteOptions | undefined,
): {
  clearRetryableHalt: (slug: string) => Promise<void>;
  isFreshRetryableHalt: (slug: string) => Promise<boolean>;
  stampDispatchBaseline: (slug: string) => Promise<void>;
} {
  const worktreePath = (slug: string) => join(worktreeBase, slug);
  return {
    clearRetryableHalt: async (slug) => {
      const root = worktreePath(slug);
      const cleared = await clearRetryableHaltMarker(root);
      if (cleared) await appendHaltClearedRecord(root, 'rekick', recordRemote);
    },
    isFreshRetryableHalt: async (slug) => {
      const root = worktreePath(slug);
      let haltBody: string;
      try {
        haltBody = await readFile(join(root, HALT_MARKER), 'utf-8');
      } catch {
        return false;
      }
      const retention = await resolveHaltRetention(() => readRawHaltClass(root), { retainUnclassified: true });
      if (retention.retained) return false;
      try {
        return haltBody !== (await readFile(join(root, '.pipeline/HALT.rekicked'), 'utf-8'));
      } catch {
        return true;
      }
    },
    stampDispatchBaseline: async (slug) => {
      await stampDispatchBaseline(worktreePath(slug), countResolvedTasks);
    },
  };
}

/**
 * Daemon entry (Phase 6). Drains the backlog of features with existing
 * stories+plan, running each in its own worktree via the gate loop
 * (verifyArtifacts + the engine's unconditional fresh-session-per-step),
 * opening a PR on finish, and tearing
 * the worktree down on success. Unattended; ceilings + supervision live in
 * runDaemon's child executor.
 */
/** Construct the production daemon sweep input, including its event-spine binding. */
export function createDaemonSweepBinding(
  options: Omit<SweepOpts, 'onEvent'>,
  events: ConductorEventEmitter,
): SweepOpts {
  return {
    ...options,
    onEvent: (event) => {
      void events.emit(event);
    },
  };
}

/** The small composition boundary for the deferred, observational startup dashboard. */
export interface StartupDashboardBindingOptions {
  projectRoot: string;
  worktreeBase: string;
  processedDir: string;
  showCompleted?: boolean;
  discoveryPartitions?: () =>
    | {
        waiting: import('./engine/daemon-dashboard.js').WaitingEntry[];
        blocked: import('./engine/daemon-backlog.js').BlockedSpecItem[];
        gated: import('./engine/daemon-backlog.js').GatedItem[];
      }
    | undefined;
  consoleStream?: { isTTY?: boolean; columns?: number };
  log: (message: string) => void;
  discoverTick: (options: { refresh: boolean }) => Promise<BacklogItem[]>;
  scanInheritedState?: (deps: ScanInheritedStateDeps) => Promise<InheritedState>;
  prStateProbe?: ScanInheritedStateDeps['prStateProbe'];
  listOperatorParkedSlugs: (projectRoot: string) => Promise<string[]>;
  reconcileParkedFeatures: (options: {
    projectRoot: string;
    autoCleanup: false;
    reclaimMergedWorktrees: false;
  }) => Promise<ParkedSweepResult>;
  isOperatorParked: (projectRoot: string, slug: string, onError: (error: Error) => void) => Promise<boolean>;
  getProvenanceType: (projectRoot: string, slug: string) => Promise<'auto' | 'operator' | null>;
  writeDashboard: (persisted: string, console: string) => void;
}

export interface ParkedCandidateEnrichmentOptions {
  projectRoot: string;
  slug: string;
  annotation: ParkedEntry['annotation'];
  log: (message: string) => void;
  isOperatorParked: StartupDashboardBindingOptions['isOperatorParked'];
  getProvenanceType: StartupDashboardBindingOptions['getProvenanceType'];
  readMarker?: (path: string) => Promise<string>;
}

/** Add dashboard-only parked metadata, avoiding marker reads for non-parked candidates. */
export async function enrichParkedCandidate(
  options: ParkedCandidateEnrichmentOptions,
): Promise<ParkedEntry | undefined> {
  if (
    !(await options.isOperatorParked(options.projectRoot, options.slug, (error) =>
      options.log(`anomaly checking if ${options.slug} is parked: ${error.message}`),
    ))
  )
    return undefined;

  const provenance = await options.getProvenanceType(options.projectRoot, options.slug);
  let reason: string | undefined;
  if (provenance === 'auto') {
    try {
      const content = await (options.readMarker ?? ((path) => readFile(path, 'utf-8')))(
        join(options.projectRoot, '.daemon', 'parked', options.slug),
      );
      const firstLine = content.split('\n')[0];
      if (firstLine?.startsWith('auto-parked:')) {
        reason = firstLine.substring('auto-parked:'.length).trim();
      }
    } catch {
      // Marker metadata is enrichment only.
    }
  }
  return { slug: options.slug, provenance: provenance ?? undefined, reason, annotation: options.annotation };
}

/**
 * Keeps the first startup discovery as the dashboard's sole eligibility input.
 * It is exported so the callback can be exercised with boundary fakes without
 * starting a daemon or inspecting its source text.
 */
export function createStartupDashboardBinding(options: StartupDashboardBindingOptions): {
  discoverAndCacheStartup: (options: { refresh: boolean }) => Promise<BacklogItem[]>;
  renderStartupDashboard: (pausedAtStartup: boolean) => Promise<void>;
} {
  let cachedStartupDiscovery: BacklogItem[] | undefined;
  let cachedPartitions: ReturnType<NonNullable<StartupDashboardBindingOptions['discoveryPartitions']>>;
  const discoverAndCacheStartup = async (discoverOptions: { refresh: boolean }): Promise<BacklogItem[]> => {
    const result = await options.discoverTick(discoverOptions);
    if (cachedStartupDiscovery === undefined) {
      cachedStartupDiscovery = result;
      cachedPartitions = options.discoveryPartitions?.();
    }
    return result;
  };

  return {
    discoverAndCacheStartup,
    renderStartupDashboard: async (pausedAtStartup) => {
      if (pausedAtStartup) return;
      const state = await (options.scanInheritedState ?? scanInheritedState)({
        worktreeBase: options.worktreeBase,
        processedDir: options.processedDir,
        discover: () => {
          if (cachedStartupDiscovery === undefined)
            return Promise.reject(new Error('startup discovery did not complete'));
          return Promise.resolve(
            cachedPartitions === undefined
              ? cachedStartupDiscovery
              : {
                  items: cachedStartupDiscovery,
                  waiting: cachedPartitions.waiting,
                  blocked: cachedPartitions.blocked,
                  gated: cachedPartitions.gated,
                },
          );
        },
        log: options.log,
        prStateProbe: options.prStateProbe,
      });
      const candidateSlugs = new Set<string>([
        ...state.halted.map((entry) => entry.slug),
        ...state.inProgress.map((entry) => entry.slug),
        ...state.eligible.map((entry) => entry.slug),
        ...state.processed.map((entry) => entry.slug),
        ...(state.waiting ?? []).map((entry) => entry.slug),
        ...(state.blocked ?? []).map((entry) => entry.slug),
        ...(state.gated ?? []).flatMap((entry) => (entry.kind === 'spec' ? [entry.slug] : [])),
        ...(await options.listOperatorParkedSlugs(options.projectRoot)),
      ]);
      const reconciliation = await options.reconcileParkedFeatures({
        projectRoot: options.projectRoot,
        autoCleanup: false,
        reclaimMergedWorktrees: false,
      });
      const annotations = new Map(
        reconciliation.entries.map(
          ({ slug, classification }) =>
            [
              slug,
              classification === 'orphan' ? 'orphan' : classification === 'merged' ? 'merged-ready' : undefined,
            ] as const,
        ),
      );
      const parked: ParkedEntry[] = [];
      for (const slug of candidateSlugs) {
        const entry = await enrichParkedCandidate({
          projectRoot: options.projectRoot,
          slug,
          annotation: annotations.get(slug),
          log: options.log,
          isOperatorParked: options.isOperatorParked,
          getProvenanceType: options.getProvenanceType,
        });
        if (entry) parked.push(entry);
      }
      const dashboardState = { ...state, parked };
      options.writeDashboard(
        renderDashboard(dashboardState, { mode: 'full' }),
        options.showCompleted
          ? renderDashboard(dashboardState, { mode: 'full', includeCompleted: true })
          : renderDashboard(dashboardState, {
              mode: 'compact',
              rowBudget: resolveRowBudget(options.consoleStream ?? process.stdout),
            }),
      );
    },
  };
}

type RepairClaimDisposition = { readonly kind: 'admit' } | { readonly kind: 'drop'; readonly reason: string };

function assertNever(value: never): never {
  throw new Error(`unhandled repair claim state: ${String(value)}`);
}

/**
 * Claim-time admission is deliberately stricter than sweep-time eligibility:
 * a queued repair may be stale by the time a worker slot becomes available.
 */
export function repairClaimDisposition(request: RepairRequest, state: PrMergeState): RepairClaimDisposition {
  if (state.readFailure || state.contextFailure) return { kind: 'drop', reason: 'state unreadable' };

  switch (state.state) {
    case 'MERGED':
    case 'CLOSED':
    case 'UNKNOWN':
    case 'NOTFOUND':
      return { kind: 'drop', reason: `state ${state.state.toLowerCase()}` };
    case 'OPEN':
      if (state.isDraft) return { kind: 'drop', reason: 'draft' };
      switch (request.kind) {
        case 'autoresolve':
          return state.mergeable === 'CONFLICTING'
            ? { kind: 'admit' }
            : { kind: 'drop', reason: `mergeable ${state.mergeable.toLowerCase()}` };
        case 'ci-fix':
          switch (state.checksOutcome) {
            case 'failed':
              return { kind: 'admit' };
            case 'pending':
            case 'green':
            case 'none':
              return { kind: 'drop', reason: `checks ${state.checksOutcome}` };
            default:
              return assertNever(state.checksOutcome);
          }
        default:
          return assertNever(request);
      }
    default:
      return assertNever(state.state);
  }
}

export function createClaimTimeRepairRunner(options: {
  projectRoot: string;
  tracker: Pick<TrackerClient, 'readPullRequestMergeState'>;
  log: (message: string) => void;
  isWorkClaimActive: (slug: string) => boolean;
  requeue?: (request: RepairRequest) => void;
  applyOutcome?: (completion: RepairCompletion, previous: WatchEntry) => Promise<void>;
  now?: () => Date;
  /** Injectable only for the fail-closed claim-persistence boundary. */
  updateWatch?: (
    projectRoot: string,
    mutate: (entries: WatchEntry[]) => unknown,
    options?: { strictWrite?: boolean },
  ) => Promise<unknown>;
}): (request: RepairRequest) => Promise<void> {
  const {
    projectRoot,
    tracker,
    log,
    isWorkClaimActive,
    requeue,
    applyOutcome = async () => {},
    now = () => new Date(),
  } = options;
  const persistWatch =
    options.updateWatch ??
    ((root: string, mutate: (entries: WatchEntry[]) => unknown) =>
      updateWatch(root, mutate as never, { strictWrite: true }) as Promise<unknown>);
  return async (request) => {
    let state: PrMergeState;
    try {
      state = await tracker.readPullRequestMergeState(request.prUrl, projectRoot, log);
    } catch {
      log(`[daemon] dropping repair ${request.prUrl}: state unreadable`);
      return;
    }
    const disposition = repairClaimDisposition(request, state);
    if (disposition.kind === 'drop') {
      log(`[daemon] dropping repair ${request.prUrl}: ${disposition.reason}`);
      return;
    }
    if (request.slug && isWorkClaimActive(request.slug)) {
      requeue?.(request);
      log(`[daemon] deferring repair ${request.prUrl}: feature is in flight`);
      return;
    }
    // Claim time, rather than sweep time, owns attempt accounting. A restart
    // after this serialized write intentionally consumes an attempt; a
    // queued/held/stale request does not.
    const claim = (await persistWatch(projectRoot, (entries) => {
      const previous = entries.find((entry) => entry.prUrl === request.prUrl);
      if (!previous) return { entries, result: { kind: 'missing' as const }, write: false };
      const entry =
        request.kind === 'ci-fix'
          ? { ...previous, ciFixAttempts: (previous.ciFixAttempts ?? 0) + 1, lastCiFixAt: now().toISOString() }
          : { ...previous, resolveAttempts: (previous.resolveAttempts ?? 0) + 1, lastResolveAt: now().toISOString() };
      return {
        entries: entries.map((candidate) => (candidate.prUrl === request.prUrl ? entry : candidate)),
        result: { kind: 'claimed' as const, entry, previous },
      };
    })) as { kind: 'missing' } | { kind: 'claimed'; entry: WatchEntry; previous: WatchEntry } | undefined;
    if (!claim || claim.kind === 'missing') {
      log(`[daemon] dropping repair ${request.prUrl}: watch entry missing`);
      return;
    }
    const { entry: claimedEntry, previous: previousEntry } = claim;
    if (request.kind === 'autoresolve') {
      await applyOutcome({ request, outcome: await request.run(claimedEntry) }, previousEntry);
      return;
    }
    await applyOutcome({ request, outcome: await request.run(claimedEntry) }, previousEntry);
  };
}

/**
 * Attaches the daemon renderer to a feature event bus. Persistence is owned
 * separately by the feature's EventPersister.
 */
export function attachFeatureEventRenderer(
  featureEvents: ConductorEventEmitter,
  featureLog: (message: string) => void,
): () => void {
  const renderEvent = (event: ConductorEvent) => renderDaemonEvent(event, featureLog);
  const renderableEvents = renderedEventTypes();
  for (const type of renderableEvents) featureEvents.on(type, renderEvent);
  return () => {
    for (const type of renderableEvents) featureEvents.off(type, renderEvent);
  };
}

/** Filesystem composition stays at the daemon boundary, outside child OTel wiring. */
function readDispatchSessionId(projectRoot: string, slug: string): string | undefined {
  try {
    return (
      readFileSync(join(projectRoot, '.worktrees', slug, '.pipeline', 'conduct-session-id'), 'utf8').trim() || undefined
    );
  } catch {
    return undefined;
  }
}

/**
 * Publish the durable feature occurrence that precedes a verified-rebase
 * recovery clear.  Keeping this at the daemon composition boundary ensures a
 * maintenance-only recovery has the same feature-owned event ledger and
 * forwarding attribution as a dispatched feature run.
 */
export async function publishVerifiedRebaseHaltCleared(input: {
  worktreePath: string;
  globalEvents: ConductorEventEmitter;
  featureSlug: string;
  completedHead: string;
}): Promise<void> {
  const scope = startFeatureEventPersistence(input.worktreePath, input.globalEvents, input.featureSlug);
  try {
    const event = {
      type: 'halt_cleared' as const,
      cause: 'verified-rebase' as const,
      eventId: `verified-rebase-halt-cleared:${input.featureSlug}:${input.completedHead}`,
    };
    // EventPersister's ordinary listener is deliberately best-effort.  This
    // recovery cannot clear its durable HALT until this occurrence is durable.
    // Only the writer that won the ledger append forwards it: emitting after a
    // duplicate append would replay the same occurrence on the daemon bus.
    if ((await persistFeatureEventDurably(scope.events, event)) === 'persisted') await scope.events.emit(event);
  } finally {
    await scope.drain();
  }
}

export async function runDaemonMode(opts: DaemonModeOptions): Promise<DaemonResult | undefined> {
  const { projectRoot, showCompleted } = opts;
  const engineRoot = opts.engineRoot ?? {
    conductorRoot: conductorRootForModuleDir(__dirname),
    ownEngineDir: __dirname,
  };
  const installedHarnessVersion = await installedHarnessVersionForConfig(__dirname);
  const daemonHarnessVersion = await resolveHarnessVersion(__dirname);
  const configResult = await loadMergedConfig(projectRoot, installedHarnessVersion);
  if (!configResult.ok && configResult.error.type !== 'missing') {
    throw new Error(`Config error: ${configResult.error.message}`);
  }
  const config = configResult.ok ? configResult.config : undefined;
  const daemonConcurrency = resolveDaemonCommandConcurrency(opts, config?.daemon_concurrency);

  // Backstop for every daemon launch path: refuse to run on a stale harness
  // install (missing/stale skill symlinks) — non-interactively, so it throws an
  // actionable error rather than silently dispatching unregistered skills (which
  // surfaces as a cryptic "no parseable result" HALT). The interactive prompt to
  // self-heal lives at `daemon start`.
  const ensureFresh = opts.ensureFresh ?? (() => ensureInstallFresh({ interactive: false }));
  // The local branch worktrees fork from and discovery reads. Resolve origin's
  // real default (main/master/trunk) rather than hardcoding 'main'; dispatcher
  // maintenance fast-forwards this branch at its refresh policy boundary (see
  // fastForwardRoot).
  const baseBranch = opts.baseBranch ?? (await originDefaultBranch(makeGitRunner(projectRoot))) ?? 'main';
  // Tee every daemon log line to a file so the daemon stays observable via
  // `conduct daemon logs` even when no one is attached to its tmux session. Console
  // (the session PTY) gets the colorized line
  // (#88); the file gets ANSI-stripped plain text so the persistent log never
  // carries escape codes — `daemon logs`/grep stay clean regardless of whether the
  // run had color on. The sink is opened once we own the repo (below); until then
  // `log` goes to the console only.
  let logSink: DaemonLogSink | null = null;

  let ciFixEnabled = true;

  // Task 4 (#521): own the halt-PR reconciliation outcome cache for the lifetime
  // of this daemon run. Constructed once, outside the sweep loop, and reused on
  // every startup + idle-poll sweep so steady-state (unchanged) PRs stay silent
  // instead of re-logging every tick. A fresh daemon run always starts with a
  // fresh (empty) cache — in-memory only, never persisted across process restarts.
  const haltPrSweepCache = new Map<string, PrSweepOutcome>();
  const parkedSweepCache = new Map<string, ParkClassification>();
  // Task 17: daemon-lifetime only; never persists a parked-reconcile result.
  const parkedReconciliationMemo = createParkedReconciliationMemo();
  const reconcileParkedAutoCleanup = config?.reconcile_parked_auto_cleanup ?? true;
  const reclaimMergedWorktrees = config?.reclaim_merged_worktrees ?? true;

  const log = createDaemonModeLogger({
    formatActivityLine: formatDaemonActivityLine,
    writeLive: (line) => console.log(`${chalk.dim('[daemon]')}${line.slice('[daemon]'.length)}`),
    // The persisted record gets a leading ISO-8601 UTC timestamp so activity
    // read back via `conduct daemon logs` can be correlated in time; the
    // console stays uncluttered for live watching.
    writePersisted: (line) => logSink?.write(formatDaemonLogLine(stripAnsi(line))),
  });
  // daemon.ts is also used as a plain core, where its `[daemon]` messages are
  // meaningful. Its daemon-mode renderer already owns that prefix, though, so
  // normalize only the core-to-renderer bridge to one durable/live prefix.
  const daemonCoreLog = (message: string): void =>
    log(message.startsWith('[daemon] ') ? message.slice('[daemon] '.length) : message);

  // Task 17: Create the transition-aware discovery logger
  // Logs fetch failures/recovery only on state transitions
  const discoveryLogger = createDiscoveryLogger(log);

  // CI-fix readiness is evaluated by the selected build provider at the
  // invocation boundary. Do not let a Claude-only startup probe veto a
  // configured Codex repair path.

  // ADR-010: claim the 1-per-repo pidfile so this daemon's liveness is observable
  // (the pidfile under .daemon/ holds our pid) and a second daemon for the same repo
  // refuses to start. A live owner → exit now; we release the lock on completion below.
  // ADR Decision item 3: enable bounded-wait polling for takeover scenario (10s/250ms)
  const LOCK_HELD_EXIT_CODE = 3;
  const lock = await holdLock(projectRoot, { takeoverWaitMs: 10_000, pollMs: 250 });
  if (lock === null) {
    const holder = await readPidRecord(projectRoot);
    if (holder && holder.pid) {
      log(
        `another daemon is already running (pid ${holder.pid})${holder.engineDir ? ` engineDir ${holder.engineDir}` : ''} for ${projectRoot}; exiting`,
      );
    } else {
      log(`another daemon is already running for ${projectRoot}; exiting`);
    }
    const exitProcess = opts.exitProcess ?? process.exit;
    exitProcess(LOCK_HELD_EXIT_CODE);
    return;
  }
  // We own the repo: open the activity log and start teeing. renderDaemonEvent and
  // every feature start/finish line already route through `log`, so this single tee
  // captures the full BUILD-phase narrative (per-step results, shipped/failed + PR).
  logSink = await openDaemonLog(projectRoot);
  // #405: engine diagnostics (console.warn/console.error from autoheal, task-seed,
  // etc.) were visible only in the live pane and absent from daemon.log
  // (`grep 'Path corroboration' daemon.log` → 0 while the pane was full of them).
  // Tee them into the activity log so post-hoc forensics see what the operator saw.
  // Conductors run in-process, so this process-level tee covers all engine warnings.
  const originalConsoleWarn = console.warn.bind(console);
  const originalConsoleError = console.error.bind(console);
  const teeConsoleLine = (level: string, args: unknown[]): void => {
    try {
      const line = args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ');
      for (const body of composeDaemonLineBodies(stripAnsi(line), 0)) {
        logSink?.write(formatDaemonLogLine(formatDaemonConsoleTeeLine(level, body)));
      }
    } catch {
      // Best-effort: the tee must never disrupt the warning path itself.
    }
  };
  console.warn = (...args: unknown[]) => {
    originalConsoleWarn(...args);
    teeConsoleLine('warn', args);
  };
  console.error = (...args: unknown[]) => {
    originalConsoleError(...args);
    teeConsoleLine('error', args);
  };
  log(
    lock.owned
      ? `holding daemon lock (pid ${lock.pid}) for ${projectRoot}`
      : `WARNING: could not write pidfile for ${projectRoot}; liveness is not observable`,
  );
  // Crash/signal backstop: best-effort sync unlink + log flush if the process exits
  // abnormally (the normal path removes this and releases asynchronously below). A
  // missed release is self-healing — the next daemon reclaims a dead-pid pidfile.
  const releaseBackstop = (): void => {
    logSink?.closeSync();
    lock.releaseSync();
  };
  process.once('exit', releaseBackstop);

  // Task 5: run the install-freshness check (which may trigger publish/GC)
  // only AFTER holdLock has succeeded and the exit backstop above is
  // registered. This closes the pre-lock startup window where GC could
  // self-evict the running daemon's own dist before any pidfile/backstop
  // protection existed — a throw here (stale-install refusal) now
  // propagates with the lock already guarded by releaseBackstop on exit.
  // Stamp this process's own engine version onto env BEFORE any GC-triggering
  // step runs, so publish-engine.mjs's gcVersions call (Task 3) can never
  // delete the dist-versions/<id> this daemon is currently running out of.
  Object.assign(process.env, selfGuardEnv());
  await ensureFresh();

  const runHaltClassMigration = opts.runHaltClassMigration ?? runOwnedHaltClassMigration;
  const worktreeBase = await runHaltClassMigration(lock, projectRoot, {
    ensureWorktreeBase: (path) => mkdir(path, { recursive: true }).then(() => undefined),
    migrateHaltClasses: migrateLegacyHaltClasses,
    log,
  });
  if (worktreeBase === null) return;

  // Task 22: Process-level SIGTERM handler for daemon mode. Track all in-flight
  // rate-limit waits and conductors across N concurrent workers so one handler
  // can abort, close ledgers, and coordinate the drain.
  const allWaitSignals = new Set<AbortController>();
  const activeConductors = new Set<Conductor>();
  // Count the runDaemon executor boundary so the scaled drain budget covers
  // every live child through the one dispatch seam.
  let activeExecutorCount = 0;
  // Assigned when the child executor is composed below. Keep the signal
  // handler independent from construction order while still stopping children
  // before the scheduler begins its drain and before the daemon lock releases.
  let stopChildExecutors: (() => Promise<void>) | undefined;
  let abortChildBroker: (() => void) | undefined;
  let recordDaemonShutdown: (() => Promise<void>) | undefined;

  // #561 (Story 1 + Story 3): SIGTERM must drain in-flight work before the
  // lock is released — force-exiting on SIGTERM (the old behavior) let a
  // second daemon race the pidfile while a conductor was still mid-write.
  // The teardown controller gives the daemon loop a bounded window to drain
  // (via shouldStop, wired into runDaemon below); if the drain doesn't
  // finish within its live-drain-set-scaled grace period, onForceRelease fires as a
  // last-resort backstop: release the lock synchronously and exit non-zero,
  // logged with a greppable marker for post-hoc forensics.
  const FORCE_RELEASE_TIMEOUT_MS = 30_000;
  const teardown = createScaledDaemonTeardown({
    perExecutorTimeoutMs: FORCE_RELEASE_TIMEOUT_MS,
    liveExecutorCount: () => activeExecutorCount,
    onForceRelease: () => {
      log(
        `[daemon] teardown force-release: drain did not complete within its scaled ${FORCE_RELEASE_TIMEOUT_MS / 1000}s-per-executor bound — releasing lock and exiting`,
      );
      releaseBackstop();
      const exitProcess = opts.exitProcess ?? process.exit;
      exitProcess(1);
    },
  });

  // Task 22 / #561: Install ONE process-level SIGTERM handler (not N
  // per-conductor). When SIGTERM fires, abort all in-flight waits so they
  // unblock promptly, then request the bounded drain-then-release teardown
  // — runDaemon's shouldStop dep (wired below) sees the request at the top
  // of its loop and exits normally, after which the completion path
  // releases the lock. No direct process.exit here: the only force-exit
  // path is the teardown's bounded onForceRelease backstop above.
  const daemonSigtermHandler = async () => {
    // Abort all in-flight rate-limit waits across all conductors
    for (const controller of allWaitSignals) {
      controller.abort();
    }
    abortChildBroker?.();
    await recordDaemonShutdown?.();
    await stopChildExecutors?.();
    // Daemon conductors intentionally have no per-conductor SIGTERM listener.
    // Close their real lifecycle ledgers before the scheduler drain can release
    // this process; each closure joins an in-flight terminal if one exists.
    await Promise.all([...activeConductors].map((conductor) => conductor.closeOpenExecutionsForShutdown()));
    // Request the drain — runDaemon observes shouldStop() at its next loop
    // boundary and stops with stoppedReason 'signal_teardown'; the normal
    // completion path below then releases the lock and exits.
    teardown.requestStop();
  };
  process.on('SIGTERM', daemonSigtermHandler);

  // FR-4/FR-7: honor a pause marker set BEFORE this daemon even booted (e.g. the
  // daemon was stopped, `conduct daemon pause` ran, then the daemon was started
  // again). isPaused is fail-closed (pause-marker.ts) — a corrupt marker still
  // reads as paused, so ambiguity here never dispatches. Logged once at boot so
  // `conduct daemon logs` makes the paused state visible immediately, in
  // addition to the same isPaused() gate re-polled every loop iteration below.
  const pausedAtBoot = await isPaused(projectRoot);
  if (pausedAtBoot) {
    log('daemon is paused — booting with zero dispatch until resumed (see `conduct daemon resume`).');
  }

  // Task T29: consume the pending-restart marker at boot. A fresh boot IS the
  // restart (whether self-spawned or manually started), so consume exactly once
  // here and log the fulfilled intent for observability. consumeOnBoot is
  // idempotent (absent marker returns null, no-op); multiple writes while busy
  // produce one logical intent that fires once (latest payload) at boot.
  const consumedRestartIntent = await consumeOnBoot(projectRoot);
  if (consumedRestartIntent) {
    const blockingSlug = consumedRestartIntent.blockingSlug
      ? ` (was waiting behind ${consumedRestartIntent.blockingSlug})`
      : '';
    const requestedBy = consumedRestartIntent.requestedBy ? ` by ${consumedRestartIntent.requestedBy}` : '';
    log(`restart marker consumed${blockingSlug}${requestedBy} at boot.`);
  }

  // Self-host classification (Phase 6). Decided ONCE per daemon against the MAIN
  // repo root (`projectRoot`) — "is this daemon building the harness itself?" — not
  // per-worktree (a worktree path never equals the harness root). Honors the
  // config activation override (`auto`/`force_on`/`force_off`). Constant for every
  // feature this daemon builds; threaded to each Conductor as `selfHost`. For any
  // non-harness repo this is false and the build path is byte-for-byte unchanged.
  const isSelfHost = await classifySelfHost(defaultSelfHostDetector(), config, projectRoot);
  // One daemon process owns both dispatcher root mutations and every
  // in-process self-host executor's fingerprint window.
  const liveBoundaryCoordinator = isSelfHost ? new LiveBoundaryCoordinator() : undefined;
  const coordinatedRootMutation = <T,>(mutation: () => Promise<T>, deferLog: (reason: string) => void): Promise<T> =>
    liveBoundaryCoordinator ? liveBoundaryCoordinator.runMutation(mutation, deferLog) : mutation();
  if (isSelfHost) {
    log('self-host mode active — harness self-build guardrails enabled for this daemon.');
  }

  // Tasks 8-10: Boot sequence wired through initStaleEngineState primitive
  // - Capture engine identity at startup
  // - Log ARMED/DISARMED status (gated by config + self-host mode)
  // - Startup handshake (read, log, clear RESTART_PENDING marker if present)
  // - Handle non-convergence suppression (target ≠ fresh identity)
  const engineEntryPath = engineEntryPathForRepo(projectRoot);
  const isArmed = (config?.auto_restart_on_stale_engine ?? false) && isSelfHost;
  // Task 8: append the pinned version's stamped source SHA to the boot
  // "daemon identity: ..." log line (never crashes — 'unknown' when the
  // `.engine-source-sha` sidecar is absent, e.g. pre-feature versions).
  const engineSourceSha = await readEngineSourceSha(engineEntryPath);
  const logWithEngineSourceSha = (msg: string): void => {
    log(msg.startsWith('daemon identity: ') ? `${msg} (source sha: ${engineSourceSha})` : msg);
  };
  const engineIdentity = await initStaleEngineState({
    repoPath: projectRoot,
    entryPath: engineEntryPath,
    flag: isArmed,
    log: logWithEngineSourceSha,
  });

  // Production stale-engine checker (adr-2026-07-03-daemon-auto-restart-stale-engine §1-2):
  // capture failure ⇒ permanently disabled checker (always 'current', warns once).
  const staleEngineChecker =
    engineIdentity !== null
      ? createStaleEngineChecker(engineIdentity, engineEntryPath, log)
      : createStaleEngineChecker(null, log);

  // One daemon-wide forwarding bus keeps rendering global. Each feature owns a
  // local persistence bus plus provider runtime/session state; rate limits remain shared.
  const events = new ConductorEventEmitter();
  installDaemonProcessServices({ projectRoot, events });
  // The predecessor attribution happens before the first dispatch. Subscribe
  // now: TerminalSubscriber does not replay events that predate attachment.
  // Feature events have already been rendered through their slug-aware proxy
  // listener before ForwardingEventEmitter projects them onto this root bus.
  // Keep this direct root listener consistent with TerminalSubscriber below:
  // rendering forwarded events here would produce a second, untagged line.
  let renderRootEventsBeforeSubscriberStarts = true;
  const renderDaemonEventOnRootBus = (event: ConductorEvent) => {
    if (!renderRootEventsBeforeSubscriberStarts) return;
    if (isForwardedFromFeature(event)) return;
    renderDaemonEvent(event, log);
  };
  for (const type of renderedEventTypes()) events.on(type, renderDaemonEventOnRootBus);
  // Both daemon-only occurrences and forwarded feature events share one bus;
  // the sibling ledger deliberately persists only daemon-origin copies.
  const daemonEventPersistence = startDaemonEventPersistence(projectRoot, events, log);
  // This runs only after this daemon owns the lock and its root ledger writer
  // is live, so a predecessor attribution is durable before any new dispatch.
  await attributePreviousDaemonDeath({ projectRoot, currentPid: process.pid, emit: (event) => events.emit(event) });
  await emitDeprecatedConfigKeyEvents(configResult, events);
  // One gate for both daemon-source writers: recording the shutdown sample
  // closes interval and step-boundary sampling together.
  const daemonSamplingGate = createDaemonSamplingGate();
  const daemonMemorySampler = startDaemonMemorySampler(events, {
    ...heapDumpOptionsFromConfig(config),
    gate: daemonSamplingGate,
  });
  const daemonOtel = wireDaemonOtel(config ?? {}, {
    mainRoot: projectRoot,
    project: projectRoot,
    projectName: basename(projectRoot),
    workerName: resolveWorkerName(resolveOtelConfig(config ?? {}, join(projectRoot, '.pipeline'))),
    harnessVersion: await resolveHarnessVersion(__dirname),
    rootEvents: events,
  });
  // The daemon owns SIGHUP, while each dispatch owns its tracer provider.
  // Keep the providers discoverable until their feature teardown completes so
  // the daemon can flush all pending spans before it re-raises SIGHUP.
  const activeDispatchVisualizers = new Set<{ stop: () => Promise<void> }>();
  // SIGHUP is the daemon respawn boundary. Flush active dispatch and
  // daemon-owned OTel providers here; scheduler draining remains exclusively
  // the SIGTERM path.
  const removeDaemonOtelSighupHandler = installDaemonOtelSighupHandler({
    daemonOtel,
    activeDispatchVisualizers,
    // This closure is deliberately late-bound: handlers are installed before
    // the process sampler is composed below.
    recordShutdown: async () => {
      await recordDaemonShutdown?.();
    },
    ...(opts.processAdapter ? { processAdapter: opts.processAdapter } : {}),
    ...(opts.awaitDaemonOtelStop ? { awaitStop: opts.awaitDaemonOtelStop } : {}),
  });
  // Dispatch visualizers skip their own SIGINT/SIGTERM listeners (SIGTERM is
  // the daemon drain); the daemon keeps the best-effort Ctrl-C flush.
  const removeDaemonOtelSigintHandler = installDaemonOtelSigintHandler({
    activeDispatchVisualizers,
    recordShutdown: async () => {
      await recordDaemonShutdown?.();
    },
    ...(opts.processAdapter ? { processAdapter: opts.processAdapter } : {}),
    ...(opts.awaitDaemonOtelStop ? { awaitStop: opts.awaitDaemonOtelStop } : {}),
  });
  const rateLimitEpisode = createRateLimitEpisode();
  const providerAvailability = createProviderAvailability({ now: () => Date.now() });
  // Replay only daemon-origin records. Feature-forwarded events are deliberately
  // absent from this ledger, so a restart never relies on a feature worktree.
  const daemonSuppressionLedger = await readFile(join(projectRoot, '.daemon', 'events.jsonl'), 'utf8').catch(() => '');
  restoreProviderAvailabilityFromDaemonLedger({
    availability: providerAvailability,
    ledger: daemonSuppressionLedger,
    now: Date.now(),
  });
  // Task 20: track which parks were episode-caused so the episode-end sweep
  // (runDaemon's active→inactive transition hook) can recover exactly those.
  const episodeHaltTracker = createEpisodeHaltTracker();
  const registry = new PluginRegistry();
  const globalPluginsDir = join(process.env.HOME || '', '.ai-conductor', 'plugins');
  const projectPluginsDir = join(projectRoot, '.ai-conductor', 'plugins');
  await discoverPlugins(globalPluginsDir, projectPluginsDir, registry);
  // Discover before registration: unavailable built-ins must never enter the
  // registry, and configured unavailable ids need their installation diagnosis
  // before the generic unknown-provider validation below.
  const providerDiscovery = await discoverInstalledProviders({
    events,
    ...(opts.providerDiscoveryRunner ? { runner: opts.providerDiscoveryRunner } : {}),
  });
  // Feature-scoped renderers are installed in beginFeatureRun (and via
  // createSlugScopedProviderExecution below) with the feature-owned logger.
  // This global subscriber renders anything emitted directly on the
  // daemon-wide bus (untagged) so those events keep reaching daemon.log
  // exactly as they did before per-feature tagging was introduced.
  const rendererOpts: TerminalRendererOptions = {
    stateFilePath: join(projectRoot, '.pipeline', 'conduct-state.json'),
    steps: ALL_STEPS,
    readStateFn: readState,
    projectRoot,
  };
  registerBuiltins(registry, config?.codex_doctor_timeout_seconds, new Set(providerDiscovery.installed));
  // Register terminal for the renderer registry, but preserve the daemon's
  // daemon-log-only global subscription.
  const subscriber = registerTerminalBuiltins(registry, events, rendererOpts, [], false);
  registry.markInitialized();
  validateProviderInstallation({
    config: config ?? {},
    discovery: providerDiscovery,
  });
  await validateConfiguredProviderModels({
    config: config ?? {},
    discovery: providerDiscovery,
    ...(opts.providerModelProbeRunner ? { runner: opts.providerModelProbeRunner } : {}),
  });
  await resolveProviderModelTiers({
    discovery: providerDiscovery,
    projectRoot,
    ...(opts.providerModelProbeRunner ? { runner: opts.providerModelProbeRunner } : {}),
  });
  validateRegisteredProviderSelections({
    config: config ?? {},
    registeredProviders: registry.list('llm_provider'),
  });
  const globalSubscriberLog = createOwnershipAwareDaemonLogger(log);
  const daemonLogRenderer: UIRenderer = {
    name: 'daemon-log',
    async handle(event) {
      // Events forwarded from a feature-scoped bus (see ForwardingEventEmitter)
      // are already rendered, tagged, by that feature's own listeners
      // (the child broker). Rendering them here would double-print them,
      // once tagged and once untagged.
      if (isForwardedFromFeature(event)) return;
      renderDaemonEvent(event, globalSubscriberLog);
    },
    async stop() {},
  };
  subscriber.start([daemonLogRenderer]);
  // The direct root listener above covers startup occurrences that predate the
  // subscriber. Once it is attached, TerminalSubscriber is the sole root
  // renderer so daemon-owned events (including OTel lifecycle errors) cannot
  // be printed twice.
  renderRootEventsBeforeSubscriberStarts = false;
  const readOnlyReviewCapabilityProbe = opts.probeReadOnlyReviewCapability ?? probeReadOnlyReviewCapability;
  const readOnlyReviewCapabilities = Object.freeze(
    Object.fromEntries(
      await Promise.all(
        collectReadOnlyReviewCapabilityProviders(config).map(async (provider) => {
          const capability = await readOnlyReviewCapabilityProbe({
            provider,
            platform: process.platform,
            scratchDir: join(projectRoot, '.pipeline', 'read-only-review-probe'),
            runProcess: async (executable, args) => {
              const result = await execFile(executable, [...args]);
              return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
            },
          });
          await events.emit({ type: 'build_review_read_only_capability', ...capability });
          return [provider, capability] as const;
        }),
      ),
    ),
  ) as Readonly<Record<string, ReadOnlyReviewCapability>>;
  const configuredProviders = normalizeProviderSelection(config?.llm_provider);
  const createProviderExecution = (eventTarget = events, runtimeLog = log): ProviderExecutionContext => ({
    configuredProviders,
    runtimes: createProviderRuntimeSet(registry, runtimeLog, config),
    sessions: new ProviderSessionStore(),
    config,
    providerAvailability,
    onProviderSuppressed: (provider, deadline) =>
      events.emit({
        type: 'provider_suppressed',
        provider,
        deadline,
      }),
    // The per-feature Conductor composes self-host authority around this
    // resolved-candidate boundary; keep it present for every daemon context.
    withCandidateSafety: createCandidateSafetyBoundary(),
    ...providerExecutionEventCallbacks(eventTarget),
    ...(runtimeLog ? { diagnosticLog: runtimeLog } : {}),
  });
  // Slug-aware recovery dispatchers (rebase-autoresolve, ci-fix) know the
  // feature slug but have no persistent per-feature event bus like
  // child feature events. Give them their own scoped bus + logger
  // so their provider_fallback transitions and subprocess diagnostics render
  // tagged with the slug (e.g. `[daemon][<slug>] ...`) instead of falling
  // back to the untagged global logger.
  const createSlugScopedProviderExecution = async (
    slug: string,
    worktreeRoot: string,
    dispatchId: string,
  ): Promise<ProviderExecutionContext> => {
    const scopedEvents = new ConductorEventEmitter();
    const scopedLog = createFeatureDaemonLogger(slug, (message) => log(message, true), formatDaemonFeatureTag(slug));
    subscribeScopedProviderRendering(scopedEvents, scopedLog);
    subscribeRecoverySessionOccurrences(scopedEvents, scopedLog);
    const providerExecution = createProviderExecution(scopedEvents, scopedLog);
    const provider = providerExecution.configuredProviders[0];
    if (!provider) throw new Error('daemon recovery dispatch requires a configured provider');
    const managedSessionContext = await prepareDaemonFeatureManagedSessionContext({
      projectRoot,
      worktreeRoot,
      featureSlug: slug,
      dispatchId,
      provider,
    });
    return {
      ...providerExecution,
      managedSessionContext,
      prepareManagedSessionObservation: createManagedSessionObservationPreparer((input) =>
        probeManagedObservationDestination({
          ...input,
          runProcess: async (executable, args) => {
            const result = await execFile(executable, [...args]);
            return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
          },
        }),
      ),
    };
  };

  // Repair providers can write in a transient worktree, but their producer
  // records are projected through the retained feature's persistence scope.
  // Deriving this subscription from EVENT_SINKS keeps refusals and bypasses
  // visible on the same feature logger as normal feature dispatches.
  const subscribeRecoverySessionOccurrences = (
    eventSource: ConductorEventEmitter,
    eventLog: (message: string) => void,
  ): void => {
    for (const type of renderedSessionOccurrenceTypes()) {
      eventSource.on(type, (event) => renderDaemonEvent(event, eventLog));
    }
  };
  // The pool emits a feature's start/resume/done records before and after its
  // worktree scope exists. Cache the scoped logger by slug so those lifecycle
  // records and the worktree-owned records share one immutable attribution.
  const featureLogs = new Map<string, (message: string) => void>();
  const featureLogFor = (slug: string): ((message: string) => void) => {
    let featureLog = featureLogs.get(slug);
    if (!featureLog) {
      featureLog = createFeatureDaemonLogger(slug, (message) => log(message, true), formatDaemonFeatureTag(slug));
      featureLogs.set(slug, featureLog);
    }
    return featureLog;
  };
  // Child feature events arrive on a proxy bus. Attach the visualizer there,
  // using the immutable
  // WorkOrder pin rather than this supervisor's loaded engine version.
  const attachChildFeatureOtelVisualizer = (
    trace: { slug: string; engineVersionId: string; sourceRef?: string },
    featureEvents: ConductorEventEmitter,
  ): (() => Promise<void>) => {
    const pipelineDir = join(projectRoot, '.worktrees', trace.slug, '.pipeline');
    const dispatchTrace = buildDispatchTraceIdentity(projectRoot, trace.slug, {
      harnessVersion: daemonHarnessVersion,
      sourceRef: trace.sourceRef,
      runId: readDispatchSessionId(projectRoot, trace.slug),
    });
    const visualizerContext = {
      pipelineDir,
      runId: dispatchTrace.runId,
      feature: trace.slug,
      project: projectRoot,
      branch: dispatchTrace.branch,
      engineVersion: trace.engineVersionId,
      metrics: false,
      // The attachment hook owns dispatch visualizer shutdown. In particular,
      // it waits until the child has forwarded its closing events during a
      // daemon SIGTERM drain before detaching the visualizer.
      installProcessSignalHandlers: false,
      harnessVersion: daemonHarnessVersion,
      ...(trace.sourceRef ? { sourceRef: trace.sourceRef } : {}),
    };
    const visualizer = daemonOtel?.spoolRuntime
      ? wireOtelVisualizer(
          config ?? {},
          {
            ...visualizerContext,
          },
          featureEvents,
          daemonOtel.spoolRuntime,
        )
      : wireOtelVisualizer(config ?? {}, visualizerContext, featureEvents);
    if (visualizer) activeDispatchVisualizers.add(visualizer);
    return async () => {
      if (!visualizer) return;
      await stopDispatchVisualizer(visualizer, activeDispatchVisualizers);
    };
  };
  // The same registry backs dispatcher claims and every maintenance liveness
  // check. A sweep may observe a terminal PR while its executor still owns the
  // worktree; that worktree must remain until the claim is released.
  const workClaims = new InMemoryWorkClaims();
  const worktreeLifecycle = new WorktreeLifecycleQueue();
  const isWorkClaimActive = makeWorkClaimLivenessPredicate(workClaims);
  const canRemoveWorktree = makeWorktreeRemovalPredicate(isWorkClaimActive, log);
  const workOrderGit = createWorkOrderGitRunner(projectRoot);
  // Root-owned terminal effects and maintenance retain their shared adapters;
  // feature execution itself has no supervisor conductor path.
  const maintenanceDeps = makeFeatureRunnerDeps({
    projectRoot,
    worktreeBase,
    baseBranch,
    events,
    log,
    verbose: config?.daemon_verbose ?? false,
    dispatchStartTimeoutSeconds: resolveDispatchStartTimeoutSeconds(config),
    teardownTimeoutSeconds: resolveTeardownTimeoutSeconds(config),
    workOrderGit,
    worktreeLifecycle,
    effectiveConcurrency: daemonConcurrency.concurrency,
  });

  const createWorkOrder = async (item: BacklogItem) => {
    const baseSha = item.baseSha ?? (await resolveDaemonBaseSha(projectRoot, baseBranch));
    if (!baseSha) {
      throw new Error(`daemon work claim ${item.slug} could not resolve pinned base SHA`);
    }
    const enginePin = await resolveEnginePin({
      conductorRoot: engineRoot.conductorRoot,
      storeRoot: resolveEngineStoreRoot({ conductorRoot: engineRoot.conductorRoot }),
      // A versioned install has its forkable index.js directly in __dirname.
      ownEngineDir: engineRoot.ownEngineDir,
    });
    return buildWorkOrder(
      {
        repository: basename(projectRoot),
        slug: item.slug,
        baseSha,
        baseBranch,
        enginePin,
        effectiveConcurrency: daemonConcurrency.concurrency,
        selfHost: isSelfHost,
        readOnlyReviewCapabilities,
        documentRefs: await resolveDaemonWorkOrderDocumentRefs(projectRoot, baseSha, item.slug, item),
        tier: item.tier,
        sourceRef: item.sourceRef,
        track: item.track,
        band: item.band,
        resolutionMode: item.resolutionMode,
        applicabilityDeclarations: item.applicabilityDeclarations,
        applicabilityBaseContentSha256: item.applicabilityBaseContentSha256,
        applicabilityIgnored: item.applicabilityIgnored,
      },
      workOrderGit,
    );
  };
  const engineStoreRoot = resolveEngineStoreRoot({ conductorRoot: engineRoot.conductorRoot });
  let protocolMismatchPending = false;
  const executorBroker = createExecutorBroker({
    rateLimitEpisode,
    providerAvailability,
    liveBoundaryCoordinator,
    worktreeLifecycle,
    rootEvents: events,
    featureLogFor,
    attachFeatureEventRenderer: (slug, featureEvents) => attachFeatureEventRenderer(featureEvents, featureLogFor(slug)),
    attachFeatureOtelVisualizer: attachChildFeatureOtelVisualizer,
    ...(daemonOtel ? { instrumentHost: daemonOtel.instrumentHost, acceptedChildren: daemonOtel.acceptedChildren } : {}),
    log,
  });
  let daemonProcessMemorySampler: ReturnType<typeof startDaemonProcessMemorySampler> | undefined;
  const childExecutor = createChildProcessFeatureExecutor({
    projectRoot,
    // The order carries only a stable version id. Resolve it from the immutable
    // store at fork time, never through the floating dist link.
    engineDirForOrder: (order, useSupervisorBuild) =>
      useSupervisorBuild ? engineRoot.ownEngineDir : realpathSync(join(engineStoreRoot, order.engineVersionId)),
    supervisorEngineVersionId: resolveEngineVersion(engineRoot.ownEngineDir),
    rootEvents: events,
    attachBroker: executorBroker.attach,
    ...(daemonOtel
      ? {
          acceptOtelProjection: (slug, order) =>
            buildDispatchTraceIdentity(projectRoot, slug, {
              harnessVersion: daemonHarnessVersion,
              sourceRef: order.sourceRef,
              runId: readDispatchSessionId(projectRoot, slug),
            }),
        }
      : {}),
    dispatchStartTimeoutMs: resolveDispatchStartTimeoutSeconds(config) * 1_000,
    teardownTimeoutMs: resolveTeardownTimeoutSeconds(config) * 1_000,
    onProtocolMismatch: () => {
      log('[daemon] executor protocol mismatch; supervisor-build failover requested');
      protocolMismatchPending ||= isArmed;
      return isArmed;
    },
    log,
    latestMemory: (pid) => daemonProcessMemorySampler?.latest(pid),
    ...(opts.executorFork === undefined ? {} : { fork: opts.executorFork }),
  });
  const executor = {
    async execute(order: WorkOrder) {
      try {
        return await childExecutor.execute(order);
      } finally {
        await daemonOtel?.flush();
      }
    },
  };
  const processMemorySampler = startDaemonProcessMemorySampler(events, () => childExecutor.runningChildren(), {
    gate: daemonSamplingGate,
  });
  daemonProcessMemorySampler = processMemorySampler;
  // The sampler owns idempotence: the first call closes sampling and records
  // the one shutdown sample; later calls record nothing.
  recordDaemonShutdown = () => processMemorySampler.shutdown();
  // A self-restart is a deliberate stop: mark it before the trigger, and
  // reopen sampling only when the trigger fails and the daemon stays alive.
  const triggerSelfRestart =
    opts.triggerSelfRestart === undefined
      ? undefined
      : recordShutdownAroundRestartTrigger(processMemorySampler, opts.triggerSelfRestart);
  stopChildExecutors = () => childExecutor.stopAll();
  abortChildBroker = () => executorBroker.abortAll();
  // Reap a predecessor's durable child references before the scheduler can
  // claim work. This makes successor takeover deterministic rather than
  // allowing a new claim to overlap a still-running old executor.
  await sweepExecutorRecordsOnBoot(projectRoot);
  const continuous = opts.continuous ?? false;
  // Continuous with no ceiling at all runs unbounded — surface that loudly
  // rather than silently looping forever (Phase 7 "hard ceilings" intent).
  const hasCeiling =
    opts.maxItems != null || opts.maxCostTokens != null || opts.maxRuntimeSeconds != null || opts.maxIdlePolls != null;
  if (continuous && !hasCeiling) {
    log(
      'WARNING: --continuous with no ceiling (--max-items/--max-cost/--max-runtime/--max-idle-polls) runs unbounded; Ctrl-C to stop.',
    );
  }

  log(formatDaemonStartupLog(daemonConcurrency, continuous));
  const concurrencyWarning = formatDaemonConcurrencyWarning(daemonConcurrency);
  if (concurrencyWarning !== null) log(concurrencyWarning);

  // Shared backlog discovery — used both by the pool and the startup dashboard's
  // ELIGIBLE group, so they stay in lockstep. Dispatcher maintenance uses
  // `refresh:true` at its rate-limited policy boundary, including a free slot
  // while executors run; WorkOrders pin active builds to their claimed base.
  //
  // ADR-014: the discoverTick closure is now encapsulated in a WorkSource adapter
  // so the run-loop is decoupled from direct fs/git I/O and tests can inject fakes.
  // Owner-gate wiring (adr-2026-06-30-* / adr-2026-07-01-machine-scoped-operator-identity):
  // resolve the daemon owner FRESH each pass (no caching) so a reconfigured
  // `spec_owner` / changed gh login takes effect next pass (FR-14); back the
  // committed stamp + first-appearance readers with the real git runner (the main
  // checkout, never a worktree). The grandfather cutover comes from validated
  // config; MISSING → null, the documented default (un-owned specs skip as
  // indeterminate).
  //
  // D1 (machine-scoped identity): the owner is resolved via
  // `makeMachineOwnerResolver`, which reads `spec_owner` ONLY from the user config
  // (~/.ai-conductor/config.yml) → `gh` login → unresolved. The PROJECT config
  // (`config`, from loadConfig) is deliberately NOT consulted for identity, so a
  // committed `spec_owner` can never leak one operator's identity onto everyone.
  // D3 (fail-closed): when neither the user-config owner nor a gh login resolves,
  // the resolver returns `{ resolved: false }` and discovery builds NOTHING.
  // ADR-1 naming: `daemonOwner`, never a bare `owner`.
  const ownerGh: GhRunner = makeProductionGh();
  const tracker = createGithubTrackerClient(ownerGh, { events });
  const ownerGit = makeGitRunner(projectRoot);
  // Halt presentation is feature state, never daemon-global state.  Preserve
  // the read-only sweep transport while deriving a fresh guarded runner from
  // each PR's committed feature marker for every mutation attempt.
  const haltPrOperations = createDaemonHaltPrOperations({
    projectRoot,
    baseBranch,
    gh: ownerGh,
    git: ownerGit,
    resolveMachineOwner: makeMachineOwnerResolver(ownerGh, projectRoot),
    events,
  });
  const haltPrGit = makeFinishPublicationGit();

  // Construct one shared ordering source per daemon run. Its priority cache is
  // process-local, while each discover pass receives a fresh blocker resolver.
  const { priorityResolver, makeResolver } = createDaemonOrderingReaders({
    run: ownerGh,
    cwd: projectRoot,
    events,
    log,
  });

  // Task 12 (adr-2026-07-03-gated-snapshot-status-read-model): the daemon
  // directory backing `.daemon/gated.json` — every discovery pass rewrites
  // it via `onGatedDiscovered` below, the SAME `gated` list `discoverBacklog`
  // just computed (populated, empty, or the identity-unresolved
  // early-return's repo-warning-only list alike).
  const daemonDir = join(projectRoot, '.daemon');

  // Task 21 (adr-2026-07-03-gate-writeback-daemon-tick, Tasks 17-20): announce
  // each owner-gated spec on its implementation PR (if one was already opened
  // by an earlier build attempt, e.g. a halted worktree whose ownership later
  // changed) and on its originating Source-Ref issue (intake specs only).
  // Both `announceGatedPr`/`announceGatedIssue` are fire-and-forget/
  // never-throw (see gate-writeback.ts), so a `gh` failure here never blocks
  // or aborts the discovery pass that produced the gated list. Runs AFTER the
  // snapshot write (Task 12) so `.daemon/gated.json` is never delayed behind
  // network calls to GitHub.
  const gatedWritebackDeps = {
    cwd: projectRoot,
    operations: createGuardedGithubOperationRunner(ownerGh, {
      cwd: projectRoot,
      intake: createGithubIntakeAuthorization({ gh: ownerGh, cwd: projectRoot }),
      events,
    }),
    log,
    warnedSkips: new Set<string>(),
    verbose: config?.daemon_verbose ?? false,
  };
  const announceGated = async (gated: Awaited<ReturnType<typeof discoverBacklog>>['gated']) => {
    for (const entry of gated) {
      if (entry.kind !== 'spec') continue;
      // The spec's implementation PR, if a prior build attempt already opened
      // one (e.g. halted mid-build before ownership changed underneath it).
      // Gated specs are discovered pre-dispatch, so per-slug worktree state
      // is normally absent — fall back to resolving the merged spec PR from
      // origin by its spec/<slug> branch (lookup-only, never creates a PR).
      const perSlugStateFile = join(worktreeBase, entry.slug, '.pipeline', 'conduct-state.json');
      const slugState = await readState(perSlugStateFile);
      const prUrl =
        (slugState.ok ? slugState.value.pr_url : undefined) ??
        (await resolveSpecPrUrl(ownerGh, projectRoot, `spec/${entry.slug}`, log));
      await announceGatedPr(entry, prUrl as string, gatedWritebackDeps);
      await announceGatedIssue(entry, entry.sourceRef, gatedWritebackDeps);
    }
  };

  const workSource =
    opts.workSource ??
    localWorkSource({
      projectRoot,
      baseBranch,
      log,
      isProcessed: (slug) => isProcessed(projectRoot, slug),
      hasWarned: (slug) => hasWarned(projectRoot, slug),
      markWarned: (slug) => markWarned(projectRoot, slug),
      // ADR Decisions 2b/2c: a shipped-record skip repairs the local ledger
      // cache so later polls take the fast path (record → marker backfill).
      repairProcessed: (slug, record) => repairProcessed(projectRoot, slug, record),
      // Pre-merge shipped dedup: a feature whose `/finish` already committed
      // `.docs/shipped/<slug>.md` onto its own branch has shipped and is only
      // waiting on the human merge. Read from the committed branch tree (local
      // ref first, then its remote-tracking ref) so a torn-down worktree cannot
      // hide the record. Any git failure resolves false — dedup never invents a
      // skip it cannot prove.
      shippedOnFeatureBranch: async (slug) => {
        const relPath = `.docs/shipped/${slug}.md`;
        const branch = leafBranchFor(slug);
        for (const ref of [branch, `origin/${branch}`]) {
          try {
            await execFile('git', ['cat-file', '-e', `${ref}:${relPath}`], { cwd: projectRoot });
            return true;
          } catch {
            /* ref or path absent — try the next ref */
          }
        }
        return false;
      },
      // The shipped record is written by a MID-sequence publication transition,
      // so it cannot prove the ship completed. These two probes let the dedup
      // tell "shipped and awaiting the human merge" from "shipped record
      // written, then FINISH halted": a retained worktree with no recorded
      // outcome is resumable, so an operator who clears the HALT gets the
      // feature re-dispatched. An absent worktree still skips — there is
      // nothing to resume, and re-dispatching it is the "path does not exist"
      // loop this dedup was added to prevent.
      featureWorktreePresent: async (slug) =>
        access(join(projectRoot, '.worktrees', slug))
          .then(() => true)
          .catch(() => false),
      finishOutcomeRecorded: async (slug) =>
        access(join(projectRoot, '.worktrees', slug, '.pipeline', 'finish-choice'))
          .then(() => true)
          .catch(() => false),
      fastForwardRoot: (root, sourceLog) =>
        coordinatedRootMutation(
          () => fastForwardRoot(root, sourceLog),
          (reason) => log(`[daemon] root refresh deferred: ${reason}`),
        ),
      discoverBacklog: async (root, processed, discoveryLog, discoveryOpts) => {
        const scanBaseBranch = discoveryOpts.baseBranch ?? baseBranch;
        const baseSha = await resolveDaemonBaseSha(root, scanBaseBranch);
        if (!baseSha) throw new Error('daemon backlog scan could not resolve pinned base SHA');
        return discoverBacklog(root, processed, discoveryLog, {
          ...discoveryOpts,
          // The entire scan, including marker bytes and decider attribution,
          // reads the immutable claim base rather than a moving branch name.
          baseBranch: baseSha,
          baseSha,
          featureApplicabilityEnabled: resolveFeatureApplicabilityConfig(config).enabled,
          featureApplicabilityCustomStepNames: featureApplicabilityCustomStepNames(config),
        });
      },
      resolveDaemonOwner: makeMachineOwnerResolver(ownerGh, projectRoot),
      readStamp: (slug, baseRef) => readSpecOwnerStamp(ownerGit, baseRef, slug),
      readMergeTime: (slug, baseRef) => readDaemonMergeTime(ownerGit, projectRoot, slug, baseRef),
      cutover: config?.owner_gate_cutover ?? null,
      // The shared reader factory creates a fresh blocker resolver per pass,
      // so its per-pass memo never leaks stale verdicts across polls.
      makeResolver,
      // Priority resolution (Task 13): post-gate ordering by issue priority bands.
      // The resolver is constructed once per daemon run with process-local caching
      // (no disk persistence). Passed to discover() for ordering and available to
      // the dashboard for fallback-mode display.
      priorityResolver,
      // Task 12: single call site for the owner-gate snapshot write — fires
      // on EVERY discover() pass this WorkSource drives. `writeGatedSnapshot`
      // is itself advisory (never throws, see gated-snapshot.ts), so a write
      // failure never blocks or aborts the discovery pass that produced it.
      onGatedDiscovered: async (gated) => {
        await writeGatedSnapshot(daemonDir, { gated });
        await announceGated(gated);
      },
    });
  const discoverTick = (o: { refresh: boolean }) => workSource.discover(o);

  const processedDir = join(projectRoot, '.daemon/processed');
  // The first discovery is the startup refresh that admits the first claim.
  // The deferred dashboard is observational: it receives that exact cached
  // result and therefore neither repeats discovery nor refreshes the root.
  const startupDashboard = createStartupDashboardBinding({
    projectRoot,
    worktreeBase,
    processedDir,
    showCompleted,
    log,
    discoverTick,
    discoveryPartitions: () => workSource.partitions?.(),
    prStateProbe: async (prUrl) => {
      const { state } = await tracker.viewPullRequest(prUrl, projectRoot);
      return state === 'OPEN' ? { prUrl, state: 'open' } : state === 'CLOSED' ? { prUrl, state: 'closed' } : undefined;
    },
    listOperatorParkedSlugs,
    reconcileParkedFeatures: ({ projectRoot: root, autoCleanup, reclaimMergedWorktrees: reclaim }) =>
      reconcileParkedFeatures({
        projectRoot: root,
        getIssueState: tracker.getIssueState.bind(tracker),
        autoCleanup,
        reclaimMergedWorktrees: reclaim,
        verbose: config?.daemon_verbose ?? false,
        worktreeLifecycle,
      }),
    isOperatorParked,
    getProvenanceType,
    writeDashboard: (persisted, consoleOutput) => {
      logSink?.write(formatDaemonLogLine(`[daemon] ${stripAnsi(`\n${persisted}`)}`));
      console.log(`${chalk.dim('[daemon]')} \n${consoleOutput}`);
    },
  });
  const { discoverAndCacheStartup } = startupDashboard;

  // ADR-013 re-kick sweep: hydrate the durable per-feature last-rekick SHA
  // guard before either the startup or live sweep can run. Clearing a marker
  // is the ONLY dispatch-adjacent side effect — re-dispatch flows through PR
  // #109's un-park path.
  const lastRekickSha = await readRekicked(projectRoot);
  // Content-aware dedup (ADR Decision 3): the sweep consults the SHARED
  // ledger-or-shipped-record resolver before re-kicking, so a shipped
  // duplicate stays parked instead of burning an abort/clear/re-park cycle
  // per base advance (#205). The resolver is rebuilt fresh per sweep (see the
  // rekickSweep binding below): a sweep fires precisely because main advanced,
  // which is exactly when a newly merged shipped record must become visible.
  // Warn-once markers are the durable `.daemon/warned/` fs markers shared with
  // discovery's skip logs.
  const rekickDeps: RekickSweepDeps = {
    listHaltedWorktrees: () => listHaltedWorktrees(worktreeBase),
    readHaltReason: (slug) => readHaltReason(worktreeBase, slug),
    hasRebaseInProgress: (slug) => hasRebaseInProgress(join(worktreeBase, slug)),
    abortRebase: (slug) => abortRebase(join(worktreeBase, slug)),
    clearOrphanedUnmergedIndex: (slug) => clearOrphanedUnmergedIndex(join(worktreeBase, slug)),
    clearMarker: (slug) => clearMarker(join(worktreeBase, slug)),
    // Real disposition read wired into the sweep: mechanical/legacy HALTs use
    // the canonical clear path; needs-human/unclassified HALTs are retained.
    readHaltClass: (slug) => readHaltClass(join(worktreeBase, slug)),
    lastRekickSha,
    markRekicked: (slug, sha) => markRekicked(projectRoot, slug, sha),
    log,
    hasWarned: (slug) => hasWarned(projectRoot, slug),
    markWarned: (slug) => markWarned(projectRoot, slug),
    // Task 6 (operator-park): the same real `park-marker.ts` primitive backing
    // the dispatch-eligibility `isParked` dep above, threaded into the re-kick
    // sweep so a human-placed halt survives sweeps across daemon restarts
    // (FR-2). Read errors are logged as anomalies rather than thrown — the
    // sweep already fails toward parked on error (see daemon-rekick.ts).
    isOperatorParked: (slug) =>
      isOperatorParked(projectRoot, slug, (err) => log(`anomaly checking if ${slug} is parked: ${err.message}`)),
    hasDurableChildState: (slug) => hasDurableChildState(join(worktreeBase, slug), slug),
    acquireFeatureDispatchLease: (slug) => acquireFeatureDispatchLease(projectRoot, slug, 'daemon re-kick'),
  };

  // Task 4: Create the real restart requester with injected lock + process
  // Task 9: Wire real deps (relink, triggerSelfRestart) at construction site
  // relink rebuilds the harness skill symlinks before self-host dispatches
  // triggerSelfRestart is injected from opts (respawn pane in session-hosted mode)
  const requestRestart = createRestartRequester(projectRoot, log, lock, process, {
    relink: () =>
      coordinatedRootMutation(
        () => relinkSkillsForSelfBuild({ log }),
        (reason) => log(`[daemon] root relink deferred: ${reason}`),
      ),
    triggerSelfRestart,
    recordShutdown: async () => {
      await recordDaemonShutdown?.();
    },
  });

  // Task 11: Create the suppression check wrapper that binds projectRoot
  const suppressionChecker = (currentIdentity: string | null) => isSuppressed(currentIdentity, projectRoot, log);

  const watch = opts.watch ?? true;
  const watchHaltCleared =
    watch !== false
      ? (slug: string, onCleared: () => void) =>
          makeWatchHaltClearedSeam(worktreeBase, { recordRemote: { events } })(slug, onCleared)
      : undefined;

  // Maintenance discovers repairs; the dispatcher owns their pool claims and
  // invokes these captured sanctioned call-sites at claim time.
  const repairQueue = new RepairQueue();
  let recordEngineSourceRefresh: (() => void) | undefined;
  const dispatchDaemon = opts.runDaemon ?? runDaemon;
  const retryableHaltDeps = opts.buildRetryableHaltDeps ?? buildRetryableHaltDeps;
  // A crashed generation-conditional clear can leave its HALT under a
  // discoverable claim name.  The scheduler's first claim intentionally
  // precedes ordinary maintenance, so reconcile that blocker here rather
  // than letting the initial dispatch decision miss it.  The verified-rebase
  // maintenance pass repeats this inventory before it admits a recovery.
  await listHaltedWorktrees(worktreeBase);
  const result = await dispatchDaemon(
    {
      claims: workClaims,
      repairPriority: (slug) => priorityResolver.bandForSlug?.(slug),
      repairs: {
        queue: repairQueue,
        run: createClaimTimeRepairRunner({
          projectRoot,
          tracker,
          log,
          isWorkClaimActive,
          requeue: (request) => {
            repairQueue.enqueue(request);
          },
          applyOutcome: (completion, previous) =>
            applyPooledRepairOutcome({
              projectRoot,
              previous,
              ...completion,
              log,
            }),
        }),
      },
      emitMaintenancePhase: (event) => events.emit(event),
      discoverBacklog: discoverAndCacheStartup,
      isHalted: (slug) => isHalted(worktreeBase, slug),
      sweepProviderScratch: async () => {
        const { buildAuthTokenPath } = resolveSelfHostConfig(config);
        const token = await readDaemonBuildToken(buildAuthTokenPath);
        await sweepFeatureWorktreeScratch({
          worktreeBase,
          events,
          log,
          ...(token.state === 'ok' ? { daemonBuildToken: token.token } : {}),
          startFeatureEventScope: (worktreePath, featureSlug) =>
            startFeatureEventPersistence(worktreePath, events, featureSlug),
        });
      },
      // Task 14: wire the filesystem watcher for HALT marker removal.
      // When watch is false, the watcher is undefined and the daemon falls
      // back to polling alone. Otherwise, the daemon uses event-driven re-kick
      // when a halted feature's HALT marker is cleared.
      watchHaltCleared,
      // Task 7 (operator-park): consulted alongside `isHalted` — a
      // `.daemon/parked/<slug>` marker is durable across restarts and is
      // never lifted by clearing the HALT marker (halt-clear resume, PR-#109).
      isParked: (slug) => isOperatorParked(projectRoot, slug),
      // T14 (daemon-halts-a-build-that-is-making-forward-progre): wire the
      // real progress-gated cross-dispatch re-kick (T8/T9/T10) into runDaemon
      // — previously constructed and fully unit-tested only at the
      // daemon.ts/pickEligible level, never reachable from this entrypoint.
      ...buildProgressReKickDeps(config, worktreeBase, log),
      ...retryableHaltDeps(worktreeBase, { events }),
      readHaltClass: (slug) => readHaltClass(join(worktreeBase, slug)),
      // FR-1 (Task 11): gate dispatch on the durable `.daemon/PAUSED` marker,
      // re-polled every loop iteration by runDaemon so a pause lifted mid-run
      // resumes dispatch at the next boundary (no restart required).
      isPaused: () => isPaused(projectRoot),
      // Task 13 (FR-6): gate new picks while the daemon's own build
      // credential is missing/stale/unreadable. Resolved fresh each poll
      // (mode + token path rarely change, but re-reading keeps this in sync
      // with a config reload without requiring a daemon restart). API-key
      // mode never consults the token file — the gate is inert there (FR-2).
      isBuildAuthMissing: async () => {
        const { buildAuthMode, buildAuthTokenPath } = resolveSelfHostConfig(config);
        if (buildAuthMode !== 'daemon-token') return false;
        const tokenState = await readDaemonBuildToken(buildAuthTokenPath);
        return tokenState.state !== 'ok';
      },
      getGhVersionFloorDiagnostic: async () => {
        const verdict = await (opts.probeGhVersion ?? probeGhVersion)();
        if (verdict.kind === 'ok') return null;
        const found =
          'version' in verdict
            ? `${verdict.version.major}.${verdict.version.minor}.${verdict.version.patch}`
            : verdict.kind;
        return `gh ${found} cannot satisfy the required ${GH_VERSION_FLOOR.major}.${GH_VERSION_FLOOR.minor}.${GH_VERSION_FLOOR.patch}; upgrade gh before dispatch resumes.`;
      },
      // Task 14 (FR-6): supply the shared remediation message (Task 7) so the
      // daemon's transition-edge waiting-condition log carries the mint
      // command, resolved token path, and pitfalls instead of a bare status
      // line.
      getBuildAuthRemediationMessage: () => {
        const { buildAuthTokenPath } = resolveSelfHostConfig(config);
        return buildAuthRemediationMessage(buildAuthTokenPath);
      },
      rateLimitEpisode,
      // Task 20: record episode causality when the daemon parks a halted/error
      // outcome, and recover exactly those parks when the episode ends. The
      // sweep clears each stamped worktree's HALT non-destructively via the
      // existing rekick primitive (reason → HALT.cleared + REKICK sentinel),
      // which also fires the watchHaltCleared wake for immediate re-dispatch.
      // NOTE: this binding must stay wired — removing it silently no-ops
      // episode-caused HALT recovery (daemon.ts guards with ?.()).
      onHaltWritten: async (slug, episodeCaused) => episodeHaltTracker.onHaltWritten(slug, episodeCaused),
      sweepEpisodeHalts: async (isParkedDep) => {
        await recoverEpisodeHalts({
          stampedHalts: () => episodeHaltTracker.getEpisodeHalts((slug) => isHalted(worktreeBase, slug)),
          isOperatorParked: isParkedDep,
          // Sealed Story 3: share the base-advance sweep's retention predicate
          // so an episode that coincided with a human halt cannot clear it.
          readHaltClass: (slug) => readRawHaltClass(join(worktreeBase, slug)),
          clearMarker: (slug) => clearMarker(join(worktreeBase, slug)),
          log,
        });
      },
      // Keep daemon-level observations on the existing root event spine.  The
      // loop owns scheduling state; this adapter is deliberately only the
      // synchronous projection from that state to its typed occurrence.
      onTick: (snapshot) => {
        void events.emit({ type: 'daemon_backlog_snapshot', ...snapshot });
      },
      getDiscoverySnapshot: async (parkedSlugs) => workSource.snapshot?.(parkedSlugs),
      // The child executor has a separately running conductor to yield.
      requestYield: (slug: string) => childExecutor.requestYield(slug),
      onExecutorStarted: () => {
        activeExecutorCount += 1;
      },
      onExecutorSettled: () => {
        activeExecutorCount -= 1;
        teardown.executorSettled();
      },
      onFeatureTerminalEffects: async (outcome) => {
        const effects = outcome.terminalEffects;
        if (!effects) return;
        const featureLog = featureLogFor(outcome.slug);
        if (effects.engineerSignal) {
          // Phase 9.1, relocated across the dispatcher-executor seam
          // (adr-2026-08-27 decision 1): the cross-project engineer store lives
          // outside the feature worktree, so the dispatcher performs the write,
          // from the events.jsonl content the executor captured before
          // teardown. Best-effort inside emitEngineerSignal — never throws.
          await emitEngineerSignal({
            engineerDir: resolveEngineerDir(),
            eventsContent: effects.engineerSignal.eventsContent,
            outcome: effects.engineerSignal.outcome,
            project: basename(projectRoot),
            feature: outcome.slug,
            runId: `${Date.now()}-${randomUUID().slice(0, 8)}`,
            log: featureLog,
          });
        }
        if (effects.autoPark) {
          try {
            await writeAutoPark(projectRoot, outcome.slug, effects.autoPark.reason);
          } catch (err) {
            featureLog(
              `[daemon-runner] auto-park write failed for ${outcome.slug}: ${err instanceof Error ? err.message : String(err)}`,
            );
            await amendDeferredAutoParkHaltAtWorktree(join(worktreeBase, outcome.slug), outcome.slug, err).catch(
              (amendmentError) => {
                featureLog(
                  `[daemon-runner] auto-park HALT amendment failed for ${outcome.slug}: ${amendmentError instanceof Error ? amendmentError.message : String(amendmentError)}`,
                );
              },
            );
          }
        }
        if (effects.cleanupHaltPresentation && maintenanceDeps.projectRoot && maintenanceDeps.runGh) {
          try {
            const result = await (maintenanceDeps.cleanupHaltPresentation ?? cleanupHaltPresentation)(
              maintenanceDeps.runGh,
              maintenanceDeps.projectRoot,
              effects.cleanupHaltPresentation.prUrl,
              featureLog,
            );
            featureLog(`[daemon-runner] cleanup result: ${result}`);
          } catch (err) {
            featureLog(`[daemon-runner] clear-on-success error: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (effects.enrollWatch && maintenanceDeps.projectRoot) {
          try {
            await (maintenanceDeps.enrollWatch ?? enrollWatch)(maintenanceDeps.projectRoot, {
              prUrl: effects.enrollWatch.prUrl,
              slug: outcome.slug,
              repoCwd: maintenanceDeps.projectRoot,
            });
          } catch (err) {
            featureLog(`[daemon-runner] enrollWatch error: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (effects.markProcessed) await maintenanceDeps.markProcessed(outcome.slug, effects.markProcessed.prUrl);
      },
      featureExecution: { createWorkOrder, executor },
      featureLog: featureLogFor,
      log: daemonCoreLog,
      staleEngineChecker,
      requestRestart,
      protocolMismatchPending: () => protocolMismatchPending,
      // Rebuild the engine from source before each dispatch (self-host only) so
      // the stale-engine checker sees merge-driven drift the untracked `dist`
      // (#309) hides. projectRoot is the harness root under self-host, so
      // src/conductor is its build package.
      rebuildEngine: isSelfHost
        ? () =>
            coordinatedRootMutation(
              () => rebuildEngineFromSource(join(projectRoot, 'src', 'conductor')),
              (reason) => log(`[daemon] engine rebuild deferred: ${reason}`),
            )
        : undefined,
      // Fast-forward the harness checkout to origin before each dispatch
      // (self-host only, NP4) so rebuildEngine above builds from
      // merge-driven drift instead of a stale local branch (TI-1 HP1).
      // Throttled (TI-2) via engine_refresh_min_interval_seconds so an idle
      // daemon does not fetch on every poll. Degraded outcomes (dirty,
      // diverged, fetch-failed) with a determinable originHead are routed
      // into the deduped staleness warner (TI-4 HP1/HP2); other causes
      // (no-origin, unknown-default, not-default-branch) and clean outcomes
      // (current, advanced) never warn.
      refreshEngineSource: isSelfHost
        ? (() => {
            const minIntervalMs = (config?.engine_refresh_min_interval_seconds ?? 300) * 1000;
            const throttle = createRefreshThrottle(minIntervalMs, Date.now);
            recordEngineSourceRefresh = () => throttle.markRan();
            const warner = createStalenessWarner(log);
            return async (refreshOpts?: { force?: boolean }) => {
              // This outcome gates the entire maintenance sequence in
              // runDaemon. Returning undefined looked like a successful
              // refresh and rebuilt on every idle poll inside the interval.
              if (!refreshOpts?.force && !throttle.shouldRun()) return { status: 'skipped' as const };
              throttle.markRan();
              const outcome = await coordinatedRootMutation(
                () => fastForwardRoot(projectRoot, log),
                (reason) => log(`[daemon] root refresh deferred: ${reason}`),
              );
              if (
                outcome.status === 'skipped' &&
                (outcome.cause === 'dirty' || outcome.cause === 'diverged' || outcome.cause === 'fetch-failed') &&
                outcome.originHead
              ) {
                warner.warn(outcome.cause, outcome.originHead, baseBranch);
              }
              return outcome;
            };
          })()
        : undefined,
      recordEngineSourceRefresh: () => recordEngineSourceRefresh?.(),
      // Task 9 (TI-4 HP3/NP3/NP4): advisory-only staleness probe, wired
      // UNCONDITIONALLY — it only ever fires at the quiescent boundary where
      // the armed self-heal gate (staleGatesArmed) declines, i.e. self-host
      // is off, or the auto-restart flag is off. NEVER rebuilds, NEVER
      // restarts. Shares the same throttle mechanism as refreshEngineSource
      // above (TI-2) so a daemon running without self-heal still doesn't
      // fetch origin on every idle poll. Uses the boot-read `engineSourceSha`
      // (Task 8) so the ancestry check reflects exactly what this daemon
      // booted with, not a re-read mid-run.
      probeEngineStaleness: (() => {
        const minIntervalMs = (config?.engine_refresh_min_interval_seconds ?? 300) * 1000;
        const throttle = createRefreshThrottle(minIntervalMs, Date.now);
        const warner = createStalenessWarner(log);
        const git = makeGitRunner(projectRoot);
        return async () => {
          if (!throttle.shouldRun()) return;
          throttle.markRan();
          const result = await probeStampedShaBehindOrigin(git, engineSourceSha);
          if (result.outcome === 'behind' && result.originHead && result.defaultBranch) {
            warner.warn('self-heal-disabled', result.originHead, result.defaultBranch);
          }
        };
      })(),
      isSuppressed: suppressionChecker,
      // ── Halt-reconciliation (ADR-013) real-I/O hooks ──────────────────────
      renderStartupDashboard: startupDashboard.renderStartupDashboard,
      // FR-4: resolve the base-branch tip SHA from the SAME local default branch
      // the backlog reads. A scheduler-approved refresh fast-forwards it first
      // so the SHA reflects origin's latest (driving ADR-013 re-kick on advance).
      resolveBaseSha: async ({ refresh }) => {
        if (refresh)
          await coordinatedRootMutation(
            () => fastForwardRoot(projectRoot, log, undefined, discoveryLogger),
            (reason) => log(`[daemon] root refresh deferred: ${reason}`),
          );
        return readBaseSha(makeGitRunner(projectRoot), baseBranch);
      },
      readPersistedBaseSha: () => readPersistedBaseSha(projectRoot),
      writePersistedBaseSha: (sha) => writePersistedBaseSha(projectRoot, sha, log),
      consumeResumeAuthorizations: async () => {
        await consumeResumeAuthorizations({
          listHaltedWorktrees: () => listHaltedWorktrees(worktreeBase),
          worktreePath: (slug) => join(worktreeBase, slug),
          isOperatorParked: (slug) => isOperatorParked(projectRoot, slug),
          // Same content-aware dedup the base-advance sweep uses: a shipped
          // feature has nothing to resume, so its authorization is left alone.
          isProcessed: makeIsProcessed(processedDir, gitTreeSource(projectRoot, baseBranch)),
          readLiveHaltClass: (slug) => readRawHaltClass(join(worktreeBase, slug)),
          readLiveHaltGeneration: (slug) => readKickbackHaltGeneration(join(worktreeBase, slug)),
          // adr-2026-08-29 D6: the canonical marker/presentation lifecycle plus
          // committed-record resolution, as ONE operation reporting `partial`.
          clearHalt: (slug) =>
            clearHaltForResume({
              worktreePath: join(worktreeBase, slug),
              slug,
              clearMarker,
              resolvePrUrl: async (feature) => {
                const state = await readState(join(worktreeBase, feature));
                return state.ok ? state.value.pr_url : undefined;
              },
              cleanupPresentation: (prUrl) =>
                cleanupHaltPresentation(ownerGh, projectRoot, prUrl, log, undefined, { preserveDraft: true }),
              resolveCommittedRecord: async (worktreePath, feature) => {
                return supersedeHaltRecord(worktreePath, feature, 'kickback-budget');
              },
              log,
            }),
          // A halted feature has no active per-feature runner. Project this
          // exact global occurrence through the feature's declared audit sink
          // before forwarding it to the daemon-global bus.
          emit: async (slug, event) => {
            const featureEvents = new ConductorEventEmitter();
            new AuditTrailWriter(join(worktreeBase, slug)).subscribe(featureEvents);
            await featureEvents.emit(event);
            await events.emit(event);
          },
          log,
        });
      },
      reconcileVerifiedRebaseRecoveries: async () => {
        await admitVerifiedRebaseRecoveries({
          listHaltedWorktrees: () => listHaltedWorktrees(worktreeBase),
          worktreePath: (slug) => join(worktreeBase, slug),
          readAttempt: (slug) => readRebaseRecoveryAttempt(join(worktreeBase, slug), { readFile }),
          verify: async (slug, _attempt, child) => {
            const result = await evaluateRebaseRecoveryHalt({
              worktreePath: join(worktreeBase, slug),
              feature: slug,
              ...(child === undefined ? {} : { child }),
              git: makeGitRunner(join(worktreeBase, slug)),
            });
            return result;
          },
          readHead: async (slug) => {
            const result = await makeGitRunner(join(worktreeBase, slug))(['rev-parse', 'HEAD']);
            return result.exitCode === 0 ? result.stdout.trim() : '';
          },
          // Resolve the live execution owner independently of the persisted
          // replay record. A routed/revalidating child owns its own gate state.
          readExecutionChild: async (slug) => {
            const cursor = await resolveActiveChild(join(worktreeBase, slug), slug);
            const execution = resolveExecutionChild(cursor, slug);
            return 'target' in execution ? execution.target.child : undefined;
          },
          isOperatorParked: (slug) => isOperatorParked(projectRoot, slug),
          readHaltClass: (slug) => readRawHaltClass(join(worktreeBase, slug)),
          readHaltGeneration: (slug) => readRebaseRecoveryHaltGeneration(join(worktreeBase, slug)),
          acquireFeatureDispatchLease: (slug) =>
            acquireFeatureDispatchLease(projectRoot, slug, 'verified rebase recovery'),
          recheckScheduler: async (slug) => !(await isOperatorParked(projectRoot, slug)),
          admit: async (slug, proof) => {
            const worktreePath = join(worktreeBase, slug);
            await reconcileInterruptedRebaseRecoveryHaltClaims(worktreePath);
            const git = makeGitRunner(worktreePath);
            const cursor = await resolveActiveChild(worktreePath, slug);
            const execution = resolveExecutionChild(cursor, slug);
            const child = 'target' in execution ? execution.target.child : undefined;
            const result = await evaluateRebaseRecoveryHalt({
              worktreePath,
              feature: slug,
              ...(child === undefined ? {} : { child }),
              git,
            });
            if (
              result.kind !== 'verified' ||
              result.proof.attemptGeneration !== proof.attemptGeneration ||
              result.proof.completedHead !== proof.completedHead
            )
              throw new Error('verified replay proof changed before admission');
            // Region gates belong to the routed child state.  Reading and
            // transitioning the flat state here would leave the child verdicts
            // and state split across two execution identities.
            const statePath = pipelinePathFor(worktreePath, 'conduct-state.json', child);
            const state = await readState(statePath);
            if (!state.ok) throw new Error('cannot read conduct state for verified rebase recovery');
            const stateStore = createFilesystemConductStateStore(statePath);
            const operationId = `verified-rebase-${proof.completedHead}`;
            // Transition recording is a durable two-phase operation.  A retry
            // must continue the matching record rather than let verdict
            // application overwrite it with a fresh provisional descriptor.
            const recorded = (await readVerdict(worktreePath, 'rebase'))?.rebaseOperation;
            // `applyRebaseVerdicts` first publishes a preparing-* descriptor.
            // That descriptor deliberately has no caller-supplied operation
            // id yet, but it describes this same completed replay.  Resume it
            // rather than overwriting it with a second provisional record and
            // re-evaluating the replay on every daemon restart.
            const recordedMatchesReplay =
              recorded?.replay.completedHead === proof.completedHead &&
              recorded.replay.preRebaseHead === result.replay.preRebaseHead &&
              recorded.replay.mergeBase === result.replay.mergeBase &&
              recorded.replay.target === result.replay.target;
            const transition =
              recordedMatchesReplay && recorded?.status === 'applying'
                ? await completeInterruptedRebaseOperation({
                    projectRoot: worktreePath,
                    stateFilePath: statePath,
                    stateStore,
                    operation: recorded,
                    downstreamSteps: rebaseRecoveryInvalidationSteps(state.value),
                    preVerify: makeRekickBuildPreVerify(worktreePath, slug),
                    ...(child === undefined ? {} : { child }),
                  })
                : recordedMatchesReplay && recorded?.status === 'applied'
                  ? { stateResult: 'already-applied' as const }
                  : await (async () => {
                      const verdict = await applyRebaseVerdicts(
                        worktreePath,
                        await deriveRecoveredRebaseOutcome(git, worktreePath, result.replay),
                        state.value.manual_test === 'done',
                        makeRekickBuildPreVerify(worktreePath, slug),
                        git,
                        undefined,
                        child,
                        undefined,
                        undefined,
                        operationId,
                      );
                      if (!verdict.replay) throw new Error('verified replay produced no transition identity');
                      return applyRebaseTransition({
                        projectRoot: worktreePath,
                        stateFilePath: statePath,
                        stateStore,
                        replay: verdict.replay,
                        invalidated: verdict.kickedBack,
                        preserved: verdict.preservedGates ?? [],
                        preservedCandidates: verdict.preservedCandidates ?? [],
                        reverified: verdict.reverified,
                        operationId,
                        ...(child === undefined ? {} : { child }),
                      });
                    })();
            if (transition.stateResult === 'refused') throw new Error('verified rebase transition was refused');
            // The transition can perform filesystem work.  Do not let an
            // operator park or replacement recovery halt that arrived during
            // it get erased by the originally verified proof.
            const markerLock = await acquireMarkerMutationLock(projectRoot, slug);
            if (!markerLock) {
              log(`verified-rebase ${slug}: retained — marker mutation boundary unavailable`);
              return;
            }
            try {
              const liveCursor = await resolveActiveChild(worktreePath, slug);
              const liveExecution = resolveExecutionChild(liveCursor, slug);
              const liveChild = 'target' in liveExecution ? liveExecution.target.child : undefined;
              const liveHeadResult = await git(['rev-parse', 'HEAD']);
              const liveProof = await evaluateRebaseRecoveryHalt({
                worktreePath,
                feature: slug,
                ...(liveChild === undefined ? {} : { child: liveChild }),
                git,
              });
              const stillVerified =
                !(await isOperatorParked(projectRoot, slug)) &&
                (await readRawHaltClass(worktreePath)).trim() === 'rebase-recovery' &&
                (await readRebaseRecoveryHaltGeneration(worktreePath)).trim() === proof.attemptGeneration &&
                liveChild === child &&
                liveHeadResult.exitCode === 0 &&
                liveHeadResult.stdout.trim() === proof.completedHead &&
                liveProof.kind === 'verified' &&
                liveProof.proof.attemptGeneration === proof.attemptGeneration &&
                liveProof.proof.completedHead === proof.completedHead;
              if (!stillVerified) {
                log(`verified-rebase ${slug}: retained — recovery ownership changed before clear`);
                return;
              }
              // Persist the occurrence before removing the recovery signal. The
              // conditional clear below claims only this exact generation, so a
              // writer that timed out waiting for this lock can still publish a
              // replacement HALT that survives with its class.
              // The feature persister deduplicates the stable id if a process
              // dies after delivery but before the conditional clear.
              await publishVerifiedRebaseHaltCleared({
                worktreePath,
                featureSlug: slug,
                globalEvents: events,
                completedHead: proof.completedHead,
              });
              if (!(await clearRebaseRecoveryHaltIfGeneration(worktreePath, proof.attemptGeneration))) {
                log(`verified-rebase ${slug}: retained — recovery marker changed before clear`);
                return;
              }
            } finally {
              await markerLock.release();
            }
          },
          log,
        });
      },
      rekickSweep: async (sha, context) => {
        // Reconcile stranded park markers at the TOP of the sweep so the same
        // sweep that moves them also skips them (#486).
        await reconcileStrandedParkMarkers(projectRoot, log);
        // Fresh resolver per sweep: makeIsProcessed caches the shipped-record
        // listing per instance, and this sweep runs because the base branch
        // just advanced — a run-long cache would miss records merged mid-run.
        await rekickSweep(
          {
            ...rekickDeps,
            isProcessed: makeIsProcessed(processedDir, gitTreeSource(projectRoot, baseBranch)),
            isFeatureInFlight: context.isFeatureInFlight,
          },
          sha,
        );
      },
      // ai-conductor#274: wire the startup + per-idle-poll-tick halt-PR
      // reconciliation sweep. NOTE: this binding must stay wired — removing it
      // silently no-ops the "ultimate safety net" for halt-PR presentation
      // (daemon.ts guards with ?.()), same failure mode as sweepMergeableLabels below.
      reconcileHaltPrs: async () => {
        await reconcileHaltPrs({
          projectRoot,
          log,
          runGh: ownerGh,
          runGit: haltPrGit,
          operations: haltPrOperations,
          cache: haltPrSweepCache,
          isFeatureInFlight: isWorkClaimActive,
        });
      },
      // adr-2026-07-27 Decisions 4 + 6: the sweep only converges if BOTH
      // hand-off seams are supplied here. `requestRecordRepair` is the ST-916
      // record-only repair-PR adapter (a merged park with no shipped record
      // otherwise defers forever); `disposeHaltWatcher` is the daemon's own
      // per-slug watcher disposer (cleanup otherwise leaves a watcher on a
      // deleted worktree). Removing either silently reverts this sweep to a
      // no-op fallback path — the same failure mode as the bindings above.
      reconcileParkedFeatures: async ({ disposeHaltWatcher, isFeatureInFlight }) => {
        return reconcileParkedFeatures({
          projectRoot,
          log: (message) => log(message, true),
          cache: parkedSweepCache,
          memo: parkedReconciliationMemo,
          autoCleanup: reconcileParkedAutoCleanup,
          reclaimMergedWorktrees,
          isFeatureInFlight,
          inFlightSlugs: () => featureSlugs(workClaims),
          onEvent: (event) => {
            void events.emit(event);
          },
          getIssueState: tracker.getIssueState.bind(tracker),
          requestRecordRepair: makeRecordRepairRequester({ cwd: projectRoot, log, events }),
          disposeHaltWatcher,
          teardownTimeoutSeconds: resolveTeardownTimeoutSeconds(config),
          verbose: config?.daemon_verbose ?? false,
          worktreeLifecycle,
        });
      },
      // FR-14: wire the startup + per-idle-poll-tick mergeable label sweep.
      // NOTE: this binding must stay wired — removing it silently no-ops all
      // startup and idle-poll sweeps in production (daemon.ts guards with ?.()).
      sweepMergeableLabels: async ({ isFeatureInFlight }) => {
        await sweepMergeableLabels(
          createDaemonSweepBinding(
            {
              projectRoot,
              log,
              tracker,
              teardownWorktree: maintenanceDeps.teardownWorktree,
              canRemoveWorktree,
              repairs: {
                queue: repairQueue,
              },
              isRepairRunning: (prUrl) => workClaims.list().includes(encodeClaimKey({ kind: 'repair', prUrl })),
              isFeatureInFlight,
              // Task 17: dispatch autoresolve for the first eligible CONFLICTING
              // PR after the label pass, gated on `mergeable_autoresolve.enabled`
              // so a disabled/absent config leaves the sweep unchanged (AC4).
              autoresolve: {
                enabled: config?.mergeable_autoresolve?.enabled ?? false,
                isEligible: makeAutoresolveEligibility(config, isWorkClaimActive, log),
                dispatch: async (entry) => {
                  log(`[mergeable-sweep] autoresolve dispatch: ${entry.prUrl} (attempt ${entry.resolveAttempts})`);

                  try {
                    // Fetch the branch name from the PR
                    const prViewStdout = await runTrackerUrlRead(
                      makeProductionGh(),
                      entry.repoCwd,
                      'pull-request',
                      entry.prUrl,
                      ['pr', 'view', entry.prUrl, '--json', 'headRefName', '--jq', '.headRefName'],
                    );

                    const branch = (prViewStdout || '').toString().trim();
                    if (!branch) {
                      log(`[autoresolve] empty branch name for ${entry.prUrl}`);
                      return { kind: 'escalated' };
                    }

                    // Create a gh runner (wrapper around gh commands)
                    const productionGh = makeProductionGh();
                    const ghRunner = async (args: string[], opts: { credential?: 'operator' | 'write' } = {}) =>
                      productionGh(args, { cwd: entry.repoCwd, ...opts });

                    // Create a suite runner (executes the suite command in the worktree)
                    const runSuite = async (projectRoot: string) => {
                      const cmd = config?.mergeable_autoresolve?.suiteCommand;
                      if (!cmd) {
                        return { exitCode: 0, durationMs: 0, configured: false };
                      }

                      const startMs = Date.now();
                      try {
                        await execFile('sh', ['-c', cmd], {
                          cwd: projectRoot,
                          encoding: 'utf-8',
                          // A full suite prints well over the 1 MiB default; an
                          // overflow must not masquerade as a test failure.
                          maxBuffer: 64 * 1024 * 1024,
                        });
                        return {
                          exitCode: 0,
                          durationMs: Date.now() - startMs,
                          configured: true,
                        };
                      } catch (err: any) {
                        // execFile reports a non-zero exit as a numeric `code`, a
                        // kill as `signal`, and spawn failures as string codes.
                        const exitCode = typeof err.code === 'number' ? err.code : err.signal ? 128 : 1;
                        const cause =
                          typeof err.code === 'number'
                            ? ''
                            : `runner: ${err.signal ? `killed by ${err.signal}` : String(err.code ?? err.message ?? 'unknown error')}\n`;
                        return {
                          exitCode,
                          durationMs: Date.now() - startMs,
                          configured: true,
                          summary: summarizeSuiteFailure(
                            `${cause}${String(err.stdout ?? '')}`,
                            String(err.stderr ?? ''),
                          ),
                        };
                      }
                    };

                    // Resolution events belong to the feature being refreshed, not
                    // the daemon's aggregate ledger. The forwarding emitter keeps
                    // daemon observers live while persisting the canonical copy in
                    // this feature worktree.
                    return await withFeatureEventPersistence({
                      worktreePath: join(projectRoot, '.worktrees', entry.slug),
                      globalEvents: events,
                      featureSlug: entry.slug,
                      run: async (featureEvents) => {
                        subscribeRecoverySessionOccurrences(
                          featureEvents,
                          createFeatureDaemonLogger(
                            entry.slug,
                            (message) => log(message, true),
                            formatDaemonFeatureTag(entry.slug),
                          ),
                        );
                        // Create a real Tier-2 resolver that dispatches to the /rebase skill
                        // FR-7: wire stepRunner and events for rebase resolution dispatch
                        let attempt = 0;
                        const attemptCap = resolveRebaseResolutionAttempts(config);
                        const resolver: RebaseResolver = async (ctx) => {
                          attempt += 1;
                          try {
                            await featureEvents.emit({
                              type: 'rebase_resolution_attempt',
                              index: attempt,
                              cap: attemptCap,
                            });
                          } catch {
                            /* best-effort: event emission must not block resolution */
                          }
                          try {
                            return await withSessionEventTail({
                              // Rebase constructs a transient repair worktree. Tail
                              // its producer root, while featureScope retains the
                              // canonical ledger and feature-scoped renderer.
                              projectRoot: ctx.projectRoot,
                              events: featureEvents,
                              featureSlug: entry.slug,
                              run: async () => {
                                const sessionId = uuidv4();
                                const dispatchId = createSessionEventIdentity();
                                const providerExecution = await createSlugScopedProviderExecution(
                                  entry.slug,
                                  ctx.projectRoot,
                                  dispatchId,
                                );
                                const selectedRuntime = providerExecution.runtimes.get(
                                  providerExecution.configuredProviders[0],
                                );
                                const stepRunner = new DefaultStepRunner(
                                  selectedRuntime.provider,
                                  sessionId,
                                  ctx.projectRoot,
                                  {
                                    featureDesc: `rebase-resolution-${entry.slug}`,
                                    config,
                                    modelPolicy: selectedRuntime.policy,
                                    mode: 'auto',
                                    providerExecution,
                                    log: createFeatureDaemonLogger(
                                      entry.slug,
                                      (message) => log(message, true),
                                      formatDaemonFeatureTag(entry.slug),
                                    ),
                                    skillNameRoot: skillNameRootFor({
                                      isSelfHost,
                                      worktreePath: ctx.projectRoot,
                                      harnessRoot: await resolveHarnessRoot(),
                                    }),
                                  },
                                );
                                return stepRunner.resolveRebaseConflict(ctx);
                              },
                            });
                          } catch (err) {
                            return {
                              resolved: false,
                              reason: err instanceof Error ? err.message : String(err),
                            };
                          }
                        };

                        // Run the full resolution pipeline
                        const outcome = await resolveConflictingPr(
                          entry,
                          branch,
                          {
                            enabled: config?.mergeable_autoresolve?.enabled ?? false,
                            suiteCommand: config?.mergeable_autoresolve?.suiteCommand ?? '',
                            cooldownMinutes: config?.mergeable_autoresolve?.cooldownMinutes ?? 60,
                            attemptCap,
                          },
                          {
                            runGh: ghRunner,
                            runSuite,
                            resolver,
                            log,
                            isFeatureInFlight: isWorkClaimActive,
                            worktreeLifecycle,
                            events: featureEvents,
                          },
                        );

                        log(`[autoresolve] outcome for ${entry.prUrl}: ${outcome.kind}`);
                        return { kind: outcome.kind };
                      },
                    });
                  } catch (err: any) {
                    log(`[autoresolve] error resolving ${entry.prUrl}: ${err?.message || err}`);
                    return { kind: 'escalated' };
                  }
                },
              },
              // Task 23: dispatch ci-fix for the first eligible failed-CI PR after
              // the label pass, gated on `ci_watch.enabled` (default true — fail-safe
              // per CiWatchConfig) so a disabled config leaves the sweep unchanged
              // (AC3), and mirrors the `autoresolve` binding above (AC4).
              ciFix: {
                enabled: config?.ci_watch?.enabled ?? true,
                isEligible: (entry, state) => isEligibleForCiFix(entry, state, config, new Date(), log),
                diagnostic: async (entry, state) => {
                  const reason = classifyCiContextFailure(state);
                  await events.emit({
                    type: 'ci_repair_diagnostic',
                    prUrl: entry.prUrl,
                    slug: entry.slug,
                    stage: 'context',
                    reason,
                    disposition: 'deferred',
                  });
                },
                dispatch: async (entry, state) => {
                  if (!ciFixEnabled) return { kind: 'not-started' };
                  return await withFeatureEventPersistence({
                    worktreePath: join(projectRoot, '.worktrees', entry.slug),
                    globalEvents: events,
                    featureSlug: entry.slug,
                    run: async (featureEvents) => {
                      subscribeRecoverySessionOccurrences(
                        featureEvents,
                        createFeatureDaemonLogger(
                          entry.slug,
                          (message) => log(message, true),
                          formatDaemonFeatureTag(entry.slug),
                        ),
                      );
                      const dispatchCiFix = createDaemonCiFixDispatch({
                        tracker: createGithubTrackerClient(makeProductionGh()),
                        // Feature-scoped transport: pin gh to the entry's repo so the remote
                        // mutation guard resolves against the feature's repository.
                        gh: (args, opts) => makeProductionGh()(args, { ...opts, cwd: entry.repoCwd }),
                        liveness: { isFeatureInFlight: isWorkClaimActive, worktreeLifecycle, log },
                        events,
                        log,
                        diagnostic: async ({ stage, reason, provider }) => {
                          void events.emit({
                            type: 'ci_repair_diagnostic',
                            prUrl: entry.prUrl,
                            slug: entry.slug,
                            stage,
                            reason,
                            disposition: ciRepairPreDispatchDisposition(stage),
                            provider,
                          });
                        },
                        createDispatcher: () => ({
                          // Route the ci-fix dispatch through resolveCiFailure (T4):
                          // adapt a real DefaultStepRunner into productionCiFixRunner's
                          // dispatcher seam instead of wiring the bare exec-based
                          // runner directly — mirrors the resolveRebaseConflict /
                          // DefaultStepRunner pattern used for rebase resolution above.
                          resolveCiFailure: async (ctx: {
                            worktreePath: string;
                            hint: string;
                            entry: typeof entry;
                          }) => {
                            return withSessionEventTail({
                              // CI repair owns a transient checkout just like rebase;
                              // delivery still belongs to the retained feature scope.
                              projectRoot: ctx.worktreePath,
                              events: featureEvents,
                              featureSlug: ctx.entry.slug,
                              run: async () => {
                                const sessionId = uuidv4();
                                const dispatchId = createSessionEventIdentity();
                                const providerExecution = await createSlugScopedProviderExecution(
                                  ctx.entry.slug,
                                  ctx.worktreePath,
                                  dispatchId,
                                );
                                const selectedRuntime = providerExecution.runtimes.get(
                                  providerExecution.configuredProviders[0],
                                );
                                const stepRunner = new DefaultStepRunner(
                                  selectedRuntime.provider,
                                  sessionId,
                                  ctx.worktreePath,
                                  {
                                    featureDesc: `ci-fix-resolution-${ctx.entry.slug}`,
                                    config,
                                    modelPolicy: selectedRuntime.policy,
                                    mode: 'auto',
                                    providerExecution,
                                    log: createFeatureDaemonLogger(
                                      ctx.entry.slug,
                                      (message) => log(message, true),
                                      formatDaemonFeatureTag(ctx.entry.slug),
                                    ),
                                    skillNameRoot: skillNameRootFor({
                                      isSelfHost,
                                      worktreePath: ctx.worktreePath,
                                      harnessRoot: await resolveHarnessRoot(),
                                    }),
                                  },
                                );
                                return stepRunner.resolveCiFailure({
                                  worktreePath: ctx.worktreePath,
                                  prUrl: ctx.entry.prUrl,
                                  hint: ctx.hint,
                                  slug: ctx.entry.slug,
                                });
                              },
                            });
                          },
                        }),
                      });
                      const outcome = await dispatchCiFix(entry, state);
                      if (outcome.kind === 'needs-human') {
                        log(`[ci-fix] setup-only provider exhaustion for ${entry.prUrl}; parking for human recovery`);
                      }
                      if (outcome.kind === 'failed' || outcome.kind === 'published') {
                        await events.emit(ciRepairOutcomeDiagnostic(entry, outcome));
                      }
                      return outcome;
                    },
                  });
                },
              },
              operations: (entry) => {
                const target = parseIssueRef(entry.prUrl);
                if (!target) return undefined;
                return haltPrOperations({
                  number: Number(target.number),
                  url: entry.prUrl,
                  headRefName: leafBranchFor(entry.slug),
                });
              },
            },
            events,
          ),
        );
      },
      // Task T28: check for pending restart marker at idle boundary.
      hasRestartPending: async () => {
        const intent = await readRestartPending(projectRoot);
        return intent !== null;
      },
      recordRestartPendingDrain: async (slugs) => {
        await recordRestartPendingDrain(projectRoot, slugs);
      },
      // Task T28: trigger self-restart when marker is pending (injected from supervisor/bare-run).
      triggerSelfRestart,
      // Queued supervisor restarts rebuild/relink only for the harness self-host.
      ...(isSelfHost
        ? {
            relink: () =>
              coordinatedRootMutation(
                () => relinkSkillsForSelfBuild({ log }),
                (reason) => log(`[daemon] root relink deferred: ${reason}`),
              ),
          }
        : {}),
      // Task T30: consume restart marker in bare-run mode (when triggerSelfRestart absent).
      consumeRestartPending: async () => {
        return await consumeOnBoot(projectRoot);
      },
      // TS-2: repo-root vanished self-termination
      repoRootMissing: () => (existsSync(projectRoot) ? null : projectRoot),
      // Task 4: per-sweep ownership check — stop dispatch if pidfile was overwritten
      lockOwnershipLost: async () => !(await ownsLock(projectRoot, lock.uuid)),
      // #561: SIGTERM requests a drain via the teardown controller instead of
      // force-exiting; runDaemon polls this at the top of its loop and stops
      // with 'signal_teardown' once true.
      shouldStop: () => teardown.shouldStop(),
    },
    {
      concurrency: daemonConcurrency.concurrency,
      maxItems: opts.maxItems,
      maxTotalCostTokens: opts.maxCostTokens,
      maxRuntimeMs: opts.maxRuntimeSeconds != null ? opts.maxRuntimeSeconds * 1000 : undefined,
      once: !continuous,
      idlePollMs: opts.idlePollSeconds != null ? opts.idlePollSeconds * 1000 : undefined,
      maxIdlePolls: opts.maxIdlePolls,
      // Task 12: wire stale-engine detection gate inputs
      isSelfHost,
      autoRestartOnStaleEngine: config?.auto_restart_on_stale_engine ?? false,
      supervisorMaxStaleHours: config?.supervisor_max_stale_hours ?? 24,
    },
  );

  await subscriber.stop();
  await recordDaemonShutdown();
  await daemonOtel?.stop();
  removeDaemonOtelSighupHandler();
  removeDaemonOtelSigintHandler();
  daemonMemorySampler.stop();
  daemonProcessMemorySampler.stop();
  daemonEventPersistence.stop();
  for (const type of renderedEventTypes()) events.off(type, renderDaemonEventOnRootBus);
  // A finite daemon invocation (including test/CLI bounded runs) has no
  // remaining work for the process-level signal handler to coordinate.
  // Leaving it installed makes later SIGTERM delivery invoke stale shutdown
  // state, and accumulates one listener per completed invocation.
  process.off('SIGTERM', daemonSigtermHandler);
  log(`finished: ${result.processed.length} feature(s) (${result.stoppedReason})`);
  for (const o of result.processed) {
    log(`  ${o.slug}: ${o.status}${o.prUrl ? ` ${o.prUrl}` : ''}${o.reason ? ` — ${o.reason}` : ''}`);
  }

  // Normal completion: drop the crash backstop, restore the console tee,
  // flush+close the log, and release the lock asynchronously.
  // #561: cancel the teardown's force-release timer first — the drain (or
  // ordinary completion) is finishing on its own, so the bounded backstop
  // must not fire after the lock is already released below.
  const teardownWasRequested = teardown.shouldStop();
  teardown.cancel();
  process.off('exit', releaseBackstop);
  console.warn = originalConsoleWarn;
  console.error = originalConsoleError;
  await logSink.close();
  await lock.release();
  // #561 (Story 1): only force a clean process exit when this completion was
  // driven by a SIGTERM-requested drain — ordinary (non-signal) completion
  // keeps today's return-and-let-the-event-loop-drain behavior.
  if (teardownWasRequested || result.restartPendingConsumed) {
    (opts.exitProcess ?? process.exit)(0);
  }
  return result;
}

/**
 * Last rendered retention detail per worktree slug, so a sweep that re-emits
 * the same retained refusal every pass logs it only when it changes.
 */
const renderedReclaimRetentions = new Map<string, string>();

/** Test seam: forget which reclaim retentions have already been rendered. */
export function resetRenderedReclaimRetentions(): void {
  renderedReclaimRetentions.clear();
}

/**
 * Render the meaningful inner-loop events to the daemon console. Keeps the
 * signal high: step boundaries, failures/retries, unsatisfied gates, kickbacks,
 * halts/convergence, and rate limits — not the full event firehose.
 */
/**
 * Render provider lifecycle observations on a recovery session's slug-scoped
 * logger.  Recovery dispatches have their own event emitter, so subscribing
 * here keeps their live provider identity on the same surface as a feature
 * dispatch without forwarding it to the untagged daemon logger.
 */
export function subscribeScopedProviderRendering(events: ConductorEventEmitter, log: (msg: string) => void): void {
  for (const type of [
    'provider_attempt',
    'provider_fallback',
    'ship_validator_fallback',
    'ship_validator_handoff',
    'session_policy',
    'provider_attempt_started',
    'provider_dead_turn',
  ] as const) {
    events.on(type, (event) => renderDaemonEvent(event, log));
  }
}

export function renderDaemonEvent(event: ConductorEvent, log: (msg: string) => void): void {
  // Colors mirror the TTY dashboard palette (ui/dashboard-text.ts): green ✓,
  // cyan ▶, red ✗, yellow warnings, dim chrome. chalk auto-disables under
  // NO_COLOR / non-TTY, so piped or redirected daemon logs stay plain text.
  //
  // Task 11: a throwing renderer must never crash the daemon run — the whole
  // switch is wrapped defensively so a malformed/unexpected event payload
  // (e.g. from a future event kind whose formatter assumes a field that
  // isn't there) degrades to a dropped line, not a process crash.
  try {
    renderDaemonEventUnsafe(event, (message) => {
      for (const body of composeDaemonLineBodies(message, DAEMON_EVENT_DEPTH[event.type as RenderedEventType]))
        log(body);
    });
  } catch {
    // Best-effort: rendering a daemon.log line must never disrupt the run.
  }
}

function buildReviewLapTag(lapId: string): string {
  return lapId;
}

/** Render a configured branch as its stable parent/member subject, never as a policy step. */
function renderedExecutionSubject(event: ConductorEvent, legacyStep: string): string {
  return (
    resolveExecutionIdentity({
      scope: {
        featureId:
          forwardedFeatureOf(event) ?? ('slug' in event && typeof event.slug === 'string' ? event.slug : 'daemon'),
        runId: 'daemon-renderer',
      },
      legacyStep,
      executionContext: 'executionContext' in event ? event.executionContext : undefined,
    })?.subjectLabel ?? legacyStep
  );
}

function renderDaemonEventUnsafe(event: ConductorEvent, log: (msg: string) => void): void {
  // Depth and its marker belong to renderDaemonEvent.  Keeping this empty
  // lets the legacy arm strings retain their content while the composer
  // removes their former leading spacing.
  const dot = '';
  switch (event.type) {
    case 'build_command_settled':
      log(
        `${dot} BUILD command ${event.name}: ${event.outcome}${event.revision ? ` (${event.revision.slice(0, 12)})` : ''}${event.reason ? ` — ${event.reason}` : ''}`,
      );
      break;
    case 'prd_audit_lap_recorded':
      log(`${dot} PRD audit lap ${event.lap} recorded (${event.cause})`);
      break;
    case 'review_history_unavailable':
      log(
        `${dot} review history unavailable for ${event.gate}: ${event.source} ${event.cause}${event.actual === undefined || event.limit === undefined ? '' : ` (actual ${event.actual}, limit ${event.limit})`} — fault ${event.fault}; ${event.recovery}`,
      );
      break;
    case 'review_history_restarted':
      log(
        `${dot} review history restarted for ${event.gate} at generation ${event.generation} by ${event.actor}: ${event.rationale}`,
      );
      break;
    case 'executor_protocol_mismatch':
      log(
        `${dot} executor ${event.slug} protocol mismatch: ${event.reason}${event.restartRequested ? ' (restart requested)' : ''}`,
      );
      break;
    case 'executor_started':
      log(
        `${dot} executor ${event.slug} started on ${event.engineVersionId} (protocol ${event.protocolVersion}; supervisor ${event.supervisorEngineVersionId})`,
      );
      break;
    case 'process_death_attributed': {
      const subject = event.process === 'executor-child' && event.slug ? `executor-child ${event.slug}` : event.process;
      const killer = event.killer ? ` by ${event.killer}` : '';
      const lastMemory =
        event.lastRss === undefined
          ? ''
          : `; last rss ${Math.round(event.lastRss / (1024 * 1024))} MB${event.lastRssAt ? ` at ${event.lastRssAt}` : ''}`;
      const reportedMemory =
        event.oomRss === undefined ? '' : `; reported rss ${Math.round(event.oomRss / (1024 * 1024))} MB`;
      const reason = event.reason ? `; ${event.reason}` : '';
      log(`${dot} ${subject} (pid ${event.pid}) died: ${event.cause}${killer}${lastMemory}${reportedMemory}${reason}`);
      break;
    }
    case 'test_suite_verification':
      if (event.executionSummary) {
        log(
          `${dot} test suite ${event.executionSummary.attemptedEntryCount}/${event.executionSummary.plannedEntryCount}: ${event.executionSummary.entries.map((entry) => `#${entry.index + 1} ${entry.result} (${entry.durationMs}ms)`).join(', ')}`,
        );
      }
      break;
    case 'setup_repair': {
      const rejection =
        event.disposition === 'rejected'
          ? ` (${event.reason}${event.quarantineRef ? `; ${event.quarantineRef}` : ''})`
          : '';
      log(`${dot} setup repair ${event.disposition}${rejection}`);
      break;
    }
    case 'project_setup':
      log(`${dot} project setup ${event.ran ? 'ran' : 'skipped'} (${event.reason})`);
      break;
    case 'memory_setup': {
      const reason = event.reason ? ` (${event.reason})` : '';
      log(`${dot} memory setup ${event.canonical ? 'canonical' : 'non-canonical'} (before: ${event.before})${reason}`);
      break;
    }
    case 'operator_rewind':
      log(`${chalk.yellow('↶ REWIND:')} ${event.target} (operator; demoted ${event.demoted.join(', ') || 'none'})`);
      break;
    case 'plan_growth': {
      const byGate = Object.entries(event.byGate)
        .map(([gate, count]) => `${gate}: ${count}`)
        .join(', ');
      log(
        `${dot} ${chalk.yellow('PLAN GROWTH:')} authored ${event.authored}; ` +
          `added ${event.added}${byGate ? ` (${byGate})` : ''}; ` +
          `remaining ${event.remaining}/${event.added + event.remaining}`,
      );
      break;
    }
    case 'build_review_cache_discarded':
      log(
        `${dot} ${chalk.yellow(`build_review cache discarded: ${event.rubric} (${event.reason}; cached ${event.cachedEngineStamp ?? 'pre-identity'} -> current ${event.currentEngineStamp})`)}`,
      );
      break;
    case 'remediation_adjudication_completed':
      log(
        `${dot} build_review adjudication completed (${event.caseIds.length} settled case${event.caseIds.length === 1 ? '' : 's'})`,
      );
      for (const stop of event.decisionStops ?? []) {
        log(
          `${dot} ${chalk.yellow(`build_review decision stop: case ${stop.caseId} needs a ${stop.owner ?? 'consistency'} decision (${stop.sourceIds.length} source${stop.sourceIds.length === 1 ? '' : 's'}) — ${stop.rationale}`)}`,
        );
      }
      break;
    case 'remediation_case_refuted':
      log(`${dot} build_review refuted remediation case ${event.caseId}`);
      break;
    case 'build_review_rubric_started':
      log(`${dot}   build_review [${buildReviewLapTag(event.lapId)}] ${event.rubric} started`);
      break;
    case 'build_review_read_only_capability': {
      const reason = event.status === 'unavailable' ? ` — ${event.reason}` : '';
      log(
        `${dot} ${event.status === 'unavailable' ? chalk.yellow('⚠') : chalk.green('✓')} build_review read-only capability ${event.status}: ${event.provider} on ${event.platform}${reason}`,
      );
      break;
    }
    case 'build_review_policy_resolved': {
      const provenance = event.pluginId === undefined ? event.source : `${event.source}/${event.pluginId}`;
      const candidate =
        event.provenance === undefined
          ? event.provider
          : `${event.provenance.candidate.provider}/${event.provenance.candidate.model}/${event.provenance.candidate.effort}`;
      log(
        `${dot}   build_review [${buildReviewLapTag(event.lapId)}] ${event.rubric} policy resolved: ${candidate} ${provenance}`,
      );
      break;
    }
    case 'build_review_policy_failed':
      log(
        `${dot}   build_review [${buildReviewLapTag(event.lapId)}] ${event.rubric} policy ${event.stage} failed: ${event.reason}`,
      );
      break;
    case 'build_review_cache_hit':
      log(
        `${dot}   build_review [${buildReviewLapTag(event.lapId)}] ${event.rubric} cache hit${event.customReuse === undefined ? '' : ` (custom reuse from ${event.customReuse.originalLapId})`}`,
      );
      break;
    case 'build_review_rubric_result':
      log(`${dot}   build_review [${buildReviewLapTag(event.lapId)}] ${event.rubric} ${event.verdict}`);
      break;
    case 'build_review_rubric_skipped':
      log(`${dot}   build_review [${buildReviewLapTag(event.lapId)}] ${event.rubric} skipped: ${event.reason}`);
      break;
    case 'build_review_outer_verdict': {
      for (const finding of event.suppressedFindings ?? []) {
        log(
          `${dot} build_review suppressed ${finding.rubric}:${finding.findingId} (confidence ${finding.confidence} < floor ${finding.floor})`,
        );
      }
      for (const finding of event.advisoryFindings ?? []) {
        log(
          `${dot} build_review advisory ${finding.rubric}:${finding.findingId} (severity ${finding.severity} < threshold ${finding.threshold})`,
        );
      }
      for (const limit of event.blockingLapLimits ?? []) {
        const count = limit.findingIds.length;
        log(
          `${dot} build_review lap-limited ${limit.rubric}: ${count} finding${count === 1 ? '' : 's'} advisory (blocked ${limit.blockingLaps} of ${limit.limit} laps)`,
        );
      }
      const raw = event.rawVerdict === event.effectiveVerdict ? '' : ` (raw: ${event.rawVerdict})`;
      const reason = event.reason ? ` — ${event.reason}` : '';
      const unresolvedMarkers = event.unresolvedMarkers
        ? ` — unresolved markers: ${event.unresolvedMarkers.length}`
        : '';
      log(
        `${dot}   build_review [${buildReviewLapTag(event.lapId)}] outer verdict: ${event.effectiveVerdict}${raw}${reason}${unresolvedMarkers}`,
      );
      break;
    }
    case 'build_review_rubric_infrastructure_failure': {
      const excerpt = event.excerpt ? ` — ${event.excerpt}` : '';
      log(
        `${dot}   build_review [${buildReviewLapTag(event.lapId)}] ${event.rubric} infrastructure failure: ${event.reason}${excerpt}`,
      );
      break;
    }
    case 'contained_live_checkout_drift':
      log(`${dot} ${chalk.dim(`self-host contained; concurrent operator drift: ${event.summary}`)}`);
      break;
    case 'self_host_containment_verdict':
      log(
        `${dot} ${chalk.dim(
          event.contained
            ? `self-host containment verified: ${event.evidence}`
            : `self-host containment unavailable: ${event.reason}`,
        )}`,
      );
      break;
    case 'self_host_boundary_fingerprint':
      log(
        `${dot} ${chalk.dim(`self-host boundary fingerprint: ${event.surfaces.map((surface) => `${surface.label} ${surface.elapsedMs}ms/${surface.fileCount} files`).join('; ')}`)}`,
      );
      break;
    case 'self_host_dispatch_admission':
      log(
        `${dot} ${event.step} self-host dispatch ${event.state}${event.state === 'queued' ? ' — waiting for root-mutation admission' : ''}`,
      );
      break;
    case 'step_started':
      log(`${dot} ${chalk.cyan('▶')} ${renderedExecutionSubject(event, event.step)}`);
      break;
    case 'step_completed':
      {
        let treeAnnotation = '';
        if (event.step === 'build' && event.treeBefore !== undefined && event.treeAfter !== undefined) {
          if (event.treeBefore === null || event.treeAfter === null) {
            treeAnnotation = ' (tree unknown)';
          } else if (event.treeBefore === event.treeAfter) {
            treeAnnotation = ` (tree ${event.treeAfter.slice(0, 7)} unchanged)`;
          } else {
            treeAnnotation = ` (tree ${event.treeBefore.slice(0, 7)}..${event.treeAfter.slice(0, 7)})`;
          }
        }
        log(
          `${dot}   ${renderedExecutionSubject(event, event.step)} ${chalk.green('✓')} ${chalk.green(event.status)}${treeAnnotation}`,
        );
      }
      break;
    case 'parallel_started':
      log(`${dot} ${chalk.cyan('▶')} ${event.step} [${event.branches.join(', ')}]`);
      break;
    case 'parallel_completed':
      log(`${dot}   ${event.step} [${event.branches.join(', ')}] ${chalk.green('✓')} ${chalk.green('done')}`);
      break;
    case 'when_skip': {
      const undefinedNote = event.undefinedKey ? ` (key "${event.undefinedKey}" undefined → false)` : '';
      log(`${dot} ${chalk.dim(`⊘ ${event.step} skipped: ${event.expression}${undefinedNote}`)}`);
      break;
    }
    case 'step_failed': {
      // A failed suite's error carries raw suite output; keep only its summary
      // line here, since the complete output is persisted beside the evidence.
      const [summary = '', ...omitted] = event.step === 'test_suite' ? event.error.split('\n') : [event.error];
      const error =
        omitted.length > 0
          ? `${summary} (+${omitted.length} more lines omitted; full output in ${FULL_SUITE_OUTPUT_LOG})`
          : summary;
      log(
        `${dot} ${chalk.red('✗')} ${chalk.red(`${renderedExecutionSubject(event, event.step)} failed (try ${event.retryCount}): ${error}`)}`,
      );
      break;
    }
    case 'step_interrupted':
      log(
        `${dot} ${chalk.yellow('⏸')} ${chalk.yellow(`${renderedExecutionSubject(event, event.step)} interrupted: ${event.reason}`)}`,
      );
      break;
    case 'step_refused':
      log(
        `${dot} ${chalk.yellow('✋')} ${chalk.yellow(`${renderedExecutionSubject(event, event.step)} refused (${event.kind}): ${event.reason}`)}`,
      );
      break;
    case 'step_status_write_refused':
      log(
        `${dot} ${chalk.yellow('✋')} ${chalk.yellow(`${event.field} status write refused: ${event.expected} → ${event.requested} (${event.intent})`)}`,
      );
      break;
    case 'step_inapplicable':
      log(`${dot} ${chalk.magenta('⊘')} ${chalk.magenta(`${event.step} inapplicable: ${event.reason}`)}`);
      break;
    case 'step_inapplicable_ignored':
      log(
        `${dot} ${chalk.yellow('⊘')} ${chalk.yellow(`step applicability ignored (${event.cause}${event.step ? `: ${event.step}` : ''})`)}`,
      );
      break;
    case 'step_inapplicable_refused':
      log(
        `${dot} ${chalk.yellow('✋')} ${chalk.yellow(`${event.step} applicability refused (${event.priorStatus}): ${event.reason}`)}`,
      );
      break;
    case 'github_operation_refused':
      log(`${dot} ${chalk.yellow('✋')} ${chalk.yellow(formatGithubOperationRefusal(event))}`);
      break;
    case 'github_operation_failed':
      log(
        `${dot} ${chalk.red('✗')} ${chalk.red(`GitHub operation failed: ${event.operation} on ${formatGithubOperationTarget(event.target)} — ${event.error}`)}`,
      );
      break;
    case 'session_command_refused':
      log(`${dot} ${chalk.yellow('✋')} ${chalk.yellow(formatSessionOccurrence(event))}`);
      break;
    case 'github_bypass_attempt':
      log(`${dot} ${chalk.yellow('⚠')} ${chalk.yellow(formatSessionOccurrence(event))}`);
      break;
    case 'github_bypass_result':
      log(`${dot} ${chalk.yellow('⚠')} ${chalk.yellow(formatSessionOccurrence(event))}`);
      break;
    case 'github_possible_bypass':
      log(`${dot} ${chalk.yellow('⚠')} ${chalk.yellow(formatSessionOccurrence(event))}`);
      break;
    case 'session_event_delivery_diagnostic':
      log(`${dot} ${chalk.yellow('⚠')} ${chalk.yellow(formatSessionOccurrence(event))}`);
      break;
    case 'github_write_credential_fallback':
      log(`${dot} ${chalk.yellow('↻')} ${chalk.yellow(formatGithubCredentialFallback(event))}`);
      break;
    case 'bot_co_author_skipped':
      log(`${dot} ${chalk.yellow('↻')} ${chalk.yellow(formatBotCoAuthorSkipped(event))}`);
      break;
    case 'tracker_backend_unavailable':
      log(
        `${dot} ${chalk.yellow('⚠')} ${chalk.yellow(`tracker backend unavailable: ${event.project} selected ${event.backend} (${event.reason})`)}`,
      );
      break;
    case 'step_retry': {
      const delta = formatProgressDelta(event.resolvedBefore, event.resolvedAfter);
      const deltaFragment = delta ? ' ' + delta : '';
      log(
        `${dot} ${chalk.yellow('↻')} ${renderedExecutionSubject(event, event.step)} retry (try ${formatRetryCounter(event.attempt, event.maxAttempts, event.progressAttempt, event.progressAttemptCeiling)}: ${formatRetryReason(event.reason)})${deltaFragment}`,
      );
      break;
    }
    case 'provider_attempt': {
      if (event.lifecycle) {
        const { lifecycle } = event;
        const phase = lifecycle.phase === 'exhausted' ? 'halted' : lifecycle.phase;
        const reason = lifecycle.reason ? ` — ${lifecycle.reason}` : '';
        const message = `${renderedExecutionSubject(event, event.step)} provider ${phase} (attempt ${lifecycle.attemptId}, recovery ${lifecycle.recoveryCount}${reason})`;
        log(
          lifecycle.phase === 'exhausted'
            ? `${dot} ${chalk.red('✋')} ${chalk.red(message)}`
            : `${dot}   ${chalk.dim(message)}`,
        );
        break;
      }
      // Which provider actually executed this step. The daemon routes per-step
      // (`llm_provider` top-level + per-step overrides), so without this line an
      // operator has to read process argv to learn whether a step ran under
      // claude or codex. A non-invoked attempt still tells the operator which
      // provider was skipped and what recovery is available.
      if (!event.invoked) {
        const recovery = event.setupRecoveryAction ? `; recovery: ${event.setupRecoveryAction}` : '';
        log(
          `${dot}   ${event.step} skipped ${chalk.cyan(event.provider)} (${event.skipReason ?? (event.outcome === 'unavailable' ? 'unavailable' : 'not-invoked')}: ${event.reason ?? 'unavailable'}${recovery})`,
        );
        break;
      }
      const model = event.model ? chalk.dim(` (${event.model})`) : '';
      const usage = event.tokenUsage;
      const facts: string[] = [];
      if (usage?.numTurns !== undefined) {
        facts.push(`${usage.numTurns} turn${usage.numTurns === 1 ? '' : 's'}`);
      }
      if (usage?.durationMs !== undefined) facts.push(formatDiagnosticDuration(usage.durationMs));
      if (usage?.costUsd !== undefined) facts.push(`$${usage.costUsd.toFixed(2)}`);
      const detail = facts.length > 0 ? chalk.dim(` — ${facts.join(', ')}`) : '';
      const glyph = event.outcome === 'success' ? chalk.green('✓') : chalk.yellow(`✗ ${event.outcome}`);
      log(
        `${dot}   ${renderedExecutionSubject(event, event.step)} via ${chalk.cyan(event.provider)}${model} ${glyph}${detail}`,
      );
      break;
    }
    case 'provider_attempt_started':
      log(`${dot}   ${formatProviderStartLine(event)}`);
      break;
    case 'provider_dead_turn':
      if (event.action === 'unavailable') {
        log(
          `${dot} ${event.step} provider ${event.provider} unavailable: CPU usage could not be measured; the attempt will not be ended on that evidence`,
        );
      } else {
        log(
          `${dot} ${event.step} provider ${event.provider} ${event.action}: ${event.idleMinutes} idle minutes with no output and no CPU activity (${event.cpuSeconds} cumulative process-tree CPU seconds)`,
        );
      }
      break;
    case 'feature_usage_total':
      // The per-step provider lines above answer "what did this step cost?".
      // This one answers "what did the whole feature cost?" — the question an
      // operator actually asks once a build ships, and one they otherwise have
      // to answer by summing a hundred log lines by hand.
      log(`${dot}   ${chalk.dim(formatFeatureUsageTotal(event))}`);
      break;
    case 'renderer_error':
      log(`${dot} ${chalk.yellow(`⚠ renderer ${event.rendererName} failed: ${event.error}`)}`);
      break;
    case 'pipeline_tail_diagnostic': {
      const offset = event.byteOffset === undefined ? '' : ` at byte ${event.byteOffset}`;
      log(`${dot} ${chalk.yellow(`⚠ pipeline tail ${event.reason}: ${event.path}${offset}`)}`);
      break;
    }
    case 'scratch_cleanup_reclaimed':
      log(
        `${dot} ${chalk.green('✓')} scratch reclaimed ${event.path} (${event.repository}/${event.featureSlug}, run ${event.runId}, attempt ${event.attempt}: ${event.reason})`,
      );
      break;
    case 'scratch_cleanup_retained':
      log(
        `${dot} ${chalk.yellow('↷')} scratch retained ${event.path} (${event.repository}/${event.featureSlug}, run ${event.runId}, attempt ${event.attempt}: ${event.reason})`,
      );
      break;
    case 'scratch_cleanup_failed':
      log(
        `${dot} ${chalk.red('✗')} scratch cleanup failed ${event.path} (${event.repository}/${event.featureSlug}, run ${event.runId}, attempt ${event.attempt}: ${event.reason})`,
      );
      break;
    case 'worktree_reclaim_reclaimed':
      renderedReclaimRetentions.delete(event.slug);
      log(
        `${dot} ${chalk.green('✓')} worktree reclaimed ${event.slug}${event.branch === undefined ? '' : ` (${[event.branch, event.proof].filter(Boolean).join('; ')})`}`,
      );
      break;
    case 'worktree_reclaim_failed': {
      const detail = [event.branch, event.refusal].filter(Boolean).join('; ');
      if (isReclaimOperationFailure(event.refusal)) {
        renderedReclaimRetentions.delete(event.slug);
        log(`${dot} ${chalk.red('✗')} worktree reclaim failed ${event.slug} (${detail})`);
        break;
      }
      // The helper declined to act and the worktree is intact. The sweep
      // re-emits this every pass (the event ledger keeps each one); the log
      // shows it once per slug until its branch or reason changes.
      if (renderedReclaimRetentions.get(event.slug) === detail) break;
      renderedReclaimRetentions.set(event.slug, detail);
      log(`${dot} ${chalk.yellow('↷')} worktree retained ${event.slug} (${detail})`);
      break;
    }
    case 'provider_fallback':
      log(
        chalk.bold.yellow(
          `⚠ PROVIDER FALLBACK: ${event.step} — ${event.failedProvider} unavailable (${event.reason}${event.recoveryAction ? `; recovery: ${event.recoveryAction}` : ''}); trying ${event.nextProvider}`,
        ),
      );
      break;
    case 'ship_validator_fallback':
      log(chalk.bold.yellow(`⚠ SHIP VALIDATOR FALLBACK: ${event.step} — ${event.provider}: ${event.reason}`));
      break;
    case 'ship_validator_handoff':
      log(chalk.yellow(`${dot}   ${describeShipValidatorHandoff(event)}`));
      break;
    case 'session_policy':
      log(chalk.yellow(`${dot}   ${event.step}: ${event.provider} session policy — ${event.reason}`));
      break;
    case 'gate_verdict':
      if (event.satisfied) {
        log(
          `${dot} ${chalk.green(`gate ${event.step}: satisfied`)}${event.reason ? chalk.dim(` — ${event.reason}`) : ''}`,
        );
      } else {
        log(
          `${dot} ${chalk.yellow(`gate ${event.step}: unsatisfied`)}${event.reason ? chalk.dim(` — ${event.reason}`) : ''}`,
        );
      }
      break;
    case 'kickback':
      log(
        `${chalk.bold.yellow(`↩ KICKBACK: ${event.from} re-opened ${event.to}${event.evidence ? ` — ${event.evidence}` : ''}`)} (×${event.count})`,
      );
      break;
    case 'navigation_back':
      log(chalk.yellow(`↰ BACK: ${event.from} → ${event.to} (operator)`));
      break;
    case 'loop_halt':
      log(`${dot} ${chalk.red('✋')} ${chalk.red(`loop halted: ${event.reason}`)}`);
      break;
    case 'halt_marker_write_failed':
      log(`${dot} ${chalk.red('✋')} ${chalk.red(`halt marker write failed: ${event.path} — ${event.reason}`)}`);
      break;
    case 'halt_record_written':
      log(`${dot} ${chalk.green('✓')} ${chalk.green(`halt record committed: ${event.path} (${event.haltClass})`)}`);
      break;
    case 'halt_record_write_failed':
      log(`${dot} ${chalk.red('✋')} ${chalk.red(`halt record write failed: ${event.path} — ${event.reason}`)}`);
      break;
    case 'halt_record_push_failed':
      log(`${dot} ${chalk.yellow('⚠')} ${chalk.yellow(`halt record push failed: ${event.path} — ${event.reason}`)}`);
      break;
    case 'shipment_evidence_refused':
      log(
        `${dot} ${chalk.red('✋')} ${chalk.red(
          `shipment evidence refused: ${event.code} — expected ${event.expected}, observed ${event.observed ?? 'none'} (${event.pr})`,
        )}`,
      );
      break;
    case 'loop_converged':
      log(`${dot} ${chalk.green('✓')} ${chalk.green('gate loop converged')}`);
      break;
    case 'rebase_mergeable_skip': {
      // Name the ref, its sha and where it came from: a skip line that says only
      // "with base" cannot be audited, and diagnosing a wrong skip then costs a
      // manual source read.
      const against = event.baseRef
        ? `${event.baseRef}@${(event.baseSha ?? 'unknown').slice(0, 12)} (${event.baseKind ?? 'unknown'})`
        : 'base';
      log(
        `${dot} ${chalk.green('✓')} ${chalk.green(`rebase skipped — cleanly mergeable with ${against}, no code/test changes on it since the merge-base`)}`,
      );
      break;
    }
    case 'rebase_conflict_halt':
      log(
        `${dot} ${chalk.red('✋')} ${chalk.red(
          `rebase conflict halted: ${event.reason} (${event.conflicts.join(', ')})`,
        )}`,
      );
      break;
    case 'ci_failed':
      log(
        `${dot} ${chalk.red('✋')} ${chalk.red(`ci_failed[${event.slug}]: phase=${event.phase} attempts=${event.attempts} checks=[${event.checks.join(',')}]`)}`,
      );
      break;
    case 'ci_repair_diagnostic':
      log(
        `${dot} ${chalk.red('✋')} ${chalk.red(`ci_repair[${event.slug}] PR ${event.prUrl}${event.provider ? ` provider=${event.provider}` : ''}: ${event.stage}/${event.reason} (${event.disposition})`)}`,
      );
      break;
    case 'rate_limit':
      log(
        `${dot} ${chalk.yellow('⏳')} ${chalk.yellow(`${event.reason === 'usage-exhausted' ? 'usage exhausted' : 'rate limited'}: waiting ${event.waitSeconds}s`)}`,
      );
      break;
    case 'session_reset':
      log(`${dot} ${chalk.dim(`session reset: ${event.reason}`)}`);
      break;
    case 'credentials_park_progress':
      log(
        chalk.yellow(
          event.degradation === 'probe-failure'
            ? `${providerDescriptor(CODEX_PROVIDER).displayName} ${event.source} credentials: ${event.readiness} (${event.degradation}: ${event.probeFailureKind}${event.parserRejection === undefined ? '' : `, parser-rejection: ${event.parserRejection}`}); waiting ${event.elapsedSeconds}s, next disposition: ${event.nextDisposition}`
            : `${providerDescriptor(CODEX_PROVIDER).displayName} ${event.source} credentials: ${event.readiness} (${event.degradation}); waiting ${event.elapsedSeconds}s, next check in ${event.nextProbeDelaySeconds}s`,
        ),
      );
      break;
    case 'finish_publication_transition':
      log(
        event.phase === 'started'
          ? `${dot} ${chalk.cyan('▶')} ${chalk.cyan(`FINISH publication: ${event.transition}`)}`
          : `${dot}   ${chalk.green(`FINISH publication: ${event.transition} ✓`)}`,
      );
      break;
    case 'finish_publication_blocked': {
      const condition =
        typeof event.condition === 'string'
          ? event.condition
          : `${event.condition.code} (steps: ${event.condition.steps.join(', ')})`;
      log(`${dot} ${chalk.red('✋')} ${chalk.red(`FINISH publication blocked: ${condition}`)}`);
      break;
    }
    case 'finish_publication_disposition': {
      const line =
        event.disposition === 'complete'
          ? 'FINISH publication: complete'
          : event.disposition === 'retry_finish'
            ? 'FINISH publication: retry FINISH'
            : event.disposition === 'retry_build'
              ? 'FINISH publication: route to BUILD'
              : 'FINISH publication: human action required';
      const glyph =
        event.disposition === 'complete'
          ? chalk.green('✓')
          : event.disposition === 'human_required'
            ? chalk.red('✋')
            : chalk.yellow('↩');
      log(`${dot} ${glyph} ${event.disposition === 'complete' ? chalk.green(line) : chalk.yellow(line)}`);
      break;
    }
    case 'operator_park_boundary': {
      const boundary =
        event.boundary.kind === 'pre-first-unit'
          ? 'before first scheduling unit'
          : event.boundary.kind === 'attempt'
            ? event.boundary.member === undefined
              ? `declined attempt ${event.boundary.attempt} for step ${event.boundary.step}`
              : `declined attempt ${event.boundary.attempt} for group step ${event.boundary.step} member ${event.boundary.member}`
            : `settled after ${event.boundary.kind} ${event.boundary.name}`;
      log(`${dot} ${chalk.cyan('⏸')} ${chalk.cyan(`operator park[${event.featureSlug}]: ${boundary}`)}`);
      break;
    }
    case 'preemption_boundary': {
      const boundary =
        event.boundary.kind === 'pre-first-unit'
          ? 'before first scheduling unit'
          : event.boundary.kind === 'attempt'
            ? event.boundary.member === undefined
              ? `after attempt ${event.boundary.attempt} for step ${event.boundary.step}`
              : `after attempt ${event.boundary.attempt} for group step ${event.boundary.step} member ${event.boundary.member}`
            : `after ${event.boundary.kind} ${event.boundary.name}`;
      log(`${dot} ${chalk.yellow('■')} ${chalk.yellow(`preempted[${event.featureSlug}]: ${boundary}`)}`);
      break;
    }
    case 'verdict_freshness': {
      const artifact = basename(event.artifact);
      if (event.outcome === 'stale_invalidated') {
        log(
          `${dot} ${chalk.red('✗')} ${chalk.red(`${event.step} verdict ${artifact} invalidated — stale verdict rejected`)}`,
        );
      } else if (event.outcome === 'preserved_surface_miss') {
        log(`${dot} ${chalk.dim(`${event.step} verdict ${artifact} preserved — surface miss`)}`);
      } else {
        log(`${dot} ${chalk.dim(`${event.step} verdict ${artifact} rewritten — current`)}`);
      }
      break;
    }
    case 'build_member_evidence_reused':
    case 'build_member_evidence_recomputed': {
      // These values are closed event classifications, not evidence payloads.
      // Keep the daemon log equally closed so a malformed forwarded event
      // cannot echo a host path, command output, or credential-like value.
      const member = event.member === 'test_suite' ? 'test_suite' : 'unknown-member';
      const decision =
        event.decision === 'reuse' ? 'reuse' : event.decision === 'recompute' ? 'recompute' : 'unknown-decision';
      const basis =
        event.basis === 'fingerprint-match'
          ? 'fingerprint-match'
          : event.basis === 'recorded-head-versus-current-head'
            ? 'recorded-head-versus-current-head'
            : event.basis === 'fingerprint-mismatch'
              ? 'fingerprint-mismatch'
              : event.basis === 'fresh-evidence-required'
                ? 'fresh-evidence-required'
                : 'unknown-basis';
      log(`${dot} ${chalk.dim(`BUILD member ${member} settled: ${decision} (${basis})`)}`);
      break;
    }
    case 'build_review_base': {
      // Task 4: dim one-liner summarizing base-freshness evidence for this
      // grading — routine telemetry, not a warning, so it stays dim
      // regardless of `fresh` (mirrors session_reset's styling).
      const base = event.mergeBase.slice(0, 12);
      const filtered =
        event.filteredCommits === undefined || event.filteredCommits.length === 0
          ? ''
          : `; filtered ${event.filteredCommits.length} commits`;
      log(`${dot} ${chalk.dim(`build_review base ${base} — fresh: ${event.fresh}${filtered}`)}`);
      break;
    }
    case 'build_review_stale_mirage_regrade': {
      // Task 7: a stale-mirage FAIL was discarded and build_review is
      // re-running against fresh inputs — routine, not a warning.
      const base = event.mergeBase ? event.mergeBase.slice(0, 12) : '(unknown)';
      log(`${dot} ${chalk.dim(`build_review stale-mirage regrade (base ${base}, count ${event.regradeCount})`)}`);
      break;
    }
    case 'build_review_scope_incomplete': {
      const candidates = event.candidates.map((candidate) => candidate.candidateId).join(', ');
      log(
        `${dot} ${chalk.yellow(`build_review scope incomplete (${event.rubric}; ${candidates || 'no candidates'})`)}`,
      );
      break;
    }
    case 'protected_artifact_rebaseline': {
      // An inherited seal was rebaselined onto the feature's own base — routine
      // bookkeeping on a rebased feature, so it stays dim.
      const from = event.fromCommit.slice(0, 12);
      const to = event.toCommit.slice(0, 12);
      const excludedBaseAheadPaths = event.excludedBaseAheadPaths?.length
        ? `; excluded base-ahead paths: ${event.excludedBaseAheadPaths.join(', ')}`
        : '';
      const excludedOperatorResealedPaths = event.excludedOperatorResealedPaths?.length
        ? `; kept operator-resealed paths: ${event.excludedOperatorResealedPaths.join(', ')}`
        : '';
      const prunedBaseDeletedPaths = event.deletedBy
        ? `; pruned base-deleted paths: ${Object.entries(event.deletedBy)
            .map(([path, commit]) => `${path}@${commit.slice(0, 12)}`)
            .join(', ')}`
        : '';
      log(
        `${dot} ${chalk.dim(
          `seal rebaselined ${from}..${to} (${event.trigger}) — ${event.paths.length} path(s)` +
            `${excludedBaseAheadPaths}${excludedOperatorResealedPaths}${prunedBaseDeletedPaths}`,
        )}`,
      );
      break;
    }
    case 'protected_artifact_rebaseline_refused': {
      // Rebaselining was refused: the seal difference is the feature's own work,
      // i.e. a genuine DECIDE-artifact change. Operator-relevant, so not dim.
      const path = event.path ? ` ${event.path}` : '';
      const provenance = [
        event.mergeBase ? `merge base: ${event.mergeBase.slice(0, 12)}` : undefined,
        event.headTouchedPath === undefined ? undefined : `HEAD touched path: ${event.headTouchedPath}`,
      ]
        .filter((value): value is string => value !== undefined)
        .join('; ');
      log(
        `${dot} ${chalk.yellow(
          `seal rebaseline refused${path} — ${event.verdictCondition} (${event.condition})${provenance ? `; ${provenance}` : ''}`,
        )}`,
      );
      break;
    }
    case 'protected_artifact_reseal': {
      const paths = event.paths.map(({ path }) => path).join(', ');
      log(`${dot} ${chalk.green(`protected artifacts resealed: ${paths}`)}`);
      break;
    }
    case 'protected_artifact_reseal_refused': {
      const path = event.path ? ` ${event.path}` : '';
      log(`${dot} ${chalk.yellow(`protected artifact reseal refused${path} — ${event.condition}`)}`);
      break;
    }
    case 'remediation_sealed_artifact_redirect': {
      const directingEvidence =
        event.directingClause === undefined
          ? ''
          : event.directingSource === undefined
            ? ` — "${event.directingClause}"`
            : ` — ${event.directingSource}: "${event.directingClause}"`;
      log(
        `${dot} ${chalk.yellow(
          `↩ remediation gap ${event.gapId} → plan — sealed artifact ${event.artifact}${directingEvidence}`,
        )}`,
      );
      break;
    }
    case 'remediation_disposition_rejected': {
      const field = event.field ?? 'disposition';
      log(
        `${dot} ${chalk.yellow(
          `✗ remediation gap ${event.gapId} dropped — ${field} "${event.disposition}" not in [${event.accepted.join(', ')}]`,
        )}`,
      );
      break;
    }
    case 'build_progress': {
      // Plain heartbeat line (adr-2026-07-10-intra-step-build-progress-events):
      // step, N/total, current task, feature slug. No warning coloring —
      // this is routine progress, kept visually distinct from no_progress/stall.
      const task = event.currentTaskName
        ? ` — ${event.currentTaskName}`
        : event.currentTaskId
          ? ` — task ${event.currentTaskId}`
          : '';
      const slug = event.featureSlug ? ` · ${event.featureSlug}` : '';
      const position = displayBuildPosition(
        event.resolved,
        event.total,
        Boolean(event.currentTaskId || event.currentTaskName),
      );
      const commitAge = formatCommitAge(event.lastCommitAt, Date.now());
      const commit = commitAge ? ` · last commit ${commitAge}` : '';
      log(`${dot} ${chalk.cyan('▶')} ${event.step} ${position}/${event.total}${task}${slug}${commit}`);
      break;
    }
    case 'step_in_flight': {
      const slug = event.featureSlug ? ` · ${event.featureSlug}` : '';
      log(`${dot} ${chalk.cyan('▶')} ${event.step} running ${formatHeartbeatAge(event.elapsedMs)}${slug}`);
      break;
    }
    case 'unattributed_progress': {
      const headBefore = event.headBefore?.slice(0, 12) ?? '(none)';
      const headAfter = event.headAfter?.slice(0, 12) ?? '(none)';
      log(
        `${dot} ${chalk.dim(`unattributed progress: ${event.step} attempt ${event.attempt}, ${event.resolvedCount} resolved (${headBefore} → ${headAfter})`)}`,
      );
      break;
    }
    case 'build_uncommitted_work': {
      const pathNoun = event.paths.length === 1 ? 'path' : 'paths';
      const tasks = event.taskIds.length > 0 ? `Task: ${event.taskIds.join(', ')}` : 'no active task attributed';
      if (event.outcome === 'committed') {
        log(
          `${dot} ${chalk.green('✓')} ${event.step} attempt ${event.attempt} left ${event.paths.length} ${pathNoun} uncommitted; engine committed ${event.sha?.slice(0, 12) ?? '(unknown)'} (${tasks})`,
        );
      } else {
        log(
          `${dot} ${chalk.yellow('⚠')} ${chalk.yellow(`${event.step} attempt ${event.attempt} left ${event.paths.length} ${pathNoun} uncommitted; engine commit failed (${tasks}): ${event.reason ?? 'unknown'}`)}`,
        );
      }
      break;
    }
    case 'build_no_progress': {
      // Warning line: distinct glyph + yellow coloring so it stands out from
      // the plain build_progress heartbeat above during a quiet episode.
      const slug = event.featureSlug ? ` · ${event.featureSlug}` : '';
      const position = displayBuildPosition(event.resolved, event.total, Boolean(event.currentTaskId));
      const commitAge = formatCommitAge(event.lastCommitAt, Date.now());
      const commit = commitAge ? ` · last commit ${commitAge}` : '';
      const activity =
        event.lastActivityAt === undefined
          ? ''
          : ` · provider activity ${formatHeartbeatAge(Math.max(0, Date.now() - event.lastActivityAt))} ago`;
      log(
        `${dot} ${chalk.yellow('⚠')} ${chalk.yellow(`${event.step} quiet ${event.quietMinutes}m (${position}/${event.total})${commit}${activity}`)}${slug}`,
      );
      break;
    }
    case 'build_active_stall': {
      const slug = event.featureSlug ? ` · ${event.featureSlug}` : '';
      const position = displayBuildPosition(event.resolved, event.total, false);
      log(
        `${dot} ${chalk.yellow('⚠')} ${chalk.yellow(`${event.step} active without movement for ${event.minutes}m (${position}/${event.total}) · action ${event.action}`)}${slug}`,
      );
      break;
    }
    case 'build_stall':
      log(
        `${dot} ${chalk.red('✋')} ${chalk.red(`${event.step} stall: ${event.reason} (${event.resolvedBefore} → ${event.resolvedAfter})`)}`,
      );
      break;
    case 'auto_park_contradiction': {
      // Loud refusal line (#612): a would-be `empty/missing plan` auto-park
      // was refused because the run's own evidence disagrees — surface the
      // slug, verdict, and the disagreeing evidence counts unmissably.
      const { summaryTasksCompleted, evidenceStamps, resolvedTasks } = event.evidence;
      log(
        `${dot} ${chalk.red('✋')} ${chalk.red(
          `auto_park_contradiction[${event.slug}]: refused verdict="${event.verdict}" — evidence: summaryTasksCompleted=${summaryTasksCompleted} evidenceStamps=${evidenceStamps} resolvedTasks=${resolvedTasks}`,
        )}`,
      );
      break;
    }
    default:
      break;
  }
}
