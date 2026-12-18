// Covers: task:1
import { describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TerminalPromptHost } from '../../src/ui/terminal/prompt-host.js';
import type { LiveRegion } from '../../src/ui/live-region.js';
import {
  directPolicyApprovalStorePath,
  readDirectPolicyArtifactApprovals,
  recordDirectPolicyArtifactApproval,
} from '../../src/engine/prd-policy-evidence.js';

function region(): LiveRegion {
  return { update() {}, clear() {}, log() {}, suspend() {}, resume() {}, stop() {} };
}

function host(answers: string[], content: string) {
  const input = new PassThrough();
  const receipts: Array<{ file: string; content: string }> = [];
  const prompt = new TerminalPromptHost(region(), {
    input,
    output: new PassThrough(),
    log: () => {},
    readFileFn: async () => content,
  });
  queueMicrotask(() => answers.forEach((answer) => input.write(`${answer}\n`)));
  return { prompt, receipts };
}

describe('direct policy artifact approval', () => {
  it('captures only content explicitly approved after the terminal displayed it', async () => {
    const { prompt, receipts } = host(['', 's'], 'approved source text');

    await expect(
      prompt.reviewArtifacts('plan', ['/tmp/a.md', '/tmp/b.md'], async (file, content) => {
        receipts.push({ file, content });
      }),
    ).resolves.toBe('approved');

    expect(receipts).toEqual([{ file: '/tmp/a.md', content: 'approved source text' }]);
  });

  it('does not capture unreadable, rejected, or skipped artifacts', async () => {
    const input = new PassThrough();
    const receipts: string[] = [];
    const prompt = new TerminalPromptHost(region(), {
      input,
      output: new PassThrough(),
      log: () => {},
      readFileFn: async () => {
        throw new Error('unreadable');
      },
    });
    queueMicrotask(() => input.write('r\n'));

    await expect(
      prompt.reviewArtifacts('plan', ['/tmp/a.md'], async (file) => {
        receipts.push(file);
      }),
    ).resolves.toBe('rejected');

    expect(receipts).toEqual([]);
  });

  it('persists the displayed digest and attribution outside the feature worktree', async () => {
    const root = await mkdtemp(join(tmpdir(), 'policy-approval-'));
    const featureRoot = join(root, '.worktrees', 'feature');
    await mkdir(join(featureRoot, '.docs', 'plans'), { recursive: true });
    try {
      const receipt = await recordDirectPolicyArtifactApproval({
        projectRoot: featureRoot,
        step: 'plan',
        file: join(featureRoot, '.docs', 'plans', 'approved.md'),
        content: 'exact approved content',
        operator: 'operator',
        targetRevision: 'abc123',
        now: new Date('2026-12-14T00:00:00.000Z'),
        resolveIdentity: async () => ({ version: 'v1', repository: root, feature: 'feature' }),
      });

      expect(receipt).toMatchObject({
        repository: root,
        feature: 'feature',
        step: 'plan',
        path: '.docs/plans/approved.md',
        operator: 'operator',
        targetRevision: 'abc123',
      });
      await expect(
        directPolicyApprovalStorePath(featureRoot, async () => ({
          version: 'v1',
          repository: root,
          feature: 'feature',
        })),
      ).resolves.toBe(join(root, '.daemon', 'policy-approvals', 'feature.json'));
      await expect(
        readDirectPolicyArtifactApprovals(featureRoot, async () => ({
          version: 'v1',
          repository: root,
          feature: 'feature',
        })),
      ).resolves.toEqual([receipt]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('writes the receipt to the store its recorded feature selects when identity resolution is unstable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'policy-approval-identity-'));
    const featureRoot = join(root, '.worktrees', 'feature');
    await mkdir(join(featureRoot, '.docs', 'plans'), { recursive: true });
    const answers = ['first', 'second'];
    let resolutions = 0;
    try {
      const receipt = await recordDirectPolicyArtifactApproval({
        projectRoot: featureRoot,
        step: 'plan',
        file: join(featureRoot, '.docs', 'plans', 'approved.md'),
        content: 'exact approved content',
        operator: 'operator',
        targetRevision: 'abc123',
        now: new Date('2026-12-14T00:00:00.000Z'),
        resolveIdentity: async () => {
          resolutions += 1;
          return { version: 'v1', repository: root, feature: answers.shift() ?? 'later' };
        },
      });

      expect(resolutions).toBe(1);
      expect(receipt).not.toBeNull();
      const stored = async (feature: string) =>
        readDirectPolicyArtifactApprovals(featureRoot, async () => ({ version: 'v1', repository: root, feature }));
      await expect(stored(receipt!.feature)).resolves.toEqual([receipt]);
      await expect(stored('second')).resolves.toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('leaves approval successful when no feature receipt store is resolvable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'policy-approval-non-worktree-'));
    const { prompt } = host([''], 'approved source text');
    try {
      await expect(
        prompt.reviewArtifacts('plan', [join(root, 'approved.md')], async (file, content) => {
          await expect(
            recordDirectPolicyArtifactApproval({
              projectRoot: root,
              step: 'plan',
              file,
              content,
              operator: 'operator',
              targetRevision: 'abc123',
              now: new Date('2026-12-14T00:00:00.000Z'),
              resolveIdentity: async () => undefined,
            }),
          ).resolves.toBeNull();
        }),
      ).resolves.toBe('approved');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
