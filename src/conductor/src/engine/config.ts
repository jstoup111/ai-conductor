import { readFile, rename, mkdir } from 'fs/promises';
import { existsSync, realpathSync } from 'fs';
import { join, isAbsolute, normalize, resolve as resolvePath, dirname, relative, sep } from 'path';
import { load as loadYaml } from 'js-yaml';
import { satisfies, validRange } from 'semver';
import type {
  HarnessConfig,
  EffortLevel,
  MarkdownViewerConfig,
  MermaidRendererConfig,
  BuildProgressConfig,
  TestSuiteDriftBudgetBound,
  TestSuiteDriftCategory,
  TestSuiteVerificationConfig,
} from '../types/config.js';
import type { StepName, EnforcementLevel } from '../types/index.js';
import { ALL_STEPS, OUT_OF_BAND_STEPS, getStepDefinition } from './steps.js';
import { readUserConfig } from './user-config.js';
import { VALID_MARKDOWN_VIEWER_MODES } from './md-viewer-presets.js';
import { VALID_MERMAID_RENDERER_MODES } from './mermaid-renderer-presets.js';
import { validateWhenSyntax } from './when-expression.js';
import type { PluginRegistry } from './plugin-registry.js';
import { FALLBACK_RETRIES } from './resolved-config.js';
import type { ConductorEventEmitter } from './conductor-event-emitter.js';
import { BUILD_REVIEW_RUBRIC_DEFAULT_ENABLED, BUILD_REVIEW_RUBRIC_IDS } from './build-review-registry.js';
import { parsePrTemplateRegions } from './pr-body-regions.js';
import { buildStepRegistry } from './steps.js';
import { BUILT_IN_PROVIDERS } from '../execution/provider-catalog.js';
import { collectProviderModelSelections } from './provider-model-config.js';
import { BUILD_REVIEW_SEVERITIES, parseBuildReviewSeverity } from './build-review-domain.js';

export type ConfigError = {
  type: 'missing' | 'parse_error' | 'version_mismatch' | 'validation_error';
  message: string;
};

export type ConfigWarning = string;

function validatePostLimitMinSeverity(value: unknown, path: string): ConfigError | null {
  return value === undefined || parseBuildReviewSeverity(value) !== undefined
    ? null
    : {
        type: 'validation_error',
        message: `${path}.post_limit_min_severity must be ${BUILD_REVIEW_SEVERITIES.join('|')}`,
      };
}

/** A compatibility key accepted during config loading and reported on the event spine. */
export type DeprecatedConfigKey = {
  key: string;
  adr: string;
};

type KeySpec = {
  key: string;
  isValid: (value: unknown) => boolean;
};

export type ConfigResult =
  | {
      ok: true;
      config: HarnessConfig;
      warnings: ConfigWarning[];
      deprecatedKeys?: readonly DeprecatedConfigKey[];
    }
  | { ok: false; error: ConfigError };

/** Emit each deprecated-key occurrence once after the event persister subscribes. */
export async function emitDeprecatedConfigKeyEvents(
  result: ConfigResult,
  events: ConductorEventEmitter,
): Promise<void> {
  if (!result.ok) return;
  for (const deprecatedKey of result.deprecatedKeys ?? []) {
    await events.emit({ type: 'config_deprecated_key', ...deprecatedKey });
  }
}

const VALID_PHASES = new Set(['SETUP', 'UNDERSTAND', 'DECIDE', 'BUILD', 'SHIP']);
const VALID_EFFORTS = new Set<EffortLevel>(['low', 'medium', 'high', 'xhigh', 'max']);
const VALID_ENFORCEMENTS = new Set<EnforcementLevel>(['structural', 'advisory', 'gating']);
const VALID_COMPLEXITY_TIERS = new Set(['S', 'M', 'L']);
const AS_BUILT_CHECK_NAMES = new Set(['reachability', 'planGap', 'adrCompliance', 'diagramDrift']);
const PRD_AUDIT_DEFAULTS = {
  max_appended_tasks: 5,
  max_appended_ratio: 0.25,
  halt_on_any_plan_gap: false,
} as const;
const ARCHITECTURE_REVIEW_AS_BUILT_DEFAULTS = {
  remediation: { enabled: true },
} as const;
/** Built-in ids (now including shipped `security`) are reserved from custom declarations. */
const RESERVED_BUILD_REVIEW_RUBRIC_IDS = new Set<string>(BUILD_REVIEW_RUBRIC_IDS);
/** Keys accepted on each member of test_suite.commands. */
export const TEST_SUITE_COMMAND_ENTRY_KEYS = ['command', 'working_directory', 'timeout_seconds'] as const;
const MAX_CUSTOM_BUILD_REVIEW_RUBRICS = 32;
const CUSTOM_BUILD_REVIEW_RUBRIC_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const CUSTOM_BUILD_REVIEW_FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const CUSTOM_BUILD_REVIEW_SOURCES = new Set(['project', 'global', 'plugin']);
/** Accepted config-key universe used by the consumer-registry coverage gate. */
export const CONFIG_CONSUMER_KEY_SETS = {
  top: [
    'harness_version',
    'defaults',
    'phases',
    'steps',
    'complexity',
    'conductor',
    'monitor',
    'markdown_viewer',
    'mermaid_renderer',
    'assess',
    'acceptance_spec_globs',
    'test_suite',
    'llm_provider',
    'provider_substitution',
    'llm_providers',
    'ui_renderer',
    'visualizers',
    'memory_provider',
    'tracker',
    'otel',
    'build_progress',
    'provider_dead_turn',
    'provider_stream',
    'spec_owner',
    'github_bot',
    'owner_gate_cutover',
    'attribution_audit_sample_pct',
    'rebase_resolution_attempts',
    'validation_concurrency',
    'daemon_concurrency',
    'daemon_heap_limit_mb',
    'daemon_heap_dump_threshold_mb',
    'daemon_heap_dump_retention',
    'harness_self_host',
    'model_fallback_ladder',
    'auto_restart_on_stale_engine',
    'engine_refresh_min_interval_seconds',
    'supervisor_max_stale_hours',
    'codex_doctor_timeout_seconds',
    'mergeable_autoresolve',
    'stacked_prs',
    'build_review',
    'prd_audit',
    'plan_review',
    'architecture_review_as_built',
    'ci_watch',
    'build_progress_halt',
    'retry_routing',
    'wiring',
    'kickback_escalation',
    'cumulative_kickback_bound',
    'feature_applicability',
    'gate_code_validity',
    'daemon_verbose',
    'reconcile_parked_auto_cleanup',
    'reclaim_merged_worktrees',
    'step_heartbeat_stall_minutes',
    'stale_claim_window_hours',
    'provider_preparation_timeout_minutes',
    'teardown_timeout_seconds',
    'dispatch_start_timeout_seconds',
  ],
  defaults: ['model', 'effort', 'max_retries', 'escalate'],
  llm_providers: ['model', 'model_escalation_order', 'model_fallback_ladder', 'trust_project_files', 'subagents'],
  monitor: ['llm_provider', 'model', 'effort'],
  phases: ['model', 'effort', 'max_retries', 'escalate', 'by_tier'],
  steps: [
    'llm_provider',
    'provider_substitution',
    'model',
    'effort',
    'max_retries',
    'disable',
    'escalate',
    'skill',
    'hooks',
    'by_tier',
    'after',
    'enforcement',
    'completion_artifact',
    'gate',
    'kickback_target',
    'when',
    'parallel',
    'at',
    'command',
    'timeout_seconds',
    'commit',
  ],
  conductor: ['update_channel', 'auto_check', 'current_version', 'last_checked_at'],
  harness_self_host: [
    'activation',
    'version_freeze',
    'auth_park_timeout_minutes',
    'build_auth',
    'sandbox_build_env',
    'live_containment',
    'version_approval_gate',
    'release_artifact_gate',
  ],
  harness_self_host_build_auth: ['mode', 'token_path'],
  mergeable_autoresolve: ['enabled', 'cooldownMinutes', 'suiteCommand'],
  stacked_prs: ['enabled', 'max_slices', 'route_whole_feature_fixes', 'execute_audit_on_leaf', 'max_restack_cascades'],
  'steps.parallel': ['name', 'skill', 'model', 'effort', 'advisory'],
  'steps.by_tier': ['model', 'effort', 'max_retries'],
  'build_review.adjudication': ['enabled'],
  'build_review.rubrics': [
    'timeout_seconds',
    'enabled',
    'max_projection_bytes',
    'llm_provider',
    'model',
    'effort',
    'model_fallback_ladder',
    'max_retries',
    'escalate',
    'min_confidence',
    'min_severity',
    'post_limit_min_severity',
    'max_blocking_laps',
  ],
  'build_review.custom_rubrics': [
    'timeout_seconds',
    'skill',
    'question',
    'source',
    'resources',
    'paths',
    'enabled',
    'llm_provider',
    'model',
    'effort',
    'model_fallback_ladder',
    'max_retries',
    'escalate',
    'min_confidence',
    'min_severity',
    'post_limit_min_severity',
    'max_blocking_laps',
  ],
  build_review: [
    'enabled',
    'perTaskFloor',
    'scopeContainmentEnforced',
    'maxParallel',
    'adjudication',
    'fileDeferredFindingIssues',
    'rubrics',
    'custom_rubrics',
  ],
  ci_watch: ['enabled', 'cooldownMinutes'],
  kickback_escalation: ['enabled'],
  cumulative_kickback_bound: ['enabled'],
  prd_audit: ['max_remediation_laps', 'max_appended_tasks', 'max_appended_ratio', 'halt_on_any_plan_gap'],
  plan_review: ['max_prompt_chars'],
  architecture_review_as_built: ['checks', 'remediation', 'max_remediation_laps'],
  'architecture_review_as_built.remediation': ['enabled'],
  'architecture_review_as_built.checks': ['tiers'],
  assess: ['stale_after_days', 'stale_after_commits'],
  tracker: ['backend', 'transport', 'credentials', 'site', 'project_key'],
  test_suite: [
    'command',
    'commands',
    'scoped_command',
    'changed_command',
    'pre_check',
    'pre_check_report_all',
    'working_directory',
    'timeout_seconds',
    'inputs',
    'environment',
    'verification',
  ],
  'test_suite.commands[]': TEST_SUITE_COMMAND_ENTRY_KEYS,
  'test_suite.pre_check[]': TEST_SUITE_COMMAND_ENTRY_KEYS,
  'test_suite.verification': ['mode', 'full_suite', 'drift_budget'],
  build_progress: [
    'poll_seconds',
    'quiet_minutes',
    'heartbeat_minutes',
    'enabled',
    'active_stall_minutes',
    'active_stall_action',
  ],
  provider_dead_turn: ['warn_after_minutes', 'end_after_minutes', 'max_cpu_percent', 'poll_seconds'],
  provider_stream: ['min_interval_ms'],
  build_progress_halt: ['enabled', 'attempt_ceiling', 'dispatch_ceiling'],
  gate_code_validity: ['enabled'],
  retry_routing: ['enabled'],
  feature_applicability: ['enabled'],
  otel: [
    'exporter',
    'endpoint',
    'file',
    'protocol',
    'headers',
    'project_name',
    'worker_name',
    'attributes',
    'provenance',
    'spool',
  ],
  'otel.spool': ['enabled', 'max_bytes'],
  markdown_viewer: ['preset', 'command', 'args', 'mode'],
  mermaid_renderer: ['preset', 'command', 'args', 'mode'],
} as const;
export const DEPRECATED_BUILD_REVIEW_RUBRIC_IDS = [
  'scope',
  'completeness',
  'rootCause',
  'causalIntegrity',
  'tautology',
  'wiring',
] as const;

const DEPRECATED_BUILD_REVIEW_RUBRIC_ID_SET = new Set<string>(DEPRECATED_BUILD_REVIEW_RUBRIC_IDS);
const DEPRECATED_BUILD_REVIEW_ADR = 'adr-2026-08-22-build-review-opt-in-rubric-container';
const DEPRECATED_WIRING_ADR = 'adr-2026-08-14-retire-build-review-wiring-rubric';
const RETIRED_COVERAGE_BINDING_ADR = 'adr-2026-10-23-slice-topology-from-sealed-plan';
/**
 * Top-level blocks retired without a migration. Feature branches cut before the
 * retirement still carry them in their own `.ai-conductor/config.yml`, and the
 * daemon validates that file with the current engine, so rejecting them halts
 * every in-flight feature at test_suite until it rebases. Warn and ignore instead.
 */
const RETIRED_TOP_LEVEL_KEYS: ReadonlyMap<string, string> = new Map([
  // #3122: the ADR corpus is always repo-wide; the flag staged here is gone.
  ['conflict_check', 'adr-2026-08-09-repo-wide-adr-sweep-staged-behind-default-off-flag'],
  ['coverage_binding', RETIRED_COVERAGE_BINDING_ADR],
]);

/** Retired built-ins are ignored before custom-step validation so legacy
 * routing settings cannot be reinterpreted as custom declarations. */
const RETIRED_BUILT_IN_STEPS: ReadonlyMap<string, string> = new Map([
  ['coverage_binding', RETIRED_COVERAGE_BINDING_ADR],
]);

/** Whether a former built-in lifecycle step remains recognizable in historical data. */
export function isRetiredBuiltInStep(name: string): boolean {
  return RETIRED_BUILT_IN_STEPS.has(name);
}

/** Default hard floor for live provider-stream observation emission. */
export const DEFAULT_PROVIDER_STREAM_MIN_INTERVAL_MS = 5_000;

/** Default V8 old-space heap limit, in megabytes, for the continuous daemon. */
export const DEFAULT_DAEMON_HEAP_LIMIT_MB = 4096;

function normalizeKeyedBlock(
  blockName: string,
  raw: unknown,
  specs: readonly KeySpec[],
  warnings: ConfigWarning[],
): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};

  const specByKey = new Map(specs.map((spec) => [spec.key, spec]));
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const spec = specByKey.get(key);
    if (!spec) {
      warnings.push(`Unknown key in ${blockName}: "${key}"`);
    } else if (spec.isValid(value)) {
      normalized[key] = value;
    } else {
      warnings.push(`${blockName}.${key} has invalid value ${JSON.stringify(value)}, omitting.`);
    }
  }
  return normalized;
}

function validateBuildReviewRubrics(
  maxParallel: unknown,
  rubrics: unknown,
  warnings: ConfigWarning[],
  deprecatedKeys: DeprecatedConfigKey[],
): ConfigError | null {
  if (
    maxParallel !== undefined &&
    (typeof maxParallel !== 'number' || !Number.isInteger(maxParallel) || maxParallel < 1 || maxParallel > 4)
  ) {
    return {
      type: 'validation_error',
      message: 'build_review.maxParallel must be an integer between 1 and 4',
    };
  }
  if (rubrics === undefined) return null;
  if (!isPlainObject(rubrics)) {
    return { type: 'validation_error', message: 'build_review.rubrics must be an object' };
  }

  const allowedPolicyKeys = new Set<string>(CONFIG_CONSUMER_KEY_SETS['build_review.rubrics']);
  for (const [rubricId, policy] of Object.entries(rubrics)) {
    const path = `build_review.rubrics.${rubricId}`;
    if (DEPRECATED_BUILD_REVIEW_RUBRIC_ID_SET.has(rubricId)) {
      warnings.push(`${path} is retired and ignored (${DEPRECATED_BUILD_REVIEW_ADR}).`);
      deprecatedKeys.push({ key: path, adr: DEPRECATED_BUILD_REVIEW_ADR });
      continue;
    }
    if (!BUILD_REVIEW_RUBRIC_IDS.includes(rubricId as (typeof BUILD_REVIEW_RUBRIC_IDS)[number])) {
      return { type: 'validation_error', message: `Unknown rubric ID: ${path}` };
    }
    if (!isPlainObject(policy)) {
      return { type: 'validation_error', message: `${path} must be an object` };
    }
    for (const key of Object.keys(policy)) {
      if (!allowedPolicyKeys.has(key)) {
        return { type: 'validation_error', message: `Unknown key in ${path}: "${key}"` };
      }
    }
    if (policy.enabled !== undefined && typeof policy.enabled !== 'boolean') {
      return { type: 'validation_error', message: `${path}.enabled must be a boolean` };
    }
    if (
      policy.max_projection_bytes !== undefined &&
      (typeof policy.max_projection_bytes !== 'number' ||
        !Number.isInteger(policy.max_projection_bytes) ||
        policy.max_projection_bytes <= 0)
    ) {
      return {
        type: 'validation_error',
        message: `${path}.max_projection_bytes must be a positive integer byte count`,
      };
    }
    if (
      policy.timeout_seconds !== undefined &&
      (typeof policy.timeout_seconds !== 'number' ||
        !Number.isFinite(policy.timeout_seconds) ||
        policy.timeout_seconds * 1_000 < 1 ||
        policy.timeout_seconds * 1_000 > 2_147_483_647)
    ) {
      return {
        type: 'validation_error',
        message: `${path}.timeout_seconds must be a positive number representable by a Node timer`,
      };
    }
    const providerError = validateProviderSelection(policy.llm_provider, `${path}.llm_provider`);
    if (providerError) return providerError;
    if (policy.model !== undefined && typeof policy.model !== 'string') {
      return { type: 'validation_error', message: `${path}.model must be a string` };
    }
    if (policy.effort !== undefined && !VALID_EFFORTS.has(policy.effort as EffortLevel)) {
      return {
        type: 'validation_error',
        message: `${path}.effort must be low|medium|high|xhigh|max`,
      };
    }
    if (
      policy.model_fallback_ladder !== undefined &&
      (!Array.isArray(policy.model_fallback_ladder) ||
        policy.model_fallback_ladder.some((model) => typeof model !== 'string' || model === ''))
    ) {
      return {
        type: 'validation_error',
        message: `${path}.model_fallback_ladder must be an array of non-empty strings`,
      };
    }
    if (policy.max_retries !== undefined && typeof policy.max_retries !== 'number') {
      return { type: 'validation_error', message: `${path}.max_retries must be a number` };
    }
    if (policy.escalate !== undefined && typeof policy.escalate !== 'boolean') {
      return { type: 'validation_error', message: `${path}.escalate must be a boolean` };
    }
    if (
      policy.min_confidence !== undefined &&
      (typeof policy.min_confidence !== 'number' ||
        !Number.isInteger(policy.min_confidence) ||
        policy.min_confidence < 0 ||
        policy.min_confidence > 100)
    ) {
      return { type: 'validation_error', message: `${path}.min_confidence must be an integer between 0 and 100` };
    }
    if (policy.min_severity !== undefined && parseBuildReviewSeverity(policy.min_severity) === undefined) {
      return { type: 'validation_error', message: `${path}.min_severity must be ${BUILD_REVIEW_SEVERITIES.join('|')}` };
    }
    const postLimitMinSeverityError = validatePostLimitMinSeverity(policy.post_limit_min_severity, path);
    if (postLimitMinSeverityError) return postLimitMinSeverityError;
    if (!isValidMaxBlockingLaps(policy.max_blocking_laps)) {
      return { type: 'validation_error', message: `${path}.max_blocking_laps must be a non-negative integer` };
    }
  }
  return null;
}

