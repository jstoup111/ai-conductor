// Covers: task:2
import { describe, expect, it } from 'vitest';
import {
  parseLinuxControlGroup,
  parseLinuxProcessMemory,
  readLinuxProcessMemory,
} from '../../src/engine/process-memory.js';

describe('parseLinuxProcessMemory', () => {
  it('reads resident and peak resident memory from a process status record', () => {
    expect(parseLinuxProcessMemory('Name:\tnode\nVmRSS:\t  123 kB\nVmHWM:\t456 kB\n')).toEqual({
      rss: 123 * 1024,
      peakRss: 456 * 1024,
    });
  });

  it('returns undefined when resident memory is unavailable', () => {
    expect(parseLinuxProcessMemory('Name:\tnode\n')).toBeUndefined();
  });

  it('reads the unified control group through the injected process-file boundary', async () => {
    const read = async (path: string): Promise<string> =>
      path.endsWith('/status') ? 'VmRSS:\t  123 kB\n' : '0::/user.slice/app.scope\n';
    await expect(readLinuxProcessMemory(42, read)).resolves.toEqual({
      rss: 123 * 1024,
      controlGroup: '/user.slice/app.scope',
    });
    expect(parseLinuxControlGroup('12:memory:/legacy\n')).toBeUndefined();
  });
});
