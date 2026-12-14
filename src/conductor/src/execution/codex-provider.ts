import { execa, type Options as ExecaOptions, type ResultPromise } from 'execa';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { copySelectedCodexLogin } from './codex-self-host-auth.js';
import type {
  AuthenticationReadiness,
  AuthenticationSource,
  CodexProbeFailure,
  InvokeOptions,
  InvokeResult,
  LLMProvider,
  SelfHostAuthContext,
  SelfHostAuthPreparation,
  TokenUsage,
  DispatchGitGuard,
} from './llm-provider.js';
import { applyRateCard, loadRateCard, type RateCardLoader } from './rate-card.js';
import { withholdCost } from './token-usage.js';
import {
  epochAnchoredMonotonicClock,
  observeInterval,
  type IntervalClock,
  type ObservedInterval,
} from './observed-interval.js';
import {
  deriveProviderExitFacts,
  formatProviderExitFacts,
  summarizeProviderDiagnostic,
} from './provider-diagnostics.js';
import { enforceFreshSessionOptions } from './fresh-session.js';
import { scrubTmuxEnvironment } from './tmux-environment.js';
import { withGitGuardPath } from './child-environment.js';
import { withDaemonSessionMarker } from './daemon-session.js';
import { composeManagedSessionEnvironment } from './managed-session-context.js';
import { composePreparedManagedSessionEnvironment } from './managed-session-preparation.js';
import { rateLimitDurationUnitAlternation, scaleRateLimitDurationSeconds } from './rate-limit-duration.js';
import { validateSpawnPermit } from './spawn-permit.js';
import { writeScratchSchema } from './scratch-schema.js';
import { fromCodexStrictResult, toCodexStrictSchema } from './codex-strict-schema.js';
import { ProviderStreamAssembler } from './provider-stream.js';
import { buildCodexReadOnlyProducerRootPolicyArgs } from './build-review-read-only-capability.js';
import { CODEX_DISPLAY_NAME } from './provider-catalog-identities.js';
import type { ProviderModelCatalogParseResult } from './provider-catalog.js';

function codexDisplayName(): string {
  return CODEX_DISPLAY_NAME;
}

/** Parse Codex's debug model catalog into API-dispatchable visible model ids. */
export function parseCodexModelListing(stdout: string): ProviderModelCatalogParseResult {
  const firstLine = stdout.split(/\r?\n/, 1)[0] ?? '';
  let parsed: unknown;

  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { kind: 'unparseable', firstLine };
  }

  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as { models?: unknown }).models)) {
    return { kind: 'unparseable', firstLine };
  }

  const modelIds = (parsed as { models: unknown[] }).models.flatMap((model) => {
    if (typeof model !== 'object' || model === null) return [];
    const {
      slug,
      visibility,
      supported_in_api: supportedInApi,
    } = model as {
      slug?: unknown;
      visibility?: unknown;
      supported_in_api?: unknown;
    };
    return typeof slug === 'string' && visibility === 'list' && supportedInApi === true ? [slug] : [];
  });

  return { kind: 'parsed', modelIds };
}

function abortedInvocationResult(): InvokeResult {
  return {
    success: false,
    output: `${codexDisplayName()} invocation aborted.`,
    exitCode: 1,
  };
}

// These are deliberately Codex-specific rather than reusing Claude's error
// vocabulary. The CLIs report different messages for the same failure class.
export const CODEX_AUTH_FAILURE_RE =
  /not logged in|please (?:log in|run codex login)|authentication required|unauthorized|invalid api key|api error:\s*401/i;
export const CODEX_RATE_LIMIT_RE = /rate limit|too many requests|\b429\b|capacity exceeded/i;
// A hard usage-cap exhaustion recovers on the plan's usage window, not on a
// throttle backoff. It keeps rate-limit retry coordination (no budget burn)
// but waits on an hour-scale default and is reported as usage exhaustion.
export const CODEX_USAGE_EXHAUSTED_RE =
  /usage limit|quota exceeded|exhausted [^\n]{0,40}usage|usage [^\n]{0,40}exhausted/i;
export const CODEX_MODEL_UNAVAILABLE_RE =
  /(?:requested |selected )?model .{0,80}(?:not found|unavailable|not available|unsupported|not supported)|unknown model|model not found|do not have access to (?:the )?model/i;
export const CODEX_PERMISSION_DECISION_RE =
  /(?:permission|approval|review).{0,80}(?:denied|unavailable|rejected|cancel(?:led|ed)|timed out|timeout|unknown result|failed to (?:produce|return) (?:an? )?decision|indeterminate|no decision)/i;

/**
 * Codex's own tool sandbox could not CREATE a process for a shell tool call.
 *
 * This is deliberately structural rather than prose matching: both markers are
 * emitted together by Codex's tool router, and together they mean the exec was
 * never created at all. That is distinct from a command that ran and failed,
 * and distinct from an approval-policy rejection of a command Codex could
 * otherwise have spawned — neither of those carries the `CreateProcess` frame.
 *
 * It matters because such a run still exits 0 and still emits a confident final
 * answer. A judge that could not run `git diff` returning "no findings" is a
 * silently degraded reviewer, which is worse than a loud failure.
 */
function countToolProcessCreationFailures(output: string): number {
  return output
    .split('\n')
    .filter((line) => line.includes('exec_command failed for') && line.includes('CreateProcess {')).length;
}

function toolProcessCreationFailureMessage(failures: number): string {
  return (
    `${codexDisplayName()} could not create a process for ${failures} shell tool call${failures === 1 ? '' : 's'} ` +
    '(its tool router reported `exec_command failed ... CreateProcess`). The dispatch had no working ' +
    'command execution, so its answer is not evidence-backed and is not reported as a success. ' +
    `Recovery action: verify this host lets ${codexDisplayName()}'s sandbox create a process (bubblewrap / ` +
    'unprivileged user namespaces), then retry.'
  );
}

interface CodexJsonEvent {
  type?: string;
  item?: { type?: string; text?: string; content?: Array<{ text?: string }> };
  usage?: Record<string, unknown>;
}

interface SelectedAuthentication {
  source: AuthenticationSource;
  apiKey?: string;
}