/** Omitted keeps the rubric default; `0` is the explicit unlimited value. */
function isValidMaxBlockingLaps(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
}

function validateBuildReviewCustomRubrics(customRubrics: unknown, adjudicationEnabled: boolean): ConfigError | null {
  if (customRubrics === undefined) return null;
  if (!isPlainObject(customRubrics)) {
    return {
      type: 'validation_error',
      message: 'build_review.custom_rubrics must be an object',
    };
  }

  const declarations = Object.entries(customRubrics);
  if (declarations.length > MAX_CUSTOM_BUILD_REVIEW_RUBRICS) {
    return {
      type: 'validation_error',
      message: `build_review.custom_rubrics supports at most ${MAX_CUSTOM_BUILD_REVIEW_RUBRICS} declarations`,
    };
  }

  const allowedKeys = new Set<string>(CONFIG_CONSUMER_KEY_SETS['build_review.custom_rubrics']);
  for (const [rubricId, declaration] of declarations) {
    const path = `build_review.custom_rubrics.${rubricId}`;
    if (CUSTOM_BUILD_REVIEW_FORBIDDEN_IDS.has(rubricId)) {
      return { type: 'validation_error', message: `${path} is a forbidden prototype key` };
    }
    if (!CUSTOM_BUILD_REVIEW_RUBRIC_ID.test(rubricId)) {
      return {
        type: 'validation_error',
        message: `${path} must be a 1-64 character ASCII letter-leading identifier`,
      };
    }
    if (RESERVED_BUILD_REVIEW_RUBRIC_IDS.has(rubricId)) {
      return { type: 'validation_error', message: `${path} is a reserved built-in rubric ID` };
    }
    if (DEPRECATED_BUILD_REVIEW_RUBRIC_ID_SET.has(rubricId)) {
      return { type: 'validation_error', message: `${path} is a reserved retired rubric ID` };
    }
    if (!isPlainObject(declaration)) {
      return { type: 'validation_error', message: `${path} must be an object` };
    }
    for (const key of Object.keys(declaration)) {
      if (!allowedKeys.has(key)) {
        return { type: 'validation_error', message: `Unknown key in ${path}: "${key}"` };
      }
    }
    if (typeof declaration.skill !== 'string' || declaration.skill === '') {
      return { type: 'validation_error', message: `${path}.skill must be a non-empty string` };
    }
    // Custom policy selection accepts a semantic skill reference only. Provider
    // invocation prefixes and paths would bypass the catalog selection seam.
    if (!/^[A-Za-z][A-Za-z0-9_-]*(?::[A-Za-z][A-Za-z0-9_-]*)?$/.test(declaration.skill)) {
      return { type: 'validation_error', message: `${path}.skill must be a semantic skill reference` };
    }
    if (typeof declaration.question !== 'string' || declaration.question === '') {
      return { type: 'validation_error', message: `${path}.question must be a non-empty string` };
    }
    if (declaration.source !== undefined && !CUSTOM_BUILD_REVIEW_SOURCES.has(declaration.source as string)) {
      return { type: 'validation_error', message: `${path}.source must be project|global|plugin` };
    }
    if (
      declaration.resources !== undefined &&
      (!Array.isArray(declaration.resources) ||
        declaration.resources.some(
          (resource) =>
            typeof resource !== 'string' ||
            resource === '' ||
            isAbsolute(resource) ||
            resource.split(/[\\/]/).includes('..'),
        ))
    ) {
      return {
        type: 'validation_error',
        message: `${path}.resources must be an array of non-empty strings`,
      };
    }
    if (declaration.paths !== undefined && (!Array.isArray(declaration.paths) || declaration.paths.length === 0)) {
      return {
        type: 'validation_error',
        message: `${path}.paths must be a non-empty array`,
      };
    }
    const invalidPathIndex = Array.isArray(declaration.paths)
      ? declaration.paths.findIndex((value) => typeof value !== 'string' || value === '')
      : -1;
    if (invalidPathIndex !== -1) {
      return {
        type: 'validation_error',
        message: `${path}.paths[${invalidPathIndex}] must be a non-empty string`,
      };
    }
    if (declaration.enabled !== undefined && typeof declaration.enabled !== 'boolean') {
      return { type: 'validation_error', message: `${path}.enabled must be a boolean` };
    }
    if (
      declaration.timeout_seconds !== undefined &&
      (typeof declaration.timeout_seconds !== 'number' ||
        !Number.isFinite(declaration.timeout_seconds) ||
        declaration.timeout_seconds * 1_000 < 1 ||
        declaration.timeout_seconds * 1_000 > 2_147_483_647)
    ) {
      return {
        type: 'validation_error',
        message: `${path}.timeout_seconds must be a positive number representable by a Node timer`,
      };
    }
    const providerError = validateProviderSelection(declaration.llm_provider, `${path}.llm_provider`);
    if (providerError) return providerError;
    if (declaration.model !== undefined && typeof declaration.model !== 'string') {
      return { type: 'validation_error', message: `${path}.model must be a string` };
    }
    if (declaration.effort !== undefined && !VALID_EFFORTS.has(declaration.effort as EffortLevel)) {
      return { type: 'validation_error', message: `${path}.effort must be low|medium|high|xhigh|max` };
    }
    if (
      declaration.model_fallback_ladder !== undefined &&
      (!Array.isArray(declaration.model_fallback_ladder) ||
        declaration.model_fallback_ladder.some((model) => typeof model !== 'string' || model === ''))
    ) {
      return {
        type: 'validation_error',
        message: `${path}.model_fallback_ladder must be an array of non-empty strings`,
      };
    }
    if (declaration.max_retries !== undefined && typeof declaration.max_retries !== 'number') {
      return { type: 'validation_error', message: `${path}.max_retries must be a number` };
    }
    if (declaration.escalate !== undefined && typeof declaration.escalate !== 'boolean') {
      return { type: 'validation_error', message: `${path}.escalate must be a boolean` };
    }
    if (
      declaration.min_confidence !== undefined &&
      (typeof declaration.min_confidence !== 'number' ||
        !Number.isInteger(declaration.min_confidence) ||
        declaration.min_confidence < 0 ||
        declaration.min_confidence > 100)
    ) {
      return {
        type: 'validation_error',
        message: `${path}.min_confidence must be an integer between 0 and 100`,
      };
    }
    if (declaration.min_severity !== undefined && parseBuildReviewSeverity(declaration.min_severity) === undefined) {
      return {
        type: 'validation_error',
        message: `${path}.min_severity must be ${BUILD_REVIEW_SEVERITIES.join('|')}`,
      };
    }
    const postLimitMinSeverityError = validatePostLimitMinSeverity(declaration.post_limit_min_severity, path);
    if (postLimitMinSeverityError) return postLimitMinSeverityError;
    if (!isValidMaxBlockingLaps(declaration.max_blocking_laps)) {
      return { type: 'validation_error', message: `${path}.max_blocking_laps must be a non-negative integer` };
    }
    if (declaration.enabled === true && !adjudicationEnabled) {
      return {
        type: 'validation_error',
        message: `${path} cannot be enabled while build_review.adjudication.enabled is false`,
      };
    }
  }
  return null;
}

function validateBuildReviewAdjudication(adjudication: unknown): ConfigError | null {
  if (adjudication === undefined) return null;
  if (!isPlainObject(adjudication)) {
    return { type: 'validation_error', message: 'build_review.adjudication must be an object' };
  }
  const allowedKeys = new Set<string>(CONFIG_CONSUMER_KEY_SETS['build_review.adjudication']);
  for (const key of Object.keys(adjudication)) {
    if (!allowedKeys.has(key)) {
      return {
        type: 'validation_error',
        message: `Unknown key in build_review.adjudication: "${key}"`,
      };
    }
  }
  if (adjudication.enabled !== undefined && typeof adjudication.enabled !== 'boolean') {
    return {
      type: 'validation_error',
      message: 'build_review.adjudication.enabled must be a boolean',
    };
  }
  return null;
}

export const PROJECT_CONFIG_DIR = '.ai-conductor';
export const PROJECT_CONFIG_FILE = 'config.yml';
export const LEGACY_PROJECT_CONFIG_DIR = '.harness';

export function projectConfigPath(projectRoot: string): string {
  return join(projectRoot, PROJECT_CONFIG_DIR, PROJECT_CONFIG_FILE);
}

export function legacyProjectConfigPath(projectRoot: string): string {
  return join(projectRoot, LEGACY_PROJECT_CONFIG_DIR, PROJECT_CONFIG_FILE);
}

/**
 * One-shot, idempotent relocation of legacy .harness/config.yml into
 * .ai-conductor/config.yml. Only moves the file when the new location is
 * absent and the legacy file is readable; on any failure it leaves both
 * files alone so callers can surface a clean error.
 */
export async function migrateLegacyProjectConfig(projectRoot: string): Promise<boolean> {
  const newPath = projectConfigPath(projectRoot);
  const oldPath = legacyProjectConfigPath(projectRoot);
  if (existsSync(newPath) || !existsSync(oldPath)) return false;
  try {
    await mkdir(dirname(newPath), { recursive: true });
    await rename(oldPath, newPath);
    return true;
  } catch {
    return false;
  }
}

export async function loadConfig(projectRoot: string, harnessVersion?: string): Promise<ConfigResult> {
  return loadProjectConfig(projectRoot, harnessVersion, true);
}

async function loadProjectConfig(
  projectRoot: string,
  harnessVersion: string | undefined,
  materializeDefaults: boolean,
): Promise<ConfigResult> {
  // One-shot: relocate legacy .harness/config.yml into .ai-conductor/ on first
  // call. Idempotent — no-op if the new location already exists or legacy is
  // absent.
  await migrateLegacyProjectConfig(projectRoot);

  const configPath = projectConfigPath(projectRoot);

  let raw: string;
  try {
    raw = await readFile(configPath, 'utf-8');
  } catch {
    // ai-conductor:session-command-context=operator-only
    return {
      ok: false,
      error: {
        type: 'missing',
        message: `Config file not found: ${configPath}. Run ai-conductor config init to create it.`,
      },
    };
    // /ai-conductor:session-command-context
  }

  let parsed: unknown;
  try {
    parsed = loadYaml(raw.trim() === '' ? '{}' : raw);
  } catch (e: unknown) {
    let message = 'Failed to parse YAML';
    if (e instanceof Error) {
      message = e.message;
      const yamlErr = e as Error & { mark?: { line?: number } };
      if (yamlErr.mark && typeof yamlErr.mark.line === 'number') {
        message = `YAML parse error at line ${yamlErr.mark.line + 1}: ${e.message}`;
      }
    }
    return { ok: false, error: { type: 'parse_error', message } };
  }

  const validation = validateConfig(parsed, projectRoot, {
    source: 'project',
    materializeDefaults,
  });
  if (!validation.ok) return validation;

  const templatePath = join(projectRoot, '.github', 'pull_request_template.md');
  let templateBytes: string | undefined;
  try {
    templateBytes = await readFile(templatePath, 'utf-8');
  } catch (error: unknown) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
      return {
        ok: false,
        error: {
          type: 'validation_error',
          message: `Unable to read pull request template: ${templatePath}`,
        },
      };
    }
  }

  const regionOwners: Record<string, string> = {};
  if (templateBytes !== undefined) {
    const parsedRegions = parsePrTemplateRegions(templateBytes);
    if (!parsedRegions.ok) {
      const error = parsedRegions.error;
      const message = (() => {
        switch (error.kind) {
          case 'unclosed-region':
            return `Pull request template region owner "${error.key}" is unclosed`;
          case 'nested-region':
            return `Pull request template region "${error.innerKey}" is nested inside "${error.outerKey}"`;
          case 'duplicate-region-key':
            return `Pull request template region owner "${error.key}" owns more than one region`;
          case 'unexpected-closing-marker':
            return 'Pull request template has an unexpected closing region marker';
          case 'engine-owned-text':
            return `Pull request template region owner "${error.key}" contains engine-owned text: ${error.text}`;
        }
      })();
      return { ok: false, error: { type: 'validation_error', message } };
    }

    const builtInSteps = new Set(ALL_STEPS.map((step) => step.name as string));
    // Region ownership is a dispatch-order contract, not a FINISH artifact
    // prerequisite: advisory and artifact-free custom steps may own regions.
    const stepRegistry = buildStepRegistry(validation.config);
    const finishIndex = stepRegistry.findIndex((step) => step.name === 'finish');
    const stepsBeforeFinish = new Set<string>(stepRegistry.slice(0, finishIndex).map((step) => step.name));
    for (const region of parsedRegions.regions) {
      if (builtInSteps.has(region.key)) {
        return {
          ok: false,
          error: {
            type: 'validation_error',
            message: `Pull request template region owner "${region.key}": built-in steps cannot own a region`,
          },
        };
      }
      if (validation.config.steps?.[region.key] === undefined) {
        return {
          ok: false,
          error: {
            type: 'validation_error',
            message: `Pull request template region owner "${region.key}" is an undeclared step`,
          },
        };
      }
      if (!stepsBeforeFinish.has(region.key)) {
        return {
          ok: false,
          error: {
            type: 'validation_error',
            message: `Pull request template region owner "${region.key}" must run before finish`,
          },
        };
      }
      const owner = stepRegistry.find((step) => step.name === region.key);
      if (owner?.phase !== 'SHIP') {
        return {
          ok: false,
          error: {
            type: 'validation_error',
            message: `Pull request template region owner "${region.key}" must run in the SHIP phase`,
          },
        };
      }
      regionOwners[region.key] = region.bytes;
    }
  }

  validation.config.pr_template_region_owners = regionOwners;
  if (templateBytes !== undefined) validation.config.pr_template_bytes = templateBytes;

  if (harnessVersion && validation.config.harness_version) {
    if (!satisfiesVersion(harnessVersion, validation.config.harness_version)) {
      return {
        ok: false,
        error: {
          type: 'version_mismatch',
          message: `Harness version ${harnessVersion} does not satisfy constraint ${validation.config.harness_version}`,
        },
      };
    }
  }

  return validation;
}

/**
 * `source` distinguishes WHERE the config being validated came from, which
 * controls the anti-leak guard (D2). `'project'` — a raw committed
 * `.ai-conductor/config.yml`: a present `spec_owner` is REJECTED (identity must
 * never live in shared repo state). `'merged'` (default) — user config merged
 * under project, or a standalone validation: `spec_owner` is allowed because it
 * legitimately originates from the user's machine config.
 */
export interface ValidateConfigOpts {
  source?: 'project' | 'merged';
  materializeDefaults?: boolean;
}

/** Validate the per-project tracker backend block without applying defaults. */
export function validateTrackerConfig(raw: unknown): ConfigError | null {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'tracker must be an object' };
  }

  const allowedKeys = new Set<string>(CONFIG_CONSUMER_KEY_SETS.tracker);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      return { type: 'validation_error', message: `Unknown key: tracker.${key}` };
    }
  }

  if (raw.backend !== 'github' && raw.backend !== 'jira') {
    return { type: 'validation_error', message: 'tracker.backend must be github or jira' };
  }

  if (raw.backend === 'github') {
    for (const key of ['transport', 'credentials', 'site', 'project_key'] as const) {
      if (raw[key] !== undefined) {
        return {
          type: 'validation_error',
          message: `tracker.${key} is valid only for the jira backend`,
        };
      }
    }
    return null;
  }

  if (raw.transport !== undefined && raw.transport !== 'api' && raw.transport !== 'mcp') {
    return { type: 'validation_error', message: 'tracker.transport must be api or mcp' };
  }

  for (const key of ['credentials', 'site', 'project_key'] as const) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') {
      return { type: 'validation_error', message: `tracker.${key} must be a string` };
    }
  }

  const site = raw.site;
  if (site !== undefined) {
    try {
      if (typeof site !== 'string' || new URL(site).protocol !== 'https:') {
        return { type: 'validation_error', message: 'tracker.site must be an https URL' };
      }
    } catch {
      return { type: 'validation_error', message: 'tracker.site must be an https URL' };
    }
  }

  return null;
}

