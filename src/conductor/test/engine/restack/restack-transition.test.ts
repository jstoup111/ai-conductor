// Covers: task:4, task:15, task:18
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { parseChildId } from '../../../src/engine/child-context.js';
import { readVerdict, writeVerdict } from '../../../src/engine/gate-verdicts.js';
import { applyRestackTransition } from '../../../src/engine/restack/restack-transition.js';
import { currentGateReviewCoverageBinding } from '../../../src/engine/gate-code-validity.js';
import { parseCommitSha, parseRefName } from '../../../src/engine/restack/restack-types.js';
import { readState } from '../../../src/engine/state.js';
import type { StepName } from '../../../src/types/steps.js';
import { runningEngineStamp } from '../../fixtures/running-engine-stamp.js';

// A verdict persisted under the retired coverage_binding step, as an
// in-flight feature may still carry on disk.
const RETIRED_COVERAGE_BINDING = 'coverage_binding' as StepName;

const directories: string[] = [];
const RUNNING_ENGINE_STAMP = runningEngineStamp(
  new URL('../../../src/engine/gate-code-validity.ts', import.meta.url).href,
);

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function sha(value: string) {
  return parseCommitSha(value.repeat(40).slice(0, 40))!;
}

function move(child: ReturnType<typeof parseChildId> & {}) {
  return {
    ref: parseRefName(`refs/heads/stack/${child}`)!,
    child,
    oldSha: sha('c'),
    newSha: sha('d'),
  };
}

async function writePassingRegionVerdicts(root: string, child: ReturnType<typeof parseChildId> & {}) {
  await Promise.all([
    writeVerdict(root, 'acceptance_specs', { satisfied: true, checkedAt: 1, reason: 'passed' }, child),
    writeVerdict(root, 'build', { satisfied: true, checkedAt: 1, reason: 'passed' }, child),
    writeVerdict(root, 'test_suite', { satisfied: true, checkedAt: 1, reason: 'passed' }, child),
    writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'passed' }, child),
  ]);
}

function closedChildGit(paths: string[]) {
  return async (args: string[]) => {
    if (args[0] === 'diff') return { exitCode: 0, stdout: paths.join('\n'), stderr: '' };
    if (args[0] === 'merge-base') return { exitCode: 0, stdout: `${sha('b')}\n`, stderr: '' };
    if (args[0] === 'rev-parse' || args[0] === 'merge-tree')
      return { exitCode: 0, stdout: `${sha('a')}\n`, stderr: '' };
    return { exitCode: 0, stdout: '', stderr: '' };
  };
}

