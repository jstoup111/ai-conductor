// halt-marker.ts — the single source of truth for the `.pipeline/HALT` marker.
//
// A HALT parks a feature for the operator: the daemon loop treats the presence
// of `.pipeline/HALT` as a stop and never advances, opens a PR, or merges past
// it. The path was previously spelled independently in the conductor, the rebase
// step, the self-host gates, and the daemon dashboard/deps/rekick modules; a
// change to how the marker is written or where it lives had to be mirrored across
// all of them. Both the constant and the best-effort writer now live here.

import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { execa } from 'execa';
import {
  haltRecordPath,
  isRecordableHaltClass,
  recordHalt,
  type HaltRecordInput,
  type HaltRecordRemoteOptions,
} from './halt-record.js';
import { resolveActiveChild } from './child-cursor.js';
import { acquireMarkerMutationLock, withFeatureDispatchSerialization } from './feature-dispatch-lease.js';
import { resolveMainRepoRoot } from './park-marker.js';
import { readRestackJournal, isJournalOwnerAlive } from './restack/restack-journal.js';
import { recoverRestackJournal } from './restack/restack-recovery.js';
import type { ConductorEventEmitter } from './conductor-event-emitter.js';
import type { HaltDisposition } from '../types/halt.js';
export type { HaltDisposition };

/** The park-for-human marker the daemon loop treats as a stop. */
export const HALT_MARKER = '.pipeline/HALT';

/** Machine-readable sidecar classifying why a HALT was raised. */
export const HALT_CLASS_MARKER = '.pipeline/HALT.class';

/** A recovery HALT binds its body to this one persisted replay generation. */
export const REBASE_RECOVERY_GENERATION_PREFIX = 'Rebase recovery generation: ';
const VERIFIED_REBASE_CLEAR_CLAIM = '.verified-rebase-clear-';

/** Read the generation embedded in a rebase-recovery marker, if it is intact. */
export async function readRebaseRecoveryHaltGeneration(worktreePath: string): Promise<string> {
  try {
    const body = await readFile(join(worktreePath, HALT_MARKER), 'utf8');
    return new RegExp(`^${REBASE_RECOVERY_GENERATION_PREFIX}([^\\s]+)$`, 'm').exec(body)?.[1] ?? '';
  } catch {
    return '';
  }
}

/**
 * Clear only the recovery HALT generation this admission verified.  Marker
 * writers are allowed to publish after their short mutation-lock wait, so a
 * check followed by an unconditional rename would be able to erase their
 * replacement.  Claiming the exact HALT first leaves any later writer with a
 * fresh canonical name which this operation never removes.
 */
