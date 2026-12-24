import { access, readdir, readFile, rename, rm, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  HALT_MARKER,
  HALT_CLASS_MARKER,
  PLAN_GAP_HALT_CLASS,
  STACK_TIP_DIVERGED_HALT_CLASS,
  reconcileInterruptedRebaseRecoveryHaltClaims,
  type HaltDisposition,
} from './halt-marker.js';
import {
  KICKBACK_CAP_HALT_CLASS,
  OVER_SCOPE_HALT_CLASS,
  RECOVERABLE_CAP_HALT_CLASS_BY_GATE,
} from './halt-classification.js';
import {
  makeGitRunner,
  rebaseStateActive,
  conflictedFiles,
  performRebase,
  runGatedRebaseResolution,
  applyRebaseVerdicts,
  emitGateInvalidationEvents,
  emitRebaseEvent,
  recordRebaseStepCompletion,
  writeHalt,
  writeRebaseOutcomeHalt,
  writeSealHalt,
  assertNeverRebaseOutcome,
  ProtectedArtifactSealRejection,
  type RebaseOutcome,
  type RebaseResolver,
  type GitRunner,
} from './rebase.js';
import { translateAfterRebase as defaultTranslateAfterRebase } from './rebase-translate.js';
import { hasDurableChildState, resolveActiveChild } from './child-cursor.js';
import type { FeatureDispatchLeaseAcquireResult } from './feature-dispatch-lease.js';
import { resolveExecutionChild } from './routing/execution-child.js';
import { listExistingChildren } from './child-context.js';
import { checkStepCompletion, resolveFeaturePlanPath } from './artifacts.js';
import { createFilesystemConductStateStore } from './filesystem-conduct-state-store.js';
import { applyRebaseTransition } from './rebase-transition.js';
import { runRestack } from './restack/restack-executor.js';
import { deferredLeafWork, routedRoundOpen } from './routing/round-admission.js';
import { emitRestackRefused } from './restack/restack-events.js';
import { publishedStackRefusal } from './stack-publication.js';
import { FullSuiteVerifier, type FullSuiteInspectionResult } from './full-suite-verifier.js';
import { verifyMergedPrShipment, type VerifiedMergedPrResult } from './merged-pr-guard.js';
import { readRebaseRecoveryAttempt, type RebaseRecoveryAttempt } from './rebase-recovery-attempt.js';
import { verifyCompletedReplay } from './rebase-replay.js';
import type { GhRunner } from './pr-labels.js';
import type { ConductorEventEmitter } from './conductor-event-emitter.js';
import type { ReviewCoverageBindingContext } from './gate-code-validity.js';
import { ALL_STEPS } from './steps.js';
import {
  consumeKickbackResumeAuthorization,
  isUnreadableKickbackGate,
  isUnreadableKickbackLedger,
  readKickbackLedger,
} from './kickback-ledger.js';

const WHOLE_FEATURE_KICKBACK_GATES = new Set(['prd_audit', 'architecture_review_as_built', 'manual_test']);

/** What an automatic path decided about one worktree's live halt classification. */
export interface HaltRetentionDecision {
  /** The class text actually observed; `unclassified` when the sidecar is absent. */
  haltClass: string;
  /** True when this halt must survive the automatic path that asked. */
  retained: boolean;
}

/**
 * The halt classes sealed Story 3 names: a halt carrying one of these, with no
 * operator resume authorization, is retained by EVERY automatic path.
 * Read the raw sidecar text so unknown classifications also fail closed,
 * alongside the daemon's recognized `HaltDisposition` values.
 */
export const RETAINED_HALT_CLASSES: ReadonlySet<string> = new Set([
  'needs-human',
  'rebase-recovery',
  PLAN_GAP_HALT_CLASS,
  STACK_TIP_DIVERGED_HALT_CLASS,
  OVER_SCOPE_HALT_CLASS,
  KICKBACK_CAP_HALT_CLASS,
]);

/**
 * Read-only daemon-side evaluation of an evidenced rebase halt.  This helper
 * deliberately never clears a marker or dispatches work: its caller owns the
 * later conditional admission transaction.  Consequently a repeated blocked
 * evaluation consumes no build attempts.
 */
export async function evaluateRebaseRecoveryHalt(opts: {
  worktreePath: string;
  feature: string;
  child?: number;
  git?: GitRunner;
}): Promise<
  | {
      kind: 'verified';
      replay: import('./rebase-replay.js').ReplayIdentity;
      expectedTree: string;
      proof: { attemptGeneration: string; completedHead: string };
    }
  | { kind: 'retained'; reason: string }
> {
  const attempt = await readRebaseRecoveryAttempt(opts.worktreePath, { readFile });
  if (!attempt) return { kind: 'retained', reason: 'rebase recovery attempt evidence is missing or invalid' };
  if (attempt.feature !== opts.feature)
    return { kind: 'retained', reason: 'rebase recovery attempt feature does not match the halted feature' };
  if (attempt.child !== opts.child)
    return { kind: 'retained', reason: 'rebase recovery attempt execution child does not match the halted feature' };

  const verified = await verifyCompletedReplay(
    opts.git ?? makeGitRunner(opts.worktreePath),
    opts.worktreePath,
    attempt,
    { access },
  );
  return verified.kind === 'accepted'
    ? {
        kind: 'verified',
        replay: verified.identity,
        expectedTree: verified.comparison.expectedTree,
        proof: { attemptGeneration: attempt.generation, completedHead: verified.identity.completedHead },
      }
    : { kind: 'retained', reason: verified.reason };
}

/**
 * Compare the live state immediately before recovery admission with the
 * verified snapshot.  The recovery owner calls this while holding the
 * feature's existing dispatch lease; it deliberately performs no mutation so
 * a park or replacement halt always wins the race.
 */
export function validateRebaseRecoveryAdmission(input: {
  expectedGeneration: string;
  liveAttempt: RebaseRecoveryAttempt | undefined;
  expectedHead: string;
  liveHead: string;
  expectedChild?: number;
  liveChild?: number;
  operatorParked: boolean;
  independentBlocker: boolean;
  liveHaltClass: string;
  liveHaltGeneration: string;
}): { kind: 'admitted' } | { kind: 'retained'; reason: string } {
  if (input.operatorParked) return { kind: 'retained', reason: 'feature is operator-parked' };
  if (input.independentBlocker) return { kind: 'retained', reason: 'an independent halt blocker is present' };
  if (input.liveHaltClass !== 'rebase-recovery')
    return { kind: 'retained', reason: 'rebase recovery halt was replaced' };
  if (input.liveHaltGeneration !== input.expectedGeneration) {
    return { kind: 'retained', reason: 'rebase recovery halt generation changed before admission' };
  }
  if (input.liveAttempt?.generation !== input.expectedGeneration) {
    return { kind: 'retained', reason: 'rebase recovery attempt changed before admission' };
  }
  if (input.liveHead !== input.expectedHead)
    return { kind: 'retained', reason: 'completed revision changed before admission' };
  if (input.liveChild !== input.expectedChild)
    return { kind: 'retained', reason: 'execution child changed before admission' };
  return { kind: 'admitted' };
}

/**
 * Serialize verified-rebase admission with every writer that can change a
 * feature's dispatch eligibility. Verification intentionally happens before
 * the lease; the complete identity is then re-read while the lease is held,
 * so an operator park, replacement halt, revision, or execution-child change
 * wins without being overwritten by a stale verifier.
 *
 * `admit` is deliberately the only mutator. The transition/clear owner wires
 * it later; this boundary owns the conditional admission, not dispatch.
 */
export interface VerifiedRebaseRecoveryAdmissionDeps {
  listHaltedWorktrees: () => Promise<string[]>;
  worktreePath: (slug: string) => string;
  readAttempt: (slug: string) => Promise<RebaseRecoveryAttempt | undefined>;
  verify: (
    slug: string,
    attempt: RebaseRecoveryAttempt,
    child: number | undefined,
  ) => Promise<
    | { kind: 'verified'; proof: { attemptGeneration: string; completedHead: string } }
    | { kind: 'retained'; reason: string }
  >;
  readHead: (slug: string) => Promise<string>;
  readExecutionChild: (slug: string) => Promise<number | undefined>;
  isOperatorParked: (slug: string) => Promise<boolean>;
  readHaltClass: (slug: string) => Promise<string>;
  readHaltGeneration: (slug: string) => Promise<string>;
  acquireFeatureDispatchLease: (slug: string) => Promise<FeatureDispatchLeaseAcquireResult>;
  /** Test and integration seam for a race between verification and admission. */
  beforeAdmission?: (slug: string) => Promise<void>;
  /** Scheduler's final eligibility check; false leaves the verified halt intact. */
  recheckScheduler: (slug: string) => Promise<boolean>;
  /** Runs while the feature lease is held after every identity check passed. */
  admit: (slug: string, proof: { attemptGeneration: string; completedHead: string }) => Promise<void>;
  log?: (message: string) => void;
}

