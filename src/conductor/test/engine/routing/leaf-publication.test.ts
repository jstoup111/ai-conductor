// Covers: task:rem-prd-audit-rem-prd-audit-R7.5, task:rem-prd-audit-rem-prd-audit-R7.6,
// task:rem-prd-audit-rem-prd-audit-R7.7, task:rem-prd-audit-rem-prd-audit-R7.8,
// task:rem-prd-audit-rem-prd-audit-R7.9
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  advanceFinishPublication,
  StackPublicationHaltError,
  type PublicationSnapshot,
} from '../../../src/engine/finish-publication.js';
import { makeGitRunner } from '../../../src/engine/rebase.js';
import { executeRemoteGit } from '../../../src/engine/remote-git-operations.js';
import { deferredLeafWork, formatDeferredLeafWork } from '../../../src/engine/routing/round-admission.js';
import { createRouteRecord } from '../../../src/engine/routing/route-record-store.js';
import { routeRecordRefFor } from '../../../src/engine/routing/routing-refs.js';
import { emptyUnsettledReceipt, parseRoundId, type RouteRecord } from '../../../src/engine/routing/route-types.js';
import { parseChildId } from '../../../src/engine/child-context.js';
import { writeSliceTopologyFixture } from '../slice-topology-fixture.js';

const c1 = parseChildId(1)!;

function snapshot(stack: 'members-missing' | 'valid' = 'members-missing'): PublicationSnapshot {
  return {
    mode: 'daemon',
    intent: { outcome: 'pr', authority: { kind: 'unattended_policy', mode: 'daemon' } },
    implementationEvidence: 'valid',
    shipEvidence: 'valid',
    releaseReadiness: 'valid',
    branchPushed: 'valid',
    pr: { identity: 'one', url: 'https://github.com/acme/widget/pull/7', prose: 'accepted', ready: false },
    shippedRecord: 'valid',
    outcomeRecord: 'missing',
    stack,
  };
}

async function fixture(kind: 'active' | 'admitted' | 'deferred' | 'unreadable') {
  const repo = await mkdtemp(join(tmpdir(), 'leaf-publication-'));
  const git = makeGitRunner(repo);
  await git(['init', '-q', '-b', 'main']);
  await git(['config', 'user.email', 'leaf@example.test']);
  await git(['config', 'user.name', 'Leaf publication']);
  await git(['commit', '--allow-empty', '-qm', 'base']);
  // The real remote-push guard only consults routing for a durable stack.
  await writeSliceTopologyFixture(repo, {
    slug: 'demo',
    sliceMembership: { taskSlices: { one: 1, leaf: 2 }, titles: ['one', 'leaf'] },
    storyOwnership: { S1: 1, S2: 2 },
  });
  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  const ref = routeRecordRefFor('demo', parseRoundId('r1')!);
  const created = await createRouteRecord(repo, 'demo', {
    roundId: parseRoundId('r1')!,
    sealedAuthored: 1,
    kind: 'audit',
    execution: 'leaf',
    items: [{ findingId: 'f1', kind: 'audit', owner: c1, host: c1, reason: 'repair', fallback: [] }],
    allocation: { [c1]: { remTaskIds: ['rem-prd-audit-T1'], blockBodies: ['### Task rem-prd-audit-T1\n'] } },
  });
  if (created.kind !== 'created') throw new Error(JSON.stringify(created));
  if (kind === 'deferred') await git(['commit', '--allow-empty', '-qm', 'deferred leaf repair']);
  const tip = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  const record: RouteRecord = {
    ...created.record,
    phase: kind === 'deferred' ? 'closed' : 'open',
    hosts: { [c1]: kind === 'active' ? 'repairing' : kind === 'admitted' ? 'admitted' : 'done' },
    receipt: emptyUnsettledReceipt(),
    outbox: [],
    ...(kind === 'active'
      ? {
          entry: {
            host: c1,
            owner: c1,
            pinnedBase: head as never,
            tree: (await git(['rev-parse', 'HEAD^{tree}'])).stdout.trim() as never,
          },
        }
      : kind === 'deferred'
        ? { deferred: { [c1]: { host: c1, owner: c1, base: head as never, tip: tip as never } } }
        : {}),
  };
  const blob =
    kind === 'unreadable'
      ? (await git(['hash-object', '-w', '--stdin'], { input: '{not-json' })).stdout.trim()
      : (await git(['hash-object', '-w', '--stdin'], { input: JSON.stringify(record) })).stdout.trim();
  await git(['update-ref', ref, blob]);
  return { repo, git, ref };
}

