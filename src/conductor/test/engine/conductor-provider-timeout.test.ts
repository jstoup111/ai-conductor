// Covers: task:14
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Conductor } from '../test-conductor.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import type { ConductorEvent } from '../../src/types/events.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import { withFeatureEventPersistence } from '../../src/engine/event-persister.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function runTimeoutCase(step: 'plan' | 'build', failures: number) {
  const root = await mkdtemp(join(tmpdir(), 'conductor-provider-timeout-'));
  roots.push(root);
  const state = join(root, 'conduct-state.json');
  const seeded = Object.fromEntries(ALL_STEPS.map(({ name }) => [name, name === step ? 'pending' : 'done']));
  await writeFile(state, JSON.stringify({ ...seeded, complexity_tier: 'M', conflict_check: 'done' }));
  const globalEvents = new ConductorEventEmitter();
  let attempts = 0;
  const runner = {
    run: vi.fn(async (name: string) => {
      if (name === step && attempts++ < failures)
        return { success: false, output: 'provider-timeout: 2 idle minutes, 0 CPU seconds' };
      return { success: true };
    }),
  };
  await withFeatureEventPersistence({
    worktreePath: root,
    globalEvents,
    run: async (events) => {
      await new Conductor({
        projectRoot: root,
        stateFilePath: state,
        events,
        fromStep: step,
        maxRetries: 2,
        verifyArtifacts: false,
        stepRunner: runner,
        sleepFn: async () => {},
      }).run();
    },
  });
  return { root, runner };
}

async function persistedEvents(root: string): Promise<ConductorEvent[]> {
  return (await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ConductorEvent);
}

describe('Conductor provider-timeout retry routing', () => {
  it('retries a non-build provider-timeout once and leaves no HALT marker', async () => {
    const { root, runner } = await runTimeoutCase('plan', 1);
    expect(runner.run.mock.calls.filter(([step]) => step === 'plan')).toHaveLength(2);
    expect((await persistedEvents(root)).some((event) => event.type === 'step_retry' && event.step === 'plan')).toBe(
      true,
    );
    await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('stops a non-build provider-timeout at the configured retry budget', async () => {
    const { root, runner } = await runTimeoutCase('plan', 2);
    expect(runner.run.mock.calls.filter(([step]) => step === 'plan')).toHaveLength(2);
    expect(
      (await persistedEvents(root)).find((event) => event.type === 'step_failed' && event.step === 'plan'),
    ).toMatchObject({ error: expect.stringMatching(/^provider-timeout:/) });
  });

  it('retries build provider-timeout without emitting build_active_stall', async () => {
    const { root, runner } = await runTimeoutCase('build', 1);
    expect(runner.run.mock.calls.filter(([step]) => step === 'build')).toHaveLength(2);
    expect((await persistedEvents(root)).some((event) => event.type === 'build_active_stall')).toBe(false);
  });
});