export async function clearRebaseRecoveryHaltIfGeneration(worktreePath: string, generation: string): Promise<boolean> {
  const haltPath = join(worktreePath, HALT_MARKER);
  const classPath = join(worktreePath, HALT_CLASS_MARKER);
  const claimId = randomUUID();
  const claim = `${haltPath}${VERIFIED_REBASE_CLEAR_CLAIM}${claimId}`;
  const classClaim = `${classPath}${VERIFIED_REBASE_CLEAR_CLAIM}${claimId}`;
  const generationClaim = `${join(worktreePath, '.pipeline', 'HALT.generation')}${VERIFIED_REBASE_CLEAR_CLAIM}${claimId}`;
  let bodyMoved = false;
  const restore = async (from: string, to: string): Promise<void> => {
    // If a writer has already replaced the canonical name, keep the claim.
    // It is the only durable proof for the original body and reconciliation
    // can restore it after the replacement is resolved.  In particular, do
    // not turn a failed link into an unconditional delete of that proof.
    try {
      await link(from, to);
      await unlink(from);
    } catch {
      // The claim remains available for reconciliation.
    }
  };

  try {
    if ((await readRebaseRecoveryHaltGeneration(worktreePath)).trim() !== generation) return false;
    if ((await readFile(classPath, 'utf8')).trim() !== 'rebase-recovery') return false;
    // Persist proof before moving either half.  The class moves first so a
    // crash can leave only an unclassified canonical body, never a bad pair.
    await writeFile(generationClaim, generation, { encoding: 'utf8', flag: 'wx' });
    await rename(classPath, classClaim);
    await rename(haltPath, claim);
    bodyMoved = true;

    // The claimed bytes, not a pre-rename observation, are the generation we
    // are entitled to clear.
    const claimedBody = await readFile(claim, 'utf8');
    if (new RegExp(`^${REBASE_RECOVERY_GENERATION_PREFIX}([^\\s]+)$`, 'm').exec(claimedBody)?.[1] !== generation) {
      await restore(claim, haltPath);
      return false;
    }
    // A replacement published after the claim already owns the canonical
    // marker. Leave it (and its class) untouched.
    if (
      await readFile(haltPath, 'utf8').then(
        () => true,
        () => false,
      )
    ) {
      await unlink(claim).catch(() => undefined);
      return false;
    }
    await rename(claim, join(worktreePath, '.pipeline', 'HALT.cleared'));
    await unlink(classClaim).catch(() => undefined);
    await unlink(generationClaim).catch(() => undefined);
    return true;
  } catch {
    // A concurrent writer or an ordinary filesystem failure retains the HALT.
    const claimedBody = await readFile(claim, 'utf8').catch(() => undefined);
    if (bodyMoved) await restore(claim, haltPath);
    // If the body move never happened, the canonical body is still the one
    // whose class we captured. Once it did happen, restore the class only
    // when the canonical bytes are the claimed bytes; a writer's replacement
    // therefore remains unclassified instead of inheriting the old class.
    if (
      !bodyMoved ||
      (claimedBody !== undefined && (await readFile(haltPath, 'utf8').catch(() => undefined)) === claimedBody)
    )
      await restore(classClaim, classPath);
    return false;
  }
}

/**
 * Restore the marker claimed by a process that died partway through a
 * generation-conditional clear. Claims are deliberately discoverable, so a
 * replacement halt cannot disappear merely because its clearer did.
 */
