import { execFile } from 'node:child_process';

export const OOM_EVIDENCE_TIMEOUT_MS = 5_000;
/** Bounded explicitly so busy hosts cannot turn the default 1 MiB into a timeout-shaped failure. */
export const OOM_EVIDENCE_MAX_BUFFER = 16 * 1024 * 1024;

export interface OomEvidenceInput {
  readonly pid: number;
  readonly windowStart: Date;
  readonly controlGroupPath?: string;
}

export interface JournalRunner {
  (
    program: string,
    args: readonly string[],
    options: { readonly timeoutMs: number; readonly maxBuffer: number },
  ): Promise<{ readonly stdout: string }>;
}

export type OomEvidence =
  | { readonly kind: 'evidence'; readonly killer: 'kernel'; readonly memoryKb?: number }
  | { readonly kind: 'evidence'; readonly killer: 'systemd-oomd' }
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable'; readonly reason: string };

export type OomDeathAttribution =
  | { readonly cause: 'oom-kill'; readonly killer: 'kernel' | 'systemd-oomd'; readonly oomRss?: number }
  | { readonly cause: 'unexplained' }
  | { readonly cause: 'unconfirmed'; readonly reason: string };

/** Converts journal evidence into the shared death-event vocabulary. */
export function deathAttributionFromOomEvidence(evidence: OomEvidence): OomDeathAttribution {
  if (evidence.kind === 'evidence') {
    return {
      cause: 'oom-kill',
      killer: evidence.killer,
      ...(evidence.killer === 'kernel' && evidence.memoryKb !== undefined ? { oomRss: evidence.memoryKb * 1024 } : {}),
    };
  }
  return evidence.kind === 'none' ? { cause: 'unexplained' } : { cause: 'unconfirmed', reason: evidence.reason };
}

function productionJournalRunner(
  program: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number },
): Promise<{ readonly stdout: string }> {
  return new Promise((resolve, reject) => {
    if (process.env.AI_CONDUCTOR_NO_REAL_EXEC === '1') {
      reject(Object.assign(new Error('journal reader disabled in tests'), { code: 'ENOENT' }));
      return;
    }
    execFile(program, [...args], { timeout: options.timeoutMs, maxBuffer: options.maxBuffer }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      resolve({ stdout: String(stdout) });
    });
  });
}

function escaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function datedAfterWindow(line: string, windowStart: Date): boolean {
  const timestamp = line.match(/^(\S+)/)?.[1];
  if (timestamp === undefined) return false;
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) && parsed >= windowStart.getTime();
}

function kernelEvidence(line: string, pid: number): OomEvidence | undefined {
  const killed = new RegExp(`\\bKilled process ${pid} \\(`).test(line);
  if (!killed) return undefined;
  const memoryKb = line.match(/\banon-rss:(\d+)kB\b/)?.[1];
  return {
    kind: 'evidence',
    killer: 'kernel',
    ...(memoryKb === undefined ? {} : { memoryKb: Number(memoryKb) }),
  };
}

function systemdOomdEvidence(line: string, controlGroupPath: string | undefined): OomEvidence | undefined {
  if (controlGroupPath === undefined) return undefined;
  const expression = new RegExp(`\\bKilled ${escaped(controlGroupPath)} due to memory pressure\\b`);
  return expression.test(line) ? { kind: 'evidence', killer: 'systemd-oomd' } : undefined;
}

function unreadableReason(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === 'ENOENT') return 'journal reader is missing';
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'journal reader exceeded its output buffer';
  if (
    code === 'ETIMEDOUT' ||
    (typeof error === 'object' && error !== null && (error as { killed?: unknown }).killed === true)
  ) {
    return 'journal reader exceeded five seconds';
  }
  if (typeof code === 'number') return `journal reader exited with exit code ${code}`;
  return 'journal reader could not be read';
}

/**
 * Reads journal evidence through an injectable process boundary.  The adapter
 * never throws: callers distinguish an empty readable result from an
 * unavailable journal and can still settle the observed process exit.
 */
export async function readOomEvidence(
  input: OomEvidenceInput,
  runner: JournalRunner = productionJournalRunner,
): Promise<OomEvidence> {
  try {
    const { stdout } = await runner(
      'journalctl',
      [
        '--no-pager',
        '--output=short-iso-precise',
        '--since',
        input.windowStart.toISOString(),
        '_TRANSPORT=kernel',
        '+',
        '_SYSTEMD_UNIT=systemd-oomd.service',
      ],
      { timeoutMs: OOM_EVIDENCE_TIMEOUT_MS, maxBuffer: OOM_EVIDENCE_MAX_BUFFER },
    );
    for (const line of stdout.split('\n')) {
      if (!datedAfterWindow(line, input.windowStart)) continue;
      const kernel = kernelEvidence(line, input.pid);
      if (kernel !== undefined) return kernel;
      const systemdOomd = systemdOomdEvidence(line, input.controlGroupPath);
      if (systemdOomd !== undefined) return systemdOomd;
    }
    return { kind: 'none' };
  } catch (error) {
    return { kind: 'unreadable', reason: unreadableReason(error) };
  }
}
