import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildRemediationProjection,
  REMEDIATION_PROJECTION_LIMITS,
  REMEDIATION_PROJECTION_VERSION,
  renderRemediationPromptProjection,
} from '../../src/engine/remediation-projection.js';
import { readPendingAsBuiltRemediationFindings } from '../../src/engine/kickback-ledger.js';
import {
  REMEDIATION_PLAN_CONTRACT_VERSION,
  validateRemediationPlan,
} from '../../src/engine/remediation-plan-contract.js';
import { persistPrdAuditVerdict } from '../../src/engine/prd-audit-verdict-store.js';
import { persistAsBuiltVerdict } from '../../src/engine/as-built-verdict-store.js';
import type { AsBuiltPolicy } from '../../src/engine/as-built-policy.js';
import { AS_BUILT_VERDICT_CONTRACT_VERSION, stampAsBuiltFindingIds } from '../../src/engine/as-built-contract.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const policy: AsBuiltPolicy = {
  reachability: { enabled: true, reason: 'fixture' },
  planGap: { enabled: true, reason: 'fixture' },
  adrCompliance: { enabled: true, reason: 'fixture' },
  diagramDrift: { enabled: true, reason: 'fixture' },
};

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'remediation-projection-'));
  roots.push(root);
  await mkdir(join(root, '.docs', 'plans'), { recursive: true });
  await writeFile(
    join(root, '.docs', 'plans', 'active.md'),
    [
      '# Plan',
      '',
      '### Task 7: Repair the typed projection',
      '',
      '**Done when:**',
      '- [test] The projection receives the criterion.',
      '- The task title and completion checks are available.',
      '',
    ].join('\n'),
  );
  return root;
}

async function writePrdVerdict(root: string): Promise<void> {
  await persistPrdAuditVerdict(
    root,
    {
      complete: true,
      diagnostics: [],
      recordedDispositions: [],
      judgment: {
        version: 'v1',
        criterionJudgments: [
          {
            criterion: { storyId: '1', ordinal: 2 },
            criterionId: 'S1.2',
            grade: 'FIXABLE',
            evidence: 'The renderer ignores the durable disposition.',
            rationale: 'The active task can repair it.',
            requirementAssociations: [],
            evidenceTaskIds: ['7'],
            ownerTaskId: '7',
          },
        ],
        noOwnerObservations: [],
      },
    },
    { attemptId: 'prd-attempt', codeStamp: null },
  );
}

async function writeAsBuiltVerdict(root: string): Promise<void> {
  await persistAsBuiltVerdict(
    root,
    stampAsBuiltFindingIds(
      {
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [],
        driftNotes: [],
        violations: 'A remediable boundary is missing.',
        resolution: 'Repair the boundary.',
        findings: [
          {
            class: 'REMEDIABLE',
            reference: { kind: 'plan-task', taskId: '7' },
            summary: 'The typed boundary is not reached.',
          },
        ],
      },
      'as-built-attempt',
    ),
    { attemptId: 'as-built-attempt', codeStamp: null, policy },
  );
}

async function writeAsBuiltCases(root: string): Promise<void> {
  await mkdir(join(root, '.pipeline'), { recursive: true });
  await writeFile(
    join(root, '.pipeline', 'remediation-cases.json'),
    JSON.stringify({
      version: 'v4',
      feature: { version: 'v1', repository: 'acme/conductor', feature: 'remediation-projection' },
      cases: [],
      prdWideningCases: [
        {
          id: 'prd-case-1',
          domain: 'prd_widening',
          originalSources: [{ sourceId: 'S1.1', snapshot: 'An unrelated widening record.' }],
          currentSources: [],
          relationships: [],
        },
      ],
      asBuiltCases: [
        {
          id: 'case-open',
          domain: 'as_built',
          status: 'open',
          repairTaskIds: ['rem-as-built-t1'],
          recurrenceCount: 1,
          sources: [
            {
              findingId: 'as-built:prior:1',
              attemptId: 'prior',
              class: 'REMEDIABLE',
              reference: { kind: 'plan-task', taskId: '7' },
              summary: 'The old boundary remains absent.',
              relation: 'new',
              reason: 'First observed missing boundary.',
            },
          ],
        },
        {
          id: 'case-resolved',
          domain: 'as_built',
          status: 'resolved',
          repairTaskIds: ['rem-as-built-t2'],
          recurrenceCount: 2,
          sources: [
            {
              findingId: 'as-built:prior:2',
              attemptId: 'prior',
              class: 'REMEDIABLE',
              reference: { kind: 'adr-decision', stem: 'adr-boundary', decision: 2 },
              summary: 'The old ADR boundary was incomplete.',
              relation: 'recurrence',
              reason: 'The repaired boundary recurred.',
              priorCaseId: 'case-original',
            },
          ],
        },
      ],
      suppressions: [],
      outbox: [],
    }),
    'utf8',
  );
  await writeFile(
    join(root, '.pipeline', 'task-status.json'),
    JSON.stringify({
      tasks: [
        { id: 'rem-as-built-t1', status: 'pending' },
        { id: 'rem-as-built-t2', status: 'completed' },
      ],
    }),
    'utf8',
  );
}

const realisticTaskDoneWhen = [
  'A PRD-audit projection carries every FIXABLE criterion by its engine criterion id with its owning task and judgment summary, those tasks’ titles and Done-when blocks from the active plan, and the accepted dispositions and halt categories rendered from the code constants.',
  'An as-built projection names every REMEDIABLE finding by stamped id with governing reference and summary, plus pending as-built findings and prior remediation laps read from the kickback ledger.',
  'A validation-group projection carries the complete union of required reference sets, retaining its source gate label for each reference and preserving every independent remediation obligation.',
  'The projection remains bounded by named engine limits measured from repository corpus inputs, faults required structured overflow before provider dispatch, and never truncates any required reference or owning task.',
];

async function writeRealisticPlan(root: string): Promise<void> {
  const task = (id: string, title: string, doneWhen: readonly string[]) => [
    `### Task ${id}: ${title}`,
    '',
    '**Done when:**',
    ...doneWhen.map((line) => `- ${line}`),
    '',
  ];
  await writeFile(
    join(root, '.docs', 'plans', 'active.md'),
    [
      '# Plan',
      '',
      ...task('8', 'Project typed sources, refusals and explicit absence', realisticTaskDoneWhen),
      ...task('9', 'Project untyped sources with bounded evidence', realisticTaskDoneWhen.slice(0, 2)),
      ...task('10', 'Fault on missing, unreadable or over-limit required input', realisticTaskDoneWhen.slice(2)),
      ...task('11', 'Preserve typed planning admission at the routing boundary', realisticTaskDoneWhen),
    ].join('\n'),
  );
}

