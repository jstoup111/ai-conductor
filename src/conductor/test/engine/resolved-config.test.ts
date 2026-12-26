// Covers: task:1, task:2, task:3, task:8
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import {
  resolveStepConfig,
  resolveProviderNativeStepConfig,
  resolveProviderNeutralStepConfig,
  phaseForStep,
  DEFAULT_STEP_RETRIES,
  DEFAULT_STEP_REVIEW,
  FALLBACK_MODEL,
  FALLBACK_EFFORT,
  FALLBACK_RETRIES,
  FALLBACK_REVIEW,
  resolveBuildReviewConfig,
  resolveProviderPreparationTimeoutMinutes,
  resolveDispatchStartTimeoutSeconds,
  resolveTeardownTimeoutSeconds,
} from '../../src/engine/resolved-config.js';
import { loadConfig } from '../../src/engine/config.js';
import {
  coordinateBuildReviewRubrics,
  type BuildReviewCoordinationInput,
} from '../../src/engine/build-review-coordinator.js';
import { fingerprintBuildReviewRubricPolicy } from '../../src/engine/build-review-registry.js';
import { buildReviewScopeDeclarationFingerprint } from '../../src/engine/build-review-review-frontier.js';
import type { BuildReviewFrozenInputs } from '../../src/engine/build-review-inputs.js';
import type { HarnessConfig } from '../../src/types/config.js';
import {
  CLAUDE_MODEL_POLICY,
  CODEX_MODEL_POLICY,
  resolveProviderModelPolicy,
} from '../../src/engine/provider-model-policy.js';
import { providerDescriptor } from '../../src/execution/provider-catalog.js';

type TeardownTimeoutConfig = HarnessConfig & { teardown_timeout_seconds?: unknown };
type DispatchStartTimeoutConfig = HarnessConfig & { dispatch_start_timeout_seconds?: unknown };

type EffectiveReviewCatalogMember = {
  id: string;
  kind: 'builtin' | 'custom';
  skill?: string;
  question?: string;
  source?: string;
  resources?: readonly string[];
  contract?: { output: { version: string } };
  policy: {
    enabled: boolean;
    llm_provider: string[];
    model: string;
    effort: string;
    model_fallback_ladder: string[];
    max_retries: number;
    escalate: boolean;
    min_confidence: number;
  };
};

