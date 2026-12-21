// Covers: task:7, task:16, task:48
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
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
  fallbackValidatorHandoffInbox,
  heldFallbackValidatorHandoffs,
  hostCarriesTasklessObligation,
  parseFallbackValidatorHandoff,
  pendingFallbackValidatorHandoffs,
  pinHostEntry,
  prepareShipValidatorFallbackCheckout,
  resolveHostEntryTarget,
  retireFlatFallbackValidatorHandoffs,
  routedFallbackValidatorHandoffIds,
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
  options: {
    readonly host?: typeof child;
    readonly taskless?: boolean;
    readonly retryHint?: string;
    readonly findingId?: string;
  } = {},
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
  await writeFile(join(repo, '.gitignore'), '.pipeline/\nignored-source.cfg\n.validator-runtime/\n');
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
        findingId: options.findingId ?? (options.taskless ? 'manual-test-fail' : 'finding'),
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

describe('leaf execution entry target', () => {
  // Covers: task:rem-prd-audit-R1.1
  // Covers: task:rem-prd-audit-R1.2
  // Covers: task:1
  it('pins a non-leaf host to the leaf branch and tip when the admitted route executes on leaf', async () => {
    const subject = await fixture();
    const leafTip = (await subject.git(['rev-parse', leafBranchFor('demo')])).stdout.trim();

    await expect(resolveHostEntryTarget(subject.git, 'demo', subject.host, 'leaf')).resolves.toMatchObject({
      target: { child: subject.host, position: subject.host, isLeaf: false, branch: leafBranchFor('demo') },
      pinnedBase: leafTip,
    });
  });
});

describe('routed entry ownership', () => {
  it('refuses entry with an explicit empty owner and affected item set before writing a pin', async () => {
    const subject = await fixture();
    const stored = await readRouteRecord(subject.repo, 'demo', roundId, { git: subject.git });
    if (stored.kind !== 'record') throw new Error('route record unavailable');
    const leafRecord = { ...stored, record: { ...stored.record, execution: 'leaf' as const, items: [] } };

    await expect(pinHostEntry(subject.repo, 'demo', leafRecord, subject.host, subject.git)).resolves.toMatchObject({
      kind: 'refused',
      detail: expect.stringContaining('findingIds []'),
    });
    const after = await readRouteRecord(subject.repo, 'demo', roundId, { git: subject.git });
    expect(after.kind === 'record' ? after.record.entry : undefined).toBeUndefined();
  });

  it('refuses entry when a host has no unique routed owner', async () => {
    const subject = await fixture();
    const stored = await readRouteRecord(subject.repo, 'demo', roundId, { git: subject.git });
    if (stored.kind !== 'record') throw new Error('route record unavailable');
    const record = {
      ...stored.record,
      execution: 'leaf' as const,
      items: [
        ...stored.record.items,
        {
          findingId: 'second-owner',
          kind: 'audit' as const,
          owner: child2,
          host: subject.host,
          reason: 'shared-host',
          fallback: [],
        },
      ],
    };
    await expect(
      writeRoutingTransaction(subject.repo, 'demo', [{ kind: 'update-record', previous: stored, record }], {
        git: subject.git,
      }),
    ).resolves.toMatchObject({ kind: 'updated' });
    const changed = await readRouteRecord(subject.repo, 'demo', roundId, { git: subject.git });
    if (changed.kind !== 'record') throw new Error('changed route unavailable');

    await expect(pinHostEntry(subject.repo, 'demo', changed, subject.host, subject.git)).resolves.toMatchObject({
      kind: 'refused',
      detail: expect.stringContaining('exactly one routed owner'),
    });
    await expect(pinHostEntry(subject.repo, 'demo', changed, subject.host, subject.git)).resolves.toMatchObject({
      kind: 'refused',
      detail: expect.stringContaining('findingIds ['),
    });
  });
});

