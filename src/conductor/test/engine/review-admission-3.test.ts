// Covers: task:3, task:4
import { describe, expect, it } from 'vitest';

import { parseReviewAdmission, reviewInputDigest, verifyReviewAdmissionInputs } from '../../src/engine/review-admission.js';

const bytes = '{"version":1,"laps":[]}\n';
const record = () => parseReviewAdmission(JSON.stringify({ version: 1, slug: 'demo', entries: { flat: { scope: { kind: 'flat' }, gates: { prd_audit: { generation: 2, planIdentity: 'plan', expected: { history: { kind: 'digest', value: reviewInputDigest(bytes) }, obligations: { kind: 'digest', value: reviewInputDigest('open route') } }, attempt: { ordinal: 2, lineage: [] } } } } } }), 'demo')!;

describe('review evidence admission', () => {
  it('requires every committed reviewer and enforcement input, without replacing a missing lap from a later value', () => {
    const admitted = { kind: 'record' as const, slug: 'demo', blob: 'a'.repeat(40) as never, record: record() };
    expect(verifyReviewAdmissionInputs(admitted, { kind: 'flat' }, 'prd_audit', { history: bytes, obligations: 'open route' })).toEqual({ kind: 'admitted', generation: 2 });
    expect(verifyReviewAdmissionInputs(admitted, { kind: 'flat' }, 'prd_audit', { history: undefined, obligations: 'open route' })).toEqual({ kind: 'unavailable', source: 'history', cause: 'missing' });
    expect(verifyReviewAdmissionInputs(admitted, { kind: 'flat' }, 'prd_audit', { history: bytes, obligations: 'cleared' })).toEqual({ kind: 'unavailable', source: 'obligations', cause: 'changed' });
  });
});
