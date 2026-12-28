import type { StepName, StepStatus, ComplexityTier, Track } from './steps.js';

/** A base-tree applicability declaration seeded by the daemon before dispatch. */
export interface FeatureApplicabilityDeclaration {
  step: StepName;
  reason: string;
  decider: { author: string; committer: string } | 'unknown';
  commit?: string;
}

/** Durable, feature-owned accounting for build-review proof recovery. */
export interface BuildReviewProofRecoveryState {
  /** Recovery executions that crossed the executor start boundary. */
  startedAttempts: number;
  /**
   * The scheduler's durable request to restage test_suite before returning to
   * build_review. This is separate from a verifier reservation: a restart can
   * resume the request without charging an attempt.
   */
  pending?: {
    id: string;
    reviewContext: string;
    child?: number;
  };
  /** A durable identity prevents replay/restart from charging an admission twice. */
  reservation?: {
    id: string;
    requestId: string;
    ownerToken: string;
    reviewContext: string;
    child?: number;
    started: boolean;
  };
}

/** A declaration the conductor has honored for this feature. */
export type FeatureInapplicableRecord = FeatureApplicabilityDeclaration;

/** A base marker which is retained for reporting but cannot be honored. */
export interface FeatureApplicabilityIgnored {
  cause: 'invalid' | 'toggle-off';
  /** Parsed declarations retained when a marker is disabled by configuration. */
  steps?: StepName[];
  detail?: { kind: string; line: number; step?: string };
}

/**
 * Mode detected by the bootstrap skill when it first runs in a project.
 * Persisted to state so downstream steps (notably `assess`) can branch on
 * whether the project has a real codebase worth evaluating.
 *
 * - `new`            — empty directory at bootstrap time; bootstrap scaffolds
 *                      the project itself. Nothing to assess. Conductor skips
 *                      `assess` for this mode.
 * - `fresh`          — project code exists but no harness artifacts were
 *                      present. Assess runs normally.
 * - `partial`        — harness artifacts partially present (interrupted
 *                      bootstrap). Assess runs.
 * - `re-bootstrap`   — harness fully installed; bootstrap is refreshing
 *                      detection only. Assess runs.
 */
export type BootstrapMode = 'new' | 'fresh' | 'partial' | 're-bootstrap';

/**
 * Matches the flat JSON structure of conduct-state.json.
 * Step names are keys with StepStatus values. Metadata keys are mixed in.
 * This flat structure is required for backward compatibility with the bash conductor.
 */
export type ConductState = {
  [K in StepName]?: StepStatus;
} & {
  feature_desc?: string;
  complexity_tier?: ComplexityTier;
  /**
   * Work track decided in `explore` (adr-2026-06-29-explore-prd-split-track-in-explore/adr-2026-06-29-track-marker-location). `product` features author a
   * PRD; `technical` features skip only the `prd` step. A
   * missing track defaults to `product` (back-compat: pre-track specs are PRDs).
   */
  track?: Track;
  /** Base-tree declarations; an empty array is a markerless daemon dispatch. */
  applicability_declarations?: FeatureApplicabilityDeclaration[];
  /** SHA-256 of the base-tree marker content when a marker was present. */
  applicability_base_content_sha256?: string;
  /** A base marker which dispatch must report as ignored. */
  applicability_ignored?: FeatureApplicabilityIgnored;
  /** Declarations honored by this feature's conductor dispatch. */
  feature_inapplicable?: FeatureInapplicableRecord[];
  bootstrap_mode?: BootstrapMode;
  run_started_at?: number;
  /** Durable proof that a newly-created feature still owes first-use review admission seeding. */
  review_admission_initialization_pending?: true;
  /**
   * The proven-creation transaction established review-admission authority for
   * this feature. Once set, a missing authority ref is a hard fault.
   */
  review_admission_initialized?: true;
  /**
   * Epoch ms of the most recent `Conductor.run()` invocation. Set on every
   * entry to `run()` so SHIP-phase completion gates can compare artifact
   * mtimes against the current session's start and reject anything left
   * over from a previous run. Old state files without this field are
   * tolerated (gates fail open when undefined).
   */
  session_started_at?: number;
  last_step?: StepName;
  /** Why a step was fast-forwarded or skipped, keyed by its step name. */
  step_reasons?: Partial<Record<StepName, string>>;
  pr_url?: string;
  /** Latest non-null rebase base retained for terminal provenance (adr-014 D18). */
  rebase_base_sha?: string;
  worktree_dir?: string;
  worktree_branch?: string;
  feature_status?: 'complete';
  /**
   * Per-file approval records keyed by the artifact's absolute path (or a
   * stable relative path from projectRoot — implementation decides). The sha256
   * is recomputed on each review pass; unchanged files skip re-prompting.
   */
  artifact_approvals?: Record<string, ArtifactApproval>;
  // Project-level state preserved across features
  bootstrap?: StepStatus;
  assess?: StepStatus;
  /**
   * Set when a `build` step's retry budget exhausts but at least one attempt
   * moved HEAD (real, unattributed commits landed even though no plan task
   * row was ever explicitly resolved) — the engine routes this case through
   * the normal success/completion seam into `build_review` instead of
   * HALTing, and records why here so an operator (or a later coherence
   * check) can see which plan task ids were left unresolved. Not written on
   * ordinary success or ordinary HALT; absent means "did not apply."
   */
  build_routed_reason?: string;
  /** Optional for compatibility with state files written before proof recovery. */
  build_review_proof_recovery?: BuildReviewProofRecoveryState;
};

export interface ArtifactApproval {
  sha256: string;
  approved_at: string;
}

export type StateError = {
  type: 'corrupted' | 'missing' | 'io_error';
  message: string;
};

export type StateResult<T> = { ok: true; value: T } | { ok: false; error: StateError };

/** A single field change with the writer's compare-and-set intent. */
export type StateMutation<State extends object> = {
  [Field in Extract<keyof State, string>]: {
    field: Field;
    expected: State[Field];
    intent: string;
    next: Exclude<State[Field], undefined>;
  };
}[Extract<keyof State, string>];

/** A named invariant whose field changes must either all apply or none do. */
export interface NamedAtomicStateMutationBatch<State extends object> {
  name: string;
  mutations: readonly StateMutation<State>[];
}

/** Explicit authority for deliberate whole-state replacement such as reset. */
export interface PrivilegedStateReplacement<State extends object> {
  intent: string;
  next: State;
  privileged: true;
}

/** Explicit deletion authority for a named, bounded corrective batch. */
export type StateFieldDeletion<State extends object> = {
  [Field in Extract<keyof State, string>]: {
    field: Field;
    expected: State[Field];
    intent: string;
  };
}[Extract<keyof State, string>];

/** Atomically combines explicit field deletion with normal field mutations. */
export interface PrivilegedStateCorrection<State extends object> {
  name: string;
  deletions: readonly StateFieldDeletion<State>[];
  mutations: readonly StateMutation<State>[];
  privileged: true;
}

export type StateMutationOutcome =
  { kind: 'applied'; resolvedFields?: readonly string[] } | { kind: 'idempotent' } | { kind: 'resolved' };

export type ConductStateStoreError =
  { kind: 'conflict'; message: string } | { kind: 'lease'; message: string } | { kind: 'persistence'; message: string };

export type StateMutationResult = StateMutationOutcome | ConductStateStoreError;
