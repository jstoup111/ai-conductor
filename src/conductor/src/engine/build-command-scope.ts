import type { GitRunner } from './rebase.js';
import { resolveSelectionBase, type FullSuiteSelectionOptions } from './full-suite-verifier.js';

export interface BuildCommandScope {
  readonly base: string;
  readonly paths: readonly string[];
}

/** A command or static check must receive a fresh environment, never mutate its parent. */
export function buildCommandEnvironment(expectedBase?: string): NodeJS.ProcessEnv | undefined {
  return expectedBase === undefined ? undefined : { ...process.env, AI_CONDUCTOR_BUILD_BASE: expectedBase };
}

/** Keep every BUILD boundary's comparison rule identical. */
export function matchesBuildCommandBase(
  scope: BuildCommandScope | undefined,
  expectedBase: string | undefined,
): scope is BuildCommandScope {
  return scope !== undefined && (expectedBase === undefined || scope.base === expectedBase);
}

/** Freeze the regular tracked feature surface which a command may later edit. */
export async function resolveBuildCommandScope(
  git: GitRunner,
  options: FullSuiteSelectionOptions = {},
): Promise<BuildCommandScope | undefined> {
  const base = await resolveSelectionBase(git, options);
  if (!base) return undefined;
  const result = await git(['diff', '--name-only', '-z', '--diff-filter=ACMRT', base, 'HEAD']);
  if (result.exitCode !== 0) return undefined;
  const paths = result.stdout.split('\0').filter(Boolean);
  // An empty, resolved feature surface is meaningful: idempotent commands may
  // run, but any edit they produce is refused by command admission. `undefined`
  // is reserved for an indeterminate base or failed diff and must fail closed.
  return { base, paths };
}
