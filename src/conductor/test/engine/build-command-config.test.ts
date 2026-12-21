// Covers: S1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildCommandEntries, loadConfig } from '../../src/engine/config.js';
import { buildStepRegistry } from '../../src/engine/steps.js';

describe('command-backed BUILD configuration', () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'build-command-config-'));
    await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('Select command entries', async () => {
    await writeFile(
      join(projectRoot, '.ai-conductor', 'config.yml'),
      [
        'test_suite:',
        '  command: npm test',
        '  pre_check:',
        '    - command: npm run typecheck',
        'steps:',
        '  format-before-build:',
        '    at: before_build_pre_check',
        '    command: npm run format:check',
        '  fix-before-build:',
        '    at: before_build_pre_check',
        '    command: npm run fix',
        '    commit: true',
        '    timeout_seconds: 45',
      ].join('\n'),
    );

    const loaded = await loadConfig(projectRoot);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    expect(buildCommandEntries(loaded.config)).toEqual([
      { name: 'format-before-build', command: 'npm run format:check', commit: false, timeoutSeconds: 300 },
      { name: 'fix-before-build', command: 'npm run fix', commit: true, timeoutSeconds: 45 },
    ]);
    expect(buildStepRegistry(loaded.config).map((step) => step.name)).not.toEqual(
      expect.arrayContaining(['format-before-build', 'fix-before-build']),
    );
  });
});
