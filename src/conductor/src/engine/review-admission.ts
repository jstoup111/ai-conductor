import { makeGitRunner, type GitRunner } from './rebase.js';
import { parseCommitSha, type CommitSha } from './restack/restack-types.js';
import { createHash } from 'node:crypto';

const ZERO_SHA = '0'.repeat(40);
const VERSION = 1;

export type ReviewGate = 'prd_audit' | 'architecture_review_as_built';
export type ReviewAdmissionScope = { readonly kind: 'flat' } | { readonly kind: 'child'; readonly child: string };
export type ExpectedReviewInput = { readonly kind: 'digest'; readonly value: string } | { readonly kind: 'absent' };
export type ReviewAdmissionAttempt = {
  readonly ordinal: number;
  readonly lineage: readonly { readonly generation: number; readonly reason: 'restart' | 'recovery' }[];
};
/** A one-shot, operator-attributed escape from unavailable reviewer context. */
export type ReviewRestartAuthorization = {
  readonly actor: string;
  readonly rationale: string;
  readonly fault: string;
  readonly generation: number;
  readonly restoration: Readonly<Record<string, ExpectedReviewInput>>;
  readonly consumed?: true;
};
export type ReviewAdmissionGate = {
  readonly generation: number;
  readonly planIdentity: string;
  readonly expected: Readonly<Record<string, ExpectedReviewInput>>;
  readonly attempt: ReviewAdmissionAttempt;
  /** Immutable input commitments superseded by a later evidence mutation. */
  readonly evidenceHistory?: readonly {
    readonly generation: number;
    readonly expected: Readonly<Record<string, ExpectedReviewInput>>;
  }[];
  readonly authorization?: ReviewRestartAuthorization;
};
export type ReviewAdmissionEntry = {
  readonly scope: ReviewAdmissionScope;
  readonly gates: Readonly<Partial<Record<ReviewGate, ReviewAdmissionGate>>>;
};
export type ReviewAdmissionRecord = {
  readonly version: 1;
  readonly slug: string;
  readonly entries: Readonly<Record<string, ReviewAdmissionEntry>>;
};
export type StoredReviewAdmission = {
  readonly kind: 'record';
  readonly slug: string;
  readonly blob: CommitSha;
  readonly record: ReviewAdmissionRecord;
};
export type ReadReviewAdmissionResult =
  { readonly kind: 'absent' } | { readonly kind: 'unavailable' } | StoredReviewAdmission;
export type WriteReviewAdmissionResult =
  { readonly kind: 'updated' } | { readonly kind: 'cas-failed' } | { readonly kind: 'unavailable' };
export interface ReviewAdmissionDependencies {
  readonly git?: GitRunner;
}

export type ReviewAdmissionCheck =
  | { readonly kind: 'admitted'; readonly generation: number }
  | { readonly kind: 'unavailable'; readonly source: string; readonly cause: 'missing' | 'changed' | 'unreadable' };

export function reviewInputDigest(bytes: string): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/**
 * Check the exact evidence admitted for a gate.  Callers supply raw bytes so
 * this small authority module stays independent of each evidence store.
 */
export function verifyReviewAdmissionInputs(
  admission: ReadReviewAdmissionResult,
  scope: ReviewAdmissionScope,
  gate: ReviewGate,
  actual: Readonly<Record<string, string | undefined>>,
): ReviewAdmissionCheck {
  if (admission.kind !== 'record') return { kind: 'unavailable', source: 'review-admission', cause: 'unreadable' };
  const authority = admission.record.entries[scopeKey(scope)]?.gates[gate];
  if (!authority) return { kind: 'unavailable', source: 'review-admission', cause: 'missing' };
  for (const [source, expected] of Object.entries(authority.expected)) {
    const value = actual[source];
    if (expected.kind === 'absent') {
      if (value !== undefined) return { kind: 'unavailable', source, cause: 'changed' };
    } else if (value === undefined) {
      return { kind: 'unavailable', source, cause: 'missing' };
    } else if (reviewInputDigest(value) !== expected.value) {
      return { kind: 'unavailable', source, cause: 'changed' };
    }
  }
  return { kind: 'admitted', generation: authority.generation };
}

