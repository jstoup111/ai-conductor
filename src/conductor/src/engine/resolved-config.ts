import { homedir } from 'os';
import type { StepName, Phase, ComplexityTier } from '../types/index.js';
import type {
  BuildReviewCustomRubricConfig,
  BuildReviewRubricConfig,
  BuildReviewRubricId,
  HarnessConfig,
  EffortLevel,
  ProviderSelection,
  ReviewMode,
  StepConfig,
  PhaseConfig,
  SelfHostActivation,
} from '../types/config.js';
import { getStepDefinition } from './steps.js';
import { resolveProviderModelPolicy, type ProviderModelPolicy } from './provider-model-policy.js';
import { DEFAULT_PROVIDER, providerDescriptor } from '../execution/provider-catalog.js';
import { selectFallbackLadder } from './model-availability.js';
import { escalateAttempt } from './escalation.js';
import { normalizeProviderSelection } from './provider-selection.js';
import { BUILD_REVIEW_RUBRIC_DEFAULT_ENABLED, BUILD_REVIEW_RUBRIC_IDS } from './build-review-registry.js';
import { resolveBuildReviewCustomContract } from './build-review-policy-resolver.js';
import { resolveBuildReviewContractCatalog, type RubricContractDescriptor } from './build-review-contract.js';
import type { BuildReviewCustomReviewerPayload } from './build-review-domain.js';
import type { BuildReviewSeverity } from './build-review-domain.js';
import type { BuildReviewCustomFindingIdentity } from './build-review-finding-identity.js';
import type { BuildReviewFrozenInputScope } from './build-review-materialization.js';

const DEFAULT_PROVIDER_MODEL_POLICY = providerDescriptor(DEFAULT_PROVIDER).modelPolicy;

export const DEFAULT_STEP_RETRIES: Record<StepName, number> = {
  bootstrap: 1,
  memory: 1,
  assess: 3,
  // #188 retry-as-escalation: deep steps dropped 5 → 3. A retry now escalates
  // (effort, then model tier) instead of repeating an identical coin-flip, so
  // five identical retries are wasteful. Floored at 3, not 2 — the model-bump
  // rung lives at attempt 3, so a budget of 2 would truncate the ladder before
  // it ever exercises the model bump (adr Decision 4).
  explore: 3,
  prd: 3,
  complexity: 1,
  stories: 3,
  conflict_check: 3,
  plan: 3,
  coherence_check: 3,
  // max_retries is the total attempt budget: one dispatch, no auto-retry,
  // so a blocking round 1 never auto-dispatches round 2 before the author edits.
  plan_review: 1,
  architecture_diagram: 3,
  architecture_review: 5,
  worktree: 1,
  acceptance_specs: 3,
  build: 3,
  build_review: 3,
  test_suite: 1,
  manual_test: 3,
  prd_audit: 3,
  architecture_review_as_built: 3,
  rebase: 1,
  // FINISH makes one verified publication transition per attempt, then
  // re-observes authoritatively before declaring completion.
  finish: 6,
  remediate: 3,
  attribution_verify: 3,
};

export const DEFAULT_STEP_REVIEW: Record<StepName, ReviewMode> = {
  bootstrap: 'auto',
  memory: 'auto',
  assess: 'manual',
  explore: 'manual',
  prd: 'manual',
  complexity: 'auto',
  stories: 'manual',
  conflict_check: 'conditional',
  plan: 'manual',
  coherence_check: 'conditional',
  plan_review: 'conditional',
  architecture_diagram: 'auto',
  architecture_review: 'conditional',
  worktree: 'auto',
  acceptance_specs: 'auto',
  build: 'auto',
  build_review: 'conditional', // marker written only on FAIL verdict (kickback)
  test_suite: 'auto', // deterministic native verifier; no generative review
  manual_test: 'auto',
  prd_audit: 'conditional', // marker written only when an FR is non-ALIGNED
  architecture_review_as_built: 'conditional', // prompt derived from the typed verdict for non-clean results
  rebase: 'auto',
  finish: 'auto',
  remediate: 'auto', // conductor routes deterministically from remediation.json
  attribution_verify: 'auto', // automated verification of commit attribution metadata
};

export const FALLBACK_MODEL = 'sonnet';
export const FALLBACK_EFFORT: EffortLevel = 'medium';
export const FALLBACK_RETRIES = 3;
export const FALLBACK_REVIEW: ReviewMode = 'manual';

function fallbackModelForPolicy(policy: ProviderModelPolicy): string {
  if (policy.requiresConfiguredModels) {
    throw new Error('Provider model policy requires a configured model');
  }
  return FALLBACK_MODEL;
}

/** The serial daemon default when no executor-pool width is configured. */
export const DEFAULT_DAEMON_CONCURRENCY = 1;

/**
 * Resolve the daemon executor-pool width from validated configuration.
 *
 * `validateConfig` rejects values outside the accepted integer range [1, ∞),
 * so this resolver only needs to apply the absent-key default.
 */
export function resolveDaemonConcurrency(config?: HarnessConfig): number {
  return config?.daemon_concurrency ?? DEFAULT_DAEMON_CONCURRENCY;
}

