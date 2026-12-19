import { AcceptedWideningDecisionStore } from './accepted-widenings.js';
import { resolveBuildReviewFeatureIdentity } from './build-review-effective.js';
import {
  isAcceptableOperatorRationale,
  resolveCliFeatureWorktree,
  resolveMachineOperatorIdentity,
} from './cli-operator-authority.js';

export interface PrdPolicyReviseCommand {
  readonly kind: 'prd-policy-revise';
  readonly feature: string;
  readonly decisionId: string;
  readonly revision: number;
  readonly authority: 'accept' | 'refuse';
  readonly rationale: string;
}

export function detectPrdPolicyReviseCommand(argv: readonly string[]): PrdPolicyReviseCommand | null {
  if (argv[2] !== 'prd-policy-revise') return null;
  const values = new Map<string, string>();
  for (let i = 3; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (
      !key ||
      value === undefined ||
      !['--feature', '--decision', '--revision', '--outcome', '--rationale'].includes(key) ||
      values.has(key)
    )
      return null;
    values.set(key, value);
  }
  const feature = values.get('--feature');
  const decisionId = values.get('--decision');
  const revision = Number(values.get('--revision'));
  const authority = values.get('--outcome');
  const rationale = values.get('--rationale');
  if (
    !feature ||
    feature.includes('/') ||
    !decisionId ||
    !Number.isInteger(revision) ||
    revision < 1 ||
    (authority !== 'accept' && authority !== 'refuse') ||
    !rationale ||
    !isAcceptableOperatorRationale(rationale)
  )
    return null;
  return { kind: 'prd-policy-revise', feature, decisionId, revision, authority, rationale };
}

export interface PrdPolicyReviseCliDeps {
  isInteractive?: () => boolean;
  resolveWorktree?: (feature: string) => Promise<string | undefined>;
  resolveOperator?: (cwd: string) => Promise<string | undefined>;
  resolveFeature?: (cwd: string) => ReturnType<typeof resolveBuildReviewFeatureIdentity>;
  print?: (message: string) => void;
}

/** Explicit operator supersession; it never depends on a HALT or starts a run. */
export async function dispatchPrdPolicyReviseCommand(
  command: PrdPolicyReviseCommand,
  deps: PrdPolicyReviseCliDeps = {},
): Promise<number> {
  const print = deps.print ?? console.error;
  if (!(deps.isInteractive ?? (() => process.stdin.isTTY))()) {
    print('prd-policy-revise requires an interactive operator.');
    return 2;
  }
  const worktree = await (deps.resolveWorktree ?? ((feature) => resolveCliFeatureWorktree(feature)))(command.feature);
  if (!worktree) {
    print(`Feature ${command.feature} is unavailable.`);
    return 2;
  }
  const operator = await (deps.resolveOperator ?? resolveMachineOperatorIdentity)(worktree);
  if (!operator) {
    print('Operator identity is unavailable.');
    return 2;
  }
  const feature = await (deps.resolveFeature ?? resolveBuildReviewFeatureIdentity)(worktree);
  if (!feature || feature.feature !== command.feature) {
    print('Decision history belongs to another feature.');
    return 2;
  }
  const store = new AcceptedWideningDecisionStore(worktree, {
    version: 1,
    repository: feature.repository,
    feature: feature.feature,
  });
  const read = await store.read();
  if (read.kind !== 'valid') {
    print('No readable policy decision history exists.');
    return 2;
  }
  const prior = read.state.decisions.find(
    (decision) => decision.id === command.decisionId && decision.revision === command.revision,
  );
  if (!prior) {
    print('Decision id and revision are stale or unavailable.');
    return 2;
  }
  if (prior.authority === command.authority) {
    print('Replacement outcome must reverse the active decision.');
    return 2;
  }
  const result = await store.append({
    criterion: prior.criterion,
    authority: command.authority,
    rationale: command.rationale,
    operator,
    ...(prior.originalSource ? { originalSource: prior.originalSource } : {}),
    ...(prior.originalCaseId ? { originalCaseId: prior.originalCaseId } : {}),
    // Automatic no-owner decisions are recorded without an offer entry, but a
    // human revision bound to an original source must name its offer. The
    // offer of an NC case is that case, so derive it from the binding.
    ...(prior.offerEntryId
      ? { offerEntryId: prior.offerEntryId }
      : prior.originalSource && prior.originalCaseId
        ? { offerEntryId: prior.originalCaseId }
        : {}),
    supersedes: { id: prior.id, revision: prior.revision },
  });
  if (!result.ok) {
    print(`Could not revise policy decision: ${result.reason}.`);
    return 2;
  }
  print(`Revised ${prior.id}@${prior.revision} as ${result.decision.id}@${result.decision.revision}.`);
  return 0;
}
