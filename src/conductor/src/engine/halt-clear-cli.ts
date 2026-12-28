import { access, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { execa } from 'execa';

import type { HaltClearDispatch } from '../types/cli.js';
import type { ConductorEvent } from '../types/events.js';
import type { StepName } from '../types/index.js';
import { ConductorEventEmitter } from './conductor-event-emitter.js';
import { AuditTrailWriter } from './audit-trail.js';
import { readConductStateOverlay } from './conduct-state-store.js';
import { listExistingChildren, pipelinePathFor, type ChildId } from './child-context.js';
import { resolveActiveChild } from './child-cursor.js';
import {
  isAcceptableOperatorRationale,
  resolveCliFeatureWorktree,
  resolveMachineOperatorIdentity,
} from './cli-operator-authority.js';
import { EventPersister } from './event-persister.js';
import { HALT_CLASS_MARKER, HALT_MARKER } from './halt-marker.js';
import { supersedeHaltRecord } from './halt-record.js';
import { resolveMainRepoRoot } from './park-marker.js';
import { RemediationCaseStore, readRemediationCaseStoreFeature } from './remediation-case-store.js';
import { haltNamesBuildReviewBatch } from './build-review-adjudication.js';
import {
  buildCommandGuardPath,
  inspectBuildCommandGuard,
  releaseBuildCommandGuard,
  type BuildCommandGuardRecord,
} from './build-command-guard.js';
import type { GitRunner } from './pr-labels.js';

/** Matches the editable decision block the next prd_audit lap harvests from HALT.cleared. */
const OVER_SCOPE_DECISIONS_FENCE = /```json\s+over-scope-decisions\s*\n[\s\S]*?\n```/i;
type HaltClearEvent = Extract<ConductorEvent, { type: 'halt_clear_authorized' }>;
const AUTHORIZATION_AUDIT_PATHS = new Set(['.pipeline/events.jsonl', '.pipeline/audit-trail/events.jsonl']);

function cleanExceptAuthorizationAudit(porcelain: string): boolean {
  return porcelain
    .split('\0')
    .filter(Boolean)
    .every((record) => AUTHORIZATION_AUDIT_PATHS.has(record.slice(3)));
}

export interface HaltClearCliDeps {
  cwd?: string;
  isInteractive?: () => boolean;
  resolveOperator?: () => string | undefined | Promise<string | undefined>;
  print?: (message: string) => void;
  resolveMainRoot?: (cwd: string) => Promise<string>;
  appendEvent?: (worktree: string, event: HaltClearEvent) => void | Promise<void>;
  supersedeRecord?: typeof supersedeHaltRecord;
  git?: GitRunner;
  isGuardOwnerStopped?: (record: BuildCommandGuardRecord) => boolean | Promise<boolean>;
}

async function defaultGuardOwnerStopped(record: BuildCommandGuardRecord): Promise<boolean> {
  if (!/^\d+$/.test(record.owner)) return false;
  try {
    process.kill(Number(record.owner), 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

async function haltClearGit(args: string[], opts: { cwd: string }): Promise<{ stdout: string; exitCode?: number }> {
  const result = await execa('git', args, { cwd: opts.cwd });
  return { stdout: result.stdout };
}

async function recoverBuildCommandGuard(
  worktree: string,
  child: number | undefined,
  deps: HaltClearCliDeps,
  probe: { readonly requireClean: boolean } = { requireClean: true },
): Promise<
  | { kind: 'none' }
  | { kind: 'ready'; path: string; record: BuildCommandGuardRecord }
  | { kind: 'refused'; reason: string }
> {
  const git = deps.git ?? haltClearGit;
  const path = await buildCommandGuardPath(worktree, git);
  if (!path) return { kind: 'refused', reason: 'command writer guard path is unavailable' };
  const inspection = await inspectBuildCommandGuard(path);
  if (inspection.kind === 'absent') return { kind: 'none' };
  if (inspection.kind !== 'retained') return { kind: 'refused', reason: `command writer guard is ${inspection.kind}` };
  const [branch, porcelain, stopped] = await Promise.all([
    git(['branch', '--show-current'], { cwd: worktree })
      .then((result) => result.stdout.trim())
      .catch(() => undefined),
    probe.requireClean
      ? git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: worktree })
          .then((result) => result.stdout)
          .catch(() => undefined)
      : Promise.resolve(''),
    Promise.resolve((deps.isGuardOwnerStopped ?? defaultGuardOwnerStopped)(inspection.record)).catch(() => false),
  ]);
  if (branch !== inspection.record.branch)
    return { kind: 'refused', reason: 'command writer guard branch does not match this worktree' };
  if (inspection.record.child !== child)
    return { kind: 'refused', reason: 'command writer guard child does not match this worktree' };
  if (!stopped)
    return { kind: 'refused', reason: 'command writer owner is still active or cannot be verified stopped' };
  if (porcelain === undefined || !cleanExceptAuthorizationAudit(porcelain))
    return { kind: 'refused', reason: 'worktree or index is not clean after command recovery' };
  return { kind: 'ready', path, record: inspection.record };
}

async function appendAuthorizationEvent(
  worktree: string,
  event: HaltClearEvent,
  appendEvent?: HaltClearCliDeps['appendEvent'],
): Promise<void> {
  const events = new ConductorEventEmitter();
  const persister = new EventPersister(join(worktree, '.pipeline', 'events.jsonl'), events);
  const audit = new AuditTrailWriter(worktree, { throwOnWriteFailure: true });
  persister.start();
  audit.subscribe(events);
  try {
    await appendEvent?.(worktree, event);
    await events.emitOrThrow(event);
  } finally {
    persister.stop();
  }
}

/**
 * A HALT is operator-facing prose, not an authority record.  The batch
 * identity comes only from the scoped durable pending batch whose store
 * feature and child agree with the feature being cleared; the live HALT must
 * then be the engine-rendered build_review stop naming exactly that batch.
 * Missing, unreadable, foreign, or unrelated state deliberately falls back to
 * the ordinary clear event shape.
 */
async function scopedPendingBuildReviewBatch(
  worktree: string,
  feature: string,
  child: ChildId | undefined,
  haltBody: string,
): Promise<{ readonly batchId: string; readonly batchChild?: ChildId } | undefined> {
  const scopes = child === undefined ? [undefined, ...(await listExistingChildren(worktree))] : [child];
  const matches = await Promise.all(
    scopes.map(async (scope) => {
      const identity = await readRemediationCaseStoreFeature(worktree, undefined, scope);
      if (!identity.ok || identity.feature === undefined || identity.feature.feature !== feature) return undefined;
      const store = new RemediationCaseStore(worktree, identity.feature, scope === undefined ? {} : { child: scope });
      const state = await store.read();
      const pending = state.ok && state.state.version === 'v4' ? state.state.pendingBuildReviewBatch : undefined;
      if (!pending || pending.feature !== feature || pending.child !== scope) return undefined;
      if (!haltNamesBuildReviewBatch(haltBody, pending.id, scope)) return undefined;
      return { batchId: pending.id, ...(scope === undefined ? {} : { batchChild: scope }) };
    }),
  );
  const batches = matches.filter((batch): batch is NonNullable<typeof batch> => batch !== undefined);
  // An unresolved flat/child ambiguity must never be guessed into a clearance.
  return batches.length === 1 ? batches[0] : undefined;
}

/** Clear a live halt after recording the operator's authorization on the event spine. */
export async function dispatchHaltClearCommand(
  command: HaltClearDispatch,
  deps: HaltClearCliDeps = {},
): Promise<number> {
  const print = deps.print ?? console.log;
  const root = await (deps.resolveMainRoot ?? resolveMainRepoRoot)(deps.cwd ?? process.cwd());
  const worktree = await resolveCliFeatureWorktree(command.feature, {
    cwd: deps.cwd,
    resolveMainRoot: deps.resolveMainRoot,
  });
  if (!worktree) {
    print(`halt clear: feature '${command.feature}' is unavailable.`);
    return 1;
  }
  if (deps.isInteractive ? !deps.isInteractive() : !process.stdin.isTTY) {
    print('halt clear: requires an interactive local operator terminal.');
    return 2;
  }
  const rationale = command.rationale?.trim();
  if (!isAcceptableOperatorRationale(command.rationale) || !rationale) {
    print('halt clear: invalid rationale.');
    return 2;
  }
  try {
    await access(join(worktree, HALT_MARKER));
  } catch {
    print(`halt clear: feature '${command.feature}' is not halted.`);
    return 1;
  }
  const haltClass =
    (await readFile(join(worktree, HALT_CLASS_MARKER), 'utf8').catch(() => 'unclassified')).trim() || 'unclassified';
  const operator = deps.resolveOperator ? await deps.resolveOperator() : await resolveMachineOperatorIdentity(root);
  if (!operator?.trim()) {
    print('halt clear: no approved operator identity is available.');
    return 1;
  }
  let step: StepName = 'build';
  let activeChild: ChildId | undefined;
  try {
    const cursor = await resolveActiveChild(worktree, command.feature);
    if (cursor.kind === 'active') {
      activeChild = cursor.child;
      const [overlay, childState] = await Promise.all([
        readConductStateOverlay(worktree, cursor.child),
        readFile(pipelinePathFor(worktree, 'conduct-state.json', cursor.child), 'utf8').then(
          (raw) => JSON.parse(raw) as { last_step?: StepName },
        ),
      ]);
      step = childState.last_step ?? (overlay.ok ? overlay.value.last_step : undefined) ?? step;
    } else {
      const flat = JSON.parse(await readFile(join(worktree, '.pipeline', 'conduct-state.json'), 'utf8')) as {
        last_step?: StepName;
      };
      step = flat.last_step ?? step;
    }
  } catch {
    // Halt clearing must not rewrite state merely to enrich an audit event.
  }
  const guardRecovery = await recoverBuildCommandGuard(worktree, activeChild, deps);
  if (guardRecovery.kind === 'refused') {
    print(`halt clear: refused — ${guardRecovery.reason}.`);
    return 1;
  }
  const haltBody = await readFile(join(worktree, HALT_MARKER), 'utf8').catch(() => '');
  const scopedBatch = await scopedPendingBuildReviewBatch(worktree, command.feature, activeChild, haltBody);
  const event: HaltClearEvent = {
    type: 'halt_clear_authorized',
    feature: command.feature,
    operator: operator.trim(),
    rationale,
    haltClass,
    step,
    ...(scopedBatch === undefined ? {} : scopedBatch),
  };
  try {
    await appendAuthorizationEvent(worktree, event, deps.appendEvent);
  } catch (error) {
    print(`halt clear: refused — ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (guardRecovery.kind === 'ready') {
    // Authorization can take long enough for a stopped writer to resume or
    // for cleanup to become dirty again. Re-read every recovery condition at
    // the exclusive-release boundary instead of treating the earlier probe as
    // permission to unlock the worktree indefinitely.
    const recheckedRecovery = await recoverBuildCommandGuard(worktree, activeChild, deps);
    if (
      recheckedRecovery.kind !== 'ready' ||
      recheckedRecovery.path !== guardRecovery.path ||
      JSON.stringify(recheckedRecovery.record) !== JSON.stringify(guardRecovery.record)
    ) {
      const reason =
        recheckedRecovery.kind === 'refused'
          ? recheckedRecovery.reason
          : 'command writer guard changed during authorization';
      print(`halt clear: refused — ${reason}.`);
      return 1;
    }
    const released = await releaseBuildCommandGuard(
      recheckedRecovery.path,
      recheckedRecovery.record.owner,
      recheckedRecovery.record,
    );
    if (released.kind !== 'absent') {
      print(`halt clear: refused — command writer guard could not be released (${released.kind}).`);
      return 1;
    }
  }
  // A refusal-rework halt at the lap cap is classed kickback-cap yet still
  // carries an editable decision block, so the body decides, not the class.
  const carriesDecisions = haltClass === 'over-scope' || OVER_SCOPE_DECISIONS_FENCE.test(haltBody);
  await unlink(join(worktree, HALT_CLASS_MARKER));
  if (carriesDecisions) {
    // The over-scope decision block is the carrier the next prd_audit lap
    // parses (adr-2026-08-24 D3); preserve it rather than discarding it.
    await rename(join(worktree, HALT_MARKER), join(worktree, '.pipeline', 'HALT.cleared'));
  } else {
    await unlink(join(worktree, HALT_MARKER));
  }
  const recordResult = await (deps.supersedeRecord ?? supersedeHaltRecord)(worktree, command.feature, 'operator');
  if (recordResult.kind !== 'written' && recordResult.kind !== 'noop') {
    const reason = 'reason' in recordResult ? recordResult.reason : 'record was not updated';
    print(`halt clear: warning — halt record ${recordResult.kind}: ${reason}`);
  }
  return 0;
}
