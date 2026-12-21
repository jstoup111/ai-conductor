// Covers: task:13
import { describe, expect, it } from 'vitest';

import {
  classifyPrdWidening,
  classifyPrdWideningProjection,
  selectEffectivePrdWideningDecision,
} from '../../src/engine/prd-widening-classification.js';
import { policyFindingIdentity } from '../../src/engine/accepted-widenings.js';
import { prdWideningSourceId } from '../../src/engine/prd-widening-context.js';

const decision = {
  id: 'd1',
  criterion: 'NC.1',
  authority: 'accept' as const,
  rationale: 'approved',
  operator: 'operator',
  revision: 1,
  originalCaseId: 'case-1',
  originalSource: { id: 'source-1', snapshot: 'original' },
};

describe('classifyPrdWidening', () => {
  it('requires a fresh same-case relation and explicit authority', () => {
    expect(
      classifyPrdWidening({
        grade: 'OVER_SCOPE',
        criterion: 'NC.2',
        relation: { kind: 'same-case', caseId: 'case-1', fresh: true },
        decisions: [decision],
      }),
    ).toEqual({ kind: 'accepted', decisionId: 'd1' });
    expect(
      classifyPrdWidening({
        grade: 'OVER_SCOPE',
        criterion: 'NC.2',
        relation: { kind: 'same-case', caseId: 'case-1', fresh: false },
        decisions: [decision],
      }),
    ).toEqual({ kind: 'unresolved', reason: 'stale-relation' });
    expect(
      classifyPrdWidening({
        grade: 'OVER_SCOPE',
        criterion: 'NC.2',
        relation: { kind: 'different', fresh: true },
        decisions: [decision],
      }),
    ).toEqual({ kind: 'unresolved', reason: 'uncertain-relation' });
  });

  it('keeps refusals blocking and non-NC rows outside semantic matching', () => {
    expect(
      classifyPrdWidening({
        grade: 'OVER_SCOPE',
        criterion: 'NC.2',
        relation: { kind: 'same-case', caseId: 'case-1', fresh: true },
        decisions: [{ ...decision, authority: 'refuse' }],
      }),
    ).toEqual({ kind: 'refused', decisionId: 'd1' });
    expect(classifyPrdWidening({ grade: 'OVER_SCOPE', criterion: 'S1.1', decisions: [] })).toEqual({
      kind: 'not-blocking',
      reason: 'non-nc',
    });
  });

  it('projects an accepted reworded finding from a published same-case relation', () => {
    const finding = {
      criterion: 'NC.99',
      grade: 'OVER_SCOPE' as const,
      prdIds: [],
      evidence: 'A completely reworded reviewer finding.',
    };
    const sourceId = prdWideningSourceId(finding);
    const result = classifyPrdWideningProjection({
      findings: [finding],
      decisions: [decision],
      cases: [
        {
          id: 'case-1',
          domain: 'prd_widening',
          originalSources: [{ sourceId: 'source-1', snapshot: 'original' }],
          currentSources: [{ sourceId, snapshot: finding.evidence, recordedAt: '2026-09-14T00:00:00.000Z' }],
          relationships: [
            { currentSourceId: sourceId, kind: 'same-case', caseId: 'case-1', reason: 'Same approved behavior.' },
          ],
          reconciliationDigest: 'published-decision-revision-1',
        },
      ],
    });
    expect(result.get('NC.99')).toEqual({ kind: 'accepted', decisionId: 'd1' });
  });

  it('keeps policy authority bound to its exact story finding while preserving human criterion scope', () => {
    const acceptedPolicy = {
      id: 'policy-1',
      criterion: 'S1.1',
      authority: 'accept' as const,
      rationale: 'The exact notice is permitted.',
      operator: 'ai-conductor-policy-engine' as const,
      revision: 2,
      actor: 'policy' as const,
      origin: 'explicit-policy' as const,
      finding: 'Permitted local notice.',
      findingId: policyFindingIdentity('S1.1', 'Permitted local notice.'),
      evidence: { sourceId: 'plan', revision: 'base', passage: 'May display local notice.', scope: 'local' },
    };
    expect(
      selectEffectivePrdWideningDecision(
        undefined,
        [acceptedPolicy],
        {
          criterion: 'S1.1',
          evidence: 'Different behavior under the same story criterion.',
        },
        [acceptedPolicy.evidence],
      ),
    ).toBeUndefined();
    expect(
      selectEffectivePrdWideningDecision(
        undefined,
        [{ ...decision, criterion: 'S1.1', originalCaseId: undefined }],
        {
          criterion: 'S1.1',
          evidence: 'Different behavior under the same story criterion.',
        },
        [],
      ),
    ).toMatchObject({ id: 'd1' });
  });

  it('prefers the latest unsuperseded human decision over a later policy row', () => {
    const evidence = 'Reworded but same scoped behavior.';
    const humanAccept = { ...decision, id: 'human-accept', criterion: 'S1.1', originalCaseId: undefined, revision: 1 };
    const humanRefuse = {
      ...humanAccept,
      id: 'human-refuse',
      authority: 'refuse' as const,
      revision: 2,
      supersedes: { id: 'human-accept', revision: 1 },
    };
    const laterPolicy = {
      id: 'policy-later',
      criterion: 'S1.1',
      authority: 'accept' as const,
      rationale: 'general allowance',
      operator: 'ai-conductor-policy-engine' as const,
      revision: 3,
      actor: 'policy' as const,
      origin: 'explicit-policy' as const,
      finding: evidence,
      findingId: policyFindingIdentity('S1.1', evidence),
      evidence: { sourceId: 'approved-plan', revision: 'base', passage: 'May do this.', scope: 'local' },
    };
    expect(
      selectEffectivePrdWideningDecision(
        undefined,
        [humanAccept, humanRefuse, laterPolicy],
        {
          criterion: 'S1.1',
          evidence,
        },
        [laterPolicy.evidence],
      ),
    ).toMatchObject({ id: 'human-refuse', authority: 'refuse' });
  });

  it('keeps an expired or revised policy grant in history but excludes it from effective authority', () => {
    const evidence = 'Permitted local notice.';
    const policy = {
      id: 'policy-expired',
      criterion: 'S1.1',
      authority: 'accept' as const,
      rationale: 'old grant',
      operator: 'ai-conductor-policy-engine' as const,
      revision: 1,
      actor: 'policy' as const,
      origin: 'explicit-policy' as const,
      finding: evidence,
      findingId: policyFindingIdentity('S1.1', evidence),
      evidence: { sourceId: 'plan', revision: 'old-base', passage: 'May display local notice.', scope: 'local' },
    };
    expect(selectEffectivePrdWideningDecision(undefined, [policy], { criterion: 'S1.1', evidence })).toBeUndefined();
    expect(
      selectEffectivePrdWideningDecision(undefined, [policy], { criterion: 'S1.1', evidence }, [
        { ...policy.evidence, revision: 'new-base' },
      ]),
    ).toBeUndefined();
    expect(policy).toMatchObject({ id: 'policy-expired', authority: 'accept' });
  });
});
