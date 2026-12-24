// Covers: task:12, task:rem-as-built-rem-as-built-r15
import { describe, expect, it, vi } from 'vitest';
import { runStackCommitGuard, type StackCommitGuardDependencies } from '../../src/engine/stack-commit-guard-cli.js';
import { parseChildId } from '../../src/engine/child-context.js';
import type { SliceTopology } from '../../src/engine/slice-topology.js';
import { emptyUnsettledReceipt, type RouteRecord } from '../../src/engine/routing/route-types.js';

const topology: SliceTopology = {
  kind: 'sliced',
  positions: [1, 2, 3],
  sliceMembership: { taskSlices: {}, titles: ['one', 'two', 'three'] },
  storyOwnership: {},
  stackEligibility: { kind: 'eligible' },
};

function route(kind: 'operator' | 'audit', declared = false, roundId = 'r1'): RouteRecord {
  return {
    roundId: roundId as never,
    kind,
    phase: 'open',
    items: [],
    allocation: {},
    hosts: { [parseChildId(1)!]: 'repairing' },
    currentHostIndex: 0,
    receipt: emptyUnsettledReceipt(),
    outbox: [],
    ...(kind === 'operator'
      ? {
          operator: {
            origin: 'land',
            reason: 'reviewer edit',
            operator: 'operator',
            entryStep: 'build',
            carried: [],
            otherTips: {},
            priorRegion: {
              statuses: { acceptance_specs: 'done', test_suite: 'done', build: 'done', build_review: 'done' },
              verdicts: {},
            },
            ...(declared ? { declaration: { tip: 'a'.repeat(40) as never, at: '2026-10-24T00:00:00.000Z' } } : {}),
          },
        }
      : {}),
  };
}

function guard(input: {
  branch: string;
  paths?: readonly string[];
  record?: RouteRecord;
  marker?: 'absent' | 'unreadable' | 'marker';
  markerExecution?: 'host' | 'leaf';
  host?: number;
  roundId?: string;
  durable?: boolean | 'git-error';
  topology?: SliceTopology;
  routingOn?: boolean;
  env?: NodeJS.ProcessEnv;
}) {
  const output: string[] = [];
  const loadConfig = vi.fn(async () => ({
    ok: true as const,
    config: { stacked_prs: { route_whole_feature_fixes: input.routingOn ?? true } },
    warnings: [],
  }));
  const durableChildState = vi.fn(async () => input.durable ?? true);
  const loadTopology = vi.fn(async () => input.topology ?? topology);
  const readMarker = vi.fn(async () => {
    if (input.marker === 'absent') return { kind: 'absent' } as const;
    if (input.marker === 'unreadable') return { kind: 'unreadable' } as const;
    return {
      kind: 'marker',
      slug: 'demo',
      blob: 'b'.repeat(40) as never,
      marker: {
        host: (input.host ?? 1) as never,
        roundId: (input.roundId ?? 'r1') as never,
        ...(input.markerExecution === undefined ? {} : { execution: input.markerExecution }),
      },
    } as const;
  });
  const readRoute = vi.fn(async () =>
    input.record === undefined
      ? { kind: 'unreadable' as const }
      : { kind: 'record' as const, slug: 'demo', blob: 'c'.repeat(40) as never, record: input.record },
  );
  const dependencies: StackCommitGuardDependencies = {
    projectRoot: '/project',
    env: input.env ?? {},
    symbolicRef: async () => input.branch,
    stagedPaths: async () => input.paths ?? ['src/changed.ts'],
    loadConfig,
    hasDurableChildState: durableChildState,
    loadSliceTopology: loadTopology,
    readRepairMarker: readMarker,
    readRouteRecord: readRoute,
    print: (line) => output.push(line),
  };
  return {
    output,
    loadConfig,
    durableChildState,
    loadTopology,
    readMarker,
    readRoute,
    run: () => runStackCommitGuard(dependencies),
  };
}

