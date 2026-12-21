import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { createEngineStateStore, readEngineState } from './engine-state-store.js';
import { resolveBuildReviewFeatureIdentity } from './build-review-effective.js';
import { parseRunRecord, type RunRecord } from './engineer/run-record.js';

/** A positive, terminal-originated approval of exactly the displayed bytes. */
export interface DirectPolicyArtifactApproval {
  version: 1;
  repository: string;
  feature: string;
  step: string;
  path: string;
  sha256: string;
  targetRevision: string;
  operator: string;
  approvedAt: string;
}

/** A clause is authority only after its immutable baseline bytes and receipt agree. */
export interface ResolvedPolicyEvidence {
  readonly sourceId: string;
  readonly subject: string;
  readonly passage: string;
  readonly limit?: number;
  readonly unit?: string;
  readonly issuer: string;
  readonly revision: string;
  readonly conditions: readonly string[];
  /** A dated grant is inert at and after this instant. */
  readonly expiresAt?: string;
  /** Named completion witnesses that retire a temporary grant together. */
  readonly endsWhenAll?: readonly string[];
  /** Temporary/lifetime wording which could not be objectively parsed. */
  readonly unverifiableLifetime?: string;
  readonly scope: string;
}

/**
 * Extract only objective grant-lifetime terms.  This stays deliberately
 * narrow: prose that cannot name a date or the complete set of witnesses is
 * not silently converted into a policy lifetime.
 */
export function extractPolicyGrantLifetime(passage: string): {
  readonly expiresAt?: string;
  readonly endsWhenAll?: readonly string[];
  readonly unverifiableLifetime?: string;
} {
  const expiry = passage.match(
    /\b(?:expires?|ends?)\s+(?:on|at)\s+(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?)/i,
  );
  const completion = passage.match(/\b(?:ends?|expires?)\s+when\s+(.+?)\s+pass(?:es|ed)?\.?$/i);
  const endsWhenAll = completion?.[1]
    ?.replace(/^both\s+/i, '')
    .split(/\s*(?:,|\band\b)\s*/i)
    .map((name) => name.trim())
    .filter(Boolean);
  const hasLifetimeWording = /\b(?:expires?|ends?|until|temporary|temporarily)\b/i.test(passage);
  const parsed = expiry?.[1] !== undefined || endsWhenAll !== undefined;
  return {
    ...(expiry?.[1] === undefined ? {} : { expiresAt: expiry[1] }),
    ...(endsWhenAll === undefined ? {} : { endsWhenAll }),
    ...(!parsed && hasLifetimeWording ? { unverifiableLifetime: passage.trim() } : {}),
  };
}

export interface TrustedPolicySource {
  readonly sourceId: string;
  readonly path: string;
  readonly revision: string;
  readonly subject: string;
  readonly scope: string;
  readonly conditions?: readonly string[];
  /** The operator that accepted this particular immutable source. */
  readonly actor?: string;
}

/** A Composer record read from an independently trusted revision. */
export interface TrustedComposerPolicyApproval {
  readonly revision: string;
  readonly serialized: string;
}

/** Local git is deliberately injected: authority resolution never reaches a network or candidate file. */
export interface TrustedPolicyGit {
  read(revision: string, path: string): Promise<string | undefined>;
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
}

/** Keep singular/plural spellings from creating different numeric authorities. */
export function normalizePolicyUnit(unit: string | undefined): string | undefined {
  if (unit === undefined) return undefined;
  const value = unit.toLowerCase();
  const canonical: Record<string, string> = {
    task: 'tasks',
    tasks: 'tasks',
    minute: 'minutes',
    minutes: 'minutes',
    hour: 'hours',
    hours: 'hours',
    item: 'items',
    items: 'items',
  };
  return canonical[value];
}

/**
 * Read Composer's accepted authority from the selected immutable revision.
 * This deliberately has no filesystem fallback: candidate bytes may describe
 * a later, unapproved plan.
 */
