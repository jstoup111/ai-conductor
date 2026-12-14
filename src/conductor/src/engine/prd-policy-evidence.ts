import { createHash } from 'node:crypto';
import { basename, dirname, join, relative } from 'node:path';
import { createEngineStateStore, readEngineState } from './engine-state-store.js';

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
export function directPolicyApprovalStorePath(projectRoot: string): string | null {
  const feature = basename(projectRoot);
  const worktrees = dirname(projectRoot);
  if (basename(worktrees) !== '.worktrees') return null;
  return join(dirname(worktrees), '.daemon', 'policy-approvals', `${feature}.json`);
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
}): Promise<DirectPolicyArtifactApproval | null> {
  const storePath = directPolicyApprovalStorePath(input.projectRoot);
  const path = relative(input.projectRoot, input.file);
  if (storePath === null || path === '' || path.startsWith('..')) return null;
  const receipt: DirectPolicyArtifactApproval = {
    version: 1,
    repository: basename(dirname(dirname(input.projectRoot))),
    feature: basename(input.projectRoot),
    step: input.step,
    path,
    sha256: createHash('sha256').update(input.content).digest('hex'),
    targetRevision: input.targetRevision,
    operator: input.operator,
    approvedAt: (input.now ?? new Date()).toISOString(),
  };
  const store = createEngineStateStore(storePath);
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
export async function readDirectPolicyArtifactApprovals(projectRoot: string): Promise<DirectPolicyArtifactApproval[]> {
  const storePath = directPolicyApprovalStorePath(projectRoot);
  if (storePath === null) return [];
  const state = await readEngineState(storePath);
  if (!state.ok) return [];
  return parseDocument(state.value)?.approvals ?? [];
}