/**
 * Default for the per-step `escalate` knob (#188). True means retries climb the
 * escalation ladder (effort, then model tier). Existing configs begin escalating
 * by default — the intended behavior change, documented as a migration note.
 */
export const DEFAULT_STEP_ESCALATE = true;

/** Resolve the project-only feature applicability opt-in. */
export function resolveFeatureApplicabilityConfig(config: Pick<HarnessConfig, 'feature_applicability'> | undefined): {
  enabled: boolean;
} {
  return { enabled: config?.feature_applicability?.enabled ?? false };
}

// ────────────────────────────────────────────────────────────────────────────
// Resolution
// ────────────────────────────────────────────────────────────────────────────

export interface ResolvedProviderNeutralStepConfig {
  step: StepName;
  max_retries: number;
  review: ReviewMode;
  skill?: string;
  hooks: { before?: string; after?: string };
  disabled: boolean;
  /**
   * Retry-as-escalation flag (#188). When true (default), the retry loop climbs
   * the escalation ladder on each attempt; when false, every attempt uses the
   * base (model, effort).
   */
  escalate: boolean;
}

export interface ResolvedProviderNativeStepConfig {
  model: string;
  effort: EffortLevel;
}

export interface ResolvedStepConfig extends ResolvedProviderNeutralStepConfig, ResolvedProviderNativeStepConfig {}

export interface ResolveOptions {
  /** CLI `--model` override. Beats every other source. */
  modelCliOverride?: string;
  /** CLI `--effort` override. Beats every other source. */
  effortCliOverride?: EffortLevel;
  /**
   * Current feature tier. Applied as `by_tier[tier]` overrides on top of
   * step/phase/default resolution.
   */
  tier?: ComplexityTier;
}

export interface ResolvePreferredProviderNativeInput {
  step: StepName;
  phase: Phase;
  preferredProvider: string;
  inheritedProvider: string;
  policy: ProviderModelPolicy;
  config?: HarnessConfig;
  options?: ResolveOptions;
  attempt?: number;
  escalate?: boolean;
}

export interface ResolveFallbackProviderNativeInput {
  step: StepName;
  tier?: ComplexityTier;
  policy: ProviderModelPolicy;
  providerKey?: string;
  config?: HarnessConfig;
  attempt: number;
  escalate: boolean;
}

export interface ResolvedFallbackProviderNativeConfig extends ResolvedProviderNativeStepConfig {
  modelFallbackLadder: readonly string[];
}

/**
 * Resolve every knob for a step.
 *
 * Precedence per field (highest wins):
 *   1. CLI override (model, effort only)
 *   2. steps.<name>.by_tier.<tier>           (when tier matches)
 *   3. steps.<name>
 *   4. phases.<PHASE>.by_tier.<tier>
 *   5. phases.<PHASE>
 *   6. defaults
 *   7. Provider policy
 *   8. Fallback
 */
export function resolveStepConfig(
  step: StepName,
  phase: Phase,
  policy: ProviderModelPolicy,
  config?: HarnessConfig,
  options?: ResolveOptions,
): ResolvedStepConfig;
/** @deprecated Pass a ProviderModelPolicy as the third argument. */
export function resolveStepConfig(
  step: StepName,
  phase: Phase,
  config?: HarnessConfig,
  options?: ResolveOptions,
): ResolvedStepConfig;
export function resolveStepConfig(
  step: StepName,
  phase: Phase,
  policyOrConfig?: ProviderModelPolicy | HarnessConfig,
  configOrOptions?: HarnessConfig | ResolveOptions,
  legacyOptions: ResolveOptions = {},
): ResolvedStepConfig {
  const hasExplicitPolicy = policyOrConfig !== undefined && 'stepModels' in policyOrConfig;
  const policy = hasExplicitPolicy ? (policyOrConfig as ProviderModelPolicy) : DEFAULT_PROVIDER_MODEL_POLICY;
  const config = hasExplicitPolicy
    ? (configOrOptions as HarnessConfig | undefined)
    : (policyOrConfig as HarnessConfig | undefined);
  const options = hasExplicitPolicy ? legacyOptions : ((configOrOptions as ResolveOptions | undefined) ?? {});
  const neutral = resolveProviderNeutralStepConfig(step, phase, policy, config, options);
  const native = resolveProviderNativeStepConfig(step, phase, policy, config, options);
  return {
    step: neutral.step,
    model: native.model,
    effort: native.effort,
    max_retries: neutral.max_retries,
    review: neutral.review,
    skill: neutral.skill,
    hooks: neutral.hooks,
    disabled: neutral.disabled,
    escalate: neutral.escalate,
  };
}

