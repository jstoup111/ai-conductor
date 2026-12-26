// Covers: task:7, task:8
import { describe, expect, it } from 'vitest';
import { parseReviewAdmission } from '../../src/engine/review-admission.js';

describe('operator restart authority shape', () => {
  it('rejects an un-attributed or malformed restart authorization in durable authority', () => {
    const base = {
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
    };
    expect(parseReviewAdmission(JSON.stringify(base), 'demo')).toBeDefined();
    expect(
      parseReviewAdmission(
        JSON.stringify({
          ...base,
          entries: {
            flat: {
              ...base.entries.flat,
              gates: {
                prd_audit: {
                  ...base.entries.flat.gates.prd_audit,
                  authorization: { actor: 'operator', rationale: '', fault: 'lost', generation: 1, restoration: {} },
                },
              },
            },
          },
        }),
        'demo',
      ),
    ).toBeUndefined();
  });
});