interface DoctorCommandResult {
  stdout?: unknown;
  stderr?: unknown;
  exitCode?: number | null;
  failed?: boolean;
  timedOut?: boolean;
  code?: unknown;
  signal?: unknown;
}

type DoctorEvidence =
  | {
      kind: 'documented';
      state: Exclude<AuthenticationReadiness['state'], 'probe-failed'>;
      unrelatedHealth?: AuthenticationReadiness['unrelatedHealth'];
      facts: CodexProbeFailure['facts'];
    }
  | {
      kind: 'legacy';
      source: AuthenticationSource;
      configured: boolean;
      authenticated: boolean;
      rejected?: boolean;
      facts: CodexProbeFailure['facts'];
    };

type ParsedDoctorEvidence =
  { kind: 'evidence'; evidence: DoctorEvidence } | { kind: 'rejected'; probeFailure: CodexProbeFailure };

export interface CodexDoctorRunnerOptions {
  reject: false;
  timeout: number;
  stdout: 'pipe';
  stderr: 'pipe';
  env?: Record<string, string>;
}

/** A narrow injectable boundary for captured, non-mutating Codex readiness checks. */
export type CodexDoctorRunner = (
  command: 'codex',
  args: readonly ['doctor', '--json', '--summary'],
  options: CodexDoctorRunnerOptions,
) => Promise<DoctorCommandResult>;

const DEFAULT_CODEX_DOCTOR_TIMEOUT_MS = 10_000;

const defaultCodexDoctorRunner: CodexDoctorRunner = async (command, args, options) =>
  execa(command, args, options) as Promise<DoctorCommandResult>;

type CodexSubprocessFactory = (file: string, args: readonly string[], options: ExecaOptions) => ResultPromise;

/** Extract the final agent message and optional usage from Codex JSONL output. */
export function parseCodexJsonl(stdout: string): {
  output: string;
  tokenUsage?: TokenUsage;
  hasTerminalResult: boolean;
  /**
   * A turn started (or failed) without a `turn.completed` record. Codex reports
   * usage only on `turn.completed`, so that turn's spend is unseen: the
   * completed turns' tokens are kept, but the dispatch is left unpriced.
   */
  hasUnsettledTurn: boolean;
} {
  let output: string | undefined;
  let tokenUsage: TokenUsage | undefined;
  let hasTerminalResult = false;
  let turnsStarted = 0;
  let turnsCompleted = 0;
  let turnFailed = false;

  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as CodexJsonEvent;
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
        const text = event.item.text ?? event.item.content?.map((part) => part.text ?? '').join('');
        if (text) output = text;
      }
      if (event.type === 'turn.started') turnsStarted += 1;
      if (event.type === 'turn.failed') turnFailed = true;
      if (event.type === 'turn.completed') {
        hasTerminalResult = true;
        turnsCompleted += 1;
      }
      if (event.type === 'turn.completed' && event.usage) {
        const input = event.usage.input_tokens;
        const outputTokens = event.usage.output_tokens;
        if (
          typeof input === 'number' &&
          Number.isFinite(input) &&
          typeof outputTokens === 'number' &&
          Number.isFinite(outputTokens)
        ) {
          tokenUsage ??= { input: 0, output: 0, numTurns: 0 };
          const cached = event.usage.cached_input_tokens;
          // Codex's `input_tokens` INCLUDES `cached_input_tokens` (OpenAI
          // semantics), while Claude's `input_tokens` excludes its cache
          // fields (Anthropic semantics). TokenUsage.input is fresh-only, so
          // subtract the cached share here; `cacheRead` keeps the cached
          // volume. Without this a cache-heavy agentic run reports its
          // ~100k context times every internal tool-call round trip as
          // "input" — a 1.5M figure for a ~117k-fresh remediate dispatch.
          const cachedShare = typeof cached === 'number' && Number.isFinite(cached) ? Math.min(cached, input) : 0;
          tokenUsage.input += input - cachedShare;
          tokenUsage.output += outputTokens;
          tokenUsage.numTurns = (tokenUsage.numTurns ?? 0) + 1;
          if (typeof cached === 'number' && Number.isFinite(cached)) {
            tokenUsage.cacheRead = (tokenUsage.cacheRead ?? 0) + cached;
          }
          const cacheCreation = event.usage.cache_write_input_tokens;
          if (typeof cacheCreation === 'number' && Number.isFinite(cacheCreation)) {
            tokenUsage.cacheCreation = (tokenUsage.cacheCreation ?? 0) + cacheCreation;
          }
          const reasoningOutput = event.usage.reasoning_output_tokens;
          if (typeof reasoningOutput === 'number' && Number.isFinite(reasoningOutput)) {
            tokenUsage.reasoningOutput = (tokenUsage.reasoningOutput ?? 0) + reasoningOutput;
          }
        }
      }
    } catch {
      // A non-JSON diagnostic can appear alongside JSONL. Keep parsing and use
      // the full stdout as a fallback below so diagnostics are never lost.
    }
  }

  const hasUnsettledTurn = turnFailed || turnsStarted > turnsCompleted;
  return {
    output: output ?? stdout,
    tokenUsage,
    hasTerminalResult,
    hasUnsettledTurn,
  };
}

function accumulateTokenUsage(current: TokenUsage | undefined, observed: TokenUsage): TokenUsage {
  const total = current ?? { input: 0, output: 0 };
  total.input += observed.input;
  total.output += observed.output;
  for (const field of ['reasoningOutput', 'cacheRead', 'cacheCreation', 'numTurns', 'durationMs'] as const) {
    if (observed[field] !== undefined) total[field] = (total[field] ?? 0) + observed[field];
  }
  if (observed.costUsd !== undefined) total.costUsd = (total.costUsd ?? 0) + observed.costUsd;
  if (observed.costSource !== undefined) total.costSource = observed.costSource;
  return total;
}

function parseWaitSeconds(output: string, fallbackSeconds = 300): number {
  const match = output.match(
    new RegExp(`(?:retry|try again)\\s*(?:after|in)?\\s*(\\d+)\\s*(${rateLimitDurationUnitAlternation})\\b`, 'i'),
  );
  return match ? (scaleRateLimitDurationSeconds(Number(match[1]), match[2]) ?? fallbackSeconds) : fallbackSeconds;
}

