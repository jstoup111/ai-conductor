/**
 * Pure description of the hook directory Git will use in one checkout.
 * Registration supplies the Git observations; this module deliberately never
 * reads configuration or the filesystem itself.
 */
export type RuntimeCommitGuardScope = 'inherited' | 'worktree';
export type RuntimeCommitGuardKind = 'ordinary' | 'prepared';

export interface RuntimeCommitGuardWorktree {
  readonly checkoutRoot: string;
  readonly gitDir: string;
}

/** Private installation data is the only authority for managed ownership. */
export interface OwnedRuntimeCommitGuardInstallation {
  readonly hooksPath: string;
  readonly kind: RuntimeCommitGuardKind;
  readonly originalHooksPath: string | null;
}

export interface RuntimeCommitGuardDestinationInput {
  readonly commonGitDir: string;
  readonly explicitScope: RuntimeCommitGuardScope;
  /** The effective core.hooksPath value; an empty value means Git's default. */
  readonly effectiveHooksPath: string;
  readonly ownedInstallation?: OwnedRuntimeCommitGuardInstallation;
  readonly worktree: RuntimeCommitGuardWorktree;
}

export interface RuntimeCommitGuardDestination {
  readonly kind: RuntimeCommitGuardKind;
  readonly scope: RuntimeCommitGuardScope;
  readonly hooksPath: string;
  /** The project-owned destination to delegate to, never rendered as shell. */
  readonly originalHooksPath: string | null;
}

export interface RuntimeCommitGuardActivation {
  /** Reverts only configuration values still pointing to this activation. */
  rollback(): Promise<void>;
  /** Releases exclusive activation ownership after registry publication. */
  release(): Promise<void>;
}

/**
 * Resolve Git's path values in the checkout where the hook is invoked.
 * core.hooksPath treats relative values as paths from that invocation context.
 */
function resolveGitPath(path: string, checkoutRoot: string): string {
  const candidate = path.startsWith('/') ? path : `${checkoutRoot}/${path}`;
  const segments: string[] = [];
  for (const segment of candidate.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0) segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return `/${segments.join('/')}`;
}

/**
 * Classify a destination without trusting its spelling. A directory merely
 * named git-hooks is ordinary until admission proves it is an owned asset.
 */
export function classifyRuntimeCommitGuardDestination(
  input: RuntimeCommitGuardDestinationInput,
): RuntimeCommitGuardDestination {
  const fallback = `${input.commonGitDir}/hooks`;
  const effective = resolveGitPath(input.effectiveHooksPath || fallback, input.worktree.checkoutRoot);
  const owned = input.ownedInstallation;
  const ownedPath = owned && resolveGitPath(owned.hooksPath, input.worktree.checkoutRoot);

  if (owned && ownedPath === effective) {
    if (owned.kind === 'prepared') {
      return { kind: 'prepared', scope: input.explicitScope, hooksPath: effective, originalHooksPath: null };
    }
    const original =
      owned.originalHooksPath === null ? null : resolveGitPath(owned.originalHooksPath, input.worktree.checkoutRoot);
    return {
      kind: 'ordinary',
      scope: input.explicitScope,
      hooksPath: original ?? effective,
      originalHooksPath: original,
    };
  }

  return { kind: 'ordinary', scope: input.explicitScope, hooksPath: effective, originalHooksPath: effective };
}