describe('routed entry marker agreement', () => {
  // Covers: task:rem-prd-audit-R2.2
  it('refuses a route and marker execution mismatch before writing an entry pin', async () => {
    const subject = await fixture();
    const stored = await readRouteRecord(subject.repo, 'demo', roundId, { git: subject.git });
    if (stored.kind !== 'record') throw new Error('route record unavailable');
    await expect(
      writeRoutingTransaction(
        subject.repo,
        'demo',
        [{ kind: 'update-record', previous: stored, record: { ...stored.record, execution: 'leaf' } }],
        { git: subject.git },
      ),
    ).resolves.toMatchObject({ kind: 'updated' });

    await expect(entered(subject)).resolves.toMatchObject({
      kind: 'refused',
      detail: expect.stringContaining('route/marker execution mismatch'),
    });
    const after = await readRouteRecord(subject.repo, 'demo', roundId, { git: subject.git });
    expect(after.kind === 'record' ? after.record.entry : undefined).toBeUndefined();
  });
});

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

async function ok(result: Promise<{ exitCode: number; stdout: string; stderr: string }>) {
  const settled = await result;
  if (settled.exitCode !== 0) throw new Error(`git failed (${settled.exitCode}): ${settled.stderr}`);
  return settled;
}

async function tree(git: GitRunner, rev: string): Promise<string> {
  return (await ok(git(['rev-parse', rev]))).stdout.trim();
}

/** Type, executable bit and content of one working-tree entry: exactly what Git preserves. */
async function entry(root: string, path: string) {
  const details = await lstat(join(root, path));
  return details.isSymbolicLink()
    ? { type: 'symlink', target: await readlink(join(root, path)) }
    : {
        type: 'file',
        executable: (details.mode & 0o111) !== 0,
        bytes: (await readFile(join(root, path))).toString('base64'),
      };
}

function pendingPath(repo: string, id: string): string {
  return join(repo, '.pipeline', 'fallback-validator-handoffs', `${id}.json`);
}

/** Commits the product files a validator will later edit; returns the dispatch revision. */
async function productBaseline(subject: Awaited<ReturnType<typeof fixture>>): Promise<string> {
  await writeFile(join(subject.repo, 'edited.txt'), 'before\n');
  await writeFile(join(subject.repo, 'replaced.txt'), 'replace me\n');
  await writeFile(join(subject.repo, 'deleted.txt'), 'delete me\n');
  await writeFile(join(subject.repo, 'script.sh'), '#!/bin/sh\n', { mode: 0o644 });
  await writeFile(join(subject.repo, 'image.bin'), Buffer.from([0, 255, 0, 254]));
  await ok(subject.git(['add', 'edited.txt', 'replaced.txt', 'deleted.txt', 'script.sh', 'image.bin']));
  await ok(subject.git(['commit', '-qm', 'baseline product']));
  return tree(subject.git, 'HEAD');
}

/**
 * Leaves every kind of edit a validator can make: a commit, staged content,
 * a staged deletion and mode change, an unstaged edit whose first line abuts
 * the previous section, binary content, and untracked files and links.
 */
async function leaveMixedValidatorEdits(subject: Awaited<ReturnType<typeof fixture>>): Promise<void> {
  await writeFile(join(subject.repo, 'edited.txt'), 'committed\n');
  await writeFile(join(subject.repo, 'image.bin'), Buffer.from([9, 0, 8, 255, 7]));
  await ok(subject.git(['commit', '-qam', 'fallback committed edit']));
  await writeFile(join(subject.repo, 'replaced.txt'), 'staged replacement\n');
  await chmod(join(subject.repo, 'script.sh'), 0o755);
  await ok(subject.git(['add', 'replaced.txt', 'script.sh']));
  await ok(subject.git(['rm', '-q', 'deleted.txt']));
  await writeFile(join(subject.repo, 'edited.txt'), 'unstaged replacement\n');
  await writeFile(join(subject.repo, 'new.bin'), Buffer.from([0, 1, 2, 3]));
  await chmod(join(subject.repo, 'new.bin'), 0o755);
  await symlink('edited.txt', join(subject.repo, 'edited-link'));
  await symlink('no-such-target', join(subject.repo, 'dangling-link'));
}

