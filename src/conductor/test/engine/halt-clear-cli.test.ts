import { afterEach, describe, expect, it, vi } from 'vitest';
// Covers: task:2, task:3, task:4
import { access, mkdtemp, mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';

import { detectHaltClearCommand } from '../../src/cli.js';
import { MAX_OPERATOR_RATIONALE_BYTES } from '../../src/engine/cli-operator-authority.js';
import { dispatchHaltClearCommand } from '../../src/engine/halt-clear-cli.js';
import { claimBuildCommandGuard, inspectBuildCommandGuard } from '../../src/engine/build-command-guard.js';
import { RemediationCaseStore } from '../../src/engine/remediation-case-store.js';
import { parseChildId, type ChildId } from '../../src/engine/child-context.js';
import { Conductor } from '../test-conductor.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

const roots: string[] = [];

async function fixture(haltClass = 'needs-human') {
  const root = await mkdtemp(join(tmpdir(), 'halt-clear-cli-'));
  roots.push(root);
  const slug = 'halted-feature';
  const worktree = join(root, '.worktrees', slug);
  await mkdir(join(worktree, '.pipeline'), { recursive: true });
  await writeFile(join(worktree, '.pipeline', 'HALT'), 'Await operator decision.\n');
  await writeFile(join(worktree, '.pipeline', 'HALT.class'), haltClass);
  await writeFile(join(worktree, '.pipeline', 'conduct-state.json'), '{"last_step":"build"}\n');
  await mkdir(join(worktree, '.docs', 'halted'), { recursive: true });
  await writeFile(join(worktree, '.docs', 'halted', `${slug}.md`), 'Status: halted\nSlug: halted-feature\n');
  await execa('git', ['init', '--initial-branch=feature'], { cwd: worktree });
  await execa('git', ['config', 'user.name', 'Test User'], { cwd: worktree });
  await execa('git', ['config', 'user.email', 'test@example.test'], { cwd: worktree });
  await execa('git', ['add', '.'], { cwd: worktree });
  await execa('git', ['commit', '-m', 'fixture'], { cwd: worktree });
  return { root, slug, worktree };
}

async function refusalState(worktree: string) {
  const pipeline = join(worktree, '.pipeline');
  const read = (name: string) => readFile(join(pipeline, name)).catch(() => undefined);
  return { halt: await read('HALT'), haltClass: await read('HALT.class'), events: await read('events.jsonl') };
}

async function expectRefusalStateUnchanged(worktree: string, before: Awaited<ReturnType<typeof refusalState>>) {
  await expect(refusalState(worktree)).resolves.toEqual(before);
}

/** A strict durable batch exactly as the coordinator persists it beside its halt. */
async function seedPendingBatch(worktree: string, slug: string, id: string, child?: ChildId) {
  const store = new RemediationCaseStore(
    worktree,
    { version: 'v1', repository: worktree, feature: slug },
    child === undefined ? {} : { child },
  );
  const sourceId = 'testQuality:sha256:halted-source';
  const seeded = await store.mutate(async (state) => ({
    value: undefined,
    nextState: {
      version: 'v4' as const,
      feature: state.feature,
      cases: state.cases,
      prdWideningCases: [],
      asBuiltCases: [],
      suppressions: [],
      outbox: [],
      pendingBuildReviewBatch: {
        id,
        feature: slug,
        ...(child === undefined ? {} : { child }),
        lapId: id.split('.')[0]!,
        aggregateDigest: 'aggregate',
        treeHash: 'tree',
        planDigest: 'plan',
        stoppedSourceIds: [sourceId],
        stops: [{ caseId: 'case-a', caseRef: 'a', sourceIds: [sourceId] }],
        graph: {
          mode: 'case-v1' as const,
          domain: 'build_review' as const,
          sourceOutcomes: [{ sourceId, outcome: 'acted' as const, caseRef: 'a' }],
          cases: [
            {
              caseRef: 'a',
              existingCaseId: 'case-a',
              disposition: 'act' as const,
              priority: 'high' as const,
              confidence: 'high' as const,
              rationale: 'The attempted repair was re-raised.',
              effect: { kind: 'action' as const, route: 'build' as const, tasks: [{ title: 'Repair A' }] },
            },
          ],
        },
      },
    },
  }));
  expect(seeded.ok).toBe(true);
}

/** The engine-rendered repeat halt, naming the given batch marker. */
function repeatHalt(slug: string, marker: string): string {
  return `build_review adjudication halted: semantic remediation case repeat case-a; ${marker}; resolve with ai-conductor build-review resolve-case --feature ${slug} --case case-a --rationale "<why>"; no repair remains; BUILD will not start\n`;
}

async function clear(root: string, slug: string) {
  const command = detectHaltClearCommand([
    'node',
    'ai-conductor',
    'halt',
    'clear',
    '--feature',
    slug,
    '--rationale',
    'resolved case-a',
  ]);
  return dispatchHaltClearCommand(command!, {
    cwd: root,
    resolveMainRoot: async () => root,
    resolveOperator: () => 'op',
    isInteractive: () => true,
    print: () => {},
  });
}

async function clearEvent(worktree: string): Promise<Record<string, unknown>> {
  const [event] = (await readFile(join(worktree, '.pipeline', 'events.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return event!;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('halt clear CLI', () => {
  // Covers: task:8
  it('binds a child repeat-halt clearance to the durable batch that HALT names', async () => {
    const { root, slug, worktree } = await fixture();
    await mkdir(join(worktree, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(join(worktree, '.pipeline', 'children', '2', 'conduct-state.json'), '{"last_step":"build"}\n');
    const child = parseChildId(2)!;
    await seedPendingBatch(worktree, slug, 'stored-lap.1', child);
    await writeFile(join(worktree, '.pipeline', 'HALT'), repeatHalt(slug, 'build-review batch stored-lap.1 child 2'));

    await expect(clear(root, slug)).resolves.toBe(0);

    expect(await clearEvent(worktree)).toMatchObject({
      type: 'halt_clear_authorized',
      batchId: 'stored-lap.1',
      batchChild: 2,
      feature: slug,
    });
  });

  // Covers: task:8
  it('records the exact durable flat build-review batch and feature scope', async () => {
    const { root, slug, worktree } = await fixture();
    await seedPendingBatch(worktree, slug, 'stored-flat-lap.1');
    await writeFile(join(worktree, '.pipeline', 'HALT'), repeatHalt(slug, 'build-review batch stored-flat-lap.1'));

    await expect(clear(root, slug)).resolves.toBe(0);

    const event = await clearEvent(worktree);
    expect(event).toMatchObject({ type: 'halt_clear_authorized', batchId: 'stored-flat-lap.1', feature: slug });
    expect(event).not.toHaveProperty('batchChild');
  });

  // Covers: task:8
  it.each([
    ['an unrelated halt', 'Await operator decision.\n'],
    ['a halt naming an older batch', 'build-review batch stored-flat-lap.0'],
    ['a forged child scope', 'build-review batch stored-flat-lap.1 child 2'],
    ['a non-engine halt naming the batch', 'operator note: build-review batch stored-flat-lap.1\n'],
  ])('keeps the ordinary clear shape for %s even while a pending batch exists', async (_label, halt) => {
    const { root, slug, worktree } = await fixture();
    await seedPendingBatch(worktree, slug, 'stored-flat-lap.1');
    await writeFile(
      join(worktree, '.pipeline', 'HALT'),
      halt.startsWith('build-review batch') ? repeatHalt(slug, halt) : halt,
    );

    await expect(clear(root, slug)).resolves.toBe(0);

    const event = await clearEvent(worktree);
    expect(event).toMatchObject({ type: 'halt_clear_authorized', feature: slug });
    expect(event).not.toHaveProperty('batchId');
    expect(event).not.toHaveProperty('batchChild');
  });

  // Covers: task:8
  it('keeps an ordinary clear shape when no matching scoped pending batch exists', async () => {
    const { root, slug, worktree } = await fixture();
    await writeFile(join(worktree, '.pipeline', 'HALT'), 'build-review batch forged child 2; resolve\n');
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'ordinary clear',
    ]);
    await expect(
      dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        print: () => {},
      }),
    ).resolves.toBe(0);
    const [event] = (await readFile(join(worktree, '.pipeline', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(event).toMatchObject({ type: 'halt_clear_authorized', feature: slug });
    expect(event).not.toHaveProperty('batchId');
    expect(event).not.toHaveProperty('batchChild');
  });
  // Covers: S6.1
  it('Clear after cleanup releases an authorized stopped writer and lets BUILD resume', async () => {
    const { root, slug, worktree } = await fixture();
    const guardPath = (
      await execa('git', ['rev-parse', '--git-path', 'ai-conductor-build-command-guard.json'], { cwd: worktree })
    ).stdout.trim();
    await claimBuildCommandGuard(join(worktree, guardPath), {
      owner: 'stopped-owner',
      command: 'format',
      branch: 'feature',
    });
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'removed interrupted output',
    ]);

    await expect(
      dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        isGuardOwnerStopped: () => true,
        print: () => {},
      }),
    ).resolves.toBe(0);

    await expect(inspectBuildCommandGuard(join(worktree, guardPath))).resolves.toEqual({ kind: 'absent' });
    const git = async (args: string[], options: { cwd?: string } = {}) => {
      const result = await execa('git', args, { cwd: options.cwd ?? worktree });
      return { stdout: result.stdout };
    };
    const conductor = new Conductor({
      stateFilePath: join(worktree, '.pipeline', 'conduct-state.json'),
      projectRoot: worktree,
      events: new ConductorEventEmitter(),
      stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
      git,
      config: {},
    }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };
    await expect(conductor.buildPreCheckMissReason()).resolves.toBeNull();
    const events = await readFile(join(worktree, '.pipeline', 'events.jsonl'), 'utf8');
    expect(events).toContain('halt_clear_authorized');
    expect(events).toContain('removed interrupted output');
  });

  // Covers: S6.1
  it('recovers a stopped command process through the production owner check', async () => {
    const { root, slug, worktree } = await fixture();
    const guardPath = (
      await execa('git', ['rev-parse', '--git-path', 'ai-conductor-build-command-guard.json'], { cwd: worktree })
    ).stdout.trim();
    await claimBuildCommandGuard(join(worktree, guardPath), {
      // A deliberately out-of-range PID is not live on supported platforms.
      owner: '999999999',
      command: 'format',
      branch: 'feature',
    });
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'removed interrupted output',
    ]);

    await expect(
      dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        print: () => {},
      }),
    ).resolves.toBe(0);

    await expect(inspectBuildCommandGuard(join(worktree, guardPath))).resolves.toEqual({ kind: 'absent' });
  });

  // Covers: S6.3
  it('Block premature recovery leaves the halt and guard intact until the writer remains stopped through authorization', async () => {
    const { root, slug, worktree } = await fixture();
    const guardPath = (
      await execa('git', ['rev-parse', '--git-path', 'ai-conductor-build-command-guard.json'], { cwd: worktree })
    ).stdout.trim();
    const guard = join(worktree, guardPath);
    await claimBuildCommandGuard(guard, { owner: 'writer', command: 'format', branch: 'feature' });
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'writer output inspected and cleaned',
    ]);
    let ownerChecks = 0;

    await expect(
      dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        isGuardOwnerStopped: () => ++ownerChecks === 1,
        print: () => {},
      }),
    ).resolves.toBe(1);

    expect(ownerChecks).toBe(2);
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({
      kind: 'retained',
      record: { owner: 'writer' },
    });
    await expect(access(join(worktree, '.pipeline', 'HALT'))).resolves.toBeUndefined();
    await expect(access(join(worktree, '.pipeline', 'HALT.class'))).resolves.toBeUndefined();
  });

  it('retains the halt and guard when authorization introduces checkout dirt', async () => {
    const { root, slug, worktree } = await fixture();
    const guardPath = (
      await execa('git', ['rev-parse', '--git-path', 'ai-conductor-build-command-guard.json'], { cwd: worktree })
    ).stdout.trim();
    const guard = join(worktree, guardPath);
    await claimBuildCommandGuard(guard, { owner: 'writer', command: 'format', branch: 'feature' });
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'checked',
    ]);
    await expect(
      dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        isGuardOwnerStopped: () => true,
        appendEvent: async () => writeFile(join(worktree, 'introduced-during-authorization.txt'), 'dirt'),
        print: () => {},
      }),
    ).resolves.toBe(1);
    await expect(inspectBuildCommandGuard(guard)).resolves.toMatchObject({ kind: 'retained' });
    await expect(access(join(worktree, '.pipeline', 'HALT'))).resolves.toBeUndefined();
  });

  it('clears an interactive needs-human halt, audits it first, and resolves its record', async () => {
    const { root, slug, worktree } = await fixture();
    const statePath = join(worktree, '.pipeline', 'conduct-state.json');
    const beforeState = await readFile(statePath);
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      '  plan amended and resealed  ',
    ]);
    expect(command).toEqual({ kind: 'halt-clear', feature: slug, rationale: '  plan amended and resealed  ' });
    let sawMarkersAtAppend = false;

    expect(
      await dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        appendEvent: async () => {
          sawMarkersAtAppend = await Promise.all([
            access(join(worktree, '.pipeline', 'HALT')),
            access(join(worktree, '.pipeline', 'HALT.class')),
          ]).then(() => true);
        },
        print: () => {},
      }),
    ).toBe(0);

    await expect(access(join(worktree, '.pipeline', 'HALT'))).rejects.toThrow();
    await expect(access(join(worktree, '.pipeline', 'HALT.class'))).rejects.toThrow();
    expect(await readFile(statePath)).toEqual(beforeState);
    expect(sawMarkersAtAppend).toBe(true);
    const events = (await readFile(join(worktree, '.pipeline', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events).toEqual([
      expect.objectContaining({
        type: 'halt_clear_authorized',
        feature: slug,
        operator: 'op',
        rationale: 'plan amended and resealed',
        haltClass: 'needs-human',
      }),
    ]);
    await expect(readFile(join(worktree, '.docs', 'halted', `${slug}.md`), 'utf8')).resolves.toContain(
      'Status: resolved\nResolution cause: operator\n',
    );
  });

  it.each(['kickback-cap', 'plan-gap', 'over-scope', 'protected-artifact'])(
    'preserves %s in the authorization event',
    async (haltClass) => {
      const { root, slug, worktree } = await fixture(haltClass);
      const command = detectHaltClearCommand([
        'node',
        'ai-conductor',
        'halt',
        'clear',
        '--feature',
        slug,
        '--rationale',
        'resolved',
      ]);
      expect(
        await dispatchHaltClearCommand(command!, {
          cwd: root,
          resolveMainRoot: async () => root,
          resolveOperator: () => 'op',
          isInteractive: () => true,
          print: () => {},
        }),
      ).toBe(0);
      const [event] = (await readFile(join(worktree, '.pipeline', 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(event.haltClass).toBe(haltClass);
      await expect(access(join(worktree, '.pipeline', 'HALT'))).rejects.toThrow();
      await expect(access(join(worktree, '.pipeline', 'HALT.class'))).rejects.toThrow();
      if (haltClass === 'over-scope') {
        expect(await readFile(join(worktree, '.pipeline', 'HALT.cleared'), 'utf8')).toBe('Await operator decision.\n');
      } else {
        await expect(access(join(worktree, '.pipeline', 'HALT.cleared'))).rejects.toThrow();
      }
    },
  );

  it('preserves an edited over-scope decision block when the halt is classed kickback-cap', async () => {
    const { root, slug, worktree } = await fixture('kickback-cap');
    const body = [
      'Refusal rework halted: prd_audit laps allowance exhausted.',
      '```json over-scope-decisions',
      '[{"kind":"revise-decision","criterion":"NC-1","decision":"accept","rationale":"matches main"}]',
      '```',
      'Kickback halt generation: g1',
      '',
    ].join('\n');
    await writeFile(join(worktree, '.pipeline', 'HALT'), body);
    await writeFile(join(worktree, '.pipeline', 'HALT.cleared'), 'stale earlier clear\n');
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'NC-1 accepted',
    ]);

    expect(
      await dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        print: () => {},
      }),
    ).toBe(0);

    await expect(access(join(worktree, '.pipeline', 'HALT'))).rejects.toThrow();
    expect(await readFile(join(worktree, '.pipeline', 'HALT.cleared'), 'utf8')).toBe(body);
  });

  it('refuses a feature that is not halted without authorizing a clear', async () => {
    const { root, slug, worktree } = await fixture();
    await unlink(join(worktree, '.pipeline', 'HALT'));
    const before = await refusalState(worktree);
    const out: string[] = [];
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'resolved',
    ]);

    expect(
      await dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        print: (line) => out.push(line),
      }),
    ).not.toBe(0);

    expect(out.join('\n')).toContain('not halted');
    await expectRefusalStateUnchanged(worktree, before);
  });

  it.each([
    ['missing', undefined],
    ['whitespace-only', '   '],
    ['over the byte bound', 'x'.repeat(MAX_OPERATOR_RATIONALE_BYTES + 1)],
  ])('refuses a %s rationale without changing halt state', async (_caseName, rationale) => {
    const { root, slug, worktree } = await fixture();
    const before = await refusalState(worktree);
    const out: string[] = [];
    const args = ['node', 'ai-conductor', 'halt', 'clear', '--feature', slug] as string[];
    if (rationale !== undefined) args.push('--rationale', rationale);
    const command = detectHaltClearCommand(args);
    expect(command).not.toBeNull();

    expect(
      await dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        print: (line) => out.push(line),
      }),
    ).not.toBe(0);

    expect(out.join('\n')).toContain('invalid rationale');
    await expectRefusalStateUnchanged(worktree, before);
  });

  it('refuses a non-interactive clear without changing halt state', async () => {
    const { root, slug, worktree } = await fixture();
    const before = await refusalState(worktree);
    const out: string[] = [];
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'resolved',
    ]);

    expect(
      await dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => false,
        print: (line) => out.push(line),
      }),
    ).not.toBe(0);

    expect(out.join('\n')).toContain('interactive local operator terminal');
    await expectRefusalStateUnchanged(worktree, before);
  });

  it('refuses an unresolved operator identity without changing halt state', async () => {
    const { root, slug, worktree } = await fixture();
    const before = await refusalState(worktree);
    const out: string[] = [];
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'resolved',
    ]);

    expect(
      await dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => undefined,
        isInteractive: () => true,
        print: (line) => out.push(line),
      }),
    ).not.toBe(0);

    expect(out.join('\n')).toContain('no approved operator identity');
    await expectRefusalStateUnchanged(worktree, before);
  });

  it('refuses an unavailable feature without writing under the main root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'halt-clear-cli-'));
    roots.push(root);
    const before = await readdir(root);
    const out: string[] = [];
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      'unknown-feature',
      '--rationale',
      'resolved',
    ]);

    expect(
      await dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        print: (line) => out.push(line),
      }),
    ).not.toBe(0);

    expect(out.join('\n')).toContain("feature 'unknown-feature' is unavailable");
    await expect(readdir(root)).resolves.toEqual(before);
  });

  it('keeps halt markers when authorization event append fails', async () => {
    const { root, slug, worktree } = await fixture();
    const out: string[] = [];
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'resolved',
    ]);

    expect(
      await dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        appendEvent: () => {
          throw new Error('event store unavailable');
        },
        print: (line) => out.push(line),
      }),
    ).not.toBe(0);

    await expect(access(join(worktree, '.pipeline', 'HALT'))).resolves.toBeUndefined();
    await expect(access(join(worktree, '.pipeline', 'HALT.class'))).resolves.toBeUndefined();
    expect(out.join('\n')).toContain('event store unavailable');
  });

  it('clears halt markers but warns when the durable record cannot be pushed', async () => {
    const { root, slug, worktree } = await fixture();
    const out: string[] = [];
    const command = detectHaltClearCommand([
      'node',
      'ai-conductor',
      'halt',
      'clear',
      '--feature',
      slug,
      '--rationale',
      'resolved',
    ]);

    expect(
      await dispatchHaltClearCommand(command!, {
        cwd: root,
        resolveMainRoot: async () => root,
        resolveOperator: () => 'op',
        isInteractive: () => true,
        supersedeRecord: async () => ({ kind: 'pushFailed', reason: 'remote down' }),
        print: (line) => out.push(line),
      }),
    ).toBe(0);

    await expect(access(join(worktree, '.pipeline', 'HALT'))).rejects.toThrow();
    await expect(access(join(worktree, '.pipeline', 'HALT.class'))).rejects.toThrow();
    const events = (await readFile(join(worktree, '.pipeline', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'halt_clear_authorized' });
    expect(out.join('\n')).toContain('remote down');
  });
});
