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

  // Covers: S1.2
  it('Validate command declarations', async () => {
    const cases = [
      {
        name: 'blank command',
        step: ['at: before_build_pre_check', 'command: ""'],
        error: 'steps.format-before-build.command',
      },
      {
        name: 'invalid timeout',
        step: ['at: before_build_pre_check', 'command: npm run format', 'timeout_seconds: 0'],
        error: 'steps.format-before-build.timeout_seconds',
      },
      {
        name: 'invalid commit',
        step: ['at: before_build_pre_check', 'command: npm run format', 'commit: 1'],
        error: 'steps.format-before-build.commit',
      },
      {
        name: 'missing pre-check',
        withoutPreCheck: true,
        step: ['at: before_build_pre_check', 'command: npm run format'],
        error: 'test_suite.pre_check',
      },
      {
        name: 'mixed skill',
        step: ['at: before_build_pre_check', 'command: npm run format', 'skill: skills/format/SKILL.md'],
        error: 'steps.format-before-build.skill',
      },
      {
        name: 'unsupported field',
        step: ['at: before_build_pre_check', 'command: npm run format', 'gate: true'],
        error: 'steps.format-before-build.gate',
      },
      {
        name: 'built-in override',
        entry: 'build',
        step: ['at: before_build_pre_check', 'command: npm run format'],
        error: 'steps.build',
      },
      {
        name: 'sibling ordering reference',
        step: ['at: before_build_pre_check', 'command: npm run format', 'after: other-command'],
        error: 'steps.format-before-build.after',
      },
      {
        name: 'commit on built-in step',
        entry: 'build',
        step: ['commit: true'],
        error: 'steps.build.commit',
      },
      {
        name: 'timeout on custom skill step',
        step: ['after: build', 'skill: skills/format/SKILL.md', 'timeout_seconds: 10'],
        error: 'steps.format-before-build.timeout_seconds',
      },
    ];

    for (const invalid of cases) {
      await writeFile(
        join(projectRoot, '.ai-conductor', 'config.yml'),
        [
          'test_suite:',
          ...(invalid.withoutPreCheck ? [] : ['  pre_check:', '    - command: npm run typecheck']),
          'steps:',
          `  ${invalid.entry ?? 'format-before-build'}:`,
          ...invalid.step.map((line) => `    ${line}`),
        ].join('\n'),
      );

      const loaded = await loadConfig(projectRoot);
      expect(loaded.ok, invalid.name).toBe(false);
      if (!loaded.ok) expect(loaded.error.message, invalid.name).toContain(invalid.error);
    }
  });
});