export function validateConfig(raw: unknown, projectRoot?: string, opts: ValidateConfigOpts = {}): ConfigResult {
  const materializeDefaults = opts.materializeDefaults ?? true;

  if (raw === null || raw === undefined) {
    return { ok: true, config: {}, warnings: [], deprecatedKeys: [] };
  }

  if (typeof raw !== 'object') {
    return {
      ok: false,
      error: { type: 'validation_error', message: 'Config must be an object' },
    };
  }

  const obj = cloneForValidation(raw) as Record<string, unknown>;
  const warnings: ConfigWarning[] = [];
  const deprecatedKeys: DeprecatedConfigKey[] = [];

  const knownTopLevelKeys = new Set<string>(CONFIG_CONSUMER_KEY_SETS.top);
  for (const key of Object.keys(obj)) {
    const retiredAdr = RETIRED_TOP_LEVEL_KEYS.get(key);
    if (retiredAdr !== undefined) {
      warnings.push(`${key} is retired and ignored (${retiredAdr}).`);
      deprecatedKeys.push({ key, adr: retiredAdr });
      delete obj[key];
      continue;
    }
    if (!knownTopLevelKeys.has(key)) {
      return errVal(`Unknown top-level key: "${key}"`);
    }
  }

  const trackerConfigErr = validateTrackerConfig(obj.tracker);
  if (trackerConfigErr) return { ok: false, error: trackerConfigErr };

  const providerSelectionErr = validateProviderSelection(obj.llm_provider, 'llm_provider');
  if (providerSelectionErr) return { ok: false, error: providerSelectionErr };
  const providerSubstitutionErr = validateProviderSubstitution(obj.provider_substitution, 'provider_substitution');
  if (providerSubstitutionErr) return { ok: false, error: providerSubstitutionErr };
  const providerModelConfigsErr = validateProviderModelConfigs(obj.llm_providers);
  if (providerModelConfigsErr) return { ok: false, error: providerModelConfigsErr };
  if (obj.monitor !== undefined) {
    if (!isPlainObject(obj.monitor)) return errVal('monitor must be an object');
    const monitor = obj.monitor as Record<string, unknown>;
    for (const key of Object.keys(monitor)) {
      if (!new Set<string>(CONFIG_CONSUMER_KEY_SETS.monitor).has(key))
        return errVal(`Unknown key in monitor: "${key}"`);
    }
    if (monitor.llm_provider !== undefined) {
      if (
        typeof monitor.llm_provider !== 'string' ||
        !BUILT_IN_PROVIDERS.some((provider) => provider.id === monitor.llm_provider)
      ) {
        return errVal(
          `monitor.llm_provider names unknown provider "${monitor.llm_provider}". Available catalog providers: ${BUILT_IN_PROVIDERS.map((provider) => provider.id).join(', ')}`,
        );
      }
    }
    if (monitor.model !== undefined && typeof monitor.model !== 'string')
      return errVal('monitor.model must be a string');
    if (monitor.effort !== undefined && !VALID_EFFORTS.has(monitor.effort as EffortLevel))
      return errVal('monitor.effort must be low|medium|high|xhigh|max');
  }

  if (Object.hasOwn(obj, 'harness_version')) {
    if (typeof obj.harness_version !== 'string') {
      return errVal('harness_version must be a string');
    }
    if (obj.harness_version.trim() === '') {
      return errVal('harness_version must not be empty');
    }
    if (validRange(obj.harness_version) === null) {
      return errVal(`harness_version "${obj.harness_version}" is not a valid version range`);
    }
  }

  if (Object.hasOwn(obj, 'wiring')) {
    warnings.push(`wiring is retired and ignored (${DEPRECATED_WIRING_ADR}).`);
    deprecatedKeys.push({ key: 'wiring', adr: DEPRECATED_WIRING_ADR });
    delete obj.wiring;
  }

  // defaults
  if (obj.defaults !== undefined) {
    const err = validateEffortAndModelBag(obj.defaults, 'defaults', false);
    if (err) return { ok: false, error: err };
  }

  // phases
  if (obj.phases !== undefined) {
    if (!isPlainObject(obj.phases)) {
      return {
        ok: false,
        error: { type: 'validation_error', message: 'phases must be an object' },
      };
    }
    for (const [phase, value] of Object.entries(obj.phases)) {
      if (!VALID_PHASES.has(phase)) {
        return errVal(`Unknown phase: "${phase}"`);
      }
      const err = validateEffortAndModelBag(value, `phases.${phase}`, true);
      if (err) return { ok: false, error: err };
    }
  }

  // steps
  if (obj.steps !== undefined) {
    if (!isPlainObject(obj.steps)) {
      return {
        ok: false,
        error: { type: 'validation_error', message: 'steps must be an object' },
      };
    }

    for (const name of Object.keys(obj.steps as Record<string, unknown>)) {
      const retiredAdr = RETIRED_BUILT_IN_STEPS.get(name);
      if (retiredAdr === undefined) continue;
      const key = `steps.${name}`;
      warnings.push(`${key} is retired and ignored (${retiredAdr}).`);
      deprecatedKeys.push({ key, adr: retiredAdr });
      delete (obj.steps as Record<string, unknown>)[name];
    }

    // Built-in steps are the linear gate-loop table PLUS the out-of-band steps
    // (bootstrap/assess/remediate/attribution_verify). The latter are dispatched
    // by name through the same `getStepDefinition` lookup, so a `steps.<name>`
    // entry for one is ordinary built-in routing config — not a custom step
    // declaration, and it must not be required to carry `after`/`skill`.
    const builtInNames = new Set<string>([
      ...ALL_STEPS.map((s) => s.name as string),
      ...Object.keys(OUT_OF_BAND_STEPS),
    ]);
    const stepDefs = new Map<string, (typeof ALL_STEPS)[number]>([
      ...ALL_STEPS.map((s) => [s.name as string, s] as const),
      ...Object.entries(OUT_OF_BAND_STEPS),
    ]);
    const stepSkipAuthorityError = (
      def: Pick<(typeof ALL_STEPS)[number], 'enforcement' | 'configDisableAllowed'> | undefined,
      name: string,
      key: 'disable' | 'when',
    ): string | undefined => {
      if (
        !def ||
        (def.enforcement !== 'structural' && (def.enforcement !== 'gating' || def.configDisableAllowed === true))
      ) {
        return undefined;
      }

      if (key === 'disable') {
        return def.enforcement === 'structural'
          ? `Cannot disable structural step: "${name}". Structural steps can never be disabled.`
          : `Cannot disable gating step: "${name}". Only advisory steps and gating steps that allow config disabling may be disabled.`;
      }
      return def.enforcement === 'structural'
        ? `Cannot condition structural step: "${name}" with when:. Structural steps can never be conditional.`
        : `Cannot condition gating step: "${name}" with when:. Only advisory steps and gating steps that allow config disabling may be conditional.`;
    };
    // Collect all custom-step names up-front so a custom can legally point
    // `after` at a sibling custom (chain ordering). Validation still rejects
    // references that don't resolve to either built-in or declared custom.
    const buildCommandNames = new Set<string>();
    const customStepNames = new Set<string>();
    for (const [n, v] of Object.entries(obj.steps as Record<string, unknown>)) {
      if (!isPlainObject(v) || builtInNames.has(n as StepName)) continue;
      if (v.at === 'before_build_pre_check') {
        buildCommandNames.add(n);
      } else {
        customStepNames.add(n);
      }
    }

    for (const [name, value] of Object.entries(obj.steps as Record<string, unknown>)) {
      if (!isPlainObject(value)) {
        return {
          ok: false,
          error: {
            type: 'validation_error',
            message: `steps.${name} must be an object`,
          },
        };
      }
      const cfg = value as Record<string, unknown>;
      const isBuildCommand = cfg.at === 'before_build_pre_check';
      const isCommandDeclaration = cfg.at !== undefined || cfg.command !== undefined;
      const isCustom = !builtInNames.has(name as StepName) && !isCommandDeclaration;
      const def = stepDefs.get(name as StepName);

      if (!isBuildCommand) {
        for (const field of ['commit', 'timeout_seconds'] as const) {
          if (cfg[field] !== undefined) return errVal(`steps.${name}.${field} is only valid for BUILD commands`);
        }
      }

      // `retro` was a built-in step before its removal. Reserve that retired
      // name so old routing config reaches the registry's normal unknown-step
      // diagnostic instead of being reinterpreted as a malformed custom step.
      if (name === 'retro') {
        try {
          getStepDefinition(name as StepName);
        } catch (error) {
          return errVal(error instanceof Error ? error.message : `Unknown step: ${name}`);
        }
      }

      const knownStepKeys = new Set<string>(CONFIG_CONSUMER_KEY_SETS.steps);
      for (const k of Object.keys(cfg)) {
        if (!knownStepKeys.has(k)) {
          return errVal(`Unknown key in steps.${name}: "${k}"`);
        }
      }

      // Common validations
      const stepProviderSelectionErr = validateProviderSelection(cfg.llm_provider, `steps.${name}.llm_provider`);
      if (stepProviderSelectionErr) {
        return { ok: false, error: stepProviderSelectionErr };
      }
      const stepProviderSubstitutionErr = validateProviderSubstitution(
        cfg.provider_substitution,
        `steps.${name}.provider_substitution`,
      );
      if (stepProviderSubstitutionErr) return { ok: false, error: stepProviderSubstitutionErr };
      if (cfg.effort !== undefined && !VALID_EFFORTS.has(cfg.effort as EffortLevel)) {
        return errVal(`steps.${name}.effort must be low|medium|high|xhigh|max`);
      }
      if (cfg.by_tier !== undefined) {
        const byTierErr = validateByTier(cfg.by_tier, `steps.${name}.by_tier`);
        if (byTierErr) return { ok: false, error: byTierErr };
      }
      if (cfg.max_retries !== undefined && typeof cfg.max_retries !== 'number') {
        return errVal(`steps.${name}.max_retries must be a number`);
      }
      if (cfg.disable !== undefined && typeof cfg.disable !== 'boolean') {
        return errVal(`steps.${name}.disable must be a boolean`);
      }
      if (cfg.escalate !== undefined && typeof cfg.escalate !== 'boolean') {
        return errVal(`steps.${name}.escalate must be a boolean`);
      }
      if (cfg.gate !== undefined && typeof cfg.gate !== 'boolean') {
        return errVal(`steps.${name}.gate must be a boolean`);
      }
      if (cfg.kickback_target !== undefined && typeof cfg.kickback_target !== 'boolean') {
        return errVal(`steps.${name}.kickback_target must be a boolean`);
      }
      if (cfg.model !== undefined && typeof cfg.model !== 'string') {
        return errVal(`steps.${name}.model must be a string`);
      }
      if (cfg.skill !== undefined && typeof cfg.skill !== 'string') {
        return errVal(`steps.${name}.skill must be a string path`);
      }
      if (cfg.hooks !== undefined) {
        if (!isPlainObject(cfg.hooks)) {
          return errVal(`steps.${name}.hooks must be an object`);
        }
        const hooks = cfg.hooks as Record<string, unknown>;
        for (const h of ['before', 'after']) {
          if (hooks[h] !== undefined && typeof hooks[h] !== 'string') {
            return errVal(`steps.${name}.hooks.${h} must be a string path`);
          }
        }
      }

      // Validate when: syntax at config-load time (T8 / T13)
      if (cfg.when !== undefined) {
        if (typeof cfg.when !== 'string') {
          return errVal(`steps.${name}.when must be a string expression`);
        }
        if (!isCustom) {
          const skipAuthorityError = stepSkipAuthorityError(def, name, 'when');
          if (skipAuthorityError) return errVal(skipAuthorityError);
        } else if (cfg.enforcement === 'gating' || cfg.enforcement === 'structural') {
          const skipAuthorityError = stepSkipAuthorityError({ enforcement: cfg.enforcement }, name, 'when');
          if (skipAuthorityError) return errVal(skipAuthorityError);
        }
        const syntaxErr = validateWhenSyntax(cfg.when);
        if (syntaxErr) {
          return errVal(`steps.${name}.when: ${syntaxErr}`);
        }
      }

      // Validate parallel: structure (T13)
      if (cfg.parallel !== undefined) {
        if (!Array.isArray(cfg.parallel)) {
          return errVal(`steps.${name}.parallel must be an array`);
        }
        if (cfg.skill !== undefined) {
          return errVal(`steps.${name}: "skill" and "parallel" are mutually exclusive`);
        }
        const branchNames = new Set<string>();
        for (let bi = 0; bi < (cfg.parallel as unknown[]).length; bi++) {
          const branch = (cfg.parallel as unknown[])[bi];
          if (!isPlainObject(branch)) {
            return errVal(`steps.${name}.parallel[${bi}] must be an object`);
          }
          const b = branch as Record<string, unknown>;
          const knownBranchKeys = new Set<string>(CONFIG_CONSUMER_KEY_SETS['steps.parallel']);
          for (const bk of Object.keys(b)) {
            if (!knownBranchKeys.has(bk)) {
              return errVal(`Unknown key in steps.${name}.parallel[${bi}]: "${bk}"`);
            }
          }
          if (typeof b.name !== 'string' || !b.name) {
            return errVal(`steps.${name}.parallel[${bi}].name must be a non-empty string`);
          }
          if (branchNames.has(b.name)) {
            return errVal(`steps.${name}.parallel has duplicate branch name: "${b.name}"`);
          }
          branchNames.add(b.name);
          if (b.skill === undefined) {
            return errVal(`steps.${name}.parallel[${bi}].skill is required`);
          }
          if (typeof b.skill !== 'string') {
            return errVal(`steps.${name}.parallel[${bi}].skill must be a string`);
          }
          if (b.model !== undefined && typeof b.model !== 'string') {
            return errVal(`steps.${name}.parallel[${bi}].model must be a string`);
          }
          if (b.effort !== undefined && !VALID_EFFORTS.has(b.effort as EffortLevel)) {
            return errVal(`steps.${name}.parallel[${bi}].effort must be low|medium|high|xhigh|max`);
          }
          if (b.advisory !== undefined && typeof b.advisory !== 'boolean') {
            return errVal(`steps.${name}.parallel[${bi}].advisory must be a boolean`);
          }
        }
      }

      if (isCommandDeclaration) {
        const prefix = `steps.${name}`;
        if (builtInNames.has(name as StepName)) {
          return errVal(`${prefix} cannot override a built-in step as a BUILD command`);
        }
        if (!isBuildCommand) {
          return errVal(`${prefix}.at must be "before_build_pre_check" for a BUILD command`);
        }
        const allowed = new Set(['at', 'command', 'timeout_seconds', 'commit']);
        for (const key of Object.keys(cfg)) {
          if (!allowed.has(key)) return errVal(`${prefix}.${key} is not valid for BUILD commands`);
        }
        if (typeof cfg.command !== 'string' || cfg.command.trim() === '') {
          return errVal(`${prefix}.command must be a non-empty string`);
        }
        if (
          cfg.timeout_seconds !== undefined &&
          (!Number.isInteger(cfg.timeout_seconds) || (cfg.timeout_seconds as number) <= 0)
        ) {
          return errVal(`${prefix}.timeout_seconds must be a positive integer`);
        }
        if (cfg.commit !== undefined && typeof cfg.commit !== 'boolean') {
          return errVal(`${prefix}.commit must be a boolean`);
        }
        const suite = isPlainObject(obj.test_suite) ? obj.test_suite : undefined;
        if (!Array.isArray(suite?.pre_check) || suite.pre_check.length === 0) {
          return errVal('test_suite.pre_check must be configured for BUILD commands');
        }
      } else if (isCustom) {
        if (cfg.completion_artifact !== undefined) {
          const field = `steps.${name}.completion_artifact`;
          if (typeof cfg.completion_artifact !== 'string' || cfg.completion_artifact.trim() === '') {
            return errVal(`${field} must be a non-empty string`);
          }
          const artifact = cfg.completion_artifact;
          if (isAbsolute(artifact)) return errVal(`${field} must be repository-relative`);
          if (!artifact.startsWith('.pipeline/')) {
            return errVal(`${field} must be under .pipeline/`);
          }
          if (artifact.split(/[\\/]/).includes('..')) {
            return errVal(`${field} must not contain traversal segments`);
          }
          if (/[*?[\]{}]/.test(artifact)) {
            return errVal(`${field} must be an exact file path without glob syntax`);
          }
          if (artifact.endsWith('/')) {
            return errVal(`${field} must name a file under .pipeline/`);
          }
          if (normalize(artifact) !== artifact) return errVal(`${field} must be normalized`);
        }

        // Custom steps need `after` and either a top-level skill or parallel branches.
        if (typeof cfg.after !== 'string') {
          return errVal(`Custom step "${name}" requires 'after: <existing-step>'`);
        }
        const afterTarget = cfg.after as string;
        const isBuiltIn = builtInNames.has(afterTarget as StepName);
        if (buildCommandNames.has(afterTarget)) {
          return errVal(`Custom step "${name}" cannot reference BUILD command "${afterTarget}" in after`);
        }
        const isSiblingCustom = customStepNames.has(afterTarget) && afterTarget !== name;
        if (!isBuiltIn && !isSiblingCustom) {
          return errVal(`Custom step "${name}" references unknown after target: "${afterTarget}"`);
        }
        if ((!Array.isArray(cfg.parallel) || cfg.parallel.length === 0) && typeof cfg.skill !== 'string') {
          return errVal(`Custom step "${name}" requires 'skill: <path-to-SKILL.md>'`);
        }
        if (cfg.enforcement !== undefined && !VALID_ENFORCEMENTS.has(cfg.enforcement as EnforcementLevel)) {
          return errVal(`Custom step "${name}".enforcement must be structural|advisory|gating`);
        }
        if (cfg.disable === true) {
          const skipAuthorityError = stepSkipAuthorityError(
            { enforcement: cfg.enforcement as EnforcementLevel },
            name,
            'disable',
          );
          if (skipAuthorityError) return errVal(skipAuthorityError);
        }
        if (projectRoot && typeof cfg.skill === 'string') {
          const skillPath = isAbsolute(cfg.skill) ? cfg.skill : resolvePath(projectRoot, cfg.skill);
          if (!existsSync(skillPath)) {
            return errVal(`Custom step "${name}" skill file not found: ${skillPath}`);
          }
        }
      } else {
        // Built-in step: 'after' / 'enforcement' are not permitted — they're
        // built-in-step-only fields. Fail fast so the user sees the bad key.
        if (cfg.after !== undefined) {
          return errVal(`steps.${name}.after is not valid for built-in steps`);
        }
        if (cfg.enforcement !== undefined) {
          return errVal(`steps.${name}.enforcement is not valid for built-in steps`);
        }
        if (cfg.completion_artifact !== undefined) {
          return errVal(`steps.${name}.completion_artifact is not valid for built-in steps`);
        }
        if (cfg.gate !== undefined) {
          return errVal(`steps.${name}.gate is valid for custom steps only`);
        }
        if (cfg.kickback_target !== undefined) {
          return errVal(`steps.${name}.kickback_target is valid for custom steps only`);
        }

        // Disabling a gating/structural built-in is not allowed, unless the
        // step definition explicitly opts in via `configDisableAllowed`
        // (per-step, deliberate — an explicit committed config disable is not
        // the silent-skip failure mode the gating promotion guards against).
        // Structural steps can never be disabled.
        if (cfg.disable === true) {
          const skipAuthorityError = stepSkipAuthorityError(def, name, 'disable');
          if (skipAuthorityError) {
            return errVal(skipAuthorityError);
          }
        }
      }
    }
  }

  // complexity
  if (obj.complexity !== undefined) {
    if (!isPlainObject(obj.complexity)) {
      return errVal('complexity must be an object');
    }
    const cx = obj.complexity as Record<string, unknown>;
    for (const key of Object.keys(cx)) {
      return errVal(`Unknown key in complexity: "${key}"`);
    }
  }

  // conductor (user-level global state)
  if (opts.source === 'project' && 'conductor' in obj) {
    return errVal(
      `conductor must not be set in a project config (${projectConfigPath(projectRoot ?? '.')}): ` +
        'it is per-user update-check state. Move conductor to your user config at ~/.ai-conductor/config.yml.',
    );
  }
  if (obj.conductor !== undefined) {
    const err = validateConductorBlock(obj.conductor);
    if (err) return { ok: false, error: err };
  }

  // markdown_viewer
  if (obj.markdown_viewer !== undefined) {
    const err = validateMarkdownViewerBlock(obj.markdown_viewer);
    if (err) return { ok: false, error: err };
  }

  // mermaid_renderer
  if (obj.mermaid_renderer !== undefined) {
    const err = validateMermaidRendererBlock(obj.mermaid_renderer);
    if (err) return { ok: false, error: err };
  }

  // assess
  if (obj.assess !== undefined) {
    const err = validateAssessBlock(obj.assess);
    if (err) return { ok: false, error: err };
  }

  // daemon_verbose — controls default-off verbose skip logging in gate-writeback.
  // Absent is allowed; the default-off behavior is applied at the wiring site.
  if (obj.daemon_verbose !== undefined && typeof obj.daemon_verbose !== 'boolean') {
    return errVal('daemon_verbose must be a boolean');
  }

  // reconcile_parked_auto_cleanup — parked feature worktree cleanup policy.
  // Absent → enabled by default; malformed values are hard configuration errors.
  if (obj.reconcile_parked_auto_cleanup !== undefined) {
    if (typeof obj.reconcile_parked_auto_cleanup !== 'boolean') {
      return errVal('reconcile_parked_auto_cleanup must be a boolean');
    }
  } else if (materializeDefaults) {
    obj.reconcile_parked_auto_cleanup = true;
  }

  // reclaim_merged_worktrees — merged feature worktree reclamation policy.
  // Absent → enabled by default; malformed values are hard configuration errors.
  if (obj.reclaim_merged_worktrees !== undefined) {
    if (typeof obj.reclaim_merged_worktrees !== 'boolean') {
      return errVal('reclaim_merged_worktrees must be a boolean');
    }
  } else if (materializeDefaults) {
    obj.reclaim_merged_worktrees = true;
  }

  // mergeable_autoresolve
  if (obj.mergeable_autoresolve !== undefined) {
    const err = validateMergeableAutoresolveBlock(obj.mergeable_autoresolve);
    if (err) return { ok: false, error: err };
  }

  // stacked_prs — opt-in stacked pull requests.
  if (obj.stacked_prs !== undefined) {
    const err = validateStackedPrsBlock(obj.stacked_prs);
    if (err) return { ok: false, error: err };
  }

  // acceptance_spec_globs — list of extra globs for the acceptance_specs gate.
  if (obj.acceptance_spec_globs !== undefined) {
    if (!Array.isArray(obj.acceptance_spec_globs)) {
      return errVal('acceptance_spec_globs must be an array of strings');
    }
    if (!obj.acceptance_spec_globs.every((g) => typeof g === 'string')) {
      return errVal('acceptance_spec_globs must contain only strings');
    }
  }

  // visualizers — configured visualizer plugin names.
  if (obj.visualizers !== undefined) {
    if (!Array.isArray(obj.visualizers)) {
      return errVal('visualizers must be an array of strings');
    }
    if (!obj.visualizers.every((name) => typeof name === 'string')) {
      return errVal('visualizers must contain only strings');
    }
  }

  // test_suite — the project-owned aggregate verification operation.
  if (obj.test_suite !== undefined) {
    const err = validateTestSuiteBlock(obj.test_suite, projectRoot, materializeDefaults);
    if (err) return { ok: false, error: err };
  }

  // spec_owner — the daemon operator identity (owner-gate, FR-1). Naming
  // boundary (ADR-1): the operator concept, never the lock holder.
  //
  // Anti-leak guard (D2 / Story 2): operator identity is MACHINE-scoped — it may
  // only live in the user config (~/.ai-conductor/config.yml). A `spec_owner`
  // committed into a shared PROJECT config would leak one operator's identity to
  // everyone who pulls (mergeConfigs gives project precedence). So on the
  // project-source path a PRESENT key — blank or not — is a hard rejection that
  // names the file and the fix. On the merged/user path spec_owner is legitimate
  // (that is exactly where identity is sourced), so only the type is checked.
  if (opts.source === 'project') {
    if ('spec_owner' in obj) {
      return errVal(
        `spec_owner must not be set in a project config (${projectConfigPath(
          projectRoot ?? '.',
        )}): it would leak your operator identity to everyone who pulls the repo. ` +
          'Move spec_owner to your user config at ~/.ai-conductor/config.yml.',
      );
    }
  } else if (obj.spec_owner !== undefined && typeof obj.spec_owner !== 'string') {
    return errVal('spec_owner must be a string');
  }

  // The bot token location is machine-scoped for the same reason as the
  // operator identity: a project config must never point collaborators at one
  // user's credential file.
  if (opts.source === 'project' && 'github_bot' in obj) {
    return errVal(
      `github_bot must not be set in a project config (${projectConfigPath(projectRoot ?? '.')}): ` +
        'Move github_bot to your user config at ~/.ai-conductor/config.yml.',
    );
  }
  if (obj.github_bot !== undefined) {
    if (typeof obj.github_bot !== 'object' || obj.github_bot === null || Array.isArray(obj.github_bot)) {
      return errVal('github_bot must be an object');
    }
    const bot = obj.github_bot as Record<string, unknown>;
    for (const key of Object.keys(bot)) {
      if (key !== 'token_file') return errVal(`Unknown github_bot key: "${key}"`);
    }
    if (typeof bot.token_file !== 'string') return errVal('github_bot.token_file must be a string');
  }

  // owner_gate_cutover — the grandfather cutover instant (owner-gate, FR-10).
  // CONTRACT: a malformed (unparseable) date is REJECTED with a clear error,
  // never silently defaulted — an un-owned spec must never be misclassified as
  // buildable/skippable because the operator fat-fingered the cutover. A MISSING
  // cutover is allowed; the documented default (no grandfather window → un-owned
  // specs are indeterminate and skipped) is applied at the daemon wiring site.
  if (obj.owner_gate_cutover !== undefined) {
    if (typeof obj.owner_gate_cutover !== 'string') {
      return errVal('owner_gate_cutover must be an ISO-8601 date string');
    }
    if (Number.isNaN(Date.parse(obj.owner_gate_cutover))) {
      return errVal(
        `owner_gate_cutover is not a parseable date: "${obj.owner_gate_cutover}". ` +
          'Use an ISO-8601 instant (e.g. 2026-06-30T00:00:00Z).',
      );
    }
  }

  // attribution_audit_sample_pct — audit sampling percentage [0, 100]
  // (Task 11). Numeric type required; out-of-range values are clamped with
  // a startup warning. Absent → defaults to 10.
  if (obj.attribution_audit_sample_pct !== undefined) {
    if (typeof obj.attribution_audit_sample_pct !== 'number') {
      return errVal('attribution_audit_sample_pct must be a number');
    }
    // Clamp to [0, 100] with warning
    if (obj.attribution_audit_sample_pct < 0 || obj.attribution_audit_sample_pct > 100) {
      const clamped = Math.max(0, Math.min(100, obj.attribution_audit_sample_pct));
      warnings.push(`attribution_audit_sample_pct out of range [0, 100]; clamped to ${clamped}.`);
      obj.attribution_audit_sample_pct = clamped;
    }
  } else if (materializeDefaults) {
    // Absent → default to 10
    obj.attribution_audit_sample_pct = 10;
  }

  // validation_concurrency — bounds the validation-phase fan-out. Absent →
  // engine default (no override). Numeric type required.
  if (obj.validation_concurrency !== undefined) {
    if (typeof obj.validation_concurrency !== 'number') {
      return errVal('validation_concurrency must be a number');
    }
  }

  // daemon_concurrency — daemon feature-executor pool width. A zero-width,
  // fractional, or non-finite pool cannot make progress, so fail at startup
  // rather than silently reducing it to the serial default.
  if (obj.daemon_concurrency !== undefined) {
    if (
      typeof obj.daemon_concurrency !== 'number' ||
      !Number.isFinite(obj.daemon_concurrency) ||
      !Number.isInteger(obj.daemon_concurrency) ||
      obj.daemon_concurrency < 1
    ) {
      return errVal('daemon_concurrency must be an integer in the accepted range [1, ∞)');
    }
  }

  // supervisor_max_stale_hours — age cap before a stale supervisor stops
  // claiming and drains. Bad operator input must not disable that recovery
  // path, so retain the bounded default and make the fallback visible.
  if (
    obj.supervisor_max_stale_hours !== undefined &&
    (typeof obj.supervisor_max_stale_hours !== 'number' ||
      !Number.isFinite(obj.supervisor_max_stale_hours) ||
      obj.supervisor_max_stale_hours <= 0)
  ) {
    warnings.push(
      `supervisor_max_stale_hours has invalid value ${JSON.stringify(obj.supervisor_max_stale_hours)}, falling back to 24.`,
    );
    obj.supervisor_max_stale_hours = 24;
  } else if (obj.supervisor_max_stale_hours === undefined && materializeDefaults) {
    obj.supervisor_max_stale_hours = 24;
  }

  // daemon_heap_limit_mb — V8's old-space cap must leave enough room for a
  // viable daemon while remaining an exact megabyte count for NODE_OPTIONS.
  if (obj.daemon_heap_limit_mb !== undefined) {
    if (
      typeof obj.daemon_heap_limit_mb !== 'number' ||
      !Number.isFinite(obj.daemon_heap_limit_mb) ||
      !Number.isInteger(obj.daemon_heap_limit_mb) ||
      obj.daemon_heap_limit_mb < 256
    ) {
      return errVal('daemon_heap_limit_mb must be an integer in the accepted range [256, ∞)');
    }
  }

  // daemon_heap_dump_threshold_mb / daemon_heap_dump_retention — the heap
  // snapshot trigger and the number of snapshots kept under .daemon/heap/.
  for (const key of ['daemon_heap_dump_threshold_mb', 'daemon_heap_dump_retention'] as const) {
    const value = obj[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 1)) {
      return errVal(`${key} must be an integer in the accepted range [1, ∞)`);
    }
  }

  // harness_self_host — self-host guardrail activation override + per-gate
  // toggles (adr-2026-06-30-self-host-detection-seam / TR-11). Absent → safe
  // default (auto-detect, all gates on) applied by resolveSelfHostConfig.
  if (obj.harness_self_host !== undefined) {
    const err = validateSelfHostBlock(obj.harness_self_host);
    if (err) return { ok: false, error: err };
  }

  // model_fallback_ladder — ordered fallback model list (model-availability-
  // fallback-ladder). Must be an array of non-empty strings; empty array is
  // valid (means no fallback).
  if (obj.model_fallback_ladder !== undefined) {
    if (!Array.isArray(obj.model_fallback_ladder)) {
      return errVal('model_fallback_ladder must be an array of strings');
    }
    for (const entry of obj.model_fallback_ladder) {
      if (typeof entry !== 'string' || entry === '') {
        return errVal('model_fallback_ladder must contain only non-empty strings');
      }
    }
  }

  // auto_restart_on_stale_engine — daemon auto-restart on stale engine.
  // Contract (total — never throws, never undefined):
  //   C1  absent / null → false (no warning)
  //   C2  true or false → that value (no warning)
  //   C3  other value → false + one warning
  if (obj.auto_restart_on_stale_engine !== undefined && obj.auto_restart_on_stale_engine !== null) {
    if (typeof obj.auto_restart_on_stale_engine === 'boolean') {
      // C2: valid boolean — accept as-is, no warning
      // obj.auto_restart_on_stale_engine is already correct
    } else {
      // C3: invalid value — log warning and resolve to false
      warnings.push(
        `auto_restart_on_stale_engine has invalid value ${JSON.stringify(obj.auto_restart_on_stale_engine)}, falling back to false.`,
      );
      obj.auto_restart_on_stale_engine = false;
    }
  } else if (obj.auto_restart_on_stale_engine === null || materializeDefaults) {
    // C1: absent or null → false without warning
    obj.auto_restart_on_stale_engine = false;
  }

  // engine_refresh_min_interval_seconds — minimum interval between engine
  // refresh (origin fetch) attempts, in seconds. Contract (total — never
  // throws, never undefined):
  //   C1  absent / null → 300 (default, no warning)
  //   C2  finite positive number → that value (no warning)
  //   C3  other value (non-numeric, non-finite, zero, or negative) → 300
  //       + one warning
  if (obj.engine_refresh_min_interval_seconds !== undefined && obj.engine_refresh_min_interval_seconds !== null) {
    if (
      typeof obj.engine_refresh_min_interval_seconds === 'number' &&
      Number.isFinite(obj.engine_refresh_min_interval_seconds) &&
      obj.engine_refresh_min_interval_seconds > 0
    ) {
      // C2: valid — accept as-is
    } else {
      // C3: invalid value — log warning and resolve to default
      warnings.push(
        `engine_refresh_min_interval_seconds has invalid value ${JSON.stringify(obj.engine_refresh_min_interval_seconds)}, falling back to 300.`,
      );
      obj.engine_refresh_min_interval_seconds = 300;
    }
  } else if (obj.engine_refresh_min_interval_seconds === null || materializeDefaults) {
    // C1: absent or null → 300 without warning
    obj.engine_refresh_min_interval_seconds = 300;
  }

  // codex_doctor_timeout_seconds — bounded readiness check timeout. Absent
  // values default to 10 seconds; supplied values must be finite and positive.
  if (obj.codex_doctor_timeout_seconds !== undefined) {
    if (
      typeof obj.codex_doctor_timeout_seconds !== 'number' ||
      !Number.isFinite(obj.codex_doctor_timeout_seconds) ||
      obj.codex_doctor_timeout_seconds <= 0 ||
      !Number.isFinite(obj.codex_doctor_timeout_seconds * 1_000)
    ) {
      return errVal('codex_doctor_timeout_seconds must be a finite positive number representable in milliseconds');
    }
  } else if (materializeDefaults) {
    obj.codex_doctor_timeout_seconds = 10;
  }

  // step_heartbeat_stall_minutes is a deprecated compatibility no-op. Retain
  // finite legacy values so older configs continue to load, but never resolve
  // this key into termination authority or provider preparation timeout.
  if (obj.step_heartbeat_stall_minutes !== undefined && obj.step_heartbeat_stall_minutes !== null) {
    if (typeof obj.step_heartbeat_stall_minutes !== 'number' || !Number.isFinite(obj.step_heartbeat_stall_minutes)) {
      warnings.push(
        `step_heartbeat_stall_minutes is a deprecated compatibility no-op; invalid value ${JSON.stringify(obj.step_heartbeat_stall_minutes)} is ignored. It grants no termination authority and is never used as provider_preparation_timeout_minutes.`,
      );
      delete obj.step_heartbeat_stall_minutes;
    } else {
      warnings.push(
        'step_heartbeat_stall_minutes is a deprecated compatibility no-op. It grants no termination authority and is never used as provider_preparation_timeout_minutes.',
      );
    }
  }

  // provider_preparation_timeout_minutes — lifecycle deadline, in minutes,
  // before a provider process is spawned. 0 and negative values deliberately
  // opt out; only non-finite or non-numeric values are invalid. Left unset
  // when absent so the resolver applies its independent five-minute default.
  if (obj.provider_preparation_timeout_minutes !== undefined && obj.provider_preparation_timeout_minutes !== null) {
    if (
      typeof obj.provider_preparation_timeout_minutes !== 'number' ||
      !Number.isFinite(obj.provider_preparation_timeout_minutes)
    ) {
      warnings.push(
        `provider_preparation_timeout_minutes has invalid value ${JSON.stringify(obj.provider_preparation_timeout_minutes)}, falling back to the default (5).`,
      );
      delete obj.provider_preparation_timeout_minutes;
    }
  }

  // mergeable_autoresolve — auto-resolve merge conflicts on open PRs.
  // Apply defaults: enabled defaults to false, cooldownMinutes defaults to 60,
  // suiteCommand remains undefined if not provided.
  if (obj.mergeable_autoresolve !== undefined && isPlainObject(obj.mergeable_autoresolve)) {
    const block = obj.mergeable_autoresolve as Record<string, unknown>;
    if (block.enabled === undefined) {
      block.enabled = false;
    }
    if (block.cooldownMinutes === undefined) {
      block.cooldownMinutes = 60;
    }
    // suiteCommand is optional and remains undefined if not provided
  }

  // stacked_prs — defaults apply only when the block is present.
  if (obj.stacked_prs !== undefined && isPlainObject(obj.stacked_prs)) {
    const block = obj.stacked_prs as Record<string, unknown>;
    if (block.enabled === undefined) {
      block.enabled = false;
    }
    if (block.route_whole_feature_fixes === undefined) block.route_whole_feature_fixes = true;
    if (block.execute_audit_on_leaf === undefined) block.execute_audit_on_leaf = false;
    if (block.max_slices === undefined) {
      block.max_slices = 1;
    } else if ((block.max_slices as number) > 5) {
      warnings.push(
        `stacked_prs.max_slices is ${block.max_slices}; values above 5 may make stacked delivery harder to review.`,
      );
    }
  }
  if (obj.stacked_prs === undefined)
    obj.stacked_prs = { route_whole_feature_fixes: true, execute_audit_on_leaf: false };

  // build_progress — intra-step build progress event cadence knobs.
  if (obj.otel !== undefined && isPlainObject(obj.otel)) {
    const otel = normalizeKeyedBlock(
      'otel',
      obj.otel,
      CONFIG_CONSUMER_KEY_SETS.otel.map((key) => ({
        key,
        isValid: (value: unknown) => key !== 'spool' || isPlainObject(value),
      })),
      warnings,
    );
    if (otel.spool !== undefined && isPlainObject(otel.spool)) {
      otel.spool = normalizeKeyedBlock(
        'otel.spool',
        otel.spool,
        CONFIG_CONSUMER_KEY_SETS['otel.spool'].map((key) => ({
          key,
          // Preserve any supplied max_bytes value for resolveOtelConfig(), which
          // owns the range/type error and disables telemetry safely.
          isValid: (value: unknown) => (key === 'enabled' ? typeof value === 'boolean' : value !== undefined),
        })),
        warnings,
      );
    }
    obj.otel = otel;
  }

  if (obj.build_progress !== undefined) {
    const err = validateBuildProgressBlock(obj.build_progress);
    if (err) return { ok: false, error: err };
  }

  if (obj.provider_dead_turn !== undefined) {
    const err = validateProviderDeadTurnBlock(obj.provider_dead_turn);
    if (err) return { ok: false, error: err };
  }

  // provider_stream — live provider-observation cadence. A zero or negative
  // interval deliberately requests the documented default rather than a busy loop.
  if (obj.provider_stream !== undefined) {
    const err = validateProviderStreamBlock(obj.provider_stream);
    if (err) return { ok: false, error: err };
  }
  if (obj.provider_stream !== undefined || materializeDefaults) {
    const configured = obj.provider_stream as Record<string, unknown> | undefined;
    const minInterval = configured?.min_interval_ms;
    obj.provider_stream = {
      min_interval_ms:
        typeof minInterval === 'number' && Number.isFinite(minInterval) && minInterval > 0
          ? minInterval
          : DEFAULT_PROVIDER_STREAM_MIN_INTERVAL_MS,
    };
  }

  // prd_audit — bounded remediation policy. Every validated config carries
  // the defaults so the later remediation router has one authoritative cap.
  {
    const err = validatePrdAuditBlock(obj.prd_audit);
    if (err) return { ok: false, error: err };
    if (obj.prd_audit !== undefined || materializeDefaults) {
      obj.prd_audit = resolvePrdAuditBlock(obj.prd_audit);
    }
  }

  {
    const err = validatePlanReviewBlock(obj.plan_review);
    if (err) return { ok: false, error: err };
  }

  // architecture_review_as_built — per-check tier overrides and bounded
  // remediation policy. Defaults keep the remediation path enabled with one
  // lap unless the project opts out or raises the cap.
  {
    const err = validateArchitectureReviewAsBuiltBlock(obj.architecture_review_as_built);
    if (err) return { ok: false, error: err };
    if (obj.architecture_review_as_built !== undefined || materializeDefaults) {
      obj.architecture_review_as_built = resolveArchitectureReviewAsBuiltBlock(obj.architecture_review_as_built);
    }
  }

  // build_review — default-on judgement gate at the build → manual_test seam
  // (replacement completion authority, #773 Task 4).
  // Contract (total — never throws, never undefined):
  //   C1  absent / null → { enabled: true } (no warning)
  //   C2  { enabled: true|false } → as given (no warning)
  //   C3  malformed values warn and are omitted; valid sibling keys are kept.
  if (obj.build_review !== undefined && obj.build_review !== null) {
    if (isPlainObject(obj.build_review)) {
      const br = normalizeKeyedBlock(
        'build_review',
        obj.build_review,
        CONFIG_CONSUMER_KEY_SETS.build_review.map((key) => ({
          key,
          isValid: (value: unknown) => {
            if (key === 'enabled' || key === 'scopeContainmentEnforced' || key === 'fileDeferredFindingIssues') {
              return typeof value === 'boolean';
            }
            if (key === 'adjudication' || key === 'custom_rubrics') return true;
            return key === 'perTaskFloor' || key === 'maxParallel' || key === 'rubrics';
          },
        })),
        warnings,
      );
      if (Object.hasOwn(br, 'perTaskFloor')) {
        warnings.push(`build_review.perTaskFloor is retired and ignored (${DEPRECATED_BUILD_REVIEW_ADR}).`);
        deprecatedKeys.push({
          key: 'build_review.perTaskFloor',
          adr: DEPRECATED_BUILD_REVIEW_ADR,
        });
        delete br.perTaskFloor;
      }
      const rubricInput = br.rubrics;
      const adjudicationError = validateBuildReviewAdjudication(br.adjudication);
      if (adjudicationError) return { ok: false, error: adjudicationError };
      const rubricError = validateBuildReviewRubrics(br.maxParallel, rubricInput, warnings, deprecatedKeys);
      if (rubricError) return { ok: false, error: rubricError };
      const adjudicationEnabled = (br.adjudication as Record<string, unknown> | undefined)?.enabled !== false;
      const customRubricError = validateBuildReviewCustomRubrics(br.custom_rubrics, adjudicationEnabled);
      if (customRubricError) return { ok: false, error: customRubricError };
      const activeRubricInput = isPlainObject(rubricInput)
        ? Object.fromEntries(
            Object.entries(rubricInput).filter(([rubricId]) => !DEPRECATED_BUILD_REVIEW_RUBRIC_ID_SET.has(rubricId)),
          )
        : undefined;
      const resolvedBuildReview = {
        ...br,
        enabled: typeof br.enabled === 'boolean' ? br.enabled : true,
        maxParallel: typeof br.maxParallel === 'number' ? br.maxParallel : 4,
        adjudication: {
          enabled:
            typeof (br.adjudication as Record<string, unknown> | undefined)?.enabled === 'boolean'
              ? (br.adjudication as Record<string, boolean>).enabled
              : true,
        },
        rubrics: Object.fromEntries(
          BUILD_REVIEW_RUBRIC_IDS.map((rubricId) => [
            rubricId,
            {
              ...((activeRubricInput as Record<string, Record<string, unknown>> | undefined)?.[rubricId] ?? {}),
              enabled:
                typeof (activeRubricInput as Record<string, Record<string, unknown>> | undefined)?.[rubricId]
                  ?.enabled === 'boolean'
                  ? (activeRubricInput as Record<string, Record<string, unknown>>)[rubricId].enabled
                  : BUILD_REVIEW_RUBRIC_DEFAULT_ENABLED[rubricId],
            },
          ]),
        ),
      };
      obj.build_review = resolvedBuildReview;
    } else {
      warnings.push(`build_review has invalid value ${JSON.stringify(obj.build_review)}, falling back to enabled.`);
      obj.build_review = {
        enabled: true,
        maxParallel: 4,
        adjudication: { enabled: true },
        rubrics: Object.fromEntries(
          BUILD_REVIEW_RUBRIC_IDS.map((rubricId) => [
            rubricId,
            { enabled: BUILD_REVIEW_RUBRIC_DEFAULT_ENABLED[rubricId] },
          ]),
        ),
      };
    }
  } else if (obj.build_review === null || materializeDefaults) {
    obj.build_review = {
      enabled: true,
      maxParallel: 4,
      adjudication: { enabled: true },
      rubrics: Object.fromEntries(
        BUILD_REVIEW_RUBRIC_IDS.map((rubricId) => [
          rubricId,
          { enabled: BUILD_REVIEW_RUBRIC_DEFAULT_ENABLED[rubricId] },
        ]),
      ),
    };
  }

  // ci_watch — CI watch feature (adr-2026-07-07-ship-ci-feedback-loop).
  // Contract (total — never throws, never undefined):
  //   C1  absent / null → { enabled: true } (no warning)
  //   C2  { enabled: true|false } → as given (no warning)
  //   C3  malformed values warn and are omitted; valid sibling keys are kept.
  if (obj.ci_watch !== undefined && obj.ci_watch !== null) {
    if (isPlainObject(obj.ci_watch)) {
      const cw = normalizeKeyedBlock(
        'ci_watch',
        obj.ci_watch,
        CONFIG_CONSUMER_KEY_SETS.ci_watch.map((key) => ({
          key,
          isValid: (value: unknown) =>
            key === 'enabled'
              ? typeof value === 'boolean'
              : typeof value === 'number' && Number.isFinite(value) && value >= 0,
        })),
        warnings,
      );
      obj.ci_watch = {
        ...cw,
        enabled: typeof cw.enabled === 'boolean' ? cw.enabled : true,
      };
    } else {
      warnings.push(`ci_watch has invalid value ${JSON.stringify(obj.ci_watch)}, falling back to enabled.`);
      obj.ci_watch = { enabled: true };
    }
  } else if (obj.ci_watch === null || materializeDefaults) {
    obj.ci_watch = { enabled: true };
  }

  // build_progress_halt — progress-aware build halt/park decision.
  {
    const resolvedMaxRetries =
      typeof (obj.defaults as Record<string, unknown> | undefined)?.max_retries === 'number'
        ? ((obj.defaults as Record<string, unknown>).max_retries as number)
        : FALLBACK_RETRIES;
    const err = validateBuildProgressHaltBlock(obj.build_progress_halt, resolvedMaxRetries);
    if (err) return { ok: false, error: err };
    if (obj.build_progress_halt !== undefined || materializeDefaults) {
      obj.build_progress_halt = resolveBuildProgressHaltBlock(obj.build_progress_halt);
    }
  }

  // kickback_escalation — kickback→build no-op escalation (D2).
  // Contract (total — never throws, never undefined):
  //   K1  absent / null → { enabled: true } (no warning)
  //   K2  { enabled: true|false } → as given (no warning)
  //   K3  malformed (non-object, unknown key, or non-boolean enabled) →
  //       { enabled: true } without warning (fail-safe)
  if (obj.kickback_escalation !== undefined && obj.kickback_escalation !== null) {
    if (isPlainObject(obj.kickback_escalation)) {
      const ke = obj.kickback_escalation as Record<string, unknown>;
      const unknownKey = Object.keys(ke).find(
        (key) => !new Set<string>(CONFIG_CONSUMER_KEY_SETS.kickback_escalation).has(key),
      );
      if (unknownKey !== undefined) {
        obj.kickback_escalation = { enabled: true };
      } else if (ke.enabled === undefined) {
        obj.kickback_escalation = { enabled: true };
      } else if (typeof ke.enabled === 'boolean') {
        obj.kickback_escalation = { enabled: ke.enabled };
      } else {
        obj.kickback_escalation = { enabled: true };
      }
    } else {
      obj.kickback_escalation = { enabled: true };
    }
  } else if (obj.kickback_escalation === null || materializeDefaults) {
    obj.kickback_escalation = { enabled: true };
  }

  // cumulative_kickback_bound — cumulative build-review convergence bound.
  // Contract (total — never throws, never undefined):
  //   K1  absent / null → { enabled: true } (no warning)
  //   K2  { enabled: true|false } → as given (no warning)
  //   K3  malformed (non-object, unknown key, or non-boolean enabled) →
  //       { enabled: true } without warning (fail-safe)
  if (obj.cumulative_kickback_bound !== undefined && obj.cumulative_kickback_bound !== null) {
    if (isPlainObject(obj.cumulative_kickback_bound)) {
      const cb = obj.cumulative_kickback_bound as Record<string, unknown>;
      const unknownKey = Object.keys(cb).find(
        (key) => !new Set<string>(CONFIG_CONSUMER_KEY_SETS.cumulative_kickback_bound).has(key),
      );
      if (unknownKey !== undefined) {
        obj.cumulative_kickback_bound = { enabled: true };
      } else if (cb.enabled === undefined) {
        obj.cumulative_kickback_bound = { enabled: true };
      } else if (typeof cb.enabled === 'boolean') {
        obj.cumulative_kickback_bound = { enabled: cb.enabled };
      } else {
        obj.cumulative_kickback_bound = { enabled: true };
      }
    } else {
      obj.cumulative_kickback_bound = { enabled: true };
    }
  } else if (obj.cumulative_kickback_bound === null || materializeDefaults) {
    obj.cumulative_kickback_bound = { enabled: true };
  }

  // gate_code_validity — gate-verdict code-validity preservation kill-switch.
  {
    const err = validateGateCodeValidityBlock(obj.gate_code_validity);
    if (err) return { ok: false, error: err };
    if (obj.gate_code_validity !== undefined || materializeDefaults) {
      obj.gate_code_validity = resolveGateCodeValidityBlock(obj.gate_code_validity);
    }
  }

  // retry_routing — retry classify rerun-vs-route kill-switch.
  {
    const err = validateRetryRoutingBlock(obj.retry_routing);
    if (err) return { ok: false, error: err };
    if (obj.retry_routing !== undefined || materializeDefaults) {
      obj.retry_routing = resolveRetryRoutingBlock(obj.retry_routing);
    }
  }

  // feature_applicability — project-only, default-off feature-step opt-in.
  {
    const err = validateFeatureApplicabilityBlock(obj.feature_applicability);
    if (err) return { ok: false, error: err };
  }

  const modelIdSyntaxErr = validateProviderModelIdSyntax(obj as HarnessConfig);
  if (modelIdSyntaxErr) return { ok: false, error: modelIdSyntaxErr };

  const configuredModelErrors = validateRequiredProviderModelConfigs(obj as HarnessConfig);
  if (configuredModelErrors.length > 0) return errVal(configuredModelErrors.join('; '));

  return { ok: true, config: obj as HarnessConfig, warnings, deprecatedKeys };
}

