// Covers: task:7
import { describe, expect, it } from 'vitest';
import { parsePrdPolicyApplicability } from '../../src/engine/prd-policy-applicability.js';
describe('policy applicability', () => {
  const findings = [{ id: 'f1', behaviors: ['notice'] }];
  const rules = [{ id: 'r1', passage: 'May display notice.' }];
  it('accepts only a complete closed batch', () => {
    expect(
      parsePrdPolicyApplicability(
        {
          version: 'v1',
          links: [{ findingId: 'f1', ruleId: 'r1', behavior: 'notice', relation: 'matches', evidence: 'exact' }],
        },
        findings,
        rules,
      ).ok,
    ).toBe(true);
    expect(
      parsePrdPolicyApplicability(
        {
          version: 'v1',
          links: [{ findingId: 'f1', ruleId: 'missing', behavior: 'notice', relation: 'matches', evidence: 'exact' }],
        },
        findings,
        rules,
      ),
    ).toMatchObject({ ok: false });
    expect(
      parsePrdPolicyApplicability(
        {
          version: 'v1',
          links: [
            {
              findingId: 'f1',
              ruleId: 'r1',
              behavior: 'notice',
              relation: 'matches',
              evidence: 'exact',
              disposition: 'accept',
            },
          ],
        },
        findings,
        rules,
      ),
    ).toMatchObject({ ok: false });
  });
});
