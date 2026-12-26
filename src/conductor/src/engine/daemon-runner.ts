import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import type { BacklogItem, FeatureOutcome } from './daemon.js';
import type { LLMProvider } from '../execution/llm-provider.js';
import type { ProviderExecutionContext } from './provider-execution.js';
import { emitEngineerSignal, resolveEngineerDir } from './engineer-store.js';
import {
  enrollWatch as enrollWatchImpl,
  sweepMergeableLabels as sweepMergeableLabelsImpl,
  type WatchEntry,
  type SweepOpts,
} from './mergeable-sweep.js';
import { cleanupHaltPresentation, guardedPrRunner, makeProductionGh, type GhRunner } from './pr-labels.js';
import type { FinishChoice } from './artifacts.js';
import type { TriageOutcome } from './setup-triage.js';
import { SetupFailureError } from './worktree-prepare.js';
import type { ConductorEventEmitter } from './conductor-event-emitter.js';
import {
  evaluateShipmentEvidence,
  resolveImplementationPrBinding,
  type ShipmentEvidenceInput,
  type ShipmentEvidenceResult,
} from './shipment-evidence.js';
import { currentCommitSha } from './project-prelude.js';
import { readHaltSidecarClassification, writeHaltMarker } from './halt-marker.js';
import { deferredAutoParkHaltPresentation } from './auto-park-halt.js';
import type { OperatorParkedTermination, PreemptedTermination } from './conductor-options.js';
import { computeTimingRollup } from './timing-rollup.js';
import { readState } from './state.js';
import type { GithubOperationRunner } from './github-operations.js';
import { hasDurableChildState } from './child-cursor.js';
import { acquireFeatureDispatchLease, type FeatureDispatchLease } from './feature-dispatch-lease.js';
import { isOperatorParked } from './park-marker.js';

function timingReasonClass(reason: string | undefined): import('../types/events.js').TimingReasonClass {
  if (reason?.startsWith('open-executions:')) return 'open-executions';
  if (
    reason === 'empty-active-union' ||
    reason === 'active-evidence-incomplete' ||
    reason === 'provider-outside-active-union' ||
    reason === 'provider-evidence-incomplete'
  )
    return reason;
  return 'ledger-unreadable';
}

/**
 * Outcome of running the gate loop inside a feature's worktree, read from the
 * `.pipeline/DONE` / `.pipeline/HALT` markers the conductor writes.
 */
export interface WorktreeOutcome {
  done: boolean;
  halted: boolean;
  reason?: string;
  prUrl?: string;
  costTokens?: number;
  /**
   * The finish skill's recorded outcome (from `.pipeline/finish-choice`),
   * when readable. `discard`/`keep` are no-ship outcomes even though the
   * gate-driven loop still converges (writes DONE) for them; /finish itself
   * skips the shipped-record commit for those choices (#204, #205).
   */
  finishChoice?: FinishChoice;
  /**
   * Setup-failure triage evidence: outcome of the triage engine when a
   * SetupFailureError is caught in daemon mode. Contains classification
   * and diagnostics (tree state, quarantine info, output tail) for routing
   * and human inspection.
   */
  triageEvidence?: TriageOutcome;
}

export interface FeatureWorktree {
  path: string;
  branch: string;
  wasExisting?: boolean;
  /** Set only by the shared worktree lifecycle's fresh-branch creation path. */
  reviewAdmissionCreation?: 'created';
}

export interface FeatureRunScope {
  events: ConductorEventEmitter;
  /** Daemon bus for lifecycle records that must enter the daemon ledger. */
  rootEvents?: ConductorEventEmitter;
  providerExecution: ProviderExecutionContext;
  /** Per-dispatch identity supplied by the daemon entry point when available. */
  sessionId?: string;
  /** Immutable logger that attributes runner-owned output to this feature. */
  log?: (message: string) => void;
  stop: () => void | Promise<void>;
}

export function classifyDispatchKind({
  wasExisting,
  rekickSignal,
}: {
  wasExisting: boolean;
  rekickSignal: boolean;
}): 'initial' | 'resume' | 'rekick' {
  if (rekickSignal) return 'rekick';
  return wasExisting ? 'resume' : 'initial';
}

/**
 * The real-I/O primitives a feature run needs. Injected so the orchestration
 * (done/halted/error + teardown discipline) is unit-testable without git,
 * Claude, or gh.
 */
