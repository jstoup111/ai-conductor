import { describe, expect, it } from 'vitest';

import { classifyRuntimeCommitGuardDestination } from '../../src/engine/runtime-commit-guard.js';

describe('runtime commit guard destinations', () => {
  // Covers: task:6
  it('keeps inherited, checkout-relative, and absolute project destinations distinct', () => {
    const inherited = classifyRuntimeCommitGuardDestination({
      commonGitDir: '/repos/example/.git',
      explicitScope: 'inherited',
      effectiveHooksPath: '',
      worktree: { checkoutRoot: '/repos/example', gitDir: '/repos/example/.git' },
    });
    const relative = classifyRuntimeCommitGuardDestination({
      commonGitDir: '/repos/example/.git',
      explicitScope: 'worktree',
      effectiveHooksPath: 'project hooks',
      worktree: { checkoutRoot: '/repos/example linked', gitDir: '/repos/example/.git/worktrees/linked' },
    });
    const absolute = classifyRuntimeCommitGuardDestination({
      commonGitDir: '/repos/example/.git',
      explicitScope: 'worktree',
      effectiveHooksPath: '/opt/project hooks',
      worktree: { checkoutRoot: '/repos/example', gitDir: '/repos/example/.git' },
    });

    expect(inherited).toEqual({
      kind: 'ordinary',
      scope: 'inherited',
      hooksPath: '/repos/example/.git/hooks',
      originalHooksPath: '/repos/example/.git/hooks',
    });
    expect(relative).toEqual({
      kind: 'ordinary',
      scope: 'worktree',
      hooksPath: '/repos/example linked/project hooks',
      originalHooksPath: '/repos/example linked/project hooks',
    });
    expect(absolute).toEqual({
      kind: 'ordinary',
      scope: 'worktree',
      hooksPath: '/opt/project hooks',
      originalHooksPath: '/opt/project hooks',
    });
  });

  // Covers: task:6
  it('resolves an owned wrapper back to its original destination while an arbitrary git-hooks directory stays ordinary', () => {
    const destination = classifyRuntimeCommitGuardDestination({
      commonGitDir: '/repos/example/.git',
      explicitScope: 'inherited',
      effectiveHooksPath: '/repos/example/.git/ai-conductor/git-hooks',
      worktree: { checkoutRoot: '/repos/example', gitDir: '/repos/example/.git' },
      ownedInstallation: {
        hooksPath: '/repos/example/.git/ai-conductor/git-hooks',
        kind: 'ordinary',
        originalHooksPath: '../custom hooks',
      },
    });

    expect(destination).toEqual({
      kind: 'ordinary',
      scope: 'inherited',
      hooksPath: '/repos/custom hooks',
      originalHooksPath: '/repos/custom hooks',
    });

    expect(
      classifyRuntimeCommitGuardDestination({
        commonGitDir: '/repos/example/.git',
        explicitScope: 'inherited',
        effectiveHooksPath: '/repos/example/custom/git-hooks',
        worktree: { checkoutRoot: '/repos/example', gitDir: '/repos/example/.git' },
      }),
    ).toEqual({
      kind: 'ordinary',
      scope: 'inherited',
      hooksPath: '/repos/example/custom/git-hooks',
      originalHooksPath: '/repos/example/custom/git-hooks',
    });
  });

  // Covers: task:6
  it('recognizes a prepared installation only when ownership is positively verified', () => {
    const unverified = classifyRuntimeCommitGuardDestination({
      commonGitDir: '/repos/example/.git',
      explicitScope: 'worktree',
      effectiveHooksPath: '/repos/example/.pipeline/git-hooks',
      worktree: { checkoutRoot: '/repos/example', gitDir: '/repos/example/.git' },
    });
    const prepared = classifyRuntimeCommitGuardDestination({
      commonGitDir: '/repos/example/.git',
      explicitScope: 'worktree',
      effectiveHooksPath: '/repos/example/.pipeline/git-hooks',
      worktree: { checkoutRoot: '/repos/example', gitDir: '/repos/example/.git' },
      ownedInstallation: {
        hooksPath: '/repos/example/.pipeline/git-hooks',
        kind: 'prepared',
        originalHooksPath: null,
      },
    });

    expect(unverified.kind).toBe('ordinary');
    expect(prepared).toEqual({
      kind: 'prepared',
      scope: 'worktree',
      hooksPath: '/repos/example/.pipeline/git-hooks',
      originalHooksPath: null,
    });
  });
});
