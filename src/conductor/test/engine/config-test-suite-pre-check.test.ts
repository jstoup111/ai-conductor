// Covers: task:1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, validateConfig } from '../../src/engine/config.js';

describe('test_suite.pre_check validation', () => {
  let projectRoot: string;
  const preCheck = [
    { command: 'npm run format:check --silent', working_directory: 'src/conductor' },
    { command: 'npm run typecheck --silent', timeout_seconds: 120 },
  ];

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'config-pre-check-report-all-'));
    await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  async function writeAndLoad({
    preCheckReportAll,
    preCheck: entries = [],
  }: {
    preCheckReportAll?: string;
    preCheck?: Array<{ command: string }>;
  }) {
    await writeFile(
      join(projectRoot, '.ai-conductor', 'config.yml'),
      [
        'test_suite:',
        '  command: npm test',
        ...(preCheckReportAll === undefined ? [] : [`  pre_check_report_all: ${preCheckReportAll}`]),
        ...(entries.length === 0 ? [] : ['  pre_check:', ...entries.map(({ command }) => `    - command: ${command}`)]),
        '',
      ].join('\n'),
    );
    return loadConfig(projectRoot);
  }

  it('accepts a list of command entries unchanged', () => {
    const result = validateConfig({ test_suite: { command: 'npm test', pre_check: preCheck } });

    expect(result.ok).toBe(true);
    expect(result.ok && result.config.test_suite?.pre_check).toEqual(preCheck);
  });

  it('loads eight independent pre-check commands at the byte boundary without changing their text', async () => {
    const preCheck = Array.from({ length: 8 }, (_, index) => ({ command: `${index}${'x'.repeat(127)}` }));
    const result = await writeAndLoad({ preCheckReportAll: 'true', preCheck });

    expect(result.ok).toBe(true);
    expect(result.ok && result.config.test_suite).toMatchObject({
      pre_check_report_all: true,
      pre_check: preCheck,
    });
  });

  it('keeps the existing pre-check entry shape when complete reporting is explicitly disabled', () => {
    const result = validateConfig({
      test_suite: { command: 'npm test', pre_check_report_all: false, pre_check: preCheck },
    });

    expect(result.ok).toBe(true);
    expect(result.ok && result.config.test_suite).toMatchObject({
      command: 'npm test',
      pre_check_report_all: false,
      pre_check: preCheck,
    });
  });

  // Covers: task:2
  it('loader rejects invalid complete-reporting declarations and names the option', async () => {
    const maxEntry = { command: 'x'.repeat(128) };
    const invalidSuites: Array<[string, Array<{ command: string }>]> = [
      ['"true"', []],
      ['true', []],
      ['true', Array.from({ length: 9 }, () => maxEntry)],
      ['true', [{ command: 'x'.repeat(1025) }]],
    ];

    for (const [preCheckReportAll, preCheck] of invalidSuites) {
      const result = await writeAndLoad({ preCheckReportAll, preCheck });

      expect(result.ok).toBe(false);
      expect(!result.ok && result.error).toMatchObject({
        type: 'validation_error',
        message: expect.stringContaining('pre_check_report_all'),
      });
    }
  });

  // Covers: task:2
  it('loader applies the pre-check byte budget only when complete reporting is enabled', async () => {
    const preCheck = [{ command: '😀'.repeat(257) }];
    const disabled = await writeAndLoad({ preCheckReportAll: 'false', preCheck });
    const enabled = await writeAndLoad({ preCheckReportAll: 'true', preCheck });

    expect(disabled.ok).toBe(true);
    expect(enabled).toMatchObject({
      ok: false,
      error: { type: 'validation_error', message: expect.stringContaining('pre_check_report_all') },
    });
  });

  it('refuses an empty list', () => {
    const result = validateConfig({ test_suite: { command: 'npm test', pre_check: [] } });

    expect(result).toMatchObject({
      ok: false,
      error: { type: 'validation_error', message: 'test_suite.pre_check must be a non-empty array' },
    });
  });

  it('refuses an empty command or an unknown key, naming the entry', () => {
    for (const entry of [{ command: '' }, { command: 'npm run lint', shell: 'bash' }]) {
      const result = validateConfig({ test_suite: { command: 'npm test', pre_check: [entry] } });

      expect(result.ok).toBe(false);
      expect(!result.ok && result.error.type).toBe('validation_error');
      expect(!result.ok && result.error.message).toContain('test_suite.pre_check[0]');
    }
  });
});