describe('engine/resolved-config', () => {
  it('retains Astra as the cap of the default Codex escalation policy', () => {
    expect(resolveProviderModelPolicy('codex').modelEscalationOrder.at(-1)).toBe('gpt-6-astra');
  });

  describe('Pi provider model policy resolution', () => {
    const piConfig = {
      llm_providers: {
        pi: {
          model: 'google/gemini-2.5-flash',
          model_escalation_order: ['google/gemini-2.5-flash', 'anthropic/claude-opus-4-5'],
          model_fallback_ladder: ['anthropic/claude-opus-4-5', 'google/gemini-2.5-flash'],
        },
      },
    } as HarnessConfig;

    it('overlays the configured Pi model and orders while leaving an unconfigured catalog policy unchanged', () => {
      expect({
        configured: resolveProviderModelPolicy('pi', { config: piConfig }),
        unconfigured: resolveProviderModelPolicy('pi'),
      }).toMatchObject({
        configured: {
          stepModels: Object.fromEntries(
            Object.keys(CLAUDE_MODEL_POLICY.stepModels).map((step) => [step, 'google/gemini-2.5-flash']),
          ),
          modelEscalationOrder: ['google/gemini-2.5-flash', 'anthropic/claude-opus-4-5'],
          modelFallbackLadder: ['anthropic/claude-opus-4-5', 'google/gemini-2.5-flash'],
        },
        unconfigured: {
          stepModels: Object.fromEntries(Object.keys(CLAUDE_MODEL_POLICY.stepModels).map((step) => [step, ''])),
          modelEscalationOrder: [],
          modelFallbackLadder: [],
        },
      });
    });

    it('resolves a Pi step model and effort from the step configuration', () => {
      expect(
        resolveProviderNativeStepConfig('plan', 'DECIDE', resolveProviderModelPolicy('pi', { config: piConfig }), {
          steps: {
            plan: { model: 'anthropic/claude-opus-4-5', effort: 'high' },
          },
        }),
      ).toEqual({ model: 'anthropic/claude-opus-4-5', effort: 'high' });
    });

    it('uses the configured Pi model for every step without a step-level model', () => {
      expect(
        Object.keys(CLAUDE_MODEL_POLICY.stepModels).map(
          (step) =>
            resolveProviderNativeStepConfig(
              step as keyof typeof CLAUDE_MODEL_POLICY.stepModels,
              'BUILD',
              resolveProviderModelPolicy('pi', { config: piConfig }),
              piConfig,
            ).model,
        ),
      ).toEqual(Object.keys(CLAUDE_MODEL_POLICY.stepModels).map(() => 'google/gemini-2.5-flash'));
    });

    it('uses a tier-L Pi step model and never falls back to another provider alias', () => {
      const effectivePolicy = resolveProviderModelPolicy('pi', { config: piConfig });
      const tierConfig = {
        ...piConfig,
        steps: {
          plan: {
            by_tier: { L: { model: 'anthropic/claude-opus-4-5' } },
          },
        },
      } as HarnessConfig;

      expect({
        tierLPlan: resolveProviderNativeStepConfig('plan', 'DECIDE', effectivePolicy, tierConfig, { tier: 'L' }).model,
        allModels: Object.keys(CLAUDE_MODEL_POLICY.stepModels).map(
          (step) =>
            resolveProviderNativeStepConfig(
              step as keyof typeof CLAUDE_MODEL_POLICY.stepModels,
              'BUILD',
              effectivePolicy,
              piConfig,
            ).model,
        ),
      }).toEqual({
        tierLPlan: 'anthropic/claude-opus-4-5',
        allModels: Object.keys(CLAUDE_MODEL_POLICY.stepModels).map(() => 'google/gemini-2.5-flash'),
      });
    });

    it('refuses to use the generic fallback for a configured-model policy', () => {
      const effectivePolicy = resolveProviderModelPolicy('pi', { config: piConfig });
      const policyWithoutModel = {
        ...effectivePolicy,
        stepModels: {} as typeof effectivePolicy.stepModels,
      };

      expect(() => resolveProviderNativeStepConfig('plan', 'DECIDE', policyWithoutModel)).toThrow(
        /requires a configured model/,
      );
    });
  });

  describe('resolveDispatchStartTimeoutSeconds', () => {
    it.each([
      { name: 'is absent', value: undefined, expected: 120, warnings: 0 },
      { name: 'is positive', value: 30, expected: 30, warnings: 0 },
      { name: 'is zero', value: 0, expected: 120, warnings: 1 },
      { name: 'is negative', value: -1, expected: 120, warnings: 1 },
      { name: 'is non-numeric', value: 'soon', expected: 120, warnings: 1 },
      { name: 'is null', value: null, expected: 120, warnings: 1 },
      { name: 'is NaN', value: Number.NaN, expected: 120, warnings: 1 },
      { name: 'is infinite', value: Number.POSITIVE_INFINITY, expected: 120, warnings: 1 },
      { name: 'is negatively infinite', value: Number.NEGATIVE_INFINITY, expected: 120, warnings: 1 },
    ])('returns a bounded timeout when dispatch_start_timeout_seconds $name', ({ value, expected, warnings }) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const config =
          value === undefined ? undefined : ({ dispatch_start_timeout_seconds: value } as DispatchStartTimeoutConfig);
        const result = resolveDispatchStartTimeoutSeconds(config);

        expect(result).toBe(expected);
        expect(Number.isFinite(result)).toBe(true);
        expect(warn).toHaveBeenCalledTimes(warnings);
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('resolveTeardownTimeoutSeconds', () => {
    it.each([
      { name: 'is absent', value: undefined, expected: 120, warnings: 0 },
      { name: 'is positive', value: 30, expected: 30, warnings: 0 },
      { name: 'is zero', value: 0, expected: 120, warnings: 1 },
      { name: 'is negative', value: -1, expected: 120, warnings: 1 },
      { name: 'is non-numeric', value: 'soon', expected: 120, warnings: 1 },
      { name: 'is null', value: null, expected: 120, warnings: 1 },
      { name: 'is NaN', value: Number.NaN, expected: 120, warnings: 1 },
      { name: 'is infinite', value: Number.POSITIVE_INFINITY, expected: 120, warnings: 1 },
      { name: 'is negatively infinite', value: Number.NEGATIVE_INFINITY, expected: 120, warnings: 1 },
    ])('returns a bounded timeout when teardown_timeout_seconds $name', ({ value, expected, warnings }) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const config = value === undefined ? undefined : ({ teardown_timeout_seconds: value } as TeardownTimeoutConfig);
        const result = resolveTeardownTimeoutSeconds(config);

        expect(result).toBe(expected);
        expect(Number.isFinite(result)).toBe(true);
        expect(warn).toHaveBeenCalledTimes(warnings);
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('resolveProviderPreparationTimeoutMinutes', () => {
    it.each([0, -1, 20])('defaults to five minutes without reading legacy heartbeat value %s', (heartbeatMinutes) => {
      expect(resolveProviderPreparationTimeoutMinutes()).toBe(5);
      expect(resolveProviderPreparationTimeoutMinutes({ step_heartbeat_stall_minutes: heartbeatMinutes })).toBe(5);
    });

    it('uses finite overrides and preserves zero or negative opt-outs', () => {
      expect(resolveProviderPreparationTimeoutMinutes({ provider_preparation_timeout_minutes: 7 })).toBe(7);
      expect(resolveProviderPreparationTimeoutMinutes({ provider_preparation_timeout_minutes: 0 })).toBe(0);
      expect(resolveProviderPreparationTimeoutMinutes({ provider_preparation_timeout_minutes: -1 })).toBe(-1);
    });

    it.each([
      { value: 'soon', message: /expected a number/i },
      { value: Number.NaN, message: /finite number/i },
      { value: Number.POSITIVE_INFINITY, message: /finite number/i },
    ])('rejects invalid timeout override $value', ({ value, message }) => {
      expect(() =>
        resolveProviderPreparationTimeoutMinutes({
          provider_preparation_timeout_minutes: value as number,
        }),
      ).toThrow(message);
    });
  });

  describe('resolveBuildReviewConfig (opt-in rubric policies)', () => {
    it('defaults to enabled when no build_review block is present at all', () => {
      const resolved = resolveBuildReviewConfig(undefined);
      expect(resolved.enabled).toBe(true);
    });

    it('defaults to enabled when config has no build_review key set', () => {
      const config: HarnessConfig = {} as HarnessConfig;
      const resolved = resolveBuildReviewConfig(config);
      expect(resolved.enabled).toBe(true);
    });

    it('still honors an explicit opt-out (enabled: false)', () => {
      const config: HarnessConfig = { build_review: { enabled: false } } as HarnessConfig;
      const resolved = resolveBuildReviewConfig(config);
      expect(resolved.enabled).toBe(false);
    });

    it('still honors an explicit opt-in (enabled: true)', () => {
      const config: HarnessConfig = { build_review: { enabled: true } } as HarnessConfig;
      const resolved = resolveBuildReviewConfig(config);
      expect(resolved.enabled).toBe(true);
    });

    it('defaults an omitted security policy on at high effort, implementation quality on, and test quality off', () => {
      const config: HarnessConfig = { build_review: { rubrics: {} } } as HarnessConfig;
      const resolved = resolveBuildReviewConfig(config);
      expect({
        testQuality: resolved.rubrics.testQuality.enabled,
        security: { enabled: resolved.rubrics.security.enabled, effort: resolved.rubrics.security.effort },
        implementationQuality: resolved.rubrics.implementationQuality.enabled,
      }).toEqual({
        testQuality: false,
        security: { enabled: true, effort: 'high' },
        implementationQuality: true,
      });
    });

    it('materializes the default-on security policy with its high effort and no confidence floor', () => {
      const resolved = resolveBuildReviewConfig(undefined);

      expect(resolved.rubrics.security).toMatchObject({
        enabled: true,
        effort: 'high',
        min_confidence: 0,
      });
    });

    // Covers: task:1
    it('resolves post-limit severity defaults and explicit overrides for built-in and custom rubrics', () => {
      type PolicyWithPostLimitSeverity = { post_limit_min_severity?: string };
      const defaults = resolveBuildReviewConfig({
        build_review: {
          custom_rubrics: {
            kotlinPolicy: {
              skill: 'kotlin-review',
              question: 'Does this change preserve Kotlin API compatibility?',
              enabled: true,
            },
          },
        },
      } as HarnessConfig) as ReturnType<typeof resolveBuildReviewConfig> & {
        rubrics: Record<string, PolicyWithPostLimitSeverity>;
        catalog: readonly { id: string; policy: PolicyWithPostLimitSeverity }[];
      };
      const configured = resolveBuildReviewConfig({
        build_review: {
          rubrics: { implementationQuality: { post_limit_min_severity: 'major' } },
          custom_rubrics: {
            kotlinPolicy: {
              skill: 'kotlin-review',
              question: 'Does this change preserve Kotlin API compatibility?',
              enabled: true,
              post_limit_min_severity: 'major',
            },
          },
        },
      } as HarnessConfig) as ReturnType<typeof resolveBuildReviewConfig> & {
        rubrics: Record<string, PolicyWithPostLimitSeverity>;
        catalog: readonly { id: string; policy: PolicyWithPostLimitSeverity }[];
      };

      expect(defaults.rubrics.implementationQuality.post_limit_min_severity).toBe('critical');
      expect(defaults.catalog.find(({ id }) => id === 'kotlinPolicy')?.policy.post_limit_min_severity).toBe('critical');
      expect(configured.rubrics.implementationQuality.post_limit_min_severity).toBe('major');
      expect(configured.catalog.find(({ id }) => id === 'kotlinPolicy')?.policy.post_limit_min_severity).toBe('major');

      const defaultPolicy = defaults.rubrics.implementationQuality as PolicyWithPostLimitSeverity;
      const majorPolicy = configured.rubrics.implementationQuality as PolicyWithPostLimitSeverity;
      expect(majorPolicy.post_limit_min_severity).toBe('major');
      expect(fingerprintBuildReviewRubricPolicy(majorPolicy as never)).toBe(
        fingerprintBuildReviewRubricPolicy(defaultPolicy as never),
      );
      expect(buildReviewScopeDeclarationFingerprint(majorPolicy as never)).toBe(
        buildReviewScopeDeclarationFingerprint(defaultPolicy as never),
      );
    });

    // Covers: task:1
    it.each([
      {
        fieldPath: 'build_review.rubrics.implementationQuality.post_limit_min_severity',
        declaration: 'rubrics:\n    implementationQuality:',
        name: 'bogus',
        value: 'bogus',
      },
      {
        fieldPath: 'build_review.rubrics.implementationQuality.post_limit_min_severity',
        declaration: 'rubrics:\n    implementationQuality:',
        name: 'null',
        value: null,
      },
      {
        fieldPath: 'build_review.rubrics.implementationQuality.post_limit_min_severity',
        declaration: 'rubrics:\n    implementationQuality:',
        name: 'numeric',
        value: 7,
      },
      {
        fieldPath: 'build_review.custom_rubrics.kotlinPolicy.post_limit_min_severity',
        declaration:
          'custom_rubrics:\n    kotlinPolicy:\n      skill: kotlin-review\n      question: Preserve compatibility?',
        name: 'bogus',
        value: 'bogus',
      },
      {
        fieldPath: 'build_review.custom_rubrics.kotlinPolicy.post_limit_min_severity',
        declaration:
          'custom_rubrics:\n    kotlinPolicy:\n      skill: kotlin-review\n      question: Preserve compatibility?',
        name: 'null',
        value: null,
      },
      {
        fieldPath: 'build_review.custom_rubrics.kotlinPolicy.post_limit_min_severity',
        declaration:
          'custom_rubrics:\n    kotlinPolicy:\n      skill: kotlin-review\n      question: Preserve compatibility?',
        name: 'numeric',
        value: 7,
      },
    ])('rejects $fieldPath when it is $name through loadConfig', async ({ fieldPath, declaration, value }) => {
      const root = await mkdtemp(join(tmpdir(), 'post-limit-min-severity-'));
      try {
        await mkdir(join(root, '.ai-conductor'), { recursive: true });
        await writeFile(
          join(root, '.ai-conductor', 'config.yml'),
          `build_review:\n  ${declaration}\n      post_limit_min_severity: ${value === null ? 'null' : value}\n`,
        );

        const result = await loadConfig(root);

        expect(result).toMatchObject({
          ok: false,
          error: {
            message: expect.stringContaining(fieldPath),
          },
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('honors an explicit test-quality opt-in over the off default', () => {
      const config: HarnessConfig = {
        build_review: { rubrics: { testQuality: { enabled: true } } },
      } as HarnessConfig;
      expect(resolveBuildReviewConfig(config).rubrics.testQuality.enabled).toBe(true);
    });

    it('applies the registered test-quality default effort when nothing is authored', () => {
      const resolved = resolveBuildReviewConfig(undefined);
      expect({
        testQuality: resolved.rubrics.testQuality.effort,
      }).toEqual({ testQuality: 'high' });
    });

    it('lets an authored step effort override every rubric default', () => {
      const resolved = resolveBuildReviewConfig({
        steps: { build_review: { effort: 'low' } },
      } as HarnessConfig);
      expect(resolved.rubrics.testQuality.effort).toBe('low');
    });

    it('lets an authored rubric effort override both the step and the default', () => {
      const resolved = resolveBuildReviewConfig({
        steps: { build_review: { effort: 'low' } },
        build_review: { rubrics: { testQuality: { effort: 'high' } } },
      } as HarnessConfig);
      expect(resolved.rubrics.testQuality.effort).toBe('high');
    });

    it('defaults scope containment enforcement to report-only', () => {
      const resolved = resolveBuildReviewConfig(undefined) as ReturnType<typeof resolveBuildReviewConfig> & {
        scopeContainmentEnforced?: boolean;
      };

      expect(resolved.scopeContainmentEnforced).toBe(false);
    });

    it('honors explicit scope containment enforcement', () => {
      const config = {
        build_review: { scopeContainmentEnforced: true },
      } as HarnessConfig;

      const resolved = resolveBuildReviewConfig(config) as ReturnType<typeof resolveBuildReviewConfig> & {
        scopeContainmentEnforced?: boolean;
      };

      expect(resolved.scopeContainmentEnforced).toBe(true);
    });

    it.each([
      [undefined, true],
      [{ adjudication: { enabled: false } }, false],
      [{ adjudication: { enabled: true } }, true],
    ] as const)('resolves default-on adjudication from %j', (buildReview, enabled) => {
      const config = buildReview === undefined ? undefined : ({ build_review: buildReview } as HarnessConfig);

      expect(resolveBuildReviewConfig(config).adjudication.enabled).toBe(enabled);
    });

    it.each([
      [undefined, false],
      [{}, false],
      [{ fileDeferredFindingIssues: false }, false],
      [{ fileDeferredFindingIssues: true }, true],
    ] as const)('resolves default-off deferred-finding issue filing from %j', (buildReview, enabled) => {
      const config = buildReview === undefined ? undefined : ({ build_review: buildReview } as HarnessConfig);

      expect(resolveBuildReviewConfig(config).fileDeferredFindingIssues).toBe(enabled);
    });

    it('resolves a closed rubric policy map by inheriting the outer policy, applying independent overrides, and clamping fan-out', () => {
      const config = {
        llm_provider: ['claude', 'codex'],
        model_fallback_ladder: ['fable', 'opus', 'sonnet'],
        defaults: { model: 'haiku', effort: 'low', max_retries: 1, escalate: false },
        phases: { BUILD: { effort: 'medium', max_retries: 2, escalate: false } },
        steps: {
          build_review: { model: 'opus', effort: 'high', max_retries: 4, escalate: true },
        },
        build_review: {
          maxParallel: 99,
          rubrics: {
            testQuality: {
              llm_provider: ['codex', 'claude'],
              model: 'gpt-5.6-sol',
              effort: 'max',
              model_fallback_ladder: ['gpt-5.6-terra'],
              max_retries: 2,
              escalate: false,
            },
          },
        },
      } as HarnessConfig;
      const resolved = resolveBuildReviewConfig(config) as ReturnType<typeof resolveBuildReviewConfig> & {
        maxParallel: number;
        rubrics: Record<
          string,
          {
            enabled: boolean;
            max_projection_bytes: number;
            llm_provider: string[];
            model: string;
            effort: string;
            model_fallback_ladder: string[];
            max_retries: number;
            escalate: boolean;
            min_confidence: number;
            post_limit_min_severity: string;
          }
        >;
      };

      expect({
        maxParallel: resolved.maxParallel,
        rubrics: resolved.rubrics,
      }).toEqual({
        maxParallel: 2,
        rubrics: {
          testQuality: {
            enabled: false,
            max_projection_bytes: 1_048_576,
            llm_provider: ['codex', 'claude'],
            model: 'gpt-5.6-sol',
            effort: 'max',
            model_fallback_ladder: ['gpt-5.6-terra'],
            max_retries: 2,
            escalate: false,
            min_confidence: 0,
            post_limit_min_severity: 'critical',
          },
          security: {
            enabled: true,
            max_projection_bytes: 1_048_576,
            llm_provider: ['claude', 'codex'],
            model: 'opus',
            effort: 'high',
            model_fallback_ladder: ['fable', 'opus', 'sonnet'],
            max_retries: 4,
            escalate: true,
            min_confidence: 0,
            post_limit_min_severity: 'critical',
          },
          implementationQuality: {
            enabled: true,
            max_projection_bytes: 1_048_576,
            llm_provider: ['claude', 'codex'],
            model: 'opus',
            effort: 'high',
            model_fallback_ladder: ['fable', 'opus', 'sonnet'],
            max_retries: 4,
            escalate: true,
            min_confidence: 0,
            post_limit_min_severity: 'critical',
            max_blocking_laps: 2,
          },
        },
      });
    });

    it('resolves an explicit implementation-quality policy verbatim', () => {
      const resolved = resolveBuildReviewConfig({
        build_review: {
          rubrics: {
            implementationQuality: {
              llm_provider: 'codex',
              model: 'gpt-5.6-terra',
              effort: 'high',
              model_fallback_ladder: ['gpt-5.6-terra', 'gpt-5.6-luna'],
              max_retries: 2,
              escalate: true,
              min_confidence: 65,
            },
          },
        },
      } as HarnessConfig);

      expect(resolved.rubrics.implementationQuality).toMatchObject({
        enabled: true,
        llm_provider: 'codex',
        model: 'gpt-5.6-terra',
        effort: 'high',
        model_fallback_ladder: ['gpt-5.6-terra', 'gpt-5.6-luna'],
        max_retries: 2,
        escalate: true,
        min_confidence: 65,
      });
    });

    it('resolves the provider-only test-quality rubric from its Codex-native policy', () => {
      const resolved = resolveBuildReviewConfig(
        {
          llm_provider: 'claude',
          build_review: {
            rubrics: { testQuality: { llm_provider: 'codex' } },
          },
        } as HarnessConfig,
        CLAUDE_MODEL_POLICY,
      );

      expect(resolved.rubrics).toMatchObject({
        testQuality: {
          llm_provider: 'codex',
          model: 'gpt-5.6-sol',
          effort: 'high',
          model_fallback_ladder: ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'],
        },
      });
    });

    it('keeps explicit partial rubric overrides while resolving omitted native settings from Codex', () => {
      const resolved = resolveBuildReviewConfig(
        {
          llm_provider: 'claude',
          build_review: {
            rubrics: { testQuality: { llm_provider: 'codex', effort: 'max' } },
          },
        } as HarnessConfig,
        CLAUDE_MODEL_POLICY,
      );

      expect(resolved.rubrics.testQuality).toMatchObject({
        llm_provider: 'codex',
        model: 'gpt-5.6-sol',
        effort: 'max',
        model_fallback_ladder: ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'],
      });
    });

    // Covers: S1.1
    it('publishes ordered paths triggers on enabled custom declarations', () => {
      const resolved = resolveBuildReviewConfig({
        llm_provider: ['claude', 'codex'],
        defaults: { model: 'haiku', effort: 'low', max_retries: 1, escalate: false },
        phases: { BUILD: { effort: 'medium', max_retries: 2, escalate: false } },
        steps: { build_review: { model: 'opus', effort: 'high', max_retries: 4, escalate: true } },
        build_review: {
          rubrics: { testQuality: { enabled: true } },
          custom_rubrics: {
            kotlinPolicy: {
              skill: 'kotlin-review',
              question: 'Does this change preserve Kotlin API compatibility?',
              source: 'project',
              resources: ['references/compatibility.md'],
              paths: ['**/package.json', '**/package-lock.json'],
              enabled: true,
              min_confidence: 0.8,
            },
          },
        },
      } as HarnessConfig) as ReturnType<typeof resolveBuildReviewConfig> & {
        catalog: readonly EffectiveReviewCatalogMember[];
      };

      const kotlinPolicy = resolved.catalog.find(({ id }) => id === 'kotlinPolicy');
      const testQuality = resolved.catalog.find(({ id }) => id === 'testQuality');

      expect(resolved.catalog.map(({ id }) => id)).toEqual([
        'testQuality',
        'security',
        'implementationQuality',
        'kotlinPolicy',
      ]);
      expect(testQuality).toMatchObject({
        id: 'testQuality',
        kind: 'builtin',
        policy: {
          enabled: true,
          llm_provider: ['claude', 'codex'],
          model: 'opus',
          effort: 'high',
          model_fallback_ladder: ['fable', 'opus', 'sonnet'],
          max_retries: 4,
          escalate: true,
          min_confidence: 0,
        },
      });
      expect(kotlinPolicy).toMatchObject({
        id: 'kotlinPolicy',
        kind: 'custom',
        skill: 'kotlin-review',
        question: 'Does this change preserve Kotlin API compatibility?',
        source: 'project',
        resources: ['references/compatibility.md'],
        paths: ['**/package.json', '**/package-lock.json'],
        policy: {
          enabled: true,
          llm_provider: ['claude', 'codex'],
          model: 'opus',
          effort: 'high',
          model_fallback_ladder: ['fable', 'opus', 'sonnet'],
          max_retries: 4,
          escalate: true,
          min_confidence: 0.8,
        },
      });
      expect(kotlinPolicy?.kind === 'custom' ? kotlinPolicy.contract.output.version : undefined).toBe('v2');
      expect(Object.isFrozen(resolved.catalog)).toBe(true);
      expect(Object.isFrozen(testQuality)).toBe(true);
      expect(Object.isFrozen(testQuality?.policy)).toBe(true);
      expect(Object.isFrozen(testQuality?.policy.llm_provider)).toBe(true);
      expect(Object.isFrozen(testQuality?.policy.model_fallback_ladder)).toBe(true);
      expect(Object.isFrozen(kotlinPolicy)).toBe(true);
      expect(Object.isFrozen(kotlinPolicy?.policy)).toBe(true);
      expect(Object.isFrozen(kotlinPolicy?.policy.llm_provider)).toBe(true);
      expect(Object.isFrozen(kotlinPolicy?.policy.model_fallback_ladder)).toBe(true);
      expect(Object.isFrozen(kotlinPolicy?.kind === 'custom' ? kotlinPolicy.resources : undefined)).toBe(true);
    });

    // Covers: S1.2
    it('keeps path-less custom declarations without a paths trigger', () => {
      const resolved = resolveBuildReviewConfig({
        build_review: {
          custom_rubrics: {
            kotlinPolicy: {
              skill: 'kotlin-review',
              question: 'Does this change preserve Kotlin API compatibility?',
              enabled: true,
            },
          },
        },
      } as HarnessConfig);

      const kotlinPolicy = resolved.catalog.find(({ id }) => id === 'kotlinPolicy');

      expect(kotlinPolicy).not.toHaveProperty('paths');
    });

    it('omits disabled custom declarations and every rubric when the public gate is disabled', () => {
      const disabledCustom = resolveBuildReviewConfig({
        build_review: {
          rubrics: { testQuality: { enabled: true } },
          custom_rubrics: {
            kotlinPolicy: {
              skill: 'kotlin-review',
              question: 'Does this change preserve Kotlin API compatibility?',
            },
          },
        },
      } as HarnessConfig) as ReturnType<typeof resolveBuildReviewConfig> & {
        catalog: readonly { id: string }[];
      };
      const disabledGate = resolveBuildReviewConfig({
        build_review: {
          enabled: false,
          rubrics: { testQuality: { enabled: true } },
          custom_rubrics: {
            kotlinPolicy: {
              skill: 'kotlin-review',
              question: 'Does this change preserve Kotlin API compatibility?',
              enabled: true,
            },
          },
        },
      } as HarnessConfig) as ReturnType<typeof resolveBuildReviewConfig> & {
        catalog: readonly { id: string }[];
      };

      expect(disabledCustom.catalog.map(({ id }) => id)).toEqual(['testQuality', 'security', 'implementationQuality']);
      expect(disabledGate.catalog).toEqual([]);
    });

    it('keeps disabled custom declarations out of the catalog and does not call coordinator hooks when the public gate is disabled', async () => {
      const disabledCustom = resolveBuildReviewConfig({
        build_review: {
          custom_rubrics: {
            kotlinPolicy: {
              skill: 'kotlin-review',
              question: 'Does this change preserve Kotlin API compatibility?',
              enabled: false,
            },
          },
        },
      } as HarnessConfig) as ReturnType<typeof resolveBuildReviewConfig> & {
        catalog: readonly EffectiveReviewCatalogMember[];
      };
      const disabledGate = resolveBuildReviewConfig({
        build_review: {
          enabled: false,
          custom_rubrics: {
            kotlinPolicy: {
              skill: 'kotlin-review',
              question: 'Does this change preserve Kotlin API compatibility?',
              enabled: true,
            },
          },
        },
      } as HarnessConfig) as ReturnType<typeof resolveBuildReviewConfig> & {
        catalog: readonly EffectiveReviewCatalogMember[];
      };

      expect(disabledCustom.catalog.map(({ id }) => id)).toEqual(['security', 'implementationQuality']);
      expect(disabledGate.catalog).toEqual([]);

      const preflight = vi.fn(async () => {
        throw new Error('preflight must not run');
      });
      const readCache = vi.fn(async () => {
        throw new Error('cache read must not run');
      });
      const dispatchModel = vi.fn(async () => {
        throw new Error('judge must not run');
      });
      const writeArtifact = vi.fn(async () => {
        throw new Error('artifact write must not run');
      });
      const writeCache = vi.fn(async () => {
        throw new Error('cache write must not run');
      });
      const input = {
        config: disabledGate,
        inputs: { sourceSnapshot: {} } as BuildReviewFrozenInputs,
        lapId: 'task-1-disabled-gate' as never,
        preflight,
        engineIdentity: { engineStamp: 'task-1', skillDigests: {} },
        readCache,
        dispatchModel,
        writeArtifact,
        writeCache,
      } satisfies BuildReviewCoordinationInput;

      await expect(coordinateBuildReviewRubrics(input)).resolves.toEqual({ kind: 'gate-disabled' });
      expect(preflight).not.toHaveBeenCalled();
      expect(readCache).not.toHaveBeenCalled();
      expect(dispatchModel).not.toHaveBeenCalled();
      expect(writeArtifact).not.toHaveBeenCalled();
      expect(writeCache).not.toHaveBeenCalled();
    });
  });

  describe('Claude policy and provider-neutral defaults', () => {
    it('has Claude model/effort and provider-neutral retries/review for every registry step', async () => {
      const { ALL_STEPS } = await import('../../src/engine/steps.js');
      for (const s of ALL_STEPS) {
        expect(CLAUDE_MODEL_POLICY.stepModels[s.name]).toBeDefined();
        expect(CLAUDE_MODEL_POLICY.stepEfforts[s.name]).toBeDefined();
        expect(DEFAULT_STEP_RETRIES[s.name]).toBeDefined();
        expect(DEFAULT_STEP_REVIEW[s.name]).toBeDefined();
      }
    });

    it('reasoning-heavy steps get high+ effort', () => {
      expect(CLAUDE_MODEL_POLICY.stepEfforts.prd).toBe('high');
      expect(CLAUDE_MODEL_POLICY.stepEfforts.plan).toBe('high');
      expect(CLAUDE_MODEL_POLICY.stepEfforts.architecture_review).toBe('high');
      expect(CLAUDE_MODEL_POLICY.stepEfforts.assess).toBe('high');
    });

    it('mechanical steps get low effort while orchestration retains its policy effort', () => {
      expect(CLAUDE_MODEL_POLICY.stepEfforts.bootstrap).toBe('low');
      expect(CLAUDE_MODEL_POLICY.stepEfforts.memory).toBe('low');
      expect(CLAUDE_MODEL_POLICY.stepEfforts.worktree).toBe('low');
      expect(CLAUDE_MODEL_POLICY.stepEfforts.finish).toBe('medium');
      expect(CLAUDE_MODEL_POLICY.stepEfforts.build).toBe('medium');
      expect(CLAUDE_MODEL_POLICY.stepEfforts.test_suite).toBe('low');
    });

    it('recovery steps use their approved provider-policy defaults', () => {
      expect(CLAUDE_MODEL_POLICY.stepModels.rebase).toBe('opus');
      expect(CLAUDE_MODEL_POLICY.stepEfforts.rebase).toBe('high');
      expect(CLAUDE_MODEL_POLICY.stepModels.remediate).toBe('opus');
      expect(CLAUDE_MODEL_POLICY.stepEfforts.remediate).toBe('medium');
    });

    it('review modes match the per-step design', () => {
      expect(DEFAULT_STEP_REVIEW.conflict_check).toBe('conditional');
      expect(DEFAULT_STEP_REVIEW.architecture_review).toBe('conditional');
      expect(DEFAULT_STEP_REVIEW.architecture_diagram).toBe('auto');
      expect(DEFAULT_STEP_REVIEW.acceptance_specs).toBe('auto');
      expect(DEFAULT_STEP_REVIEW.build).toBe('auto');
      expect(DEFAULT_STEP_REVIEW.test_suite).toBe('auto');
      expect(DEFAULT_STEP_REVIEW.prd).toBe('manual');
    });

    it('retry budgets scale with step criticality', () => {
      // #188 retry-as-escalation: deep steps dropped 5 → 3 (a retry now escalates
      // instead of repeating an identical attempt). Floored at 3 so the
      // attempt-3 model-bump rung stays reachable.
      expect(DEFAULT_STEP_RETRIES.prd).toBe(3);
      expect(DEFAULT_STEP_RETRIES.plan).toBe(3);
      expect(DEFAULT_STEP_RETRIES.build).toBe(3);
      expect(DEFAULT_STEP_RETRIES.explore).toBe(3);
      // architecture_review is out of #188 scope — stays at 5.
      expect(DEFAULT_STEP_RETRIES.architecture_review).toBe(5);
      // FINISH executes one deterministic publication transition per attempt:
      // establish PR, shipped record, prose judgment, ready PR, outcome record,
      // then a final authoritative observation.
      expect(DEFAULT_STEP_RETRIES.finish).toBeGreaterThanOrEqual(6);
      expect(DEFAULT_STEP_RETRIES.bootstrap).toBe(1);
      expect(DEFAULT_STEP_RETRIES.test_suite).toBe(1);
    });

    it('fallbacks are sensible', () => {
      expect(FALLBACK_MODEL).toBe('sonnet');
      expect(FALLBACK_EFFORT).toBe('medium');
      expect(FALLBACK_RETRIES).toBe(3);
      expect(FALLBACK_REVIEW).toBe('manual');
    });
  });

  describe('phaseForStep', () => {
    it('returns the registered phase', () => {
      expect(phaseForStep('explore')).toBe('DECIDE');
      expect(phaseForStep('build')).toBe('BUILD');
      expect(phaseForStep('finish')).toBe('SHIP');
    });

    it('throws on unknown step', () => {
      expect(() => phaseForStep('nonexistent' as never)).toThrow(/Unknown step/);
    });

    it('resolves out-of-band steps absent from the linear sequence', () => {
      // `remediate` is dispatched only when a prd_audit blocks; it is not in
      // ALL_STEPS but must still resolve a phase (regression: it threw
      // "Unknown step: remediate", which the daemon turned into a HALT).
      expect(phaseForStep('remediate')).toBe('SHIP');
    });
  });

  describe('resolveStepConfig — no config', () => {
    it('returns Claude policy values and provider-neutral retry/review defaults', () => {
      const r = resolveStepConfig('prd', 'DECIDE', CLAUDE_MODEL_POLICY);
      expect(r.model).toBe(CLAUDE_MODEL_POLICY.stepModels.prd);
      expect(r.effort).toBe(CLAUDE_MODEL_POLICY.stepEfforts.prd);
      expect(r.max_retries).toBe(DEFAULT_STEP_RETRIES.prd);
      expect(r.review).toBe(DEFAULT_STEP_REVIEW.prd);
      expect(r.disabled).toBe(false);
    });

    it('resolves the complete Claude policy matrix without user config', () => {
      const steps = [
        ['bootstrap', 'UNDERSTAND'],
        ['memory', 'UNDERSTAND'],
        ['assess', 'UNDERSTAND'],
        ['explore', 'DECIDE'],
        ['prd', 'DECIDE'],
        ['complexity', 'DECIDE'],
        ['stories', 'DECIDE'],
        ['conflict_check', 'DECIDE'],
        ['plan', 'DECIDE'],
        ['architecture_diagram', 'DECIDE'],
        ['architecture_review', 'DECIDE'],
        ['worktree', 'SETUP'],
        ['acceptance_specs', 'BUILD'],
        ['build', 'BUILD'],
        ['build_review', 'BUILD'],
        ['test_suite', 'BUILD'],
        ['manual_test', 'SHIP'],
        ['prd_audit', 'SHIP'],
        ['architecture_review_as_built', 'SHIP'],
        ['rebase', 'SHIP'],
        ['finish', 'SHIP'],
        ['remediate', 'SHIP'],
        ['attribution_verify', 'SHIP'],
      ] as const;

      expect(
        steps.map(([step, phase]) => {
          const { model, effort } = resolveStepConfig(step, phase, CLAUDE_MODEL_POLICY);
          return { step, model, effort };
        }),
      ).toEqual([
        { step: 'bootstrap', model: 'sonnet', effort: 'low' },
        { step: 'memory', model: 'haiku', effort: 'low' },
        { step: 'assess', model: 'sonnet', effort: 'high' },
        { step: 'explore', model: 'opus', effort: 'high' },
        { step: 'prd', model: 'opus', effort: 'high' },
        { step: 'complexity', model: 'sonnet', effort: 'low' },
        { step: 'stories', model: 'sonnet', effort: 'medium' },
        { step: 'conflict_check', model: 'opus', effort: 'medium' },
        { step: 'plan', model: 'opus', effort: 'high' },
        { step: 'architecture_diagram', model: 'sonnet', effort: 'medium' },
        { step: 'architecture_review', model: 'opus', effort: 'high' },
        { step: 'worktree', model: 'haiku', effort: 'low' },
        { step: 'acceptance_specs', model: 'opus', effort: 'medium' },
        { step: 'build', model: 'sonnet', effort: 'medium' },
        { step: 'build_review', model: 'opus', effort: 'high' },
        { step: 'test_suite', model: 'sonnet', effort: 'low' },
        { step: 'manual_test', model: 'sonnet', effort: 'medium' },
        { step: 'prd_audit', model: 'opus', effort: 'high' },
        { step: 'architecture_review_as_built', model: 'opus', effort: 'high' },
        { step: 'rebase', model: 'opus', effort: 'high' },
        { step: 'finish', model: 'sonnet', effort: 'medium' },
        { step: 'remediate', model: 'opus', effort: 'medium' },
        { step: 'attribution_verify', model: 'opus', effort: 'high' },
      ]);
    });

    it('resolves the native test_suite gate to one auto-reviewed non-disableable attempt', () => {
      expect(resolveStepConfig('test_suite', 'BUILD', CLAUDE_MODEL_POLICY)).toEqual({
        step: 'test_suite',
        model: 'sonnet',
        effort: 'low',
        max_retries: 1,
        review: 'auto',
        skill: undefined,
        hooks: { before: undefined, after: undefined },
        disabled: false,
        escalate: true,
      });
    });
  });

  describe('resolveStepConfig — neutral/native split characterization', () => {
    it('resolves retry, review, skill, hooks, disable, model, effort, and escalation together', () => {
      const config: HarnessConfig = {
        defaults: {
          model: 'haiku',
          effort: 'low',
          max_retries: 1,
          escalate: false,
        },
        phases: {
          DECIDE: {
            model: 'sonnet',
            effort: 'medium',
            max_retries: 2,
            escalate: false,
          },
        },
        steps: {
          plan: {
            model: 'opus',
            effort: 'high',
            max_retries: 3,
            escalate: true,
            skill: '.ai-conductor/skills/custom-plan/SKILL.md',
            hooks: { before: 'before-plan.sh', after: 'after-plan.sh' },
            disable: true,
            by_tier: {
              L: { model: 'fable', effort: 'xhigh', max_retries: 4 },
            },
          },
        },
      };

      expect(resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, config, { tier: 'L' })).toEqual({
        step: 'plan',
        model: 'fable',
        effort: 'xhigh',
        max_retries: 4,
        review: 'manual',
        skill: '.ai-conductor/skills/custom-plan/SKILL.md',
        hooks: { before: 'before-plan.sh', after: 'after-plan.sh' },
        disabled: true,
        escalate: true,
      });
    });

    it('exposes the characterized fields through separate neutral and native seams', () => {
      const config: HarnessConfig = {
        defaults: { max_retries: 2, escalate: false },
        steps: {
          plan: {
            model: 'opus',
            effort: 'xhigh',
            max_retries: 4,
            skill: 'custom-plan/SKILL.md',
            hooks: { before: 'before.sh', after: 'after.sh' },
            disable: true,
            escalate: true,
          },
        },
      };

      expect({
        neutral: resolveProviderNeutralStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, config),
        native: resolveProviderNativeStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, config),
      }).toEqual({
        neutral: {
          step: 'plan',
          max_retries: 4,
          review: 'manual',
          skill: 'custom-plan/SKILL.md',
          hooks: { before: 'before.sh', after: 'after.sh' },
          disabled: true,
          escalate: true,
        },
        native: {
          model: 'opus',
          effort: 'xhigh',
        },
      });
    });
  });

  describe('resolveStepConfig — precedence', () => {
    it('defaults block overrides the Claude policy step value', () => {
      // `review` is deliberately NOT a member of DefaultsConfig: resolveStepConfig
      // fixes it per step from DEFAULT_STEP_REVIEW, because it is a property of the
      // step's skill contract rather than a tuning knob. This block used to pass
      // `review: 'auto'` here and assert it took effect, which only looked correct
      // because bootstrap's step-fixed review is already 'auto'. The assertion is
      // kept, but as what it genuinely proves: defaults cannot move `review`.
      const config: HarnessConfig = {
        defaults: { effort: 'max', max_retries: 10 },
      };
      const r = resolveStepConfig('bootstrap', 'UNDERSTAND', CLAUDE_MODEL_POLICY, config);
      expect(r.effort).toBe('max');
      expect(r.max_retries).toBe(10);
      expect(r.review).toBe('auto'); // step-fixed, unaffected by the defaults block
    });

    it('phase overrides defaults', () => {
      const config: HarnessConfig = {
        defaults: { effort: 'low' },
        phases: { UNDERSTAND: { effort: 'high' } },
      };
      expect(resolveStepConfig('bootstrap', 'UNDERSTAND', CLAUDE_MODEL_POLICY, config).effort).toBe('high');
    });

    it('step overrides phase and defaults', () => {
      const config: HarnessConfig = {
        defaults: { effort: 'low' },
        phases: { UNDERSTAND: { effort: 'medium' } },
        steps: { bootstrap: { effort: 'xhigh' } },
      };
      expect(resolveStepConfig('bootstrap', 'UNDERSTAND', CLAUDE_MODEL_POLICY, config).effort).toBe('xhigh');
    });

    it('CLI model override beats everything', () => {
      const config: HarnessConfig = {
        steps: { prd: { model: 'opus' } },
      };
      const r = resolveStepConfig('prd', 'DECIDE', CLAUDE_MODEL_POLICY, config, {
        modelCliOverride: 'haiku',
      });
      expect(r.model).toBe('haiku');
    });

    it('CLI effort override beats everything', () => {
      const config: HarnessConfig = {
        defaults: { effort: 'high' },
        steps: { prd: { effort: 'xhigh' } },
      };
      const r = resolveStepConfig('prd', 'DECIDE', CLAUDE_MODEL_POLICY, config, {
        effortCliOverride: 'low',
      });
      expect(r.effort).toBe('low');
    });

    it('user step.model overrides fable default on rebase', () => {
      const config: HarnessConfig = {
        steps: { rebase: { model: 'opus' } },
      };
      const r = resolveStepConfig('rebase', 'SHIP', CLAUDE_MODEL_POLICY, config);
      expect(r.model).toBe('opus');
    });

    it('user config override beats fable default for explore', () => {
      // Regression: explore defaults to 'fable', but user config
      // steps.explore.model should override it
      const config: HarnessConfig = {
        steps: { explore: { model: 'sonnet' } },
      };
      const r = resolveStepConfig('explore', 'DECIDE', CLAUDE_MODEL_POLICY, config);
      expect(r.model).toBe('sonnet');
    });

    it('user config override beats fable default for prd', () => {
      // Regression: prd defaults to 'fable', but user config
      // steps.prd.model should override it
      const config: HarnessConfig = {
        steps: { prd: { model: 'opus' } },
      };
      const r = resolveStepConfig('prd', 'DECIDE', CLAUDE_MODEL_POLICY, config);
      expect(r.model).toBe('opus');
    });

    it('user config override beats fable default for architecture_review', () => {
      // Regression: architecture_review defaults to 'fable', but user config
      // steps.architecture_review.model should override it
      const config: HarnessConfig = {
        steps: { architecture_review: { model: 'sonnet' } },
      };
      const r = resolveStepConfig('architecture_review', 'DECIDE', CLAUDE_MODEL_POLICY, config);
      expect(r.model).toBe('sonnet');
    });
  });

  describe('resolveStepConfig — by_tier', () => {
    it('step.by_tier[tier] beats step config when tier matches', () => {
      const config: HarnessConfig = {
        steps: {
          plan: {
            effort: 'medium',
            by_tier: {
              L: { effort: 'xhigh' },
            },
          },
        },
      };
      const r = resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, config, { tier: 'L' });
      expect(r.effort).toBe('xhigh');
    });

    it('step.by_tier[tier] is ignored when tier is different', () => {
      const config: HarnessConfig = {
        steps: {
          plan: {
            effort: 'medium',
            by_tier: { L: { effort: 'xhigh' } },
          },
        },
      };
      const r = resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, config, { tier: 'S' });
      expect(r.effort).toBe('medium');
    });

    it('Claude policy tier overrides apply when no user config', () => {
      // CLAUDE_MODEL_POLICY.stepTierOverrides.plan.S → effort: medium, max_retries: 3
      const rS = resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, undefined, { tier: 'S' });
      expect(rS.effort).toBe('medium');
      expect(rS.max_retries).toBe(3);
      // CLAUDE_MODEL_POLICY.stepTierOverrides.plan.L → effort: xhigh, model: opus
      const rL = resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, undefined, { tier: 'L' });
      expect(rL.effort).toBe('xhigh');
      expect(rL.model).toBe('opus');
    });

    it('conflict_check uses opus at every tier', () => {
      expect(resolveStepConfig('conflict_check', 'DECIDE', CLAUDE_MODEL_POLICY, undefined, { tier: 'S' }).model).toBe(
        'opus',
      );
      expect(resolveStepConfig('conflict_check', 'DECIDE', CLAUDE_MODEL_POLICY, undefined, { tier: 'M' }).model).toBe(
        'opus',
      );
      expect(resolveStepConfig('conflict_check', 'DECIDE', CLAUDE_MODEL_POLICY, undefined, { tier: 'L' }).model).toBe(
        'opus',
      );
    });

    it('pins coherence_check to the deepest provider model only at L tier', () => {
      const claudePolicy = providerDescriptor('claude').modelPolicy;
      const codexPolicy = providerDescriptor('codex').modelPolicy;

      expect(resolveStepConfig('coherence_check', 'DECIDE', claudePolicy, undefined, { tier: 'L' })).toMatchObject({
        model: 'opus',
        effort: 'medium',
      });
      expect(resolveStepConfig('coherence_check', 'DECIDE', codexPolicy, undefined, { tier: 'L' })).toMatchObject({
        model: 'gpt-5.6-sol',
        effort: 'medium',
      });

      for (const [policy, model] of [
        [claudePolicy, 'sonnet'],
        [codexPolicy, 'gpt-5.6-terra'],
      ] as const) {
        expect(resolveStepConfig('coherence_check', 'DECIDE', policy, undefined, { tier: 'M' })).toMatchObject({
          model,
          effort: 'medium',
        });
        expect(resolveStepConfig('coherence_check', 'DECIDE', policy, undefined, { tier: 'S' })).toMatchObject({
          model,
          effort: 'medium',
        });
        expect(resolveStepConfig('coherence_check', 'DECIDE', policy)).toMatchObject({ model, effort: 'medium' });
      }
    });

    it('lets operator coherence_check configuration override the L-tier policy pin', () => {
      const config: HarnessConfig = {
        steps: { coherence_check: { model: 'sonnet' } },
      };

      expect(
        resolveStepConfig('coherence_check', 'DECIDE', providerDescriptor('claude').modelPolicy, config, { tier: 'L' }),
      ).toMatchObject({ model: 'sonnet', effort: 'medium' });
    });

    it('front-of-funnel discovery steps use reasoning-capable defaults', () => {
      // Under-modeling here cascades into everything downstream.
      expect(resolveStepConfig('explore', 'DECIDE', CLAUDE_MODEL_POLICY).model).toBe('opus');
      expect(resolveStepConfig('explore', 'DECIDE', CLAUDE_MODEL_POLICY).effort).toBe('high');
      expect(resolveStepConfig('prd', 'DECIDE', CLAUDE_MODEL_POLICY).model).toBe('opus');
      expect(resolveStepConfig('prd', 'DECIDE', CLAUDE_MODEL_POLICY).effort).toBe('high');
      expect(resolveStepConfig('architecture_review', 'DECIDE', CLAUDE_MODEL_POLICY).model).toBe('opus');
      expect(resolveStepConfig('architecture_review', 'DECIDE', CLAUDE_MODEL_POLICY).effort).toBe('high');
      expect(resolveStepConfig('architecture_review_as_built', 'DECIDE', CLAUDE_MODEL_POLICY).model).toBe('opus');
      expect(resolveStepConfig('complexity', 'DECIDE', CLAUDE_MODEL_POLICY).model).toBe('sonnet');
      expect(resolveStepConfig('bootstrap', 'UNDERSTAND', CLAUDE_MODEL_POLICY).model).toBe('sonnet');
    });

    it('user step.by_tier beats Claude policy tier override', () => {
      const config: HarnessConfig = {
        steps: { plan: { by_tier: { L: { effort: 'max' } } } },
      };
      const r = resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, config, { tier: 'L' });
      expect(r.effort).toBe('max'); // user's by_tier, not policy xhigh
    });

    it('stories Claude policy tier overrides — S→low, L→high', () => {
      const rS = resolveStepConfig('stories', 'DECIDE', CLAUDE_MODEL_POLICY, undefined, { tier: 'S' });
      expect(rS.effort).toBe('low');
      const rL = resolveStepConfig('stories', 'DECIDE', CLAUDE_MODEL_POLICY, undefined, { tier: 'L' });
      expect(rL.effort).toBe('high');
    });

    it('explore and build S-tier overrides — explore low effort, build max_retries 3', () => {
      const rExplore = resolveStepConfig('explore', 'DECIDE', CLAUDE_MODEL_POLICY, undefined, { tier: 'S' });
      expect(rExplore.effort).toBe('low');
      const rBuild = resolveStepConfig('build', 'BUILD', CLAUDE_MODEL_POLICY, undefined, { tier: 'S' });
      expect(rBuild.max_retries).toBe(3);
    });

    it('explore/build S-tier rows carry no M/L keys — M/L resolution unchanged', () => {
      // Guard: CLAUDE_MODEL_POLICY.stepTierOverrides.explore and .build only define an
      // S row. M and L tiers must fall through to the untouched base config.
      const rExploreM = resolveStepConfig('explore', 'DECIDE', CLAUDE_MODEL_POLICY, undefined, { tier: 'M' });
      expect(rExploreM.effort).toBe('high');
      const rExploreL = resolveStepConfig('explore', 'DECIDE', CLAUDE_MODEL_POLICY, undefined, { tier: 'L' });
      expect(rExploreL.effort).toBe('high');

      const rBuildL = resolveStepConfig('build', 'BUILD', CLAUDE_MODEL_POLICY, undefined, { tier: 'L' });
      expect(rBuildL.max_retries).toBe(3); // provider-neutral base retry budget, not an override
    });

    // adr-2026-07-05-retry-as-escalation-ladder, Decision 4: any provider-policy
    // S-tier max_retries floor is >= 3 — S-tier is the cheapest/fastest lane,
    // so it must not silently get fewer retry attempts than the ladder assumes.
    // This is an invariant-locking test (#188): no production change expected,
    // it pins the floor so a future edit can't quietly regress it.
    it('every Claude policy S-tier max_retries override is >= 3', () => {
      for (const [, tiers] of Object.entries(CLAUDE_MODEL_POLICY.stepTierOverrides)) {
        const sRow = tiers?.S;
        if (sRow && sRow.max_retries !== undefined) {
          expect(sRow.max_retries).toBeGreaterThanOrEqual(3);
        }
      }
    });

    it('plan.S and build.S max_retries are pinned at exactly 3', () => {
      expect(CLAUDE_MODEL_POLICY.stepTierOverrides.plan?.S?.max_retries).toBe(3);
      expect(CLAUDE_MODEL_POLICY.stepTierOverrides.build?.S?.max_retries).toBe(3);
    });
  });

  describe('resolveStepConfig — provider-aware model and effort precedence boundaries', () => {
    const policies = [
      {
        name: 'Codex',
        policy: CODEX_MODEL_POLICY,
        opaqueModel: 'sonnet',
        conflictingModel: 'gpt-5.6-sol',
      },
      {
        name: 'Claude',
        policy: CLAUDE_MODEL_POLICY,
        opaqueModel: 'gpt-5.6-sol',
        conflictingModel: 'sonnet',
      },
    ] as const;

    const modelCases = policies.flatMap(({ name, policy, opaqueModel, conflictingModel }) => [
      {
        name: `${name}: CLI model beats step tier model`,
        policy,
        expected: opaqueModel,
        config: { steps: { plan: { by_tier: { L: { model: conflictingModel } } } } } as HarnessConfig,
        options: { tier: 'L' as const, modelCliOverride: opaqueModel },
      },
      {
        name: `${name}: step tier model beats step model`,
        policy,
        expected: opaqueModel,
        config: {
          steps: { plan: { model: conflictingModel, by_tier: { L: { model: opaqueModel } } } },
        } as HarnessConfig,
        options: { tier: 'L' as const },
      },
      {
        name: `${name}: step model beats phase tier model`,
        policy,
        expected: opaqueModel,
        config: {
          steps: { plan: { model: opaqueModel } },
          phases: { DECIDE: { by_tier: { L: { model: conflictingModel } } } },
        } as HarnessConfig,
        options: { tier: 'L' as const },
      },
      {
        name: `${name}: phase tier model beats phase model`,
        policy,
        expected: opaqueModel,
        config: {
          phases: { DECIDE: { model: conflictingModel, by_tier: { L: { model: opaqueModel } } } },
        } as HarnessConfig,
        options: { tier: 'L' as const },
      },
      {
        name: `${name}: phase model beats defaults model`,
        policy,
        expected: opaqueModel,
        config: {
          defaults: { model: conflictingModel },
          phases: { DECIDE: { model: opaqueModel } },
        } as HarnessConfig,
        options: { tier: 'L' as const },
      },
      {
        name: `${name}: defaults model beats policy tier model`,
        policy,
        expected: opaqueModel,
        config: { defaults: { model: opaqueModel } } as HarnessConfig,
        options: { tier: 'L' as const },
      },
      {
        name: `${name}: policy tier model beats policy base model`,
        policy,
        expected: policy.stepTierOverrides.plan?.L?.model,
        config: undefined,
        options: { tier: 'L' as const },
      },
    ]);

    it.each(modelCases)('$name', ({ policy, expected, config, options }) => {
      expect(resolveStepConfig('plan', 'DECIDE', policy, config, options).model).toBe(expected);
    });

    const effortCases = policies.flatMap(({ name, policy }) => [
      {
        name: `${name}: CLI effort beats step tier effort`,
        policy,
        expected: 'max',
        config: { steps: { plan: { by_tier: { L: { effort: 'low' } } } } } as HarnessConfig,
        options: { tier: 'L' as const, effortCliOverride: 'max' as const },
      },
      {
        name: `${name}: step tier effort beats step effort`,
        policy,
        expected: 'max',
        config: {
          steps: { plan: { effort: 'low', by_tier: { L: { effort: 'max' } } } },
        } as HarnessConfig,
        options: { tier: 'L' as const },
      },
      {
        name: `${name}: step effort beats phase tier effort`,
        policy,
        expected: 'max',
        config: {
          steps: { plan: { effort: 'max' } },
          phases: { DECIDE: { by_tier: { L: { effort: 'low' } } } },
        } as HarnessConfig,
        options: { tier: 'L' as const },
      },
      {
        name: `${name}: phase tier effort beats phase effort`,
        policy,
        expected: 'max',
        config: {
          phases: { DECIDE: { effort: 'low', by_tier: { L: { effort: 'max' } } } },
        } as HarnessConfig,
        options: { tier: 'L' as const },
      },
      {
        name: `${name}: phase effort beats defaults effort`,
        policy,
        expected: 'max',
        config: {
          defaults: { effort: 'low' },
          phases: { DECIDE: { effort: 'max' } },
        } as HarnessConfig,
        options: { tier: 'L' as const },
      },
      {
        name: `${name}: defaults effort beats policy tier effort`,
        policy,
        expected: 'low',
        config: { defaults: { effort: 'low' } } as HarnessConfig,
        options: { tier: 'L' as const },
      },
      {
        name: `${name}: policy tier effort beats policy base effort`,
        policy,
        expected: policy.stepTierOverrides.plan?.L?.effort,
        config: undefined,
        options: { tier: 'L' as const },
      },
    ]);

    it.each(effortCases)('$name', ({ policy, expected, config, options }) => {
      expect(resolveStepConfig('plan', 'DECIDE', policy, config, options).effort).toBe(expected);
    });
  });

  describe('resolveStepConfig — S-tier review-step disabled invariant (Task: T6)', () => {
    // Invariant-locking test: build_review and manual_test must remain
    // enabled (disabled === false) at S tier — they are part of the
    // evidence-gate core and must never be silently disabled by tier
    // resolution. No production change expected.
    it('build_review is not disabled at S tier', () => {
      const r = resolveStepConfig('build_review', 'BUILD', CLAUDE_MODEL_POLICY, undefined, { tier: 'S' });
      expect(r.disabled).toBe(false);
    });

    it('manual_test is not disabled at S tier', () => {
      const r = resolveStepConfig('manual_test', 'SHIP', CLAUDE_MODEL_POLICY, undefined, { tier: 'S' });
      expect(r.disabled).toBe(false);
    });
  });

  describe('resolveStepConfig — skill / hooks / disable passthrough', () => {
    it('skill, hooks, disable pass through from step config', () => {
      const config: HarnessConfig = {
        steps: {
          build: {
            disable: true,
            skill: '.harness/skills/build/SKILL.md',
            hooks: { before: 'pre.sh', after: 'post.sh' },
          },
        },
      };
      const r = resolveStepConfig('build', 'BUILD', CLAUDE_MODEL_POLICY, config);
      expect(r.skill).toBe('.harness/skills/build/SKILL.md');
      expect(r.hooks).toEqual({ before: 'pre.sh', after: 'post.sh' });
      expect(r.disabled).toBe(true);
    });
  });

  describe('resolveStepConfig — collateral-drift guard on untouched steps', () => {
    it('finish stays sonnet/medium; build runs on sonnet at medium effort', () => {
      // Regression guard: verify that changes to recovery/failure-response steps
      // (rebase, remediate) do not inadvertently affect unrelated steps.
      // finish sits on its sonnet/medium baseline (bumped haiku→sonnet: the finish
      // SKILL.md is a long procedural contract with multi-branch STOP gates, inline
      // push/PR sequencing, and a mandatory conduct-ts finish-record call).
      const rFinish = resolveStepConfig('finish', 'SHIP', CLAUDE_MODEL_POLICY);
      expect(rFinish.model).toBe('sonnet');
      expect(rFinish.effort).toBe('medium');

      // build was intentionally bumped haiku→sonnet: it launches the code-
      // authoring implementation session, so it needs a capable model. Effort
      // is medium for reliable code authoring.
      const rBuild = resolveStepConfig('build', 'BUILD', CLAUDE_MODEL_POLICY);
      expect(rBuild.model).toBe('sonnet');
      expect(rBuild.effort).toBe('medium');
    });
  });

  describe('resolveStepConfig — BUILD-step models (regression guard)', () => {
    it('BUILD steps did not drift after DECIDE→fable migration', () => {
      // Regression: Task 2 changed DECIDE-step defaults (explore/prd/architecture_review→fable).
      // This test verifies BUILD-step models remain at their expected values:
      // - build (code-authoring implementation session) → sonnet (bumped from haiku)
      // - acceptance_specs (test generation) → opus
      // - stories (feature tasks) → sonnet
      expect(resolveStepConfig('build', 'BUILD', CLAUDE_MODEL_POLICY).model).toBe('sonnet');
      expect(resolveStepConfig('acceptance_specs', 'BUILD', CLAUDE_MODEL_POLICY).model).toBe('opus');
      expect(resolveStepConfig('stories', 'DECIDE', CLAUDE_MODEL_POLICY).model).toBe('sonnet');
    });
  });

  describe('resolveSelfHostConfig — build_auth defaults', () => {
    it('absent block → buildAuthMode: daemon-token, buildAuthTokenPath: ~/.ai-conductor/build-auth', async () => {
      const { resolveSelfHostConfig } = await import('../../src/engine/resolved-config.js');
      const os = await import('os');
      const config: HarnessConfig = {
        harness_self_host: {},
      };
      const result = resolveSelfHostConfig(config);
      expect(result.buildAuthMode).toBe('daemon-token');
      expect(result.buildAuthTokenPath).toBe(`${os.homedir()}/.ai-conductor/build-auth`);
    });

    it('explicit api-key mode is honored', async () => {
      const { resolveSelfHostConfig } = await import('../../src/engine/resolved-config.js');
      const config: HarnessConfig = {
        harness_self_host: {
          build_auth: {
            mode: 'api-key',
          },
        },
      };
      const result = resolveSelfHostConfig(config);
      expect(result.buildAuthMode).toBe('api-key');
    });

    it('custom token_path is honored', async () => {
      const { resolveSelfHostConfig } = await import('../../src/engine/resolved-config.js');
      const config: HarnessConfig = {
        harness_self_host: {
          build_auth: {
            token_path: '/custom/path/to/token',
          },
        },
      };
      const result = resolveSelfHostConfig(config);
      expect(result.buildAuthTokenPath).toBe('/custom/path/to/token');
    });

    it('~ in token_path is expanded to home directory', async () => {
      const { resolveSelfHostConfig } = await import('../../src/engine/resolved-config.js');
      const os = await import('os');
      const config: HarnessConfig = {
        harness_self_host: {
          build_auth: {
            token_path: '~/.secrets/build-token',
          },
        },
      };
      const result = resolveSelfHostConfig(config);
      expect(result.buildAuthTokenPath).toBe(`${os.homedir()}/.secrets/build-token`);
    });

    it('blank token_path defaults to ~/.ai-conductor/build-auth', async () => {
      const { resolveSelfHostConfig } = await import('../../src/engine/resolved-config.js');
      const os = await import('os');
      const config: HarnessConfig = {
        harness_self_host: {
          build_auth: {
            token_path: '',
          },
        },
      };
      const result = resolveSelfHostConfig(config);
      expect(result.buildAuthTokenPath).toBe(`${os.homedir()}/.ai-conductor/build-auth`);
    });

    it('whitespace-only token_path defaults to ~/.ai-conductor/build-auth', async () => {
      const { resolveSelfHostConfig } = await import('../../src/engine/resolved-config.js');
      const os = await import('os');
      const config: HarnessConfig = {
        harness_self_host: {
          build_auth: {
            token_path: '   \t\n  ',
          },
        },
      };
      const result = resolveSelfHostConfig(config);
      expect(result.buildAuthTokenPath).toBe(`${os.homedir()}/.ai-conductor/build-auth`);
    });

    it('happy path: explicit daemon-token with custom path', async () => {
      const { resolveSelfHostConfig } = await import('../../src/engine/resolved-config.js');
      const config: HarnessConfig = {
        harness_self_host: {
          build_auth: {
            mode: 'daemon-token',
            token_path: '/etc/daemon/token',
          },
        },
      };
      const result = resolveSelfHostConfig(config);
      expect(result.buildAuthMode).toBe('daemon-token');
      expect(result.buildAuthTokenPath).toBe('/etc/daemon/token');
    });
  });

  describe('resolveSelfHostConfig — live containment', () => {
    it.each([
      { name: 'no config is supplied', config: undefined, expected: true },
      {
        name: 'the explicit opt-out is supplied',
        config: { harness_self_host: { live_containment: false } } as unknown as HarnessConfig,
        expected: false,
      },
      {
        name: 'a non-boolean value is supplied',
        config: { harness_self_host: { live_containment: 'false' } } as unknown as HarnessConfig,
        expected: true,
      },
    ])('defaults safely when $name', async ({ config, expected }) => {
      const { resolveSelfHostConfig } = await import('../../src/engine/resolved-config.js');

      expect(resolveSelfHostConfig(config).liveContainment).toBe(expected);
    });
  });

  // #188 retry-as-escalation: the `escalate` knob resolves through the same
  // step → phase → defaults precedence as the other tuning knobs.
  describe('escalate resolution (#188)', () => {
    it('defaults to true when unset everywhere', () => {
      expect(resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, undefined).escalate).toBe(true);
      expect(resolveStepConfig('build', 'BUILD', CLAUDE_MODEL_POLICY, {}).escalate).toBe(true);
    });

    it('step-level escalate:false wins', () => {
      const config: HarnessConfig = { steps: { plan: { escalate: false } } };
      expect(resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, config).escalate).toBe(false);
    });

    it('phase-level applies when step is unset', () => {
      const config: HarnessConfig = { phases: { DECIDE: { escalate: false } } };
      expect(resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, config).escalate).toBe(false);
    });

    it('defaults-level applies when step and phase are unset', () => {
      const config: HarnessConfig = { defaults: { escalate: false } };
      expect(resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, config).escalate).toBe(false);
    });

    it('step overrides phase (precedence parity with other knobs)', () => {
      const config: HarnessConfig = {
        phases: { DECIDE: { escalate: false } },
        steps: { plan: { escalate: true } },
      };
      expect(resolveStepConfig('plan', 'DECIDE', CLAUDE_MODEL_POLICY, config).escalate).toBe(true);
    });
  });
});