export async function admitVerifiedRebaseRecoveries(deps: VerifiedRebaseRecoveryAdmissionDeps): Promise<string[]> {
  const admitted: string[] = [];
  for (const slug of await deps.listHaltedWorktrees()) {
    try {
      if (await deps.isOperatorParked(slug)) continue;
      if ((await deps.readHaltClass(slug)).trim() !== 'rebase-recovery') continue;

      const expected = await deps.readAttempt(slug);
      if (!expected) {
        deps.log?.(`verified-rebase ${slug}: retained — rebase recovery attempt evidence is missing or invalid`);
        continue;
      }
      const expectedHead = await deps.readHead(slug);
      const expectedChild = await deps.readExecutionChild(slug);
      const verification = await deps.verify(slug, expected, expectedChild);
      if (verification.kind !== 'verified') {
        deps.log?.(`verified-rebase ${slug}: retained — ${verification.reason}`);
        continue;
      }

      await deps.beforeAdmission?.(slug);
      const admitUnderLease = async (): Promise<boolean> => {
        const acquired = await deps.acquireFeatureDispatchLease(slug);
        if (acquired.kind !== 'acquired') {
          deps.log?.(`verified-rebase ${slug}: retained — feature dispatch lease unavailable`);
          return false;
        }
        try {
          const liveHaltClass = (await deps.readHaltClass(slug)).trim();
          const decision = validateRebaseRecoveryAdmission({
            expectedGeneration: verification.proof.attemptGeneration,
            liveAttempt: await deps.readAttempt(slug),
            expectedHead,
            liveHead: await deps.readHead(slug),
            expectedChild,
            liveChild: await deps.readExecutionChild(slug),
            operatorParked: await deps.isOperatorParked(slug),
            independentBlocker: liveHaltClass !== 'rebase-recovery',
            liveHaltClass,
            liveHaltGeneration: (await deps.readHaltGeneration(slug)).trim(),
          });
          if (decision.kind !== 'admitted') {
            deps.log?.(`verified-rebase ${slug}: retained — ${decision.reason}`);
            return false;
          }
          if (!(await deps.recheckScheduler(slug))) {
            deps.log?.(`verified-rebase ${slug}: retained — scheduler ownership changed before admission`);
            return false;
          }
          await deps.admit(slug, verification.proof);
          return true;
        } finally {
          const released = await acquired.lease.release();
          if (!released.ok)
            deps.log?.(`verified-rebase ${slug}: feature dispatch lease release failed (${released.message})`);
        }
      };
      // The dispatch lease covers execution ownership.  Do not share the
      // marker writers' process-local queue here: gate verification and the
      // transition may take arbitrarily long, while park/HALT publication must
      // remain available.  The admit closure takes the short cross-process
      // marker lock only for its final recheck, event publication, and clear.
      const admittedNow = await admitUnderLease();
      if (admittedNow) admitted.push(slug);
    } catch (error) {
      deps.log?.(`verified-rebase ${slug}: retained (${errMsg(error)})`);
    }
  }
  return admitted;
}

/**
 * The single retention decision every automatic path shares (sealed Story 3).
 *
 * `readHaltClass` yields the raw `.pipeline/HALT.class` text (or a
 * `HaltDisposition`, which is a subset of it). A class this daemon does not
 * recognize is retained — an unknown classification is never evidence that a
 * halt is safe to clear — and an unreadable sidecar fails closed the same way.
 *
 * `retainUnclassified` distinguishes an ABSENT sidecar. The base-advance sweep
 * has always retained one (its `unclassified` disposition) and its sealed
 * retention matrix depends on that, while the progress re-kick and episode-end
 * paths exist precisely to recover halts written without a class. Only that one
 * case differs; the named classes are decided here for all three.
 */
export async function resolveHaltRetention(
  readHaltClass: () => Promise<string>,
  options: { retainUnclassified?: boolean } = {},
): Promise<HaltRetentionDecision> {
  let raw: string;
  try {
    raw = (await readHaltClass()).trim();
  } catch {
    return { haltClass: 'unclassified', retained: true };
  }
  if (raw === '' || raw === 'unclassified') {
    return { haltClass: 'unclassified', retained: options.retainUnclassified === true };
  }
  if (RETAINED_HALT_CLASSES.has(raw)) return { haltClass: raw, retained: true };
  if (raw === 'mechanical' || raw === 'legacy') return { haltClass: raw, retained: false };
  // An unknown classification is never evidence that a halt is safe to clear.
  return { haltClass: raw, retained: true };
}

/** Raw `.pipeline/HALT.class` text for a worktree, or '' when absent. */
export async function readRawHaltClass(worktreePath: string): Promise<string> {
  try {
    return await readFile(join(worktreePath, HALT_CLASS_MARKER), 'utf-8');
  } catch {
    return '';
  }
}

/** Identity embedded in cap HALT bodies, binding authorization to that marker. */
export async function readKickbackHaltGeneration(worktreePath: string): Promise<string> {
  try {
    const body = await readFile(join(worktreePath, HALT_MARKER), 'utf-8');
    return /^Kickback halt generation: ([^\s]+)$/m.exec(body)?.[1] ?? '';
  } catch {
    return '';
  }
}

/**
 * Episode-end recovery (Task 20): clear exactly the halts an outage episode
 * caused. Operator intent wins first, then the shared retention predicate — an
 * episode that happened to coincide with a human halt must not clear it.
 */
export async function recoverEpisodeHalts(deps: {
  stampedHalts: () => Promise<string[]>;
  isOperatorParked?: (slug: string) => Promise<boolean>;
  /** Raw `.pipeline/HALT.class` text for the slug (see `readRawHaltClass`). */
  readHaltClass: (slug: string) => Promise<string>;
  clearMarker: (slug: string) => Promise<void>;
  log?: (message: string) => void;
}): Promise<string[]> {
  const cleared: string[] = [];
  for (const slug of await deps.stampedHalts()) {
    // Operator intent outranks automatic recovery (same rule as rekickSweep).
    if (deps.isOperatorParked && (await deps.isOperatorParked(slug))) {
      deps.log?.(`episode-end sweep: ${slug} operator-parked — left for a human`);
      continue;
    }
    const decision = await resolveHaltRetention(() => deps.readHaltClass(slug));
    if (decision.retained) {
      deps.log?.(`episode-end sweep: ${slug} retained — halt disposition ${decision.haltClass}`);
      continue;
    }
    await deps.clearMarker(slug);
    deps.log?.(`episode-end sweep: re-kicked ${slug} (episode-caused HALT cleared)`);
    cleared.push(slug);
  }
  return cleared;
}

/** How a halt-for-resume clear ended: fully repaired, or left partially repaired. */
export type ResumeHaltClearResult = 'confirmed' | 'partial';

export interface ClearHaltForResumeDeps {
  worktreePath: string;
  slug: string;
  /** Marker + class sidecar + REKICK sentinel (`clearMarker`). */
  clearMarker: (worktreePath: string) => Promise<void>;
  /** The feature's recorded PR, when it has one. */
  resolvePrUrl?: (slug: string) => Promise<string | undefined>;
  /** `cleanupHaltPresentation` for that PR. */
  cleanupPresentation?: (prUrl: string) => Promise<ResumeHaltClearResult>;
  /** Supersede the committed halt record (`.docs/halted/<slug>.md`). */
  resolveCommittedRecord?: (worktreePath: string, slug: string) => Promise<unknown>;
  log?: (message: string) => void;
}

/**
 * Clear one halt as a single operation (adr-2026-08-09: marker and label are
 * atomic; adr-2026-08-29 D6: the canonical marker/presentation lifecycle and
 * committed-record resolution).
 *
 * Presentation repair runs BEFORE the marker is removed. The sealed negative
 * path requires that a `partial` clear leaves the feature halted with its
 * authorization unconsumed; repairing first is the only ordering under which
 * "stays halted" is literally true rather than a marker already deleted.
 */
