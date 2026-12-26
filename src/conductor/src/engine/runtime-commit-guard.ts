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

/**
 * `git config --get` distinguishes no value from an explicitly configured
 * empty value.  The latter disables ordinary hook discovery; it is not an
 * alias for Git's default hooks directory.
 */
export type RuntimeCommitGuardHooksPath =
  | { readonly kind: 'unset' }
  | {
      readonly kind: 'configured';
      /** Exact value Git will restore to the configuration file. */
      readonly value: string;
      /** `git config --type=path` rendering of value in the invoking environment. */
      readonly resolvedValue: string;
    };

/** Private installation data is the only authority for managed ownership. */
export interface OwnedRuntimeCommitGuardInstallation {
  readonly hooksPath: string;
  readonly kind: RuntimeCommitGuardKind;
  readonly originalHooksPath: string | null;
}

export interface RuntimeCommitGuardDestinationInput {
  readonly commonGitDir: string;
  readonly explicitScope: RuntimeCommitGuardScope;
  /** The configured value, preserving unset versus explicitly empty. */
  readonly hooksPath: RuntimeCommitGuardHooksPath;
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

function destinationForConfiguredHooksPath(
  hooksPath: Extract<RuntimeCommitGuardHooksPath, { kind: 'configured' }>,
  checkoutRoot: string,
): { hooksPath: string; delegate: string | null } {
  // Git accepts an empty path as a configured path. It does not fall back to
  // $GIT_DIR/hooks, so there is no project hook to delegate to.
  if (hooksPath.value === '') return { hooksPath: '', delegate: null };

  const resolved = resolveGitPath(hooksPath.resolvedValue, checkoutRoot);
  // A relative hooks path is resolved by Git in the hook's checkout. Keep its
  // spelling in the wrapper so one inherited configuration serves each linked
  // worktree's own relative hook directory. Tilde paths must use Git's already
  // expanded rendering because shell parameter expansion does not expand `~`.
  const delegate = hooksPath.value.startsWith('/') || hooksPath.value.startsWith('~') ? resolved : hooksPath.value;
  return { hooksPath: resolved, delegate };
}

/**
 * Classify a destination without trusting its spelling. A directory merely
 * named git-hooks is ordinary until admission proves it is an owned asset.
 */
export function classifyRuntimeCommitGuardDestination(
  input: RuntimeCommitGuardDestinationInput,
): RuntimeCommitGuardDestination {
  const fallback = `${input.commonGitDir}/hooks`;
  const configured =
    input.hooksPath.kind === 'unset'
      ? { hooksPath: resolveGitPath(fallback, input.worktree.checkoutRoot), delegate: fallback }
      : destinationForConfiguredHooksPath(input.hooksPath, input.worktree.checkoutRoot);
  const effective = configured.hooksPath;
  const owned = input.ownedInstallation;
  const ownedPath = owned && resolveGitPath(owned.hooksPath, input.worktree.checkoutRoot);

  if (owned && ownedPath === effective) {
    if (owned.kind === 'prepared') {
      return { kind: 'prepared', scope: input.explicitScope, hooksPath: effective, originalHooksPath: null };
    }
    const original = owned.originalHooksPath;
    return {
      kind: 'ordinary',
      scope: input.explicitScope,
      hooksPath: original === null ? '' : resolveGitPath(original, input.worktree.checkoutRoot),
      originalHooksPath: original,
    };
  }

  return { kind: 'ordinary', scope: input.explicitScope, hooksPath: effective, originalHooksPath: configured.delegate };
}