export class CodexProvider implements LLMProvider {
  readonly supportsSessionResume = false;
  readonly lifecycleCapability = { synchronousSpawnPermit: true } as const;
  readonly nativeSchemaCapability = { nativeOutputSchema: true } as const;
  readonly systemPromptCapability = { deliversSystemPrompt: true } as const;

  private readonly authentication: SelectedAuthentication;
  private readonly executable: string;
  private readonly cachedLoginSource: string;

  constructor(
    private readonly dispatchGitGuard: DispatchGitGuard,
    private readonly runDoctor: CodexDoctorRunner = defaultCodexDoctorRunner,
    executable = 'codex',
    private readonly intervalClock: IntervalClock = epochAnchoredMonotonicClock,
    private readonly subprocessFactory: CodexSubprocessFactory = execa,
    private readonly doctorTimeoutMs = DEFAULT_CODEX_DOCTOR_TIMEOUT_MS,
    /**
     * Per-model token prices for cost accounting. Codex reports token counts
     * but no money, so without this every codex dispatch stays
     * `cost-unmetered` and contributes $0 to the feature rollup. Injected so
     * tests can supply a card without touching the filesystem.
     */
    private readonly loadRates: RateCardLoader = loadRateCard,
  ) {
    this.authentication = this.selectAuthentication();
    this.executable = executable;
    this.cachedLoginSource = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json');
  }

  async resolveSelfHostExecutable(): Promise<string> {
    return this.executable;
  }

  async prepareSelfHostAuth(context: SelfHostAuthContext): Promise<SelfHostAuthPreparation> {
    if (!this.authentication.apiKey) {
      await copySelectedCodexLogin({ source: this.cachedLoginSource, homeDir: context.homeDir });
    }
    return {
      ...(this.authentication.apiKey ? { env: { CODEX_API_KEY: this.authentication.apiKey } } : {}),
      args: [],
    };
  }

  async readiness(spawnPermit?: InvokeOptions['spawnPermit']): Promise<AuthenticationReadiness> {
    this.assertSpawnPermitted(spawnPermit, 'preparation');
    const authentication = this.authentication;
    try {
      const result = await this.runDoctor('codex', ['doctor', '--json', '--summary'], {
        reject: false,
        timeout: this.doctorTimeoutMs,
        stdout: 'pipe',
        stderr: 'pipe',
        env: authentication.apiKey ? { CODEX_API_KEY: authentication.apiKey } : undefined,
      });
      if (this.isProvenDoctorExecutionFailure(result)) {
        return this.executionProbeFailedReadiness(authentication.source, result);
      }
      return this.classifyReadiness(result, authentication);
    } catch (error) {
      return this.executionProbeFailedReadiness(authentication.source, error);
    }
  }

  async invoke(options: InvokeOptions): Promise<InvokeResult> {
    // Boundary enforcement: session reuse was removed by design — a fresh
    // session per invocation. Codex `exec` is one-shot and never receives the
    // session id, but the invariant is enforced uniformly at every adapter
    // entry so no future arg-building change can resurrect reuse.
    options = enforceFreshSessionOptions(options, 'codex');
    if (options.abortSignal?.aborted) {
      return { ...abortedInvocationResult(), executionDisposition: 'not-started' };
    }
    let guardDir: string | null;
    try {
      guardDir = options.reviewDispatch ? null : await this.dispatchGitGuard(options.cwd);
    } catch (error) {
      return {
        success: false,
        output: error instanceof Error ? error.message : String(error),
        exitCode: 1,
        executionDisposition: 'not-started',
      };
    }
    const repl = options.interactive === true;
    const jsonOutput = !repl;
    // A real interactive session leaves authorization to the operator. Auto
    // streaming is explicitly marked noninteractive by the runner and must
    // prove readiness for every dispatch.
    const readiness = repl ? undefined : await this.readiness(options.spawnPermit);
    if (readiness) this.logReadinessDiagnostic(readiness, options.diagnosticLog);
    if (readiness?.state === 'missing' || readiness?.state === 'unusable') {
      return this.readinessFailure(readiness);
    }

    const authentication = this.authentication;
    let schemaFile: string | undefined;
    if (options.nativeSchema !== undefined) {
      try {
        schemaFile = await this.writeNativeSchema(options);
      } catch (error) {
        return {
          success: false,
          output: `${codexDisplayName()} native schema setup failed: ${error instanceof Error ? error.message : String(error)}`,
          exitCode: 1,
          executionDisposition: 'not-started',
        };
      }
    }
    const invocationEnv = this.invocationEnv(options, authentication);
    // execa extends this overlay with process.env. Materialize the inherited
    // PATH once so the child environment and Codex's shell policy cannot drift.
    const childEnv = guardDir
      ? withGitGuardPath({ ...invocationEnv, PATH: invocationEnv.PATH ?? process.env.PATH }, guardDir)
      : invocationEnv;
    const command = {
      executable: options.selfHost?.executable ?? this.executable,
      args: [...this.selfHostArgs(options), ...this.buildArgs(options, !repl, schemaFile, guardDir, childEnv.PATH)],
      env: childEnv,
    };
    let streamedTokenUsage: TokenUsage | undefined;

    let result: Awaited<ResultPromise>;
    let interval: ObservedInterval;
    try {
      const observed = await observeInterval(this.intervalClock, async () => {
        const subprocess = this.spawnCodex(
          command.executable,
          command.args,
          {
            reject: false,
            input: this.composePrompt(options),
            stdin: 'pipe',
            stdout: options.diagnosticLog ? 'pipe' : repl ? ['pipe', 'inherit'] : 'pipe',
            stderr: options.diagnosticLog ? 'pipe' : repl ? ['pipe', 'inherit'] : 'pipe',
            cwd: options.cwd,
            env: command.env,
          },
          {
            ...options,
            onProviderStream: repl ? undefined : (options.streamConsumer?.onProviderStream ?? options.onProviderStream),
          },
          repl
            ? undefined
            : (usage) => {
                streamedTokenUsage = accumulateTokenUsage(streamedTokenUsage, usage);
              },
        );
        return subprocess;
      });
      result = observed.value;
      interval = observed.interval;
    } catch (error) {
      if (options.abortSignal?.aborted || (error as { isCanceled?: unknown }).isCanceled === true) {
        return {
          ...abortedInvocationResult(),
          ...this.abortedUsage(streamedTokenUsage),
          gitGuardInstalled: guardDir !== null,
        };
      }
      throw error;
    }
    if (options.abortSignal?.aborted) {
      return {
        ...abortedInvocationResult(),
        ...this.abortedUsage(streamedTokenUsage),
        gitGuardInstalled: guardDir !== null,
      };
    }

    this.logDiagnostics(result, options.diagnosticLog);

    const completion = this.classifyCompletion(
      result,
      jsonOutput,
      authentication,
      !repl,
      readiness,
      { model: options.model, cwd: options.cwd },
      !repl,
      options.nativeSchema !== undefined,
      options.diagnosticLog,
    );
    // The live stream saw the same completed-turn records; it backs the
    // envelope when stdout yielded none. On failure the stream cannot show
    // whether a later turn went unreported, so those tokens stay unpriced.
    const tokenUsage =
      !repl && completion.tokenUsage === undefined && streamedTokenUsage !== undefined
        ? completion.success
          ? applyRateCard(streamedTokenUsage, options.model, this.loadRates(options.cwd ?? process.cwd()))
          : streamedTokenUsage
        : completion.tokenUsage;
    const structured =
      options.nativeSchema !== undefined && completion.finalStructuredResult !== undefined
        ? { finalStructuredResult: fromCodexStrictResult(options.nativeSchema, completion.finalStructuredResult) }
        : {};
    return {
      ...completion,
      ...structured,
      tokenUsage,
      observedIntervals: [interval],
      gitGuardInstalled: guardDir !== null,
    };
  }

