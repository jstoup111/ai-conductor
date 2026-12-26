// Covers: task:4
import { describe, expect, it } from 'vitest';

import {
  advanceReviewAdmission,
  parseReviewAdmission,
  readReviewAdmission,
  reviewInputDigest,
} from '../../src/engine/review-admission.js';
import type { GitRunner } from '../../src/engine/rebase.js';

const initialRecord = JSON.stringify({
  version: 1,
  slug: 'demo',
  entries: {
    flat: {
      scope: { kind: 'flat' },
      gates: {
        prd_audit: {
          generation: 4,
          planIdentity: 'plan',
          expected: {
            history: { kind: 'digest', value: reviewInputDigest('lap-4') },
            repair: { kind: 'digest', value: reviewInputDigest('pending-repair') },
          },
          attempt: { ordinal: 4, lineage: [] },
        },
        architecture_review_as_built: {
          generation: 7,
          planIdentity: 'plan',
          expected: {
            findings: { kind: 'digest', value: reviewInputDigest('open-route') },
            budget: { kind: 'digest', value: reviewInputDigest('2/3') },
          },
          attempt: { ordinal: 7, lineage: [] },
        },
      },
    },
  },
});

function reader(serialized = initialRecord): GitRunner {
  return async (args) => {
    if (args[0] === 'rev-parse') return { exitCode: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
    if (args[0] === 'cat-file') return { exitCode: 0, stdout: serialized, stderr: '' };
    return { exitCode: 1, stdout: '', stderr: '' };
  };
}

describe('review enforcement admission', () => {
  it('records a repaired gate while retaining its sibling route and budget obligations', async () => {
    const before = await readReviewAdmission('/unused', 'demo', { git: reader() });
    expect(before.kind).toBe('record');
    if (before.kind !== 'record') return;

    let written = '';
    const git: GitRunner = async (args, options) => {
      if (args[0] === 'hash-object') {
        written = String(options?.input);
        return { exitCode: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' };
      }
      if (args[0] === 'update-ref') return { exitCode: 0, stdout: '', stderr: '' };
      return reader()(args, options);
    };

    await expect(
      advanceReviewAdmission(
        '/unused',
        before,
        { kind: 'flat' },
        'prd_audit',
        4,
        {
          history: { kind: 'digest', value: reviewInputDigest('lap-5') },
          repair: { kind: 'absent' },
        },
        { git },
      ),
    ).resolves.toEqual({ kind: 'updated' });

    const committed = parseReviewAdmission(written, 'demo')!;
    expect(committed.entries.flat!.gates.prd_audit).toMatchObject({ generation: 5 });
    expect(committed.entries.flat!.gates.architecture_review_as_built).toEqual(
      before.record.entries.flat!.gates.architecture_review_as_built,
    );
  });

  it('refuses a stale concurrent transition without replacing the winning authority', async () => {
    const before = await readReviewAdmission('/unused', 'demo', { git: reader() });
    expect(before.kind).toBe('record');
    if (before.kind !== 'record') return;

    const winning = JSON.stringify({ ...before.record, entries: before.record.entries });
    const git: GitRunner = async (args, options) => {
      if (args[0] === 'hash-object') return { exitCode: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' };
      if (args[0] === 'update-ref') return { exitCode: 1, stdout: '', stderr: 'reference changed' };
      if (args[0] === 'rev-parse') return { exitCode: 0, stdout: `${'c'.repeat(40)}\n`, stderr: '' };
      if (args[0] === 'cat-file') return { exitCode: 0, stdout: winning, stderr: '' };
      return reader()(args, options);
    };

    await expect(
      advanceReviewAdmission(
        '/unused',
        before,
        { kind: 'flat' },
        'prd_audit',
        4,
        { history: { kind: 'digest', value: reviewInputDigest('lap-5') } },
        { git },
      ),
    ).resolves.toEqual({ kind: 'cas-failed' });
    await expect(readReviewAdmission('/unused', 'demo', { git })).resolves.toMatchObject({
      kind: 'record',
      blob: 'c'.repeat(40),
      record: before.record,
    });
  });
});
