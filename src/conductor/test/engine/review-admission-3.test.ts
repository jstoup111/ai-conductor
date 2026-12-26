// Covers: task:3, task:4
import { describe, expect, it } from 'vitest';

import {
  advanceReviewAdmission,
  parseReviewAdmission,
  readReviewAdmission,
  reviewInputDigest,
  verifyReviewAdmissionInputs,
} from '../../src/engine/review-admission.js';
import type { GitRunner } from '../../src/engine/rebase.js';

const bytes = '{"version":1,"laps":[]}\n';
const record = () =>
  parseReviewAdmission(
    JSON.stringify({
      version: 1,
      slug: 'demo',
      entries: {
        flat: {
          scope: { kind: 'flat' },
          gates: {
            prd_audit: {
              generation: 2,
              planIdentity: 'plan',
              expected: {
                history: { kind: 'digest', value: reviewInputDigest(bytes) },
                latestVerdict: { kind: 'digest', value: reviewInputDigest('later pass') },
                obligations: { kind: 'digest', value: reviewInputDigest('open route') },
              },
              attempt: { ordinal: 2, lineage: [] },
            },
          },
        },
      },
    }),
    'demo',
  )!;

describe('review evidence admission', () => {
  it('requires every committed reviewer and enforcement input, without replacing a missing lap from a later value', () => {
    const admitted = { kind: 'record' as const, slug: 'demo', blob: 'a'.repeat(40) as never, record: record() };
    expect(
      verifyReviewAdmissionInputs(admitted, { kind: 'flat' }, 'prd_audit', {
        history: { kind: 'present', bytes },
        latestVerdict: { kind: 'present', bytes: 'later pass' },
        obligations: { kind: 'present', bytes: 'open route' },
      }),
    ).toEqual({ kind: 'admitted', generation: 2 });
    // A current PASS is useful evidence, but cannot reconstruct the missing
    // committed lap that made that verdict possible.
    expect(
      verifyReviewAdmissionInputs(admitted, { kind: 'flat' }, 'prd_audit', {
        latestVerdict: { kind: 'present', bytes: 'later pass' },
        obligations: { kind: 'present', bytes: 'open route' },
      }),
    ).toEqual({ kind: 'unavailable', source: 'history', cause: 'missing' });
    expect(
      verifyReviewAdmissionInputs(admitted, { kind: 'flat' }, 'prd_audit', {
        history: { kind: 'present', bytes },
        latestVerdict: { kind: 'present', bytes: 'later pass' },
        obligations: { kind: 'present', bytes: 'cleared' },
      }),
    ).toEqual({ kind: 'unavailable', source: 'obligations', cause: 'changed' });
  });

  it('advances a disposition and repair commitment while retaining the earlier committed attempt', async () => {
    const serialized = JSON.stringify({
      version: 1,
      slug: 'demo',
      entries: {
        flat: {
          scope: { kind: 'flat' },
          gates: {
            prd_audit: {
              generation: 2,
              planIdentity: 'plan',
              expected: {
                history: { kind: 'digest', value: reviewInputDigest('lap-1') },
                disposition: { kind: 'digest', value: reviewInputDigest('open') },
                repair: { kind: 'digest', value: reviewInputDigest('repair-1') },
              },
              attempt: { ordinal: 2, lineage: [] },
            },
          },
        },
      },
    });
    const git: GitRunner = async (args) => {
      if (args[0] === 'rev-parse') return { exitCode: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
      if (args[0] === 'cat-file') return { exitCode: 0, stdout: serialized, stderr: '' };
      return { exitCode: 1, stdout: '', stderr: '' };
    };
    const before = await readReviewAdmission('/unused', 'demo', { git });
    expect(before.kind).toBe('record');
    if (before.kind !== 'record') return;
    // Capture the authority passed to the durable writer instead of permitting a
    // later verdict to substitute for the missing first lap.
    let written = '';
    const recordingGit: GitRunner = async (args, options) => {
      if (args[0] === 'hash-object') {
        written = String(options?.input);
        return { exitCode: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' };
      }
      if (args[0] === 'update-ref') return { exitCode: 0, stdout: '', stderr: '' };
      return git(args, options);
    };
    await expect(
      advanceReviewAdmission(
        '/unused',
        before,
        { kind: 'flat' },
        'prd_audit',
        2,
        {
          history: { kind: 'digest', value: reviewInputDigest('lap-2') },
          disposition: { kind: 'digest', value: reviewInputDigest('cleared') },
          repair: { kind: 'digest', value: reviewInputDigest('repair-2') },
        },
        { git: recordingGit },
      ),
    ).resolves.toEqual({ kind: 'updated' });
    const committed = parseReviewAdmission(written, 'demo')!;
    const gate = committed.entries.flat!.gates.prd_audit!;
    expect(gate.generation).toBe(3);
    expect(gate.expected.history).toEqual({ kind: 'digest', value: reviewInputDigest('lap-2') });
    expect(gate.evidenceHistory).toEqual([
      { generation: 2, expected: before.record.entries.flat!.gates.prd_audit!.expected },
    ]);
    expect(
      verifyReviewAdmissionInputs({ ...before, record: committed }, { kind: 'flat' }, 'prd_audit', {
        history: { kind: 'present', bytes: 'lap-2' },
        disposition: { kind: 'present', bytes: 'cleared' },
        repair: { kind: 'present', bytes: 'repair-2' },
      }),
    ).toEqual({ kind: 'admitted', generation: 3 });
  });
});
