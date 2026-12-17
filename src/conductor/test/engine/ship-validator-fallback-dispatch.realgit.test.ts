// Covers: task:1, task:2, task:3
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ModelAvailability } from '../../src/engine/model-availability.js';
import { CLAUDE_MODEL_POLICY } from '../../src/engine/provider-model-policy.js';
import { ProviderRuntimeSet } from '../../src/engine/provider-runtime.js';
import { ProviderSessionStore } from '../../src/engine/provider-session.js';
import { pendingFallbackValidatorHandoffs } from '../../src/engine/routing/host-region-entry.js';
import { DefaultStepRunner } from '../../src/engine/step-runners.js';
import type { InvokeOptions, InvokeResult, LLMProvider } from '../../src/execution/llm-provider.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

const execFileAsync = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<{ root: string; git: (...args: string[]) => Promise<string> }> {
  const root = await mkdtemp(join(tmpdir(), 'ship-validator-fallback-'));
  roots.push(root);
  const git = async (...args: string[]) => (await execFileAsync('git', ['-C', root, ...args])).stdout.trim();
  await git('init', '-q', '-b', 'main');
  await git('config', 'maintenance.auto', 'false');
  await git('config', 'gc.auto', '0');
  await git('config', 'user.email', 'validator@example.invalid');
  await git('config', 'user.name', 'Validator fixture');
  await writeFile(join(root, '.gitignore'), '.pipeline/\n.daemon/\n');
  await writeFile(join(root, 'product.ts'), 'export const value = 1;\n');
  await git('add', '.');
  await git('commit', '-qm', 'product');
  await mkdir(join(root, '.pipeline'), { recursive: true });
  return { root, git };
}

/**
 * The daemon's default, non-self-host wiring: a step runner with provider
 * runtimes and no candidate preparation of any kind.
 */
function unpreparedRunner(root: string, invoke: (options: InvokeOptions) => Promise<InvokeResult>) {
  const provider = { name: 'claude', invoke } as unknown as LLMProvider;
  const runtimes = new ProviderRuntimeSet([
    {
      key: 'claude',
      provider,
      lifecycleCapability: { synchronousSpawnPermit: true },
      policy: CLAUDE_MODEL_POLICY,
      builtIn: true,
      availability: new ModelAvailability(CLAUDE_MODEL_POLICY.modelFallbackLadder),
    },
  ]);
  const sessions = new ProviderSessionStore();
  const events = new ConductorEventEmitter();
  const trace: string[] = [];
  events.on('ship_validator_handoff', (event) => {
    if (event.type === 'ship_validator_handoff') trace.push(`handoff ${event.phase}`);
  });
  const runner = new DefaultStepRunner({ invoke: vi.fn() }, 'fallback-run', root, {
    mode: 'auto',
    config: { llm_provider: 'claude', steps: { manual_test: { llm_provider: 'claude' } } },
    configuredProviders: ['claude'],
    providerRuntimes: runtimes,
    sessionStore: sessions,
    events,
    providerWarn: (_message, transition) => {
      if (transition?.type === 'ship_validator_fallback') trace.push(`warned ${transition.step}: ${transition.reason}`);
    },
    providerExecution: { configuredProviders: ['claude'], runtimes, sessions },
  });
  return { runner, trace };
}