const SELF_HOST_ACTIVATIONS = new Set(['auto', 'force_on', 'force_off']);
const SELF_HOST_GATE_KEYS = ['sandbox_build_env', 'live_containment', 'version_approval_gate', 'release_artifact_gate'];

function validateSelfHostBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'harness_self_host must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.harness_self_host);
  for (const k of Object.keys(obj)) {
    // Reject unknown keys so a typo'd gate name surfaces instead of silently
    // leaving that gate at its (enabled) default — TR-11 negative path.
    if (!allowed.has(k)) {
      return { type: 'validation_error', message: `Unknown key in harness_self_host: "${k}"` };
    }
  }
  if (
    obj.version_freeze !== undefined &&
    (typeof obj.version_freeze !== 'string' || obj.version_freeze.trim() === '')
  ) {
    return {
      type: 'validation_error',
      message: 'harness_self_host.version_freeze must be a non-empty string (the frozen version)',
    };
  }
  if (obj.activation !== undefined && !SELF_HOST_ACTIVATIONS.has(obj.activation as string)) {
    return {
      type: 'validation_error',
      message: 'harness_self_host.activation must be auto | force_on | force_off',
    };
  }
  for (const k of SELF_HOST_GATE_KEYS) {
    if (obj[k] !== undefined && typeof obj[k] !== 'boolean') {
      return {
        type: 'validation_error',
        message: `harness_self_host.${k} must be a boolean`,
      };
    }
  }
  if (obj.auth_park_timeout_minutes !== undefined && typeof obj.auth_park_timeout_minutes !== 'number') {
    return {
      type: 'validation_error',
      message: 'harness_self_host.auth_park_timeout_minutes must be a number',
    };
  }
  if (obj.build_auth !== undefined) {
    const err = validateBuildAuthBlock(obj.build_auth);
    if (err) return err;
  }
  return null;
}

function validateBuildAuthBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'harness_self_host.build_auth must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.harness_self_host_build_auth);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return {
        type: 'validation_error',
        message: `Unknown key in harness_self_host.build_auth: "${k}"`,
      };
    }
  }
  if (obj.mode !== undefined) {
    if (typeof obj.mode !== 'string') {
      return {
        type: 'validation_error',
        message: `harness_self_host.build_auth.mode must be a string (one of: daemon-token | api-key), got ${typeof obj.mode}`,
      };
    }
    const validModes = new Set(['daemon-token', 'api-key']);
    if (obj.mode === '' || !validModes.has(obj.mode)) {
      return {
        type: 'validation_error',
        message: `harness_self_host.build_auth.mode must be one of: daemon-token | api-key, got "${obj.mode}"`,
      };
    }
  }
  if (obj.token_path !== undefined && typeof obj.token_path !== 'string') {
    return {
      type: 'validation_error',
      message: 'harness_self_host.build_auth.token_path must be a string',
    };
  }
  return null;
}

function validatePrdAuditBlock(raw: unknown): ConfigError | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'prd_audit must be an object' };
  }

  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.prd_audit);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return { type: 'validation_error', message: `Unknown key in prd_audit: "${key}"` };
    }
  }

  const remediationLapError = validateRemediationLapCap(obj.max_remediation_laps, 'prd_audit.max_remediation_laps');
  if (remediationLapError) return remediationLapError;

  if (
    obj.max_appended_tasks !== undefined &&
    (typeof obj.max_appended_tasks !== 'number' ||
      !Number.isInteger(obj.max_appended_tasks) ||
      obj.max_appended_tasks <= 0)
  ) {
    return {
      type: 'validation_error',
      message: 'prd_audit.max_appended_tasks must be a positive integer',
    };
  }

  const ratio = obj.max_appended_ratio;
  if (ratio !== undefined && (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1)) {
    return {
      type: 'validation_error',
      message: 'prd_audit.max_appended_ratio must be a finite number in (0, 1]',
    };
  }

  if (obj.halt_on_any_plan_gap !== undefined && typeof obj.halt_on_any_plan_gap !== 'boolean') {
    return {
      type: 'validation_error',
      message: 'prd_audit.halt_on_any_plan_gap must be a boolean',
    };
  }

  return null;
}

function validatePlanReviewBlock(raw: unknown): ConfigError | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'plan_review must be an object' };
  }

  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.plan_review);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return { type: 'validation_error', message: `Unknown key in plan_review: "${key}"` };
    }
  }

  const maxPromptChars = obj.max_prompt_chars;
  if (
    maxPromptChars !== undefined &&
    (typeof maxPromptChars !== 'number' || !Number.isInteger(maxPromptChars) || maxPromptChars <= 0)
  ) {
    return {
      type: 'validation_error',
      message: 'plan_review.max_prompt_chars must be a positive integer',
    };
  }

  return null;
}

function resolvePrdAuditBlock(raw: unknown): {
  max_remediation_laps?: unknown;
  max_appended_tasks: number;
  max_appended_ratio: number;
  halt_on_any_plan_gap: boolean;
} {
  const obj = isPlainObject(raw) ? raw : {};
  return {
    ...(obj.max_remediation_laps === undefined ? {} : { max_remediation_laps: obj.max_remediation_laps }),
    max_appended_tasks:
      typeof obj.max_appended_tasks === 'number' ? obj.max_appended_tasks : PRD_AUDIT_DEFAULTS.max_appended_tasks,
    max_appended_ratio:
      typeof obj.max_appended_ratio === 'number' ? obj.max_appended_ratio : PRD_AUDIT_DEFAULTS.max_appended_ratio,
    halt_on_any_plan_gap:
      typeof obj.halt_on_any_plan_gap === 'boolean'
        ? obj.halt_on_any_plan_gap
        : PRD_AUDIT_DEFAULTS.halt_on_any_plan_gap,
  };
}

function validateArchitectureReviewAsBuiltBlock(raw: unknown): ConfigError | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    return {
      type: 'validation_error',
      message: 'architecture_review_as_built must be an object',
    };
  }

  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!new Set<string>(CONFIG_CONSUMER_KEY_SETS.architecture_review_as_built).has(key)) {
      return {
        type: 'validation_error',
        message: `Unknown key in architecture_review_as_built: "${key}"`,
      };
    }
  }

  const remediationLapError = validateRemediationLapCap(
    obj.max_remediation_laps,
    'architecture_review_as_built.max_remediation_laps',
  );
  if (remediationLapError) return remediationLapError;

  if (obj.remediation !== undefined) {
    if (!isPlainObject(obj.remediation)) {
      return {
        type: 'validation_error',
        message: 'architecture_review_as_built.remediation must be an object',
      };
    }
    const remediation = obj.remediation as Record<string, unknown>;
    for (const key of Object.keys(remediation)) {
      if (!new Set<string>(CONFIG_CONSUMER_KEY_SETS['architecture_review_as_built.remediation']).has(key)) {
        return {
          type: 'validation_error',
          message: `Unknown key in architecture_review_as_built.remediation: "${key}"`,
        };
      }
    }
    if (remediation.enabled !== undefined && typeof remediation.enabled !== 'boolean') {
      return {
        type: 'validation_error',
        message: 'architecture_review_as_built.remediation.enabled must be a boolean',
      };
    }
  }

  if (obj.checks === undefined) return null;
  if (!isPlainObject(obj.checks)) {
    return {
      type: 'validation_error',
      message: 'architecture_review_as_built.checks must be an object',
    };
  }

  for (const [checkName, policy] of Object.entries(obj.checks)) {
    const path = `architecture_review_as_built.checks.${checkName}`;
    if (!AS_BUILT_CHECK_NAMES.has(checkName)) {
      return {
        type: 'validation_error',
        message: `Unknown check in architecture_review_as_built.checks: "${checkName}"`,
      };
    }
    if (!isPlainObject(policy)) {
      return { type: 'validation_error', message: `${path} must be an object` };
    }
    for (const key of Object.keys(policy)) {
      if (!new Set<string>(CONFIG_CONSUMER_KEY_SETS['architecture_review_as_built.checks']).has(key)) {
        return { type: 'validation_error', message: `Unknown key in ${path}: "${key}"` };
      }
    }
    if (
      policy.tiers !== undefined &&
      (!Array.isArray(policy.tiers) ||
        policy.tiers.some((tier) => typeof tier !== 'string' || !VALID_COMPLEXITY_TIERS.has(tier)))
    ) {
      return {
        type: 'validation_error',
        message: `${path}.tiers must be an array containing only S, M, or L`,
      };
    }
  }

  return null;
}