export async function reconcileInterruptedRebaseRecoveryHaltClaims(worktreePath: string): Promise<boolean> {
  const mainRoot = await resolveMainRepoRoot(worktreePath);
  const slug = basename(worktreePath);
  return withFeatureDispatchSerialization(mainRoot, slug, async () => {
    const lock = await acquireMarkerMutationLock(mainRoot, slug);
    if (!lock) return false;
    try {
      const pipeline = join(worktreePath, '.pipeline');
      const haltPath = join(worktreePath, HALT_MARKER);
      const classPath = join(worktreePath, HALT_CLASS_MARKER);
      const entries = await readdir(pipeline).catch(() => [] as string[]);
      const prefix = `HALT${VERIFIED_REBASE_CLEAR_CLAIM}`;
      const bodyClaims = entries.filter((entry) => entry.startsWith(prefix)).sort();
      const canonicalBody = await readFile(haltPath, 'utf8').catch(() => undefined);
      if (canonicalBody !== undefined) {
        // A process can die after moving HALT.class aside but before moving
        // HALT.  The canonical body is then still the original recovery halt,
        // but it must not inherit a sidecar merely because one happens to be
        // nearby.  Reattach only a class claim whose durable generation proof
        // matches the canonical body; otherwise leave the halt unclassified.
        const canonicalGeneration = new RegExp(`^${REBASE_RECOVERY_GENERATION_PREFIX}([^\\s]+)$`, 'm').exec(
          canonicalBody,
        )?.[1];
        if (!canonicalGeneration) return false;
        const classClaims = entries
          .filter((candidate) => candidate.startsWith(`HALT.class${VERIFIED_REBASE_CLEAR_CLAIM}`))
          .sort();
        // A body claim means the canonical body may have been linked by a
        // reconciliation that died before it could remove its claims.  In
        // that state an existing canonical class is trustworthy only when it
        // is the same inode as that body's proven class claim.  In particular,
        // never leave an old writer's sidecar attached merely because the
        // body link happened to win first.
        let matchingBody: string | undefined;
        for (const entry of bodyClaims) {
          // Text equality is not provenance: two independent recovery HALTs
          // can have identical bodies. Reconciliation itself publishes the
          // body by hard link, so the inode is the durable identity binding a
          // canonical body to exactly one claim suffix.
          const [canonicalStat, claimStat] = await Promise.all([
            stat(haltPath).catch(() => undefined),
            stat(join(pipeline, entry)).catch(() => undefined),
          ]);
          if (
            canonicalStat &&
            claimStat &&
            canonicalStat.ino === claimStat.ino &&
            canonicalStat.dev === claimStat.dev
          ) {
            matchingBody = entry;
            break;
          }
        }
        const matchingSuffix = matchingBody?.slice(prefix.length);
        const matchingClass = matchingSuffix
          ? join(pipeline, `HALT.class${VERIFIED_REBASE_CLEAR_CLAIM}${matchingSuffix}`)
          : undefined;
        const matchingGeneration = matchingSuffix
          ? await readFile(
              join(pipeline, `HALT.generation${VERIFIED_REBASE_CLEAR_CLAIM}${matchingSuffix}`),
              'utf8',
            ).catch(() => '')
          : '';
        const matchingClassText = matchingClass ? await readFile(matchingClass, 'utf8').catch(() => '') : '';
        const matchingIsProven =
          matchingClassText.trim() === 'rebase-recovery' && matchingGeneration.trim() === canonicalGeneration;
        if (matchingBody) {
          const [canonicalClassStat, claimedClassStat] = await Promise.all([
            stat(classPath).catch(() => undefined),
            matchingClass ? stat(matchingClass).catch(() => undefined) : undefined,
          ]);
          const classIsOwn =
            matchingIsProven &&
            canonicalClassStat !== undefined &&
            claimedClassStat !== undefined &&
            canonicalClassStat.ino === claimedClassStat.ino &&
            canonicalClassStat.dev === claimedClassStat.dev;
          // A class without this exact proof is unsafe.  Removing it before
          // reattaching the proven claim makes every interruption fail closed.
          // Do not retire the body proof until the canonical class is settled:
          // a restart can then complete precisely this same transition.
          if (!classIsOwn) {
            await unlink(classPath).catch(() => undefined);
            if (
              await readFile(classPath, 'utf8').then(
                () => true,
                () => false,
              )
            )
              return false;
          }
          if (matchingIsProven && !classIsOwn) {
            try {
              await link(matchingClass!, classPath);
            } catch {
              // The body remains canonical but deliberately unclassified.
              return false;
            }
          }
          // Cleanup is deliberately ordered. If unlinking the body fails, its
          // class and generation proofs remain so a later reconciliation can
          // finish. Once the body claim is gone, retire both proof claims even
          // when they were unproven: otherwise a later pass could use the
          // stale body claim to remove a class a writer published afterwards.
          const matchingBodyPath = join(pipeline, matchingBody);
          try {
            await unlink(matchingBodyPath);
          } catch {
            return false;
          }
          await unlink(matchingClass!).catch(() => undefined);
          await unlink(join(pipeline, `HALT.generation${VERIFIED_REBASE_CLEAR_CLAIM}${matchingSuffix}`)).catch(
            () => undefined,
          );
          return true;
        }
        // A clearer can die after moving the class aside but before moving
        // the body.  Only a class claim with no corresponding body claim can
        // be that original body's class; a class beside another body claim
        // belongs to that other body even if its bytes happen to match.
        let originalClass: { path: string; generationPath: string } | undefined;
        for (const entry of classClaims) {
          const suffix = entry.slice(`HALT.class${VERIFIED_REBASE_CLEAR_CLAIM}`.length);
          if (bodyClaims.includes(`HALT${VERIFIED_REBASE_CLEAR_CLAIM}${suffix}`)) continue;
          const [claimedClass, claimedGeneration] = await Promise.all([
            readFile(join(pipeline, entry), 'utf8').catch(() => ''),
            readFile(join(pipeline, `HALT.generation${VERIFIED_REBASE_CLEAR_CLAIM}${suffix}`), 'utf8').catch(() => ''),
          ]);
          if (claimedClass.trim() !== 'rebase-recovery' || claimedGeneration.trim() !== canonicalGeneration) continue;
          originalClass = {
            path: join(pipeline, entry),
            generationPath: join(pipeline, `HALT.generation${VERIFIED_REBASE_CLEAR_CLAIM}${suffix}`),
          };
          break;
        }
        // With no claim proving the canonical sidecar, retain a writer's
        // existing class. It is not a restored body and this pass has no
        // authority to classify it. When there is proof, replace any
        // unproven sidecar before publishing the proven hard link.
        if (!originalClass) {
          // A crash after retiring the body and class claims leaves only the
          // generation proof. It can no longer classify a halt, so retire it
          // only when no same-suffix body or class remains and it names this
          // canonical generation. This makes the final cleanup restart-safe
          // without pairing the body with another halt's class.
          const generationPrefix = `HALT.generation${VERIFIED_REBASE_CLEAR_CLAIM}`;
          let retiredGeneration = false;
          for (const entry of entries.filter((candidate) => candidate.startsWith(generationPrefix))) {
            const suffix = entry.slice(generationPrefix.length);
            if (
              bodyClaims.includes(`HALT${VERIFIED_REBASE_CLEAR_CLAIM}${suffix}`) ||
              classClaims.includes(`HALT.class${VERIFIED_REBASE_CLEAR_CLAIM}${suffix}`)
            )
              continue;
            if ((await readFile(join(pipeline, entry), 'utf8').catch(() => '')).trim() !== canonicalGeneration)
              continue;
            await unlink(join(pipeline, entry)).catch(() => undefined);
            retiredGeneration = true;
          }
          return retiredGeneration;
        }
        await unlink(classPath).catch(() => undefined);
        try {
          await link(originalClass.path, classPath);
        } catch {
          return false;
        }
        await unlink(originalClass.path).catch(() => undefined);
        await unlink(originalClass.generationPath).catch(() => undefined);
        return true;
      }
      if (!bodyClaims.length) return false;
      const proofFor = async (bodyClaim: string): Promise<boolean> => {
        const suffix = bodyClaim.slice(prefix.length);
        const [body, claimedClass, claimedGeneration] = await Promise.all([
          readFile(join(pipeline, bodyClaim), 'utf8').catch(() => ''),
          readFile(join(pipeline, `HALT.class${VERIFIED_REBASE_CLEAR_CLAIM}${suffix}`), 'utf8').catch(() => ''),
          readFile(join(pipeline, `HALT.generation${VERIFIED_REBASE_CLEAR_CLAIM}${suffix}`), 'utf8').catch(() => ''),
        ]);
        return (
          claimedClass.trim() === 'rebase-recovery' &&
          new RegExp(`^${REBASE_RECOVERY_GENERATION_PREFIX}([^\\s]+)$`, 'm').exec(body)?.[1] ===
            claimedGeneration.trim()
        );
      };
      const candidates = await Promise.all(bodyClaims.map(async (body) => ({ body, proven: await proofFor(body) })));
      candidates.sort(
        (left, right) => Number(left.proven) - Number(right.proven) || left.body.localeCompare(right.body),
      );
      const bodyClaim = candidates[0].body;
      const suffix = bodyClaim.slice(prefix.length);
      const claimedBody = join(pipeline, bodyClaim);
      const claimedClass = join(pipeline, `HALT.class${VERIFIED_REBASE_CLEAR_CLAIM}${suffix}`);
      const claimedGeneration = join(pipeline, `HALT.generation${VERIFIED_REBASE_CLEAR_CLAIM}${suffix}`);
      // A canonical class is unproven while its body is absent. Remove it
      // before linking any claim, then recheck the writer-owned body name.
      if (
        await readFile(haltPath, 'utf8').then(
          () => true,
          () => false,
        )
      )
        return false;
      await unlink(classPath).catch(() => undefined);
      if (
        await readFile(haltPath, 'utf8').then(
          () => true,
          () => false,
        )
      )
        return false;
      let linkedClass = false;
      if (candidates[0].proven) {
        try {
          await link(claimedClass, classPath);
          linkedClass = true;
        } catch {
          // Restoring unclassified is safe when class proof cannot publish.
        }
      }
      try {
        await link(claimedBody, haltPath);
      } catch {
        // We created the sidecar only for this body.  If a writer won the
        // body name, remove our linked copy (not the writer's sidecar) and
        // retain the claim for a later reconciliation.
        if (linkedClass) {
          const [canonical, claimed] = await Promise.all([
            stat(classPath).catch(() => undefined),
            stat(claimedClass).catch(() => undefined),
          ]);
          if (canonical && claimed && canonical.ino === claimed.ino && canonical.dev === claimed.dev)
            await unlink(classPath).catch(() => undefined);
        }
        return false;
      }
      await unlink(claimedBody).catch(() => undefined);
      if (linkedClass) await unlink(claimedClass).catch(() => undefined);
      await unlink(claimedGeneration).catch(() => undefined);
      return true;
    } finally {
      await lock.release();
    }
  });
}

