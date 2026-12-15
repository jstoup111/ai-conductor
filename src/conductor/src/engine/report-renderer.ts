import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TokenUsage } from '../execution/llm-provider.js';
import { EFFORT_ORDER, MODEL_TIER_ORDER } from './escalation.js';
import { resolveExecutionIdentity } from './execution-identity.js';
import { DispatchMeteringTracker } from './dispatch-metering.js';

/**
 * Thrown when events.jsonl cannot be found or read.
 */
export class ReportError extends Error {
  constructor(filePath: string, cause?: unknown) {
    super(
      `No event log found at ${filePath}` +
        (cause instanceof Error ? `: ${cause.message}` : ''),
    );
    this.name = 'ReportError';
  }
}

// ─── Types for internal parsing ───────────────────────────────────────────────

export interface ParsedEvent {
  type: string;
  step?: string;
  ts: string;
  status?: string;
  reason?: string;
  error?: string;
  attempt?: number;
  tokenUsage?: TokenUsage;
  [key: string]: unknown;
}

interface RenderedEventIdentity {
  correlationKey: string;
  subjectLabel: string;
}

/** Resolve display/correlation identity with a stable report-local scope. */
function renderedEventIdentity(event: ParsedEvent): RenderedEventIdentity | undefined {
  if (typeof event.step !== 'string') return undefined;
  const featureId = typeof event.featureSlug === 'string' ? event.featureSlug : 'report';
  const runId = typeof event.sessionId === 'string' ? event.sessionId : 'events-jsonl';
  return resolveExecutionIdentity({
    scope: { featureId, runId },
    legacyStep: event.step,
    executionContext: event.executionContext,
  });
}

function activeIntervalDuration(event: ParsedEvent): number | undefined {
  const activeInterval = event.activeInterval;
  return typeof activeInterval === 'object' && activeInterval !== null
    && 'durationMs' in activeInterval && typeof activeInterval.durationMs === 'number'
    && Number.isFinite(activeInterval.durationMs)
    ? activeInterval.durationMs
    : undefined;
}

/**
 * Parse a raw events.jsonl string into events, skipping malformed lines
 * (resilient parse). Shared by `renderReport` and the engineer-store's signal
 * assembly so both read the log the same way (no parallel parser).
 */
export function parseEvents(raw: string): ParsedEvent[] {
  const events: ParsedEvent[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed) as ParsedEvent);
    } catch {
      // skip malformed lines
    }
  }
  return events;
}

// ─── Structured aggregates (shared with engineer-store) ──────────────────────────

/** Per-step duration in ms (start→complete). Steps with no completion omitted. */
export function aggregateDurations(events: ParsedEvent[]): Record<string, number> {
  const startTimes = new Map<string, { label: string; at: number }>();
  const completeTimes = new Map<string, { at: number; activeDurationMs?: number }>();
  for (const evt of events) {
    const identity = renderedEventIdentity(evt);
    if (!identity) continue;
    if (evt.type === 'step_started') {
      startTimes.set(identity.correlationKey, {
        label: identity.subjectLabel,
        at: new Date(evt.ts).getTime(),
      });
    } else if (evt.type === 'step_completed') {
      const durationMs = activeIntervalDuration(evt);
      completeTimes.set(identity.correlationKey, {
        at: new Date(evt.ts).getTime(),
        ...(durationMs === undefined ? {} : { activeDurationMs: durationMs }),
      });
    }
  }
  const out: Record<string, number> = {};
  for (const [key, start] of startTimes.entries()) {
    const completed = completeTimes.get(key);
    if (completed !== undefined) {
      out[start.label] = completed.activeDurationMs ?? completed.at - start.at;
    }
  }
  return out;
}

export interface RetryHotspot {
  step: string;
  count: number;
  topReason: string;
  /**
   * #188 retry-as-escalation: the terminal escalation rung this step reached —
   * the highest-ranked `escalatedModel` / `escalatedEffort` observed across its
   * `step_retry` events (escalation is monotonic, so this is how far up each
   * ladder the step climbed). Absent when no event carried escalation fields
   * (a `escalate:false` step, or a pre-#188 event log — backward-compatible).
   */
  escalatedModel?: string;
  escalatedEffort?: string;
}

/** Higher index in `order` = further up the ladder. Unknown values rank -1. */
function pickHigher(
  current: string | undefined,
  candidate: string | undefined,
  order: readonly string[],
): string | undefined {
  if (candidate === undefined) return current;
  if (current === undefined) return candidate;
  return order.indexOf(candidate) > order.indexOf(current) ? candidate : current;
}

