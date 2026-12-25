import type { ComplexityTier, EnforcementLevel, StepName, Phase } from './steps.js';
import type { BuildReviewSeverity } from './build-review.js';

export const BUILD_REVIEW_RUBRIC_IDS = ['testQuality', 'security', 'implementationQuality'] as const;

/**
 * Claude's native reasoning effort levels — set per invocation via
 * `CLAUDE_CODE_EFFORT_LEVEL` env var. Controls adaptive thinking budget.
 *
 * Model support:
 *   - Opus 4.7: all five (low / medium / high / xhigh / max)
 *   - Opus 4.6, Sonnet 4.6: low / medium / high / max (no xhigh)
 */
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface MonitorConfig {
  llm_provider?: string;
  model?: string;
  effort?: EffortLevel;
}

/**
 * Artifact-review flow per step. Fixed per step (not user-configurable) —
 * set in resolved-config.ts's DEFAULT_STEP_REVIEW table:
 *   - auto: silently record approval; no prompt
 *   - manual: always prompt the user
 *   - conditional: auto-approve unless the skill wrote
 *     `.pipeline/review-required-<step>` (signalling it found issues
 *     worth human attention), except `architecture_review_as_built`, whose
 *     conditional review is derived from its typed verdict
 */
export type ReviewMode = 'auto' | 'manual' | 'conditional';

/** One provider key or an ordered provider fallback sequence. */
export type ProviderSelection = string | string[];
/** Whether a step may fall back beyond its explicit provider selection. */
export type ProviderSubstitutionPolicy = 'allow' | 'disallow';

/** Provider-native model policy overrides keyed by a built-in provider id. */
export interface ProviderModelConfig {
  /** Default provider-native model when a step does not name one. */
  model?: string;
  /** Ordered provider-native models used by retry escalation. */
  model_escalation_order?: string[];
  /** Ordered provider-native models used after model-unavailable failures. */
  model_fallback_ladder?: string[];
  /** Pi-only opt-in to project-owned .pi files for unattended dispatches. */
  trust_project_files?: boolean;
  /** Pi-only: load the operator-installed pi-subagents extension on writable dispatches. */
  subagents?: boolean;
}

/**
 * Overrides that kick in when the feature's current complexity tier matches.
 * Every field is optional — unset falls back to the step/phase/default value.
 * Applied ON TOP of the step's base config at resolve time.
 */
export interface TierOverride {
  model?: string;
  effort?: EffortLevel;
  max_retries?: number;
}

/**
 * A branch inside a `parallel` group. Each branch has a name and its own
 * step configuration (model, effort, skill, etc.).
 */
export interface ParallelBranch {
  /** Unique name within the group. Used to form synthetic state key: <group>__<branch>. */
  name: string;
  /** Skill to run for this branch. */
  skill: string;
  /** Model override for this branch. */
  model?: string;
  /** Effort override for this branch. */
  effort?: EffortLevel;
  /**
   * When false (default): a failure in this branch blocks the group and
   * propagates as a group failure. When true: this branch's failure is
   * logged but the group continues and succeeds.
   */
  advisory?: boolean;
}

/**
 * Configuration for a single step. Every key is optional — unset values fall
 * back through phases > defaults > hardcoded baselines.
 *
 * Built-in steps (those declared in ALL_STEPS) may set any subset of keys.
 * Custom steps (not in ALL_STEPS) MUST set `after` plus either `skill` or a
 * `parallel` group so the registry knows where and how to insert them.
 */
interface SharedStepConfig {
  /** Provider selection for this step. Unset steps inherit the first run-level entry. */
  llm_provider?: ProviderSelection;
  /** Overrides the run-level provider substitution policy for this step. */
  provider_substitution?: ProviderSubstitutionPolicy;

  /** Claude model: alias ("haiku"|"sonnet"|"opus"|"fable") or full ID. */
  model?: string;

  /** Claude `/effort` level — sets CLAUDE_CODE_EFFORT_LEVEL for this step. */
  effort?: EffortLevel;

  /** Retry budget before recovery-menu escalation. */
  max_retries?: number;

  /** Skip this step entirely. Built-in gating/structural steps cannot be disabled. */
  disable?: boolean;

  /**
   * Retry-as-escalation opt-out (#188). Default true: on retry the step climbs
   * the escalation ladder (effort, then model tier). Set false to pin the base
   * model/effort across every retry (identical-retry, pre-#188 behavior).
   */
  escalate?: boolean;

  /** Shell hooks run before/after the step. Paths are project-relative. */
  hooks?: {
    before?: string;
    after?: string;
  };

  /** Tier-specific overrides applied when state.complexity_tier matches. */
  by_tier?: Partial<Record<ComplexityTier, TierOverride>>;

  // --- Custom-step-only fields -----------------------------------------------

  /** (Custom steps only) Insert after this existing step. */
  after?: StepName | string;

  /** (Custom steps only) Enforcement level. Required when adding a step. */
  enforcement?: EnforcementLevel;

  /** (Custom steps only) Exact repository-relative completion marker path. */
  completion_artifact?: string;

