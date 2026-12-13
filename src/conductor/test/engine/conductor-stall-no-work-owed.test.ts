// Covers: task:12
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Conductor, type StepRunner } from '../../src/engine/conductor.js';
import { ALL_STEPS } from '../../src/engine/steps.js';
import type { ConductState, StepName } from '../../src/types/index.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { persistFixtureRemediationPlan } from './remediation-plan-fixtures.js';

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
});