/** Retry count + most-common reason + terminal escalation rung per step. */
export function aggregateRetryHotspots(events: ParsedEvent[]): RetryHotspot[] {
  const retryCounts = new Map<string, number>();
  const retryReasons = new Map<string, Map<string, number>>();
  const maxModel = new Map<string, string>();
  const maxEffort = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const evt of events) {
    if (evt.type !== 'step_retry') continue;
    const identity = renderedEventIdentity(evt);
    if (!identity) continue;
    const key = identity.correlationKey;
    labels.set(key, identity.subjectLabel);
    retryCounts.set(key, (retryCounts.get(key) ?? 0) + 1);
    const reason = evt.reason ?? 'unknown';
    let reasons = retryReasons.get(key);
    if (!reasons) {
      reasons = new Map();
      retryReasons.set(key, reasons);
    }
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);

    // Track the furthest-up rung seen for this step (monotonic ladder).
    const em = typeof evt.escalatedModel === 'string' ? evt.escalatedModel : undefined;
    const ee = typeof evt.escalatedEffort === 'string' ? evt.escalatedEffort : undefined;
    const higherModel = pickHigher(maxModel.get(key), em, MODEL_TIER_ORDER);
    if (higherModel !== undefined) maxModel.set(key, higherModel);
    const higherEffort = pickHigher(maxEffort.get(key), ee, EFFORT_ORDER);
    if (higherEffort !== undefined) maxEffort.set(key, higherEffort);
  }
  const out: RetryHotspot[] = [];
  for (const [key, count] of retryCounts.entries()) {
    const reasons = retryReasons.get(key) ?? new Map<string, number>();
    let topReason = '';
    let topCount = 0;
    for (const [r, c] of reasons.entries()) {
      if (c > topCount) {
        topCount = c;
        topReason = r;
      }
    }
    const hotspot: RetryHotspot = { step: labels.get(key) ?? 'unknown', count, topReason };
    const em = maxModel.get(key);
    const ee = maxEffort.get(key);
    if (em !== undefined) hotspot.escalatedModel = em;
    if (ee !== undefined) hotspot.escalatedEffort = ee;
    out.push(hotspot);
  }
  out.sort((a, b) => b.count - a.count);
  return out;
}

export interface TokenTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

/**
 * Sum token spend across every metered provider dispatch — failed attempts as
 * well as successful ones. Dispatch selection is the cost rollup's own
 * (`DispatchMeteringTracker`), so a success recorded as both a
 * `provider_attempt` and its `step_completed` counts once.
 */
export function aggregateTokens(events: ParsedEvent[]): TokenTotals {
  const totals: TokenTotals = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  const tracker = new DispatchMeteringTracker();
  for (const evt of events) {
    const dispatch = tracker.observe(evt);
    if (dispatch?.step && dispatch.tokenUsage) {
      const u = dispatch.tokenUsage;
      totals.input += u.input ?? 0;
      totals.output += u.output ?? 0;
      totals.cacheRead += u.cacheRead ?? 0;
      totals.cacheCreation += u.cacheCreation ?? 0;
    }
  }
  return totals;
}

export interface KickbackEntry {
  from: string;
  to: string;
  count: number;
  evidence?: string;
  /**
   * #647 D3: audit discriminator — `'did-work (commits N..M / resolved +K)'`
   * for a productive kickback vs `'derived-already-complete'` for a D1 no-op
   * guard HALT. Absent when the emitting event carried no classification.
   */
  kickbackOutcome?: string;
}

/** Kickback events (a downstream gate re-opening an upstream step). */
export function aggregateKickbacks(events: ParsedEvent[]): KickbackEntry[] {
  const out: KickbackEntry[] = [];
  for (const evt of events) {
    if (evt.type !== 'kickback') continue;
    const from = typeof evt.from === 'string' ? evt.from : '';
    const to = typeof evt.to === 'string' ? evt.to : '';
    const count = typeof evt.count === 'number' ? evt.count : 1;
    const entry: KickbackEntry = { from, to, count };
    if (typeof evt.evidence === 'string') entry.evidence = evt.evidence;
    if (typeof evt.kickback_outcome === 'string') entry.kickbackOutcome = evt.kickback_outcome;
    out.push(entry);
  }
  return out;
}

