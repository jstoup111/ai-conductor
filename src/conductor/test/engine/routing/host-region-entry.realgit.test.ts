// Covers: task:7, task:16, task:48
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseChildId } from '../../../src/engine/child-context.js';
import { leafBranchFor } from '../../../src/engine/feature-branch-identity.js';
import { readVerdict } from '../../../src/engine/gate-verdicts.js';
import { readKickbackLedger } from '../../../src/engine/kickback-ledger.js';
import { makeGitRunner, type GitRunner } from '../../../src/engine/rebase.js';
import { writeFrozenBlocks } from '../../../src/engine/remediation-append.js';
import {
  captureFallbackValidatorHandoff,
  deliverFallbackValidatorHandoffs,
  enterHostRegion,
  hostCarriesTasklessObligation,
} from '../../../src/engine/routing/host-region-entry.js';
import { completeRerouteSync, rerouteRound } from '../../../src/engine/routing/prerequisite-claim.js';
import { admitRound } from '../../../src/engine/routing/round-admission.js';
import {
  createRouteRecord,
  readRouteRecord,
  writeRoutingTransaction,
} from '../../../src/engine/routing/route-record-store.js';
import { closureRefFor, revalidationQueueRefFor } from '../../../src/engine/routing/routing-refs.js';
import { parseRoundId, type RouteRecord } from '../../../src/engine/routing/route-types.js';
import { writeRestackJournalBlob, type RestackJournal } from '../../../src/engine/restack/restack-journal.js';
import type { RestackOpId } from '../../../src/engine/restack/restack-types.js';
import { parseCommitSha } from '../../../src/engine/restack/restack-types.js';
import { seedTaskStatus } from '../../../src/engine/task-seed.js';
import { ConductorEventEmitter } from '../../../src/ui/events.js';

const child = parseChildId(1)!;
const child2 = parseChildId(2)!;
const child4 = parseChildId(4)!;
const roundId = parseRoundId('r1')!;
const planPath = '.docs/plans/demo.md';
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(
  kind: RouteRecord['kind'] = 'audit',
  options: { readonly host?: typeof child; readonly taskless?: boolean; readonly retryHint?: string } = {},
) {
  const host = options.host ?? child;
  const repo = await mkdtemp(join(tmpdir(), 'host-region-entry-'));
  roots.push(repo);
  const git = makeGitRunner(repo);
  await git(['init', '-q', '-b', 'main']);
  // This fixture is removed immediately after each case. Keep Git from
  // detaching maintenance that can still create paths under .git during
  // teardown, racing the recursive remove in afterEach.
  await git(['config', 'maintenance.auto', 'false']);
  await git(['config', 'gc.auto', '0']);
  await git(['config', 'user.email', 'host-region@example.invalid']);
  await git(['config', 'user.name', 'Host region']);
  await writeFile(join(repo, '.gitignore'), '.pipeline/\n');
  await mkdir(join(repo, '.docs', 'plans'), { recursive: true });
  await writeFile(join(repo, planPath), '### Task T1: Existing work\n');
  await git(['add', '.gitignore', planPath]);
  await git(['commit', '-qm', 'ignore pipeline']);
  await git(['checkout', '-qb', 'feat/c1/demo']);
  await writeFile(join(repo, 'child.txt'), 'closed child\n');
  await git(['add', 'child.txt']);
  await git(['commit', '-qm', 'closed child']);
  const closure = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  await git(['update-ref', closureRefFor('demo', child), closure]);
  if (host !== child) {
    await git(['checkout', '-qb', `feat/c${host}/demo`, closure]);
    await writeFile(join(repo, `child-${host}.txt`), `closed child ${host}\n`);
    await git(['add', `child-${host}.txt`]);
    await git(['commit', '-qm', `closed child ${host}`]);
    const hostClosure = (await git(['rev-parse', 'HEAD'])).stdout.trim();
    await git(['update-ref', closureRefFor('demo', host), hostClosure]);
  }
  await git(['checkout', '-qb', leafBranchFor('demo')]);
  await writeFile(join(repo, 'leaf.txt'), 'leaf\n');
  await git(['add', 'leaf.txt']);
  await git(['commit', '-qm', 'leaf']);
  await mkdir(join(repo, '.pipeline', 'children', String(host)), { recursive: true });
  await writeFile(join(repo, '.pipeline', 'conduct-state.json'), JSON.stringify({ feature_desc: 'demo' }));
  await writeFile(
    join(repo, '.pipeline', 'children', String(host), 'conduct-state.json'),
    JSON.stringify({
      acceptance_specs: 'done',
      build: 'done',
      test_suite: 'done',
      build_review: 'done',
    }),
  );
  const created = await createRouteRecord(repo, 'demo', {
    roundId,
    ...(kind === 'revalidate' ? { kind } : { kind, sealedAuthored: 1 }),
    items: [
      {
        findingId: options.taskless ? 'manual-test-fail' : 'finding',
        kind,
        owner: host,
        host,
        reason: 'task-slice',
        fallback: [],
      },
    ],
    allocation: {
      [host]: {
        remTaskIds: options.taskless ? [] : ['rem-prd-audit-T1'],
        blockBodies: options.taskless
          ? []
          : ['### Task rem-prd-audit-T1: Repair routed task\n' + '**Child:** 1\n' + '**Round:** r1\n'],
        ...(options.retryHint === undefined ? {} : { retryHint: options.retryHint }),
      },
    },
  });
  if (created.kind !== 'created') throw new Error(`create route record: ${created.kind}`);
  const admitted = await admitRound(repo, 'demo', created.record, host, { git });
  if (admitted.kind !== 'admitted') throw new Error(`admit route record: ${admitted.detail}`);
  return { repo, git, closure, host };
}

