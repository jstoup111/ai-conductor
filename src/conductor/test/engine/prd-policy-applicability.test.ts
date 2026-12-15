// Covers: task:7
import { describe, expect, it } from 'vitest';
import { parsePrdPolicyApplicability } from '../../src/engine/prd-policy-applicability.js';
describe('policy applicability', () => {
  const findings = [{ id: 'f1', behaviors: ['notice'] }];
  const rules = [{ id: 'r1', passage: 'May display notice. Exact notice is permitted.' }];
  it('accepts only a complete closed batch', () => {
    expect(
      parsePrdPolicyApplicability(
        {
          version: 'v1',
          links: [
            { findingId: 'f1', ruleId: 'r1', behavior: 'notice', relation: 'matches', evidence: 'May display notice.' },
          ],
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

  it('requires complete per-behavior coverage and rejects only true duplicates', () => {
    const multi = [{ id: 'f1', behaviors: ['notice', 'export'] }];
    const partial = {
      version: 'v1',
      links: [
        { findingId: 'f1', ruleId: 'r1', behavior: 'notice', relation: 'matches', evidence: 'May display notice.' },
      ],
    };
    expect(parsePrdPolicyApplicability(partial, multi, rules)).toMatchObject({ ok: false, reason: 'missing-finding' });
    const full = {
      version: 'v1',
      links: [
        { findingId: 'f1', ruleId: 'r1', behavior: 'notice', relation: 'matches', evidence: 'May display notice.' },
        { findingId: 'f1', ruleId: 'r1', behavior: 'export', relation: 'mismatch', evidence: 'not permitted' },
      ],
    };
    expect(parsePrdPolicyApplicability(full, multi, rules)).toMatchObject({ ok: true });
    expect(parsePrdPolicyApplicability({ ...full, links: [...full.links, full.links[0]] }, multi, rules)).toMatchObject(
      {
        ok: false,
        reason: 'duplicate-finding',
      },
    );
  });

  it('binds positive matches to non-blank supplied rule evidence', () => {
    const link = { findingId: 'f1', ruleId: 'r1', behavior: 'notice', relation: 'matches', evidence: '' };
    expect(parsePrdPolicyApplicability({ version: 'v1', links: [link] }, findings, rules)).toMatchObject({
      ok: false,
      reason: 'invalid-evidence',
    });
    expect(
      parsePrdPolicyApplicability(
        { version: 'v1', links: [{ ...link, evidence: 'unrelated citation' }] },
        findings,
        rules,
      ),
    ).toMatchObject({
      ok: false,
      reason: 'unbound-evidence',
    });
  });

  it('rejects a non-string relation before returning a typed link', () => {
    expect(
      parsePrdPolicyApplicability(
        {
          version: 'v1',
          links: [
            {
              findingId: 'f1',
              ruleId: 'r1',
              behavior: 'notice',
              relation: ['matches'],
              evidence: 'May display notice.',
            },
          ],
        },
        findings,
        rules,
      ),
    ).toMatchObject({ ok: false, reason: 'invalid-link' });
  });
});
