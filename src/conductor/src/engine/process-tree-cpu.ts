import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const UNKNOWN_PROCESS_TREE_CPU = 'unknown' as const;

export type ProcessTreeCpuSample = number | typeof UNKNOWN_PROCESS_TREE_CPU;

/** Samples accumulated CPU time for an engine-owned process and its live descendants. */
export interface ProcessTreeCpuSampler {
  sample(processId: number): Promise<ProcessTreeCpuSample>;
}

/** Injectable Linux process-table boundary. */
export interface LinuxProcReader {
  listProcessIds(): Promise<readonly number[]>;
  readStat(processId: number): Promise<string | undefined>;
}

interface ProcessStat {
  processId: number;
  parentProcessId: number;
  cpuTicks: number;
}

const DEFAULT_CLOCK_TICKS_PER_SECOND = 100;

/**
 * Creates a Linux sampler from a `/proc` reader. Reads are injected so callers
 * can keep process-table access outside their test boundary.
 */
export function createLinuxProcessTreeCpuSampler(
  reader: LinuxProcReader = nativeLinuxProcReader,
  clockTicksPerSecond = DEFAULT_CLOCK_TICKS_PER_SECOND,
): ProcessTreeCpuSampler {
  return {
    async sample(processId: number): Promise<ProcessTreeCpuSample> {
      if (!Number.isInteger(processId) || processId <= 0 || !Number.isFinite(clockTicksPerSecond) || clockTicksPerSecond <= 0) {
        return UNKNOWN_PROCESS_TREE_CPU;
      }

      try {
        const root = parseLinuxStat(processId, await reader.readStat(processId));
        if (!root) return UNKNOWN_PROCESS_TREE_CPU;

        const processes = new Map<number, ProcessStat>([[processId, root]]);
        for (const candidateId of await reader.listProcessIds()) {
          if (!Number.isInteger(candidateId) || candidateId <= 0 || candidateId === processId) continue;
          const raw = await reader.readStat(candidateId);
          // A process can exit between listing `/proc` and reading its stat.
          // It is no longer live, so it contributes nothing to this sample.
          if (raw === undefined) continue;
          const candidate = parseLinuxStat(candidateId, raw);
          if (!candidate) return UNKNOWN_PROCESS_TREE_CPU;
          processes.set(candidateId, candidate);
        }

        const descendants = new Set<number>([processId]);
        const pending = [processId];
        while (pending.length > 0) {
          const parentId = pending.pop();
          for (const candidate of processes.values()) {
            if (candidate.parentProcessId === parentId && !descendants.has(candidate.processId)) {
              descendants.add(candidate.processId);
              pending.push(candidate.processId);
            }
          }
        }

        let totalTicks = 0;
        for (const descendantId of descendants) totalTicks += processes.get(descendantId)?.cpuTicks ?? 0;
        return totalTicks / clockTicksPerSecond;
      } catch {
        return UNKNOWN_PROCESS_TREE_CPU;
      }
    },
  };
}

function parseLinuxStat(expectedProcessId: number, raw: string | undefined): ProcessStat | undefined {
  if (!raw) return undefined;
  const commandEnd = raw.lastIndexOf(')');
  if (commandEnd < 1) return undefined;

  const processId = Number(raw.slice(0, raw.indexOf(' ')));
  const fields = raw.slice(commandEnd + 1).trim().split(/\s+/);
  const parentProcessId = Number(fields[1]);
  const userTicks = Number(fields[11]);
  const systemTicks = Number(fields[12]);
  if (
    processId !== expectedProcessId ||
    !Number.isInteger(parentProcessId) ||
    !Number.isFinite(userTicks) ||
    !Number.isFinite(systemTicks)
  ) {
    return undefined;
  }

  return { processId, parentProcessId, cpuTicks: userTicks + systemTicks };
}

const nativeLinuxProcReader: LinuxProcReader = {
  async listProcessIds(): Promise<readonly number[]> {
    const entries = await readdir('/proc', { withFileTypes: true });
    return entries.flatMap((entry) => entry.isDirectory() && /^\d+$/.test(entry.name) ? [Number(entry.name)] : []);
  },
  async readStat(processId: number): Promise<string | undefined> {
    try {
      return await readFile(join('/proc', String(processId), 'stat'), 'utf8');
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  },
};