export interface KickbackSummaryEntry {
  from: string;
  to: string;
  occurrences: number;
  kickbackOutcome?: string;
}

export interface KickbackSummary {
  totalOccurrences: number;
  buildReentries: number;
  pairs: KickbackSummaryEntry[];
}

/** Summarize individual kickback records by their source and target gates. */
export function summarizeKickbacks(kickbacks: readonly KickbackEntry[]): KickbackSummary {
  const summaries = new Map<string, KickbackSummaryEntry>();
  for (const kickback of kickbacks) {
    const key = `${kickback.from}\u0000${kickback.to}`;
    const summary = summaries.get(key) ?? {
      from: kickback.from,
      to: kickback.to,
      occurrences: 0,
    };
    summary.occurrences++;
    if (kickback.kickbackOutcome !== undefined) summary.kickbackOutcome = kickback.kickbackOutcome;
    summaries.set(key, summary);
  }

  const pairs = [...summaries.values()].sort(
    (a, b) => b.occurrences - a.occurrences || a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  );
  return {
    totalOccurrences: kickbacks.length,
    buildReentries: pairs
      .filter((kickback) => kickback.to === 'build')
      .reduce((total, kickback) => total + kickback.occurrences, 0),
    pairs,
  };
}

export interface HaltEntry {
  reason: string;
}

/** loop_halt events (the gate that stopped the loop + why). */
export function aggregateHalts(events: ParsedEvent[]): HaltEntry[] {
  const out: HaltEntry[] = [];
  for (const evt of events) {
    if (evt.type !== 'loop_halt') continue;
    out.push({ reason: typeof evt.reason === 'string' ? evt.reason : 'unknown' });
  }
  return out;
}

// ─── renderReport ─────────────────────────────────────────────────────────────

/**
 * Parse events.jsonl and render three summary tables:
 * 1. Step Durations — sorted descending by duration_ms
 * 2. Retry Hotspots — count per step, most common reason
 * 3. Token Spend    — per provider dispatch (successful or failed), selected
 *                     exactly as the cost rollup selects them
 */
export function renderReport(eventsJsonlPath: string): string {
  let raw: string;
  try {
    raw = readFileSync(eventsJsonlPath, 'utf-8');
  } catch (err) {
    throw new ReportError(eventsJsonlPath, err);
  }

  const events = mergeComposerEvents(eventsJsonlPath, parseEvents(raw));

  const sections: string[] = [];
  sections.push(renderDurations(events));
  sections.push(renderRetries(events));
  sections.push(renderTokenSpend(events));
  sections.push(renderOperatorParkBoundaries(events));
  sections.push(renderKickbacks(events));
  const landGateRejections = renderLandGateRejections(events);
  if (landGateRejections !== undefined) sections.push(landGateRejections);
  sections.push(renderBuildReviewMetrics(events));
  const policyCoverage = renderPrdPolicyCoverage(events);
  if (policyCoverage !== undefined) sections.push(policyCoverage);

  return sections.join('\n\n');
}

/** Policy coverage is keyed by stable finding identity, never presentation ordinal. */
function renderPrdPolicyCoverage(events: ParsedEvent[]): string | undefined {
  const findings = new Map<string, { automatic: boolean; stops: number }>();
  for (const event of events) {
    if (event.type !== 'prd_policy_finding_observed' || typeof event.findingId !== 'string') continue;
    const row = findings.get(event.findingId) ?? { automatic: false, stops: 0 };
    if (event.outcome === 'policy-accept' || event.outcome === 'policy-refuse') row.automatic = true;
    if (event.outcome === 'pending') row.stops++;
    findings.set(event.findingId, row);
  }
  if (findings.size === 0) return undefined;
  const automatic = [...findings.values()].filter((finding) => finding.automatic).length;
  const stops = [...findings.values()].reduce((total, finding) => total + finding.stops, 0);
  return `## PRD Policy Coverage\n\nAutomatic resolutions: ${automatic}/${findings.size}\nOperator stops: ${stops}`;
}

/**
 * The compose loop is a distinct process, so its events use a sibling
 * single-writer ledger. Report readers merge the common schema by timestamp.
 */
function mergeComposerEvents(eventsJsonlPath: string, primaryEvents: ParsedEvent[]): ParsedEvent[] {
  let composerEvents: ParsedEvent[] = [];
  try {
    composerEvents = parseEvents(readFileSync(join(dirname(eventsJsonlPath), 'composer-events.jsonl'), 'utf-8'));
  } catch {
    // The sibling ledger is optional; a missing or unreadable one changes no existing report output.
  }
  return [...primaryEvents, ...composerEvents].sort((left, right) => left.ts.localeCompare(right.ts));
}

