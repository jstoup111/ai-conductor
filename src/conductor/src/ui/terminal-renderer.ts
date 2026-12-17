import chalk from 'chalk';
import { CODEX_DISPLAY_NAME } from '../execution/provider-catalog.js';
import ora, { type Ora } from 'ora';
import type { ConductorEvent, ConductState, StepDefinition, StepName } from '../types/index.js';
import type { StateResult } from '../types/state.js';
import { formatDashboardSnapshot } from './dashboard-text.js';
import { buildDashboardSnapshot, type ArtifactsByStep } from './dashboard-snapshot.js';
import type { DashboardSnapshot, UIRenderer, ViewMode } from './types.js';
import { buildArtifactResolutionContext, getArtifactStatus, STEP_ARTIFACT_GLOBS } from '../engine/artifacts.js';
import { createLiveRegion, type LiveRegion } from './live-region.js';
import { formatProgressDelta, formatRetryCounter, displayBuildPosition } from '../engine/format-retry-line.js';
import { formatFeatureUsageTotal } from '../execution/provider-diagnostics.js';
import { describeShipValidatorHandoff, formatSessionOccurrence, renderedEventTypes } from '../engine/event-sinks.js';
import { resolveExecutionIdentity } from '../engine/execution-identity.js';
import {
  formatGithubCredentialFallback,
  formatGithubOperationRefusal,
  formatGithubOperationTarget,
} from '../engine/github-operations.js';
import { formatProviderStartLine } from './provider-start-line.js';

export interface TerminalRendererOptions {
  stateFilePath: string;
  featureDesc?: string;
  steps: StepDefinition[];
  readStateFn: (path: string) => Promise<StateResult<ConductState>>;
  notifyFn?: (title: string, message: string) => Promise<void>;
  /**
   * Project root for artifact discovery. When set, the dashboard shows each
   * artifact-producing step's files (or ✗ missing).
   */
  projectRoot?: string;
  /**
   * Optional preconstructed live region. Defaults to a TTY-backed region
   * writing to process.stdout. Tests can inject a non-TTY region.
   */
  liveRegion?: LiveRegion;
  /** How to lay out the dashboard. Defaults to 'full'. */
  viewMode?: ViewMode;
  /** Max lines to show in the post-step log tail. 0 disables. Default 20. */
  tailLines?: number;
}

/**
 * UIRenderer implementation that draws the dashboard into a sticky live region.
 * Transient messages (step started / failed) go above the region as log lines;
 * the region is cleared during interactive step execution so the subprocess
 * can use the terminal cleanly.
 */
export class TerminalRenderer implements UIRenderer {
  readonly name = 'terminal';

  private readonly stateFilePath: string;
  private readonly featureDesc: string | undefined;
  private readonly steps: StepDefinition[];
  private readonly readStateFn: (path: string) => Promise<StateResult<ConductState>>;
  private readonly notifyFn: ((title: string, message: string) => Promise<void>) | undefined;
  private readonly projectRoot: string | undefined;
  private readonly region: LiveRegion;
  private readonly viewMode: ViewMode;
  private readonly tailLines: number;

  private currentStep: DashboardSnapshot['currentStep'];
  private lastStepTail: DashboardSnapshot['lastStepTail'];
  private spinner: Ora | null = null;
  private readonly fallbackEventTypes: Set<ConductorEvent['type']>;

  constructor(opts: TerminalRendererOptions) {
    this.stateFilePath = opts.stateFilePath;
    this.featureDesc = opts.featureDesc;
    this.steps = opts.steps;
    this.readStateFn = opts.readStateFn;
    this.notifyFn = opts.notifyFn;
    this.projectRoot = opts.projectRoot;
    this.region = opts.liveRegion ?? createLiveRegion();
    this.viewMode = opts.viewMode ?? 'full';
    this.tailLines = opts.tailLines ?? 20;
    this.fallbackEventTypes = new Set(renderedEventTypes().filter((type) => !DEDICATED_EVENT_TYPES.has(type)));
  }

