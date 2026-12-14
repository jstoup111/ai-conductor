// Covers: task:2
import { describe, expect, it } from 'vitest';
import { parseLinuxProcessMemory } from '../../src/engine/process-memory.js';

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
});