  /**
   * A cancelled run was still billed for every turn it completed before the
   * kill. Record those streamed tokens; the cancelled turn's spend is unseen,
   * so no price is applied (cost-unmetered). None streamed stays unmetered.
   */
  private abortedUsage(streamed: TokenUsage | undefined): { tokenUsage?: TokenUsage } {
    const usage = withholdCost(streamed);
    return usage === undefined ? {} : { tokenUsage: usage };
  }

  /**
   * Wire optional spawn and activity observations on the LIVE subprocess
   * before awaiting, so observers receive the spawn event and streamed
   * activity. These best-effort callbacks have no timeout, kill, retry, or
   * lifecycle authority and never affect provider dispatch.
   */
  private wireActivityWatchdog(
    subprocess: {
      kill: () => void;
      pid?: number;
      stdout?: NodeJS.ReadableStream | null;
      stderr?: NodeJS.ReadableStream | null;
    },
    options: Pick<InvokeOptions, 'onActivity' | 'onProviderStream' | 'onSpawn'>,
    onTokenUsage?: (usage: TokenUsage) => void,
  ): void {
    try {
      options.onSpawn?.(subprocess.pid);
      const streamAssembler = new ProviderStreamAssembler();
      let uncachedInputTokens = 0;
      let cachedInputTokens: number | undefined;
      let outputTokens = 0;
      subprocess.stdout?.on('data', (chunk: Buffer | string) => {
        try {
          options.onActivity?.();
        } catch {
          // Observation is best effort and must not affect provider execution.
        }
        for (const record of streamAssembler.push(String(chunk))) {
          const usage = parseCodexJsonl(JSON.stringify(record)).tokenUsage;
          if (!usage) continue;
          onTokenUsage?.(usage);

          uncachedInputTokens += usage.input;
          outputTokens += usage.output;
          const cachedTokens = (usage.cacheRead ?? 0) + (usage.cacheCreation ?? 0);
          if (usage.cacheRead !== undefined || usage.cacheCreation !== undefined) {
            cachedInputTokens = (cachedInputTokens ?? 0) + cachedTokens;
          }
          try {
            options.onProviderStream?.({
              childObservability: 'unsupported',
              uncachedInputTokens,
              ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
              outputTokens,
            });
          } catch {
            // Observation is best effort and must not affect provider execution.
          }
        }
      });
      subprocess.stderr?.on('data', () => {
        try {
          options.onActivity?.();
        } catch {
          // Observation is best effort and must not affect provider execution.
        }
      });
    } catch {
      // Watchdog wiring is best-effort; never affects provider dispatch.
    }
  }

  private spawnCodex(
    executable: string,
    args: readonly string[],
    options: ExecaOptions,
    watchdogOptions: Pick<InvokeOptions, 'abortSignal' | 'onActivity' | 'onProviderStream' | 'onSpawn' | 'spawnPermit'>,
    onTokenUsage?: (usage: TokenUsage) => void,
  ): ResultPromise {
    this.assertSpawnPermitted(watchdogOptions.spawnPermit);
    const subprocess = this.subprocessFactory(executable, args, {
      ...options,
      ...(watchdogOptions.abortSignal === undefined ? {} : { cancelSignal: watchdogOptions.abortSignal }),
    });
    this.wireActivityWatchdog(subprocess, watchdogOptions, onTokenUsage);
    return subprocess;
  }

  private assertSpawnPermitted(spawnPermit: InvokeOptions['spawnPermit'], purpose?: 'preparation'): void {
    const permit = purpose === undefined ? validateSpawnPermit(spawnPermit) : validateSpawnPermit(spawnPermit, purpose);
    if (!permit.permitted) {
      throw new Error(`${codexDisplayName()} process spawn denied: ${permit.reason}`);
    }
  }

  private logDiagnostics(
    result: { stdout?: unknown; stderr?: unknown },
    diagnosticLog: InvokeOptions['diagnosticLog'],
  ): void {
    if (!diagnosticLog) return;
    for (const output of [result.stdout, result.stderr]) {
      // `exec --json` stdout is a JSONL machine stream. Summarize it for the
      // operator-facing daemon log; unrecognized output passes through verbatim.
      if (typeof output === 'string' && output.length > 0) {
        diagnosticLog(summarizeProviderDiagnostic('codex', output));
      }
    }
  }

