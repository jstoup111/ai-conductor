// Covers: S2.1, task:6
// Covers: FR-2
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../src/engine/config.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { prepareBuildExitFixture } from '../fixtures/build-exit.js';
import { Conductor } from '../test-conductor.js';

const projectRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const formatter = fileURLToPath(new URL('../../scripts/format.mjs', import.meta.url));

describe('Automatic formatting at BUILD completion', () => {
  it.each(['normal', 'no-work'] as const)(
    'commits formatting before final validation on the %s route',
    async (route) => {
      const root = await mkdtemp(join(tmpdir(), 'build-completion-formatting-'));
      try {
        const surface = {
          path: 'src/conductor/surface.ts',
          base: 'export const value = { answer: 0 };\n',
          feature: 'export const value={answer:42}\n',
        };
        const { statePath } = await prepareBuildExitFixture(root, false, surface);
        const git = async (...args: string[]) => (await execa('git', args, { cwd: root })).stdout;

        // Use the project commands and real formatter. Keep type checks local to
        // this formatting-only fixture, and capture the check's input commit.
        const packageFile = 'src/conductor/package.json';
        await writeFile(
          join(root, packageFile),
          JSON.stringify({
            scripts: {
              format: `node "${formatter}" --write`,
              'format:check': `git rev-parse HEAD > ../../.pipeline/checked-head && node "${formatter}" --check`,
              typecheck: 'exit 0',
              'typecheck:test': 'exit 0',
            },
          }),
        );
        await writeFile(join(root, '.prettierrc.json'), '{}\n');
        await git('add', packageFile, '.prettierrc.json');
        await git('commit', '-m', 'fixture commands', '-m', 'Task: 1');
        const beforeFormatting = await git('rev-parse', 'HEAD');

        const config = await loadConfig(projectRoot);
        if (!config.ok) throw new Error(config.error.message);
        const calls: string[] = [];
        const events = new ConductorEventEmitter();
        const retry = vi.fn();
        const halt = vi.fn();
        events.on('step_retry', retry);
        events.on('loop_halt', halt);
        const stop = new Error('stop at first dispatch after the expected BUILD exit');

        // The normal route dispatches BUILD once. No-work skips that dispatch.
        // Stop at review, or immediately if the engine instead requests repair.
        const conductor = new Conductor({
          projectRoot: root,
          stateFilePath: statePath,
          ...(route === 'normal' ? { fromStep: 'build' as const } : {}),
          mode: 'auto',
          verifyArtifacts: true,
          events,
          stepRunner: {
            run: vi.fn(async (step: string) => {
              calls.push(step);
              if (route === 'normal' && calls.length === 1 && step === 'build') return { success: true };
              throw stop;
            }),
            runInteractive: vi.fn(),
          },
          config: {
            kickback_escalation: { enabled: false },
            steps: config.config.steps,
            test_suite: config.config.test_suite,
          },
        });
        await conductor.run().catch((error: unknown) => {
          if (error !== stop) throw error;
        });

        const checkedHead = (await readFile(join(root, '.pipeline', 'checked-head'), 'utf8')).trim();
        const finalHead = await git('rev-parse', 'HEAD');
        expect(finalHead, 'BUILD checked the feature without committing the formatting correction').not.toBe(
          beforeFormatting,
        );
        expect(await git('rev-list', '--count', `${beforeFormatting}..HEAD`)).toBe('1');
        expect(await git('diff', '--name-only', beforeFormatting, 'HEAD')).toBe(surface.path);
        expect(await readFile(join(root, surface.path), 'utf8')).toBe('export const value = { answer: 42 };\n');
        expect(checkedHead).toBe(finalHead);
        expect(await git('status', '--porcelain')).toBe('');
        expect(calls).toEqual(route === 'normal' ? ['build', 'build_review'] : ['build_review']);
        expect(retry).not.toHaveBeenCalled();
        // The sentinel deliberately ends the fixture at the first review
        // dispatch. Conductor converts unexpected runner throws into a
        // recoverable HALT, so assert that terminal cleanup rather than
        // expecting the sentinel to escape the run.
        expect(halt).toHaveBeenCalledOnce();
        expect(halt).toHaveBeenCalledWith(
          expect.objectContaining({
            step: 'build_review',
            reason: expect.stringContaining(stop.message),
          }),
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});
