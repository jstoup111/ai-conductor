import {
  loadTrustedComposerPolicyEvidence,
  readDirectPolicyArtifactApprovals,
  resolveTrustedPolicyEvidence,
  type ResolvedPolicyEvidence,
} from './prd-policy-evidence.js';
import { evaluatePolicyGrantValidity } from './prd-policy-validity.js';

/**
 * The git seam this module needs. Structural, so it stays out of the rebase
 * module's import graph; every engine git runner satisfies it.
 */
export type PolicyGitRunner = (args: string[]) => Promise<{ exitCode: number; stdout: string }>;

/** The local default branch: the origin default when known, else a conventional local name. */
export async function discoverLocalBaseBranch(git: PolicyGitRunner): Promise<string> {
  const originHead = await git(['symbolic-ref', 'refs/remotes/origin/HEAD']);
  const fromOrigin =
    originHead.exitCode === 0 ? /^refs\/remotes\/origin\/(.+)$/.exec(originHead.stdout.trim())?.[1] : undefined;
  if (fromOrigin) return fromOrigin;
  const current = (await git(['symbolic-ref', '--short', 'HEAD'])).stdout.trim();
  const branchesOut = await git(['branch', '--format=%(refname:short)']);
  const branches = branchesOut.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  for (const candidate of ['main', 'master', 'trunk']) {
    if (branches.includes(candidate) && candidate !== current) return candidate;
  }
  const other = branches.find((b) => b !== current);
  return other ?? 'main';
}

export interface CurrentPolicyAuthority {
  /** Evidence that is approved, unexpired, unwithdrawn and verifiable now. */
  readonly evidence: readonly ResolvedPolicyEvidence[];
  /** Presentation-only explanations for authority that was set aside. */
  readonly setAside: readonly string[];
  /**
   * Identity of every input the authority was derived from. Two resolutions
   * with equal fingerprints authorize exactly the same decisions.
   */
  readonly fingerprint: string;
}

/**
 * Resolve the policy authority that is valid for a feature right now.
 *
 * Every consumer that classifies a policy decision (the conductor's router,
 * the prd_audit completion predicate, gap classification) must use this same
 * resolution, or they disagree about whether a recorded decision still holds.
 * Authority comes only from history shared with the trusted default branch,
 * never from candidate bytes.
 */