  private logReadinessDiagnostic(
    readiness: AuthenticationReadiness,
    diagnosticLog: InvokeOptions['diagnosticLog'],
  ): void {
    if (!diagnosticLog || readiness.state !== 'probe-failed') return;

    const { facts, kind } = readiness.probeFailure;
    const renderedFacts = [
      facts.processErrorCode && `processErrorCode=${facts.processErrorCode}`,
      facts.exitCode !== undefined && `exitCode=${facts.exitCode}`,
      facts.signal && `signal=${facts.signal}`,
      facts.timeoutMs !== undefined && `timeoutMs=${facts.timeoutMs}`,
      facts.stdoutBytes !== undefined && `stdoutBytes=${facts.stdoutBytes}`,
      facts.stderrBytes !== undefined && `stderrBytes=${facts.stderrBytes}`,
      facts.schemaVersion !== undefined && `schemaVersion=${facts.schemaVersion}`,
      facts.envelopeStatus && `envelopeStatus=${facts.envelopeStatus}`,
      facts.credentialCheck && `credentialCheck=${facts.credentialCheck}`,
      facts.parserRejection && `parserRejection=${facts.parserRejection}`,
    ].filter((fact): fact is string => typeof fact === 'string');
    diagnosticLog(
      `${codexDisplayName()} readiness probe failed: ${kind}${renderedFacts.length > 0 ? ` (${renderedFacts.join(', ')})` : ''}.`,
    );
  }

  private classifyCompletion(
    result: {
      stdout?: unknown;
      stderr?: unknown;
      exitCode?: number | null;
      code?: string;
    },
    jsonOutput: boolean,
    authenticationSelection: SelectedAuthentication,
    automaticReview = true,
    readyReadiness?: Extract<AuthenticationReadiness, { state: 'ready' | 'probe-failed' }>,
    /**
     * Dispatch identity used to price the reported tokens. `model` is the
     * model this invocation actually requested; `cwd` roots the lookup of the
     * committed rate card. Both absent (or unmatched) means no cost — the
     * dispatch stays `cost-unmetered` rather than carrying an invented figure.
     */
    pricing?: { model?: string; cwd?: string },
    strictMachineEnvelope = false,
    requiresNativeSchema = false,
    diagnosticLog?: InvokeOptions['diagnosticLog'],
  ): InvokeResult {
    const exitFacts = deriveProviderExitFacts(result);
    const { source } = authenticationSelection;
    const stdout = (result.stdout ?? '') as string;
    const stderr = (result.stderr ?? '') as string;
    const exitCode = (result.exitCode ?? 1) as number;
    const parsedRaw = jsonOutput
      ? parseCodexJsonl(stdout)
      : {
          output: stdout,
          tokenUsage: undefined as TokenUsage | undefined,
          hasTerminalResult: true,
          hasUnsettledTurn: false,
        };
    // Price at DISPATCH time so the rate in force when the run happened is
    // baked into the event log. Nothing re-prices history: a later card
    // revision would silently drift every past feature's reported cost.
    const parsed = {
      output: parsedRaw.output,
      // Every completed turn is billed whether or not the run later failed, so
      // its usage is recorded on failure too. A turn that never completed
      // leaves its spend unseen; the tokens stay but no price is applied, so
      // the dispatch reads as cost-unmetered rather than a complete cost.
      tokenUsage: parsedRaw.hasUnsettledTurn
        ? parsedRaw.tokenUsage
        : applyRateCard(parsedRaw.tokenUsage, pricing?.model, this.loadRates(pricing?.cwd ?? process.cwd())),
    };
    const rawOutput = stderr ? `${parsed.output}\n${stderr}`.trim() : parsed.output;
    const output = this.sanitizeOutput(rawOutput, authenticationSelection.apiKey);

    // Missing-binary classification is anchored to structural process signals.
    // Never infer provider-wide unavailability from arbitrary stderr prose.
    if (result.code === 'ENOENT' || exitCode === 127) {
      const reason = "LLM provider 'codex' not found. Install it or check your PATH.";
      return {
        success: false,
        output: reason,
        exitCode,
        providerUnavailable: true,
        providerUnavailableScope: 'run',
        providerUnavailableReason: reason,
        // A missing executable takes precedence as the completion result, but
        // must not overwrite an earlier inconclusive readiness probe.
        authentication: readyReadiness ?? this.authenticationResult(source, 'ready'),
      };
    }

    if (strictMachineEnvelope && exitCode === 0 && !parsedRaw.hasTerminalResult) {
      return {
        success: false,
        output: `${codexDisplayName()} provider parse failure: missing terminal result record.`,
        exitCode,
        authentication: readyReadiness ?? this.authenticationResult(source, 'ready'),
      };
    }

    // Rate limits take precedence over auth: some service responses include
    // both quota and sign-in wording, but retry coordination must win.
    const usageExhausted = exitCode !== 0 && CODEX_USAGE_EXHAUSTED_RE.test(rawOutput);
    const rateLimited = usageExhausted || (exitCode !== 0 && CODEX_RATE_LIMIT_RE.test(rawOutput));
    const modelUnavailable = exitCode !== 0 && CODEX_MODEL_UNAVAILABLE_RE.test(rawOutput);
    const authFailure = exitCode !== 0 && !rateLimited && !modelUnavailable && CODEX_AUTH_FAILURE_RE.test(rawOutput);
    // Automatic runs cannot wait for an operator to decide a permission
    // request. Once every established recovery class has been excluded, treat
    // the remaining Codex-specific permission-decision result as an unavailable
    // automatic-review decision and fail closed. A generic empty exit or
    // process timeout is not sufficient evidence of a permission denial.
    const permissionDenied =
      exitCode !== 0 &&
      automaticReview &&
      !rateLimited &&
      !modelUnavailable &&
      !authFailure &&
      CODEX_PERMISSION_DECISION_RE.test(rawOutput);
    const authentication = authFailure
      ? this.authenticationResult(source, 'unusable')
      : (readyReadiness ?? this.authenticationResult(source, 'ready'));
    // A dispatch whose every tool call was structurally impossible is not a
    // result, whatever its exit code says. Evaluated last so no established
    // recovery classification above loses its precedence.
    const toolProcessCreationFailures = countToolProcessCreationFailures(rawOutput);
    const success = exitCode === 0 && toolProcessCreationFailures === 0;
    const genericUnclassifiedFailure =
      !success &&
      !rateLimited &&
      !modelUnavailable &&
      !authFailure &&
      !permissionDenied &&
      toolProcessCreationFailures === 0;
    if (genericUnclassifiedFailure) {
      diagnosticLog?.(formatProviderExitFacts('codex', exitFacts));
    }

    const finalStructuredResult = requiresNativeSchema ? this.terminalStructuredResult(parsedRaw.output) : undefined;
    if (requiresNativeSchema && exitCode === 0 && finalStructuredResult === undefined) {
      return {
        success: false,
        output: `${codexDisplayName()} provider parse failure: terminal result record is missing its structured result. Transcript: ${output}`,
        exitCode,
        authentication,
        structuredResultFailure: 'malformed',
        ...(parsed.tokenUsage === undefined ? {} : { tokenUsage: parsed.tokenUsage }),
      };
    }
    return {
      success,
      output: authFailure
        ? `${codexDisplayName()} authentication failed using the selected ${source} source.`
        : permissionDenied
          ? `${codexDisplayName()} automatic permission review was denied or unavailable. Verify the review policy or permissions, then retry.`
          : toolProcessCreationFailures > 0
            ? toolProcessCreationFailureMessage(toolProcessCreationFailures)
            : output,
      exitCode,
      rateLimited: rateLimited || undefined,
      usageExhausted: usageExhausted || undefined,
      waitSeconds: usageExhausted
        ? parseWaitSeconds(rawOutput, 3600)
        : rateLimited
          ? parseWaitSeconds(rawOutput)
          : undefined,
      modelUnavailable: modelUnavailable || undefined,
      authFailure: authFailure || undefined,
      permissionDenied: permissionDenied || undefined,
      tokenUsage: parsed.tokenUsage,
      authentication,
      ...(genericUnclassifiedFailure ? { exitFacts } : {}),
      ...(finalStructuredResult === undefined ? {} : { finalStructuredResult }),
    };
  }