export function resolveProviderNativeStepConfig(
  step: StepName,
  phase: Phase,
  policy: ProviderModelPolicy,
  config?: HarnessConfig,
  options: ResolveOptions = {},
): ResolvedProviderNativeStepConfig {
  const stepCfg: StepConfig | undefined = config?.steps?.[step];
  const phaseCfg: PhaseConfig | undefined = config?.phases?.[phase];
  const defaultsCfg = config?.defaults;
  const tier = options.tier;

  // Tier-specific overrides from user config (step and phase)
  const stepTier = tier ? stepCfg?.by_tier?.[tier] : undefined;
  const phaseTier = tier ? phaseCfg?.by_tier?.[tier] : undefined;

  const policyStepTier = tier ? policy.stepTierOverrides[step]?.[tier] : undefined;

  const model =
    options.modelCliOverride ??
    stepTier?.model ??
    stepCfg?.model ??
    phaseTier?.model ??
    phaseCfg?.model ??
    defaultsCfg?.model ??
    policyStepTier?.model ??
    policy.stepModels[step] ??
    fallbackModelForPolicy(policy);

  const effort: EffortLevel =
    options.effortCliOverride ??
    stepTier?.effort ??
    stepCfg?.effort ??
    phaseTier?.effort ??
    phaseCfg?.effort ??
    defaultsCfg?.effort ??
    policyStepTier?.effort ??
    policy.stepEfforts[step] ??
    FALLBACK_EFFORT;

  return { model, effort };
}

/**
 * Resolve provider-native settings after provider selection.
 *
 * Phase/default model and effort belong to the inherited (first configured)
 * provider. An explicitly specialized step therefore keeps only its own
 * authored native settings (including tier overrides), CLI overrides, and the
 * selected provider's policy defaults.
 */
export function resolvePreferredProviderNativeStepConfig({
  step,
  phase,
  preferredProvider,
  inheritedProvider,
  policy,
  config,
  options,
  attempt = 1,
  escalate = false,
}: ResolvePreferredProviderNativeInput): ResolvedProviderNativeStepConfig {
  const base =
    preferredProvider === inheritedProvider
      ? resolveProviderNativeStepConfig(step, phase, policy, config, options)
      : (() => {
          const stepConfig = config?.steps?.[step];
          const specializedConfig: HarnessConfig | undefined =
            stepConfig === undefined ? undefined : { steps: { [step]: stepConfig } };
          return resolveProviderNativeStepConfig(step, phase, policy, specializedConfig, options);
        })();

  // Serial callers pass their already-escalated values as overrides. Only
  // candidate dispatches with no override climb here, preventing a retry from
  // being escalated twice while allowing validation-group preferred members to
  // use the same provider-native ladder as fallback members.
  return options?.modelCliOverride === undefined && options?.effortCliOverride === undefined
    ? escalateAttempt(base.model, base.effort, attempt, escalate, policy)
    : base;
}

/**
 * Resolve a fallback attempt entirely inside the fallback provider's native
 * domain. Primary config, CLI overrides, escalation values, and configured
 * ladders are intentionally absent from the input boundary.
 */
export function resolveFallbackProviderNativeStepConfig({
  step,
  tier,
  policy,
  providerKey = DEFAULT_PROVIDER,
  config,
  attempt,
  escalate,
}: ResolveFallbackProviderNativeInput): ResolvedFallbackProviderNativeConfig {
  // A configured-model provider owns model selection, but an authored step
  // still owns its effort. Preserve only that step-local effort precedence so
  // fallback cannot inherit the primary provider's model, phase, or defaults.
  const authoredStep = config?.steps?.[step];
  const authoredEffort = policy.requiresConfiguredModels
    ? ((tier ? authoredStep?.by_tier?.[tier]?.effort : undefined) ?? authoredStep?.effort)
    : undefined;
  const fallbackConfig = authoredEffort === undefined ? undefined : { steps: { [step]: { effort: authoredEffort } } };
  const base = resolveProviderNativeStepConfig(step, phaseForStep(step), policy, fallbackConfig, { tier });
  const native = escalateAttempt(base.model, base.effort, attempt, escalate, policy);

  return {
    ...native,
    modelFallbackLadder: selectFallbackLadder(policy, providerKey, config ?? {}),
  };
}

export function resolveProviderNeutralStepConfig(
  step: StepName,
  phase: Phase,
  policy: ProviderModelPolicy,
  config?: HarnessConfig,
  options: ResolveOptions = {},
): ResolvedProviderNeutralStepConfig {
  const stepCfg: StepConfig | undefined = config?.steps?.[step];
  const phaseCfg: PhaseConfig | undefined = config?.phases?.[phase];
  const defaultsCfg = config?.defaults;
  const tier = options.tier;
  const stepTier = tier ? stepCfg?.by_tier?.[tier] : undefined;
  const phaseTier = tier ? phaseCfg?.by_tier?.[tier] : undefined;
  const policyStepTier = tier ? policy.stepTierOverrides[step]?.[tier] : undefined;

  const max_retries =
    stepTier?.max_retries ??
    stepCfg?.max_retries ??
    phaseTier?.max_retries ??
    phaseCfg?.max_retries ??
    defaultsCfg?.max_retries ??
    policyStepTier?.max_retries ??
    DEFAULT_STEP_RETRIES[step] ??
    FALLBACK_RETRIES;

  // Review mode is fixed per step (not user-configurable) — it's a property
  // of the step's skill contract, not a tuning knob.
  const review: ReviewMode = DEFAULT_STEP_REVIEW[step] ?? FALLBACK_REVIEW;

  // #188: escalate follows the same step → phase → defaults precedence as the
  // other knobs (no tier/CLI override — it's a coarse per-step policy switch),
  // defaulting to DEFAULT_STEP_ESCALATE (true) when unset everywhere.
  const escalate: boolean = stepCfg?.escalate ?? phaseCfg?.escalate ?? defaultsCfg?.escalate ?? DEFAULT_STEP_ESCALATE;

  return {
    step,
    max_retries,
    review,
    skill: stepCfg?.skill,
    hooks: {
      before: stepCfg?.hooks?.before,
      after: stepCfg?.hooks?.after,
    },
    disabled: stepCfg?.disable === true,
    escalate,
  };
}