function entered(subject: Awaited<ReturnType<typeof fixture>>, git: GitRunner = subject.git) {
  return enterHostRegion({
    worktree: subject.repo,
    slug: 'demo',
    roundId,
    host: subject.host,
    emitter: new ConductorEventEmitter(),
    git,
    planPath,
  });
}

async function queueRevalidation(subject: Awaited<ReturnType<typeof fixture>>) {
  const closure = (await subject.git(['rev-parse', closureRefFor('demo', subject.host)])).stdout.trim();
  const blob = (
    await subject.git(['hash-object', '-w', '--stdin'], {
      input: JSON.stringify({
        generation: 1,
        entries: [
          {
            child: subject.host,
            position: subject.host,
            closureSha: closure,
            gates: ['build'],
            replay: { oldParent: closure, newParent: closure },
            state: 'queued',
          },
        ],
        outbox: [],
      }),
    })
  ).stdout.trim();
  await subject.git(['update-ref', revalidationQueueRefFor('demo'), blob]);
}

async function completeHostTask(subject: Awaited<ReturnType<typeof fixture>>) {
  await subject.git(['checkout', `feat/c${subject.host}/demo`]);
  await writeFile(join(subject.repo, 'completed-task.txt'), 'complete\n');
  await subject.git(['add', 'completed-task.txt']);
  await subject.git(['commit', '-qm', 'complete authored task', '-m', 'Task: T1']);
  await subject.git([
    'update-ref',
    closureRefFor('demo', subject.host),
    (await subject.git(['rev-parse', 'HEAD'])).stdout.trim(),
  ]);
  await subject.git(['checkout', leafBranchFor('demo')]);
}