describe('SHIP validator dispatch without write protection (real local Git)', () => {
  it('warns, runs manual_test in its own checkout in the same attempt, and hands its edits to BUILD', async () => {
    const { root, git } = await repository();
    const revision = await git('rev-parse', 'HEAD');
    const launches: string[] = [];
    const { runner, trace } = unpreparedRunner(root, async (options) => {
      const cwd = options.cwd!;
      launches.push(cwd);
      trace.push('validator launched');
      // The validator reads the product, records its own evidence, and
      // (against its instructions) edits and commits product code.
      expect(await readFile(join(cwd, 'product.ts'), 'utf8')).toBe('export const value = 1;\n');
      await writeFile(join(cwd, '.pipeline', 'manual-test-results.md'), '| check | PASS |\n');
      await writeFile(join(cwd, 'product.ts'), 'export const value = 2;\n');
      await execFileAsync('git', ['-C', cwd, 'commit', '-qam', 'validator fix']);
      await writeFile(join(cwd, 'scratch-note.txt'), 'left behind\n');
      return { success: true, output: 'manual test complete', exitCode: 0 };
    });

    const result = await runner.run('manual_test', { complexity_tier: 'S' });

    expect(result.success).toBe(true);
    // Launched exactly once, in a dispatch-owned checkout, after the warning.
    expect(launches).toHaveLength(1);
    expect(launches[0]).toContain(`${sep}.daemon${sep}fallback-validators${sep}`);
    expect(launches[0]!.startsWith(root + sep)).toBe(true);
    expect(trace).toEqual([
      'warned manual_test: no verified product and Git write protection is available for this launch',
      'validator launched',
      'handoff captured',
    ]);
    // Its evidence landed in the feature worktree in this same attempt.
    await expect(readFile(join(root, '.pipeline', 'manual-test-results.md'), 'utf8')).resolves.toBe(
      '| check | PASS |\n',
    );
    // The feature worktree's product bytes, index and revision are untouched.
    await expect(readFile(join(root, 'product.ts'), 'utf8')).resolves.toBe('export const value = 1;\n');
    expect(await git('rev-parse', 'HEAD')).toBe(revision);
    expect(await git('status', '--porcelain')).toBe('');
    // The edits survive as one pending handoff, and the checkout is gone.
    const pending = await pendingFallbackValidatorHandoffs(root);
    expect(pending).toMatchObject({ kind: 'listed', handoffs: [{ step: 'manual_test' }] });
    if (pending.kind !== 'listed') throw new Error('unreachable');
    const handoff = JSON.parse(
      await readFile(join(root, '.pipeline', 'fallback-validator-handoffs', `${pending.handoffs[0]!.id}.json`), 'utf8'),
    );
    expect(handoff).toMatchObject({
      revision,
      transitions: [{ kind: 'committed' }],
      additions: [{ path: 'scratch-note.txt', type: 'file' }],
    });
    expect(await git('worktree', 'list', '--porcelain')).not.toContain('fallback-validators');
  });

  it('keeps previous build proof untouched when the validator writes only its own evidence', async () => {
    const { root, git } = await repository();
    const launches: string[] = [];
    const { runner, trace } = unpreparedRunner(root, async (options) => {
      launches.push(options.cwd!);
      await writeFile(join(options.cwd!, '.pipeline', 'manual-test-results.md'), '| check | PASS |\n');
      return { success: true, output: 'manual test complete', exitCode: 0 };
    });

    await expect(runner.run('manual_test', { complexity_tier: 'S' })).resolves.toMatchObject({ success: true });

    expect(launches).toHaveLength(1);
    expect(trace).toEqual([
      'warned manual_test: no verified product and Git write protection is available for this launch',
    ]);
    await expect(pendingFallbackValidatorHandoffs(root)).resolves.toEqual({ kind: 'listed', handoffs: [] });
    await expect(readFile(join(root, '.pipeline', 'manual-test-results.md'), 'utf8')).resolves.toBe(
      '| check | PASS |\n',
    );
    expect(await git('worktree', 'list', '--porcelain')).not.toContain('fallback-validators');
  });

  it('gives a step outside the SHIP validators no fallback checkout', async () => {
    const { root, git } = await repository();
    const launches: Array<string | undefined> = [];
    const { runner, trace } = unpreparedRunner(root, async (options) => {
      launches.push(options.cwd);
      return { success: true, output: 'done', exitCode: 0 };
    });

    await runner.run('build', { complexity_tier: 'S' });

    expect(launches).toEqual([root]);
    expect(trace).toEqual([]);
    expect(await git('worktree', 'list', '--porcelain')).not.toContain('fallback-validators');
  });
});
