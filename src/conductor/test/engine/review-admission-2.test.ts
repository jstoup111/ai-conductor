// Covers: task:2
import { describe, expect, it } from 'vitest';

import { readReviewAdmission, reviewAdmissionRefFor, seedFirstUseReviewAdmission } from '../../src/engine/review-admission.js';
import type { GitRunner } from '../../src/engine/rebase.js';

const sha = (letter: string): string => letter.repeat(40);

function fakeGit(): GitRunner {
  const refs = new Map<string, { blob: string; content: string }>();
  const objects = new Map<string, string>();
  let sequence = 0;
  return async (args, options) => {
    if (args[0] === 'rev-parse') {
      const entry = refs.get(args.at(-1)!);
      return entry ? { exitCode: 0, stdout: `${entry.blob}\n`, stderr: '' } : { exitCode: 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'cat-file') {
      const content = objects.get(args.at(-1)!);
      return content === undefined ? { exitCode: 1, stdout: '', stderr: '' } : { exitCode: 0, stdout: content, stderr: '' };
    }
    if (args[0] === 'hash-object') {
      const blob = sha(String(++sequence));
      objects.set(blob, options?.input ?? '');
      return { exitCode: 0, stdout: `${blob}\n`, stderr: '' };
    }
    if (args[0] === 'update-ref') {
      const update = (options?.input ?? '').split('\n').find((line) => line.startsWith('update '));
      const [, ref, next, old] = update?.split(' ') ?? [];
      if (!ref || !next || !old || (refs.get(ref)?.blob ?? sha('0')) !== old) return { exitCode: 1, stdout: '', stderr: '' };
      const content = objects.get(next);
      if (content === undefined) return { exitCode: 1, stdout: '', stderr: '' };
      refs.set(ref, { blob: next, content });
      return { exitCode: 0, stdout: '', stderr: '' };
    }
    return { exitCode: 1, stdout: '', stderr: 'unexpected command' };
  };
}

describe('proven first-use review admission', () => {
  it('does not treat an existing branch with missing local records as first use', async () => {
    const git = fakeGit();
    await expect(
      seedFirstUseReviewAdmission('/unused', {
        slug: 'demo', scope: { kind: 'flat' }, planIdentity: 'plan-1', provenCreated: false,
      }, { git }),
    ).resolves.toBe('refused');
    await expect(readReviewAdmission('/unused', 'demo', { git })).resolves.toEqual({ kind: 'absent' });
  });

  it('mints independent empty-context grants only after the worktree lifecycle proves creation', async () => {
    const git = fakeGit();
    const input = { slug: 'demo', scope: { kind: 'flat' as const }, planIdentity: 'plan-1' };
    await expect(seedFirstUseReviewAdmission('/unused', { ...input, provenCreated: true }, { git })).resolves.toBe('seeded');
    const stored = await readReviewAdmission('/unused', 'demo', { git });
    if (stored.kind !== 'record') throw new Error(`expected authority at ${reviewAdmissionRefFor('demo')}`);
    expect(stored.record.entries.flat?.gates.prd_audit?.expected).toEqual({ history: { kind: 'absent' } });
    expect(stored.record.entries.flat?.gates.architecture_review_as_built?.expected).toEqual({ findings: { kind: 'absent' } });
  });
});