function validAuthorization(value: unknown): value is ReviewRestartAuthorization {
  if (!isPlainObject(value)) return false;
  const permitted = ['actor', 'rationale', 'fault', 'generation', 'restoration', 'consumed'];
  if (
    Object.keys(value).some((key) => !permitted.includes(key)) ||
    !['actor', 'rationale', 'fault', 'generation', 'restoration'].every((key) => Object.hasOwn(value, key))
  )
    return false;
  return (
    typeof value.actor === 'string' &&
    value.actor.length > 0 &&
    typeof value.rationale === 'string' &&
    value.rationale.trim().length > 0 &&
    typeof value.fault === 'string' &&
    value.fault.length > 0 &&
    Number.isSafeInteger(value.generation) &&
    (value.generation as number) > 0 &&
    isPlainObject(value.restoration) &&
    Object.entries(value.restoration).every(([key, input]) => key.length > 0 && isExpectedInput(input)) &&
    (value.consumed === undefined || value.consumed === true)
  );
}

/**
 * Mint the two empty-context grants together, and only for a caller which has
 * independently established that it just created the feature branch.  Absence
 * is deliberately not a grant: callers must pass the creation proof they got
 * from the worktree lifecycle.
 */
export async function seedFirstUseReviewAdmission(
  worktree: string,
  input: {
    readonly slug: string;
    readonly scope: ReviewAdmissionScope;
    readonly planIdentity: string;
    readonly provenCreated: boolean;
  },
  dependencies: ReviewAdmissionDependencies = {},
): Promise<'seeded' | 'already-present' | 'refused'> {
  if (!input.provenCreated || !input.planIdentity) return 'refused';
  const existing = await readReviewAdmission(worktree, input.slug, dependencies);
  if (existing.kind === 'record') return 'already-present';
  if (existing.kind !== 'absent') return 'refused';
  let previous: StoredReviewAdmission | { readonly kind: 'absent'; readonly slug: string } = {
    kind: 'absent',
    slug: input.slug,
  };
  const grants: readonly [ReviewGate, ReviewAdmissionGate][] = [
    [
      'prd_audit',
      {
        generation: 1,
        planIdentity: input.planIdentity,
        expected: { history: { kind: 'absent' } },
        attempt: { ordinal: 1, lineage: [] },
      },
    ],
    [
      'architecture_review_as_built',
      {
        generation: 1,
        planIdentity: input.planIdentity,
        expected: { findings: { kind: 'absent' } },
        attempt: { ordinal: 1, lineage: [] },
      },
    ],
  ];
  for (const [gate, authority] of grants) {
    const written = await writeReviewAdmission(worktree, previous, input.scope, gate, authority, dependencies);
    if (written.kind !== 'updated') return 'refused';
    const reread = await readReviewAdmission(worktree, input.slug, dependencies);
    if (reread.kind !== 'record') return 'refused';
    previous = reread;
  }
  return 'seeded';
}

export function reviewAdmissionRefFor(slug: string): string {
  return `refs/conductor/${slug}/review-admission`;
}

function validSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/.test(slug);
}

