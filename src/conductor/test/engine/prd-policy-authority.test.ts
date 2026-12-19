// Covers: task:1, task:6
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { resolveCurrentPolicyAuthority, type PolicyGitRunner } from '../../src/engine/prd-policy-authority.js';

const passage = 'Operators may display the local notice.';
const approved = `# Plan\n${passage}\n`;
const approval = {
  version: 1 as const,
  repository: 'repo',
  feature: 'feature',
  step: 'plan',
  path: 'plan.md',
  sha256: createHash('sha256').update(approved).digest('hex'),
  targetRevision: 'approved-rev',
  operator: 'operator',
  approvedAt: '2026-01-01T00:00:00.000Z',
};

/** A trusted history where `plan.md` was approved at approved-rev and the base holds `current`. */
function history(current: string | undefined): PolicyGitRunner {
  return async (args) => {
    const command = args.join(' ');
    const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' });
    if (command === 'rev-parse HEAD') return ok('candidate-rev\n');
    if (command === 'symbolic-ref --short HEAD') return ok('feature\n');
    if (command === 'branch --format=%(refname:short)') return ok('main\nfeature\n');
    if (command === 'merge-base candidate-rev main') return ok('base-rev\n');
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') return ok('');
    if (command === 'show approved-rev:plan.md') return ok(approved);
    if (command === 'show base-rev:plan.md' && current !== undefined) return ok(current);
    return { exitCode: 1, stdout: '', stderr: `unexpected: ${command}` };
  };
}

function resolve(current: string | undefined) {
  return resolveCurrentPolicyAuthority({
    projectRoot: '/unused',
    repository: 'repo',
    feature: 'feature',
    git: history(current),
    now: new Date('2026-06-01T00:00:00.000Z'),
    readDirectApprovals: async () => [approval],
  });
}

describe('current policy authority', () => {
  it('keeps an approved clause that the trusted base still carries', async () => {
    const authority = await resolve(approved);

    expect(authority.evidence).toEqual([expect.objectContaining({ passage, revision: 'approved-rev' })]);
    expect(authority.setAside).toEqual([]);
  });

  it('sets aside a clause withdrawn from the trusted base', async () => {
    const authority = await resolve('# Plan\nNothing is granted.\n');

    expect(authority.evidence).toEqual([]);
    expect(authority.setAside).toEqual([expect.stringContaining('superseded by base-rev')]);
  });

  it('sets aside authority whose current trusted artifact is deleted or unreadable', async () => {
    const authority = await resolve(undefined);

    expect(authority.evidence).toEqual([]);
    expect(authority.setAside).toEqual([expect.stringContaining('current trusted plan.md is unavailable')]);
  });

  it('fingerprints the inputs so a changed base yields a different authority identity', async () => {
    const [kept, withdrawn] = await Promise.all([resolve(approved), resolve('# Plan\n')]);

    expect(kept.fingerprint).not.toBe(withdrawn.fingerprint);
    expect((await resolve(approved)).fingerprint).toBe(kept.fingerprint);
  });
});
