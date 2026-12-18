// Covers: task:3
import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { detectEngineerCommand, dispatchEngineer } from '../../../src/engine/engineer-cli.js';
import { initTestRepo } from '../../fixtures/git-repo.js';

const argv = (...args: string[]) => ['node', 'ai-conductor', 'compose', ...args];

describe('compose checkpoint CLI', () => {
  it('Covers: Task 3 parses --worktree, --step, exactly one state flag, and optional notes file', () => {
    expect(
      detectEngineerCommand(
        argv('checkpoint', '--worktree', '/w', '--step', 'explore', '--accept', '--notes-file', '/notes.json'),
      ),
    ).toEqual({ kind: 'checkpoint', worktree: '/w', step: 'explore', state: 'accepted', notesFile: '/notes.json' });
    expect(
      detectEngineerCommand(argv('checkpoint', '--worktree', '/w', '--step', 'explore', '--accept', '--draft')),
    ).toEqual({ kind: 'guide' });
  });

  it('Covers: Task 3 dispatches checkpoint through its injected boundary and reports local checkpoint success', async () => {
    const checkpoint = vi.fn(async () => ({
      slug: 'demo',
      state: 'accepted' as const,
      committed: true,
      published: false,
    }));
    const output: string[] = [];
    const code = await dispatchEngineer(
      { kind: 'checkpoint', worktree: '/w', step: 'explore', state: 'accepted' },
      {
        checkpoint,
        print: (line) => output.push(line),
        probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
      },
    );
    expect(code).toBe(0);
    expect(checkpoint).toHaveBeenCalledWith(
      expect.objectContaining({ worktree: '/w', step: 'explore', state: 'accepted' }),
    );
    expect(output).toContain(
      JSON.stringify({ kind: 'checkpoint', slug: 'demo', state: 'accepted', committed: true, published: false }),
    );
  });

  it('Covers: Task 3 persists composer_run_checkpointed before compose checkpoint --accept resolves', async () => {
    const root = await mkdtemp(join(tmpdir(), 'engineer-cli-checkpoint-event-'));
    const registryPath = join(root, 'registry.json');
    try {
      await initTestRepo(root);
      await writeFile(join(root, 'README.md'), 'fixture\n');
      await execa('git', ['add', 'README.md'], { cwd: root });
      await execa('git', ['commit', '-m', 'test: initialize checkpoint fixture'], { cwd: root });
      await mkdir(join(root, '.docs', 'track'), { recursive: true });
      await writeFile(join(root, '.docs', 'track', 'demo.md'), '# Track\n\nTrack: technical\n');
      await writeFile(
        registryPath,
        JSON.stringify([
          {
            schemaVersion: 1,
            name: 'demo',
            path: root,
            status: 'registered',
            registeredAt: '2026-11-20T00:00:00.000Z',
          },
        ]),
      );
      const git = vi.fn(async (args: string[]) => {
        if (args[0] === 'branch') return { stdout: 'spec/demo\n', stderr: '', exitCode: 0 };
        if (args[0] === 'status') return { stdout: ' M .docs/track/demo.md\n', stderr: '', exitCode: 0 };
        if (args[0] === 'diff') return { stdout: '.docs/track/demo.md\n', stderr: '', exitCode: 0 };
        return { stdout: '', stderr: '', exitCode: 0 };
      });

      await expect(
        dispatchEngineer(
          { kind: 'checkpoint', worktree: root, step: 'explore', state: 'accepted' },
          {
            registryPath,
            git,
            resolveCheckpointOwner: async () => ({ resolved: true, id: 'owner' }),
            print: () => {},
            printErr: () => {},
            probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
          },
        ),
      ).resolves.toBe(0);

      const ledger = (await readFile(join(root, '.pipeline', 'composer-events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(ledger).toEqual([expect.objectContaining({ type: 'composer_run_checkpointed', slug: 'demo' })]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: S1.3
  it('refuses an empty stories acceptance through the production checkpoint command without success output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'engineer-cli-checkpoint-empty-'));
    const registryPath = join(root, 'registry.json');
    const output: string[] = [];
    const errors: string[] = [];
    try {
      await initTestRepo(root);
      await writeFile(join(root, 'README.md'), 'fixture\n');
      await execa('git', ['add', 'README.md'], { cwd: root });
      await execa('git', ['commit', '-m', 'test: initialize checkpoint fixture'], { cwd: root });
      await mkdir(join(root, '.docs', 'track'), { recursive: true });
      await writeFile(join(root, '.docs', 'track', 'demo.md'), '# Track\n\nTrack: technical\n');
      await writeFile(
        registryPath,
        JSON.stringify([
          {
            schemaVersion: 1,
            name: 'demo',
            path: root,
            status: 'registered',
            registeredAt: '2026-11-20T00:00:00.000Z',
          },
        ]),
      );
      const git = vi.fn(async (args: string[]) => {
        if (args[0] === 'branch') return { stdout: 'spec/demo\n', stderr: '', exitCode: 0 };
        if (args[0] === 'status') return { stdout: '', stderr: '', exitCode: 0 };
        return { stdout: '', stderr: '', exitCode: 0 };
      });

      const code = await dispatchEngineer(
        { kind: 'checkpoint', worktree: root, step: 'stories', state: 'accepted' },
        {
          registryPath,
          git,
          resolveCheckpointOwner: async () => ({ resolved: true, id: 'owner' }),
          print: (line) => output.push(line),
          printErr: (line) => errors.push(line),
          probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
        },
      );

      expect(code).toBe(1);
      expect(output).toEqual([]);
      expect(errors.join('\n')).toMatch(/stories.*no eligible stories work.*no approval was recorded/);
      await expect(readFile(join(root, '.docs', 'composer-runs', 'demo.json'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(readFile(join(root, '.pipeline', 'composer-events.jsonl'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: S2.1, S2.2
  it('refuses unavailable branch changes without acceptance side effects, then accepts after branch recovery', async () => {
    const root = await mkdtemp(join(tmpdir(), 'engineer-cli-checkpoint-branch-recovery-'));
    const worktree = join(root, '.worktrees', 'demo');
    const registryPath = join(root, 'registry.json');
    const output: string[] = [];
    const errors: string[] = [];
    const git = async (args: string[], options?: { cwd?: string }) => {
      const result = await execa('git', args, { cwd: options?.cwd ?? worktree, reject: false });
      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    };
    try {
      await initTestRepo(root);
      await mkdir(join(root, '.docs', 'track'), { recursive: true });
      await writeFile(join(root, '.docs', 'track', 'demo.md'), '# Track\n\nTrack: technical\n');
      await execa('git', ['add', '.docs/track/demo.md'], { cwd: root });
      await execa('git', ['commit', '-m', 'docs: add track'], { cwd: root });
      await mkdir(join(root, '.worktrees'), { recursive: true });
      await execa('git', ['worktree', 'add', '-b', 'spec/demo', worktree, 'main'], { cwd: root });
      await mkdir(join(worktree, '.docs', 'stories'), { recursive: true });
      await writeFile(join(worktree, '.docs', 'stories', 'committed.md'), '# Stories\n\nStatus: Accepted\n');
      await writeFile(
        registryPath,
        JSON.stringify([
          {
            schemaVersion: 1,
            name: 'demo',
            path: root,
            status: 'registered',
            registeredAt: '2026-11-20T00:00:00.000Z',
          },
        ]),
      );
      const dispatch = () =>
        dispatchEngineer(
          { kind: 'checkpoint', worktree, step: 'stories', state: 'accepted' },
          {
            registryPath,
            git,
            resolveCheckpointOwner: async () => ({ resolved: true, id: 'owner' }),
            print: (line) => output.push(line),
            printErr: (line) => errors.push(line),
            probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
          },
        );

      await expect(dispatch()).resolves.toBe(0);
      await writeFile(join(worktree, '.docs', 'stories', 'local.md'), '# Local stories\n\nStatus: Accepted\n');
      const before = {
        localStories: await readFile(join(worktree, '.docs', 'stories', 'local.md'), 'utf8'),
        record: await readFile(join(worktree, '.docs', 'composer-runs', 'demo.json'), 'utf8'),
        head: (await execa('git', ['rev-parse', 'HEAD'], { cwd: worktree })).stdout,
        events: await readFile(join(root, '.pipeline', 'composer-events.jsonl'), 'utf8'),
      };
      output.length = 0;
      errors.length = 0;
      await execa('git', ['checkout', '--detach'], { cwd: root });

      await expect(dispatch()).resolves.toBe(1);

      expect(output).toEqual([]);
      expect(errors.join('\n')).toMatch(/stories.*branch changes.*unavailable.*no approval was recorded.*retry/i);
      await expect(readFile(join(worktree, '.docs', 'stories', 'local.md'), 'utf8')).resolves.toBe(before.localStories);
      await expect(readFile(join(worktree, '.docs', 'composer-runs', 'demo.json'), 'utf8')).resolves.toBe(
        before.record,
      );
      await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: worktree })).resolves.toMatchObject({
        stdout: before.head,
      });
      await expect(readFile(join(root, '.pipeline', 'composer-events.jsonl'), 'utf8')).resolves.toBe(before.events);

      await execa('git', ['switch', 'main'], { cwd: root });
      output.length = 0;
      errors.length = 0;

      await expect(dispatch()).resolves.toBe(0);
      expect(errors).toEqual([]);
      expect(output.join('\n')).toMatch(/"state":"accepted"/);
      const recovered = JSON.parse(await readFile(join(worktree, '.docs', 'composer-runs', 'demo.json'), 'utf8'));
      expect(recovered.steps.stories.artifacts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: '.docs/stories/committed.md', sha256: expect.any(String) }),
          expect.objectContaining({ path: '.docs/stories/local.md', sha256: expect.any(String) }),
        ]),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