/**
 * Look up a step's phase from the registry. Delegates to `getStepDefinition`
 * so it resolves out-of-band steps (e.g. `remediate`) too — those are
 * dispatchable but absent from the linear `ALL_STEPS` sequence. A genuinely
 * unknown step still throws.
 */
export function phaseForStep(step: StepName): Phase {
  return getStepDefinition(step).phase;
}

// ────────────────────────────────────────────────────────────────────────────
// Rebase resolution attempt cap
// ────────────────────────────────────────────────────────────────────────────

/**
 * Default maximum number of Claude-assisted conflict-resolution attempts
 * inside the rebase step. Overridable via `rebase_resolution_attempts` in
 * the top-level HarnessConfig. 0 is valid (disables auto-resolution).
 * Negative or non-numeric values fall back to this default.
 */
export const DEFAULT_REBASE_RESOLUTION_ATTEMPTS = 3;

/**
 * Resolve the rebase-resolution attempt cap from HarnessConfig.
 *
 * Reads `config.rebase_resolution_attempts` (top-level HarnessConfig key).
 *
 * Resolution rules:
 *   - undefined / absent → DEFAULT_REBASE_RESOLUTION_ATTEMPTS (3)
 *   - integer >= 0       → use the value (0 = disabled, preserved as-is)
 *   - negative integer   → DEFAULT_REBASE_RESOLUTION_ATTEMPTS (3)
 *   - NaN or non-numeric → DEFAULT_REBASE_RESOLUTION_ATTEMPTS (3)
 */
export function resolveRebaseResolutionAttempts(config?: HarnessConfig): number {
  const override = config?.rebase_resolution_attempts;
  if (override === undefined || override === null) {
    return DEFAULT_REBASE_RESOLUTION_ATTEMPTS;
  }
  if (typeof override !== 'number' || !Number.isFinite(override) || override < 0) {
    return DEFAULT_REBASE_RESOLUTION_ATTEMPTS;
  }
  return override;
}

// ────────────────────────────────────────────────────────────────────────────
// Stale-claim auto-heal window (ADR-1 / FR-3)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Default staleness window, in milliseconds, for auto-healing stale
 * claimed-but-abandoned ledger entries (unclaim/requeue). 24 hours.
 * Overridable via `stale_claim_window_hours` in the top-level HarnessConfig.
 */
const DEFAULT_STALE_CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Resolve the stale-claim auto-heal window in milliseconds from HarnessConfig.
 *
 * Reads `config.stale_claim_window_hours` (top-level HarnessConfig key, in hours).
 *
 * Resolution rules:
 *   - undefined / absent → DEFAULT_STALE_CLAIM_WINDOW_MS (24h)
 *   - positive number    → the value converted to milliseconds
 *   - zero/negative/NaN/non-numeric → DEFAULT_STALE_CLAIM_WINDOW_MS (24h)
 */
export function resolveStaleClaimWindowMs(config?: HarnessConfig): number {
  const override = config?.stale_claim_window_hours;
  if (override === undefined || override === null) {
    return DEFAULT_STALE_CLAIM_WINDOW_MS;
  }
  if (typeof override !== 'number' || !Number.isFinite(override) || override <= 0) {
    return DEFAULT_STALE_CLAIM_WINDOW_MS;
  }
  return override * 60 * 60 * 1000;
}

// ────────────────────────────────────────────────────────────────────────────
// OAuth token park-and-poll timeout (TR-5)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Default timeout in minutes for OAuth token park-and-poll recovery.
 * When the daemon detects an expired operator OAuth token, it parks the build
 * and polls for token refresh. This timeout caps the polling duration.
 *
 * Configuration semantics:
 *   - 0 or negative → opt-out flag; auth failure HALTs immediately (no polling)
 *   - positive      → polling timeout in minutes
 */
export const DEFAULT_AUTH_PARK_TIMEOUT_MINUTES = 60;

/** Default bounded grace period for a project-supplied daemon teardown hook. */
const DEFAULT_TEARDOWN_TIMEOUT_SECONDS = 120;

/** Default bounded grace period for a project-supplied dispatch-start hook. */
const DEFAULT_DISPATCH_START_TIMEOUT_SECONDS = 120;

type DispatchStartTimeoutConfig = HarnessConfig & {
  dispatch_start_timeout_seconds?: unknown;
};

/**
 * Resolve the project dispatch-start hook timeout from HarnessConfig.
 *
 * A dispatch-start hook must always have a bounded grace period: absent values
 * use the default, and invalid runtime values warn once before falling back to
 * it.
 */