  /**
   * (Custom steps only) Force gate-loop membership. When omitted, the step
   * inherits its `after` target's loop membership — so a custom step inserted
   * among the loop steps (build…finish) joins the loop automatically. Set
   * `gate: false` to keep a step in the loop region out of the loop.
   */
  gate?: boolean;

  /**
   * (Custom steps only) Mark this upstream gate as re-openable by a downstream
   * kickback. Opt-in (default false).
   */
  kickback_target?: boolean;

  /** BUILD-owned command execution point (custom command entries only). */
  at?: 'before_build_pre_check';
  /** Trusted repository command run by BUILD. */
  command?: string;
  /** Maximum command duration in seconds; defaults to 300. */
  timeout_seconds?: number;
  /** Whether BUILD may commit an admitted result; defaults to false. */
  commit?: boolean;

  // --- Conditional + Parallel primitives ------------------------------------

  /**
   * Boolean expression evaluated against current conductor state. When the
   * expression evaluates to false the step is skipped and a `when_skip` event
   * is emitted. On a `parallel` group, this skips every branch (ADR
   * `004-when-parallel-workflow-dsl`).
   *
   * Supported forms:
   *   tier == L
   *   tier in [M, L]
   *   phase == BUILD
   *   ${state_key} == value
   *   A && B   (conjunction of any two of the above)
   */
  when?: string;

  /**
   * Concurrent branch group. When present, the step runs each branch via
   * Promise.all. Mutually exclusive with `skill`.
   *
   * Synthetic state keys written to conduct-state.json:
   *   <step_name>__<branch_name>  → "done" | "skipped" | "failed"
   */
}

/**
 * Configuration for a single step. A step can dispatch one skill or a
 * parallel branch group, but never both.
 */
export type StepConfig = SharedStepConfig &
  (
    | {
        /** Replace the default SKILL.md file with this path. */
        skill?: string;
        parallel?: never;
      }
    | {
        skill?: never;
        /** Concurrent branch group. */
        parallel?: ParallelBranch[];
      }
  );

/**
 * Phase-wide defaults. Apply to every step in the phase unless overridden.
 */
export interface PhaseConfig {
  model?: string;
  effort?: EffortLevel;
  max_retries?: number;
  /** Retry-as-escalation opt-out for every step in the phase (#188). Default true. */
  escalate?: boolean;
  by_tier?: Partial<Record<ComplexityTier, TierOverride>>;
}

/**
 * Global defaults. Apply to every step unless the step or its phase overrides.
 */
export interface DefaultsConfig {
  model?: string;
  effort?: EffortLevel;
  max_retries?: number;
  /** Retry-as-escalation opt-out for every step (#188). Default true. */
  escalate?: boolean;
}

/**
 * User-level global state: harness update channel, detected version, last
 * check timestamp. Lives in ~/.ai-conductor/config.yml. Project configs
 * should not override this block — it's per-user, not per-repo.
 */
export interface ConductorConfig {
  update_channel?: 'tagged' | 'stable' | 'main';
  auto_check?: boolean;
  current_version?: string;
  last_checked_at?: string;
}

/**
 * Markdown viewer resolution: used by conduct artifact-review + changelog
 * rendering to invoke the user's preferred viewer. `command` + `args` are
 * the resolved form (a preset pre-fills these). `{file}` in any arg is
 * substituted with the file path at invocation time.
 */
export interface MarkdownViewerConfig {
  preset?: string;
  command?: string;
  args?: string[];
  mode?: 'inline' | 'blocking' | 'external';
}

/**
 * Preferred Mermaid renderer — turns the ```mermaid blocks inside generated
 * `.md` artifacts (architecture diagrams, ADRs) into visuals at the approval
 * gate. Parallels {@link MarkdownViewerConfig}. `command` is empty for the
 * `html`/`none` presets (which need no external tool). `{file}` is substituted
 * with the source path and `{out}` with the rendered output path at invocation.
 */
export interface MermaidRendererConfig {
  preset?: string;
  command?: string;
  args?: string[];
  mode?: 'inline' | 'blocking' | 'external';
}

/**
 * Staleness thresholds for the project-level `assess` prelude step. Either
 * signal (time OR commit count) being exceeded makes an existing assessment
 * "stale"; the user is prompted before a re-run is triggered. Defaults live
 * in `project-prelude.ts` (`DEFAULT_ASSESS_STALE_*`).
 */
export interface AssessConfig {
  stale_after_days?: number;
  stale_after_commits?: number;
}

/** Environment-variable reference for an OTLP HTTP header value. */
export interface OtelHeaderEnvironmentReference {
  env: string;
}

/** Command reference for an OTLP HTTP header value, resolved when telemetry is sent. */
export interface OtelHeaderCommandReference {
  command: string[];
  prefix?: string;
  cache_seconds?: number;
}

export type OtelHeaderReference = OtelHeaderEnvironmentReference | OtelHeaderCommandReference;

/** Toggles for provenance fields exported with OpenTelemetry traces. */
export interface OtelProvenanceConfig {
  commit?: boolean;
  pr?: boolean;
  issue?: boolean;
  feature?: boolean;
}

