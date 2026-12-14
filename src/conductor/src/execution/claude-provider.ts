import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa, type Options as ExecaOptions, type ResultPromise } from 'execa';
import type {
  LLMProvider,
  InvokeOptions,
  InvokeResult,
  SelfHostAuthContext,
  SelfHostAuthPreparation,
  TokenUsage,
  DispatchGitGuard,
} from './llm-provider.js';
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
import {
  accumulateProviderStreamTokens,
  ProviderStreamChildTracker,
  ProviderStreamAssembler,
} from './provider-stream.js';
import { enforceFreshSessionOptions } from './fresh-session.js';
import { scrubTmuxEnvironment } from './tmux-environment.js';
import { withGitGuardPath } from './child-environment.js';
import { withDaemonSessionMarker } from './daemon-session.js';
import { composeManagedSessionEnvironment } from './managed-session-context.js';
import { composePreparedManagedSessionEnvironment } from './managed-session-preparation.js';
import {
  inferRateLimitWaitSeconds,
  rateLimitDurationUnitAlternation,
  scaleRateLimitDurationSeconds,
} from './rate-limit-duration.js';
import { validateSpawnPermit } from './spawn-permit.js';
import { claudeLaunchObservedCommandReach, claudeReadOnlyReviewPolicyArgs } from './claude-read-only-review-policy.js';
import { CLAUDE_DISPLAY_NAME } from './provider-catalog-identities.js';

function claudeDisplayName(): string {
  return CLAUDE_DISPLAY_NAME;
}

function abortedInvocationResult(): InvokeResult {
  return {
    success: false,
    output: `${claudeDisplayName()} invocation aborted.`,
    exitCode: 1,
  };
}

function isCanceledError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { isCanceled?: unknown }).isCanceled === true;
}

