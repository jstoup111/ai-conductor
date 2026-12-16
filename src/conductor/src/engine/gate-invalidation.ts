// ── Post-rebase delta-aware gate invalidation (ADR
// .docs/decisions/adr-2026-07-20-post-rebase-delta-aware-invalidation.md) ──
//
// Imported by `conductor.ts`, `rebase.ts`, and `gate-code-validity.ts`.
// `partitionDelta` and `classifyGateInvalidation` are live; this module also
// defines the path predicates and gate→surface map they use.

import { isCodeOrTestPath } from './rebase.js';
import type { ReplayComparison } from './rebase-replay.js';
import { compareReviewCoverage } from './review-coverage.js';
import { isTestPath } from './test-path.js';
import type { ConductState, StepName } from '../types/index.js';

/**
 * Test-path convention: a path is test-only if it matches
 * `.test.` anywhere in the file name, or lives under a `test/` or
 * `__tests__/` directory.
 */
export { isTestPath };

/**
 * True iff `path` is runtime/production source: a code-or-test path
 * (per `isCodeOrTestPath` in rebase.ts — excludes docs/CHANGELOG/README)
 * that is NOT itself a test path.
 */
export function isRuntimeSourcePath(path: string): boolean {
  return isCodeOrTestPath(path) && !isTestPath(path);
}

/**
 * How a judged gate's claimed surface relates to a delta partition:
 * - 'feature-runtime': only the feature's own runtime source paths matter.
 * - 'feature-codetest': the feature's own runtime source paths OR its own
 *   test paths matter; foreign paths (runtime or test) do not.
 * - 'feature-runtime-or-prd-inputs': the feature's own runtime source paths
 *   OR any declared prd_audit stories/PRD input matters.
 * - 'feature-prd-inputs': only the feature's declared stories/spec/PRD
 *   documents matter; runtime paths (feature or foreign) never do.
 * - 'feature-coverage-inputs': only the feature's declared plan, coherence,
 *   stories, specs and CITED decision records matter.
 * - 'all-runtime': any runtime source path in the repo matters.
 * - 'any-codetest': any code-or-test path (including test-only changes)
 *   matters.
 *
 * Deliberately excludes `build` — this map only covers the judged gates
 * this ADR's invalidation logic re-runs.
 */
export type GateSurfaceKind =
  | 'feature-runtime'
  | 'feature-codetest'
  | 'feature-runtime-or-prd-inputs'
  | 'feature-runtime-or-coverage-inputs'
  | 'feature-prd-inputs'
  | 'feature-coverage-inputs'
  | 'all-runtime'
  | 'any-codetest';

export const PRD_AUDIT_DOCUMENT_INPUT_PREFIXES = ['.docs/stories/', '.docs/specs/'] as const;

// Keep this list aligned with `resolveReviewInputs`: a decision record the
// feature cites is an active input to coverage/review preservation just like the plan and its
// stories.  The classifier is the early gate for that resolver, so omitting
// a prefix here would turn an ADR-only rebase delta into a false noop.
export const COVERAGE_DOCUMENT_INPUT_PREFIXES = [
  ...PRD_AUDIT_DOCUMENT_INPUT_PREFIXES,
  '.docs/plans/',
  '.docs/coherence/',
  '.docs/decisions/',
  '.docs/architecture/',
] as const;

