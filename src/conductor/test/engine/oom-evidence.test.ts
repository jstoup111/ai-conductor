// Covers: task:4, task:rem-prd-audit-R1, S2.1
import { describe, expect, it, vi } from 'vitest';
import {
  deathAttributionFromOomEvidence,
  OOM_EVIDENCE_MAX_BUFFER,
  OOM_EVIDENCE_TIMEOUT_MS,
  readOomEvidence,
} from '../../src/engine/oom-evidence.js';

const windowStart = new Date('2026-12-14T10:00:00.000Z');

describe('readOomEvidence', () => {
  it('maps journal results to the shared death-event vocabulary', () => {
    expect(deathAttributionFromOomEvidence({ kind: 'evidence', killer: 'kernel', memoryKb: 12 })).toEqual({
      cause: 'oom-kill',
      killer: 'kernel',
      oomRss: 12 * 1024,
    });
    expect(deathAttributionFromOomEvidence({ kind: 'evidence', killer: 'systemd-oomd' })).toEqual({
      cause: 'oom-kill',
      killer: 'systemd-oomd',
    });
    expect(deathAttributionFromOomEvidence({ kind: 'none' })).toEqual({ cause: 'unexplained' });
    expect(deathAttributionFromOomEvidence({ kind: 'unreadable', reason: 'missing' })).toEqual({
      cause: 'unconfirmed',
      reason: 'missing',
    });
  });

  it('returns kernel evidence only for the exact pid in records inside the query window', async () => {
    const runner = vi.fn().mockResolvedValue({
      stdout: [
        '2026-12-14T10:01:00+00:00 host kernel: Killed process 4242 (node-MainThread) total-vm:1kB, anon-rss:151936kB, file-rss:0kB',
        '2026-12-14T10:01:01+00:00 host kernel: Killed process 424 (node) anon-rss:99kB',
        '2026-12-14T10:01:02+00:00 host kernel: Killed process 42420 (node) anon-rss:99kB',
      ].join('\n'),
    });

    await expect(readOomEvidence({ pid: 4242, windowStart }, runner)).resolves.toEqual({
      kind: 'evidence',
      killer: 'kernel',
      memoryKb: 151936,
    });
    expect(runner).toHaveBeenCalledWith(
      'journalctl',
      [
        '--no-pager',
        '--output=short-iso-precise',
        '--since',
        windowStart.toISOString(),
        '_TRANSPORT=kernel',
        '+',
        '_SYSTEMD_UNIT=systemd-oomd.service',
      ],
      { timeoutMs: OOM_EVIDENCE_TIMEOUT_MS, maxBuffer: OOM_EVIDENCE_MAX_BUFFER },
    );
  });

  it('keeps a kill later in the same second while rejecting one before the precise bound', async () => {
    const preciseStart = new Date('2026-12-14T10:00:00.500Z');
    const runner = vi.fn().mockResolvedValue({
      stdout: [
        '2026-12-14T10:00:00.499000+00:00 host kernel: Killed process 4242 (node) anon-rss:1kB',
        '2026-12-14T10:00:00.501000+00:00 host kernel: Killed process 4242 (node) anon-rss:2kB',
      ].join('\n'),
    });
    await expect(readOomEvidence({ pid: 4242, windowStart: preciseStart }, runner)).resolves.toEqual({
      kind: 'evidence',
      killer: 'kernel',
      memoryKb: 2,
    });
  });

  it('discards matching kernel records before the query window', async () => {
    const runner = vi.fn().mockResolvedValue({
      stdout: '2026-12-14T09:59:59+00:00 host kernel: Killed process 4242 (node-MainThread) anon-rss:151936kB',
    });

    await expect(readOomEvidence({ pid: 4242, windowStart }, runner)).resolves.toEqual({ kind: 'none' });
  });

  it('matches systemd-oomd records only for the exact requested control group', async () => {
    const runner = vi.fn().mockResolvedValue({
      stdout: [
        '2026-12-14T10:01:00+00:00 host systemd-oomd[1]: Killed /user.slice/user-1000.slice/app.scope due to memory pressure.',
        '2026-12-14T10:01:01+00:00 host systemd-oomd[1]: Killed /user.slice/user-1000.slice/app.scope-extra due to memory pressure.',
      ].join('\n'),
    });

    await expect(
      readOomEvidence(
        {
          pid: 4242,
          controlGroupPath: '/user.slice/user-1000.slice/app.scope',
          windowStart,
        },
        runner,
      ),
    ).resolves.toEqual({ kind: 'evidence', killer: 'systemd-oomd' });
  });

  it.each([
    ['missing reader', Object.assign(new Error('not found'), { code: 'ENOENT' }), /missing/i],
    ['non-zero exit', Object.assign(new Error('bad exit'), { code: 2 }), /exit code 2/i],
    ['five-second timeout', Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), /five seconds/i],
    [
      'output-buffer overflow',
      Object.assign(new Error('maxBuffer exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }),
      /output buffer/i,
    ],
  ])('returns unreadable evidence when the journal reader has a %s', async (_case, failure, reason) => {
    const runner = vi.fn().mockRejectedValue(failure);

    const result = await readOomEvidence({ pid: 4242, windowStart }, runner);

    expect(result).toMatchObject({ kind: 'unreadable' });
    if (result.kind !== 'unreadable') throw new Error('expected unreadable journal result');
    expect(result.reason).toMatch(reason);
  });
});
