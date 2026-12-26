import { makeGitRunner, type GitRunner } from './rebase.js';
import { parseCommitSha, type CommitSha } from './restack/restack-types.js';

const ZERO_SHA = '0'.repeat(40);
const VERSION = 1;

export type ReviewGate = 'prd_audit' | 'architecture_review_as_built';
export type ReviewAdmissionScope = { readonly kind: 'flat' } | { readonly kind: 'child'; readonly child: string };
export type ExpectedReviewInput = { readonly kind: 'digest'; readonly value: string } | { readonly kind: 'absent' };
export type ReviewAdmissionAttempt = {
  readonly ordinal: number;
  readonly lineage: readonly { readonly generation: number; readonly reason: 'restart' | 'recovery' }[];
};
export type ReviewAdmissionGate = {
  readonly generation: number;
  readonly planIdentity: string;
  readonly expected: Readonly<Record<string, ExpectedReviewInput>>;
  readonly attempt: ReviewAdmissionAttempt;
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

function isExpectedInput(value: unknown): value is ExpectedReviewInput {
  return (
    isPlainObject(value) &&
    ((value as { kind?: unknown }).kind === 'absent' ||
      ((value as { kind?: unknown }).kind === 'digest' &&
        typeof (value as { value?: unknown }).value === 'string' &&
        (value as { value: string }).value.length > 0))
  );
}

function isGate(value: unknown): value is ReviewGate {
  return value === 'prd_audit' || value === 'architecture_review_as_built';
}

function parseScope(value: unknown): ReviewAdmissionScope | undefined {
  if (!isPlainObject(value)) return undefined;
  const input = value as { kind?: unknown; child?: unknown };
  if (input.kind === 'flat' && input.child === undefined) return { kind: 'flat' };
  if (input.kind === 'child' && typeof input.child === 'string' && /^c[1-9][0-9]*$/.test(input.child))
    return { kind: 'child', child: input.child };
  return undefined;
}

function parseGate(value: unknown): ReviewAdmissionGate | undefined {
  if (!isPlainObject(value)) return undefined;
  const input = value as { generation?: unknown; planIdentity?: unknown; expected?: unknown; attempt?: unknown };
  if (
    !Number.isSafeInteger(input.generation) ||
    (input.generation as number) < 1 ||
    typeof input.planIdentity !== 'string' ||
    input.planIdentity.length === 0 ||
    !input.expected ||
    !isPlainObject(input.expected) ||
    !input.attempt ||
    !isPlainObject(input.attempt)
  )
    return undefined;
  const expected = Object.entries(input.expected as Record<string, unknown>);
  if (expected.length === 0 || expected.some(([name, entry]) => !name || !isExpectedInput(entry))) return undefined;
  const attempt = input.attempt as { ordinal?: unknown; lineage?: unknown };
  if (
    !Number.isSafeInteger(attempt.ordinal) ||
    (attempt.ordinal as number) < 1 ||
    !Array.isArray(attempt.lineage) ||
    attempt.lineage.some(
      (lineage) =>
        !lineage ||
        !isPlainObject(lineage) ||
        !Number.isSafeInteger((lineage as { generation?: unknown }).generation) ||
        (lineage as { generation: number }).generation < 1 ||
        !['restart', 'recovery'].includes((lineage as { reason?: unknown }).reason as string),
    )
  )
    return undefined;
  return value as ReviewAdmissionGate;
}

/** Strict decoder: unreadable means no caller can mint continuity from it. */
export function parseReviewAdmission(serialized: string, slug: string): ReviewAdmissionRecord | undefined {
  try {
    const input: unknown = JSON.parse(serialized);
    if (!isPlainObject(input)) return undefined;
    const record = input as { version?: unknown; slug?: unknown; entries?: unknown };
    if (
      record.version !== VERSION ||
      record.slug !== slug ||
      !validSlug(slug) ||
      !record.entries ||
      !isPlainObject(record.entries)
    )
      return undefined;
    const seenScopes = new Set<string>();
    for (const [key, entry] of Object.entries(record.entries as Record<string, unknown>)) {
      if (!isPlainObject(entry)) return undefined;
      const raw = entry as { scope?: unknown; gates?: unknown };
      const scope = parseScope(raw.scope);
      if (
        !scope ||
        key !== scopeKey(scope) ||
        seenScopes.has(key) ||
        !raw.gates ||
        !isPlainObject(raw.gates)
      )
        return undefined;
      seenScopes.add(key);
      for (const [gate, authority] of Object.entries(raw.gates as Record<string, unknown>))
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
  if (!validSlug(previous.slug) || !parseScope(scope) || !isGate(gate) || !parseGate(authority)) return { kind: 'unavailable' };
  const key = scopeKey(scope);
  const priorRecord: ReviewAdmissionRecord =
    previous.kind === 'record'
      ? previous.record
      : { version: VERSION, slug: previous.slug, entries: {} };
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
