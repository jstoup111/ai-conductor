// Covers: task:14
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Conductor } from '../test-conductor.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import type { ConductorEvent } from '../../src/types/events.js';
import { ALL_STEPS } from '../../src/engine/steps.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function runTimeoutCase(step: 'plan' | 'build', failures: number) {
  const root = await mkdtemp(join(tmpdir(), 'conductor-provider-timeout-'));
  roots.push(root);
  const state = join(root, 'conduct-state.json');
  const seeded = Object.fromEntries(ALL_STEPS.map(({ name }) => [name, name === step ? 'pending' : 'done']));
  await writeFile(state, JSON.stringify({ ...seeded, complexity_tier: 'M', conflict_check: 'done' }));
  const events = new ConductorEventEmitter();
  const recorded: ConductorEvent[] = [];
  events.on('step_retry', (event) => recorded.push(event));
  events.on('step_failed', (event) => recorded.push(event));
  let attempts = 0;
  const runner = { run: vi.fn(async (name: string) => {
    if (name === step && attempts++ < failures) return { success: false, output: 'provider-timeout: 2 idle minutes, 0 CPU seconds' };
    return { success: true };
  }) };
  await new Conductor({ projectRoot: root, stateFilePath: state, events, fromStep: step, maxRetries: 2, verifyArtifacts: false, stepRunner: runner, sleepFn: async () => {} }).run();
  return { root, recorded, runner };
}

describe('Conductor provider-timeout retry routing', () => {
  it('retries a non-build provider-timeout once and leaves no HALT marker', async () => {
    const { root, recorded, runner } = await runTimeoutCase('plan', 1);
    expect(runner.run.mock.calls.filter(([step]) => step === 'plan')).toHaveLength(2);
    expect(recorded.some((event) => event.type === 'step_retry' && event.step === 'plan')).toBe(true);
    await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('stops a non-build provider-timeout at the configured retry budget', async () => {
    const { recorded, runner } = await runTimeoutCase('plan', 2);
    expect(runner.run.mock.calls.filter(([step]) => step === 'plan')).toHaveLength(2);
    expect(recorded.find((event) => event.type === 'step_failed' && event.step === 'plan')).toMatchObject({ error: expect.stringMatching(/^provider-timeout:/) });
  });

  it('retries build provider-timeout without emitting build_active_stall', async () => {
    const { recorded, runner } = await runTimeoutCase('build', 1);
    expect(runner.run.mock.calls.filter(([step]) => step === 'build')).toHaveLength(2);
    expect(recorded.some((event) => event.type === 'build_active_stall')).toBe(false);
  });
});
