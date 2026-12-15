// Covers: task:1, task:2, task:2.1, task:4, task:5, task:6, task:8, task:9, task:3, task:33, pi-per-step-model-selection-via-wrapped-providers:task:5, task:1, pi-runs-stay-contained-despite-pi-having-no-permis:task:12
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir, symlink } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';

const originalHome = process.env.HOME;
const originalUserConfigDir = process.env.AI_CONDUCTOR_USER_CONFIG_DIR;

import {
  loadConfig,
  loadMergedConfig,
  emitDeprecatedConfigKeyEvents,
  validateConfig,
  DEPRECATED_BUILD_REVIEW_RUBRIC_IDS,
  disabledStepNames,
  customStepEntries,
  mergeConfigs,
  resolveMemoryProvider,
  resolveValidationConcurrency,
} from '../../src/engine/config.js';
import { ConductorEventEmitter } from '../../src/engine/conductor-event-emitter.js';
import {
  DEFAULT_TEST_QUALITY_MAX_PROJECTION_BYTES,
  resolveBuildReviewConfig,
  resolveDaemonConcurrency,
} from '../../src/engine/resolved-config.js';
import * as resolvedConfig from '../../src/engine/resolved-config.js';
import { PluginRegistry } from '../../src/engine/plugin-registry.js';
import { resolveOtelConfig } from '../../src/engine/otel/otel-config.js';
import {
  BUILD_REVIEW_ACCEPTED_RISK_END,
  BUILD_REVIEW_ACCEPTED_RISK_HEADING,
  BUILD_REVIEW_ACCEPTED_RISK_START,
  REDUCED_BUILD_REVIEW_COVERAGE_HEADING,
} from '../../src/engine/build-review-accepted-risk.js';
import { PR_BODY_FLOOR_MARKER } from '../../src/engine/halt-pr-rehabilitation.js';
import { HALT_PR_BANNER_SENTINEL, NEEDS_REMEDIATION_BODY_MARKER } from '../../src/engine/pr-labels.js';
import { collectProviderModelSelections } from '../../src/engine/provider-model-config.js';
import { buildStepRegistry } from '../../src/engine/steps.js';
import { resolveVerifiedRepairPolicyForWorktree } from '../../src/engine/verified-repair-policy.js';

