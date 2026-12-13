import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StepName } from '../types/index.js';
import type { ChildId } from './child-context.js';
import { FEATURE_EVENT_LOG_PATH } from './event-persister.js';

const MAX_EARLIER_HALT_REASONS = 5;

/**
 * Returns recent distinct halt reasons for one BUILD execution context. Event
 * history is advisory remediation input, so an unavailable or malformed ledger
 * contributes no reasons rather than blocking the current run.
 */
export async function readEarlierHaltReasons(projectRoot: string, step: StepName, child?: ChildId): Promise<string[]> {
  let content: string;
  try {
    content = await readFile(join(projectRoot, FEATURE_EVENT_LOG_PATH), 'utf8');
  } catch {
    return [];
  }

  const reasons: string[] = [];
  const seen = new Set<string>();
  for (const line of content.split('\n').reverse()) {
    if (!line.trim()) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const record = event as Record<string, unknown> | null;
    if (
      event === null ||
      typeof event !== 'object' ||
      Array.isArray(event) ||
      typeof record?.type !== 'string' ||
      typeof record.step !== 'string' ||
      typeof record.reason !== 'string' ||
      record.type !== 'loop_halt' ||
      record.step !== step ||
      record.child !== child ||
      (record.child !== undefined && typeof record.child !== 'number')
    ) {
      continue;
    }
    if (seen.has(record.reason)) continue;
    seen.add(record.reason);
    reasons.push(record.reason);
    if (reasons.length === MAX_EARLIER_HALT_REASONS) break;
  }
  return reasons;
}