  private stopSpinner(): void {
    if (this.spinner) {
      this.spinner.stop();
      this.spinner = null;
    }
  }

  private notify(title: string, message: string): void {
    if (this.notifyFn) this.notifyFn(title, message).catch(() => {});
  }

  private async collectArtifacts(): Promise<ArtifactsByStep | undefined> {
    if (!this.projectRoot) return undefined;
    const out: ArtifactsByStep = {};
    const context = await buildArtifactResolutionContext(this.projectRoot, {
      featureDesc: this.featureDesc,
    });
    for (const step of this.steps) {
      const globs = STEP_ARTIFACT_GLOBS[step.name];
      if (!globs || globs.length === 0) continue;
      out[step.name as StepName] = await getArtifactStatus(this.projectRoot, step.name, context);
    }
    return out;
  }

  private async renderDashboard(): Promise<void> {
    const stateResult = await this.readStateFn(this.stateFilePath);
    const state: ConductState = stateResult.ok ? stateResult.value : {};
    const artifacts = await this.collectArtifacts();
    const base = buildDashboardSnapshot(state, this.steps, this.featureDesc, artifacts);
    const snapshot: DashboardSnapshot = { ...base, currentStep: this.currentStep, lastStepTail: this.lastStepTail };
    const lines = formatDashboardSnapshot(snapshot, { viewMode: this.viewMode, tailLines: this.tailLines });
    this.region.update(lines);
  }

  private renderedExecutionSubject(event: ConductorEvent, legacyStep: string): string {
    return (
      resolveExecutionIdentity({
        scope: {
          featureId: this.featureDesc ?? this.stateFilePath,
          runId: 'terminal-renderer',
        },
        legacyStep,
        executionContext: 'executionContext' in event ? event.executionContext : undefined,
      })?.subjectLabel ?? legacyStep
    );
  }

