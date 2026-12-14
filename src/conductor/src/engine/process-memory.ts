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

/** Reads the Linux process table. Callers inject this seam in every test. */
export const readProcessMemory: ProcessMemoryReader = async (pid) => {
  try {
    const status = await readFile(`/proc/${pid}/status`, 'utf8');
    return parseLinuxProcessMemory(status);
  } catch {
    return undefined;
  }
};