export async function loadTrustedComposerPolicyEvidence(input: {
  readonly feature: string;
  readonly targetRevision: string;
  readonly git: TrustedPolicyGit;
}): Promise<{
  readonly approvals: readonly TrustedComposerPolicyApproval[];
  readonly sources: readonly TrustedPolicySource[];
}> {
  const path = `.docs/composer-runs/${input.feature}.json`;
  let serialized: string | undefined;
  try {
    serialized = await input.git.read(input.targetRevision, path);
  } catch {
    return { approvals: [], sources: [] };
  }
  if (serialized === undefined) return { approvals: [], sources: [] };
  let record: RunRecord;
  try {
    record = parseRunRecord(serialized);
  } catch {
    return { approvals: [], sources: [] };
  }
  if (record.slug !== input.feature || record.needsReconfirm.length > 0) return { approvals: [], sources: [] };
  const sources: TrustedPolicySource[] = [];
  for (const [step, value] of Object.entries(record.steps)) {
    if (value?.state !== 'accepted') continue;
    for (const artifact of value.artifacts) {
      // Plans are policy authority by their acceptance; separately authored
      // policy artifacts are accepted only when plainly named as such.
      if (step !== 'plan' && !/(?:^|[-_/])policy(?:[-_/]|\.|$)/i.test(artifact.path)) continue;
      sources.push({
        sourceId: `composer:${artifact.path}@${input.targetRevision}`,
        path: artifact.path,
        revision: input.targetRevision,
        subject: '',
        scope: 'prd-audit',
        actor: value.actor,
      });
    }
  }
  return { approvals: [{ revision: input.targetRevision, serialized }], sources };
}

interface DirectPolicyApprovalDocument {
  version: 1;
  approvals: DirectPolicyArtifactApproval[];
}

/**
 * Direct approvals deliberately live under the daemon-owned main checkout,
 * never in the candidate worktree's mutable approval cache.
 */
type FeatureIdentityResolver = typeof resolveBuildReviewFeatureIdentity;

/**
 * The one identity a terminal approval is recorded under: the receipt's
 * repository and feature, and the store those fields select. Resolve it once
 * per approval so eligibility, the store path and the receipt cannot disagree.
 */
export interface DirectPolicyApprovalTarget {
  readonly repository: string;
  readonly feature: string;
  readonly storePath: string;
}

export async function resolveDirectPolicyApprovalTarget(
  projectRoot: string,
  resolveIdentity: FeatureIdentityResolver = resolveBuildReviewFeatureIdentity,
): Promise<DirectPolicyApprovalTarget | null> {
  const identity = await resolveIdentity(projectRoot);
  return identity
    ? {
        repository: identity.repository,
        feature: identity.feature,
        storePath: join(identity.repository, '.daemon', 'policy-approvals', `${identity.feature}.json`),
      }
    : null;
}

export async function directPolicyApprovalStorePath(
  projectRoot: string,
  resolveIdentity: FeatureIdentityResolver = resolveBuildReviewFeatureIdentity,
): Promise<string | null> {
  return (await resolveDirectPolicyApprovalTarget(projectRoot, resolveIdentity))?.storePath ?? null;
}

function parseDocument(value: Record<string, unknown>): DirectPolicyApprovalDocument | null {
  if (value.version !== 1 || !Array.isArray(value.approvals)) return null;
  const approvals: DirectPolicyArtifactApproval[] = [];
  for (const approval of value.approvals) {
    if (
      typeof approval !== 'object' ||
      approval === null ||
      (approval as { version?: unknown }).version !== 1 ||
      !['repository', 'feature', 'step', 'path', 'sha256', 'targetRevision', 'operator', 'approvedAt'].every(
        (key) => typeof (approval as Record<string, unknown>)[key] === 'string',
      )
    )
      return null;
    approvals.push(approval as DirectPolicyArtifactApproval);
  }
  return { version: 1, approvals };
}

export async function recordDirectPolicyArtifactApproval(input: {
  projectRoot: string;
  step: string;
  file: string;
  content: string;
  operator: string;
  targetRevision: string;
  now: Date;
  resolveIdentity?: FeatureIdentityResolver;
  /** The identity already resolved for this approval; resolved here once when omitted. */
  target?: DirectPolicyApprovalTarget;
}): Promise<DirectPolicyArtifactApproval | null> {
  const target = input.target ?? (await resolveDirectPolicyApprovalTarget(input.projectRoot, input.resolveIdentity));
  const path = relative(input.projectRoot, input.file);
  if (target === null || path === '' || path.startsWith('..')) return null;
  const receipt: DirectPolicyArtifactApproval = {
    version: 1,
    repository: target.repository,
    feature: target.feature,
    step: input.step,
    path,
    sha256: createHash('sha256').update(input.content).digest('hex'),
    targetRevision: input.targetRevision,
    operator: input.operator,
    approvedAt: input.now.toISOString(),
  };
  const store = createEngineStateStore(target.storePath);
  const updated = await store.update((current) => {
    const document =
      Object.keys(current).length === 0 ? { version: 1 as const, approvals: [] } : parseDocument(current);
    if (!document) throw new Error('Direct policy approval store is malformed');
    return { ...document, approvals: [...document.approvals, receipt] };
  });
  if (!updated.ok) throw new Error(`Failed to persist direct policy approval: ${updated.message}`);
  return receipt;
}

