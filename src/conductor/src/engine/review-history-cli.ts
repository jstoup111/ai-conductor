// review-history-cli.ts — `review-history restart`: the operator's only path to
// a fresh review after reviewer context was lost (adr-2026-12-19 D4).
//
// It never clears a halt, never touches enforcement records and never grants
// budget.  It records one gate-local, operator-attributed authorization that
// the next reviewer dispatch consumes exactly once.

import { access } from 'node:fs/promises';
import { join } from 'node:path';

import type { ReviewHistoryRestartDispatch } from '../types/cli.js';
import {
  isAcceptableOperatorRationale,
  resolveCliFeatureWorktree,
  resolveMachineOperatorIdentity,
} from './cli-operator-authority.js';
import { HALT_MARKER } from './halt-marker.js';
import { withKickbackLedgerLease } from './kickback-ledger.js';
import { resolveMainRepoRoot } from './park-marker.js';
import { authorizeReviewHistoryRestart } from './review-evidence.js';

export interface ReviewHistoryCliDeps {
  cwd?: string;
  isInteractive?: () => boolean;
  resolveOperator?: () => string | undefined | Promise<string | undefined>;
  print?: (message: string) => void;
  resolveMainRoot?: (cwd: string) => Promise<string>;
}

export async function dispatchReviewHistoryRestartCommand(
  command: ReviewHistoryRestartDispatch,
  deps: ReviewHistoryCliDeps = {},
): Promise<number> {
  const print = deps.print ?? console.log;
  const worktree = await resolveCliFeatureWorktree(command.feature, {
    cwd: deps.cwd,
    resolveMainRoot: deps.resolveMainRoot,
  });
  if (!worktree) {
    print(`review-history restart: feature '${command.feature}' is unavailable.`);
    return 1;
  }
  if (deps.isInteractive ? !deps.isInteractive() : !process.stdin.isTTY) {
    print('review-history restart: requires an interactive local operator terminal.');
    return 2;
  }
  const rationale = command.rationale?.trim();
  if (!isAcceptableOperatorRationale(command.rationale) || !rationale) {
    print('review-history restart: a non-empty rationale is required.');
    return 2;
  }
  // Dispatch exclusion: only a halted feature has no reviewer in flight.
  try {
    await access(join(worktree, HALT_MARKER));
  } catch {
    print(`review-history restart: feature '${command.feature}' is not halted; nothing to restart.`);
    return 1;
  }
  const root = await (deps.resolveMainRoot ?? resolveMainRepoRoot)(deps.cwd ?? process.cwd());
  const operator = deps.resolveOperator ? await deps.resolveOperator() : await resolveMachineOperatorIdentity(root);
  if (!operator?.trim()) {
    print('review-history restart: no approved operator identity is available.');
    return 1;
  }
  // Hold the enforcement writer's lease so the records verified here cannot
  // change between verification and the authorization's compare-and-swap.
  const result = await withKickbackLedgerLease(worktree, () =>
    authorizeReviewHistoryRestart(worktree, {
      slug: command.feature,
      gate: command.gate,
      fault: command.fault,
      actor: operator.trim(),
      rationale,
    }),
  );
  if (result.kind === 'refused') {
    print(`review-history restart: refused — ${result.reason}.`);
    for (const record of result.blocking) print(`  blocking: ${record}`);
    return 1;
  }
  // ai-conductor:session-command-context=operator-only
  print(
    `review-history restart: authorized a fresh ${command.gate} review at generation ${result.generation} ` +
      `for '${command.feature}'. Clear the halt to resume: ai-conductor halt clear --feature ${command.feature} --rationale "<reason>"`,
  );
  // /ai-conductor:session-command-context
  return 0;
}
