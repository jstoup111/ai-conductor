import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createReleaseBranch } from '../../../../.github/scripts/release-branch.mjs';
import { runReleasePrAction } from '../../src/engine/release-pr-action.js';

const config = { base: 'main', branch: 'automation/release-pr', appLogin: 'release[bot]' };
const generatedFiles = { VERSION: '1.7.0\n', 'CHANGELOG.md': 'Release notes\n' };
const github = {
  findOpenReleasePullRequest: async () => ({
    number: 1,
    author: config.appLogin,
    head: config.branch,
    base: config.base,
  }),
  createPullRequest: async () => {
    throw new Error('unexpected new PR');
  },
  updatePullRequest: async () => {},
};
let root: string;
let cwd: string;

function git(...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function update() {
  return runReleasePrAction({
    git: createReleaseBranch({ ...config, cwd }),
    github,
    config,
    generatedFiles,
    title: 'Release 1.7.0',
    body: 'Automated release',
    expectedMainHead: git('rev-parse', 'HEAD'),
  });
}

describe('release workflow Git adapter', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'release-branch-'));
    cwd = root;
    git('init', '--bare', '-b', 'main', 'origin');
    git('init', '-b', 'main', 'runner');
    cwd = join(root, 'runner');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.com');
    git('remote', 'add', 'origin', join(root, 'origin'));
    await writeFile(join(cwd, 'VERSION'), '1.6.0\n');
    await writeFile(join(cwd, 'CHANGELOG.md'), 'Old\n');
    git('add', '.');
    git('commit', '-m', 'baseline');
    git('push', 'origin', 'main');
    await update();
    git('checkout', 'main');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('refreshes identical generated files onto new main once and keeps historical changes out of the PR', async () => {
    await writeFile(join(cwd, 'historical.sh'), 'echo unrelated\n');
    git('add', 'historical.sh');
    git('commit', '-m', 'implementation with no release note');
    git('push', 'origin', 'main');

    expect((await update()).branchUpdated).toBe(true);
    const tip = git('rev-parse', 'origin/' + config.branch);
    expect(git('rev-parse', tip + '^')).toBe(git('rev-parse', 'main'));
    expect(git('diff', '--name-only', 'main', tip)).toBe('CHANGELOG.md\nVERSION');
    git('checkout', 'main');
    expect((await update()).branchUpdated).toBe(false);
    expect(git('rev-parse', 'origin/' + config.branch)).toBe(tip);
  });

  it('refuses to replace a branch containing unrelated changes', async () => {
    git('checkout', config.branch);
    await writeFile(join(cwd, 'unexpected'), 'manual change');
    git('add', 'unexpected');
    git('commit', '-m', 'foreign edit');
    git('push', 'origin', config.branch);
    git('checkout', 'main');
    await expect(update()).rejects.toThrow(/unexpected/);
  });

  it('rejects a remote edit that races the inspected release tip', async () => {
    const adapter = createReleaseBranch({ ...config, cwd });
    await adapter.readBranchFiles();
    git('checkout', config.branch);
    git('commit', '--allow-empty', '-m', 'concurrent change');
    const concurrent = git('rev-parse', 'HEAD');
    git('push', 'origin', config.branch);
    git('checkout', 'main');
    await expect(
      adapter.pushGeneratedBranch({
        expectedBaseHead: git('rev-parse', 'main'),
        files: generatedFiles,
        message: 'stale update',
      }),
    ).rejects.toThrow();
    expect(git('ls-remote', 'origin', config.branch)).toContain(concurrent);
  });
});