/** HALT class for a feature-authored protected-artifact violation. */
export const PROTECTED_ARTIFACT_HALT_CLASS = 'protected-artifact';

/** HALT class for an approved-plan insufficiency requiring human judgement. */
export const PLAN_GAP_HALT_CLASS = 'plan-gap';

/** A published stack's recorded remote tips no longer describe GitHub. */
export const STACK_TIP_DIVERGED_HALT_CLASS = 'stack-tip-diverged';

/**
 * Classification of a HALT: `needs-human` marks are those only an operator
 * can resolve; `mechanical` marks are those the daemon may safely re-kick.
 */
export type HaltClass =
  | 'needs-human'
  | 'rebase-recovery'
  | 'mechanical'
  | typeof PROTECTED_ARTIFACT_HALT_CLASS
  | typeof PLAN_GAP_HALT_CLASS
  | typeof STACK_TIP_DIVERGED_HALT_CLASS;

/** Classification observed while reading a HALT sidecar. */
/** True for a classified halt which the daemon must retain for an operator. */
export function isOperatorActionHalt(
  haltClass: HaltDisposition,
): haltClass is
  | 'needs-human'
  | 'rebase-recovery'
  | typeof PROTECTED_ARTIFACT_HALT_CLASS
  | typeof PLAN_GAP_HALT_CLASS
  | typeof STACK_TIP_DIVERGED_HALT_CLASS
  | 'unclassified' {
  return (
    haltClass === 'needs-human' ||
    haltClass === 'rebase-recovery' ||
    haltClass === PROTECTED_ARTIFACT_HALT_CLASS ||
    haltClass === PLAN_GAP_HALT_CLASS ||
    haltClass === STACK_TIP_DIVERGED_HALT_CLASS ||
    haltClass === 'unclassified'
  );
}