export interface FeatureRunnerDeps {
  /**
   * Admission ownership for a durable child dispatch. The ordinary daemon
   * runner acquires and releases its own lease; a child that was already
   * admitted by its supervisor must not acquire that same lease again.
   */
  dispatchAdmission: 'acquire' | 'admitted';
  /** `git worktree add` a fresh branch+dir for the feature, cut from the
   *  fast-forwarded default branch — so the vetted stories+plan physically exist
   *  in it already (no separate materialization/copy step). */
  createWorktree: (slug: string) => Promise<FeatureWorktree>;
  /**
   * Optional worktree preparation run before the
   * build: write `WORKTREE_NAMESPACE` into the worktree's `.env` (so the
   * project's config can isolate this worktree's database) and run the
   * project's conventional `bin/setup` non-interactively. No-op when the
   * project ships no `bin/setup`. Absent on manual `/conduct` runs. A throw
   * aborts the feature (worktree kept) rather than building against a
   * half-prepared environment.
   */
  prepareWorktree?: (
    worktree: FeatureWorktree,
    log?: (message: string) => void,
    events?: ConductorEventEmitter,
    order?: import('./work-order.js').WorkOrder,
  ) => Promise<void>;
  /** Run the conductor's gate loop in the worktree to DONE/HALT (finish=open PR). */
  runConductor: (
    worktree: FeatureWorktree,
    item: BacklogItem,
    providerExecution?: ProviderExecutionContext,
    events?: ConductorEventEmitter,
    log?: (message: string) => void,
    sessionId?: string,
  ) => Promise<void | OperatorParkedTermination | PreemptedTermination>;
  /** Read the loop outcome from the worktree's markers. */
  readOutcome: (worktree: FeatureWorktree) => Promise<WorktreeOutcome>;
  /**
   * Strict durable-evidence verifier for a terminal PR outcome. The production
   * default reads committed evidence; injection keeps daemon orchestration
   * tests independent of a real Git repository.
   */
  shipmentEvidence?: (input: ShipmentEvidenceInput) => Promise<ShipmentEvidenceResult>;
  /** Remove the worktree (keep=true leaves it for inspection after halt/error). */
  teardownWorktree: (worktree: FeatureWorktree, keep: boolean) => Promise<void>;
  /** Persist that a slug shipped (with its PR url, when opened) so
   *  discoverBacklog skips it next poll and the startup dashboard can link it. */
  markProcessed: (slug: string, prUrl?: string) => Promise<void>;
  /** Daemon mode. When true, emit a structured engineer signal on completion. */
  daemon: boolean;
  /** Optional engineer-store location; production resolves it from the environment. */
  engineerDir?: string;
  /** Optional provider adapter retained for completion-emission compatibility. */
  provider?: LLMProvider;
  /** Fresh provider routing state allocated once for each feature run. */
  providerExecution?: () => ProviderExecutionContext;
  /** Feature-local provider/event state, opened after worktree creation. */
  beginFeatureRun?: (worktree: FeatureWorktree, item: BacklogItem) => FeatureRunScope | Promise<FeatureRunScope>;
  /**
   * The resolved active memory provider for this run (adr-2026-06-29-per-project-memory-provider-selection).
   * Computed once at run start via `resolveMemoryProvider` — all memory-using
   * steps see the same provider (FR-10). Optional so existing test helpers
   * that predate this field do not require updates.
   */
  memoryProvider?: unknown;
  /**
   * Project key for the engineer store — the project's basename, derived from the
   * main checkout (`basename(projectRoot)`), NOT the worktree path. Worktrees
   * live at `<projectRoot>/.worktrees/<slug>`, so deriving from the worktree
   * would yield `.worktrees` for every project and collapse cross-project
   * disambiguation (FR-9).
   */
  project: string;
  log?: (msg: string) => void;
  /**
   * FR-9: project root of the main checkout — used as the watch registry location
   * and as `repoCwd` for gh commands post-teardown. Absent → label ops are skipped.
   */
  projectRoot?: string;
  /**
   * FR-16: gh runner for clear-on-success label ops (removeLabel + setReady).
   * Defaults to the production factory when absent.
   */
  runGh?: GhRunner;
  /** Clear halt presentation after a verified ship. Injected in tests. */
  cleanupHaltPresentation?: typeof import('./pr-labels.js').cleanupHaltPresentation;
  /**
   * Produces a fresh, branch-bound guarded GitHub runner for terminal PR
   * cleanup. Reads remain on `runGh`; every cleanup mutation uses this runner.
   */
  haltPrOperations?: (input: { readonly prUrl: string; readonly branch: string }) => GithubOperationRunner | undefined;
  /**
   * FR-9: enroll a shipped PR in the mergeable watch registry.
   * Defaults to the real enrollWatch; injected in tests to assert call order and
   * verify failure isolation (teardown/markProcessed still run on throw).
   */
  enrollWatch?: (projectRoot: string, entry: WatchEntry) => Promise<void>;
  /**
   * FR-14: mergeable label sweep, invoked after each feature completes.
   * Defaults to the real sweepMergeableLabels; injected in tests to assert cadence
   * and verify throw-isolation (feature result unaffected by sweep errors).
   */
  sweepMergeableLabels?: (opts: SweepOpts) => Promise<void>;
  /** WorkOrder executors defer root/.daemon terminal effects to collection. */
  deferTerminalEffects?: boolean;
  /**
   * Escalate a false-ship outcome by pushing the worktree branch and opening a
   * draft `needs-remediation` PR, preserving the work on origin. Called when an
   * outcome converges `DONE` but fails the ship-eligibility guard (finishChoice
   * is not 'pr', prUrl is null, etc.). The worktree path is the cwd so the
   * operation has full git context. Returns the escalation result (prUrl on
   * success, {} on push failure — a best-effort best documented contract for
   * FR-7 degradation). Optional; if absent, the failed-ship branch skips
   * escalation and merely halts.
   */
  escalateBuildFailure?: (opts: {
    projectRoot: string;
    failureReason: string;
    log?: (message: string) => void;
  }) => Promise<{ prUrl?: string }>;
  /**
   * Task 13: Setup-failure triage handler (daemon mode only). When a
   * SetupFailureError is caught during prepareWorktree and daemon mode is
   * enabled, route it here for classification. Returns 'park' to error the
   * feature, or 'quarantined-pass' to continue to runConductor.
   */
  runSetupTriage?: (
    error: SetupFailureError,
    worktree: FeatureWorktree,
    item: BacklogItem,
    providerExecution?: ProviderExecutionContext,
    log?: (message: string) => void,
    events?: ConductorEventEmitter,
  ) => Promise<TriageOutcome>;
  /**
   * Task 14 (TS-5): Surface quarantine evidence to the resuming build agent.
   * Called once triage settles on a non-park outcome, BEFORE the worktree is
   * handed to `runConductor`. Writes `.pipeline/QUARANTINE` in the worktree
   * when a quarantine ref is live (this rotation or a prior one) so the
   * dispatched agent can see the ref, preserved paths, and recovery guidance.
   * Optional; absent → no sentinel is written (backward-compatible). Fail-open
   * by contract of the real implementation — daemon-runner also guards the
   * call so a thrown error never blocks dispatch.
   */
  surfaceQuarantineRef?: (
    worktree: FeatureWorktree,
    slug: string,
    outcome: TriageOutcome,
    log?: (message: string) => void,
  ) => Promise<void>;
}

