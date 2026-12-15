// Covers: task:12
import { afterEach, describe, expect, it } from 'vitest';
import { execFile as execFileCallback } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Conductor, type StepRunner } from '../../src/engine/conductor.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import type { ConductState, StepName } from '../../src/types/index.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { EventPersister } from '../../src/engine/event-persister.js';
import { readVerdict } from '../../src/engine/gate-verdicts.js';
import { persistFixtureRemediationPlan } from './remediation-plan-fixtures.js';

const execFile = promisify(execFileCallback);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// Covers: task:12
describe('build-stall no-work-owed remediation', () => {
  // Covers: task:12
  it('returns a planner fault without settling a step when a non-stall plan is rejected', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'conductor-stall-no-work-owed-'));
    roots.push(projectRoot);
    await mkdir(join(projectRoot, '.pipeline'), { recursive: true });

    const runner: StepRunner = {
      run: async (_step, _state, options) => {
        try {
          await persistFixtureRemediationPlan(projectRoot, options, {
            version: 'v1',
            dispositions: [
              {
                reference: { kind: 'test', id: 'test:foreign-no-work' },
                disposition: 'no-work-owed',
                category: null,
                rationale: 'This is deliberately outside the build-stall boundary.',
                tasks: [],
                boundTaskIds: [],
              },
            ],
          });
        } catch (error) {
          return { success: false, output: error instanceof Error ? error.message : String(error) };
        }
        throw new Error('fixture plan should have been rejected by the remediation contract');
      },
    };
    const conductor = new Conductor({
      stateFilePath: join(projectRoot, '.pipeline', 'conduct-state.json'),
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      projectRoot,
      mode: 'auto',
      daemon: true,
      verifyArtifacts: false,
      maxRetries: 1,
    });
    const state = { session_started_at: Date.now() - 1_000, feature_desc: 'feature', build: 'pending' } as ConductState;

    const outcome = await (
      conductor as unknown as {
        planRemediation: (
          state: ConductState,
          steps: typeof ALL_STEPS,
          dispatchContext: string,
          hintSource: { source: string; evidence: Array<{ gate: StepName; evidenceFile: string }> },
        ) => Promise<{ kind: string; reason?: string }>;
      }
    ).planRemediation(state, ALL_STEPS, 'A non-stall remediation must reject no-work-owed.', {
      source: 'finish-verification',
      evidence: [{ gate: 'finish', evidenceFile: '.pipeline/finish-verification.md' }],
    });

    expect(outcome).toEqual({
      kind: 'none',
      reason: expect.stringContaining('no-work-owed is only valid for build-stall source'),
    });
    expect(state.build).toBe('pending');
  });

  it('returns the dedicated outcome for an accepted build-stall verdict', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'conductor-stall-no-work-owed-'));
    roots.push(projectRoot);
    await mkdir(join(projectRoot, '.pipeline'), { recursive: true });
    await writeFile(join(projectRoot, '.pipeline', 'build-stall-question.md'), 'What BUILD work remains?\n');

    const runner: StepRunner = {
      run: async (_step, _state, options) => {
        await persistFixtureRemediationPlan(projectRoot, options, {
          version: 'v1',
          dispositions: [
            {
              reference: { kind: 'stall', id: 'stall:idle-build' },
              disposition: 'no-work-owed',
              category: null,
              rationale: 'The completion authority reports no remaining BUILD work.',
              tasks: [],
              boundTaskIds: [],
            },
          ],
        });
        return { success: true };
      },
    };
    const conductor = new Conductor({
      stateFilePath: join(projectRoot, '.pipeline', 'conduct-state.json'),
      stepRunner: runner,
      events: new ConductorEventEmitter(),
      projectRoot,
      mode: 'auto',
      daemon: true,
      verifyArtifacts: false,
      maxRetries: 1,
    });

    const outcome = await (
      conductor as unknown as {
        planRemediation: (
          state: ConductState,
          steps: typeof ALL_STEPS,
          dispatchContext: string,
          hintSource: { source: string; evidence: Array<{ gate: StepName; evidenceFile: string }> },
        ) => Promise<{ kind: string; rationale?: string; reason?: string }>;
      }
    ).planRemediation(
      { session_started_at: Date.now() - 1_000, feature_desc: 'feature' } as ConductState,
      ALL_STEPS,
      'Remediate build stall: what work remains?',
      { source: 'build_stall', evidence: [{ gate: 'build', evidenceFile: '.pipeline/build-stall-question.md' }] },
    );

    expect(outcome).toEqual({
      kind: 'no-work-owed',
      rationale: 'The completion authority reports no remaining BUILD work.',
      reason: 'The completion authority reports no remaining BUILD work.',
    });
  });

  // Covers: task:13
  it('publishes one BUILD completion, before BUILD is persisted done, when a stall settles as no-work-owed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'conductor-stall-no-work-owed-'));
    roots.push(root);
    const git = async (args: readonly string[]) => {
      await execFile('git', args, { cwd: root });
    };
    await git(['init', '-q', '-b', 'feat/daemon-demo']);
    await git(['config', 'user.email', 'test@example.test']);
    await git(['config', 'user.name', 'Test']);
    await writeFile(join(root, '.git', 'info', 'exclude'), '.pipeline/\n');
    await mkdir(join(root, '.pipeline', 'audit-trail'), { recursive: true });
    await mkdir(join(root, '.docs', 'plans'), { recursive: true });
    await writeFile(join(root, '.docs', 'plans', 'demo.md'), '### Task 1: Fixture work\n**Dependencies:** none\n');
    await writeFile(join(root, 'fixture.txt'), 'base\n');
    await git(['add', '.']);
    await git(['commit', '-qm', 'base']);
    await writeFile(join(root, 'fixture.txt'), 'completed\n');
    await git(['add', 'fixture.txt']);
    await git(['commit', '-qm', 'complete fixture', '-m', 'Task: 1']);
    await writeFile(
      join(root, '.pipeline', 'task-status.json'),
      JSON.stringify({
        plan_ref: '.docs/plans/demo.md',
        tasks: [{ id: '1', name: 'fixture work', status: 'completed', files: [] }],
      }),
    );
    await writeFile(join(root, '.pipeline', 'audit-trail', 'feature-simplification.md'), '## Verdict: CLEAN\n');
    const statePath = join(root, '.pipeline', 'conduct-state.json');
    await writeFile(
      statePath,
      JSON.stringify({
        ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
        build: 'pending',
        feature_desc: 'demo',
        session_started_at: Date.now() - 1_000,
        run_started_at: Date.now() - 1_000,
      }),
    );

    const calls: string[] = [];
    const runner: StepRunner = {
      run: async (step, _state, options) => {
        calls.push(step);
        if (step === 'build') {
          // BUILD stops to ask a question instead of doing work.
          await writeFile(join(root, '.pipeline', 'halt-user-input-required'), 'What BUILD work remains?\n');
          return { success: true };
        }
        if (step !== 'remediate') throw new Error(`unexpected dispatch: ${step}`);
        await persistFixtureRemediationPlan(root, options, {
          version: 'v1',
          dispositions: [
            {
              reference: { kind: 'stall', id: 'stall:idle-build' },
              disposition: 'no-work-owed',
              category: null,
              rationale: 'The completion authority reports no remaining BUILD work.',
              tasks: [],
              boundTaskIds: [],
            },
          ],
        });
        return { success: true };
      },
    };
    const emitter = new ConductorEventEmitter();
    const buildStatusAtCompletion: unknown[] = [];
    emitter.on('step_completed', (event) => {
      if (event.type === 'step_completed' && event.step === 'build')
        buildStatusAtCompletion.push(JSON.parse(readFileSync(statePath, 'utf8')).build);
    });
    const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), emitter);
    persister.start();
    try {
      // fromStep forces the dispatch that stalls; every other step is settled.
      await new Conductor({
        projectRoot: root,
        stateFilePath: statePath,
        mode: 'auto',
        daemon: true,
        verifyArtifacts: true,
        events: emitter,
        stepRunner: runner,
        maxRetries: 2,
        fromStep: 'build',
      }).run();
    } finally {
      persister.stop();
    }

    expect(calls).toEqual(['build', 'remediate']);
    await expect(readVerdict(root, 'build')).resolves.toMatchObject({
      satisfied: true,
      outcome: 'no-work-owed',
      origin: 'stall-remediation',
    });
    const events = (await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; step?: string });
    expect(events.filter((event) => event.type === 'step_completed' && event.step === 'build')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'gate_verdict' && event.step === 'build')).toHaveLength(1);
    expect(buildStatusAtCompletion).toEqual([expect.not.stringMatching(/^done$/)]);
    expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({ build: 'done' });
  });
});
