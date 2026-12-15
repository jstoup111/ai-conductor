// Covers: task:1, task:2, task:3, task:5, task:16, task:18
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  renderReport,
  ReportError,
  parseEvents,
  aggregateDurations,
  aggregateTokens,
  aggregateHalts,
  aggregateKickbacks,
  aggregateRetryHotspots,
  summarizeKickbacks,
} from '../../src/engine/report-renderer.js';
import { computeTimingRollup } from '../../src/engine/timing-rollup.js';
import { computeCostRollup } from '../../src/engine/cost-rollup.js';
import { EventPersister } from '../../src/engine/event-persister.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

// Helper: build a JSONL line from event + timestamp offset in ms
function makeEvent(event: Record<string, unknown>, ts: string): string {
  return JSON.stringify({ ...event, ts });
}

function makeLines(events: Array<{ event: Record<string, unknown>; ts: string }>): string {
  return events.map((e) => makeEvent(e.event, e.ts)).join('\n') + '\n';
}

/** Capture a feature tree's complete recursive listing and exact file bytes. */
async function snapshotTree(
  directory: string,
  relativePath = '',
): Promise<
  Array<{
    path: string;
    kind: 'directory' | 'file';
    bytes?: Buffer;
  }>
> {
  const entries = await readdir(directory, { withFileTypes: true });
  const snapshot: Array<{ path: string; kind: 'directory' | 'file'; bytes?: Buffer }> = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const path = join(relativePath, entry.name);
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      snapshot.push({ path, kind: 'directory' });
      snapshot.push(...(await snapshotTree(fullPath, path)));
    } else {
      snapshot.push({ path, kind: 'file', bytes: await readFile(fullPath) });
    }
  }
  return snapshot;
}