/**
 * Verify that an outcome is a legitimate ship: `done=true` AND `finishChoice='pr'`
 * AND `prUrl` is non-null. This is the only outcome eligible for the ship side
 * effects (markProcessed, cleanup, enroll). Any other done-outcome is a false
 * ship that requires halting and remediation escalation (#337).
 */
function isVerifiedShip(outcome: WorktreeOutcome): boolean {
  return outcome.done === true && outcome.finishChoice === 'pr' && outcome.prUrl != null;
}

/**
 * Generate a reason string explaining why an outcome is a false ship, naming the
 * specific contradiction (missing finishChoice, finishChoice != 'pr', prUrl null).
 * Used in the HALT marker and escalation reason.
 */
function failureReasonForFalseShip(outcome: WorktreeOutcome): string {
  if (!outcome.finishChoice) {
    return 'done without a finish-choice marker (expected finishChoice: "pr")';
  }
  if (outcome.finishChoice !== 'pr') {
    return `done without a verified PR ship — finish choice is "${outcome.finishChoice}" not "pr"`;
  }
  if (!outcome.prUrl) {
    return 'done without a verified PR ship — prUrl is null or missing (expected after successful push)';
  }
  return 'done outcome failed ship eligibility guard (unknown reason)';
}

/**
 * A PR-shaped terminal marker is only a candidate for shipment. Re-check the
 * record against the worktree's committed HEAD before any daemon-owned ship
 * side effect (cache, presentation cleanup, watch enrollment, or teardown).
 */
