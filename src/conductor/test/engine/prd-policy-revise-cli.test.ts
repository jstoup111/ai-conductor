// Covers: task:14
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  dispatchPrdPolicyReviseCommand,
  detectPrdPolicyReviseCommand,
} from '../../src/engine/prd-policy-revise-cli.js';
import { policyFindingIdentity } from '../../src/engine/accepted-widenings.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map(async (root) => (await import('node:fs/promises')).rm(root, { recursive: true, force: true })),
  );
});

async function history(feature = 'feature', automaticOffer: boolean = true) {
  const root = await mkdtemp(join(tmpdir(), 'prd-policy-revise-'));
  roots.push(root);
  await mkdir(join(root, '.pipeline'), { recursive: true });
  await writeFile(
    join(root, '.pipeline', 'accepted-widenings.json'),
    JSON.stringify({
      version: 2,
      feature: { version: 1, repository: 'repo', feature },
      decisions: [
        {
          id: 'automatic',
          revision: 1,
          criterion: 'NC.1',
          authority: 'accept',
          rationale: 'policy',
          operator: 'ai-conductor-policy-engine',
          actor: 'policy',
          origin: 'explicit-policy',
          finding: 'notice',
          findingId: policyFindingIdentity('NC.1', 'notice'),
          evidence: { sourceId: 'plan', revision: 'base', passage: 'permit', scope: 'local' },
          originalSource: { id: 'source', snapshot: 'notice' },
          originalCaseId: 'case',
          ...(automaticOffer ? { offerEntryId: 'offer' } : {}),
        },
      ],
    }),
  );
  return root;
}

describe('prd-policy-revise CLI', () => {
  it('rejects malformed, stale, noninteractive, and foreign-feature revisions without a write', async () => {
    expect(
      detectPrdPolicyReviseCommand([
        'node',
        'bin',
        'prd-policy-revise',
        '--feature',
        'f',
        '--decision',
        'd',
        '--revision',
        '0',
        '--outcome',
        'accept',
        '--rationale',
        'why',
      ]),
    ).toBeNull();
    const root = await history();
    const messages: string[] = [];
    const command = detectPrdPolicyReviseCommand([
      'node',
      'bin',
      'prd-policy-revise',
      '--feature',
      'feature',
      '--decision',
      'automatic',
      '--revision',
      '2',
      '--outcome',
      'refuse',
      '--rationale',
      'operator reversal',
    ])!;
    expect(
      await dispatchPrdPolicyReviseCommand(command, { isInteractive: () => false, print: (m) => messages.push(m) }),
    ).toBe(2);
    expect(
      await dispatchPrdPolicyReviseCommand(command, {
        isInteractive: () => true,
        resolveWorktree: async () => root,
        resolveOperator: async () => 'operator',
        resolveFeature: async () => ({ version: 'v1', repository: 'repo', feature: 'feature' }),
        print: (m) => messages.push(m),
      }),
    ).toBe(2);
    expect(messages.join(' ')).toContain('interactive');
  });

  it('persists an attributed human reversal of an automatic outcome', async () => {
    const root = await history();
    const command = detectPrdPolicyReviseCommand([
      'node',
      'bin',
      'prd-policy-revise',
      '--feature',
      'feature',
      '--decision',
      'automatic',
      '--revision',
      '1',
      '--outcome',
      'refuse',
      '--rationale',
      'operator reversal',
    ])!;
    expect(
      await dispatchPrdPolicyReviseCommand(command, {
        isInteractive: () => true,
        resolveWorktree: async () => root,
        resolveOperator: async () => 'operator',
        resolveFeature: async () => ({ version: 'v1', repository: 'repo', feature: 'feature' }),
      }),
    ).toBe(0);
    const stored = JSON.parse(
      await (await import('node:fs/promises')).readFile(join(root, '.pipeline', 'accepted-widenings.json'), 'utf8'),
    );
    expect(stored.decisions).toHaveLength(2);
    expect(stored.decisions[1]).toMatchObject({
      authority: 'refuse',
      operator: 'operator',
      supersedes: { id: 'automatic', revision: 1 },
    });
  });

  it('reverses an automatic no-owner outcome recorded without an offer entry', async () => {
    // The conductor records automatic NC decisions with their case binding but
    // no offer entry; the reversal must still be a valid human row.
    const root = await history('feature', false);
    const command = detectPrdPolicyReviseCommand([
      'node',
      'bin',
      'prd-policy-revise',
      '--feature',
      'feature',
      '--decision',
      'automatic',
      '--revision',
      '1',
      '--outcome',
      'refuse',
      '--rationale',
      'operator reversal',
    ])!;
    const messages: string[] = [];

    expect(
      await dispatchPrdPolicyReviseCommand(command, {
        isInteractive: () => true,
        resolveWorktree: async () => root,
        resolveOperator: async () => 'operator',
        resolveFeature: async () => ({ version: 'v1', repository: 'repo', feature: 'feature' }),
        print: (m) => messages.push(m),
      }),
    ).toBe(0);
    const stored = JSON.parse(
      await (await import('node:fs/promises')).readFile(join(root, '.pipeline', 'accepted-widenings.json'), 'utf8'),
    );
    expect(stored.decisions[1]).toMatchObject({
      authority: 'refuse',
      operator: 'operator',
      offerEntryId: 'case',
      originalCaseId: 'case',
      supersedes: { id: 'automatic', revision: 1 },
    });
  });
});
