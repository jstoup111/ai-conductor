// Covers: task:8, task:rem-prd-audit-R2, task:rem-prd-audit-R3, S3.2
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDaemonMode } from '../../src/daemon-cli.js';
import { allInstalledProviderDiscoveryRunner } from './boot-test-helpers.js';

vi.mock('../../src/engine/daemon.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/engine/daemon.js')>();
  return {
    ...original,
    runDaemon: async (deps: { emitMaintenancePhase: (event: never) => Promise<void> }) => {
      // This is the dispatch boundary: predecessor attribution must already
      // have reached the daemon log when the first dispatch is about to emit.
      console.log('test: first feature_dispatch_started');
      await deps.emitMaintenancePhase({
        type: 'feature_dispatch_started',
        slug: 'first-feature',
        kind: 'initial',
      } as never);
      return { processed: [], stoppedReason: 'backlog_drained' as const };
    },
  };
});

let root: string | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

describe('daemon predecessor death rendering', () => {
  it.each(['interval', 'started'] as const)(
    'persists and renders one predecessor attribution before the first dispatch for newest %s samples',
    async (boundary) => {
      root = await mkdtemp(join(tmpdir(), 'daemon-cli-memory-samples-'));
      const daemonDir = join(root, '.daemon');
      const at = '2026-12-14T00:00:00.000Z';
      await mkdir(daemonDir, { recursive: true });
      await writeFile(
        join(daemonDir, 'events.jsonl'),
        [
          {
            type: 'daemon_memory_sample',
            source: 'daemon',
            boundary: 'interval',
            pid: 71,
            rss: 122 * 1024 * 1024,
            ts: at,
          },
          {
            type: 'daemon_memory_sample',
            source: 'daemon',
            boundary,
            pid: 71,
            rss: 123 * 1024 * 1024,
            ts: '2026-12-14T00:00:01.000Z',
          },
        ]
          .map((event) => JSON.stringify(event))
          .join('\n') + '\n',
      );
      await writeFile(
        join(daemonDir, 'exit-events.jsonl'),
        `${JSON.stringify({ type: 'daemon_exited', pid: 71, code: 134, signal: null, at: '2026-12-14T00:00:02.000Z' })}\n`,
      );
      const output: string[] = [];
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation((line: string) => output.push(String(line)));

      await runDaemonMode({
        projectRoot: root,
        concurrency: 1,
        baseBranch: 'main',
        ensureFresh: async () => {},
        probeGhVersion: async () => ({ kind: 'ok', version: { major: 2, minor: 73, patch: 0 } }),
        providerDiscoveryRunner: allInstalledProviderDiscoveryRunner(),
        workSource: { discover: async () => [] },
        watch: false,
      });
      consoleSpy.mockRestore();

      const events = (await readFile(join(daemonDir, 'events.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown> & { type: string });
      const attributed = events.filter((event) => event.type === 'process_death_attributed');
      expect(attributed).toHaveLength(1);
      expect(attributed[0]).toMatchObject({
        process: 'daemon',
        pid: 71,
        cause: 'heap-exhaustion',
        lastRss: 123 * 1024 * 1024,
        lastRssAt: '2026-12-14T00:00:01.000Z',
      });
      expect(events.findIndex((event) => event.type === 'process_death_attributed')).toBeLessThan(
        events.findIndex((event) => event.type === 'feature_dispatch_started'),
      );
      const rendered = output.filter((line) => line.includes('daemon (pid 71) died: heap-exhaustion'));
      expect(rendered).toHaveLength(1);
      expect(rendered[0]).toContain('last rss 123 MB at 2026-12-14T00:00:01.000Z');
      expect(output.indexOf(rendered[0]!)).toBeLessThan(output.indexOf('test: first feature_dispatch_started'));
    },
  );
});
