import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execa } from 'execa';
import { ALL_STEPS } from '../../src/engine/steps.js';
import { seedCleanFeatureSimplifyRecord } from './feature-simplify-record.js';
import { initTestRepo } from './git-repo.js';

export async function prepareScope(root: string) {
  const base = (await execa('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout;
  await execa('git', ['remote', 'add', 'origin', root], { cwd: root });
  await execa('git', ['update-ref', 'refs/remotes/origin/main', base], { cwd: root });
  await execa('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: root });
}

/** A clean feature with enough BUILD authority to reach a bounded exit route. */
export async function prepareBuildExitFixture(
  root: string,
  unresolvedTask = false,
  surface = { path: 'surface.txt', base: 'base\n', feature: 'feature\n' },
) {
  await initTestRepo(root);
  await mkdir(join(root, '.docs', 'plans'), { recursive: true });
  await mkdir(dirname(join(root, surface.path)), { recursive: true });
  await writeFile(join(root, surface.path), surface.base);
  await writeFile(
    join(root, '.docs', 'plans', 'demo.md'),
    `### Task 1: Fixture work\n${unresolvedTask ? '\n### Task 2: Unresolved fixture work\n' : ''}`,
  );
  await execa('git', ['add', '.'], { cwd: root });
  await execa('git', ['commit', '-m', 'base'], { cwd: root });
  await prepareScope(root);
  await execa('git', ['checkout', '-b', 'feature'], { cwd: root });
  await writeFile(join(root, surface.path), surface.feature);
  await execa('git', ['add', surface.path], { cwd: root });
  await execa('git', ['commit', '-m', 'feature work', '-m', 'Task: 1'], { cwd: root });
  await writeFile(join(root, '.git', 'info', 'exclude'), '.pipeline/\n');
  await mkdir(join(root, '.pipeline'), { recursive: true });
  await writeFile(
    join(root, '.pipeline', 'task-status.json'),
    JSON.stringify({
      tasks: [
        { id: '1', name: 'fixture work', status: 'completed', files: [surface.path] },
        ...(unresolvedTask
          ? [{ id: '2', name: 'unresolved fixture work', status: 'in_progress', files: [surface.path] }]
          : []),
      ],
    }),
  );
  await seedCleanFeatureSimplifyRecord(root);
  const state = {
    ...Object.fromEntries(ALL_STEPS.map((step) => [step.name, 'done'])),
    build: 'pending',
    test_suite: 'pending',
    build_review: 'pending',
    feature_desc: 'demo',
    session_started_at: Date.now() - 1_000,
    run_started_at: Date.now() - 1_000,
  };
  const statePath = join(root, '.pipeline', 'conduct-state.json');
  await writeFile(statePath, JSON.stringify(state));
  return { statePath };
}
