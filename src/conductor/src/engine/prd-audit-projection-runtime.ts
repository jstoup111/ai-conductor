import {
  buildArtifactResolutionContext,
  resolveFeaturePlanPath,
  resolveFeaturePrdPaths,
} from './artifacts.js';
import { collectUnverifiedDoneWhenChecks } from './done-when-test-reference.js';
import {
  buildPrdAuditProjectionCore,
  type PrdAuditProjectionLimits,
  type PrdAuditProjectionResult,
} from './prd-audit-projection.js';
import { parsePlanTaskBodies, parsePlanTaskDoneWhen, parsePlanTaskStoryIds } from './plan-task-parse.js';
import { makeGitRunner, originDefaultBranch, resolveBase } from './rebase.js';

/**
 * Engine-wiring adapter for the otherwise dependency-inverted PRD-audit
 * projection core. Keep lifecycle and rebase imports here: verdict readers may
 * depend on the core without reaching back into their own completion layer.
 */
export function buildPrdAuditProjection(
  projectRoot: string,
  featureDesc?: string,
  limitOverrides: Partial<PrdAuditProjectionLimits> = {},
  dispatchingAttemptId?: string,
): Promise<PrdAuditProjectionResult> {
  return buildPrdAuditProjectionCore(
    projectRoot,
    featureDesc,
    limitOverrides,
    {
      buildArtifactResolutionContext,
      collectUnverifiedDoneWhenChecks,
      makeGitRunner,
      originDefaultBranch,
      parsePlanTaskBodies,
      parsePlanTaskDoneWhen,
      parsePlanTaskStoryIds,
      resolveBase,
      resolveFeaturePlanPath,
      resolveFeaturePrdPaths,
    },
    dispatchingAttemptId,
  );
}
