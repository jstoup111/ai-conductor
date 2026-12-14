import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { PRD_AUDIT_HISTORY_PATH, readPrdAuditHistory } from '../../src/engine/prd-audit-history.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function readCorruptFinding(finding: Record<string, unknown>) {
  const root = await mkdtemp(join(tmpdir(), 'prd-audit-history-'));
  dirs.push(root);
  await mkdir(join(root, '.pipeline'), { recursive: true });
  await writeFile(
    join(root, PRD_AUDIT_HISTORY_PATH),
    JSON.stringify({
      version: 1,
      laps: [
        {
          attemptId: 'attempt-1',
          ordinal: 1,
          codeStamp: 'abc123',
          complete: true,
          passCount: 0,
          findings: [finding],
          repairs: [],
        },
      ],
    }),
  );
  return readPrdAuditHistory(root);
}

function baseFinding(): Record<string, unknown> {
  return {
    id: 'prd-audit:attempt-1:1',
    kind: 'criterion',
    key: 'S1.1',
    grade: 'PLAN_GAP',
    evidence: 'No task owns the criterion.',
    rationale: 'The plan lacks coverage.',
    disposition: { decision: 'none' },
  };
}

describe('readPrdAuditHistory finding contract', () => {
  it.each([
    ['a no-owner FIXABLE finding', { ...baseFinding(), kind: 'no-owner', grade: 'FIXABLE', ownerTaskId: 'task-1' }],
    ['an OVER_SCOPE finding without an intent relation', { ...baseFinding(), grade: 'OVER_SCOPE' }],
    ['an array-valued grade', { ...baseFinding(), grade: ['PLAN_GAP'] }],
  ])('rejects %s as corrupt', async (_name, finding) => {
    await expect(readCorruptFinding(finding)).resolves.toMatchObject({ kind: 'unreadable', reason: 'corrupt' });
  });
});