function resolveArchitectureReviewAsBuiltBlock(raw: unknown): Record<string, unknown> {
  const obj = isPlainObject(raw) ? raw : {};
  const remediation = isPlainObject(obj.remediation) ? obj.remediation : {};
  return {
    ...(obj.checks === undefined ? {} : { checks: obj.checks }),
    remediation: {
      enabled:
        typeof remediation.enabled === 'boolean'
          ? remediation.enabled
          : ARCHITECTURE_REVIEW_AS_BUILT_DEFAULTS.remediation.enabled,
    },
    ...(obj.max_remediation_laps === undefined ? {} : { max_remediation_laps: obj.max_remediation_laps }),
  };
}

function validateRemediationLapCap(raw: unknown, path: string): ConfigError | null {
  if (raw === undefined || (typeof raw === 'number' && Number.isInteger(raw) && raw > 0)) {
    return null;
  }
  if (!isPlainObject(raw)) {
    return {
      type: 'validation_error',
      message: `${path} must be a positive integer or a map of S, M, L to positive integers`,
    };
  }

  for (const [tier, value] of Object.entries(raw)) {
    if (!VALID_COMPLEXITY_TIERS.has(tier)) {
      return {
        type: 'validation_error',
        message: `${path}.${tier} is an unknown tier`,
      };
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      return {
        type: 'validation_error',
        message: `${path}.${tier} must be a positive integer`,
      };
    }
  }
  return null;
}

function validateConductorBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'conductor must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.conductor);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return {
        type: 'validation_error',
        message: `Unknown key in conductor: "${k}"`,
      };
    }
  }
  if (
    obj.update_channel !== undefined &&
    obj.update_channel !== 'tagged' &&
    obj.update_channel !== 'stable' &&
    obj.update_channel !== 'main'
  ) {
    return {
      type: 'validation_error',
      message: 'conductor.update_channel must be "tagged", "stable", or "main"',
    };
  }
  if (obj.auto_check !== undefined && typeof obj.auto_check !== 'boolean') {
    return { type: 'validation_error', message: 'conductor.auto_check must be a boolean' };
  }
  if (obj.current_version !== undefined && typeof obj.current_version !== 'string') {
    return { type: 'validation_error', message: 'conductor.current_version must be a string' };
  }
  if (obj.last_checked_at !== undefined && typeof obj.last_checked_at !== 'string') {
    return { type: 'validation_error', message: 'conductor.last_checked_at must be a string' };
  }
  return null;
}

function validateAssessBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'assess must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.assess);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return { type: 'validation_error', message: `Unknown key in assess: "${k}"` };
    }
  }
  for (const k of ['stale_after_days', 'stale_after_commits']) {
    const v = obj[k];
    if (v !== undefined) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        return {
          type: 'validation_error',
          message: `assess.${k} must be a non-negative number`,
        };
      }
    }
  }
  return null;
}

function validateTestSuiteBlock(
  raw: unknown,
  projectRoot: string | undefined,
  materializeDefaults: boolean,
): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'test_suite must be an object' };
  }

  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.test_suite);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return { type: 'validation_error', message: `Unknown key in test_suite: "${key}"` };
    }
  }

  if (raw.command === undefined && raw.commands === undefined && raw.scoped_command === undefined) {
    return {
      type: 'validation_error',
      message: 'test_suite.command, test_suite.commands, or test_suite.scoped_command must be configured',
    };
  }

  if (raw.command !== undefined && (typeof raw.command !== 'string' || raw.command.trim() === '')) {
    return {
      type: 'validation_error',
      message: 'test_suite.command must be a non-empty string',
    };
  }

  if (raw.command !== undefined && raw.commands !== undefined) {
    return {
      type: 'validation_error',
      message: 'test_suite.command and test_suite.commands cannot both be configured',
    };
  }

  for (const field of ['commands', 'pre_check'] as const) {
    if (raw[field] === undefined) continue;
    const entriesError = validateTestSuiteCommandEntries(raw[field], `test_suite.${field}`, projectRoot);
    if (entriesError) return entriesError;
  }

  if (raw.pre_check_report_all !== undefined && typeof raw.pre_check_report_all !== 'boolean') {
    return {
      type: 'validation_error',
      message: 'test_suite.pre_check_report_all must be a boolean',
    };
  }

  if (raw.pre_check_report_all === true) {
    if (!Array.isArray(raw.pre_check) || raw.pre_check.length > 8) {
      return {
        type: 'validation_error',
        message: 'test_suite.pre_check_report_all requires one to eight test_suite.pre_check entries',
      };
    }

    const commandBytes = raw.pre_check.reduce((total, entry) => total + Buffer.byteLength(entry.command), 0);
    if (commandBytes > 1024) {
      return {
        type: 'validation_error',
        message: 'test_suite.pre_check_report_all requires test_suite.pre_check commands totaling at most 1024 bytes',
      };
    }
  }

  if (raw.changed_command !== undefined) {
    if (typeof raw.changed_command !== 'string' || raw.changed_command.trim() === '') {
      return {
        type: 'validation_error',
        message: 'test_suite.changed_command must be a non-empty string',
      };
    }
    if (!raw.changed_command.includes('{base}')) {
      return {
        type: 'validation_error',
        message: 'test_suite.changed_command must contain the "{base}" placeholder',
      };
    }
  }

  if (raw.scoped_command !== undefined) {
    if (typeof raw.scoped_command !== 'string' || raw.scoped_command.trim() === '') {
      return {
        type: 'validation_error',
        message: 'test_suite.scoped_command must be a non-empty string',
      };
    }
    if (!raw.scoped_command.includes('{selectors}')) {
      return {
        type: 'validation_error',
        message: 'test_suite.scoped_command must contain the "{selectors}" placeholder',
      };
    }
  }

  const workingDirectoryError = validateTestSuiteWorkingDirectory(
    raw.working_directory,
    projectRoot,
    'test_suite.working_directory',
  );
  if (workingDirectoryError) return workingDirectoryError;

  if (
    raw.timeout_seconds !== undefined &&
    (typeof raw.timeout_seconds !== 'number' || !Number.isFinite(raw.timeout_seconds) || raw.timeout_seconds <= 0)
  ) {
    return {
      type: 'validation_error',
      message: 'test_suite.timeout_seconds must be a finite positive number',
    };
  }

  for (const field of ['inputs', 'environment'] as const) {
    const value = raw[field];
    if (value !== undefined && (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string'))) {
      return {
        type: 'validation_error',
        message: `test_suite.${field} must be an array of strings`,
      };
    }
  }

  const verificationError = validateTestSuiteVerification(raw.verification, raw.scoped_command, raw.changed_command);
  if (verificationError) return verificationError;

  if (materializeDefaults) {
    raw.verification = resolveTestSuiteVerification(raw.verification);
  }

  return null;
}

/** Validates an ordered `test_suite` command list (`commands`, `pre_check`). */
function validateTestSuiteCommandEntries(
  entries: unknown,
  field: string,
  projectRoot: string | undefined,
): ConfigError | null {
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      type: 'validation_error',
      message: `${field} must be a non-empty array`,
    };
  }

  const allowedCommandKeys = new Set<string>(TEST_SUITE_COMMAND_ENTRY_KEYS);
  for (const [index, entry] of entries.entries()) {
    if (!isPlainObject(entry)) {
      return {
        type: 'validation_error',
        message: `${field}[${index}] must be an object`,
      };
    }

    for (const key of Object.keys(entry)) {
      if (!allowedCommandKeys.has(key)) {
        return {
          type: 'validation_error',
          message: `Unknown key in ${field}[${index}]: "${key}"`,
        };
      }
    }

    if (typeof entry.command !== 'string' || entry.command.trim() === '') {
      return {
        type: 'validation_error',
        message: `${field}[${index}].command must be a non-empty string`,
      };
    }

    if (
      entry.timeout_seconds !== undefined &&
      (typeof entry.timeout_seconds !== 'number' ||
        !Number.isFinite(entry.timeout_seconds) ||
        entry.timeout_seconds <= 0)
    ) {
      return {
        type: 'validation_error',
        message: `${field}[${index}].timeout_seconds must be a finite positive number`,
      };
    }

    const workingDirectoryError = validateTestSuiteWorkingDirectory(
      entry.working_directory,
      projectRoot,
      `${field}[${index}].working_directory`,
    );
    if (workingDirectoryError) return workingDirectoryError;
  }
  return null;
}

function validateTestSuiteWorkingDirectory(
  workingDirectory: unknown,
  projectRoot: string | undefined,
  field: string,
): ConfigError | null {
  if (workingDirectory === undefined) return null;
  if (typeof workingDirectory !== 'string') {
    return {
      type: 'validation_error',
      message: `${field} must be a relative path within the project root`,
    };
  }
  const root = resolvePath(projectRoot ?? '.');
  const resolvedDirectory = resolvePath(root, workingDirectory);
  const relativeDirectory = relative(root, resolvedDirectory);
  if (
    isAbsolute(workingDirectory) ||
    relativeDirectory === '..' ||
    relativeDirectory.startsWith(`..${sep}`) ||
    isAbsolute(relativeDirectory) ||
    (projectRoot !== undefined && existingRealPathEscapesRoot(projectRoot, resolvedDirectory))
  ) {
    return {
      type: 'validation_error',
      message: `${field} must be a relative path within the project root`,
    };
  }
  return null;
}

const TEST_SUITE_DRIFT_CATEGORIES: readonly TestSuiteDriftCategory[] = [
  'additional_inputs',
  'dependencies',
  'environment',
  'migrations',
  'project_config',
  'source',
  'test_infrastructure',
  'tests',
];

export const UNBUDGETABLE_TEST_SUITE_DRIFT_CATEGORIES = [
  'dependencies',
  'environment',
  'migrations',
  'project_config',
] as const satisfies readonly TestSuiteDriftCategory[];

export type UnbudgetableTestSuiteDriftCategory = (typeof UNBUDGETABLE_TEST_SUITE_DRIFT_CATEGORIES)[number];

const DEFAULT_TEST_SUITE_DRIFT_BUDGET: Record<TestSuiteDriftCategory, TestSuiteDriftBudgetBound> = Object.fromEntries(
  TEST_SUITE_DRIFT_CATEGORIES.map((category) => [category, 'none']),
) as Record<TestSuiteDriftCategory, TestSuiteDriftBudgetBound>;

function validateTestSuiteVerification(
  raw: unknown,
  scopedCommand: unknown,
  changedCommand?: unknown,
): ConfigError | null {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    return {
      type: 'validation_error',
      message: 'test_suite.verification must be an object',
    };
  }

  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS['test_suite.verification']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return { type: 'validation_error', message: `Unknown key in test_suite.verification: "${key}"` };
    }
  }

  if (raw.mode !== undefined && raw.mode !== 'aggregate' && raw.mode !== 'scoped' && raw.mode !== 'changed') {
    return {
      type: 'validation_error',
      message: `test_suite.verification.mode ${JSON.stringify(raw.mode)} must be "aggregate", "scoped", or "changed"`,
    };
  }

  if (raw.mode === 'changed' && changedCommand === undefined) {
    return {
      type: 'validation_error',
      message: 'test_suite.changed_command must be configured when test_suite.verification.mode is "changed"',
    };
  }

  if (raw.full_suite !== undefined) {
    if (raw.full_suite !== 'before_publish' && raw.full_suite !== 'once' && raw.full_suite !== 'skip') {
      return {
        type: 'validation_error',
        message: `test_suite.verification.full_suite ${JSON.stringify(raw.full_suite)} must be "before_publish", "once", or "skip"`,
      };
    }
    if (raw.mode !== 'changed') {
      return {
        type: 'validation_error',
        message: 'test_suite.verification.full_suite is only valid when test_suite.verification.mode is "changed"',
      };
    }
  }

  if (raw.mode === 'scoped' && scopedCommand === undefined) {
    return {
      type: 'validation_error',
      message: 'test_suite.scoped_command must be configured when test_suite.verification.mode is "scoped"',
    };
  }

  if (raw.drift_budget === undefined) return null;
  if (!isPlainObject(raw.drift_budget)) {
    return {
      type: 'validation_error',
      message: 'test_suite.verification.drift_budget must be an object',
    };
  }

  for (const [category, bound] of Object.entries(raw.drift_budget)) {
    if (!TEST_SUITE_DRIFT_CATEGORIES.includes(category as TestSuiteDriftCategory)) {
      return {
        type: 'validation_error',
        message: `Unknown test_suite.verification.drift_budget category "${category}". Valid categories: ${TEST_SUITE_DRIFT_CATEGORIES.join(', ')}`,
      };
    }
    if (UNBUDGETABLE_TEST_SUITE_DRIFT_CATEGORIES.includes(category as UnbudgetableTestSuiteDriftCategory)) {
      return {
        type: 'validation_error',
        message: `test_suite.verification.drift_budget.${category} is unbudgetable`,
      };
    }
    if (
      bound !== 'none' &&
      bound !== 'unlimited' &&
      (typeof bound !== 'number' || !Number.isInteger(bound) || bound <= 0)
    ) {
      return {
        type: 'validation_error',
        message: `test_suite.verification.drift_budget.${category} must be a positive integer, "none", or "unlimited"; got ${JSON.stringify(bound)}`,
      };
    }
  }

  return null;
}

function resolveTestSuiteVerification(raw: unknown): TestSuiteVerificationConfig {
  const verification = isPlainObject(raw) ? raw : {};
  const rawBudget = isPlainObject(verification.drift_budget) ? verification.drift_budget : {};
  const mode = verification.mode === 'scoped' || verification.mode === 'changed' ? verification.mode : 'aggregate';

  return {
    mode,
    ...(mode === 'changed'
      ? {
          full_suite:
            verification.full_suite === 'once' || verification.full_suite === 'skip'
              ? verification.full_suite
              : ('before_publish' as const),
        }
      : {}),
    drift_budget: Object.fromEntries(
      TEST_SUITE_DRIFT_CATEGORIES.map((category) => {
        const bound = rawBudget[category];
        return [
          category,
          bound === 'none' || bound === 'unlimited' || typeof bound === 'number'
            ? bound
            : DEFAULT_TEST_SUITE_DRIFT_BUDGET[category],
        ];
      }),
    ) as Record<TestSuiteDriftCategory, TestSuiteDriftBudgetBound>,
  };
}

function existingRealPathEscapesRoot(projectRoot: string, candidate: string): boolean {
  let realRoot: string;
  try {
    realRoot = realpathSync(projectRoot);
  } catch {
    return true;
  }

  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Existence is an executor/verifier concern. Other resolution failures
    // (permissions, loops, I/O) fail closed at config validation.
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }

  const relativeCandidate = relative(realRoot, realCandidate);
  return relativeCandidate === '..' || relativeCandidate.startsWith(`..${sep}`) || isAbsolute(relativeCandidate);
}

/**
 * Validate the `build_progress:` block (intra-step build progress event
 * cadence knobs). Fail-closed: nonsense values are rejected outright rather
 * than silently coerced to defaults, since these knobs control operator-
 * facing stall detection — a bad value should surface loudly at config-load
 * time, not swallow itself into a default that masks the mistake.
 */
function validateBuildProgressBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'build_progress must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.build_progress);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return { type: 'validation_error', message: `Unknown key in build_progress: "${k}"` };
    }
  }
  if (obj.poll_seconds !== undefined) {
    if (typeof obj.poll_seconds !== 'number' || !Number.isFinite(obj.poll_seconds) || obj.poll_seconds <= 0) {
      return {
        type: 'validation_error',
        message: 'build_progress.poll_seconds must be a positive number',
      };
    }
  }
  if (obj.quiet_minutes !== undefined) {
    if (typeof obj.quiet_minutes !== 'number' || !Number.isFinite(obj.quiet_minutes) || obj.quiet_minutes <= 0) {
      return {
        type: 'validation_error',
        message: 'build_progress.quiet_minutes must be a positive number',
      };
    }
  }
  if (obj.heartbeat_minutes !== undefined) {
    if (
      typeof obj.heartbeat_minutes !== 'number' ||
      !Number.isFinite(obj.heartbeat_minutes) ||
      obj.heartbeat_minutes <= 0
    ) {
      return {
        type: 'validation_error',
        message: 'build_progress.heartbeat_minutes must be a positive number',
      };
    }
  }
  if (obj.enabled !== undefined && typeof obj.enabled !== 'boolean') {
    return { type: 'validation_error', message: 'build_progress.enabled must be a boolean' };
  }
  if (obj.active_stall_minutes !== undefined) {
    if (
      typeof obj.active_stall_minutes !== 'number' ||
      !Number.isFinite(obj.active_stall_minutes) ||
      obj.active_stall_minutes <= 0
    ) {
      return {
        type: 'validation_error',
        message: 'build_progress.active_stall_minutes must be a positive number',
      };
    }
  }
  if (
    obj.active_stall_action !== undefined &&
    obj.active_stall_action !== 'warn' &&
    obj.active_stall_action !== 'end_attempt'
  ) {
    return {
      type: 'validation_error',
      message: 'build_progress.active_stall_action must be warn or end_attempt',
    };
  }

  // Cross-field: the poll cadence must not exceed the quiet/stall window, or
  // a step could be declared stalled before it was ever polled once.
  if (
    typeof obj.poll_seconds === 'number' &&
    typeof obj.quiet_minutes === 'number' &&
    obj.poll_seconds > obj.quiet_minutes * 60
  ) {
    return {
      type: 'validation_error',
      message: `build_progress.poll_seconds (${obj.poll_seconds}s) must not exceed build_progress.quiet_minutes (${obj.quiet_minutes}m = ${obj.quiet_minutes * 60}s)`,
    };
  }

  // A poll cadence beyond the active-stall window could miss the whole
  // episode before the watcher has a chance to report or end it. Validate
  // against the resolved default too: validation preserves an omitted value,
  // while the watcher resolves that omission to 45 minutes.
  const activeStallMinutes = typeof obj.active_stall_minutes === 'number' ? obj.active_stall_minutes : 45;
  if (typeof obj.poll_seconds === 'number' && obj.poll_seconds > activeStallMinutes * 60) {
    return {
      type: 'validation_error',
      message: `build_progress.poll_seconds (${obj.poll_seconds}s) must not exceed build_progress.active_stall_minutes (${activeStallMinutes}m = ${activeStallMinutes * 60}s)`,
    };
  }

  return null;
}

function validateProviderDeadTurnBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'provider_dead_turn must be an object' };
  }

  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.provider_dead_turn);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return { type: 'validation_error', message: `Unknown key in provider_dead_turn: "${key}"` };
    }
  }

  for (const key of ['warn_after_minutes', 'end_after_minutes'] as const) {
    const value = obj[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)) {
      return {
        type: 'validation_error',
        message: `provider_dead_turn.${key} must be a positive finite number`,
      };
    }
  }

  if (
    obj.max_cpu_percent !== undefined &&
    (typeof obj.max_cpu_percent !== 'number' ||
      !Number.isFinite(obj.max_cpu_percent) ||
      obj.max_cpu_percent <= 0 ||
      obj.max_cpu_percent > 100)
  ) {
    return {
      type: 'validation_error',
      message: 'provider_dead_turn.max_cpu_percent must be a finite number above 0 and at most 100',
    };
  }

  if (
    obj.poll_seconds !== undefined &&
    (typeof obj.poll_seconds !== 'number' || !Number.isFinite(obj.poll_seconds) || obj.poll_seconds <= 0)
  ) {
    return {
      type: 'validation_error',
      message: 'provider_dead_turn.poll_seconds must be a positive finite number',
    };
  }

  if (
    typeof obj.warn_after_minutes === 'number' &&
    typeof obj.end_after_minutes === 'number' &&
    obj.warn_after_minutes >= obj.end_after_minutes
  ) {
    return {
      type: 'validation_error',
      message: 'provider_dead_turn.warn_after_minutes must be below provider_dead_turn.end_after_minutes',
    };
  }

  const resolved = resolveProviderDeadTurnValues(obj);
  if (resolved.enabled && resolved.poll_seconds > resolved.warn_after_minutes * 60) {
    return {
      type: 'validation_error',
      message: 'provider_dead_turn.poll_seconds must not exceed provider_dead_turn.warn_after_minutes',
    };
  }
  if (resolved.enabled && resolved.poll_seconds * 1_000 > 2_147_483_647) {
    return {
      type: 'validation_error',
      message: 'provider_dead_turn.poll_seconds exceeds the maximum representable timer interval',
    };
  }

  return null;
}

function validateProviderStreamBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'provider_stream must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!new Set<string>(CONFIG_CONSUMER_KEY_SETS.provider_stream).has(key)) {
      return { type: 'validation_error', message: `Unknown key in provider_stream: "${key}"` };
    }
  }
  if (
    obj.min_interval_ms !== undefined &&
    (typeof obj.min_interval_ms !== 'number' || !Number.isFinite(obj.min_interval_ms))
  ) {
    return { type: 'validation_error', message: 'provider_stream.min_interval_ms must be a finite number' };
  }
  return null;
}

export const BUILD_PROGRESS_HALT_DEFAULTS = {
  enabled: true,
  attempt_ceiling: 30,
  dispatch_ceiling: 20,
} as const;

/**
 * Validate the `build_progress_halt:` block (progress-aware build halt/park
 * decision knobs). `resolvedMaxRetries` is the config's effective max_retries
 * (from `defaults.max_retries`, falling back to the same `FALLBACK_RETRIES`
 * used by step resolution) — `attempt_ceiling` must never sit below it, or
 * the halt/park decision could fire before a single step exhausted its own
 * retry budget.
 */
function validateBuildProgressHaltBlock(raw: unknown, resolvedMaxRetries: number): ConfigError | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'build_progress_halt must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.build_progress_halt);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return { type: 'validation_error', message: `Unknown key in build_progress_halt: "${k}"` };
    }
  }

  if (obj.enabled !== undefined && typeof obj.enabled !== 'boolean') {
    return { type: 'validation_error', message: 'build_progress_halt.enabled must be a boolean' };
  }

  for (const field of ['attempt_ceiling', 'dispatch_ceiling'] as const) {
    const value = obj[field];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
      return {
        type: 'validation_error',
        message: `build_progress_halt.${field} must be a positive integer`,
      };
    }
  }

  if (typeof obj.attempt_ceiling === 'number' && obj.attempt_ceiling < resolvedMaxRetries) {
    return {
      type: 'validation_error',
      message: `build_progress_halt.attempt_ceiling (${obj.attempt_ceiling}) must not be below the resolved max_retries (${resolvedMaxRetries})`,
    };
  }

  return null;
}

function resolveBuildProgressHaltBlock(raw: unknown): {
  enabled: boolean;
  attempt_ceiling: number;
  dispatch_ceiling: number;
} {
  const obj = isPlainObject(raw) ? (raw as Record<string, unknown>) : {};
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : BUILD_PROGRESS_HALT_DEFAULTS.enabled,
    attempt_ceiling:
      typeof obj.attempt_ceiling === 'number' ? obj.attempt_ceiling : BUILD_PROGRESS_HALT_DEFAULTS.attempt_ceiling,
    dispatch_ceiling:
      typeof obj.dispatch_ceiling === 'number' ? obj.dispatch_ceiling : BUILD_PROGRESS_HALT_DEFAULTS.dispatch_ceiling,
  };
}

/**
 * Defaults for the `retry_routing:` kill-switch. Absent block resolves to
 * `enabled: true` (feature on by default).
 */
export const RETRY_ROUTING_DEFAULTS = {
  enabled: true,
} as const;

function validateGateCodeValidityBlock(raw: unknown): ConfigError | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'gate_code_validity must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.gate_code_validity);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return {
        type: 'validation_error',
        message: `Unknown key in gate_code_validity: "${key}"`,
      };
    }
  }
  if (obj.enabled !== undefined && typeof obj.enabled !== 'boolean') {
    return {
      type: 'validation_error',
      message: 'gate_code_validity.enabled must be a boolean',
    };
  }
  return null;
}

function resolveGateCodeValidityBlock(raw: unknown): { enabled: boolean } {
  const obj = isPlainObject(raw) ? (raw as Record<string, unknown>) : {};
  return { enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true };
}

/**
 * Validate the `retry_routing:` block (retry classify rerun-vs-route
 * kill-switch). Object-only; `enabled` must be a boolean if present; unknown
 * keys inside the block are rejected.
 */
function validateRetryRoutingBlock(raw: unknown): ConfigError | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'retry_routing must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.retry_routing);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return { type: 'validation_error', message: `Unknown key in retry_routing: "${k}"` };
    }
  }
  if (obj.enabled !== undefined && typeof obj.enabled !== 'boolean') {
    return { type: 'validation_error', message: 'retry_routing.enabled must be a boolean' };
  }
  return null;
}

function resolveRetryRoutingBlock(raw: unknown): { enabled: boolean } {
  const obj = isPlainObject(raw) ? (raw as Record<string, unknown>) : {};
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : RETRY_ROUTING_DEFAULTS.enabled,
  };
}

function validateFeatureApplicabilityBlock(raw: unknown): ConfigError | null {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'feature_applicability must be an object' };
  }
  const block = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.feature_applicability);
  for (const key of Object.keys(block)) {
    if (!allowed.has(key)) {
      return {
        type: 'validation_error',
        message: `Unknown key in feature_applicability: "${key}"`,
      };
    }
  }
  if (block.enabled !== undefined && typeof block.enabled !== 'boolean') {
    return {
      type: 'validation_error',
      message: 'feature_applicability.enabled must be a boolean',
    };
  }
  return null;
}

function validateMergeableAutoresolveBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'mergeable_autoresolve must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.mergeable_autoresolve);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return { type: 'validation_error', message: `Unknown key in mergeable_autoresolve: "${k}"` };
    }
  }
  if (obj.enabled !== undefined && typeof obj.enabled !== 'boolean') {
    return {
      type: 'validation_error',
      message: 'mergeable_autoresolve.enabled must be a boolean',
    };
  }
  if (obj.cooldownMinutes !== undefined) {
    if (typeof obj.cooldownMinutes !== 'number' || !Number.isFinite(obj.cooldownMinutes)) {
      return {
        type: 'validation_error',
        message: 'mergeable_autoresolve.cooldownMinutes must be a number',
      };
    }
    if (obj.cooldownMinutes < 0) {
      return {
        type: 'validation_error',
        message: 'mergeable_autoresolve.cooldownMinutes must be non-negative',
      };
    }
  }
  if (obj.suiteCommand !== undefined && typeof obj.suiteCommand !== 'string') {
    return {
      type: 'validation_error',
      message: 'mergeable_autoresolve.suiteCommand must be a string',
    };
  }
  return null;
}

function validateStackedPrsBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'stacked_prs must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.stacked_prs);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return { type: 'validation_error', message: `Unknown key in stacked_prs: "${key}"` };
    }
  }
  if (obj.enabled !== undefined && typeof obj.enabled !== 'boolean') {
    return {
      type: 'validation_error',
      message: 'stacked_prs.enabled must be a boolean',
    };
  }
  if (obj.route_whole_feature_fixes !== undefined && typeof obj.route_whole_feature_fixes !== 'boolean') {
    return {
      type: 'validation_error',
      message: 'stacked_prs.route_whole_feature_fixes must be a boolean',
    };
  }
  if (obj.execute_audit_on_leaf !== undefined && typeof obj.execute_audit_on_leaf !== 'boolean') {
    return {
      type: 'validation_error',
      message: 'stacked_prs.execute_audit_on_leaf must be a boolean',
    };
  }
  if (
    obj.max_slices !== undefined &&
    (typeof obj.max_slices !== 'number' ||
      !Number.isInteger(obj.max_slices) ||
      obj.max_slices < 1 ||
      obj.max_slices >= 10)
  ) {
    return {
      type: 'validation_error',
      message: 'stacked_prs.max_slices must be an integer from 1 through 9',
    };
  }
  const restackCascadeError = validateRemediationLapCap(obj.max_restack_cascades, 'stacked_prs.max_restack_cascades');
  if (restackCascadeError) return restackCascadeError;
  return null;
}

function validateMarkdownViewerBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'markdown_viewer must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.markdown_viewer);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return {
        type: 'validation_error',
        message: `Unknown key in markdown_viewer: "${k}"`,
      };
    }
  }
  if (obj.preset !== undefined && typeof obj.preset !== 'string') {
    return { type: 'validation_error', message: 'markdown_viewer.preset must be a string' };
  }
  if (obj.command !== undefined && typeof obj.command !== 'string') {
    return { type: 'validation_error', message: 'markdown_viewer.command must be a string' };
  }
  if (obj.args !== undefined) {
    if (!Array.isArray(obj.args) || obj.args.some((a) => typeof a !== 'string')) {
      return {
        type: 'validation_error',
        message: 'markdown_viewer.args must be an array of strings',
      };
    }
    if (!obj.args.includes('{file}')) {
      return {
        type: 'validation_error',
        message: 'markdown_viewer.args must include "{file}" placeholder',
      };
    }
  }
  if (
    obj.mode !== undefined &&
    !VALID_MARKDOWN_VIEWER_MODES.has(obj.mode as NonNullable<MarkdownViewerConfig['mode']>)
  ) {
    return {
      type: 'validation_error',
      message: 'markdown_viewer.mode must be inline|blocking|external',
    };
  }
  if (obj.preset === undefined || obj.preset === 'custom') {
    if (obj.command === undefined) {
      return {
        type: 'validation_error',
        message: 'markdown_viewer.command is required when no preset or custom preset is named',
      };
    }
    if (obj.args === undefined) {
      return {
        type: 'validation_error',
        message: 'markdown_viewer.args is required when no preset or custom preset is named',
      };
    }
    if (obj.mode === undefined) {
      return {
        type: 'validation_error',
        message: 'markdown_viewer.mode is required when no preset or custom preset is named',
      };
    }
  }
  return null;
}

function validateMermaidRendererBlock(raw: unknown): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'mermaid_renderer must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS.mermaid_renderer);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return {
        type: 'validation_error',
        message: `Unknown key in mermaid_renderer: "${k}"`,
      };
    }
  }
  if (obj.preset !== undefined && typeof obj.preset !== 'string') {
    return { type: 'validation_error', message: 'mermaid_renderer.preset must be a string' };
  }
  if (obj.preset === undefined) {
    return { type: 'validation_error', message: 'mermaid_renderer.preset is required' };
  }
  if (obj.command !== undefined && typeof obj.command !== 'string') {
    return { type: 'validation_error', message: 'mermaid_renderer.command must be a string' };
  }
  if (obj.args !== undefined) {
    if (!Array.isArray(obj.args) || obj.args.some((a) => typeof a !== 'string')) {
      return {
        type: 'validation_error',
        message: 'mermaid_renderer.args must be an array of strings',
      };
    }
    if (!obj.args.includes('{file}')) {
      return {
        type: 'validation_error',
        message: 'mermaid_renderer.args must include "{file}" placeholder',
      };
    }
  }
  if (
    obj.mode !== undefined &&
    !VALID_MERMAID_RENDERER_MODES.has(obj.mode as NonNullable<MermaidRendererConfig['mode']>)
  ) {
    return {
      type: 'validation_error',
      message: 'mermaid_renderer.mode must be inline|blocking|external',
    };
  }
  return null;
}

function validateEffortAndModelBag(raw: unknown, path: string, allowByTier: boolean): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: `${path} must be an object` };
  }
  const obj = raw as Record<string, unknown>;
  // defaults/phases accept the same knobs as steps minus skill/disable/hooks/after.
  // (review is not user-configurable — it's fixed per step in resolved-config.ts)
  const allowed = new Set<string>(allowByTier ? CONFIG_CONSUMER_KEY_SETS.phases : CONFIG_CONSUMER_KEY_SETS.defaults);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return {
        type: 'validation_error',
        message: `Unknown key in ${path}: "${k}"`,
      };
    }
  }
  if (obj.escalate !== undefined && typeof obj.escalate !== 'boolean') {
    return { type: 'validation_error', message: `${path}.escalate must be a boolean` };
  }
  if (obj.effort !== undefined && !VALID_EFFORTS.has(obj.effort as EffortLevel)) {
    return {
      type: 'validation_error',
      message: `${path}.effort must be low|medium|high|xhigh|max`,
    };
  }
  if (obj.max_retries !== undefined && typeof obj.max_retries !== 'number') {
    return { type: 'validation_error', message: `${path}.max_retries must be a number` };
  }
  if (obj.model !== undefined && typeof obj.model !== 'string') {
    return { type: 'validation_error', message: `${path}.model must be a string` };
  }
  if (allowByTier && obj.by_tier !== undefined) {
    return validateByTier(obj.by_tier, `${path}.by_tier`);
  }
  return null;
}

function validateProviderModelConfigs(raw: unknown): ConfigError | null {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: 'llm_providers must be an object' };
  }

  const catalogIds = BUILT_IN_PROVIDERS.map((provider) => provider.id);
  const catalogIdSet = new Set<string>(catalogIds);
  const allowedKeys = new Set<string>(CONFIG_CONSUMER_KEY_SETS.llm_providers);
  for (const [providerId, policy] of Object.entries(raw)) {
    if (!catalogIdSet.has(providerId)) {
      return {
        type: 'validation_error',
        message: `llm_providers names unknown provider "${providerId}". Available catalog providers: ${catalogIds.join(', ')}`,
      };
    }
    const path = `llm_providers.${providerId}`;
    if (!isPlainObject(policy)) {
      return { type: 'validation_error', message: `${path} must be an object` };
    }
    for (const key of Object.keys(policy)) {
      if (!allowedKeys.has(key)) {
        return { type: 'validation_error', message: `Unknown key in ${path}: "${key}"` };
      }
    }
    if (policy.trust_project_files !== undefined) {
      const descriptor = BUILT_IN_PROVIDERS.find((candidate) => candidate.id === providerId);
      if (!descriptor || !('projectFileTrust' in descriptor && descriptor.projectFileTrust === true))
        return {
          type: 'validation_error',
          message: `${path}.trust_project_files is not applicable to provider ${providerId}`,
        };
      if (typeof policy.trust_project_files !== 'boolean')
        return { type: 'validation_error', message: `${path}.trust_project_files must be a boolean` };
    }
    if (policy.subagents !== undefined) {
      const descriptor = BUILT_IN_PROVIDERS.find((candidate) => candidate.id === providerId);
      if (!descriptor || !('subagentExtension' in descriptor && descriptor.subagentExtension === true))
        return { type: 'validation_error', message: `${path}.subagents is not applicable to provider ${providerId}` };
      if (typeof policy.subagents !== 'boolean')
        return { type: 'validation_error', message: `${path}.subagents must be a boolean` };
    }
    if (policy.model !== undefined && (typeof policy.model !== 'string' || policy.model.trim() === '')) {
      return { type: 'validation_error', message: `${path}.model must be a non-empty string` };
    }
    for (const key of ['model_escalation_order', 'model_fallback_ladder'] as const) {
      const models = policy[key];
      if (models === undefined) continue;
      if (!Array.isArray(models)) {
        return { type: 'validation_error', message: `${path}.${key} must be an array of non-empty strings` };
      }
      for (let index = 0; index < models.length; index++) {
        if (typeof models[index] !== 'string' || models[index].trim() === '') {
          return {
            type: 'validation_error',
            message: `${path}.${key}[${index}] must be a non-empty string`,
          };
        }
      }
    }
  }
  return null;
}

