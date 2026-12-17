// Covers: task:5

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { Conductor, type StepRunner } from '../../src/engine/conductor.js';
import { PRD_AUDIT_HISTORY_PATH } from '../../src/engine/prd-audit-history.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';

const dirs: string[] = [];
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))));

async function fixture(state?: Record<string, unknown>) {
  const root = await mkdtemp(join(tmpdir(), 'prd-audit-history-lifecycle-'));
  dirs.push(root);
  await mkdir(join(root, '.pipeline'), { recursive: true });
  await writeFile(
    join(root, '.pipeline', 'conduct-state.json'),
    JSON.stringify({ feature_desc: 'history lifecycle fixture', complexity_tier: 'M', ...state }),
  );
  const calls: string[] = [];
  const runner: StepRunner = {
    run: async (step) => {
      calls.push(step);
      return { success: false, output: 'stop after dispatch observation' };
    },
  };
  const conductor = new Conductor({
    stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
    projectRoot: root,
    stepRunner: runner,
    events: new ConductorEventEmitter(),
    fromStep: 'prd_audit',
    verifyArtifacts: false,
    maxRetries: 0,
  });
  return { root, calls, conductor };
}

describe('PRD audit history feature-session lifecycle', () => {
  it('removes prior history before the first PRD-audit dispatch of a fresh session', async () => {
    const { root, calls, conductor } = await fixture();
    await writeFile(join(root, PRD_AUDIT_HISTORY_PATH), 'prior-history');
    await conductor.run();
    expect(calls).not.toContain('prd_audit'); // fixture stops at dispatch preflight
    await expect(readFile(join(root, PRD_AUDIT_HISTORY_PATH), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('leaves history byte-identical for a resumed session', async () => {
    const { root, calls, conductor } = await fixture({ run_started_at: Date.now(), feature_desc: 'resume' });
    const bytes = '{"version":1,"laps":[]}\n';
    await writeFile(join(root, PRD_AUDIT_HISTORY_PATH), bytes);
    await conductor.run();
    expect(calls).not.toContain('prd_audit'); // fixture stops at dispatch preflight
    await expect(readFile(join(root, PRD_AUDIT_HISTORY_PATH), 'utf8')).resolves.toBe(bytes);
    await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('halts before dispatch when fresh-session history cleanup fails', async () => {
    const { root, calls, conductor } = await fixture();
    await mkdir(join(root, PRD_AUDIT_HISTORY_PATH));
    await conductor.run();
    expect(calls).toEqual([]);
    await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).resolves.toContain(
      '.pipeline/prd-audit-history.json',
    );
  });

  it('starts normally when the fresh-session history file is absent', async () => {
    const { root, calls, conductor } = await fixture();
    await conductor.run();
    expect(calls).not.toContain('prd_audit'); // fixture stops at dispatch preflight
    await expect(readFile(join(root, '.pipeline', 'HALT'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