export function resolveDispatchStartTimeoutSeconds(config?: HarnessConfig): number {
  const override = (config as DispatchStartTimeoutConfig | undefined)?.dispatch_start_timeout_seconds;
  if (override === undefined) {
    return DEFAULT_DISPATCH_START_TIMEOUT_SECONDS;
  }
  if (typeof override !== 'number' || !Number.isFinite(override) || override <= 0) {
    console.warn(
      `Invalid dispatch_start_timeout_seconds ${JSON.stringify(override)}; using default ${DEFAULT_DISPATCH_START_TIMEOUT_SECONDS}.`,
    );
    return DEFAULT_DISPATCH_START_TIMEOUT_SECONDS;
  }
  return override;
}

/**
 * Resolve the project teardown hook timeout from HarnessConfig.
 *
 * A teardown hook must always have a bounded grace period: absent values use
 * the default, and invalid runtime values warn once before falling back to it.
 */
export function resolveTeardownTimeoutSeconds(config?: HarnessConfig): number {
  const override = config?.teardown_timeout_seconds;
  if (override === undefined) {
    return DEFAULT_TEARDOWN_TIMEOUT_SECONDS;
  }
  if (typeof override !== 'number' || !Number.isFinite(override) || override <= 0) {
    console.warn(
      `Invalid teardown_timeout_seconds ${JSON.stringify(override)}; using default ${DEFAULT_TEARDOWN_TIMEOUT_SECONDS}.`,
    );
    return DEFAULT_TEARDOWN_TIMEOUT_SECONDS;
  }
  return override;
}

/** Default lifecycle deadline, in minutes, before provider process spawn. */
const DEFAULT_PROVIDER_PREPARATION_TIMEOUT_MINUTES = 5;

/**
 * Resolve the provider preparation deadline without reading the deprecated
 * heartbeat compatibility key. Zero and negative values are preserved as
 * opt-out signals.
 *
 * @throws Error if the configured value is non-numeric or non-finite.
 */
export function resolveProviderPreparationTimeoutMinutes(config?: HarnessConfig): number {
  const override = config?.provider_preparation_timeout_minutes;
  if (override === undefined || override === null) {
    return DEFAULT_PROVIDER_PREPARATION_TIMEOUT_MINUTES;
  }
  if (typeof override !== 'number') {
    throw new Error(
      `Invalid provider_preparation_timeout_minutes: expected a number, got ${typeof override} (${JSON.stringify(override)})`,
    );
  }
  if (!Number.isFinite(override)) {
    throw new Error(`Invalid provider_preparation_timeout_minutes: must be a finite number, got ${override}`);
  }
  return override;
}

// ────────────────────────────────────────────────────────────────────────────
// Self-host guardrails (adr-2026-06-30-self-host-detection-seam / TR-11)
//
// The resolved shape every guardrail site reads. Resolution is SAFE-BY-DEFAULT:
// an absent block, or any omitted field, yields auto-detection with every gate
// ENABLED. A partial config can never silently disable a guardrail.
// ────────────────────────────────────────────────────────────────────────────

export const DEFAULT_SELF_HOST_ACTIVATION: SelfHostActivation = 'auto';

/** Default daemon build authentication mode (TR-1/2/3/4). */
export const DEFAULT_BUILD_AUTH_MODE = 'daemon-token';

/**
 * Default path for daemon build-auth token file (TR-1/2/3/4).
 * Resolves to ~/.ai-conductor/build-auth at resolution time.
 */
export function getDefaultBuildAuthTokenPath(): string {
  return `${homedir()}/.ai-conductor/build-auth`;
}

/** Fully-resolved self-host guardrail settings (no optional fields). */
export interface ResolvedSelfHostConfig {
  activation: SelfHostActivation;
  sandboxBuildEnv: boolean;
  liveContainment: boolean;
  versionApprovalGate: boolean;
  releaseArtifactGate: boolean;
  /** Declared version freeze (#261); null = no freeze (gate halts as before). */
  versionFreeze: string | null;
  /** Timeout in minutes for credentials park-and-poll (TR-2/3/4/5). */
  authParkTimeoutMinutes: number;
  /** Daemon build authentication mode (TR-1/2/3/4). Defaults to 'daemon-token'. */
  buildAuthMode: string;
  /** Expanded path to daemon build-auth token file (TR-1/2/3/4). Defaults to ~/.ai-conductor/build-auth. */
  buildAuthTokenPath: string;
}

/**
 * Expand ~ to home directory in a path string.
 * If the path starts with ~, it is replaced with the result of homedir().
 * Otherwise, the path is returned unchanged.
 */
function expandTildePath(path: string): string {
  if (path.startsWith('~')) {
    return path.replace(/^~/, homedir());
  }
  return path;
}

/**
 * Normalize a token path by trimming whitespace and expanding tilde.
 * Returns the default path if the input is empty/whitespace.
 */
function resolveTokenPath(rawPath: string | undefined): string {
  const trimmed = rawPath?.trim() || '';
  if (!trimmed) {
    return getDefaultBuildAuthTokenPath();
  }
  return expandTildePath(trimmed);
}

