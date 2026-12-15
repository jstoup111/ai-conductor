import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConductorEvent } from '../types/events.js';
import { deathAttributionFromOomEvidence, readOomEvidence, type JournalRunner } from './oom-evidence.js';
import { readLastExit } from './daemon-ledger-readers.js';

export const DAEMON_LEDGER_TAIL_BYTES = 4 * 1024 * 1024;

type Sample = Extract<ConductorEvent, { type: 'daemon_memory_sample' }> & { ts?: string };
type Death = Extract<ConductorEvent, { type: 'process_death_attributed' }>;

/** Read only the final bounded portion: an ever-growing daemon ledger must not
 * make startup latency or memory usage grow with daemon lifetime. */
export async function readDaemonLedgerTail(path: string, maxBytes = DAEMON_LEDGER_TAIL_BYTES): Promise<string> {
  try {
    const file = await open(path, 'r');
    try {
      const size = (await file.stat()).size;
      const length = Math.min(size, maxBytes);
      const data = Buffer.alloc(length);
      await file.read(data, 0, length, Math.max(0, size - length));
      const text = data.toString('utf8');
      return size > length ? text.slice(text.indexOf('\n') + 1) : text;
    } finally {
      await file.close();
    }
  } catch {
    return '';
  }
}

function validSample(value: Record<string, unknown>): value is Sample {
  return (
    value.type === 'daemon_memory_sample' &&
    typeof value.pid === 'number' &&
    Number.isInteger(value.pid) &&
    typeof value.rss === 'number' &&
    Number.isFinite(value.rss) &&
    typeof value.boundary === 'string' &&
    ['started', 'completed', 'interval', 'shutdown'].includes(value.boundary) &&
    typeof value.ts === 'string' &&
    Number.isFinite(Date.parse(value.ts))
  );
}

function validDeath(value: Record<string, unknown>): value is Death {
  return value.type === 'process_death_attributed' && value.process === 'daemon' && typeof value.pid === 'number';
}

function records(tail: string): Array<Sample | Death> {
  const result: Array<Sample | Death> = [];
  for (const line of tail.split('\n')) {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (validSample(parsed) || validDeath(parsed)) result.push(parsed as Sample | Death);
    } catch {
      /* corrupt records are observationally irrelevant */
    }
  }
  return result;
}

export interface PreviousDaemonAttributionOptions {
  projectRoot: string;
  currentPid: number;
  emit: (event: Death) => Promise<void>;
  readTail?: (path: string, maxBytes: number) => Promise<string>;
  /** Injectable ledger boundary so attribution can be exercised without a daemon filesystem. */
  readExit?: typeof readLastExit;
  readEvidence?: typeof readOomEvidence;
  journalRunner?: JournalRunner;
}

/** Attribute one predecessor, if the bounded canonical ledger establishes one.
 * Failures deliberately degrade to an unconfirmed event rather than blocking
 * daemon startup. */
export async function attributePreviousDaemonDeath(options: PreviousDaemonAttributionOptions): Promise<void> {
  const tail = await (options.readTail ?? readDaemonLedgerTail)(
    join(options.projectRoot, '.daemon', 'events.jsonl'),
    DAEMON_LEDGER_TAIL_BYTES,
  );
  const all = records(tail);
  const samples = all.filter(
    (entry): entry is Sample =>
      entry.type === 'daemon_memory_sample' &&
      (entry.source === undefined || entry.source === 'daemon') &&
      entry.pid !== options.currentPid,
  );
  const previous = samples.at(-1);
  if (
    !previous ||
    previous.boundary === 'shutdown' ||
    !samples.some((sample) => sample.pid === previous.pid && sample.boundary === 'interval')
  )
    return;
  // Step-boundary samples intentionally omit cgroup data.  Keep their RSS and
  // timestamp as the latest observation, but recover the most recent cgroup
  // seen for this predecessor pid so systemd-oomd evidence remains searchable.
  const controlGroupPath = [...samples]
    .reverse()
    .find((sample) => sample.pid === previous.pid && sample.controlGroup !== undefined)?.controlGroup;
  const at = new Date(previous.ts!);
  if (
    all
      .slice(all.lastIndexOf(previous) + 1)
      .some(
        (entry) =>
          entry.type === 'process_death_attributed' && entry.process === 'daemon' && entry.pid === previous.pid,
      )
  )
    return;
  const exit = await (options.readExit ?? readLastExit)(options.projectRoot, previous.pid);
  const witness =
    'event' in exit && exit.event !== null && Date.parse(exit.event.at) >= at.getTime() ? exit.event : null;
  const common = {
    type: 'process_death_attributed' as const,
    process: 'daemon' as const,
    pid: previous.pid,
    ...(witness?.signal === undefined ? {} : { signal: witness.signal }),
    ...(witness?.code === undefined ? {} : { code: witness.code }),
    lastRss: previous.rss,
    lastRssAt: at.toISOString(),
  };
  if (witness?.code === 134 || witness?.signal === 'SIGABRT') {
    await options.emit({ ...common, cause: 'heap-exhaustion' });
    return;
  }
  const evidence = await (options.readEvidence ?? readOomEvidence)(
    { pid: previous.pid, windowStart: at, controlGroupPath },
    options.journalRunner,
  );
  await options.emit({ ...common, ...deathAttributionFromOomEvidence(evidence) });
}