describe('applyRestackTransition', () => {
  it('keeps an unchanged active child region gate in its child store and never writes a flat region verdict', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const child = parseChildId(2)!;
    await mkdir(join(root, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'children', '2', 'conduct-state.json'),
      JSON.stringify({ test_suite: 'done', build_review: 'done' }),
    );
    await writeVerdict(root, 'test_suite', { satisfied: true, checkedAt: 1, reason: 'passed' }, child);
    await writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'approved' }, child);

    const git = async (args: string[]) => {
      if (args[0] === 'diff') return { exitCode: 0, stdout: '', stderr: '' };
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: `${sha('b')}\n`, stderr: '' };
      if (args[0] === 'rev-parse') return { exitCode: 0, stdout: `${sha('a')}\n`, stderr: '' };
      if (args[0] === 'merge-tree') return { exitCode: 0, stdout: `${sha('a')}\n`, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const transition = await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: child,
      ranges: [{ child, oldParent: sha('b'), oldTip: sha('c'), kind: 'active' }],
      moves: [move(child)],
      git,
    });

    expect(await readVerdict(root, 'build_review', child)).toMatchObject({ satisfied: true });
    expect(await readVerdict(root, 'test_suite', child)).toMatchObject({ satisfied: true });
    expect(transition.wouldInvalidate.get(child)).toEqual([]);
    expect(await readVerdict(root, 'build_review')).toBeNull();
  });

  it('does not let an active-child tuple replace a whole-feature verdict', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const child = parseChildId(2)!;
    await mkdir(join(root, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'children', '2', 'conduct-state.json'),
      JSON.stringify({ build_review: 'done' }),
    );
    await writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'approved' }, child);
    await writeVerdict(root, RETIRED_COVERAGE_BINDING, {
      satisfied: true,
      checkedAt: 1,
      reason: 'whole feature approved',
    });

    const git = async (args: string[]) => {
      if (args[0] === 'diff') return { exitCode: 0, stdout: 'src/child.ts\n', stderr: '' };
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: `${sha('b')}\n`, stderr: '' };
      if (args[0] === 'rev-parse' || args[0] === 'merge-tree')
        return { exitCode: 0, stdout: `${sha('a')}\n`, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: child,
      ranges: [{ child, oldParent: sha('b'), oldTip: sha('c'), kind: 'active' }],
      moves: [move(child)],
      git,
    });

    expect(await readVerdict(root, RETIRED_COVERAGE_BINDING)).toEqual({
      satisfied: true,
      checkedAt: 1,
      reason: 'whole feature approved',
    });
    expect(await readVerdict(root, 'rebase')).toBeNull();
  });

  // Covers: task:15
  it('keeps an unaffected active child pass while whole-feature review uses a parent repair’s combined change', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const parent = parseChildId(1)!;
    const child = parseChildId(2)!;
    const leaf = parseChildId(3)!;
    const calls: string[][] = [];
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await mkdir(join(root, '.pipeline', 'children', '2'), { recursive: true });
    await mkdir(join(root, '.pipeline', 'children', '3'), { recursive: true });
    await mkdir(join(root, '.ai-conductor'), { recursive: true });
    await mkdir(join(root, '.docs', 'plans'), { recursive: true });
    await writeFile(
      join(root, '.ai-conductor', 'config.yml'),
      'build_review:\n  enabled: true\n  rubrics:\n    testQuality:\n      enabled: true\n',
    );
    await writeFile(join(root, '.docs', 'plans', 'stack-demo.md'), '# Stack demo\n\n### Task 1: Review\n');
    await writeFile(join(root, '.pipeline', 'conduct-state.json'), JSON.stringify({ build_review: 'done' }));
    await writeFile(
      join(root, '.pipeline', 'children', '2', 'conduct-state.json'),
      JSON.stringify({ build_review: 'done' }),
    );
    await writeFile(
      join(root, '.pipeline', 'children', '3', 'conduct-state.json'),
      JSON.stringify({ build_review: 'done' }),
    );
    const initialChildArtifact = JSON.stringify({
      codeStamp: sha('a'),
      lapId: 'child-review',
      // The active child must carry its own complete replay authority.  The
      // foreign parent-side source change below is outside the child's
      // feature surface, so this is the positive preservation case; a flat
      // artifact must not be able to substitute for it.
      reviewCoverage: {
        version: 1,
        scope: { feature: 'stack-demo', child: '2' },
        gate: 'build_review',
        attempt: 'child-review',
        base: sha('c'),
        head: sha('e'),
        policyDigest: `sha256:${'a'.repeat(64)}`,
        sourceDigest: `sha256:${'b'.repeat(64)}`,
        engineContentStamp: RUNNING_ENGINE_STAMP,
        bundle: 'build-review-v1',
        projectionVersion: 'projection-v1',
        contractVersion: 'contract-v1',
        units: [{ key: 'testQuality:fixture', references: [{ kind: 'git-object', value: sha('c') }] }],
      },
    });
    await writeFile(
      join(root, '.pipeline', 'children', '2', 'build-review.json'),
      initialChildArtifact,
    );
    // A flat artifact must never be accepted as the active child review's
    // provenance. Its deliberately incomplete shape would fail identity
    // validation if the projection accidentally read it.
    await writeFile(join(root, '.pipeline', 'build-review.json'), initialChildArtifact);
    await writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'approved' }, child);
    await writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'approved' }, leaf);
    await writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'approved' });

    const git = async (args: string[]) => {
      calls.push(args);
      if (args[0] === 'diff') {
        if (args.includes('--') && args[1]?.includes('..')) {
          return {
            exitCode: 0,
            stdout: 'diff --git a/src/child.ts b/src/child.ts\n@@ -1 +1 @@\n+export const child = 1;\n',
            stderr: '',
          };
        }
        const range = args.slice(2).join(' ');
        // The repaired parent is foreign to child 2's own range, but is part
        // of the combined feature range that ends at the leaf.
        if (range === `${sha('e')} ${sha('f')}` || range === `${sha('a')} ${sha('b')}`) {
          return { exitCode: 0, stdout: 'src/parent.ts\n', stderr: '' };
        }
        if (range === `${sha('c')} ${sha('e')}`) {
          return { exitCode: 0, stdout: 'src/child.ts\n', stderr: '' };
        }
        if (range === `${sha('b')} ${sha('a')}`)
          return { exitCode: 0, stdout: 'src/parent.ts\nsrc/child.ts\n', stderr: '' };
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'symbolic-ref') return { exitCode: 0, stdout: 'refs/remotes/origin/main\n', stderr: '' };
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: `${sha('b')}\n`, stderr: '' };
      if (args[0] === 'rev-parse' || args[0] === 'merge-tree')
        return { exitCode: 0, stdout: `${sha('e')}\n`, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const childCoverage = await currentGateReviewCoverageBinding(root, 'build_review', git);
    if (!childCoverage) throw new Error('fixture could not reconstruct active-child review coverage');
    await writeFile(
      join(root, '.pipeline', 'children', '2', 'build-review.json'),
      JSON.stringify({ codeStamp: sha('a'), lapId: 'child-review', reviewCoverage: childCoverage }),
    );
    // Keep the whole-feature artifact deliberately unusable. The active-child
    // projection must resolve the child copy written above.
    await writeFile(join(root, '.pipeline', 'build-review.json'), JSON.stringify({ lapId: 'whole-feature-review' }));

    await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: child,
      ranges: [
        { child: parent, oldParent: sha('b'), oldTip: sha('c'), kind: 'closed' },
        { child, oldParent: sha('c'), oldTip: sha('e'), kind: 'active' },
        { child: leaf, oldParent: sha('e'), oldTip: sha('a'), kind: 'leaf-active' },
      ],
      moves: [
        { ref: parseRefName('refs/heads/stack/1')!, child: parent, oldSha: sha('c'), newSha: sha('d') },
        { ref: parseRefName('refs/heads/stack/2')!, child, oldSha: sha('e'), newSha: sha('f') },
        { ref: parseRefName('refs/heads/stack/3')!, child: leaf, oldSha: sha('a'), newSha: sha('b') },
      ],
      git,
    });

    // The active child keeps its own proven review: the parent repair is not
    // in child 2's feature surface.
    expect(await readVerdict(root, 'build_review', child)).toMatchObject({ satisfied: true });
    const childState = await readState(join(root, '.pipeline', 'children', '2', 'conduct-state.json'));
    expect(childState).toMatchObject({ ok: true, value: { build_review: 'done' } });
    // Whole-feature policy instead sees the repaired parent's code in the
    // combined range and reopens the leaf's whole-stack review, despite an
    // unchanged default.
    expect(await readVerdict(root, 'build_review', leaf)).toMatchObject({ satisfied: false });
    const leafState = await readState(join(root, '.pipeline', 'children', '3', 'conduct-state.json'));
    expect(leafState).toMatchObject({ ok: true, value: { build_review: 'pending' } });
    expect(calls).toContainEqual(['diff', '--name-only', sha('b'), sha('a')]);
  });

  // Covers: task:15
  it("reopens an active child's scoped reviews when its resolved tip adapts a new-parent test", async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const parent = parseChildId(1)!;
    const child = parseChildId(2)!;
    await mkdir(join(root, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'children', '2', 'conduct-state.json'),
      JSON.stringify({
        test_suite: 'done',
        build_review: 'done',
      }),
    );
    await writeVerdict(root, 'test_suite', { satisfied: true, checkedAt: 1, reason: 'passed' }, child);
    await writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'approved' }, child);

    const git = async (args: string[]) => {
      if (args[0] === 'diff') {
        const range = args.slice(-2).join(' ');
        if (range === `${sha('b')} ${sha('c')}`) return { exitCode: 0, stdout: 'src/child.ts\n', stderr: '' };
        if (
          range === `${sha('b')} ${sha('d')}` ||
          range === `${sha('c')} ${sha('e')}` ||
          range === `${sha('d')} ${sha('e')}`
        ) {
          return { exitCode: 0, stdout: 'tests/a.test.ts\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'rev-list') return { exitCode: 0, stdout: '', stderr: '' };
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: `${sha('b')}\n`, stderr: '' };
      if (args[0] === 'merge-tree') return { exitCode: 0, stdout: `${sha('a')}\n`, stderr: '' };
      if (args[0] === 'rev-parse') return { exitCode: 0, stdout: `${sha('e')}\n`, stderr: '' };
      if (args[0] === 'show') {
        const revision = args[1]!.split(':', 1)[0]!;
        return revision === sha('e')
          ? { exitCode: 0, stdout: 'adapted test\n', stderr: '' }
          : { exitCode: 1, stdout: '', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const transition = await applyRestackTransition({
      worktree: root,
      cause: 'feature-repair',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: child,
      ranges: [
        { child: parent, oldParent: sha('b'), oldTip: sha('b'), kind: 'closed' },
        { child, oldParent: sha('b'), oldTip: sha('c'), kind: 'active' },
      ],
      moves: [
        { ref: parseRefName(`refs/heads/stack/${parent}`)!, child: parent, oldSha: sha('b'), newSha: sha('d') },
        { ref: parseRefName(`refs/heads/stack/${child}`)!, child, oldSha: sha('c'), newSha: sha('e') },
      ],
      git,
    });

    expect(await readVerdict(root, 'test_suite', child)).toMatchObject({ satisfied: false });
    expect(await readVerdict(root, 'build_review', child)).toMatchObject({ satisfied: false });
    expect(transition.wouldInvalidate.get(child)).toEqual(['build_review', 'test_suite']);
    const state = await readState(join(root, '.pipeline', 'children', '2', 'conduct-state.json'));
    expect(state).toMatchObject({ ok: true, value: { test_suite: 'pending', build_review: 'pending' } });
  });

  // Covers: task:15
  it('does not let a sibling with identical reviewed text supply active-child replay authority', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const parent = parseChildId(1)!;
    const active = parseChildId(2)!;
    await mkdir(join(root, '.pipeline', 'children', '1'), { recursive: true });
    await mkdir(join(root, '.pipeline', 'children', '2'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'children', '2', 'conduct-state.json'),
      JSON.stringify({ build_review: 'done' }),
    );
    await writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'approved' }, active);
    // Parent and child both happened to review the same hunk.  The parent's
    // artifact is deliberately valid, but has the wrong child scope and must
    // never be read through the active child's projection.
    await writeFile(
      join(root, '.pipeline', 'children', '1', 'build-review.json'),
      JSON.stringify({
        codeStamp: sha('a'),
        lapId: 'parent-review',
        reviewCoverage: {
          version: 1,
          scope: { feature: 'stack-demo', child: '1' },
          gate: 'build_review',
          attempt: 'parent-review',
          base: sha('b'),
          head: sha('c'),
          policyDigest: `sha256:${'a'.repeat(64)}`,
          sourceDigest: `sha256:${'b'.repeat(64)}`,
          engineContentStamp: 'c'.repeat(12),
          bundle: 'build-review-v1',
          projectionVersion: 'projection-v1',
          contractVersion: 'contract-v1',
          units: [{ key: 'shared:hunk', references: [{ kind: 'git-object', value: sha('c') }] }],
        },
      }),
    );

    const git = async (args: string[]) => {
      if (args[0] === 'diff') {
        const range = args.slice(-2).join(' ');
        if (range === `${sha('b')} ${sha('c')}`) return { exitCode: 0, stdout: 'src/shared.ts\n', stderr: '' };
        return { exitCode: 0, stdout: 'src/parent-dependency.ts\n', stderr: '' };
      }
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: `${sha('b')}\n`, stderr: '' };
      if (args[0] === 'rev-parse' || args[0] === 'merge-tree')
        return { exitCode: 0, stdout: `${sha('a')}\n`, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    await applyRestackTransition({
      worktree: root,
      cause: 'feature-repair',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: active,
      ranges: [
        { child: parent, oldParent: sha('b'), oldTip: sha('c'), kind: 'closed' },
        { child: active, oldParent: sha('b'), oldTip: sha('c'), kind: 'leaf-active' },
      ],
      moves: [
        { ref: parseRefName('refs/heads/stack/1')!, child: parent, oldSha: sha('c'), newSha: sha('d') },
        { ref: parseRefName('refs/heads/stack/2')!, child: active, oldSha: sha('c'), newSha: sha('e') },
      ],
      git,
    });

    expect(await readVerdict(root, 'build_review', active)).toMatchObject({ satisfied: false });
    const state = await readState(join(root, '.pipeline', 'children', '2', 'conduct-state.json'));
    expect(state).toMatchObject({ ok: true, value: { build_review: 'pending' } });
  });

  it('reopens the leaf child state when the whole-stack tuple invalidates its region gate', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const leaf = parseChildId(1)!;
    await mkdir(join(root, '.pipeline', 'children', '1'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'conduct-state.json'), JSON.stringify({}));
    await writeFile(
      join(root, '.pipeline', 'children', '1', 'conduct-state.json'),
      JSON.stringify({ build_review: 'done' }),
    );
    await writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'approved' }, leaf);

    const git = async (args: string[]) => {
      if (args[0] === 'diff') return { exitCode: 0, stdout: 'src/child.ts\n', stderr: '' };
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: `${sha('b')}\n`, stderr: '' };
      if (args[0] === 'merge-tree') return { exitCode: 0, stdout: `${sha('e')}\n`, stderr: '' };
      if (args[0] === 'rev-parse') return { exitCode: 0, stdout: `${sha('f')}\n`, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: parseChildId(2)!,
      ranges: [{ child: leaf, oldParent: sha('b'), oldTip: sha('c'), kind: 'leaf-active' }],
      moves: [move(leaf)],
      git,
    });

    const leafState = await readState(join(root, '.pipeline', 'children', '1', 'conduct-state.json'));
    expect(leafState.ok).toBe(true);
    if (!leafState.ok) throw new Error(leafState.error.message);
    expect(leafState.value).toMatchObject({ build_review: 'pending' });
    expect(await readVerdict(root, 'rebase')).toMatchObject({ satisfied: true });
  });

  it('preserves a closed child build review when an unchanged replay overlaps its paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const closed = parseChildId(1)!;
    await writeVerdict(root, 'test_suite', { satisfied: true, checkedAt: 1, reason: 'passed' }, closed);
    await writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'passed' }, closed);

    const git = async (args: string[]) => {
      if (args[0] === 'diff') {
        return {
          exitCode: 0,
          stdout: 'src/child.ts\n',
          stderr: '',
        };
      }
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: `${sha('b')}\n`, stderr: '' };
      if (args[0] === 'rev-parse' || args[0] === 'merge-tree')
        return { exitCode: 0, stdout: `${sha('a')}\n`, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const result = await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: parseChildId(2)!,
      ranges: [{ child: closed, oldParent: sha('b'), oldTip: sha('c'), kind: 'closed' }],
      moves: [move(closed)],
      git,
    });

    expect(result.wouldInvalidate.get(closed)).toEqual(['test_suite']);
    expect(await readVerdict(root, 'build_review', closed)).toMatchObject({ satisfied: true });
  });

  it('ignores a retired coverage-binding verdict when applying whole-stack selective policy', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const leaf = parseChildId(1)!;
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await mkdir(join(root, '.docs', 'stories'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'conduct-state.json'), '{}');
    await writeFile(join(root, '.docs', 'stories', 'demo.md'), 'Story\n');
    await writeVerdict(root, RETIRED_COVERAGE_BINDING, { satisfied: true, checkedAt: 1, reason: 'approved' });

    const git = async (args: string[]) => {
      if (args[0] === 'diff') return { exitCode: 0, stdout: '.docs/stories/demo.md\n', stderr: '' };
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: `${sha('b')}\n`, stderr: '' };
      if (args[0] === 'rev-parse' || args[0] === 'merge-tree')
        return { exitCode: 0, stdout: `${sha('a')}\n`, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: leaf,
      ranges: [{ child: leaf, oldParent: sha('b'), oldTip: sha('c'), kind: 'leaf-active' }],
      moves: [move(leaf)],
      git,
    });

    expect(await readVerdict(root, RETIRED_COVERAGE_BINDING)).toMatchObject({
      satisfied: true,
      reason: 'approved',
    });
  });

  it('uses the unchanged default supplied by a feature repair for the whole-feature tuple without fetching origin/main', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const leaf = parseChildId(1)!;
    const oldDefault = sha('a');
    const calls: string[][] = [];
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'conduct-state.json'), '{}');

    const git = async (args: string[]) => {
      calls.push(args);
      if (args[0] === 'diff') return { exitCode: 0, stdout: 'src/child.ts\n', stderr: '' };
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: `${oldDefault}\n`, stderr: '' };
      if (args[0] === 'rev-parse' || args[0] === 'merge-tree')
        return { exitCode: 0, stdout: `${sha('e')}\n`, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    await applyRestackTransition({
      worktree: root,
      cause: 'feature-repair',
      oldDefault,
      newDefault: oldDefault,
      activeChild: leaf,
      ranges: [{ child: leaf, oldParent: oldDefault, oldTip: sha('c'), kind: 'leaf-active' }],
      moves: [move(leaf)],
      git,
    });

    expect(calls).toContainEqual(['merge-base', sha('c'), oldDefault]);
    expect(calls.some((args) => args[0] === 'fetch' && args.includes('origin/main'))).toBe(false);
  });

  // Covers: task:30
  it('queues a moved closed child when an unowned parseA signature change invalidates test_suite', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const closed = parseChildId(2)!;
    await writePassingRegionVerdicts(root, closed);

    const result = await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: parseChildId(3)!,
      ranges: [{ child: closed, oldParent: sha('b'), oldTip: sha('c'), kind: 'closed' }],
      moves: [move(closed)],
      isRegionGateFresh: async () => true,
      git: closedChildGit(['src/a.ts']),
    });

    expect(result.queueInvalidation).toContainEqual(
      expect.objectContaining({
        child: closed,
        position: closed,
        closureSha: sha('d'),
        gates: expect.arrayContaining(['test_suite']),
        replay: { oldParent: sha('b'), newParent: sha('b') },
      }),
    );
  });

  // Covers: task:30
  it('queues a moved closed child when region verdicts are missing or unreadable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const missing = parseChildId(2)!;
    const unreadable = parseChildId(3)!;
    await mkdir(join(root, '.pipeline', 'children', '3', 'gates'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'children', '3', 'gates', 'build_review.json'), '{not-json');

    const missingResult = await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: parseChildId(4)!,
      ranges: [{ child: missing, oldParent: sha('b'), oldTip: sha('c'), kind: 'closed' }],
      moves: [move(missing)],
      isRegionGateFresh: async () => true,
      git: closedChildGit(['src/a.ts']),
    });
    const unreadableResult = await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: parseChildId(4)!,
      ranges: [{ child: unreadable, oldParent: sha('b'), oldTip: sha('c'), kind: 'closed' }],
      moves: [move(unreadable)],
      isRegionGateFresh: async () => true,
      git: closedChildGit(['src/a.ts']),
    });

    expect(missingResult.queueInvalidation.map((entry) => entry.child)).toEqual([missing]);
    expect(unreadableResult.queueInvalidation.map((entry) => entry.child)).toEqual([unreadable]);
  });

  // Covers: task:30
  it('skips a proven unchanged replay only while every region verdict remains fresh', async () => {
    const root = await mkdtemp(join(tmpdir(), 'restack-transition-'));
    directories.push(root);
    const closed = parseChildId(2)!;
    await writePassingRegionVerdicts(root, closed);

    const unchanged = await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: parseChildId(3)!,
      ranges: [{ child: closed, oldParent: sha('b'), oldTip: sha('c'), kind: 'closed' }],
      moves: [move(closed)],
      isRegionGateFresh: async () => true,
      git: closedChildGit(['README.md']),
    });
    await writeVerdict(root, 'build_review', { satisfied: true, checkedAt: 1, reason: 'passed' }, closed);
    const stale = await applyRestackTransition({
      worktree: root,
      cause: 'base-refresh',
      oldDefault: sha('b'),
      newDefault: sha('b'),
      activeChild: parseChildId(3)!,
      ranges: [{ child: closed, oldParent: sha('b'), oldTip: sha('c'), kind: 'closed' }],
      moves: [move(closed)],
      isRegionGateFresh: async (gate) => gate !== 'build_review',
      git: closedChildGit(['README.md']),
    });

    expect(unchanged.queueInvalidation).toEqual([]);
    expect(stale.queueInvalidation).toEqual([
      expect.objectContaining({
        child: closed,
        gates: ['build_review'],
      }),
    ]);
  });
});
