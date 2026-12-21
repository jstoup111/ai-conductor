// Covers: S5.1
import { describe, expect, it } from 'vitest';

import { resolveBuildCommandScope } from '../../src/engine/build-command-scope.js';

describe('build command scope', () => {
  it('Resolve feature scope', async () => {
    const calls: string[][] = [];
    const git = async (args: string[]) => {
      calls.push(args);
      if (args[0] === 'symbolic-ref') return { exitCode: 0, stdout: 'refs/remotes/origin/main\n', stderr: '' };
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: 'abc1234\n', stderr: '' };
      if (args[0] === 'diff') return { exitCode: 0, stdout: 'src/a.ts\0nested/file.ts\0', stderr: '' };
      return { exitCode: 1, stdout: '', stderr: '' };
    };

    await expect(resolveBuildCommandScope(git)).resolves.toEqual({
      base: 'abc1234', paths: ['src/a.ts', 'nested/file.ts'],
    });
    expect(calls).toContainEqual(['diff', '--name-only', '-z', '--diff-filter=ACMRT', 'abc1234', 'HEAD']);
  });
});