interface LandGateRejectionRow {
  gate: string;
  count: number;
  latestReason: string;
}

/** Per-gate landing rejections, preserving first occurrence order in the merged stream. */
function renderLandGateRejections(events: ParsedEvent[]): string | undefined {
  const rows = new Map<string, LandGateRejectionRow>();
  for (const event of events) {
    if (event.type !== 'land_gate_rejected' || typeof event.gate !== 'string') continue;
    const row = rows.get(event.gate) ?? {
      gate: event.gate,
      count: 0,
      latestReason: '',
    };
    row.count++;
    row.latestReason = typeof event.reason === 'string' ? event.reason : 'unknown';
    rows.set(event.gate, row);
  }
  if (rows.size === 0) return undefined;

  const lines = [
    '## Land-Gate Rejections',
    '',
    padRow(['Gate', 'Count', 'Latest Reason']),
    padRow(['----', '-----', '-------------']),
  ];
  for (const row of rows.values()) {
    lines.push(padRow([row.gate, String(row.count), row.latestReason]));
  }
  return lines.join('\n');
}

function renderKickbacks(events: ParsedEvent[]): string {
  const summary = summarizeKickbacks(aggregateKickbacks(events));
  if (summary.totalOccurrences === 0) {
    return '## Kickbacks\n\nNo kickbacks recorded';
  }
  const lines = [
    '## Kickbacks',
    '',
    `Total occurrences: ${summary.totalOccurrences}`,
    `BUILD re-entries: ${summary.buildReentries}`,
    '',
    padRow(['Source Gate', 'Target Gate', 'Occurrences', 'Latest Outcome']),
    padRow(['-----------', '-----------', '-----------', '--------------']),
  ];
  for (const kickback of summary.pairs) {
    lines.push(padRow([
      kickback.from || '—',
      kickback.to || '—',
      String(kickback.occurrences),
      kickback.kickbackOutcome ?? '—',
    ]));
  }
  return lines.join('\n');
}

function renderBuildReviewMetrics(events: ParsedEvent[]): string {
  const lines = ['## Build Review Metrics', ''];
  const results = events.filter((event) => event.type === 'build_review_rubric_result');
  const skips = events.filter((event) => event.type === 'build_review_rubric_skipped');
  const cacheHits = events.filter((event) => event.type === 'build_review_cache_hit').length;
  const infrastructureFailures = events.filter((event) => event.type === 'build_review_rubric_infrastructure_failure').length;
  const verdicts = events.filter((event) => event.type === 'build_review_outer_verdict');
  const firstPass = verdicts.findIndex((event) => event.effectiveVerdict === 'PASS');
  if (results.length === 0 && skips.length === 0 && cacheHits === 0 && firstPass === -1) return `${lines.join('\n')}No build-review metrics recorded`;
  lines.push(`Effective laps-to-pass: ${firstPass === -1 ? 'not reached' : firstPass + 1}`);
  const skipReasons = new Map<string, number>();
  for (const skip of skips) {
    const reason = typeof skip.reason === 'string' ? skip.reason : 'unspecified';
    skipReasons.set(reason, (skipReasons.get(reason) ?? 0) + 1);
  }
  lines.push(`Reduced coverage (skipped, not pass): ${skips.length}`);
  if (skipReasons.size > 0) {
    lines.push(`Skip reasons: ${[...skipReasons.entries()].map(([reason, count]) => `${reason}=${count}`).join(', ')}`);
  }
  lines.push(`Cache hits: ${cacheHits}`);
  const rates = new Map<string, { failures: number; judged: number }>();
  for (const result of results) {
    const rubric = typeof result.rubric === 'string' ? result.rubric : 'unknown';
    const rate = rates.get(rubric) ?? { failures: 0, judged: 0 };
    rate.judged++;
    if (result.verdict === 'FAIL') rate.failures++;
    rates.set(rubric, rate);
  }
  for (const [rubric, rate] of rates) lines.push(`Raw ${rubric}: failures=${rate.failures}/${rate.judged}`);
  lines.push(`Rubric infrastructure failures: ${infrastructureFailures}`);
  return lines.join('\n');
}

// ─── Section: Operator Park Boundaries ──────────────────────────────────────

