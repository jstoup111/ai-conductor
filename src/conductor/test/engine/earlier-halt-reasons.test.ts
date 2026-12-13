import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readEarlierHaltReasons } from '../../src/engine/earlier-halt-reasons.js';
import { parseChildId } from '../../src/engine/child-context.js';

// Covers: task:15
describe('readEarlierHaltReasons', () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  async function rootWithEvents(lines: readonly string[]): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'earlier-halt-reasons-'));
    roots.push(root);
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'events.jsonl'), lines.join('\n') + '\n');
    return root;
  }

  function halt(reason: string, step = 'build', child?: number): string {
    return JSON.stringify({ type: 'loop_halt', reason, step, ...(child === undefined ? {} : { child }) });
  }

  it('returns only BUILD reasons for the requested child', async () => {
    const root = await rootWithEvents([
      halt('child three first', 'build', 3),
      halt('child four', 'build', 4),
      halt('wrong step', 'test_suite', 3),
      halt('child three latest', 'build', 3),
    ]);

    await expect(readEarlierHaltReasons(root, 'build', parseChildId('3')!)).resolves.toEqual([
      'child three latest',
      'child three first',
    ]);
  });

  it('returns empty for a missing ledger and skips malformed lines between valid entries', async () => {
    const missing = await mkdtemp(join(tmpdir(), 'earlier-halt-reasons-missing-'));
    roots.push(missing);
    await expect(readEarlierHaltReasons(missing, 'build', parseChildId('3')!)).resolves.toEqual([]);

    const root = await rootWithEvents([halt('first', 'build', 3), '{ invalid JSON', halt('second', 'build', 3)]);
    await expect(readEarlierHaltReasons(root, 'build', parseChildId('3')!)).resolves.toEqual(['second', 'first']);
  });

  it('skips valid JSON values that are not loop_halt objects', async () => {
    const root = await rootWithEvents([
      halt('first', 'build', 3),
      'null',
      '17',
      '[]',
      halt('second', 'build', 3),
    ]);

    await expect(readEarlierHaltReasons(root, 'build', parseChildId('3')!)).resolves.toEqual(['second', 'first']);
  });

  it('deduplicates matching reasons while retaining their most recent occurrence order', async () => {
    const root = await rootWithEvents([
      ...Array.from({ length: 18 }, () => halt('same reason', 'build', 3)),
      halt('other reason', 'build', 3),
      halt('same reason', 'build', 3),
    ]);

    await expect(readEarlierHaltReasons(root, 'build', parseChildId('3')!)).resolves.toEqual([
      'same reason',
      'other reason',
    ]);
  });

  it('returns at most the five most recent distinct matching reasons', async () => {
    const root = await rootWithEvents(Array.from({ length: 8 }, (_, index) => halt(`reason ${index + 1}`, 'build', 3)));

    await expect(readEarlierHaltReasons(root, 'build', parseChildId('3')!)).resolves.toEqual([
      'reason 8',
      'reason 7',
      'reason 6',
      'reason 5',
      'reason 4',
    ]);
  });

  it('matches flat-feature BUILD reasons with no child', async () => {
    const root = await rootWithEvents([halt('flat BUILD'), halt('child BUILD', 'build', 3)]);

    await expect(readEarlierHaltReasons(root, 'build')).resolves.toEqual(['flat BUILD']);
  });
});