  private terminalStructuredResult(finalAgentMessage: string): unknown {
    try {
      return JSON.parse(finalAgentMessage);
    } catch {
      return undefined;
    }
  }

  private async writeNativeSchema(options: InvokeOptions): Promise<string> {
    const homeDir = options.nativeSchemaScratchHome ?? options.selfHost?.env.CODEX_HOME;
    if (typeof homeDir !== 'string' || homeDir.length === 0) {
      throw new Error(`requested native schema requires an owned ${codexDisplayName()} scratch home`);
    }
    return writeScratchSchema({
      worktreeRoot:
        (options.nativeSchemaScratchHome === undefined
          ? options.selfHost?.scratchRoot
          : options.nativeSchemaScratchRoot) ??
        options.cwd ??
        process.cwd(),
      homeDir,
      schema: toCodexStrictSchema(options.nativeSchema!) as Readonly<Record<string, unknown>>,
    });
  }

  private readinessFailure(readiness: AuthenticationReadiness): InvokeResult {
    return {
      success: false,
      output: readiness.remediation ?? `${codexDisplayName()} authentication is not ready.`,
      exitCode: 1,
      authFailure: true,
      executionDisposition: 'not-started',
      authentication: readiness,
    };
  }

  private selectAuthentication(): SelectedAuthentication {
    const apiKey = process.env.CODEX_API_KEY;
    return apiKey ? { source: 'api-key', apiKey } : { source: 'cached-login' };
  }

  private authenticationResult(
    source: AuthenticationSource,
    state: Exclude<AuthenticationReadiness['state'], 'probe-failed'> | undefined,
  ): AuthenticationReadiness | undefined {
    if (!state) return undefined;
    return {
      provider: 'codex',
      source,
      state,
    };
  }

  private classifyReadiness(
    result: DoctorCommandResult,
    authentication: SelectedAuthentication,
  ): AuthenticationReadiness {
    const parsed = this.parseDoctorEvidence(result.stdout);
    if (parsed.kind === 'rejected') {
      return this.probeFailedReadiness(authentication.source, parsed.probeFailure);
    }
    const { evidence } = parsed;
    if (evidence.kind === 'legacy' && evidence.source !== authentication.source) {
      return this.probeFailedReadiness(authentication.source, {
        kind: 'unparseable-output',
        facts: { ...evidence.facts, parserRejection: 'conflicting-source-evidence' },
      });
    }

    const exitCode = result.exitCode ?? 1;
    if (evidence.kind === 'documented') {
      if (evidence.state === 'ready') {
        return {
          provider: 'codex',
          source: authentication.source,
          state: 'ready',
          ...(evidence.unrelatedHealth ? { unrelatedHealth: evidence.unrelatedHealth } : {}),
        };
      }
      return this.nonReadyReadiness(authentication.source, evidence.state);
    }

    if (
      evidence.configured === true &&
      evidence.authenticated === true &&
      evidence.rejected !== true &&
      exitCode === 0
    ) {
      return { provider: 'codex', source: authentication.source, state: 'ready' };
    }
    if (evidence.configured === false && evidence.authenticated === false && evidence.rejected !== true) {
      return this.nonReadyReadiness(authentication.source, 'missing');
    }
    if (evidence.configured === true && evidence.authenticated === false && evidence.rejected === true) {
      return this.nonReadyReadiness(authentication.source, 'unusable');
    }
    return this.probeFailedReadiness(authentication.source, {
      kind: 'unparseable-output',
      facts: { ...evidence.facts, parserRejection: 'ambiguous-credential-evidence' },
    });
  }

