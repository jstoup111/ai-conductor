// Covers: task:2, task:5, task:6, task:9, task:10
import { describe, expect, it } from 'vitest';
import { classifyPrdPolicyClause, evaluatePrdWideningPolicy } from '../../src/engine/prd-widening-policy.js';

describe('PRD widening policy', () => {
  const ceiling = {
    id: 'grant-10',
    kind: 'ceiling' as const,
    subject: 'task allowance',
    scope: 'setting',
    passage: 'Task allowance must not exceed 10 tasks.',
    limit: 10,
    unit: 'tasks',
  };
  it('derives ceiling semantics from the controlling passage before negative forms', () => {
    expect(classifyPrdPolicyClause('The plan must not exceed 10 tasks.')).toBe('ceiling');
    expect(classifyPrdPolicyClause('The plan shall not exceed 10 tasks.')).toBe('ceiling');
    expect(classifyPrdPolicyClause('The plan may not exceed 10 tasks.')).toBe('ceiling');
    expect(classifyPrdPolicyClause('The plan may use up to 10 tasks.')).toBe('ceiling');
    expect(classifyPrdPolicyClause('Exporting raw diagnostics must not occur.')).toBe('prohibition');
  });
  it.each(["Raw diagnostics can't be exported.", 'Exports are never allowed.'])(
    'fails closed instead of granting permission for unrecognized limiting wording: %s',
    (passage) => {
      expect(classifyPrdPolicyClause(passage)).toBe('unclassified');
    },
  );
  it('keeps a plainly worded grant as a permission', () => {
    expect(classifyPrdPolicyClause('Operators may export raw diagnostics.')).toBe('permission');
  });
  it('refuses an explicitly prohibited export without banning local display', () => {
    const prohibition = {
      id: 'no-export',
      kind: classifyPrdPolicyClause('Raw diagnostics may not be exported.'),
      subject: 'export diagnostics',
      scope: 'setting',
      passage: 'Raw diagnostics may not be exported.',
    };
    expect(prohibition.kind).toBe('prohibition');
    expect(
      evaluatePrdWideningPolicy(
        { subject: 'export diagnostics', scope: 'setting', behaviors: ['export diagnostics'] },
        [prohibition],
      ),
    ).toMatchObject({ kind: 'refuse', rule: prohibition });
    expect(
      evaluatePrdWideningPolicy({ subject: 'local display', scope: 'setting', behaviors: ['local display'] }, [
        prohibition,
      ]),
    ).toMatchObject({ kind: 'pending' });
  });
  it('leaves a finding pending when an unclassified clause applies alongside a permission', () => {
    const permission = {
      id: 'grant-export',
      kind: 'permission' as const,
      subject: 'export',
      scope: 'setting',
      passage: 'Operators may export raw diagnostics.',
    };
    const unclassified = {
      id: 'limit-export',
      kind: 'unclassified' as const,
      subject: 'export',
      scope: 'setting',
      passage: 'Raw diagnostics may not be exported.',
    };
    expect(
      evaluatePrdWideningPolicy({ subject: 'export', scope: 'setting', behaviors: ['export'] }, [
        permission,
        unclassified,
      ]),
    ).toMatchObject({ kind: 'pending' });
    expect(
      evaluatePrdWideningPolicy({ subject: 'export', scope: 'setting', behaviors: ['export'] }, [permission]),
    ).toMatchObject({ kind: 'accept', rule: permission });
  });
  it('leaves a finding pending when a ceiling applies but the proposed quantity is unknown', () => {
    const permission = {
      id: 'grant-allowance',
      kind: 'permission' as const,
      subject: 'task allowance',
      scope: 'setting',
      passage: 'Operators may raise the task allowance.',
    };
    expect(
      evaluatePrdWideningPolicy(
        { subject: 'task allowance', scope: 'setting', behaviors: ['task allowance'], unit: 'tasks' },
        [ceiling, permission],
      ),
    ).toMatchObject({ kind: 'pending' });
  });
  it('refuses only a strict same-unit excess', () => {
    expect(
      evaluatePrdWideningPolicy(
        { subject: 'task allowance', scope: 'setting', behaviors: [], proposed: 20, unit: 'tasks' },
        [ceiling],
      ),
    ).toMatchObject({ kind: 'refuse', rule: ceiling });
    expect(
      evaluatePrdWideningPolicy(
        { subject: 'task allowance', scope: 'setting', behaviors: [], proposed: 10, unit: 'tasks' },
        [ceiling],
      ),
    ).toMatchObject({ kind: 'pending' });
    expect(
      evaluatePrdWideningPolicy(
        { subject: 'task allowance', scope: 'setting', behaviors: [], proposed: 10, unit: 'minutes' },
        [ceiling],
      ),
    ).toMatchObject({ kind: 'pending' });
  });
  it.each([
    ['The allowance may not exceed 10 tasks.', 20, 'tasks', 'refuse'],
    ['The plan may use up to 10 tasks.', 20, 'tasks', 'refuse'],
    ['The allowance may not exceed 10 tasks.', 10, 'tasks', 'pending'],
    ['The allowance may not exceed 10 tasks.', 20, 'minutes', 'pending'],
  ] as const)('applies limiting wording %s at %s %s', (passage, proposed, unit, kind) => {
    const rule = {
      id: 'limit',
      kind: classifyPrdPolicyClause(passage),
      subject: 'task allowance',
      scope: 'setting',
      passage,
      limit: 10,
      unit: 'tasks',
    };
    expect(
      evaluatePrdWideningPolicy({ subject: 'task allowance', scope: 'setting', behaviors: [], proposed, unit }, [rule]),
    ).toMatchObject({ kind });
  });
  it('treats singular and plural units as the same canonical authority', () => {
    expect(
      evaluatePrdWideningPolicy(
        { subject: 'task allowance', scope: 'setting', behaviors: [], proposed: 20, unit: 'task' },
        [{ ...ceiling, unit: 'task' }],
      ),
    ).toMatchObject({ kind: 'refuse' });
  });
  it('does not infer permission and exposes conflicts', () => {
    const twenty = { ...ceiling, id: 'grant-20', limit: 20 };
    expect(
      evaluatePrdWideningPolicy(
        { subject: 'task allowance', scope: 'setting', behaviors: [], proposed: 15, unit: 'tasks' },
        [ceiling, twenty],
      ),
    ).toEqual({ kind: 'pending', reason: 'Conflicting ceilings: 10 tasks and 20 tasks.' });
    expect(
      evaluatePrdWideningPolicy({ subject: 'new notice', scope: 'terminal', behaviors: ['new notice'] }, []),
    ).toMatchObject({ kind: 'pending' });
  });
  it('reports same-unit ceiling conflicts even when the finding quantity is unavailable', () => {
    expect(
      evaluatePrdWideningPolicy({ subject: 'task allowance', scope: 'setting', behaviors: [] }, [
        ceiling,
        { ...ceiling, id: 'grant-20', limit: 20 },
      ]),
    ).toEqual({ kind: 'pending', reason: 'Conflicting ceilings: 10 tasks and 20 tasks.' });
  });
  it('requires complete affirmative permission', () => {
    const permission = {
      id: 'notice',
      kind: 'permission' as const,
      subject: 'local notice',
      scope: 'terminal',
      passage: 'May display local notice.',
    };
    expect(
      evaluatePrdWideningPolicy({ subject: 'local notice', scope: 'terminal', behaviors: ['local notice'] }, [
        permission,
      ]),
    ).toMatchObject({ kind: 'accept', scope: 'terminal' });
    expect(
      evaluatePrdWideningPolicy(
        { subject: 'local notice', scope: 'terminal', behaviors: ['local notice', 'external transmission'] },
        [permission],
      ),
    ).toMatchObject({ kind: 'pending' });
    expect(
      evaluatePrdWideningPolicy({ subject: 'local notice', scope: 'terminal', behaviors: [] }, [permission]),
    ).toMatchObject({ kind: 'pending' });
  });

  it('applies rules to every named behavior, not only the headline subject', () => {
    const bannerProhibition = {
      id: 'banner-prohibition',
      kind: 'prohibition' as const,
      subject: 'remote banner',
      scope: 'terminal',
      passage: 'Remote banners are prohibited.',
    };
    expect(
      evaluatePrdWideningPolicy(
        { subject: 'local notice', scope: 'terminal', behaviors: ['local notice', 'remote banner'] },
        [bannerProhibition],
      ),
    ).toMatchObject({ kind: 'refuse', rule: bannerProhibition });
  });

  it('lets a matched prohibition override a simultaneous permission', () => {
    const permission = {
      id: 'permission',
      kind: 'permission' as const,
      subject: 'publish report',
      scope: 'terminal',
      passage: 'A report may be published.',
    };
    const prohibition = {
      id: 'prohibition',
      kind: 'prohibition' as const,
      subject: 'publish report',
      scope: 'terminal',
      passage: 'Publishing the report is prohibited outside the local terminal.',
    };
    expect(
      evaluatePrdWideningPolicy({ subject: 'publish report', scope: 'terminal', behaviors: ['publish report'] }, [
        permission,
        prohibition,
      ]),
    ).toMatchObject({ kind: 'refuse', rule: prohibition });
  });

  it('refuses removal of a behavior the independently accepted plan requires', () => {
    const requirement = {
      id: 'accepted-plan:duration',
      kind: 'requirement' as const,
      subject: 'duration field',
      scope: 'prd-audit',
      passage: 'The accepted plan must retain the duration field.',
    };
    expect(
      evaluatePrdWideningPolicy(
        {
          subject: 'remove the duration field',
          scope: 'prd-audit',
          behaviors: ['duration field'],
          removal: true,
        },
        [requirement],
      ),
    ).toMatchObject({ kind: 'refuse', rule: requirement });
  });
});
