import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface RelevantInputIdentity {
  readonly path: string;
  readonly digest?: string;
  readonly kind: 'present' | 'absent';
}

const DIGEST = /^sha256:[a-f0-9]{64}$/;

/** The persisted form is deliberately parsed and written in one place. */
export function formatRelevantInputIdentity(path: string, contents: string): string {
  return `${path}@sha256:${createHash('sha256').update(contents, 'utf8').digest('hex')}`;
}

export function unavailableRelevantInputIdentity(path: string): string {
  return `${path}@unavailable`;
}

/** A derived optional document was observed absent, which is stable authority
 * until (and only until) that path appears.  This is distinct from a read
 * failure and from a required declared input. */
export function absentRelevantInputIdentity(path: string): string {
  return `${path}@absent`;
}

export function parseRelevantInputIdentity(value: unknown): RelevantInputIdentity | null {
  if (typeof value !== 'string') return null;
  const separator = value.lastIndexOf('@');
  const path = separator > 0 ? value.slice(0, separator) : '';
  const digest = separator > 0 ? value.slice(separator + 1) : '';
  if (!path || path.startsWith('/') || path.split('/').includes('..')) return null;
  if (digest === 'absent') return { path, kind: 'absent' };
  if (!DIGEST.test(digest)) return null;
  return { path, digest, kind: 'present' };
}

export async function currentRelevantInputIdentity(projectRoot: string, path: string): Promise<string | null> {
  try {
    return formatRelevantInputIdentity(path, await readFile(join(projectRoot, path), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return absentRelevantInputIdentity(path);
    return null;
  }
}