export async function clearHaltForResume(deps: ClearHaltForResumeDeps): Promise<ResumeHaltClearResult> {
  const prUrl = await deps.resolvePrUrl?.(deps.slug);
  if (prUrl && deps.cleanupPresentation) {
    const presentation = await deps.cleanupPresentation(prUrl);
    if (presentation === 'partial') {
      deps.log?.(`kickback-budget ${deps.slug}: presentation repair partial — halt retained`);
      return 'partial';
    }
  }
  try {
    const record = await deps.resolveCommittedRecord?.(deps.worktreePath, deps.slug);
    if (typeof record === 'object' && record !== null && 'kind' in record && record.kind === 'failed') {
      const reason = 'reason' in record && typeof record.reason === 'string' ? record.reason : 'unknown reason';
      deps.log?.(`kickback-budget ${deps.slug}: halt record not superseded (${reason}) — halt retained`);
      return 'partial';
    }
  } catch (error) {
    deps.log?.(`kickback-budget ${deps.slug}: halt record not superseded (${errMsg(error)})`);
    return 'partial';
  }
  await deps.clearMarker(deps.worktreePath);
  return 'confirmed';
}

export interface ConsumeResumeAuthorizationsDeps {
  listHaltedWorktrees: () => Promise<string[]>;
  worktreePath: (slug: string) => string;
  /** Resolve the halted region whose ledger owns a child-scoped authorization. */
  resolveActiveChild?: typeof resolveActiveChild;
  isOperatorParked: (slug: string) => Promise<boolean>;
  /**
   * True when the slug's work already shipped. A processed feature has nothing
   * to resume, so its authorization is never consumed (same precedence the
   * base-advance sweep gives `isProcessed`). Throwing is treated as
   * NOT processed, matching that sweep's fail-open read.
   */
  isProcessed?: (slug: string) => Promise<boolean>;
  /** Raw `.pipeline/HALT.class` text for the live halt, or '' when absent. */
  readLiveHaltClass: (slug: string) => Promise<string>;
  /** Generation embedded in the live cap marker, or '' when absent. */
  readLiveHaltGeneration: (slug: string) => Promise<string>;
  /** Clear the halt as one operation; `partial` retains it. */
  clearHalt: (slug: string) => Promise<ResumeHaltClearResult>;
  emit?: (slug: string, event: { type: 'halt_cleared'; cause: 'kickback-budget' }) => void | Promise<void>;
  log?: (message: string) => void;
}

/**
 * Consume one-shot operator authorizations at the daemon's halted-feature
 * boundary (adr-2026-08-29 successor D3). This sweep never dispatches:
 * `pickEligible`/`isHalted` remain the sole dispatch authority.
 *
 * Order is load-bearing. Park and processed checks come first, then the live
 * halt must still be the cap halt the authorization was bound to, then the
 * atomic clear, and only a CONFIRMED clear consumes the authorization.
 */
export async function consumeResumeAuthorizations(deps: ConsumeResumeAuthorizationsDeps): Promise<string[]> {
  const cleared: string[] = [];
  for (const slug of await deps.listHaltedWorktrees()) {
    try {
      if (await deps.isOperatorParked(slug)) continue;
      if (deps.isProcessed) {
        let processed = false;
        try {
          processed = await deps.isProcessed(slug);
        } catch (error) {
          deps.log?.(`kickback-budget ${slug}: isProcessed check FAILED (${errMsg(error)}); treating as unprocessed`);
        }
        if (processed) {
          deps.log?.(`kickback-budget ${slug}: already shipped — authorization left unconsumed`);
          continue;
        }
      }
      const path = deps.worktreePath(slug);
      const children = await listExistingChildren(path);
      const activeChild =
        children.length === 0
          ? undefined
          : await (async () => {
              const activeChild = await (deps.resolveActiveChild ?? resolveActiveChild)(path, slug);
              if (activeChild.kind !== 'active' && activeChild.kind !== 'repair-pending') {
                throw new Error(`active child cursor is ${activeChild.kind}`);
              }
              return activeChild;
            })();
      const flatLedger = await readKickbackLedger(path);
      const execution = activeChild === undefined ? undefined : resolveExecutionChild(activeChild, slug);
      const executionChild = execution !== undefined && 'target' in execution ? execution.target.child : undefined;
      // A restack cap belongs to the cursor range (normally the leaf), even
      // while a routed host temporarily owns the BUILD region.
      const cursorChild = activeChild === undefined ? undefined : activeChild.child;
      const executionLedger =
        executionChild === undefined ? flatLedger : await readKickbackLedger(path, executionChild);
      const cursorLedger =
        cursorChild === undefined || cursorChild === executionChild
          ? executionLedger
          : await readKickbackLedger(path, cursorChild);
      const haltGeneration = (await deps.readLiveHaltGeneration(slug)).trim();
      const liveGate = [flatLedger, executionLedger, cursorLedger]
        .flatMap((ledger) => Object.entries(ledger.gates))
        .find(([, entry]) => entry.capEvidence?.haltGeneration === haltGeneration)?.[0];
      const ledger =
        liveGate === 'restack'
          ? cursorLedger
          : liveGate !== undefined && !WHOLE_FEATURE_KICKBACK_GATES.has(liveGate)
            ? executionLedger
            : flatLedger;
      const ledgerChild =
        liveGate === 'restack'
          ? cursorChild
          : liveGate !== undefined && !WHOLE_FEATURE_KICKBACK_GATES.has(liveGate)
            ? executionChild
            : undefined;
      if (isUnreadableKickbackLedger(ledger)) {
        throw new Error('kickback ledger is unreadable');
      }
      // adr-2026-08-31 decision 3: a malformed sibling gate never invalidates a
      // healthy gate's authorization, but its own gate is never honored.
      const candidates = Object.entries(ledger.gates).filter(
        ([gate, entry]) =>
          !isUnreadableKickbackGate(ledger, gate) &&
          entry.capEvidence &&
          entry.resumeAuthorization &&
          !entry.resumeAuthorization.consumed &&
          entry.capEvidence.gate === gate &&
          entry.capEvidence.haltGeneration === entry.resumeAuthorization.haltGeneration,
      );
      if (candidates.length === 0) continue;
      // The live halt must still be THIS gate's cap halt. Without this an
      // authorization raised against a cap halt would clear whatever unrelated
      // halt happened to replace it (D6: "no unrelated halt is cleared").
      const liveHaltClass = (await deps.readLiveHaltClass(slug)).trim();
      const liveGeneration = (await deps.readLiveHaltGeneration(slug)).trim();
      const match = candidates.find(([, entry]) => entry.capEvidence!.haltGeneration === liveGeneration);
      for (const [candidateGate, candidateEntry] of candidates) {
        if (candidateEntry === match?.[1]) continue;
        deps.log?.(
          `kickback-budget ${slug}: ${candidateGate} authorization is stale — ` +
            `bound to generation ${candidateEntry.capEvidence!.haltGeneration} rather than live generation ${liveGeneration || 'absent'}; was not consumed`,
        );
      }
      if (!match) {
        deps.log?.(`kickback-budget ${slug}: retained — live halt generation does not match authorization`);
        continue;
      }
      const [gate, entry] = match;
      const expected = RECOVERABLE_CAP_HALT_CLASS_BY_GATE[gate];
      if (expected === undefined || liveHaltClass !== expected) {
        deps.log?.(
          `kickback-budget ${slug}: retained — live halt class '${liveHaltClass || 'absent'}' ` +
            `is not ${gate}'s recoverable cap halt`,
        );
        continue;
      }
      // Repair-then-clear, then consume. A `partial` clear leaves the halt and
      // the authorization exactly as they were, so the next iteration retries.
      if ((await deps.clearHalt(slug)) === 'partial') continue;
      if (await consumeKickbackResumeAuthorization(path, gate, entry.resumeAuthorization!.adjustmentId, ledgerChild)) {
        await deps.emit?.(slug, { type: 'halt_cleared', cause: 'kickback-budget' });
        cleared.push(slug);
      }
    } catch (error) {
      deps.log?.(`kickback-budget ${slug}: retained (${errMsg(error)})`);
    }
  }
  return cleared;
}