function validateRequiredProviderModelConfigs(config: HarnessConfig): string[] {
  const selections = collectProviderModelSelections(config);
  const errors: string[] = [];
  for (const provider of BUILT_IN_PROVIDERS) {
    if (!provider.modelPolicy.requiresConfiguredModels || !selections[provider.id].configured) continue;
    const policy = config.llm_providers?.[provider.id];
    if (policy?.model === undefined || policy.model.trim() === '') {
      errors.push(`llm_providers.${provider.id}.model is required because ${provider.id} is configured`);
    }
    if (!policy?.model_escalation_order || policy.model_escalation_order.length === 0) {
      errors.push(
        `llm_providers.${provider.id}.model_escalation_order is required because ${provider.id} is configured`,
      );
    }
    if (!policy?.model_fallback_ladder || policy.model_fallback_ladder.length === 0) {
      errors.push(
        `llm_providers.${provider.id}.model_fallback_ladder is required because ${provider.id} is configured`,
      );
    }
  }
  return errors;
}

function validateProviderModelIdSyntax(config: HarnessConfig): ConfigError | null {
  const reasonMessages = {
    'missing-separator': 'must use the provider/model form',
    'empty-provider': 'has an empty provider segment',
    'empty-model': 'has an empty model segment',
    whitespace: 'must not contain whitespace',
  } as const;

  const selections = collectProviderModelSelections(config);
  for (const provider of BUILT_IN_PROVIDERS) {
    if (!provider.parseModelId) continue;
    for (const value of selections[provider.id].models) {
      const parsed = provider.parseModelId(value.model);
      if ('provider' in parsed) continue;
      return {
        type: 'validation_error',
        message: `${value.configPath} model ${JSON.stringify(value.model)} ${reasonMessages[parsed.reason]}`,
      };
    }
  }
  return null;
}

function validateByTier(raw: unknown, path: string): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { type: 'validation_error', message: `${path} must be an object` };
  }
  const obj = raw as Record<string, unknown>;
  const VALID_TIERS = new Set(['S', 'M', 'L']);
  for (const [tier, value] of Object.entries(obj)) {
    if (!VALID_TIERS.has(tier)) {
      return {
        type: 'validation_error',
        message: `${path}.${tier} — tier must be S, M, or L`,
      };
    }
    if (!isPlainObject(value)) {
      return {
        type: 'validation_error',
        message: `${path}.${tier} must be an object`,
      };
    }
    const tierCfg = value as Record<string, unknown>;
    const allowed = new Set<string>(CONFIG_CONSUMER_KEY_SETS['steps.by_tier']);
    for (const k of Object.keys(tierCfg)) {
      if (!allowed.has(k)) {
        return {
          type: 'validation_error',
          message: `Unknown key in ${path}.${tier}: "${k}"`,
        };
      }
    }
    if (tierCfg.effort !== undefined && !VALID_EFFORTS.has(tierCfg.effort as EffortLevel)) {
      return {
        type: 'validation_error',
        message: `${path}.${tier}.effort must be low|medium|high|xhigh|max`,
      };
    }
    if (tierCfg.max_retries !== undefined && typeof tierCfg.max_retries !== 'number') {
      return {
        type: 'validation_error',
        message: `${path}.${tier}.max_retries must be a number`,
      };
    }
    if (tierCfg.model !== undefined && typeof tierCfg.model !== 'string') {
      return {
        type: 'validation_error',
        message: `${path}.${tier}.model must be a string`,
      };
    }
  }
  return null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function cloneForValidation<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return cloneValidationGraph(value, new WeakMap<object, unknown>());
  }
}

function cloneValidationGraph<T>(value: T, seen: WeakMap<object, unknown>): T {
  if (value === null || typeof value !== 'object') return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing as T;

  const copy: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : {};
  seen.set(value, copy);
  for (const [key, entry] of Object.entries(value)) {
    (copy as Record<string, unknown>)[key] = cloneValidationGraph(entry, seen);
  }
  return copy as T;
}

/**
 * Deep-merge project config on top of user config. Objects merge key-by-key;
 * scalars and arrays from `project` replace `user`.
 */
export function mergeConfigs(user: HarnessConfig, project: HarnessConfig): HarnessConfig {
  return deepMerge(user as Record<string, unknown>, project as Record<string, unknown>) as HarnessConfig;
}

function deepMerge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, bv] of Object.entries(b)) {
    const av = out[k];
    if (isPlainObject(av) && isPlainObject(bv)) {
      out[k] = deepMerge(av, bv);
    } else {
      out[k] = bv;
    }
  }
  return out;
}

/** Load project-over-user config for read-only CLI consumers without schema validation. */
export async function loadMergedConfigForRead(
  projectRoot: string,
): Promise<{ ok: true; config: Record<string, unknown> } | { ok: false; error: ConfigError }> {
  const configPath = projectConfigPath(projectRoot);
  let raw: string;
  try {
    raw = await readFile(configPath, 'utf-8');
  } catch {
    // ai-conductor:session-command-context=operator-only
    return {
      ok: false,
      error: {
        type: 'missing',
        message: `Config file not found: ${configPath}. Run ai-conductor config init to create it.`,
      },
    };
    // /ai-conductor:session-command-context
  }

  let project: unknown;
  try {
    project = loadYaml(raw.trim() === '' ? '{}' : raw) ?? {};
  } catch (error: unknown) {
    return {
      ok: false,
      error: {
        type: 'parse_error',
        message: error instanceof Error ? error.message : 'Failed to parse YAML',
      },
    };
  }
  if (!isPlainObject(project)) {
    return {
      ok: false,
      error: { type: 'validation_error', message: 'Project config must be a YAML mapping' },
    };
  }

  const userResult = await readUserConfig();
  if (userResult.parseError) {
    return {
      ok: false,
      error: { type: 'parse_error', message: `user config parse error: ${userResult.parseError}` },
    };
  }
  const { feature_applicability: _ignoredFeatureApplicability, ...userConfig } = userResult.config;
  return {
    ok: true,
    config: mergeConfigs(userConfig, project as HarnessConfig) as Record<string, unknown>,
  };
}

/**
 * Load project config (.ai-conductor/config.yml), merge user config
 * (~/.ai-conductor/config.yml) underneath, validate the result. Returns the
 * merged + validated config. User-config parse errors become warnings, not
 * hard failures, so a broken user file never blocks an otherwise-healthy
 * project.
 */
export async function loadMergedConfig(projectRoot: string, harnessVersion?: string): Promise<ConfigResult> {
  const projectResult = await loadProjectConfig(projectRoot, harnessVersion, false);
  if (!projectResult.ok) return projectResult;

  const userResult = await readUserConfig();
  if (userResult.parseError) {
    return {
      ok: false,
      error: {
        type: 'parse_error',
        message: `user config parse error: ${userResult.parseError}`,
      },
    };
  }

  const {
    pr_template_bytes: templateBytes,
    pr_template_region_owners: templateRegionOwners,
    ...projectConfig
  } = projectResult.config;
  const { feature_applicability: _ignoredFeatureApplicability, ...userConfig } = userResult.config;
  const merged = mergeConfigs(userConfig, projectConfig);
  // 'merged' source: the anti-leak guard already fired on the raw project file
  // inside loadProjectConfig above. Here a spec_owner can only have come from the USER
  // config, which is its legitimate home — so the guard must NOT reject it.
  const validated = validateConfig(merged, projectRoot, { source: 'merged' });
  if (!validated.ok) return validated;

  validated.config.pr_template_region_owners = templateRegionOwners;
  if (templateBytes !== undefined) validated.config.pr_template_bytes = templateBytes;

  return {
    ok: true,
    config: validated.config,
    warnings: [...projectResult.warnings, ...validated.warnings],
    deprecatedKeys: uniqueDeprecatedConfigKeys([
      ...(projectResult.deprecatedKeys ?? []),
      ...(validated.deprecatedKeys ?? []),
    ]),
  };
}

function uniqueDeprecatedConfigKeys(deprecatedKeys: readonly DeprecatedConfigKey[]): DeprecatedConfigKey[] {
  const seen = new Set<string>();
  return deprecatedKeys.filter(({ key }) => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function errVal(message: string): ConfigResult {
  return { ok: false, error: { type: 'validation_error', message } };
}

function validateProviderSelection(value: unknown, path: string): ConfigError | null {
  if (value === undefined) return null;
  if (typeof value === 'string') {
    return value.trim() === ''
      ? { type: 'validation_error', message: `${path} must be a non-empty provider name` }
      : null;
  }
  if (!Array.isArray(value)) {
    return {
      type: 'validation_error',
      message: `${path} must be a string or array of non-empty provider names`,
    };
  }
  if (value.length === 0) {
    return {
      type: 'validation_error',
      message: `${path} must be a non-empty array of provider names`,
    };
  }

  const seen = new Set<string>();
  for (let index = 0; index < value.length; index++) {
    const provider = value[index];
    if (typeof provider !== 'string' || provider.trim() === '') {
      return {
        type: 'validation_error',
        message: `${path}[${index}] must be a non-empty string`,
      };
    }
    if (seen.has(provider)) {
      return {
        type: 'validation_error',
        message: `${path} contains duplicate provider "${provider}"`,
      };
    }
    seen.add(provider);
  }
  return null;
}

function validateProviderSubstitution(value: unknown, path: string): ConfigError | null {
  if (value === undefined) return null;
  return value === 'allow' || value === 'disallow'
    ? null
    : { type: 'validation_error', message: `${path} must be allow|disallow` };
}

export function satisfiesVersion(installed: string, constraint: string): boolean {
  return satisfies(installed, constraint);
}

// ────────────────────────────────────────────────────────────────────────────
// Legacy adapters — some callers still read the old-shape fields
// ────────────────────────────────────────────────────────────────────────────

/**
 * Extract the list of disabled step names from the new schema.
 */
export function disabledStepNames(config: HarnessConfig): StepName[] {
  if (!config.steps) return [];
  return Object.entries(config.steps)
    .filter(([, v]) => v?.disable === true)
    .map(([k]) => k as StepName);
}

/**
 * Extract the list of custom step entries from the new schema, in the shape
 * buildStepRegistry expects.
 */
export function customStepEntries(config: HarnessConfig): Array<{
  name: string;
  after: string;
  skill: string;
  enforcement: EnforcementLevel;
}> {
  if (!config.steps) return [];
  const builtIn = new Set(ALL_STEPS.map((s) => s.name as string));
  const out: Array<{ name: string; after: string; skill: string; enforcement: EnforcementLevel }> = [];
  for (const [name, cfg] of Object.entries(config.steps)) {
    if (builtIn.has(name)) continue;
    if (!cfg?.after || !cfg?.skill) continue;
    out.push({
      name,
      after: cfg.after,
      skill: cfg.skill,
      enforcement: (cfg.enforcement ?? 'advisory') as EnforcementLevel,
    });
  }
  return out;
}

export type BuildCommandEntry = {
  name: string;
  command: string;
  timeoutSeconds: number;
  commit: boolean;
};

/** Select BUILD-owned command entries in their declaration order. */
export function buildCommandEntries(config: HarnessConfig): BuildCommandEntry[] {
  return Object.entries(config.steps ?? {}).flatMap(([name, step]) => {
    if (step?.at !== 'before_build_pre_check' || typeof step.command !== 'string') return [];
    return [
      {
        name,
        command: step.command,
        timeoutSeconds: step.timeout_seconds ?? 300,
        commit: step.commit ?? false,
      },
    ];
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Memory provider resolution (adr-2026-06-29-per-project-memory-provider-selection)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Run-scoped accumulator passed to `resolveMemoryProvider`. Warnings pushed here
 * are bounded (at most one per bad name per run — A8). Per-run de-dup state is
 * stored on the ctx object itself so the resolver remains PURE over its config
 * argument (A10: no module-level mutable state).
 */
export interface MemoryResolveCtx {
  warnings: string[];
  /** @internal populated lazily by resolveMemoryProvider for warning de-dup */
  _seenBadMemoryProviders?: Set<string>;
}

/**
 * Run-start resolver for the active memory provider (adr-2026-06-29-per-project-memory-provider-selection).
 *
 * Contract (total — never throws, never returns undefined):
 *   C1  absent / empty / non-string  →  local  (no warning)
 *   C2  valid name, installed        →  that provider  (no warning)
 *   C3  valid name, NOT installed    →  local  (one warning per bad name per run)
 *
 * The resolver is PURE over `config`: all per-run state lives on `ctx`, so two
 * separate calls with different configs do not interfere (A10).
 *
 * @param config  Project/user config object — only `memory_provider` is read.
 * @param registry  Plugin registry (may or may not be initialized — uses `tryGet`).
 * @param ctx  Optional run-scoped accumulator for warnings and de-dup state.
 */
export async function resolveMemoryProvider(
  config: Pick<HarnessConfig, 'memory_provider'>,
  registry: PluginRegistry,
  ctx: MemoryResolveCtx = { warnings: [] },
): Promise<unknown> {
  const selection = (config as Record<string, unknown>).memory_provider;

  // C1: absent, empty string, or non-string → return local without a warning.
  // Explicit branch — no catch-all else (conditions C1/C3).
  if (!selection || typeof selection !== 'string') {
    return registry.tryGet('memory_provider', 'local');
  }

  // Named and a valid string — look it up.
  const found = registry.tryGet('memory_provider', selection);

  // C2: named and installed → use it, no warning.
  if (found !== undefined) {
    return found;
  }

  // C3: named but NOT installed → warn once per run, fall back to local.
  // De-dup: initialise the seen-set on first warn (lives on ctx, not module scope).
  if (!ctx._seenBadMemoryProviders) {
    ctx._seenBadMemoryProviders = new Set<string>();
  }
  if (!ctx._seenBadMemoryProviders.has(selection)) {
    ctx._seenBadMemoryProviders.add(selection);
    ctx.warnings.push(`memory_provider "${selection}" is not installed; falling back to local.`);
  }

  return registry.tryGet('memory_provider', 'local');
}

/**
 * Fully resolved build_progress config — all fields required. Every field
 * falls back to its documented default when absent from the source config.
 */
export type ResolvedBuildProgressConfig = Required<BuildProgressConfig>;

export type ResolvedProviderDeadTurnConfig =
  | { enabled: false }
  | {
      enabled: true;
      warn_after_minutes: number;
      end_after_minutes: number | undefined;
      max_cpu_percent: number;
      poll_seconds: number;
    };

const BUILD_PROGRESS_DEFAULTS: ResolvedBuildProgressConfig = {
  poll_seconds: 30,
  quiet_minutes: 15,
  heartbeat_minutes: 5,
  enabled: true,
  active_stall_minutes: 45,
  active_stall_action: 'warn',
};

/**
 * Resolve the `build_progress:` block from `config`, filling in defaults for
 * any unset field. A wholly absent block resolves to all defaults
 * (poll_seconds: 30, quiet_minutes: 15, heartbeat_minutes: 5, enabled: true,
 * active_stall_minutes: 45, active_stall_action: 'warn').
 * Never throws — unknown/malformed inputs simply fall back to defaults for
 * the affected field.
 *
 * @param config - The HarnessConfig (or partial) to read `build_progress` from.
 */
/**
 * Default validation-phase fan-out concurrency (used when
 * `validation_concurrency` is absent, zero, negative, or non-numeric).
 *
 * 4 rather than the branch count so the built-in SHIP-tail group
 * (manual_test, prd_audit, architecture_review_as_built) runs fully
 * concurrently instead of leaving its third member queued behind the first
 * two — the group's wall-clock was the sum of two waves for no reason. The
 * effective width is always clamped to the branch count, so a smaller group
 * never spawns idle slots.
 */
export const DEFAULT_VALIDATION_CONCURRENCY = 4;

/**
 * Resolve the validation-phase fan-out concurrency from `config`.
 *
 * Resolution rules:
 *   - undefined / absent     → DEFAULT_VALIDATION_CONCURRENCY (4)
 *   - positive integer       → use the value as-is
 *   - 0, negative, NaN, or
 *     non-numeric             → DEFAULT_VALIDATION_CONCURRENCY (4)
 */
export function resolveValidationConcurrency(config: Pick<HarnessConfig, 'validation_concurrency'>): number {
  const override = config?.validation_concurrency;
  if (
    override === undefined ||
    override === null ||
    typeof override !== 'number' ||
    !Number.isFinite(override) ||
    override <= 0
  ) {
    return DEFAULT_VALIDATION_CONCURRENCY;
  }
  return override;
}

/**
 * Resolves the `gate_code_validity` kill-switch (#817, Task 8) to a total
 * `{ enabled: boolean }`. Mirrors `resolveBuildProgressConfig`'s defensive
 * shape: absent block, absent `enabled`, or a non-boolean `enabled` all
 * resolve to `enabled: true` (feature ON by default) — never throws.
 */
export function resolveGateCodeValidityConfig(config: Pick<HarnessConfig, 'gate_code_validity'> | undefined): {
  enabled: boolean;
} {
  return resolveGateCodeValidityBlock(config?.gate_code_validity);
}

export function resolveBuildProgressConfig(config: Pick<HarnessConfig, 'build_progress'>): ResolvedBuildProgressConfig {
  const buildProgress = config.build_progress;

  if (!buildProgress) {
    return { ...BUILD_PROGRESS_DEFAULTS };
  }

  return {
    poll_seconds: buildProgress.poll_seconds ?? BUILD_PROGRESS_DEFAULTS.poll_seconds,
    quiet_minutes: buildProgress.quiet_minutes ?? BUILD_PROGRESS_DEFAULTS.quiet_minutes,
    heartbeat_minutes: buildProgress.heartbeat_minutes ?? BUILD_PROGRESS_DEFAULTS.heartbeat_minutes,
    enabled: buildProgress.enabled ?? BUILD_PROGRESS_DEFAULTS.enabled,
    active_stall_minutes: buildProgress.active_stall_minutes ?? BUILD_PROGRESS_DEFAULTS.active_stall_minutes,
    active_stall_action: buildProgress.active_stall_action ?? BUILD_PROGRESS_DEFAULTS.active_stall_action,
  };
}

/** Resolves the opt-in provider dead-turn block without enabling it by default. */
export function resolveProviderDeadTurnConfig(
  config: Pick<HarnessConfig, 'provider_dead_turn'>,
): ResolvedProviderDeadTurnConfig {
  return resolveProviderDeadTurnValues(config.provider_dead_turn ?? {});
}

function resolveProviderDeadTurnValues(raw: {
  warn_after_minutes?: number;
  end_after_minutes?: number;
  max_cpu_percent?: number;
  poll_seconds?: number;
}): ResolvedProviderDeadTurnConfig {
  if (raw.warn_after_minutes === undefined && raw.end_after_minutes === undefined) return { enabled: false };
  return {
    enabled: true,
    warn_after_minutes: raw.warn_after_minutes ?? raw.end_after_minutes! / 2,
    end_after_minutes: raw.end_after_minutes,
    max_cpu_percent: raw.max_cpu_percent ?? 1,
    poll_seconds: raw.poll_seconds ?? 60,
  };
}