describe('report-renderer', () => {
  let tempDir: string;
  let eventsPath: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'report-renderer-test-'));
    eventsPath = join(tempDir, 'events.jsonl');
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('renders raw rubric, cache, and explicit skipped-not-pass metrics', async () => {
    await writeFile(
      eventsPath,
      makeLines([
        {
          event: { type: 'build_review_rubric_result', rubric: 'scope', verdict: 'FAIL' },
          ts: '2026-01-01T00:00:00.000Z',
        },
        {
          event: { type: 'build_review_rubric_skipped', rubric: 'wiring', reason: 'missing-entry-points' },
          ts: '2026-01-01T00:00:01.000Z',
        },
        { event: { type: 'build_review_cache_hit', rubric: 'tautology' }, ts: '2026-01-01T00:00:02.000Z' },
        {
          event: { type: 'build_review_outer_verdict', lapId: 'lap-1', effectiveVerdict: 'PASS' },
          ts: '2026-01-01T00:00:03.000Z',
        },
      ]),
      'utf8',
    );

    expect(renderReport(eventsPath)).toContain(
      'Effective laps-to-pass: 1\nReduced coverage (skipped, not pass): 1\nSkip reasons: missing-entry-points=1\nCache hits: 1\nRaw scope: failures=1/1',
    );
  });

  it('renders absent build-review data safely', async () => {
    await writeFile(eventsPath, '', 'utf8');
    expect(renderReport(eventsPath)).toContain('## Build Review Metrics\nNo build-review metrics recorded');
  });

  it('reports distinct policy findings and every pending operator stop', async () => {
    await writeFile(
      eventsPath,
      makeLines([
        {
          event: {
            type: 'prd_policy_finding_observed',
            findingId: 'finding-a',
            criterion: 'NC.1',
            outcome: 'policy-accept',
          },
          ts: '2026-01-01T00:00:00.000Z',
        },
        {
          event: { type: 'prd_policy_finding_observed', findingId: 'finding-b', criterion: 'NC.1', outcome: 'pending' },
          ts: '2026-01-01T00:00:01.000Z',
        },
        {
          event: { type: 'prd_policy_finding_observed', findingId: 'finding-b', criterion: 'NC.1', outcome: 'pending' },
          ts: '2026-01-01T00:00:02.000Z',
        },
        {
          event: { type: 'prd_policy_finding_observed', findingId: 'finding-b', criterion: 'NC.1', outcome: 'pending' },
          ts: '2026-01-01T00:00:03.000Z',
        },
      ]),
      'utf8',
    );
    expect(renderReport(eventsPath)).toContain(
      '## PRD Policy Coverage\n\nAutomatic resolutions: 1/2\nOperator stops: 3',
    );
  });

  it('counts a reused display criterion as a new finding identity', async () => {
    await writeFile(
      eventsPath,
      makeLines([
        {
          event: {
            type: 'prd_policy_finding_observed',
            findingId: 'notice',
            criterion: 'S1.1',
            outcome: 'policy-accept',
          },
          ts: '2026-01-01T00:00:00.000Z',
        },
        {
          event: { type: 'prd_policy_finding_observed', findingId: 'export', criterion: 'S1.1', outcome: 'pending' },
          ts: '2026-01-01T00:00:01.000Z',
        },
        {
          event: { type: 'prd_policy_finding_observed', findingId: 'duration', criterion: 'S1.1', outcome: 'pending' },
          ts: '2026-01-01T00:00:02.000Z',
        },
      ]),
      'utf8',
    );

    expect(renderReport(eventsPath)).toContain('Automatic resolutions: 1/3\nOperator stops: 2');
  });

  it('merges compose-owned land-gate rejections by timestamp and renders their per-gate counts and latest reasons', async () => {
    await writeFile(
      eventsPath,
      makeLines([
        { event: { type: 'step_started', step: 'build' }, ts: '2026-01-01T00:00:02.000Z' },
        {
          event: { type: 'land_gate_rejected', gate: 'stories-not-approved', reason: 'latest stories reason' },
          ts: '2026-01-01T00:00:04.000Z',
        },
      ]),
      'utf8',
    );
    await writeFile(
      join(tempDir, 'composer-events.jsonl'),
      makeLines([
        {
          event: { type: 'land_gate_rejected', gate: 'coherence', reason: 'coherence reason' },
          ts: '2026-01-01T00:00:01.000Z',
        },
        {
          event: { type: 'land_gate_rejected', gate: 'stories-not-approved', reason: 'older stories reason' },
          ts: '2026-01-01T00:00:03.000Z',
        },
      ]),
      'utf8',
    );

    const report = renderReport(eventsPath);

    expect(report).toMatch(
      /## Land-Gate Rejections[\s\S]*coherence\s+1\s+coherence reason[\s\S]*stories-not-approved\s+2\s+latest stories reason/,
    );
    expect(report.indexOf('coherence')).toBeLessThan(report.indexOf('stories-not-approved'));
  });

  it('leaves existing report sections unchanged when the sibling ledger is missing, empty, or partially malformed', async () => {
    const primary = makeLines([{ event: { type: 'step_completed', step: 'build' }, ts: '2026-01-01T00:00:00.000Z' }]);
    await writeFile(eventsPath, primary, 'utf8');
    const withoutSibling = renderReport(eventsPath);

    await writeFile(join(tempDir, 'composer-events.jsonl'), 'not json\n', 'utf8');
    expect(renderReport(eventsPath)).toBe(withoutSibling);

    await writeFile(
      join(tempDir, 'composer-events.jsonl'),
      `not json\n${makeLines([
        {
          event: { type: 'land_gate_rejected', gate: 'coherence', reason: 'recorded' },
          ts: '2026-01-01T00:00:01.000Z',
        },
      ])}`,
      'utf8',
    );
    expect(renderReport(eventsPath)).toContain('coherence');
  });

  it('renders an explicit empty Kickbacks state for an empty ledger', async () => {
    await writeFile(eventsPath, '', 'utf8');

    const report = renderReport(eventsPath);
    const kickbackSection = report.split('\n\n## Build Review Metrics')[0];

    expect(kickbackSection).toContain('## Kickbacks\n\nNo kickbacks recorded');
    expect(kickbackSection).not.toContain('Source Gate');
  });

  it('renders an explicit empty Kickbacks state when the ledger has no kickback events', async () => {
    await writeFile(
      eventsPath,
      makeLines([{ event: { type: 'step_completed', step: 'build' }, ts: '2026-01-01T00:00:00.000Z' }]),
      'utf8',
    );

    expect(renderReport(eventsPath)).toContain('## Kickbacks\n\nNo kickbacks recorded');
  });

  it('retains malformed kickbacks with em-dash source and target placeholders', async () => {
    await writeFile(
      eventsPath,
      makeLines([{ event: { type: 'kickback', from: 42, to: null }, ts: '2026-01-01T00:00:00.000Z' }]),
      'utf8',
    );

    expect(renderReport(eventsPath)).toMatch(/Total occurrences:\s*1[\s\S]*—\s+—\s+1/);
  });

  it('renders malformed and well-formed kickback occurrences together', async () => {
    await writeFile(
      eventsPath,
      makeLines([
        { event: { type: 'kickback', from: false, to: {} }, ts: '2026-01-01T00:00:00.000Z' },
        { event: { type: 'kickback', from: 'build_review', to: 'build' }, ts: '2026-01-01T00:00:01.000Z' },
      ]),
      'utf8',
    );

    const report = renderReport(eventsPath);

    expect(report).toMatch(/Total occurrences:\s*2[\s\S]*—\s+—\s+1[\s\S]*build_review\s+build\s+1/);
  });

  it('renders each kickback occurrence, BUILD re-entries, and source-target attribution before build-review metrics', async () => {
    await writeFile(
      eventsPath,
      makeLines([
        {
          event: {
            type: 'kickback',
            from: 'build_review',
            to: 'build',
            evidence: 'fix the report',
            count: 9,
            kickback_outcome: 'older outcome',
          },
          ts: '2026-01-01T00:00:00.000Z',
        },
        {
          event: {
            type: 'kickback',
            from: 'build_review',
            to: 'build',
            evidence: 'fix the report again',
            count: 10,
            kickback_outcome: 'latest outcome',
          },
          ts: '2026-01-01T00:00:01.000Z',
        },
      ]),
      'utf8',
    );

    const report = renderReport(eventsPath);

    expect(report).toMatch(
      /## Kickbacks[\s\S]*Total occurrences:\s*2[\s\S]*BUILD re-entries:\s*2[\s\S]*build_review\s+build\s+2\s+latest outcome/,
    );
    expect(report.indexOf('## Kickbacks')).toBeLessThan(report.indexOf('## Build Review Metrics'));
  });

  it('renders a source-gate row for each distinct build target pair', async () => {
    await writeFile(
      eventsPath,
      makeLines([
        { event: { type: 'kickback', from: 'build_review', to: 'build' }, ts: '2026-01-01T00:00:00.000Z' },
        { event: { type: 'kickback', from: 'manual_test', to: 'build' }, ts: '2026-01-01T00:00:01.000Z' },
        { event: { type: 'kickback', from: 'prd_audit', to: 'build' }, ts: '2026-01-01T00:00:02.000Z' },
      ]),
      'utf8',
    );

    const report = renderReport(eventsPath);

    expect(report).toMatch(/build_review\s+build\s+1[\s\S]*manual_test\s+build\s+1[\s\S]*prd_audit\s+build\s+1/);
  });

  it('renders non-build targets without counting them as BUILD re-entries', async () => {
    await writeFile(
      eventsPath,
      makeLines([
        { event: { type: 'kickback', from: 'build_review', to: 'build' }, ts: '2026-01-01T00:00:00.000Z' },
        { event: { type: 'kickback', from: 'finish', to: 'manual_test' }, ts: '2026-01-01T00:00:01.000Z' },
      ]),
      'utf8',
    );

    const report = renderReport(eventsPath);

    expect(report).toMatch(/BUILD re-entries:\s*1[\s\S]*build_review\s+build\s+1[\s\S]*finish\s+manual_test\s+1/);
  });

  it('reads production-persisted kickbacks from distinct source gates without writing the feature directory', async () => {
    const featureDir = join(tempDir, 'production-ledger');
    const ledgerPath = join(featureDir, '.pipeline', 'events.jsonl');
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(ledgerPath, events);
    persister.start();
    try {
      await events.emit({ type: 'kickback', from: 'build_review', to: 'build', count: 1 });
      await events.emit({ type: 'kickback', from: 'manual_test', to: 'build', count: 1 });
      await events.emit({ type: 'kickback', from: 'manual_test', to: 'build', count: 2 });
    } finally {
      persister.stop();
    }

    const beforeRender = await snapshotTree(featureDir);
    const report = renderReport(ledgerPath);
    const afterRender = await snapshotTree(featureDir);

    expect(report).toMatch(/manual_test\s+build\s+2[\s\S]*build_review\s+build\s+1/);
    expect(afterRender).toEqual(beforeRender);
  });

  it('renders kickback pairs in deterministic count, source, and target order', async () => {
    const records = [
      { event: { type: 'kickback', from: 'manual_test', to: 'build' }, ts: '2026-01-01T00:00:00.000Z' },
      { event: { type: 'kickback', from: 'build_review', to: 'build' }, ts: '2026-01-01T00:00:01.000Z' },
      { event: { type: 'kickback', from: 'build_review', to: 'build' }, ts: '2026-01-01T00:00:02.000Z' },
      { event: { type: 'kickback', from: 'finish', to: 'manual_test' }, ts: '2026-01-01T00:00:03.000Z' },
    ];
    const reorderedPath = join(tempDir, 'reordered-events.jsonl');
    await writeFile(eventsPath, makeLines(records), 'utf8');
    await writeFile(reorderedPath, makeLines([...records].reverse()), 'utf8');

    const kickbackSection = (path: string) => renderReport(path).split('\n\n## Build Review Metrics')[0];

    const sharedSection = kickbackSection(eventsPath);
    expect(sharedSection).toBe(kickbackSection(reorderedPath));
    expect(sharedSection).toMatch(
      /build_review\s+build\s+2[\s\S]*finish\s+manual_test\s+1[\s\S]*manual_test\s+build\s+1/,
    );
  });

  it('orders kickback summaries by descending occurrences, source, then target', () => {
    expect(
      summarizeKickbacks([
        { from: 'manual_test', to: 'build', count: 1 },
        { from: 'prd_audit', to: 'build', count: 1 },
        { from: 'build_review', to: 'build', count: 1 },
        { from: 'build_review', to: 'build', count: 1 },
        { from: 'prd_audit', to: 'acceptance_specs', count: 1 },
      ]).pairs,
    ).toEqual([
      { from: 'build_review', to: 'build', occurrences: 2 },
      { from: 'manual_test', to: 'build', occurrences: 1 },
      { from: 'prd_audit', to: 'acceptance_specs', occurrences: 1 },
      { from: 'prd_audit', to: 'build', occurrences: 1 },
    ]);
  });

  it('retains the latest recorded kickback outcome for a source-target pair', () => {
    expect(
      summarizeKickbacks([
        { from: 'build_review', to: 'build', count: 1, kickbackOutcome: 'older outcome' },
        { from: 'build_review', to: 'build', count: 1, kickbackOutcome: 'latest outcome' },
      ]),
    ).toEqual({
      totalOccurrences: 2,
      buildReentries: 2,
      pairs: [
        {
          from: 'build_review',
          to: 'build',
          occurrences: 2,
          kickbackOutcome: 'latest outcome',
        },
      ],
    });
  });

  it('keeps timing and cost rollups isolated while the report now reports persisted kickbacks', async () => {
    const baselineDir = join(tempDir, 'baseline');
    const kickbackDir = join(tempDir, 'with-kickback');
    const baseline = makeLines([
      {
        event: { type: 'step_started', step: 'build', activeInterval: { start: 0, end: 1_000 } },
        ts: '2026-01-01T00:00:00.000Z',
      },
      {
        event: {
          type: 'step_completed',
          step: 'build',
          activeInterval: { start: 0, end: 1_000 },
          tokenUsage: { input: 100, output: 50, costUsd: 0.01 },
        },
        ts: '2026-01-01T00:00:01.000Z',
      },
    ]);
    const withKickback = `${baseline}${makeLines([
      {
        event: { type: 'kickback', from: 'build_review', to: 'build', evidence: 'rerun build', count: 1 },
        ts: '2026-01-01T00:00:02.000Z',
      },
    ])}`;

    await Promise.all(
      [baselineDir, kickbackDir].map(async (dir, index) => {
        await mkdir(join(dir, '.pipeline'), { recursive: true });
        await writeFile(join(dir, '.pipeline', 'events.jsonl'), index === 0 ? baseline : withKickback, 'utf-8');
      }),
    );

    const baselineResults = [await computeTimingRollup(baselineDir), await computeCostRollup(baselineDir)];
    const kickbackResults = [await computeTimingRollup(kickbackDir), await computeCostRollup(kickbackDir)];

    expect(kickbackResults).toEqual(baselineResults);
    expect(renderReport(join(kickbackDir, '.pipeline', 'events.jsonl'))).toMatch(
      /## Kickbacks[\s\S]*build_review\s+build\s+1/,
    );
  });

  it('aggregates loop_halt records persisted through the event sink', async () => {
    const worktreeDir = join(tempDir, 'halted-feature');
    const ledgerPath = join(worktreeDir, '.pipeline', 'events.jsonl');
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(ledgerPath, events);
    persister.start();
    await events.emit({ type: 'loop_halt', reason: 'retry budget exhausted' });
    persister.stop();

    const halts = aggregateHalts(parseEvents(await readFile(ledgerPath, 'utf-8')));

    expect(halts).toEqual([{ reason: 'retry budget exhausted' }]);
  });

  async function persistHaltLedger(): Promise<string> {
    const ledgerPath = join(tempDir, 'halted-feature', '.pipeline', 'events.jsonl');
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(ledgerPath, events);
    persister.start();
    await events.emit({ type: 'loop_halt', step: 'build', reason: 'retry budget exhausted' });
    persister.stop();
    return ledgerPath;
  }

  it('uses unknown for persisted loop_halt records with a missing reason', async () => {
    const ledgerPath = await persistHaltLedger();
    const persisted = await readFile(ledgerPath, 'utf-8');
    await writeFile(ledgerPath, persisted.replace(',"reason":"retry budget exhausted"', ''), 'utf-8');

    const halts = aggregateHalts(parseEvents(await readFile(ledgerPath, 'utf-8')));

    expect(halts).toEqual([{ reason: 'unknown' }]);
  });

  it('uses unknown for persisted loop_halt records with a non-string reason', async () => {
    const ledgerPath = await persistHaltLedger();
    const persisted = await readFile(ledgerPath, 'utf-8');
    await writeFile(ledgerPath, persisted.replace('"retry budget exhausted"', '42'), 'utf-8');

    const halts = aggregateHalts(parseEvents(await readFile(ledgerPath, 'utf-8')));

    expect(halts).toEqual([{ reason: 'unknown' }]);
  });

  it('skips malformed JSONL while retaining persisted loop_halt records', async () => {
    const ledgerPath = await persistHaltLedger();
    const persisted = await readFile(ledgerPath, 'utf-8');
    await writeFile(ledgerPath, `not valid JSON\n${persisted}`, 'utf-8');
    const events = parseEvents(await readFile(ledgerPath, 'utf-8'));

    expect(events).toHaveLength(1);
    expect(aggregateHalts(events)).toEqual([{ reason: 'retry budget exhausted' }]);
  });

  // ─── Task 9: step durations table ─────────────────────────────────────────

  it('renders Step Durations table from step_started/step_completed pairs', async () => {
    const content = makeLines([
      { event: { type: 'step_started', step: 'bootstrap', index: 0 }, ts: '2026-01-01T00:00:00.000Z' },
      { event: { type: 'step_completed', step: 'bootstrap', status: 'done' }, ts: '2026-01-01T00:00:05.000Z' },
      { event: { type: 'step_started', step: 'stories', index: 1 }, ts: '2026-01-01T00:00:10.000Z' },
      { event: { type: 'step_completed', step: 'stories', status: 'done' }, ts: '2026-01-01T00:00:12.500Z' },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);

    expect(report).toContain('Step Durations');
    expect(report).toContain('bootstrap');
    expect(report).toContain('5000'); // ms
    expect(report).toContain('stories');
    expect(report).toContain('2500');
  });

  it('renders a configured member duration from its persisted active interval', async () => {
    const executionContext = {
      executionId: 'manual-test-execution',
      subject: { kind: 'configured-member', parentGroup: 'validation', member: 'manual_test' },
    };
    const slowerSiblingContext = {
      executionId: 'prd-audit-execution',
      subject: { kind: 'configured-member', parentGroup: 'validation', member: 'prd_audit' },
    };
    await writeFile(
      eventsPath,
      makeLines([
        {
          event: { type: 'step_started', step: 'validation', index: 0, executionContext },
          ts: '2026-01-01T00:00:00.000Z',
        },
        {
          event: { type: 'step_started', step: 'validation', index: 0, executionContext: slowerSiblingContext },
          ts: '2026-01-01T00:00:00.000Z',
        },
        {
          event: {
            type: 'step_completed',
            step: 'validation',
            status: 'done',
            executionContext: slowerSiblingContext,
            activeInterval: { durationMs: 4_000 },
          },
          ts: '2026-01-01T00:00:04.000Z',
        },
        {
          event: {
            type: 'step_completed',
            step: 'validation',
            status: 'done',
            executionContext,
            activeInterval: { durationMs: 1_000 },
          },
          ts: '2026-01-01T00:00:05.000Z',
        },
      ]),
      'utf-8',
    );

    const report = renderReport(eventsPath);

    expect(report).toMatch(/configured:validation\/manual_test\s+1000/);
    expect(report).not.toMatch(/configured:validation\/manual_test\s+5000/);
  });

  it('keeps legacy context-free duration rendering on timestamp fallback', async () => {
    await writeFile(
      eventsPath,
      makeLines([
        { event: { type: 'step_started', step: 'bootstrap', index: 0 }, ts: '2026-01-01T00:00:00.000Z' },
        { event: { type: 'step_completed', step: 'bootstrap', status: 'done' }, ts: '2026-01-01T00:00:05.000Z' },
      ]),
      'utf-8',
    );

    const report = renderReport(eventsPath);

    expect(report).toMatch(/bootstrap\s+5000/);
  });

  it('keeps configured members of one parent group distinct in duration and retry aggregates', () => {
    const member = (executionId: string, name: string) => ({
      executionId,
      subject: { kind: 'configured-member', parentGroup: 'explore', member: name },
    });
    const events = parseEvents(
      makeLines([
        {
          event: {
            type: 'step_started',
            step: 'explore',
            index: 0,
            executionContext: member('manual-execution', 'manual_test'),
          },
          ts: '2026-01-01T00:00:00.000Z',
        },
        {
          event: {
            type: 'step_started',
            step: 'explore',
            index: 0,
            executionContext: member('audit-execution', 'prd_audit'),
          },
          ts: '2026-01-01T00:00:01.000Z',
        },
        {
          event: {
            type: 'step_retry',
            step: 'explore',
            attempt: 2,
            maxAttempts: 3,
            reason: 'manual retry',
            executionContext: member('manual-execution', 'manual_test'),
          },
          ts: '2026-01-01T00:00:02.000Z',
        },
        {
          event: {
            type: 'step_completed',
            step: 'explore',
            status: 'done',
            executionContext: member('manual-execution', 'manual_test'),
          },
          ts: '2026-01-01T00:00:03.000Z',
        },
        {
          event: {
            type: 'step_retry',
            step: 'explore',
            attempt: 2,
            maxAttempts: 3,
            reason: 'audit retry',
            executionContext: member('audit-execution', 'prd_audit'),
          },
          ts: '2026-01-01T00:00:04.000Z',
        },
        {
          event: {
            type: 'step_completed',
            step: 'explore',
            status: 'done',
            executionContext: member('audit-execution', 'prd_audit'),
          },
          ts: '2026-01-01T00:00:06.000Z',
        },
      ]),
    );

    expect(aggregateDurations(events)).toEqual({
      'configured:explore/manual_test': 3_000,
      'configured:explore/prd_audit': 5_000,
    });
    expect(aggregateRetryHotspots(events)).toEqual([
      { step: 'configured:explore/manual_test', count: 1, topReason: 'manual retry' },
      { step: 'configured:explore/prd_audit', count: 1, topReason: 'audit retry' },
    ]);
  });

  // ─── #647 D3: kickback_outcome discriminator surfaced by aggregateKickbacks ──

  it('aggregateKickbacks surfaces kickback_outcome as kickbackOutcome when the event carries it', () => {
    const events = parseEvents(
      makeLines([
        {
          event: {
            type: 'kickback',
            from: 'architecture_review_as_built',
            to: 'build',
            evidence: 'test:as-built-gap→build',
            count: 1,
            kickback_outcome: 'did-work (commits abc1234..def5678 / resolved +1)',
          },
          ts: '2026-01-01T00:00:00.000Z',
        },
      ]),
    );

    const kickbacks = aggregateKickbacks(events);

    expect(kickbacks).toHaveLength(1);
    expect(kickbacks[0].kickbackOutcome).toBe('did-work (commits abc1234..def5678 / resolved +1)');
  });

  it('aggregateKickbacks omits kickbackOutcome when the event carries none', () => {
    const events = parseEvents(
      makeLines([
        {
          event: {
            type: 'kickback',
            from: 'conflict_check',
            to: 'architecture_review',
            evidence: 'missing seam',
            count: 1,
          },
          ts: '2026-01-01T00:00:00.000Z',
        },
      ]),
    );

    const kickbacks = aggregateKickbacks(events);

    expect(kickbacks).toHaveLength(1);
    expect(kickbacks[0].kickbackOutcome).toBeUndefined();
  });

  it('reads legacy kickback records without convergenceCredit unchanged', () => {
    const legacyKickback = {
      type: 'kickback',
      from: 'conflict_check',
      to: 'architecture_review',
      evidence: 'missing seam',
      count: 1,
    };

    const kickbacks = aggregateKickbacks(
      parseEvents(makeLines([{ event: legacyKickback, ts: '2026-01-01T00:00:00.000Z' }])),
    );

    expect(kickbacks).toEqual([
      {
        from: 'conflict_check',
        to: 'architecture_review',
        evidence: 'missing seam',
        count: 1,
      },
    ]);
  });

  it('sorts Step Durations table descending by duration', async () => {
    const content = makeLines([
      { event: { type: 'step_started', step: 'stories', index: 1 }, ts: '2026-01-01T00:00:00.000Z' },
      { event: { type: 'step_completed', step: 'stories', status: 'done' }, ts: '2026-01-01T00:00:02.000Z' },
      { event: { type: 'step_started', step: 'bootstrap', index: 0 }, ts: '2026-01-01T00:00:10.000Z' },
      { event: { type: 'step_completed', step: 'bootstrap', status: 'done' }, ts: '2026-01-01T00:00:20.000Z' },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);
    const bootstrapPos = report.indexOf('bootstrap');
    const storiesPos = report.indexOf('stories');

    // bootstrap (10s) > stories (2s) — bootstrap should appear first
    expect(bootstrapPos).toBeLessThan(storiesPos);
  });

  it('shows em-dash for steps with no completion event', async () => {
    const content = makeLines([
      { event: { type: 'step_started', step: 'bootstrap', index: 0 }, ts: '2026-01-01T00:00:00.000Z' },
      // No step_completed for bootstrap
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);
    expect(report).toContain('bootstrap');
    expect(report).toContain('—');
  });

  // ─── Task 10: missing events.jsonl → ReportError ──────────────────────────

  it('throws ReportError when events.jsonl does not exist', () => {
    const missingPath = join(tempDir, 'nonexistent', 'events.jsonl');
    expect(() => renderReport(missingPath)).toThrow(ReportError);
  });

  it('ReportError message mentions the file path', () => {
    const missingPath = join(tempDir, 'nonexistent', 'events.jsonl');
    try {
      renderReport(missingPath);
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ReportError);
      expect((err as ReportError).message).toContain(missingPath);
    }
  });

  it('ReportError is an instance of Error', () => {
    const err = new ReportError('/path/events.jsonl');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('ReportError');
  });

  // ─── Task 11: retry hotspots table ────────────────────────────────────────

  it('renders Retry Hotspots table when step_retry events present', async () => {
    const content = makeLines([
      { event: { type: 'step_started', step: 'bootstrap', index: 0 }, ts: '2026-01-01T00:00:00.000Z' },
      {
        event: { type: 'step_retry', step: 'bootstrap', attempt: 1, maxAttempts: 3, reason: 'rate limit' },
        ts: '2026-01-01T00:00:01.000Z',
      },
      {
        event: { type: 'step_retry', step: 'bootstrap', attempt: 2, maxAttempts: 3, reason: 'rate limit' },
        ts: '2026-01-01T00:00:02.000Z',
      },
      { event: { type: 'step_completed', step: 'bootstrap', status: 'done' }, ts: '2026-01-01T00:00:10.000Z' },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);
    expect(report).toContain('Retry Hotspots');
    expect(report).toContain('bootstrap');
    expect(report).toContain('2'); // retry count
    expect(report).toContain('rate limit');
  });

  it('shows "No retries recorded" when no step_retry events', async () => {
    const content = makeLines([
      { event: { type: 'step_started', step: 'bootstrap', index: 0 }, ts: '2026-01-01T00:00:00.000Z' },
      { event: { type: 'step_completed', step: 'bootstrap', status: 'done' }, ts: '2026-01-01T00:00:05.000Z' },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);
    expect(report).toContain('Retry Hotspots');
    expect(report).toContain('No retries recorded');
  });

  it('shows "(refused)" for a first-attempt refusal that never retried', async () => {
    // A needs-human or validation-verdict refusal typically carries zero
    // retries. Seeding rows from retry counts alone dropped it from the report.
    const content = makeLines([
      { event: { type: 'step_started', step: 'acceptance_specs', index: 1 }, ts: '2026-01-01T00:00:00.000Z' },
      {
        event: {
          type: 'step_refused',
          step: 'acceptance_specs',
          kind: 'needs-human',
          reason: 'operator judgement required',
        },
        ts: '2026-01-01T00:00:02.000Z',
      },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);
    expect(report).toContain('acceptance_specs');
    expect(report).toContain('(refused)');
    expect(report).not.toContain('No retries recorded');
  });

  // ─── Task 12: failed step with retries shown as "(failed)" ───────────────

  it('shows "(failed)" for step with retries but no step_completed', async () => {
    const content = makeLines([
      { event: { type: 'step_started', step: 'stories', index: 1 }, ts: '2026-01-01T00:00:00.000Z' },
      {
        event: { type: 'step_retry', step: 'stories', attempt: 1, maxAttempts: 2, reason: 'timeout' },
        ts: '2026-01-01T00:00:01.000Z',
      },
      {
        event: { type: 'step_failed', step: 'stories', error: 'max retries exhausted', retryCount: 1 },
        ts: '2026-01-01T00:00:02.000Z',
      },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);
    expect(report).toContain('stories');
    expect(report).toContain('(failed)');
  });

  // ─── Task 13: token spend table ──────────────────────────────────────────

  it('renders Token Spend table from step_completed tokenUsage', async () => {
    const content = makeLines([
      { event: { type: 'step_started', step: 'bootstrap', index: 0 }, ts: '2026-01-01T00:00:00.000Z' },
      {
        event: { type: 'step_completed', step: 'bootstrap', status: 'done', tokenUsage: { input: 100, output: 50 } },
        ts: '2026-01-01T00:00:05.000Z',
      },
      { event: { type: 'step_started', step: 'stories', index: 1 }, ts: '2026-01-01T00:00:10.000Z' },
      {
        event: {
          type: 'step_completed',
          step: 'stories',
          status: 'done',
          tokenUsage: { input: 200, output: 75, cacheRead: 30 },
        },
        ts: '2026-01-01T00:00:15.000Z',
      },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);
    expect(report).toContain('Token Spend');
    expect(report).toContain('bootstrap');
    expect(report).toContain('100');
    expect(report).toContain('50');
    expect(report).toContain('stories');
    expect(report).toContain('200');
    expect(report).toContain('75');
  });

  it('renders preferred and actual providers for mixed-provider token spend while preserving legacy rows', async () => {
    const content = makeLines([
      {
        event: {
          type: 'step_completed',
          step: 'plan',
          status: 'done',
          preferredProvider: 'codex',
          actualProvider: 'claude',
          tokenUsage: { input: 100, output: 20 },
        },
        ts: '2026-01-01T00:00:05.000Z',
      },
      {
        event: {
          type: 'step_completed',
          step: 'build',
          status: 'done',
          preferredProvider: 'codex',
          actualProvider: 'codex',
          tokenUsage: { input: 50, output: 10 },
        },
        ts: '2026-01-01T00:00:10.000Z',
      },
      {
        event: {
          type: 'step_completed',
          step: 'legacy',
          status: 'done',
          tokenUsage: { input: 10, output: 5 },
        },
        ts: '2026-01-01T00:00:15.000Z',
      },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);

    expect(report).toMatch(
      /Step\s+Preferred Provider\s+Actual Provider\s+Input\s+Output[\s\S]*plan\s+codex\s+claude\s+100\s+20[\s\S]*build\s+codex\s+codex\s+50\s+10[\s\S]*legacy\s+—\s+—\s+10\s+5/,
    );
  });

  it('includes failed provider attempts in Token Spend and counts a success once', async () => {
    const content = makeLines([
      {
        event: {
          type: 'provider_attempt',
          step: 'build',
          provider: 'pi',
          outcome: 'failure',
          invoked: true,
          tokenUsage: { input: 9000, output: 800, costUsd: 48.5, costSource: 'provider' },
        },
        ts: '2026-01-01T00:00:01.000Z',
      },
      {
        event: {
          type: 'provider_attempt',
          step: 'build',
          provider: 'claude',
          outcome: 'success',
          invoked: true,
          tokenUsage: { input: 300, output: 40, costUsd: 1.25, costSource: 'provider' },
        },
        ts: '2026-01-01T00:00:04.000Z',
      },
      {
        event: {
          type: 'step_completed',
          step: 'build',
          status: 'done',
          actualProvider: 'claude',
          tokenUsage: { input: 300, output: 40, costUsd: 1.25, costSource: 'provider' },
        },
        ts: '2026-01-01T00:00:05.000Z',
      },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);

    expect(report).toMatch(/build\s+—\s+pi\s+9000\s+800/);
    expect(report.match(/build\s+—\s+claude\s+300\s+40/g)).toHaveLength(1);
    expect(aggregateTokens(parseEvents(content))).toEqual({ input: 9300, output: 840, cacheRead: 0, cacheCreation: 0 });
  });

  it('shows "No token data recorded" when no step_completed has tokenUsage', async () => {
    const content = makeLines([
      { event: { type: 'step_started', step: 'bootstrap', index: 0 }, ts: '2026-01-01T00:00:00.000Z' },
      { event: { type: 'step_completed', step: 'bootstrap', status: 'done' }, ts: '2026-01-01T00:00:05.000Z' },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);
    expect(report).toContain('Token Spend');
    expect(report).toContain('No token data recorded');
  });

  it('reports exact serial, group, and pre-first operator park boundaries', async () => {
    const content = makeLines([
      {
        event: {
          type: 'operator_park_boundary',
          featureSlug: 'serial-feature',
          boundary: { kind: 'step', name: 'memory' },
        },
        ts: '2026-01-01T00:00:01.000Z',
      },
      {
        event: {
          type: 'operator_park_boundary',
          featureSlug: 'group-feature',
          boundary: { kind: 'group', name: 'ship-validation' },
        },
        ts: '2026-01-01T00:00:02.000Z',
      },
      {
        event: {
          type: 'operator_park_boundary',
          featureSlug: 'early-feature',
          boundary: { kind: 'pre-first-unit' },
        },
        ts: '2026-01-01T00:00:03.000Z',
      },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);

    expect(report).toContain('## Operator Park Boundaries');
    expect(report).toMatch(/serial-feature\s+step\s+memory/);
    expect(report).toMatch(/group-feature\s+group\s+ship-validation/);
    expect(report).toMatch(/early-feature\s+pre-first-unit\s+—/);
    expect(report).not.toMatch(/\b(?:DONE|HALT|ERROR)\b/);
  });

  it('reports serial and group-member attempt operator park boundaries', async () => {
    const content = makeLines([
      {
        event: {
          type: 'operator_park_boundary',
          featureSlug: 'serial-attempt-feature',
          boundary: { kind: 'attempt', step: 'build', attempt: 2 },
        },
        ts: '2026-01-01T00:00:01.000Z',
      },
      {
        event: {
          type: 'operator_park_boundary',
          featureSlug: 'member-attempt-feature',
          boundary: { kind: 'attempt', step: 'ship', attempt: 3, member: 'architecture_review_as_built' },
        },
        ts: '2026-01-01T00:00:02.000Z',
      },
    ]);
    await writeFile(eventsPath, content, 'utf-8');

    const report = renderReport(eventsPath);

    expect(report).toMatch(/serial-attempt-feature\s+attempt\s+attempt 2 for step build/);
    expect(report).toMatch(
      /member-attempt-feature\s+attempt\s+attempt 3 for group step ship member architecture_review_as_built/,
    );
    expect(report).not.toContain('No operator park boundaries recorded');
  });
});