describe('routed host region entry (real local Git)', () => {
  // Covers: task:11
  it('enters a complete revalidate host without deriving or settling BUILD at region entry', async () => {
    const subject = await fixture('revalidate', { taskless: true });
    await completeHostTask(subject);
    await queueRevalidation(subject);

    await expect(entered(subject)).resolves.toMatchObject({ kind: 'entered' });
    await expect(readFile(join(subject.repo, '.pipeline', 'HALT'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      readFile(join(subject.repo, '.pipeline', 'children', '1', 'conduct-state.json'), 'utf8').then(JSON.parse),
    ).resolves.toMatchObject({ build: 'pending' });
    await expect(readVerdict(subject.repo, 'build', child)).resolves.toBeNull();
  });

  // Covers: task:3
  it('durably captures committed and outstanding fallback product edits without capturing validator evidence', async () => {
    const subject = await fixture();
    await writeFile(join(subject.repo, 'edited.txt'), 'before\n');
    await writeFile(join(subject.repo, 'removed.txt'), 'remove me\n');
    await subject.git(['add', 'edited.txt', 'removed.txt']);
    await subject.git(['commit', '-qm', 'baseline product']);
    const revision = (await subject.git(['rev-parse', 'HEAD'])).stdout.trim();

    await writeFile(join(subject.repo, 'edited.txt'), 'committed\n');
    await subject.git(['add', 'edited.txt']);
    await subject.git(['commit', '-qm', 'fallback committed edit']);
    await writeFile(join(subject.repo, 'removed.txt'), 'staged replacement\n');
    await subject.git(['add', 'removed.txt']);
    await writeFile(join(subject.repo, 'edited.txt'), 'unstaged replacement\n');
    await writeFile(join(subject.repo, 'new.bin'), Buffer.from([0, 1, 2, 3]));
    await chmod(join(subject.repo, 'new.bin'), 0o755);
    await writeFile(join(subject.repo, '.pipeline', 'validator-evidence.md'), 'owned evidence\n');

    await expect(
      captureFallbackValidatorHandoff({
        fallbackRoot: subject.repo,
        evidenceRoot: join(subject.repo, '.pipeline'),
        id: 'fallback-1',
        revision,
        step: 'manual_test',
        git: subject.git,
      }),
    ).resolves.toMatchObject({ kind: 'captured' });

    const captured = JSON.parse(
      await readFile(join(subject.repo, '.pipeline', 'fallback-validator-handoffs', 'fallback-1.json'), 'utf8'),
    );
    expect(captured).toMatchObject({ version: 1, id: 'fallback-1', revision, step: 'manual_test', state: 'captured' });
    expect(captured.patch).toContain('committed');
    expect(captured.patch).toContain('staged replacement');
    expect(captured.patch).toContain('unstaged replacement');
    expect(captured.additions).toEqual([
      { path: 'new.bin', mode: 0o755, bytes: Buffer.from([0, 1, 2, 3]).toString('base64') },
    ]);

    const capturedRaw = await readFile(
      join(subject.repo, '.pipeline', 'fallback-validator-handoffs', 'fallback-1.json'),
      'utf8',
    );
    await writeFile(join(subject.repo, 'operator.txt'), 'operator bytes\n');
    await subject.git(['add', 'operator.txt']);
    await expect(deliverFallbackValidatorHandoffs({ worktree: subject.repo, host: child2 })).resolves.toEqual({
      kind: 'delivered',
      ids: ['fallback-1'],
    });
    await expect(
      readFile(
        join(subject.repo, '.pipeline', 'children', '2', 'fallback-validator-handoffs', 'fallback-1.json'),
        'utf8',
      ),
    ).resolves.toBe(capturedRaw);
    await expect(readFile(join(subject.repo, 'operator.txt'), 'utf8')).resolves.toBe('operator bytes\n');
    await expect(subject.git(['diff', '--cached', '--name-only'])).resolves.toMatchObject({
      stdout: expect.stringContaining('operator.txt'),
    });
    await expect(deliverFallbackValidatorHandoffs({ worktree: subject.repo, host: child2 })).resolves.toEqual({
      kind: 'delivered',
      ids: [],
    });
  });

  // Covers: task:3
  it('recovers fallback handoff delivery across interruptions without touching the routed owner index', async () => {
    const subject = await fixture('audit', { host: child2 });
    await writeFile(join(subject.repo, 'product.txt'), 'base\n');
    await subject.git(['add', 'product.txt']);
    await subject.git(['commit', '-qm', 'baseline product']);
    const revision = (await subject.git(['rev-parse', 'HEAD'])).stdout.trim();
    await writeFile(join(subject.repo, 'product.txt'), 'validator edit\n');

    // An interruption before cleanup leaves the atomically captured receipt as
    // the recovery source. An operator's staged bytes are unrelated and must
    // remain exactly as they were while that receipt is delivered.
    await expect(
      captureFallbackValidatorHandoff({
        fallbackRoot: subject.repo,
        evidenceRoot: join(subject.repo, '.pipeline'),
        id: 'interrupted-handoff',
        revision,
        step: 'manual_test',
        git: subject.git,
      }),
    ).resolves.toMatchObject({ kind: 'captured' });
    await writeFile(join(subject.repo, 'operator.txt'), 'operator bytes\n');
    await subject.git(['add', 'operator.txt']);

    const source = join(subject.repo, '.pipeline', 'fallback-validator-handoffs', 'interrupted-handoff.json');
    const receipt = await readFile(source, 'utf8');
    const destination = join(
      subject.repo,
      '.pipeline',
      'children',
      String(child2),
      'fallback-validator-handoffs',
      'interrupted-handoff.json',
    );

    // Simulate a second interruption after the durable copy but before the
    // source acknowledgement. Recovery must recognize the exact copy, mark
    // the source delivered, and never duplicate or apply product bytes itself.
    await mkdir(join(subject.repo, '.pipeline', 'children', String(child2), 'fallback-validator-handoffs'), {
      recursive: true,
    });
    await writeFile(destination, receipt);
    await expect(deliverFallbackValidatorHandoffs({ worktree: subject.repo, host: child2 })).resolves.toEqual({
      kind: 'delivered',
      ids: ['interrupted-handoff'],
    });
    await expect(readFile(destination, 'utf8')).resolves.toBe(receipt);
    await expect(readFile(source, 'utf8')).resolves.toContain('"state":"delivered"');
    await expect(subject.git(['diff', '--cached', '--name-only'])).resolves.toMatchObject({
      stdout: expect.stringContaining('operator.txt'),
    });
    await expect(readFile(join(subject.repo, 'product.txt'), 'utf8')).resolves.toBe('validator edit\n');
    await expect(deliverFallbackValidatorHandoffs({ worktree: subject.repo, host: child2 })).resolves.toEqual({
      kind: 'delivered',
      ids: [],
    });
  });

  // Covers: task:3
  it('preserves captured fallback edits and restages BUILD verification when the routed owner enters its region', async () => {
    const subject = await fixture();
    const handoff = {
      version: 1,
      id: 'fallback-entry',
      revision: subject.closure,
      step: 'manual_test',
      patch: 'diff --git a/product.txt b/product.txt\n+fallback product edit\n',
      additions: [{ path: 'added.txt', mode: 0o644, bytes: Buffer.from('fallback addition\n').toString('base64') }],
      state: 'captured',
    };
    await mkdir(join(subject.repo, '.pipeline', 'fallback-validator-handoffs'), { recursive: true });
    await writeFile(
      join(subject.repo, '.pipeline', 'fallback-validator-handoffs', 'fallback-entry.json'),
      JSON.stringify(handoff) + '\n',
    );

    await expect(entered(subject)).resolves.toMatchObject({ kind: 'entered' });
    await expect(
      readFile(
        join(
          subject.repo,
          '.pipeline',
          'children',
          String(child),
          'fallback-validator-handoffs',
          'fallback-entry.json',
        ),
        'utf8',
      ),
    ).resolves.toBe(JSON.stringify(handoff) + '\n');
    await expect(
      readFile(join(subject.repo, '.pipeline', 'fallback-validator-handoffs', 'fallback-entry.json'), 'utf8'),
    ).resolves.toContain('"state":"delivered"');
    // A routed fallback edit reopens the whole BUILD verification chain. SHIP
    // cannot consume its validators while the required BUILD gates are pending.
    await expect(
      readFile(join(subject.repo, '.pipeline', 'children', String(child), 'conduct-state.json'), 'utf8').then(
        JSON.parse,
      ),
    ).resolves.toMatchObject({
      build: 'pending',
      test_suite: 'pending',
      build_review: 'pending',
    });
  });

  // Covers: task:1
  it('enters taskless manual-test and custom-step obligations despite complete authored BUILD work', async () => {
    const manualTest = await fixture('audit', { host: child4, taskless: true, retryHint: 'FAIL: screenshot differs' });
    const customStep = await fixture('audit', { host: child2, taskless: true });
    const complete = vi.fn(async () => ({ done: true }));

    await expect(
      enterHostRegion({
        worktree: manualTest.repo,
        slug: 'demo',
        roundId,
        host: child4,
        emitter: new ConductorEventEmitter(),
        git: manualTest.git,
        planPath,
        checkCompletion: complete,
      }),
    ).resolves.toMatchObject({ kind: 'entered' });
    await expect(readRouteRecord(manualTest.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { hosts: { 4: 'repairing' } },
    });

    await expect(
      enterHostRegion({
        worktree: customStep.repo,
        slug: 'demo',
        roundId,
        host: child2,
        emitter: new ConductorEventEmitter(),
        git: customStep.git,
        planPath,
        checkCompletion: complete,
      }),
    ).resolves.toMatchObject({ kind: 'entered' });
    await expect(readRouteRecord(customStep.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { hosts: { 2: 'repairing' } },
    });
    expect(complete).not.toHaveBeenCalled();
  });

  // Covers: task:1
  it('keeps the completion-derived no-op for an admitted host without a hosted item', async () => {
    const subject = await fixture('audit', { host: child4, taskless: true, retryHint: 'FAIL: stale evidence' });
    const stored = await readRouteRecord(subject.repo, 'demo', roundId);
    if (stored.kind !== 'record') throw new Error('missing record');
    const withoutHostedItem: RouteRecord = {
      ...stored.record,
      items: [{ ...stored.record.items[0]!, host: child }],
    };
    await expect(
      writeRoutingTransaction(subject.repo, 'demo', [
        { kind: 'update-record', previous: stored, record: withoutHostedItem },
      ]),
    ).resolves.toEqual({ kind: 'updated' });

    await expect(
      enterHostRegion({
        worktree: subject.repo,
        slug: 'demo',
        roundId,
        host: child4,
        emitter: new ConductorEventEmitter(),
        git: subject.git,
        planPath,
        checkCompletion: async () => ({ done: true }),
      }),
    ).resolves.toMatchObject({
      kind: 'derived-already-complete',
      detail: expect.stringContaining('has no dispatchable BUILD work'),
    });
    await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { hosts: { 4: 'admitted' } },
    });
  });

  // Covers: task:1
  it('does not treat task-bound hosts as taskless obligations even with a retry hint', async () => {
    const subject = await fixture('audit', { host: child4, taskless: true, retryHint: 'FAIL: stale evidence' });
    const stored = await readRouteRecord(subject.repo, 'demo', roundId);
    if (stored.kind !== 'record') throw new Error('missing record');
    expect(
      hostCarriesTasklessObligation(
        {
          ...stored.record,
          allocation: { [child4]: { ...stored.record.allocation[child4]!, remTaskIds: ['rem-prd-audit-T1'] } },
        },
        child4,
      ),
    ).toBe(false);
    expect(
      hostCarriesTasklessObligation(
        {
          ...stored.record,
          items: [{ ...stored.record.items[0]!, existingTask: true, taskIds: ['T1'] }],
        },
        child4,
      ),
    ).toBe(false);
  });

  // Covers: task:48
  it('pins the closed host base before switching and restages only its region', async () => {
    const subject = await fixture();
    const calls: Array<{ readonly args: readonly string[]; readonly input?: string }> = [];
    const traced: GitRunner = async (args, options) => {
      calls.push({ args, input: options?.input });
      return subject.git(args, options);
    };

    await expect(entered(subject, traced)).resolves.toMatchObject({ kind: 'entered', pinnedBase: subject.closure });
    await expect(subject.git(['symbolic-ref', '--short', 'HEAD'])).resolves.toMatchObject({ stdout: 'feat/c1/demo' });
    await expect(
      readFile(join(subject.repo, '.pipeline', 'children', '1', 'conduct-state.json'), 'utf8').then(JSON.parse),
    ).resolves.toMatchObject({
      acceptance_specs: 'pending',
      build: 'pending',
      test_suite: 'pending',
      build_review: 'pending',
    });
    await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { hosts: { 1: 'repairing' }, entry: { pinnedBase: subject.closure } },
    });
    const pin = calls.findIndex((call) => call.args[0] === 'update-ref' && call.args[1] === '--stdin');
    const switchCall = calls.findIndex((call) => call.args[0] === 'switch');
    expect(pin).toBeGreaterThanOrEqual(0);
    expect(switchCall).toBeGreaterThan(pin);
    expect(calls.some((call) => call.args[0] === 'commit')).toBe(false);
  });

  // Covers: task:48
  it('keeps an admitted host untouched on a dirty-tree refusal and reuses a crash-surviving pin', async () => {
    const subject = await fixture();
    await writeFile(join(subject.repo, 'dirty.txt'), 'uncommitted\n');
    await expect(entered(subject)).resolves.toMatchObject({
      kind: 'refused',
      detail: expect.stringContaining('dirty.txt'),
    });
    await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { hosts: { 1: 'admitted' }, entry: { pinnedBase: subject.closure } },
    });
    await subject.git(['clean', '-fq']);

    const second = await fixture();
    let pinned = false;
    const crashing: GitRunner = async (args, options) => {
      const result = await second.git(args, options);
      if (!pinned && args[0] === 'update-ref' && args[1] === '--stdin') pinned = true;
      if (pinned && args[0] === 'symbolic-ref') throw new Error('crash after pin');
      return result;
    };
    await expect(entered(second, crashing)).resolves.toMatchObject({
      kind: 'refused',
      detail: 'cannot determine current branch before host switch',
    });
    const afterCrash = await readRouteRecord(second.repo, 'demo', roundId);
    if (afterCrash.kind !== 'record') throw new Error('missing record after crash');
    await expect(entered(second)).resolves.toMatchObject({
      kind: 'entered',
      pinnedBase: afterCrash.record.entry?.pinnedBase,
    });
    await expect(readRouteRecord(second.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { entry: { pinnedBase: afterCrash.record.entry?.pinnedBase } },
    });
  });

  // Covers: task:48
  it('switches a repairing host to its branch and returns resume without restaging or committing', async () => {
    const subject = await fixture();
    await expect(entered(subject)).resolves.toMatchObject({ kind: 'entered' });
    const stored = await readRouteRecord(subject.repo, 'demo', roundId);
    if (stored.kind !== 'record') throw new Error('missing record');
    const repairing: RouteRecord = { ...stored.record, hosts: { ...stored.record.hosts, [child]: 'repairing' } };
    await expect(
      writeRoutingTransaction(subject.repo, 'demo', [{ kind: 'update-record', previous: stored, record: repairing }]),
    ).resolves.toEqual({ kind: 'updated' });
    const before = await readFile(join(subject.repo, '.pipeline', 'children', '1', 'conduct-state.json'), 'utf8');
    const commits = (await subject.git(['rev-list', '--count', 'HEAD'])).stdout;
    await subject.git(['switch', leafBranchFor('demo')]);

    await expect(entered(subject)).resolves.toMatchObject({ kind: 'resume', pinnedBase: subject.closure });
    await expect(subject.git(['symbolic-ref', '--short', 'HEAD'])).resolves.toMatchObject({ stdout: 'feat/c1/demo' });
    await expect(
      readFile(join(subject.repo, '.pipeline', 'children', '1', 'conduct-state.json'), 'utf8'),
    ).resolves.toBe(before);
    await expect(subject.git(['rev-list', '--count', 'HEAD'])).resolves.toMatchObject({ stdout: commits });
  });

  it('pins the reroute destination against its own closed base, not the source entry', async () => {
    const subject = await fixture();
    await subject.git(['checkout', '-qb', 'feat/c2/demo', subject.closure]);
    await writeFile(join(subject.repo, 'child-2.txt'), 'closed child 2\n');
    await subject.git(['add', 'child-2.txt']);
    await subject.git(['commit', '-qm', 'closed child 2']);
    const closed2 = (await subject.git(['rev-parse', 'HEAD'])).stdout.trim();
    await subject.git(['update-ref', closureRefFor('demo', child2), closed2]);
    await subject.git(['switch', leafBranchFor('demo')]);
    await mkdir(join(subject.repo, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(
      join(subject.repo, '.pipeline', 'children', '2', 'conduct-state.json'),
      JSON.stringify({
        acceptance_specs: 'done',
        build: 'done',
        test_suite: 'done',
        build_review: 'done',
      }),
    );

    await expect(entered(subject)).resolves.toMatchObject({ kind: 'entered', pinnedBase: subject.closure });
    await expect(
      rerouteRound({
        worktree: subject.repo,
        slug: 'demo',
        roundId,
        from: child,
        to: child2,
        evidence: ['child-2'],
        git: subject.git,
      }),
    ).resolves.toMatchObject({ kind: 'rerouted' });
    await expect(
      completeRerouteSync({ worktree: subject.repo, slug: 'demo', roundId, git: subject.git }),
    ).resolves.toMatchObject({ kind: 'completed' });

    await expect(
      enterHostRegion({
        worktree: subject.repo,
        slug: 'demo',
        roundId,
        host: child2,
        emitter: new ConductorEventEmitter(),
        git: subject.git,
        planPath,
      }),
    ).resolves.toMatchObject({ kind: 'entered', pinnedBase: closed2 });
    await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { entry: { host: 2, pinnedBase: closed2 } },
    });
  });

  // Covers: task:48
  // Covers: task:11
  it('refuses a revalidate host without a queue entry and any non-terminal restack journal', async () => {
    const revalidate = await fixture('revalidate');
    await expect(entered(revalidate)).resolves.toMatchObject({
      kind: 'refused',
      detail: 'revalidate host 1 has no queued entry to pin',
    });

    const subject = await fixture();
    const journal: RestackJournal = {
      opId: 'host-region-entry' as RestackOpId,
      cause: 'feature-repair',
      committer: { name: 'Host region', email: 'host-region@example.invalid', date: '2030-01-01T00:00:00Z' },
      dirtyPaths: [],
      refs: [],
      ranges: [],
      children: [],
      state: 'moved',
      owner: { host: 'test', pid: 1, processStartTime: '1' },
    };
    const blob = await writeRestackJournalBlob(subject.repo, journal, { git: subject.git });
    await subject.git(['update-ref', 'refs/conductor/demo/restack/journal', blob]);
    await expect(entered(subject)).resolves.toMatchObject({
      kind: 'refused',
      detail: expect.stringContaining('non-terminal'),
    });
    const untouched = await readRouteRecord(subject.repo, 'demo', roundId);
    expect(untouched).toMatchObject({ kind: 'record' });
    if (untouched.kind === 'record') expect(untouched.record).not.toHaveProperty('entry');
  });

  // Covers: task:49
  it('writes the frozen body verbatim, seeds it, and moves the host to repairing after its append commit', async () => {
    const subject = await fixture();

    await expect(entered(subject)).resolves.toMatchObject({ kind: 'entered' });

    const plan = await readFile(join(subject.repo, planPath), 'utf8');
    const body = '### Task rem-prd-audit-T1: Repair routed task\n**Child:** 1\n**Round:** r1\n';
    expect(plan).toContain(body);
    await expect(
      subject.git(['show', '-s', '--format=%(trailers:key=Round,valueonly)', 'HEAD']),
    ).resolves.toMatchObject({ stdout: 'r1\n' });
    await expect(
      readFile(join(subject.repo, '.pipeline', 'task-status.json'), 'utf8').then(JSON.parse),
    ).resolves.toMatchObject({
      tasks: expect.arrayContaining([expect.objectContaining({ id: 'rem-prd-audit-T1', status: 'pending' })]),
    });
    const record = await readRouteRecord(subject.repo, 'demo', roundId);
    expect(record).toMatchObject({ kind: 'record', record: { hosts: { 1: 'repairing' } } });
    if (record.kind !== 'record') throw new Error('missing route record');
    expect(record.record.outbox).toContainEqual(
      expect.objectContaining({
        event: expect.objectContaining({ type: 'routed_repair_phase', phase: 'repairing', credit: true }),
      }),
    );
    await expect(readKickbackLedger(subject.repo, child)).resolves.toMatchObject({
      routedRepairCredit: { roundId: 'r1' },
    });
  });

  // Covers: task:49
  it('replays identical frozen blocks without appending or committing, and refuses an unallocated body', async () => {
    const subject = await fixture();
    const stored = await readRouteRecord(subject.repo, 'demo', roundId);
    if (stored.kind !== 'record') throw new Error('missing record');
    const allocation = stored.record.allocation[child]!;
    const first = await writeFrozenBlocks({
      worktree: subject.repo,
      planPath,
      roundId,
      host: child,
      allocation,
      slug: 'demo',
      git: subject.git,
    });
    expect(first).toMatchObject({ kind: 'written' });
    const head = (await subject.git(['rev-parse', 'HEAD'])).stdout;
    const before = await readFile(join(subject.repo, planPath), 'utf8');

    await expect(
      writeFrozenBlocks({
        worktree: subject.repo,
        planPath,
        roundId,
        host: child,
        allocation,
        slug: 'demo',
        git: subject.git,
      }),
    ).resolves.toMatchObject({ kind: 'noop' });
    await expect(readFile(join(subject.repo, planPath), 'utf8')).resolves.toBe(before);
    await expect(subject.git(['rev-parse', 'HEAD'])).resolves.toMatchObject({ stdout: head });

    await expect(
      writeFrozenBlocks({
        worktree: subject.repo,
        planPath,
        roundId,
        host: child,
        slug: 'demo',
        git: subject.git,
        allocation: {
          remTaskIds: ['rem-prd-audit-T1'],
          blockBodies: ['### Task rem-prd-audit-other: Wrong allocation\n'],
        },
      }),
    ).resolves.toMatchObject({ kind: 'refused', detail: expect.stringContaining('rem-prd-audit-other') });
  });

  // Covers: task:49, task:50
  it.each([
    [
      'a task-shaped line inside fenced code',
      [
        '### Task rem-prd-audit-T1: Repair routed task',
        '```md',
        '### Task rem-prd-audit-T1: illustration only',
        '```',
        '**Child:** 1',
        '**Round:** r1',
        '',
      ].join('\n'),
    ],
    [
      'a supported heading variant',
      ['## Task rem-prd-audit-T1 — Repair routed task', '**Child:** 1', '**Round:** r1', ''].join('\n'),
    ],
  ])(
    'replays a frozen block containing %s without appending or committing, and halts on a different body',
    async (_caseName, block) => {
      const subject = await fixture();
      await writeFile(join(subject.repo, planPath), `### Task T1: Existing work\n\n${block}`);
      await subject.git(['add', planPath]);
      await subject.git(['commit', '-qm', 'seed stored frozen block']);
      const head = (await subject.git(['rev-parse', 'HEAD'])).stdout;
      const allocation = { remTaskIds: ['rem-prd-audit-T1'], blockBodies: [block] };

      await expect(
        writeFrozenBlocks({
          worktree: subject.repo,
          planPath,
          roundId,
          host: child,
          allocation,
          slug: 'demo',
          git: subject.git,
        }),
      ).resolves.toEqual({ kind: 'noop' });
      await expect(subject.git(['rev-parse', 'HEAD'])).resolves.toMatchObject({ stdout: head });

      const different = block.replace('Repair routed task', 'Different routed task');
      await expect(
        writeFrozenBlocks({
          worktree: subject.repo,
          planPath,
          roundId,
          host: child,
          slug: 'demo',
          git: subject.git,
          allocation: { remTaskIds: ['rem-prd-audit-T1'], blockBodies: [different] },
        }),
      ).resolves.toMatchObject({ kind: 'halted', detail: expect.stringContaining('rem-prd-audit-T1') });
      await expect(subject.git(['rev-parse', 'HEAD'])).resolves.toMatchObject({ stdout: head });
    },
  );

  // Covers: task:49
  it('restores the plan when the guarded append is refused by a moving restack journal', async () => {
    const subject = await fixture();
    const stored = await readRouteRecord(subject.repo, 'demo', roundId);
    if (stored.kind !== 'record') throw new Error('missing record');
    const beforePlan = await readFile(join(subject.repo, planPath), 'utf8');
    const journal: RestackJournal = {
      opId: 'frozen-append' as RestackOpId,
      cause: 'feature-repair',
      committer: { name: 'Host region', email: 'host-region@example.invalid', date: '2030-01-01T00:00:00Z' },
      dirtyPaths: [],
      refs: [],
      ranges: [],
      children: [],
      state: 'moved',
      owner: { host: 'test', pid: 1, processStartTime: '1' },
    };
    const blob = await writeRestackJournalBlob(subject.repo, journal, { git: subject.git });
    await subject.git(['update-ref', 'refs/conductor/demo/restack/journal', blob]);

    await expect(
      writeFrozenBlocks({
        worktree: subject.repo,
        planPath,
        roundId,
        host: child,
        slug: 'demo',
        allocation: stored.record.allocation[child]!,
        git: subject.git,
      }),
    ).resolves.toMatchObject({ kind: 'refused', detail: expect.stringContaining('restack journal') });
    await expect(readFile(join(subject.repo, planPath), 'utf8')).resolves.toBe(beforePlan);
    await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({ blob: stored.blob });
  });

  // Covers: task:50
  it('halts an admitted host on a conflicting frozen block without allocating a second id', async () => {
    const subject = await fixture();
    await subject.git(['switch', 'feat/c1/demo']);
    await writeFile(
      join(subject.repo, planPath),
      [
        '### Task T1: Existing work',
        '### Task rem-prd-audit-T1: Conflicting local rewrite',
        '**Child:** 1',
        '**Round:** r1',
        '',
      ].join('\n'),
    );
    await subject.git(['add', planPath]);
    await subject.git(['commit', '-qm', 'add conflicting frozen block']);
    const childHead = (await subject.git(['rev-parse', 'HEAD'])).stdout;
    await subject.git(['switch', leafBranchFor('demo')]);

    await expect(entered(subject)).resolves.toMatchObject({
      kind: 'halted',
      detail: expect.stringContaining('rem-prd-audit-T1'),
    });
    await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { hosts: { 1: 'admitted' } },
    });
    await expect(subject.git(['rev-parse', 'feat/c1/demo'])).resolves.toMatchObject({ stdout: childHead });
    await expect(readFile(join(subject.repo, planPath), 'utf8')).resolves.not.toContain('rem-prd-audit-T1-2');
  });

  // Covers: task:50
  it('halts an admitted host and leaves no later region transition when its append commit is rejected', async () => {
    const subject = await fixture();
    const hook = join(subject.repo, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, '#!/bin/sh\nexit 1\n');
    await chmod(hook, 0o755);

    await expect(entered(subject)).resolves.toMatchObject({
      kind: 'halted',
      detail: expect.stringContaining('pre-commit hook failed'),
    });
    await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { hosts: { 1: 'admitted' } },
    });
    await expect(readFile(join(subject.repo, '.docs', 'plans', 'demo.md'), 'utf8')).resolves.not.toContain(
      '### Task rem-prd-audit-T1:',
    );
  });

  // Covers: task:50
  it('writes a single-host round on the leaf and pins the pre-append leaf tip', async () => {
    const subject = await fixture();
    const leafTip = (await subject.git(['rev-parse', 'HEAD'])).stdout.trim();
    await subject.git(['update-ref', '-d', closureRefFor('demo', child)]);

    await expect(entered(subject)).resolves.toMatchObject({ kind: 'entered', pinnedBase: leafTip });
    await expect(subject.git(['symbolic-ref', '--short', 'HEAD'])).resolves.toMatchObject({
      stdout: leafBranchFor('demo'),
    });
    await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { entry: { pinnedBase: leafTip }, hosts: { 1: 'repairing' } },
    });
    await expect(readFile(join(subject.repo, planPath), 'utf8')).resolves.toContain('### Task rem-prd-audit-T1:');
  });

  // Covers: task:47
  it('converges after every durable region-entry boundary without duplicating frozen tasks', async () => {
    const resumeAfter = async (boundary: 'pin' | 'append' | 'seed' | 'repairing') => {
      const subject = await fixture();
      const stored = await readRouteRecord(subject.repo, 'demo', roundId);
      if (stored.kind !== 'record') throw new Error('missing record');
      const allocation = stored.record.allocation[child]!;

      if (boundary === 'pin') {
        const crashing: GitRunner = async (args, options) => {
          const result = await subject.git(args, options);
          if (args[0] === 'update-ref' && args[1] === '--stdin') throw new Error('crash after entry pin');
          return result;
        };
        await expect(entered(subject, crashing)).resolves.toMatchObject({ kind: 'refused' });
      } else {
        await expect(
          writeFrozenBlocks({
            worktree: subject.repo,
            planPath,
            roundId,
            host: child,
            allocation,
            slug: 'demo',
            git: subject.git,
          }),
        ).resolves.toMatchObject({ kind: 'written' });
        if (boundary === 'seed' || boundary === 'repairing') {
          await seedTaskStatus(subject.repo, planPath, undefined, { childBase: { slug: 'demo', child } });
        }
        if (boundary === 'repairing') await expect(entered(subject)).resolves.toMatchObject({ kind: 'entered' });
      }

      await expect(entered(subject)).resolves.toMatchObject({ kind: boundary === 'repairing' ? 'resume' : 'entered' });
      await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({
        kind: 'record',
        record: { hosts: { 1: 'repairing' } },
      });
      await expect(
        readFile(join(subject.repo, planPath), 'utf8').then((plan) => plan.match(/^### Task rem-prd-audit-T1:/gm)),
      ).resolves.toHaveLength(1);
      await expect(
        subject.git(['for-each-ref', '--format=%(refname)', 'refs/conductor/demo/routes/']),
      ).resolves.toMatchObject({ stdout: 'refs/conductor/demo/routes/r1' });
    };

    for (const boundary of ['pin', 'append', 'seed', 'repairing'] as const) await resumeAfter(boundary);
  });

  // Covers: task:56
  it('halts an audit host only when its host-local BUILD projection is already complete', async () => {
    const subject = await fixture();
    const checkCompletion = async (_dir: string, step: string, context?: { activeChild?: number }) => {
      expect(step).toBe('build');
      expect(context?.activeChild).toBe(child);
      return { done: true };
    };

    await expect(
      enterHostRegion({
        worktree: subject.repo,
        slug: 'demo',
        roundId,
        host: child,
        emitter: new ConductorEventEmitter(),
        git: subject.git,
        planPath,
        checkCompletion,
      }),
    ).resolves.toMatchObject({ kind: 'derived-already-complete' });
    await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { hosts: { 1: 'admitted' } },
    });
  });

  // Covers: task:56
  it('does not halt an audit host when its frozen task remains dispatchable', async () => {
    const subject = await fixture();
    const checkCompletion = async () => ({ done: false, reason: 'rem-prd-audit-T1 is pending' });

    await expect(
      enterHostRegion({
        worktree: subject.repo,
        slug: 'demo',
        roundId,
        host: child,
        emitter: new ConductorEventEmitter(),
        git: subject.git,
        planPath,
        checkCompletion,
      }),
    ).resolves.toMatchObject({ kind: 'entered' });
    await expect(readRouteRecord(subject.repo, 'demo', roundId)).resolves.toMatchObject({
      kind: 'record',
      record: { hosts: { 1: 'repairing' } },
    });
  });

  // Covers: task:16
  it('refuses an undeclared operator landing before it mutates the host region', async () => {
    const subject = await fixture();
    const stored = await readRouteRecord(subject.repo, 'demo', roundId);
    if (stored.kind !== 'record') throw new Error('missing route record');
    const tip = parseCommitSha((await subject.git(['rev-parse', 'HEAD'])).stdout.trim());
    if (!tip) throw new Error('invalid operator tip');
    const operator: RouteRecord = {
      ...stored.record,
      kind: 'operator',
      operator: {
        origin: 'land',
        reason: 'reviewer request',
        operator: 'operator@example.test',
        entryStep: 'acceptance_specs',
        carried: [],
        otherTips: { 'feat/daemon-demo': tip },
        priorRegion: {
          statuses: { acceptance_specs: 'done', build: 'done', test_suite: 'done', build_review: 'done' },
          verdicts: {},
        },
      },
    };
    await expect(
      writeRoutingTransaction(subject.repo, 'demo', [{ kind: 'update-record', previous: stored, record: operator }]),
    ).resolves.toEqual({ kind: 'updated' });

    await expect(entered(subject)).resolves.toMatchObject({
      kind: 'refused',
      detail:
        'operator-round-undeclared: landing r1 on child 1 is awaiting ai-conductor stack land --done or ai-conductor stack land --abandon',
    });
    const afterRefusal = await readRouteRecord(subject.repo, 'demo', roundId);
    expect(afterRefusal).toMatchObject({ kind: 'record', record: { hosts: { 1: 'admitted' } } });
    if (afterRefusal.kind !== 'record') throw new Error('missing route record after refusal');
    expect(afterRefusal.record.entry).toBeUndefined();
    await expect(subject.git(['symbolic-ref', '--short', 'HEAD'])).resolves.toMatchObject({
      stdout: 'feat/daemon-demo',
    });
  });

  it('enters a declared operator host without the build-completion or route-into-no-op guards', async () => {
    const subject = await fixture();
    const stored = await readRouteRecord(subject.repo, 'demo', roundId);
    if (stored.kind !== 'record') throw new Error('missing route record');
    const tip = parseCommitSha((await subject.git(['rev-parse', 'HEAD'])).stdout.trim());
    if (!tip) throw new Error('invalid operator tip');
    const operator: RouteRecord = {
      ...stored.record,
      kind: 'operator',
      operator: {
        origin: 'land',
        reason: 'reviewer request',
        operator: 'operator@example.test',
        entryStep: 'acceptance_specs',
        carried: [],
        otherTips: { 'feat/daemon-demo': tip },
        priorRegion: {
          statuses: { acceptance_specs: 'done', build: 'done', test_suite: 'done', build_review: 'done' },
          verdicts: {},
        },
        declaration: { tip, at: '2026-10-25T00:00:00.000Z' },
      },
    };
    await expect(
      writeRoutingTransaction(subject.repo, 'demo', [{ kind: 'update-record', previous: stored, record: operator }]),
    ).resolves.toEqual({ kind: 'updated' });
    const checkCompletion = vi.fn(async () => ({ done: true }));

    await expect(
      enterHostRegion({
        worktree: subject.repo,
        slug: 'demo',
        roundId,
        host: child,
        emitter: new ConductorEventEmitter(),
        git: subject.git,
        planPath,
        checkCompletion,
      }),
    ).resolves.toMatchObject({ kind: 'entered', pinnedBase: subject.closure });

    expect(checkCompletion).not.toHaveBeenCalled();
    await expect(
      readFile(join(subject.repo, '.pipeline', 'children', '1', 'conduct-state.json'), 'utf8').then(JSON.parse),
    ).resolves.toMatchObject({
      acceptance_specs: 'pending',
      build: 'done',
      test_suite: 'pending',
      build_review: 'pending',
    });
  });
});
