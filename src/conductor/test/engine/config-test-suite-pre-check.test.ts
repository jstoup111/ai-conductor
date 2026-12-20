// Covers: task:1
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { loadConfig, validateConfig } from '../../src/engine/config.js';

describe('test_suite.pre_check validation', () => {
  const preCheck = [
    { command: 'npm run format:check --silent', working_directory: 'src/conductor' },
    { command: 'npm run typecheck --silent', timeout_seconds: 120 },
  ];

  it('accepts a list of command entries unchanged', () => {
    const result = validateConfig({ test_suite: { command: 'npm test', pre_check: preCheck } });

    expect(result.ok).toBe(true);
    expect(result.ok && result.config.test_suite?.pre_check).toEqual(preCheck);
  });

  it('loads eight independent pre-check commands at the byte boundary without changing their text', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'config-pre-check-report-all-'));
    const preCheck = Array.from({ length: 8 }, (_, index) => ({ command: `${index}${'x'.repeat(127)}` }));

    try {
      await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
      await writeFile(
        join(projectRoot, '.ai-conductor', 'config.yml'),
        [
          'test_suite:',
          '  command: npm test',
          '  pre_check_report_all: true',
          '  pre_check:',
          ...preCheck.map(({ command }) => `    - command: ${command}`),
          '',
        ].join('\n'),
      );

      const result = await loadConfig(projectRoot);

      expect(result.ok).toBe(true);
      expect(result.ok && result.config.test_suite).toMatchObject({
        pre_check_report_all: true,
        pre_check: preCheck,
      });
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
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
      ['  pre_check_report_all: "true"', []],
      ['  pre_check_report_all: true', []],
      ['  pre_check_report_all: true', Array.from({ length: 9 }, () => maxEntry)],
      ['  pre_check_report_all: true', [{ command: 'x'.repeat(1025) }]],
    ];
    const projectRoot = await mkdtemp(join(tmpdir(), 'config-pre-check-report-all-invalid-'));

    try {
      await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
      for (const [option, entries] of invalidSuites) {
        await writeFile(
          join(projectRoot, '.ai-conductor', 'config.yml'),
          [
            'test_suite:',
            '  command: npm test',
            option,
            ...(entries.length === 0
              ? []
              : ['  pre_check:', ...entries.map(({ command }) => `    - command: ${command}`)]),
            '',
          ].join('\n'),
        );
        const result = await loadConfig(projectRoot);

        expect(result.ok).toBe(false);
        expect(!result.ok && result.error).toMatchObject({
          type: 'validation_error',
          message: expect.stringContaining('pre_check_report_all'),
        });
      }
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  // Covers: task:2
  it('loader applies the pre-check byte budget only when complete reporting is enabled', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'config-pre-check-report-all-multibyte-'));
    const preCheckEntry = `    - command: ${'😀'.repeat(257)}`;

    try {
      await mkdir(join(projectRoot, '.ai-conductor'), { recursive: true });
      const configPath = join(projectRoot, '.ai-conductor', 'config.yml');
      await writeFile(
        configPath,
        ['test_suite:', '  command: npm test', '  pre_check_report_all: false', '  pre_check:', preCheckEntry, ''].join(
          '\n',
        ),
      );
      const disabled = await loadConfig(projectRoot);
      await writeFile(
        configPath,
        ['test_suite:', '  command: npm test', '  pre_check_report_all: true', '  pre_check:', preCheckEntry, ''].join(
          '\n',
        ),
      );
      const enabled = await loadConfig(projectRoot);

      expect(disabled.ok).toBe(true);
      expect(enabled).toMatchObject({
        ok: false,
        error: { type: 'validation_error', message: expect.stringContaining('pre_check_report_all') },
      });
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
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
