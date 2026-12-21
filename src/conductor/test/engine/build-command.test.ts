import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  claimBuildCommandGuard,
  inspectBuildCommandGuard,
  releaseBuildCommandGuard,
  retainedBuildCommandGuardReason,
} from '../../src/engine/build-command-guard.js';
import { commitUncommittedBuildWork } from '../../src/engine/build-work-commit.js';

const roots: string[] = [];

async function guardPath() {
  const root = await mkdtemp(join(tmpdir(), 'build-command-guard-'));
  roots.push(root);
  return join(root, 'git', 'ai-conductor-build-command-guard.json');
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('build command guard', () => {
  // Covers: S6.2
  it('Protect interrupted output: grants exclusive ownership and preserves a retained writer for recovery', async () => {
    const path = await guardPath();
    const first = await claimBuildCommandGuard(path, {
      owner: 'owner-a', command: 'format', branch: 'feat/example', child: 1,
    });
    expect(first.kind).toBe('retained');

    const second = await claimBuildCommandGuard(path, {
      owner: 'owner-b', command: 'format', branch: 'feat/example', child: 1,
    });
    expect(second).toMatchObject({ kind: 'retained', record: { owner: 'owner-a' } });
    expect(retainedBuildCommandGuardReason(second)).toContain('owner-a');
    await expect(inspectBuildCommandGuard(path)).resolves.toMatchObject({ kind: 'retained', record: { command: 'format' } });
  });

  // Covers: S6.2
  it('refuses a different owner release and only clears the exact owner record', async () => {
    const path = await guardPath();
    await claimBuildCommandGuard(path, { owner: 'owner-a', command: 'format', branch: 'feat/example' });

    await expect(releaseBuildCommandGuard(path, 'owner-b')).resolves.toMatchObject({ kind: 'malformed' });
    await expect(inspectBuildCommandGuard(path)).resolves.toMatchObject({ kind: 'retained', record: { owner: 'owner-a' } });
    await expect(releaseBuildCommandGuard(path, 'owner-a')).resolves.toEqual({ kind: 'absent' });
  });

  // Covers: S6.2
  it('Protect interrupted output: blocks settled-work staging while interrupted ownership is retained', async () => {
    const path = await guardPath();
    await claimBuildCommandGuard(path, { owner: 'interrupted', command: 'format', branch: 'feat/example' });
    const calls: string[][] = [];
    const result = await commitUncommittedBuildWork({
      projectRoot: join(path, '..', '..'),
      paths: ['src/changed.ts'],
      attempt: 1,
      git: async (args) => {
        calls.push(args);
        if (args.join(' ') === 'rev-parse --git-path ai-conductor-build-command-guard.json') {
          return { stdout: path };
        }
        return { stdout: '' };
      },
    });

    expect(result).toMatchObject({ kind: 'failed' });
    expect(result.kind === 'failed' && result.reason).toContain('retained command writer');
    expect(calls).not.toContainEqual(['add', '--', 'src/changed.ts']);
    await expect(inspectBuildCommandGuard(path)).resolves.toMatchObject({ kind: 'retained' });
  });
});
