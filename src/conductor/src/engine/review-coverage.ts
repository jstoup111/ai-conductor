import type { StepName } from '../types/index.js';

export const REVIEW_COVERAGE_VERSION = 1;

export interface ReviewCoverageReference {
  readonly kind: 'artifact' | 'git-object';
  readonly value: string;
}

export interface ReviewCoverageUnit {
  readonly key: string;
  /** Other reviewed units whose input changes require this unit to be judged again. */
  readonly dependencies?: readonly string[];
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
  /** Engine identity and the gate contract that produced this authority.
   * Older records omit these fields; they remain readable but can never
   * establish cross-replay reuse. */
  readonly engineContentStamp?: string;
  readonly bundle?: string;
  readonly projectionVersion?: string;
  readonly contractVersion?: string;
  readonly units: readonly ReviewCoverageUnit[];
}

export type ReviewCoverageParseResult =
  { readonly kind: 'available'; readonly coverage: ReviewCoverage } | { readonly kind: 'full-verification-due' };

/** Structured inputs enumerated by the gate projection rather than supplied by a reviewer. */
export interface ReviewCoverageInventory {
  readonly scope: ReviewCoverage['scope'];
  readonly base: string;
  readonly head: string;
  readonly units: readonly ReviewCoverageUnit[];
}

/** Identity and compatibility bindings stamped by the engine for one successful judgment. */
export interface ReviewCoverageAuthority {
  readonly gate: StepName;
  readonly attempt: string;
  readonly engineContentStamp: string;
  readonly bundle: string;
  readonly policyDigest: string;
  readonly sourceDigest: string;
  readonly projectionVersion: string;
  readonly contractVersion: string;
}

/** Build replay authority only from a complete, engine-supplied structured
 * inventory.  A malformed value never yields a partially usable record. */
export function captureReviewCoverage(
  inventory: ReviewCoverageInventory,
  authority: ReviewCoverageAuthority,
): ReviewCoverage | undefined {
  const parsed = parseReviewCoverage({ ...inventory, ...authority, version: REVIEW_COVERAGE_VERSION });
  return parsed.kind === 'available' ? parsed.coverage : undefined;
}

export type ReviewCoverageUnitComparison =
  | { readonly kind: 'full-verification-due' }
  | {
      readonly kind: 'scoped';
      readonly reverify: readonly string[];
      readonly retained: readonly string[];
      readonly removedForAssessment: readonly string[];
    };

/** The engine-owned partition of the current inventory for a partial review. */
export interface ReviewCoverageAssignment {
  readonly retained: readonly string[];
  readonly assigned: readonly string[];
  readonly removedForAssessment: readonly string[];
}

/** The identity of the judgment responsible for one unit. */
export interface ReviewCoverageUnitDisposition {
  readonly key: string;
  readonly attribution: string;
}

/** A removal is not current coverage, but it must be explicitly assessed before a partial result closes. */
export interface ReviewCoverageRemovalDisposition extends ReviewCoverageUnitDisposition {
  readonly disposition: string;
}

export interface ReviewCoverageFreshResult {
  readonly attempt: string;
  readonly units: readonly ReviewCoverageUnitDisposition[];
  readonly removals: readonly ReviewCoverageRemovalDisposition[];
}

export type ReviewCoverageJoinResult =
  | {
      readonly kind: 'complete';
      readonly coverage: ReviewCoverage;
      readonly dispositions: readonly (ReviewCoverageUnitDisposition & {
        readonly origin: 'retained' | 'fresh';
        readonly references: readonly ReviewCoverageReference[];
      })[];
    }
  | { readonly kind: 'incomplete' };

export interface JoinReviewCoverageInput {
  readonly prior: unknown;
  readonly current: unknown;
  readonly assignment: ReviewCoverageAssignment;
  readonly retained: readonly ReviewCoverageUnitDisposition[];
  readonly fresh: ReviewCoverageFreshResult;
}

function hasSameReferences(
  left: readonly ReviewCoverageReference[],
  right: readonly ReviewCoverageReference[],
): boolean {
  if (left.length !== right.length) return false;
  const identities = new Set(left.map((reference) => `${reference.kind}:${reference.value}`));
  return (
    identities.size === left.length &&
    new Set(right.map((reference) => `${reference.kind}:${reference.value}`)).size === right.length &&
    right.every((reference) => identities.has(`${reference.kind}:${reference.value}`))
  );
}

function hasSameDependencies(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const keys = new Set(left);
  return keys.size === right.length && right.every((key) => keys.has(key));
}

function hasSameUnits(left: readonly ReviewCoverageUnit[], right: readonly ReviewCoverageUnit[]): boolean {
  if (left.length !== right.length) return false;
  const units = new Map(left.map((unit) => [unit.key, unit]));
  return (
    units.size === right.length &&
    right.every((unit) => {
      const prior = units.get(unit.key);
      return (
        prior !== undefined &&
        hasSameDependencies(prior.dependencies ?? [], unit.dependencies ?? []) &&
        hasSameReferences(prior.references, unit.references)
      );
    })
  );
}

