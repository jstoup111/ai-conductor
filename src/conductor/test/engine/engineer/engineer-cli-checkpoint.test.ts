// Covers: task:3
import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import {
  detectEngineerCommand,
  dispatchEngineer,
  formatComposerCheckpointHostExitFailure,
} from '../../../src/engine/engineer-cli.js';
import { CheckpointPublicationError, CheckpointPushError } from '../../../src/engine/engineer/checkpoint.js';
import type { OwnerResolution } from '../../../src/engine/owner-gate/identity.js';
import type { GitRunner } from '../../../src/engine/pr-labels.js';
import type { GhRunner } from '../../../src/engine/tracker-client.js';
import { initTestRepo } from '../../fixtures/git-repo.js';

const argv = (...args: string[]) => ['node', 'ai-conductor', 'compose', ...args];

async function registeredRepositoryFixture(prefix: string, options: { commitTrack?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const registryPath = join(root, 'registry.json');
  await initTestRepo(root);
  await writeFile(join(root, 'README.md'), 'fixture\n');
  await execa('git', ['add', 'README.md'], { cwd: root });
  await execa('git', ['commit', '-m', 'test: initialize checkpoint fixture'], { cwd: root });
  await mkdir(join(root, '.docs', 'track'), { recursive: true });
  await writeFile(join(root, '.docs', 'track', 'demo.md'), '# Track\n\nTrack: technical\n');
  if (options.commitTrack) {
    await execa('git', ['add', '.docs/track/demo.md'], { cwd: root });
    await execa('git', ['commit', '-m', 'docs: add track'], { cwd: root });
  }
  await writeFile(
    registryPath,
    JSON.stringify([
      { schemaVersion: 1, name: 'demo', path: root, status: 'registered', registeredAt: '2026-11-20T00:00:00.000Z' },
    ]),
  );
  return {
    root,
    registryPath,
    deps: {
      registryPath,
      resolveCheckpointOwner: async () => ({ resolved: true as const, id: 'owner' }),
      probeGhVersion: async () => ({ kind: 'ok' as const, version: { major: 2, minor: 73, patch: 0 } }),
    },
    dispose: async () => rm(root, { recursive: true, force: true }),
  };
}

describe('compose checkpoint CLI', () => {
  it('reports interactive compose/resume host-exit failures from their publication discriminant', () => {
    const postPush = formatComposerCheckpointHostExitFailure(
      new CheckpointPublicationError(
        'spec/demo',
        { operation: 'delivery recording', prUrl: 'https://github.com/acme/demo/pull/8' },
        'ledger unavailable',
      ),
    );
    const prePush = formatComposerCheckpointHostExitFailure(new CheckpointPushError('remote rejected'));

    expect(postPush).toContain('spec/demo');
    expect(postPush).toContain('https://github.com/acme/demo/pull/8');
    expect(postPush).not.toMatch(/saved locally only/i);
    expect(prePush).toMatch(/saved locally only.*remote rejected/i);
  });

  async function withPublishedCheckpointFixture(
    exercise: (input: {
      root: string;
      registryPath: string;
      git: ReturnType<typeof vi.fn<GitRunner>>;
      gh: ReturnType<typeof vi.fn<GhRunner>>;
      output: string[];
      errors: string[];
    }) => Promise<void>,
  ): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), 'engineer-cli-checkpoint-published-'));
    const registryPath = join(root, 'registry.json');
    const output: string[] = [];
    const errors: string[] = [];
    const git = vi.fn<GitRunner>(async (args) => {
      if (args[0] === 'branch') return { stdout: 'spec/demo\n', stderr: '', exitCode: 0 };
      if (args[0] === 'status') return { stdout: ' M .docs/track/demo.md\n', stderr: '', exitCode: 0 };
      if (args[0] === 'show') return { stdout: 'Owner: owner\n', stderr: '', exitCode: 0 };
      if (args[0] === 'diff') return { stdout: '.docs/track/demo.md\n', stderr: '', exitCode: 0 };
      if (args[0] === 'remote' && args[1] === 'get-url')
        return { stdout: 'https://github.com/acme/demo.git\n', stderr: '', exitCode: 0 };
      return { stdout: '', stderr: '', exitCode: 0 };
    });
    const gh = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'api' && args[1] === 'user') return { stdout: 'owner\n' };
      if (args[0] === 'pr' && args[1] === 'view') throw new Error('no pull requests found');
      if (args[0] === 'repo' && args[1] === 'view')
        return { stdout: JSON.stringify({ defaultBranchRef: { name: 'main' } }) };
      if (args[0] === 'pr' && args[1] === 'create') return { stdout: 'https://github.com/acme/demo/pull/8\n' };
      throw new Error(`unexpected gh: ${args.join(' ')}`);
    });
    try {
      // Acceptance resolves the branch change set with real git and refuses when it is unavailable.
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
            remote: 'https://github.com/acme/demo.git',
            status: 'registered',
            registeredAt: '2026-11-20T00:00:00.000Z',
          },
        ]),
      );
      await exercise({ root, registryPath, git, gh, output, errors });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  // Covers: task:1
  it('dispatches through the real guarded publication adapter and reports the created draft URL', async () => {
    await withPublishedCheckpointFixture(async ({ root, registryPath, git, gh, output, errors }) => {
      const code = await dispatchEngineer(
        { kind: 'checkpoint', worktree: root, step: 'explore', state: 'accepted' },
        {
          registryPath,
          git,
          gh,
          resolveCheckpointOwner: async () => ({ resolved: true, id: 'owner' }),
          print: (line) => output.push(line),
          printErr: (line) => errors.push(line),
          probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
        },
      );
      expect(errors).toEqual([]);
      expect(code).toBe(0);
      expect(output.join('\n')).toMatch(/"published":true.*https:\/\/github\.com\/acme\/demo\/pull\/8/);
      expect(git.mock.calls.map(([args]) => args)).toContainEqual([
        'push',
        '-u',
        'origin',
        'HEAD:refs/heads/spec/demo',
      ]);
      expect(gh.mock.calls.map(([args]) => args.slice(0, 2))).toContainEqual(['pr', 'create']);
    });
  });

  // Covers: task:1
  it('reports real-adapter push and post-push failures without confusing their remote state', async () => {
    await withPublishedCheckpointFixture(async ({ root, registryPath, git, gh, output, errors }) => {
      git.mockImplementation(async (args: string[]) => {
        if (args[0] === 'branch') return { stdout: 'spec/demo\n', stderr: '', exitCode: 0 };
        if (args[0] === 'status') return { stdout: ' M .docs/track/demo.md\n', stderr: '', exitCode: 0 };
        if (args[0] === 'show') return { stdout: 'Owner: owner\n', stderr: '', exitCode: 0 };
        if (args[0] === 'diff') return { stdout: '.docs/track/demo.md\n', stderr: '', exitCode: 0 };
        if (args[0] === 'remote' && args[1] === 'get-url')
          return { stdout: 'https://github.com/acme/demo.git\n', stderr: '', exitCode: 0 };
        if (args[0] === 'push') throw new Error('remote rejected');
        return { stdout: '', stderr: '', exitCode: 0 };
      });
      const opts = {
        registryPath,
        git,
        gh,
        resolveCheckpointOwner: async () => ({ resolved: true as const, id: 'owner' }),
        print: (line: string) => output.push(line),
        printErr: (line: string) => errors.push(line),
        probeGhVersion: async () => ({ kind: 'ok' as const, version: { major: 2, minor: 73, patch: 0 } }),
      };
      await expect(
        dispatchEngineer({ kind: 'checkpoint', worktree: root, step: 'explore', state: 'accepted' }, opts),
      ).resolves.toBe(1);
      expect(errors.join('\n')).toMatch(/this attempt saved nothing remotely.*remote rejected/i);
      expect(gh.mock.calls.map(([args]) => args.slice(0, 2))).not.toContainEqual(['pr', 'create']);

      errors.length = 0;
      output.length = 0;
      git.mockImplementation(async (args: string[]) => {
        if (args[0] === 'branch') return { stdout: 'spec/demo\n', stderr: '', exitCode: 0 };
        if (args[0] === 'status') return { stdout: ' M .docs/track/demo.md\n', stderr: '', exitCode: 0 };
        if (args[0] === 'show') return { stdout: 'Owner: owner\n', stderr: '', exitCode: 0 };
        if (args[0] === 'diff') return { stdout: '.docs/track/demo.md\n', stderr: '', exitCode: 0 };
        if (args[0] === 'remote' && args[1] === 'get-url')
          return { stdout: 'https://github.com/acme/demo.git\n', stderr: '', exitCode: 0 };
        return { stdout: '', stderr: '', exitCode: 0 };
      });
      gh.mockImplementation(async (args: string[]) => {
        if (args[0] === 'api' && args[1] === 'user') return { stdout: 'owner\n' };
        if (args[0] === 'pr' && args[1] === 'view') throw new Error('draft lookup offline');
        throw new Error(`unexpected gh: ${args.join(' ')}`);
      });
      await expect(
        dispatchEngineer({ kind: 'checkpoint', worktree: root, step: 'explore', state: 'accepted' }, opts),
      ).resolves.toBe(1);
      expect(errors.join('\n')).toMatch(/spec\/demo.*draft lookup.*draft lookup offline.*did not complete/i);
      expect(errors.join('\n')).not.toMatch(/this attempt saved nothing remotely/i);
    });
  });

  // Covers: task:1, task:rem-prd-audit-R1
  it('reports every failure before push as remote-unsaved without attempting publication', async () => {
    await withPublishedCheckpointFixture(async ({ root, registryPath, git, gh, errors }) => {
      const cases: ReadonlyArray<{
        readonly name: string;
        readonly cause: RegExp;
        readonly resolveCheckpointOwner?: () => Promise<OwnerResolution>;
        readonly configureRegistry?: () => Promise<void>;
        readonly configureGit: () => void;
      }> = [
        {
          name: 'dirty non-doc path',
          cause: /refusing dirty paths outside .docs\/.*src\/unsafe.ts/i,
          configureGit: () => {
            git.mockImplementation(async (args: string[]) => {
              if (args[0] === 'branch') return { stdout: 'spec/demo\n', stderr: '', exitCode: 0 };
              if (args[0] === 'status') return { stdout: ' M src/unsafe.ts\n', stderr: '', exitCode: 0 };
              return { stdout: '', stderr: '', exitCode: 0 };
            });
          },
        },
        {
          name: 'non-spec branch',
          cause: /worktree is not on a spec\/<slug> branch/i,
          configureGit: () => {
            git.mockImplementation(async (args: string[]) => {
              if (args[0] === 'branch') return { stdout: 'main\n', stderr: '', exitCode: 0 };
              return { stdout: '', stderr: '', exitCode: 0 };
            });
          },
        },
        {
          name: 'unresolved machine identity',
          cause: /machine identity is unresolved/i,
          resolveCheckpointOwner: async () => ({ resolved: false }),
          configureGit: () => {
            git.mockImplementation(async () => ({ stdout: '', stderr: '', exitCode: 0 }));
          },
        },
        {
          name: 'local commit failure',
          cause: /commit rejected/i,
          configureGit: () => {
            git.mockImplementation(async (args: string[]) => {
              if (args[0] === 'branch') return { stdout: 'spec/demo\n', stderr: '', exitCode: 0 };
              if (args[0] === 'status') return { stdout: ' M .docs/track/demo.md\n', stderr: '', exitCode: 0 };
              if (args[0] === 'show') return { stdout: 'Owner: owner\n', stderr: '', exitCode: 0 };
              if (args[0] === 'diff') return { stdout: '.docs/track/demo.md\n', stderr: '', exitCode: 0 };
              if (args[0] === 'commit') throw new Error('commit rejected');
              return { stdout: '', stderr: '', exitCode: 0 };
            });
          },
        },
        {
          name: 'unregistered project',
          cause: /is not beneath a registered project.*conduct register/i,
          configureRegistry: async () => {
            await writeFile(registryPath, '[]');
          },
          configureGit: () => {
            git.mockImplementation(async () => ({ stdout: '', stderr: '', exitCode: 0 }));
          },
        },
      ];

      for (const testCase of cases) {
        errors.length = 0;
        git.mockClear();
        gh.mockClear();
        await testCase.configureRegistry?.();
        testCase.configureGit();
        await expect(
          dispatchEngineer(
            { kind: 'checkpoint', worktree: root, step: 'explore', state: 'accepted' },
            {
              registryPath,
              git,
              gh,
              resolveCheckpointOwner:
                testCase.resolveCheckpointOwner ?? (async () => ({ resolved: true, id: 'owner' })),
              print: () => {},
              printErr: (line) => errors.push(line),
              probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
            },
          ),
          testCase.name,
        ).resolves.toBe(1);
        expect(errors.join('\n')).toMatch(/this attempt saved nothing remotely/i);
        expect(errors.join('\n').match(/this attempt saved nothing remotely/gi)).toHaveLength(1);
        expect(errors.join('\n')).toMatch(testCase.cause);
        expect(git.mock.calls.map(([args]) => args[0])).not.toContain('push');
        expect(gh.mock.calls.map(([args]) => args.slice(0, 2))).not.toContainEqual(['pr', 'create']);
      }
    });
  });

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

  // Covers: task:2
  it('reports an unchanged successful checkpoint while preserving its remote result', async () => {
    const output: string[] = [];
    await expect(
      dispatchEngineer(
        { kind: 'checkpoint', worktree: '/w', step: 'explore', state: 'accepted' },
        {
          checkpoint: async () => ({
            slug: 'demo',
            state: 'accepted' as const,
            committed: false,
            published: true,
            prUrl: 'https://github.com/acme/demo/pull/8',
          }),
          print: (line) => output.push(line),
          printErr: () => {},
          probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
        },
      ),
    ).resolves.toBe(0);
    expect(output).toEqual([
      'compose checkpoint: no new local changes to publish.',
      expect.stringContaining('"published":true'),
    ]);
    expect(output[1]).toContain('https://github.com/acme/demo/pull/8');
  });

  // Covers: task:2
  it('reports nothing new for a clean command-level checkpoint with no prior record', async () => {
    const root = await mkdtemp(join(tmpdir(), 'engineer-cli-checkpoint-clean-'));
    const registryPath = join(root, 'registry.json');
    const output: string[] = [];
    try {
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
      await expect(
        dispatchEngineer(
          { kind: 'checkpoint', worktree: root, step: 'explore', state: 'draft' },
          {
            registryPath,
            git,
            resolveCheckpointOwner: async () => ({ resolved: true, id: 'owner' }),
            print: (line) => output.push(line),
            printErr: () => {},
            probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
          },
        ),
      ).resolves.toBe(0);
      expect(output).toEqual([
        'compose checkpoint: no new local changes to publish.',
        JSON.stringify({ kind: 'checkpoint', slug: 'demo', state: 'draft', committed: false, published: false }),
      ]);
      expect(git.mock.calls.filter(([args]) => args[0] === 'commit')).toHaveLength(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Covers: task:1
  it('distinguishes a failed push from a failure after the branch was pushed', async () => {
    const prePushOutput: string[] = [];
    await expect(
      dispatchEngineer(
        { kind: 'checkpoint', worktree: '/w', step: 'explore', state: 'accepted' },
        {
          checkpoint: async () => {
            throw new CheckpointPushError(
              'compose checkpoint: checkpoint was not saved remotely (it is saved locally): remote rejected',
            );
          },
          print: () => {},
          printErr: (line) => prePushOutput.push(line),
          probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
        },
      ),
    ).resolves.toBe(1);
    expect(prePushOutput.join('\n')).toMatch(/this attempt saved nothing remotely.*remote rejected/i);

    const afterPushOutput: string[] = [];
    await expect(
      dispatchEngineer(
        { kind: 'checkpoint', worktree: '/w', step: 'explore', state: 'accepted' },
        {
          checkpoint: async () => {
            throw new CheckpointPublicationError('spec/demo', { operation: 'draft creation' }, 'creation refused');
          },
          print: () => {},
          printErr: (line) => afterPushOutput.push(line),
          probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
        },
      ),
    ).resolves.toBe(1);
    expect(afterPushOutput.join('\n')).toMatch(/spec\/demo.*draft creation.*did not complete/i);
    expect(afterPushOutput.join('\n')).not.toMatch(/this attempt saved nothing remotely/i);
  });

  it('Covers: Task 3 persists composer_run_checkpointed before compose checkpoint --accept resolves', async () => {
    const fixture = await registeredRepositoryFixture('engineer-cli-checkpoint-event-');
    const { root } = fixture;
    try {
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
            ...fixture.deps,
            git,
            print: () => {},
            printErr: () => {},
          },
        ),
      ).resolves.toBe(0);

      const ledger = (await readFile(join(root, '.pipeline', 'composer-events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(ledger).toEqual([expect.objectContaining({ type: 'composer_run_checkpointed', slug: 'demo' })]);
    } finally {
      await fixture.dispose();
    }
  });

  // Covers: S1.3
  it('refuses an empty stories acceptance through the production checkpoint command without success output', async () => {
    const fixture = await registeredRepositoryFixture('engineer-cli-checkpoint-empty-');
    const { root } = fixture;
    const output: string[] = [];
    const errors: string[] = [];
    try {
      const git = vi.fn(async (args: string[]) => {
        if (args[0] === 'branch') return { stdout: 'spec/demo\n', stderr: '', exitCode: 0 };
        if (args[0] === 'status') return { stdout: '', stderr: '', exitCode: 0 };
        return { stdout: '', stderr: '', exitCode: 0 };
      });

      const code = await dispatchEngineer(
        { kind: 'checkpoint', worktree: root, step: 'stories', state: 'accepted' },
        {
          ...fixture.deps,
          git,
          print: (line) => output.push(line),
          printErr: (line) => errors.push(line),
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
      await fixture.dispose();
    }
  });

  // Covers: S2.1, S2.2
  it('refuses unavailable branch changes without acceptance side effects, then accepts after branch recovery', async () => {
    const fixture = await registeredRepositoryFixture('engineer-cli-checkpoint-branch-recovery-', {
      commitTrack: true,
    });
    const { root } = fixture;
    const worktree = join(root, '.worktrees', 'demo');
    const output: string[] = [];
    const errors: string[] = [];
    const git = async (args: string[], options?: { cwd?: string }) => {
      const result = await execa('git', args, { cwd: options?.cwd ?? worktree, reject: false });
      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    };
    try {
      await mkdir(join(root, '.worktrees'), { recursive: true });
      await execa('git', ['worktree', 'add', '-b', 'spec/demo', worktree, 'main'], { cwd: root });
      await mkdir(join(worktree, '.docs', 'stories'), { recursive: true });
      await writeFile(join(worktree, '.docs', 'stories', 'committed.md'), '# Stories\n\nStatus: Accepted\n');
      const dispatch = () =>
        dispatchEngineer(
          { kind: 'checkpoint', worktree, step: 'stories', state: 'accepted' },
          {
            ...fixture.deps,
            git,
            print: (line) => output.push(line),
            printErr: (line) => errors.push(line),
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
      await fixture.dispose();
    }
  });
});
