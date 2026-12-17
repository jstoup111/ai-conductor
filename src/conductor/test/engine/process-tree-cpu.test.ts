import { describe, expect, it } from 'vitest';

import {
  createLinuxProcessTreeCpuSampler,
  createMacOsProcessTreeCpuSampler,
  createProcessTreeCpuSampler,
} from '../../src/engine/process-tree-cpu.js';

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
      readStat: async () => {
        throw new Error('proc unavailable');
      },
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

describe('createMacOsProcessTreeCpuSampler', () => {
  // Covers: task:5
  it('sums CPU time from the root and every descendant in ps output', async () => {
    const sampler = createMacOsProcessTreeCpuSampler({
      run: async () => ['101 1 00:00.00', '102 101 01:30.50', '103 102 00:29.50', '104 1 09:00.00'].join('\n'),
    });

    await expect(sampler.sample(101)).resolves.toBe(120);
  });

  // Covers: task:5
  it('returns unknown for failed, malformed, or missing-root ps output', async () => {
    const failed = createMacOsProcessTreeCpuSampler({
      run: async () => {
        throw new Error('ps unavailable');
      },
    });
    const malformed = createMacOsProcessTreeCpuSampler({ run: async () => '101 1 not-a-duration' });
    const missingRoot = createMacOsProcessTreeCpuSampler({ run: async () => '102 1 00:01.00' });

    await expect(failed.sample(101)).resolves.toBe('unknown');
    await expect(malformed.sample(101)).resolves.toBe('unknown');
    await expect(missingRoot.sample(101)).resolves.toBe('unknown');
  });
});

describe('createProcessTreeCpuSampler', () => {
  // Covers: task:5
  it('selects samplers by platform and keeps unsupported platforms unknown', async () => {
    const dependencies = {
      linuxReader: {
        listProcessIds: async () => [101],
        readStat: async () => stat(101, 1, 100),
      },
      macOsRunner: { run: async () => '101 1 00:01.00' },
    };
    const linux = createProcessTreeCpuSampler('linux', dependencies);
    const macOs = createProcessTreeCpuSampler('darwin', dependencies);
    const unsupported = createProcessTreeCpuSampler('win32', dependencies);

    await expect(linux.sample(101)).resolves.toBe(1);
    await expect(macOs.sample(101)).resolves.toBe(1);
    await expect(unsupported.sample(101)).resolves.toBe('unknown');
  });
});
