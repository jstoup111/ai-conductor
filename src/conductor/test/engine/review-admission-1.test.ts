// Covers: task:1
import { describe, expect, it } from 'vitest';

import {
  readReviewAdmission,
  reviewAdmissionRefFor,
  writeReviewAdmission,
  type ReviewAdmissionGate,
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
        architecture_review_as_built: {
          generation: 1,
          planIdentity: 'plan-1',
          expected: { findings: { kind: 'digest', value: 'findings-1' } },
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
  const objects = new Map<string, string>();
  for (const entry of refs.values()) objects.set(entry.blob, entry.content);
  let sequence = 0;
  return async (args, options) => {
    if (args[0] === 'rev-parse') {
      const entry = refs.get(args.at(-1)!);
      return entry ? { exitCode: 0, stdout: `${entry.blob}\n`, stderr: '' } : { exitCode: 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'cat-file') {
      const content = objects.get(args.at(-1)!);
      if (content !== undefined) return { exitCode: 0, stdout: content, stderr: '' };
      return { exitCode: 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'hash-object') {
      sequence += 1;
      const blob = sha(String(sequence % 10));
      objects.set(blob, options?.input ?? '');
      return { exitCode: 0, stdout: `${blob}\n`, stderr: '' };
    }
    if (args[0] === 'update-ref' && args[1] === '--stdin') {
      const lines = (options?.input ?? '').trim().split('\n');
      const update = lines.find((line) => line.startsWith('update '));
      if (!update) return { exitCode: 1, stdout: '', stderr: 'missing update' };
      const [, ref, next, old] = update.split(' ');
      const actual = refs.get(ref!);
      if ((actual?.blob ?? sha('0')) !== old) return { exitCode: 1, stdout: '', stderr: 'stale' };
      const content = objects.get(next!);
      if (content === undefined) return { exitCode: 1, stdout: '', stderr: 'unknown object' };
      refs.set(ref!, { blob: next!, content });
      return { exitCode: 0, stdout: '', stderr: '' };
    }
    return { exitCode: 1, stdout: '', stderr: 'unexpected command' };
  };
}

describe('review admission ref authority', () => {
  it('treats invalid versions, duplicate scopes, malformed containers and foreign identities as unavailable', async () => {
    const ref = reviewAdmissionRefFor('demo');
    for (const malformed of [
      { ...record, version: 2 },
      { ...record, entries: { a: record.entries.flat, b: record.entries.flat } },
      { ...record, slug: 'foreign' },
      { ...record, unrecognized: true },
      { ...record, entries: { flat: { ...record.entries.flat, unrecognized: true } } },
      { ...record, entries: { flat: { ...record.entries.flat, scope: { kind: 'flat', child: 'c1' } } } },
      {
        ...record,
        entries: {
          flat: {
            ...record.entries.flat,
            gates: { prd_audit: { ...record.entries.flat!.gates.prd_audit!, unrecognized: true } },
          },
        },
      },
      {
        ...record,
        entries: {
          flat: {
            ...record.entries.flat,
            gates: { prd_audit: { ...record.entries.flat!.gates.prd_audit!, expected: [{ kind: 'absent' }] } },
          },
        },
      },
      {
        ...record,
        entries: {
          flat: {
            ...record.entries.flat,
            gates: {
              prd_audit: {
                ...record.entries.flat!.gates.prd_audit!,
                expected: { history: { kind: 'absent', value: 'contradiction' } },
              },
            },
          },
        },
      },
      {
        ...record,
        entries: {
          flat: {
            ...record.entries.flat,
            gates: {
              prd_audit: {
                ...record.entries.flat!.gates.prd_audit!,
                attempt: { ordinal: 1, lineage: [], unrecognized: true },
              },
            },
          },
        },
      },
      {
        ...record,
        entries: {
          flat: {
            ...record.entries.flat,
            gates: {
              prd_audit: {
                ...record.entries.flat!.gates.prd_audit!,
                attempt: { ordinal: 1, lineage: [{ generation: 1, reason: 'restart', unrecognized: true }] },
              },
            },
          },
        },
      },
      {
        ...record,
        entries: {
          flat: {
            ...record.entries.flat,
            gates: { prd_audit: { ...record.entries.flat!.gates.prd_audit!, generation: Number.MAX_SAFE_INTEGER + 1 } },
          },
        },
      },
      {
        ...record,
        entries: {
          flat: {
            ...record.entries.flat,
            gates: {
              prd_audit: {
                ...record.entries.flat!.gates.prd_audit!,
                attempt: { ordinal: Number.MAX_SAFE_INTEGER + 1, lineage: [] },
              },
            },
          },
        },
      },
    ]) {
      const git = fakeGit({ [ref]: { blob: sha('a'), content: JSON.stringify(malformed) } });
      await expect(readReviewAdmission('/unused', 'demo', { git })).resolves.toEqual({ kind: 'unavailable' });
    }
  });

  it('updates only one gate and preserves sibling entries after a successful compare-and-swap', async () => {
    const ref = reviewAdmissionRefFor('demo');
    const git = fakeGit({ [ref]: { blob: sha('a'), content: JSON.stringify(record) } });
    const current = await readReviewAdmission('/unused', 'demo', { git });
    if (current.kind !== 'record') throw new Error('expected readable admission record');

    const nextGate: ReviewAdmissionGate = { ...record.entries.flat!.gates.prd_audit!, generation: 2 };
    expect(
      (await writeReviewAdmission('/unused', current, { kind: 'flat' }, 'prd_audit', nextGate, { git })).kind,
    ).toBe('updated');
    const after = await readReviewAdmission('/unused', 'demo', { git });
    if (after.kind !== 'record') throw new Error('expected readable admission after write');
    expect(after.record.entries['child:c1']).toEqual(record.entries['child:c1']);
    expect(after.record.entries.flat!.gates.prd_audit!.generation).toBe(2);
    expect(after.record.entries.flat!.gates.architecture_review_as_built).toEqual(
      record.entries.flat!.gates.architecture_review_as_built,
    );

    await expect(
      writeReviewAdmission('/unused', current, { kind: 'flat' }, 'prd_audit', nextGate, { git }),
    ).resolves.toEqual({
      kind: 'cas-failed',
    });
  });
});
