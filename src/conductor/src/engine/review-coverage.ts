import type { StepName } from '../types/index.js';

export const REVIEW_COVERAGE_VERSION = 1;

export interface ReviewCoverageReference {
  readonly kind: 'artifact' | 'git-object';
  readonly value: string;
}

export interface ReviewCoverageUnit {
  readonly key: string;
  readonly references: readonly ReviewCoverageReference[];
}

/** Evidence a successful review bound to a concrete replay input inventory. */
export interface ReviewCoverage {
  readonly version: typeof REVIEW_COVERAGE_VERSION;
  readonly scope: { readonly feature: string; readonly child?: string; readonly wholeStack?: true };
  readonly gate: StepName;
  readonly attempt: string;
  readonly base: string;
  readonly head: string;
  readonly policyDigest: string;
  readonly sourceDigest: string;
  readonly units: readonly ReviewCoverageUnit[];
}

export type ReviewCoverageParseResult =
  { readonly kind: 'available'; readonly coverage: ReviewCoverage } | { readonly kind: 'full-verification-due' };

const MAX_UNITS = 10_000;
const MAX_REFERENCES_PER_UNIT = 100;
const SHA256 = /^sha256:[a-f0-9]{64}$/;
const GIT_OBJECT = /^[0-9a-f]{40,64}$/;

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function safeArtifactReference(value: string): boolean {
  return (
    !value.startsWith('/') &&
    !value.includes('\\') &&
    !value.split('/').some((segment) => segment === '..' || segment.length === 0)
  );
}

function parseReference(value: unknown): ReviewCoverageReference | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const reference = value as Partial<ReviewCoverageReference>;
  if ((reference.kind !== 'artifact' && reference.kind !== 'git-object') || !nonEmptyString(reference.value))
    return undefined;
  if (reference.kind === 'artifact' && !safeArtifactReference(reference.value)) return undefined;
  if (reference.kind === 'git-object' && !GIT_OBJECT.test(reference.value)) return undefined;
  return { kind: reference.kind, value: reference.value };
}

/**
 * Read only complete, bounded coverage. Any legacy or malformed record is a
 * conservative full-review result; it must never create partial authority.
 */
export function parseReviewCoverage(value: unknown): ReviewCoverageParseResult {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return { kind: 'full-verification-due' };
    }
  }
  if (!value || typeof value !== 'object') return { kind: 'full-verification-due' };
  const candidate = value as Partial<ReviewCoverage>;
  if (
    candidate.version !== REVIEW_COVERAGE_VERSION ||
    !candidate.scope ||
    typeof candidate.scope !== 'object' ||
    !nonEmptyString(candidate.scope.feature) ||
    (candidate.scope.child !== undefined && !nonEmptyString(candidate.scope.child)) ||
    (candidate.scope.wholeStack !== undefined && candidate.scope.wholeStack !== true) ||
    (candidate.scope.child !== undefined && candidate.scope.wholeStack === true) ||
    !nonEmptyString(candidate.gate) ||
    !nonEmptyString(candidate.attempt) ||
    !nonEmptyString(candidate.base) ||
    !nonEmptyString(candidate.head) ||
    !nonEmptyString(candidate.policyDigest) ||
    !SHA256.test(candidate.policyDigest) ||
    !nonEmptyString(candidate.sourceDigest) ||
    !SHA256.test(candidate.sourceDigest) ||
    !Array.isArray(candidate.units) ||
    candidate.units.length === 0 ||
    candidate.units.length > MAX_UNITS
  ) {
    return { kind: 'full-verification-due' };
  }

  const keys = new Set<string>();
  const units: ReviewCoverageUnit[] = [];
  for (const value of candidate.units) {
    if (!value || typeof value !== 'object') return { kind: 'full-verification-due' };
    const unit = value as Partial<ReviewCoverageUnit>;
    if (
      !nonEmptyString(unit.key) ||
      keys.has(unit.key) ||
      !Array.isArray(unit.references) ||
      unit.references.length === 0 ||
      unit.references.length > MAX_REFERENCES_PER_UNIT
    ) {
      return { kind: 'full-verification-due' };
    }
    keys.add(unit.key);
    const references = unit.references.map(parseReference);
    if (references.some((reference) => reference === undefined)) return { kind: 'full-verification-due' };
    units.push({ key: unit.key, references: references as ReviewCoverageReference[] });
  }

  return {
    kind: 'available',
    coverage: {
      version: REVIEW_COVERAGE_VERSION,
      scope: candidate.scope,
      gate: candidate.gate as StepName,
      attempt: candidate.attempt,
      base: candidate.base,
      head: candidate.head,
      policyDigest: candidate.policyDigest,
      sourceDigest: candidate.sourceDigest,
      units,
    },
  };
}