async function shipmentFailureReason(
  deps: FeatureRunnerDeps,
  worktree: FeatureWorktree,
  item: BacklogItem,
  outcome: WorktreeOutcome,
  gh: GhRunner,
  events?: ConductorEventEmitter,
): Promise<string | null> {
  if (!isVerifiedShip(outcome)) return failureReasonForFalseShip(outcome);

  const candidateCommit = (await currentCommitSha(worktree.path)) ?? 'HEAD';
  try {
    const input = {
      repoDir: worktree.path,
      slug: item.slug,
      implementationPr: outcome.prUrl!,
      candidateCommit,
    };
    const verdict = deps.shipmentEvidence
      ? await deps.shipmentEvidence(input)
      : await evaluateShipmentEvidence(input, {
          githubRunner: (implementationPr) => resolveImplementationPrBinding(gh, worktree.path, implementationPr),
        });
    if (verdict.kind === 'valid') return null;
    if (verdict.kind !== 'refusal') {
      return `durable shipment evidence refused ship: ${verdict.reason}`;
    }
    // The refusal's two commits are the whole diagnosis when a reachability
    // check fails, and a reason string alone forces the operator to re-derive
    // them from a branch that has since moved. Put them on the spine and in
    // the halt text the same refusal produces.
    await events
      ?.emit({
        type: 'shipment_evidence_refused',
        slug: item.slug,
        pr: outcome.prUrl!,
        code: verdict.code,
        expected: verdict.expected,
        observed: verdict.observed,
      })
      .catch(() => {});
    return (
      `durable shipment evidence refused ship: ${verdict.code}` +
      ` (expected ${verdict.expected}, observed ${verdict.observed ?? 'none'})`
    );
  } catch (error) {
    return `durable shipment evidence check failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * Build the `runFeature` the daemon pool calls. Discipline:
 *   - done   → mark processed, remove the worktree, report prUrl.
 *   - halted → KEEP the worktree (for the human), park the feature.
 *   - error / no marker → keep the worktree, report error.
 *   - a thrown primitive is caught here too (belt-and-suspenders; the pool also
 *     guards), worktree kept for inspection.
 */
export function makeRunFeature(deps: FeatureRunnerDeps): (item: BacklogItem) => Promise<FeatureOutcome> {
  const log = deps.log ?? (() => {});
  const gh = deps.runGh ?? makeProductionGh();
  const enroll = deps.enrollWatch ?? enrollWatchImpl;
  const sweep = deps.sweepMergeableLabels ?? sweepMergeableLabelsImpl;
  const cleanup = deps.cleanupHaltPresentation ?? cleanupHaltPresentation;
  const runTerminalEffects = async (
    effects: import('./feature-executor.js').FeatureTerminalEffects,
    item: BacklogItem,
    featureLog: (message: string) => void,
    worktree: FeatureWorktree | null,
  ): Promise<import('./feature-executor.js').FeatureTerminalEffects | undefined> => {
    if (deps.deferTerminalEffects) return effects;
    if (effects.engineerSignal) {
      // Non-deferred (legacy composition) path: perform the engineer-store
      // signal here. Best-effort inside emitEngineerSignal — never throws.
      await emitEngineerSignal({
        engineerDir: deps.engineerDir ?? resolveEngineerDir(),
        eventsContent: effects.engineerSignal.eventsContent,
        outcome: effects.engineerSignal.outcome,
        project: deps.project,
        feature: item.slug,
        runId: `${Date.now()}-${randomUUID().slice(0, 8)}`,
        provider: deps.provider,
        log: featureLog,
      });
    }
    if (effects.cleanupHaltPresentation && deps.projectRoot) {
      try {
        const operations = worktree
          ? deps.haltPrOperations?.({
              prUrl: effects.cleanupHaltPresentation.prUrl,
              branch: worktree.branch,
            })
          : undefined;
        const cleanupRunner = operations === undefined ? gh : guardedPrRunner(gh, operations);
        const result = await cleanup(
          cleanupRunner,
          deps.projectRoot,
          effects.cleanupHaltPresentation.prUrl,
          featureLog,
        );
        featureLog(`[daemon-runner] cleanup result: ${result}`);
      } catch (err) {
        featureLog(`[daemon-runner] clear-on-success error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (effects.enrollWatch && deps.projectRoot) {
      try {
        await enroll(deps.projectRoot, {
          prUrl: effects.enrollWatch.prUrl,
          slug: item.slug,
          repoCwd: deps.projectRoot,
        });
      } catch (err) {
        featureLog(`[daemon-runner] enrollWatch error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (effects.markProcessed) await deps.markProcessed(item.slug, effects.markProcessed.prUrl);
    if (effects.sweep && deps.projectRoot) {
      try {
        await sweep({ projectRoot: deps.projectRoot, log, runGh: deps.runGh, teardownWorktree: deps.teardownWorktree });
      } catch (err) {
        log(`[daemon-runner] sweep error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return undefined;
  };

  return async (item: BacklogItem): Promise<FeatureOutcome> => {
    let worktree: FeatureWorktree | null = null;
    let featureRun: FeatureRunScope | undefined;
    let featureLog = log;
    let providerExecution: ProviderExecutionContext | undefined;
    let endDispatch: ((outcome: 'complete' | 'halted' | 'terminated') => Promise<void>) | undefined;
    let dispatchLease: FeatureDispatchLease | undefined;
    let dispatchEnded = false;
    let haltingStep: string | undefined;
    try {
      // A durable child stack has shared mutable state outside its disposable
      // worktree. Inspect that state from the root and acquire before the
      // first worktree mutation; flat features retain their lock-free path.
      if (
        deps.dispatchAdmission === 'acquire' &&
        deps.daemon &&
        deps.projectRoot &&
        (await hasDurableChildState(deps.projectRoot, item.slug)) === true
      ) {
        const leaseResult = await acquireFeatureDispatchLease(deps.projectRoot, item.slug, 'daemon dispatch');
        if (leaseResult.kind !== 'acquired') {
          if (leaseResult.kind === 'live-owner') {
            featureLog(
              `[daemon-runner] dispatch skipped ${item.slug} — feature-lease-held ` +
                `(${leaseResult.owner.purpose}, pid ${leaseResult.owner.pid})`,
            );
          } else {
            featureLog(`[daemon-runner] dispatch skipped ${item.slug} — feature-lease-held`);
          }
          return { slug: item.slug, status: 'parked', reason: 'feature-lease-held' };
        }
        dispatchLease = leaseResult.lease;
        if (await isOperatorParked(deps.projectRoot, item.slug)) {
          featureLog(`[daemon-runner] dispatch skipped ${item.slug} — parked-after-lease`);
          return { slug: item.slug, status: 'parked', reason: 'parked-after-lease' };
        }
      }
      // The worktree is cut from the fast-forwarded default branch, so the vetted
      // stories+plan are already committed in it — no materialization/copy needed.
      worktree = await deps.createWorktree(item.slug);
      featureRun = await deps.beginFeatureRun?.(worktree, item);
      featureRun?.events.on('loop_halt', (event) => {
        if (event.type === 'loop_halt') haltingStep = event.step;
      });
      featureLog = featureRun?.log ?? log;
      // The re-kick sentinel is durable dispatcher state.  A newly created
      // worktree has neither it nor prior pipeline state; an existing scope
      // without it is an ordinary resume.
      const rekick = await readFile(join(worktree.path, '.pipeline', 'REKICK'), 'utf8')
        .then(() => true)
        .catch(() => false);
      await (featureRun?.rootEvents ?? featureRun?.events)?.emit({
        type: 'feature_dispatch_started',
        slug: item.slug,
        ...(item.tier !== undefined && { tier: item.tier }),
        kind: classifyDispatchKind({ wasExisting: worktree.wasExisting ?? false, rekickSignal: rekick }),
      });
      endDispatch = async (outcome: 'complete' | 'halted' | 'terminated'): Promise<void> => {
        if (dispatchEnded) return;
        dispatchEnded = true;
        const event: Extract<import('../types/events.js').ConductorEvent, { type: 'feature_dispatch_ended' }> = {
          type: 'feature_dispatch_ended',
          slug: item.slug,
          outcome,
          ...(item.tier !== undefined && { tier: item.tier }),
        };
        if (outcome === 'halted') {
          event.haltClass = await readHaltSidecarClassification(worktree!.path);
          event.step = haltingStep ?? 'unknown';
        }
        await (featureRun?.rootEvents ?? featureRun?.events)?.emit(event);
      };
      const emitShipped = async (): Promise<void> => {
        const state = await readState(join(worktree!.path, '.pipeline', 'conduct-state.json'));
        const runStartedAt =
          state.ok && typeof state.value.run_started_at === 'number' && Number.isFinite(state.value.run_started_at)
            ? state.value.run_started_at
            : undefined;
        const rollup = await computeTimingRollup(worktree!.path);
        await (featureRun?.rootEvents ?? featureRun?.events)?.emit({
          type: 'feature_shipped',
          slug: item.slug,
          ...(item.tier !== undefined && { tier: item.tier }),
          ...(runStartedAt === undefined ? {} : { runStartedAt }),
          active:
            rollup.state === 'measured'
              ? { state: 'exact', activeMs: rollup.activeMs }
              : rollup.state === 'partial'
                ? {
                    state: 'partial',
                    ...(rollup.activeMs === undefined ? {} : { activeMs: rollup.activeMs }),
                    reason: timingReasonClass(rollup.reason),
                  }
                : { state: 'unavailable' },
        });
      };
      providerExecution = featureRun?.providerExecution ?? deps.providerExecution?.();
      // Prepare the worktree before the build: write WORKTREE_NAMESPACE and run
      // the project's bin/setup. A project that ships no bin/setup still gets
      // the namespace written; a setup failure throws and is handled like any
      // other primitive throw (worktree kept, feature errored).
      if (deps.prepareWorktree) {
        try {
          await deps.prepareWorktree(worktree, featureLog, featureRun?.events);
        } catch (prepareErr) {
          // Check if error is a SetupFailureError (by name and presence of outputTail)
          const isSetupFailure =
            prepareErr instanceof Error &&
            (prepareErr.name === 'SetupFailureError' || prepareErr.constructor?.name === 'SetupFailureError') &&
            typeof (prepareErr as any).outputTail === 'string';
          if (isSetupFailure && deps.daemon && deps.runSetupTriage) {
            // Daemon mode with triage handler: classify and route the failure
            // The feature emitter travels with the log: triage's forced setup
            // re-runs emit `project_setup` onto this feature's own spine
            // (adr-2026-08-26-setup-once-per-worktree-marker, decision 3), so
            // the reason is persisted and rendered rather than log-only.
            const triageOutcome = await deps.runSetupTriage(
              prepareErr as SetupFailureError,
              worktree,
              item,
              providerExecution,
              featureLog,
              featureRun?.events,
            );
            if (triageOutcome.kind === 'park') {
              // Triage returned park: error outcome, worktree kept
              featureLog(`[daemon-runner] triage outcome: park, erroring feature — ${triageOutcome.outputTail}`);
              await terminateFeature({
                worktreePath: worktree.path,
                reason: triageOutcome.outputTail,
                park: true,
                deferAutoPark: true,
                log: featureLog,
                triageEvidence: triageOutcome,
                slug: item.slug,
                events: featureRun?.events,
              });
              await deps.teardownWorktree(worktree, true);
              return {
                slug: item.slug,
                status: 'error',
                reason: triageOutcome.outputTail || 'parked after setup triage',
                terminalEffects: { autoPark: { reason: triageOutcome.outputTail } },
              };
            }
            // Other triage outcomes (pass, quarantined-pass, fixed-pass) → continue to runConductor
            featureLog(`[daemon-runner] triage outcome: ${triageOutcome.kind}, continuing to runConductor`);

            // Task 14 (TS-5): surface quarantine evidence to the resuming build
            // agent before dispatch. Fail-open — a surfacing failure must never
            // block the build; it is diagnostic only.
            if (deps.surfaceQuarantineRef) {
              try {
                await deps.surfaceQuarantineRef(worktree, item.slug, triageOutcome, featureLog);
              } catch (err) {
                featureLog(
                  `[daemon-runner] quarantine surfacing error (non-fatal): ${err instanceof Error ? err.message : String(err)}`,
                );
              }
            }
          } else {
            // Not a SetupFailureError, or daemon=false, or no triage handler: today's path
            throw prepareErr;
          }
        }
      }
      const conductorTermination = await deps.runConductor(
        worktree,
        item,
        providerExecution,
        featureRun?.events,
        featureLog,
        featureRun?.sessionId,
      );
      if (conductorTermination?.kind === 'operator-parked') {
        await endDispatch('terminated');
        return {
          slug: item.slug,
          status: 'parked',
        };
      }
      if (conductorTermination?.kind === 'preempted') {
        await endDispatch('terminated');
        return { slug: item.slug, status: 'preempted' };
      }
      const outcome = await deps.readOutcome(worktree);

      // Phase 9.1: on daemon completion, request a structured signal to the
      // cross-project engineer store. The store lives OUTSIDE the feature
      // worktree, so the write itself crosses the dispatcher-executor seam as
      // a declarative terminal effect (adr-2026-08-27 decision 1); the
      // worktree's events.jsonl content is captured here — AFTER readOutcome
      // and BEFORE any teardown. Manual runs (daemon=false) emit nothing.
      const engineerSignal = deps.daemon ? await captureEngineerSignal(worktree, item, outcome) : undefined;

      if (outcome.done) {
        const shipmentFailure = await shipmentFailureReason(deps, worktree, item, outcome, gh, featureRun?.events);
        if (shipmentFailure === null) {
          // Happy path: outcome is a verified ship (done=true, finishChoice='pr', prUrl != null).
          // Root/.daemon writes are intentionally returned to the dispatcher.
          featureLog(`[daemon-runner] worktree retained at ${worktree.path}`);
          featureLog(`[daemon-runner] retained ${item.slug} — reason: pr-open-awaiting-main`);

          // #204/#205: the durable `.docs/shipped/<slug>.md` record is NOT
          // written here — `/finish` commits it on the IMPLEMENTATION branch
          // (via `conduct shipped-record`) before the branch's final push, so
          // the human merge lands code + shipped-fact atomically (ADR
          // adr-2026-07-03-committed-shipped-record-dispatch-dedup, Decision 1).
          // If the finish flow failed to write it, dedup degrades to the
          // `.daemon/processed/` ledger marker written above.

          featureLog(`✓ ${item.slug} shipped${outcome.prUrl ? ` → ${outcome.prUrl}` : ''}`);
          await emitShipped();
          await endDispatch('complete');
          const terminalEffects = await runTerminalEffects(
            {
              ...(outcome.prUrl
                ? {
                    cleanupHaltPresentation: { prUrl: outcome.prUrl },
                    enrollWatch: { prUrl: outcome.prUrl },
                  }
                : {}),
              markProcessed: { prUrl: outcome.prUrl },
              sweep: true,
              ...(engineerSignal ? { engineerSignal } : {}),
            },
            item,
            featureLog,
            worktree,
          );
          return {
            slug: item.slug,
            status: 'done',
            prUrl: outcome.prUrl,
            costTokens: outcome.costTokens,
            ...(terminalEffects ? { terminalEffects } : {}),
          };
        }

        // False-ship case: outcome converged DONE but failed the ship-eligibility guard.
        // #337: halting ineligible outcomes prevents silent locked-up features.
        // Remove the DONE marker (the gate loop wrote it prematurely), write HALT with a
        // reason naming the contradiction, call escalateBuildFailure (best-effort — push
        // failure logs and does not disrupt), keep the worktree, teardown with keep=true,
        // and report halted.
        const reason = shipmentFailure;
        const doneMarker = join(worktree.path, '.pipeline', 'DONE');
        await rm(doneMarker, { force: true }).catch(() => {});
        await terminateFeature({
          worktreePath: worktree.path,
          projectRoot: deps.projectRoot,
          reason,
          park: false,
          log: featureLog,
          slug: item.slug,
          events: featureRun?.events,
        });

        // Escalate the false ship: push the branch and open a draft needs-remediation PR
        // (so even the failure path preserves the work on origin). Best-effort: logs any
        // error internally. Optional: if no escalateBuildFailure is present, the HALT
        // marker and kept worktree still protect the work.
        if (deps.escalateBuildFailure) {
          try {
            await deps.escalateBuildFailure({
              projectRoot: worktree.path,
              failureReason: reason,
              log: featureLog,
            });
          } catch (err) {
            featureLog(
              `[daemon-runner] escalateBuildFailure error: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }

        await deps.teardownWorktree(worktree, true);
        featureLog(`✋ ${item.slug} false-ship halted — worktree kept (${reason})`);
        await endDispatch('halted');
        const terminalEffects = await runTerminalEffects(
          { sweep: true, ...(engineerSignal ? { engineerSignal } : {}) },
          item,
          featureLog,
          worktree,
        );
        return {
          slug: item.slug,
          status: 'halted',
          reason,
          costTokens: outcome.costTokens,
          ...(terminalEffects ? { terminalEffects } : {}),
        };
      }

      if (outcome.halted) {
        await endDispatch('halted');
        await deps.teardownWorktree(worktree, true); // keep for the human
        featureLog(`✋ ${item.slug} halted — worktree kept (${outcome.reason ?? 'see .pipeline/HALT'})`);
        const terminalEffects = await runTerminalEffects(
          { sweep: true, ...(engineerSignal ? { engineerSignal } : {}) },
          item,
          featureLog,
          worktree,
        );
        return {
          slug: item.slug,
          status: 'halted',
          reason: outcome.reason,
          costTokens: outcome.costTokens,
          ...(terminalEffects ? { terminalEffects } : {}),
        };
      }

      // Loop ended without DONE or HALT — treat as an error, keep the worktree.
      const noMarkerReason = outcome.reason ?? 'loop ended without DONE or HALT marker';
      // If triage evidence is present (and it's a park outcome), preserve it in the HALT note.
      const triageEvidenceForHalt =
        outcome.triageEvidence && outcome.triageEvidence.kind === 'park' ? outcome.triageEvidence : undefined;
      await terminateFeature({
        worktreePath: worktree.path,
        projectRoot: deps.projectRoot,
        reason: noMarkerReason,
        park: false,
        log: featureLog,
        triageEvidence: triageEvidenceForHalt,
        slug: item.slug,
        events: featureRun?.events,
      });
      await deps.teardownWorktree(worktree, true);
      await endDispatch('terminated');
      const terminalEffects = await runTerminalEffects(
        { sweep: true, ...(engineerSignal ? { engineerSignal } : {}) },
        item,
        featureLog,
        worktree,
      );
      return {
        slug: item.slug,
        status: 'error',
        reason: noMarkerReason,
        costTokens: outcome.costTokens,
        ...(terminalEffects ? { terminalEffects } : {}),
      };
    } catch (err) {
      // Any thrown error (a step crash, or worktree-prep / bin/setup failing) —
      // capture it into a diagnostic `.pipeline/HALT` so the operator can see WHY
      // (the daemon log otherwise shows a bare `error`). This non-parked path remains
      // re-dispatchable once the operator clears the HALT.
      const reason = err instanceof Error ? err.message : String(err);
      const haltRoot =
        worktree?.path ?? (deps.projectRoot ? join(deps.projectRoot, '.worktrees', item.slug) : undefined);
      if (haltRoot) {
        await terminateFeature({
          worktreePath: haltRoot,
          projectRoot: deps.projectRoot,
          reason,
          park: false,
          log: featureLog,
          slug: item.slug,
          events: featureRun?.events,
        });
      }
      if (worktree) {
        await deps.teardownWorktree(worktree, true).catch(() => {});
      }
      await endDispatch?.('terminated');
      return {
        slug: item.slug,
        status: 'error',
        reason,
      };
    } finally {
      await endDispatch?.('terminated');
      await featureRun?.stop();
      if (dispatchLease) {
        const released = await dispatchLease.release();
        if (!released.ok) featureLog(`[daemon-runner] feature dispatch lease release failed: ${released.message}`);
      }
    }
  };
}

export interface TerminateFeatureOptions {
  worktreePath: string;
  reason: string;
  park: boolean;
  /** The dispatcher will write the root marker after executor settlement. */
  deferAutoPark?: boolean;
  log?: (msg: string) => void;
  triageEvidence?: unknown;
  slug?: string;
  projectRoot?: string;
  events?: ConductorEventEmitter;
}

type AutoParkWriteOutcome = 'not-requested' | 'deferred';

/**
 * Record an errored feature's diagnostic HALT. A non-parked termination leaves
 * no daemon park marker so the normal backlog scan may dispatch it again.
 */
export async function terminateFeature({
  worktreePath,
  reason,
  park,
  deferAutoPark,
  log,
  triageEvidence,
  slug,
  events,
}: TerminateFeatureOptions): Promise<void> {
  const autoParkWriteOutcome: AutoParkWriteOutcome = park && slug && deferAutoPark ? 'deferred' : 'not-requested';
  const haltReason = reason;

  const deferredAutoParkPresentation =
    autoParkWriteOutcome === 'deferred' ? deferredAutoParkHaltPresentation(slug!, 'pending') : undefined;
  const heading = deferredAutoParkPresentation?.heading ?? 'feature errored — will re-dispatch on the next scan';
  let note = `${heading}\n${haltReason}\n`;

  const triage = triageEvidence as any;
  if (triage && typeof triage === 'object' && triage.kind === 'park') {
    note += `\n──── Triage Evidence ────\n`;
    if (triage.outputTail) note += `\nOutput tail:\n${triage.outputTail}\n`;
    if (triage.quarantineRef) {
      note += `\nQuarantine ref: ${triage.quarantineRef}\n`;
    } else if (
      triage.contractOutcome === 'provider-failure' &&
      triage.treeUnchangedSinceDispatch?.before === triage.treeUnchangedSinceDispatch?.after
    ) {
      note += `\nNo repair state was preserved because none was produced; the tree is unchanged since dispatch (${triage.treeUnchangedSinceDispatch.after}).\n`;
    } else if (triage.contractOutcome === 'preservation-failed') {
      note += `\nNo quarantine ref was created because preserving the attempted repair failed. The attempted state was not restored and remains in the worktree on the feature branch; inspect and clear it before unparking.\n`;
    } else {
      note += `\nNo quarantine ref exists (clean-HEAD case)\n`;
    }
    if (triage.contractOutcome) note += `\nContract outcome: ${triage.contractOutcome}\n`;
    if (Array.isArray(triage.preservedPaths) && triage.preservedPaths.length > 0) {
      note += `\nDirty paths after fix-session:\n${triage.preservedPaths.map((p: string) => `  - ${p}`).join('\n')}\n`;
    }
  }

  const resumeProcedure = deferredAutoParkPresentation
    ? deferredAutoParkPresentation.resumeProcedure
    : `  1. Fix the cause of the error above (project setup / config / environment / a crashed step).\n` +
      `  2. rm .pipeline/HALT\n` +
      `  3. Re-queue the feature (restart the daemon if it was excluded this run).\n`;
  note += `\nResume procedure:\n` + resumeProcedure;
  const markerWrite = await writeHaltMarker(worktreePath, note, 'needs-human', events);
  if (markerWrite.status === 'failed') {
    log?.(
      `[daemon-runner] unrecoverable-state: HALT marker write failed for ${slug ?? worktreePath}: ${markerWrite.reason}`,
    );
    return;
  }
  if (markerWrite.status === 'partial') {
    log?.(
      `[daemon-runner] unrecoverable-state: HALT was written for ${slug ?? worktreePath}, but HALT.class write failed at ${markerWrite.path}: ${markerWrite.reason}`,
    );
    await readFile(markerWrite.writtenPath, 'utf-8')
      .then((body) => {
        if (body !== note) throw new Error('HALT marker verification failed after HALT.class write failure');
      })
      .catch((err) => {
        log?.(
          `[daemon-runner] unrecoverable-state: written HALT verification failed for ${slug ?? worktreePath}: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    await readFile(markerWrite.path, 'utf-8')
      .then(() => {
        throw new Error('HALT.class unexpectedly exists after its write failure');
      })
      .catch((err) => {
        log?.(
          `[daemon-runner] unrecoverable-state: HALT.class failure path verified for ${slug ?? worktreePath}: ${markerWrite.path} (${err instanceof Error ? err.message : String(err)})`,
        );
      });
    return;
  }
  await Promise.all([
    readFile(join(worktreePath, '.pipeline', 'HALT'), 'utf-8'),
    readFile(join(worktreePath, '.pipeline', 'HALT.class'), 'utf-8'),
  ])
    .then(([body, haltClass]) => {
      if (body !== note || haltClass !== 'needs-human') throw new Error('marker verification failed');
    })
    .catch((err) => {
      log?.(
        `[daemon-runner] unrecoverable-state: HALT marker write failed for ${slug ?? worktreePath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
}

/**
 * Capture the engineer-signal terminal effect for a completed daemon feature.
 * Maps the worktree outcome to the signal's `FeatureOutcome` shape and reads
 * the worktree's `.pipeline/events.jsonl` content BEFORE any teardown, so the
 * dispatcher can perform the cross-project engineer-store write after
 * collection (adr-2026-08-27 decision 1). Read failures degrade to empty
 * content — the signal assembles from the outcome alone; this never throws.
 */
async function captureEngineerSignal(
  worktree: FeatureWorktree,
  item: BacklogItem,
  outcome: WorktreeOutcome,
): Promise<NonNullable<import('./feature-executor.js').FeatureTerminalEffects['engineerSignal']>> {
  let eventsContent = '';
  try {
    eventsContent = await readFile(join(worktree.path, '.pipeline', 'events.jsonl'), 'utf-8');
  } catch {
    // Missing/unreadable log → the signal assembles from the outcome alone.
  }
  return {
    outcome: {
      slug: item.slug,
      status: outcome.done ? 'done' : outcome.halted ? 'halted' : 'error',
      reason: outcome.reason,
      prUrl: outcome.prUrl,
      costTokens: outcome.costTokens,
    },
    eventsContent,
  };
}
