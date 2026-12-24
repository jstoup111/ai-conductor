import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execa } from 'execa';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Conductor } from '../test-conductor.js';
import { initTestRepo } from '../fixtures/git-repo.js';
import { ConductorEventEmitter } from '../../src/ui/events.js';
import { EventPersister } from '../../src/engine/event-persister.js';
import { claimBuildCommandGuard } from '../../src/engine/build-command-guard.js';
import { runBuildCommands } from '../../src/engine/build-command.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function probe(root: string, config: object, events: ConductorEventEmitter, child?: number) {
  const conductor = new Conductor({
    projectRoot: root,
    stateFilePath: join(root, '.pipeline', 'conduct-state.json'),
    events,
    config,
    stepRunner: { run: vi.fn(), runInteractive: vi.fn() },
  }) as unknown as { buildPreCheckMissReason(): Promise<string | null> };
  if (child !== undefined) (conductor as unknown as { activeRegionChild?: number }).activeRegionChild = child;
  return conductor.buildPreCheckMissReason();
}

async function makeFeature(root: string) {
  await initTestRepo(root);
  await writeFile(join(root, '.gitignore'), '.pipeline/\n');
  await writeFile(join(root, 'surface.txt'), 'base\n');
  await execa('git', ['add', '.gitignore', 'surface.txt'], { cwd: root });
  await execa('git', ['commit', '-m', 'base'], { cwd: root });
  const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
  await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
  await execa('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root });
  await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
  await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
  await writeFile(join(root, 'surface.txt'), 'feature\n');
  await execa('git', ['add', 'surface.txt'], { cwd: root });
  await execa('git', ['commit', '-m', 'feature surface'], { cwd: root });
}

async function records(root: string) {
  return (await readFile(join(root, '.pipeline', 'events.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as { type: string; name?: string; outcome?: string; revision?: string; reason?: string },
    );
}

describe('build command events', () => {
  // Covers: S8.1, task:19
  // Task citation: Publish command outcomes.
  describe('command event persistence', () =>
    it('Publish command outcomes', async () => {
      const root = await mkdtemp(join(tmpdir(), 'build-command-events-'));
      roots.push(root);
      await makeFeature(root);
      await mkdir(join(root, '.pipeline'), { recursive: true });
      const events = new ConductorEventEmitter();
      const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), events);
      persister.start();
      try {
        await expect(
          probe(
            root,
            {
              steps: {
                formatter: { at: 'before_build_pre_check', command: 'true' },
                writer: { at: 'before_build_pre_check', command: 'printf command > surface.txt', commit: true },
              },
            },
            events,
            1,
          ),
        ).resolves.toBeNull();
      } finally {
        persister.stop();
      }
      const settled = (await records(root)).filter((record) => record.type === 'build_command_settled');
      expect(settled).toHaveLength(2);
      expect(settled).toContainEqual(
        expect.objectContaining({ type: 'build_command_settled', name: 'formatter', outcome: 'unchanged', child: 1 }),
      );
      const committed = settled.find((record) => record.name === 'writer');
      expect(committed).toMatchObject({ type: 'build_command_settled', outcome: 'committed', child: 1 });
      expect(committed?.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(settled.find((record) => record.name === 'formatter')?.revision).toBeUndefined();
      expect(JSON.stringify(settled)).not.toContain('printf command');
    }));

  // Covers: S8.2, task:20
  // Task citation: Report command failures.
  describe('command event persistence', () =>
    it('Report command failures', async () => {
      const root = await mkdtemp(join(tmpdir(), 'build-command-events-failure-'));
      roots.push(root);
      await makeFeature(root);
      await mkdir(join(root, '.pipeline'), { recursive: true });
      const events = new ConductorEventEmitter();
      const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), events);
      persister.start();
      try {
        await expect(
          probe(
            root,
            {
              steps: { failing: { at: 'before_build_pre_check', command: 'false' } },
            },
            events,
          ),
        ).resolves.toContain('command failing nonzero_exit');
        const guard = join(root, '.git', 'ai-conductor-build-command-guard.json');
        await claimBuildCommandGuard(guard, { owner: 'interrupted', command: 'x'.repeat(5000), branch: 'main' });
        await expect(probe(root, {}, events)).resolves.toContain('retained command writer');
      } finally {
        persister.stop();
      }
      const settled = (await records(root)).filter((record) => record.type === 'build_command_settled');
      expect(settled).toHaveLength(2);
      expect(settled[0]).toMatchObject({ name: 'failing', outcome: 'failed', reason: 'nonzero_exit' });
      expect(settled[0].reason!.length).toBeLessThanOrEqual(4096);
      expect(settled[0].reason!.split('\n')).toHaveLength(1);
      expect(settled[1]).toMatchObject({ name: 'x'.repeat(5000), outcome: 'failed', retained: true });
      expect(settled[1].reason!.length).toBeLessThanOrEqual(4096);
      expect(settled[1].reason!.split('\n').length).toBeLessThanOrEqual(40);
    }));

  // Covers: S6.2, S8.2, task:15, task:20
  it('publishes bounded discovery and claim failures without inventing retained ownership', async () => {
    const root = await mkdtemp(join(tmpdir(), 'build-command-events-guard-failure-'));
    roots.push(root);
    await makeFeature(root);
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const events = new ConductorEventEmitter();
    const persister = new EventPersister(join(root, '.pipeline', 'events.jsonl'), events);
    persister.start();
    try {
      await writeFile(join(root, 'not-a-directory'), 'guard parent\n');
      const claim = await runBuildCommands({
        projectRoot: root,
        guardPath: join(root, 'not-a-directory', 'guard'),
        slug: 'feature',
        entries: [{ name: 'claim', command: 'true', timeoutSeconds: 1, commit: true }],
        runner: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        emit: async (outcome) => {
          await events.emit({
            type: 'build_command_settled',
            name: outcome.name,
            outcome: outcome.kind,
            ...(outcome.kind === 'failed' ? { reason: outcome.reason, retained: outcome.retained } : {}),
          });
        },
      });
      expect(claim).toMatchObject({ kind: 'failed', retained: false });

      await execa('mv', ['.git', '.git-unavailable'], { cwd: root });
      await expect(
        probe(root, { steps: { discover: { at: 'before_build_pre_check', command: 'true' } } }, events),
      ).resolves.toContain('command writer guard path is unavailable');
    } finally {
      persister.stop();
    }
    const settled = (await records(root)).filter((record) => record.type === 'build_command_settled');
    expect(settled).toContainEqual(expect.objectContaining({ name: 'discover', outcome: 'failed', retained: false }));
    const claim = settled.find((record) => record.name === 'claim');
    expect(claim).toMatchObject({ outcome: 'failed', retained: false });
    expect(claim?.reason).toContain('could not claim command writer guard');
    expect(claim?.reason?.length).toBeLessThanOrEqual(4096);
  });
});
