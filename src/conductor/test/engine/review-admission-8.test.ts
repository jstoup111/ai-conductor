// Covers: task:8
import { describe, expect, it } from 'vitest';
import { consumeReviewRestart, type StoredReviewAdmission } from '../../src/engine/review-admission.js';
import type { GitRunner } from '../../src/engine/rebase.js';

describe('authorized fresh review', () => {
  it('does not consume a restart without the current gate-local authorization', async () => {
    const admission: StoredReviewAdmission = {
      kind: 'record',
      slug: 'demo',
      blob: 'c'.repeat(40) as never,
      record: {
        version: 1,
        slug: 'demo',
        entries: {
          flat: {
            scope: { kind: 'flat' },
            gates: {
              prd_audit: {
                generation: 1,
                planIdentity: 'plan',
                expected: { history: { kind: 'absent' } },
                attempt: { ordinal: 1, lineage: [] },
              },
            },
          },
        },
      },
    };
    const git: GitRunner = async () => ({ exitCode: 1, stdout: '', stderr: '' });
    await expect(consumeReviewRestart('/unused', admission, { kind: 'flat' }, 'prd_audit', { git })).resolves.toEqual({
      kind: 'unavailable',
    });
  });
});
