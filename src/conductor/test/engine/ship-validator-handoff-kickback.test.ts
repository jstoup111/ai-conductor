// Covers: task:3, task:4
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Conductor } from '../test-conductor.js';
import { writeState } from '../../src/engine/state.js';
import type { StepRunner } from '../../src/engine/conductor.js';
import { pendingFallbackValidatorHandoffs } from '../../src/engine/routing/host-region-entry.js';
import type { ConductState, ConductorEvent, StepName } from '../../src/types/index.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

const MANUAL_TEST_PASS = '# Results\n\n| Story | Result |\n|--|--|\n| s1 | PASS |\n';
const HANDOFF_ID = 'run-1-1-manual_test-a';
/** Exactly what a fallback validator's capture leaves behind for one untracked product file. */
const HANDOFF =
  JSON.stringify({
    version: 2,
    id: HANDOFF_ID,
    step: 'manual_test',
    revision: '0123456789abcdef0123456789abcdef01234567',
    transitions: [],
    additions: [{ path: 'fix.ts', type: 'file', mode: 0o644, bytes: Buffer.from('export {};\n').toString('base64') }],
  }) + '\n';

describe('captured SHIP validator edits return the run to BUILD', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  /**
   * A flat feature whose BUILD region is complete and whose only applicable
   * validator is manual_test.  The run starts at manual_test and ends at the
   * first dispatch `endAt` names, which fails as the expected sentinel.
   */
  async function run(input: {
    readonly leaveHandoff: boolean;
    readonly endAt: (step: StepName, dispatched: readonly StepName[]) => boolean;
    readonly handoff?: string;
  }) {
    const dir = await mkdtemp(join(tmpdir(), 'validator-handoff-kickback-'));
    dirs.push(dir);
    const statePath = join(dir, '.pipeline', 'conduct-state.json');
    const pendingDir = join(dir, '.pipeline', 'fallback-validator-handoffs');
    await mkdir(join(dir, '.pipeline'), { recursive: true });
    await writeState(statePath, {
      worktree: 'done',
      memory: 'done',
      explore: 'done',
      complexity: 'done',
      prd: 'done',
      stories: 'done',
      conflict_check: 'done',
      plan: 'done',
      coherence_check: 'done',
      architecture_diagram: 'done',
      architecture_review: 'done',
      acceptance_specs: 'done',
      build: 'done',
      build_review: 'done',
      wiring_check: 'skipped',
      test_suite: 'done',
      manual_test: 'pending',
      prd_audit: 'skipped',
      architecture_review_as_built: 'skipped',
      rebase: 'skipped',
      finish: 'pending',
      track: 'technical',
    } as ConductState);

    const dispatched: StepName[] = [];
    const buildHints: Array<string | undefined> = [];
    let validations = 0;
    const runner: StepRunner = {
      run: async (step: StepName, _state, options) => {
        if (input.endAt(step, dispatched)) {
          dispatched.push(step);
          return { success: false, output: 'expected end of this scenario' };
        }
        dispatched.push(step);
        if (step === 'build') buildHints.push(options?.retryReason);
        if (step === 'manual_test') {
          validations += 1;
          await writeFile(join(dir, '.pipeline', 'manual-test-results.md'), MANUAL_TEST_PASS);
          // Only the first validation runs unprotected and edits product code.
          if (input.leaveHandoff && validations === 1) {
            await mkdir(pendingDir, { recursive: true });
            await writeFile(join(pendingDir, `${HANDOFF_ID}.json`), input.handoff ?? HANDOFF);
          }
        }
        return { success: true, output: 'done' };
      },
    };
    const events = new ConductorEventEmitter();
    const recorded: ConductorEvent[] = [];
    for (const type of ['kickback', 'ship_validator_handoff', 'loop_halt'] as const) {
      events.on(type, (event) => void recorded.push(event));
    }
    const conductor = new Conductor({
      projectRoot: dir,
      stateFilePath: statePath,
      stepRunner: runner,
      events,
      fromStep: 'manual_test',
      mode: 'auto',
      daemon: true,
      maxRetries: 1,
      verifyArtifacts: false,
    });
    await conductor.run();
    return { dir, dispatched, buildHints, recorded, pendingDir };
  }

  it('sends a validated run back through BUILD with the captured edits before SHIP may finish', async () => {
    const result = await run({ leaveHandoff: true, endAt: (step) => step === 'finish' });

    // manual_test passed, yet finish is not reached until BUILD and its
    // review have run on the handed-over edits and validation has repeated.
    // (test_suite is engine-native and never reaches the step runner; the
    // closing remediate is the scenario's own finish sentinel.)
    expect(result.dispatched).toEqual(['manual_test', 'build', 'build_review', 'manual_test', 'finish', 'remediate']);
    // Exactly one return to BUILD: the edits are not handed over twice.
    expect(result.dispatched.filter((step) => step === 'build')).toHaveLength(1);
    expect(result.buildHints).toEqual([
      expect.stringContaining(join('.pipeline', 'fallback-validator-handoffs', 'build-inbox', `${HANDOFF_ID}.json`)),
    ]);
    expect(result.recorded.filter((event) => event.type !== 'loop_halt')).toEqual([
      expect.objectContaining({ type: 'kickback', from: 'manual_test', to: 'build', count: 1 }),
      { type: 'ship_validator_handoff', phase: 'delivered', handoffId: HANDOFF_ID },
    ]);
    // BUILD is done with them: nothing is pending or still held for a later BUILD.
    await expect(pendingFallbackValidatorHandoffs(result.dir)).resolves.toEqual({ kind: 'listed', handoffs: [] });
    await expect(readdir(join(result.pendingDir, 'build-inbox'))).resolves.toEqual([]);
    await expect(readdir(join(result.pendingDir, 'applied'))).resolves.toEqual([`${HANDOFF_ID}.json`]);
  });

  it('keeps the previous build proof when validation leaves no product edits', async () => {
    const result = await run({ leaveHandoff: false, endAt: (step) => step === 'finish' });

    expect(result.dispatched).toEqual(['manual_test', 'finish', 'remediate']);
    expect(result.buildHints).toEqual([]);
    expect(result.recorded.filter((event) => event.type === 'kickback')).toEqual([]);
  });

  it('halts for a human instead of finishing when a captured handoff is unreadable', async () => {
    const result = await run({ leaveHandoff: true, handoff: 'null\n', endAt: () => false });

    // Neither BUILD nor finish runs on edits the engine cannot account for.
    expect(result.dispatched).toEqual(['manual_test']);
    expect(result.recorded).toEqual([
      expect.objectContaining({
        type: 'loop_halt',
        reason: expect.stringContaining('SHIP validator edits cannot be handed to BUILD'),
      }),
    ]);
    await expect(readdir(result.pendingDir)).resolves.toEqual([`${HANDOFF_ID}.json`]);
  });
});