function explicitClauses(content: string, subject: string): Array<{ passage: string; limit?: number; unit?: string }> {
  // A deliberately conservative line parser.  Defaults and prose without an
  // explicit limiting/granting verb are not policy clauses.
  const lines = content
    .split(/\r?\n/)
    .filter(
      (candidate) =>
        candidate.includes(subject) && /\b(must not exceed|maximum|may|must|shall not|prohibited)\b/i.test(candidate),
    )
    .map((candidate) => candidate.trim());
  // Do not match the fractional tail of a quantity ("1.5 hours" must never
  // become "5 hours"). Unsupported precision remains unquantified.
  return lines.map((line) => {
    const numeric = line.match(/(?<![\d.])(\d+)(?!\.\d)(?:\s*-\s*|\s+)(tasks?|minutes?|hours?|items?)\b/i);
    return {
      passage: line,
      ...(numeric ? { limit: Number(numeric[1]), unit: normalizePolicyUnit(numeric[2]) } : {}),
    };
  });
}

/**
 * Resolve evidence exclusively from a pre-change trusted revision.  A receipt
 * is necessary but not sufficient: repository/feature, target ancestry,
 * digest, actor and exact passage must all bind before a clause is returned.
 */
export async function resolveTrustedPolicyEvidence(input: {
  readonly projectRoot: string;
  readonly repository: string;
  readonly feature: string;
  readonly targetRevision: string;
  readonly actor: string;
  readonly sources: readonly TrustedPolicySource[];
  readonly git: TrustedPolicyGit;
  readonly approvals?: readonly DirectPolicyArtifactApproval[];
  /** Accepted Composer artifacts are an alternative durable approval source. */
  readonly composerApprovals?: readonly TrustedComposerPolicyApproval[];
  readonly resolveIdentity?: FeatureIdentityResolver;
}): Promise<ResolvedPolicyEvidence[]> {
  const approvals =
    input.approvals ?? (await readDirectPolicyArtifactApprovals(input.projectRoot, input.resolveIdentity));
  const evidence: ResolvedPolicyEvidence[] = [];
  for (const source of input.sources) {
    if (!(await input.git.isAncestor(source.revision, input.targetRevision))) continue;
    const content = await input.git.read(source.revision, source.path);
    // Never substitute candidate content for an unavailable trusted blob.
    if (content === undefined) continue;
    const matching = approvals.find(
      (approval) =>
        approval.repository === input.repository &&
        approval.feature === input.feature &&
        approval.operator === (source.actor ?? input.actor) &&
        approval.path === source.path &&
        approval.targetRevision === source.revision &&
        approval.sha256 === createHash('sha256').update(content).digest('hex'),
    );
    const composer = (input.composerApprovals ?? []).find((approval) => {
      if (approval.revision !== source.revision) return false;
      let record: RunRecord;
      try {
        record = parseRunRecord(approval.serialized);
      } catch {
        return false;
      }
      // A record is authority only for this feature, with a still-accepted
      // step and an artifact digest bound to the trusted blob.  A pending
      // reconfirmation explicitly withdraws that authority.
      if (record.slug !== input.feature || record.needsReconfirm.length > 0) return false;
      return Object.values(record.steps).some(
        (step) =>
          step?.state === 'accepted' &&
          step.actor === (source.actor ?? input.actor) &&
          step.artifacts.some(
            (artifact) =>
              artifact.path === source.path && artifact.sha256 === createHash('sha256').update(content).digest('hex'),
          ),
      );
    });
    if (!matching && !composer) continue;
    for (const clause of explicitClauses(content, source.subject)) {
      const lifetime = extractPolicyGrantLifetime(clause.passage);
      evidence.push({
        sourceId: source.sourceId,
        subject: source.subject,
        passage: clause.passage,
        ...(clause.limit === undefined ? {} : { limit: clause.limit }),
        ...(clause.unit === undefined ? {} : { unit: clause.unit }),
        issuer: matching?.operator ?? source.actor ?? input.actor,
        revision: source.revision,
        conditions: source.conditions ?? [],
        ...lifetime,
        scope: source.scope,
      });
    }
  }
  return evidence;
}

/** Malformed or unavailable durable approval evidence authorizes nothing. */
export async function readDirectPolicyArtifactApprovals(
  projectRoot: string,
  resolveIdentity: FeatureIdentityResolver = resolveBuildReviewFeatureIdentity,
): Promise<DirectPolicyArtifactApproval[]> {
  const storePath = await directPolicyApprovalStorePath(projectRoot, resolveIdentity);
  if (storePath === null) return [];
  const state = await readEngineState(storePath);
  if (!state.ok) return [];
  return parseDocument(state.value)?.approvals ?? [];
}