export async function resolveCurrentPolicyAuthority(input: {
  readonly projectRoot: string;
  readonly repository: string;
  readonly feature: string;
  readonly git: PolicyGitRunner;
  readonly now: Date;
  readonly readDirectApprovals?: typeof readDirectPolicyArtifactApprovals;
}): Promise<CurrentPolicyAuthority> {
  const { git } = input;
  const directPolicyApprovals = await (input.readDirectApprovals ?? readDirectPolicyArtifactApprovals)(
    input.projectRoot,
  );
  const candidateResult = await git(['rev-parse', 'HEAD']);
  const candidate = candidateResult.exitCode === 0 ? candidateResult.stdout.trim() : '';
  // Composer authority must come from history shared with the trusted
  // default branch. A candidate cannot amend both terms and acceptance.
  const defaultBranch = await discoverLocalBaseBranch(git);
  const target =
    candidate && defaultBranch
      ? await git(['merge-base', candidate, defaultBranch]).then((result) =>
          result.exitCode === 0 ? result.stdout.trim() : '',
        )
      : '';
  const trustedGit = {
    read: async (revision: string, path: string) => {
      const result = await git(['show', `${revision}:${path}`]);
      return result.exitCode === 0 ? result.stdout : undefined;
    },
    isAncestor: async (ancestor: string, descendant: string) => {
      const result = await git(['merge-base', '--is-ancestor', ancestor, descendant]);
      return result.exitCode === 0;
    },
  };
  const composer = target
    ? await loadTrustedComposerPolicyEvidence({ feature: input.feature, targetRevision: target, git: trustedGit })
    : { approvals: [], sources: [] };
  const evidence = target
    ? await resolveTrustedPolicyEvidence({
        projectRoot: input.projectRoot,
        repository: input.repository,
        feature: input.feature,
        targetRevision: target,
        // Each source carries its own accepting operator.  A receipt for
        // one artifact cannot lend its actor to another source.
        actor: '',
        // A source is a baseline blob identified by its independently
        // approved receipt.  The empty selector asks the conservative
        // resolver for an explicit clause only; it never reads candidate
        // bytes as a fallback.
        sources: [
          ...directPolicyApprovals.map((approval) => ({
            sourceId: `${approval.path}@${approval.targetRevision}`,
            path: approval.path,
            revision: approval.targetRevision,
            subject: '',
            scope: 'prd-audit',
            actor: approval.operator,
          })),
          ...composer.sources,
        ],
        approvals: directPolicyApprovals,
        composerApprovals: composer.approvals,
        git: trustedGit,
      })
    : [];
  // An authority's lifetime is part of its authority, not a hint for the
  // evaluator.  There are no candidate-controlled completion witnesses at
  // this boundary, so a temporary grant with an unverified condition is
  // deliberately removed from automatic consideration.
  // Retire a grant only from independently trusted history.  Receipts for
  // the same artifact form a revision chain; an incomparable chain is not
  // authority.  A clause removed from the currently trusted artifact is
  // likewise withdrawn rather than allowed to live forever in a receipt.
  const setAside: string[] = [];
  const sourcePath = (sourceId: string) => sourceId.replace(/^(?:composer:)?(.+)@[^@]+$/, '$1');
  const current = (
    await Promise.all(
      evidence.map(async (item) => {
        const path = sourcePath(item.sourceId);
        const peers = evidence.filter((peer) => sourcePath(peer.sourceId) === path);
        const comparisons = await Promise.all(
          peers.map(async (peer) => ({
            peer,
            ancestor: peer.revision === item.revision || (await trustedGit.isAncestor(item.revision, peer.revision)),
            reverse: peer.revision === item.revision || (await trustedGit.isAncestor(peer.revision, item.revision)),
          })),
        );
        const historyVerified = comparisons.every((comparison) => comparison.ancestor || comparison.reverse);
        const successors = comparisons.filter(
          (comparison) => comparison.peer.revision !== item.revision && comparison.ancestor,
        );
        // The durable receipt ledger is append ordered; with comparability
        // established above its last descendant is the effective successor.
        const successor = successors.at(-1);
        const trustedContent = await trustedGit.read(target, path);
        // Withdrawal can only be disproved from the current trusted artifact.
        // A deleted or unreadable artifact leaves the grant unverifiable; it
        // never lets historical authority survive.
        if (trustedContent === undefined && !successor) {
          setAside.push(`Policy authority cannot be verified: current trusted ${path} is unavailable.`);
          return undefined;
        }
        const withdrawn = trustedContent !== undefined && !trustedContent.includes(item.passage);
        const validity = evaluatePolicyGrantValidity({
          revision: item.revision,
          now: input.now,
          expiresAt: item.expiresAt,
          endsWhenAll: item.endsWhenAll,
          unverifiableLifetime: item.unverifiableLifetime,
          approvalHistoryVerified: historyVerified,
          ...(successor ? { supersededBy: successor.peer.revision } : withdrawn ? { supersededBy: target } : {}),
        });
        if (validity.kind === 'valid') return item;
        setAside.push(
          validity.kind === 'unresolved'
            ? `Policy authority cannot be verified: ${validity.missing.join(', ')}.`
            : validity.kind === 'expired'
              ? `Policy authority is ${validity.reason}.`
              : `Policy authority was superseded by ${validity.revision}.`,
        );
        return undefined;
      }),
    )
  ).filter((item): item is ResolvedPolicyEvidence => item !== undefined);
  return {
    evidence: current,
    setAside,
    fingerprint: JSON.stringify({
      candidate,
      target,
      evidence: current.map((item) => [item.sourceId, item.revision, item.passage, item.scope]),
      setAside,
    }),
  };
}
