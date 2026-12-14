import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface RelevantInputIdentity {
  readonly path: string;
  readonly digest: string;
}

const DIGEST = /^sha256:[a-f0-9]{64}$/;

/** The persisted form is deliberately parsed and written in one place. */
export function formatRelevantInputIdentity(path: string, contents: string): string {
  return `${path}@sha256:${createHash('sha256').update(contents, 'utf8').digest('hex')}`;
}

export function unavailableRelevantInputIdentity(path: string): string {
  return `${path}@unavailable`;
}

export function parseRelevantInputIdentity(value: unknown): RelevantInputIdentity | null {
  if (typeof value !== 'string') return null;
  const separator = value.lastIndexOf('@');
  const path = separator > 0 ? value.slice(0, separator) : '';
  const digest = separator > 0 ? value.slice(separator + 1) : '';
  if (!path || path.startsWith('/') || path.split('/').includes('..') || !DIGEST.test(digest)) return null;
  return { path, digest };
}

export async function currentRelevantInputIdentity(projectRoot: string, path: string): Promise<string | null> {
  try {
    return formatRelevantInputIdentity(path, await readFile(join(projectRoot, path), 'utf8'));
  } catch {
    return null;
  }
}
