// Covers: task:3
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { checkpointComposerRun } from '../../../src/engine/engineer/checkpoint.js';
import { classifyArtifacts, digestArtifact, parseRunRecord } from '../../../src/engine/engineer/run-record.js';

type FileMap = Map<string, string>;

function fixture(options: { dirty?: string[]; owner?: string; provider?: string; branch?: string } = {}) {
  const files: FileMap = new Map([['.docs/track/demo.md', '# Track\n\nTrack: technical\n']]);
  const calls: Array<readonly string[]> = [];
  const events: unknown[] = [];
  const dirty = options.dirty ?? ['?? .docs/track/demo.md'];
  const git = vi.fn(async (args: readonly string[]) => {
    calls.push(args);
    if (args[0] === 'branch') return { exitCode: 0, stdout: options.branch ?? 'spec/demo\n', stderr: '' };
    if (args[0] === 'status') return { exitCode: 0, stdout: dirty.join('\n'), stderr: '' };
    if (args[0] === 'diff') return { exitCode: 1, stdout: '', stderr: '' };
    return { exitCode: 0, stdout: '', stderr: '' };
  });
  return {
    files,
    calls,
    events,
    git,
    deps: {
      git,
      resolveOwner: async () =>
        options.owner === undefined
          ? { resolved: true as const, id: 'machine-owner' }
          : options.owner
            ? { resolved: true as const, id: options.owner }
            : { resolved: false as const },
      fs: {
        readFile: async (path: string) => {
          const content = files.get(path.replace('/worktree/', ''));
          if (content === undefined) {
            const error = new Error(`missing ${path}`) as NodeJS.ErrnoException;
            error.code = 'ENOENT';
            throw error;
          }
          return content;
        },
        writeFile: async (path: string, content: string) => {
          files.set(path.replace('/worktree/', ''), content);
        },
        mkdir: async () => {},
      },
      writeMarker: async (_worktree: string, slug: string, owner: string) => {
        files.set(`.docs/intake/${slug}.md`, `Owner: ${owner}\n`);
      },
      emit: async (event: unknown) => {
        events.push(event);
      },
      now: () => '2026-11-08T12:00:00.000Z',
      provider: options.provider,
    },
  };
}

const STORIES_SHA256 = createHash('sha256').update('# Stories\n\nStatus: Accepted\n').digest('hex');

function committedRunRecord(steps: Record<string, unknown>): string {
  return JSON.stringify({
    schemaVersion: 1,
    slug: 'demo',
    track: 'technical',
    steps,
    needsReconfirm: [],
    ownerHistory: [],
    notes: {},
  });
}