async function writeCorpusScalePrdVerdict(root: string): Promise<readonly string[]> {
  const ids = ['S1.1', 'S1.2', 'S1.3', 'S7.1'];
  await persistPrdAuditVerdict(
    root,
    {
      complete: true,
      diagnostics: [],
      recordedDispositions: [],
      judgment: {
        version: 'v1',
        criterionJudgments: ids.map((criterionId, index) => ({
          criterion: { storyId: '1', ordinal: index + 1 },
          criterionId,
          grade: 'FIXABLE' as const,
          evidence: `${criterionId}: ${'verified remediation evidence '.repeat(28)}`,
          rationale: 'The owning task is the approved repair boundary.',
          requirementAssociations: [],
          evidenceTaskIds: [String(index + 8)],
          ownerTaskId: String(index + 8),
        })),
        noOwnerObservations: [],
      },
    },
    { attemptId: 'prd-attempt', codeStamp: null },
  );
  return ids;
}

async function writeCorpusScaleAsBuiltVerdict(root: string): Promise<void> {
  await persistAsBuiltVerdict(
    root,
    stampAsBuiltFindingIds(
      {
        version: AS_BUILT_VERDICT_CONTRACT_VERSION,
        verdict: 'BLOCKED',
        reachability: [],
        driftNotes: [],
        violations: 'The as-built review found remediable implementation drift.',
        resolution: 'Repair the approved owning tasks.',
        findings: ['8', '9'].map((taskId, index) => ({
          class: 'REMEDIABLE' as const,
          reference: { kind: 'plan-task' as const, taskId },
          summary: `AB-${index + 1}: ${'stamped as-built remediation summary '.repeat(15)}`,
        })),
      },
      'as-built-attempt',
    ),
    { attemptId: 'as-built-attempt', codeStamp: null, policy },
  );
}

async function expectPreparationFault(
  result: Awaited<ReturnType<typeof buildRemediationProjection>>,
  expected: Record<string, unknown>,
): Promise<void> {
  expect(result).toMatchObject({ ok: false, kind: 'preparation-fault', fault: expected });
  expect(result).not.toHaveProperty('projection');
}

