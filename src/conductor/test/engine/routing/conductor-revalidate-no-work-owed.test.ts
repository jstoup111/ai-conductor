// Covers: task:10, task:rem-prd-audit-rem-s2-2-discharge-suite-kickback-on-pass
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { parseChildId } from '../../../src/engine/child-context.js';
import {
  kickbackLedgerPathFor,
  readKickbackLedger,
  updateKickbackLedger,
} from '../../../src/engine/kickback-ledger.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('routed revalidation no-work settlement', () => {
  it('discharges only the active child suite kickback while retaining its durable recovery budget', async () => {
    const root = await mkdtemp(join(tmpdir(), 'conductor-revalidate-no-work-owed-'));
    roots.push(root);
    const child = parseChildId(1)!;
    const suite = {
      count: 1,
      cumulative: 3,
      treeHash: 'a'.repeat(40),
      lastReason: 'suite failure',
      priorVerdict: false,
      resolvedBefore: 88,
    };
    const path = kickbackLedgerPathFor(root, child);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, JSON.stringify({ version: 1, gates: { test_suite: suite } }));

    const discharged = await updateKickbackLedger(
      root,
      (ledger) => {
        const entry = ledger.gates.test_suite;
        if (!entry || entry.priorVerdict) return { result: false };
        return {
          ledger: { ...ledger, gates: { ...ledger.gates, test_suite: { ...entry, priorVerdict: true } } },
          result: true,
        };
      },
      'test_suite',
      child,
    );

    expect(discharged).toBe(true);
    await expect(readKickbackLedger(root, child)).resolves.toMatchObject({
      gates: { test_suite: { ...suite, priorVerdict: true } },
    });

    await expect(
      updateKickbackLedger(
        root,
        (ledger) => {
          const entry = ledger.gates.test_suite;
          if (!entry || entry.priorVerdict) return { result: false };
          return { ledger, result: true };
        },
        'test_suite',
        child,
      ),
    ).resolves.toBe(false);
  });
});