/** Durable OTLP/HTTP export spool settings. */
export interface OtelSpoolConfig {
  /** Whether durable spooling is enabled. Defaults to true for OTLP/HTTP. */
  enabled?: boolean;
  /** Maximum durable spool size in bytes. Defaults to 512 MiB. */
  max_bytes?: number;
}

/**
 * OpenTelemetry exporter configuration. When present in HarnessConfig, the
 * OTel visualizer plugin is constructed and attached to the event bus.
 * Absent means disabled (FR-1 default-off).
 */
export interface OtelConfig {
  /** Transport: 'otlp' pushes to an OTLP endpoint; 'file' writes OTLP-JSON lines. */
  exporter: 'otlp' | 'file';
  /** OTLP endpoint URL. Required when exporter='otlp'. */
  endpoint?: string;
  /** File path for file transport. Defaults to '.pipeline/otel.jsonl'. */
  file?: string;
  /** OTLP wire protocol. Defaults to 'http/protobuf' (port 4318). */
  protocol?: 'http/protobuf' | 'grpc';
  /** OTLP HTTP headers whose values are resolved from an environment variable or command. */
  headers?: Record<string, OtelHeaderReference>;
  /** Optional metric project identity. Defaults to the project root basename. */
  project_name?: string;
  /** Stable worker identity for daemon-scoped metric Resources. */
  worker_name?: string;
  /** Static attributes carried on every exported telemetry signal. */
  attributes?: Record<string, string>;
  /** Trace provenance fields to export. All fields default to true. */
  provenance?: OtelProvenanceConfig;
  /** Durable OTLP/HTTP export spool settings. */
  spool?: OtelSpoolConfig;
}

/**
 * Intra-step build progress event config: polling cadence, quiet/stall
 * thresholds, and heartbeat cadence for the build progress emitter on the
 * conductor event bus. All fields optional — absent block resolves to
 * documented defaults (see `resolveBuildProgressConfig` in engine/config.ts).
 */
export interface BuildProgressConfig {
  /** How often (seconds) to poll for build progress. Defaults to 30. */
  poll_seconds?: number;
  /** Minutes of no output before a step is considered stalled. Defaults to 15. */
  quiet_minutes?: number;
  /** Minutes between heartbeat events while a step is running. Defaults to 5. */
  heartbeat_minutes?: number;
  /** Master on/off switch for build progress events. Defaults to true. */
  enabled?: boolean;
  /** Minutes of active-but-non-committing work before a stall is reported. Defaults to 45. */
  active_stall_minutes?: number;
  /** Action when active-but-non-committing work reaches the stall bound. Defaults to warn. */
  active_stall_action?: 'warn' | 'end_attempt';
}

/** Opt-in bounds for a provider invocation that is both silent and CPU-idle. */
export interface ProviderDeadTurnConfig {
  /** Minutes without output or meaningful CPU activity before warning. */
  warn_after_minutes?: number;
  /** Minutes without output or meaningful CPU activity before ending an attempt. */
  end_after_minutes?: number;
  /** CPU growth as a percentage of wall time that counts as activity. Defaults to 1. */
  max_cpu_percent?: number;
  /** Process-tree CPU polling interval in seconds. Defaults to 60. */
  poll_seconds?: number;
}

/** Live provider-stream observation cadence. Non-positive intervals use the default. */
export interface ProviderStreamConfig {
  /** Minimum milliseconds between progress events. Defaults to 5000 when absent or non-positive. */
  min_interval_ms?: number;
}

/**
 * Progress-aware build halt/park config (build_progress_halt): raises the
 * retry ceiling while a build keeps resolving tasks, so a build resolving
 * >=1 additional task per attempt/dispatch keeps re-dispatching instead of
 * halting when the fixed retry budget is exhausted. All fields optional —
 * absent block resolves to documented defaults (owned by runtime default
 * resolution/validation, not this type).
 */
export interface BuildProgressHaltConfig {
  /** Master on/off switch for progress-aware halt. */
  enabled?: boolean;
  /** Ceiling on retry attempts before halting, when progress is being made. */
  attempt_ceiling?: number;
  /** Ceiling on dispatches before halting, when progress is being made. */
  dispatch_ceiling?: number;
}

/**
 * Kickback→build no-op escalation config (adr-2026-07-13-kickback-build-no-op-escalation,
 * D2/Story 4): when a kickback→build re-entry ends with zero net progress
 * AND the gate's verdict is unchanged, the loop HALTs instead of re-kicking
 * toward `MAX_KICKBACKS_PER_GATE`. All fields optional — absent block
 * resolves to `{ enabled: true }`. `enabled: false` reverts to the prior
 * re-kick-until-cap behavior; D1 (the `planRemediation` route-into-no-op
 * guard) is fail-closed correctness and is NOT gated by this flag.
 */
export interface KickbackEscalationConfig {
  /** Master on/off switch for the D2 zero-progress/unchanged-verdict escalation. Omitted → true. */
  enabled?: boolean;
}

/**
 * Cumulative build-review convergence-bound kill-switch. An absent block
 * resolves to `{ enabled: true }`, mirroring `KickbackEscalationConfig`.
 */