function scopeKey(scope: ReviewAdmissionScope): string {
  return scope.kind === 'flat' ? 'flat' : `child:${scope.child}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasExactlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isExpectedInput(value: unknown): value is ExpectedReviewInput {
  if (!isPlainObject(value)) return false;
  if (value.kind === 'absent') return hasExactlyKeys(value, ['kind']);
  return (
    value.kind === 'digest' &&
    hasExactlyKeys(value, ['kind', 'value']) &&
    typeof value.value === 'string' &&
    value.value.length > 0
  );
}

function isGate(value: unknown): value is ReviewGate {
  return value === 'prd_audit' || value === 'architecture_review_as_built';
}

function parseScope(value: unknown): ReviewAdmissionScope | undefined {
  if (!isPlainObject(value)) return undefined;
  if (value.kind === 'flat' && hasExactlyKeys(value, ['kind'])) return { kind: 'flat' };
  if (
    value.kind === 'child' &&
    hasExactlyKeys(value, ['kind', 'child']) &&
    typeof value.child === 'string' &&
    /^c[1-9][0-9]*$/.test(value.child)
  )
    return { kind: 'child', child: value.child };
  return undefined;
}

function parseGate(value: unknown): ReviewAdmissionGate | undefined {
  if (!isPlainObject(value)) return undefined;
  if (
    !Object.keys(value).every((key) =>
      ['generation', 'planIdentity', 'expected', 'attempt', 'evidenceHistory', 'authorization'].includes(key),
    ) ||
    !['generation', 'planIdentity', 'expected', 'attempt'].every((key) => Object.hasOwn(value, key)) ||
    typeof value.generation !== 'number' ||
    !Number.isSafeInteger(value.generation) ||
    value.generation < 1 ||
    typeof value.planIdentity !== 'string' ||
    value.planIdentity.length === 0 ||
    !isPlainObject(value.expected) ||
    !isPlainObject(value.attempt)
  )
    return undefined;
  const expected = Object.entries(value.expected);
  if (expected.length === 0 || expected.some(([name, entry]) => !name || !isExpectedInput(entry))) return undefined;
  if (
    !hasExactlyKeys(value.attempt, ['ordinal', 'lineage']) ||
    typeof value.attempt.ordinal !== 'number' ||
    !Number.isSafeInteger(value.attempt.ordinal) ||
    value.attempt.ordinal < 1 ||
    !Array.isArray(value.attempt.lineage) ||
    value.attempt.lineage.some(
      (lineage) =>
        !isPlainObject(lineage) ||
        !hasExactlyKeys(lineage, ['generation', 'reason']) ||
        typeof lineage.generation !== 'number' ||
        !Number.isSafeInteger(lineage.generation) ||
        lineage.generation < 1 ||
        !['restart', 'recovery'].includes(lineage.reason as string),
    ) ||
    (value.authorization !== undefined && !validAuthorization(value.authorization)) ||
    (value.evidenceHistory !== undefined &&
      (!Array.isArray(value.evidenceHistory) ||
        value.evidenceHistory.some(
          (entry) =>
            !isPlainObject(entry) ||
            !hasExactlyKeys(entry, ['generation', 'expected']) ||
            !Number.isSafeInteger(entry.generation) ||
            (entry.generation as number) < 1 ||
            !isPlainObject(entry.expected) ||
            Object.keys(entry.expected).length === 0 ||
            Object.entries(entry.expected).some(([name, input]) => !name || !isExpectedInput(input)),
        ) ||
        value.evidenceHistory.some(
          (entry, index, entries) => index > 0 && entry.generation <= entries[index - 1]!.generation,
        ) ||
        value.evidenceHistory.some((entry) => entry.generation >= (value.generation as number))))
  )
    return undefined;
  return value as ReviewAdmissionGate;
}

/** Advance one gate only after its current admission is still the supplied generation. */
export async function advanceReviewAdmission(
  worktree: string,
  previous: StoredReviewAdmission,
  scope: ReviewAdmissionScope,
  gate: ReviewGate,
  generation: number,
  expected: Readonly<Record<string, ExpectedReviewInput>>,
  dependencies: ReviewAdmissionDependencies = {},
): Promise<WriteReviewAdmissionResult> {
  const current = previous.record.entries[scopeKey(scope)]?.gates[gate];
  if (!current || current.generation !== generation || Object.keys(expected).length === 0)
    return { kind: 'unavailable' };
  return writeReviewAdmission(
    worktree,
    previous,
    scope,
    gate,
    {
      ...current,
      generation: generation + 1,
      expected,
      evidenceHistory: [...(current.evidenceHistory ?? []), { generation, expected: current.expected }],
    },
    dependencies,
  );
}

/** Record a single gate-local recovery decision.  It never grants a reset by absence. */
export async function authorizeReviewRestart(
  worktree: string,
  previous: StoredReviewAdmission,
  scope: ReviewAdmissionScope,
  gate: ReviewGate,
  input: Omit<ReviewRestartAuthorization, 'generation' | 'consumed'> & { readonly generation: number },
  dependencies: ReviewAdmissionDependencies = {},
): Promise<WriteReviewAdmissionResult> {
  const current = previous.record.entries[scopeKey(scope)]?.gates[gate];
  if (!current || current.generation !== input.generation || !validAuthorization(input) || current.authorization)
    return { kind: 'unavailable' };
  return writeReviewAdmission(worktree, previous, scope, gate, { ...current, authorization: input }, dependencies);
}

/** Consume an authorized restart once, rotating only reviewer context to proven absence. */
export async function consumeReviewRestart(
  worktree: string,
  previous: StoredReviewAdmission,
  scope: ReviewAdmissionScope,
  gate: ReviewGate,
  dependencies: ReviewAdmissionDependencies = {},
): Promise<WriteReviewAdmissionResult> {
  const current = previous.record.entries[scopeKey(scope)]?.gates[gate];
  const authorization = current?.authorization;
  if (!current || !authorization || authorization.consumed || authorization.generation !== current.generation)
    return { kind: 'unavailable' };
  const expected = Object.fromEntries(
    Object.keys(current.expected).map((source) => [source, { kind: 'absent' as const }]),
  );
  return writeReviewAdmission(
    worktree,
    previous,
    scope,
    gate,
    {
      ...current,
      generation: current.generation + 1,
      expected,
      attempt: {
        ordinal: current.attempt.ordinal + 1,
        lineage: [...current.attempt.lineage, { generation: current.generation, reason: 'restart' }],
      },
      authorization: { ...authorization, consumed: true },
    },
    dependencies,
  );
}

/** Strict decoder: unreadable means no caller can mint continuity from it. */
export function parseReviewAdmission(serialized: string, slug: string): ReviewAdmissionRecord | undefined {
  try {
    const input: unknown = JSON.parse(serialized);
    if (!isPlainObject(input)) return undefined;
    if (
      !hasExactlyKeys(input, ['version', 'slug', 'entries']) ||
      input.version !== VERSION ||
      input.slug !== slug ||
      !validSlug(slug) ||
      !isPlainObject(input.entries)
    )
      return undefined;
    const seenScopes = new Set<string>();
    for (const [key, entry] of Object.entries(input.entries)) {
      if (!isPlainObject(entry)) return undefined;
      const scope = parseScope(entry.scope);
      if (
        !hasExactlyKeys(entry, ['scope', 'gates']) ||
        !scope ||
        key !== scopeKey(scope) ||
        seenScopes.has(key) ||
        !isPlainObject(entry.gates)
      )
        return undefined;
      seenScopes.add(key);
      for (const [gate, authority] of Object.entries(entry.gates))
        if (!isGate(gate) || !parseGate(authority)) return undefined;
    }
    return input as ReviewAdmissionRecord;
  } catch {
    return undefined;
  }
}

export async function readReviewAdmission(
  worktree: string,
  slug: string,
  dependencies: ReviewAdmissionDependencies = {},
): Promise<ReadReviewAdmissionResult> {
  if (!validSlug(slug)) return { kind: 'unavailable' };
  const git = dependencies.git ?? makeGitRunner(worktree);
  try {
    const ref = reviewAdmissionRefFor(slug);
    const resolved = await git(['rev-parse', '-q', '--verify', ref]);
    if (resolved.exitCode === 1) return { kind: 'absent' };
    const blob = resolved.exitCode === 0 ? parseCommitSha(resolved.stdout.trim()) : undefined;
    if (!blob) return { kind: 'unavailable' };
    const content = await git(['cat-file', '-p', blob]);
    const record = content.exitCode === 0 ? parseReviewAdmission(content.stdout, slug) : undefined;
    return record ? { kind: 'record', slug, blob, record } : { kind: 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}

export async function writeReviewAdmission(
  worktree: string,
  previous: StoredReviewAdmission | { readonly kind: 'absent'; readonly slug: string },
  scope: ReviewAdmissionScope,
  gate: ReviewGate,
  authority: ReviewAdmissionGate,
  dependencies: ReviewAdmissionDependencies = {},
): Promise<WriteReviewAdmissionResult> {
  if (!validSlug(previous.slug) || !parseScope(scope) || !isGate(gate) || !parseGate(authority))
    return { kind: 'unavailable' };
  const key = scopeKey(scope);
  const priorRecord: ReviewAdmissionRecord =
    previous.kind === 'record' ? previous.record : { version: VERSION, slug: previous.slug, entries: {} };
  const priorEntry = priorRecord.entries[key];
  if (priorEntry && JSON.stringify(priorEntry.scope) !== JSON.stringify(scope)) return { kind: 'unavailable' };
  const record: ReviewAdmissionRecord = {
    ...priorRecord,
    entries: {
      ...priorRecord.entries,
      [key]: {
        scope,
        gates: { ...(priorEntry?.gates ?? {}), [gate]: authority },
      },
    },
  };
  if (!parseReviewAdmission(JSON.stringify(record), record.slug)) return { kind: 'unavailable' };
  const git = dependencies.git ?? makeGitRunner(worktree);
  try {
    const hashed = await git(['hash-object', '-w', '--stdin'], { input: JSON.stringify(record) });
    const next = hashed.exitCode === 0 ? parseCommitSha(hashed.stdout.trim()) : undefined;
    if (!next) return { kind: 'unavailable' };
    const old = previous.kind === 'record' ? previous.blob : ZERO_SHA;
    const updated = await git(['update-ref', '--stdin'], {
      input: ['start', `update ${reviewAdmissionRefFor(record.slug)} ${next} ${old}`, 'prepare', 'commit', ''].join(
        '\n',
      ),
    });
    if (updated.exitCode === 0) return { kind: 'updated' };
    const reread = await git(['rev-parse', '-q', '--verify', reviewAdmissionRefFor(record.slug)]);
    const actual =
      reread.exitCode === 1 ? undefined : reread.exitCode === 0 ? parseCommitSha(reread.stdout.trim()) : undefined;
    if (reread.exitCode !== 0 && reread.exitCode !== 1) return { kind: 'unavailable' };
    return actual !== (previous.kind === 'record' ? previous.blob : undefined)
      ? { kind: 'cas-failed' }
      : { kind: 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}
