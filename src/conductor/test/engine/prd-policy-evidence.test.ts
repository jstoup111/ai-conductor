// Covers: task:2, task:3
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { resolveTrustedPolicyEvidence } from '../../src/engine/prd-policy-evidence.js';

describe('trusted policy evidence', () => {
  const baseline = 'The task allowance must not exceed 10 tasks.';
  const candidate = 'The task allowance must not exceed 20 tasks.';
  const receipt = {
    version: 1 as const,
    repository: 'repo',
    feature: 'feature',
    step: 'plan',
    path: 'plan.md',
    sha256: createHash('sha256').update(baseline).digest('hex'),
    targetRevision: 'base',
    operator: 'operator',
    approvedAt: '2026-01-01T00:00:00.000Z',
  };
  const source = { sourceId: 'plan', path: 'plan.md', revision: 'base', subject: 'task allowance', scope: 'setting' };
  it('uses the approved baseline rather than a rewritten candidate', async () => {
    const reads: Array<[string, string]> = [];
    await expect(
      resolveTrustedPolicyEvidence({
        projectRoot: '/candidate',
        repository: 'repo',
        feature: 'feature',
        targetRevision: 'head',
        actor: 'operator',
        sources: [source],
        approvals: [receipt],
        git: {
          read: async (revision, path) => {
            reads.push([revision, path]);
            expect(path).toBe('plan.md');
            if (revision === 'base') return baseline;
            if (revision === 'head') return candidate;
            throw new Error(`Unexpected policy revision: ${revision}`);
          },
          isAncestor: async () => true,
        },
      }),
    ).resolves.toMatchObject([
      {
        issuer: 'operator',
        subject: 'task allowance',
        limit: 10,
        unit: 'tasks',
        passage: baseline,
        revision: 'base',
      },
    ]);
    expect(reads).toEqual([['base', 'plan.md']]);
  });
  it('rejects foreign, missing, or untrusted receipts', async () => {
    await expect(
      resolveTrustedPolicyEvidence({
        projectRoot: '/candidate',
        repository: 'repo',
        feature: 'feature',
        targetRevision: 'head',
        actor: 'operator',
        sources: [source],
        approvals: [{ ...receipt, feature: 'other' }],
        git: { read: async () => undefined, isAncestor: async () => true },
      }),
    ).resolves.toEqual([]);
  });

  it('retains every explicit clause in a single approved artifact', async () => {
    const content = 'The local notice may be displayed.\nExporting raw diagnostics is prohibited.';
    const multiReceipt = { ...receipt, sha256: createHash('sha256').update(content).digest('hex') };
    await expect(
      resolveTrustedPolicyEvidence({
        projectRoot: '/candidate',
        repository: 'repo',
        feature: 'feature',
        targetRevision: 'head',
        actor: 'operator',
        sources: [{ ...source, subject: '' }],
        approvals: [multiReceipt],
        git: { read: async () => content, isAncestor: async () => true },
      }),
    ).resolves.toMatchObject([
      { passage: 'The local notice may be displayed.' },
      { passage: 'Exporting raw diagnostics is prohibited.' },
    ]);
  });
});