/** Captures one real pending handoff (an unstaged product edit) and returns its bytes. */
async function pendingHandoff(
  subject: Awaited<ReturnType<typeof fixture>>,
  id: string,
  options: { readonly discardEdit?: boolean } = {},
): Promise<string> {
  await writeFile(join(subject.repo, 'product.txt'), 'base\n');
  await ok(subject.git(['add', 'product.txt']));
  await ok(subject.git(['commit', '-qm', 'baseline product']));
  await writeFile(join(subject.repo, 'product.txt'), 'validator edit\n');
  const result = await captureFallbackValidatorHandoff({
    fallbackRoot: subject.repo,
    evidenceRoot: join(subject.repo, '.pipeline'),
    id,
    revision: await tree(subject.git, 'HEAD'),
    step: 'manual_test',
    git: subject.git,
  });
  if (result.kind !== 'captured') throw new Error('fixture handoff captured nothing');
  // The validator's checkout is gone once captured; the owner starts clean.
  if (options.discardEdit) await ok(subject.git(['checkout', '-q', '--', 'product.txt']));
  return readFile(result.path, 'utf8');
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

  // Covers: task:rem-as-built-1
  it('captures and delivers an ignored unclassified source addition to BUILD instead of releasing it with the fallback checkout', async () => {
    const subject = await fixture();
    const revision = await tree(subject.git, 'HEAD');
    await writeFile(join(subject.repo, 'ignored-source.cfg'), 'validator-owned=true\n');

    const result = await captureFallbackValidatorHandoff({
      fallbackRoot: subject.repo,
      evidenceRoot: join(subject.repo, '.pipeline'),
      id: 'ignored-source',
      revision,
      step: 'manual_test',
      git: subject.git,
    });

    expect(result).toEqual({ kind: 'captured', path: pendingPath(subject.repo, 'ignored-source') });
    const parsed = parseFallbackValidatorHandoff(
      await readFile(pendingPath(subject.repo, 'ignored-source'), 'utf8'),
      'ignored-source',
    );
    if (parsed.kind !== 'valid') throw new Error(parsed.detail);
    expect(parsed.handoff.additions).toEqual([
      expect.objectContaining({
        path: 'ignored-source.cfg',
        type: 'file',
        bytes: Buffer.from('validator-owned=true\n').toString('base64'),
      }),
    ]);
    await expect(
      deliverFallbackValidatorHandoffs({ worktree: subject.repo, ids: ['ignored-source'], owner: undefined }),
    ).resolves.toEqual({ kind: 'delivered', ids: ['ignored-source'] });
    await expect(
      readFile(join(fallbackValidatorHandoffInbox(subject.repo, undefined), 'ignored-source.json'), 'utf8'),
    ).resolves.toContain('ignored-source.cfg');
  });

  // Covers: task:3
  it('captures committed, staged, unstaged and untracked validator edits as a delta that replays exactly', async () => {
    const subject = await fixture();
    const revision = await productBaseline(subject);
    await leaveMixedValidatorEdits(subject);
    await writeFile(join(subject.repo, '.pipeline', 'validator-evidence.md'), 'owned evidence\n');
    const emitter = new ConductorEventEmitter();
    const captured: unknown[] = [];
    emitter.on('ship_validator_handoff', (event) => void captured.push(event));

    await expect(
      captureFallbackValidatorHandoff({
        fallbackRoot: subject.repo,
        evidenceRoot: join(subject.repo, '.pipeline'),
        id: 'fallback-1',
        revision,
        step: 'manual_test',
        git: subject.git,
        emitter,
      }),
    ).resolves.toEqual({ kind: 'captured', path: pendingPath(subject.repo, 'fallback-1') });

    const raw = await readFile(pendingPath(subject.repo, 'fallback-1'), 'utf8');
    const parsed = parseFallbackValidatorHandoff(raw, 'fallback-1');
    if (parsed.kind !== 'valid') throw new Error(`captured handoff is malformed: ${parsed.detail}`);
    const handoff = parsed.handoff;
    expect(handoff).toMatchObject({ version: 2, id: 'fallback-1', revision, step: 'manual_test' });
    // The sidecar is content only: no delivery state, owner or timestamp.
    expect(Object.keys(handoff).sort()).toEqual(['additions', 'id', 'revision', 'step', 'transitions', 'version']);
    expect(handoff.transitions.map((transition) => transition.kind)).toEqual(['committed', 'staged', 'unstaged']);
    expect(handoff.additions).toEqual([
      { path: 'dangling-link', type: 'symlink', target: 'no-such-target' },
      { path: 'edited-link', type: 'symlink', target: 'edited.txt' },
      { path: 'new.bin', type: 'file', mode: 0o755, bytes: Buffer.from([0, 1, 2, 3]).toString('base64') },
    ]);
    expect(captured).toEqual([
      {
        type: 'ship_validator_handoff',
        phase: 'captured',
        step: 'manual_test',
        handoffId: 'fallback-1',
        revision,
        transitions: ['committed', 'staged', 'unstaged'],
        additions: 3,
      },
    ]);

    // Replay the captured delta into a clean checkout of the dispatch
    // revision.  Git itself must accept every transition, in order, and the
    // result must equal the validator's checkout in HEAD tree, index and
    // working tree: bytes, modes, deletions and links.
    const replay = await mkdtemp(join(tmpdir(), 'host-region-replay-'));
    roots.push(replay);
    const replayGit = makeGitRunner(replay);
    await ok(replayGit(['clone', '-q', '--no-checkout', subject.repo, '.']));
    await ok(replayGit(['config', 'user.email', 'replay@example.invalid']));
    await ok(replayGit(['config', 'user.name', 'Replay']));
    await ok(replayGit(['checkout', '-q', '--detach', handoff.revision]));
    for (const transition of handoff.transitions) {
      const patch = join(replay, '..', `${transition.kind}-${Date.now()}.patch`);
      roots.push(patch);
      await writeFile(patch, Buffer.from(transition.patch, 'base64'));
      await ok(replayGit(['apply', ...(transition.kind === 'unstaged' ? [] : ['--index']), patch]));
      if (transition.kind === 'committed') await ok(replayGit(['commit', '-qm', 'replayed committed edits']));
    }
    for (const addition of handoff.additions) {
      const target = join(replay, addition.path);
      if (addition.type === 'symlink') await symlink(addition.target, target);
      else await writeFile(target, Buffer.from(addition.bytes, 'base64'), { mode: addition.mode });
    }
    expect(await tree(replayGit, 'HEAD^{tree}')).toBe(await tree(subject.git, 'HEAD^{tree}'));
    expect((await ok(replayGit(['ls-files', '-s']))).stdout).toBe((await ok(subject.git(['ls-files', '-s']))).stdout);
    expect((await ok(replayGit(['status', '--porcelain=v1', '-uall']))).stdout).toBe(
      (await ok(subject.git(['status', '--porcelain=v1', '-uall']))).stdout,
    );
    for (const path of [
      'edited.txt',
      'replaced.txt',
      'script.sh',
      'image.bin',
      'new.bin',
      'edited-link',
      'dangling-link',
    ]) {
      expect(await entry(replay, path), path).toEqual(await entry(subject.repo, path));
    }
    await expect(lstat(join(replay, 'deleted.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // Covers: task:3
  it.each([
    [
      'the unstaged diff',
      (args: string[]) => args[0] === 'diff' && !args.includes('HEAD'),
      'capture unstaged validator edits',
    ],
    [
      'the committed diff',
      (args: string[]) => args[0] === 'diff' && args.at(-1) === 'HEAD' && !args.includes('--cached'),
      'capture committed validator edits',
    ],
    ['the untracked listing', (args: string[]) => args[0] === 'ls-files', 'list untracked validator additions'],
  ] as const)('fails capture and writes no handoff when %s fails', async (_name, fails, message) => {
    const subject = await fixture();
    const revision = await productBaseline(subject);
    await leaveMixedValidatorEdits(subject);
    const git: GitRunner = async (args, opts) =>
      fails(args) ? { exitCode: 128, stdout: '', stderr: 'fatal: injected failure' } : subject.git(args, opts);

    await expect(
      captureFallbackValidatorHandoff({
        fallbackRoot: subject.repo,
        evidenceRoot: join(subject.repo, '.pipeline'),
        id: 'fallback-failed',
        revision,
        step: 'prd_audit',
        git,
      }),
    ).rejects.toThrow(message);
    // Neither a partial nor an empty handoff may stand in for the lost query.
    await expect(readdir(join(subject.repo, '.pipeline', 'fallback-validator-handoffs'))).resolves.toEqual([]);
  });

  // Covers: task:3
  it('reports an unchanged fallback checkout as empty without writing a handoff', async () => {
    const subject = await fixture();
    const revision = await productBaseline(subject);
    await writeFile(join(subject.repo, '.pipeline', 'validator-evidence.md'), 'owned evidence\n');
    await mkdir(join(subject.repo, 'node_modules', 'fixture'), { recursive: true });
    await writeFile(join(subject.repo, 'node_modules', 'fixture', 'index.js'), 'module.exports = true;\n');
    await mkdir(join(subject.repo, '.validator-runtime'), { recursive: true });
    await writeFile(join(subject.repo, '.validator-runtime', 'validator.log'), 'scratch\n');

    await expect(
      captureFallbackValidatorHandoff({
        fallbackRoot: subject.repo,
        evidenceRoot: join(subject.repo, '.pipeline'),
        id: 'evidence-only',
        revision,
        step: 'manual_test',
        git: subject.git,
        provisionedPaths: ['node_modules'],
      }),
    ).resolves.toEqual({ kind: 'empty' });
    await expect(readdir(join(subject.repo, '.pipeline', 'fallback-validator-handoffs'))).resolves.toEqual([]);
  });

  // Covers: task:2, task:3
  it('runs concurrent fallback validators in independent checkouts and removes each only after capture', async () => {
    const subject = await fixture();
    const revision = await productBaseline(subject);
    await mkdir(join(subject.repo, 'node_modules', 'dep'), { recursive: true });
    await writeFile(join(subject.repo, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
    await writeFile(join(subject.repo, '.git', 'info', 'exclude'), 'node_modules/\n.daemon/\n');
    const prepare = (nonce: string) =>
      prepareShipValidatorFallbackCheckout({
        worktree: subject.repo,
        step: 'manual_test',
        providerKey: 'codex',
        runId: 'run-1',
        attempt: 1,
        nonce,
      });
    const first = await prepare('a');
    const sibling = await prepare('b');
    expect(first.cwd).not.toBe(sibling.cwd);
    // Both start from the dispatch revision, with the project's installed
    // dependencies and the validator's evidence destination available.
    expect(await tree(makeGitRunner(first.cwd), 'HEAD')).toBe(revision);
    await expect(readFile(join(first.cwd, 'node_modules', 'dep', 'index.js'), 'utf8')).resolves.toContain('exports');
    await writeFile(join(first.cwd, '.pipeline', 'manual-test-results.md'), 'PASS\n');
    await expect(readFile(join(subject.repo, '.pipeline', 'manual-test-results.md'), 'utf8')).resolves.toBe('PASS\n');

    // A validator commit moves only its own detached HEAD.
    const firstGit = makeGitRunner(first.cwd);
    await writeFile(join(first.cwd, 'edited.txt'), 'validator commit\n');
    await ok(firstGit(['commit', '-qam', 'validator edit']));
    expect(await tree(subject.git, 'HEAD')).toBe(revision);
    expect(await tree(makeGitRunner(sibling.cwd), 'HEAD')).toBe(revision);
    await expect(readFile(join(subject.repo, 'edited.txt'), 'utf8')).resolves.toBe('before\n');
    await expect(readFile(join(sibling.cwd, 'edited.txt'), 'utf8')).resolves.toBe('before\n');

    await first.settle();
    await sibling.settle();
    // Only the checkout that changed product code produced a handoff, and the
    // provisioned dependency link is not mistaken for a validator edit.
    const pending = await pendingFallbackValidatorHandoffs(subject.repo);
    expect(pending).toEqual({ kind: 'listed', handoffs: [{ id: 'run-1-1-manual_test-a', step: 'manual_test' }] });
    const raw = await readFile(pendingPath(subject.repo, 'run-1-1-manual_test-a'), 'utf8');
    expect(JSON.parse(raw)).toMatchObject({ revision, additions: [], transitions: [{ kind: 'committed' }] });

    await first.release();
    await sibling.release();
    await expect(lstat(first.cwd)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(sibling.cwd)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await ok(subject.git(['worktree', 'list', '--porcelain']))).stdout).not.toContain('fallback-validators');
    expect(await tree(subject.git, 'HEAD')).toBe(revision);
  });

  // Covers: task:3
  it('keeps the fallback checkout registered when its edits cannot be captured', async () => {
    const subject = await fixture();
    await productBaseline(subject);
    await writeFile(join(subject.repo, '.git', 'info', 'exclude'), '.daemon/\n');
    const checkout = await prepareShipValidatorFallbackCheckout({
      worktree: subject.repo,
      step: 'architecture_review_as_built',
      providerKey: 'claude',
      runId: 'run-1',
      attempt: 2,
      nonce: 'c',
      gitFor: (cwd) => {
        const real = makeGitRunner(cwd);
        return async (args, opts) =>
          args.includes('--others')
            ? { exitCode: 128, stdout: '', stderr: 'fatal: injected failure' }
            : real(args, opts);
      },
    });
    await writeFile(join(checkout.cwd, 'edited.txt'), 'validator edit that must not be lost\n');

    await expect(checkout.settle()).rejects.toThrow('list untracked validator additions');
    // Settlement failed, so nothing released it: the source is still there.
    await expect(readFile(join(checkout.cwd, 'edited.txt'), 'utf8')).resolves.toBe(
      'validator edit that must not be lost\n',
    );
    expect((await ok(subject.git(['worktree', 'list', '--porcelain']))).stdout).toContain(checkout.cwd);
    await expect(pendingFallbackValidatorHandoffs(subject.repo)).resolves.toEqual({ kind: 'listed', handoffs: [] });
    await checkout.release();
  });

  // Covers: task:3
  it('delivers a handoff once to the owner it is given and never touches that owner index', async () => {
    const subject = await fixture('audit', { host: child2 });
    const raw = await pendingHandoff(subject, 'interrupted-handoff');
    await writeFile(join(subject.repo, 'operator.txt'), 'operator bytes\n');
    await subject.git(['add', 'operator.txt']);
    const owner = { host: child2, roundId };
    const held = join(fallbackValidatorHandoffInbox(subject.repo, owner), 'interrupted-handoff.json');
    const emitter = new ConductorEventEmitter();
    const deliveries: unknown[] = [];
    emitter.on('ship_validator_handoff', (event) => void deliveries.push(event));

    // An interruption after the owner's copy was written but before the
    // pending copy was released: recovery recognizes the identical copy.
    await mkdir(fallbackValidatorHandoffInbox(subject.repo, owner), { recursive: true });
    await writeFile(held, raw);
    const deliver = () =>
      deliverFallbackValidatorHandoffs({ worktree: subject.repo, ids: ['interrupted-handoff'], owner, emitter });
    await expect(deliver()).resolves.toEqual({ kind: 'delivered', ids: ['interrupted-handoff'] });
    await expect(readFile(held, 'utf8')).resolves.toBe(raw);
    await expect(lstat(pendingPath(subject.repo, 'interrupted-handoff'))).rejects.toMatchObject({ code: 'ENOENT' });

    // An interruption after application: entering again delivers nothing.
    await expect(deliver()).resolves.toEqual({ kind: 'delivered', ids: [] });
    expect(deliveries).toEqual([
      { type: 'ship_validator_handoff', phase: 'delivered', handoffId: 'interrupted-handoff', host: child2, roundId },
    ]);
    // A later round for the same child holds nothing of this round.
    await expect(
      heldFallbackValidatorHandoffs(subject.repo, { host: child2, roundId: parseRoundId('r2')! }),
    ).resolves.toEqual({ kind: 'listed', paths: [] });
    await expect(heldFallbackValidatorHandoffs(subject.repo, owner)).resolves.toEqual({
      kind: 'listed',
      paths: [held],
    });

    await expect(readFile(join(subject.repo, 'operator.txt'), 'utf8')).resolves.toBe('operator bytes\n');
    expect((await ok(subject.git(['diff', '--cached', '--name-only']))).stdout).toBe('operator.txt');
    await expect(readFile(join(subject.repo, 'product.txt'), 'utf8')).resolves.toBe('validator edit\n');
  });

  // Covers: task:3
  it('hands the flat feature BUILD every pending handoff and retires them once BUILD is done', async () => {
    const subject = await fixture();
    const raw = await pendingHandoff(subject, 'flat-handoff');
    const inbox = join(fallbackValidatorHandoffInbox(subject.repo, undefined), 'flat-handoff.json');

    await expect(
      deliverFallbackValidatorHandoffs({ worktree: subject.repo, ids: ['flat-handoff'], owner: undefined }),
    ).resolves.toEqual({ kind: 'delivered', ids: ['flat-handoff'] });
    await expect(readFile(inbox, 'utf8')).resolves.toBe(raw);
    // Held by BUILD, it is no longer pending, so it cannot send the run back twice.
    await expect(pendingFallbackValidatorHandoffs(subject.repo)).resolves.toEqual({ kind: 'listed', handoffs: [] });

    await retireFlatFallbackValidatorHandoffs(subject.repo);
    await expect(heldFallbackValidatorHandoffs(subject.repo, undefined)).resolves.toEqual({
      kind: 'listed',
      paths: [],
    });
    await expect(
      readFile(join(subject.repo, '.pipeline', 'fallback-validator-handoffs', 'applied', 'flat-handoff.json'), 'utf8'),
    ).resolves.toBe(raw);
  });

  // Covers: task:3
  it.each([
    ['JSON null', () => 'null\n'],
    ['a wrong version', (valid: Record<string, unknown>) => JSON.stringify({ ...valid, version: 1 }) + '\n'],
    ['a missing revision', ({ revision: _revision, ...rest }: Record<string, unknown>) => JSON.stringify(rest) + '\n'],
    [
      'missing patches',
      ({ transitions: _transitions, ...rest }: Record<string, unknown>) => JSON.stringify(rest) + '\n',
    ],
    ['missing additions', ({ additions: _additions, ...rest }: Record<string, unknown>) => JSON.stringify(rest) + '\n'],
    [
      'another repair identity',
      (valid: Record<string, unknown>) => JSON.stringify({ ...valid, id: 'someone-else' }) + '\n',
    ],
    [
      'no edits at all',
      (valid: Record<string, unknown>) => JSON.stringify({ ...valid, transitions: [], additions: [] }) + '\n',
    ],
    ['an unknown validator', (valid: Record<string, unknown>) => JSON.stringify({ ...valid, step: 'build' }) + '\n'],
  ] as const)(
    'refuses a handoff that is %s, pending or already held, without delivering it',
    async (_name, corrupt) => {
      const subject = await fixture('audit', { host: child2 });
      const raw = await pendingHandoff(subject, 'checked-handoff');
      const invalid = corrupt(JSON.parse(raw) as Record<string, unknown>);
      const owner = { host: child2, roundId };
      const inbox = fallbackValidatorHandoffInbox(subject.repo, owner);
      const deliver = () =>
        deliverFallbackValidatorHandoffs({ worktree: subject.repo, ids: ['checked-handoff'], owner });

      // Pending and invalid: refused through the malformed outcome, not thrown,
      // and nothing reaches the owner.
      await writeFile(pendingPath(subject.repo, 'checked-handoff'), invalid);
      await expect(deliver()).resolves.toMatchObject({ kind: 'refused', detail: expect.stringContaining('malformed') });
      await expect(pendingFallbackValidatorHandoffs(subject.repo)).resolves.toMatchObject({ kind: 'refused' });
      await expect(readdir(inbox)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(pendingPath(subject.repo, 'checked-handoff'), 'utf8')).resolves.toBe(invalid);

      // Already held but invalid: the valid pending copy is not released and
      // the owner is not told it holds a deliverable handoff.
      await writeFile(pendingPath(subject.repo, 'checked-handoff'), raw);
      await mkdir(inbox, { recursive: true });
      await writeFile(join(inbox, 'checked-handoff.json'), invalid);
      await expect(deliver()).resolves.toMatchObject({ kind: 'refused', detail: expect.stringContaining('malformed') });
      await expect(heldFallbackValidatorHandoffs(subject.repo, owner)).resolves.toMatchObject({ kind: 'refused' });
      await expect(readFile(pendingPath(subject.repo, 'checked-handoff'), 'utf8')).resolves.toBe(raw);
    },
  );

  // Covers: task:3
  it('refuses a held copy that differs from the pending handoff of the same identity', async () => {
    const subject = await fixture('audit', { host: child2 });
    const raw = await pendingHandoff(subject, 'checked-handoff');
    const owner = { host: child2, roundId };
    const inbox = fallbackValidatorHandoffInbox(subject.repo, owner);
    const other = JSON.parse(raw) as { additions: unknown[] };
    other.additions = [{ path: 'other.txt', type: 'file', mode: 0o644, bytes: '' }];
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'checked-handoff.json'), JSON.stringify(other) + '\n');

    await expect(
      deliverFallbackValidatorHandoffs({ worktree: subject.repo, ids: ['checked-handoff'], owner }),
    ).resolves.toMatchObject({ kind: 'refused', detail: expect.stringContaining('conflicts') });
    await expect(readFile(pendingPath(subject.repo, 'checked-handoff'), 'utf8')).resolves.toBe(raw);
  });

  // Covers: task:3
  it('leaves a handoff pending when the entering host is not the owner its round binds it to', async () => {
    // This audit host has routed task work of its own, but the round binds no
    // validator handoff to it.
    const subject = await fixture();
    const raw = await pendingHandoff(subject, 'not-yours', { discardEdit: true });
    const emitter = new ConductorEventEmitter();
    const deliveries: unknown[] = [];
    emitter.on('ship_validator_handoff', (event) => void deliveries.push(event));

    await expect(
      enterHostRegion({ worktree: subject.repo, slug: 'demo', roundId, host: subject.host, emitter, git: subject.git }),
    ).resolves.toMatchObject({ kind: 'entered' });

    await expect(readFile(pendingPath(subject.repo, 'not-yours'), 'utf8')).resolves.toBe(raw);
    await expect(heldFallbackValidatorHandoffs(subject.repo, { host: subject.host, roundId })).resolves.toEqual({
      kind: 'listed',
      paths: [],
    });
    expect(deliveries).toEqual([]);
  });

  // Covers: task:3
  it('delivers a bound handoff exactly once when its routed owner enters and resumes its BUILD region', async () => {
    const subject = await fixture('audit', { taskless: true, findingId: 'ship-validator-handoff:fallback-entry' });
    const raw = await pendingHandoff(subject, 'fallback-entry', { discardEdit: true });
    const record = await readRouteRecord(subject.repo, 'demo', roundId);
    if (record.kind !== 'record') throw new Error('route record missing');
    // Ownership comes from the route record alone.
    expect(routedFallbackValidatorHandoffIds(record.record, subject.host)).toEqual(['fallback-entry']);
    expect(routedFallbackValidatorHandoffIds(record.record, child2)).toEqual([]);
    const emitter = new ConductorEventEmitter();
    const deliveries: unknown[] = [];
    emitter.on('ship_validator_handoff', (event) => void deliveries.push(event));
    const enter = () =>
      enterHostRegion({ worktree: subject.repo, slug: 'demo', roundId, host: subject.host, emitter, git: subject.git });

    await expect(enter()).resolves.toMatchObject({ kind: 'entered' });
    const held = join(
      fallbackValidatorHandoffInbox(subject.repo, { host: subject.host, roundId }),
      'fallback-entry.json',
    );
    await expect(readFile(held, 'utf8')).resolves.toBe(raw);
    await expect(pendingFallbackValidatorHandoffs(subject.repo)).resolves.toEqual({ kind: 'listed', handoffs: [] });
    // A routed validator edit reopens the whole BUILD verification chain. SHIP
    // cannot consume its validators while the required BUILD gates are pending.
    await expect(
      readFile(join(subject.repo, '.pipeline', 'children', String(child), 'conduct-state.json'), 'utf8').then(
        JSON.parse,
      ),
    ).resolves.toMatchObject({ build: 'pending', test_suite: 'pending', build_review: 'pending' });

    // The owner is now repairing; a restart re-enters without a second delivery.
    await expect(enter()).resolves.toMatchObject({ kind: 'resume' });
    await expect(readFile(held, 'utf8')).resolves.toBe(raw);
    expect(deliveries).toEqual([
      { type: 'ship_validator_handoff', phase: 'delivered', handoffId: 'fallback-entry', host: subject.host, roundId },
    ]);
  });

  // Covers: task:3
  it('refuses host entry when a handoff bound to that host has no durable copy', async () => {
    const subject = await fixture('audit', { taskless: true, findingId: 'ship-validator-handoff:lost' });

    await expect(entered(subject)).resolves.toMatchObject({
      kind: 'refused',
      detail: expect.stringContaining('fallback handoff lost'),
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

  // Covers: task:48, task:rem-prd-audit-R1.5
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

  // Covers: task:50, task:rem-prd-audit-R1.3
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

  // Covers: task:47, task:rem-prd-audit-R1.4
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