describe('build-review rubric ladder for an inherited Pi provider', () => {
  const piLadder = ['anthropic/claude-opus-4-5', 'openai/gpt-5.6-sol'];
  const pi = { model: piLadder[0]!, model_escalation_order: piLadder, model_fallback_ladder: piLadder };

  it('uses llm_providers.pi ladder, never the top-level Claude ladder, for a run-level Pi rubric', () => {
    const resolved = resolveBuildReviewConfig({
      llm_provider: 'pi',
      model_fallback_ladder: ['opus', 'sonnet'],
      llm_providers: { pi },
    });
    expect(resolved.rubrics.testQuality.model_fallback_ladder).toEqual(piLadder);
    expect(resolved.rubrics.security.model_fallback_ladder).toEqual(piLadder);
  });

  it('uses llm_providers.pi ladder for a rubric inheriting a Pi build_review step', () => {
    const resolved = resolveBuildReviewConfig({
      llm_provider: 'claude',
      model_fallback_ladder: ['opus', 'sonnet'],
      llm_providers: { pi },
      steps: { build_review: { llm_provider: 'pi' } },
    });
    expect(resolved.rubrics.testQuality.model_fallback_ladder).toEqual(piLadder);
  });

  it('keeps the top-level ladder for an inherited Claude rubric', () => {
    const resolved = resolveBuildReviewConfig({ llm_provider: 'claude', model_fallback_ladder: ['opus', 'sonnet'] });
    expect(resolved.rubrics.testQuality.model_fallback_ladder).toEqual(['opus', 'sonnet']);
  });
});