// ── Main-advance re-kick sweep (ADR-013 / FR-7, FR-9, FR-12) ──────────────────
//
// On a genuine base-SHA advance the daemon re-kicks every halted feature. The
// sweep ONLY clears the marker — it issues no direct dispatch (FR-8); PR #109's
// discovery un-park path re-dispatches the cleared feature on the next poll.
//
// For each live-HALT worktree the sweep: (FR-9) skips if already re-kicked at
// this SHA → logs the reason → if a 9.0 rebase is paused, `git rebase --abort`
// (best-effort; a FAILED abort leaves the marker INTACT, no half-clear) →
// renames `.pipeline/HALT`→`.pipeline/HALT.cleared` (reason preserved) → removes
// `.pipeline/HALT` → writes a `.pipeline/REKICK` sentinel (FR-12) → records the
// triggering SHA as that feature's last-rekick SHA.
//
// The pure `rekickSweep` takes injected primitives so it is unit-testable
// without git/network/worktree. The real fs/git impls below are wired by the
// CLI.

// Re-exported for existing importers (the marker's canonical home is halt-marker.ts).
export { HALT_MARKER };
export const HALT_CLEARED_MARKER = '.pipeline/HALT.cleared';
export const REKICK_SENTINEL = '.pipeline/REKICK';

export interface RekickSweepDeps {
  /** Slugs whose worktree currently carries a live `.pipeline/HALT` marker. */
  listHaltedWorktrees: () => Promise<string[]>;
  /** First line / summary of a worktree's HALT reason (for logging). */
  readHaltReason: (slug: string) => Promise<string>;
  /** True when the worktree has a 9.0 rebase paused mid-flight. */
  hasRebaseInProgress: (slug: string) => Promise<boolean>;
  /** `git rebase --abort` in the worktree. MUST throw on failure (→ marker kept). */
  abortRebase: (slug: string) => Promise<void>;
  /** Reset unmerged paths left with no rebase in progress; returns them. MUST throw on failure. */
  clearOrphanedUnmergedIndex?: (slug: string) => Promise<string[]>;
  /** Preserve reason → remove HALT → drop the REKICK sentinel. */
  clearMarker: (slug: string) => Promise<void>;
  /**
   * Per-feature last-rekick SHA guard (FR-9), owned by the orchestrator so it
   * persists across the startup + live sweeps of one run. A feature already
   * re-kicked at SHA `X` is not re-kicked again at `X`.
   */
  lastRekickSha: Map<string, string>;
  /**
   * Persist a successful re-kick's triggering SHA. Absent → behavior is
   * unchanged (backward-compatible); a write failure is logged and does not
   * stop the rest of the sweep.
   */
  markRekicked?: (slug: string, sha: string) => Promise<void>;
  log?: (msg: string) => void;
  /**
   * True when a slug's spec/implementation has already shipped (content-aware
   * dedup). A processed slug skips the abort/clear/re-park cycle entirely —
   * there is nothing left to re-kick. Absent → behavior is unchanged
   * (backward-compatible). Throws → treated as NOT processed (fail-open).
   */
  isProcessed?: (slug: string) => Promise<boolean>;
  /** Warn-once: has the "already shipped" skip already been logged for this slug? */
  hasWarned?: (slug: string) => Promise<boolean>;
  /** Warn-once: record that the "already shipped" skip was logged for this slug. */
  markWarned?: (slug: string) => Promise<void>;
  /**
   * True when a slug's worktree carries an operator-placed park marker. Checked
   * FIRST in the per-slug loop, ahead of `isProcessed` and the SHA guard: a
   * human-placed halt must survive re-kick sweeps unconditionally. Absent →
   * behavior is unchanged (backward-compatible).
   */
  isOperatorParked?: (slug: string) => Promise<boolean>;
  /**
   * Classify a slug's live HALT via `.pipeline/HALT.class`. `needs-human` and
   * `unclassified` halts are skipped (never cleared).
   * Checked AFTER isOperatorParked/isProcessed, BEFORE the FR-9 SHA guard, so
   * retained halts are skipped on every sweep, not just once per SHA.
   * Absent, or resolving to `mechanical`/`legacy` → behavior unchanged (falls
   * through to the existing FR-9 guard and canonical clear path).
   */
  readHaltClass?: (slug: string) => Promise<HaltDisposition>;
  /**
   * Dispatcher-owned active-work predicate. A base advance may re-kick halted
   * worktrees beside active executors, but it must never touch an in-flight
   * slug's rebase or HALT marker.
   */
  isFeatureInFlight?: (slug: string) => boolean;
  /** Whether this slug owns durable stacked-child state and needs a lease. */
  hasDurableChildState?: (slug: string) => Promise<boolean | 'git-error'>;
  /** Root-bound lease acquisition supplied by the daemon composition root. */
  acquireFeatureDispatchLease?: (slug: string) => Promise<FeatureDispatchLeaseAcquireResult>;
}

export interface RekickSweepResult {
  cleared: string[];
  skipped: string[];
}

// Warn-once fallback for the "already shipped" skip when the optional
// `hasWarned`/`markWarned` deps are absent: state is scoped to the deps
// OBJECT (one per daemon run in daemon-cli.ts), so the skip is logged once
// per run rather than on every base advance, without requiring durable
// markers. Injected fns take precedence and make the warn durable.
const warnedShippedByDeps = new WeakMap<RekickSweepDeps, Set<string>>();

/**
 * Re-kick every live-HALT worktree at base SHA `sha`. Returns the slugs cleared
 * and the slugs skipped (FR-9 already-rekicked, failed abort, or a clear error).
 * Never throws: a per-worktree failure is logged and isolated; the sweep
 * continues with the rest (FR-7 / FR-10).
 */
