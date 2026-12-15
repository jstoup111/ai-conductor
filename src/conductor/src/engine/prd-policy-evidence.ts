import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { createEngineStateStore, readEngineState } from './engine-state-store.js';
import { resolveBuildReviewFeatureIdentity } from './build-review-effective.js';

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
  now?: Date;
  resolveIdentity?: FeatureIdentityResolver;
  /** The identity already resolved for this approval; resolved here once when omitted. */
  target?: DirectPolicyApprovalTarget;
}): Promise<DirectPolicyArtifactApproval | null> {
  const target =
    input.target ?? (await resolveDirectPolicyApprovalTarget(input.projectRoot, input.resolveIdentity));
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
    approvedAt: (input.now ?? new Date()).toISOString(),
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
