import { describe, expect, it } from 'vitest';

import { createLinuxProcessTreeCpuSampler } from '../../src/engine/process-tree-cpu.js';

const stat = (pid: number, parentPid: number, userTicks: number, systemTicks = 0, command = 'provider') =>
  `${pid} (${command}) S ${parentPid} 0 0 0 0 0 0 0 0 0 ${userTicks} ${systemTicks} 0 0 0 0 0`;

describe('createLinuxProcessTreeCpuSampler', () => {
  // Covers: task:4
  it('sums CPU time from the root and every descendant', async () => {
    const entries = new Map([
      [101, stat(101, 1, 0)],
      [102, stat(102, 101, 150)],
      [103, stat(103, 102, 50)],
    ]);
    const sampler = createLinuxProcessTreeCpuSampler({
      listProcessIds: async () => [...entries.keys()],
      readStat: async (pid) => entries.get(pid),
    });

    await expect(sampler.sample(101)).resolves.toBe(2);
  });

  // Covers: task:4
  it('excludes processes outside the sampled process tree', async () => {
    const entries = new Map([
      [101, stat(101, 1, 25)],
      [102, stat(102, 101, 75)],
      [103, stat(103, 1, 900)],
    ]);
    const sampler = createLinuxProcessTreeCpuSampler({
      listProcessIds: async () => [...entries.keys()],
      readStat: async (pid) => entries.get(pid),
    });

    await expect(sampler.sample(101)).resolves.toBe(1);
  });

  // Covers: task:4
  it('returns unknown when the root disappears or the proc reader fails', async () => {
    const missingRoot = createLinuxProcessTreeCpuSampler({
      listProcessIds: async () => [],
      readStat: async () => undefined,
    });
    const failedRead = createLinuxProcessTreeCpuSampler({
      listProcessIds: async () => [101],
      readStat: async () => { throw new Error('proc unavailable'); },
    });

    await expect(missingRoot.sample(101)).resolves.toBe('unknown');
    await expect(failedRead.sample(101)).resolves.toBe('unknown');
  });

  // Covers: task:4
  it('parses a stat command name containing spaces and closing parentheses', async () => {
    const sampler = createLinuxProcessTreeCpuSampler({
      listProcessIds: async () => [101],
      readStat: async () => stat(101, 1, 125, 75, 'provider worker) child'),
    });

    await expect(sampler.sample(101)).resolves.toBe(2);
  });
});
