import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/engine/config.js';
import type { TestSuiteConfig } from '../src/types/config.js';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../../..');
const integrityCommand = 'test/test_harness_integrity.sh';

function expectVerificationEntries(testSuite: TestSuiteConfig | undefined): void {
  expect(testSuite?.commands, `missing ${integrityCommand} verification entry`).toEqual([
    {
      command: 'npm run format:check --silent && npm run typecheck --silent && npm run typecheck:test --silent',
      working_directory: 'src/conductor',
    },
    { command: 'npm test', working_directory: 'src/conductor' },
    { command: integrityCommand, working_directory: '.' },
  ]);
}

describe('self-host verification entries', () => {
  it('loads both ordered build verification entries from the committed project config', async () => {
    const loaded = await loadConfig(repoRoot);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    expectVerificationEntries(loaded.config.test_suite);
    expect(existsSync(resolve(repoRoot, integrityCommand))).toBe(true);
    expect(loaded.config.test_suite).toMatchObject({
      // Covers: task:5, task:6, S2.1, S4.1, S5.2
      pre_check_report_all: true,
      pre_check: [
        { command: 'npm run format:check --silent -- --build', working_directory: 'src/conductor' },
        { command: 'npm run typecheck --silent', working_directory: 'src/conductor' },
        { command: 'npm run typecheck:test --silent', working_directory: 'src/conductor' },
      ],
      scoped_command: './node_modules/.bin/vitest run {selectors}',
      timeout_seconds: 1800,
      verification: { mode: 'changed', full_suite: 'once' },
    });
    expect(loaded.config.steps?.['format-before-build']).toEqual({
      at: 'before_build_pre_check',
      command: 'cd src/conductor && npm run format --silent -- --build',
      commit: true,
    });
    // Vitest strips types without checking them; CI's typecheck:test is the
    // only check over test files, so every changed-mode lap runs it too.
    expect(loaded.config.test_suite?.changed_command).toContain('npm run typecheck:test --silent');
    expect(loaded.config.test_suite?.changed_command).toMatch(/^npm run format:check --silent && /);
  });

  it('names the missing integrity entry instead of accepting only the vitest entry', () => {
    expect(() =>
      expectVerificationEntries({ commands: [{ command: 'npm test', working_directory: 'src/conductor' }] }),
    ).toThrow(integrityCommand);
  });
});