/** Bindings that describe the reviewer and its contract rather than a
 * particular source snapshot. Unit identities decide what source changed. */
function hasCompatibleUnitBindings(oldCoverage: ReviewCoverage, newCoverage: ReviewCoverage): boolean {
  const requiredBindings = [
    oldCoverage.engineContentStamp,
    oldCoverage.bundle,
    oldCoverage.projectionVersion,
    oldCoverage.contractVersion,
    newCoverage.engineContentStamp,
    newCoverage.bundle,
    newCoverage.projectionVersion,
    newCoverage.contractVersion,
  ];
  return (
    requiredBindings.every(nonEmptyString) &&
    oldCoverage.scope.feature === newCoverage.scope.feature &&
    oldCoverage.scope.child === newCoverage.scope.child &&
    oldCoverage.scope.wholeStack === newCoverage.scope.wholeStack &&
    oldCoverage.gate === newCoverage.gate &&
    oldCoverage.policyDigest === newCoverage.policyDigest &&
    oldCoverage.engineContentStamp === newCoverage.engineContentStamp &&
    oldCoverage.bundle === newCoverage.bundle &&
    oldCoverage.projectionVersion === newCoverage.projectionVersion &&
    oldCoverage.contractVersion === newCoverage.contractVersion
  );
}

function hasCompatibleBindings(oldCoverage: ReviewCoverage, newCoverage: ReviewCoverage): boolean {
  return hasCompatibleUnitBindings(oldCoverage, newCoverage) && oldCoverage.sourceDigest === newCoverage.sourceDigest;
}

/** Compare complete per-gate authority.  Any unavailable, legacy, or changed
 * binding deliberately leaves the caller owing a full verification. */
export function compareReviewCoverage(prior: unknown, current: unknown): ReviewCoverageParseResult {
  const previous = parseReviewCoverage(prior);
  const next = parseReviewCoverage(current);
  if (previous.kind !== 'available' || next.kind !== 'available') return { kind: 'full-verification-due' };

  const oldCoverage = previous.coverage;
  const newCoverage = next.coverage;
  const unchanged =
    hasCompatibleBindings(oldCoverage, newCoverage) && hasSameUnits(oldCoverage.units, newCoverage.units);
  return unchanged ? next : { kind: 'full-verification-due' };
}

/** Identify a bounded re-review frontier from two compatible inventories. */
export function compareReviewCoverageUnits(prior: unknown, current: unknown): ReviewCoverageUnitComparison {
  const previous = parseReviewCoverage(prior);
  const next = parseReviewCoverage(current);
  if (
    previous.kind !== 'available' ||
    next.kind !== 'available' ||
    !hasCompatibleUnitBindings(previous.coverage, next.coverage)
  )
    return { kind: 'full-verification-due' };

  const priorByKey = new Map(previous.coverage.units.map((unit) => [unit.key, unit]));
  const changed = new Set<string>();
  for (const unit of next.coverage.units) {
    const before = priorByKey.get(unit.key);
    if (
      before === undefined ||
      !hasSameReferences(before.references, unit.references) ||
      !hasSameDependencies(before.dependencies ?? [], unit.dependencies ?? [])
    )
      changed.add(unit.key);
  }

  const reverify = new Set(changed);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const unit of next.coverage.units) {
      if (!reverify.has(unit.key) && (unit.dependencies ?? []).some((dependency) => reverify.has(dependency))) {
        reverify.add(unit.key);
        expanded = true;
      }
    }
  }

  return {
    kind: 'scoped',
    reverify: next.coverage.units.filter((unit) => reverify.has(unit.key)).map((unit) => unit.key),
    retained: next.coverage.units.filter((unit) => !reverify.has(unit.key)).map((unit) => unit.key),
    removedForAssessment: previous.coverage.units
      .filter((unit) => !next.coverage.units.some((candidate) => candidate.key === unit.key))
      .map((unit) => unit.key),
  };
}

function hasExactlyKeys(values: readonly string[], expected: readonly string[]): boolean {
  return (
    values.length === expected.length &&
    values.every(nonEmptyString) &&
    new Set(values).size === values.length &&
    values.every((value) => expected.includes(value))
  );
}

function hasValidDispositions(
  dispositions: readonly ReviewCoverageUnitDisposition[],
  expected: readonly string[],
): boolean {
  return (
    dispositions.length === expected.length &&
    dispositions.every((disposition) => nonEmptyString(disposition.key) && nonEmptyString(disposition.attribution)) &&
    hasExactlyKeys(
      dispositions.map((disposition) => disposition.key),
      expected,
    )
  );
}

/**
 * Reconcile a scoped response with carried authority.  The review projection
 * owns the assignments and current references; a response supplies only its
 * actual judgment identities.  Anything incomplete leaves the caller on its
 * existing invalid-output route rather than manufacturing a partial pass.
 */