export interface CumulativeKickbackBoundConfig {
  /** Master on/off switch for the cumulative convergence bound. Omitted → true. */
  enabled?: boolean;
}

/**
 * Gate-code-validity-on-redispatch kill-switch (gate-code-validity-on-redispatch,
 * #817, Task 8): master on/off switch for the `gateVerdictStillValid` preserve
 * check that lets `build_review`/`prd_audit`/`architecture_review_as_built`/
 * `manual_test` completion predicates (and `sweepStaleReviewArtifacts`) reuse a
 * stale-mtime PASS verdict whose stamped code surface is unchanged, instead of
 * forcing a re-run. Absent block resolves to `{ enabled: true }` (feature ON by
 * default — mirrors `KickbackEscalationConfig`'s pattern). `enabled: false`
 * restores pre-feature behavior EXACTLY: pure mtime-freshness, zero reads of
 * any codeStamp/sidecar/git-diff.
 */
export interface GateCodeValidityConfig {
  /** Master on/off switch for the code-validity preserve check. Omitted → true. */
  enabled?: boolean;
}

/**
 * Retry-routing config kill-switch (retry_routing): master on/off switch for
 * classifying a retry as "rerun" vs "route" (rather than always re-dispatching
 * the same step). Absent block resolves to the documented default (owned by
 * runtime default resolution/validation, not this type).
 */
export interface RetryRoutingConfig {
  /** Master on/off switch for retry classify rerun-vs-route. Defaults to true. */
  enabled?: boolean;
}

/** Per-project opt-in for declaring selected feature steps inapplicable. */
export interface FeatureApplicabilityConfig {
  enabled?: boolean;
}

/**
 * How harness self-host mode is decided (adr-2026-06-30-self-host-detection-seam):
 *   - 'auto'      → path-based auto-detection (build repo root == harness root)
 *   - 'force_on'  → treat ANY repo as the harness self-build (testing)
 *   - 'force_off' → never self-host, even for the harness repo (escape hatch)
 */
export type SelfHostActivation = 'auto' | 'force_on' | 'force_off';

/**
 * Self-host guardrail configuration (sibling to `otel` / owner-gate keys).
 * ABSENT means the safe default: auto-detect, all gates ON. Every field is
 * optional; an omitted gate toggle defaults to ENABLED — a partial config can
 * never silently disable a guardrail (TR-11). Validated in `validateConfig()`.
 */
export interface HarnessSelfHostConfig {
  /** Activation strategy. Omitted → 'auto'. */
  activation?: SelfHostActivation;
  /** Run the self-build under a throwaway CLAUDE_CONFIG_DIR (TR-5/6). Omitted → true. */
  sandbox_build_env?: boolean;
  /** Contain the dispatch from the live checkout with bubblewrap. Omitted → true. */
  live_containment?: boolean;
  /** HALT for operator VERSION-bump approval at finish (TR-7). Omitted → true. */
  version_approval_gate?: boolean;
  /** HALT on integrity/CHANGELOG/migration gate failure (TR-8/9/10). Omitted → true. */
  release_artifact_gate?: boolean;
  /**
   * Declared version freeze (#261): the operator's standing "current version,
   * no bump" approval. While it matches the repo VERSION the approval gate
   * self-satisfies (records the approval marker, no HALT); any other VERSION
   * still halts — a freeze never approves an actual bump. Omitted → no freeze.
   */
  version_freeze?: string;
  /**
   * Timeout in minutes for OAuth token park-and-poll recovery (TR-2/3/4/5).
   * Default: 60 (one hour). When the pre-flight detects an expired operator
   * OAuth token, it parks the build and polls for token refresh until this
   * timeout elapses. 0 disables the timeout (immediate credentials-specific HALT).
   * Omitted → 60.
   */
  auth_park_timeout_minutes?: number;
  /**
   * Daemon build authentication configuration (TR-1/2/3/4).
   * Specifies the authentication mode and token path for daemon-owned build
   * credentials. Omitted → defaults applied by resolveSelfHostConfig.
   */
  build_auth?: {
    /** Authentication mode: 'daemon-token' or 'api-key'. Optional; defaults apply at resolution. */
    mode?: string;
    /** Path to the daemon build-auth token file. Optional; defaults apply at resolution. */
    token_path?: string;
  };
}

/**
 * `changed` runs `changed_command` (changed-only tests against the merge-base)
 * on BUILD laps and requires an aggregate-basis PASS at the FINISH fence.
 */
export type TestSuiteVerificationMode = 'aggregate' | 'scoped' | 'changed';

/** Closed vocabulary shared by full-suite fingerprints and drift budgets. */
export type TestSuiteDriftCategory =
  | 'additional_inputs'
  | 'dependencies'
  | 'environment'
  | 'migrations'
  | 'project_config'
  | 'source'
  | 'test_infrastructure'
  | 'tests';

/** A declared per-category tolerance for drift since an attested PASS. */
export type TestSuiteDriftBudgetBound = 'none' | 'unlimited' | number;