function renderOperatorParkBoundaries(events: ParsedEvent[]): string {
  const lines: string[] = ['## Operator Park Boundaries', ''];
  const rows: string[][] = [];

  for (const event of events) {
    if (event.type !== 'operator_park_boundary') continue;
    if (typeof event.featureSlug !== 'string') continue;
    if (typeof event.boundary !== 'object' || event.boundary === null) continue;

    const boundary = event.boundary as Record<string, unknown>;
    if (boundary.kind === 'pre-first-unit') {
      rows.push([event.featureSlug, 'pre-first-unit', '—']);
    } else if (
      (boundary.kind === 'step' || boundary.kind === 'group') &&
      typeof boundary.name === 'string'
    ) {
      rows.push([event.featureSlug, boundary.kind, boundary.name]);
    } else if (
      boundary.kind === 'attempt' &&
      typeof boundary.step === 'string' &&
      typeof boundary.attempt === 'number'
    ) {
      const settledUnit = boundary.member === undefined
        ? `attempt ${boundary.attempt} for step ${boundary.step}`
        : typeof boundary.member === 'string'
          ? `attempt ${boundary.attempt} for group step ${boundary.step} member ${boundary.member}`
          : undefined;
      if (settledUnit !== undefined) rows.push([event.featureSlug, 'attempt', settledUnit]);
    }
  }

  if (rows.length === 0) {
    lines.push('No operator park boundaries recorded');
    return lines.join('\n');
  }

  lines.push(padRow(['Feature', 'Boundary Type', 'Settled Unit']));
  lines.push(padRow(['-------', '-------------', '------------']));
  for (const row of rows) lines.push(padRow(row));
  return lines.join('\n');
}

// ─── Section: Step Durations ──────────────────────────────────────────────────

interface DurationRow {
  step: string;
  durationMs: number | null;
}

function renderDurations(events: ParsedEvent[]): string {
  // Collect start timestamps by execution correlation key.
  const startTimes = new Map<string, { label: string; at: number }>();
  const completeTimes = new Map<string, { at: number; activeDurationMs?: number }>();

  for (const evt of events) {
    const identity = renderedEventIdentity(evt);
    if (!identity) continue;
    if (evt.type === 'step_started') {
      startTimes.set(identity.correlationKey, { label: identity.subjectLabel, at: new Date(evt.ts).getTime() });
    } else if (evt.type === 'step_completed') {
      const durationMs = activeIntervalDuration(evt);
      completeTimes.set(identity.correlationKey, {
        at: new Date(evt.ts).getTime(),
        ...(durationMs === undefined ? {} : { activeDurationMs: durationMs }),
      });
    }
  }

  // Build rows for all started steps
  const rows: DurationRow[] = [];
  for (const [key, start] of startTimes.entries()) {
    const completed = completeTimes.get(key);
    rows.push({
      step: start.label,
      durationMs: completed !== undefined
        ? completed.activeDurationMs ?? completed.at - start.at
        : null,
    });
  }

  // Sort descending by duration (null → end)
  rows.sort((a, b) => {
    if (a.durationMs === null && b.durationMs === null) return 0;
    if (a.durationMs === null) return 1;
    if (b.durationMs === null) return -1;
    return b.durationMs - a.durationMs;
  });

  const lines: string[] = ['## Step Durations', ''];
  lines.push(padRow(['Step', 'Duration (ms)']));
  lines.push(padRow(['----', '-------------']));
  for (const row of rows) {
    lines.push(padRow([row.step, row.durationMs !== null ? String(row.durationMs) : '—']));
  }

  return lines.join('\n');
}

// ─── Section: Retry Hotspots ──────────────────────────────────────────────────

interface RetryRow {
  step: string;
  count: number;
  topReason: string;
  failed: boolean;
  refused: boolean;
}

