// Covers: task:8, task:9, task:rem-prd-audit-R4, S3.2, S3.3
import { describe, expect, it, vi } from 'vitest';
import { attributePreviousDaemonDeath, DAEMON_LEDGER_TAIL_BYTES } from '../../src/engine/daemon-death-attribution.js';

const at = '2026-12-13T12:00:00.000Z';
const sample = (overrides: Record<string, unknown> = {}) => ({
  type: 'daemon_memory_sample',
  source: 'daemon',
  boundary: 'interval',
  pid: 71,
  rss: 512 * 1024 * 1024,
  ts: at,
  controlGroup: '/daemon.scope',
  ...overrides,
});

async function attribute(
  lines: readonly Record<string, unknown>[],
  options: {
    evidence?: Parameters<typeof attributePreviousDaemonDeath>[0]['readEvidence'];
    exit?: { code: number | null; signal: string | null } | null;
    currentPid?: number;
  } = {},
) {
  const emitted: Record<string, unknown>[] = [];
  await attributePreviousDaemonDeath({
    projectRoot: '/unused',
    currentPid: options.currentPid ?? 72,
    readTail: async () => lines.map((line) => JSON.stringify(line)).join('\n'),
    emit: async (event) => {
      emitted.push(event);
    },
    readEvidence: options.evidence,
    readExit: async () => ({
      event:
        options.exit === undefined || options.exit === null
          ? null
          : {
              type: 'daemon_exited',
              pid: 71,
              at,
              ...options.exit,
            },
      skipped: 0,
    }),
  });
  return emitted;
}

describe('previous daemon death attribution', () => {
  it.each([{ boundary: 'interval' }, { boundary: 'started' }])(
    'attributes a kernel OOM death after the newest $boundary sample',
    async ({ boundary }) => {
      const readEvidence = vi.fn(async () => ({
        kind: 'evidence' as const,
        killer: 'kernel' as const,
        memoryKb: 768 * 1024,
      }));
      const emitted = await attribute([sample(), sample({ boundary })], { evidence: readEvidence });

      expect(emitted).toEqual([
        expect.objectContaining({
          type: 'process_death_attributed',
          process: 'daemon',
          pid: 71,
          cause: 'oom-kill',
          killer: 'kernel',
          lastRss: 512 * 1024 * 1024,
          lastRssAt: at,
          oomRss: 768 * 1024 * 1024,
        }),
      ]);
      expect(readEvidence).toHaveBeenCalledWith(
        expect.objectContaining({ pid: 71, windowStart: new Date(at), controlGroupPath: '/daemon.scope' }),
        undefined,
      );
    },
  );

  it('attributes systemd-oomd evidence for the predecessor control group', async () => {
    const emitted = await attribute([sample()], {
      evidence: async () => ({ kind: 'evidence', killer: 'systemd-oomd' }),
    });
    expect(emitted).toEqual([expect.objectContaining({ cause: 'oom-kill', killer: 'systemd-oomd', pid: 71 })]);
  });

  it('uses the latest predecessor control group when the newest step-boundary sample has none', async () => {
    const evidence = vi.fn(async () => ({ kind: 'evidence' as const, killer: 'systemd-oomd' as const }));
    const emitted = await attribute(
      [sample(), sample({ boundary: 'completed', controlGroup: undefined, rss: 600 * 1024 * 1024 })],
      { evidence },
    );
    expect(emitted).toEqual([
      expect.objectContaining({ cause: 'oom-kill', killer: 'systemd-oomd', lastRss: 600 * 1024 * 1024 }),
    ]);
    expect(evidence).toHaveBeenCalledWith(expect.objectContaining({ controlGroupPath: '/daemon.scope' }), undefined);
  });

  it.each([
    { code: 134, signal: undefined },
    { code: undefined, signal: 'SIGABRT' },
  ])('prefers a heap-exhaustion exit witness and never queries the journal', async (witness) => {
    const journal = vi.fn(async () => ({ kind: 'none' as const }));
    const emitted = await attribute([sample()], {
      evidence: journal,
      exit: { code: witness.code ?? null, signal: witness.signal ?? null },
    });
    expect(emitted).toEqual([
      expect.objectContaining({
        cause: 'heap-exhaustion',
        pid: 71,
        code: witness.code ?? null,
        signal: witness.signal ?? null,
      }),
    ]);
    expect(journal).not.toHaveBeenCalled();
  });

  it('skips deliberate, insufficient, current, and already-attributed predecessors', async () => {
    const evidence = vi.fn(async () => ({ kind: 'none' as const }));
    for (const ledger of [
      [sample({ boundary: 'shutdown' })],
      [sample({ boundary: 'bogus-boundary' })],
      [sample({ pid: 72 })],
      [sample(), { type: 'process_death_attributed', process: 'daemon', pid: 71, cause: 'unexplained' }],
    ])
      expect(await attribute(ledger, { evidence })).toEqual([]);
    expect(evidence).not.toHaveBeenCalled();
  });

  it('degrades to unexplained or unconfirmed without blocking startup', async () => {
    await expect(attribute([sample()], { evidence: async () => ({ kind: 'none' }) })).resolves.toEqual([
      expect.objectContaining({ cause: 'unexplained', lastRss: 512 * 1024 * 1024 }),
    ]);
    await expect(
      attribute([sample()], { evidence: async () => ({ kind: 'unreadable', reason: 'journal reader is missing' }) }),
    ).resolves.toEqual([expect.objectContaining({ cause: 'unconfirmed', reason: 'journal reader is missing' })]);
  });

  it('uses the newest sample for a pid even after an earlier shutdown marker', async () => {
    const emitted = await attribute(
      [sample({ boundary: 'shutdown' }), sample({ boundary: 'interval', ts: '2026-12-13T12:01:00.000Z' })],
      {
        evidence: async () => ({ kind: 'none' }),
      },
    );
    expect(emitted).toEqual([expect.objectContaining({ cause: 'unexplained', lastRssAt: '2026-12-13T12:01:00.000Z' })]);
  });

  it('ignores malformed tail samples rather than letting one block daemon startup', async () => {
    const emitted = await attribute([sample(), sample({ ts: 'not-a-date', rss: 'not-a-number' })], {
      evidence: async () => ({ kind: 'none' }),
    });
    expect(emitted).toEqual([expect.objectContaining({ cause: 'unexplained', pid: 71, lastRssAt: at })]);
  });

  it('does not let an attribution or exit witness from an older reused pid suppress the sampled run', async () => {
    const emitted = await attribute(
      [{ type: 'process_death_attributed', process: 'daemon', pid: 71, cause: 'unexplained' }, sample()],
      { evidence: async () => ({ kind: 'none' }), exit: { code: 134, signal: null } },
    );
    expect(emitted).toEqual([expect.objectContaining({ cause: 'heap-exhaustion', pid: 71 })]);
  });

  it('asks its tail reader for no more than the final four MiB', async () => {
    const readTail = vi.fn(async () => JSON.stringify(sample()));
    await attributePreviousDaemonDeath({ projectRoot: '/unused', currentPid: 72, readTail, emit: async () => {} });
    expect(readTail).toHaveBeenCalledWith('/unused/.daemon/events.jsonl', DAEMON_LEDGER_TAIL_BYTES);
  });
});