function realLeafFence(repo: string) {
  return async () => {
    const work = await deferredLeafWork(repo, 'demo');
    if (work.kind !== 'none') throw new StackPublicationHaltError('stack_tip_diverged', formatDeferredLeafWork(work));
  };
}

function publicationEffects(repo: string) {
  return {
    dispatchJudgment: vi.fn(async () => ({ kind: 'accepted' as const })),
    checkRoutedLeafWork: realLeafFence(repo),
    // This production effect owns retained-PR re-draft, child-PR creation,
    // and child pushes; the names make the zero-effect assertion legible.
    redraftAndCreateChildPr: vi.fn(async () => {}),
    authorProse: vi.fn(async () => {}),
    createShippedRecord: vi.fn(async () => {}),
    assembleStack: vi.fn(async () => {}),
    repairPresentation: vi.fn(async () => {}),
    recordOutcome: vi.fn(async () => {}),
  };
}

function assertNoPublicationEffects(effects: ReturnType<typeof publicationEffects>) {
  expect(effects.redraftAndCreateChildPr).not.toHaveBeenCalled();
  expect(effects.authorProse).not.toHaveBeenCalled();
  expect(effects.createShippedRecord).not.toHaveBeenCalled();
  expect(effects.assembleStack).not.toHaveBeenCalled();
  expect(effects.repairPresentation).not.toHaveBeenCalled();
  expect(effects.recordOutcome).not.toHaveBeenCalled();
}