describe('config', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'config-test-'));
    await mkdir(join(tmpDir, '.ai-conductor'), { recursive: true });
  });

  afterEach(async () => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserConfigDir === undefined) delete process.env.AI_CONDUCTOR_USER_CONFIG_DIR;
    else process.env.AI_CONDUCTOR_USER_CONFIG_DIR = originalUserConfigDir;
    await rm(tmpDir, { recursive: true, force: true });
  });

  describe('loadConfig', () => {
    describe('built-in build_review rubric default enablement', () => {
      const loadedRubricEnablement = async (yaml: string) => {
        process.env.AI_CONDUCTOR_USER_CONFIG_DIR = join(tmpDir, 'no-user-config');
        await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), yaml);
        const loaded = await loadConfig(tmpDir);
        if (!loaded.ok) throw new Error(`config failed to load: ${JSON.stringify(loaded.error)}`);
        const { rubrics } = resolveBuildReviewConfig(loaded.config);
        return Object.fromEntries(Object.entries(rubrics).map(([id, policy]) => [id, policy.enabled]));
      };
      const defaults = { testQuality: false, security: true, implementationQuality: true };

      it('enables the default-on rubrics when no build_review block is declared', async () => {
        expect(await loadedRubricEnablement('{}\n')).toEqual(defaults);
      });

      it('enables the default-on rubrics when build_review declares no rubric', async () => {
        expect(await loadedRubricEnablement('build_review:\n  enabled: true\n')).toEqual(defaults);
      });

      it('keeps undeclared rubrics at their defaults beside a declared one', async () => {
        expect(
          await loadedRubricEnablement('build_review:\n  rubrics:\n    testQuality:\n      enabled: true\n'),
        ).toEqual({ ...defaults, testQuality: true });
      });

      it('honors an explicit opt-out of a default-on rubric', async () => {
        expect(
          await loadedRubricEnablement('build_review:\n  rubrics:\n    security:\n      enabled: false\n'),
        ).toEqual({ ...defaults, security: false });
      });
    });

    describe('pull request template regions', () => {
      const configWithCustomSteps = (steps: string) => (steps === '' ? '{}\n' : `steps:\n${steps}`);
      const customStep = (
        name: string,
        after = 'manual_test',
        options: { enforcement?: 'gating' | 'advisory'; completionArtifact?: boolean } = {},
      ) =>
        `  ${name}:\n    after: ${after}\n    skill: skills/${name}/SKILL.md\n    enforcement: ${options.enforcement ?? 'gating'}\n${options.completionArtifact === false ? '' : `    completion_artifact: .pipeline/${name}\n`}`;
      const region = (name: string, content = `${name} content`) =>
        [`<!-- ai-conductor:step ${name} -->`, content, '<!-- /ai-conductor:step -->'].join('\n');

      const writeCustomSkill = async (name: string) => {
        const skillDir = join(tmpDir, 'skills', name);
        await mkdir(skillDir, { recursive: true });
        await writeFile(join(skillDir, 'SKILL.md'), `---\nname: ${name}\n---\n`);
      };

      const writeConfig = async (steps: string) => {
        await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), configWithCustomSteps(steps));
      };

      const writeTemplate = async (template: string) => {
        await mkdir(join(tmpDir, '.github'), { recursive: true });
        await writeFile(join(tmpDir, '.github', 'pull_request_template.md'), template);
      };

      it('loads template bytes and one declared pre-finish custom region owner', async () => {
        await writeCustomSkill('compliance-attest');
        await writeConfig(customStep('compliance-attest'));
        const template = region('compliance-attest', 'Attested-By: security-bot');
        await writeTemplate(template);

        const result = await loadConfig(tmpDir);

        expect(result).toMatchObject({
          ok: true,
          config: {
            pr_template_bytes: template,
            pr_template_region_owners: {
              'compliance-attest': '\nAttested-By: security-bot\n',
            },
          },
        });
      });

      it('loads two declared pre-finish custom region owners', async () => {
        await writeCustomSkill('compliance-attest');
        await writeCustomSkill('release-disposition');
        await writeConfig(customStep('compliance-attest') + customStep('release-disposition', 'compliance-attest'));
        await writeTemplate(`${region('compliance-attest')}\n\n${region('release-disposition')}`);

        const result = await loadConfig(tmpDir);

        expect(result).toMatchObject({
          ok: true,
          config: {
            pr_template_region_owners: {
              'compliance-attest': '\ncompliance-attest content\n',
              'release-disposition': '\nrelease-disposition content\n',
            },
          },
        });
      });

      it.each([
        ['an advisory owner', { enforcement: 'advisory' as const }],
        ['an artifact-free owner', { completionArtifact: false }],
      ])('loads %s in the SHIP phase before finish', async (_name, options) => {
        await writeCustomSkill('compliance-attest');
        await writeConfig(customStep('compliance-attest', 'manual_test', options));
        await writeTemplate(region('compliance-attest'));

        const result = await loadConfig(tmpDir);

        expect(result).toMatchObject({
          ok: true,
          config: { pr_template_region_owners: { 'compliance-attest': '\ncompliance-attest content\n' } },
        });
      });

      it('keeps region owners empty for an unmarked template and ignores a root-only template', async () => {
        await writeConfig('');
        await writeTemplate('# Pull request\n\n## Summary\n');
        const unmarked = await loadConfig(tmpDir);

        await rm(join(tmpDir, '.github'), { recursive: true, force: true });
        await writeFile(join(tmpDir, 'pull_request_template.md'), region('undeclared-root-step'));
        const rootOnly = await loadConfig(tmpDir);

        expect(unmarked).toMatchObject({
          ok: true,
          config: { pr_template_region_owners: {} },
        });
        expect(rootOnly).toMatchObject({
          ok: true,
          config: { pr_template_region_owners: {} },
        });
      });

      it.each([
        ['a built-in owner', region('finish'), '', ['finish', 'built-in steps cannot own a region']],
        ['an undeclared owner', region('release-disposiiton'), '', ['release-disposiiton', 'undeclared step']],
        [
          'a BUILD-phase owner',
          region('compliance-attest'),
          customStep('compliance-attest', 'build'),
          ['compliance-attest', 'must run in the SHIP phase'],
        ],
        [
          'an owner ordered after finish',
          region('late-attest'),
          customStep('late-attest', 'finish'),
          ['late-attest', 'must run before finish'],
        ],
        [
          'a duplicate owner',
          `${region('compliance-attest')}\n${region('compliance-attest')}`,
          customStep('compliance-attest'),
          ['compliance-attest', 'owns more than one region'],
        ],
        [
          'an unclosed owner',
          '<!-- ai-conductor:step compliance-attest -->\nAttested',
          customStep('compliance-attest'),
          ['compliance-attest', 'unclosed'],
        ],
        [
          'nested owners',
          '<!-- ai-conductor:step compliance-attest -->\n<!-- ai-conductor:step release-disposition -->\n<!-- /ai-conductor:step -->\n<!-- /ai-conductor:step -->',
          customStep('compliance-attest') + customStep('release-disposition', 'compliance-attest'),
          ['compliance-attest', 'release-disposition', 'nested inside'],
        ],
        [
          'engine-owned heading',
          region('compliance-attest', REDUCED_BUILD_REVIEW_COVERAGE_HEADING),
          customStep('compliance-attest'),
          ['compliance-attest', REDUCED_BUILD_REVIEW_COVERAGE_HEADING],
        ],
        [
          'engine-owned accepted-risk heading',
          region('compliance-attest', BUILD_REVIEW_ACCEPTED_RISK_HEADING),
          customStep('compliance-attest'),
          ['compliance-attest', BUILD_REVIEW_ACCEPTED_RISK_HEADING],
        ],
        [
          'engine-owned accepted-risk marker',
          region('compliance-attest', BUILD_REVIEW_ACCEPTED_RISK_START),
          customStep('compliance-attest'),
          ['compliance-attest', BUILD_REVIEW_ACCEPTED_RISK_START],
        ],
        [
          'engine-owned accepted-risk end marker',
          region('compliance-attest', BUILD_REVIEW_ACCEPTED_RISK_END),
          customStep('compliance-attest'),
          ['compliance-attest', BUILD_REVIEW_ACCEPTED_RISK_END],
        ],
        [
          'engine-owned floor marker',
          region('compliance-attest', PR_BODY_FLOOR_MARKER),
          customStep('compliance-attest'),
          ['compliance-attest', PR_BODY_FLOOR_MARKER],
        ],
        [
          'engine-owned remediation-body marker',
          region('compliance-attest', NEEDS_REMEDIATION_BODY_MARKER),
          customStep('compliance-attest'),
          ['compliance-attest', NEEDS_REMEDIATION_BODY_MARKER],
        ],
        [
          'engine-owned halt sentinel',
          region('compliance-attest', HALT_PR_BANNER_SENTINEL),
          customStep('compliance-attest'),
          ['compliance-attest', HALT_PR_BANNER_SENTINEL],
        ],
      ])('rejects %s', async (_caseName, template, steps, expectedMessageParts) => {
        for (const name of ['compliance-attest', 'release-disposition', 'late-attest']) {
          await writeCustomSkill(name);
        }
        await writeConfig(steps);
        await writeTemplate(template);

        const result = await loadConfig(tmpDir);

        expect(result.ok).toBe(false);
        if (result.ok) return;
        for (const expected of expectedMessageParts) {
          expect(result.error.message).toContain(expected);
        }
      });
    });

    it('returns error with config-init remedy when config missing', async () => {
      const emptyDir = await mkdtemp(join(tmpdir(), 'config-missing-'));
      try {
        const result = await loadConfig(emptyDir);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.type).toBe('missing');
        expect(result.error.message).toContain('ai-conductor config init');
        expect(result.error.message).not.toContain('bin/migrate');
      } finally {
        await rm(emptyDir, { recursive: true, force: true });
      }
    });

    it('reports parse error with line number for malformed YAML', async () => {
      const badYaml = `harness_version: ">=1.0.0"
steps:
  bootstrap:
    model: haiku
  bad_indent
    : broken
`;
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), badYaml);

      const result = await loadConfig(tmpDir);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.type).toBe('parse_error');
      expect(result.error.message).toMatch(/line \d+/i);
    });

    it('rejects retired and arbitrary undeclared step names as custom steps missing after', async () => {
      const loadUndeclaredStep = async (name: string) => {
        await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), `steps:\n  ${name}:\n    max_retries: 2\n`);
        const result = await loadConfig(tmpDir);
        expect(result.ok).toBe(false);
        if (result.ok) throw new Error('expected config validation failure');
        return result.error;
      };

      const retired = await loadUndeclaredStep('wiring_check');
      const arbitrary = await loadUndeclaredStep('undeclared_step');

      expect(retired).toMatchObject({
        type: 'validation_error',
        message: 'Custom step "wiring_check" requires \'after: <existing-step>\'',
      });
      expect(arbitrary).toMatchObject({
        type: 'validation_error',
        message: 'Custom step "undeclared_step" requires \'after: <existing-step>\'',
      });
    });

    it('accepts config when harness version satisfies constraint', async () => {
      const configYaml = `harness_version: ">=1.0.0"\n`;
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), configYaml);

      const result = await loadConfig(tmpDir, '1.0.0');
      expect(result.ok).toBe(true);
    });

    it.each(['^1.2.0', '~1.5.0', '>=1.0.0 <2.0.0', '1.5.0', '>=0.99.0'])(
      'loads a satisfied harness version constraint: %s',
      async (constraint) => {
        await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), `harness_version: "${constraint}"\n`);

        await expect(loadConfig(tmpDir, '1.5.0')).resolves.toMatchObject({ ok: true });
      },
    );

    it.each(['^2.0.0', '~1.4.0', '>=2.0.0 <3.0.0', '1.4.0', '>=1.6.0'])(
      'rejects an unsatisfied harness version constraint: %s',
      async (constraint) => {
        await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), `harness_version: "${constraint}"\n`);

        const result = await loadConfig(tmpDir, '1.5.0');

        expect(result).toMatchObject({
          ok: false,
          error: {
            type: 'version_mismatch',
            message: expect.stringContaining('1.5.0'),
          },
        });
        if (!result.ok) expect(result.error.message).toContain(constraint);
      },
    );

    it('loads OTel attributes without an unknown-key warning', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'otel:\n  exporter: file\n  attributes:\n    service.name: conductor\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({ ok: true });
      if (!result.ok) return;
      expect(result.warnings).not.toContain('Unknown key in otel: "attributes"');
    });

    it('accepts known spool keys while warning once for an unknown nested key', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'otel:\n  exporter: otlp\n  endpoint: http://localhost:4318\n  spool:\n    max_bytes: 1048576\n    flush: true\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: true,
        warnings: [expect.stringMatching(/otel\.spool.*flush/i)],
      });
      if (!result.ok) return;
      expect(result.warnings).toHaveLength(1);
      expect(resolveOtelConfig(result.config, join(tmpDir, '.pipeline'))).toMatchObject({
        enabled: true,
        spool: { enabled: true, maxBytes: 1_048_576 },
      });
    });

    it('preserves an invalid spool max_bytes through loading so OTel disables with its named error', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'otel:\n  exporter: otlp\n  endpoint: http://localhost:4318\n  spool:\n    max_bytes: big\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({ ok: true });
      if (!result.ok) return;
      expect(resolveOtelConfig(result.config, join(tmpDir, '.pipeline'))).toMatchObject({
        enabled: false,
        error: expect.stringContaining('otel.spool.max_bytes'),
      });
    });

    it('rejects config when version too low', async () => {
      const configYaml = `harness_version: ">=2.0.0"\n`;
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), configYaml);

      const result = await loadConfig(tmpDir, '1.0.0');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.type).toBe('version_mismatch');
      expect(result.error.message).toContain('1.0.0');
      expect(result.error.message).toContain('>=2.0.0');
    });

    it.each([
      ['a number', 'harness_version: 1\n', /harness_version must be a string/],
      ['an empty string', 'harness_version: ""\n', /harness_version must not be empty/],
      ['an invalid range', 'harness_version: latest\n', /harness_version.*latest.*not a valid version range/i],
    ])('returns a validation error through project config loading for %s', async (_name, contents, diagnostic) => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), contents);

      const result = await loadConfig(tmpDir, '1.5.0');

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toMatchObject({ type: 'validation_error' });
      expect(result.error.message).toMatch(diagnostic);
    });

    it('loads a wildcard range with an installed version', async () => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), 'harness_version: "*"\n');

      await expect(loadConfig(tmpDir, '1.5.0')).resolves.toMatchObject({
        ok: true,
        config: { harness_version: '*' },
      });
    });

    it.each(['1.5.0', '0.0.1'])(
      'does not apply a version check when harness_version is absent (%s)',
      async (installedVersion) => {
        await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), '{}\n');

        await expect(loadConfig(tmpDir, installedVersion)).resolves.toMatchObject({ ok: true });
      },
    );

    it('parses valid .ai-conductor/config.yml (new flat schema)', async () => {
      // Note: we write skill paths here pointing at files we don't create, so
      // the validator's skill-file-exists check would fail if projectRoot is
      // passed. Use a plain override (model/disable) which needs no file.
      const configYaml = `
harness_version: ">=1.0.0"
defaults:
  model: sonnet
  effort: medium
phases:
  UNDERSTAND:
    effort: low
steps:
  memory:
    model: haiku
  architecture_diagram:
    disable: true
`;
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), configYaml);

      const result = await loadConfig(tmpDir, '1.0.0');

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.harness_version).toBe('>=1.0.0');
      expect(result.config.defaults?.model).toBe('sonnet');
      expect(result.config.defaults?.effort).toBe('medium');
      expect(result.config.phases?.UNDERSTAND?.effort).toBe('low');
      expect(result.config.steps?.memory?.model).toBe('haiku');
      expect(result.config.steps?.architecture_diagram?.disable).toBe(true);
      expect(result.warnings).toEqual([]);
    });

    it('keeps public project-only loading runtime-ready while the pre-merge pass defers defaults', async () => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), '{}\n');

      const ordinary = await loadConfig(tmpDir);
      const deferred = validateConfig({}, tmpDir, {
        source: 'project',
        materializeDefaults: false,
      });

      expect({
        ordinary: ordinary.ok
          ? {
              auto_restart_on_stale_engine: ordinary.config.auto_restart_on_stale_engine,
              build_review: ordinary.config.build_review,
              build_progress_halt: ordinary.config.build_progress_halt,
            }
          : ordinary,
        deferred: deferred.ok
          ? {
              auto_restart_on_stale_engine: deferred.config.auto_restart_on_stale_engine,
              build_review: deferred.config.build_review,
              build_progress_halt: deferred.config.build_progress_halt,
            }
          : deferred,
      }).toEqual({
        ordinary: {
          auto_restart_on_stale_engine: false,
          build_review: expect.objectContaining({ enabled: true }),
          build_progress_halt: {
            enabled: true,
            attempt_ceiling: 30,
            dispatch_ceiling: 20,
          },
        },
        deferred: {
          auto_restart_on_stale_engine: undefined,
          build_review: undefined,
          build_progress_halt: undefined,
        },
      });
    });
  });

  describe('validateConfig', () => {
    describe('tracker config field (Task 1)', () => {
      it('accepts a GitHub tracker backend without warnings', () => {
        const result = validateConfig({ tracker: { backend: 'github' } });

        expect(result).toMatchObject({
          ok: true,
          config: { tracker: { backend: 'github' } },
          warnings: [],
        });
      });

      it('preserves every supported Jira tracker field', () => {
        const result = validateConfig({
          tracker: {
            backend: 'jira',
            transport: 'api',
            credentials: 'jira-work',
            site: 'https://example.atlassian.net',
            project_key: 'ENG',
          },
        });

        expect(result).toMatchObject({
          ok: true,
          config: {
            tracker: {
              backend: 'jira',
              transport: 'api',
              credentials: 'jira-work',
              site: 'https://example.atlassian.net',
              project_key: 'ENG',
            },
          },
          warnings: [],
        });
      });

      it('rejects a Jira-only site configured for the GitHub tracker backend', () => {
        const result = validateConfig({
          tracker: {
            backend: 'github',
            site: 'https://example.atlassian.net',
          },
        });

        expect(result).toMatchObject({
          ok: false,
          error: {
            type: 'validation_error',
          },
        });
        if (result.ok) return;
        expect(result.error.message).toContain('tracker.site');
      });

      it.each([
        ['an unsupported backend', { backend: 'gitlab' }, 'tracker.backend', 'github', 'jira'],
        ['an unsupported Jira transport', { backend: 'jira', transport: 'ftp' }, 'tracker.transport', 'api', 'mcp'],
        ['an invalid Jira site URL', { backend: 'jira', site: 'not a url' }, 'tracker.site', 'https', undefined],
        ['an unknown tracker key', { backend: 'jira', token: 'secret' }, 'tracker.token', undefined, undefined],
      ])('rejects %s with a path-named error', (_name, tracker, path, acceptedOne, acceptedTwo) => {
        const result = validateConfig({ tracker });

        expect(result).toMatchObject({ ok: false, error: { type: 'validation_error' } });
        if (result.ok) return;
        expect(result.error.message).toContain(path);
        if (acceptedOne !== undefined) expect(result.error.message).toContain(acceptedOne);
        if (acceptedTwo !== undefined) expect(result.error.message).toContain(acceptedTwo);
      });
    });

    describe('codex_doctor_timeout_seconds', () => {
      it('resolves an omitted timeout to 10 seconds', () => {
        const result = validateConfig({});

        expect(result).toMatchObject({
          ok: true,
          config: { codex_doctor_timeout_seconds: 10 },
          warnings: [],
        });
      });

      it('preserves a finite positive fractional custom timeout', () => {
        const result = validateConfig({ codex_doctor_timeout_seconds: 0.5 });

        expect(result).toMatchObject({
          ok: true,
          config: { codex_doctor_timeout_seconds: 0.5 },
          warnings: [],
        });
      });

      it.each([
        ['zero', 0],
        ['a negative number', -1],
        ['a string', '30'],
        ['NaN', NaN],
        ['infinity', Infinity],
        ['a value that overflows milliseconds', Number.MAX_VALUE],
      ])('rejects %s with a field-specific diagnostic', (_name, value) => {
        const result = validateConfig({ codex_doctor_timeout_seconds: value });

        expect(result).toEqual({
          ok: false,
          error: {
            type: 'validation_error',
            message: 'codex_doctor_timeout_seconds must be a finite positive number representable in milliseconds',
          },
        });
        if (!result.ok) expect(result.error.message).not.toMatch(/unknown top-level key/i);
      });
    });

    it('returns top-level and nested defaults without mutating the caller input', () => {
      const input = {
        harness_version: '>=1.0.0',
        mergeable_autoresolve: { enabled: true },
      };
      const snapshot = structuredClone(input);

      const result = validateConfig(input);

      expect({
        normalized: result.ok
          ? {
              auto_restart_on_stale_engine: result.config.auto_restart_on_stale_engine,
              mergeable_autoresolve: result.config.mergeable_autoresolve,
            }
          : result,
        original: input,
        originalHasTopLevelDefault: Object.hasOwn(input, 'auto_restart_on_stale_engine'),
        originalHasNestedDefault: Object.hasOwn(input.mergeable_autoresolve, 'cooldownMinutes'),
      }).toEqual({
        normalized: {
          auto_restart_on_stale_engine: false,
          mergeable_autoresolve: {
            enabled: true,
            cooldownMinutes: 60,
          },
        },
        original: snapshot,
        originalHasTopLevelDefault: false,
        originalHasNestedDefault: false,
      });
    });

    it('preserves inputs across clamping, fallback, and unknown-key rejection', () => {
      const clampedInput = {
        attribution_audit_sample_pct: 150,
        defaults: { model: 'sonnet' },
      };
      const fallbackInput = {
        build_review: { enabled: 'banana' },
        defaults: { effort: 'medium' },
      };
      const topLevelRejectionInput = {
        defaults: { model: 'sonnet' },
        unknown_key: 'value',
      };
      const nestedRejectionInput = {
        steps: { memory: { model: 'haiku', bogus_key: 1 } },
      };
      const snapshots = structuredClone({
        clampedInput,
        fallbackInput,
        topLevelRejectionInput,
        nestedRejectionInput,
      });

      const clampedResult = validateConfig(clampedInput);
      const fallbackResult = validateConfig(fallbackInput);
      const topLevelRejectionResult = validateConfig(topLevelRejectionInput);
      const nestedRejectionResult = validateConfig(nestedRejectionInput);

      expect({
        outcomes: {
          clamped:
            clampedResult.ok && clampedResult.config.attribution_audit_sample_pct === 100
              ? clampedResult.warnings
              : clampedResult,
          fallback:
            fallbackResult.ok && fallbackResult.config.build_review?.enabled === true
              ? fallbackResult.warnings
              : fallbackResult,
          topLevelRejection:
            !topLevelRejectionResult.ok && topLevelRejectionResult.error.type === 'validation_error'
              ? topLevelRejectionResult.error.message.includes('unknown_key')
              : topLevelRejectionResult,
          nestedRejection:
            !nestedRejectionResult.ok && nestedRejectionResult.error.type === 'validation_error'
              ? nestedRejectionResult.error.message.includes('bogus_key')
              : nestedRejectionResult,
        },
        inputs: {
          clampedInput,
          fallbackInput,
          topLevelRejectionInput,
          nestedRejectionInput,
        },
      }).toEqual({
        outcomes: {
          clamped: ['attribution_audit_sample_pct out of range [0, 100]; clamped to 100.'],
          fallback: ['build_review.enabled has invalid value "banana", omitting.'],
          topLevelRejection: true,
          nestedRejection: true,
        },
        inputs: snapshots,
      });
    });

    it('returns validation errors without mutating non-cloneable inputs', () => {
      const unknownValue = () => 'unknown';
      const nestedValue = () => 'invalid';
      const nestedBlock = { enabled: nestedValue };
      const topLevelInput = { unknown_key: unknownValue };
      const nestedInput = { retry_routing: nestedBlock };

      const topLevelResult = validateConfig(topLevelInput);
      const nestedResult = validateConfig(nestedInput);

      expect({
        results: {
          topLevel: topLevelResult.ok
            ? topLevelResult.config
            : {
                type: topLevelResult.error.type,
                message: topLevelResult.error.message,
              },
          nested: nestedResult.ok
            ? nestedResult.config
            : {
                type: nestedResult.error.type,
                message: nestedResult.error.message,
              },
        },
        inputs: {
          topLevelInput,
          nestedInput,
        },
        identities: {
          unknownValueRetained: topLevelInput.unknown_key === unknownValue,
          nestedBlockRetained: nestedInput.retry_routing === nestedBlock,
          nestedValueRetained: nestedInput.retry_routing.enabled === nestedValue,
        },
      }).toEqual({
        results: {
          topLevel: {
            type: 'validation_error',
            message: 'Unknown top-level key: "unknown_key"',
          },
          nested: {
            type: 'validation_error',
            message: 'retry_routing.enabled must be a boolean',
          },
        },
        inputs: {
          topLevelInput: { unknown_key: unknownValue },
          nestedInput: { retry_routing: { enabled: nestedValue } },
        },
        identities: {
          unknownValueRetained: true,
          nestedBlockRetained: true,
          nestedValueRetained: true,
        },
      });
    });

    it('isolates returned nested objects and arrays from caller-owned references', () => {
      const input = {
        defaults: { model: 'sonnet' },
        model_fallback_ladder: ['fable', 'opus'],
      };
      const snapshot = structuredClone(input);
      const originalDefaults = input.defaults;
      const originalFallbackLadder = input.model_fallback_ladder;

      const result = validateConfig(input);
      if (!result.ok) throw new Error(result.error.message);
      if (!result.config.defaults || !result.config.model_fallback_ladder) {
        throw new Error('expected normalized nested configuration');
      }

      const returnedDefaults = result.config.defaults;
      const returnedFallbackLadder = result.config.model_fallback_ladder;
      returnedDefaults.model = 'haiku';
      returnedFallbackLadder.push('sonnet');

      expect({
        original: input,
        identities: {
          originalDefaultsRetained: input.defaults === originalDefaults,
          originalFallbackLadderRetained: input.model_fallback_ladder === originalFallbackLadder,
          returnedDefaultsIsolated: returnedDefaults !== originalDefaults,
          returnedFallbackLadderIsolated: returnedFallbackLadder !== originalFallbackLadder,
        },
      }).toEqual({
        original: snapshot,
        identities: {
          originalDefaultsRetained: true,
          originalFallbackLadderRetained: true,
          returnedDefaultsIsolated: true,
          returnedFallbackLadderIsolated: true,
        },
      });
    });

    it('defers absent project defaults while ordinary validation materializes them', () => {
      const input = {
        mergeable_autoresolve: { enabled: true },
      };

      const deferred = validateConfig(structuredClone(input), '/repo', {
        source: 'project',
        materializeDefaults: false,
      });
      const ordinary = validateConfig(structuredClone(input));

      expect({
        deferred: deferred.ok
          ? {
              auto_restart_on_stale_engine: deferred.config.auto_restart_on_stale_engine,
              build_review: deferred.config.build_review,
              mergeable_autoresolve: deferred.config.mergeable_autoresolve,
            }
          : deferred,
        ordinary: ordinary.ok
          ? {
              auto_restart_on_stale_engine: ordinary.config.auto_restart_on_stale_engine,
              build_review: ordinary.config.build_review,
              mergeable_autoresolve: ordinary.config.mergeable_autoresolve,
            }
          : ordinary,
      }).toEqual({
        deferred: {
          auto_restart_on_stale_engine: undefined,
          build_review: undefined,
          mergeable_autoresolve: {
            enabled: true,
            cooldownMinutes: 60,
          },
        },
        ordinary: {
          auto_restart_on_stale_engine: false,
          build_review: expect.objectContaining({ enabled: true }),
          mergeable_autoresolve: {
            enabled: true,
            cooldownMinutes: 60,
          },
        },
      });
    });

    it('rejects steps.<name> if not an object', () => {
      const result = validateConfig({
        steps: { memory: 'haiku' },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('steps.memory');
    });

    // Out-of-band steps (bootstrap/assess/remediate/attribution_verify) are
    // dispatched by name through the same step-definition lookup as the linear
    // gate loop, so routing config for one is built-in config — not a custom
    // step declaration that must carry `after`/`skill`.
    it.each(['bootstrap', 'assess', 'remediate', 'attribution_verify'])(
      'accepts routing config for out-of-band built-in step %s without after/skill',
      (step) => {
        const result = validateConfig({ steps: { [step]: { llm_provider: 'claude' } } });
        expect(result.ok).toBe(true);
      },
    );

    it('rejects after on an out-of-band built-in step', () => {
      const result = validateConfig({
        steps: { remediate: { after: 'build', skill: 'x/SKILL.md' } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('steps.remediate.after is not valid for built-in steps');
    });

    it('accepts rebase_resolution_attempts as a known top-level key', () => {
      const result = validateConfig({ rebase_resolution_attempts: 5 });
      expect(result.ok).toBe(true);
    });

    it('accepts validation_concurrency as a known top-level key', () => {
      const result = validateConfig({ validation_concurrency: 3 });
      expect(result.ok).toBe(true);
    });

    it('rejects a typo of validation_concurrency as an unknown top-level key', () => {
      const result = validateConfig({ validation_concurency: 3 });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('validation_concurency');
    });

    it('passes when validation_concurrency is absent', () => {
      const result = validateConfig({});
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.validation_concurrency).toBeUndefined();
    });

    it('rejects validation_concurrency when not a number', () => {
      const result = validateConfig({ validation_concurrency: 'three' as unknown as number });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('validation_concurrency');
    });

    it.each([0, -1, 1.5, 'two'] as const)(
      'rejects daemon_concurrency %j outside the accepted integer range [1, ∞)',
      (daemonConcurrency) => {
        const result = validateConfig({ daemon_concurrency: daemonConcurrency as never });
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.message).toContain('daemon_concurrency');
        expect(result.error.message).toContain('[1, ∞)');
      },
    );

    it('accepts daemon_concurrency 2 and resolveDaemonConcurrency returns it', () => {
      const result = validateConfig({ daemon_concurrency: 2 });
      expect(result.ok).toBe(true);
      expect(resolveDaemonConcurrency({ daemon_concurrency: 2 })).toBe(2);
    });

    it('resolveDaemonConcurrency defaults to 1 when daemon_concurrency is absent', () => {
      expect(resolveDaemonConcurrency({})).toBe(1);
    });

    it('accepts daemon_heap_limit_mb 6144 and retains it in the validated config', () => {
      const result = validateConfig({ daemon_heap_limit_mb: 6144 });

      expect(result).toMatchObject({
        ok: true,
        config: { daemon_heap_limit_mb: 6144 },
      });
    });

    it('accepts daemon_heap_dump_threshold_mb and daemon_heap_dump_retention and retains them', () => {
      const result = validateConfig({ daemon_heap_dump_threshold_mb: 2048, daemon_heap_dump_retention: 5 });

      expect(result).toMatchObject({
        ok: true,
        config: { daemon_heap_dump_threshold_mb: 2048, daemon_heap_dump_retention: 5 },
      });
    });

    it.each([
      ['daemon_heap_dump_threshold_mb', 0],
      ['daemon_heap_dump_threshold_mb', 1.5],
      ['daemon_heap_dump_threshold_mb', 'big'],
      ['daemon_heap_dump_retention', 0],
      ['daemon_heap_dump_retention', -2],
      ['daemon_heap_dump_retention', 2.5],
    ] as const)('rejects %s %j outside the accepted integer range [1, ∞)', (key, value) => {
      const result = validateConfig({ [key]: value as never });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain(key);
      expect(result.error.message).toContain('[1, ∞)');
    });

    it.each([0, -1, 1.5, 'big'] as const)(
      'rejects daemon_heap_limit_mb %j outside the accepted integer range [256, ∞)',
      (daemonHeapLimitMb) => {
        const result = validateConfig({ daemon_heap_limit_mb: daemonHeapLimitMb as never });

        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.message).toContain('daemon_heap_limit_mb');
        expect(result.error.message).toContain('[256, ∞)');
      },
    );

    it('resolveValidationConcurrency defaults to 4 when absent', () => {
      expect(resolveValidationConcurrency({})).toBe(4);
    });

    it('resolveValidationConcurrency returns explicit 3', () => {
      expect(resolveValidationConcurrency({ validation_concurrency: 3 })).toBe(3);
    });

    it('resolveValidationConcurrency returns explicit 1', () => {
      expect(resolveValidationConcurrency({ validation_concurrency: 1 })).toBe(1);
    });

    it('resolveValidationConcurrency clamps 0 to default 4', () => {
      expect(resolveValidationConcurrency({ validation_concurrency: 0 })).toBe(4);
    });

    it('resolveValidationConcurrency clamps negative to default 4', () => {
      expect(resolveValidationConcurrency({ validation_concurrency: -4 })).toBe(4);
    });

    it('resolveValidationConcurrency clamps NaN/non-numeric to default 4', () => {
      expect(
        resolveValidationConcurrency({
          validation_concurrency: NaN as unknown as number,
        }),
      ).toBe(4);
      expect(
        resolveValidationConcurrency({
          validation_concurrency: 'x' as unknown as number,
        }),
      ).toBe(4);
    });

    it('rejects disabling a gating step', () => {
      const result = validateConfig({
        steps: { stories: { disable: true } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/gating/i);
      expect(result.error.message).toContain('stories');
    });

    it('accepts steps.manual_test.disable: true — manual_test opts into config-disable', () => {
      const result = validateConfig({
        steps: { manual_test: { disable: true } },
      });
      expect(result.ok).toBe(true);
    });

    it('accepts steps.prd_audit.disable: true — prd_audit explicitly opts into config-disable', () => {
      const result = validateConfig({
        steps: { prd_audit: { disable: true } },
      });
      expect(result.ok).toBe(true);
    });

    it('accepts steps.memory.disable: true — advisory steps remain disableable', () => {
      const result = validateConfig({
        steps: { memory: { disable: true } },
      });
      expect(result.ok).toBe(true);
    });

    it('rejects steps.test_suite.disable: true — the native BUILD gate is non-disableable', () => {
      const result = validateConfig({
        steps: { test_suite: { disable: true } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/test_suite/);
      expect(result.error.message).toMatch(/gating/i);
    });

    it('rejects disabling a structural step', () => {
      const result = validateConfig({
        steps: { build: { disable: true } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('build');
      expect(result.error.message).toBe(
        'Cannot disable structural step: "build". Structural steps can never be disabled.',
      );
    });

    it('rejects invalid effort value', () => {
      const result = validateConfig({
        steps: { memory: { effort: 'exhaustive' } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/low\|medium\|high\|xhigh\|max/);
    });

    it('rejects invalid max_retries type', () => {
      const result = validateConfig({
        steps: { memory: { max_retries: 'three' } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/number/i);
    });

    it('rejects unknown top-level keys (fail-fast)', () => {
      const result = validateConfig({
        harness_version: '>=1.0.0',
        unknown_key: 'value',
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('unknown_key');
    });

    it('removes the obsolete top-level auth-park resolver and rejects stray config', () => {
      // This assertion protects the actual removal. The validator rejected
      // this top-level key before the cleanup, so rejection alone would not
      // distinguish a restored dead resolver from the intended API surface.
      expect(resolvedConfig).not.toHaveProperty('resolveAuthParkTimeoutMinutes');

      const result = validateConfig({ auth_park_timeout_minutes: 15 });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toBe('Unknown top-level key: "auth_park_timeout_minutes"');
    });

    it('rejects defaults.by_tier but keeps phase and step tier overrides valid', () => {
      const rejected = validateConfig({ defaults: { by_tier: { S: {} } } });
      expect(rejected.ok).toBe(false);
      if (!rejected.ok) expect(rejected.error.message).toBe('Unknown key in defaults: "by_tier"');

      expect(validateConfig({ phases: { BUILD: { by_tier: { S: {} } } } }).ok).toBe(true);
      expect(validateConfig({ steps: { build: { by_tier: { S: {} } } } }).ok).toBe(true);
    });

    it('rejects unknown step-level keys (fail-fast)', () => {
      const result = validateConfig({
        steps: { memory: { model: 'haiku', bogus_key: 1 } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('bogus_key');
    });

    it('rejects a stale retro step configuration by its unknown name', () => {
      const result = validateConfig({
        steps: { retro: { model: 'gpt-5.6-terra' } },
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toBe('Unknown step: retro');
    });

    it('accepts an empty complexity block and rejects its removed default tier as an unknown key', () => {
      expect(validateConfig({ complexity: {} }).ok).toBe(true);

      const result = validateConfig({ complexity: { default_tier: 'M' } });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toBe('Unknown key in complexity: "default_tier"');
    });

    it('rejects the removed TDD model configuration as an unknown step-level key', () => {
      const result = validateConfig({
        llm_provider: 'codex',
        steps: {
          build: {
            tdd: {
              red: { model: 'gpt-5.6-luna' },
              green: { model: 'gpt-5.6-terra' },
            },
          },
        },
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toBe('Unknown key in steps.build: "tdd"');
    });

    it('rejects invalid phase name', () => {
      const result = validateConfig({
        phases: { NONEXISTENT: { effort: 'medium' } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('NONEXISTENT');
    });

    it('rejects custom step with missing SKILL.md', () => {
      const result = validateConfig(
        {
          steps: {
            lint: { after: 'build', skill: 'nonexistent-skill', enforcement: 'gating' },
          },
        },
        tmpDir,
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.type).toBe('validation_error');
      expect(result.error.message).toContain('nonexistent-skill');
    });

    it('rejects custom step with unknown after target', () => {
      const result = validateConfig({
        steps: {
          lint: { after: 'nonexistent_step', skill: 'custom-lint', enforcement: 'gating' },
        },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('nonexistent_step');
    });

    it('rejects custom step without after', () => {
      const result = validateConfig({
        steps: { lint: { skill: 'custom-lint' } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/after/);
    });

    it('rejects when on gating and structural custom steps while allowing advisory custom steps', () => {
      const customStep = (enforcement: 'gating' | 'structural' | 'advisory') => ({
        steps: {
          lint: {
            after: 'build',
            skill: 'custom-lint',
            enforcement,
            when: 'tier == S',
          },
        },
      });

      const outcomes = (['gating', 'structural', 'advisory'] as const).map((enforcement) => {
        const result = validateConfig(customStep(enforcement));
        return result.ok ? 'accepted' : result.error.message;
      });

      expect(outcomes).toEqual([
        'Cannot condition gating step: "lint" with when:. Only advisory steps and gating steps that allow config disabling may be conditional.',
        'Cannot condition structural step: "lint" with when:. Structural steps can never be conditional.',
        'accepted',
      ]);
    });

    it('rejects disable on gating and structural custom steps while allowing advisory custom steps', () => {
      const customStep = (enforcement?: 'gating' | 'structural' | 'advisory') => ({
        steps: {
          lint: {
            after: 'build',
            skill: 'custom-lint',
            ...(enforcement === undefined ? {} : { enforcement }),
            disable: true,
          },
        },
      });

      const outcomes = (['gating', 'structural', 'advisory', undefined] as const).map((enforcement) => {
        const result = validateConfig(customStep(enforcement));
        return result.ok ? 'accepted' : result.error.message;
      });

      expect(outcomes).toEqual([
        'Cannot disable gating step: "lint". Only advisory steps and gating steps that allow config disabling may be disabled.',
        'Cannot disable structural step: "lint". Structural steps can never be disabled.',
        'accepted',
        'accepted',
      ]);
    });

    it('accepts custom step with valid after target and existing SKILL.md', async () => {
      await mkdir(join(tmpDir, 'skills', 'custom-lint'), { recursive: true });
      await writeFile(join(tmpDir, 'skills', 'custom-lint', 'SKILL.md'), '---\nname: custom-lint\n---\n');

      const result = validateConfig(
        {
          steps: {
            lint: {
              after: 'build',
              skill: 'skills/custom-lint/SKILL.md',
              enforcement: 'gating',
            },
          },
        },
        tmpDir,
      );

      expect(result.ok).toBe(true);
    });

    it('accepts an exact .pipeline completion artifact for a custom step', () => {
      const result = validateConfig({
        steps: {
          lint: {
            after: 'build',
            skill: 'custom-lint',
            enforcement: 'gating',
            completion_artifact: '.pipeline/custom-lint-pass',
          },
        },
      });

      expect(result.ok).toBe(true);
    });

    it('enforces the custom-step completion artifact path boundary', () => {
      const customStepConfig = (completionArtifact: string) => ({
        steps: {
          lint: {
            after: 'build',
            skill: 'custom-lint',
            enforcement: 'gating',
            completion_artifact: completionArtifact,
          },
        },
      });
      const configs = [
        customStepConfig(''),
        customStepConfig('/'),
        customStepConfig('.pipeline-evil/pass'),
        customStepConfig('.pipeline/../pass'),
        customStepConfig('.pipeline/*-pass'),
        customStepConfig('.pipeline/'),
        customStepConfig('.pipeline//pass'),
        customStepConfig('.pipeline/pass'),
        { steps: { memory: { completion_artifact: '.pipeline/memory-pass' } } },
      ];

      const outcomes = configs.map((config) => {
        const result = validateConfig(config);
        return result.ok ? 'accepted' : result.error.message;
      });

      expect(outcomes).toEqual([
        'steps.lint.completion_artifact must be a non-empty string',
        'steps.lint.completion_artifact must be repository-relative',
        'steps.lint.completion_artifact must be under .pipeline/',
        'steps.lint.completion_artifact must not contain traversal segments',
        'steps.lint.completion_artifact must be an exact file path without glob syntax',
        'steps.lint.completion_artifact must name a file under .pipeline/',
        'steps.lint.completion_artifact must be normalized',
        'accepted',
        'steps.memory.completion_artifact is not valid for built-in steps',
      ]);
    });

    it('accepts gate and kickback_target for a custom step', () => {
      const result = validateConfig({
        steps: {
          lint: {
            after: 'build',
            skill: 'custom-lint',
            gate: false,
            kickback_target: true,
          },
        },
      });

      expect(result.ok).toBe(true);
    });

    it('rejects gate and kickback_target for built-in steps', () => {
      const result = validateConfig({
        steps: { plan: { gate: false, kickback_target: true } },
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('plan');
      expect(result.error.message).toContain('custom steps only');
    });

    it('rejects a non-boolean custom-step gate', () => {
      const result = validateConfig({
        steps: { lint: { after: 'build', skill: 'custom-lint', gate: 'loop' } },
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('gate');
      expect(result.error.message).toContain('boolean');
    });

    it('rejects a non-boolean custom-step kickback_target', () => {
      const result = validateConfig({
        steps: { lint: { after: 'build', skill: 'custom-lint', kickback_target: 'yes' } },
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('kickback_target');
      expect(result.error.message).toContain('boolean');
    });

    it('rejects built-in step setting `after` (fail-fast)', () => {
      const result = validateConfig({
        steps: { memory: { after: 'worktree' } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('after');
      expect(result.error.message).toContain('memory');
    });

    it('rejects built-in step setting `enforcement` (fail-fast)', () => {
      const result = validateConfig({
        steps: { memory: { enforcement: 'gating' } },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('enforcement');
    });

    it('accepts chained custom steps (after: <sibling-custom>)', async () => {
      await mkdir(join(tmpDir, 'skills', 'lint'), { recursive: true });
      await writeFile(join(tmpDir, 'skills', 'lint', 'SKILL.md'), '---\nname: lint\n---\n');
      await mkdir(join(tmpDir, 'skills', 'format'), { recursive: true });
      await writeFile(join(tmpDir, 'skills', 'format', 'SKILL.md'), '---\nname: format\n---\n');

      const result = validateConfig(
        {
          steps: {
            lint: {
              after: 'build',
              skill: 'skills/lint/SKILL.md',
              enforcement: 'advisory',
            },
            format: {
              after: 'lint',
              skill: 'skills/format/SKILL.md',
              enforcement: 'advisory',
            },
          },
        },
        tmpDir,
      );
      expect(result.ok).toBe(true);
    });
  });

  describe('markdown_viewer validation', () => {
    it('accepts a valid preset block', () => {
      const result = validateConfig({
        markdown_viewer: {
          preset: 'glow',
          command: 'glow',
          args: ['-p', '-w', '80', '{file}'],
          mode: 'inline',
        },
      });
      expect(result.ok).toBe(true);
    });

    it('rejects args without {file} placeholder', () => {
      const result = validateConfig({
        markdown_viewer: { command: 'glow', args: ['-p', '-w', '80'], mode: 'inline' },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/\{file\}/);
    });

    it('rejects invalid mode', () => {
      const result = validateConfig({
        markdown_viewer: { command: 'glow', args: ['{file}'], mode: 'weird' },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/inline\|blocking\|external/);
    });

    it('rejects unknown keys under markdown_viewer', () => {
      const result = validateConfig({
        markdown_viewer: { command: 'glow', args: ['{file}'], mode: 'inline', bogus: 1 },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/bogus/);
    });

    it('rejects non-string args entries', () => {
      const result = validateConfig({
        markdown_viewer: { command: 'glow', args: ['-w', 80, '{file}'], mode: 'inline' },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/array of strings/);
    });
  });

  describe('mermaid_renderer validation', () => {
    it('accepts a valid preset block', () => {
      const result = validateConfig({
        mermaid_renderer: {
          preset: 'html',
          command: '',
          args: ['{file}'],
          mode: 'external',
        },
      });
      expect(result.ok).toBe(true);
    });

    it('accepts a block with no command (html/none presets need no tool)', () => {
      const result = validateConfig({
        mermaid_renderer: { preset: 'none', args: ['{file}'], mode: 'external' },
      });
      expect(result.ok).toBe(true);
    });

    it('rejects args without {file} placeholder', () => {
      const result = validateConfig({
        mermaid_renderer: { preset: 'custom', command: 'mmdc', args: ['-i'], mode: 'external' },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/\{file\}/);
    });

    it('rejects invalid mode', () => {
      const result = validateConfig({
        mermaid_renderer: { preset: 'custom', command: 'mmdc', args: ['{file}'], mode: 'weird' },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/inline\|blocking\|external/);
    });

    it('rejects unknown keys under mermaid_renderer', () => {
      const result = validateConfig({
        mermaid_renderer: { preset: 'custom', command: 'mmdc', args: ['{file}'], mode: 'external', bogus: 1 },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/bogus/);
    });
  });

  describe('conductor block validation', () => {
    it('accepts tagged/main/stable update_channel', () => {
      expect(
        (['tagged', 'stable', 'main'] as const).map(
          (update_channel) => validateConfig({ conductor: { update_channel } }).ok,
        ),
      ).toEqual([true, true, true]);
    });

    it('rejects other update_channel values', () => {
      const result = validateConfig({ conductor: { update_channel: 'nightly' } });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/tagged/);
    });

    it('rejects non-boolean auto_check', () => {
      const result = validateConfig({ conductor: { auto_check: 'yes' } });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/boolean/);
    });

    it('rejects a conductor block from project source and accepts it after merge', () => {
      const project = validateConfig({ conductor: {} }, '/repo', { source: 'project' });
      expect(project.ok).toBe(false);
      if (!project.ok) {
        expect(project.error.message).toMatch(/\.ai-conductor\/config\.yml/);
        expect(project.error.message).toMatch(/Move.*~\/.ai-conductor\/config\.yml/);
      }
      expect(validateConfig({ conductor: {} }, '/repo', { source: 'merged' }).ok).toBe(true);
    });
  });

  describe('OTel credential references', () => {
    it('accepts a command header in project-source configuration', () => {
      expect(
        validateConfig(
          {
            otel: {
              exporter: 'otlp',
              endpoint: 'http://localhost:4318',
              headers: { Authorization: { command: ['security', 'find-generic-password'] } },
            },
          },
          '/repo',
          { source: 'project' },
        ),
      ).toMatchObject({ ok: true });
    });
  });

  describe('acceptance_spec_globs validation', () => {
    it('accepts an array of glob strings', () => {
      const result = validateConfig({
        acceptance_spec_globs: ['*/spec/**/*', 'api/spec/**/*'],
      });
      expect(result.ok).toBe(true);
    });

    it('rejects a non-array value', () => {
      const result = validateConfig({ acceptance_spec_globs: 'spec/**/*' });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/array/);
    });

    it('rejects an array with a non-string entry', () => {
      const result = validateConfig({ acceptance_spec_globs: ['ok', 42] });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/strings/);
    });

    it('lets a project array replace a user array via mergeConfigs', () => {
      const merged = mergeConfigs(
        { acceptance_spec_globs: ['tests/**/*'] },
        { acceptance_spec_globs: ['*/spec/**/*'] },
      );
      expect(merged.acceptance_spec_globs).toEqual(['*/spec/**/*']);
    });
  });

  describe('test_suite config block', () => {
    it('loads and preserves ordered command entries without suite names or runner identifiers', async () => {
      const commands = [
        { command: 'npm run test:unit' },
        {
          command: 'npm run test:integration',
          working_directory: 'src/conductor',
          timeout_seconds: 1800,
        },
      ];
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  commands:\n    - command: npm run test:unit\n    - command: npm run test:integration\n      working_directory: src/conductor\n      timeout_seconds: 1800\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.test_suite?.commands).toEqual(commands);
    });

    it.each([
      [
        'accepts omitted and finite positive entry timeouts',
        'test_suite:\n  commands:\n    - command: npm run test:unit\n    - command: npm run test:integration\n      timeout_seconds: 45\n',
        [{ command: 'npm run test:unit' }, { command: 'npm run test:integration', timeout_seconds: 45 }],
      ],
      [
        'rejects a zero entry timeout without default substitution',
        'test_suite:\n  commands:\n    - command: npm test\n      timeout_seconds: 0\n',
        /test_suite\.commands\[0\]\.timeout_seconds/,
      ],
      [
        'rejects a negative entry timeout without default substitution',
        'test_suite:\n  commands:\n    - command: npm test\n      timeout_seconds: -1\n',
        /test_suite\.commands\[0\]\.timeout_seconds/,
      ],
      [
        'rejects a YAML NaN entry timeout without default substitution',
        'test_suite:\n  commands:\n    - command: npm test\n      timeout_seconds: .nan\n',
        /test_suite\.commands\[0\]\.timeout_seconds/,
      ],
      [
        'rejects a YAML positive infinity entry timeout without default substitution',
        'test_suite:\n  commands:\n    - command: npm test\n      timeout_seconds: .inf\n',
        /test_suite\.commands\[0\]\.timeout_seconds/,
      ],
      [
        'rejects a YAML negative infinity entry timeout without default substitution',
        'test_suite:\n  commands:\n    - command: npm test\n      timeout_seconds: -.inf\n',
        /test_suite\.commands\[0\]\.timeout_seconds/,
      ],
      [
        'rejects a string entry timeout without default substitution',
        'test_suite:\n  commands:\n    - command: npm test\n      timeout_seconds: slow\n',
        /test_suite\.commands\[0\]\.timeout_seconds/,
      ],
      [
        'rejects a null entry timeout without default substitution',
        'test_suite:\n  commands:\n    - command: npm test\n      timeout_seconds: null\n',
        /test_suite\.commands\[0\]\.timeout_seconds/,
      ],
    ])('%s', async (_name, yaml, expected) => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), yaml);

      const result = await loadConfig(tmpDir);

      if (expected instanceof RegExp) {
        expect(result.ok ? '' : result.error.message).toMatch(expected);
        return;
      }
      expect(result.ok && result.config.test_suite?.commands).toEqual(expected);
    });

    it('rejects an absolute working directory in a command entry with its index', () => {
      const result = validateConfig(
        {
          test_suite: {
            commands: [{ command: 'npm test', working_directory: '/tmp/outside-project' }],
          },
        },
        tmpDir,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'test_suite.commands[0].working_directory must be a relative path within the project root',
        },
      });
    });

    it('rejects a parent escape in a command entry with its index', () => {
      const result = validateConfig(
        {
          test_suite: {
            commands: [{ command: 'npm test', working_directory: '../outside-project' }],
          },
        },
        tmpDir,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'test_suite.commands[0].working_directory must be a relative path within the project root',
        },
      });
    });

    it('rejects an outward symlink in a command entry with its index', async () => {
      const outside = await mkdtemp(join(tmpdir(), 'config-outside-'));
      try {
        await symlink(outside, join(tmpDir, 'outward-link'));

        const result = validateConfig(
          {
            test_suite: {
              commands: [{ command: 'npm test', working_directory: 'outward-link' }],
            },
          },
          tmpDir,
        );

        expect(result).toMatchObject({
          ok: false,
          error: {
            type: 'validation_error',
            message: 'test_suite.commands[0].working_directory must be a relative path within the project root',
          },
        });
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });

    it.each([
      ['an empty list', 'test_suite:\n  commands: []\n', /test_suite\.commands/],
      ['a non-array list', 'test_suite:\n  commands: npm test\n', /test_suite\.commands/],
      ['a null entry', 'test_suite:\n  commands:\n    - null\n', /test_suite\.commands.*\[0\]/],
      ['a string entry', 'test_suite:\n  commands:\n    - npm test\n', /test_suite\.commands.*\[0\]/],
      ['an array entry', 'test_suite:\n  commands:\n    - [npm, test]\n', /test_suite\.commands.*\[0\]/],
      ['an entry missing command', 'test_suite:\n  commands:\n    - {}\n', /test_suite\.commands.*\[0\].*command/],
      [
        'an entry with a blank command',
        'test_suite:\n  commands:\n    - command: "   "\n',
        /test_suite\.commands.*\[0\].*command/,
      ],
      [
        'an entry with a non-string command',
        'test_suite:\n  commands:\n    - command: 42\n',
        /test_suite\.commands.*\[0\].*command/,
      ],
      [
        'an entry with an unknown key',
        'test_suite:\n  commands:\n    - command: npm test\n      retries: 2\n',
        /test_suite\.commands.*\[0\].*retries/,
      ],
    ])('rejects commands with %s', async (_name, yaml, message) => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), yaml);

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: false,
        error: { type: 'validation_error', message: expect.stringMatching(message) },
      });
    });

    it('rejects scalar command and commands in the same project declaration', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  commands:\n    - command: npm run test:unit\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(/test_suite.*command.*commands|test_suite.*commands.*command/),
        },
      });
    });

    it('rejects scalar command and commands together after ordinary user/project merging', async () => {
      const home = await mkdtemp(join(tmpdir(), 'config-user-'));
      try {
        process.env.HOME = home;
        delete process.env.AI_CONDUCTOR_USER_CONFIG_DIR;
        await mkdir(join(home, '.ai-conductor'), { recursive: true });
        await writeFile(
          join(home, '.ai-conductor', 'config.yml'),
          'test_suite:\n  commands:\n    - command: npm run test:unit\n',
        );
        await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), 'test_suite:\n  command: npm test\n');

        const result = await loadMergedConfig(tmpDir);

        expect(result).toMatchObject({
          ok: false,
          error: {
            type: 'validation_error',
            message: expect.stringMatching(/test_suite.*command.*commands|test_suite.*commands.*command/),
          },
        });
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    });

    it('replaces a user command list with the ordered project list without concatenation', async () => {
      const home = await mkdtemp(join(tmpdir(), 'config-user-'));
      try {
        process.env.HOME = home;
        delete process.env.AI_CONDUCTOR_USER_CONFIG_DIR;
        await mkdir(join(home, '.ai-conductor'), { recursive: true });
        await writeFile(
          join(home, '.ai-conductor', 'config.yml'),
          'test_suite:\n  commands:\n    - command: npm run test:obsolete\n',
        );
        await writeFile(
          join(tmpDir, '.ai-conductor', 'config.yml'),
          'test_suite:\n  commands:\n    - command: npm run test:unit\n    - command: npm run test:integration\n',
        );

        const result = await loadMergedConfig(tmpDir);

        expect(result).toMatchObject({
          ok: true,
          config: {
            test_suite: {
              commands: [{ command: 'npm run test:unit' }, { command: 'npm run test:integration' }],
            },
          },
        });
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    });

    it.each([
      [
        'a scalar aggregate command',
        'test_suite:\n  command: npm test\n  scoped_command: npx vitest run {selectors}\n',
        { command: 'npm test' },
      ],
      [
        'an aggregate command list',
        'test_suite:\n  commands:\n    - command: npm run test:unit\n  scoped_command: npx vitest run {selectors}\n',
        { commands: [{ command: 'npm run test:unit' }] },
      ],
    ])('loads %s alongside scoped_command', async (_name, yaml, aggregate) => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), yaml);

      const result = await loadConfig(tmpDir);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.test_suite).toMatchObject({
        ...aggregate,
        scoped_command: 'npx vitest run {selectors}',
      });
    });

    it('resolves aggregate verification with an all-none drift budget', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  verification:\n    mode: aggregate\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result.ok && result.config.test_suite?.verification).toEqual({
        mode: 'aggregate',
        drift_budget: {
          additional_inputs: 'none',
          dependencies: 'none',
          environment: 'none',
          migrations: 'none',
          project_config: 'none',
          source: 'none',
          test_infrastructure: 'none',
          tests: 'none',
        },
      });
    });

    it('resolves declared budgetable drift bounds exactly', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  verification:\n    drift_budget:\n      source: 20\n      tests: none\n      test_infrastructure: unlimited\n      additional_inputs: 3\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result.ok && result.config.test_suite?.verification).toEqual({
        mode: 'aggregate',
        drift_budget: {
          additional_inputs: 3,
          dependencies: 'none',
          environment: 'none',
          migrations: 'none',
          project_config: 'none',
          source: 20,
          test_infrastructure: 'unlimited',
          tests: 'none',
        },
      });
    });

    it('resolves scoped verification when the scoped command is valid', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  scoped_command: npx vitest run {selectors}\n  verification:\n    mode: scoped\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result.ok && result.config.test_suite?.verification?.mode).toBe('scoped');
    });

    it('rejects scoped verification without test_suite.scoped_command', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  verification:\n    mode: scoped\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(/test_suite\.scoped_command/),
        },
      });
    });

    it('rejects a non-object test_suite.verification block', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  verification: []\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(/test_suite\.verification/),
        },
      });
    });

    it('rejects a non-object test_suite.verification.drift_budget block', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  verification:\n    drift_budget: []\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(/test_suite\.verification\.drift_budget/),
        },
      });
    });

    it('rejects an unknown drift_budget category and lists the valid categories', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  verification:\n    drift_budget:\n      deploys: 1\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(
            /deploys.*additional_inputs.*dependencies.*environment.*migrations.*project_config.*source.*test_infrastructure.*tests/i,
          ),
        },
      });
    });

    it.each(['dependencies', 'environment', 'migrations', 'project_config'])(
      'rejects unbudgetable drift_budget category %s',
      async (category) => {
        await writeFile(
          join(tmpDir, '.ai-conductor', 'config.yml'),
          `test_suite:\n  command: npm test\n  verification:\n    drift_budget:\n      ${category}: 1\n`,
        );

        const result = await loadConfig(tmpDir);

        expect(result).toMatchObject({
          ok: false,
          error: {
            type: 'validation_error',
            message: `test_suite.verification.drift_budget.${category} is unbudgetable`,
          },
        });
      },
    );

    it.each(['dependencies', 'environment', 'migrations', 'project_config'])(
      'rejects explicit none for unbudgetable drift_budget category %s',
      async (category) => {
        await writeFile(
          join(tmpDir, '.ai-conductor', 'config.yml'),
          `test_suite:\n  command: npm test\n  verification:\n    drift_budget:\n      ${category}: none\n`,
        );

        const result = await loadConfig(tmpDir);

        expect(result).toMatchObject({
          ok: false,
          error: {
            type: 'validation_error',
            message: `test_suite.verification.drift_budget.${category} is unbudgetable`,
          },
        });
      },
    );

    it.each([
      ['zero', 0],
      ['a negative value', -1],
      ['a non-integer value', 1.5],
    ])('rejects %s drift_budget bounds with the full key and value', async (_name, bound) => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        `test_suite:\n  command: npm test\n  verification:\n    drift_budget:\n      source: ${bound}\n`,
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(new RegExp(`test_suite\\.verification\\.drift_budget\\.source.*${bound}`)),
        },
      });
    });

    it('rejects an invalid verification mode and lists aggregate and scoped', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  verification:\n    mode: selective\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(/selective.*aggregate.*scoped/i),
        },
      });
    });

    it('requires changed_command with a {base} placeholder for changed mode', async () => {
      const config = join(tmpDir, '.ai-conductor', 'config.yml');
      await writeFile(config, 'test_suite:\n  command: npm test\n  verification:\n    mode: changed\n');
      expect(await loadConfig(tmpDir)).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/changed_command must be configured/) },
      });

      await writeFile(
        config,
        'test_suite:\n  command: npm test\n  changed_command: npm test\n  verification:\n    mode: changed\n',
      );
      expect(await loadConfig(tmpDir)).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/\{base\}/) },
      });

      await writeFile(
        config,
        'test_suite:\n  command: npm test\n  changed_command: npm test -- --changed {base}\n  verification:\n    mode: changed\n',
      );
      expect(await loadConfig(tmpDir)).toMatchObject({
        ok: true,
        config: { test_suite: { verification: { mode: 'changed' } } },
      });
    });

    it('validates test_suite.verification.full_suite for changed mode only', async () => {
      const config = join(tmpDir, '.ai-conductor', 'config.yml');
      const changed = (extra: string) =>
        `test_suite:\n  command: npm test\n  changed_command: npm test -- --changed {base}\n  verification:\n    mode: changed\n${extra}`;
      await writeFile(config, changed(''));
      expect(await loadConfig(tmpDir)).toMatchObject({
        ok: true,
        config: { test_suite: { verification: { full_suite: 'before_publish' } } },
      });
      for (const value of ['before_publish', 'once', 'skip']) {
        await writeFile(config, changed(`    full_suite: ${value}\n`));
        expect(await loadConfig(tmpDir)).toMatchObject({
          ok: true,
          config: { test_suite: { verification: { mode: 'changed', full_suite: value } } },
        });
      }
      await writeFile(config, changed('    full_suite: sometimes\n'));
      expect(await loadConfig(tmpDir)).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/full_suite "sometimes" must be/) },
      });
      await writeFile(
        config,
        'test_suite:\n  command: npm test\n  verification:\n    mode: aggregate\n    full_suite: once\n',
      );
      expect(await loadConfig(tmpDir)).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/full_suite is only valid when .*"changed"/) },
      });
    });

    it('rejects an unknown verification key by name', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  verification:\n    retries: 2\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(/retries/i),
        },
      });
    });

    it('defaults absent verification to aggregate mode with an all-none drift budget', async () => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), 'test_suite:\n  command: npm test\n');

      const result = await loadConfig(tmpDir);

      expect(result.ok && result.config.test_suite?.verification).toEqual({
        mode: 'aggregate',
        drift_budget: {
          additional_inputs: 'none',
          dependencies: 'none',
          environment: 'none',
          migrations: 'none',
          project_config: 'none',
          source: 'none',
          test_infrastructure: 'none',
          tests: 'none',
        },
      });
    });

    it('loads and exposes an optional scoped_command template', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  scoped_command: npx vitest run {selectors}\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.test_suite?.scoped_command).toBe('npx vitest run {selectors}');
    });

    it('loads an unchanged scalar-only test_suite declaration', async () => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), 'test_suite:\n  command: npm test\n');

      const result = await loadConfig(tmpDir);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.test_suite?.command).toBe('npm test');
      expect(result.config.test_suite?.commands).toBeUndefined();
    });

    it('loads an unchanged scoped-only test_suite declaration', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  scoped_command: npx vitest run {selectors}\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.test_suite?.scoped_command).toBe('npx vitest run {selectors}');
      expect(result.config.test_suite?.command).toBeUndefined();
      expect(result.config.test_suite?.commands).toBeUndefined();
    });

    it('rejects a scoped_command template without the selector placeholder', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'test_suite:\n  command: npm test\n  scoped_command: npx vitest run\n',
      );

      const result = await loadConfig(tmpDir);

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(/test_suite\.scoped_command.*\{selectors\}/),
        },
      });
    });

    it.each([
      ['an empty string', ''],
      ['a whitespace-only string', '   '],
      ['a number', 42],
      ['a list', ['npx', 'vitest', 'run', '{selectors}']],
      ['an object', { command: 'npx vitest run {selectors}' }],
    ])('rejects scoped_command that is %s', (_name, scopedCommand) => {
      const result = validateConfig({
        test_suite: { command: 'npm test', scoped_command: scopedCommand },
      });

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(/test_suite\.scoped_command/),
        },
      });
    });

    it('loads a test_suite without scoped_command as undefined', async () => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), 'test_suite:\n  command: npm test\n');

      const result = await loadConfig(tmpDir);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.test_suite?.scoped_command).toBeUndefined();
    });

    it('accepts an aggregate suite declaration with every configurable drift budget', () => {
      const testSuite = {
        command: 'npm test',
        working_directory: 'src/conductor',
        timeout_seconds: 1800,
        inputs: ['test-support/**'],
        environment: ['CI', 'DATABASE_URL'],
        verification: {
          mode: 'aggregate',
          drift_budget: {
            additional_inputs: 'none',
            source: 'none',
            test_infrastructure: 'none',
            tests: 'none',
          },
        },
      };

      const result = validateConfig({ test_suite: testSuite });

      expect(result.ok && result.config.test_suite).toEqual({
        ...testSuite,
        verification: {
          ...testSuite.verification,
          drift_budget: {
            ...testSuite.verification.drift_budget,
            dependencies: 'none',
            environment: 'none',
            migrations: 'none',
            project_config: 'none',
          },
        },
      });
    });

    it.each([
      ['a non-object block', 'npm test', /test_suite must be an object/],
      ['an unknown key', { command: 'npm test', retries: 2 }, /test_suite.*retries/],
      ['a missing command', {}, /test_suite\.command/],
      ['a blank command', { command: '   ' }, /test_suite\.command/],
      ['a non-numeric timeout', { command: 'npm test', timeout_seconds: 'slow' }, /test_suite\.timeout_seconds/],
      ['a zero timeout', { command: 'npm test', timeout_seconds: 0 }, /test_suite\.timeout_seconds/],
      ['a negative timeout', { command: 'npm test', timeout_seconds: -1 }, /test_suite\.timeout_seconds/],
      ['a non-string inputs entry', { command: 'npm test', inputs: ['package.json', 42] }, /test_suite\.inputs/],
      [
        'a non-string environment entry',
        { command: 'npm test', environment: ['CI', false] },
        /test_suite\.environment/,
      ],
      [
        'an absolute working directory',
        { command: 'npm test', working_directory: '/tmp/project' },
        /test_suite\.working_directory/,
      ],
      [
        'a working directory that escapes the project root',
        { command: 'npm test', working_directory: '../outside' },
        /test_suite\.working_directory/,
      ],
    ])('rejects %s with a field-specific error', (_name, testSuite, expectedMessage) => {
      const result = validateConfig({ test_suite: testSuite }, tmpDir);

      expect(result.ok ? '' : result.error.message).toMatch(expectedMessage);
    });

    it('rejects an existing working_directory symlink that escapes the project root', async () => {
      const outside = await mkdtemp(join(tmpdir(), 'config-outside-'));
      try {
        await symlink(outside, join(tmpDir, 'linked-workdir'));

        const result = validateConfig(
          { test_suite: { command: 'npm test', working_directory: 'linked-workdir' } },
          tmpDir,
        );

        expect(result.ok ? '' : result.error.message).toMatch(/test_suite\.working_directory/);
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });

    it('keeps the entire test_suite block optional at global config validation', () => {
      expect(validateConfig({}).ok).toBe(true);
    });
  });

  describe('model_fallback_ladder validation', () => {
    it('accepts an array of non-empty model strings', () => {
      const result = validateConfig({ model_fallback_ladder: ['fable', 'opus'] });
      expect(result.ok).toBe(true);
    });

    it('accepts an empty array (no fallback)', () => {
      const result = validateConfig({ model_fallback_ladder: [] });
      expect(result.ok).toBe(true);
    });

    it('rejects a string value instead of an array', () => {
      const result = validateConfig({ model_fallback_ladder: 'fable' });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/model_fallback_ladder/);
    });

    it('rejects an array containing a number', () => {
      const result = validateConfig({ model_fallback_ladder: ['fable', 5] });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/model_fallback_ladder/);
    });

    it('rejects an array containing an empty string', () => {
      const result = validateConfig({ model_fallback_ladder: ['fable', ''] });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/model_fallback_ladder/);
    });
  });

  describe('mergeConfigs', () => {
    it.each([
      {
        name: 'project scalar replaces a user array',
        user: { llm_provider: ['claude', 'codex'] },
        project: { llm_provider: 'codex' },
        expected: 'codex',
      },
      {
        name: 'project array replaces a user scalar without index merging',
        user: { llm_provider: 'claude' },
        project: { llm_provider: ['codex', 'claude'] },
        expected: ['codex', 'claude'],
      },
    ] satisfies Array<{
      name: string;
      user: Parameters<typeof mergeConfigs>[0];
      project: Parameters<typeof mergeConfigs>[1];
      expected: 'codex' | string[];
    }>)('$name', ({ user, project, expected }) => {
      expect(mergeConfigs(user, project).llm_provider).toEqual(expected);
    });

    it('preserves a user step provider while project model settings override independently', () => {
      const merged = mergeConfigs(
        {
          defaults: { model: 'sonnet', effort: 'low', max_retries: 2 },
          steps: { build_review: { llm_provider: 'codex', model: 'sonnet' } },
        },
        {
          defaults: { model: 'opus', effort: 'high' },
          steps: { build_review: { model: 'opus' } },
        },
      );

      expect({
        stepProvider: merged.steps?.build_review?.llm_provider,
        stepModel: merged.steps?.build_review?.model,
        defaultModel: merged.defaults?.model,
        defaultEffort: merged.defaults?.effort,
        defaultRetries: merged.defaults?.max_retries,
      }).toEqual({
        stepProvider: 'codex',
        stepModel: 'opus',
        defaultModel: 'opus',
        defaultEffort: 'high',
        defaultRetries: 2,
      });
    });

    it('project scalars replace user scalars', () => {
      const merged = mergeConfigs({ defaults: { model: 'sonnet' } }, { defaults: { model: 'opus' } });
      expect(merged.defaults?.model).toBe('opus');
    });

    it('project objects merge with user objects key-by-key', () => {
      const merged = mergeConfigs(
        { markdown_viewer: { command: 'glow', args: ['{file}'], mode: 'inline', preset: 'glow' } },
        { markdown_viewer: { mode: 'blocking' } as unknown as never },
      );
      expect(merged.markdown_viewer?.command).toBe('glow');
      expect(merged.markdown_viewer?.mode).toBe('blocking');
    });

    it('project arrays replace user arrays (no concat)', () => {
      const merged = mergeConfigs(
        { markdown_viewer: { command: 'glow', args: ['-p', '{file}'], mode: 'inline' } },
        {
          markdown_viewer: {
            command: 'code',
            args: ['--wait', '{file}'],
            mode: 'blocking',
          },
        },
      );
      expect(merged.markdown_viewer?.args).toEqual(['--wait', '{file}']);
    });

    it('user-only keys pass through untouched', () => {
      const merged = mergeConfigs({ conductor: { update_channel: 'main', current_version: '1.0.0' } }, {});
      expect(merged.conductor?.update_channel).toBe('main');
      expect(merged.conductor?.current_version).toBe('1.0.0');
    });
  });

  // Task A4 (adr-2026-06-29-per-project-memory-provider-selection): memory_provider config field
  describe('memory_provider config field', () => {
    it('accepts memory_provider: local and exposes it on the parsed config', () => {
      const result = validateConfig({ memory_provider: 'local' });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.memory_provider).toBe('local');
    });

    it('accepts memory_provider alongside other plugin selections', () => {
      const result = validateConfig({
        llm_provider: 'claude',
        ui_renderer: 'terminal',
        memory_provider: 'local',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.memory_provider).toBe('local');
      expect(result.config.llm_provider).toBe('claude');
    });

    it('memory_provider: absent is fine — field is optional', () => {
      const result = validateConfig({ harness_version: '>=1.0.0' });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.memory_provider).toBeUndefined();
    });
  });

  describe('visualizers config field', () => {
    it('loads configured visualizer names and leaves an absent key undefined', async () => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), 'visualizers:\n  - first\n  - second\n');

      const configured = await loadConfig(tmpDir);
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), '{}\n');
      const absent = await loadConfig(tmpDir);

      expect({
        configured: configured.ok ? configured.config.visualizers : configured.error.message,
        absent: absent.ok ? absent.config.visualizers : absent.error.message,
      }).toEqual({ configured: ['first', 'second'], absent: undefined });
    });

    it('rejects a non-array visualizers value like acceptance_spec_globs', () => {
      const result = validateConfig({ visualizers: 'first' });

      expect(result.ok ? '' : result.error.message).toMatch(/visualizers must be an array of strings/);
    });
  });

  // Task 17 (owner-gate, adr-2026-06-30-*): spec_owner + owner_gate_cutover.
  describe('owner-gate config fields (spec_owner + owner_gate_cutover)', () => {
    it('parses spec_owner and owner_gate_cutover and exposes them', () => {
      const result = validateConfig({
        spec_owner: 'alice',
        owner_gate_cutover: '2026-06-30T00:00:00Z',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.spec_owner).toBe('alice');
      expect(result.config.owner_gate_cutover).toBe('2026-06-30T00:00:00Z');
    });

    it('both fields are optional — absent is fine (documented default applied at wiring)', () => {
      const result = validateConfig({ harness_version: '>=1.0.0' });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.spec_owner).toBeUndefined();
      expect(result.config.owner_gate_cutover).toBeUndefined();
    });

    it('REJECTS a malformed (unparseable) owner_gate_cutover with a clear error', () => {
      const result = validateConfig({ owner_gate_cutover: 'not-a-date' });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.type).toBe('validation_error');
      expect(result.error.message).toMatch(/owner_gate_cutover.*not.*parseable/i);
      expect(result.error.message).toMatch(/not-a-date/);
    });

    it('rejects a non-string spec_owner', () => {
      const result = validateConfig({ spec_owner: 42 });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/spec_owner must be a string/);
    });

    it('rejects a non-string owner_gate_cutover', () => {
      const result = validateConfig({ owner_gate_cutover: 1234 });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/owner_gate_cutover must be an ISO-8601 date string/);
    });

    // Anti-leak guard (A4 / D2 / Story 2): a `spec_owner` committed into a
    // shared PROJECT config would leak one operator's identity to everyone who
    // pulls. Loading a project config that carries the key is a hard rejection
    // that names the file and the fix. Identity is user-config-only.
    describe('anti-leak guard: spec_owner in a project config (D2)', () => {
      it('REJECTS a project-source config that carries spec_owner, naming the file and the fix', () => {
        const result = validateConfig({ spec_owner: 'jstoup111' }, '/repo', {
          source: 'project',
        });
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.type).toBe('validation_error');
        // Names the committed file …
        expect(result.error.message).toMatch(/\.ai-conductor\/config\.yml/);
        // … and the fix: move it to the user config.
        expect(result.error.message).toMatch(/~\/\.ai-conductor\/config\.yml/);
        expect(result.error.message).toMatch(/spec_owner/);
      });

      it('REJECTS a blank/whitespace spec_owner in a project config (a present key is the leak)', () => {
        const blank = validateConfig({ spec_owner: '   ' }, '/repo', { source: 'project' });
        expect(blank.ok).toBe(false);
        const empty = validateConfig({ spec_owner: '' }, '/repo', { source: 'project' });
        expect(empty.ok).toBe(false);
      });

      it('ACCEPTS a project config with NO spec_owner (guard only triggers on the leak)', () => {
        const result = validateConfig({ defaults: { model: 'sonnet' } }, '/repo', {
          source: 'project',
        });
        expect(result.ok).toBe(true);
      });

      it('ACCEPTS spec_owner on the merged/user path (identity is legitimately user-config-sourced)', () => {
        const result = validateConfig({ spec_owner: 'jstoup111' }, '/repo', {
          source: 'merged',
        });
        expect(result.ok).toBe(true);
      });

      it('loadConfig REJECTS a committed project config that carries spec_owner', async () => {
        await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), 'spec_owner: jstoup111\n');
        const result = await loadConfig(tmpDir);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.message).toMatch(/spec_owner/);
        expect(result.error.message).toMatch(/~\/\.ai-conductor\/config\.yml/);
      });

      it('loadConfig still succeeds for a project config with no spec_owner (no regression)', async () => {
        await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), 'defaults:\n  model: sonnet\n');
        const result = await loadConfig(tmpDir);
        expect(result.ok).toBe(true);
      });
    });
  });

  describe('github_bot machine credential config', () => {
    it('accepts github_bot from user and merged sources but rejects it from a project config', () => {
      // The default validation path is the user-config path; `merged` is the
      // post-merge equivalent. There is no separate `user` source literal.
      for (const source of [undefined, 'merged'] as const) {
        expect(validateConfig({ github_bot: { token_file: '~/bot-token' } }, '/repo', { source }).ok).toBe(true);
      }
      const project = validateConfig({ github_bot: { token_file: '~/bot-token' } }, '/repo', { source: 'project' });
      expect(project.ok).toBe(false);
      if (!project.ok) {
        expect(project.error.message).toContain('.ai-conductor/config.yml');
        expect(project.error.message).toContain('~/.ai-conductor/config.yml');
      }
    });

    it('rejects missing or non-string github_bot.token_file', () => {
      for (const github_bot of [{}, { token_file: 42 }]) {
        const result = validateConfig({ github_bot });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.message).toContain('github_bot.token_file');
      }
    });

    it('rejects inline github_bot token keys without echoing their value', () => {
      const sentinel = 'inline-token-must-not-appear';
      const result = validateConfig({ github_bot: { token: sentinel } });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.message).toContain('token');
        expect(result.error.message).not.toContain(sentinel);
      }
    });
  });

  describe('retired attribution cutover config keys', () => {
    it('rejects retired cutovers as unknown while retaining audit sample resolution', () => {
      const retiredKeyOutcomes = Object.fromEntries(
        ['attribution_enforcement_cutover', 'attribution_judge_cutover'].map((key) => {
          const result = validateConfig({ [key]: '2026-01-01T00:00:00Z' });
          return [key, result.ok ? 'accepted' : result.error.message];
        }),
      );
      const auditSampleResult = validateConfig({ attribution_audit_sample_pct: 25 });

      expect({
        retiredKeyOutcomes,
        auditSamplePct: auditSampleResult.ok
          ? auditSampleResult.config.attribution_audit_sample_pct
          : auditSampleResult.error.message,
      }).toEqual({
        retiredKeyOutcomes: {
          attribution_enforcement_cutover: 'Unknown top-level key: "attribution_enforcement_cutover"',
          attribution_judge_cutover: 'Unknown top-level key: "attribution_judge_cutover"',
        },
        auditSamplePct: 25,
      });
    });
  });

  describe('conflict_check config block (retired)', () => {
    it('ignores conflict_check with a retirement warning so pre-retirement branches still validate', () => {
      const result = validateConfig({ conflict_check: { adr_corpus: 'repo_wide' } });

      expect(result).toMatchObject({
        ok: true,
        warnings: [
          'conflict_check is retired and ignored (adr-2026-08-09-repo-wide-adr-sweep-staged-behind-default-off-flag).',
        ],
        deprecatedKeys: [
          { key: 'conflict_check', adr: 'adr-2026-08-09-repo-wide-adr-sweep-staged-behind-default-off-flag' },
        ],
      });
      expect(result.ok && 'conflict_check' in result.config).toBe(false);
    });

    it('still rejects a genuinely unknown top-level key alongside the retired one', () => {
      expect(validateConfig({ conflict_check: { adr_corpus: 'repo_wide' }, conflict_chek: {} })).toEqual({
        ok: false,
        error: { type: 'validation_error', message: 'Unknown top-level key: "conflict_chek"' },
      });
    });
  });

  // Task 3 (negative paths: TR-1): build_auth.mode validation — fail-closed for unknown/empty/non-string modes
  describe('harness_self_host.build_auth.mode validation (Task 3: TR-1 negative paths)', () => {
    it('accepts valid mode: daemon-token', () => {
      const result = validateConfig({
        harness_self_host: {
          build_auth: {
            mode: 'daemon-token',
          },
        },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.harness_self_host?.build_auth?.mode).toBe('daemon-token');
    });

    it('accepts valid mode: api-key', () => {
      const result = validateConfig({
        harness_self_host: {
          build_auth: {
            mode: 'api-key',
          },
        },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.harness_self_host?.build_auth?.mode).toBe('api-key');
    });

    it('accepts undefined mode (optional field)', () => {
      const result = validateConfig({
        harness_self_host: {
          build_auth: {
            token_path: '/path/to/token',
          },
        },
      });
      expect(result.ok).toBe(true);
    });

    it('REJECTS unknown mode: operator-oauth', () => {
      const result = validateConfig({
        harness_self_host: {
          build_auth: {
            mode: 'operator-oauth',
          },
        },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.type).toBe('validation_error');
      // Message should name the invalid value
      expect(result.error.message).toContain('operator-oauth');
      // Message should list valid options
      expect(result.error.message).toMatch(/daemon-token.*api-key|api-key.*daemon-token/);
    });

    it('REJECTS empty string mode', () => {
      const result = validateConfig({
        harness_self_host: {
          build_auth: {
            mode: '',
          },
        },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.type).toBe('validation_error');
      // Message should list valid options
      expect(result.error.message).toMatch(/daemon-token.*api-key|api-key.*daemon-token/);
    });

    it('REJECTS non-string mode (number)', () => {
      const result = validateConfig({
        harness_self_host: {
          build_auth: {
            mode: 42,
          },
        },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.type).toBe('validation_error');
      // Message should list valid options
      expect(result.error.message).toMatch(/daemon-token.*api-key|api-key.*daemon-token/);
    });
  });

  // Task A10 (adr-2026-06-29-per-project-memory-provider-selection FR-1 negative): provider selection is per-project; no leakage.
  describe('A10: resolveMemoryProvider — per-project isolation, no leakage', () => {
    function registryWithLocal(provider: object): PluginRegistry {
      const reg = new PluginRegistry();
      reg.register('memory_provider' as any, 'local', provider);
      return reg;
    }

    it('two configs with different memory_provider values resolve independently', async () => {
      const LOCAL = { name: 'local', kind: 'memory_provider' };
      const registry = registryWithLocal(LOCAL);

      const ctxA = { warnings: [] as string[] };
      const ctxB = { warnings: [] as string[] };

      const a = await resolveMemoryProvider({ memory_provider: 'local' } as any, registry, ctxA);
      const b = await resolveMemoryProvider({ memory_provider: 'unknown-b' } as any, registry, ctxB);

      // A's valid resolution is correct.
      expect(a).toBe(LOCAL);
      expect(ctxA.warnings).toEqual([]);

      // B's bad resolution falls back to local with one warning — independently.
      expect(b).toBe(LOCAL);
      expect(ctxB.warnings.length).toBe(1);
    });

    it('resolving one config does NOT mutate the other config object', async () => {
      const LOCAL = { name: 'local', kind: 'memory_provider' };
      const registry = registryWithLocal(LOCAL);

      const configA = { memory_provider: 'local' };
      const configB = { memory_provider: 'nope' };

      await resolveMemoryProvider(configA as any, registry, { warnings: [] });
      await resolveMemoryProvider(configB as any, registry, { warnings: [] });

      // Neither config object was mutated.
      expect(configA.memory_provider).toBe('local');
      expect(configB.memory_provider).toBe('nope');
    });

    it('re-resolving config A after resolving config B still yields local (no shared state)', async () => {
      const LOCAL = { name: 'local', kind: 'memory_provider' };
      const registry = registryWithLocal(LOCAL);

      const ctxB = { warnings: [] as string[] };
      await resolveMemoryProvider({ memory_provider: 'unknown-b' } as any, registry, ctxB);

      // A fresh ctx for config A should see no contamination from config B.
      const ctxA = { warnings: [] as string[] };
      const aAgain = await resolveMemoryProvider({ memory_provider: 'local' } as any, registry, ctxA);
      expect(aAgain).toBe(LOCAL);
      expect(ctxA.warnings).toEqual([]);
    });

    it('purity: resolver has no module-level mutable state — repeated calls with fresh ctx are independent', async () => {
      const LOCAL = { name: 'local', kind: 'memory_provider' };
      const registry = registryWithLocal(LOCAL);

      // Three independent resolutions of the same bad name, each with a fresh ctx.
      const results = await Promise.all(
        [1, 2, 3].map(() =>
          resolveMemoryProvider({ memory_provider: 'bad-name' } as any, registry, { warnings: [] }).then((p) => p),
        ),
      );

      // All three degrade to local.
      for (const r of results) expect(r).toBe(LOCAL);
    });
  });

  describe('adapters', () => {
    it('disabledStepNames returns names whose block has disable=true', () => {
      expect(
        disabledStepNames({
          steps: {
            architecture_diagram: { disable: true },
            architecture_review: { disable: true },
            brainstorm: { model: 'opus' }, // not disabled
          },
        }),
      ).toEqual(expect.arrayContaining(['architecture_diagram', 'architecture_review']));
    });

    it('customStepEntries returns only non-built-in entries with after+skill', () => {
      const entries = customStepEntries({
        steps: {
          bootstrap: { model: 'haiku' }, // built-in — skip
          lint: { after: 'build', skill: 'custom-lint', enforcement: 'gating' },
          deploy: { after: 'build', skill: 'custom-deploy' }, // default enforcement=advisory
        },
      });
      expect(entries).toHaveLength(2);
      const byName = Object.fromEntries(entries.map((e) => [e.name, e]));
      expect(byName.lint.enforcement).toBe('gating');
      expect(byName.deploy.enforcement).toBe('advisory');
    });
  });

  describe('daemon_verbose config field', () => {
    it('accepts true', () => {
      const result = validateConfig({ daemon_verbose: true });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.daemon_verbose).toBe(true);
    });

    it('accepts false', () => {
      const result = validateConfig({ daemon_verbose: false });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.daemon_verbose).toBe(false);
    });

    it('accepts absent/undefined', () => {
      const result = validateConfig({});
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.daemon_verbose).toBeUndefined();
    });

    it('rejects a non-boolean value', () => {
      const result = validateConfig({ daemon_verbose: 'yes' });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toBe('daemon_verbose must be a boolean');
    });
  });

  describe('auto_restart_on_stale_engine config field', () => {
    it('resolves true to true without warning', () => {
      const result = validateConfig({ auto_restart_on_stale_engine: true });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.auto_restart_on_stale_engine).toBe(true);
      expect(result.warnings).toHaveLength(0);
    });

    it('resolves false to false without warning', () => {
      const result = validateConfig({ auto_restart_on_stale_engine: false });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.auto_restart_on_stale_engine).toBe(false);
      expect(result.warnings).toHaveLength(0);
    });

    it('resolves absent (missing key) to false silently', () => {
      const result = validateConfig({ harness_version: '>=1.0.0' });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.auto_restart_on_stale_engine).toBe(false);
      expect(result.warnings).toHaveLength(0);
    });

    it('resolves null to false silently', () => {
      const result = validateConfig({ auto_restart_on_stale_engine: null });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.auto_restart_on_stale_engine).toBe(false);
      expect(result.warnings).toHaveLength(0);
    });

    it('resolves invalid string value to false with one warning', () => {
      const result = validateConfig({ auto_restart_on_stale_engine: 'banana' });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.auto_restart_on_stale_engine).toBe(false);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/auto_restart_on_stale_engine.*invalid/i);
      expect(result.warnings[0]).toMatch(/banana/);
    });

    it('resolves invalid number value to false with one warning', () => {
      const result = validateConfig({ auto_restart_on_stale_engine: 1 });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.auto_restart_on_stale_engine).toBe(false);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/auto_restart_on_stale_engine.*invalid/i);
    });

    it('resolves invalid object value to false with one warning', () => {
      const result = validateConfig({ auto_restart_on_stale_engine: {} });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.auto_restart_on_stale_engine).toBe(false);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/auto_restart_on_stale_engine.*invalid/i);
    });

    it('never throws — always returns ok: true', () => {
      const testCases = [
        { auto_restart_on_stale_engine: true },
        { auto_restart_on_stale_engine: false },
        { auto_restart_on_stale_engine: 'yes' },
        { auto_restart_on_stale_engine: 'no' },
        { auto_restart_on_stale_engine: 1 },
        { auto_restart_on_stale_engine: 0 },
        { auto_restart_on_stale_engine: [] },
        { auto_restart_on_stale_engine: {} },
        { auto_restart_on_stale_engine: null },
        {},
      ];
      for (const testCase of testCases) {
        const result = validateConfig(testCase);
        expect(result.ok).toBe(true);
      }
    });

    it('emits only one warning per invalid value', () => {
      const result1 = validateConfig({ auto_restart_on_stale_engine: 'invalid' });
      expect(result1.ok).toBe(true);
      if (!result1.ok) return;
      expect(result1.warnings).toHaveLength(1);

      const result2 = validateConfig({ auto_restart_on_stale_engine: 'invalid' });
      expect(result2.ok).toBe(true);
      if (!result2.ok) return;
      expect(result2.warnings).toHaveLength(1);
    });

    it('default is false when config is empty', () => {
      const result = validateConfig({});
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.auto_restart_on_stale_engine).toBe(false);
    });

    it('works with other config fields present', () => {
      const result = validateConfig({
        harness_version: '>=1.0.0',
        auto_restart_on_stale_engine: true,
        defaults: { model: 'sonnet' },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.auto_restart_on_stale_engine).toBe(true);
      expect(result.config.harness_version).toBe('>=1.0.0');
      expect(result.config.defaults?.model).toBe('sonnet');
    });
  });

  describe('executor_isolation removal and supervisor_max_stale_hours config fields', () => {
    it('omits the retired key without a warning or deprecated-key event', async () => {
      const result = validateConfig({});
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config).not.toHaveProperty('executor_isolation');
      expect(result.warnings).toHaveLength(0);
      const events = new ConductorEventEmitter();
      const emitted: unknown[] = [];
      events.on('config_deprecated_key', (event) => {
        emitted.push(event);
      });
      await emitDeprecatedConfigKeyEvents(result, events);
      expect(emitted).toEqual([]);
    });

    it.each(['in-process', 'child', 'thread', '', true, 1, null, {}])(
      'rejects executor_isolation %# as an unknown top-level key',
      async (executor_isolation) => {
        const result = validateConfig({ executor_isolation });
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.message).toBe('Unknown top-level key: "executor_isolation"');
        const events = new ConductorEventEmitter();
        const emitted: unknown[] = [];
        events.on('config_deprecated_key', (event) => {
          emitted.push(event);
        });
        await emitDeprecatedConfigKeyEvents(result, events);
        expect(emitted).toEqual([]);
      },
    );

    it('defaults supervisor_max_stale_hours to 24 without a warning', () => {
      const result = validateConfig({});
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.supervisor_max_stale_hours).toBe(24);
      expect(result.warnings).toHaveLength(0);
    });

    it.each([0, -1, 'twenty-four'])(
      'warns and defaults invalid supervisor_max_stale_hours %#',
      (supervisor_max_stale_hours) => {
        const result = validateConfig({ supervisor_max_stale_hours });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.config.supervisor_max_stale_hours).toBe(24);
        expect(result.warnings).toHaveLength(1);
        expect(result.warnings[0]).toMatch(/supervisor_max_stale_hours/);
        expect(result.warnings[0]).toMatch(/24/);
      },
    );
  });

  describe('plan_review config field', () => {
    it('accepts and preserves max_prompt_chars', () => {
      expect(validateConfig({ plan_review: { max_prompt_chars: 600000 } })).toMatchObject({
        ok: true,
        config: { plan_review: { max_prompt_chars: 600000 } },
      });
    });

    it.each([0, -1, 1.5, 'large'])('rejects non-positive-integer max_prompt_chars %#', (max_prompt_chars) => {
      expect(validateConfig({ plan_review: { max_prompt_chars } })).toEqual({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'plan_review.max_prompt_chars must be a positive integer',
        },
      });
    });

    it('rejects unknown plan_review keys', () => {
      expect(validateConfig({ plan_review: { max_chars: 1 } })).toEqual({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'Unknown key in plan_review: "max_chars"',
        },
      });
    });

    it('rejects max_prompt_chars as a per-step setting', () => {
      expect(validateConfig({ steps: { plan_review: { max_prompt_chars: 600000 } } })).toEqual({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'Unknown key in steps.plan_review: "max_prompt_chars"',
        },
      });
    });
  });

  describe('prd_audit and architecture_review_as_built config fields', () => {
    it('materializes the other prd-audit defaults without a remediation lap default', () => {
      expect(validateConfig({})).toMatchObject({
        ok: true,
        config: {
          prd_audit: {
            max_appended_tasks: 5,
            max_appended_ratio: 0.25,
            halt_on_any_plan_gap: false,
          },
        },
      });
    });

    it.each([
      ['prd_audit', 0],
      ['prd_audit', '3'],
      ['architecture_review_as_built', 0],
      ['architecture_review_as_built', '3'],
    ] as const)('rejects an invalid %s remediation lap integer without coercion', (gate, value) => {
      const result = validateConfig({ [gate]: { max_remediation_laps: value } });

      expect(result).toEqual({
        ok: false,
        error: {
          type: 'validation_error',
          message: `${gate}.max_remediation_laps must be a positive integer or a map of S, M, L to positive integers`,
        },
      });
    });

    it('keeps max_appended_tasks positive-integer validation', () => {
      expect(validateConfig({ prd_audit: { max_appended_tasks: 0 } })).toEqual({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'prd_audit.max_appended_tasks must be a positive integer',
        },
      });
    });

    it.each(['prd_audit', 'architecture_review_as_built'] as const)(
      'accepts a remediation lap integer or S/M/L map for %s',
      (gate) => {
        for (const max_remediation_laps of [5, {}, { L: 6 }]) {
          expect(validateConfig({ [gate]: { max_remediation_laps } })).toMatchObject({
            ok: true,
            config: { [gate]: { max_remediation_laps } },
          });
        }
      },
    );

    it.each([0, -0.1, 1.1])('rejects an out-of-range remediation ratio', (value) => {
      expect(validateConfig({ prd_audit: { max_appended_ratio: value } })).toEqual({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'prd_audit.max_appended_ratio must be a finite number in (0, 1]',
        },
      });
    });

    it('resolves a per-check as-built tier override', () => {
      expect(
        validateConfig({
          architecture_review_as_built: {
            checks: { reachability: { tiers: ['M', 'L'] } },
          },
        }),
      ).toMatchObject({
        ok: true,
        config: {
          architecture_review_as_built: {
            checks: { reachability: { tiers: ['M', 'L'] } },
          },
        },
      });
    });

    it('materializes as-built remediation defaults without a remediation lap default and preserves configured overrides', () => {
      expect(validateConfig({})).toMatchObject({
        ok: true,
        config: {
          architecture_review_as_built: {
            remediation: { enabled: true },
          },
        },
      });

      expect(
        validateConfig({
          architecture_review_as_built: {
            remediation: { enabled: false },
            max_remediation_laps: 2,
          },
        }),
      ).toMatchObject({
        ok: true,
        config: {
          architecture_review_as_built: {
            remediation: { enabled: false },
            max_remediation_laps: 2,
          },
        },
      });
    });

    it.each([
      ['prd_audit', { XL: 3 }, 'prd_audit.max_remediation_laps.XL is an unknown tier'],
      ['prd_audit', { M: 2.5 }, 'prd_audit.max_remediation_laps.M must be a positive integer'],
      [
        'architecture_review_as_built',
        { XL: 3 },
        'architecture_review_as_built.max_remediation_laps.XL is an unknown tier',
      ],
      [
        'architecture_review_as_built',
        { M: 2.5 },
        'architecture_review_as_built.max_remediation_laps.M must be a positive integer',
      ],
    ] as const)('rejects an invalid remediation lap map for %s', (gate, max_remediation_laps, message) => {
      expect(validateConfig({ [gate]: { max_remediation_laps } })).toEqual({
        ok: false,
        error: { type: 'validation_error', message },
      });
    });

    it('rejects an invalid as-built remediation switch', () => {
      expect(validateConfig({ architecture_review_as_built: { remediation: { enabled: 'yes' } } })).toEqual({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'architecture_review_as_built.remediation.enabled must be a boolean',
        },
      });
    });

    it('leaves remediation lap caps absent while materializing sibling defaults', () => {
      const result = validateConfig({
        prd_audit: { max_appended_tasks: 5 },
        architecture_review_as_built: { remediation: { enabled: true } },
      });

      expect(result).toMatchObject({
        ok: true,
        config: {
          prd_audit: { max_appended_tasks: 5, max_appended_ratio: 0.25 },
          architecture_review_as_built: { remediation: { enabled: true } },
        },
      });
      if (!result.ok) return;
      expect(result.config.prd_audit).not.toHaveProperty('max_remediation_laps');
      expect(result.config.architecture_review_as_built).not.toHaveProperty('max_remediation_laps');
    });

    it('rejects an unknown as-built check name', () => {
      expect(
        validateConfig({
          architecture_review_as_built: { checks: { unknown: { tiers: ['S'] } } },
        }),
      ).toEqual({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'Unknown check in architecture_review_as_built.checks: "unknown"',
        },
      });
    });
  });

  describe('stacked_prs.max_restack_cascades', () => {
    it.each([5, {}, { L: 10 }])('accepts an integer or S/M/L map %#', (max_restack_cascades) => {
      expect(validateConfig({ stacked_prs: { max_restack_cascades } })).toMatchObject({
        ok: true,
        config: { stacked_prs: { max_restack_cascades } },
      });
    });

    it.each([
      [
        'zero',
        'stacked_prs:\n  max_restack_cascades: 0\n',
        'stacked_prs.max_restack_cascades must be a positive integer or a map of S, M, L to positive integers',
      ],
      [
        'a numeric string without coercion',
        'stacked_prs:\n  max_restack_cascades: "8"\n',
        'stacked_prs.max_restack_cascades must be a positive integer or a map of S, M, L to positive integers',
      ],
      [
        'an unknown tier',
        'stacked_prs:\n  max_restack_cascades:\n    XL: 9\n',
        'stacked_prs.max_restack_cascades.XL is an unknown tier',
      ],
      [
        'a fractional tier allowance',
        'stacked_prs:\n  max_restack_cascades:\n    L: 7.5\n',
        'stacked_prs.max_restack_cascades.L must be a positive integer',
      ],
    ])('rejects %s through config loading', async (_name, yaml, message) => {
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), yaml);

      const result = await loadConfig(tmpDir);

      expect(result).toEqual({
        ok: false,
        error: { type: 'validation_error', message },
      });
    });

    it('does not materialize a cascade cap with the other stacked PR defaults', () => {
      const result = validateConfig({ stacked_prs: { enabled: true, max_slices: 5 } });

      expect(result).toMatchObject({
        ok: true,
        config: {
          stacked_prs: {
            enabled: true,
            max_slices: 5,
            route_whole_feature_fixes: true,
          },
        },
      });
      if (!result.ok) return;
      expect(result.config.stacked_prs).not.toHaveProperty('max_restack_cascades');
    });
  });

  // Covers: task:1
  describe('verified_repair_extension', () => {
    it('accepts explicit permission with an optional finite nonnegative threshold', () => {
      expect(validateConfig({ verified_repair_extension: { enabled: true } })).toMatchObject({
        ok: true,
        config: { verified_repair_extension: { enabled: true } },
      });
      expect(validateConfig({ verified_repair_extension: { enabled: true, threshold_usd: 0 } })).toMatchObject({
        ok: true,
        config: { verified_repair_extension: { enabled: true, threshold_usd: 0 } },
      });
    });

    it.each([
      [{ enabled: 'yes' }, 'verified_repair_extension.enabled must be a boolean'],
      [{ enabled: true, unexpected: true }, 'Unknown key in verified_repair_extension: "unexpected"'],
      [
        { enabled: true, threshold_usd: -1 },
        'verified_repair_extension.threshold_usd must be a finite nonnegative number',
      ],
      [
        { enabled: true, threshold_usd: '10' },
        'verified_repair_extension.threshold_usd must be a finite nonnegative number',
      ],
      [
        { enabled: true, threshold_usd: Number.NaN },
        'verified_repair_extension.threshold_usd must be a finite nonnegative number',
      ],
    ])('rejects invalid configuration %#', (verified_repair_extension, message) => {
      expect(validateConfig({ verified_repair_extension })).toEqual({
        ok: false,
        error: { type: 'validation_error', message },
      });
    });

    it('reads verified repair permission only from the resolved main checkout', async () => {
      const userDir = join(tmpDir, 'user');
      await mkdir(userDir, { recursive: true });
      await writeFile(join(userDir, 'config.yml'), 'verified_repair_extension:\n  enabled: true\n  threshold_usd: 3\n');
      process.env.AI_CONDUCTOR_USER_CONFIG_DIR = userDir;
      await writeFile(join(tmpDir, '.ai-conductor', 'config.yml'), '{}\n');

      await expect(
        resolveVerifiedRepairPolicyForWorktree(join(tmpDir, 'linked-worktree'), {
          resolveMainRepoRootStrict: async () => tmpDir,
        }),
      ).resolves.toEqual({ enabled: false });

      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'verified_repair_extension:\n  enabled: false\n  threshold_usd: 2\n',
      );
      await expect(
        resolveVerifiedRepairPolicyForWorktree(join(tmpDir, 'linked-worktree'), {
          resolveMainRepoRootStrict: async () => tmpDir,
        }),
      ).resolves.toEqual({ enabled: false });

      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        'verified_repair_extension:\n  enabled: true\n  threshold_usd: 0\n',
      );
      await expect(
        resolveVerifiedRepairPolicyForWorktree(join(tmpDir, 'linked-worktree'), {
          resolveMainRepoRootStrict: async () => tmpDir,
        }),
      ).resolves.toEqual({ enabled: true, thresholdUsd: 0 });

      await expect(
        resolveVerifiedRepairPolicyForWorktree(join(tmpDir, 'not-a-repository'), {
          resolveMainRepoRootStrict: async () => null,
        }),
      ).resolves.toEqual({ enabled: false });
    });
  });

  describe('build_review config field', () => {
    it('resolves per-rubric min_severity for built-in and custom rubrics without defaulting it', () => {
      const resolved = resolveBuildReviewConfig({
        build_review: {
          rubrics: {
            implementationQuality: { min_severity: 'major' },
          },
          custom_rubrics: {
            eventSpine: {
              skill: 'event-spine',
              question: 'Does this preserve the event spine?',
              enabled: true,
              min_severity: 'minor',
            },
          },
        },
      });

      expect(resolved.rubrics.implementationQuality.min_severity).toBe('major');
      expect(resolved.rubrics.security).not.toHaveProperty('min_severity');
      expect(resolved.catalog.find((entry) => entry.id === 'eventSpine')?.policy.min_severity).toBe('minor');
    });

    it.each([
      [
        { build_review: { rubrics: { implementationQuality: { min_severity: 'blocker' } } } },
        'build_review.rubrics.implementationQuality.min_severity must be critical|major|minor|nit',
      ],
      [
        {
          build_review: {
            custom_rubrics: { eventSpine: { skill: 'event-spine', question: 'Check event spine.', min_severity: 2 } },
          },
        },
        'build_review.custom_rubrics.eventSpine.min_severity must be critical|major|minor|nit',
      ],
      [
        { build_review: { rubrics: { security: { min_severity: 'Major' } } } },
        'build_review.rubrics.security.min_severity must be critical|major|minor|nit',
      ],
    ])('rejects invalid per-rubric min_severity %#', (config, message) => {
      expect(validateConfig(config)).toEqual({
        ok: false,
        error: { type: 'validation_error', message },
      });
    });

    it('accepts retired rubric keys as no-ops and warns once per configured key', () => {
      const retiredScope = validateConfig({
        build_review: {
          rubrics: {
            scope: { enabled: true, max_retries: 'ignored-with-the-retired-rubric' },
          },
        },
      });
      const emptyContainer = validateConfig({
        build_review: {
          enabled: true,
          rubrics: {
            tautology: { enabled: false },
            scope: { enabled: false },
            rootCause: { enabled: false },
            completeness: { enabled: false },
          },
        },
      });
      const oldAliases = validateConfig({
        build_review: {
          rubrics: {
            rootCause: { enabled: true },
            causalIntegrity: { enabled: true },
          },
        },
      });
      const neverShipped = validateConfig({
        build_review: { rubrics: { inventedRubric: { enabled: true } } },
      });

      expect(DEPRECATED_BUILD_REVIEW_RUBRIC_IDS).toEqual([
        'scope',
        'completeness',
        'rootCause',
        'causalIntegrity',
        'tautology',
        'wiring',
      ]);
      expect(retiredScope.ok && retiredScope.warnings).toEqual([
        'build_review.rubrics.scope is retired and ignored (adr-2026-08-22-build-review-opt-in-rubric-container).',
      ]);
      expect(retiredScope.ok && retiredScope.deprecatedKeys).toEqual([
        {
          key: 'build_review.rubrics.scope',
          adr: 'adr-2026-08-22-build-review-opt-in-rubric-container',
        },
      ]);
      expect(emptyContainer.ok).toBe(true);
      expect(oldAliases.ok && oldAliases.warnings).toEqual([
        'build_review.rubrics.rootCause is retired and ignored (adr-2026-08-22-build-review-opt-in-rubric-container).',
        'build_review.rubrics.causalIntegrity is retired and ignored (adr-2026-08-22-build-review-opt-in-rubric-container).',
      ]);
      expect(neverShipped).toEqual({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'Unknown rubric ID: build_review.rubrics.inventedRubric',
        },
      });
    });

    it('materializes every registered rubric policy and preserves its configured policy', () => {
      const defaults = validateConfig({ build_review: {} });
      const configured = validateConfig({
        build_review: {
          maxParallel: 4,
          rubrics: {
            testQuality: {
              enabled: true,
              llm_provider: ['codex', 'claude'],
              model: 'gpt-5.6-sol',
              effort: 'high',
              model_fallback_ladder: ['gpt-5.6-terra'],
              max_retries: 2,
              escalate: true,
            },
          },
        },
      });

      expect({
        defaults: defaults.ok ? defaults.config.build_review : defaults,
        configured: configured.ok ? configured.config.build_review : configured,
      }).toEqual({
        defaults: {
          enabled: true,
          maxParallel: 4,
          adjudication: { enabled: true },
          rubrics: {
            testQuality: { enabled: false },
            security: { enabled: true },
            implementationQuality: { enabled: true },
          },
        },
        configured: {
          enabled: true,
          maxParallel: 4,
          adjudication: { enabled: true },
          rubrics: {
            testQuality: {
              enabled: true,
              llm_provider: ['codex', 'claude'],
              model: 'gpt-5.6-sol',
              effort: 'high',
              model_fallback_ladder: ['gpt-5.6-terra'],
              max_retries: 2,
              escalate: true,
            },
            security: { enabled: true },
            implementationQuality: { enabled: true },
          },
        },
      });
    });

    it.each([
      [{ enabled: 'no' }, 'build_review.rubrics.security.enabled must be a boolean'],
      [{ effort: 'extreme' }, 'build_review.rubrics.security.effort must be low|medium|high|xhigh|max'],
    ])(
      'rejects invalid security rubric policy %# before any build-review lap can be configured',
      (security, message) => {
        expect(validateConfig({ build_review: { rubrics: { security } } })).toEqual({
          ok: false,
          error: { type: 'validation_error', message },
        });
      },
    );

    it.each([
      [{ enabled: 'yes' }, 'build_review.rubrics.implementationQuality.enabled must be a boolean'],
      [{ effort: 'extreme' }, 'build_review.rubrics.implementationQuality.effort must be low|medium|high|xhigh|max'],
    ])('rejects invalid implementation-quality rubric policy %#', (implementationQuality, message) => {
      expect(validateConfig({ build_review: { rubrics: { implementationQuality } } })).toEqual({
        ok: false,
        error: { type: 'validation_error', message },
      });
    });

    it('resolves the shipped projection byte bound when test-quality leaves it unset', () => {
      expect(
        resolveBuildReviewConfig({
          build_review: { rubrics: { testQuality: { enabled: true } } },
        }).rubrics.testQuality.max_projection_bytes,
      ).toBe(DEFAULT_TEST_QUALITY_MAX_PROJECTION_BYTES);
    });

    it.each([0, -1, 1.5, '1MB'] as const)(
      'rejects invalid test-quality max_projection_bytes %j',
      (max_projection_bytes) => {
        const result = validateConfig({
          build_review: { rubrics: { testQuality: { max_projection_bytes } } },
        });

        expect(result).toEqual({
          ok: false,
          error: {
            type: 'validation_error',
            message: 'build_review.rubrics.testQuality.max_projection_bytes must be a positive integer byte count',
          },
        });
      },
    );

    it.each(['rubrics', 'custom_rubrics'] as const)('resolves an independent review deadline from %s', (key) => {
      const id = key === 'rubrics' ? 'testQuality' : 'moneySafety';
      const policy = {
        enabled: true,
        timeout_seconds: 3600,
        ...(key === 'custom_rubrics' ? { skill: 'money-safety', question: 'Check money.' } : {}),
      };
      const result = validateConfig({
        test_suite: { command: 'make test', timeout_seconds: 120 },
        build_review: { [key]: { [id]: policy } },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const resolved = resolveBuildReviewConfig(result.config);
      expect(resolved.catalog.find((entry) => entry.id === id)?.policy.timeout_seconds).toBe(3600);
    });

    it.each([0, -1, Infinity, NaN, '120', 3_000_000])('rejects invalid rubric timeout %j', (timeout_seconds) => {
      for (const key of ['rubrics', 'custom_rubrics']) {
        const id = key === 'rubrics' ? 'testQuality' : 'moneySafety';
        expect(
          validateConfig({
            build_review: {
              [key]: {
                [id]: {
                  timeout_seconds,
                  ...(key === 'custom_rubrics' ? { skill: 'money-safety', question: 'Check money.' } : {}),
                },
              },
            },
          }).ok,
        ).toBe(false);
      }
    });

    it('loads an explicit test-quality max_projection_bytes as a number', () => {
      const result = validateConfig({
        build_review: { rubrics: { testQuality: { max_projection_bytes: 1_048_576 } } },
      });

      expect(result.ok && result.config.build_review?.rubrics?.testQuality?.max_projection_bytes).toBe(1_048_576);
    });

    it('keeps retired keys tolerant and treats retired policy as a no-op', () => {
      const legacy = validateConfig({
        build_review: { enabled: 'not-a-boolean', perTaskFloor: false },
      });
      const rubricPolicy = validateConfig({
        build_review: { rubrics: { completeness: { max_retries: 'many' } } },
      });

      expect({
        legacy: legacy.ok
          ? {
              buildReview: legacy.config.build_review,
              warnings: legacy.warnings,
            }
          : legacy,
        rubricPolicy: rubricPolicy.ok ? rubricPolicy.warnings : rubricPolicy.error.message,
      }).toEqual({
        legacy: {
          buildReview: expect.objectContaining({ enabled: true }),
          warnings: [
            expect.stringMatching(/build_review\.enabled/),
            'build_review.perTaskFloor is retired and ignored (adr-2026-08-22-build-review-opt-in-rubric-container).',
          ],
        },
        rubricPolicy: [
          'build_review.rubrics.completeness is retired and ignored (adr-2026-08-22-build-review-opt-in-rubric-container).',
        ],
      });
    });

    it('resolves absent key to enabled (default-on, #773 Task 4), no warning', () => {
      const result = validateConfig({ harness_version: '>=1.0.0' });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.build_review?.enabled).toBe(true);
      expect(result.warnings).toHaveLength(0);
    });

    it('resolves enabled:false to an explicit opt-out (still honored)', () => {
      const result = validateConfig({ build_review: { enabled: false } });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.build_review?.enabled).toBe(false);
      expect(result.warnings).toHaveLength(0);
    });

    it('accepts perTaskFloor as a deprecated no-op without retaining it in the resolved config', () => {
      const result = validateConfig({
        build_review: { enabled: false, perTaskFloor: false },
      });
      expect(
        result.ok && {
          build_review: result.config.build_review,
          warnings: result.warnings,
          deprecatedKeys: result.deprecatedKeys,
        },
      ).toEqual({
        build_review: {
          enabled: false,
          maxParallel: 4,
          adjudication: { enabled: true },
          rubrics: {
            testQuality: { enabled: false },
            security: { enabled: true },
            implementationQuality: { enabled: true },
          },
        },
        warnings: [
          'build_review.perTaskFloor is retired and ignored (adr-2026-08-22-build-review-opt-in-rubric-container).',
        ],
        deprecatedKeys: [
          {
            key: 'build_review.perTaskFloor',
            adr: 'adr-2026-08-22-build-review-opt-in-rubric-container',
          },
        ],
      });
    });

    it('preserves an explicit boolean scope-containment enforcement mode', () => {
      const result = validateConfig({
        build_review: { scopeContainmentEnforced: true },
      });

      expect(
        result.ok && {
          build_review: result.config.build_review,
          warnings: result.warnings,
        },
      ).toEqual({
        build_review: expect.objectContaining({ enabled: true, scopeContainmentEnforced: true }),
        warnings: [],
      });
    });

    it.each([
      ['absent', {}, true],
      ['explicit false', { adjudication: { enabled: false } }, false],
      ['explicit true', { adjudication: { enabled: true } }, true],
    ])('resolves build_review.adjudication.enabled for %s', (_label, buildReview, enabled) => {
      const result = validateConfig({ build_review: buildReview });

      expect(result.ok && result.config.build_review?.adjudication).toEqual({ enabled });
      expect(result.ok && result.warnings).toEqual([]);
    });

    it.each([
      ['absent', {}, undefined],
      ['explicit false', { fileDeferredFindingIssues: false }, false],
      ['explicit true', { fileDeferredFindingIssues: true }, true],
    ])('preserves build_review.fileDeferredFindingIssues for %s', (_label, buildReview, value) => {
      const result = validateConfig({ build_review: buildReview });

      expect(result.ok && result.config.build_review?.fileDeferredFindingIssues).toBe(value);
      expect(result.ok && result.warnings).toEqual([]);
    });

    it('warns and omits a non-boolean build_review.fileDeferredFindingIssues', () => {
      const result = validateConfig({ build_review: { fileDeferredFindingIssues: 'yes' } });

      expect(result.ok && result.config.build_review).not.toHaveProperty('fileDeferredFindingIssues');
      expect(result.ok && result.warnings.join('\n')).toContain('fileDeferredFindingIssues');
    });

    it.each([
      [{ adjudication: false }, 'build_review.adjudication must be an object'],
      [{ adjudication: { enabled: 'yes' } }, 'build_review.adjudication.enabled must be a boolean'],
      [{ adjudication: { unknown: true } }, 'Unknown key in build_review.adjudication: "unknown"'],
    ])('rejects invalid build_review adjudication config %#', (buildReview, message) => {
      const result = validateConfig({ build_review: buildReview });

      expect(result).toEqual({
        ok: false,
        error: { type: 'validation_error', message },
      });
    });

    it('rejects a non-boolean scope-containment enforcement mode', () => {
      const result = validateConfig({
        build_review: { enabled: false, scopeContainmentEnforced: 'yes' },
      });

      expect(
        result.ok && {
          build_review: result.config.build_review,
          warnings: result.warnings,
        },
      ).toEqual({
        build_review: expect.objectContaining({ enabled: false }),
        warnings: [expect.stringMatching(/build_review\.scopeContainmentEnforced/)],
      });
    });

    it('drops unknown build_review keys while preserving an explicit opt-out', () => {
      const result = validateConfig({
        build_review: { enabled: false, perTaskFlooor: true },
      });
      expect(
        result.ok && {
          build_review: result.config.build_review,
          warnings: result.warnings,
        },
      ).toEqual({
        build_review: expect.objectContaining({ enabled: false }),
        warnings: [expect.stringMatching(/perTaskFlooor/)],
      });
    });

    it('names every unknown key while preserving an explicit build_review opt-out', () => {
      const result = validateConfig({
        build_review: { enabled: false, a: 1, b: 2 },
      });
      expect(
        result.ok && {
          build_review: result.config.build_review,
          warnings: result.warnings,
        },
      ).toEqual({
        build_review: expect.objectContaining({ enabled: false }),
        warnings: [expect.stringMatching(/"a"/), expect.stringMatching(/"b"/)],
      });
    });

    it('resolves enabled:true to enabled, identical to the default', () => {
      const result = validateConfig({ build_review: { enabled: true } });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.build_review?.enabled).toBe(true);
      expect(result.warnings).toHaveLength(0);
    });

    it('resolves null to enabled silently', () => {
      const result = validateConfig({ build_review: null });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.build_review?.enabled).toBe(true);
      expect(result.warnings).toHaveLength(0);
    });

    it('resolves a non-object build_review value to enabled + one warning', () => {
      const result = validateConfig({ build_review: 'yes' });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.build_review?.enabled).toBe(true);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/build_review.*invalid/i);
    });

    it('resolves a non-boolean enabled value to enabled + one warning', () => {
      const result = validateConfig({ build_review: { enabled: 'banana' } });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.build_review?.enabled).toBe(true);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/build_review.*invalid/i);
    });

    it('is total across build_review shapes', () => {
      const testCases: Array<[string, Record<string, unknown>]> = [
        ['absent', {}],
        ['null', { build_review: null }],
        ['empty object', { build_review: {} }],
        ['string', { build_review: 'yes' }],
        ['number', { build_review: 1 }],
        ['array', { build_review: [] }],
        ['retired key', { build_review: { enabled: false, perTaskFloor: false } }],
        ['retired key with an invalid value', { build_review: { perTaskFloor: 'no' } }],
      ];
      for (const [, testCase] of testCases) {
        expect(() => validateConfig(testCase)).not.toThrow();
        const result = validateConfig(testCase);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.config.build_review).toBeDefined();
      }
    });

    it('rejects steps.build_review.disable: true — gating steps cannot be disabled', () => {
      const result = validateConfig({ steps: { build_review: { disable: true } } });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toBe(
        'Cannot disable gating step: "build_review". Only advisory steps and gating steps that allow config disabling may be disabled.',
      );
    });

    it.each([
      [
        'finish',
        "tier == 'L'",
        'Cannot condition gating step: "finish" with when:. Only advisory steps and gating steps that allow config disabling may be conditional.',
      ],
      [
        'rebase',
        "tier == 'L'",
        'Cannot condition structural step: "rebase" with when:. Structural steps can never be conditional.',
      ],
    ])('rejects when: on non-disableable %s steps without evaluating the expression', (name, when, message) => {
      const result = validateConfig({ steps: { [name]: { when } } });

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message,
        },
      });
    });

    it.each(['manual_test', 'prd_audit', 'explore'])('accepts when: on disableable built-in step %s', (name) => {
      const result = validateConfig({ steps: { [name]: { when: "tier == 'S'" } } });

      expect(result.ok).toBe(true);
    });
  });

  describe('mergeable_autoresolve config block (Task 2)', () => {
    it('absent block → {enabled:false, cooldownMinutes:60, suiteCommand:undefined}', () => {
      const result = validateConfig({});
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.mergeable_autoresolve).toBeUndefined();
    });

    it('full block parses correctly with all fields', () => {
      const result = validateConfig({
        mergeable_autoresolve: {
          enabled: true,
          cooldownMinutes: 30,
          suiteCommand: 'npm run test',
        },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.mergeable_autoresolve).toEqual({
        enabled: true,
        cooldownMinutes: 30,
        suiteCommand: 'npm run test',
      });
    });

    it('partial block with only enabled gets appropriate defaults', () => {
      const result = validateConfig({
        mergeable_autoresolve: {
          enabled: true,
        },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.mergeable_autoresolve).toEqual({
        enabled: true,
        cooldownMinutes: 60,
        suiteCommand: undefined,
      });
    });

    it('partial block with enabled and cooldownMinutes gets appropriate defaults', () => {
      const result = validateConfig({
        mergeable_autoresolve: {
          enabled: false,
          cooldownMinutes: 120,
        },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.mergeable_autoresolve).toEqual({
        enabled: false,
        cooldownMinutes: 120,
        suiteCommand: undefined,
      });
    });

    it('rejects non-boolean enabled value', () => {
      const result = validateConfig({
        mergeable_autoresolve: {
          enabled: 'yes',
        },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/mergeable_autoresolve.*enabled.*boolean/i);
    });

    it('rejects non-number cooldownMinutes value', () => {
      const result = validateConfig({
        mergeable_autoresolve: {
          enabled: true,
          cooldownMinutes: 'thirty',
        },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/mergeable_autoresolve.*cooldownMinutes.*number/i);
    });

    it('rejects negative cooldownMinutes value', () => {
      const result = validateConfig({
        mergeable_autoresolve: {
          enabled: true,
          cooldownMinutes: -5,
        },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/mergeable_autoresolve.*cooldownMinutes/i);
    });

    it('rejects non-string suiteCommand value', () => {
      const result = validateConfig({
        mergeable_autoresolve: {
          enabled: true,
          suiteCommand: 123,
        },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/mergeable_autoresolve.*suiteCommand.*string/i);
    });

    it('rejects unknown keys under mergeable_autoresolve', () => {
      const result = validateConfig({
        mergeable_autoresolve: {
          enabled: true,
          unknownKey: 'value',
        },
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/unknownKey/);
    });

    it('accepts mergeable_autoresolve alongside other config fields', () => {
      const result = validateConfig({
        harness_version: '>=1.0.0',
        defaults: { model: 'sonnet' },
        mergeable_autoresolve: {
          enabled: true,
          cooldownMinutes: 45,
          suiteCommand: 'npm test',
        },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.mergeable_autoresolve?.enabled).toBe(true);
      expect(result.config.mergeable_autoresolve?.cooldownMinutes).toBe(45);
    });
  });

  describe('ci_watch config field (Task 4)', () => {
    it('resolves absent key to enabled, no warning', () => {
      const result = validateConfig({ harness_version: '>=1.0.0' });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.ci_watch?.enabled).toBe(true);
      expect(result.warnings).toHaveLength(0);
    });

    it('resolves enabled:false to disabled, no warning', () => {
      const result = validateConfig({ ci_watch: { enabled: false } });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.ci_watch?.enabled).toBe(false);
      expect(result.warnings).toHaveLength(0);
    });

    it('keeps enabled:false when an invalid cooldownMinutes is omitted with a warning', () => {
      const result = validateConfig({
        ci_watch: { enabled: false, cooldownMinutes: 'thirty' },
      });
      expect(
        result.ok && {
          ci_watch: result.config.ci_watch,
          warnings: result.warnings,
        },
      ).toEqual({
        ci_watch: { enabled: false },
        warnings: [expect.stringMatching(/ci_watch\.cooldownMinutes/)],
      });
    });

    it('resolves enabled:true to enabled, no warning', () => {
      const result = validateConfig({ ci_watch: { enabled: true } });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.ci_watch?.enabled).toBe(true);
      expect(result.warnings).toHaveLength(0);
    });

    it('preserves enabled and cooldownMinutes with no warnings', () => {
      const result = validateConfig({ ci_watch: { enabled: true, cooldownMinutes: 15 } });
      expect(
        result.ok && {
          ci_watch: result.config.ci_watch,
          warnings: result.warnings,
        },
      ).toEqual({
        ci_watch: { enabled: true, cooldownMinutes: 15 },
        warnings: [],
      });
    });

    it('defaults enabled while preserving a zero cooldownMinutes with no warnings', () => {
      const result = validateConfig({ ci_watch: { cooldownMinutes: 0 } });
      expect(
        result.ok && {
          ci_watch: result.config.ci_watch,
          warnings: result.warnings,
        },
      ).toEqual({
        ci_watch: { enabled: true, cooldownMinutes: 0 },
        warnings: [],
      });
    });

    it('omits a negative cooldownMinutes and warns', () => {
      const result = validateConfig({ ci_watch: { enabled: true, cooldownMinutes: -5 } });
      expect(
        result.ok && {
          ci_watch: result.config.ci_watch,
          warnings: result.warnings,
        },
      ).toEqual({
        ci_watch: { enabled: true },
        warnings: [expect.stringMatching(/ci_watch\.cooldownMinutes/)],
      });
    });

    it('defaults an invalid enabled value and warns', () => {
      const result = validateConfig({ ci_watch: { enabled: 'banana' } });
      expect(
        result.ok && {
          ci_watch: result.config.ci_watch,
          warnings: result.warnings,
        },
      ).toEqual({
        ci_watch: { enabled: true },
        warnings: [expect.stringMatching(/ci_watch\.enabled/)],
      });
    });

    it('preserves an exact cooldownMinutes value for ci-fix', () => {
      const result = validateConfig({ ci_watch: { cooldownMinutes: 15 } });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.ci_watch?.cooldownMinutes).toBe(15);
    });

    it('keeps cooldownMinutes when an unknown sibling is ignored', () => {
      const result = validateConfig({ ci_watch: { cooldownMinutes: 15, bogus: 1 } });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.ci_watch).toEqual({ enabled: true, cooldownMinutes: 15 });
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/bogus/);
    });

    it('names every unknown key while preserving an explicit ci_watch opt-out', () => {
      const result = validateConfig({
        ci_watch: { enabled: false, a: 1, b: 2 },
      });
      expect(
        result.ok && {
          ci_watch: result.config.ci_watch,
          warnings: result.warnings,
        },
      ).toEqual({
        ci_watch: { enabled: false },
        warnings: [expect.stringMatching(/"a"/), expect.stringMatching(/"b"/)],
      });
    });

    it('resolves null to enabled silently', () => {
      const result = validateConfig({ ci_watch: null });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.ci_watch?.enabled).toBe(true);
      expect(result.warnings).toHaveLength(0);
    });

    it('resolves a string value to enabled without throwing', () => {
      const result = validateConfig({ ci_watch: 'yes' });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.ci_watch?.enabled).toBe(true);
    });

    it('resolves a number value to enabled without throwing', () => {
      const result = validateConfig({ ci_watch: 42 });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.ci_watch?.enabled).toBe(true);
    });

    it('is total across ci_watch shapes', () => {
      const testCases: Array<[string, Record<string, unknown>]> = [
        ['absent', {}],
        ['null', { ci_watch: null }],
        ['empty object', { ci_watch: {} }],
        ['string', { ci_watch: 'yes' }],
        ['number', { ci_watch: 1 }],
        ['array', { ci_watch: [] }],
        ['valid', { ci_watch: { enabled: false, cooldownMinutes: 0 } }],
        ['partially valid', { ci_watch: { cooldownMinutes: 15 } }],
        ['fully invalid', { ci_watch: { enabled: 'no', cooldownMinutes: -1 } }],
      ];
      for (const [, testCase] of testCases) {
        expect(() => validateConfig(testCase)).not.toThrow();
        const result = validateConfig(testCase);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.config.ci_watch).toBeDefined();
      }
    });
  });

  describe('retry_routing config field (Task 3)', () => {
    it('resolves absent block to enabled: true', () => {
      const result = validateConfig({ harness_version: '>=1.0.0' });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.retry_routing?.enabled).toBe(true);
    });

    it('resolves retry_routing: { enabled: false } to disabled', () => {
      const result = validateConfig({ retry_routing: { enabled: false } });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.config.retry_routing?.enabled).toBe(false);
    });

    it('rejects a non-boolean enabled value', () => {
      const result = validateConfig({ retry_routing: { enabled: 'banana' } });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.type).toBe('validation_error');
    });

    it('rejects an unknown key inside the retry_routing block', () => {
      const result = validateConfig({ retry_routing: { enabled: true, bogus: 1 } });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.type).toBe('validation_error');
    });

    it('still rejects an unknown top-level sibling key (regression)', () => {
      const result = validateConfig({ retry_routing: { enabled: true }, bogus_top_level: 1 });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.type).toBe('validation_error');
      expect(result.error.message).toContain('bogus_top_level');
    });
  });

  describe('coverage_binding config retirement', () => {
    it('loads legacy top-level and step settings with warnings and no registry entry', async () => {
      await writeFile(
        join(tmpDir, '.ai-conductor', 'config.yml'),
        [
          'coverage_binding:',
          '  judge:',
          '    enabled: true',
          'steps:',
          '  coverage_binding:',
          '    llm_provider: codex',
          '',
        ].join('\n'),
      );

      const result = await loadConfig(tmpDir);
      expect(result).toMatchObject({
        ok: true,
        warnings: [
          'coverage_binding is retired and ignored (adr-2026-10-23-slice-topology-from-sealed-plan).',
          'steps.coverage_binding is retired and ignored (adr-2026-10-23-slice-topology-from-sealed-plan).',
        ],
      });
      if (!result.ok) return;
      expect(buildStepRegistry(result.config).map((step) => step.name)).not.toContain('coverage_binding');
    });

    it('still rejects a genuinely unknown top-level key', () => {
      expect(validateConfig({ coverage_binding: {}, not_a_real_key: true })).toEqual({
        ok: false,
        error: { type: 'validation_error', message: 'Unknown top-level key: "not_a_real_key"' },
      });
    });

    it('does not reinterpret custom steps missing after as retired built-ins', () => {
      expect(validateConfig({ steps: { my_step: { skill: 'skills/my-step/SKILL.md' } } })).toEqual({
        ok: false,
        error: { type: 'validation_error', message: 'Custom step "my_step" requires \'after: <existing-step>\'' },
      });
    });
  });

  // Covers: pi-per-step-model-selection-via-wrapped-providers:task:6
  describe('llm_providers config block (Pi model selection Tasks 5-6)', () => {
    it('collects every pi configuration selection and its model values', () => {
      const selections = collectProviderModelSelections({
        llm_provider: 'pi',
        provider_substitution: 'allow',
        llm_providers: {
          pi: {
            model: 'anthropic/claude-sonnet-4-5',
            model_escalation_order: ['anthropic/claude-opus-4-5'],
            model_fallback_ladder: ['openai/gpt-5.6-sol'],
          },
        },
        steps: {
          build: { llm_provider: ['pi', 'claude'], model: 'anthropic/claude-haiku-4-5' },
        },
        build_review: {
          rubrics: {
            testQuality: { llm_provider: 'pi', model: 'anthropic/claude-opus-4-5' },
          },
        },
      });

      expect(selections.pi).toMatchObject({
        configured: true,
        models: expect.arrayContaining([
          { model: 'anthropic/claude-sonnet-4-5', configPath: 'llm_providers.pi.model' },
          { model: 'anthropic/claude-opus-4-5', configPath: 'llm_providers.pi.model_escalation_order[0]' },
          { model: 'openai/gpt-5.6-sol', configPath: 'llm_providers.pi.model_fallback_ladder[0]' },
          { model: 'anthropic/claude-haiku-4-5', configPath: 'steps.build.model', step: 'build' },
          {
            model: 'anthropic/claude-opus-4-5',
            configPath: 'build_review.rubrics.testQuality.model',
            step: 'build_review:testQuality',
          },
        ]),
      });
      expect(selections.claude.configured).toBe(true);
      expect(selections.codex.configured).toBe(false);
    });

    it('attributes inherited step, tier, phase, and default models to a run-level Pi provider', () => {
      const selections = collectProviderModelSelections({
        llm_provider: 'pi',
        defaults: { model: 'google/gemini-2.5-flash' },
        phases: { BUILD: { model: 'openai/gpt-5.6-sol', by_tier: { L: { model: 'openai/gpt-5.6-pro' } } } },
        steps: {
          plan: { model: 'claude-opus-4-5', by_tier: { L: { model: 'anthropic/claude-opus-4-5' } } },
        },
        build_review: { rubrics: { testQuality: { model: 'anthropic/claude-sonnet-4-5' } } },
      });

      expect(selections.pi.models).toEqual(
        expect.arrayContaining([
          { model: 'claude-opus-4-5', configPath: 'steps.plan.model', step: 'plan' },
          { model: 'anthropic/claude-opus-4-5', configPath: 'steps.plan.by_tier.L.model', step: 'plan' },
          { model: 'google/gemini-2.5-flash', configPath: 'defaults.model' },
          { model: 'openai/gpt-5.6-sol', configPath: 'phases.BUILD.model' },
          { model: 'openai/gpt-5.6-pro', configPath: 'phases.BUILD.by_tier.L.model' },
          {
            model: 'anthropic/claude-sonnet-4-5',
            configPath: 'build_review.rubrics.testQuality.model',
            step: 'build_review:testQuality',
          },
        ]),
      );
      expect(selections.claude.models).toEqual([]);
    });

    it('does not attribute a preferred provider model to fallback candidates', () => {
      const selections = collectProviderModelSelections({
        llm_provider: 'claude',
        defaults: { model: 'opus' },
        steps: { build: { llm_provider: ['claude', 'pi'], model: 'sonnet', by_tier: { L: { model: 'opus' } } } },
      });

      expect(selections.pi.configured).toBe(true);
      expect(selections.pi.models).toEqual([]);
      expect(selections.claude.models).toEqual(
        expect.arrayContaining([
          { model: 'sonnet', configPath: 'steps.build.model', step: 'build' },
          { model: 'opus', configPath: 'defaults.model' },
        ]),
      );
    });

    it('rejects a malformed model on a step inheriting run-level pi', () => {
      const result = validateConfig({
        llm_provider: 'pi',
        llm_providers: {
          pi: {
            model: 'anthropic/claude-sonnet-4-5',
            model_escalation_order: ['anthropic/claude-sonnet-4-5'],
            model_fallback_ladder: ['anthropic/claude-sonnet-4-5'],
          },
        },
        steps: { plan: { model: 'claude-opus-4-5' } },
      });

      expect(result).toMatchObject({ ok: false, error: { type: 'validation_error' } });
      if (result.ok) return;
      expect(result.error.message).toContain('steps.plan.model');
    });

    it('collects a Pi step tier model selection', () => {
      const selections = collectProviderModelSelections({
        steps: {
          build: {
            llm_provider: 'pi',
            by_tier: { S: { model: 'anthropic/claude-haiku-4-5' } },
          },
        },
      });

      expect(selections.pi.models).toContainEqual({
        model: 'anthropic/claude-haiku-4-5',
        configPath: 'steps.build.by_tier.S.model',
        step: 'build',
      });
    });

    it.each([
      [
        'model',
        { model_escalation_order: ['anthropic/claude-opus-4-5'], model_fallback_ladder: ['openai/gpt-5.6-sol'] },
      ],
      [
        'model_escalation_order',
        { model: 'anthropic/claude-sonnet-4-5', model_fallback_ladder: ['openai/gpt-5.6-sol'] },
      ],
      [
        'model_fallback_ladder',
        {
          model: 'anthropic/claude-sonnet-4-5',
          model_escalation_order: ['anthropic/claude-opus-4-5'],
          model_fallback_ladder: [],
        },
      ],
    ])('requires llm_providers.pi.%s when pi is configured', (_key, pi) => {
      const result = validateConfig({ llm_provider: 'pi', llm_providers: { pi } });

      expect(result).toMatchObject({ ok: false, error: { type: 'validation_error' } });
      if (result.ok) return;
      expect(result.error.message).toContain(`llm_providers.pi.${_key}`);
      expect(result.error.message).toContain('required because pi is configured');
    });

    it('reports all three missing pi model-policy keys together', () => {
      const result = validateConfig({ steps: { build: { llm_provider: 'pi' } } });

      expect(result).toMatchObject({ ok: false, error: { type: 'validation_error' } });
      if (result.ok) return;
      expect(result.error.message).toContain('llm_providers.pi.model');
      expect(result.error.message).toContain('llm_providers.pi.model_escalation_order');
      expect(result.error.message).toContain('llm_providers.pi.model_fallback_ladder');
    });

    it('does not require an llm_providers.pi block when pi is not configured', () => {
      const result = validateConfig({ llm_provider: 'claude' });

      expect(result).toMatchObject({ ok: true });
    });

    it('accepts catalog provider model policy settings', () => {
      const result = validateConfig({
        llm_providers: {
          pi: {
            model: 'anthropic/claude-opus-4-5',
            model_escalation_order: ['anthropic/claude-sonnet-4-5', 'anthropic/claude-opus-4-5'],
            model_fallback_ladder: ['anthropic/claude-opus-4-5', 'openai/gpt-5.6-sol'],
          },
        },
      });

      expect(result).toMatchObject({
        ok: true,
        config: {
          llm_providers: {
            pi: {
              model: 'anthropic/claude-opus-4-5',
              model_escalation_order: ['anthropic/claude-sonnet-4-5', 'anthropic/claude-opus-4-5'],
              model_fallback_ladder: ['anthropic/claude-opus-4-5', 'openai/gpt-5.6-sol'],
            },
          },
        },
      });
    });

    it('rejects a provider outside the catalog and lists catalog ids', () => {
      const result = validateConfig({ llm_providers: { unknown: {} } });

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringMatching(/llm_providers.*unknown provider.*claude.*codex.*pi/i),
        },
      });
    });

    describe('trust_project_files (Pi containment Task 12)', () => {
      it('accepts a boolean llm_providers.pi.trust_project_files', () => {
        expect(validateConfig({ llm_providers: { pi: { trust_project_files: true } } })).toMatchObject({ ok: true });
        expect(validateConfig({ llm_providers: { pi: { trust_project_files: false } } })).toMatchObject({ ok: true });
      });

      it('rejects a non-boolean value naming the key and the boolean type', () => {
        const result = validateConfig({ llm_providers: { pi: { trust_project_files: 'yes' } } });

        expect(result).toMatchObject({
          ok: false,
          error: { type: 'validation_error', message: 'llm_providers.pi.trust_project_files must be a boolean' },
        });
      });

      it('rejects a misspelled key with the unknown-key error naming it', () => {
        const result = validateConfig({ llm_providers: { pi: { trust_project_fils: true } } });

        expect(result).toMatchObject({
          ok: false,
          error: { type: 'validation_error', message: 'Unknown key in llm_providers.pi: "trust_project_fils"' },
        });
      });

      it.each(['claude', 'codex'])('rejects the key as not applicable to provider %s', (provider) => {
        const result = validateConfig({ llm_providers: { [provider]: { trust_project_files: true } } });

        expect(result).toMatchObject({
          ok: false,
          error: {
            type: 'validation_error',
            message: `llm_providers.${provider}.trust_project_files is not applicable to provider ${provider}`,
          },
        });
      });
    });

    describe('subagents (pi-subagents delegation)', () => {
      it('accepts a boolean llm_providers.pi.subagents and rejects any other type', () => {
        expect(validateConfig({ llm_providers: { pi: { subagents: true } } })).toMatchObject({ ok: true });
        expect(validateConfig({ llm_providers: { pi: { subagents: 'yes' } } })).toMatchObject({
          ok: false,
          error: { type: 'validation_error', message: 'llm_providers.pi.subagents must be a boolean' },
        });
      });

      it.each(['claude', 'codex'])('rejects the key as not applicable to provider %s', (provider) => {
        expect(validateConfig({ llm_providers: { [provider]: { subagents: true } } })).toMatchObject({
          ok: false,
          error: {
            type: 'validation_error',
            message: `llm_providers.${provider}.subagents is not applicable to provider ${provider}`,
          },
        });
      });
    });

    it.each([
      ['claude-opus-4-5', /steps\.build\.model.*provider\/model/i],
      ['anthropic/', /steps\.build\.model.*empty model segment/i],
      ['/claude-opus-4-5', /steps\.build\.model.*empty provider segment/i],
      ['anthropic/claude opus-4-5', /steps\.build\.model.*whitespace/i],
    ])('rejects malformed Pi step model id %j', (model, expectedMessage) => {
      const result = validateConfig({
        steps: { build: { llm_provider: 'pi', model } },
      });

      expect(result).toMatchObject({ ok: false, error: { type: 'validation_error' } });
      if (result.ok) return;
      expect(result.error.message).toMatch(expectedMessage);
    });

    it('rejects a malformed Pi fallback-ladder model with its indexed path', () => {
      const result = validateConfig({
        llm_providers: { pi: { model_fallback_ladder: ['claude-opus-4-5'] } },
      });

      expect(result).toMatchObject({ ok: false, error: { type: 'validation_error' } });
      if (result.ok) return;
      expect(result.error.message).toMatch(
        /llm_providers\.pi\.model_fallback_ladder\[0\].*claude-opus-4-5.*provider\/model/i,
      );
    });

    it('does not apply Pi model-id parsing to Claude models', () => {
      const result = validateConfig({
        steps: {
          plan: { llm_provider: 'claude', model: 'opus' },
          build: { llm_provider: 'claude', model: 'anthropic/claude-opus-4-5' },
        },
      });

      expect(result).toMatchObject({
        ok: true,
        config: {
          steps: {
            plan: { model: 'opus' },
            build: { model: 'anthropic/claude-opus-4-5' },
          },
        },
      });
    });

    it('rejects an empty fallback ladder entry with its indexed path', () => {
      const result = validateConfig({
        llm_providers: { pi: { model_fallback_ladder: [''] } },
      });

      expect(result).toMatchObject({
        ok: false,
        error: {
          type: 'validation_error',
          message: expect.stringContaining('llm_providers.pi.model_fallback_ladder[0]'),
        },
      });
    });

    it('rejects unknown model-policy keys', () => {
      const result = validateConfig({ llm_providers: { pi: { unsupported: true } } });

      expect(result).toEqual({
        ok: false,
        error: {
          type: 'validation_error',
          message: 'Unknown key in llm_providers.pi: "unsupported"',
        },
      });
    });
  });
});