/** True when a newly written step HALT has a class that carries its body as a reason. */
function isStepWrittenHumanHalt(haltClass: HaltDisposition): haltClass is 'needs-human' | typeof PLAN_GAP_HALT_CLASS {
  return haltClass === 'needs-human' || haltClass === PLAN_GAP_HALT_CLASS;
}

/** Outcome of a best-effort halt-marker write. */
export type HaltMarkerWriteResult =
  | { status: 'written' }
  | { status: 'partial'; writtenPath: string; path: string; reason: string }
  | { status: 'failed'; path: string; reason: string };

// Recovery can itself need to report an error.  The marker it writes must not
// recurse into the same journal and produce a second halt record.
const haltRecoveryInProgress = new Set<string>();

async function recoverRestackBeforeHalt(projectRoot: string, events: ConductorEventEmitter | undefined): Promise<void> {
  const slug = basename(projectRoot);
  const key = `${projectRoot}\0${slug}`;
  if (haltRecoveryInProgress.has(key)) return;

  haltRecoveryInProgress.add(key);
  try {
    const read = await readRestackJournal(projectRoot, slug);
    if (read.kind !== 'journal' || (await isJournalOwnerAlive(read.journal.owner))) return;
    if (read.journal.state !== 'ready' && read.journal.state !== 'moved' && read.journal.state !== 'rolling-back')
      return;
    await recoverRestackJournal({ worktree: projectRoot, slug, events, target: 'synced' });
  } catch {
    // The outer marker is the one durable failure signal.  Targeted recovery
    // already attempts to leave any recoverable journal aborted.
  } finally {
    haltRecoveryInProgress.delete(key);
  }
}