describe('remediation projection', () => {
  // Covers: task:8
  it('retains required-reference and task size faults after removing history limits', async () => {
    const root = await fixture();
    await writePrdVerdict(root);

    const requiredReferences = await buildRemediationProjection(
      root,
      {
        source: 'prd-audit',
        activePlanPath: '.docs/plans/active.md',
      },
      { requiredReferencesBytes: 1 },
    );
    const tasks = await buildRemediationProjection(
      root,
      {
        source: 'prd-audit',
        activePlanPath: '.docs/plans/active.md',
      },
      { tasksBytes: 1 },
    );

    await expectPreparationFault(requiredReferences, {
      dimension: 'required-references',
      actual: expect.any(Number),
      limit: 1,
    });
    await expectPreparationFault(tasks, {
      dimension: 'tasks',
      actual: expect.any(Number),
      limit: 1,
    });
  });

  // Covers: task:3
  it('projects prior as-built cases and their repair tasks into an as-built gap plan', async () => {
    const root = await fixture();
    await writeFile(
      join(root, '.docs', 'plans', 'active.md'),
      [
        '# Plan',
        '',
        '### Task 7: Repair the typed projection',
        '',
        '**Done when:**',
        '- owner repair',
        '',
        '### Task rem-as-built-t1: Repair the old boundary',
        '',
        '**Done when:**',
        '- repair the first case',
        '',
        '### Task rem-as-built-t2: Repair the old ADR boundary',
        '',
        '**Done when:**',
        '- repair the second case',
        '',
      ].join('\n'),
    );
    await Promise.all([writeAsBuiltVerdict(root), writeAsBuiltCases(root)]);

    const result = await buildRemediationProjection(root, {
      source: 'as-built',
      activePlanPath: '.docs/plans/active.md',
    });

    expect(result).toMatchObject({
      ok: true,
      projection: {
        priorAsBuiltCases: [
          {
            id: 'case-open',
            status: 'open',
            recurrenceCount: 1,
            sources: [
              {
                findingId: 'as-built:prior:1',
                summary: 'The old boundary remains absent.',
                reference: { kind: 'plan-task', taskId: '7' },
                relation: 'new',
              },
            ],
            repairTasks: [{ id: 'rem-as-built-t1', resolution: 'pending' }],
          },
          {
            id: 'case-resolved',
            status: 'resolved',
            recurrenceCount: 2,
            sources: [
              {
                findingId: 'as-built:prior:2',
                summary: 'The old ADR boundary was incomplete.',
                reference: { kind: 'adr-decision', stem: 'adr-boundary', decision: 2 },
                relation: 'recurrence',
              },
            ],
            repairTasks: [{ id: 'rem-as-built-t2', resolution: 'completed' }],
          },
        ],
        tasks: expect.arrayContaining([
          expect.objectContaining({ id: '7' }),
          { id: 'rem-as-built-t1', title: 'Repair the old boundary', doneWhen: ['repair the first case'] },
          { id: 'rem-as-built-t2', title: 'Repair the old ADR boundary', doneWhen: ['repair the second case'] },
        ]),
      },
    });
  });

  it('omits only a pending prior-case summary while retaining its reconciliation reason', async () => {
    const root = await fixture();
    await writeFile(
      join(root, '.docs', 'plans', 'active.md'),
      [
        '# Plan',
        '',
        '### Task 7: Repair the typed projection',
        '',
        '**Done when:**',
        '- owner repair',
        '',
        '### Task rem-as-built-t1: Repair the old boundary',
        '',
        '**Done when:**',
        '- repair the first case',
        '',
        '### Task rem-as-built-t2: Repair the old ADR boundary',
        '',
        '**Done when:**',
        '- repair the second case',
        '',
      ].join('\n'),
    );
    await Promise.all([writeAsBuiltVerdict(root), writeAsBuiltCases(root)]);
    const pendingSummary = 'The old boundary remains absent.';

    const result = await buildRemediationProjection(
      root,
      {
        source: 'as-built',
        activePlanPath: '.docs/plans/active.md',
      },
      undefined,
      {
        readPendingAsBuiltRemediationFindings: async () => ({
          kind: 'ok',
          findings: [
            {
              gate: 'architecture_review_as_built',
              finding: 'as-built:prior:1',
              class: 'REMEDIABLE',
              governingClause: 'Task 7',
              reference: { kind: 'plan-task', taskId: '7' },
              summary: pendingSummary,
              outcome: 'remediated',
            },
          ],
        }),
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [pendingCase, settledCase] = result.projection.priorAsBuiltCases ?? [];
    expect(pendingCase.sources).toEqual([
      {
        findingId: 'as-built:prior:1',
        attemptId: 'prior',
        class: 'REMEDIABLE',
        reference: { kind: 'plan-task', taskId: '7' },
        relation: 'new',
        reason: 'First observed missing boundary.',
      },
    ]);
    expect(settledCase.sources[0]).toMatchObject({
      findingId: 'as-built:prior:2',
      summary: 'The old ADR boundary was incomplete.',
      reason: 'The repaired boundary recurred.',
    });
    expect(result.projection.pendingAsBuiltFindings).toEqual([
      expect.objectContaining({ finding: 'as-built:prior:1', summary: pendingSummary }),
    ]);
    expect(JSON.stringify(result.projection.priorAsBuiltCases)).toContain('First observed missing boundary.');
  });

  // Covers: task:1
  it('keeps oversized as-built history out of the total prompt limit while snapshotting every history dimension', async () => {
    const root = await fixture();
    const cases = Array.from({ length: 100 }, (_, index) => ({
      id: `case-${index + 1}`,
      domain: 'as_built',
      status: 'open',
      repairTaskIds: [`repair-${index + 1}`],
      recurrenceCount: 1,
      sources: [
        {
          findingId: `as-built:prior:${index + 1}`,
          attemptId: 'prior',
          class: 'REMEDIABLE',
          reference: { kind: 'plan-task', taskId: '7' },
          summary: `Case ${index + 1}: ${'full durable source text '.repeat(100)}`,
          relation: 'new',
          reason: 'Captured by the prior as-built review.',
        },
      ],
    }));
    await writeFile(
      join(root, '.docs', 'plans', 'active.md'),
      [
        '# Plan',
        '',
        '### Task 7: Repair the typed projection',
        '',
        '**Done when:**',
        '- owner repair',
        '',
        ...cases.flatMap((record) => [
          `### Task ${record.repairTaskIds[0]}: Repair ${record.id}`,
          '',
          '**Done when:**',
          '- repair durable history',
          '',
        ]),
      ].join('\n'),
    );
    await writeAsBuiltVerdict(root);
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'remediation-cases.json'),
      JSON.stringify({
        version: 'v4',
        feature: { version: 'v1', repository: 'acme/conductor', feature: 'remediation-projection' },
        cases: [],
        prdWideningCases: [],
        asBuiltCases: cases,
        suppressions: [],
        outbox: [],
      }),
    );
    await writeFile(
      join(root, '.pipeline', 'task-status.json'),
      JSON.stringify({
        tasks: cases.map((record) => ({ id: record.repairTaskIds[0], status: 'pending' })),
      }),
    );

    const largePending = Array.from({ length: 3 }, (_, index) => ({
      gate: 'architecture_review_as_built',
      finding: `as-built:large:${index + 1}`,
      class: 'REMEDIABLE',
      governingClause: 'Task 7',
      reference: { kind: 'plan-task', taskId: '7' },
      summary: `Pending ${index + 1}: ${'complete pending finding text '.repeat(7_000)}`,
      outcome: 'remediated',
    }));
    await writeFile(
      join(root, '.pipeline', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: Object.fromEntries(
          Array.from({ length: 4_000 }, (_, index) => [
            `gate-${index}`,
            {
              count: 1,
              cumulative: 1,
              laps: 1,
              treeHash: null,
              lastReason: 'prior',
              priorVerdict: true,
              resolvedBefore: 0,
            },
          ]),
        ),
        pendingAsBuiltRemediationFindings: largePending,
      }),
    );
    const refusals = Array.from({ length: 3 }, (_, index) => ({
      key: `S1.${index + 1}`,
      decisionId: `refusal-${index + 1}`,
      revision: 1,
      rationale: `Refusal ${index + 1}: ${'complete refusal evidence. '.repeat(3_000)}`,
    }));

    const result = await buildRemediationProjection(
      root,
      {
        source: 'as-built',
        activePlanPath: '.docs/plans/active.md',
        attemptRunId: 'large-attempt',
        refusals,
      },
      { totalBytes: 1024 * 1024 },
    );
    if (!result.ok) throw new Error(result.fault.detail);

    const activePath = join(root, '.pipeline', 'remediation-history', 'large-attempt.active.json');
    const resolvedPath = join(root, '.pipeline', 'remediation-history', 'large-attempt.resolved.json');
    const [active, resolved] = await Promise.all([
      readFile(activePath, 'utf8').then(JSON.parse),
      readFile(resolvedPath, 'utf8').then(JSON.parse),
    ]);
    expect(Buffer.byteLength(JSON.stringify(result.projection.priorAsBuiltCases), 'utf8')).toBeGreaterThan(200 * 1024);
    expect(Buffer.byteLength(JSON.stringify(result.projection.pendingAsBuiltFindings), 'utf8')).toBeGreaterThan(
      200 * 1024,
    );
    expect(Buffer.byteLength(JSON.stringify(result.projection.priorLaps), 'utf8')).toBeGreaterThan(100 * 1024);
    expect(Buffer.byteLength(JSON.stringify(result.projection.refusals), 'utf8')).toBeGreaterThan(200 * 1024);
    expect(active.priorAsBuiltCases).toEqual(result.projection.priorAsBuiltCases);
    expect(active.pendingAsBuiltFindings).toEqual(result.projection.pendingAsBuiltFindings);
    expect(active.priorLaps).toEqual(result.projection.priorLaps);
    expect(active.refusals).toEqual(refusals);
    expect(result.history).toMatchObject({
      active: {
        path: '.pipeline/remediation-history/large-attempt.active.json',
        digest: expect.stringMatching(/^sha256:/),
      },
      resolved: {
        path: '.pipeline/remediation-history/large-attempt.resolved.json',
        digest: expect.stringMatching(/^sha256:/),
      },
      pendingAsBuiltFindings: {
        ids: result.projection.pendingAsBuiltFindings.map((finding) => finding.finding),
        count: 3,
      },
      priorAsBuiltCases: {
        ids: result.projection.priorAsBuiltCases?.map((entry) => entry.id),
        count: 100,
      },
      priorLaps: { count: 4_000 },
      refusals: { ids: refusals.map((refusal) => refusal.decisionId), count: 3 },
    });
    expect(resolved).toEqual({ pendingAsBuiltFindings: [], priorAsBuiltCases: [], priorLaps: [], refusals: [] });

    const { evidence: _evidence, ...compactPrompt } = renderRemediationPromptProjection(
      result.projection,
      result.history,
    );
    const compactBytes = Buffer.byteLength(JSON.stringify(compactPrompt), 'utf8');
    const bounded = await buildRemediationProjection(
      root,
      {
        source: 'as-built',
        activePlanPath: '.docs/plans/active.md',
        attemptRunId: 'large-attempt',
        refusals,
      },
      { totalBytes: compactBytes },
    );
    expect(bounded).toMatchObject({ ok: true });
  });

  // Covers: task:8
  it('reports the compact prompt projection size, excluding evidence, for a total-limit fault', async () => {
    const root = await fixture();
    const request = {
      source: 'build-stall' as const,
      activePlanPath: '.docs/plans/active.md',
      featureDesc: 'A bounded build stall.',
      historySnapshotId: 'total-limit',
    };
    const admitted = await buildRemediationProjection(root, request, { totalBytes: 1024 * 1024 });
    if (!admitted.ok) throw new Error(admitted.fault.detail);
    const { evidence: _evidence, ...compactPrompt } = renderRemediationPromptProjection(
      admitted.projection,
      admitted.history,
    );

    const rejected = await buildRemediationProjection(root, request, { totalBytes: 1 });
    await expectPreparationFault(rejected, {
      source: 'build-stall',
      dimension: 'total',
      actual: Buffer.byteLength(JSON.stringify(compactPrompt), 'utf8'),
      limit: 1,
    });
  });

  // Covers: task:7
  it('detects an active history file changed after projection rendering', async () => {
    const root = await fixture();
    await writeAsBuiltVerdict(root);
    const result = await buildRemediationProjection(root, {
      source: 'as-built',
      activePlanPath: '.docs/plans/active.md',
      attemptRunId: 'digest-check',
    });
    if (!result.ok) throw new Error(result.fault.detail);
    const path = join(root, result.history.active.path);
    await writeFile(path, '{"changed":true}', 'utf8');
    const current = `sha256:${createHash('sha256')
      .update(await readFile(path, 'utf8'))
      .digest('hex')}`;
    expect(current).not.toBe(result.history.active.digest);
  });

  // Covers: task:1
  it('writes both empty attempt history files for an as-built gap plan', async () => {
    const root = await fixture();
    await writeAsBuiltVerdict(root);

    const result = await buildRemediationProjection(root, {
      source: 'as-built',
      activePlanPath: '.docs/plans/active.md',
      attemptRunId: 'empty-attempt',
    });
    if (!result.ok) throw new Error(result.fault.detail);

    const directory = join(root, '.pipeline', 'remediation-history');
    await expect(readFile(join(directory, 'empty-attempt.active.json'), 'utf8')).resolves.toBe(
      JSON.stringify({ pendingAsBuiltFindings: [], priorAsBuiltCases: [], priorLaps: [], refusals: [] }),
    );
    await expect(readFile(join(directory, 'empty-attempt.resolved.json'), 'utf8')).resolves.toBe(
      JSON.stringify({ pendingAsBuiltFindings: [], priorAsBuiltCases: [], priorLaps: [], refusals: [] }),
    );
  });

  // Covers: task:4
  it('returns a history-write-failed fault naming the resolved snapshot path', async () => {
    const root = await fixture();
    await writeAsBuiltVerdict(root);
    const result = await buildRemediationProjection(
      root,
      {
        source: 'as-built',
        activePlanPath: '.docs/plans/active.md',
        attemptRunId: 'write-failure',
      },
      undefined,
      {
        filesystem: {
          mkdir,
          rename,
          writeFile: async (path, data, options) => {
            if (String(path).includes('write-failure.resolved.json')) throw new Error('disk full');
            return writeFile(path, data, options);
          },
        },
      },
    );
    await expectPreparationFault(result, {
      source: 'history snapshot',
      cause: 'history-write-failed',
      detail: expect.stringContaining('write-failure.resolved.json'),
    });
    if (result.ok) throw new Error('expected history write failure');
    expect(result.fault.detail).toContain('disk full');
    expect(result.fault.detail).not.toContain('write-failure.active.json');
  });

  // Covers: task:4
  it('returns the final resolved snapshot path when its rename fails', async () => {
    const root = await fixture();
    await writeAsBuiltVerdict(root);
    const result = await buildRemediationProjection(
      root,
      { source: 'as-built', activePlanPath: '.docs/plans/active.md', attemptRunId: 'rename-failure' },
      undefined,
      {
        filesystem: {
          mkdir,
          writeFile,
          rename: async (from, to) => {
            if (String(to).includes('rename-failure.resolved.json')) throw new Error('disk full');
            return rename(from, to);
          },
        },
      },
    );
    await expectPreparationFault(result, {
      source: 'history snapshot',
      cause: 'history-write-failed',
      detail: expect.stringContaining('rename-failure.resolved.json'),
    });
    if (result.ok) throw new Error('expected history rename failure');
    expect(result.fault.detail).toContain('disk full');
    expect(result.fault.detail).not.toContain('rename-failure.active.json');
  });

  // Covers: task:2
  it('splits active and resolved as-built cases without losing case history', async () => {
    const root = await fixture();
    const cases = [
      ['open', 'open', 'as-built:prior:open'],
      ['needs-human', 'needs-human', 'as-built:prior:human'],
      ['resolved-archive', 'resolved', 'as-built:prior:archive'],
      ['resolved-archive-2', 'resolved', 'as-built:prior:archive-2'],
      ['resolved-active', 'resolved', 'as-built:pending:1'],
    ].map(([id, status, findingId]) => ({
      id,
      domain: 'as_built',
      status,
      ...(id === 'resolved-archive' ? { changedFrom: 'case-before-archive' } : {}),
      recurrenceCount: 2,
      repairTaskIds: [`repair-${id}`],
      sources: [
        {
          findingId,
          attemptId: 'prior',
          class: 'REMEDIABLE',
          reference: { kind: 'plan-task', taskId: '7' },
          summary: `Full summary for ${id}.`,
          relation: 'new',
          reason: `Recorded by the prior as-built review for ${id}.`,
          ...(id === 'resolved-archive' ? { priorCaseId: 'case-before-archive' } : {}),
        },
      ],
    }));
    await writeFile(
      join(root, '.docs', 'plans', 'active.md'),
      [
        '# Plan',
        '### Task 7: Repair typed projection',
        '**Done when:**',
        '- repair',
        ...cases.flatMap((entry) => [
          `### Task ${entry.repairTaskIds[0]}: Repair ${entry.id}`,
          '**Done when:**',
          '- repair',
        ]),
      ].join('\n'),
    );
    await writeAsBuiltVerdict(root);
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'remediation-cases.json'),
      JSON.stringify({
        version: 'v4',
        feature: { version: 'v1', repository: 'acme/conductor', feature: 'remediation-projection' },
        cases: [],
        prdWideningCases: [],
        asBuiltCases: cases,
        suppressions: [],
        outbox: [],
      }),
    );
    await writeFile(
      join(root, '.pipeline', 'task-status.json'),
      JSON.stringify({
        tasks: cases.map((entry) => ({ id: entry.repairTaskIds[0], status: 'completed' })),
      }),
    );
    const result = await buildRemediationProjection(
      root,
      { source: 'as-built', activePlanPath: '.docs/plans/active.md', attemptRunId: 'split' },
      undefined,
      {
        readPendingAsBuiltRemediationFindings: async () => ({
          kind: 'ok',
          findings: [
            {
              gate: 'architecture_review_as_built',
              finding: 'as-built:pending:1',
              class: 'REMEDIABLE',
              governingClause: 'Task 7',
              reference: { kind: 'plan-task', taskId: '7' },
              summary: 'Pending source.',
              outcome: 'remediated',
            },
          ],
        }),
      },
    );
    if (!result.ok) throw new Error(result.fault.detail);
    const directory = join(root, '.pipeline', 'remediation-history');
    const active = JSON.parse(await readFile(join(directory, 'split.active.json'), 'utf8'));
    const resolved = JSON.parse(await readFile(join(directory, 'split.resolved.json'), 'utf8'));
    expect(active.priorAsBuiltCases.map((entry: { id: string }) => entry.id)).toEqual([
      'open',
      'needs-human',
      'resolved-active',
    ]);
    expect(resolved.priorAsBuiltCases.map((entry: { id: string }) => entry.id)).toEqual([
      'resolved-archive',
      'resolved-archive-2',
    ]);
    expect(active.priorAsBuiltCases).toEqual(
      cases
        .filter((entry) => entry.status !== 'resolved' || entry.sources[0].findingId === 'as-built:pending:1')
        .map((entry) => ({
          ...entry,
          sources: entry.sources.map(({ summary, ...source }) =>
            source.findingId === 'as-built:pending:1' ? source : { ...source, summary },
          ),
          repairTasks: [{ id: entry.repairTaskIds[0], resolution: 'completed' }],
        })),
    );
    expect(
      [...active.priorAsBuiltCases, ...resolved.priorAsBuiltCases].sort((left: { id: string }, right: { id: string }) =>
        left.id.localeCompare(right.id),
      ),
    ).toEqual([...result.projection.priorAsBuiltCases!].sort((left, right) => left.id.localeCompare(right.id)));
    expect(active.pendingAsBuiltFindings).toEqual(result.projection.pendingAsBuiltFindings);
    expect(resolved).toMatchObject({ pendingAsBuiltFindings: [], priorLaps: [], refusals: [] });
    expect(resolved.priorAsBuiltCases).toEqual(
      cases
        .filter((entry) => entry.status === 'resolved' && entry.sources[0].findingId !== 'as-built:pending:1')
        .map((entry) => ({ ...entry, repairTasks: [{ id: entry.repairTaskIds[0], resolution: 'completed' }] })),
    );
    expect(
      active.priorAsBuiltCases.flatMap((entry: { sources: { reason: string }[] }) =>
        entry.sources.map((source) => source.reason),
      ),
    ).toEqual([
      'Recorded by the prior as-built review for open.',
      'Recorded by the prior as-built review for needs-human.',
      'Recorded by the prior as-built review for resolved-active.',
    ]);
  });

  // Covers: task:3, task:8
  it('keeps prior as-built context scoped to as-built requests without history size faults', async () => {
    const root = await fixture();
    await writeFile(
      join(root, '.docs', 'plans', 'active.md'),
      [
        '# Plan',
        '',
        '### Task 7: Repair the typed projection',
        '',
        '**Done when:**',
        '- owner repair',
        '',
        '### Task rem-as-built-t1: Repair the old boundary',
        '',
        '**Done when:**',
        '- repair the first case',
        '',
        '### Task rem-as-built-t2: Repair the old ADR boundary',
        '',
        '**Done when:**',
        '- repair the second case',
        '',
      ].join('\n'),
    );
    await Promise.all([writeAsBuiltVerdict(root), writeAsBuiltCases(root)]);

    const asBuilt = await buildRemediationProjection(root, {
      source: 'as-built',
      activePlanPath: '.docs/plans/active.md',
    });
    expect(asBuilt).toMatchObject({ ok: true });

    const prdOnly = await buildRemediationProjection(root, {
      source: 'finish-verification',
      activePlanPath: '.docs/plans/active.md',
    });
    expect(prdOnly).toMatchObject({ ok: true });
    if (!prdOnly.ok) throw new Error(prdOnly.fault.detail);
    expect(prdOnly.projection).not.toHaveProperty('priorAsBuiltCases');
  });

  // Covers: task:3
  // Covers: task:rem-prd-audit-rem-vg-undeclared-repair-needs-human
  it('fails closed for an undeclared repair task or unreadable as-built case store', async () => {
    const undeclared = await fixture();
    await Promise.all([writeAsBuiltVerdict(undeclared), writeAsBuiltCases(undeclared)]);
    await expectPreparationFault(
      await buildRemediationProjection(undeclared, {
        source: 'as-built',
        activePlanPath: '.docs/plans/active.md',
      }),
      {
        source: 'active plan',
        cause: 'prior-repair-task-missing',
        detail: expect.stringContaining('rem-as-built-t1'),
      },
    );

    const corrupt = await fixture();
    await writeAsBuiltVerdict(corrupt);
    await mkdir(join(corrupt, '.pipeline'), { recursive: true });
    await writeFile(join(corrupt, '.pipeline', 'remediation-cases.json'), '{', 'utf8');
    await expectPreparationFault(
      await buildRemediationProjection(corrupt, {
        source: 'as-built',
        activePlanPath: '.docs/plans/active.md',
      }),
      {
        source: 'remediation case store',
        detail: expect.stringContaining('unreadable'),
      },
    );
  });

  // Covers: task:3
  // Covers: task:8
  it('projects FIXABLE PRD criteria without widening the v1 PRD-only envelope', async () => {
    const root = await fixture();
    await writePrdVerdict(root);

    const result = await buildRemediationProjection(root, {
      source: 'prd-audit',
      activePlanPath: '.docs/plans/active.md',
      attemptRunId: 'prd-attempt',
    });

    expect(result).toMatchObject({
      ok: true,
      projection: {
        version: REMEDIATION_PROJECTION_VERSION,
        source: 'prd-audit',
        requiredReferences: [
          {
            kind: 'prd-criterion',
            id: 'S1.2',
            sourceGate: 'prd_audit',
            ownerTaskId: '7',
            summary: 'The renderer ignores the durable disposition.',
          },
        ],
        tasks: [
          {
            id: '7',
            title: 'Repair the typed projection',
            doneWhen: [
              '[test] The projection receives the criterion.',
              'The task title and completion checks are available.',
            ],
          },
        ],
        vocabulary: {
          dispositions: expect.arrayContaining(['build', 'existing-task', 'halt']),
          haltCategories: expect.arrayContaining(['architectural-clarity', 'product-scope', 'unanswerable']),
        },
      },
    });
    if (!result.ok) throw new Error(result.fault.detail);
    expect(REMEDIATION_PROJECTION_VERSION).toBe(3);
    expect(result.projection).not.toHaveProperty('priorAsBuiltCases');
    expect(JSON.stringify({ ...result.projection, version: 1 })).toBe(
      '{"version":1,"source":"prd-audit","requiredReferences":[{"kind":"prd-criterion","id":"S1.2","sourceGate":"prd_audit","ownerTaskId":"7","summary":"The renderer ignores the durable disposition."}],"evidence":{"excerpts":[],"omittedFiles":[]},"tasks":[{"id":"7","title":"Repair the typed projection","doneWhen":["[test] The projection receives the criterion.","The task title and completion checks are available."]}],"pendingAsBuiltFindings":[],"priorLaps":[],"refusals":[],"vocabulary":{"dispositions":["build","acceptance_specs","architecture_review","plan","publication","existing-task","no-work-owed","halt"],"haltCategories":["architectural-clarity","product-scope","unanswerable"]}}',
    );
  });

  // Covers: task:rem-prd-audit-rem-prd-audit-s1-1-2
  it('admits a corpus-scale PRD-audit projection with every criterion and realistic owning task', async () => {
    const root = await fixture();
    await writeRealisticPlan(root);
    const ids = await writeCorpusScalePrdVerdict(root);

    const result = await buildRemediationProjection(root, {
      source: 'prd-audit',
      activePlanPath: '.docs/plans/active.md',
      attemptRunId: 'prd-attempt',
    });

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(result.fault.detail);
    expect(result.projection.requiredReferences.map((reference) => reference.id)).toEqual(ids);
    expect(result.projection.tasks.map((task) => task.id)).toEqual(['10', '11', '8', '9']);
    expect(result.projection.tasks.find((task) => task.id === '8')).toMatchObject({
      title: 'Project typed sources, refusals and explicit absence',
      doneWhen: realisticTaskDoneWhen,
    });
  });

  // Covers: task:8
  it('projects REMEDIABLE as-built findings with pending findings and prior laps', async () => {
    const root = await fixture();
    await writeAsBuiltVerdict(root);
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: {
          architecture_review_as_built: {
            count: 1,
            cumulative: 1,
            laps: 1,
            treeHash: null,
            lastReason: 'prior review',
            priorVerdict: true,
            resolvedBefore: 0,
          },
        },
        pendingAsBuiltRemediationFindings: [
          {
            gate: 'architecture_review_as_built',
            finding: 'as-built:prior:1',
            class: 'REMEDIABLE',
            governingClause: 'Task 7',
            reference: { kind: 'plan-task', taskId: '7' },
            summary: 'An earlier finding remains pending.',
            outcome: 'remediated',
          },
        ],
      }),
      'utf8',
    );

    const result = await buildRemediationProjection(root, {
      source: 'as-built',
      activePlanPath: '.docs/plans/active.md',
    });

    expect(result).toMatchObject({
      ok: true,
      projection: {
        requiredReferences: [
          {
            kind: 'as-built-finding',
            id: 'as-built:as-built-attempt:1',
            sourceGate: 'architecture_review_as_built',
            reference: { kind: 'plan-task', taskId: '7' },
            summary: 'The typed boundary is not reached.',
          },
        ],
        pendingAsBuiltFindings: [{ finding: 'as-built:prior:1', summary: 'An earlier finding remains pending.' }],
        priorAsBuiltCases: [],
        priorLaps: [{ gate: 'architecture_review_as_built', laps: 1 }],
      },
    });
  });

  // Covers: task:rem-prd-audit-rem-prd-audit-s1-2-1
  it('admits corpus-scale as-built findings, pending entries, and prior laps', async () => {
    const root = await fixture();
    await writeRealisticPlan(root);
    await writeCorpusScaleAsBuiltVerdict(root);
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const pending = [1, 2, 3].map((index) => ({
      gate: 'architecture_review_as_built',
      finding: `as-built:prior-lap:${index}`,
      class: 'REMEDIABLE',
      governingClause: `Task ${index + 7}`,
      reference: { kind: 'plan-task', taskId: String(index + 7) },
      summary: `Pending AB-${index}: ${'durable stamped remediation history '.repeat(15)}`,
      outcome: 'remediated',
    }));
    await writeFile(
      join(root, '.pipeline', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: {
          architecture_review_as_built: {
            count: 2,
            cumulative: 2,
            laps: 2,
            treeHash: null,
            lastReason: 'first lap',
            priorVerdict: true,
            resolvedBefore: 0,
          },
          prd_audit: {
            count: 3,
            cumulative: 3,
            laps: 3,
            treeHash: null,
            lastReason: 'second lap',
            priorVerdict: true,
            resolvedBefore: 0,
          },
        },
        pendingAsBuiltRemediationFindings: pending,
      }),
    );

    const result = await buildRemediationProjection(root, {
      source: 'as-built',
      activePlanPath: '.docs/plans/active.md',
    });

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(result.fault.detail);
    expect(result.projection.requiredReferences).toHaveLength(2);
    expect(result.projection.pendingAsBuiltFindings.map((finding) => finding.finding)).toEqual(
      pending.map((finding) => finding.finding),
    );
    expect(result.projection.priorLaps).toEqual([
      { gate: 'architecture_review_as_built', laps: 2 },
      { gate: 'prd_audit', laps: 3 },
    ]);
  });

  it('admits a fifteen-finding pending as-built set without truncation', async () => {
    const root = await fixture();
    await writeRealisticPlan(root);
    await writeCorpusScaleAsBuiltVerdict(root);
    await mkdir(join(root, '.pipeline'), { recursive: true });
    // Distinct from the corpus-scale case above: mirrors a halted daemon ledger whose
    // 15 findings (~10 KB) exceeded the former 4 KiB optional-history limit.
    const pending = Array.from({ length: 15 }, (_, index) => ({
      gate: 'architecture_review_as_built',
      finding: `as-built:0ccf593e-94cc-4fc0-832b-4a32c22b0b91:${index + 1}`,
      class: 'REMEDIABLE',
      governingClause: `adr-014-otel-observability-exporter decision ${index + 20}`,
      reference: { kind: 'adr-decision', stem: 'adr-014-otel-observability-exporter', decision: index + 20 },
      summary: `Verified, 99% confidence: finding ${index + 1} ${'cites a source location and the required repair. '.repeat(9)}`,
      outcome: 'remediated',
    }));
    await writeFile(
      join(root, '.pipeline', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: {},
        pendingAsBuiltRemediationFindings: pending,
      }),
    );

    const result = await buildRemediationProjection(root, {
      source: 'as-built',
      activePlanPath: '.docs/plans/active.md',
    });

    if (!result.ok) throw new Error(result.fault.detail);
    expect(result.projection.pendingAsBuiltFindings.map((finding) => finding.summary)).toEqual(
      pending.map((finding) => finding.summary),
    );
  });

  // Covers: task:15
  it('keeps provider-minted pending rows historical and refuses to account for them', async () => {
    const root = await fixture();
    await writeAsBuiltVerdict(root);
    const legacyFindings = [
      {
        gate: 'architecture_review_as_built',
        finding: 'ARCH-1',
        class: 'REMEDIABLE',
        governingClause: 'Task 7',
        reference: { kind: 'plan-task', taskId: '7' },
        summary: 'first pre-upgrade repair',
        outcome: 'remediated',
      },
      {
        gate: 'architecture_review_as_built',
        finding: 'ARCH-1',
        class: 'REMEDIABLE',
        governingClause: 'Task 7',
        reference: { kind: 'plan-task', taskId: '7' },
        summary: 'second pre-upgrade repair sharing the provider id',
        outcome: 'remediated',
      },
    ];
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(
      join(root, '.pipeline', 'kickback-ledger.json'),
      JSON.stringify({
        version: 1,
        gates: {},
        pendingAsBuiltRemediationFindings: legacyFindings,
      }),
      'utf8',
    );

    const result = await buildRemediationProjection(root, {
      source: 'as-built',
      activePlanPath: '.docs/plans/active.md',
    });
    if (!result.ok) throw new Error(`expected projection, received ${result.fault.detail}`);
    expect(result.projection.requiredReferences).toEqual([
      expect.objectContaining({
        kind: 'as-built-finding',
        id: 'as-built:as-built-attempt:1',
      }),
    ]);
    expect(result.projection.requiredReferences).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'ARCH-1' })]),
    );
    expect(result.projection.pendingAsBuiltFindings).toEqual([]);

    const currentDisposition = {
      reference: { kind: 'as-built-finding', id: 'as-built:as-built-attempt:1' },
      disposition: 'existing-task',
      category: null,
      rationale: 'The current stamped finding belongs to Task 7.',
      tasks: [],
      boundTaskIds: ['7'],
      reconciliation: { relation: 'new', reason: 'The current finding has no prior case.' },
    };
    expect(
      validateRemediationPlan(
        {
          version: REMEDIATION_PLAN_CONTRACT_VERSION,
          dispositions: [currentDisposition],
        },
        result.projection,
      ),
    ).toMatchObject({ kind: 'accepted' });

    expect(
      validateRemediationPlan(
        {
          version: REMEDIATION_PLAN_CONTRACT_VERSION,
          dispositions: [{ ...currentDisposition, reference: { kind: 'as-built-finding', id: 'ARCH-1' } }],
        },
        result.projection,
      ),
    ).toMatchObject({
      kind: 'rejected',
      diagnostics: expect.arrayContaining([
        'dispositions[0].reference does not resolve required reference as-built-finding:ARCH-1',
      ]),
    });
    await expect(readPendingAsBuiltRemediationFindings(root)).resolves.toEqual({
      kind: 'ok',
      findings: legacyFindings,
    });
  });

  // Covers: task:8
  it('unions validation-group references and preserves each source label', async () => {
    const root = await fixture();
    await Promise.all([writePrdVerdict(root), writeAsBuiltVerdict(root)]);

    const result = await buildRemediationProjection(root, {
      source: 'validation-group',
      activePlanPath: '.docs/plans/active.md',
      attemptRunId: 'prd-attempt',
    });

    expect(result).toMatchObject({
      ok: true,
      projection: {
        requiredReferences: expect.arrayContaining([
          expect.objectContaining({ kind: 'prd-criterion', id: 'S1.2', sourceGate: 'prd_audit' }),
          expect.objectContaining({
            kind: 'as-built-finding',
            id: 'as-built:as-built-attempt:1',
            sourceGate: 'architecture_review_as_built',
          }),
        ]),
      },
    });
  });

  // Covers: task:rem-prd-audit-rem-prd-audit-s1-3-1
  it('keeps the corpus-scale validation-group union under its required-reference bound', async () => {
    const root = await fixture();
    await writeRealisticPlan(root);
    const criterionIds = await writeCorpusScalePrdVerdict(root);
    await writeCorpusScaleAsBuiltVerdict(root);

    const result = await buildRemediationProjection(root, {
      source: 'validation-group',
      activePlanPath: '.docs/plans/active.md',
      attemptRunId: 'prd-attempt',
    });

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(result.fault.detail);
    expect(result.projection.requiredReferences).toHaveLength(criterionIds.length + 2);
    expect(result.projection.requiredReferences).toEqual(
      expect.arrayContaining([
        ...criterionIds.map((id) => expect.objectContaining({ id, sourceGate: 'prd_audit' })),
        expect.objectContaining({ id: 'as-built:as-built-attempt:1', sourceGate: 'architecture_review_as_built' }),
        expect.objectContaining({ id: 'as-built:as-built-attempt:2', sourceGate: 'architecture_review_as_built' }),
      ]),
    );
    expect(Buffer.byteLength(JSON.stringify(result.projection.requiredReferences), 'utf8')).toBeLessThan(
      REMEDIATION_PROJECTION_LIMITS.requiredReferencesBytes,
    );
  });

  // Covers: task:rem-prd-audit-rem-prd-audit-s7-1-1
  it('honors a validation-group caller that includes only PRD-audit evidence', async () => {
    const root = await fixture();
    await writePrdVerdict(root);

    const result = await buildRemediationProjection(root, {
      source: 'validation-group',
      includedGates: ['prd_audit'],
      activePlanPath: '.docs/plans/active.md',
      attemptRunId: 'prd-attempt',
    });

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(result.fault.detail);
    expect(result.projection.requiredReferences).toEqual([
      expect.objectContaining({ kind: 'prd-criterion', sourceGate: 'prd_audit' }),
    ]);
  });

  // Covers: task:8
  it('projects supplied refusal evidence as required refusal references', async () => {
    const root = await fixture();
    await writePrdVerdict(root);

    const result = await buildRemediationProjection(root, {
      source: 'prd-audit',
      activePlanPath: '.docs/plans/active.md',
      attemptRunId: 'prd-attempt',
      refusals: [
        { key: 'S1.3', decisionId: 'decision-42', revision: 3, rationale: 'The change exceeds the approved scope.' },
      ],
    });

    expect(result).toMatchObject({
      ok: true,
      projection: {
        requiredReferences: expect.arrayContaining([
          {
            kind: 'refusal',
            id: 'decision-42',
            sourceGate: 'refusal-rework',
            revision: 3,
            rationale: 'The change exceeds the approved scope.',
          },
        ]),
        refusals: [
          { key: 'S1.3', decisionId: 'decision-42', revision: 3, rationale: 'The change exceeds the approved scope.' },
        ],
      },
    });
  });

  // Covers: task:8
  it('renders absent optional history as explicit empty fields', async () => {
    const root = await fixture();

    const result = await buildRemediationProjection(root, {
      source: 'finish-verification',
      activePlanPath: '.docs/plans/active.md',
    });

    expect(result).toMatchObject({
      ok: true,
      projection: {
        requiredReferences: [],
        pendingAsBuiltFindings: [],
        priorLaps: [],
        refusals: [],
      },
    });
  });

  // Covers: task:9
  it('projects the build-stall question by its stall key without fabricating typed references', async () => {
    const root = await fixture();
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'build-stall-question.md'), 'Which migration owns this boundary?');

    const result = await buildRemediationProjection(root, {
      source: 'build-stall',
      activePlanPath: '.docs/plans/active.md',
      featureDesc: 'Repair build stall evidence',
    });

    expect(result).toMatchObject({
      ok: true,
      projection: {
        requiredReferences: [],
        evidence: {
          excerpts: [
            {
              key: 'stall:repair-build-stall-evidence',
              path: '.pipeline/build-stall-question.md',
              content: 'Which migration owns this boundary?',
            },
          ],
          omittedFiles: [],
        },
      },
    });
  });

  // Covers: task:4
  it('projects a child-region build-stall question from the caller-selected evidence path', async () => {
    const root = await fixture();
    const path = '.pipeline/children/3/build-stall-question.md';
    await mkdir(join(root, '.pipeline', 'children', '3'), { recursive: true });
    await writeFile(join(root, path), 'Child 3 needs an answer.');

    const result = await buildRemediationProjection(root, {
      source: 'build-stall',
      activePlanPath: '.docs/plans/active.md',
      featureDesc: 'Child stall',
      evidenceFile: path,
    });

    expect(result).toMatchObject({
      ok: true,
      projection: { evidence: { excerpts: [expect.objectContaining({ path, content: 'Child 3 needs an answer.' })] } },
    });
  });

  // Covers: task:9
  it('projects finish test failures by their test-stem key without fabricating typed references', async () => {
    const root = await fixture();
    await mkdir(join(root, '.pipeline'), { recursive: true });
    await writeFile(join(root, '.pipeline', 'test-failures.md'), 'remediation-projection.test.ts failed');

    const result = await buildRemediationProjection(root, {
      source: 'finish-verification',
      activePlanPath: '.docs/plans/active.md',
    });

    expect(result).toMatchObject({
      ok: true,
      projection: {
        requiredReferences: [],
        evidence: {
          excerpts: [
            {
              key: 'test:test-failures',
              path: '.pipeline/test-failures.md',
              content: 'remediation-projection.test.ts failed',
            },
          ],
          omittedFiles: [],
        },
      },
    });
  });

  // Covers: task:rem-as-built-rem-as-built-ab1-1
  it.each([
    ['build-stall', '.pipeline/build-stall-question.md', 'stall:large-stall-evidence', 'large-stall-evidence'],
    ['finish-verification', '.pipeline/test-failures.md', 'test:test-failures', 'large-finish-verification-evidence'],
  ] as const)(
    'keeps a 3 KiB %s evidence excerpt outside structured total accounting',
    async (source, path, key, featureDesc) => {
      const root = await fixture();
      await mkdir(join(root, '.pipeline'), { recursive: true });
      const content = 'e'.repeat(3 * 1024);
      await writeFile(join(root, path), content);

      const result = await buildRemediationProjection(root, {
        source,
        activePlanPath: '.docs/plans/active.md',
        featureDesc,
      });

      expect(result).toMatchObject({
        ok: true,
        projection: { evidence: { excerpts: [{ key, path, content }], omittedFiles: [] } },
      });
    },
  );

  // Covers: task:9
  it('omits over-cap untyped evidence by path and digest while retaining its key', async () => {
    const root = await fixture();
    await mkdir(join(root, '.pipeline'), { recursive: true });
    const content = 'x'.repeat(80);
    await writeFile(join(root, '.pipeline', 'test-failures.md'), content);

    const perFileResult = await buildRemediationProjection(
      root,
      {
        source: 'finish-verification',
        activePlanPath: '.docs/plans/active.md',
      },
      { perFileHunksBytes: 64, totalDiffBytes: 128 },
    );
    const totalResult = await buildRemediationProjection(
      root,
      {
        source: 'finish-verification',
        activePlanPath: '.docs/plans/active.md',
      },
      { perFileHunksBytes: 128, totalDiffBytes: 64 },
    );

    const omitted = {
      key: 'test:test-failures',
      path: '.pipeline/test-failures.md',
      digest: `sha256:${createHash('sha256').update(content).digest('hex')}`,
    };
    for (const result of [perFileResult, totalResult]) {
      expect(result).toMatchObject({
        ok: true,
        projection: {
          requiredReferences: [],
          evidence: { excerpts: [], omittedFiles: [omitted] },
        },
      });
    }
  });

  // Covers: task:10
  it('returns preparation faults for missing and unreadable required typed verdicts', async () => {
    const missingPrdRoot = await fixture();
    const unreadableAsBuiltRoot = await fixture();
    await mkdir(join(unreadableAsBuiltRoot, '.pipeline'), { recursive: true });
    await writeFile(join(unreadableAsBuiltRoot, '.pipeline', 'architecture-review-as-built.json'), '{', 'utf8');

    await expectPreparationFault(
      await buildRemediationProjection(missingPrdRoot, {
        source: 'prd-audit',
        activePlanPath: '.docs/plans/active.md',
        attemptRunId: 'prd-attempt',
      }),
      {
        source: 'prd-audit verdict',
        detail: expect.stringContaining('missing'),
      },
    );
    await expectPreparationFault(
      await buildRemediationProjection(unreadableAsBuiltRoot, {
        source: 'as-built',
        activePlanPath: '.docs/plans/active.md',
      }),
      {
        source: 'as-built verdict',
        detail: expect.stringContaining('unreadable'),
      },
    );
  });

  // Covers: task:10
  it('returns a preparation fault for an unsupported typed verdict version', async () => {
    const root = await fixture();
    await writeAsBuiltVerdict(root);
    const path = join(root, '.pipeline', 'architecture-review-as-built.json');
    const persisted = JSON.parse(await readFile(path, 'utf8')) as { verdict: { version: string } };
    persisted.verdict.version = 'unsupported-version';
    await writeFile(path, JSON.stringify(persisted), 'utf8');

    await expectPreparationFault(
      await buildRemediationProjection(root, {
        source: 'as-built',
        activePlanPath: '.docs/plans/active.md',
      }),
      {
        source: 'as-built verdict',
        detail: expect.stringContaining('unsupported'),
      },
    );
  });

  // Covers: task:rem-as-built-rem-as-built-ab2-1
  it.each([
    ['build-stall', '.pipeline/build-stall-question.md', 'build-stall question'],
    ['finish-verification', '.pipeline/test-failures.md', 'finish test failures'],
  ] as const)(
    'returns a named preparation fault when %s untyped evidence is unreadable',
    async (source, path, faultSource) => {
      const root = await fixture();
      await mkdir(join(root, path), { recursive: true });

      await expectPreparationFault(
        await buildRemediationProjection(root, {
          source,
          activePlanPath: '.docs/plans/active.md',
          featureDesc: 'unreadable evidence',
        }),
        {
          source: faultSource,
          detail: expect.stringContaining(`untyped evidence is unreadable: ${path}`),
        },
      );
    },
  );

  // Covers: task:8, task:10, task:rem-prd-audit-rem-prd-audit-s1-1-1
  it('refuses an over-limit required structured dimension without shortening it', async () => {
    const root = await fixture();
    await writePrdVerdict(root);

    const result = await buildRemediationProjection(
      root,
      {
        source: 'prd-audit',
        activePlanPath: '.docs/plans/active.md',
        attemptRunId: 'prd-attempt',
      },
      { requiredReferencesBytes: 1 },
    );
    await expectPreparationFault(result, {
      source: 'prd-audit',
      dimension: 'required-references',
      actual: expect.any(Number),
      limit: 1,
    });
    if (result.ok) throw new Error('expected an over-limit preparation fault');
    expect(result.fault.actual).toBeGreaterThan(result.fault.limit!);
  });

  // Covers: task:10
  it('faults for a corrupt or throwing kickback-ledger read instead of projecting empty history', async () => {
    const corruptRoot = await fixture();
    const throwingRoot = await fixture();
    await mkdir(join(corruptRoot, '.pipeline'), { recursive: true });
    await writeFile(join(corruptRoot, '.pipeline', 'kickback-ledger.json'), '{', 'utf8');

    await expectPreparationFault(
      await buildRemediationProjection(corruptRoot, {
        source: 'finish-verification',
        activePlanPath: '.docs/plans/active.md',
      }),
      {
        source: 'kickback ledger',
        detail: expect.stringContaining('kickback ledger'),
      },
    );
    await expectPreparationFault(
      await buildRemediationProjection(
        throwingRoot,
        {
          source: 'finish-verification',
          activePlanPath: '.docs/plans/active.md',
        },
        {},
        {
          readKickbackLedgerResult: async () => {
            throw new Error('injected ledger read failure');
          },
        },
      ),
      {
        source: 'kickback ledger',
        detail: expect.stringContaining('injected ledger read failure'),
      },
    );
  });
});
