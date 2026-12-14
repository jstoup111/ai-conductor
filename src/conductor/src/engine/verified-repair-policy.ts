import type { ConfigResult } from './config.js';
import { loadConfig } from './config.js';
import { resolveMainRepoRootStrict } from './park-marker.js';

/** The project-authorized portion of verified-progress extension policy. */
export type VerifiedRepairPolicy =
  | { readonly enabled: false }
  | { readonly enabled: true; readonly thresholdUsd?: number };

export interface VerifiedRepairPolicyDependencies {
  resolveMainRepoRootStrict?: (worktree: string) => Promise<string | null>;
  loadConfig?: (projectRoot: string) => Promise<ConfigResult>;
}

/**
 * Read extension authority from the main checkout only. This deliberately uses
 * the project-only loader so user defaults and linked-worktree config cannot
 * opt a feature into automatic repair.
 */
export async function resolveVerifiedRepairPolicyForWorktree(
  worktree: string,
  dependencies: VerifiedRepairPolicyDependencies = {},
): Promise<VerifiedRepairPolicy> {
  const mainRoot = await (dependencies.resolveMainRepoRootStrict ?? resolveMainRepoRootStrict)(worktree);
  if (mainRoot === null) return { enabled: false };

  const result = await (dependencies.loadConfig ?? loadConfig)(mainRoot);
  if (!result.ok || result.config.verified_repair_extension?.enabled !== true) return { enabled: false };

  const thresholdUsd = result.config.verified_repair_extension.threshold_usd;
  return thresholdUsd === undefined ? { enabled: true } : { enabled: true, thresholdUsd };
}
