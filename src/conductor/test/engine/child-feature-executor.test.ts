// Covers: task:17, task:18, task:19, task:20

import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { createChildProcessFeatureExecutor, type ForkedExecutor } from '../../src/engine/child-feature-executor.js';
import type { FeatureExecutionOutcome } from '../../src/engine/feature-executor.js';
import type { WorkOrder } from '../../src/engine/work-order.js';
import { createForwardingFeatureEventEmitter } from '../../src/engine/event-persister.js';

const VERSION = '20261019T120000Z-aaaaaaaaaaaa' as WorkOrder['engineVersionId'];
const VERSION_TWO = '20261019T120001Z-bbbbbbbbbbbb' as WorkOrder['engineVersionId'];
const order: WorkOrder = {
  schemaVersion: 1,
  repository: 'repo',
  slug: 'feature',
  baseSha: 'a'.repeat(40),
  engineVersionId: VERSION,
  pinFallbackReason: 'publish-incomplete',
  manifest: [],
};

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

describe('child feature executor dispatch lifecycle', () => {
  it('negotiates projection only with a capable protocol-1 child and never reports a protocol mismatch', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-projection-'));
    const messages: Array<(value?: unknown) => void> = [];
    const sent: unknown[] = [];
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const rootEvents = new ConductorEventEmitter();
    const mismatches: unknown[] = [];
    rootEvents.on('executor_protocol_mismatch', (event) => {
      mismatches.push(event);
    });
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents,
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      acceptOtelProjection: () => ({
        runId: 'child-session',
        project: root!,
        branch: 'feat/daemon-feature',
        harnessVersion: '1.2.3',
        sourceRef: 'owner/repo#1',
      }),
      fork: () => ({
        send(message) {
          sent.push(message);
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          exit = listener;
          return this;
        },
        kill() {
          return true;
        },
      }),
    });

    const execution = executor.execute(order);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    messages[0]!({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION, otelProjection: true });
    await vi.waitFor(() =>
      expect(sent).toContainEqual(
        expect.objectContaining({
          kind: 'work-order',
          otelProjection: {
            trace: expect.objectContaining({
              runId: 'child-session',
              harnessVersion: '1.2.3',
              sourceRef: 'owner/repo#1',
            }),
          },
        }),
      ),
    );
    messages[0]!({ kind: 'outcome', outcome: { slug: order.slug, status: 'done' } });
    exit?.(0, null);
    await execution;

    expect(mismatches).toEqual([]);
  });

  it('survives an EPIPE from the stop sent after an outcome when the child has already exited', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-epipe-'));
    const lines: string[] = [];
    const sent: unknown[] = [];
    const child = Object.assign(new EventEmitter(), {
      pid: 4242,
      send(message: unknown) {
        sent.push(message);
        return true;
      },
      kill() {
        return true;
      },
    });
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: new ConductorEventEmitter(),
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      log: (line) => lines.push(line),
      fork: () => child as unknown as ForkedExecutor,
    });

    const execution = executor.execute(order);
    await vi.waitFor(() => expect(child.listenerCount('message')).toBe(1));
    child.emit('message', { kind: 'hello', protocolVersion: 1, engineVersionId: VERSION });
    await vi.waitFor(() => expect(sent).toContainEqual(expect.objectContaining({ kind: 'work-order' })));
    child.emit('message', { kind: 'outcome', outcome: { slug: order.slug, status: 'done' } });
    await vi.waitFor(() => expect(sent).toContainEqual(expect.objectContaining({ kind: 'stop' })));

    // Node reports the failed write as an 'error' event on the ChildProcess.
    const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    expect(() => child.emit('error', epipe)).not.toThrow();
    child.emit('exit', 0, null);

    await expect(execution).resolves.toMatchObject({ status: 'done' });
    expect(lines).toContain('[executor feature] child IPC error: write EPIPE');
  });

  it.each([
    ['legacy child', { kind: 'hello', protocolVersion: 1, engineVersionId: VERSION }],
    [
      'supervisor without acceptance',
      { kind: 'hello', protocolVersion: 1, engineVersionId: VERSION, otelProjection: true },
    ],
  ] as const)('omits projection for a %s', async (_name, hello) => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-no-projection-'));
    const messages: Array<(value?: unknown) => void> = [];
    const sent: unknown[] = [];
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: new ConductorEventEmitter(),
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      ...(!('otelProjection' in hello)
        ? { acceptOtelProjection: () => ({ runId: 'unused', project: root!, branch: 'b', harnessVersion: '1' }) }
        : {}),
      fork: () => ({
        send(message) {
          sent.push(message);
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          exit = listener;
          return this;
        },
        kill() {
          return true;
        },
      }),
    });
    const execution = executor.execute(order);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    messages[0]!(hello);
    await vi.waitFor(() => expect(sent).toContainEqual(expect.objectContaining({ kind: 'work-order' })));
    expect(sent.find((message) => (message as { kind?: string }).kind === 'work-order')).not.toHaveProperty(
      'otelProjection',
    );
    messages[0]!({ kind: 'outcome', outcome: { slug: order.slug, status: 'done' } });
    exit?.(0, null);
    await execution;
  });

  // Covers: task:3
  it('sends yield only to a running child with the requested slug and retains its later outcome', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const messages: Array<(value?: unknown) => void> = [];
    const sent: unknown[] = [];
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: new ConductorEventEmitter(),
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      fork: () => ({
        pid: 40,
        send(message) {
          sent.push(message);
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          exit = listener;
          return this;
        },
        kill() {
          return true;
        },
      }),
    });

    const execution = executor.execute({ ...order, slug: 'a' });
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    messages[0]!({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION });
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    // Covers: S1.1
    expect(executor.runningChildren()).toEqual([{ pid: 40, slug: 'a' }]);

    expect(executor.requestYield('a')).toBe(true);
    expect(executor.requestYield('b')).toBe(false);
    expect(sent).toEqual([expect.objectContaining({ kind: 'work-order' }), { kind: 'yield' }]);

    const outcome = { slug: 'a', status: 'done' as const };
    messages[0]!({ kind: 'outcome', outcome });
    exit?.(0, null);
    await expect(execution).resolves.toEqual(outcome);
    expect(executor.runningChildren()).toEqual([]);
    expect(executor.requestYield('a')).toBe(false);
    // Exit closes the child-side send boundary. A finished child receives
    // neither a yield nor the visualizer-close acknowledgement.
    expect(sent.slice(2)).toEqual([]);
  });

  // Covers: task:3
  it('keeps a preempted child outcome and records its dispatch as terminated', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const messages: Array<(value?: unknown) => void> = [];
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const events = new ConductorEventEmitter();
    const lifecycle: Array<Record<string, unknown>> = [];
    events.on('feature_dispatch_ended', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: events,
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      fork: () => ({
        pid: 41,
        send() {
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          exit = listener;
          return this;
        },
        kill() {
          return true;
        },
      }),
    });

    const execution = executor.execute({ ...order, slug: 'a' });
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    messages[0]!({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION });
    const outcome: FeatureExecutionOutcome = { slug: 'a', status: 'preempted' };
    messages[0]!({ kind: 'outcome', outcome });
    exit?.(0, null);

    await expect(execution).resolves.toEqual(outcome);
    expect(lifecycle).toEqual([expect.objectContaining({ type: 'feature_dispatch_ended', outcome: 'terminated' })]);
  });

  it('drains piped stdout and stderr into the slug-tagged daemon sink', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const log = vi.fn();
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: new ConductorEventEmitter(),
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      fork: () => ({
        pid: 41,
        stdout,
        stderr,
        send() {
          return true;
        },
        on() {
          return this;
        },
        once(_event, listener) {
          exit = listener;
          return this;
        },
        kill() {
          return true;
        },
      }),
      log,
    });

    const run = executor.execute(order);
    stdout.write('feature line\n');
    stderr.write('console line\n');
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith('[executor feature stdout] feature line'));
    expect(log).toHaveBeenCalledWith('[executor feature stderr] console line');
    exit?.(0, null);
    await run;
  });

  it('publishes its immutable pin at fork, sends the order only after hello, and removes it only on exit', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const messages = new Map<string, Array<(value?: unknown) => void>>();
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const sent: unknown[] = [];
    const child: ForkedExecutor = {
      pid: 42,
      send(value) {
        sent.push(value);
        return true;
      },
      on(event, listener) {
        (messages.get(event) ?? messages.set(event, []).get(event)!).push(listener);
        return this;
      },
      once(_event, listener) {
        exit = listener;
        return this;
      },
      kill() {
        return true;
      },
    };
    const events = new ConductorEventEmitter();
    const emitted: Array<Record<string, unknown>> = [];
    events.on('feature_dispatch_started', (event) => {
      emitted.push(event as Record<string, unknown>);
    });
    events.on('feature_dispatch_ended', (event) => {
      emitted.push(event as Record<string, unknown>);
    });
    let modulePath = '';
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: events,
      attachBroker: () => ({ events, close() {} }),
      fork: (path) => {
        modulePath = path;
        return child;
      },
    });

    const execution = executor.execute(order);
    await vi.waitFor(() => expect(modulePath).toBe(`/store/dist-versions/${VERSION}/index.js`));
    await vi.waitFor(async () => {
      const record = JSON.parse(await readFile(join(root!, '.daemon', 'executors', 'feature.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(record).toMatchObject({ pid: 42, engineDir: `/store/dist-versions/${VERSION}`, engineVersionId: VERSION });
    });
    expect(sent).toEqual([]);

    for (const listener of messages.get('message') ?? [])
      listener({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION });
    await vi.waitFor(() =>
      expect(sent).toEqual([expect.objectContaining({ kind: 'work-order', order: expect.objectContaining(order) })]),
    );
    const firstOutcome = {
      slug: 'feature',
      status: 'done' as const,
      terminalEffects: { markProcessed: { prUrl: 'https://example.test/pr/1' } },
    };
    for (const listener of messages.get('message') ?? []) listener({ kind: 'outcome', outcome: firstOutcome });

    // A terminal outcome does not prove process exit: retain the pin until
    // the child actually terminates so engine-store GC remains safe.
    await expect(readFile(join(root, '.daemon', 'executors', 'feature.json'), 'utf8')).resolves.toContain(VERSION);
    exit?.(0, null);
    await expect(execution).resolves.toEqual(firstOutcome);
    await expect(readFile(join(root, '.daemon', 'executors', 'feature.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(emitted).toEqual([
      expect.objectContaining({
        type: 'feature_dispatch_started',
        kind: 'initial',
        engineVersionId: VERSION,
        pinFallbackReason: 'publish-incomplete',
      }),
      expect.objectContaining({ type: 'feature_dispatch_ended', outcome: 'complete' }),
    ]);
  });

  it('classifies a halted dispatch with its tier, halt sidecar class and the halting step forwarded from the child', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const pipeline = join(root, '.worktrees', 'feature', '.pipeline');
    const messages = new Map<string, Array<(value?: unknown) => void>>();
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const child: ForkedExecutor = {
      pid: 43,
      send() {
        return true;
      },
      on(event, listener) {
        (messages.get(event) ?? messages.set(event, []).get(event)!).push(listener);
        return this;
      },
      once(_event, listener) {
        exit = listener;
        return this;
      },
      kill() {
        return true;
      },
    };
    const events = new ConductorEventEmitter();
    const lifecycle: Array<Record<string, unknown>> = [];
    events.on('feature_dispatch_started', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    events.on('feature_dispatch_ended', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    // The broker forwards the child's feature-scope events to the root bus
    // tagged with their slug; another feature's halt must not be attributed.
    const featureEvents = createForwardingFeatureEventEmitter(events, 'feature');
    const otherFeatureEvents = createForwardingFeatureEventEmitter(events, 'other-feature');
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: events,
      attachBroker: () => ({ events: featureEvents, close() {} }),
      fork: () => child,
    });

    const execution = executor.execute({ ...order, tier: 'M' });
    await vi.waitFor(() => expect(messages.get('message')?.length).toBeGreaterThan(0));
    await mkdir(pipeline, { recursive: true });
    await writeFile(join(pipeline, 'HALT'), 'halted\n');
    await writeFile(join(pipeline, 'HALT.class'), 'needs-human\n');
    for (const listener of messages.get('message') ?? [])
      listener({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION });
    await featureEvents.emit({ type: 'loop_halt', step: 'build_review', reason: 'stuck' });
    await otherFeatureEvents.emit({ type: 'loop_halt', step: 'manual_test', reason: 'unrelated' });
    for (const listener of messages.get('message') ?? [])
      listener({ kind: 'outcome', outcome: { slug: 'feature', status: 'halted' } });
    exit?.(0, null);
    await execution;

    expect(lifecycle).toEqual([
      expect.objectContaining({ type: 'feature_dispatch_started', kind: 'initial', tier: 'M' }),
      {
        type: 'feature_dispatch_ended',
        slug: 'feature',
        outcome: 'halted',
        tier: 'M',
        haltClass: 'needs-human',
        step: 'build_review',
      },
    ]);
  });

  it('classifies a REKICK dispatch and treats a parked child as terminated', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    await mkdir(join(root, '.worktrees', 'feature', '.pipeline'), { recursive: true });
    await writeFile(join(root, '.worktrees', 'feature', '.pipeline', 'REKICK'), '');
    const messages: Array<(value?: unknown) => void> = [];
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const events = new ConductorEventEmitter();
    const lifecycle: Array<Record<string, unknown>> = [];
    events.on('feature_dispatch_started', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    events.on('feature_dispatch_ended', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: events,
      attachBroker: () => ({ events, close() {} }),
      fork: () => ({
        pid: 44,
        send() {
          return true;
        },
        on(_event, listener) {
          messages.push(listener);
          return this;
        },
        once(_event, listener) {
          exit = listener;
          return this;
        },
        kill() {
          return true;
        },
      }),
    });

    const execution = executor.execute({ ...order, tier: 'S' });
    await vi.waitFor(() => expect(messages).not.toEqual([]));
    messages[0]!({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION });
    messages[0]!({ kind: 'outcome', outcome: { slug: 'feature', status: 'parked', reason: 'stopped' } });
    exit?.(0, null);
    await execution;

    expect(lifecycle).toEqual([
      expect.objectContaining({ type: 'feature_dispatch_started', kind: 'rekick', tier: 'S' }),
      expect.objectContaining({ type: 'feature_dispatch_ended', outcome: 'terminated' }),
    ]);
  });

  it('classifies an existing worktree without REKICK as a resume dispatch', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    await mkdir(join(root, '.worktrees', 'feature'), { recursive: true });
    const messages: Array<(value?: unknown) => void> = [];
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const events = new ConductorEventEmitter();
    const lifecycle: Array<Record<string, unknown>> = [];
    events.on('feature_dispatch_started', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    events.on('feature_dispatch_ended', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: events,
      attachBroker: () => ({ events, close() {} }),
      fork: () => ({
        pid: 45,
        send() {
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          exit = listener;
          return this;
        },
        kill() {
          return true;
        },
      }),
    });

    const execution = executor.execute({ ...order, tier: 'S' });
    await vi.waitFor(() => expect(messages).not.toEqual([]));
    messages[0]!({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION });
    messages[0]!({ kind: 'outcome', outcome: { slug: 'feature', status: 'done' } });
    exit?.(0, null);
    await execution;

    expect(lifecycle).toEqual([
      expect.objectContaining({ type: 'feature_dispatch_started', kind: 'resume', tier: 'S' }),
      expect.objectContaining({ type: 'feature_dispatch_ended', outcome: 'complete' }),
    ]);
  });

  it.each([
    { code: 9, signal: 'SIGTERM' as NodeJS.Signals, reason: 'code 9, signal SIGTERM' },
    { code: 134, signal: 'SIGABRT' as NodeJS.Signals, reason: 'V8 heap exhaustion' },
  ])(
    'collects an outcome error and one dispatch end when a child exits before reporting ($reason)',
    async ({ code, signal, reason }) => {
      root = await mkdtemp(join(tmpdir(), 'child-executor-'));
      let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
      const events = new ConductorEventEmitter();
      const lifecycle: Array<Record<string, unknown>> = [];
      events.on('feature_dispatch_started', (event) => {
        lifecycle.push(event as Record<string, unknown>);
      });
      events.on('feature_dispatch_ended', (event) => {
        lifecycle.push(event as Record<string, unknown>);
      });
      const executor = createChildProcessFeatureExecutor({
        projectRoot: root,
        engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
        supervisorEngineVersionId: VERSION,
        rootEvents: events,
        attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
        fork: () => ({
          pid: 700,
          send() {
            return true;
          },
          on() {
            return this;
          },
          once(_event, listener) {
            exit = listener;
            return this;
          },
          kill() {
            return true;
          },
        }),
      });

      const execution = executor.execute(order);
      await vi.waitFor(() => expect(exit).toBeDefined());
      exit?.(code, signal);

      await expect(execution).resolves.toMatchObject({
        slug: order.slug,
        status: 'error',
        reason: expect.stringContaining(reason),
      });
      expect(lifecycle).toEqual([
        expect.objectContaining({ type: 'feature_dispatch_started', engineVersionId: VERSION }),
        expect.objectContaining({ type: 'feature_dispatch_ended', outcome: 'terminated' }),
      ]);
    },
  );

  it('closes the supervisor-owned lifecycle when fork fails before a child exists', async () => {
    const events = new ConductorEventEmitter();
    const lifecycle: Array<Record<string, unknown>> = [];
    events.on('feature_dispatch_started', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    events.on('feature_dispatch_ended', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    const executor = createChildProcessFeatureExecutor({
      projectRoot: '/not-used-when-fork-fails',
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: events,
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      fork: () => {
        throw new Error('pinned executor entrypoint is unavailable');
      },
    });

    await expect(executor.execute(order)).resolves.toMatchObject({
      slug: order.slug,
      status: 'error',
      reason: 'pinned executor entrypoint is unavailable',
    });
    expect(lifecycle).toEqual([
      expect.objectContaining({ type: 'feature_dispatch_started', engineVersionId: VERSION }),
      expect.objectContaining({ type: 'feature_dispatch_ended', outcome: 'terminated' }),
    ]);
  });

  it('keeps the first child outcome, then force-kills a hung child after the teardown budget', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const messages: Array<(value?: unknown) => void> = [];
    const sent: unknown[] = [];
    const kills: NodeJS.Signals[] = [];
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const log = vi.fn();
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: new ConductorEventEmitter(),
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      fork: () => ({
        pid: 701,
        send(value) {
          sent.push(value);
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          exit = listener;
          return this;
        },
        kill(signal = 'SIGTERM') {
          kills.push(signal);
          exit?.(null, signal);
          return true;
        },
      }),
      teardownTimeoutMs: 1,
      log,
    });
    const firstOutcome = {
      slug: order.slug,
      status: 'halted' as const,
      reason: 'gate needs attention',
      terminalEffects: { autoPark: { reason: 'gate needs attention' } },
    };

    const execution = executor.execute(order);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    messages[0]!({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    messages[0]!({ kind: 'outcome', outcome: firstOutcome });
    messages[0]!({ kind: 'outcome', outcome: { slug: order.slug, status: 'error', reason: 'ignored duplicate' } });

    await vi.waitFor(() => expect(kills).toEqual(['SIGTERM']));
    await expect(execution).resolves.toEqual(firstOutcome);
    expect(log).toHaveBeenCalledWith(`[executor ${order.slug}] ignored duplicate outcome`);
  });

  function drainingChildFixture(
    dir: string,
    options: {
      drain?: () => Promise<void>;
      log?: (line: string) => void;
      readOomEvidence?: () => Promise<{ kind: 'none' }>;
      rootEvents?: ConductorEventEmitter;
    } = {},
  ) {
    const messages: Array<(value?: unknown) => void> = [];
    const sent: unknown[] = [];
    const calls: string[] = [];
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    let finishDrain!: () => void;
    const drain = new Promise<void>((resolve) => {
      finishDrain = resolve;
    });
    const executor = createChildProcessFeatureExecutor({
      projectRoot: dir,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: options.rootEvents ?? new ConductorEventEmitter(),
      attachBroker: () => ({
        events: new ConductorEventEmitter(),
        close() {
          calls.push('close');
        },
        drainAfterExit() {
          calls.push('drainAfterExit');
          return options.drain?.() ?? drain;
        },
      }),
      fork: () => ({
        pid: 702,
        send(value) {
          sent.push(value);
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          exit = listener;
          return this;
        },
        kill() {
          return true;
        },
      }),
      teardownTimeoutMs: 1,
      ...(options.readOomEvidence === undefined ? {} : { readOomEvidence: options.readOomEvidence }),
      ...(options.log === undefined ? {} : { log: options.log }),
    });
    return {
      executor,
      messages,
      sent,
      calls,
      exit: (...args: Parameters<NonNullable<typeof exit>>) => exit?.(...args),
      finishDrain,
    };
  }

  it('leaves teardown to the post-exit drain when an outcome arrives after the child exited', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const fixture = drainingChildFixture(root);
    const lateOutcome = { slug: order.slug, status: 'done' as const, reason: 'finished' };

    const execution = fixture.executor.execute(order);
    await vi.waitFor(() => expect(fixture.messages).toHaveLength(1));
    fixture.messages[0]!({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION });
    await vi.waitFor(() => expect(fixture.sent).toHaveLength(1));
    fixture.exit(0, null);
    await vi.waitFor(() => expect(fixture.calls).toEqual(['drainAfterExit']));
    fixture.messages[0]!({ kind: 'outcome', outcome: lateOutcome });
    await Promise.resolve();

    // Closing here would detach the broker before telemetry queued behind the
    // outcome is delivered; the stop message would target a dead process.
    expect(fixture.calls).toEqual(['drainAfterExit']);
    expect(fixture.sent).toHaveLength(1);
    fixture.finishDrain();
    await expect(execution).resolves.toEqual(lateOutcome);
  });

  it('attributes no heap-exhaustion death when the outcome was queued behind a SIGABRT exit', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const rootEvents = new ConductorEventEmitter();
    const attributions: unknown[] = [];
    rootEvents.on('process_death_attributed', (event) => {
      attributions.push(event);
    });
    const fixture = drainingChildFixture(root, { rootEvents });
    const queuedOutcome = { slug: order.slug, status: 'done' as const, reason: 'finished' };

    const execution = fixture.executor.execute(order);
    await vi.waitFor(() => expect(fixture.messages).toHaveLength(1));
    fixture.messages[0]!({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION });
    await vi.waitFor(() => expect(fixture.sent).toHaveLength(1));
    fixture.exit(134, 'SIGABRT');
    await vi.waitFor(() => expect(fixture.calls).toEqual(['drainAfterExit']));
    fixture.messages[0]!({ kind: 'outcome', outcome: queuedOutcome });
    fixture.finishDrain();

    await expect(execution).resolves.toEqual(queuedOutcome);
    expect(attributions).toEqual([]);
  });

  it('retires the broker port before awaiting death attribution for an unexpected kill', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    let finishAttribution!: () => void;
    const attribution = new Promise<{ kind: 'none' }>((resolve) => {
      finishAttribution = () => resolve({ kind: 'none' });
    });
    const fixture = drainingChildFixture(root, { readOomEvidence: () => attribution });

    const execution = fixture.executor.execute(order);
    await vi.waitFor(() => expect(fixture.messages).toHaveLength(1));
    fixture.exit(null, 'SIGKILL');

    // Attribution is still pending, yet the port is already out of service.
    await vi.waitFor(() => expect(fixture.calls).toEqual(['drainAfterExit']));
    finishAttribution();
    fixture.finishDrain();
    await expect(execution).resolves.toMatchObject({ status: 'error', reason: expect.stringContaining('SIGKILL') });
  });

  it('completes the dispatch and logs when broker teardown fails during the post-exit drain', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const log = vi.fn();
    const fixture = drainingChildFixture(root, {
      drain: () => Promise.reject(new Error('visualizer detach failed')),
      log,
    });

    const execution = fixture.executor.execute(order);
    await vi.waitFor(() => expect(fixture.messages).toHaveLength(1));
    fixture.exit(0, null);

    await expect(execution).resolves.toMatchObject({ status: 'error' });
    expect(log).toHaveBeenCalledWith(`[executor ${order.slug}] broker teardown failed: visualizer detach failed`);
  });

  it('fans a stop request to every live child, then SIGKILLs survivors only after the scaled shutdown budget', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const children: Array<{
      sent: unknown[];
      kills: NodeJS.Signals[];
      exit: () => void;
    }> = [];
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: new ConductorEventEmitter(),
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      fork: (): ForkedExecutor => {
        const sent: unknown[] = [];
        const kills: NodeJS.Signals[] = [];
        let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
        children.push({ sent, kills, exit: () => onExit?.(null, 'SIGKILL') });
        return {
          pid: 900 + children.length,
          send(message) {
            sent.push(message);
            return true;
          },
          on() {
            return this;
          },
          once(_event, listener) {
            onExit = listener;
            return this;
          },
          kill(signal = 'SIGTERM') {
            kills.push(signal);
            if (signal === 'SIGKILL') onExit?.(null, signal);
            return true;
          },
        };
      },
      teardownTimeoutMs: 10,
    });

    const first = executor.execute({ ...order, slug: 'first' });
    const second = executor.execute({ ...order, slug: 'second' });
    await vi.waitFor(() => expect(children).toHaveLength(2));

    vi.useFakeTimers();
    try {
      let stopped = false;
      const stopping = executor.stopAll().then(() => {
        stopped = true;
      });
      expect(children.map((child) => child.sent)).toEqual([
        [{ kind: 'stop', reason: 'supervisor shutdown' }],
        [{ kind: 'stop', reason: 'supervisor shutdown' }],
      ]);

      await vi.advanceTimersByTimeAsync(19);
      expect(children.map((child) => child.kills)).toEqual([[], []]);
      expect(stopped).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await stopping;
      expect(children.map((child) => child.kills)).toEqual([['SIGKILL'], ['SIGKILL']]);
    } finally {
      vi.useRealTimers();
    }

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ slug: 'first', status: 'error' }),
      expect.objectContaining({ slug: 'second', status: 'error' }),
    ]);
  });

  it('records each sequential dispatch of the same slug with its own engine pin', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const children: Array<{
      messages: Array<(value?: unknown) => void>;
      sent: unknown[];
      exit: () => void;
    }> = [];
    const events = new ConductorEventEmitter();
    const starts: Array<Record<string, unknown>> = [];
    events.on('feature_dispatch_started', (event) => {
      starts.push(event as Record<string, unknown>);
    });
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: (item) => `/store/dist-versions/${item.engineVersionId}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: events,
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      fork: () => {
        const messages: Array<(value?: unknown) => void> = [];
        const sent: unknown[] = [];
        let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
        children.push({ messages, sent, exit: () => onExit?.(0, null) });
        return {
          pid: 800 + children.length,
          send(value) {
            sent.push(value);
            return true;
          },
          on(event, listener) {
            if (event === 'message') messages.push(listener);
            return this;
          },
          once(_event, listener) {
            onExit = listener;
            return this;
          },
          kill() {
            return true;
          },
        };
      },
    });
    const complete = async (engineVersionId: WorkOrder['engineVersionId'], childIndex: number) => {
      const execution = executor.execute({ ...order, engineVersionId });
      await vi.waitFor(() => expect(children).toHaveLength(childIndex + 1));
      const child = children[childIndex]!;
      child.messages[0]!({ kind: 'hello', protocolVersion: 1, engineVersionId });
      await vi.waitFor(() => expect(child.sent).toHaveLength(1));
      child.messages[0]!({ kind: 'outcome', outcome: { slug: order.slug, status: 'done' } });
      child.exit();
      await expect(execution).resolves.toMatchObject({ status: 'done' });
    };

    await complete(VERSION, 0);
    await complete(VERSION_TWO, 1);
    expect(starts).toEqual([
      expect.objectContaining({ slug: order.slug, engineVersionId: VERSION }),
      expect.objectContaining({ slug: order.slug, engineVersionId: VERSION_TWO }),
    ]);
  });

  it('launches concurrent orders from their separate immutable engine pins', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const launchedPaths: string[] = [];
    const children = new Map<
      string,
      {
        child: ForkedExecutor;
        messages: Array<(value?: unknown) => void>;
        exit: () => void;
        sent: unknown[];
      }
    >();
    const makeChild = (slug: string) => {
      const messages: Array<(value?: unknown) => void> = [];
      const sent: unknown[] = [];
      let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
      const child: ForkedExecutor = {
        pid: children.size + 100,
        send(message) {
          sent.push(message);
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          onExit = listener;
          return this;
        },
        kill() {
          return true;
        },
      };
      children.set(slug, { child, messages, sent, exit: () => onExit?.(0, null) });
      return child;
    };
    const events = new ConductorEventEmitter();
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: (item) => `/store/dist-versions/${item.engineVersionId}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: events,
      attachBroker: () => ({ events, close() {} }),
      fork: (path) => {
        launchedPaths.push(path);
        return makeChild(launchedPaths.length === 1 ? 'v1' : 'v2');
      },
    });
    const first = executor.execute({ ...order, slug: 'v1' });
    const second = executor.execute({ ...order, slug: 'v2', engineVersionId: VERSION_TWO });

    await vi.waitFor(() => expect(children.size).toBe(2));
    for (const [slug, version] of [
      ['v1', VERSION],
      ['v2', VERSION_TWO],
    ] as const) {
      const state = children.get(slug)!;
      for (const listener of state.messages) listener({ kind: 'hello', protocolVersion: 1, engineVersionId: version });
      await vi.waitFor(() =>
        expect(state.sent).toEqual([
          expect.objectContaining({ kind: 'work-order', order: expect.objectContaining({ engineVersionId: version }) }),
        ]),
      );
    }
    expect(launchedPaths).toEqual([
      `/store/dist-versions/${VERSION}/index.js`,
      `/store/dist-versions/${VERSION_TWO}/index.js`,
    ]);

    for (const slug of ['v1', 'v2']) {
      const state = children.get(slug)!;
      for (const listener of state.messages) listener({ kind: 'outcome', outcome: { slug, status: 'done' } });
      state.exit();
    }
    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ slug: 'v1', status: 'done' }),
      expect.objectContaining({ slug: 'v2', status: 'done' }),
    ]);
  });

  it('relaunches a protocol mismatch on the supervisor pin and requests a restart only through the armed callback', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const children: Array<{
      messages: Array<(value?: unknown) => void>;
      sent: unknown[];
      kills: NodeJS.Signals[];
      exit: () => void;
    }> = [];
    const launched: string[] = [];
    const makeChild = (): ForkedExecutor => {
      const messages: Array<(value?: unknown) => void> = [];
      const sent: unknown[] = [];
      const kills: NodeJS.Signals[] = [];
      let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
      children.push({ messages, sent, kills, exit: () => onExit?.(0, null) });
      return {
        pid: 200 + children.length,
        send(message) {
          sent.push(message);
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          onExit = listener;
          return this;
        },
        kill(signal = 'SIGTERM') {
          kills.push(signal);
          return true;
        },
      };
    };
    const events = new ConductorEventEmitter();
    const mismatches: Array<Record<string, unknown>> = [];
    const lifecycle: Array<Record<string, unknown>> = [];
    events.on('executor_protocol_mismatch', (event) => {
      mismatches.push(event as Record<string, unknown>);
    });
    events.on('feature_dispatch_started', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    events.on('feature_dispatch_ended', (event) => {
      lifecycle.push(event as Record<string, unknown>);
    });
    const mismatchRequested = vi.fn(() => true);
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: (_order, supervisor) =>
        supervisor ? `/store/dist-versions/${VERSION_TWO}` : `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION_TWO,
      rootEvents: events,
      attachBroker: () => ({ events, close() {} }),
      fork: (path) => {
        launched.push(path);
        return makeChild();
      },
      onProtocolMismatch: mismatchRequested,
    });

    const execution = executor.execute(order);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    for (const listener of children[0]!.messages)
      listener({ kind: 'hello', protocolVersion: 2, engineVersionId: VERSION });
    expect(children[0]!.sent).toEqual([]);
    expect(children[0]!.kills).toEqual(['SIGTERM']);
    children[0]!.exit();

    await vi.waitFor(() => expect(children).toHaveLength(2));
    expect(launched).toEqual([
      `/store/dist-versions/${VERSION}/index.js`,
      `/store/dist-versions/${VERSION_TWO}/index.js`,
    ]);
    expect(mismatchRequested).toHaveBeenCalledOnce();
    expect(mismatches).toEqual([
      expect.objectContaining({
        type: 'executor_protocol_mismatch',
        engineVersionId: VERSION,
        expectedProtocolVersion: 1,
        actualProtocolVersion: 2,
        restartRequested: true,
      }),
    ]);
    for (const listener of children[1]!.messages)
      listener({ kind: 'hello', protocolVersion: 1, engineVersionId: VERSION_TWO });
    await vi.waitFor(() =>
      expect(children[1]!.sent).toEqual([
        expect.objectContaining({
          kind: 'work-order',
          order: expect.objectContaining({ engineVersionId: VERSION_TWO, supervisorEngineVersionId: VERSION_TWO }),
        }),
      ]),
    );
    await expect(readFile(join(root, '.daemon', 'executors', 'feature.json'), 'utf8')).resolves.toContain(VERSION_TWO);
    for (const listener of children[1]!.messages)
      listener({ kind: 'outcome', outcome: { slug: 'feature', status: 'done' } });
    children[1]!.exit();
    await expect(execution).resolves.toMatchObject({ status: 'done' });
    expect(lifecycle).toEqual([
      expect.objectContaining({ type: 'feature_dispatch_started', engineVersionId: VERSION }),
      expect.objectContaining({ type: 'feature_dispatch_ended', outcome: 'complete' }),
    ]);
  });

  it('treats a malformed hello as an unarmed mismatch and relaunches without requesting a restart', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const children: Array<{ messages: Array<(value?: unknown) => void>; exit: () => void }> = [];
    const makeChild = (): ForkedExecutor => {
      const messages: Array<(value?: unknown) => void> = [];
      let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
      children.push({ messages, exit: () => onExit?.(0, null) });
      return {
        pid: 300 + children.length,
        send() {
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          onExit = listener;
          return this;
        },
        kill() {
          return true;
        },
      };
    };
    const events = new ConductorEventEmitter();
    const mismatches: Array<Record<string, unknown>> = [];
    events.on('executor_protocol_mismatch', (event) => {
      mismatches.push(event as Record<string, unknown>);
    });
    const requestRestart = vi.fn(() => false);
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: (_order, supervisor) => `/store/dist-versions/${supervisor ? VERSION_TWO : VERSION}`,
      supervisorEngineVersionId: VERSION_TWO,
      rootEvents: events,
      attachBroker: () => ({ events, close() {} }),
      fork: () => makeChild(),
      onProtocolMismatch: requestRestart,
    });

    const execution = executor.execute(order);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    for (const listener of children[0]!.messages)
      listener({ kind: 'hello', protocolVersion: 'not-a-number', engineVersionId: VERSION });
    children[0]!.exit();
    await vi.waitFor(() => expect(children).toHaveLength(2));
    expect(requestRestart).toHaveBeenCalledOnce();
    expect(mismatches).toEqual([
      expect.objectContaining({
        restartRequested: false,
        reason: expect.stringContaining('malformed executor startup handshake'),
      }),
    ]);
    children[1]!.exit();
    await expect(execution).resolves.toMatchObject({ status: 'error' });
  });

  it('returns a missing-hello error without relaunching', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    let exit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    const kill = vi.fn(() => true);
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: () => `/store/dist-versions/${VERSION}`,
      supervisorEngineVersionId: VERSION,
      rootEvents: new ConductorEventEmitter(),
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      fork: () => ({
        pid: 400,
        send() {
          return true;
        },
        on() {
          return this;
        },
        once(_event, listener) {
          exit = listener;
          return this;
        },
        kill,
      }),
      dispatchStartTimeoutMs: 1,
    });

    vi.useFakeTimers();
    try {
      const execution = executor.execute(order);
      await vi.advanceTimersByTimeAsync(1);
      expect(kill).toHaveBeenCalledWith('SIGTERM');
      exit?.(0, null);
      await expect(execution).resolves.toMatchObject({ status: 'error', reason: 'executor missing startup handshake' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports both handshake failures and never forks a third executor', async () => {
    root = await mkdtemp(join(tmpdir(), 'child-executor-'));
    const children: Array<{ messages: Array<(value?: unknown) => void>; exit: () => void }> = [];
    const fork = vi.fn((): ForkedExecutor => {
      const messages: Array<(value?: unknown) => void> = [];
      let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
      children.push({ messages, exit: () => onExit?.(0, null) });
      return {
        pid: 500 + children.length,
        send() {
          return true;
        },
        on(event, listener) {
          if (event === 'message') messages.push(listener);
          return this;
        },
        once(_event, listener) {
          onExit = listener;
          return this;
        },
        kill() {
          return true;
        },
      };
    });
    const executor = createChildProcessFeatureExecutor({
      projectRoot: root,
      engineDirForOrder: (_order, supervisor) => `/store/dist-versions/${supervisor ? VERSION_TWO : VERSION}`,
      supervisorEngineVersionId: VERSION_TWO,
      rootEvents: new ConductorEventEmitter(),
      attachBroker: () => ({ events: new ConductorEventEmitter(), close() {} }),
      fork,
    });

    const execution = executor.execute(order);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    for (const listener of children[0]!.messages)
      listener({ kind: 'hello', protocolVersion: 2, engineVersionId: VERSION });
    children[0]!.exit();
    await vi.waitFor(() => expect(children).toHaveLength(2));
    for (const listener of children[1]!.messages)
      listener({ kind: 'hello', protocolVersion: 'invalid', engineVersionId: VERSION_TWO });
    children[1]!.exit();
    await expect(execution).resolves.toMatchObject({
      status: 'error',
      reason: expect.stringContaining('expected 1, received 2'),
    });
    const outcome = await execution;
    expect(outcome.reason).toContain('malformed executor startup handshake');
    expect(fork).toHaveBeenCalledTimes(2);
  });
});