describe('routed leaf publication fence (real local Git)', () => {
  // Covers: task:rem-prd-audit-rem-prd-audit-R7.5, task:rem-prd-audit-rem-prd-audit-R7.6, task:rem-prd-audit-rem-prd-audit-R7.7
  it('blocks active leaf work before every publication effect, including retry', async () => {
    const subject = await fixture('active');
    const establishChildPrs = vi.fn(async () => {});
    try {
      for (const _ of [0, 1]) {
        const result = await advanceFinishPublication({
          observe: async () => snapshot(),
          effects: {
            dispatchJudgment: async () => ({ kind: 'accepted' }),
            checkRoutedLeafWork: realLeafFence(subject.repo),
            establishChildPrs,
          },
        });
        expect(result).toMatchObject({ kind: 'human_required', reason: 'stack_tip_diverged' });
      }
      expect(establishChildPrs).not.toHaveBeenCalled();
    } finally {
      await rm(subject.repo, { recursive: true, force: true });
    }
  });

  it.each(['active', 'deferred'] as const)(
    'blocks %s leaf work before every publication effect, including restart retry',
    async (kind) => {
      const subject = await fixture(kind);
      const effects = publicationEffects(subject.repo);
      try {
        for (const attempt of [0, 1]) {
          const result = await advanceFinishPublication({
            observe: async () => snapshot(),
            effects: { ...effects, establishChildPrs: effects.redraftAndCreateChildPr },
          });
          expect(result).toMatchObject({ kind: 'human_required', reason: 'stack_tip_diverged' });
          expect('detail' in result && result.detail).toContain('round r1 host 1 owner 1 range');
          expect('detail' in result && result.detail).toContain('#3860');
          expect(attempt).toBeLessThan(2);
        }
        assertNoPublicationEffects(effects);
      } finally {
        await rm(subject.repo, { recursive: true, force: true });
      }
    },
  );

  // Covers: task:rem-as-built-R7.4
  it('refuses a direct engine push for an admitted leaf round before host entry', async () => {
    const subject = await fixture('admitted');
    const push = vi.fn(async () => ({ stdout: '' }));
    const mutation = {
      provenance: {
        repository: 'acme/widget',
        defaultBranch: 'main',
        specBranch: 'feat/daemon-demo',
        featureMarker: '.docs/specs/demo.md',
        publication: 'initial' as const,
      },
      dependencies: {
        resolveMachineOwner: async () => ({ resolved: true as const, id: 'leaf-bot' }),
        provenanceDiscovery: {
          readCommittedRecords: async () => [{ path: '.docs/specs/demo.md', content: 'Owner: leaf-bot\n' }],
        },
      },
    };
    try {
      const preEntry = await deferredLeafWork(subject.repo, 'demo');
      expect(preEntry).toMatchObject({ kind: 'active', roundId: 'r1', host: 1, owner: 1 });
      if (preEntry.kind === 'active') expect(formatDeferredLeafWork(preEntry)).toContain('awaiting host entry');

      const result = await executeRemoteGit(['push', 'origin', 'HEAD:refs/heads/feat/daemon-demo'], {
        cwd: subject.repo,
        config: async () => ({ stdout: 'git@github.com:acme/widget.git\n' }),
        runRemoteGit: push,
        mutation,
      });
      expect(result).toMatchObject({
        kind: 'refused',
        reason: 'active-leaf-work',
        members: [{ position: 1 }],
        active: { roundId: 'r1', host: 1, owner: 1 },
      });
      expect(push).not.toHaveBeenCalled();
    } finally {
      await rm(subject.repo, { recursive: true, force: true });
    }
  });

  // Covers: task:rem-prd-audit-rem-prd-audit-R7.7
  it.each(['active', 'deferred'] as const)(
    'refuses a direct engine push for %s leaf work on initial and restarted attempts',
    async (kind) => {
      const subject = await fixture(kind);
      const push = vi.fn(async () => ({ stdout: '' }));
      const mutation = {
        provenance: {
          repository: 'acme/widget',
          defaultBranch: 'main',
          specBranch: 'feat/daemon-demo',
          featureMarker: '.docs/specs/demo.md',
          publication: 'initial' as const,
        },
        dependencies: {
          resolveMachineOwner: async () => ({ resolved: true as const, id: 'leaf-bot' }),
          provenanceDiscovery: {
            readCommittedRecords: async () => [{ path: '.docs/specs/demo.md', content: 'Owner: leaf-bot\n' }],
          },
        },
      };
      try {
        for (const _ of [0, 1]) {
          const result = await executeRemoteGit(['push', 'origin', 'HEAD:refs/heads/feat/daemon-demo'], {
            cwd: subject.repo,
            config: async () => ({ stdout: 'git@github.com:acme/widget.git\n' }),
            runRemoteGit: push,
            mutation,
          });
          expect(result).toMatchObject({
            kind: 'refused',
            reason: kind === 'active' ? 'active-leaf-work' : 'deferred-leaf-placement',
          });
        }
        expect(push).not.toHaveBeenCalled();
      } finally {
        await rm(subject.repo, { recursive: true, force: true });
      }
    },
  );

  // Covers: task:rem-prd-audit-rem-prd-audit-R7.8, task:rem-prd-audit-rem-prd-audit-R7.9
  it('names a real unreadable route ref and makes zero resumed-publication effects', async () => {
    const subject = await fixture('unreadable');
    const effects = publicationEffects(subject.repo);
    try {
      const result = await advanceFinishPublication({
        // A resumed FINISH sees the leaf and child closures already pushed.
        // The route guard must still run before any later publication phase.
        observe: async () => snapshot('valid'),
        effects: { ...effects, establishChildPrs: effects.redraftAndCreateChildPr },
      });
      expect(result).toMatchObject({ kind: 'human_required', reason: 'stack_tip_diverged' });
      expect('detail' in result && result.detail).toContain('r1');
      expect('detail' in result && result.detail).toContain('#3860');
      assertNoPublicationEffects(effects);
    } finally {
      await rm(subject.repo, { recursive: true, force: true });
    }
  });

  it('allows a clean legacy stack to reach the existing child-publication adapter', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'leaf-publication-clean-'));
    const git = makeGitRunner(repo);
    await git(['init', '-q', '-b', 'main']);
    const establishChildPrs = vi.fn(async () => {});
    let observations = 0;
    try {
      const result = await advanceFinishPublication({
        observe: async () => (++observations === 1 ? snapshot('members-missing') : snapshot('valid')),
        effects: {
          dispatchJudgment: async () => ({ kind: 'accepted' }),
          checkRoutedLeafWork: realLeafFence(repo),
          establishChildPrs,
        },
      });
      expect(result).toEqual({ kind: 'advanced', transition: 'establish_child_prs' });
      expect(establishChildPrs).toHaveBeenCalledTimes(1);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});
