// Covers: task:7
import { beforeEach, describe, expect, it, vi } from 'vitest';

const seams = vi.hoisted(() => ({
  deferredLeafWork: vi.fn(),
  guardPublishedStackWrite: vi.fn(),
  hasDurableChildState: vi.fn(),
}));

vi.mock('../../src/engine/child-cursor.js', () => ({
  hasDurableChildState: seams.hasDurableChildState,
}));
vi.mock('../../src/engine/routing/round-admission.js', () => ({
  deferredLeafWork: seams.deferredLeafWork,
}));
vi.mock('../../src/engine/stack-tip-guard.js', () => ({
  guardPublishedStackWrite: seams.guardPublishedStackWrite,
}));

import { executeRemoteGit } from '../../src/engine/remote-git-operations.js';
import type { GithubMutationExecutionContext } from '../../src/engine/tracker-client.js';

function mutation(): GithubMutationExecutionContext {
  return {
    provenance: {
      repository: 'acme/repo',
      defaultBranch: 'main',
      specBranch: 'spec/demo',
      featureMarker: '.docs/specs/demo.md',
      publication: 'initial',
    },
    dependencies: {
      resolveMachineOwner: async () => ({ resolved: true, id: 'alice' }),
      provenanceDiscovery: {
        readCommittedRecords: async () => [{ path: '.docs/specs/demo.md', content: 'Owner: alice\n' }],
      },
    },
  };
}

const config = async () => ({ stdout: 'git@github.com:acme/repo.git\n' });

describe('deferred routed leaf publication guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('blocks a durable leaf with deferred work before remote write and leaves flat publication unguarded', async () => {
    const remoteWrite = vi.fn(async () => ({ stdout: '' }));
    seams.hasDurableChildState.mockResolvedValue(true);
    seams.guardPublishedStackWrite.mockResolvedValue({ kind: 'not-published-stack' });
    seams.deferredLeafWork.mockResolvedValue({
      kind: 'deferred',
      roundId: 'round-1',
      host: 3,
      owner: 1,
      base: 'a'.repeat(40),
      tip: 'b'.repeat(40),
    });

    await expect(
      executeRemoteGit(['push', 'origin', 'HEAD:refs/heads/feat/daemon-demo'], {
        cwd: '/fixture',
        config,
        runRemoteGit: remoteWrite,
        mutation: mutation(),
      }),
    ).resolves.toMatchObject({
      kind: 'refused',
      reason: 'deferred-leaf-placement',
      members: [{ position: 3 }],
      deferred: expect.objectContaining({
        roundId: 'round-1',
        host: 3,
        owner: 1,
        base: 'a'.repeat(40),
        tip: 'b'.repeat(40),
      }),
    });
    expect(remoteWrite).not.toHaveBeenCalled();

    seams.deferredLeafWork.mockClear();
    await expect(
      executeRemoteGit(['push', 'origin', 'HEAD:refs/heads/topic'], {
        cwd: '/fixture',
        config,
        runRemoteGit: remoteWrite,
        mutation: mutation(),
      }),
    ).resolves.toMatchObject({ kind: 'executed' });
    expect(seams.deferredLeafWork).not.toHaveBeenCalled();
    expect(remoteWrite).toHaveBeenCalledExactlyOnceWith(['push', 'origin', 'HEAD:refs/heads/topic'], {
      cwd: '/fixture',
      credential: 'write',
      endpoint: 'ssh',
    });
  });

  // Covers: task:rem-prd-audit-R7.3
  it('refuses an unreadable routed round before any publication effect', async () => {
    const remoteWrite = vi.fn(async () => ({ stdout: '' }));
    seams.hasDurableChildState.mockResolvedValue(true);
    seams.guardPublishedStackWrite.mockResolvedValue({ kind: 'not-published-stack' });
    seams.deferredLeafWork.mockResolvedValue({ kind: 'unreadable', roundId: 'round-1' });

    await expect(
      executeRemoteGit(['push', 'origin', 'HEAD:refs/heads/feat/daemon-demo'], {
        cwd: '/fixture',
        config,
        runRemoteGit: remoteWrite,
        mutation: mutation(),
      }),
    ).resolves.toMatchObject({
      kind: 'refused',
      reason: 'unreadable-route-record',
      members: [],
      unreadable: { roundId: 'round-1' },
    });

    expect(remoteWrite).not.toHaveBeenCalled();
  });

  it('blocks active leaf work before any remote write and retains its admission identity', async () => {
    const remoteWrite = vi.fn(async () => ({ stdout: '' }));
    seams.hasDurableChildState.mockResolvedValue(true);
    seams.guardPublishedStackWrite.mockResolvedValue({ kind: 'not-published-stack' });
    seams.deferredLeafWork.mockResolvedValue({
      kind: 'active',
      roundId: 'round-2',
      host: 3,
      owner: 1,
      base: 'a'.repeat(40),
    });

    await expect(
      executeRemoteGit(['push', 'origin', 'HEAD:refs/heads/feat/daemon-demo'], {
        cwd: '/fixture',
        config,
        runRemoteGit: remoteWrite,
        mutation: mutation(),
      }),
    ).resolves.toMatchObject({
      kind: 'refused',
      reason: 'active-leaf-work',
      members: [{ position: 3 }],
      active: { roundId: 'round-2', host: 3, owner: 1, base: 'a'.repeat(40) },
    });
    expect(remoteWrite).not.toHaveBeenCalled();
  });
});