describe('stack-commit-guard', () => {
  // Covers: task:14
  it.each([
    ['feat/c2/demo', 'without a Task trailer'],
    ['feat/c2/demo', 'with Task: 4'],
    ['feat/daemon-demo', 'without a Task trailer'],
  ])('refuses a tracked non-host commit on %s %s', async (branch) => {
    const subject = guard({ branch, record: route('operator') });

    await expect(subject.run()).resolves.toBe(1);
    expect(subject.output.join('\n')).toContain('feat/c1/demo');
    expect(subject.output.join('\n')).toContain('ai-conductor stack land --slug demo --abandon');
  });

  it('allows the host and a leaf halt-record-only commit', async () => {
    await expect(guard({ branch: 'feat/c1/demo', record: route('operator') }).run()).resolves.toBe(0);

    const haltOnly = guard({
      branch: 'feat/daemon-demo',
      paths: ['.docs/halted/demo.md'],
      record: route('operator'),
    });
    await expect(haltOnly.run()).resolves.toBe(0);
    expect(haltOnly.readMarker).not.toHaveBeenCalled();
  });

  it('refuses a non-host tracked commit during an audit round', async () => {
    const subject = guard({ branch: 'feat/c2/demo', record: route('audit') });

    await expect(subject.run()).resolves.toBe(1);
    expect(subject.output.join('\n')).toContain('feat/c1/demo');
  });

  // Covers: task:14
  it('names the audit-round close command and not operator abandonment for a leaf commit', async () => {
    const subject = guard({
      branch: 'feat/daemon-demo',
      record: route('audit', false, 'r2'),
      roundId: 'r2',
    });

    await expect(subject.run()).resolves.toBe(1);
    expect(subject.output.join('\n')).toContain('feat/c1/demo');
    expect(subject.output.join('\n')).toContain('ai-conductor stack rounds --slug demo --close r2 --reason <text>');
    expect(subject.output.join('\n')).not.toContain('stack land --abandon');
  });

  // Covers: task:14
  it('names operator abandonment and not audit close for an operator round', async () => {
    const subject = guard({
      branch: 'feat/daemon-demo',
      record: route('operator', false, 'r3'),
      host: 2,
      roundId: 'r3',
    });

    await expect(subject.run()).resolves.toBe(1);
    expect(subject.output.join('\n')).toContain('feat/c2/demo');
    expect(subject.output.join('\n')).toContain('ai-conductor stack land --slug demo --abandon');
    expect(subject.output.join('\n')).not.toContain('stack rounds --close');
  });

  // Covers: task:14
  it('allows an audit round host commit', async () => {
    await expect(
      guard({
        branch: 'feat/c1/demo',
        record: route('audit', false, 'r2'),
        roundId: 'r2',
      }).run(),
    ).resolves.toBe(0);
  });

  it('authorizes a non-leaf audit host only on the leaf when leaf execution was admitted', async () => {
    const admittedOnLeaf = { ...route('audit'), execution: 'leaf' as const };
    await expect(
      guard({
        branch: 'feat/daemon-demo',
        record: admittedOnLeaf,
        host: 1,
        markerExecution: 'leaf',
      }).run(),
    ).resolves.toBe(0);

    const wrongChild = guard({ branch: 'feat/c1/demo', record: admittedOnLeaf, host: 1, markerExecution: 'leaf' });
    await expect(wrongChild.run()).resolves.toBe(1);
    expect(wrongChild.output.join('\n')).toContain('hosted on feat/daemon-demo');
  });

  it.each([
    ['host marker with leaf route', 'host' as const, { ...route('audit'), execution: 'leaf' as const }],
    ['leaf marker with host route', 'leaf' as const, route('audit')],
  ])('refuses a %s before authorizing either execution branch', async (_caseName, markerExecution, record) => {
    const subject = guard({
      branch: 'feat/daemon-demo',
      record,
      markerExecution,
    });

    await expect(subject.run()).resolves.toBe(1);
    expect(subject.output.join('\n')).toContain(`marker ${markerExecution}, route ${record.execution ?? 'host'}`);
    expect(subject.output.join('\n')).toContain('route/marker execution mismatch');
  });

  it('allows matching leaf execution at the commit boundary', async () => {
    await expect(
      guard({
        branch: 'feat/daemon-demo',
        record: { ...route('audit'), execution: 'leaf' },
        markerExecution: 'leaf',
      }).run(),
    ).resolves.toBe(0);
  });

  // Covers: task:14
  it.each(['feat/c1/demo', 'feat/c3/demo', 'feat/daemon-demo'])(
    'refuses an unreadable marker on %s without suggesting recovery',
    async (branch) => {
      const subject = guard({ branch, marker: 'unreadable' });

      await expect(subject.run()).resolves.toBe(1);
      expect(subject.output.join('\n')).toContain('routed repair marker is unreadable');
      expect(subject.output.join('\n')).not.toContain('stack rounds --close');
      expect(subject.output.join('\n')).not.toContain('stack land --abandon');
    },
  );

  // Covers: task:14
  it('refuses an unreadable audit route record without suggesting recovery', async () => {
    const subject = guard({
      branch: 'feat/daemon-demo',
      record: undefined,
      roundId: 'r2',
    });

    await expect(subject.run()).resolves.toBe(1);
    expect(subject.output.join('\n')).toContain('unreadable route record for active marker r2');
    expect(subject.output.join('\n')).not.toContain('stack rounds --close');
    expect(subject.output.join('\n')).not.toContain('stack land --abandon');
  });

  it('requires a daemon session for a declared operator host commit', async () => {
    const declared = route('operator', true);
    const refused = guard({ branch: 'feat/c1/demo', record: declared });
    await expect(refused.run()).resolves.toBe(1);
    expect(refused.output.join('\n')).toContain('declaration');

    await expect(
      guard({
        branch: 'feat/c1/demo',
        record: declared,
        env: { CONDUCT_DAEMON_SESSION: '1' },
      }).run(),
    ).resolves.toBe(0);
  });

  it('treats the leaf as the host when the round is hosted on the top position', async () => {
    await expect(guard({ branch: 'feat/daemon-demo', record: route('audit'), host: 3 }).run()).resolves.toBe(0);

    const lower = guard({ branch: 'feat/c2/demo', record: route('audit'), host: 3 });
    await expect(lower.run()).resolves.toBe(1);
    expect(lower.output.join('\n')).toContain('hosted on feat/daemon-demo');
    expect(lower.output.join('\n')).not.toContain('feat/c3/demo');
  });

  it('fails closed when a marker exists but its route record is unreadable', async () => {
    const subject = guard({ branch: 'feat/c2/demo' });

    await expect(subject.run()).resolves.toBe(1);
    expect(subject.output.join('\n')).toContain('unreadable route record');
  });

  it('abstains for a flat feature before any routing-ref read', async () => {
    const subject = guard({
      branch: 'feat/daemon-demo',
      durable: false,
      topology: { kind: 'unsliced' },
    });

    await expect(subject.run()).resolves.toBe(0);
    expect(subject.readMarker).not.toHaveBeenCalled();
    expect(subject.readRoute).not.toHaveBeenCalled();
  });

  it('abstains with routing off before any routing-state read', async () => {
    const subject = guard({ branch: 'feat/c2/demo', routingOn: false });

    await expect(subject.run()).resolves.toBe(0);
    expect(subject.loadConfig).toHaveBeenCalledWith('/project');
    expect(subject.durableChildState).not.toHaveBeenCalled();
    expect(subject.loadTopology).not.toHaveBeenCalled();
    expect(subject.readMarker).not.toHaveBeenCalled();
    expect(subject.readRoute).not.toHaveBeenCalled();
  });
});