/**
 * Write `.pipeline/HALT` under `projectRoot` with `body` as its contents,
 * creating `.pipeline/` if needed. Best-effort: mkdir/write failures are
 * swallowed — the HALT is a signal to park, never itself a hard failure (a
 * failed write must not crash the finish flow). The first non-empty line of
 * `body` is the reason the daemon dashboard surfaces.
 *
 * Also best-effort write `.pipeline/HALT.class` with the class string, so
 * callers (e.g. the daemon re-kick sweep) can tell a needs-human HALT apart
 * from a mechanical one without parsing `body`.
 */
export async function writeHaltMarker(
  projectRoot: string,
  body: string,
  haltClass: HaltClass,
  events?: ConductorEventEmitter,
  recordRemote?: HaltRecordRemoteOptions,
): Promise<HaltMarkerWriteResult> {
  // This is the same feature-scoped ownership boundary used by verified
  // rebase admission.  A recovery cannot validate an old halt while a writer
  // replaces it, then clear the replacement after its own transition.
  const markerPath = join(projectRoot, HALT_MARKER);
  // Preserve the writer's established filesystem failure contract before
  // entering the cross-process boundary. Creating this containing directory
  // cannot publish or clear either marker, while doing it first still reports
  // an unusable worktree as that concrete error rather than as a lease error.
  try {
    await mkdir(join(projectRoot, '.pipeline'), { recursive: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await events?.emit({ type: 'halt_marker_write_failed', path: markerPath, reason }).catch(() => {});
    return { status: 'failed', path: markerPath, reason };
  }

  const mainRoot = await resolveMainRepoRoot(projectRoot);
  return withFeatureDispatchSerialization(mainRoot, basename(projectRoot), async () => {
    // Restack recovery can involve Git. It is unrelated to the brief marker
    // publish/clear boundary and must not make marker writers wait on a push.
    await recoverRestackBeforeHalt(projectRoot, events);
    const markerLock = await acquireMarkerMutationLock(mainRoot, basename(projectRoot));
    let result: HaltMarkerWriteResult;
    try {
      const haltClassPath = join(projectRoot, HALT_CLASS_MARKER);
      const haltClassTempPath = `${haltClassPath}.tmp`;

      try {
        await unlink(haltClassPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
        await writeFile(markerPath, body, 'utf-8');
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        await events?.emit({ type: 'halt_marker_write_failed', path: markerPath, reason }).catch(() => {});
        result = { status: 'failed', path: markerPath, reason };
        return result;
      }

      try {
        await writeFile(haltClassTempPath, haltClass, 'utf-8');
        await rename(haltClassTempPath, haltClassPath);
        result = { status: 'written' };
      } catch (error) {
        await unlink(haltClassTempPath).catch(() => {});
        const reason = error instanceof Error ? error.message : String(error);
        await events?.emit({ type: 'halt_marker_write_failed', path: haltClassPath, reason }).catch(() => {});
        result = { status: 'partial', writtenPath: markerPath, path: haltClassPath, reason };
      }
    } finally {
      await markerLock?.release();
    }
    if (result.status !== 'written') return result;
    // A halt record may push a stack. Publish the marker first, then perform
    // that independent best-effort accounting without holding the mutation
    // lock needed by a recovery clear.
    await writeHaltRecord(projectRoot, body, haltClass, events, {
      ...recordRemote,
      events: recordRemote?.events ?? events,
    });
    return result;
  });
}

async function writeHaltRecord(
  projectRoot: string,
  haltBody: string,
  haltClass: HaltClass,
  events?: ConductorEventEmitter,
  recordRemote?: HaltRecordRemoteOptions,
): Promise<void> {
  if (!isRecordableHaltClass(haltClass)) return;

  const input = await haltRecordInput(projectRoot, haltBody, haltClass);
  const path = haltRecordPath(input.slug);

  try {
    const result = await recordHalt(projectRoot, input, recordRemote);
    if (result.kind === 'written') {
      await events
        ?.emit({ type: 'halt_record_written', path: result.path ?? path, slug: input.slug, haltClass })
        .catch(() => {});
    } else if (result.kind === 'failed') {
      await events?.emit({ type: 'halt_record_write_failed', path, reason: result.reason }).catch(() => {});
    } else if (result.kind === 'pushFailed') {
      await events?.emit({ type: 'halt_record_push_failed', path, reason: result.reason }).catch(() => {});
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await events?.emit({ type: 'halt_record_write_failed', path, reason }).catch(() => {});
  }
}

async function haltRecordInput(projectRoot: string, haltBody: string, haltClass: HaltClass): Promise<HaltRecordInput> {
  const slug = basename(projectRoot);
  const [branch, headSha, phaseMarker, activeChild] = await Promise.all([
    gitValue(projectRoot, ['rev-parse', '--abbrev-ref', 'HEAD']),
    gitValue(projectRoot, ['rev-parse', 'HEAD']),
    readFile(join(projectRoot, '.pipeline', 'phase-active'), 'utf8').catch(() => ''),
    resolveActiveChild(projectRoot, slug).catch(() => ({ kind: 'no-child' }) as const),
  ]);
  const fields = new Map(
    phaseMarker.split('\n').flatMap((line) => {
      const match = /^(step|phase): (.+)$/.exec(line);
      return match ? [[match[1], match[2]]] : [];
    }),
  );

  return {
    slug,
    haltClass,
    step: fields.get('step') ?? 'unknown',
    phase: fields.get('phase') ?? 'unknown',
    branch,
    headSha,
    haltedAt: new Date().toISOString(),
    haltBody,
    ...(activeChild.kind === 'active' ? { child: activeChild.child } : {}),
  };
}

async function gitValue(projectRoot: string, args: string[]): Promise<string> {
  try {
    return (await execa('git', args, { cwd: projectRoot })).stdout.trim() || 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * The identity of the `.pipeline/HALT` marker at one instant, used to tell a
 * marker written DURING an operation apart from one that was already lying
 * around before it. `.pipeline/HALT` persists across steps and across runs, so
 * presence alone proves nothing about who wrote it or when.
 */
export interface HaltMarkerSnapshot {
  present: boolean;
  mtimeMs: number;
  size: number;
}

/**
 * Capture `.pipeline/HALT`'s identity. An absent or unreadable marker resolves
 * to `{ present: false }` rather than throwing — this is only ever used to
 * compare against a later observation.
 */
export async function snapshotHaltMarker(projectRoot: string): Promise<HaltMarkerSnapshot> {
  try {
    const info = await stat(join(projectRoot, HALT_MARKER));
    return { present: true, mtimeMs: info.mtimeMs, size: info.size };
  } catch {
    return { present: false, mtimeMs: 0, size: 0 };
  }
}

/**
 * The reason from a `needs-human` HALT that appeared — or changed — since
 * `before` was captured; `null` when there is no such marker.
 *
 * This is how a HALT written by an operation itself is distinguished from a
 * stale one it merely inherited: the marker must be present now AND differ from
 * the snapshot (absent before, or a different mtime/size). It also requires the
 * `needs-human` class and a non-empty body, so a `mechanical` park, a legacy
 * marker with no sidecar, and an empty file are all ignored.
 *
 * Deliberately fails SAFE. Every ambiguous case — unreadable marker, missing
 * sidecar, a rewrite that somehow lands on an identical mtime AND size —
 * resolves to `null`, i.e. "treat it as stale", which leaves the caller's
 * pre-existing behavior untouched. A false negative costs a retry; a false
 * positive would halt a healthy run on someone else's marker.
 */
export async function readStepWrittenHaltReason(
  projectRoot: string,
  before: HaltMarkerSnapshot,
): Promise<string | null> {
  const now = await snapshotHaltMarker(projectRoot);
  if (!now.present) return null;
  const unchanged = before.present && now.mtimeMs === before.mtimeMs && now.size === before.size;
  if (unchanged) return null;
  if (!isStepWrittenHumanHalt(await readHaltClass(projectRoot))) return null;
  try {
    const body = (await readFile(join(projectRoot, HALT_MARKER), 'utf-8')).trim();
    return body.length > 0 ? body : null;
  } catch {
    return null;
  }
}

/**
 * Read and classify `.pipeline/HALT.class` under `worktreePath`. Tolerant by
 * design: a missing file, an unreadable file (permissions, missing parent
 * dir, etc.), or unrecognized content all resolve to `'unclassified'` rather
 * than throwing — callers (e.g. the daemon re-kick sweep) must never crash
 * on a HALT sidecar read.
 */
export async function readHaltClass(worktreePath: string): Promise<HaltDisposition> {
  try {
    const contents = (await readFile(join(worktreePath, HALT_CLASS_MARKER), 'utf-8')).trim();
    if (
      contents === 'needs-human' ||
      contents === 'rebase-recovery' ||
      contents === 'mechanical' ||
      contents === 'legacy' ||
      contents === PROTECTED_ARTIFACT_HALT_CLASS ||
      contents === PLAN_GAP_HALT_CLASS ||
      contents === STACK_TIP_DIVERGED_HALT_CLASS
    ) {
      return contents;
    }
    return 'unclassified';
  } catch {
    return 'unclassified';
  }
}

/**
 * Classify a HALT for telemetry. Missing, unreadable, and invalid sidecars
 * fail closed as `unclassified`; only the migration may stamp `legacy`.
 */
export async function readHaltSidecarClassification(worktreePath: string): Promise<HaltDisposition> {
  const haltPath = join(worktreePath, HALT_MARKER);
  try {
    await stat(haltPath);
  } catch {
    return 'unclassified';
  }
  try {
    const contents = (await readFile(join(worktreePath, HALT_CLASS_MARKER), 'utf-8')).trim();
    if (
      contents === 'needs-human' ||
      contents === 'rebase-recovery' ||
      contents === 'mechanical' ||
      contents === 'kickback-cap' ||
      contents === 'over-scope' ||
      contents === 'legacy' ||
      contents === PROTECTED_ARTIFACT_HALT_CLASS ||
      contents === PLAN_GAP_HALT_CLASS ||
      contents === STACK_TIP_DIVERGED_HALT_CLASS
    )
      return contents;
    return 'unclassified';
  } catch {
    return 'unclassified';
  }
}
