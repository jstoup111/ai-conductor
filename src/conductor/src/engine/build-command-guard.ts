import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

import type { GitRunner } from './pr-labels.js';

const GUARD_FILE = 'ai-conductor-build-command-guard.json';

export interface BuildCommandGuardIdentity {
  readonly owner: string;
  readonly command: string;
  readonly branch: string;
  readonly child?: number;
}

export interface BuildCommandGuardRecord extends BuildCommandGuardIdentity {
  readonly version: 1;
  readonly claimedAt: string;
}

export type BuildCommandGuardInspection =
  | { kind: 'absent' }
  | { kind: 'retained'; record: BuildCommandGuardRecord }
  | { kind: 'malformed'; reason: string }
  | { kind: 'unreadable'; reason: string };

/** A claim is acquired only by the call which created the durable record. */
export type BuildCommandGuardClaim =
  | BuildCommandGuardInspection
  | { kind: 'acquired'; record: BuildCommandGuardRecord }
  | { kind: 'claim-failed'; reason: string };

export type BuildCommandGuardPath = { kind: 'resolved'; path: string } | { kind: 'discovery-failed'; reason: string };

function isRecord(value: unknown): value is BuildCommandGuardRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    record.version === 1 &&
    typeof record.owner === 'string' &&
    record.owner.length > 0 &&
    typeof record.command === 'string' &&
    record.command.length > 0 &&
    typeof record.branch === 'string' &&
    record.branch.length > 0 &&
    typeof record.claimedAt === 'string' &&
    record.claimedAt.length > 0 &&
    (record.child === undefined || (Number.isInteger(record.child) && (record.child as number) > 0))
  );
}

/** Resolve a worktree-local Git path rather than assuming `.git` is a directory. */
export async function resolveBuildCommandGuardPath(
  projectRoot: string,
  git: GitRunner,
): Promise<BuildCommandGuardPath> {
  try {
    const result = await git(['rev-parse', '--git-path', GUARD_FILE], { cwd: projectRoot });
    const path = result.stdout.trim();
    if (!path) return { kind: 'discovery-failed', reason: 'Git returned an empty guard path' };
    return { kind: 'resolved', path: isAbsolute(path) ? path : join(projectRoot, path) };
  } catch (error) {
    return { kind: 'discovery-failed', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Compatibility seam for callers that only need to know whether a path exists. */
export async function buildCommandGuardPath(projectRoot: string, git: GitRunner): Promise<string | undefined> {
  const result = await resolveBuildCommandGuardPath(projectRoot, git);
  return result.kind === 'resolved' ? result.path : undefined;
}

export async function inspectBuildCommandGuard(path: string): Promise<BuildCommandGuardInspection> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { kind: 'absent' };
    return { kind: 'unreadable', reason: error instanceof Error ? error.message : String(error) };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed)
      ? { kind: 'retained', record: parsed }
      : { kind: 'malformed', reason: 'guard record does not have the required identity fields' };
  } catch (error) {
    return { kind: 'malformed', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Claim exclusively. A retained or unreadable record never gets overwritten. */
export async function claimBuildCommandGuard(
  path: string,
  identity: BuildCommandGuardIdentity,
  now = new Date(),
): Promise<BuildCommandGuardClaim> {
  const record: BuildCommandGuardRecord = { version: 1, ...identity, claimedAt: now.toISOString() };
  try {
    await mkdir(dirname(path), { recursive: true });
  } catch (error) {
    return { kind: 'claim-failed', reason: error instanceof Error ? error.message : String(error) };
  }
  try {
    await writeFile(path, `${JSON.stringify(record)}\n`, { encoding: 'utf8', flag: 'wx' });
    return { kind: 'acquired', record };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return inspectBuildCommandGuard(path);
    return { kind: 'claim-failed', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Only the exact owner that claimed the record can release it. */
export async function releaseBuildCommandGuard(
  path: string,
  owner: string,
  expected?: BuildCommandGuardRecord,
): Promise<BuildCommandGuardInspection> {
  const inspection = await inspectBuildCommandGuard(path);
  if (inspection.kind !== 'retained') return inspection;
  if (inspection.record.owner !== owner) {
    return { kind: 'malformed', reason: 'guard owner does not match the releasing owner' };
  }
  if (expected !== undefined && JSON.stringify(inspection.record) !== JSON.stringify(expected)) {
    return { kind: 'malformed', reason: 'guard record changed before exclusive release' };
  }
  try {
    await unlink(path);
    return { kind: 'absent' };
  } catch (error) {
    return { kind: 'unreadable', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** A completion path may continue only when no command writer is retained. */
export function retainedBuildCommandGuardReason(inspection: BuildCommandGuardInspection): string | undefined {
  switch (inspection.kind) {
    case 'absent':
      return undefined;
    case 'retained':
      return `retained command writer (${inspection.record.command}) owned by ${inspection.record.owner}`;
    case 'malformed':
    case 'unreadable':
      return `indeterminate command writer guard: ${inspection.reason}`;
  }
}