/** Fully resolved verification settings with a bound for every drift category. */
/**
 * When `changed` mode runs the aggregate suite before publication:
 * `before_publish` requires a current aggregate PASS at FINISH/SHIP;
 * `once` requires one aggregate PASS per feature, then changed-only laps suffice;
 * `skip` never requires it (the changed-only PASS satisfies FINISH/SHIP).
 */
export type TestSuiteFullSuitePolicy = 'before_publish' | 'once' | 'skip';

export interface TestSuiteVerificationConfig {
  mode: TestSuiteVerificationMode;
  /** Only meaningful (and only accepted) with mode `changed`; defaults to `before_publish`. */
  full_suite?: TestSuiteFullSuitePolicy;
  drift_budget: Record<TestSuiteDriftCategory, TestSuiteDriftBudgetBound>;
}

/** A command entry in an ordered aggregate test suite sequence. */
export interface TestSuiteCommandConfig {
  command: string;
  working_directory?: string;
  timeout_seconds?: number;
}

/** Project-owned aggregate test operation used by full-suite verification. */
export interface TestSuiteConfig {
  command?: string;
  commands?: TestSuiteCommandConfig[];
  scoped_command?: string;
  /** Changed-only lap command; `{base}` is replaced with the merge-base SHA. */
  changed_command?: string;
  /**
   * Bounded static checks BUILD runs before it completes (adr-2026-08-01 D11).
   * Never aggregate proof: it writes no evidence and never satisfies `test_suite`.
   */
  pre_check?: TestSuiteCommandConfig[];
  /** Run every independent pre-check entry and report all failures during BUILD. */
  pre_check_report_all?: boolean;
  working_directory?: string;
  timeout_seconds?: number;
  inputs?: string[];
  environment?: string[];
  verification?: TestSuiteVerificationConfig;
}

export type AggregateTestSuiteConfig = TestSuiteConfig & ({ command: string } | { commands: TestSuiteCommandConfig[] });

/** Per-project work-tracker backend selection. */
export type TrackerConfig =
  | { backend: 'github' }
  | {
      backend: 'jira';
      transport?: 'api' | 'mcp';
      credentials?: string;
      site?: string;
      project_key?: string;
    };

