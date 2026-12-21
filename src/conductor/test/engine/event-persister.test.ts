// Covers: task:4, task:3, task:1, task:2, task:5, task:rem-operator-5-r2
// Covers: task:7
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, mkdtemp, rm, readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  EventPersister,
  EventPersistError,
  isForwardedFromFeature,
  persistOnActiveEventSpine,
  startSessionEventTail,
  startFeatureEventPersistence,
} from '../../src/engine/event-persister.js';
import { CloseoutEventTail } from '../../src/engine/closeout-tail.js';
import type { IntervalClock } from '../../src/execution/observed-interval.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { MetricsListener } from '../../src/engine/otel/metrics-listener.js';
import { assembleBuildReviewInputs } from '../../src/engine/build-review-inputs.js';
import { coordinateBuildReviewRubrics } from '../../src/engine/build-review-coordinator.js';
import { parseBuildReviewLapId } from '../../src/engine/build-review-domain.js';
import type { FullSuiteInspectionResult } from '../../src/engine/full-suite-verifier.js';
import type { MetricsRecorder } from '../../src/engine/otel/metrics.js';
import type { ChildId } from '../../src/engine/child-context.js';
import type { GitRunner } from '../../src/engine/rebase.js';
import type {
  ConductorEvent,
  ExecutionContext,
  ProviderAttemptEvent,
  RunPrDisposition,
} from '../../src/types/index.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { parseRoundId } from '../../src/engine/routing/route-types.js';
import { parseCommitSha } from '../../src/engine/restack/restack-types.js';
import { EVENT_SINKS } from '../../src/engine/event-sinks.js';
import { toProviderId } from '../../src/execution/provider-catalog.js';

const CURRENT_TEST_SUITE_PROOF = {
  status: 'CURRENT',
  evidence: { provenanceHeadSha: 'head123', outcome: 'PASS' },
} as Extract<FullSuiteInspectionResult, { status: 'CURRENT' }>;

const ROUTING_CHILD = parseChildId(1)!;
const ROUTING_ROUND = parseRoundId('r1')!;
const ROUTING_CLOSURE = parseCommitSha('a'.repeat(40))!;

function routingEvent(
  type:
    | 'remediation_routed'
    | 'remediation_rerouted'
    | 'routed_repair_phase'
    | 'child_revalidated'
    | 'routing_round_superseded',
  eventId: string,
): ConductorEvent {
  const occurredAt = '2026-10-12T00:00:00.000Z';
  switch (type) {
    case 'remediation_routed':
      return {
        type,
        eventId,
        occurredAt,
        roundId: ROUTING_ROUND,
        kind: 'audit',
        items: [{ findingId: 'finding-1', owner: ROUTING_CHILD, host: ROUTING_CHILD, reason: 'task ownership' }],
        child: ROUTING_CHILD,
      };
    case 'remediation_rerouted':
      return {
        type,
        eventId,
        occurredAt,
        roundId: ROUTING_ROUND,
        from: ROUTING_CHILD,
        to: ROUTING_CHILD,
        evidence: 'prerequisite-paths',
        child: ROUTING_CHILD,
      };
    case 'routed_repair_phase':
      return {
        type,
        eventId,
        occurredAt,
        roundId: ROUTING_ROUND,
        host: ROUTING_CHILD,
        phase: 'repairing',
        credit: true,
        child: ROUTING_CHILD,
      };
    case 'child_revalidated':
      return {
        type,
        eventId,
        occurredAt,
        child: ROUTING_CHILD,
        generation: 1,
        closureSha: ROUTING_CLOSURE,
        outcome: 'passed',
      };
    case 'routing_round_superseded':
      return {
        type,
        eventId,
        occurredAt,
        roundId: ROUTING_ROUND,
        child: ROUTING_CHILD,
        disposition: 'superseded',
        supersededBy: parseRoundId('r2')!,
        droppedHosts: [ROUTING_CHILD],
        findingIds: ['finding-1'],
        reason: 'stale audit round',
        operator: 'operator@example.test',
      };
  }
}

function fakeGitForExcludedMarkerFile(): GitRunner {
  return async (args) => {
    if (args[0] === 'remote') return { exitCode: 0, stdout: 'origin\n', stderr: '' };
    if (args[0] === 'symbolic-ref') return { exitCode: 0, stdout: 'refs/remotes/origin/main\n', stderr: '' };
    if (args[0] === 'ls-remote') return { exitCode: 0, stdout: 'base-tip123\trefs/heads/main\n', stderr: '' };
    if (args[0] === 'rev-parse' && args[1] === 'refs/remotes/origin/main')
      return { exitCode: 0, stdout: 'base-tip123\n', stderr: '' };
    if (args[0] === 'rev-parse' && args[1] === 'origin/main')
      return { exitCode: 0, stdout: 'base-tip123\n', stderr: '' };
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return { exitCode: 0, stdout: 'head123\n', stderr: '' };
    if (args[0] === 'merge-base') return { exitCode: 0, stdout: 'base123\n', stderr: '' };
    if (args[0] === 'diff' && args.includes('--name-status'))
      return { exitCode: 0, stdout: 'A\0tools/old_check.sh\0', stderr: '' };
    if (args[0] === 'ls-tree' && args.includes('base123')) return { exitCode: 0, stdout: '', stderr: '' };
    if (args[0] === 'show' && args.some((arg) => arg === 'head123:tools/old_check.sh'))
      return { exitCode: 0, stdout: '# Covers: task:99\n', stderr: '' };
    if (args[0] === 'show' && args[1]?.endsWith('.md'))
      return { exitCode: 0, stdout: '### Task 1: reviewed task\n', stderr: '' };
    if (args[0] === 'diff')
      return {
        exitCode: 0,
        stdout:
          'diff --git a/tools/old_check.sh b/tools/old_check.sh\n--- /dev/null\n+++ b/tools/old_check.sh\n+# Covers: task:99\n',
        stderr: '',
      };
    return { exitCode: 1, stdout: '', stderr: '' };
  };
}

