// Covers: task:1
import { describe, expect, it } from 'vitest';

import {
  readReviewAdmission,
  reviewAdmissionRefFor,
  writeReviewAdmission,
  type ReviewAdmissionRecord,
} from '../../src/engine/review-admission.js';
import type { GitRunner } from '../../src/engine/rebase.js';

const sha = (letter: string): string => letter.repeat(40);

const record: ReviewAdmissionRecord = {
  version: 1,
  slug: 'demo',
  entries: {
    flat: {
      scope: { kind: 'flat' },
      gates: {
        prd_audit: {
          generation: 1,
          planIdentity: 'plan-1',
          expected: { history: { kind: 'digest', value: 'history-1' }, ledger: { kind: 'absent' } },
          attempt: { ordinal: 1, lineage: [] },
        },
      },
    },
    'child:c1': {
      scope: { kind: 'child', child: 'c1' },
      gates: {
        architecture_review_as_built: {
          generation: 2,
          planIdentity: 'plan-1',
          expected: { findings: { kind: 'digest', value: 'finding-1' } },
          attempt: { ordinal: 2, lineage: [{ generation: 1, reason: 'restart' }] },
        },
      },
    },
  },
};

function fakeGit(initial: Record<string, { blob: string; content: string }> = {}): GitRunner {
  const refs = new Map(Object.entries(initial));
  let sequence = 0;
  return async (args, options) => {
    if (args[0] === 'rev-parse') {
      const entry = refs.get(args.at(-1)!);
      return entry ? { exitCode: 0, stdout: `${entry.blob}\n`, stderr: '' } : { exitCode: 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'cat-file') {
      for (const entry of refs.values())
        if (entry.blob === args.at(-1)) return { exitCode: 0, stdout: entry.content, stderr: '' };
      return { exitCode: 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'hash-object') {
      sequence += 1;
      return { exitCode: 0, stdout: `${sha(String(sequence % 10))}\n`, stderr: '' };
    }
    if (args[0] === 'update-ref' && args[1] === '--stdin') {
      const lines = (options?.input ?? '').trim().split('\n');
      const update = lines.find((line) => line.startsWith('update '));
      if (!update) return { exitCode: 1, stdout: '', stderr: 'missing update' };
      const [, ref, next, old] = update.split(' ');
      const actual = refs.get(ref!);
      if ((actual?.blob ?? sha('0')) !== old) return { exitCode: 1, stdout: '', stderr: 'stale' };
      refs.set(ref!, { blob: next!, content: options?.input ?? '' });
      return { exitCode: 0, stdout: '', stderr: '' };
    }
    return { exitCode: 1, stdout: '', stderr: 'unexpected command' };
  };
}

describe('review admission ref authority', () => {
  it('treats invalid versions, duplicate scopes, and foreign identities as unavailable', async () => {
    const ref = reviewAdmissionRefFor('demo');
    for (const malformed of [
      { ...record, version: 2 },
      { ...record, entries: { a: record.entries.flat, b: record.entries.flat } },
      { ...record, slug: 'foreign' },
    ]) {
      const git = fakeGit({ [ref]: { blob: sha('a'), content: JSON.stringify(malformed) } });
      await expect(readReviewAdmission('/unused', 'demo', { git })).resolves.toEqual({ kind: 'unavailable' });
    }
  });

  it('uses one compare-and-swap transaction so a stale writer cannot erase a sibling winner', async () => {
    const ref = reviewAdmissionRefFor('demo');
    const git = fakeGit({ [ref]: { blob: sha('a'), content: JSON.stringify(record) } });
    const current = await readReviewAdmission('/unused', 'demo', { git });
    if (current.kind !== 'record') throw new Error('expected readable admission record');

    const siblingWinner: ReviewAdmissionRecord = {
      ...record,
      entries: {
        ...record.entries,
        'child:c2': { scope: { kind: 'child', child: 'c2' }, gates: {} },
      },
    };
    expect((await writeReviewAdmission('/unused', current, siblingWinner, { git })).kind).toBe('updated');

    const staleWriter: ReviewAdmissionRecord = {
      ...record,
      entries: { ...record.entries, flat: { ...record.entries.flat!, gates: {} } },
    };
    await expect(writeReviewAdmission('/unused', current, staleWriter, { git })).resolves.toEqual({
      kind: 'cas-failed',
    });
  });
});