export async function rekickSweep(deps: RekickSweepDeps, sha: string): Promise<RekickSweepResult> {
  const log = deps.log ?? (() => {});
  const cleared: string[] = [];
  const skipped: string[] = [];

  let slugs: string[];
  try {
    slugs = await deps.listHaltedWorktrees();
  } catch (err) {
    log(`re-kick: could not list halted worktrees (${errMsg(err)}); skipping sweep`);
    return { cleared, skipped };
  }

  for (const slug of slugs) {
    if (deps.isFeatureInFlight?.(slug)) {
      skipped.push(slug);
      log(`re-kick ${slug}: skipped — in-flight`);
      continue;
    }

    // Operator-park: a human-placed halt must survive re-kick unconditionally.
    // Checked FIRST — ahead of isProcessed and the SHA guard — so a parked
    // worktree is never touched (no abort/clear/sentinel/lastRekickSha).
    if (deps.isOperatorParked) {
      try {
        if (await deps.isOperatorParked(slug)) {
          skipped.push(slug);
          log(`re-kick ${slug}: skipped — operator-parked`);
          continue;
        }
      } catch (err) {
        skipped.push(slug);
        log(`re-kick ${slug}: operator-park check anomaly — FAILED (${errMsg(err)}); skipped`);
        continue;
      }
    }

    // Content-aware shipped-work dedup: a processed slug's spec/implementation
    // already merged — skip the abort/clear/re-park cycle entirely. Fail-open:
    // an isProcessed error is treated as NOT processed so the sweep proceeds
    // as if dedup were absent.
    if (deps.isProcessed) {
      let processed = false;
      try {
        processed = await deps.isProcessed(slug);
      } catch (err) {
        log(`re-kick ${slug}: isProcessed check FAILED (${errMsg(err)}); treating as unprocessed`);
        processed = false;
      }
      if (processed) {
        skipped.push(slug);
        let fallback = warnedShippedByDeps.get(deps);
        if (!fallback) {
          fallback = new Set();
          warnedShippedByDeps.set(deps, fallback);
        }
        const alreadyWarned = deps.hasWarned ? await deps.hasWarned(slug) : fallback.has(slug);
        if (!alreadyWarned) {
          log(`re-kick ${slug}: skipping re-kick: ${slug} already shipped`);
          if (deps.markWarned) await deps.markWarned(slug);
          else fallback.add(slug);
        }
        continue;
      }
    }

    // Retained dispositions skip on EVERY sweep (not bounded by SHA) — never
    // abort/clear/sentinel/lastRekickSha. The resolved retryable disposition
    // is reused below so mechanical/legacy clear-path logs are observable.
    let haltClass: HaltDisposition | undefined;
    if (deps.readHaltClass) {
      const readHaltClass = deps.readHaltClass;
      // The base-advance sweep retains an absent class sidecar too; its sealed
      // retention matrix (Task 6) depends on that and is unchanged here.
      const decision = await resolveHaltRetention(() => readHaltClass(slug), { retainUnclassified: true });
      haltClass = decision.haltClass as HaltDisposition;
      if (decision.retained) {
        skipped.push(slug);
        let classReason = 'unknown';
        try {
          classReason = await deps.readHaltReason(slug);
        } catch {
          /* best-effort */
        }
        log(`re-kick ${slug}: skipped — halt disposition ${haltClass} (${classReason})`);
        continue;
      }
    }

    // FR-9: bounded — already re-kicked at this SHA → leave parked.
    if (deps.lastRekickSha.get(slug) === sha) {
      skipped.push(slug);
      continue;
    }

    // A stacked feature's re-kick mutates one shared history. Claim its
    // durable root lease before touching either a paused rebase or its HALT
    // marker, then re-check the operator's intent in the acquisition window.
    let dispatchLease: Extract<FeatureDispatchLeaseAcquireResult, { kind: 'acquired' }>['lease'] | undefined;
    if (deps.hasDurableChildState && (await deps.hasDurableChildState(slug)) === true) {
      const leaseResult = deps.acquireFeatureDispatchLease ? await deps.acquireFeatureDispatchLease(slug) : undefined;
      if (!leaseResult || leaseResult.kind !== 'acquired') {
        skipped.push(slug);
        if (leaseResult?.kind === 'live-owner') {
          log(
            `re-kick ${slug}: skipped — feature-lease-held ` +
              `(${leaseResult.owner.purpose}, pid ${leaseResult.owner.pid})`,
          );
        } else {
          log(`re-kick ${slug}: skipped — feature-lease-held`);
        }
        continue;
      }
      dispatchLease = leaseResult.lease;
      if (deps.isOperatorParked) {
        try {
          if (await deps.isOperatorParked(slug)) {
            skipped.push(slug);
            log(`re-kick ${slug}: skipped — parked-after-lease`);
            await dispatchLease.release();
            continue;
          }
        } catch (err) {
          skipped.push(slug);
          log(`re-kick ${slug}: operator-park check anomaly — FAILED (${errMsg(err)}); skipped`);
          await dispatchLease.release();
          continue;
        }
      }
    }

    let reason = 'unknown';
    try {
      reason = await deps.readHaltReason(slug);
    } catch {
      /* best-effort: a missing reason is logged as unknown */
    }
    log(
      `re-kick ${slug} @ ${sha.slice(0, 12)} — ${reason}` +
        (haltClass !== undefined ? ` (halt class: ${haltClass})` : ''),
    );

    try {
      // FR-7b: abort a paused rebase BEFORE clearing. A failed abort leaves the
      // marker intact (no half-clear of a corrupt rebase state) and skips it.
      let op = 'rebase --abort';
      try {
        if (await deps.hasRebaseInProgress(slug)) {
          await deps.abortRebase(slug);
          log(`re-kick ${slug}: aborted in-progress rebase before clearing`);
        } else {
          op = 'unmerged-index reset';
          const paths = (await deps.clearOrphanedUnmergedIndex?.(slug)) ?? [];
          if (paths.length > 0) log(`re-kick ${slug}: cleared orphaned unmerged index (${paths.join(', ')})`);
        }
      } catch (err) {
        log(`re-kick ${slug}: ${op} FAILED (${errMsg(err)}); leaving marker intact`);
        skipped.push(slug);
        continue;
      }

      try {
        await deps.clearMarker(slug);
      } catch (err) {
        log(`re-kick ${slug}: clear failed (${errMsg(err)}); skipped`);
        skipped.push(slug);
        continue;
      }

      deps.lastRekickSha.set(slug, sha);
      if (deps.markRekicked) {
        try {
          await deps.markRekicked(slug, sha);
        } catch (err) {
          log(`re-kick ${slug}: durable record anomaly — FAILED (${errMsg(err)})`);
        }
      }
      cleared.push(slug);
    } finally {
      if (dispatchLease) {
        const released = await dispatchLease.release();
        if (!released.ok) log(`re-kick ${slug}: feature dispatch lease release failed (${released.message})`);
      }
    }
  }

  return { cleared, skipped };
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ── Real fs/git primitives (wired by daemon-cli.ts) ──────────────────────────

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Slugs under `worktreeBase` whose worktree carries a live `.pipeline/HALT`. */
export async function listHaltedWorktrees(worktreeBase: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(worktreeBase, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const worktreePath = join(worktreeBase, e.name);
    // A crashed conditional clear can have moved a replacement HALT under a
    // discoverable claim. Reconcile before this canonical-marker inventory so
    // no dispatch decision can miss that blocker.
    await reconcileInterruptedRebaseRecoveryHaltClaims(worktreePath);
    if (await exists(join(worktreePath, HALT_MARKER))) out.push(e.name);
  }
  return out;
}

/** First non-empty line of a worktree's HALT marker, or `unknown`. */
export async function readHaltReason(worktreeBase: string, slug: string): Promise<string> {
  try {
    const content = await readFile(join(worktreeBase, slug, HALT_MARKER), 'utf-8');
    for (const line of content.split('\n')) {
      const t = line.trim();
      if (t.length > 0) return t;
    }
  } catch {
    /* unreadable → unknown */
  }
  return 'unknown';
}

/**
 * True when the worktree has a 9.0 rebase paused mid-flight. Reuses
 * `rebaseStateActive`, which resolves the worktree's gitdir via
 * `git rev-parse --git-path` (a linked worktree's `.git` is a file).
 */
export async function hasRebaseInProgress(worktreePath: string): Promise<boolean> {
  return rebaseStateActive(makeGitRunner(worktreePath), worktreePath);
}

/** `git rebase --abort` in the worktree; throws on a non-zero exit (FR-7b). */
export async function abortRebase(worktreePath: string): Promise<void> {
  const git = makeGitRunner(worktreePath);
  const r = await git(['rebase', '--abort']);
  if (r.exitCode !== 0) {
    throw new Error(r.stderr.trim() || `git rebase --abort exited ${r.exitCode}`);
  }
}

/**
 * Unmerged index entries with no rebase state (e.g. a rebase that succeeded but
 * whose autostash pop conflicted): `git reset --merge` them away and return the
 * paths. Returns `[]` when the index is clean; throws on a failed reset (#3783).
 */
export async function clearOrphanedUnmergedIndex(worktreePath: string): Promise<string[]> {
  const git = makeGitRunner(worktreePath);
  const paths = await conflictedFiles(git);
  if (paths.length === 0) return paths;
  const r = await git(['reset', '--merge']);
  if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `git reset --merge exited ${r.exitCode}`);
  return paths;
}

/**
 * Clear a worktree's HALT non-destructively: preserve the reason to
 * `.pipeline/HALT.cleared` (overwriting any prior one), remove `.pipeline/HALT`,
 * and drop a `.pipeline/REKICK` sentinel so the resume runs rebase-first (FR-12).
 */
export async function clearMarker(worktreePath: string): Promise<void> {
  const halt = join(worktreePath, HALT_MARKER);
  const cleared = join(worktreePath, HALT_CLEARED_MARKER);
  // rename overwrites an existing `.cleared` and removes HALT atomically; the
  // explicit rm is a harmless backstop if the source was already gone.
  await rename(halt, cleared).catch(async () => {
    // Source absent (concurrent teardown) — clearing a now-absent marker is a
    // no-op (story negative path), not an error.
  });
  await rm(halt, { force: true });
  // Best-effort: the classification sidecar is stale once the HALT it
  // classified is cleared. Absent is fine — no-op-safe.
  await rm(join(worktreePath, HALT_CLASS_MARKER), { recursive: true, force: true });
  await writeFile(join(worktreePath, REKICK_SENTINEL), `rekick\n`, 'utf-8');
}

/**
 * Clear the retryable-HALT boundary without touching `HALT.cleared`.
 *
 * `HALT.cleared` is also the operator's pending prd-audit decision carrier;
 * unlike sweep clears, a prompt re-dispatch must retain it verbatim. The
 * separate `.rekicked` marker records exactly the body this boundary cleared.
 */