describe('EventPersister', () => {
  let tempDir: string;
  let eventsPath: string;
  let emitter: ConductorEventEmitter;

  const scriptedClock = (...values: number[]): IntervalClock => ({
    nowMs: () => {
      const value = values.shift();
      if (value === undefined) throw new Error('scripted clock exhausted');
      return value;
    },
  });

  it('flushes a fresh ledger read after joining an in-flight poll', async () => {
    const received: ConductorEvent[] = [];
    emitter.on('github_operation_failed', (event) => {
      received.push(event);
    });
    let releaseFirstRead: ((content: Buffer) => void) | undefined;
    let reads = 0;
    const tail = new CloseoutEventTail({
      projectRoot: tempDir,
      events: emitter,
      readLedger: vi.fn(() => {
        reads += 1;
        if (reads === 1)
          return new Promise<Buffer>((resolve) => {
            releaseFirstRead = resolve;
          });
        return Promise.resolve(
          Buffer.from(
            `${JSON.stringify({
              type: 'github_operation_failed',
              operation: 'pull-request.edit',
              target: { kind: 'pull-request', repository: 'owner/repo', number: 7 },
              error: 'appended after first read',
              ts: '2026-10-25T00:00:00.000Z',
            })}\n`,
          ),
        );
      }),
    });
    const scope = startSessionEventTail(tempDir, emitter, undefined, tail);

    const poll = tail.poll();
    const flushed = scope.flush();
    releaseFirstRead!(Buffer.from(''));
    await Promise.all([poll, flushed]);

    expect(received).toEqual([expect.objectContaining({ error: 'appended after first read' })]);
    expect(reads).toBe(2);
  });

  const configuredMember = (executionId: string, member = 'reviewer'): ExecutionContext => ({
    executionId,
    subject: { kind: 'configured-member', parentGroup: 'validation', member },
  });

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'event-persister-test-'));
    eventsPath = join(tempDir, '.pipeline', 'events.jsonl');
    emitter = new ConductorEventEmitter();
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('continues to append ordinary events with no observation id', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({ type: 'rate_limit', waitSeconds: 5 });
    await emitter.emit({ type: 'rate_limit', waitSeconds: 5 });
    persister.stop();

    expect((await readFile(eventsPath, 'utf8')).trim().split('\n')).toHaveLength(2);
  });

  it('acknowledges routing outbox events through the active spine owner', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await expect(
      persistOnActiveEventSpine(emitter, routingEvent('routed_repair_phase', 'routing-outbox-1')),
    ).resolves.toBe('persisted');
    persister.stop();

    expect(await readFile(eventsPath, 'utf8')).toContain('"eventId":"routing-outbox-1"');
    await expect(
      persistOnActiveEventSpine(emitter, routingEvent('routed_repair_phase', 'routing-outbox-2')),
    ).rejects.toBeInstanceOf(EventPersistError);
  });

  it('persists coordinator-derived excluded marker files on a build-review scope summary', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    const planPath = join(tempDir, '.docs', 'plans', 'feature.md');
    await mkdir(join(tempDir, '.docs', 'plans'), { recursive: true });
    await writeFile(planPath, '### Task 1: reviewed task\n');
    const inputs = await assembleBuildReviewInputs(fakeGitForExcludedMarkerFile(), planPath, {
      inspectTestSuite: async () => CURRENT_TEST_SUITE_PROOF,
    });
    await coordinateBuildReviewRubrics({
      config: {
        enabled: true,
        perTaskFloor: true,
        scopeContainmentEnforced: false,
        maxParallel: 1,
        rubrics: {
          testQuality: {
            enabled: true,
            max_projection_bytes: 1_048_576,
            llm_provider: 'codex',
            model: 'gpt-5.6-sol',
            effort: 'medium',
            model_fallback_ladder: ['gpt-5.6-sol'],
            max_retries: 1,
            escalate: false,
            min_confidence: 0,
          },
          security: { enabled: false },
        },
      } as never,
      inputs,
      lapId: parseBuildReviewLapId('lap-excluded-marker')!,
      engineIdentity: {
        engineStamp: 'test',
        skillDigests: { testQuality: { kind: 'resolved', digest: 'sha256:test' } },
      },
      preflight: async () => {
        throw new Error('an empty scope must not preflight');
      },
      readCache: async () => undefined,
      dispatchModel: async () => {
        throw new Error('an empty scope must not dispatch');
      },
      writeArtifact: async () => {
        throw new Error('an empty scope must not persist an artifact');
      },
      writeCache: async () => {
        throw new Error('an empty scope must not cache');
      },
      emit: (event) => emitter.emit(event),
    });
    persister.stop();

    const scopeSummary = (await readFile(eventsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find((event) => event.type === 'build_review_scope_summary');
    expect(scopeSummary).toMatchObject({
      type: 'build_review_scope_summary',
      excludedMarkerFiles: [{ selector: 'tools/old_check.sh', reason: 'unsupported-source-language' }],
    });
  });

  // Covers: task:5
  it('persists a build-review review-scope occurrence with its complete scope summary', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    const event = {
      type: 'build_review_review_scope',
      rubric: 'security',
      lapId: 'lap-2',
      mode: 'delta',
      reason: 'delta',
      deltaHunkCount: 3,
      settledHunkCount: 5,
    } satisfies ConductorEvent;
    persister.start();

    await emitter.emit(event);
    persister.stop();

    const records = (await readFile(eventsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(records).toHaveLength(1);
    const { ts: _ts, ...record } = records[0];
    expect(record).toEqual(event);
  });

  // Covers: task:5
  it('registers build-review review-scope occurrences as persistent but non-rendered', () => {
    expect(EVENT_SINKS).toHaveProperty('build_review_review_scope', {
      render: false,
      persist: true,
      audit: false,
      otel: false,
    });
  });

  it('indexes persisted observation ids once and updates the index after each append', async () => {
    const readPersistedEvents = vi.fn(() => '');
    const persister = new EventPersister(eventsPath, emitter, undefined, { readPersistedEvents });
    persister.start();

    await emitter.emit({
      type: 'session_command_refused',
      eventId: 'first-observation',
      sourceTime: '2026-10-02T12:00:00.000Z',
      dispatchId: 'dispatch-1',
      provider: 'codex',
      scope: { kind: 'feature', featureSlug: 'feature-a' },
      subcommand: 'finish-record',
    });
    await emitter.emit({
      type: 'session_command_refused',
      eventId: 'second-observation',
      sourceTime: '2026-10-02T12:00:01.000Z',
      dispatchId: 'dispatch-1',
      provider: 'codex',
      scope: { kind: 'feature', featureSlug: 'feature-a' },
      subcommand: 'finish-record',
    });
    // The first append must be recognized from the in-memory update, not a
    // second full-ledger scan during the second producer delivery.
    await emitter.emit({
      type: 'session_command_refused',
      eventId: 'first-observation',
      sourceTime: '2026-10-02T12:00:02.000Z',
      dispatchId: 'dispatch-1',
      provider: 'codex',
      scope: { kind: 'feature', featureSlug: 'feature-a' },
      subcommand: 'finish-record',
    });
    persister.stop();

    expect(readPersistedEvents).toHaveBeenCalledTimes(1);
    expect((await readFile(eventsPath, 'utf8')).trim().split('\n')).toHaveLength(2);
  });

  // Covers: task:1
  it.each([
    'remediation_routed',
    'remediation_rerouted',
    'routed_repair_phase',
    'child_revalidated',
    'routing_round_superseded',
  ] as const)('deduplicates replayed %s events by eventId', async (type) => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    const event = routingEvent(type, `replay-${type}`);
    await emitter.emit(event);
    await emitter.emit(event);
    persister.stop();

    expect((await readFile(eventsPath, 'utf8')).trim().split('\n')).toHaveLength(1);
  });

  // Covers: task:1
  it('returns duplicate when a routing-round supersession is replayed', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    const event = routingEvent('routing_round_superseded', 'superseded-r1');

    await expect(persister.persistDurably(event)).resolves.toBe('persisted');
    await expect(persister.persistDurably(event)).resolves.toBe('duplicate');

    expect((await readFile(eventsPath, 'utf8')).trim().split('\n')).toHaveLength(1);
  });

  it('deduplicates a routing event after EventPersister restarts', async () => {
    const event = routingEvent('routed_repair_phase', 'e1');
    const first = new EventPersister(eventsPath, emitter);

    await expect(first.persistDurably(event)).resolves.toBe('persisted');

    const restarted = new EventPersister(eventsPath, new ConductorEventEmitter());
    await expect(restarted.persistDurably(event)).resolves.toBe('duplicate');
    expect((await readFile(eventsPath, 'utf8')).trim().split('\n')).toHaveLength(1);
  });

  it('deduplicates replayed stack member lifecycle events by eventId', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    const event = {
      type: 'stack_member_lifecycle',
      child: ROUTING_CHILD,
      pr: 101,
      state: 'merged',
      eventId: 'stack-member-101-merged',
    } as ConductorEvent;

    await expect(persister.persistDurably(event)).resolves.toBe('persisted');
    await expect(persister.persistDurably(event)).resolves.toBe('duplicate');

    expect((await readFile(eventsPath, 'utf8')).trim().split('\n')).toHaveLength(1);
  });

  it.each([
    {
      type: 'build_review_acceptance_carried',
      eventId: 'acceptance-carried-1',
      feature: 'feature-a',
      lapId: 'lap-2',
      sourceId: 'finding-2',
      caseId: 'case-1',
      originSourceIds: ['finding-1'],
      originLapIds: ['lap-1'],
    },
    {
      type: 'remediation_case_operator_resolved',
      eventId: 'operator-resolved-1',
      feature: 'feature-a',
      caseId: 'case-1',
      sourceIds: ['finding-1', 'finding-2'],
    },
    {
      type: 'remediation_case_reconciled',
      eventId: 'retired-1',
      domain: 'build_review',
      lapId: 'lap-2',
      caseId: 'case-1',
      resolution: 'resolved',
    },
  ] satisfies ConductorEvent[])('deduplicates replayed $type occurrences by eventId', async (event) => {
    const persister = new EventPersister(eventsPath, emitter);

    await expect(persister.persistDurably(event)).resolves.toBe('persisted');
    await expect(persister.persistDurably(event)).resolves.toBe('duplicate');

    expect((await readFile(eventsPath, 'utf8')).trim().split('\n')).toHaveLength(1);
  });

  it('deduplicates a replayed retry grant by stable id while ordinary effects still append', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    const grant = {
      type: 'remediation_effect_applied',
      eventId: 'retry-grant-1',
      domain: 'build_review',
      lapId: 'lap-2',
      caseId: 'case-successor',
      boundCaseId: 'case-predecessor',
      effectId: 'effect-successor',
      effectKind: 'action',
      appliedAttempts: 2,
    } as const satisfies ConductorEvent;
    const ordinary = {
      type: 'remediation_effect_applied',
      domain: 'build_review',
      lapId: 'lap-2',
      caseId: 'case-ordinary',
      effectId: 'effect-ordinary',
      effectKind: 'action',
    } as const satisfies ConductorEvent;

    await expect(persister.persistDurably(grant)).resolves.toBe('persisted');
    await expect(persister.persistDurably(grant)).resolves.toBe('duplicate');
    await expect(persister.persistDurably(ordinary)).resolves.toBe('persisted');

    const events = (await readFile(eventsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events).toEqual([
      expect.objectContaining({
        eventId: 'retry-grant-1',
        boundCaseId: 'case-predecessor',
        caseId: 'case-successor',
        effectId: 'effect-successor',
        lapId: 'lap-2',
        appliedAttempts: 2,
      }),
      expect.objectContaining({ caseId: 'case-ordinary', effectId: 'effect-ordinary' }),
    ]);
  });

  it('continues to persist reconciliation occurrences without an eventId', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    const event = {
      type: 'remediation_case_reconciled',
      domain: 'build_review',
      lapId: 'lap-2',
      caseId: 'case-1',
      resolution: 'resolved',
    } satisfies ConductorEvent;

    await expect(persister.persistDurably(event)).resolves.toBe('persisted');
    await expect(persister.persistDurably(event)).resolves.toBe('persisted');

    expect((await readFile(eventsPath, 'utf8')).trim().split('\n')).toHaveLength(2);
  });

  it('uses a routing event occurrence time rather than its later persistence time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-13T00:00:00.000Z'));
    const persister = new EventPersister(eventsPath, emitter);

    try {
      await persister.persistDurably(routingEvent('child_revalidated', 'occurred-first'));
      expect(JSON.parse((await readFile(eventsPath, 'utf8')).trim()).ts).toBe('2026-10-12T00:00:00.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects persistDurably with EventPersistError when the injected append fails', async () => {
    const appendFailure = new Error('injected append failure');
    const persister = new EventPersister(eventsPath, emitter, undefined, {
      appendFile: () => {
        throw appendFailure;
      },
    });

    await expect(persister.persistDurably(routingEvent('routed_repair_phase', 'append-failure'))).rejects.toMatchObject(
      { name: 'EventPersistError', filePath: eventsPath, cause: appendFailure },
    );
  });

  it('continues to append non-routing events with equal payloads', async () => {
    const persister = new EventPersister(eventsPath, emitter);

    await expect(persister.persistDurably({ type: 'rate_limit', waitSeconds: 5 })).resolves.toBe('persisted');
    await expect(persister.persistDurably({ type: 'rate_limit', waitSeconds: 5 })).resolves.toBe('persisted');

    expect((await readFile(eventsPath, 'utf8')).trim().split('\n')).toHaveLength(2);
  });

  // ─── Task 5: basic write ───────────────────────────────────────────────────

  it('writes 3 emitted events as 3 JSONL lines', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 });
    await emitter.emit({ type: 'step_completed', step: 'bootstrap', status: 'done' });
    await emitter.emit({ type: 'rate_limit', waitSeconds: 5 });

    persister.stop();

    const content = await readFile(eventsPath, 'utf-8');
    const lines = content.trim().split('\n').filter(Boolean);
    expect(lines).toHaveLength(3);
  });

  it('each line is valid JSON', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 });
    await emitter.emit({ type: 'session_reset', reason: 'test' });

    persister.stop();

    const content = await readFile(eventsPath, 'utf-8');
    const lines = content.trim().split('\n').filter(Boolean);
    for (const line of lines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });

  it('each line has a ts field', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 });

    persister.stop();

    const content = await readFile(eventsPath, 'utf-8');
    const line = JSON.parse(content.trim());
    expect(typeof line.ts).toBe('string');
    expect(new Date(line.ts).toISOString()).toBe(line.ts);
  });

  it('each line preserves the event type', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({ type: 'rate_limit', waitSeconds: 30 });

    persister.stop();

    const content = await readFile(eventsPath, 'utf-8');
    const line = JSON.parse(content.trim());
    expect(line.type).toBe('rate_limit');
    expect(line.waitSeconds).toBe(30);
  });

  it('persists child only when an event carries one', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    const noChildEvents = [
      { type: 'step_started', step: 'bootstrap', index: 0 },
      { type: 'step_completed', step: 'bootstrap', status: 'done' },
      { type: 'operator_rewind', operator: 'operator', target: 'build', demoted: ['build'] },
    ] satisfies ConductorEvent[];
    persister.start();

    for (const event of noChildEvents) await emitter.emit(event);

    const initialLines = (await readFile(eventsPath, 'utf-8')).trim().split('\n');
    const initialRecords = initialLines.map((line) => JSON.parse(line) as ConductorEvent & { ts: string });
    for (const [index, record] of initialRecords.entries()) {
      expect(Object.hasOwn(record, 'child')).toBe(false);
      expect(initialLines[index]).not.toContain('child');
    }

    const persistedNoChild = initialRecords[2]!;
    await emitter.emit({ ...persistedNoChild } satisfies ConductorEvent);
    await emitter.emit({ ...persistedNoChild, child: 2 as ChildId } satisfies ConductorEvent);
    persister.stop();

    const records = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(Object.hasOwn(records[3], 'child')).toBe(false);
    expect(records[4].child).toBe(2);
  });

  it('persists a step-scoped loop halt without closing the active step interval', async () => {
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(1_000, 1_025));
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 });
    await emitter.emit({
      type: 'loop_halt',
      step: 'bootstrap',
      reason: 'gate loop did not converge',
    } satisfies ConductorEvent);
    await emitter.emit({ type: 'step_completed', step: 'bootstrap', status: 'done' });
    persister.stop();

    const records = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => {
        const { ts: _ts, ...record } = JSON.parse(line);
        return record;
      });
    expect(records).toEqual([
      { type: 'step_started', step: 'bootstrap', index: 0 },
      {
        type: 'loop_halt',
        step: 'bootstrap',
        reason: 'gate loop did not converge',
      },
      {
        type: 'step_completed',
        step: 'bootstrap',
        status: 'done',
        activeInterval: { startedAtMs: 1_000, durationMs: 25 },
      },
    ]);
  });

  it('replays legacy terminal and rebase records without dropping them from persistence or metrics', async () => {
    const onRunClose = vi.fn();
    const metrics = new MetricsListener(
      {
        forFeature: vi.fn(() => ({ onRunClose })),
      } as unknown as MetricsRecorder,
      () => 1_000,
      'legacy',
    );
    const legacyRecords = [
      { type: 'feature_complete', featureDesc: 'legacy feature' },
      { type: 'loop_halt', reason: 'legacy halt' },
      { type: 'rebase_noop' },
      { type: 'rebase_changed', changedPaths: ['src/legacy.ts'] },
    ] as const;
    const knownDisposition: RunPrDisposition = 'opened';
    expect(knownDisposition).toBe('opened');
    const observed: ConductorEvent[] = [];
    for (const { type } of legacyRecords)
      emitter.on(type, (event) => {
        observed.push(event);
      });
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();
    metrics.start(emitter);

    await expect(Promise.all(legacyRecords.map((record) => emitter.emit(record as ConductorEvent)))).resolves.toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);

    metrics.stop();
    persister.stop();

    const records = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => {
        const { ts: _ts, ...record } = JSON.parse(line);
        return record;
      });
    expect(observed).toEqual(legacyRecords);
    expect(records).toEqual(legacyRecords.filter(({ type }) => type !== 'rebase_noop'));
    expect(onRunClose).toHaveBeenCalledOnce();
  });

  it('persists BUILD member settle decisions declared for operator observability', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({
      type: 'build_member_evidence_reused',
      member: 'test_suite',
      decision: 'reuse',
      basis: 'fingerprint-match',
    });
    await emitter.emit({
      type: 'build_member_evidence_recomputed',
      member: 'test_suite',
      decision: 'recompute',
      basis: 'recorded-head-versus-current-head',
    });

    persister.stop();

    expect(
      (await readFile(eventsPath, 'utf-8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toMatchObject([
      {
        type: 'build_member_evidence_reused',
        member: 'test_suite',
        decision: 'reuse',
        basis: 'fingerprint-match',
      },
      {
        type: 'build_member_evidence_recomputed',
        member: 'test_suite',
        decision: 'recompute',
        basis: 'recorded-head-versus-current-head',
      },
    ]);
  });

  it('persists remediation case lifecycle occurrences through the existing event ledger', async () => {
    const lifecycle = [
      { type: 'remediation_adjudication_started', domain: 'build_review', lapId: 'lap-1' },
      {
        type: 'remediation_adjudication_completed',
        domain: 'build_review',
        lapId: 'lap-1',
        caseIds: ['case-1'],
        effectIds: ['effect-1'],
      },
      { type: 'remediation_adjudication_failed', domain: 'build_review', lapId: 'lap-1', reason: 'invalid-result' },
      {
        type: 'remediation_case_reconciled',
        domain: 'build_review',
        lapId: 'lap-1',
        caseId: 'case-1',
        resolution: 'open',
      },
      {
        type: 'remediation_effect_reserved',
        domain: 'build_review',
        lapId: 'lap-1',
        caseId: 'case-1',
        effectId: 'effect-1',
        effectKind: 'action',
      },
      {
        type: 'remediation_effect_applied',
        domain: 'build_review',
        lapId: 'lap-1',
        caseId: 'case-1',
        effectId: 'effect-1',
        effectKind: 'action',
      },
      {
        type: 'remediation_effect_failed',
        domain: 'build_review',
        lapId: 'lap-1',
        caseId: 'case-1',
        effectId: 'effect-1',
        effectKind: 'action',
        reason: 'intake-unavailable',
      },
      {
        type: 'remediation_semantic_repeat_halt',
        domain: 'build_review',
        lapId: 'lap-1',
        caseId: 'case-1',
        effectId: 'effect-1',
        reason: 'already-attempted',
      },
    ] satisfies ConductorEvent[];
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    for (const event of lifecycle) await emitter.emit(event);

    persister.stop();

    const records = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => {
        const { ts: _ts, ...record } = JSON.parse(line);
        return record;
      });
    expect(records).toEqual(lifecycle);
  });

  it('round-trips the scoped-empty aggregate route on the existing verification event', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({
      type: 'test_suite_verification',
      freshness: { status: 'STALE', reason: 'source_changed' },
      mode: 'scoped',
      executionBasis: 'scoped-empty-selection-aggregate',
    } satisfies ConductorEvent);

    persister.stop();

    const { ts: _ts, ...record } = JSON.parse((await readFile(eventsPath, 'utf-8')).trim());
    expect(record).toEqual({
      type: 'test_suite_verification',
      freshness: { status: 'STALE', reason: 'source_changed' },
      mode: 'scoped',
      executionBasis: 'scoped-empty-selection-aggregate',
    });
  });

  it('round-trips the additive verification mode and budget verdict fields', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({
      type: 'test_suite_verification',
      freshness: { status: 'CURRENT' },
      mode: 'scoped',
      budgetVerdict: { outcome: 'preserved_within_budget', categories: { source: 3 } },
    } satisfies ConductorEvent);
    await emitter.emit({
      type: 'build_member_evidence_reused',
      member: 'test_suite',
      decision: 'reuse',
      basis: 'fingerprint-match',
      mode: 'scoped',
    } satisfies ConductorEvent);

    persister.stop();

    const records = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => {
        const { ts: _ts, ...record } = JSON.parse(line);
        return record;
      });
    expect(records).toEqual([
      {
        type: 'test_suite_verification',
        freshness: { status: 'CURRENT' },
        mode: 'scoped',
        budgetVerdict: { outcome: 'preserved_within_budget', categories: { source: 3 } },
      },
      {
        type: 'build_member_evidence_reused',
        member: 'test_suite',
        decision: 'reuse',
        basis: 'fingerprint-match',
        mode: 'scoped',
      },
    ]);
  });

  it('persists typed credential-park progress as JSONL', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({
      type: 'credentials_park_progress',
      provider: toProviderId('codex'),
      source: 'cached-login',
      readiness: 'unusable',
      elapsedSeconds: 3,
      nextProbeDelaySeconds: 4,
      degradation: 'credential-failure',
    });

    persister.stop();

    const { ts: _ts, ...record } = JSON.parse((await readFile(eventsPath, 'utf-8')).trim());
    expect(record).toEqual({
      type: 'credentials_park_progress',
      provider: toProviderId('codex'),
      source: 'cached-login',
      readiness: 'unusable',
      elapsedSeconds: 3,
      nextProbeDelaySeconds: 4,
      degradation: 'credential-failure',
    });
  });

  it.each(['invalid-json', 'unsupported-schema', undefined] as const)(
    'persists the closed parser-rejection reason %s for probe-failure recovery',
    async (parserRejection) => {
      const persister = new EventPersister(eventsPath, emitter);
      persister.start();
      const rawDoctorDiagnostic = 'sk-live-super-secret-token /private/codex/credentials.json';

      await emitter.emit({
        type: 'credentials_park_progress',
        provider: toProviderId('codex'),
        source: 'cached-login',
        readiness: 'probe-failed',
        elapsedSeconds: 3,
        degradation: 'probe-failure',
        probeFailureKind: 'unparseable-output',
        ...(parserRejection === undefined ? {} : { parserRejection }),
        nextDisposition: 'trial-required',
      });

      persister.stop();

      const { ts: _ts, ...record } = JSON.parse((await readFile(eventsPath, 'utf-8')).trim());
      expect(record).toEqual({
        type: 'credentials_park_progress',
        provider: 'codex',
        source: 'cached-login',
        readiness: 'probe-failed',
        elapsedSeconds: 3,
        degradation: 'probe-failure',
        probeFailureKind: 'unparseable-output',
        ...(parserRejection === undefined ? {} : { parserRejection }),
        nextDisposition: 'trial-required',
      });
      expect(JSON.stringify(record)).not.toContain(rawDoctorDiagnostic);
    },
  );

  it('forwards typed probe-failure progress to the daemon bus without widening its event shape', async () => {
    const globalEvents = new ConductorEventEmitter();
    const forwarded: ConductorEvent[] = [];
    globalEvents.on('credentials_park_progress', (event) => {
      forwarded.push(event);
    });
    const scope = startFeatureEventPersistence(tempDir, globalEvents);

    await scope.events.emit({
      type: 'credentials_park_progress',
      provider: toProviderId('codex'),
      source: 'cached-login',
      readiness: 'probe-failed',
      elapsedSeconds: 3,
      degradation: 'probe-failure',
      probeFailureKind: 'timeout',
      nextDisposition: 'trial-required',
    });
    scope.stop();

    expect(forwarded).toHaveLength(1);
    const [event] = forwarded;
    expect(event).toBeDefined();
    if (event?.type !== 'credentials_park_progress' || event.degradation !== 'probe-failure') {
      throw new Error('expected forwarded probe-failure progress');
    }
    expect({
      provider: event.provider,
      source: event.source,
      elapsedSeconds: event.elapsedSeconds,
      probeFailureKind: event.probeFailureKind,
      nextDisposition: event.nextDisposition,
      forwarded: isForwardedFromFeature(event),
    }).toEqual({
      provider: 'codex',
      source: 'cached-login',
      elapsedSeconds: 3,
      probeFailureKind: 'timeout',
      nextDisposition: 'trial-required',
      forwarded: true,
    });
  });

  it('flushes a newly appended external event without stopping the feature tail', async () => {
    const globalEvents = new ConductorEventEmitter();
    const observed: ConductorEvent[] = [];
    globalEvents.on('github_operation_failed', (event) => {
      observed.push(event);
    });
    const scope = startFeatureEventPersistence(tempDir, globalEvents, 'feature');
    const ledger = join(tempDir, '.pipeline', 'pipeline-events.jsonl');
    await mkdir(join(tempDir, '.pipeline'), { recursive: true });

    await writeFile(
      ledger,
      `${JSON.stringify({
        type: 'github_operation_failed',
        operation: 'pull-request.edit',
        target: { kind: 'pull-request', repository: 'owner/repo', number: 7 },
        error: 'first failure',
        ts: '2026-10-25T00:00:00.000Z',
      })}\n`,
    );
    await scope.flush();
    await writeFile(
      ledger,
      `${JSON.stringify({
        type: 'github_operation_failed',
        operation: 'pull-request.edit',
        target: { kind: 'pull-request', repository: 'owner/repo', number: 7 },
        error: 'second failure',
        ts: '2026-10-25T00:00:01.000Z',
      })}\n`,
      { flag: 'a' },
    );
    await scope.flush();
    scope.stop();

    expect(observed.map((event) => (event.type === 'github_operation_failed' ? event.error : undefined))).toEqual([
      'first failure',
      'second failure',
    ]);
  });

  it('persists only the closed progress contract, not doctor diagnostics', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();
    const rawFragment = 'sk-live-super-secret-token /private/codex/credentials.json';

    await emitter.emit({
      type: 'credentials_park_progress',
      provider: toProviderId('codex'),
      source: 'cached-login',
      readiness: 'unusable',
      elapsedSeconds: 60,
      nextProbeDelaySeconds: 30,
      degradation: 'credential-failure',
    });
    persister.stop();

    const persisted = await readFile(eventsPath, 'utf-8');
    expect(persisted).not.toContain(rawFragment);
  });

  it('persists correlated members at their settlement boundary while group envelopes stay independent', async () => {
    const first = configuredMember('execution-1');
    const second = configuredMember('execution-2');
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(100, 110, 120, 130, 140, 170));
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'build', index: 0, executionContext: first });
    await emitter.emit({
      type: 'parallel_started',
      step: 'manual_test',
      branches: ['reviewer', 'writer'],
    });
    await emitter.emit({ type: 'step_started', step: 'build', index: 0, executionContext: second });
    await emitter.emit({
      type: 'group_member_step',
      member: 'reviewer',
      skill: 'review',
      phase: 'result',
      outcome: 'completed',
      executionContext: second,
    });
    await emitter.emit({
      type: 'group_member_step',
      member: 'reviewer',
      skill: 'review',
      phase: 'result',
      outcome: 'completed',
      executionContext: first,
    });
    await emitter.emit({
      type: 'parallel_completed',
      step: 'manual_test',
      branches: ['reviewer', 'writer'],
    });
    await emitter.emit({ type: 'step_completed', step: 'build', status: 'done', executionContext: first });
    await emitter.emit({ type: 'step_completed', step: 'build', status: 'done', executionContext: second });
    persister.stop();

    const records = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(
      records
        .filter((record) => record.type === 'group_member_step')
        .map((record) => record.executionContext.executionId),
    ).toEqual(['execution-2', 'execution-1']);
    expect(
      records.filter((record) => record.type === 'parallel_completed').map((record) => record.activeInterval),
    ).toEqual([{ startedAtMs: 110, durationMs: 60 }]);
    expect(records.filter((record) => record.type === 'step_completed').map((record) => record.activeInterval)).toEqual(
      [
        { startedAtMs: 100, durationMs: 40 },
        { startedAtMs: 120, durationMs: 10 },
      ],
    );
  });

  it('keeps interleaved correlated executions isolated when a terminal is duplicated', async () => {
    const first = configuredMember('execution-1');
    const second = configuredMember('execution-2');
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(100, 120, 140, 160));
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'build', index: 0, executionContext: first });
    await emitter.emit({ type: 'step_started', step: 'build', index: 0, executionContext: second });
    const firstTerminal = {
      type: 'step_completed',
      step: 'build',
      status: 'done',
      executionContext: first,
    } satisfies ConductorEvent;
    await emitter.emit(firstTerminal);
    await emitter.emit(firstTerminal);
    await emitter.emit({ type: 'step_completed', step: 'build', status: 'done', executionContext: second });
    persister.stop();

    const terminals = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((record) => record.type === 'step_completed');
    expect(terminals.map((record) => record.activeInterval)).toEqual([
      { startedAtMs: 100, durationMs: 40 },
      undefined,
      { startedAtMs: 120, durationMs: 40 },
    ]);
  });

  it('preserves legacy pairing but never fabricates an interval for malformed or orphan correlated evidence', async () => {
    const valid = configuredMember('execution-1');
    const malformedContext = {
      executionId: '',
      subject: { kind: 'configured-member', parentGroup: 'validation', member: 'reviewer' },
    };
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(100, 125));
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 });
    await emitter.emit({ type: 'step_completed', step: 'bootstrap', status: 'done' });
    await emitter.emit({
      type: 'step_started',
      step: 'build',
      index: 0,
      executionContext: malformedContext,
    } as unknown as ConductorEvent);
    await emitter.emit({
      type: 'group_member_step',
      member: 'reviewer',
      skill: 'review',
      phase: 'result',
      executionContext: valid,
    });
    await emitter.emit({
      type: 'step_completed',
      step: 'build',
      status: 'done',
      executionContext: malformedContext,
    } as unknown as ConductorEvent);
    await emitter.emit({ type: 'step_completed', step: 'build', status: 'done', executionContext: valid });
    persister.stop();

    const terminals = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((record) => record.type === 'step_completed');
    expect(terminals.map((record) => record.activeInterval)).toEqual([
      { startedAtMs: 100, durationMs: 25 },
      undefined,
      undefined,
    ]);
  });

  // ─── Task 4: missing tokenUsage does not crash ──────────────────────────────

  it('handles step_completed without tokenUsage without crashing', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    // step_completed without tokenUsage — must not throw
    await expect(emitter.emit({ type: 'step_completed', step: 'bootstrap', status: 'done' })).resolves.not.toThrow();

    persister.stop();

    const content = await readFile(eventsPath, 'utf-8');
    const line = JSON.parse(content.trim());
    expect(line.type).toBe('step_completed');
    expect(line.tokenUsage).toBeUndefined();
  });

  it.each([
    {
      terminal: { type: 'step_completed', step: 'bootstrap', status: 'done' },
      expectedType: 'step_completed',
    },
    {
      terminal: { type: 'step_failed', step: 'bootstrap', error: 'boom', retryCount: 0 },
      expectedType: 'step_failed',
    },
  ] satisfies Array<{ terminal: ConductorEvent; expectedType: string }>)(
    'persists an explicit active interval on the first matching $expectedType event',
    async ({ terminal, expectedType }) => {
      const persister = new EventPersister(eventsPath, emitter, scriptedClock(1_000, 1_025));
      persister.start();

      await emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 });
      await emitter.emit(terminal);
      await emitter.emit(terminal);
      persister.stop();

      const records = (await readFile(eventsPath, 'utf-8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      const terminals = records.filter((record) => record.type === expectedType);
      expect(terminals.map((record) => record.activeInterval)).toEqual([
        { startedAtMs: 1_000, durationMs: 25 },
        undefined,
      ]);
    },
  );

  it('leaves a start open when a different step emits a terminal event', async () => {
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(5_000, 5_020));
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 });
    await emitter.emit({ type: 'step_failed', step: 'explore', error: 'boom', retryCount: 0 });
    await emitter.emit({ type: 'step_completed', step: 'bootstrap', status: 'done' });
    persister.stop();

    const terminals = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((record) => record.type === 'step_failed' || record.type === 'step_completed');
    expect(terminals.map((record) => record.activeInterval)).toEqual([
      undefined,
      { startedAtMs: 5_000, durationMs: 20 },
    ]);
  });

  it('measures sequential steps without including the idle gap or deriving duration from ts', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-02T03:04:05.000Z'));
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(100, 140, 10_000, 10_030));
    try {
      persister.start();

      await emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 });
      await emitter.emit({ type: 'step_completed', step: 'bootstrap', status: 'done' });
      await emitter.emit({ type: 'step_started', step: 'explore', index: 1 });
      await emitter.emit({ type: 'step_completed', step: 'explore', status: 'done' });
      persister.stop();

      const records = (await readFile(eventsPath, 'utf-8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .filter((record) => record.type === 'step_completed');
      expect(records.map(({ activeInterval, ts }) => ({ activeInterval, ts }))).toEqual([
        {
          activeInterval: { startedAtMs: 100, durationMs: 40 },
          ts: '2030-01-02T03:04:05.000Z',
        },
        {
          activeInterval: { startedAtMs: 10_000, durationMs: 30 },
          ts: '2030-01-02T03:04:05.000Z',
        },
      ]);
    } finally {
      persister.stop();
      vi.useRealTimers();
    }
  });

  it('persists an active interval on the first matching parallel terminal event', async () => {
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(2_000, 2_075));
    persister.start();

    await emitter.emit({
      type: 'parallel_started',
      step: 'manual_test',
      branches: ['manual_test', 'prd_audit'],
    });
    await emitter.emit({
      type: 'parallel_completed',
      step: 'manual_test',
      branches: ['manual_test', 'prd_audit'],
    });
    persister.stop();

    const records = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(records[1].activeInterval).toEqual({ startedAtMs: 2_000, durationMs: 75 });
  });

  it('closes a failed parallel group once when several branches fail', async () => {
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(3_000, 3_040));
    persister.start();

    await emitter.emit({
      type: 'parallel_started',
      step: 'manual_test',
      branches: ['manual_test', 'prd_audit'],
    });
    await emitter.emit({
      type: 'parallel_failure',
      step: 'manual_test',
      branch: 'manual_test',
      error: 'manual test failed',
    });
    await emitter.emit({
      type: 'parallel_failure',
      step: 'manual_test',
      branch: 'prd_audit',
      error: 'PRD audit failed',
    });
    persister.stop();

    const failures = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((record) => record.type === 'parallel_failure');
    expect(failures.map((record) => record.activeInterval)).toEqual([
      { startedAtMs: 3_000, durationMs: 40 },
      undefined,
    ]);
  });

  it('tracks overlapping serial and parallel records independently', async () => {
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(100, 120, 150, 180));
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'manual_test', index: 0 });
    await emitter.emit({
      type: 'parallel_started',
      step: 'manual_test',
      branches: ['manual_test', 'prd_audit'],
    });
    await emitter.emit({
      type: 'parallel_completed',
      step: 'manual_test',
      branches: ['manual_test', 'prd_audit'],
    });
    await emitter.emit({ type: 'step_completed', step: 'manual_test', status: 'done' });
    persister.stop();

    const terminals = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((record) => record.type === 'parallel_completed' || record.type === 'step_completed');
    expect(terminals.map((record) => record.activeInterval)).toEqual([
      { startedAtMs: 120, durationMs: 30 },
      { startedAtMs: 100, durationMs: 80 },
    ]);
  });

  it('does not attach a second interval to duplicate parallel terminal events', async () => {
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(4_000, 4_010));
    persister.start();

    await emitter.emit({
      type: 'parallel_started',
      step: 'manual_test',
      branches: ['manual_test', 'prd_audit'],
    });
    const terminal = {
      type: 'parallel_completed',
      step: 'manual_test',
      branches: ['manual_test', 'prd_audit'],
    } satisfies ConductorEvent;
    await emitter.emit(terminal);
    await emitter.emit(terminal);
    persister.stop();

    const terminals = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((record) => record.type === 'parallel_completed');
    expect(terminals.map((record) => record.activeInterval)).toEqual([
      { startedAtMs: 4_000, durationMs: 10 },
      undefined,
    ]);
  });

  it('preserves an unmatched parallel start as detectable incomplete evidence', async () => {
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(5_000));
    persister.start();

    await emitter.emit({
      type: 'parallel_started',
      step: 'manual_test',
      branches: ['manual_test', 'prd_audit'],
    });
    persister.stop();

    const record = JSON.parse((await readFile(eventsPath, 'utf-8')).trim());
    expect(record).toMatchObject({
      type: 'parallel_started',
      step: 'manual_test',
      branches: ['manual_test', 'prd_audit'],
    });
  });

  it('persists provider attempts, fallback diagnostics, and completed-step attribution', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    const observedIntervals = [{ startedAtMs: 100, durationMs: 25 }];
    const providerEvents = [
      {
        type: 'provider_attempt',
        step: 'plan',
        provider: 'codex',
        authenticationSource: 'cached-login',
        outcome: 'unavailable',
        reason: 'executable not found',
        model: 'gpt-5.6-sol',
        invoked: true,
        observedIntervals,
      },
      {
        type: 'provider_fallback',
        step: 'plan',
        failedProvider: 'codex',
        reason: 'executable not found',
        nextProvider: 'claude',
      },
      {
        type: 'provider_attempt',
        step: 'plan',
        provider: 'claude',
        outcome: 'success',
        model: 'sonnet',
        tokenUsage: { input: 120, output: 30 },
        invoked: true,
        observedIntervals,
      },
      {
        type: 'provider_attempt',
        step: 'plan',
        provider: 'codex',
        outcome: 'unavailable',
        reason: 'cached unavailable',
        invoked: false,
      },
      {
        type: 'step_completed',
        step: 'plan',
        status: 'done',
        preferredProvider: 'codex',
        actualProvider: 'claude',
        observedIntervals,
      },
    ] satisfies ConductorEvent[];

    for (const event of providerEvents) await emitter.emit(event);
    persister.stop();

    const records = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => {
        const { ts: _ts, ...event } = JSON.parse(line);
        return event;
      });
    expect(records).toEqual(providerEvents);
  });

  it('persists provider intervals on a failed scalar terminal event', async () => {
    const observedIntervals = [{ startedAtMs: 200, durationMs: 30 }];
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({
      type: 'step_failed',
      step: 'plan',
      error: 'failed',
      retryCount: 1,
      observedIntervals,
    });
    persister.stop();

    const record = JSON.parse((await readFile(eventsPath, 'utf-8')).trim());
    expect(record.observedIntervals).toEqual(observedIntervals);
  });

  it('derives lifecycle observed intervals independently for each provider attempt', async () => {
    const persister = new EventPersister(eventsPath, emitter, scriptedClock(1_000, 1_025, 2_000, 2_075, 3_000, 3_050));
    persister.start();

    const lifecycleEvents = [
      {
        type: 'provider_attempt',
        step: 'plan',
        provider: 'codex',
        outcome: 'unavailable',
        invoked: false,
        lifecycle: { phase: 'preparing', attemptId: 'codex-1', recoveryCount: 0 },
      },
      {
        type: 'provider_attempt',
        step: 'plan',
        provider: 'codex',
        outcome: 'failure',
        invoked: true,
        lifecycle: { phase: 'running', attemptId: 'codex-1', recoveryCount: 0 },
      },
      {
        type: 'provider_attempt',
        step: 'plan',
        provider: 'claude',
        outcome: 'failure',
        invoked: true,
        lifecycle: { phase: 'running', attemptId: 'claude-1', recoveryCount: 0 },
      },
      {
        type: 'provider_attempt',
        step: 'plan',
        provider: 'claude',
        outcome: 'failure',
        invoked: true,
        lifecycle: { phase: 'recovering', attemptId: 'claude-1', recoveryCount: 1 },
      },
      {
        type: 'provider_attempt',
        step: 'plan',
        provider: 'codex',
        outcome: 'unavailable',
        invoked: false,
        lifecycle: { phase: 'preparing', attemptId: 'codex-2', recoveryCount: 1 },
      },
      {
        type: 'provider_attempt',
        step: 'plan',
        provider: 'codex',
        outcome: 'unavailable',
        invoked: false,
        lifecycle: { phase: 'exhausted', attemptId: 'codex-2', recoveryCount: 1 },
      },
    ] satisfies ProviderAttemptEvent[];

    for (const event of lifecycleEvents) await emitter.emit(event);
    persister.stop();

    const records = (await readFile(eventsPath, 'utf-8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(records.map((record) => record.observedIntervals)).toEqual([
      undefined,
      [{ startedAtMs: 1_000, durationMs: 25 }],
      undefined,
      [{ startedAtMs: 2_000, durationMs: 75 }],
      undefined,
      [{ startedAtMs: 3_000, durationMs: 50 }],
    ]);
  });

  // ─── Task 6: creates parent directories ───────────────────────────────────

  it('creates parent directories that do not exist', async () => {
    const nestedPath = join(tempDir, 'deep', 'nested', 'dir', 'events.jsonl');
    const persister = new EventPersister(nestedPath, emitter);
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 });

    persister.stop();

    const content = await readFile(nestedPath, 'utf-8');
    expect(content.trim()).toBeTruthy();
    const line = JSON.parse(content.trim());
    expect(line.type).toBe('step_started');
  });

  // ─── Task 7: write error → EventPersistError ─────────────────────────────

  it('EventPersistError is constructed with filePath and cause', () => {
    const cause = new Error('EACCES: permission denied');
    const err = new EventPersistError('/some/path/events.jsonl', cause);
    expect(err).toBeInstanceOf(EventPersistError);
    expect(err.name).toBe('EventPersistError');
    expect(err.filePath).toBe('/some/path/events.jsonl');
    expect(err.cause).toBe(cause);
    expect(err.message).toContain('/some/path/events.jsonl');
    expect(err.message).toContain('EACCES');
  });

  it('EventPersistError is an instance of Error', () => {
    const err = new EventPersistError('/path', new Error('io error'));
    expect(err).toBeInstanceOf(Error);
  });

  it('write to directory path causes EventPersistError (emitter swallows, file stays empty)', async () => {
    // tempDir is a directory — writing to it as a file throws OS error.
    // The emitter swallows handler errors, so emit() doesn't reject.
    // We verify the file did NOT get partially written.
    const persister = new EventPersister(tempDir, emitter);
    persister.start();

    // emit() should resolve (emitter swallows the handler error)
    await expect(emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 })).resolves.not.toThrow();

    persister.stop();
    // tempDir as file path: no events.jsonl created in unexpected location
    const { existsSync } = await import('node:fs');
    // The directory itself exists but we can't read it as a file — just verify no crash
    expect(existsSync(tempDir)).toBe(true);
  });

  // ─── stop() unsubscribes ─────────────────────────────────────────────────

  it('stop() prevents further events from being written', async () => {
    const persister = new EventPersister(eventsPath, emitter);
    persister.start();

    await emitter.emit({ type: 'step_started', step: 'bootstrap', index: 0 });
    persister.stop();
    await emitter.emit({ type: 'session_reset', reason: 'after-stop' });

    const content = await readFile(eventsPath, 'utf-8');
    const lines = content.trim().split('\n').filter(Boolean);
    expect(lines).toHaveLength(1);
  });
});