export function joinReviewCoverage(input: JoinReviewCoverageInput): ReviewCoverageJoinResult {
  const prior = parseReviewCoverage(input.prior);
  const current = parseReviewCoverage(input.current);
  if (prior.kind !== 'available' || current.kind !== 'available') return { kind: 'incomplete' };

  const { assignment, retained, fresh } = input;
  const currentKeys = current.coverage.units.map((unit) => unit.key);
  const priorKeys = prior.coverage.units.map((unit) => unit.key);
  const removedFromCurrent = priorKeys.filter((key) => !currentKeys.includes(key));
  const priorByKey = new Map(prior.coverage.units.map((unit) => [unit.key, unit]));
  const assignedAndRetained = [...assignment.assigned, ...assignment.retained];
  const frontier = compareReviewCoverageUnits(prior.coverage, current.coverage);
  if (
    !hasCompatibleUnitBindings(prior.coverage, current.coverage) ||
    frontier.kind !== 'scoped' ||
    !hasExactlyKeys(assignment.assigned, frontier.reverify) ||
    !hasExactlyKeys(assignment.retained, frontier.retained) ||
    !hasExactlyKeys(assignment.removedForAssessment, frontier.removedForAssessment) ||
    !hasExactlyKeys(assignedAndRetained, currentKeys) ||
    !hasExactlyKeys(assignment.removedForAssessment, removedFromCurrent) ||
    !assignment.retained.every((key) => {
      const before = priorByKey.get(key);
      const now = current.coverage.units.find((unit) => unit.key === key);
      return (
        before !== undefined &&
        now !== undefined &&
        hasSameReferences(before.references, now.references) &&
        hasSameDependencies(before.dependencies ?? [], now.dependencies ?? [])
      );
    }) ||
    !hasValidDispositions(retained, assignment.retained) ||
    fresh.attempt !== current.coverage.attempt ||
    !hasValidDispositions(fresh.units, assignment.assigned) ||
    !hasValidDispositions(fresh.removals, assignment.removedForAssessment) ||
    !fresh.removals.every((removal) => removal.disposition === 'assessed')
  ) {
    return { kind: 'incomplete' };
  }

  const retainedByKey = new Map(retained.map((disposition) => [disposition.key, disposition]));
  const freshByKey = new Map(fresh.units.map((disposition) => [disposition.key, disposition]));
  return {
    kind: 'complete',
    coverage: current.coverage,
    dispositions: current.coverage.units.map((unit) => {
      const carried = retainedByKey.get(unit.key);
      const disposition = carried ?? freshByKey.get(unit.key)!;
      return {
        key: unit.key,
        origin: carried === undefined ? 'fresh' : 'retained',
        attribution: disposition.attribution,
        references: unit.references,
      };
    }),
  };
}

const MAX_UNITS = 10_000;
const MAX_REFERENCES_PER_UNIT = 100;
const MAX_DEPENDENCIES_PER_UNIT = 100;
const SHA256 = /^sha256:[a-f0-9]{64}$/;
const GIT_OBJECT = /^[0-9a-f]{40,64}$/;
const ENGINE_CONTENT_STAMP = /^[a-f0-9]{12}$/;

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
    (candidate.engineContentStamp !== undefined &&
      (!nonEmptyString(candidate.engineContentStamp) || !ENGINE_CONTENT_STAMP.test(candidate.engineContentStamp))) ||
    (candidate.bundle !== undefined && !nonEmptyString(candidate.bundle)) ||
    (candidate.projectionVersion !== undefined && !nonEmptyString(candidate.projectionVersion)) ||
    (candidate.contractVersion !== undefined && !nonEmptyString(candidate.contractVersion)) ||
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
      (unit.dependencies !== undefined &&
        (!Array.isArray(unit.dependencies) ||
          unit.dependencies.length > MAX_DEPENDENCIES_PER_UNIT ||
          unit.dependencies.some((dependency) => !nonEmptyString(dependency)))) ||
      !Array.isArray(unit.references) ||
      unit.references.length === 0 ||
      unit.references.length > MAX_REFERENCES_PER_UNIT
    ) {
      return { kind: 'full-verification-due' };
    }
    keys.add(unit.key);
    const references = unit.references.map(parseReference);
    if (references.some((reference) => reference === undefined)) return { kind: 'full-verification-due' };
    if (
      new Set((references as ReviewCoverageReference[]).map((reference) => `${reference.kind}:${reference.value}`))
        .size !== references.length
    )
      return { kind: 'full-verification-due' };
    const dependencies = unit.dependencies === undefined ? [] : unit.dependencies;
    if (new Set(dependencies).size !== dependencies.length || dependencies.includes(unit.key)) {
      return { kind: 'full-verification-due' };
    }
    units.push({ key: unit.key, dependencies, references: references as ReviewCoverageReference[] });
  }

  if (units.some((unit) => (unit.dependencies ?? []).some((dependency) => !keys.has(dependency)))) {
    return { kind: 'full-verification-due' };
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
      ...(candidate.engineContentStamp === undefined ? {} : { engineContentStamp: candidate.engineContentStamp }),
      ...(candidate.bundle === undefined ? {} : { bundle: candidate.bundle }),
      ...(candidate.projectionVersion === undefined ? {} : { projectionVersion: candidate.projectionVersion }),
      ...(candidate.contractVersion === undefined ? {} : { contractVersion: candidate.contractVersion }),
      units,
    },
  };
}