describe('checkpointComposerRun', () => {
  it('Covers: Task 3 accepted CLI checkpoint commits docs, run record, owner marker, and accepted event', async () => {
    const f = fixture({ provider: 'codex' });
    const result = await checkpointComposerRun({ worktree: '/worktree', step: 'explore', state: 'accepted' }, f.deps);

    expect(result).toMatchObject({ slug: 'demo', committed: true, state: 'accepted' });
    expect(f.files.get('.docs/intake/demo.md')).toContain('Owner: machine-owner');
    expect(JSON.parse(f.files.get('.docs/composer-runs/demo.json')!)).toMatchObject({
      track: 'technical',
      steps: { explore: { state: 'accepted', actor: 'machine-owner', provider: 'codex' } },
    });
    expect(f.calls).toContainEqual(['add', '--', '.docs']);
    expect(f.calls).toContainEqual(['commit', '-m', 'composer checkpoint: demo explore']);
    expect(f.events).toEqual([
      expect.objectContaining({
        type: 'composer_run_checkpointed',
        slug: 'demo',
        step: 'explore',
        state: 'accepted',
        provider: 'codex',
        actor: 'machine-owner',
      }),
    ]);
  });

  it('Covers: Task 3 draft has no accepting actor or accepted digests; an empty docs stage makes no commit or push', async () => {
    const f = fixture({ dirty: [] });
    const result = await checkpointComposerRun({ worktree: '/worktree', step: 'explore', state: 'draft' }, f.deps);

    expect(result.committed).toBe(false);
    expect(f.files.has('.docs/composer-runs/demo.json')).toBe(false);
    expect(f.calls.some(([command]) => command === 'commit' || command === 'push')).toBe(false);
    expect(f.events).toEqual([expect.objectContaining({ state: 'draft', published: false })]);
  });

  it('Covers: Task 3 refuses non-docs dirt before staging, marker, commit, or push', async () => {
    const f = fixture({ dirty: [' M src/unsafe.ts', '?? .docs/track/demo.md'] });
    await expect(
      checkpointComposerRun({ worktree: '/worktree', step: 'explore', state: 'accepted' }, f.deps),
    ).rejects.toThrow('src/unsafe.ts');
    expect(f.calls.some(([command]) => command === 'add' || command === 'commit' || command === 'push')).toBe(false);
    expect(f.files.has('.docs/intake/demo.md')).toBe(false);
  });

  it('Covers: Task 3 refuses unresolved machine identity before every write', async () => {
    const f = fixture({ owner: '' });
    await expect(
      checkpointComposerRun({ worktree: '/worktree', step: 'explore', state: 'accepted' }, f.deps),
    ).rejects.toThrow('identity is unresolved');
    expect(f.files.size).toBe(1);
    expect(f.calls.some(([command]) => command === 'add' || command === 'commit' || command === 'push')).toBe(false);
  });

  it('Covers: Task 3 records unrecorded provider and commits locally without push or PR', async () => {
    const f = fixture();
    await checkpointComposerRun({ worktree: '/worktree', step: 'explore', state: 'accepted' }, f.deps);
    const record = JSON.parse(f.files.get('.docs/composer-runs/demo.json')!);
    expect(record.steps.explore.provider).toBe('unrecorded');
    expect(f.calls.some(([command]) => command === 'push' || command === 'pr')).toBe(false);
  });

  it('Covers: Task 3 accepts saved-draft artifacts after an intervening commit without reading HEAD', async () => {
    const f = fixture({ dirty: [] });
    f.files.set('.docs/plans/saved.md', '# Saved plan\n');
    f.files.set(
      '.docs/composer-runs/demo.json',
      JSON.stringify({
        schemaVersion: 1,
        slug: 'demo',
        track: 'technical',
        steps: { plan: { state: 'draft', artifacts: ['.docs/plans/saved.md'] } },
        needsReconfirm: [],
        ownerHistory: [],
        notes: {},
      }),
    );

    await checkpointComposerRun({ worktree: '/worktree', step: 'plan', state: 'accepted' }, f.deps);

    const saved = JSON.parse(f.files.get('.docs/composer-runs/demo.json')!);
    expect(saved.steps.plan.artifacts).toEqual([
      expect.objectContaining({ path: '.docs/plans/saved.md', sha256: expect.any(String) }),
    ]);
    expect(f.calls.some(([command]) => command === 'show')).toBe(false);
  });

  it('Covers: Task 3 accepts the union of saved-draft and dirty step artifacts', async () => {
    const f = fixture({ dirty: [' M .docs/plans/dirty.md'] });
    f.files.set('.docs/plans/saved.md', '# Saved plan\n');
    f.files.set('.docs/plans/dirty.md', '# Dirty addition\n');
    f.files.set(
      '.docs/composer-runs/demo.json',
      JSON.stringify({
        schemaVersion: 1,
        slug: 'demo',
        track: 'technical',
        steps: { plan: { state: 'draft', artifacts: ['.docs/plans/saved.md'] } },
        needsReconfirm: [],
        ownerHistory: [],
        notes: {},
      }),
    );

    await checkpointComposerRun({ worktree: '/worktree', step: 'plan', state: 'accepted' }, f.deps);

    const saved = JSON.parse(f.files.get('.docs/composer-runs/demo.json')!);
    expect(saved.steps.plan.artifacts.map((artifact: { path: string }) => artifact.path)).toEqual(
      expect.arrayContaining(['.docs/plans/saved.md', '.docs/plans/dirty.md']),
    );
  });

  // Covers: S1.1
  it('accepts a step artifact that an earlier checkpoint already committed (#3799)', async () => {
    const f = fixture({ dirty: [] });
    f.files.set('.docs/stories/demo.md', '# Stories\n\nStatus: Accepted\n');
    f.files.set('.docs/composer-runs/demo.json', committedRunRecord({}));
    const deps = {
      ...f.deps,
      changeSet: async () => ['.docs/track/demo.md', '.docs/stories/demo.md', '.docs/stories/gone.md'],
    };

    await checkpointComposerRun({ worktree: '/worktree', step: 'stories', state: 'accepted' }, deps);

    const saved = JSON.parse(f.files.get('.docs/composer-runs/demo.json')!);
    expect(saved.steps.stories).toMatchObject({
      state: 'accepted',
      artifacts: [{ path: '.docs/stories/demo.md', sha256: STORIES_SHA256 }],
    });
    expect(f.calls).toContainEqual(['commit', '-m', 'composer checkpoint: demo stories']);
  });

  // Covers: S1.1, S1.4
  it('replaces an approval digest when a committed stories artifact is edited and accepted again', async () => {
    const f = fixture({ dirty: [] });
    f.files.set('.docs/stories/demo.md', '# Stories\n\nStatus: Accepted\n');
    f.files.set('.docs/composer-runs/demo.json', committedRunRecord({}));
    const deps = { ...f.deps, changeSet: async () => ['.docs/stories/demo.md'] };

    await checkpointComposerRun({ worktree: '/worktree', step: 'stories', state: 'accepted' }, deps);
    const first = JSON.parse(f.files.get('.docs/composer-runs/demo.json')!).steps.stories.artifacts[0].sha256;
    f.files.set('.docs/stories/demo.md', '# Stories\n\nStatus: Accepted\n\nEdited\n');

    const result = await checkpointComposerRun({ worktree: '/worktree', step: 'stories', state: 'accepted' }, deps);
    const second = JSON.parse(f.files.get('.docs/composer-runs/demo.json')!).steps.stories.artifacts[0].sha256;

    expect(result).toMatchObject({ state: 'accepted', committed: true });
    expect(second).not.toBe(first);
    expect(f.calls.filter(([command]) => command === 'commit')).toHaveLength(2);
  });

  it('keeps an identical clean retry of an already-recorded committed artifact a no-op (#3799)', async () => {
    const f = fixture({ dirty: [] });
    f.files.set('.docs/stories/demo.md', '# Stories\n\nStatus: Accepted\n');
    const recorded = committedRunRecord({
      stories: {
        state: 'accepted',
        actor: 'machine-owner',
        provider: 'codex',
        at: '2026-11-08T11:00:00.000Z',
        artifacts: [{ path: '.docs/stories/demo.md', sha256: STORIES_SHA256 }],
      },
    });
    f.files.set('.docs/composer-runs/demo.json', recorded);
    const deps = { ...f.deps, changeSet: async () => ['.docs/stories/demo.md'] };

    const result = await checkpointComposerRun({ worktree: '/worktree', step: 'stories', state: 'accepted' }, deps);

    expect(result.committed).toBe(false);
    expect(f.files.get('.docs/composer-runs/demo.json')).toBe(recorded);
    expect(f.calls.some(([command]) => command === 'add' || command === 'commit')).toBe(false);
  });

  it('records a draft acceptance when its historical snapshot still matches', async () => {
    const f = fixture({ dirty: [] });
    f.files.set('.docs/stories/demo.md', '# Stories\n\nStatus: Accepted\n');
    f.files.set(
      '.docs/composer-runs/demo.json',
      JSON.stringify({
        schemaVersion: 1,
        slug: 'demo',
        track: 'technical',
        steps: { stories: { state: 'draft', artifacts: [] } },
        lastAcceptedArtifacts: {
          stories: [{ path: '.docs/stories/demo.md', sha256: STORIES_SHA256 }],
        },
        needsReconfirm: [],
        ownerHistory: [],
        notes: {},
      }),
    );

    const result = await checkpointComposerRun(
      { worktree: '/worktree', step: 'stories', state: 'accepted' },
      { ...f.deps, changeSet: async () => ['.docs/stories/demo.md'] },
    );

    expect(result).toMatchObject({ state: 'accepted', committed: true });
    expect(JSON.parse(f.files.get('.docs/composer-runs/demo.json')!).steps.stories).toMatchObject({
      state: 'accepted',
      artifacts: [{ path: '.docs/stories/demo.md', sha256: STORIES_SHA256 }],
    });
  });

  it('saves a draft for an unreadable artifact without reading it', async () => {
    const f = fixture({ dirty: [' M .docs/stories/unreadable.md'] });
    const fs = {
      ...f.deps.fs,
      readFile: async (path: string) => {
        if (path.endsWith('.docs/stories/unreadable.md')) throw new Error('EACCES');
        return f.deps.fs!.readFile(path);
      },
    };

    await checkpointComposerRun({ worktree: '/worktree', step: 'stories', state: 'draft' }, { ...f.deps, fs });

    expect(JSON.parse(f.files.get('.docs/composer-runs/demo.json')!).steps.stories).toEqual({
      state: 'draft',
      artifacts: ['.docs/stories/unreadable.md'],
    });
  });

  it('removes a deleted artifact from a multi-artifact approval', async () => {
    const f = fixture({ dirty: [] });
    f.files.set('.docs/stories/kept.md', '# Stories\n\nStatus: Accepted\n');
    const gone = createHash('sha256').update('# Deleted\n').digest('hex');
    f.files.set(
      '.docs/composer-runs/demo.json',
      committedRunRecord({
        stories: {
          state: 'accepted',
          actor: 'machine-owner',
          provider: 'codex',
          at: '2026-11-08T11:00:00.000Z',
          artifacts: [
            { path: '.docs/stories/kept.md', sha256: STORIES_SHA256 },
            { path: '.docs/stories/deleted.md', sha256: gone },
          ],
        },
      }),
    );

    await checkpointComposerRun(
      { worktree: '/worktree', step: 'stories', state: 'accepted' },
      { ...f.deps, changeSet: async () => ['.docs/stories/kept.md'] },
    );

    const saved = JSON.parse(f.files.get('.docs/composer-runs/demo.json')!);
    expect(saved.steps.stories.artifacts).toEqual([{ path: '.docs/stories/kept.md', sha256: STORIES_SHA256 }]);
    expect(
      classifyArtifacts(parseRunRecord(f.files.get('.docs/composer-runs/demo.json')!), [
        digestArtifact('.docs/stories/kept.md', Buffer.from('# Stories\n\nStatus: Accepted\n')),
      ]),
    ).toMatchObject({ draft: [], needsReconfirm: [] });
  });

  // Covers: S1.2
  it('publishes an identical accepted retry without changing its saved approval', async () => {
    const f = fixture({ dirty: [] });
    f.files.set('.docs/stories/demo.md', '# Stories\n\nStatus: Accepted\n');
    const recorded = committedRunRecord({
      stories: {
        state: 'accepted',
        actor: 'machine-owner',
        provider: 'codex',
        at: '2026-11-08T11:00:00.000Z',
        artifacts: [{ path: '.docs/stories/demo.md', sha256: STORIES_SHA256 }],
      },
    });
    f.files.set('.docs/composer-runs/demo.json', recorded);
    const publication = {
      push: vi.fn(async () => {}),
      findOpenPullRequest: vi.fn(async () => undefined),
      createDraftPullRequest: vi.fn(async () => ({ url: 'https://example.test/pr/1', body: '' })),
    };

    const result = await checkpointComposerRun(
      { worktree: '/worktree', step: 'stories', state: 'accepted' },
      { ...f.deps, changeSet: async () => ['.docs/stories/demo.md'], publication },
    );

    expect(result).toMatchObject({ committed: false, published: true, prUrl: 'https://example.test/pr/1' });
    expect(f.files.get('.docs/composer-runs/demo.json')).toBe(recorded);
    expect(publication.push).toHaveBeenCalledWith('spec/demo');
  });

  // Covers: S1.3
  it.each([
    ['no record', undefined, []],
    [
      'another accepted step',
      committedRunRecord({
        explore: {
          state: 'accepted',
          actor: 'machine-owner',
          provider: 'codex',
          at: '2026-11-08T11:00:00.000Z',
          artifacts: [],
        },
      }),
      [],
    ],
    [
      'an empty prior approval',
      committedRunRecord({
        stories: {
          state: 'accepted',
          actor: 'machine-owner',
          provider: 'codex',
          at: '2026-11-08T11:00:00.000Z',
          artifacts: [],
        },
      }),
      [],
    ],
    ['unrelated dirty documentation', committedRunRecord({}), [' M .docs/track/demo.md']],
  ])('refuses stories acceptance with %s', async (_caseName, record, dirty) => {
    const f = fixture({ dirty });
    if (record) f.files.set('.docs/composer-runs/demo.json', record);
    const before = new Map(f.files);

    await expect(
      checkpointComposerRun({ worktree: '/worktree', step: 'stories', state: 'accepted' }, f.deps),
    ).rejects.toThrow(/no eligible stories work.*no approval was recorded/);

    expect(f.files).toEqual(before);
    expect(f.events).toEqual([]);
    expect(f.calls.some(([command]) => command === 'add' || command === 'commit' || command === 'push')).toBe(false);
  });

  it('accepts the digest-exempt plan review and permits its clean retry', async () => {
    const fresh = fixture();

    const first = await checkpointComposerRun(
      { worktree: '/worktree', step: 'plan_review', state: 'accepted' },
      fresh.deps,
    );

    expect(first).toMatchObject({ state: 'accepted', committed: true });
    expect(JSON.parse(fresh.files.get('.docs/composer-runs/demo.json')!).steps.plan_review).toMatchObject({
      state: 'accepted',
      artifacts: [],
    });

    const retry = fixture({ dirty: [] });
    retry.files.set('.docs/composer-runs/demo.json', fresh.files.get('.docs/composer-runs/demo.json')!);
    const retried = await checkpointComposerRun(
      { worktree: '/worktree', step: 'plan_review', state: 'accepted' },
      retry.deps,
    );

    expect(retried).toMatchObject({ state: 'accepted', committed: false });
    expect(retry.calls.some(([command]) => command === 'add' || command === 'commit')).toBe(false);
  });

  it('refuses a draft stories record that only names a plan artifact', async () => {
    const f = fixture({ dirty: [] });
    f.files.set('.docs/plans/demo.md', '# Plan\n');
    f.files.set(
      '.docs/composer-runs/demo.json',
      JSON.stringify({
        schemaVersion: 1,
        slug: 'demo',
        track: 'technical',
        steps: { stories: { state: 'draft', artifacts: ['.docs/plans/demo.md'] } },
        needsReconfirm: [],
        ownerHistory: [],
        notes: {},
      }),
    );
    const before = new Map(f.files);

    await expect(
      checkpointComposerRun({ worktree: '/worktree', step: 'stories', state: 'accepted' }, f.deps),
    ).rejects.toThrow(/no eligible stories work.*no approval was recorded/);

    expect(f.files).toEqual(before);
    expect(f.events).toEqual([]);
    expect(f.calls.some(([command]) => command === 'add' || command === 'commit' || command === 'push')).toBe(false);
  });

  // Covers: S1.3
  it('refuses an unreadable current stories artifact before recording acceptance', async () => {
    const f = fixture({ dirty: [] });
    f.files.set('.docs/stories/demo.md', '# Stories\n\nStatus: Accepted\n');
    f.files.set('.docs/composer-runs/demo.json', committedRunRecord({}));
    const fs = {
      ...f.deps.fs,
      readFile: async (path: string) => {
        if (path.endsWith('.docs/stories/demo.md')) {
          const error = new Error('ENOENT is in this path, but it is unreadable') as NodeJS.ErrnoException;
          error.code = 'EACCES';
          throw error;
        }
        return f.deps.fs!.readFile(path);
      },
    };

    await expect(
      checkpointComposerRun(
        { worktree: '/worktree', step: 'stories', state: 'accepted' },
        { ...f.deps, fs, changeSet: async () => ['.docs/stories/demo.md'] },
      ),
    ).rejects.toThrow('.docs/stories/demo.md');

    expect(f.events).toEqual([]);
    expect(f.calls.some(([command]) => command === 'add' || command === 'commit' || command === 'push')).toBe(false);
  });

  // Covers: task:2
  it('retries remote publication for an unchanged recorded checkpoint without another commit', async () => {
    const f = fixture({ dirty: [] });
    const pushed = vi.fn(async () => {});
    const created = vi.fn(async () => ({ url: 'https://github.com/acme/demo/pull/8', body: '' }));
    const track = '.docs/track/demo.md';
    f.files.set(
      '.docs/composer-runs/demo.json',
      committedRunRecord({
        explore: {
          state: 'accepted',
          actor: 'machine-owner',
          provider: 'codex',
          at: '2026-11-08T11:00:00.000Z',
          artifacts: [digestArtifact(track, Buffer.from(f.files.get(track)!))],
        },
      }),
    );
    const result = await checkpointComposerRun(
      { worktree: '/worktree', step: 'explore', state: 'accepted' },
      {
        ...f.deps,
        publication: {
          push: pushed,
          findOpenPullRequest: async () => undefined,
          createDraftPullRequest: created,
        },
      },
    );
    expect(result).toMatchObject({ committed: false, published: true, prUrl: 'https://github.com/acme/demo/pull/8' });
    expect(pushed).toHaveBeenCalledWith('spec/demo');
    expect(created).toHaveBeenCalledOnce();
    expect(f.calls.some(([command]) => command === 'commit')).toBe(false);
  });

  // Covers: task:2
  it('finishes a clean retry after draft creation failed without duplicating its commit or draft', async () => {
    const dirty = ['?? .docs/track/demo.md'];
    const f = fixture({ dirty });
    let attempts = 0;
    const created = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('draft creation refused');
      return { url: 'https://github.com/acme/demo/pull/8', body: '' };
    });
    const deps = {
      ...f.deps,
      publication: {
        push: async () => {},
        findOpenPullRequest: async () => undefined,
        createDraftPullRequest: created,
      },
    };
    await expect(
      checkpointComposerRun({ worktree: '/worktree', step: 'explore', state: 'accepted' }, deps),
    ).rejects.toThrow(/draft creation refused/);
    dirty.length = 0;
    await expect(
      checkpointComposerRun({ worktree: '/worktree', step: 'explore', state: 'accepted' }, deps),
    ).resolves.toMatchObject({
      committed: false,
      published: true,
      prUrl: 'https://github.com/acme/demo/pull/8',
    });
    expect(created).toHaveBeenCalledTimes(2);
    expect(f.calls.filter(([command]) => command === 'commit')).toHaveLength(1);
  });

  // Covers: task:2
  it('finishes a clean retry after push failed without duplicating its commit or draft', async () => {
    const dirty = ['?? .docs/track/demo.md'];
    const f = fixture({ dirty });
    let pushes = 0;
    const created = vi.fn(async () => ({ url: 'https://github.com/acme/demo/pull/8', body: '' }));
    const deps = {
      ...f.deps,
      publication: {
        push: async () => {
          pushes += 1;
          if (pushes === 1) throw new Error('remote rejected');
        },
        findOpenPullRequest: async () => undefined,
        createDraftPullRequest: created,
      },
    };
    await expect(
      checkpointComposerRun({ worktree: '/worktree', step: 'explore', state: 'accepted' }, deps),
    ).rejects.toThrow(/remote rejected/);
    dirty.length = 0;
    await expect(
      checkpointComposerRun({ worktree: '/worktree', step: 'explore', state: 'accepted' }, deps),
    ).resolves.toMatchObject({
      committed: false,
      published: true,
      prUrl: 'https://github.com/acme/demo/pull/8',
    });
    expect(pushes).toBe(2);
    expect(created).toHaveBeenCalledOnce();
    expect(f.calls.filter(([command]) => command === 'commit')).toHaveLength(1);
  });
});
