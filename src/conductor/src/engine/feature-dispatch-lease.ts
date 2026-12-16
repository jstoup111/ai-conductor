import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { hostname as localHostname } from 'node:os';
import { dirname, join } from 'node:path';

const OWNER_FILE = 'owner.json';
const RECOVERY_CLAIM_FILE = 'recovery.json';
const MARKER_MUTATION_OWNER_FILE = 'marker-owner.json';
const MARKER_MUTATION_WAIT_MS = 40;
const MARKER_MUTATION_RETRY_MS = 5;

export interface FeatureDispatchLeaseOwner {
  readonly host: string;
  readonly pid: number;
  readonly processStartTime: string;
  readonly token: string;
  readonly purpose: string;
}

export interface FeatureDispatchLease {
  release(): Promise<{ ok: true } | { ok: false; message: string }>;
}

/** A very short cross-process exclusion only for marker publish/clear. */
export interface MarkerMutationLock {
  release(): Promise<void>;
}

export interface MarkerMutationLockOptions {
  readonly hostname?: () => string;
  readonly pid?: number;
  readonly processStartTime?: (pid: number) => Promise<string | undefined>;
  readonly newToken?: () => string;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

// Local writers still need this keyed queue to avoid racing one another.
const localSerializationTails = new Map<string, Promise<void>>();

function localLeaseKey(repositoryRoot: string, slug: string): string {
  return `${repositoryRoot}\u0000${slug}`;
}

/** Run one feature-scoped mutation after every earlier local mutation. */
export async function withFeatureDispatchSerialization<T>(
  repositoryRoot: string,
  slug: string,
  run: () => Promise<T>,
): Promise<T> {
  const key = localLeaseKey(repositoryRoot, slug);
  const prior = localSerializationTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prior.then(() => mine);
  localSerializationTails.set(key, tail);
  await prior;
  try {
    return await run();
  } finally {
    release();
    if (localSerializationTails.get(key) === tail) localSerializationTails.delete(key);
  }
}

export type FeatureDispatchLeaseAcquireResult =
  | { kind: 'acquired'; lease: FeatureDispatchLease }
  | { kind: 'live-owner'; owner: FeatureDispatchLeaseOwner }
  | { kind: 'unreadable-owner'; leasePath: string }
  | { kind: 'recovery-in-progress'; leasePath: string }
  | { kind: 'unavailable'; message: string };

/** Render an actionable refusal shared by all operator entry points. */
export function formatFeatureDispatchLeaseRefusal(
  result: Exclude<FeatureDispatchLeaseAcquireResult, { readonly kind: 'acquired' }>,
): string {
  switch (result.kind) {
    case 'live-owner':
      return `feature dispatch lease is held by ${result.owner.purpose} (pid ${result.owner.pid})`;
    case 'unreadable-owner':
      return `feature dispatch lease owner is unreadable at ${result.leasePath}`;
    case 'recovery-in-progress':
      return `feature dispatch lease recovery is in progress at ${result.leasePath}`;
    case 'unavailable':
      return result.message;
  }
}

export interface FeatureDispatchLeaseOptions {
  /** Test seams keep liveness and ownership deterministic without another process. */
  readonly hostname?: () => string;
  readonly pid?: number;
  readonly processStartTime?: (pid: number) => Promise<string | undefined>;
  readonly newToken?: () => string;
}

interface RecoveryClaim {
  readonly pid: number;
  readonly token: string;
  readonly ownerToken: string;
}

function featureDispatchLeasePath(repositoryRoot: string, slug: string): string {
  return join(repositoryRoot, '.daemon', 'leases', slug);
}

function markerMutationLockPath(repositoryRoot: string, slug: string): string {
  return join(repositoryRoot, '.daemon', 'marker-mutations', slug);
}

/**
 * Try briefly to serialize marker writers with recovery's final clear.  A
 * writer may proceed without this lock: publishing a park or halt must never
 * be refused because a recovery is in progress. Recovery, by contrast, keeps
 * its HALT when it cannot get this boundary.
 */
export async function acquireMarkerMutationLock(
  repositoryRoot: string,
  slug: string,
  waitMs = MARKER_MUTATION_WAIT_MS,
  options: MarkerMutationLockOptions = {},
): Promise<MarkerMutationLock | undefined> {
  const path = markerMutationLockPath(repositoryRoot, slug);
  const hostname = options.hostname ?? localHostname;
  const pid = options.pid ?? process.pid;
  const processStartTime = options.processStartTime ?? linuxProcessStartTime;
  const token = (options.newToken ?? randomUUID)();
  const startTime = await processStartTime(pid);
  if (startTime === undefined) return undefined;
  const owner: FeatureDispatchLeaseOwner = {
    host: hostname(),
    pid,
    processStartTime: startTime,
    token,
    purpose: 'marker mutation',
  };
  const serializedOwner = JSON.stringify(owner);
  const ownerPath = join(path, MARKER_MUTATION_OWNER_FILE);
  const sleep =
    options.sleep ?? ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const attempts = Math.max(1, Math.ceil(waitMs / MARKER_MUTATION_RETRY_MS) + 1);
  const isLiveOwner = async (candidate: FeatureDispatchLeaseOwner): Promise<boolean> => {
    if (candidate.host !== hostname()) return true;
    return (await processStartTime(candidate.pid)) === candidate.processStartTime;
  };
  const reclaim = async (): Promise<boolean> => {
    let serialized: string;
    try {
      serialized = await readFile(ownerPath, 'utf8');
    } catch {
      // An incomplete publication has had the full bounded wait to settle.
      serialized = '';
    }
    const existing = parseOwner(serialized);
    if (existing && (await isLiveOwner(existing))) return false;
    // Revalidate the exact owner immediately before moving the directory. A
    // replacement lock is never moved by a contender that observed stale data.
    if (serialized && (await readFile(ownerPath, 'utf8').catch(() => '')) !== serialized) return false;
    // Claims are immutable, and are named after the exact dead predecessor.
    // In particular, never delete a stale claimant in place: another contender
    // may already have observed it and be about to use it as its predecessor.
    // The chain is quarantined with the lock after the one winner moves it.
    const claimName = (predecessor: FeatureDispatchLeaseOwner | undefined) =>
      `.reclaiming-${predecessor ? Buffer.from(predecessor.token).toString('base64url') : 'ownerless'}`;
    try {
      let predecessor = existing;
      let claim = '';
      let wonClaim = false;
      // A crashed claimant becomes the next predecessor. Bound traversal by
      // claims actually present (plus our prospective claim), rather than a
      // fixed ceiling which could permanently strand a valid long chain.
      // Repeated predecessors still stop corrupt cycles without a clock read
      // or another wait budget.
      const reclaimingClaims = (await readdir(path).catch(() => [] as string[])).filter((entry) =>
        entry.startsWith('.reclaiming-'),
      );
      const visitedPredecessors = new Set<string>();
      for (let depth = 0; depth < reclaimingClaims.length + 1; depth += 1) {
        const predecessorKey = predecessor?.token ?? 'ownerless';
        if (visitedPredecessors.has(predecessorKey)) return false;
        visitedPredecessors.add(predecessorKey);
        claim = join(path, claimName(predecessor));
        const temporaryClaim = `${claim}.new-${token}`;
        try {
          await writeFile(temporaryClaim, serializedOwner, { encoding: 'utf8', flag: 'wx' });
          await link(temporaryClaim, claim);
          wonClaim = true;
          break;
        } catch (error) {
          if (!isAlreadyExists(error)) throw error;
          const claimant = parseOwner(await readFile(claim, 'utf8').catch(() => ''));
          if (!claimant || (await isLiveOwner(claimant))) return false;
          predecessor = claimant;
        } finally {
          await rm(temporaryClaim, { force: true }).catch(() => {});
        }
      }
      if (!wonClaim) return false;
      // A live or replacement owner may have appeared while we claimed the
      // directory.  Never move it unless the exact owner we inspected is
      // still present (an absent/unreadable owner is the stale value '').
      if ((await readFile(ownerPath, 'utf8').catch(() => '')) !== serialized) {
        if ((await readFile(claim, 'utf8').catch(() => '')) === serializedOwner) await unlink(claim).catch(() => {});
        return false;
      }
      const quarantine = `${path}.reclaim-${token}`;
      await rename(path, quarantine);
      await rm(quarantine, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  };
  let reclaimed = false;
  // One final acquisition slot is reserved for the lock we just reclaimed.
  // It adds no delay, so the wait remains the fixed `attempts - 1` retry
  // delays derived above and reclamation never starts a second wait budget.
  for (let attempt = 0; attempt < attempts + 1; attempt += 1) {
    try {
      await mkdir(dirname(path), { recursive: true });
      // Build a complete owner directory off-name, then publish it with one
      // rename. A crash can leave only a disposable temp directory, never a
      // canonical lock with no owner.
      const temporary = `${path}.new-${token}`;
      await rm(temporary, { recursive: true, force: true });
      await mkdir(temporary);
      await writeFile(join(temporary, MARKER_MUTATION_OWNER_FILE), serializedOwner, { encoding: 'utf8', flag: 'wx' });
      await rename(temporary, path);
      return {
        async release() {
          try {
            if ((await readFile(ownerPath, 'utf8')) !== serializedOwner) return;
            // Detach our exact directory before recursive deletion. A later
            // cleanup can then never reach a new lock published at `path`.
            const retired = `${path}.release-${token}`;
            await rename(path, retired);
            await rm(retired, { recursive: true, force: true });
          } catch {
            // A missing or replaced lock is no longer ours to release.
          }
        },
      };
    } catch (error) {
      if (!isAlreadyExists(error)) return undefined;
      // The final slot is still an acquisition attempt after a successful
      // reclaim.  Keeping it in this loop makes the whole operation bounded
      // by its fixed retry count rather than recursing into a fresh budget.
      if (reclaimed) return undefined;
      if (attempt + 1 === attempts) {
        if (await reclaim()) {
          reclaimed = true;
          continue;
        }
        return undefined;
      }
      await sleep(MARKER_MUTATION_RETRY_MS);
    }
  }
  return undefined;
}

function ownerPath(leasePath: string): string {
  return join(leasePath, OWNER_FILE);
}

function recoveryClaimPath(leasePath: string): string {
  return join(leasePath, RECOVERY_CLAIM_FILE);
}

function isAlreadyExists(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EEXIST' || code === 'ENOTEMPTY';
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function isOwner(value: unknown): value is FeatureDispatchLeaseOwner {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const owner = value as Record<string, unknown>;
  return (
    typeof owner.host === 'string' &&
    owner.host.length > 0 &&
    Number.isInteger(owner.pid) &&
    (owner.pid as number) > 0 &&
    typeof owner.processStartTime === 'string' &&
    owner.processStartTime.length > 0 &&
    typeof owner.token === 'string' &&
    owner.token.length > 0 &&
    typeof owner.purpose === 'string' &&
    owner.purpose.length > 0
  );
}

function parseOwner(serialized: string): FeatureDispatchLeaseOwner | undefined {
  try {
    const parsed: unknown = JSON.parse(serialized);
    return isOwner(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function linuxProcessStartTime(pid: number): Promise<string | undefined> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    // The executable name is parenthesized and may itself contain spaces. Field
    // 22 is therefore index 19 only after the final closing parenthesis.
    return stat
      .slice(stat.lastIndexOf(') ') + 2)
      .trim()
      .split(/\s+/)[19];
  } catch {
    return undefined;
  }
}

async function writeOwner(path: string, serializedOwner: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, serializedOwner, { encoding: 'utf8', flag: 'wx' });
    // `link` publishes only if the owner name remains absent. A delayed writer
    // cannot replace a record another contender has already made visible.
    await link(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function removeOwnedRecoveryClaim(path: string, serializedClaim: string): Promise<void> {
  try {
    if ((await readFile(path, 'utf8')) === serializedClaim) await unlink(path);
  } catch {
    // A changed or already-consumed claim is owned by another recovery attempt.
  }
}

/**
 * Acquire the one durable dispatch lease for a feature, rooted at the shared
 * repository rather than a disposable worktree. Stale recovery is guarded by
 * an exclusive claim and a byte-for-byte revalidation before quarantine.
 */
export async function acquireFeatureDispatchLease(
  repositoryRoot: string,
  slug: string,
  purpose: string,
  options: FeatureDispatchLeaseOptions = {},
): Promise<FeatureDispatchLeaseAcquireResult> {
  const leasePath = featureDispatchLeasePath(repositoryRoot, slug);
  const hostname = options.hostname ?? localHostname;
  const pid = options.pid ?? process.pid;
  const processStartTime = options.processStartTime ?? linuxProcessStartTime;
  const newToken = options.newToken ?? randomUUID;
  const startTime = await processStartTime(pid);
  if (startTime === undefined) {
    return { kind: 'unavailable', message: 'cannot determine feature dispatch owner process start time' };
  }

  const owner: FeatureDispatchLeaseOwner = {
    host: hostname(),
    pid,
    processStartTime: startTime,
    token: newToken(),
    purpose,
  };
  const serializedOwner = JSON.stringify(owner);

  async function release(): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
      if ((await readFile(ownerPath(leasePath), 'utf8')) !== serializedOwner) {
        return { ok: false, message: 'Feature dispatch lease ownership was lost before release' };
      }
      try {
        await readFile(recoveryClaimPath(leasePath), 'utf8');
        return { ok: false, message: 'Feature dispatch lease recovery is in progress' };
      } catch (error) {
        if (!isMissing(error))
          return { ok: false, message: `Unable to inspect feature dispatch lease recovery: ${String(error)}` };
      }
      await rm(leasePath, { recursive: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, message: `Unable to release feature dispatch lease: ${String(error)}` };
    }
  }

  for (;;) {
    try {
      await mkdir(dirname(leasePath), { recursive: true });
      await mkdir(leasePath);
      try {
        await writeOwner(ownerPath(leasePath), serializedOwner);
      } catch (error) {
        await rm(leasePath, { recursive: true, force: true }).catch(() => undefined);
        return { kind: 'unavailable', message: `Unable to record feature dispatch lease owner: ${String(error)}` };
      }
      return { kind: 'acquired', lease: { release } };
    } catch (error) {
      if (!isAlreadyExists(error)) {
        return { kind: 'unavailable', message: `Unable to acquire feature dispatch lease: ${String(error)}` };
      }
    }

    let serializedPreviousOwner: string;
    try {
      serializedPreviousOwner = await readFile(ownerPath(leasePath), 'utf8');
    } catch {
      return { kind: 'unreadable-owner', leasePath };
    }
    const previousOwner = parseOwner(serializedPreviousOwner);
    if (previousOwner === undefined) return { kind: 'unreadable-owner', leasePath };

    const observedStartTime = previousOwner.host === hostname() ? await processStartTime(previousOwner.pid) : undefined;
    if (observedStartTime === previousOwner.processStartTime) {
      return { kind: 'live-owner', owner: previousOwner };
    }

    const claim: RecoveryClaim = { pid, token: newToken(), ownerToken: previousOwner.token };
    const serializedClaim = JSON.stringify(claim);
    const claimPath = recoveryClaimPath(leasePath);
    try {
      await writeFile(claimPath, serializedClaim, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if (isAlreadyExists(error)) return { kind: 'recovery-in-progress', leasePath };
      if (isMissing(error)) continue;
      return { kind: 'unavailable', message: `Unable to claim stale feature dispatch lease: ${String(error)}` };
    }

    try {
      const [confirmedOwner, confirmedClaim] = await Promise.all([
        readFile(ownerPath(leasePath), 'utf8'),
        readFile(claimPath, 'utf8'),
      ]);
      if (confirmedOwner !== serializedPreviousOwner || confirmedClaim !== serializedClaim) {
        await removeOwnedRecoveryClaim(claimPath, serializedClaim);
        return { kind: 'recovery-in-progress', leasePath };
      }
      const quarantined = `${leasePath}.stale.${pid}.${newToken()}`;
      await rename(leasePath, quarantined);
      await rm(quarantined, { recursive: true, force: true });
    } catch (error) {
      await removeOwnedRecoveryClaim(claimPath, serializedClaim);
      if (isMissing(error)) continue;
      return { kind: 'unavailable', message: `Unable to reclaim feature dispatch lease: ${String(error)}` };
    }
  }
}
