import type { ReplayPreservationGap } from './gate-verdicts.js';

export type ReplayGapGit = (args: string[]) => Promise<{ exitCode: number; stdout: string }>;

const BOOKKEEPING_PATH = '.docs/halted/';

/**
 * A replay lineage may cross only recorded engine bookkeeping commits.  The
 * commits are persisted rather than inferred later, so a missing replay hop
 * and a substituted commit have the same conservative outcome.
 */
export async function captureReplayPreservationGap(
  git: ReplayGapGit,
  from: string,
  to: string,
  reviewedInputs: readonly string[],
): Promise<ReplayPreservationGap | null> {
  if (from === to) return { from, to, commits: [] };
  if ((await git(['merge-base', '--is-ancestor', from, to])).exitCode !== 0) return null;
  const listed = await git(['rev-list', '--reverse', `${from}..${to}`]);
  if (listed.exitCode !== 0) return null;
  const commits = listed.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const commit of commits) {
    // `diff-tree` ordinarily suppresses a merge's diff entirely.  Compare a
    // merge against every parent so a foreign change that arrived through a
    // merge cannot masquerade as a bookkeeping-only replay interval.  This is
    // deliberately conservative: a path absent from either parent is still a
    // path the retained review did not prove safe to replay.
    const paths = await git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', commit]);
    if (
      paths.exitCode !== 0 ||
      paths.stdout
        .split('\n')
        .map((path) => path.trim())
        .filter(Boolean)
        .some((path) => !path.startsWith(BOOKKEEPING_PATH) || reviewedInputs.includes(path))
    )
      return null;
  }
  return { from, to, commits };
}

export async function validReplayPreservationGap(
  git: ReplayGapGit,
  gap: ReplayPreservationGap | undefined,
  from: string,
  to: string,
  reviewedInputs: readonly string[],
): Promise<boolean> {
  // Pre-gap authority predates the persisted hop inventory. It can prove
  // only the degenerate interval where its original verdict already names
  // the replay preimage; a non-empty interval still requires a recorded gap.
  if (gap === undefined) return from === to;
  if (gap.from !== from || gap.to !== to) return false;
  const expected = await captureReplayPreservationGap(git, from, to, reviewedInputs);
  return expected !== null && JSON.stringify(expected.commits) === JSON.stringify(gap.commits);
}