  private parseDoctorEvidence(stdout: unknown): ParsedDoctorEvidence {
    if (typeof stdout !== 'string') return this.parserRejected('unrecognized-envelope');
    const stdoutBytes = Buffer.byteLength(stdout);
    try {
      const parsed: unknown = JSON.parse(stdout);
      if (!parsed || typeof parsed !== 'object') {
        return this.parserRejected('unrecognized-envelope', { stdoutBytes });
      }
      const record = parsed as Record<string, unknown>;
      if (record.schemaVersion !== 1) {
        return this.parserRejected('unsupported-schema', {
          stdoutBytes,
          ...(typeof record.schemaVersion === 'number' ? { schemaVersion: record.schemaVersion } : {}),
        });
      }

      const hasDocumentedShape = 'overallStatus' in record || 'checks' in record;
      const hasLegacyShape = 'auth' in record || 'transport' in record;
      if (hasDocumentedShape && hasLegacyShape) {
        return this.parserRejected('ambiguous-credential-evidence', this.documentedShapeFacts(record, stdoutBytes));
      }

      if (hasDocumentedShape) {
        // `codex doctor` reports three envelope statuses: ok / warning / fail.
        // Only `auth.credentials` is authoritative for readiness — the envelope
        // aggregates unrelated checks (e.g. `updates.status` warns when the
        // version probe is rate-limited with HTTP 403, which the daemon's own
        // 30s readiness polling reliably provokes). Rejecting `warning` here
        // discarded a healthy credentials check as `unverifiable`, which parked
        // and then halted every Codex build for the full auth-park timeout.
        const { overallStatus, checks } = record;
        if (
          (overallStatus !== 'ok' && overallStatus !== 'warning' && overallStatus !== 'fail') ||
          !checks ||
          typeof checks !== 'object' ||
          Array.isArray(checks)
        ) {
          return this.parserRejected('unrecognized-envelope', this.documentedShapeFacts(record, stdoutBytes));
        }
        const credentials = (checks as Record<string, unknown>)['auth.credentials'];
        if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
          return this.parserRejected('ambiguous-credential-evidence', this.documentedShapeFacts(record, stdoutBytes));
        }
        const { status, summary } = credentials as Record<string, unknown>;
        if (typeof summary !== 'string') {
          return this.parserRejected('ambiguous-credential-evidence', this.documentedShapeFacts(record, stdoutBytes));
        }
        if (status === 'ok') {
          return {
            kind: 'evidence',
            evidence: {
              kind: 'documented',
              state: 'ready',
              unrelatedHealth: overallStatus === 'ok' ? undefined : 'degraded',
              facts: this.documentedShapeFacts(record, stdoutBytes),
            },
          };
        }
        if (status !== 'fail') {
          return this.parserRejected('ambiguous-credential-evidence', this.documentedShapeFacts(record, stdoutBytes));
        }
        if (/(?:no codex credentials were found|codex credentials are missing)/i.test(summary)) {
          return {
            kind: 'evidence',
            evidence: {
              kind: 'documented',
              state: 'missing',
              facts: this.documentedShapeFacts(record, stdoutBytes),
            },
          };
        }
        if (/invalid|rejected|unauthorized|expired/i.test(summary)) {
          return {
            kind: 'evidence',
            evidence: {
              kind: 'documented',
              state: 'unusable',
              facts: this.documentedShapeFacts(record, stdoutBytes),
            },
          };
        }
        return this.parserRejected('ambiguous-credential-evidence', this.documentedShapeFacts(record, stdoutBytes));
      }

      const { auth, transport } = record;
      if (!auth || typeof auth !== 'object' || !transport || typeof transport !== 'object') {
        return this.parserRejected('unrecognized-envelope', {
          stdoutBytes,
          schemaVersion: 1,
          envelopeStatus: 'unknown',
          credentialCheck: 'unknown',
        });
      }
      const { selectedMode, configured, rejected } = auth as Record<string, unknown>;
      const { authenticated } = transport as Record<string, unknown>;
      if (
        (selectedMode !== 'api-key' && selectedMode !== 'cached-login') ||
        typeof configured !== 'boolean' ||
        typeof authenticated !== 'boolean' ||
        (rejected !== undefined && typeof rejected !== 'boolean')
      ) {
        return this.parserRejected('ambiguous-credential-evidence', { stdoutBytes, schemaVersion: 1 });
      }
      return {
        kind: 'evidence',
        evidence: {
          kind: 'legacy',
          source: selectedMode,
          configured,
          authenticated,
          rejected,
          facts: { stdoutBytes, schemaVersion: 1 },
        },
      };
    } catch {
      return this.parserRejected('invalid-json', { stdoutBytes });
    }
  }

  private parserRejected(
    parserRejection: Extract<CodexProbeFailure['facts']['parserRejection'], string>,
    facts: CodexProbeFailure['facts'] = {},
  ): ParsedDoctorEvidence {
    return {
      kind: 'rejected',
      probeFailure: { kind: 'unparseable-output', facts: { ...facts, parserRejection } },
    };
  }

  private documentedShapeFacts(record: Record<string, unknown>, stdoutBytes: number): CodexProbeFailure['facts'] {
    const overallStatus = record.overallStatus;
    const checks = record.checks;
    const credentials =
      checks && typeof checks === 'object' && !Array.isArray(checks)
        ? (checks as Record<string, unknown>)['auth.credentials']
        : undefined;
    const status =
      credentials && typeof credentials === 'object' && !Array.isArray(credentials)
        ? (credentials as Record<string, unknown>).status
        : undefined;
    return {
      stdoutBytes,
      schemaVersion: 1,
      envelopeStatus:
        overallStatus === 'ok' || overallStatus === 'warning' || overallStatus === 'fail' ? overallStatus : 'unknown',
      credentialCheck: credentials === undefined ? 'absent' : status === 'ok' || status === 'fail' ? status : 'unknown',
    };
  }

  private nonReadyReadiness(source: AuthenticationSource, state: 'missing' | 'unusable'): AuthenticationReadiness {
    const action =
      source === 'api-key'
        ? 'Replace CODEX_API_KEY and restart the daemon.'
        : `Sign in to ${codexDisplayName()} and retry.`;
    const reason =
      state === 'missing'
        ? `The selected ${codexDisplayName()} authentication source is not configured.`
        : state === 'unusable'
          ? `The selected ${codexDisplayName()} authentication source was rejected.`
          : `${codexDisplayName()} authentication readiness could not be verified.`;
    return { provider: 'codex', source, state, remediation: `${reason} ${action}` };
  }

  private executionProbeFailedReadiness(source: AuthenticationSource, error: unknown): AuthenticationReadiness {
    const facts = this.executionProbeFacts(error);
    if (typeof error === 'object' && error !== null && (error as { timedOut?: unknown }).timedOut === true) {
      return this.probeFailedReadiness(source, {
        kind: 'timeout',
        facts: { timeoutMs: this.doctorTimeoutMs, ...facts },
      });
    }

    return this.probeFailedReadiness(source, { kind: 'exec-error', facts });
  }

  private isProvenDoctorExecutionFailure(result: DoctorCommandResult): boolean {
    if (result.timedOut === true) return true;
    const facts = this.executionProbeFacts(result);
    return facts.processErrorCode !== undefined || facts.signal !== undefined;
  }

  private executionProbeFacts(error: unknown): CodexProbeFailure['facts'] {
    return deriveProviderExitFacts(error);
  }

  private probeFailedReadiness(
    source: AuthenticationSource,
    probeFailure: CodexProbeFailure = {
      kind: 'unparseable-output',
      facts: { parserRejection: 'unrecognized-envelope' },
    },
  ): AuthenticationReadiness {
    return {
      provider: 'codex',
      source,
      state: 'probe-failed',
      probeFailure,
    };
  }

  private sanitizeOutput(output: string, apiKey: string | undefined): string {
    if (!apiKey) return output;

    const fragments = [
      apiKey,
      ...Array.from({ length: Math.max(0, apiKey.length - 1) }, (_, index) =>
        apiKey.slice(0, apiKey.length - index - 1),
      ),
      ...Array.from({ length: Math.max(0, apiKey.length - 1) }, (_, index) => apiKey.slice(index + 1)),
    ]
      .filter((fragment) => fragment.length > 0)
      .sort((left, right) => right.length - left.length);

    return fragments.reduce((sanitized, fragment) => sanitized.split(fragment).join('[redacted]'), output);
  }

  private buildArgs(
    options: InvokeOptions,
    unattended: boolean,
    schemaFile?: string,
    guardDir?: string | null,
    guardedPath?: string,
  ): string[] {
    const args = ['exec'];

    if (options.model) args.push('--model', options.model);
    if (options.effort) args.push('--config', `model_reasoning_effort="${options.effort}"`);
    if (unattended) {
      if (options.readOnlyReview) {
        args.push(
          ...buildCodexReadOnlyProducerRootPolicyArgs(options.managedSessionContext?.producerRoot),
          '--config',
          'approval_policy="never"',
          '--config',
          'shell_environment_policy.ignore_default_excludes=false',
        );
        // The read-only admission probe proves this exact narrow exception.
        // It is the only writable path available to a managed reviewer, where
        // it appends session observations; the worktree remains read-only.
      } else {
        args.push(
          '--config',
          'sandbox_mode="workspace-write"',
          // Egress inside the workspace-write sandbox. Without it every network
          // call — `gh`, `git push`, a registry fetch — must escape the sandbox,
          // which raises an approval that `auto_review` denies or lets time out
          // (see CODEX_PERMISSION_DECISION_RE above). That made every
          // GitHub-touching step unroutable to codex: `finish`, `rebase`, and
          // `release-disposition` all had to be pinned to claude.
          //
          // This is parity, not a loosening: claude dispatches already run with
          // `dangerouslySkipPermissions: true` (step-runners.ts), i.e. no sandbox
          // at all. Codex was the only provider paying a confinement cost, and it
          // paid it as capability loss rather than as safety anyone relied on.
          //
          // Both providers should become config-gated and lockable together —
          // tracked as intake; do not treat this default as settled.
          '--config',
          'sandbox_workspace_write.network_access=true',
          '--config',
          'approval_policy="on-request"',
          '--config',
          'approvals_reviewer="auto_review"',
          '--config',
          'shell_environment_policy.ignore_default_excludes=false',
        );
        const memoryRoot = options.cwd ? externalMemoryRoot(options.cwd) : undefined;
        if (memoryRoot) args.push('--add-dir', memoryRoot);
      }
    }
    if (guardDir && guardedPath !== undefined)
      args.push('--config', `shell_environment_policy.set.PATH=${JSON.stringify(guardedPath)}`);
    if (options.cwd) args.push('--cd', options.cwd);
    if (!options.interactive) args.push('--json');
    if (schemaFile) args.push('--output-schema', schemaFile);
    // An explicit '-' makes stdin prompt delivery unambiguous and avoids argv
    // length limits for large build-review prompts.
    args.push('-');
    return args;
  }

  private invocationEnv(options: InvokeOptions, authentication: SelectedAuthentication): NodeJS.ProcessEnv {
    const auth = authentication.apiKey ? { CODEX_API_KEY: authentication.apiKey } : undefined;
    // Every session env carries the daemon-session marker: any Codex session
    // spawned through this adapter is engine-managed, and the ai-conductor
    // entry guard refuses recursive conductor invocations from inside it
    // (see daemon-session.ts). Applied last so neither self-host env nor auth
    // can unset it.
    // tmux target variables are masked in the overlay (execa extends
    // process.env underneath it) so the child cannot resolve the daemon's pane.
    const environment = withDaemonSessionMarker({
      ...(options.selfHost?.env ?? {}),
      ...options.env,
      ...options.environmentOverlay,
      ...auth,
    });
    return scrubTmuxEnvironment(
      options.managedSessionContext
        ? composePreparedManagedSessionEnvironment(
            options.managedSessionContext,
            composeManagedSessionEnvironment(options.managedSessionContext, environment),
          )
        : environment,
    );
  }

  private selfHostArgs(options: InvokeOptions): readonly string[] {
    const args = options.selfHost?.args ?? [];
    if (args.some((arg) => arg.length > 512)) {
      throw new Error(
        `${codexDisplayName()} self-host arguments exceed the 512-character per-argument provider contract.`,
      );
    }
    return args;
  }

  private composePrompt(options: InvokeOptions): string {
    if (!options.systemPrompt) return options.prompt;
    return `${options.systemPrompt}\n\n${options.prompt}`;
  }
}

/**
 * A harness worktree's `.memory` is a symlink into `~/.ai-conductor/memory/<key>/harness`.
 * workspace-write confines writes to the workspace, so without this root every memory
 * checkpoint the pipeline skill requires is denied and the build halts on it.
 */
function externalMemoryRoot(cwd: string): string | undefined {
  try {
    const target = realpathSync(join(cwd, '.memory'));
    if (!statSync(target).isDirectory()) return undefined;
    const fromWorkspace = relative(realpathSync(cwd), target);
    return fromWorkspace.startsWith('..') || isAbsolute(fromWorkspace) ? target : undefined;
  } catch {
    return undefined;
  }
}
