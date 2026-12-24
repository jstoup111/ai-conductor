import type { GitRunner } from './rebase.js';
import { resolveSelectionBase, type FullSuiteSelectionOptions } from './full-suite-verifier.js';

export interface BuildCommandScope {
  readonly base: string;
  readonly paths: readonly string[];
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