/** Print-mode sessions must not leave background tasks outstanding (#2599). */
const FOREGROUND_ONLY_ENV = { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' } as const;

// Task 17: Extended to include session-limit family (observed 2026-07-03 incident)
// Patterns: "rate limit", "429", "overloaded"
const RATE_LIMIT_RE = /rate limit|429|overloaded/i;
// A dispatch that already produced turns can quote an earlier limit response in
// its own prose. In that case only an error line emitted by the CLI/API is a
// rate-limit signal. `isCliNotice` applies this at terminal-result or stderr
// line boundaries, rather than searching model-authored text.
const RATE_LIMIT_NOTICE_RE = /^(?:api )?error\b.*(?:429|529|rate limit|overloaded)/i;

// Session-limit and usage-limit messages. Unlike RATE_LIMIT_RE, this is checked
// regardless of exit code (similar to OUT_OF_CREDITS_RE) because session-limit
// can ride on exit=0 as a "soft notice" that the session quota is exhausted.
// Patterns matched:
// - "You've hit your <one-word qualifier> limit" (exact CLI message)
// - "session/usage limit reached" (variant)
// - "<one-word qualifier> limit · resets" (with reset time)
// The qualifier is deliberately one word so "monthly spend limit" does not
// match here; OUT_OF_CREDITS_RE owns that distinct notice.
// Precedence: checked BEFORE AUTH_FAILURE_RE so a message like
// "You've hit your session limit and not logged in" classifies as session-limit,
// not auth failure. Avoids false positives by requiring context beyond bare
// "session limit" in prose.
// Anchored (#3545): the notice is the CLI's own message, so it must open the
// trimmed terminal result text or a stderr line (see `isCliNotice`). A model
// answer that quotes the wording mid-prose never classifies.
const SESSION_LIMIT_RE =
  /^(?:you've hit your \S+ limit|session limit reached|usage limit reached|\S+ limit\s+·\s+resets)/i;
const PERIOD_LIMIT_RE = /^you've hit your (?!session\b|usage\b)\S+ limit/i;
// Signatures indicating authentication failure — the daemon's OAuth token is
// missing, stale, or invalid. Distinct from model unavailability (entitled
// but token expired) or rate limiting (entitled but quota hit). Drives the
// token refresh / re-login flow in the recovery handler.
//
// Includes the Claude CLI's actual login-error wording as of 2026-07:
// - "Not logged in" — no stored token
// - "Invalid API key" — malformed or revoked token
// - "Please run /login" — interactive prompt to re-authenticate
// - "Failed to authenticate" / "Invalid bearer token" / "API Error: 401" —
//   observed rejected-credential shapes from the underlying API (FR-4,
//   task 1). These are anchored to specific phrasing so a bare "401"
//   appearing in unrelated prose (e.g. "expects a 401 response") does not
//   false-positive.
export const AUTH_FAILURE_RE =
  /not logged in|invalid api key|please run \/login|failed to authenticate|invalid bearer token|api error:\s*401/i;

// Signatures indicating the requested model itself is unavailable — not
// entitled, deprecated, or unrecognized by the CLI/API — as opposed to a
// transient rate limit or session issue. Drives the fallback-ladder logic in
// ModelAvailability.
//
// Includes the real Claude CLI's actual wording as of 2026-07, confirmed via
// a real-binary smoke test (claude-provider.smoke.ts): running
// `claude --model definitely-not-a-model-xyz -p ping --print` produces:
//   "There's an issue with the selected model (definitely-not-a-model-xyz).
//    It may not exist or you may not have access to it. Run --model to pick
//    a different model."
// The original API-error-shaped patterns (not_found_error/"model not
// found"/"invalid model") are kept for coverage of raw API responses that
// may surface in other invocation paths.
export const MODEL_UNAVAILABLE_RE =
  /not_found_error.{0,80}model|model not found|invalid model( name)?|issue with the selected model|may not exist or you may not have access/i;

// Signature indicating the requested model has no usage credits / balance left
// on this account. Unlike MODEL_UNAVAILABLE_RE, the CLI prints this on a
// **zero exit code** (it's a soft notice, not a hard error) — e.g.
//   "You're out of usage credits. Run /usage-credits to keep using Fable 5 or
//    /model to switch models."
// Treated as model-unavailable so ModelAvailability ladders to the next model
// with credits (a different model on the same account is unaffected), instead
// of the step silently "completing" with no artifact and halting.
// Anchored like SESSION_LIMIT_RE (#3545); the captured notice opens with "You're".
export const OUT_OF_CREDITS_RE =
  /^(?:(?:you're )?out of (?:usage )?credits|run \/usage-credits|you've hit your monthly spend limit\. \/model to switch models\.(?:\n|$))/i;

/**
 * True when `re` (start-anchored, no multiline flag) matches a CLI-owned
 * notice: the start of the trimmed terminal result text, or the start of a
 * stderr line. Model-authored prose that merely quotes a notice never matches.
 */
function isCliNotice(re: RegExp, resultText: string, stderr = ''): boolean {
  if (re.test(resultText.trim())) return true;
  return stderr.split(/\r?\n/).some((line) => re.test(line.trimStart()));
}

/**
 * Result of parsing a rate-limit message.
 * Contains both fallback waitSeconds and an optional deadline when timezone parsing succeeds.
 */
export interface ParseRateLimitResult {
  waitSeconds: number;
  deadline?: number;
}

/**
 * Extract timezone from message like "(America/New_York)" or "(UTC)".
 * Returns the timezone string (e.g., "America/New_York") or undefined if not found.
 */
function extractTimezone(output: string): string | undefined {
  const match = output.match(/\(([A-Za-z/_]+)\)/);
  return match ? match[1] : undefined;
}

/**
 * Get the current time's components in a specific timezone using the Intl API.
 * Returns { hours, minutes, seconds } in 24-hour format for that timezone.
 * Returns undefined if the timezone is invalid.
 */
function getTimeInTimezone(
  date: Date,
  timeZone: string,
): { hours: number; minutes: number; seconds: number } | undefined {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(date);
    let hours = 0,
      minutes = 0,
      seconds = 0;
    for (const part of parts) {
      if (part.type === 'hour') hours = parseInt(part.value, 10);
      if (part.type === 'minute') minutes = parseInt(part.value, 10);
      if (part.type === 'second') seconds = parseInt(part.value, 10);
    }
    return { hours, minutes, seconds };
  } catch {
    return undefined;
  }
}

/**
 * Get the date components (year, month, date) in a specific timezone.
 * Returns { year, month, date } or undefined if the timezone is invalid.
 */
function getDateInTimezone(date: Date, timeZone: string): { year: number; month: number; day: number } | undefined {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.formatToParts(date);
    let year = 0,
      month = 0,
      day = 0;
    for (const part of parts) {
      if (part.type === 'year') year = parseInt(part.value, 10);
      if (part.type === 'month') month = parseInt(part.value, 10);
      if (part.type === 'day') day = parseInt(part.value, 10);
    }
    return { year, month, day };
  } catch {
    return undefined;
  }
}

/**
 * Parse rate limit wait time from output.
 * Handles three patterns:
 * 1. Duration-based: "retry after 450 seconds", "retry in 120 seconds", "try again after 60 seconds"
 *    - Explicit seconds, minutes, and hours scale to seconds according to their stated unit.
 *    - Numbers with an absent or unrecognized unit are treated as minutes, floored at the
 *      existing 300-second default and capped at 3,600 seconds to avoid an hours-long wedge.
 * 2. Time-based with timezone: "resets 3:20pm (America/New_York)"
 *    - Extracts timezone and calculates its deadline in that timezone.
 *    - Period-qualified limits use an 86,400-second cap so the next reset is preserved;
 *      session and usage limits retain the 3,600-second re-probe cap.
 *    - Returns both waitSeconds and an absolute deadline (ms since epoch)
 * 3. Time-based without timezone: "resets at 23:00", "resets 11pm", "resets 3am"
 *    - Calculates wait time as the delta from "now" to the reset time
 *    - Handles next-day rollover: if the parsed time is in the past, adds 86400 seconds (one day)
 *
 * @param output The error message to parse
 * @param now Optional Date object for deterministic testing (defaults to current time)
 * @returns ParseRateLimitResult with waitSeconds (always present) and optional deadline (when timezone parsing succeeds)
 */
export function parseRateLimitWaitSeconds(output: string, options?: { now?: Date }): ParseRateLimitResult {
  const now = options?.now || new Date();
  try {
    const deadlineCapSeconds = output.split(/\r?\n/).some((line) => PERIOD_LIMIT_RE.test(line.trimStart()))
      ? 86400
      : 3600;

    // Try duration-based patterns first: "retry after N seconds", "retry in N seconds", etc.
    const durationMatch = output.match(
      new RegExp(`(?:retry|try).*(after|in)\\s*([0-9]+)\\s*(${rateLimitDurationUnitAlternation})?\\b`, 'i'),
    );
    if (durationMatch && durationMatch[2]) {
      const value = parseInt(durationMatch[2], 10);
      // Check for NaN or non-positive values — default to 300
      if (isNaN(value) || value <= 0) {
        return { waitSeconds: 300 };
      }
      if (durationMatch[3]) {
        return { waitSeconds: scaleRateLimitDurationSeconds(value, durationMatch[3]) ?? 300 };
      }
      return { waitSeconds: inferRateLimitWaitSeconds(value) };
    }

    // Try time-based patterns: "resets at 23:00", "resets 11pm", etc.
    if (/resets?(?:\s+at)?\s+[0-9a-z]/i.test(output)) {
      // Task 18: Try to extract timezone for deadline-aware parsing
      const timezone = extractTimezone(output);
      if (timezone) {
        // Try to parse with timezone
        const timeInTz = getTimeInTimezone(now, timezone);
        const dateInTz = getDateInTimezone(now, timezone);

        if (timeInTz && dateInTz) {
          // Try HH:MM format first (e.g., "23:00", "11:30", with optional am/pm)
          let resetMatch = output.match(/(\d{1,2}):(\d{2})\s*(?:(am|pm))?/i);
          if (resetMatch) {
            const resetHour = parseResetHour(parseInt(resetMatch[1], 10), resetMatch[3]);
            const resetMinute = parseInt(resetMatch[2], 10);

            // Calculate deadline in the specified timezone
            const deadline = calculateDeadlineInTimezone(
              now,
              timezone,
              dateInTz,
              timeInTz,
              resetHour,
              resetMinute,
              deadlineCapSeconds,
            );

            // Calculate fallback waitSeconds for comparison
            const waitSeconds = calculateWaitSecondsLegacy(resetHour, resetMinute, now);

            return {
              waitSeconds,
              deadline,
            };
          }

          // Try bare hour with am/pm (e.g., "11pm", "3am")
          resetMatch = output.match(/\b(\d{1,2})\s*(am|pm)\b/i);
          if (resetMatch) {
            const resetHour = parseResetHour(parseInt(resetMatch[1], 10), resetMatch[2]);

            // Calculate deadline in the specified timezone
            const deadline = calculateDeadlineInTimezone(
              now,
              timezone,
              dateInTz,
              timeInTz,
              resetHour,
              0,
              deadlineCapSeconds,
            );

            // Calculate fallback waitSeconds
            const waitSeconds = calculateWaitSecondsLegacy(resetHour, 0, now);

            return {
              waitSeconds,
              deadline,
            };
          }
        }
      }

      // Fallback: timezone not found or parsing failed; use legacy UTC-based parsing
      const currentTime = now;

      // Try HH:MM format first (e.g., "23:00", "11:30", with optional am/pm)
      let resetTime = output.match(/(\d{1,2}):(\d{2})\s*(?:(am|pm))?/i);
      if (resetTime) {
        const resetHour = parseResetHour(parseInt(resetTime[1], 10), resetTime[3]);
        const resetMinute = parseInt(resetTime[2], 10);
        return { waitSeconds: calculateWaitSecondsLegacy(resetHour, resetMinute, currentTime) };
      }

      // Try bare hour with am/pm (e.g., "11pm", "3am")
      resetTime = output.match(/\b(\d{1,2})\s*(am|pm)\b/i);
      if (resetTime) {
        const resetHour = parseResetHour(parseInt(resetTime[1], 10), resetTime[2]);
        return { waitSeconds: calculateWaitSecondsLegacy(resetHour, 0, currentTime) };
      }
    }

    return { waitSeconds: 300 };
  } catch {
    return { waitSeconds: 300 };
  }
}

/**
 * Calculate the absolute deadline (ms since epoch) for a reset time in a specific timezone.
 * Handles timezone-aware deadline calculation with a caller-supplied cap.
 *
 * @param now Current UTC time
 * @param _timezone Timezone string (e.g., "America/New_York")
 * @param _dateInTz Current date components in the timezone
 * @param timeInTz Current time components in the timezone
 * @param resetHour Reset hour in 24-hour format
 * @param resetMinute Reset minute
 * @param capSeconds Maximum wait: 86,400 seconds for period-qualified limits and 3,600 otherwise
 * @returns Absolute deadline in ms, clamped to capSeconds; past/negative → default (60s)
 */
function calculateDeadlineInTimezone(
  now: Date,
  _timezone: string,
  _dateInTz: { year: number; month: number; day: number },
  timeInTz: { hours: number; minutes: number; seconds: number },
  resetHour: number,
  resetMinute: number,
  capSeconds: number,
): number {
  // Calculate seconds until reset within the same day in the timezone
  const nowTotalSeconds = timeInTz.hours * 3600 + timeInTz.minutes * 60 + timeInTz.seconds;
  const resetTotalSeconds = resetHour * 3600 + resetMinute * 60;

  const diffSeconds = resetTotalSeconds - nowTotalSeconds;

  // Constants
  const DEFAULT_SECONDS = 60; // 60 seconds for past/negative

  let finalWaitSeconds = DEFAULT_SECONDS;

  if (diffSeconds > 0) {
    // Reset is in the future today (in the timezone)
    finalWaitSeconds = Math.min(diffSeconds, capSeconds);
  } else if (diffSeconds <= 0) {
    // Reset is in the past today; assume it's tomorrow (midnight rollover)
    const nextDaySeconds = 86400 + diffSeconds; // Add 24 hours, subtract the past offset
    if (nextDaySeconds > 0) {
      finalWaitSeconds = Math.min(nextDaySeconds, capSeconds);
    } else {
      // Safeguard: extremely negative, use default
      finalWaitSeconds = DEFAULT_SECONDS;
    }
  }

  // Return absolute deadline: now + waitSeconds (in ms)
  return now.getTime() + finalWaitSeconds * 1000;
}

/**
 * Legacy wait-seconds calculation (UTC-based, for fallback).
 * This is the original algorithm used when timezone is not available.
 */
function calculateWaitSecondsLegacy(resetHour: number, resetMinute: number, now: Date): number {
  // Create a Date for the reset time today (in UTC)
  const resetToday = new Date(now);
  resetToday.setUTCHours(resetHour, resetMinute, 0, 0);

  // If reset time is in the future, return the delta
  if (resetToday > now) {
    return Math.ceil((resetToday.getTime() - now.getTime()) / 1000);
  }

  // If reset time is in the past, assume it's tomorrow
  const resetTomorrow = new Date(resetToday);
  resetTomorrow.setUTCDate(resetTomorrow.getUTCDate() + 1);
  return Math.ceil((resetTomorrow.getTime() - now.getTime()) / 1000);
}

/**
 * Parse the reset hour, accounting for am/pm modifier.
 * @param hour The hour (1-12 for 12-hour format, 0-23 for 24-hour format)
 * @param ampm Optional am/pm modifier
 * @returns The hour in 24-hour format (0-23)
 */
function parseResetHour(hour: number, ampm?: string): number {
  if (!ampm) {
    // No am/pm specified, assume 24-hour format
    return hour;
  }

  const lowerAmpm = ampm.toLowerCase();
  if (lowerAmpm === 'pm' && hour !== 12) {
    return hour + 12; // 1pm -> 13, 11pm -> 23
  } else if (lowerAmpm === 'am' && hour === 12) {
    return 0; // 12am -> 0 (midnight)
  }
  return hour; // 12pm -> 12, other am times unchanged
}

/** Test helper: true if `output` matches the out-of-credits signature. */
export function detectsOutOfCredits(output: string): boolean {
  return isCliNotice(OUT_OF_CREDITS_RE, output);
}

/** Test helper: true if `output` matches the session-limit signature. */
export function detectsSessionLimit(output: string): boolean {
  return isCliNotice(SESSION_LIMIT_RE, output);
}

/** Test helper: true if `output` matches the auth-failure signature. */
export function detectsAuthFailure(output: string): boolean {
  return AUTH_FAILURE_RE.test(output);
}

/** Test helper: true if `output` matches the model-unavailable signature. */
export function detectsModelUnavailable(output: string): boolean {
  return MODEL_UNAVAILABLE_RE.test(output);
}

/**
 * Parse a terminal result object selected from `claude --print --output-format
 * stream-json` stdout. Falls back to raw stdout passthrough on any parse
 * failure — never fabricates a zero-cost tokenUsage.
 *
 * Usage is read even from a terminal record that has no `result` text (an
 * `error_max_turns` / `error_during_execution` record): Claude's terminal
 * record carries the session's whole billed usage and `total_cost_usd`
 * whether or not the run succeeded.
 */
export function parseJsonResult(stdout: string): { output: string; tokenUsage?: TokenUsage; numTurns?: number } {
  try {
    const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (typeof parsed !== 'object' || parsed === null) return { output: stdout, tokenUsage: undefined };
    if (typeof parsed.result !== 'string') {
      return { output: stdout, tokenUsage: terminalRecordUsage(parsed) };
    }
    const output = parsed.result;
    const numTurns = typeof parsed.num_turns === 'number' ? parsed.num_turns : undefined;
    return { output, tokenUsage: terminalRecordUsage(parsed), ...(numTurns === undefined ? {} : { numTurns }) };
  } catch {
    return { output: stdout, tokenUsage: undefined };
  }
}

/** Usage and cost from one parsed terminal result record, when well-formed. */
function terminalRecordUsage(parsed: Record<string, unknown>): TokenUsage | undefined {
  const usageRaw = parsed.usage as Record<string, unknown> | undefined;
  if (!usageRaw || typeof usageRaw.input_tokens !== 'number' || typeof usageRaw.output_tokens !== 'number') {
    return undefined;
  }
  const tokenUsage: TokenUsage = {
    input: usageRaw.input_tokens,
    output: usageRaw.output_tokens,
  };
  if (typeof usageRaw.cache_read_input_tokens === 'number') {
    tokenUsage.cacheRead = usageRaw.cache_read_input_tokens;
  }
  if (typeof usageRaw.cache_creation_input_tokens === 'number') {
    tokenUsage.cacheCreation = usageRaw.cache_creation_input_tokens;
  }
  if (typeof parsed.total_cost_usd === 'number') {
    tokenUsage.costUsd = parsed.total_cost_usd;
    tokenUsage.costSource = 'provider';
  }
  if (typeof parsed.num_turns === 'number') {
    tokenUsage.numTurns = parsed.num_turns;
  }
  if (typeof parsed.duration_ms === 'number') {
    tokenUsage.durationMs = parsed.duration_ms;
  }
  return tokenUsage;
}

function usageField(tokenUsage: TokenUsage | undefined): { tokenUsage?: TokenUsage } {
  return tokenUsage === undefined ? {} : { tokenUsage };
}

/**
 * A cancelled run keeps its usage only when Claude had already written its
 * terminal result record; mid-stream assistant records are never summed.
 */
function abortedTerminalUsage(stdout: unknown): { tokenUsage?: TokenUsage } {
  if (typeof stdout !== 'string') return {};
  const terminalResult = selectTerminalResult(stdout);
  return terminalResult === undefined ? {} : usageField(parseJsonResult(terminalResult).tokenUsage);
}

/** Return the final terminal result record from completed stream-json stdout. */
function selectTerminalResult(stdout: string): string | undefined {
  const assembler = new ProviderStreamAssembler();
  let terminalResult: unknown;

  // stdout is complete here, so its final record can be treated as newline-delimited
  // even when the subprocess did not include a final newline.
  for (const record of assembler.push(`${stdout}\n`)) {
    if (typeof record === 'object' && record !== null && (record as Record<string, unknown>).type === 'result') {
      terminalResult = record;
    }
  }

  const terminalLine = stdout.trimEnd().split('\n').at(-1) ?? '';
  try {
    JSON.parse(terminalLine);
  } catch {
    return undefined;
  }

  return terminalResult === undefined ? undefined : JSON.stringify(terminalResult);
}

function unresolvedCommandName(output: string, prompt: string | undefined): string | undefined {
  const command = prompt?.trim().split(/\s+/, 1)[0];
  if (!command?.startsWith('/')) return undefined;
  const escapedCommand = command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const unknownCommand = new RegExp(`Unknown command:\\s*${escapedCommand}(?:\\s|$)`, 'i');
  return unknownCommand.test(output) ? command.slice(1) : undefined;
}

type ClaudeSubprocessFactory = (file: string, args: string[], options: ExecaOptions) => ResultPromise;

export class ClaudeProvider implements LLMProvider {
  readonly supportsSessionResume = false;
  readonly lifecycleCapability = { synchronousSpawnPermit: true } as const;
  readonly nativeSchemaCapability = { nativeOutputSchema: true } as const;
  readonly systemPromptCapability = { deliversSystemPrompt: true } as const;
  private readonly oauthToken = process.env.CLAUDE_CODE_OAUTH_TOKEN;

  constructor(
    private readonly dispatchGitGuard: DispatchGitGuard,
    private readonly intervalClock: IntervalClock = epochAnchoredMonotonicClock,
    private readonly subprocessFactory: ClaudeSubprocessFactory = execa,
    private readonly executable = 'claude',
  ) {}

  /** Safe selected-auth state for live fixture assertions; never exposes the token. */
  authenticationSource(): 'oauth-token' | 'missing' {
    return this.oauthToken ? 'oauth-token' : 'missing';
  }

  /**
   * Whether the read-only review launch this adapter would make can reach an
   * observed command. Derived from the real `buildArgs` output (including any
   * self-host args), so widening the review allowlist flips the verdict.
   */
  readOnlyReviewObservedCommandReach(
    options: Pick<
      InvokeOptions,
      'selfHost' | 'systemPrompt' | 'model' | 'nativeSchema' | 'sessionName' | 'interactive'
    >,
  ): 'none' | 'possible' {
    const selfHost = options.selfHost?.launcherArgCount
      ? { ...options.selfHost, args: options.selfHost.args.slice(options.selfHost.launcherArgCount) }
      : options.selfHost;
    return claudeLaunchObservedCommandReach(
      this.buildArgs({
        ...options,
        ...(selfHost ? { selfHost } : {}),
        prompt: '',
        sessionId: '00000000-0000-4000-8000-000000000000',
        resume: false,
        readOnlyReview: true,
      }),
    );
  }

  /** Restore the construction-time Claude credential in an isolated child home. */
  async prepareSelfHostAuth(_context: SelfHostAuthContext): Promise<SelfHostAuthPreparation> {
    return {
      ...(this.oauthToken ? { env: { CLAUDE_CODE_OAUTH_TOKEN: this.oauthToken } } : {}),
      args: [],
    };
  }

  private async runClaude(
    args: string[],
    options: ExecaOptions &
      Pick<
        InvokeOptions,
        'diagnosticLog' | 'interactive' | 'onActivity' | 'onProviderStream' | 'onSpawn' | 'selfHost' | 'spawnPermit'
      >,
  ) {
    const {
      diagnosticLog,
      interactive,
      onActivity,
      onProviderStream,
      onSpawn,
      selfHost,
      spawnPermit,
      ...execaOptions
    } = options;
    const permit = validateSpawnPermit(spawnPermit);
    if (!permit.permitted) {
      throw new Error(`${claudeDisplayName()} process spawn denied: ${permit.reason}`);
    }
    const subprocess = this.subprocessFactory(selfHost?.executable ?? this.executable, args, {
      ...execaOptions,
      // Only the REPL inherits stdio. Print-mode stream-json reaches the
      // operator through the stream consumer, never the parent's stdout
      // (adr-2026-08-24-streaming-dispatch-requests-the-machine-envelope D3/D4).
      stdout: diagnosticLog || !interactive ? 'pipe' : ['pipe', 'inherit'],
      stderr: diagnosticLog || !interactive ? 'pipe' : ['pipe', 'inherit'],
    });
    // Wire optional spawn and activity observations on the LIVE subprocess
    // before awaiting, so observers receive the spawn event and streamed
    // activity. These best-effort callbacks have no timeout, kill, retry, or
    // lifecycle authority and never affect provider dispatch.
    try {
      onSpawn?.(subprocess.pid);
      const streamAssembler = new ProviderStreamAssembler();
      const childTracker = new ProviderStreamChildTracker();
      let uncachedInputTokens = 0;
      let cachedInputTokens = 0;
      let outputTokens = 0;
      subprocess.stdout?.on('data', (chunk: Buffer | string) => {
        try {
          onActivity?.();
          for (const record of streamAssembler.push(String(chunk))) {
            childTracker.observe(record);
            const tokenTotals = accumulateProviderStreamTokens([record]);
            uncachedInputTokens += tokenTotals.uncachedInputTokens;
            cachedInputTokens += tokenTotals.cachedInputTokens;
            outputTokens += tokenTotals.outputTokens;
            try {
              onProviderStream?.({
                childObservability: childTracker.childObservability,
                activeChildren: childTracker.activeChildren,
                uncachedInputTokens,
                cachedInputTokens,
                outputTokens,
              });
            } catch {
              // Stream consumers are observational; dispatch keeps its authority.
            }
          }
        } catch {
          // Stream callbacks are observational; dispatch keeps its authority.
        }
      });
      subprocess.stderr?.on('data', () => {
        try {
          onActivity?.();
        } catch {
          // Stream callbacks are observational; dispatch keeps its authority.
        }
      });
    } catch {
      // Watchdog wiring is best-effort; never affects provider dispatch.
    }
    const result = await subprocess;
    if (diagnosticLog) {
      for (const output of [result.stdout, result.stderr]) {
        // Machine-readable provider stdout can be large. Summarize it for the
        // operator-facing daemon log; anything unrecognized (prose, stderr,
        // crash traces) passes through verbatim.
        if (typeof output === 'string' && output.length > 0) {
          diagnosticLog(summarizeProviderDiagnostic('claude', output));
        }
      }
    }
    return result;
  }

  /** Run Claude for both one-shot and REPL dispatches. */
  async invoke(options: InvokeOptions): Promise<InvokeResult> {
    // Boundary enforcement: session reuse was removed by design — a fresh
    // session per invocation, regardless of what the caller supplied. See
    // enforceFreshSessionOptions for the 2026-08-14 megatoken incident this
    // deterministically prevents.
    options = enforceFreshSessionOptions(options, 'claude');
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
    // Claude's native JSON-schema mode is a non-interactive print-mode
    // capability. A REPL cannot return its terminal result envelope, so never
    // silently run an unconstrained interactive request.
    if (options.nativeSchema !== undefined && options.interactive) {
      return {
        success: false,
        output: `${claudeDisplayName()} native output schema is unsupported for interactive ${claudeDisplayName()} invocation. Recovery action: dispatch the schema request in non-interactive print mode.`,
        exitCode: 1,
        nativeSchemaUnsupported: true,
        executionDisposition: 'not-started',
      };
    }
    const hasMachineEnvelope = !options.interactive;
    let systemPromptFile: Awaited<ReturnType<typeof writeSystemPromptFile>> | undefined;
    try {
      systemPromptFile = options.systemPrompt ? await writeSystemPromptFile(options.systemPrompt) : undefined;
      const args = this.buildArgs(options, systemPromptFile?.path);
      const promptOnStdin = typeof options.prompt === 'string' && options.prompt.length > 0 && !options.interactive;

      if (options.prompt && options.interactive) {
        // REPL mode keeps the prompt positional and stdin attached to the terminal.
        args.push(options.prompt);
      }

      // Non-REPL print mode receives its prompt through stdin to avoid the argv
      // size limit; the REPL retains inherited stdin and positional prompt behavior.
      const observed = await observeInterval(this.intervalClock, () =>
        this.runClaude(args, {
          ...(promptOnStdin
            ? { input: options.prompt }
            : { stdin: options.interactive ? ('inherit' as const) : ('ignore' as const) }),
          reject: false,
          env: withGitGuardPath(this.buildEnv(options), guardDir),
          cwd: options.cwd,
          ...(options.abortSignal === undefined ? {} : { cancelSignal: options.abortSignal }),
          diagnosticLog: options.diagnosticLog,
          interactive: options.interactive,
          onActivity: options.onActivity,
          onProviderStream: options.interactive
            ? undefined
            : (options.streamConsumer?.onProviderStream ?? options.onProviderStream),
          onSpawn: options.onSpawn,
          selfHost: options.selfHost,
          spawnPermit: options.spawnPermit,
        }),
      );
      if (options.abortSignal?.aborted || isCanceledError(observed.value)) {
        return {
          ...abortedInvocationResult(),
          ...(hasMachineEnvelope ? abortedTerminalUsage(observed.value.stdout) : {}),
          gitGuardInstalled: guardDir !== null,
        };
      }

      return {
        ...this.classifyCompletion(
          observed.value,
          hasMachineEnvelope,
          observed.interval,
          options.prompt,
          hasMachineEnvelope,
          options.nativeSchema !== undefined,
          options.diagnosticLog,
        ),
        gitGuardInstalled: guardDir !== null,
      };
    } catch (error) {
      if (options.abortSignal?.aborted || isCanceledError(error)) {
        return {
          ...abortedInvocationResult(),
          ...(hasMachineEnvelope ? abortedTerminalUsage((error as { stdout?: unknown }).stdout) : {}),
          gitGuardInstalled: guardDir !== null,
        };
      }
      throw error;
    } finally {
      await systemPromptFile?.dispose();
    }
  }

  private classifyCompletion(
    result: {
      stdout?: unknown;
      stderr?: unknown;
      exitCode?: number | null;
      code?: string;
      signal?: string | null;
    },
    jsonOutput: boolean,
    observedInterval: ObservedInterval,
    prompt?: string,
    strictMachineEnvelope = false,
    requiresNativeSchema = false,
    diagnosticLog?: InvokeOptions['diagnosticLog'],
  ): InvokeResult {
    const exitFacts = deriveProviderExitFacts(result);
    const stdout = (result.stdout ?? '') as string;
    const stderr = (result.stderr ?? '') as string;
    const exitCode = (result.exitCode ?? 1) as number;

    const terminalResult = jsonOutput ? selectTerminalResult(stdout) : undefined;
    const parsed = jsonOutput ? parseJsonResult(terminalResult ?? stdout) : { output: stdout, tokenUsage: undefined };
    // Only Claude's terminal result record is authoritative for usage. It
    // covers the whole session's spend on success and failure alike, so it is
    // recorded whatever the exit code; a stream without one (killed before it
    // was written) has no attributable usage and stays unmetered.
    const terminalUsage = terminalResult === undefined ? {} : usageField(parsed.tokenUsage);

    // Combine stdout + stderr so the caller has full context
    const output = stderr ? `${parsed.output}\n${stderr}`.trim() : parsed.output;

    // Missing-binary classification is anchored to structural process signals.
    // Never infer provider-wide unavailability from arbitrary stderr prose.
    if (result.code === 'ENOENT' || exitCode === 127) {
      const reason = "LLM provider 'claude' not found. Install it or check your PATH.";
      return {
        success: false,
        output: reason,
        exitCode,
        providerUnavailable: true,
        providerUnavailableScope: 'run',
        providerUnavailableReason: reason,
        observedIntervals: [observedInterval],
      };
    }

    // A successful machine-envelope dispatch must end in Claude's terminal
    // result record. Plain or truncated stdout is not a successful completion:
    // it cannot safely supply output or usage for accounting.
    if (strictMachineEnvelope && exitCode === 0 && (!terminalResult || parsed.output === terminalResult)) {
      return {
        success: false,
        output: !terminalResult
          ? `${claudeDisplayName()} provider parse failure: missing terminal result record.`
          : `${claudeDisplayName()} provider parse failure: terminal result record is missing its result field.`,
        exitCode,
        ...terminalUsage,
        observedIntervals: [observedInterval],
      };
    }

    // PRECEDENCE (highest to lowest):
    // 1. Session-limit: check regardless of exit code (soft notice can ride exit=0),
    //    checked BEFORE auth-failure so a combined message classifies as session-limit
    // 2. Out-of-credits: soft notice on exit=0 (model unavailable)
    // 3. Model unavailable: only on exit !== 0
    // 4. Rate limit (non-session): only on exit !== 0
    // 5. Auth failure: only on exit !== 0

    const sessionLimit = isCliNotice(SESSION_LIMIT_RE, parsed.output, stderr);
    const outOfCredits = isCliNotice(OUT_OF_CREDITS_RE, parsed.output, stderr);
    const modelUnavailable = outOfCredits || (exitCode !== 0 && MODEL_UNAVAILABLE_RE.test(output));
    const plainRateLimit =
      parsed.numTurns !== undefined && parsed.numTurns > 0
        ? isCliNotice(RATE_LIMIT_NOTICE_RE, parsed.output, stderr)
        : RATE_LIMIT_RE.test(output);
    const rateLimited = sessionLimit || (exitCode !== 0 && plainRateLimit);
    // Auth failure is lowest precedence: rate and model classifications own a
    // response even when its diagnostic happens to contain auth-shaped prose.
    const authFailure = !rateLimited && !modelUnavailable && exitCode !== 0 && AUTH_FAILURE_RE.test(output);
    const commandUnresolvedName = parsed.numTurns === 0 ? unresolvedCommandName(parsed.output, prompt) : undefined;
    let deadline: number | undefined;
    let waitSeconds: number | undefined;
    if (rateLimited) {
      const parseResult = parseRateLimitWaitSeconds(output, { now: new Date() });
      waitSeconds = parseResult.waitSeconds;
      deadline = parseResult.deadline;
    }

    const structuredResult =
      requiresNativeSchema && exitCode === 0 && terminalResult
        ? this.terminalStructuredResult(terminalResult)
        : { kind: 'absent' as const };
    if (requiresNativeSchema && exitCode === 0 && structuredResult.kind !== 'value') {
      return {
        success: false,
        output:
          structuredResult.kind === 'malformed'
            ? `${claudeDisplayName()} provider parse failure: terminal result record has malformed structured result JSON.`
            : `${claudeDisplayName()} provider parse failure: terminal result record is missing its structured result.`,
        exitCode,
        structuredResultFailure: structuredResult.kind === 'absent' ? 'missing' : 'malformed',
        ...terminalUsage,
        observedIntervals: [observedInterval],
      };
    }
    const success = exitCode === 0 && !outOfCredits && !sessionLimit && !commandUnresolvedName;
    const genericUnclassifiedFailure =
      !success && !authFailure && !rateLimited && !modelUnavailable && commandUnresolvedName === undefined;
    if (genericUnclassifiedFailure) {
      diagnosticLog?.(formatProviderExitFacts('claude', exitFacts));
    }

    return {
      // Session-limit and out-of-credits notices ride exit 0 but are not real
      // successes — no work was done and no artifact written. Never report them
      // as success, or the step's completion check reads a confusing "no artifact" halt.
      success,
      output,
      exitCode,
      authFailure: authFailure || undefined,
      rateLimited: rateLimited || undefined,
      modelUnavailable: modelUnavailable || undefined,
      commandUnresolved: commandUnresolvedName !== undefined || undefined,
      commandUnresolvedName,
      tokenUsage: terminalUsage.tokenUsage,
      waitSeconds,
      deadline,
      observedIntervals: [observedInterval],
      ...(genericUnclassifiedFailure ? { exitFacts } : {}),
      ...(structuredResult.kind === 'value' ? { finalStructuredResult: structuredResult.value } : {}),
    };
  }

  /** Structured output is accepted only from Claude's terminal result record. */
  private terminalStructuredResult(
    terminalResult: string,
  ): { kind: 'value'; value: unknown } | { kind: 'absent' } | { kind: 'malformed' } {
    try {
      const record = JSON.parse(terminalResult) as Record<string, unknown>;
      // Claude has used both spellings across stream-json revisions.  Keep the
      // compatibility at the adapter boundary, never by scanning tool events.
      const structured = Object.hasOwn(record, 'structured_output')
        ? record.structured_output
        : Object.hasOwn(record, 'structuredOutput')
          ? record.structuredOutput
          : undefined;
      if (structured === undefined) return { kind: 'absent' };
      if (typeof structured !== 'string') return { kind: 'value', value: structured };
      try {
        return { kind: 'value', value: JSON.parse(structured) };
      } catch {
        return { kind: 'malformed' };
      }
    } catch {
      return { kind: 'malformed' };
    }
  }

  private buildArgs(options: InvokeOptions, systemPromptFile = SYSTEM_PROMPT_FILE_PLACEHOLDER): string[] {
    const args: string[] = [];

    if (options.selfHost?.args) args.push(...options.selfHost.args);

    args.push('--session-id', options.sessionId);

    if (options.dangerouslySkipPermissions && !options.readOnlyReview) {
      args.push('--dangerously-skip-permissions');
    }

    if (options.readOnlyReview) {
      args.push(...claudeReadOnlyReviewPolicyArgs());
    }

    if (options.sessionName) {
      args.push('--name', options.sessionName);
    }

    // The system prompt travels in a file: a single argv string is capped at
    // 128 KiB (MAX_ARG_STRLEN), and a larger one fails the spawn with E2BIG
    // before Claude starts.
    if (options.systemPrompt) {
      args.push('--append-system-prompt-file', systemPromptFile);
    }

    if (options.model) {
      args.push('--model', options.model);
    }

    // Every non-REPL dispatch uses Claude's machine-readable envelope. The
    // REPL keeps its plain-text interactive terminal contract.
    if (!options.interactive) {
      args.push('--print', '--output-format', 'stream-json', '--verbose');
      if (options.nativeSchema !== undefined) {
        args.push('--json-schema', JSON.stringify(options.nativeSchema));
      }
    }

    return args;
  }

  /**
   * Build an env overlay for the Claude subprocess. We pass effort via
   * CLAUDE_CODE_EFFORT_LEVEL because (a) it overrides settings.json + skill
   * frontmatter, and (b) it cascades to subagents spawned inside the session
   * (so e.g. assess's CTO subagents inherit the parent step's effort).
   *
   * Every session env additionally carries the daemon-session marker
   * (CONDUCT_DAEMON_SESSION=1): any Claude session spawned through this
   * adapter is engine-managed, and the ai-conductor entry guard uses the
   * marker to refuse recursive conductor invocations from inside it (see
   * daemon-session.ts). Boundary enforcement, same pattern as
   * enforceFreshSessionOptions — no config off-switch.
   *
   * It also carries CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 (#2599). In print
   * mode a step that launches background subagents and ends its turn has
   * them terminated after the CLI's 60s wait ceiling, while the step reports
   * success on a stale verdict. With background tasks disabled the Agent call
   * blocks until the subagent returns (still its own context window, and
   * parallel calls in one message still run concurrently), so nothing is
   * outstanding when the turn ends. Engine-owned: it overrides the ambient env.
   */
  private buildEnv(options: InvokeOptions): NodeJS.ProcessEnv {
    // tmux target variables are scrubbed last so neither the inherited env
    // nor a self-host overlay can hand the child the daemon's own pane.
    const environment = withDaemonSessionMarker({
      ...process.env,
      ...options.selfHost?.env,
      ...options.env,
      ...options.environmentOverlay,
      ...(options.effort ? { CLAUDE_CODE_EFFORT_LEVEL: options.effort } : {}),
      ...FOREGROUND_ONLY_ENV,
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
}

/** Stands in for the per-invocation file when argv is only inspected, never launched. */
const SYSTEM_PROMPT_FILE_PLACEHOLDER = '<system-prompt-file>';

// A test can temporarily override TMPDIR while exercising a subprocess path.
// Preserve the startup marker so a concurrent or nested helper cannot redirect
// a prompt file into the operator's real temp directory after clearing it.
const testTmpRootAtModuleLoad = process.env.AI_CONDUCTOR_TEST_TMP_ROOT ?? process.env.AI_CONDUCTOR_TEST_TMP_SCOPE;

/**
 * Resolve the private prompt-file parent without allowing a nested Vitest
 * helper's temporary root override to escape its enclosing run scope.
 */
export function resolveSystemPromptTempRoot(
  environment: NodeJS.ProcessEnv = process.env,
  fallback: () => string = tmpdir,
): string {
  return (
    environment.AI_CONDUCTOR_TEST_TMP_ROOT ??
    environment.AI_CONDUCTOR_TEST_TMP_SCOPE ??
    testTmpRootAtModuleLoad ??
    fallback()
  );
}

/** Write one invocation's system prompt to a private temp file Claude reads at startup. */
async function writeSystemPromptFile(
  systemPrompt: string,
): Promise<{ readonly path: string; dispose(): Promise<void> }> {
  // Resolve this at invocation time: Vitest installs its run root after some
  // modules have already loaded, and fixtures can temporarily change TMPDIR.
  const tempRoot = resolveSystemPromptTempRoot();
  const dir = await mkdtemp(join(tempRoot, 'ai-conductor-claude-system-prompt-'));
  const path = join(dir, 'system-prompt.md');
  try {
    await writeFile(path, systemPrompt, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return { path, dispose: () => rm(dir, { recursive: true, force: true }) };
}
