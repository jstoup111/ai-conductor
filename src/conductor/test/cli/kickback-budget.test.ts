// Covers: task:rem-prd-audit-R20
// Covers: task:8, task:9, task:11, task:27, task:28, task:31.2, task:33
// Covers: task:1, task:2, task:3, task:4
// Covers: task:7
import { describe, expect, it } from 'vitest';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { execa } from 'execa';

import { detectKickbackBudgetCommand } from '../../src/cli.js';
import { resolveMachineOperatorIdentity } from '../../src/engine/cli-operator-authority.js';
import { dispatchKickbackBudgetCommand } from '../../src/engine/kickback-budget-cli.js';
import { createConductStateLease } from '../../src/engine/conduct-state-lease.js';
import { appendCloseoutEvent } from '../../src/engine/closeout-events.js';
import { parseChildId } from '../../src/engine/child-context.js';
import { readPlanGrowthBudget } from '../../src/engine/remediation-caps.js';
import { makeGitRunner } from '../../src/engine/rebase.js';
import { cascadeUpdateLines, readCascadeCounts, updateCascadeLimit } from '../../src/engine/restack/cascade-cap.js';
import type { GhRunner } from '../../src/engine/tracker-client.js';

const execFileP = promisify(execFile);
const baseEntry = { count: 1, cumulative: 1, treeHash: null, lastReason: 'cap', priorVerdict: true, resolvedBefore: 0 };
const conductorRoot = resolve(import.meta.dirname, '../..');
const cliEntry = join(conductorRoot, 'src', 'index.ts');
const tsxLoader = join(conductorRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');

function runKickbackBudget(args: readonly string[], cwd: string) {
  return execFileP(process.execPath, ['--import', tsxLoader, cliEntry, 'kickback-budget', ...args], {
    cwd,
    env: { ...process.env, CONDUCT_DAEMON_SESSION_UNSAFE_ALLOW: '1' },
  });
}

async function makeFeature(ledger: unknown): Promise<{ root: string; worktree: string }> {
  const root = await mkdtemp(join(tmpdir(), 'kickback-budget-cli-'));
  const worktree = join(root, '.worktrees', 'feature');
  await mkdir(join(worktree, '.pipeline'), { recursive: true });
  await writeFile(
    join(worktree, '.pipeline', 'kickback-ledger.json'),
    typeof ledger === 'string' ? ledger : JSON.stringify(ledger),
  );
  return { root, worktree };
}

async function expectRefusalIsInert(
  fixture: { root: string; worktree: string },
  command: Parameters<typeof dispatchKickbackBudgetCommand>[0],
  expectedCode: number,
): Promise<void> {
  const ledgerPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
  const before = await readFile(ledgerPath);
  expect(
    await dispatchKickbackBudgetCommand(command, {
      cwd: fixture.root,
      resolveMainRoot: async () => fixture.root,
      isInteractive: () => true,
      resolveOperator: () => 'operator',
      print: () => {},
    }),
  ).toBe(expectedCode);
  await expect(access(join(fixture.root, '.daemon', 'parked', 'feature'))).rejects.toThrow();
  await expect(access(`${ledgerPath}.lease`)).rejects.toThrow();
  expect(await readFile(ledgerPath)).toEqual(before);
}

describe('detectKickbackBudgetCommand', () => {
  it('accepts the three supported command shapes', async () => {
    expect(
      detectKickbackBudgetCommand([
        'node',
        'conduct',
        'kickback-budget',
        'inspect',
        '--feature',
        'feature',
        '--format',
        'json',
      ]),
    ).toEqual({ kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'json' });
    expect(
      detectKickbackBudgetCommand([
        'node',
        'conduct',
        'kickback-budget',
        'raise',
        '--feature',
        'feature',
        '--gate',
        'build_review',
        '--by',
        '2',
        '--rationale',
        'evidence',
      ]),
    ).toMatchObject({ action: 'raise', feature: 'feature', gate: 'build_review', by: 2, rationale: 'evidence' });
    expect(
      detectKickbackBudgetCommand([
        'node',
        'conduct',
        'kickback-budget',
        'reset',
        '--feature',
        'feature',
        '--gate',
        'prd_audit',
        '--rationale',
        'fresh review',
      ]),
    ).toMatchObject({ action: 'reset', feature: 'feature', gate: 'prd_audit', rationale: 'fresh review' });

    const fixture = await makeFeature({ version: 1, gates: { build_review: baseEntry } });
    try {
      const ledgerPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const before = await readFile(ledgerPath);
      const inspect = await runKickbackBudget(['inspect', '--feature', 'feature'], fixture.root);
      expect(inspect.stdout).toContain('build_review');
      const jsonInspect = await runKickbackBudget(
        ['inspect', '--feature', 'feature', '--format', 'json'],
        fixture.root,
      );
      expect(JSON.parse(jsonInspect.stdout)).toMatchObject({ gates: expect.any(Array) });
      for (const args of [
        ['raise', '--feature', 'feature', '--gate', 'build_review', '--by', '2', '--rationale', 'evidence'],
        ['reset', '--feature', 'feature', '--gate', 'prd_audit', '--rationale', 'fresh review'],
      ]) {
        await expect(runKickbackBudget(args, fixture.root)).rejects.toMatchObject({
          code: 2,
          stdout: expect.stringContaining('mutations require an interactive local operator terminal'),
        });
      }
      expect(await readFile(ledgerPath)).toEqual(before);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each([
    ['unknown action', ['node', 'conduct', 'kickback-budget', 'drop', '--feature', 'feature']],
    ['path-like feature', ['node', 'conduct', 'kickback-budget', 'inspect', '--feature', '../feature']],
    [
      'zero raise',
      [
        'node',
        'conduct',
        'kickback-budget',
        'raise',
        '--feature',
        'feature',
        '--gate',
        'build_review',
        '--by',
        '0',
        '--rationale',
        'why',
      ],
    ],
    [
      'fractional raise',
      [
        'node',
        'conduct',
        'kickback-budget',
        'raise',
        '--feature',
        'feature',
        '--gate',
        'build_review',
        '--by',
        '1.5',
        '--rationale',
        'why',
      ],
    ],
    [
      'empty rationale',
      [
        'node',
        'conduct',
        'kickback-budget',
        'reset',
        '--feature',
        'feature',
        '--gate',
        'build_review',
        '--rationale',
        '  ',
      ],
    ],
  ])('rejects %s', (_name, argv) => {
    expect(detectKickbackBudgetCommand(argv)).toBeNull();
  });

  it('accepts --child on each action and rejects repeated flags', () => {
    expect(
      detectKickbackBudgetCommand(['node', 'conduct', 'kickback-budget', 'inspect', '--feature', 'f', '--child', '2']),
    ).toEqual({ kind: 'kickback-budget', action: 'inspect', feature: 'f', format: 'human', child: '2' });
    expect(
      detectKickbackBudgetCommand([
        'node',
        'conduct',
        'kickback-budget',
        'inspect',
        '--feature',
        'f',
        '--child',
        '2',
        '--child',
        '2',
      ]),
    ).toBeNull();
    expect(
      detectKickbackBudgetCommand([
        'node',
        'conduct',
        'kickback-budget',
        'raise',
        '--feature',
        'f',
        '--gate',
        'build_review',
        '--by',
        '1',
        '--rationale',
        'r',
        '--child',
        '2',
      ]),
    ).toMatchObject({ action: 'raise', child: '2' });
    expect(
      detectKickbackBudgetCommand([
        'node',
        'conduct',
        'kickback-budget',
        'reset',
        '--feature',
        'f',
        '--gate',
        'build_review',
        '--rationale',
        'r',
        '--child',
        '2',
      ]),
    ).toMatchObject({ action: 'reset', child: '2' });
  });

  it.each([
    ['missing action', ['node', 'conduct', 'kickback-budget'], /missing action/i],
    ['unknown action', ['node', 'conduct', 'kickback-budget', 'drop'], /unknown action/i],
    ['stray argument', ['node', 'conduct', 'kickback-budget', 'inspect', 'extra'], /unexpected argument.*extra/i],
    [
      'unknown option',
      ['node', 'conduct', 'kickback-budget', 'inspect', '--unknown', 'x'],
      /unknown option.*--unknown/i,
    ],
    [
      'repeated option',
      ['node', 'conduct', 'kickback-budget', 'inspect', '--feature', 'f', '--feature', 'g'],
      /repeated option.*--feature/i,
    ],
    [
      'missing option value',
      ['node', 'conduct', 'kickback-budget', 'inspect', '--feature'],
      /missing value.*--feature/i,
    ],
    ['missing feature', ['node', 'conduct', 'kickback-budget', 'inspect'], /missing required.*--feature/i],
    [
      'incompatible gate',
      ['node', 'conduct', 'kickback-budget', 'inspect', '--feature', 'f', '--gate', 'prd_audit'],
      /--gate.*only supported.*raise.*reset/i,
    ],
    ['invalid feature', ['node', 'conduct', 'kickback-budget', 'inspect', '--feature', '../f'], /invalid --feature/i],
    [
      'invalid format',
      ['node', 'conduct', 'kickback-budget', 'inspect', '--feature', 'f', '--format', 'xml'],
      /invalid --format/i,
    ],
    [
      'invalid child',
      ['node', 'conduct', 'kickback-budget', 'inspect', '--feature', 'f', '--child', 'zero'],
      /invalid --child/i,
    ],
    [
      'missing gate',
      ['node', 'conduct', 'kickback-budget', 'reset', '--feature', 'f', '--rationale', 'reason'],
      /missing required.*--gate/i,
    ],
    [
      'unknown gate',
      ['node', 'conduct', 'kickback-budget', 'reset', '--feature', 'f', '--gate', 'bad', '--rationale', 'reason'],
      /invalid --gate/i,
    ],
    [
      'missing raise amount',
      ['node', 'conduct', 'kickback-budget', 'raise', '--feature', 'f', '--gate', 'prd_audit', '--rationale', 'reason'],
      /missing required.*--by/i,
    ],
    [
      'invalid raise amount',
      [
        'node',
        'conduct',
        'kickback-budget',
        'raise',
        '--feature',
        'f',
        '--gate',
        'prd_audit',
        '--by',
        '0',
        '--rationale',
        'reason',
      ],
      /invalid --by/i,
    ],
    [
      'missing rationale',
      ['node', 'conduct', 'kickback-budget', 'reset', '--feature', 'f', '--gate', 'prd_audit'],
      /missing required.*--rationale/i,
    ],
    [
      'invalid rationale',
      ['node', 'conduct', 'kickback-budget', 'reset', '--feature', 'f', '--gate', 'prd_audit', '--rationale', '  '],
      /invalid --rationale/i,
    ],
  ])('reports %s through the diagnostic sink', async (_name, argv, expected) => {
    const fixture = await makeFeature({ version: 1, gates: {} });
    try {
      const ledgerPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const before = await readFile(ledgerPath);
      await expect(runKickbackBudget(argv.slice(3), fixture.root)).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringMatching(expected),
      });
      await expect(runKickbackBudget(argv.slice(3), fixture.root)).rejects.toMatchObject({
        stderr: expect.not.stringMatching(/unknown command|inline SDLC pipeline/i),
      });
      expect(await readFile(ledgerPath)).toEqual(before);
      await expect(access(join(fixture.root, '.daemon'))).rejects.toThrow();
      await expect(access(join(fixture.root, 'conduct-state.json'))).rejects.toThrow();
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('leaves unrelated commands silent', () => {
    const diagnostics: string[] = [];
    expect(
      detectKickbackBudgetCommand(['node', 'conduct', 'not-a-command'], (message) => diagnostics.push(message)),
    ).toBeNull();
    expect(diagnostics).toEqual([]);
  });
});

describe('kickback-budget malformed CLI requests', () => {
  it('routes help that limits --gate to raise and reset', async () => {
    const result = await execa(process.execPath, ['--import', tsxLoader, cliEntry, 'kickback-budget', '--help'], {
      cwd: conductorRoot,
      env: { ...process.env, CONDUCT_DAEMON_SESSION_UNSAFE_ALLOW: '1' },
      reject: false,
    });

    expect(result).toMatchObject({ exitCode: 0, stderr: '' });
    expect(result.stdout).toMatch(/--gate <gate>.*raise and reset only/is);
  });

  it('reports an incompatible inspect gate before fallback or state changes', async () => {
    const fixture = await makeFeature({ version: 1, gates: {} });
    try {
      const ledgerPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const before = await readFile(ledgerPath);
      await expect(
        runKickbackBudget(['inspect', '--feature', 'feature', '--gate', 'prd_audit'], fixture.root),
      ).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringMatching(/--gate.*only supported.*raise.*reset/i),
      });
      await expect(
        runKickbackBudget(['inspect', '--feature', 'feature', '--gate', 'prd_audit'], fixture.root),
      ).rejects.toMatchObject({
        stderr: expect.not.stringMatching(/unknown command|inline SDLC pipeline/i),
      });
      expect(await readFile(ledgerPath)).toEqual(before);
      await expect(access(join(fixture.root, '.daemon'))).rejects.toThrow();
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

// Covers: task:33
// A named child is the entire recovery-accounting scope; sibling and feature-wide
// ledgers cannot be adjusted as a side effect.
describe('kickback-budget raise and reset --child', () => {
  const capEvidence = {
    gate: 'build_review',
    consumed: 5,
    limit: 5,
    latestReason: 'cap',
    haltGeneration: 'child-halt',
  };

  async function childFixture(): Promise<{
    root: string;
    worktree: string;
    flat: string;
    child1: string;
    child2: string;
  }> {
    const fixture = await makeFeature({ version: 1, gates: { build_review: { ...baseEntry, cumulative: 2 } } });
    const children = join(fixture.worktree, '.pipeline', 'children');
    for (const child of ['1', '2']) await mkdir(join(children, child), { recursive: true });
    await writeFile(
      join(children, '1', 'kickback-ledger.json'),
      JSON.stringify({ version: 1, gates: { build_review: { ...baseEntry, cumulative: 4 } } }),
    );
    await writeFile(
      join(children, '2', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: { build_review: { ...baseEntry, cumulative: 5, capEvidence } },
      }),
    );
    await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: child-halt');
    await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'needs-human');
    return {
      ...fixture,
      flat: join(fixture.worktree, '.pipeline', 'kickback-ledger.json'),
      child1: join(children, '1', 'kickback-ledger.json'),
      child2: join(children, '2', 'kickback-ledger.json'),
    };
  }

  const mutate = (fixture: { root: string }, action: 'raise' | 'reset', output: string[] = []) =>
    dispatchKickbackBudgetCommand(
      {
        kind: 'kickback-budget',
        action,
        feature: 'feature',
        gate: 'build_review',
        ...(action === 'raise' ? { by: 1 } : {}),
        rationale: 'operator evidence',
        format: 'human',
        child: '2',
      },
      {
        cwd: fixture.root,
        resolveMainRoot: async () => fixture.root,
        isInteractive: () => true,
        resolveOperator: () => 'operator',
        print: (line) => output.push(line),
        appendEvent: () => {},
      },
    );

  it('raises only the named child ledger', async () => {
    const fixture = await childFixture();
    try {
      const flatBefore = await readFile(fixture.flat);
      const child1Before = await readFile(fixture.child1);
      expect(await mutate(fixture, 'raise')).toBe(0);
      let child2 = JSON.parse(await readFile(fixture.child2, 'utf8'));
      expect(child2.gates.build_review.effectiveLimit).toBe(6);
      expect(child2.gates.build_review.resumeAuthorization).toMatchObject({
        haltGeneration: 'child-halt',
        consumed: false,
      });
      expect(await readFile(fixture.flat)).toEqual(flatBefore);
      expect(await readFile(fixture.child1)).toEqual(child1Before);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reports the flat raised plan-growth cap after raising a child-owned gate', async () => {
    const fixture = await childFixture();
    try {
      await writeFile(
        fixture.flat,
        JSON.stringify({
          version: 1,
          effectiveGrowthCap: 15,
          growth: { authored: 10, added: 3, byGate: { build_review: 3 } },
          gates: { build_review: { ...baseEntry, cumulative: 2 } },
        }),
      );
      const flatBefore = await readFile(fixture.flat);
      const output: string[] = [];
      expect(await mutate(fixture, 'raise', output)).toBe(0);
      expect(JSON.parse(await readFile(fixture.child2, 'utf8')).gates.build_review.effectiveLimit).toBe(6);
      expect(await readFile(fixture.flat)).toEqual(flatBefore);
      expect(output.join('\n')).toContain('Plan growth: 3/15 added; 12 remaining (raised cap)');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('resets only the named child ledger', async () => {
    const fixture = await childFixture();
    try {
      const flatBefore = await readFile(fixture.flat);
      const child1Before = await readFile(fixture.child1);
      expect(await mutate(fixture, 'reset')).toBe(0);
      const child2 = JSON.parse(await readFile(fixture.child2, 'utf8'));
      expect(child2.gates.build_review.cumulative).toBe(0);
      expect(await readFile(fixture.flat)).toEqual(flatBefore);
      expect(await readFile(fixture.child1)).toEqual(child1Before);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('refuses a mutation for a child without state before parking or changing a ledger', async () => {
    const fixture = await childFixture();
    try {
      const before = await readFile(fixture.child2);
      const output: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          {
            kind: 'kickback-budget',
            action: 'raise',
            feature: 'feature',
            gate: 'build_review',
            by: 1,
            rationale: 'operator evidence',
            format: 'human',
            child: '3',
          },
          {
            cwd: fixture.root,
            resolveMainRoot: async () => fixture.root,
            isInteractive: () => true,
            print: (line) => output.push(line),
          },
        ),
      ).toBe(1);
      expect(output).toEqual(['kickback-budget: child 3 has no child state.']);
      expect(await readFile(fixture.child2)).toEqual(before);
      await expect(access(join(fixture.root, '.daemon', 'parked', 'feature'))).rejects.toThrow();
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

describe('kickback-budget inspect --child', () => {
  const childLedger = { version: 1, gates: { build_review: baseEntry } };

  async function inspect(
    fixture: { root: string },
    child: string | undefined,
    format: 'human' | 'json' = 'human',
  ): Promise<{ code: number; output: string }> {
    if (child !== undefined) await execFileP('git', ['init', '-q'], { cwd: fixture.root });
    const lines: string[] = [];
    const code = await dispatchKickbackBudgetCommand(
      {
        kind: 'kickback-budget',
        action: 'inspect',
        feature: 'feature',
        format,
        ...(child === undefined ? {} : { child }),
      },
      { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => lines.push(line) },
    );
    return { code, output: lines.join('\n') };
  }

  async function makeChildFeature(childLedgerContents: unknown): Promise<{ root: string; worktree: string }> {
    const fixture = await makeFeature({ version: 1, gates: {} });
    const childPipeline = join(fixture.worktree, '.pipeline', 'children', '2');
    await mkdir(childPipeline, { recursive: true });
    await writeFile(
      join(childPipeline, 'kickback-ledger.json'),
      typeof childLedgerContents === 'string' ? childLedgerContents : JSON.stringify(childLedgerContents),
    );
    return fixture;
  }

  async function writeCascadeFixture(
    fixture: { root: string; worktree: string },
    counts: unknown,
    tier: 'L' | undefined,
  ): Promise<void> {
    await execFileP('git', ['init', '-q'], { cwd: fixture.root });
    await mkdir(join(fixture.root, '.ai-conductor'), { recursive: true });
    await writeFile(join(fixture.root, '.ai-conductor', 'config.yml'), 'stacked_prs:\n  enabled: true\n');
    if (tier !== undefined) {
      await writeFile(
        join(fixture.worktree, '.pipeline', 'conduct-state.json'),
        JSON.stringify({ complexity_tier: tier }),
      );
    }
    const git = makeGitRunner(fixture.worktree);
    const written = await git(['hash-object', '-w', '--stdin'], { input: JSON.stringify(counts) });
    await git(['update-ref', 'refs/conductor/feature/cascades', written.stdout.trim()]);
  }

  it.each(['0', '10', 'two'])('rejects invalid child %s before reconciliation or ledger reads', async (child) => {
    const fixture = await makeFeature('{corrupt');
    try {
      await expect(inspect(fixture, child)).resolves.toEqual({
        code: 1,
        output: `kickback-budget: invalid child id "${child}".`,
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('rejects a missing child state before reconciliation or ledger reads', async () => {
    const fixture = await makeFeature({ version: 1, gates: { build_review: baseEntry } });
    try {
      const flat = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const before = await readFile(flat);
      await expect(inspect(fixture, '3')).resolves.toEqual({
        code: 1,
        output: 'kickback-budget: child 3 has no child state.',
      });
      expect(await readFile(flat)).toEqual(before);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('renders all originating-child cascades and the tier allowance in human and JSON views', async () => {
    const fixture = await makeChildFeature(childLedger);
    try {
      await writeCascadeFixture(fixture, { version: 1, counts: { 1: 4, 2: 3 } }, 'L');

      const human = await inspect(fixture, '2');
      expect(human.code).toBe(0);
      expect(human.output).toContain(
        'Restack cascades — tier L allowance 8 (default)\nchild 1: 4/8 consumed; 4 remaining\nchild 2: 3/8 consumed; 5 remaining',
      );

      const json = await inspect(fixture, '2', 'json');
      expect(json.code).toBe(0);
      expect(JSON.parse(json.output).restackCascades).toEqual({
        tier: 'L',
        allowance: 8,
        source: 'default',
        children: [
          { child: 1, consumed: 4, limit: 8, remaining: 4, raised: false },
          { child: 2, consumed: 3, limit: 8, remaining: 5, raised: false },
        ],
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('renders raised, absent, and unrecorded cascade state', async () => {
    const fixture = await makeChildFeature(childLedger);
    try {
      await writeCascadeFixture(fixture, { version: 1, counts: { 2: 3 }, limits: { 2: 10 } }, 'L');
      expect((await inspect(fixture, '2')).output).toContain('child 2: 3/10 consumed; 7 remaining (raised)');

      const absent = await makeChildFeature(childLedger);
      try {
        await execFileP('git', ['init', '-q'], { cwd: absent.root });
        await mkdir(join(absent.root, '.ai-conductor'), { recursive: true });
        await writeFile(join(absent.root, '.ai-conductor', 'config.yml'), 'stacked_prs:\n  enabled: true\n');
        await writeFile(
          join(absent.worktree, '.pipeline', 'conduct-state.json'),
          JSON.stringify({ complexity_tier: 'L' }),
        );
        expect((await inspect(absent, '2')).output).toContain(
          'Restack cascades — tier L allowance 8 (default)\nnone charged',
        );
      } finally {
        await rm(absent.root, { recursive: true, force: true });
      }

      const unrecorded = await makeChildFeature(childLedger);
      try {
        await writeCascadeFixture(unrecorded, { version: 1, counts: {} }, undefined);
        const human = await inspect(unrecorded, '2');
        expect(human.output).toContain('Restack cascades — tier unrecorded, treated as M; allowance 3 (default)');
        expect(JSON.parse((await inspect(unrecorded, '2', 'json')).output).restackCascades.tier).toBeNull();
      } finally {
        await rm(unrecorded.root, { recursive: true, force: true });
      }
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reports malformed cascade state without hiding other budget blocks', async () => {
    const fixture = await makeChildFeature(childLedger);
    try {
      await writeCascadeFixture(fixture, { malformed: true }, 'L');
      const result = await inspect(fixture, '2');
      expect(result.code).toBe(1);
      expect(result.output).toContain('Kickback budget (build_review):');
      expect(result.output).toMatch(
        /Restack cascades: unavailable \(refs\/conductor\/feature\/cascades contains malformed cascade counts\)/,
      );
      const json = await inspect(fixture, '2', 'json');
      expect(json.code).toBe(1);
      expect(JSON.parse(json.output).restackCascades).toEqual({
        unavailable: 'refs/conductor/feature/cascades contains malformed cascade counts',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('leaves non-stacked inspect output unchanged', async () => {
    const fixture = await makeFeature({ version: 1, gates: { build_review: baseEntry } });
    try {
      const human = await inspect(fixture, undefined);
      expect(human.code).toBe(0);
      expect(human.output).not.toContain('Restack cascades');
      const json = JSON.parse((await inspect(fixture, undefined, 'json')).output);
      expect(json).not.toHaveProperty('restackCascades');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('routes whole-feature gates to the flat ledger while retaining child-owned gates', async () => {
    const adjustment = (id: string) => ({
      id,
      kind: 'raise' as const,
      beforeConsumed: 2,
      afterConsumed: 2,
      beforeLimit: 2,
      afterLimit: 4,
      operator: 'operator',
      rationale: 'more review',
      timestamp: '2026-10-23T00:00:00.000Z',
      haltGeneration: 'g1',
      allowance: 'laps' as const,
    });
    const fixture = await makeFeature({
      version: 1,
      effectiveGrowthCap: 15,
      growth: { authored: 10, added: 3, byGate: { prd_audit: 3 } },
      gates: {
        architecture_review_as_built: {
          ...baseEntry,
          laps: 3,
          effectiveLapCap: 4,
          adjustmentsKnown: true,
          adjustments: [adjustment('as-built-raise')],
          capEvidence: {
            gate: 'architecture_review_as_built',
            consumed: 3,
            limit: 3,
            latestReason: 'cap',
            haltGeneration: 'g1',
            allowance: 'laps',
          },
          resumeAuthorization: { adjustmentId: 'as-built-raise', haltGeneration: 'g1', consumed: false },
        },
        prd_audit: {
          ...baseEntry,
          laps: 5,
          effectiveLapCap: 5,
          adjustmentsKnown: true,
          adjustments: [adjustment('prd-raise-1'), adjustment('prd-raise-2')],
        },
        build_review: { ...baseEntry, cumulative: 1 },
      },
    });
    try {
      const childPath = join(fixture.worktree, '.pipeline', 'children', '2');
      await mkdir(childPath, { recursive: true });
      await writeFile(
        join(childPath, 'kickback-ledger.json'),
        JSON.stringify({
          version: 1,
          gates: {
            architecture_review_as_built: { ...baseEntry, laps: 0, adjustmentsKnown: true },
            prd_audit: { ...baseEntry, laps: 0, adjustmentsKnown: true },
            build_review: { ...baseEntry, cumulative: 4, effectiveLimit: 6 },
            restack: { ...baseEntry, cumulative: 2, lastReason: 'child two restack' },
          },
        }),
      );
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: g1');

      const human = await inspect(fixture, '2');
      const planGrowth = await readPlanGrowthBudget(fixture.worktree, {} as never, { persist: false });
      expect(human.code).toBe(0);
      expect(human.output).toContain('Kickback budget (architecture_review_as_built): 3/4 consumed; 1 remaining');
      expect(human.output).toContain('Adjustment history: raise as-built-raise (laps)');
      expect(human.output).toContain('Resume authorization: awaiting daemon sweep');
      expect(human.output).toContain('Kickback budget (build_review): 4/6 consumed; 2 remaining');
      expect(human.output).toContain('Kickback budget (restack): 0/3 consumed; 3 remaining');
      expect(human.output).toContain('Latest reason: child two restack');
      expect(planGrowth.growth.added).toBe(3);
      const expectedPlanGrowth = `Plan growth: ${planGrowth.growth.added}/15 added; ${planGrowth.growth.remaining} remaining (raised cap)`;
      const gateBlocks = human.output.split('\n\n').filter((block) => block.startsWith('Kickback budget ('));
      expect(gateBlocks).toHaveLength(4);
      for (const block of gateBlocks) expect(block).toContain(expectedPlanGrowth);

      const json = await inspect(fixture, '2', 'json');
      expect(json.code).toBe(0);
      const parsed = JSON.parse(json.output) as { child: number; gates: Array<Record<string, unknown>> };
      expect(parsed.child).toBe(2);
      expect(parsed.gates.find((gate) => gate.gate === 'prd_audit')).toMatchObject({
        consumed: 5,
        limit: 5,
        laps: 5,
        lapCap: 5,
        adjustments: [expect.objectContaining({ id: 'prd-raise-1' }), expect.objectContaining({ id: 'prd-raise-2' })],
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('shows a feature-wide raise in the child inspect view', async () => {
    const fixture = await makeChildFeature({
      version: 1,
      gates: { architecture_review_as_built: { ...baseEntry, laps: 0 } },
    });
    try {
      await writeFile(
        join(fixture.worktree, '.pipeline', 'conduct-state.json'),
        JSON.stringify({ complexity_tier: 'M' }),
      );
      await mkdir(join(fixture.worktree, '.ai-conductor'), { recursive: true });
      await writeFile(
        join(fixture.worktree, '.ai-conductor', 'config.yml'),
        'architecture_review_as_built:\n  max_remediation_laps:\n    M: 3\n',
      );
      await writeFile(
        join(fixture.worktree, '.pipeline', 'kickback-ledger.json'),
        JSON.stringify({
          version: 1,
          gates: {
            architecture_review_as_built: {
              ...baseEntry,
              laps: 3,
              effectiveLapCap: 3,
              capEvidence: {
                gate: 'architecture_review_as_built',
                consumed: 3,
                limit: 3,
                latestReason: 'cap',
                haltGeneration: 'g1',
                allowance: 'laps',
              },
            },
          },
        }),
      );
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: g1');
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'kickback-cap');
      expect(
        await dispatchKickbackBudgetCommand(
          {
            kind: 'kickback-budget',
            action: 'raise',
            feature: 'feature',
            gate: 'architecture_review_as_built',
            by: 1,
            rationale: 'more review',
            format: 'human',
            child: '2',
          },
          {
            cwd: fixture.root,
            resolveMainRoot: async () => fixture.root,
            isInteractive: () => true,
            resolveOperator: () => 'operator',
            print: () => {},
            appendEvent: () => {},
          },
        ),
      ).toBe(0);
      const entry = JSON.parse(await readFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'))
        .gates.architecture_review_as_built;
      const adjustmentId = entry.adjustments[0].id;
      const result = await inspect(fixture, '2');
      expect(result.code).toBe(0);
      expect(result.output).toContain('Kickback budget (architecture_review_as_built): 3/4 consumed; 1 remaining');
      expect(result.output).toContain('tier M allowance 4 (raised from 3)');
      expect(result.output).toContain(`Adjustment history: raise ${adjustmentId} (laps)`);
      const json = await inspect(fixture, '2', 'json');
      expect(json.code).toBe(0);
      expect(JSON.parse(json.output).gates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ gate: 'architecture_review_as_built', tier: 'M', allowanceSource: 'raised' }),
        ]),
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('shows a flat pending prd-audit lap charge in the child view', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: { prd_audit: { ...baseEntry, laps: 3, effectiveLapCap: 5 } },
      pendingRepair: {
        receiptId: 'pending-prd',
        taskIds: ['repair-1'],
        charges: { prd_audit: { laps: 1, growth: 0 } },
      },
    });
    try {
      const childPipeline = join(fixture.worktree, '.pipeline', 'children', '2');
      await mkdir(childPipeline, { recursive: true });
      await writeFile(
        join(childPipeline, 'kickback-ledger.json'),
        JSON.stringify({
          version: 1,
          gates: { prd_audit: { ...baseEntry, laps: 0 } },
        }),
      );
      const result = await inspect(fixture, '2');
      expect(result.code).toBe(0);
      expect(result.output).toContain('Kickback budget (prd_audit): 3/5 consumed; 1 remaining');
      expect(result.output).toContain('Pending charge: 1 lap (charged when build dispatches)');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reconciles a recorded flat prd-audit adjustment exactly once in the child view', async () => {
    const pending = {
      id: 'flat-prd-raise',
      kind: 'raise' as const,
      beforeConsumed: 3,
      afterConsumed: 3,
      beforeLimit: 3,
      afterLimit: 4,
      operator: 'operator',
      rationale: 'one more review',
      timestamp: '2026-10-23T00:00:00.000Z',
      haltGeneration: 'flat-halt',
      allowance: 'laps' as const,
    };
    const fixture = await makeFeature({
      version: 1,
      gates: {
        prd_audit: {
          ...baseEntry,
          laps: 3,
          effectiveLapCap: 3,
          capEvidence: {
            gate: 'prd_audit',
            consumed: 3,
            limit: 3,
            latestReason: 'cap',
            haltGeneration: 'flat-halt',
            allowance: 'laps',
          },
          pendingAdjustment: pending,
        },
      },
    });
    try {
      const childPipeline = join(fixture.worktree, '.pipeline', 'children', '2');
      await mkdir(childPipeline, { recursive: true });
      await writeFile(
        join(childPipeline, 'kickback-ledger.json'),
        JSON.stringify({
          version: 1,
          gates: { prd_audit: { ...baseEntry, laps: 0 } },
        }),
      );
      appendCloseoutEvent(fixture.worktree, {
        type: 'kickback_budget_adjustment_authorized',
        adjustmentId: pending.id,
        gate: 'prd_audit',
        kind: 'raise',
        feature: 'feature',
        operator: pending.operator,
        rationale: pending.rationale,
        beforeConsumed: pending.beforeConsumed,
        afterConsumed: pending.afterConsumed,
        beforeLimit: pending.beforeLimit,
        afterLimit: pending.afterLimit,
        ts: pending.timestamp,
        allowance: 'laps',
      });

      const first = await inspect(fixture, '2');
      expect(first.code).toBe(0);
      expect(first.output).toContain('Kickback budget (prd_audit): 3/4 consumed; 1 remaining');
      const flatPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const reconciled = JSON.parse(await readFile(flatPath, 'utf8')).gates.prd_audit;
      expect(reconciled.pendingAdjustment).toBeUndefined();
      expect(reconciled.adjustments).toMatchObject([{ id: pending.id }]);
      expect(reconciled.adjustments).toHaveLength(1);

      const beforeSecond = await readFile(flatPath);
      expect((await inspect(fixture, '2')).code).toBe(0);
      expect(await readFile(flatPath)).toEqual(beforeSecond);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('keeps both ledgers unchanged when child inspect has no pending adjustments', async () => {
    const fixture = await makeFeature({ version: 1, gates: { prd_audit: { ...baseEntry, laps: 1 } } });
    try {
      const childPipeline = join(fixture.worktree, '.pipeline', 'children', '2');
      await mkdir(childPipeline, { recursive: true });
      const childPath = join(childPipeline, 'kickback-ledger.json');
      await writeFile(
        childPath,
        JSON.stringify({ version: 1, gates: { build_review: { ...baseEntry, cumulative: 2 } } }),
      );
      const flatPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const flatBefore = await readFile(flatPath);
      const childBefore = await readFile(childPath);
      expect((await inspect(fixture, '2')).code).toBe(0);
      expect(await readFile(flatPath)).toEqual(flatBefore);
      expect(await readFile(childPath)).toEqual(childBefore);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('refuses a child view when the flat ledger is unreadable', async () => {
    const fixture = await makeChildFeature({ version: 1, gates: { build_review: baseEntry } });
    try {
      await writeFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), '{corrupt');
      await expect(inspect(fixture, '2')).resolves.toEqual({
        code: 1,
        output: 'kickback-budget: ledger is unreadable.',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('takes a malformed flat gate availability from the flat ledger', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: {
        prd_audit: { ...baseEntry, laps: -1 },
        architecture_review_as_built: { ...baseEntry, laps: 2, effectiveLapCap: 4 },
        build_review: { ...baseEntry, cumulative: 1 },
      },
    });
    try {
      const childPipeline = join(fixture.worktree, '.pipeline', 'children', '2');
      await mkdir(childPipeline, { recursive: true });
      await writeFile(
        join(childPipeline, 'kickback-ledger.json'),
        JSON.stringify({
          version: 1,
          gates: { build_review: { ...baseEntry, cumulative: 4, effectiveLimit: 6 } },
        }),
      );
      const human = await inspect(fixture, '2');
      expect(human.code).toBe(1);
      expect(human.output).toContain('prd_audit: budget unavailable (durable entry failed validation)');
      expect(human.output).toContain('Kickback budget (architecture_review_as_built): 2/4 consumed; 2 remaining');
      expect(human.output).toContain('Kickback budget (build_review): 4/6 consumed; 2 remaining');
      const json = await inspect(fixture, '2', 'json');
      expect(json.code).toBe(1);
      expect(JSON.parse(json.output).unavailableGates).toEqual(['prd_audit']);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('takes a malformed child gate availability from the child ledger', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: { prd_audit: { ...baseEntry, laps: 2, effectiveLapCap: 4 } },
    });
    try {
      const childPipeline = join(fixture.worktree, '.pipeline', 'children', '2');
      await mkdir(childPipeline, { recursive: true });
      await writeFile(
        join(childPipeline, 'kickback-ledger.json'),
        JSON.stringify({
          version: 1,
          gates: { build_review: { count: 'not-a-number' } },
        }),
      );
      const result = await inspect(fixture, '2');
      expect(result.code).toBe(1);
      expect(result.output).toContain('build_review: budget unavailable (durable entry failed validation)');
      expect(result.output).toContain('Kickback budget (prd_audit): 2/4 consumed; 2 remaining');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('ignores a malformed stale child copy of a whole-feature gate', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: { prd_audit: { ...baseEntry, laps: 2, effectiveLapCap: 4 } },
    });
    try {
      const childPipeline = join(fixture.worktree, '.pipeline', 'children', '2');
      await mkdir(childPipeline, { recursive: true });
      await writeFile(
        join(childPipeline, 'kickback-ledger.json'),
        JSON.stringify({
          version: 1,
          gates: { prd_audit: { ...baseEntry, laps: -1 }, build_review: { ...baseEntry, cumulative: 1 } },
        }),
      );
      const result = await inspect(fixture, '2');
      expect(result.code).toBe(0);
      expect(result.output).toContain('Kickback budget (prd_audit): 2/4 consumed; 2 remaining');
      expect(result.output).not.toContain('prd_audit: budget unavailable');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('includes remediation allowance metadata in childless inspect output', async () => {
    const fixture = await makeFeature({
      version: 1,
      effectiveGrowthCap: 9,
      growth: { authored: 10, added: 2, byGate: { prd_audit: 2 } },
      gates: {
        build_review: { ...baseEntry, cumulative: 2, effectiveLimit: 7, adjustmentsKnown: true, lastReason: 'pinned' },
        prd_audit: { ...baseEntry, laps: 1, effectiveLapCap: 3, adjustmentsKnown: true, lastReason: 'pinned' },
        architecture_review_as_built: {
          ...baseEntry,
          laps: 1,
          effectiveLapCap: 4,
          adjustmentsKnown: true,
          lastReason: 'pinned',
        },
      },
    });
    try {
      const planGrowth = {
        authored: 10,
        added: 2,
        byGate: { prd_audit: 2 },
        remaining: 7,
        cap: 9,
        capSource: 'raised',
        authoredSource: 'ledger',
      };
      const expectedHuman = [
        'Kickback budget (build_review): 2/7 consumed; 5 remaining\nLatest reason: pinned\nAdjustment history: none\nResume authorization: none\nPlan growth: 2/9 added; 7 remaining (raised cap)\nMechanical faults: 0',
        'Kickback budget (prd_audit): 1/3 consumed; 2 remaining — tier unrecorded, treated as M; allowance 3 (raised from 3)\nLatest reason: pinned\nAdjustment history: none\nResume authorization: none\nPlan growth: 2/9 added; 7 remaining (raised cap)',
        'Kickback budget (architecture_review_as_built): 1/4 consumed; 3 remaining — tier unrecorded, treated as M; allowance 4 (raised from 3)\nLatest reason: pinned\nAdjustment history: none\nResume authorization: none\nPlan growth: 2/9 added; 7 remaining (raised cap)',
      ].join('\n\n');
      const expectedJson = JSON.stringify({
        feature: 'feature',
        gates: [
          {
            gate: 'build_review',
            consumed: 2,
            limit: 7,
            remaining: 5,
            latestReason: 'pinned',
            adjustments: [],
            mechanicalFaults: 0,
            planGrowth,
          },
          {
            gate: 'prd_audit',
            consumed: 1,
            limit: 3,
            remaining: 2,
            latestReason: 'pinned',
            adjustments: [],
            laps: 1,
            lapCap: 3,
            pendingLaps: 0,
            planGrowth,
            tier: null,
            allowanceSource: 'raised',
          },
          {
            gate: 'architecture_review_as_built',
            consumed: 1,
            limit: 4,
            remaining: 3,
            latestReason: 'pinned',
            adjustments: [],
            laps: 1,
            lapCap: 4,
            pendingLaps: 0,
            planGrowth,
            tier: null,
            allowanceSource: 'raised',
          },
        ],
      });
      await expect(inspect(fixture, undefined)).resolves.toEqual({ code: 0, output: expectedHuman });
      await expect(inspect(fixture, undefined, 'json')).resolves.toEqual({ code: 0, output: expectedJson });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('renders the child ledger with one Child header in human output', async () => {
    const fixture = await makeChildFeature(childLedger);
    try {
      const result = await inspect(fixture, '2');
      expect(result.code).toBe(0);
      expect(result.output).toMatch(/^Child: 2\n\nKickback budget \(build_review\)/);
      expect(result.output.match(/^Child: 2$/gm)).toHaveLength(1);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('renders child as a number in JSON and leaves childless inspect output unchanged', async () => {
    const fixture = await makeChildFeature(childLedger);
    try {
      const child = await inspect(fixture, '2', 'json');
      expect(child.code).toBe(0);
      expect(JSON.parse(child.output)).toMatchObject({ feature: 'feature', child: 2, gates: expect.any(Array) });

      const childless = await inspect(fixture, undefined, 'json');
      expect(childless.code).toBe(0);
      expect(JSON.parse(childless.output).gates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ planGrowth: expect.objectContaining({ cap: null, authoredSource: 'unresolved' }) }),
        ]),
      );
      expect(JSON.parse(childless.output)).not.toHaveProperty('child');

      const human = await inspect(fixture, undefined);
      expect(human.output).not.toContain('Child:');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reports a corrupt child ledger as unreadable', async () => {
    const fixture = await makeChildFeature('{corrupt');
    try {
      await expect(inspect(fixture, '2')).resolves.toEqual({
        code: 1,
        output: 'kickback-budget: ledger is unreadable.',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

describe('kickback-budget refusal ladder', () => {
  it('refuses unavailable features without creating state', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kickback-budget-missing-'));
    try {
      const output: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          {
            kind: 'kickback-budget',
            action: 'raise',
            feature: 'missing',
            gate: 'build_review',
            by: 1,
            rationale: 'evidence',
            format: 'human',
          },
          {
            cwd: root,
            resolveMainRoot: async () => root,
            isInteractive: () => true,
            print: (line) => output.push(line),
          },
        ),
      ).toBe(1);
      expect(output).toEqual(["kickback-budget: feature 'missing' is unavailable."]);
      await expect(access(join(root, '.daemon'))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    [
      'non-interactive mutation',
      {
        kind: 'kickback-budget',
        action: 'raise',
        feature: 'feature',
        gate: 'build_review',
        by: 1,
        rationale: 'evidence',
        format: 'human',
      },
      2,
      (): boolean => false,
    ],
    [
      'unknown gate',
      {
        kind: 'kickback-budget',
        action: 'raise',
        feature: 'feature',
        gate: 'unknown',
        by: 1,
        rationale: 'evidence',
        format: 'human',
      },
      2,
      (): boolean => true,
    ],
    [
      'blank rationale',
      {
        kind: 'kickback-budget',
        action: 'reset',
        feature: 'feature',
        gate: 'build_review',
        rationale: '  ',
        format: 'human',
      },
      2,
      (): boolean => true,
    ],
  ] as const)('keeps %s inert', async (_name, command, code, isInteractive) => {
    const fixture = await makeFeature({ version: 1, gates: { build_review: baseEntry } });
    try {
      const ledgerPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const before = await readFile(ledgerPath);
      expect(
        await dispatchKickbackBudgetCommand(command, {
          cwd: fixture.root,
          resolveMainRoot: async () => fixture.root,
          isInteractive,
          print: () => {},
        }),
      ).toBe(code);
      await expect(access(join(fixture.root, '.daemon', 'parked', 'feature'))).rejects.toThrow();
      await expect(access(`${ledgerPath}.lease`)).rejects.toThrow();
      expect(await readFile(ledgerPath)).toEqual(before);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each([
    ['unreadable ledger', '{corrupt', 1],
    ['missing cap evidence', { version: 1, gates: { build_review: baseEntry } }, 1],
    [
      'ineligible halt class',
      {
        version: 1,
        gates: {
          build_review: {
            ...baseEntry,
            capEvidence: { gate: 'build_review', consumed: 1, limit: 5, latestReason: 'cap', haltGeneration: 'halt-1' },
          },
        },
      },
      1,
    ],
  ] as const)('keeps %s inert', async (name, ledger, code) => {
    const fixture = await makeFeature(ledger);
    try {
      if (name === 'ineligible halt class') {
        await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: halt-1');
        await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'mechanical');
      }
      await expectRefusalIsInert(
        fixture,
        {
          kind: 'kickback-budget',
          action: 'raise',
          feature: 'feature',
          gate: 'build_review',
          by: 1,
          rationale: 'evidence',
          format: 'human',
        },
        code,
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('dispatches a pre-boot refusal through the executable without creating daemon state', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kickback-budget-preboot-'));
    try {
      const conductorRoot = resolve(import.meta.dirname, '../..');
      const entry = join(conductorRoot, 'src', 'index.ts');
      const tsxLoader = join(conductorRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
      await expect(
        execFileP(
          process.execPath,
          ['--import', tsxLoader, entry, 'kickback-budget', 'inspect', '--feature', 'missing'],
          { cwd: root },
        ),
      ).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining("feature 'missing' is unavailable") });
      await expect(access(join(root, '.daemon'))).rejects.toThrow();
      await expect(access(join(root, 'conduct-state.json'))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    [
      'raise',
      [
        'raise',
        '--feature',
        'feature',
        '--gate',
        'build_review',
        '--by',
        '1',
        '--rationale',
        'evidence',
        '--child',
        '2',
      ],
    ],
    ['reset', ['reset', '--feature', 'feature', '--gate', 'build_review', '--rationale', 'evidence', '--child', '2']],
  ])('recognizes %s with --child before the interactive-operator refusal', async (_action, args) => {
    const fixture = await makeFeature({ version: 1, gates: { build_review: baseEntry } });
    try {
      const ledgerPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const before = await readFile(ledgerPath);
      const conductorRoot = resolve(import.meta.dirname, '../..');
      const entry = join(conductorRoot, 'src', 'index.ts');
      const tsxLoader = join(conductorRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
      await expect(
        execFileP(process.execPath, ['--import', tsxLoader, entry, 'kickback-budget', ...args], { cwd: fixture.root }),
      ).rejects.toMatchObject({
        code: 2,
        stdout: expect.stringContaining('mutations require an interactive local operator terminal'),
      });
      expect(await readFile(ledgerPath)).toEqual(before);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

describe('kickback-budget inspect resume authorization state', () => {
  const ledger = {
    version: 1,
    gates: {
      build_review: {
        ...baseEntry,
        adjustmentsKnown: true,
        resumeAuthorization: { adjustmentId: 'adjustment-1', haltGeneration: 'bound-halt', consumed: false },
      },
    },
  };

  it('reports a stale authorization bound to a different live halt in human and JSON output', async () => {
    const fixture = await makeFeature(ledger);
    try {
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: live-halt');
      const human: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'human' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => human.push(line) },
        ),
      ).toBe(0);
      expect(human.join('\n')).toContain(
        'Resume authorization: stale (bound to halt generation bound-halt; live halt generation live-halt); the daemon will not consume it',
      );

      const json: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'json' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => json.push(line) },
        ),
      ).toBe(0);
      const parsed = JSON.parse(json[0]) as { gates: Array<{ gate: string; resumeAuthorization?: unknown }> };
      expect(parsed.gates.find((view) => view.gate === 'build_review')?.resumeAuthorization).toEqual({
        state: 'stale',
        adjustmentId: 'adjustment-1',
        boundHaltGeneration: 'bound-halt',
        liveHaltGeneration: 'live-halt',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reports an authorization stale without a live marker and preserves ledger bytes', async () => {
    const fixture = await makeFeature(ledger);
    try {
      const ledgerPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const before = await readFile(ledgerPath);
      const output: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'json' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => output.push(line) },
        ),
      ).toBe(0);
      const parsed = JSON.parse(output[0]) as { gates: Array<{ gate: string; resumeAuthorization?: unknown }> };
      expect(parsed.gates.find((view) => view.gate === 'build_review')?.resumeAuthorization).toEqual({
        state: 'stale',
        adjustmentId: 'adjustment-1',
        boundHaltGeneration: 'bound-halt',
        liveHaltGeneration: '',
      });
      expect(await readFile(ledgerPath)).toEqual(before);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

// Covers: task:14 — reconciliation is a COMMAND-ENTRY obligation. `inspect` is
// the first command an operator reaches for after a crash, so both sealed
// crash-recovery cases must be delivered by it, not only by raise/reset.
describe('kickback-budget inspect reconciles an interrupted adjustment at command entry', () => {
  const capEvidence = { gate: 'build_review', consumed: 1, limit: 5, latestReason: 'cap', haltGeneration: 'halt-1' };
  const pending = {
    id: 'adj-1',
    kind: 'raise' as const,
    beforeConsumed: 1,
    afterConsumed: 1,
    beforeLimit: 5,
    afterLimit: 6,
    operator: 'operator',
    rationale: 'one more lap',
    timestamp: '2026-09-07T00:00:00.000Z',
    haltGeneration: 'halt-1',
  };

  const inspect = async (fixture: { root: string }): Promise<number> =>
    dispatchKickbackBudgetCommand(
      { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'json' },
      { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: () => {} },
    );

  const readLedger = async (worktree: string): Promise<any> =>
    JSON.parse(await readFile(join(worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'));

  it('discards a pending record whose authorization event never landed', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: { build_review: { ...baseEntry, capEvidence, pendingAdjustment: pending } },
    });
    try {
      expect(await inspect(fixture)).toBe(0);
      const entry = (await readLedger(fixture.worktree)).gates.build_review;
      expect(entry.pendingAdjustment).toBeUndefined();
      expect(entry.effectiveLimit).toBeUndefined();
      expect(entry.cumulative).toBe(1);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('completes the apply exactly once when the authorization event exists', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: { build_review: { ...baseEntry, capEvidence, pendingAdjustment: pending } },
    });
    try {
      await writeFile(
        join(fixture.worktree, '.pipeline', 'pipeline-events.jsonl'),
        `${JSON.stringify({ type: 'kickback_budget_adjustment_authorized', adjustmentId: 'adj-1' })}\n`,
      );
      expect(await inspect(fixture)).toBe(0);
      const first = (await readLedger(fixture.worktree)).gates.build_review;
      expect(first.pendingAdjustment).toBeUndefined();
      expect(first.effectiveLimit).toBe(6);
      expect(first.adjustments).toHaveLength(1);
      expect(first.cumulative).toBe(1);

      expect(await inspect(fixture)).toBe(0);
      const second = (await readLedger(fixture.worktree)).gates.build_review;
      expect(second.adjustments).toHaveLength(1);
      expect(second.effectiveLimit).toBe(6);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('keeps the pending record and exits non-zero when the event ledger is unreadable', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: { build_review: { ...baseEntry, capEvidence, pendingAdjustment: pending } },
    });
    try {
      await writeFile(join(fixture.worktree, '.pipeline', 'pipeline-events.jsonl'), '{not json\n');
      expect(await inspect(fixture)).toBe(1);
      expect((await readLedger(fixture.worktree)).gates.build_review.pendingAdjustment.id).toBe('adj-1');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('refuses and retains the pending adjustment while the authorization event writer is held', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: { build_review: { ...baseEntry, capEvidence, pendingAdjustment: pending } },
    });
    const eventPath = join(fixture.worktree, '.pipeline', 'pipeline-events.jsonl');
    const acquired = await createConductStateLease(eventPath, {
      label: 'kickback-budget-authorization-events',
    }).acquire();
    if (!acquired.ok) throw new Error(acquired.message);
    try {
      expect(await inspect(fixture)).toBe(1);
      const entry = (await readLedger(fixture.worktree)).gates.build_review;
      expect(entry.pendingAdjustment.id).toBe('adj-1');
      expect(entry.effectiveLimit).toBeUndefined();
      expect(entry.cumulative).toBe(1);
    } finally {
      await acquired.handle.release();
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

// Covers: task:31.2, task:rem-prd-audit-R20
// A restack authorization event is durable intent, but recovery must restore
// the cascade before granting the child a resume.
describe('kickback-budget restack recovery', () => {
  async function crashAfterAuthorizationEvent() {
    const fixture = await makeFeature({ version: 1, gates: {} });
    const child = parseChildId(2);
    if (child === undefined) throw new Error('invalid child fixture');
    const childPipeline = join(fixture.worktree, '.pipeline', 'children', '2');
    const pending = {
      id: 'restack-adjustment-1',
      kind: 'raise' as const,
      beforeConsumed: 1,
      afterConsumed: 1,
      beforeLimit: 1,
      afterLimit: 3,
      operator: 'operator',
      rationale: 'repair the stopped cascade',
      timestamp: '2026-10-11T00:00:00.000Z',
      haltGeneration: 'restack-halt',
    };
    await execFileP('git', ['init', '-q'], { cwd: fixture.root });
    const cascade = await cascadeUpdateLines(fixture.root, 'feature', [child], { git: makeGitRunner(fixture.root) });
    if (cascade.kind !== 'lines') throw new Error(cascade.detail);
    await makeGitRunner(fixture.root)(['update-ref', '--stdin'], {
      input: ['start', ...cascade.lines, 'prepare', 'commit', ''].join('\n'),
    });
    const initialCascade = await readCascadeCounts(fixture.root, 'feature');
    if (initialCascade.kind !== 'counts') throw new Error('unreadable cascade fixture');
    await expect(
      updateCascadeLimit(fixture.root, 'feature', child, initialCascade.blob, (state) => ({
        version: 1,
        counts: state.counts,
        limits: { ...(state.limits ?? {}), 2: 1 },
      })),
    ).resolves.toMatchObject({ kind: 'updated' });
    await mkdir(childPipeline, { recursive: true });
    await writeFile(
      join(childPipeline, 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: {
          restack: {
            ...baseEntry,
            capEvidence: {
              gate: 'restack',
              consumed: 1,
              limit: 1,
              latestReason: 'restack cascade cap for originating child 2',
              haltGeneration: 'restack-halt',
              allowance: 'restacks',
            },
            pendingAdjustment: pending,
          },
        },
      }),
    );
    await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: restack-halt');
    await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'kickback-cap');
    await writeFile(
      join(fixture.worktree, '.pipeline', 'pipeline-events.jsonl'),
      `${JSON.stringify({ type: 'kickback_budget_adjustment_authorized', adjustmentId: pending.id })}\n`,
    );
    return { fixture, child, childPipeline, pending };
  }

  const inspect = (fixture: { root: string }) =>
    dispatchKickbackBudgetCommand(
      { kind: 'kickback-budget', action: 'inspect', feature: 'feature', child: '2', format: 'json' },
      { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: () => {} },
    );

  it('refuses a stale authorized cascade before installing its resume authorization', async () => {
    const { fixture, child, childPipeline, pending } = await crashAfterAuthorizationEvent();
    try {
      const currentCascade = await readCascadeCounts(fixture.root, 'feature');
      if (currentCascade.kind !== 'counts') throw new Error('unreadable cascade fixture');
      await expect(
        updateCascadeLimit(fixture.root, 'feature', child, currentCascade.blob, (state) => ({
          version: 1,
          counts: state.counts,
          limits: { ...(state.limits ?? {}), 2: 2 },
        })),
      ).resolves.toMatchObject({ kind: 'updated' });

      expect(await inspect(fixture)).toBe(1);

      await expect(readCascadeCounts(fixture.root, 'feature')).resolves.toMatchObject({
        kind: 'counts',
        counts: { counts: { 2: 1 }, limits: { 2: 2 } },
      });
      const entry = JSON.parse(await readFile(join(childPipeline, 'kickback-ledger.json'), 'utf8')).gates.restack;
      expect(entry.pendingAdjustment).toMatchObject({ id: pending.id });
      expect(entry.resumeAuthorization).toBeUndefined();
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('applies an unchanged authorized cascade exactly once before authorizing resume', async () => {
    const { fixture, childPipeline, pending } = await crashAfterAuthorizationEvent();
    try {
      expect(await inspect(fixture)).toBe(0);
      await expect(readCascadeCounts(fixture.root, 'feature')).resolves.toMatchObject({
        kind: 'counts',
        counts: { counts: { 2: 1 }, limits: { 2: 3 } },
      });
      let entry = JSON.parse(await readFile(join(childPipeline, 'kickback-ledger.json'), 'utf8')).gates.restack;
      expect(entry.pendingAdjustment).toBeUndefined();
      expect(entry.adjustments).toMatchObject([{ id: pending.id }]);
      expect(entry.resumeAuthorization).toMatchObject({
        adjustmentId: pending.id,
        haltGeneration: 'restack-halt',
        consumed: false,
      });

      expect(await inspect(fixture)).toBe(0);
      entry = JSON.parse(await readFile(join(childPipeline, 'kickback-ledger.json'), 'utf8')).gates.restack;
      expect(entry.adjustments).toHaveLength(1);
      await expect(readCascadeCounts(fixture.root, 'feature')).resolves.toMatchObject({
        kind: 'counts',
        counts: { counts: { 2: 1 }, limits: { 2: 3 } },
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

// Covers: task:15 — the recovery-eligible halt class is per gate. The two
// remediation-append cap terminals write `kickback-cap` (adr-2026-08-25 D4,
// preserved by the 2026-09-05 amendment scoping D1 to build_review), so a
// command that accepted only `needs-human` made their recovery unreachable.
describe("kickback-budget accepts each gate's own cap halt class", () => {
  const remediationLedger = (gate: string) => ({
    version: 1,
    gates: {
      [gate]: {
        ...baseEntry,
        laps: 1,
        capEvidence: { gate, consumed: 1, limit: 1, latestReason: 'lap cap reached (1/1)', haltGeneration: 'halt-1' },
      },
    },
  });

  const raise = async (fixture: { root: string }, gate: string): Promise<number> =>
    dispatchKickbackBudgetCommand(
      {
        kind: 'kickback-budget',
        action: 'raise',
        feature: 'feature',
        gate,
        by: 1,
        rationale: 'one more lap',
        format: 'human',
      },
      {
        cwd: fixture.root,
        resolveMainRoot: async () => fixture.root,
        isInteractive: () => true,
        resolveOperator: () => 'operator',
        print: () => {},
        appendEvent: () => {},
      },
    );

  it.each(['prd_audit', 'architecture_review_as_built'])(
    'authorizes a raise on %s behind a kickback-cap halt',
    async (gate) => {
      const fixture = await makeFeature(remediationLedger(gate));
      try {
        await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: halt-1');
        await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'kickback-cap');
        expect(await raise(fixture, gate)).toBe(0);
        const entry = JSON.parse(await readFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'))
          .gates[gate];
        expect(entry.effectiveLapCap).toBe(2);
        expect(entry.laps).toBe(1);
        expect(entry.resumeAuthorization.consumed).toBe(false);
      } finally {
        await rm(fixture.root, { recursive: true, force: true });
      }
    },
  );

  it('still refuses a remediation gate whose live halt is needs-human', async () => {
    const fixture = await makeFeature(remediationLedger('prd_audit'));
    try {
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: halt-1');
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'needs-human');
      await expectRefusalIsInert(
        fixture,
        {
          kind: 'kickback-budget',
          action: 'raise',
          feature: 'feature',
          gate: 'prd_audit',
          by: 1,
          rationale: 'evidence',
          format: 'human',
        },
        1,
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('still refuses build_review behind a kickback-cap halt', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: {
        build_review: {
          ...baseEntry,
          capEvidence: { gate: 'build_review', consumed: 6, limit: 5, latestReason: 'cap', haltGeneration: 'halt-1' },
        },
      },
    });
    try {
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: halt-1');
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'kickback-cap');
      await expectRefusalIsInert(
        fixture,
        {
          kind: 'kickback-budget',
          action: 'raise',
          feature: 'feature',
          gate: 'build_review',
          by: 1,
          rationale: 'evidence',
          format: 'human',
        },
        1,
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

describe('kickback-budget raise follows the exhausted allowance', () => {
  const growthLedger = (allowance: 'growth' | null = 'growth', effectiveGrowthCap: unknown = undefined) => ({
    version: 1,
    ...(effectiveGrowthCap === undefined ? {} : { effectiveGrowthCap }),
    growth: { authored: 10, added: 6, byGate: { architecture_review_as_built: 6 } },
    gates: {
      architecture_review_as_built: {
        ...baseEntry,
        laps: 1,
        capEvidence: {
          gate: 'architecture_review_as_built',
          consumed: 6,
          limit: 10,
          latestReason: 'plan growth cap reached (6/10)',
          haltGeneration: 'growth-halt',
          ...(allowance === null ? {} : { allowance }),
        },
      },
      prd_audit: { ...baseEntry, laps: 3 },
    },
  });

  async function haltForGrowth(fixture: { worktree: string }): Promise<void> {
    await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: growth-halt');
    await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'kickback-cap');
  }

  it('raises only the effective plan-growth cap and authorizes its matching halt generation', async () => {
    const fixture = await makeFeature(growthLedger());
    const events: unknown[] = [];
    try {
      await haltForGrowth(fixture);
      const before = JSON.parse(await readFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'));
      expect(
        await dispatchKickbackBudgetCommand(
          {
            kind: 'kickback-budget',
            action: 'raise',
            feature: 'feature',
            gate: 'architecture_review_as_built',
            by: 2,
            rationale: 'one more lap',
            format: 'human',
          },
          {
            cwd: fixture.root,
            resolveMainRoot: async () => fixture.root,
            isInteractive: () => true,
            resolveOperator: () => 'operator',
            print: () => {},
            appendEvent: (worktree, event) => {
              events.push(event);
              appendCloseoutEvent(worktree, event);
            },
          },
        ),
      ).toBe(0);
      const after = JSON.parse(await readFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'));
      expect(after.effectiveGrowthCap).toBe(12);
      expect(after.growth).toEqual(before.growth);
      expect(after.gates.architecture_review_as_built.laps).toBe(before.gates.architecture_review_as_built.laps);
      expect(after.gates.prd_audit.laps).toBe(before.gates.prd_audit.laps);
      expect(after.gates.architecture_review_as_built.adjustments).toMatchObject([
        {
          allowance: 'growth',
          beforeLimit: 10,
          afterLimit: 12,
        },
      ]);
      expect(events).toMatchObject([
        { type: 'kickback_budget_adjustment_authorized', allowance: 'growth', beforeLimit: 10, afterLimit: 12 },
      ]);
      expect(
        (await readFile(join(fixture.worktree, '.pipeline', 'pipeline-events.jsonl'), 'utf8')).trim().split('\n'),
      ).toHaveLength(1);
      expect(after.gates.architecture_review_as_built.resumeAuthorization).toMatchObject({
        haltGeneration: 'growth-halt',
        consumed: false,
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('keeps the existing lap adjustment path unchanged', async () => {
    const fixture = await makeFeature({
      version: 1,
      effectiveGrowthCap: 12,
      growth: { authored: 10, added: 6, byGate: { prd_audit: 6 } },
      gates: {
        prd_audit: {
          ...baseEntry,
          laps: 1,
          capEvidence: {
            gate: 'prd_audit',
            consumed: 1,
            limit: 1,
            latestReason: 'lap cap reached',
            haltGeneration: 'lap-halt',
            allowance: 'laps',
          },
        },
      },
    });
    try {
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: lap-halt');
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'kickback-cap');
      const before = JSON.parse(await readFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'));
      expect(
        await dispatchKickbackBudgetCommand(
          {
            kind: 'kickback-budget',
            action: 'raise',
            feature: 'feature',
            gate: 'prd_audit',
            by: 1,
            rationale: 'one more lap',
            format: 'human',
          },
          {
            cwd: fixture.root,
            resolveMainRoot: async () => fixture.root,
            isInteractive: () => true,
            resolveOperator: () => 'operator',
            print: () => {},
            appendEvent: () => {},
          },
        ),
      ).toBe(0);
      const after = JSON.parse(await readFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'));
      expect(after.gates.prd_audit.effectiveLapCap).toBe(2);
      expect(after.growth).toEqual(before.growth);
      expect(after.effectiveGrowthCap).toBe(before.effectiveGrowthCap);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('treats legacy cap evidence as laps and leaves plan growth exhausted', async () => {
    const fixture = await makeFeature(growthLedger(null));
    const output: string[] = [];
    try {
      await haltForGrowth(fixture);
      const result = await dispatchKickbackBudgetCommand(
        {
          kind: 'kickback-budget',
          action: 'raise',
          feature: 'feature',
          gate: 'architecture_review_as_built',
          by: 1,
          rationale: 'one more lap',
          format: 'human',
        },
        {
          cwd: fixture.root,
          resolveMainRoot: async () => fixture.root,
          isInteractive: () => true,
          resolveOperator: () => 'operator',
          print: (line) => output.push(line),
          appendEvent: () => {},
        },
      );
      expect(result, output.join('\n')).toBe(0);
      const after = JSON.parse(await readFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'));
      expect(after.gates.architecture_review_as_built.effectiveLapCap).toBe(11);
      expect(after.effectiveGrowthCap).toBeUndefined();
      expect(after.growth.added).toBe(6);
      expect(output.join('\n')).toContain('1/11 consumed');
      expect(output.join('\n')).toContain('Plan growth: 6/2 added; 0 remaining (config-derived cap)');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('refuses a growth raise when the effective growth cap is unreadable without changing ledger bytes', async () => {
    const fixture = await makeFeature(growthLedger('growth', 1.5));
    try {
      await haltForGrowth(fixture);
      await expectRefusalIsInert(
        fixture,
        {
          kind: 'kickback-budget',
          action: 'raise',
          feature: 'feature',
          gate: 'architecture_review_as_built',
          by: 2,
          rationale: 'one more lap',
          format: 'human',
        },
        1,
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

// Covers: Task 7 — plan-growth exhaustion is recoverable only by extending
// the plan-growth allowance; resetting the gate's lap counter cannot recover it.
describe('kickback-budget reset refuses plan-growth evidence', () => {
  const growthLedger = () => ({
    version: 1,
    growth: { authored: 10, added: 6, byGate: { architecture_review_as_built: 6 } },
    gates: {
      architecture_review_as_built: {
        ...baseEntry,
        laps: 1,
        capEvidence: {
          gate: 'architecture_review_as_built',
          consumed: 6,
          limit: 10,
          latestReason: 'plan growth cap reached (6/10)',
          haltGeneration: 'growth-halt',
          allowance: 'growth',
        },
      },
    },
  });

  const haltForGrowth = async (
    fixture: { worktree: string },
    body = 'halted\nKickback halt generation: growth-halt',
  ): Promise<void> => {
    await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), body);
    await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'kickback-cap');
  };

  const reset = (fixture: { root: string }, output: string[]): Promise<number> =>
    dispatchKickbackBudgetCommand(
      {
        kind: 'kickback-budget',
        action: 'reset',
        feature: 'feature',
        gate: 'architecture_review_as_built',
        rationale: 'fresh review',
        format: 'human',
      },
      {
        cwd: fixture.root,
        resolveMainRoot: async () => fixture.root,
        isInteractive: () => true,
        resolveOperator: () => 'operator',
        print: (line) => output.push(line),
        appendEvent: () => {},
      },
    );

  it('refuses reset without changing the ledger or either absent or pre-existing park state', async () => {
    const fixture = await makeFeature(growthLedger());
    const park = join(fixture.root, '.daemon', 'parked', 'feature');
    try {
      await haltForGrowth(fixture);
      const ledgerPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const before = await readFile(ledgerPath);
      const output: string[] = [];

      expect(await reset(fixture, output)).toBe(1);
      expect(output.join('\n')).toContain('raise');
      expect(await readFile(ledgerPath)).toEqual(before);
      await expect(access(park)).rejects.toThrow();

      await mkdir(join(fixture.root, '.daemon', 'parked'), { recursive: true });
      await writeFile(park, 'operator parked\n');
      output.length = 0;
      expect(await reset(fixture, output)).toBe(1);
      expect(output.join('\n')).toContain('raise');
      expect(await readFile(ledgerPath)).toEqual(before);
      await expect(access(park)).resolves.toBeUndefined();
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('raises from ledger evidence after the HALT recovery-command line was deleted', async () => {
    const fixture = await makeFeature(growthLedger());
    try {
      await haltForGrowth(fixture, 'halted\nKickback halt generation: growth-halt');
      expect(
        await dispatchKickbackBudgetCommand(
          {
            kind: 'kickback-budget',
            action: 'raise',
            feature: 'feature',
            gate: 'architecture_review_as_built',
            by: 2,
            rationale: 'one more lap',
            format: 'human',
          },
          {
            cwd: fixture.root,
            resolveMainRoot: async () => fixture.root,
            isInteractive: () => true,
            resolveOperator: () => 'operator',
            print: () => {},
            appendEvent: () => {},
          },
        ),
      ).toBe(0);
      const ledger = JSON.parse(await readFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'));
      expect(ledger.effectiveGrowthCap).toBe(12);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

// Covers: Task 9 — inspect is an operator-facing accounting view, including
// the shared plan-growth budget that a remediation gate can exhaust.
describe('kickback-budget inspect shows plan growth', () => {
  const raisedGrowthLedger = {
    version: 1,
    effectiveGrowthCap: 12,
    growth: { authored: 10, added: 6, byGate: { architecture_review_as_built: 6 } },
    gates: {
      architecture_review_as_built: {
        ...baseEntry,
        laps: 1,
        adjustmentsKnown: true,
        adjustments: [
          {
            id: 'growth-raise',
            kind: 'raise',
            beforeConsumed: 6,
            afterConsumed: 6,
            beforeLimit: 10,
            afterLimit: 12,
            operator: 'operator',
            rationale: 'one more lap',
            timestamp: '2026-09-24T00:00:00.000Z',
            haltGeneration: 'growth-halt',
            allowance: 'growth',
          },
        ],
      },
      prd_audit: { ...baseEntry, laps: 1, adjustmentsKnown: true },
    },
  };

  it('renders raised plan growth beside every gate and labels its adjustment allowance', async () => {
    const fixture = await makeFeature(raisedGrowthLedger);
    try {
      const output: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'human' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => output.push(line) },
        ),
      ).toBe(0);
      expect(output[0]).toContain('Plan growth: 6/12 added; 6 remaining (raised cap)');
      expect(output[0]).toContain('Adjustment history: raise growth-raise (growth)');
      expect(output[0]).toContain('Kickback budget (prd_audit):');
      const json: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'json' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => json.push(line) },
        ),
      ).toBe(0);
      expect(JSON.parse(json[0]).gates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ planGrowth: expect.objectContaining({ added: 6, cap: 12, capSource: 'raised' }) }),
        ]),
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('keeps a no-TTY inspect read-only while reporting a growth-halted feature', async () => {
    const fixture = await makeFeature(raisedGrowthLedger);
    try {
      const ledgerPath = join(fixture.worktree, '.pipeline', 'kickback-ledger.json');
      const before = await readFile(ledgerPath);
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'json' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, isInteractive: () => false, print: () => {} },
        ),
      ).toBe(0);
      expect(await readFile(ledgerPath)).toEqual(before);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

// Covers: task:3
// Inspect reports remediation consumption from recorded laps rather than generic
// re-open counters retained in the durable ledger.
describe('kickback-budget inspect reports remediation lap consumption', () => {
  async function inspect(
    fixture: { root: string },
    format: 'human' | 'json',
  ): Promise<{ code: number; output: string }> {
    const lines: string[] = [];
    const code = await dispatchKickbackBudgetCommand(
      { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format },
      { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => lines.push(line) },
    );
    return { code, output: lines.join('\n') };
  }

  it.each([
    {
      name: 'reports a consumed remediation lap despite zero generic re-opens',
      entry: { ...baseEntry, count: 0, cumulative: 0, laps: 1 },
      human: '1/3 consumed; 2 remaining',
      consumed: 1,
      remaining: 2,
    },
    {
      name: 'reports no consumed remediation laps despite generic re-opens',
      entry: { ...baseEntry, count: 2, cumulative: 5, laps: 0 },
      human: '0/3 consumed; 3 remaining',
      consumed: 0,
      remaining: 3,
    },
  ])('$name', async ({ entry, human, consumed, remaining }) => {
    // No config is written: inspect must fall back to the remediation gate's default lap cap.
    const fixture = await makeFeature({ version: 1, gates: { architecture_review_as_built: entry } });
    try {
      const humanResult = await inspect(fixture, 'human');
      expect(humanResult.code).toBe(0);
      expect(humanResult.output).toContain(`Kickback budget (architecture_review_as_built): ${human}`);

      const jsonResult = await inspect(fixture, 'json');
      expect(jsonResult.code).toBe(0);
      expect(JSON.parse(jsonResult.output).gates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            gate: 'architecture_review_as_built',
            consumed,
            limit: 3,
            remaining,
          }),
        ]),
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

// Covers: task:8
// Feature-scoped inspect projects the shared, non-persisting growth budget,
// including the unresolved fail-closed view.
describe('kickback-budget inspect remediation tier allowance', () => {
  it('renders a tier-M configured prd-audit allowance in human and JSON output', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: { prd_audit: { ...baseEntry, laps: 1, adjustmentsKnown: true } },
    });
    try {
      await writeFile(
        join(fixture.worktree, '.pipeline', 'conduct-state.json'),
        JSON.stringify({ complexity_tier: 'M' }),
      );
      // The engine reads the main checkout's config; a drifted feature branch's value is never reported (#3502).
      await mkdir(join(fixture.root, '.ai-conductor'), { recursive: true });
      await writeFile(
        join(fixture.root, '.ai-conductor', 'config.yml'),
        'prd_audit:\n  max_remediation_laps:\n    M: 5\n',
      );
      await mkdir(join(fixture.worktree, '.ai-conductor'), { recursive: true });
      await writeFile(join(fixture.worktree, '.ai-conductor', 'config.yml'), 'prd_audit:\n  max_remediation_laps: 2\n');

      const human: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'human' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => human.push(line) },
        ),
      ).toBe(0);
      expect(human.join('\n')).toContain(
        'Kickback budget (prd_audit): 1/5 consumed; 4 remaining — tier M allowance 5 (configured)',
      );

      const json: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'json' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => json.push(line) },
        ),
      ).toBe(0);
      expect(JSON.parse(json.join('\n')).gates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ gate: 'prd_audit', tier: 'M', limit: 5, allowanceSource: 'configured' }),
        ]),
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('renders a tier-M raised as-built allowance in human and JSON output', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: { architecture_review_as_built: { ...baseEntry, laps: 1, effectiveLapCap: 5, adjustmentsKnown: true } },
    });
    try {
      await writeFile(
        join(fixture.worktree, '.pipeline', 'conduct-state.json'),
        JSON.stringify({ complexity_tier: 'M' }),
      );
      // A raise stays `raised`, measured from the main checkout's allowance, whatever the worktree carries.
      await mkdir(join(fixture.root, '.ai-conductor'), { recursive: true });
      await writeFile(
        join(fixture.root, '.ai-conductor', 'config.yml'),
        'architecture_review_as_built:\n  max_remediation_laps:\n    M: 4\n',
      );
      await mkdir(join(fixture.worktree, '.ai-conductor'), { recursive: true });
      await writeFile(
        join(fixture.worktree, '.ai-conductor', 'config.yml'),
        'architecture_review_as_built:\n  max_remediation_laps: 3\n',
      );

      const human: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'human' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => human.push(line) },
        ),
      ).toBe(0);
      expect(human.join('\n')).toContain(
        'Kickback budget (architecture_review_as_built): 1/5 consumed; 4 remaining — tier M allowance 5 (raised from 4)',
      );

      const json: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'json' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => json.push(line) },
        ),
      ).toBe(0);
      expect(JSON.parse(json.join('\n')).gates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            gate: 'architecture_review_as_built',
            tier: 'M',
            limit: 5,
            allowanceSource: 'raised',
          }),
        ]),
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each([
    ['missing', undefined],
    ['unparseable', '{not json'],
  ])('treats a %s conduct state as an unrecorded tier', async (_name, stateContents) => {
    const fixture = await makeFeature({
      version: 1,
      gates: { prd_audit: { ...baseEntry, laps: 1, adjustmentsKnown: true } },
    });
    try {
      if (stateContents !== undefined)
        await writeFile(join(fixture.worktree, '.pipeline', 'conduct-state.json'), stateContents);
      const output: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'human' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => output.push(line) },
        ),
      ).toBe(0);
      expect(output.join('\n')).toContain('tier unrecorded, treated as M; allowance 3 (default)');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

describe('kickback-budget inspect daemon plan-growth budget', () => {
  async function daemonFeature(input: {
    slug?: string;
    planStem?: string;
    headings: number;
    remHeadings?: number;
    ledger?: Record<string, unknown>;
    config?: string;
  }): Promise<{ root: string; worktree: string; ledgerPath: string }> {
    const slug = input.slug ?? 'feature';
    const fixture = await makeFeature(input.ledger ?? { version: 1, gates: {} });
    await mkdir(join(fixture.worktree, '.docs', 'plans'), { recursive: true });
    await writeFile(
      join(fixture.worktree, '.pipeline', 'conduct-state.json'),
      JSON.stringify({ build: 'in_progress', feature_desc: slug }),
    );
    const headings = Array.from({ length: input.headings }, (_, index) => `### Task ${index + 1}: task`).join('\n');
    const remHeadings = Array.from(
      { length: input.remHeadings ?? 0 },
      (_, index) => `### Task rem-${index + 1}: remediation`,
    ).join('\n');
    await writeFile(
      join(fixture.worktree, '.docs', 'plans', `${input.planStem ?? slug}.md`),
      `${headings}\n${remHeadings}`,
    );
    await writeFile(join(fixture.worktree, '.docs', 'plans', 'other.md'), '### Task other: other');
    if (input.config) {
      await mkdir(join(fixture.root, '.ai-conductor'), { recursive: true });
      await writeFile(join(fixture.root, '.ai-conductor', 'config.yml'), input.config);
    }
    return { ...fixture, ledgerPath: join(fixture.worktree, '.pipeline', 'kickback-ledger.json') };
  }

  async function inspect(fixture: { root: string }, format: 'human' | 'json'): Promise<string> {
    const output: string[] = [];
    expect(
      await dispatchKickbackBudgetCommand(
        { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format },
        { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => output.push(line) },
      ),
    ).toBe(0);
    return output.join('\n');
  }

  it('renders the config-derived budget for a slug-matched daemon plan', async () => {
    const fixture = await daemonFeature({ headings: 17 });
    try {
      expect(await inspect(fixture, 'human')).toContain('Plan growth: 0/4 added; 4 remaining (config-derived cap)');
      const json = JSON.parse(await inspect(fixture, 'json'));
      expect(json.gates[0].planGrowth).toMatchObject({ authored: 17, cap: 4, authoredSource: 'plan' });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('renders an unresolved plan without inventing a config-derived cap', async () => {
    const fixture = await daemonFeature({ planStem: 'not-feature', headings: 3 });
    try {
      const human = await inspect(fixture, 'human');
      expect(human).toContain('Plan growth: plan unresolved; 0 added');
      expect(human).not.toContain('(config-derived cap)');
      expect(JSON.parse(await inspect(fixture, 'json')).gates[0].planGrowth).toMatchObject({
        cap: null,
        authoredSource: 'unresolved',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('uses config and raised shared caps for recorded remediation growth', async () => {
    const baseLedger = {
      version: 1,
      growth: { authored: 0, added: 9, byGate: { prd_audit: 5, architecture_review_as_built: 4 } },
      gates: {},
    };
    const config = 'prd_audit:\n  max_appended_tasks: 30\n  max_appended_ratio: 0.5\n';
    const fixture = await daemonFeature({ headings: 24, remHeadings: 9, ledger: baseLedger, config });
    try {
      expect(JSON.parse(await inspect(fixture, 'json')).gates[0].planGrowth).toMatchObject({
        authored: 24,
        added: 9,
        cap: 12,
        remaining: 3,
        capSource: 'config-derived',
      });
      await writeFile(fixture.ledgerPath, JSON.stringify({ ...baseLedger, effectiveGrowthCap: 20 }));
      expect(await inspect(fixture, 'human')).toContain('(raised cap)');
      expect(JSON.parse(await inspect(fixture, 'json')).gates[0].planGrowth).toMatchObject({
        cap: 20,
        remaining: 11,
        capSource: 'raised',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reconciles the inspect view without persisting the ledger', async () => {
    const fixture = await daemonFeature({
      headings: 12,
      ledger: { version: 1, growth: { authored: 0, added: 2, byGate: { prd_audit: 2 } }, gates: {} },
    });
    try {
      const before = await readFile(fixture.ledgerPath);
      expect(JSON.parse(await inspect(fixture, 'json')).gates[0].planGrowth).toMatchObject({ authored: 10, added: 2 });
      expect(await readFile(fixture.ledgerPath)).toEqual(before);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

// Covers: task:11 — D3 authority contract: machine-scoped identity through the
// approved user-config → GitHub chain, a bounded rationale, and one shared
// named-worktree resolution rather than a per-command copy.
describe('kickback-budget operator authority', () => {
  const capEvidence = { gate: 'build_review', consumed: 6, limit: 5, latestReason: 'cap', haltGeneration: 'halt-1' };
  const halted = async (): Promise<{ root: string; worktree: string }> => {
    const fixture = await makeFeature({
      version: 1,
      gates: { build_review: { ...baseEntry, cumulative: 6, capEvidence } },
    });
    await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: halt-1');
    await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'needs-human');
    return fixture;
  };

  it('never accepts GITHUB_ACTOR as the operator identity', async () => {
    const fixture = await halted();
    const previous = process.env.GITHUB_ACTOR;
    process.env.GITHUB_ACTOR = 'some-ci-robot';
    try {
      const output: string[] = [];
      const ghCalls: string[][] = [];
      const gh: GhRunner = async (args) => {
        ghCalls.push(args);
        return { stdout: '' };
      };
      expect(
        await dispatchKickbackBudgetCommand(
          {
            kind: 'kickback-budget',
            action: 'raise',
            feature: 'feature',
            gate: 'build_review',
            by: 1,
            rationale: 'evidence',
            format: 'human',
          },
          {
            cwd: fixture.root,
            resolveMainRoot: async () => fixture.root,
            isInteractive: () => true,
            print: (line) => output.push(line),
            appendEvent: () => {},
            resolveOperator: () =>
              resolveMachineOperatorIdentity(fixture.root, {
                readUser: async () => ({ config: {} }),
                gh,
              }),
          },
        ),
      ).toBe(1);
      expect(ghCalls).toEqual([['api', 'user', '--jq', '.login']]);
      expect(output.join('\n')).toContain('no approved operator identity is available');
      const entry = JSON.parse(await readFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'))
        .gates.build_review;
      expect(entry.effectiveLimit).toBeUndefined();
      expect(entry.adjustments).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.GITHUB_ACTOR;
      else process.env.GITHUB_ACTOR = previous;
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('uses only the approved user-config to GitHub identity chain', async () => {
    const previous = process.env.GITHUB_ACTOR;
    process.env.GITHUB_ACTOR = 'some-ci-robot';
    try {
      const unauthenticatedCalls: string[][] = [];
      const unauthenticatedGh: GhRunner = async (args) => {
        unauthenticatedCalls.push(args);
        return { stdout: '' };
      };
      expect(
        await resolveMachineOperatorIdentity('/fixture', {
          readUser: async () => ({ config: {} }),
          gh: unauthenticatedGh,
        }),
      ).toBeUndefined();
      expect(unauthenticatedCalls).toEqual([['api', 'user', '--jq', '.login']]);

      let configuredGhConsulted = false;
      const configuredGh: GhRunner = async () => {
        configuredGhConsulted = true;
        return { stdout: 'some-ci-robot' };
      };
      expect(
        await resolveMachineOperatorIdentity('/fixture', {
          readUser: async () => ({ config: { spec_owner: 'approved-operator' } }),
          gh: configuredGh,
        }),
      ).toBe('approved-operator');
      expect(configuredGhConsulted).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.GITHUB_ACTOR;
      else process.env.GITHUB_ACTOR = previous;
    }
  });

  it('refuses a rationale beyond the durable bound before touching the park or ledger', async () => {
    const { MAX_OPERATOR_RATIONALE_BYTES } = await import('../../src/engine/cli-operator-authority.js');
    const fixture = await halted();
    try {
      await expectRefusalIsInert(
        fixture,
        {
          kind: 'kickback-budget',
          action: 'raise',
          feature: 'feature',
          gate: 'build_review',
          by: 1,
          rationale: 'x'.repeat(MAX_OPERATOR_RATIONALE_BYTES + 1),
          format: 'human',
        },
        2,
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('accepts a rationale exactly at the bound', async () => {
    const { MAX_OPERATOR_RATIONALE_BYTES } = await import('../../src/engine/cli-operator-authority.js');
    const fixture = await halted();
    try {
      expect(
        await dispatchKickbackBudgetCommand(
          {
            kind: 'kickback-budget',
            action: 'raise',
            feature: 'feature',
            gate: 'build_review',
            by: 1,
            rationale: 'y'.repeat(MAX_OPERATOR_RATIONALE_BYTES),
            format: 'human',
          },
          {
            cwd: fixture.root,
            resolveMainRoot: async () => fixture.root,
            isInteractive: () => true,
            resolveOperator: () => 'operator',
            print: () => {},
            appendEvent: () => {},
          },
        ),
      ).toBe(0);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('resolves the feature worktree through the shared resolver, which rejects a non-directory', async () => {
    const { resolveCliFeatureWorktree } = await import('../../src/engine/cli-operator-authority.js');
    const root = await mkdtemp(join(tmpdir(), 'kickback-budget-shared-resolve-'));
    try {
      await mkdir(join(root, '.worktrees'), { recursive: true });
      await writeFile(join(root, '.worktrees', 'not-a-dir'), 'file');
      expect(
        await resolveCliFeatureWorktree('not-a-dir', { cwd: root, resolveMainRoot: async () => root }),
      ).toBeUndefined();
      expect(
        await resolveCliFeatureWorktree('absent', { cwd: root, resolveMainRoot: async () => root }),
      ).toBeUndefined();
      await mkdir(join(root, '.worktrees', 'real'), { recursive: true });
      expect(await resolveCliFeatureWorktree('real', { cwd: root, resolveMainRoot: async () => root })).toContain(
        'real',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// Covers: task:7 — adr-2026-08-31 decision 3: one malformed gate never
// invalidates a healthy sibling gate's operations.
describe('kickback-budget scopes an invalid gate entry to its own gate', () => {
  const healthy = {
    ...baseEntry,
    cumulative: 6,
    capEvidence: { gate: 'build_review', consumed: 6, limit: 5, latestReason: 'cap', haltGeneration: 'halt-1' },
  };
  const mixed = { version: 1, gates: { build_review: healthy, prd_audit: { count: 'not-a-number' } } };

  it('inspect renders the healthy gate and reports only the malformed one unavailable', async () => {
    const fixture = await makeFeature(mixed);
    try {
      const output: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'json' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => output.push(line) },
        ),
      ).toBe(1);
      const parsed = JSON.parse(output[0]) as { gates: Array<{ gate: string }>; unavailableGates: string[] };
      expect(parsed.unavailableGates).toEqual(['prd_audit']);
      expect(parsed.gates.map((view) => view.gate)).toContain('build_review');
      expect(parsed.gates.map((view) => view.gate)).not.toContain('prd_audit');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  // Covers: task:rem-prd-audit-4a, task:rem-prd-audit-4b
  it('keeps childless unavailable output in durable ledger order', async () => {
    const fixture = await makeFeature({
      version: 1,
      gates: {
        prd_audit: { count: 'not-a-number' },
        build_review: { count: 'also-not-a-number' },
      },
    });
    try {
      const humanOutput: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'human' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => humanOutput.push(line) },
        ),
      ).toBe(1);
      expect(humanOutput).toEqual([
        [
          'Kickback budget (architecture_review_as_built): 0/3 consumed; 3 remaining — tier unrecorded, treated as M; allowance 3 (default)\nLatest reason: none\nAdjustment history: none\nResume authorization: none\nPlan growth: plan unresolved; 0 added',
          'prd_audit: budget unavailable (durable entry failed validation)',
          'build_review: budget unavailable (durable entry failed validation)',
        ].join('\n\n'),
      ]);

      const jsonOutput: string[] = [];
      expect(
        await dispatchKickbackBudgetCommand(
          { kind: 'kickback-budget', action: 'inspect', feature: 'feature', format: 'json' },
          { cwd: fixture.root, resolveMainRoot: async () => fixture.root, print: (line) => jsonOutput.push(line) },
        ),
      ).toBe(1);
      expect(jsonOutput).toEqual([
        JSON.stringify({
          feature: 'feature',
          gates: [
            {
              gate: 'architecture_review_as_built',
              consumed: 0,
              limit: 3,
              remaining: 3,
              latestReason: '',
              adjustments: [],
              laps: 0,
              lapCap: 3,
              pendingLaps: 0,
              planGrowth: {
                authored: 0,
                added: 0,
                byGate: {},
                remaining: 0,
                cap: null,
                capSource: 'config-derived',
                authoredSource: 'unresolved',
              },
              tier: null,
              allowanceSource: 'default',
            },
          ],
          unavailableGates: ['prd_audit', 'build_review'],
        }),
      ]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('still authorizes a raise on the healthy gate', async () => {
    const fixture = await makeFeature(mixed);
    try {
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: halt-1');
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'needs-human');
      expect(
        await dispatchKickbackBudgetCommand(
          {
            kind: 'kickback-budget',
            action: 'raise',
            feature: 'feature',
            gate: 'build_review',
            by: 1,
            rationale: 'one more lap',
            format: 'human',
          },
          {
            cwd: fixture.root,
            resolveMainRoot: async () => fixture.root,
            isInteractive: () => true,
            resolveOperator: () => 'operator',
            print: () => {},
            appendEvent: () => {},
          },
        ),
      ).toBe(0);
      const stored = JSON.parse(await readFile(join(fixture.worktree, '.pipeline', 'kickback-ledger.json'), 'utf8'));
      expect(stored.gates.build_review.effectiveLimit).toBe(6);
      // Never repaired, defaulted, or inferred (decision 4).
      expect(stored.gates.prd_audit).toEqual({ count: 'not-a-number' });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('still refuses a mutation naming the malformed gate', async () => {
    const fixture = await makeFeature(mixed);
    try {
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT'), 'halted\nKickback halt generation: halt-1');
      await writeFile(join(fixture.worktree, '.pipeline', 'HALT.class'), 'kickback-cap');
      await expectRefusalIsInert(
        fixture,
        {
          kind: 'kickback-budget',
          action: 'raise',
          feature: 'feature',
          gate: 'prd_audit',
          by: 1,
          rationale: 'evidence',
          format: 'human',
        },
        1,
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});
