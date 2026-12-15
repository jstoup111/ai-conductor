import { readFile } from 'node:fs/promises';

export interface ProcessMemory {
  readonly rss: number;
  readonly peakRss?: number;
  readonly controlGroup?: string;
}

export type ProcessMemoryReader = (pid: number) => Promise<ProcessMemory | undefined>;

function kibibytes(status: string, field: 'VmRSS' | 'VmHWM'): number | undefined {
  const value = status.match(new RegExp(`^${field}:\\s*(\\d+)\\s*kB`, 'm'))?.[1];
  return value === undefined ? undefined : Number(value) * 1024;
}

export function parseLinuxProcessMemory(status: string): ProcessMemory | undefined {
  const rss = kibibytes(status, 'VmRSS');
  if (rss === undefined) return undefined;
  const peakRss = kibibytes(status, 'VmHWM');
  return { rss, ...(peakRss === undefined ? {} : { peakRss }) };
}

/** The unified cgroup v2 path is the only form systemd-oomd names in its
 * journal messages.  A process can be outside a readable cgroup hierarchy,
 * which is observationally equivalent to having no control-group evidence. */
export function parseLinuxControlGroup(cgroup: string): string | undefined {
  const unified = cgroup.match(/^0::\/(.+)$/m)?.[1];
  return unified === undefined ? undefined : `/${unified}`;
}

export async function readLinuxProcessMemory(
  pid: number,
  read: (path: string, encoding: 'utf8') => Promise<string> = readFile,
): Promise<ProcessMemory | undefined> {
  try {
    const status = await read(`/proc/${pid}/status`, 'utf8');
    const memory = parseLinuxProcessMemory(status);
    if (memory === undefined) return undefined;
    const controlGroup = await read(`/proc/${pid}/cgroup`, 'utf8')
      .then(parseLinuxControlGroup)
      .catch(() => undefined);
    return { ...memory, ...(controlGroup === undefined ? {} : { controlGroup }) };
  } catch {
    return undefined;
  }
}

/** Reads the Linux process table. Callers inject this seam in every test. */
export const readProcessMemory: ProcessMemoryReader = async (pid) => {
  return readLinuxProcessMemory(pid);
};