export function isReviewDocumentPath(path: string): boolean {
  return COVERAGE_DOCUMENT_INPUT_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export const GATE_SURFACE: Record<string, GateSurfaceKind> = {
  // Judged gates bound to the feature's own documents reopen only when one of
  // those documents changes (plan/coherence/stories/specs/cited ADRs).  An
  // upstream runtime edit overlapping a feature file is build_review's and
  // test_suite's concern; reopening these on it fired on nearly every rebase.
  // Grades THE FEATURE'S OWN diff against its plan (plan-vs-diff
  // completeness), so only the feature's own code or tests can change the
  // grade — a foreign main-side delta leaves that diff, and therefore the
  // verdict, intact. Its own TESTS count too: the rubric grades whether the
  // plan's tests were written, and a feature-owned test path partitions into
  // `test`, never `featureSrc` — which is why this is 'feature-codetest'
  // rather than plain 'feature-runtime'.
  build_review: 'feature-codetest',
  // Aggregate verification proves the exact tree; any code/test delta makes
  // that proof stale, while an empty delta preserves it.
  test_suite: 'any-codetest',
  // Runtime behavior can be affected by foreign main-side runtime changes;
  // only a test/docs-only delta is safe to preserve (ADR-2026-07-20).
  manual_test: 'all-runtime',
  // Stories are prd_audit's acceptance-criteria authority and PRDs supply
  // intent context; only those declared documents reopen it.
  prd_audit: 'feature-prd-inputs',
  // The as-built review is bound to the same document inputs as
  // architecture_review_as_built (plans, coherence, stories, specs, cited ADRs).
  architecture_review_as_built: 'feature-coverage-inputs',
};

/**
 * The conservative tail for recovering an interrupted rebase transition.
 * Unlike the linear lifecycle tail, this is the set a file-changing replay
 * can invalidate.  It deliberately excludes `rebase` itself and all DECIDE
 * and BUILD steps, and does not manufacture a manual-test obligation when
 * that gate had not run.
 */
export function rebaseRecoveryInvalidationSteps(state: Pick<ConductState, StepName>): StepName[] {
  return [
    ...Object.keys(GATE_SURFACE).filter(
      (gate) => state[gate as StepName] !== 'skipped' && (gate !== 'manual_test' || state.manual_test === 'done'),
    ),
    'finish',
  ].filter((step) => state[step as StepName] !== 'skipped') as StepName[];
}

/**
 * Partition of a post-rebase delta `D` relative to the feature's claimed
 * surface `F`:
 * - `test`: paths in `D` that are test paths (per `isTestPath`).
 * - `featureSrc`: runtime source paths in `D` that are also in `F`.
 * - `foreignSrc`: runtime source paths in `D` that are NOT in `F`.
 *
 * The three groups are disjoint by construction, and
 * `featureSrc ∪ foreignSrc` equals `D` filtered to runtime source paths.
 */
export interface DeltaPartition {
  test: string[];
  featureSrc: string[];
  foreignSrc: string[];
}

export function partitionDelta(D: readonly string[], F: readonly string[]): DeltaPartition {
  const featureSet = new Set(F);
  const result: DeltaPartition = { test: [], featureSrc: [], foreignSrc: [] };

  for (const path of D) {
    if (isTestPath(path)) {
      result.test.push(path);
    } else if (isRuntimeSourcePath(path)) {
      if (featureSet.has(path)) {
        result.featureSrc.push(path);
      } else {
        result.foreignSrc.push(path);
      }
    }
  }

  return result;
}

/**
 * The delta paths that are BOTH test paths and inside the feature's claimed
 * surface `F` — i.e. the feature's own tests.
 *
 * `partitionDelta` cannot express this: it checks `isTestPath` FIRST and
 * never consults `F` for a test path, so every test path (feature-owned or
 * foreign) lands in `test`. That is deliberate for the existing three kinds,
 * whose three groups must stay disjoint with `featureSrc ∪ foreignSrc`
 * equal to the runtime slice of `D`. `feature-codetest` needs the extra
 * distinction, so it is computed alongside rather than by widening — and
 * kept out of `DeltaPartition` so that invariant is untouched.
 */
export function featureTestPaths(D: readonly string[], F: readonly string[]): string[] {
  const featureSet = new Set(F);
  return D.filter((path) => isTestPath(path) && featureSet.has(path));
}

export interface GateSurfaceProjection {
  matchedPaths: string[];
  declaredSurface: string[];
}

/**
 * A single gate's conservative post-rebase candidate.  Application and event
 * owners consume this same source instead of reconstructing a second
 * preserve/invalidate explanation from the paths.
 */
export interface ReplayGateCandidate {
  gate: string;
  decision: 'preserve' | 'invalidate' | 'skip';
  /** Why a proposed preservation was rejected.  This is applied authority,
   * not a post-hoc inference from matched paths. */
  reason?: 'missing-or-incompatible-coverage' | 'unproved-replay' | 'changed-inputs';
  source: {
    surface: GateSurfaceKind;
    /** The complete post-rebase tree delta, retained for suite/runtime policy. */
    combinedDelta: string[];
    /** The feature's code/test contribution, separate from the combined tree. */
    featureContribution: string[];
    /** Changed, declared review inputs relevant to this gate. */
    activeInputs: string[];
    replay: ReplayComparison['kind'];
  };
}

export interface ReplayGateInvalidation {
  preserved: string[];
  invalidated: string[];
  candidates: ReplayGateCandidate[];
}

/**
 * The replay classifier receives the old authority and the inventory it is
 * about to carry separately.  Keeping this at the classifier boundary is
 * deliberate: a path miss says nothing about an engine/policy/contract
 * change, and callers must not reconstruct that exception after the shared
 * decision has been made.
 */
export type ReplayCoverageByGate = Readonly<
  Record<
    string,
    | {
        readonly prior: unknown;
        readonly current: unknown;
      }
    | undefined
  >
>;

/**
 * The one projection shared by classification and rebase event payloads.
 * Every `GateSurfaceKind` receives its own matched delta and declared
 * dependency surface, making a new kind a type error until it is explicit.
 */
export function projectGateSurfaces(
  D: readonly string[],
  F: readonly string[],
  documentInputs?: readonly string[],
): Record<GateSurfaceKind, GateSurfaceProjection> {
  const { test, featureSrc, foreignSrc } = partitionDelta(D, F);
  const featureTest = featureTestPaths(D, F);
  const featureRuntimeSurface = F.filter(isRuntimeSourcePath);
  const featureCodeTestSurface = F.filter((path) => isRuntimeSourcePath(path) || isTestPath(path));
  const documents = (prefixes: readonly string[]) => {
    const declared = documentInputs?.filter((path) => prefixes.some((prefix) => path.startsWith(prefix)));
    return {
      matchedPaths: D.filter(
        (path) =>
          prefixes.some((prefix) => path.startsWith(prefix)) && (declared === undefined || declared.includes(path)),
      ),
      // A runtime-only delta does not require resolving document inputs, so
      // callers deliberately supply an empty list in that case. It means the
      // delta named no concrete document, not that the gate has no document
      // dependency; retain the prefix declaration for its event surface.
      declaredSurface: declared && declared.length > 0 ? declared : [`<${prefixes.join('|')}>`],
    };
  };
  const prdInputs = documents(PRD_AUDIT_DOCUMENT_INPUT_PREFIXES);
  const coverageInputs = documents(COVERAGE_DOCUMENT_INPUT_PREFIXES);

  return {
    'feature-runtime': {
      matchedPaths: featureSrc,
      declaredSurface: featureRuntimeSurface,
    },
    'feature-codetest': {
      matchedPaths: [...featureSrc, ...featureTest],
      declaredSurface: featureCodeTestSurface,
    },
    'feature-runtime-or-prd-inputs': {
      matchedPaths: [...featureSrc, ...prdInputs.matchedPaths],
      declaredSurface: [...featureRuntimeSurface, ...prdInputs.declaredSurface],
    },
    'feature-runtime-or-coverage-inputs': {
      matchedPaths: [...featureSrc, ...coverageInputs.matchedPaths],
      declaredSurface: [...featureRuntimeSurface, ...coverageInputs.declaredSurface],
    },
    'feature-prd-inputs': prdInputs,
    'feature-coverage-inputs': coverageInputs,
    'all-runtime': {
      matchedPaths: [...featureSrc, ...foreignSrc],
      declaredSurface: ['<all runtime source>'],
    },
    'any-codetest': {
      matchedPaths: [...test, ...featureSrc, ...foreignSrc],
      declaredSurface: ['<all code or test paths>'],
    },
  };
}

/**
 * Preserve/invalidate decision table for the post-rebase judged tail
 * (ADR-2026-07-20). `D` is the rebase delta (`changedCodePaths`), `F` is the
 * feature's claimed surface (`mergeBase..preTree`). `ranManualTest` gates
 * whether `manual_test` is considered at all — if it never ran this rebase
 * cycle, it is not a preserve/invalidate candidate and is excluded from both
 * lists.
 *
 * Per gate surface kind (see `GATE_SURFACE`):
 * - 'feature-prd-inputs' (prd_audit): preserved iff no declared
 *   stories/spec/PRD input changed.
 * - 'feature-coverage-inputs' (architecture_review_as_built): preserved iff no declared plan,
 *   coherence, stories, spec or cited-ADR input changed.
 * - 'feature-codetest' (build_review): preserved iff `featureSrc` AND the
 *   feature's own test paths are both empty — a foreign-only delta (runtime
 *   or test) cannot change the feature's own diff, so its plan-vs-diff grade
 *   survives the rebase.
 * - 'all-runtime' (manual_test): preserved iff both
 *   `featureSrc` and `foreignSrc` are empty.
 * - 'any-codetest' (test_suite): preserved iff `D` is entirely empty
 *   (test ∪ featureSrc ∪ foreignSrc all empty). Aggregate verification
 *   proves the exact tree, so ANY delta stales it — and it runs no LLM, so
 *   re-running is cheap.
 */
export function classifyGateInvalidation(
  D: readonly string[],
  F: readonly string[],
  ranManualTest: boolean,
  documentInputs?: readonly string[],
): { preserved: string[]; invalidated: string[] } {
  const projections = projectGateSurfaces(D, F, documentInputs);
  const preserved: string[] = [];
  const invalidated: string[] = [];

  for (const [gate, surface] of Object.entries(GATE_SURFACE)) {
    if (gate === 'manual_test' && !ranManualTest) {
      continue;
    }

    const isPreserved = projections[surface].matchedPaths.length === 0;

    (isPreserved ? preserved : invalidated).push(gate);
  }

  return { preserved, invalidated };
}

function isFeatureScopedReview(surface: GateSurfaceKind): boolean {
  return (
    surface === 'feature-runtime' ||
    surface === 'feature-codetest' ||
    surface === 'feature-runtime-or-prd-inputs' ||
    surface === 'feature-runtime-or-coverage-inputs' ||
    surface === 'feature-prd-inputs' ||
    surface === 'feature-coverage-inputs'
  );
}

/**
 * Classify a completed replay while retaining the two inputs the policy must
 * not conflate.  Exact unchanged replay proof can preserve a feature-scoped
 * review even when the combined delta overlaps its paths.  It never relaxes
 * active document inputs, aggregate suite evidence, or whole-runtime manual
 * verification.  Changed and unproved reconstructions retain the established
 * path-based conservative result.
 */
export function classifyReplayGateInvalidation(
  D: readonly string[],
  F: readonly string[],
  ranManualTest: boolean,
  replay: ReplayComparison,
  documentInputs?: readonly string[],
  coverageByGate?: ReplayCoverageByGate,
): ReplayGateInvalidation {
  const projections = projectGateSurfaces(D, F, documentInputs);
  const featureSet = new Set(F);
  const featureContribution = D.filter(
    (path) => featureSet.has(path) && (isRuntimeSourcePath(path) || isTestPath(path)),
  );
  const preserved: string[] = [];
  const invalidated: string[] = [];
  const candidates: ReplayGateCandidate[] = [];

  for (const [gate, surface] of Object.entries(GATE_SURFACE)) {
    const projection = projections[surface];
    const activeInputs = projection.matchedPaths.filter(isReviewDocumentPath);
    if (gate === 'manual_test' && !ranManualTest) {
      candidates.push({
        gate,
        decision: 'skip',
        source: {
          surface,
          combinedDelta: [...D],
          featureContribution: [...featureContribution],
          activeInputs,
          replay: replay.kind,
        },
      });
      continue;
    }

    const preserveUnchangedFeatureContribution =
      replay.kind === 'unchanged' && isFeatureScopedReview(surface) && activeInputs.length === 0;
    // Path projection alone cannot prove that the feature replay itself was
    // retained. If reconstruction is unavailable, a resolution could have
    // changed any feature-scoped review input outside the observed upstream
    // delta. Re-open those reviews rather than leaving an unbound PASS for a
    // later completion/finish reader to reject.  This includes the
    // document-input-only gates: an unproved replay has no expected tree, so
    // the transition cannot bind preservation authority for any of them.
    const unprovedFeatureScopedReplay = replay.kind === 'unproved' && isFeatureScopedReview(surface);
    // A path/tree replay is only one side of the proof.  A missing,
    // legacy, incomplete, or version-incompatible coverage pair has no
    // reusable subset, even when the replay's files are byte-identical.
    // The optional parameter preserves the pure path classifier for callers
    // which do not own review authority (notably restack queue previews);
    // ordinary rebase supplies it for every active gate.
    const coverage = coverageByGate?.[gate];
    const requiresCoverage = isFeatureScopedReview(surface);
    const compatibleCoverage =
      coverageByGate === undefined ||
      !requiresCoverage ||
      (coverage !== undefined && compareReviewCoverage(coverage.prior, coverage.current).kind === 'available');
    // A concrete changed input explains a re-open before any missing
    // authority does. Coverage reasons are reserved for the case where the
    // inputs themselves were retained but their prior judgment cannot be
    // reused.
    const rejectionReason =
      projection.matchedPaths.length > 0
        ? 'changed-inputs'
        : !compatibleCoverage
          ? 'missing-or-incompatible-coverage'
          : unprovedFeatureScopedReplay
            ? 'unproved-replay'
            : undefined;
    const decision =
      compatibleCoverage &&
      !unprovedFeatureScopedReplay &&
      (preserveUnchangedFeatureContribution || projection.matchedPaths.length === 0)
        ? 'preserve'
        : 'invalidate';
    (decision === 'preserve' ? preserved : invalidated).push(gate);
    candidates.push({
      gate,
      decision,
      ...(decision === 'invalidate' && rejectionReason === undefined ? { reason: 'changed-inputs' as const } : {}),
      ...(rejectionReason === undefined ? {} : { reason: rejectionReason }),
      source: {
        surface,
        combinedDelta: [...D],
        featureContribution: [...featureContribution],
        activeInputs,
        replay: replay.kind,
      },
    });
  }

  return { preserved, invalidated, candidates };
}