export interface HarnessConfig {
  monitor?: MonitorConfig;
  harness_version?: string;
  defaults?: DefaultsConfig;
  phases?: Partial<Record<Phase, PhaseConfig>>;
  /**
   * Keyed by step name. Includes both built-in steps (override their knobs)
   * and custom steps (new entries with `after` + `skill`).
   */
  steps?: Record<string, StepConfig>;
  /** Bytes read from `.github/pull_request_template.md`, when that file exists. */
  pr_template_bytes?: string;
  /** Exact template region bytes keyed by the declared custom step that owns them. */
  pr_template_region_owners?: Record<string, string>;
  complexity?: Record<string, never>;
  /**
   * PRD-audit remediation limits. A positive integer applies to every tier;
   * a tier map selectively overrides the S/M/L defaults.
   */
  prd_audit?: {
    max_remediation_laps?: number | Partial<Record<ComplexityTier, number>>;
    max_appended_tasks?: number;
    max_appended_ratio?: number;
    halt_on_any_plan_gap?: boolean;
  };
  /** As-built remediation policy and its optional tier-aware lap limits. */
  architecture_review_as_built?: {
    checks?: Record<string, { tiers?: ComplexityTier[] }>;
    remediation?: { enabled?: boolean };
    max_remediation_laps?: number | Partial<Record<ComplexityTier, number>>;
  };
  /** User-level global state — loaded from ~/.ai-conductor/config.yml. */
  conductor?: ConductorConfig;
  /** Preferred markdown viewer — user-level default, project can override. */
  markdown_viewer?: MarkdownViewerConfig;
  /** Preferred Mermaid renderer — user-level default, project can override. */
  mermaid_renderer?: MermaidRendererConfig;
  /** Project-level assess staleness thresholds (optional). */
  assess?: AssessConfig;
  /**
   * Extra glob patterns the `acceptance_specs` completion check should accept,
   * ADDED to (never replacing) the built-in defaults in
   * `STEP_ARTIFACT_GLOBS.acceptance_specs`. Lets a repo declare where its specs
   * actually live so the gate doesn't false-halt. Monorepos whose specs sit
   * under package subdirectories use a leading `*\/` to match any immediate
   * subdir without naming each package, e.g.
   * `['*\/spec/**', '*\/__tests__/**']`. Literal prefixes (`api/spec/**`) work
   * too. (The `\` above is only to keep this comment from closing early.)
   */
  acceptance_spec_globs?: string[];
  /** Project-owned aggregate test operation used by the full-suite gate. */
  test_suite?: TestSuiteConfig;
  /**
   * Ordered LLM provider selection. The first entry is inherited by steps
   * without an explicit `llm_provider` selection.
   */
  llm_provider?: ProviderSelection;
  /** Default fallback policy for provider selections in this run. */
  provider_substitution?: ProviderSubstitutionPolicy;
  /** Provider-native model defaults, retry escalation, and availability ladders. */
  llm_providers?: Record<string, ProviderModelConfig>;
  /** Plugin selection: which UI renderer to use (defaults to 'terminal'). */
  ui_renderer?: string;
  /** Names of visualizer plugins to start for this run. */
  visualizers?: string[];
  /**
   * Plugin selection: which memory provider to use (defaults to 'local').
   * Set in `.ai-conductor/config.yml`; resolved once at run start so every
   * memory-using step sees the same active provider (adr-2026-06-29-per-project-memory-provider-selection).
   */
  memory_provider?: string;
  /** Per-project work-tracker backend selection. Absent defaults at the intake composition root. */
  tracker?: TrackerConfig;
  /** OpenTelemetry exporter config. Absent = disabled (default off, FR-1). */
  otel?: OtelConfig;
  /**
   * Intra-step build progress event config. Absent block resolves to
   * defaults: { poll_seconds: 30, quiet_minutes: 15, heartbeat_minutes: 5,
   * enabled: true, active_stall_minutes: 45, active_stall_action: 'warn' }.
   * See `resolveBuildProgressConfig` in engine/config.ts.
   */
  build_progress?: BuildProgressConfig;
  /** Opt-in supervision bounds for provider invocations that are silent and idle. */
  provider_dead_turn?: ProviderDeadTurnConfig;
  /** Live provider-stream observation cadence. See `provider_stream` in the configuration reference. */
  provider_stream?: ProviderStreamConfig;
  /**
   * Progress-aware build halt/park config. Absent block resolves to defaults
   * owned by runtime resolution (not this type). See `BuildProgressHaltConfig`.
   */
  build_progress_halt?: BuildProgressHaltConfig;
  /**
   * Kickback→build no-op escalation (D2). Absent block resolves to
   * `{ enabled: true }`. See `KickbackEscalationConfig`.
   */
  kickback_escalation?: KickbackEscalationConfig;
  /**
   * Cumulative build-review convergence-bound kill-switch. Absent block
   * resolves to `{ enabled: true }`. See `CumulativeKickbackBoundConfig`.
   */
  cumulative_kickback_bound?: CumulativeKickbackBoundConfig;
  /**
   * Gate-code-validity-on-redispatch kill-switch (#817, Task 8). Absent block
   * resolves to `{ enabled: true }`. See `GateCodeValidityConfig`.
   */
  gate_code_validity?: GateCodeValidityConfig;
  /**
   * Retry-routing kill-switch. Absent block resolves to defaults owned by
   * runtime resolution (not this type). See `RetryRoutingConfig`.
   */
  retry_routing?: RetryRoutingConfig;
  /** Per-project opt-in for declaring selected feature steps inapplicable. */
  feature_applicability?: FeatureApplicabilityConfig;
  /**
   * Owner-gate (adr-2026-06-30-owner-gate-identity-resolution / FR-1): the
   * configured operator identity the daemon builds specs for. Wins over the
   * gh-login fallback. Absent/blank → fall through the resolution chain.
   * Naming boundary (ADR-1): this is the OPERATOR concept — never conflated
   * with `daemon-lock.ts`'s lock holder.
   */
  spec_owner?: string;
  /** Machine-scoped credential used only for authorized GitHub writes. */
  github_bot?: { token_file: string };
  /**
   * Owner-gate grandfather cutover (FR-10): the ISO-8601 instant before which
   * un-owned specs are grandfathered (built) and on/after which they are
   * skipped. Validated at load time — a malformed (unparseable) value is
   * REJECTED rather than silently defaulted, so an un-owned spec is never
   * misclassified. Absent → no grandfather window (un-owned specs are treated
   * as indeterminate and skipped).
   */
  owner_gate_cutover?: string;
  /**
   * Controls default-off verbose skip logging in gate-writeback (Task 7/8):
   * when `true`, gated-spec skip notices (no-PR, terminal-PR, no-Source-Ref)
   * are re-surfaced on the daemon log; when `false`/absent, they are
   * suppressed by default.
   */
  daemon_verbose?: boolean;
  /**
   * Whether reconciliation removes parked feature worktrees automatically.
   * Absent config resolves to `true` during validation.
   */
  reconcile_parked_auto_cleanup?: boolean;
  /**
   * Whether reconciliation reclaims merged registered worktrees automatically.
   * Absent config resolves to `true` during validation.
   */
  reclaim_merged_worktrees?: boolean;
  /**
   * Attribution audit sample percentage (Task 11): integer percentage [0, 100]
   * of audit events to sample. Out-of-range values are clamped with a startup
   * warning. Absent → defaults to 10.
   */
  attribution_audit_sample_pct?: number;
  /**
   * Maximum number of Claude-assisted conflict-resolution attempts inside the
   * rebase step before the engine halts for operator intervention.
   * Default: 3. Set to 0 to disable automated resolution (conflict always
   * halts immediately). Negative or non-numeric values fall back to 3.
   */
  rebase_resolution_attempts?: number;
  /**
   * Staleness window (in hours) for auto-healing stale claimed-but-abandoned
   * ledger entries (unclaim/requeue). Default: 24 (one day). Absent/invalid
   * values fall back to the default.
   */
  stale_claim_window_hours?: number;
  /**
   * Maximum number of validation-phase tasks the engine fans out
   * concurrently. Absent → engine default. Non-numeric values are rejected
   * at validation time (see validateConfig).
   */
  validation_concurrency?: number;
  /**
   * Maximum number of feature executors the daemon may run concurrently.
   * Absent → one executor. Values must be positive integers; validation rejects
   * invalid values rather than silently clamping them.
   */
  daemon_concurrency?: number;
  /**
   * Maximum age in hours of a stale supervisor before it stops claiming and
   * drains for restart. Absent or invalid values resolve to 24 with a warning.
   */
  supervisor_max_stale_hours?: number;
  /**
   * Maximum V8 old-space heap size, in megabytes, for the continuous daemon.
   * Absent → the launcher applies the 4096 MB default. Values must be positive
   * integers of at least 256 MB; validation rejects invalid values.
   */
  daemon_heap_limit_mb?: number;
  /**
   * RSS threshold, in megabytes, at which the continuous daemon writes its one
   * heap snapshot under `.daemon/heap/`. Absent → 3072 MB. Positive integer.
   */
  daemon_heap_dump_threshold_mb?: number;
  /**
   * Maximum heap snapshots kept under `.daemon/heap/`; the oldest is removed
   * before a new one is written. Absent → 3. Positive integer.
   */
  daemon_heap_dump_retention?: number;
  /**
   * Harness self-host guardrails (adr-2026-06-30-self-host-detection-seam):
   * activation override + per-gate toggles. Absent → auto-detect, all gates on
   * (the safe default). Scoped to harness self-builds; no effect on other repos.
   */
  harness_self_host?: HarnessSelfHostConfig;
  /**
   * Ordered list of model aliases/IDs to fall back through when the primary
   * model is unavailable (model-availability-fallback-ladder). Absent/empty
   * array → no fallback. Each entry must be a non-empty string.
   */
  model_fallback_ladder?: string[];
  /**
   * Deprecated legacy compatibility key. It is accepted so older configs
   * continue to load, but it has no termination or lifecycle authority and is
   * never used as `provider_preparation_timeout_minutes`.
   */
  step_heartbeat_stall_minutes?: number;
  /**
   * Maximum minutes allowed for provider candidate/session preparation before
   * lifecycle recovery. 0 or negative disables the preparation deadline.
   * Omitted → 5. This is independent from heartbeat telemetry settings.
   */
  provider_preparation_timeout_minutes?: number;
  /**
   * Maximum seconds a project-supplied `bin/teardown` hook may run while a
   * feature worktree is removed. Omitted or invalid values use the bounded
   * engine default.
   */
  teardown_timeout_seconds?: number;
  /**
   * Maximum seconds a project-supplied `bin/dispatch-start` hook may run at
   * the start of each daemon dispatch. Omitted or invalid values use the
   * bounded engine default.
   */
  dispatch_start_timeout_seconds?: number;
  /**
   * When true, the daemon automatically restarts when the engine becomes stale.
   * When false or absent, manual restart is required. Invalid values resolve to
   * false with a single warning. Default: false. Never throws.
   */
  auto_restart_on_stale_engine?: boolean;
  /**
   * Minimum interval, in seconds, between engine-refresh (origin fetch)
   * attempts. Non-numeric, non-finite, zero, or negative values resolve to
   * the default with a single warning. Default: 300. Never throws.
   */
  engine_refresh_min_interval_seconds?: number;
  /**
   * Maximum time, in seconds, to wait for `codex doctor` before treating the
   * readiness check as unavailable. Must be a finite positive number.
   * Omitted → 10.
   */
  codex_doctor_timeout_seconds?: number;
  /**
   * Auto-resolve merge conflicts on open harness PRs. Extends rebase-resolution
   * beyond finish-time by dispatching a daemon task that polls for and resolves
   * conflicts on previously-built PRs. Absent → disabled (default safe posture).
   */
  mergeable_autoresolve?: MergeableAutoresolveConfig;
  /**
   * Opt-in stacked pull requests. Absent → disabled; a present empty block
   * materializes `enabled: false`.
   */
  stacked_prs?: StackedPrsConfig;
  /**
   * Opt-in judgement gate at the build → manual_test seam. Absent → disabled
   * (legacy topology: build → manual_test directly). `enabled: true` inserts
   * the objective non-human reviewer verdict step between them. The step
   * itself is a gating built-in (ALL_STEPS), so once opted in
   * `steps.build_review.disable: true` is rejected by `validateConfig()`.
   */
  build_review?: BuildReviewConfig;
  /** Optional prompt-character budget for the plan-review runner. */
  plan_review?: {
    max_prompt_chars?: number;
  };
  /**
   * CI watch feature that observes shipped PRs' CI and drives bounded
   * auto-remediation of red ships. Absent → enabled (true, fail-safe).
   * Malformed values also resolve to enabled without throwing.
   */
  ci_watch?: CiWatchConfig;
}