/**
 * Resolve the `harness_self_host` block to concrete settings. Absent block or
 * omitted fields default to the safe posture (auto-detect, all gates on).
 * Validation of the raw block happens in `validateConfig`; this resolver assumes
 * a validated (or absent) block and only applies defaults.
 */
export function resolveSelfHostConfig(config?: HarnessConfig): ResolvedSelfHostConfig {
  const block = config?.harness_self_host;
  const buildAuthBlock = block?.build_auth;

  let timeoutMinutes = block?.auth_park_timeout_minutes ?? 60;
  // Negative or non-numeric values fall back to 60
  if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 0) {
    timeoutMinutes = 60;
  }

  return {
    activation: block?.activation ?? DEFAULT_SELF_HOST_ACTIVATION,
    sandboxBuildEnv: block?.sandbox_build_env ?? true,
    liveContainment: typeof block?.live_containment === 'boolean' ? block.live_containment : true,
    versionApprovalGate: block?.version_approval_gate ?? true,
    releaseArtifactGate: block?.release_artifact_gate ?? true,
    // Blank/whitespace normalizes to null so a freeze can never "match" an
    // empty VERSION read — safe-by-default like every other field here.
    versionFreeze: block?.version_freeze?.trim() || null,
    authParkTimeoutMinutes: timeoutMinutes,
    // Daemon build authentication mode: explicit or default to daemon-token
    buildAuthMode: buildAuthBlock?.mode || DEFAULT_BUILD_AUTH_MODE,
    // Daemon build-auth token path: explicit, tilde-expanded, or default
    buildAuthTokenPath: resolveTokenPath(buildAuthBlock?.token_path),
  };
}

// ────────────────────────────────────────────────────────────────────────────
// build_review configuration (default-on judgement gate at the build →
// manual_test seam — replacement completion authority, #773 Task 4)
// ────────────────────────────────────────────────────────────────────────────

const DEFAULT_BUILD_REVIEW_ENABLED = true;
const DEFAULT_BUILD_REVIEW_ADJUDICATION_ENABLED = true;
const DEFAULT_SCOPE_CONTAINMENT_ENFORCED = false;
const DEFAULT_BUILD_REVIEW_MAX_PARALLEL = 4;
/**
 * Measured after Task 2 against the testquality-admits-724 fixture projection:
 * 3,496 UTF-8 bytes. One MiB leaves more than four times that measured size
 * while retaining a provider-agnostic byte bound.
 */
export const DEFAULT_TEST_QUALITY_MAX_PROJECTION_BYTES = 1_048_576;
/** Concrete execution policy for one independently-dispatched review rubric. */
export interface ResolvedBuildReviewRubricPolicy {
  /** Omitted policies retain the five-minute review acceptance budget. */
  readonly timeout_seconds?: number;
  readonly enabled: boolean;
  readonly max_projection_bytes: number;
  readonly llm_provider: ProviderSelection;
  readonly model: string;
  readonly effort: EffortLevel;
  readonly model_fallback_ladder: readonly string[];
  readonly max_retries: number;
  readonly escalate: boolean;
  readonly min_confidence: number;
  /** Absent preserves legacy behavior; no severity threshold is defaulted. */
  readonly min_severity?: BuildReviewSeverity;
  /** Severity floor applied after this rubric reaches its blocking-lap limit. */
  readonly post_limit_min_severity?: BuildReviewSeverity;
  /** Positive blocking-lap limit; absent means unlimited. */
  readonly max_blocking_laps?: number;
}

/** An enabled built-in rubric published for build-review execution. */
export interface ResolvedBuildReviewBuiltinCatalogEntry {
  readonly id: BuildReviewRubricId;
  readonly kind: 'builtin';
  readonly policy: ResolvedBuildReviewRubricPolicy;
}

/** An enabled project-defined rubric published for build-review execution. */
export interface ResolvedBuildReviewCustomCatalogEntry {
  readonly id: string;
  readonly kind: 'custom';
  readonly skill: string;
  readonly question: string;
  readonly source?: string;
  readonly resources: readonly string[];
  readonly paths?: readonly string[];
  readonly policy: ResolvedBuildReviewRubricPolicy;
  readonly contract: RubricContractDescriptor<
    BuildReviewFrozenInputScope,
    BuildReviewFrozenInputScope,
    BuildReviewCustomReviewerPayload,
    BuildReviewCustomFindingIdentity
  >;
}

export type ResolvedBuildReviewCatalogEntry =
  ResolvedBuildReviewBuiltinCatalogEntry | ResolvedBuildReviewCustomCatalogEntry;

/** Concrete post-join remediation adjudication setting. */
export interface ResolvedBuildReviewAdjudicationConfig {
  enabled: boolean;
}

/** Fully-resolved build_review settings (no optional fields). */
export interface ResolvedBuildReviewConfig {
  enabled: boolean;
  adjudication: ResolvedBuildReviewAdjudicationConfig;
  /** Opt-in GitHub issue filing for deferred findings; off records them unfiled. */
  fileDeferredFindingIssues: boolean;
  scopeContainmentEnforced: boolean;
  maxParallel: number;
  rubrics: Record<BuildReviewRubricId, ResolvedBuildReviewRubricPolicy>;
  /** Immutable enabled execution branches. */
  catalog: readonly ResolvedBuildReviewCatalogEntry[];
}