  async handle(event: ConductorEvent): Promise<void> {
    // Any event other than rate_limit itself means we're unblocked — stop
    // the countdown spinner if one is running.
    if (event.type !== 'rate_limit' && this.spinner) {
      this.stopSpinner();
    }

    switch (event.type) {
      case 'step_started': {
        const def = this.steps.find((s) => s.name === event.step);
        const subject = this.renderedExecutionSubject(event, event.step);
        const label = subject === event.step ? (def?.label ?? event.step) : subject;
        this.currentStep = {
          name: event.step,
          label,
          startedAtMs: Date.now(),
        };
        this.region.log(`  ${chalk.cyan('▶')} ${label} ${chalk.dim('— running...')}`);
        this.region.suspend();
        break;
      }

      case 'step_completed':
        this.currentStep = undefined;
        if (event.tail && event.tail.length > 0) {
          this.lastStepTail = { step: event.step, lines: event.tail };
        }
        this.region.resume();
        if (event.step === 'build' && event.treeBefore !== undefined && event.treeAfter !== undefined) {
          const treeAnnotation =
            event.treeBefore === null || event.treeAfter === null
              ? 'tree unknown'
              : event.treeBefore === event.treeAfter
                ? `tree ${event.treeAfter.slice(0, 7)} unchanged`
                : `tree ${event.treeBefore.slice(0, 7)}..${event.treeAfter.slice(0, 7)}`;
          this.region.log(`  ${chalk.green('✓')} build ${chalk.green(event.status)} (${treeAnnotation})`);
        }
        await this.renderDashboard();
        this.notify('Conductor', `Step completed: ${event.step}`);
        break;

      case 'step_failed':
        this.currentStep = undefined;
        this.region.resume();
        this.region.log('');
        this.region.log(chalk.bold.red('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
        this.region.log(chalk.bold.red(`  ✗ STEP FAILED: ${this.renderedExecutionSubject(event, event.step)}`));
        this.region.log(chalk.bold.red('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
        if (event.error) {
          this.region.log(chalk.red('  Error output:'));
          for (const line of event.error.split('\n')) this.region.log(chalk.red(`    ${line}`));
        }
        this.region.log('');
        await this.renderDashboard();
        this.notify('Conductor', `Step failed: ${event.step}`);
        break;

      case 'step_interrupted':
        this.currentStep = undefined;
        this.region.resume();
        this.region.log(
          chalk.yellow(`  ⏸ STEP INTERRUPTED: ${this.renderedExecutionSubject(event, event.step)} — ${event.reason}`),
        );
        await this.renderDashboard();
        break;

      case 'step_refused':
        this.region.resume();
        this.region.log('');
        this.region.log(chalk.bold.yellow('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
        this.region.log(chalk.bold.yellow(`  ✋ STEP REFUSED: ${this.renderedExecutionSubject(event, event.step)}`));
        this.region.log(chalk.bold.yellow('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
        this.region.log(chalk.yellow(`  ${event.kind}: ${event.reason}`));
        this.region.log('');
        break;

      case 'github_operation_refused':
        this.region.log(chalk.yellow(`  ✋ ${formatGithubOperationRefusal(event)}`));
        break;

      case 'github_operation_failed':
        this.region.log(
          chalk.red(
            `  ✗ GitHub operation failed: ${event.operation} on ${formatGithubOperationTarget(event.target)} — ${event.error}`,
          ),
        );
        break;

      case 'session_command_refused':
        this.region.log(chalk.yellow(`  ✋ ${formatSessionOccurrence(event)}`));
        break;

      case 'github_bypass_attempt':
      case 'github_bypass_result':
      case 'github_possible_bypass':
      case 'session_event_delivery_diagnostic':
        this.region.log(chalk.yellow(`  ⚠ ${formatSessionOccurrence(event)}`));
        break;

      case 'github_write_credential_fallback':
        this.region.log(chalk.yellow(`  ↻ ${formatGithubCredentialFallback(event)}`));
        break;

      case 'step_retry': {
        const delta = formatProgressDelta(event.resolvedBefore, event.resolvedAfter);
        this.region.log(
          chalk.yellow(
            `  ↻ ${this.renderedExecutionSubject(event, event.step)} — retry ${formatRetryCounter(event.attempt, event.maxAttempts, event.progressAttempt, event.progressAttemptCeiling)}: ${event.reason}${delta ? ' ' + delta : ''}`,
          ),
        );
        break;
      }

      case 'feature_usage_total':
        this.region.log(chalk.dim(`  ${formatFeatureUsageTotal(event)}`));
        break;

      case 'test_suite_verification':
        if (event.executionSummary) {
          this.region.log(
            chalk.dim(
              `  · test suite ${event.executionSummary.attemptedEntryCount}/${event.executionSummary.plannedEntryCount}: ${event.executionSummary.entries.map((entry) => `#${entry.index + 1} ${entry.result} (${entry.durationMs}ms)`).join(', ')}`,
            ),
          );
        }
        break;

      case 'provider_fallback':
        this.region.log(
          chalk.bold.yellow(
            `  ⚠ PROVIDER FALLBACK: ${event.step} — ${event.failedProvider} unavailable (${event.reason}); trying ${event.nextProvider}`,
          ),
        );
        break;

      case 'ship_validator_fallback':
        this.region.log(
          chalk.bold.yellow(`  ⚠ SHIP VALIDATOR FALLBACK: ${event.step} — ${event.provider}: ${event.reason}`),
        );
        break;

      case 'ship_validator_handoff':
        this.region.log(chalk.yellow(`  ${describeShipValidatorHandoff(event)}`));
        break;

      case 'session_policy':
        this.region.log(chalk.yellow(`  ⟳  ${event.step}: ${event.provider} session policy — ${event.reason}`));
        break;

      case 'provider_attempt_started':
        this.region.log(formatProviderStartLine(event));
        break;

      case 'rate_limit': {
        const mins = Math.ceil(event.waitSeconds / 60);
        this.stopSpinner();
        this.region.suspend();
        this.spinner = ora(chalk.yellow(`Rate limited — resuming in ~${mins}m (${event.waitSeconds}s)`)).start();
        this.notify('Conductor', `Rate limited — resuming in ~${mins}m`);
        break;
      }

      case 'session_reset':
        this.region.log(chalk.yellow(`  ⟳  Session reset: ${event.reason}`));
        break;

      case 'credentials_park_progress':
        this.region.log(
          chalk.yellow(
            event.degradation === 'probe-failure'
              ? `  ${CODEX_DISPLAY_NAME} ${event.source} credentials: ${event.readiness} (${event.degradation}: ${event.probeFailureKind}${event.parserRejection === undefined ? '' : `, parser-rejection: ${event.parserRejection}`}); waiting ${event.elapsedSeconds}s, next disposition: ${event.nextDisposition}`
              : `  ${CODEX_DISPLAY_NAME} ${event.source} credentials: ${event.readiness} (${event.degradation}); waiting ${event.elapsedSeconds}s, next check in ${event.nextProbeDelaySeconds}s`,
          ),
        );
        break;

      case 'tier_skip':
      case 'config_skip':
      case 'gate_blocked':
        this.currentStep = undefined;
        await this.renderDashboard();
        break;

      case 'feature_complete': {
        this.currentStep = undefined;
        await this.renderDashboard();
        const title = event.featureDesc ? `   FEATURE COMPLETE: ${event.featureDesc}   ` : '   FEATURE COMPLETE   ';
        // Pad both sides of the title bar to a fixed minimum so the banner
        // is unmistakable even on a long terminal.
        const minWidth = Math.max(title.length, 44);
        const bar = ' '.repeat(minWidth);
        const padded = title.padEnd(minWidth, ' ');
        const lines = [
          '',
          chalk.bold.bgGreen.black(bar),
          chalk.bold.bgGreen.black(padded),
          chalk.bold.bgGreen.black(bar),
          '',
          chalk.green(
            event.prUrl ? `  PR: ${event.prUrl}` : '  No PR (chosen outcome was merge-local / keep / discard).',
          ),
          chalk.dim('  All 14 steps verified. Re-run with --fresh to start a new feature.'),
          '',
        ];
        this.region.log(lines.join('\n'));
        this.notify('Conductor', event.featureDesc ? `Feature complete: ${event.featureDesc}` : 'Pipeline complete!');
        break;
      }

      case 'dashboard_refresh':
        await this.renderDashboard();
        break;

      case 'checkpoint_reached':
        this.region.log(chalk.dim(`\n── Checkpoint: ${event.step} complete ──`));
        break;

      case 'renderer_error':
        // Log renderer errors as warnings — don't crash the pipeline.
        this.region.log(chalk.yellow(`  ⚠ Renderer error [${event.rendererName}]: ${event.error}`));
        break;
      case 'pipeline_tail_diagnostic': {
        const offset = event.byteOffset === undefined ? '' : ` at byte ${event.byteOffset}`;
        this.region.log(chalk.yellow(`  ⚠ Pipeline tail ${event.reason}: ${event.path}${offset}`));
        break;
      }
      case 'when_skip': {
        this.currentStep = undefined;
        const undefinedNote = event.undefinedKey ? chalk.dim(` (key "${event.undefinedKey}" undefined → false)`) : '';
        this.region.log(chalk.dim(`  ⊘ ${event.step} skipped — when: ${event.expression}${undefinedNote}`));
        await this.renderDashboard();
        break;
      }
      case 'parallel_started':
        this.region.log(chalk.cyan(`  ⇶ ${event.step} — parallel [${event.branches.join(', ')}] started`));
        break;
      case 'parallel_completed':
        this.currentStep = undefined;
        this.region.log(chalk.green(`  ✓ ${event.step} — parallel [${event.branches.join(', ')}] completed`));
        await this.renderDashboard();
        break;
      case 'parallel_failure':
        this.region.log(chalk.red(`  ✗ ${event.step} — branch "${event.branch}" failed: ${event.error}`));
        break;
      case 'build_progress': {
        const task = event.currentTaskId
          ? ` — ${event.currentTaskId}${event.currentTaskName ? ` ${event.currentTaskName}` : ''}`
          : '';
        const resolved = displayBuildPosition(
          event.resolved,
          event.total,
          Boolean(event.currentTaskId || event.currentTaskName),
        );
        this.region.log(chalk.cyan(`  ⠿ ${event.step} — progress ${resolved}/${event.total}${task}`));
        break;
      }
      case 'unattributed_progress': {
        const before = event.headBefore?.slice(0, 12) ?? '(none)';
        const after = event.headAfter?.slice(0, 12) ?? '(none)';
        this.region.log(
          chalk.dim(
            `  · ${event.step} — unattributed progress on attempt ${event.attempt}: ${event.resolvedCount} resolved (${before} → ${after})`,
          ),
        );
        break;
      }
      case 'build_no_progress': {
        const task = event.currentTaskId ? ` — stuck on ${event.currentTaskId}` : '';
        const resolved = displayBuildPosition(event.resolved, event.total, Boolean(event.currentTaskId));
        this.region.log(
          chalk.yellow(
            `  ⚠ ${event.step} — no progress for ${event.quietMinutes}m (${resolved}/${event.total})${task}`,
          ),
        );
        break;
      }
      case 'build_active_stall': {
        const resolved = displayBuildPosition(event.resolved, event.total, false);
        this.region.log(
          chalk.yellow(
            `  ⚠ ${event.step} — active without movement for ${event.minutes}m (${resolved}/${event.total}); action ${event.action}`,
          ),
        );
        break;
      }
      case 'build_stall':
        this.region.log(
          chalk.bold.red(
            `  ⛔ ${event.step} — build stalled (${event.reason}): ${event.resolvedBefore}→${event.resolvedAfter} resolved`,
          ),
        );
        break;
      case 'gate_verdict':
        if (!event.satisfied) {
          this.region.log(chalk.dim(`  gate ${event.step}: unsatisfied${event.reason ? ` — ${event.reason}` : ''}`));
        }
        break;
      case 'kickback':
        this.region.log(
          chalk.yellow(
            `  ↩ kickback: ${event.from} re-opened ${event.to}${event.evidence ? ` — ${event.evidence}` : ''} (×${event.count})`,
          ),
        );
        break;
      case 'loop_halt':
        this.region.log(chalk.red(`  ✋ loop halted: ${event.reason}`));
        break;
      case 'halt_marker_write_failed':
        this.region.log(chalk.red(`  ✋ halt marker write failed: ${event.path} — ${event.reason}`));
        break;
      case 'loop_converged':
        this.region.log(chalk.green('  ✓ gate loop converged'));
        break;
      default:
        if (this.fallbackEventTypes.has(event.type)) {
          const step = 'step' in event && event.step ? ` — ${event.step}` : '';
          this.region.log(chalk.dim(`  · ${event.type}${step}`));
        }
        break;
    }
  }

  async stop(): Promise<void> {
    this.stopSpinner();
    this.region.clear();
  }
}

const DEDICATED_EVENT_TYPES = new Set<ConductorEvent['type']>([
  'step_started',
  'step_completed',
  'step_failed',
  'step_interrupted',
  'github_operation_refused',
  'github_operation_failed',
  'github_write_credential_fallback',
  'session_command_refused',
  'github_bypass_attempt',
  'github_bypass_result',
  'github_possible_bypass',
  'session_event_delivery_diagnostic',
  'step_retry',
  'feature_usage_total',
  'test_suite_verification',
  'provider_fallback',
  'ship_validator_fallback',
  'ship_validator_handoff',
  'session_policy',
  'provider_attempt_started',
  'rate_limit',
  'session_reset',
  'credentials_park_progress',
  'tier_skip',
  'config_skip',
  'gate_blocked',
  'feature_complete',
  'dashboard_refresh',
  'checkpoint_reached',
  'renderer_error',
  'pipeline_tail_diagnostic',
  'when_skip',
  'parallel_started',
  'parallel_completed',
  'parallel_failure',
  'build_progress',
  'unattributed_progress',
  'build_no_progress',
  'build_active_stall',
  'build_stall',
  'gate_verdict',
  'kickback',
  'loop_halt',
  'halt_marker_write_failed',
  'loop_converged',
]);