/**
 * Configuration for automatic resolution of merge conflicts on open PRs.
 * When enabled, a daemon task polls for and resolves conflicts on previously-built
 * harness PRs. Every field is optional and follows the safe-by-default principle.
 */
export interface MergeableAutoresolveConfig {
  /** Enable/disable autoresolve. Default: false. */
  enabled?: boolean;
  /** Polling cooldown in minutes between autoresolve attempts. Default: 60. */
  cooldownMinutes?: number;
  /** Optional test suite command to verify resolved conflicts. */
  suiteCommand?: string;
}

/** Configuration for opt-in stacked pull requests. */
export interface StackedPrsConfig {
  /** Enable/disable stacked pull requests. Default: false when configured. */
  enabled?: boolean;
  /** Maximum number of stacked plan slices. Default: 1 when configured. */
  max_slices?: number;
  /** Optional cap on feature-repair restack cascades, globally or by complexity tier. */
  max_restack_cascades?: number | Partial<Record<'S' | 'M' | 'L', number>>;
  /** Opt in to routed whole-feature remediation; absent remains dark. */
  route_whole_feature_fixes?: boolean;
  /** Execute newly admitted routed audits on the canonical stack leaf. Default: false. */
  execute_audit_on_leaf?: boolean;
}

/** The closed set of independently-executed build-review rubric branches. */
export type BuildReviewRubricId = (typeof BUILD_REVIEW_RUBRIC_IDS)[number];