/**
 * Validate resolved custom descriptors before they join the live catalog.
 * The config resolver calls this exact boundary after policy resolution, so
 * malformed custom contracts cannot reach provider dispatch.
 */
export function resolveBuildReviewCustomCatalog(
  entries: readonly ResolvedBuildReviewCustomCatalogEntry[],
): readonly ResolvedBuildReviewCustomCatalogEntry[] {
  const validated = resolveBuildReviewContractCatalog(
    entries.map((entry) => ({
      id: entry.id,
      contract: entry.contract,
    })),
  );
  return Object.freeze(
    validated.map(({ id }, index) => {
      const entry = entries[index]!;
      if (entry.id !== id) throw new Error(`Build-review custom catalog order changed for ${id}`);
      return entry;
    }),
  );
}

/**
 * Resolve the `build_review` block to concrete settings.
 * Absent/malformed block defaults to ENABLED (#773 Task 4) — build_review's
 * test-quality is the replacement completion authority. Projects may still explicitly opt out
 * via `build_review.enabled: false`. Validation and warning emission for
 * malformed input happens in `validateConfig`; this resolver assumes a
 * validated (or absent) block and only applies the default.
 */
/** Per-rubric default efforts; explicit rubric or step config overrides. */
const DEFAULT_RUBRIC_EFFORT: Readonly<Record<BuildReviewRubricId, 'medium' | 'high'>> = {
  testQuality: 'high',
  security: 'high',
  implementationQuality: 'medium',
};

function freezeProviderSelection(selection: ProviderSelection): ProviderSelection {
  return Array.isArray(selection) ? (Object.freeze([...selection]) as unknown as string[]) : selection;
}

function freezeRubricPolicy(policy: ResolvedBuildReviewRubricPolicy): ResolvedBuildReviewRubricPolicy {
  return Object.freeze({
    ...policy,
    llm_provider: freezeProviderSelection(policy.llm_provider),
    model_fallback_ladder: Object.freeze([...policy.model_fallback_ladder]),
  });
}

/**
 * Review laps a rubric may block before its later findings become advisory
 * (adr-2026-10-19-build-review-finding-severity-advisory-threshold D8).
 * Rubrics absent here are unlimited unless their config declares a limit.
 */
const DEFAULT_RUBRIC_MAX_BLOCKING_LAPS: Partial<Record<BuildReviewRubricId, number>> = {
  implementationQuality: 2,
};

/** `0` is the explicit unlimited value, resolved as an absent limit. */
function resolveMaxBlockingLaps(limit: number | undefined): { readonly max_blocking_laps?: number } {
  return limit === undefined || limit === 0 ? {} : { max_blocking_laps: limit };
}

