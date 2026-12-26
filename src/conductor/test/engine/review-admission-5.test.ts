// Covers: task:5, task:6
import { describe, expect, it } from 'vitest';
import {
  reviewInputDigest,
  verifyReviewAdmissionInputs,
  type StoredReviewAdmission,
} from '../../src/engine/review-admission.js';

describe('bounded admitted reviewer input', () => {
  it('accepts only the exact committed bytes and reports their named source on loss', () => {
    const context = 'prior routed findings';
    const admission: StoredReviewAdmission = {
      kind: 'record',
      slug: 'demo',
      blob: 'b'.repeat(40) as never,
      record: {
        version: 1,
        slug: 'demo',
        entries: {
          flat: {
            scope: { kind: 'flat' },
            gates: {
              architecture_review_as_built: {
                generation: 1,
                planIdentity: 'plan',
                expected: { findings: { kind: 'digest', value: reviewInputDigest(context) } },
                attempt: { ordinal: 1, lineage: [] },
              },
            },
          },
        },
      },
    };
    expect(
      verifyReviewAdmissionInputs(admission, { kind: 'flat' }, 'architecture_review_as_built', {
        findings: { kind: 'present', bytes: context },
      }),
    ).toEqual({ kind: 'admitted', generation: 1 });
    expect(verifyReviewAdmissionInputs(admission, { kind: 'flat' }, 'architecture_review_as_built', {})).toEqual({
      kind: 'unavailable',
      source: 'findings',
      cause: 'missing',
    });
    expect(
      verifyReviewAdmissionInputs(admission, { kind: 'flat' }, 'architecture_review_as_built', {
        findings: { kind: 'unreadable' },
      }),
    ).toEqual({ kind: 'unavailable', source: 'findings', cause: 'unreadable' });
  });
});