/** Optional execution overrides for one build-review rubric branch. */
export interface BuildReviewRubricConfig {
  /** Candidate acceptance deadline in seconds, independent of test_suite. Default: 300. */
  timeout_seconds?: number;
  enabled?: boolean;
  /** Maximum UTF-8 bytes in this rubric's canonical projection. */
  max_projection_bytes?: number;
  llm_provider?: ProviderSelection;
  model?: string;
  effort?: EffortLevel;
  model_fallback_ladder?: string[];
  max_retries?: number;
  escalate?: boolean;
  min_confidence?: number;
  /** Lowest finding severity that remains blocking for this rubric. */
  min_severity?: BuildReviewSeverity;
  /** Lowest severity that remains blocking after this rubric reaches its lap limit. */
  post_limit_min_severity?: BuildReviewSeverity;
  /**
   * Review laps this rubric may block before its later findings become
   * advisory. Omitted uses the rubric default (implementationQuality: 2,
   * every other rubric unlimited); `0` means unlimited.
   */
  max_blocking_laps?: number;
}

/** A project-declared build-review rubric, identified by its map key. */
export interface BuildReviewCustomRubricConfig extends BuildReviewRubricConfig {
  /** Skill invoked to judge this rubric. */
  skill: string;
  /** Question supplied to the custom rubric skill. */
  question: string;
  /** Optional primary source supplied to the custom rubric skill. */
  source?: string;
  /** Optional supplementary resources supplied to the custom rubric skill. */
  resources?: string[];
  /** Optional path globs that trigger this custom rubric. */
  paths?: string[];
}

/** Per-rubric settings keyed by the closed {@link BuildReviewRubricId} set. */
export type BuildReviewRubricsConfig = Partial<Record<BuildReviewRubricId, BuildReviewRubricConfig>>;

/** Project-defined rubric declarations keyed by their stable rubric IDs. */
export type BuildReviewCustomRubricsConfig = Record<string, BuildReviewCustomRubricConfig>;

/** Default-on compatibility switch for post-join remediation adjudication. */
export interface BuildReviewAdjudicationConfig {
  /** Run one post-join remediation judgement for unresolved content findings. Default: true. */
  enabled?: boolean;
}

/**
 * Configuration for the default-on `build_review` judgement gate. Legacy
 * fields retain their tolerant per-key parsing; built-in rubric execution
 * remains a closed policy map while projects may add custom rubric declarations.
 */
export interface BuildReviewConfig {
  /** Enable the build_review gate. Default: true. */
  enabled?: boolean;
  /**
   * Refuse commits whose staged paths exceed the active plan task's declared
   * scope. Default: false (report-only).
   */
  scopeContainmentEnforced?: boolean;
  /** Maximum concurrently-dispatched enabled rubric branches. Default: 5. */
  maxParallel?: number;
  /** Default-on post-join remediation adjudication. */
  adjudication?: BuildReviewAdjudicationConfig;
  /**
   * File a GitHub follow-up issue for each deferred build_review finding.
   * Default: false — a deferral finalizes as a recorded, unfiled case and is
   * listed in the feature PR's "Deferred findings" section instead.
   */
  fileDeferredFindingIssues?: boolean;
  /** Closed per-rubric enablement and execution-policy overrides. */
  rubrics?: BuildReviewRubricsConfig;
  /** Project-defined rubric declarations. */
  custom_rubrics?: BuildReviewCustomRubricsConfig;
}

/**
 * Configuration for the `ci_watch` feature that observes shipped PRs' CI and
 * drives bounded auto-remediation. Every field is optional and follows the
 * safe-by-default principle: absent/malformed → enabled (on, fail-safe).
 */
export interface CiWatchConfig {
  /** Enable CI watch and auto-remediation. Default: true (on, fail-safe). */
  enabled?: boolean;
  /** Polling cooldown in minutes between CI fix attempts. Default: 60. */
  cooldownMinutes?: number;
}