export function resolveBuildReviewConfig(
  config?: HarnessConfig,
  policy: ProviderModelPolicy = DEFAULT_PROVIDER_MODEL_POLICY,
  options: ResolveOptions = {},
): ResolvedBuildReviewConfig {
  const block = config?.build_review;
  const outerStepConfig = config?.steps?.build_review;
  const inheritedProviderSelection = outerStepConfig?.llm_provider ?? config?.llm_provider ?? DEFAULT_PROVIDER;
  const inheritedPrimaryProvider = normalizeProviderSelection(inheritedProviderSelection)[0] ?? DEFAULT_PROVIDER;
  const inheritedPolicy =
    outerStepConfig?.llm_provider === undefined && config?.llm_provider === undefined
      ? policy
      : resolveProviderModelPolicy(inheritedPrimaryProvider, { config });
  const resolveRubricPolicy = (
    rubric: BuildReviewRubricConfig | BuildReviewCustomRubricConfig | undefined,
    defaultEnabled: boolean,
    defaultEffort?: EffortLevel,
    defaultMaxBlockingLaps?: number,
  ): ResolvedBuildReviewRubricPolicy => {
    // Default efforts weight the judgement-heavy rubrics up and the narrow
    // root-cause check down. They apply only when neither the rubric nor the
    // outer step authored an effort — explicit config always wins.
    const rubricEffort = rubric?.effort ?? (outerStepConfig?.effort === undefined ? defaultEffort : undefined);
    const rubricProvider = rubric?.llm_provider ?? inheritedProviderSelection;
    const rubricPrimaryProvider = normalizeProviderSelection(rubricProvider)[0] ?? inheritedPrimaryProvider;
    const rubricPolicy =
      rubric?.llm_provider === undefined
        ? inheritedPolicy
        : resolveProviderModelPolicy(rubricPrimaryProvider, { config });
    const rubricConfig: HarnessConfig = {
      ...config,
      steps: {
        ...config?.steps,
        build_review: {
          ...outerStepConfig,
          ...(rubric?.model === undefined ? {} : { model: rubric.model }),
          ...(rubricEffort === undefined ? {} : { effort: rubricEffort }),
          ...(rubric?.max_retries === undefined ? {} : { max_retries: rubric.max_retries }),
          ...(rubric?.escalate === undefined ? {} : { escalate: rubric.escalate }),
        },
      },
    };
    // An explicitly routed rubric must not inherit native Claude/Codex values
    // from its siblings. Keep only its own authored native overrides, while
    // provider-neutral retry settings continue to inherit normally.
    const nativeConfig =
      rubricPrimaryProvider === inheritedPrimaryProvider
        ? rubricConfig
        : ({
            steps: {
              build_review: {
                ...(rubric?.model === undefined ? {} : { model: rubric.model }),
                ...(rubricEffort === undefined ? {} : { effort: rubricEffort }),
              },
            },
          } satisfies HarnessConfig);
    const resolvedNative = resolveProviderNativeStepConfig(
      'build_review',
      'BUILD',
      rubricPolicy,
      nativeConfig,
      options,
    );
    const resolvedNeutral = resolveProviderNeutralStepConfig(
      'build_review',
      'BUILD',
      rubricPolicy,
      rubricConfig,
      options,
    );
    return freezeRubricPolicy({
      enabled: rubric?.enabled ?? defaultEnabled,
      ...(rubric?.timeout_seconds === undefined ? {} : { timeout_seconds: rubric.timeout_seconds }),
      max_projection_bytes: rubric?.max_projection_bytes ?? DEFAULT_TEST_QUALITY_MAX_PROJECTION_BYTES,
      llm_provider: rubricProvider,
      model: resolvedNative.model,
      effort: resolvedNative.effort,
      model_fallback_ladder:
        rubric?.model_fallback_ladder ??
        (rubricPrimaryProvider === inheritedPrimaryProvider
          ? selectFallbackLadder(inheritedPolicy, inheritedPrimaryProvider, config ?? {})
          : rubricPolicy.modelFallbackLadder),
      max_retries: resolvedNeutral.max_retries,
      escalate: resolvedNeutral.escalate,
      min_confidence: rubric?.min_confidence ?? 0,
      ...(rubric?.min_severity === undefined ? {} : { min_severity: rubric.min_severity }),
      post_limit_min_severity: rubric?.post_limit_min_severity ?? 'critical',
      ...resolveMaxBlockingLaps(rubric?.max_blocking_laps ?? defaultMaxBlockingLaps),
    });
  };
  const rubrics = Object.fromEntries(
    BUILD_REVIEW_RUBRIC_IDS.map((rubricId) => [
      rubricId,
      resolveRubricPolicy(
        block?.rubrics?.[rubricId],
        BUILD_REVIEW_RUBRIC_DEFAULT_ENABLED[rubricId],
        DEFAULT_RUBRIC_EFFORT[rubricId],
        DEFAULT_RUBRIC_MAX_BLOCKING_LAPS[rubricId],
      ),
    ]),
  ) as Record<BuildReviewRubricId, ResolvedBuildReviewRubricPolicy>;
  const customRubrics = block?.custom_rubrics;
  const customEntries =
    customRubrics !== null && typeof customRubrics === 'object' && !Array.isArray(customRubrics)
      ? Object.entries(customRubrics)
      : [];
  const customCatalog =
    block?.enabled === false
      ? (Object.freeze([]) as readonly ResolvedBuildReviewCustomCatalogEntry[])
      : resolveBuildReviewCustomCatalog(
          customEntries.flatMap(([id, custom]): ResolvedBuildReviewCustomCatalogEntry[] => {
            const declaration = custom as BuildReviewCustomRubricConfig;
            const policy = resolveRubricPolicy(declaration, false);
            return policy.enabled
              ? [
                  resolveBuildReviewCustomContract({
                    id,
                    kind: 'custom' as const,
                    skill: declaration.skill,
                    question: declaration.question,
                    ...(declaration.source === undefined ? {} : { source: declaration.source }),
                    resources: Object.freeze([...(declaration.resources ?? [])]),
                    ...(declaration.paths === undefined ? {} : { paths: Object.freeze([...declaration.paths]) }),
                    policy,
                  }),
                ]
              : [];
          }),
        );
  const catalog =
    block?.enabled === false
      ? (Object.freeze([]) as readonly ResolvedBuildReviewCatalogEntry[])
      : Object.freeze([
          ...BUILD_REVIEW_RUBRIC_IDS.flatMap((id): ResolvedBuildReviewCatalogEntry[] => {
            const policy = rubrics[id];
            return policy.enabled ? [Object.freeze({ id, kind: 'builtin' as const, policy })] : [];
          }),
          ...customCatalog,
        ]);
  const enabledRubricCount = catalog.length;

  return {
    enabled: block?.enabled ?? DEFAULT_BUILD_REVIEW_ENABLED,
    adjudication: {
      enabled: block?.adjudication?.enabled ?? DEFAULT_BUILD_REVIEW_ADJUDICATION_ENABLED,
    },
    fileDeferredFindingIssues: block?.fileDeferredFindingIssues === true,
    scopeContainmentEnforced:
      typeof block?.scopeContainmentEnforced === 'boolean'
        ? block.scopeContainmentEnforced
        : DEFAULT_SCOPE_CONTAINMENT_ENFORCED,
    maxParallel: Math.min(block?.maxParallel ?? DEFAULT_BUILD_REVIEW_MAX_PARALLEL, enabledRubricCount),
    rubrics,
    catalog,
  };
}