export async function clearRetryableHaltMarker(worktreePath: string): Promise<boolean> {
  const haltPath = join(worktreePath, HALT_MARKER);
  const rekickedPath = join(worktreePath, '.pipeline/HALT.rekicked');
  try {
    // Establish absence before touching a malformed prior archive. The
    // subsequent rename remains the commit point for a live marker.
    await readFile(haltPath, 'utf-8');
  } catch (error) {
    // Only a confirmed concurrent removal is a no-op. Permission, I/O, and
    // path-type failures must reach the daemon so it can retain and park the
    // live HALT rather than dispatch through it.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }

  // A malformed marker must not turn a retryable mechanical HALT into an
  // infinite parked state. `isFreshRetryableHalt` deliberately treats an
  // unreadable archive as fresh, so replace an engine-owned directory before
  // atomically recording the body this dispatch consumes.
  await rm(rekickedPath, { recursive: true, force: true });
  try {
    // `rename` is the commit point: it both preserves the exact HALT bytes
    // and proves that this caller, rather than a concurrent clearer, removed
    // the live marker. In particular, do not write an archive followed by a
    // forceful rm: that sequence can claim success after another caller has
    // already removed HALT.
    await rename(haltPath, rekickedPath);
  } catch (error) {
    // As above, another clearer winning the race is harmless; every other
    // failure leaves the marker live and must fail the dispatch boundary.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }

  await rm(join(worktreePath, HALT_CLASS_MARKER), { recursive: true, force: true });
  await writeFile(join(worktreePath, REKICK_SENTINEL), `rekick\n`, 'utf-8');
  return true;
}

// ── FR-12: resume rebase-first (play-forward) ────────────────────────────────

export type RekickResumeResult = 'skipped' | 'rebased' | 'halted' | 'already_shipped';

/**
 * Build the re-kick path's post-rebase pre-verify capability
 * (adr-2026-07-08-post-rebase-gate-first-mechanical-reverify). It resolves
 * whichever registry-declared tree-attesting gate is requested; every other
 * gate fails closed and is therefore invalidated unconditionally.
 *
 * The feature's plan is resolved the same way the conductor's `completionCtx`
 * resolves it: engine-recorded path first, then the plan whose stem matches
 * `feature_desc` from `.pipeline/conduct-state.json` (falling back to the
 * daemon slug), then a lone plan. An unresolvable plan fails closed — the
 * gate is invalidated rather than confirmed on a guess.
 */
export function makeRekickBuildPreVerify(
  worktreePath: string,
  slug?: string,
): (step: string) => Promise<{
  done: boolean;
  reason?: string;
  preservationBasis?: 'test_suite_drift_budget';
}> {
  return async (step) => {
    const definition = ALL_STEPS.find((candidate) => candidate.name === step);
    if (!definition?.treeAttestingCompletion) {
      return { done: false, reason: 'post-rebase pre-verify is unavailable for this gate' };
    }
    let featureDesc = slug;
    try {
      const raw = await readFile(join(worktreePath, '.pipeline', 'conduct-state.json'), 'utf-8');
      const parsed = JSON.parse(raw) as { feature_desc?: unknown };
      if (typeof parsed.feature_desc === 'string' && parsed.feature_desc.trim()) {
        featureDesc = parsed.feature_desc;
      }
    } catch {
      // No/unreadable state — fall back to the daemon slug (may be undefined).
    }
    const planPath = await resolveFeaturePlanPath(worktreePath, featureDesc);
    if (!planPath) {
      return {
        done: false,
        reason: 'no feature plan resolvable — evidence derivation not engaged; fail-closed',
      };
    }
    let inspection: FullSuiteInspectionResult | undefined;
    let verifier: FullSuiteVerifier | undefined;
    const completion = await checkStepCompletion(worktreePath, definition.name, {
      projectRoot: worktreePath,
      planPath,
      featureDesc,
      // The unverified Done-when nudge prompts a BUILD dispatch; it is not
      // evidence. Matches the foreground `preVerifyRebaseGate`.
      unverifiedDoneWhenNudgeSpent: true,
      ...(definition.name === 'test_suite'
        ? {
            fullSuiteInspect: async () => {
              verifier = new FullSuiteVerifier({ projectRoot: worktreePath });
              inspection = await verifier.inspect();
              return inspection;
            },
          }
        : {}),
    });
    if (definition.name !== 'test_suite' || !completion.done) return completion;
    if (inspection?.status === 'PRESERVED_WITHIN_BUDGET') {
      await verifier!.recordPreservation(inspection);
    }
    return inspection?.status === 'PRESERVED_WITHIN_BUDGET'
      ? { ...completion, preservationBasis: 'test_suite_drift_budget' as const }
      : completion;
  };
}

/**
 * Honor the `.pipeline/REKICK` sentinel a sweep dropped. When present, run
 * 9.0's rebase-onto-latest in the worktree BEFORE the conductor resumes the
 * pending gate, so an advanced base is integrated and the gate (e.g. prd-audit)
 * re-verifies against the new base instead of the stale one. One-shot: the
 * sentinel is consumed (deleted) whether or not the rebase conflicts.
 *
 * If `prUrl` is provided, validates the merged PR's durable record BEFORE
 * rebasing. Only a valid record on merged history returns `'already_shipped'`.
 *
 *   'skipped'  — no sentinel; caller proceeds normally (no rebase forced).
 *   'rebased'  — rebase ran (noop/clean/changelog-resolved); caller resumes the
 *                gate loop. FR-5 kickbacks (build/manual_test) are written by
 *                `applyRebaseVerdicts` so the loop re-verifies changed code.
 *   'halted'   — a rebase conflict or durable-evidence gap wrote HALT. Caller
 *                preserves the worktree and skips `conductor.run()`.
 *   'already_shipped' — merged history evidence is valid; no rebase ran and
 *                       the caller routes through its normal completion boundary.
 *
 * Reuses the exact 9.0 rebase primitives (`performRebase`/`applyRebaseVerdicts`/
 * `emitRebaseEvent`/`writeHalt`) — it never reimplements the rebase logic.
 */
export async function resumeRebaseFirst(opts: {
  worktreePath: string;
  /** Local base branch name to rebase onto (origin default is preferred inside). */
  localBase: string;
  events: ConductorEventEmitter;
  /** Whether manual_test ran for this feature (drives the FR-5 kickback set). */
  ranManualTest: boolean;
  /** Effective policy used by the daemon's review runners. */
  reviewCoverageContext?: ReviewCoverageBindingContext;
  /**
   * Bounded auto-resolution cap for a rebase conflict on the play-forward path
   * (#300). Defaults to 0 (disabled) when unset, preserving the original
   * bare-rebase-then-HALT behavior; the daemon wires the configured cap so a
   * re-kicked feature gets the SAME gated `/rebase` attempts as the finish-time
   * step before parking for a human.
   */
  resolveAttempts?: number;
  /** Resolver dispatched per attempt — the daemon wires DefaultStepRunner's `/rebase`. */
  resolveConflict?: RebaseResolver;
  /**
   * Post-rebase evidence-citation translation capability (Task 15,
   * adr-2026-07-12-rebase-evidence-stamp-translation.md). Optional purely for
   * DI/test override — absent defaults to the real `rebase-translate.ts`
   * implementation bound to `opts.events`, so real re-kicks always translate.
   */
  translateAfterRebase?: (
    git: GitRunner,
    projectRoot: string,
    onto: string,
    origHead: string,
    head: string,
    flatten?: import('./rebase.js').FlattenedReplayPlan,
  ) => Promise<void>;
  /** Optional: gh runner for merged-PR guard (ADR-2026-07-09). Absent → no guard. */
  runGh?: GhRunner;
  /** Optional: recorded PR URL for merged-PR guard. Absent → no guard. */
  prUrl?: string;
  /** Feature identity required for strict durable-evidence verification. */
  slug?: string;
  /** Test seam; production uses the strict merged-history verifier. */
  verifyMergedShipment?: () => Promise<VerifiedMergedPrResult>;
  /** Test seam for the engine-owned rebase adapter. */
  performRebase?: typeof performRebase;
  /** Test seam; production resolves the current stacked child before replay. */
  resolveActiveChild?: typeof resolveActiveChild;
  /**
   * Post-rebase mechanical pre-verify capability for the `build` gate
   * (adr-2026-07-08-post-rebase-gate-first-mechanical-reverify). Optional
   * purely for DI/test override — absent defaults to
   * {@link makeRekickBuildPreVerify} bound to this worktree, so real re-kicks
   * always re-verify before invalidating.
   */
  preVerify?: (step: string) => Promise<{
    done: boolean;
    reason?: string;
    preservationBasis?: 'test_suite_drift_budget';
  }>;
  log?: (msg: string) => void;
}): Promise<RekickResumeResult> {
  const sentinel = join(opts.worktreePath, REKICK_SENTINEL);
  if (!(await exists(sentinel))) return 'skipped';

  // One-shot: consume the sentinel up front so a crash can't loop on it.
  await rm(sentinel, { force: true });
  // A deferred stacked refresh is deliberately not a completed one-shot: the
  // next safe preflight owns the pending base refresh. Restore the sentinel
  // before reporting that refusal.
  const retainDeferredRefresh = () => writeFile(sentinel, 'rekick\n', 'utf8');

  // Check and verify merged history BEFORE rebasing. Merge state alone is never
  // completion evidence: every refusal and unavailable dependency parks the
  // worktree without writing synthetic success markers.
  if (opts.prUrl && !opts.slug) {
    await writeHalt(
      opts.worktreePath,
      [],
      'durable shipment evidence: shipment-evidence-inputs-incomplete',
      opts.events,
    );
    return 'halted';
  }
  if (opts.runGh && opts.prUrl && opts.slug) {
    const verifiedMerge = await (opts.verifyMergedShipment
      ? opts.verifyMergedShipment()
      : verifyMergedPrShipment(opts.runGh, opts.worktreePath, opts.prUrl, opts.slug));
    if (verifiedMerge.kind === 'verified') {
      opts.log?.(`re-kick ${basename(opts.worktreePath)}: merged shipment evidence verified`);
      return 'already_shipped';
    }
    if (verifiedMerge.kind === 'halt') {
      await writeHalt(opts.worktreePath, [], `durable shipment evidence: ${verifiedMerge.reason}`, opts.events);
      opts.log?.(`re-kick ${basename(opts.worktreePath)}: halted — ${verifiedMerge.reason}`);
      return 'halted';
    }
  }

  const git = makeGitRunner(opts.worktreePath);

  // A stacked feature is one history.  Re-kick must therefore replay its
  // complete durable stack even when the active region is an intermediate
  // child; a single-branch rebase would leave its successors based on the old
  // tip.  The executor owns child-region verdict writes and refusal HALTs.
  const stackSlug = opts.slug ?? basename(opts.worktreePath);
  const durableChildState = await hasDurableChildState(opts.worktreePath, stackSlug, { git });
  if (durableChildState === 'git-error') {
    await writeHalt(opts.worktreePath, [], 'cannot inspect durable stack state before re-kick', opts.events);
    return 'halted';
  }
  if (durableChildState) {
    // Placement debt owns the leaf even after its round closes. Keep REKICK
    // so the eventual safe resume can still perform this base refresh. This
    // routing-ref probe is stacked-only: N=1 re-kicks must not touch routes.
    const leafWork = await deferredLeafWork(opts.worktreePath, stackSlug);
    if (leafWork.kind !== 'none') {
      const detail =
        leafWork.kind === 'unreadable'
          ? `unreadable routed leaf work ${leafWork.roundId ?? leafWork.ref ?? `refs/conductor/${stackSlug}/routes/`} (#3860)`
          : `routed leaf work round ${leafWork.roundId} host ${leafWork.host} owner ${leafWork.owner} range ${leafWork.base}${leafWork.kind === 'deferred' ? `..${leafWork.tip}` : '..pending'} (#3860)`;
      await retainDeferredRefresh();
      await opts.events.emit(emitRestackRefused({ reason: 'deferred-base-refresh', detail }));
      opts.log?.(`re-kick ${basename(opts.worktreePath)}: ${detail}`);
      return 'skipped';
    }

    // An open routed round owns the stack. Keep the sentinel so its eventual
    // close can perform the deferred refresh instead of silently losing it.
    if (await routedRoundOpen(opts.worktreePath, stackSlug)) {
      await retainDeferredRefresh();
      await opts.events.emit(emitRestackRefused({ reason: 'deferred-base-refresh' }));
      return 'skipped';
    }

    if (await publishedStackRefusal(opts.worktreePath, stackSlug, { git })) {
      await opts.events.emit(emitRestackRefused({ reason: 'published-stack' }));
      opts.log?.(`re-kick ${basename(opts.worktreePath)}: published stack left at its current base`);
      return 'rebased';
    }
    const [target, previous, oldBase] = await Promise.all([
      git(['rev-parse', '--verify', opts.localBase]),
      git(['rev-parse', '--verify', 'HEAD']),
      git(['merge-base', 'HEAD', opts.localBase]),
    ]);
    if (target.exitCode !== 0 || previous.exitCode !== 0 || oldBase.exitCode !== 0) {
      await writeHalt(opts.worktreePath, [], 'cannot resolve the stacked re-kick base tuple', opts.events);
      return 'halted';
    }
    const targetSha = target.stdout.trim();
    const previousSha = previous.stdout.trim();
    const contained = await git(['merge-base', '--is-ancestor', targetSha, previousSha]);
    let stackedOutcome: RebaseOutcome;
    if (contained.exitCode === 0) {
      stackedOutcome = { kind: 'noop', baseSha: targetSha, allChangedPaths: [] };
      // Refresh the verdict a routed leaf return left unsatisfied (#3479).
      await applyRebaseVerdicts(
        opts.worktreePath,
        stackedOutcome,
        opts.ranManualTest,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        opts.reviewCoverageContext,
      );
    } else {
      const restacked = await runRestack({
        worktree: opts.worktreePath,
        slug: stackSlug,
        cause: 'base-refresh',
        newDefault: targetSha,
        events: opts.events,
        git,
        resolver: opts.resolveConflict,
        resolverCap: opts.resolveAttempts,
        ...(opts.reviewCoverageContext === undefined ? {} : { reviewCoverageContext: opts.reviewCoverageContext }),
      });
      if (restacked.kind !== 'applied') {
        if (restacked.kind === 'unavailable') {
          await writeHalt(opts.worktreePath, [], `stack base refresh unavailable: ${restacked.detail}`, opts.events);
        }
        return 'halted';
      }
      const [head, delta, featureSurface] = await Promise.all([
        git(['rev-parse', '--verify', 'HEAD']),
        git(['diff', '--name-only', oldBase.stdout.trim(), targetSha]),
        git(['diff', '--name-only', oldBase.stdout.trim(), previousSha]),
      ]);
      if (head.exitCode !== 0 || delta.exitCode !== 0 || featureSurface.exitCode !== 0) {
        await writeHalt(opts.worktreePath, [], 'cannot inspect completed stacked re-kick', opts.events);
        return 'halted';
      }
      const allChangedPaths = delta.stdout
        .split('\n')
        .map((path) => path.trim())
        .filter(Boolean);
      stackedOutcome = {
        kind: 'changed',
        baseSha: targetSha,
        changedCodePaths: allChangedPaths.filter(
          (path) => /(?:^|\/)(?:src|test)\//.test(path) || /\.(?:[cm]?[jt]sx?)$/.test(path),
        ),
        allChangedPaths,
        featureSurface: featureSurface.stdout
          .split('\n')
          .map((path) => path.trim())
          .filter(Boolean),
        documentInputs: [],
        replay: {
          preRebaseHead: previousSha,
          mergeBase: oldBase.stdout.trim(),
          target: targetSha,
          completedHead: head.stdout.trim(),
        },
      };
    }
    await recordRebaseStepCompletion(join(opts.worktreePath, '.pipeline', 'conduct-state.json'), stackedOutcome);
    await emitRebaseEvent(opts.events, stackedOutcome);
    opts.log?.(`re-kick ${basename(opts.worktreePath)}: refreshed complete stack onto latest before resuming gate`);
    return 'rebased';
  }

  const translateAfterRebase =
    opts.translateAfterRebase ??
    ((
      g: GitRunner,
      projectRoot: string,
      onto: string,
      origHead: string,
      head: string,
      flatten?: import('./rebase.js').FlattenedReplayPlan,
    ): Promise<void> =>
      defaultTranslateAfterRebase(g, projectRoot, onto, origHead, head, opts.events, undefined, flatten));
  let outcome: RebaseOutcome;
  try {
    const activeChild =
      opts.slug === undefined
        ? undefined
        : await (opts.resolveActiveChild ?? resolveActiveChild)(opts.worktreePath, opts.slug).catch(() => undefined);
    const executionChild =
      activeChild && (activeChild.kind === 'active' || activeChild.kind === 'repair-pending')
        ? activeChild.child
        : undefined;
    outcome = await (opts.performRebase ?? performRebase)(git, opts.worktreePath, opts.localBase, {
      translateAfterRebase,
      ...(executionChild === undefined ? {} : { executionChild }),
    });
  } catch (err) {
    if (err instanceof ProtectedArtifactSealRejection) {
      await writeSealHalt(opts.worktreePath, err.message, opts.events);
      opts.log?.(`re-kick ${basename(opts.worktreePath)}: protected-artifact seal error — re-parked`);
      return 'halted';
    }
    outcome = {
      kind: 'conflict_halt',
      conflicts: [],
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  // #300: route a conflict through the SAME gated `/rebase` resolution loop the
  // finish-time step (`conductor.ts:runRebaseStep`) uses, before parking for a
  // human. With no cap/resolver wired this is a no-op and the original
  // bare-rebase-then-HALT behavior is preserved exactly.
  // The flatten proof refused before a real rebase was started.  Do not hand
  // that stateless outcome to the paused-rebase resolver.
  if (outcome.kind !== 'flatten_refused') {
    outcome = await runGatedRebaseResolution({
      git,
      projectRoot: opts.worktreePath,
      outcome,
      cap: opts.resolveAttempts ?? 0,
      resolve: opts.resolveConflict,
      translateAfterRebase,
      onAttempt: (index, cap) => opts.events.emit({ type: 'rebase_resolution_attempt', index, cap }),
      onSettled: (kind) =>
        opts.events.emit(
          kind === 'exhausted' ? { type: 'rebase_resolution_exhausted' } : { type: 'rebase_resolution_succeeded' },
        ),
    });
  }

  // FR-5 + adr-2026-07-08-post-rebase-gate-first-mechanical-reverify: when a
  // play-forward rebase touches code paths the downstream judged gates
  // (build_review, prd_audit, architecture_review_as_built,
  // manual_test) are still invalidated unconditionally — their predicates are
  // not tree-attesting. `build` is the one gate whose predicate mechanically
  // re-derives from the freshly-rebased history (`Task:` trailer union +
  // task-status rows), so it gets the SAME pre-verify the conductor's in-loop
  // `runRebaseStep` already injects (conductor.ts). Without this the re-kick
  // path re-opened an evidence-complete build and dispatched a full build
  // agent that redid already-committed work (live incident 2026-07-28,
  // `codex-fresh-session-per-step-contract`: all 10 `Task:` trailers present,
  // build re-dispatched anyway; cf. #497).
  //
  // Fail-closed is preserved: the pre-verify IS a fresh mechanical evaluation
  // against the rebased tree, and any failure/throw falls back to the
  // unconditional kickback (`applyRebaseVerdicts` catches).
  const preVerify = opts.preVerify ?? makeRekickBuildPreVerify(opts.worktreePath, opts.slug);
  // Match the foreground rebase path: an already-completed BUILD with missing
  // evidence is a recovery halt, not a reason to dispatch the old task list.
  // Existing repair work is represented by a non-done BUILD state and retains
  // the ordinary repair route below.
  let rawState: Record<string, unknown> | undefined;
  try {
    rawState = JSON.parse(await readFile(join(opts.worktreePath, '.pipeline', 'conduct-state.json'), 'utf8')) as Record<
      string,
      unknown
    >;
  } catch {
    // Older re-kick entries may not yet have conduct state. They do not assert
    // a completed BUILD, so retain their established entry behavior.
  }
  if (rawState) {
    // A paused or unresolved rebase owns its own recovery path.  BUILD
    // evidence is relevant only after an actual completed rebase; checking it
    // while the resolver is still paused would hide the rebase refusal and
    // leave its state unrecorded.
    if (
      rawState.build === 'done' &&
      (outcome.kind === 'changed' || outcome.kind === 'noop' || outcome.kind === 'mergeable_skip')
    ) {
      let buildEvidence: Awaited<ReturnType<typeof preVerify>>;
      try {
        buildEvidence = await preVerify('build');
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        await writeHalt(
          opts.worktreePath,
          [],
          `completed BUILD evidence is unavailable after rebase: ${detail}; recover .pipeline task evidence before resuming`,
          opts.events,
          'completed-rebase',
        );
        return 'halted';
      }
      if (!buildEvidence.done) {
        await writeHalt(
          opts.worktreePath,
          [],
          `completed BUILD evidence is unavailable after rebase: ${buildEvidence.reason ?? 'completion predicate did not confirm the recorded BUILD'}; recover .pipeline task evidence before resuming`,
          opts.events,
          'completed-rebase',
        );
        return 'halted';
      }
    }
  }
  const rebaseVerdict = await applyRebaseVerdicts(
    opts.worktreePath,
    outcome,
    opts.ranManualTest,
    preVerify,
    git,
    undefined,
    undefined,
    undefined,
    opts.reviewCoverageContext,
  );
  const transitionReplay = rebaseVerdict.replay;
  let appliedGateDecision = rebaseVerdict;
  if (transitionReplay) {
    const transition = await applyRebaseTransition({
      projectRoot: opts.worktreePath,
      stateFilePath: join(opts.worktreePath, '.pipeline', 'conduct-state.json'),
      stateStore: createFilesystemConductStateStore(join(opts.worktreePath, '.pipeline', 'conduct-state.json')),
      replay: transitionReplay,
      invalidated: rebaseVerdict.kickedBack,
      preserved: rebaseVerdict.preservedGates ?? [],
      preservedCandidates: rebaseVerdict.preservedCandidates ?? [],
      reverified: rebaseVerdict.reverified,
    });
    if (transition.stateResult === 'refused') {
      await writeHalt(
        opts.worktreePath,
        [],
        'rebase continuation state transition was refused; inspect concurrent state updates before resuming',
        opts.events,
      );
      return 'halted';
    }
    // Keep spine reporting bound to the exact operation persisted by the
    // shared transition, rather than the classifier's pre-application view.
    appliedGateDecision = {
      ...rebaseVerdict,
      kickedBack: [...transition.operation.transition.invalidated],
      reverified: [...transition.operation.transition.reverified],
      preservedGates: [...transition.operation.transition.preserved],
      ...(transition.convergenceCredit ? { convergenceCredit: transition.convergenceCredit } : {}),
    };
  }
  for (const step of rebaseVerdict.reverified) {
    await opts.events.emit({
      type: 'rebase_gate_reverified',
      step,
      skippedDispatch: true,
      reason: 're-verified mechanically after file-changing rebase — evidence remains intact',
    });
    opts.log?.(
      `re-kick ${basename(opts.worktreePath)}: ${step} gate re-verified mechanically after rebase — dispatch skipped`,
    );
  }
  await emitGateInvalidationEvents(opts.events, outcome, opts.ranManualTest, appliedGateDecision);
  // #436: stamp state.rebase = 'done' for clean/noop/changelog-resolved
  // outcomes via the shared helper (no-ops on conflict_halt) — same call
  // the in-loop runRebaseStep makes, so the pre-loop re-kick path leaves
  // no silent unmarked rebase state. Derived from worktreePath (same
  // location daemon-cli.ts uses) rather than a new opts field, so every
  // existing call site keeps working unchanged.
  const stateFilePath = join(opts.worktreePath, '.pipeline', 'conduct-state.json');
  await recordRebaseStepCompletion(stateFilePath, outcome);
  await emitRebaseEvent(opts.events, outcome);

  switch (outcome.kind) {
    case 'conflict_halt':
      // Re-conflict on the new base → re-park via 9.0's existing HALT path.
      await writeRebaseOutcomeHalt(opts.worktreePath, outcome, opts.events);
      opts.log?.(`re-kick ${basename(opts.worktreePath)}: rebase re-conflicted on advanced base — re-parked`);
      return 'halted';
    case 'flatten_refused':
      await writeRebaseOutcomeHalt(opts.worktreePath, outcome, opts.events);
      opts.log?.(`re-kick ${basename(opts.worktreePath)}: flattened rebase refused — re-parked`);
      return 'halted';
    case 'setup_stop':
      // Setup-only resolver exhaustion: the rebase is still paused, so park it
      // for the provider recovery action rather than reporting it rebased.
      await writeHalt(
        opts.worktreePath,
        outcome.conflicts,
        `provider setup unavailable: ${outcome.reason}`,
        opts.events,
      );
      await opts.events.emit({
        type: 'step_refused',
        step: 'rebase',
        kind: 'needs-human',
        reason: `rebase resolution paused — provider setup unavailable: ${outcome.reason}`,
      });
      opts.log?.(
        `re-kick ${basename(opts.worktreePath)}: rebase resolution paused — provider setup unavailable — re-parked`,
      );
      return 'halted';
    case 'changed':
    case 'noop':
    case 'mergeable_skip':
      break;
    default:
      assertNeverRebaseOutcome(outcome);
  }

  opts.log?.(`re-kick ${basename(opts.worktreePath)}: rebased onto latest before resuming gate`);
  return 'rebased';
}

function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}