function renderRetries(events: ParsedEvent[]): string {
  // Collect retry counts and reasons per execution correlation key.
  const retryCounts = new Map<string, number>();
  const retryReasons = new Map<string, Map<string, number>>();
  const failedSteps = new Set<string>();
  const refusedSteps = new Set<string>();
  const completedSteps = new Set<string>();
  const labels = new Map<string, string>();

  for (const evt of events) {
    const identity = renderedEventIdentity(evt);
    if (!identity) continue;
    const key = identity.correlationKey;
    labels.set(key, identity.subjectLabel);
    if (evt.type === 'step_retry') {
      retryCounts.set(key, (retryCounts.get(key) ?? 0) + 1);
      const reason = evt.reason ?? 'unknown';
      let reasons = retryReasons.get(key);
      if (!reasons) {
        reasons = new Map();
        retryReasons.set(key, reasons);
      }
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    } else if (evt.type === 'step_failed') {
      failedSteps.add(key);
    } else if (evt.type === 'step_refused') {
      refusedSteps.add(key);
    } else if (evt.type === 'step_completed') {
      completedSteps.add(key);
    }
  }

  const lines: string[] = ['## Retry Hotspots', ''];

  // A refusal is a first-attempt outcome: needs-human and validation-verdict
  // refusals commonly carry zero retries. Seeding rows from retry counts alone
  // dropped them from the report entirely, so a refused step read as absent.
  const refusedWithoutRetries = [...refusedSteps].filter(
    (key) => !retryCounts.has(key) && !completedSteps.has(key),
  );
  if (retryCounts.size === 0 && refusedWithoutRetries.length === 0) {
    lines.push('No retries recorded');
    return lines.join('\n');
  }

  lines.push(padRow(['Step', 'Retries', 'Top Reason', 'Status']));
  lines.push(padRow(['----', '-------', '----------', '------']));

  // Sort by count descending
  const rows: RetryRow[] = [];
  for (const [key, count] of retryCounts.entries()) {
    const reasons = retryReasons.get(key) ?? new Map();
    let topReason = '';
    let topCount = 0;
    for (const [r, c] of reasons.entries()) {
      if (c > topCount) {
        topCount = c;
        topReason = r;
      }
    }
    const failed = failedSteps.has(key) && !completedSteps.has(key);
    rows.push({
      step: labels.get(key) ?? 'unknown',
      count,
      topReason,
      failed,
      refused: refusedSteps.has(key) && !completedSteps.has(key),
    });
  }
  for (const key of refusedWithoutRetries) {
    rows.push({ step: labels.get(key) ?? 'unknown', count: 0, topReason: '', failed: false, refused: true });
  }
  rows.sort((a, b) => b.count - a.count);

  for (const row of rows) {
    const statusLabel = row.failed ? '(failed)' : row.refused ? '(refused)' : 'ok';
    lines.push(padRow([row.step, String(row.count), row.topReason, statusLabel]));
  }

  return lines.join('\n');
}

// ─── Section: Token Spend ─────────────────────────────────────────────────────

interface TokenRow {
  step: string;
  preferredProvider?: string;
  actualProvider?: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

function renderTokenSpend(events: ParsedEvent[]): string {
  const rows: TokenRow[] = [];
  const tracker = new DispatchMeteringTracker();

  for (const evt of events) {
    const dispatch = tracker.observe(evt);
    const identity = renderedEventIdentity(evt);
    if (dispatch && identity && dispatch.tokenUsage) {
      const usage = dispatch.tokenUsage;
      rows.push({
        step: identity.subjectLabel,
        preferredProvider:
          typeof evt.preferredProvider === 'string'
            ? evt.preferredProvider
            : undefined,
        actualProvider:
          typeof evt.actualProvider === 'string'
            ? evt.actualProvider
            : dispatch.provider,
        input: usage.input,
        output: usage.output,
        cacheRead: usage.cacheRead ?? 0,
        cacheCreation: usage.cacheCreation ?? 0,
      });
    }
  }

  const lines: string[] = ['## Token Spend', ''];

  if (rows.length === 0) {
    lines.push('No token data recorded');
    return lines.join('\n');
  }

  lines.push(padRow([
    'Step',
    'Preferred Provider',
    'Actual Provider',
    'Input',
    'Output',
    'CacheRead',
    'CacheCreation',
  ]));
  lines.push(padRow([
    '----',
    '------------------',
    '---------------',
    '-----',
    '------',
    '---------',
    '-------------',
  ]));

  // Sort by total tokens descending
  rows.sort((a, b) => (b.input + b.output) - (a.input + a.output));

  for (const row of rows) {
    lines.push(padRow([
      row.step,
      row.preferredProvider ?? '—',
      row.actualProvider ?? '—',
      String(row.input),
      String(row.output),
      String(row.cacheRead),
      String(row.cacheCreation),
    ]));
  }

  return lines.join('\n');
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function padRow(cols: string[]): string {
  return cols.map((c) => c.padEnd(20)).join('  ').trimEnd();
}
